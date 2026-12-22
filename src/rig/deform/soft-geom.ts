// 揺れ物（髪・服・耳・しっぽ）の鎖の形: 根もとから先への道のりを絵から求め、節に分ける。契約は docs/assetmaker/p11-contract.md §4。
//   path  … 細い物（しっぽ・耳）。不透明な所の中をたどった道のり。巻いたしっぽでも根もと → 先の順になる
//   plane … 広い物（髪・スカート・マント）。1 つの向き（たいてい下）への距離 + 横に並べた列
import { smooth01 } from './bend.ts';
import type { BendJoint, BendWeights } from './bend.ts';
import type { Attachment, Vec2 } from '../types.ts';

export interface SoftGeomOptions {
  /** 節の数と列の数。 */
  joints: number; columns: number;
  /** 根もとで動かない長さの割合。 */
  pin: number;
  rho: number;
  /** 細い物か（道のりでたどる）。 */
  path: boolean;
  /** 向きの目安（plane。null = 絵の重心の方）。 */
  dir: Vec2 | null;
}
export interface SoftGeom {
  n: number; cols: number;
  joints: BendJoint[];
  /** 列ごとの、節と先端の基準の位置（(n + 1) 点 × 列）。 */
  nodes: Vec2[][];
  /** 1 節の長さ（道のり）と、最初の節の道のり。 */
  seg: number; s0: number;
  length: number;
  field(x: number, y: number): number;
  column(x: number, y: number): number;
}

const GRID = 144;
const BEND_SPAN = 1.7;

interface Mask { d: number; w: number; h: number; x: number; y: number; on: Uint8Array; count: number }
function maskOf(a: Attachment): Mask {
  const { width, height, data } = a.image;
  const d = Math.max(1, Math.max(width, height) / GRID);
  const w = Math.max(1, Math.ceil(width / d)); const h = Math.max(1, Math.ceil(height / d));
  const on = new Uint8Array(w * h);
  let count = 0;
  for (let y = 0; y < height; y++) {
    const r = Math.min(h - 1, Math.floor(y / d)) * w;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 48) continue;
      const k = r + Math.min(w - 1, Math.floor(x / d));
      if (!on[k]) { on[k] = 1; count++; }
    }
  }
  return { d, w, h, x: a.x, y: a.y, on, count };
}

/** 根もとからの道のり（升の単位でなく画素）。たどれない所は NaN。 */
function geodesic(m: Mask, root: Vec2): Float32Array {
  const { w, h, on, d } = m;
  const dist = new Float64Array(w * h).fill(Infinity); // Float32 だと丸めで同じ点を何度も入れ直し、終わらなくなる
  const px = (k: number): number => m.x + ((k % w) + 0.5) * d;
  const py = (k: number): number => m.y + (Math.floor(k / w) + 0.5) * d;
  let best = Infinity;
  for (let k = 0; k < on.length; k++) if (on[k]) best = Math.min(best, Math.hypot(px(k) - root.x, py(k) - root.y));
  // 二分ヒープ
  const heap: number[] = []; const key: number[] = [];
  const push = (k: number, v: number): void => {
    let i = heap.length; heap.push(k); key.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (key[p] <= v) break; heap[i] = heap[p]; key[i] = key[p]; i = p; }
    heap[i] = k; key[i] = v;
  };
  const pop = (): [number, number] => {
    const k = heap[0]; const v = key[0];
    const lk = heap.pop()!; const lv = key.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && key[c + 1] < key[c]) c++;
        if (key[c] >= lv) break;
        heap[i] = heap[c]; key[i] = key[c]; i = c;
      }
      heap[i] = lk; key[i] = lv;
    }
    return [k, v];
  };
  for (let k = 0; k < on.length; k++) if (on[k]) {
    const r = Math.hypot(px(k) - root.x, py(k) - root.y);
    if (r <= best + 1.5 * d) { dist[k] = r - best; push(k, dist[k]); }
  }
  const N: readonly (readonly [number, number, number])[] = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
    [2, 1, Math.sqrt(5)], [2, -1, Math.sqrt(5)], [-2, 1, Math.sqrt(5)], [-2, -1, Math.sqrt(5)], [1, 2, Math.sqrt(5)], [1, -2, Math.sqrt(5)], [-1, 2, Math.sqrt(5)], [-1, -2, Math.sqrt(5)],
  ];
  while (heap.length) {
    const [k, v] = pop();
    if (v > dist[k]) continue;
    const x = k % w; const y = (k - x) / w;
    for (const [ddx, ddy, l] of N) {
      const nx = x + ddx; const ny = y + ddy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (!on[q]) continue;
      if (l > 2 && !(on[y * w + nx] || on[ny * w + x])) continue; // 桂馬の動きは、間が空いていれば通さない
      const nv = v + l * d;
      if (nv < dist[q] - 1e-6) { dist[q] = nv; push(q, nv); }
    }
  }
  const out = Float32Array.from(dist);
  for (let k = 0; k < out.length; k++) if (!Number.isFinite(out[k])) out[k] = NaN;
  return out;
}

/** 印のある所だけでならす（升の 8 近傍の平均を times 回）。 */
function blur(m: Mask, f: Float32Array, times: number): Float32Array {
  let cur = f;
  for (let t = 0; t < times; t++) {
    const nx = new Float32Array(cur.length).fill(NaN);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      const k = y * m.w + x;
      if (Number.isNaN(cur[k])) continue;
      let s = 0; let c = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(m.h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(m.w - 1, x + 1); i++) {
        const v = cur[j * m.w + i];
        if (!Number.isNaN(v)) { s += v; c++; }
      }
      nx[k] = s / c;
    }
    cur = nx;
  }
  return cur;
}

/** 印の外へ、近い所の値を広げる。 */
function extend(m: Mask, f: Float32Array): Float32Array {
  const out = f.slice();
  let front: number[] = [];
  for (let k = 0; k < out.length; k++) if (!Number.isNaN(out[k])) front.push(k);
  while (front.length) {
    const sum = new Map<number, [number, number]>();
    for (const k of front) {
      const x = k % m.w; const y = (k - x) / m.w;
      for (let j = Math.max(0, y - 1); j <= Math.min(m.h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(m.w - 1, x + 1); i++) {
        const q = j * m.w + i;
        if (!Number.isNaN(out[q])) continue;
        const e = sum.get(q);
        if (e) { e[0] += out[k]; e[1]++; } else sum.set(q, [out[k], 1]);
      }
    }
    front = [];
    for (const [q, [s, c]] of sum) { out[q] = s / c; front.push(q); }
  }
  return out;
}

const norm = (x: number, y: number): Vec2 => { const l = Math.hypot(x, y); return l > 1e-6 ? { x: x / l, y: y / l } : { x: 0, y: 1 }; };

/** 鎖の形。揺らせる長さが無ければ（絵が小さすぎる・空）null。 */
export function softGeom(a: Attachment, root: Vec2, o: SoftGeomOptions): SoftGeom | null {
  const m = maskOf(a);
  if (m.count < 6) return null;
  const pts: { x: number; y: number; k: number }[] = [];
  let gx = 0; let gy = 0;
  for (let k = 0; k < m.on.length; k++) if (m.on[k]) {
    const x = m.x + ((k % m.w) + 0.5) * m.d; const y = m.y + (Math.floor(k / m.w) + 0.5) * m.d;
    pts.push({ x, y, k }); gx += x; gy += y;
  }
  gx /= pts.length; gy /= pts.length;
  const n = Math.max(1, Math.round(o.joints));
  const pin = Math.min(0.9, Math.max(0, o.pin));

  if (o.path) {
    const raw = geodesic(m, root);
    let reached = 0;
    for (const p of pts) if (!Number.isNaN(raw[p.k])) reached++;
    // 絵が離れた物に分かれているときは、道のりでは測れない → plane へ
    if (reached >= pts.length * 0.9) {
      const f = extend(m, blur(m, raw, 2));
      const sorted = pts.map((p) => f[p.k]).sort((p, q) => p - q);
      const length = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
      if (!(length > 4)) return null;
      const s0 = pin * length;
      const seg = (length - s0) / n;
      const centre = (s: number, r: number): Vec2 | null => {
        let x = 0; let y = 0; let c = 0;
        for (const p of pts) if (Math.abs(f[p.k] - s) <= r) { x += p.x; y += p.y; c++; }
        return c ? { x: x / c, y: y / c } : null;
      };
      const node: Vec2[] = [];
      for (let i = 0; i <= n; i++) {
        const s = s0 + seg * i;
        const r = Math.max(m.d * 1.2, seg * 0.2);
        const q = i === 0 && s0 < m.d ? { x: root.x, y: root.y } : centre(i === n ? length - r : s, r) ?? centre(s, seg * 0.5);
        node.push(q ?? node[i - 1] ?? { x: root.x, y: root.y });
      }
      const joints: BendJoint[] = [];
      for (let i = 0; i < n; i++) {
        const p = node[Math.max(0, i - 1)]; const q = node[i + 1];
        const e = norm(q.x - p.x, q.y - p.y);
        joints.push({ x: node[i].x, y: node[i].y, ex: e.x, ey: e.y, round: 0, rho: 1 });
      }
      const field = (x: number, y: number): number => {
        const u = Math.min(m.w - 1.001, Math.max(0, (x - m.x) / m.d - 0.5)); const v = Math.min(m.h - 1.001, Math.max(0, (y - m.y) / m.d - 0.5));
        const i = Math.max(0, Math.floor(u)); const j = Math.max(0, Math.floor(v));
        const i1 = Math.min(m.w - 1, i + 1); const j1 = Math.min(m.h - 1, j + 1);
        const fu = u - i; const fv = v - j;
        return (f[j * m.w + i] * (1 - fu) + f[j * m.w + i1] * fu) * (1 - fv) + (f[j1 * m.w + i] * (1 - fu) + f[j1 * m.w + i1] * fu) * fv;
      };
      return { n, cols: 1, joints, nodes: [node], seg, s0, length, field, column: () => 0 };
    }
  }

  // plane
  let e = o.dir ? norm(o.dir.x, o.dir.y) : norm(gx - root.x, gy - root.y);
  if (!o.dir && Math.hypot(gx - root.x, gy - root.y) < 2) e = { x: 0, y: 1 };
  const lat = { x: -e.y, y: e.x };
  const S = (x: number, y: number): number => (x - root.x) * e.x + (y - root.y) * e.y;
  const N = (x: number, y: number): number => (x - root.x) * lat.x + (y - root.y) * lat.y;
  let length = -Infinity;
  for (const p of pts) length = Math.max(length, S(p.x, p.y) + m.d / 2);
  if (!(length > 4)) return null;
  const s0 = pin * length;
  let n0 = Infinity; let n1 = -Infinity;
  for (const p of pts) if (S(p.x, p.y) >= s0) { const v = N(p.x, p.y); n0 = Math.min(n0, v); n1 = Math.max(n1, v); }
  if (!(n1 > n0)) { n0 = -1; n1 = 1; }
  const width = n1 - n0;
  const cols = Math.max(1, Math.min(Math.round(o.columns), Math.max(1, Math.round(width / Math.max(6, length * 0.12)))));
  const seg = (length - s0) / n;
  const mid = cols === 1 ? (n0 + n1) / 2 : 0;
  const joints: BendJoint[] = [];
  for (let i = 0; i < n; i++) {
    const s = s0 + seg * i;
    joints.push({ x: root.x + e.x * s + lat.x * mid, y: root.y + e.y * s + lat.y * mid, ex: e.x, ey: e.y, round: 0, rho: Math.min(1, o.rho) });
  }
  const nodes: Vec2[][] = [];
  for (let k = 0; k < cols; k++) {
    const v = cols === 1 ? mid : n0 + (width * (k + 0.5)) / cols;
    nodes.push(Array.from({ length: n + 1 }, (_, i) => ({ x: root.x + e.x * (s0 + seg * i) + lat.x * v, y: root.y + e.y * (s0 + seg * i) + lat.y * v })));
  }
  return {
    n, cols, joints, nodes, seg, s0, length,
    field: S,
    column: (x, y) => (cols === 1 ? 0 : Math.min(cols - 1, Math.max(0, ((N(x, y) - n0) / width) * cols - 0.5))),
  };
}

export function softWeights(g: SoftGeom, rest: Float32Array): { weights: BendWeights; col: Float32Array } {
  const n = rest.length / 2;
  const w = Array.from({ length: g.n }, () => new Float32Array(n));
  const col = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = g.field(rest[i * 2], rest[i * 2 + 1]);
    // 1 節の 1.7 倍の幅でなめらかに曲げる（せまいと、太いしっぽが節ごとに折れて見える）
    for (let j = 0; j < g.n; j++) w[j][i] = smooth01((s - g.s0 - g.seg * j) / (g.seg * BEND_SPAN) + 0.5);
    col[i] = g.column(rest[i * 2], rest[i * 2 + 1]);
  }
  return { weights: { joints: g.joints, w, wa: w, bump: w }, col };
}
