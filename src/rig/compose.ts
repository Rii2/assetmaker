// 動きの重ね合わせ（歩きながら手を振る・話しながら歩く）と、繰り返す動きを長く並べる計算。契約は docs/assetmaker/pro-contract.md §3・型は pose-types.ts。
// DOM を触らない・引数を書き換えない。覆わない骨とスロットの行は、元と同じ物のまま（オブジェクトの同一まで）。
// 覆う行は、[0, 始まり) 元の動き・なじませる間・重ねた間・なじませる間・[終わり, 長さ] 元の動き、をつないで作る。混ざらない所は元のキーのまま。
import { EVENT_MAX } from './event-keys.ts';
import { familyOf, isFaceControl } from './family.ts';
import { closeRows, EPS_T, fixKeys, fixOf, isEnd, isSmooth, isStart, mergeEvents, openRows, restOf, shiftKeys, tidyEvents, tidyTime } from './key-rows.ts';
import type { EventKey, RowAt, Timed, ZKey } from './key-rows.ts';
import { mixKeys, tileKeys } from './key-mix.ts';
import type { Blend } from './key-mix.ts';
import { capKeys, capped, dropHolds, joinKeys, layStates, sameWant, sliceKeys, stateAt, SWAP_HELD, takeStates, Z_HELD } from './key-split.ts';
import type { Held } from './key-split.ts';
import { MOTION_MAX_KEYS, setDuration } from './motion-edit.ts';
import { COMPOSE_DEFAULT, MOTION_MAX_SECONDS } from './pose-types.ts';
import type { ComposeMask, ComposeOptions } from './pose-types.ts';
import { HUMANOID_SLOTS } from './types.ts';
import type { Key, RigAnimation, RigFamily, SwapKey } from './types.ts';

// ---- 体のどこに重ねるか ---------------------------------------------------------------------------

/** 骨 top と、その先の骨の全部か。 */
function under(top: string, id: string, parent: (id: string) => string | null): boolean {
  for (let b: string | null = id; b; b = parent(b)) if (b === top) return true;
  return false;
}
const masks = new Map<string, ReadonlySet<string>>();
/**
 * 覆う骨（顔のつまみも入る）。upper = 胸から先の全部・lower = それ以外（足もと・腰・脚・スカート・しっぽ）で、2 つを合わせると全部になる。
 * head = 首から先（髪・耳も）・face = 顔のつまみと目・まゆ・mouth = 口と下あご・sway = 揺れ物の全部。四足の腕は前脚。
 */
export function maskBones(m: ComposeMask, f: RigFamily): ReadonlySet<string> {
  const hit = masks.get(`${f}|${m}`);
  if (hit) return hit;
  const defs = familyOf(f).bones, parents = new Map(defs.map((b) => [b.id, b.parent] as const));
  const parent = (id: string): string | null => parents.get(id) ?? null;
  const ids = [...defs.map((b) => b.id), 'faceTurn', 'gaze', 'lidL', 'lidR'];
  const inHead = (id: string): boolean => isFaceControl(id) || under('neck', id, parent), inUpper = (id: string): boolean => inHead(id) || under('chest', id, parent);
  const pick: Readonly<Record<ComposeMask, (id: string) => boolean>> = {
    all: () => true, upper: inUpper, lower: (id) => !inUpper(id), head: inHead,
    arms: (id) => /^(arm|hand)/.test(id), armL: (id) => /^(arm|hand).*L$/.test(id), armR: (id) => /^(arm|hand).*R$/.test(id),
    face: (id) => isFaceControl(id) || /^(eye|brow)[LR]$/.test(id), mouth: (id) => id === 'mouth' || id === 'jaw', sway: (id) => defs.some((b) => b.id === id && b.sway),
  };
  const out = new Set(ids.filter(pick[m] ?? (() => false)));
  masks.set(`${f}|${m}`, out);
  return out;
}
/** 覆うスロット（覆う骨に付くスロット。face には「顔」の絵も入る）。自分で足したパーツの行（@名前）は、付く骨が動きからは分からないので「全部」の時だけ重なる。 */
export function maskSlots(m: ComposeMask): ReadonlySet<string> {
  const bones = maskBones(m, 'humanoid');
  return new Set(HUMANOID_SLOTS.filter((s) => bones.has(s.bone) || (m === 'face' && s.id === 'face')).map((s) => s.id));
}

// ---- 1 行ずつ重ねる -------------------------------------------------------------------------------

/** 重ねる間の決まり。s〜e = 重ねる間・len = 重ねる動きの 1 周・fade = 入りと終わりのなじみ（秒）・joint = 繰り返しの継ぎ目のなじみ。 */
interface Span { readonly dur: number; readonly loop: boolean; readonly s: number; readonly e: number; readonly len: number; readonly fade: number; readonly joint: number; readonly amount: number; readonly add: boolean }

/** 間引きの許し（契約 §3: 角度 0.25 度・位置 0.002・倍率 0.004）。 */
const tolOf = (at: RowAt): number => (at.kind === 'bone' && at.prop === 'rot' ? 0.25 : restOf(at) === 1 ? 0.004 : 0.002);

/** 補間する 1 行（無い行は undefined）。重ねても変わらない行は、渡された base をそのまま返す。 */
function layKeys(at: RowAt, base: readonly Key[] | undefined, over: readonly Key[] | undefined, n: Span): readonly Key[] | undefined {
  const rest = restOf(at), m: Blend = { add: n.add, scale: rest === 1, tol: tolOf(at), fix: fixOf(at) };
  if (!over && (n.add || !base)) return base;
  if (n.add && over && over.every((k) => k.v === rest)) return base;
  const b = base ?? [{ t: 0, v: rest }], o = over ? tileKeys(m, over, n.len, n.s, n.e, n.joint) : [{ t: n.s, v: rest }];
  const { s, e, fade: f, amount: w } = n;
  const parts = [
    sliceKeys(b, 0, s), mixKeys(m, b, o, s, s + f, 0, w), mixKeys(m, b, o, s + f, e - f, w, w), mixKeys(m, b, o, e - f, e, w, 0), sliceKeys(b, e, n.dur),
  ].filter((p) => p.length > 0);
  let out = parts.reduce((x, y) => joinKeys(x, y));
  // 繰り返す動きの継ぎ目: なじませないで重ねると、長さの時刻（= 0 と同じ所）の値が 0 と違う。そこで跳ばす
  if (n.loop && Math.abs(out[0].v - out[out.length - 1].v) > 1e-6) out = joinKeys(out, [{ t: n.dur, v: out[0].v }]);
  const own: Timed[] = [...b];
  for (let i = 0; over && s + i * n.len < e - EPS_T; i++) for (const k of over) own.push({ t: s + i * n.len + k.t });
  out = dropHolds(out, own.sort((x, y) => x.t - y.t));
  if (out.every((k) => k.v === rest)) return undefined;
  return fixKeys(at, capKeys(out, n.dur));
}

/** 補間しない 1 行（絵の差し替え・描く順）。効きが半分より小さい時は、元の動きのまま。 */
function layHeld<K extends Timed>(base: readonly K[] | undefined, over: readonly K[] | undefined, n: Span, held: Held<K>, both: (b: K | null, o: K | null, t: number) => K): readonly K[] | undefined {
  if (n.amount < 0.5 || (!over && (n.add || !base))) return base;
  const b = base ?? [], { s, e } = n;
  const cycles: { from: number; keys: readonly K[] }[] = [];
  for (let i = 0; s + i * n.len < e - EPS_T; i++) {
    const from = s + i * n.len;
    cycles.push({ from, keys: shiftKeys(takeStates(over ?? [], 0, Math.min(n.len, e - from)), from) });
  }
  let mid = layStates(cycles, held);
  if (n.add) {
    // 足す: 重ねる動きが何も指していない間は、元の動きのまま
    const inner = takeStates(b, s, e), o = mid;
    const times = [s, ...inner.map((k) => k.t), ...o.map((k) => k.t)].sort((x, y) => x - y).filter((t, i, l) => i === 0 || t > l[i - 1] + EPS_T);
    mid = times.map((t) => both(stateAt(inner, t), stateAt(o, t), t));
    mid = mid.filter((k, i) => !held.same(i ? mid[i - 1] : null, k));
  }
  const parts = [{ from: 0, keys: s > EPS_T ? takeStates(b, 0, s) : [] }, { from: s, keys: mid }];
  // 元へ戻る: 間の後ろが残っている時と、1 回きりの動きの最後のコマ（骨も、なじませて元へ戻っている）
  if (e < n.dur - EPS_T) parts.push({ from: e, keys: [...takeStates(b, e, n.dur), ...b.filter((k) => isEnd(k.t, n.dur))] });
  else if (!n.loop && n.fade > 0) parts.push({ from: n.dur, keys: takeStates(b, n.dur, n.dur) });
  const out = layStates(parts, held);
  return out.some((k) => !held.same(k, null)) ? capped(out) : undefined;
}

const cleanOptions = (o: Partial<ComposeOptions>): ComposeOptions => {
  const num = (v: number | undefined, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d), D = COMPOSE_DEFAULT;
  return { mask: o.mask ?? D.mask, mode: o.mode ?? D.mode, repeat: o.repeat ?? D.repeat, start: num(o.start, D.start, 0, Infinity), amount: num(o.amount, D.amount, 0, 1), fade: num(o.fade, D.fade, 0, Infinity) };
};

/**
 * base に over を重ねる。長さ・繰り返し・名前は base のまま。重ねる間 = start から、over の 1 周ぶん（repeat なら base の終わりまで、over を繰り返す）。
 * replace = 覆う骨とスロットを、その間だけ over の物にする（over に無い骨は基準の姿勢）・add = 角度と位置は足し算、倍率と透明度は掛け算。
 * 間の両端は fade 秒でなじませる。ただし、繰り返す動きの全体に、ちょうど整数回で収まる繰り返す動きを重ねる時は、継ぎ目がつながっているのでなじませない。
 * 絵の差し替えと描く順は混ぜられないので、amount が 0.5 以上なら間の両端で切り替える。over の合図（events）は、その間の分を足す。
 * 骨格の型が違う・重ねる間が無い・amount が 0 の時は、base をそのまま返す。
 */
export function composeMotion(base: RigAnimation, over: RigAnimation, o: Partial<ComposeOptions> = {}): RigAnimation {
  const { mask, mode, start: s, amount, fade, repeat } = cleanOptions(o), dur = base.duration, len = over.duration;
  if (over.family !== base.family || !(amount > 0) || !(len > EPS_T) || !(dur - s > EPS_T)) return base;
  const e = repeat || s + len > dur - EPS_T ? dur : tidyTime(s + len);
  const seamless = base.loop && over.loop && s <= EPS_T && e === dur && Math.abs(dur - Math.round(dur / len) * len) <= EPS_T;
  const f = seamless ? 0 : Math.min(fade, (e - s) / 2);
  const n: Span = { dur, loop: base.loop, s, e, len, fade: f > 1e-4 ? f : 0, joint: fade, amount, add: mode === 'add' };
  const bones = maskBones(mask, base.family), slots = maskSlots(mask);
  const covers = (at: RowAt): boolean => (at.kind === 'bone' ? bones.has(at.bone) : at.kind !== 'event' && (slots.has(at.slot) || (mask === 'all' && at.slot[0] === '@')));
  const rows = openRows(base), top = openRows(over);
  for (const [id, { at }] of new Map([...rows, ...top])) {
    if (!covers(at)) continue;
    const b = rows.get(id)?.keys, v = top.get(id)?.keys;
    let keys: readonly Timed[] | undefined;
    if (isSmooth(at)) keys = layKeys(at, b as readonly Key[] | undefined, v as readonly Key[] | undefined, n);
    else if (at.kind === 'swap') keys = layHeld(b as readonly SwapKey[] | undefined, v as readonly SwapKey[] | undefined, n, SWAP_HELD, (x, y, t) => (y && !sameWant(y, null) ? { ...y, t } : x ? { ...x, t } : SWAP_HELD.blank(t)));
    else keys = layHeld(b as readonly ZKey[] | undefined, v as readonly ZKey[] | undefined, n, Z_HELD, (x, y, t) => ({ t, z: (x?.z ?? 0) + (y?.z ?? 0) }));
    if (keys) rows.set(id, { at, keys }); else rows.delete(id);
  }
  const added = overEvents(over.events ?? [], over.loop, n);
  if (added.length) rows.set('!', { at: { kind: 'event' }, keys: mergeEvents(base.events ?? [], added.slice(0, Math.max(0, EVENT_MAX - (base.events?.length ?? 0)))) });
  return closeRows(base, rows);
}

/** 重ねる間に入る over の合図（1 回きりの動きの、終わりちょうどの合図も入れる）。 */
function overEvents(events: readonly EventKey[], loop: boolean, n: Span): EventKey[] {
  const out: EventKey[] = [];
  for (let i = 0; events.length && n.s + i * n.len < n.e - EPS_T; i++) for (const ev of events) {
    const t = tidyTime(n.s + i * n.len + (loop && isEnd(ev.t, n.len) ? 0 : ev.t));
    if (t < n.e - EPS_T || (isEnd(t, n.e) && !loop && !(n.loop && isEnd(t, n.dur)))) out.push({ ...ev, t: Math.min(t, n.dur) });
  }
  return tidyEvents(out);
}

// ---- 長く並べる ----------------------------------------------------------------------------------

/**
 * 動きを duration 以上の長さにする。繰り返す動きは、1 周ぶんのキーを輪のまま並べる（回数は切り上げ。20 秒・1 行のキー・合図の上限に入る周まで）:
 * どの時刻の姿勢も、元の動きの同じ位相の姿勢と同じ。1 回きりの動きは、終わりの姿勢のまま伸ばす。元の方が長い・同じ・並べられない時は、そのまま返す。
 */
export function extendMotion(a: RigAnimation, duration: number): RigAnimation {
  const len = a.duration;
  if (!(len > EPS_T) || !(duration > len + EPS_T)) return a;
  if (!a.loop) return setDuration(a, Math.min(MOTION_MAX_SECONDS, duration), 'trim');
  const rows = openRows(a);
  let n = Math.min(Math.ceil(duration / len - 1e-9), Math.floor(MOTION_MAX_SECONDS / len + 1e-9));
  for (const { at, keys } of rows.values()) {
    if (at.kind === 'event') n = Math.min(n, Math.floor(EVENT_MAX / Math.max(1, keys.length)));
    else if (keys.length > 1) n = Math.min(n, Math.floor((MOTION_MAX_KEYS - 1) / (keys.length + (isStart(keys[0].t) && isEnd(keys[keys.length - 1].t, len) ? -1 : 1))));
  }
  if (n < 2) return a;
  const total = tidyTime(n * len);
  const cycles = Array.from({ length: n }, (_, i) => i * len);
  for (const [id, { at, keys }] of rows) rows.set(id, { at, keys: repeated(at, keys, cycles, len, total) });
  return closeRows(a, rows, total);
}

/**
 * 声や演技を付ける時の伸ばし方: 動きを、必ず seconds（20 秒まで）以上の長さにする。輪のまま並べて足りる時は extendMotion と同じ。
 * 輪が 20 秒（か、キー・合図の上限）に収まらず足りない時は、最後の 1 周を seconds で切って、繰り返しを切る。
 */
export function stretchMotion(a: RigAnimation, seconds: number): RigAnimation {
  const long = extendMotion(a, seconds), want = tidyTime(Math.min(MOTION_MAX_SECONDS, seconds)), len = a.duration;
  if (!(len > EPS_T) || !(want > long.duration + EPS_T)) return long;
  const n = Math.ceil(want / len - 1e-9), cycles = Array.from({ length: n }, (_, i) => i * len), rows = openRows(a);
  for (const [id, { at, keys }] of rows) rows.set(id, { at, keys: cutRow(at, repeated(at, keys, cycles, len, tidyTime(n * len)), want) });
  return { ...closeRows(a, rows, want), loop: false };
}
/** 口の行か（口・下あごの骨と、そこに付く絵の行の全部）。 */
export const isMouthRow = (r: { readonly bone: string } | { readonly slot: string } | { readonly kind: 'event' }, f: RigFamily): boolean => ('bone' in r ? maskBones('mouth', f).has(r.bone) : 'slot' in r && maskSlots('mouth').has(r.slot));

/** 音の在る動きの長さを変える: 体は伸び縮みさせて、口は元の時刻のまま（音の時刻は変わらないので。短くする時だけ、端で切る）。 */
export function resizeUnderSound(a: RigAnimation, seconds: number): RigAnimation {
  const body = setDuration(a, seconds, 'scale'), held = setDuration(a, seconds, 'trim');
  return {
    ...body, tracks: body.tracks.map((tr) => (isMouthRow(tr, a.family) ? held.tracks.find((x) => x.bone === tr.bone && x.prop === tr.prop) ?? tr : tr)),
    ...(body.slotTracks ? { slotTracks: body.slotTracks.map((st, i) => (isMouthRow(st, a.family) ? held.slotTracks![i] : st)) } : {}),
  };
}

/** 1 行を、時刻 to までで切る（補間する行は、切り口まで元の形のまま）。 */
function cutRow(at: RowAt, keys: readonly Timed[], to: number): readonly Timed[] {
  if (at.kind === 'event') return keys.filter((k) => k.t <= to + EPS_T).slice(0, EVENT_MAX).map((k) => (k.t > to ? { ...k, t: to } : k));
  if (isSmooth(at)) return keys.length < 2 ? keys : fixKeys(at, capKeys(dropHolds(sliceKeys(keys as readonly Key[], 0, to), keys), to));
  return capped(keys.filter((k) => k.t < to - EPS_T));
}

function repeated(at: RowAt, keys: readonly Timed[], cycles: readonly number[], len: number, total: number): readonly Timed[] {
  if (at.kind === 'event') return tidyEvents(cycles.flatMap((from) => shiftKeys((keys as readonly EventKey[]).map((k) => (isEnd(k.t, len) ? { ...k, t: 0 } : k)), from, total)));
  if (isSmooth(at)) {
    if (keys.length < 2) return keys;
    const one = sliceKeys(keys as readonly Key[], 0, len), own = cycles.flatMap((from) => shiftKeys(keys, from, total));
    return dropHolds(cycles.map((from) => shiftKeys(one, from, total)).reduce((x, y) => joinKeys(x, y)), own);
  }
  const lay = <K extends Timed>(held: Held<K>): K[] => layStates(cycles.map((from) => ({ from, keys: shiftKeys(takeStates(keys as readonly K[], 0, len), from, total) })), held);
  return at.kind === 'swap' ? lay(SWAP_HELD) : lay(Z_HELD);
}
