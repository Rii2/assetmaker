// 揺れの鎖の計算。画面の座標で節の点を動かし（ばね・減り・慣性・重さ・風・長さは一定）、前の節に対する曲がりの角度を返す。
// 刻みは一定・乱数なし（同じ入力なら必ず同じ結果）。式は docs/assetmaker/p11-contract.md §4。
import type { SoftSpec } from './plan.ts';
import type { Mat, Vec2 } from '../types.ts';

/** 重さ（体の大きさ／秒²）と、風（同）の基準。 */
const GRAVITY = 10;
const WIND = 1.5;
const RAD = Math.PI / 180;

export interface ChainInput {
  spec: SoftSpec;
  /** 列ごとの節と先端の基準の位置（(n + 1) 点）。 */
  nodes: readonly (readonly Vec2[])[];
  /** 根もとの骨の行列（刻みごと）。 */
  roots: readonly Mat[];
}
export interface SimOptions {
  /** 1 刻み（秒）と、体の大きさ（画素）。 */
  h: number; unit: number;
  /** roots が 1 周ぶんで、つながっているか。 */
  loop: boolean;
  /** 先に回す秒数（loop は周期の続き・そうでなければ最初の姿勢で止めたまま）。 */
  settle: number;
  /** 風の強さ（0 = なし）。 */
  wind: number;
  /** 全体の長さ（秒）。風の周期を合わせる。 */
  duration: number;
}

/** 風の横向きの力（-1〜1 くらい）。loop なら duration でちょうど閉じる。phase は列・節ごとのずれ。 */
export function windAt(time: number, duration: number, loop: boolean, phase: number): number {
  const w = (hz: number): number => (loop && duration > 0 ? Math.max(1, Math.round(hz * duration)) / duration : hz);
  const T = 2 * Math.PI * time;
  return 0.55 * Math.sin(T * w(0.32) - phase) + 0.3 * Math.sin(T * w(0.75) - phase * 1.7 + 1.1) + 0.15 * Math.sin(T * w(1.3) - phase * 2.3 + 2.4);
}

/** 1 本の揺れ物を計算する。返す物 = 刻み × 列 × 節の角度（度）。loop なら最後は最初につながる。 */
export function simulateChain(input: ChainInput, o: SimOptions): Float32Array {
  const { spec, nodes, roots } = input;
  const cols = nodes.length;
  const n = nodes[0].length - 1;
  const N = roots.length;
  const out = new Float32Array(N * cols * n);
  if (N === 0 || n < 1) return out;
  const { h, unit } = o;
  const maxA = spec.max * 1.6 * RAD;
  const pre = Math.max(0, Math.round(o.settle / h));
  for (let k = 0; k < cols; k++) {
    const R = nodes[k];
    // 列ごとに速さを少しずつ変える（同じ動きにそろって板のように見えるのを避ける）
    const vary = cols > 1 ? 1 + 0.09 * Math.sin(k * 2.4 + 0.7) : 1;
    const om = 2 * Math.PI * spec.hz * vary;
    const kk = Array.from({ length: n }, (_, i) => om * om * (1 + 0.9 * (1 - i / n)));
    const c = 2 * spec.zeta * om;
    const px = new Float64Array(n + 1); const py = new Float64Array(n + 1);
    const vx = new Float64Array(n + 1); const vy = new Float64Array(n + 1);
    const gx = new Float64Array(n + 1); const gy = new Float64Array(n + 1);
    const len = Array.from({ length: n }, (_, i) => Math.max(1e-3, Math.hypot(R[i + 1].x - R[i].x, R[i + 1].y - R[i].y)));
    const goal = (m: Mat): void => { for (let i = 0; i <= n; i++) { gx[i] = m[0] * R[i].x + m[2] * R[i].y + m[4]; gy[i] = m[1] * R[i].x + m[3] * R[i].y + m[5]; } };
    const at = (q: number): Mat => (o.loop ? roots[((q % N) + N) % N] : roots[Math.min(N - 1, Math.max(0, q))]);
    goal(at(-pre));
    for (let i = 0; i <= n; i++) { px[i] = gx[i]; py[i] = gy[i]; }
    let rvx = 0; let rvy = 0; let seen = 0;
    const first = new Float64Array(n);
    for (let q = -pre; q < N; q++) {
      const m = at(q);
      const ox = px[0]; const oy = py[0];
      goal(m);
      const rs = Math.hypot(m[0], m[1]) || 1; // 根もとの拡大（長さに掛ける）
      const ang = Math.atan2(m[1], m[0]);
      // 根もとの動き → 強める分だけ、逆向きの見かけの力
      const nvx = (gx[0] - ox) / h; const nvy = (gy[0] - oy) / h;
      const ax0 = seen >= 1 ? (nvx - rvx) / h : 0; const ay0 = seen >= 1 ? (nvy - rvy) / h : 0;
      rvx = nvx; rvy = nvy; seen++;
      px[0] = gx[0]; py[0] = gy[0]; vx[0] = nvx; vy[0] = nvy;
      const exI = -(spec.inertia - 1) * ax0; const eyI = -(spec.inertia - 1) * ay0;
      // 重さ: 描いた姿勢でつり合っている分（根もとと一緒に傾く）を引く。傾いたときだけ下へ垂れる
      const G = GRAVITY * unit * spec.gravity;
      const fgx = G * Math.sin(ang); const fgy = G * (1 - Math.cos(ang));
      const time = (o.loop ? q : Math.max(0, q)) * h;
      let psi = 0; // 前の節の、基準からのずれの角度
      for (let i = 0; i < n; i++) {
        const lx = gx[i + 1] - gx[i]; const ly = gy[i + 1] - gy[i];
        const cp = Math.cos(psi); const sp = Math.sin(psi);
        const tx = px[i] + cp * lx - sp * ly; const ty = py[i] + sp * lx + cp * ly;
        const wind = o.wind > 0 ? o.wind * spec.wind * WIND * unit * windAt(time, o.duration, o.loop, i * 0.45 + k * 0.6) : 0;
        const X = px[i + 1]; const Y = py[i + 1];
        const fx = kk[i] * (tx - X) + exI + fgx + wind; const fy = kk[i] * (ty - Y) + eyI + fgy;
        // 減り: 6 割は前の節に対して、4 割は空気に対して
        let wx = (vx[i + 1] + h * (fx + c * 0.6 * vx[i])) / (1 + h * c); let wy = (vy[i + 1] + h * (fy + c * 0.6 * vy[i])) / (1 + h * c);
        let nx = X + h * wx; let ny = Y + h * wy;
        // 長さを保つ
        const L = len[i] * rs;
        let dx = nx - px[i]; let dy = ny - py[i];
        const d = Math.hypot(dx, dy);
        if (d > 1e-6) { dx *= L / d; dy *= L / d; } else { dx = cp * lx - sp * ly; dy = sp * lx + cp * ly; }
        // 曲がりの上限
        let th = Math.atan2(dy, dx) - Math.atan2(ly, lx) - psi;
        th = Math.atan2(Math.sin(th), Math.cos(th));
        if (th > maxA || th < -maxA) {
          th = th > 0 ? maxA : -maxA;
          const a = Math.atan2(ly, lx) + psi + th;
          dx = Math.cos(a) * L; dy = Math.sin(a) * L;
        }
        nx = px[i] + dx; ny = py[i] + dy;
        wx = (nx - X) / h; wy = (ny - Y) / h;
        px[i + 1] = nx; py[i + 1] = ny; vx[i + 1] = wx; vy[i + 1] = wy;
        psi += th;
        if (q >= 0) out[(q * cols + k) * n + i] = th / RAD;
        else if (q === -1) first[i] = th / RAD;
      }
    }
    // 残ったずれを 1 周に配って、最後のコマの次が最初のコマにちょうどつながるようにする
    if (o.loop && pre > 0) {
      for (let i = 0; i < n; i++) {
        // 先に回した最後（= 1 周前の終わり）と、今の 1 周の終わりの差
        const d = out[((N - 1) * cols + k) * n + i] - first[i];
        for (let q = 0; q < N; q++) out[(q * cols + k) * n + i] -= (d * (q + 1)) / N;
      }
    }
  }
  return out;
}
