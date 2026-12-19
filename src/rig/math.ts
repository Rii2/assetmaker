// 2D アフィン行列と角度の道具。行列は types.ts の Mat（Canvas の setTransform と同じ並び）。全部 新しい値を返す。
import type { Mat, Vec2 } from './types.ts';

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** a·b。点には b が先に掛かる。 */
export function mul(a: Mat, b: Mat): Mat {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function translate(x: number, y: number): Mat { return [1, 0, 0, 1, x, y]; }

/** 正 = 画面で時計回り（y 下向き）。rotate(90) で (1,0) → (0,1)。 */
export function rotate(deg: number): Mat {
  const r = (deg * Math.PI) / 180;
  let c = Math.cos(r);
  let s = Math.sin(r);
  // 90 度の倍数は誤差を出さない
  const q = deg / 90;
  if (Number.isInteger(q)) {
    const k = ((q % 4) + 4) % 4;
    c = k === 0 ? 1 : k === 2 ? -1 : 0;
    s = k === 1 ? 1 : k === 3 ? -1 : 0;
  }
  return [c, s, -s, c, 0, 0];
}

export function scale(sx: number, sy: number): Mat { return [sx, 0, 0, sy, 0, 0]; }

/** 潰れた行列（行列式が 0 か有限でない）は IDENTITY。 */
export function invert(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return IDENTITY;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function applyMat(m: Mat, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** 度。右向き = 0・下向き = 90。 */
export function angleOf(from: Vec2, to: Vec2): number {
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

/** (−180, 180] に折り返す。 */
export function normDeg(d: number): number {
  if (!Number.isFinite(d)) return 0;
  let r = d % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return r === 0 ? 0 : r;
}

export function dist(a: Vec2, b: Vec2): number { return Math.hypot(b.x - a.x, b.y - a.y); }
