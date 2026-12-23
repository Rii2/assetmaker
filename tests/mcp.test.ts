// Claude から使う口（tools/mcp）: 本物のサーバを別のプロセスで動かし、標準入出力で頼む。docs/assetmaker/mcp-contract.md。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultStep, emptyWorkflow, serializeWorkflow } from '../src/batch/workflow.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { keyMask } from '../src/cutout/key.ts';
import { compose, refineMask } from '../src/cutout/mask.ts';
import { reachFor } from '../src/cutout/state.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { packCharacter } from '../src/rig/package.ts';
import { browserPng } from '../src/rig/png-browser.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { hasStream } from '../tools/mcp/folders.ts';
import { canvasTone, throughCanvas, writePng } from '../tools/mcp/codec.ts';

let failed = 0; let passed = 0;
const ok = (name: string, cond: boolean, info: unknown = ''): void => { if (cond) passed++; else failed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  — ${typeof info === 'string' ? info : JSON.stringify(info)}`}`); };

// ---- 素材 ----
const top = realpathSync(mkdtempSync(join(tmpdir(), 'am-mcp-'))); const root = join(top, '納品 物'); const outside = join(top, 'そと');
mkdirSync(join(root, '絵', '下'), { recursive: true }); mkdirSync(outside);
/** 白地に、赤い四角と青い丸。 */
function pic(w: number, h: number, m: number, bg: number[] | null = [255, 255, 255]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4; const box = x >= m && y >= m && x < w - m && y < h - m; const dot = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (w / 6) ** 2;
    if (dot) data.set([30, 60, 200, 255], o); else if (box) data.set([210, 50, 40, 255], o); else if (bg) data.set([...bg, 255], o);
  }
  return { data, width: w, height: h };
}
const put = async (p: string, im: RGBAImage): Promise<void> => writeFileSync(p, await browserPng.encode(im));
await put(join(root, '絵', 'a_001.png'), pic(120, 120, 20)); await put(join(root, '絵', '下', 'a_002.png'), pic(100, 80, 15)); writeFileSync(join(root, '絵', 'メモ.txt'), 'x'); writeFileSync(join(root, '絵', '壊れ.png'), 'これは絵ではありません');
await put(join(outside, '秘密.png'), pic(20, 20, 4));
let linked = true; try { symlinkSync(outside, join(root, 'リンク'), 'junction'); } catch { linked = false; }

// ---- サーバ ----
const SERVER = fileURLToPath(new URL('../tools/mcp/server.ts', import.meta.url));
interface Reply { id?: number; result?: { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; tools?: { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[]; protocolVersion?: string; capabilities?: unknown; serverInfo?: { name: string }; instructions?: string }; error?: { code: number; message: string }; method?: string; params?: { progress: number; total: number; progressToken: string } }
interface Client { child: ChildProcess; ask(method: string, params?: unknown, id?: number): Promise<Reply>; tell(method: string, params?: unknown): void; raw(s: string): void; got: Reply[]; err(): string; closed: Promise<number | null>; tool(name: string, args: unknown): Promise<{ text: string; bad: boolean; data: Record<string, unknown>; content: NonNullable<NonNullable<Reply['result']>['content']> }> }
function start(args: string[]): Client {
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', SERVER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const got: Reply[] = []; const waiting = new Map<number, (r: Reply) => void>(); let buf = ''; let err = ''; let seq = 100;
  child.stdout!.setEncoding('utf8'); child.stderr!.setEncoding('utf8'); child.stderr!.on('data', (d: string) => { err += d; });
  child.stdout!.on('data', (d: string) => { buf += d; for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const m = JSON.parse(buf.slice(0, i)) as Reply; buf = buf.slice(i + 1); got.push(m); if (m.id !== undefined && !m.method) { waiting.get(m.id)?.(m); waiting.delete(m.id); } } });
  const closed = new Promise<number | null>((r) => child.on('close', (c) => r(c)));
  const raw = (s: string): void => { child.stdin!.write(s); };
  const ask = (method: string, params: unknown = {}, id = ++seq): Promise<Reply> => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`返事が来ません: ${method}\n${err}`)), 120_000); waiting.set(id, (r) => { clearTimeout(t); res(r); }); raw(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  return { child, ask, raw, got, closed, err: () => err, tell: (method, params = {}) => raw(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`),
    async tool(name, a) { const r = await ask('tools/call', { name, arguments: a }); if (!r.result) return { text: r.error?.message ?? '', bad: true, data: {}, content: [] }; const c = r.result.content ?? []; return { text: c.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), bad: r.result.isError === true, data: r.result.structuredContent ?? {}, content: c }; } };
}
const read = async (p: string): Promise<RGBAImage> => browserPng.decode(new Uint8Array(readFileSync(p)));
const same = (a: RGBAImage, b: RGBAImage): boolean => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);

const c = start(['--folder', root, '--ai', 'http://127.0.0.1:9']); // 9 番は誰もいない
try {
  // ---- 受け答え ----
  const probe = await c.ask('server/discover', { _meta: {} }); ok('新しい版の問い合わせには「無い」と返す（古い版の受け答えに切り替わる）', probe.error?.code === -32601, probe);
  const init = await c.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  ok('始めの受け答え', init.result?.protocolVersion === '2025-06-18' && init.result.serverInfo?.name === 'assetmaker' && init.result.instructions!.includes(root), init);
  c.tell('notifications/initialized');
  ok('知らない版なら、こちらの版を返す', (await c.ask('initialize', { protocolVersion: '1999-01-01' })).result?.protocolVersion === '2025-11-25');
  const tools = (await c.ask('tools/list')).result!.tools!;
  ok('道具の一覧', tools.map((t) => t.name).join() === 'look_folder,cut_out,restore,reduce_colors,vectorize,run_workflow,export_characters,check_delivery,view_image' && tools.every((t) => t.inputSchema.type === 'object' && t.annotations.destructiveHint === false && !('run' in t)), tools);
  c.raw('{broken\n'); ok('壊れた行があっても続く', (await c.ask('ping')).result !== undefined && c.got.some((m) => m.error?.code === -32700));

  // ---- 見る ----
  const seen = await c.tool('look_folder', { folder: '絵' });
  ok('フォルダの中が大きさつきで見える（日本語と空白の場所）', seen.text.includes('a_001.png（120×120') && seen.text.includes('下/a_002.png（100×80') && !seen.text.includes('メモ'), seen.text);
  ok('絵そのものは返さない', seen.content.every((x) => x.type === 'text'));

  // ---- フォルダの外 ----
  for (const p of ['..', '../そと', outside, join(root, '..', 'そと', '秘密.png'), join(outside, '秘密.png')]) { const r = await c.tool('look_folder', { folder: p }); ok(`外は見られない: ${p.replace(top, '')}`, r.bad && r.text.includes('フォルダの外'), r.text); }
  if (linked) { const r = await c.tool('view_image', { path: 'リンク/秘密.png' }); ok('リンクで外へ出る物も断る', r.bad && r.text.includes('フォルダの外'), r.text); ok('一覧はリンクの先を見ない', !(await c.tool('look_folder', {})).text.includes('秘密')); }
  const w0 = await c.tool('cut_out', { input: '絵', method: 'border', out: '../そと/x' }); ok('外へは書かない', w0.bad && w0.text.includes('フォルダの外') && !existsSync(join(outside, 'x')), w0.text);

  // ---- 色の丸め（Edge で 65,536 通り全部を書き出した表の sha256） ----
  const tones = new Uint8Array(65536); for (let a = 0; a < 256; a++) for (let v = 0; v < 256; v++) tones[a * 256 + v] = canvasTone(v, a);
  ok('canvas の丸めが Edge と同じ', createHash('sha256').update(tones).digest('hex') === '5805d98ecffab5131be54d19085a2ac8d0010ac65c6b484729fe2763308b889e');

  ok('Windows の「絵.png:名前」は断る', hasStream('絵/a.png:x.json', true) && hasStream('C:\\絵\\a.png:x', true) && hasStream('xC:b', true) && !hasStream('C:\\絵\\a.png', true) && !hasStream('\\\\?\\C:\\絵', true) && !hasStream('絵:1.png', false));

  // ---- 切り抜き ----
  const before = readFileSync(join(root, '絵', 'a_001.png')); const cut = await c.tool('cut_out', { input: '絵', method: 'border' }); const out = join(root, '絵', 'アセメ書き出し');
  ok('フォルダごと切り抜く（読めない物は理由つきで省く）', !cut.bad && cut.data.done === 2 && existsSync(join(out, 'a_001.png')) && existsSync(join(out, '下', 'a_002.png')) && /壊れ\.png: 読めません/.test(cut.text), cut.text);
  const s = defaultStep('cutout'); if (s.kind !== 'cutout') throw new Error('x');
  const im = pic(120, 120, 20); const want = throughCanvas(compose(im, refineMask(keyMask(im, { colors: 'border', tolerance: s.tolerance, contiguous: s.contiguous }).mask, s.refine), { defringe: s.refine.defringe, reach: reachFor(s.refine.shift) }));
  const have = await read(join(out, 'a_001.png')); ok('結果は、一括の計算と同じ画素', same(have, want) && have.data[3] === 0 && have.data[(60 * 120 + 60) * 4 + 3] === 255);
  ok('元の絵は変わらない', readFileSync(join(root, '絵', 'a_001.png')).equals(before));
  const first = readFileSync(join(out, 'a_001.png')); const again = await c.tool('cut_out', { input: ['絵/a_001.png'], method: 'border', out: '絵/アセメ書き出し' });
  ok('もう一度かけても上書きせず、別の名前にする', again.text.includes('a_001 (2).png') && readFileSync(join(out, 'a_001.png')).equals(first) && existsSync(join(out, 'a_001 (2).png')), again.text);
  ok('前の書き出しは、次の入力に入らない', (await c.tool('look_folder', { folder: '絵' })).data.files !== undefined && !(await c.tool('look_folder', { folder: '絵' })).text.includes('(2)'));
  const ai = await c.tool('cut_out', { input: ['絵/a_001.png'] }); ok('AI サーバが無いときは、どうすればよいか言う', ai.bad && /アセメを起動/.test(ai.text), ai.text);
  const badArg = await c.tool('cut_out', { input: '絵', method: 'magic' }); ok('おかしな指定は、理由を返す', badArg.bad && badArg.text.includes('method は'), badArg.text);
  ok('無い道具', (await c.ask('tools/call', { name: 'rm', arguments: {} })).error?.code === -32602);

  // ---- 減色・ベクター・手順 ----
  const red = await c.tool('reduce_colors', { input: '絵/下/a_002.png', palette: ['#ffffff', '#d23228', '#1e3cc8'], out: '減色' }); const rp = await read(join(root, '減色', 'a_002.png')); const cols = new Set<number>(); for (let i = 0; i < rp.data.length; i += 4) cols.add((rp.data[i] << 16) | (rp.data[i + 1] << 8) | rp.data[i + 2]);
  ok('決めた色だけになる', !red.bad && cols.size <= 3 && [...cols].every((v) => [0xffffff, 0xd23228, 0x1e3cc8].includes(v)), [...cols].map((v) => v.toString(16)));
  const vec = await c.tool('vectorize', { input: '絵/a_001.png', out: 'svg' }); ok('SVG になる', !vec.bad && readFileSync(join(root, 'svg', 'a_001.svg'), 'utf8').startsWith('<svg'), vec.text);
  const wf = emptyWorkflow('ためし'); wf.steps = wf.steps.map((x) => (x.kind === 'reduce' ? { ...defaultStep('reduce'), colors: 2, enabled: true } as typeof x : x)); wf.outputs = { ...wf.outputs, suffix: '-2色' }; writeFileSync(join(root, '手順.json'), serializeWorkflow(wf));
  const flow = await c.tool('run_workflow', { input: '絵/a_001.png', workflow: '手順.json', out: '手順の結果' }); ok('一括の画面で書き出した手順をかける', !flow.bad && existsSync(join(root, '手順の結果', 'a_001-2色.png')), flow.text);

  // ---- 検品 ----
  await put(join(root, '見本_001.png'), pic(120, 120, 20, null)); mkdirSync(join(root, '検品')); await put(join(root, '検品', '見本_002.png'), pic(120, 120, 24, null)); await put(join(root, '検品', '見本_003.png'), pic(240, 240, 40, null));
  const chk = await c.tool('check_delivery', { input: '検品', sample: '見本_001.png', fix: true, save_rule: '決まり.json' });
  ok('合わない絵だけが、理由つきで返る', chk.data.pass === 1 && chk.data.bad === 1 && /見本_003\.png: 240×240 です（決まりは 120×120）/.test(chk.text) && !/見本_002\.png:/.test(chk.text), chk.text);
  const fixed = join(root, '検品', 'アセメ書き出し', '見本_003.png'); ok('直した写しを別に作る', existsSync(fixed) && (await read(fixed)).width === 120 && (await read(join(root, '検品', '見本_003.png'))).width === 240, chk.text);
  const re = await c.tool('check_delivery', { input: [fixed], rule: '決まり.json' }); ok('残した決まりで見直すと合格', re.data.pass === 1 && re.data.bad === 0, re.text);

  // ---- キャラクター ----
  const t = BUILTIN_TEMPLATES.find((x) => x.id === 'front-sd')!; writeFileSync(join(root, 'あかり.amchar'), await packCharacter({ ...buildMannequin(t), name: 'あかり' }, t, browserPng, []));
  const ch = await c.tool('export_characters', { input: 'あかり.amchar', kinds: ['web', 'sheet'], motions: ['歩き'], scale: 0.25, out: 'ゲーム' });
  ok('キャラクターを書き出す', !ch.bad && ch.data.done === 2 && existsSync(join(root, 'ゲーム', 'あかり', 'web', 'demo.html')) && readdirSync(join(root, 'ゲーム', 'あかり', 'sheet')).some((n) => n.endsWith('.png')), ch.text);
  const ch2 = await c.tool('export_characters', { input: 'あかり.amchar', kinds: ['web', 'sheet'], motions: ['歩き'], scale: 0.25, out: 'ゲーム' }); ok('同じ中身なら飛ばす', ch2.data.kept === 2 && !existsSync(join(root, 'ゲーム', 'あかり', 'web (2)')), ch2.text);

  // ---- Claude に見せる ----
  const v = await c.tool('view_image', { path: '検品/見本_003.png', size: 64 }); const img = v.content.find((x) => x.type === 'image'); const small = img ? await browserPng.decode(new Uint8Array(Buffer.from(img.data!, 'base64'))).catch(() => null) : null;
  ok('頼んだときだけ、小さくした絵を返す', img?.mimeType === 'image/png' && small?.width === 64, v.text);

  // ---- 進み具合・中止 ----
  const pid = 5000; const run = c.ask('tools/call', { name: 'cut_out', arguments: { input: '絵', method: 'border', out: '進み' }, _meta: { progressToken: 'p1' } }, pid); await run; const prog = c.got.filter((m) => m.method === 'notifications/progress' && m.params?.progressToken === 'p1').map((m) => m.params!.progress);
  ok('進み具合が増えながら届く', prog.length > 0 && prog.every((x, i) => i === 0 || x > prog[i - 1]), prog);
  // 返事をしない AI サーバにつないだまま中止する
  const hang = createServer(() => { /* 返さない */ }); await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r)); const c2 = start(['--folder', root, '--ai', `http://127.0.0.1:${(hang.address() as AddressInfo).port}`]);
  await c2.ask('initialize', { protocolVersion: '2025-11-25' }); c2.raw(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'cut_out', arguments: { input: ['絵/a_001.png'], out: '中止' } } })}\n`); await new Promise((r) => setTimeout(r, 1500));
  c2.tell('notifications/cancelled', { requestId: 7 }); const after = await c2.tool('look_folder', { folder: '絵' }); ok('中止すると、返事をせずに次の頼みへ進む', !after.bad && !c2.got.some((m) => m.id === 7));
  c2.child.stdin!.end(); ok('入力が閉じたら終わる', (await c2.closed) === 0); hang.closeAllConnections(); hang.close();

  // ---- AI サーバ（代わりの物）を通す ----
  const jobs = new Map<string, Uint8Array>(); const hits: string[] = [];
  const mask = await writePng({ width: 120, height: 120, data: new Uint8ClampedArray(120 * 120 * 4).map((_, i) => (i % 4 === 3 ? 255 : Math.floor(i / 4) % 120 < 60 ? 255 : 0)) }); const twice = await writePng(pic(240, 240, 40));
  const fake = createServer((q, r) => { void (async () => {
    const path = new URL(q.url!, 'http://x').pathname; hits.push(`${q.method} ${path}`); for await (const _ of q) { /* 読み捨て */ }
    const json = (v: unknown): void => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(v)); };
    if (path === '/api/health') return json({ ok: true, name: 'assetmaker-ai' });
    if (q.method === 'POST') { const id = `j${jobs.size + 1}`; jobs.set(id, path === '/api/matte' ? mask : twice); return json({ job_id: id }); }
    const id = path.split('/')[3]; if (path.endsWith('/result')) { r.setHeader('content-type', 'image/png'); r.end(jobs.get(id)); return; }
    json({ id, state: 'done', progress: 1 });
  })(); });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r)); const c3 = start(['--folder', root, '--ai', `http://127.0.0.1:${(fake.address() as AddressInfo).port}`]); await c3.ask('initialize', { protocolVersion: '2025-11-25' });
  const a1 = await c3.tool('cut_out', { input: ['絵/a_001.png'], out: 'AI切り抜き' }); const am = a1.bad ? null : await read(join(root, 'AI切り抜き', 'a_001.png'));
  ok('AI の切り抜き: 返ってきたマスクで抜く', !!am && am.data[(60 * 120 + 40) * 4 + 3] === 255 && am.data[(60 * 120 + 80) * 4 + 3] === 0, a1.text);
  const a2 = await c3.tool('restore', { input: ['絵/a_001.png'], out: 'AI復元' }); ok('AI の復元: 返ってきた絵を保存する', !a2.bad && (await read(join(root, 'AI復元', 'a_001.png'))).width === 240, a2.text);
  ok('AI へ送るのは、切り抜きと復元の口だけ', hits.filter((x) => x.startsWith('POST')).join() === 'POST /api/matte,POST /api/restore', hits);
  c3.child.stdin!.end(); await c3.closed; fake.closeAllConnections(); fake.close();

  ok('標準エラーに失敗の跡が無い', !/Error:|at .*\.ts:/.test(c.err()), c.err().slice(0, 600));
} catch (e) { ok('最後まで進む', false, e instanceof Error ? e.stack ?? e.message : String(e)); }
c.child.stdin!.end(); await c.closed;
const none = start([]); ok('フォルダを決めないと始まらない', (await none.closed) === 1 && none.err().includes('--folder'), none.err());
const far = start(['--folder', root, '--ai', 'http://example.com:80']); ok('外の AI サーバにはつながない', (await far.closed) === 1, far.err());
ok('外のフォルダに何も増えていない', readdirSync(outside).join() === '秘密.png' && statSync(outside).isDirectory());
rmSync(top, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
