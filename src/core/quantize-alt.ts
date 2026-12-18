// Phase 3: パレットを作る段の差し替え（Median Cut・Octree・Wu）と、色の保護（先に枠を取る）。
// どれも決定的（乱数なし）。作ったパレットは quantize() が k-means の初期値として受け取り、
// 今までの「平らな画素と細線の芯で学習 → 縁は混ざりとして分解して割り当て」に渡す。
import { rgbToOklab } from './color.ts';
import type { ColorProtect } from './types.ts';

/** quantize の画素の分類。 */
export const FLAT = 1, RIDGE = 2, EDGE = 3;

/** 学習に使う点: OKLab（3 つ組）・重み・平均の sRGB（Octree 用）。 */
export interface WeightedPoints {
  lab: Float32Array;
  rgb: Float32Array;
  w: Float64Array;
  count: number;
}

function wmean(p: WeightedPoints, idx: ArrayLike<number>, from: number, to: number): [number, number, number] {
  let s0 = 0, s1 = 0, s2 = 0, W = 0;
  for (let t = from; t < to; t++) {
    const i = idx[t], w = p.w[i];
    s0 += p.lab[i * 3] * w; s1 += p.lab[i * 3 + 1] * w; s2 += p.lab[i * 3 + 2] * w; W += w;
  }
  return W > 0 ? [s0 / W, s1 / W, s2 / W] : [p.lab[idx[from] * 3], p.lab[idx[from] * 3 + 1], p.lab[idx[from] * 3 + 2]];
}

// ---------------------------------------------------------------------------------------------
// Median Cut

/** 重み × 広がりが最大の箱を、最長軸の（重みつき）中央値で割る。OKLab。 */
export function medianCut(p: WeightedPoints, k: number): Float64Array {
  const idx = new Int32Array(p.count);
  let used = 0;
  for (let i = 0; i < p.count; i++) if (p.w[i] > 0) idx[used++] = i;
  if (used === 0) return new Float64Array(0);
  interface Box { from: number; to: number; axis: number; extent: number; weight: number; score: number }
  const measure = (from: number, to: number): Box => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let weight = 0;
    for (let t = from; t < to; t++) {
      const i = idx[t];
      weight += p.w[i];
      for (let a = 0; a < 3; a++) {
        const v = p.lab[i * 3 + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
    let axis = 0, extent = 0;
    for (let a = 0; a < 3; a++) if (hi[a] - lo[a] > extent) { extent = hi[a] - lo[a]; axis = a; }
    const splittable = to - from >= 2 && extent > 1e-9;
    return { from, to, axis, extent, weight, score: splittable ? weight * extent : -1 };
  };
  const boxes: Box[] = [measure(0, used)];
  while (boxes.length < k) {
    let bi = -1, bs = 0;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].score > bs) { bs = boxes[i].score; bi = i; }
    if (bi < 0) break;
    const b = boxes[bi];
    const sub = idx.subarray(b.from, b.to);
    const off = b.axis;
    sub.sort((x, y) => p.lab[x * 3 + off] - p.lab[y * 3 + off] || x - y);
    // 重みの中央値。両側が空にならないようにする。
    let acc = 0, cut = b.from + 1;
    for (let t = b.from; t < b.to - 1; t++) {
      acc += p.w[idx[t]];
      cut = t + 1;
      if (acc >= b.weight / 2) break;
    }
    boxes.splice(bi, 1, measure(b.from, cut), measure(cut, b.to));
  }
  const out = new Float64Array(boxes.length * 3);
  boxes.forEach((b, i) => out.set(wmean(p, idx, b.from, b.to), i * 3));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Octree（深さ 6）

interface OctNode { w: number; l: number; a: number; b: number; kids: (OctNode | undefined)[] | null; depth: number }

/** 深さ 6 の八分木に入れ、葉が k を超えたら、画素数の少ない深い節からまとめる。 */
export function octree(p: WeightedPoints, k: number): Float64Array {
  const DEPTH = 6;
  const root: OctNode = { w: 0, l: 0, a: 0, b: 0, kids: [], depth: 0 };
  const byDepth: OctNode[][] = Array.from({ length: DEPTH + 1 }, () => []);
  byDepth[0].push(root);
  let leaves = 0;
  for (let i = 0; i < p.count; i++) {
    const w = p.w[i];
    if (w <= 0) continue;
    const r = Math.max(0, Math.min(255, Math.round(p.rgb[i * 3]))), g = Math.max(0, Math.min(255, Math.round(p.rgb[i * 3 + 1]))), b = Math.max(0, Math.min(255, Math.round(p.rgb[i * 3 + 2])));
    let node = root;
    for (let d = 0; d < DEPTH; d++) {
      const sh = 7 - d;
      const c = (((r >> sh) & 1) << 2) | (((g >> sh) & 1) << 1) | ((b >> sh) & 1);
      let next = node.kids![c];
      if (!next) {
        next = { w: 0, l: 0, a: 0, b: 0, kids: d + 1 < DEPTH ? [] : null, depth: d + 1 };
        node.kids![c] = next;
        byDepth[d + 1].push(next);
        if (d + 1 === DEPTH) leaves++;
      }
      node = next;
    }
    node.w += w; node.l += p.lab[i * 3] * w; node.a += p.lab[i * 3 + 1] * w; node.b += p.lab[i * 3 + 2] * w;
  }
  if (leaves === 0) return new Float64Array(0);
  // 葉（深さ 6）の親から順に、重みの小さい節から葉にまとめる。
  const isLeaf = new Set<OctNode>(byDepth[DEPTH]);
  const sumUp = (n: OctNode) => {
    for (const c of n.kids!) if (c) { n.w += c.w; n.l += c.l; n.a += c.a; n.b += c.b; isLeaf.delete(c); leaves--; }
    n.kids = null;
    isLeaf.add(n);
    leaves++;
  };
  for (let d = DEPTH - 1; d >= 0 && leaves > k; d--) {
    // この段の節の子は、下の段をまとめ終えているので全部葉
    const level = byDepth[d].filter((n) => n.kids).map((n) => ({ n, w: n.kids!.reduce((s, c) => s + (c ? c.w : 0), 0) }));
    level.sort((x, y) => x.w - y.w);
    for (const { n } of level) {
      if (leaves <= k) break;
      sumUp(n);
    }
  }
  const list = [...isLeaf].filter((n) => n.w > 0);
  list.sort((x, y) => y.w - x.w || x.l - y.l || x.a - y.a || x.b - y.b);
  const out = new Float64Array(Math.min(k, list.length) * 3);
  for (let i = 0; i * 3 < out.length; i++) {
    const n = list[i];
    out[i * 3] = n.l / n.w; out[i * 3 + 1] = n.a / n.w; out[i * 3 + 2] = n.b / n.w;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Wu（Xiaolin Wu 1992）: 32³ のヒストグラムの累積モーメントで、分散の減りが最大の切り方を選ぶ。OKLab。

const WU = 32, WU1 = WU + 1;
const A_MIN = -0.4, A_SPAN = 0.8;

export function wu(p: WeightedPoints, k: number): Float64Array {
  const size = WU1 * WU1 * WU1;
  const cw = new Float64Array(size), c0 = new Float64Array(size), c1 = new Float64Array(size), c2 = new Float64Array(size), cq = new Float64Array(size);
  const at = (i: number, j: number, l: number) => (i * WU1 + j) * WU1 + l;
  const cell = (v: number, lo: number, span: number) => Math.max(0, Math.min(WU - 1, Math.floor(((v - lo) / span) * WU)));
  let any = false;
  for (let t = 0; t < p.count; t++) {
    const w = p.w[t];
    if (w <= 0) continue;
    any = true;
    const L = p.lab[t * 3], a = p.lab[t * 3 + 1], b = p.lab[t * 3 + 2];
    const o = at(cell(L, 0, 1) + 1, cell(a, A_MIN, A_SPAN) + 1, cell(b, A_MIN, A_SPAN) + 1);
    cw[o] += w; c0[o] += L * w; c1[o] += a * w; c2[o] += b * w; cq[o] += (L * L + a * a + b * b) * w;
  }
  if (!any) return new Float64Array(0);
  // 3 次元の累積（添字 i は「セル i-1 まで」の和）
  for (const arr of [cw, c0, c1, c2, cq])
    for (let i = 1; i < WU1; i++)
      for (let j = 1; j < WU1; j++)
        for (let l = 1; l < WU1; l++)
          arr[at(i, j, l)] += arr[at(i - 1, j, l)] + arr[at(i, j - 1, l)] + arr[at(i, j, l - 1)] - arr[at(i - 1, j - 1, l)] - arr[at(i - 1, j, l - 1)] - arr[at(i, j - 1, l - 1)] + arr[at(i - 1, j - 1, l - 1)];

  type Box = [number, number, number, number, number, number]; // lo/hi（半開区間）× 3 軸
  const vol = (m: Float64Array, b: Box) =>
    m[at(b[1], b[3], b[5])] - m[at(b[0], b[3], b[5])] - m[at(b[1], b[2], b[5])] - m[at(b[1], b[3], b[4])] +
    m[at(b[0], b[2], b[5])] + m[at(b[0], b[3], b[4])] + m[at(b[1], b[2], b[4])] - m[at(b[0], b[2], b[4])];
  const variance = (b: Box) => {
    const w = vol(cw, b);
    if (w <= 0) return 0;
    const s0 = vol(c0, b), s1 = vol(c1, b), s2 = vol(c2, b);
    return vol(cq, b) - (s0 * s0 + s1 * s1 + s2 * s2) / w;
  };
  const half = (b: Box, axis: number, c: number, upper: boolean): Box => {
    const r = b.slice() as Box;
    if (upper) r[axis * 2] = c; else r[axis * 2 + 1] = c;
    return r;
  };
  const gain = (b: Box, axis: number, c: number) => {
    let g = 0;
    for (const up of [false, true]) {
      const h = half(b, axis, c, up);
      const w = vol(cw, h);
      if (w <= 0) return -1;
      const s0 = vol(c0, h), s1 = vol(c1, h), s2 = vol(c2, h);
      g += (s0 * s0 + s1 * s1 + s2 * s2) / w;
    }
    return g;
  };
  const boxes: Box[] = [[0, WU, 0, WU, 0, WU]];
  const vars = [variance(boxes[0])];
  while (boxes.length < k) {
    let bi = -1, bv = 1e-12;
    for (let i = 0; i < boxes.length; i++) if (vars[i] > bv) { bv = vars[i]; bi = i; }
    if (bi < 0) break;
    const b = boxes[bi];
    let bestG = -1, bAxis = -1, bCut = -1;
    for (let axis = 0; axis < 3; axis++)
      for (let c = b[axis * 2] + 1; c < b[axis * 2 + 1]; c++) {
        const g = gain(b, axis, c);
        if (g > bestG) { bestG = g; bAxis = axis; bCut = c; }
      }
    if (bAxis < 0) { vars[bi] = 0; continue; } // これ以上切れない
    const lo = half(b, bAxis, bCut, false), hi = half(b, bAxis, bCut, true);
    boxes.splice(bi, 1, lo, hi);
    vars.splice(bi, 1, variance(lo), variance(hi));
  }
  const out: number[] = [];
  for (const b of boxes) {
    const w = vol(cw, b);
    if (w > 0) out.push(vol(c0, b) / w, vol(c1, b) / w, vol(c2, b) / w);
  }
  return Float64Array.from(out);
}

// ---------------------------------------------------------------------------------------------
// 色の保護: 先に枠を取る

/** 保護で取った枠（OKLab）。 */
export interface Slots { centers: number[][] }

/** 保護のしきい値。契約 §3.1 の表を出発点に、絵で確かめた値。 */
export const PROTECT_TUNING = {
  outlineDarkPercentile: 0.25,
  skinHue: [25, 85] as [number, number],
  skinChroma: [0.025, 0.16] as [number, number],
  skinLight: [0.45, 0.93] as [number, number],
  skinMinShare: 0.005,
  shadowPercentile: 0.2,
  highlightLight: 0.9,
  highlightLift: 0.15,
  highlightMinPixels: 8,
  highlightRadius: 0.02,
  mergeDist: 0.02,
  sampleCap: 20000,
};

/** 重みつき k-means（小さい点群用・決定的）。重みは全部 1。 */
function smallKmeans(pts: Float32Array, n: number, m: number): number[][] {
  if (n === 0 || m <= 0) return [];
  let mean0 = 0, mean1 = 0, mean2 = 0;
  for (let i = 0; i < n; i++) { mean0 += pts[i * 3]; mean1 += pts[i * 3 + 1]; mean2 += pts[i * 3 + 2]; }
  mean0 /= n; mean1 /= n; mean2 /= n;
  const d2 = (i: number, c: Float64Array, j: number) => (pts[i * 3] - c[j * 3]) ** 2 + (pts[i * 3 + 1] - c[j * 3 + 1]) ** 2 + (pts[i * 3 + 2] - c[j * 3 + 2]) ** 2;
  if (m === 1) return [[mean0, mean1, mean2]];
  const cen = new Float64Array(m * 3);
  const near = new Float64Array(n).fill(Infinity);
  // 平均から一番遠い点から始めて、遠い点を足していく（決定的）
  let best = 0, bd = -1;
  for (let i = 0; i < n; i++) {
    const d = (pts[i * 3] - mean0) ** 2 + (pts[i * 3 + 1] - mean1) ** 2 + (pts[i * 3 + 2] - mean2) ** 2;
    if (d > bd) { bd = d; best = i; }
  }
  let k = 0;
  for (; k < m; k++) {
    cen[k * 3] = pts[best * 3]; cen[k * 3 + 1] = pts[best * 3 + 1]; cen[k * 3 + 2] = pts[best * 3 + 2];
    let score = -1, nb = 0;
    for (let i = 0; i < n; i++) {
      const d = d2(i, cen, k);
      if (d < near[i]) near[i] = d;
      if (near[i] > score) { score = near[i]; nb = i; }
    }
    best = nb;
    if (score <= 1e-9) { k++; break; }
  }
  const kk = k;
  const asg = new Int32Array(n);
  for (let it = 0; it < 12; it++) {
    const acc = new Float64Array(kk * 4);
    let changed = 0;
    for (let i = 0; i < n; i++) {
      let bj = 0, bdd = Infinity;
      for (let j = 0; j < kk; j++) { const d = d2(i, cen, j); if (d < bdd) { bdd = d; bj = j; } }
      if (asg[i] !== bj || it === 0) changed++;
      asg[i] = bj;
      acc[bj * 4] += pts[i * 3]; acc[bj * 4 + 1] += pts[i * 3 + 1]; acc[bj * 4 + 2] += pts[i * 3 + 2]; acc[bj * 4 + 3]++;
    }
    for (let j = 0; j < kk; j++) if (acc[j * 4 + 3] > 0) {
      cen[j * 3] = acc[j * 4] / acc[j * 4 + 3]; cen[j * 3 + 1] = acc[j * 4 + 1] / acc[j * 4 + 3]; cen[j * 3 + 2] = acc[j * 4 + 2] / acc[j * 4 + 3];
    }
    if (changed === 0) break;
  }
  const out: number[][] = [];
  const cnt = new Int32Array(kk);
  for (let i = 0; i < n; i++) cnt[asg[i]]++;
  for (let j = 0; j < kk; j++) if (cnt[j] > 0) out.push([cen[j * 3], cen[j * 3 + 1], cen[j * 3 + 2]]);
  return out;
}

/**
 * 保護ごとに、その種類の画素だけから m 色を学習して枠にする。近すぎる枠は 1 つにまとめ、
 * 全部で K - max(1, K/4) を超えない（通常の学習に最低 K/4 は残す）。
 * 優先順: 輪郭 → 肌 → ハイライト → 影。gradient・alpha は枠を取らない（quantize 側が重みで扱う）。
 */
export function protectSlots(data: Uint8ClampedArray, w: number, h: number, cls: Uint8Array, protect: ColorProtect, K: number): number[][] {
  const T = PROTECT_TUNING;
  const want = !!(protect.outline || protect.skin || protect.shadow || protect.highlight);
  if (!want) return [];
  const n = w * h;
  // 6 ビット RGB ごとの OKLab（分類のしきい値はあいまいなので、これで十分）
  const cache = new Float32Array(3 << 18);
  const has = new Uint8Array(1 << 18);
  const tmp = new Float32Array(3);
  const lab = (o: number): number => {
    const key = ((data[o] >> 2) << 12) | ((data[o + 1] >> 2) << 6) | (data[o + 2] >> 2);
    if (!has[key]) {
      rgbToOklab((data[o] & 0xfc) | 2, (data[o + 1] & 0xfc) | 2, (data[o + 2] & 0xfc) | 2, tmp, 0);
      cache[key * 3] = tmp[0]; cache[key * 3 + 1] = tmp[1]; cache[key * 3 + 2] = tmp[2];
      has[key] = 1;
    }
    return key * 3;
  };
  // 1. 全体の L の分布（255 段）
  const needL = !!(protect.outline || protect.shadow || protect.highlight);
  const hist = new Float64Array(256);
  const lq = protect.highlight ? new Uint8Array(n) : null;
  let opaque = 0, lsum = 0;
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    if (data[o + 3] < 128) continue;
    opaque++;
    const q = Math.max(0, Math.min(255, Math.round(cache[lab(o)] * 255)));
    hist[q]++; lsum += q;
    if (lq) lq[p] = q;
  }
  if (opaque === 0) return [];
  const pct = (f: number) => {
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= f * opaque) return i / 255; }
    return 1;
  };
  const pOutline = needL ? pct(T.outlineDarkPercentile) : 0;
  const pShadow = needL ? pct(T.shadowPercentile) : 0;

  // ハイライト: 周り（半径 = 長辺の 2%）の平均より L が 0.15 以上明るい
  let mean: Uint8Array | null = null;
  if (lq) {
    const fill = Math.round(lsum / opaque);
    for (let p = 0; p < n; p++) if (data[p * 4 + 3] < 128) lq[p] = fill;
    const r = Math.max(2, Math.round(T.highlightRadius * Math.max(w, h)));
    const hz = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      let sum = 0, cnt = 0;
      const row = y * w;
      for (let x = 0; x < Math.min(w, r + 1); x++) { sum += lq[row + x]; cnt++; }
      for (let x = 0; x < w; x++) {
        hz[row + x] = Math.round(sum / cnt);
        const add = x + r + 1, sub = x - r;
        if (add < w) { sum += lq[row + add]; cnt++; }
        if (sub >= 0) { sum -= lq[row + sub]; cnt--; }
      }
    }
    mean = new Uint8Array(n);
    const col = new Int32Array(w);
    let cnt = 0;
    for (let y = 0; y < Math.min(h, r + 1); y++) { for (let x = 0; x < w; x++) col[x] += hz[y * w + x]; cnt++; }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) mean[y * w + x] = Math.round(col[x] / cnt);
      const add = y + r + 1, sub = y - r;
      if (add < h) { for (let x = 0; x < w; x++) col[x] += hz[add * w + x]; cnt++; }
      if (sub >= 0) { for (let x = 0; x < w; x++) col[x] -= hz[sub * w + x]; cnt--; }
    }
  }

  // 2. 画素ごとの種類（ビット: 1 輪郭 / 2 肌 / 4 影 / 8 ハイライト）
  const bits = new Uint8Array(n);
  const counts = [0, 0, 0, 0];
  const [h0, h1] = T.skinHue, [c0, c1] = T.skinChroma, [l0, l1] = T.skinLight;
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    if (data[o + 3] < 128) continue;
    const cl = cls[p];
    if (cl !== FLAT && cl !== RIDGE) continue;
    const j = lab(o);
    const L = cache[j];
    let b = 0;
    if (protect.outline && cl === RIDGE && L <= pOutline + 1e-6) b |= 1;
    if (cl === FLAT) {
      if (protect.skin && L >= l0 && L <= l1) {
        const a = cache[j + 1], bb = cache[j + 2];
        const ch = Math.hypot(a, bb);
        if (ch >= c0 && ch <= c1) {
          let hue = (Math.atan2(bb, a) * 180) / Math.PI;
          if (hue < 0) hue += 360;
          if (hue >= h0 && hue <= h1) b |= 2;
        }
      }
      if (protect.shadow && L <= pShadow + 1e-6) b |= 4;
    }
    // 小さな明るい点は細線の芯（RIDGE）に分類されることが多いので、平らな画素と芯の両方を見る
    if (protect.highlight && mean && L >= T.highlightLight && lq![p] - mean[p] >= T.highlightLift * 255) b |= 8;
    if (b) { bits[p] = b; for (let t = 0; t < 4; t++) if (b & (1 << t)) counts[t]++; }
  }

  // 3. 種類ごとに画素を（多ければ間引いて）集めて学習
  const learn = (bit: number, m: number): number[][] => {
    const total = counts[Math.log2(bit)];
    if (total === 0 || m <= 0) return [];
    const stride = Math.max(1, Math.ceil(total / T.sampleCap));
    const pts = new Float32Array(Math.min(total, T.sampleCap + 1) * 3);
    let c = 0, seen = 0;
    for (let p = 0; p < n; p++) {
      if (!(bits[p] & bit)) continue;
      if (seen++ % stride) continue;
      const j = lab(p * 4);
      pts[c * 3] = cache[j]; pts[c * 3 + 1] = cache[j + 1]; pts[c * 3 + 2] = cache[j + 2];
      c++;
    }
    return smallKmeans(pts, c, m);
  };
  const budget = K - Math.max(1, Math.floor(K / 4));
  const plan: { bit: number; m: number }[] = [];
  if (protect.outline && counts[0] > 0) plan.push({ bit: 1, m: 1 });
  if (protect.skin && counts[1] >= T.skinMinShare * opaque && counts[1] > 0) plan.push({ bit: 2, m: 2 });
  if (protect.highlight && counts[3] >= T.highlightMinPixels) plan.push({ bit: 8, m: 1 });
  if (protect.shadow && counts[2] > 0) plan.push({ bit: 4, m: Math.max(2, Math.round(K / 8)) });
  const slots: number[][] = [];
  const dd = T.mergeDist * T.mergeDist;
  for (const { bit, m } of plan) {
    for (const c0 of learn(bit, m)) {
      // 4 つ目 = 1 なら、枠は k-means で動いてよい（影は、全体のなかで暗い色を分け合うので固定しない）
      const c = [c0[0], c0[1], c0[2], bit === 4 ? 1 : 0];
      if (slots.length >= budget) break;
      // 近すぎる枠は 1 つにまとめる
      const near = slots.findIndex((s) => (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2 < dd);
      if (near >= 0) { const s = slots[near]; for (let a = 0; a < 3; a++) s[a] = (s[a] + c[a]) / 2; continue; }
      slots.push(c);
    }
  }
  return slots;
}

/**
 * なだらかに変わる面の画素（平らな画素のうち、片側 8 画素先まで同じ向きに色が変わり続けるもの）。
 * 学習の重みを 3 倍にするために使う。
 */
export function gradientMask(data: Uint8ClampedArray, w: number, h: number, st: number, cls: Uint8Array): Uint8Array {
  const out = new Uint8Array(w * h);
  const R = 8 * st;
  const minStep = 3, minSpan = 10;
  const test = (o: number, oa: number, ob: number): boolean => {
    // 3 チャンネルのうち一番変わるものについて、前→中→後が同じ向きで変わり続ける
    let best = 0, ok = false;
    for (let c = 0; c < 3; c++) {
      const d1 = data[ob + c] - data[o + c], d2 = data[o + c] - data[oa + c];
      const span = d1 + d2;
      if (Math.abs(span) > best && d1 * d2 > 0 && Math.abs(d1) >= minStep && Math.abs(d2) >= minStep) { best = Math.abs(span); ok = best >= minSpan; }
    }
    return ok;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (cls[p] !== FLAT) continue;
      const o = p * 4;
      if (x - R >= 0 && x + R < w && test(o, (p - R) * 4, (p + R) * 4)) { out[p] = 1; continue; }
      if (y - R >= 0 && y + R < h && test(o, (p - R * w) * 4, (p + R * w) * 4)) out[p] = 1;
    }
  }
  return out;
}
