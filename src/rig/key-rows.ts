// 動きを「行」に開いて、直して、閉じる。行 = 骨の 1 項目・絵の差し替え・透明度・描く順・合図。
// どの種類のキーも「時刻の昇順の列」として同じ手順で扱うための土台（key-ops.ts・key-paste.ts・motion-turn.ts・compose.ts が使う）。
// DOM を触らない・引数を書き換えない。触っていない行は、閉じた後も同じ物のまま（オブジェクトの同一まで）。
import { MOTION_MAX_KEYS, setKeysAt } from './motion-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import { REST_BONE } from './types.ts';
import type { AnyRef, SlotRowKind } from './pose-types.ts';
import type { BoneProp, BoneTrack, Key, RigAnimation, SlotTrack, SwapKey } from './types.ts';

/** 同じ時刻と見なす差（秒）。motion-edit.ts の中の EPS と同じ値。 */
export const EPS_T = 1e-6;
const SNAP_N = Math.round(1 / KEY_SNAP);

export interface Timed { readonly t: number }
export interface ZKey { t: number; z: number }
export interface EventKey { t: number; name: string }

/** 行の場所。AnyRef からは、時刻を除いた分と同じ形。 */
export type RowAt =
  | { readonly kind: 'bone'; readonly bone: string; readonly prop: BoneProp }
  | { readonly kind: SlotRowKind; readonly slot: string }
  | { readonly kind: 'event' };
export interface Row<K extends Timed = Timed> { readonly at: RowAt; readonly keys: readonly K[] }
/** 行の印 → 行。並びは、動きの中の並び（骨 → 絵 → 合図）。 */
export type Rows = Map<string, Row>;

export const rowId = (at: RowAt): string => (at.kind === 'bone' ? `${at.bone}|${at.prop}` : at.kind === 'event' ? '!' : `@${at.slot}|${at.kind}`);
/** キーの間を補間する行（骨と透明度）。繰り返す動きでは、0 と長さのキーが同じ値の 1 組になる。 */
export const isSmooth = (at: RowAt): boolean => at.kind === 'bone' || at.kind === 'alpha';

/** 基準の値（キーの無い行の値）。倍率と透明度は 1・ほかは 0。 */
export const restOf = (at: RowAt): number => (at.kind === 'alpha' || (at.kind === 'bone' && (at.prop === 'sx' || at.prop === 'sy')) ? 1 : 0);
/** キーに書ける値に直す関数（透明度は 0〜1・倍率は 0 より大きく）。曲線の行き過ぎの途中で切ると、キーの値だけが外へ出ることがある。 */
export function fixOf(at: RowAt): (v: number) => number {
  if (at.kind === 'alpha') return (v) => Math.min(1, Math.max(0, v));
  return restOf(at) === 1 ? (v) => (v > 0 ? v : 0.01) : (v) => v;
}
export function fixKeys(at: RowAt, keys: readonly Key[]): readonly Key[] {
  const fix = fixOf(at);
  return keys.every((k) => fix(k.v) === k.v) ? keys : keys.map((k) => ({ ...k, v: fix(k.v) }));
}

export const isStart = (t: number): boolean => Math.abs(t) <= EPS_T;
export const isEnd = (t: number, dur: number): boolean => Math.abs(t - dur) <= EPS_T;
/** 足し算の端数を落とす: 格子（1/24 秒）に 1e-9 秒より近い時刻は、格子ちょうどにする（端数で 1 コマ遅れて切り替わるのを防ぐ）。 */
export function tidyTime(t: number): number {
  const g = Math.round(t * SNAP_N) / SNAP_N;
  return Math.abs(t - g) <= 1e-9 ? g || 0 : t;
}
/** 時刻だけをずらした写し。dur を渡すと、0 と dur に EPS_T まで近い時刻は、ちょうどに直す。 */
export function shiftKeys<K extends Timed>(keys: readonly K[], by: number, dur?: number): K[] {
  return keys.map((k) => { const t = tidyTime(k.t + by); return { ...k, t: dur === undefined ? t : isStart(t) ? 0 : isEnd(t, dur) ? dur : t }; });
}

/** 昇順の keys の中で、時刻 t と同じ（EPS_T 以内の）キーの番号。無ければ -1。 */
export function indexAt(keys: readonly Timed[], t: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m].t < t - EPS_T) lo = m + 1; else hi = m; }
  if (lo + 1 < keys.length && Math.abs(keys[lo + 1].t - t) < Math.abs(keys[lo].t - t)) lo++;
  return lo < keys.length && Math.abs(keys[lo].t - t) <= EPS_T ? lo : -1;
}

/** 昇順の 2 つの列を 1 つにする。同じ時刻は mine（動かした・貼った方）が勝つ。 */
export function mergeKeys<K extends Timed>(rest: readonly K[], mine: readonly K[]): K[] {
  const out: K[] = [];
  let j = 0;
  for (const k of rest) {
    while (j < mine.length && mine[j].t < k.t - EPS_T) out.push(mine[j++]);
    if (j < mine.length && mine[j].t <= k.t + EPS_T) continue;
    out.push(k);
  }
  while (j < mine.length) out.push(mine[j++]);
  return out;
}

const sameEvent = (a: EventKey, b: EventKey): boolean => a.name === b.name && Math.abs(a.t - b.t) <= EPS_T;
/** 時刻の順に並べる。合図は、同じ時刻でも名前が違えば並んでよい。時刻も名前も同じ物は 1 つにする。 */
export const tidyEvents = (list: readonly EventKey[]): EventKey[] => list.filter((e, i) => !list.some((x, j) => j < i && sameEvent(x, e))).sort((a, b) => a.t - b.t);
/** 2 つの合図の列を 1 つにする。時刻も名前も同じ物は mine が勝つ。 */
export const mergeEvents = (rest: readonly EventKey[], mine: readonly EventKey[]): EventKey[] =>
  [...rest.filter((e) => !mine.some((m) => sameEvent(m, e))), ...mine].sort((a, b) => a.t - b.t);

/** 時刻の順でない・同じ時刻が 2 つある差し替えの列を直す（同じ時刻は後の物。anim.ts の読み方と同じ結果）。直す所が無ければ同じ物。 */
function inOrder<K extends Timed>(keys: readonly K[]): readonly K[] {
  if (keys.every((k, i) => i === 0 || k.t > keys[i - 1].t + EPS_T)) return keys;
  const out: K[] = [];
  for (const k of [...keys].sort((a, b) => a.t - b.t)) {
    if (out.length && k.t <= out[out.length - 1].t + EPS_T) out[out.length - 1] = k; else out.push(k);
  }
  return out;
}

/** 動き → 行。同じスロットの行が 2 本ある動き（組み込みの一部）は、anim.ts の読み方（後の行に物があれば後の行）と同じになるように 1 本へまとめる。 */
export function openRows(a: RigAnimation): Rows {
  const rows: Rows = new Map();
  const put = (at: RowAt, keys: readonly Timed[] | undefined): void => {
    if (!keys || !keys.length) return;
    const id = rowId(at);
    const old = at.kind === 'swap' || at.kind === 'z' ? rows.get(id) : undefined;
    rows.set(id, { at, keys: old ? [...old.keys.filter((k) => k.t < keys[0].t - EPS_T), ...keys] : keys });
  };
  for (const tr of a.tracks) put({ kind: 'bone', bone: tr.bone, prop: tr.prop }, tr.keys);
  for (const st of a.slotTracks ?? []) {
    put({ kind: 'swap', slot: st.slot }, st.tags && inOrder(st.tags));
    put({ kind: 'alpha', slot: st.slot }, st.alpha);
    put({ kind: 'z', slot: st.slot }, st.z);
  }
  if (a.events) {
    const sorted = a.events.every((e, i, l) => i === 0 || e.t >= l[i - 1].t);
    rows.set('!', { at: { kind: 'event' }, keys: sorted ? a.events : [...a.events].sort((x, y) => x.t - y.t) });
  }
  return rows;
}

const sameList = <T>(a: readonly T[], b: readonly T[] | undefined): boolean => !!b && (a === b || (a.length === b.length && a.every((x, i) => x === b[i])));

/** 行 → 動き。空の行は落とす（合図だけは、空でも「合図は無い」と決めた印として残す）。変わっていない行は元の物のまま・何も変わっていなければ a をそのまま返す。 */
export function closeRows(a: RigAnimation, rows: Rows, duration: number = a.duration): RigAnimation {
  // 開いた時と中身が同じなら、元の列を残す（同じスロットの行が 2 本ある動き・合図が時刻の順でない動きは、開くと別の列になる）
  const was = openRows(a);
  const kept = (pick: (at: RowAt) => boolean): boolean => {
    const now = [...rows].filter(([, r]) => pick(r.at) && r.keys.length > 0);
    return now.length === [...was.values()].filter((r) => pick(r.at) && r.keys.length > 0).length && now.every(([id, r]) => sameList(r.keys, was.get(id)?.keys));
  };
  const sameTracks = kept((at) => at.kind === 'bone'), sameSlots = kept((at) => at.kind !== 'bone' && at.kind !== 'event');
  const now = rows.get('!')?.keys as EventKey[] | undefined, events = now && !sameList(now, was.get('!')?.keys) ? now : a.events;
  if (sameTracks && sameSlots && events === a.events && duration === a.duration) return a;
  const out: RigAnimation = { ...a, duration, tracks: sameTracks ? a.tracks : boneTracks(a, rows) };
  if (!sameSlots) { const slots = slotRows(a, rows); if (slots.length) out.slotTracks = slots; else delete out.slotTracks; }
  if (events) out.events = events;
  return out;
}
function boneTracks(a: RigAnimation, rows: Rows): BoneTrack[] {
  const old = new Map<string, BoneTrack>(a.tracks.map((tr) => [`${tr.bone}|${tr.prop}`, tr])), out: BoneTrack[] = [];
  for (const [id, { at, keys }] of rows) if (at.kind === 'bone' && keys.length) {
    const tr = old.get(id);
    out.push(tr && tr.keys === keys ? tr : { bone: at.bone, prop: at.prop, keys: keys as Key[] });
  }
  return out;
}
function slotRows(a: RigAnimation, rows: Rows): SlotTrack[] {
  const old = new Map((a.slotTracks ?? []).map((st) => [st.slot, st] as const));
  const parts = new Map<string, { swap?: SwapKey[]; alpha?: Key[]; z?: ZKey[] }>();
  for (const { at, keys } of rows.values()) if (at.kind !== 'bone' && at.kind !== 'event' && keys.length) {
    const p = parts.get(at.slot) ?? {};
    parts.set(at.slot, at.kind === 'swap' ? { ...p, swap: keys as SwapKey[] } : at.kind === 'alpha' ? { ...p, alpha: keys as Key[] } : { ...p, z: keys as ZKey[] });
  }
  const have = (x: readonly unknown[] | undefined): readonly unknown[] | undefined => (x && x.length ? x : undefined);
  return [...parts].map(([slot, p]): SlotTrack => {
    const st = old.get(slot);
    if (st && have(st.tags) === p.swap && have(st.alpha) === p.alpha && have(st.z) === p.z) return st;
    return { slot, ...(p.alpha ? { alpha: p.alpha } : {}), ...(p.swap ? { tags: p.swap } : {}), ...(p.z ? { z: p.z } : {}) };
  });
}

// ---- 透明度の行を、骨の行と同じ決まりで扱う --------------------------------------------------------

const STAND_IN: { readonly bone: string; readonly prop: BoneProp } = { bone: 'hip', prop: 'rot' };
/** 補間する 1 行を、骨 1 本に見立てた仮の動き。motion-edit.ts の関数へそのまま通す（決まりを 2 つ作らないため）。extra = 吸着させたい時刻。 */
export function asBone(a: RigAnimation, keys: readonly Key[], extra: readonly number[] = []): RigAnimation {
  const tracks: BoneTrack[] = [];
  if (keys.length) tracks.push({ ...STAND_IN, keys: keys as Key[] });
  if (extra.length) tracks.push({ bone: 'chest', prop: 'rot', keys: extra.map((t) => ({ t, v: 0 })) });
  return { ...a, tracks, slotTracks: [] };
}
export const boneRef = (t: number): { bone: string; prop: BoneProp; t: number } => ({ ...STAND_IN, t });
export const fromBone = (m: RigAnimation): Key[] => m.tracks.find((tr) => tr.bone === STAND_IN.bone)?.keys ?? [];
/** 仮の動きの時刻 t に v を打つ（setKeysAt の決まり: 同じ時刻は上書き・変わり方は直前のキーの物・繰り返しの両端は 1 組）。 */
export const writeAt = (a: RigAnimation, keys: readonly Key[], t: number, v: number): Key[] =>
  fromBone(setKeysAt(asBone(a, keys, [t]), t, { bones: { [STAND_IN.bone]: { ...REST_BONE, rot: v } }, slots: {} }, [STAND_IN.bone]));

/** 繰り返す動きの継ぎ目（0 と長さ）に v を打つ。打つと 1 行の上限を超える時（超えた動きは、保存しても開けない）は、キーを足さずに、最初と最後のキーの値を v にそろえる。 */
export function writeSeam(a: RigAnimation, keys: readonly Key[], v: number): readonly Key[] {
  const next = writeAt(a, keys, 0, v);
  return next.length <= MOTION_MAX_KEYS ? next : keys.map((k, i) => (i === 0 || i === keys.length - 1 ? { ...k, v } : k));
}
/** 繰り返す動きの行で、最初と最後の値が違ってしまった時だけ、継ぎ目（0 と長さ）に v を打って閉じる（moveKeys・setKeysAt と同じ直し方）。 */
export function closeSeam(a: RigAnimation, keys: readonly Key[], v: number): readonly Key[] {
  if (!a.loop || keys.length < 2 || Math.abs(keys[0].v - keys[keys.length - 1].v) <= 1e-6) return keys;
  return writeSeam(a, keys, v);
}

// ---- 指し方（AnyRef）と行のキー --------------------------------------------------------------------

/** 行の中のキー 1 つの指し方。list = そのキーが入っている列（合図の番号を数える）。 */
export function refOf(at: RowAt, k: Timed, list: readonly Timed[]): AnyRef {
  if (at.kind === 'bone') return { kind: 'bone', bone: at.bone, prop: at.prop, t: k.t };
  if (at.kind !== 'event') return { kind: at.kind, slot: at.slot, t: k.t };
  const { name } = k as EventKey;
  let n = 0;
  for (const e of list as readonly EventKey[]) { if (e === k) break; if (e.name === name && Math.abs(e.t - k.t) <= EPS_T) n++; }
  return { kind: 'event', name, t: k.t, n };
}
/** 時刻の順の合図の中で、ref の指す物の番号（同じ時刻・同じ名前が並ぶ時は n 番目）。無ければ -1。 */
export function eventIndex(list: readonly EventKey[], ref: { readonly name: string; readonly t: number; readonly n: number }): number {
  let n = 0;
  for (let i = 0; i < list.length; i++) if (list[i].name === ref.name && Math.abs(list[i].t - ref.t) <= EPS_T && n++ === ref.n) return i;
  return -1;
}
/** 行の中の、ref の指すキーの番号。無ければ -1。 */
export const findKey = (row: Row, ref: AnyRef): number => (ref.kind === 'event' ? eventIndex(row.keys as readonly EventKey[], ref) : indexAt(row.keys, ref.t));

/** 2 つの場所が同じ行か（rowId を作って比べるのと同じ。字を組み立てない分だけ速い）。 */
const sameRow = (x: RowAt, y: RowAt): boolean => (x.kind === 'bone' ? y.kind === 'bone' && x.bone === y.bone && x.prop === y.prop : x.kind === y.kind && (x.kind === 'event' || x.slot === (y as { slot: string }).slot));

export interface Hit { readonly id: string; readonly row: Row; readonly i: number }
/** refs のうち、本当にあるキー（入力の順）。選びはたいてい行ごとに並んでいるので、行が変わった時だけ引き直す（引いている間、毎コマ呼ばれる）。 */
export function hitsOf(rows: Rows, refs: readonly AnyRef[]): Hit[] {
  const out: Hit[] = [];
  let last: AnyRef | null = null, id = '', row: Row | undefined;
  for (const r of refs) {
    if (!last || !sameRow(last, r)) { id = rowId(r); row = rows.get(id); }
    last = r;
    const i = row ? findKey(row, r) : -1;
    if (row && i >= 0) out.push({ id, row, i });
  }
  return out;
}
