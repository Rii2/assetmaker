// キャラクターの編集（契約 §3）。どれも引数を書き換えず、新しい RigCharacter を返す。
// 変わらない画像・スロットは同じ物を共有する。上限を超える操作・無い id は何もせず同じ物を返す。
import { moveSlotDeform } from './deform/plan.ts';
import type { RGBAImage } from '../core/types.ts';
import { COPY_TAIL, boneDef, allSlots, childrenOf, copyTail, dyedBy, mouthName, slotDef, slotsBackToFront, variantTag } from './family.ts';
import {
  RIG_MAX_SKINS, RIG_MAX_SLOTS, RIG_MAX_VARIANTS, RIG_NAME_MAX,
} from './types.ts';
import type {
  Attachment, Rect, RigCharacter, RigTemplate, Skin, SlotContent, SlotDef, Vec2,
} from './types.ts';

// ---- 小さな道具 ----------------------------------------------------------------------------

/** 制御文字を落とし、前後の空白を落として RIG_NAME_MAX 字まで。 */
export function cleanName(s: string): string {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, RIG_NAME_MAX).replace(/[\ud800-\udbff]$/, '').trim(); // 絵文字の途中で切らない
}

function finite(n: number): boolean { return typeof n === 'number' && Number.isFinite(n); }

function clampPoint(c: Pick<RigCharacter, 'width' | 'height'>, p: Vec2): Vec2 {
  return {
    x: Math.min(Math.max(p.x, 0), c.width),
    y: Math.min(Math.max(p.y, 0), c.height),
  };
}

function hasPicture(content: SlotContent | undefined): content is SlotContent {
  return !!content && content.variants.length > 0;
}

/** variants から index 番を抜いたときの新しい内容。空になれば null。active がずれないように直す。 */
function withoutVariant(content: SlotContent, index: number): SlotContent | null {
  const variants = content.variants.filter((_, i) => i !== index);
  if (variants.length === 0) return null;
  let active = content.active;
  if (active >= 0) {
    if (index < active) active -= 1;
    else if (index === active) active = 0;
  }
  return { variants, active };
}

function setSlots(c: RigCharacter, slots: Record<string, SlotContent>): RigCharacter {
  return { ...c, slots };
}

/** スキンの pick から、条件に合う項目を消す。変わらなければ同じ配列。 */
function pruneSkins(skins: readonly Skin[], drop: (slot: string, id: string | null) => boolean): readonly Skin[] {
  let changed = false;
  const next = skins.map((s) => {
    const keys = Object.keys(s.pick).filter((k) => drop(k, s.pick[k]));
    let alts = s.alts;
    if (alts) {
      const kept: Record<string, readonly string[]> = {};
      let altChanged = false;
      for (const [k, ids] of Object.entries(alts)) {
        const left = ids.filter((id) => !drop(k, id));
        if (left.length !== ids.length) altChanged = true;
        if (left.length > 0) kept[k] = left;
      }
      if (altChanged) alts = Object.keys(kept).length > 0 ? kept : undefined;
    }
    if (keys.length === 0 && alts === s.alts) return s;
    changed = true;
    const pick: Record<string, string | null> = { ...s.pick };
    for (const k of keys) delete pick[k];
    const { alts: _old, ...rest } = s;
    void _old;
    return alts ? { ...rest, pick, alts } : { ...rest, pick };
  });
  return changed ? next : skins;
}

function newId(c: RigCharacter): { id: string; nextId: number } {
  return { id: `a${c.nextId}`, nextId: c.nextId + 1 };
}

// ---- 作る ----------------------------------------------------------------------------------

export function emptyCharacter(t: RigTemplate, name: string, width: number, height: number): RigCharacter {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const k = t.width > 0 ? w / t.width : 1;
  const joints: Record<string, Vec2> = {};
  for (const [id, p] of Object.entries(t.joints)) joints[id] = clampPoint({ width: w, height: h }, { x: p.x * k, y: p.y * k });
  return {
    version: 1,
    name: cleanName(name) || 'キャラクター',
    family: t.family,
    templateId: t.id,
    view: t.view,
    width: w,
    height: h,
    joints,
    slots: {},
    customSlots: [],
    z: {},
    skins: [],
    loose: [],
    poseMatch: 1,
    nextId: 1,
  };
}

// ---- 絵の名前 ------------------------------------------------------------------------------

/** 名前の頭 ＋ 尾（「 2」「 緑」）。RIG_NAME_MAX を超える時は、頭の側を詰める。 */
const joinName = (head: string, tail: string): string => head.slice(0, RIG_NAME_MAX - tail.length).replace(/[\ud800-\udbff]$/, '').trimEnd() + tail;

/**
 * 同じスロットの絵 list と重ならない名前。同じ名前（全角半角・大小の違いは同じと見る）が在れば「笑い目 2」「笑い目 3」…。self = 名前を変える絵自身。
 * 動きは絵を名前で指すので、同じ名前が 2 枚あると、後の 1 枚を指せない。絵を足す所・移す所・名前を変える所は、全部これを通す。
 */
function freeName(list: readonly Attachment[], name: string, self?: Attachment): string {
  const key = (s: string): string => s.normalize('NFKC').toLowerCase();
  const used = new Set(list.filter((v) => v !== self).map((v) => key(v.name)));
  let free = name;
  for (let i = 2; used.has(key(free)); i++) free = joinName(name, ` ${i}`);
  return free;
}

/** 色違いの写しの名前: 元の絵の名前 name ＋ 尾 tail（copyTail）。recolor.ts の copyName と同じく、印（口なら形と半分も）の読みが元と同じになる物を選ぶ。 */
function dyedName(slotId: string, name: string, tail: string): string {
  const read = (n: string): string => { const m = mouthName(n); return `${variantTag(n)}${slotId === 'mouth' ? `${m.shape}${m.half}` : ''}`; };
  const tag = variantTag(name); const mark = tag === 'open' ? '（開き）' : tag === 'closed' ? '（閉じ）' : '';
  const color = tail.replace(/^（(?:開き?|閉じ?)?）?(?= |$)/, '') || ' 色違い'; // 印の足しは付け直す（40 字で途中まで切れた物も）
  const list = [color, mark + color, `${mark} 色違い`].filter((t) => t.length < RIG_NAME_MAX - 1).map((t) => joinName(name, t));
  return list.find((n) => read(n) === read(name)) ?? list[list.length - 1];
}

/** 同じ場所・同じ大きさ・同じ透け方の絵か（色違いの写しは、元の絵と色だけが違う）。 */
function sameShape(a: Attachment, b: Attachment): boolean {
  const p = a.image.data, q = b.image.data;
  if (a.x !== b.x || a.y !== b.y || a.image.width !== b.image.width || p.length !== q.length) return false;
  for (let i = 3; i < p.length; i += 4) if (p[i] !== q[i]) return false;
  return true;
}

/**
 * 絵 me を塗った写し（色違いのスキンの alts と pick にある、名前の頭が me の名前の絵。写しの写しも）。me 自身が写しなら空。
 * alts の絵は必ず写し。pick だけの絵は、手で作ったスキンの、名前の頭が同じだけの別の絵の事もあるので、塗った絵を着るスキンの物で、元の絵と同じ形の時だけ。
 */
function dyedCopies(c: RigCharacter, slotId: string, me: Attachment): Attachment[] {
  const list = c.slots[slotId].variants;
  const sure = (v: Attachment): boolean => c.skins.some((s) => s.alts?.[slotId]?.includes(v.id));
  // alts の無いスキン（印や口の形の絵が無いキャラクターの色違い）は、名前の最後が色の名前（スキンの名前）か「色違い」の物
  const worn = (v: Attachment): boolean => c.skins.some((s) => s.pick[slotId] === v.id
    && (s.alts ? dyedBy(s, slotId) : v.name.endsWith(` ${s.name}`) || / 色違い(?: \d+)?$/.test(v.name)));
  /** from の中の、v の元の絵: 同じ形の物を先に、名前の長い物（「基本 2 緑」は「基本」でなく「基本 2」の写し）。 */
  const source = (v: Attachment, from: readonly Attachment[]): Attachment | null => {
    let best: Attachment | null = null; let most = 0;
    for (const o of from) {
      const tail = o === v ? null : copyTail(v.name, o.name);
      if (!tail) continue;
      const same = sameShape(v, o); const rank = v.name.length - tail.length + (same ? RIG_NAME_MAX : 0);
      if (rank > most && (sure(v) || (same && COPY_TAIL.test(tail)))) { most = rank; best = o; }
    }
    return best;
  };
  const copies = list.filter((v) => sure(v) || (worn(v) && source(v, list)));
  const plain = list.filter((v) => !copies.includes(v));
  return plain.includes(me) ? copies.filter((v) => source(v, plain) === me) : [];
}

// ---- 絵の出し入れ --------------------------------------------------------------------------

/** 未割り当ての絵をスロットへ入れる（最後のバリエーションとして）。そのスロットが空なら active 0。 */
export function assignLoose(c: RigCharacter, attachmentId: string, slotId: string, variantName?: string): RigCharacter {
  const att = c.loose.find((a) => a.id === attachmentId);
  if (!att || !slotDef(c, slotId)) return c;
  const cur = c.slots[slotId];
  if (cur && cur.variants.length >= RIG_MAX_VARIANTS) return c;
  if (!cur && Object.keys(c.slots).length >= RIG_MAX_SLOTS) return c;
  const name = freeName(cur?.variants ?? [], variantName !== undefined ? cleanName(variantName) || att.name : att.name);
  const placed: Attachment = name === att.name ? att : { ...att, name };
  const content: SlotContent = cur
    ? { variants: [...cur.variants, placed], active: cur.active }
    : { variants: [placed], active: 0 };
  return {
    ...c,
    slots: { ...c.slots, [slotId]: content },
    loose: c.loose.filter((a) => a.id !== attachmentId),
  };
}

/** スロットから未割り当てへ戻す。 */
export function unassign(c: RigCharacter, slotId: string, attachmentId: string): RigCharacter {
  const cur = c.slots[slotId];
  if (!cur) return c;
  const i = cur.variants.findIndex((v) => v.id === attachmentId);
  if (i < 0) return c;
  const att = cur.variants[i];
  const rest = withoutVariant(cur, i);
  const slots: Record<string, SlotContent> = { ...c.slots };
  if (rest) slots[slotId] = rest; else delete slots[slotId];
  return {
    ...c,
    slots,
    loose: [...c.loose, att],
    skins: pruneSkins(c.skins, (k, id) => k === slotId && id === attachmentId),
  };
}

/** 別のスロットへ移す（最後のバリエーションとして）。 */
export function moveVariant(c: RigCharacter, fromSlot: string, attachmentId: string, toSlot: string): RigCharacter {
  if (fromSlot === toSlot) return c;
  const from = c.slots[fromSlot];
  if (!from || !slotDef(c, toSlot)) return c;
  const i = from.variants.findIndex((v) => v.id === attachmentId);
  if (i < 0) return c;
  const to = c.slots[toSlot];
  if (to && to.variants.length >= RIG_MAX_VARIANTS) return c;
  const old = from.variants[i];
  const name = freeName(to?.variants ?? [], old.name);
  const att: Attachment = name === old.name ? old : { ...old, name };
  const rest = withoutVariant(from, i);
  const slots: Record<string, SlotContent> = { ...c.slots };
  if (rest) slots[fromSlot] = rest; else delete slots[fromSlot];
  slots[toSlot] = to ? { variants: [...to.variants, att], active: to.active } : { variants: [att], active: 0 };
  return {
    ...c,
    slots,
    skins: pruneSkins(c.skins, (k, id) => k === fromSlot && id === attachmentId),
  };
}

/**
 * スロットの絵を全部、別のスロットへ移す。空のスロットへなら、出している絵（出さない = -1 も）とスキンの選びも一緒に移る。
 * 絵のあるスロットへなら、後ろのバリエーションとして足し、移し先の出している絵を保つ（moveVariant と同じ）。全部入らなければ何もしない。
 */
export function moveSlot(c: RigCharacter, fromSlot: string, toSlot: string): RigCharacter {
  const from = c.slots[fromSlot];
  if (fromSlot === toSlot || !from || !slotDef(c, toSlot)) return c;
  const to = c.slots[toSlot];
  if ((to?.variants.length ?? 0) + from.variants.length > RIG_MAX_VARIANTS) return c;
  if (hasPicture(to)) return from.variants.reduce((x, v) => moveVariant(x, fromSlot, v.id, toSlot), c);
  const slots: Record<string, SlotContent> = { ...c.slots };
  delete slots[fromSlot];
  slots[toSlot] = from;
  const rekey = <V>(r: Readonly<Record<string, V>>): Record<string, V> => {
    const { [fromSlot]: v, ...rest } = r;
    return Object.hasOwn(r, fromSlot) ? { ...rest, [toSlot]: v } : rest;
  };
  return moveSlotDeform({ ...c, slots, skins: c.skins.map((s) => ({ ...s, pick: rekey(s.pick), ...(s.alts ? { alts: rekey(s.alts) } : {}) })) }, fromSlot, toSlot);
}

/** スロットからも未割り当てからも消す。スキンの pick がその絵を指していたら、その項目も消す。 */
export function removeAttachment(c: RigCharacter, attachmentId: string): RigCharacter {
  let found = false;
  let slots = c.slots;
  for (const [slotId, content] of Object.entries(c.slots)) {
    const i = content.variants.findIndex((v) => v.id === attachmentId);
    if (i < 0) continue;
    found = true;
    const rest = withoutVariant(content, i);
    slots = { ...slots };
    if (rest) (slots as Record<string, SlotContent>)[slotId] = rest;
    else delete (slots as Record<string, SlotContent>)[slotId];
  }
  const loose = c.loose.some((a) => a.id === attachmentId) ? c.loose.filter((a) => a.id !== attachmentId) : c.loose;
  if (loose !== c.loose) found = true;
  if (!found) return c;
  return { ...c, slots, loose, skins: pruneSkins(c.skins, (_k, id) => id === attachmentId) };
}

/** 新しい絵をバリエーションとして足す（出しているバリエーションは変えない。空のスロットなら active 0）。 */
export function addVariant(c: RigCharacter, slotId: string, name: string, image: RGBAImage, x: number, y: number): RigCharacter {
  if (!slotDef(c, slotId) || !finite(x) || !finite(y)) return c;
  const cur = c.slots[slotId];
  if (cur && cur.variants.length >= RIG_MAX_VARIANTS) return c;
  if (!cur && Object.keys(c.slots).length >= RIG_MAX_SLOTS) return c;
  const { id, nextId } = newId(c);
  const list = cur?.variants ?? []; let nm = cleanName(name) || '基本';
  // 40 字で切れて元の絵と同じ名前になる色違いの写し（「長い名前 緑」）は、色の名前を残して元の名前の側を詰める
  if (name.length > RIG_NAME_MAX && list.some((v) => v.name === nm)) { const tail = copyTail(name, nm); if (tail) nm = dyedName(slotId, nm, tail); }
  const att: Attachment = { id, name: freeName(list, nm), image, x: Math.round(x), y: Math.round(y) };
  const content: SlotContent = cur
    ? { variants: [...cur.variants, att], active: cur.active }
    : { variants: [att], active: 0 };
  return { ...c, slots: { ...c.slots, [slotId]: content }, nextId };
}

/**
 * 絵の名前を変える（同じ名前が在れば番号が付く）。元の絵の名前を変えたら、色違いのスキンが持つ写し（「い 緑」）の頭も、同じ新しい名前に変える:
 * 動きは元の絵の名前で指し、着ている色の写しは名前の頭で見つけるので、残すと元の色の絵が出る。写しの名前を変えた時は、その 1 枚だけ。
 */
export function renameVariant(c: RigCharacter, slotId: string, attachmentId: string, name: string): RigCharacter {
  const cur = c.slots[slotId];
  const n = cleanName(name);
  const me = cur?.variants.find((v) => v.id === attachmentId);
  if (!n || !me || me.name === n) return c;
  const to = freeName(cur.variants, n, me);
  if (to === me.name) return c;
  let variants = cur.variants.map((v) => (v === me ? { ...v, name: to } : v));
  for (const copy of dyedCopies(c, slotId, me)) {
    const next = freeName(variants, dyedName(slotId, to, copyTail(copy.name, me.name)!), copy);
    variants = variants.map((v) => (v === copy ? { ...v, name: next } : v));
  }
  return setSlots(c, { ...c.slots, [slotId]: { variants, active: cur.active } });
}

/** -1 = 出さない。 */
export function setActive(c: RigCharacter, slotId: string, index: number): RigCharacter {
  const cur = c.slots[slotId];
  if (!cur || !Number.isInteger(index) || index < -1 || index >= cur.variants.length || cur.active === index) return c;
  return setSlots(c, { ...c.slots, [slotId]: { variants: cur.variants, active: index } });
}

// ---- 関節・重なり ---------------------------------------------------------------------------

/** p はキャンバスの中に収める。withChildren なら、その骨より先の骨の関節も同じだけ動かす。 */
export function setJoint(c: RigCharacter, boneId: string, p: Vec2, opt?: { withChildren?: boolean }): RigCharacter {
  if (!boneDef(boneId) || !finite(p.x) || !finite(p.y)) return c;
  const old = c.joints[boneId];
  const to = clampPoint(c, p);
  const dx = old ? to.x - old.x : 0;
  const dy = old ? to.y - old.y : 0;
  const joints: Record<string, Vec2> = { ...c.joints, [boneId]: to };
  const changed = !old || dx !== 0 || dy !== 0;
  if (opt?.withChildren && (dx !== 0 || dy !== 0)) {
    const stack = [...childrenOf(boneId)];
    while (stack.length) {
      const id = stack.pop()!;
      const j = joints[id];
      if (j) joints[id] = clampPoint(c, { x: j.x + dx, y: j.y + dy });
      stack.push(...childrenOf(id));
    }
  }
  if (!changed) return c;
  return { ...c, joints };
}

/** まとめて置き換える（知らない骨・有限でない値は無視。キャンバスの中に収める）。 */
export function setJoints(c: RigCharacter, joints: Readonly<Record<string, Vec2>>): RigCharacter {
  const next: Record<string, Vec2> = { ...c.joints };
  let changed = false;
  for (const [id, p] of Object.entries(joints)) {
    if (!boneDef(id) || !p || !finite(p.x) || !finite(p.y)) continue;
    const q = clampPoint(c, p);
    const o = next[id];
    if (o && o.x === q.x && o.y === q.y) continue;
    next[id] = q;
    changed = true;
  }
  return changed ? { ...c, joints: next } : c;
}

/** 絵のある隣のスロットと入れ替える。z は並び全体に 10 刻みで振り直す。 */
export function shiftZ(c: RigCharacter, t: RigTemplate, slotId: string, dir: 'front' | 'back'): RigCharacter {
  if (!hasPicture(c.slots[slotId])) return c;
  const order = slotsBackToFront(c, t);
  const withPic: number[] = [];
  order.forEach((s, i) => { if (hasPicture(c.slots[s.id])) withPic.push(i); });
  const at = withPic.findIndex((i) => order[i].id === slotId);
  const to = at + (dir === 'front' ? 1 : -1);
  if (at < 0 || to < 0 || to >= withPic.length) return c;
  const next = order.slice();
  const a = withPic[at];
  const b = withPic[to];
  [next[a], next[b]] = [next[b], next[a]];
  const z: Record<string, number> = {};
  next.forEach((s, i) => { z[s.id] = (i + 1) * 10; });
  return { ...c, z };
}

// ---- 自由なパーツ ---------------------------------------------------------------------------

export function addCustomSlot(c: RigCharacter, name: string, bone: string): { character: RigCharacter; slotId: string } {
  if (!boneDef(bone) || allSlots(c).length >= RIG_MAX_SLOTS) return { character: c, slotId: '' };
  const used = new Set(allSlots(c).map((s) => s.id));
  let n = c.customSlots.length + 1;
  while (used.has(`custom${n}`)) n++;
  const id = `custom${n}`;
  const front = allSlots(c).reduce((m, s) => Math.max(m, c.z[s.id] ?? s.z), 0);
  const def: SlotDef = { id, name: cleanName(name) || `パーツ ${n}`, bone, group: 'other', z: front + 10, custom: true };
  return { character: { ...c, customSlots: [...c.customSlots, def] }, slotId: id };
}

/** 中の絵は未割り当てへ。 */
export function removeCustomSlot(c: RigCharacter, slotId: string): RigCharacter {
  const def = c.customSlots.find((s) => s.id === slotId);
  if (!def) return c;
  const content = c.slots[slotId];
  const slots: Record<string, SlotContent> = { ...c.slots };
  delete slots[slotId];
  const z: Record<string, number> = { ...c.z };
  delete z[slotId];
  return {
    ...moveSlotDeform(c, slotId, null),
    customSlots: c.customSlots.filter((s) => s.id !== slotId),
    slots,
    z,
    loose: content ? [...c.loose, ...content.variants] : c.loose,
    skins: pruneSkins(c.skins, (k) => k === slotId),
  };
}

// ---- スキン --------------------------------------------------------------------------------

/** 絵のある全スロットの今の見た目（active の絵の id・-1 なら null）。 */
function currentPick(c: RigCharacter): Record<string, string | null> {
  const pick: Record<string, string | null> = {};
  for (const [slotId, content] of Object.entries(c.slots)) {
    if (!hasPicture(content)) continue;
    pick[slotId] = content.active === -1 ? null : (content.variants[content.active]?.id ?? null);
  }
  return pick;
}

/** そのスキンの pick を今の見た目で置き換える（名前・id・並びは変えない）。 */
export function updateSkin(c: RigCharacter, skinId: string): RigCharacter {
  if (!c.skins.some((s) => s.id === skinId)) return c;
  const pick = currentPick(c);
  return {
    ...c,
    skins: c.skins.map((s) => {
      if (s.id !== skinId) return s;
      // 絵の選び方が変わったスロットの色の写し（alts）は外す
      const { alts, ...rest } = s;
      const kept: Record<string, readonly string[]> = {};
      for (const [k, ids] of Object.entries(alts ?? {})) if (s.pick[k] === pick[k]) kept[k] = ids;
      return Object.keys(kept).length > 0 ? { ...rest, pick, alts: kept } : { ...rest, pick };
    }),
  };
}

/** 絵のある全スロットの今の見た目（active の絵の id・-1 なら null）を写す。名前が重なれば「名前 2」。 */
export function addSkin(c: RigCharacter, name: string): RigCharacter {
  if (c.skins.length >= RIG_MAX_SKINS) return c;
  const pick = currentPick(c);
  const base = cleanName(name) || 'スキン';
  const names = new Set(c.skins.map((s) => s.name));
  let nm = base;
  for (let i = 2; names.has(nm); i++) nm = `${base} ${i}`;
  const ids = new Set(c.skins.map((s) => s.id));
  let k = c.skins.length + 1;
  while (ids.has(`skin${k}`)) k++;
  return { ...c, skins: [...c.skins, { id: `skin${k}`, name: nm, pick }] };
}

/** pick にあるスロットだけ変える（絵の id が見つからなければ、そのスロットは変えない）。 */
export function applySkin(c: RigCharacter, skinId: string): RigCharacter {
  const skin = c.skins.find((s) => s.id === skinId);
  if (!skin) return c;
  let slots = c.slots;
  for (const [slotId, id] of Object.entries(skin.pick)) {
    if (!Object.hasOwn(c.slots, slotId)) continue;
    if (id !== null && typeof id !== 'string') continue;
    const cur = c.slots[slotId];
    const index = id === null ? -1 : cur.variants.findIndex((v) => v.id === id);
    if (id !== null && index < 0) continue;
    if (index === cur.active) continue;
    if (slots === c.slots) slots = { ...c.slots };
    (slots as Record<string, SlotContent>)[slotId] = { variants: cur.variants, active: index };
  }
  return slots === c.slots ? c : setSlots(c, slots);
}

export function renameSkin(c: RigCharacter, skinId: string, name: string): RigCharacter {
  const n = cleanName(name);
  const s = c.skins.find((k) => k.id === skinId);
  if (!s || !n || s.name === n) return c;
  return { ...c, skins: c.skins.map((k) => (k === s ? { ...k, name: n } : k)) };
}

export function removeSkin(c: RigCharacter, skinId: string): RigCharacter {
  if (!c.skins.some((s) => s.id === skinId)) return c;
  return { ...c, skins: c.skins.filter((s) => s.id !== skinId) };
}

// ---- そのほか ------------------------------------------------------------------------------

/** 0〜1。 */
export function setPoseMatch(c: RigCharacter, v: number): RigCharacter {
  if (!finite(v)) return c;
  const n = Math.min(1, Math.max(0, v));
  return n === c.poseMatch ? c : { ...c, poseMatch: n };
}

/** 前後の空白を落として RIG_NAME_MAX 字まで。空なら変えない。 */
export function renameCharacter(c: RigCharacter, name: string): RigCharacter {
  const n = cleanName(name);
  return !n || n === c.name ? c : { ...c, name: n };
}

/** 画像の合計バイト（同じ画像は 1 回）。 */
export function characterBytes(c: RigCharacter): number {
  const seen = new Set<Uint8ClampedArray>();
  let n = 0;
  const add = (a: Attachment) => {
    const d = a.image.data;
    if (seen.has(d)) return;
    seen.add(d);
    n += d.byteLength;
  };
  for (const content of Object.values(c.slots)) for (const v of content.variants) add(v);
  for (const a of c.loose) add(a);
  return n;
}

/** 出している絵（active）の外接。無ければ null。 */
export function contentBounds(c: RigCharacter): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const content of Object.values(c.slots)) {
    const a = content.active >= 0 ? content.variants[content.active] : undefined;
    if (!a || a.image.width <= 0 || a.image.height <= 0) continue;
    x0 = Math.min(x0, a.x);
    y0 = Math.min(y0, a.y);
    x1 = Math.max(x1, a.x + a.image.width);
    y1 = Math.max(y1, a.y + a.image.height);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
