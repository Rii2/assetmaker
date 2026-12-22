// 顔だけの動き（顔の向き・視線・まぶた・まゆ）。体の動きに重ねやすいよう、腕と脚には触らない。docs/assetmaker/face-contract.md §5。
import type { RigAnimation, RigView } from '../types.ts';
import { make, posed } from './dsl.ts';
import type { PoseSpec } from './dsl.ts';

const FACE = { group: 'face' } as const;
/** 顔の向きを使う物は、真横では使えない。 */
const TURN: readonly RigView[] = ['front', 'quarter'];
const ANY: readonly RigView[] = ['front', 'quarter', 'side'];

interface F { turn?: number; nod?: number; gaze?: number; look?: number; lid?: number; lidL?: number; lidR?: number; brow?: number; browL?: number; browR?: number; tilt?: number; head?: number }
/** 顔の値 → 骨とつまみ（どの時刻にも同じ項目を書く）。まゆの高さは腰 → 首の長さの比。 */
const f = (o: F): PoseSpec => ({
  faceTurn: { tx: o.turn ?? 0, ty: o.nod ?? 0 }, gaze: { tx: o.gaze ?? 0, ty: o.look ?? 0 },
  lidL: { ty: o.lidL ?? o.lid ?? 0 }, lidR: { ty: o.lidR ?? o.lid ?? 0 },
  browL: { ty: -(o.browL ?? o.brow ?? 0) * 0.03, rot: (o.tilt ?? 0) * 12 }, browR: { ty: -(o.browR ?? o.brow ?? 0) * 0.03, rot: -(o.tilt ?? 0) * 12 },
  head: o.head ?? 0,
});

function turn(): RigAnimation {
  const d = 4;
  // 目が先に動いて、顔が後から付いて行く
  return make('face-turn', '左右を向く', TURN, d, true, posed(d, true, [
    [0, f({})], [0.25, f({ gaze: -0.9, turn: -0.12 }), 'out'], [0.75, f({ gaze: -0.4, turn: -0.85, head: -2 }), 'out'], [1.6, f({ gaze: -0.4, turn: -0.85, head: -2 })],
    [1.85, f({ gaze: 0.6, turn: -0.6, lid: 0.25 }), 'out'], [2.45, f({ gaze: 0.4, turn: 0.85, head: 2 }), 'out'], [3.3, f({ gaze: 0.4, turn: 0.85, head: 2 })],
  ]), undefined, FACE);
}
function glance(): RigAnimation {
  const d = 1.8;
  return make('face-glance', 'ちらっと見る', ANY, d, false, posed(d, false, [
    [0, f({})], [0.14, f({ gaze: 0.95, lid: 0.12, browL: 0.2, browR: 0.5 }), 'out'], [0.4, f({ gaze: 0.95, turn: 0.22, lid: 0.12, browL: 0.2, browR: 0.5 })], [1.0, f({ gaze: 0.95, turn: 0.22, lid: 0.12, browL: 0.2, browR: 0.5 })], [1.2, f({ lid: 0.3 }), 'out'], [1.4, f({})],
  ]), undefined, FACE);
}
function no(): RigAnimation {
  const d = 1.7;
  return make('face-no', '首を横に振る', TURN, d, false, posed(d, false, [
    [0, f({})], [0.2, f({ turn: -0.75, lid: 0.3, tilt: -0.4 }), 'out'], [0.48, f({ turn: 0.75, lid: 0.35, tilt: -0.5 })], [0.76, f({ turn: -0.65, lid: 0.35, tilt: -0.5 })], [1.02, f({ turn: 0.4, lid: 0.25, tilt: -0.3 })], [1.34, f({})],
  ]), undefined, FACE);
}
function yes(): RigAnimation {
  const d = 1.5;
  return make('face-yes', '小さくうなずく', TURN, d, false, posed(d, false, [
    [0, f({})], [0.18, f({ nod: -0.25, brow: 0.3 }), 'out'], [0.4, f({ nod: 0.85, lid: 0.35 })], [0.62, f({ nod: 0.1, lid: 0.05 })], [0.84, f({ nod: 0.6, lid: 0.25 })], [1.18, f({})],
  ]), undefined, FACE);
}
function jito(): RigAnimation {
  const d = 3.2;
  const a: F = { lid: 0.5, gaze: 0.7, brow: -0.6 };
  return make('face-jito', 'ジト目', ANY, d, true, posed(d, true, [[0, f(a)], [1.2, f({ ...a, lid: 0.56, gaze: 0.78 })], [2.2, f({ ...a, lid: 0.47, gaze: 0.62 })]]), undefined, FACE);
}
function half(): RigAnimation {
  const d = 3.2;
  return make('face-half', '半目', ANY, d, true, posed(d, true, [[0, f({ lid: 0.42 })], [1.6, f({ lid: 0.5, look: 0.12 })]]), undefined, FACE);
}
function wink(): RigAnimation {
  const d = 1.4;
  const on = f({ lidR: 1, lidL: 0.08, browL: 0.5, browR: -0.5, turn: -0.12, head: 5 });
  return make('face-wink', 'ウインク', TURN, d, false, posed(d, false, [[0, f({})], [0.14, on, 'out'], [0.72, on], [0.95, f({}), 'out'], [1.1, f({})]]), undefined, FACE);
}
function wide(): RigAnimation {
  const d = 1.6;
  const on = f({ lid: -1, brow: 1.1, nod: -0.1 });
  return make('face-wide', '目を見開く', ANY, d, false, posed(d, false, [[0, f({})], [0.06, f({ lid: 0.4 }), 'out'], [0.16, on, 'out'], [0.95, f({ lid: -0.85, brow: 1 })], [1.25, f({})]]), undefined, FACE);
}
function up(): RigAnimation {
  const d = 3.4;
  return make('face-up', '見上げる', TURN, d, true, posed(d, true, [[0, f({ nod: -0.6, look: -0.7, brow: 0.5 })], [1.7, f({ nod: -0.72, look: -0.8, gaze: 0.2, turn: 0.1, brow: 0.6 })]]), undefined, FACE);
}
function down(): RigAnimation {
  const d = 3.4;
  return make('face-down', 'うつむく', TURN, d, true, posed(d, true, [[0, f({ nod: 0.75, look: 0.6, lid: 0.35, tilt: -0.5 })], [1.7, f({ nod: 0.9, look: 0.7, lid: 0.45, tilt: -0.6 })]]), undefined, FACE);
}
function doubt(): RigAnimation {
  const d = 3;
  const a: F = { lidL: 0.42, lidR: 0.12, browL: -0.7, browR: 1, gaze: -0.45, turn: 0.25, head: 3 };
  return make('face-doubt', '疑う', TURN, d, true, posed(d, true, [[0, f(a)], [1.4, f({ ...a, lidL: 0.5, turn: 0.35, head: 4 })]]), undefined, FACE);
}

export const FACE_ANIMATIONS: readonly RigAnimation[] = [turn(), glance(), no(), yes(), up(), down(), half(), jito(), wink(), wide(), doubt()];
