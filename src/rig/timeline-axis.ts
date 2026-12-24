// タイムラインの横の見え方（拡大・送り）の純粋な計算。DOM を触らない・Node で試験できる。画面は ui-timeline-view.ts。
// 窓 = 見えている時刻の範囲（秒）。帯（lane）= 動きの初めから終わりまでを、今の拡大率で伸ばした帯。帯の中の x は timeline-model.ts の
// timeToX・xToTime・hitMark・dragDt に、時間軸の幅の代わりに帯の幅を渡せば、そのまま使える（全体を見ている時は、帯の幅 = 時間軸の幅）。
import { KEY_SNAP } from './pose-types.ts';
import { TRACK_PAD, ticks, timeToX } from './timeline-model.ts';
import type { Tick } from './timeline-model.ts';

export interface TimeWin { readonly from: number; readonly to: number }
/** いちばん拡大した時の、1 秒の px。 */
export const MAX_PPS = 600;
/** ＋・− の 1 回ぶんの倍率。 */
export const ZOOM_STEP = 1.5;
/** 端へ来たとみなす幅（px）。引いている指がここへ入ると、送り始める。 */
export const EDGE_PX = 24;
/** 見えている範囲の帯の、つまみの幅の下限（px）。 */
export const BAR_MIN_PX = 26;
/** 見えている範囲の帯の、端の取っ手の幅（px）。 */
export const BAR_HANDLE_PX = 9;

const EPS = 1e-6;
const inner = (w: number): number => Math.max(1, w - TRACK_PAD * 2);
const spanOf = (win: TimeWin): number => Math.max(EPS, win.to - win.from);

export const fullWin = (dur: number): TimeWin => ({ from: 0, to: Math.max(EPS, dur) });
/** 全体が見えているか。 */
export const isFull = (win: TimeWin, dur: number): boolean => win.from <= EPS && win.to >= dur - EPS;
/** いちばん拡大した時に見える長さ（秒）。全体を見ている時に、もう 1 秒が MAX_PPS より広ければ、拡大はできない（= 長さ）。 */
export const minSpan = (dur: number, w: number): number => Math.min(dur, inner(w) / MAX_PPS);
/** 窓を、0〜長さと拡大の上限に収める（広すぎる・狭すぎる時は、頭の時刻を残して長さを直す）。 */
export function clampWin(win: TimeWin, dur: number, w: number): TimeWin {
  const span = Math.min(dur, Math.max(minSpan(dur, w), Number.isFinite(win.to - win.from) ? win.to - win.from : dur));
  const from = Math.min(dur - span, Math.max(0, Number.isFinite(win.from) ? win.from : 0));
  return { from, to: from + span };
}
/** 時刻 at を画面の同じ所に残したまま、factor 倍に拡大する（1 より小さければ縮小）。at が窓の外なら、近い方の端を残す。 */
export function zoomWin(win: TimeWin, at: number, factor: number, dur: number, w: number): TimeWin {
  const span = spanOf(win), next = Math.min(dur, Math.max(minSpan(dur, w), span / Math.max(EPS, factor)));
  const a = Math.min(win.to, Math.max(win.from, at));
  const from = a - ((a - win.from) / span) * next;
  return clampWin({ from, to: from + next }, dur, w);
}
/** dt 秒だけ送る（端で止まる）。 */
export const panWin = (win: TimeWin, dt: number, dur: number, w: number): TimeWin => clampWin({ from: win.from + dt, to: win.to + dt }, dur, w);
/** 時刻 t が見える所へ送る。見えていれば、そのまま。右へ出た時と再生中（follow）は t を左から 1 割の所に、左へ出た時は右から 1 割の所に置く。 */
export function revealWin(win: TimeWin, t: number, dur: number, w: number, follow = false): TimeWin {
  if (t >= win.from - EPS && t <= win.to + EPS) return win;
  const span = spanOf(win), from = t - span * (follow || t > win.to ? 0.1 : 0.9);
  return clampWin({ from, to: from + span }, dur, w);
}

// ---- 帯（lane）-----------------------------------------------------------------------------------
/** 時間軸の幅 w の時の、帯の幅（px）。 */
export const laneWidth = (win: TimeWin, dur: number, w: number): number => inner(w) * (Math.max(EPS, dur) / spanOf(win)) + TRACK_PAD * 2;
/** 帯の左端が、時間軸の左端からどれだけ左へ出ているか（px）。画面の x = 帯の中の x − これ。 */
export const laneOffset = (win: TimeWin, w: number): number => inner(w) * (win.from / spanOf(win));
/** 帯の位置と幅を決める CSS の値（--tl-o・--tl-z）。全体を見ている時は 0 と 1。 */
export const laneVars = (win: TimeWin, dur: number): { o: number; z: number } => ({ o: win.from > 0 ? -win.from / spanOf(win) : 0, z: Math.max(EPS, dur) / spanOf(win) });
/** 今の拡大率での、1 秒の px。 */
export const winPps = (win: TimeWin, w: number): number => inner(w) / spanOf(win);
/** 時刻 t の、時間軸の左端からの x。見えていない所や、動きの外の時刻（音の頭など）は、幅の外の値になる。 */
export const winX = (t: number, win: TimeWin, w: number): number => TRACK_PAD + (t - win.from) * winPps(win, w);

// ---- 引いている間の送り -----------------------------------------------------------------------------
/** 時間軸の中の指の x での、送りの速さ（1 秒あたり、見えている幅の何倍か）。端の EDGE_PX から始まり、外へ行くほど速い（ゆっくり。最大 0.8）。 */
export function edgeSpeed(x: number, w: number): number {
  const over = x < EDGE_PX ? x - EDGE_PX : x > w - EDGE_PX ? x - (w - EDGE_PX) : 0;
  return over === 0 ? 0 : Math.sign(over) * Math.min(0.8, Math.abs(over) / 90);
}

// ---- 見えている範囲の帯（上の行の下の細い帯）-----------------------------------------------------------
export type BarPart = 'from' | 'to' | 'body' | 'out';
/** つまみの左右の x。細すぎる時は、真ん中を変えずに BAR_MIN_PX まで広げる（はみ出す時は端に寄せる）。 */
export function barSpan(win: TimeWin, dur: number, w: number): { x0: number; x1: number } {
  const x0 = timeToX(win.from, dur, w), x1 = timeToX(win.to, dur, w);
  if (x1 - x0 >= BAR_MIN_PX) return { x0, x1 };
  const width = Math.min(BAR_MIN_PX, inner(w)), mid = (x0 + x1) / 2;
  const a = Math.min(w - TRACK_PAD - width, Math.max(TRACK_PAD, mid - width / 2));
  return { x0: a, x1: a + width };
}
/** 帯の上の x が、つまみのどこか。端の取っ手は、つまみの外へも少し広く取る。 */
export function barHit(x: number, win: TimeWin, dur: number, w: number): BarPart {
  const { x0, x1 } = barSpan(win, dur, w);
  if (x < x0 - 6 || x > x1 + 6) return 'out';
  if (x <= x0 + BAR_HANDLE_PX && x - x0 <= x1 - x) return 'from';
  return x >= x1 - BAR_HANDLE_PX ? 'to' : 'body';
}
/** つまみを dx px 引いた後の窓（win0 = 引き始めの窓）。端を引けば拡大と縮小・真ん中を引けば送り。 */
export function barDrag(part: BarPart, win0: TimeWin, dx: number, dur: number, w: number): TimeWin {
  const dt = (dx / inner(w)) * dur, least = minSpan(dur, w);
  if (part === 'from') return { from: Math.max(0, Math.min(win0.to - least, win0.from + dt)), to: win0.to };
  if (part === 'to') return { from: win0.from, to: Math.min(dur, Math.max(win0.from + least, win0.to + dt)) };
  return panWin(win0, dt, dur, w);
}

// ---- 目盛り ---------------------------------------------------------------------------------------
/** 数字を出す間隔の候補（秒）。 */
const LABEL_STEPS = [0.25, 0.5, 1, 2, 5, 10] as const;
/**
 * 窓の前後 margin 画面ぶんの目盛り。全体を見ている時は、ticks と同じ物。
 * 拡大している時は、1 コマ（1/24 秒）が 5 px 以上なら 1 コマごと・そうでなければ 0.25 秒か 1 秒ごとの細線と、36 px 以上あく間隔の数字。
 */
export function ticksIn(win: TimeWin, dur: number, w: number, margin = 0): Tick[] {
  if (isFull(win, dur)) return ticks(dur, w);
  const span = spanOf(win), pps = winPps(win, w);
  const per = pps * KEY_SNAP >= 5 ? Math.round(1 / KEY_SNAP) : pps / 4 >= 5 ? 4 : 1;
  const every = LABEL_STEPS.find((s) => pps * s >= 36) ?? LABEL_STEPS[LABEL_STEPS.length - 1];
  const first = Math.ceil(Math.max(0, win.from - span * margin) * per - EPS), last = Math.floor(Math.min(dur, win.to + span * margin) * per + EPS);
  const out: Tick[] = [];
  for (let i = first; i <= last; i++) {
    const t = i / per, n = t / every, major = Math.abs(n - Math.round(n)) < EPS;
    out.push({ t, major, label: major ? String(Math.round(t * 100) / 100) : null });
  }
  return out;
}
