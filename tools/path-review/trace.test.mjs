import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scan, scenario, summarize } from './trace.mjs';

const folder = dirname(fileURLToPath(import.meta.url));
const temp = mkdtempSync(resolve(tmpdir(), 'shitae-path-test-'));
after(() => rmSync(temp, { recursive: true, force: true }));
function config(name) {
  const c = JSON.parse(readFileSync(resolve(folder, 'cases', name + '.json'), 'utf8'));
  return { ...c, models: c.models.map(f => resolve(folder, 'cases', f)) };
}
const pathOf = r => r.path.map(s => s.action + (s.branch ? '[' + s.branch + ']' : '')).join('/');
const at = (s, path) => s.rows.find(r => pathOf(r) === path);
const views = (s, path) => at(s, path).views;
const statuses = (s, path) => views(s, path).map(v => v?.status);
const show = '変更を見る(案内.詳細?)';

test('保留中の状態と操作、出発後の最短手順、片方だけの先', () => {
  const s = scan(config('stage'));
  assert.equal(s.truncated, false);
  assert.deepEqual(statuses(s, ''), ['disabled', 'enabled']);
  assert.deepEqual(
    views(s, '').map(v => v.value),
    ['なし', '公開2あり']
  );
  const mc = s.rows.find(r => r.views[1]?.location.variant === '公開1MC');
  assert.equal(pathOf(mc), '次へ');
  assert.equal(mc.views[1].status, 'missing');
  assert.equal(mc.views[1].value, '公開2あり');
  assert.equal(views(s, '一覧へ')[1].status, 'missing');
  assert.equal(views(s, '次へ/前へ')[1].status, 'enabled');
  assert.equal(views(s, show)[0], null);
  assert.equal(views(s, show + '/反映する/次へ')[1].location.variant, '公開2楽器交換');
  assert(s.rows.every((row, i) => !i || s.rows[i - 1].path.length <= row.path.length));
});

test('両方から開けても反映後の行き先が異なる。生成したシナリオを公式 CLI で再生', async () => {
  const c = config('resume'),
    s = scan(c);
  const path = '次へ/' + show;
  const r = at(s, path);
  assert(r.changes.some(d => d.action === '反映する'));
  assert(r.changes.some(d => d.action === '楽器交換から続ける'));
  assert.equal(views(s, path + '/反映する')[0].location.variant, '公開2波本編');
  const land = at(s, path + '/楽器交換から続ける');
  assert.equal(land.views[0], null);
  assert.equal(land.views[1].location.variant, '公開2楽器交換');
  const json = await scenario(c, 1, land.path);
  const f = resolve(temp, 'replay.json');
  writeFileSync(f, JSON.stringify(json));
  const run = spawnSync(
    process.execPath,
    [resolve(folder, '../../packages/cli/dist/index.js'), 'session', c.models[1], '--replay', f],
    {
      input: JSON.stringify({ id: 1, command: 'query', select: ['state'] }) + '\n',
      encoding: 'utf8',
    }
  );
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.summary.location.variant, '公開2楽器交換');
  assert.equal(out.data.state.sharedVariants.find(x => x.component === '変更案内').variant, 'なし');
});

test('別題材で同じ2操作の順序を変える。文字列順や終点だけで経路をまとめない', () => {
  const s = scan(config('export'));
  assert.deepEqual(statuses(s, '成功応答/広げる(ボタン.成功中?)'), ['disabled', 'enabled']);
  assert.deepEqual(statuses(s, '広げる(ボタン.成功以外?)/成功応答'), ['disabled', 'disabled']);
  assert.deepEqual(
    views(s, '広げる(ボタン.成功以外?)/成功応答').map(v => v.value),
    ['成功', '成功']
  );
});

function fixture(body) {
  const f = resolve(mkdtempSync(resolve(temp, 'case-')), 'test.shitae');
  writeFileSync(f, body + '\n#! 作業\n## 中\n表示\n');
  return {
    models: [f, f],
    after: [],
    action: '戻る',
    state: { component: '作業', variant: '中' },
    depth: 2,
    budget: 50,
  };
}
test('分岐ごとに別の戻り先を残す。組込み back も区別する', () => {
  const c = fixture(
    '# 起点\n> 進む -> [A] goto(左) ; push(共通)\n> [B] goto(右) ; push(共通)\n# 左\n左側\n# 右\n右側\n# 共通\n> 戻る -> back()'
  );
  const s = scan(c);
  assert.equal(views(s, '進む[A]/戻る')[0].location.component, '左');
  assert.equal(views(s, '進む[B]/戻る')[0].location.component, '右');
  assert(s.rows.some(r => r.path[1]?.back && r.views[0].location.component === '右'));
  assert.throws(() => scan({ ...c, after: ['進む'] }), /分岐/);
});
test('同じ部品の別配置を勝手に選択しない。未解決 gate を有効と断定しない', () => {
  const c = fixture('# 一覧\n一: 部品\n二: 部品\n> 見る(不明.項目?) -> 表示する\n# 部品\n> 戻る -> back()');
  const s = scan(c);
  assert.deepEqual(statuses(s, ''), ['ambiguous', 'ambiguous']);
  assert(s.omissions.some(x => x.action === '戻る'));
  assert(!at(s, '戻る'));
  assert.throws(() => scan({ ...c, after: ['戻る'] }), /同名/);
  assert.equal(scan({ ...c, action: '見る(不明.項目?)' }).rows[0].views[0].status, 'unresolved');
});
test('同名の操作が複数あるとき、配置順だけで分岐の差を報告しない', () => {
  const parts = '\n# 左\n> 保存 -> [上書き] 変更を反映する\n# 右\n> 保存 -> [別名] 新規保存する';
  const a = fixture('# 画面\n左\n右' + parts);
  const b = fixture('# 画面\n右\n左' + parts);
  const s = scan({ ...a, action: '保存', models: [a.models[0], b.models[0]] });
  assert.deepEqual(statuses(s, ''), ['ambiguous', 'ambiguous']);
  assert.deepEqual(summarize(s).differences, []);
  assert.equal(s.rows.length, 1);
  for (const v of views(s, '')) {
    assert.deepEqual(v.actions[0].branches, []);
    assert.equal(v.actions[0].sources.length, 2);
  }
});
test('上限打切り、誤った前提、存在しない出発手順を正常扱いしない', () => {
  const c = config('stage');
  const s = scan({ ...c, budget: 2 });
  assert.equal(s.rows.length, 2);
  assert.equal(s.truncated, true);
  assert.equal(scan({ ...c, depth: 0, budget: 1 }).truncated, false);
  assert.throws(() => scan({ ...c, depth: -1 }));
  assert.throws(() => scan({ ...c, state: { ...c.state, variant: '誤字' } }), /誤字/);
  assert.throws(() => scan({ ...c, after: ['ない操作'] }), /ない操作/);
  assert.throws(() => scan({ ...c, after: ['演奏開始', '次へ', show] }), /無効/);
});

test('対象操作を実行した直後を区別し、状態をいったん失う経路は回復に含めない', () => {
  const s = scan(config('stage'));
  const { risks } = summarize(s);
  const mc = risks.find(r => r.side === 1 && r.id === at(s, '次へ').id);
  assert.equal(mc.recovery, at(s, '次へ/前へ').id);
  assert(risks.some(r => r.id === at(s, show).id && r.side === 1 && r.opened));
  const lost = fixture(
    '# 操作\n> 戻る -> 実行\n> 進む -> push(詳細)\n# 詳細\n> 終了 -> set(作業##終) ; goto(再開)\n# 再開\n> 開始 -> set(作業##中) ; goto(操作)'
  );
  const model = readFileSync(lost.models[0], 'utf8').replace('push(詳細)', 'goto(詳細)') + '## 終\n終了\n';
  writeFileSync(lost.models[0], model);
  const result = scan({ ...lost, depth: 3 });
  assert.equal(summarize(result).risks.find(x => x.id === at(result, '進む').id).recovery, null);
});
test('設定と手順の組合せを誤ったときは混同しない', () => {
  const s = scan({ ...config('stage'), action: '不在の操作' });
  assert.deepEqual(summarize(s).observed, [false, false]);
  const c = config('resume');
  const t = scan(c);
  const row = at(t, '次へ/' + show);
  assert(summarize(t).differences.includes(row.id));
});

test('一方に同名操作があるとき、実行しなかった理由を次の手にも残す', () => {
  const a = fixture('# 一覧\n部品\n# 部品\n> 詳細 -> push(続き)\n# 続き\n> 戻る -> back()');
  const b = fixture('# 一覧\n一: 部品\n二: 部品\n# 部品\n> 詳細 -> push(続き)\n# 続き\n> 戻る -> back()');
  const s = scan({ ...a, models: [a.models[0], b.models[0]] });
  assert.equal(at(s, '詳細').blocks[1].reason, 'ambiguous');
  assert.equal(at(s, '詳細/戻る').blocks[1].at, 0);
  assert.equal(at(s, '詳細').arrivalsDiffer, null);
  assert.equal(at(s, '').arrivalsDiffer, false);
});
test('同名の操作で両案に到着先があるが別の部品なら違いを報告', () => {
  const a = fixture('# 初期\n> 設定 -> push(画面)\n# 画面\n表示');
  const b = fixture('# 初期\n> 設定 -> push(別画面)\n# 別画面\n表示');
  const s = scan({ ...a, models: [a.models[0], b.models[0]] });
  assert.equal(at(s, '設定').arrivalsDiffer, true);
});
test('最後の起点操作で対象を開いた直後も、観測済みと区別する', () => {
  const c = config('entry');
  const summary = summarize(scan({ ...c, after: c.after.slice(0, -1), depth: 0 }));
  assert.deepEqual(summary.observed, [true, true]);
  assert.deepEqual(
    summary.risks.map(item => item.opened),
    [true, true]
  );
});
