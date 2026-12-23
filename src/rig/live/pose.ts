// 演技の値（LiveParams）→ 1 コマの姿勢（FramePose）。契約は docs/assetmaker/pro-contract.md §4。毎コマ呼ばれるので、覚えられる物は覚えておく。
// 顔は src/rig/face の決まり（withFace）で動かし、骨は 頭・首・胸 だけを動かす。強さ（gain）を掛けるのも、切った所（parts）を外すのもここ。
// 切った所の骨と絵は、姿勢に入れない（描いたまま・録りにも残らない）。
import { browRise, withFace } from '../face/params.ts';
import { canTurn, headShape } from '../face/warp.ts';
import type { FaceState } from '../face/params.ts';
import { unitOf } from '../family.ts';
import { JAW_OPEN_DEG, JAW_OPEN_TY, mouthReadiness, mouthStretch } from '../lipsync.ts';
import { REST_BONE } from '../types.ts';
import type { BonePose, FramePose, RigCharacter, RigTemplate } from '../types.ts';
import type { LiveOptions, LivePart, LiveParams } from './types.ts';

/** かしげの上限（度。強さを掛けた後）と、首・胸へ分ける割合。 */
const ROLL_MAX = 35; const NECK = 0.3; const CHEST = 0.12;
/** 顔の向き 1 で、頭ごとずれる量（体の大きさの比）。 */
const HEAD_SLIDE = 0.012;
/** 横向きの絵で、上下の向き 1 のうなずき（度）。真横の絵には顔の向きが効かないので、代わりに頭を回す。 */
const NOD = 14;
/** 体のずれ: 頭の幅 1 つ分動いた時の量と、その上限（体の大きさの比）。これより大きいと、胴と腰の継ぎ目が開いて見える。 */
const BODY = 0.06; const BODY_MAX = 0.05;

/** キャラクターごとに変わらない事。 */
interface Facts {
  /** 顔の向きが絵に効く（正面と斜め）。 */
  readonly turn: boolean;
  /** 四足は、前脚が胸に付いている。胸を動かすと足がすべるので、首だけを使う。 */
  readonly quad: boolean;
  readonly side: boolean;
  /** 頭の大きいキャラクター（SD）は胴が小さいので、体のずれを 2 倍まで大きくする。 */
  readonly wide: number;
  /** 下あごの絵がある・口の絵が 1 枚だけで、口の骨を伸ばして見せる。 */
  readonly jaw: boolean; readonly stretch: boolean;
}
const facts = new WeakMap<RigCharacter, Facts>();
function factsOf(c: RigCharacter, t: RigTemplate): Facts {
  const hit = facts.get(c);
  if (hit) return hit;
  const f: Facts = {
    turn: canTurn(c), quad: t.family === 'quadruped', side: c.view === 'side', wide: Math.min(2, Math.max(1, (2 * headShape(c, t).rx) / unitOf(c.joints))),
    jaw: !!c.slots.jaw?.variants.length, stretch: mouthReadiness(c) === 'no-open',
  };
  facts.set(c, f);
  return f;
}

/** まゆの高さ 1 の動き（livePose の rise）。 */
export const liveRise = (c: RigCharacter, t: RigTemplate): number => browRise(c, headShape(c, t).ry);

const clamp = (v: number, m: number): number => (v > m ? m : v < -m ? -m : v || 0); // 数でない値と -0 は 0
const tidy = (v: number, n: number): number => Math.round(v * n) / n || 0;
const bone = (p: Partial<BonePose>): BonePose => ({ ...REST_BONE, ...p });

export function livePose(c: RigCharacter, t: RigTemplate, p: LiveParams, o: LiveOptions, rise: number): FramePose {
  const f = factsOf(c, t);
  const gain = (k: LivePart): number => (o.parts[k] ? Math.max(0, o.gain[k]) || 0 : 0);
  const bones: FramePose['bones'] = {}; const slots: FramePose['slots'] = {};

  const turn = gain('turn'); const body = gain('body');
  const x = clamp(p.turnX * turn, 1); const y = clamp(p.turnY * turn, 1); const roll = clamp(p.roll * turn, ROLL_MAX);
  if (o.parts.turn) {
    bones.head = bone({ rot: tidy(clamp(roll + (f.side ? y * NOD : 0), ROLL_MAX), 100), tx: f.turn ? tidy(x * HEAD_SLIDE, 1e5) : 0, ty: tidy(y * HEAD_SLIDE, 1e5) });
    bones.neck = bone({ rot: tidy(roll * (f.quad ? NECK + CHEST : NECK), 100) });
  }
  if (o.parts.body && !f.quad) {
    const move = (v: number): number => tidy(clamp(v * BODY * body, BODY_MAX) * f.wide, 1e5);
    bones.chest = bone({ rot: tidy(clamp(roll * CHEST * body, ROLL_MAX), 100), tx: move(p.shiftX), ty: move(p.shiftY) });
  }

  const face: Partial<FaceState> = {};
  if (o.parts.turn && f.turn) { face.turnX = x; face.turnY = y; }
  if (o.parts.gaze) { const k = gain('gaze'); face.gazeX = p.gazeX * k; face.gazeY = p.gazeY * k; }
  // 横向きで見える目とまゆは、手前の 1 つ。どちらの目をつぶっても閉じる
  if (o.parts.lids) { const k = gain('lids'); const both = Math.max(p.lidL, p.lidR); face.lidL = (f.side ? both : p.lidL) * k; face.lidR = (f.side ? both : p.lidR) * k; }
  if (o.parts.brows) { const k = gain('brows'); const mid = (p.browL + p.browR) / 2; face.browL = (f.side ? mid : p.browL) * k; face.browR = (f.side ? mid : p.browR) * k; face.browTilt = p.browTilt * k; }

  if (o.parts.mouth) {
    const k = p.mouth.shape === 'n' ? 0 : tidy(Math.min(1, Math.max(0, p.mouth.level * gain('mouth'))), 100); const shape = k > 0 ? p.mouth.shape : 'n';
    slots.mouth = { tag: k > 0 ? 'open' : 'closed', shape, level: k };
    // セリフの口パク（lipsync.ts）と同じ見せ方
    if (f.jaw) bones.jaw = bone(f.side ? { rot: JAW_OPEN_DEG * k } : { ty: JAW_OPEN_TY * k });
    if (f.stretch) bones.mouth = bone(mouthStretch(shape, k));
  }
  // withFace は -1〜1 に収め、1/1000 に丸める
  return withFace({ bones, slots }, face, rise);
}
