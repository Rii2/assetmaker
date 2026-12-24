// 関節の可動域（度・基準の姿勢からの pose の rot・[下限, 上限]）。型の正本は pose-types.ts。
// 値は「人体として自然な範囲」を土台に、最初からある 22 種の動きの rot のキーが全部入る（キーの最大・最小 ± 5 度）まで広げてある。
// 後から足した動き（あごへ手を当てる・けりなど）には、ここから出る角度もある。引いて直すときは widenLimits で今の姿勢まで広げてから渡す。
// 正面は左右の鏡（L の [a, b] ↔ R の [-b, -a]）にそろえる（mirrorPose の後も範囲に入る）。
// 揺れ物（髪・スカート・しっぽ・マント）・目・眉・口・root には付けない（自由）。
import type { JointLimits, LimitsForFn } from './pose-types.ts';
import type { FramePose, RigView } from './types.ts';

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

// 斜め（右を向く）: 腕と体は正面と同じ。脚は横向きと同じで、ひざは後ろへ曲がる（両側へ許すと、足を引いたときにひざの向きが飛ぶ）。
const QUARTER: JointLimits = {
  ...FRONT,
  legUpperL: [-100, 60], legUpperR: [-100, 60],
  legLowerL: [-10, 105], legLowerR: [-10, 105],
  footL: [-60, 45], footR: [-60, 45],
};

// 四足・横向き（右向き）: 負の回転 = 足先が前へ・正 = 後ろへ。前脚のひじは後ろ（正）へは少しだけ、前足首は前足先を後ろへ畳む（正）。
const QUAD: JointLimits = {
  hip: [-100, 100],
  chest: [-70, 60],
  neck: [-90, 90],
  head: [-90, 90],
  armUpperL: [-110, 80], armUpperR: [-110, 80],
  armLowerL: [-130, 60], armLowerR: [-130, 60],
  handL: [-75, 140], handR: [-75, 140],
  legUpperL: [-110, 90], legUpperR: [-110, 90],
  legLowerL: [-60, 110], legLowerR: [-60, 110],
  footL: [-125, 91], footR: [-125, 91],
};

export const DEFAULT_LIMITS: Record<RigView, JointLimits> = { front: FRONT, side: SIDE, quarter: QUARTER };
export const QUAD_LIMITS: JointLimits = QUAD;

export const limitsFor: LimitsForFn = (t) => t.limits ?? (t.family === 'quadruped' ? QUAD : DEFAULT_LIMITS[t.view]);

/** 可動域を、今の姿勢の角度がちょうど入るところまで広げる。足の固定（leg-solve.ts の solveLeg）は、元の動きより深く逆へ曲げないように、これをそのまま使う。 */
export function coverLimits(lim: JointLimits, pose: FramePose | null): JointLimits {
  if (!pose) return lim;
  let out: Record<string, readonly [number, number]> | null = null;
  for (const [b, [lo, hi]] of Object.entries(lim)) {
    const r = pose.bones[b]?.rot;
    if (r === undefined || !Number.isFinite(r) || (r >= lo && r <= hi)) continue;
    out ??= { ...lim };
    out[b] = [Math.min(lo, r), Math.max(hi, r)];
  }
  return out ?? lim;
}

/** 折れ替わらないように、端より先まで足す余裕（度）。元の絵で少し曲がっている分と倍率の分だけ、両側で同じ長さになる角度がずれるので、反対側とちょうど同じでは足りない。 */
const BEND_ROOM = 15;

/**
 * 引いて直す・回すときの可動域。可動域の外の姿勢（組み込みの大きい動きなど）を引いたときに端へ飛ばないように、今の姿勢の角度が入るところまで広げる（外の角度が無ければ lim そのもの）。
 * ひじ・ひざは、端が今の角度ちょうどだと、1 画素引いて少し深く曲げたいだけで端を越え、可動域に入る反対側の形へ折れ替わる。そうなる物だけ、今の側を先まで広げる:
 * - ふだんと逆の側へ曲がったひざ（斜めの「しゃがみ」の手前の脚）: 反対側と同じ深さ＋余裕まで。太ももも、端に着くとそこで折れ替わるので、余裕の分だけ先まで
 * - 折りたたみ切れるひじ（正面・斜めの「お手上げ」「手招き」「拍手」）: 折りたたみ切った所（180 度）＋余裕まで
 */
export function widenLimits(lim: JointLimits, pose: FramePose | null): JointLimits {
  const near = coverLimits(lim, pose);
  if (near === lim) return lim;
  const out: Record<string, readonly [number, number]> = { ...near };
  for (const b of ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR']) {
    if (near[b] === lim[b]) continue;
    const [lo, hi] = lim[b], [min, max] = near[b], under = min < lo;
    const here = under ? -lo : hi, there = under ? hi : -lo; // 外へ出ている側と、反対側の深さ
    const folds = Math.max(here, there) + BEND_ROOM >= 180;
    if (here >= there && !folds) continue; // ふだん曲がる側へ深く出ているだけなら、反対側の形は可動域に無いので折れ替わらない（横向きのひじ・ひざ・けり）
    const end = (folds ? 180 : there) + BEND_ROOM;
    out[b] = under ? [Math.min(min, -end), max] : [min, Math.max(max, end)];
    const up = b.replace('Lower', 'Upper'), u = near[up];
    if (b.startsWith('leg') && u) out[up] = under ? [u[0], Math.max(u[1], lim[up][1] + BEND_ROOM)] : [Math.min(u[0], lim[up][0] - BEND_ROOM), u[1]];
  }
  return out;
}
