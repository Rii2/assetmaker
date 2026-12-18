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
  if (o.includeLines && lines && lines.width === w && lines.height === h) {
    includeLines(sel, w, h, lines, { x0: minX, y0: minY, x1: maxX, y1: maxY });
  }
  return cropMask({ data: sel, width: w, height: h });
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
const NEAR_COLOR = 0.08;

interface Work { img: RGBAImage; alpha: Uint8Array }

function workImage(img: RGBAImage): Work {
  const n = img.width * img.height;
  let w = img;
  if (n > WORK_MAX_PIXELS) {
    const f = Math.sqrt(WORK_MAX_PIXELS / n);
    w = resize(img, Math.max(1, Math.round(img.width * f)), Math.max(1, Math.round(img.height * f)));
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
  dist(a: number, b: number): number {
    const dl = this.lab[a * 3] - this.lab[b * 3], da = this.lab[a * 3 + 1] - this.lab[b * 3 + 1], db = this.lab[a * 3 + 2] - this.lab[b * 3 + 2];
    return Math.sqrt(dl * dl + da * da + db * db);
  }
}

/** 色の面から候補を出す（AI なし）。決定的。完璧な分け方は目指さない。 */
export function autoCandidates(img: RGBAImage, o: AutoOptions): Candidate[] {
  const W = img.width, H = img.height;
  if (W <= 0 || H <= 0) return [];
  const max = Math.max(2, Math.min(24, Math.floor(o.max)));
  const minShare = Math.max(0, Math.min(0.5, o.minShare));
  const work = workImage(img);
  const w = work.img.width, h = work.img.height, n = w * h;
  let subject = 0;
  for (let i = 0; i < n; i++) if (work.alpha[i] > 0) subject++;
  if (subject === 0) return [];
  const areaMin = Math.max(1, Math.round(minShare * subject));

  // 1. 減色 → 主線を別扱いにして、同じ色でつながった面に分ける
  const lines = lineMask(work.img);
  const q = quantize(work.img, 0);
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
    let best = -1, bestLen = 0;
    for (const [k, len] of g.adj[r]) {
      if (len > bestLen || (len === bestLen && best >= 0 && (g.area[k] > g.area[best] || (g.area[k] === g.area[best] && k < best)))) { best = k; bestLen = len; }
    }
    if (best >= 0) g.merge(r, best);
  }

  // 3. 色が近くて接している面はまとめる（塗りと影を 1 つに）
  for (let round = 0; round < 8; round++) {
    const pairs: { a: number; b: number; d: number }[] = [];
    for (const r of faces) {
      if (g.parent[r] !== r) continue;
      for (const k of g.adj[r].keys()) if (r < k) { const d = g.dist(r, k); if (d <= NEAR_COLOR) pairs.push({ a: r, b: k, d }); }
    }
    if (pairs.length === 0) break;
    pairs.sort((p, s) => p.d - s.d || p.a - s.a || p.b - s.b);
    let merged = 0;
    for (const p of pairs) {
      if (g.parent[p.a] !== p.a || g.parent[p.b] !== p.b) continue;
      if (!g.adj[p.a].has(p.b) || g.dist(p.a, p.b) > NEAR_COLOR) continue;
      if (g.area[p.a] >= g.area[p.b]) g.merge(p.b, p.a); else g.merge(p.a, p.b);
      merged++;
    }
    if (merged === 0) break;
  }

  // 4. 面積の大きい順に max 個
  const reps: number[] = [];
  for (const r of faces) if (g.parent[r] === r && g.area[r] >= areaMin) reps.push(r);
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
