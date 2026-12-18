import { CMD_C, CMD_L, CMD_M, type VectorImage, type VectorShape } from './types.ts';
import type { OptimizeOptions, OptimizeReport } from '../vecopt/types.ts';

/**
 * Phase 4: ベクターの最適化（DOM に依存しない）。正本は docs/assetmaker/p345-contract.md の §4。
 * 入力は書き換えない。処理の順: repair → dedupe → minArea → straighten/simplify → mergeSameColor。
 *
 * 重ね方が切り抜き（隣り合う図形が境界を共有する）のときも隙間や重なりを作らないよう、
 * 「別の図形と共有している境界」は、どちらの側から見ても同じ結果になるように単純化する
 * （接合点は動かさない・向きを正規化・許す誤差を共有する側の最小に揃える）。
 */

type Removed = OptimizeReport['removed'];

/** 閉じた 1 つの輪（部分 path）。区間 k は節点 k → 節点 (k+1) % n。 */
interface Loop {
  n: number;
  ax: number[];
  ay: number[];
  /** 0 = L, 1 = C */
  kind: number[];
  /** C のときの制御点 c1x c1y c2x c2y（区間ごとに 4 つ。L では未使用） */
  c: number[];
  /** 符号つき面積（画素²） */
  area: number;
  /** 触らずそのまま書き出す部分 path（repair が無効で、閉じていない・NaN を含む物） */
  raw?: Float32Array;
}

interface PShape {
  r: number;
  g: number;
  b: number;
  role?: 'line';
  loops: Loop[];
}

const emptyRemoved = (): Removed => ({ anchors: 0, duplicates: 0, tiny: 0, merged: 0, repaired: 0, straightened: 0 });

export function countNodes(v: VectorImage): number {
  let n = 0;
  for (const s of v.shapes) {
    const p = s.path;
    for (let i = 0; i < p.length; ) {
      const c = p[i];
      if (c === CMD_C) { n++; i += 7; }
      else if (c === CMD_M || c === CMD_L) { n++; i += 3; }
      else i += 1;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// 読み込み（repair を含む）

function flattenArea(L: Loop): number {
  let a = 0;
  const n = L.n;
  for (let k = 0; k < n; k++) {
    const x0 = L.ax[k], y0 = L.ay[k];
    const k1 = k + 1 === n ? 0 : k + 1;
    const x3 = L.ax[k1], y3 = L.ay[k1];
    if (L.kind[k] === 0) { a += x0 * y3 - x3 * y0; continue; }
    const x1 = L.c[k * 4], y1 = L.c[k * 4 + 1], x2 = L.c[k * 4 + 2], y2 = L.c[k * 4 + 3];
    let px = x0, py = y0;
    for (let s = 1; s <= 8; s++) {
      const t = s / 8, m = 1 - t;
      const w0 = m * m * m, w1 = 3 * m * m * t, w2 = 3 * m * t * t, w3 = t * t * t;
      const qx = w0 * x0 + w1 * x1 + w2 * x2 + w3 * x3, qy = w0 * y0 + w1 * y1 + w2 * y2 + w3 * y3;
      a += px * qy - qx * py;
      px = qx; py = qy;
    }
  }
  return a / 2;
}

function parseShape(sh: VectorShape, repair: boolean, rem: Removed): PShape {
  const p = sh.path;
  const loops: Loop[] = [];
  let active = false;
  let startIdx = 0;
  let sx = 0, sy = 0;
  let segs: number[] = []; // kind, c1x, c1y, c2x, c2y, x, y
  let bad = false;

  const finish = (closed: boolean, endIdx: number) => {
    if (!active) return;
    active = false;
    const nseg = segs.length / 7;
    const raw = () => { loops.push({ n: 0, ax: [], ay: [], kind: [], c: [], area: 0, raw: p.slice(startIdx, endIdx) }); };
    if (bad) {
      if (repair) rem.repaired++; else raw();
      return;
    }
    if (nseg === 0) { if (repair) rem.repaired++; else raw(); return; }
    if (!closed && !repair) { raw(); return; }
    if (!closed) rem.repaired++;
    const ex = segs[(nseg - 1) * 7 + 5], ey = segs[(nseg - 1) * 7 + 6];
    const sameEnd = Math.abs(ex - sx) < 1e-6 && Math.abs(ey - sy) < 1e-6;
    const n = sameEnd ? nseg : nseg + 1;
    const L: Loop = { n, ax: new Array(n), ay: new Array(n), kind: new Array(n), c: new Array(n * 4).fill(0), area: 0 };
    L.ax[0] = sx; L.ay[0] = sy;
    for (let k = 0; k < nseg; k++) {
      L.kind[k] = segs[k * 7];
      L.c[k * 4] = segs[k * 7 + 1]; L.c[k * 4 + 1] = segs[k * 7 + 2];
      L.c[k * 4 + 2] = segs[k * 7 + 3]; L.c[k * 4 + 3] = segs[k * 7 + 4];
      if (k + 1 < n) { L.ax[k + 1] = segs[k * 7 + 5]; L.ay[k + 1] = segs[k * 7 + 6]; }
    }
    if (!sameEnd) { L.kind[nseg] = 0; }
    L.area = flattenArea(L);
    if (repair && !(Math.abs(L.area) >= 0.01)) { rem.repaired++; return; }
    loops.push(L);
  };

  for (let i = 0; i < p.length; ) {
    const c = p[i];
    if (c === CMD_M) {
      finish(false, i);
      active = true; startIdx = i; sx = p[i + 1]; sy = p[i + 2]; segs = []; bad = !(Number.isFinite(sx) && Number.isFinite(sy));
      i += 3;
    } else if (c === CMD_L) {
      if (active) {
        const x = p[i + 1], y = p[i + 2];
        if (!(Number.isFinite(x) && Number.isFinite(y))) bad = true;
        segs.push(0, 0, 0, 0, 0, x, y);
      }
      i += 3;
    } else if (c === CMD_C) {
      if (active) {
        for (let k = 1; k <= 6; k++) if (!Number.isFinite(p[i + k])) bad = true;
        segs.push(1, p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5], p[i + 6]);
      }
      i += 7;
    } else {
      finish(true, i + 1);
      i += 1;
    }
  }
  finish(false, p.length);
  return { r: sh.r, g: sh.g, b: sh.b, ...(sh.role ? { role: sh.role } : {}), loops };
}

// ---------------------------------------------------------------------------------------------
// 書き出し

function serialize(s: PShape): Float32Array {
  let len = 0;
  for (const L of s.loops) {
    if (L.raw) { len += L.raw.length; continue; }
    len += 3 + 1;
    for (let k = 0; k < L.n; k++) len += L.kind[k] ? 7 : 3;
  }
  const out = new Float32Array(len);
  let o = 0;
  for (const L of s.loops) {
    if (L.raw) { out.set(L.raw, o); o += L.raw.length; continue; }
    out[o++] = CMD_M; out[o++] = L.ax[0]; out[o++] = L.ay[0];
    for (let k = 0; k < L.n; k++) {
      const k1 = k + 1 === L.n ? 0 : k + 1;
      if (L.kind[k]) {
        out[o++] = CMD_C;
        out[o++] = L.c[k * 4]; out[o++] = L.c[k * 4 + 1]; out[o++] = L.c[k * 4 + 2]; out[o++] = L.c[k * 4 + 3];
      } else out[o++] = CMD_L;
      out[o++] = L.ax[k1]; out[o++] = L.ay[k1];
    }
    out[o++] = 3;
  }
  return out;
}

function isFiniteLoop(L: Loop): boolean {
  for (let k = 0; k < L.n; k++) {
    if (!Number.isFinite(L.ax[k]) || !Number.isFinite(L.ay[k])) return false;
    if (L.kind[k]) for (let j = 0; j < 4; j++) if (!Number.isFinite(L.c[k * 4 + j])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// 幾何の補助

interface BBox { x0: number; y0: number; x1: number; y1: number }

function loopBBox(L: Loop): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < L.n; k++) {
    const xs = [L.ax[k]], ys = [L.ay[k]];
    if (L.kind[k]) { xs.push(L.c[k * 4], L.c[k * 4 + 2]); ys.push(L.c[k * 4 + 1], L.c[k * 4 + 3]); }
    for (const x of xs) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
    for (const y of ys) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return { x0, y0, x1, y1 };
}

function shapeBBox(s: PShape): BBox | null {
  let b: BBox | null = null;
  for (const L of s.loops) {
    if (L.raw) return null;
    const lb = loopBBox(L);
    if (!b) b = lb;
    else { b.x0 = Math.min(b.x0, lb.x0); b.y0 = Math.min(b.y0, lb.y0); b.x1 = Math.max(b.x1, lb.x1); b.y1 = Math.max(b.y1, lb.y1); }
  }
  return b;
}

const sameColor = (a: PShape, b: PShape) => a.r === b.r && a.g === b.g && a.b === b.b && a.role === b.role;

// ---------------------------------------------------------------------------------------------
// dedupe: 同じ色で節点の列が同じ（誤差 0.05 画素以内）図形は、後ろの 1 つだけを残す

function loopsEqual(a: Loop, b: Loop, tol: number): boolean {
  if (a.n !== b.n) return false;
  for (let k = 0; k < a.n; k++) {
    if (a.kind[k] !== b.kind[k]) return false;
    if (Math.abs(a.ax[k] - b.ax[k]) > tol || Math.abs(a.ay[k] - b.ay[k]) > tol) return false;
    if (a.kind[k]) for (let j = 0; j < 4; j++) if (Math.abs(a.c[k * 4 + j] - b.c[k * 4 + j]) > tol) return false;
  }
  return true;
}

function dedupe(shapes: PShape[], rem: Removed): PShape[] {
  const groups = new Map<string, number[]>();
  shapes.forEach((s, i) => {
    if (s.loops.length === 0 || s.loops.some((L) => L.raw)) return;
    let nodes = 0;
    for (const L of s.loops) nodes += L.n;
    const key = `${s.r},${s.g},${s.b},${s.role ?? ''},${s.loops.length},${nodes}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(i);
  });
  const dead = new Uint8Array(shapes.length);
  let removed = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const mx = (i: number) => shapes[i].loops[0].ax[0];
    const order = g.slice().sort((a, b) => mx(a) - mx(b) || a - b);
    for (let p = 0; p < order.length; p++) {
      const i = order[p];
      if (dead[i]) continue;
      for (let q = p + 1; q < order.length && mx(order[q]) - mx(i) <= 0.06; q++) {
        const j = order[q];
        if (dead[j]) continue;
        const A = shapes[i], B = shapes[j];
        let eq = true;
        for (let l = 0; l < A.loops.length && eq; l++) eq = loopsEqual(A.loops[l], B.loops[l], 0.05);
        if (!eq) continue;
        // 同じ形が 2 つあるとき、見えるのは後ろ（上）の方。前の方を除く。
        const loser = Math.min(i, j);
        dead[loser] = 1;
        removed++;
        if (loser === i) break;
      }
    }
  }
  if (!removed) return shapes;
  const out = shapes.filter((_, i) => !dead[i]);
  if (!out.length) return shapes;
  rem.duplicates += removed;
  return out;
}

// ---------------------------------------------------------------------------------------------
// 重なり順の索引（minArea の確認と、接合点の固定の判定に使う）

const TINY_COLOR_LIMIT = 24;

interface Flat { pts: Float64Array; starts: number[] }

function flattenShape(s: PShape): Flat {
  const out: number[] = [];
  const starts: number[] = [];
  for (const L of s.loops) {
    starts.push(out.length / 2);
    for (let k = 0; k < L.n; k++) {
      const x0 = L.ax[k], y0 = L.ay[k];
      out.push(x0, y0);
      if (L.kind[k]) {
        const k1 = k + 1 === L.n ? 0 : k + 1;
        const x1 = L.c[k * 4], y1 = L.c[k * 4 + 1], x2 = L.c[k * 4 + 2], y2 = L.c[k * 4 + 3], x3 = L.ax[k1], y3 = L.ay[k1];
        for (let t = 1; t < 8; t++) {
          const u = t / 8, m = 1 - u;
          out.push(m * m * m * x0 + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u * u * u * x3, m * m * m * y0 + 3 * m * m * u * y1 + 3 * m * u * u * y2 + u * u * u * y3);
        }
      }
    }
  }
  starts.push(out.length / 2);
  return { pts: Float64Array.from(out), starts };
}

/** 巻き数（nonzero 塗り用）。skip の輪は数えない。 */
function winding(f: Flat, x: number, y: number, skip?: (l: number) => boolean): number {
  let wn = 0;
  const P = f.pts;
  for (let l = 0; l + 1 < f.starts.length; l++) {
    if (skip && skip(l)) continue;
    const a = f.starts[l], b = f.starts[l + 1];
    if (b - a < 2) continue;
    let px = P[(b - 1) * 2], py = P[(b - 1) * 2 + 1];
    for (let i = a; i < b; i++) {
      const qx = P[i * 2], qy = P[i * 2 + 1];
      if (py <= y) {
        if (qy > y && (qx - px) * (y - py) - (x - px) * (qy - py) > 0) wn++;
      } else if (qy <= y && (qx - px) * (y - py) - (x - px) * (qy - py) < 0) wn--;
      px = qx; py = qy;
    }
  }
  return wn;
}

/** 図形の外接矩形の格子。点を覆いうる図形を、重なり順（後ろほど上）の降順で返す。 */
class CoverIndex {
  boxes: (BBox | null)[];
  private cell: number;
  private cols: number;
  private rows: number;
  private grid: number[][];
  private big: number[] = [];
  private flats = new Map<number, Flat>();
  /** 調べた辺の数の残り。尽きたら呼び出し側は「確かめられない」として扱う。 */
  budget = 40_000_000;

  private shapes: PShape[];

  constructor(shapes: PShape[]) {
    this.shapes = shapes;
    let maxX = 0, maxY = 0;
    this.boxes = shapes.map((s) => shapeBBox(s));
    for (const b of this.boxes) if (b) { maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1); }
    this.cell = Math.max(8, Math.ceil(Math.max(maxX, maxY, 1) / 64));
    this.cols = Math.ceil((maxX + 1) / this.cell) + 1;
    this.rows = Math.ceil((maxY + 1) / this.cell) + 1;
    this.grid = new Array(this.cols * this.rows);
    this.boxes.forEach((b, i) => {
      if (!b) { this.big.push(i); return; }
      const c0 = Math.max(0, Math.floor(b.x0 / this.cell)), c1 = Math.min(this.cols - 1, Math.floor(b.x1 / this.cell));
      const r0 = Math.max(0, Math.floor(b.y0 / this.cell)), r1 = Math.min(this.rows - 1, Math.floor(b.y1 / this.cell));
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > 256) { this.big.push(i); return; }
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) (this.grid[r * this.cols + c] ??= []).push(i);
    });
  }

  flat(i: number): Flat {
    let f = this.flats.get(i);
    if (!f) this.flats.set(i, (f = flattenShape(this.shapes[i])));
    return f;
  }

  invalidate(i: number) { this.flats.delete(i); }

  /** 点 (x,y) を覆いうる図形（外接矩形が点を含む物）。降順。 */
  at(x: number, y: number): number[] {
    const cx = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cell))), cy = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cell)));
    const a = this.grid[cy * this.cols + cx] ?? [];
    const list = (this.big.length ? a.concat(this.big) : a.slice()).filter((i) => {
      const b = this.boxes[i];
      return !b || (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1);
    });
    return list.sort((p, q) => q - p);
  }

  covers(i: number, x: number, y: number, skip?: (l: number) => boolean): boolean {
    const f = this.flat(i);
    this.budget -= f.pts.length / 2;
    return winding(f, x, y, skip) !== 0;
  }
}

// ---------------------------------------------------------------------------------------------
// minArea: 小さな図形（輪）を除く。除いても見た目が変わらないと確かめられた物だけ。
//
// 確かめ方: 輪の内側の標本点ごとに、除く前後で見える色（その点を覆う一番上の図形の色）を比べる。
//   ・前後で同じ図形が見える → 変わらない
//   ・変わるなら、前後とも別の図形の色が見えていて、色の差 × min(1, 輪の面積) が 24 以下のときだけ許す
//     （1 画素の中でこの輪が占められる割合は min(1, 面積) が上限なので、画素の差が diff のしきい値 24 を超えない）。
//   ・前後のどちらかで何も見えない（切り抜きで下の図形が無い・背景が透明）なら除かない。

function removeTiny(shapes: PShape[], minArea: number, rem: Removed): PShape[] {
  const cand: [number, number][] = [];
  shapes.forEach((s, i) => {
    if (s.loops.some((L) => L.raw)) return;
    // 穴（負の輪）は除かない: 中身が後ろに描かれていても、切り抜きの形（重ならない）を崩すため
    s.loops.forEach((L, l) => { if (L.area > 0 && L.area < minArea) cand.push([i, l]); });
  });
  if (!cand.length) return shapes;
  const idx = new CoverIndex(shapes);
  const gone: Uint8Array[] = shapes.map((s) => new Uint8Array(s.loops.length));
  const dead = new Uint8Array(shapes.length);
  let removed = 0;

  for (const [si, li] of cand) {
    if (idx.budget <= 0) break;
    const S = shapes[si];
    const L = S.loops[li];
    const a = L.area;
    const fl = idx.flat(si);
    const s0 = fl.starts[li], s1 = fl.starts[li + 1];
    if (s1 - s0 < 1) continue;
    // 標本点: 輪の重心と、節点を重心に寄せた点
    let gx = 0, gy = 0;
    for (let i = s0; i < s1; i++) { gx += fl.pts[i * 2]; gy += fl.pts[i * 2 + 1]; }
    gx /= s1 - s0; gy /= s1 - s0;
    const pts: [number, number][] = [[gx, gy]];
    const step = Math.max(1, Math.floor((s1 - s0) / 6));
    for (let i = s0; i < s1; i += step) pts.push([fl.pts[i * 2] + (gx - fl.pts[i * 2]) * 0.35, fl.pts[i * 2 + 1] + (gy - fl.pts[i * 2 + 1]) * 0.35]);
    const skipGone = (l: number) => gone[si][l] === 1;
    const skipThis = (l: number) => gone[si][l] === 1 || l === li;
    let ok = true;
    for (const [x, y] of pts) {
      const before = idx.covers(si, x, y, skipGone), after = idx.covers(si, x, y, skipThis);
      if (before === after) continue; // この輪を除いても、この図形が塗る・塗らないは変わらない
      // 前後で見える図形
      let vb = -1, va = -1;
      for (const i of idx.at(x, y)) {
        if (dead[i]) continue;
        if (vb < 0 && (i === si ? before : idx.covers(i, x, y, (l) => gone[i][l] === 1))) vb = i;
        if (va < 0 && (i === si ? after : idx.covers(i, x, y, (l) => gone[i][l] === 1))) va = i;
        if (vb >= 0 && va >= 0) break;
      }
      if (vb === va) continue;
      if (vb < 0 || va < 0) { ok = false; break; }
      const p = shapes[vb], q = shapes[va];
      const d = Math.max(Math.abs(p.r - q.r), Math.abs(p.g - q.g), Math.abs(p.b - q.b));
      if (d * Math.min(1, a) > TINY_COLOR_LIMIT) { ok = false; break; }
    }
    if (!ok) continue;
    gone[si][li] = 1;
    removed++;
    if (gone[si].every((g) => g === 1)) dead[si] = 1;
  }
  if (!removed) return shapes;
  const out: PShape[] = [];
  shapes.forEach((s, i) => {
    if (dead[i]) return;
    out.push(gone[i].some((g) => g === 1) ? { ...s, loops: s.loops.filter((_, l) => !gone[i][l]) } : s);
  });
  if (!out.length) return shapes;
  rem.tiny += removed;
  return out;
}

// ---------------------------------------------------------------------------------------------
// straighten・simplify

/** 接合点の下の図形の色が、集まる図形の色とこれ以内（各チャンネルの差の最大）なら、接合点を固定しない。 */
const PIN_COLOR_LIMIT = 48;

const qk = (x: number, y: number) => (Math.round(x * 100) + 4194304) * 16777216 + (Math.round(y * 100) + 4194304);

/**
 * 節点ごとに「複数の図形が別々の隣を持って集まる点（接合点）」かどうか。
 * 接合点は動かさない（隣り合う図形がすき間なく合わさっているのを保つ）。
 * ただし、接合点の下（重なり順で、集まる図形のどれより前）に別の図形が敷いてあれば、
 * ずれても下の図形が見えるだけなので固定しない（重ね方が「重ねる」のとき）。
 */
function findPins(shapes: PShape[]): Map<Loop, Uint8Array> {
  interface Info { a: number; b: number; pin: boolean; x: number; y: number; first: number; who: number[] }
  const info = new Map<number, Info>();
  const keysOf = new Map<Loop, Float64Array>();
  shapes.forEach((s, si) => {
    for (const L of s.loops) {
      if (L.raw || L.n < 2) continue;
      const keys = new Float64Array(L.n);
      for (let k = 0; k < L.n; k++) keys[k] = qk(L.ax[k], L.ay[k]);
      keysOf.set(L, keys);
      for (let k = 0; k < L.n; k++) {
        const pk = keys[k === 0 ? L.n - 1 : k - 1], nk = keys[k + 1 === L.n ? 0 : k + 1];
        const a = Math.min(pk, nk), b = Math.max(pk, nk);
        const e = info.get(keys[k]);
        if (!e) info.set(keys[k], { a, b, pin: false, x: L.ax[k], y: L.ay[k], first: si, who: [si] });
        else {
          if (e.a !== a || e.b !== b) e.pin = true;
          if (si < e.first) e.first = si;
          if (!e.who.includes(si)) e.who.push(si);
        }
      }
    }
  });
  let anyPin = false;
  for (const e of info.values()) if (e.pin) { anyPin = true; break; }
  if (anyPin) {
    const idx = new CoverIndex(shapes);
    for (const e of info.values()) {
      if (!e.pin || e.first === 0) continue;
      if (idx.budget <= 0) break;
      let all = true;
      for (const [dx, dy] of [[0.4, 0.4], [-0.4, 0.4], [0.4, -0.4], [-0.4, -0.4]]) {
        let hit = false;
        for (const i of idx.at(e.x + dx, e.y + dy)) {
          if (i >= e.first) continue;
          if (idx.covers(i, e.x + dx, e.y + dy)) {
            // 下の色が、集まる図形の色に近いときだけ（すき間から下の色が見えても目立たない）
            const u = shapes[i];
            hit = e.who.every((q) => Math.max(Math.abs(shapes[q].r - u.r), Math.abs(shapes[q].g - u.g), Math.abs(shapes[q].b - u.b)) <= PIN_COLOR_LIMIT);
            break;
          }
        }
        if (!hit) { all = false; break; }
      }
      if (all) e.pin = false;
    }
  }
  const out = new Map<Loop, Uint8Array>();
  for (const [L, keys] of keysOf) {
    const pins = new Uint8Array(L.n);
    for (let k = 0; k < L.n; k++) if (info.get(keys[k])!.pin) pins[k] = 1;
    out.set(L, pins);
  }
  return out;
}

/** 3 次ベジェの制御点が弦からほぼずれていないか。 */
function isStraight(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, dev: number): boolean {
  const dx = x3 - x0, dy = y3 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return false;
  const ux = dx / len, uy = dy / len;
  const d1 = Math.abs((x1 - x0) * uy - (y1 - y0) * ux), d2 = Math.abs((x2 - x0) * uy - (y2 - y0) * ux);
  if (d1 > dev || d2 > dev) return false;
  const p1 = (x1 - x0) * ux + (y1 - y0) * uy, p2 = (x2 - x0) * ux + (y2 - y0) * uy;
  return p1 >= -dev && p1 <= len + dev && p2 >= -dev && p2 <= len + dev;
}

function straightenLoop(L: Loop, dev: number): number {
  let n = 0;
  for (let k = 0; k < L.n; k++) {
    if (!L.kind[k]) continue;
    const k1 = k + 1 === L.n ? 0 : k + 1;
    if (isStraight(L.ax[k], L.ay[k], L.c[k * 4], L.c[k * 4 + 1], L.c[k * 4 + 2], L.c[k * 4 + 3], L.ax[k1], L.ay[k1], dev)) {
      L.kind[k] = 0;
      n++;
    }
  }
  return n;
}

/** 腕がこの長さ（許す誤差の倍数）より短い折れは、角ではなく画素の段差として扱う。 */
const JAG_FACTOR = 3;
const MAX_CUBIC_SPAN = 24;
const MAX_LINE_SPAN = 128;

interface SimplifyParams {
  tol: number;
  /** この cos より小さい（= 折れが大きい）所は角 */
  cornerCos: number;
  straighten: boolean;
  straightDev: number;
  /** これより短い腕の折れは角にしない（画素の段差） */
  jag: number;
  anchorCap: Map<number, number> | null;
}

/** 1 本の輪の単純化器。作業用の配列を使い回す。 */
class Simplifier {
  // 走査中の連（接合点・角の間の鎖）。正規の向きで持つ。
  RK = new Uint8Array(64);
  /** 直線として扱える区間か（L、または straighten が有効でほぼまっすぐな C） */
  RL = new Uint8Array(64);
  RC = new Float64Array(64 * 4);
  RX = new Float64Array(65);
  RY = new Float64Array(65);
  // 出力（正規の向き）
  OK = new Uint8Array(64);
  OC = new Float64Array(64 * 4);
  OX = new Float64Array(64);
  OY = new Float64Array(64);
  no = 0;
  // 標本
  SX = new Float64Array(512);
  SY = new Float64Array(512);
  SU = new Float64Array(512);
  SUn = new Float64Array(512);
  ns = 0;
  bez = [0, 0, 0, 0, 0, 0, 0, 0];
  straightened = 0;
  removedAnchors = 0;

  private ensure(m: number) {
    if (this.RK.length >= m + 1) return;
    const c = Math.max(m + 1, this.RK.length * 2);
    this.RK = new Uint8Array(c); this.RL = new Uint8Array(c); this.RC = new Float64Array(c * 4); this.RX = new Float64Array(c + 1); this.RY = new Float64Array(c + 1);
    this.OK = new Uint8Array(c); this.OC = new Float64Array(c * 4); this.OX = new Float64Array(c); this.OY = new Float64Array(c);
  }

  private dirIn(L: Loop, k: number): [number, number] {
    const n = L.n, p = k === 0 ? n - 1 : k - 1;
    const ex = L.ax[k], ey = L.ay[k];
    if (L.kind[p]) {
      let dx = ex - L.c[p * 4 + 2], dy = ey - L.c[p * 4 + 3];
      if (Math.hypot(dx, dy) < 1e-9) { dx = ex - L.c[p * 4]; dy = ey - L.c[p * 4 + 1]; }
      if (Math.hypot(dx, dy) >= 1e-9) return [dx, dy];
    }
    return [ex - L.ax[p], ey - L.ay[p]];
  }

  private dirOut(L: Loop, k: number): [number, number] {
    const n = L.n, k1 = k + 1 === n ? 0 : k + 1;
    const sx = L.ax[k], sy = L.ay[k];
    if (L.kind[k]) {
      let dx = L.c[k * 4] - sx, dy = L.c[k * 4 + 1] - sy;
      if (Math.hypot(dx, dy) < 1e-9) { dx = L.c[k * 4 + 2] - sx; dy = L.c[k * 4 + 3] - sy; }
      if (Math.hypot(dx, dy) >= 1e-9) return [dx, dy];
    }
    return [L.ax[k1] - sx, L.ay[k1] - sy];
  }

  private isCorner(L: Loop, k: number, cornerCos: number, jagBase: number, anchorCap: Map<number, number> | null, tol: number): boolean {
    const [ix, iy] = this.dirIn(L, k), [ox, oy] = this.dirOut(L, k);
    const li = Math.hypot(ix, iy), lo = Math.hypot(ox, oy);
    if (li < 1e-9 || lo < 1e-9) return true;
    if ((ix * ox + iy * oy) / (li * lo) >= cornerCos) return false;
    let jag = jagBase;
    if (anchorCap) { const c = anchorCap.get(qk(L.ax[k], L.ay[k])); if (c !== undefined && c < tol) jag = JAG_FACTOR * c; }
    if (jag > 0) {
      // 腕が短い折れは、角ではなく画素の段差（許す誤差の範囲でならしてよい）
      const n = L.n, p = k === 0 ? n - 1 : k - 1, k1 = k + 1 === n ? 0 : k + 1;
      const legIn = Math.hypot(L.ax[k] - L.ax[p], L.ay[k] - L.ay[p]), legOut = Math.hypot(L.ax[k1] - L.ax[k], L.ay[k1] - L.ay[k]);
      if (Math.min(legIn, legOut) < jag) return false;
    }
    return true;
  }

  /** 輪を連に分ける。戻り値: 連の始点の節点番号の列（角と接合点）。なければ空。 */
  breaks(L: Loop, pins: Uint8Array | undefined, P: SimplifyParams): number[] {
    const out: number[] = [];
    for (let k = 0; k < L.n; k++) if ((pins && pins[k]) || this.isCorner(L, k, P.cornerCos, P.jag, P.anchorCap, P.tol)) out.push(k);
    return out;
  }

  /** 連 (始点 s・区間数 m) を正規の向きで RK/RC/RX/RY に読み込む。戻り値: 逆向きに読んだか。 */
  load(L: Loop, s: number, m: number, straightDev = -1): boolean {
    const n = L.n;
    this.ensure(m);
    const e = (s + m) % n;
    let rev = false;
    const sx = L.ax[s], sy = L.ay[s], ex = L.ax[e], ey = L.ay[e];
    if (sx !== ex || sy !== ey) rev = sx > ex || (sx === ex && sy > ey);
    else if (m >= 2) {
      const a = (s + 1) % n, b = (s + m - 1) % n;
      rev = L.ax[a] > L.ax[b] || (L.ax[a] === L.ax[b] && L.ay[a] > L.ay[b]);
    }
    const { RK, RC, RX, RY } = this;
    if (!rev) {
      for (let j = 0; j < m; j++) {
        const k = (s + j) % n;
        RK[j] = L.kind[k];
        RC[j * 4] = L.c[k * 4]; RC[j * 4 + 1] = L.c[k * 4 + 1]; RC[j * 4 + 2] = L.c[k * 4 + 2]; RC[j * 4 + 3] = L.c[k * 4 + 3];
        RX[j] = L.ax[k]; RY[j] = L.ay[k];
      }
      RX[m] = L.ax[e]; RY[m] = L.ay[e];
    } else {
      for (let j = 0; j < m; j++) {
        const k = (s + m - 1 - j) % n;
        RK[j] = L.kind[k];
        RC[j * 4] = L.c[k * 4 + 2]; RC[j * 4 + 1] = L.c[k * 4 + 3]; RC[j * 4 + 2] = L.c[k * 4]; RC[j * 4 + 3] = L.c[k * 4 + 1];
        const a = (s + m - j) % n;
        RX[j] = L.ax[a]; RY[j] = L.ay[a];
      }
      RX[m] = L.ax[s]; RY[m] = L.ay[s];
    }
    for (let j = 0; j < m; j++) {
      this.RL[j] = RK[j] === 0 || (straightDev >= 0 && isStraight(RX[j], RY[j], RC[j * 4], RC[j * 4 + 1], RC[j * 4 + 2], RC[j * 4 + 3], RX[j + 1], RY[j + 1], straightDev)) ? 1 : 0;
    }
    return rev;
  }

  private emit(kind: number, c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
    const i = this.no++;
    this.OK[i] = kind;
    this.OC[i * 4] = c1x; this.OC[i * 4 + 1] = c1y; this.OC[i * 4 + 2] = c2x; this.OC[i * 4 + 3] = c2y;
    this.OX[i] = x; this.OY[i] = y;
  }

  /** 区間 i..j が全部 L で、途中の節点が弦から tol 以内か。 */
  private lineOk(i: number, j: number, tol: number): boolean {
    const { RX, RY } = this;
    const x0 = RX[i], y0 = RY[i], x1 = RX[j + 1], y1 = RY[j + 1];
    const dx = x1 - x0, dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const t2 = tol * tol;
    for (let k = i + 1; k <= j; k++) {
      const px = RX[k] - x0, py = RY[k] - y0;
      let d2: number;
      if (len2 < 1e-18) d2 = px * px + py * py;
      else {
        let u = (px * dx + py * dy) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = px - u * dx, ey = py - u * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > t2) return false;
    }
    return true;
  }

  private growSamples() {
    const c = this.SX.length * 2;
    const g = (a: Float64Array) => { const b = new Float64Array(c); b.set(a); return b; };
    this.SX = g(this.SX); this.SY = g(this.SY); this.SU = g(this.SU); this.SUn = g(this.SUn);
  }

  private addSample(x: number, y: number) {
    if (this.ns >= this.SX.length) this.growSamples();
    const i = this.ns++;
    this.SX[i] = x; this.SY[i] = y;
    this.SU[i] = i === 0 ? 0 : this.SU[i - 1] + Math.hypot(x - this.SX[i - 1], y - this.SY[i - 1]);
  }

  /** 区間 k の標本（始点は含めない）を足す。 */
  private addSegSamples(k: number) {
    const { RK, RC, RX, RY } = this;
    const x0 = RX[k], y0 = RY[k], x3 = RX[k + 1], y3 = RY[k + 1];
    if (RK[k]) {
      const x1 = RC[k * 4], y1 = RC[k * 4 + 1], x2 = RC[k * 4 + 2], y2 = RC[k * 4 + 3];
      for (let s = 1; s <= 6; s++) {
        const t = s / 6, m = 1 - t;
        this.addSample(m * m * m * x0 + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * x3, m * m * m * y0 + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * y3);
      }
    } else {
      const len = Math.hypot(x3 - x0, y3 - y0);
      const pieces = Math.max(1, Math.min(10, Math.ceil(len / 3)));
      for (let s = 1; s <= pieces; s++) this.addSample(x0 + ((x3 - x0) * s) / pieces, y0 + ((y3 - y0) * s) / pieces);
    }
  }

  /** 標本 (0..ns-1) に 1 つの 3 次ベジェを当てはめる。当てはまれば this.bez に入れて true。 */
  private fitCubic(i: number, j: number, tol: number): boolean {
    const { RK, RC, RX, RY, SX, SY, SU, SUn } = this;
    const ns = this.ns;
    const x0 = RX[i], y0 = RY[i], x3 = RX[j + 1], y3 = RY[j + 1];
    // 端の向き
    let t1x = 0, t1y = 0, t2x = 0, t2y = 0;
    if (RK[i]) {
      t1x = RC[i * 4] - x0; t1y = RC[i * 4 + 1] - y0;
      if (Math.hypot(t1x, t1y) < 1e-9) { t1x = RC[i * 4 + 2] - x0; t1y = RC[i * 4 + 3] - y0; }
    }
    if (Math.hypot(t1x, t1y) < 1e-9) { t1x = RX[i + 1] - x0; t1y = RY[i + 1] - y0; }
    if (RK[j]) {
      t2x = RC[j * 4 + 2] - x3; t2y = RC[j * 4 + 3] - y3;
      if (Math.hypot(t2x, t2y) < 1e-9) { t2x = RC[j * 4] - x3; t2y = RC[j * 4 + 1] - y3; }
    }
    if (Math.hypot(t2x, t2y) < 1e-9) { t2x = RX[j] - x3; t2y = RY[j] - y3; }
    const l1 = Math.hypot(t1x, t1y), l2 = Math.hypot(t2x, t2y);
    if (l1 < 1e-9 || l2 < 1e-9) return false;
    t1x /= l1; t1y /= l1; t2x /= l2; t2y /= l2;
    const chord = Math.hypot(x3 - x0, y3 - y0);
    const total = SU[ns - 1];
    if (!(total > 1e-9)) return false;
    for (let s = 0; s < ns; s++) SUn[s] = SU[s] / total;

    let c1x = 0, c1y = 0, c2x = 0, c2y = 0;
    const solve = () => {
      let c00 = 0, c01 = 0, c11 = 0, xa = 0, xb = 0;
      for (let s = 1; s < ns - 1; s++) {
        const t = SUn[s], mt = 1 - t;
        const b0 = mt * mt * mt, b1 = 3 * t * mt * mt, b2 = 3 * t * t * mt, b3 = t * t * t;
        const a1x = t1x * b1, a1y = t1y * b1, a2x = t2x * b2, a2y = t2y * b2;
        c00 += a1x * a1x + a1y * a1y; c01 += a1x * a2x + a1y * a2y; c11 += a2x * a2x + a2y * a2y;
        const tx = SX[s] - (x0 * (b0 + b1) + x3 * (b2 + b3)), ty = SY[s] - (y0 * (b0 + b1) + y3 * (b2 + b3));
        xa += a1x * tx + a1y * ty; xb += a2x * tx + a2y * ty;
      }
      const det = c00 * c11 - c01 * c01;
      let al = 0, ar = 0;
      if (Math.abs(det) > 1e-12) { al = (xa * c11 - xb * c01) / det; ar = (c00 * xb - c01 * xa) / det; }
      const eps = 1e-6 * chord;
      if (!(al >= eps) || !(ar >= eps) || al > chord * 2.5 || ar > chord * 2.5) al = ar = chord / 3;
      c1x = x0 + t1x * al; c1y = y0 + t1y * al; c2x = x3 + t2x * ar; c2y = y3 + t2y * ar;
    };
    const err = () => {
      let m = 0;
      for (let s = 1; s < ns - 1; s++) {
        const t = SUn[s], mt = 1 - t;
        const b0 = mt * mt * mt, b1 = 3 * t * mt * mt, b2 = 3 * t * t * mt, b3 = t * t * t;
        const dx = b0 * x0 + b1 * c1x + b2 * c2x + b3 * x3 - SX[s], dy = b0 * y0 + b1 * c1y + b2 * c2y + b3 * y3 - SY[s];
        const e = dx * dx + dy * dy;
        if (e > m) m = e;
      }
      return Math.sqrt(m);
    };
    const reparam = () => {
      for (let s = 1; s < ns - 1; s++) {
        const t = SUn[s], mt = 1 - t;
        const b0 = mt * mt * mt, b1 = 3 * t * mt * mt, b2 = 3 * t * t * mt, b3 = t * t * t;
        const qx = b0 * x0 + b1 * c1x + b2 * c2x + b3 * x3 - SX[s], qy = b0 * y0 + b1 * c1y + b2 * c2y + b3 * y3 - SY[s];
        // 1 階・2 階の微分
        const d1x = 3 * (mt * mt * (c1x - x0) + 2 * mt * t * (c2x - c1x) + t * t * (x3 - c2x));
        const d1y = 3 * (mt * mt * (c1y - y0) + 2 * mt * t * (c2y - c1y) + t * t * (y3 - c2y));
        const d2x = 6 * (mt * (c2x - 2 * c1x + x0) + t * (x3 - 2 * c2x + c1x));
        const d2y = 6 * (mt * (c2y - 2 * c1y + y0) + t * (y3 - 2 * c2y + c1y));
        const num = qx * d1x + qy * d1y, den = d1x * d1x + d1y * d1y + qx * d2x + qy * d2y;
        if (Math.abs(den) > 1e-12) {
          let nt = t - num / den;
          if (!(nt > SUn[s - 1])) nt = SUn[s - 1];
          if (nt > 1) nt = 1;
          SUn[s] = nt;
        }
      }
    };
    solve();
    let e = err();
    for (let it = 0; it < 2 && e > tol && e < 4 * tol; it++) {
      reparam();
      solve();
      e = err();
    }
    if (!(e <= tol)) return false;
    // 逆向き: 新しい曲線の上の点から元の折れ線までの距離
    const M = 10;
    for (let q = 1; q < M; q++) {
      const t = q / M, mt = 1 - t;
      const px = mt * mt * mt * x0 + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * x3;
      const py = mt * mt * mt * y0 + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * y3;
      let best = Infinity;
      for (let s = 0; s + 1 < ns; s++) {
        const ax = SX[s], ay = SY[s], bx = SX[s + 1] - ax, by = SY[s + 1] - ay;
        const l2 = bx * bx + by * by;
        let u = l2 > 1e-18 ? ((px - ax) * bx + (py - ay) * by) / l2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = px - ax - u * bx, ey = py - ay - u * by;
        const d2 = ex * ex + ey * ey;
        if (d2 < best) best = d2;
      }
      if (Math.sqrt(best) > tol) return false;
    }
    const b = this.bez;
    b[0] = x0; b[1] = y0; b[2] = c1x; b[3] = c1y; b[4] = c2x; b[5] = c2y; b[6] = x3; b[7] = y3;
    return true;
  }

  /** 読み込んだ連 (m 区間) を貪欲に単純化して OK.. に出す。closedLoop: 始点と終点が同じ 1 周の連。 */
  private runGreedy(m: number, tol: number, P: SimplifyParams, closedLoop: boolean) {
    const { RK, RC, RX, RY } = this;
    this.no = 0;
    const lineTol = tol / 2;
    const bestBez = [0, 0, 0, 0, 0, 0, 0, 0];
    let i = 0;
    while (i < m) {
      // 直線にまとめられる範囲 (i..endLine) と、3 次ベジェ 1 つにまとめられる範囲 (i..endCubic)。長い方を使う。
      let endLine = i, endCubic = i;
      if (tol > 0 && this.RL[i]) {
        let j = i + 1;
        while (j < m && j - i < MAX_LINE_SPAN && this.RL[j] && !(closedLoop && j - i + 1 >= m) && this.lineOk(i, j, lineTol)) j++;
        endLine = j - 1;
      }
      if (tol > 0 && i + 1 < m && (RK[i] || RK[i + 1])) {
        this.ns = 0;
        this.addSample(RX[i], RY[i]);
        this.addSegSamples(i);
        for (let j = i + 1; j < m && j - i < MAX_CUBIC_SPAN; j++) {
          if (closedLoop && j - i + 1 >= m) break;
          this.addSegSamples(j);
          if (!this.fitCubic(i, j, tol)) break;
          endCubic = j;
          for (let q = 0; q < 8; q++) bestBez[q] = this.bez[q];
        }
      }
      if (endLine > i && endLine >= endCubic) {
        this.emit(0, 0, 0, 0, 0, RX[endLine + 1], RY[endLine + 1]);
        this.removedAnchors += endLine - i;
        i = endLine + 1;
      } else if (endCubic > i) {
        let kind = 1;
        if (P.straighten && isStraight(bestBez[0], bestBez[1], bestBez[2], bestBez[3], bestBez[4], bestBez[5], bestBez[6], bestBez[7], P.straightDev)) { kind = 0; this.straightened++; }
        this.emit(kind, bestBez[2], bestBez[3], bestBez[4], bestBez[5], bestBez[6], bestBez[7]);
        this.removedAnchors += endCubic - i;
        i = endCubic + 1;
      } else {
        let kind = RK[i];
        if (kind && this.RL[i]) { kind = 0; this.straightened++; }
        this.emit(kind, RC[i * 4], RC[i * 4 + 1], RC[i * 4 + 2], RC[i * 4 + 3], RX[i + 1], RY[i + 1]);
        i++;
      }
    }
  }

  /**
   * 輪を単純化して新しい輪を返す（変わらないときは同じ輪）。
   * runTol: 連の鍵 → 許す誤差の上限（共有する側の最小）。
   */
  simplify(L: Loop, pins: Uint8Array | undefined, P: SimplifyParams, cap: number, runCaps: Map<string, number> | null): Loop {
    if (L.n < 3) return L;
    const br = this.breaks(L, pins, P);
    const n = L.n;
    const starts = br.length ? br : [0];
    const loopCap = Math.min(P.tol, cap);
    const outAx: number[] = [], outAy: number[] = [], outKind: number[] = [], outC: number[] = [];
    const anchorsBefore = this.removedAnchors, straightBefore = this.straightened;
    for (let r = 0; r < starts.length; r++) {
      const s = starts[r];
      const nxt = starts[(r + 1) % starts.length];
      let m = (nxt - s + n) % n;
      if (m === 0) m = n;
      const rev = this.load(L, s, m, P.straighten ? P.straightDev : -1);
      // 連の許す誤差
      let tol = loopCap;
      if (runCaps && m >= 2) {
        const key = runKey(this.RX, this.RY, m);
        const c = runCaps.get(key);
        if (c !== undefined && c < tol) tol = c;
      }
      this.runGreedy(m, tol, P, m === n);
      const no = this.no;
      // 元の向きに直して出力
      const sx = this.RX[0], sy = this.RY[0];
      if (!rev) {
        let px = sx, py = sy;
        for (let t = 0; t < no; t++) {
          outAx.push(px); outAy.push(py); outKind.push(this.OK[t]);
          outC.push(this.OC[t * 4], this.OC[t * 4 + 1], this.OC[t * 4 + 2], this.OC[t * 4 + 3]);
          px = this.OX[t]; py = this.OY[t];
        }
      } else {
        // 正規の向きの鎖: 始点 (sx,sy) → OX[0..no-1]。元の向きは逆にたどる。
        for (let t = no - 1; t >= 0; t--) {
          outAx.push(this.OX[t]); outAy.push(this.OY[t]); outKind.push(this.OK[t]);
          outC.push(this.OC[t * 4 + 2], this.OC[t * 4 + 3], this.OC[t * 4], this.OC[t * 4 + 1]);
        }
      }
    }
    if (this.removedAnchors === anchorsBefore && this.straightened === straightBefore) return L;
    const nn = outKind.length;
    const out: Loop = { n: nn, ax: outAx, ay: outAy, kind: outKind, c: outC, area: L.area };
    // 小さくなりすぎた輪は戻す（点が足りない・曲線がない）
    let allLine = true;
    for (let k = 0; k < nn; k++) if (outKind[k]) { allLine = false; break; }
    if (nn < 2 || (allLine && nn < 3) || !isFiniteLoop(out)) { this.removedAnchors = anchorsBefore; this.straightened = straightBefore; return L; }
    return out;
  }
}

/** 連の鍵（始点・終点・始点の隣の節点）。共有する鎖は、両側から同じ鍵になる。 */
function runKey(RX: Float64Array, RY: Float64Array, m: number): string {
  return `${qk(RX[0], RY[0])}|${qk(RX[m], RY[m])}|${qk(RX[1], RY[1])}|${m}`;
}

/** 小さな輪の誤差の上限 = 外接矩形の短辺 × k。短辺 ≤ S0 で k0、S1 以上で k1、間は線形（実測で決めた値） */
const SIZE_CAP_K0 = 0.015;
const SIZE_CAP_K1 = 0.1;
const SIZE_CAP_S0 = 8;
const SIZE_CAP_S1 = 20;

function sizeCapK(side: number): number {
  const t = Math.min(1, Math.max(0, (side - SIZE_CAP_S0) / (SIZE_CAP_S1 - SIZE_CAP_S0)));
  return SIZE_CAP_K0 + (SIZE_CAP_K1 - SIZE_CAP_K0) * t;
}

/** 薄い図形（線画など）・小さな図形は、太さ・大きさに対して大きすぎる誤差を許さない。太さ ≈ 2 × 面積 / 周長。 */
function thinCap(L: Loop): number {
  let per = 0;
  for (let k = 0; k < L.n; k++) {
    const k1 = k + 1 === L.n ? 0 : k + 1;
    if (L.kind[k]) {
      per += Math.hypot(L.c[k * 4] - L.ax[k], L.c[k * 4 + 1] - L.ay[k]) + Math.hypot(L.c[k * 4 + 2] - L.c[k * 4], L.c[k * 4 + 3] - L.c[k * 4 + 1]) + Math.hypot(L.ax[k1] - L.c[k * 4 + 2], L.ay[k1] - L.c[k * 4 + 3]);
    } else per += Math.hypot(L.ax[k1] - L.ax[k], L.ay[k1] - L.ay[k]);
  }
  if (!(per > 0)) return 0;
  const t = (2 * Math.abs(L.area)) / per;
  // 小さな輪は大きさに対しても守る（外接矩形の短辺の SIZE_CAP_K 倍まで）
  const b = loopBBox(L);
  const side = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  return Math.max(0.05, Math.min(0.25 * t, sizeCapK(side) * side));
}

// ---------------------------------------------------------------------------------------------
// mergeSameColor

function wellFormed(s: PShape): boolean {
  const pos: BBox[] = [];
  const neg: BBox[] = [];
  for (const L of s.loops) {
    if (L.raw) return false;
    (L.area >= 0 ? pos : neg).push(loopBBox(L));
  }
  return neg.every((h) => pos.some((p) => h.x0 >= p.x0 - 1e-6 && h.x1 <= p.x1 + 1e-6 && h.y0 >= p.y0 - 1e-6 && h.y1 <= p.y1 + 1e-6));
}

function disjoint(a: BBox, b: BBox): boolean {
  return a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0;
}

function mergeSame(shapes: PShape[], rem: Removed): PShape[] {
  const out: PShape[] = [];
  let acc: PShape | null = null;
  let accBox: BBox | null = null;
  let accWF = false;
  for (const s of shapes) {
    const box = shapeBBox(s);
    const wf = box ? wellFormed(s) : false;
    if (acc && accBox && box && sameColor(acc, s) && (disjoint(accBox, box) || (accWF && wf))) {
      acc.loops = acc.loops.concat(s.loops);
      accBox = { x0: Math.min(accBox.x0, box.x0), y0: Math.min(accBox.y0, box.y0), x1: Math.max(accBox.x1, box.x1), y1: Math.max(accBox.y1, box.y1) };
      accWF = accWF && wf;
      rem.merged++;
      continue;
    }
    acc = { ...s, loops: s.loops.slice() };
    accBox = box;
    accWF = wf;
    out.push(acc);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

export function optimizeVector(v: VectorImage, o: OptimizeOptions): { vector: VectorImage; removed: Removed } {
  const removed = emptyRemoved();
  let shapes: PShape[] = v.shapes.map((s) => parseShape(s, o.repair, removed));
  // repair で形が全部消えるなら、repair の除去は無かったことにする
  if (o.repair && v.shapes.length > 0 && shapes.every((s) => s.loops.length === 0)) {
    shapes = v.shapes.map((s) => parseShape(s, false, emptyRemoved()));
    removed.repaired = 0;
  }
  if (o.repair) {
    // 輪が 0 の図形は、輪を除いた時点で repaired に数え済み
    shapes = shapes.filter((s) => s.loops.length > 0);
  }

  if (o.dedupe) shapes = dedupe(shapes, removed);
  if (o.minArea > 0) shapes = removeTiny(shapes, o.minArea, removed);

  const tol = o.simplify * o.simplify * 1.5 + o.smooth * 1.0;
  if (o.straighten || tol >= 0.02) {
    const cornerCos = Math.cos(((180 - o.cornerAngle) * Math.PI) / 180);
    const P: SimplifyParams = { tol: tol >= 0.02 ? tol : 0, cornerCos, straighten: o.straighten, straightDev: Math.max(0.05, tol / 4), jag: JAG_FACTOR * tol, anchorCap: null };
    const simp = new Simplifier();
    if (o.straighten && P.tol === 0) {
      for (const s of shapes) for (const L of s.loops) if (!L.raw) simp.straightened += straightenLoop(L, P.straightDev);
    }
    if (P.tol > 0) {
      const pins = shapes.length > 1 ? findPins(shapes) : new Map<Loop, Uint8Array>();
      // 薄い輪の上限を、共有する連ごとの最小に揃える
      const caps = new Map<Loop, number>();
      let anyThin = false;
      for (const s of shapes) for (const L of s.loops) {
        if (L.raw) continue;
        const c = thinCap(L);
        caps.set(L, c);
        if (c < P.tol) anyThin = true;
      }
      let runCaps: Map<string, number> | null = null;
      if (anyThin) {
        runCaps = new Map();
        P.anchorCap = new Map();
        for (const s of shapes) for (const L of s.loops) {
          const c = caps.get(L);
          if (L.raw || c === undefined || c >= P.tol) continue;
          for (let k = 0; k < L.n; k++) { const key = qk(L.ax[k], L.ay[k]); const prev = P.anchorCap.get(key); if (prev === undefined || c < prev) P.anchorCap.set(key, c); }
        }
        const probe = new Simplifier();
        for (const s of shapes) for (const L of s.loops) {
          const c = caps.get(L);
          if (L.raw || c === undefined || c >= P.tol || L.n < 3) continue;
          const br = probe.breaks(L, pins.get(L), P);
          const starts = br.length ? br : [0];
          for (let r = 0; r < starts.length; r++) {
            const st = starts[r], nxt = starts[(r + 1) % starts.length];
            let m = (nxt - st + L.n) % L.n;
            if (m === 0) m = L.n;
            if (m < 2) continue;
            probe.load(L, st, m, -1);
            const key = runKey(probe.RX, probe.RY, m);
            const prev = runCaps.get(key);
            if (prev === undefined || c < prev) runCaps.set(key, c);
          }
        }
      }
      for (const s of shapes) {
        s.loops = s.loops.map((L) => {
          if (L.raw) return L;
          return simp.simplify(L, pins.get(L), P, caps.get(L) ?? Infinity, runCaps);
        });
      }
      // 単純化で新しくできた 3 次ベジェの straighten は、runGreedy の中で数えている
    }
    removed.straightened += simp.straightened;
    removed.anchors += simp.removedAnchors;
  }

  if (o.mergeSameColor) shapes = mergeSame(shapes, removed);

  const outShapes: VectorShape[] = shapes.map((s) => ({
    r: s.r, g: s.g, b: s.b, ...(s.role ? { role: s.role } : {}), path: serialize(s),
  }));
  let result = outShapes;
  // 形を守る: 図形が 1 つも無い・節点が 0・NaN が出た → 入力のまま返す
  const probeV: VectorImage = { ...v, shapes: result };
  const inputFinite = v.shapes.every((q) => q.path.every((x) => Number.isFinite(x)));
  if ((v.shapes.length > 0 && result.length === 0) || (countNodes(v) > 0 && countNodes(probeV) === 0) || (inputFinite && result.some((s) => s.path.some((x) => !Number.isFinite(x))))) {
    result = v.shapes.map((s) => ({ ...s, path: s.path.slice() }));
    Object.assign(removed, emptyRemoved());
  }
  const vec: VectorImage = { ...v, shapes: result, stats: { ...v.stats, regions: result.length, nodes: 0 } };
  vec.stats.nodes = lineAndCurveNodes(vec);
  return { vector: vec, removed };
}

/** パイプラインの stats.nodes と同じ数え方（L と C だけ。M は数えない）。 */
function lineAndCurveNodes(v: VectorImage): number {
  let n = 0;
  for (const s of v.shapes) {
    const p = s.path;
    for (let i = 0; i < p.length; ) {
      const c = p[i];
      if (c === CMD_C) { n++; i += 7; }
      else if (c === CMD_L) { n++; i += 3; }
      else if (c === CMD_M) i += 3;
      else i += 1;
    }
  }
  return n;
}
