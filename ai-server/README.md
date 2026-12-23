# アセットメーカー AI サーバ

画像の復元（Real-CUGAN / Real-ESRGAN ncnn-vulkan を子プロセスで呼ぶ）をする、ローカル専用の小さな HTTP サーバ。
`127.0.0.1:5181` にだけ bind する。契約は `docs/assetmaker/p1-contract.md` の §4。

## 準備と起動

```
cd ai-server
uv sync                              # .venv を作る（Python 3.12）
uv run python -m assetmaker_ai doctor   # health の JSON を出す。エンジン不足なら exit 1
uv run python -m assetmaker_ai serve [--port 5181]
uv run python -m assetmaker_ai setup [--download]   # エンジンの有無。--download は Real-CUGAN の zip を sha256 つきで取得
```

`npm run dev` / `vite preview` は、`ai-server/.venv` があり 5181 が空いていれば AI サーバを自動で起こす
（`ASSETMAKER_AI=off` で止める・`ASSETMAKER_AI_PORT` でポート変更・ログは `ai-server/.run/server.log`・vite が終わると一緒に終わる）。

## 設定

`config.default.toml`（追跡）→ `config.local.toml`（gitignore・同じキーで上書き）→ 環境変数 `ASSETMAKER_AI_<キー大文字>`。
主なキー（描き足し・中割り）: `inpaint_model`（既定 `lama-manga`）/ `inpaint_threads` / `rife_exe` / `rife_models` / `rife_model`（既定 `rife-v4.6`）/ `comfy_url`（既定 `http://127.0.0.1:8188`・ループバックだけ）/ `comfy_workflows`（流してよいワークフローの置き場。空なら `ai-server/comfy-workflows`）/ `voice_url`（セリフの声のエンジン。既定 `http://127.0.0.1:10101` = AivisSpeech。VOICEVOX は `:50021`。127.0.0.1・localhost・::1 の http だけ）。
主なキー: `port` / `extra_origins`（許可 Origin の追加）/ `realcugan_exe` / `realcugan_models` / `realesrgan_exe` / `realesrgan_models` /
`matte_model`（isnet-anime.onnx の場所。既定は `D:/AI/models/rembg/models/isnet-anime/isnet-anime.onnx`。取りに行かない。無ければ health の `matte.available` が false）/ `matte_threads`（0 = コア数の半分）/ `models_dir`（取り込んだモデルの置き場。既定 `D:/AI/models/assetmaker`。空なら `ai-server/.run/models`）/ `segment_model`（切り出しに使うモデルの id。既定 `sam2.1-hiera-small`・次点 `sam2.1-hiera-tiny`）/ `segment_threads`（0 = コア数の半分）/ `oracle_url` / `oracle_check` / `max_input_px` / `max_output_px` / `max_engine_px`（エンジンが中で作る画素数。x4plus 系は 2・3 倍でも中は 4 倍）/ `max_upload_mb` / `queue_max` / `job_timeout`。

## 口

| 口 | 内容 |
|---|---|
| `GET /api/health` | エンジン・モード・GPU（空き VRAM と Oracle の見張り）・上限・待ち行列・`matte`（`{available, engine, device, reason}`）・`segment`（`{available, engine: "sam2.1", device: "cpu", model, reason}`。重みが無ければ `available: false`・`reason: "model_missing"`。ほかに `onnxruntime_missing`・`unknown_model`） |
| `POST /api/restore` | multipart: `image`（PNG/JPEG/WebP）と `params`（JSON）→ 202 `{job_id,state}` |
| `POST /api/matte` | AI の切り抜き（背景の除去）。multipart: `image`（PNG/JPEG/WebP）と `model`（既定 `isnet-anime`・今はこれだけ）→ 202 `{job_id,state}`。同じ列・同じ中止の仕組み。結果は入力と同じ大きさの 8bit グレー PNG（255 = 被写体）で、ヘッダ `X-Assetmaker-Info`（JSON: `engine`・`device`・`ms`。ASCII のみ。CORS で公開）が付く。入力にアルファがあれば白地に重ねて推論し、結果に元のアルファを掛ける。重みが無ければ 503 `engine_missing`。上限は `max_input_px`（1,600 万画素・超えると 413 `too_large`） |
| `GET /api/models` | 取り込めるモデルの一覧 `{models:[{id,title,purpose:"segment",license,source,bytes,installed,active,files:[{name,bytes,present}]}]}`。`installed` = 全ファイルが在って大きさが合う。`active` = 設定 `segment_model` と同じ |
| `POST /api/models/{id}/install` | モデルを取り込む → 202 `{job_id,state}`。列には並ばない（復元などを止めない）・同時に 1 件（同じモデルなら今の job を返す・別のモデルは 409 `install_busy`）・中止は `DELETE /api/jobs/{id}`。進み具合は job の `progress` と `text`（「120 / 184 MB」）。登録簿に無い id は 404。既に全部そろっていれば取りに行かず done。結果は `{id, installed:true}`。失敗は job の `error.code`: `download_failed`・`checksum_mismatch`・`disk_full` |
| `POST /api/segment/session` | パーツの切り出しの準備。multipart: `image`（PNG/JPEG/WebP）→ 202 job（復元・切り抜きと同じ列）。結果は JSON `{session,width,height,engine,model,device,ms}`。エンコーダの結果は 2 件まで・最後に使ってから 20 分覚える。入力は 1,600 万画素まで（413 `too_large`）。重みが無ければ 503 `model_missing` |
| `POST /api/segment/predict` | JSON `{session, points:[[x,y,1\|0],…], box:[x0,y0,x1,y1]\|null}`（座標は元画像の画素。範囲外は収める）→ 200 の 8bit グレー PNG（元画像と同じ大きさ・255 = 選んだ所・縁は sigmoid でなめらか。入力のアルファ 0 の所は 0）。`X-Assetmaker-Info` = `{engine,device,ms,score}`。点が 1 つだけなら自信が最大の候補・点 2 つ以上か箱があれば 1 番目。点も箱も無ければ 400 `bad_params`・セッションが無い・切れたら 404 `session_expired`。列は待たない（同じセッションの同時呼び出しは順番に） |
| `POST /api/segment/auto` | JSON `{session, max}`（`max` は 2〜24・既定 12）→ 202 job。結果は 8bit の番号の絵（PNG・0 = なし・1..N = 候補。面積の大きい順）。`X-Assetmaker-Info` = `{count, ms}`。被写体の上に格子（長辺に 12 点）→ 点ごとにデコーダ → 自信 0.7 未満と重なり（IoU 0.8 超）と被写体の 0.5% 未満を捨てる。進み具合を出す・中止できる |
| `POST /api/inpaint` | 隠れた所の描き足し（LaMa のアニメ向け・CPU）。multipart: `image`（PNG/JPEG/WebP）と `mask`（同じ大きさ・白 = 塗る）→ 202 job。結果は入力と同じ大きさの RGBA の PNG（マスクの所だけ描き足し・アルファ 255。ほかは元のまま）。`X-Assetmaker-Info` = `{engine, device, ms, model}`。モデル（`lama-manga`・約 207MB）は `POST /api/models/lama-manga/install` で入れる。無ければ 503 `model_missing`。docs/assetmaker/top3-contract.md §1 |
| `POST /api/interpolate` | 手描きのコマの中割り（rife-ncnn-vulkan）。multipart: `frames` を 2〜24 個（同じ大きさ）と `params` = `{"between": 1..7, "device": "auto"}` → 202 job。結果は全部のコマを格子に並べた RGBA の PNG。`X-Assetmaker-Info` = `{frames, w, h, cols, alpha, device, ms, model}`。実行ファイルが無ければ 503 `engine_missing`。置き方は top3-contract.md §3.2 |
| `GET /api/voice/speakers` | セリフの声の話者一覧。この PC で動いている VOICEVOX 互換エンジン（AivisSpeech Engine / VOICEVOX）の `/speakers` を中継（歌うだけの型は外す）→ `{"speakers": [{name, styles: [{id, name}]}]}`。エンジンが起きていなければ 503 `engine_missing` |
| `POST /api/voice` | セリフ → 声と口パクの時刻。JSON `{"text": 1〜200 文字, "speaker": 型の id, "speed": 0.5〜2.0}` → すぐ `{"duration", "mouth": [{t, tag: "open"\|"closed"}], "wav": base64}`（ジョブにしない）。20 秒を超える声は 400。つなぐ先は `voice_url` のループバックだけ。more-contract.md §3 |
| `POST /api/voice/reading` | 読み（音素の並び）だけ。JSON `{"text": 1〜200 文字, "speaker"?: 型の id}`（省くと先頭の話者）→ `{"phones": [{p, t: 0, d: 0}], "timed": false}`。声は作らず、エンジンの `/audio_query` だけを呼ぶ。`/api/voice` の返事にも `phones` と `timed` が付く（長さを返すエンジン = VOICEVOX は時刻つき・AivisSpeech は並びだけ） |
| `GET /api/face/status` | 顔を読めるか → `{available, running, reason}`。下の「顔を読む」 |
| `POST /api/face/frame` | 本体 = JPEG（`Content-Type: image/jpeg`・2MB・長辺 1,280 画素まで）→ `{face: {shapes, matrix, box} \| null, ms}`。処理中は 429 `face_busy` |
| `POST /api/face/stop` | 顔を読む係を止める → `{stopped}` |
| `GET /api/comfy/workflows` | `comfy-workflows/` に置いた ComfyUI のワークフロー（API 形式）の一覧 → `{"available", "reason", "workflows": [{id, name, note, inputs, includes_ends}]}`。絵を入れない物は出さない |
| `POST /api/comfy/run` | 置いたワークフローを利用者の ComfyUI に流す。multipart: `image`（と `image2`）・`params` = `{"workflow": id, "prompt", "negative", "seed"}` → 202 job。結果は出てきた絵を全部格子に並べた RGBA の PNG（`X-Assetmaker-Info` = `{frames, w, h, cols, workflow, resized}`）。GPU の空きは見ない（ComfyUI が自分で持つ）。more-contract.md §4 |
| `POST /api/autosplit` | 1 枚の絵の自動パーツ分け（See-through・GPU）。multipart: `image` と `params` = `{"resolution": 768\|1024\|1280, "steps": 8..50, "free_gpu": true}` → 202 job。結果はレイヤー分けの PSD（`?part=depth` で奥行きの PSD）。GPU の空きが足りなければ、その間だけ Ollama と AivisSpeech のモデルを GPU から下ろし、終わったら戻す。入れ方は下の「1 枚の絵の自動パーツ分け」。docs/assetmaker/autosplit-contract.md §6・§7 |
| `GET /api/autosplit/gpu` | 今の GPU の空き・下ろすことになる物・下ろした物が戻ったか |
| `GET /api/jobs/{id}?wait=秒` | 状態。変化があるまで最大 10 秒待つ |
| `GET /api/jobs/{id}/result` | 結果の PNG（`segment/session`・`models/install` の job は JSON）。done のときだけ。他は 409 |
| `DELETE /api/jobs/{id}` | 走っていれば子プロセスを木ごと止める。終わっていれば結果を捨てる |

エラーは `{"error":{"code","message"}}`。code: `bad_params` `unsupported` `too_large` `engine_missing` `gpu_busy` `forbidden_origin` `queue_full` `not_found` `model_missing`（503）`session_expired`（404）`timeout`（504・声のエンジンの時間切れ）
（ジョブの失敗は job の `error` に `engine_failed` / `timeout` / `internal`）。`Origin` が許可表に無ければ 403。`Host` はループバックのみ。`host`（bind 先）は 127.0.0.1 / ::1 / localhost 以外だと起動しない。`POST` は `Content-Length` 必須（無ければ 411 `bad_params`）。`params` は 4KB まで。

## AI の切り抜き（`/api/matte`）

ISNet（isnet-anime）を onnxruntime の CPU（`CPUExecutionProvider` だけ・GPU は使わない）で動かす。セッションは初回の切り抜きで 1 回だけ作って使い回す。
前処理・後処理は重みの配布元（SkyTNT/anime-segmentation の `inference.py` の `get_mask`・HF Space `skytnt/anime-remove-background` の `app.py`）と同じ:
255 で割るだけ（平均は引かない）・縦横比を保って長辺を 1024 に縮め余りを 0 で埋める（letterbox）・出力（sigmoid 済みの 0..1）をそのままマスクに
（0..1 を外れたら切り詰め）・絵の部分を切り出して元の大きさへ。rembg 式（つぶして縮める・平均を引く・最小最大で引き伸ばす）は採らない。
EXIF の向きは見ない（結果はファイルの画素の並びと同じ大きさ・向き）。16bit のグレー PNG は 8bit に落としてから推論する。
極端に細長い絵（4000×10 など。モデルが見る大きさが 1024×2 になる）では、被写体が取れない。
モデルの比較とライセンスの調べは `docs/assetmaker/p5-models.md`。

## パーツの切り出し（`/api/segment/*`・`/api/models`）

SAM 2.1（既定 Hiera-Small）を onnxruntime の CPU（`CPUExecutionProvider` だけ。GPU は使わない・Oracle の `POST /api/gpu/*` も呼ばない）で動かす。エンコーダ（`vision_encoder`）は画像ごとに 1 回、デコーダ（`prompt_encoder_mask_decoder`）は点・箱を替えるたびに回す。
前処理: アルファは白地に重ねる → 縦横比を保たず 1024×1024（bilinear）→ /255 → 平均 (0.485, 0.456, 0.406)・標準偏差 (0.229, 0.224, 0.225)。座標は (x·1024/W, y·1024/H) で 1024 座標へ。
エンコーダの結果は 1 件 約 17 MB（2 件まで）。ORT のスレッド数は `segment_threads`（0 = コア数の半分）。
**入出力の名前・次元の対応表は `assetmaker_ai/segment.py` の `IO_TABLE` の 1 か所。** 読み込んだセッションの `get_inputs()`・`get_outputs()` と突き合わせ、点・ラベル・箱の次元数もモデルに合わせる。
名前が合わなければ job が `engine_failed`（「IO_TABLE を直してください」と実際の名前つき）で終わる。Small の名前は Tiny のカードからの類推を含み、**本物の重みではまだ確かめていない**。

重みは置き場 `<models_dir>/<id>/` に 4 ファイル。取りに行くのは `POST /api/models/{id}/install` だけ。取り込みの安全:
- URL は `assetmaker_ai/models.py` の登録簿の物だけ（リクエストから URL もパスも受け取らない。id は登録簿の引き当てにだけ使う。登録簿の名前は `[A-Za-z0-9._-]` だけ）。revision はコミットに固定。
- https だけ。最初の URL もリダイレクトのたびに `FetchPolicy` で検査し、許すホストは `huggingface.co`・`*.huggingface.co`・`*.hf.co` だけ（ユーザー情報つき・別ポートは拒む。リダイレクトは 5 回まで）。
- 受け取る大きさは登録簿のバイト数まで（`Content-Length` の申告が超えても、実際に超えても止める）。空きは「取る分 + 64MB」を先に確かめる。
- 同じフォルダの `.part` に書き、大きさと sha256 が合ってから `os.replace`。合わなければ `.part` を消して `checksum_mismatch`・途中で切れたら `download_failed`・空きが無ければ `disk_full`。中止も `.part` を消す。
- `/api/models*` も Host と Origin の検査の内側（他の口と同じ）。
- 試験は取得の関数と許すホストを差し替えて行い、本物の URL へは出ない（`tests/test_models.py`）。

本物の重みでの確認（重みを入れた後）: `uv run pytest -q -m real tests/test_real_segment.py -s`（重みが無ければ skip）。モデルの比較は `docs/assetmaker/p6-models.md`。

## 1 枚の絵の自動パーツ分け（`/api/autosplit`）

See-through は大きい（合わせて 20GB ほど）ので、使う人が一度だけ自分で入れる。

```
powershell -ExecutionPolicy Bypass -File ai-server\tools\setup-see-through.ps1
```

専用の Python とモデルを `D:\AI\tools\see-through`・`D:\AI\models\see-through` に入れる（`-Dir`・`-Models` で変えられる。変えたら `config.local.toml` の `seethrough_dir`・`seethrough_models` も合わせる）。
設定: `autosplit_timeout`（秒・この仕事だけ）/ `autosplit_need_mb`（要る空き）/ `autosplit_free_gpu`（false なら Ollama などに触らない）/ `ollama_url`。

## 顔を読む（`/api/face/*`）

カメラの 1 コマから、顔の向きと 52 の表情を返す（MediaPipe の FaceLandmarker・CPU）。契約は `docs/assetmaker/pro-contract.md` §2.2。

**映像は PC の外へ出ない・保存しない。** 受け取った JPEG はメモリの中で子プロセスへ渡して読むだけで、ファイルにもログにも残さない。係や AI サーバがネイティブで落ちた時も、Windows のエラー報告に記憶の写しを作らせない（顔を読み始めた時から）。接続は 127.0.0.1 の中だけ（Host と Origin の検査の内側）。

MediaPipe はこのサーバの Python には入れず、入っている別の Python を子プロセスで使う。`config.local.toml`（または環境変数 `ASSETMAKER_AI_FACE_PYTHON`・`ASSETMAKER_AI_FACE_MODEL`）に書く。モデルもライブラリも取りに行かない。

```
face_python = 'D:\...\.venv\Scripts\python.exe'      # mediapipe と pillow の入った Python
face_model = 'D:\...\face_landmarker_v2_with_blendshapes.task'
```

- 係は最初の 1 枚で起こす（20 秒まで待つ）。60 秒使わなければ自分で終わる。AI サーバが終わったら一緒に終わる（Windows のジョブに入れてあるので、サーバが急に落ちても、係が固まっていても残らない）。
- 1 枚は 10 秒まで待つ。返事が無ければ、その場で係を止めて `face_failed` を返し、次の 1 枚で起こし直す。
- 同時に読むのは 1 枚。落ちたら次の 1 枚で起こし直す（1 分に 3 回まで。超えたら理由を返し、1 分ほどで戻る）。
- エラーの code: `bad_image`（400）・`too_large`（413）・`face_busy`（429）・`face_unavailable`（503・設定が無い）・`face_failed`（503・係が止まった）・`face_stopped`（409・読んでいる途中で止めた）。
- 本物の係の確かめ: `uv run pytest -q -m real tests/test_face_real.py`。

## GPU の決まり（`device: auto`）

1. `nvidia-smi` の空き VRAM（2 秒覚える）。取れなければ GPU なし。
2. Oracle の見張り `GET {oracle_url}/api/gpu` の `busy`（読むだけ・0.5 秒で切る・3 秒覚える）。busy なら GPU を使わない。届かなければ「空き」扱い。
3. 空きに収まる一番大きいタイル（Real-CUGAN 200/100/64 = 600/450/350MB、ESRGAN anime 200/100/64 = 700/550/500MB、x4plus 100/64 = 900/700MB）で GPU。
   収まらなければ Real-CUGAN は CPU、Real-ESRGAN は `gpu_busy`。
4. `device: gpu` は Oracle の busy だけ守り、一番小さいタイルで試す。`cpu` は Real-CUGAN だけ。
5. GPU で走らせたエンジンが失敗したとき、Real-CUGAN の `auto` は CPU で 1 回だけやり直す（`device_reason` に理由）。Real-ESRGAN・`gpu` 指定は失敗の文に「GPU の空きが足りない可能性」を添える。
6. ジョブは同時 1 本・待ち 8 本・1 本 600 秒まで。結果は 10 分か 8 件で捨てる。

## 試験

```
uv run pytest            # 単体（偽のエンジン）
uv run pytest -m real    # 実機（小さな画像・タイル 64。Oracle が busy なら GPU の分は skip）
```
