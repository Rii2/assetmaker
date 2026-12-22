# アセットメーカー Phase 2 — PSD のレイヤー別加工・契約

2026-12-18 作成。計画書 [plan.md](plan.md) の PHASE 2、調査 [phase0-survey.md](phase0-survey.md) §2.6・§5 の続き。
型と worker の口の正本は `src/layers/types.ts`（主の持ち物。担当は書き換えない）。

---

## 1. 何を作るか

今ある物（PSD を開く・構造を保つ・表示/不透明度/消去・編集後の保存・高解像度化・履歴）はそのまま残し、次を足す。

| 計画書の項目 | Phase 2 でやること |
|---|---|
| 各レイヤーにアクセス | レイヤーの画素を差し替える仕組み（rev）。1 枚だけ見る（単体表示）。PNG / SVG で書き出す |
| AI アップスケーリング | ①「AI でくっきり」= 同じ大きさのまま AI で直す ②「PSD を高解像度化」で、ぼかしのあるレイヤーを AI で拡大する |
| 背景除去 | 「背景を除く」= 縁の色を透明にする（AI の切り抜きは Phase 5 で同じ口に足す） |
| 減色 | 「減色」= N 色にまとめる（色の境目のなめらかさは保つ） |
| SVG 変換 | 「ベクターで描き直す」= ベクター化して同じ大きさで描き直す ／ 選んだレイヤーを 1 つの SVG（レイヤーごとの `<g>`）に書き出す |
| 輪郭補正 | 「縁を整える」= 透明との境目のにじみ・ギザギザ・太り細りを直す |
| ノイズ除去 | 「ノイズ除去」= 輪郭を残してざらつきを消す（AI なし） |
| 複数レイヤーの一括処理 | 複数選択（クリック・Ctrl・Shift・すべて）→ まとめて適用。グループを選ぶと中身に掛かる |
| PSD 再構築 | 加工した画素を元の構造（名前・グループ・順序・位置・不透明度・描画モード・マスク・クリッピング）へ戻して、新しい PSD として保存。元のファイルは書き換えない |
| （調査で挙げた不足） | レイヤー名の変更。**並べ替えは今回やらない**（キーが位置なので作り直しが大きい。必要なら別途） |

守ること（計画書 §7）: 既存の機能を壊さない／元の画素は消さない（rev 0 にいつでも戻せる）／すべて Ctrl+Z で戻せる／大きな PSD でも 1 枚ずつ処理してメモリを抑える／AI が無くても AI 以外は動く／進み具合を出す／各機能に試験。

## 2. 担当と持ち物

| 系統 | 持ち物（ここだけ編集する） |
|---|---|
| OPS（加工の本体） | `src/layers/ops.ts`・`src/layers/ops/**`・`tests/layers-ops.test.ts` |
| DOC（文書 worker） | `src/psd-doc-worker.ts`・`src/export/psd.ts`・`src/export/psd-composite.ts`（必要なら）・`src/layers/ai.ts`・`src/layers/svg.ts`・`tests/layers-doc.test.ts`・`tests/psd.test.ts`・`tests/composite.test.ts`・`scripts/make-layers-fixture.mjs`・`tests/fixtures/layers/**` |
| UI（第 2 波） | `src/layers-ui.ts`・`src/layers/panel.ts`・`src/layers/layers.css`・`index.html`・`src/main.ts`・`src/viewer.ts`・`src/style.css`・`scripts/e2e-layers.mjs`・`tests/layers-ui.test.ts` |
| 主 | `src/layers/types.ts`・`docs/assetmaker/**`・`package.json`（`test:all` に試験を足す）・統合 |

- `src/core/**`・`src/export/vector.ts`・`src/export/render*.ts`・`src/worker.ts`・`src/restore/**`・`ai-server/**` は**読むだけ**（呼ぶのはよい。直したくなったら報告）。
- CLI（`D:\AI\tools\vectorize\cli`）は `src/core` と `src/export` を使う。`export/psd.ts` を変えても、既定の動き（引数を足さない呼び出し）は 1 バイトも変えない。

## 3. 加工（OPS）

`runOp(op, src, ctx) → OpOutput`（`types.ts`）。入力は書き換えない。DOM を使わない。各加工は 1 枚 1300×1300 で 1 秒以内を目安（`ai-clean` と `redraw` は除く）。

共通:
- 画素が全部透明（alpha < 8 だけ）→ `skipped: '画素がありません'`。
- 透明な画素の RGB は当てにしない（PSD では白や黒が入っている）。色の計算は alpha ≥ 8 の画素だけで行い、結果の透明な画素の RGB は近くの色で埋めておく（縁の黒ずみ・白浮きを作らない）。`src/restore/alpha.ts` の `bleed` が使える。
- `ctx.signal` が中止されたら `LayerOpError('cancelled', …)`。長いループは数十ミリ秒ごとに確かめる必要はない（1 枚の中では止めなくてよい。AI の呼び出しには signal を渡す）。

### 3.1 `ai-clean` AI でくっきり
1. 幅か高さが `AI_MIN_SIDE`(16) 未満 → `skipped: '小さすぎます（16px 未満）'`。画素数が `MAX_INPUT_PX` を超える → `skipped: '大きすぎます'`。
2. `src/restore/process.ts` の `prepare(src, 2, 0)` → `ctx.ai(aiInput, { mode, scale: 2, denoise })` → `attachAi` → `finalize(state, { strength, colorLock: true, sharpen: 0 })`。
3. 2 倍の結果を 2×2 の平均で元の大きさへ戻す（**アルファを掛けた色で平均**してから戻す。縁を暗くしない）。位置は変えない。
4. `report` = finalize の忠実度。`note` = `良好` のとき「色のずれ 平均 0.4」程度の一言、`warn` のとき理由の先頭。`warn = report.verdict === 'warn'`。
- `ctx.ai` が無い → `LayerOpError('ai_unavailable', 'AI サーバが必要です')`。
- AI サーバは `mode` が `illustration` 以外のとき `denoise: 'none'` しか受けない。`illustration` 以外では、`params.denoise` が何であっても `'none'` を渡す。

### 3.2 `remove-bg` 背景を除く
1. 縁（外周 1px）の不透明な画素で一番多い色（15bit のヒストグラム）を背景色とする。外周の半分以上がもう透明 → `skipped: '背景は既に透明です'`。
2. OKLab の距離 d。しきい値 `T = tolerance / 100 × 0.35`。d < T を背景とみなし、T〜1.5T はなだらかに（アルファ 0→1）。
3. `contiguous` のとき、外周から 4 近傍でつながる「背景らしい画素（d < 1.5T）」だけを対象にする。
4. 半透明になった縁の画素は、背景色を引いて色を戻す（`c' = (c − (1−a)·bg) / a`）。
5. `feather` px だけ切り口をぼかす（アルファは元より増やさない）。
6. `note` = 「背景 #ffffff を除きました（62%）」。除いた割合が 0.5% 未満なら `warn` で「背景らしい色がほとんどありません」。

### 3.3 `reduce` 減色
1. `src/core/quantize.ts` の `quantize` で `colors` 色にまとめる（alpha < 8 は対象外）。
2. `keepEdges` が false: 各画素をその色に置き換える。true: 隣と色の番号が違う画素（境目）は、2 色を結ぶ線分上で元の色に一番近い混ぜ具合にする（アンチエイリアスを残す）。
3. アルファは変えない。
4. `note` = 「1,204 色 → 16 色」（前後の色数。前は 24bit の実数、4,096 を超えたら「4,096 色以上」）。

### 3.4 `edges` 縁を整える
- 透明な画素が 1 つも無い → `skipped: '透明な部分がありません'`。
- `shift`: アルファを半径 |shift| の円で縮める（min）／広げる（max）。広げるときは画像を |shift| px ずつ大きくし、`left/top` を引く。新しく出た画素の色は内側の色（`bleed`）。
- `smooth`: アルファをぼかしてから締め直し、階段状の縁をなめらかにする。**縁の位置は動かさない**（不透明な面積の変化 1% 以内）。
- `defringe`: 0 < alpha < 250 の画素の色を、近くの「alpha ≥ 250 の内側」の色で置き換える。
- `note` = 「縁の 4,210 画素を直しました」。

### 3.5 `denoise` ノイズ除去
- `src/core/resample.ts` の `bilateral(src, σ)`。level 1/2/3 → σ 14/28/44。
- 透明のある画像は、色をにじませて（`bleed`）から掛け、アルファを戻す。
- `note` は付けない。

### 3.6 `redraw` ベクターで描き直す
- `src/core/pipeline.ts` の `vectorize(img, w, h, { ...LAYER_VECTORIZE_OPTIONS, colors, smoothness })`（`LAYER_VECTORIZE_OPTIONS` は `export/psd.ts`）→ `ctx.render(shapes, w, h, 1)`。大きさと位置は変えない。
- `ctx.render` が無い → `LayerOpError('internal', …)`。
- `note` = 「18 色・412 図形で描き直しました」。`isFlatColor(img)` が false なら `warn` で「塗りが平らでないため、色がまとまりました」。
- **半透明のぼかしは描き直さない**（影・光に掛けると不透明な塊になる）。「奥まった半透明」= alpha 8〜249 の画素のうち、いちばん近い空の画素（alpha < 8・画像の外も空）まで 3px より遠いもの。alpha ≥ 8 の画素に占める割合が 35% を超えたら `skipped: '半透明のぼかしが多いため描き直せません'`、10〜35% は実行して `warn` で「半透明の部分は不透明になります」。縁のアンチエイリアスと細い線は数えない（線画は描き直せる）。

## 4. 文書 worker（DOC）

`createDocument(bytes, deps)` に足す。`DocumentDeps` に `runOp?: RunOp`（既定 `src/layers/ops.ts`）と `ai?: (cfg: AiConfig) => AiFn`（既定 `src/layers/ai.ts`）を足し、Node の試験では偽物を渡せるようにする。

- **rev**: レイヤーごとの「今の画素」を番号で持つ。0 = ファイルの元の画素（消さない）。`process` が成功すると 1 枚ごとに新しい rev（通し番号）を作り、画素・位置・`chain`（掛けた加工の名前の列）・サムネイルを持つ。
  - 合計が `REV_BUDGET_BYTES` を超えたら、**今の状態が使っていない**古い rev から捨てる。
  - `state` で捨てられた rev を頼まれたら、そのレイヤーは今の rev のままにして `missing` に入れる。
- **名前**: `set { name }`。保存・高解像度化・SVG に反映する。
- **合成・保存・高解像度化**はすべて今の rev の画素と名前を使う。
- **process**: `keys` を上から順に 1 枚ずつ。グループは中の画素レイヤーに開く（重複は 1 回）。画素の無いレイヤーは `skipped`（理由: 「画素がありません」「テキストレイヤーです」など）。1 枚失敗（AI の失敗など）はその 1 枚を `failed` にして続ける。**`cancel` が来たら何も変えずに** code `cancelled` の error を返す。`ai_unavailable` は最初の 1 枚で分かるので、全体を error で返す。
  - 1 枚終わるごとに `progress`。
  - 直前の `preview` と同じ key・op・元の rev なら、その結果を使い回す。
  - `gpu_busy` も `ai_unavailable` と同じく全体を error で返す（全レイヤーで同じ失敗を繰り返さない）。`too_large`・`engine_failed`・その他は 1 枚の `failed` で続ける。
  - 確定前にためている加工後の画素の合計が 1GB（`DocumentDeps.maxStagedBytes`）を超えたら、全体を error（code `too_large`・「一度に加工する枚数が多すぎます。分けて適用してください」）にして何も変えない。
- **合成**: 土台が半透明か描画モード付きのとき、クリッピングした層は土台とまとめてから、土台の不透明度・モード・マスクを掛ける（Photoshop の既定と同じ）。レイヤーの無い PSD は、合成画像を 1 枚の「背景」レイヤーとして開く（`withFlatLayer`）。
- **preview**: 状態を変えない。新しい preview が来たら前の計算結果は捨ててよい。
- **export**: `svg` = キャンバスの大きさの 1 つの SVG。レイヤーごとに `<g id="…" data-name="レイヤー名">`（グループは入れ子・位置は translate・不透明度・非表示は `display="none"`・描画モードは CSS の `mix-blend-mode` にあるものだけ）。中身はレイヤーをベクター化した図形。`png` = keys だけを合成した 1 枚。表示の状態（非表示・不透明度）に従う。クリッピングされたレイヤーで土台が keys に無いものは、クリッピングなしで描く。SVG はマスク・クリッピング・塗りの不透明度を出さない。
- **upscale**: ベクターで描き直すのは、塗りが平ら（`isFlatColor`）で、奥まった半透明（`softAlphaRatio`・§3.6）が 10% 未満のレイヤーだけ（影・光は補間か AI）。`enlarge: 'ai'` のとき、塗りが平らでない画素レイヤーを AI で拡大する（`prepare` → AI（倍率は 2〜4 の整数で scale 以上の最小。足りなければ補間で合わせる）→ `finalize(DEFAULT_FINISH)`）。1 枚失敗したら補間に落として warnings に書く。report の method は `'ai'`。`progress` を出す。最初に `ai_unavailable` か `gpu_busy` が出たら、残りは AI を呼ばずに補間へ落とし、warnings は 1 行にする。
- **AI**（`src/layers/ai.ts`）: `createAiFn(cfg): AiFn`。worker の中で PNG にして `src/restore/client.ts` の `restore()` を `baseUrl`・`signal` 付きで呼び、PNG を画素に戻す。`device: 'auto'`・`tile: 0`・`model: null`。エラーは code 付きにする。
- 既存の `open/set/state/save/upscale` の返りは `types.ts` の形に広げる（項目が増えるだけ。今の画面が壊れないこと）。

## 5. 試験（必須）

- `tests/layers-ops.test.ts`: 各加工を合成画像で確かめる（例: 白地に色の円 → `remove-bg` で外側が透明・円の中は残る／ノイズを足した 2 色の絵 → `denoise` で分散が減り境目は残る／`reduce` で色数が N 以下（keepEdges false）／`edges` の smooth で面積の変化 1% 以内・shift で大きさと位置が変わる／`ai-clean` は偽の AI で大きさが変わらない・縁が暗くならない／`redraw` は sharp の renderer で）。透明な画素の RGB を白・黒にした入力で、縁に白・黒が出ないことを必ず見る。
- `tests/layers-doc.test.ts`: rev の出し入れ・`state` で戻る・予算超過で古い rev が消え `missing` になる・`process` の複数枚とグループの展開・`cancel` で何も変わらない・保存して読み戻すと画素/名前/グループ/順序/位置/不透明度/描画モードが合う・名前の変更・`export svg` の構造・`upscale` の `enlarge:'ai'`（偽の AI）。
- 既存の `npm run test:all` と CLI の smoke（`node --experimental-strip-types --no-warnings D:\AI\tools\vectorize\cli\smoke.ts` は本番の repo を見るので、担当は走らせない。主が統合後に見る）。
- 実機: 第 2 波で `scripts/e2e-layers.mjs`（Edge を CDP で動かす。`scripts/e2e-restore.mjs` と同じ作り）。

## 6. 決まり

- 作業は自分の worktree だけ。`git stash`・`git clean`・`git reset --hard`・枝の切り替え・push・依存の追加は禁止。絶対パスで作業する。
- 本番の木（`D:\AI\tools\vectorize\repo`）と 5180 / 5181 は触らない。確認用の preview は割り当てられたポートで。自分が起こしたプロセスは自分で止める。
- 試験の検査を弱めない。通らないときは原因を直すか、直せない理由を報告する。
- 画面に出す文は日本語・短く・敬体にしない（既存に合わせる）。
