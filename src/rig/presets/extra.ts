// ゲーム用の追加の動き 6 種: しゃがみ・ガード・詠唱・泣く（正面）／倒れる・しゃがみ（横向き）。
// 約束は front.ts・side.ts と同じ（前腕・すね・手・足に tx・ty を打たない）。
// ground: 'lock' = 各コマで一番低い点を基準の足の裏の高さにそろえる（腰を落としても足が浮かない・沈まない）。
import type { BoneTrack, RigAnimation } from '../types.ts';
import { LEG_RATIO, TAU, loop, make, once, tagAlways, tagSpan } from './dsl.ts';

const sin = Math.sin;
const locked = (a: RigAnimation): RigAnimation => { a.ground = 'lock'; return a; };
/** 左の値から左右対称（rot・tx は符号が逆）の 2 本。 */
function lr(bones: [string, string], prop: 'rot' | 'tx', d: number, fn: (p: number) => number, n = 24): BoneTrack[] {
  return [loop(bones[0], prop, d, fn, n), loop(bones[1], prop, d, (p) => -fn(p), n)];
}

// ---- しゃがみ（正面・繰り返し）-------------------------------------------------------------------
function crouch(): RigAnimation {
  const d = 1.2;
  const hipTy = (p: number): number => 0.3 + 0.014 * sin(TAU * p);
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, hipTy),
    loop('chest', 'rot', d, (p) => 0.8 * sin(TAU * p + 1)),
    loop('chest', 'sy', d, (p) => 0.98 + 0.008 * sin(TAU * p)),
    loop('head', 'ty', d, (p) => 0.01 + 0.005 * sin(TAU * p + 0.6)),
    loop('head', 'rot', d, (p) => 1.2 * sin(TAU * p + 0.4)),
    // ひざを左右へ開く（太ももを外へ・すねを内へ戻して足は腰の下）
    ...['legUpperL', 'legUpperR'].map((b) => loop(b, 'sy', d, (p) => 1 - hipTy(p) / LEG_RATIO - 0.04)),
    ...lr(['legUpperL', 'legUpperR'], 'rot', d, () => 22),
    ...lr(['legLowerL', 'legLowerR'], 'rot', d, () => -22),
    // 腕は体の前でだらりと
    ...lr(['armUpperL', 'armUpperR'], 'rot', d, (p) => 8 + 1.5 * sin(TAU * p + 0.5)),
    ...lr(['armLowerL', 'armLowerR'], 'rot', d, () => -10),
  ];
  return locked(make('crouch', 'しゃがみ', ['front'], d, true, tracks));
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
  return locked(make('guard', 'ガード', ['front'], d, true, tracks));
}

// ---- 詠唱（正面・1 回きり）-----------------------------------------------------------------------
function cast(): RigAnimation {
  const d = 1.2;
  // 進み: 0 → .25 手を胸の前へ集める → .55 頭上へ掲げて → .68 ため（小さく震える）→ .82 前へ突き出す → 1 基準
  const L = (b: string, prop: 'rot' | 'sy' | 'ty' | 'tx', pts: [number, number, ('out' | 'in')?][]): BoneTrack => once(b, prop, d, pts.map((p) => (p[2] ? [p[0], p[1], p[2]] : [p[0], p[1]]) as [number, number]));
  const R = (rot: [number, number, ('out' | 'in')?][]) => rot.map((p) => (p[2] ? [p[0], -p[1], p[2]] : [p[0], -p[1]]) as [number, number, ('out' | 'in')?]);
  const upL: [number, number, ('out' | 'in')?][] = [[0, 0], [0.25, -38, 'out'], [0.55, 160, 'out'], [0.68, 164], [0.82, -26, 'in'], [0.92, -14], [1, 0]];
  const loL: [number, number, ('out' | 'in')?][] = [[0, 0], [0.25, -76, 'out'], [0.55, 36, 'out'], [0.68, 32], [0.82, -106, 'in'], [0.92, -50], [1, 0]];
  const tracks: BoneTrack[] = [
    L('armUpperL', 'rot', upL), L('armUpperR', 'rot', R(upL)),
    L('armLowerL', 'rot', loL), L('armLowerR', 'rot', R(loL)),
    L('handL', 'rot', [[0, 0], [0.25, -10], [0.82, 12], [1, 0]]), L('handR', 'rot', [[0, 0], [0.25, 10], [0.82, -12], [1, 0]]),
    // 腕の伸び縮み: 突き出しは手前へ来るので縮む
    L('armUpperL', 'sy', [[0, 1], [0.25, 0.94], [0.55, 1.03], [0.82, 0.8, 'in'], [0.92, 0.9], [1, 1]]),
    L('armUpperR', 'sy', [[0, 1], [0.25, 0.94], [0.55, 1.03], [0.82, 0.8, 'in'], [0.92, 0.9], [1, 1]]),
    L('chest', 'sy', [[0, 1], [0.25, 0.98], [0.55, 1.04], [0.68, 1.04], [0.82, 0.97], [1, 1]]),
    L('chest', 'rot', [[0, 0], [0.25, 2], [0.55, -3], [0.68, -3], [0.82, 7, 'in'], [1, 0]]),
    L('head', 'rot', [[0, 0], [0.25, 4], [0.55, -4], [0.82, 3], [1, 0]]),
    L('head', 'ty', [[0, 0], [0.25, 0.01], [0.55, -0.012], [0.82, 0.02], [1, 0]]),
    L('hip', 'ty', [[0, 0], [0.25, 0.015], [0.55, -0.01], [0.82, 0.06, 'in'], [0.92, 0.03], [1, 0]]),
    ...['legUpperL', 'legUpperR'].map((b) => L(b, 'sy', [[0, 1], [0.25, 1 - 0.015 / LEG_RATIO], [0.55, 1 + 0.01 / LEG_RATIO], [0.82, 1 - 0.06 / LEG_RATIO, 'in'], [0.92, 1 - 0.03 / LEG_RATIO], [1, 1]])),
  ];
  return make('cast', '詠唱', ['front'], d, false, tracks);
}

// ---- 泣く（正面・繰り返し）-----------------------------------------------------------------------
function cry(): RigAnimation {
  const d = 1.4;
  const N = 96;
  const k = 8; // 1 周で 8 回震える
  const tracks: BoneTrack[] = [
    // 両手を目元へ（肘を上げ、前腕を内へ）
    ...lr(['armUpperL', 'armUpperR'], 'rot', d, (p) => 148 + 2 * sin(TAU * k * p), N),
    ...lr(['armLowerL', 'armLowerR'], 'rot', d, (p) => 128 + 3 * sin(TAU * k * p + 1), N),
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
  return make('cry', '泣く', ['front'], d, true, tracks, [tagAlways('eyeL', 'closed'), tagAlways('eyeR', 'closed')]);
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
export const EXTRA_SIDE: readonly RigAnimation[] = [sideDown(), sideCrouch()];
