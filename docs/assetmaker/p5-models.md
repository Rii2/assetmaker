# Phase 5: 背景除去モデルの比較と採否

2026-12-18 調べ。公式のリポジトリ・LICENSE・モデルカードを実際に開いて確かめた事実だけを書く（URL は各行）。
確かめられなかった所は「未確認」。法的助言ではない。商用で配る前は、最後の「未確認」の所を人が確かめること。

## 採用: isnet-anime（`/api/matte`）

理由: ①この機械に重みが既にある（`D:/AI/models/rembg/models/isnet-anime/isnet-anime.onnx`・176,069,933 バイト。取りに行かない）。
②Oracle の別の機能で使用中で、動くと分かっている。③アニメ・イラストの人物に特化。④onnxruntime の CPU で 1024×1024 が約 0.8 秒（実測・下）。
⑤コードも重みも Apache-2.0 と宣言されている。BiRefNet・SAM 2 は入れない（重い・GPU 前提・用途が違う）。

## 比較表

| 候補 | 用途 | 重みの大きさ | 速さの目安 | コードのライセンス | 重みのライセンス（学習データの条件） | 採否と理由 |
|---|---|---|---|---|---|---|
| rembg `u2net` | 汎用の顕著物体の切り抜き | 175,997,641 B（176.0MB）[^rel] | 未測定（この機械の CPU では測っていない） | rembg: MIT[^rl]。U²-Net: Apache-2.0[^u2l] | 公式 README は重み u2net.pth を 176.3MB と記載[^u2r]。重みのライセンスと学習データの条件は **未確認**（コードの Apache-2.0 とは別に確かめていない） | 不採用。汎用で、アニメ特化の重みが既にあるため。rembg README は古い系（u2net 等）は「ふちが固くブロック状になりやすい」と書く[^rr]。この機械での比較の実測はしていない |
| rembg `isnet-general-use` | 汎用（ISNet） | 178,648,008 B（178.6MB）[^rel] | 未測定 | rembg: MIT[^rl]。DIS: Apache-2.0（README「code and evaluation metric use Apache License 2.0」）[^disr][^disl] | 重みのライセンスの記載は README に無し＝**未確認**。DIS5K データは別の利用規約（PDF）があり、**中身は未確認**。この重みが何で学習されたかも README に記載なし（「NOT DIS V2.0」とだけ）=**未確認** | 不採用。アニメ特化の重みがあるため。汎用の切り抜きが要るなら次点 |
| rembg `isnet-anime`（= SkyTNT/anime-segmentation の `isnetis.onnx`） | アニメのキャラクターの切り抜き | 176,069,933 B（176.1MB）。この機械の実ファイルと同じ | **実測: 1024×1024 の推論で CPU（14 スレッド）約 0.8 秒**（1300²・640²・4000² とも同程度。初回はセッション作成で約 +0.55 秒） | rembg: MIT[^rl]。SkyTNT/anime-segmentation: Apache-2.0[^skl] | Hugging Face のモデルカード `skytnt/anime-seg` が `license: apache-2.0` と宣言[^skhf]。**確かめた一致**: この機械の重みの sha256 が `skytnt/anime-seg` の `isnetis.onnx`（LFS の sha256 `f15622d8…6e99`）と同じ[^skapi]。学習データ: `skytnt/anime-segmentation` データセット（カードは `cc0-1.0` と宣言）[^skds]。ただしその中身は danbooru 由来の前景・AniSeg（Apache-2.0）[^anil]・character_bg_seg_data（bizarre-pose-estimator の配布物。リポジトリは AGPL-3.0）[^bpe] から作られたと README に書かれ、**個々の画像の権利と、元データの条件がこの重みに及ぶかは未確認**。rembg の README は「重みは自前のライセンスを持つ。商用の前に元を確かめよ」と注意[^rr] | **採用** |
| BiRefNet（`general` など） | 高精細の二値分割・背景除去・マット | HF の `model.safetensors` 444MB（`ZhengPeng7/BiRefNet`）[^bihf]。rembg の ONNX 版 `birefnet-general` は 972.7MB[^rel] | 公式 README: 1024×1024 で RTX 5090 上 15.3〜18.4 FPS（GPU の数字）[^bir]。CPU は **未測定** | MIT[^bil] | MIT（HF のモデルカードも `mit`）。README は「商用でも MIT を守れば可。学習データの規約には従わなくてよい（作者自身の見解・助言ではない）」と書く。学習データには非商用・研究のみの物が含まれると同じ箇所に記載[^bir] | 不採用。重い（約 1GB の ONNX）・GPU 前提で Oracle と VRAM を取り合う・アニメ特化ではない。将来、写真系の切り抜きが要るなら第一候補 |
| SAM 2 / 2.1 | 点・枠で指した物を切る対話式の分割（画像と動画） | 公式の表は「パラメータ数」: tiny 38.9M・small 46M・base+ 80.8M・large 224.4M（ファイルの大きさは **未確認**）[^samr] | 公式: A100 上の動画で tiny 91.2 FPS〜large 39.5 FPS（GPU・動画）[^samr]。CPU・画像 1 枚は **未測定** | Apache-2.0[^saml]。評価コード（sav_dataset）は BSD-3[^sav] | README「モデルのチェックポイント・デモ・学習コードは Apache-2.0」[^samr]。学習データ SA-V は CC BY 4.0[^sav] | 不採用（今回）。用途が「指して切る」で、全自動の背景除去ではない。契約で「SAM 2 の対話式の切り抜きはやらない」と決めた。比較だけ残す |

[^rel]: 重みの大きさ: https://api.github.com/repos/danielgatis/rembg/releases/tags/v0.0.0 の assets の size（u2net.onnx 175,997,641 / isnet-general-use.onnx 178,648,008 / isnet-anime.onnx 176,069,933 / BiRefNet-general-epoch_244.onnx 972.7MB）。
[^rl]: https://github.com/danielgatis/rembg/blob/main/LICENSE.txt （MIT License・Copyright (c) 2020 Daniel Gatis）。
[^rr]: https://github.com/danielgatis/rembg の README「Models」。isnet-anime の source は SkyTNT/anime-segmentation と記載。
[^u2l]: https://github.com/xuebinqin/U-2-Net/blob/master/LICENSE （Apache License 2.0）。
[^u2r]: https://github.com/xuebinqin/U-2-Net README（「U2-Net Results (176.3 MB)」・u2net.pth の項）。
[^disr]: https://github.com/xuebinqin/DIS README の License 節（コードと評価指標は Apache License 2.0・DIS5K のデータは別紙 DIS5K-Dataset-Terms-of-Use.pdf）。
[^disl]: https://github.com/xuebinqin/DIS/blob/main/LICENSE.md （Apache License 2.0）。
[^skl]: https://github.com/SkyTNT/anime-segmentation/blob/main/LICENSE （Apache License 2.0）。
[^skhf]: https://huggingface.co/skytnt/anime-seg （README のフロントマター `license: apache-2.0`。ファイル: isnetis.ckpt / isnetis.onnx / model.safetensors）。
[^skapi]: https://huggingface.co/api/models/skytnt/anime-seg?blobs=true （isnetis.onnx 176,069,933 B・lfs.sha256 f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99）。この機械の `isnet-anime.onnx` の sha256 を `sha256sum` で測って一致を確認（md5 も rembg が検証に使う `6f184e756bb3bd901c8849220a83e38e` と一致）。
[^skds]: https://huggingface.co/datasets/skytnt/anime-segmentation （カードの `license: cc0-1.0`。収集: 背景は character_bg_seg_data、前景は danbooru、imgs・masks は AniSeg と danbooru）。
[^anil]: https://github.com/jerryli27/AniSeg （GitHub の license 判定 Apache-2.0。README は図の分割データを「研究目的でのみ公開・自己責任で」と記載）。
[^bpe]: https://github.com/ShuhongChen/bizarre-pose-estimator （license.txt は GNU AGPL v3。README は character_bg_seg_data の前景は danbooru 由来で、NSFW が混じる可能性があり自己責任と記載）。
[^bil]: https://github.com/ZhengPeng7/BiRefNet/blob/main/LICENSE （MIT License・Copyright (c) 2024 ZhengPeng）。
[^bihf]: https://huggingface.co/ZhengPeng7/BiRefNet （API の cardData.license = mit・model.safetensors 約 444MB）。
[^bir]: https://github.com/ZhengPeng7/BiRefNet README（FPS・メモリの表記・「Commercial use of the released weights」の節・Model Zoo の学習データ一覧）。
[^saml]: https://github.com/facebookresearch/sam2/blob/main/LICENSE （Apache License 2.0）。
[^samr]: https://github.com/facebookresearch/sam2 README の「Model Description」と「License」。速度は A100・torch 2.5.1・CUDA 12.4 で測定と記載。
[^sav]: https://github.com/facebookresearch/sam2/blob/main/sav_dataset/README.md （データセット SA-V は CC BY 4.0・評価コードは BSD 3）。

## 実装の根拠（rembg との突き合わせ）

- 採った前処理・後処理は**配布元（SkyTNT）の実装**。確かめた URL:
  - https://github.com/SkyTNT/anime-segmentation/blob/main/inference.py（`get_mask`）
  - https://huggingface.co/spaces/skytnt/anime-remove-background/blob/main/app.py（`get_mask(img, s=1024)`・onnx の入力名 `img`）
  - https://github.com/SkyTNT/anime-segmentation/blob/main/export.py（入力名 `img`・出力名 `mask`・opset 11）と train.py の `forward`（`.sigmoid()` 済みを返す）
  手順: 255 で割るだけ・長辺を 1024 に縮めて余りを 0 で埋める（中央寄せ）・出力をそのまま 0..1 のマスクに・絵の部分を切り出して元の大きさへ（cv2.resize＝双一次）。
  この機械の onnx は入力 `img` が `[1,3,1024,1024]` 固定・出力 `mask` が `[1,1,1024,1024]`。
- rembg の isnet-anime（https://github.com/danielgatis/rembg/blob/main/rembg/sessions/dis_anime.py と base.py の `normalize`）は、つぶして 1024×1024・平均 (0.485,0.456,0.406) を引く・
  縮めた画像の**最大画素値**で割る・出力を最小最大で引き伸ばす。配布元と違う。
- 比較（正方形・縦長 800×1600・横長 1600×800・単色・グラデーション・ノイズ・画面いっぱい・暗い絵。数字は p5-srv のコミットメッセージと報告）:
  - 縦長・横長: 前景の割合は同じ（0.163）。つぶす方式でも見た目の差は出なかった（この 1 枚では「ゆがみで精度が落ちる」は再現せず）。
  - 被写体の無い絵: rembg 式は最小最大の引き伸ばしで小さな点が最大 223〜229 になる（平均 0.1〜0.4・前景 0%）。配布元式は最大 1〜2（実質ゼロ）。
  - 暗い絵（明るさ 25%）: 平均を引く＋255 で割る式は輪郭だけの幽霊のマスクになる（前景 2%・中間値 27%）。rembg 本物は最大値で割るので持ち直す（前景 32.6%）。配布元式は何もせず同じ 32.6%。
  - 縁: 配布元式のほうが中間値がやや多い（正方形 1.3% 対 0.6%）。双一次でマスクを戻すため縁が少し柔らかい。
  → 配布元式を採用。被写体が無い絵・暗い絵・縦横比で、rembg 式に頼る理由がない。
