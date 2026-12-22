// 骨格の型（family）の引き出しと、スロット・バリエーションまわりの小さな道具。
import { angleOf, dist } from './math.ts';
import {
  HUMANOID, HUMANOID_BONES, HUMANOID_SLOTS, VARIANT_TAG_WORDS,
} from './types.ts';
import type {
  Attachment, BoneDef, RigCharacter, RigFamily, RigFamilyDef, RigTemplate, RigView, Skin, SlotContent, SlotDef, Vec2, VariantTag,
} from './types.ts';

export function familyOf(id: RigFamily): RigFamilyDef {
  void id;
  return HUMANOID;
}

export function boneDef(id: string): BoneDef | null {
  return HUMANOID_BONES.find((b) => b.id === id) ?? null;
}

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

/** 横向きは「（左）」→「（奥）」・「（右）」→「（手前）」。 */
export function labelFor(view: RigView, name: string): string {
  if (view !== 'side') return name;
  return name.replaceAll('（左）', '（奥）').replaceAll('（右）', '（手前）');
}

/** t.slotNames が勝つ → labelFor。 */
export function slotLabel(t: RigTemplate, def: SlotDef): string {
  return t.slotNames?.[def.id] ?? labelFor(t.view, def.name);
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

/** 骨の向き（度）。aim が無い・関節が無いなら null。 */
export function boneDir(joints: Readonly<Record<string, Vec2>>, boneId: string): number | null {
  const aim = boneDef(boneId)?.aim;
  if (!aim) return null;
  const a = joints[boneId];
  const b = joints[aim];
  if (!a || !b) return null;
  return angleOf(a, b);
}
