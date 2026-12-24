// タイムラインで選んでいる物への操作（DOM なし）: 口・着替え・目印・再生範囲・まとめて消す。キーと小窓と「…」が、同じ物を呼ぶ。1 つの操作 = 1 手。
import type { MouthShape } from '../rig/types.ts';
import { cutOf, setLineMouth } from './edit.ts';
import { moveSkinKey } from './faces.ts';
import { addMarker } from './markers.ts';
import type { SceneStore, SceneView } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { SCENE_MAX_MARKERS } from './types.ts';
import type { Cut, Line, MouthKey, SceneProject, SkinKey } from './types.ts';
import { canMoveEdge, dropMouth, moveEdge, setShape, setSmall, splitMouth } from './ui-tl-mouth.ts';
import { rangeIn, rangeOut, removeRefs } from './ui-tl-model.ts';
import type { TlRef } from './ui-tl-model.ts';

export type Say = (msg: string, kind?: 'info' | 'error') => void;
export interface PickedMouth { cut: Cut; line: Line; i: number; /** 口の行の長さ（カットからはみ出した分は無い）。 */ seconds: number; /** 今の時刻（セリフの頭からの秒）。 */ t: number }

/** 選んでいる口の塊。 */
export function pickedMouth(store: SceneStore): PickedMouth | null {
  const { pick: k, cutId, frame } = store.view; const p = store.project; const cut = cutOf(p, cutId); const s = spanOfCut(layoutOf(p), cutId);
  const line = k.kind === 'mouth' ? cut?.lines.find((l) => l.id === k.lineId) : undefined;
  return k.kind === 'mouth' && cut && s && line?.mouth[k.i] ? { cut, line, i: k.i, seconds: Math.min(line.duration, cut.duration - line.start), t: (frame - s.start) / p.fps - line.start } : null;
}
function putMouth(store: SceneStore, m: PickedMouth, mouth: readonly MouthKey[], i: number, label: string): void {
  store.commit(setLineMouth(store.project, m.cut.id, m.line.id, mouth, true), label);
  store.setView({ pick: { kind: 'mouth', lineId: m.line.id, i } });
}

export function shapeMouth(store: SceneStore, shape: MouthShape): void {
  const m = pickedMouth(store);
  if (m) putMouth(store, m, setShape(m.line.mouth, m.i, shape), m.i, '口の形');
}
export function sizeMouth(store: SceneStore, small: boolean): void {
  const m = pickedMouth(store);
  if (m) putMouth(store, m, setSmall(m.line.mouth, m.i, small), m.i, '口の大きさ');
}
/** 今の時刻で口を分ける。口を選んでいなければ false（S は、カットを分ける）。 */
export function splitPickedMouth(store: SceneStore, say: Say): boolean {
  const m = pickedMouth(store);
  if (!m) return false;
  const r = splitMouth(m.line.mouth, m.t, m.seconds, store.project.fps);
  if (r) putMouth(store, m, r.mouth, r.i, '口を分ける'); else say('再生位置を、分けたい口の途中へ動かしてから分けます');
  return true;
}
/** 選んでいる口の始まりを、今の時刻へ（境目を引くのと同じ）。 */
export function startMouthHere(store: SceneStore, say: Say): void {
  const m = pickedMouth(store);
  if (!m) return;
  const half = 0.5 / store.project.fps + 1e-6; const next = canMoveEdge(m.line.mouth, m.i) ? moveEdge(m.line.mouth, m.i, m.t, m.seconds, store.project.fps) : null;
  if (!next || Math.abs(next[m.i].t - m.t) > half) say('再生位置を、この口か 1 つ前の口の途中へ動かしてから選びます');
  else if (Math.abs(m.line.mouth[m.i].t - m.t) < half) say('この口は、もうここから始まっています');
  else putMouth(store, m, next, m.i, '口の境目');
}
export function dropPickedMouth(store: SceneStore, say: Say): void {
  const m = pickedMouth(store); const r = m && dropMouth(m.line.mouth, m.i);
  if (m && r) putMouth(store, m, r.mouth, r.i, '口を消す'); else if (m) say('最後の 1 つは消せません。口を止めるには、形を「閉じ」にします');
}

/** 選んでいる着替えを、今の時刻へ。 */
export function moveSkinHere(store: SceneStore): void {
  const { pick: k, cutId, frame } = store.view; const p = store.project; const s = spanOfCut(layoutOf(p), cutId);
  if (k.kind !== 'skin' || !s) return;
  const t = (frame - s.start) / p.fps; const next = moveSkinKey(p, cutId, k.itemId, k.t, t);
  if (next === p) return;
  store.commit(next, '着替えの時刻');
  store.setView({ pick: { ...k, t } });
}

/** 今の時刻に目印を打って選ぶ。もう在って選んでいる時は 'again'（名前の小窓を開く）。 */
export function markHere(store: SceneStore, say: Say): 'new' | 'again' | null {
  const p = store.project; const r = addMarker(p, store.view.frame / p.fps); const k = store.view.pick;
  if (!r.id) { say(`目印は ${SCENE_MAX_MARKERS} 個までです。いらない目印を消すと、また打てます`, 'error'); return null; }
  if (r.p === p && k.kind === 'marker' && k.id === r.id) return 'again';
  store.commit(r.p, '目印を打つ');
  store.setView({ pick: { kind: 'marker', id: r.id } });
  return 'new';
}

/** 今のコマを、再生範囲の始め・終わりにする。 */
export function rangeHere(store: SceneStore, edge: 'in' | 'out'): void {
  const n = layoutOf(store.project).frames; const { range, frame } = store.view;
  store.setView({ range: edge === 'in' ? rangeIn(range, frame, n) : rangeOut(range, frame, n) });
}

/**
 * 元に戻す・やり直すの後で、選んでいた口・着替えを選び直す（was = その前）。どちらも番号や時刻で指すので、手が戻ると、隣の口や持ち主（セリフ・キャラ）を指してしまう。
 * そのままだと、続けて押した S がカットを分け、Delete がセリフやキャラを消す。
 */
export function repick(store: SceneStore, was: { project: SceneProject; view: SceneView }): void {
  const k = was.view.pick; const p = store.project; const { cutId, frame } = store.view;
  if (cutId !== was.view.cutId) return; // 別のカットの手だった（store が、そのカットを開いている）
  if (k.kind === 'mouth') {
    const of = (q: SceneProject): Line | undefined => cutOf(q, cutId)?.lines.find((l) => l.id === k.lineId); const l = of(p); const old = of(was.project)?.mouth;
    if (!l?.mouth.length || !old || l.mouth.length === old.length) return; // 数が同じなら、番号は同じ口を指している
    // 選んでいた口がそのまま在れば、その番号。無ければ、今の時刻の口
    const x = old[k.i]; const kept = l.mouth.findIndex((m, i) => m.t === x?.t && m.shape === x.shape && l.mouth[i + 1]?.t === old[k.i + 1]?.t);
    const at = (frame - spanOfCut(layoutOf(p), cutId)!.start) / p.fps - l.start; const t = at >= 0 && at < l.duration ? at : x?.t ?? 0;
    store.setView({ pick: { ...k, i: kept >= 0 ? kept : Math.max(0, l.mouth.filter((m) => m.t <= t + 1e-6).length - 1) } });
  } else if (k.kind === 'skin') {
    const of = (q: SceneProject): readonly SkinKey[] => { const it = cutOf(q, cutId)?.items.find((i) => i.id === k.itemId); return it?.kind === 'actor' ? it.skinKeys ?? [] : []; };
    const near = (a: SkinKey, t: number): boolean => Math.abs(a.t - t) < 1e-4; const now = of(p); const old = of(was.project);
    const kept = now.find((x) => near(x, k.t)); if (kept && kept.skinId === old.find((x) => near(x, k.t))?.skinId) return; // 選んでいた ◆ は、そのまま在る
    const back = now.find((x) => !old.some((y) => near(y, x.t))); // 手が戻って、また現れた ◆
    if (back) store.setView({ pick: { ...k, t: back.t } });
  }
}

export function removeMany(store: SceneStore, refs: readonly TlRef[]): void { store.commit(removeRefs(store.project, refs), `${refs.length} 個を消す`); }
