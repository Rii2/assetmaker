// どの種類のキーもまとめて扱う（タイムラインの操作）: 指し方・動かす・伸び縮み・消す・変わり方。契約は docs/assetmaker/pro-contract.md §3。
// DOM を触らない・引数を書き換えない。どの操作の結果も validateAnimation が空。骨のキーの決まりは motion-edit.ts と同じ:
// 繰り返す動きの 0 と長さのキーは 1 組で、動かない・値はいつも同じ・消すと継ぎ目の値で打ち直す。透明度も同じに扱う。
// 絵の差し替え・描く順・合図には継ぎ目の組が無い（0 秒のキーも動く。長さの時刻へは入らない = 0 と同じ所なので）。
// コピーと貼り付けは key-paste.ts・左右の入れ替えと時刻の回しは motion-turn.ts（ここからも import できる）。
import { boneDef, isSlotKey } from './family.ts';
import {
  asBone, boneRef, closeRows, closeSeam, EPS_T, findKey, fromBone, hitsOf, indexAt, isEnd, isSmooth, isStart, mergeEvents, mergeKeys, openRows, refOf, rowId, tidyTime,
} from './key-rows.ts';
import type { EventKey, Hit, RowAt, Rows, Timed } from './key-rows.ts';
import { deleteKeys, MOTION_MAX_KEYS, setEase } from './motion-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { AnyRef, KeyRef } from './pose-types.ts';
import type { BoneProp, Ease, EaseCurve, Key, RigAnimation } from './types.ts';

export { copyRefs, pasteClip } from './key-paste.ts';
export { mirrorMotion, shiftMotion } from './motion-turn.ts';

// ---- 指し方 -----------------------------------------------------------------------------------

/** 名前の中の区切りの字は逃がす（'%' を先に）。 */
const esc = (name: string): string => name.replaceAll('%', '%25').replaceAll('|', '%7C');
/** esc の逆。esc が作らない形なら null。 */
const unesc = (s: string): string | null => (/%(?!25|7C)/.test(s) ? null : s.replace(/%(25|7C)/g, (_, h) => (h === '25' ? '%' : '|')));

/** キー 1 つの印: 骨 = `骨|種類|時刻`・絵 = `@スロット|種類|時刻`・合図 = `!名前|時刻|番号`（時刻は小数 6 桁・名前の中の | と % は %7C・%25）。 */
export function refId(r: AnyRef): string {
  const t = r.t.toFixed(6);
  if (r.kind === 'bone') return `${esc(r.bone)}|${r.prop}|${t}`;
  return r.kind === 'event' ? `!${esc(r.name)}|${t}|${r.n}` : `@${esc(r.slot)}|${r.kind}|${t}`;
}

const PROPS: readonly string[] = ['rot', 'tx', 'ty', 'sx', 'sy'];
const timeOf = (s: string): number | null => (/^-?\d+\.\d{6}$/.test(s) ? Number(s) : null);
/** 印 → 指し方。知らない骨・種類・形の崩れた物は null。 */
export function parseRef(id: string): AnyRef | null {
  const part = id.split('|');
  if (part.length !== 3) return null;
  const name = unesc(/^[@!]/.test(part[0]) ? part[0].slice(1) : part[0]), t = timeOf(part[0][0] === '!' ? part[1] : part[2]);
  if (!name || t === null) return null;
  if (part[0][0] === '!') return /^\d+$/.test(part[2]) ? { kind: 'event', name, t, n: Number(part[2]) } : null;
  const kind = part[1];
  if (part[0][0] === '@') return (kind === 'swap' || kind === 'alpha' || kind === 'z') && isSlotKey(name) ? { kind, slot: name, t } : null;
  return boneDef(name) && PROPS.includes(kind) ? { kind: 'bone', bone: name, prop: kind as BoneProp, t } : null;
}

/** 動きの全部のキー（骨 → 絵 → 合図・行ごとに時刻の順）。 */
export function listRefs(a: RigAnimation): AnyRef[] {
  const out: AnyRef[] = [];
  for (const { at, keys } of openRows(a).values()) for (const k of keys) out.push(refOf(at, k, keys));
  return out;
}

export function refExists(a: RigAnimation, r: AnyRef): boolean {
  const row = openRows(a).get(rowId(r));
  return !!row && findKey(row, r) >= 0;
}

// ---- 動かす・伸び縮み ----------------------------------------------------------------------------

/** 繰り返す動きの継ぎ目のキー（骨と透明度の 0 と長さ）。1 組なので、時刻は動かさない。 */
const isSeam = (a: RigAnimation, at: RowAt, t: number): boolean => a.loop && isSmooth(at) && (isStart(t) || isEnd(t, a.duration));
/**
 * キーを動かせる時刻の範囲。繰り返す動きの骨と透明度は、継ぎ目のすぐ隣の格子まで。ほかの行は 0 から最後の格子まで。
 * 長さが格子より EPS_T 以内だけ長い時（小数 6 桁に丸めた長さ）、その格子は長さと同じ時刻と見なされるので数えない（そこへ動かすと、継ぎ目のキーに飲まれて消える）。
 */
function reach(a: RigAnimation, at: RowAt): readonly [number, number] {
  if (!a.loop) return [0, a.duration];
  const last = tidyTime((Math.ceil((a.duration - EPS_T) / KEY_SNAP - 1e-9) - 1) * KEY_SNAP);
  return [isSmooth(at) ? KEY_SNAP : 0, Math.max(KEY_SNAP, last)];
}

/** 動かしている途中の 1 行。now = 番号ごとの、動かした後のキー（選んでいない番号は空き）・keys = 直した後の列・done = refs に入れた番号の印。 */
interface Moving { readonly at: RowAt; readonly was: readonly Timed[]; readonly now: (Timed | undefined)[]; keys: readonly Timed[]; done: Uint8Array }
const NONE = new Uint8Array(0);

/** hits のキーの時刻を to で写す。同じ時刻に来たら、動かした方が勝つ。refs は、動かした後の指し方（入力の順・消えた物と重なりは除く）。 */
function retime(a: RigAnimation, rows: Rows, hits: readonly Hit[], to: (t: number) => number): { anim: RigAnimation; refs: AnyRef[] } {
  const next: Rows = new Map(rows), moving = new Map<string, Moving>(), by: Moving[] = [];
  for (const { id, row, i } of hits) {
    let m = by.length && by[by.length - 1].at === row.at ? by[by.length - 1] : moving.get(id);
    if (!m) moving.set(id, (m = { at: row.at, was: row.keys, now: new Array<Timed | undefined>(row.keys.length), keys: row.keys, done: NONE }));
    m.now[i] = row.keys[i];
    by.push(m);
  }
  for (const [id, m] of moving) {
    const { at, was, now } = m, rest: Timed[] = [], mine: Timed[] = [];
    let changed = false;
    for (let i = 0; i < was.length; i++) {
      const k = was[i];
      if (!now[i]) { rest.push(k); continue; }
      const want = isSeam(a, at, k.t) ? k.t : to(k.t), t = want === k.t ? want : Math.min(a.duration, Math.max(0, tidyTime(want)));
      const n = t === k.t ? k : { ...k, t };
      if (n !== k) changed = true;
      now[i] = n;
      if (at.kind !== 'event' && mine.length && n.t <= mine[mine.length - 1].t + EPS_T) mine[mine.length - 1] = n; else mine.push(n);
    }
    if (changed) {
      const merged = at.kind === 'event' ? mergeEvents(rest as EventKey[], mine as EventKey[]) : mergeKeys(rest, mine);
      m.keys = isSmooth(at) ? closeSeam(a, merged as Key[], (was[0] as Key).v) : merged;
      next.set(id, { at, keys: m.keys });
    }
    m.done = new Uint8Array(m.keys.length);
  }
  const refs: AnyRef[] = [];
  hits.forEach(({ i }, x) => {
    const { at, now, keys, done } = by[x], k = now[i]!, j = at.kind === 'event' ? keys.indexOf(k) : indexAt(keys, k.t);
    if (j < 0 || done[j]) return;
    done[j] = 1;
    refs.push(refOf(at, keys[j], keys));
  });
  return { anim: closeRows(a, next), refs };
}

/**
 * 選んだキーを dt 秒ずらす。選びの全部が同じだけ動く（1 つでも端に当たる所で、全体が止まる）。返す dt = 本当に動いた量。
 * 吸着はしない（吸着した dt を渡す。タイムラインの dragDt）。繰り返す動きの骨と透明度の 0 と長さのキーは動かず、ほかだけが動く。何も動かなければ同じ動き。
 */
export function moveRefs(a: RigAnimation, refs: readonly AnyRef[], dt: number): { anim: RigAnimation; refs: AnyRef[]; dt: number } {
  const rows = openRows(a), hits = hitsOf(rows, refs);
  let lo = -Infinity, hi = Infinity, free = 0, last: RowAt | null = null, min = 0, max = 0;
  for (const { row, i } of hits) {
    const { t } = row.keys[i];
    if (row.at !== last) { last = row.at; [min, max] = reach(a, last); }
    if (isSeam(a, row.at, t)) continue;
    free++; lo = Math.max(lo, min - t); hi = Math.min(hi, max - t);
  }
  const d = free && Number.isFinite(dt) ? Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), dt)) || 0 : 0;
  return { ...retime(a, rows, hits, (t) => t + d), dt: d };
}

/** 伸び縮みの、いちばん小さい倍率。 */
export const SCALE_MIN = 0.05;
/**
 * 選んだキーの時刻を、pivot を中心に factor 倍に伸び縮みさせる。SCALE_MIN より縮めない・裏返さない・1 つでも端に当たる所で止まる。
 * 間のキーは格子に合わせない（間隔の比を保つ）。繰り返す動きの骨と透明度の 0 と長さのキーは動かない。
 */
export function scaleRefs(a: RigAnimation, refs: readonly AnyRef[], pivot: number, factor: number): { anim: RigAnimation; refs: AnyRef[] } {
  const rows = openRows(a), hits = hitsOf(rows, refs);
  const p = Math.min(a.duration, Math.max(0, Number.isFinite(pivot) ? pivot : 0));
  let f = Math.max(SCALE_MIN, Number.isFinite(factor) ? factor : 1);
  if (f > 1) for (const { row, i } of hits) {
    const { t } = row.keys[i], [min, max] = reach(a, row.at);
    if (!isSeam(a, row.at, t) && Math.abs(t - p) > EPS_T) f = Math.min(f, Math.max(1, ((t > p ? max : min) - p) / (t - p)));
  }
  return retime(a, rows, hits, (t) => (f === 1 ? t : p + (t - p) * f));
}

// ---- 消す・変わり方 ------------------------------------------------------------------------------

/** 骨の指し方と、透明度の行ごとの時刻に分ける。 */
function split(refs: readonly AnyRef[]): { bones: KeyRef[]; alpha: Map<string, number[]> } {
  const bones: KeyRef[] = [], alpha = new Map<string, number[]>();
  for (const r of refs) {
    if (r.kind === 'bone') bones.push({ bone: r.bone, prop: r.prop, t: r.t });
    else if (r.kind === 'alpha') { const l = alpha.get(r.slot); if (l) l.push(r.t); else alpha.set(r.slot, [r.t]); }
  }
  return { bones, alpha };
}

/** 選んだキーを消す。骨と透明度は deleteKeys の決まり（繰り返す動きの端を消すと、両端を継ぎ目の値で打ち直す）。空になった行は消える（合図だけは、空の列が残る）。 */
export function deleteRefs(a: RigAnimation, refs: readonly AnyRef[]): RigAnimation {
  const was = openRows(a), hits = hitsOf(was, refs);
  if (!hits.length) return a;
  const { bones, alpha } = split(refs);
  const out = bones.length ? deleteKeys(a, bones) : a;
  const rows = openRows(out), gone = new Map<string, Set<number>>();
  for (const { id, i, row } of hits) if (row.at.kind !== 'bone' && row.at.kind !== 'alpha') gone.set(id, (gone.get(id) ?? new Set<number>()).add(i));
  for (const [id, set] of gone) { const row = rows.get(id)!; rows.set(id, { at: row.at, keys: row.keys.filter((_, i) => !set.has(i)) }); }
  for (const [slot, ts] of alpha) {
    const id = rowId({ kind: 'alpha', slot }), row = rows.get(id);
    if (row) rows.set(id, { at: row.at, keys: fromBone(deleteKeys(asBone(a, row.keys as Key[]), ts.map(boneRef))) });
  }
  // 継ぎ目を打ち直して 1 行の上限を超えた行（保存しても開けなくなる）は、キーを足さずに閉じ直す
  for (const [id, { at, keys }] of rows) if (isSmooth(at) && keys.length > MOTION_MAX_KEYS) {
    const cut = new Set(hits.filter((h) => h.id === id).map((h) => h.i));
    if (cut.size) rows.set(id, { at, keys: closeSeam(a, was.get(id)!.keys.filter((_, i) => !cut.has(i)) as Key[], (keys[0] as Key).v) });
  }
  return closeRows(out, rows);
}

/** 選んだ骨と透明度のキーの変わり方を変える（setEase と同じ。curve を渡せば自由な曲線）。補間しない行のキーは変わらない。 */
export function setEaseRefs(a: RigAnimation, refs: readonly AnyRef[], ease: Ease, curve?: EaseCurve | null): RigAnimation {
  const { bones, alpha } = split(refs);
  const out = bones.length ? setEase(a, bones, ease, curve) : a;
  if (!alpha.size) return out;
  const rows = openRows(out);
  for (const [slot, ts] of alpha) {
    const id = rowId({ kind: 'alpha', slot }), row = rows.get(id);
    if (row) rows.set(id, { at: row.at, keys: fromBone(setEase(asBone(a, row.keys as Key[]), ts.map(boneRef), ease, curve)) });
  }
  return closeRows(out, rows);
}
