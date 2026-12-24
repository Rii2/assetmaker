// 合図（RigAnimation.events）。ゲーム向けの書き出しに入る「この時刻にこれが起きた」の印。契約は docs/assetmaker/pro-contract.md §3。
// DOM を触らない・引数を書き換えない。events が無い動きは、書き出しが自動の合図（足音・着地・当たり）を付ける。events があれば（空でも）それだけを使う。
import { cleanName } from './character.ts';
import { EPS_T, eventIndex, isEnd, mergeEvents } from './key-rows.ts';
import type { EventKey } from './key-rows.ts';
import type { AnyRef } from './pose-types.ts';
import { heldTime } from './slot-keys.ts';
import type { RigAnimation } from './types.ts';

/** 1 つの動きの合図の上限（読み込みの上限と同じ）。 */
export const EVENT_MAX = 200;
/** 選べる合図。name = ゲームに渡る名前・label = 画面の名前。 */
export const EVENT_CHOICES: readonly { name: string; label: string }[] = [
  { name: 'step', label: '足音' }, { name: 'land', label: '着地' }, { name: 'hit', label: '当たり' }, { name: 'voice', label: '声' }, { name: 'effect', label: '効果' },
];
export type EventRef = Extract<AnyRef, { kind: 'event' }>;

/** 合図の名前を整える（制御文字と前後の空白を落として 40 字まで）。使えない名前は空になる。 */
export const cleanEventName = (s: string): string => cleanName(s);

const inOrder = (list: readonly EventKey[]): EventKey[] => [...list].sort((x, y) => x.t - y.t);

/** 自動の合図 seed を、その動き自身の合図として写す（前からあれば、そのまま）。写した後は、書き出しも自動の物でなくこれを使う。 */
export function ownEvents(a: RigAnimation, seed: readonly EventKey[]): RigAnimation {
  if (a.events) return a;
  const own = seed.map((e) => ({ t: a.loop && isEnd(e.t, a.duration) ? 0 : e.t, name: cleanEventName(e.name) })).filter((e) => e.t >= 0 && e.t <= a.duration && e.name !== '');
  return { ...a, events: inOrder(own).slice(0, EVENT_MAX) };
}

/** 合図を足す（時刻は吸着・繰り返す動きの終わりは 0）。同じ時刻に同じ名前があれば足さない。events が無い動きは、seed（自動の合図）を写してから足す。 */
export function addEvent(a: RigAnimation, t: number, name: string, seed: readonly EventKey[] = []): RigAnimation {
  const key: EventKey = { t: heldTime(a, t), name: cleanEventName(name) };
  if (!key.name) return a;
  const own = ownEvents(a, seed), list = own.events ?? [];
  if (list.some((e) => e.name === key.name && Math.abs(e.t - key.t) <= EPS_T) || list.length >= EVENT_MAX) return own;
  return { ...own, events: mergeEvents(list, [key]) };
}

/** 名前を変える。使えない名前なら何もしない。同じ時刻に同じ名前が 2 つできる時は 1 つにする。 */
export function renameEvent(a: RigAnimation, ref: EventRef, name: string): RigAnimation {
  const list = inOrder(a.events ?? []), i = eventIndex(list, ref), to = cleanEventName(name);
  if (i < 0 || !to || to === list[i].name) return a;
  const { t } = list[i];
  const twin = list.some((e) => e.name === to && Math.abs(e.t - t) <= EPS_T);
  return { ...a, events: twin ? list.filter((_, j) => j !== i) : list.map((e, j) => (j === i ? { ...e, name: to } : e)) };
}

/** 合図を消す。全部消しても events は空の列のまま残る（「合図は無い」と決めた印。自動の合図には戻らない）。 */
export function removeEvents(a: RigAnimation, refs: readonly EventRef[]): RigAnimation {
  const list = inOrder(a.events ?? []);
  const gone = new Set(refs.map((r) => eventIndex(list, r)).filter((i) => i >= 0));
  return gone.size ? { ...a, events: list.filter((_, i) => !gone.has(i)) } : a;
}
