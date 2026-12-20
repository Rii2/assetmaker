// ポーズ集（スタジオでキーとして打てる姿勢）。値は基準の姿勢からの rot（度）・正は画面で時計回り。
// 正面: L は画面の左の腕・脚。L は外へ回すと正・内へ回すと負（R は符号が逆）。値は組み込みの動き（ガード・しゃがみ）と同じくらいの大きさ。
import type { PoseLibraryItem } from '../pose-types.ts';
import { REST_BONE } from '../types.ts';
import type { BonePose, FramePose } from '../types.ts';

/** bone → rot の対応から姿勢を作る（書かない骨は基準のまま）。 */
function pose(rots: Readonly<Record<string, number>>, extra: Readonly<Record<string, Partial<BonePose>>> = {}): FramePose {
  const bones: Record<string, BonePose> = {};
  for (const [id, rot] of Object.entries(rots)) bones[id] = { ...REST_BONE, rot };
  for (const [id, p] of Object.entries(extra)) bones[id] = { ...(bones[id] ?? REST_BONE), ...p };
  return { bones, slots: {} };
}

export const POSE_LIBRARY: readonly PoseLibraryItem[] = [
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
