# アセットメーカー Phase 1 — 契約書（担当・API・型）

2026-12-18。Phase 1（AI 復元）と画面の枠（6 ワークスペース）を 3 系統で並行開発するための取り決め。
**ここに書いた名前・型・JSON の形は、他の系統が当てにして書く。変えたいときは勝手に変えず、報告に「契約からの変更」として書く。**
画面の見た目と文言は [ui-spec.md](ui-spec.md)。計画の原文は [plan.md](plan.md)、調査は [phase0-survey.md](phase0-survey.md)。

## 0. 全体像

```
ブラウザの画面 (vite preview 127.0.0.1:5180)
 ├─ 既存エンジン (worker.ts / src/core / src/export)      ← 触らない
 ├─ src/shell/**      画面の枠（ワークスペース切替・左欄・下の状態欄）   [系統 SHELL]
 ├─ src/restore/**    復元モジュール（UI・混合・忠実度検査・サーバ呼び出し） [系統 RESTORE]
 └─ HTTP → ai-server/ (Python, 127.0.0.1:5181)          [系統 SERVER]
              ├─ Real-CUGAN  ncnn-vulkan（CPU 可）
              └─ Real-ESRGAN ncnn-vulkan（GPU のみ）
```

- 元画像は書き換えない。復元結果は「作業画像」として別に持ち、いつでも元へ戻せる。
- AI サーバが落ちていても、画面は今までどおり動く（AI の項目だけ「使えません」）。
- GPU は Oracle と共有。**Oracle の GPU の口は読むだけ**（`POST /api/gpu/open|close` は呼ばない）。

## 1. 実測（2026-12-18・RTX 4070 12GB・常駐で約 11GB 使用中）

| エンジン | 入力 | 設定 | 時間 | VRAM 増分 |
|---|---|---|---|---|
| Real-CUGAN se | 650² | 2× conservative **CPU** (`-g -1`) | 9.0 秒 | — |
| Real-CUGAN se | 650² | 4× conservative **CPU** | 13.9 秒 | — |
| Real-CUGAN se | 1300² | 2× conservative **CPU** | 33.9 秒 | — |
| Real-CUGAN se | 1300² | 2× GPU tile 64 | 1.9 秒 | +109MB |
| Real-CUGAN se | 1300² | 2× GPU tile 200 | 1.5 秒 | +260MB |
| Real-CUGAN se | 1300² | 4× GPU tile 100 | 2.0 秒 | +173MB |
| Real-ESRGAN x4plus-anime | 1300² | 4× GPU tile 64 | 4.5 秒 | +254MB |
| Real-ESRGAN x4plus-anime | 1300² | 4× GPU tile 200 | 3.6 秒 | +355MB |
| Real-ESRGAN x4plus | 1300² | 4× GPU tile 100 | 8.6 秒 | +585MB |
| Real-ESRGAN animevideov3 | 1300² | 2× GPU tile 200 | 1.5 秒 | +131MB |

- Real-ESRGAN は `-g -1` が使えない（`invalid gpu device`）。**CPU で動くのは Real-CUGAN だけ。**
- GPU の番号は 0（RTX 4070）。番号 2 は Microsoft Basic Render Driver なので使わない。
- 小さいタイルなら VRAM は 100〜600MB で足りる → **Oracle の当番を取らずに、空いている VRAM の範囲で GPU を使う**（下の 4.3）。

実行ファイル:
- `D:\AI\tools\realcugan\realcugan-ncnn-vulkan-20220728-windows\realcugan-ncnn-vulkan.exe`（MIT・zip の sha256 `c6e08d46c11704b1e3a1ada9ddd591cb5005f52f132136c8633ba25def400e01`・45,977,449 bytes・`https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/20220728/realcugan-ncnn-vulkan-20220728-windows.zip`）
  - `models-se`: up2x-{conservative,no-denoise,denoise1x,denoise2x,denoise3x} / up3x-{conservative,no-denoise,denoise3x} / up4x-{conservative,no-denoise,denoise3x}
  - 引数: `-i in -o out -s {2,3,4} -n {-1=conservative,0=なし,1,2,3} -t tile -g {-1=cpu,0} -m <models-se のパス>`
- `D:\AI\tools\realesrgan\realesrgan-ncnn-vulkan.exe`（BSD-3）
  - モデル: `realesrgan-x4plus-anime`（4× 固有）/ `realesrgan-x4plus`（4× 固有）/ `realesr-animevideov3`（x2・x3・x4）
  - 引数: `-i in -o out -n <model> -s {2,3,4} -t tile -g 0`。x4plus 系は `-s 2` でも中は 4× で走り、出力を縮める。

## 2. 枝・作業ツリー・担当ファイル

統合の枝は `assetmaker/p1`（`D:\AI\worktrees\assetmaker-p1`）。各系統は自分の作業ツリーだけを触り、自分の枝にコミットする。

| 系統 | 枝 | 作業ツリー | 触ってよいファイル |
|---|---|---|---|
| SERVER | `assetmaker/p1-server` | `D:\AI\worktrees\assetmaker-p1-server` | `ai-server/**`・`vite.config.ts`・`.gitignore`（追記のみ） |
| SHELL | `assetmaker/p1-shell` | `D:\AI\worktrees\assetmaker-p1-shell` | `index.html`・`src/style.css`・`src/shell/**`・`src/main.ts`（**下の 5.4 に書いた範囲だけ**）・`public/favicon.svg` |
| RESTORE | `assetmaker/p1-restore` | `D:\AI\worktrees\assetmaker-p1-restore` | `src/restore/**`・`tests/restore.test.ts`・`tests/fixtures/restore/**` |

共通の決まり:
- 上の表に無いファイルは編集しない。必要だと思ったら、編集せずに報告へ書く。
- `git stash` は使わない。`git clean`・`git reset --hard`・枝の切り替えもしない。push しない。
- `npm install` / `npm ci` / 依存の追加はしない（`node_modules` は用意済み）。Python の依存は SERVER だけが `uv` で入れる。
- `D:\AI\tools\vectorize\repo`（本番の画面が配っている作業フォルダ）と `D:\AI\workspaces\llm-hub`（Oracle）は**読むだけ**。そこで試験もビルドもしない。
- 既存の試験 4 本（`tests/pipeline.test.ts`・`psd.test.ts`・`composite.test.ts`・`palette.test.ts`）は書き換えない。
- 試験の出力は環境変数 `TEST_OUT` で作業ツリーの外（スクラッチ）へ向けるか、`tests/out/`（gitignore 済み）に置く。
- コミットは小さく、日本語の件名で。末尾に `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`。
- 終わったら `npm run build`（`tsc --noEmit && vite build`）が通ることを確かめる（SERVER は vite.config.ts を触るので同じく）。

## 3. 型（TypeScript・`src/restore/types.ts` に置く。RESTORE が作る）

```ts
import type { RGBAImage } from '../core/types.ts';

export type RestoreMode = 'illustration' | 'anime' | 'general' | 'pixel';
export type RestoreScale = 2 | 3 | 4;            // pixel は 2〜8 の整数（PixelScale）
export type Denoise = 'conservative' | 'none' | 'denoise1' | 'denoise2' | 'denoise3';
export type Device = 'auto' | 'gpu' | 'cpu' | 'browser';   // browser = ブラウザ内の簡易 AI（ESRGAN-slim）

/** AI を走らせ直す必要がある設定。 */
export interface RestoreParams {
  mode: RestoreMode;
  scale: number;          // illustration/anime/general: 2|3|4, pixel: 2..8
  denoise: Denoise;
  device: Device;
  model: string | null;   // null = モードの既定
}
/** AI を走らせ直さずに掛け直せる仕上げ。 */
export interface FinishParams {
  strength: number;       // 0..1 既定 0.7  AI と Mitchell 拡大の混合
  colorLock: boolean;     // 既定 true     低い周波数（色と形）を元画像側に固定
  sharpen: number;        // 0..1 既定 0
}

export interface FidelityReport {
  verdict: 'ok' | 'warn';
  deltaEMean: number;     // OKLab の色差 ×100（1 ≒ 見分けがつく最小）
  deltaEP99: number;
  edgeMissing: number;    // 0..1 元にあった輪郭が、結果で消えた・弱まった（1px 以内の最大勾配が元の 0.7 倍未満）割合
  edgeNew: number;        // 0..1 結果にだけある輪郭の割合（描き足し）
  alphaDiff: number;      // 0..1 アルファの平均差
  reasons: string[];      // warn の理由（日本語・画面にそのまま出す短い文）
}

export interface RestoreResult {
  image: RGBAImage;                 // 仕上げ後（元の scale 倍）
  params: RestoreParams;
  finish: FinishParams;
  report: FidelityReport;
  heatmap: RGBAImage;               // 元画像と同じ大きさ。差の無い所は透明
  info: { engine: string; model: string; device: 'gpu' | 'cpu' | 'browser' | 'none'; tile: number; seconds: number };
}
```

### 3.1 画面との境目（`src/restore/restore-ui.ts`・RESTORE が作る／統合が呼ぶ）

```ts
export interface RestoreHost {
  root: HTMLElement;                 // 右の設定欄の「復元」パネル（空の要素）
  statusChip: HTMLElement | null;    // 下の状態欄の AI チップ（空の <button>）
  /** 元画像（読み込んだまま。復元前）。無ければ null。 */
  getOriginal(): { image: RGBAImage; name: string } | null;
  /** ビューアの「後」側に出す。null で消す。heatmapUrl は差分表示用（元画像と同じ大きさ）。 */
  showPreview(p: { url: string; width: number; height: number; scale: number; heatmapUrl: string | null } | null): void;
  /** 「この結果を使う」= 作業画像にする。null = 元画像に戻す。 */
  apply(result: RestoreResult | null): void;
  progress(text: string | null, fraction?: number): void;   // null で隠す
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
export interface RestoreUI {
  /** 元画像が変わった（別の画像・PSD のレイヤー操作）。結果を捨てて作り直す。 */
  originalChanged(): void;
  /** 復元ワークスペースが表示された／隠れた。隠れている間は health の問い合わせを止める。 */
  setActive(active: boolean): void;
  /** いま適用中の結果（無ければ null）。 */
  applied(): RestoreResult | null;
  /** 履歴欄から呼ぶ。true = 結果を適用（「この結果を使う」と同じ）、false = 元画像に戻す。変化が無ければ false を返す。 */
  setApplied(on: boolean): boolean;
  dispose(): void;
}
export function createRestoreUI(host: RestoreHost): RestoreUI;
```

- CSS は `src/restore/restore.css` に書き、`restore-ui.ts` から `import './restore.css'` する。クラス名は必ず `rs-` で始める。
- 色・角丸は `style.css` の変数を使う（下の 5.2）。新しい変数は**予備の値つき**で書く（例: `var(--ok, #12805c)`）。
- DOM を触らない部分（`alpha.ts`・`blend.ts`・`fidelity.ts`・`pixelart.ts`・`client.ts` の JSON 部分）は Node で試験できる形にする。重い計算は `restore-worker.ts`（module worker）で回す。

## 4. AI サーバの API（v1・SERVER が作る／RESTORE が呼ぶ）

`http://127.0.0.1:5181`。JSON は UTF-8。

### 4.1 セキュリティ
- `127.0.0.1` にだけ bind する。
- `Origin` ヘッダがあるときは許可表（`http://127.0.0.1:5180`・`http://localhost:5180`・`http://127.0.0.1:5173`・`http://localhost:5173`・設定で追加可）に無ければ 403。`Origin` が無い要求（curl・CLI）は通す。
- CORS: 許可した Origin にだけ `Access-Control-Allow-Origin` を返す。メソッド `GET, POST, DELETE, OPTIONS`。
- クライアントからパスを受け取らない（画像はバイト列だけ）。実行ファイル・モデルのパスは設定ファイルからだけ決まる。引数はすべて白リストの値から組み立てる。

### 4.2 口

`GET /api/health` → 200
```json
{
  "ok": true, "name": "assetmaker-ai", "version": "0.1.0", "api": 1,
  "engines": {
    "realcugan":  { "available": true, "cpu": true,  "gpu": true, "reason": null },
    "realesrgan": { "available": true, "cpu": false, "gpu": true, "reason": null }
  },
  "modes": {
    "illustration": { "available": true, "engine": "realcugan", "model": "models-se", "scales": [2,3,4],
                      "denoise": { "2": ["conservative","none","denoise1","denoise2","denoise3"], "3": ["conservative","none","denoise3"], "4": ["conservative","none","denoise3"] },
                      "devices": ["gpu","cpu"], "models": ["models-se"],
                      "native_scale": { "2": 2, "3": 3, "4": 4 },
                      "native_scale_by_model": { "models-se": { "2": 2, "3": 3, "4": 4 } } },
    "anime":   { "available": true, "engine": "realesrgan", "model": "realesrgan-x4plus-anime", "scales": [2,3,4],
                 "denoise": { "2": ["none"], "3": ["none"], "4": ["none"] },
                 "devices": ["gpu"], "models": ["realesrgan-x4plus-anime","realesr-animevideov3"],
                 "native_scale": { "2": 4, "3": 4, "4": 4 },
                 "native_scale_by_model": { "realesrgan-x4plus-anime": { "2": 4, "3": 4, "4": 4 }, "realesr-animevideov3": { "2": 2, "3": 3, "4": 4 } } },
    "general": { "available": true, "engine": "realesrgan", "model": "realesrgan-x4plus", "scales": [2,3,4],
                 "denoise": { "2": ["none"], "3": ["none"], "4": ["none"] },
                 "devices": ["gpu"], "models": ["realesrgan-x4plus"],
                 "native_scale": { "2": 4, "3": 4, "4": 4 },
                 "native_scale_by_model": { "realesrgan-x4plus": { "2": 4, "3": 4, "4": 4 } } }
  },
  "gpu": { "present": true, "name": "NVIDIA GeForce RTX 4070", "total_mb": 12282, "free_mb": 800,
           "lane": { "reachable": true, "busy": false, "holder": null } },
  "limits": { "max_input_px": 16000000, "max_output_px": 36000000, "max_upload_mb": 64, "max_engine_px": 64000000 },
  "queue": { "running": 0, "queued": 0 }
}
```
- エンジンが無いときは `available:false` と `reason`（日本語の短い文・例「Real-CUGAN の実行ファイルが見つかりません」）。そのモードも `available:false`。
- `modes[*].native_scale` = 倍率ごとの内部倍率（エンジンが実際に出す倍率。x4plus 系は 2・3 倍でも 4 を返し、出力を縮める）。`native_scale_by_model` はモデルごとの同じ表。
  `limits.max_engine_px` = エンジンが内部で作る画素数の上限。画面は `幅 × 高さ × 内部倍率² > max_engine_px` になる倍率を選べなくする（古いサーバでこれらが無いときは制限しない）。
- `gpu.lane` は Oracle の GPU の見張り（読むだけ）。Oracle に届かないときは `reachable:false, busy:false`。

`POST /api/restore`（multipart/form-data）
- `image`: PNG / JPEG / WebP のバイト列（RGB として使う。アルファは画面側が別に扱うので無視してよい）
- `params`: JSON 文字列 `{"mode":"illustration","scale":2,"denoise":"conservative","device":"auto","tile":0,"model":null}`
  - `mode`: `illustration` | `anime` | `general`（`pixel` と `browser` は画面側だけで処理するので来ない）
  - `device`: `auto` | `gpu` | `cpu`。`tile`: 0 = 自動、または 32 以上。
- `Content-Length` が無い POST は 411 `bad_params`。
- → 202 `{"job_id":"<hex>","state":"queued"}`
- 失敗は 4xx/5xx `{"error":{"code":"...","message":"日本語の短い文"}}`。code:
  `bad_params`(400)・`unsupported`(400・例: cpu で realesrgan)・`too_large`(413)・`engine_missing`(503)・`gpu_busy`(409・GPU しか使えないモードで GPU が使えない)・`forbidden_origin`(403)・`queue_full`(429)

`GET /api/jobs/{id}`（`?wait=秒` を付けると、状態か進捗が変わるまで最大その秒数だけ待つ。上限 10）→ 200
```json
{ "job_id":"…", "state":"queued|running|done|error|canceled", "progress":0.42,
  "stage":"queued|loading|processing|saving", "engine":"realcugan", "model":"models-se/up2x-conservative",
  "device":"gpu", "device_reason":"空き VRAM 800MB・タイル 64", "tile":64, "seconds":1.9,
  "input":{"w":650,"h":650}, "output":{"w":1300,"h":1300}, "error":null }
```
- `error`: 失敗（`state:"error"`）のときは `{"code":"engine_failed|timeout|internal","message":"日本語の短い文"}`、それ以外は `null`。
- `progress` は実行ファイルの標準エラー出力（`12.50%` の行）から取る。
- 知らない id は 404 `{"error":{"code":"not_found",...}}`。

`GET /api/jobs/{id}/result` → 200 `image/png`（done のときだけ。それ以外は 409 `{"error":{"code":"not_ready",...}}`。画面は done の直後の 409 を 2 回までやり直す）。結果は 10 分か、次の 8 件までで捨てる。

`DELETE /api/jobs/{id}` → 200 `{"ok":true}`。走っていれば子プロセスごと止める。結果も捨てる。

### 4.3 GPU の決め方（`device:"auto"`）

1. `nvidia-smi` で空き VRAM を取る（2 秒覚える）。取れなければ GPU なしとみなす。
2. Oracle の見張りを読む（`llm-hub` のコードで読むだけの口を探す。0.5 秒で切る・3 秒覚える）。`busy` なら GPU を使わない。
3. タイルと必要量（余裕込み）:

| エンジン・モデル | タイル候補（大→小）と必要な空き |
|---|---|
| realcugan | 200: 600MB / 100: 450MB / 64: 350MB |
| realesrgan x4plus-anime・animevideov3 | 200: 700MB / 100: 550MB / 64: 500MB |
| realesrgan x4plus | 100: 900MB / 64: 700MB |

   空きに収まる一番大きいタイルで GPU。どれも収まらなければ: realcugan は CPU、realesrgan は `gpu_busy`。
4. `device:"gpu"` は 2 を守ったうえで一番小さいタイルでも試す（空きの条件を無視）。`device:"cpu"` は realcugan だけ。
5. ジョブは同時に 1 本。待ちは 8 本まで。1 本のタイムアウトは 600 秒。

### 4.4 起動

- `ai-server/` は uv のプロジェクト。`ai-server/.venv` を使う（gitignore）。
- `python -m assetmaker_ai serve [--port 5181]`・`doctor`（health を表示・不足があれば exit 1）・`setup [--download]`（エンジンの有無を調べる。`--download` を付けたときだけ Real-CUGAN の zip を sha256 つきで取得）。
- 設定は `ai-server/config.default.toml`（追跡する）→ `ai-server/config.local.toml`（gitignore）→ 環境変数 `ASSETMAKER_AI_*` の順で上書き。
- `vite.config.ts` に小さなプラグインを足し、`vite dev` / `vite preview` の起動時に AI サーバを子プロセスで起こす。
  - `ai-server/.venv/Scripts/python.exe` が無い、5181 が既に使われている、環境変数 `ASSETMAKER_AI=off` のいずれかなら起こさない（警告を 1 行出すだけ）。
  - vite が終わるとき子プロセスも止める。ログは `ai-server/.run/server.log`（gitignore）。
  - `vite build` では何もしない。

## 5. 画面の枠（SHELL が作る／RESTORE・統合が当てにする）

### 5.1 ワークスペース

```ts
// src/shell/workspaces.ts
export type WorkspaceId = 'import' | 'restore' | 'vector' | 'color' | 'layers' | 'export';
export interface Shell {
  readonly current: WorkspaceId;
  set(id: WorkspaceId): void;
  onChange(cb: (id: WorkspaceId, prev: WorkspaceId) => void): () => void;
  /** タブの右肩の小さな印（例: 復元を適用中 = '●'）。null で消す。 */
  setBadge(id: WorkspaceId, text: string | null): void;
  /** 左欄「ファイル」の札を更新する。null で空にする。url は縮小画像に使う（持ち主は呼ぶ側）。 */
  setFile(f: { name: string; meta: string; url: string } | null): void;
}
export function createShell(): Shell;
```

- `<main id="app" data-state="empty|loaded" data-ws="vector">`。右の設定欄の中身は `<section class="ws-panel" data-ws-panel="restore">` のように分け、CSS で今のものだけ見せる。
- 既存の要素の **id は一切変えない**（main.ts・palette-ui・layers-ui が id で掴んでいる）。動かすのは置き場所だけ。
- 選んだワークスペースは `localStorage['assetmaker.ws']` に覚える。既存の `vectorize.*` のキーは変えない。

### 5.2 CSS の変数（既存 + 追加）

既存: `--bg --surface --surface-2 --surface-3 --border --border-strong --text --text-2 --muted --accent --accent-hover --accent-soft --accent-text --on-accent --danger --stage --stage-dot --shadow-sm --shadow-md --shadow-lg --ring --radius-sm --radius --radius-lg --inspector-w --topbar-h --status-h`

追加（SHELL が `:root` とダークの両方に定義する）:

| 変数 | ライト | ダーク | 用途 |
|---|---|---|---|
| `--ok` | `#12805c` | `#3ecf8e` | 良好 |
| `--ok-soft` | `#e6f6ef` | `#12301f` | 良好の地 |
| `--warn` | `#b54708` | `#f5a524` | 注意 |
| `--warn-soft` | `#fff4e5` | `#3a2a0c` | 注意の地 |
| `--danger-soft` | `#fdecea` | `#3b1512` | 失敗の地 |
| `--left-w` | `264px` | 同じ | 左欄の幅 |
| `--font-mono` | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | 同じ | 数値 |

### 5.3 SHELL が用意する置き場（id）

| id | 場所 | 使う側 |
|---|---|---|
| `ws-tabs` | 上のバーのタブ（`role="tablist"`） | SHELL |
| `restore-panel` | 右の設定欄・復元パネルの中の空の `<div>` | RESTORE の `host.root` |
| `ai-status` | 下の状態欄の右端の空の `<button class="status-chip" hidden>` | RESTORE の `host.statusChip` |
| `history` | 左欄「履歴」の空の `<ol>` | 統合 |
| `file-card` | 左欄「ファイル」 | SHELL（中身は既存の `file-name`・`file-meta` を移す） |
| `tag-left` / `tag-right` | ビューアの左右の札（既存の `.tag-left` / `.tag-right` に id を足す） | 統合 |
| `btn-export-go` | 上のバー右の「書き出し」ボタン | SHELL |

### 5.4 SHELL が `src/main.ts` に入れてよい変更

- `import { createShell } from './shell/workspaces.ts'` と `const shell = createShell();`
- 画像を読み込んだ直後、今のワークスペースが `import` なら `vector` に移す 1 行（`setSource` の中）。
- `shell.setFile(...)` の呼び出し（`setSource` と `applyLayerComposite` の中・各 1 行）。
- PSD を開いたときに左欄を開く処理は main.ts に書かない（`#layers` の `hidden` の変化を SHELL 側で見張る）。
- `Alt+1`〜`Alt+6` でワークスペースを切り替えるショートカット（既存のキーハンドラの中）。
- それ以外（処理の流れ・設定・書き出し）は変えない。目安は合計 30 行以内。

## 6. 統合（3 系統が終わってから・主が段取りする）

- `src/main.ts`: 元画像と作業画像の持ち方・`createRestoreUI` の配線・ワークスペースごとのビューア（復元では「元画像 ↔ 復元後」）・ベクター化の遅延実行（復元を見ている間は走らせない）・履歴欄。
- `src/viewer.ts`: 「後」側にラスター画像を出すときの拡大表示（ピクセル表示の切り替え）と差分の重ね。
- `package.json`: `test:all`（既存 4 本 + restore）。
- 画面での確認・`ai-server` の実機確認・本番の作業フォルダへの反映。
