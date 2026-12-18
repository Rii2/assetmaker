# アセットメーカー Phase 0 — 既存環境の調査と実装計画

2026-12-18 作成。調査中にコードは変更していない（repo の `git status` は空のまま）。
- 計画書の原文: [assetmaker-plan.md](assetmaker-plan.md)
- 計測で作ったファイル: `C:\Users\kuuso\AppData\Local\Temp\claude\s\225734760665\scratchpad\phase0\`（一時領域）

---

## 1. 結論

- **今あるもの**は 3 つ。
  - 画像処理とベクター化のエンジン: 純 TypeScript で、ブラウザでも Node でも動く。
  - PSD の読み込み・合成・レイヤー操作・保存・高解像度化。
  - 色の編集。

  計画の Phase 1〜5 は、どれも「部分的にある」。Phase 6（パーツ分離）と Phase 7（バッチ）は無い。
- **AI は今、ほぼ無い。** あるのは画面の「方式: AI」の ESRGAN-slim だけ（TensorFlow.js・WebGL・軽量版）。ONNX や PyTorch は無い。
- **使える AI はこの機械に既にある。**
  - Real-ESRGAN の実行ファイル（ncnn-vulkan・アニメ用モデル入り）。Oracle の upscale 段が使っている。
  - rembg と isnet-anime による背景除去（CPU）。Oracle の matte 段が使っている。
  - 線画の前処理（comfyui_controlnet_aux）。ただし重みは未取得。
- **一番の制約は GPU。** RTX 4070 の 12GB のうち、常に約 11GB を Ollama と声のエンジンが使っている。
  - GPU で推論するなら、Oracle の決まりに従う。当番を取る（`llmhub gpu open`）→ 走らせる → 返す（`close`）。
  - 当番が取れないときは CPU で動く道を必ず残す（計画書のルール 8）。
- **ブラウザだけでは足りない。** 本格的な AI 処理は、小さなローカル AI サーバ（Python）を足して、画面から HTTP で呼ぶ。今の画面とエンジンは壊さずに残す（ルール 1・3・4）。

---

## 2. 調査結果（計画書 §2 の 10 項目）

### 2.1 ディレクトリ構成（`D:\AI\tools\vectorize`）

| 場所 | 中身 |
|---|---|
| `repo\` | 上流 WakifRajin/vectorize（MIT）の fork。枝 `feat/psd-layers`（7ee811f・9d6ac4e）。push していない |
| `repo\src\core\` | エンジン（DOM に依存しない）。<br>pipeline 240 / quantize 543 / regions 252 / trace 305 / fit 529 / resample 161 / lineart 118 / palette-edits 217 / color 44 / types 92 行 |
| `repo\src\export\` | 書き出し。<br>vector.ts 261（SVG/PDF/EPS/DXF）/ psd.ts 277（レイヤー付き PSD・PSD 高解像度化）/ psd-composite.ts 230 / render.ts 77 / raster.ts 37 |
| `repo\src\` | 画面。<br>main.ts **1016** / palette-ui 917 / layers-ui 436 / viewer 265 / worker 136 / psd-doc-worker 216 / decode 122 / ai-upscale 69 / style.css 687。index.html 383 |
| `repo\tests\` | pipeline / psd / composite / palette の 4 本 |
| `repo\public\models\esrgan-slim\` | ESRGAN-slim の x2・x4 の重み |
| `cli\` | vectorize.ts 239（Node 22 strip-types・sharp でデコード）/ smoke.ts 110。`vectorize.cmd` |
| `docs\` | この文書と計画書 |

### 2.2 言語・フレームワーク

- TypeScript 5.9.3（strict）、Vite 7.3.8。worker は ES module（`new Worker(new URL(...))`）。
- フレームワークは使っていない（素の DOM）。
- 試験は自前の方式。`node --experimental-strip-types` で .ts を直接走らせ、PASS/FAIL を出す。
  - 試験ランナーは無い。
  - `npm test` は pipeline の 1 本しか走らせない。

### 2.3 画像処理エンジン

- **デコード**
  - ブラウザ: `createImageBitmap` を使う。失敗したら ImageMagick-WASM で読む（HEIC/TIFF/TGA/RAW など）。24M px を超えると縮小する。
  - CLI: sharp。
- **減色**: OKLab の k-means。平坦な画素と細線の芯だけで学習し、決定的に初期化する。アンチエイリアスの縁は「隣の面色の混ざり」として分解して割り当てる。
  - Median Cut / Octree / Wu は無い。
  - 色数は 2〜64、または自動（0）。
- **掃除**: スペックル（小さな領域を、最長の辺を共有する隣へ併合）と、スライバー（ハロ）の吸収。
- **ノイズ除去**: bilateral（半径 2）。
- **拡大**: Mitchell が標準。AI は ESRGAN-slim。
- **背景除去**: 縁に接する最多色の領域を描かないだけ。
- **線画の分離**: 暗い画素に opening をかけて太いベタを除き、細く暗い領域を `role:'line'` の別図形にする。暗さと太さは自動。
- **⚠ 処理の上限**: `MAX_WORKING_PIXELS = 6,000,000`（`src/core/pipeline.ts:10`）。これを超える画像は縮小してからトレースする。3584×4608 は約 0.6 倍で処理される。

### 2.4 ベクター化エンジン

- トレースは、画素の辺のグラフで領域の境界を接合点ごとの鎖に分け、各鎖を 1 回だけフィットする。両側の領域が同じ曲線を共有するので、図形の間に隙間も重なりも出ない。
- 曲線は、ガウス平滑のあと Schneider 法の最小二乗キュービックで当てはめる。角は角度と直線の交点で検出する。
- 重ね方は `stacked`（面積順に重ねる）と `cutouts`（穴あきで敷き詰める）の 2 種類。
- **パス最適化の専用段は無い**（フィットの許容誤差と直線判定に内蔵されている程度）。
- 書き出し先: SVG・輪郭 SVG・PDF・EPS・DXF（vector.ts）、PSD（psd.ts）、PNG・JPG・WebP（raster.ts）。

### 2.5 AI の実行環境

| 場所 | 中身 | 状態 |
|---|---|---|
| アセットメーカー内 | tfjs 4.11 + upscaler + esrgan-slim（WebGL・出力 8M px まで・RGB だけ） | 画面だけ。CLI とは繋がっていない |
| `D:\AI\tools\realesrgan\realesrgan-ncnn-vulkan.exe` | x4plus / x4plus-anime / animevideov3（x2・x3・x4） | Oracle の upscale 段が使用。896×1152→x4 で 10.7 秒 |
| `D:\AI\models\rembg\models\isnet-anime\isnet-anime.onnx`（168MB） | rembg 2.0.81 + onnxruntime 1.29（CPU）。llm-hub の venv に入っている | Oracle の matte 段が使用。約 2 秒/枚。GPU は使わない |
| comfy3d の venv | torch 2.7.1+cu128・onnxruntime-gpu・opencv・spandrel 0.4.2 | ComfyUI 本体の venv なので、依存は足さない |
| comfy3d の controlnet_aux | lineart / lineart_anime / manga_line | 重みは未取得 |
| どこにも無い | Real-CUGAN・SwinIR・DAT・SPAN・BiRefNet の重み・SAM 2・JPEG 専用の除去（FBCNN/SCUNet） | 導入が要る |

- GPU は RTX 4070 12GB で、使用中は約 11GB（Ollama の常駐と AivisSpeech）。CUDA toolkit は無い（torch に同梱の runtime だけ）。
- D: の空きは 494GB。

### 2.6〜2.7 PSD（今どこまで対応しているか）

- **読み込み**: ag-psd 34.2.6。version 1 だけで、PSB はレイヤー編集できない。
  - 保持するもの: レイヤーの木・名前・グループ・非表示・不透明度・塗りの不透明度・描画モード・クリッピング・マスク・位置（left/top）・順序。
- **合成**: 自前。通常・通過・乗算・スクリーン・オーバーレイ・比較(暗)・比較(明)・覆い焼き(リニア)・焼き込みカラー・覆い焼きカラーに対応する。
  - それ以外の描画モードは通常で近似して警告を出す。
  - 調整レイヤー・テキスト・シェイプ・効果は合成に入らない（警告を出す）。
- **操作**（文書 worker）: 表示/非表示・不透明度・消去・保存（合成画像も作り直す）・高解像度化。履歴は色の編集と同じ Ctrl+Z で戻せる。元の PSD は書き換えない。
- **レイヤー付き書き出し**: 線画／色ごと／下塗り／背景。
- **高解像度化**: レイヤーごとに判定する。色が平らならベクター化して描き直し、グラデーションなら Mitchell で拡大する。位置・マスクは倍率に合わせ、名前・描画モード・グループは引き継ぐ。
- **往復で失うもの**: テキスト・調整レイヤー・効果・シェイプ・スマートオブジェクトの編集情報（警告は出る）。
- **計画の Phase 2 に対して足りないもの**:
  - レイヤーごとの加工（AI 拡大・背景除去・減色・SVG 化・輪郭補正・ノイズ除去）
  - レイヤーの複数選択
  - レイヤー名の変更と並べ替え
  - 加工した画素を元の構造へ差し戻す汎用の口（今は高解像度化の専用処理だけ）

### 2.8 画面（UI）

- **ビューア**: 比較スライダ・元画像/ベクター/輪郭の表示（1〜4 キー）・ズーム/パン・市松/白/黒の背景・2 倍以上でピクセル表示。
- **右の設定欄**: レイヤー欄（PSD のときだけ）・プリセット 5 種・拡大/色/ディテール/出力の 4 つの開閉欄・書き出し（9 形式）。
- **色欄**: 円と一覧。選択・消去・結合・解除・色変更・近い色をまとめる・Ctrl+Z。
- **無いもの**: ワークスペースの切り替え・左のファイル一覧（1 ファイルずつ）・処理の履歴・名前付きプリセットの保存・設定変更の Undo。
- **main.ts の問題**: 1,016 行に、設定・デコード・worker 管理・書き出し・PSD・ショートカットが詰まっている。6 ワークスペースを載せるには分割が要る（計画書 §7 の「承認事項」）。palette-ui と layers-ui は境目が切れているので、そのまま再利用できる。

### 2.9 依存ライブラリ

| パッケージ | 版 | ライセンス |
|---|---|---|
| @imagemagick/magick-wasm | 0.0.44 | Apache-2.0 |
| @tensorflow/tfjs | 4.11.0 | Apache-2.0 |
| upscaler / @upscalerjs/esrgan-slim | 1.0.0 | MIT（重みのライセンスは要確認） |
| ag-psd | 34.2.6 | MIT |
| d3-hierarchy | 3.1.3 | ISC |
| 開発用: typescript 5.9.3 / vite 7.3.8 / sharp 0.35.6 | | Apache-2.0 / MIT / Apache-2.0 |

`npm audit --omit=dev` は 0 件。

### 2.10 処理速度・メモリ（CLI・CPU・Node 22）

| 入力 | 設定 | 結果 | 時間 | ピークメモリ |
|---|---|---|---|---|
| Lea 650×650 | SVG auto | 981 図形・15 色 | 3.7 秒 | 227MB |
| Lea 650×650 | PSD illustration | 25 レイヤー | 6.0 秒 | 253MB |
| Lea-layers.psd 1300 | PSD 高解像度化 ×2 | 26 レイヤー（すべてベクター） | 31 秒 | 473MB |
| 896×1152 | SVG illustration | 852 図形 | 3.1 秒 | 214MB |
| 3584×4608（16.5M px） | SVG illustration | 15,099 図形（内部では 0.6 倍に縮小） | 5.7 秒 | 576MB |
| 3584×4608 | PSD illustration | 25 レイヤー・47MB | 22.6 秒 | **2.16GB** |

既存の試験はすべて通った（pipeline 31・psd 36・composite 59・palette 40・CLI smoke 46）。

---

## 3. 既存の機能と計画の重なり

| 計画 | 判定 | 再利用できるもの |
|---|---|---|
| P1 AI 復元 | 一部ある | ESRGAN-slim（画面のみ）。**Oracle の Real-ESRGAN 実行ファイル**。比較ビューア |
| P2 PSD レイヤー加工 | 一部ある | 読み込み・保持・合成・保存・高解像度化・文書 worker・履歴 |
| P3 色管理 | 一部ある | OKLab k-means・色の編集一式・円/一覧の UI |
| P4 ベクター最適化 | 一部ある | フィットの許容誤差・角・スペックル |
| P5 背景除去 | 一部ある | 縁の色を除く処理。**Oracle の matte 段（rembg / isnet-anime）** |
| P5 線画 | 一部ある | 線画の分離・PSD の線画レイヤー |
| P6 パーツ分離 | 無い | — |
| P7 バッチ | 無い | CLI（1 ファイル）・Oracle の段 vectorize |
| UI: 比較・ズーム・透明グリッド・輪郭表示 | ある | viewer.ts |
| UI: ピクセル表示・Undo・プリセット・処理状況 | 一部ある | |
| UI: ワークスペース・ファイル一覧・処理履歴 | 無い | |

---

## 4. 設計の方針（Phase 1 の前に決めること）

### 4.1 AI は「ローカル AI サーバ」に分ける（ルール 4）

```
ブラウザの画面 (5180, vite preview)
   ├─ 今のエンジン (worker) … ベクター化・減色・PSD    ← 変えない
   └─ HTTP → AI サーバ (127.0.0.1:5181, Python)      ← 新しく足す
                ├─ 復元・拡大   realesrgan-ncnn-vulkan.exe（既存）/ Real-CUGAN（新規）
                ├─ 背景除去     rembg + isnet-anime（既存・CPU）
                └─ GPU の当番   Oracle の /api/gpu/handover を見て、取れなければ CPU か待つ
```

- **置き場所**: `D:\AI\tools\vectorize\ai-server\`。専用の venv を uv で作る。ComfyUI と Oracle の venv は汚さない。
- **起動**: Oracle の連携サービス「アセットメーカー」の起動コマンドを、画面と AI サーバの両方を起こすスクリプトに差し替える。
- **サーバが落ちているとき**: 画面は今のまま動く。AI の項目だけ「使えません」と出す。拡大は ESRGAN-slim（ブラウザ）か Mitchell に落とす（ルール 8）。
- **退けた案**:
  - Oracle の HTTP パイプラインを呼ぶ: 1 回ごとに確認画面が要り、同期の 1 枚処理に向かない。
  - ComfyUI を呼ぶ: 起動に数分かかり、必要なノードも無い。
  - ブラウザ内の ONNX: VRAM の空きが無く、Oracle の GPU 規則の外で取り合う。

### 4.2 「デザインを変えない」を数字で守る（計画書 §4 の最重要の制約）

AI の出力を、そのまま採用しない。

1. **強さ**: AI の出力と、Mitchell で拡大した版を混ぜる。0〜100%、既定は 70%。
2. **控えめなモデルを既定にする**: Real-CUGAN の conservative 系と、アニメ用の Real-ESRGAN。
3. **ずれの検査**: 拡大結果を元のサイズへ縮め、元画像と比べる。
   - 比べるのは、色差（OKLab ΔE の平均と 99 パーセンタイル）、輪郭のずれ（エッジ画像の差）、アルファの差。
   - 閾値を超えたら警告し、差の大きい場所をヒートマップで見せる。
   - 顔や目のずれも、この「縮めて比べる」でほぼ捕まる。
4. **ピクセルアート用の方式**は AI を使わない。整数倍の最近傍で拡大する（AI はドットを溶かすため）。

### 4.3 大きな画像

- AI の拡大は、タイル分割で回す（ncnn は `-t` でタイル指定できる）。
- ベクター化の上限 6M px と、PSD 書き出しの 2GB 使用は Phase 2 で手を入れる（レイヤーを 1 枚ずつ書き出す）。

---

## 5. 実装計画（Phase ごと・変更するファイル）

各 Phase は、作業用の枝を `feat/psd-layers` から切って進める（例: `assetmaker/p1-restore`）。それぞれ試験・画面での確認・既存試験の全通過を済ませてから次へ進む。

### Phase 1: AI 復元（最初にやる）

- **モデル**
  - 既存の Real-ESRGAN（x4plus-anime / animevideov3 / x4plus）を使う。
  - **Real-CUGAN の ncnn 版（MIT）を新たに入れる**。2x/3x/4x と、denoise の段階（conservative / no-denoise / 1x / 2x / 3x）がそろっていて、JPEG ノイズの除去を兼ねる。
  - SwinIR・DAT・SPAN は PyTorch が要り、VRAM も食う。Phase 1 では入れず、比較用の候補として記録に残すだけにする。
- **モード**
  - Illustration: Real-CUGAN conservative
  - Anime: Real-ESRGAN x4plus-anime / animevideov3
  - General: Real-ESRGAN x4plus
  - Pixel Art: 最近傍の整数倍（AI なし）
- **新しく作るファイル**
  - `ai-server\server.py`（HTTP 5181・ジョブと進捗）
  - `ai-server\engines\ncnn.py`（Real-ESRGAN / Real-CUGAN の実行ファイルを呼ぶ・タイル・タイムアウト）
  - `ai-server\gpu.py`（Oracle の当番を見る・CPU に落とす）
  - `ai-server\fidelity.py`（4.2 のずれ検査）
  - `ai-server\tests\`
  - `ai-server\pyproject.toml`
  - `repo\src\restore\client.ts`（AI サーバを呼ぶ）
  - `repo\src\restore\restore-ui.ts`（RESTORE の設定欄・強さ・シャープ）
  - `repo\src\restore\blend.ts`（強さの混合・アンシャープ）
  - `repo\tests\restore.test.ts`
  - `start-assetmaker.ps1`（画面と AI サーバを起こす）
- **少し手を入れるファイル**
  - `repo\index.html`（RESTORE の欄）
  - `repo\src\main.ts`（配線は数十行まで）
  - `repo\src\viewer.ts`（比較の左右に「復元前/復元後」を選べるように）
  - `repo\package.json`（`test:all`）
  - Oracle の `config.toml`（アセットメーカーの起動コマンド）
- **合格の条件**
  - Lea と 896×1152 の 2 枚を 4 つのモードで処理し、ずれ検査が閾値の内側に収まる。
  - Before/After が画面で見られる。
  - GPU の当番が取れないときに CPU か「待つ」になる。
  - 既存の試験がすべて通る。

### Phase 2: PSD のレイヤー別加工

- 新しく作る: `src/layers/layer-ops.ts`（レイヤーの画素を取り出す → 加工 → 同じ位置・名前・グループへ差し戻す汎用の口）
- 手を入れる:
  - `psd-doc-worker.ts`（`apply` の操作を足す）
  - `layers-ui.ts`（複数選択・名前の変更・並べ替え・加工メニュー）
- 大きな PSD はレイヤーを 1 枚ずつ処理し、メモリを抑える。

### Phase 3: 色管理

- `quantize.ts` は残す。そのうえで `src/core/quantize-alt.ts` に Median Cut / Wu / Octree を足し、比べて選べるようにする。色数の上限は 256 に上げる。
- 色の保護（輪郭・肌・影・ハイライト・透明・グラデーション）は、量子化の前の「重み」と「固定色」として足す。
- パレットの保存と読み込みは `src/palette/palette-io.ts`（JSON / .ase / .gpl）。別画像への適用は palette-edits の突き合わせを使う。

### Phase 4: ベクターの最適化

- `src/core/optimize.ts` を新しく作る（節点の削減・重複・微小な図形・同色の結合・直線化）。
- 最適化の前後の比較（節点数・ファイルサイズ・ラスタの差）と、劣化したときの警告を出す。

### Phase 5: 背景除去と線画

- 背景除去: AI サーバに rembg（isnet-anime 既存・BiRefNet は導入候補）を足す。色指定の除去・フリンジ除去・ブラシの修正は画面側で行う。
- 線画: 今の `lineart.ts` を伸ばす（外側と内側の区別・線色・途切れ補完）。AI の線画（controlnet_aux の lineart_anime）は比較候補にする。

### Phase 6: パーツ分離

- SAM 2（Apache-2.0）を AI サーバに入れる。点や囲みで選んだ範囲を、人が直す方式にする。自動の部位ラベルは別のモデルが要るので、後で決める。
- GPU 使用量が大きいので、当番の決まりに必ず乗せる。

### Phase 7: バッチ

- AI サーバのジョブ列と、CLI の複数ファイル対応を作る。プリセットは JSON で保存する。
- 大きな画像は 1 枚ずつ逐次処理する（PSD で 2GB を使った実測があるため）。

### Phase 8: 画面の統合

- 6 ワークスペースの切り替え・左のファイル一覧・下の処理状況・処理の履歴を作る。main.ts の分割はここでまとめてやる（下の「決めてほしいこと」の 2）。

---

## 6. 決めてほしいこと

1. **AI サーバを足す設計（4.1）でよいか。** 新しい常駐プロセスが 1 つ増える（ポート 5181）。
2. **main.ts の分割の時期。**
   - 推奨は、Phase 1 では足す配線を数十行に抑え、分割は Phase 8 でまとめてやること。
   - Phase 1 の前に分割すると、早く安全になる代わりに 1 段遅れる。
3. **Real-CUGAN の取得。**
   - nihui/realcugan-ncnn-vulkan の GitHub リリース（MIT）から、実行ファイルとモデルを `D:\AI\tools\realcugan\` に入れる。
   - サイズは取得前に確かめて知らせる。
4. **GPU の使い方。**
   - AI 拡大のたびに Oracle の当番を取る（Ollama と声を一時的に降ろす）か。
   - それとも、当番が開いているときだけ GPU を使い、それ以外は CPU で遅く回すか。
   - 推奨は後者を既定にし、画面に「GPU を借りる」ボタンを置く方式。

## 7. 未確認

- 各モデルの重みの正式なライセンス: ESRGAN-slim、Real-ESRGAN のアニメ版の重み、isnet-anime、BiRefNet、SAM 2。導入前に、リリースのページで確かめる。
- ncnn-vulkan の実行ファイルを CPU だけで動かしたときの速度（Vulkan 無しでは動かない可能性がある → CPU の代わりは ESRGAN-slim か Mitchell にする）。
- ブラウザの画面での速度（今回は CLI だけ実測した）。
