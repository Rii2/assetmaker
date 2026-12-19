// パーツの選び方（Phase 6・契約 §3.3）: 色の面・囲む・主線・自動の候補。DOM なし・Node でも動く。
import { rgbToOklab } from '../core/color.ts';
import { distanceSq } from '../core/lineart.ts';
import { quantize } from '../core/quantize.ts';
import { labelRegions } from '../core/regions.ts';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { extractLineArt } from '../cutout/lineart.ts';
import { cropMask, EMPTY_MASK, tighten } from './mask.ts';
import { LINEART_DEFAULT } from '../cutout/types.ts';
import type { Mask } from '../cutout/types.ts';
import type { AutoOptions, Candidate, PartMask, RegionOptions } from './types.ts';

const TRANSPARENT = 0xffff;
const LINE = 0xfffe;

// ------------------------------------------------------------------------------------------
// 色の面

/** 画素 → OKLab を、同じ色が続く絵のために小さなキャッシュ付きで引く。 */
function labReader(d: Uint8ClampedArray) {
  const SIZE = 1 << 14;
  const keys = new Int32Array(SIZE).fill(-1);
  const vals = new Float32Array(SIZE * 3);
  const out = new Float32Array(3);
  return (px: number): Float32Array => {
    const o = px * 4;
    const k = (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
    const slot = ((k * 2654435761) >>> 18) & (SIZE - 1);
    if (keys[slot] !== k) {
      rgbToOklab(d[o], d[o + 1], d[o + 2], vals, slot * 3);
      keys[slot] = k;
    }
    out[0] = vals[slot * 3]; out[1] = vals[slot * 3 + 1]; out[2] = vals[slot * 3 + 2];
    return out;
  };
}

/**
 * クリックした画素の色から OKLab で T 以内の画素を選ぶ（T = tolerance / 100 × 0.35）。
 * includeLines かつ lines（lineMask の結果・絵と同じ大きさ）があれば、選んだ面に接する主線を、線の太さの分だけ線の中へ広げて含める。
 */
export function floodSelect(img: RGBAImage, x: number, y: number, o: RegionOptions, lines?: Mask): PartMask {
  const { width: w, height: h, data: d } = img;
  const cx = Math.floor(x), cy = Math.floor(y);
  if (!(cx >= 0 && cy >= 0 && cx < w && cy < h)) return EMPTY_MASK;
  const start = cy * w + cx;
  if (d[start * 4 + 3] === 0) return EMPTY_MASK;
  const lab = labReader(d);
  const r0 = lab(start);
  const rl = r0[0], ra = r0[1], rb = r0[2];
  const T = Math.max(0, Math.min(100, o.tolerance)) / 100 * 0.35;
  const T2 = T * T;
  const n = w * h;
  const sel = new Uint8Array(n);
  const ok = (p: number): boolean => {
    if (d[p * 4 + 3] === 0) return false;
    const c = lab(p);
    const dl = c[0] - rl, da = c[1] - ra, db = c[2] - rb;
    return dl * dl + da * da + db * db <= T2;
  };
  let minX = w, minY = h, maxX = -1, maxY = -1;
  if (o.contiguous) {
    let stack = new Int32Array(4096);
    let sp = 0;
    stack[sp++] = start;
    sel[start] = 255;
    while (sp > 0) {
      const p = stack[--sp];
      const py = (p / w) | 0, px = p - py * w;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (sp + 4 > stack.length) { const g = new Int32Array(stack.length * 2); g.set(stack); stack = g; }
      if (px > 0 && !sel[p - 1] && ok(p - 1)) { sel[p - 1] = 255; stack[sp++] = p - 1; }
      if (px < w - 1 && !sel[p + 1] && ok(p + 1)) { sel[p + 1] = 255; stack[sp++] = p + 1; }
      if (py > 0 && !sel[p - w] && ok(p - w)) { sel[p - w] = 255; stack[sp++] = p - w; }
      if (py < h - 1 && !sel[p + w] && ok(p + w)) { sel[p + w] = 255; stack[sp++] = p + w; }
    }
  } else {
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const p = py * w + px;
        if (!ok(p)) continue;
        sel[p] = 255;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (maxX < 0) return EMPTY_MASK;
  const sb = smoothSelection(sel, w, h, { x0: minX, y0: minY, x1: maxX, y1: maxY }, d, o.contiguous, start);
  if (o.includeLines && lines && lines.width === w && lines.height === h) {
    includeLines(sel, w, h, lines, sb);
  }
  return cropMask({ data: sel, width: w, height: h });
}


/**
 * 選んだ面をなめらかにする（sel を書き換える）。窓は選んだ範囲 + 余白。戻りは整えたあとの外接矩形。
 * (a) 細かい抜けを閉じる（半径 = 長辺 / 650・1 以上）、(b) 周りを囲まれた小さな穴を埋める（面積が max(選んだ面積の 2%, 256) 未満）、
 * (c) 足した画素のうち 1 画素の突起と、離れ小島（選んだ面積の 0.2% 未満・contiguous のときだけ）を落とす。透明な画素は選ばない。
 */
function smoothSelection(sel: Uint8Array, w: number, h: number, b: { x0: number; y0: number; x1: number; y1: number }, rgba: Uint8ClampedArray, contiguous: boolean, start: number): { x0: number; y0: number; x1: number; y1: number } {
  const r = Math.max(1, Math.min(3, Math.round(Math.max(w, h) / 650)));
  const pad = r + 2;
  const x0 = Math.max(0, b.x0 - pad), y0 = Math.max(0, b.y0 - pad);
  const x1 = Math.min(w - 1, b.x1 + pad), y1 = Math.min(h - 1, b.y1 + pad);
  const ww = x1 - x0 + 1, wh = y1 - y0 + 1, wn = ww * wh;
  let cur = new Uint8Array(wn);
  const opaque = new Uint8Array(wn);
  for (let y = 0; y < wh; y++) {
    const so = (y0 + y) * w + x0;
    for (let x = 0; x < ww; x++) {
      if (sel[so + x]) cur[y * ww + x] = 1;
      if (rgba[(so + x) * 4 + 3] > 0) opaque[y * ww + x] = 1;
    }
  }
  // (a) 閉じる: 膨らませて縮める（窓の外は 0 とみなす）
  const dilate = (src: Uint8Array, erode: boolean): Uint8Array => {
    const tmp = new Uint8Array(wn), out = new Uint8Array(wn);
    for (let y = 0; y < wh; y++) {
      let cnt = 0;
      const row = y * ww;
      for (let x = -r; x < ww + r; x++) {
        const add = x + r, rem = x - r - 1;
        if (add < ww) cnt += src[row + add];
        if (rem >= 0) cnt -= src[row + rem];
        if (x >= 0 && x < ww) tmp[row + x] = erode ? (cnt === 2 * r + 1 ? 1 : 0) : (cnt > 0 ? 1 : 0);
      }
    }
    for (let x = 0; x < ww; x++) {
      let cnt = 0;
      for (let y = -r; y < wh + r; y++) {
        const add = y + r, rem = y - r - 1;
        if (add < wh) cnt += tmp[add * ww + x];
        if (rem >= 0) cnt -= tmp[rem * ww + x];
        if (y >= 0 && y < wh) out[y * ww + x] = erode ? (cnt === 2 * r + 1 ? 1 : 0) : (cnt > 0 ? 1 : 0);
      }
    }
    return out;
  };
  const closed = dilate(dilate(cur, false), true);
  for (let i = 0; i < wn; i++) cur[i] = (closed[i] || cur[i]) && opaque[i] ? 1 : 0;
  const orig = new Uint8Array(wn);
  for (let y = 0; y < wh; y++) { const so = (y0 + y) * w + x0; for (let x = 0; x < ww; x++) if (sel[so + x]) orig[y * ww + x] = 1; }
  const stack = new Int32Array(wn);
  let area = 0;
  for (let i = 0; i < wn; i++) area += cur[i];
  // (b) 穴を埋める: 窓の縁につながる 0 は外。残りの 0 の塊のうち小さい物を 1 にする（4 近傍）
  const holeMax = Math.max(0.02 * area, Math.min(256, w * h * 0.0002));
  const seen = new Uint8Array(wn); // 1 = 外、2 = 調べた穴
  let sp = 0;
  const grow = (i: number, mark: number, target: 0 | 1, from: Uint8Array, comp: number[] | null): void => {
    seen[i] = mark; stack[sp++] = i;
    while (sp > 0) {
      const p = stack[--sp];
      if (comp) comp.push(p);
      const x = p % ww;
      let j: number;
      if (x > 0 && from[(j = p - 1)] === target && !seen[j]) { seen[j] = mark; stack[sp++] = j; }
      if (x < ww - 1 && from[(j = p + 1)] === target && !seen[j]) { seen[j] = mark; stack[sp++] = j; }
      if (p >= ww && from[(j = p - ww)] === target && !seen[j]) { seen[j] = mark; stack[sp++] = j; }
      if (p < wn - ww && from[(j = p + ww)] === target && !seen[j]) { seen[j] = mark; stack[sp++] = j; }
    }
  };
  for (let x = 0; x < ww; x++) { if (!cur[x] && !seen[x]) grow(x, 1, 0, cur, null); const k = (wh - 1) * ww + x; if (!cur[k] && !seen[k]) grow(k, 1, 0, cur, null); }
  for (let y = 0; y < wh; y++) { const k = y * ww; if (!cur[k] && !seen[k]) grow(k, 1, 0, cur, null); const k2 = k + ww - 1; if (!cur[k2] && !seen[k2]) grow(k2, 1, 0, cur, null); }
  for (let i = 0; i < wn; i++) {
    if (cur[i] || seen[i]) continue;
    const comp: number[] = [];
    grow(i, 2, 0, cur, comp);
    if (comp.length < holeMax) for (const p of comp) cur[p] = 1;
  }
  // (c) 1 画素の突起（4 近傍の選択が 1 つだけ）
  const spikes: number[] = [];
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const i = y * ww + x;
      if (!cur[i]) continue;
      const c = (x > 0 ? cur[i - 1] : 0) + (x < ww - 1 ? cur[i + 1] : 0) + (y > 0 ? cur[i - ww] : 0) + (y < wh - 1 ? cur[i + ww] : 0);
      if (c === 1 && !orig[i]) spikes.push(i); // 選ばれていた画素は落とさない
    }
  }
  for (const i of spikes) cur[i] = 0;
  const startIdx = (((start / w) | 0) - y0) * ww + (start % w - x0);
  cur[startIdx] = opaque[startIdx];
  // 離れ小島（contiguous のときだけ）: もとの選択につながらない、閉じる・埋めるで出来た小さな塊
  if (contiguous) {
    area = 0;
    for (let i = 0; i < wn; i++) area += cur[i];
    const islandMax = 0.002 * area;
    seen.fill(0);
    for (let i = 0; i < wn; i++) if (cur[i] && orig[i]) seen[i] = 1;
    for (let i = 0; i < wn; i++) {
      if (!cur[i] || seen[i]) continue;
      const comp: number[] = [];
      grow(i, 2, 1, cur, comp);
      let attached = false;
      for (const p of comp) {
        const x = p % ww;
        if ((x > 0 && seen[p - 1] === 1) || (x < ww - 1 && seen[p + 1] === 1) || (p >= ww && seen[p - ww] === 1) || (p < wn - ww && seen[p + ww] === 1)) { attached = true; break; }
      }
      if (!attached && comp.length < islandMax) for (const p of comp) cur[p] = 0;
    }
  }
  // 書き戻し・外接矩形
  let nx0 = w, ny0 = h, nx1 = -1, ny1 = -1;
  for (let y = 0; y < wh; y++) {
    const so = (y0 + y) * w + x0;
    for (let x = 0; x < ww; x++) {
      const v = cur[y * ww + x] ? 255 : 0;
      sel[so + x] = v;
      if (v) {
        if (x0 + x < nx0) nx0 = x0 + x;
        if (x0 + x > nx1) nx1 = x0 + x;
        if (y0 + y < ny0) ny0 = y0 + y;
        if (y0 + y > ny1) ny1 = y0 + y;
      }
    }
  }
  return nx1 < 0 ? b : { x0: nx0, y0: ny0, x1: nx1, y1: ny1 };
}

/**
 * sel（255 = 選んだ面）に接する主線の画素を、sel に足す。
 * 線の画素 p は、面からの距離 dS(p) ≤ 「その場の線の太さ」のときだけ含める（線の画素だけをたどる＝線の向こうの面へは出ない）。
 * 太さは、線の中の「いちばん近い非線までの距離」r の、近くの最大値 R の 2 倍まで（円盤が覆う範囲へ R を伝えて引く）。
 */
function includeLines(sel: Uint8Array, w: number, h: number, lines: Mask, b: { x0: number; y0: number; x1: number; y1: number }): void {
  const M = Math.max(4, Math.ceil(Math.max(w, h) * 0.03)) + 2;
  const x0 = Math.max(0, b.x0 - M), y0 = Math.max(0, b.y0 - M);
  const x1 = Math.min(w - 1, b.x1 + M), y1 = Math.min(h - 1, b.y1 + M);
  const ww = x1 - x0 + 1, wh = y1 - y0 + 1;
  const wn = ww * wh;
  const isLine = new Uint8Array(wn);
  const inSel = new Uint8Array(wn);
  const notLine = new Uint8Array(wn);
  let any = false;
  for (let y = 0; y < wh; y++) {
    const so = (y0 + y) * w + x0;
    for (let x = 0; x < ww; x++) {
      const i = y * ww + x;
      if (sel[so + x]) { inSel[i] = 1; notLine[i] = 1; continue; }
      if (lines.data[so + x] >= 128) { isLine[i] = 1; any = true; } else notLine[i] = 1;
    }
  }
  if (!any) return;
  // r: 線の画素から一番近い非線までの距離
  const d2 = distanceSq(notLine, ww, wh);
  const R = new Float32Array(wn);
  const slack = new Float32Array(wn);
  for (let i = 0; i < wn; i++) if (isLine[i]) { const r = Math.sqrt(d2[i]); R[i] = r; slack[i] = r; }
  // R の伝え: 円盤（半径 r）が覆う画素へ r を伝える（8 近傍の距離で、前向き・後ろ向きを 2 回）
  const SQ2 = Math.SQRT2;
  const relax = (i: number, j: number, dist: number) => {
    if (!isLine[i] || !isLine[j]) return;
    const s = slack[j] - dist;
    if (s < 0) return;
    if (R[j] > R[i] || (R[j] === R[i] && s > slack[i])) { R[i] = R[j]; slack[i] = s; }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) {
      const i = y * ww + x;
      if (x > 0) relax(i, i - 1, 1);
      if (y > 0) {
        relax(i, i - ww, 1);
        if (x > 0) relax(i, i - ww - 1, SQ2);
        if (x < ww - 1) relax(i, i - ww + 1, SQ2);
      }
    }
    for (let y = wh - 1; y >= 0; y--) for (let x = ww - 1; x >= 0; x--) {
      const i = y * ww + x;
      if (x < ww - 1) relax(i, i + 1, 1);
      if (y < wh - 1) {
        relax(i, i + ww, 1);
        if (x < ww - 1) relax(i, i + ww + 1, SQ2);
        if (x > 0) relax(i, i + ww - 1, SQ2);
      }
    }
  }
  // dS: 面までの距離
  const dS2 = distanceSq(inSel, ww, wh);
  const reach = (i: number) => dS2[i] <= (2 * R[i] + 0.5) * (2 * R[i] + 0.5);
  // 面に接する線の画素から、線の画素だけをたどる
  const added = new Uint8Array(wn);
  let queue = new Int32Array(1024);
  let qn = 0;
  const push = (i: number) => {
    if (qn >= queue.length) { const g = new Int32Array(queue.length * 2); g.set(queue); queue = g; }
    queue[qn++] = i;
    added[i] = 1;
  };
  const neigh = (i: number, f: (j: number) => void) => {
    const x = i % ww, y = (i - x) / ww;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= wh) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const xx = x + dx;
        if (xx < 0 || xx >= ww) continue;
        f(yy * ww + xx);
      }
    }
  };
  for (let i = 0; i < wn; i++) {
    if (!isLine[i] || added[i]) continue;
    let touch = false;
    neigh(i, (j) => { if (inSel[j]) touch = true; });
    if (touch && reach(i)) push(i);
  }
  for (let head = 0; head < qn; head++) {
    const i = queue[head];
    neigh(i, (j) => { if (isLine[j] && !added[j] && reach(j)) push(j); });
  }
  for (let q = 0; q < qn; q++) {
    const i = queue[q];
    const x = i % ww, y = (i - x) / ww;
    sel[(y0 + y) * w + x0 + x] = 255;
  }
}

// ------------------------------------------------------------------------------------------
// 囲む

/** x0,y0,x1,y1,… を閉じた多角形として塗る（even-odd・縁は 1 画素のなめらかさ）。 */
export function lassoSelect(width: number, height: number, points: number[]): PartMask {
  const pts: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    if (Number.isFinite(points[i]) && Number.isFinite(points[i + 1])) pts.push(points[i], points[i + 1]);
  }
  const n = pts.length / 2;
  if (n < 3 || width <= 0 || height <= 0) return EMPTY_MASK;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (pts[i * 2] < minX) minX = pts[i * 2];
    if (pts[i * 2] > maxX) maxX = pts[i * 2];
    if (pts[i * 2 + 1] < minY) minY = pts[i * 2 + 1];
    if (pts[i * 2 + 1] > maxY) maxY = pts[i * 2 + 1];
  }
  const x0 = Math.max(0, Math.floor(minX)), y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(width, Math.ceil(maxX)), y1 = Math.min(height, Math.ceil(maxY));
  if (x1 <= x0 || y1 <= y0) return EMPTY_MASK;
  const bw = x1 - x0, bh = y1 - y0;
  const SUB = 4;
  const out = new Uint8Array(bw * bh);
  const acc = new Float32Array(bw);
  const xs: number[] = [];
  for (let y = 0; y < bh; y++) {
    acc.fill(0);
    for (let s = 0; s < SUB; s++) {
      const sy = y0 + y + (s + 0.5) / SUB;
      xs.length = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ay = pts[i * 2 + 1], by = pts[j * 2 + 1];
        if ((ay <= sy) === (by <= sy)) continue;
        const t = (sy - ay) / (by - ay);
        xs.push(pts[i * 2] + t * (pts[j * 2] - pts[i * 2]));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(x0, xs[k]) - x0, b = Math.min(x1, xs[k + 1]) - x0;
        if (b <= a) continue;
        const ia = Math.floor(a), ib = Math.min(bw - 1, Math.floor(b));
        if (ia === ib) { acc[ia] += b - a; continue; }
        acc[ia] += ia + 1 - a;
        for (let x = ia + 1; x < ib; x++) acc[x] += 1;
        if (ib < bw) acc[ib] += b - ib;
      }
    }
    for (let x = 0; x < bw; x++) {
      const v = acc[x] / SUB;
      out[y * bw + x] = v >= 0.999 ? 255 : Math.round(Math.min(1, v) * 255);
    }
  }
  return tighten(out, x0, y0, bw, bh);
}

// ------------------------------------------------------------------------------------------
// 主線

/** 主線のマスク（extractLineArt の inner・自動）。絵ごとに 1 回作って使い回す。 */
export function lineMask(img: RGBAImage): Mask {
  return extractLineArt(img, LINEART_DEFAULT).mask;
}

// ------------------------------------------------------------------------------------------
// 候補

const WORK_MAX_PIXELS = 2_400_000;
/** 被写体（一色の背景を除く）の判定に使う作業の画素数。open のたびに走るので候補より小さくする。 */
const SUBJECT_MAX_PIXELS = 250_000;
const NEAR_COLOR = 0.08;

interface Work { img: RGBAImage; alpha: Uint8Array }

/** 箱の平均で縮める（速い。縮小の質より速さがほしい被写体の判定用）。 */
function boxShrink(img: RGBAImage, nw: number, nh: number): RGBAImage {
  const { width: W, height: H, data } = img;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor((y * H) / nh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor((x * W) / nw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / nw));
      let r = 0, g = 0, b = 0, a = 0, c = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = (yy * W + xx) * 4;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; c++;
      }
      const o = (y * nw + x) * 4;
      out[o] = r / c; out[o + 1] = g / c; out[o + 2] = b / c; out[o + 3] = a / c;
    }
  }
  return { data: out, width: nw, height: nh };
}

function workImage(img: RGBAImage, maxPixels = WORK_MAX_PIXELS, fast = false): Work {
  const n = img.width * img.height;
  let w = img;
  if (n > maxPixels) {
    const f = Math.sqrt(maxPixels / n);
    const nw = Math.max(1, Math.round(img.width * f)), nh = Math.max(1, Math.round(img.height * f));
    w = fast ? boxShrink(img, nw, nh) : resize(img, nw, nh);
  }
  const alpha = new Uint8Array(w.width * w.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = w.data[i * 4 + 3];
  return { img: w, alpha };
}

/** 面（色でつながった塊）を union-find でまとめながら、接する長さの表を持つ。 */
class RegionGraph {
  parent: Int32Array;
  area: Float64Array;
  lab: Float64Array;
  adj: Map<number, number>[];
  readonly count: number;
  constructor(count: number, area: Int32Array, regionColor: Int32Array, palLab: Float32Array, isFace: (r: number) => boolean) {
    this.count = count;
    this.parent = new Int32Array(count);
    this.area = new Float64Array(count);
    this.lab = new Float64Array(count * 3);
    this.adj = new Array(count);
    for (let r = 0; r < count; r++) {
      this.parent[r] = r;
      this.area[r] = area[r];
      if (isFace(r)) {
        const c = regionColor[r];
        this.lab[r * 3] = palLab[c * 3]; this.lab[r * 3 + 1] = palLab[c * 3 + 1]; this.lab[r * 3 + 2] = palLab[c * 3 + 2];
      }
      this.adj[r] = new Map();
    }
  }
  find(r: number): number {
    while (this.parent[r] !== r) { this.parent[r] = this.parent[this.parent[r]]; r = this.parent[r]; }
    return r;
  }
  link(a: number, b: number): void {
    this.adj[a].set(b, (this.adj[a].get(b) ?? 0) + 1);
    this.adj[b].set(a, (this.adj[b].get(a) ?? 0) + 1);
  }
  /** src を dst へまとめる（どちらも代表）。 */
  merge(src: number, dst: number): void {
    const a1 = this.area[src], a2 = this.area[dst], t = a1 + a2;
    for (let k = 0; k < 3; k++) this.lab[dst * 3 + k] = (this.lab[dst * 3 + k] * a2 + this.lab[src * 3 + k] * a1) / t;
    this.area[dst] = t;
    this.parent[src] = dst;
    for (const [k, v] of this.adj[src]) {
      this.adj[k].delete(src);
      if (k === dst) continue;
      this.adj[k].set(dst, (this.adj[k].get(dst) ?? 0) + v);
      this.adj[dst].set(k, (this.adj[dst].get(k) ?? 0) + v);
    }
    this.adj[dst].delete(src);
    this.adj[src].clear();
  }
  /** 「同じ色」とみなす距離。暗い所は OKLab の差が小さく出るので、暗いほど厳しくする（L 0.6 以上で NEAR_COLOR・L 0.2 で 0.3 倍）。 */
  nearLimit(a: number, b: number): number {
    const L = (this.lab[a * 3] + this.lab[b * 3]) / 2;
    return NEAR_COLOR * Math.max(0.3, Math.min(1, L / 0.6));
  }
  dist(a: number, b: number): number {
    const dl = this.lab[a * 3] - this.lab[b * 3], da = this.lab[a * 3 + 1] - this.lab[b * 3 + 1], db = this.lab[a * 3 + 2] - this.lab[b * 3 + 2];
    return Math.sqrt(dl * dl + da * da + db * db);
  }
}

/** 色の面から候補を出す（AI なし）。決定的。完璧な分け方は目指さない。 */
/** 面の分け方（1〜3）と背景の判定（外周の半分以上に接する面）。autoCandidates と backgroundMask が共有する。 */
function analyze(img: RGBAImage, minShare: number, maxPixels: number) {
  const work = workImage(img, maxPixels, maxPixels !== WORK_MAX_PIXELS);
  const w = work.img.width, h = work.img.height, n = w * h;
  let subject = 0;
  for (let i = 0; i < n; i++) if (work.alpha[i] > 0) subject++;
  if (subject === 0) return null;
  const areaMin = Math.max(1, Math.round(minShare * subject));

  // 1. 減色 → 主線を別扱いにして、同じ色でつながった面に分ける
  const lines = lineMask(work.img);
  const q = quantize(work.img, 32);
  const index = q.index;
  for (let i = 0; i < n; i++) if (index[i] !== TRANSPARENT && lines.data[i] >= 128) index[i] = LINE;
  const reg = labelRegions(index, w, h);
  const isFace = (r: number) => reg.color[r] !== TRANSPARENT && reg.color[r] !== LINE;
  const g = new RegionGraph(reg.count, reg.area, reg.color, q.lab, isFace);
  const L = reg.labels;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = L[y * w + x];
      if (!isFace(a)) continue;
      if (x + 1 < w) { const b = L[y * w + x + 1]; if (b !== a && isFace(b)) g.link(a, b); }
      if (y + 1 < h) { const b = L[(y + 1) * w + x]; if (b !== a && isFace(b)) g.link(a, b); }
    }
  }

  // 2. 小さい面は、境を一番長く接する面へ
  const faces: number[] = [];
  for (let r = 0; r < reg.count; r++) if (isFace(r)) faces.push(r);
  const bySize = faces.slice().sort((a, b) => g.area[a] - g.area[b] || a - b);
  for (const r of bySize) {
    if (g.parent[r] !== r || g.area[r] >= areaMin) continue;
    // 接している面のうち、色がいちばん近い面へ（同じなら境が長い面）
    let best = -1, bestD = Infinity, bestLen = 0;
    for (const [k, len] of g.adj[r]) {
      const d = g.dist(r, k);
      if (d < bestD - 1e-12 || (Math.abs(d - bestD) <= 1e-12 && (len > bestLen || (len === bestLen && k < best)))) { best = k; bestD = d; bestLen = len; }
    }
    if (best >= 0) g.merge(r, best);
  }

  // 3. 色が近くて接している面はまとめる（塗りと影を 1 つに）
  for (let round = 0; round < 8; round++) {
    const pairs: { a: number; b: number; d: number }[] = [];
    for (const r of faces) {
      if (g.parent[r] !== r) continue;
      for (const k of g.adj[r].keys()) if (r < k) { const d = g.dist(r, k); if (d <= g.nearLimit(r, k)) pairs.push({ a: r, b: k, d }); }
    }
    if (pairs.length === 0) break;
    pairs.sort((p, s) => p.d - s.d || p.a - s.a || p.b - s.b);
    let merged = 0;
    for (const p of pairs) {
      if (g.parent[p.a] !== p.a || g.parent[p.b] !== p.b) continue;
      if (!g.adj[p.a].has(p.b) || g.dist(p.a, p.b) > g.nearLimit(p.a, p.b)) continue;
      if (g.area[p.a] >= g.area[p.b]) g.merge(p.b, p.a); else g.merge(p.a, p.b);
      merged++;
    }
    if (merged === 0) break;
  }

  // 4. 面積の大きい順に max 個
  // 背景: 絵の外周の画素の半分以上に接している面は、候補にしない（外周の大半に接する面が無ければ何も外さない）
  const perim = new Map<number, number>();
  let perimTotal = 0;
  const onPerim = (i: number) => {
    perimTotal++;
    if (work.alpha[i] === 0 || !isFace(L[i])) return;
    const rep = g.find(L[i]);
    perim.set(rep, (perim.get(rep) ?? 0) + 1);
  };
  for (let x = 0; x < w; x++) { onPerim(x); if (h > 1) onPerim((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { onPerim(y * w); if (w > 1) onPerim(y * w + w - 1); }
  const all: number[] = [];
  for (const r of faces) if (g.parent[r] === r && g.area[r] >= areaMin) all.push(r);
  let bg = new Set(all.filter((r) => (perim.get(r) ?? 0) * 2 >= perimTotal));
  // 全部が背景扱い（1 色の絵など）なら、何も外さない
  if (bg.size >= all.length) bg = new Set();
  return { work, w, h, n, L, g, isFace, reg, areaMin, all, bg };
}

/**
 * 一色の背景の画素の印（1 = 背景）。autoCandidates が候補から外す背景と同じ判定。無ければ null。
 * 大きい絵は小さくして判定し、最近傍で全面に戻す。
 */
export function backgroundMask(img: RGBAImage): Uint8Array | null {
  const W = img.width, H = img.height;
  if (W <= 0 || H <= 0) return null;
  const a = analyze(img, 0.01, SUBJECT_MAX_PIXELS);
  if (!a || a.bg.size === 0) return null;
  const { work, w, h, L, g, isFace, bg } = a;
  const small = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < small.length; i++) {
    if (work.alpha[i] === 0 || !isFace(L[i])) continue;
    if (bg.has(g.find(L[i]))) { small[i] = 1; any = true; }
  }
  if (!any) return null;
  if (w === W && h === H) return small;
  // 背景の色（小さい絵の背景画素の平均）。縮小で境がずれた帯では、この色に近い画素だけを背景にする。
  let sr = 0, sg = 0, sb = 0, sc = 0;
  for (let i = 0; i < small.length; i++) if (small[i]) { sr += work.img.data[i * 4]; sg += work.img.data[i * 4 + 1]; sb += work.img.data[i * 4 + 2]; sc++; }
  const br = sr / sc, bgc = sg / sc, bb = sb / sc;
  const near = (i: number) => Math.abs(img.data[i * 4] - br) <= 40 && Math.abs(img.data[i * 4 + 1] - bgc) <= 40 && Math.abs(img.data[i * 4 + 2] - bb) <= 40 && img.data[i * 4 + 3] > 0;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const wy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / H));
    for (let x = 0; x < W; x++) {
      const wx = Math.min(w - 1, Math.floor(((x + 0.5) * w) / W));
      const c = wy * w + wx;
      const here = small[c] === 1;
      const edge = (wx > 0 && (small[c - 1] === 1) !== here) || (wx < w - 1 && (small[c + 1] === 1) !== here) || (wy > 0 && (small[c - w] === 1) !== here) || (wy < h - 1 && (small[c + w] === 1) !== here);
      const i = y * W + x;
      out[i] = edge ? (near(i) ? 1 : 0) : here ? 1 : 0;
    }
  }
  return out;
}

export function autoCandidates(img: RGBAImage, o: AutoOptions): Candidate[] {
  const W = img.width, H = img.height;
  if (W <= 0 || H <= 0) return [];
  const max = Math.max(2, Math.min(24, Math.floor(o.max)));
  const minShare = Math.max(0, Math.min(0.5, o.minShare));
  const a = analyze(img, minShare, WORK_MAX_PIXELS);
  if (!a) return [];
  const { work, w, h, n, L, g, isFace, reg, areaMin, all, bg } = a;
  const reps = bg.size > 0 ? all.filter((r) => !bg.has(r)) : all;
  reps.sort((a, b) => g.area[b] - g.area[a] || a - b);
  const top = reps.slice(0, max);
  const rank = new Int16Array(reg.count).fill(-1);
  top.forEach((r, i) => { rank[r] = i; });
  const owner = new Int16Array(n).fill(-1);
  /** 主線・縁の半透明・取り残した小さな面。候補の面へ配ってよい画素。 */
  const passable = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (work.alpha[i] === 0) continue;
    const r = L[i];
    if (isFace(r)) {
      const rep = g.find(r);
      if (rank[rep] >= 0) owner[i] = rank[rep];
      else if (g.area[rep] < areaMin) passable[i] = 1;
    } else passable[i] = 1;
  }

  // 5. 主線を接する面へ配る（面から幅優先で、通れる画素だけをたどる）
  let queue = new Int32Array(Math.max(1024, n >> 3));
  let qn = 0;
  for (let i = 0; i < n; i++) if (owner[i] >= 0) { if (qn >= queue.length) { const t = new Int32Array(queue.length * 2); t.set(queue); queue = t; } queue[qn++] = i; }
  for (let head = 0; head < qn; head++) {
    const p = queue[head];
    const x = p % w, y = (p - x) / w;
    const own = owner[p];
    const tryAt = (j: number) => {
      if (!passable[j] || owner[j] >= 0) return;
      owner[j] = own;
      if (qn >= queue.length) { const t = new Int32Array(queue.length * 2); t.set(queue); queue = t; }
      queue[qn++] = j;
    };
    if (x > 0) tryAt(p - 1);
    if (x < w - 1) tryAt(p + 1);
    if (y > 0) tryAt(p - w);
    if (y < h - 1) tryAt(p + w);
  }

  // 6. 全面の大きさのマスクへ（作業の解像度が違うときは最近傍で引き伸ばす）
  return ownersToCandidates(owner, w, h, top.length, W, H, img.data);
}

/** owner（作業解像度の番号の絵・-1 = なし）→ 全面の解像度の候補。面積の大きい順に並べ直す。 */
function ownersToCandidates(owner: Int16Array, w: number, h: number, count: number, W: number, H: number, rgba: Uint8ClampedArray): Candidate[] {
  const bb = Array.from({ length: count }, () => ({ x0: w, y0: h, x1: -1, y1: -1 }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = owner[y * w + x];
    if (k < 0) continue;
    const b = bb[k];
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  let subject = 0;
  for (let i = 0; i < W * H; i++) if (rgba[i * 4 + 3] > 0) subject++;
  const out: Candidate[] = [];
  const sx = w / W, sy = h / H;
  for (let k = 0; k < count; k++) {
    const b = bb[k];
    if (b.x1 < 0) continue;
    // 全面の座標の範囲
    const fx0 = Math.max(0, Math.floor(b.x0 / sx)), fy0 = Math.max(0, Math.floor(b.y0 / sy));
    const fx1 = Math.min(W, Math.ceil((b.x1 + 1) / sx)), fy1 = Math.min(H, Math.ceil((b.y1 + 1) / sy));
    const bw = fx1 - fx0, bh = fy1 - fy0;
    if (bw <= 0 || bh <= 0) continue;
    const data = new Uint8Array(bw * bh);
    let area = 0;
    for (let y = 0; y < bh; y++) {
      const wy = Math.min(h - 1, Math.floor((fy0 + y + 0.5) * sy));
      for (let x = 0; x < bw; x++) {
        const wx = Math.min(w - 1, Math.floor((fx0 + x + 0.5) * sx));
        if (owner[wy * w + wx] !== k) continue;
        if (rgba[((fy0 + y) * W + fx0 + x) * 4 + 3] === 0) continue;
        data[y * bw + x] = 255;
        area++;
      }
    }
    if (area === 0) continue;
    out.push({ mask: tighten(data, fx0, fy0, bw, bh), share: subject > 0 ? area / subject : 0 });
  }
  // 面積の大きい順（同じなら元の順）
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.share - a.c.share || a.i - b.i)
    .map((e) => e.c);
}

/** 背景に取られた候補を落とす（契約 §5.2）。 */
export const BG_KEEP_OF_MASK = 0.05;
export const BG_KEEP_OF_IMAGE = 0.0005;

/**
 * 平らな背景を除いたあとに残る面が、その候補の元の面の 5% 未満か、絵全体の 0.05% 未満なら落とす（残りは順序のまま）。
 * subj は「背景を 0 にした被写体のアルファ」（全面・1 画素 1 バイト）。背景の無い絵では subj = alpha なので、小さすぎる物だけが落ちる。
 */
export function dropBackgroundCandidates(masks: readonly PartMask[], subj: Uint8Array, width: number, height: number): PartMask[] {
  const minImage = BG_KEEP_OF_IMAGE * width * height;
  return masks.filter((m) => {
    let orig = 0, rest = 0;
    for (let y = 0; y < m.height; y++) {
      const gy = m.y + y;
      if (gy < 0 || gy >= height) continue;
      for (let x = 0; x < m.width; x++) {
        const gx = m.x + x;
        if (gx < 0 || gx >= width || m.data[y * m.width + x] === 0) continue;
        orig++;
        if (subj[gy * width + gx] > 0) rest++;
      }
    }
    return orig > 0 && rest >= BG_KEEP_OF_MASK * orig && rest >= minImage;
  });
}

/** AI サーバの番号の絵（0 = なし・1..N = 候補）→ 候補。alpha 0 の所は入れない。面積の大きい順（番号の順は変えない）。 */
export function labelsToCandidates(labels: Uint8Array, width: number, height: number, alpha: Uint8Array): Candidate[] {
  const n = width * height;
  if (n === 0 || labels.length < n) return [];
  let maxL = 0;
  for (let i = 0; i < n; i++) if (labels[i] > maxL) maxL = labels[i];
  if (maxL === 0) return [];
  const bb = Array.from({ length: maxL + 1 }, () => ({ x0: width, y0: height, x1: -1, y1: -1 }));
  let subject = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (alpha[i] > 0) subject++;
    const k = labels[i];
    if (k === 0 || alpha[i] === 0) continue;
    const b = bb[k];
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  const out: Candidate[] = [];
  for (let k = 1; k <= maxL; k++) {
    const b = bb[k];
    if (b.x1 < 0) continue;
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
    const data = new Uint8Array(bw * bh);
    let area = 0;
    for (let y = 0; y < bh; y++) {
      const so = (b.y0 + y) * width + b.x0;
      for (let x = 0; x < bw; x++) if (labels[so + x] === k && alpha[so + x] > 0) { data[y * bw + x] = 255; area++; }
    }
    if (area === 0) continue;
    out.push({ mask: { x: b.x0, y: b.y0, width: bw, height: bh, data }, share: subject > 0 ? area / subject : 0 });
  }
  return out;
}
