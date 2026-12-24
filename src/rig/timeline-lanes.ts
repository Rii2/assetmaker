// タイムラインの、骨のほかの行の中身（口と絵の差し替えの塊・透明度・描く順・合図）の純粋な計算。DOM を触らない・Node で試験できる。
// キーを直すのは slot-keys.ts・event-keys.ts・key-ops.ts。ここは「何を、どんな字と色で出すか」だけ。
import { EVENT_CHOICES } from './event-keys.ts';
import type { EventRef } from './event-keys.ts';
import { openRows, refOf } from './key-rows.ts';
import type { EventKey } from './key-rows.ts';
import type { SlotRowKind } from './pose-types.ts';
import { slotKeys, swapLabel, Z_LIMIT } from './slot-keys.ts';
import { ALL_BONES, boneKeys, buildMarks, groupMarks, SLOTS_GROUP, timeToX } from './timeline-model.ts';
import type { KeyAt, Mark, Row, SlotRowAt } from './timeline-model.ts';
import type { Key, RigAnimation, SlotWant, SwapKey } from './types.ts';

// ---- 差し替えの塊（口・絵）--------------------------------------------------------------------------
/** 塊の色の組。a〜o・n = 口の形・pick = 名前で選んだ絵・off = 出さない・keep = そのまま。色だけに頼らない（字を必ず添える）。 */
export type Tone = 'a' | 'i' | 'u' | 'e' | 'o' | 'n' | 'pick' | 'off' | 'keep';
export function toneOf(k: SlotWant): Tone {
  if (k.pick === null) return 'off';
  if (k.pick) return 'pick';
  if (k.shape) return k.shape;
  return k.tag === 'closed' ? 'n' : k.tag === 'open' ? 'a' : 'keep';
}
/** キーから次のキー（無ければ終わり）までの 1 つの塊。 */
export interface Block extends Mark { end: number; label: string; tone: Tone }
export function swapBlocks(a: RigAnimation, slot: string): Block[] {
  const keys = slotKeys<SwapKey>(a, 'swap', slot);
  return keys.map((k, i) => ({ t: k.t, end: Math.max(k.t, keys[i + 1]?.t ?? a.duration), refs: [{ kind: 'swap', slot, t: k.t }], ease: 'step', label: swapLabel(k), tone: toneOf(k) }));
}
export const isBlock = (m: Mark): m is Block => 'tone' in m;
/** 塊の左の端を引ける幅（px・境目の両側）。 */
export const BLOCK_EDGE = 5;
/** 帯の中の x にある塊。境目の近くは、右の塊の左の端（edge = 時刻を動かせる所）。細い塊では、境目を塊の幅の 3 分の 1 までにする（真ん中を押せるように）。 */
export function blockAt(blocks: readonly Block[], x: number, dur: number, w: number): { block: Block; edge: boolean } | null {
  const at = (t: number): number => timeToX(t, dur, w);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i], x0 = at(b.t), tol = Math.min(BLOCK_EDGE, (at(b.end) - x0) / 3);
    if (x < x0 - (i ? Math.min(BLOCK_EDGE, (x0 - at(blocks[i - 1].t)) / 3) : BLOCK_EDGE)) continue;
    return x <= Math.max(at(b.end), x0 + BLOCK_EDGE) ? { block: b, edge: x <= x0 + tol } : null;
  }
  return null;
}

/** 塊に字を出せる、いちばん細い幅（px）。これより細ければ色だけ（中身は title に出す）。 */
export const BLOCK_TEXT_MIN = 14;
/** 1 文字の幅（11 px の字）と、塊の左右の余白。 */
const CHAR_W = 11;
const BLOCK_PAD = 6;
/** 幅 px の塊に出す字。全部入れば全部・細ければ … で縮める（大きさの付いた口の形「い（小）」は、形の字だけ）・BLOCK_TEXT_MIN より細ければ空。 */
export function blockText(label: string, px: number): string {
  if (px < BLOCK_TEXT_MIN) return '';
  const n = Math.max(1, Math.floor((px - BLOCK_PAD) / CHAR_W)), chars = [...label];
  if (chars.length <= n) return label;
  return n > 1 && chars[1] !== '（' ? chars.slice(0, n - 1).join('') + '…' : chars[0];
}

// ---- 絵の行 ----------------------------------------------------------------------------------------
export const SLOT_KIND_LABEL: Readonly<Record<SlotRowKind, string>> = { swap: '絵', alpha: '透明度', z: '描く順' };
const isMouthSwap = (at: SlotRowAt): boolean => at.slot === 'mouth' && at.kind === 'swap';

/** キーのある絵の行（口の絵は、口の行に出すので除く）。並びは order の順（無い物は後ろ）・1 つのスロットの中は 絵・透明度・描く順。 */
export function slotRowsOf(a: RigAnimation, order: readonly string[], name: (slot: string) => string): (SlotRowAt & { label: string; sub: string })[] {
  const rank = (slot: string): number => { const i = order.indexOf(slot); return i < 0 ? order.length : i; };
  const out: SlotRowAt[] = [];
  for (const { at } of openRows(a).values()) if (at.kind !== 'bone' && at.kind !== 'event' && !isMouthSwap(at)) out.push({ slot: at.slot, kind: at.kind });
  return out.map((at, i) => ({ at, i })).sort((x, y) => rank(x.at.slot) - rank(y.at.slot) || x.i - y.i)
    .map(({ at }) => ({ ...at, label: name(at.slot), sub: SLOT_KIND_LABEL[at.kind] }));
}
/** 絵の行のキー（at を渡せばその行だけ・渡さなければ口の絵のほかの全部）。 */
export function slotKeyList(a: RigAnimation, only?: SlotRowAt): KeyAt[] {
  const out: KeyAt[] = [];
  for (const { at, keys } of openRows(a).values()) {
    if (at.kind === 'bone' || at.kind === 'event' || (only ? at.slot !== only.slot || at.kind !== only.kind : isMouthSwap(at))) continue;
    for (const k of keys) out.push({ ref: { kind: at.kind, slot: at.slot, t: k.t }, ease: at.kind === 'alpha' ? (k as Key).ease ?? 'inOut' : null });
  }
  return out;
}

/** 行に出す印。口と絵の差し替えの行は塊（Block）。「全部」は骨と絵の全部（口の絵と合図は、上の行に出すので入れない）。 */
export function rowMarks(a: RigAnimation, row: Row): Mark[] {
  if (row.slot) return row.slot.kind === 'swap' ? swapBlocks(a, row.slot.slot) : groupMarks(slotKeyList(a, row.slot));
  if (row.kind === 'all') return groupMarks([...boneKeys(a, ALL_BONES), ...slotKeyList(a)]);
  return row.id === `g:${SLOTS_GROUP}` ? groupMarks(slotKeyList(a)) : buildMarks(a, row.bones);
}

/** 描く順の、あるスロットの今の重なり（z = もとの重なり + その時刻の足し分）。奥から手前の順に並べて渡す。 */
export interface Depth { readonly slot: string; readonly z: number }
/**
 * 「手前へ」「奥へ」: すぐ手前（奥）の 1 つを越える足し分。add = 今の足し分。over = 越えた相手（もう相手がいない・足し分の範囲を越える時は null）。
 */
export function zStep(order: readonly Depth[], slot: string, add: number, dir: 1 | -1): { z: number; over: string | null } {
  const i = order.findIndex((d) => d.slot === slot), next = order[i + dir];
  if (i < 0 || !next) return { z: add, over: null };
  const z = add + (next.z + dir - order[i].z);
  return Math.abs(z) > Z_LIMIT ? { z: add, over: null } : { z, over: next.slot };
}

// ---- 合図 -----------------------------------------------------------------------------------------
/** 合図の画面の名前（知らない名前は、書いたまま）。 */
export const eventLabel = (name: string): string => EVENT_CHOICES.find((c) => c.name === name)?.label ?? name;
/** 合図の旗 1 本。 */
export interface Flag extends Mark { name: string; label: string }
export const isFlag = (m: Mark): m is Flag => 'name' in m;
/** 合図の旗（list は時刻の順）。同じ時刻に同じ名前が並んでも、別々に指せる。 */
export const eventFlags = (list: readonly EventKey[]): Flag[] => list.map((e) => ({ t: e.t, refs: [refOf({ kind: 'event' }, e, list) as EventRef], ease: 'step', name: e.name, label: eventLabel(e.name) }));
/** 旗の絵の幅と、名前との間（px）。 */
const FLAG_W = 16;
/** 旗ごとに、名前を並べて出せるか。xs = 旗の x（昇順）・end = 時間軸の右端。次の旗（か右端）までに字が入る時だけ。 */
export const flagTexts = (flags: readonly { label: string }[], xs: readonly number[], end: number): boolean[] =>
  flags.map((f, i) => xs[i] + FLAG_W + [...f.label].length * CHAR_W <= (xs[i + 1] ?? end));
