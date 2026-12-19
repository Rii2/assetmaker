# Phase 6: パーツ分けのモデルの比較と採否

2026-12-18 調べ。公式のリポジトリ・LICENSE・モデルカード・Hugging Face の tree API を実際に開いて確かめた事実だけを書く（URL は各行）。
確かめられなかった所は「未確認」。重み・コードは取得も実行もしていない（ページと小さな JSON API だけ読んだ）。
CPU の速さは Small だけ 2026-12-19 に実測（下の「実測」。Tiny・Base+ は未実測。他の数字は出典が公称か第三者かを併記）。法的助言ではない。商用で配る前は、最後の「未確認」の所を人が確かめること。
【確認】= 一次のページ・API を自分で読んだ。【未確認】= 読めていない・記憶・他人の主張のみ。

## 採用: SAM 2.1 Hiera-Small（`/api/segment/*`）・次点 Tiny

理由: ①コードも重みも Apache-2.0 と明記されている[^samr]（ONNX 化した onnx-community 版も Apache-2.0 のタグ[^onx]）。
②onnxruntime の CPU で動く（torch を入れない）。③「画像ごとにエンコーダを 1 回・クリックのたびにデコーダだけ」の分け方ができ、クリックが対話に足りる速さの見込み（第三者の自己申告・下）。
④1 点クリックの精度が Tiny より高い傾向（写真・第三者・下）。⑤Tiny は入出力の契約が同じなので、設定 `segment_model` を替えるだけで切り替えられる。
入れる物: 4 ファイル 184,115,050 B（Small）。重みは**画面から利用者が入れる**（AI サーバが下の固定の URL から取り、sha256 を確かめる）。

アニメ・イラストでの質を SAM 2 / 2.1 で測った資料は**見つからなかった（未確認）**。「クリックで指し、箱と複数クリックで補い、手で直す」前提で設計する。

## 取り込みの URL とファイル（登録簿 `ai-server/assetmaker_ai/models.py`）

置き場: `<models_dir>/<id>/` の直下に 4 ファイル（`.onnx` と `.onnx_data` は同じフォルダ・同じ名前）。URL は `https://huggingface.co/<repo>/resolve/<revision>/onnx/<名前>`（revision はコミットに固定。main は使わない）。
バイト数と sha256 は 2026-12-18 に tree API で読んだ値[^tree]。Small の `vision_encoder.onnx_data` は、調査では要約ツール経由で読んだ値（先頭は生 JSON と一致）を、主が配布元の一覧で突き合わせ直した。

**Small（既定）** — `onnx-community/sam2.1-hiera-small-ONNX`・revision `e0218acf80c8609ba2c7e53ef9666927653193fa`

| ファイル | バイト | sha256 |
|---|---|---|
| vision_encoder.onnx | 467,440 | aacf1f7137bb6fffcf6bf166abcfabe28f57a76059254f3fb611c4a64a208119 |
| vision_encoder.onnx_data | 162,476,288 | 260fd1f0a34e72a3dc79a739e563b4facc0ba75504818b433a1f808e66637456 |
| prompt_encoder_mask_decoder.onnx | 213,114 | 079c59b261f723ff5c6a125e69b0170a957b21c58738c28d2b0394ecd0587d7f |
| prompt_encoder_mask_decoder.onnx_data | 20,958,208 | f9e59a584ab8ced21fa812c211bc01084204db1c9e92a5ef4fb3a49972b4e864 |
| 合計 | **184,115,050** | |

**Tiny（次点）** — `onnx-community/sam2.1-hiera-tiny-ONNX`・revision `b9034919d2d898944252ac8984061e0efa48ed21`。同じ 4 つの名前。

| ファイル | バイト | sha256 |
|---|---|---|
| vision_encoder.onnx | 354,238 | 4f30aacd3aaefbca81a0b7fe4c1fc96345570ea0a6f80ced599493d1b3be2e8c |
| vision_encoder.onnx_data | 134,084,864 | e83df9866a5afe68ea7f0f721f18f65137fc3acbf0da1c74e946d363e09c69cc |
| prompt_encoder_mask_decoder.onnx | 213,114 | 874414704c5d686db7d206a35f6e15d26563d50c8c4468fccc6739bd7e491dcf |
| prompt_encoder_mask_decoder.onnx_data | 20,958,208 | e9874d900dd4134ed60eab1e97910327c2419e0b2954485d8fd6e7f1a1470f47 |
| 合計 | 155,610,424 | |

Tiny の同じ 4 ファイルのコピー（imagingforgood 版）が sha つきで載せており、数字が一致した【確認】[^img]。
同 repo には fp16・int8・q4 などの量子化版もある。CPU での速度・精度は未実測。samexporter は「動的量子化は畳み込み系のエンコーダで速くなる保証はない」と書く【確認】[^nrl]。まずは fp32 を使う。

## 比較表（対話型の切り出し）

| 候補 | 用途 | 重みの大きさ | 速さの目安 | コードのライセンス | 重みのライセンス（学習データの条件） | 採否と理由 |
|---|---|---|---|---|---|---|
| **SAM 2.1 Hiera-Small**（onnx-community の ONNX） | 点・箱で指した物を切る | 184,115,050 B（上の表）【確認】[^tree] | エンコード 約 2.5 秒・1 クリック 約 0.1 秒。**第三者の自己申告 1 点**（gumka・Ryzen 7 8845HS・ORT CPU）[^gumka]。こちらの実測（2026-12-19・i7-14700F・14 スレッド）: エンコード 中央値 1.66 秒・1 クリック 0.03 秒。下の「実測」 | Apache-2.0【確認】[^samr] | Apache-2.0【確認】[^samr]。学習データ SA-V の条件は README に別記だが**未読（未確認）** | **採用** |
| SAM 2.1 Hiera-Tiny（同上） | 同上 | 155,610,424 B【確認】[^tree] | PyTorch で エンコーダ 741 ms/フレーム（6 スレッド・i7-13620H）。**ORT 版ではない第三者の数字**[^lite]。未実測 | Apache-2.0【確認】[^samr] | 同上 | **次点**。1 クリックの質は Small に劣る傾向（COCO 1 点クリック mIoU: Small 58.85・Tiny 51.97。TensorRT・Jetson・第三者）【確認】[^jet]。低スペック機や軽さが要るとき |
| SAM 2.1 Hiera-Base+ | 同上 | 327,620,654 B（要約ツール経由）[^tree] | Small より重い。未実測 | Apache-2.0【確認】[^samr] | 同上 | 不採用。CPU には重い。画像での精度差は未確認（Meta の動画ベンチは SA-V 78.2 対 76.6 程度）[^samr] |
| SAM 2（無印 2024-07・vietanhdev の ONNX） | 同上 | tiny: encoder 134,261,315 B + decoder 20,640,886 B。small: 162,703,493 B + 20,640,886 B【確認】[^viet] | 未実測 | Apache-2.0【確認】[^samr] | 同上 | 不採用。2.1 の方が新しく精度も上（Meta の表）[^samr] |
| MobileSAM | 同上（SAM 1 系） | Acly 版 ONNX: encoder 28,157,093 B + decoder 16,501,323 B【確認】[^acly] | 信頼できる CPU の数字を読めていない（未確認） | Apache-2.0（LICENSE 確認）[^msl] | Acly 版は MIT 表記【確認】。学習データの条件は**未確認** | 軽量の保険。SAM 1 系で質は 2.1 に劣る見込み（未確認）。最長辺を 1024 に縮める前処理が違う（入出力の契約が別） |
| EfficientSAM Ti/S | 同上 | Ti: encoder 約 24.8 MB + decoder 約 16.6 MB（概数）【確認】[^eff] | エンコード 966 ms（1800×1200・i9-11950H・ORT CPU）・箱デコード 42 ms。**第三者（samexporter 作者の手元の基準値）**[^nrl] | Apache-2.0【確認】[^effl] | Apache-2.0（nrl-ai の表）【確認】[^nrl] | 次々点。SAM 1 系の入出力で、契約が違う（未確認の所あり） |
| EdgeSAM | 同上 | encoder 22,098,300 B + decoder 15,937,006 B | 未確認 | **S-Lab License 1.0 = 非商用**【確認】[^edge] | 同左 | **不可**（非商用） |
| SAM ViT-B（初代） | 同上 | vietanhdev の zip 348,403,199 B【確認】[^vietb] | 未測定 | Apache-2.0（nrl-ai の表）[^nrl] | 同左 | 不採用。重い |
| HQ-SAM | 同上（高精細） | 公式の ONNX は**見つからず（未確認）** | ― | Apache-2.0（LICENSE の先頭のみ確認）[^hq] | 未確認 | 除外 |
| SlimSAM（Xenova） | 同上 | 未取得 | 質・速さの根拠を読めず | Apache-2.0（HF タグ）[^slim] | 同左 | 保留（transformers.js 用） |
| SAM 3 / 3.1 | 文章・点・箱で指す | 画像エンコーダ単体 1,858,609,604 B・全体 約 3.6 GB【確認】[^s3b] | ORT CPU でエンコード 6,563 ms（i9-12900K）。第三者のブログが引く repo のベンチ[^s3b] | SAM License（独自・2025-11-19。OSS の標準的な許諾ではない）【確認】[^s3l] | 同左 | **不採用**（将来欄）。重い・CPU で数秒・独自ライセンス（再配布時の契約文の添付・リバースエンジニアリング禁止・貿易管理の条項。商用の明示禁止は読んだ限り無いが法務確認が要る）。アニメ人物で髪・ズボンの欠落・重なりの報告[^seeth] |

Meta の速度表（91.2 FPS など）は A100・動画・torch の数字で、CPU には使えない[^samr]。

### アニメ・イラスト絵での質（読めた範囲）

- SAM（初代）はアニメ・マンガで長い髪・服飾など繊細な輪郭が不正確・線画は一般化しない（CartoonSegmentation の論文）[^cartp]。マンガの線画では顔と背景などを併合しがち（東大の論文）[^manga]。
- SAM ViT-B はアニメの手に不安定。デコーダだけ微調整する取り組みがあり、良い箱があれば IoU 0.89・自動の箱だと 0.72（個人のモデルカード）[^hand]。
- **SAM 2 / 2.1 をアニメ絵で測った資料は見つからなかった【未確認】**。自前の画像で試すしかない。
- 含意: クリックで指し、箱と複数クリックで補い、手で直す設計は妥当。

## 実装に要る仕様（onnx-community 系。コードは `segment.py` の `IO_TABLE` に 1 か所）

**Small の入出力の名前は 2026-12-19 に実機の `get_inputs()`・`get_outputs()` で確かめ、`IO_TABLE` のとおりだった。**

- エンコーダの入力 `pixel_values` float32 [1,3,1024,1024]。**縦横比を保たず** 1024×1024 に引き伸ばし（bilinear）・RGB を /255・平均 (0.485, 0.456, 0.406)・標準偏差 (0.229, 0.224, 0.225)【確認】[^pre][^gumka]。
- エンコーダの出力 `image_embeddings.0` [1,32,256,256]・`.1` [1,64,128,128]・`.2` [1,256,64,64]【確認】[^img][^gumka]。1 枚 約 17 MB。
- デコーダの入力: 上の 3 つ + `input_points` float32 [1,1,N,2]（**1024 座標**）・`input_labels` int64 [1,1,N]（1 = 含める・0 = 除く）・`input_boxes` float32 [1,B,4]（B は 0 可。箱は (x1,y1,x2,y2) を 1024 座標へ）【確認】[^gumka][^webai]。
- デコーダの出力: `pred_masks` [1,1,3,256,256]（ロジット・> 0 が選択）・`iou_scores` [1,1,3]・`object_score_logits` [1,1,1]【確認】[^img][^gumka]。3 候補。
- マスクの戻し方: 256×256 のロジットを元の大きさへ bilinear で伸ばす（cstr 版 README の記述[^cstr]。onnx-community 版も同じ SAM 2 の仕様と見なせるが、この点の明記は**未読（未確認）**）。サーバは `sigmoid × 255` で返し縁をなめらかに残す。
- 座標: 画素 (x, y) → (x·1024/W, y·1024/H)。引き伸ばしなので余白は考えなくてよい【確認】[^cstr]。
- 候補の選び方: **点でも箱でも自信（iou）が一番高い物**【実機で確認】。当初は「点 2 つ以上か箱は 0 番目」にしていたが、実機の ONNX では 0 番目が「1 つだけ返す」用の枝で、箱では自信 0.36・頭の中の顔の点すら入らなかった（1 番目が 0.81〜0.83 で頭全体・2 番目は上半身まで広がる）。
- 候補の番号（Phase 8・`choice`）: `POST /api/segment/predict` の答え（`X-Assetmaker-Info`）は `choices`（選べる数 = デコーダが返した候補のうち、予測 IoU が `MIN_CHOICE_SCORE = 0.25` 以上の物と自信が最大の物の数。Small は最大 3）と `choice`（選んだ番号）を持つ。**番号は面積（ロジット > 0 の画素数）の小さい順**に 0..choices−1 を振り直した物で、デコーダの出力の並びとは別（`SegmentRunner.area_order`。同じ面積は元の並びのまま）。**自信の低い候補は外す**: 予測 IoU が 0.25 未満の候補は候補に入れない（`segment.py` の `MIN_CHOICE_SCORE`・0.25 ちょうどは残す）。ただし自信が最大の候補は、全部が 0.25 未満でも必ず 1 つ残す。番号と範囲（`choice`・`choices`）は外した後で数える。実測（熊の顔 1 クリック・640²）は 8,249 画素（自信 0.77）／11,903（0.89・既定）／126,256（0.08・絵全体に散ったごみ）で、3 つ目が外れて `choices` は 2。箱で囲んだ場合は 0.42／0.83／0.69 でどれも残り 3 のまま。900² の熊でも点によって 1〜3 に変わる（鼻先の 1 クリックは 1・顔の中ほどは 3）。同じ入力なら毎回同じ番号。依頼の `choice` が省略・null なら今までどおり自信が最大の候補を採り、その番号を `choice` に返す。整数でない・範囲の外は 422（`bad_params`）。画面は「狭く」（−1）「広く」（+1）で同じ点・箱のまま番号を替える（キー `[` `]`・端では押せない・`choices` が 1 なら出さない・点か箱を足すと null に戻る）。自動の候補（`/api/segment/auto`）は今までどおり自信が最大の候補を使う。
- 点を足す運用: 同じデコーダを点を増やして再実行（エンコーダは画像ごとに 1 回で保存）。gumka も同方式【確認】[^gumka]。
- 前回マスクの再投入（`mask_input`）は onnx-community 版の入力に見当たらない。要るなら samexporter 系（`mask_input`・`has_mask_input`）の別契約になる[^samx]。
- 箱だけのとき、点は **0 個**（`input_points` [1,1,0,2]・`input_labels` [1,1,0]）で渡す【実機で確認】。−1 の 1 点で埋めると通りはするが自信が下がる（箱だけの 1 番目 0.81 → 0 個で 0.83。ラベル −10 は 0.83・0 は 0.84 と同程度）。箱の入口が無い別系統のモデルで点も無いときだけ −1 の 1 点で埋める（`BOX_ONLY_PAD_LABEL`）。箱は 1024 座標の画素（x1,y1,x2,y2）。0〜1 に正規化して渡すと全部外れる（自信 0.0）。箱を角 2 点（ラベル 2・3）で渡すのと、`input_boxes` で渡すのは同じ結果。
- 別系統（samexporter・cstr）は入出力の名前が違う（`image`・`high_res_feats_0/1`・`image_embed`・`point_coords`・`point_labels`・`mask_input`…）。`IO_TABLE` に別名として入れてあり、箱の入口が無いモデルは角 2 点（ラベル 2・3）で代用する。主は onnx-community。

## 顔・頭の検出（deepghs）: 今は入れない

候補: deepghs の `head_detect_v2.0_s`（44,585,386 B）・`face_detect_v1.4_s`（44,583,229 B）。ONNX。HF 上の表記は MIT（F1 は face で 0.95・閾値 0.307。head の数字は未読）[^dh]。出力は箱だけで、SAM の箱の入力に渡せば「頭」「顔」の初期マスクを作れる。合計 89,168,615 B。
**入れない理由**: 学習が YOLOv8 で、Ultralytics の AGPL-3.0 の扱い（重みに及ぶか）が**はっきりしない（未確認）**。HF の表記は MIT だが、Ultralytics のライセンス文書は今回読んでいない。ライセンスがはっきりするまで、部位の名前を自動で付ける機能は作らない（契約 §1）。ultralytics 本体のコードも入れない。
関連で避ける物: deepghs の `eye_detect`（OpenRAIL・同じ YOLO の懸念）[^dh]・torch 必須の物（See-through 本体・hysts/anime-face-detector・CartoonSegmentation）・写真学習の DWPose（アニメでの精度が未確認・合計 351 MB）。
将来欄: See-through（SIGGRAPH 2026。最大 23 レイヤーの PSD を出す。コード Apache-2.0。重みは SDXL 由来の OpenRAIL 系の利用制限を継承。CUDA 必須・bf16 で 12〜16 GB VRAM）[^see]。Oracle と GPU を取り合うので今は対象外。

## 実測（2026-12-19・SAM 2.1 Hiera-Small fp32）

条件: Intel Core i7-14700F（20 コア・28 スレッド。`segment_threads` 既定 = 半分の 14）・Windows 11・onnxruntime CPUExecutionProvider・絵は `tests/fixtures/restore/full-w-cugan2.png`（640×640・白地のクマ）。Oracle・本番の AI サーバ（5181・5183）が同時に動いている状態で、各 3 回の中央値（ばらつきが大きい。範囲も併記）。再現は `uv run pytest -q -m real tests/test_real_segment.py -s`。

| 項目 | 値 | 備考 |
|---|---|---|
| エンコード（Small・初回のモデル読み込みを含む） | 2.4 秒 | うちモデルの読み込み 0.78 秒 |
| エンコード（Small・2 回目以降） | 1.66 秒（範囲 1.31〜2.64） | 試験の 1 回目は 2.3〜2.5 秒 |
| 1 クリック（Small・デコーダ + 拡大 + PNG） | 0.031 秒（範囲 0.031〜0.157） | 最初の 1 回だけ遅い。HTTP 越しの試験では 0.08〜0.11 秒 |
| 箱（同上） | 0.047 秒（範囲 0.032〜0.218） | |
| 自動の候補（Small・格子 12 点・max 12） | 4.05 秒（範囲 3.6〜4.1） | 9 個 |
| エンコード・1 クリック（Tiny） | 未測定 | 重みを入れていない |
| 入出力の名前は対応表のとおりだったか | **そのとおり** | 入力 `input_points` [B,1,N,2]・`input_labels` [B,1,N] int64・`input_boxes` [B,nb,4]・`image_embeddings.0/1/2`。出力 `pred_masks`・`iou_scores`（3 候補）・`object_score_logits`。エンコーダ `pixel_values` → `image_embeddings.0/1/2`（[32,256,256]・[64,128,128]・[256,64,64]）。`IO_TABLE` の変更なし |
| 候補の番号（`choice`・2026-12-19 追記） | 面積の小さい順。**3 候補・Small の実機では面積の順と出力の順が同じ**（顔・箱・耳で確認） | 顔の 1 クリック（640×640 の (350, 295)）: 面積 8,249 / 11,903 / 126,256（自信 0.77 / 0.89 / 0.08）→ 既定は 1 番（0.89）。箱（頭）: 6,306 / 52,194 / 65,603（自信 0.42 / 0.83 / 0.69）→ 既定は 1 番。耳の 1 クリック: 1,635 / 2,150 / 125,617（自信 0.79 / 0.97 / 0.02）。**顔・耳の 1 クリックの一番広い候補は絵の 30% 前後を取る大きな面で、自信がごく低い（0.02〜0.08）**。画面の「広く」はそこまで届く。900×900 の `bear.png` の顔の 1 クリック（(492, 415)）は 21,546 / 143,478 / 252,241 画素で、既定が一番狭い面だった |
| 候補の選び方 | **点でも箱でも自信が最大**に変更 | 「点 2 つ以上か箱 = 0 番目」は実機で外れた（上の候補の選び方） |
| 箱だけ | 点 0 個で渡す（−1 の 1 点埋めは自信が下がるので止めた） | 頭の箱: 自信 0.83・顔 238・耳 228・服 5・四隅 0 |
| 箱 + 点 / 箱 + 負の点 | 通る | 箱 + 顔の正の点 0.86。箱 + 顔の負の点: 顔 71（除かれる）・額 228（残る） |
| 負の点 | 通る（弱点あり） | 顔 + 服の負の点: 服 0・耳 1。服の正の点 + 顔の負の点は顔 165 で除けなかった（SAM の一般的な弱さ。大きな物に小さな負の点は効きにくい） |
| 自動の候補の並び | 意図どおり | 生の面積の大きい順（371,225・273,399・127,386・28,670…）に番号 1..N を振り、大きい物から塗るので小さい物が上に残る。1 番は絵の 91% を覆う「ほぼ全面」の候補で、2 番（背景）に塗りつぶされて 1,727 画素しか残らなかったため、`_drop_hidden`（見える面積が元の 5% 未満の候補を落とす）で落とす。今の返り値は 8 個で見える面積は [269403, 69703, 28670, 12857, 10520, 4665, 3569, 2196]（`-m real` の `test_real_auto_candidates_stay_visible`） |
| 「候補を出す」で背景に取られた候補を落とす（Phase 8・画面側） | AI の番号の絵 → 候補にしたあと、**平らな背景を除いた残りが、その候補の元の面の 5% 未満か、絵全体の 0.05% 未満なら落として番号を詰める**（`dropBackgroundCandidates`・`handler` の `candidates`）。背景そのものを取った候補は、背景を除くと眼鏡の白いレンズなどの数画素しか残らず「候補 1　<1%」になっていた | `bear.png`（900×900・被写体 262,685 画素）: 前 7 個（元の面積 533,426・161,441・56,889・21,437・9,244・7,284・4,393／平らな背景を除いた残り **8**・158,205・56,858・21,437・9,244・7,284・4,393）→ 後 **6 個**（背景の候補 1 つだけ落ちた。ほかの 6 つは面積・残りとも変わらず・割合は 60%・22%・8%・4%・3%・2%）。`full-w-cugan2.png`（640×640）: 前 8 個（元 269,403／残 4 の背景を含む）→ 後 7 個 |

箱・点・候補の PNG は実測の作業用（コミットしない）。

## 未確認・要注意の点（まとめ）

1. SAM 2 / 2.1 のアニメ絵での質の資料: 見つからず。自前の画像での比較が要る。
2. CPU の速さ: Small は 1 機械（i7-14700F）で実測済み。Tiny・低スペック機・大きい絵（長辺 4000 など）は未測定。
3. （解決）Small の入出力の名前は実機で確認済み。
4. deepghs の YOLOv8 の重みと Ultralytics の AGPL の関係。
5. 学習データ（SA-1B・SA-V）の再利用条件は未読。
6. onnx-community 版でのマスクの拡大方法（bilinear → > 0）は cstr 版の記述からの類推。
7. HQ-SAM・EfficientSAM の ONNX の契約・MobileSAM の最長辺リサイズ規則は未調査。

[^samr]: https://raw.githubusercontent.com/facebookresearch/sam2/main/README.md （Apache-2.0・モデルの表・速度は A100・動画・torch）。LICENSE は同 repo。
[^onx]: https://huggingface.co/onnx-community/sam2.1-hiera-small-ONNX （Apache-2.0 のタグ）。
[^tree]: https://huggingface.co/api/models/onnx-community/sam2.1-hiera-small-ONNX/tree/main?recursive=true ・ …/sam2.1-hiera-tiny-ONNX/tree/main?recursive=true ・ …/sam2.1-hiera-base-plus-ONNX/tree/main?recursive=true （ファイルのバイト数と sha256）。
[^img]: https://huggingface.co/imagingforgood/sam2.1-hiera-tiny-onnx （Tiny の 4 ファイルのコピー・入出力の名前と形）。
[^nrl]: https://huggingface.co/nrl-ai/samexporter-onnx-models （README・raw/main/CHECKSUMS.sha256・raw/main/PROVENANCE.md）。
[^gumka]: https://huggingface.co/gumka/sam2.1-small-onnx （Small の ONNX の使い方・前処理・入出力・エンコード 約 2.5 秒と 1 クリック 約 0.1 秒の自己申告）。
[^lite]: https://github.com/pablopigue/sam2-lite （PyTorch・i7-13620H）。
[^jet]: https://github.com/Keval-P/jetson-segment-anything-trt （COCO の 1 点クリック mIoU）。
[^viet]: https://huggingface.co/api/models/vietanhdev/segment-anything-2-onnx-models/tree/main?recursive=true
[^vietb]: https://huggingface.co/api/models/vietanhdev/segment-anything-onnx-models/tree/main?recursive=true
[^acly]: https://huggingface.co/api/models/Acly/MobileSAM/tree/main?recursive=true （MIT・ONNX 3 ファイル）。
[^msl]: https://raw.githubusercontent.com/ChaoningZhang/MobileSAM/master/LICENSE
[^eff]: https://huggingface.co/spaces/yunyangx/EfficientSAM/tree/main
[^effl]: https://raw.githubusercontent.com/yformer/EfficientSAM/main/LICENSE
[^edge]: https://raw.githubusercontent.com/chongzhou96/EdgeSAM/master/LICENSE （S-Lab License 1.0・非商用）。
[^hq]: https://raw.githubusercontent.com/SysCV/sam-hq/main/LICENSE
[^slim]: https://huggingface.co/api/models/Xenova/slimsam-77-uniform
[^s3l]: https://huggingface.co/facebook/sam3/blob/main/LICENSE
[^s3b]: https://ai.satyajit.si/articles/sam3-onnx ・ https://huggingface.co/wkentaro/sam3-onnx-models-v0.7.0 ・ https://huggingface.co/KitsuMate/sam3-onnx
[^seeth]: https://dl.acm.org/doi/full/10.1145/3799902.3811209
[^cartp]: https://arxiv.org/html/2312.01943
[^manga]: https://arxiv.org/html/2509.09501
[^hand]: https://huggingface.co/Ov3rLoRd-MLEngineer/handsegnet-anime-sdxl
[^pre]: https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/commit/814a066640debee5a91e70aa401fb8e17e030503 （preprocessor_config: 1024×1024・bilinear・mean/std）。
[^webai]: https://webai.show/models/sam2-segmentation/ （箱の渡し方）。
[^cstr]: https://huggingface.co/cstr/sam2.1-hiera-tiny-ONNX （raw/main/README.md。個人の repo・別系統の入出力・マスクの戻し方・座標の変換）。
[^samx]: https://raw.githubusercontent.com/vietanhdev/samexporter/main/samexporter/sam2_onnx.py ・ …/prompts.py ・ …/export_sam2.py
[^dh]: https://huggingface.co/api/models/deepghs/anime_head_detection/tree/main/head_detect_v2.0_s ・ https://huggingface.co/api/models/deepghs/anime_face_detection/tree/main/face_detect_v1.4_s ・ https://huggingface.co/deepghs/anime_face_detection/raw/main/README.md ・ https://huggingface.co/api/models/deepghs/anime_eye_detection/tree/main/eye_detect_v1.0_s
[^see]: https://github.com/shitagaki-lab/see-through/ ・ https://huggingface.co/layerdifforg/seethroughv0.0.2_layerdiff3d ・ https://arxiv.org/abs/2602.03749
