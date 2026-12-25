// この PC のフォルダに置いたキャラクター（.amchar）を、`vite dev` / `vite preview` から配る口。`vite build` では何もしない。
//
//   置き場: 環境変数 ASSETMAKER_CHARACTERS のフォルダ。無ければ repo の直下の my-characters/（git に入れない。勝手に作らない）
//   GET /my-characters/index.json … { items: [{ name, file, size, mtime, thumb }] }
//   GET /my-characters/<名前>     … 一覧に出ている .amchar と、そのサムネイル（同じ名前の .png / .webp）だけ
//
// 出してよい名前は、道を組み立てる前に「readdir した一覧と同じか」で決める（.. や区切りや絶対の道は、一覧に無いので出ない）。
// 一覧に入るのはフォルダ直下の普通のファイルだけ（下のフォルダ・シンボリックリンクは入らない）。
import { open, readdir, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';

export const MY_CHARACTERS_MAX = 200;
export interface MyCharacter { name: string; file: string; size: number; mtime: number; thumb: string | null }

const PREFIX = '/my-characters/';
/** DNS の付け替えで、よそのページから読まれないように、この PC の名前で呼ばれた時だけ返す。 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;
const TYPES: Record<string, string> = { amchar: 'application/octet-stream', png: 'image/png', webp: 'image/webp' };

export const myCharactersDir = (): string =>
  process.env.ASSETMAKER_CHARACTERS ? resolve(process.env.ASSETMAKER_CHARACTERS) : fileURLToPath(new URL('./my-characters/', import.meta.url));

/** 一覧（日本語の並びで、200 件まで）。フォルダが無い・読めない時は空。 */
export async function listMyCharacters(dir: string): Promise<MyCharacter[]> {
  const files = await readdir(dir, { withFileTypes: true }).then((l) => l.filter((e) => e.isFile()).map((e) => e.name), () => [] as string[]);
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const order = new Intl.Collator('ja', { numeric: true });
  const picked = files.filter((f) => /.\.amchar$/i.test(f))
    .map((file) => ({ file, name: file.slice(0, -'.amchar'.length) }))
    .sort((a, b) => order.compare(a.name, b.name))
    .slice(0, MY_CHARACTERS_MAX);
  const items = await Promise.all(picked.map(async ({ file, name }) => {
    const s = await stat(join(dir, file)).catch(() => null);
    const thumb = byLower.get(`${name}.png`.toLowerCase()) ?? byLower.get(`${name}.webp`.toLowerCase()) ?? null;
    return s && { name, file, size: s.size, mtime: Math.round(s.mtimeMs), thumb };
  }));
  return items.filter((i): i is MyCharacter => i !== null);
}

function reply(res: ServerResponse, status: number, body = '', type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, {
    'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
  });
  res.end(body);
}

async function serve(rest: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!LOCAL_HOST.test(req.headers.host ?? '')) return reply(res, 403);
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405);
  let name: string;
  try { name = decodeURIComponent(rest); } catch { return reply(res, 400); }
  const dir = myCharactersDir();
  const items = await listMyCharacters(dir);
  if (name === 'index.json') return reply(res, 200, JSON.stringify({ items }), 'application/json; charset=utf-8');
  if (!items.some((i) => i.file === name || i.thumb === name)) return reply(res, 404);
  // 開いてから大きさを見る（長さと中身が食い違わないように）。開けない物は、無い物と同じ
  const fh = await open(join(dir, name), 'r').catch(() => null);
  if (!fh) return reply(res, 404);
  const s = await fh.stat().catch(() => null);
  if (!s?.isFile()) { await fh.close(); return reply(res, 404); }
  res.writeHead(200, {
    'Content-Type': TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()], 'Content-Length': s.size,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD' || s.size === 0) { await fh.close(); res.end(); return; }
  // 途中で読めなくなったら、pipeline が接続を切る（サーバは落ちない）
  pipeline(fh.createReadStream({ end: s.size - 1 }), res, () => {});
}

const handle: Connect.NextHandleFunction = (req, res, next) => {
  const path = (req.url ?? '').split(/[?#]/)[0];
  if (!path.toLowerCase().startsWith(PREFIX)) return next();
  serve(path.slice(PREFIX.length), req, res).catch(() => { if (res.headersSent) res.destroy(); else reply(res, 500); });
};

export function myCharacters(): Plugin {
  // vite の CORS の層より前に置く（後ろだと、許しのヘッダが付き、OPTIONS も先に 204 で返されてしまう）
  const mount = (server: { middlewares: Connect.Server }): void => { server.middlewares.stack.unshift({ route: '', handle }); };
  return {
    name: 'assetmaker-my-characters',
    apply: (_config, env) => env.command === 'serve' || (env as { isPreview?: boolean }).isPreview === true,
    configureServer: mount,
    configurePreviewServer: mount,
  };
}
