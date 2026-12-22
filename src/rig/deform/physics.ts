// 揺れの鎖の計算。節の向き（基準からのずれの角度）を、隣どうしをばねでつないだ列として動かす。
// 節どうしは対称に引き合う（力を返し合う）ので、節を増やしても細かく震えない。刻みは一定・乱数なし（同じ入力なら必ず同じ結果）。
// 式は docs/assetmaker/p11-contract.md §4:
//   ψ_i'' = K(ψ_{i-1} − ψ_i) + K(ψ_{i+1} − ψ_i) − 減り + 慣性・風（節に直角の成分 / 長さ）+ 重さ − 根もとの角加速度
import type { SoftSpec } from './plan.ts';
import type { Mat, Vec2 } from '../types.ts';

/** 風の強さの基準（体の大きさ／秒²）と、見かけの力の頭打ち（同）。急な動き（攻撃・着地）で振り切れないようにする。 */
const WIND = 11;
const SOFT_LIMIT = 36;
/** 隣の節との速さの差に掛かる減り（細かいうねりほど早く消える）。 */
const INNER = 0.012;
const RAD = Math.PI / 180;

/** 風の横向きの力（-1〜1 くらい）。period（秒）があればちょうど閉じる。phase は列・節ごとのずれ。 */
export function windAt(time: number, period: number | null, phase: number): number {
  const w = (hz: number): number => (period !== null && period > 0 ? Math.max(1, Math.round(hz * period)) / period : hz);
  const T = 2 * Math.PI * time;
  return 0.55 * Math.sin(T * w(0.32) - phase) + 0.3 * Math.sin(T * w(0.75) - phase * 1.7 + 1.1) + 0.15 * Math.sin(T * w(1.3) - phase * 2.3 + 2.4);
}

interface Column {
  /** 基準の節の向き（根もとの骨の座標・長さ 1）と、鎖の長さ。 */
  dx: number[]; dy: number[]; length: number;
  /** ばね・減り・一番ゆっくりした揺れの速さの 2 乗。 */
  k: number; c: number; w2: number;
  psi: Float64Array; vel: Float64Array;
  x: number; y: number; vx: number; vy: number;
}

/** 揺れ物 1 つ（列 × 節）の計算の途中。step を同じ間隔で呼ぶ。 */
export class ChainSim {
  readonly cols: number;
  readonly n: number;
  /** 今の角度（列 × 節・前の節に対する曲がり・度）。 */
  readonly angles: Float32Array;
  private spec: SoftSpec;
  private readonly nodes: readonly (readonly Vec2[])[];
  private readonly unit: number;
  private readonly col: Column[];
  private seen = 0;
  private ang = 0;
  private spin = 0;

  /** nodes = 列ごとの節と先端の基準の位置（(n + 1) 点）。unit = 体の大きさ（画素）。 */
  constructor(spec: SoftSpec, nodes: readonly (readonly Vec2[])[], unit: number) {
    this.spec = spec; this.nodes = nodes; this.unit = unit;
    this.cols = nodes.length; const n = nodes[0].length - 1; this.n = n;
    this.angles = new Float32Array(this.cols * n);
    this.col = nodes.map((R) => {
      const dx: number[] = []; const dy: number[] = []; let length = 0;
      for (let i = 0; i < n; i++) {
        const x = R[i + 1].x - R[i].x; const y = R[i + 1].y - R[i].y; const l = Math.hypot(x, y);
        dx.push(l > 1e-6 ? x / l : 0); dy.push(l > 1e-6 ? y / l : 1); length += l;
      }
      return { dx, dy, length: Math.max(1, length), k: 0, c: 0, w2: 0, psi: new Float64Array(n), vel: new Float64Array(n), x: 0, y: 0, vx: 0, vy: 0 };
    });
    this.tune(spec);
  }

  /** ばねの決まりを替える（今の形と速さは残す）。 */
  tune(spec: SoftSpec): void {
    this.spec = spec;
    this.col.forEach((s, q) => {
      // 列ごとに速さを少しずつ変える（同じ動きにそろって板のように見えるのを避ける）
      const w = 2 * Math.PI * spec.hz * (this.cols > 1 ? 1 + 0.1 * Math.sin(q * 2.4 + 0.7) : 1);
      // 片側を留めた鎖の一番ゆっくりした揺れが hz になる、節どうしのばね
      s.k = (w / (2 * Math.sin(Math.PI / (2 * (2 * this.n + 1))))) ** 2; s.c = 2 * spec.zeta * w; s.w2 = w * w;
    });
  }

  /** 根もとの骨の行列 m へ h 秒で動いた分を進める。wind = 風の強さ・time・period = 風の時刻と周期。 */
  step(m: Mat, h: number, wind: number, time: number, period: number | null): void {
    const { spec, n, unit } = this;
    const maxA = spec.max * 1.4 * RAD;
    const ang = Math.atan2(m[1], m[0]);
    let turn = ang - this.ang; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const spin = this.seen >= 1 ? turn / h : 0;
    const alpha = this.seen >= 2 ? (spin - this.spin) / h : 0;
    this.ang = ang; this.spin = spin;
    const ca = Math.cos(ang); const sa = Math.sin(ang);
    for (let q = 0; q < this.cols; q++) {
      const s = this.col[q]; const R = this.nodes[q][0]; const { psi, vel } = s;
      const rx = m[0] * R.x + m[2] * R.y + m[4]; const ry = m[1] * R.x + m[3] * R.y + m[5];
      const vx = this.seen >= 1 ? (rx - s.x) / h : 0; const vy = this.seen >= 1 ? (ry - s.y) / h : 0;
      const ax = this.seen >= 2 ? (vx - s.vx) / h : 0; const ay = this.seen >= 2 ? (vy - s.vy) / h : 0;
      s.x = rx; s.y = ry; s.vx = vx; s.vy = vy;
      // 根もとの動きの見かけの力（加速と、空気の抵抗）
      let ex = -spec.inertia * (ax + 0.6 * s.c * vx); let ey = -spec.inertia * (ay + 0.6 * s.c * vy);
      const reach = Math.max(s.length, unit * 0.35); // 短い物（耳など）が振れすぎないように、腕の長さに下限を置く
      const spinPull = spec.inertia * alpha;
      const cut = 1 / (1 + (Math.hypot(ex, ey) + Math.abs(spinPull) * reach) / (SOFT_LIMIT * unit));
      ex *= cut; ey *= cut;
      const turnPull = -spinPull * cut;
      // かたい鎖では、刻みに合わせて減りを抑える（抑えないと計算が跳ねる）
      const inner = s.k * Math.min(INNER, Math.max(0, 1.6 - 2 * s.k * h * h) / (4 * s.k * h));
      for (let i = 0; i < n; i++) {
        // 今の節の向き（画面）
        const cp = Math.cos(psi[i]); const sp = Math.sin(psi[i]);
        const gx = ca * s.dx[i] - sa * s.dy[i]; const gy = sa * s.dx[i] + ca * s.dy[i];
        const dx = cp * gx - sp * gy; const dy = sp * gx + cp * gy;
        const w = wind > 0 ? wind * spec.wind * WIND * unit * windAt(time, period, i * 0.3 + q * 0.5) : 0;
        // 重さ: 描いた姿勢でつり合っている分を引く（傾いたときだけ下へ垂れる）
        const pull = (-dy * (ex + w) + dx * ey) / (0.7 * reach) + s.w2 * spec.gravity * (dx - s.dx[i]) + turnPull;
        const up = i > 0 ? psi[i - 1] : 0; const vup = i > 0 ? vel[i - 1] : 0;
        const dn = i < n - 1 ? psi[i + 1] - psi[i] : 0; const vdn = i < n - 1 ? vel[i + 1] - vel[i] : 0;
        const acc = s.k * (up - psi[i] + dn) + inner * (vup - vel[i] + vdn) + pull;
        acc0[i] = acc;
      }
      for (let i = 0; i < n; i++) {
        vel[i] = (vel[i] + h * acc0[i]) / (1 + h * s.c);
        psi[i] += h * vel[i];
        // 曲がりの上限
        const up = i > 0 ? psi[i - 1] : 0;
        const th = psi[i] - up;
        if (th > maxA || th < -maxA) { psi[i] = up + (th > 0 ? maxA : -maxA); vel[i] = i > 0 ? vel[i - 1] : 0; }
        this.angles[q * n + i] = (psi[i] - up) / RAD;
      }
    }
    this.seen++;
  }
}
const acc0 = new Float64Array(64);

export interface SimOptions {
  /** 1 刻み（秒）と、体の大きさ（画素）。 */
  h: number; unit: number;
  /** roots が 1 周ぶんで、つながっているか。 */
  loop: boolean;
  /** 先に回す秒数（loop は周期の続き・そうでなければ最初の姿勢で止めたまま）。 */
  settle: number;
  wind: number;
}

/** 揺れ物 1 つを、根もとの行列の並び（刻みごと）で通して計算する。返す物 = 刻み × 列 × 節の角度（度）。loop なら最後は最初につながる。 */
export function simulateChain(spec: SoftSpec, nodes: readonly (readonly Vec2[])[], roots: readonly Mat[], o: SimOptions): Float32Array {
  const sim = new ChainSim(spec, nodes, o.unit);
  const N = roots.length; const w = sim.angles.length;
  const out = new Float32Array(N * w);
  if (N === 0 || w === 0) return out;
  const pre = Math.max(0, Math.round(o.settle / o.h));
  const period = o.loop ? N * o.h : null;
  let first: Float32Array | null = null;
  for (let q = -pre; q < N; q++) {
    const m = o.loop ? roots[((q % N) + N) % N] : roots[Math.max(0, q)];
    sim.step(m, o.h, o.wind, q * o.h, period);
    if (q >= 0) out.set(sim.angles, q * w); else if (q === -1) first = sim.angles.slice();
  }
  if (o.loop && first) closeLoop(out, w, first);
  return out;
}

/** 残ったずれ（1 周前の終わりと今の終わりの差）を 1 周に配って、最後の次が最初にちょうどつながるようにする。 */
export function closeLoop(data: Float32Array, w: number, before: ArrayLike<number>): void {
  const N = data.length / w;
  for (let i = 0; i < w; i++) {
    const d = data[(N - 1) * w + i] - before[i];
    if (d !== 0) for (let q = 0; q < N; q++) data[q * w + i] -= (d * (q + 1)) / N;
  }
}
