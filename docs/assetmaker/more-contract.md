# 残りの案の契約（既定の AI・OpenToonz の連番・セリフの口パク・ComfyUI への橋渡し）— 2026-12-21

Rii2 の依頼（12-21「他も進められるもの全て進めて」）で、提案書「アセメ アニメスタジオ機能 開発提案」の 11 案のうち、上位 3 つ（top3-contract.md）の残りを進めた。枝 `assetmaker/studio-more`（`assetmaker/studio-top3` の上。main には入れていない）。

## 0. 守ったこと

- 既存の機能・試験を弱めない。依存（npm・Python）は増やしていない。モデルの重みはリポジトリに入れない。
- 絵も声も外へ送らない。AI サーバ（127.0.0.1:5181）が中継する先（声のエンジン・ComfyUI）も、ループバックの http だけ。
- docs/assetmaker/phase0-survey.md は触っていない。

## 1. 既定の AI を Real-ESRGAN に

- Real-CUGAN（bilibili/ailab）はコードと重みのライセンスの記載が見当たらない。クライアントワークで知らずに使わないよう、既定を Real-ESRGAN の `anime`（既定のモデルは `realesrgan-x4plus-anime`・もう 1 つ `realesr-animevideov3` を選べる・どちらも BSD-3-Clause）にした。
- 変えた所: 復元の既定（`src/restore/types.ts` の `DEFAULT_RESTORE_MODE`・`restore-ui.ts`）・一括処理の復元の段（`batch/workflow.ts`）・レイヤーの「AI でくっきり」（`layers/types.ts`）・AI 拡大（`layers/ai.ts`）。どれも `denoise: 'none'`（Real-ESRGAN にノイズの段は無い）。
- Real-CUGAN の「イラスト」などは今までどおり選べる。保存済みのプリセットや一括の手順に書いた値はそのまま使う（読み替えない）。
- **GPU が使えない時（この PC の Real-ESRGAN は ncnn で、CPU では動かない）**。Oracle が GPU を使用中・空きが足りないと、既定の AI は `gpu_busy` で断られる。**黙って Real-CUGAN には落とさない**（ライセンスが理由で既定から外したため）。文と判定は `src/ai/gpu-guard.ts` にまとめた。
  - 復元（`restore-ui.ts`）: 失敗したら「GPU が使えないため Real-ESRGAN で復元できません（Oracle が使用中・空き不足）」と、ボタン「Real-CUGAN（CPU）で復元する」を出す。押すとその 1 回だけ illustration・device cpu・控えめで流す（倍率は同じ。Real-CUGAN の対応する倍率に合わせる）。設定の既定（アニメ）は変えない。押す前でも、health の `gpu.lane.busy`（または空き 350MB 未満）で分かる時は、復元ボタンの上に同じ案内を出す。Real-CUGAN が使えない（無い・CPU 不可）時はボタンを押せなくして理由を出す。
  - 一括（`batch/runner.ts`）: `gpu_busy` が出たら、その 1 枚を failed にして**そこで止める**（残りは failed にせず「待ち」のまま・「残りを続ける」で続けられる）。記録に「GPU が使えないので止めました」。`ai_unavailable` が 2 枚続いたら止める今の仕組みの隣に並べた。
  - レイヤーの「AI でくっきり」: 失敗の文に同じ理由と「種類を『イラスト』（Real-CUGAN・CPU）に切り替えてください」を書く（ボタンは付けず文で）。
  - PSD の AI 拡大: 補間に落とした時の警告に「GPU が使えないため Real-ESRGAN で拡大できず、補間で拡大しました（Oracle が使用中・空き不足）」と理由を書く。

## 2. 連番の名前を OpenToonz・Tahoma2D 向けに（案 9）

- ④ 書き出しの「連番 PNG」に「名前の型」: ふつう（`待機_0001.png`）/ OpenToonz（`待機.0001.png`）。OpenToonz・Tahoma2D は `名前..png` の 1 つの連番として読む。
- ① 手描きのコマの書き出しにも「連番（OpenToonz）」を足した（ZIP の中が `名前.0001.png`）。
- タイムシート（XDTS）は作っていない。形式の公式の仕様をここで確かめられなかったため。連番だけで OpenToonz に読み込める。

## 3. セリフの口パク（案 8）

- 声のエンジン: 提案では Style-Bert-VITS2（AGPL-3.0）だったが、Rii2 の PC で既に動いている AivisSpeech Engine（VOICEVOX 互換の API）に替えた。VOICEVOX（:50021）でも同じに動く。ai-server は中継するだけで、声のモデルは持たない。
- ai-server: `voice.py`・`GET /api/voice/speakers`・`POST /api/voice`（JSON `{text 1〜200 文字, speaker, speed 0.5〜2.0}` → `{duration, mouth: [{t, tag}], wav: base64}`）。設定 `voice_url`（既定 `http://127.0.0.1:10101`）。エンジンへの接続は転送（3xx）をたどらない（`comfy.py` も同じ。ループバックの外へ出さないため）。
- 口の時刻: `audio_query` の長さから出す（`pauseLength` で句読点の間を上書きしている時は、その長さで数える）。母音（a i u e o）の間は `open`、子音・ん・っ・無声の母音・間・前後の無音は `closed`。0.05 秒より短い閉じは開いたまま・0.03 秒より短い開きは閉じにする。計算の長さと WAV の長さがずれたら全体を同じ比で合わせる。
  - **AivisSpeech 1.3.1 は `consonant_length`・`vowel_length` を全部 0 で返す**（この PC で確かめた）。モーラの長さの合計が 0.05 秒未満の時は、合成した WAV の音量から口を出す: 1/60 秒ごとの RMS を取り、開きの基準は WAV の中から決める（最大音量の 8% と、いちばん静かな 1 割の平均の 3 倍の大きい方。ただし最大の 25% まで）。基準を超えた窓が開き・それ以下が閉じ。そのあと、上の「0.05 秒より短い閉じは開いたまま・0.03 秒より短い開きは閉じ」の決まりで整える。VOICEVOX のように長さがある時は今どおり長さから出す。20 秒を超える声は断る（動きの長さの上限）。短い閉じを開きに変えたら、つながった開きを 1 つにまとめてから短い開きを見る。エンジンの時間切れ（声を作る所は 55 秒）は「起動していません」と別の文（`504 timeout`）にする。
- ③ 自分の動き →「＋ セリフから口パクを作る…」: セリフ・声・速さを選ぶ → 声の長さの「自分の動き」（名前「セリフ: …」・繰り返さない）を足して選ぶ。中身は「口」スロットのバリエーションの印（`slotTracks: [{slot: 'mouth', tags}]`）だけ。骨の動きは付けない（ほかの動きと重ねるのはこれから）。
- 口のバリエーションの名前に「開き」「あ」「open」と「閉じ」「closed」を入れておく。閉じが無ければ、いつもの口（印の無いバリエーション）が閉じの代わりになる。開きが無ければ知らせる（動きは作れる）。
- 声は「声を WAV で保存」で別に保存できる。MP4・WebM にはまだ音を入れない（入れ物に音の道を足すのは次の段）。

## 4. ComfyUI への橋渡し（案 10。ToonCrafter・ControlNet・IC-Light はここで）

- ai-server: `comfy.py`・`GET /api/comfy/workflows`・`POST /api/comfy/run`（multipart `image`・`image2`・`params {workflow, prompt, negative, seed}` → job。結果は出てきた絵を全部格子に並べた PNG と `X-Assetmaker-Info {frames, w, h, cols, workflow, resized}`）。設定 `comfy_url`（既定 `http://127.0.0.1:8188`）・`comfy_workflows`（既定 `ai-server/comfy-workflows`）。
- 流すのは利用者が `comfy-workflows/<id>.json` に置いた物だけ（ComfyUI の「API 形式で保存」）。文字列の値がちょうど `{{image}}`・`{{image2}}`・`{{prompt}}`・`{{negative}}`・`{{seed}}` の所を差し替える。説明は `_assetmaker: {name, note, includes_ends}`（ComfyUI へは送らない）。画面用の形の JSON は断る。置き方は `ai-server/comfy-workflows/README.md`。
- 流れ: `/upload/image` → `/prompt` → `/history/{id}` を 1 秒ごとに待つ（`job_timeout` まで。問い合わせが続けて 3 回駄目ならあきらめ、流した物も止める）→ `/view` で `type: output` の画像を全部受け取る（120 枚まで）。中止は `/queue` の delete と `/interrupt`（古い ComfyUI は prompt_id を見ずに今の物を止める）。
- GPU の空き（VRAM）は見ない。ComfyUI が自分で GPU を持つため。ただし **Oracle の lane（`/api/gpu` の busy）が使用中なら、投入の時に `409 gpu_busy`（「Oracle が GPU を使っているので ComfyUI に流しません」）で断る**（Oracle と ComfyUI が同じ GPU を取り合わないため）。Oracle に届かない・読めない時は今どおり流す。順番は ai-server のほかの job と同じ列。
- ① 手描きのコマ: 絵 2 枚（`{{image}}` と `{{image2}}`）のワークフローを置くと「作り方」に「ComfyUI: 名前」が出る。キー 2 枚ずつ流してつなぐ（`includes_ends` が true なら重なるキーを 1 枚に、false ならキーを挟む）。出力の大きさがキーと違ってもよい（そのまま使う）。つないだコマが 120 枚を超える時は、1 組目のコマの数で分かるので、残りの組を流す前に止める。
- 目と口の差分（絵 1 枚と、塗った所の印）は ③ の「目と口の差分を AI で作る」から使う（face-contract.md §9）。`{{checkpoint}}`・`{{denoise}}` と `_assetmaker.mask` はそのために足した。
- ほかの絵 1 枚のワークフロー（ControlNet の塗り・IC-Light）は API までで、画面の入口はまだ無い。

## 5. 作らなかった物と理由

| 案 | 理由 |
| --- | --- |
| 5 AI 線画抽出（Anime2Sketch） | 重みのライセンスの記載が無い（コードは MIT）。ONNX も無い。作者の確認が先。今の「線画の取り出し」はそのまま使える |
| 6 ブラウザの即時アップスケール表示（Anime4K） | ここからシェーダーの元をそのまま取ってこられず、写し間違いを確かめられない。見た目の確認だけで書き出しには効かないので後回し |
| 7 表情差分の自動作成（Talking Head Anime 3） | PyTorch と NVIDIA の GPU が要り、ONNX が無い。ai-server の CPU・ncnn の形に載らない。ComfyUI に同じことのできるノードがあれば §4 の橋渡しで使える。口の開け閉めは §3 で、描いた差分を使って動く |
| 11 BGM（ACE-Step 1.5） | 別のプロセスで GPU を長く使う。動画にまだ音の道が無いので、作っても入れられない。音を入れる段の後で |
| ToonCrafter・IC-Light などを ai-server で直接動かす | GPU 24GB 前後が要り、4070（12GB・Oracle と共用）に載らない。§4 の ComfyUI 経由で |

## 6. 試験

- Node（依存なしで走る）: `tests/rig-more.test.ts`（既定の AI・連番の名前・口パクの動き・口の準備・声の口（偽の fetch）・ComfyUI の一覧と組のつなぎ）。`npm run test:all` に足した。
- ai-server: `tests/test_voice.py`・`tests/test_comfy.py`（偽の http・fastapi なしで走る）・`tests/test_api_voice.py`・`tests/test_api_comfy.py`（fastapi が要る）。`test_api.py` の health の項目に `comfy` を足した。
- 2026-12-22 の直し（独立レビューの指摘）の試験: `tests/restore.test.ts`（GPU 不足の判定・案内・Real-CUGAN の 1 回分）・`tests/batch.test.ts`（gpu_busy で 1 枚で止まる）・`tests/layers-doc.test.ts`（PSD の AI 拡大の警告）・`tests/rig-more.test.ts`（色違いのスキンの印・上限・保存・bytesOf）・ai-server の `test_voice.py`（偽の WAV の音量から口・pauseLength・転送をたどらない）・`test_api_comfy.py`（Oracle 使用中は ComfyUI に流さない）。`scripts/e2e-restore.mjs` に b0（既定の Real-ESRGAN のまま 1 回・GPU が使えない時は案内を検査）を足した（通しは主が流す）。
- 本物の AivisSpeech（この PC・10101）で `voice.synthesize` を直接呼んで確かめた（口が声の所に出る）。
- 確かめていない: 本物の VOICEVOX・ComfyUI につないだ動き、`npm run build`・e2e の通し（b0 を含む）。
