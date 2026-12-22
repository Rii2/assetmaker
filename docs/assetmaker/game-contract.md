# ゲームへ渡す（Phase 14 の残り）の契約 — 2026-12-23

`plan-v2.md` の Phase 14「ゲームと動画へ」のうち、残っていた所を作った。枝 `assetmaker/game-export`（`fix/review-bugs`〔PR #4〕の上）。

| 作った物 | 場所 |
| --- | --- |
| Web ゲーム（自分の形式 + 再生プログラム + 試すページ） | `src/rig/export/web.ts`・`src/rig/web/amrig-player.js`・`demo.html` |
| DragonBones 5.5 | `src/rig/export/dragonbones.ts` |
| パーツ別シート（実行時に重ねるアバター用） | `src/rig/export/partsheet.ts`・`src/rig/web/amparts-player.js` |
| 09 一括の「キャラクター」 | `src/batch/tab.ts`・`rig-panel.ts`・`rig-model.ts`・`rig-runner.ts`・`rig-sink.ts`・`rig-port.ts` |
| 作業場どうしの「送る」 | §6 |

Godot（SpriteFrames）と MP4・WebM は前からある物のまま。**Spine と Live2D は、ライセンスのため作らない**（`plan-v2.md` §2.3）。

## 0. 守ったこと

- 依存（npm・Python）は増やしていない。再生プログラムも依存なし・ビルドなしで読める。
- 既存の書き出しの中身と設定は変えていない。④ の種類の並びは 3・3・2・2・2（2 段目がゲーム用）。
- 絵も動きも外へ送らない。

## 1. 共通

- 種類は `RigExportKind` の `'web' | 'dragonbones' | 'parts'`。入口は `export/game.ts`（`measureGame`・`runGame`）で、worker の `handler.ts` から呼ぶ。再生プログラムの中身は `rig-worker.ts` が `?raw` で読んで渡す（`GameFiles`）。
- `RigExportJob.allVariants`（既定で入）: 全部の替えの絵とスキンを入れる。切ると、選んだスキンで出る絵だけ（閉じ目・開いた口は残す）。`export/look.ts` の `collectLook`。
- 絵は切り抜いて詰める（`export/atlas.ts`・MaxRects・間 2 px・縁に透明 1 px）。1 枚の上限は 4096 角。**画素の合計が 1 億を超えたら描く前に断る**（見積もりも「大きすぎます」）。ページは 1 枚ずつ描いて符号化し、全部を同時に持たない。
- 依頼の `loose: true` は、ZIP にまとめずにファイルのまま返す（一括が使う）。
- 背景の色・左右反転・余白は効かない（ゲームの側で付ける物）。コマ数はパーツ別シートだけに効く。

## 2. Web ゲーム

### 2.1 ファイル

`<名前>.amrig.json`・`<名前>.png`（足りなければ `_2`・`_3`…）・`amrig-player.js`（ES モジュール）・`amrig-player.global.js`（`<script src>` 用・`window.AmRig`）・`demo.html`（1 つのファイルで動く。ダブルクリックで開ける）・`README.txt`。

### 2.2 JSON（`format: 'assetmaker-rig'`・`version: 1`）

型は `src/rig/web/amrig-player.d.ts` の `RigDoc`。座標は書き出したときのキャンバスの画素・y は下向き・角度は度（正 = 時計回り）。

| 項目 | 中身 |
| --- | --- |
| `needs` | 再生に要る追加の機能の名前。**今は出さない**。知らない名前があれば、再生プログラムは読むのを断る |
| `origin` | 足もと。`draw(ctx, x, y)` の x・y がここに来る |
| `unit` | 腰 → 首の長さ。キーの `tx`・`ty` の 1 |
| `scale` | ページの画素 ÷ キャンバスの画素 |
| `bounds` | 全部の動きとスキンで絵が届く範囲（足もとが 0,0） |
| `bones[]` | 親が先。`x`・`y` = 関節・`rot` = いつも足す角度（基準の姿勢の寄せ `poseMatch`）・`sway` = 揺れのばね |
| `slots[]` | 奥 → 手前。`images` = 入れられる絵・`use` = 最初の絵（null = 出さない）。**絵の無いスロットも入れる**（ゲームの中で武器や帽子を持たせる `addImage` のため） |
| `images[]` | `src` = ページの中の `[x, y, w, h]`・`at` = キャンバスの上の `[x, y, w, h]`・`tag` = 閉じ／開きの印・`hull` = 不透明な所の凸包（接地する動きがあるときだけ） |
| `skins[]` | `pick` = スロット → 絵の id（null = 脱ぐ・無い項目 = 変えない）・`alts` = そのスキンの閉じ・開きの絵（色違いの目や口） |
| `motions[]` | 動き。**コマに焼かず、キーのまま**: `bones[骨][rot・tx・ty・sx・sy] = [[時刻, 値, 変わり方?], …]`（省略 = inOut）。`slots` = 透け・印・重なり順。`ground` = 接地。`events` = 合図 |
| `ground` | 接地の測り方（あるときだけ）: `skip` = 数えないスロット（しっぽ）・`lift` = 頭が地面より下へ出たら、この骨を起こす（四足） |
| `auto` | 自動の動きの強さ（呼吸・まばたき・揺れ）。ゲームの中で毎フレーム計算する |

読む側は、知らない項目を無視してよい。項目の意味を変えるときは `version` を上げる。

### 2.3 再生プログラム

```js
import * as AmRig from './amrig-player.js';
const asset = await AmRig.load('hero.amrig.json');
const hero = asset.create({ play: 'idle' });      // 何体でも（絵は共有）
hero.play('attack', { then: 'idle' });            // 1 回きり → 戻る。fade（既定 0.15 秒）で混ぜる
hero.play('wave', { layer: 1 });                  // 歩きながら手を振る。hero.stop(1) で外す
hero.setSkin('赤'); hero.setSlot('hairFront', 'ショート');
const sword = asset.addImage('itemR', { image, x: 120, y: 300 }); hero.setSlot('itemR', sword);
hero.on('event', (e) => { if (e.name === 'hit') … });
hero.moveTo(x, { scale: 0.5, flipX });            // 進む・止まるに髪や服が付いてくる
hero.update(dt);                                  // 秒
hero.draw(ctx, x, y, { scale: 0.5, flipX });      // Canvas 2D
hero.items();                                     // Pixi・Phaser などで描くための、絵と行列の並び
hero.point('handR', { scale: 0.5, flipX });       // 効果や名札を付ける位置
```

- 計算は編集画面（`skeleton.ts`・`anim.ts`・`auto.ts`）と同じ。**片方を直したら、もう片方も直す**。`tests/rig-game.test.ts` が、全部の素体 × 全部のプリセットを毎コマ比べて見張る。
- 大きな `dt`（別のタブから戻った）でも、揺れの計算は 0.1 秒までしか進めない。合図は落とさないが、何周もした分は 1 周にまとめる。
- 合図を受けた関数の中で別の動きを始めたら、前の動きの残りの合図は出さない。

### 2.4 合図（events）

`RigAnimation.events = [{ t, name }]`。付いていればそれだけを出す。**付いていなければ動きから読む**（`motionEvents`）:

| 名前 | いつ |
| --- | --- |
| `step` | はっきり上がった足が地面の高さへ戻った（歩き・走り） |
| `land` | 両足がいっしょに戻った（ジャンプ） |
| `hit` | id に attack を含む動きで、手足の先がいちばん速い |

自分の動きの `events` は `.ammotion`・`.amchar` に残る。画面で合図を付ける所はまだ無い（ファイルに書けば使われる）。

### 2.5 メッシュと重みの場所

なめらかな変形（Phase 11・`p11-contract.md`・別の枝）を入れるときの決まりだけ先に置く。

- 網を持つ絵は `images[].mesh` に入れる（この名前は、ほかの用に使わない）。骨の重みで曲げる物は `needs: ['mesh']`、鎖で揺れる物は `needs: ['soft']` を付ける。古い再生プログラムは、崩れた絵を出さずに「新しい再生プログラムが要ります」と断る。
- それまでは、`deform.enabled` のキャラクターを書き出すと硬いパーツの動きになり、そのことを知らせる（`runGame` の `onNote`）。見た目どおりに欲しいときは、スプライトシートなどのコマに焼く種類を使う。

## 3. DragonBones 5.5

- ファイル: `<名前>_ske.json`・`<名前>_tex.json`・`<名前>_tex.png`（足りなければ `_tex_2`…。全部の `_tex.json` の `name` は同じ）・`README.txt`。
- 相手の形式に呼吸・揺れ・接地は無いので、**30 コマ／秒で焼いてから**、直線でつないで変わらないキーを間引く（角度 0.1 度・位置 0.1 px まで）。となりのキーの角度の差は 150 度まで（再生側が短い方へ回るため）。
- 1 つのアーマチュア。スキンの先頭は `default`（今の見た目）。スロットの `display` の番号は 0 = 今の絵・1 = 閉じ・2 = 開き・3 から = 全部の替えの絵（`allVariants` のとき）。
- 再生側は `play` のたびに `displayIndex` を戻す。絵を 1 つだけ替えて残す方法は README に書いた（`displayController`）。
- 確かめ方: DragonBonesJS（MIT）の読み取り部（`ObjectDataParser`）を読んで、同じ読み方を試験の中に小さく書き直し、全部のコマで編集画面の絵の並びと位置を比べる。**本物の再生プログラムや Cocos・Egret などでは、まだ開いていない。**

## 4. パーツ別シート

- ファイル: `<名前>.parts.json`・`<名前>/<スロット>_<絵>.png`・`amparts-player.js`（と `.global.js`）・`README.txt`。
- 1 つのスロットの絵は、どの替えの絵も**同じ大きさ・同じ並び**のシート。髪型や服は、ファイルを差し替えるだけで位置も動きもそろう。使う絵だけをあとから読める（`asset.need`）。
- 体の動き・揺れ・接地は、最初の見た目で 1 回だけ計算して全部の絵に使う。だから服を替えても体の動きは変わらない（長い髪に替えても、揺れは最初の髪と同じ）。
- `parts.json`: コマ f の絵は `((f % cols) × w, floor(f / cols) × h)` から `w × h`、置く場所は足もとから `(x, y)`。`slots` の順に重ね、`order` にある範囲だけその並びで重ねる。`motions[]` = `from`〜`to` のコマ・`loop`・`events`。

## 5. 09 一括の「キャラクター」

- 09 の上の切り替えで「画像」と「キャラクター」を選ぶ。初めは「画像」（今までの物はそのまま）。どちらかが動いている間は、もう片方へ切り替えない。
- 入れる物: `.amchar` と PSD（200 体まで）。PSD は、選んだ素体と、**10 アニメの ① と同じ取り込みの設定**で組む。
- 1 つの仕事 = キャラクター 1 体 × 種類 1 つ。スキンと動きは、その中に全部入る。種類は Web ゲーム・DragonBones・パーツ別シート・スプライトシート・Godot・GIF・キャラクター（.amchar）。
- 動きは名前で選ぶ（「歩き」は、正面なら `walk`・横向きなら `side-walk`）。その向きに無い動きは一言で知らせる。
- 保存先は `<キャラクター>/<種類>/…`。**前からあるファイルは上書きも削除もしない**。同じ名前のフォルダがあれば `web (2)`。
- **続きから**: 書き終えたフォルダの最後に `assetmaker-done.json`（印）を書く。印の `key` は、元のファイルの中身と、結果を決める設定（素体と取り込みの設定を含む）の SHA-256。次に同じフォルダへ走らせると、印が同じで、全部のファイルが同じ大きさで残っている仕事は「前回済み」で飛ばす。ページを閉じても続けられる。書き出しの中身が変わる直しをしたら `RIG_BATCH_VERSION` を上げる。
- 1 体が失敗しても、ほかは最後まで。続けて 2 件書けなければ止める。ZIP（500 MB まで）は、入り切らない仕事を 1 つも書かずに止める。
- まとめ: 画面の 1 行（「12 体 × 3 種類のうち 34 が完了・失敗 2（…）」）と CSV（ZIP には `まとめ.csv` として入る）。

## 6. 作業場どうしの「送る」

「保存して、別の画面で開き直す」が要った所に足した。どれも、開いている物があれば今までと同じ確かめを出す。

| 送り元 | 送り先 | 押す所 |
| --- | --- | --- |
| 06 レイヤー | 10 アニメ | 「保存と書き出し」の「動きへ送る（10 アニメ）」 |
| 開いている画像 | 10 の替えの絵 | ③ の「開いている画像を足す」（縦横の比が同じなら、キャンバスの大きさに合わせる） |
| 10 アニメ | 06 レイヤー | 「…」の「06 レイヤーで開く」 |
| 10 アニメ | 09 一括 | 「…」の「09 一括へ送る」（自分の動きも入る。直して送り直すと入れ替わる） |
| 09 の結果 | 04・06 | 行の「開く」（PNG）・「06 で開く」（PSD） |

前からある物: 08 → 06・08 → 10。まだ無い物: 07 の PSD → 06・10（08 → の方で足りるため）。

## 7. 試験

- Node（依存なし）: `tests/rig-game.test.ts`（編集画面との一致・形式・再生・合図・DragonBones・パーツ・詰め方）・`tests/batch-rig.test.ts`（計画・保存先・中止と続き・許可切れ・ZIP・まとめ）。
- 通し（Edge）: `scripts/e2e-rig-game.mjs`（④ から書き出した ZIP を本物のページとして開き、絵が出て動くこと・09 の「キャラクター」・フォルダへの保存と続き）・`scripts/e2e-handoff.mjs`（§6）。
- 速さや重さは、大きな絵（4096 角 × 数十枚）では測っていない。
