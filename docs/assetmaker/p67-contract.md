# Phase 6・7 の契約（パーツ分け・一括処理）

2026-12-18。計画書 `plan.md` の PHASE 6（Character Part Separation）と PHASE 7（Batch Processing）を並行で作る。
型の正本は `src/parts/types.ts`・`src/batch/types.ts`・`src/shell/stage.ts`（追加分）。
型のファイルと、この文書・`p67-ui-spec.md` は主（設計）が持つ。担当は編集しない（直したい所は報告）。
書式と決まりは [p345-contract.md](p345-contract.md) と同じ。

## 1. 決めたこと

| 項目 | 決定 |
|---|---|
| ワークスペース | 9 つにする: 01〜07 は今のまま ＋ **08 パーツ（id `parts`）**・**09 一括（id `batch`）**。07 と 08 の間に細い区切り（08・09 は「作業画像 → ベクター → 書き出し」の本線から外れた出口だから）。Alt+1〜9 |
| パーツの持ち方 | **パーツごとに独立したマスク**（重なってよい。並び = 手前から奥）。「頭」と「目」のように入れ子で持てる。重なりを抜くのは、パーツごとの操作と書き出しの設定で行う |
| パーツの入力 | 作業画像（切り抜きを使っていればその絵・無ければ復元後・それも無ければ元画像）。1,600 万画素まで |
| パーツの選び方 | AI（クリック・箱）／色の面（クリック）／ブラシ／囲む。AI が無くても残り 3 つで使える |
| AI のモデル | **SAM 2.1 Hiera-Small**（onnx-community の ONNX・Apache-2.0・4 ファイル 184,115,050 B）。onnxruntime の CPU。torch は入れない。重みは**画面から利用者が入れる**（AI サーバが決まった URL から取り、sha256 を確かめる）。比較は `p6-models.md` |
| 自動の候補 | 「候補を出す」= AI があれば SAM の格子点から、無ければ色の面から、名前の無い候補を出す。**部位の名前は自動では付けない**（顔・頭の検出モデルは、ライセンスがはっきりするまで入れない）。名前は札を押して付ける |
| パーツの出力 | パーツごとの PNG・SVG／レイヤー付き PSD／位置情報 `parts.json`／一覧 `parts.csv` を 1 つの ZIP に。「レイヤーとして開く」で 06 レイヤーへ渡す |
| 一括の手順 | 画像の手順（復元・背景を除く・線画・減色。**順番を入れ替えられる**）→ ベクターの手順（ベクター化 → 最適化。いつも最後）。各 1 つまで。出力は PNG・SVG・PSD |
| 一括の入力 | 複数のファイル／フォルダ（下のフォルダも）。PNG・JPEG・WebP・PSD（PSD は表示中のレイヤーを合成した 1 枚）。500 枚・1 枚 2,400 万画素まで |
| 一括の保存先 | フォルダへ 1 つずつ書く（File System Access API。Edge・Chrome）か、ZIP（合計 500 MB まで。全部を持ったまま同じ大きさの ZIP を作るので、上限の約 2 倍のメモリが要る） |
| 一括のプリセット | 名前を付けて保存（30 件）・書き出し／読み込み（JSON）・組み込み 4 つ・**「今の設定から作る」**（各ワークスペースで調整した設定を手順にする） |
| やらない | 部位の自動の名付け・隠れた所の描き足し・Spine／Live2D／AE／Unity／Godot 向けの書き出し（`parts.json` を土台に後で足せる形にだけする）・PSD のレイヤーごとの一括（06 レイヤーの「一括適用」が担う）・CLI と Oracle の段への追加・手順の同じ種類を 2 回 |

掟（計画書 §7）は今までと同じ: 既存機能を壊さない・元画像を書き換えない・絵柄を変えない・新機能は独立したモジュール・
GPU が無くても動く・進み具合を出す・大きい画像で落ちない・どの操作も戻せる。**08・09 を開かなければ、今までの動きと出力は 1 つも変わらない。**

## 2. 担当と所有ファイル

### 第 2 波 a（処理の本体と枠。同時に走る）

| 系統 | 所有（編集してよい） |
|---|---|
| **枠（T-SHELL2）** | `index.html`・`src/main.ts`・`src/shell/**`・`src/style.css`・`src/viewer.ts`・`tests/shell.test.ts`・`scripts/e2e-restore.mjs`・`scripts/e2e-layers.mjs`・`scripts/e2e-color.mjs`・`scripts/e2e-cutout.mjs`・`scripts/e2e-vecopt.mjs`（タブの数に依る所だけ）・`docs/assetmaker/ui-spec.md`。今の設定を読む口を足すためだけに `src/restore/restore-ui.ts`・`src/cutout/panel.ts`・`src/vecopt/panel.ts`・`src/color/panel.ts` へ**読むだけの関数を足してよい**（既存の動きは変えない） |
| **パーツの本体（T6-ENG）** | `src/parts/**`（`types.ts`・`panel.ts`・`parts.css` を除く）・`tests/parts.test.ts` |
| **AI サーバ（T6-SRV）** | `ai-server/**`・`docs/assetmaker/p6-models.md`（新） |
| **一括の本体（T7-ENG）** | `src/batch/**`（`types.ts`・`panel.ts`・`batch.css`・`executors.ts`・`fs.ts` を除く）・`tests/batch.test.ts` |
| 主 | 型のファイル・契約と仕様の文書・`package.json`・統合 |

### 第 2 波 b（画面。仕様は `p67-ui-spec.md`）

| 系統 | 所有 |
|---|---|
| **パーツの画面（T6-UI）** | `src/parts/panel.ts`・`src/parts/parts.css`・`src/parts/models-dialog.ts`・`index.html` の `#parts-panel` の中・`src/main.ts` の `[P6]` の区画・`scripts/e2e-parts.mjs`・`tests/parts-ui.test.ts` |
| **一括の画面（T7-UI）** | `src/batch/panel.ts`・`src/batch/batch.css`・`src/batch/executors.ts`・`src/batch/fs.ts`・`index.html` の `#batch-panel` と `#batch-stage` の中・`src/main.ts` の `[P7]` の区画・`scripts/e2e-batch.mjs`・`tests/batch-ui.test.ts` |

どの系統も、ほかの系統のファイルは読むだけ。足りない物・おかしい物は報告に書く。

## 3. Phase 6: パーツ分けの本体（T6-ENG）

DOM に依らない（Node の試験で全部通せる）。型は `src/parts/types.ts`。`Mask`・`BrushStroke` は `src/cutout/types.ts`、ブラシの塗りは `src/cutout/mask.ts` の `applyStrokes` を使う（書き直さない）。

### 3.1 マスク（`src/parts/mask.ts`）

```ts
export const EMPTY_MASK: PartMask
export function cropMask(full: Mask): PartMask                 // 0 でない画素の外接矩形で切る。全部 0 なら EMPTY_MASK
export function expandMask(pm: PartMask, width: number, height: number): Mask
export function combine(a: PartMask, b: PartMask, op: SelectOp): PartMask   // add = max・subtract = min(a, 255 − b)・replace = b
export function maskArea(pm: PartMask, alpha: Uint8Array, width: number): number   // マスク ≥ 128 かつ alpha > 0 の画素数
export function maskBytes(pm: PartMask): number
```

- `combine` は 2 つの外接矩形を合わせた範囲だけで計算する（全面の一時配列を作らない）。結果は切り直す。入力は書き換えない。

### 3.2 状態（`src/parts/state.ts`）

`PartsState`・`Part` は書き換えない。どの関数も新しい `PartsState` を返す（変えていないパーツは同じ物を共有する）。

```ts
export function createState(width: number, height: number): PartsState
export function addPart(s: PartsState, init: { name?: string; kind: PartKind; mask?: PartMask }): { state: PartsState; id: string }
export function removePart(s: PartsState, id: string): PartsState
export function updatePart(s: PartsState, id: string, patch: { name?: string; kind?: PartKind; visible?: boolean }): PartsState
export function movePart(s: PartsState, id: string, toIndex: number): PartsState
export function applySelection(s: PartsState, id: string, sel: PartMask, op: SelectOp): PartsState
export function brushPart(s: PartsState, id: string, stroke: BrushStroke, alpha: Uint8Array): PartsState   // restore = 足す・erase = 消す。足すのは alpha > 0 の所まで
export function subtractAbove(s: PartsState, id: string): PartsState     // 手前にあるパーツ（表示・非表示を問わない）と重なる所を抜く
export function restMask(s: PartsState, alpha: Uint8Array): PartMask      // どのパーツ（≥ 128）にも入っていない被写体。被写体 = alpha > 0 から、縁の半分以上に接する一色の背景（autoCandidates が外す物と同じ判定・open で 1 度だけ求める）を除いた物。割合・「残りをパーツに」の分母はこの被写体
export function partInfo(p: Part, alpha: Uint8Array, width: number, subject: number): PartInfo
export function snapshot(s: PartsState, alpha: Uint8Array, h: { canUndo: boolean; canRedo: boolean }, note?: string): PartsSnapshot
```

- `addPart`: 新しいパーツは**先頭（一番手前）**に入れる。名前を省くと `PART_KIND_META[kind].title`。同じ名前があれば「目 2」「目 3」。色は `PART_COLORS[(nextId − 1) % 10]`。`PARTS_MAX` を超えたら `PartsError('too_many', …)`。
- 名前: 前後の空白を除き、空なら変えない。40 文字で切る。
- id が見つからない操作は、状態をそのまま返す（例外にしない）。

### 3.3 選ぶ（`src/parts/select.ts`）

```ts
export function floodSelect(img: RGBAImage, x: number, y: number, o: RegionOptions, lines?: Mask): PartMask
export function lassoSelect(width: number, height: number, points: number[]): PartMask     // x0,y0,x1,y1,… を閉じた多角形として塗る（even-odd・縁は 1 画素のなめらかさ）
export function lineMask(img: RGBAImage): Mask                                               // 主線のマスク（extractLineArt の inner・自動）。絵ごとに 1 回作って使い回す
export function autoCandidates(img: RGBAImage, o: AutoOptions): Candidate[]                  // 色の面から候補を出す（AI なし）
export function labelsToCandidates(labels: Uint8Array, width: number, height: number, alpha: Uint8Array): Candidate[]   // AI サーバの番号の絵 → 候補
```

- `floodSelect`: クリックした画素の色から OKLab で T 以内の画素。`contiguous` なら 4 近傍でつながった所だけ。透明（alpha 0）の所は選ばない・クリックが透明なら空。
  `includeLines` かつ `lines` があるとき、選んだ面に接する主線の画素を、線の中へ向かって広げて含める（広げる幅は「その場の線の太さ」まで。線の向こう側の面へは出ない）。
  2 つの面の間の線は、どちらを選んでも含まれる（パーツは重なってよい）。
- `autoCandidates`: 既存の減色（`quantize`・自動の色数）→ 同じ色でつながった面 → `minShare` 未満の面は、境を一番長く接する面へまとめる → **色が近く（OKLab 0.08 以内）て接している面はまとめる**（塗りと影を 1 つに）→ 主線は接する面へ配る → 面積の大きい順に `max` 個。背景（alpha 0）は入れない。
  決定的（同じ入力 → 同じ出力）。完璧な分け方は目指さない（利用者が直す前提）。目安: 1300×1300 で 1.5 秒以内。
- 目安: `floodSelect` 1300×1300 で 60ms・4000×4000 で 600ms 以内。

### 3.4 色分けの重ね絵（`src/parts/overlay.ts`）

```ts
export function renderOverlay(s: PartsState, alpha: Uint8Array, o: OverlayOptions, activeId: string | null, maxPixels = 4_000_000): RGBAImage | null
```

- `tint`: 表示中のパーツを、それぞれの色 × `opacity` で塗った透明な絵（奥から手前の順に重ねる。重なりは手前の色）。選んでいるパーツは縁に 2 画素の濃い線（同じ色・不透明度 0.95）。
- `solo`: 選んでいるパーツの外を、下地の色（#101014）× 0.72 で覆う絵（パーツの中は透明）。選んでいなければ null。
- `none`・パーツが無い: null。
- 絵が `maxPixels` より大きいときは、縮めた大きさで作る（ビューアが引き伸ばして重ねる。width・height は縮めた後の値）。

### 3.5 履歴（`src/parts/history.ts`）

```ts
export interface PartsHistory { readonly state: PartsState; push(s: PartsState): void; undo(): PartsState | null; redo(): PartsState | null; readonly canUndo: boolean; readonly canRedo: boolean; clear(s: PartsState): void }
export function createHistory(initial: PartsState, o?: { maxSteps?: number; maxBytes?: number }): PartsHistory   // 既定 50 段・256 MB
```

- 状態を丸ごと積む（マスクは共有されるので、増えるのは変わったパーツの分だけ）。バイトは**重複を除いた** `PartMask.data` の合計で数え、超えたら古い段から捨てる（今の段と 1 つ前は必ず残す）。
- `push` したら、やり直し（redo）の分は捨てる。

### 3.6 書き出し（`src/parts/export.ts`）

```ts
export function partFileBase(index: number, part: Part, used: Set<string>): string   // '01_hair'。名前が種類の title と同じなら slug、違えば名前（ファイル名に使えない字は '_'）。重複は '_2'
export function cutPart(img: RGBAImage, part: Part, o: { trim: boolean; exclude?: PartMask[] }): { image: RGBAImage; x: number; y: number }
export function buildManifest(img: { name: string; width: number; height: number }, parts: readonly Part[], alpha: Uint8Array, o: PartsExportOptions): PartsManifest
export function manifestCsv(m: PartsManifest): Uint8Array    // UTF-8（BOM 付き）。列: 番号, 名前, 種類, x, y, 幅, 高さ, 面積, ファイル
export function buildPartsPsd(img: RGBAImage, cuts: { name: string; image: RGBAImage; x: number; y: number; visible: boolean }[]): Uint8Array
export async function exportParts(img: RGBAImage, name: string, s: PartsState, o: PartsExportOptions, deps: PartsExportDeps): Promise<{ files: { name: string; data: Uint8Array }[]; manifest: PartsManifest }>
```

- `cutPart`: アルファ = min(絵のアルファ, マスク)。`trim` なら外接矩形で切って左上の位置を返す。`exclude`（手前のパーツ）があれば、その分を抜く（`exclusive` の実体）。アルファ 0 の画素の RGB は 0。
- 並び: `parts[0]` が一番手前。番号は**奥から** 01, 02, …（ファイルを名前順に重ねると元の絵の順になる）。`order` は 0 = 一番手前。
- 空のパーツ（面積 0）と、`onlyVisible` のときの非表示のパーツは出さない。
- ZIP の中: `png/01_body.png`・`svg/01_body.svg`・`<名前>-parts.psd`・`parts.json`・`parts.csv`。`exportParts` は files を返すだけ（ZIP にするのは呼ぶ側。`src/util/zip.ts` の `zipStore`）。
- PSD: `ag-psd` の `writePsdUint8Array`。レイヤーは手前から、パーツの名前・位置（`left`・`top`）・切った大きさの画素。一番下に非表示の「元の絵」。合成画像は元の絵。
  既存の `src/export/psd.ts` に使える部品があれば使う（そのファイルは変えない）。
- SVG: `deps.vectorize` があるときだけ作る。無ければ manifest の `files.svg` は書くが、ファイルは呼ぶ側が足す（worker はこの形で使う）。
- `deps.signal` が中止されたら `PartsError('cancelled', …)`。

### 3.7 AI のクライアント（`src/parts/client.ts`）

`src/cutout/client.ts` と同じ作り（job を投げて待つ・中止・127.0.0.1 と localhost 以外の URL は拒む・失敗は `PartsError` の code に直す）。

```ts
export interface AiOpts { baseUrl: string; signal?: AbortSignal; onProgress?: (text: string, fraction?: number) => void }
export function openSession(png: Blob, o: AiOpts): Promise<SegmentSession>
export function predict(session: SegmentSession, prompt: SegmentPrompt, o: AiOpts): Promise<{ mask: Blob; info: SegmentInfo }>   // mask = 8bit グレーの PNG
export function autoSegment(session: SegmentSession, max: number, o: AiOpts): Promise<{ labels: Blob; count: number }>          // labels = 8bit の番号の絵
export interface ModelEntry { id: string; title: string; purpose: string; license: string; source: string; bytes: number; installed: boolean; active: boolean; files: { name: string; bytes: number; present: boolean }[] }
export function listModels(o: AiOpts): Promise<ModelEntry[]>
export function installModel(id: string, o: AiOpts): Promise<void>      // 進み具合は onProgress（「120 / 184 MB」と割合）
```

- サーバが古い（404）・`segment.available` が false → `ai_unavailable`。重みが無い → `model_missing`。セッションが切れた（404 `session_expired`）→ `session_expired`（画面が開き直す）。

### 3.8 worker（`src/parts/handler.ts`・`src/parts/parts-worker.ts`）

```ts
export interface HandlerDeps { encodePng(img: RGBAImage): Promise<Uint8Array> }
export function createPartsHandler(deps: HandlerDeps): { handle(req: PartsRequest, post: (r: PartsReply, transfer?: Transferable[]) => void): Promise<void> }
```

- `parts-worker.ts` は `createPartsHandler` を worker の `onmessage` につなぐだけ（PNG のエンコードは、既存の worker がやっている方法に合わせる）。試験は `handler.ts` を Node で直接呼ぶ。
- 状態（絵・アルファ・`PartsState`・履歴・主線のマスク）は handler が持つ。`open` で作り直す。
- 状態が変わる頼みごと（add-part … candidates・undo・redo・clear）の返事は `{ type: 'state', state, activeId? }`。`activeId` は、新しく出来た・選ぶべきパーツがあるときに入れる。
- `select-region`: `floodSelect` → `applySelection`。選べなかったら状態は変えず、`note`「選べる所がありませんでした」。
- `select-mask`: AI のマスク（全面）を `cropMask` して `applySelection`。`candidates`: 渡された候補をそれぞれ新しいパーツ（名前「候補 1」…・種類 custom）にする。`auto`: `autoCandidates` で同じことをする（`note`「候補を 9 つ出しました」）。
- `rest-to-part`: `restMask` が空でなければ、新しいパーツにする（一番奥に入れる）。
- 状態を変える頼みごとは、頼んだ順に 1 つずつ流す（続けて押した分を捨てない）。`open`・`cancel`・`overlay`・`cut`・`export` は待たせない。待っている間に `open` が来たら、前の絵への頼みは `cancelled`。
- `overlay` の返事は `{ type: 'overlay', image }`（履歴には積まない）。`cut`: `{ type: 'cut', image, x, y }`（`exclusive` を付けたら手前の表示中のパーツを抜く。`onlyVisible: false` なら非表示も抜く = `export` と同じ範囲）。
- `export`: `exportParts`（vectorize なし）→ `{ type: 'export', files, manifest }`。途中で `progress`。
- 例外は `{ type: 'error', code, message }`（`PartsError` 以外は code `internal`）。同じ id への返事は最後の 1 つで終わる（progress は何度でも）。
- 連打への備え: `overlay` は、あとから来た頼みごとがあれば古い方を飛ばしてよい（返事は最後の分だけでよい）。

### 3.9 試験（`tests/parts.test.ts`）

合成の絵（平らな色の面 + 黒い主線の円・四角・重なり）と実物（`tests/fixtures/` の絵）の両方で。0×0・1×1・全部透明・1 色・1,600 万画素（落ちないことだけ）。
マスクの足し引き・外接矩形・面積／名前の重複／並べ替え／履歴（戻す・やり直す・バイトの上限で古い段が落ちる）／色の面（つながり・範囲・線を含める）／囲む／候補（決定的・数・主線が配られる）／
切り出し（trim・exclusive・位置）／manifest と CSV／PSD を `readPsd` で読み戻してレイヤーの名前・位置・画素が合う／handler の頼みごと全種類。
実物の結果は PNG にして **Read で見る**。

## 4. Phase 6: AI サーバ（T6-SRV）

今ある作り（job・列・`/api/health`・設定・試験の流儀）に合わせる。依存は足さない（onnxruntime・numpy は入っている。取りに行く処理は標準ライブラリか、既に入っている物で）。

### 4.1 モデルの置き場と一覧

- 設定（`config.default.toml`）: `models_dir = "D:/AI/models/assetmaker"`・`segment_model = "sam2.1-hiera-small"`。
- 登録簿（コードの中の定数）: モデルごとに id・名前・用途・ライセンス・出どころ・ファイル（相対パス・バイト数・sha256・URL）。入れるのは次の 2 つ。数字は `p6-models.md` の表（主が tree API で突き合わせ直した値を渡す）。
  - `sam2.1-hiera-small`（既定）: `https://huggingface.co/onnx-community/sam2.1-hiera-small-ONNX/resolve/main/onnx/` の `vision_encoder.onnx`・`vision_encoder.onnx_data`・`prompt_encoder_mask_decoder.onnx`・`prompt_encoder_mask_decoder.onnx_data`
  - `sam2.1-hiera-tiny`: 同じ形（`…/sam2.1-hiera-tiny-ONNX/…`）
- `GET /api/models` → `{ "models": [ { id, title, purpose: "segment", license, source, bytes, installed, active, files: [ { name, bytes, present } ] } ] }`。
  `installed` = 全部のファイルが在って大きさが合う。`active` = 設定の `segment_model` と同じ。
- `POST /api/models/{id}/install` → 202 と job（今の job と同じ形。進み具合は受け取ったバイトの割合と「120 / 184 MB」）。
  - 登録簿に無い id は 404。**URL は登録簿の物だけ**（リクエストから URL を受け取らない）。https だけ。リダイレクト先は `huggingface.co`・`*.hf.co`・`*.huggingface.co` だけ許す。
  - 一時ファイル（同じフォルダの `.part`）へ書き、**大きさと sha256 が合ったら**置き換える。合わなければ消して `checksum_mismatch`。途中で切れたら `download_failed`。空きが足りなければ `disk_full`。
  - 既に全部そろっていれば、取りに行かずに終わる。中止できる。同時に 1 件。
  - 入れ終わったら、次の `/api/segment/*` から使える（サーバの再起動は要らない）。
- `GET /api/health` に `segment: { available, engine, device: "cpu", model, reason }` を足す（今までの項目は変えない）。重みが無いときは `available: false`・`reason: "model_missing"`。

### 4.2 切り出し（SAM 2.1・onnxruntime・CPU）

入出力の名前と形は、**重みを読み込んだセッションの `get_inputs()`・`get_outputs()` から確かめて**使う（`p6-models.md` §3.2 は Tiny のカードからの類推を含む。名前を決め打ちで埋めず、1 か所の対応表にまとめる）。

- `POST /api/segment/session`（multipart: `image`）→ 202 と job。結果 `GET /api/jobs/{id}/result` = JSON `{ session, width, height, engine, device, ms }`。
  - 前処理: アルファがあれば白地に重ねる → 1024×1024 に伸ばす（縦横比は保たない・bilinear）→ /255 → 平均 (0.485, 0.456, 0.406)・標準偏差 (0.229, 0.224, 0.225)。
  - エンコーダの出力（3 つ）をメモリに覚える。**2 件まで**（古い方から捨てる）・最後に使ってから 20 分で捨てる。入力は 1,600 万画素まで（超えたら `too_large`）。復元・切り抜きと同じ列（同時に 1 件）。
- `POST /api/segment/predict`（JSON: `{ session, points: [[x, y, 1|0], …], box: [x0, y0, x1, y1] | null }`。座標は元画像の画素）→ 200・**8bit グレーの PNG（元画像と同じ大きさ・255 = 選んだ所）**。`X-Assetmaker-Info` に `{ engine, device, ms, score }`。
  - 座標を 1024 の座標へ直してデコーダへ。候補が 3 つ返るので、**点が 1 つだけのときは自信（iou）が一番高い物、点が 2 つ以上か箱があるときは 1 番目**（SAM の使い方の定石。実機で確かめて、違っていたら報告）。
  - マスク: ロジットを元の大きさへ bilinear で伸ばし、`sigmoid` × 255（縁をなめらかに残す）。入力にアルファがあれば、アルファ 0 の所は 0。
  - 点が 0 で箱も無い → 400。セッションが無い → 404 `session_expired`。重みが無い → 503 `model_missing`。列を待たない（速いので）。同じセッションへの同時の呼び出しは順番に。
- `POST /api/segment/auto`（JSON: `{ session, max }`）→ 202 と job。結果 = **8bit の番号の絵（PNG・元画像と同じ大きさ・0 = なし・1..N = 候補。面積の大きい順）**。`X-Assetmaker-Info` に `{ count, ms }`。
  - 被写体（アルファ > 0。全面が不透明なら全体）の上に格子の点（長辺に 12 点）を置き、点ごとにデコーダを回す → 自信 0.7 未満を捨てる → 重なり（IoU 0.8 超）は自信の高い方を残す → 被写体の 0.5% 未満を捨てる → 面積の大きい順に `max` 個（2..24）→ 大きい物から塗る（小さい物が上に残る）。進み具合を出す。中止できる。
- 試験: 偽のセッションでの API の試験（入出力の形・座標の変換・LRU・期限・中止・取り込みの sha256 の合否・リダイレクトの拒否）。`-m real` で本物の重みの試験（重みが無ければ skip。白地のキャラクターの絵で、顔の真ん中を 1 点 → マスクが顔を含み四隅は 0）。
- `docs/assetmaker/p6-models.md`: 主が渡す下書き（調査の結果）を、p5-models.md と同じ書式に整えて置く。実測（CPU でのエンコードと 1 クリックの時間）は、重みが入ったら書き足す欄を作る。

## 5. Phase 7: 一括処理の本体（T7-ENG）

DOM に依らない。型は `src/batch/types.ts`。実際の処理（worker・AI サーバ）は `StepExecutors` として外から渡される（試験では偽物）。

### 5.1 手順の並び（`src/batch/workflow.ts`）

```ts
export const STEP_DEFAULTS: { restore: RestoreStep; cutout: CutoutStep; lineart: LineArtStep; reduce: ReduceStep; vectorize: VectorizeStep; optimize: OptimizeStep }
export const BUILTIN_WORKFLOWS: readonly Workflow[]
export function emptyWorkflow(name?: string): Workflow                    // 6 つの手順が全部入っていて、全部 enabled: false。出力は PNG だけ
export function normalizeWorkflow(w: Workflow): Workflow                  // 各 kind 1 つに・足りない kind は既定で足す（enabled: false）・画像の手順 → vectorize → optimize の順に・値を範囲に収める
export function moveStep(w: Workflow, kind: RasterStepKind, delta: -1 | 1): Workflow   // 画像の手順どうしで入れ替える（端では何もしない）
export function validateWorkflow(w: Workflow, env: { ai: boolean }): WorkflowIssue[]
export function describeWorkflow(w: Workflow): string                     // 「復元 2× → 背景を除く → 32 色 → SVG・PSD」
export function workflowFromSettings(s: CurrentSettings, name: string): Workflow
export function serializeWorkflow(w: Workflow): Uint8Array                // JSON（インデント 2）
export function parseWorkflow(bytes: Uint8Array): Workflow                // 失敗は WorkflowParseError（日本語の文）。知らない鍵は捨てる。normalize して返す
export function needsAi(w: Workflow): boolean
```

- 既定: 復元 = illustration・2 倍・conservative・auto・`DEFAULT_FINISH`／背景 = ai・範囲 12・つながった所だけ・`REFINE_DEFAULT`／線画 = `LINEART_DEFAULT`／減色 = 32 色・kmeans・保護なし・パレットなし・keepEdges true／ベクター化 = `DEFAULT_OPTIONS`／最適化 = `OPTIMIZE_PRESETS.standard`。
- 組み込み（名前はこのまま）: 「きれいにする」= 復元 → PNG／「背景を除く」= 背景（AI）→ PNG／「32 色にそろえる」= 減色 32 → PNG／「素材にする」= 復元 4× → 背景 → 減色 32 → ベクター化 → 最適化 → PNG・SVG・PSD（計画書の例）。
- PSD の背景（画面側で決める・欄は無い）: 手順に「背景を除く」か「線画を取り出す」が入っていれば透明、どちらも無ければ白（04 の既定と同じ）。
- 保存先を変えたら（走らせた後に結果がある場合）、全部の行を「待ち」に戻して最初から処理する。復元の拡大後の大きさが 02 の出力上限（MAX_OUTPUT_PX・1 辺 MAX_SIDE_PX）を超える絵は、開く前に「省いた」（too_large）。
- 点検（`validateWorkflow`）:
  | code | level | とき |
  |---|---|---|
  | `no_output` | error | 出力が 1 つも入っていない |
  | `svg_needs_vectorize`・`psd_needs_vectorize` | error | SVG・PSD を出すのにベクター化が切れている |
  | `optimize_needs_vectorize` | error | 最適化だけ入っている |
  | `needs_ai` | error | AI が要る手順（復元・背景の ai）があるのに `env.ai` が false |
  | `scale_too_large` | warn | 復元の倍率が 4 を超える（pixel 以外） |
  | `nothing_to_do` | warn | 手順が 1 つも入っていない（PNG への変換だけになる） |
  | `order` | warn | 減色の後に復元がある（色が増え直す）・線画の後に背景を除くがある |
- `workflowFromSettings`: 「使った（applied）」手順だけ enabled にする。減色は、パレットを当てていればその色。ベクター化はいつも enabled、最適化は `enabled` のとおり。出力は PNG・SVG。
- `parseWorkflow`: `format`・`version` を確かめる。数は範囲に収め、知らない `kind` の手順は捨てる。壊れた JSON・違う形式は `WorkflowParseError`。

### 5.2 プリセットの置き場（`src/batch/library.ts`）

```ts
export interface WorkflowLibrary { list(): SavedWorkflow[]; save(w: Workflow): SavedWorkflow; rename(id: string, name: string): void; remove(id: string): void; get(id: string): SavedWorkflow | null }
export function createWorkflowLibrary(storage: Pick<Storage, 'getItem' | 'setItem'>, key = 'assetmaker.workflows'): WorkflowLibrary
```

- `src/color/library.ts` と同じ流儀（新しい順・同じ名前は「名前 2」・壊れた中身は空として扱う・容量の失敗は Error）。上限 `WORKFLOWS_MAX`。**上限を超える保存は断る**（Error「プリセットは 30 件までです」。古い物を黙って消さない）。

### 5.3 走らせる（`src/batch/runner.ts`）

```ts
export function runBatch(items: readonly BatchItem[], wf: Workflow, exec: StepExecutors, sink: BatchSink, o: RunOptions): Promise<{ states: ItemState[]; summary: BatchSummary }>
```

- 1 枚ずつ順に: `read` → `decode` → 入っている画像の手順を順に →（PNG を出すなら `encodePng`）→ `vectorize` → `optimize` →（SVG・PSD）→ `sink.write`。1 枚ごとに絵を手放す（前の 1 枚の絵を持ち続けない）。枚の間で 1 回、イベントループに返す。
- 出力の名前: `<path の拡張子を除いた部分><suffix>.<png|svg|psd>`（フォルダで選んだときの相対パスを保つ）。`sink.write` が返した実際の path を `outputs` に入れる。
- 1 枚の失敗は、その 1 枚を `failed`（`code`・`message`）にして次へ進む。`BatchError` 以外の例外は code `internal`。失敗した 1 枚の、途中まで書けたファイルは `outputs` に残す。
- **AI サーバに届かない（`ai_unavailable`）が 2 枚続いたら止める**（残りは `waiting` のまま。記録に「AI サーバに届かないので止めました」）。`gpu_busy` は止めない（その 1 枚だけ失敗）。
- 中止（`signal`）: 今の 1 枚は `cancelled`、残りは `waiting`。`summary.cancelled`・`waiting` に数える。中止は例外にしない（結果を返す）。
- やり直し: `previous` と `which` で、失敗と中止だけ・まだの物だけを走らせる。触らない行の `ItemState` はそのまま返す。前の回から手順か末尾の文字を変えていたら（`outputSig`）、前に書けた分は引き継がず書き直す（`forgetOutputs`。1 枚の中で設定を混ぜない）。
- 保存していない ZIP の結果は、保存先を変える・最初から処理する・すべて外す・最後の 1 枚を外す、の前に確かめる（`hasUnsavedZip`）。
- イベント: `start` → 1 枚ごとに `item`（running）→ `step`（手順の開始と進み具合）→ `item`（done など）→ 最後に `end`。記録（`log`）は「いつ・どの 1 枚・何を・何秒」。
- `decode` が `too_large`・`unreadable` を投げたら `skipped`（失敗ではない。理由を message に）。

### 5.4 記録・保存先・名前（`src/batch/log.ts`・`sink.ts`・`files.ts`）

```ts
export function formatLogLine(l: LogLine): string                 // '12:03:44 a.png 復元 2× 3.2 秒'（全体の行は名前なし）
export function logToText(lines: readonly LogLine[]): Uint8Array   // UTF-8（BOM 付き）・CRLF
export function createZipSink(maxBytes = BATCH_ZIP_MAX_BYTES): BatchSink & { finish(): Uint8Array; readonly count: number }   // 上限を超える write は BatchError('zip_full', …)
export const INPUT_EXTENSIONS: readonly string[]                   // png, jpg, jpeg, webp, psd
export function isSupportedName(name: string): boolean
export function outputPath(itemPath: string, suffix: string, ext: string): string
export function uniquePath(used: Set<string>, path: string): string     // 'a.png' → 'a (2).png'。大文字小文字は同じとみなす
export function summaryText(s: BatchSummary): string               // 「12 枚中 10 枚が完了・失敗 1・省いた 1（34 ファイル・128 MB・2 分 14 秒）」
```

### 5.5 試験（`tests/batch.test.ts`）

偽の `StepExecutors`（呼ばれた順を記録・指定した 1 枚で失敗・遅延）と偽の `BatchSink` で: 手順の順番どおりに呼ばれる・切った手順は呼ばれない・出力の名前と重複の避け方・1 枚の失敗で止まらない・
`ai_unavailable` が 2 枚続くと止まる・中止（途中の 1 枚が cancelled・残りが waiting）・やり直し（failed だけ）・イベントの順・記録の文／
点検の全 code／normalize（重複・順・範囲）／move／parse と serialize の往復・壊れた JSON／library（上限・名前の重複・壊れた保存）／zip sink（上限）。

## 6. 枠の準備（T-SHELL2・第 2 波 a）

1. **ワークスペースを 2 つ足す**: `WorkspaceId`・`WORKSPACE_IDS`（…, export, **parts**, **batch**）・タブ「08 パーツ」「09 一括」・Alt+8・Alt+9・07 と 08 の間の区切り（縦 16px・幅 1px・`--line` の色・左右 6px）。
   `data-ws-panel="parts"` の欄と `<div id="parts-panel">`、`data-ws-panel="batch"` の欄と `<div id="batch-panel">`。中身は第 2 波 b が入れる。今は既存の `.ws-empty` の作りで、パーツ = 「画像を開くと使えます」・一括 = 空。
2. **上の帯を 9 つのタブで見切れさせない**（今は 7 つで、幅 1145px のときに 36px 見切れている。実測）。数字で守ること:
   - 幅 1440・1280・1145・1000px で、ファイルを開いた状態（名前 30 文字）でも `#ws-tabs` の `scrollWidth <= clientWidth`（タブが 1 つも欠けない）。
   - 縮める順: ①ファイルの札（`#file-chip`）が先に縮む（名前を省略 → 幅 1280px 未満では大きさの行を隠す → 1100px 未満ではアイコンだけ。名前は `data-tip` で読める）②1440px 未満でタブの番号（`.ws-num`）を隠す ③1100px 未満でタブの左右の余白を 8px に。
   - 760px 以下は今の作り（タブの列がその場で横スクロール・ページは横スクロールしない）のまま、9 つで崩れないこと。選んだタブが見える位置へ寄ること。
3. **一括は中央を差し替える**: `<section id="batch-stage" hidden>` を中央の領域に置き、`batch` を見ている間はビューア（絵・拡大の操作・下地・比較の切替）の代わりにこれを出す。ほかのワークスペースへ戻ればビューアは元の状態（拡大率・位置）のまま。
   `batch`・`parts` を見ている間はベクター化を走らせない（復元・切り抜き・レイヤーと同じ `deferRun`）。
4. **共通の口**（`src/shell/stage.ts` の `StageApi` に足す。型は主が書いてある）:
   ```ts
   getWorkingImage(): { image: RGBAImage; name: string; token: number } | null   // 作業画像（切り抜き後 > 復元後 > 元画像・PSD なら合成）。token は絵が変わるたびに増える
   onWorkingImageChange(cb: () => void): () => void
   setOverlay(key: string, image: RGBAImage | null): void      // 作業画像の上に重ねる絵（絵の大きさに引き伸ばす・拡大に追従・key ごとに 1 枚・足した順に重ねる）。owner のワークスペースを離れたら呼ぶ側が外す
   vectorizeToSvg(image: RGBAImage, signal?: AbortSignal): Promise<string>   // 今のベクターの設定（最適化が入っていればそれも）で絵を SVG にする。今の結果・中央の表示は変えない
   openPsdInLayers(bytes: Uint8Array, name: string): Promise<void>           // PSD を開いて 06 レイヤーへ移る（ファイルを開いたのと同じ扱い。今の作業を捨てる前に、既存の確認があればそれに従う）
   getCurrentSettings(): CurrentSettings                                      // 一括の「今の設定から作る」用（src/batch/types.ts）
   ```
   - `setOverlay` はビューアに実装する（`viewer.setOverlay`）。重ね絵は拡大 2 倍以上で画素をにじませない（作業画像と同じ規則）。道具（`setTool`）・比較の表示と両立すること。
   - `getCurrentSettings`: 復元・切り抜き・線画は「その画面を使ったか（applied）」と今の設定。色は今の色数・方式・保護・当てているパレット。ベクターは今の設定（`paletteEdits` は除く）。最適化は入り切りと設定。
5. `src/main.ts` に `// ==== [P6] パーツ ====`・`// ==== [P7] 一括 ====` の区画（開始と終了の行）を作る。第 2 波 b のパネルがここで初期化される。
6. **通しの試験**: 既存の 5 本がタブの数（7）に頼っている所を 9 に合わせる（`data-ws` で選ぶ形はそのまま）。`tests/shell.test.ts` を 9 つに。
   手順を足す: タブ 9 つ・Alt+8／Alt+9・上の 4 つの幅でタブが欠けない・375px でページが横スクロールしない・一括で中央が差し替わり、戻るとビューアの拡大率が保たれている・`setOverlay` の絵が拡大に追従する。
7. `docs/assetmaker/ui-spec.md` のワークスペースの表を 9 つに直す。

## 7. 決まり

- 作業は自分の worktree だけ。`git stash`・`git clean`・`git reset --hard`・枝の切り替え・push は禁止。**依存は足さない**（npm も Python も）。
- 本番（`D:\AI\tools\vectorize\repo`・ポート 5180／5181）は触らない。Oracle の GPU は読むだけ（`POST /api/gpu/*` を呼ばない）。
- **重みを自分で取りに行かない。** 取り込みの処理は書くが、本物の URL へのダウンロードは走らせない（試験は手元の偽サーバで）。本物の重みは主が利用者の許しを得てから入れる。
- コミットは `git commit` だけの単独コマンドで（同じコマンドに `-n` を持つ別コマンドを並べるとフックに止められる）。日本語の件名。
- 試験の検査を弱めない。頼まれていない整形・改名・作り直しをしない。
- TypeScript: strict・enum なし・import は `.ts` つき・型だけの import は `import type`（Node の strip-types で試験を回すため）。
- 既定では出力が変わらないこと: 08・09 を開かない限り、今までの 5 本の通し試験と `npm run test:all` がそのまま通る。
- 実物の結果は PNG にして Read で見る（数字が通っていても絵が壊れていることがある）。
