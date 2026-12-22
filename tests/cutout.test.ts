// Run with: node --experimental-strip-types --no-warnings tests/cutout.test.ts
// Phase 5「背景の除去と線画」の処理の本体（src/cutout/*）の試験。出力 PNG は TEST_OUT（無ければ tests/out/cutout/）へ。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { createMatteFn, matte, type MatteCodec } from '../src/cutout/client.ts';
import { borderColor, keyMask } from '../src/cutout/key.ts';
import { extractLineArt } from '../src/cutout/lineart.ts';
import { applyStrokes, compose, growMask, maskFromAlpha, refineMask, shrinkMask } from '../src/cutout/mask.ts';
import { CutoutError, LINEART_DEFAULT, MATTE_MAX_PIXELS, type BrushStroke, type LineArtOptions, type Mask } from '../src/cutout/types.ts';
import { runOp } from '../src/layers/ops.ts';
import { createDocument } from '../src/psd-doc-worker.ts';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/cutout/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(resolve(OUT, name));
}

// ---------------------------------------------------------------- 道具
const px = (img: RGBAImage, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]; };
function make(w: number, h: number, f: (x: number, y: number) => number[]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
}
const solid = (w: number, h: number, c: number[]) => make(w, h, () => c);
const clone = (img: RGBAImage): RGBAImage => ({ data: new Uint8ClampedArray(img.data), width: img.width, height: img.height });
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const mk = (w: number, h: number, f: (x: number, y: number) => number): Mask => {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = f(x, y);
  return { data, width: w, height: h };
};
const area = (m: Mask) => { let s = 0; for (const v of m.data) s += v; return s / 255; };
const maskAt = (m: Mask, x: number, y: number) => m.data[y * m.width + x];
/** 4×4 の標本で作ったアンチエイリアスの円（0..1）。 */
function discCov(x: number, y: number, cx: number, cy: number, r: number): number {
  let hit = 0;
  for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (Math.hypot(x + (sx + 0.5) / 4 - cx, y + (sy + 0.5) / 4 - cy) <= r) hit++;
  return hit / 16;
}
const over = (img: RGBAImage, bg: number[]): RGBAImage => make(img.width, img.height, (x, y) => {
  const p = px(img, x, y), a = p[3] / 255;
  return [p[0] * a + bg[0] * (1 - a), p[1] * a + bg[1] * (1 - a), p[2] * a + bg[2] * (1 - a), 255];
});
const alphaCount = (img: RGBAImage, f: (a: number) => boolean) => { let n = 0; for (let i = 3; i < img.data.length; i += 4) if (f(img.data[i])) n++; return n; };

// 白地に青い円（AA）。円の中に白い穴。
const BLUE = [30, 90, 200];
const SZ = 200;
const discImg = make(SZ, SZ, (x, y) => {
  const t = discCov(x, y, 100, 100, 70) - discCov(x, y, 100, 100, 20);
  return [0, 1, 2].map((k) => Math.round(255 * (1 - t) + BLUE[k] * t)).concat(255);
});

// ================================================================== keyMask・borderColor
{
  const src = clone(discImg);
  const snap = new Uint8ClampedArray(src.data);
  const r = keyMask(src, { colors: 'border', tolerance: 12, contiguous: true });
  check('keyMask: 入力を書き換えない', sameBytes(src.data, snap));
  check('keyMask: 大きさ', r.mask.width === SZ && r.mask.height === SZ && r.mask.data.length === SZ * SZ);
  check('keyMask: 外側 0・円の中 255', maskAt(r.mask, 2, 2) === 0 && maskAt(r.mask, 197, 100) === 0 && maskAt(r.mask, 140, 100) === 255);
  check('keyMask: contiguous で中の白い穴は残る', maskAt(r.mask, 100, 100) === 255);
  check('keyMask: note と removed', /^背景 #ffffff を除きました（\d+%）$/.test(r.note) && r.removed > 0.5 && r.removed < 0.85, `${r.note} removed=${r.removed.toFixed(3)}`);
  const nc = keyMask(src, { colors: 'border', tolerance: 12, contiguous: false });
  check('keyMask: contiguous=false で穴も 0', maskAt(nc.mask, 100, 100) === 0 && maskAt(nc.mask, 140, 100) === 255);
  // remove-bg（Phase 2）と同じ規則: マスクが 0 の所は、remove-bg でも透明
  const rb = await runOp({ id: 'remove-bg', params: { tolerance: 12, contiguous: true, feather: 0 } }, { ...clone(src), left: 0, top: 0 }, { canvas: { width: 4000, height: 4000 } });
  let zeroButOpaque = 0, oneButGone = 0;
  for (let i = 0; i < SZ * SZ; i++) {
    if (r.mask.data[i] === 0 && rb.image.data[i * 4 + 3] !== 0) zeroButOpaque++;
    if (r.mask.data[i] === 255 && rb.image.data[i * 4 + 3] < 8) oneButGone++;
  }
  check('keyMask: remove-bg と同じ規則（0 の所は remove-bg でも透明・255 の所は消えない）', zeroButOpaque === 0 && oneButGone === 0, `zeroButOpaque=${zeroButOpaque} oneButGone=${oneButGone}`);
  const strict = keyMask(src, { colors: 'border', tolerance: 0, contiguous: true });
  check('keyMask: 許容 0 でも同じ色は除く', maskAt(strict.mask, 2, 2) === 0 && maskAt(strict.mask, 140, 100) === 255);

  const bc = borderColor(src);
  check('borderColor: 白', bc !== null && bc.r === 255 && bc.g === 255 && bc.b === 255);
  check('borderColor: 全部透明・0×0 は null', borderColor(solid(8, 8, [10, 10, 10, 0])) === null && borderColor({ data: new Uint8ClampedArray(0), width: 0, height: 0 }) === null);
  check('borderColor: 四辺で一番多い色', (() => { const c = borderColor(make(10, 10, (x, y) => (x === 0 || y === 0 || x === 9 ? [200, 0, 0, 255] : y === 9 ? [0, 0, 255, 255] : [0, 255, 0, 255]))); return c?.r === 200 && c.g === 0 && c.b === 0; })());

  // 色を選ぶ
  const white = keyMask(src, { colors: [{ r: 255, g: 255, b: 255 }], tolerance: 12, contiguous: false });
  check('keyMask pick: 選んだ色（白）を除く', maskAt(white.mask, 2, 2) === 0 && maskAt(white.mask, 100, 100) === 0 && maskAt(white.mask, 140, 100) === 255 && /^選んだ色 #ffffff を除きました（\d+%）$/.test(white.note), white.note);
  const none = keyMask(src, { colors: [{ r: 0, g: 255, b: 0 }], tolerance: 12, contiguous: false });
  check('keyMask pick: 無い色 → removed 0・note', none.removed === 0 && none.note === '除く色が見つかりませんでした' && area(none.mask) === SZ * SZ);
  const encl = keyMask(src, { colors: [{ r: 30, g: 90, b: 200 }], tolerance: 6, contiguous: true });
  check('keyMask pick: contiguous は縁につながっていない色を残す', encl.removed === 0 && maskAt(encl.mask, 140, 100) === 255, encl.note);
  const encl2 = keyMask(src, { colors: [{ r: 30, g: 90, b: 200 }], tolerance: 6, contiguous: false });
  check('keyMask pick: contiguous=false は円を消す', maskAt(encl2.mask, 140, 100) === 0 && maskAt(encl2.mask, 2, 2) === 255 && encl2.removed > 0.1);
  const two = keyMask(src, { colors: [{ r: 255, g: 255, b: 255 }, { r: 30, g: 90, b: 200 }], tolerance: 12, contiguous: false });
  check('keyMask pick: 2 色', maskAt(two.mask, 2, 2) === 0 && maskAt(two.mask, 140, 100) === 0 && two.removed > 0.95 && /2 色/.test(two.note), two.note);
  {
    const pal: [number, number, number][] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255]];
    const bands = make(60, 12, (x) => [...pal[Math.floor(x / 10)], 255]);
    const k4 = keyMask(bands, { colors: pal.slice(0, 4).map(([r, g, b]) => ({ r, g, b })), tolerance: 12, contiguous: false });
    const k6 = keyMask(bands, { colors: pal.map(([r, g, b]) => ({ r, g, b })), tolerance: 12, contiguous: false });
    check('keyMask pick: 色は先頭 4 色まで（5 色目以降は使わない・note に書く）', maskAt(k6.mask, 5, 5) === 0 && maskAt(k6.mask, 35, 5) === 0 && maskAt(k6.mask, 45, 5) === 255 && maskAt(k6.mask, 55, 5) === 255 && k6.note.endsWith('（5 色目以降は使いません）') && !k4.note.includes('5 色目'), `${k6.note} / ${maskAt(k6.mask, 45, 5)},${maskAt(k6.mask, 55, 5)}`);
  }
  check('keyMask pick: 色が 0 個', keyMask(src, { colors: [], tolerance: 12, contiguous: true }).removed === 0);

  // 元から透明な所は 0 のまま・不透明にしない
  const half = make(40, 40, (x) => (x < 20 ? [255, 255, 255, 0] : (x < 30 ? [255, 255, 255, 255] : [200, 30, 30, 255])));
  for (const o of [{ colors: 'border' as const, tolerance: 12, contiguous: true }, { colors: [{ r: 255, g: 255, b: 255 }], tolerance: 20, contiguous: false }]) {
    const k = keyMask(half, o);
    let opaqueOnTransparent = 0;
    for (let i = 0; i < 1600; i++) if (half.data[i * 4 + 3] < 8 && k.mask.data[i] !== 0) opaqueOnTransparent++;
    check(`keyMask: 元から透明な所は 0（${o.colors === 'border' ? 'border' : 'pick'}）`, opaqueOnTransparent === 0);
  }
  const clear = keyMask(solid(16, 16, [255, 255, 255, 0]), { colors: 'border', tolerance: 12, contiguous: true });
  check('keyMask: 背景が既に透明 → removed 0', clear.removed === 0 && clear.note === '背景は既に透明です' && area(clear.mask) === 0);
}

// ================================================================== maskFromAlpha・refineMask・applyStrokes
const discMask = mk(SZ, SZ, (x, y) => Math.round(discCov(x, y, 100, 100, 70) * 255));
{
  const img = make(10, 4, (x) => [1, 2, 3, x * 25]);
  const m = maskFromAlpha(img);
  check('maskFromAlpha', m.width === 10 && m.height === 4 && m.data[3] === 75 && m.data[9] === 225);

  const snap = new Uint8Array(discMask.data);
  const a0 = area(discMask);
  const shr = refineMask(discMask, { shift: -3, feather: 0, defringe: false });
  const grw = refineMask(discMask, { shift: 3, feather: 0, defringe: false });
  check('refineMask: 入力を書き換えない', sameBytes(discMask.data, snap));
  const expShr = Math.PI * 67 * 67, expGrw = Math.PI * 73 * 73;
  check('refineMask: 縮める/広げる（半径 ±3 の面積に 4% 以内）', Math.abs(area(shr) / expShr - 1) < 0.04 && Math.abs(area(grw) / expGrw - 1) < 0.04, `shrink=${(area(shr) / expShr).toFixed(3)} grow=${(area(grw) / expGrw).toFixed(3)} base=${(a0 / (Math.PI * 4900)).toFixed(3)}`);
  const frac = refineMask(discMask, { shift: 1.5, feather: 0, defringe: false });
  check('refineMask: 小数の shift は間になめらかにつながる', area(frac) > area(refineMask(discMask, { shift: 1, feather: 0, defringe: false })) && area(frac) < area(refineMask(discMask, { shift: 2, feather: 0, defringe: false })));
  check('refineMask: shift の面積が単調', area(refineMask(discMask, { shift: -5, feather: 0, defringe: false })) < area(shr) && area(shr) < a0 && a0 < area(grw) && area(grw) < area(refineMask(discMask, { shift: 5, feather: 0, defringe: false })));
  const same = refineMask(discMask, { shift: 0, feather: 0, defringe: false });
  check('refineMask: shift 0・feather 0 は同じ', sameBytes(same.data, discMask.data) && same.data !== discMask.data);
  // 縮めると階段にならない（縁の画素に中間値がある）
  let partial = 0; for (const v of shr.data) if (v > 8 && v < 247) partial++;
  check('refineMask: 縮めたあとも縁がなめらか（中間値の画素がある）', partial > 150, `partial=${partial}`);
  const fe = refineMask(discMask, { shift: 0, feather: 3, defringe: false });
  let inc = 0, zeroUp = 0;
  for (let i = 0; i < fe.data.length; i++) { if (fe.data[i] > discMask.data[i]) inc++; if (discMask.data[i] === 0 && fe.data[i] !== 0) zeroUp++; }
  let fp = 0; for (const v of fe.data) if (v > 8 && v < 247) fp++;
  check('refineMask: feather はマスクを増やさない・縁が広いぼかしになる', inc === 0 && zeroUp === 0 && fp > partial, `inc=${inc} partial=${partial}→${fp}`);
  // 端に触れるマスクは端で縮まない（端を延ばす）
  const full = mk(20, 20, () => 255);
  const fs = refineMask(full, { shift: -3, feather: 2, defringe: false });
  check('refineMask: 全面 255 は縮めても端が欠けない', fs.data.every((v) => v === 255));
  const e0 = refineMask({ data: new Uint8Array(0), width: 0, height: 0 }, { shift: 3, feather: 2, defringe: true });
  const e1 = refineMask(mk(1, 1, () => 255), { shift: -5, feather: 5, defringe: true });
  check('refineMask: 0×0・1×1', e0.width === 0 && e0.data.length === 0 && e1.data.length === 1 && e1.data[0] === 255);

  // ブラシ
  const base = mk(100, 100, () => 255);
  const bsnap = new Uint8Array(base.data);
  const er = applyStrokes(base, [{ mode: 'erase', radius: 10, hardness: 1, points: [50, 50] }]);
  check('applyStrokes: 入力を書き換えない', sameBytes(base.data, bsnap));
  check('applyStrokes: 点を打つと中心は 0・半径の外は変わらない', maskAt(er, 50, 50) === 0 && maskAt(er, 58, 50) === 0 && maskAt(er, 62, 50) === 255 && maskAt(er, 50, 38) === 255);
  const soft = applyStrokes(base, [{ mode: 'erase', radius: 20, hardness: 0, points: [50, 50] }]);
  const prof = [50, 55, 60, 65, 68].map((x) => maskAt(soft, x, 50));
  check('applyStrokes: hardness 0 は中心から外へなめらかに戻る', prof.every((v, i) => i === 0 || v >= prof[i - 1]) && prof[0] < 20 && prof[4] > 200 && prof[2] > 30 && prof[2] < 230, prof.join(','));
  const hard = applyStrokes(base, [{ mode: 'erase', radius: 20, hardness: 1, points: [50, 50] }]);
  let hp = 0; for (const v of hard.data) if (v > 8 && v < 247) hp++;
  check('applyStrokes: hardness 1 はくっきり（中間値は縁の 1 画素ぶんだけ）', hp > 0 && hp < 200 && maskAt(hard, 60, 50) === 0, `partial=${hp}`);
  const line = applyStrokes(base, [{ mode: 'erase', radius: 5, hardness: 1, points: [10, 50, 90, 50] }]);
  check('applyStrokes: 点と点の間を塗りつぶす', maskAt(line, 50, 50) === 0 && maskAt(line, 30, 52) === 0 && maskAt(line, 50, 60) === 255 && maskAt(line, 5, 50) < 12 && maskAt(line, 95, 50) === 255);
  const diag = applyStrokes(base, [{ mode: 'erase', radius: 4, hardness: 1, points: [5, 5, 95, 95] }]);
  check('applyStrokes: 斜めの長い線', maskAt(diag, 50, 50) === 0 && maskAt(diag, 50, 60) === 255 && maskAt(diag, 25, 26) === 0);
  // restore は limit を超えない
  const limit = mk(100, 100, (x) => (x < 50 ? 255 : 100));
  const cur = mk(100, 100, () => 0);
  const rs = applyStrokes(cur, [{ mode: 'restore', radius: 60, hardness: 1, points: [50, 50] }], limit);
  let over_ = 0; for (let i = 0; i < rs.data.length; i++) if (rs.data[i] > limit.data[i]) over_++;
  check('applyStrokes: restore は limit を超えない', over_ === 0 && maskAt(rs, 40, 50) === 255 && maskAt(rs, 60, 50) === 100 && maskAt(rs, 99, 99) === 0);
  const rs2 = applyStrokes(cur, [{ mode: 'restore', radius: 10, hardness: 1, points: [50, 50] }]);
  check('applyStrokes: limit が無い restore は 255 へ', maskAt(rs2, 50, 50) === 255);
  const rs3 = applyStrokes(mk(100, 100, () => 200), [{ mode: 'restore', radius: 10, hardness: 1, points: [50, 50] }], mk(100, 100, () => 120));
  check('applyStrokes: 今が limit より大きいときは増やさない（減らしもしない）', maskAt(rs3, 50, 50) === 200);
  const seq = applyStrokes(base, [{ mode: 'erase', radius: 10, hardness: 1, points: [50, 50] }, { mode: 'restore', radius: 10, hardness: 1, points: [50, 50] }]);
  let seqBad = 0;
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) if (Math.hypot(x + 0.5 - 50, y + 0.5 - 50) <= 8 && maskAt(seq, x, y) !== 255) seqBad++;
  check('applyStrokes: 消してから同じ筆で戻すと、筆の中は元に戻る（縁の半透明は掛け算で少し残る）', seqBad === 0 && maskAt(seq, 80, 80) === 255);
  // 変な入力
  const weird: BrushStroke[] = [
    { mode: 'erase', radius: 10, hardness: 1, points: [] },
    { mode: 'erase', radius: 10, hardness: 1, points: [5] },
    { mode: 'erase', radius: 10, hardness: 1, points: [Number.NaN, 4] },
    { mode: 'erase', radius: 10, hardness: 1, points: [-500, -500, -400, -300] },
    { mode: 'erase', radius: 1000, hardness: 5, points: [1e9, 1e9] },
  ];
  const wr = applyStrokes(base, weird);
  check('applyStrokes: 空・奇数・NaN・絵の外の筆でも落ちない・絵に触れない', sameBytes(wr.data, base.data));
  const big = applyStrokes(base, [{ mode: 'erase', radius: 200, hardness: 0.5, points: [50, 50, 60, 60] }]);
  check('applyStrokes: 半径 200（絵より大きい）でも動く', maskAt(big, 50, 50) < 5 && big.data.length === 10000);
  check('applyStrokes: 0×0', applyStrokes({ data: new Uint8Array(0), width: 0, height: 0 }, [{ mode: 'erase', radius: 5, hardness: 1, points: [1, 1] }]).data.length === 0);
}

// ================================================================== compose・フリンジ除去
{
  const km = keyMask(discImg, { colors: 'border', tolerance: 12, contiguous: true });
  const m = refineMask(km.mask, { shift: 0, feather: 0, defringe: true });
  const snapI = new Uint8ClampedArray(discImg.data), snapM = new Uint8Array(m.data);
  const plain = compose(discImg, m, { defringe: false });
  const fixed = compose(discImg, m, { defringe: true });
  check('compose: 入力を書き換えない', sameBytes(discImg.data, snapI) && sameBytes(m.data, snapM));
  let alphaDiff = 0;
  const ALPHA_EMPTY_T = 8;
  const alphaMinOf = (img: RGBAImage, i: number) => img.data[i * 4 + 3];
  // 契約: defringe なしは min(元のアルファ, マスク) そのもの（色も触らない）。defringe ありは縁の混ざりをほどくのでアルファを下げうる（上げない・縁の帯の外は変えない）
  let plainRgb = 0, raised = 0, farChanged = 0;
  const gone0 = new Uint8Array(SZ * SZ); for (let i = 0; i < SZ * SZ; i++) gone0[i] = m.data[i] < ALPHA_EMPTY_T ? 1 : 0;
  const nearGone = growMask(gone0.map((v) => v * 255), SZ, SZ, 8);
  for (let i = 0; i < SZ * SZ; i++) {
    if (alphaMinOf(plain, i) !== Math.min(discImg.data[i * 4 + 3], m.data[i])) alphaDiff++;
    if (plain.data[i * 4 + 3] >= ALPHA_EMPTY_T && (plain.data[i * 4] !== discImg.data[i * 4] || plain.data[i * 4 + 1] !== discImg.data[i * 4 + 1] || plain.data[i * 4 + 2] !== discImg.data[i * 4 + 2])) plainRgb++;
    if (fixed.data[i * 4 + 3] > Math.min(discImg.data[i * 4 + 3], m.data[i])) raised++;
    if (nearGone[i] < 128 && fixed.data[i * 4 + 3] >= ALPHA_EMPTY_T && (fixed.data[i * 4] !== discImg.data[i * 4] || fixed.data[i * 4 + 3] !== discImg.data[i * 4 + 3])) farChanged++;
  }
  check('compose: defringe なしはアルファ = min(元のアルファ, マスク)・色も 1 画素も変えない', alphaDiff === 0 && plainRgb === 0, `alphaDiff=${alphaDiff} rgb=${plainRgb}`);
  check('compose: defringe ありでもアルファを上げない・切り口から 8 画素より内側は 1 画素も変えない', raised === 0 && farChanged === 0, `raised=${raised} farChanged=${farChanged}`);
  // 縁の画素（円の縁 ±2 画素）の色の円の色からのずれ
  const edgeErr = (img: RGBAImage) => {
    let sum = 0, n = 0, worst = 0;
    for (let y = 0; y < SZ; y++) for (let x = 0; x < SZ; x++) {
      const d = Math.hypot(x + 0.5 - 100, y + 0.5 - 100);
      if (Math.abs(d - 70) > 2 || img.data[(y * SZ + x) * 4 + 3] < 8) continue;
      const p = px(img, x, y);
      const e = Math.max(Math.abs(p[0] - BLUE[0]), Math.abs(p[1] - BLUE[1]), Math.abs(p[2] - BLUE[2]));
      sum += e; n++; if (e > worst) worst = e;
    }
    return { mean: sum / n, worst, n };
  };
  const e0 = edgeErr(plain), e1 = edgeErr(fixed);
  check('フリンジ除去: 縁の色が内側の色に近づく（平均のずれが 1/4 以下・最大 30 以下）', e1.mean < e0.mean / 4 && e1.worst <= 30 && e0.mean > 20, `なし mean=${e0.mean.toFixed(1)} worst=${e0.worst} → あり mean=${e1.mean.toFixed(1)} worst=${e1.worst} (n=${e1.n})`);
  // 暗い下地・明るい下地に重ねたとき、白い縁取りが無い
  const bright = (img: RGBAImage, bg: number[]) => {
    const o = over(img, bg);
    let n = 0;
    for (let y = 0; y < SZ; y++) for (let x = 0; x < SZ; x++) {
      const d = Math.hypot(x + 0.5 - 100, y + 0.5 - 100);
      if (d < 66 || d > 72) continue;
      const p = px(o, x, y);
      if (p[0] > 150 && p[1] > 150 && p[2] > 150 && bg[0] < 100) n++;
    }
    return n;
  };
  check('フリンジ除去: 暗い下地に重ねても白い縁取りが無い', bright(plain, [20, 20, 40]) > 20 && bright(fixed, [20, 20, 40]) === 0, `なし=${bright(plain, [20, 20, 40])} あり=${bright(fixed, [20, 20, 40])}`);
  // 色を明示した背景
  const given = compose(discImg, m, { defringe: true, background: { r: 255, g: 255, b: 255 } });
  check('フリンジ除去: background を渡しても縁の色が近づく', edgeErr(given).mean < e0.mean / 2, `mean=${edgeErr(given).mean.toFixed(1)}`);
  // ソフトなマスク（ぼかし 3）でも白が残らない
  const soft = compose(discImg, refineMask(km.mask, { shift: 0, feather: 3, defringe: true }), { defringe: true });
  check('フリンジ除去: ぼかした縁（feather 3）でも暗い下地で白が出ない', bright(soft, [20, 20, 40]) === 0, `n=${bright(soft, [20, 20, 40])}`);
  // 広げたとき（reach）
  const grown = compose(discImg, refineMask(km.mask, { shift: 3, feather: 0, defringe: true }), { defringe: true, reach: 5 });
  check('フリンジ除去: 広げたあと reach = shift + 2 で背景の帯の白が出ない', bright(grown, [20, 20, 40]) === 0, `n=${bright(grown, [20, 20, 40])}`);
  // 透明の所の色
  let leak = 0, far = 0;
  for (let i = 0; i < SZ * SZ; i++) if (fixed.data[i * 4 + 3] < 8) {
    const v = [fixed.data[i * 4], fixed.data[i * 4 + 1], fixed.data[i * 4 + 2]];
    if (v.every((c) => c >= 235)) leak++;
    if (Math.abs(v[0] - BLUE[0]) > 60 || Math.abs(v[2] - BLUE[2]) > 60) far++;
  }
  check('compose: アルファ 0 の画素の RGB は近くの不透明な色（白が残らない）', leak === 0 && far === 0, `white=${leak} far=${far}`);
  // マスクが入力より大きい・小さいとき
  let thrown = false; try { compose(discImg, mk(10, 10, () => 255)); } catch (e) { thrown = e instanceof RangeError; }
  check('compose: 大きさが違うマスクは RangeError', thrown);
  // 元から透明な所をマスクで不透明にしない
  const tr = make(20, 20, (x) => [10, 20, 30, x < 10 ? 0 : 255]);
  const ct = compose(tr, mk(20, 20, () => 255), { defringe: true });
  check('compose: 元から透明な所は透明のまま', ct.data.every((v, i) => i % 4 !== 3 || (i / 4 | 0) % 20 >= 10 || v === 0) && px(ct, 15, 5)[3] === 255);
  // ぼけた輪郭（塗りの絵・拡大・JPEG・AI で復元した絵）: 縁の帯の混ざりをほどく（色 = 内側の色・アルファ = 下げる）
  {
    const S = 140, RAD = 45, BLUR = 6;
    const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
    const sOf = (x: number, y: number) => smooth((RAD + BLUR / 2 - Math.hypot(x + 0.5 - 70, y + 0.5 - 70)) / BLUR);
    const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    type Case = { name: string; B: (x: number, y: number) => number[]; F: number[]; masks: ('key' | 'key1' | 'soft')[] };
    const cases: Case[] = [
      { name: '白地・暗い絵', B: () => [255, 255, 255], F: [30, 20, 15], masks: ['key', 'key1', 'soft'] },
      { name: '青い背景・黄色い絵', B: () => [40, 90, 200], F: [230, 200, 60], masks: ['key', 'key1', 'soft'] },
      { name: '緑の背景・赤い絵', B: () => [30, 160, 60], F: [200, 40, 40], masks: ['key', 'key1', 'soft'] },
      { name: '黒い背景・白い服', B: () => [10, 10, 10], F: [250, 250, 250], masks: ['key', 'key1', 'soft'] },
      { name: 'グラデーションの背景（白 → 灰）・暗い絵', B: (x) => { const v = Math.round(255 - (x / S) * 70); return [v, v, v]; }, F: [30, 20, 15], masks: ['soft'] },
    ];
    for (const cs of cases) {
      const img = make(S, S, (x, y) => { const t = sOf(x, y), b = cs.B(x, y); return [0, 1, 2].map((c) => Math.round(t * cs.F[c] + (1 - t) * b[c])).concat(255); });
      const under = lum(cs.B(0, 0)) > 128 ? [17, 17, 17] : [238, 238, 238];
      for (const mk of cs.masks) {
        let m: Mask;
        if (mk === 'soft') m = { data: Uint8Array.from({ length: S * S }, (_, i) => Math.round(255 * smooth(((sOf(i % S, (i / S) | 0)) - 0.2) / 0.6))), width: S, height: S };
        else m = refineMask(keyMask(img, { colors: 'border', tolerance: 12, contiguous: true }).mask, { shift: 0, feather: mk === 'key1' ? 1 : 0, defringe: true });
        const gone = new Uint8Array(S * S).map((_, i) => (m.data[i] < ALPHA_EMPTY_T ? 255 : 0));
        const band = growMask(gone, S, S, 6);
        const plain = compose(img, m, { defringe: false }), fx = compose(img, m, { defringe: true });
        const fringe = (o: RGBAImage) => {
          let bad = 0, nb = 0;
          for (let i = 0; i < S * S; i++) {
            const a = o.data[i * 4 + 3];
            if (band[i] < 128 || gone[i] || a < ALPHA_EMPTY_T) continue;
            nb++;
            const c = [0, 1, 2].map((k) => (o.data[i * 4 + k] * a + under[k] * (255 - a)) / 255);
            // 下地 U と内側の色 F を結ぶ線分から 40 以上離れていれば、背景の色が混ざって見える（縁が目立つ）
            const vr = cs.F[0] - under[0], vg = cs.F[1] - under[1], vb = cs.F[2] - under[2];
            const t = Math.max(0, Math.min(1, ((c[0] - under[0]) * vr + (c[1] - under[1]) * vg + (c[2] - under[2]) * vb) / (vr * vr + vg * vg + vb * vb)));
            if (Math.hypot(c[0] - under[0] - t * vr, c[1] - under[1] - t * vg, c[2] - under[2] - t * vb) > 40) bad++;
          }
          return { bad, nb };
        };
        const f0 = fringe(plain), f1 = fringe(fx);
        check(`compose ぼけた輪郭 ${cs.name}・${mk}: 下地を ${under[0]} に替えても縁の帯に、内側の色と下地の間から 40 以上外れた（背景の色が混ざった）画素が出ない`, f1.nb > 100 && f1.bad <= f1.nb * 0.01, `ほどく前 ${f0.bad}/${f0.nb} → 後 ${f1.bad}/${f1.nb}`);
        if (mk === 'key') {
          let nb = 0, worst = 0, over4 = 0;
          for (let i = 0; i < S * S; i++) {
            const a = fx.data[i * 4 + 3];
            if (band[i] < 128 || gone[i] || a < ALPHA_EMPTY_T) continue;
            nb++;
            const b = cs.B(i % S, (i / S) | 0);
            let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs((fx.data[i * 4 + k] * a + b[k] * (255 - a)) / 255 - img.data[i * 4 + k]));
            if (d > 4) over4++; if (d > worst) worst = d;
          }
          check(`compose ぼけた輪郭 ${cs.name}: 元の背景に重ね直すと元の絵に戻る（縁の帯で各チャンネルの差 ≤ 4）`, nb > 100 && over4 <= nb * 0.03 && worst <= 10, `（keyMask の許容の外縁でマスク自身がアルファを下げた画素が残りを占める）差 > 4 は ${over4}/${nb}・最大 ${worst.toFixed(1)}`);
        }
      }
    }
    // 1 画素だけの明るい縁取りが背景にじかに接している: ぼけた輪郭と見分けがつかないので「ほどく」側。元の背景に重ねれば元どおり
    const rimImg = make(60, 60, (x, y) => (x >= 15 && x < 45 && y >= 15 && y < 45 ? (x === 15 ? [200, 200, 200, 255] : [20, 20, 20, 255]) : [255, 255, 255, 255]));
    const rimM = keyMask(rimImg, { colors: 'border', tolerance: 12, contiguous: true }).mask;
    const rimO = compose(rimImg, rimM, { defringe: true });
    const rp = px(rimO, 15, 30), ra = rp[3] / 255;
    const backOnWhite = [0, 1, 2].map((k) => rp[k] * ra + 255 * (1 - ra));
    check('compose: 背景にじかに接する 1 画素の明るい縁取りは「ほどく」側（元の背景に重ねると元の色・暗い下地に重ねても明るく残らない）', backOnWhite.every((v) => Math.abs(v - 200) <= 4) && rp[0] * ra + 17 * (1 - ra) < 120, `out=${rp} 白に重ねる=${backOnWhite.map(Math.round)}`);
  }
  // 内側の細部を潰さない（フリンジ除去は背景が混ざった画素だけ直す）
  for (const [nm, hl, baseC] of [['灰 90', [90, 90, 90, 255], [40, 40, 40, 255]], ['灰 150', [150, 150, 150, 255], [40, 40, 40, 255]], ['淡いピンクの線', [235, 150, 150, 255], [200, 20, 20, 255]], ['暗い髪の縁取り 200', [200, 200, 200, 255], [20, 20, 20, 255]]] as [string, number[], number[]][]) {
    const WHT = [255, 255, 255, 255];
    const fi = make(60, 60, (x, y) => { if (!(x >= 15 && x < 45 && y >= 15 && y < 45)) return WHT; return x === 16 ? hl : baseC; });
    const fk = keyMask(fi, { colors: 'border', tolerance: 12, contiguous: true });
    for (const feather of [1, 2]) {
      const fm = refineMask(fk.mask, { shift: 0, feather, defringe: true });
      const fo = compose(fi, fm, { defringe: true });
      const kept = [0, 1, 2].every((c) => Math.abs(px(fo, 16, 30)[c] - hl[c]) <= 8);
      let changedInside = 0;
      for (let y = 16; y < 44; y++) for (let x = 16; x < 44; x++) { // 切り口の 1 画素目（縁）より内側
        const a = px(fi, x, y), b = px(fo, x, y);
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) changedInside++;
      }
      check(`compose defringe: 切り口の内側の細部の色を変えない（${nm}・feather ${feather}）`, kept && changedInside === 0, `line=${px(fo, 16, 30)} changed=${changedInside}`);
    }
  }
  // 筆の見た目: 力ずくの距離計算（元の規則・点を間引かない）との最大の差
  {
    const W = 160;
    const brute = (st: BrushStroke) => {
      const cov = new Uint8Array(W * W);
      const r = Math.max(0.5, Math.min(200, st.radius)), inner = r * st.hardness, wdt = Math.max(1, r - inner), reach = r + 0.5;
      for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
        let best = Infinity;
        const P = st.points;
        for (let i = 0; i + 1 < P.length; i += 2) {
          const ax = P[i], ay = P[i + 1], bx = i + 3 < P.length ? P[i + 2] : ax, by = i + 3 < P.length ? P[i + 3] : ay;
          const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
          let t = l2 > 0 ? ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
          best = Math.min(best, Math.hypot(x + 0.5 - ax - t * dx, y + 0.5 - ay - t * dy));
        }
        if (best >= reach) continue;
        let c = Math.min(1, (reach - best) / wdt);
        if (st.hardness < 1) c = c * c * (3 - 2 * c);
        cov[y * W + x] = Math.round(c * 255);
      }
      return cov;
    };
    const pathPts = (n: number, ox: number, oy: number, rad: number) => { const p: number[] = []; for (let i = 0; i < n; i++) { const t = i / (n - 1); p.push(ox + t * 90 + Math.sin(t * 9) * rad, oy + Math.cos(t * 7) * rad + t * 20); } return p; };
    for (const [hd, rad] of [[1, 6], [0.5, 12], [0, 20], [0.8, 3]] as [number, number][]) {
      const st: BrushStroke = { mode: 'erase', radius: rad, hardness: hd, points: pathPts(120, 30, 60, 25) };
      const got = applyStrokes(mk(W, W, () => 255), [st]);
      const want = brute(st);
      let maxd = 0; for (let i = 0; i < want.length; i++) maxd = Math.max(maxd, Math.abs((255 - got.data[i]) - want[i]));
      check(`筆: 半径 ${rad}・硬さ ${hd} の結果が力ずくの計算と 8 以内（間引き・粗い計算をしても見た目が変わらない）`, maxd <= 8, `最大の差 ${maxd}`);
    }
    // 画像の外へ大きくはみ出す筆も同じ結果（座標を切り詰めて形を変えていない）
    const far: BrushStroke = { mode: 'erase', radius: 12, hardness: 0.5, points: [-1e6, 80, 1e6, 90, 80, -1e5, 70, 1e5] };
    const gf = applyStrokes(mk(W, W, () => 255), [far]);
    const wf = brute(far);
    let md = 0; for (let i = 0; i < wf.length; i++) md = Math.max(md, Math.abs((255 - gf.data[i]) - wf[i]));
    check('筆: 座標が極端に大きくても形が変わらない', md <= 8, `最大の差 ${md}`);
  }
  let thrownLim = false; try { applyStrokes(mk(20, 20, () => 255), [{ mode: 'restore', radius: 3, hardness: 1, points: [5, 5] }], mk(10, 10, () => 255)); } catch (e) { thrownLim = e instanceof RangeError; }
  check('applyStrokes: 大きさが違う limit は RangeError（黙って無視しない）', thrownLim);
  const c0 = compose({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, { data: new Uint8Array(0), width: 0, height: 0 }, { defringe: true });
  const c1 = compose(solid(1, 1, [9, 8, 7, 255]), mk(1, 1, () => 0), { defringe: true });
  const c2 = compose(solid(1, 1, [9, 8, 7, 255]), mk(1, 1, () => 255), { defringe: true });
  check('compose: 0×0・1×1', c0.data.length === 0 && c1.data[3] === 0 && c2.data[3] === 255 && c2.data[0] === 9);
  const allT = compose(solid(8, 8, [255, 255, 255, 0]), mk(8, 8, () => 255), { defringe: true });
  const allO = compose(solid(8, 8, [10, 20, 30, 255]), mk(8, 8, () => 255), { defringe: true });
  check('compose: 全部透明・全部不透明の 1 色', alphaCount(allT, (a) => a === 0) === 64 && sameBytes(allO.data, solid(8, 8, [10, 20, 30, 255]).data));
}

// ================================================================== 線画
const W200 = 200;
const LA = (o: Partial<LineArtOptions> = {}): LineArtOptions => ({ ...LINEART_DEFAULT, ...o });
/** 白地。太い黒のベタ（40×40）・横線（太さ 3.0・y = 100.3..103.3 のアンチエイリアス）・縦線（太さ 2）。 */
function lineImg(): RGBAImage {
  return make(W200, W200, (x, y) => {
    let c = 0;
    if (x >= 20 && x < 60 && y >= 20 && y < 60) c = 1;
    const cov = (lo: number, hi: number, v: number) => Math.max(0, Math.min(v + 1, hi) - Math.max(v, lo));
    if (x >= 80 && x < 180) c = Math.max(c, cov(100.3, 103.3, y));
    if (y >= 120 && y < 190) c = Math.max(c, cov(50, 52, x));
    const v = Math.round(255 * (1 - c));
    return [v, v, v, 255];
  });
}
{
  const src = lineImg();
  const snap = new Uint8ClampedArray(src.data);
  const r = extractLineArt(src, LA());
  check('extractLineArt: 入力を書き換えない・同じ大きさ', sameBytes(src.data, snap) && r.image.width === W200 && r.image.height === W200 && r.mask.width === W200);
  check('extractLineArt: auto の resolved（太さ = max(3, 長辺×1.2%)・暗さ ≤ 0.35）', r.resolved.maxWidth === 3 && r.resolved.maxLightness > 0 && r.resolved.maxLightness <= 0.35, JSON.stringify(r.resolved));
  const aAt = (x: number, y: number) => px(r.image, x, y)[3];
  check('extractLineArt: 太い黒ベタは線にしない', aAt(40, 40) === 0 && aAt(25, 25) === 0 && aAt(55, 30) === 0);
  check('extractLineArt: 細い線の芯は不透明', aAt(130, 101) >= 250 && aAt(130, 102) >= 250 && aAt(50, 150) >= 250 && aAt(51, 150) >= 250);
  const top = aAt(130, 100), bot = aAt(130, 103);
  check('extractLineArt: アンチエイリアスをなめらかなまま残す（縁の画素は中間のアルファ）', top > 40 && top < 235 && bot > 15 && bot < 200 && top > bot, `y100=${top} y103=${bot}`);
  const ringImg = make(W200, W200, (x, y) => { const c = discCov(x, y, 100, 100, 60) - discCov(x, y, 100, 100, 57); const v = Math.round(255 * (1 - c)); return [v, v, v, 255]; });
  const rr = extractLineArt(ringImg, LA());
  const distinct = new Set<number>(); for (let i = 3; i < rr.image.data.length; i += 4) distinct.add(rr.image.data[i]);
  check('extractLineArt: 2 値にしない（円の線のアルファの種類が多い）', distinct.size > 8 && rr.coverage > 0.02, `distinct=${distinct.size} cov=${rr.coverage.toFixed(3)}`);
  check('extractLineArt: mask はアルファと同じ・coverage', sameBytes(Array.from(r.mask.data), Array.from({ length: W200 * W200 }, (_, i) => r.image.data[i * 4 + 3])) && r.coverage > 0.005 && r.coverage < 0.02 && r.note === undefined, `coverage=${r.coverage.toFixed(4)}`);
  check('extractLineArt: 元の色（線の色は黒・縁の画素も混ざった灰色にならない）', px(r.image, 130, 101).slice(0, 3).every((v) => v < 10) && px(r.image, 130, 100).slice(0, 3).every((v) => v < 30), `${px(r.image, 130, 100)}`);
  // 色・背景
  const rc = extractLineArt(src, LA({ color: { r: 200, g: 40, b: 40 } }));
  check('extractLineArt: 色を指定', px(rc.image, 130, 101).slice(0, 4).join() === '200,40,40,255' && px(rc.image, 130, 100)[0] === 200 && px(rc.image, 130, 100)[3] === top);
  const rw = extractLineArt(src, LA({ background: 'white' }));
  check('extractLineArt: 白背景（全部不透明・線の外は白）', alphaCount(rw.image, (a) => a === 255) === W200 * W200 && px(rw.image, 5, 5).join() === '255,255,255,255' && px(rw.image, 130, 101)[0] < 10);
  const rwc = extractLineArt(src, LA({ background: 'white', color: { r: 0, g: 0, b: 255 } }));
  check('extractLineArt: 白背景・色つき（縁は白と混ぜる）', px(rwc.image, 130, 101).join() === '0,0,255,255' && px(rwc.image, 130, 100)[0] > 20 && px(rwc.image, 130, 100)[2] === 255);
  // 太さ
  const th2 = extractLineArt(src, LA({ thickness: 2 })), thm = extractLineArt(src, LA({ thickness: -1 }));
  check('extractLineArt: thickness（太く / 細く）', th2.coverage > r.coverage * 1.5 && thm.coverage < r.coverage * 0.8 && thm.coverage > 0, `${thm.coverage.toFixed(4)} < ${r.coverage.toFixed(4)} < ${th2.coverage.toFixed(4)}`);
  check('extractLineArt: 太くした線も黒（にじまない）', px(th2.image, 130, 98)[3] > 128 && px(th2.image, 130, 98).slice(0, 3).every((v) => v < 40));
  // 太さの上限
  const fat = make(W200, W200, (_x, y) => (y >= 90 && y < 102 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const fatDefault = extractLineArt(fat, LA({ maxWidth: 16 })), fatThin = extractLineArt(fat, LA({ maxWidth: 6 }));
  check('extractLineArt: maxWidth（12px の帯は 16 なら線・6 なら線にしない）', fatDefault.coverage > 0.05 && fatThin.coverage === 0 && fatThin.note === '線が見つかりませんでした', `${fatDefault.coverage.toFixed(3)} / ${fatThin.coverage}`);
  // 暗さの上限
  const gray = make(W200, W200, (_x, y) => (y >= 100 && y < 103 ? [130, 130, 130, 255] : [255, 255, 255, 255]));
  check('extractLineArt: maxLightness（灰色の線は 0.3 では線にならず 0.7 ではなる）', extractLineArt(gray, LA({ maxLightness: 0.3 })).coverage === 0 && extractLineArt(gray, LA({ maxLightness: 0.7 })).coverage > 0.01);

  // 濃さ（maxLightness）を上げても線は減らない（低い濃さの線 ⊆ 高い濃さの線）。中間色のベタと細い黒線が重なる絵で
  {
    const fillLine = make(W200, W200, (x, y) => {
      let v = 245;
      if (x >= 40 && x < 160 && y >= 40 && y < 160) v = 110 + ((x * 7 + y * 3) % 9); // 中間色のベタ（きれいな無地ではなく少しゆらす）
      if (y >= 99 && y < 101 && x >= 20 && x < 180) v = 25; // その上を横切る細い黒線（太さ 2）
      if (x >= 98 && x < 100 && y >= 10 && y < 190) v = 25; // 縦の細い黒線（太さ 2）
      return [v, v, v, 255];
    });
    const check01 = (img: RGBAImage, o: Partial<LineArtOptions>) => {
      let prev: Mask | null = null, prevCov = -1, subset = true, mono = true, worst = '';
      for (let l = 1; l <= 10; l++) {
        const r = extractLineArt(img, LA({ ...o, maxLightness: l / 10 }));
        if (prev) for (let i = 0; i < r.mask.data.length; i++) if (prev.data[i] > r.mask.data[i] + 2) { subset = false; worst = `濃さ ${l / 10} で画素 ${i} が消えた`; break; }
        if (r.coverage < prevCov - 1e-9) { mono = false; worst = `濃さ ${l / 10} で coverage が ${prevCov} → ${r.coverage}`; }
        prev = r.mask; prevCov = r.coverage;
      }
      return { ok: subset && mono, worst };
    };
    const a = check01(fillLine, { maxWidth: 6 });
    check('extractLineArt: 濃さを 0.1 刻みで上げても線の面積は減らず、前の線は次の線に含まれる（中間色のベタ＋細い線・太さ固定）', a.ok, a.worst);
    const b = check01(fillLine, {});
    check('extractLineArt: 同上（太さ auto）', b.ok, b.worst);
    const lo = extractLineArt(fillLine, LA({ maxLightness: 0.3, maxWidth: 6 })), hi = extractLineArt(fillLine, LA({ maxLightness: 0.7, maxWidth: 6 }));
    const alphaHi = (x: number, y: number) => px(hi.image, x, y)[3];
    check('extractLineArt: 濃さ 0.7 でも中間色のベタの中は線にしない・線は残る', alphaHi(70, 70) === 0 && alphaHi(130, 130) === 0 && alphaHi(130, 99) >= 250 && alphaHi(99, 60) >= 250 && hi.coverage >= lo.coverage, `lo=${lo.coverage.toFixed(4)} hi=${hi.coverage.toFixed(4)}`);
    // 実物のクマ（320×320・白地）でも
    const bearPath = fileURLToPath(new URL('./fixtures/restore/full-w.png', import.meta.url));
    if (existsSync(bearPath)) {
      const { data, info } = await sharp(bearPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const bear: RGBAImage = { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
      const bc = check01(bear, { maxWidth: 12 });
      check('extractLineArt: 同上（実物のクマ 320×320・太さ 12）', bc.ok, bc.worst);
      const bd = check01(bear, {});
      check('extractLineArt: 同上（実物のクマ・太さ auto）', bd.ok, bd.worst);
      const bhi = extractLineArt(bear, LA({ maxLightness: 1 }));
      check('extractLineArt: 濃さ 1.0 でも線が見つかる（従来は見つからなかった）', bhi.coverage > 0.02 && bhi.note === undefined, `coverage=${bhi.coverage.toFixed(4)}`);
      // 既定（自動）では、インクそのものの暗い面は不透明のまま（灰色のまだらにならない）。縁だけが被覆どおり薄くなる。
      // 直す前（ce3a539）の値: 不透明（255）の画素 4701・coverage 0.0717。縁の被覆だけを薄くする直し（5d6ebfd）では 3118・0.0523 まで落ちた
      const bauto = extractLineArt(bear, LA());
      let b255 = 0;
      for (const v of bauto.mask.data) if (v === 255) b255++;
      check('extractLineArt: 既定（自動）で、インクの暗さの画素は不透明のまま（実物のクマ。不透明 ≥ 4466 = 従来 4701 の 95%・coverage ≥ 従来の 85%）', b255 >= 4466 && bauto.coverage >= 0.0717 * 0.85, `不透明 ${b255}・coverage=${bauto.coverage.toFixed(4)}`);
    }
    // 線のない絵（なめらかなグラデーション）は、濃さを最大にしても線にしない
    const grad = make(W200, W200, (x, y) => { const v = Math.round(60 + (x + y) * 0.45); return [v, v, v, 255]; });
    check('extractLineArt: 線のない絵（グラデーション）は濃さ 1.0 でも線を拾わない', extractLineArt(grad, LA({ maxLightness: 1 })).coverage < 0.002, `coverage=${extractLineArt(grad, LA({ maxLightness: 1 })).coverage}`);

    // 濃さを上げても縁が階段状にならない: 塗りの上の斜めの線と円の輪（8×8 の超サンプリングの理想の被覆と比べる）
    const SS = 8;
    const ideal = new Float32Array(W200 * W200);
    for (let y = 0; y < W200; y++) for (let x = 0; x < W200; x++) {
      let k = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const qx = x + (sx + 0.5) / SS, qy = y + (sy + 0.5) / SS;
        const onLine = Math.abs(0.45 * qx - qy + 20) / Math.sqrt(0.45 * 0.45 + 1) <= 1.25 && qx > 10 && qx < 190; // 斜めの線（太さ 2.5）
        const onRing = Math.abs(Math.hypot(qx - 100, qy - 120) - 50) <= 1.25; // 円の輪（半径 50・太さ 2.5）
        if (onLine || onRing) k++;
      }
      ideal[y * W200 + x] = k / (SS * SS);
    }
    const synth = (fill: number, line: number) => make(W200, W200, (x, y) => { const v = Math.round(fill * (1 - ideal[y * W200 + x]) + line * ideal[y * W200 + x]); return [v, v, v, 255]; });
    for (const [fill, line] of [[150, 20], [200, 40], [235, 0]] as const) {
      const img = synth(fill, line);
      for (const dens of [0.7, 0.85, 1]) {
        const r = extractLineArt(img, LA({ maxLightness: dens }));
        let err = 0, nE = 0, midIdeal = 0, midGot = 0, sumA = 0, sumC = 0;
        for (let i = 0; i < W200 * W200; i++) {
          const a = r.mask.data[i] / 255, c = ideal[i];
          sumA += a; sumC += c;
          if (a > 0 || c > 0) { err += Math.abs(a - c); nE++; }
          if (c > 0 && c < 1) { midIdeal++; if (r.mask.data[i] > 0 && r.mask.data[i] < 255) midGot++; }
        }
        const label = `塗り ${fill}・線 ${line}・濃さ ${dens}`;
        check(`extractLineArt: 縁になめらかなアルファがある（${label}）`, midGot / midIdeal >= 0.45, `中間のアルファの割合 ${(midGot / midIdeal).toFixed(2)}（理想で縁の ${midIdeal} 画素）`);
        check(`extractLineArt: 理想の被覆との差が小さい（${label}）`, err / nE <= 0.1 && sumA / sumC > 0.9 && sumA / sumC < 1.2, `平均の絶対差 ${(err / nE).toFixed(3)}・面積の比 ${(sumA / sumC).toFixed(3)}`);
      }
    }
    // 画素ごとのアルファも、濃さを上げて減らない（丸め以外の許容なし）
    {
      const img = synth(150, 20);
      let prev: Mask | null = null, bad = '';
      for (let l = 1; l <= 20; l++) {
        const r = extractLineArt(img, LA({ maxLightness: l / 20 }));
        if (prev && !bad) for (let i = 0; i < r.mask.data.length; i++) if (r.mask.data[i] < prev.data[i]) { bad = `濃さ ${l / 20} で画素 ${i} のアルファが ${prev.data[i]} → ${r.mask.data[i]}`; break; }
        prev = r.mask;
      }
      check('extractLineArt: 画素ごとのアルファが、濃さを 0.05 刻みで上げても減らない（塗りの上の斜めの線と円）', bad === '', bad);
    }
  }

  // 途切れをつなぐ
  const gapImg = make(W200, W200, (x, y) => (y >= 100 && y < 103 && (x < 90 || x >= 94) && x > 20 && x < 170 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const g0 = extractLineArt(gapImg, LA()), g4 = extractLineArt(gapImg, LA({ closeGaps: 4 })), g2 = extractLineArt(gapImg, LA({ closeGaps: 2 }));
  const gapA = (res: ReturnType<typeof extractLineArt>) => px(res.image, 92, 101)[3];
  check('extractLineArt: 途切れ（4px）を closeGaps 4 でつなぐ・0 や 2 ではつながない', gapA(g0) < 8 && gapA(g2) < 8 && gapA(g4) > 200, `0:${gapA(g0)} 2:${gapA(g2)} 4:${gapA(g4)}`);
  const growGap = (g4.coverage - g0.coverage) * W200 * W200;
  check('extractLineArt: つないだ後の線の面積の増え方に上限（すき間 4×3 = 12 画素の 2 倍以内）', growGap > 6 && growGap < 24, `増えた面積 ${growGap.toFixed(1)}px`);
  const thick = (res: ReturnType<typeof extractLineArt>) => { let n = 0; for (let y = 90; y < 112; y++) if (px(res.image, 92, y)[3] > 128) n++; return n; };
  check('extractLineArt: つないだ橋は線と同じ太さ（べったり太らない）', thick(g4) === 3, `${thick(g4)}px`);
  // 平行線（ハッチング）は、すき間が closeGaps 以内でも埋めない
  const hatch = make(W200, W200, (x, y) => (y % 6 < 2 && x > 10 && x < 190 && y > 10 && y < 190 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const h0 = extractLineArt(hatch, LA()), h4 = extractLineArt(hatch, LA({ closeGaps: 4 }));
  check('extractLineArt: 平行線の間（4px）を closeGaps 4 で埋めない（面積の増加 5% 以内）', h0.coverage > 0.05 && h4.coverage < h0.coverage * 1.05, `${h0.coverage.toFixed(4)} → ${h4.coverage.toFixed(4)}`);
  // 外の輪郭
  const ring = make(W200, W200, (x, y) => { const a = Math.round(discCov(x, y, 100, 100, 60) * 255); return [180, 60, 60, a]; });
  const ro = extractLineArt(ring, LA({ source: 'outer', outlineWidth: 4 }));
  const along = (res: ReturnType<typeof extractLineArt>, y: number) => { let n = 0; for (let x = 0; x < 100; x++) if (px(res.image, x, y)[3] > 128) n++; return n; };
  check('extractLineArt outer: シルエットの縁に内側へ 4 画素の線', px(ro.image, 41, 100)[3] >= 250 && px(ro.image, 43, 100)[3] >= 200 && px(ro.image, 50, 100)[3] === 0 && px(ro.image, 100, 100)[3] === 0 && px(ro.image, 5, 5)[3] === 0 && along(ro, 100) >= 3 && along(ro, 100) <= 5, `scan=${along(ro, 100)}px`);
  let outside = 0; for (let i = 0; i < W200 * W200; i++) if (ring.data[i * 4 + 3] === 0 && ro.image.data[i * 4 + 3] !== 0) outside++;
  check('extractLineArt outer: シルエットの外に線を出さない', outside === 0);
  check('extractLineArt outer: アンチエイリアスがなめらか', (() => { let p = 0; for (let i = 3; i < ro.image.data.length; i += 4) if (ro.image.data[i] > 8 && ro.image.data[i] < 247) p++; return p > 100; })());
  const ro1 = extractLineArt(ring, LA({ source: 'outer', outlineWidth: 1 })), ro8 = extractLineArt(ring, LA({ source: 'outer', outlineWidth: 8 }));
  check('extractLineArt outer: outlineWidth で太さが変わる', ro1.coverage < ro.coverage && ro.coverage < ro8.coverage);
  // 全面が不透明な絵は縁の色を背景とみなす
  const opaque = make(W200, W200, (x, y) => (Math.hypot(x - 100, y - 100) < 60 ? [180, 60, 60, 255] : [255, 255, 255, 255]));
  const rop = extractLineArt(opaque, LA({ source: 'outer', outlineWidth: 3 }));
  check('extractLineArt outer: 不透明な絵は縁の色を背景とみなして輪郭を取る', px(rop.image, 41, 100)[3] > 200 && px(rop.image, 100, 100)[3] === 0 && px(rop.image, 5, 5)[3] === 0, `${px(rop.image, 41, 100)[3]}`);
  // 両方
  const bothImg = make(W200, W200, (x, y) => { const a = Math.round(discCov(x, y, 100, 100, 80) * 255); const l = y >= 99 && y < 102 && x > 60 && x < 140; return l ? [0, 0, 0, 255] : [230, 200, 160, a]; });
  const rb = extractLineArt(bothImg, LA({ source: 'both', outlineWidth: 3 })), ri = extractLineArt(bothImg, LA({ source: 'inner' })), rou = extractLineArt(bothImg, LA({ source: 'outer', outlineWidth: 3 }));
  check('extractLineArt both: 中の線と外の輪郭の両方', px(rb.image, 100, 100)[3] > 200 && px(rb.image, 21, 100)[3] > 200 && ri.coverage > 0 && rou.coverage > 0 && rb.coverage > Math.max(ri.coverage, rou.coverage) * 0.99 && px(ri.image, 21, 100)[3] === 0 && px(rou.image, 100, 100)[3] === 0, `both=${rb.coverage.toFixed(4)} inner=${ri.coverage.toFixed(4)} outer=${rou.coverage.toFixed(4)}`);
  // 透明な絵の線: 縁の半透明（アンチエイリアス）を不透明にしない
  const lineOnClear = make(W200, W200, (x, y) => {
    const cov = discCov(x, y, 100, 100, 74), fill = discCov(x, y, 100, 100, 70);
    return cov ? [(250 * fill + 20 * (cov - fill)) / cov, (215 * fill + 15 * (cov - fill)) / cov, (190 * fill + 15 * (cov - fill)) / cov, Math.round(cov * 255)] : [0, 0, 0, 0];
  });
  const rt = extractLineArt(lineOnClear, LA());
  let darker = 0, soft = 0;
  for (let i = 3; i < rt.image.data.length; i += 4) { if (rt.image.data[i] > lineOnClear.data[i] + 1) darker++; if (rt.image.data[i] > 8 && rt.image.data[i] < 247) soft++; }
  check('extractLineArt: 透明な絵の線の縁が、元の絵より濃くならない（なめらかなまま）', darker === 0 && soft > 100 && px(rt.image, 100, 28)[3] >= 250, `濃くなった画素 ${darker}・中間 ${soft}`);
  // 線が無い
  const blank = extractLineArt(solid(64, 64, [255, 255, 255, 255]), LA());
  check('extractLineArt: 線が無い → note「線が見つかりませんでした」', blank.note === '線が見つかりませんでした' && blank.coverage === 0 && alphaCount(blank.image, (a) => a !== 0) === 0);
}

// ================================================================== 端の入力
{
  const empty: RGBAImage = { data: new Uint8ClampedArray(0), width: 0, height: 0 };
  const one = solid(1, 1, [20, 30, 40, 255]);
  const clear = solid(16, 16, [255, 255, 255, 0]);
  const flat = solid(16, 16, [90, 120, 200, 255]);
  const lineOnly = make(30, 7, (x, y) => (y === 3 && x > 3 && x < 26 ? [0, 0, 0, 255] : [255, 255, 255, 255])); // 1 画素幅の線
  let ok = true; let why = '';
  const tryRun = (name: string, f: () => unknown) => { try { f(); } catch (e) { ok = false; why += `${name}:${(e as Error).message} `; } };
  for (const [nm, img] of [['0×0', empty], ['1×1', one], ['全透明', clear], ['1色', flat], ['1px線', lineOnly]] as const) {
    tryRun('key ' + nm, () => { const k = keyMask(img, { colors: 'border', tolerance: 12, contiguous: true }); if (k.mask.data.length !== img.width * img.height) throw new Error('size'); });
    tryRun('key pick ' + nm, () => keyMask(img, { colors: [{ r: 0, g: 0, b: 0 }], tolerance: 50, contiguous: false }));
    tryRun('mask ' + nm, () => { const m = maskFromAlpha(img); const r = refineMask(m, { shift: -2, feather: 2, defringe: true }); const a = applyStrokes(r, [{ mode: 'erase', radius: 3, hardness: 0.5, points: [0, 0, 1, 1] }], m); compose(img, a, { defringe: true }); });
    for (const source of ['inner', 'outer', 'both'] as const) tryRun(`lineart ${source} ${nm}`, () => { const r = extractLineArt(img, LA({ source, closeGaps: 3, thickness: 1 })); if (r.image.width !== img.width || r.mask.data.length !== img.width * img.height) throw new Error('size'); });
  }
  check('端の入力: 0×0・1×1・全部透明・1 色・1 画素幅の線で全関数が落ちない', ok, why);
  const f1 = keyMask(flat, { colors: 'border', tolerance: 12, contiguous: true });
  check('端の入力: 全部不透明の 1 色は全部背景になる（border）', f1.removed === 1 && area(f1.mask) === 0 && /（100%）/.test(f1.note), f1.note);
  const lo = extractLineArt(lineOnly, LA());
  check('端の入力: 1 画素幅の線を線として取れる', px(lo.image, 12, 3)[3] > 200 && px(lo.image, 12, 1)[3] === 0 && lo.coverage > 0.05, `${px(lo.image, 12, 3)[3]} cov=${lo.coverage.toFixed(3)}`);
  const lo2 = extractLineArt(clear, LA({ source: 'both' }));
  check('端の入力: 全部透明は「線が見つかりませんでした」', lo2.note === '線が見つかりませんでした' && lo2.coverage === 0);
  const f0 = extractLineArt(empty, LA());
  check('端の入力: 0×0 の線画は空', f0.image.width === 0 && f0.mask.data.length === 0 && f0.note === '線が見つかりませんでした');
}

// ================================================================== AI の口（偽のサーバ）
const grayPng = await sharp(Buffer.from([0, 255, 128, 255, 0, 64]), { raw: { width: 3, height: 2, channels: 1 } }).toColourspace('b-w').png().toBuffer();
{
  const realFetch = globalThis.fetch;
  type Plan = { postDelay?: number; post?: { status: number; body: unknown }; states?: string[]; result?: { status: number; body?: unknown; info?: string | null }; };
  let log: string[] = [];
  let plan: Plan = {};
  let posted: FormData | null = null;
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? 'GET';
    log.push(`${method} ${u.replace('http://127.0.0.1:5181', '')}`);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'POST' && u.endsWith('/api/matte')) {
      posted = init!.body as FormData;
      if (plan.postDelay) await new Promise((res) => setTimeout(res, plan.postDelay));
      const p = plan.post ?? { status: 202, body: { job_id: 'j1', state: 'queued' } };
      return json(p.status, p.body);
    }
    if (method === 'DELETE') return json(200, {});
    const m = u.match(/\/api\/jobs\/([^/?]+)(\/result)?/);
    if (m && m[2]) {
      const r = plan.result ?? { status: 200, body: grayPng, info: '{"engine":"isnet-anime","device":"cpu","ms":1234}' };
      if (r.status !== 200) return json(r.status, r.body);
      const h = new Headers({ 'content-type': 'image/png' });
      if (r.info !== null) h.set('X-Assetmaker-Info', r.info ?? '');
      return new Response(new Uint8Array(r.body as Buffer), { status: 200, headers: h });
    }
    if (m) {
      await new Promise((res) => setTimeout(res, 3)); // 本物のサーバのように少し待つ（中止の試験で timer が回るように）
      const st = (plan.states ?? ['queued', 'running', 'done']);
      const k = Math.min(log.filter((l) => l.includes('/api/jobs/j1?')).length - 1, st.length - 1);
      const state = st[k];
      return json(200, { job_id: 'j1', state, progress: state === 'done' ? 1 : 0.4, stage: state === 'running' ? '推論' : state, error: state === 'error' ? { code: 'engine_failed', message: 'onnx の失敗' } : null });
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  }) as typeof fetch;
  globalThis.fetch = fakeFetch;
  const BASE = 'http://127.0.0.1:5181';
  const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof CutoutError ? e.code : `other:${String(e)}`));
  try {
    const prog: string[] = [];
    const r = await matte(new Blob([grayPng]), { baseUrl: BASE, retryDelayMs: 1, onProgress: (t) => prog.push(t) });
    const meta = await sharp(Buffer.from(await r.mask.arrayBuffer())).metadata();
    check('matte: POST /api/matte → job → 結果の PNG（グレー）', log[0] === 'POST /api/matte' && log.some((l) => l.endsWith('/api/jobs/j1/result')) && meta.width === 3 && meta.height === 2 && meta.channels === 1, log.join(' | '));
    check('matte: フォームは image と model=isnet-anime', posted !== null && (posted as FormData).get('model') === 'isnet-anime' && (posted as FormData).get('image') instanceof Blob);
    check('matte: X-Assetmaker-Info を読む', r.info.engine === 'isnet-anime' && r.info.device === 'cpu' && r.info.ms === 1234, JSON.stringify(r.info));
    check('matte: 進み具合を知らせる', prog.length >= 2 && prog.some((t) => t.includes('推論')), prog.join(' / '));

    plan = { result: { status: 200, body: grayPng, info: null } };
    const r2 = await matte(new Blob([grayPng]), { baseUrl: BASE, retryDelayMs: 1 });
    check('matte: ヘッダが無くても結果は使える（既定の info）', r2.info.engine === 'isnet-anime' && r2.info.device === 'cpu' && r2.info.ms === 0);

    for (const [name, p, want] of [
      ['404（matte の無い古いサーバ）', { post: { status: 404, body: { detail: 'Not Found' } } }, 'ai_unavailable'],
      ['engine_missing（重みが無い）', { post: { status: 503, body: { error: { code: 'engine_missing', message: '重みがありません' } } } }, 'ai_unavailable'],
      ['queue_full', { post: { status: 429, body: { error: { code: 'queue_full', message: '混んでいます' } } } }, 'ai_unavailable'],
      ['too_large', { post: { status: 413, body: { error: { code: 'too_large', message: '大きすぎます' } } } }, 'too_large'],
      ['job が error', { states: ['running', 'error'] }, 'engine_failed'],
      ['job が canceled', { states: ['running', 'canceled'] }, 'cancelled'],
    ] as [string, Plan, string][]) {
      plan = p; log = [];
      check(`matte: ${name} → ${want}`, (await codeOf(matte(new Blob([grayPng]), { baseUrl: BASE, retryDelayMs: 1 }))) === want);
    }
    plan = { states: ['error'] }; log = [];
    const msg = await matte(new Blob([grayPng]), { baseUrl: BASE }).catch((e: Error) => e.message);
    check('matte: job の error の文をそのまま出す', msg === 'onnx の失敗', String(msg));

    plan = {}; log = [];
    check('matte: 自分の PC 以外は断る（送らない）', (await codeOf(matte(new Blob([grayPng]), { baseUrl: 'http://example.com:5181' }))) === 'ai_unavailable' && log.length === 0);
    check('matte: https や別形式の URL も断る', (await codeOf(matte(new Blob([grayPng]), { baseUrl: 'https://127.0.0.1:5181' }))) === 'ai_unavailable' && (await codeOf(matte(new Blob([grayPng]), { baseUrl: 'http://127.0.0.1.evil.com:5181' }))) === 'ai_unavailable' && log.length === 0);
    // 中止: ジョブができたあと → DELETE を送る
    plan = { states: ['running', 'running', 'running', 'running'] }; log = [];
    const ac = new AbortController();
    const pend = matte(new Blob([grayPng]), { baseUrl: BASE, signal: ac.signal, retryDelayMs: 1, waitSeconds: 0 });
    setTimeout(() => ac.abort(), 30);
    check('matte: 中止で cancelled', (await codeOf(pend)) === 'cancelled');
    await new Promise((res) => setTimeout(res, 20));
    check('matte: ジョブができたあとの中止は DELETE を送る', log.some((l) => l.startsWith('DELETE ') && l.endsWith('/api/jobs/j1')), log.slice(-3).join(' | '));
    // 中止: POST の応答（job_id）が来る前 → すぐ cancelled・応答が来たら DELETE を必ず送る
    plan = { postDelay: 60 }; log = [];
    const acP = new AbortController();
    const t0p = Date.now();
    const pendP = matte(new Blob([grayPng]), { baseUrl: BASE, signal: acP.signal, retryDelayMs: 1, waitSeconds: 0 });
    setTimeout(() => acP.abort(), 15);
    const codeP = await codeOf(pendP);
    const quick = Date.now() - t0p < 50;
    await new Promise((res) => setTimeout(res, 120));
    check('matte: POST の応答前の中止は、すぐ cancelled（呼び出し側を待たせない）', codeP === 'cancelled' && quick, `${codeP} ${Date.now() - t0p}ms`);
    check('matte: POST の応答前の中止でも、応答が来たら job に DELETE を送る', log.some((l) => l.startsWith('DELETE ') && l.endsWith('/api/jobs/j1')) && !log.some((l) => l.includes('/api/jobs/j1?')), log.join(' | '));
    plan = {};
    log = [];
    const ac2 = new AbortController(); ac2.abort();
    check('matte: 最初から中止済みなら何も送らない', (await codeOf(matte(new Blob([grayPng]), { baseUrl: BASE, signal: ac2.signal }))) === 'cancelled' && log.length === 0);
    // つながらない
    globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    check('matte: サーバが無い → ai_unavailable', (await codeOf(matte(new Blob([grayPng]), { baseUrl: BASE }))) === 'ai_unavailable');
    globalThis.fetch = fakeFetch;

    // createMatteFn
    const codec: MatteCodec = {
      async encode(img) { return new Blob([Buffer.from([img.width, img.height])]); },
      async decodeMask(blob) { void blob; return { data: new Uint8Array([0, 255, 128, 255, 0, 64]), width: 3, height: 2 }; },
    };
    plan = {}; log = [];
    const fn = createMatteFn({ baseUrl: BASE }, codec);
    const res = await fn(solid(3, 2, [1, 2, 3, 255]));
    check('createMatteFn: 入力と同じ大きさのマスクと info', res.mask.width === 3 && res.mask.height === 2 && res.mask.data[1] === 255 && res.info.ms === 1234);
    check('createMatteFn: 大きさが違う結果は engine_failed', (await codeOf(fn(solid(4, 4, [1, 2, 3, 255])))) === 'engine_failed');
    log = [];
    const huge = { data: new Uint8ClampedArray(4), width: MATTE_MAX_PIXELS / 2 + 1, height: 2 } as RGBAImage;
    check('createMatteFn: 1,600 万画素超は too_large（送らない）', (await codeOf(fn(huge))) === 'too_large' && log.length === 0);
    const ac3 = new AbortController(); ac3.abort();
    check('createMatteFn: 中止済みは cancelled', (await codeOf(fn(solid(3, 2, [1, 2, 3, 255]), ac3.signal))) === 'cancelled');
    check('createMatteFn: 自分の PC 以外は ai_unavailable', (await codeOf(createMatteFn({ baseUrl: 'http://evil.example:5181' }, codec)(solid(3, 2, [1, 2, 3, 255])))) === 'ai_unavailable');
    // 既定の codec（OffscreenCanvas）が無い Node でも、codec を渡せば sharp で通る
    const sharpCodec: MatteCodec = {
      async encode(img) { return new Blob([new Uint8Array(await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toBuffer())]); },
      async decodeMask(blob) { const { data, info } = await sharp(Buffer.from(await blob.arrayBuffer())).greyscale().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8Array(data), width: info.width, height: info.height }; },
    };
    const r3 = await createMatteFn({ baseUrl: BASE }, sharpCodec)(solid(3, 2, [9, 9, 9, 255]));
    check('createMatteFn: 結果の PNG（8bit グレー）を Mask に戻す', Array.from(r3.mask.data).join() === '0,255,128,255,0,64', Array.from(r3.mask.data).join());
    // 壊れた結果の PNG（codec が英語の例外を投げる）→ 日本語の 1 行の engine_failed
    const badCodec: MatteCodec = { encode: codec.encode, async decodeMask() { throw new Error('Input buffer contains unsupported image format'); } };
    plan = {}; log = [];
    const badErr = await createMatteFn({ baseUrl: BASE }, badCodec)(solid(3, 2, [1, 2, 3, 255])).catch((e: unknown) => e);
    check('createMatteFn: 結果の PNG が壊れていたら日本語の文（engine_failed）', badErr instanceof CutoutError && badErr.code === 'engine_failed' && badErr.message === '切り抜きの結果を読めませんでした', badErr instanceof Error ? `${(badErr as CutoutError).code} ${badErr.message}` : String(badErr));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ================================================================== 実物（Lea・painted）と速さ・24M 画素
const LEA = 'tests/fixtures/layers/lea-layers.psd';
const PAINTED = 'tests/fixtures/layers/painted.psd';
const composite = (path: string): RGBAImage => {
  const doc = createDocument(readFileSync(path), { render: renderSharp });
  const c = doc.open().composite;
  return { data: new Uint8ClampedArray(c.data), width: c.width, height: c.height };
};
const crop = (img: RGBAImage, x0: number, y0: number, w: number, h: number, z: number): RGBAImage =>
  make(w * z, h * z, (x, y) => px(img, x0 + Math.floor(x / z), y0 + Math.floor(y / z)));
const side = (a: RGBAImage, b: RGBAImage): RGBAImage => make(a.width + b.width, Math.max(a.height, b.height), (x, y) => (x < a.width ? (y < a.height ? px(a, x, y) : [255, 255, 255, 255]) : (y < b.height ? px(b, x - a.width, y) : [255, 255, 255, 255])));
const timeIt = <T>(f: () => T, n = 3): { r: T; ms: number } => { let best = Infinity; let r!: T; for (let i = 0; i < n; i++) { const t0 = performance.now(); r = f(); best = Math.min(best, performance.now() - t0); } return { r, ms: best }; };
if (existsSync(LEA)) {
  const lea = composite(LEA);
  check('lea: 1300×1300 の不透明な白地の絵', lea.width === 1300 && lea.height === 1300 && alphaCount(lea, (a) => a < 255) === 0);
  const DARK = [24, 28, 64], LIGHT = [250, 235, 170];
  const k = timeIt(() => keyMask(lea, { colors: 'border', tolerance: 12, contiguous: true }));
  check('lea keyMask: 背景を 6〜7 割除く', k.r.removed > 0.55 && k.r.removed < 0.75 && /^背景 #ffffff を除きました/.test(k.r.note), `${k.r.note}`);
  const rf = timeIt(() => refineMask(k.r.mask, { shift: 3, feather: 2, defringe: true }));
  const rs = timeIt(() => refineMask(k.r.mask, { shift: -5, feather: 5, defringe: true }));
  const cp = timeIt(() => compose(lea, refineMask(k.r.mask, { shift: 0, feather: 1, defringe: true }), { defringe: true }));
  const refined = refineMask(k.r.mask, { shift: 0, feather: 1, defringe: true });
  const cp2 = timeIt(() => compose(lea, refined, { defringe: true }));
  const stroke: BrushStroke = { mode: 'erase', radius: 30, hardness: 0.5, points: Array.from({ length: 100 }, (_, i) => (i % 2 ? 600 + Math.sin(i / 6) * 80 : 400 + i * 6)) };
  const st = timeIt(() => applyStrokes(k.r.mask, [stroke]), 10);
  const wavy = (n: number, amp: number): number[] => Array.from({ length: n * 2 }, (_, i) => { const j = i >> 1; return i % 2 ? 650 + Math.cos(j / (n / 17)) * amp : 650 + Math.sin(j / (n / 11)) * amp + (j - n / 2) * (300 / n); });
  const bigStroke = timeIt(() => applyStrokes(k.r.mask, [{ mode: 'erase', radius: 200, hardness: 0.5, points: wavy(1000, 450) }]), 3);
  const smallStroke = timeIt(() => applyStrokes(k.r.mask, [{ mode: 'erase', radius: 30, hardness: 0.5, points: wavy(3000, 450) }]), 3);
  const hardStroke = timeIt(() => applyStrokes(k.r.mask, [{ mode: 'erase', radius: 200, hardness: 1, points: wavy(1000, 450) }]), 3);
  const farStroke = timeIt(() => applyStrokes(k.r.mask, [{ mode: 'erase', radius: 100, hardness: 0.5, points: [-1e9, 100, 1e9, 1200, 650, -1e9, 600, 1e9] }]), 1);
  console.log(`# 長い筆 1300x1300: 半径 200・1000 点 ${bigStroke.ms.toFixed(0)}ms / 半径 30・3000 点 ${smallStroke.ms.toFixed(0)}ms / 半径 200・硬さ 1・1000 点 ${hardStroke.ms.toFixed(0)}ms / 極端な座標 ${farStroke.ms.toFixed(0)}ms`);
  check('速さ: 長い筆（半径 200・1000 点 150ms・半径 30・3000 点 50ms が目安・2 倍以内）', bigStroke.ms < 300 && smallStroke.ms < 100 && hardStroke.ms < 300 && farStroke.ms < 300, `${bigStroke.ms.toFixed(0)} / ${smallStroke.ms.toFixed(0)} / ${hardStroke.ms.toFixed(0)} / ${farStroke.ms.toFixed(0)}`);
  const la = timeIt(() => extractLineArt(lea, LA()), 2);
  const lb = timeIt(() => extractLineArt(lea, LA({ source: 'both', closeGaps: 3, thickness: 1 })), 2);
  console.log(`# 1300x1300 keyMask ${Math.round(k.ms)}ms / refineMask ${Math.round(Math.max(rf.ms, rs.ms))}ms / compose ${Math.round(cp2.ms)}ms / 1 筆 ${st.ms.toFixed(1)}ms / extractLineArt(inner) ${Math.round(la.ms)}ms / (both+closeGaps+thickness) ${Math.round(lb.ms)}ms`);
  void cp;
  // 目安の 2 倍まで（実行環境の揺れの余裕）。目安そのものは上の # の行で報告する
  check('速さ 1300×1300: keyMask 200ms・refineMask 150ms・compose 200ms・1 筆 20ms・extractLineArt 600ms（目安の 2 倍以内）',
    k.ms < 400 && rf.ms < 300 && rs.ms < 300 && cp2.ms < 400 && st.ms < 40 && la.ms < 1200 && lb.ms < 1200,
    `key=${Math.round(k.ms)} refine=${Math.round(Math.max(rf.ms, rs.ms))} compose=${Math.round(cp2.ms)} stroke=${st.ms.toFixed(1)} line=${Math.round(la.ms)}/${Math.round(lb.ms)}`);

  // 縁の白: 暗い下地に重ねて、縁の近くの白っぽい画素を数える
  const whiteEdge = (img: RGBAImage) => {
    const o = over(img, DARK);
    let n = 0;
    for (let y = 1; y < o.height - 1; y++) for (let x = 1; x < o.width - 1; x++) {
      const a = img.data[(y * o.width + x) * 4 + 3];
      if (a < 8) continue;
      let nearGone = false;
      for (let dy = -2; dy <= 2 && !nearGone; dy++) for (let dx = -2; dx <= 2; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && xx >= 0 && yy < o.height && xx < o.width && img.data[(yy * o.width + xx) * 4 + 3] < 8) { nearGone = true; break; } }
      if (!nearGone) continue;
      const p = px(o, x, y);
      if (p[0] > 170 && p[1] > 170 && p[2] > 170) n++;
    }
    return n;
  };
  const mk0 = refineMask(k.r.mask, { shift: 0, feather: 0, defringe: false });
  const plainLea = compose(lea, mk0, { defringe: false });
  const fixedLea = compose(lea, refined, { defringe: true });
  const w0 = whiteEdge(plainLea), w1 = whiteEdge(fixedLea);
  check('lea: 暗い下地に重ねても縁に白が残らない（フリンジ除去で 1/5 以下）', w1 * 5 <= w0 && w0 > 200, `なし=${w0} あり=${w1}`);
  const R: [number, number, number, number] = [700, 200, 160, 120];
  await writePng('lea-edge-nodefringe.png', side(crop(over(plainLea, DARK), ...R, 3), crop(over(plainLea, LIGHT), ...R, 3)));
  await writePng('lea-edge-defringe.png', side(crop(over(fixedLea, DARK), ...R, 3), crop(over(fixedLea, LIGHT), ...R, 3)));
  const pick = keyMask(lea, { colors: [{ r: 255, g: 255, b: 255 }], tolerance: 8, contiguous: false });
  await writePng('lea-pick-dark.png', over(compose(lea, refineMask(pick.mask, { shift: 0, feather: 1, defringe: true }), { defringe: true }), DARK));
  await writePng('lea-border-dark.png', over(fixedLea, DARK));
  await writePng('lea-border-light.png', over(fixedLea, LIGHT));
  for (const [nm, o] of [['shrink3', { shift: -3, feather: 0 }], ['grow3', { shift: 3, feather: 0 }], ['feather4', { shift: 0, feather: 4 }]] as const) {
    const c = compose(lea, refineMask(k.r.mask, { ...o, defringe: true }), { defringe: true, reach: Math.max(2, o.shift + 2) });
    await writePng(`lea-refine-${nm}.png`, side(crop(over(c, DARK), ...R, 3), crop(over(c, LIGHT), ...R, 3)));
  }
  // ブラシ: 消して、一部を戻す
  const orig = maskFromAlpha(lea);
  let bm = refineMask(k.r.mask, { shift: 0, feather: 1, defringe: true });
  bm = applyStrokes(bm, [{ mode: 'erase', radius: 60, hardness: 0.3, points: [600, 560, 700, 600, 760, 700] }, { mode: 'erase', radius: 25, hardness: 1, points: [450, 700] }], orig);
  const bm2 = applyStrokes(bm, [{ mode: 'restore', radius: 30, hardness: 1, points: [600, 560, 700, 600] }], k.r.mask);
  let overLimit = 0; for (let i = 0; i < bm2.data.length; i++) if (bm2.data[i] > k.r.mask.data[i]) overLimit++;
  check('lea ブラシ: 消す→戻すで、戻した所が元のマスクを超えない', overLimit === 0);
  await writePng('lea-brush-erased.png', over(compose(lea, bm, { defringe: true }), DARK));
  await writePng('lea-brush-restored.png', over(compose(lea, bm2, { defringe: true }), DARK));
  // 線画
  const WH = [255, 255, 255];
  const variants: [string, Partial<LineArtOptions>][] = [
    ['inner', {}], ['outer', { source: 'outer' }], ['both', { source: 'both' }],
    ['thick-m2', { thickness: -2 }], ['thick-p2', { thickness: 2 }], ['gaps3', { closeGaps: 3 }],
    ['colored-white', { color: { r: 200, g: 30, b: 60 }, background: 'white' }],
  ];
  const results: Record<string, ReturnType<typeof extractLineArt>> = {};
  for (const [nm, o] of variants) {
    results[nm] = extractLineArt(lea, LA(o));
    await writePng(`lea-line-${nm}.png`, nm === 'colored-white' ? results[nm].image : over(results[nm].image, WH));
  }
  const lr = results.inner;
  check('lea 線画: 線が取れる（0.5〜8%・太さ auto は絵から見積もる = 固定の 16 より太く 40 以下）', lr.coverage > 0.005 && lr.coverage < 0.08 && lr.resolved.maxWidth > 16 && lr.resolved.maxWidth <= 40 && lr.note === undefined, `coverage=${lr.coverage.toFixed(4)} ${JSON.stringify(lr.resolved)}`);
  check('lea 線画: 太い髪のベタを線にしない（毛の中心 (520,330) は線でない）', px(lr.image, 520, 330)[3] === 0 && px(lr.image, 380, 360)[3] === 0);
  check('lea 線画: 太さ ±2 の面積の順序', results['thick-m2'].coverage < lr.coverage && lr.coverage < results['thick-p2'].coverage);
  check('lea 線画: 途切れをつなぐ（3px）でも面積が 5% 以上は増えない', results.gaps3.coverage >= lr.coverage && results.gaps3.coverage < lr.coverage * 1.05, `${lr.coverage.toFixed(4)} → ${results.gaps3.coverage.toFixed(4)}（×${(results.gaps3.coverage / lr.coverage).toFixed(3)}）`);
  check('lea 線画: 外の輪郭（シルエットの外には出さない）', results.outer.coverage > 0.002 && px(results.outer.image, 10, 10)[3] === 0 && px(results.outer.image, 650, 900)[3] === 0);
  // 物差し: 本物の線画レイヤー（「線画」= 手で描いた線）と、既定（自動）の取り出しを比べる。
  // 再現率 = 本物の線のうち取れた割合（1〜2 画素のずれは許す）。精度 = 取れた線のうち本物の近くにあった割合
  // （本物の線画レイヤーは主線・眼鏡の縁・服の線の一部しか持たない。それらは取れるべきなので精度は 0.5 前後までしか出ない）
  {
    const gdoc = createDocument(readFileSync(LEA), { render: renderSharp });
    const gopen = gdoc.open();
    const lineKey = gopen.layers.find((l) => l.name === '線画')?.key;
    check('lea 物差し: 「線画」レイヤーがある', lineKey !== undefined);
    if (lineKey !== undefined) {
      const solo = gdoc.set(gopen.layers.map((l) => ({ key: l.key, hidden: l.key !== lineKey }))).composite;
      const n = lea.width * lea.height;
      const gt = new Uint8Array(n);
      for (let i = 0; i < n; i++) gt[i] = solo.data[i * 4 + 3] >= 128 ? 255 : 0;
      const near = (m: Uint8Array, r: number) => growMask(m, lea.width, lea.height, r);
      const bin = new Uint8Array(n);
      for (let i = 0; i < n; i++) bin[i] = lr.mask.data[i] >= 128 ? 255 : 0;
      const dm = near(bin, 2), dg = near(gt, 2);
      let g = 0, gHit = 0, m = 0, mHit = 0;
      for (let i = 0; i < n; i++) { if (gt[i]) { g++; if (dm[i]) gHit++; } if (bin[i]) { m++; if (dg[i]) mHit++; } }
      const recall = gHit / g, precision = mHit / m;
      check('lea 物差し: 本物の線画の再現率 ≥ 0.95（従来 1.00・自動で太さを上げても落とさない）', recall >= 0.95, `recall=${recall.toFixed(3)}`);
      check('lea 物差し: 精度 ≥ 0.35（ベタを大量に線にしていない。従来 0.85 だが主線を落としていた）', precision >= 0.35, `precision=${precision.toFixed(3)}`);
      // 外形の縁の帯（内側 14px）にある暗いインク（明るさ 0.18 未満）のうち、線として取れた割合。従来 0.36
      const sil = keyMask(lea, { colors: 'border', tolerance: 12, contiguous: true }).mask.data;
      const innerCore = shrinkMask(sil, lea.width, lea.height, 14);
      let ring = 0, ringHit = 0;
      for (let i = 0; i < n; i++) {
        if (sil[i] < 128 || innerCore[i] >= 128) continue;
        if ((lea.data[i * 4] + lea.data[i * 4 + 1] + lea.data[i * 4 + 2]) / 765 >= 0.18) continue;
        ring++; if (bin[i]) ringHit++;
      }
      check('lea 物差し: 外形の縁の暗いインクの 5 割以上が線として取れる（主線がつながる。従来 0.36）', ring > 10000 && ringHit / ring >= 0.5, `${(ringHit / ring).toFixed(3)} of ${ring}`);
    }
  }
  const LR: [number, number, number, number] = [540, 430, 200, 140];
  await writePng('lea-line-zoom.png', side(crop(lea, ...LR, 4), crop(over(lr.image, WH), ...LR, 4)));
  await writePng('lea-line-zoom-thick.png', side(crop(over(results['thick-m2'].image, WH), ...LR, 4), crop(over(results['thick-p2'].image, WH), ...LR, 4)));
  await writePng('lea-line-zoom-gaps.png', side(crop(over(lr.image, WH), ...LR, 4), crop(over(results.gaps3.image, WH), ...LR, 4)));
} else console.log('SKIP  lea-layers.psd not found');

if (existsSync(PAINTED)) {
  const painted = composite(PAINTED);
  const pl = extractLineArt(painted, LA({ source: 'both' }));
  check('painted 線画: 640×640 から線が取れる', pl.coverage > 0.005 && pl.resolved.maxWidth > 8 && pl.resolved.maxWidth <= 20, `coverage=${pl.coverage.toFixed(4)} ${JSON.stringify(pl.resolved)}`);
  await writePng('painted-lines.png', over(pl.image, [255, 255, 255]));
} else console.log('SKIP  painted.psd not found');

// 24M 画素（落ちないことだけ）
{
  const W = 6000, H = 4000;
  const big: RGBAImage = { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    const inside = Math.hypot(x - 3000, y - 2000) < 1500;
    const v = inside ? ((x >> 5) & 1 ? 40 : 160) : 255;
    big.data[o] = v; big.data[o + 1] = v; big.data[o + 2] = v; big.data[o + 3] = 255;
  }
  let ok = true, why = '';
  const t0 = performance.now();
  try {
    const kk = keyMask(big, { colors: 'border', tolerance: 12, contiguous: true });
    const rr = refineMask(kk.mask, { shift: 3, feather: 2, defringe: true });
    const aa = applyStrokes(rr, [{ mode: 'erase', radius: 200, hardness: 0.5, points: [1000, 1000, 5000, 3000] }], maskFromAlpha(big));
    const cc = compose(big, aa, { defringe: true });
    const ll = extractLineArt(big, LA({ source: 'inner', closeGaps: 3, thickness: 1 }));
    if (cc.width !== W || ll.image.width !== W || kk.removed < 0.5) { ok = false; why = 'result'; }
  } catch (e) { ok = false; why = (e as Error).message; }
  check('24M 画素（6000×4000）: keyMask・refineMask・applyStrokes・compose・extractLineArt が落ちない', ok, `${why} ${Math.round(performance.now() - t0)}ms`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
