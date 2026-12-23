// 組み込みの素体テンプレート。関節の位置は「人として自然な所」を手で決めた物（骨は family.ts の骨ぜんぶ）。
// 正面は画面で見た左／右。横向きは右向きで、L = 奥・R = 手前（z で奥の腕と脚を胴の後ろ・手前を前にする）。
import { completeJoints } from './family.ts';
import { HUMANOID_BONES } from './types.ts';
import type { RigTemplate, Vec2 } from './types.ts';

type J = [number, number];
function joints(o: Record<string, J>): Record<string, Vec2> {
  const out: Record<string, Vec2> = {};
  for (const [k, v] of Object.entries(o)) out[k] = { x: v[0], y: v[1] };
  // 人の素体は、動物の部分（耳・下あご・しっぽの中と先）の関節を書かない（ほかの関節から決まる）
  const all = completeJoints(out);
  return Object.fromEntries(HUMANOID_BONES.filter((b) => all[b.id]).map((b) => [b.id, all[b.id]]));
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

// ---- 斜め（右を向く。L = 画面の左 = 手前・R = 画面の右 = 奥）-----------------------------------------

/** 斜めの重なり順: 奥（R）の腕と脚を胴の後ろへ・手前（L）の脚を腰の前（胴の下）へ。 */
const QUARTER_Z: Record<string, number> = {
  armUpperR: 92, armLowerR: 93, handR: 94, itemR: 95,
  legUpperR: 40, legLowerR: 50, footR: 60, legUpperL: 112, legLowerL: 114, footL: 116,
};

/** 人・斜め・約 6.5 頭身（600×900）。 */
const QUARTER_STANDARD: RigTemplate = {
  version: 1, id: 'quarter-standard', name: '斜め', family: 'humanoid', view: 'quarter', width: 600, height: 900, builtin: true,
  joints: joints({
    root: [300, 860], hip: [298, 480], chest: [298, 400], neck: [300, 215], head: [304, 178],
    eyeL: [294, 119], eyeR: [340, 118], browL: [294, 99], browR: [340, 98], mouth: [322, 152],
    hairBack: [292, 62], hairSideL: [252, 88], hairSideR: [346, 88], hairFront: [310, 52],
    armUpperL: [244, 240], armLowerL: [230, 400], handL: [232, 547],
    armUpperR: [350, 236], armLowerR: [364, 392], handR: [378, 534],
    legUpperL: [274, 494], legLowerL: [272, 676], footL: [264, 838],
    legUpperR: [324, 490], legLowerR: [330, 664], footR: [326, 818],
    skirt: [298, 490], tail: [282, 500], cape: [292, 228],
  }),
  z: QUARTER_Z,
};

/** 人・斜め・SD・約 2.6 頭身（640×648）。関節は、実際に描かれた SD の絵（右を向いた斜め）から取った物。 */
const QUARTER_SD: RigTemplate = {
  version: 1, id: 'quarter-sd', name: '斜めの SD', family: 'humanoid', view: 'quarter', width: 640, height: 648, builtin: true,
  joints: joints({
    root: [321, 623], hip: [336, 445], chest: [338, 391], neck: [339, 339], head: [336, 319],
    eyeL: [317, 248], eyeR: [398, 248], browL: [318, 220], browR: [404, 225], mouth: [356, 297],
    hairBack: [326, 192], hairSideL: [278, 194], hairSideR: [429, 212], hairFront: [352, 144],
    armUpperL: [296, 353], armLowerL: [277, 407], handL: [259, 449],
    armUpperR: [362, 356], armLowerR: [382, 410], handR: [399, 451],
    legUpperL: [309, 461], legLowerL: [298, 518], footL: [287, 590],
    legUpperR: [363, 452], legLowerR: [355, 506], footR: [352, 580],
    skirt: [336, 449], tail: [318, 457], cape: [334, 346],
  }),
  z: QUARTER_Z,
};

// ---- 獣人（人型の骨のまま。耳は頭の上・しっぽは 3 節）------------------------------------------------

/** 獣人・正面・約 5 頭身（600×900）。しっぽは、斜め・横向きと同じく画面の左へ出る（しっぽの動きを共有するため）。 */
const BEAST_FRONT: RigTemplate = {
  version: 1, id: 'beast-front', name: '獣人・正面', family: 'humanoid', view: 'front', anatomy: 'animal', width: 600, height: 900, builtin: true,
  joints: joints({
    root: [300, 862], hip: [300, 520], chest: [300, 430], neck: [300, 288], head: [300, 264],
    eyeL: [260, 178], eyeR: [340, 178], browL: [260, 149], browR: [340, 149], mouth: [300, 225], jaw: [300, 229],
    earL: [244, 106], earR: [356, 106],
    hairBack: [300, 94], hairSideL: [210, 150], hairSideR: [390, 150], hairFront: [300, 84],
    armUpperL: [224, 314], armLowerL: [198, 438], handL: [184, 554],
    armUpperR: [376, 314], armLowerR: [402, 438], handR: [416, 554],
    legUpperL: [264, 538], legLowerL: [258, 686], footL: [254, 822],
    legUpperR: [336, 538], legLowerR: [342, 686], footR: [346, 822],
    skirt: [300, 530], tail: [282, 540], tailMid: [196, 608], tailTip: [120, 566], cape: [300, 300],
  }),
};

/** 獣人・正面の SD・約 2.3 頭身（512×560）。 */
const BEAST_SD: RigTemplate = {
  version: 1, id: 'beast-sd', name: '獣人・正面の SD', family: 'humanoid', view: 'front', anatomy: 'animal', width: 512, height: 560, builtin: true,
  joints: joints({
    root: [256, 534], hip: [256, 400], chest: [256, 356], neck: [256, 304], head: [256, 282],
    eyeL: [204, 194], eyeR: [308, 194], browL: [204, 158], browR: [308, 158], mouth: [256, 246], jaw: [256, 250],
    earL: [184, 100], earR: [328, 100],
    hairBack: [256, 84], hairSideL: [146, 160], hairSideR: [366, 160], hairFront: [256, 72],
    armUpperL: [208, 322], armLowerL: [184, 366], handL: [170, 408],
    armUpperR: [304, 322], armLowerR: [328, 366], handR: [342, 408],
    legUpperL: [234, 412], legLowerL: [231, 462], footL: [229, 508],
    legUpperR: [278, 412], legLowerR: [281, 462], footR: [283, 508],
    skirt: [256, 405], tail: [240, 418], tailMid: [172, 452], tailTip: [118, 422], cape: [256, 312],
  }),
};

/** 獣人・斜め（600×900）。 */
const BEAST_QUARTER: RigTemplate = {
  version: 1, id: 'beast-quarter', name: '獣人・斜め', family: 'humanoid', view: 'quarter', anatomy: 'animal', width: 600, height: 900, builtin: true,
  joints: joints({
    root: [300, 862], hip: [298, 520], chest: [298, 430], neck: [300, 288], head: [302, 264],
    eyeL: [286, 178], eyeR: [354, 177], browL: [284, 149], browR: [356, 149], mouth: [340, 226], jaw: [322, 232],
    earL: [252, 108], earR: [350, 106],
    hairBack: [296, 94], hairSideL: [218, 150], hairSideR: [384, 150], hairFront: [306, 84],
    armUpperL: [238, 318], armLowerL: [222, 444], handL: [224, 562],
    armUpperR: [360, 310], armLowerR: [378, 430], handR: [394, 542],
    legUpperL: [270, 542], legLowerL: [268, 692], footL: [260, 828],
    legUpperR: [324, 536], legLowerR: [332, 678], footR: [328, 806],
    skirt: [298, 530], tail: [270, 540], tailMid: [184, 606], tailTip: [112, 560], cape: [292, 300],
  }),
  z: QUARTER_Z,
};

/** 獣人・横向き（右向き・600×900）。L = 奥・R = 手前。 */
const BEAST_SIDE: RigTemplate = {
  version: 1, id: 'beast-side', name: '獣人・横向き', family: 'humanoid', view: 'side', anatomy: 'animal', width: 600, height: 900, builtin: true,
  joints: joints({
    root: [300, 862], hip: [298, 520], chest: [298, 430], neck: [300, 288], head: [306, 262],
    eyeL: [366, 178], eyeR: [354, 178], browL: [366, 150], browR: [354, 150], mouth: [381, 222], jaw: [340, 232],
    earL: [324, 106], earR: [288, 110],
    hairBack: [270, 94], hairSideL: [290, 150], hairSideR: [290, 150], hairFront: [312, 84],
    armUpperL: [308, 316], armLowerL: [304, 440], handL: [312, 556],
    armUpperR: [294, 318], armLowerR: [288, 442], handR: [298, 560],
    legUpperL: [304, 538], legLowerL: [306, 686], footL: [292, 822],
    legUpperR: [292, 540], legLowerR: [294, 688], footR: [280, 824],
    skirt: [298, 530], tail: [262, 536], tailMid: [180, 594], tailTip: [104, 552], cape: [286, 300],
  }),
  z: {
    armUpperL: 95, armLowerL: 96, handL: 97, itemL: 98, legUpperR: 125, legLowerR: 126, footR: 127,
    animalEarR: 352,
  },
};

// ---- 四足（横向き・右向き）。骨の id は人型と共通: 前脚 = arm*・後ろ脚 = leg*（family.ts の QUADRUPED）------------

/** 四足の重なり順: 奥の脚 → しっぽ → 腰 → 首 → 胴 → 手前の脚 → 頭。手前の耳は頭の前。 */
const QUAD_Z: Record<string, number> = {
  legUpperL: 40, legLowerL: 42, footL: 44, armUpperL: 50, armLowerL: 52, handL: 54, itemL: 56,
  tailTip: 26, tailMid: 28, tail: 30, hips: 116, neck: 118, body: 120, hairBack: 122, bodyAcc: 124,
  legUpperR: 130, legLowerR: 132, footR: 134, armUpperR: 140, armLowerR: 142, handR: 144, itemR: 146, animalEarR: 352,
};

/** 四足・標準（800×640）。 */
const QUAD_STANDARD: RigTemplate = {
  version: 1, id: 'quad-standard', name: '四足', family: 'quadruped', view: 'side', width: 800, height: 640, builtin: true,
  joints: joints({
    root: [388, 600], hip: [252, 322], chest: [408, 322], neck: [520, 288], head: [590, 214],
    eyeL: [636, 170], eyeR: [626, 170], browL: [636, 148], browR: [626, 148], mouth: [662, 206], jaw: [628, 214],
    earL: [598, 122], earR: [572, 126],
    hairBack: [540, 200], hairSideL: [580, 160], hairSideR: [580, 160], hairFront: [600, 108],
    armUpperL: [518, 356], armLowerL: [502, 436], handL: [516, 516],
    armUpperR: [494, 360], armLowerR: [476, 442], handR: [490, 522],
    legUpperL: [280, 352], legLowerL: [312, 446], footL: [268, 516],
    legUpperR: [256, 356], legLowerR: [288, 452], footR: [244, 522],
    skirt: [252, 330], tail: [204, 304], tailMid: [134, 326], tailTip: [72, 376], cape: [500, 280],
  }),
  z: QUAD_Z,
};

/** 四足の SD（640×560）。頭が大きく脚が短い。 */
const QUAD_SD: RigTemplate = {
  version: 1, id: 'quad-sd', name: '四足の SD', family: 'quadruped', view: 'side', width: 640, height: 560, builtin: true,
  joints: joints({
    root: [280, 524], hip: [196, 374], chest: [276, 372], neck: [346, 346], head: [392, 302],
    eyeL: [462, 216], eyeR: [450, 216], browL: [462, 184], browR: [450, 184], mouth: [477, 270], jaw: [440, 284],
    earL: [414, 116], earR: [370, 124],
    hairBack: [350, 240], hairSideL: [390, 200], hairSideR: [390, 200], hairFront: [408, 92],
    armUpperL: [348, 408], armLowerL: [340, 446], handL: [346, 482],
    armUpperR: [328, 412], armLowerR: [318, 450], handR: [324, 486],
    legUpperL: [218, 404], legLowerL: [232, 446], footL: [214, 480],
    legUpperR: [198, 408], legLowerR: [212, 450], footR: [194, 484],
    skirt: [196, 380], tail: [160, 358], tailMid: [112, 330], tailTip: [72, 276], cape: [330, 340],
  }),
  z: QUAD_Z,
};

/** 組み込みの素体。最初の 3 つは前からの並びのまま（既定は先頭）。 */
export const BUILTIN_TEMPLATES: readonly RigTemplate[] = [
  FRONT_STANDARD, FRONT_SD, SIDE_STANDARD, QUARTER_STANDARD, QUARTER_SD,
  BEAST_FRONT, BEAST_SD, BEAST_QUARTER, BEAST_SIDE,
  QUAD_STANDARD, QUAD_SD,
];
