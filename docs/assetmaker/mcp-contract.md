# Claude から使う口（tools/mcp）の約束ごと

入れ方は `tools/mcp/README.md`。試験は `tests/mcp.test.ts`（本物のサーバを別のプロセスで動かす）と、画面との比べ `scripts/e2e-mcp.mjs`。

## §1 作り

- 標準入出力の MCP サーバ（`server.ts`・`rpc.ts`）。道具（tools）だけを持つ。受け答えの版は 2025-11-25 まで。その後の版を先に試す Claude には、知らない頼みとして `-32601` を返し、`initialize` からの受け答えに切り替えてもらう。
- 新しい npm の部品は足していない。絵の読み書きは、もともと入っている `sharp`。
- 計算は画面と同じ物を呼ぶ: 一括 = `src/batch/worker-ops.ts`（画面の worker と共用）・`executors.ts`・`runner.ts`、キャラクター = `src/rig/handler.ts`・`rig-runner.ts`、検品 = `src/delivery/`。**道具の中に、別の計算を書かない。**
- 重い計算は別のスレッド（`threads.ts`）。頼みは 1 つずつ順にさばく。標準出力には JSON だけを流す。

## §2 ファイル

- `--folder` で決めたフォルダの中だけを読み書きする。頼まれた場所は、読む・書くたびに本当の場所（リンクをたどった先）にしてから比べる。
- 一覧は、リンク・名前が「.」で始まる物・`node_modules`・前の書き出し（「アセメ書き出し」で始まるフォルダ）を見ない。
- 消す・動かす・名前を変える道具は作らない。書くときは「新しく作るときだけ」の印（`wx`）で開くので、間にほかの物ができていても上書きしない。
- 書き出し先を言われなければ「入力のフォルダ/アセメ書き出し」。名前の付け方と「(2)」は、一括の画面のフォルダ保存と同じ（`createFolderSink`・`createUnitFolder`）。

## §3 道具

`look_folder`・`cut_out`・`restore`・`reduce_colors`・`vectorize`・`run_workflow`・`export_characters`・`check_delivery`・`view_image`。

- 絵を Claude に返すのは `view_image` だけ。ほかは文字と数だけを返す。
- AI サーバの場所は `http://127.0.0.1:番号` だけを受ける。サーバを起こすことはしない。
- 動画（mp4・webm）はブラウザの機能が要るので作らない。
- うまくいかない頼みは、`isError` をつけて、次に何をすればよいかを文で返す。

## §4 画面と同じ結果

- 画面は canvas を通るので、半透明の画素の色が少し丸まる。口も同じ丸めを掛ける（`codec.ts` の `throughCanvas`）。
- PNG・JPG・WebP・PSD の 5 枚で、縁の色の切り抜きと「減色 → ベクター化」を比べ、PNG は 1 画素も、SVG は 1 バイトも違わなかった。JPG は開く部品が画面と別なので、色が数段だけ違う絵があるかもしれない（通しの確認でも、JPG だけは 3 段までの差を許している）。レイヤー分けの PSD は、線の縁のなめらかさが少し違う（描く部品が違う）。
