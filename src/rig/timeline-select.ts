// タイムラインで選ぶ・まとめて動かす時の純粋な計算（DOM を触らない・Node で試験できる）。
// 四角の中の印・選びの帯（いちばん早い時刻〜いちばん遅い時刻）・帯の端を引いた時の倍率・再生範囲の端。キーを直すのは key-ops.ts。
import { refId } from './key-ops.ts';
import { isEnd, isSmooth, isStart, rowId } from './key-rows.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { AnyRef } from './pose-types.ts';
import type { Mark } from './timeline-model.ts';
import type { RigAnimation } from './types.ts';

const EPS = 1e-6;

/** 四角の当たりを見る行 1 つ（y は行の並びの上端からの px）。 */
export interface BoxRow { readonly top: number; readonly bottom: number; readonly marks: readonly Pick<Mark, 't' | 'refs'>[] }
/** 四角（向きはどちらでもよい）。 */
export interface Box { readonly t0: number; readonly t1: number; readonly y0: number; readonly y1: number }

/** 四角に掛かった印のキー（印 = refId。同じキーは 1 つ）。tol = 印の半分の幅ぶんの秒（印の端に掛かれば選ぶ）。 */
export function refsInBox(rows: readonly BoxRow[], box: Box, tol = 0): Map<string, AnyRef> {
  const [t0, t1] = box.t0 <= box.t1 ? [box.t0, box.t1] : [box.t1, box.t0], [y0, y1] = box.y0 <= box.y1 ? [box.y0, box.y1] : [box.y1, box.y0];
  const out = new Map<string, AnyRef>();
  for (const r of rows) {
    if (r.bottom <= y0 || r.top >= y1) continue;
    for (const m of r.marks) if (m.t >= t0 - tol && m.t <= t1 + tol) for (const x of m.refs) out.set(refId(x), x);
  }
  return out;
}

/** 選んだキーの、いちばん早い時刻と遅い時刻。2 つ以上の時刻が無ければ null（選びの帯を出さない）。 */
export function selectionSpan(refs: Iterable<AnyRef>): { from: number; to: number } | null {
  let from = Infinity, to = -Infinity;
  for (const r of refs) { from = Math.min(from, r.t); to = Math.max(to, r.t); }
  return to - from > EPS ? { from, to } : null;
}

/** 帯の端（元の時刻 edge）を to まで引いた時の倍率。軸は反対の端 pivot。裏返さない（下限は scaleRefs が決める）。 */
export const scaleFactor = (pivot: number, edge: number, to: number): number => (Math.abs(edge - pivot) <= EPS ? 1 : Math.max(0, (to - pivot) / (edge - pivot)));

/**
 * scaleRefs が本当に使った倍率（端に当たって止まった時は、頼んだ倍率と違う）。before = 渡した指し方・after = 返った指し方。
 * キーが重なって数の減った行は見ない。どの行も減っていたら want。
 */
export function usedFactor(before: readonly AnyRef[], after: readonly AnyRef[], pivot: number, want: number): number {
  const byRow = (list: readonly AnyRef[]): Map<string, number[]> => {
    const m = new Map<string, number[]>();
    for (const r of list) { const id = rowId(r), l = m.get(id); if (l) l.push(r.t); else m.set(id, [r.t]); }
    for (const l of m.values()) l.sort((a, b) => a - b);
    return m;
  };
  const was = byRow(before), now = byRow(after);
  let best = 0, f: number | null = null, same = false;
  for (const [id, ts] of was) {
    const to = now.get(id);
    if (!to || to.length !== ts.length) continue;
    same = true;
    ts.forEach((t, i) => { const d = Math.abs(t - pivot); if (Math.abs(to[i] - t) > EPS && d > best) { best = d; f = (to[i] - pivot) / (t - pivot); } });
  }
  return f ?? (same ? 1 : want);
}

/** 動かない印か（繰り返す動きの、骨と透明度の 0 秒と終わりのキー。1 組なので時刻は動かない）。 */
export const isFixedMark = (a: RigAnimation, m: Pick<Mark, 't' | 'refs'>): boolean => a.loop && (isStart(m.t) || isEnd(m.t, a.duration)) && m.refs.every((r) => isSmooth(r));

// ---- 再生範囲 --------------------------------------------------------------------------------------
export type Range = readonly [number, number];
export type Side = 'from' | 'to';
/** 範囲の頭か終わりを時刻 t に決める（I・O）。反対の端を越えたら、そちらは動きの端まで広げる。全体と同じか、幅が無ければ null（範囲なし）。 */
export function rangeWith(cur: Range | null, side: Side, t: number, dur: number): Range | null {
  const x = Math.min(dur, Math.max(0, t));
  const a = side === 'from' ? x : cur && cur[0] < x - EPS ? cur[0] : 0, b = side === 'to' ? x : cur && cur[1] > x + EPS ? cur[1] : dur;
  return b - a <= EPS || (a <= EPS && b >= dur - EPS) ? null : [a, b];
}
/** 範囲の端を時刻 t まで引く。反対の端の 1 コマ手前で止まる。 */
export const rangeDrag = (cur: Range, side: Side, t: number, dur: number): Range =>
  (side === 'from' ? [Math.max(0, Math.min(cur[1] - KEY_SNAP, t)), cur[1]] : [cur[0], Math.min(dur, Math.max(cur[0] + KEY_SNAP, t))]);
