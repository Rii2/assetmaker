// アセメを Claude から使うための口（MCP の stdio サーバ）。入れ方は tools/mcp/README.md。
//
//   node --experimental-strip-types tools/mcp/server.ts --folder <使ってよいフォルダ> [--folder …] [--ai http://127.0.0.1:5181]
import { createFolders, FolderError } from './folders.ts';
import { serve } from './rpc.ts';
import { createTools } from './tools.ts';

// 標準出力は Claude との通信だけに使う。ほかの文は、全部こちらへ
console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);

const given: string[] = []; let ai = process.env.ASSETMAKER_AI_URL || 'http://127.0.0.1:5181'; const argv = process.argv.slice(2);
try {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--folder' && argv[i + 1]) given.push(argv[++i]); else if (argv[i] === '--ai' && argv[i + 1]) ai = argv[++i];
    else throw new FolderError(`知らない引数: ${argv[i]}（--folder <使ってよいフォルダ> と --ai <AI サーバ> だけです）`);
  }
  const folders = createFolders(given);
  const tools = createTools({ folders, aiUrl: ai });
  console.error(`アセメの口を開きました。使うフォルダ: ${folders.roots.join('、')}`);
  await serve(tools, {
    name: 'assetmaker', title: 'アセットメーカー', version: '1.0.0',
    instructions: `絵の切り抜き・復元・減色・ベクター化・キャラクターの書き出し・納品の検品をします。読み書きは ${folders.roots.join('、')} の中だけです。元のファイルは変えず、上書きもしません。まず look_folder で中を見てください。絵が Claude に渡るのは view_image を使ったときだけです。書き出した後は、書き出し先をユーザーに伝えてください。`,
  }, process.stdin, process.stdout);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
process.exit(0);
