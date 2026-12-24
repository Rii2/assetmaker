// ポーズ集（スタジオでキーとして打てる姿勢）。値は基準の姿勢からの rot（度）・正は画面で時計回り。
// 正面: L は画面の左の腕・脚。L は外へ回すと正・内へ回すと負（R は符号が逆）。値は組み込みの動き（ガード・しゃがみ）と同じくらいの大きさ。
import type { PoseLibraryItem } from '../pose-types.ts';
import { REST_BONE } from '../types.ts';
import type { BonePose, FramePose } from '../types.ts';
import { LIE, SIT, quad } from './quad.ts';
import { AIM, READY, SEAT, man } from './side-more.ts';
import { Z_FRONT, handSlots } from './dsl.ts';
import type { PoseSpec } from './dsl.ts';

/** bone → rot の対応から姿勢を作る（書かない骨は基準のまま）。 */
function pose(rots: Readonly<Record<string, number>>, extra: Readonly<Record<string, Partial<BonePose>>> = {}): FramePose {
  const bones: Record<string, BonePose> = {};
  for (const [id, rot] of Object.entries(rots)) bones[id] = { ...REST_BONE, rot };
  for (const [id, p] of Object.entries(extra)) bones[id] = { ...(bones[id] ?? REST_BONE), ...p };
  return { bones, slots: {} };
}

const BASIC: readonly PoseLibraryItem[] = [
  { id: 'pose-stand', name: '立つ', views: ['front', 'side'], pose: pose({}) },
  {
    // ガードの組み込みの動きを少し弱めた形（腕を顔の前へ・足を少し開く）
    id: 'pose-ready', name: '構える', views: ['front'],
    pose: pose({
      armUpperL: -40, armUpperR: 40, armLowerL: -95, armLowerR: 95, handL: -8, handR: 8,
      legUpperL: 6, legUpperR: -6, legLowerL: -6, legLowerR: 6,
    }),
  },
  {
    id: 'pose-hands-up', name: '両手を上げる', views: ['front'],
    pose: pose({ armUpperL: 140, armUpperR: -140, armLowerL: -12, armLowerR: 12, chest: 0 }),
  },
  {
    id: 'pose-point', name: '指さす', views: ['front'],
    pose: pose({ armUpperL: 85, armLowerL: 6, armUpperR: -4, chest: -3, head: 4 }),
  },
  {
    // 片手（左）をあごへ・もう片方は体のそば
    id: 'pose-think', name: '考える', views: ['front'],
    pose: pose({ armUpperL: -10, armLowerL: -135, handL: -10, armUpperR: -4, chest: -2, head: 6 }),
  },
  {
    // 横向き: 太ももを前へ・すねを下へ（しゃがみの組み込みの動きと同じ向き）。曲げた分だけ足が浮くので、全身（root）を下げて足を地面に戻す。
    // キーに打てるのは rot と root の tx・ty だけなので、腰を下げる代わりに root の ty を使う。
    id: 'pose-sit', name: '座る', views: ['side'],
    pose: pose(
      { legUpperL: -80, legUpperR: -80, legLowerL: 85, legLowerR: 85, chest: 4, armUpperL: -22, armUpperR: -22, armLowerL: -18, armLowerR: -18 },
      { root: { ty: 0.55 } },
    ),
  },
];

/** 動きの 1 コマの書き方から姿勢にする。キーに打てるのは rot と root の tx・ty だけなので、腰の移動は root へ移す（脚は腰に付いているので同じ形になる）。 */
function fromSpec(s: PoseSpec): FramePose {
  const rots: Record<string, number> = {};
  let move: Partial<BonePose> = {};
  for (const [id, v] of Object.entries(s)) {
    const rot = typeof v === 'number' ? v : v.rot ?? 0;
    if (rot !== 0) rots[id] = Math.round(rot * 10) / 10;
    if (id === 'hip' && typeof v !== 'number') move = { tx: v.tx ?? 0, ty: v.ty ?? 0 };
  }
  return pose(rots, move.tx || move.ty ? { root: move } : {});
}
/** 斜めの「両手を上げる」。斜めの腕は頭の奥に描かれるので、正面と同じ角度だと、頭の大きいキャラで手が頭の後ろへ隠れる。顔の両わきへ開いて、前腕と手をいちばん手前に描く（喜ぶ・ジャンプなどの斜めの形と同じ）。 */
const HANDS_UP_QUARTER: FramePose = { ...pose({ armUpperL: 118, armUpperR: -100, armLowerL: 20, armLowerR: -24, chest: 0 }), slots: Object.fromEntries(handSlots('LR').map((s) => [s, { z: Z_FRONT }])) };
/** 正面の姿勢のうち、斜めでも使える物（「両手を上げる」のほかは、そのまま）。 */
const QUARTER: readonly PoseLibraryItem[] = BASIC.filter((p) => p.views.includes('front')).map((p) => ({ ...p, id: `${p.id}-quarter`, views: ['quarter'], ...(p.id === 'pose-hands-up' ? { pose: HANDS_UP_QUARTER } : {}) }));
const SIDE_ITEMS: readonly PoseLibraryItem[] = [
  { id: 'pose-ready-side', name: '構える', views: ['side'], pose: fromSpec(man(READY)) },
  { id: 'pose-point-side', name: '指さす', views: ['side'], pose: fromSpec(man({ hand: [1.11, -0.04], chest: 5, head: -4, x: 0.05, y: 0.01 })) },
  { id: 'pose-aim-side', name: 'ねらう', views: ['side'], pose: fromSpec(man(AIM)) },
  { id: 'pose-seat-side', name: 'いすに座る', views: ['side'], pose: fromSpec(man(SEAT)) },
];
const QUAD: readonly PoseLibraryItem[] = ([
  ['stand', '立つ', {}], ['sit', 'お座り', SIT], ['lie', '伏せ', LIE],
  ['threat', '威嚇', { x: -0.06, y: 0.13, rot: 5, chest: 2, neck: 20, head: -18, tail: [30, 16, 10], ear: -40, front: { x: 0.1 }, frontFar: { x: 0.14 }, hind: { x: -0.05 }, hindFar: { x: -0.1 } }],
  ['howl', '遠ぼえ', { ...SIT, neck: -16, head: -34, jaw: 15, ear: -36, tail: [14, 0, 4] }],
  ['paw', '前足を上げる', { rot: -4, neck: -4, front: { x: 0.14, up: 0.3, pitch: 30 } }],
  ['bow', '前を低くする', { x: -0.08, rot: 19, chest: 3, neck: -26, head: 2, tail: [40, 10, 10], front: { x: 0.3, up: -0.12, pitch: -50 }, frontFar: { x: 0.36, up: -0.11, pitch: -50 } }],
] as const).map(([id, name, s]) => ({ id: `pose-quad-${id}`, name, views: ['side'], family: 'quadruped', pose: Object.keys(s).length ? fromSpec(quad(s)) : pose({}) }));

/** 最初の 6 つは前からの並び。 */
export const POSE_LIBRARY: readonly PoseLibraryItem[] = [...BASIC, ...QUARTER, ...SIDE_ITEMS, ...QUAD];
