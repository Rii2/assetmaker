// Run with: node --experimental-strip-types --no-warnings tests/project-file.test.ts
// 作品ファイル（.amproj）の読み書きと worker とのやりとり（src/project/work.ts・handler.ts・client.ts・refs.ts）、08 パーツの出し入れの試験。
import { createPartsHandler } from '../src/parts/handler.ts';
import type { PartsReply, PartsState } from '../src/parts/types.ts';
import { createProjectClient } from '../src/project/client.ts';
import type { WorkerLike } from '../src/project/client.ts';
import { createProjectHandler } from '../src/project/handler.ts';
import type { ProjectReply, ProjectRequest } from '../src/project/handler.ts';
import { attach, createRefs, strip } from '../src/project/refs.ts';
import { EMPTY_WORK, WorkError, packWork, paletteEditsOf, unpackWork } from '../src/project/work.ts';
import type { Work, Zlib } from '../src/project/work.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { unpackCharacter, packCharacter } from '../src/rig/package.ts';
import { decodePng, encodePng, streamDeflate, streamInflate } from '../src/rig/png-browser.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { createRigStore } from '../src/rig/store.ts';
import type { PngCodec } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.prototype.every.call(a, (v: number, i: number) => v === b[i]);
const png: PngCodec = { encode: (i) => encodePng(i, streamDeflate), decode: (b) => decodePng(b, streamInflate, { side: 32_768, pixels: 100_000_000 }) };
const zlib: Zlib = { deflate: streamDeflate, inflate: streamInflate };
let seed = 7;
const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
/** 透明・ごく薄い色・不透明がまざった絵（α を掛けて戻すと変わってしまう画素を含む）。 */
const noise = (w: number, h: number): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i++) data[i] = rnd() * 256; for (let i = 3; i < data.length; i += 16) data[i] = i % 32 === 3 ? 0 : 1; return { data, width: w, height: h }; };
const code = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'ok'; } catch (e) { return e instanceof WorkError ? e.code : `?${String(e)}`; } };
const maskOf = (n: number): Uint8Array<ArrayBuffer> => Uint8Array.from({ length: n }, () => (rnd() < 0.5 ? 0 : Math.floor(rnd() * 256)));

const parts: PartsState = {
  width: 40, height: 30, nextId: 9,
  parts: [
    { id: 'p2', name: '前髪', kind: 'hair', color: '#e5484d', visible: true, mask: { x: 3, y: 4, width: 10, height: 8, data: maskOf(80) } },
    { id: 'p7', name: '空のパーツ', kind: 'custom', color: '#0090ff', visible: false, mask: { x: 0, y: 0, width: 0, height: 0, data: new Uint8Array(0) } },
    { id: 'p8', name: '全面', kind: 'body', color: '#30a46c', visible: true, mask: { x: 0, y: 0, width: 40, height: 30, data: maskOf(1200) } },
  ] as PartsState['parts'],
};
const full: Work = {
  ...EMPTY_WORK, name: 'くま', screen: 'parts',
  source: { name: 'くま.png', via: 'PNG', originalSize: { width: 4000, height: 3000 }, image: noise(20, 15) },
  restore: {
    image: noise(40, 30), heatmap: noise(10, 8), params: { mode: 'anime', scale: 2, denoise: 'none', device: 'gpu', model: 'm' }, finish: { strength: 0.5, colorLock: false, sharpen: 0.25 },
    report: { verdict: 'warn', deltaEMean: 1.25, deltaEP99: 4, edgeMissing: 0.01, edgeNew: 0, alphaDiff: 0, reasons: ['色が動きました'] }, info: { engine: 'e', model: 'm', device: 'gpu', tile: 256, seconds: 3.5 },
  },
  cutout: { image: noise(40, 30), label: '切り抜き', detail: 'AI' },
  parts, activePart: 'p8',
  settings: { restore: { c: 1 }, cutout: { b: true }, vector: { mode: 'x', a: [1, 2] }, palette: { colors: [{ r: 1, g: 2, b: 3 }, { r: 250, g: 0, b: 9 }], name: '夏' }, colors: { merges: [[{ r: 1, g: 1, b: 1 }, { r: 2, g: 2, b: 2 }]], removes: [{ r: 9, g: 9, b: 9 }], recolors: [] } },
  rig: new Uint8Array([5, 6, 7]), scene: new Uint8Array([8, 9]),
};

{ // 行って戻る
  const bytes = await packWork(full, png, zlib);
  const { work, notes } = await unpackWork(bytes, png, zlib);
  check('元の絵の画素が同じ（透けた所の色まで）', same(work.source!.image!.data, full.source!.image!.data) && work.source!.image!.width === 20);
  check('復元と切り抜きの画素が同じ', same(work.restore!.image.data, full.restore!.image.data) && same(work.restore!.heatmap.data, full.restore!.heatmap.data) && same(work.cutout!.image.data, full.cutout!.image.data));
  check('復元の設定と数字・切り抜きの名前', JSON.stringify({ ...work.restore, image: 0, heatmap: 0 }) === JSON.stringify({ ...full.restore, image: 0, heatmap: 0 }) && work.cutout!.label === '切り抜き' && work.cutout!.detail === 'AI');
  check('パーツの範囲・名前・種類・色・並び', work.parts!.nextId === 9 && work.activePart === 'p8' && work.parts!.parts.every((p, i) => { const q = parts.parts[i]; return same(p.mask.data, q.mask.data) && p.id === q.id && p.name === q.name && p.kind === q.kind && p.color === q.color && p.visible === q.visible && p.mask.x === q.mask.x && p.mask.y === q.mask.y && p.mask.width === q.mask.width; }));
  check('設定・開いていた画面・名前', JSON.stringify(work.settings) === JSON.stringify(full.settings) && work.screen === 'parts' && work.name === 'くま' && JSON.stringify(work.source!.originalSize) === '{"width":4000,"height":3000}');
  check('10 アニメと 11 動画のファイルはそのまま', same(work.rig!, full.rig!) && same(work.scene!, full.scene!) && notes.length === 0);
  const names = (await unzip(bytes)).map((e) => e.name);
  check('ZIP として取り出せる・中の .amchar の名前', names[0] === 'work.json' && names.includes('rig/character.amchar') && names.includes('scene/scene.amscene') && names.includes('source/image.png'));
}
{ // AI で全部分けたパーツ（隠れた所の絵を持つ）
  const layer = { image: noise(12, 9), x: 2, y: 3, visible: maskOf(108) };
  const w: Work = { ...full, parts: { ...parts, parts: [{ ...parts.parts[0], layer }, ...parts.parts.slice(1)] } };
  const bytes = await packWork(w, png, zlib);
  const r = await unpackWork(bytes, png, zlib);
  const l = r.work.parts!.parts[0].layer;
  check('隠れた所の絵と、見えていた割合も戻る', !!l && same(l.image.data, layer.image.data) && l.image.width === 12 && l.x === 2 && l.y === 3 && same(l.visible, layer.visible) && r.work.parts!.parts[1].layer === undefined && r.notes.length === 0);
  const files = await unzip(bytes);
  check('絵の画素を work.json に書かない', files.find((f) => f.name === 'work.json')!.data.length < 5000);
  const broken = zipStore(files.filter((f) => f.name !== 'parts/p2.layer.bin'));
  const b = await unpackWork(broken, png, zlib);
  check('隠れた所が欠けていても、パーツは開く・理由を返す', b.work.parts!.parts.length === 3 && b.work.parts!.parts[0].layer === undefined && b.notes.length === 1, b.notes.join());
  const { client } = fakeWorker();
  const viaWorker = await client.unpackWork(await client.packWork('work', w));
  check('worker を通しても同じ', same(viaWorker.work.parts!.parts[0].layer!.image.data, layer.image.data) && same(viaWorker.work.parts!.parts[0].layer!.visible, layer.visible));
}
{ // PSD・何かだけ
  const psd = new Uint8Array(500).map((_, i) => i);
  const r = await unpackWork(await packWork({ ...EMPTY_WORK, name: 'p', source: { name: 'a.psd', via: 'PSD', psd } }, png, zlib), png, zlib);
  check('PSD は元のバイト列のまま', same(r.work.source!.psd!, psd) && r.work.source!.image === undefined);
  const only = await unpackWork(await packWork({ ...EMPTY_WORK, name: 'r', rig: new Uint8Array([1]) }, png, zlib), png, zlib);
  check('10 アニメだけの作品', only.work.source === null && only.work.rig!.length === 1 && only.work.parts === null);
  check('空の作品は開けない', await code(async () => unpackWork(await packWork(EMPTY_WORK, png, zlib), png, zlib)) === 'bad_file');
}
{ // 壊れたファイル
  const bytes = await packWork(full, png, zlib);
  const files = await unzip(bytes); const doc = JSON.parse(new TextDecoder().decode(files[0].data)) as Record<string, any>;
  const re = (edit: (d: Record<string, any>) => void, drop: string[] = []): Uint8Array => { const d = structuredClone(doc); edit(d); return zipStore([{ name: 'work.json', data: new TextEncoder().encode(JSON.stringify(d)) }, ...files.slice(1).filter((f) => !drop.includes(f.name))]); };
  check('ZIP でない・途中で切れている・別の ZIP', await code(() => unpackWork(new Uint8Array([1, 2, 3]), png, zlib)) === 'bad_file' && await code(() => unpackWork(bytes.slice(0, bytes.length >> 1), png, zlib)) === 'bad_file' && await code(() => unpackWork(zipStore([{ name: 'a.txt', data: new Uint8Array(1) }]), png, zlib)) === 'bad_file');
  check('新しい版は、そう知らせる', await code(() => unpackWork(re((d) => { d.version = 2; }), png, zlib)) === 'unsupported');
  const a = await unpackWork(re(() => {}, ['parts/p2.bin', 'restore/image.png']), png, zlib);
  check('一部が欠けていても、残りは開く・理由を返す', a.work.parts!.parts.length === 2 && a.work.restore === null && a.work.source !== null && a.notes.length === 2, a.notes.join('／'));
  const b = await unpackWork(re((d) => { d.parts.list[0].box = [35, 4, 10, 8]; d.parts.list[2].id = '../x'; d.parts.active = 'p2'; }), png, zlib);
  check('絵からはみ出すパーツ・おかしな番号は入れない', b.work.parts!.parts.map((p) => p.id).join() === 'p7' && b.work.activePart === null);
  const c = await unpackWork(re((d) => { d.parts.list[0].kind = 'constructor'; d.parts.list[0].color = 'red;x'; d.restore = { params: 5, finish: null, report: [], info: { device: 'q' } }; d.settings = 3; }), png, zlib);
  check('知らない値は既定に', c.work.parts!.parts[0].kind === 'custom' && c.work.parts!.parts[0].color === '#0090ff' && c.work.restore!.params.scale === 2 && c.work.restore!.info.device === 'none' && JSON.stringify(c.work.settings) === '{}');
  const e = await unpackWork(re(() => {}, ['source/image.png']), png, zlib);
  check('元の絵が無くても、アニメは開ける', e.work.source === null && e.work.parts === null && e.work.rig !== null && e.notes.length === 1);
  let other = 0;
  for (let i = 0; i < 80; i++) { const x = bytes.slice(); for (let k = 0; k < 4; k++) x[Math.floor(rnd() * x.length)] = rnd() * 256; const r = await code(() => unpackWork(x, png, zlib)); if (r.startsWith('?')) other++; }
  check('でたらめに壊したファイル 80 個: 決めた失敗だけ', other === 0);
}
check('色の編集: 形のおかしい項目は捨てる', JSON.stringify(paletteEditsOf({ merges: [[{ r: 1, g: 2, b: 3 }, { r: 1, g: 2 }], 5], removes: [{ r: 300, g: 0, b: 0 }, { r: 1, g: 1, b: 1 }], recolors: 'x' })) === '{"merges":[],"removes":[{"r":1,"g":1,"b":1}],"recolors":[]}' && paletteEditsOf({}) === undefined);

{ // 番号への置き換え
  const im = noise(4, 4); const bytes = new Uint8Array([1, 2]); const idOf = createRefs();
  const s = strip({ a: im, b: [im, { c: { ...im } }], d: bytes, e: undefined, f: null, g: 'x' }, idOf);
  check('同じ画素は 1 回だけ渡す', s.used.length === 2 && s.payload.size === 2 && !('e' in (s.tree as object)));
  const back = attach(structuredClone(s.tree), () => bytes) as { a: unknown; b: [unknown, { c: unknown }]; d: unknown; f: null; g: string };
  check('戻すと同じ番号は同じ物', back.a === back.b[0] && back.a === back.b[1].c && back.d === bytes && back.f === null && back.g === 'x');
  check('次に渡しても同じ番号', strip(im, idOf).used[0] === s.used[0]);
}

// ---- worker とのやりとり（worker の代わりに、同じ本体を写し渡しでつなぐ） ----
function fakeWorker() {
  const log = { puts: [] as number[], encodes: 0, made: 0, last: null as WorkerLike | null };
  const make = (): WorkerLike => {
    log.made++;
    const w: WorkerLike = { onmessage: null, onerror: null, terminate() {}, postMessage(m, transfer) { const c = structuredClone(m, { transfer: transfer as ArrayBuffer[] }) as ProjectRequest; if (c.type === 'pack') log.puts.push(c.put.length); setTimeout(() => void h.handle(c), 0); } };
    const h = createProjectHandler({ png: { encode: (i) => { log.encodes++; return png.encode(i); }, decode: png.decode }, zlib, post: (r: ProjectReply, t) => { const d = structuredClone(r, { transfer: (t ?? []) as ArrayBuffer[] }); w.onmessage?.({ data: d }); } });
    log.last = w;
    return w;
  };
  return { log, client: createProjectClient(make) };
}
{
  const { log, client } = fakeWorker();
  const one = await client.packWork('work', full);
  check('worker で包んだ物も同じ画素', same((await client.unpackWork(one)).work.source!.image!.data, full.source!.image!.data) && log.encodes === 4);
  const two = await client.packWork('work', { ...full, activePart: 'p2' });
  check('2 回目は、変わらない絵を渡さず、圧縮もしない', log.puts[1] < log.puts[0] && log.encodes === 4 && (await client.unpackWork(two)).work.activePart === 'p2', log.puts.join());
  const cut = { ...full, cutout: { image: noise(40, 30), label: '線画' } };
  const three = await client.packWork('work', cut);
  check('変えた絵だけを圧縮する', log.encodes === 5 && same((await client.unpackWork(three)).work.cutout!.image.data, cut.cutout.image.data));
  await client.packWork('work', full);
  check('使わなくなった絵は忘れ、また要るときは渡し直す', log.encodes === 6);
  const p1 = client.packWork('work', cut); const p2 = client.packWork('work', full);
  check('続けて頼んでも、それぞれの中身になる', same((await client.unpackWork(await p1)).work.cutout!.image.data, cut.cutout.image.data) && same((await client.unpackWork(await p2)).work.cutout!.image.data, full.cutout!.image.data));
  const seen: number[] = [];
  await client.unpackWork(three, (d, t) => seen.push(d / t));
  check('進み具合が最後まで届く', seen.length > 1 && seen.at(-1) === 1);
  check('壊れたファイルは理由つきで断る', await code(() => client.unpackWork(new Uint8Array(9))) === 'bad_file');
  const waiting = client.packWork('work', full); log.last!.onerror?.(null);
  check('worker が落ちたら、待っている物は失敗・次は作り直して全部渡す', await code(() => waiting) === 'internal' && (await client.packWork('work', full)).length > 0 && log.made === 2);
}
{ // 10 アニメ: 包み直しても .amchar の形は変わらない
  const t = BUILTIN_TEMPLATES[0]; const c = buildMannequin(t);
  const { log, client } = fakeWorker();
  const direct = await packCharacter(c, t, png, []);
  const via = await client.packCharacter('rig', { character: c, template: t, motions: [] });
  check('控えの中身は、保存した .amchar と同じバイト列', same(direct, via), `${direct.length}`);
  const n = log.encodes;
  const moved = { ...c, joints: { ...c.joints, root: { x: c.joints.root!.x + 5, y: c.joints.root!.y } } };
  const b2 = await client.packCharacter('rig', { character: moved, template: t, motions: [] });
  check('骨だけ直したときは、絵を圧縮し直さない', log.encodes === n && log.puts[1] === 0 && (await unpackCharacter(b2, png)).character.joints.root!.x === moved.joints.root.x);
}
{ // 10 アニメの store: 引いている途中の見分け
  const store = createRigStore({ templates: [...BUILTIN_TEMPLATES] } as Parameters<typeof createRigStore>[0]);
  const t = BUILTIN_TEMPLATES[0]; const c = buildMannequin(t);
  store.load(c);
  const at = store.settled;
  store.preview({ ...c, name: '途中' });
  check('引いている途中: 印は変わらず、previewing になる', store.previewing && store.settled === at);
  store.commit({ ...c, name: '決めた' }, '名前');
  const next = store.settled;
  check('離したら印が変わる', !store.previewing && next !== at);
  store.undo();
  check('元に戻すと、前の印に戻る', store.settled === at);
}
{ // 08 パーツの出し入れ
  const img = noise(40, 30);
  const h = createPartsHandler({ encodePng: (i: RGBAImage) => png.encode(i) } as unknown as Parameters<typeof createPartsHandler>[0]);
  let n = 0;
  const ask = async (m: Record<string, unknown>): Promise<PartsReply> => { let out: PartsReply | null = null; await h.handle({ id: ++n, ...m } as never, (r) => { if (r.type !== 'progress') out = structuredClone(r); }); return out!; };
  await ask({ type: 'open', image: { data: img.data.slice().buffer, width: 40, height: 30 } });
  const l = await ask({ type: 'load', state: parts });
  check('パーツを入れる', l.type === 'state', JSON.stringify(l).slice(0, 200));
  const d = await ask({ type: 'dump' });
  check('出すと同じ中身', d.type === 'dump' && d.state.parts.length === 3 && d.state.parts.every((p, i) => same(p.mask.data, parts.parts[i].mask.data) && p.name === parts.parts[i].name) && d.state.nextId === 9);
  const wrong = await ask({ type: 'load', state: { ...parts, width: 41 } });
  check('大きさが違えば断る', wrong.type === 'error');
}

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
