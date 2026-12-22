// 組み込みの素体テンプレート 3 種。関節の位置は「人として自然な所」を手で決めた物（骨は family.ts の 29 本ぜんぶ）。
// 正面は画面で見た左／右。横向きは右向きで、L = 奥・R = 手前（z で奥の腕と脚を胴の後ろ・手前を前にする）。
import { completeJoints } from './family.ts';
import type { RigTemplate, Vec2 } from './types.ts';

type J = [number, number];
function joints(o: Record<string, J>): Record<string, Vec2> {
  const out: Record<string, Vec2> = {};
  for (const [k, v] of Object.entries(o)) out[k] = { x: v[0], y: v[1] };
  // 人の素体は、動物の部分（耳・下あご・しっぽの中と先）の関節を書かない（ほかの関節から決まる）
  return completeJoints(out);
}

/** 正面・約 6.5 頭身（600×900）。肩幅 136・足もとは y = 860。 */
const FRONT_STANDARD: RigTemplate = {
  version: 1,
  id: 'front-standard',
  name: '正面の標準',
  family: 'humanoid',
  view: 'front',
  width: 600,
  height: 900,
  builtin: true,
  joints: joints({
    root: [300, 860], hip: [300, 480], chest: [300, 400], neck: [300, 215], head: [300, 178],
    eyeL: [272, 118], eyeR: [328, 118], browL: [272, 98], browR: [328, 98], mouth: [300, 152],
    hairBack: [300, 62], hairSideL: [252, 85], hairSideR: [348, 85], hairFront: [300, 52],
    armUpperL: [232, 238], armLowerL: [212, 398], handL: [198, 545],
    armUpperR: [368, 238], armLowerR: [388, 398], handR: [402, 545],
    legUpperL: [268, 492], legLowerL: [262, 672], footL: [258, 835],
    legUpperR: [332, 492], legLowerR: [338, 672], footR: [342, 835],
    skirt: [300, 490], tail: [300, 500], cape: [300, 228],
  }),
};

/** 正面・約 2.5 頭身（512×512）。頭が大きく手足が短い。 */
const FRONT_SD: RigTemplate = {
  version: 1,
  id: 'front-sd',
  name: '正面の SD',
  family: 'humanoid',
  view: 'front',
  width: 512,
  height: 512,
  builtin: true,
  joints: joints({
    root: [256, 486], hip: [256, 340], chest: [256, 300], neck: [256, 258], head: [256, 236],
    eyeL: [216, 168], eyeR: [296, 168], browL: [216, 140], browR: [296, 140], mouth: [256, 205],
    hairBack: [256, 62], hairSideL: [178, 125], hairSideR: [334, 125], hairFront: [256, 48],
    armUpperL: [208, 272], armLowerL: [190, 320], handL: [180, 362],
    armUpperR: [304, 272], armLowerR: [322, 320], handR: [332, 362],
    legUpperL: [236, 348], legLowerL: [233, 410], footL: [232, 462],
    legUpperR: [276, 348], legLowerR: [279, 410], footR: [280, 462],
    skirt: [256, 345], tail: [256, 352], cape: [256, 268],
  }),
};

/** 横向き（右向き）・約 6.5 頭身（600×900）。L = 奥・R = 手前。 */
const SIDE_STANDARD: RigTemplate = {
  version: 1,
  id: 'side-standard',
  name: '横向き',
  family: 'humanoid',
  view: 'side',
  width: 600,
  height: 900,
  builtin: true,
  joints: joints({
    root: [300, 860], hip: [298, 480], chest: [298, 400], neck: [300, 215], head: [306, 178],
    eyeL: [350, 120], eyeR: [338, 120], browL: [350, 100], browR: [338, 100], mouth: [346, 153],
    hairBack: [278, 62], hairSideL: [306, 88], hairSideR: [312, 88], hairFront: [334, 52],
    armUpperL: [296, 238], armLowerL: [290, 398], handL: [286, 545],
    armUpperR: [304, 238], armLowerR: [310, 398], handR: [316, 545],
    legUpperL: [292, 492], legLowerL: [286, 672], footL: [284, 835],
    legUpperR: [306, 492], legLowerR: [312, 672], footR: [314, 835],
    skirt: [298, 490], tail: [286, 500], cape: [292, 228],
  }),
  // 既定の重なり順: 首 100・腰 110・胴体 120・スカート 130。奥の腕は胴の後ろ・手前の脚は胴の前（スカートの下）。
  z: { armUpperL: 95, armLowerL: 96, handL: 97, itemL: 98, legUpperR: 125, legLowerR: 126, footR: 127 },
};

export const BUILTIN_TEMPLATES: readonly RigTemplate[] = [FRONT_STANDARD, FRONT_SD, SIDE_STANDARD];
