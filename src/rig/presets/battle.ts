// バトルの動き（正面と斜めで共有）と、斜め専用の歩き・走り。数の約束は act.ts と同じ（左 = 画面の左・腕を外へ = 左は正）。
import type { BoneTrack, RigAnimation, RigView, SlotTrack } from '../types.ts';
import { LEG_RATIO, REST, TAU, Z_FRONT, flip, jawOpen, loop, make, posed, reach, reshaped, sym, tagAlways, zAt } from './dsl.ts';
import type { MakeOpts, PoseKey, PoseSpec } from './dsl.ts';
import { farArmFront, hipDrop, wag } from './act.ts';

const sin = Math.sin;
const cos = Math.cos;
const pos = (v: number): number => Math.max(0, v);
const VIEWS: readonly RigView[] = ['front', 'quarter'];
const BAT: MakeOpts = { group: 'battle', lock: true };
const p = (...list: PoseSpec[]): PoseSpec => Object.assign({}, ...list) as PoseSpec;
const front = (...slots: string[]): SlotTrack[] => slots.map((s) => zAt(s, [[0, Z_FRONT]]));
const frontAt = (from: number, to: number, ...slots: string[]): SlotTrack[] => slots.map((s) => zAt(s, [[0, 0], [from, Z_FRONT], [to, 0]]));
const eyes = (tags: readonly (readonly [number, 'closed' | null])[]): SlotTrack[] =>
  ['eyeL', 'eyeR'].map((slot) => ({ slot, tags: tags.map(([t, tag]) => ({ t, tag })) }));
const mouth = (tags: readonly (readonly [number, 'open' | null])[]): SlotTrack => ({ slot: 'mouth', tags: tags.map(([t, tag]) => ({ t, tag })) });

/** 両足を開いて腰を落とす: 腰の下げ y に合わせて太ももを縮める。open = 開く角度。 */
const wide = (y: number, open: number, x = 0, rot = 0): PoseSpec => ({
  hip: { ty: y, tx: x, rot }, legUpperL: { rot: open - rot, sy: 1 - y / LEG_RATIO * 1.05, tx: -x }, legUpperR: { rot: -open - rot, sy: 1 - y / LEG_RATIO * 1.05, tx: -x },
  legLowerL: -open, legLowerR: open,
});
/** 構えのこぶし（左右）。 */
const fold = (up: number, lo: number): PoseSpec => ({ armUpperL: { rot: up, sy: 0.92 }, armLowerL: { rot: lo, sy: 0.72 } });
const FIST_L = fold(14, -148); const FIST_R = fold(12, -164);
const guardArms = p(FIST_L, flip(FIST_R), { handL: -10, handR: 10 });
const brow = (rot: number): PoseSpec => sym({ browL: { rot, ty: 0.02 } });

function stance(): RigAnimation {
  const d = 0.9;
  const tracks = [
    ...posed(d, true, Array.from({ length: 12 }, (_, i) => {
      const q = i / 12; const b = sin(TAU * 2 * q);
      return [d * q, p(wide(0.1 + 0.022 * b, 9, 0.015 * sin(TAU * q)), fold(14, -148 + 3 * b), flip(fold(12, -164 - 3 * b)), { handL: -10, handR: 10, chest: { rot: 1.4 * sin(TAU * q), sy: 0.985 }, head: { rot: -1.4 * sin(TAU * q), ty: 0.02 } }, brow(14))] as PoseKey;
    })),
    ...posed(d, true, [[0, sym({ earL: -10 })], [0.45, sym({ earL: -16 })]]), ...wag(d, 8, 1, 16),
  ];
  return make('stance', '構え', VIEWS, d, true, tracks, front('armLowerL', 'handL', 'armLowerR', 'handR'), BAT);
}

function punch(): RigAnimation {
  const d = 0.9;
  // 右の手をためて、画面の右へまっすぐ突く: 腰と胸も突く方へ入れる
  const load = p(wide(0.1, 9, -0.04, -3), FIST_L, flip(fold(22, -158)), { handL: -10, handR: { rot: 10, sx: 1, sy: 1 }, chest: { rot: -8, sy: 0.98 }, head: { rot: 6, ty: 0.02 } }, brow(16));
  const big = p(wide(0.13, 14, 0.08, 3), FIST_L, flip(reach(-1.08, -0.12, 'out')), { handL: -10, handR: { rot: 0, sx: 1.25, sy: 1.25 }, chest: { rot: 9, sy: 0.97 }, head: { rot: -6, ty: 0.03 } }, brow(20));
  const tracks = posed(d, false, [
    [0, REST], [0.12, p(wide(0.08, 8), guardArms, { handR: { rot: 10, sx: 1, sy: 1 }, chest: { rot: 0, sy: 1 }, head: { rot: 0, ty: 0.02 } }, brow(10)), 'out'],
    [0.32, load, 'out'], [0.4, load], [0.48, big, 'in'], [0.6, p(big, flip(reach(-1.04, -0.08, 'out')))], [0.85, REST],
  ]);
  tracks.push(...posed(d, false, [[0, REST], [0.35, p(sym({ earL: -14 }), { tail: 18 })], [0.48, p(sym({ earL: -40 }), { tail: -16, tailMid: -10 }), 'out'], [0.85, REST]]));
  return make('punch', 'パンチ', VIEWS, d, false, tracks, [...frontAt(0.06, 0.74, 'armUpperR', 'armLowerR', 'handR', 'armLowerL', 'handL'), mouth([[0.42, 'open'], [0.64, null]])], BAT);
}

function kick(): RigAnimation {
  const d = 0.9;
  // 画面の右へ横げり（右の脚）。軸足（左）はまっすぐ・体は左へ倒す
  const chamber = p({ hip: { ty: 0, tx: -0.04, rot: -7 }, legUpperL: { rot: 7, sy: 1, tx: 0 }, legLowerL: 0, legUpperR: { rot: -62, sy: 0.75, tx: 0 }, legLowerR: { rot: 100, sy: 1 }, footR: 10, chest: { rot: -4, sy: 1 }, head: { rot: 8, ty: 0.01 } }, guardArms, brow(14));
  const out = p({ hip: { ty: 0, tx: -0.1, rot: -20 }, legUpperL: { rot: 19, sy: 1, tx: 0 }, legLowerL: 0, legUpperR: { rot: -76, sy: 1, tx: 0 }, legLowerR: { rot: 6, sy: 1.04 }, footR: -30, chest: { rot: -12, sy: 1 }, head: { rot: 24, ty: 0.01 } }, reach(-0.42, 0.56, 'out'), flip(FIST_R), { handL: -10, handR: 10 }, brow(18));
  const tracks = posed(d, false, [[0, REST], [0.24, chamber, 'out'], [0.32, chamber], [0.42, out, 'in'], [0.56, p(out, { legLowerR: { rot: 9, sy: 1.03 } })], [0.68, chamber, 'out'], [0.86, REST]]);
  tracks.push(...posed(d, false, [[0, REST], [0.42, p(sym({ earL: -34 }), { tail: 30, tailMid: 10 }), 'out'], [0.86, REST]]));
  return make('kick', 'キック', VIEWS, d, false, tracks, [mouth([[0.36, 'open'], [0.6, null]]), ...frontAt(0.1, 0.8, 'armLowerL', 'handL'),
    // 斜めでは奥の脚なので、けり上げる間だけ胴の前へ
    ...['legUpperR', 'legLowerR', 'footR'].map((s) => zAt(s, [[0, 0], [0.14, 80], [0.78, 0]]))], BAT);
}

function dodge(): RigAnimation {
  const d = 0.8;
  const lean = p({ root: { tx: -0.34 }, hip: { ty: 0.16, tx: -0.08, rot: -7 }, legUpperL: { rot: 6, sy: 0.84, tx: 0.02 }, legLowerL: 4, legUpperR: { rot: -20, sy: 0.96, tx: 0.02 }, legLowerR: 14, chest: { rot: -20 }, head: { rot: 12, ty: 0.02 } }, guardArms, sym({ browL: { rot: 0, ty: -0.03 } }));
  const tracks = posed(d, false, [[0, REST], [0.08, { root: { tx: 0 }, hip: { ty: 0.05, tx: 0.02, rot: 2 }, chest: { rot: 3 } }, 'out'], [0.22, lean, 'out'], [0.42, p(lean, { chest: { rot: -18 } })], [0.74, REST]]);
  tracks.push(...posed(d, false, [[0, REST], [0.22, p({ earL: 6, earR: 26, tail: 34, tailMid: 12, tailTip: 10 }), 'out'], [0.45, { earL: 4, earR: 18, tail: 26 }], [0.74, REST]]));
  return make('dodge', 'かわす', VIEWS, d, false, tracks, farArmFront(), BAT);
}

const aimPose = (up: number): PoseSpec => p(flip(reach(-1.11, -0.04 - up, 'out')), reach(0.72, 0.18 - up * 0.5, 'out'), { handR: 0, handL: -30, chest: -4 - up * 10, head: { rot: 5, tx: 0.03 }, eyeL: { tx: 0.02 }, eyeR: { tx: 0.02 }, mouth: { tx: 0.015 } }, wide(0.07, 9, -0.02), brow(12));
function aim(): RigAnimation {
  const d = 2;
  const tracks = [...posed(d, true, [[0, aimPose(0)], [1, p(aimPose(0.012), { chest: -4.6 })]]), ...posed(d, true, [[0, sym({ earL: -8 })], [1, sym({ earL: -12 })]]), ...wag(d, 4, 1, 12)];
  return make('aim', 'ねらう', VIEWS, d, true, tracks, [...farArmFront(), zAt('armLowerL', [[0, 60]]), zAt('handL', [[0, 60]])], BAT);
}
function shoot(): RigAnimation {
  const d = 0.5;
  const rec = p(aimPose(0.2), { hip: { ty: 0.08, tx: -0.07, rot: 0 }, handR: -18, head: { rot: 1, tx: 0.0 } });
  const tracks = posed(d, true, [[0, aimPose(0)], [0.05, rec, 'out'], [0.16, aimPose(0.07)], [0.36, aimPose(0)]]);
  tracks.push(...posed(d, true, [[0, p(sym({ earL: -10 }), { tail: 12 })], [0.06, p(sym({ earL: -34 }), { tail: 26 }), 'out'], [0.36, p(sym({ earL: -10 }), { tail: 12 })]]));
  return make('shoot', '撃つ', VIEWS, d, true, tracks, [...farArmFront(), zAt('armLowerL', [[0, 60]]), zAt('handL', [[0, 60]]), ...eyes([[0, null], [0.03, 'closed'], [0.16, null]])], BAT);
}

function charge(): RigAnimation {
  const d = 1.0;
  const N = 60;
  const arm = reach(-0.2, 0.62, 'out');
  const tracks = [
    ...posed(d, true, [[0, p(wide(0.2, 17), sym(arm), sym({ handL: -20 }), { head: { rot: 0, ty: 0.03 } }, brow(22))], [0.5, p(wide(0.22, 18), sym(reach(-0.22, 0.6, 'out')), sym({ handL: -24 }), { head: { rot: 0, ty: 0.036 } }, brow(24))]]),
    loop('chest', 'tx', d, (q) => 0.007 * sin(TAU * 10 * q), N), loop('chest', 'sy', d, (q) => 0.98 + 0.012 * sin(TAU * 2 * q), N), loop('head', 'tx', d, (q) => 0.006 * sin(TAU * 10 * q + 1.4), N),
    jawOpen('front', 0.035), ...posed(d, true, [[0, sym({ earL: -26 })], [0.5, sym({ earL: -32 })]]), ...wag(d, 6, 4, 34),
  ];
  return make('charge', '力をためる', VIEWS, d, true, tracks, [tagAlways('mouth', 'open'), ...farArmFront()], BAT);
}

function victory(): RigAnimation {
  const d = 1.4;
  const hold = p(flip(reach(-0.72, -0.78, 'in')), reach(-0.02, 0.62, 'out', 0.95), { handR: 0, handL: -30 });
  const tracks = [
    ...posed(d, true, [
      [0, p(hold, { chest: -4, head: -5 })], [0.35, p(hold, flip(reach(-0.7, -0.62, 'in')), { chest: -2, head: -2 })], [0.7, p(hold, { chest: -5, head: -7 }), 'out'], [1.05, p(hold, flip(reach(-0.7, -0.62, 'in')), { chest: -2, head: -3 })],
    ]),
    ...hipDrop(d, true, [[0, 0], [0.35, 0.05], [0.7, 0], [1.05, 0.05]], [[0, -0.02], [0.7, -0.03]]),
    loop('legUpperL', 'rot', d, () => 6, 2), loop('legUpperR', 'rot', d, () => -8, 2), loop('legLowerL', 'rot', d, () => -5, 2), loop('legLowerR', 'rot', d, () => 6, 2),
    jawOpen('front', 0.04), ...posed(d, true, [[0, sym({ earL: 12 })], [0.35, sym({ earL: 0 })], [0.7, sym({ earL: 12 })], [1.05, sym({ earL: 0 })]]), ...wag(d, 18, 2, 24),
  ];
  return make('victory', '勝利', VIEWS, d, true, tracks, [tagAlways('mouth', 'open'), ...front('armUpperR', 'armLowerR', 'handR'), zAt('handL', [[0, -100]])], BAT);
}

/** 斜めの形: 正面と同じ所へ上げたこぶしは、頭の大きい素体では奥の目に掛かるので、外へ少し低く上げる（上げ下げの幅と描く順は元のまま）。 */
function victoryQuarter(): RigAnimation {
  const a = victory();
  const up = flip(reach(-0.83, -0.6, 'in')); const low = flip(reach(-0.91, -0.44, 'in'));
  return reshaped(a, posed(a.duration, true, [[0, up], [0.35, low], [0.7, up, 'out'], [1.05, low]]), []);
}

function taunt(): RigAnimation {
  const d = 1.6;
  const a = reach(-0.42, 0.18, 'in'); const b = reach(-0.36, 0.22, 'in');
  const tracks = [
    ...posed(d, true, [
      [0, p(reach(-0.02, 0.62, 'out', 0.95), { handL: -30 }, flip(a), { handR: 16, chest: 3, head: { rot: 6, ty: -0.01 } })],
      [0.2, p(flip(b), { handR: -60 }), 'out'], [0.4, p(flip(a), { handR: 16 })], [0.6, p(flip(b), { handR: -60, head: { rot: 9, ty: -0.012 } }), 'out'], [0.8, p(flip(a), { handR: 16 })], [1.2, p(flip(a), { handR: 12, chest: 2, head: { rot: 7, ty: -0.01 } })],
    ]),
    ...hipDrop(d, true, [[0, 0.01], [0.8, 0.03]], [[0, -0.03], [0.8, -0.04]]), ...posed(d, true, [[0, p({ browL: { rot: 10, ty: 0.01 }, browR: { rot: 0, ty: -0.03 } })], [0.8, p({ browL: { rot: 12, ty: 0.014 }, browR: { rot: 0, ty: -0.036 } })]]),
    ...posed(d, true, [[0, { earL: 4, earR: -12 }], [0.8, { earL: 0, earR: -18 }]]), ...wag(d, 12, 2, 18),
  ];
  return make('taunt', '挑発', VIEWS, d, true, tracks, [...farArmFront(), zAt('handL', [[0, -100]])], BAT);
}

function blast(): RigAnimation {
  const d = 1.2;
  // 胸の前で気を集めて、両手を大きく開いて放つ
  const gather = p(wide(0.16, 12), sym(reach(0.3, 0.42, 'out')), sym({ handL: { rot: -10, sx: 1, sy: 1 } }), { chest: { rot: 0, sy: 0.96 }, head: { rot: 0, ty: 0.05 } }, brow(16));
  const push = p(wide(0.18, 18), sym(reach(-1.0, 0.1, 'in')), sym({ handL: { rot: 30, sx: 1.25, sy: 1.25 } }), { chest: { rot: 0, sy: 1.03 }, head: { rot: 0, ty: -0.01 } }, brow(24));
  const tracks = posed(d, false, [[0, REST], [0.32, gather, 'out'], [0.5, p(gather, { chest: { rot: 0, sy: 0.93 } })], [0.6, push, 'in'], [0.68, p(push, { chest: { rot: 0, sy: 1.0 } })], [0.95, push], [1.17, REST]]);
  tracks.push(...posed(d, false, [[0, REST], [0.4, p(sym({ earL: -14 }), { tail: 24 })], [0.62, p(sym({ earL: -44 }), { tail: -10, tailMid: -8 }), 'out'], [0.95, p(sym({ earL: -36 }), { tail: 0 })], [1.17, REST]]));
  tracks.push(jawOpen('front', [{ t: 0, v: 0 }, { t: 0.52, v: 0 }, { t: 0.6, v: 0.05 }, { t: 0.95, v: 0.045 }, { t: 1.08, v: 0 }]));
  return make('blast', '力を放つ', VIEWS, d, false, tracks, [...frontAt(0.1, 1.08, 'armUpperR', 'armLowerR', 'handR', 'armLowerL', 'handL'), mouth([[0.54, 'open'], [1.02, null]])], BAT);
}

function knockback(): RigAnimation {
  const d = 1.0;
  // 奥へ飛ばされる: 小さくなりながら浮いて、しりもちをつく。その後は座ったまま
  const fly = p({ root: { ty: -0.3, sx: 0.86, sy: 0.86 }, hip: { ty: 0.1, tx: 0 }, legUpperL: { rot: 24, sy: 0.6, tx: 0 }, legUpperR: { rot: -24, sy: 0.6, tx: 0 }, legLowerL: { rot: -8, sy: 1.1 }, legLowerR: { rot: 8, sy: 1.1 }, footL: { sx: 1.2, sy: 1.2 }, footR: { sx: 1.2, sy: 1.2 }, chest: { rot: -5, sy: 0.88 }, head: { rot: 6, ty: 0.05, sy: 1.1 } }, sym(reach(-0.72, 0.06, 'out', 0.8)), sym({ handL: 20 }));
  const sat = p({ root: { ty: 0, sx: 0.86, sy: 0.86 }, hip: { ty: 0.77, tx: 0 }, legUpperL: { rot: 62, sy: 0.5, tx: 0 }, legUpperR: { rot: -62, sy: 0.5, tx: 0 }, legLowerL: { rot: -40, sy: 0.62 }, legLowerR: { rot: 40, sy: 0.62 }, footL: { sx: 1.25, sy: 1.5 }, footR: { sx: 1.25, sy: 1.5 }, chest: { rot: 4, sy: 0.94 }, head: { rot: -7, ty: 0.05, sy: 1.04 } }, sym(reach(-0.42, 0.74, 'out')), sym({ handL: 30 }));
  const tracks = posed(d, false, [[0, REST], [0.07, { chest: { rot: 0, sy: 0.93 }, head: { rot: 0, ty: 0.06, sy: 1.05 } }, 'out'], [0.3, fly, 'out'], [0.58, sat, 'in'], [0.68, p(sat, { chest: { rot: 3, sy: 0.86 }, head: { rot: -10, ty: 0.09, sy: 1.1 } }), 'out'], [0.84, sat]]);
  tracks.push(...posed(d, false, [[0, REST], [0.1, p(sym({ earL: -40 }), { tail: 20 }), 'out'], [0.6, p(sym({ earL: -20 }), { tail: 10 })], [0.84, p(sym({ earL: -36 }), { tail: 14 })]]));
  return make('knockback', '吹き飛ぶ', VIEWS, d, false, tracks, [...eyes([[0.04, 'closed'], [0.3, null], [0.58, 'closed'], [0.9, null]]), mouth([[0.05, 'open'], [0.74, null]]), ...farArmFront()], { group: 'battle' });
}

// ---- 斜めの歩き・走り ---------------------------------------------------------------------------
// 斜め右を向いて進む: 横向きの歩きを、画面の横の動きだけ小さくした物。手前 = 左（L）・前 = 画面の右（負の回転）。

interface Gait { id: string; name: string; dur: number; swing: number; knee: number; flex: number; lean: number; arm: number; elbow: number; bob: (p: number) => number; short: number; tail: number }
function gait(s: Gait): RigAnimation {
  const d = s.dur;
  const wrap = (q: number): number => q - Math.floor(q);
  const swingU = (q: number): number | null => { const w = wrap(q); return w >= 0.75 ? (w - 0.75) / 0.5 : w < 0.25 ? (w + 0.25) / 0.5 : null; };
  const thigh = (q: number): number => -s.swing * sin(TAU * q);
  const knee = (q: number): number => { const u = swingU(q); return u !== null ? s.knee * sin(Math.PI * u ** 0.75) : s.flex * sin(Math.PI * (wrap(q) - 0.25) / 0.5); };
  // 斜めなので、前後に出した脚は少し短く見える
  const near = (q: number): number => 1 - s.short * Math.abs(sin(TAU * q));
  const armRot = (q: number): number => s.arm * sin(TAU * q);
  const both = (l: string, r: string, prop: 'rot' | 'sy', fn: (q: number) => number): BoneTrack[] => [loop(l, prop, d, fn), loop(r, prop, d, (q) => fn(q + 0.5))];
  return make(s.id, s.name, ['quarter'], d, true, [
    loop('hip', 'ty', d, s.bob), loop('hip', 'rot', d, (q) => 1.6 * sin(TAU * q)),
    loop('chest', 'rot', d, (q) => s.lean - 2 * sin(TAU * q)), loop('head', 'rot', d, (q) => -0.6 * s.lean + 1.2 * sin(TAU * q + 1)),
    ...both('legUpperL', 'legUpperR', 'rot', thigh), ...both('legUpperL', 'legUpperR', 'sy', near), ...both('legLowerL', 'legLowerR', 'rot', knee),
    ...both('footL', 'footR', 'rot', (q) => -0.75 * (thigh(q) + knee(q))),
    ...both('armUpperL', 'armUpperR', 'rot', armRot), ...both('armLowerL', 'armLowerR', 'rot', (q) => -(s.elbow + 0.5 * s.elbow * pos(-sin(TAU * q)))),
    loop('earL', 'rot', d, (q) => -3 + 4 * sin(2 * TAU * q)), loop('earR', 'rot', d, (q) => 3 - 4 * sin(2 * TAU * q)),
    ...wag(d, s.tail, 1, s.tail * 0.8),
  ], [], { lock: s.id === 'quarter-walk' });
}
const quarterWalk = (): RigAnimation => gait({ id: 'quarter-walk', name: '歩き', dur: 0.95, swing: 17, knee: 34, flex: 5, lean: 3, arm: 17, elbow: 10, short: 0.05, tail: 9, bob: (q) => 0.018 - 0.018 * cos(2 * TAU * q) });
const quarterRun = (): RigAnimation => gait({ id: 'quarter-run', name: '走り', dur: 0.52, swing: 31, knee: 82, flex: 12, lean: 10, arm: 32, elbow: 66, short: 0.1, tail: 14, bob: (q) => -0.04 + 0.05 * cos(2 * TAU * q) });

export const BATTLE_PRESETS: readonly RigAnimation[] = [
  stance(), punch(), kick(), dodge(), aim(), shoot(), charge(), blast(), taunt(), victory(), knockback(),
];
export const BATTLE_QUARTER_FORMS: readonly RigAnimation[] = [victoryQuarter()];
export const QUARTER_PRESETS: readonly RigAnimation[] = [quarterWalk(), quarterRun()];
