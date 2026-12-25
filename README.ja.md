# アセットメーカー (Asset Maker)

1 枚のイラストを、ゲームに使える素材や動くキャラクターにする道具です。ブラウザで動きます。

[English](README.md) | **日本語**

![30 秒の紹介: 背景を消す・SVG にする・色を減らす・PSD に骨を入れて書き出す](docs/media/assetmaker-intro.webp)

[動画（MP4・30 秒）](docs/media/assetmaker-intro.mp4) · [アプリを開く](https://rii2.github.io/assetmaker/)

## ブラウザだけでできること

サーバも登録も要りません。

- **開く:** PNG・JPEG・WebP・TIFF・レイヤー分けの PSD など（ImageMagick の WebAssembly 版）
- **単色の背景を消す**・線画を取り出して下塗りする
- **拡大する**・**色を減らす**・**ベクターにする**（SVG・PDF・EPS・DXF）
- **レイヤーとパーツ:** PSD のレイヤーを個別に加工する。1 枚の絵を、色の面・ブラシ・囲みで名前つきのパーツに分ける
- **キャラを動かす:** PSD のレイヤー名（`顔`・`目_左`・`arm_R` など）から骨を合わせ、動きを選んで、GIF・APNG・MP4・スプライトシート・Godot や Web ゲーム向け・PSD に書き出す
- **短い動画を作る:** キャラ・セリフ・カットを並べて MP4 にする
- **光を当てる**・ノーマルマップを作る
- **まとめて処理する**
- **納品の前に検品する:** 自分で決めた決まり（大きさ・形式・透過・名前・解像度）と比べて、合わない所と直し方を出し、直した写しを保存する。元のファイルは変えない
- **AI を使った記録:** アプリの中で AI を使った工程を覚えて、申告の 1 枚にできる

## 手元の AI サーバが要ること

[`ai-server/`](ai-server/README.md) の小さな Python サーバを、自分の PC で動かします（開発は Windows）。

- 高品質の復元・拡大（Real-CUGAN・Real-ESRGAN）
- AI の切り抜き（ISNet）
- クリックでパーツを選ぶ（SAM 2.1）
- 1 枚の絵をまとめてパーツのレイヤーに分ける（See-through・GPU が要る）

ほかに、GPU や追加のソフトが要る機能（描き足し・中割り・セリフの声・ComfyUI）があります。[`ai-server/README.md`](ai-server/README.md) を見てください。

エンジンとモデルは**同梱していません**。`ai-server/config.default.toml` の場所は作者の PC の物なので、`ai-server/config.local.toml` で自分の場所に書き換えてください。

サーバが受け付けるのは `localhost` / `127.0.0.1` の 5173・5180 番で開いた画面だけです。AI を使うときは手元で動かしてください。

## 手元で動かす

[Node.js](https://nodejs.org/) 22.12 以上が要ります（CI は 24）。

```bash
git clone https://github.com/Rii2/assetmaker.git
cd assetmaker
npm ci
npm run dev
```

<http://localhost:5173> を開きます。

AI サーバ（任意。[uv](https://docs.astral.sh/uv/) と Python 3.12）:

```bash
cd ai-server
uv sync
uv run python -m assetmaker_ai setup --download   # Real-CUGAN を取得（sha256 を確認）
cd ..
npm run dev
```

Windows では `npm run dev` がサーバも起こします。ほかの OS では、別の端末で `ai-server/` に入り `uv run python -m assetmaker_ai serve` を実行します。

## この PC のキャラクター

保存したキャラクター（`.amchar`）をフォルダに置くと、`npm run dev` / `npm run preview` で開いた画面の「キャラクター」① 素体に「この PC のキャラクター」が出て、1 回押すだけで開けます。

- 置き場は repo の直下の `my-characters/`（自分で作ります）。別の場所にするときは、環境変数 `ASSETMAKER_CHARACTERS` にフォルダを指定して起こします。
- 出るのはフォルダ直下の `.amchar` だけ（200 件まで・名前順）。同じ名前の `.png` か `.webp` を横に置くと、札の絵になります。
- 出るのは `localhost` / `127.0.0.1` / `[::1]` で開いた時だけです。公開ページ（`npm run build` の `dist/`）には出ません。
- `my-characters/` は `.gitignore` に入っていて、絵は git に入りません。

## Claude Code から頼む

[`tools/mcp/`](tools/mcp/README.md) は手元で動く小さな MCP サーバです。フォルダの絵の切り抜き・復元・減色・ベクター化・書き出し・検品を、一括の画面と同じ計算で Claude Code に頼めます。読み書きは自分で決めたフォルダの中だけです。Node.js 22.6 以上が要り、AI の工程には AI サーバも要ります。

## プライバシー

- ブラウザで行う処理は、画像が端末の外に出ません。解析タグも、画像の送り先もありません。
- 手元で動かしたときは、アプリは `http://127.0.0.1:5181` の AI サーバを探します。公開ページでは、AI の要る操作（または下の AI の状態の札）を押すまで探しません。押すと、ブラウザが「ローカル ネットワークへのアクセス」の許可を聞くことがあります。断っても、ブラウザだけの道具は使えます。
- AI サーバを動かすと、画像は同じ PC の中のサーバ（機能によっては ComfyUI や声のエンジン）に渡ります。モデルを取りに行くのは、用意の手順を実行するか「入れる」を押したときだけです。自分で足した ComfyUI のワークフローは、その部品しだいです。
- Claude Code の口を使う場合、`view_image` を使ったとき（または Claude Code が自分でファイルを開いたとき）は、その絵が Claude に渡ります。ほかの道具が返すのは、ファイル名・大きさ・検品の結果などの文字です。
- 作りかけと設定はブラウザの保存領域に入ります。
- 公開ページは GitHub Pages が配ります（ふつうのページ要求は GitHub に届きます）。

## 開発

```bash
npm test          # ベクター化の精度の試験
npm run test:all  # 単体の試験を全部
npm run build     # 型の検査とビルド
npm run e2e       # 画面の通し（Windows と Edge・約 50 分）
```

## 元の作品と使用条件

アセットメーカーは、[Azwad Wakif Rajin](https://github.com/WakifRajin) さんの [**Vectorize**](https://github.com/WakifRajin/vectorize) を元にしています。ベクター化の仕組みと編集画面の出発点です。

コードは [MIT License](LICENSE) です。

| 部品 | 条件 |
| --- | --- |
| [ImageMagick](https://imagemagick.org/)（[`@imagemagick/magick-wasm`](https://github.com/dlemstra/magick-wasm)。ほかの部品も入っていて、一部は LGPL） | Apache-2.0 ほか |
| [TensorFlow.js](https://github.com/tensorflow/tfjs) | Apache-2.0 |
| [UpscalerJS](https://github.com/thekevinscott/UpscalerJS) と ESRGAN-slim のモデル（`public/models`） | MIT |
| [ag-psd](https://github.com/Agamnentzar/ag-psd) | MIT |
| [d3-hierarchy](https://github.com/d3/d3-hierarchy) | ISC |

AI サーバのモデルは別に入れる物で、それぞれの条件があります。借りた考え方と呼び出す外のプログラムは [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) にあります。

紹介動画のキャラクターは、この紹介のために図形で描いた物です。
