// 骨格の型（family）の引き出しと、スロット・バリエーションまわりの小さな道具。
import { angleOf, dist } from './math.ts';
import {
  ANIMAL_SLOT_IDS, FACE_CONTROLS, HUMANOID, HUMANOID_BONES, HUMANOID_SLOTS, VARIANT_TAG_WORDS,
} from './types.ts';
import type {
  Attachment, BoneDef, RigAnimation, RigCharacter, RigFamily, RigFamilyDef, RigTemplate, RigView, Skin, SlotContent, SlotDef, Vec2, VariantTag,
} from './types.ts';

// ---- 四足と獣人の呼び名（骨・スロットの id は人型と共通。名前と、使うスロットだけが違う）----------------

const QUAD_BONE_NAMES: Readonly<Record<string, string>> = {
  hip: '腰（後ろ半身）', chest: '胸（前半身）',
  armUpperL: '前脚・上（左）', armLowerL: '前脚・下（左）', handL: '前足先（左）',
  armUpperR: '前脚・上（右）', armLowerR: '前脚・下（右）', handR: '前足先（右）',
  legUpperL: '後ろ脚・上（左）', legLowerL: '後ろ脚・下（左）', footL: '後ろ足先（左）',
  legUpperR: '後ろ脚・上（右）', legLowerR: '後ろ脚・下（右）', footR: '後ろ足先（右）',
  hairBack: 'たてがみ', earL: '耳（左）', earR: '耳（右）',
};
/** 四足のスロットの呼び名（書いていない物は骨の名前か、人型と同じ名前）。 */
const QUAD_SLOT_NAMES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(QUAD_BONE_NAMES).filter(([k]) => /^(arm|leg|hand|foot)/.test(k) || k === 'hairBack')),
  hips: '腰', itemL: '前足の持ち物（左）', itemR: '前足の持ち物（右）', animalEarL: '耳（左）', animalEarR: '耳（右）',
};
/** 獣人（人型 + anatomy 'animal'）のスロットの呼び名。「耳」は動物の耳のこと。 */
const ANIMAL_SLOT_NAMES: Readonly<Record<string, string>> = { animalEarL: '耳（左）', animalEarR: '耳（右）', earL: '人の耳（左）', earR: '人の耳（右）' };
/** 四足で使わないスロット（人の耳・スカート・横髪）。 */
const QUAD_SKIP_SLOTS: ReadonlySet<string> = new Set(['earL', 'earR', 'skirt', 'hairSideL', 'hairSideR']);

export const QUADRUPED: RigFamilyDef = {
  id: 'quadruped',
  bones: HUMANOID_BONES.map((b) => (QUAD_BONE_NAMES[b.id] ? { ...b, name: QUAD_BONE_NAMES[b.id] } : b)),
  slots: HUMANOID_SLOTS.filter((s) => !QUAD_SKIP_SLOTS.has(s.id)).map((s) => (QUAD_SLOT_NAMES[s.id] ? { ...s, name: QUAD_SLOT_NAMES[s.id] } : s)),
};

export function familyOf(id: RigFamily): RigFamilyDef {
  return id === 'quadruped' ? QUADRUPED : HUMANOID;
}

/** 動物の体か（獣人・四足）。 */
export const isAnimal = (t: Pick<RigTemplate, 'family' | 'anatomy'>): boolean => t.family === 'quadruped' || t.anatomy === 'animal';

/** この素体に描くスロット（素体の PSD に出す空のレイヤー）。人の素体には動物の部分を、動物の素体には人の耳を出さない。 */
export function drawSlots(t: Pick<RigTemplate, 'family' | 'anatomy'>): SlotDef[] {
  if (t.family === 'quadruped') return [...QUADRUPED.slots];
  const animal = isAnimal(t);
  return HUMANOID_SLOTS.filter((s) => (animal ? s.id !== 'earL' && s.id !== 'earR' : !ANIMAL_SLOT_IDS.has(s.id)));
}

/**
 * 動き a を、骨格の型と向きの合う素体で使えるか。
 * 自分の動きのうち正面で作った物は、斜めでもそのまま使える（骨の左右の決めが同じなので）。プリセットは views に書いた向きだけ。
 */
export function motionFits(a: Pick<RigAnimation, 'family' | 'views' | 'builtin'>, view: RigView, family: RigFamily = 'humanoid'): boolean {
  if (a.family !== family) return false;
  return a.views.includes(view) || (view === 'quarter' && !a.builtin && a.views.includes('front'));
}

export function boneDef(id: string): BoneDef | null {
  return HUMANOID_BONES.find((b) => b.id === id) ?? FACE_CONTROLS.find((b) => b.id === id) ?? null;
}

/** 顔の動きの操作つまみか（絵の付かない「骨」。キーだけを持つ）。 */
export const isFaceControl = (id: string): boolean => FACE_CONTROLS.some((b) => b.id === id);

/** 親が先。 */
export function boneOrder(): readonly BoneDef[] { return HUMANOID_BONES; }

export function childrenOf(boneId: string): string[] {
  return HUMANOID_BONES.filter((b) => b.parent === boneId).map((b) => b.id);
}

/** 標準 + 自由なパーツ。 */
export function allSlots(c: Pick<RigCharacter, 'customSlots'> | null): SlotDef[] {
  return c && c.customSlots.length ? [...HUMANOID_SLOTS, ...c.customSlots] : [...HUMANOID_SLOTS];
}

export function slotDef(c: Pick<RigCharacter, 'customSlots'> | null, slotId: string): SlotDef | null {
  return allSlots(c).find((s) => s.id === slotId) ?? null;
}

/** c.z > t.z > 既定。 */
export function slotZ(c: RigCharacter, t: RigTemplate, slotId: string): number {
  const own = c.z[slotId];
  if (own !== undefined) return own;
  const tz = t.z?.[slotId];
  if (tz !== undefined) return tz;
  return slotDef(c, slotId)?.z ?? 0;
}

/** 奥 → 手前。絵の有無は問わない。z が同じなら既定の順。 */
export function slotsBackToFront(c: RigCharacter, t: RigTemplate): SlotDef[] {
  return allSlots(c)
    .map((s, i) => ({ s, i, z: slotZ(c, t, s.id) }))
    .sort((a, b) => a.z - b.z || a.i - b.i)
    .map((e) => e.s);
}

/** 横向きは「（左）」→「（奥）」・「（右）」→「（手前）」。斜めは正面と同じ（左 = 画面の左）。 */
export function labelFor(view: RigView, name: string): string {
  if (view !== 'side') return name;
  return name.replaceAll('（左）', '（奥）').replaceAll('（右）', '（手前）');
}

/** 骨格の型と体つきでの呼び名（左右はまだ正面の書き方）。 */
function slotBaseName(t: Pick<RigTemplate, 'family' | 'anatomy'>, def: SlotDef): string {
  if (def.custom) return def.name;
  if (t.family === 'quadruped') return QUAD_SLOT_NAMES[def.id] ?? def.name;
  if (t.anatomy === 'animal') return ANIMAL_SLOT_NAMES[def.id] ?? def.name;
  return def.name;
}

/** t.slotNames が勝つ → 骨格の型と体つきの呼び名 → labelFor。 */
export function slotLabel(t: RigTemplate, def: SlotDef): string {
  return t.slotNames?.[def.id] ?? labelFor(t.view, slotBaseName(t, def));
}

/** 骨の画面名（骨格の型と向きに合わせる）。知らない骨は id のまま。 */
export function boneLabel(t: Pick<RigTemplate, 'family' | 'view'>, boneId: string): string {
  const def = familyOf(t.family).bones.find((b) => b.id === boneId) ?? FACE_CONTROLS.find((b) => b.id === boneId);
  return def ? labelFor(t.view, def.name) : boneId;
}

/** 絵が付いている骨と、その親すべて（root を含む）。 */
export function usedBones(c: RigCharacter): Set<string> {
  const out = new Set<string>();
  for (const [slotId, content] of Object.entries(c.slots)) {
    if (!content || content.variants.length === 0) continue;
    const def = slotDef(c, slotId);
    if (!def) continue;
    let b: BoneDef | null = boneDef(def.bone);
    while (b && !out.has(b.id)) {
      out.add(b.id);
      b = b.parent ? boneDef(b.parent) : null;
    }
    // なめらかに曲げる 1 枚の腕・脚は、絵の無い先の骨（ひじ・手首など）でも曲がる
    if (c.deform?.enabled && !def.custom && (def.group === 'arm' || def.group === 'leg') && (c.deform.slots?.[slotId]?.mode ?? 'bend') === 'bend') {
      for (let n = boneDef(def.bone); n?.aim && boneDef(n.aim)?.parent === n.id; n = boneDef(n.aim)) out.add(n.aim);
    }
  }
  return out;
}

function foldName(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

/** 全角半角・大小をそろえて、語を含むか。open の「あ」は名前全体が「あ」のときだけ。両方に当たるときは closed。 */
export function variantTag(name: string): VariantTag | null {
  const n = foldName(name);
  if (!n) return null;
  const hit = (tag: VariantTag): boolean => VARIANT_TAG_WORDS[tag].some((w) => {
    const fw = foldName(w);
    return fw.length === 1 ? n === fw : n.includes(fw);
  });
  if (hit('closed')) return 'closed';
  if (hit('open')) return 'open';
  return null;
}

/**
 * 今着ているスキンの、このスロットの色の写し（Skin.alts）の id。出ている絵がスキンの pick の絵のときだけ（着ていなければ undefined）。
 * 同じ絵を pick するスキンが複数あっても、alts を持つのは色違いを作ったスキンだけで、その pick の絵はそのスキンのもの。
 */
export function wornAlts(skins: readonly Skin[], slotId: string, content: SlotContent | undefined): readonly string[] | undefined {
  const cur = content && content.active >= 0 ? content.variants[content.active] : undefined;
  if (!cur) return undefined;
  for (const s of skins) {
    const alts = s.alts?.[slotId];
    if (alts && alts.length > 0 && s.pick[slotId] === cur.id) return alts;
  }
  return undefined;
}

/**
 * content なし・active -1 → null。tag があり、その印のバリエーションがあればそれ。無ければ variants[active]。
 * owned（wornAlts）があり、印のバリエーションの中にその絵があれば、それを先に選ぶ（色違いのスキンの口・目）。
 */
export function activeAttachment(content: SlotContent | undefined, tag?: VariantTag | null, owned?: readonly string[]): Attachment | null {
  if (!content || content.active === -1) return null;
  if (tag) {
    const hits = content.variants.filter((v) => variantTag(v.name) === tag);
    const mine = owned && owned.length > 0 ? hits.find((v) => owned.includes(v.id)) : undefined;
    const hit = mine ?? hits[0];
    if (hit) return hit;
  }
  return content.variants[content.active] ?? null;
}

/** 腰 → 首の長さ（1 未満は 1）。 */
export function unitOf(joints: Readonly<Record<string, Vec2>>): number {
  const a = joints.hip;
  const b = joints.neck;
  if (!a || !b) return 1;
  const d = dist(a, b);
  return Number.isFinite(d) && d >= 1 ? d : 1;
}

/**
 * 後から足した骨（下あご・動物の耳・しっぽの中と先）の関節が無いときに補う。前の版で保存したキャラクターと素体を開くため。
 * 足した物が 1 つも無ければ同じ物を返す。位置は、ほかの関節の外接から出ない所に置く（全体合わせの大きさが変わらない）。
 */
export function completeJoints<T extends Readonly<Record<string, Vec2>>>(joints: T): Record<string, Vec2> {
  const need = ['jaw', 'earL', 'earR', 'tailMid', 'tailTip'].filter((b) => !joints[b]);
  if (!need.length) return joints as Record<string, Vec2>;
  const out: Record<string, Vec2> = { ...joints };
  const J = out;
  const head = J.head ?? { x: 0, y: 0 };
  const top = J.hairFront ?? head;
  const mouth = J.mouth ?? head;
  const ear = (eye: Vec2 | undefined, back: number): Vec2 => {
    const e = eye ?? head;
    return { x: head.x + (e.x - head.x) * 1.4 + back, y: top.y + (e.y - top.y) * 0.4 };
  };
  const tail = J.tail ?? J.hip ?? head;
  const u = unitOf(J);
  const make: Record<string, () => Vec2> = {
    jaw: () => ({ x: head.x + (mouth.x - head.x) * 0.2, y: mouth.y + (head.y - mouth.y) * 0.35 }),
    earL: () => ear(J.eyeL, 0),
    earR: () => ear(J.eyeR, 0),
    tailMid: () => ({ x: tail.x, y: tail.y + u * 0.35 }),
    tailTip: () => ({ x: tail.x, y: tail.y + u * 0.7 }),
  };
  const xs = Object.values(joints).map((p) => p.x); const ys = Object.values(joints).map((p) => p.y);
  const clamp = (v: number, list: readonly number[]): number => (list.length ? Math.min(Math.max(v, Math.min(...list)), Math.max(...list)) : v);
  for (const b of need) { const p = make[b](); out[b] = { x: clamp(p.x, xs), y: clamp(p.y, ys) }; }
  // 並びは骨の並びにそろえる（保存して開き直しても同じ並びになるように）
  return Object.fromEntries([...HUMANOID_BONES.map((b) => b.id).filter((id) => out[id]), ...Object.keys(out).filter((id) => !boneDef(id))].map((id) => [id, out[id]]));
}

/** 骨の向き（度）。aim が無い・関節が無いなら null。 */
export function boneDir(joints: Readonly<Record<string, Vec2>>, boneId: string): number | null {
  const aim = boneDef(boneId)?.aim;
  if (!aim) return null;
  const a = joints[boneId];
  const b = joints[aim];
  if (!a || !b) return null;
  return angleOf(a, b);
}
