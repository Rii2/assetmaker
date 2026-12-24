// タイムラインで引いた先（DOM なし）: 目印・衣装・表情・まとめて・口の境目。セリフや音や動きは ui-timeline.ts（前からの物）。
// dt = 引いた秒・targets と tol = 吸い付く相手と許し（timeline-model.ts の snapTargets）。返した物を、引いている間は store.preview・離したら 1 手にする。
import { clamp, cutOf, setLineMouth, snapSec } from './edit.ts';
import { faceRange, moveSkinKey, setFaceClip } from './faces.ts';
import { moveMarker } from './markers.ts';
import type { Pick } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { pickOfPoint, snapBlock, snapHit, snapTo } from './timeline-model.ts';
import type { TlBlock, TlPoint } from './timeline-model.ts';
import type { SceneProject } from './types.ts';
import { moveEdge } from './ui-tl-mouth.ts';
import { moveFace, moveRefs, refStart } from './ui-tl-model.ts';
import type { TlRef } from './ui-tl-model.ts';

export interface Dragged {
  next: SceneProject;
  label: string;
  /** 付いた相手の時刻（全体の秒）。付いていなければ null。 */
  snap: number | null;
  /** 引いた物を指す選び（時刻で指す衣装は、動かすと変わる）。 */
  pick?: Pick;
  /** 一緒に動かす再生位置（全体のコマ）。 */
  frame?: number;
  /** ほかの目印・表情と同じ時刻で、置けなかった（next は元のまま。引いている間は、置けた所のまま待つ）。 */
  stuck?: boolean;
}
const headOf = (p: SceneProject, cutId: string): number => (spanOfCut(layoutOf(p), cutId)?.start ?? 0) / p.fps;
/** r が、頼んだ時刻 want（入れ物の頭からの秒。0〜hi に収めて見る）に来ていない。 */
const missed = (p: SceneProject, r: TlRef, want: number, hi: number): boolean => Math.abs((refStart(p, r) ?? want) - clamp(want, 0, Math.max(0, hi))) > 0.5 / p.fps + 1e-6;

/** 目印の旗か、衣装の ◆ を動かす。 */
export function dragPoint(p: SceneProject, x: TlPoint, dt: number, targets: readonly number[], tol: number): Dragged {
  const at = snapTo(x.at + dt, targets, tol); const snap = snapHit(targets, at);
  if (x.kind === 'marker') { const next = moveMarker(p, x.id, at); return { next, label: '目印を動かす', snap, pick: pickOfPoint(x), stuck: missed(next, { kind: 'marker', cutId: null, id: x.id }, at, layoutOf(p).seconds) }; }
  const cut = cutOf(p, x.cutId!)!; const next = moveSkinKey(p, cut.id, x.itemId!, x.t, at - headOf(p, cut.id));
  const t = next === p ? x.t : snapSec(clamp(at - headOf(p, cut.id), 0, Math.max(0, cut.duration - 1 / p.fps)), p.fps);
  return { next, label: '着替えの時刻', snap, pick: { kind: 'skin', itemId: x.itemId!, t } };
}

/** 表情の塊を動かす（カットの中だけ）。 */
export function dragFace(p: SceneProject, b: TlBlock, dt: number, targets: readonly number[], tol: number): Dragged {
  const base = headOf(p, b.cutId!); const start = Math.max(base, snapBlock(b.start + dt, b.end - b.start, targets, tol));
  // 元の所に戻したら、何もしない（前のカットから続いている段を、頭から始まる段に変えてしまわない）
  const next = Math.abs(start - b.start) < 0.5 / p.fps ? p : moveFace(p, b.cutId!, b.itemId!, b.id, start - base);
  // 前のカットから続いている段は、断られると長さだけが縮んで消えてしまうので、元の作品を返す
  const stuck = missed(next, { kind: 'face', cutId: b.cutId, itemId: b.itemId, id: b.id }, start - base, (cutOf(p, b.cutId!)?.duration ?? 0) - 1 / p.fps);
  return { next: stuck ? p : next, label: '表情の時刻', snap: snapHit(targets, start, start + b.end - b.start), stuck };
}
/** 表情の塊の右の端を引く。終わりを決めていない段は、次の段かカットの終わりまで戻したら、また「決めない」。 */
export function resizeFace(p: SceneProject, b: TlBlock, dt: number, targets: readonly number[], tol: number): Dragged {
  const cut = cutOf(p, b.cutId!)!; const base = headOf(p, cut.id); const it = cut.items.find((i) => i.id === b.itemId);
  const faces = it?.kind === 'actor' ? it.faces ?? [] : []; const c = faces.find((f) => f.id === b.id);
  const end = Math.min(base + cut.duration, snapTo(b.end + dt, targets, tol)); const label = '表情の長さ';
  if (!c) return { next: p, label, snap: null };
  const natural = base + (faceRange(faces, c.id, cut.duration)?.end ?? cut.duration);
  const duration = c.duration === null && end >= natural - 0.5 / p.fps ? null : Math.max(1 / p.fps, end - base - c.start);
  return { next: setFaceClip(p, cut.id, it!.id, c.id, { duration }), label, snap: snapHit(targets, end) };
}

const ONE: Record<TlRef['kind'], string> = { line: 'セリフの時刻', sound: '効果音の時刻', face: '表情の時刻', marker: '目印を動かす' };
/** 選んだ仲間をまとめて動かす。x = 掴んだ物（吸い付くのはこの物の端）。置けない所では null。 */
export function dragGroup(p: SceneProject, refs: readonly TlRef[], x: { kind: TlRef['kind']; start: number; end: number }, dt: number, targets: readonly number[], tol: number): Dragged | null {
  const start = snapBlock(x.start + dt, x.end - x.start, targets, tol); const next = moveRefs(p, refs, start - x.start);
  return next && { next, label: refs.length > 1 ? `${refs.length} 個をまとめて動かす` : ONE[x.kind], snap: snapHit(targets, start, start + x.end - x.start) };
}

/** 口の塊の境目を動かす（1 コマずつ。元のコマへ戻したら、何もしない）。再生位置も境目へ連れていく = 中央の絵で、変わる所を見ながら合わせられる。 */
export function dragMouthEdge(p: SceneProject, cutId: string, lineId: string, i: number, dt: number): Dragged {
  const l = cutOf(p, cutId)?.lines.find((x) => x.id === lineId); const label = '口の境目';
  const mouth = l && l.mouth[i] ? moveEdge(l.mouth, i, l.mouth[i].t + dt, Math.min(l.duration, cutOf(p, cutId)!.duration - l.start), p.fps) : null;
  if (!l || !mouth) return { next: p, label, snap: null };
  return { next: Math.abs(mouth[i].t - l.mouth[i].t) < 0.5 / p.fps ? p : setLineMouth(p, cutId, lineId, mouth, true), label, snap: null, frame: Math.round((headOf(p, cutId) + l.start + mouth[i].t) * p.fps) };
}
