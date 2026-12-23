// Run with: node --experimental-strip-types --no-warnings tests/rig-export.test.ts
// 10 アニメの書き出し（src/rig/export/）の試験。偽の ExportEngine（四角が動く）で動かす。
import { mkdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { crc32 } from '../src/util/zip.ts';
import { encodeGif } from '../src/rig/export/gif.ts';
import { assembleApng } from '../src/rig/export/apng.ts';
import { layoutSheet, packSheet, sheetJson } from '../src/rig/export/sheet.ts';
import { measureExport, runExport } from '../src/rig/export/run.ts';
import { motionLabels, safeName } from '../src/rig/export/names.ts';
import { gdq } from '../src/rig/export/godot.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { RIG_EXPORT_DEFAULT, RigError } from '../src/rig/types.ts';
import type { DrawItem, FramePose, PngCodec, Rect, RigAnimation, RigCharacter, RigExportJob, RigTemplate, SolvedPose } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { solve as realSolve } from '../src/rig/skeleton.ts';
import { itemsBounds as realBounds, renderFrame as realRender } from '../src/rig/raster.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { frameCount } from '../src/rig/anim.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = 'tests/out/rig-export';
mkdirSync(OUT, { recursive: true });

// ---- 道具 ----
const img = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): RGBAImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
};
const png: PngCodec = {
  async encode(i) { return new Uint8Array(await sharp(Buffer.from(i.data.buffer, i.data.byteOffset, i.data.byteLength), { raw: { width: i.width, height: i.height, channels: 4 } }).png().toBuffer()); },
  async decode(b) {
    const r = await sharp(Buffer.from(b)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), width: r.info.width, height: r.info.height };
  },
};
const px = (i: RGBAImage, x: number, y: number) => Array.from(i.data.subarray((y * i.width + x) * 4, (y * i.width + x) * 4 + 4));
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);
const dec = new TextDecoder();
const throws = (f: () => unknown): unknown => { try { f(); return null; } catch (e) { return e; } };

// ---- GIF の復号（試験用・自前の LZW）----
interface GifFrame { idx: Uint8Array; transparent: number; delayCs: number; disposal: number }
interface GifInfo { sig: string; w: number; h: number; palette: Uint8Array; frames: GifFrame[]; loopExt: boolean; loops: number; trailer: boolean }
function lzwDecode(minCode: number, bytes: number[], n: number): Uint8Array {
  const clear = 1 << minCode, eoi = clear + 1;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), len = new Int32Array(4096);
  const out = new Uint8Array(n);
  let o = 0, size = minCode + 1, next = eoi + 1, prev = -1, bit = 0;
  const read = () => {
    let v = 0;
    for (let i = 0; i < size; i++, bit++) { const byte = bytes[bit >> 3]; if (byte === undefined) return -1; v |= ((byte >> (bit & 7)) & 1) << i; }
    return v;
  };
  const firstOf = (c: number) => { while (c >= clear) c = prefix[c]; return c; };
  const lenOf = (c: number) => (c < clear ? 1 : len[c]);
  const emit = (code: number) => {
    const l = lenOf(code);
    let c = code, k = o + l - 1;
    while (c >= clear) { out[k--] = suffix[c]; c = prefix[c]; }
    out[k] = c;
    o += l;
  };
  for (;;) {
    const code = read();
    if (code < 0 || code === eoi) break;
    if (code === clear) { size = minCode + 1; next = eoi + 1; prev = -1; continue; }
    if (prev < 0) { emit(code); prev = code; continue; }
    if (code > next) throw new Error('LZW: 不正なコード');
    const first = code < next ? firstOf(code) : firstOf(prev);
    if (next < 4096) { prefix[next] = prev; suffix[next] = first; len[next] = lenOf(prev) + 1; next++; }
    emit(code);
    if (next === (1 << size) && size < 12) size++;
    prev = code;
  }
  if (o !== n) throw new Error(`LZW: 画素数が合いません ${o} / ${n}`);
  return out;
}
function readGif(b: Uint8Array): GifInfo {
  const sig = String.fromCharCode(...b.subarray(0, 6));
  const w = b[6] | (b[7] << 8), h = b[8] | (b[9] << 8);
  let p = 13;
  const gct = (b[10] & 0x80) ? 3 * (1 << ((b[10] & 7) + 1)) : 0;
  const palette = b.subarray(p, p + gct); p += gct;
  const info: GifInfo = { sig, w, h, palette, frames: [], loopExt: false, loops: -1, trailer: false };
  let gce = { transparent: -1, delayCs: 0, disposal: 0 };
  while (p < b.length) {
    const t = b[p++];
    if (t === 0x3b) { info.trailer = true; break; }
    if (t === 0x21) {
      const label = b[p++];
      if (label === 0xf9) gce = { transparent: (b[p + 1] & 1) ? b[p + 4] : -1, delayCs: b[p + 2] | (b[p + 3] << 8), disposal: (b[p + 1] >> 2) & 7 };
      if (label === 0xff && String.fromCharCode(...b.subarray(p + 1, p + 12)) === 'NETSCAPE2.0') { info.loopExt = true; info.loops = b[p + 14] | (b[p + 15] << 8); }
      while (b[p] !== 0) p += b[p] + 1;
      p++;
    } else if (t === 0x2c) {
      const iw = b[p + 4] | (b[p + 5] << 8), ih = b[p + 6] | (b[p + 7] << 8);
      p += 9;
      const minCode = b[p++];
      const bytes: number[] = [];
      while (b[p] !== 0) { for (let i = 0; i < b[p]; i++) bytes.push(b[p + 1 + i]); p += b[p] + 1; }
      p++;
      info.frames.push({ idx: lzwDecode(minCode, bytes, iw * ih), ...gce });
    } else throw new Error('GIF: 知らないブロック ' + t);
  }
  return info;
}
const gifPix = (g: GifInfo, f: number, x: number, y: number): number[] => {
  const fr = g.frames[f], i = fr.idx[y * g.w + x];
  return i === fr.transparent ? [0, 0, 0, 0] : [g.palette[i * 3], g.palette[i * 3 + 1], g.palette[i * 3 + 2], 255];
};

// ---- 偽の ExportEngine（10×12 の四角が、コマごとに右へ 3 画素動く）----
const mkChar = (): RigCharacter => ({
  version: 1, name: 'アリス', family: 'humanoid', templateId: 'front-standard', view: 'front', width: 100, height: 100,
  joints: { root: { x: 20, y: 30 } }, slots: {}, customSlots: [], z: {},
  skins: [{ id: 's1', name: '赤', pick: {} }, { id: 's2', name: '青/2', pick: {} }], loose: [], poseMatch: 1, nextId: 1,
} as RigCharacter);
const TEMPLATE = { id: 'front-standard' } as RigTemplate;
const mkAnim = (id: string, duration: number, loop: boolean): RigAnimation => ({ version: 1, id, name: id, family: 'humanoid', views: ['front'], duration, loop, tracks: [], builtin: true });
const WALK = mkAnim('walk', 0.5, true), JUMP = mkAnim('jump', 0.25, false);
const ANIMS = [WALK, JUMP];
const COLORS: Record<string, [number, number, number]> = { none: [0, 200, 0], s1: [220, 30, 30], s2: [30, 30, 220] };
let renders = 0;
function fakeEngine(hook?: () => void): ExportEngine {
  return {
    bake(_c, _t, a, fps) {
      const n = Math.max(1, Math.round(a.duration * fps));
      return Array.from({ length: n }, (_, i): FramePose => ({ bones: { root: { rot: 0, tx: i, ty: 0, sx: 1, sy: 1 } }, slots: {} }));
    },
    solve(c, _t, pose): SolvedPose {
      const col = COLORS[(c as unknown as { tint?: string }).tint ?? 'none'];
      const image = img(10, 12, () => [col[0], col[1], col[2], 255]);
      const tx = pose.bones.root.tx;
      const item: DrawItem = { slot: 'body', attachment: { id: 'a', name: 'a', image, x: 0, y: 0 }, m: [1, 0, 0, 1, 10 + tx * 3, 20 + (tx % 2) * 2], alpha: 1 };
      return { bones: {}, items: [item] };
    },
    itemsBounds(items): Rect | null {
      if (items.length === 0) return null;
      const it = items[0];
      return { x: it.m[4], y: it.m[5], w: it.attachment.image.width, h: it.attachment.image.height };
    },
    render(items, region, opt) {
      hook?.();
      renders++;
      const W = Math.round(region.w * opt.scale), H = Math.round(region.h * opt.scale);
      const it = items[0];
      const x0 = Math.round((it.m[4] - region.x) * opt.scale), y0 = Math.round((it.m[5] - region.y) * opt.scale);
      const x1 = x0 + Math.round(it.attachment.image.width * opt.scale), y1 = y0 + Math.round(it.attachment.image.height * opt.scale);
      return img(W, H, (x, y) => {
        const sx = opt.flipX ? W - 1 - x : x;
        if (sx >= x0 && sx < x1 && y >= y0 && y < y1) { const d = it.attachment.image.data; return [d[0], d[1], d[2], 255]; }
        return opt.background ? [opt.background[0], opt.background[1], opt.background[2], 255] : [0, 0, 0, 0];
      });
    },
    applySkin(c, skinId) { return { ...c, tint: skinId } as unknown as RigCharacter; },
  };
}
const job = (p: Partial<RigExportJob>): RigExportJob => ({ ...RIG_EXPORT_DEFAULT, animIds: ['walk'], ...p });
const rejects = async (f: () => Promise<unknown>): Promise<unknown> => { try { await f(); return null; } catch (e) { return e; } };
const isErr = (e: unknown, code: string) => e instanceof RigError && e.code === code;

// ====================================================================================
// GIF
// ====================================================================================
{
  const A = img(16, 12, (x, y) => (x < 8 ? [255, 0, 0, 255] : y < 6 ? [0, 0, 255, 255] : [0, 0, 0, 0]));
  const B = img(16, 12, (x) => (x % 2 ? [10, 200, 30, 255] : [0, 0, 0, 0]));
  const C = img(16, 12, () => [255, 255, 255, 255]);
  const g = readGif(encodeGif([A, B, C], { delayMs: 83, loop: true }));
  check('GIF: ヘッダ GIF89a・大きさ 16×12・終端', g.sig === 'GIF89a' && g.w === 16 && g.h === 12 && g.trailer);
  check('GIF: コマ数 3・遅れ 83ms → 8（1/100 秒）', g.frames.length === 3 && g.frames.every((f) => f.delayCs === 8 || f.delayCs === 9));
  {
    const dl = (fps: number, n: number): number[] => readGif(encodeGif(Array.from({ length: n }, () => A), { delayMs: 1000 / fps, loop: true })).frames.map((f) => f.delayCs);
    const d12 = dl(12, 12); const d30 = dl(30, 30); const d24 = dl(24, 24);
    check('GIF: 12 コマ／秒 = 8・8・9 の繰り返し・合計 100（1/100 秒）', d12.slice(0, 6).join() === '8,8,9,8,8,9' && d12.reduce((a, b) => a + b, 0) === 100, d12.join());
    check('GIF: 30 コマ／秒 = 3・3・4・合計 100・24 コマ／秒の合計 100', d30.slice(0, 3).join() === '3,3,4' && d30.reduce((a, b) => a + b, 0) === 100 && d24.reduce((a, b) => a + b, 0) === 100);
  }
  check('GIF: 最小の遅れは 2（10ms・0ms）', readGif(encodeGif([A], { delayMs: 10, loop: true })).frames[0].delayCs === 2 && readGif(encodeGif([A], { delayMs: 0, loop: true })).frames[0].delayCs === 2);
  check('GIF: 繰り返しの印（NETSCAPE2.0・0 = 無限）あり／loop:false は無し', g.loopExt && g.loops === 0 && !readGif(encodeGif([A, B], { delayMs: 100, loop: false })).loopExt);
  check('GIF: disposal 2・透明印つき', g.frames.every((f) => f.disposal === 2 && f.transparent >= 0));
  let ok = true;
  const srcs = [A, B, C];
  for (let f = 0; f < 3; f++) for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) {
    const s = px(srcs[f], x, y), r = gifPix(g, f, x, y);
    if (!same(s[3] < 128 ? [0, 0, 0, 0] : s, r)) ok = false;
  }
  check('GIF: 復号した画素が元と一致（色と透明）', ok);
  const half = img(4, 1, (x) => [100, 100, 100, [0, 127, 128, 255][x]]);
  const gh = readGif(encodeGif([half], { delayMs: 100, loop: true }));
  check('GIF: α < 128 は透明・128 以上は不透明', gifPix(gh, 0, 0, 0)[3] === 0 && gifPix(gh, 0, 1, 0)[3] === 0 && gifPix(gh, 0, 2, 0)[3] === 255 && gifPix(gh, 0, 3, 0)[3] === 255);

  // 256 色を超える絵（なめらかな色 + 透明の穴）
  const mk = (k: number) => img(256, 256, (x, y) => ((x - 128) ** 2 + (y - 128) ** 2 < 400 ? [0, 0, 0, 0] : [(x + k * 7) & 255, (y * 2 + k) & 255, ((x + y) >> 1) & 255, 255]));
  const many = Array.from({ length: 24 }, (_, k) => mk(k));
  const t0 = performance.now();
  const bytes = encodeGif(many, { delayMs: 83, loop: true });
  const ms = performance.now() - t0;
  const gm = readGif(bytes);
  console.log(`      GIF 256×256×24 コマ: ${ms.toFixed(0)}ms・${(bytes.length / 1024).toFixed(0)}KB`);
  check('GIF: 256×256・24 コマが 2 秒以内', ms < 2000, `${ms.toFixed(0)}ms・${(bytes.length / 1024).toFixed(0)}KB`);
  check('GIF: 256 色超え — コマ数 24・パレット 256 エントリ', gm.frames.length === 24 && gm.palette.length === 768);
  let errSum = 0, errMax = 0, tOk = true, n = 0;
  for (const f of [0, 11, 23]) for (let y = 0; y < 256; y += 3) for (let x = 0; x < 256; x += 3) {
    const s = px(many[f], x, y), r = gifPix(gm, f, x, y);
    if ((s[3] === 0) !== (r[3] === 0)) tOk = false;
    if (s[3] !== 0) { const e = Math.hypot(s[0] - r[0], s[1] - r[1], s[2] - r[2]); errSum += e; errMax = Math.max(errMax, e); n++; }
  }
  check('GIF: 256 色超え — 透明の位置は正確', tOk);
  check('GIF: 256 色超え — 色の誤差が小さい（平均 < 20）', errSum / n < 20, `平均 ${(errSum / n).toFixed(1)}・最大 ${errMax.toFixed(1)}`);
  const sm = await sharp(Buffer.from(bytes), { animated: true }).metadata();
  check('GIF: 別の復号器（sharp）が読める・24 コマ', sm.width === 256 && sm.pages === 24, `pages=${sm.pages}`);
  const s1 = await sharp(Buffer.from(bytes), { page: 5 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  check('GIF: 別の復号器の画素が自前の復号と一致（コマ 5）', (() => { const gg = gm; let bad = 0; for (let y = 0; y < 256; y += 5) for (let x = 0; x < 256; x += 5) { const a = gifPix(gg, 5, x, y), o = (y * 256 + x) * 4; if (a[3] === 0 ? s1.data[o + 3] !== 0 : (s1.data[o] !== a[0] || s1.data[o + 1] !== a[1] || s1.data[o + 2] !== a[2])) bad++; } return bad === 0; })());

  // LZW を酷使する（雑音: コード長の増加と clear を何度も通る）
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed >>> 24; };
  const noise = img(64, 64, () => [rnd() & 0xc0, rnd() & 0xc0, rnd() & 0xc0, 255]); // 64 色
  const gn = readGif(encodeGif([noise, noise], { delayMs: 100, loop: true }));
  let nz = true;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (!same(px(noise, x, y), gifPix(gn, 1, x, y))) nz = false;
  check('GIF: 雑音 64×64（64 色）が LZW で往復する', nz);
  const flat = img(300, 300, () => [5, 6, 7, 255]);
  const gf = readGif(encodeGif([flat], { delayMs: 100, loop: false }));
  check('GIF: 単色の広い面（長い連なり）が往復する', gf.frames[0].idx.every((v) => v === gf.frames[0].idx[0]));
  check('GIF: コマ無し・大きさ違いは Error', throws(() => encodeGif([], { delayMs: 10, loop: true })) instanceof Error && throws(() => encodeGif([A, img(8, 8, () => [0, 0, 0, 255])], { delayMs: 10, loop: true })) instanceof Error);
  writeFileSync(`${OUT}/many-colors.gif`, bytes);
}

// ====================================================================================
// APNG
// ====================================================================================
{
  const frames = [0, 1, 2].map((k) => img(20, 10, (x, y) => (x === k * 5 ? [255, 0, 0, 255] : y > 7 ? [0, 0, 255, 128] : [0, 0, 0, 0])));
  const pngs = await Promise.all(frames.map((f) => png.encode(f)));
  const ap = assembleApng(pngs, { delayMs: 100, loop: true });
  const dv = new DataView(ap.buffer, ap.byteOffset, ap.byteLength);
  const chunks: { type: string; data: Uint8Array; crcOk: boolean }[] = [];
  let p = 8;
  const sigOk = same(ap.subarray(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
  while (p < ap.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(...ap.subarray(p + 4, p + 8));
    chunks.push({ type, data: ap.subarray(p + 8, p + 8 + len), crcOk: dv.getUint32(p + 8 + len) === crc32(ap.subarray(p + 4, p + 8 + len)) });
    p += 12 + len;
  }
  const order = chunks.map((c) => c.type).filter((t) => t !== 'pHYs').join(' '); // pHYs は sharp が足す補助チャンク（そのまま写してよい）
  check('APNG: 署名・チャンクの順（IHDR acTL fcTL IDAT fcTL fdAT … IEND）', sigOk && order === 'IHDR acTL fcTL IDAT fcTL fdAT fcTL fdAT IEND', order);
  check('APNG: 全チャンクの CRC が正しい', chunks.every((c) => c.crcOk));
  const act = chunks.find((c) => c.type === 'acTL')!.data, av = new DataView(act.buffer, act.byteOffset, 8);
  check('APNG: acTL コマ数 3・繰り返し 0（無限）', av.getUint32(0) === 3 && av.getUint32(4) === 0);
  const seqs: number[] = [];
  for (const c of chunks) if (c.type === 'fcTL' || c.type === 'fdAT') seqs.push(new DataView(c.data.buffer, c.data.byteOffset, 4).getUint32(0));
  check('APNG: 通し番号が 0 から連続', seqs.join(',') === '0,1,2,3,4', seqs.join(','));
  const fc = chunks.find((c) => c.type === 'fcTL')!.data, fv = new DataView(fc.buffer, fc.byteOffset, 26);
  check('APNG: fcTL の大きさ 20×10・遅れ 1/10（10 コマ／秒は delay_num = 1・delay_den = fps）', fv.getUint32(4) === 20 && fv.getUint32(8) === 10 && fv.getUint16(20) === 1 && fv.getUint16(22) === 10);
  {
    const delayOf = (ms: number): [number, number] => {
      const b = assembleApng(pngs, { delayMs: ms, loop: true });
      let p = 8; let out: [number, number] = [0, 0];
      while (p < b.length) { const len = new DataView(b.buffer, b.byteOffset + p, 4).getUint32(0); const type = String.fromCharCode(...b.subarray(p + 4, p + 8)); if (type === 'fcTL') { const v = new DataView(b.buffer, b.byteOffset + p + 8, 26); out = [v.getUint16(20), v.getUint16(22)]; break; } p += 12 + len; }
      return out;
    };
    check('APNG: 12・30 コマ／秒は 1/12・1/30（ミリ秒に丸めない）・整数でない fps はミリ秒', delayOf(1000 / 12).join() === '1,12' && delayOf(1000 / 30).join() === '1,30' && delayOf(83).join() === '83,1000');
  }
  const first = await png.decode(ap);
  check('APNG: sharp で 1 コマ目が読める（画素一致）', first.width === 20 && first.height === 10 && same(first.data, frames[0].data));
  const once = assembleApng(pngs, { delayMs: 100, loop: false });
  const ov = new DataView(once.buffer, once.byteOffset);
  let q = 8; while (String.fromCharCode(...once.subarray(q + 4, q + 8)) !== 'acTL') q += 12 + ov.getUint32(q);
  check('APNG: loop:false は繰り返し 1 回', ov.getUint32(q + 12) === 1);
  const other = await png.encode(img(20, 11, () => [0, 0, 0, 255]));
  const rgbOnly = new Uint8Array(await sharp({ create: { width: 20, height: 10, channels: 3, background: '#fff' } }).png().toBuffer());
  check('APNG: 大きさ違い・色の型違い・PNG でない物・空は Error',
    throws(() => assembleApng([pngs[0], other], { delayMs: 10, loop: true })) instanceof Error
    && throws(() => assembleApng([pngs[0], rgbOnly], { delayMs: 10, loop: true })) instanceof Error
    && throws(() => assembleApng([pngs[0], Uint8Array.of(1, 2, 3)], { delayMs: 10, loop: true })) instanceof Error
    && throws(() => assembleApng([], { delayMs: 10, loop: true })) instanceof Error);
  writeFileSync(`${OUT}/test.apng.png`, ap);
}

// ====================================================================================
// sheet
// ====================================================================================
{
  const l = layoutSheet(6, 29, 18, 4096)!;
  check('layoutSheet: 6 コマ 29×18 → 正方形に近い並び', l.cols * l.rows >= 6 && l.w === l.cols * 29 && l.h === l.rows * 18 && Math.abs(l.w - l.h) <= 60, JSON.stringify(l));
  check('layoutSheet: 1 コマ → 1×1', JSON.stringify(layoutSheet(1, 30, 40, 100)) === JSON.stringify({ cols: 1, rows: 1, w: 30, h: 40 }));
  check('layoutSheet: 入らなければ null（1 コマが上限超え・数が多すぎ）', layoutSheet(1, 101, 10, 100) === null && layoutSheet(100, 50, 50, 100) === null);
  const edge = layoutSheet(4, 50, 50, 100);
  check('layoutSheet: ちょうど入る（4 コマ 50×50・上限 100 → 2×2）', !!edge && edge.cols === 2 && edge.rows === 2 && edge.w === 100);
  check('layoutSheet: 不正な数は null', layoutSheet(0, 10, 10, 100) === null && layoutSheet(3, 0, 10, 100) === null);
  const cells = [0, 1, 2, 3, 4].map((k) => img(3, 2, (x, y) => [k * 40, x * 50, y * 100, 255]));
  const sh = packSheet(cells, 3, 2, 2);
  check('packSheet: 大きさ 6×6（2 列 3 行）', sh.width === 6 && sh.height === 6);
  let ok = true;
  cells.forEach((c, i) => { for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) if (!same(px(sh, (i % 2) * 3 + x, Math.floor(i / 2) * 2 + y), px(c, x, y))) ok = false; });
  check('packSheet: 各コマが左上から右・下へ並ぶ', ok);
  check('packSheet: 余りのマスは透明', px(sh, 5, 5)[3] === 0 && px(sh, 3, 4)[3] === 0);
  const js = sheetJson({ image: 's.png', w: 6, h: 6, cellW: 3, cellH: 2, cols: 2, count: 5, fps: 12, tags: [{ name: 'walk', from: 0, to: 2, loop: true }, { name: 'jump', from: 3, to: 4, loop: false }], names: ['a1', 'a2', 'a3', 'b1', 'b2'], origin: { x: 1, y: 2 }, character: 'アリス', skin: null, scale: 1 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j: any = JSON.parse(js);
  check('sheetJson: frames 配列 5 件・位置・duration・filename', j.frames.length === 5 && same(Object.values(j.frames[3].frame), [3, 2, 3, 2]) && j.frames[0].duration === 83 && j.frames[4].filename === 'b2');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check('sheetJson: rotated/trimmed/spriteSourceSize/sourceSize', j.frames.every((f: any) => f.rotated === false && f.trimmed === false && f.sourceSize.w === 3 && f.spriteSourceSize.h === 2));
  check('sheetJson: meta（app・image・format・size・frameTags）', j.meta.app === 'AssetMaker' && j.meta.image === 's.png' && j.meta.format === 'RGBA8888' && j.meta.size.w === 6 && j.meta.frameTags.length === 2 && j.meta.frameTags[1].from === 3 && j.meta.frameTags[1].to === 4 && j.meta.frameTags[0].direction === 'forward');
  const am = j.meta.assetmaker;
  check('sheetJson: assetmaker（fps・cell・origin・loops・character・skin）', am.fps === 12 && am.cell.w === 3 && am.origin.y === 2 && am.loops.walk === true && am.loops.jump === false && am.character === 'アリス' && am.skin === null);
}

// ====================================================================================
// measure と run
// ====================================================================================
const eng = fakeEngine();
const C = mkChar();
{
  // walk 6 コマ・jump 3 コマ。x: 10..35・y: 20..34 → 25×14・padding 2 → 29×18
  const j = job({ animIds: ['walk', 'jump'], padding: 2, kind: 'sheet', sheetLayout: 'per-anim' });
  const m = measureExport(j, C, TEMPLATE, ANIMS, eng);
  check('measure: コマ 9・29×18・シート 2 枚・ファイル 4・tooBig なし', m.frames === 9 && m.cellW === 29 && m.cellH === 18 && m.sheets.length === 2 && m.files === 4 && !m.tooBig, JSON.stringify(m));
  const before = renders;
  measureExport(j, C, TEMPLATE, ANIMS, eng);
  check('measure: 描かない（render を呼ばない）', renders === before);
  const files = await runExport(j, C, TEMPLATE, ANIMS, eng, png);
  check('run sheet per-anim: ファイル名 4 つ', same(files.map((f) => f.name).map((s) => s.length), ['アリス_walk.png', 'アリス_walk.json', 'アリス_jump.png', 'アリス_jump.json'].map((s) => s.length)) && files.map((f) => f.name).join(',') === 'アリス_walk.png,アリス_walk.json,アリス_jump.png,アリス_jump.json', files.map((f) => f.name).join(','));
  const wj = JSON.parse(dec.decode(files[1].data));
  const wp = await png.decode(files[0].data);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check('run: 枠が measure と同じ（29×18・全コマ同じ大きさ）', wj.frames.every((f: any) => f.frame.w === m.cellW && f.frame.h === m.cellH) && wj.meta.assetmaker.cell.w === 29 && wj.meta.assetmaker.cell.h === 18);
  check('run: シートの大きさ = measure と JSON と PNG', m.sheets[0].w === wp.width && m.sheets[0].h === wp.height && wj.meta.size.w === wp.width && wj.meta.size.h === wp.height, `${wp.width}×${wp.height}`);
  // origin: root (20,30) → region (10,20) からの (10,10) + padding 2 = (12,12)
  check('run: origin = root の関節（枠の中・scale 後）= (12,12)', wj.meta.assetmaker.origin.x === 12 && wj.meta.assetmaker.origin.y === 12, JSON.stringify(wj.meta.assetmaker.origin));
  check('run: JSON の tags（walk 0〜5・loop）と duration 83', wj.meta.frameTags[0].name === 'walk' && wj.meta.frameTags[0].from === 0 && wj.meta.frameTags[0].to === 5 && wj.meta.assetmaker.loops.walk === true && wj.frames[0].duration === 83);
  const jj = JSON.parse(dec.decode(files[3].data));
  check('run: jump の tags 0〜2・loop なし・コマ名・skin null', jj.meta.frameTags[0].to === 2 && jj.meta.assetmaker.loops.jump === false && jj.frames[0].filename === 'jump_0001' && jj.meta.assetmaker.skin === null);
  const cell0 = { x: wj.frames[0].frame.x, y: wj.frames[0].frame.y };
  check('run: 1 コマ目の矩形が余白 2 の位置（緑・10×12）', same(px(wp, cell0.x + 2, cell0.y + 2), [0, 200, 0, 255]) && px(wp, cell0.x + 1, cell0.y + 1)[3] === 0 && px(wp, cell0.x + 11, cell0.y + 13)[3] === 255 && px(wp, cell0.x + 12, cell0.y + 14)[3] === 0);
  writeFileSync(`${OUT}/walk.png`, files[0].data); writeFileSync(`${OUT}/walk.json`, files[1].data);
  writeFileSync(`${OUT}/jump.png`, files[2].data); writeFileSync(`${OUT}/jump.json`, files[3].data);

  const jAll = { ...j, sheetLayout: 'all-in-one' as const };
  const all = await runExport(jAll, C, TEMPLATE, ANIMS, eng, png);
  const aj = JSON.parse(dec.decode(all[1].data));
  check('run sheet all-in-one: アリス.png・.json の 2 つ・9 コマ・tags 2 本', all.map((f) => f.name).join(',') === 'アリス.png,アリス.json' && aj.frames.length === 9 && aj.meta.frameTags.length === 2 && aj.meta.frameTags[1].from === 6 && aj.meta.frameTags[1].to === 8);
  check('run all-in-one: measure のシートの大きさと一致', measureExport(jAll, C, TEMPLATE, ANIMS, eng).sheets[0].w === (await png.decode(all[0].data)).width);
  writeFileSync(`${OUT}/all-in-one.png`, all[0].data); writeFileSync(`${OUT}/all-in-one.json`, all[1].data);

  const fr = await runExport(job({ kind: 'frames', animIds: ['walk', 'jump'] }), C, TEMPLATE, ANIMS, eng, png);
  check('run frames: アリス/walk/walk_0001.png … 9 枚', fr.length === 9 && fr[0].name === 'アリス/walk/walk_0001.png' && fr[5].name === 'アリス/walk/walk_0006.png' && fr[6].name === 'アリス/jump/jump_0001.png');
  check('run frames: 全 PNG が 29×18', (await Promise.all(fr.map((f) => png.decode(f.data)))).every((i) => i.width === 29 && i.height === 18));

  const gf = await runExport(job({ kind: 'gif', animIds: ['walk', 'jump'] }), C, TEMPLATE, ANIMS, eng, png);
  check('run gif: アリス_walk.gif・アリス_jump.gif', gf.map((f) => f.name).join(',') === 'アリス_walk.gif,アリス_jump.gif');
  const g1 = readGif(gf[0].data), g2 = readGif(gf[1].data);
  check('run gif: 29×18・コマ 6 / 3・walk は繰り返しあり jump はなし・8cs', g1.w === 29 && g1.h === 18 && g1.frames.length === 6 && g2.frames.length === 3 && g1.loopExt && !g2.loopExt && g1.frames[0].delayCs === 8);
  check('run gif: 画素（緑の矩形・透明の余白）', same(gifPix(g1, 0, 2, 2), [0, 200, 0, 255]) && gifPix(g1, 0, 0, 0)[3] === 0);
  writeFileSync(`${OUT}/walk.gif`, gf[0].data); writeFileSync(`${OUT}/jump.gif`, gf[1].data);
  const ap = await runExport(job({ kind: 'apng', animIds: ['walk', 'jump'] }), C, TEMPLATE, ANIMS, eng, png);
  check('run apng: アリス_walk_apng.png・アリス_jump_apng.png', ap.map((f) => f.name).join(',') === 'アリス_walk_apng.png,アリス_jump_apng.png');
  const a1 = await png.decode(ap[0].data);
  const d = new DataView(ap[0].data.buffer, ap[0].data.byteOffset);
  let q = 8; while (String.fromCharCode(...ap[0].data.subarray(q + 4, q + 8)) !== 'acTL') q += 12 + d.getUint32(q);
  check('run apng: sharp で 29×18 が読め、acTL のコマ数 6', a1.width === 29 && a1.height === 18 && d.getUint32(q + 8) === 6);
  writeFileSync(`${OUT}/walk_apng.png`, ap[0].data);
}

// 背景色・scale・flipX・padding
{
  const m1 = measureExport(job({ padding: 0 }), C, TEMPLATE, ANIMS, eng);
  check('padding 0: 25×14', m1.cellW === 25 && m1.cellH === 14);
  const mb = await runExport(job({ background: [10, 20, 30], padding: 3, animIds: ['jump'] }), C, TEMPLATE, ANIMS, eng, png);
  const bi = await png.decode(mb[0].data);
  const bj = JSON.parse(dec.decode(mb[1].data));
  const bf0 = bj.frames[0].frame;
  // jump: x 10..26・y 20..34 → 16×14 → +6 = 22×20（背景ありは α で詰めない）
  check('背景色あり: α で詰めず itemsBounds の和 + padding（22×20）・余白も背景色', bf0.w === 22 && bf0.h === 20 && same(px(bi, 0, 0), [10, 20, 30, 255]) && same(px(bi, 21, 19), [10, 20, 30, 255]), `${bf0.w}×${bf0.h}`);
  const sc = await runExport(job({ scale: 2, padding: 0, animIds: ['jump'] }), C, TEMPLATE, ANIMS, eng, png);
  const sj = JSON.parse(dec.decode(sc[1].data));
  check('scale 2: 枠が 2 倍（32×28）・origin も 2 倍（20,20）・meta.scale "1"（Aseprite と同じ）・assetmaker.scale 2', sj.frames[0].frame.w === 32 && sj.frames[0].frame.h === 28 && sj.meta.assetmaker.origin.x === 20 && sj.meta.assetmaker.origin.y === 20 && sj.meta.scale === '1' && sj.meta.assetmaker.scale === 2, JSON.stringify(sj.frames[0].frame));
  const fl = await runExport(job({ flipX: true, padding: 0, animIds: ['jump'] }), C, TEMPLATE, ANIMS, eng, png);
  const flj = JSON.parse(dec.decode(fl[1].data));
  check('flipX: origin.x が左右反転（16 - 10 = 6）', flj.meta.assetmaker.origin.x === 6, JSON.stringify(flj.meta.assetmaker.origin));
}

// スキン・名前
{
  const j = job({ animIds: ['walk', 'jump'], skinIds: ['s1', 's2'], kind: 'sheet' });
  const m = measureExport(j, C, TEMPLATE, ANIMS, eng);
  check('スキン 2 × アニメ 2: コマ 18・シート 4 枚・ファイル 8', m.frames === 18 && m.sheets.length === 4 && m.files === 8, JSON.stringify(m.sheets.map((s) => s.name)));
  const files = await runExport(j, C, TEMPLATE, ANIMS, eng, png);
  check('スキンの名前（使えない字は _）: アリス_赤_walk … アリス_青_2_jump の 8 つ',
    files.map((f) => f.name).join(',') === 'アリス_赤_walk.png,アリス_赤_walk.json,アリス_赤_jump.png,アリス_赤_jump.json,アリス_青_2_walk.png,アリス_青_2_walk.json,アリス_青_2_jump.png,アリス_青_2_jump.json', files.map((f) => f.name).join(','));
  const r = await png.decode(files[0].data), b = await png.decode(files[4].data);
  const jj = JSON.parse(dec.decode(files[1].data));
  check('スキンごとに見た目が違う（赤・青）・JSON の skin', same(px(r, 2, 2), [220, 30, 30, 255]) && same(px(b, 2, 2), [30, 30, 220, 255]) && jj.meta.assetmaker.skin === '赤');
  const names = (await runExport({ ...j, kind: 'frames', animIds: ['jump'] }, C, TEMPLATE, ANIMS, eng, png)).map((f) => f.name);
  check('frames + スキン: アリス_赤/jump/jump_0001.png … 6 枚', names[0] === 'アリス_赤/jump/jump_0001.png' && names[3] === 'アリス_青_2/jump/jump_0001.png' && names.length === 6);
  const bad = { ...mkChar(), name: 'a/b:c*"?' } as RigCharacter;
  const bf = await runExport(job({ kind: 'gif', animIds: ['walk'] }), bad, TEMPLATE, ANIMS, eng, png);
  check('キャラクター名の使えない字 / : * " ? は _', bf[0].name === 'a_b_c____walk.gif', bf[0].name);
  const gs = await runExport(job({ kind: 'gif', animIds: ['walk'], skinIds: ['s1'] }), C, TEMPLATE, ANIMS, eng, png);
  check('gif + スキン: アリス_赤_walk.gif', gs[0].name === 'アリス_赤_walk.gif');
  const aps = await runExport(job({ kind: 'apng', animIds: ['walk'], skinIds: ['s2'] }), C, TEMPLATE, ANIMS, eng, png);
  check('apng + スキン: アリス_青_2_walk_apng.png', aps[0].name === 'アリス_青_2_walk_apng.png');
  const one = await runExport(job({ kind: 'sheet', sheetLayout: 'all-in-one', animIds: ['walk', 'jump'], skinIds: ['s1', 's2'] }), C, TEMPLATE, ANIMS, eng, png);
  check('sheet all-in-one + スキン: アリス_赤.png・アリス_青_2.png', one.map((f) => f.name).join(',') === 'アリス_赤.png,アリス_赤.json,アリス_青_2.png,アリス_青_2.json');
}

// 進み・中止・too_large・unsupported
{
  const prog: [number, number, string][] = [];
  await runExport(job({ animIds: ['walk', 'jump'] }), C, TEMPLATE, ANIMS, eng, png, { onProgress: (d, t, l) => prog.push([d, t, l]) });
  check('進み: コマごとに 9 回・1/9 〜 9/9・ラベルあり', prog.length === 9 && prog[0][0] === 1 && prog[8][0] === 9 && prog.every((p) => p[1] === 9) && prog[0][2].length > 0);

  const ac = new AbortController();
  let n = 0;
  const e2 = fakeEngine(() => { if (++n === 3) ac.abort(); });
  const cerr = await rejects(() => runExport(job({ animIds: ['walk', 'jump'] }), C, TEMPLATE, ANIMS, e2, png, { signal: ac.signal }));
  check('中止: RigError(cancelled)・3 コマ目の直後で止まる', isErr(cerr, 'cancelled') && n === 3, `render ${n} 回`);
  const pre = new AbortController(); pre.abort();
  check('最初から中止済み → cancelled', isErr(await rejects(() => runExport(job({}), C, TEMPLATE, ANIMS, eng, png, { signal: pre.signal })), 'cancelled'));

  const big1 = job({ maxSheet: 40 });
  check('tooBig: シートが maxSheet に入らない → measure.tooBig・run は too_large', measureExport(big1, C, TEMPLATE, ANIMS, eng).tooBig && isErr(await rejects(() => runExport(big1, C, TEMPLATE, ANIMS, eng, png)), 'too_large'));
  const big2 = job({ scale: 2, padding: 2100, kind: 'gif' });
  const m2 = measureExport(big2, C, TEMPLATE, ANIMS, eng);
  check('tooBig: 1 コマが 4096 を超える', m2.tooBig && m2.cellW > 4096 && isErr(await rejects(() => runExport(big2, C, TEMPLATE, ANIMS, eng, png)), 'too_large'));
  const big3 = job({ scale: 2, padding: 1900, kind: 'frames', animIds: ['walk', 'jump'], fps: 60 });
  const m3 = measureExport(big3, C, TEMPLATE, ANIMS, eng);
  check('tooBig: コマの合計が 6 億画素を超える', m3.cellW <= 4096 && m3.cellH <= 4096 && m3.frames * m3.cellW * m3.cellH > 6e8 && m3.tooBig, `${m3.cellW}×${m3.cellH}×${m3.frames}`);
  // GIF は 1/100 秒きざみなので 60 を頼むと 50 コマで作る（pro-contract.md §9）。歩きが 30 → 25 コマになるので、余白を 900 → 1000 にして 1 億画素を超えさせる
  const gifJob = job({ scale: 2, padding: 1000, kind: 'gif', animIds: ['walk'], fps: 60 });
  const m4 = measureExport(gifJob, C, TEMPLATE, ANIMS, eng), m5 = measureExport({ ...gifJob, kind: 'apng' }, C, TEMPLATE, ANIMS, eng);
  check('tooBig: GIF は 1 つの動きが 1 億画素まで（APNG は 1 コマずつなので通る）', m4.tooBig && !m5.tooBig, `${m4.cellW}×${m4.cellH}×${m4.frames}`);
  const human = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!;
  const every = animationsFor('front', 'humanoid').map((a) => a.id);
  const mAll = measureExport(job({ kind: 'sheet', scale: 0.5, animIds: every, fps: 12 }), buildMannequin(human), human, animationsFor('front', 'humanoid'), { bake: bakeFrames, solve: realSolve, itemsBounds: realBounds, render: realRender, applySkin: (c) => c });
  check('組み込みの動きを全部選んでも、50% なら書き出せる', !mAll.tooBig && every.length > 20, `${every.length} 種・${mAll.cellW}×${mAll.cellH}×${mAll.frames}`);
  check('tooBig でない普通の見積もり', !measureExport(job({}), C, TEMPLATE, ANIMS, eng).tooBig);

  for (const kind of ['package', 'psd', 'template-psd'] as const) {
    const ue = await rejects(() => runExport(job({ kind }), C, TEMPLATE, ANIMS, eng, png));
    const me = throws(() => measureExport(job({ kind }), C, TEMPLATE, ANIMS, eng));
    check(`${kind}: RigError(unsupported)（run・measure とも）`, isErr(ue, 'unsupported') && isErr(me, 'unsupported'));
  }
  const emp = await rejects(() => runExport(job({ animIds: [] }), C, TEMPLATE, ANIMS, eng, png));
  const unk = await rejects(() => runExport(job({ animIds: ['nope'] }), C, TEMPLATE, ANIMS, eng, png));
  check('アニメ未選択・不明な id → RigError(empty)', isErr(emp, 'empty') && isErr(unk, 'empty'));
}

// ---- 独立レビューの直し（7〜10）----
{
  const real: ExportEngine = { bake: bakeFrames, solve: realSolve, itemsBounds: realBounds, render: realRender, applySkin: (c) => c };
  const kinds = ['sheet', 'frames', 'gif', 'apng'] as const;
  const pngW = (b: Uint8Array): [number, number] => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return [v.getUint32(16), v.getUint32(20)]; };
  let mismatch: string[] = []; let runs = 0; let tooBigRuns = 0;
  for (const tp of BUILTIN_TEMPLATES) {
    const ch = buildMannequin(tp);
    const anims = animationsFor(tp.view);
    const id = anims[0].id;
    for (const kind of kinds) for (const scale of [0.5, 1, 2]) {
      const j: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind, animIds: [id], fps: 8, scale, padding: 3, sheetLayout: 'per-anim' };
      const m = measureExport(j, ch, tp, anims, real);
      const tag = `${tp.id}/${kind}/${scale}`;
      if (m.tooBig) {
        const err = await rejects(() => runExport(j, ch, tp, anims, real, png));
        tooBigRuns++;
        if (!(err instanceof RigError && err.code === 'too_large')) mismatch.push(tag + ' too_large でない');
        continue;
      }
      const files = await runExport(j, ch, tp, anims, real, png);
      runs++;
      if (files.length !== m.files) mismatch.push(`${tag} ファイル数 ${files.length} ≠ ${m.files}`);
      let w = 0; let h = 0;
      if (kind === 'sheet') {
        const js = JSON.parse(new TextDecoder().decode(files[1].data));
        w = js.frames[0].frame.w; h = js.frames[0].frame.h;
        const [sw, sh] = pngW(files[0].data);
        if (sw !== m.sheets[0].w || sh !== m.sheets[0].h || js.meta.size.w !== sw) mismatch.push(`${tag} シート ${sw}×${sh} ≠ ${m.sheets[0].w}×${m.sheets[0].h}`);
      } else if (kind === 'gif') { const g = readGif(files[0].data); w = g.w; h = g.h; if (g.frames.length !== m.frames) mismatch.push(tag + ' コマ数'); }
      else { [w, h] = pngW(files[0].data); }
      if (w !== m.cellW || h !== m.cellH) mismatch.push(`${tag} 枠 ${w}×${h} ≠ ${m.cellW}×${m.cellH}`);
    }
  }
  check('見積もりと実際が完全に一致（3 素体 × 4 種類 × 倍率 0.5・1・2: 枠・シートの大きさ・ファイル数）。入らない物は too_large', mismatch.length === 0 && runs >= 12, `${runs} 件書き出し・${tooBigRuns} 件 too_large ${mismatch.slice(0, 4).join(' / ')}`);

  // 4096 角の絵を 200%
  const [FS0] = BUILTIN_TEMPLATES;
  const base = buildMannequin(FS0, { variants: false });
  const big: RigCharacter = { ...base, slots: { body: { variants: [{ id: 'big', name: 'big', image: { data: new Uint8ClampedArray(0), width: 4096, height: 4096 }, x: 0, y: 0 }], active: 0 } } };
  const bj: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'frames', animIds: ['idle'], scale: 2 };
  const bm = measureExport(bj, big, FS0, animationsFor('front'), real);
  const be = await rejects(() => runExport(bj, big, FS0, animationsFor('front'), real, png));
  check('4096 角の絵を 200%: tooBig・runExport は too_large', bm.tooBig && bm.cellW > 4096 && be instanceof RigError && be.code === 'too_large', `${bm.cellW}×${bm.cellH}`);

  // 8: meta.scale
  const sj = JSON.parse(sheetJson({ image: 's.png', w: 6, h: 6, cellW: 3, cellH: 2, cols: 2, count: 1, fps: 12, tags: [], names: ['a'], origin: { x: 0, y: 0 }, character: 'x', skin: null, scale: 0.5 }));
  check('sheetJson: meta.scale は文字列 "1"・倍率は meta.assetmaker.scale（数値）', sj.meta.scale === '1' && sj.meta.assetmaker.scale === 0.5);

  // 9: 時間の配り方
  const durs = (fps: number, n: number, tags: { name: string; from: number; to: number; loop: boolean }[] = []): number[] => JSON.parse(sheetJson({ image: 's.png', w: 1, h: 1, cellW: 1, cellH: 1, cols: n, count: n, fps, tags, names: [], origin: { x: 0, y: 0 }, character: 'x', skin: null, scale: 1 })).frames.map((f: { duration: number }) => f.duration);
  const d12 = durs(12, 12); const d30 = durs(30, 30);
  check('シートの duration: 12 コマ／秒 = 83・83・84 …・合計 1000 ms（30 コマ／秒も 1000）', d12.slice(0, 3).join() === '83,83,84' && d12.reduce((a, b) => a + b, 0) === 1000 && d30.reduce((a, b) => a + b, 0) === 1000 && d12.every(Number.isInteger), d12.join());
  const d2 = durs(12, 24, [{ name: 'a', from: 0, to: 11, loop: true }, { name: 'b', from: 12, to: 23, loop: true }]);
  check('シートの duration: アニメーションごとに配る（2 本とも合計 1000 ms）', d2.slice(0, 12).reduce((a, b) => a + b, 0) === 1000 && d2.slice(12).reduce((a, b) => a + b, 0) === 1000);

  // 10: id の重複
  const eng = fakeEngine();
  const c0 = mkChar();
  const one = await runExport(job({ animIds: ['walk'] }), c0, TEMPLATE, ANIMS, eng, png);
  const dup = await runExport(job({ animIds: ['walk', 'walk', 'jump', 'walk'] }), c0, TEMPLATE, ANIMS, eng, png);
  const names = dup.map((f) => f.name);
  check('同じアニメ id が何度入っていても、ファイルは重ならず 1 回ずつ', one.length === 2 && names.length === new Set(names).size && dup.length === 4, names.join(','));
  const md = measureExport(job({ animIds: ['walk', 'walk'] }), c0, TEMPLATE, ANIMS, eng);
  check('見積もりも重複を除く', md.frames === measureExport(job({ animIds: ['walk'] }), c0, TEMPLATE, ANIMS, eng).frames);
}

// ---- Godot 4（.tres・.tscn）----
{
  const real: ExportEngine = { bake: bakeFrames, solve: realSolve, itemsBounds: realBounds, render: realRender, applySkin: (c) => c };
  const tp = BUILTIN_TEMPLATES[0];
  const ch = buildMannequin(tp);
  const anims = animationsFor('front');
  const dec2 = new TextDecoder();
  const pngDim = (b: Uint8Array): [number, number] => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return [v.getUint32(16), v.getUint32(20)]; };
  const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length;
  const base: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'godot', animIds: ['idle', 'walk'], fps: 12, scale: 0.5, padding: 2 };
  const m = measureExport(base, ch, tp, anims, real);
  const files = await runExport(base, ch, tp, anims, real, png);
  const byName = new Map(files.map((f) => [f.name, f]));
  const tresF = files.find((f) => f.name.endsWith('.tres'))!; const tscnF = files.find((f) => f.name.endsWith('.tscn'))!;
  const tres = dec2.decode(tresF.data); const tscn = dec2.decode(tscnF.data);
  const sheetsOut = files.filter((f) => f.name.endsWith('.png'));
  const total = frameCount(anims.find((a) => a.id === 'idle')!, 12) + frameCount(anims.find((a) => a.id === 'walk')!, 12);
  check('godot: ファイルは シート PNG + .tres + .tscn（同じ名前の基）・見積もりと一致', files.length === 3 && sheetsOut.length === 1 && tresF.name === '人形.tres' && tscnF.name === '人形.tscn' && files.length === m.files && m.sheets[0].name === sheetsOut[0].name
    && pngDim(sheetsOut[0].data).join() === [m.sheets[0].w, m.sheets[0].h].join() && !m.tooBig);
  check('godot: .tres のヘッダ・ext_resource（シートの枚数・相対パス）・sub_resource（コマの総数）', tres.startsWith('[gd_resource type="SpriteFrames" load_steps=') && tres.split('\n')[0].endsWith('format=3]')
    && count(tres, /\[ext_resource type="Texture2D" path="人形\.png"/g) === 1 && !/res:\/\//.test(tres) && count(tres, /\[sub_resource type="AtlasTexture"/g) === total && total === m.frames, `${total} コマ`);
  const regs = [...tres.matchAll(/region = Rect2\((\d+), (\d+), (\d+), (\d+)\)/g)].map((r) => r.slice(1).map(Number));
  const [sw, sh] = pngDim(sheetsOut[0].data);
  check('godot: region はすべてシートの中・大きさはコマの大きさ・重ならない', regs.length === total && regs.every(([x, y, w, h]) => w === m.cellW && h === m.cellH && x >= 0 && y >= 0 && x + w <= sw && y + h <= sh)
    && new Set(regs.map((r) => r[0] + ',' + r[1])).size === total);
  check('godot: animations は動きごとに name（&"id"）・speed（fps）・loop・frames（duration 1.0）', count(tres, /"name": &"idle"/g) === 1 && count(tres, /"name": &"walk"/g) === 1 && count(tres, /"speed": 12\.0/g) === 2 && count(tres, /"loop": true/g) === 2
    && count(tres, /"duration": 1\.0/g) === total && count(tres, /SubResource\("AtlasTexture_\d+"\)/g) === total);
  const once = await runExport({ ...base, animIds: ['hit'], fps: 15 }, ch, tp, anims, real, png);
  const ot = dec2.decode(once.find((f) => f.name.endsWith('.tres'))!.data);
  check('godot: 繰り返さない動きは loop false・fps が speed', /"loop": false/.test(ot) && /"speed": 15\.0/.test(ot) && /"name": &"hit"/.test(ot));
  const sh1 = await runExport({ ...base, kind: 'sheet' }, ch, tp, anims, real, png);
  const sj = JSON.parse(dec2.decode(sh1.find((f) => f.name.endsWith('.json'))!.data));
  const ox = m.cellW / 2 - sj.meta.assetmaker.origin.x; const oy = m.cellH / 2 - sj.meta.assetmaker.origin.y;
  const mo = tscn.match(/offset = Vector2\(([-\d.]+), ([-\d.]+)\)/);
  check('godot: .tscn は AnimatedSprite2D・sprite_frames は .tres・centered・offset = セル中心 − 原点（足もと）・最初の動きが animation と autoplay', tscn.includes('type="AnimatedSprite2D"') && tscn.includes('path="人形.tres"') && tscn.includes('centered = true')
    && !!mo && near2(Number(mo[1]), ox) && near2(Number(mo[2]), oy) && tscn.includes('animation = &"idle"') && tscn.includes('autoplay = "idle"'), mo ? mo[0] : '');
  // 複数枚
  const small: RigExportJob = { ...base, maxSheet: 900 };
  const ms = measureExport(small, ch, tp, anims, real);
  const fs2 = await runExport(small, ch, tp, anims, real, png);
  const png2 = fs2.filter((f) => f.name.endsWith('.png'));
  const t2 = dec2.decode(fs2.find((f) => f.name.endsWith('.tres'))!.data);
  const dims2 = png2.map((f) => pngDim(f.data));
  const regs2 = [...t2.matchAll(/atlas = ExtResource\("(\d+)_sheet"\)\nregion = Rect2\((\d+), (\d+), (\d+), (\d+)\)/g)].map((r) => r.slice(1).map(Number));
  check('godot: 大きすぎれば複数枚（ext_resource = シートの枚数・region は自分のシートの中）・見積もりと一致', png2.length > 1 && count(t2, /\[ext_resource type="Texture2D"/g) === png2.length && ms.sheets.length === png2.length && ms.files === fs2.length
    && ms.sheets.every((s, i) => s.name === png2[i].name && s.w === dims2[i][0] && s.h === dims2[i][1]) && regs2.length === total && regs2.every(([id, x, y, w, h]) => x + w <= dims2[id - 1][0] && y + h <= dims2[id - 1][1]) && png2.every((f) => pngDim(f.data)[0] <= 900 && pngDim(f.data)[1] <= 900), `${png2.length} 枚: ${png2.map((f) => f.name).join(', ')}`);
  // スキン 2 つ
  const sk = await runExport({ ...base, skinIds: ['skin1', 'skin2'] }, ch, tp, anims, { ...real, applySkin: (c) => c }, png);
  const names = sk.map((f) => f.name).sort();
  check('godot: スキンごとに 1 組（シート・.tres・.tscn）・名前は <基>_<スキン>', names.join() === ['人形_基本.png', '人形_基本.tres', '人形_基本.tscn', '人形_色違い.png', '人形_色違い.tres', '人形_色違い.tscn'].sort().join()
    && dec2.decode(sk.find((f) => f.name === '人形_色違い.tres')!.data).includes('path="人形_色違い.png"')
    && measureExport({ ...base, skinIds: ['skin1', 'skin2'] }, ch, tp, anims, real).files === 6);
  // 入らない
  const tiny: RigExportJob = { ...base, maxSheet: 100 };
  const mt = measureExport(tiny, ch, tp, anims, real);
  const te = await rejects(() => runExport(tiny, ch, tp, anims, real, png));
  check('godot: コマが 1 枚も入らない上限は tooBig・too_large', mt.tooBig && te instanceof RigError && te.code === 'too_large');
  void byName;
}
// ---- 動きの呼び名（自分の動きは名前・builtin は id・重なりは _2）----
{
  const own = (id: string, name: string): RigAnimation => ({ ...mkAnim(id, 0.25, true), name, builtin: false });
  const A = own('user-aaa', '攻撃2'), B = own('user-bbb', '攻撃2'), W = own('user-ccc', 'walk'), U = own('user-ddd', 'Walk');
  const bad = own('user-eee', 'a/b:c"d\ne'), blank = own('user-fff', '   ');
  const all = [A, B, W, U, bad, blank, WALK, JUMP];
  const labels = (r: Map<string, string>) => all.map((a) => r.get(a.id)).join(',');
  check('呼び名: 攻撃2・攻撃2_2・walk_2（walk は builtin が先取り）・Walk は Walk_3・壊れた字は _・空白は id',
    labels(motionLabels(all)) === '攻撃2,攻撃2_2,walk_2,Walk_3,a_b_c_d_e,user-fff,walk,jump', labels(motionLabels(all)));
  const sheet = await runExport(job({ kind: 'sheet', sheetLayout: 'per-anim', animIds: ['user-aaa', 'user-bbb', 'walk'] }), C, TEMPLATE, all, eng, png);
  check('sheet: ファイル名に動きの名前（アリス_攻撃2.png・アリス_攻撃2_2.png・アリス_walk.png）',
    sheet.filter((f) => f.name.endsWith('.png')).map((f) => f.name).join(',') === 'アリス_攻撃2.png,アリス_攻撃2_2.png,アリス_walk.png', sheet.map((f) => f.name).join(','));
  const sj = JSON.parse(dec.decode(sheet[1].data));
  check('sheet JSON の tags も名前', sj.meta.frameTags[0].name === '攻撃2');
  const gd = await runExport(job({ kind: 'godot', animIds: ['user-aaa', 'user-bbb', 'user-ccc', 'walk', 'user-eee'] }), C, TEMPLATE, all, eng, png);
  const tres = dec.decode(gd.find((f) => f.name.endsWith('.tres'))!.data), tscn = dec.decode(gd.find((f) => f.name.endsWith('.tscn'))!.data);
  check('godot: .tres のアニメ名は 攻撃2・攻撃2_2・walk_2・walk・a_b_c_d_e', ['&"攻撃2"', '&"攻撃2_2"', '&"walk_2"', '&"walk"', '&"a_b_c_d_e"'].every((s) => tres.includes(`"name": ${s}`)) && !tres.includes('user-aaa'), tres.slice(0, 300));
  check('godot: .tscn の最初のアニメも 攻撃2', tscn.includes('animation = &"攻撃2"') && tscn.includes('autoplay = "攻撃2"'));
  const mk = ['sheet', 'gif', 'frames', 'godot'] as const;
  const same2: boolean[] = [];
  for (const k of mk) { const jb = job({ kind: k, animIds: ['user-aaa', 'user-bbb', 'walk'] }); same2.push(measureExport(jb, C, TEMPLATE, all, eng).files === (await runExport(jb, C, TEMPLATE, all, eng, png)).length); }
  check('measure のファイル数 = run のファイル数（自分の動き 4 種）', same2.every(Boolean), same2.join());
  const gf = await runExport(job({ kind: 'gif', animIds: ['user-aaa', 'user-bbb'] }), C, TEMPLATE, all, eng, png);
  const fr = await runExport(job({ kind: 'frames', animIds: ['user-aaa'] }), C, TEMPLATE, all, eng, png);
  check('gif・frames も名前', gf.map((f) => f.name).join(',') === 'アリス_攻撃2.gif,アリス_攻撃2_2.gif' && fr[0].name === 'アリス/攻撃2/攻撃2_0001.png', gf.map((f) => f.name).join(',') + ' ' + fr[0].name);
  check('gdq: " \\ 改行を逃がす', gdq('a"b\\c\nd') === 'a\\"b\\\\c\\nd');
}
// ---- 2 回目のレビュー: Windows の予約名・書き出し全体での名前の重なり ----
{
  const names = ['CON', 'prn', 'Aux', 'NUL', 'com1', 'COM9', 'lpt3', 'con.txt', 'Nul.tar.gz', 'con ', 'COM0', 'CONSOLE', 'lpt10'];
  const out = names.map(safeName);
  check('safeName: Windows の予約名（大小文字・拡張子付きも）は返さない（語幹の末尾に _）', out.slice(0, 10).every((n, i) => n !== names[i] && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(n.replace(/ +$/, ''))) && out[0] === 'CON_' && out[7] === 'con_.txt' && out.slice(11).join() === 'CONSOLE,lpt10' && out[10] === 'COM0', out.join('|'));
  const dec3 = new TextDecoder();
  const eng3 = fakeEngine();
  const ch = { ...C, skins: [{ id: 's1', name: 'x', pick: {} }, { id: 's2', name: 'x_walk', pick: {} }] };
  const un: RigAnimation = { ...mkAnim('user-www', 0.25, true), name: 'walk_jump', builtin: false };
  const anims3 = [un, JUMP];
  for (const kind of ['sheet', 'gif', 'apng'] as const) {
    const jb = job({ kind, sheetLayout: 'per-anim', animIds: ['user-www', 'jump'], skinIds: ['s1', 's2'] });
    const fs3 = await runExport(jb, ch, TEMPLATE, anims3, eng3, png);
    const nm = fs3.map((f) => f.name.toLowerCase());
    check(`${kind}: 重なる名前（<基>_<動き>）は _2 で分ける・zip に同じ名前を入れない`, new Set(nm).size === nm.length && nm.some((n) => /_2[._]/.test(n)), nm.join(','));
    if (kind === 'sheet') {
      const imgs = fs3.filter((f) => f.name.endsWith('.json')).map((f) => (JSON.parse(dec3.decode(f.data)) as { meta: { image: string } }).meta.image);
      const pngs = fs3.filter((f) => f.name.endsWith('.png')).map((f) => f.name);
      check('sheet: JSON が指す画像の名前は書き出した PNG の名前と同じ', imgs.length === pngs.length && imgs.every((i) => pngs.includes(i)), `${imgs.join()} / ${pngs.join()}`);
      check('sheet: 見積もりの名前も同じ', measureExport(jb, ch, TEMPLATE, anims3, eng3).sheets.map((x) => x.name).join() === pngs.join());
    }
  }
}

// ---- スキンの名前が「x」と「x_2」・大文字小文字だけ違うとき（Godot の 2 枚目のシート・Windows での展開）----
{
  const dec4 = new TextDecoder();
  const eng4: ExportEngine = { ...fakeEngine(), applySkin: (c) => c };
  const withSkins = (...names: string[]): RigCharacter => ({ ...C, skins: names.map((name, i) => ({ id: `k${i}`, name, pick: {} })) });
  const lower = (l: readonly string[]) => new Set(l.map((n) => n.toLowerCase())).size === l.length;
  for (const names of [['x', 'x_2'], ['x', 'x'], ['X', 'x_2', 'x_3']]) {
    const ch = withSkins(...names);
    const ids = names.map((_, i) => `k${i}`);
    const base = job({ kind: 'godot', animIds: ['walk', 'jump'], skinIds: ids });
    const one = measureExport(base, ch, TEMPLATE, ANIMS, eng4);
    const jb = { ...base, maxSheet: Math.max(one.cellW, one.cellH) * 2 }; // 1 枚に 4 コマまで → 1 スキンが 2 枚以上
    const fs4 = await runExport(jb, ch, TEMPLATE, ANIMS, eng4, png);
    const all = fs4.map((f) => f.name);
    const pngs = all.filter((n) => n.endsWith('.png'));
    const refs = fs4.filter((f) => f.name.endsWith('.tres')).map((f) => [...dec4.decode(f.data).matchAll(/path="([^"]+)"/g)].map((m) => m[1].split('/').pop()!));
    check(`godot: スキン ${names.join('・')}: 名前が重ならず・.tres は自分のシートだけを指す・見積もりと同じ`,
      refs.length === names.length && refs.every((r) => r.length > 1 && r.every((n) => pngs.includes(n))) && refs.flat().length === pngs.length && new Set(refs.flat()).size === pngs.length
      && lower(all) && measureExport(jb, ch, TEMPLATE, ANIMS, eng4).sheets.map((s) => s.name).join() === pngs.join(), all.join());
  }
  for (const [kind, layout] of [['frames', 'per-anim'], ['godot', 'per-anim'], ['sheet', 'all-in-one']] as const) {
    const out = (await runExport(job({ kind, sheetLayout: layout, animIds: ['walk'], skinIds: ['k0', 'k1'] }), withSkins('Red', 'red'), TEMPLATE, ANIMS, eng4, png)).map((f) => f.name);
    check(`${kind}: スキン Red と red は、大文字小文字を同じと見ても重ならない`, out.length > 0 && lower(out), out.slice(0, 4).join());
  }
}

function near2(a: number, b: number): boolean { return Math.abs(a - b) < 1e-3; }

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
