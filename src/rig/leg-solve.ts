// 2 本の骨（太もも・すね／上腕・前腕）で、先の関節（足首・手首）を決めた位置に置く角度を、1 つの姿勢ぶん求める。足の固定（contact.ts）が使う。
// DOM を触らない・引数を書き換えない。
// 足の固定は 0.75 画素に収める約束なので、「下の骨の角度 → 付け根から先までの長さ」の式（limbOf）を直接解く。脚に倍率（sy）の入った姿勢（組み込みの歩き・しゃがむ など 39 本）でも合う。
// 引いて直す逆算（pose-edit.ts の dragJoint）も、縦横で違う倍率の入った腕・脚は、同じ式で解く。曲がる側の決まりと可動域は、pose-edit.ts と同じ。
import { boneDef } from './family.ts';
import { coverLimits } from './limits.ts';
import { angleOf, applyMat, invert, normDeg } from './math.ts';
import type { ContactRange, JointLimits } from './pose-types.ts';
import { solveBones } from './skeleton.ts';
import { REST_BONE } from './types.ts';
import type { FramePose, Mat, RigCharacter, RigTemplate, Vec2 } from './types.ts';

export type Foot = ContactRange['foot'];
/** 上の骨・下の骨・先の骨。 */
export type Leg = readonly [string, string, string];
export type Rots = readonly [number, number, number];

export const legOf = (foot: Foot): Leg => { const lower = boneDef(foot)!.parent!; return [boneDef(lower)!.parent!, lower, foot]; };
export const rotsOf = (pose: FramePose, b: Leg): Rots => [pose.bones[b[0]]?.rot ?? 0, pose.bones[b[1]]?.rot ?? 0, pose.bones[b[2]]?.rot ?? 0];
export function withRots(pose: FramePose, b: Leg, r: Rots): FramePose {
  const bones = { ...pose.bones };
  b.forEach((id, i) => { bones[id] = { ...(bones[id] ?? REST_BONE), rot: r[i] }; });
  return { ...pose, bones };
}

const jointOf = (c: RigCharacter, t: RigTemplate, id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
/** 姿勢 pose での、骨の付け根の関節の位置と、骨の向き（度）。 */
export interface Place { readonly p: Vec2; readonly turn: number }
const placeIn = (c: RigCharacter, t: RigTemplate, at: Readonly<Record<string, Mat>>, bone: string): Place => {
  const m = at[bone];
  return { p: applyMat(m, jointOf(c, t, bone)), turn: (Math.atan2(m[1], m[0]) * 180) / Math.PI };
};
export const placeOf = (c: RigCharacter, t: RigTemplate, pose: FramePose, bone: string): Place => placeIn(c, t, solveBones(c, t, pose), bone);

/** 上の骨の座標（回す前）での、付け根・ひざ・先。曲がりの角度も長さも、ここから出る。 */
function inUpper(c: RigCharacter, t: RigTemplate, at: Readonly<Record<string, Mat>>, [upper, lower, tip]: Leg): readonly [Vec2, Vec2, Vec2] {
  const back = invert(at[upper]);
  return [jointOf(c, t, upper), applyMat(back, placeIn(c, t, at, lower).p), applyMat(back, placeIn(c, t, at, tip).p)];
}
const bendIn = ([u, k, f]: readonly [Vec2, Vec2, Vec2]): number => normDeg(angleOf(k, f) - angleOf(u, k));
/** ひざ・ひじの曲がり（度・上の骨をまっすぐ伸ばした向きから・時計回りが正）。 */
export const bendOf = (c: RigCharacter, t: RigTemplate, pose: FramePose, leg: Leg): number => bendIn(inUpper(c, t, solveBones(c, t, pose), leg));

/** 曲がりがこれ（度）より小さい脚は「ほぼ真っすぐ」・可動域の両側の広さの差がこれ（度）までなら、自然な側は決めない（どちらも pose-edit.ts と同じ値）。 */
const NEAR_STRAIGHT = 10;
const EVEN_LIMITS = 10;
/** 曲げる側（1 か -1）。もう曲がっていれば今の側・ほぼ真っすぐなら自然な側（可動域の広い側）。 */
export function bendSide(limits: JointLimits, leg: Leg, bend: number): 1 | -1 {
  const l = limits[leg[1]], lean = l ? Math.abs(l[1]) - Math.abs(l[0]) : 0;
  return (Math.abs(bend) < NEAR_STRAIGHT && Math.abs(lean) > EVEN_LIMITS ? lean : bend) < 0 ? -1 : 1;
}

/** p = 先の関節を置く所・turn = 先の骨の向き（度）・side = 曲げる側・near = 下の骨の角度の、続けたい値（同じ側に答えが 2 つある時に、近い方を採る）。 */
export interface LegGoal { readonly p: Vec2; readonly turn: number; readonly side: 1 | -1; readonly near: number }

const len = (v: Vec2): number => Math.hypot(v.x, v.y);
const ZERO: Vec2 = { x: 0, y: 0 };
/** 答えを探す刻み（度）。 */
const SCAN = 2;

/** f が 0 になる所（lo と hi で符号が違う）。 */
function rootIn(f: (x: number) => number, lo: number, hi: number): number {
  const down = f(lo) > 0;
  for (let i = 0; i < 48; i++) { const m = (lo + hi) / 2; if (f(m) > 0 === down) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** |f| がいちばん小さい所（lo〜hi に谷は 1 つ）。 */
function leastIn(f: (x: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 48; i++) { const m = lo + (hi - lo) / 3, n = hi - (hi - lo) / 3; if (Math.abs(f(m)) <= Math.abs(f(n))) hi = n; else lo = m; }
  return (lo + hi) / 2;
}

/**
 * 2 本の骨の式。長さと向きは、上の骨の親の座標で測る（親が縦横で違う倍率を持つと、画面の角度と骨の角度がずれるため）。
 * そこでは上の骨を回しても形が変わらないので、付け根から先までの長さは、下の骨の角度だけで決まる。
 */
export interface Limb {
  /** 真っすぐな時の、下の骨の角度（度）。 */
  readonly straight: number;
  /** 下の骨の角度が b の時の、付け根から先までの長さと、付け根から目標までの長さの差。 */
  gap(b: number): number;
  /** 下の骨の角度が b の時に、先を目標の方へ向けるのに足す、上の骨の角度（度）。 */
  turn(b: number): number;
  /** 下の骨の角度を b にして、上の骨に d 度を足した時に、先に残る外れ（上の骨の親の座標）。 */
  miss(b: number, d: number): Vec2;
}
/** at = 今の姿勢の行列（上の骨の親と、上・下・先の骨）・b0 = 今の下の骨の角度・goal = 先を置く所。 */
export function limbOf(c: RigCharacter, t: RigTemplate, at: Readonly<Record<string, Mat>>, leg: Leg, b0: number, goal: Vec2): Limb {
  const root = placeIn(c, t, at, leg[0]).p, P = at[boneDef(leg[0])!.parent!], U = at[leg[0]];
  const back = invert([P[0], P[1], P[2], P[3], 0, 0]), local = (p: Vec2): Vec2 => applyMat(back, { x: p.x - root.x, y: p.y - root.y });
  const want = local(goal), far = len(want);
  const [u, k, f] = inUpper(c, t, at, leg), arm = { x: f.x - k.x, y: f.y - k.y };
  /** 下の骨の角度を b にした時の、付け根から先まで（上の骨は回さないまま）。 */
  const reach = (b: number): Vec2 => {
    const r = ((b - b0) * Math.PI) / 180, co = Math.cos(r), si = Math.sin(r);
    return local(applyMat(U, { x: k.x + arm.x * co - arm.y * si, y: k.y + arm.x * si + arm.y * co }));
  };
  return {
    straight: b0 - bendIn([u, k, f]),
    gap: (b) => len(reach(b)) - far,
    turn: (b) => { const got = reach(b); return len(got) > 1e-9 && far > 1e-9 ? normDeg(angleOf(ZERO, want) - angleOf(ZERO, got)) : 0; },
    miss: (b, d) => {
      const got = reach(b), r = (d * Math.PI) / 180, co = Math.cos(r), si = Math.sin(r);
      return { x: got.x * co - got.y * si - want.x, y: got.x * si + got.y * co - want.y };
    },
  };
}

/** lo〜hi を SCAN 度ずつに分けた角度（0〜n 番）。 */
function steps(lo: number, hi: number): { n: number; x: (i: number) => number } {
  const n = Math.max(1, Math.ceil((hi - lo) / SCAN));
  return { n, x: (i) => lo + ((hi - lo) * i) / n };
}
/** 下の骨の角度 lo〜hi のうち、長さが目標に合う所を全部（倍率が入っていると、同じ側に 2 つある事がある）。無ければ、いちばん近い 1 つ。 */
export function bendsIn(gap: (b: number) => number, lo: number, hi: number): number[] {
  const { n, x } = steps(lo, hi), hits: number[] = [];
  let least = 0, leastGap = Infinity, prev = 0;
  for (let i = 0; i <= n; i++) {
    const g = gap(x(i));
    if (Math.abs(g) < leastGap) { leastGap = Math.abs(g); least = i; }
    if (i > 0 && prev > 0 !== g > 0) hits.push(rootIn(gap, x(i - 1), x(i)));
    prev = g;
  }
  return hits.length ? hits : [leastIn(gap, x(Math.max(0, least - 1)), x(Math.min(n, least + 1)))];
}
/** 下の骨の角度 lo〜hi のうち、外れ off（0 以上）がいちばん小さい所。 */
export function nearestIn(off: (b: number) => number, lo: number, hi: number): number {
  const { n, x } = steps(lo, hi);
  let at = 0, best = off(x(0));
  for (let i = 1; i <= n; i++) { const v = off(x(i)); if (v < best) { best = v; at = i; } }
  return leastIn(off, x(Math.max(0, at - 1)), x(Math.min(n, at + 1)));
}
/** 下の骨の角度を a から b まで回す間、長さが一方へ変わるだけか（長さの山も谷も越えない）。 */
export function sameSlope(gap: (b: number) => number, a: number, b: number): boolean {
  const { n, x } = steps(Math.min(a, b), Math.max(a, b));
  let way = 0;
  for (let i = 1; i <= n; i++) way += Math.abs(gap(x(i)) - gap(x(i - 1)));
  return way - Math.abs(gap(b) - gap(a)) < 1e-3;
}

/**
 * 姿勢 view の脚 leg を、goal に合わせる 3 本の角度。倍率・ずらしが入っていても、届く所ならぴったり合う。
 * 届かない時は、いちばん近い長さ（伸び切る所・曲げ切る所）で目標の方を向く。可動域（view の角度まで広げた物）の外へは曲げず、上の骨が端に当たる時は、その角度でいちばん近づく所まで。
 */
export function solveLeg(c: RigCharacter, t: RigTemplate, view: FramePose, leg: Leg, goal: LegGoal, limits: JointLimits): Rots {
  const [upper, lower, tip] = leg, lim = coverLimits(limits, view);
  const [a0, b0, c0] = rotsOf(view, leg), limb = limbOf(c, t, solveBones(c, t, view), leg, b0, goal.p), { straight } = limb;
  // 使える角度: 曲げる側の、真っすぐから可動域の端まで
  const [min, max] = lim[lower] ?? [-Infinity, Infinity];
  let lo = Math.max(min, goal.side < 0 ? straight - 180 : straight), hi = Math.min(max, goal.side < 0 ? straight : straight + 180);
  if (hi < lo) lo = hi = Math.min(max, Math.max(min, straight));
  let b = Number.NaN;
  for (const r of bendsIn(limb.gap, lo, hi)) if (!(Math.abs(r - goal.near) >= Math.abs(b - goal.near))) b = r;
  const [amin, amax] = lim[upper] ?? [-Infinity, Infinity];
  /** 下の骨の角度が y の時に、先を目標へ向ける上の骨の角度（可動域の中）と、残る外れ。 */
  const aim = (y: number): { a: number; off: number } => {
    const a = Math.min(amax, Math.max(amin, a0 + limb.turn(y)));
    return { a, off: len(limb.miss(y, a - a0)) };
  };
  // 上の骨が端に当たって、目標の方を向き切れない。長さだけを合わせると大きく外れるので、外れそのものがいちばん小さい所を探す
  if (aim(b).off > Math.abs(limb.gap(b)) + 0.01) b = nearestIn((y) => aim(y).off, lo, hi);
  const a = aim(b).a, [cmin, cmax] = lim[tip] ?? [-Infinity, Infinity];
  let pose = withRots(view, leg, [a, b, c0]);
  // 先の骨の向き（縦横で違う倍率が掛かっていると、骨の角度の差と画面の角度の差が違うので、合うか、可動域の端で進まなくなるまで詰める）
  for (let i = 0, last = Infinity; i < 24; i++) {
    const off = normDeg(goal.turn - placeOf(c, t, pose, tip).turn);
    if (Math.abs(off) < 1e-3 || Math.abs(off) > last - 1e-6) break;
    pose = withRots(pose, leg, [a, b, Math.min(cmax, Math.max(cmin, rotsOf(pose, leg)[2] + off))]);
    last = Math.abs(off);
  }
  return rotsOf(pose, leg);
}
