// タイムラインの計算（DOM なし）: 複数選び・まとめて動かす・四角で選ぶ・再生範囲・頭出し・叩いて決める速さ。仕様は docs/assetmaker/pro-ui-spec.md §10。
// 行と塊は timeline-model.ts・1 つの物を引いた先は ui-tl-drag.ts。
import { clamp, cutOf, removeClip, removeLine, setClip, setLine, snapSec } from './edit.ts';
import { removeFace, setFaceClip } from './faces.ts';
import { BPM_MAX, BPM_MIN, moveMarker, removeMarker } from './markers.ts';
import type { Pick } from './store.ts';
import type { TlBlock, TlPoint, TlRow } from './timeline-model.ts';
import { layoutOf } from './timeline.ts';
import type { FaceClip, SceneProject } from './types.ts';

/**
 * 人の居ないカットを開いている間の、キャラと絵の行の見出し（行の番号順）。行には、ほかのカットの物が並ぶので、いちばん多く置いたカット（同じ数なら近い方）の名前を借りる。
 * どのカットにも何も無ければ、右の欄の段と同じ「キャラと絵」。人の居るカットでは空。
 */
export function idleLabels(p: SceneProject, cutId: string): string[] {
  const at = p.cuts.findIndex((c) => c.id === cutId);
  if (at < 0 || p.cuts[at].items.some((i) => i.kind === 'actor')) return [];
  const best = p.cuts.reduce((a, c, i) => (c.items.length > p.cuts[a].items.length || (c.items.length === p.cuts[a].items.length && Math.abs(i - at) < Math.abs(a - at)) ? i : a), 0);
  return p.cuts[best].items.length ? p.cuts[best].items.map((i) => i.name) : ['キャラと絵'];
}

// ---- 複数選び --------------------------------------------------------------------------------

/** 一緒に選べる物: セリフ・効果音・表情・目印（目印は cutId = null）。 */
export interface TlRef { kind: 'line' | 'sound' | 'face' | 'marker'; cutId: string | null; itemId?: string; id: string }
/** 塊・旗 → 選びの印。一緒に選べない物は null。 */
export function refOf(b: Pick2 | null | undefined): TlRef | null {
  if (!b || (b.kind !== 'line' && b.kind !== 'sound' && b.kind !== 'face' && b.kind !== 'marker')) return null;
  return { kind: b.kind, cutId: b.cutId, ...(b.itemId ? { itemId: b.itemId } : {}), id: b.id };
}
type Pick2 = { kind: TlBlock['kind'] | TlPoint['kind']; cutId: string | null; itemId?: string; id: string };
export function refOfPick(k: Pick, cutId: string): TlRef | null {
  switch (k.kind) {
    case 'line': case 'sound': return { kind: k.kind, cutId, id: k.id };
    case 'face': return { kind: 'face', cutId, itemId: k.itemId, id: k.id };
    case 'marker': return { kind: 'marker', cutId: null, id: k.id };
    default: return null;
  }
}
export const pickOfRef = (r: TlRef): Pick => (r.kind === 'face' ? { kind: 'face', itemId: r.itemId!, id: r.id } : { kind: r.kind, id: r.id });
export const sameRef = (a: TlRef, b: TlRef): boolean => a.kind === b.kind && a.id === b.id;
/** 一緒に動かせる仲間か（同じカットの、同じ種類）。 */
export const sameGroup = (a: TlRef, b: TlRef): boolean => a.kind === b.kind && a.cutId === b.cutId;
export const toggleRef = (list: readonly TlRef[], r: TlRef): TlRef[] => (list.some((x) => sameRef(x, r)) ? list.filter((x) => !sameRef(x, r)) : [...list, r]);

const faceOf = (p: SceneProject, r: TlRef): FaceClip | undefined => { const it = cutOf(p, r.cutId ?? '')?.items.find((i) => i.id === r.itemId); return it?.kind === 'actor' ? it.faces?.find((f) => f.id === r.id) : undefined; };
/** 見えている始まり（カットの頭からの秒。目印は全体の頭から）。もう無い物は null。 */
export function refStart(p: SceneProject, r: TlRef): number | null {
  const c = cutOf(p, r.cutId ?? '');
  const t = r.kind === 'marker' ? p.markers?.find((m) => m.id === r.id)?.t : r.kind === 'line' ? c?.lines.find((l) => l.id === r.id)?.start : r.kind === 'sound' ? c?.sounds.find((x) => x.id === r.id)?.start : faceOf(p, r)?.start;
  return t === undefined ? null : Math.max(0, t);
}

/** 表情の段を start へ。前のカットから続いている（負の時刻の）段は、見えている終わりをずらした分だけ動かす。 */
export function moveFace(p: SceneProject, cutId: string, itemId: string, id: string, start: number): SceneProject {
  const c = faceOf(p, { kind: 'face', cutId, itemId, id });
  if (!c) return p;
  return setFaceClip(p, cutId, itemId, id, { start, ...(c.start < 0 && c.duration !== null ? { duration: Math.max(1 / p.fps, c.duration + c.start) } : {}) });
}
function putRef(p: SceneProject, r: TlRef, start: number): SceneProject {
  switch (r.kind) {
    case 'line': return setLine(p, r.cutId!, r.id, { start });
    case 'sound': return setClip(p, r.cutId!, r.id, { start });
    case 'face': return moveFace(p, r.cutId!, r.itemId!, r.id, start);
    case 'marker': return moveMarker(p, r.id, start);
  }
}
/**
 * refs（同じ仲間）を、間を保ったまま dt 秒ずらす。カットの外へは出さない（端で止まる）。
 * ほかの表情・目印と同じ時刻になって 1 つでも置けない時は null（呼ぶ側は、置けた所のまま待つ）。
 */
export function moveRefs(p: SceneProject, refs: readonly TlRef[], dt: number): SceneProject | null {
  const at = refs.flatMap((r) => { const t = refStart(p, r); return t === null ? [] : [{ r, t }]; });
  if (!at.length) return null;
  const one = 1 / p.fps; const cutId = at[0].r.cutId;
  const top = cutId === null ? layoutOf(p).seconds : (cutOf(p, cutId)?.duration ?? 0) - one;
  const lo = Math.min(...at.map((x) => x.t)); const hi = Math.max(...at.map((x) => x.t));
  const d = snapSec(clamp(dt, -lo, Math.max(0, top - hi)), p.fps);
  if (Math.abs(d) < one / 2) return p;
  // 進む向きの先頭から置く（まだ動かしていない仲間とぶつからない）
  at.sort((a, b) => (d > 0 ? b.t - a.t : a.t - b.t));
  let q = p;
  for (const { r, t } of at) { q = putRef(q, r, t + d); const now = refStart(q, r); if (now === null || Math.abs(now - t - d) > one / 2 + 1e-6) return null; }
  return q;
}
export function removeRefs(p: SceneProject, refs: readonly TlRef[]): SceneProject {
  return refs.reduce((q, r) => (r.kind === 'line' ? removeLine(q, r.cutId!, r.id) : r.kind === 'sound' ? removeClip(q, r.cutId!, r.id) : r.kind === 'face' ? removeFace(q, r.cutId!, r.itemId!, r.id) : removeMarker(q, r.id)), p);
}

/** 四角（時刻 t0〜t1・縦 y0〜y1）に掛かった物。at = 行ごとの、見えている所の上下（隠れた行は top ≧ bottom）・flag = 旗の幅（秒）。 */
export function rectRefs(rows: readonly TlRow[], at: readonly { top: number; bottom: number }[], t0: number, t1: number, y0: number, y1: number, flag: number): TlRef[] {
  const [a, b] = t0 <= t1 ? [t0, t1] : [t1, t0]; const [top, bottom] = y0 <= y1 ? [y0, y1] : [y1, y0];
  return rows.flatMap((r, i) => {
    if (!at[i] || at[i].bottom <= at[i].top || at[i].bottom <= top || at[i].top >= bottom) return [];
    return [...r.blocks.filter((x) => x.end > a && x.start < b), ...(r.points ?? []).filter((x) => x.at + flag > a && x.at < b)].flatMap((x) => refOf(x) ?? []);
  });
}

// ---- 再生範囲・頭出し --------------------------------------------------------------------------

type Range = readonly [number, number];
/** 今のコマを、範囲の始めに（今の終わりより後ろなら、作品の終わりまで）。 */
export const rangeIn = (r: Range | null, frame: number, frames: number): Range => [frame, r && r[1] > frame ? r[1] : frames];
/** 今のコマを、範囲の最後のコマに（今の始めより前なら、作品の頭から）。 */
export const rangeOut = (r: Range | null, frame: number, frames: number): Range => [r && r[0] <= frame ? r[0] : 0, Math.min(frames, frame + 1)];
/** 目盛りを引いた 2 点（コマの境目）→ 範囲。1 コマより短くしない。 */
export function rangeOf(a: number, b: number, frames: number): Range {
  const from = Math.max(0, Math.min(frames - 1, Math.min(a, b)));
  return [from, Math.min(frames, Math.max(from + 1, Math.max(a, b)))];
}
/** 前・次の、目印かカットの頭のコマ。前が無ければ作品の頭・次が無ければ最後のコマ。 */
export function stopFrame(p: SceneProject, frame: number, dir: -1 | 1): number {
  const l = layoutOf(p); const last = l.frames - 1;
  const at = [0, last, ...l.spans.map((s) => s.start), ...(p.markers ?? []).map((m) => Math.min(last, Math.round(m.t * p.fps)))];
  return dir < 0 ? Math.max(0, ...at.filter((f) => f < frame)) : Math.min(last, ...at.filter((f) => f > frame));
}

// ---- 叩いて決める -----------------------------------------------------------------------------

/** 決まるまでに叩く回数と、これより間が空いたら数え直す幅（ミリ秒。いちばん遅い拍より少し長い）。 */
export const TAPS = 4;
const TAP_GAP = (60_000 / BPM_MIN) * 1.25;
/** 叩いた時刻（ミリ秒）を足す。間が空いていれば 1 回目から。新しい方の 16 回だけ残す。 */
export const addTap = (taps: readonly number[], now: number): number[] => (taps.length && now - taps[taps.length - 1] <= TAP_GAP ? [...taps, now].slice(-16) : [now]);
/** 叩いた間の平均の速さ（きりのいい数に丸める）。4 回に足りなければ null。 */
export function tapBpm(taps: readonly number[]): number | null {
  const span = taps[taps.length - 1] - taps[0];
  return taps.length < TAPS || !(span > 0) ? null : clamp(Math.round((60_000 * (taps.length - 1)) / span), BPM_MIN, BPM_MAX);
}
