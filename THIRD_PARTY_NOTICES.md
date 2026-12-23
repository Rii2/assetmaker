# ほかの人の成果物の表示

アセットメーカーの中に取り込んだ物・決まりを借りた物と、別のプログラムとして呼び出す物の一覧です。
npm と Python の部品は、それぞれの `package.json`・`pyproject.toml` と、入れた部品の中の LICENSE を見てください。

## 決まりを借りた物（コードは写していません）

- **Anime2.5DRig**（852wa） — https://github.com/852wa/Anime2.5DRig — MIT License
  `src/see-through/names.ts` のレイヤー名の別名（`hairf`・`eye_close`・`mouth_open` など）を、このアプリの PSD が読めるように合わせました。
  `src/rig/face/warp.ts` の「頭のパーツ全部を 1 つのふくらみに乗せて回す」考え方も、`deformer.js` を参考にしました。

## 別のプログラムとして呼び出す物（同梱していません。使う人が自分で入れます）

- **See-through**（Jian Lin ほか・Shitagaki Lab） — https://github.com/shitagaki-lab/see-through — Apache License 2.0
  1 枚の絵の自動パーツ分け。`ai-server/tools/setup-see-through.ps1` が、版 `fc4440db` をそのまま（書き換えずに）取ります。
  モデル（`24yearsold/seethroughv0.0.2_layerdiff3d_nf4`・`24yearsold/seethroughv0.0.1_marigold_nf4`）は OpenRAIL++。使い方の制限つきの条件です。
- **Ollama**・**AivisSpeech Engine** — パーツ分けの間だけ、この PC で動いている物に「モデルを GPU から下ろす・載せ直す」を頼みます。
