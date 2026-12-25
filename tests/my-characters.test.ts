// 「この PC のキャラクター」の口（vite-my-characters.ts）の試験。本物の vite preview と vite dev を起こして、素の HTTP で叩く
// （fetch は道の .. を畳んでしまうので、node:http で書いたままの道を送る）。
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, preview } from 'vite';
import { myCharacters, myCharactersDir } from '../vite-my-characters.ts';
import { isLocalPage } from '../src/rig/ui-setup-model.ts';

let bad = 0;
const check = (name: string, ok: boolean, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) bad++; };
const freePort = () => new Promise<number>((res) => { const s = netServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
interface Res { status: number; headers: IncomingHttpHeaders; body: Buffer }
const ask = (port: number, path: string, method = 'GET', headers: Record<string, string> = {}) => new Promise<Res>((res, rej) => {
  const r = request({ host: '127.0.0.1', port, path, method, headers, setHost: !('Host' in headers) }, (m) => {
    const chunks: Buffer[] = [];
    m.on('data', (d: Buffer) => chunks.push(d));
    m.on('end', () => res({ status: m.statusCode!, headers: m.headers, body: Buffer.concat(chunks) }));
    m.on('error', rej);
  });
  r.on('error', rej);
  r.end();
});

const top = mkdtempSync(join(tmpdir(), 'my-characters-'));
const dir = join(top, 'chars'), root = join(top, 'root');
mkdirSync(dir); mkdirSync(root); mkdirSync(join(root, 'dist'));
writeFileSync(join(root, 'index.html'), '<!doctype html><title>t</title>');
writeFileSync(join(root, 'dist', 'index.html'), '<!doctype html><title>t</title>');
const BIG = Buffer.alloc(3 * 1024 * 1024 + 7, 0x5a); BIG.write('PK');
writeFileSync(join(dir, '忍者.amchar'), BIG);
writeFileSync(join(dir, '忍者.png'), 'png-bytes');
writeFileSync(join(dir, 'あひる.amchar'), 'a');
writeFileSync(join(dir, 'あひる.webp'), 'webp-bytes');
writeFileSync(join(dir, 'ねこ 10.amchar'), '');
writeFileSync(join(dir, 'ねこ 2.AMCHAR'), 'c2');
writeFileSync(join(dir, '.amchar'), 'x');                  // 名前が無い
writeFileSync(join(dir, 'ほか.png'), 'orphan');             // 組の .amchar が無い
writeFileSync(join(dir, 'memo.txt'), 'secret-memo');
mkdirSync(join(dir, 'sub')); writeFileSync(join(dir, 'sub', '下.amchar'), 'sub');
mkdirSync(join(dir, 'folder.amchar'));
writeFileSync(join(top, 'outside.amchar'), 'OUTSIDE');
// 外を指すリンク（Windows は、ファイルのリンクに権限が要る。フォルダの junction は作れる）
let fileLink = true;
try { symlinkSync(join(top, 'outside.amchar'), join(dir, 'link.amchar')); } catch { fileLink = false; }
mkdirSync(join(top, 'outdir')); writeFileSync(join(top, 'outdir', 'o.amchar'), 'OUTSIDE');
symlinkSync(join(top, 'outdir'), join(dir, 'jump.amchar'), 'junction');
process.env.ASSETMAKER_CHARACTERS = dir;

const M = '/my-characters/';
const enc = encodeURIComponent;
const previewPort = await freePort(), devPort = await freePort();
const common = { configFile: false as const, root, logLevel: 'silent' as const, plugins: [myCharacters()] };
const pre = await preview({ ...common, preview: { host: '127.0.0.1', port: previewPort, strictPort: true } });
const dev = await createServer({ ...common, server: { host: '127.0.0.1', port: devPort, strictPort: true, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
await dev.listen();

try {
  for (const [kind, port] of [['preview', previewPort], ['dev', devPort]] as const) {
    console.log(`---- vite ${kind}`);
    const list = await ask(port, M + 'index.json');
    const items = (JSON.parse(list.body.toString()) as { items: { name: string; file: string; size: number; mtime: number; thumb: string | null }[] }).items;
    check('一覧: 直下の .amchar だけ・日本語の並び（数は数として）', items.map((i) => i.file).join() === ['あひる.amchar', 'ねこ 2.AMCHAR', 'ねこ 10.amchar', '忍者.amchar'].join(), items.map((i) => i.file).join());
    const ninja = items.find((i) => i.name === '忍者')!;
    check('一覧: 名前・大きさ・時刻・サムネイル', ninja.size === BIG.length && Number.isInteger(ninja.mtime) && ninja.mtime > 0 && ninja.thumb === '忍者.png');
    check('サムネイル: .webp も・無ければ null', items[0].thumb === 'あひる.webp' && items[1].thumb === null);
    check('一覧のヘッダ: no-store・nosniff・CORS 無し', list.headers['cache-control'] === 'no-store' && list.headers['x-content-type-options'] === 'nosniff' && !('access-control-allow-origin' in list.headers));

    const got = await ask(port, M + enc('忍者.amchar'), 'GET', { Origin: `http://localhost:${port}` });
    check('中身: 同じバイト列・Content-Length', got.status === 200 && got.body.equals(BIG) && got.headers['content-length'] === String(BIG.length));
    check('中身のヘッダ: no-store・nosniff・localhost の Origin にも CORS を許さない', got.headers['cache-control'] === 'no-store' && got.headers['x-content-type-options'] === 'nosniff' && !('access-control-allow-origin' in got.headers), JSON.stringify(got.headers));
    const head = await ask(port, M + enc('忍者.amchar'), 'HEAD');
    check('HEAD: 長さだけ', head.status === 200 && head.body.length === 0 && head.headers['content-length'] === String(BIG.length));
    const thumb = await ask(port, M + enc('忍者.png') + '?v=1');
    check('サムネイルが流れる（? は見ない）', thumb.status === 200 && thumb.body.toString() === 'png-bytes' && thumb.headers['content-type'] === 'image/png');
    check('空の .amchar も返せる', (await ask(port, M + enc('ねこ 10.amchar'))).status === 200);

    const codes: number[] = [];
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) codes.push((await ask(port, M + 'index.json', m)).status);
    check('GET / HEAD 以外は 405', codes.every((c) => c === 405), codes.join());

    for (const host of ['localhost', `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]) check(`Host ${host} は通る`, (await ask(port, M + 'index.json', 'GET', { Host: host })).status === 200);
    for (const host of ['example.com', `192.168.0.5:${port}`, `evil.localhost:${port}`, 'localhost.example.com', '127.0.0.1.nip.io']) {
      const r = await ask(port, M + enc('忍者.amchar'), 'GET', { Host: host });
      check(`Host ${host} は 403`, r.status === 403 && !r.body.includes('PK'), String(r.status));
    }

    const ways = [
      '../outside.amchar', '..%2Foutside.amchar', '%2e%2e%2foutside.amchar', '%2e%2e/outside.amchar', '..%5Coutside.amchar', '..\\outside.amchar',
      '%252e%252e%252foutside.amchar', '..%252Foutside.amchar', enc(join(top, 'outside.amchar')), join(top, 'outside.amchar').replace(/\\/g, '/'),
      '%2Fetc%2Fpasswd', '/' + enc('忍者.amchar'), './' + enc('忍者.amchar'), enc('忍者.amchar') + '%00', enc('忍者.amchar') + '%00.png', '%00',
      'sub/' + enc('下.amchar'), 'sub%2F' + enc('下.amchar'), enc('下.amchar'), 'folder.amchar', 'jump.amchar', 'jump.amchar/o.amchar', 'link.amchar',
      'memo.txt', enc('ほか.png'), '.amchar', enc('忍者.amchar') + '/', enc('忍者.AMCHAR'), enc('忍者.amchar') + '::$DATA', '',
    ];
    const leaked: string[] = [];
    for (const w of ways) {
      const r = await ask(port, M + w);
      if (r.status !== 404 && r.status !== 400) leaked.push(`${w} → ${r.status}`);
      if (/OUTSIDE|secret-memo/.test(r.body.toString())) leaked.push(`${w} → 中身が出た`);
    }
    check(`外へ出る道・一覧に無い名前は出ない（${ways.length} 通り${fileLink ? '' : '・ファイルのリンクは作れず junction だけ'}）`, leaked.length === 0, leaked.join(' / '));
    const broken: number[] = [];
    for (const w of ['%', '%zz', '%E3%81', 'a%2']) broken.push((await ask(port, M + w)).status);
    check('壊れた % は 400', broken.every((c) => c === 400), broken.join());
    check('その後もサーバは生きている', (await ask(port, M + 'index.json')).status === 200);
  }

  // ---- フォルダが無い・件数
  const none = join(top, 'none');
  process.env.ASSETMAKER_CHARACTERS = none;
  const empty = await ask(previewPort, M + 'index.json');
  check('フォルダが無ければ空の一覧', empty.status === 200 && empty.body.toString() === '{"items":[]}');
  check('フォルダは作らない', await ask(previewPort, M + 'x.amchar').then((r) => r.status === 404) && !(await import('node:fs')).existsSync(none));
  const many = join(top, 'many');
  mkdirSync(many);
  for (let i = 1; i <= 205; i++) writeFileSync(join(many, `c${i}.amchar`), 'x');
  process.env.ASSETMAKER_CHARACTERS = many;
  const capped = (JSON.parse((await ask(previewPort, M + 'index.json')).body.toString()) as { items: { name: string }[] }).items;
  check('200 件まで（名前順の先頭から）', capped.length === 200 && capped[0].name === 'c1' && capped[199].name === 'c200');
  check('一覧に出ていない 201 件目は出さない', (await ask(previewPort, M + 'c201.amchar')).status === 404);
  delete process.env.ASSETMAKER_CHARACTERS;
  check('環境変数が無ければ repo の直下の my-characters/', myCharactersDir().replace(/[\\/]+$/, '') === join(import.meta.dirname, '..', 'my-characters'));
  const apply = myCharacters().apply as (c: unknown, e: object) => boolean;
  check('vite build では何もしない（dev と preview だけ）', !apply({}, { command: 'build' }) && apply({}, { command: 'serve' }) && apply({}, { command: 'serve', isPreview: true }));
  check('画面が取りに行くのは、この PC の名前の時だけ', ['localhost', '127.0.0.1', '[::1]'].every(isLocalPage) && !['rii2.github.io', 'example.com', '192.168.0.5', ''].some(isLocalPage));
} finally {
  await dev.close();
  await new Promise((r) => pre.httpServer.close(r));
  rmSync(top, { recursive: true, force: true });
}
console.log(bad ? `${bad} 件失敗` : 'ALL PASS');
process.exit(bad ? 1 : 0);
