// 絵の行のキー（SlotTrack）: 絵の差し替え・透明度・描く順。契約は docs/assetmaker/pro-contract.md §3。DOM を触らない・引数を書き換えない。
// 時刻は、骨のキーと同じ吸着（snapMotionTime）。繰り返す動きの「長さ」の時刻は 0 と同じ所なので、差し替えと描く順は 0 に打つ。
// 知らないスロット・数でない値・1 行 MOTION_MAX_KEYS 個を超える分は、何もせず同じ物を返す。
import { isSlotKey } from './family.ts';
import { closeRows, EPS_T, indexAt, isEnd, isStart, mergeKeys, openRows, rowId, writeAt } from './key-rows.ts';
import type { Timed, ZKey } from './key-rows.ts';
import { sameWant, stateAt } from './key-split.ts';
import { MOTION_MAX_KEYS, snapMotionTime } from './motion-edit.ts';
import type { SlotRowKind } from './pose-types.ts';
import { MOUTH_SHAPES, RIG_NAME_MAX } from './types.ts';
import type { Key, MouthShape, RigAnimation, SlotWant, SwapKey } from './types.ts';

/** 描く順の足し分の範囲。 */
export const Z_LIMIT = 400;

/** 補間しないキー（差し替え・描く順・合図）を打つ時刻。 */
export function heldTime(a: RigAnimation, t: number): number {
  const x = snapMotionTime(a, t);
  return a.loop && isEnd(x, a.duration) ? 0 : x;
}

/** 行の中身（無ければ空）。 */
export function slotKeys<K extends Timed>(a: RigAnimation, kind: SlotRowKind, slot: string): readonly K[] {
  return (openRows(a).get(rowId({ kind, slot }))?.keys ?? []) as readonly K[];
}
/** 1 行だけ差し替える（空の列なら、その行を消す）。 */
function putRow(a: RigAnimation, kind: SlotRowKind, slot: string, keys: readonly Timed[]): RigAnimation {
  const rows = openRows(a), at = { kind, slot };
  rows.set(rowId(at), { at, keys });
  return closeRows(a, rows);
}

/** 指し方を、差し替えのキーに書ける形に整える（口の形は口だけ・開き具合は 0〜1・印が無ければ口の形から付ける = 形を知らない古い読み手のため）。 */
function swapKey(slot: string, t: number, want: SlotWant): SwapKey {
  const shape: MouthShape | undefined = slot === 'mouth' && want.shape && MOUTH_SHAPES.includes(want.shape) ? want.shape : undefined;
  const tag = want.tag === 'closed' || want.tag === 'open' ? want.tag : shape ? (shape === 'n' ? 'closed' : 'open') : null;
  const pick = want.pick === null ? null : typeof want.pick === 'string' ? want.pick.slice(0, RIG_NAME_MAX) || undefined : undefined;
  const level = tag && want.level !== undefined && Number.isFinite(want.level) ? Math.min(1, Math.max(0, want.level)) : undefined;
  return { t, tag, ...(shape ? { shape } : {}), ...(level !== undefined ? { level } : {}), ...(pick !== undefined ? { pick } : {}) };
}

/**
 * 時刻 t から出す絵を決める（次のキーまで続く）。同じ時刻のキーは上書き。直前のキーと同じ中身なら作らない（同じ時刻にあったキーは消す）。
 * まだキーの無い行の最初の 1 個は、「そのまま」でも作る（行を足すため）。次のキーは触らない。
 */
export function setSwap(a: RigAnimation, slot: string, t: number, want: SlotWant): RigAnimation {
  if (!isSlotKey(slot)) return a;
  const time = heldTime(a, t), key = swapKey(slot, time, want);
  const keys = slotKeys<SwapKey>(a, 'swap', slot);
  const rest = keys.filter((k) => Math.abs(k.t - time) > EPS_T);
  const prev = stateAt(rest, time);
  if (prev && sameWant(prev, key)) return rest.length === keys.length ? a : putRow(a, 'swap', slot, rest);
  const same = keys[indexAt(keys, time)];
  if (rest.length >= MOTION_MAX_KEYS || (same && sameWant(same, key))) return a;
  return putRow(a, 'swap', slot, mergeKeys(rest, [key]));
}

/** 透明度のキー（0〜1・補間する）。骨のキーと同じ決まり: 新しいキーの変わり方は直前のキーの物・繰り返す動きは最初と最後の値をそろえる。 */
export function setAlpha(a: RigAnimation, slot: string, t: number, v: number): RigAnimation {
  if (!isSlotKey(slot) || !Number.isFinite(v)) return a;
  const keys = slotKeys<Key>(a, 'alpha', slot), time = snapMotionTime(a, t), value = Math.min(1, Math.max(0, v));
  const next = writeAt(a, keys, time, value);
  if (next.length > MOTION_MAX_KEYS || (next.length === keys.length && next.every((k, i) => k.v === keys[i].v && k.t === keys[i].t))) return a;
  return putRow(a, 'alpha', slot, next);
}

/** 描く順の足し分のキー（-400〜400・次のキーまで続く。組み込みの動きが 400 まで使う）。同じ時刻のキーは上書き。 */
export function setZ(a: RigAnimation, slot: string, t: number, z: number): RigAnimation {
  if (!isSlotKey(slot) || !Number.isFinite(z)) return a;
  const keys = slotKeys<ZKey>(a, 'z', slot), key: ZKey = { t: heldTime(a, t), z: Math.min(Z_LIMIT, Math.max(-Z_LIMIT, z)) || 0 };
  const i = indexAt(keys, key.t);
  if (i < 0 ? keys.length >= MOTION_MAX_KEYS : keys[i].z === key.z) return a;
  return putRow(a, 'z', slot, mergeKeys(keys, [key]));
}

/** 時刻 t に効いている差し替えのキー（t までの最後の物）。まだ無ければ null。t ちょうどのキーかどうかは、返ったキーの t で見る。 */
export function swapAt(a: RigAnimation, slot: string, t: number): SwapKey | null {
  const d = a.duration;
  let x = Number.isFinite(t) ? t : 0;
  if (a.loop && d > 0) { x = ((x % d) + d) % d; if (isEnd(x, d) || isStart(x)) x = 0; }
  return stateAt(slotKeys<SwapKey>(a, 'swap', slot), Math.max(0, x));
}

const SHAPE_LABEL: Readonly<Record<MouthShape, string>> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お', n: '閉じ' };
/** 指し方の短い呼び名（タイムラインとボタン）。決まる順は pickAttachment と同じ: 名前 → 口の形 → 印。 */
export function swapLabel(k: SlotWant): string {
  if (k.pick === null) return '出さない';
  if (k.pick) return k.pick;
  if (k.shape && SHAPE_LABEL[k.shape]) return SHAPE_LABEL[k.shape] + (k.shape !== 'n' && k.level !== undefined && k.level < 0.5 ? '（小）' : '');
  return k.tag === 'closed' ? '閉じ' : k.tag === 'open' ? '開き' : 'そのまま';
}
