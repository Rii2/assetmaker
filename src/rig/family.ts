// 骨格の型（family）の引き出しと、スロット・バリエーションまわりの小さな道具。
import { angleOf, dist } from './math.ts';
import {
  ANIMAL_SLOT_IDS, FACE_CONTROLS, HUMANOID, HUMANOID_BONES, HUMANOID_SLOTS, RIG_NAME_MAX, VARIANT_TAG_WORDS,
} from './types.ts';
import type {
  Attachment, BoneDef, FramePose, MouthShape, RigAnimation, RigCharacter, RigFamily, RigFamilyDef, RigTemplate, RigView, Skin, SlotContent, SlotDef,
  SlotPose, SlotWant, Vec2, VariantTag,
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

const BUILTIN_SLOTS: ReadonlySet<string> = new Set(HUMANOID_SLOTS.map((s) => s.id));
/** 動きの絵の行（SlotTrack.slot）に書く名前。組み込みのスロットは id・自分で足したパーツは `@` ＋ パーツの名前。 */
export const slotKey = (def: SlotDef): string => (BUILTIN_SLOTS.has(def.id) ? def.id : `@${def.name}`);
/** 絵の行に書ける名前か（組み込みのスロットの id か、`@` ＋ 1〜40 字）。 */
export const isSlotKey = (id: string): boolean => BUILTIN_SLOTS.has(id) || (id.length > 1 && id.length <= RIG_NAME_MAX + 1 && id[0] === '@');
/** 姿勢の中の、そのスロットの分（id → 絵の行の名前 の順に探す）。 */
export function slotPoseOf(pose: FramePose | null, def: SlotDef): SlotPose | undefined {
  return pose ? pose.slots[def.id] ?? (BUILTIN_SLOTS.has(def.id) ? undefined : pose.slots[`@${def.name}`]) : undefined;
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

/** 名前 → 読んだ結果 を覚える（毎コマ・毎スロット聞かれるので）。数が増えすぎたら忘れて覚え直す。 */
function remember<T>(read: (name: string) => T): (name: string) => T {
  const seen = new Map<string, T>();
  return (name) => {
    const hit = seen.get(name);
    if (hit !== undefined) return hit;
    if (seen.size >= 4096) seen.clear();
    const v = read(name);
    seen.set(name, v);
    return v;
  };
}

const foldName = remember((s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ''));

/** 全角半角・大小をそろえて、語を含むか。open の「あ」は名前全体が「あ」のときだけ。両方に当たるときは closed。 */
export function variantTag(name: string): VariantTag | null { return tagOfName(name); }
const tagOfName = remember((name: string): VariantTag | null => {
  const n = foldName(name);
  if (!n) return null;
  const hit = (tag: VariantTag): boolean => VARIANT_TAG_WORDS[tag].some((w) => {
    const fw = foldName(w);
    return fw.length === 1 ? n === fw : n.includes(fw);
  });
  if (hit('closed')) return 'closed';
  if (hit('open')) return 'open';
  return null;
});

/** 口の形の語（docs/assetmaker/pro-contract.md §1.1）。語は NFKC・小文字にそろえた物。 */
const SHAPE_WORDS: ReadonlyMap<string, MouthShape> = new Map(([
  ['a', 'a aa ah あ ア ぁ'], ['i', 'i ih い イ'], ['u', 'u ou う ウ'], ['e', 'e ee eh え エ'], ['o', 'o oh お オ'], ['n', 'n m mbp rest sil ん ン 閉 shut'],
] as [MouthShape, string][]).flatMap(([shape, words]) => words.split(' ').map((w) => [w, shape] as const)));
const HALF_WORDS: ReadonlySet<string> = new Set(['半', '半分', '半開き', '中', '小', 'half', 'small', 'mid']);

/** 名前を cut で語に分け、語の前後の「口」「mouth」「kuchi」「の」を外す。 */
const mouthWords = (name: string, cut: RegExp): string[] => name.normalize('NFKC').toLowerCase().split(cut)
  .map((w) => w.replace(/^(?:口|mouth|kuchi|の)+/, '').replace(/(?:口|mouth|kuchi|の)+$/, '')).filter((w) => w !== '');

export interface MouthName { readonly shape: MouthShape | null; readonly half: boolean }
/**
 * 口の絵の名前 → 形。読めなければ null。half = 半分だけ開いた絵（形が読めなくても返す）。
 * 名前を空白と記号（_ - / （） ・ 、）で語に分け、語の前後の「口」「mouth」「kuchi」「の」を外して、残った最初の語で決める
 * （「口_あ」「mouth-A」「口のい」「う（小）」）。それで読めない時だけ、. : [ ] 【 】 でも分け、最初の語の後ろの番号を外して読み直す
 * （「mouth.a」「口：あ」「口【あ】」「あ1」）。印が「閉じ」の名前は、いつも n。返す物は覚えて使い回すので書き換えない。
 */
export function mouthName(name: string): MouthName { return shapeOfName(name); }
const shapeOfName = remember((name: string): MouthName => {
  let words = mouthWords(name, /[\s_\-/()・、]+/);
  let shape = variantTag(name) === 'closed' ? 'n' : SHAPE_WORDS.get(words[0] ?? '') ?? null;
  if (!shape) {
    const more = mouthWords(name, /[\s_\-/()・、.:[\]【】]+/);
    shape = SHAPE_WORDS.get((more[0] ?? '').replace(/\d+$/, '')) ?? null;
    if (shape) words = more;
  }
  return Object.freeze({ shape, half: words.some((w) => HALF_WORDS.has(w)) });
});

/** 名前の最後の番号（「緑 2」の「 2」）を外した物。 */
const unnumbered = (name: string): string => name.replace(/(?: \d+)+$/, '');
/**
 * スキン s の pick の絵 v が、色違いを作った時の写しか（変わる色の無かったスロットの pick は、元の絵のまま）。list = そのスロットの絵。
 * 写しの名前の最後は、色の名前（スキンの名前にもなる）か「色違い」（recolor.ts の copyName）。重なった時に付く番号は見ない。alts の無いスキン（印や形の絵が無いキャラクターの色違い）は、これだけで決める。
 * スキンの名前を後で変えた時などは、絵の id で見る。id（a12）は足した順の番号で、写しはスロットの並びの順に続き番号で入る（makeColorSkins）。alts のあるスロットの pick は必ず写しなので、
 * そこから数える。「前髪 2」のように、同じスロットの絵に番号が付いただけの名前は、続き番号でも別の絵。
 */
export function dyedBy(s: Skin, slotId: string, v: Attachment, list: readonly Attachment[]): boolean {
  const name = unnumbered(v.name);
  if (v.name.endsWith(` ${s.name}`) || name.endsWith(` ${unnumbered(s.name)}`) || name.endsWith(' 色違い')) return true;
  if (list.some((o) => o !== v && v.name.startsWith(o.name) && /^ \d+$/.test(v.name.slice(o.name.length)))) return false;
  const slots = Object.keys(s.pick); const at = slots.findIndex((k) => (s.alts?.[k]?.length ?? 0) > 0); const i = slots.indexOf(slotId);
  const born = (k: string): number => parseInt(String(s.pick[k]).slice(1), 10);
  return at >= 0 && born(slotId) >= born(slots[at]) - Math.max(0, at - i) && (i >= at || born(slotId) < born(slots[at]));
}
const NO_COPIES: readonly string[] = Object.freeze([]);
/**
 * 今着ているスキンの、このスロットの色の写し（Skin.alts）の id。出ている絵がスキンの pick の絵のときだけ（着ていなければ undefined）。
 * 同じ絵を pick するスキンが複数あっても、alts を持つのは色違いを作ったスキンだけで、その pick の絵はそのスキンのもの。
 * 印や形の絵の無いスロット（髪など）は alts に載らないので、塗った絵を着ていれば空の一覧を返す（名指しの時に、今の絵を写しに数える。seekName）。
 */
export function wornAlts(skins: readonly Skin[], slotId: string, content: SlotContent | undefined): readonly string[] | undefined {
  const cur = content && content.active >= 0 ? content.variants[content.active] : undefined;
  if (!cur) return undefined;
  let worn: readonly string[] | undefined;
  for (const s of skins) {
    if (s.pick[slotId] !== cur.id) continue;
    const alts = s.alts?.[slotId];
    if (alts && alts.length > 0) return alts;
    if (!worn && dyedBy(s, slotId, cur, content!.variants)) worn = NO_COPIES;
  }
  return worn;
}

/** 印（tag）・口の形（shape）・半分だけ開いた絵か（half）が全部合う最初の絵（null の項目は見ない）。合う物の中に owned の絵があれば、それを先に。 */
function seek(list: readonly Attachment[], tag: VariantTag | null, shape: MouthShape | null, half: boolean | null, owned?: readonly string[]): Attachment | null {
  let first: Attachment | null = null;
  for (const v of list) {
    if (tag !== null && variantTag(v.name) !== tag) continue;
    if (shape !== null && mouthName(v.name).shape !== shape) continue;
    if (half !== null && mouthName(v.name).half !== half) continue;
    if (!owned || !owned.length || owned.includes(v.id)) return v;
    first ??= v;
  }
  return first;
}

/**
 * content なし・active -1 → null。tag があり、その印のバリエーションがあればそれ。無ければ variants[active]。
 * owned（wornAlts）があり、印のバリエーションの中にその絵があれば、それを先に選ぶ（色違いのスキンの口・目）。
 */
export function activeAttachment(content: SlotContent | undefined, tag?: VariantTag | null, owned?: readonly string[]): Attachment | null {
  if (!content || content.active === -1) return null;
  return (tag ? seek(content.variants, tag, null, null, owned) : null) ?? content.variants[content.active] ?? null;
}

const MOUTH = 'mouth';
/** 口の形 → 探す順（同じ形 → 近い形）。n は閉じた絵だけ（開いた口の絵へは移らない）。 */
const NEAR_SHAPES: ReadonlyMap<MouthShape, readonly MouthShape[]> = new Map([['a', ['a', 'o', 'e']], ['i', ['i', 'e', 'a']], ['u', ['u', 'o', 'a']], ['e', ['e', 'a', 'i']], ['o', ['o', 'u', 'a']], ['n', ['n']]]);
/** 「開き」の絵が無い時に、母音の絵で代わりをする順（a の順の後に、残りの i・u）。 */
const OPEN_SHAPES: readonly MouthShape[] = ['a', 'o', 'e', 'i', 'u'];
const CLOSED_SHAPES: readonly MouthShape[] = ['n'];

/** shapes の順で最初に見つかる口の絵。同じ形に「半分」と「全部」があれば、small の時は半分を先・そうでなければ全部を先。 */
function seekShape(list: readonly Attachment[], shapes: readonly MouthShape[], small: boolean, owned?: readonly string[]): Attachment | null {
  for (const s of shapes) { const hit = seek(list, null, s, small, owned) ?? seek(list, null, s, !small, owned); if (hit) return hit; }
  return null;
}

/** 写しの名前の、元の名前より後ろ（recolor.ts の copyName）: 「（開き）」か「（閉じ）」・空白・色の名前。「基本 2 緑」は「基本 2」の写しで、「基本」の写しではない。 */
export const COPY_TAIL = /^(?:（(?:開き|閉じ)）)? (?!\d+ )/;
/**
 * 写しの名前 copy の、元の名前 name より後ろ（「 緑」「（開き） 緑」・同じ名前なら空）。name の後が空白でも（ でもなければ null。
 * 40 字に収まらない写しは元の名前の側が詰めてある（character.ts の dyedName）ので、詰めた所から後ろ。
 */
export function copyTail(copy: string, name: string): string | null {
  const from = (i: number): string | null => (i === copy.length || copy[i] === ' ' || copy[i] === '（' ? copy.slice(i) : null);
  if (copy.startsWith(name)) return from(name.length);
  for (let i = copy.length - 1; i > 0; i--) if (name.length + copy.length - i > RIG_NAME_MAX && from(i) && name.startsWith(copy.slice(0, i))) return from(i);
  return null;
}
/** 着ている色の写し v は、名前が name の絵（base。消してあれば null）を塗った物か。写しは、印も置き場所も大きさも元と同じ。 */
function copyOf(v: Attachment, name: string, base: Attachment | null): boolean {
  return COPY_TAIL.test(copyTail(v.name, name) ?? '') && variantTag(v.name) === variantTag(name)
    && (!base || (v.x === base.x && v.y === base.y && v.image.width === base.image.width && v.image.height === base.image.height));
}
/**
 * 名前が pick の絵（まず完全に同じ・次に全角半角と大小と空白をそろえて同じ）。owned の中に、その名前か、その名前の後に空白か（ が続く写しがあれば先に。
 * 今の絵 now も、着ている色（owned がある時だけ）の写しなら同じに数える（スキンの pick の絵は、印や形で選ばれる物でなければ alts に無い）。
 * 写しが 2 枚以上当たれば、印・形・半分の読みが元と同じ物 → 名前の短い物（「あ」に「あ（小） 緑」でなく「あ（開き） 緑」を当てる。recolor.ts の copyName は読みを変えない）。
 * 番号の付いた別の絵「笑い目 2」が在れば、「笑い目 2 緑」はその写しで、「笑い目」には当てない。
 */
function seekName(list: readonly Attachment[], pick: string, owned?: readonly string[], now?: Attachment): Attachment | null {
  let base: Attachment | null = null;
  for (const v of list) if (v.name === pick) { base = v; break; }
  if (!base) { const f = foldName(pick); if (f) for (const v of list) if (foldName(v.name) === f) { base = v; break; } }
  if (!owned) return base;
  const name = base ? base.name : pick;
  const tag = variantTag(name); const m = mouthName(name);
  let mine: Attachment | null = null; let least = Infinity;
  for (const v of list) {
    const own = owned.includes(v.id); const tail = own || v === now ? copyTail(v.name, name) : null;
    if (tail === null || !((own && v.name.startsWith(name)) || copyOf(v, name, base))) continue;
    const no = /^ \d+(?= )/.exec(tail); const k = mouthName(v.name);
    if (no && list.some((o) => o.name === name + no[0])) continue;
    const far = v.name.length + (variantTag(v.name) === tag && k.shape === m.shape && k.half === m.half ? 0 : 1000);
    if (far < least) { least = far; mine = v; }
  }
  return mine ?? base;
}

/**
 * スロットに出す絵を、指し方 want から 1 枚選ぶ（画面・書き出し・ゲーム用の player で同じ決まり。docs/assetmaker/pro-contract.md §1.1）。
 * 決まる順: pick（名前。null は「何も出さない」）→ shape（口のスロットだけ。無ければ近い形 → 「開き」の絵）→ tag（印）→ 今の絵。見つからなければ下へ落ちる。
 * owned（wornAlts）は activeAttachment と同じ意味（着ている色違いのスキンの写しを先に選ぶ）。
 */
export function pickAttachment(slotId: string, content: SlotContent | undefined, want: SlotWant | null | undefined, owned?: readonly string[]): Attachment | null {
  if (!content || content.active === -1) return null;
  const list = content.variants;
  if (want) {
    if (want.pick === null) return null;
    let hit = want.pick ? seekName(list, want.pick, owned, list[content.active]) : null;
    if (hit) return hit;
    const small = want.level !== undefined && want.level < 0.5;
    const near = slotId === MOUTH && want.shape ? NEAR_SHAPES.get(want.shape) : undefined;
    if (near) {
      hit = seekShape(list, near, small, owned);
      if (!hit && want.shape !== 'n') {
        const half = small || want.shape === 'i' || want.shape === 'u';
        hit = seek(list, 'open', null, half, owned) ?? seek(list, 'open', null, !half, owned);
      }
      if (hit) return hit;
    }
    if (want.tag) {
      hit = seek(list, want.tag, null, null, owned);
      if (!hit && slotId === MOUTH) hit = seekShape(list, want.tag === 'closed' ? CLOSED_SHAPES : OPEN_SHAPES, small, owned);
      if (hit) return hit;
    }
  }
  return list[content.active] ?? null;
}
/**
 * 名指し（pick）が効いているか: null（何も出さない）か、その名前の絵がある。無い名前は効かない（印や今の絵へ落ちる）。
 * owned（wornAlts）は pickAttachment と同じ物を渡す（元の絵を消して、着ている色の写しだけが残っていても効いている）。
 */
export function pickHolds(content: SlotContent | undefined, want: SlotWant | null | undefined, owned?: readonly string[]): boolean {
  if (!want || want.pick === undefined) return false;
  return want.pick === null || (want.pick !== '' && !!content && seekName(content.variants, want.pick, owned, content.variants[content.active]) !== null);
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
