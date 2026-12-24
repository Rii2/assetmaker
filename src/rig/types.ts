/**
 * Phase 9・10（キャラクターを動かす = 10 アニメ）の契約。正本は docs/assetmaker/p9-contract.md、考え方は rig-design.md。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 *
 * 座標: 画素・左上が原点・y は下向き。角度は度で、正の回転は画面で時計回り。
 * 左右: 正面のテンプレートでは「画面で見た左／右」。横向きでは L = 奥・R = 手前（キャラクターは右を向く）。
 */
import type { RGBAImage } from '../core/types.ts';
import type { PartKind } from '../parts/types.ts';
import type { FillItem } from './fill.ts';
import type { ColorRecipe, PaletteColor } from './recolor.ts';

// ---- 数 ----------------------------------------------------------------------------------

export interface Vec2 { x: number; y: number }
/** アフィン行列 [a, b, c, d, e, f]: x' = a·x + c·y + e・y' = b·x + d·y + f（Canvas の setTransform と同じ並び）。 */
export type Mat = readonly [number, number, number, number, number, number];
export interface Rect { x: number; y: number; w: number; h: number }

/** 取り込むキャンバスの長辺の上限（画素）。これより大きい絵は取り込むときに縮める（元のファイルは変えない）。 */
export const RIG_MAX_SIDE = 4096;
/** 1 キャラクターのスロットの上限（標準 + 自由なパーツ）と、1 スロットのバリエーションの上限。 */
export const RIG_MAX_SLOTS = 64;
export const RIG_MAX_VARIANTS = 24;
export const RIG_MAX_SKINS = 32;
export const RIG_NAME_MAX = 40;

// ---- 骨格の型（family）: 骨とスロットの決まり -----------------------------------------------

/**
 * humanoid = 人型（人・獣人）・quadruped = 四足。骨の id は共通（四足は 前脚 = arm*・後ろ脚 = leg*）。
 * 動きは family が同じ素体どうしで共有する（docs/assetmaker/animal-contract.md）。
 */
export type RigFamily = 'humanoid' | 'quadruped';
export const RIG_FAMILIES: readonly RigFamily[] = ['humanoid', 'quadruped'];
/** quarter = 斜め（右を向く・L = 画面の左 = 手前・R = 画面の右 = 奥）。 */
export type RigView = 'front' | 'side' | 'quarter';
export const RIG_VIEWS: readonly RigView[] = ['front', 'side', 'quarter'];

/** 揺れ物のばね（髪・スカート・しっぽ）。k = 戻る強さ・c = 止まる強さ・inertia = 親の動きの受けやすさ・max = 振れ幅の上限（度）。 */
export interface SwayDef { k: number; c: number; inertia: number; max: number }

export interface BoneDef {
  id: string;
  /** 画面に出す名前（正面のとき）。 */
  name: string;
  parent: string | null;
  /** 向きを決める相手の骨（この骨の関節 → 相手の関節が「骨の向き」）。無ければ親の向きを継ぐ。 */
  aim?: string;
  sway?: SwayDef;
}

export type SlotGroup = 'head' | 'face' | 'hair' | 'body' | 'arm' | 'leg' | 'other';
export const SLOT_GROUP_TITLE: Record<SlotGroup, string> = { head: '頭', face: '顔', hair: '髪', body: '胴', arm: '腕', leg: '脚', other: 'その他' };

export interface SlotDef {
  id: string;
  name: string;
  /** 付く骨。 */
  bone: string;
  group: SlotGroup;
  /** 重なり順（小さいほど奥）。正面の既定。テンプレートとキャラクターが上書きできる。 */
  z: number;
  /** 08 パーツの種類との対応（自動の割り当てに使う）。 */
  kinds?: readonly PartKind[];
  side?: 'L' | 'R';
  /** 左右の対の相手。 */
  pair?: string;
  /** 利用者が足した自由なパーツ。 */
  custom?: boolean;
}

export interface RigFamilyDef {
  id: RigFamily;
  bones: readonly BoneDef[];
  slots: readonly SlotDef[];
}

/** 人型の骨（親が先に来る順）。 */
export const HUMANOID_BONES: readonly BoneDef[] = [
  { id: 'root', name: '足もと', parent: null },
  { id: 'hip', name: '腰', parent: 'root', aim: 'chest' },
  { id: 'chest', name: '胸', parent: 'hip', aim: 'neck' },
  { id: 'neck', name: '首', parent: 'chest', aim: 'head' },
  { id: 'head', name: '頭', parent: 'neck' },
  { id: 'eyeL', name: '目（左）', parent: 'head' },
  { id: 'eyeR', name: '目（右）', parent: 'head' },
  { id: 'browL', name: '眉（左）', parent: 'head' },
  { id: 'browR', name: '眉（右）', parent: 'head' },
  { id: 'mouth', name: '口', parent: 'head' },
  { id: 'jaw', name: '下あご', parent: 'head' },
  { id: 'earL', name: '動物の耳（左）', parent: 'head', sway: { k: 95, c: 6.5, inertia: 0.55, max: 16 } },
  { id: 'earR', name: '動物の耳（右）', parent: 'head', sway: { k: 95, c: 6.5, inertia: 0.55, max: 16 } },
  { id: 'hairBack', name: '後ろ髪', parent: 'head', sway: { k: 40, c: 4, inertia: 1.0, max: 26 } },
  { id: 'hairSideL', name: '横髪（左）', parent: 'head', sway: { k: 55, c: 4.5, inertia: 0.9, max: 22 } },
  { id: 'hairSideR', name: '横髪（右）', parent: 'head', sway: { k: 55, c: 4.5, inertia: 0.9, max: 22 } },
  { id: 'hairFront', name: '前髪', parent: 'head', sway: { k: 75, c: 5.5, inertia: 0.6, max: 14 } },
  { id: 'armUpperL', name: '上腕（左）', parent: 'chest', aim: 'armLowerL' },
  { id: 'armLowerL', name: '前腕（左）', parent: 'armUpperL', aim: 'handL' },
  { id: 'handL', name: '手（左）', parent: 'armLowerL' },
  { id: 'armUpperR', name: '上腕（右）', parent: 'chest', aim: 'armLowerR' },
  { id: 'armLowerR', name: '前腕（右）', parent: 'armUpperR', aim: 'handR' },
  { id: 'handR', name: '手（右）', parent: 'armLowerR' },
  { id: 'legUpperL', name: '太もも（左）', parent: 'hip', aim: 'legLowerL' },
  { id: 'legLowerL', name: 'すね（左）', parent: 'legUpperL', aim: 'footL' },
  { id: 'footL', name: '足（左）', parent: 'legLowerL' },
  { id: 'legUpperR', name: '太もも（右）', parent: 'hip', aim: 'legLowerR' },
  { id: 'legLowerR', name: 'すね（右）', parent: 'legUpperR', aim: 'footR' },
  { id: 'footR', name: '足（右）', parent: 'legLowerR' },
  { id: 'skirt', name: 'スカート', parent: 'hip', sway: { k: 60, c: 4.5, inertia: 0.5, max: 12 } },
  { id: 'tail', name: 'しっぽ', parent: 'hip', sway: { k: 30, c: 3, inertia: 1.2, max: 30 } },
  { id: 'tailMid', name: 'しっぽ（中）', parent: 'tail', sway: { k: 34, c: 3.4, inertia: 0.5, max: 18 } },
  { id: 'tailTip', name: 'しっぽ（先）', parent: 'tailMid', sway: { k: 38, c: 3.6, inertia: 0.5, max: 20 } },
  { id: 'cape', name: 'マント', parent: 'chest', sway: { k: 35, c: 3.5, inertia: 1.0, max: 18 } },
];

/**
 * 顔の動きの操作つまみ（docs/assetmaker/face-contract.md）。骨と同じ形のキー（bone と tx・ty）で動きに書けるが、絵は付かず、
 * 骨の並び（HUMANOID_BONES・boneOrder）には入らない。顔の向き・視線は tx = 右へ、ty = 下へ（-1〜1）。まぶたは ty（0 = 描いたまま・1 = 閉じる・負 = 見開く）。
 */
export const FACE_CONTROLS: readonly BoneDef[] = [
  { id: 'faceTurn', name: '顔の向き', parent: 'head' },
  { id: 'gaze', name: '視線', parent: 'head' },
  { id: 'lidL', name: 'まぶた（左）', parent: 'head' },
  { id: 'lidR', name: 'まぶた（右）', parent: 'head' },
];

/** 人型のスロット（奥 → 手前の順。z は並びの番号 × 10）。 */
const S = (id: string, name: string, bone: string, group: SlotGroup, extra: Partial<SlotDef> = {}): Omit<SlotDef, 'z'> => ({ id, name, bone, group, ...extra });
const HUMANOID_SLOT_ORDER: readonly Omit<SlotDef, 'z'>[] = [
  S('hairBack', '後ろ髪', 'hairBack', 'hair'),
  S('cape', 'マント', 'cape', 'other'),
  S('tail', 'しっぽ', 'tail', 'other'),
  S('legUpperL', '太もも（左）', 'legUpperL', 'leg', { kinds: ['leg'], side: 'L', pair: 'legUpperR' }),
  S('legLowerL', 'すね（左）', 'legLowerL', 'leg', { side: 'L', pair: 'legLowerR' }),
  S('footL', '足（左）', 'footL', 'leg', { side: 'L', pair: 'footR' }),
  S('legUpperR', '太もも（右）', 'legUpperR', 'leg', { kinds: ['leg'], side: 'R', pair: 'legUpperL' }),
  S('legLowerR', 'すね（右）', 'legLowerR', 'leg', { side: 'R', pair: 'legLowerL' }),
  S('footR', '足（右）', 'footR', 'leg', { side: 'R', pair: 'footL' }),
  S('neck', '首', 'neck', 'body'),
  S('hips', '腰', 'hip', 'body'),
  S('body', '胴体', 'chest', 'body', { kinds: ['body'] }),
  S('skirt', 'スカート', 'skirt', 'body'),
  S('bodyAcc', '体の飾り', 'chest', 'other', { kinds: ['accessory'] }),
  S('armUpperL', '上腕（左）', 'armUpperL', 'arm', { kinds: ['arm'], side: 'L', pair: 'armUpperR' }),
  S('armLowerL', '前腕（左）', 'armLowerL', 'arm', { side: 'L', pair: 'armLowerR' }),
  S('handL', '手（左）', 'handL', 'arm', { side: 'L', pair: 'handR' }),
  S('itemL', '持ち物（左）', 'handL', 'other', { side: 'L', pair: 'itemR' }),
  S('armUpperR', '上腕（右）', 'armUpperR', 'arm', { kinds: ['arm'], side: 'R', pair: 'armUpperL' }),
  S('armLowerR', '前腕（右）', 'armLowerR', 'arm', { side: 'R', pair: 'armLowerL' }),
  S('handR', '手（右）', 'handR', 'arm', { side: 'R', pair: 'handL' }),
  S('itemR', '持ち物（右）', 'handR', 'other', { side: 'R', pair: 'itemL' }),
  S('earL', '耳（左）', 'head', 'head', { kinds: ['ear'], side: 'L', pair: 'earR' }),
  S('earR', '耳（右）', 'head', 'head', { kinds: ['ear'], side: 'R', pair: 'earL' }),
  S('head', '頭', 'head', 'head', { kinds: ['head'] }),
  S('face', '顔', 'head', 'face', { kinds: ['face'] }),
  S('mouth', '口', 'mouth', 'face', { kinds: ['mouth'] }),
  S('nose', '鼻', 'head', 'face'),
  S('eyeL', '目（左）', 'eyeL', 'face', { kinds: ['eye'], side: 'L', pair: 'eyeR' }),
  S('eyeR', '目（右）', 'eyeR', 'face', { kinds: ['eye'], side: 'R', pair: 'eyeL' }),
  S('browL', '眉（左）', 'browL', 'face', { side: 'L', pair: 'browR' }),
  S('browR', '眉（右）', 'browR', 'face', { side: 'R', pair: 'browL' }),
  S('hairSideL', '横髪（左）', 'hairSideL', 'hair', { side: 'L', pair: 'hairSideR' }),
  S('hairSideR', '横髪（右）', 'hairSideR', 'hair', { side: 'R', pair: 'hairSideL' }),
  S('hairFront', '前髪', 'hairFront', 'hair', { kinds: ['hair'] }),
  S('headAcc', '頭の飾り', 'head', 'other'),
];
/**
 * 動物の体の部分。人の素体にも付けられる（獣耳のキャラクターなど）。
 * z は前からあるスロットの間の数を直に書く（前からあるスロットの z は動かさない = 保存した重なり順がそのまま生きる）。
 */
const ANIMAL_SLOT_ORDER: readonly SlotDef[] = [
  { ...S('tailTip', 'しっぽ（先）', 'tailTip', 'other'), z: 26 },
  { ...S('tailMid', 'しっぽ（中）', 'tailMid', 'other'), z: 28 },
  { ...S('animalEarL', '動物の耳（左）', 'earL', 'head', { side: 'L', pair: 'animalEarR' }), z: 244 },
  { ...S('animalEarR', '動物の耳（右）', 'earR', 'head', { side: 'R', pair: 'animalEarL' }), z: 246 },
  { ...S('jaw', '下あご', 'jaw', 'face'), z: 262 },
  { ...S('muzzle', 'マズル', 'head', 'face'), z: 265 },
];
export const ANIMAL_SLOT_IDS: ReadonlySet<string> = new Set(ANIMAL_SLOT_ORDER.map((s) => s.id));
export const HUMANOID_SLOTS: readonly SlotDef[] = [...HUMANOID_SLOT_ORDER.map((s, i) => ({ ...s, z: (i + 1) * 10 })), ...ANIMAL_SLOT_ORDER]
  .sort((a, b) => a.z - b.z);
export const HUMANOID: RigFamilyDef = { id: 'humanoid', bones: HUMANOID_BONES, slots: HUMANOID_SLOTS };

// ---- テンプレート（素体）--------------------------------------------------------------------

/**
 * 素体テンプレート。骨とスロットは family が決め、テンプレートは「関節の位置」と向きだけを持つ。
 * 同じ family のテンプレートどうしは、アニメーションをそのまま共有できる。
 */
export interface RigTemplate {
  version: 1;
  /** 組み込みは templates.ts（'front-standard'・'beast-front'・'quad-standard' など）。自分の物は 'user-…'。 */
  id: string;
  name: string;
  family: RigFamily;
  view: RigView;
  /** 'animal' = 獣人（人型の体に、動物の耳・マズル・しっぽ）。四足はいつも動物なので書かなくてよい。省略 = 人。 */
  anatomy?: 'animal';
  width: number;
  height: number;
  /** 全部の骨の関節（基準の姿勢）。 */
  joints: Record<string, Vec2>;
  /** このテンプレートだけの重なり順（横向きは奥の手足を胴の後ろへ）。 */
  z?: Record<string, number>;
  /** このテンプレートだけの呼び名（横向きは「腕（手前）」「腕（奥）」）。 */
  slotNames?: Record<string, string>;
  /** 骨ごとの可動域（度・基準の姿勢からの rot・[下限, 上限]）。無ければ向きごとの既定（limits.ts の limitsFor）。スタジオ（studio-contract.md）。 */
  limits?: Readonly<Record<string, readonly [number, number]>>;
  builtin: boolean;
}

// ---- キャラクター ---------------------------------------------------------------------------

/** スロットに入る 1 枚の絵（バリエーション）。書き換えない（変えるときは新しい物を作る。履歴が同じ画像を共有する）。 */
export interface Attachment {
  readonly id: string;
  /** バリエーションの名前（「基本」「笑顔」「閉じ目」…）。 */
  readonly name: string;
  /** 切り詰めた絵。 */
  readonly image: RGBAImage;
  /** 基準の姿勢でのキャンバス上の左上。 */
  readonly x: number;
  readonly y: number;
}

export interface SlotContent {
  readonly variants: readonly Attachment[];
  /** 出しているバリエーションの番号。-1 = 出さない。 */
  readonly active: number;
}

/** 着せ替えの組。pick に無いスロットは変えない。null = そのスロットを出さない。 */
export interface Skin {
  readonly id: string;
  readonly name: string;
  readonly pick: Readonly<Record<string, string | null>>;
  /**
   * 色違いのスキンだけ: 動きの印（閉じ・開き）で選ばれる、このスキンの色の写しの絵の id（スロット → id の列）。
   * このスキンを着ている（pick の絵が出ている）スロットでは、印で選ぶときもここにある絵を先に選ぶ。無ければ従来どおり。
   */
  readonly alts?: Readonly<Record<string, readonly string[]>>;
}

/** キャラクター。書き換えない（編集は src/rig/character.ts の関数が新しい物を返す）。 */
export interface RigCharacter {
  readonly version: 1;
  readonly name: string;
  readonly family: RigFamily;
  readonly templateId: string;
  readonly view: RigView;
  readonly width: number;
  readonly height: number;
  /** 全部の骨の関節（このキャラクターの絵に合わせた位置）。 */
  readonly joints: Readonly<Record<string, Vec2>>;
  /** 絵が入っているスロットだけ。 */
  readonly slots: Readonly<Record<string, SlotContent>>;
  /** 利用者が足した自由なパーツ（標準の骨のどれかに付く）。 */
  readonly customSlots: readonly SlotDef[];
  /** 上書きした重なり順。 */
  readonly z: Readonly<Record<string, number>>;
  readonly skins: readonly Skin[];
  /** まだどのスロットにも入れていない絵（取り込んだときの名前のまま）。 */
  readonly loose: readonly Attachment[];
  /** アニメーションのとき、骨の向きをテンプレートの姿勢へ寄せる強さ（0 = 描いた姿勢のまま・1 = テンプレートどおり）。 */
  readonly poseMatch: number;
  /** 次に振る絵の id の番号（'a1'・'a2'…。消しても戻さない）。 */
  readonly nextId: number;
  /** なめらかな変形（Phase 11・docs/assetmaker/p11-contract.md）。無い・enabled でないキャラクターは、従来どおり硬いパーツで動く。 */
  readonly deform?: RigDeform;
  /** いつもの顔（向き・視線・まぶた・まゆ）。どの動きにも足される。無ければ描いたまま。docs/assetmaker/face-contract.md。 */
  readonly face?: RigFace;
}

/** 顔の表情。書いていない項目は 0（描いたまま）。どれも -1〜1。 */
export interface RigFace {
  /** 顔の向き（+ = 画面の右・+ = 下）。 */
  readonly turnX?: number;
  readonly turnY?: number;
  readonly gazeX?: number;
  readonly gazeY?: number;
  /** まぶた（1 = 閉じる・負 = 見開く）。 */
  readonly lidL?: number;
  readonly lidR?: number;
  /** まゆの高さ（+ = 上）。 */
  readonly browL?: number;
  readonly browR?: number;
  /** まゆの傾き（+ = 怒り・- = 困り）。 */
  readonly browTilt?: number;
}

// ---- なめらかな変形（docs/assetmaker/p11-contract.md。実装は src/rig/deform/）-----------------

/** rigid = 硬いまま・bend = 関節で曲がる・soft = 根もとから先へ鎖で揺れる（髪・服・耳・しっぽ）。 */
export type DeformMode = 'rigid' | 'bend' | 'soft';
/** スロットごとの手直し。無い項目は自動（形と骨から決める）。 */
export interface SlotDeform {
  readonly mode?: DeformMode;
  /** bend: 曲がる幅の倍率（0.25〜3・既定 1）。 */
  readonly width?: number;
  /** soft: 根もとで動かない長さの割合（0〜0.9）。 */
  readonly pin?: number;
  /** soft: 揺れの大きさの倍率（0〜3・既定 1）。 */
  readonly amp?: number;
  /** soft: 戻る強さの倍率（0.25〜4・既定 1）。 */
  readonly stiff?: number;
}
export interface RigDeform {
  readonly version: 1;
  readonly enabled: boolean;
  /** 風の強さ（0〜2）。揺れる物だけに効く。繰り返す動きでは周期に合わせて閉じる。 */
  readonly wind: number;
  readonly slots: Readonly<Record<string, SlotDeform>>;
}

/** バリエーションの名前から読む印。アニメーションと自動の動きが使う。 */
export type VariantTag = 'closed' | 'open';
export const VARIANT_TAG_WORDS: Record<VariantTag, readonly string[]> = {
  closed: ['閉じ', 'とじ', 'closed', 'close', 'blink'],
  open: ['開き', '開け', 'あ', 'open'],
};

// ---- 口の形と、絵の選び方（docs/assetmaker/pro-contract.md §1）--------------------------------

/** 口の形。a・i・u・e・o = 母音、n = 閉じた口（ん・ま行・間）。 */
export type MouthShape = 'a' | 'i' | 'u' | 'e' | 'o' | 'n';
export const MOUTH_SHAPES: readonly MouthShape[] = ['a', 'i', 'u', 'e', 'o', 'n'];

/**
 * スロットに「どの絵を出すか」の指し方。決まる順: pick（名前）→ shape（口の形）→ tag（印）→ 今の絵。
 * 上の物で絵が見つからなければ下へ落ちる（pick が null の時だけは「何も出さない」で決まり）。選ぶのは family.ts の pickAttachment（画面・書き出し・ゲーム用の player で同じ決まり）。
 */
export interface SlotWant {
  tag?: VariantTag | null;
  /** 口の形（口のスロットだけで効く）。 */
  shape?: MouthShape;
  /** 口の開き具合（0〜1・省略 = 1）。0.5 未満は「半開き」「小」の絵があれば、それを先に出す。 */
  level?: number;
  /** バリエーションの名前。null = 何も出さない。 */
  pick?: string | null;
}
/** 絵の差し替えのキー（補間しない・次のキーまで続く）。 */
export interface SwapKey extends SlotWant { t: number; tag: VariantTag | null }
/** 声に合わせた口の並び（セリフの頭からの秒）。shape・level が無い物は、前からの「開き・閉じ」だけの口パク。shape === 'n' ⇔ tag === 'closed'。 */
export interface MouthKey { t: number; tag: 'open' | 'closed'; shape?: MouthShape; level?: number }

// ---- 取り込みの元（08 のパーツ・レイヤー分けの PSD に共通の形）-------------------------------

export interface RigSourceLayer {
  name: string;
  /** 入っているグループの名前（外 → 内）。 */
  path: string[];
  /** 切り詰めた絵。 */
  image: RGBAImage;
  x: number;
  y: number;
  hidden: boolean;
  /** 08 から来たときの種類。 */
  kind?: PartKind;
  /** 標準のスロットが無い物（眼鏡・羽など）を、自由なパーツとして付ける骨（AI の自動パーツ分け。autosplit-contract.md）。 */
  attach?: { bone: string; group: SlotGroup };
}
/** layers は上（手前）から順。 */
export interface RigSource {
  name: string;
  width: number;
  height: number;
  layers: RigSourceLayer[];
  /** 取り込むときに縮めた倍率（縮めていなければ 1）。 */
  scale: number;
  /** 読み飛ばした物（空のレイヤー・ガイド・調整レイヤーなど）の数。 */
  skipped: number;
  /** レイヤーの重なりの順を、素体の既定より優先する（1 枚の絵を分けた物。重ね戻すと元の絵になる）。隠れた所も描いてあるので「埋める」も掛けない。 */
  keepOrder?: boolean;
  /** 読むときに分かった事（「絵が大きいので 4096 に縮めました」「マスクを 3 枚に反映しました」など）。buildCharacter の notes の頭に付く。 */
  notes?: string[];
}

export interface BuildOptions {
  /** 腕・脚が 1 枚のとき、ひじ・ひざで 2 枚に分ける。 */
  splitLimbs: boolean;
  /** 重なりで隠れていた所を、周りの色を広げて埋める（08 から来たときの既定 = true・PSD の既定 = false）。 */
  fillHidden: boolean;
  /**
   * 関節の決め方。template = テンプレートの関節を、キャンバスの大きさの比で写す（素体の PSD に描いた絵）。
   * fit = 絵全体の外接に合わせてから、パーツの形で 1 つずつ直す。
   * auto = キャンバスの縦横比がテンプレートと 1% 以内で同じなら template、違えば fit。
   */
  joints: 'auto' | 'template' | 'fit';
  /**
   * 名前に意味の無いレイヤー（「レイヤー 12」「選択部分から」「挿入されたイメージ」など）を、素体の形と場所から当てる
   * （省略 = しない。取り込みの画面と 09 一括は true を渡す）。意味のある名前で読めない物は、今までどおり未割り当てに残す。
   * 当てた物は notes に出す。pro-contract.md §6。
   */
  guess?: boolean;
  /** 重なりの順。template = 素体の既定（省略時）・psd = 描いた順のまま・auto = 素体の順だと見た目が PSD と変わる時だけ、描いた順にする。 */
  order?: 'template' | 'psd' | 'auto';
}

// ---- アニメーション ---------------------------------------------------------------------------

export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'step';
/** 自由な補間（3 次ベジェ・CSS の cubic-bezier と同じ [x1, y1, x2, y2]）。x は 0〜1・y は -1〜2（行き過ぎ・ためが作れる）。 */
export type EaseCurve = readonly [number, number, number, number];
/** t = 秒・v = 値・ease = 次のキーまでの変わり方（既定 inOut）・curve = あれば ease の代わりに使う（curve を知らない古い読み手は ease で読む）。 */
export interface Key { t: number; v: number; ease?: Ease; curve?: EaseCurve }
/** rot = 度（基準の姿勢から）・tx / ty = 体の大きさ（腰 → 首の長さ）の比・sx / sy = 倍率（基準 1）。 */
export type BoneProp = 'rot' | 'tx' | 'ty' | 'sx' | 'sy';
export interface BoneTrack { bone: string; prop: BoneProp; keys: Key[] }
/**
 * スロットのトラック。alpha = 透明度（0〜1・補間する）・tags = その時刻から出す絵（SwapKey・印のほかに口の形と名前でも選べる）・
 * z = 描く順の切り替え（足し分。補間しない・前のキーの値が次のキーまで続く）。
 * slot = 組み込みのスロットの id。自分で足したパーツは `@` ＋ そのパーツの名前（family.ts の slotKey。名前が同じパーツを持つキャラにだけ効く）。
 */
export interface SlotTrack { slot: string; alpha?: Key[]; tags?: SwapKey[]; z?: { t: number; z: number }[] }

/** 画面での分け方（中身には効かない）。 */
export type MotionGroup = 'basic' | 'act' | 'emotion' | 'face' | 'battle' | 'animal';
export const MOTION_GROUP_TITLE: Record<MotionGroup, string> = { basic: '基本', act: '演技・会話', emotion: '感情', face: '顔', battle: 'バトル', animal: '動物' };

export interface RigAnimation {
  version: 1;
  id: string;
  name: string;
  family: RigFamily;
  /** 使える向き。 */
  views: readonly RigView[];
  /** 長さ（秒）。 */
  duration: number;
  loop: boolean;
  tracks: BoneTrack[];
  slotTracks?: SlotTrack[];
  /** 'lock' = 各コマで、見えている絵の一番低い点を基準の姿勢の一番低い点（足の裏）と同じ高さにそろえる（倒れる）。省略 = そろえない。 */
  ground?: 'lock';
  builtin: boolean;
  /** プリセットの分け方（無ければ basic）。 */
  group?: MotionGroup;
  /** 自分の動き（builtin = false）を複製して作ったときの元の id（表示用）。 */
  baseId?: string;
  /** ゲームへ渡す合図（当たり・効果音など）。ゲームの書き出し（Web・DragonBones・シート・パーツ別・Godot）に入る（docs/assetmaker/game-contract.md §2.4）。 */
  events?: { t: number; name: string }[];
}

export interface BonePose { rot: number; tx: number; ty: number; sx: number; sy: number }
export const REST_BONE: Readonly<BonePose> = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };
/** z = そのコマでのスロットの z の足し分（キャラクターの z 〔上書き込み〕に足して並べ直す）。tag・shape・level・pick = 出す絵（SlotWant）。 */
export interface SlotPose extends SlotWant { alpha?: number; z?: number }
/** 1 コマの姿勢。無い骨は基準のまま。 */
export interface FramePose { bones: Record<string, BonePose>; slots: Record<string, SlotPose>; /** アニメーションの ground: 'lock' が写る。stepAuto が最後に接地をそろえる。 */ ground?: boolean; /** 揺れの鎖の角度（度・スロット → 列 × 節を 1 本に並べた物）。deform のあるキャラクターだけ。 */ soft?: Record<string, Float32Array> }

/** 自動の動きの強さ（0 = 切・1 = 標準・2 まで）。 */
export interface AutoMotion { breath: number; blink: number; sway: number }
export const AUTO_DEFAULT: Readonly<AutoMotion> = { breath: 1, blink: 1, sway: 1 };

/** 変形の網（基準の形）。頂点は基準の姿勢のキャンバス座標。書き換えない（絵ごとに覚えて使い回す）。 */
export interface RestMesh {
  /** 頂点の x, y。 */
  readonly rest: Float32Array;
  /** 三角形の頂点の番号（3 つずつ・奥 → 手前の順）。 */
  readonly tris: Uint16Array;
  /** 輪郭の点: 頂点の番号 3 つ（probeTri）と、その混ぜ具合（probeW）。外接と接地に使う。 */
  readonly probeTri: Uint16Array;
  readonly probeW: Float32Array;
}
/** 描く 1 枚。m は「基準の姿勢のキャンバス座標 → 動かした後のキャンバス座標」。 */
export interface DrawItem {
  slot: string; attachment: Attachment; m: Mat; alpha: number;
  /** なめらかな変形: あれば m の代わりに、網の頂点 xy（動かした後のキャンバス座標）で描く。m は一番近い硬い動き（網を扱えない書き出しが使う）。 */
  mesh?: { grid: RestMesh; xy: Float32Array };
}
export interface SolvedPose {
  /** 骨ごとの m（上と同じ意味）。 */
  bones: Record<string, Mat>;
  /** 奥 → 手前の順。 */
  items: DrawItem[];
}

// ---- 書き出し --------------------------------------------------------------------------------

export type RigExportKind = 'sheet' | 'frames' | 'gif' | 'apng' | 'mp4' | 'webm' | 'godot' | 'web' | 'dragonbones' | 'parts' | 'package' | 'psd' | 'template-psd';
export const RIG_FPS_CHOICES: readonly number[] = [8, 12, 15, 24, 30, 60];
export interface RigExportJob {
  kind: RigExportKind;
  /** sheet・frames・gif・apng で書き出すアニメーション。 */
  animIds: string[];
  /** 空 = 今の見た目だけ。入っていればスキンごとに書き出す。 */
  skinIds: string[];
  fps: number;
  /** 0.25〜2。 */
  scale: number;
  /** コマの周りの余白（画素）。 */
  padding: number;
  /** null = 透明。 */
  background: [number, number, number] | null;
  flipX: boolean;
  auto: AutoMotion;
  /** sheet: アニメーションごとに 1 枚／全部を 1 枚に。 */
  sheetLayout: 'per-anim' | 'all-in-one';
  /** sheet の 1 辺の上限（画素）。 */
  maxSheet: number;
  /** frames のファイル名の型: plain = 名前_0001.png・toonz = 名前.0001.png（OpenToonz・Tahoma2D が 1 つの連番として読む）。省略 = plain。 */
  frameNames?: 'plain' | 'toonz';
  /** web・dragonbones・parts: 全部のバリエーションとスキンを入れる（ゲームの中で着せ替える）。省略 = skinIds で選んだ見た目だけ。 */
  allVariants?: boolean;
  /** sheet: コマの周りの透明な所を切り詰めて並べる（JSON に元の大きさと、切った位置が入る）。省略 = マス目のまま。 */
  trim?: boolean;
  /** template-psd: 書き出すキャンバスの長辺（画素・512〜RIG_MAX_SIDE）。省略 = 素体の大きさのまま。 */
  psdSide?: number;
}
/** 動画（mp4・webm）に入れる音。48 kHz・1〜2 本。offset = 動きの頭から音の頭までの秒（負 = 音の途中から）。 */
export interface RigExportSound { animId: string; channels: Float32Array[]; offset: number; volume: number }
export const RIG_EXPORT_DEFAULT: Readonly<RigExportJob> = {
  kind: 'sheet', animIds: [], skinIds: [], fps: 12, scale: 1, padding: 2, background: null, flipX: false,
  auto: AUTO_DEFAULT, sheetLayout: 'per-anim', maxSheet: 4096,
};
export interface RigExportFile { name: string; data: Uint8Array }
/** 書き出す前に出す見積もり。 */
export interface RigExportMeasure { frames: number; cellW: number; cellH: number; sheets: { name: string; w: number; h: number }[]; files: number; tooBig: boolean }
/** PNG の読み書き（ブラウザは OffscreenCanvas・試験は sharp を渡す）。 */
export interface PngCodec { encode(img: RGBAImage): Promise<Uint8Array>; decode(bytes: Uint8Array): Promise<RGBAImage> }

// ---- 画面の状態（store）----------------------------------------------------------------------

export type RigStageBg = 'checker' | 'dark' | 'light' | 'green';
export interface RigViewState {
  /** 開いている段（1 素体・2 パーツと骨・3 動きと着せ替え・4 書き出し）。 */
  step: 1 | 2 | 3 | 4;
  /** 再生するアニメーション。null = 基準の姿勢（骨を直すときはこれ）。 */
  animId: string | null;
  playing: boolean;
  /** 0.25〜2。 */
  speed: number;
  auto: AutoMotion;
  showBones: boolean;
  selectedSlot: string | null;
  selectedBone: string | null;
  bg: RigStageBg;
  /** スタジオ（自分の動きを直している間）。true の間 animId は自分の動き（store.motions）の id・ステージはポーズ操作・自動の動きと接地は掛けない。 */
  studio: boolean;
  /** ポーズ操作でピン留めする先（'handL'・'handR'・'footL'・'footR'）。覚える。 */
  pins: string[];
  /** 可動域で止める。覚える。 */
  limitsOn: boolean;
  /** 前後のキーの姿勢を薄く重ねる。覚える。 */
  onion: boolean;
  /** スタジオの再生範囲（秒・[始め, 終わり]）。null = 全部。動きを替えたら null に戻す。 */
  range: readonly [number, number] | null;
  /** スタジオでも、接地・自動の動き・なめらかな変形を掛けた「仕上がり」で見る（true の間は関節をつかめない）。 */
  finish: boolean;
  /** スタジオで、選んだ骨の通り道（動きの初めから終わりまで）を線で出す。覚えない。 */
  trail: boolean;
}
export const RIG_VIEW_DEFAULT: Readonly<RigViewState> = {
  step: 1, animId: null, playing: true, speed: 1, auto: AUTO_DEFAULT, showBones: false, selectedSlot: null, selectedBone: null, bg: 'checker',
  studio: false, pins: ['footL', 'footR'], limitsOn: true, onion: false, range: null, finish: false, trail: false,
};
/** 自分の動きの上限（store.motions）。 */
export const RIG_MAX_MOTIONS = 200;
export type RigStoreEvent = 'character' | 'view' | 'template' | 'motions';

/** 画面の状態の置き場（DOM を触らない。Node で試験できる）。実装は src/rig/store.ts。 */
/** 履歴に積んだ 1 手の中身（書き換えない・同じ物 = 同じ中身）。自動の控えが「前に書いた時と同じか」を見る。 */
export interface RigSettled { readonly c: RigCharacter | null; readonly motions: readonly RigAnimation[] }
export interface RigStore {
  readonly character: RigCharacter | null;
  /** 積んである今の 1 手（ドラッグの途中の姿は含まない）。 */
  readonly settled: RigSettled;
  /** 積まずに差し替えている途中（ドラッグ中）。 */
  readonly previewing: boolean;
  readonly template: RigTemplate;
  readonly view: RigViewState;
  /** 組み込み + 自分のテンプレート。 */
  readonly templates: readonly RigTemplate[];
  /** 自分の動き（builtin = false・全部の向き。localStorage に覚える・RIG_MAX_MOTIONS まで）。 */
  readonly motions: readonly RigAnimation[];
  /** 直前の localStorage への自分の動きの書き込みが失敗した（容量の上限など）。次に成功したら false。変わった時は 'motions' を出す。枠はこれを見て知らせる。失敗した間は書けた事にしない（次の commit でまた書く）。 */
  readonly motionsSaveFailed: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** 次に元へ戻す手の名前（無ければ null）。 */
  readonly undoLabel: string | null;
  /** キャラクターを置き換える（取り込み・開く）。履歴は空にする。 */
  load(character: RigCharacter | null): void;
  /** 編集を 1 手として積む。 */
  commit(next: RigCharacter, label: string): void;
  /** 積まずに差し替える（関節をドラッグしている間）。離したら commit する。 */
  preview(next: RigCharacter): void;
  /**
   * 自分の動きの編集。履歴はキャラクターと 1 本（元に戻す／やり直すが両方に効く・load でも動きは消えない）。
   * addMotion: 足す（同じ id は置き換え）。上限を超えるときは足さずに false。
   * commitMotion: 同じ id を置き換えて 1 手（無い id は何もしない）。previewMotion: 積まずに差し替える（ドラッグ中）。
   * removeMotion: 消して 1 手。importMotions: 足す（同じ id で中身が違えば新しい id・同じ中身は飛ばす）。足した数を返す。
   * どれも 'motions' を出す。
   */
  addMotion(m: RigAnimation, label: string): boolean;
  commitMotion(next: RigAnimation, label: string): void;
  previewMotion(next: RigAnimation): void;
  /** 積んでいない動きを 1 つだけ、見ている間だけ motions の最後に見せる（プリセットに重ねる時の写し）。null でやめる。履歴に入らず、覚えない（settled には出ない）。 */
  tryMotion(next: RigAnimation | null): void;
  removeMotion(id: string, label: string): void;
  /** onId = list の 1 つずつについて、一覧での id を知らせる（足した物は新しい id・同じ中身で飛ばした物は、もう在る動きの id）。入らなかった物は知らせない。敷いた音を付け直すのに使う。 */
  importMotions(list: readonly RigAnimation[], label: string, onId?: (from: string, to: string) => void): number;
  /**
   * いくつかの自分の動きを、合わせて 1 手で置き換える（無い id と、変わっていない物は飛ばす）。変えた数を返す（0 なら積まない）。
   * 絵の名前を変えた後に、その名前を指す動きをまとめて直す時に使う（rename-refs.ts）。
   */
  commitMotions(next: readonly RigAnimation[], label: string): number;
  undo(): void;
  redo(): void;
  setView(patch: Partial<RigViewState>): void;
  /** テンプレートを選ぶ（キャラクターが居ないとき用。居るときはキャラクターの templateId が勝つ）。 */
  setTemplate(id: string): void;
  addTemplate(t: RigTemplate): void;
  removeTemplate(id: string): void;
  subscribe(cb: (what: RigStoreEvent) => void): () => void;
}

// ---- worker とのやりとり ----------------------------------------------------------------------

/** 素体の合い具合（0〜1。高いほど、その絵に合う）。pro-contract.md §6.9。 */
export interface TemplateRank { id: string; score: number }
/** 絵に合う素体の選び方。auto = 今の素体よりはっきり合う物があれば、それで組み立てる。hint = 組み立ては今の素体のまま、点だけ返す。 */
export interface TemplatePick { templates: RigTemplate[]; mode: 'auto' | 'hint' }

export type RigRequest =
  | { id: number; type: 'psd'; bytes: Uint8Array; name: string }
  /** pick = 絵に合う素体を選ぶ（省略 = template のまま。pro-contract.md §6.9）。 */
  | { id: number; type: 'build'; source: RigSource; template: RigTemplate; options: BuildOptions; pick?: TemplatePick }
  | { id: number; type: 'add-variants'; character: RigCharacter; template: RigTemplate; source: RigSource; label: string }
  /** 描き直した PSD で、名前の合う絵だけを入れ替える（関節・スキン・動きの設定は残す。pro-contract.md §6）。返事は character。 */
  | { id: number; type: 'replace-art'; character: RigCharacter; template: RigTemplate; source: RigSource }
  /** 左右 1 組で描いた 1 枚（両目・両まゆなど）を、左と右のスロットに分ける。返事は character。 */
  | { id: number; type: 'split-pair'; character: RigCharacter; template: RigTemplate; slotId: string }
  | { id: number; type: 'fit'; character: RigCharacter; template: RigTemplate }
  | { id: number; type: 'split'; character: RigCharacter; template: RigTemplate }
  | { id: number; type: 'fill'; character: RigCharacter; template: RigTemplate }
  /** 色を広げて埋めた絵と、埋めた所の印（AI の描き足しの下ごしらえ・docs/assetmaker/top3-contract.md §1）。 */
  | { id: number; type: 'fill-plan'; character: RigCharacter; template: RigTemplate }
  /** 今の見た目の主な色（色違いのスキン・§2）。 */
  | { id: number; type: 'palette'; character: RigCharacter; max: number }
  /** 色違いのスキンを作る（§2）。 */
  | { id: number; type: 'recolor'; character: RigCharacter; recipes: ColorRecipe[] }
  | { id: number; type: 'measure'; job: RigExportJob; character: RigCharacter; template: RigTemplate; animations: RigAnimation[] }
  /** loose = ファイルが 2 つ以上でも ZIP にまとめず、そのまま返す（09 一括が自分で保存先へ書く）。 */
  | { id: number; type: 'export'; job: RigExportJob; character: RigCharacter; template: RigTemplate; animations: RigAnimation[]; loose?: boolean; sounds?: RigExportSound[]; /** .amchar に入れる、動きに敷いた音（kind = package の時だけ）。 */ guides?: MotionSound[] }
  | { id: number; type: 'unpack'; bytes: Uint8Array }
  /** PNG を 1 枚 RGBA にする（足す絵の復号を画面で走らせない）。bytes は transfer で渡してよい。 */
  | { id: number; type: 'decode-png'; bytes: Uint8Array }
  /** 絵の大きさを変える（開いている画像をキャンバスに合わせる。大きな絵は 1 秒ほどかかるので画面で走らせない）。返事は image。 */
  | { id: number; type: 'resize'; image: RGBAImage; width: number; height: number }
  | { id: number; type: 'cancel'; target: number };

export type RigReply =
  | { id: number; type: 'progress'; done: number; total: number; label: string }
  | { id: number; type: 'source'; source: RigSource }
  /** ranks = 素体ごとの合い具合（build に pick を渡した時だけ・点の高い順）。選んだ素体は character.templateId。 */
  | { id: number; type: 'character'; character: RigCharacter; notes: string[]; ranks?: TemplateRank[] }
  | { id: number; type: 'measure'; measure: RigExportMeasure }
  | { id: number; type: 'files'; files: RigExportFile[]; notes?: string[] }
  | { id: number; type: 'image'; image: RGBAImage }
  | { id: number; type: 'fill-plan'; character: RigCharacter; items: FillItem[] }
  | { id: number; type: 'palette'; colors: PaletteColor[] }
  /** motions = .amchar に入っていた自分の動き（無ければ空）。枠が store.importMotions で一覧へ足す。 */
  | { id: number; type: 'unpacked'; character: RigCharacter; template: RigTemplate | null; motions: RigAnimation[]; /** .amchar に入っていた、動きに敷いた音。motion は motions の id。 */ sounds?: MotionSound[] }
  | { id: number; type: 'error'; code: RigErrorCode; message: string };

/** 動きに敷いた音を、.amchar に入れて渡す形（pro-contract.md §13.1）。channels は 48 kHz・1〜2 本・同じ長さ。同じ音を敷いた動きどうしは、同じ配列を指す。 */
export interface MotionSound { motion: string; name: string; channels: Int16Array[]; offset: number; volume: number; text?: string }

export type RigErrorCode = 'cancelled' | 'bad_file' | 'too_large' | 'empty' | 'unsupported' | 'internal';
export class RigError extends Error {
  code: RigErrorCode;
  constructor(code: RigErrorCode, message: string) { super(message); this.code = code; this.name = 'RigError'; }
}
