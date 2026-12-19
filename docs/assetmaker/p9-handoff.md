# アセットメーカー Phase 9・10（アニメ）引き継ぎ書

書いた日: 2026-12-19（Fable 5.2 の残りが尽きるため、ここから Opus が続ける）

## 0. Rii2 の指示（原文）

- 元の依頼: パーツ分けしたキャラクターにボーンを入れ、プリセットでアニメーションまで付けられるツールにする。素体のテンプレートに合う形なら歩き・攻撃を共有でき、PSD で目や髪のバリエーションを用意すれば着せ替えても同じアニメーションが使える。アバター・スキン替えを作る側のツール。
- 12-19 の最後の指示: 「進められてクオリティー上げられることや拡張できることころは進めて」「オーパスに引き継ぐ内容を書いて終わらせて」
- **元の依頼にあった「添付画像」（素体のテンプレート形状）は届いていない。** 最終報告でもう一度お願いする。素体はデータ（`src/rig/templates.ts`）なので後から合わせられる。

## 1. 今の状態（数字）

| 物 | 状態 |
|---|---|
| 本番 | `D:\AI\tools\vectorize\repo`・枝 `assetmaker/main` **8013ba3**・5180 / AI 5181。**未変更** |
| 統合の枝 | `D:\AI\worktrees\am-p9`・枝 `assetmaker/p9`・HEAD **d412b7c** + この文書のコミット |
| 設計の文書 | `docs/assetmaker/plan-v2.md`（計画）・`rig-design.md`（設計）・`p9-contract.md`（契約）・`p9-ui-spec.md`（画面）・`src/rig/ui-types.ts`（画面の契約・正） |
| 機能 | ワークスペース 10「アニメ」（Alt+0）。①素体 ②パーツと骨 ③動きと着せ替え ④書き出し。素体 3 種・動き 16 種・スキン・書き出し 7 種 |
| 通し（新・統合の場所 5192） | ステージ 112（担当の報告。主が見たのは 102）・①② 121・③④ 101・枠 `e2e-rig.mjs` 142（担当の報告のみ・**主は未確認**） |
| 通し（既存 12 本・c599de1 のビルド） | 10 本合格（復元 375・レイヤー 210・色 222・切り抜き 226・切り抜き AI なし 193・ベクター 150・パーツ 209・パーツ実物 139・一括 167・プリセット 162）。**`view` は exit 1（検査の失敗 0・17 手順・367 合格 = 手順が 1 つ途中で落ちた）・`shell` は 1 件失敗（180 合格）**。どちらも原因未調査（機械が重かった。担当 5 人が同時に動いていた） |
| 型 | `npx tsc --noEmit` は `tests/out/review-a`・`review-b`（レビュー担当の台本・gitignore の中）のせいで落ちる。**その 2 フォルダを消せば 0**（控えは scratchpad にあるが消えてよい） |
| `test:all` | 負荷で `layers-ops` の速さの検査（1 秒以内が 1032〜1091ms）だけ落ちた。静かな時に回し直す。**`package.json` の `test:all` に `rig-ui`・`rig-stage`・`rig-ui-a`・`rig-ui2`・`rig-panel` をまだ足していない** |

## 2. 止まった時に途中だった物（最優先）

独立レビュー 2 本の指摘を担当 5 人に回した直後に全員が止まった。**各作業フォルダに未コミットの直しかけが残っている**（統合の枝には入っていない）。続きは、同じ担当（下の id に SendMessage すると記録から起き直す）に「途中から続けて、試験を通してコミット」と頼むか、新しい sonnet の担当に下の指示を渡す。中途半端な差分は、まず `git diff` で読んでから使うか捨てるか決める。

| 担当（agent id） | 作業フォルダ（枝） | 未コミット | 頼んだ直し |
|---|---|---|---|
| ENGINE `aa956d82bb1d8da59` | `am9-engine`（`p9-engine`） | anim.ts・auto.ts・mannequin.ts・presets/dsl.ts・raster.ts・rig-engine.test.ts | 下の A1〜A10 |
| IMPORT-A `ace65c4ebddd22377` | `am9-impa`（`p9-impa`） | assign.ts・source.ts・split.ts・rig-design.md・rig-io.test.ts | 下の B1〜B7 |
| IMPORT-B `a9785bb51963c758a` | `am9-impb`（`p9-impb`） | character.ts・package.ts・store.ts・util/unzip.ts・rig-char.test.ts | 下の C1〜C5 |
| WORKER `a9f4440487e0e60c9` | `am9-worker`（`p9-worker`） | handler.ts・png-browser.ts・rig-ui.test.ts | 下の D1〜D4 |
| PANEL `a23aecd8c5d788a23` | `am9-panel`（`p9-panel`・63772f3 は取り込み済み） | panel.ts・panel-model.ts・shortcuts.ts・e2e-rig.mjs・e2e-shell.mjs・2 試験 | 下の E1〜E4 |

作業フォルダはどれも `D:\AI\worktrees\` の下。済んでいる担当: STAGE `a4aaffae831d7e1d9`・SECT-A `a837204af729a2687`・SECT-B `a3c1ee295237d3fcc`・MOTION `a2f7f1b0d579fcc9c`。

### A. エンジンと書き出し（ENGINE。`export/` と `presets/front.ts` はこの件に限って触ってよいと伝えてある）
1. 縮小の書き出しで細い線が消える（`raster.ts`。0.25 倍で 1px の線の α が 0）。`scale < 1` は出力 1 画素あたり ceil(1/倍率) 角の点を平均。等倍以上は今と画素一致。
2. `itemsBounds` を上下左右 1px 広げる（回した角の縁ぼかしが切れる）。
3. 1 回きりの動きは、最後のコマを必ず 時刻 = 長さ にする（8 コマ／秒の被ダメージが基準に戻らない）。
4. 繰り返す動きは コマ数 = round(長さ × fps)・時刻 = i × 長さ / n（等間隔）。3・4 は `bakeFrames` と `export/run.ts` が同じ関数を使うこと。
5. 「倒れる」（`presets/front.ts` の `down`）の終わりで右手が足もとより 140px 下に出る。足もとより下へ 腰→首の 6% を超えない。試験の除外を外す。
6. `mannequin.ts` の `paint` が、関節を大きく動かした自分の素体で `RangeError`。幅か高さ 1 未満の形は飛ばす。
7. 見積もり（`measureExport`）と実際（`runExport`）のコマの大きさを完全に一致させ、描いたコマを持ち続けない（上限の 1 億画素で 約 1.2GB 載る）。
8. シートの JSON の `meta.scale` を文字列 `"1"` に（Aseprite の形）。倍率は `meta.assetmaker.scale` へ。
9. GIF の 1 コマの時間を、誤差を次のコマへ送る形で配る（30 コマ／秒が 約 11% 速い）。JSON の `duration` も同じ。
10. 同じアニメーションの id の重複を `runExport` の入口で除く。

### B. 取り込み（IMPORT-A）
1. レイヤー名 `constructor`・`Constructor`・`constructorL` で `buildCharacter` が落ちる（`assign.ts` の辞書が素の `{}`）。`Map` か `Object.create(null)`。
2. 「左足」「右足」が常に足先に入る。同じ側に 太もも・すね・足先が無ければ脚 1 枚として扱う（腕と手も同じ決まり）。`rig-design.md` §3 に 1〜2 行。
3. PSD のレイヤーの不透明度を α に掛ける。合成モードが通常以外の枚数を notes に出す。
4. `readPsd` に `skipCompositeImageData: true`。レイヤーの大きさの合計 4 億画素・2,000 枚で `too_large`。
5. 取り込みの入口で名前を 40 字に切る。
6. `splitLimbs` の円の中で二重に持つのは α = 255 の画素だけ（半透明の縁が濃くなる）。
7. `rig-io.test.ts` の fillHidden の縁の色の検査（`A&&B&&C || (D&&E)`）を意図どおりに直す。1〜6 の検査を足す。

### C. 保存と開き直し（IMPORT-B）
1. `src/util/unzip.ts` に上限（合計 512MB・4,096 項目・1 項目 256MB。展開しながら数える）。`unpackCharacter` は要る項目だけ展開。
2. `.amchar` の中身を確かめる（画像の長辺 4096・幅と高さ 1〜4096 の整数・位置が有限・スキンの pick は実在のスロットと絵だけ・名前 40 字・未割り当て 256 枚まで）。`cleanName` を `character.ts` から export。
3. `applySkin` は `Object.hasOwn` で実在のスロットだけ。
4. `store.commit`: preview の前と同じ物なら履歴を積まない。
5. 敵対的な入力の試験を足す。

### D. PNG と handler（WORKER）
1. `png-browser.ts` の `decodePng`: 長辺 8192・1,678 万画素を超える IHDR は `too_large`。展開は IHDR から出した大きさで打ち切る。チャンクの CRC を照らす。壊れた IDAT で未処理の rejection を出さない。
2. `handler.ts` の `measure`・`export` の入口で設定を正す（fps は選択肢のどれか・scale 0.25〜2・padding 0〜16・maxSheet 256〜4096・id の重複と実在）。
3. `RigError` の code がそのまま返る（`too_large` が `internal` に化けない）。
4. `rig-ui.test.ts` の「中身が壊れた PNG」を `bad_file` の `RigError` で見る。

### E. 枠（PANEL）
1. `loadSample`・`openFile`・`importFromParts`・`addImageVariant` の例外は reject せず段の中の 1 行へ。
2. `addImageVariant`: 長辺 4096 超は足さない。ファイル 64MB 超（`.psd`・`.amchar` は 512MB）は読む前に断る。
3. 4096 角の PNG の復号時間を測り、200ms を超えるなら `setBusy`。
4. ショートカットの組の名前「10 アニメ」を、ほかと同じ番号なしの「アニメ」に（`shortcuts.ts`・`shell.test.ts`・`e2e-shell.mjs`）。

採用しなかった指摘（記録だけ）: PSD の書き出し → 読み戻しで関節・スキンが落ちる（仕様。`.amchar` が正）・まばたきが 2 値（仕様）・fillHidden が半透明越しに見える（Phase 12 で LaMa に置き換える時に見直す）。

## 3. その後の手順

1. 上の直しを取り込む（`git merge --no-ff assetmaker/p9-<名前>`）。`test:all` に rig の 5 本を足す。`tests/out/review-*` を消す。`tsc` 0・`test:all`（静かな時）・`npm run build`。
2. 確認の場所を起こす: `preview_start` の名前 `am-p9-preview`（5192 + AI 5183。`D:\AI\.claude\launch.json` に一時的な項目がある。**片付けで消す**）。`am-p9\ai-server\.venv` は作成済み。モデルは `D:/AI/models/assetmaker`（SAM 2.1 Small）を読むだけ。
3. 通し 16 本を流す（既存 12 + `rig`・`rig-stage`・`rig-parts`・`rig-motion`）。`view` と `shell` の失敗を調べる（scratchpad の `p9\reg1\` に出力がある。scratchpad が消えていたら流し直す）。
4. 画面を自分の目で見る: 幅 1440・1280・1000・827・375 × 明／暗。375px は ①③ を見て崩れなし。**画面の独立レビュー（Review C）はまだ出していない。**
5. 本番へ: `POST http://127.0.0.1:8789/api/tools/stop` `{"id":"assetmaker"}` → `D:\AI\tools\vectorize\repo` で `assetmaker/p9` を早送りで取り込む → `npm run build` → `/api/tools/launch`。5180 / 5181 で通し。Oracle は再起動しない。push はしない。
6. `D:\AI\tools\vectorize\README.md` に「## アニメ（Phase 9・10・…・枝 `assetmaker/main` <id>）」を Phase 8 の節の後へ。メモ `vectorize-tool.md` を更新。
7. 片付け: worktree `am9-*` 12 個と枝 `assetmaker/p9-*`・`launch.json` の `am-p9-preview`・確認用のサーバ・ブラウザのタブ。空の `D:\AI\worktrees\am-p8` も。

## 4. クオリティを上げる・広げる候補（Rii2 の「進めて」の対象。推奨の順）

1. **上の §2 を全部入れる**（落ちる入力と書き出しの画質。これが先）。
2. **本物の 08 パーツ → 10 の取り込み**を通しで確かめる（`fillHidden` 込み。まだ人形と SD でしか見ていない）。
3. **書き出しを実物のエンジンで開く**: Godot の `SpriteFrames`／Unity の Aseprite 取り込みで JSON が読めるか（今は形を合わせただけ）。
4. **動きの追加**（データだけで足せる）: しゃがみ・ガード・魔法・泣く・座る・横向きの倒れる。`src/rig/presets/` の DSL。
5. **素体の追加**: Rii2 のテンプレート画像が届いたら合わせる。斜め向きは Phase 15。
6. 計画書 `plan-v2.md` の Phase 11〜15（メッシュ変形・AI の自動化・タイムラインと IK・独自ランタイム／Godot／DragonBones／動画・斜めと四足）。Phase 単位で Rii2 に確認してから。

## 5. 守ること（この件で効いた物だけ）

- **モデルのダウンロードは Rii2 の許しが要る**（ファイル名・出所・大きさを書いて聞く）。許しがあるのは SAM 2.1 Small だけ。Tiny（156MB）は許し無し。後の Phase の候補: LaMa 約 0.2GB・アニメ用の姿勢推定 約 0.25GB・See-through 約 14GB。
- **Nano Banana 3 に無料の API 枠は無い**。使うなら Phase 12 で、Rii2 が鍵を入れる任意の機能として。絵を外へ送るのは本人の同意が要る。
- Spine・Live2D の形式は書き出さない（ライセンス）。
- 実装と試験は `model` を明示した担当（sonnet）。主は設計・検証・レビュー・取り込み。担当には: `git stash`・`git clean`・`reset --hard`・枝の切り替え・push・依存の追加をしない／絶対パス／本番の木で試験を回さない／自分が起こした物だけ止める。
- `git commit` は、それだけの Bash 呼び出しで（`-n` を含む呼び出しはフックが止める）。
- `main.ts` を割らない。既存の機能を壊さない。AI サーバは今回触っていない。
- Oracle の GPU は読むだけ（GET）。`/api/gpu/open|close|free` を呼ばない。
- ブラウザの枠が隠れている間は CSS の transition が途中で止まって見える（「読み込み」タブが光って見えたのはこれ。不具合ではない）。

## 6. 聞かずに決めた物（最終報告に載せる）

設計書 §11 の物に加えて: 画面を 5 人に割った（`ui-types.ts`）・② の一覧でスロット単位の操作・ガイドだけの PSD は `empty`・スキンの「今の見た目で上書き」を足した・素体の名前（正面の標準／正面の SD／横向き）・ステージは `stepAuto` を生で回す・レビューの採否（§2）。
