// キーのコピーと貼り付け。契約は docs/assetmaker/pro-contract.md §3・型は pose-types.ts の KeyClip。DOM を触らない・引数を書き換えない。
import { boneDef, isSlotKey } from './family.ts';
import { EVENT_MAX } from './event-keys.ts';
import { closeRows, closeSeam, EPS_T, hitsOf, indexAt, isEnd, isSmooth, isStart, mergeEvents, mergeKeys, openRows, refOf, rowId, tidyEvents, tidyTime, writeSeam } from './key-rows.ts';
import type { EventKey, RowAt, Timed, ZKey } from './key-rows.ts';
import { flipKeys, mirrorBone, mirrorSlot, viewOf } from './motion-turn.ts';
import { MOTION_MAX_KEYS, snapMotionTime } from './motion-edit.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import type { AnyRef, KeyClip } from './pose-types.ts';
import type { Key, RigAnimation, RigFamily, SwapKey } from './types.ts';

/** 選んだキーの控え（時刻は、いちばん早いキーを 0 とした秒）。指すキーが 1 つも無ければ null。 */
export function copyRefs(a: RigAnimation, refs: readonly AnyRef[]): KeyClip | null {
  const rows = openRows(a), picked = new Map<string, Set<number>>();
  for (const { id, i } of hitsOf(rows, refs)) { const s = picked.get(id); if (s) s.add(i); else picked.set(id, new Set([i])); }
  if (!picked.size) return null;
  const list = [...rows].filter(([id]) => picked.has(id)).map(([id, { at, keys }]) => ({ at, keys: keys.filter((_, i) => picked.get(id)!.has(i)) }));
  const t0 = Math.min(...list.map((r) => r.keys[0].t)), t1 = Math.max(...list.map((r) => r.keys[r.keys.length - 1].t));
  const clip = { version: 1 as const, family: a.family, view: viewOf(a), span: tidyTime(t1 - t0), bones: [] as KeyClip['bones'][number][], swap: [] as KeyClip['swap'][number][], alpha: [] as KeyClip['alpha'][number][], z: [] as KeyClip['z'][number][], events: [] as EventKey[] };
  for (const { at, keys: from } of list) {
    const keys: readonly Timed[] = from.map((k) => ({ ...k, t: tidyTime(k.t - t0) }));
    if (at.kind === 'bone') clip.bones.push({ bone: at.bone, prop: at.prop, keys: keys as Key[] });
    else if (at.kind === 'event') clip.events = keys as EventKey[];
    else if (at.kind === 'swap') clip.swap.push({ slot: at.slot, keys: keys as SwapKey[] });
    else if (at.kind === 'alpha') clip.alpha.push({ slot: at.slot, keys: keys as Key[] });
    else clip.z.push({ slot: at.slot, keys: keys as ZKey[] });
  }
  return clip;
}

/** 控えを行の並びにする（mirror = 左右を入れ替える。決まりは、コピーした動きの向きの物）。知らない骨・スロットは落とす。 */
function clipRows(clip: KeyClip, mirror: boolean): { at: RowAt; keys: readonly Timed[] }[] {
  const out: { at: RowAt; keys: readonly Timed[] }[] = [];
  for (const { bone, prop, keys } of clip.bones) {
    if (!boneDef(bone)) continue;
    const m = mirror ? mirrorBone(bone, prop, clip.view) : { bone, flip: false };
    out.push({ at: { kind: 'bone', bone: m.bone, prop }, keys: m.flip ? flipKeys(keys) : keys });
  }
  for (const kind of ['swap', 'alpha', 'z'] as const) for (const { slot, keys } of clip[kind]) {
    if (isSlotKey(slot)) out.push({ at: { kind, slot: mirror ? mirrorSlot(slot) : slot }, keys });
  }
  if (clip.events.length) out.push({ at: { kind: 'event' }, keys: clip.events });
  return out.filter((r) => r.keys.length > 0);
}

const FAMILY_NAME: Readonly<Record<RigFamily, string>> = { humanoid: '人型', quadruped: '四足' };

/**
 * 控えを、時刻 at（吸着する）から貼る。同じ時刻のキーは上書き。返す refs は、貼ったキーだけ（継ぎ目をそろえるために足した相方は入れない）。
 * 長さをはみ出す分は、1 回きりの動きなら長さを伸ばし（20 秒まで）、繰り返す動きなら落とす。落とした数（1 行・合図の上限で入らない分も）= dropped。
 * 繰り返す動きの 0 か長さに骨と透明度のキーを貼ったら、両端を同じ値にする（両方に貼ったら頭が勝つ）。差し替え・描く順・合図は、長さの時刻に来たら 0 に置く。
 * 文字列 = 貼れない理由。
 */
export function pasteClip(a: RigAnimation, clip: KeyClip, at: number, o: { mirror?: boolean } = {}): { anim: RigAnimation; refs: AnyRef[]; dropped: number } | string {
  if (clip.family !== a.family) return `コピーしたキーは「${FAMILY_NAME[clip.family] ?? clip.family}」の動きの物なので、「${FAMILY_NAME[a.family]}」のこの動きには貼れません。「${FAMILY_NAME[clip.family] ?? clip.family}」の動きを開いて貼ってください。`;
  const items = clipRows(clip, o.mirror === true);
  if (!items.length) return 'コピーしたキーがありません。キーを選んでコピーしてから、貼り付けてください。';
  const from = snapMotionTime(a, at);
  const dur = a.loop ? a.duration : Math.max(a.duration, Math.min(MOTION_MAX_SECONDS, tidyTime(from + clip.span)));
  const host: RigAnimation = dur === a.duration ? a : { ...a, duration: dur };
  const rows = openRows(host), refs: AnyRef[] = [];
  let dropped = 0;
  for (const { at: row, keys } of items) {
    const id = rowId(row), old = rows.get(id)?.keys ?? [];
    const mine: Timed[] = [], late: Timed[] = [];
    for (const k of keys) {
      const t = tidyTime(from + k.t);
      if (t > dur + EPS_T) dropped++;
      else if (!isEnd(t, dur)) mine.push({ ...k, t: isStart(t) ? 0 : t });
      else late.push({ ...k, t: a.loop && !isSmooth(row) ? 0 : dur }); // 長さちょうど
    }
    if (row.kind === 'event') {
      const list = [...mine, ...late] as EventKey[], had = old as readonly EventKey[];
      const fresh = tidyEvents(list);
      const isNew = (e: EventKey): boolean => !had.some((x) => x.name === e.name && Math.abs(x.t - e.t) <= EPS_T);
      let room = EVENT_MAX - had.length;
      const kept = fresh.filter((e) => !isNew(e) || room-- > 0);
      dropped += list.length - kept.length;
      const all = mergeEvents(had, kept);
      rows.set(id, { at: row, keys: all });
      for (const e of all) if (kept.includes(e)) refs.push(refOf(row, e, all));
      continue;
    }
    if (late.length) { if (a.loop && !isSmooth(row)) { if (isStart(mine[0]?.t ?? dur)) dropped++; else mine.unshift(late[0]); } else mine.push(late[0]); }
    let room = MOTION_MAX_KEYS - (a.loop && isSmooth(row) ? 2 : 0) - old.length;
    const kept = mine.filter((k) => indexAt(old, k.t) >= 0 || room-- > 0);
    dropped += mine.length - kept.length;
    if (!kept.length) continue;
    const merged = mergeKeys(old, kept);
    if (!isSmooth(row)) { rows.set(id, { at: row, keys: merged }); for (const k of kept) refs.push(refOf(row, k, merged)); continue; }
    const first = kept[0] as Key, last = kept[kept.length - 1] as Key;
    let next: readonly Key[] = merged as Key[], own = kept as Key[];
    if (a.loop && (first.t === 0 || last.t === dur)) {
      // 継ぎ目に貼った: 両端を同じ値に（頭に貼った物が勝つ）
      if (first.t === 0 && last.t === dur && Math.abs(first.v - last.v) > 1e-6) { dropped++; own = own.slice(0, -1); }
      next = writeSeam(host, next, first.t === 0 ? first.v : last.v);
    } else next = closeSeam(host, next, ((old[0] ?? first) as Key).v);
    rows.set(id, { at: row, keys: next });
    for (const k of own) refs.push(refOf(row, k, next));
  }
  return { anim: closeRows(host, rows), refs, dropped };
}
