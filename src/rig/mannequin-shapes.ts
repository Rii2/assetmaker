// 素体の人形を描く形の道具（距離関数で塗る。縁の 1 画素だけアンチエイリアス）。mannequin.ts（人）と mannequin-animal.ts（獣人・四足）が使う。
import type { RGBAImage } from '../core/types.ts';

export type Rgb = readonly [number, number, number];
export interface Shape {
  d: (x: number, y: number) => number;
  /** 描く範囲（x0, y0, x1, y1）。 */
  b: readonly [number, number, number, number];
  fill: Rgb;
  line: Rgb | null;
  /** 0..1 */
  a?: number;
}

export const LINE_W = 2;
export const dark = (c: Rgb, k: number): Rgb => [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k)];
export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

// ---- 形（距離関数。内側が負）----------------------------------------------------------------
export function ellipse(cx: number, cy: number, rx: number, ry: number, fill: Rgb, line: Rgb | null, a?: number): Shape {
  const m = Math.min(rx, ry);
  return { d: (x, y) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * m, b: [cx - rx, cy - ry, cx + rx, cy + ry], fill, line, a };
}
export function capsule(ax: number, ay: number, bx: number, by: number, r1: number, r2: number, fill: Rgb, line: Rgb | null): Shape {
  const dx = bx - ax; const dy = by - ay;
  const L2 = dx * dx + dy * dy || 1;
  return {
    d: (x, y) => {
      const t = clamp(((x - ax) * dx + (y - ay) * dy) / L2, 0, 1);
      return Math.hypot(x - (ax + dx * t), y - (ay + dy * t)) - (r1 + (r2 - r1) * t);
    },
    b: [Math.min(ax - r1, bx - r2), Math.min(ay - r1, by - r2), Math.max(ax + r1, bx + r2), Math.max(ay + r1, by + r2)], fill, line,
  };
}
/** 上が wTop・下が wBot の半幅の台形（角は半径 r で丸める）。 */
export function trap(cx: number, yTop: number, yBot: number, wTop: number, wBot: number, r: number, fill: Rgb, line: Rgb | null): Shape {
  const hy = (yBot - yTop) / 2; const my = (yTop + yBot) / 2;
  const rr = Math.min(r, hy, Math.min(wTop, wBot));
  return {
    d: (x, y) => {
      const tt = clamp((y - yTop) / (yBot - yTop), 0, 1);
      const w = wTop + (wBot - wTop) * tt;
      const qx = Math.abs(x - cx) - (w - rr); const qy = Math.abs(y - my) - (hy - rr);
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
    },
    b: [cx - Math.max(wTop, wBot), yTop, cx + Math.max(wTop, wBot), yBot], fill, line,
  };
}
/** 三角形（先の尖った前髪など）。 */
export function tri(p: [number, number], q: [number, number], r: [number, number], fill: Rgb, line: Rgb | null): Shape {
  const pts = [p, q, r];
  const area = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const sgn = area > 0 ? 1 : -1;
  return {
    d: (x, y) => {
      let worst = -Infinity;
      for (let i = 0; i < 3; i++) {
        const a = pts[i]; const b = pts[(i + 1) % 3];
        const ex = b[0] - a[0]; const ey = b[1] - a[1];
        const len = Math.hypot(ex, ey) || 1;
        worst = Math.max(worst, (sgn * (ex * (y - a[1]) - ey * (x - a[0]))) / len * -1);
      }
      return worst;
    },
    b: [Math.min(p[0], q[0], r[0]), Math.min(p[1], q[1], r[1]), Math.max(p[0], q[0], r[0]), Math.max(p[1], q[1], r[1])], fill, line,
  };
}
/** 形の共通部分（塗りと線は a のもの）。 */
export function clip(a: Shape, half: (x: number, y: number) => number): Shape {
  return { ...a, d: (x, y) => Math.max(a.d(x, y), half(x, y)) };
}
/** 線（折れ線を丸いカプセルでつなぐ）。 */
export function stroke(pts: readonly (readonly [number, number])[], r: number, col: Rgb): Shape[] {
  const out: Shape[] = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push(capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, r, col, null));
  return out;
}

// ---- 描く ---------------------------------------------------------------------------------
export interface Painted { image: RGBAImage; x: number; y: number }
export function paint(all: readonly Shape[]): Painted | null {
  // 幅か高さが 1 未満（関節を大きく動かした素体で潰れた形）・数でない形は飛ばす
  const shapes = all.filter((s) => s.b.every(Number.isFinite) && s.b[2] - s.b[0] >= 1 && s.b[3] - s.b[1] >= 1);
  if (!shapes.length) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const s of shapes) {
    x0 = Math.min(x0, s.b[0]); y0 = Math.min(y0, s.b[1]); x1 = Math.max(x1, s.b[2]); y1 = Math.max(y1, s.b[3]);
  }
  const ox = Math.floor(x0) - 2; const oy = Math.floor(y0) - 2;
  const w = Math.ceil(x1) + 2 - ox; const h = Math.ceil(y1) + 2 - oy;
  if (!(w > 0 && h > 0) || w * h > 64e6) return null;
  const data = new Uint8ClampedArray(w * h * 4);
  for (const s of shapes) {
    const i0 = Math.max(0, Math.floor(s.b[0]) - 1 - ox); const i1 = Math.min(w - 1, Math.ceil(s.b[2]) + 1 - ox);
    const j0 = Math.max(0, Math.floor(s.b[1]) - 1 - oy); const j1 = Math.min(h - 1, Math.ceil(s.b[3]) + 1 - oy);
    const ga = s.a ?? 1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = s.d(ox + i + 0.5, oy + j + 0.5);
        const cov = clamp(0.5 - d, 0, 1) * ga;
        if (cov <= 0) continue;
        const mix = s.line ? clamp(0.5 + (d + LINE_W), 0, 1) : 0;
        const r = s.fill[0] + ((s.line?.[0] ?? 0) - s.fill[0]) * mix;
        const g = s.fill[1] + ((s.line?.[1] ?? 0) - s.fill[1]) * mix;
        const b = s.fill[2] + ((s.line?.[2] ?? 0) - s.fill[2]) * mix;
        const o = (j * w + i) * 4;
        const A = data[o + 3] / 255;
        const outA = cov + A * (1 - cov);
        const k = A * (1 - cov);
        data[o] = (r * cov + data[o] * k) / outA;
        data[o + 1] = (g * cov + data[o + 1] * k) / outA;
        data[o + 2] = (b * cov + data[o + 2] * k) / outA;
        data[o + 3] = outA * 255;
      }
    }
  }
  return { image: { data, width: w, height: h }, x: ox, y: oy };
}

/** 閉じた点の並びをなめらかに結んだ線（Catmull-Rom）を、折れ線にする。 */
function smoothClosed(pts: readonly (readonly [number, number])[], sub: number): [number, number][] {
  const n = pts.length;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i + n - 1) % n]; const p1 = pts[i]; const p2 = pts[(i + 1) % n]; const p3 = pts[(i + 2) % n];
    for (let k = 0; k < sub; k++) {
      const t = k / sub; const t2 = t * t; const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}
/** 折れ線で囲んだ形（内側は偶奇で決める）。 */
export function polygon(q: readonly (readonly [number, number])[], fill: Rgb, line: Rgb | null, a?: number): Shape {
  const n = q.length;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of q) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  return {
    d: (x, y) => {
      let best = Infinity; let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = q[i][0]; const yi = q[i][1]; const xj = q[j][0]; const yj = q[j][1];
        const ex = xj - xi; const ey = yj - yi; const wx = x - xi; const wy = y - yi;
        const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
        const dx = wx - ex * t; const dy = wy - ey * t;
        const dd = dx * dx + dy * dy;
        if (dd < best) best = dd;
        if ((yi > y) !== (yj > y) && x < (ex * (y - yi)) / (ey || 1e-12) + xi) inside = !inside;
      }
      return inside ? -Math.sqrt(best) : Math.sqrt(best);
    },
    b: [x0, y0, x1, y1], fill, line, a,
  };
}
/** なめらかに閉じた形。 */
export function blob(pts: readonly (readonly [number, number])[], fill: Rgb, line: Rgb | null, a?: number): Shape {
  return polygon(smoothClosed(pts, 6), fill, line, a);
}
/** 太さの変わる線（しっぽ・首など）を 1 つの形にする。[x, y, 半径] の並び。 */
export function tube(pts: readonly (readonly [number, number, number])[], fill: Rgb, line: Rgb | null): Shape {
  const segs: Shape[] = [];
  for (let i = 0; i + 1 < pts.length; i++) segs.push(capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], pts[i][2], pts[i + 1][2], fill, line));
  return union(segs);
}
/** 形の和（1 本の線で囲む。塗りと線は最初の物）。 */
export function union(list: readonly Shape[]): Shape {
  const f = list[0];
  return {
    ...f,
    d: (x, y) => { let m = Infinity; for (const s of list) m = Math.min(m, s.d(x, y)); return m; },
    b: [Math.min(...list.map((s) => s.b[0])), Math.min(...list.map((s) => s.b[1])), Math.max(...list.map((s) => s.b[2])), Math.max(...list.map((s) => s.b[3]))],
  };
}
/** a の内側だけに b を塗る（模様）。塗りと線は b の物。inset = a の線の太さぶん内へ。 */
export function inside(a: Shape, b: Shape, inset = LINE_W): Shape {
  return { ...b, d: (x, y) => Math.max(b.d(x, y), a.d(x, y) + inset) };
}
