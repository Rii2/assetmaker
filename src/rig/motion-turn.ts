// 動きを丸ごと写す: 左右の入れ替え（mirrorMotion）と、始まりの時刻の回し（shiftMotion）。契約は docs/assetmaker/pro-contract.md §3。
// DOM を触らない・引数を書き換えない。左右の決まり（どの骨が入れ替わり、どの値の符号が変わるか）は pose-edit.ts の mirrorPose から取る。
import { slotDef } from './family.ts';
import { closeRows, EPS_T, fixKeys, isEnd, isSmooth, isStart, openRows, shiftKeys, tidyTime } from './key-rows.ts';
import type { EventKey, RowAt, Timed, ZKey } from './key-rows.ts';
import { capKeys, capped, dropHolds, joinKeys, layStates, sliceKeys, SWAP_HELD, takeStates, Z_HELD } from './key-split.ts';
import type { Held } from './key-split.ts';
import { mirrorPose } from './pose-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { BoneProp, Key, RigAnimation, RigView, SwapKey } from './types.ts';

// ---- 左右の入れ替え ------------------------------------------------------------------------------

/** 左右の決まりを選ぶ向き。正面と斜めの両方で使える動きは、正面。 */
export const viewOf = (a: Pick<RigAnimation, 'views'>): RigView => (['front', 'side', 'quarter'] as const).find((v) => a.views.includes(v)) ?? 'front';

const sides = new Map<string, { readonly bone: string; readonly flip: boolean }>();
/** 骨の 1 行の、入れ替えた後の骨と、値の符号を変えるか。横向き（L = 奥・R = 手前）は、入れ替えるだけ。 */
export function mirrorBone(bone: string, prop: BoneProp, view: RigView): { readonly bone: string; readonly flip: boolean } {
  const id = `${view}|${bone}|${prop}`;
  let hit = sides.get(id);
  if (!hit) {
    // 全部の値が 1 の骨を 1 本だけ写してみて、行き先と符号を読む
    const [to, b] = Object.entries(mirrorPose({ bones: { [bone]: { rot: 1, tx: 1, ty: 1, sx: 1, sy: 1 } }, slots: {} }, view === 'side' ? 'front' : view).bones)[0];
    hit = { bone: to, flip: view !== 'side' && b[prop] < 0 };
    sides.set(id, hit);
  }
  return hit;
}
/** スロットの左右の相手（対の無い物・自分で足したパーツは、そのまま）。 */
export const mirrorSlot = (slot: string): string => slotDef(null, slot)?.pair ?? slot;
export const flipKeys = (keys: readonly Key[]): Key[] => keys.map((k) => ({ ...k, v: k.v === 0 ? 0 : -k.v }));

/** 動きの左右を入れ替える（骨とスロットの L と R・角度と横の位置の向き）。2 回で元に戻る。口の形・印・合図は変えない。 */
export function mirrorMotion(a: RigAnimation): RigAnimation {
  const view = viewOf(a);
  const tracks = a.tracks.map((tr) => {
    const m = mirrorBone(tr.bone, tr.prop, view);
    return m.flip || m.bone !== tr.bone ? { ...tr, bone: m.bone, keys: m.flip ? flipKeys(tr.keys) : tr.keys } : tr;
  });
  const slots = a.slotTracks?.map((st) => { const slot = mirrorSlot(st.slot); return slot === st.slot ? st : { ...st, slot }; });
  return { ...a, tracks, ...(slots ? { slotTracks: slots } : {}) };
}

// ---- 始まりの時刻の回し ---------------------------------------------------------------------------

/** 繰り返す 1 行を、by 秒だけ後ろへ回す（輪の切れ目が d - by に移る）。 */
function turnKeys(keys: readonly Key[], by: number, d: number): readonly Key[] {
  if (keys.length < 2) return keys;
  const cut = d - by;
  const out = joinKeys(shiftKeys(sliceKeys(keys, cut, d), -cut, d), shiftKeys(sliceKeys(keys, 0, cut), by, d));
  return capKeys(dropHolds(out, keys.flatMap((k) => [{ t: k.t + by }, { t: k.t + by - d }]).sort((x, y) => x.t - y.t)), d);
}
const turnStates = <K extends Timed>(keys: readonly K[], by: number, d: number, held: Held<K>): K[] => capped(layStates(
  [{ from: 0, keys: shiftKeys(takeStates(keys, d - by, d), by - d, d) }, { from: by, keys: shiftKeys(takeStates(keys, 0, d - by), by, d) }], held));

function turnLoop(a: RigAnimation, dt: number): RigAnimation {
  const d = a.duration, by = tidyTime(((dt % d) + d) % d);
  if (by <= EPS_T || d - by <= EPS_T) return a;
  const rows = openRows(a);
  const turned = (at: RowAt, keys: readonly Timed[]): readonly Timed[] => {
    if (isSmooth(at)) return fixKeys(at, turnKeys(keys as readonly Key[], by, d));
    if (at.kind === 'swap') return turnStates(keys as readonly SwapKey[], by, d, SWAP_HELD);
    if (at.kind === 'z') return turnStates(keys as readonly ZKey[], by, d, Z_HELD);
    return (keys as readonly EventKey[]).map((e) => { const t = tidyTime((e.t + by) % d); return { ...e, t: isStart(t) || isEnd(t, d) ? 0 : t }; }).sort((x, y) => x.t - y.t);
  };
  for (const [id, { at, keys }] of rows) rows.set(id, { at, keys: turned(at, keys) });
  return closeRows(a, rows);
}

/** 1 回きりの動きの中身を、1 つのかたまりのままずらす。絵の差し替えと描く順の 0 秒のキーは「始めの見た目」なので残す。 */
function slide(a: RigAnimation, dt: number): RigAnimation {
  const rows = openRows(a), stays = (at: RowAt, t: number): boolean => (at.kind === 'swap' || at.kind === 'z') && isStart(t);
  let lo = -Infinity, hi = Infinity;
  for (const { at, keys } of rows.values()) {
    const min = keys.length && stays(at, keys[0].t) ? KEY_SNAP : 0;
    for (const k of keys) if (!stays(at, k.t)) { lo = Math.max(lo, min - k.t); hi = Math.min(hi, a.duration - k.t); }
  }
  const by = hi < Infinity ? Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), dt)) : 0;
  if (Math.abs(by) <= EPS_T) return a;
  for (const [id, { at, keys }] of rows) rows.set(id, { at, keys: [...keys.filter((k) => stays(at, k.t)), ...shiftKeys(keys.filter((k) => !stays(at, k.t)), by, a.duration)] });
  return closeRows(a, rows);
}

/**
 * 動きの中身を dt 秒だけ後ろへずらす（負なら前へ）。繰り返す動きは輪のまま回す = どの時刻 t の姿勢も、元の t - dt の姿勢（始まりの姿勢が変わる）。
 * 1 回きりの動きは、全部のキーがひとかたまりで動き、先頭か最後のキーが端に当たる所で止まる（長さは変わらない）。
 */
export function shiftMotion(a: RigAnimation, dt: number): RigAnimation {
  if (!Number.isFinite(dt) || !(a.duration > 0)) return a;
  return a.loop ? turnLoop(a, dt) : slide(a, dt);
}
