import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scan, scenario, summarize, readConfig, label, place, route, statusName } from './trace.mjs';

const cli = fileURLToPath(new URL('../../packages/cli/dist/index.js', import.meta.url));

function inspect(file) {
  const cfg = readConfig(file);
  for (const f of cfg.models) {
    const checked = spawnSync(process.execPath, [cli, 'check', f], { encoding: 'utf8' });
    if (checked.stderr) process.stderr.write(checked.stderr);
    if (checked.status !== 0) throw checked.error ?? Error('check 失敗 ' + f);
  }
  const s = scan(cfg);
  return { cfg, report: { ...s, ...summarize(s) } };
}
const side = i => (i ? 'B' : 'A');
function plain(s) {
  const dest = (v, i) =>
    v
      ? (v.location.module === s.models[i].entry ? '' : v.location.module + ' › ') +
        place(v.location) +
        ' · ' +
        v.value +
        ' · ' +
        statusName[v.status]
      : '未実行';
  const lines = [
    s.title ?? '操作の比較',
    ...s.models.map((m, i) => side(i) + '  ' + m.name + (s.observed[i] ? '' : ' （指定した操作を観測できません）')),
    '起点  ' + route(s.after),
    '共有状態  ' + s.state.component + ' / ' + s.state.variant + '　操作  ' + s.action,
    '追加 ' +
      s.depth +
      ' 手以内、起点を含む ' +
      s.rows.length +
      ' 経路。' +
      (s.truncated ? '上限で打切り。' : '') +
      '未展開の同名・判定不能操作 ' +
      s.omissions.length +
      ' 件。',
    '起点の結果  ' + s.rows[0].views.map(dest).join('  |  '),
    '\n■ 指定状態のまま操作がない・無効な場所（確認候補。同じ場所と状態は最短の一例）',
  ];
  for (const x of s.risks) {
    const r = s.rows[x.id],
      v = r.views[x.side];
    const recovery =
      x.recovery === null ? '残りの探索範囲では未確認' : route(s.rows[x.recovery].path.slice(r.path.length));
    lines.push(
      side(x.side) +
        ' #' +
        r.id +
        '　' +
        route(r.path) +
        '　→ ' +
        place(v.location) +
        '　' +
        statusName[v.status] +
        (x.opened ? '（対象操作の直後）' : '') +
        '　再び有効になる手順　' +
        recovery
    );
  }
  if (!s.risks.length) lines.push('この範囲では該当なし');
  lines.push('\n■ 同じ経路で操作の選択肢が変わった箇所と次の一手');
  for (const id of s.differences) {
    const r = s.rows[id];
    lines.push('#' + id + ' ' + route(r.path) + '　' + r.views.map(dest).join('  |  '));
    for (const x of r.changes)
      lines.push(
        '  ' + label(x) + '　' + x.sides.map(a => statusName[a.status] + ' ' + a.branches.join('・')).join('→ ')
      );
    const next = s.rows.filter(x => x.parent === id);
    for (const x of next)
      lines.push('  #' + x.id + ' ' + label(x.path.at(-1)) + '　' + x.views.map(dest).join('  |  '));
    if (!next.length) lines.push('  次の一手は未確認または操作なし');
  }
  if (!s.differences.length) lines.push('この範囲では該当なし');
  lines.push('\n■ 到着先の差と片側だけで実行した経路');
  for (const r of s.rows) {
    if (r.arrivalsDiffer === false) continue;
    lines.push(
      '#' +
        r.id +
        ' ' +
        route(r.path) +
        '　' +
        r.views
          .map((v, i) =>
            v
              ? dest(v, i)
              : '未実行（#' +
                r.blocks[i].at +
                ' ' +
                label(r.blocks[i].step) +
                '・' +
                statusName[r.blocks[i].reason] +
                '）'
          )
          .join('  |  ')
    );
  }
  for (const x of s.omissions)
    lines.push('未展開 ' + side(x.side) + ' #' + x.id + ' ' + x.action + '　' + statusName[x.status]);
  lines.push('操作名・分岐名で照合。到着先など全経路の詳細は --html または --json で確認できます。');
  return lines.join('\n');
}

const help = [
  'node tools/path-review/review.mjs [--json | --html | --scenario A|B 番号] 設定.json',
  '例  node tools/path-review/review.mjs tools/path-review/cases/entry.json',
  '--html は設定を複数指定可能。結果を標準出力に書き出します。',
  '--scenario は実行済みの案と経路番号を指定します（#5 なら 5）。',
  '設定と再生方法は tools/path-review/README.md を参照してください。',
].join('\n');
async function main(args) {
  if (!args.length || args[0] === '--help') return help;
  const mode = args[0].startsWith('--') ? args.shift() : 'plain';
  if (mode === '--html' && args.length) {
    const data = args.map(f => inspect(f).report);
    const html = readFileSync(new URL('./viewer.html', import.meta.url), 'utf8');
    return html.replace('/*RESULTS*/', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
  }
  if (mode === '--scenario' && args.length === 3) {
    const [which, n, file] = args;
    const { cfg, report } = inspect(file);
    const i = ['A', 'B'].indexOf(which);
    const r = report.rows[n];
    if (i < 0 || !/^(0|[1-9][0-9]*)$/.test(n) || !r)
      throw Error('案は A または B、経路番号は表示された数字を # なしで指定してください');
    if (!r.views[i]) {
      const block = r.blocks[i];
      throw Error(
        which +
          ' #' +
          n +
          ' は未実行です。' +
          label(block.step) +
          '（' +
          statusName[block.reason] +
          '）の直前は両案とも #' +
          block.at +
          ' です。--scenario ' +
          which +
          ' ' +
          block.at +
          ' で直前を再生できます。'
      );
    }
    const saved = await scenario(cfg, i, r.path);
    if (saved.model.modelId !== report.models[i].modelId) throw Error('探索中にモデルが変わりました');
    return JSON.stringify(saved, null, 2);
  }
  if (args.length !== 1 || !['plain', '--json'].includes(mode)) throw Error(help);
  const { report } = inspect(args[0]);
  return mode === 'plain' ? plain(report) : JSON.stringify(report, null, 2);
}

try {
  process.stdout.write((await main(process.argv.slice(2))) + '\n');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
