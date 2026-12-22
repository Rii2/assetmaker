# スタジオの契約（ポーズ操作・タイムライン・自分の動き）— 2026-12-20

計画は Rii2 承認済み（提案 `D:\AI\tools\vectorize\docs\anim-next-proposal-20261220.md` の第 1 弾）。型の正本は `src/rig/pose-types.ts`・`src/rig/types.ts`・`src/rig/ui-types.ts`（主が持つ・担当は編集しない）。

## 1. 決まり

- プリセット（builtin）は読み取り専用。直すときは「複製して直す」で自分の動き（`user-…`）を作る。データの形は `RigAnimation` のまま（`baseId` だけ足した）。
- スタジオ = `view.studio === true` の間。animId は自分の動きの id。ステージはポーズ操作、ステージの下にタイムライン。**自動の動き（呼吸・まばたき・揺れ）と接地は掛けない**（再生・書き出しでは今までどおり掛ける）。② は今のまま（回る中心を合わせる画面）。
- ポーズ操作で変えるのは rot と root の tx/ty だけ。sx/sy は触らない（骨の長さは変わらない）。
- 掴んだ関節と動く物は `pose-types.ts` の `GrabKind`。手首・足首 = 2 本の IK・ひじ・ひざ・胸・首・頭 = 親を回す・腰・足もと = 全身（ピンは残す）・目・眉・口・揺れ物・上腕と太ももの付け根 = 掴めない（揺れ物・頭・手・足の向きは回す取っ手か矢印キー）。
- 可動域は向きごとの既定（`limits.ts`）か `RigTemplate.limits`。**組み込みの 22 種の全キーが既定に入る**ように値を決める（試験で押さえる）。`view.limitsOn` で外せる。
- キーは 1/24 秒に吸着。ポーズを付けると、変わった骨（`changedBones`）だけ今の時刻に打つ。繰り返す動きは 0 と長さをそろえる。
- 履歴はキャラクターと自分の動きで 1 本（`store.commitMotion` など）。
- 自分の動きは localStorage `assetmaker.rig.motions`（200 件まで）・`.amchar` の `motions.json`・`.ammotion`（1 件の JSON）。
  - `.amchar` に入れるのは、書き出しの依頼の `animations` のうち `builtin === false` の物（枠が自分の動きも渡す）。開くと `unpacked.motions` で返し、枠（panel.ts）が `store.importMotions` で足す。
- `package.json` の `test:all` には主が足す（担当は package.json を触らない）。

## 2. 持ち主（2 人が同じファイルを触らない）

| 担当 | ファイル |
|---|---|
| POSE | 新 `src/rig/limits.ts`（`limitsFor`・既定の値）・新 `src/rig/pose-edit.ts`（`grabKind`・`jointWorld`・`dragJoint`・`rotateBone`・`clampPose`・`mirrorPose`・`changedBones`）・`src/rig/templates.ts`（必要なら）・新 `tests/rig-pose.test.ts` |
| KEYS | 新 `src/rig/motion-edit.ts`（`setKeysAt`・`deleteKeys`・`moveKeys`・`setEase`・`keyTimes`・`newMotion`・`duplicateMotion`・`setDuration`・`motionToJson`・`motionFromUnknown`）・新 `src/rig/presets/poses.ts`（`POSE_LIBRARY`）・`src/rig/store.ts`・`src/rig/package.ts`・新 `tests/rig-keys.test.ts`・`tests/rig-io.test.ts`・`tests/rig-ui.test.ts`（store の部分） |
| STAGE（第 2 波） | `stage.ts`・`stage-model.ts`・`stage-draw.ts`・`src/shell/shortcuts.ts`・`tests/rig-stage.test.ts`・`scripts/e2e-rig-stage.mjs` |
| TIMELINE（第 2 波） | 新 `src/rig/ui-timeline.ts`・新 `src/rig/timeline-model.ts`・`panel.ts`（配線・`animations()` に自分の動き）・css（`src/rig/` の rig の css に足す）・新 `tests/rig-timeline.test.ts` |
| SECT（第 2 波） | `ui-motion.ts`・`ui-motion-model.ts`・`ui-motion-dom.ts`・`ui-bones.ts`（② の注記 1 行だけ）・`tests/rig-ui2.test.ts`・`scripts/e2e-rig-motion.mjs` |

関数の名前と形は `pose-types.ts` の型どおり（`export const dragJoint: DragJointFn = …` のように型を付ける）。

## 3. 画面（第 2 波）

- **ステージ（スタジオの間）**
  - 掴める関節の丸（今の ② と同じ見た目）。ドラッグ → `dragJoint` → `setKeysAt`（変わった骨）→ `store.previewMotion`。離したら `store.commitMotion(…, 'ポーズを付ける')`。Esc で取り消し。
  - ピン: 手先・足先の関節をダブルクリック、または選んで P で切り替え（`view.pins`）。ピンの印を描く。
  - 選んだ骨に回す取っ手（ドラッグで回す・`rotateBone`）。矢印 ←→ で ±1 度（Shift で ±5 度）。[ ] で骨を選ぶ（今と同じ）。K = 今の時刻に選んだ骨のキーを打つ。
  - 可動域の端に当たっている間、その関節に弧を出す。
  - `view.onion` のとき、前と後ろのキーの姿勢を 25% で重ねる。
  - `seek`・`onTime`・`timelineHost`（再生の帯のすぐ上・スタジオの間だけ見せる）。
- **タイムライン**（`timelineHost` の中・高さは畳んで 1 行＝約 72px・開いて最大 240px でその場スクロール）
  - 上の行: 動きの名前・長さ（秒）・繰り返し・接地・オニオン・可動域・左右の写し・ポーズのコピー／貼り付け・ポーズ集 ▾・「終わる」。多い物は `…` に畳む。
  - 行: 「全部」1 行（既定）→ 開くと体の 7 区分（体・頭・左腕・右腕・左脚・右脚・揺れ物）→ 骨ごと。
  - キーの印（◆）: クリックで選ぶ・Shift で足す・ドラッグで動かす（1/24 秒に吸着）・Delete で消す・右クリックか `…` で補間 5 種。
  - 時刻のつまみ（`stage.seek`）。目盛りは 0.25 秒ごとに細線・1 秒ごとに数字。
  - 375px では「全部」の 1 行だけ・上の行は `…` に畳む。
- **③ 動きと着せ替え**
  - プリセットの格子の下に「自分の動き」（この向きの物・N 件でその場スクロール）と「新しい動き…」（名前・長さ 1.0 秒・繰り返し）・「動きを読み込む…」（.ammotion）。
  - プリセットを選んでいる間、格子の下に「この動きを複製して直す」（`duplicateMotion` → `store.addMotion` → `setView({ animId: 新しい id, studio: true })`）。札ごとの `…` は付けない（情報を減らす）。
  - 自分の動きの札の `…`: 直す（スタジオ）／名前を変える／複製／書き出す（.ammotion）／消す（危険の色・確かめてから）。メニューは `ui-a-kit.ts` の `showMenu`。
- **枠（panel.ts・TIMELINE）**: `animations()` = その向きのプリセット + `store.motions` のその向きの物。`.amchar` の保存の依頼の `animations` に `store.motions` を渡す（今は `[]`）。開いた時の `unpacked.motions` を `store.importMotions(…, '動きを読み込む')` で足し、足した数を知らせる。スタジオ中に動きが消えたら（元に戻す・消す）`studio: false`。
  - ② の注記に「（回る中心の位置。絵は動きません。ポーズは ③ のスタジオで）」を足す。

## 4. 守ること

- 既存の機能・試験・検査を弱めない。`main.ts` を割らない。依存とモデルを増やさない。
- `git stash`・`git clean`・`git reset --hard`・枝の切り替え・push をしない。`git commit` はそれだけの Bash 呼び出しで（`-n` を含むコマンドと同じ呼び出しにしない）。
- 本番の木（`D:\AI\tools\vectorize\repo`）で何もしない。自分の worktree だけ。
- 背景の仕事は残さない（preview を起こしたら自分で止める）。

## §5 レビュー後の直し（2026-12-20）
- **時刻の吸着**は `snapMotionTime(anim, t)`: 1/24 秒の格子・今の動きの全部のキーの時刻・0・長さのうち一番近い時刻。プリセットを複製した動き（キーが格子の外）でも、そのキーちょうどに立てて直せる。つまみ・seek・目盛り・setKeysAt・moveKeys の行き先・タイムラインの ←→ はどれもこれ。
- **繰り返しの継ぎ目**は `closeLoop(anim)`: 全部の骨のトラック（rot・tx・ty・sx・sy）とスロットのトラックの、長さの値を 0 の値にそろえる。「繰り返し」を入れた時・長さを変えた後に使う。
- **左右の写し・ポーズの貼り付け**は `setKeysAt(…, { props: ['rot','tx','ty','sx','sy'] })` で、hip などの tx・ty・sx・sy も写す。ポーズ操作は今どおり rot と root の tx/ty だけ。
- **ポーズ集**も `props` を付けて当てる（`applyPoseAt`）。姿勢に無い位置・大きさ（しゃがみの hip.ty など）は基準へ戻る。（2026-12-23）
- **複数のキーの移動**は、繰り返す動きではまとまりごと 1/24 秒〜最後の格子で止める（`clampMoveDt`。1 つずつ端で止めると重なって消えるため）。何も変わらない `moveKeys`・`setEase` は同じ物を返し、履歴を積まない。（2026-12-23）
- **可動域が 180 度より広い骨**（横向きの上腕 [-203, 45] など）: 足す角度は ±360 度の表し方のうち可動域に入る物を選ぶ（最短に丸めてから止めない）。回す取っ手は、ドラッグの間の角度を巻き戻さずに積む。
- **localStorage の容量超え**: 書けなかった時は書けた事にしない・`store.motionsSaveFailed` が true・枠が「ブラウザに保存できませんでした。.ammotion か .amchar に書き出してください」を 1 回知らせる。
- **キーボード**: スタジオのキー（←→・K・P）は、ステージ（タイムラインの置き場を除く）か何も選んでいない時だけ取る。タイムライン・メニュー・右の欄にフォーカスがある時は取らない。
- **矢印で回した保留の 1 手**（600ms）は、どこかを押した時（document の pointerdown・capture）・動きや段や素体が変わった時・元に戻す／やり直すの前に、押した時の動き（id）で積む。
- 2 本目の指（pointer）は、引いている間は無視する。
