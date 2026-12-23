# ほかの人の成果物の表示

アセットメーカーの中に取り込んだ物・決まりを借りた物と、別のプログラムとして呼び出す物の一覧です。
npm と Python の部品は、それぞれの `package.json`・`pyproject.toml` と、入れた部品の中の LICENSE を見てください。

## 決まりを借りた物（コードは写していません）

- **Anime2.5DRig**（852wa） — https://github.com/852wa/Anime2.5DRig — MIT License
  `src/see-through/names.ts` のレイヤー名の別名（`hairf`・`eye_close`・`mouth_open` など）を、このアプリの PSD が読めるように合わせました。
  `src/rig/face/warp.ts` の「頭のパーツ全部を 1 つのふくらみに乗せて回す」考え方も、`deformer.js` を参考にしました。

## 計算の考え方を借りて、書き直した物

- **LineFiller**（hepesu） — https://github.com/hepesu/LineFiller — MIT License
  `src/flat/segment.ts` の、線のすき間から漏れない塗り分け（trapped-ball fill・小さい面のまとめ・線の下まで広げる）。Python のコードは写さず、TypeScript で別の手順に書き直しました。違いは `docs/assetmaker/flat-contract.md` の 2 章。

  ```
  MIT License

  Copyright (c) 2018 HEPESU

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.
  ```

## 別のプログラムとして呼び出す物（同梱していません。使う人が自分で入れます）

- **See-through**（Jian Lin ほか・Shitagaki Lab） — https://github.com/shitagaki-lab/see-through — Apache License 2.0
  1 枚の絵の自動パーツ分け。`ai-server/tools/setup-see-through.ps1` が、版 `fc4440db` をそのまま（書き換えずに）取ります。
  モデル（`24yearsold/seethroughv0.0.2_layerdiff3d_nf4`・`24yearsold/seethroughv0.0.1_marigold_nf4`）は OpenRAIL++。使い方の制限つきの条件です。
- **Ollama**・**AivisSpeech Engine** — パーツ分けの間だけ、この PC で動いている物に「モデルを GPU から下ろす・載せ直す」を頼みます。
