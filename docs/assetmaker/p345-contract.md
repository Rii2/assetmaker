# Phase 3〜5 の契約（色の管理・ベクターの最適化・背景と線画）

2026-12-18。計画書 `plan.md` の PHASE 3・4・5 を、3 系統の並行で作る。型の正本は
`src/core/types.ts`（追加分）・`src/color/types.ts`・`src/vecopt/types.ts`・`src/cutout/types.ts`・`src/layers/types.ts`（追加分）。
型のファイルと、この文書・`p345-ui-spec.md` は主（設計）が持つ。担当は編集しない（直したい所は報告）。

## 1. 決めたこと

| 項目 | 決定 |
|---|---|
| ワークスペース | 7 つにする: 01 読み込み / 02 復元 / **03 切り抜き（新・id `cutout`）** / 04 ベクター / 05 色 / 06 レイヤー / 07 書き出し。Alt+1〜7 |
| Phase 3 の場所 | 05 色。色数（〜256・カスタム）・方式 4 種・色の保護 6 種・パレットの保存／読み込み／別の画像へ一括で当てる |
| Phase 4 の場所 | 04 ベクター の下に「最適化」。前後の比較・節点数・ファイルサイズ・警告 |
| Phase 5 の場所 | 03 切り抜き。「背景を除く」（AI／縁の色／色を選ぶ・仕上げ・ブラシ）と「線画を取り出す」。結果は作業画像になる（復元と同じ扱い） |
| AI の切り抜き | AI サーバに `/api/matte`（isnet-anime・onnxruntime・CPU）。既にディスクにある重みを使う。BiRefNet・SAM 2 は入れない（比較だけ文書に残す） |
| レイヤーの「背景を除く」 | `mode: 'ai'` を足す（Phase 2 で先送りした分） |
| やらない | CLI への追加・Oracle の段の変更・SAM 2 の対話式の切り抜き・ディザ・パレットのクラウド共有 |

掟（計画書 §7）: 既存機能を壊さない・元画像を書き換えない・絵柄（輪郭・色・顔）を変えない・新機能は独立したモジュール・
既定の設定では今までと同じ出力・GPU が無くても動く・進み具合を出す・大きい画像で落ちない。

## 2. 担当と所有ファイル

### 第 1 波（処理の本体。画面のファイルは触らない）

| 系統 | 所有（編集してよい） |
|---|---|
| **色（T3-ENG）** | `src/core/quantize.ts`・`src/core/quantize-alt.ts`（新）・`src/core/pipeline.ts`・`src/color/reduce.ts`・`src/color/palette-io.ts`・`src/color/library.ts`・`src/util/zip.ts`（すべて新）・`tests/color.test.ts`（新）・`tests/pipeline.test.ts`（追加だけ） |
| **ベクター（T4-ENG）** | `src/core/optimize.ts`（新）・`src/export/vector.ts`・`src/vecopt/report.ts`（新）・`tests/optimize.test.ts`（新） |
| **切り抜き（T5-ENG）** | `src/cutout/key.ts`・`mask.ts`・`lineart.ts`・`client.ts`（すべて新）・`src/layers/ops/remove-bg.ts`・`src/layers/ai.ts`・`src/psd-doc-worker.ts`（追加だけ）・`tests/cutout.test.ts`（新）・`tests/layers-ops.test.ts`・`tests/layers-doc.test.ts`（追加だけ） |
| **AI サーバ（T5-SRV）** | `ai-server/**`・`docs/assetmaker/p5-models.md`（新） |
| **枠（T-SHELL）** | `index.html`・`src/main.ts`・`src/shell/**`・`src/style.css`・`src/viewer.ts`・`tests/shell.test.ts`・`scripts/e2e-restore.mjs`・`scripts/e2e-layers.mjs`・`docs/assetmaker/ui-spec.md` |
| 主 | 型のファイル・契約と仕様の文書・`package.json`・統合 |

### 第 2 波（画面。仕様は `p345-ui-spec.md`）

| 系統 | 所有 |
|---|---|
| **色の画面（T3-UI）** | `src/color/panel.ts`・`src/color/worker.ts`・`src/color/color.css`・`src/palette-ui.ts`・`index.html` の `data-ws-panel="color"` の中・`src/main.ts` の `[P3]` の区画と設定まわり（`Settings`・`syncControls`・`updateLabels`・`changed`・`process` に渡す options）・`scripts/e2e-color.mjs`・`tests/color-ui.test.ts` |
| **最適化の画面（T4-UI）** | `src/vecopt/panel.ts`・`src/vecopt/vecopt.css`・`src/worker.ts`（追加だけ）・`index.html` の `#vecopt-panel` の中・`src/main.ts` の `[P4]` の区画と結果まわり（`showResult`・`present`・`download`・`renderStats` のベクターの行）・`scripts/e2e-vecopt.mjs`・`tests/vecopt-ui.test.ts` |
| **切り抜きの画面（T5-UI）** | `src/cutout/panel.ts`・`src/cutout/brush.ts`・`src/cutout/cutout.css`・`src/layers/panel.ts`（「背景を除く」の方法の行だけ）・`index.html` の `#cutout-panel` の中・`src/main.ts` の `[P5]` の区画・`scripts/e2e-cutout.mjs`・`tests/cutout-ui.test.ts` |

どの系統も、ほかの系統のファイルは読むだけ。足りない物・おかしい物は報告に書く。

## 3. Phase 3: 色（T3-ENG）

### 3.1 `quantize()` を広げる

```ts
export interface QuantizeOptions { method?: QuantizerId; protect?: ColorProtect; fixed?: RGB[] }
export function quantize(img, maxColors, scale = 1, source?, opts?: QuantizeOptions): Quantized
```

- **`opts` 無し、または `method` が 'kmeans'・`protect` が全部 false・`fixed` 無し → 出力は今までと 1 バイトも変わらない**（試験で固定する。今の `quantize` を呼んだ結果の index・rgb を、変更前の実装の出力と突き合わせる）。
- **65 色以上は例外**: 色をまとめる基準をゆるめた（今までの基準だと 256 を頼んでも 24 色ほどにしかならなかった）。画面は今まで 64 色までだったので、変わるのは 65 色以上を直接頼む呼び方だけ。64 色以下は変更前と突き合わせて一致（独立レビューで 136 通り）。
- `maxColors`: 0（自動）か 2〜256。257 以上は 256 に丸める。色数が増えても落ちない（`Uint16Array` の index・`TRANSPARENT = 0xffff` はそのまま）。
- **方式**（`src/core/quantize-alt.ts`）: `median-cut`・`octree`・`wu` は「パレットを作る段」だけを差し替える。作ったパレットを初期値として、
  今までの「平らな画素と細線の芯で学習 → 縁の画素は混ざりとして分解して割り当て」に渡す（輪郭と色面を保つため。方式ごとに別の割り当てを書かない）。
  - Median Cut: 画素数 × 広がりが最大の箱を、最長軸の中央値で割る（OKLab）。
  - Octree: 深さ 6。葉が色数を超えたら、画素数の少ない深い節からまとめる。
  - Wu: 32³ のヒストグラムの累積モーメントで、分散の減りが最大の切り方を選ぶ（Xiaolin Wu 1992）。
  - 3 つとも決定的（同じ入力 → 同じ出力。乱数を使わない）。
- **固定パレット**（`fixed`）: 学習しない。パレット = 渡された色（重複は除く。2〜256）。割り当ては今までと同じ（縁の分解つき）。使われなかった色は `Quantized` から外してよい（`count` は使われた色の数）。
- **色の保護**（`protect`）: 「先に枠を取る」。保護ごとに、その種類の画素だけから m 色を学習して固定の枠にし、残りの枠を通常の方式で学習する。
  枠どうしが近すぎる（OKLab 0.02 未満）ときは 1 つにまとめて枠を返す。全部で `maxColors` を超えない。
  | 保護 | 対象の画素 | 取る枠 |
  |---|---|---|
  | outline | 細線の芯（今の RIDGE 分類）のうち暗い側（L が全体の 25 パーセンタイル以下） | 1 |
  | skin | OKLCh で 色相 25°〜85°・彩度 0.025〜0.16・L 0.45〜0.93 の、平らな画素 | 2（明るい側と暗い側。対象が全体の 0.5% 未満なら 0） |
  | shadow | L が全体の 20 パーセンタイル以下の、平らな画素 | max(1, round(N / 8)) |
  | highlight | L ≥ 0.9 かつ、周り（半径 = 長辺の 2%）より L が 0.15 以上明るい小さな面 | 1（対象が 8 画素未満なら 0） |
  | gradient | なだらかに変わる面（隣との差が小さいが、半径 8 画素で見ると差がある） | 学習の重みを 3 倍（枠は取らない） |
  | alpha | アルファ 128〜254 の画素 | 学習の重みを 0（枠は取らない） |
  - しきい値は上を出発点に、試験の絵で確かめて直してよい（直したら報告）。
  - 自動（`maxColors` 0）のときは、決まった色数に対して同じ処理をする。
- `pipeline.ts`: `opts.quantizer`・`opts.protect`・`opts.fixedPalette` を `quantize` に渡す。3 つとも未指定なら今までの呼び方と同じ（出力が変わらないこと）。`fixedPalette` があるとき `colors` は使わない。

### 3.2 そのままの大きさで減色する（`src/color/reduce.ts`）

```ts
export function reduceImage(img: RGBAImage, o: ReduceOptions): ReduceResult
```

- ベクター化しない。`quantize` して、画素をパレットの色に置き換えた同じ大きさの画像を返す。アルファは入力のまま。
- `keepEdges`（既定 true）: 縁の画素は、割り当てた 2 色の混ざりで出す（今の `src/layers/ops/reduce.ts` と同じ考え。そちらの実装を読んで、同じ結果になる所は合わせる。reduce.ts 自体は変えない）。
- `error`: 入力との OKLab の距離 × 100 の平均（アルファ ≥ 128 の画素）。`palette`: 使われた色と割合（多い順）。
- 目安: 1300×1300・64 色で 1 秒以内。24M 画素でも落ちない（大きな一時配列を画素数 × 数本までに）。

### 3.3 パレットの読み書き（`src/color/palette-io.ts`）

```ts
export function serializePalette(p: { name: string; colors: string[] }, fmt: PaletteFormat): Uint8Array
export function parsePalette(bytes: Uint8Array, filename: string): { name: string; colors: string[] }   // 失敗は PaletteParseError
export function normalizeHex(s: string): string | null   // '#abc'・'ABCDEF'・'#aabbcc' → '#aabbcc'。だめなら null
```

- JSON: `{ "format": "assetmaker-palette", "version": 1, "name": …, "colors": ["#rrggbb", …] }`。
- GPL: `GIMP Palette` / `Name:` / `Columns:` / `r g b\tname`。読むときは `#` の行と空行を飛ばす。
- ASE: Adobe Swatch Exchange（`ASEF`・版 1.0・色ブロック 0x0001・RGB の float32 BE）。読むときは RGB・Gray・CMYK（単純換算）・LAB（D50 → sRGB）を受け、グループのブロックは飛ばす。
- HEX: 1 行 1 色（`#` は有っても無くても）。Lospec の `.hex` と同じ。
- 読むときの判定は中身優先（`ASEF`・`GIMP Palette`・`{`）、だめなら拡張子、最後に HEX の一覧として試す。0 色・257 色以上・壊れた ASE は `PaletteParseError`（日本語の文）。
- 往復: どの形式も、書いて読むと同じ色の並びに戻る（ASE は float の丸めで ±0）。

### 3.4 パレットの置き場（`src/color/library.ts`）

```ts
export interface PaletteLibrary {
  list(): SavedPalette[];                                   // 新しい順
  save(name: string, colors: string[]): SavedPalette;       // 同じ名前があれば「名前 2」
  rename(id: string, name: string): void;
  remove(id: string): void;
}
export function createPaletteLibrary(storage: Pick<Storage, 'getItem' | 'setItem'>, key = 'assetmaker.palettes'): PaletteLibrary
```

- 上限 50 件（超えたら古い物から捨てる）。壊れた JSON・知らない形は空として扱う（例外を出さない）。保存に失敗（容量）したら Error（日本語の文）。

### 3.5 ZIP（`src/util/zip.ts`）

`export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array` — 無圧縮の ZIP（CRC32・UTF-8 の名前・同名は「名前 (2)」）。依存は足さない。

## 4. Phase 4: ベクターの最適化（T4-ENG）

```ts
// src/core/optimize.ts（DOM に依存しない）
export function optimizeVector(v: VectorImage, o: OptimizeOptions): { vector: VectorImage; removed: OptimizeReport['removed'] }
export function countNodes(v: VectorImage): number
// src/export/vector.ts
export interface ExportOptions { …; precision?: number }   // 0..3。未指定 = 2（出力は今までと 1 バイトも変わらない）
// src/vecopt/report.ts
export function measure(v: VectorImage, eo: ExportOptions): VectorSize
export function buildReport(before: VectorImage, after: VectorImage, removed, eo: ExportOptions, ms: number): OptimizeReport
export async function diffVectors(a: VectorImage, b: VectorImage, render: Renderer, maxSide = 512): Promise<OptimizeDiff>
```

- `optimizeVector` は入力を書き換えない。返す `vector` は `shapes`・`stats.nodes` を更新したもの（`palette`・`basePalette`・`lineArt`・`width`・`height`・`scale` はそのまま。`role: 'line'` も保つ）。
- 処理の順: ①repair → ②dedupe → ③minArea（微小な図形）→ ④simplify・smooth・straighten（図形ごと）→ ⑤mergeSameColor → 最後に `precision` は書き出しで効かせる（`vector` の座標は丸めない）。
- **repair**: 部分 path ごとに、Z で閉じていなければ閉じる・点が 3 つ未満や面積が 0.01 画素² 未満なら除く・NaN や無限大の座標を含む部分 path は除く。
- **dedupe**: 同じ色で、節点の列が同じ（誤差 0.05 画素以内）図形は 1 つにする。
- **minArea**: 図形の面積（部分 path の符号つき面積の和の絶対値）が `minArea` 未満なら除く。
  ただし **重ね方が切り抜き（下の図形が上の図形の形にくり抜かれている）ときは、除くと穴が空く**ので、穴にならないと確かめられた物だけ除く
  （確かめ方: 除いた前後を描いて、その図形の外接矩形の中で差が出ないこと。確かめられないなら除かない）。
- **simplify**: 許す誤差 `tol = simplify² × 1.5 + smooth × 1.0`（元画像の画素）。隣り合う 2 つの区間を 1 つの 3 次ベジェにまとめ直して、元の曲線との最大のずれが `tol` 以下ならまとめる（貪欲に繰り返す）。
  角（`cornerAngle` より鋭い折れ）はまたがない。直線と直線が一直線（ずれ `tol/2` 以下）なら 1 本にする。始点と終点が同じ閉じた形は保つ。
- **straighten**: 3 次ベジェの制御点が弦からのずれ `max(0.05, tol/4)` 以下なら L にする。
- **mergeSameColor**: 重なり順で隣り合う（間に別の色の図形が無い）同じ色の図形を、1 つの path（部分 path の連結）にする。
  描いた結果が変わる組（塗りの規則で重なりが抜けるなど）はまとめない。`role` が違う物はまとめない。
- **形を守る**: どの設定でも、節点が 0 になる・図形が全部消える、を起こさない（そうなる設定なら、その処理を飛ばす）。
  全部の図形が壊れている入力（NaN だけ・閉じていない物だけ）は、入力をそのまま返す（トレーサの出力では起きない）。
- **`minArea` は輪（島）ごとに判定する**（同じ色の小さな島は 1 つの図形にまとまって出てくるため、図形の合計では拾えない）。重ね方が切り抜きのときは、除くと穴が空く物は除かないので、ほとんど効かない（画面の `?` に書く）。
- `diffVectors`: 両方を長辺 `maxSide` で描いて、RGB の差の平均・99 パーセンタイル・差 > 24 の画素の割合を出す。`mean > 1.5` か `changed > 0.02` なら
  `warn` に「形が変わっています（2.4%）」（割合は changed）。`Renderer` は `src/export/render.ts` の型（試験は `renderSharp`）。
- 目安: Lea（650×650・約 1,000 図形）で `optimizeVector` 300ms 以内。標準の設定で `changed` < 1%。
  実測（12-18・小さな輪の上限を入れた後）: 標準で節点 −8〜−16%・バイト −16〜−23%（当初の目安「節点 −25%」は、接合点と角を動かさない限り届かない。形を守る側を採った）。
  **小さな輪は元の形のまま**: 輪ごとの許す誤差の上限は `min(0.25 × 太さ, k × 外接矩形の短辺)`。k は短辺 8px 以下で 0.015、20px 以上で 0.1、間は線形。共有する鎖は両側の小さい方。6〜8px の円が多角形になる（標準で changed 2.3%）のを 0.0〜0.7% に抑える代わりに、実物の節点の削減は 5〜7 ポイント減った（Lea stacked −17.8% → −10.5%）。試験の下限もそれに合わせて下げてある（stacked −10%・cutouts −7%）。削減を優先して戻すなら `SIZE_CAP_K0/K1` を上げる（円の形とは二律背反）。

## 5. Phase 5: 背景と線画

### 5.1 色で抜く（T5-ENG・`src/cutout/key.ts`）

```ts
export function keyMask(img: RGBAImage, o: KeyOptions): { mask: Mask; note: string; removed: number }   // removed = 消した割合 0..1
export function borderColor(img: RGBAImage): RGB | null
```

- `colors: 'border'`: 今の `src/layers/ops/remove-bg.ts` と同じ規則（四辺で一番多い色・OKLab のしきい値・つながった所だけ）。同じ入力で同じマスクになること（remove-bg.ts の該当部分をこちらに移して、remove-bg.ts はこちらを呼ぶ形にしてよい。既存の試験が通ること）。
- `colors: RGB[]`: どれかの色から T 以内の画素を消す。`contiguous` なら、その画素のうち画像の縁とつながっている所だけ。
- 元から透明な所は 0 のまま（透明を増やすだけ。不透明にはしない）。`note` は「背景 #ffffff を除きました（67%）」の形。消す所が無ければ `removed: 0` と「除く色が見つかりませんでした」。

### 5.2 マスク（T5-ENG・`src/cutout/mask.ts`）

```ts
export function maskFromAlpha(img: RGBAImage): Mask
export function refineMask(mask: Mask, o: MaskRefine): Mask                          // shift → feather。入力は書き換えない
export function applyStrokes(mask: Mask, strokes: BrushStroke[], limit?: Mask): Mask // restore は limit（元のアルファ）を超えない
export function compose(img: RGBAImage, mask: Mask, o?: { defringe?: boolean; background?: RGB; reach?: number }): RGBAImage   // reach = 切り口から色を直す幅（既定 2・2..8）。縁を広げた（shift > 0）ときは shift + 2 を渡す
```

- `compose`: アルファ = min(元のアルファ, マスク)。`defringe` は、切り口の帯（背景の色 B と内側の色 F が混ざった画素）を「F と B の混ざり具合 t」に解き直す:
  色は F に戻し、アルファは min(今のアルファ, (1 − t) × 255) に下げる（**上げることは無い**。切り口から 8 画素より内側は色もアルファも触らない。元の背景の上に重ねると元の絵に戻る）。
  背景の色は `background`（無ければ、除いた側の縁の色から推定）。やわらかい縁の絵で、暗い下地に重ねたときに明るい線が残るのを防ぐための作り（12-18・48cf45b）。
  `defringe: false` はアルファを変えない。アルファ 0 の画素の RGB は、近くの不透明な色で埋める（縁に白や黒がにじまないように）。
- ブラシ: 点と点の間を半径で塗りつぶす。`hardness` 1 でくっきり、0 で半径いっぱいのぼかし。`erase` は 0 へ、`restore` は `limit` へ近づける。
- 目安: 1300×1300 で `refineMask` 150ms・`compose` 200ms・1 筆 20ms 以内。

### 5.3 線画（T5-ENG・`src/cutout/lineart.ts`）

```ts
export function extractLineArt(img: RGBAImage, o: LineArtOptions): LineArtResult
```

- **中の線**: 周りより暗くて細い所。細さは「明るさ L の black top-hat（closing − 元。半径 = 太さの上限の半分）が 0.07 以上」で決め、そのうち L ≤ maxLightness の画素を線にする（減色を通さず画素で行う）。
  細さの判定が暗さのしきい値に依らないので、**ほかの設定が同じなら maxLightness を上げて線が減ることは無い**（低い値の線 ⊆ 高い値の線。試験で確かめている）。塗りの上の線（茶色の上の焦げ茶）も拾える。
  太いベタの中と縁は線にしない。maxWidth を上げたときは「ほぼ」増える一方だが、交点の復元と縁の 1 画素が揺れるので厳密な包含ではない（12-18・30a5495）。
  `'auto'`: 暗さ = min(0.35, max(0.2, 暗い側から不透明な画素の 0.5% に届く L + 0.06))。太さ = 暗い所の芯線の半幅の分布（97 パーセンタイル）× 2（上限は長辺の 3%。山が無ければ長辺 × 1.2%）。
  太さの自動は自動の暗さから見積もる（手で動かした暗さに依らない）。使った値を `resolved` に入れる。
  アンチエイリアスの縁はなめらかなまま残す（2 値にしない）。線の候補（上の条件を満たす画素）とそのまわり 1 画素で、アルファ = min(D, max(S, K))。
  D = 暗さの傾斜（L ≤ maxLightness なら 1、それより明るければ紙の明るさへ向けて 1 → 0）。
  S = 被覆の見積もり = th ÷（max(周りの明るさ − 近く（十字に半径 2・斜めに 1）の一番暗い L, 0.12) × 0.7）を 0..1 に切った値。
  K = インクそのものの暗さ: clamp((autoL + 0.2 − L) / 0.2, 0, 1)。autoL は 'auto' の暗さ（絵だけから決まり、利用者が濃さを動かしても同じ）。インクの暗さ（L ≤ autoL）の画素は K = 1 で、被覆で薄くしない。
  S と K は maxLightness に依らず、D は maxLightness に対して増える一方なので、**画素ごとのアルファも濃さを上げて減らない**（試験あり）。
  濃さ 1.0 でも縁は階段状にならない（以前は縁が全部 255 の 2 値でのこぎり状になり、線が最大 1 画素ずつ太かった）。既定（濃さ 'auto'）では、線の中のインクの面は従来どおり不透明で、変わるのは外側の縁だけ（クマ・Lea で不透明な画素はほぼ同数・coverage は 3〜4% 減）。
- **外の輪郭**: 絵の外形（アルファ ≥ 128 の所。全面が不透明な絵は、縁の色を背景とみなして除いた残り）の境目に、太さ `outlineWidth` の線を引く（内側に）。
- **太さの調整**: `thickness` 画素ぶん、線のマスクを広げる／縮める（なめらかさを保つ）。**途切れをつなぐ**: `closeGaps` 画素以下のすき間を、線の向きに沿ってつなぐ（べったり埋めない。closing で太らせて元の太さへ戻す）。
- **色**: `'original'` は元の画素の色（線の所だけ）、RGB ならその色で塗る。**背景**: 透明か白。
- 線が 0.05% 未満なら `note` に「線が見つかりませんでした」。
- 目安: 1300×1300 で 600ms 以内。

### 5.4 AI の切り抜き（T5-SRV と T5-ENG）

**サーバ（`ai-server`）**

- `POST /api/matte`（multipart: `image` = PNG/JPEG/WebP、`model` = `isnet-anime`（既定・今はこれだけ））→ 202 と job（`/api/restore` と同じ形）。
  結果 `GET /api/jobs/{id}/result` = **8bit グレーの PNG（入力と同じ大きさ。255 = 被写体）**。`X-Assetmaker-Info` に JSON（`engine`・`device`・`ms`。日本語は入れない）。
- 推論: onnxruntime（CPU）で ISNet。入力を 1024×1024 に縮めて正規化 → 出力を最小最大で 0..1 → 元の大きさへ Lanczos で戻す。
  入力にアルファがあれば、白地に重ねてから推論し、結果に元のアルファを掛ける。
- 重み: 設定 `matte_model = "D:/AI/models/rembg/models/isnet-anime/isnet-anime.onnx"`（`config.default.toml`。無ければ `available: false` と理由）。**重みは取りに行かない**（ディスクに在る物だけ使う）。
- `GET /api/health` に `matte: { available, engine: "isnet-anime", device: "cpu", reason }` を足す（今までの項目は変えない）。
- 上限: 入力 1,600 万画素（超えたら `too_large`）。同時に 1 件（復元の job と同じ列）。セッションは 1 回作って使い回す（初回だけ遅い）。
- 依存: `onnxruntime`（CPU 版）と `numpy` を `pyproject.toml` に足してよい（この 2 つだけ）。`uv lock` を更新する。
- 試験: 偽のセッションでの API の試験・`-m real` で本物の重みの試験（Lea の白地の絵で、四隅が 0・顔の中心が 255）。
- `docs/assetmaker/p5-models.md`: rembg（u2net・isnet-anime）・BiRefNet・SAM 2 の「用途・重みの大きさ・速さの目安・コードと重みのライセンス・採否」の表（公式のページで確かめた事実と URL。確かめられなかった所は「未確認」と書く）。

**画面側（T5-ENG・`src/cutout/client.ts`）**

```ts
export function matte(png: Blob, o: { baseUrl: string; signal?: AbortSignal; onProgress?: (text: string) => void }): Promise<{ mask: Blob; info: MatteInfo }>
export function createMatteFn(cfg: { baseUrl: string }, codec?: { encode(img): Promise<Blob>; decodeMask(blob): Promise<Mask> }): MatteFn
```

- `src/restore/client.ts` と同じ作り（job を投げて待つ・中止・127.0.0.1 と localhost 以外の URL は拒む・失敗は `CutoutError` の code に直す）。
- `matte` が無い古いサーバ（404）や `available: false` は `ai_unavailable`。

### 5.5 レイヤーの「背景を除く」に AI（T5-ENG）

- `RemoveBgParams.mode === 'ai'`: `ctx.matte` でマスクを取り、`refineMask({ shift: 0, feather: params.feather, defringe: true })` → `compose`。`ctx.matte` が無ければ code `ai_unavailable`。
  16 画素未満の辺・空のレイヤーは skipped。`note` は「AI で切り抜きました（残り 42%）」。
- 文書 worker: `process`／`preview` に `ai` が来ていて op が remove-bg の ai のとき、`createMatteFn` を作って `ctx.matte` に渡す（`DocumentDeps.matte` で差し替えできるように）。
  `ai_unavailable`・`gpu_busy` は ai-clean と同じく全体の error。`opLabel` は types.ts 側で「背景を除く（AI）」にしてある前提で書いてよい（主が足す）。

## 6. 枠の準備（T-SHELL・第 1 波）

1. **ワークスペース `cutout` を足す**: `WorkspaceId`・`WORKSPACE_IDS`（import, restore, cutout, vector, color, layers, export）・タブ「切り抜き」（番号は 01〜07 に振り直す）・Alt+1〜7・
   `data-ws-panel="cutout"` の欄と `<div id="cutout-panel">`・CSS の出し分け。中身は第 2 波が入れるので、今は 1 行「準備中」ではなく、空の欄 + 既存の `.ws-empty` の作りで「画像を開くと使えます」。
   タブは 7 つになるので、幅が足りないときはタブの列をその場で横スクロール（ページは横スクロールさせない・選んだタブが見える位置へ）。
2. **置き場所**: 色の欄の先頭に `<div id="color-panel"></div>`、ベクターの欄の最後に `<div id="vecopt-panel"></div>` を置く（今ある部品はそのまま）。
3. **比較の表示を共通にする**: 今の `layerPreview`（加工前｜加工後）を、どのワークスペースからも使える形にする。
   ```ts
   interface CompareView { before: RGBAImage; after: RGBAImage; tagLeft: string; tagRight: string; labels?: [string, string, string] }  // labels = 切替の 3 つ（既定 比較/加工前/加工後）
   function showCompare(owner: WorkspaceId, view: CompareView | null): Promise<void>
   ```
   `owner` のワークスペースを見ている間だけ出る。レイヤーのパネルは今までどおり動く（`e2e-layers` が通る）。
4. **切り抜きの適用（作業画像の段）**: 復元の次の段として足す。
   ```ts
   interface StageResult { image: RGBAImage; label: string }   // label = 履歴の行に出す名前（「背景なし」「線画」）
   function getStageInput(): { image: RGBAImage; name: string } | null   // 切り抜きの入力 = 復元を適用していればその結果、していなければ元画像（PSD なら合成画像）
   function applyCutout(r: StageResult | null): Promise<void>          // 作業画像にする／外す。ベクター化し直す
   ```
   - 履歴（左欄）: 元画像 → 復元後（あれば）→ 切り抜き後（あれば）。行を押すとその段まで戻る／進む。
   - 復元を掛け直す・外す・レイヤーを変える・別の画像を開く → 切り抜きは外れる（toast「画像が変わったので切り抜きを外しました」）。色の編集の扱いは復元と同じ。
   - 切り抜きワークスペースにいる間はベクター化を走らせない（復元・レイヤーと同じ `deferRun`）。タブの印（●）。
   - これらを `src/main.ts` に `// ==== [P5] …` の区画で用意し、第 2 波のパネルが呼べる形（関数として在る）にする。第 2 波が入れる場所として `// ==== [P3] 色 ====`・`// ==== [P4] 最適化 ====`・`// ==== [P5] 切り抜き ====` の区画（開始と終了の行）を作る。
5. **中央の道具の口**（`src/viewer.ts`。第 2 波のブラシと「色を選ぶ」が使う）:
   ```ts
   interface ViewerTool { cursor?: string; down?(pt: {x:number;y:number}, ev: PointerEvent): void; move?(pt, ev): void; up?(pt, ev): void; hover?(pt | null, ev): void }
   viewer.setTool(tool: ViewerTool | null): void      // 道具があるあいだ、左ドラッグは移動ではなく道具へ（Space+ドラッグ・中ボタン・ホイールは今までどおり）。pt は元画像の画素（絵の外でも値を返す）
   viewer.imageToClient(x: number, y: number): { x: number; y: number }
   viewer.scale: number                               // 元画像 1 画素が画面の何 px か（読むだけ）
   ```
   比較の仕切り（ドラッグで動く線）は、道具があるあいだも線の上なら動かせること。道具が無いときの動きは今までと同じ。
6. **通しの試験**: `e2e-restore.mjs`・`e2e-layers.mjs` がワークスペースの番号（Alt+数字・「05 レイヤー」など）に頼っている所を、`data-ws` で選ぶ形に直す。`tests/shell.test.ts` を 7 つに合わせる。
   手順を足す: タブ 7 つ・Alt+1〜7・幅 375px でタブの列が横スクロールしてページは横スクロールしない・切り抜きの欄が空の状態で崩れない。
7. `docs/assetmaker/ui-spec.md` のワークスペースの表を 7 つに直す。

## 7. 試験（各系統が書く）

- 既定では出力が変わらないことを、**変更前の実装の出力と突き合わせて**固定する（quantize・pipeline・toSVG）。
- 合成の絵（平らな色・グラデーション・細線・半透明の縁・小さなハイライト・肌色 2 段）と、実物（`tests/fixtures/` の Lea・`tests/fixtures/layers/*.psd`）の両方で確かめる。
- 0×0・1×1・全部透明・1 色だけ・24M 画素（落ちないことだけ）を通す。
- 実物の結果は PNG にして **Read で見る**（数字が通っていても絵が壊れていることがある）。
- `npx tsc --noEmit -p .`・`npm run build`・`npm run test:all` と、自分の試験が通る。

## 8. 決まり

- 作業は自分の worktree だけ。`git stash`・`git clean`・`git reset --hard`・枝の切り替え・push は禁止。依存は足さない（T5-SRV の onnxruntime と numpy だけ例外）。
- 本番（`D:\AI\tools\vectorize\repo`・ポート 5180／5181）は触らない。Oracle の GPU は読むだけ（`POST /api/gpu/*` を呼ばない）。
- コミットは `git commit` だけの単独コマンドで（同じコマンドに `-n` を持つ別コマンドを並べるとフックに止められる）。日本語の件名。
- 試験の検査を弱めない。頼まれていない整形・改名・作り直しをしない。
- TypeScript: strict・enum なし・import は `.ts` つき・型だけの import は `import type`（Node の strip-types で試験を回すため）。
