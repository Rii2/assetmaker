// 関節の可動域（度・基準の姿勢からの pose の rot・[下限, 上限]）。型の正本は pose-types.ts。
// 値は「人体として自然な範囲」を土台に、組み込みの動き 22 種の rot のキーが全部入る（キーの最大・最小 ± 5 度）まで広げてある。
// 正面は左右の鏡（L の [a, b] ↔ R の [-b, -a]）にそろえる（mirrorPose の後も範囲に入る）。
// 揺れ物（髪・スカート・しっぽ・マント）・目・眉・口・root には付けない（自由）。
import type { JointLimits, LimitsForFn } from './pose-types.ts';
import type { RigView } from './types.ts';

const FRONT: JointLimits = {
  hip: [-93, 93],
  chest: [-30, 30],
  neck: [-35, 35],
  head: [-35, 35],
  armUpperL: [-60, 170], armUpperR: [-170, 60],
  armLowerL: [-169, 90], armLowerR: [-90, 169],
  handL: [-60, 60], handR: [-60, 60],
  legUpperL: [-60, 60], legUpperR: [-60, 60],
  legLowerL: [-75, 5], legLowerR: [-5, 75],
  footL: [-45, 45], footR: [-45, 45],
};

// 横向き（右向き）: 負の回転 = 前へ（足は前・腕は前〜上）・正 = 後ろへ。前腕は前へ・すねは後ろへ片寄る。
const SIDE: JointLimits = {
  hip: [-93, 30],
  chest: [-30, 30],
  neck: [-35, 35],
  head: [-35, 35],
  armUpperL: [-203, 45], armUpperR: [-203, 45],
  armLowerL: [-91, 7], armLowerR: [-91, 7],
  handL: [-60, 60], handR: [-60, 60],
  legUpperL: [-120, 60], legUpperR: [-120, 60],
  legLowerL: [-5, 105], legLowerR: [-5, 105],
  footL: [-60, 45], footR: [-60, 45],
};

// 斜め: 骨の左右は正面と同じ。脚は前後（画面の左右）にも振るので、ひざは両側へ広めに取る。
const QUARTER: JointLimits = {
  ...FRONT,
  armUpperL: [-100, 170], armUpperR: [-170, 100],
  armLowerL: [-169, 90], armLowerR: [-120, 169],
  legLowerL: [-75, 90], legLowerR: [-75, 90],
  footL: [-60, 45], footR: [-60, 45],
};

// 四足・横向き（右向き）: 負の回転 = 足先が前へ・正 = 後ろへ。前脚のひじは後ろ（正）へは少しだけ、前足首は前足先を後ろへ畳む（正）。
const QUAD: JointLimits = {
  hip: [-100, 100],
  chest: [-70, 60],
  neck: [-90, 90],
  head: [-90, 90],
  armUpperL: [-110, 80], armUpperR: [-110, 80],
  armLowerL: [-120, 60], armLowerR: [-120, 60],
  handL: [-70, 130], handR: [-70, 130],
  legUpperL: [-110, 90], legUpperR: [-110, 90],
  legLowerL: [-60, 110], legLowerR: [-60, 110],
  footL: [-110, 80], footR: [-110, 80],
};

export const DEFAULT_LIMITS: Record<RigView, JointLimits> = { front: FRONT, side: SIDE, quarter: QUARTER };
export const QUAD_LIMITS: JointLimits = QUAD;

export const limitsFor: LimitsForFn = (t) => t.limits ?? (t.family === 'quadruped' ? QUAD : DEFAULT_LIMITS[t.view]);
