// 横向き（右向き）の演技・感情・バトル・動物のしぐさ。手は「肩から見てどこに置くか」、足は「地面のどこに置くか」で書く。
// L = 奥・R = 手前。前 = x の正・下 = y の正（どちらも腰 → 首の長さの比）。耳・下あご・しっぽは、絵が無ければ何も起きない。
import type { BoneTrack, RigAnimation, SlotTrack } from '../types.ts';
import { REST, TAU, Z_FRONT, both, loop, make, mouthFlap, posed, reachSide, stand, tagAlways, zAt } from './dsl.ts';
import type { MakeOpts, PoseKey, PoseSpec } from './dsl.ts';

const sin = Math.sin;
const cos = Math.cos;

type XY = readonly [number, number];
interface Leg { x?: number; up?: number; pitch?: number; keep?: number }
/** 横向きの人の 1 コマ。書かない物は基準のまま（脚は床に置いたまま・腕は体の脇）。 */
export interface Man {
  x?: number; y?: number; rot?: number; chest?: number; neck?: number; head?: number; headY?: number; jaw?: number;
  /** 手前・奥の手首の位置（肩から前・下）。胸や腰の傾きに左右されない。 */
  hand?: XY; handFar?: XY; wrist?: number; wristFar?: number;
  leg?: Leg; legFar?: Leg;
  tail?: readonly [number, number, number]; ear?: number;
}
const norm = (v: number): number => ((v + 540) % 360) - 180;
/** 腕は真上より後ろへ回り込むときも、前から上がる向き（負）の続きにする。 */
const armAngle = (v: number): number => { const n = norm(v); return n > 130 ? n - 360 : n; };

export function man(s: Man): PoseSpec {
  const body = (s.rot ?? 0) + (s.chest ?? 0);
  const arm = (side: 'L' | 'R', at: XY | undefined): PoseSpec => {
    if (!at) return { ['armUpper' + side]: -body, ['armLower' + side]: 0 }; // 体が傾いても真下へ垂らす
    const r = reachSide(side, at[0], at[1]);
    return { ...r, ['armUpper' + side]: armAngle((r['armUpper' + side] as number) - body) };
  };
  const at = { tx: s.x ?? 0, ty: s.y ?? 0, rot: s.rot ?? 0 };
  // 腰が動いていなければ、立っている脚は基準のまま（素体ごとの脚の形を崩さない）
  const still = at.tx === 0 && at.ty === 0 && at.rot === 0;
  const leg = (side: 'L' | 'R', l: Leg | undefined): PoseSpec => (still && !l ? { ['legUpper' + side]: 0, ['legLower' + side]: 0, ['foot' + side]: 0 } : stand(side, { ...at, ...l }));
  return {
    hip: { tx: at.tx, ty: at.ty, rot: at.rot }, chest: s.chest ?? 0, neck: s.neck ?? 0, head: { rot: s.head ?? 0, ty: s.headY ?? 0 }, jaw: s.jaw ?? 0,
    ...arm('R', s.hand), ...arm('L', s.handFar), handR: s.wrist ?? 0, handL: s.wristFar ?? 0,
    ...leg('R', s.leg), ...leg('L', s.legFar),
    tail: s.tail?.[0] ?? 0, tailMid: s.tail?.[1] ?? 0, tailTip: s.tail?.[2] ?? 0, ...both({ ear: s.ear ?? 0 }),
  };
}

type MK = readonly [number, Man] | readonly [number, Man, 'in' | 'out' | 'linear'];
const seq = (d: number, isLoop: boolean, keys: readonly MK[]): BoneTrack[] =>
  posed(d, isLoop, keys.map(([t, s, e]) => { const p = Object.keys(s).length ? man(s) : REST; return (e ? [t, p, e] : [t, p]) as PoseKey; }));
const cycle = (d: number, n: number, f: (p: number) => Man): BoneTrack[] =>
  posed(d, true, Array.from({ length: n }, (_, i) => [(d * i) / n, man(f(i / n)), 'linear'] as PoseKey));
const at = (s: Man, o: Man): Man => ({ ...s, ...o });
const root = (d: number, isLoop: boolean, keys: readonly PoseKey[]): BoneTrack[] => posed(d, isLoop, keys);
/** 腕を足した 1 コマの後に、別に作ったトラックで置き換える（同じ骨・同じ項目は後の物が勝つ）。 */
const over = (a: readonly BoneTrack[], b: readonly BoneTrack[]): BoneTrack[] => {
  const k = new Set(b.map((x) => `${x.bone}.${x.prop}`));
  return [...a.filter((x) => !k.has(`${x.bone}.${x.prop}`)), ...b];
};

const wave = (p: number, amp: number, base = 0, n = 1): [number, number, number] =>
  [base + amp * sin(TAU * n * p), amp * 0.7 * sin(TAU * n * p - 1), amp * 0.8 * sin(TAU * n * p - 2)];
const eyes = (tags: readonly (readonly [number, 'closed' | null])[]): SlotTrack[] =>
  ['eyeL', 'eyeR'].map((slot) => ({ slot, tags: tags.map(([t, tag]) => ({ t, tag })) }));
const shut = (): SlotTrack[] => [tagAlways('eyeL', 'closed'), tagAlways('eyeR', 'closed')];
const mouth = (tags: readonly (readonly [number, 'open' | null])[]): SlotTrack => ({ slot: 'mouth', tags: tags.map(([t, tag]) => ({ t, tag })) });
/** 手前の手を顔の前へ・奥の手を顔の前へ。 */
const front = (...slots: string[]): SlotTrack[] => slots.map((s) => zAt(s, [[0, Z_FRONT]]));

const def = (id: string, name: string, d: number, isLoop: boolean, tracks: BoneTrack[], slots: SlotTrack[], o: MakeOpts): RigAnimation =>
  make('side-' + id, name, ['side'], d, isLoop, tracks, slots, o);
const ACT: MakeOpts = { group: 'act', lock: true };
const EMO: MakeOpts = { group: 'emotion', lock: true };
const BAT: MakeOpts = { group: 'battle', lock: true };
const AIR: MakeOpts = { group: 'battle' };
const ANI: MakeOpts = { group: 'animal', lock: true };

// ---- 演技 -------------------------------------------------------------------------------------

function talk(): RigAnimation {
  const d = 2.8;
  const m = mouthFlap('side', d, [0.12, 0.26, 0.38, 0.5, 0.6, 0.82, 1.12, 1.24, 1.36, 1.5, 1.62, 1.72, 1.86, 2.1]);
  const body = seq(d, true, [
    [0, { hand: [0.42, 0.72], wrist: -6, head: 0, tail: [4, 0, 0] }],
    [0.35, { hand: [0.62, 0.48], wrist: -26, chest: 1.5, head: 3, tail: [12, 4, 0], ear: 4 }, 'out'],
    [0.7, { hand: [0.72, 0.52], wrist: 14, chest: 2.5, head: -3, tail: [8, 4, 4] }],
    [1.05, { hand: [0.6, 0.44], wrist: -24, chest: 1.5, head: 2, tail: [0, 0, 2], ear: -4 }],
    [1.45, { hand: [0.74, 0.5], wrist: 16, chest: 2.5, head: -2, tail: [10, 2, 0] }, 'out'],
    [1.9, { hand: [0.58, 0.56], wrist: -10, chest: 1, head: 4, tail: [6, 4, 4], ear: 4 }],
    [2.35, { hand: [0.42, 0.74], wrist: -4, chest: -0.5, head: -1, tail: [2, 0, 2] }],
  ]);
  return def('talk', '話す', d, true, over(body, m.tracks), m.slotTracks, ACT);
}

function nod(): RigAnimation {
  const d = 0.9;
  return def('nod', 'うなずく', d, false, seq(d, false, [[0, {}], [0.16, { neck: 6, head: 13, ear: -8 }, 'out'], [0.32, { neck: -1, head: -4, ear: 4 }], [0.5, { neck: 5, head: 10, ear: -6 }, 'out'], [0.76, {}]]), [], ACT);
}

function point(): RigAnimation {
  const d = 1.6;
  const p: Man = { hand: [1.11, -0.04], wrist: 2, chest: 5, head: -4, x: 0.05, y: 0.01, handFar: [-0.12, 1.0], ear: 8, tail: [16, 6, 4], legFar: { x: -0.05 } };
  return def('point', '指さす', d, false, seq(d, false, [
    [0, {}], [0.18, { hand: [0.24, 0.5], wrist: -20, chest: -5, head: 3, x: -0.03 }, 'out'], [0.36, p, 'in'], [0.44, at(p, { hand: [1.05, -0.02], chest: 4 }), 'out'], [1.05, at(p, { chest: 4.5 })], [1.4, {}],
  ]), [], ACT);
}

function think(): RigAnimation {
  const d = 3;
  const b: Man = { hand: [0.44, -0.18], wrist: -24, handFar: [0.34, 0.52], wristFar: -10, chest: 3, neck: 4, head: 5 };
  return def('think', '考える', d, true, seq(d, true, [
    [0, at(b, { ear: 0, tail: [2, 0, 0] })], [0.8, at(b, { head: 8, neck: 5, ear: -5, tail: [8, 4, 2] })], [1.5, at(b, { head: 2, neck: 2, ear: 6, tail: [2, 2, 4], hand: [0.45, -0.16] })], [2.3, at(b, { head: 6, ear: -2, tail: [-3, 0, 2] })],
  ]), [...front('handR'), ...eyes([[0, null], [0.5, 'closed'], [1.2, null]])], ACT);
}

function bow(): RigAnimation {
  const d = 1.9;
  const low: Man = { rot: 24, chest: 26, neck: 8, head: 10, x: -0.16, y: 0.02, hand: [0.1, 1.06], handFar: [0.08, 1.06], ear: -26, tail: [-14, -4, -4] };
  return def('bow', 'お辞儀', d, false, seq(d, false, [[0, {}], [0.14, { chest: -3, head: -4 }], [0.62, low, 'out'], [1.05, at(low, { rot: 25 })], [1.6, {}]]),
    eyes([[0.4, 'closed'], [1.3, null]]), ACT);
}

function waveHand(): RigAnimation {
  const d = 1.2;
  return def('wave', '手を振る', d, true, cycle(d, 24, (p) => ({
    hand: [0.8 + 0.12 * sin(TAU * 2 * p), -0.56 + 0.05 * cos(TAU * 4 * p)], wrist: 16 * sin(TAU * 2 * p - 0.6), chest: -2, head: -4 + 3 * sin(TAU * p), y: 0.006 - 0.006 * cos(TAU * 2 * p), tail: wave(p, 13, 12, 2), ear: 6 + 3 * sin(TAU * 2 * p),
  })), front('armLowerR', 'handR'), ACT);
}

function look(): RigAnimation {
  const d = 3;
  return def('look', '見回す', d, true, seq(d, true, [
    [0, { neck: 0, head: 0 }], [0.45, { neck: -10, head: -9, chest: -3, ear: 8, tail: [8, 4, 0] }, 'out'], [1.15, { neck: -10, head: -8, chest: -3, ear: 9, tail: [10, 4, 2] }],
    [1.6, { neck: 9, head: 9, chest: 5, x: 0.03, ear: -4, tail: [2, 0, 2], hand: [0.5, -0.56], wrist: -70 }, 'out'], [2.4, { neck: 9, head: 7, chest: 5, x: 0.03, ear: -2, tail: [0, 2, 2], hand: [0.5, -0.56], wrist: -70 }], [2.8, { neck: 0, head: 0 }],
  ]), [...front('handR'), ...eyes([[0, null], [1.34, 'closed'], [1.46, null]])], ACT);
}

function pickUp(): RigAnimation {
  const d = 1.8;
  const low: Man = { x: -0.1, y: 0.62, rot: 14, chest: 30, neck: -8, head: 4, hand: [0.42, 0.9], handFar: [0.2, 0.62], leg: { x: 0.08 }, legFar: { x: -0.16, pitch: 30, up: 0.03 }, ear: -8, tail: [18, 6, 0] };
  const hold: Man = { hand: [0.6, 0.36], wrist: -24, head: 8, neck: 4, chest: 1, ear: 6, tail: [10, 4, 2] };
  return def('pick-up', '拾う', d, false, seq(d, false, [[0, {}], [0.45, low, 'out'], [0.68, at(low, { hand: [0.44, 0.94] })], [1.08, hold, 'out'], [1.4, at(hold, { head: 6 })], [1.7, {}]]), [], ACT);
}

export const SEAT: Man = {
  x: -0.12, y: 0.6, rot: -3, chest: 6, neck: 0, head: -2, hand: [0.5, 0.62], handFar: [0.52, 0.6], wrist: -16, wristFar: -16,
  leg: { x: 0.46 }, legFar: { x: 0.56 }, tail: [24, 4, 4],
};
function sit(): RigAnimation {
  const d = 3;
  return def('sit', 'いすに座る', d, true, cycle(d, 12, (p) => at(SEAT, {
    chest: 6 + 1 * sin(TAU * p), head: -2 + 2 * sin(TAU * p + 1), tail: wave(p, 6, 24), ear: 3 * sin(TAU * p + 2),
  })), [], ACT);
}
function sitFloor(): RigAnimation {
  const d = 3.2;
  // 体育座り: 腰を床へ・ひざを立てて両手で抱える
  return def('sit-floor', '床に座る', d, true, cycle(d, 12, (p) => ({
    x: -0.34, y: 1.1, rot: -4, chest: 14 + 1.2 * sin(TAU * p), neck: 2, head: 2 + 2 * sin(TAU * p + 1), hand: [0.66, 0.44], handFar: [0.68, 0.42], leg: { x: 0.24 }, legFar: { x: 0.3 }, tail: [36, 10, 4 + 4 * sin(TAU * p)], ear: -4 + 3 * sin(TAU * p + 2),
  })), [], ACT);
}

// ---- 感情 -------------------------------------------------------------------------------------

function joy(): RigAnimation {
  const d = 1.0;
  const tracks = [
    ...cycle(d, 24, (p) => {
      const u = Math.max(0, sin(TAU * 2 * p)); const s = Math.max(0, -sin(TAU * 2 * p));
      return {
        y: 0.12 * s, x: 0.02 * s, chest: -5 + 5 * s, head: -8 + 6 * s, jaw: 11, hand: [0.62 + 0.1 * s, -0.8 + 0.5 * s], handFar: [0.78 + 0.05 * s, -0.7 + 0.45 * s],
        leg: { up: 0.22 * u, x: -0.12 * u, pitch: 34 * u }, legFar: { up: 0.12 * u, x: 0.04 * u, pitch: 24 * u }, tail: wave(p, 24, 26, 4), ear: 8 - 16 * s,
      };
    }),
    ...root(d, true, Array.from({ length: 24 }, (_, i) => [(d * i) / 24, { root: { ty: -0.24 * Math.max(0, sin((TAU * 2 * i) / 24)) } }, 'linear'] as PoseKey)),
  ];
  return def('joy', '喜ぶ', d, true, tracks, [tagAlways('mouth', 'open'), ...front('armLowerR', 'handR')], { group: 'emotion' });
}

function laugh(): RigAnimation {
  const d = 1.2;
  return def('laugh', '笑う', d, true, cycle(d, 48, (p) => ({
    y: 0.03 + 0.012 * sin(TAU * 4 * p), chest: -7 + 2.5 * sin(TAU * 4 * p) + 2 * sin(TAU * p), neck: -4, head: -10 + 4 * sin(TAU * 4 * p + 0.8), jaw: 13 + 3 * sin(TAU * 4 * p),
    hand: [0.34, 0.58], wrist: -30, handFar: [0.3, 0.66], wristFar: -30, tail: wave(p, 14, 18, 2), ear: 6 * sin(TAU * 4 * p),
  })), [tagAlways('mouth', 'open'), ...shut()], EMO);
}

function angry(): RigAnimation {
  const d = 1;
  return def('angry', '怒る', d, true, cycle(d, 48, (p) => ({
    y: 0.05, x: 0.03 + 0.006 * sin(TAU * 8 * p), chest: 9 + 1 * sin(TAU * p), neck: 5, head: -5 + 1.2 * sin(TAU * 8 * p + 1), jaw: 5 + 2 * sin(TAU * 8 * p),
    hand: [0.12, 0.74 + 0.02 * sin(TAU * p)], handFar: [0.2, 0.72], wrist: -10, wristFar: -10, leg: { x: 0.12 }, legFar: { x: -0.12 }, tail: [32 + 4 * sin(TAU * 3 * p), 12, 8], ear: -34 + 2 * sin(TAU * p),
  })), [], EMO);
}

function sad(): RigAnimation {
  const d = 3;
  return def('sad', '落ち込む', d, true, cycle(d, 12, (p) => ({
    y: 0.04 + 0.012 * sin(TAU * p), x: -0.02, chest: 15 + 1.5 * sin(TAU * p), neck: 14, head: 15 + 2 * sin(TAU * p + 0.6), hand: [0.2, 1.04], handFar: [0.18, 1.04], tail: [-28, -14 + 3 * sin(TAU * p), -14], ear: -30 + 3 * sin(TAU * p),
  })), eyes([[0, null], [1, 'closed'], [1.4, null]]), EMO);
}

function cry(): RigAnimation {
  const d = 1.4;
  return def('cry', '泣く', d, true, cycle(d, 48, (p) => ({
    y: 0.05 + 0.006 * sin(TAU * 8 * p), chest: 16 + 1.8 * sin(TAU * 8 * p), neck: 8, head: 14 + 1.5 * sin(TAU * 8 * p + 1), hand: [0.36, -0.42], handFar: [0.4, -0.44], wrist: -30, wristFar: -30, tail: [-30, -12, -10], ear: -34 + 2 * sin(TAU * 4 * p),
  })), [...shut(), ...front('armLowerR', 'handR', 'handL')], EMO);
}

function surprise(): RigAnimation {
  const d = 1.2;
  const pop: Man = { x: -0.06, y: -0.02, chest: -10, neck: -4, head: -5, jaw: 14, hand: [0.46, -0.12], handFar: [0.54, -0.1], wrist: -40, wristFar: -40, leg: { up: 0.05, x: -0.06, pitch: 20 }, legFar: { up: 0.05, x: 0.04, pitch: 20 }, ear: 14, tail: [44, 10, 8] };
  const stay: Man = { x: -0.09, y: 0.03, chest: -8, neck: -4, head: -3, jaw: 12, hand: [0.46, 0.0], handFar: [0.54, 0.02], wrist: -40, wristFar: -40, leg: { x: -0.14 }, ear: 12, tail: [36, 10, 8] };
  return def('surprise', '驚く', d, false, [
    ...seq(d, false, [[0, {}], [0.08, { y: 0.06, chest: 3 }], [0.2, pop, 'out'], [0.32, stay, 'in'], [0.8, at(stay, { chest: -6 })], [1.05, {}]]),
    ...root(d, false, [[0, {}], [0.08, { root: { ty: 0 } }], [0.2, { root: { ty: -0.12 } }, 'out'], [0.32, { root: { ty: 0 } }, 'in']]),
  ], [mouth([[0.12, 'open'], [0.9, null]]), ...front('handR')], { group: 'emotion' });
}

function scared(): RigAnimation {
  const d = 1.2;
  return def('scared', 'おびえる', d, true, cycle(d, 48, (p) => ({
    x: -0.08 + 0.007 * sin(TAU * 12 * p), y: 0.17 + 0.006 * sin(TAU * p), chest: -2, neck: 8, head: 4 + 1.4 * sin(TAU * 12 * p), hand: [0.4, 0.1], handFar: [0.46, 0.06], wrist: -40, wristFar: -40, leg: { x: -0.06 }, legFar: { x: 0.06 },
    tail: [-50, -34, -34 + 3 * sin(TAU * 6 * p)], ear: -40 + 2 * sin(TAU * 6 * p),
  })), [], EMO);
}

// ---- バトル -----------------------------------------------------------------------------------

/** 構え: 手前の足を前へ・こぶしをあごの前へ。 */
export const READY: Man = { y: 0.12, x: 0.0, chest: 6, head: -5, hand: [0.36, 0.02], handFar: [0.56, -0.02], wrist: -16, wristFar: -16, leg: { x: -0.22, pitch: 8 }, legFar: { x: 0.24 }, ear: -8, tail: [18, 6, 4] };

function stance(): RigAnimation {
  const d = 0.9;
  return def('stance', '構え', d, true, cycle(d, 24, (p) => at(READY, {
    y: 0.12 + 0.025 * sin(TAU * 2 * p), x: 0.02 * sin(TAU * p), chest: 6 + 1.5 * sin(TAU * 2 * p + 0.5), hand: [0.36, 0.02 + 0.025 * sin(TAU * 2 * p + 1)], handFar: [0.56, -0.02 + 0.025 * sin(TAU * 2 * p + 1.6)], tail: wave(p, 9, 18), ear: -8 + 3 * sin(TAU * p),
  })), front('handR', 'handL').slice(0, 1), BAT);
}

function punch(): RigAnimation {
  const d = 0.9;
  // 奥の手の速い突き → 手前の手の強い突き
  const jab = at(READY, { x: 0.08, chest: 10, handFar: [1.09, -0.06], wristFar: 0, hand: [0.3, 0.02], legFar: { x: 0.3 }, ear: -18 });
  const load = at(READY, { x: -0.03, chest: -7, hand: [0.05, 0.24], handFar: [0.5, 0.0], ear: -14, tail: [26, 8, 6] });
  const big = at(READY, { x: 0.2, y: 0.15, chest: 20, head: -14, hand: [1.1, -0.04], wrist: 0, handFar: [0.16, 0.2], leg: { x: -0.26, pitch: 34, up: 0.02 }, legFar: { x: 0.36 }, ear: -30, tail: [-6, -8, -10], jaw: 8 });
  return def('punch', 'パンチ', d, false, seq(d, false, [
    [0, {}], [0.12, READY, 'out'], [0.2, jab, 'in'], [0.25, jab], [0.38, load, 'out'], [0.43, load], [0.5, big, 'in'], [0.6, at(big, { x: 0.19, chest: 18 })], [0.85, {}],
  ]), [mouth([[0.44, 'open'], [0.62, null]]), ...['armUpperR', 'armLowerR', 'handR'].map((s) => zAt(s, [[0, 0], [0.4, Z_FRONT], [0.7, 0]]))], BAT);
}

function kick(): RigAnimation {
  const d = 0.9;
  const up: Man = { y: -0.0, x: -0.05, rot: -8, chest: -4, head: 8, hand: [0.3, 0.1], handFar: [0.5, 0.1], leg: { x: 0.2, up: 0.62, pitch: 30, keep: 0.4 }, legFar: { x: -0.02 }, ear: -14, tail: [14, 4, 0] };
  const hitK: Man = { y: 0.02, x: -0.02, rot: -30, chest: -10, neck: 12, head: 16, jaw: 10, hand: [-0.34, 0.92], handFar: [0.55, 0.5], leg: { x: 1.2, up: 1.05, pitch: -18, keep: 0 }, legFar: { x: -0.02 }, ear: -30, tail: [4, -6, -8] };
  return def('kick', 'キック', d, false, seq(d, false, [
    [0, {}], [0.14, at(READY, { x: 0.06, chest: 12 }), 'out'], [0.32, up, 'out'], [0.42, hitK, 'in'], [0.52, at(hitK, { rot: -29 })], [0.66, at(up, { rot: -4 }), 'out'], [0.86, {}],
  ]), [mouth([[0.36, 'open'], [0.56, null]])], BAT);
}

function guard(): RigAnimation {
  const d = 1;
  return def('guard', 'ガード', d, true, cycle(d, 16, (p) => ({
    x: -0.06, y: 0.16 + 0.008 * sin(TAU * p), chest: 8 + 1 * sin(TAU * p + 0.5), neck: 4, head: 4, hand: [0.42, -0.3], handFar: [0.5, -0.26], wrist: -10, wristFar: -10, leg: { x: -0.24, pitch: 10 }, legFar: { x: 0.2 }, ear: -26 + 2 * sin(TAU * p), tail: [10 + 3 * sin(TAU * p), 4, 2],
  })), front('armLowerR', 'handR'), BAT);
}

function dodge(): RigAnimation {
  const d = 0.8;
  const back: Man = { x: -0.24, y: 0.16, rot: -10, chest: -14, neck: 8, head: 10, hand: [0.34, 0.12], handFar: [0.5, 0.1], leg: { x: -0.34 }, legFar: { x: 0.08, pitch: -10, up: 0.02 }, ear: 6, tail: [28, 12, 10] };
  return def('dodge', 'かわす', d, false, [
    ...seq(d, false, [[0, {}], [0.08, { y: 0.1, x: 0.03, chest: 6 }, 'out'], [0.22, back, 'out'], [0.42, at(back, { rot: -9 })], [0.72, {}]]),
    ...root(d, false, [[0, {}], [0.08, { root: { tx: 0 } }], [0.22, { root: { tx: -0.32 } }, 'out'], [0.42, { root: { tx: -0.34 } }], [0.72, {}]]),
  ], [], BAT);
}

export const AIM: Man = { y: 0.07, x: -0.02, chest: 2, head: 3, hand: [1.11, 0.0], handFar: [1.06, 0.1], wrist: 2, wristFar: -6, leg: { x: -0.2, pitch: 6 }, legFar: { x: 0.16 }, ear: -10, tail: [12, 4, 2] };
function aim(): RigAnimation {
  const d = 2;
  return def('aim', 'ねらう', d, true, cycle(d, 12, (p) => at(AIM, { hand: [1.11, 0.01 * sin(TAU * p)], handFar: [1.06, 0.1 + 0.01 * sin(TAU * p)], chest: 2 + 0.6 * sin(TAU * p + 1), tail: wave(p, 4, 12) })), [], BAT);
}
function shoot(): RigAnimation {
  const d = 0.5;
  const kickB = at(AIM, { x: -0.09, chest: -7, head: 0, hand: [1.0, -0.32], handFar: [0.94, -0.2], wrist: -20, ear: -26, tail: [24, 10, 8] });
  return def('shoot', '撃つ', d, true, seq(d, true, [[0, AIM], [0.05, kickB, 'out'], [0.14, at(AIM, { x: -0.06, chest: -3, hand: [1.08, -0.12], handFar: [1.02, 0.0], wrist: -4 })], [0.36, AIM]]), eyes([[0, null], [0.03, 'closed'], [0.16, null]]), BAT);
}

function charge(): RigAnimation {
  const d = 1;
  return def('charge', '力をためる', d, true, cycle(d, 48, (p) => ({
    x: -0.04 + 0.006 * sin(TAU * 10 * p), y: 0.24 + 0.01 * sin(TAU * p), chest: 12, neck: 0, head: -10 + 1 * sin(TAU * 10 * p), jaw: 8, hand: [-0.12, 0.62 + 0.01 * sin(TAU * 10 * p)], handFar: [0.1, 0.62], wrist: -20, wristFar: -20, leg: { x: -0.26 }, legFar: { x: 0.26 },
    tail: [34 + 5 * sin(TAU * 5 * p), 14, 12], ear: -26 + 3 * sin(TAU * 5 * p),
  })), [tagAlways('mouth', 'open')], BAT);
}
function blast(): RigAnimation {
  const d = 1.2;
  const draw: Man = { x: -0.12, y: 0.22, chest: -8, head: 6, hand: [-0.06, 0.66], handFar: [0.14, 0.62], wrist: -30, wristFar: -30, leg: { x: -0.24 }, legFar: { x: 0.22 }, ear: -14, tail: [22, 8, 4] };
  const out: Man = { x: 0.18, y: 0.18, chest: 14, head: -8, jaw: 12, hand: [1.09, 0.08], handFar: [1.1, -0.06], wrist: -58, wristFar: -58, leg: { x: -0.3, pitch: 14 }, legFar: { x: 0.36 }, ear: -34, tail: [-4, -8, -8] };
  return def('blast', '力を放つ', d, false, seq(d, false, [[0, {}], [0.3, draw, 'out'], [0.5, at(draw, { x: -0.14, chest: -10 })], [0.6, out, 'in'], [0.68, at(out, { x: 0.15, chest: 11 })], [0.95, at(out, { x: 0.16, chest: 12 })], [1.16, {}]]), [mouth([[0.52, 'open'], [1.0, null]])], BAT);
}

function victory(): RigAnimation {
  const d = 1.4;
  return def('victory', '勝利', d, true, cycle(d, 28, (p) => ({
    y: 0.02 + 0.02 * Math.max(0, sin(TAU * 2 * p)), chest: -7, head: -9 + 2 * sin(TAU * p), jaw: 10, hand: [0.66, -0.86 + 0.14 * Math.max(0, sin(TAU * 2 * p))], handFar: [-0.02, 0.62], wristFar: -30, wrist: -6, leg: { x: -0.08 }, legFar: { x: 0.1 }, tail: wave(p, 18, 24, 2), ear: 8 + 4 * sin(TAU * 2 * p),
  })), [tagAlways('mouth', 'open'), ...front('armLowerR', 'handR')], BAT);
}

function knockback(): RigAnimation {
  const d = 1.3;
  const fly: Man = { rot: -46, chest: 14, neck: 12, head: 14, jaw: 12, hand: [0.8, 0.02], handFar: [0.86, -0.1], leg: { x: 0.62, up: 0.66, keep: 0, pitch: 10 }, legFar: { x: 0.78, up: 0.6, keep: 0, pitch: 10 }, ear: -30, tail: [36, 10, 10] };
  const flat: Man = { rot: -84, y: 0.98, chest: -5, neck: -4, head: -10, hand: [0.8, 0.02], handFar: [-0.86, 0.02], leg: { x: 1.1, up: 0.06, keep: 0 }, legFar: { x: 0.94, up: 0.05, keep: 0 }, ear: -22, tail: [-76, -8, -12] };
  return def('knockback', '吹き飛ぶ', d, false, [
    ...seq(d, false, [[0, {}], [0.08, { x: -0.1, chest: -14, neck: -12, head: -16, hand: [0.4, 0.5], handFar: [0.5, 0.5] }, 'out'], [0.3, fly], [0.62, at(flat, { y: 0.95 }), 'in'], [0.74, at(flat, { chest: 6, head: 6, leg: { x: 1.02, up: 0.2, keep: 0 }, legFar: { x: 0.9, up: 0.16, keep: 0 } }), 'out'], [0.92, flat, 'in']]),
    ...root(d, false, [[0, {}], [0.08, { root: { tx: 0, ty: 0 } }], [0.32, { root: { tx: -0.3, ty: -0.42 } }, 'out'], [0.62, { root: { tx: -0.52, ty: 0 } }, 'in'], [0.92, { root: { tx: -0.6, ty: 0 } }, 'out']]),
  ], [...eyes([[0.04, 'closed'], [0.3, null], [0.62, 'closed']]), mouth([[0.04, 'open'], [0.7, null]])], AIR);
}

function getUp(): RigAnimation {
  const d = 1.8;
  const flat: Man = { rot: -84, y: 0.98, chest: -5, neck: -4, head: -10, hand: [0.8, 0.02], handFar: [-0.86, 0.02], leg: { x: 1.1, up: 0.06, keep: 0 }, legFar: { x: 0.94, up: 0.05, keep: 0 }, ear: -22, tail: [-76, -8, -12] };
  const sitU: Man = { rot: -26, y: 1.08, x: -0.1, chest: 18, neck: 6, head: 8, hand: [-0.36, 0.86], handFar: [0.4, 0.7], leg: { x: 0.5 }, legFar: { x: 0.9, up: 0.04, keep: 0 }, ear: -10, tail: [36, 8, 6] };
  const kneel: Man = { rot: 8, y: 0.66, x: 0.1, chest: 22, neck: 0, head: -4, hand: [0.5, 0.62], handFar: [0.3, 0.9], leg: { x: 0.36 }, legFar: { x: -0.36, up: 0.02, pitch: 46 }, ear: -8, tail: [10, 4, 2] };
  return def('get-up', '起き上がる', d, false, seq(d, false, [[0, flat], [0.2, flat], [0.7, sitU, 'out'], [0.85, sitU], [1.25, kneel], [1.7, {}]]), eyes([[0, 'closed'], [0.4, null]]), BAT);
}

// ---- 動物のしぐさ ------------------------------------------------------------------------------

function tailWag(): RigAnimation {
  const d = 1.2;
  const tracks = cycle(d, 48, (p) => ({
    rot: 1.5 * sin(TAU * 4 * p), y: 0.004, chest: -2 - 1.5 * sin(TAU * 4 * p), head: -4 + 3 * sin(TAU * p), jaw: 8, hand: [0.2, 0.98], handFar: [0.2, 0.98], wrist: 12, wristFar: 12, tail: wave(p, 28, 22, 4), ear: 6 + 3 * sin(TAU * 2 * p),
  }));
  return def('tail-wag', 'しっぽを振る', d, true, tracks, [tagAlways('mouth', 'open')], ANI);
}

function howl(): RigAnimation {
  const d = 2.4;
  const up: Man = { chest: -13, neck: -14, head: -26, jaw: 15, hand: [0.36, -0.4], handFar: [0.42, -0.4], wrist: -30, wristFar: -30, ear: -30, tail: [18, 6, 4] };
  return def('howl', '遠ぼえ', d, false, seq(d, false, [[0, {}], [0.36, { chest: 9, neck: 4, head: 10, hand: [0.36, 0.5], handFar: [0.4, 0.5] }], [0.78, up, 'out'], [1.1, at(up, { head: -29, jaw: 17 })], [1.6, up], [2.1, {}]]),
    [mouth([[0.64, 'open'], [1.72, null]]), ...eyes([[0.6, 'closed'], [1.8, null]]), ...['armLowerR', 'handR'].map((s) => zAt(s, [[0, 0], [0.6, Z_FRONT], [1.8, 0]]))], ANI);
}

function sniff(): RigAnimation {
  const d = 1.6;
  return def('sniff', 'においをかぐ', d, true, over(cycle(d, 24, (p) => ({
    x: 0.03, y: 0.02, chest: 11 + 2 * sin(TAU * p), neck: 10, head: -8 + 5 * sin(TAU * p + 0.8), hand: [-0.08, 1.0], handFar: [-0.06, 1.0], tail: wave(p, 11, 14, 2), ear: 6 + 3 * sin(TAU * p),
  })), [loop('jaw', 'rot', d, (p) => 1.5 + 1.5 * sin(TAU * 7 * p), 48)]), [], ANI);
}

export const SIDE_MORE: readonly RigAnimation[] = [
  talk(), nod(), point(), think(), bow(), waveHand(), look(), pickUp(), sit(), sitFloor(),
  joy(), laugh(), angry(), sad(), cry(), surprise(), scared(),
  stance(), punch(), kick(), guard(), dodge(), aim(), shoot(), charge(), blast(), victory(), knockback(), getUp(),
  tailWag(), howl(), sniff(),
];
