// 演技・会話・感情・動物のしぐさ（正面と斜めで共有）。数の約束は front.ts と同じ（左 = 画面の左・腕を外へ = 左は正）。
// 耳としっぽのトラックは、その絵が無いキャラクターでは何も起きない（骨だけが動く）。
import type { BoneTrack, RigAnimation, RigView, SlotTrack } from '../types.ts';
import { LEG_RATIO, REST, TAU, Z_FRONT, flip, jawOpen, loop, make, mouthFlap, posed, reach, reshaped, sym, tagAlways, zAt } from './dsl.ts';
import type { MakeOpts, PoseKey, PoseSpec } from './dsl.ts';

const sin = Math.sin;
const VIEWS: readonly RigView[] = ['front', 'quarter'];
const ACT: MakeOpts = { group: 'act' };
const EMO: MakeOpts = { group: 'emotion' };
const ANI: MakeOpts = { group: 'animal' };

/** 斜めでは奥（右）の腕が胴の後ろに居るので、体の前へ出す動きでは胴より前・頭より後ろへ上げる（正面では元の順のまま）。 */
export const Z_FAR = 55;
export const farArmFront = (): SlotTrack[] => ['armUpperR', 'armLowerR', 'handR'].map((s) => zAt(s, [[0, Z_FAR]]));
const handsFront = (sides: string, z = Z_FRONT): SlotTrack[] => [...sides].flatMap((s) => ['armLower' + s, 'hand' + s].map((x) => zAt(x, [[0, z]])));
const closedEyes = (): SlotTrack[] => [tagAlways('eyeL', 'closed'), tagAlways('eyeR', 'closed')];

/** 腰を下げた分だけ脚を縮めて足を地面に残す（腰の ty のコマの並びから）。 */
export function hipDrop(d: number, isLoop: boolean, keys: readonly (readonly [number, number])[], hipTx: readonly (readonly [number, number])[] = []): BoneTrack[] {
  const at = (t: number, v: number, b: string, p: 'ty' | 'sy' | 'tx'): PoseKey => [t, { [b]: { [p]: v } } as PoseSpec];
  const out = posed(d, isLoop, keys.map(([t, v]) => at(t, v, 'hip', 'ty')));
  for (const b of ['legUpperL', 'legUpperR']) out.push(...posed(d, isLoop, keys.map(([t, v]) => at(t, 1 - v / LEG_RATIO, b, 'sy'))));
  if (hipTx.length) {
    out.push(...posed(d, isLoop, hipTx.map(([t, v]) => at(t, v, 'hip', 'tx'))));
    for (const b of ['legUpperL', 'legUpperR']) out.push(...posed(d, isLoop, hipTx.map(([t, v]) => at(t, -v, b, 'tx'))));
  }
  return out;
}
const p = (...list: PoseSpec[]): PoseSpec => Object.assign({}, ...list) as PoseSpec;
const earsUp = sym({ earL: 9 });
const earsBack = sym({ earL: -34 });
const earsLow = sym({ earL: -52 });

/** しっぽを振る。amp = 度・n = 1 周に振る回数・base = 上げる角度。 */
export function wag(d: number, amp: number, n: number, base = 0): BoneTrack[] {
  const N = Math.max(24, n * 12);
  return [
    loop('tail', 'rot', d, (q) => base + amp * sin(TAU * n * q), N),
    loop('tailMid', 'rot', d, (q) => amp * 0.7 * sin(TAU * n * q - 0.9), N),
    loop('tailTip', 'rot', d, (q) => amp * 0.8 * sin(TAU * n * q - 1.8), N),
  ];
}

// ---- 会話 -------------------------------------------------------------------------------------

function talk(): RigAnimation {
  const d = 2.8;
  const m = mouthFlap('front', d, [0.12, 0.26, 0.38, 0.5, 0.6, 0.82, 1.12, 1.24, 1.36, 1.5, 1.62, 1.72, 1.86, 2.1]);
  const low = reach(-0.42, 0.88, 'in'); const mid = reach(-0.56, 0.6, 'in'); const out = reach(-0.66, 0.42, 'in');
  const tracks = [
    ...posed(d, true, [
      [0, p(flip(low), { handR: 4, chest: 0, head: 0 })],
      [0.35, p(flip(mid), { handR: 12, chest: -1.2, head: -3 }), 'out'],
      [0.7, p(flip(out), { handR: -6, chest: -2, head: 2 })],
      [1.05, p(flip(mid), { handR: 14, chest: -1.2, head: 3.5 })],
      [1.45, p(flip(out), { handR: -10, chest: -2, head: -1.5 }), 'out'],
      [1.9, p(flip(mid), { handR: 10, chest: -0.8, head: -3 })],
      [2.35, p(flip(low), { handR: 4, chest: 0.6, head: 1.5 })],
    ]),
    loop('head', 'ty', d, (q) => 0.008 + 0.008 * sin(TAU * 3 * q)),
    loop('armUpperL', 'rot', d, (q) => 3 + 1.5 * sin(TAU * q)),
    ...posed(d, true, [[0, sym({ earL: 0 })], [0.4, sym({ earL: 7 })], [1.2, sym({ earL: 1 })], [1.5, sym({ earL: 8 })], [2.2, sym({ earL: 0 })]]),
    ...m.tracks,
  ];
  return make('talk', '話す', VIEWS, d, true, tracks, [...m.slotTracks, ...farArmFront()], ACT);
}

function talkBig(): RigAnimation {
  const d = 2.4;
  const m = mouthFlap('front', d, [0.08, 0.2, 0.28, 0.42, 0.5, 0.72, 0.88, 1.0, 1.1, 1.3, 1.42, 1.54, 1.62, 1.9, 2.02, 2.2], 1.5);
  const open = reach(-0.52, 0.3, 'in'); const chest = reach(0.12, 0.42); const up = reach(-0.42, -0.1, 'in');
  const tracks = [
    ...posed(d, true, [
      [0, p(sym(chest), sym({ handL: 10 }), { chest: 0, head: 3 })],
      [0.3, p(sym(open), sym({ handL: 10 }), { chest: -1.5, head: -3 }), 'out'],
      [0.62, p(sym(open), sym({ handL: 2 }), { chest: 1.5, head: 2 })],
      [0.9, p(sym(chest), sym({ handL: 6 }), { chest: 2, head: 4 }), 'out'],
      [1.2, p(chest, flip(up), { handL: 6, handR: 12, chest: -3, head: -4 }), 'out'],
      [1.38, p(chest, flip(reach(-0.4, 0.06, 'in')), { handL: 6, handR: 26, chest: -1, head: -1 })],
      [1.56, p(chest, flip(up), { handL: 8, handR: 10, chest: -3, head: -4 })],
      [1.95, p(sym(open), sym({ handL: 8 }), { chest: 0, head: 2 })],
    ]),
    ...hipDrop(d, true, [[0, 0.01], [0.3, 0.03], [0.9, 0.012], [1.2, 0.036], [1.95, 0.02]]),
    loop('head', 'ty', d, (q) => 0.01 + 0.01 * sin(TAU * 4 * q)),
    ...posed(d, true, [[0, sym({ earL: 4 })], [0.3, sym({ earL: 11 })], [1, sym({ earL: 2 })], [1.3, sym({ earL: 12 })], [2, sym({ earL: 3 })]]),
    ...wag(d, 7, 2, 10),
    ...m.tracks,
  ];
  return make('talk-big', '熱弁', VIEWS, d, true, tracks, [...m.slotTracks, ...farArmFront()], ACT);
}

function think(): RigAnimation {
  const d = 3;
  const chin = reach(0.17, 0.02); const under = reach(0.34, 0.42);
  const tracks = [
    ...posed(d, true, [
      [0, p(flip(chin), under, { handR: 14, handL: -30, chest: 1.5, head: 6 })],
      [0.9, p(flip(reach(0.17, 0.04)), under, { handR: 9, handL: -30, chest: 1, head: 8 })],
      [1.7, p(flip(chin), under, { handR: 16, handL: -30, chest: 2, head: 4 })],
      [2.3, p(flip(reach(0.17, 0.03)), under, { handR: 10, handL: -30, chest: 1.8, head: 3 })],
    ]),
    loop('head', 'ty', d, (q) => 0.014 + 0.004 * sin(TAU * q)),
    ...posed(d, true, [[0, { earL: 0, earR: 0 }], [1.2, { earL: -10, earR: 3 }], [1.5, { earL: 4, earR: 0 }], [2.4, { earL: 0, earR: 12 }], [2.6, { earL: 0, earR: -3 }]]),
    ...posed(d, true, [[0, { gaze: { tx: 0.45, ty: -0.7 } }], [1.1, { gaze: { tx: 0.55, ty: -0.75 } }], [1.4, { gaze: { tx: -0.4, ty: -0.7 } }, 'out'], [2.5, { gaze: { tx: -0.45, ty: -0.7 } }]]),
    ...wag(d, 6, 1, -4),
  ];
  return make('think', '考える', VIEWS, d, true, tracks, [...farArmFront(), zAt('armLowerL', [[0, 30]]), zAt('handL', [[0, 30]]), zAt('handR', [[0, Z_FRONT]])], ACT);
}

function point(): RigAnimation {
  const d = 1.6;
  const wind = p({ armUpperR: 12, armLowerR: 78, handR: 0 }, { chest: 3, head: 2, armUpperL: 4 });
  const out: PoseSpec = { armUpperR: -78, armLowerR: -6, handR: -4, chest: -5, head: -3, armUpperL: 10 };
  const tracks = posed(d, false, [
    [0, REST], [0.24, wind, 'out'], [0.44, out, 'out'], [0.52, { armUpperR: -73, armLowerR: -4, handR: 2, chest: -4 }], [0.62, { armUpperR: -77, armLowerR: -5, handR: -3, chest: -4.5 }],
    [1.08, { armUpperR: -76, armLowerR: -5, handR: -2, chest: -4.5, head: -4, armUpperL: 9 }], [1.36, REST],
  ]);
  tracks.push(...hipDrop(d, false, [[0, 0], [0.24, 0.02], [0.44, 0.035], [1.08, 0.03], [1.36, 0]]));
  tracks.push(...posed(d, false, [[0, REST], [0.44, p(earsUp, { tail: 16 }), 'out'], [1.08, p(earsUp, { tail: 14 })], [1.36, REST]]));
  return make('point', '指さす', VIEWS, d, false, tracks, farArmFront(), ACT);
}

function shrug(): RigAnimation {
  const d = 1.6;
  const arm = reach(-0.44, 0.3, 'in');
  const up = p(sym({ armUpperL: { ...arm.armUpperL, ty: -0.05 }, armLowerL: arm.armLowerL, handL: 34 }), { head: { rot: 9, ty: 0.02 }, chest: { rot: -1.5, sy: 1.015 } });
  const tracks = posed(d, false, [
    [0, REST], [0.3, up, 'out'], [0.45, p(up, { head: { rot: 11, ty: 0.026 } })], [0.95, p(up, { head: { rot: 8, ty: 0.022 } })], [1.32, REST],
  ]);
  tracks.push(...posed(d, false, [[0, REST], [0.3, p(sym({ earL: -20 }), { tail: -10 }), 'out'], [0.95, sym({ earL: -18 })], [1.3, REST]]));
  return make('shrug', '肩をすくめる', VIEWS, d, false, tracks, [], ACT);
}

/**
 * 斜めの形: PSD から来たキャラは、奥の手（50）が後ろ髪（60）より後ろに描かれるので、頭の大きい素体では、開いた奥の手が髪に隠れる。
 * 手を開いている間だけ、手と持ち物を後ろ髪より前へ出す（素体の順の 94・95 では、足しても腰 110 と胴より後ろのまま = 見た目は変わらない）。
 */
function shrugQuarter(): RigAnimation {
  return reshaped(shrug(), [], ['handR', 'itemR'].map((s) => zAt(s, [[0, 0], [0.2, 14], [1.08, 0]])));
}

function bow(): RigAnimation {
  const d = 1.9;
  // 正面の礼: 胴を縮めて前へ倒れて見せる・頭は下がって大きく見える。腕は体の横のまま（肩が下がった分だけ付いてくる）
  // 頭と腕は胸の子なので、胸の縮みを打ち消す（頭はつぶさない）
  const K = 0.72;
  const deep: PoseSpec = { chest: { sy: K }, head: { rot: 0, ty: 0.2, sy: 0.94 / K, sx: 1.05 }, armUpperL: { rot: -5, sy: 0.96 / K }, armUpperR: { rot: 5, sy: 0.96 / K } };
  const tracks = posed(d, false, [
    [0, REST], [0.12, { chest: { sy: 1.015 }, head: { rot: 0, ty: -0.006, sy: 1, sx: 1 } }],
    [0.55, deep, 'out'], [1.02, { ...deep, head: { rot: 0, ty: 0.206, sy: 0.93 / K, sx: 1.055 } }], [1.6, REST],
  ]);
  tracks.push(...posed(d, false, [[0, REST], [0.6, p(earsBack, { tail: 12 })], [1.02, p(earsBack, { tail: 12 })], [1.55, REST]]));
  return make('bow', 'お辞儀', VIEWS, d, false, tracks, [
    { slot: 'eyeL', tags: [{ t: 0.38, tag: 'closed' }, { t: 1.25, tag: null }] }, { slot: 'eyeR', tags: [{ t: 0.38, tag: 'closed' }, { t: 1.25, tag: null }] },
  ], ACT);
}

function armsCrossed(): RigAnimation {
  const d = 3;
  const l = reach(0.45, 0.4); const r = reach(0.4, 0.48);
  const tracks = [
    ...posed(d, true, [
      [0, p(l, flip(r), { handL: -6, handR: 4, chest: { rot: 0, sy: 1 }, head: 2 })],
      [1.0, p(l, flip(r), { handL: -4, handR: 6, chest: { rot: 0.4, sy: 1.012 }, head: -2 })],
      [1.8, p(l, flip(r), { handL: -6, handR: 0, chest: { rot: 0, sy: 1 }, head: -3 })],
      [2.0, p(l, flip(r), { handL: -6, handR: 8, chest: { rot: 0, sy: 1 }, head: -3 })],
      [2.2, p(l, flip(r), { handL: -6, handR: 0, chest: { rot: 0, sy: 1 }, head: -2 })],
      [2.4, p(l, flip(r), { handL: -6, handR: 6, chest: { rot: 0, sy: 1 }, head: 1 })],
    ]),
    ...hipDrop(d, true, [[0, 0.006], [1.5, 0.014]], [[0, 0.012], [1.5, 0.018]]),
    ...posed(d, true, [[0, sym({ earL: -6 })], [1.5, sym({ earL: -10 })]]),
    ...wag(d, 9, 2, 4),
  ];
  return make('arms-crossed', '腕を組む', VIEWS, d, true, tracks, [
    zAt('armUpperR', [[0, Z_FAR]]), zAt('armLowerR', [[0, Z_FAR]]), zAt('handR', [[0, Z_FAR - 80]]), zAt('armLowerL', [[0, 20]]), zAt('handL', [[0, 30]]),
  ], ACT);
}

function clap(): RigAnimation {
  const d = 0.8;
  // 閉じた形から、ひじを軸に前腕を開く（肩は少しだけ）
  const shut = reach(0.16, 0.22);
  const swing = (dg: number): PoseSpec => ({ armUpperL: { rot: shut.armUpperL.rot + 0.12 * dg, sy: shut.armUpperL.sy }, armLowerL: { rot: shut.armLowerL.rot - dg, sy: shut.armLowerL.sy } });
  const open = swing(42); const half = swing(18);
  const tracks = [
    ...posed(d, true, [
      [0, p(sym(shut), sym({ handL: -12 }), { chest: 0, head: 1 })],
      [0.1, p(sym(half), sym({ handL: 4 }))],
      [0.22, p(sym(open), sym({ handL: 14 }), { chest: -0.6, head: -2 }), 'in'],
      [0.4, p(sym(shut), sym({ handL: -12 }), { chest: 0, head: -1 }), 'out'],
      [0.5, p(sym(half), sym({ handL: 4 }))],
      [0.62, p(sym(open), sym({ handL: 14 }), { chest: 0.6, head: 2 }), 'in'],
    ]),
    ...hipDrop(d, true, [[0, 0.016], [0.2, 0], [0.4, 0.016], [0.6, 0]]),
    ...sym2(d, 5, 2), ...wag(d, 12, 2, 14),
  ];
  return make('clap', '拍手', VIEWS, d, true, tracks, farArmFront(), ACT);
}
/** 両耳を小さくはずませる。 */
function sym2(d: number, amp: number, n: number): BoneTrack[] {
  return [loop('earL', 'rot', d, (q) => amp * sin(TAU * n * q)), loop('earR', 'rot', d, (q) => -amp * sin(TAU * n * q))];
}

function lookAround(): RigAnimation {
  const d = 3.2;
  const L: PoseSpec = { head: { rot: -7, tx: -0.045 }, chest: -2 }; const R: PoseSpec = { head: { rot: 7, tx: 0.045 }, chest: 2 };
  const face = (x: number, s: number): PoseSpec => Object.fromEntries([['eyeL', x], ['eyeR', x], ['browL', x], ['browR', x], ['mouth', x * 0.8]].map(([b, v]) => [b, { tx: (v as number) * s }])) as PoseSpec;
  const tracks = [
    ...posed(d, true, [
      [0, p({ head: { rot: 0, tx: 0 }, chest: 0 }, face(0, 1))], [0.45, p(L, face(-1, 0.022)), 'out'], [1.1, p(L, face(-1, 0.022))],
      [1.7, p(R, face(1, 0.022)), 'out'], [2.5, p(R, face(1, 0.022))], [2.95, p({ head: { rot: 0, tx: 0 }, chest: 0 }, face(0, 1))],
    ]),
    ...posed(d, true, [[0, { earL: 0, earR: 0 }], [0.5, { earL: -14, earR: 8 }], [1.1, { earL: -12, earR: 6 }], [1.75, { earL: -8, earR: 14 }], [2.5, { earL: -6, earR: 12 }], [2.95, { earL: 0, earR: 0 }]]),
    // 目が先に行って、顔の向きが付いて行く
    ...posed(d, true, [
      [0, { faceTurn: { tx: 0 }, gaze: { tx: 0 } }], [0.18, { faceTurn: { tx: -0.1 }, gaze: { tx: -0.8 } }, 'out'], [0.5, { faceTurn: { tx: -0.6 }, gaze: { tx: -0.5 } }, 'out'], [1.1, { faceTurn: { tx: -0.6 }, gaze: { tx: -0.5 } }],
      [1.3, { faceTurn: { tx: -0.35 }, gaze: { tx: 0.7 } }, 'out'], [1.75, { faceTurn: { tx: 0.6 }, gaze: { tx: 0.5 } }, 'out'], [2.5, { faceTurn: { tx: 0.6 }, gaze: { tx: 0.5 } }], [2.95, { faceTurn: { tx: 0 }, gaze: { tx: 0 } }],
    ]),
    ...wag(d, 6, 1, 6),
  ];
  return make('look-around', '見回す', VIEWS, d, true, tracks, [], ACT);
}

function beckon(): RigAnimation {
  const d = 1.4;
  const base = reach(-0.3, 0.02, 'in');
  const tracks = [
    ...posed(d, true, [
      [0, p(flip(base), { handR: 14, head: -5, chest: -2 })],
      [0.18, p(flip(reach(-0.2, 0.06, 'in')), { handR: -70 }), 'out'],
      [0.36, p(flip(base), { handR: 14 })],
      [0.54, p(flip(reach(-0.2, 0.06, 'in')), { handR: -70 }), 'out'],
      [0.72, p(flip(base), { handR: 14, head: -7, chest: -2.5 })],
      [1.1, p(flip(reach(-0.31, 0.01, 'in')), { handR: 10 })],
    ]),
    loop('armUpperL', 'rot', d, (q) => 4 + sin(TAU * q)),
    ...posed(d, true, [[0, sym({ earL: 6 })], [0.7, sym({ earL: 10 })]]), ...wag(d, 8, 2, 12),
  ];
  return make('beckon', '手招き', VIEWS, d, true, tracks, farArmFront(), ACT);
}

// ---- 感情 -------------------------------------------------------------------------------------

function laugh(): RigAnimation {
  const d = 1.2;
  const k = 4; const N = 48;
  const belly = reach(0.34, 0.6); const belly2 = reach(0.3, 0.66);
  const tracks = [
    ...posed(d, true, [[0, p(belly, flip(belly2), { handL: -20, handR: 20 })], [0.6, p(reach(0.33, 0.57), flip(reach(0.31, 0.63)), { handL: -16, handR: 16 })]]),
    loop('chest', 'rot', d, (q) => -3 + 1.6 * sin(TAU * q), N),
    loop('chest', 'sy', d, (q) => 1 + 0.018 * sin(TAU * k * q), N),
    loop('head', 'rot', d, (q) => -8 + 3 * sin(TAU * q + 0.6), N),
    loop('head', 'ty', d, (q) => -0.012 + 0.016 * sin(TAU * k * q + 0.8), N),
    ...hipDrop(d, true, Array.from({ length: 8 }, (_, i) => [(d * i) / 8, i % 2 ? 0.03 : 0.012] as const)),
    jawOpen('front', 0.045),
    ...sym2(d, 6, 4), ...wag(d, 10, 2, 16),
  ];
  return make('laugh', '笑う', VIEWS, d, true, tracks, [tagAlways('mouth', 'open'), ...closedEyes(), ...farArmFront()], EMO);
}

function angry(): RigAnimation {
  const d = 1.0;
  const fist = reach(-0.16, 0.62);
  const tracks = [
    ...posed(d, true, [
      [0, p(sym(fist), sym({ handL: -26, browL: { rot: 20, ty: 0.03 } }), { head: { rot: 0, ty: 0.02 } })],
      [0.5, p(sym(reach(-0.18, 0.59)), sym({ handL: -30, browL: { rot: 24, ty: 0.034 } }), { head: { rot: 0, ty: 0.028 } })],
    ]),
    loop('chest', 'tx', d, (q) => 0.006 * sin(TAU * 8 * q), 48),
    loop('chest', 'sy', d, (q) => 1.01 + 0.012 * sin(TAU * q)),
    loop('head', 'tx', d, (q) => 0.006 * sin(TAU * 8 * q + 1.2), 48),
    ...sym3(d, ['legUpperL', 'legUpperR'], 7), ...sym3(d, ['legLowerL', 'legLowerR'], -7),
    ...hipDrop(d, true, [[0, 0.03], [0.5, 0.036]]),
    ...posed(d, true, [[0, sym({ earL: -40 })], [0.5, sym({ earL: -46 })]]),
    ...wag(d, 5, 3, 30),
  ];
  return make('angry', '怒る', VIEWS, d, true, tracks, [], EMO);
}
const sym3 = (d: number, b: [string, string], v: number): BoneTrack[] => [loop(b[0], 'rot', d, () => v, 2), loop(b[1], 'rot', d, () => -v, 2)];

function sad(): RigAnimation {
  const d = 3;
  const tracks = [
    ...posed(d, true, [
      [0, p(sym({ armUpperL: -5, armLowerL: -4, handL: -4, browL: { rot: -16, ty: -0.008 } }), { chest: { rot: 1, sy: 0.965 }, head: { rot: 6, ty: 0.07, sy: 1.01 } })],
      [1.4, p(sym({ armUpperL: -6, armLowerL: -5, handL: -6, browL: { rot: -19, ty: -0.01 } }), { chest: { rot: 1.4, sy: 0.945 }, head: { rot: 8, ty: 0.086, sy: 1.02 } })],
    ]),
    ...hipDrop(d, true, [[0, 0.012], [1.4, 0.022]]),
    ...posed(d, true, [[0, p(earsLow, { tail: -26, tailMid: -16, tailTip: -22 })], [1.4, p(sym({ earL: -58 }), { tail: -30, tailMid: -18, tailTip: -26 })]]),
  ];
  return make('sad', '落ち込む', VIEWS, d, true, tracks, [], EMO);
}

function surprise(): RigAnimation {
  const d = 1.3;
  const up = reach(-0.3, -0.04, 'in');
  const big = (k: number): PoseSpec => ({ eyeL: { sx: k, sy: k }, eyeR: { sx: k, sy: k } });
  const pop = p(sym(up), sym({ handL: -4, browL: { ty: -0.05 } }), big(1.18), { root: { ty: -0.09 }, chest: { rot: -3, sy: 1.04 }, head: { rot: -4, ty: -0.025 } });
  const tracks = posed(d, false, [
    [0, REST], [0.08, { root: { ty: 0 }, chest: { rot: 0, sy: 0.97 }, head: { rot: 0, ty: 0.012 } }], [0.2, pop, 'out'],
    [0.32, p(sym(reach(-0.28, 0.02, 'in')), sym({ handL: -10, browL: { ty: -0.045 } }), big(1.14), { root: { ty: 0 }, chest: { rot: -3, sy: 1.0 }, head: { rot: -4, ty: 0 } }), 'in'],
    [0.8, p(sym(reach(-0.28, 0.03, 'in')), sym({ handL: -12, browL: { ty: -0.04 } }), big(1.12), { root: { ty: 0 }, chest: { rot: -2.6, sy: 1.0 }, head: { rot: -3, ty: 0 } })], [1.1, REST],
  ]);
  tracks.push(...posed(d, false, [[0, REST], [0.2, p(sym({ earL: 14 }), { tail: 44, tailMid: 10 }), 'out'], [0.8, p(sym({ earL: 12 }), { tail: 34, tailMid: 8 })], [1.1, REST]]));
  tracks.push(jawOpen('front', [{ t: 0, v: 0 }, { t: 0.1, v: 0 }, { t: 0.2, v: 0.05 }, { t: 0.8, v: 0.045 }, { t: 1.0, v: 0 }]));
  return make('surprise', '驚く', VIEWS, d, false, tracks, [{ slot: 'mouth', tags: [{ t: 0.12, tag: 'open' }, { t: 0.95, tag: null }] }, ...farArmFront()], EMO);
}

function shy(): RigAnimation {
  const d = 2.4;
  const cheek = reach(0.08, -0.26, 'out', 0.45); const hold = reach(0.34, 0.62);
  const tracks = [
    ...posed(d, true, [
      [0, p(hold, flip(cheek), { handL: -20, handR: 10, chest: 2, head: { rot: 10, ty: 0.02 } })],
      [0.6, p(hold, flip(reach(0.1, -0.24, 'out', 0.45)), { handL: -20, handR: 4, chest: 3.4, head: { rot: 12, ty: 0.026 } })],
      [1.2, p(hold, flip(cheek), { handL: -20, handR: 12, chest: 1, head: { rot: 9, ty: 0.02 } })],
      [1.8, p(hold, flip(reach(0.1, -0.24, 'out', 0.45)), { handL: -20, handR: 4, chest: 3, head: { rot: 12, ty: 0.026 } })],
    ]),
    ...hipDrop(d, true, [[0, 0.02], [0.6, 0.012], [1.2, 0.02], [1.8, 0.012]], [[0, -0.02], [0.6, 0.02], [1.2, -0.02], [1.8, 0.02]]),
    ...posed(d, true, [[0, p(sym({ earL: -24 }))], [1.2, sym({ earL: -32 })]]),
    ...wag(d, 13, 3, 6),
  ];
  return make('shy', '照れる', VIEWS, d, true, tracks, [...farArmFront().slice(0, 1), ...handsFront('R'), zAt('armLowerL', [[0, 25]]), zAt('handL', [[0, 25]]), ...closedEyes()], EMO);
}

function scared(): RigAnimation {
  const d = 1.2;
  const N = 48;
  const hug = reach(0.3, 0.3);
  const tracks = [
    ...posed(d, true, [
      [0, p(sym(hug), sym({ handL: -20, browL: { rot: -18, ty: -0.02 } }), { chest: { sy: 0.96 }, head: { rot: 0, ty: 0.04 } })],
      [0.6, p(sym(reach(0.31, 0.27)), sym({ handL: -24, browL: { rot: -20, ty: -0.022 } }), { chest: { sy: 0.95 }, head: { rot: 0, ty: 0.05 } })],
    ]),
    loop('root', 'tx', d, (q) => 0.007 * sin(TAU * 12 * q), 72),
    loop('head', 'tx', d, (q) => 0.006 * sin(TAU * 12 * q + 1.5), 72),
    loop('chest', 'rot', d, (q) => 0.8 * sin(TAU * 6 * q), N),
    loop('legUpperL', 'rot', d, () => 4, 2), loop('legUpperR', 'rot', d, () => -4, 2),
    loop('legLowerL', 'rot', d, (q) => -11 + 1.2 * sin(TAU * 12 * q), 72), loop('legLowerR', 'rot', d, (q) => 11 + 1.2 * sin(TAU * 12 * q), 72),
    ...hipDrop(d, true, [[0, 0.07], [0.6, 0.082]]),
    ...posed(d, true, [[0, p(sym({ earL: -56 }), { tail: -34, tailMid: -6, tailTip: 10 })], [0.6, p(sym({ earL: -60 }), { tail: -38, tailMid: -8, tailTip: 8 })]]),
  ];
  return make('scared', 'おびえる', VIEWS, d, true, tracks, farArmFront(), { ...EMO, lock: true });
}

function sleepy(): RigAnimation {
  const d = 3.6;
  const tracks = [
    ...posed(d, true, [
      [0, { chest: { rot: 0, sy: 0.99 }, head: { rot: 2, ty: 0.012 } }],
      [1.7, { chest: { rot: 3, sy: 0.965 }, head: { rot: 15, ty: 0.078 } }, 'in'],
      [2.0, { chest: { rot: 3.4, sy: 0.96 }, head: { rot: 19, ty: 0.095 } }, 'out'],
      [2.16, { chest: { rot: 0, sy: 1.0 }, head: { rot: -3, ty: -0.006 } }, 'out'],
      [2.6, { chest: { rot: 0, sy: 1.0 }, head: { rot: -1, ty: 0 } }],
    ]),
    ...posed(d, true, [[0, sym({ armUpperL: -1, armLowerL: -2 })], [2, sym({ armUpperL: -4, armLowerL: -5 })], [2.16, sym({ armUpperL: 6, armLowerL: -4 }), 'out']]),
    ...hipDrop(d, true, [[0, 0.01], [2, 0.03], [2.16, 0], [2.6, 0.006]]),
    ...posed(d, true, [[0, p(sym({ earL: -14 }), { tail: -8 })], [2, p(sym({ earL: -38 }), { tail: -26 })], [2.16, p(sym({ earL: 8 }), { tail: 8 }), 'out'], [2.6, p(sym({ earL: 0 }), { tail: 0 })]]),
  ];
  const nap = (slot: string): SlotTrack => ({ slot, tags: [{ t: 0, tag: null }, { t: 0.7, tag: 'closed' }, { t: 0.95, tag: null }, { t: 1.2, tag: 'closed' }, { t: 2.14, tag: null }, { t: 2.8, tag: 'closed' }, { t: 2.95, tag: null }] });
  return make('sleepy', '眠い', VIEWS, d, true, tracks, [nap('eyeL'), nap('eyeR')], EMO);
}

// ---- 動物のしぐさ ------------------------------------------------------------------------------

function tailWag(): RigAnimation {
  const d = 1.2;
  const tracks = [
    ...wag(d, 24, 3, 18),
    loop('hip', 'rot', d, (q) => 1.6 * sin(TAU * 3 * q), 36), loop('chest', 'rot', d, (q) => -1.2 * sin(TAU * 3 * q), 36),
    loop('legUpperL', 'rot', d, (q) => -1.6 * sin(TAU * 3 * q), 36), loop('legUpperR', 'rot', d, (q) => -1.6 * sin(TAU * 3 * q), 36),
    loop('head', 'rot', d, (q) => 4 * sin(TAU * q)), loop('head', 'ty', d, (q) => -0.004 - 0.004 * sin(TAU * 3 * q), 36),
    ...posed(d, true, [[0, sym({ armUpperL: 8, armLowerL: -14, handL: 12, earL: 6 })], [0.6, sym({ armUpperL: 10, armLowerL: -16, handL: 16, earL: 11 })]]),
    jawOpen('front', 0.025),
  ];
  return make('tail-wag', 'しっぽを振る', VIEWS, d, true, tracks, [tagAlways('mouth', 'open')], ANI);
}

function earTwitch(): RigAnimation {
  const d = 2.4;
  const tracks = [
    ...posed(d, true, [
      [0, { earL: 0, earR: 0 }], [0.5, { earL: 0 }], [0.57, { earL: -22 }, 'out'], [0.66, { earL: 6 }], [0.74, { earL: -14 }], [0.84, { earL: 0, earR: 0 }],
      [1.3, { earL: 0, earR: 0 }], [1.42, { earL: 14, earR: 20 }, 'out'], [1.85, { earL: 13, earR: 18 }], [2.05, { earL: 0, earR: 0 }],
    ]),
    ...posed(d, true, [[0, { head: 0 }], [1.3, { head: 0 }], [1.46, { head: 7 }, 'out'], [1.9, { head: 6 }], [2.2, { head: 0 }]]),
    loop('hip', 'ty', d, (q) => 0.004 - 0.004 * Math.cos(TAU * q)),
    ...wag(d, 5, 1, 2),
  ];
  return make('ear-twitch', '耳を動かす', VIEWS, d, true, tracks, [], ANI);
}

function howl(): RigAnimation {
  const d = 2.2;
  const cup = reach(0.17, -0.3, 'out', 0.45);
  // 途中でひじを外へ張る（前腕が胸の前で交わらないように）
  const lift: PoseSpec = { armUpperL: { rot: 44, sy: 0.8 }, armLowerL: { rot: -160, sy: 0.6 } };
  const hi: PoseSpec = { head: { rot: -14, ty: -0.03 }, chest: { rot: -5, sy: 1.05 } };
  const tracks = posed(d, false, [
    [0, REST], [0.35, p(sym(reach(0.05, 0.5)), sym({ handL: 0 }), { head: { rot: 8, ty: 0.05 }, chest: { rot: 3, sy: 0.96 } })],
    [0.56, p(sym(lift), sym({ handL: -6 }), { head: { rot: 0, ty: 0.02 }, chest: { rot: 0, sy: 1 } }), 'linear'],
    [0.75, p(sym(cup), sym({ handL: -12 }), hi), 'out'], [1.0, p(sym(cup), sym({ handL: -10 }), { ...hi, head: { rot: -17, ty: -0.036 } })],
    [1.45, p(sym(cup), sym({ handL: -12 }), hi)], [1.64, p(sym(lift), sym({ handL: -4 }), { head: { rot: -6, ty: -0.012 }, chest: { rot: -2, sy: 1.02 } }), 'linear'], [1.85, REST],
  ]);
  tracks.push(...posed(d, false, [[0, REST], [0.75, p(sym({ earL: -30 }), { tail: 26 }), 'out'], [1.45, p(sym({ earL: -26 }), { tail: 22 })], [1.85, REST]]));
  tracks.push(jawOpen('front', [{ t: 0, v: 0 }, { t: 0.6, v: 0 }, { t: 0.75, v: 0.055 }, { t: 1.45, v: 0.05 }, { t: 1.62, v: 0 }]));
  const eye = (slot: string): SlotTrack => ({ slot, tags: [{ t: 0.62, tag: 'closed' }, { t: 1.6, tag: null }] });
  return make('howl', '遠ぼえ', VIEWS, d, false, tracks, [{ slot: 'mouth', tags: [{ t: 0.66, tag: 'open' }, { t: 1.55, tag: null }] }, eye('eyeL'), eye('eyeR'),
    ...farArmFront().slice(0, 1), ...['armLowerR', 'handR'].map((s) => zAt(s, [[0, Z_FAR], [0.6, Z_FRONT], [1.6, Z_FAR]])), ...['armLowerL', 'handL'].map((s) => zAt(s, [[0, 0], [0.6, Z_FRONT], [1.6, 0]]))], ANI);
}

function sniff(): RigAnimation {
  const d = 1.6;
  const tracks = [
    ...posed(d, true, [
      [0, { head: { rot: -4, tx: 0.02, ty: -0.01 }, chest: 3 }], [0.5, { head: { rot: -8, tx: 0.05, ty: -0.024 }, chest: 4 }], [1.0, { head: { rot: 3, tx: 0.03, ty: 0 }, chest: 3 }],
    ]),
    loop('jaw', 'ty', d, (q) => 0.004 + 0.004 * sin(TAU * 6 * q), 48),
    loop('mouth', 'ty', d, (q) => -0.004 + 0.005 * sin(TAU * 6 * q), 48),
    loop('armUpperL', 'rot', d, () => 5, 2), loop('armUpperR', 'rot', d, () => -5, 2),
    ...posed(d, true, [[0, sym({ earL: 8 })], [0.8, sym({ earL: 3 })]]), ...wag(d, 9, 2, 8),
  ];
  return make('sniff', 'においをかぐ', VIEWS, d, true, tracks, [], ANI);
}

export const ACT_PRESETS: readonly RigAnimation[] = [
  talk(), talkBig(), think(), point(), shrug(), bow(), armsCrossed(), clap(), lookAround(), beckon(),
  laugh(), angry(), sad(), surprise(), shy(), scared(), sleepy(),
  tailWag(), earTwitch(), howl(), sniff(),
];
export const ACT_QUARTER_FORMS: readonly RigAnimation[] = [shrugQuarter()];
