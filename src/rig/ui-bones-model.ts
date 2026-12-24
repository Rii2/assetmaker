// ② パーツと骨の、DOM を使わない部分（Node で試験できる）。
import { allSlots, drawSlots, isAnimal, slotDef, slotLabel, slotsBackToFront } from './family.ts';
import { isPlainName } from './guess.ts';
import { pairProblem, splitPair } from './pair-split.ts';
import { RIG_NAME_MAX, SLOT_GROUP_TITLE } from './types.ts';
import type { Attachment, RigCharacter, RigTemplate, SlotGroup } from './types.ts';

export const LIST_ROWS = 8;
export const LOOSE_ROWS = 4;
export const ROW_H = 36;

/** 名前の左に添える組の 1 字。 */
export const GROUP_CHAR: Readonly<Record<SlotGroup, string>> = { head: '頭', face: '顔', hair: '髪', body: '胴', arm: '腕', leg: '脚', other: '他' };
/** 入れ先の並び（SLOT_GROUP_TITLE の順）。 */
export const GROUP_ORDER: readonly SlotGroup[] = ['head', 'face', 'hair', 'body', 'arm', 'leg', 'other'];

export interface PartRow {
  slotId: string;
  label: string;
  group: string;
  variants: number;
  /** 出しているバリエーション（無ければ先頭）。 */
  attachment: Attachment;
  /** 名前の無いレイヤーを、形から近い骨に付けた自分のパーツ（名前が「レイヤー 12」などのまま残っている物）。 */
  guessed: boolean;
}

/** 絵のあるスロットを手前 → 奥の順で（slotsBackToFront の逆）。 */
export function partRows(c: RigCharacter, t: RigTemplate): PartRow[] {
  const rows: PartRow[] = [];
  for (const def of slotsBackToFront(c, t).reverse()) {
    const content = c.slots[def.id];
    if (!content || content.variants.length === 0) continue;
    const attachment = content.variants[content.active] ?? content.variants[0];
    rows.push({ slotId: def.id, label: slotLabel(t, def), group: GROUP_CHAR[def.group], variants: content.variants.length, attachment, guessed: def.custom === true && isPlainName(def.name) });
  }
  return rows;
}

export interface TargetGroup { group: SlotGroup; title: string; slots: { id: string; label: string }[] }
/** 入れ先の候補を組ごとに（組の中は既定の並び）。 */
export function targetGroups(c: RigCharacter, t: RigTemplate): TargetGroup[] {
  const out: TargetGroup[] = [];
  // 動物の素体では、使わないスロット（四足のスカート・人の耳など）を候補に出さない。絵が入っていれば出す
  const draw = new Set(drawSlots(t).map((d) => d.id));
  const defs = allSlots(c).filter((d) => !isAnimal(t) || d.custom || draw.has(d.id) || (c.slots[d.id]?.variants.length ?? 0) > 0);
  for (const g of GROUP_ORDER) {
    const slots = defs.filter((d) => d.group === g).map((d) => ({ id: d.id, label: slotLabel(t, d) }));
    if (slots.length) out.push({ group: g, title: SLOT_GROUP_TITLE[g], slots });
  }
  return out;
}

/** 「自由なパーツ」の名前: 同じ名前が既にあれば「名前 2」「名前 3」…（40 字に収める）。 */
export function uniqueSlotName(c: RigCharacter, t: RigTemplate, base: string): string {
  const b = base.trim().slice(0, RIG_NAME_MAX).trim() || '自由なパーツ';
  const used = new Set(allSlots(c).map((d) => slotLabel(t, d)));
  if (!used.has(b)) return b;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` ${n}`;
    const name = b.slice(0, RIG_NAME_MAX - suffix.length).trim() + suffix;
    if (!used.has(name)) return name;
  }
  return b;
}

/** 絵のあるスロットの数（一覧の見出し・ステージの左上と同じ数え方）。 */
export function partCount(c: RigCharacter): number {
  let n = 0;
  for (const s of Object.values(c.slots)) if (s.variants.length > 0) n++;
  return n;
}

/** 段の見出しの右の文: 「パーツ 26」「パーツ 26・未割り当て 2」。 */
export function bonesStatus(c: RigCharacter | null): string {
  if (!c) return '';
  const base = `パーツ ${partCount(c)}`;
  return c.loose.length ? `${base}・未割り当て ${c.loose.length}` : base;
}

const SPLIT_PAIRS: readonly (readonly [string, string])[] = [
  ['armUpperL', 'armLowerL'], ['armUpperR', 'armLowerR'], ['legUpperL', 'legLowerL'], ['legUpperR', 'legLowerR'],
];
/** 「ひじ・ひざで分ける」を選べるか: 上だけに絵があって下が空の組が 1 つでもある。 */
export function canSplit(c: RigCharacter): boolean {
  return SPLIT_PAIRS.some(([u, l]) => (c.slots[u]?.variants.length ?? 0) > 0 && (c.slots[l]?.variants.length ?? 0) === 0);
}

/** 押す前に、絵のすき間まで見て確かめる画素の数の上限（ここまでは 0.06 秒ほど。これより大きい絵は、押してから worker が理由を返す）。 */
const PEEK_PIXELS = 8_000_000;
/** 「左右に分ける」を押せない理由。押せるなら null。 */
export function splitPairReason(c: RigCharacter, t: RigTemplate, slotId: string): string | null {
  const bad = pairProblem(c, t, slotId);
  if (bad) return bad;
  if (c.slots[slotId].variants.reduce((n, v) => n + v.image.width * v.image.height, 0) > PEEK_PIXELS) return null;
  const r = splitPair(c, t, slotId);
  return typeof r === 'string' ? r : null;
}

/** 関節の数値: 1 px 刻み・キャンバスの中に収める。数でなければ null。 */
export function roundJoint(v: number | string, max: number): number | null {
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (String(v).trim() === '' || !Number.isFinite(n)) return null;
  return Math.min(Math.max(Math.round(n), 0), Math.max(0, Math.round(max)));
}

export function slotName(c: RigCharacter, t: RigTemplate, slotId: string): string {
  const d = slotDef(c, slotId);
  return d ? slotLabel(t, d) : slotId;
}

/** 素体の保存名の既定。 */
export function defaultTemplateName(c: RigCharacter): string {
  return `${c.name.slice(0, RIG_NAME_MAX - 4)}の素体`;
}

/** 「姿勢を素体に寄せる」の % ↔ 0〜1。 */
export const poseToPercent = (v: number): number => Math.round(Math.min(Math.max(v, 0), 1) * 100);
export const percentToPose = (p: number): number => Math.min(Math.max(p, 0), 100) / 100;
