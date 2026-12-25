// ゲーム用の追加の動き 6 種: しゃがみ・ガード・詠唱・泣く（正面）／倒れる・しゃがみ（横向き）。
// 約束は front.ts・side.ts と同じ（前腕・すね・手・足に tx・ty を打たない）。
// ground: 'lock' = 各コマで一番低い点を基準の足の裏の高さにそろえる（腰を落としても足が浮かない・沈まない）。
import type { BoneTrack, RigAnimation } from '../types.ts';
import { LEG_RATIO, TAU, Z_FRONT, handSlots, loop, make, once, reshaped, tagAlways, tagSpan, withTracks, zAt, zSpan } from './dsl.ts';

const sin = Math.sin;
const locked = (a: RigAnimation): RigAnimation => { a.ground = 'lock'; return a; };
/** 左の値から左右対称（rot・tx は符号が逆）の 2 本。 */
function lr(bones: [string, string], prop: 'rot' | 'tx', d: number, fn: (p: number) => number, n = 24): BoneTrack[] {
  return [loop(bones[0], prop, d, fn, n), loop(bones[1], prop, d, (p) => -fn(p), n)];
}

// ---- しゃがみ（正面・繰り返し）-------------------------------------------------------------------
// 深いしゃがみ: 太ももは手前（と外）へ向く = sy を縮め、すねは縦に近い（親の縮みを打ち消して sy を伸ばす）。
function crouch(): RigAnimation {
  const d = 1.2;
  const UP = 0.6; // 太ももの縮み（手前へ向く）
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, (p) => 0.4 + 0.012 * sin(TAU * p)),
    loop('chest', 'rot', d, (p) => 0.8 * sin(TAU * p + 1)),
    loop('chest', 'sy', d, (p) => 0.97 + 0.008 * sin(TAU * p)),
    loop('head', 'ty', d, (p) => 0.012 + 0.005 * sin(TAU * p + 0.6)),
    loop('head', 'rot', d, (p) => 1.2 * sin(TAU * p + 0.4)),
    ...['legUpperL', 'legUpperR'].map((b) => loop(b, 'sy', d, (p) => UP + 0.01 * sin(TAU * p))),
    ...['legLowerL', 'legLowerR'].map((b) => loop(b, 'sy', d, () => 1 / UP - 0.07)),
    ...lr(['legUpperL', 'legUpperR'], 'rot', d, () => 38),
    ...lr(['legLowerL', 'legLowerR'], 'rot', d, () => -38),
    // 腕は体の前へ垂らす（膝の上あたり）
    ...lr(['armUpperL', 'armUpperR'], 'rot', d, (p) => 14 + 1.5 * sin(TAU * p + 0.5)),
    ...lr(['armLowerL', 'armLowerR'], 'rot', d, () => -6),
  ];
  return locked(make('crouch', 'しゃがみ', ['front', 'quarter'], d, true, tracks));
}

/**
 * しゃがみの斜めの形: 太ももを縮めず、ひざを外へ割って腰を落とす。正面の形は、縮めた太ももの先ですねを回すので、
 * すねと足が斜めにひしゃげ、足先が内へ寄る（長ぐつなど、すねの太い絵で目立つ）。足は床に平らに置く。
 */
function crouchQuarter(): RigAnimation {
  const a = crouch();
  const d = a.duration;
  const OUT = 52; const TILT = 30; // 太ももの開き・すねの内への傾き
  const legs = /^(legUpper|legLower|foot|hip$)/;
  return withTracks({ ...a, tracks: [
    loop('hip', 'ty', d, (p) => 0.3 + 0.01 * sin(TAU * p)),
    ...lr(['legUpperL', 'legUpperR'], 'rot', d, (p) => OUT + 0.8 * sin(TAU * p)),
    ...lr(['legLowerL', 'legLowerR'], 'rot', d, (p) => -OUT - TILT - 1.4 * sin(TAU * p)),
    ...lr(['footL', 'footR'], 'rot', d, (p) => TILT + 0.6 * sin(TAU * p)),
  ] }, a.tracks.filter((t) => !legs.test(t.bone)));
}

// ---- ガード（正面・繰り返し）---------------------------------------------------------------------
function guard(): RigAnimation {
  const d = 1.0;
  const hipTy = (p: number): number => 0.1 + 0.008 * sin(TAU * p);
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, hipTy),
    loop('hip', 'tx', d, (p) => 0.006 * sin(TAU * p)),
    ...['legUpperL', 'legUpperR'].map((b) => loop(b, 'sy', d, (p) => 1 - hipTy(p) / LEG_RATIO)),
    ...['legUpperL', 'legUpperR'].map((b) => loop(b, 'tx', d, (p) => -0.006 * sin(TAU * p))),
    ...lr(['legUpperL', 'legUpperR'], 'rot', d, () => 7),
    ...lr(['legLowerL', 'legLowerR'], 'rot', d, () => -7),
    loop('chest', 'rot', d, (p) => 1.2 * sin(TAU * p + 0.5)),
    loop('head', 'ty', d, () => 0.015),
    loop('head', 'rot', d, (p) => 1 * sin(TAU * p + 1)),
    // 両腕を顔の前で組む（手が顔の前で重なる）
    ...lr(['armUpperL', 'armUpperR'], 'rot', d, (p) => -52 + 2.5 * sin(TAU * p)),
    ...lr(['armLowerL', 'armLowerR'], 'rot', d, (p) => -118 - 3 * sin(TAU * p + 0.4)),
    ...lr(['handL', 'handR'], 'rot', d, () => -10),
  ];
  return locked(make('guard', 'ガード', ['front', 'quarter'], d, true, tracks));
}

// ---- 詠唱（正面・1 回きり）-----------------------------------------------------------------------
// 手前へ向く形は sy で短く見せる（上腕を縮め、前腕は親の縮みを打ち消す分を伸ばして長さを決める）。
function cast(): RigAnimation {
  const d = 1.2;
  type P = [number, number, ('out' | 'in')?][];
  const L = (b: string, prop: 'rot' | 'sy' | 'ty' | 'tx', pts: P): BoneTrack => once(b, prop, d, pts.map((p) => (p[2] ? [p[0], p[1], p[2]] : [p[0], p[1]]) as [number, number]));
  const R = (rot: P): P => rot.map((p) => (p[2] ? [p[0], -p[1], p[2]] : [p[0], -p[1]]) as [number, number, ('out' | 'in')?]);
  // 進み: 0 → .25 胸の前で手を合わせる → .55 頭上へ掲げる → .68 ため → .82 両腕を手前へ突き出す → .92 → 1 基準
  const upRot: P = [[0, 0], [0.25, -20, 'out'], [0.55, 160, 'out'], [0.68, 164], [0.82, -22, 'in'], [0.92, -10], [1, 0]];
  const loRot: P = [[0, 0], [0.25, -124, 'out'], [0.55, 36, 'out'], [0.68, 32], [0.82, -85, 'in'], [0.92, -40], [1, 0]];
  const upSy: P = [[0, 1], [0.25, 0.65, 'out'], [0.55, 1.03, 'out'], [0.68, 1.03], [0.82, 0.5, 'in'], [0.92, 0.8], [1, 1]];
  const loSy: P = [[0, 1], [0.25, 0.62, 'out'], [0.55, 1], [0.68, 1], [0.82, 0.6, 'in'], [0.92, 0.9], [1, 1]];
  const tracks: BoneTrack[] = [
    L('armUpperL', 'rot', upRot), L('armUpperR', 'rot', R(upRot)),
    L('armLowerL', 'rot', loRot), L('armLowerR', 'rot', R(loRot)),
    L('armUpperL', 'sy', upSy), L('armUpperR', 'sy', upSy),
    L('armLowerL', 'sy', loSy), L('armLowerR', 'sy', loSy),
    L('handL', 'rot', [[0, 0], [0.25, -10], [0.82, 8], [1, 0]]), L('handR', 'rot', [[0, 0], [0.25, 10], [0.82, -8], [1, 0]]),
    L('chest', 'sy', [[0, 1], [0.25, 0.98], [0.55, 1.04], [0.68, 1.04], [0.82, 0.97], [1, 1]]),
    L('chest', 'rot', [[0, 0], [0.25, 2], [0.55, -3], [0.68, -3], [0.82, 6, 'in'], [1, 0]]),
    L('head', 'rot', [[0, 0], [0.25, 4], [0.55, -4], [0.82, 3], [1, 0]]),
    L('head', 'ty', [[0, 0], [0.25, 0.01], [0.55, -0.012], [0.82, 0.02], [1, 0]]),
    L('hip', 'ty', [[0, 0], [0.25, 0.015], [0.55, -0.01], [0.82, 0.06, 'in'], [0.92, 0.03], [1, 0]]),
    ...['legUpperL', 'legUpperR'].map((b) => L(b, 'sy', [[0, 1], [0.25, 1 - 0.015 / LEG_RATIO], [0.55, 1 + 0.01 / LEG_RATIO], [0.82, 1 - 0.06 / LEG_RATIO, 'in'], [0.92, 1 - 0.03 / LEG_RATIO], [1, 1]])),
  ];
  // 手と前腕は、合わせる・突き出すときに顔・胴の前へ
  return make('cast', '詠唱', ['front', 'quarter'], d, false, tracks, [
    ...['handL', 'handR', 'armLowerL', 'armLowerR'].map((sl) => zAt(sl, [[0, 0], [0.1 * 0.8 * d, Z_FRONT], [0.3 * 0.8 * d, 0], [0.74 * 0.8 * d, Z_FRONT], [0.96 * 0.8 * d, 0]])),
  ]);
}

/** 斜めの形: 頭上ではなく、両手を顔の両わきへ掲げる（角度の決め方は front.ts の「斜めの形」）。合わせる・突き出すところは元のまま。 */
function castQuarter(): RigAnimation {
  const a = cast(); const d = a.duration;
  return reshaped(a, [
    once('armUpperL', 'rot', d, [[0, 0], [0.25, -20, 'out'], [0.55, 110, 'out'], [0.68, 114], [0.82, -22, 'in'], [0.92, -10], [1, 0]]),
    once('armUpperR', 'rot', d, [[0, 0], [0.25, 20, 'out'], [0.55, -94, 'out'], [0.68, -98], [0.82, 22, 'in'], [0.92, 10], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.25, -124, 'out'], [0.55, 32, 'out'], [0.68, 28], [0.82, -85, 'in'], [0.92, -40], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.25, 124, 'out'], [0.55, -28, 'out'], [0.68, -24], [0.82, 85, 'in'], [0.92, 40], [1, 0]]),
  ], handSlots('LR').map((s) => zSpan(s, d, Z_FRONT, 0.1, 0.96)));
}

// ---- 泣く（正面・繰り返し）-----------------------------------------------------------------------
// 上腕は体の脇から内へ・手前へ向く（sy を縮める）→ ひじは胸の高さ。前腕は上へ折って両手で目元を覆う（親の縮みを打ち消す sy）。
function cry(): RigAnimation {
  const d = 1.4;
  const N = 96;
  const k = 8; // 1 周で 8 回震える
  const tracks: BoneTrack[] = [
    ...lr(['armUpperL', 'armUpperR'], 'rot', d, (p) => -8 + 1.6 * sin(TAU * k * p), N),
    ...['armUpperL', 'armUpperR'].map((b) => loop(b, 'sy', d, () => 0.65, N)),
    ...lr(['armLowerL', 'armLowerR'], 'rot', d, (p) => -162 + 2 * sin(TAU * k * p + 1), N),
    ...['armLowerL', 'armLowerR'].map((b) => loop(b, 'sy', d, () => 1.5, N)),
    ...lr(['handL', 'handR'], 'rot', d, () => 0, N),
    // 肩を小刻みに震わせる・うつむく
    loop('chest', 'ty', d, (p) => 0.006 * sin(TAU * k * p), N),
    loop('chest', 'rot', d, (p) => 1.4 * sin(TAU * k * p + 0.5), N),
    loop('chest', 'sy', d, (p) => 0.99 + 0.006 * sin(TAU * 2 * p), N),
    loop('head', 'ty', d, (p) => 0.022 + 0.004 * sin(TAU * k * p + 1.5), N),
    loop('head', 'rot', d, (p) => 5 + 1.5 * sin(TAU * 2 * p), N),
    loop('hip', 'ty', d, (p) => 0.004 * sin(TAU * k * p), N),
    ...['legUpperL', 'legUpperR'].map((b) => loop(b, 'sy', d, (p) => 1 - 0.004 * sin(TAU * k * p) / LEG_RATIO, N)),
  ];
  // 前腕と手は顔・前髪より前へ（目元を覆う）
  return make('cry', '泣く', ['front', 'quarter'], d, true, tracks, [
    tagAlways('eyeL', 'closed'), tagAlways('eyeR', 'closed'),
    ...['armLowerL', 'armLowerR', 'handL', 'handR'].map((sl) => zAt(sl, [[0, Z_FRONT]])),
  ]);
}

// ---- 倒れる（横向き・後ろへ倒れて横たわる・戻らない）-------------------------------------------------
function sideDown(): RigAnimation {
  const d = 1.0;
  const H = (b: string, prop: 'rot' | 'tx' | 'ty', pts: [number, number, ('out' | 'in')?][]): BoneTrack =>
    once(b, prop, d, pts.map((p) => (p[2] ? [p[0], p[1], p[2]] : [p[0], p[1]]) as [number, number]), { hold: true });
  // 進み: 0 → .2 よろけて膝が曲がる → .75 後ろへ倒れる → 1 横たわって止まる
  const tracks: BoneTrack[] = [
    H('hip', 'rot', [[0, 0], [0.2, -4, 'out'], [0.75, -88, 'in'], [1, -88]]),
    H('hip', 'ty', [[0, 0], [0.2, 0.2, 'out'], [0.75, 1.1, 'in'], [1, 1.1]]),
    H('hip', 'tx', [[0, 0], [0.2, -0.05], [0.75, -0.2, 'in'], [1, -0.2]]),
    H('legUpperR', 'rot', [[0, 0], [0.2, -22, 'out'], [0.75, -10], [1, -6]]),
    H('legUpperL', 'rot', [[0, 0], [0.2, -16, 'out'], [0.75, -4], [1, 4]]),
    H('legLowerR', 'rot', [[0, 0], [0.2, 40, 'out'], [0.75, 22], [1, 12]]),
    H('legLowerL', 'rot', [[0, 0], [0.2, 32, 'out'], [0.75, 14], [1, 6]]),
    H('chest', 'rot', [[0, 0], [0.2, -8, 'out'], [0.75, -6], [1, -4]]),
    H('head', 'rot', [[0, 0], [0.2, -14, 'out'], [0.75, -22], [1, -16]]),
    // 腕は振り上がってから落ちる
    H('armUpperR', 'rot', [[0, 0], [0.2, -50, 'out'], [0.6, -85], [1, -6]]),
    H('armUpperL', 'rot', [[0, 0], [0.2, -35, 'out'], [0.6, -70], [1, -4]]),
    H('armLowerR', 'rot', [[0, 0], [0.2, -18], [0.75, -30], [1, -4]]),
    H('armLowerL', 'rot', [[0, 0], [0.2, -14], [0.75, -24], [1, -3]]),
    // しっぽは脚の側へ寝かせ、耳は寝かせる（絵が無ければ何も起きない）
    H('tail', 'rot', [[0, 0], [0.2, 18, 'out'], [0.75, -70, 'in'], [1, -76]]), H('tailMid', 'rot', [[0, 0], [0.75, -4], [1, -8]]), H('tailTip', 'rot', [[0, 0], [0.75, -4], [1, -12]]),
    H('earL', 'rot', [[0, 0], [0.2, -24, 'out'], [1, -18]]), H('earR', 'rot', [[0, 0], [0.2, -24, 'out'], [1, -18]]),
  ];
  return locked(make('side-down', '倒れる', ['side'], d, false, tracks,
    [tagSpan('eyeL', d, 'closed', 0.2, null), tagSpan('eyeR', d, 'closed', 0.2, null)]));
}

// ---- しゃがみ（横向き・繰り返し）---------------------------------------------------------------------
function sideCrouch(): RigAnimation {
  const d = 1.2;
  const c = (p: number): number => 1 + 0.035 * sin(TAU * p);
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, (p) => 0.385 * c(p)),
    loop('hip', 'tx', d, (p) => 0.095 * c(p)),
    loop('legUpperR', 'rot', d, (p) => -48 * c(p)),
    loop('legUpperL', 'rot', d, (p) => -44 * c(p)),
    loop('legLowerR', 'rot', d, (p) => 90 * c(p)),
    loop('legLowerL', 'rot', d, (p) => 86 * c(p)),
    loop('footR', 'rot', d, (p) => -42 * c(p)),
    loop('footL', 'rot', d, (p) => -40 * c(p)),
    loop('chest', 'rot', d, (p) => 22 * c(p) + 0.8 * sin(TAU * p + 1)),
    loop('head', 'rot', d, (p) => -14 * c(p) + 1 * sin(TAU * p + 0.5)),
    loop('armUpperR', 'rot', d, (p) => -28 + 2 * sin(TAU * p + 0.8)),
    loop('armUpperL', 'rot', d, (p) => -24 + 2 * sin(TAU * p + 0.8)),
    loop('armLowerR', 'rot', d, () => -22),
    loop('armLowerL', 'rot', d, () => -18),
  ];
  return locked(make('side-crouch', 'しゃがみ', ['side'], d, true, tracks));
}

export const EXTRA_FRONT: readonly RigAnimation[] = [crouch(), guard(), cast(), cry()];
/** 斜めの一覧でだけ、同じ id の動きと替わる形。 */
export const EXTRA_QUARTER_FORMS: readonly RigAnimation[] = [crouchQuarter(), castQuarter()];
export const EXTRA_SIDE: readonly RigAnimation[] = [sideDown(), sideCrouch()];
