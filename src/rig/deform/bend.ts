// 曲げの計算。関節ごとの動きを、行列の混ぜ（細る）ではなく角度の補間で配る。式は docs/assetmaker/p11-contract.md §3。
//   v = (先の関節で曲げた後の点) − 関節
//   v = 軸の向きの成分 a + 横の成分 n（軸 e = 関節での骨の向き）
//   点 = 関節 + w·移動 + R(θ·wa)·a + R(θ·w·ρ)·n + 丸み
// w・wa は骨の向きの位置 s だけで決まるので、上腕と前腕のように分かれた絵でも、重なる所は同じ所へ動く（継ぎ目が出ない）。
import type { Mat } from '../types.ts';

export interface BendJoint {
  x: number; y: number;
  /** 軸の向き（長さ 1）。 */
  ex: number; ey: number;
  /** 曲がり角の内側へ寄せる量（画素・0 = 寄せない）。 */
  round: number;
  /** 横の成分の回り方（1 = 一緒に回る・小さいほど布のようにずれる）。 */
  rho: number;
}
/** 頂点ごとの重み（関節 × 頂点）。関節は親が先。 */
export interface BendWeights {
  joints: readonly BendJoint[];
  w: readonly Float32Array[];
  wa: readonly Float32Array[];
  bump: readonly Float32Array[];
}
/** 関節の動き（度・画素・倍率）。 */
export interface BendMotion { rot: number; tx: number; ty: number; sx: number; sy: number }

const RAD = Math.PI / 180;
export const smooth01 = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** 動きが無いか（硬い 1 枚と同じになる）。 */
export function isStill(m: BendMotion): boolean {
  return Math.abs(m.rot) < 1e-6 && Math.abs(m.tx) < 1e-6 && Math.abs(m.ty) < 1e-6 && Math.abs(m.sx - 1) < 1e-9 && Math.abs(m.sy - 1) < 1e-9;
}

/** 関節で曲げて、root（根もとの骨の行列）を掛ける。 */
export function bendLimb(rest: Float32Array, b: BendWeights, motions: readonly BendMotion[], root: Mat): Float32Array {
  const n = rest.length / 2;
  const out = new Float32Array(rest.length);
  const J = b.joints.length;
  const live: number[] = [];
  for (let j = J - 1; j >= 0; j--) if (!isStill(motions[j])) live.push(j);
  const cs = motions.map((m) => [Math.cos(m.rot * RAD), Math.sin(m.rot * RAD)] as const);
  for (let i = 0; i < n; i++) {
    let x = rest[i * 2]; let y = rest[i * 2 + 1];
    for (const j of live) {
      const w = b.w[j][i];
      const wa = b.wa[j][i];
      if (w <= 0 && wa <= 0) continue;
      const jt = b.joints[j]; const m = motions[j];
      const vx = (x - jt.x) * (1 + (m.sx - 1) * w); const vy = (y - jt.y) * (1 + (m.sy - 1) * w);
      if (w >= 1 && wa >= 1) {
        const c = cs[j][0]; const s = cs[j][1];
        x = jt.x + m.tx + c * vx - s * vy;
        y = jt.y + m.ty + s * vx + c * vy;
        continue;
      }
      const ad = vx * jt.ex + vy * jt.ey;
      const axx = ad * jt.ex; const axy = ad * jt.ey;
      const nx = vx - axx; const ny = vy - axy;
      const ta = m.rot * RAD * wa; const tn = m.rot * RAD * w;
      const ca = Math.cos(ta); const sa = Math.sin(ta); const cn = Math.cos(tn); const sn = Math.sin(tn);
      const k = jt.round * b.bump[j][i];
      const c = cs[j][0]; const s = cs[j][1];
      x = jt.x + m.tx * w + ca * axx - sa * axy + cn * nx - sn * ny + k * (c * jt.ex - s * jt.ey - jt.ex);
      y = jt.y + m.ty * w + sa * axx + ca * axy + sn * nx + cn * ny + k * (s * jt.ex + c * jt.ey - jt.ey);
    }
    out[i * 2] = root[0] * x + root[2] * y + root[4];
    out[i * 2 + 1] = root[1] * x + root[3] * y + root[5];
  }
  return out;
}

/**
 * 揺れの鎖で曲げる。angles = 列 × 節の角度（度・前の節に対する曲がり）を 1 本に並べた物。
 * col = 頂点ごとの列の位置（0〜列 − 1 の小数。隣の列との間を混ぜる）。
 */
export function bendChain(rest: Float32Array, b: BendWeights, col: Float32Array, cols: number, angles: Float32Array, root: Mat): Float32Array {
  const n = rest.length / 2;
  const J = b.joints.length;
  const out = new Float32Array(rest.length);
  for (let i = 0; i < n; i++) {
    let x = rest[i * 2]; let y = rest[i * 2 + 1];
    const u = col[i]; const k0 = Math.min(cols - 1, Math.floor(u)); const k1 = Math.min(cols - 1, k0 + 1); const f = u - k0;
    for (let j = J - 1; j >= 0; j--) {
      const w = b.w[j][i];
      if (w <= 0) continue;
      const th = (angles[k0 * J + j] * (1 - f) + angles[k1 * J + j] * f) * RAD * w;
      if (th === 0) continue;
      const jt = b.joints[j];
      const vx = x - jt.x; const vy = y - jt.y;
      const c = Math.cos(th); const s = Math.sin(th);
      if (jt.rho >= 1) { x = jt.x + c * vx - s * vy; y = jt.y + s * vx + c * vy; continue; }
      const ad = vx * jt.ex + vy * jt.ey;
      const axx = ad * jt.ex; const axy = ad * jt.ey;
      const nx = vx - axx; const ny = vy - axy;
      const cn = Math.cos(th * jt.rho); const sn = Math.sin(th * jt.rho);
      x = jt.x + c * axx - s * axy + cn * nx - sn * ny;
      y = jt.y + s * axx + c * axy + sn * nx + cn * ny;
    }
    out[i * 2] = root[0] * x + root[2] * y + root[4];
    out[i * 2 + 1] = root[1] * x + root[3] * y + root[5];
  }
  return out;
}
