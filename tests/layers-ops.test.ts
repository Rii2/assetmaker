// Run with: node --experimental-strip-types --no-warnings tests/layers-ops.test.ts
// 出力 PNG は TEST_OUT（無ければ tests/out/layers-ops/）へ。
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { resize } from '../src/core/resample.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { runOp } from '../src/layers/ops.ts';
import { downscale2 } from '../src/layers/ops/ai-clean.ts';
import { OP_DEFAULTS, type AiFn, type AiRequest, type LayerOp, type LayerPixels, type OpContext, type OpOutput } from '../src/layers/types.ts';
import { ALPHA_EMPTY } from '../src/restore/alpha.ts';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/layers-ops/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
const FIX = new URL('./fixtures/restore/', import.meta.url);
async function loadPng(buf: Buffer): Promise<RGBAImage> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}
const fixture = async (n: string) => loadPng(readFileSync(new URL(n, FIX)));

// ---------------------------------------------------------------- 道具
const px = (img: RGBAImage, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]; };
const layer = (img: RGBAImage, left = 0, top = 0): LayerPixels => ({ data: new Uint8ClampedArray(img.data), width: img.width, height: img.height, left, top });
function make(w: number, h: number, f: (x: number, y: number) => number[]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
}
/** 円（4×4 の標本で AA）。AA の画素の色は円の色（ストレート）。外の透明画素の RGB は outRgb。 */
function disc(size: number, r: number, color: number[], outRgb: number[], hard = false): RGBAImage {
  const c = size / 2;
  return make(size, size, (x, y) => {
    let hit = 0;
    const N = hard ? 1 : 4;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const px_ = x + (sx + 0.5) / N, py = y + (sy + 0.5) / N;
      if (Math.hypot(px_ - c, py - c) <= r) hit++;
    }
    const a = Math.round((hit / (N * N)) * 255);
    return a === 0 ? [...outRgb, 0] : [...color, a];
  });
}
/** 透明画素（alpha < 8）の RGB を rgb にした複製。 */
function withTransparentRgb(img: RGBAImage, rgb: number[]): RGBAImage {
  const d = new Uint8ClampedArray(img.data);
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < ALPHA_EMPTY) { d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; }
  return { data: d, width: img.width, height: img.height };
}
const sameBytes = (a: Uint8ClampedArray, b: Uint8ClampedArray) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
function opaqueArea(img: RGBAImage): number { let s = 0; for (let i = 3; i < img.data.length; i += 4) s += img.data[i] / 255; return s; }
function variance(img: RGBAImage, x0: number, y0: number, x1: number, y1: number): number {
  let s = 0, s2 = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = px(img, x, y)[0]; s += v; s2 += v * v; n++; }
  return s2 / n - (s / n) ** 2;
}
/** 縁（0 < alpha < 255）とそれに接する不透明画素のうち、白（全チャンネル >= 235）か黒（全チャンネル <= 25）に近い物の数。 */
function badEdge(img: RGBAImage, whiteOnly = false): { bad: number; edge: number } {
  const { width: w, height: h, data } = img;
  const inSet = new Uint8Array(w * h);
  let edge = 0;
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] > 0 && data[i * 4 + 3] < 255) { inSet[i] = 1; edge++; }
  const set2 = new Uint8Array(inSet);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!inSet[i]) continue;
    if (x > 0 && data[(i - 1) * 4 + 3] === 255) set2[i - 1] = 1;
    if (x < w - 1 && data[(i + 1) * 4 + 3] === 255) set2[i + 1] = 1;
    if (y > 0 && data[(i - w) * 4 + 3] === 255) set2[i - w] = 1;
    if (y < h - 1 && data[(i + w) * 4 + 3] === 255) set2[i + w] = 1;
  }
  let bad = 0;
  for (let i = 0; i < w * h; i++) {
    if (!set2[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if ((r >= 235 && g >= 235 && b >= 235) || (!whiteOnly && r <= 25 && g <= 25 && b <= 25)) bad++;
  }
  return { bad, edge };
}
/** 縁の画素の色が color からどれだけ離れているか（最大の RGB 差）。 */
function maxEdgeDiff(img: RGBAImage, color: number[]): number {
  let m = 0;
  for (let i = 0; i < img.width * img.height; i++) {
    const a = img.data[i * 4 + 3];
    if (a > 8 && a < 255) for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(img.data[i * 4 + k] - color[k]));
  }
  return m;
}

const ctxBase: OpContext = { canvas: { width: 4000, height: 4000 }, render: renderSharp as unknown as OpContext['render'] };
const run = (op: LayerOp, src: LayerPixels, ctx: OpContext = ctxBase) => runOp(op, src, ctx);
const P = <K extends LayerOp['id']>(id: K, over: Partial<Extract<LayerOp, { id: K }>['params']> = {}) =>
  ({ id, params: { ...OP_DEFAULTS[id], ...over } }) as unknown as LayerOp;
const fakeAiBase: AiFn = async (input) => ({ image: resize(input, input.width * 2, input.height * 2), info: { engine: 'fake', model: 'fake', device: 'cpu', seconds: 0 } });

// ---------------------------------------------------------------- 目視用の書き出し
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(resolve(OUT, name));
}
/** 画像を緑の地に重ねる（白・黒のにじみが見える）。 */
function onGreen(img: RGBAImage, left: number, top: number, W: number, H: number): RGBAImage {
  const out = make(W, H, () => [40, 130, 90, 255]);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const X = x + left, Y = y + top;
    if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
    const o = (y * img.width + x) * 4, d = (Y * W + X) * 4, a = img.data[o + 3] / 255;
    for (let k = 0; k < 3; k++) out.data[d + k] = img.data[o + k] * a + out.data[d + k] * (1 - a);
  }
  return out;
}
/** 前 | 後 の全体（縮小）と、縁の拡大（6 倍・最近傍）を 1 枚に。 */
async function savePair(name: string, before: LayerPixels, after: OpOutput) {
  const pad = Math.max(0, before.left - after.left);
  const W = Math.max(before.width, after.image.width) + pad, H = Math.max(before.height, after.image.height) + pad;
  const b = onGreen(before, pad, pad, W, H);
  const a = onGreen(after.image, after.left - before.left + pad, after.top - before.top + pad, W, H);
  let cx = Math.floor(W / 2), cy = Math.floor(H / 2), found = false;
  for (let r = 0; r < Math.max(W, H) && !found; r += 2) {
    for (let x = cx - r; x <= cx + r && !found; x += 2) {
      for (const y of [cy - r, cy + r]) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const al = b.data[(y * W + x) * 4 + 3];
        const sx = x - pad, sy = y - pad;
        if (sx < 0 || sy < 0 || sx >= before.width || sy >= before.height) continue;
        const sa = before.data[(sy * before.width + sx) * 4 + 3];
        if (al && sa > 20 && sa < 235) { cx = x; cy = y; found = true; break; }
      }
    }
  }
  const Z = 40, S = 6;
  const zoom = (img: RGBAImage): RGBAImage => make(Z * S, Z * S, (x, y) => {
    const sx = Math.max(0, Math.min(img.width - 1, cx - Z / 2 + Math.floor(x / S))), sy = Math.max(0, Math.min(img.height - 1, cy - Z / 2 + Math.floor(y / S)));
    return px(img, sx, sy);
  });
  const sc = Math.min(1, 520 / Math.max(W, H));
  const bs = sc < 1 ? resize(b, Math.round(W * sc), Math.round(H * sc)) : b;
  const as = sc < 1 ? resize(a, Math.round(W * sc), Math.round(H * sc)) : a;
  const zb = zoom(b), za = zoom(a);
  const TW = Math.max(bs.width + as.width + 8, zb.width + za.width + 8), TH = bs.height + Z * S + 8;
  const sheet = make(TW, TH, () => [20, 20, 20, 255]);
  const blit = (src: RGBAImage, ox: number, oy: number) => { for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) sheet.data.set(px(src, x, y), ((oy + y) * TW + ox + x) * 4); };
  blit(bs, 0, 0); blit(as, bs.width + 8, 0);
  blit(zb, 0, bs.height + 8); blit(za, zb.width + 8, bs.height + 8);
  await writePng(name + '.png', sheet);
}

// ================================================================== 共通
const DISC_COLOR = [200, 60, 60];
const discT = disc(200, 70, DISC_COLOR, [0, 0, 0]);
const discW = withTransparentRgb(discT, [255, 255, 255]);
const discB = withTransparentRgb(discT, [0, 0, 0]);
check('試験の円: 縁の画素が円の色（にじみなし）', badEdge(discW).bad === 0 && badEdge(discW).edge > 100);

const ALL_IDS: LayerOp['id'][] = ['remove-bg', 'reduce', 'edges', 'denoise', 'redraw'];
{
  // 画素が全部透明
  const empty = layer(make(32, 32, () => [255, 255, 255, 3]), 5, 7);
  for (const id of ALL_IDS) {
    const r = await run(P(id), empty);
    check(`${id}: 全部透明 → skipped`, r.skipped === '画素がありません' && r.image === empty && r.left === 5 && r.top === 7);
  }
  // 入力を書き換えない・位置を保つ・縁に白黒が出ない
  for (const id of ALL_IDS) {
    for (const [tag, base] of [['白', discW], ['黒', discB]] as const) {
      const src = layer(base, 11, 13);
      const snap = new Uint8ClampedArray(src.data);
      const r = await run(P(id), src);
      check(`${id}（透明=${tag}）: 入力を書き換えない`, sameBytes(src.data, snap) && src.left === 11 && src.top === 13);
      if (id !== 'edges') check(`${id}（透明=${tag}）: 大きさと位置が同じ`, r.image.width === 200 && r.image.height === 200 && r.left === 11 && r.top === 13);
      if (r.skipped) continue; // 背景が既に透明など
      const be = badEdge(r.image);
      check(`${id}（透明=${tag}）: 縁に白・黒が出ない`, be.bad === 0, `bad=${be.bad} edge=${be.edge}`);
      let leak = 0;
      for (let i = 0; i < r.image.width * r.image.height; i++) if (r.image.data[i * 4 + 3] < ALPHA_EMPTY) {
        const o = i * 4; const v = [r.image.data[o], r.image.data[o + 1], r.image.data[o + 2]];
        if (v.every((c) => c >= 235) || v.every((c) => c <= 25)) leak++;
      }
      check(`${id}（透明=${tag}）: 透明画素の RGB が近くの色`, leak === 0, `leak=${leak}`);
    }
  }
  // 中止
  const ac = new AbortController(); ac.abort();
  for (const id of ALL_IDS) {
    let code = '';
    try { await run(P(id), layer(discW), { ...ctxBase, signal: ac.signal }); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    check(`${id}: 中止で cancelled`, code === 'cancelled');
  }
}

// ================================================================== remove-bg
{
  // 白地に青い円（AA）、円の中に白い穴
  const blue = [30, 90, 200];
  const sz = 200;
  const img = make(sz, sz, (x, y) => {
    let hit = 0, hole = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const X = x + (sx + 0.5) / 4, Y = y + (sy + 0.5) / 4;
      if (Math.hypot(X - 100, Y - 100) <= 70) hit++;
      if (Math.hypot(X - 100, Y - 100) <= 20) hole++;
    }
    const t = (hit - hole) / 16;
    return [Math.round(255 * (1 - t) + blue[0] * t), Math.round(255 * (1 - t) + blue[1] * t), Math.round(255 * (1 - t) + blue[2] * t), 255];
  });
  const src = layer(img);
  const r = await run(P('remove-bg', { contiguous: true }), src);
  check('remove-bg: 外側が透明', px(r.image, 2, 2)[3] === 0 && px(r.image, 197, 100)[3] === 0);
  check('remove-bg: 円の中は残る', px(r.image, 140, 100)[3] === 255 && px(r.image, 140, 100).slice(0, 3).join() === blue.join());
  check('remove-bg: contiguous で中の白い穴は残る', px(r.image, 100, 100)[3] === 255);
  check('remove-bg: note', /^背景 #ffffff を除きました（\d+%）$/.test(r.note ?? ''), r.note);
  const be = badEdge(r.image);
  check('remove-bg: 縁に白が出ない（にじみを引く）', be.bad === 0 && maxEdgeDiff(r.image, blue) < 40, `bad=${be.bad} edge=${be.edge} maxDiff=${maxEdgeDiff(r.image, blue)}`);
  const r2 = await run(P('remove-bg', { contiguous: false }), src);
  check('remove-bg: contiguous=false で穴も透明', px(r2.image, 100, 100)[3] === 0 && px(r2.image, 140, 100)[3] === 255);
  const r3 = await run(P('remove-bg', { feather: 0 }), src);
  const r4 = await run(P('remove-bg', { feather: 3 }), src);
  check('remove-bg: feather でアルファが増えない', opaqueArea(r4.image) <= opaqueArea(r3.image) + 1e-6 && opaqueArea(r4.image) > opaqueArea(r3.image) * 0.9, `${opaqueArea(r3.image).toFixed(0)} → ${opaqueArea(r4.image).toFixed(0)}`);
  const r5 = await run(P('remove-bg', {}), layer(r.image));
  check('remove-bg: 背景が既に透明 → skipped', r5.skipped === '背景は既に透明です');
  const flat = layer(make(60, 60, (x, y) => (x > 15 && x < 45 && y > 15 && y < 45 ? [200, 30, 30, 255] : [250, 250, 250, 255])));
  const f1 = await run(P('remove-bg', { tolerance: 0 }), flat);
  check('remove-bg: 許容 0 でも同じ色は除く', px(f1.image, 2, 2)[3] === 0 && px(f1.image, 30, 30)[3] === 255, f1.note);
  const f3 = await run(P('remove-bg', { tolerance: 0 }), layer(make(40, 40, (x) => (x < 20 ? [255, 255, 255, 255] : [254, 255, 255, 255]))));
  check('remove-bg: 縁にほぼ背景だけの絵は warn にならず全面除去 or 通知', f3.note !== undefined);
  const none = await run(P('remove-bg', { tolerance: 0 }), layer(make(40, 40, (x, y) => (x === 0 && y === 0 ? [255, 255, 255, 255] : [(x * 5) % 256, (y * 5) % 256, 90, 255]))));
  check('remove-bg: 背景らしい色が無いと warn', none.warn === true && none.note === '背景らしい色がほとんどありません', none.note);
  await savePair('remove-bg-synth', src, r);
}

// ================================================================== reduce
{
  const cols = [[220, 40, 40], [40, 160, 60], [40, 70, 220], [240, 220, 40]];
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const img = make(160, 120, (x, y) => {
    if (x < 8 || y < 8 || x >= 152 || y >= 112) return [255, 255, 255, 0];
    const c = cols[Math.floor((x - 8) / 36) % 4];
    return [c[0] + (rnd() - 0.5) * 24, c[1] + (rnd() - 0.5) * 24, c[2] + (rnd() - 0.5) * 24, 255];
  });
  const src = layer(img);
  const r = await run(P('reduce', { colors: 4, keepEdges: false }), src);
  const uniq = new Set<number>();
  let alphaSame = true;
  for (let i = 0; i < 160 * 120; i++) {
    if (r.image.data[i * 4 + 3] !== img.data[i * 4 + 3]) alphaSame = false;
    if (r.image.data[i * 4 + 3] >= ALPHA_EMPTY) uniq.add((r.image.data[i * 4] << 16) | (r.image.data[i * 4 + 1] << 8) | r.image.data[i * 4 + 2]);
  }
  check('reduce: 色数が N 以下（keepEdges=false）', uniq.size <= 4 && uniq.size >= 3, `colors=${uniq.size}`);
  check('reduce: アルファを変えない', alphaSame);
  check('reduce: note の形', /^[\d,]+ 色 → \d+ 色$|^4,096 色以上 → \d+ 色$/.test(r.note ?? ''), r.note);
  const two = layer(make(100, 40, (x) => {
    const t = Math.max(0, Math.min(1, (x - 49.5) / 2 + 0.5));
    return [Math.round(220 * (1 - t) + 30 * t), Math.round(40 * (1 - t) + 80 * t), Math.round(40 * (1 - t) + 210 * t), 255];
  }));
  const k0 = await run(P('reduce', { colors: 2, keepEdges: false }), two);
  const k1 = await run(P('reduce', { colors: 2, keepEdges: true }), two);
  const mid = (im: RGBAImage) => { let n = 0; const a = px(im, 5, 20), b = px(im, 95, 20); for (let x = 0; x < 100; x++) { const p = px(im, x, 20); if (p.join() !== a.join() && p.join() !== b.join()) n++; } return n; };
  check('reduce: keepEdges=false は中間色なし', mid(k0.image) === 0, `mid=${mid(k0.image)}`);
  check('reduce: keepEdges=true は境目の中間色を残す', mid(k1.image) >= 1, `mid=${mid(k1.image)}`);
  let err0 = 0, err1 = 0;
  for (let x = 0; x < 100; x++) for (let k = 0; k < 3; k++) { err0 += Math.abs(px(k0.image, x, 20)[k] - px(two, x, 20)[k]); err1 += Math.abs(px(k1.image, x, 20)[k] - px(two, x, 20)[k]); }
  check('reduce: keepEdges=true の方が元に近い', err1 < err0 * 0.6, `err ${err1} < ${err0}`);
  const A = px(k1.image, 5, 20), B = px(k1.image, 95, 20);
  let onLine = true;
  for (let x = 0; x < 100; x++) {
    const p = px(k1.image, x, 20);
    const t = (p[0] - A[0]) / (B[0] - A[0]);
    for (let k = 1; k < 3; k++) if (Math.abs(p[k] - (A[k] + t * (B[k] - A[k]))) > 2) onLine = false;
  }
  check('reduce: 中間色は 2 色を結ぶ線分上', onLine);
  await savePair('reduce-synth', src, r);
}

// ================================================================== edges
{
  const hard = disc(240, 90, DISC_COLOR, [255, 255, 255], true);
  const hardL = layer(hard, 20, 30);
  const a0 = opaqueArea(hard);
  for (const s of [1, 2, 3]) {
    const r = await run(P('edges', { smooth: s, defringe: false, shift: 0 }), hardL);
    const ratio = Math.abs(opaqueArea(r.image) - a0) / a0;
    check(`edges: smooth=${s} で面積の変化 1% 以内`, ratio < 0.01 && r.image.width === 240 && r.left === 20 && r.top === 30, `${(ratio * 100).toFixed(3)}%`);
    if (s === 2) {
      let mid0 = 0, mid1 = 0;
      for (let i = 3; i < hard.data.length; i += 4) { if (hard.data[i] > 0 && hard.data[i] < 255) mid0++; if (r.image.data[i] > 0 && r.image.data[i] < 255) mid1++; }
      check('edges: smooth で縁が中間のアルファを持つ', mid0 === 0 && mid1 > 300, `mid ${mid0} → ${mid1}`);
    }
  }
  const sr = await run(P('edges', { smooth: 1, defringe: false }), layer(discW, 4, 4));
  check('edges: AA 済みの円も面積 1% 以内', Math.abs(opaqueArea(sr.image) - opaqueArea(discW)) / opaqueArea(discW) < 0.01);
  const veil = layer(make(80, 80, (x, y) => (x >= 20 && x < 60 && y >= 20 && y < 60 ? [30, 30, 30, 100] : [255, 255, 255, 0])));
  const vr = await run(P('edges', { smooth: 3, defringe: false }), veil);
  check('edges: 半透明の面は硬くしない', px(vr.image, 40, 40)[3] === 100);

  const sg = await run(P('edges', { shift: 2, smooth: 0, defringe: false }), layer(discW, 50, 60));
  check('edges: shift=+2 で 4px 大きく left/top が 2 引かれる', sg.image.width === 204 && sg.image.height === 204 && sg.left === 48 && sg.top === 58, `${sg.image.width}x${sg.image.height} @${sg.left},${sg.top}`);
  check('edges: shift=+2 で面積が増える', opaqueArea(sg.image) > opaqueArea(discW) * 1.04);
  check('edges: shift=+2 の円は元の位置を保つ', px(sg.image, 102, 102)[3] === 255 && px(sg.image, 1, 1)[3] === 0);
  const ss = await run(P('edges', { shift: -2, smooth: 0, defringe: false }), layer(discW, 50, 60));
  check('edges: shift=-2 は同じ大きさで面積が減る', ss.image.width === 200 && ss.left === 50 && opaqueArea(ss.image) < opaqueArea(discW) * 0.96);
  check('edges: 縮めても広げても縁に白・黒が出ない', badEdge(ss.image).bad === 0 && badEdge(sg.image).bad === 0);

  // defringe: AA 画素が白地で合成されたままの円
  const fringed = make(200, 200, (x, y) => {
    const p = px(discT, x, y);
    if (p[3] > 0 && p[3] < 255) { const t = p[3] / 255; return [Math.round(255 * (1 - t) + p[0] * t), Math.round(255 * (1 - t) + p[1] * t), Math.round(255 * (1 - t) + p[2] * t), p[3]]; }
    return p;
  });
  const before = badEdge(fringed);
  const dr = await run(P('edges', { defringe: true, smooth: 0 }), layer(fringed));
  const after = badEdge(dr.image);
  check('edges: defringe で縁の色が円の色に戻る', maxEdgeDiff(dr.image, DISC_COLOR) <= 12 && maxEdgeDiff(fringed, DISC_COLOR) > 40, `${maxEdgeDiff(fringed, DISC_COLOR)} → ${maxEdgeDiff(dr.image, DISC_COLOR)} (white ${before.bad} → ${after.bad})`);
  check('edges: note', /^縁の [\d,]+ 画素を直しました$/.test(dr.note ?? ''), dr.note);
  const df = await run(P('edges', { defringe: false, smooth: 0 }), layer(fringed));
  check('edges: defringe=false は色を変えない', maxEdgeDiff(df.image, DISC_COLOR) > 40);
  const opaque = await run(P('edges'), layer(make(20, 20, () => [1, 2, 3, 255])));
  check('edges: 透明が無い → skipped', opaque.skipped === '透明な部分がありません');
  await savePair('edges-defringe-synth', layer(fringed), dr);
  await savePair('edges-smooth-synth', hardL, await run(P('edges', { smooth: 2, defringe: false }), hardL));
  await savePair('edges-grow-synth', layer(discW, 50, 60), sg);
}

// ================================================================== denoise
{
  let seed = 3;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const noisy = make(120, 80, (x) => { const base = x < 60 ? [60, 60, 200] : [230, 200, 60]; const n = (rnd() - 0.5) * 36; return [base[0] + n, base[1] + n, base[2] + n, 255]; });
  const src = layer(noisy);
  const r = await run(P('denoise', { level: 2 }), src);
  const v0 = variance(noisy, 5, 5, 50, 75), v1 = variance(r.image, 5, 5, 50, 75);
  check('denoise: 平らな所の分散が減る', v1 < v0 * 0.35, `${v0.toFixed(1)} → ${v1.toFixed(1)}`);
  const step = Math.abs(px(r.image, 70, 40)[0] - px(r.image, 50, 40)[0]);
  check('denoise: 境目は残る', step > 140, `step=${step}`);
  const r1 = await run(P('denoise', { level: 1 }), src), r3 = await run(P('denoise', { level: 3 }), src);
  check('denoise: level が上がるほど滑らか', variance(r3.image, 5, 5, 50, 75) <= variance(r1.image, 5, 5, 50, 75));
  check('denoise: note なし・アルファ保持', r.note === undefined && px(r.image, 3, 3)[3] === 255);
  const t = await run(P('denoise'), layer(discW));
  let alphaSame = true;
  for (let i = 3; i < discW.data.length; i += 4) if (t.image.data[i] !== discW.data[i]) alphaSame = false;
  check('denoise: 透明のある絵でアルファを保つ', alphaSame);
  await savePair('denoise-synth', src, r);
}

// ================================================================== ai-clean（偽の AI）
{
  const calls: { w: number; h: number; req: AiRequest; opaque: boolean }[] = [];
  const fakeAi: AiFn = async (input, req, signal) => {
    let opaque = true;
    for (let i = 3; i < input.data.length; i += 4) if (input.data[i] !== 255) opaque = false;
    calls.push({ w: input.width, h: input.height, req, opaque });
    return fakeAiBase(input, req, signal);
  };
  const ctx: OpContext = { ...ctxBase, ai: fakeAi };
  const bright = [230, 210, 60];
  const dT = disc(160, 60, bright, [0, 0, 0]);
  for (const [tag, base] of [['白', withTransparentRgb(dT, [255, 255, 255])], ['黒', dT]] as const) {
    calls.length = 0;
    const src = layer(base, 9, 4);
    const snap = new Uint8ClampedArray(src.data);
    const r = await run(P('ai-clean', { mode: 'illustration', denoise: 'denoise2', strength: 0.7 }), src, ctx);
    check(`ai-clean（透明=${tag}）: AI は 1 回・元の大きさ・不透明で渡す`, calls.length === 1 && calls[0].w === 160 && calls[0].h === 160 && calls[0].opaque, JSON.stringify(calls[0]?.req));
    check(`ai-clean（透明=${tag}）: scale 2・mode・denoise を渡す`, calls[0].req.scale === 2 && calls[0].req.mode === 'illustration' && calls[0].req.denoise === 'denoise2');
    check(`ai-clean（透明=${tag}）: 大きさと位置が変わらない・入力は無傷`, r.image.width === 160 && r.image.height === 160 && r.left === 9 && r.top === 4 && sameBytes(src.data, snap));
    let aSame = true;
    for (let i = 3; i < base.data.length; i += 4) if (r.image.data[i] !== base.data[i]) aSame = false;
    check(`ai-clean（透明=${tag}）: アルファは元のまま`, aSame);
    check(`ai-clean（透明=${tag}）: 縁が暗く・白くならない`, maxEdgeDiff(r.image, bright) <= 8 && badEdge(r.image).bad === 0, `maxDiff=${maxEdgeDiff(r.image, bright)}`);
    check(`ai-clean（透明=${tag}）: report と note`, r.report !== undefined && r.warn === (r.report.verdict === 'warn') && (/色のずれ 平均 [\d.]+/.test(r.note ?? '') === !r.warn), r.note);
  }
  // 2×2 平均はアルファ重み
  const big = make(4, 2, (x) => (x % 2 === 0 ? [200, 100, 50, 255] : [0, 0, 0, 0]));
  const sm = downscale2(big, 2, 1);
  check('ai-clean: 2×2 の平均はアルファを掛けた色', px(sm, 0, 0).slice(0, 3).join() === '200,100,50' && px(sm, 0, 0)[3] === 128, px(sm, 0, 0).join());
  // anime / general は denoise 'none'
  for (const mode of ['anime', 'general'] as const) {
    calls.length = 0;
    await run(P('ai-clean', { mode, denoise: 'denoise3' }), layer(dT), ctx);
    check(`ai-clean: mode=${mode} は denoise を 'none' にして渡す`, calls[0]?.req.denoise === 'none' && calls[0].req.mode === mode);
  }
  calls.length = 0;
  await run(P('ai-clean', { mode: 'illustration', denoise: 'conservative' }), layer(dT), ctx);
  check('ai-clean: illustration はそのまま渡す', calls[0]?.req.denoise === 'conservative');
  let code = '';
  try { await run(P('ai-clean'), layer(dT)); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('ai-clean: ctx.ai 無しで ai_unavailable', code === 'ai_unavailable');
  calls.length = 0;
  const small = await run(P('ai-clean'), layer(make(15, 40, () => [1, 2, 3, 255])), ctx);
  check('ai-clean: 16px 未満は skipped・AI を呼ばない', small.skipped === '小さすぎます（16px 未満）' && calls.length === 0);
  const huge = { data: new Uint8ClampedArray(4), width: 5000, height: 4000, left: 0, top: 0 } as LayerPixels;
  const hr = await run(P('ai-clean'), huge, ctx);
  check('ai-clean: 大きすぎは skipped', hr.skipped === '大きすぎます' && calls.length === 0);
  let e2 = '';
  try { await run(P('ai-clean'), layer(dT), { ...ctxBase, ai: async () => { throw Object.assign(new Error('x'), { code: 'gpu_busy' }); } }); } catch (e) { e2 = (e as { code?: string }).code ?? ''; }
  check('ai-clean: AI の失敗はそのまま投げる', e2 === 'gpu_busy');
  const ac = new AbortController();
  let sigSeen: AbortSignal | undefined;
  await run(P('ai-clean'), layer(dT), { ...ctxBase, signal: ac.signal, ai: async (i, r, s) => { sigSeen = s; return fakeAiBase(i, r, s); } });
  check('ai-clean: signal を AI へ渡す', sigSeen === ac.signal);
  const wsrc = layer(withTransparentRgb(dT, [255, 255, 255]));
  await savePair('ai-clean-synth', wsrc, await run(P('ai-clean'), wsrc, ctx));
}

// ================================================================== redraw
{
  const flat = make(120, 90, (x, y) => (x < 10 || y < 10 || x >= 110 || y >= 80 ? [255, 255, 255, 0] : x < 50 ? [220, 40, 40, 255] : x < 80 ? [40, 160, 60, 255] : [40, 70, 220, 255]));
  const r = await run(P('redraw', { colors: 3 }), layer(flat, 3, 4));
  check('redraw: 大きさと位置が同じ', r.image.width === 120 && r.image.height === 90 && r.left === 3 && r.top === 4);
  check('redraw: 面の色と透明が保たれる', px(r.image, 30, 40).slice(0, 3).join() === '220,40,40' && px(r.image, 65, 40)[3] === 255 && px(r.image, 2, 2)[3] === 0, px(r.image, 30, 40).join());
  check('redraw: 平らな絵の note', /^\d+ 色・\d+ 図形で描き直しました$/.test(r.note ?? '') && !r.warn, r.note);
  let seed = 5; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const photo = make(80, 80, () => [rnd() * 255, rnd() * 255, rnd() * 255, 255]);
  const pr = await run(P('redraw', { colors: 8 }), layer(photo));
  check('redraw: 平らでない絵は warn', pr.warn === true && pr.note === '塗りが平らでないため、色がまとまりました');
  let code = '';
  try { await run(P('redraw'), layer(flat), { canvas: ctxBase.canvas }); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('redraw: ctx.render 無しで internal', code === 'internal');
  await savePair('redraw-synth', layer(flat), r);

  // 半透明のぼかし（影・光）: 35% 超は skipped・10〜35% は warn つきで実行・それ未満は今までどおり
  const glow = make(100, 100, (x, y) => { const d = Math.hypot(x - 50, y - 50); return d > 48 ? [255, 255, 255, 0] : [90, 90, 255, Math.round(255 * Math.max(0, 1 - d / 48))]; });
  const gs = await run(P('redraw', { colors: 4 }), layer(glow, 7, 9));
  check('redraw: 半透明のぼかしは skipped', gs.skipped === '半透明のぼかしが多いため描き直せません' && gs.left === 7 && gs.top === 9, String(gs.skipped));
  // 平らな円の上に、外側 6 画素だけ半透明の縁を持つレイヤー（半透明は 10〜35%）
  const rim = make(100, 100, (x, y) => { const d = Math.hypot(x - 50, y - 50); return d > 48 ? [255, 255, 255, 0] : d > 40 ? [220, 40, 40, 120] : [220, 40, 40, 255]; });
  const rr = await run(P('redraw', { colors: 3 }), layer(rim));
  check('redraw: 半透明 10〜35% は実行して warn', !rr.skipped && rr.warn === true && rr.note === '半透明の部分は不透明になります', `${rr.note} skipped=${rr.skipped}`);
  const rimPhoto = make(80, 80, (x) => (x < 16 ? [rnd() * 255, rnd() * 255, rnd() * 255, 120] : [rnd() * 255, rnd() * 255, rnd() * 255, 255]));
  const rp = await run(P('redraw', { colors: 8 }), layer(rimPhoto));
  check('redraw: 半透明の注意は「平らでない」より優先', rp.warn === true && rp.note === '半透明の部分は不透明になります', rp.note);
  // 一様な半透明の円・不透明な円（縁だけ AA）・1px の半透明の線
  const half = make(100, 100, (x, y) => (Math.hypot(x - 50, y - 50) <= 45 ? [200, 40, 40, 128] : [255, 255, 255, 0]));
  const hs = await run(P('redraw', { colors: 3 }), layer(half));
  check('redraw: 一様に alpha 128 の円は skipped', hs.skipped === '半透明のぼかしが多いため描き直せません', String(hs.skipped));
  const aaDisc = disc(100, 40, [200, 40, 40], [255, 255, 255]);
  const ad = await run(P('redraw', { colors: 3 }), layer(aaDisc));
  check('redraw: 不透明な円（縁だけ AA）は注意なし', !ad.skipped && !ad.warn && /描き直しました/.test(ad.note ?? ''), `${ad.note} ${ad.skipped}`);
  const thin = make(100, 100, (x, y) => (y === 50 && x > 10 && x < 90 ? [20, 20, 20, 140] : (x === 30 && y > 10 && y < 90 ? [20, 20, 20, 90] : [255, 255, 255, 0])));
  const tl = await run(P('redraw', { colors: 2 }), layer(thin));
  check('redraw: 1px の半透明の線だけの絵は skipped にならず、半透明の注意も出ない', !tl.skipped && tl.note !== '半透明の部分は不透明になります', `${tl.note} ${tl.skipped}`);
  // 輪郭だけが半透明の絵（アンチエイリアス程度）は今までどおり
  check('redraw: 輪郭だけの半透明（アンチエイリアス）は今までの note', !!r.note && /描き直しました/.test(r.note));
}

// ================================================================== 実物の絵
{
  const full: Record<string, RGBAImage> = { t: await fixture('full-t.png'), w: await fixture('full-w.png') };
  console.log(`# fixture: full-t ${full.t.width}x${full.t.height}, full-w ${full.w.width}x${full.w.height}`);
  const ids: LayerOp['id'][] = ['remove-bg', 'reduce', 'edges', 'denoise', 'redraw', 'ai-clean'];
  for (const key of ['t', 'w']) {
    const base = full[key];
    const variants: [string, RGBAImage][] = key === 't' ? [['whitergb', withTransparentRgb(base, [255, 255, 255])], ['blackrgb', withTransparentRgb(base, [0, 0, 0])]] : [['', base]];
    for (const [tag, img] of variants) {
      const src = layer(img, 17, 23);
      const wo = key === 'w'; // 白地の絵は輪郭の黒が正しいので、背景の白だけ数える
      const be0 = badEdge(img, wo);
      for (const id of ids) {
        const snap = new Uint8ClampedArray(src.data);
        const r = await run(P(id), src, { ...ctxBase, ai: fakeAiBase });
        const label = `full-${key}${tag ? ' ' + tag : ''}: ${id}`;
        const sizeOk = r.image.width === img.width && r.image.height === img.height && r.left === 17 && r.top === 23;
        check(`${label}: 落ちない・大きさ・入力無傷`, sizeOk && sameBytes(src.data, snap), r.skipped ?? r.note ?? '');
        if (r.skipped) continue;
        const be = badEdge(r.image, wo);
        const limit = Math.ceil(be0.bad * 1.1) + 3;
        check(`${label}: 縁の白・黒が増えない`, be.bad <= limit, `before bad=${be0.bad}/${be0.edge} after bad=${be.bad}/${be.edge}`);
        await savePair(`full-${key}${tag ? '-' + tag : ''}-${id}`, src, r);
      }
    }
  }
}

// ================================================================== remove-bg: mode 'ai'（Phase 5・偽の matte）
{
  const { CutoutError } = await import('../src/cutout/types.ts');
  type MatteFn = NonNullable<OpContext['matte']>;
  const BLUE = [30, 90, 200];
  const sz = 200;
  // 白地に青い円（AA）。偽の AI は「円の中 = 255」のマスクを返す
  const img = make(sz, sz, (x, y) => {
    let hit = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (Math.hypot(x + (sx + 0.5) / 4 - 100, y + (sy + 0.5) / 4 - 100) <= 70) hit++;
    const t = hit / 16;
    return [0, 1, 2].map((k) => Math.round(255 * (1 - t) + BLUE[k] * t)).concat(255);
  });
  const fakeMask = (i: RGBAImage) => { const d = new Uint8Array(i.width * i.height); for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width; x++) d[y * i.width + x] = Math.hypot(x + 0.5 - i.width / 2, y + 0.5 - i.height / 2) <= 70 ? 255 : 0; return { data: d, width: i.width, height: i.height }; };
  const seen: string[] = [];
  const matteOk: MatteFn = async (i) => { seen.push(`${i.width}x${i.height}`); return { mask: fakeMask(i), info: { engine: 'fake', device: 'cpu', ms: 1 } }; };
  const OPAI = P('remove-bg', { mode: 'ai', feather: 1 });
  const src = layer(img, 7, 9);
  const snap = new Uint8ClampedArray(src.data);
  const r = await run(OPAI, src, { ...ctxBase, matte: matteOk });
  check('remove-bg ai: 入力を書き換えない・位置と大きさが同じ', sameBytes(src.data, snap) && r.left === 7 && r.top === 9 && r.image.width === sz && seen.join() === '200x200');
  check('remove-bg ai: 外側が透明・円の中は残る', px(r.image, 3, 3)[3] === 0 && px(r.image, 197, 100)[3] === 0 && px(r.image, 100, 100)[3] === 255 && px(r.image, 100, 100).slice(0, 3).join() === BLUE.join());
  check('remove-bg ai: note', /^AI で切り抜きました（残り \d+%）$/.test(r.note ?? '') && !r.skipped, r.note);
  const be = badEdge(r.image);
  check('remove-bg ai: 縁に白が出ない（フリンジ除去）', be.bad === 0 && be.edge > 100 && maxEdgeDiff(r.image, BLUE) < 40, `bad=${be.bad} edge=${be.edge} maxDiff=${maxEdgeDiff(r.image, BLUE)}`);
  let leakW = 0; for (let i = 0; i < sz * sz; i++) if (r.image.data[i * 4 + 3] < ALPHA_EMPTY && [0, 1, 2].every((k) => r.image.data[i * 4 + k] >= 235)) leakW++;
  check('remove-bg ai: 透明画素の RGB に白が残らない', leakW === 0, `leak=${leakW}`);
  const f0 = await run(P('remove-bg', { mode: 'ai', feather: 0 }), src, { ...ctxBase, matte: matteOk });
  const f3 = await run(P('remove-bg', { mode: 'ai', feather: 3 }), src, { ...ctxBase, matte: matteOk });
  check('remove-bg ai: feather でアルファが増えない', opaqueArea(f3.image) <= opaqueArea(f0.image) + 1e-6 && opaqueArea(f3.image) > opaqueArea(f0.image) * 0.9);
  // 元から透明な所は不透明にならない
  const holey = layer(make(sz, sz, (x, y) => (x < 40 ? [255, 255, 255, 0] : px(img, x, y))));
  const rh = await run(OPAI, holey, { ...ctxBase, matte: async (i) => ({ mask: { data: new Uint8Array(i.width * i.height).fill(255), width: i.width, height: i.height }, info: { engine: 'f', device: 'cpu', ms: 0 } }) });
  check('remove-bg ai: 元から透明な所は透明のまま（マスクが全部 255 でも）', px(rh.image, 10, 100)[3] === 0 && px(rh.image, 100, 100)[3] === 255);
  // ctx.matte が無い・小さい・空・マスクの失敗
  let code = '';
  try { await run(OPAI, src); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('remove-bg ai: ctx.matte が無いと ai_unavailable', code === 'ai_unavailable');
  seen.length = 0;
  const small = await run(OPAI, layer(make(15, 40, () => [10, 20, 30, 255])), { ...ctxBase, matte: matteOk });
  check('remove-bg ai: 16 画素未満の辺は skipped（AI を呼ばない）', small.skipped === '小さすぎます（16px 未満）' && seen.length === 0);
  const emptyAi = await run(OPAI, layer(make(32, 32, () => [255, 255, 255, 3])), { ...ctxBase, matte: matteOk });
  check('remove-bg ai: 空のレイヤーは skipped', emptyAi.skipped === '画素がありません' && seen.length === 0);
  for (const c of ['too_large', 'engine_failed', 'ai_unavailable', 'cancelled']) {
    let got = '';
    try { await run(OPAI, src, { ...ctxBase, matte: async () => { throw new CutoutError(c, c + ' です'); } }); } catch (e) { got = (e as { code?: string }).code ?? ''; }
    check(`remove-bg ai: matte の CutoutError(${c}) は同じ code の LayerOpError`, got === c);
  }
  // ほぼ全部（98% 以上）が透明になったら warn と「ほとんど消えました」
  const gone = await run(OPAI, src, { ...ctxBase, matte: async (i) => ({ mask: { data: new Uint8Array(i.width * i.height), width: i.width, height: i.height }, info: { engine: 'f', device: 'cpu', ms: 0 } }) });
  check('remove-bg ai: 98% 以上が透明なら warn と「ほとんど消えました」', gone.warn === true && /^ほとんど消えました/.test(gone.note ?? ''), `${gone.warn} ${gone.note}`);
  check('remove-bg ai: 普通の結果には warn が付かない', r.warn !== true);
  let bad = '';
  try { await run(OPAI, src, { ...ctxBase, matte: async () => ({ mask: { data: new Uint8Array(4), width: 2, height: 2 }, info: { engine: 'f', device: 'cpu' as const, ms: 0 } }) }); } catch (e) { bad = (e as { code?: string }).code ?? ''; }
  check('remove-bg ai: 結果の大きさが違うと engine_failed', bad === 'engine_failed');
  const ac = new AbortController(); ac.abort();
  let cc = ''; try { await run(OPAI, src, { ...ctxBase, matte: matteOk, signal: ac.signal }); } catch (e) { cc = (e as { code?: string }).code ?? ''; }
  check('remove-bg ai: 中止で cancelled', cc === 'cancelled');
  // 既定（mode 未指定・'color'）は今までと同じ
  const old = await run(P('remove-bg', {}), src, { ...ctxBase, matte: matteOk });
  const oldC = await run(P('remove-bg', { mode: 'color' }), src);
  check("remove-bg: mode 未指定・'color' は今までどおり（matte を呼ばない・同じ結果）", sameBytes(old.image.data, oldC.image.data) && /^背景 #ffffff を除きました/.test(old.note ?? ''));
  await savePair('remove-bg-ai-synth', src, r);
}

// ================================================================== 速さ（1300×1300）
{
  const base = await fixture('full-t.png');
  const big = resize(base, 1300, 1300);
  const src = layer(withTransparentRgb(big, [255, 255, 255]));
  const srcOpaque = layer(resize(await fixture('full-w.png'), 1300, 1300));
  const ids: LayerOp['id'][] = ['remove-bg', 'reduce', 'edges', 'denoise', 'redraw', 'ai-clean'];
  for (const id of ids) {
    let aiMs = 0;
    const ai: AiFn = async (i, r, s) => { const t = performance.now(); const x = await fakeAiBase(i, r, s); aiMs += performance.now() - t; return x; };
    const t0 = performance.now();
    const r = await run(P(id, id === 'edges' ? { shift: 2 } : {}), id === 'remove-bg' ? srcOpaque : src,{ ...ctxBase, ai });
    const ms = performance.now() - t0 - aiMs;
    const limited = id === 'redraw' || id === 'ai-clean';
    console.log(`# 1300x1300 ${id}: ${Math.round(ms)}ms${aiMs ? `（偽 AI ${Math.round(aiMs)}ms を除く）` : ''}${r.skipped ? ' skipped ' + r.skipped : ''}`);
    check(`速さ ${id}: 1300×1300 で 1 秒以内を目安`, limited || ms < 1000, `${Math.round(ms)}ms`);
  }
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
