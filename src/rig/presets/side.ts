// 横向きの動き（右向き）。L = 奥・R = 手前。前へ振る = 負・後ろへ振る = 正。ひざは正・ひじは負に曲げる。
// 約束: 前腕・すね・手・足には tx・ty を打たない（関節が離れるため）。
import type { BoneTrack, RigAnimation } from '../types.ts';
import { LEG_RATIO, TAU, deg, loop, make, once, tagSpan } from './dsl.ts';
import type { Pt } from './dsl.ts';

const sin = Math.sin;
const cos = Math.cos;
const pos = (v: number): number => Math.max(0, v);
const wrap = (p: number): number => p - Math.floor(p);

/** 手前（R）の関数 fn から 2 本を作る。奥（L）は半周ずれ（符号はそのまま）。 */
function pair(prop: 'rot' | 'tx' | 'ty' | 'sx' | 'sy', parts: [string, string], dur: number, fn: (p: number) => number, n = 24): BoneTrack[] {
  return [loop(parts[1], prop, dur, fn, n), loop(parts[0], prop, dur, (p) => fn(p + 0.5), n)];
}

/** 手前の脚の「振り出し」の進み 0..1（戻りは null = 床についている間）。振り出しは位相 .75 → 1.25。 */
function swingU(p: number): number | null {
  const q = wrap(p);
  if (q >= 0.75) return (q - 0.75) / 0.5;
  if (q < 0.25) return (q + 0.25) / 0.5;
  return null;
}

interface RunSpec {
  dur: number;
  swing: number; // 太ももの振り（度）
  kneeMax: number; // 振り出しのひざの最大
  stanceFlex: number; // 着地中のひざの曲がり
  lean: number; // 胸の前傾
  armSwing: number;
  elbowBase: number;
  elbowExtra: number;
  bob: (p: number) => number; // 腰の上下（unit の比・正 = 下）
  headLevel: number;
  footK: number; // 足を床と平らに保つ強さ
}

function stepSide(id: string, s: RunSpec): RigAnimation {
  const d = s.dur;
  const thigh = (p: number): number => -s.swing * sin(TAU * p);
  const knee = (p: number): number => {
    const u = swingU(p);
    if (u !== null) return s.kneeMax * sin(Math.PI * u ** 0.75);
    const q = wrap(p);
    return s.stanceFlex * sin(Math.PI * (q - 0.25) / 0.5);
  };
  const foot = (p: number): number => -s.footK * (thigh(p) + knee(p));
  const arm = (p: number): number => s.armSwing * sin(TAU * p);
  const elbow = (p: number): number => -(s.elbowBase + s.elbowExtra * pos(-sin(TAU * p)));
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, s.bob),
    loop('hip', 'rot', d, (p) => 1.5 * sin(TAU * p)),
    loop('chest', 'rot', d, (p) => s.lean - 0.6 * s.lean * 0 - 1.5 * sin(TAU * p)),
    loop('head', 'rot', d, (p) => -s.headLevel * s.lean + 1 * sin(TAU * p + 1)),
    ...pair('rot', ['legUpperL', 'legUpperR'], d, thigh),
    ...pair('rot', ['legLowerL', 'legLowerR'], d, knee),
    ...pair('rot', ['footL', 'footR'], d, foot),
    ...pair('rot', ['armUpperL', 'armUpperR'], d, arm),
    ...pair('rot', ['armLowerL', 'armLowerR'], d, elbow),
  ];
  return make(id, id === 'side-walk' ? '歩き' : '走り', ['side'], d, true, tracks);
}

// 腰の上下: 歩きは足を開いた所で低く・まっすぐな所で高い（脚の長さの差）。走りは空中で高く・着地で低い。
const sideWalk = stepSide('side-walk', {
  dur: 0.9, swing: 24, kneeMax: 38, stanceFlex: 7, lean: 4, armSwing: 20, elbowBase: 9, elbowExtra: 20,
  bob: (p) => 0.85 * LEG_RATIO * (1 - cos(deg(24) * sin(TAU * p))) - 0.004,
  headLevel: 0.6, footK: 0.85,
});

const sideRun = stepSide('side-run', {
  dur: 0.5, swing: 42, kneeMax: 100, stanceFlex: 14, lean: 13, armSwing: 38, elbowBase: 72, elbowExtra: 14,
  bob: (p) => -0.04 + 0.05 * cos(4 * Math.PI * p),
  headLevel: 0.7, footK: 0.45,
});

// ---- ジャンプ --------------------------------------------------------------------------------

/** しゃがみ度 c・空中でたたむ度 u の点から、脚・腰のトラックを作る。 */
interface JP { f: number; c: number; u: number; ease?: 'out' | 'in' | 'linear' }
function legTracks(d: number, pts: readonly JP[]): BoneTrack[] {
  const P = (fn: (q: JP) => number): Pt[] => pts.map((q) => (q.ease ? [q.f, fn(q), q.ease] : [q.f, fn(q)]) as Pt);
  const hipTy = (q: JP) => 0.17 * q.c;
  return [
    once('hip', 'ty', d, P(hipTy)),
    once('hip', 'tx', d, P((q) => 0.13 * q.c)),
    // 手前の脚と奥の脚（奥は少しずらす）
    once('legUpperR', 'rot', d, P((q) => -35 * q.c - 38 * q.u)),
    once('legUpperL', 'rot', d, P((q) => -33 * q.c - 18 * q.u)),
    once('legLowerR', 'rot', d, P((q) => 60 * q.c + 70 * q.u)),
    once('legLowerL', 'rot', d, P((q) => 58 * q.c + 55 * q.u)),
    once('footR', 'rot', d, P((q) => -25 * q.c - 10 * q.u + 18 * q.u)),
    once('footL', 'rot', d, P((q) => -25 * q.c - 10 * q.u + 18 * q.u)),
    once('chest', 'rot', d, P((q) => 16 * q.c + 4 * q.u)),
    once('head', 'rot', d, P((q) => -9 * q.c)),
  ];
}

function sideJump(): RigAnimation {
  const d = 0.9;
  const pts: JP[] = [
    { f: 0, c: 0, u: 0 }, { f: 0.15, c: 1, u: 0 }, { f: 0.32, c: 0, u: 0, ease: 'out' }, { f: 0.5, c: 0, u: 1 },
    { f: 0.68, c: 0, u: 0.3, ease: 'in' }, { f: 0.77, c: 0.9, u: 0, ease: 'out' }, { f: 0.92, c: 0.1, u: 0 }, { f: 1, c: 0, u: 0 },
  ];
  const tracks: BoneTrack[] = [
    once('root', 'ty', d, [[0, 0], [0.15, 0], [0.32, 0, 'out'], [0.5, -0.8, 'out'], [0.68, 0, 'in'], [1, 0]]),
    ...legTracks(d, pts),
    // 腕: 後ろへ引く → 前上へ振る → 降りる
    once('armUpperR', 'rot', d, [[0, 0], [0.15, 40], [0.34, -140, 'out'], [0.5, -150], [0.68, -55], [0.8, 20, 'out'], [0.92, 5], [1, 0]]),
    once('armUpperL', 'rot', d, [[0, 0], [0.15, 36], [0.34, -125, 'out'], [0.5, -135], [0.68, -70], [0.8, 18, 'out'], [0.92, 4], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.15, 0], [0.34, -22], [0.5, -30], [0.8, -14], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.15, 0], [0.34, -20], [0.5, -26], [0.8, -12], [1, 0]]),
  ];
  return make('side-jump', 'ジャンプ', ['side'], d, false, tracks);
}

// ---- 攻撃（手前の腕）-------------------------------------------------------------------------

function sideAttack(): RigAnimation {
  const d = 0.6;
  // 進み: 0 → .4 後ろ上へ振りかぶる → .6 前へ振り下ろす → .78 余韻 → 1 基準
  const hipTx: Pt[] = [[0, 0], [0.4, -0.03], [0.6, 0.1, 'in'], [0.78, 0.08], [1, 0]];
  const hipTy: Pt[] = [[0, 0], [0.4, 0.02], [0.6, 0.05, 'in'], [0.78, 0.03], [1, 0]];
  const tracks: BoneTrack[] = [
    once('armUpperR', 'rot', d, [[0, 0], [0.4, -195, 'out'], [0.47, -198, 'linear'], [0.62, -35, 'in'], [0.78, -28], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.4, -42, 'out'], [0.47, -44], [0.62, -6, 'in'], [0.78, -12], [1, 0]]),
    once('armUpperL', 'rot', d, [[0, 0], [0.4, -60, 'out'], [0.62, 30, 'in'], [0.78, 20], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.4, -40], [0.62, -10], [1, 0]]),
    once('chest', 'rot', d, [[0, 0], [0.4, -8, 'out'], [0.47, -9], [0.62, 20, 'in'], [0.78, 14], [1, 0]]),
    once('head', 'rot', d, [[0, 0], [0.4, 5], [0.62, -8], [1, 0]]),
    once('hip', 'tx', d, hipTx),
    once('hip', 'ty', d, hipTy),
    // 脚: 腰が前へ出た分、足は床に残す。手前の脚を踏み出して曲げ、奥の脚は後ろへ伸ばす
    once('legUpperR', 'rot', d, [[0, 0], [0.4, 3], [0.62, -22, 'in'], [0.78, -16], [1, 0]]),
    once('legLowerR', 'rot', d, [[0, 0], [0.4, 6], [0.62, 36, 'in'], [0.78, 26], [1, 0]]),
    once('footR', 'rot', d, [[0, 0], [0.4, -4], [0.62, -14], [0.78, -10], [1, 0]]),
    once('legUpperL', 'rot', d, [[0, 0], [0.4, 6], [0.62, 28, 'in'], [0.78, 20], [1, 0]]),
    once('legLowerL', 'rot', d, [[0, 0], [0.4, 8], [0.62, 6, 'in'], [0.78, 6], [1, 0]]),
    once('footL', 'rot', d, [[0, 0], [0.4, -4], [0.62, -18], [0.78, -12], [1, 0]]),
  ];
  return make('side-attack', '攻撃', ['side'], d, false, tracks);
}

// ---- 被ダメージ ------------------------------------------------------------------------------

function sideHit(): RigAnimation {
  const d = 0.5;
  const tracks: BoneTrack[] = [
    once('hip', 'tx', d, [[0, 0], [0.18, -0.09, 'out'], [0.5, -0.07], [1, 0]]),
    once('hip', 'ty', d, [[0, 0], [0.18, 0.02], [0.5, 0.012], [1, 0]]),
    once('hip', 'rot', d, [[0, 0], [0.18, -3, 'out'], [1, 0]]),
    once('chest', 'rot', d, [[0, 0], [0.18, -17, 'out'], [0.5, -10], [1, 0]]),
    once('head', 'rot', d, [[0, 0], [0.18, -24, 'out'], [0.5, -13], [1, 0]]),
    once('armUpperR', 'rot', d, [[0, 0], [0.18, -34, 'out'], [0.5, -20], [1, 0]]),
    once('armUpperL', 'rot', d, [[0, 0], [0.18, -20, 'out'], [0.5, -10], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.18, -20], [0.5, -10], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.18, -16], [0.5, -8], [1, 0]]),
    once('legUpperR', 'rot', d, [[0, 0], [0.18, 12, 'out'], [0.5, 8], [1, 0]]),
    once('legUpperL', 'rot', d, [[0, 0], [0.18, -6, 'out'], [0.5, -4], [1, 0]]),
    once('legLowerR', 'rot', d, [[0, 0], [0.18, 14], [0.5, 8], [1, 0]]),
    once('legLowerL', 'rot', d, [[0, 0], [0.18, 12], [0.5, 8], [1, 0]]),
    once('footR', 'rot', d, [[0, 0], [0.18, -20], [0.5, -10], [1, 0]]),
    once('footL', 'rot', d, [[0, 0], [0.18, -4], [0.5, -2], [1, 0]]),
  ];
  return make('side-hit', '被ダメージ', ['side'], d, false, tracks,
    [tagSpan('eyeL', d, 'closed', 0.03, 0.8), tagSpan('eyeR', d, 'closed', 0.03, 0.8)]);
}

export const SIDE_PRESETS: readonly RigAnimation[] = [sideWalk, sideRun, sideJump(), sideAttack(), sideHit()];
