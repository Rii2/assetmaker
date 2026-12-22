// 四足の動き（横向き・右向き）。L = 奥・R = 手前。前へ出す = 負・後ろへ = 正（人の横向きと同じ）。
// 足先は「地面のどこに置くか」で書き、脚の角度は標準の四足の寸法で逆算する（体を傾けても足が残る）。
// 寸法の違う素体では少しずれるので、足が地面に居る動きは ground: 'lock' で高さをそろえる。
import type { BoneTrack, RigAnimation, SlotTrack } from '../types.ts';
import { REST, TAU, both, make, posed, tagAlways } from './dsl.ts';
import type { MakeOpts, PoseKey, PoseSpec } from './dsl.ts';

const sin = Math.sin;
const cos = Math.cos;
const RAD = Math.PI / 180;

/** 足先（手首・かかと）の置き場所。基準の置き場所から前へ x・上へ up（腰 → 首の長さの比）。pitch = 足先の向き（負 = つま先を前へ上げる）。 */
export interface Paw { x?: number; up?: number; pitch?: number }
/** 四足の 1 コマ。書かない物は基準のまま。 */
export interface QuadSpec {
  /** 腰の移動（前・下が正）と傾き（負 = 前が上がる）。 */
  x?: number; y?: number; rot?: number;
  chest?: number; neck?: number; head?: number; jaw?: number;
  tail?: readonly [number, number, number];
  /** 両耳の角度（負 = 後ろへ伏せる）。 */
  ear?: number;
  /** 前脚・後ろ脚（手前 = near・奥 = far）。 */
  front?: Paw; frontFar?: Paw; hind?: Paw; hindFar?: Paw;
}

type P2 = readonly [number, number];
// 標準の四足（templates.ts の quad-standard）の寸法
const HIP: P2 = [252, 322]; const CHEST: P2 = [408, 322];
const UNIT = Math.hypot(520 - HIP[0], 288 - HIP[1]);
interface Limb { bones: readonly [string, string, string]; a: P2; b: P2; c: P2; front: boolean }
const LIMB: Record<'front' | 'frontFar' | 'hind' | 'hindFar', Limb> = {
  front: { bones: ['armUpperR', 'armLowerR', 'handR'], a: [494, 360], b: [476, 442], c: [490, 522], front: true },
  frontFar: { bones: ['armUpperL', 'armLowerL', 'handL'], a: [518, 356], b: [502, 436], c: [516, 516], front: true },
  hind: { bones: ['legUpperR', 'legLowerR', 'footR'], a: [256, 356], b: [288, 452], c: [244, 522], front: false },
  hindFar: { bones: ['legUpperL', 'legLowerL', 'footL'], a: [280, 352], b: [312, 446], c: [268, 516], front: false },
};

const turn = (p: P2, o: P2, d: number): P2 => {
  const c = cos(d * RAD); const s = sin(d * RAD); const x = p[0] - o[0]; const y = p[1] - o[1];
  return [o[0] + x * c - y * s, o[1] + x * s + y * c];
};
const ang = (a: P2, b: P2): number => Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD;
const norm = (v: number): number => ((v + 540) % 360) - 180;

function solveLeg(l: Limb, s: QuadSpec, w: Paw): PoseSpec {
  const hipShift: P2 = [(s.x ?? 0) * UNIT, (s.y ?? 0) * UNIT];
  const lean = s.rot ?? 0; const bend = s.chest ?? 0;
  let root: P2 = l.front ? turn(l.a, CHEST, bend) : l.a;
  root = turn(root, HIP, lean);
  root = [root[0] + hipShift[0], root[1] + hipShift[1]];
  const goal: P2 = [l.c[0] + (w.x ?? 0) * UNIT, l.c[1] - (w.up ?? 0) * UNIT];
  const A = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]); const B = Math.hypot(l.c[0] - l.b[0], l.c[1] - l.b[1]);
  const d = Math.min(A + B - 0.5, Math.max(Math.abs(A - B) + 0.5, Math.hypot(goal[0] - root[0], goal[1] - root[1])));
  const dir = ang(root, goal);
  const k = Math.acos(Math.min(1, Math.max(-1, (A * A + d * d - B * B) / (2 * A * d)))) / RAD;
  // 前脚のひじは後ろへ・後ろ脚のひざは前へ出る
  const up = dir + (l.front ? k : -k);
  const e: P2 = [root[0] + A * cos(up * RAD), root[1] + A * sin(up * RAD)];
  const tip: P2 = [root[0] + d * cos(dir * RAD), root[1] + d * sin(dir * RAD)];
  const dUp = norm(up - ang(l.a, l.b)); const dLo = norm(ang(e, tip) - ang(l.b, l.c));
  const body = lean + (l.front ? bend : 0);
  return { [l.bones[0]]: norm(dUp - body), [l.bones[1]]: norm(dLo - dUp), [l.bones[2]]: norm(-dLo + (w.pitch ?? 0)) };
}

/** 四足の姿勢を骨の値にする。脚は、書かなくても「基準の所に置いたまま」になるように角度を出す。 */
export function quad(s: QuadSpec): PoseSpec {
  return {
    hip: { rot: s.rot ?? 0, tx: s.x ?? 0, ty: s.y ?? 0 }, chest: s.chest ?? 0, neck: s.neck ?? 0, head: s.head ?? 0, jaw: s.jaw ?? 0,
    tail: s.tail?.[0] ?? 0, tailMid: s.tail?.[1] ?? 0, tailTip: s.tail?.[2] ?? 0, ...both({ ear: s.ear ?? 0 }),
    ...(['front', 'frontFar', 'hind', 'hindFar'] as const).reduce<PoseSpec>((o, k) => ({ ...o, ...solveLeg(LIMB[k], s, s[k] ?? {}) }), {}),
  };
}

type QK = readonly [number, QuadSpec] | readonly [number, QuadSpec, 'in' | 'out' | 'linear'];
/** 姿勢の並び。more = 足し算する骨のコマ（root など）。 */
const seq = (d: number, isLoop: boolean, keys: readonly QK[]): BoneTrack[] =>
  posed(d, isLoop, keys.map(([t, s, e]) => { const p = Object.keys(s).length ? quad(s) : REST; return (e ? [t, p, e] : [t, p]) as PoseKey; }));
/** 位相 0..1 の関数を等間隔に写す（歩き・走り）。 */
const cycle = (d: number, n: number, f: (p: number) => QuadSpec): BoneTrack[] =>
  posed(d, true, Array.from({ length: n }, (_, i) => [(d * i) / n, quad(f(i / n)), 'linear'] as PoseKey));
const root = (d: number, isLoop: boolean, keys: readonly (readonly [number, PoseSpec] | readonly [number, PoseSpec, 'in' | 'out' | 'linear'])[]): BoneTrack[] =>
  posed(d, isLoop, keys as readonly PoseKey[]);

const wave = (p: number, amp: number, base = 0, n = 1): [number, number, number] =>
  [base + amp * sin(TAU * n * p), amp * 0.8 * sin(TAU * n * p - 1), amp * sin(TAU * n * p - 2)];
const eyes = (tags: readonly (readonly [number, 'closed' | null])[]): SlotTrack[] =>
  ['eyeL', 'eyeR'].map((slot) => ({ slot, tags: tags.map(([t, tag]) => ({ t, tag })) }));
const shut = (): SlotTrack[] => [tagAlways('eyeL', 'closed'), tagAlways('eyeR', 'closed')];
const mouth = (tags: readonly (readonly [number, 'open' | null])[]): SlotTrack => ({ slot: 'mouth', tags: tags.map(([t, tag]) => ({ t, tag })) });

const def = (id: string, name: string, d: number, isLoop: boolean, tracks: BoneTrack[], slots: SlotTrack[], o: MakeOpts): RigAnimation =>
  make('quad-' + id, name, ['side'], d, isLoop, tracks, slots, { family: 'quadruped', ...o });
const ON: MakeOpts = { lock: true };
const ACT: MakeOpts = { group: 'act', lock: true };
const EMO: MakeOpts = { group: 'emotion', lock: true };
const BAT: MakeOpts = { group: 'battle' };
const ANI: MakeOpts = { group: 'animal', lock: true };

// ---- 基本 -------------------------------------------------------------------------------------

function idle(): RigAnimation {
  const d = 2.8;
  return def('idle', '待機', d, true, cycle(d, 12, (p) => ({
    y: 0.008 - 0.008 * cos(TAU * p), chest: 0.6 * sin(TAU * p), neck: -1 + 1.5 * sin(TAU * p + 0.6), head: 1.2 * sin(TAU * p + 1.4),
    tail: wave(p, 7, 2), ear: 2 * sin(TAU * p + 2),
  })), [], ON);
}

/** 足先の 1 周: 前半 duty は地面で後ろへ流れ、残りは持ち上げて前へ戻す。 */
function step(q: number, duty: number, len: number, lift: number, fold: number): Paw {
  const p = q - Math.floor(q);
  if (p < duty) return { x: len * (0.5 - p / duty), up: 0, pitch: 0 };
  const u = (p - duty) / (1 - duty);
  const ease = u * u * (3 - 2 * u);
  return { x: len * (ease - 0.5), up: lift * sin(Math.PI * u), pitch: fold * sin(Math.PI * Math.min(1, u * 1.25)) };
}

function walk(): RigAnimation {
  const d = 1.1;
  const s = (p: number): QuadSpec => ({
    y: 0.012 * cos(2 * TAU * p) + 0.006, rot: 1.2 * sin(2 * TAU * p + 0.6), chest: -1.6 * sin(2 * TAU * p + 0.4),
    neck: 3 * sin(2 * TAU * p + 1.2) + 2, head: -2 * sin(2 * TAU * p + 0.9), tail: wave(p, 9, 4), ear: 2 * sin(2 * TAU * p),
    hind: step(p, 0.64, 0.4, 0.09, 34), front: step(p + 0.75, 0.64, 0.4, 0.1, 46), hindFar: step(p + 0.5, 0.64, 0.4, 0.09, 34), frontFar: step(p + 0.25, 0.64, 0.4, 0.1, 46),
  });
  return def('walk', '歩き', d, true, cycle(d, 24, s), [], ON);
}

function trot(): RigAnimation {
  const d = 0.62;
  const s = (p: number): QuadSpec => ({
    y: -0.012 + 0.03 * cos(2 * TAU * p - 0.8), rot: 1 * sin(2 * TAU * p), chest: -1.4 * sin(2 * TAU * p), neck: -6 + 3 * sin(2 * TAU * p + 1), head: 4 - 2 * sin(2 * TAU * p + 1),
    tail: wave(p, 8, 22), ear: -4 + 5 * sin(2 * TAU * p + 1),
    hind: step(p, 0.5, 0.5, 0.15, 44), front: step(p + 0.5, 0.5, 0.5, 0.16, 62), hindFar: step(p + 0.5, 0.5, 0.5, 0.15, 44), frontFar: step(p, 0.5, 0.5, 0.16, 62),
  });
  return def('trot', '小走り', d, true, cycle(d, 24, s), [], {});
}

function run(): RigAnimation {
  const d = 0.5;
  // 後ろ脚で蹴る → 伸びて跳ぶ → 前脚で着地 → 体を丸めて後ろ脚を前へ
  const s = (p: number): QuadSpec => {
    const w = TAU * p;
    return {
      y: -0.03 - 0.05 * cos(2 * w - 1.2), rot: -7 * sin(w + 0.2), chest: 12 * sin(w + 1.9) + 1, neck: 8 - 6 * sin(w + 1.6), head: -4 + 5 * sin(w + 1.2),
      tail: [16 + 10 * sin(w), 8 * sin(w - 1), 10 * sin(w - 2)], ear: -22 + 7 * sin(w),
      hind: step(p + 0.02, 0.34, 0.95, 0.2, 52), hindFar: step(p - 0.09, 0.34, 0.95, 0.2, 52), front: step(p + 0.52, 0.34, 0.9, 0.24, 76), frontFar: step(p + 0.41, 0.34, 0.9, 0.24, 76),
    };
  };
  return def('run', '走り', d, true, cycle(d, 24, s), [], {});
}

function jump(): RigAnimation {
  const d = 1.0;
  const tracks = [
    ...seq(d, false, [
      [0, {}],
      [0.2, { y: 0.16, x: -0.06, rot: -4, neck: 10, head: -4, tail: [-14, -8, -8], ear: -10 }, 'out'],
      [0.32, { y: -0.05, x: 0.04, rot: -24, chest: -3, neck: 16, head: 6, tail: [-20, -10, -10], ear: -26, hind: { x: -0.12, up: -0.02, pitch: 20 }, hindFar: { x: -0.06, pitch: 20 }, front: { x: 0.1, up: 0.34, pitch: 60 }, frontFar: { x: 0.18, up: 0.34, pitch: 60 } }, 'in'],
      [0.52, { rot: -4, chest: 5, neck: 4, head: 2, tail: [10, 8, 10], ear: 6, hind: { x: -0.34, up: 0.16, pitch: 62 }, hindFar: { x: -0.24, up: 0.2, pitch: 62 }, front: { x: 0.34, up: 0.2, pitch: -20 }, frontFar: { x: 0.42, up: 0.22, pitch: -20 } }, 'out'],
      [0.7, { rot: 15, chest: 3, neck: -14, head: -6, tail: [26, 12, 12], ear: 12, hind: { x: 0.02, up: 0.32, pitch: 34 }, hindFar: { x: 0.1, up: 0.32, pitch: 34 }, front: { x: 0.12, up: 0.05, pitch: -6 }, frontFar: { x: 0.2, up: 0.08, pitch: -6 } }, 'in'],
      [0.8, { y: 0.15, rot: 5, neck: 6, head: -4, tail: [8, 0, 0], ear: -8 }, 'out'],
      [0.95, {}],
    ]),
    ...root(d, false, [[0, {}], [0.24, { root: { ty: 0 } }], [0.32, { root: { ty: -0.1 } }, 'out'], [0.52, { root: { ty: -0.62 } }, 'out'], [0.72, { root: { ty: 0 } }, 'in']]),
  ];
  return def('jump', 'ジャンプ', d, false, tracks, [], {});
}

// ---- バトル -----------------------------------------------------------------------------------

function bite(): RigAnimation {
  const d = 0.75;
  return def('attack', 'かみつく', d, false, seq(d, false, [
    [0, {}],
    [0.2, { x: -0.13, y: 0.07, rot: -2, neck: -20, head: 10, jaw: 4, ear: -28, tail: [12, 0, 0] }, 'out'],
    [0.28, { x: -0.14, y: 0.08, rot: -2, neck: -22, head: 8, jaw: 16, ear: -30, tail: [14, 0, 0] }],
    [0.38, { x: 0.24, y: 0.05, rot: 3, chest: 2, neck: 18, head: -16, jaw: 24, ear: -34, tail: [-6, -8, -8], front: { x: 0.2 }, hind: { x: -0.06, pitch: 14 }, hindFar: { x: -0.02, pitch: 12 } }, 'in'],
    [0.43, { x: 0.26, y: 0.05, rot: 3, chest: 2, neck: 20, head: -8, jaw: 0, ear: -34, tail: [-4, 0, 0], front: { x: 0.2 }, hind: { x: -0.06, pitch: 14 }, hindFar: { x: -0.02, pitch: 12 } }, 'out'],
    [0.52, { x: 0.22, y: 0.05, rot: 2, chest: 2, neck: 14, head: -14, jaw: 0, ear: -28, front: { x: 0.18 }, hind: { x: -0.04, pitch: 8 } }],
    [0.7, {}],
  ]), [mouth([[0.24, 'open'], [0.43, null]])], { ...BAT, lock: true });
}

function claw(): RigAnimation {
  const d = 0.8;
  return def('claw', 'ひっかく', d, false, seq(d, false, [
    [0, {}],
    [0.22, { x: -0.06, y: 0.15, rot: -16, neck: 10, head: 6, jaw: 6, ear: -26, tail: [-8, 0, 0], front: { x: 0.1, up: 0.64, pitch: 0 }, frontFar: { x: 0.04 } }, 'out'],
    [0.3, { x: -0.07, y: 0.16, rot: -17, neck: 11, head: 4, jaw: 12, ear: -30, tail: [-10, 0, 0], front: { x: 0.18, up: 0.7, pitch: -14 }, frontFar: { x: 0.04 } }],
    [0.42, { x: 0.12, y: 0.07, rot: 1, neck: 6, head: -6, jaw: 14, ear: -34, tail: [14, 8, 6], front: { x: 0.44, up: 0.18, pitch: -46 }, frontFar: { x: 0.1 }, hind: { x: -0.02, pitch: 8 } }, 'in'],
    [0.5, { x: 0.12, y: 0.08, rot: 3, neck: 6, head: -6, jaw: 6, ear: -28, tail: [10, 6, 6], front: { x: 0.2, up: 0.02, pitch: 26 }, frontFar: { x: 0.1 }, hind: { x: -0.02, pitch: 8 } }, 'out'],
    [0.75, {}],
  ]), [mouth([[0.24, 'open'], [0.55, null]]), ...['armUpperR', 'armLowerR', 'handR'].map((slot) => ({ slot, z: [{ t: 0, z: 0 }, { t: 0.12, z: 240 }, { t: 0.6, z: 0 }] }))], { ...BAT, lock: true });
}

function pounce(): RigAnimation {
  const d = 1.3;
  const tracks = [
    ...seq(d, false, [
      [0, {}],
      [0.3, { x: -0.16, y: 0.24, rot: 3, neck: 16, head: -14, ear: -10, tail: [16, 6, 0] }, 'out'],
      [0.42, { x: -0.18, y: 0.25, rot: 3, neck: 17, head: -14, ear: -16, tail: [24, 10, 6] }],
      [0.5, { x: -0.16, y: 0.25, rot: 3, neck: 16, head: -14, ear: -16, tail: [12, 4, 0] }],
      [0.62, { x: 0.02, y: -0.02, rot: -26, neck: 18, head: 0, jaw: 8, ear: -34, tail: [-24, -10, -8], hind: { x: -0.2, pitch: 30 }, hindFar: { x: -0.14, pitch: 30 }, front: { x: 0.2, up: 0.44, pitch: 10 }, frontFar: { x: 0.28, up: 0.42, pitch: 10 } }, 'in'],
      [0.76, { rot: -2, chest: 6, neck: 6, head: -2, jaw: 20, ear: -30, tail: [2, 6, 8], hind: { x: -0.36, up: 0.14, pitch: 60 }, hindFar: { x: -0.28, up: 0.18, pitch: 60 }, front: { x: 0.44, up: 0.3, pitch: -54 }, frontFar: { x: 0.52, up: 0.28, pitch: -54 } }, 'out'],
      [0.92, { y: 0.12, x: 0.06, rot: 13, chest: 2, neck: 4, head: -10, jaw: 4, ear: -30, tail: [22, 10, 8], front: { x: 0.18 }, frontFar: { x: 0.24 }, hind: { x: 0.04, up: 0.12, pitch: 20 }, hindFar: { x: 0.1, up: 0.1, pitch: 20 } }, 'in'],
      [1.02, { y: 0.17, x: 0.04, rot: 4, neck: 8, head: -8, ear: -20, tail: [8, 0, 0], front: { x: 0.12 }, frontFar: { x: 0.16 } }, 'out'],
      [1.25, {}],
    ]),
    ...root(d, false, [[0, {}], [0.52, { root: { ty: 0, tx: 0 } }], [0.62, { root: { ty: -0.12, tx: 0.1 } }, 'in'], [0.76, { root: { ty: -0.4, tx: 0.35 } }, 'out'], [0.92, { root: { ty: 0, tx: 0.6 } }, 'in'], [1.02, { root: { ty: 0, tx: 0.6 } }], [1.25, {}]]),
  ];
  return def('pounce', '飛びかかる', d, false, tracks, [mouth([[0.6, 'open'], [0.94, null]])], BAT);
}

function hit(): RigAnimation {
  const d = 0.6;
  return def('hit', '被ダメージ', d, false, seq(d, false, [
    [0, {}],
    [0.09, { x: -0.16, y: 0.04, rot: -9, chest: -4, neck: -22, head: -14, jaw: 12, ear: -40, tail: [-24, -16, -14], front: { x: -0.02, up: 0.1, pitch: 26 }, frontFar: { x: -0.06 }, hind: { x: -0.08 }, hindFar: { x: -0.1 } }, 'out'],
    [0.26, { x: -0.13, y: 0.09, rot: -3, neck: 8, head: 4, jaw: 4, ear: -40, tail: [-28, -14, -10], front: { x: -0.08 }, frontFar: { x: -0.1 }, hind: { x: -0.1 }, hindFar: { x: -0.1 } }],
    [0.55, {}],
  ]), [mouth([[0.02, 'open'], [0.3, null]]), ...eyes([[0.02, 'closed'], [0.4, null]])], { ...BAT, lock: true });
}

function down(): RigAnimation {
  const d = 1.2;
  const lie: QuadSpec = {
    y: 0.62, x: 0.02, rot: 2, chest: 6, neck: 58, head: -28, ear: -34, tail: [-12, 8, 12],
    front: { x: 0.26, up: -0.2, pitch: -66 }, frontFar: { x: 0.34, up: -0.19, pitch: -66 }, hind: { x: 0.1, up: -0.23, pitch: -74 }, hindFar: { x: 0.2, up: -0.21, pitch: -76 },
  };
  return def('down', '倒れる', d, false, seq(d, false, [
    [0, {}],
    [0.18, { x: -0.06, y: 0.06, rot: -5, neck: -16, head: -10, jaw: 10, ear: -36, tail: [-10, -8, -6] }, 'out'],
    [0.45, { x: 0.04, y: 0.24, rot: 11, neck: 12, head: 6, jaw: 6, ear: -30, tail: [10, 6, 4], front: { x: -0.06 }, frontFar: { x: 0.06 } }],
    [0.85, lie, 'in'],
    [0.95, { ...lie, neck: 53, head: -30 }, 'out'],
    [1.05, lie],
  ]), [...eyes([[0.1, 'closed'], [0.3, null], [0.7, 'closed']]), mouth([[0.08, 'open'], [0.5, null]])], { ...BAT, lock: true });
}

// ---- 演技 -------------------------------------------------------------------------------------

/** お座り: 腰を落として体を起こす。 */
export const SIT: QuadSpec = {
  y: 0.52, x: 0.05, rot: -31, chest: -4, neck: 25, head: 8, tail: [30, -4, 4],
  front: { x: -0.05 }, frontFar: { x: -0.02 }, hind: { x: 0.16, up: -0.21, pitch: -72 }, hindFar: { x: 0.24, up: -0.2, pitch: -72 },
};
/** 伏せ: 胸も腰も下ろし、前脚を前へ伸ばす。 */
export const LIE: QuadSpec = {
  y: 0.62, x: 0, rot: -2.5, chest: 0, neck: 2, head: 2, tail: [-18, 8, 14],
  front: { x: 0.24, up: -0.2, pitch: -66 }, frontFar: { x: 0.32, up: -0.19, pitch: -66 }, hind: { x: 0.14, up: -0.235, pitch: -72 }, hindFar: { x: 0.24, up: -0.225, pitch: -72 },
};

const at = (s: QuadSpec, o: QuadSpec): QuadSpec => ({ ...s, ...o });

function sit(): RigAnimation {
  const d = 3;
  return def('sit', 'お座り', d, true, cycle(d, 12, (p) => at(SIT, {
    y: SIT.y! + 0.004 * sin(TAU * p), chest: SIT.chest! + 0.8 * sin(TAU * p), neck: SIT.neck! + 1.5 * sin(TAU * p + 0.8), head: SIT.head! + 1.5 * sin(TAU * p + 1.6),
    tail: [30 + 8 * sin(TAU * 2 * p), -4 + 8 * sin(TAU * 2 * p - 1), 4 + 10 * sin(TAU * 2 * p - 2)], ear: 2 * sin(TAU * p),
  })), [], ACT);
}

function lieDown(): RigAnimation {
  const d = 3.2;
  return def('lie', '伏せ', d, true, cycle(d, 12, (p) => at(LIE, {
    chest: 1 * sin(TAU * p), neck: 2 + 2 * sin(TAU * p + 0.8), head: 2 + 1.5 * sin(TAU * p + 1.5), tail: [-18 + 5 * sin(TAU * p), 8 + 6 * sin(TAU * p - 1), 14 + 8 * sin(TAU * p - 2)], ear: 3 * sin(TAU * p),
  })), [], ACT);
}

function sleep(): RigAnimation {
  const d = 4;
  return def('sleep', '眠る', d, true, cycle(d, 12, (p) => at(LIE, {
    chest: 6 + 1.4 * sin(TAU * p), neck: 58 + 1.5 * sin(TAU * p - 0.5), head: -48 + 1 * sin(TAU * p - 0.8), tail: [-20, 18, 24 + 2 * sin(TAU * p)], ear: -22 + 1.5 * sin(TAU * p),
  })), shut(), ACT);
}

function talk(): RigAnimation {
  const d = 2.4;
  const times = [0.1, 0.24, 0.36, 0.48, 0.58, 0.8, 1.1, 1.22, 1.34, 1.5, 1.62, 1.84];
  const tracks = [
    ...cycle(d, 24, (p) => ({
      y: 0.006 - 0.006 * cos(TAU * 2 * p), neck: -4 + 4 * sin(TAU * 2 * p), head: -2 + 4 * sin(TAU * 3 * p + 0.6), chest: 1 * sin(TAU * p), tail: wave(p, 11, 10, 2), ear: 5 * sin(TAU * 3 * p),
    })).filter((x) => x.bone !== 'jaw'),
    { bone: 'jaw', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, ...times.flatMap((t, i) => (i % 2 ? [{ t, v: 13 - (i % 4) * 2 }, { t: t + 0.045, v: 0 }] : [{ t, v: 0 }, { t: t + 0.045, v: 13 - ((i + 1) % 4) * 2 }])), { t: d, v: 0 }] },
  ];
  return def('talk', '話す', d, true, tracks, [mouth([[0, null], ...times.map((t, i) => [t, i % 2 ? null : 'open'] as const)])], ACT);
}

function eat(): RigAnimation {
  const d = 1.6;
  return def('eat', '食べる', d, true, cycle(d, 32, (p) => ({
    y: 0.03, rot: 17, chest: 16, neck: 58 + 3 * sin(TAU * 2 * p), head: -26 + 4 * sin(TAU * 4 * p), jaw: 7 - 7 * cos(TAU * 4 * p), tail: wave(p, 10, 14, 2), ear: -6 + 4 * sin(TAU * 2 * p), front: { x: 0.06 }, frontFar: { x: -0.06 },
  })), [mouth(Array.from({ length: 8 }, (_, i) => [(d * i) / 8 + (i % 2 ? 0 : 0.05), i % 2 ? null : 'open'] as const))], ACT);
}

function look(): RigAnimation {
  const d = 3;
  return def('look', '見回す', d, true, seq(d, true, [
    [0, { neck: 0, head: 0, tail: [4, 0, 0] }],
    [0.4, { neck: -14, head: -10, ear: 8, tail: [14, 4, 0], x: 0.01 }, 'out'], [1.2, { neck: -14, head: -9, ear: 9, tail: [16, 6, 2], x: 0.01 }],
    [1.6, { neck: 14, head: 8, ear: -4, tail: [6, 2, 0], x: -0.01 }, 'out'], [2.3, { neck: 13, head: 9, ear: -2, tail: [4, 2, 2], x: -0.01 }],
  ]), [...eyes([[0, null], [1.38, 'closed'], [1.5, null]])], ACT);
}

function shake(): RigAnimation {
  const d = 1.8;
  const hold = at(SIT, { front: { x: 0.36, up: 0.34, pitch: -34 }, neck: 22, head: 6, ear: 6, tail: [34, 0, 6] });
  return def('paw', 'お手', d, true, seq(d, true, [
    [0, hold], [0.3, at(hold, { front: { x: 0.36, up: 0.28, pitch: -28 }, tail: [20, -6, -4] })], [0.6, at(hold, { front: { x: 0.36, up: 0.36, pitch: -36 }, tail: [36, 6, 8], head: 9 })],
    [0.9, at(hold, { front: { x: 0.36, up: 0.28, pitch: -28 }, tail: [20, -6, -4] })], [1.3, at(hold, { tail: [36, 6, 8], head: 4 })],
  ]), [], ACT);
}

// ---- 感情 -------------------------------------------------------------------------------------

function happy(): RigAnimation {
  const d = 1.0;
  const tracks = [
    ...cycle(d, 24, (p) => {
      const h = Math.max(0, sin(TAU * 2 * p)); // 1 周に 2 回跳ねる
      const s = Math.max(0, -sin(TAU * 2 * p));
      return {
        y: 0.07 * s, rot: -5 + 7 * sin(TAU * p), neck: -8 + 4 * sin(TAU * 2 * p), head: -4 + 5 * sin(TAU * p), jaw: 12, tail: wave(p, 26, 28, 4), ear: 10 * sin(TAU * 2 * p - 1),
        front: { up: 0.16 * h, pitch: 40 * h }, frontFar: { up: 0.12 * h, pitch: 34 * h }, hind: { up: 0.03 * h, pitch: 16 * h }, hindFar: { up: 0.03 * h, pitch: 16 * h },
      };
    }),
    ...root(d, true, Array.from({ length: 24 }, (_, i) => [(d * i) / 24, { root: { ty: -0.13 * Math.max(0, sin((TAU * 2 * i) / 24)) } }, 'linear'] as const)),
  ];
  return def('happy', '喜ぶ', d, true, tracks, [tagAlways('mouth', 'open')], { group: 'emotion' });
}

function threat(): RigAnimation {
  const d = 1.2;
  return def('angry', '威嚇', d, true, cycle(d, 24, (p) => ({
    x: -0.06 + 0.006 * sin(TAU * 6 * p), y: 0.13 + 0.006 * sin(TAU * p), rot: 5, chest: 2, neck: 20 + 1.5 * sin(TAU * p), head: -18 + 1.2 * sin(TAU * 6 * p), jaw: 9 + 2 * sin(TAU * 6 * p),
    tail: [30 + 4 * sin(TAU * 2 * p), 16, 10 + 5 * sin(TAU * 2 * p - 1)], ear: -40 + 2 * sin(TAU * 2 * p), front: { x: 0.1 }, frontFar: { x: 0.14 }, hind: { x: -0.05 }, hindFar: { x: -0.1 },
  })), [tagAlways('mouth', 'open')], EMO);
}

function scared(): RigAnimation {
  const d = 1.2;
  return def('scared', 'おびえる', d, true, cycle(d, 48, (p) => ({
    x: -0.1 + 0.007 * sin(TAU * 12 * p), y: 0.2 + 0.006 * sin(TAU * p), rot: -5, chest: 3, neck: 26 + 1 * sin(TAU * 12 * p + 1), head: -4 + 1.2 * sin(TAU * 12 * p),
    tail: [-52, -42, -40 + 3 * sin(TAU * 6 * p)], ear: -44 + 2 * sin(TAU * 6 * p), front: { x: -0.06 }, frontFar: { x: -0.08 }, hind: { x: 0.08 }, hindFar: { x: 0.1 },
  })), [], EMO);
}

function sad(): RigAnimation {
  const d = 3.2;
  return def('sad', '落ち込む', d, true, cycle(d, 12, (p) => ({
    y: 0.05 + 0.012 * sin(TAU * p), rot: 2, chest: 3, neck: 42 + 3 * sin(TAU * p), head: 6 + 2 * sin(TAU * p + 0.6), tail: [-34, -10 + 3 * sin(TAU * p), 6], ear: -36 + 3 * sin(TAU * p),
  })), eyes([[0, null], [1.0, 'closed'], [1.35, null]]), EMO);
}

function surprise(): RigAnimation {
  const d = 1.1;
  const pop: QuadSpec = { rot: -6, y: -0.03, neck: -20, head: 6, jaw: 14, ear: 14, tail: [50, 14, 14], front: { x: -0.02, up: 0.1, pitch: 20 }, frontFar: { x: 0.04, up: 0.08, pitch: 20 } };
  const stay: QuadSpec = { x: -0.07, y: 0.04, rot: -3, neck: -16, head: 4, jaw: 12, ear: 12, tail: [44, 14, 12], front: { x: 0.06 }, frontFar: { x: 0.1 } };
  const tracks = [
    ...seq(d, false, [[0, {}], [0.08, { y: 0.08, neck: 6, ear: -10 }], [0.2, pop, 'out'], [0.32, stay, 'in'], [0.78, at(stay, { neck: -14 })], [1.0, {}]]),
    ...root(d, false, [[0, {}], [0.08, { root: { ty: 0 } }], [0.2, { root: { ty: -0.16 } }, 'out'], [0.32, { root: { ty: 0 } }, 'in']]),
  ];
  return def('surprise', '驚く', d, false, tracks, [mouth([[0.12, 'open'], [0.85, null]])], { group: 'emotion' });
}

// ---- 動物のしぐさ ------------------------------------------------------------------------------

function bark(): RigAnimation {
  const d = 0.9;
  const w: QuadSpec = { x: -0.05, y: 0.06, neck: 2, head: 6, jaw: 0, ear: -8, tail: [24, 8, 4] };
  const b: QuadSpec = { x: 0.06, y: 0.0, rot: -4, neck: -12, head: -14, jaw: 24, ear: -24, tail: [34, 12, 10], front: { x: 0.02, up: 0.03, pitch: 14 }, frontFar: { x: 0.02, up: 0.03, pitch: 14 } };
  return def('bark', 'ほえる', d, true, seq(d, true, [[0, w], [0.1, b, 'in'], [0.2, at(b, { jaw: 16 })], [0.3, w, 'out'], [0.4, w], [0.5, b, 'in'], [0.6, at(b, { jaw: 16 })], [0.72, w, 'out']]),
    [mouth([[0, null], [0.05, 'open'], [0.25, null], [0.45, 'open'], [0.66, null]])], ANI);
}

function howl(): RigAnimation {
  const d = 2.6;
  const up = at(SIT, { neck: -16, head: -34, jaw: 15, ear: -36, tail: [14, 0, 4] });
  return def('howl', '遠ぼえ', d, true, seq(d, true, [
    [0, at(SIT, { neck: 30, head: 14, ear: -10 })], [0.5, up, 'out'], [0.9, at(up, { neck: -18, head: -36, jaw: 17 })], [1.4, at(up, { head: -32, jaw: 14 })], [1.8, at(up, { neck: -17, jaw: 16 })], [2.2, at(SIT, { neck: 26, head: 12, ear: -8 })],
  ]), [mouth([[0, null], [0.38, 'open'], [1.96, null]]), ...eyes([[0, null], [0.3, 'closed'], [2.05, null]])], ANI);
}

function sniff(): RigAnimation {
  const d = 1.8;
  return def('sniff', 'においをかぐ', d, true, cycle(d, 48, (p) => ({
    y: 0.03, rot: 17, chest: 16, neck: 52 + 5 * sin(TAU * p), head: -18 + 6 * sin(TAU * p + 1) + 2 * sin(TAU * 8 * p), jaw: 1.5 + 1.5 * sin(TAU * 8 * p), tail: wave(p, 14, 18, 2), ear: 4 * sin(TAU * p), front: { x: 0.1 }, frontFar: { x: -0.06 },
  })), [], ANI);
}

function shakeOff(): RigAnimation {
  const d = 1.4;
  const amp = (p: number): number => sin(Math.PI * Math.min(1, Math.max(0, (p - 0.08) / 0.8))) ** 0.6;
  const n = 56;
  return def('shake', 'ぶるぶる', d, false, posed(d, false, Array.from({ length: n + 1 }, (_, i) => {
    const p = i / n; const a = p > 0.08 && p < 0.88 ? amp(p) : 0; const w = TAU * 10 * p;
    return [d * p, quad({ y: 0.05 * a, rot: 1.6 * a * sin(w - 1.4), chest: 2.6 * a * sin(w - 0.8), neck: 10 * a + 7 * a * sin(w), head: 9 * a * sin(w + 0.7), ear: 30 * a * sin(w - 0.8), tail: [14 * a * sin(w - 2), 14 * a * sin(w - 3), 16 * a * sin(w - 4)] }), 'linear'] as PoseKey;
  })), eyes([[0.12, 'closed'], [1.2, null]]), ANI);
}

function scratch(): RigAnimation {
  const d = 0.8;
  // 足が耳のうしろまで届くように、かく脚だけ少し伸ばす
  const LONG = 1.3;
  return def('scratch', '後ろ足でかく', d, true, posed(d, true, Array.from({ length: 32 }, (_, i) => {
    const p = i / 32;
    const s = quad(at(SIT, {
      rot: -34, chest: -2, neck: 58 + 2 * sin(TAU * 4 * p), head: -4 + 3 * sin(TAU * 4 * p), ear: -14 + 6 * sin(TAU * 4 * p),
      hind: { x: 0.72 + 0.05 * sin(TAU * 4 * p), up: 0.78 + 0.07 * sin(TAU * 4 * p), pitch: -96 + 14 * sin(TAU * 4 * p + 0.6) }, tail: [26, 0, 6],
    }));
    return [d * p, { ...s, legUpperR: { rot: s.legUpperR as number, sy: LONG }, legLowerR: { rot: s.legLowerR as number, sy: LONG } }, 'linear'] as PoseKey;
  })), [...shut(), ...['legUpperR', 'legLowerR', 'footR'].map((slot) => ({ slot, z: [{ t: 0, z: 240 }] }))], ANI);
}

function stretch(): RigAnimation {
  const d = 2.4;
  const low: QuadSpec = { x: -0.12, y: 0.02, rot: 22, chest: 4, neck: -20, head: -10, jaw: 0, ear: -20, tail: [44, 10, 10], front: { x: 0.34, up: -0.16, pitch: -60 }, frontFar: { x: 0.42, up: -0.15, pitch: -60 } };
  return def('stretch', '伸び', d, false, seq(d, false, [
    [0, {}], [0.6, low, 'out'], [1.1, at(low, { jaw: 20, head: -18, x: -0.14 })], [1.5, at(low, { jaw: 18, head: -16, x: -0.14 })], [1.75, at(low, { jaw: 0 })], [2.2, {}],
  ]), [mouth([[0.8, 'open'], [1.65, null]]), ...eyes([[0.7, 'closed'], [1.8, null]])], ANI);
}

function playBow(): RigAnimation {
  const d = 1.2;
  return def('play', '遊びに誘う', d, true, cycle(d, 48, (p) => ({
    x: -0.08, y: 0.0 + 0.015 * sin(TAU * 2 * p), rot: 19 + 1.5 * sin(TAU * 2 * p), chest: 3, neck: -26 + 4 * sin(TAU * 2 * p + 0.6), head: 2 + 7 * sin(TAU * p), jaw: 11, ear: 8 * sin(TAU * 2 * p), tail: wave(p, 28, 34, 4),
    front: { x: 0.3, up: -0.12, pitch: -50 }, frontFar: { x: 0.36, up: -0.11, pitch: -50 },
  })), [tagAlways('mouth', 'open')], ANI);
}

function tailWag(): RigAnimation {
  const d = 1.2;
  return def('tail-wag', 'しっぽを振る', d, true, cycle(d, 48, (p) => ({
    y: 0.004, rot: 1.4 * sin(TAU * 4 * p), chest: -1.2 * sin(TAU * 4 * p), neck: -6 + 2 * sin(TAU * p), head: 3 * sin(TAU * p + 0.8), jaw: 8, ear: 6 + 3 * sin(TAU * 2 * p), tail: wave(p, 28, 24, 4),
  })), [tagAlways('mouth', 'open')], ANI);
}

export const QUAD_PRESETS: readonly RigAnimation[] = [
  idle(), walk(), trot(), run(), jump(),
  sit(), lieDown(), sleep(), talk(), eat(), look(), shake(),
  happy(), threat(), scared(), sad(), surprise(),
  bite(), claw(), pounce(), hit(), down(),
  bark(), howl(), sniff(), tailWag(), shakeOff(), scratch(), stretch(), playBow(),
];
