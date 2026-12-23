# 11 動画（カットを組む動画スタジオ）の契約

10 アニメのキャラを背景の前に置き、動き・カメラ・セリフ・音をカットごとに組んで、音つきの動画に書き出す画面。
コードは `src/scene/` だけに置く。キャラの描画・動き・口パクは `src/rig/` の物をそのまま呼ぶ（写さない）。

## 1. 守ること

- **プレビュー = 書き出し。** 絵は `ScenePainter.paintFrame`、音は `mixRange` の 1 つずつだけ。画面も worker も同じ関数を通る。
- **時刻はコマの番号から決める。** 前のコマに頼らない（どのコマから描いても同じ絵）。揺れものと自動の動きは `PoseTrack` が 0 コマ目から順に計算して覚える。
- **作品（`SceneProject`）は書き換えない。** 編集は `edit.ts` の関数が新しい物を返し、変わらない所は同じ物を共有する。できない編集は同じ物を返す。履歴は作品の並び。
- **枠に対する割合で置く。** x・y は 0〜1、大きさは枠の高さの比。縦横を変えても置き場所が残る。
- 外へは何も送らない。声は今までどおり、この PC の ai-server（127.0.0.1）から。npm の依存は足さない。

## 2. ファイル

| ファイル | 役目 | DOM |
| --- | --- | --- |
| `types.ts` | 型と上限 | なし |
| `edit.ts` / `store.ts` | 編集の関数 / 画面の状態と履歴 | なし |
| `timeline.ts` / `view.ts` | コマの割り当てと切り替え / カメラと置き場所の行列 | なし |
| `pose-track.ts` / `text.ts` / `lips.ts` | 動き・自動の動き・口 / 字幕の折り返し / 録音した声から口 | なし |
| `paint.ts` / `mix.ts` | 1 コマの絵 / 音の混合 | canvas だけ・なし |
| `effects.ts` `bubble.ts` / `layouts.ts` `script.ts` | 効果・吹き出し / 並び・登場・退場・台本 | canvas だけ・なし |
| `lights.ts` | カットの照明（計算は `src/light/`。`light-contract.md`） | なし |
| `package.ts` | `.amscene` の読み書き | なし |
| `export/job.ts` `run.ts` `encode.ts` | 設定・本体・WebCodecs | worker |
| `scene-worker.ts` `protocol.ts` `client.ts` | worker とのやりとり | worker |
| `media.ts` `player.ts` `autosave.ts` | 復号 / 再生 / 作りかけの控え（IndexedDB） | あり |
| `panel.ts` `ui-*.ts` `timeline-model.ts` `scene.css` | 画面 | あり（model はなし） |

共有の所に足した物: `rig/stage-draw.ts` の `drawItems`、`rig/export/mp4.ts`・`webm.ts` の音と色の情報、`rig/export/video.ts` の `chooseVideo`、`RigPanel.getCurrent()`、`shell/` と `main.ts` の `[P11]` 区画。

## 3. 時間

- カットの中の物はカットの頭からの秒。BGM だけ全体の頭からの秒。
- 切り替えは「入ってくるカット」の頭の `duration` 秒に掛かる。その間、前のカットは終わりの先まで動き続ける。**全体の長さは変わらない。**
- カットを分けると、続いている動き・揺れ・繰り返しの音は、後ろのカットで負の `start` を持つ（途中から続ける）。
- 上限: カット 0.2〜120 秒・全体 600 秒・枠 128〜3840 px・12 / 24 / 30 / 60 fps。

## 4. 音

48 kHz・左右 2 本。声・効果音・BGM を `mixPlan` で置き、`mixRange(plan, bank, from, n)` がどの範囲でも同じ結果を返す。声の前後で BGM を `ducking` だけ下げる。0.8 を越える音は丸める。

## 5. 書き出し

- MP4 = H.264 + AAC（作れないブラウザでは Opus にして知らせる）・WebM = VP9 か VP8 + Opus（背景「なし」は透明にできる）。
- 音の頭の余りを入れ物に書き、絵と音の頭をそろえる。AAC は符号化器で違う（Windows の Edge は 0・よくある値は 1024）ので、短い音を符号化して戻して測る（`measureAacDelay`。測れなければ 3 回まで試し、測れた値だけを覚える）。Opus は OpusHead の値。
- ほかに 連番 PNG + WAV（ZIP・3600 コマまで）・WAV・SRT・静止画。
- 1 秒を越える処理は進みと「中止」を出す。

## 6. `.amscene`（版 1）

無圧縮 ZIP: `project.json`（`format: "amscene"`, `version: 1`）・`cast/<id>.amchar`（10 でも開ける）・`images/<id>`・`sounds/<id>`（元のファイルのまま）。
読むときは全部の値を範囲の中に直し、足りない素材は知らせて外す。新しい版は `unsupported`。

## 7. 演出と台本（あとから足した物）

- **効果**（`effects.ts`・`Cut.effects`）: 集中線・流線・ベタフラ・閃光・トーン／雨・雪・花びら／キラキラ・周りを暗く・映画の帯。画面に貼り付き、カメラでは動かない。粒の並びは `seed` と時刻だけで決まる（どのコマから描いても同じ）。`duration: null` = カットの終わりまで。重なりは 背景 → 後ろの効果 → 人と絵 → 前の効果 → 字幕 → 吹き出し。
- **吹き出し**（`bubble.ts`・`Line.bubble`）: ふつう・叫び・心の声・四角、縦書きと横書き。あるときは下の字幕の代わりに出る（SRT には今までどおり入る）。`at: null` は、話している間の全員の顔と先に出ている吹き出しをよけて自動で置く。「字幕なし」の書き出しでも出る。
- **背景の層**: 絵を枠いっぱいに置いて（`makeLayer`）奥行きを付ける。`ImageItem.scroll` は 1 秒に流す量（絵の幅・高さの倍）で、同じ絵を並べてつなぐ。
- **並び・登場・退場**（`layouts.ts`）: キーと動きを置き換えるだけ（新しいデータは持たない）。付け直しても行き先はずれない。
- **台本**（`script.ts`）: 決まった書き方を読むだけで、AI は使わない。名前「セリフ」・名前：セリフ・名前（心の声）・`# 題`・`---`・（ト書き = 使わない）・その他 = ナレーション。
- カットを分けたとき: 効果は負の `start` で続き、流れる絵は `scroll.from` で続く。
- **照明**（`Cut.lighting`・右の欄の ④）: `light-contract.md`。無いカットは今までの描き方だけを通る。
- `.amscene` は版 1 のまま。足した項目は無くてもよく、知らない種類の効果は捨てる。

## 8. 試験

`tests/scene-*.test.ts`（Node）と `scripts/e2e-scene.mjs`（Edge。書き出した MP4・WebM を開き直して、長さ・絵の色・音の始まりを測る）。
