import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
const dir = dirname(fileURLToPath(import.meta.url));
test('未実行の案に対し、経路が分かれた地点を案内する。両案の直前の手順は再生できる', () => {
  const file = resolve(dir, 'cases/entry.json');
  const report = JSON.parse(cli('--json', file).stdout);
  const common = report.rows.find(r => r.path.length === 1 && r.path[0].action === '次へ');
  for (const side of ['A', 'B']) {
    const result = cli('--scenario', side, String(common.id), file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).steps.length, report.after.length + 1);
  }
});
const f = resolve(dir, 'cases/entry.json');
const temp = mkdtempSync(resolve(tmpdir(), 'shitae-path-cli-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const cli = (...args) =>
  spawnSync(process.execPath, [resolve(dir, 'review.mjs'), ...args], {
    cwd: temp,
    encoding: 'utf8',
    maxBuffer: 8000000,
  });
test('比較前に設定の形式を検査し、別のディレクトリからも実行できる', () => {
  const file = resolve(temp, 'bad.json');
  for (const models of [null, [], ['', 'missing'], [null, 'missing']]) {
    writeFileSync(file, JSON.stringify({ models }));
    const result = cli('--json', file);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /models/);
    assert.equal(result.stdout, '');
  }
});
test('別ファイルの同じ画面を到着先の違いとして列挙しない', () => {
  const plain = cli(resolve(dir, 'cases/export.json'));
  assert.equal(plain.status, 0, plain.stderr);
  const section = plain.stdout.split('■ 到着先の差')[1];
  assert(section);
  assert(!section.match(/^#\d+/m));
});
test('CLIで入口の差と反映先を見つけ、片側だけの経路から再生用ファイルを作る', () => {
  const r = cli('--json', f);
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  const row = s.rows.find(r => r.path.length === 1 && r.path[0].action === '次へ');
  assert.deepEqual(
    row.views.map(x => x.status),
    ['missing', 'enabled']
  );
  const land = s.rows.find(
    r => r.path.length === 3 && r.path[0].action === '次へ' && r.path[2].action === '反映する'
  );
  assert.equal(land.views[1].location.variant, '公開2波本編');
  const ok = cli('--scenario', 'B', String(land.id), f);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).format, 'shitae-scenario');
  const fail = cli('--scenario', 'A', String(land.id), f);
  assert.notEqual(fail.status, 0);
  assert.equal(fail.stdout, '');
  assert(fail.stderr.includes('#' + row.id + ' '), fail.stderr);
  assert.match(fail.stderr, /操作なし/);
  const plain = cli(f);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /公開1MC/);
  assert.match(plain.stdout, /公開2波本編/);
});
test('単一HTMLのデータは本文と分離。モデル名を HTML として埋め込まない', () => {
  const c = JSON.parse(readFileSync(f, 'utf8'));
  c.models = c.models.map(x => resolve(dirname(f), x));
  c.title = '</script><img src="BAD">';
  const file = resolve(temp, 'input.json');
  writeFileSync(file, JSON.stringify(c));
  const r = cli('--html', file);
  assert.equal(r.status, 0, r.stderr);
  assert(!r.stdout.includes(c.title));
  assert(r.stdout.includes('公開1MC'));
  assert(!r.stdout.includes(dir));
});
