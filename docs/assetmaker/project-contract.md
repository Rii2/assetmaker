# なくならない保存の契約 — 2026-12-23

作りかけが消えないようにする 3 つの仕組み。枝 `assetmaker/safe-save`（`assetmaker/base-all` = #3・#4・#5・#8・#6・#7・#9 を重ねた物の上）。

| 作った物 | 場所 |
| --- | --- |
| 自動の控え（10・11・01〜08） | `src/project/drafts.ts`（置き場）・`autosaver.ts`（段取り）・`draft-rows.ts`（「前回の続き」の行） |
| 作品ファイル `.amproj` | `src/project/work.ts`（形）・`handler.ts`・`project-worker.ts`・`client.ts`・`refs.ts`・`session.ts`（保存と開く） |
| 画面とのつなぎ | `src/main.ts` の `[P12]`・`src/rig/panel.ts`・`src/scene/panel.ts` の `work: WorkPart` |

## 0. 守ったこと

- 依存（npm・Python）は増やしていない。何も外へ送らない（控えはこの PC のブラウザの中・IndexedDB）。
- `.amchar`・`.amscene` の形は変えていない。前に保存したファイルはそのまま開ける。

## 1. キー

| 画面 | Ctrl+S | Ctrl+O | Ctrl+E |
| --- | --- | --- | --- |
| 01〜08 | 作品を保存（.amproj） | 画像・作品を開く | 07 の設定で書き出す |
| 09 一括 | 作品を保存 | 画像・作品を開く | — |
| 10 アニメ | キャラクターを保存（.amchar） | PSD・.amchar を開く | — |
| 11 動画 | 動画の作品を保存（.amscene） | .amscene・素材を開く | — |

**前との違い: 01〜08 の Ctrl+S は書き出しだった。書き出しは Ctrl+E に移した。** ブラウザの既定の動き（保存・開く）はどの画面でも止める。ダイアログが開いている間は、どれも走らせない。

## 2. 自動の控え

- 画面ごとに別の DB（`assetmaker.rig`・`assetmaker.scene`・`assetmaker.work`）。中身は `.amchar`・`.amscene`・`.amproj` と同じバイト列。
- 1 つの DB に 3 つまで（`a`〜`c`）。1 つのタブが 1 つを使い、ほかの控えは「前回の続き」として残す。3 つともふさがっていたら、いちばん古い物を使う。タブの見分けは Web Locks。
- 手が止まって 3〜4 秒で書く。書くのに時間のかかる作品では、かかった時間の 10 倍（2 分まで）あける。画面が隠れたときはすぐ書く。引いている途中・実行中は書かない。
- 1 回の書き込みは 1 つの transaction。途中で失敗したら、前の控えが残る。
- 残す物が無くなったら消す: ファイルに保存した・元の中身に戻した・捨てた。画像を開いただけ（何も直していない）なら残さない。
- 書けないとき（空きが足りない・ブラウザの上限）は 1 回だけ知らせ、Ctrl+S でファイルに残すよう案内する。1 分ごとと次の変更で試し直し、書けたら元に戻る。
- 閉じるときの確認は、**控えにまだ入っていない変更があるときだけ**出す。
- 絵は 1 度だけ worker に渡し、PNG にした物を覚えておく（`refs.ts`・`handler.ts`）。骨だけ直したときは、絵を圧縮し直さない。約束: **絵（RGBAImage）とバイト列は書き換えない。変えるときは新しい物を作る。**

## 3. 作品ファイル（.amproj）

無圧縮の ZIP。1.8 GB まで（読むときの上限と同じ）。

| 中 | 中身 |
| --- | --- |
| `work.json` | `{ format: 'amproj', version: 1, name, screen, source, restore, cutout, parts, settings }` |
| `source/image.png` か `source/image.psd` | 元の絵。PSD は、06 で直していなければ元のファイルのまま、直していれば直した後の PSD |
| `restore/image.png`・`restore/diff.png` | 使っている復元の結果 |
| `cutout/image.png` | 使っている切り抜き・線画の結果 |
| `parts/<id>.bin` | 08 のマスク（1 画素 1 バイト・deflate） |
| `parts/<id>.layer.png`・`parts/<id>.layer.bin` | 「AI で全部分ける」のパーツだけ: 隠れた所も入った絵と、見えていた割合（1 画素 1 バイト・deflate）。左上は `work.json` の `layer: [x, y]`（autosplit-contract.md §5） |
| `rig/character.amchar`・`scene/scene.amscene` | 10・11 のファイルをそのまま。取り出せば単体で開ける |

- PNG は自前の読み書き（`src/rig/png-browser.ts`）で、透けた画素の色まで 1 画素も変わらない。canvas は使わない（α を掛けて戻すので変わる）。
- `settings` には復元・切り抜き・ベクターの設定、当てているパレットの色、05 の色の編集が入る。読むときは各画面の `sanitize…` に通す。
- 一部が壊れていても、読める所は開いて、戻せなかった物を知らせる。`work.json` が読めない・新しい版なら、今の作業を変えずに断る。
- 版を上げるのは、前の版のアプリで開くと間違って見えるときだけ。足すだけなら 1 のまま（知らない鍵は読み飛ばす）。

### 新しい画面・中身を足すとき

1. その画面に `WorkPart`（`src/project/part.ts`: `dirty`・`pack`・`open`・`clear`）を持たせる。
2. `work.ts` の `Work` と読み書きに 1 つ足す。10・11 の中身（ライトなど）は `.amchar`・`.amscene` の側に足せば、ここは変えなくてよい。
3. 中身が変わったら `session.touch()`（01〜08）か、その画面の `autosaver.touch()` を呼ぶ。

## 4. 戻らない物

- 復元の仕上げ（強さなど）: 結果はそのまま戻るが、つまみで直すには復元のやり直しが要る。
- 切り抜きの筆と点の跡: 結果と設定だけが戻る。
- 06 の「元の画素に戻す」と、各画面の元に戻す・やり直しの履歴。
- ベクターの結果: 開いた後に同じ設定で作り直す。

## 5. 試験

- `tests/project-autosave.test.ts`: 段取り（書く時期・3 つの控え・保存や移動との重なり・空き不足）
- `tests/project-drafts.test.ts`: 置き場（別のタブとの取り合い・手放した直後・空き不足）
- `tests/project-file.test.ts`: 作品ファイルの行き来・壊れたファイル・worker・`.amchar` のバイト列が変わらないこと
- `scripts/e2e-project.mjs`: 実際の画面で、閉じて開き直す・Ctrl+S・作品ファイル・空き不足
