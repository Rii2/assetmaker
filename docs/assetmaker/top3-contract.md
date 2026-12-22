# 上位 3 機能の契約（AI の描き足し・色違いのスキン・手描きのコマの中割りと動画）— 2026-12-21

Rii2 の依頼（12-21「上の 3 つを作って」）で、提案書「アセメ アニメスタジオ機能 開発提案」の上位 3 つを作った。枝 `assetmaker/studio-top3`（main には入れていない）。

## 0. 守ったこと

- 既存の機能・試験を弱めない。新しい物は独立したファイル（`src/ai/job-client.ts`・`src/rig/ai-fill.ts`・`recolor.ts`・`ui-recolor*.ts`・`ui-keys*.ts`・`export/mp4.ts`・`webm.ts`・`video.ts`・`ai-server/assetmaker_ai/inpaint.py`・`interpolate.py`）。
- 絵を外へ送らない。AI は自分の PC の ai-server（127.0.0.1）だけ。モデルの取り込みは画面から（Hugging Face の決まった URL・sha256 で照らす）。
- 依存（npm・Python）は増やしていない。動画の入れ物（MP4・WebM）は自前で組む（`export/mp4.ts`・`webm.ts`）。
- モデルの重みはリポジトリに入れない。

## 1. AI の描き足し（② パーツと骨 → 「AI で描き足す」）

- 流れ: worker の `fill-plan`（今の「隠れた所を埋める」と同じ絵 + 埋めた所の印）→ 絵ごとに `POST /api/inpaint` → 印の所の RGB だけを差し替える（アルファは色を広げたときの値のまま。見えていた所・自分の画素には触れない）。1 手として積む（元に戻せる）。
- モデル: 登録簿の `lama-manga` = [mayocream/lama-manga-onnx](https://huggingface.co/mayocream/lama-manga-onnx)（ONNX は Apache-2.0。元の重みは [dreMaz/AnimeMangaInpainting](https://huggingface.co/dreMaz/AnimeMangaInpainting)・MIT・big-lama を漫画とアニメの絵 30 万枚で追加学習）。207,482,644 バイト・sha256 `4512adab…f02a4`・コミット `d306b6b6…` に固定。
- モデルが無いときは、確かめてから「AI のモデル」の一覧（08 パーツと同じダイアログ）を開く。CPU（onnxruntime）で動く。
- ai-server: `inpaint.py`。マスクの外接 + 余白を切り出し、長辺 2048 を超えるときだけ縮め、512 角のタイル（重なり 128）で回す。マスクの掛からないタイルは回さない。透明な所は白地に重ねて推論する。出力が 0..1 でも 0..255 でも読む。入力の名前は `image`・`mask`（違っても 3ch / 1ch で見分ける）。

## 2. 色違いのスキン（③ 動きと着せ替え → スキン → 「＋ 色違いを作る…」）

- 今の見た目の主な色（最大 8 色）を OKLab の k-means で出す（乱数なし・何度やっても同じ）。変える色にチェックを入れ、行き先の色を選ぶ。
- 塗り替え: 画素ごとに一番近い主な色を探し、行き先があれば OKLab で「行き先 − 元」だけずらす（陰影は残る）。主な色から遠い画素（距離 0.1 超）は弱め、0.2 で 0（線や小さな色は変えない）。
- 「この色で作る」= 1 個。「色相を回して作る」= チェックした色の色相を 360 / (N + 1) 度ずつ回した N 個（1〜6）。
- 作る物: 変わったスロットに「元の名前 スキン名」のバリエーションを足し、それを選んだスキンを足す。元の見た目（active）は変えない。スロットのバリエーションが 24 枚・スキンが 32 個の上限なら、その分は作らず知らせる。1 手として積む。
- 書き出しの「スキン: 全部」で、色違いをまとめて書き出せる（既存の機能）。
- **動きの印（口パク・まばたき）**（2026-12-22 直した）: そのスロットの、印（名前に「閉じ」「開き」など・`family.ts` の `variantTag`）を持つほかのバリエーションも、同じ色で写しを作る（名前は「元の名前 スキン名」・印は同じ。変わらない物は写さない）。写しの id は `Skin.alts`（スロット → id の列・任意の項目・保存の形は互換）に持たせる。スキンを着ている（そのスロットの pick の絵が出ている）間は、印で選ぶ時（`activeAttachment` の第 3 引数 `wornAlts`）もそのスキンの写しを先に選ぶ。着ていなければ今までどおり最初の印の絵。写しを含めて 24 枚に収まらないスロットは変えない（一部だけ塗ると口だけ元の色になるため）。絵を消すと alts からも外れる。alts の無い古い .amchar もそのまま読める。
  - 写すのは、閉じ・開きごとに**今の見た目で出る 1 枚**だけ（色違いを着たまま作れば、その色の写しから。写しの写しは増やさない）。出している絵に変える色が無くても、印の絵に有れば両方を写す（白目だけの目と、肌色の閉じた目など）。名前に色を付けると印が変わる時（「あ」→「あ 緑」）は「あ（開き） 緑」のように印の語を入れる。

## 3. 手描きのコマの中割りと動画

### 3.1 中割り（① 素体 → 「手描きのコマから動かす（中割り）」・キャラクター無しで使える）
- 同じ大きさの PNG を 2〜24 枚選ぶ（ファイル名の自然な順）。あいだに作る数（なし・1・2・3・5・7）を選んで「中割りを作る」→ 再生で確かめる → GIF・APNG・連番 PNG（ZIP）・MP4・WebM で書き出す。できるコマは 120 枚まで。
- ai-server: `POST /api/interpolate`（multipart: `frames` を 2〜24 個・`params` = `{"between": 1..7, "device": "auto|gpu|cpu"}`）→ job → 結果は全部のコマ（元のコマを含む）を格子に並べた RGBA の PNG（列 = 横幅が 8192 に収まる数）。`X-Assetmaker-Info` = `{frames, w, h, cols, alpha, device, ms, model}`。
- RIFE（[hzwer/Practical-RIFE](https://github.com/hzwer/Practical-RIFE)・MIT）の ncnn 版 [rife-ncnn-vulkan](https://github.com/nihui/rife-ncnn-vulkan)（MIT）を子プロセスで呼ぶ。隣り合う 2 枚・時刻 j/(N+1) ごとに 1 回（`-0 -1 -s`）。GPU（Vulkan）が既定。Oracle が GPU を使っている・空きが 1.2GB 未満なら CPU（遅い）。
- 透明: RIFE はアルファを見ないので、白地と黒地の 2 本を作って中割りし、α = 1 − (白 − 黒)・色 = 黒 / α で戻す（呼ぶ回数は 2 倍）。

### 3.2 置き方（PC で 1 回）
1. [rife-ncnn-vulkan の Releases](https://github.com/nihui/rife-ncnn-vulkan/releases) から Windows 用の zip（12-21 時点の最新は 20221029 版）を取り、`D:\AI\tools\rife\` に展開する（`rife-ncnn-vulkan.exe` と、`rife-v4.6` などのモデルのフォルダ）。zip の中のフォルダの並びは確かめていないので、`rife-v4.6` の置き場に合わせて次の設定を直す。
2. 置き場が違うときは `ai-server/config.local.toml` に `rife_exe`・`rife_models`・`rife_model` を書く（既定 `rife-v4.6`。`-s` の時刻を使えるのは v4 系だけ）。
3. `uv run python -m assetmaker_ai doctor` の `interpolate.available` が true になれば使える。

### 3.3 動画（④ 書き出し → MP4・WebM、と 3.1 の書き出し）
- 符号化はブラウザの WebCodecs（worker でも動く）。MP4 = H.264（`avc1.640034` から順に、使える物）・WebM = VP9（無ければ VP8）。大きさは偶数にそろえる。キーフレームは 2 秒ごと。
- MP4 は透明を使えないので背景色（無ければ白）に重ねる。WebM は背景が「透明」なら `alpha: 'keep'` を試し、透明は BlockAdditions（AlphaMode = 1）に入れる。ブラウザが透明を作れなければ白で塗り、知らせる。
- 入れ物は自前: MP4 は moov を前に置く（読み込みながら再生できる）・WebM は SimpleBlock（透明のときは BlockGroup）。

## 4. AI サーバの共通の口（画面側）

`src/ai/job-client.ts` の `runAiJob(path, form, opts)`: POST → `GET /api/jobs/{id}?wait` → `GET /result`（中止・あきらめは DELETE）。失敗は `AiJobError`（`cancelled`・`ai_unavailable`・`model_missing`・`too_large`・`busy`・`engine_failed`）。`featureStatus(base, 'inpaint' | 'interpolate')` は `/api/health` の該当の項目を読む（古いサーバは `old_server`）。

## 5. 確かめたこと・まだのこと（12-21 時点）

- 確かめた: Python の単体（`tests/test_inpaint.py`・`tests/test_interpolate.py`・偽のセッションと偽の rife）19 件・Node の `tests/rig-top3.test.ts` 52 件と、依存の要らない既存の rig 試験 9 本・`tsc`（変えたファイルに型の誤り無し）。
- まだ（作業の機械から npm・PyPI・Hugging Face に届かなかったため）: `npm run build`・`npm run test:all`・`uv run pytest`（`test_api_top3.py` を含む）・通しの試験（e2e）・本物の LaMa の推論・本物の RIFE・ブラウザでの MP4／WebM の再生。PC で次を流す:
  ```
  npm ci && npm run build && npm run test:all
  cd ai-server && uv sync && uv run pytest
  ```
