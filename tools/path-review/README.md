# 2案を同じ手順で比べる

曲順の変更を読んで「後で」を選んだ。曲を弾き終え、手が空いた MC で変更を開き直せるだろうか。

この実験的なツールは、2つの `.shitae` に共通の手順で起点まで進み、そこから先の操作を短い順に試す。**共有部品が指定の状態にあるのに、使いたい操作がない、あるいは無効になる場面**を探す。操作できる場所に戻る手順、別案で選べる操作、その先の到着先も見比べられる。

## まず1組を試す

Node.js 22 以降と pnpm を用意する。以下はリポジトリのルートで実行する例。ビルド済みなら最初の2行は省略できる。

```sh
pnpm install --frozen-lockfile
pnpm -r build
node tools/path-review/review.mjs --html tools/path-review/cases/entry.json > paths.html
```

1. `paths.html` をブラウザで開く。最初に表示されるのは選択肢に差が出た **#5「公開1MC」**。起点から「次へ」を1回選んだところだ。「起点までの手順を見る」で、両案が同じ曲で「後で」を選んだことを確認する。
2. #5 では両案とも「公開2あり」。A では「変更を見る」がなく、B では有効になる。A の「再び有効になる最短の一例」を押すと、前の曲に戻れば使えると分かる。
3. 上部の「起点 → 次へ → 前へ」の「次へ」を押し、#5 に戻る。「次の一手」で「変更を見る」→「反映する」と進む。B だけがこの手順を実行できた。到着先は演奏済みの曲。入口を足しても、反映後の再開場所は別に検討する必要がある。
4. 下の「経路を探す」から、候補、選択肢の差、同じ手順での到着先の差、全経路に切り替える。起点は #0。「次の一手」の行には、その操作をした**後の**到着先・共有状態・注目する操作の可否が並ぶ。

「操作なし」はその時点の操作一覧にない。「無効」は一覧にあるが実行できない。「未実行」はもう一方の案だけで先へ進んだという意味で、原因を確認できる。

## 自分のモデルで試す

[設定の例](cases/entry.json)を複製し、比較したい手順に合わせる。たとえばお気に入り登録後に画面を移っても解除できるかを調べるなら、次の設定を2案のファイルと同じ場所に `compare.json` として保存する。

```json
{
  "models": ["before.shitae", "after.shitae"],
  "after": ["登録する"],
  "state": { "component": "お気に入り", "variant": "登録済み" },
  "action": "解除する",
  "depth": 3,
  "budget": 100
}
```

| 項目 | 指定すること |
|---|---|
| `models` | A、B の順に2ファイル。相対パスの基準は設定ファイルの場所。各案で `check` を実行し、エラーがあれば探索前に止まる。 |
| `after` | 両案で実行できる起点までの操作列。初期画面からなら `[]`。分岐は `{"action":"注文する","branch":"成功"}`、組込みの戻る操作は `{"back":true}` と書く。 |
| `state` | 両案にある共有部品（`#!`）の名前と注目する状態（`##`）。同名定義が複数なら `module` も指定する。各案の入口は `"@entry"`。 |
| `action` | 使いたい操作の名前。起点の後は探索するので、手順を列挙する必要はない。 |
| `depth` | 起点からの最大追加手数。0 なら起点だけを調べる。 |
| `budget` | 起点を含む経路数の上限。1 以上。打切りの有無が出力される。 |
| `title`、`caption`、`labels` | 任意。題材名、比較の問い、A・B の説明2件。表示だけに使う。 |

操作名は [session](../../docs/design/session-usage.md) の `data.actions.items[].actionText` と一致させる。たとえば `変更を見る(案内.詳細?)` なら、括弧の中も含める。分岐は `branches[].label` を使う。操作後に照会し直すと次の名前を確認できる。

```sh
node tools/path-review/review.mjs compare.json
node tools/path-review/review.mjs --json compare.json > paths.json
node tools/path-review/review.mjs --html compare.json > paths.html
```

通常出力は確認候補や差のある手順を抜粋する。JSON の `rows` は全経路で、`id` は画面の番号、`path` は起点からの追加操作、`views` は A・B の順の結果。未実行側の `views` は `null` で、`blocks` に分岐した番号と理由が残る。

「再び有効になる手順」は目的の操作を選べるところまで。たとえば「解除する」までの手数を数えるなら、最後に「次の一手」で「解除する」を選び、解除後の状態を確かめる。両案に共通で通常出力にない経路の番号は、HTML の「すべての経路」か JSON の `rows` で探せる。

「有効」は操作を選べるという意味。選べても `back()` で戻れない場合など、実行時の警告は HTML の各案の欄か JSON の `rows[].views[].diagnostics` で確認する。`check` の診断は標準エラー出力に出る。

## 見つけた手順を渡す

番号は設定ごとに付く。**画面の #5 はコマンドに 5 と入力する。** 次の例では MC までの経路を B で保存し、対応するモデルで再生する。

```sh
node tools/path-review/review.mjs --scenario B 5 tools/path-review/cases/entry.json > mc.scenario.json
node packages/cli/dist/index.js session tools/path-review/cases/models/entry.shitae --replay mc.scenario.json
```

再生に成功すると入力待ちになる。次の1行を送る。確認後は Ctrl+D で終了する。

```json
{"id":"check","command":"query","select":["state","actions"]}
```

- `summary.location` の `component` と `variant` が「演奏」「公開1MC」。
- `data.state.sharedVariants` の「変更案内」が「公開2あり」。
- `data.actions.items` の「変更を見る(案内.詳細?)」が `enabled: true`。

未実行の案ではその番号を書き出せない。たとえばこの例の #89 は B だけの手順。A と B で差が出る直前の #5 を両方で書き出し、選べる操作を比べる。A の再生には `pending.shitae` を使う。

経路番号はモデル、設定、列挙順で変わり得る。書出し時に探索をやり直すため、変更前の番号を使い回さない。再生する人には [同じ処理系版、元のモデル一式、対応する再生ファイル](../../docs/HANDOFF.md) を渡す。見るだけなら生成した HTML 単体でよい。操作名・自由文・ファイル名などが含まれるので、共有前に内容を確認する。

## 結果を読むときの注意

- 指定の共有状態は候補を見つける条件。探索自体は状態が変わった後も続く。候補には、すでに詳細を開いていて「変更を見る」が不要な場面も含まれる。実装の不具合や利用者の意図は判定しない。
- 同じ操作名と分岐名で2案を対応させる。名前が変われば別手順になる。同名の操作が複数ある場合や `?` の参照先を判定できない場合は実行を保留する。分岐ラベルはそれぞれ試す。実際の成否や通信は再現しない。
- 幅優先で探索し、同じ表示でも来た手順を区別する。確認候補だけを案・到着先・操作の可否・対象操作の直後かでまとめ、最短の一例を出す。同じ長さの別経路は「次の一手」や「すべての経路」で確認できる。
- 再び有効になる手順は、その例から各操作の完了時点で指定状態を維持した範囲で探す。「未確認」は到達不能という意味ではない。画面遷移の途中や、手数・予算を超えた先は調べていない。
- 2案に共通する見落としは差分には出ない。[4手まで探索する例](cases/extra.json)では「変更を見る → 反映する → 演奏終了 → 演奏開始」で両案とも第1版に戻る。開始位置を固定したモデルを見直す手がかりになる。

## まとめて比較・検証する

`--html` に複数の設定を渡すと、右上で題材を切り替えられる。[保留した変更](cases/stage.json)、[再開先の選択](cases/resume.json)、[画像コピーと成功応答の順序](cases/export.json)も試せる。

```sh
node tools/path-review/review.mjs --html tools/path-review/cases/entry.json tools/path-review/cases/stage.json tools/path-review/cases/resume.json tools/path-review/cases/export.json > comparisons.html
node --test tools/path-review/trace.test.mjs tools/path-review/cli.test.mjs
```

このツールは実験段階で、設定や JSON 出力形式は変更することがある。
