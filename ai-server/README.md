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
主なキー: `port` / `extra_origins`（許可 Origin の追加）/ `realcugan_exe` / `realcugan_models` / `realesrgan_exe` / `realesrgan_models` /
`matte_model`（isnet-anime.onnx の場所。既定は `D:/AI/models/rembg/models/isnet-anime/isnet-anime.onnx`。取りに行かない。無ければ health の `matte.available` が false）/ `matte_threads`（0 = コア数の半分）/ `oracle_url` / `oracle_check` / `max_input_px` / `max_output_px` / `max_engine_px`（エンジンが中で作る画素数。x4plus 系は 2・3 倍でも中は 4 倍）/ `max_upload_mb` / `queue_max` / `job_timeout`。

## 口

| 口 | 内容 |
|---|---|
| `GET /api/health` | エンジン・モード・GPU（空き VRAM と Oracle の見張り）・上限・待ち行列・`matte`（`{available, engine, device, reason}`） |
| `POST /api/restore` | multipart: `image`（PNG/JPEG/WebP）と `params`（JSON）→ 202 `{job_id,state}` |
| `POST /api/matte` | AI の切り抜き（背景の除去）。multipart: `image`（PNG/JPEG/WebP）と `model`（既定 `isnet-anime`・今はこれだけ）→ 202 `{job_id,state}`。同じ列・同じ中止の仕組み。結果は入力と同じ大きさの 8bit グレー PNG（255 = 被写体）で、ヘッダ `X-Assetmaker-Info`（JSON: `engine`・`device`・`ms`。ASCII のみ。CORS で公開）が付く。入力にアルファがあれば白地に重ねて推論し、結果に元のアルファを掛ける。重みが無ければ 503 `engine_missing`。上限は `max_input_px`（1,600 万画素・超えると 413 `too_large`） |
| `GET /api/jobs/{id}?wait=秒` | 状態。変化があるまで最大 10 秒待つ |
| `GET /api/jobs/{id}/result` | 結果の PNG（done のときだけ。他は 409） |
| `DELETE /api/jobs/{id}` | 走っていれば子プロセスを木ごと止める。終わっていれば結果を捨てる |

エラーは `{"error":{"code","message"}}`。code: `bad_params` `unsupported` `too_large` `engine_missing` `gpu_busy` `forbidden_origin` `queue_full` `not_found`
（ジョブの失敗は job の `error` に `engine_failed` / `timeout` / `internal`）。`Origin` が許可表に無ければ 403。`Host` はループバックのみ。`host`（bind 先）は 127.0.0.1 / ::1 / localhost 以外だと起動しない。`POST` は `Content-Length` 必須（無ければ 411 `bad_params`）。`params` は 4KB まで。

## AI の切り抜き（`/api/matte`）

ISNet（isnet-anime）を onnxruntime の CPU（`CPUExecutionProvider` だけ・GPU は使わない）で動かす。セッションは初回の切り抜きで 1 回だけ作って使い回す。
前処理・後処理は重みの配布元（SkyTNT/anime-segmentation の `inference.py` の `get_mask`・HF Space `skytnt/anime-remove-background` の `app.py`）と同じ:
255 で割るだけ（平均は引かない）・縦横比を保って長辺を 1024 に縮め余りを 0 で埋める（letterbox）・出力（sigmoid 済みの 0..1）をそのままマスクに
（0..1 を外れたら切り詰め）・絵の部分を切り出して元の大きさへ。rembg 式（つぶして縮める・平均を引く・最小最大で引き伸ばす）は採らない。
EXIF の向きは見ない（結果はファイルの画素の並びと同じ大きさ・向き）。16bit のグレー PNG は 8bit に落としてから推論する。
極端に細長い絵（4000×10 など。モデルが見る大きさが 1024×2 になる）では、被写体が取れない。
モデルの比較とライセンスの調べは `docs/assetmaker/p5-models.md`。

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
