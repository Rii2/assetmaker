// スタジオのタイムラインの純粋な計算（DOM を触らない・Node で試験できる）。画面は ui-timeline.ts。
// 時刻 ↔ x の写し・目盛り・行（全部・区分・骨）・キーの印のまとめ・当たり判定・ドラッグの吸着・上の行を幅で畳む決め。
import { labelFor } from './family.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { KeyRef } from './pose-types.ts';
import type { RigAnimation, RigFamily, RigView } from './types.ts';

// ---- 大きさ（px）------------------------------------------------------------------------------
export const TOP_H = 32;
export const RULER_H = 16;
export const ROW_H = 24;
/** 開いた時の全体の高さの上限（上の行 + 目盛り + 行）。行の所はその場でスクロール。 */
export const OPEN_MAX_H = 240;
/** 畳んだ時の全体（上の行 + 目盛り + 全部の行）。 */
export const CLOSED_H = TOP_H + RULER_H + ROW_H;
/** 行の見出しの幅（広い時／狭い時）。 */
export const LABEL_W = 112;
export const LABEL_W_NARROW = 84;
/** 時間軸の左右の余白（印がはみ出さないように）。 */
export const TRACK_PAD = 10;
/** この幅以下では「全部」の 1 行だけ・上の行は名前と「終わる」と `…`。 */
export const COMPACT_W = 420;
/** 印を押せる範囲（中心からの px）。 */
export const HIT_TOL = 9;

const EPS = 1e-6;
const SNAP_N = Math.round(1 / KEY_SNAP);

// ---- 時刻 ↔ x ---------------------------------------------------------------------------------
/** 時間軸の幅 w の中で、時刻 t（0〜dur）の x。 */
export function timeToX(t: number, dur: number, w: number): number {
  const span = Math.max(1, w - TRACK_PAD * 2);
  return TRACK_PAD + (dur > 0 ? Math.min(Math.max(t / dur, 0), 1) : 0) * span;
}
/** x の時刻（0〜dur に収める・吸着しない）。 */
export function xToTime(x: number, dur: number, w: number): number {
  const span = Math.max(1, w - TRACK_PAD * 2);
  return Math.min(dur, Math.max(0, ((x - TRACK_PAD) / span) * dur));
}
/** KEY_SNAP に吸着して 0〜dur に収める。 */
export function snapT(t: number, dur: number): number {
  const s = Math.round((Number.isFinite(t) ? t : 0) * SNAP_N) / SNAP_N;
  return Math.min(dur, Math.max(0, s));
}
/** 吸着の関数（時刻 → 吸着した時刻）。画面は `(t) => snapMotionTime(今の動き, t)` を渡す。 */
export type SnapFn = (t: number) => number;
/**
 * 約束 SnapMotionTimeFn と同じ決め（試験用の純粋な写し）: 1/24 秒の格子・キーの時刻（times）・0・長さ dur のうち、t に一番近い時刻。
 * 同じ距離なら先（小さい方）。プリセットを複製した動き（キーが格子の外）でも、そのキーちょうどに立てる。
 */
export function snapNear(times: readonly number[], dur: number, t: number): number {
  const x = Math.min(dur, Math.max(0, Number.isFinite(t) ? t : 0));
  let best = snapT(x, dur);
  let bd = Math.abs(best - x);
  for (const c of [0, dur, ...times]) {
    const d = Math.abs(c - x);
    if (c >= 0 && c <= dur && d < bd - 1e-12) { best = c; bd = d; }
  }
  return best;
}

/**
 * ←→ で跳ぶ先のキーの時刻（times は昇順でなくてもよい）。dir = -1 は今より前で一番近い物・1 は後ろで一番近い物。無ければ undefined。
 * 格子の外のキー（0.1125 など）も飛ばさない（今の時刻との差が 1e-4 秒以内の物は「今」と見なす）。
 */
export function stepKeyTime(times: readonly number[], t: number, dir: -1 | 1): number | undefined {
  const sorted = [...times].sort((a, b) => a - b);
  return dir < 0 ? [...sorted].reverse().find((x) => x < t - 1e-4) : sorted.find((x) => x > t + 1e-4);
}

/** 時間軸の幅 w で 1 秒の px。 */
export const pxPerSec = (dur: number, w: number): number => (dur > 0 ? Math.max(1, w - TRACK_PAD * 2) / dur : 1);

// ---- 目盛り ------------------------------------------------------------------------------------
export interface Tick { t: number; major: boolean; label: string | null }
/**
 * 0.25 秒ごとに細線・1 秒ごとに数字つきの太線。
 * 細線の間が 5 px を切ったら細線を省く。数字の間が 28 px を切ったら、数字を 2・5・10 秒おきに間引く（太線は残す）。
 */
export function ticks(dur: number, w: number): Tick[] {
  const out: Tick[] = [];
  if (!(dur > 0)) return out;
  const pps = pxPerSec(dur, w);
  const minor = pps * 0.25 >= 5;
  let every = 1;
  for (const e of [1, 2, 5, 10]) { every = e; if (pps * e >= 28) break; }
  const n = Math.floor(dur * 4 + EPS);
  for (let i = 0; i <= n; i++) {
    const t = i / 4;
    const major = i % 4 === 0;
    if (!major && !minor) continue;
    const sec = Math.round(t);
    out.push({ t, major, label: major && sec % every === 0 ? String(sec) : null });
  }
  return out;
}

// ---- 行 ----------------------------------------------------------------------------------------
export interface GroupDef { id: string; bones: readonly string[] }
/** 体の 7 区分。目・眉・口は頭に入れる（どの区分にも入らない骨を作らない）。 */
export const GROUPS: readonly GroupDef[] = [
  { id: 'body', bones: ['root', 'hip', 'chest'] },
  { id: 'head', bones: ['neck', 'head', 'faceTurn', 'gaze', 'lidL', 'lidR', 'eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'jaw', 'earL', 'earR'] },
  { id: 'armL', bones: ['armUpperL', 'armLowerL', 'handL'] },
  { id: 'armR', bones: ['armUpperR', 'armLowerR', 'handR'] },
  { id: 'legL', bones: ['legUpperL', 'legLowerL', 'footL'] },
  { id: 'legR', bones: ['legUpperR', 'legLowerR', 'footR'] },
  { id: 'sway', bones: ['hairBack', 'hairSideL', 'hairSideR', 'hairFront', 'skirt', 'tail', 'tailMid', 'tailTip', 'cape'] },
];

const GROUP_FRONT: Record<string, string> = { body: '体', head: '頭', armL: '左腕', armR: '右腕', legL: '左脚', legR: '右脚', sway: '揺れ物' };
const GROUP_SIDE: Record<string, string> = { body: '体', head: '頭', armL: '奥の腕', armR: '手前の腕', legL: '奥の脚', legR: '手前の脚', sway: '揺れ物' };
const GROUP_QUAD: Record<string, string> = { ...GROUP_SIDE, armL: '奥の前脚', armR: '手前の前脚', legL: '奥の後ろ脚', legR: '手前の後ろ脚', sway: '揺れ物・しっぽ' };
export const groupLabel = (view: RigView, id: string, family: RigFamily = 'humanoid'): string =>
  (family === 'quadruped' ? GROUP_QUAD : view === 'side' ? GROUP_SIDE : GROUP_FRONT)[id] ?? id;

export const ALL_BONES: readonly string[] = GROUPS.flatMap((g) => g.bones);

export interface Row {
  /** 'all' | 'g:<区分>' | 'b:<骨>' */
  id: string;
  kind: 'all' | 'group' | 'bone';
  label: string;
  /** 印をまとめる骨（all は全部）。 */
  bones: readonly string[];
  /** 区分・全部だけ。 */
  expandable: boolean;
  expanded: boolean;
  /** 字下げ（0・1・2）。 */
  depth: 0 | 1 | 2;
}

/** 骨の画面名（向きに合わせる）。boneName は family.ts の名前を渡す。 */
export type BoneNameFn = (bone: string) => string;

export interface RowOpts {
  view: RigView;
  family?: RigFamily;
  /** 全部の行を開いているか（区分の行が出る）。 */
  openAll: boolean;
  /** 開いている区分の id。 */
  openGroups: ReadonlySet<string>;
  /** 狭い幅: 全部の 1 行だけ。 */
  compact: boolean;
  boneName: BoneNameFn;
}

/** 行の並び: 全部 →（開いていれば）区分 →（開いていれば）骨。 */
export function buildRows(o: RowOpts): Row[] {
  const rows: Row[] = [{
    id: 'all', kind: 'all', label: '全部', bones: ALL_BONES, expandable: !o.compact, expanded: !o.compact && o.openAll, depth: 0,
  }];
  if (o.compact || !o.openAll) return rows;
  for (const g of GROUPS) {
    const open = o.openGroups.has(g.id);
    rows.push({ id: `g:${g.id}`, kind: 'group', label: groupLabel(o.view, g.id, o.family), bones: g.bones, expandable: true, expanded: open, depth: 1 });
    if (!open) continue;
    for (const b of g.bones) rows.push({ id: `b:${b}`, kind: 'bone', label: o.boneName(b), bones: [b], expandable: false, expanded: false, depth: 2 });
  }
  return rows;
}

/** 全体の高さ（上の行 + 目盛り + 行）。行の所は OPEN_MAX_H までで、越えたらスクロール。 */
export function totalHeight(rowCount: number): number {
  return Math.min(OPEN_MAX_H, TOP_H + RULER_H + rowCount * ROW_H);
}

/** 骨の画面名: family.ts の名前を向きに合わせる。 */
export function boneNameFor(view: RigView, defName: string): string {
  return labelFor(view, defName);
}

// ---- キーの印 ----------------------------------------------------------------------------------
export interface Mark {
  t: number;
  /** この行の骨のキー（同じ時刻のものをまとめた）。 */
  refs: KeyRef[];
  /** まとめたキーの補間。全部同じならその値・違えば 'mixed'。 */
  ease: string;
}

export const refId = (r: KeyRef): string => `${r.bone}|${r.prop}|${r.t.toFixed(6)}`;

/** bones に含まれる骨のキーを、同じ時刻（1e-6 以内）で 1 つの印にまとめる（時刻の昇順）。 */
export function buildMarks(anim: RigAnimation, bones: readonly string[]): Mark[] {
  const set = new Set(bones);
  const all: { t: number; ref: KeyRef; ease: string }[] = [];
  for (const tr of anim.tracks) {
    if (!set.has(tr.bone)) continue;
    for (const k of tr.keys) all.push({ t: k.t, ref: { bone: tr.bone, prop: tr.prop, t: k.t }, ease: k.ease ?? 'inOut' });
  }
  all.sort((a, b) => a.t - b.t);
  const out: Mark[] = [];
  for (const e of all) {
    const last = out[out.length - 1];
    if (last && e.t - last.t <= EPS) {
      last.refs.push(e.ref);
      if (last.ease !== e.ease) last.ease = 'mixed';
    } else out.push({ t: e.t, refs: [e.ref], ease: e.ease });
  }
  return out;
}

/** x（時間軸の左端から）に一番近い印（HIT_TOL px 以内）。無ければ null。同じ距離なら先の物。 */
export function hitMark(marks: readonly Mark[], x: number, dur: number, w: number, tol = HIT_TOL): Mark | null {
  let best: Mark | null = null;
  let bd = Infinity;
  for (const m of marks) {
    const d = Math.abs(timeToX(m.t, dur, w) - x);
    if (d <= tol && d < bd - 1e-9) { best = m; bd = d; }
  }
  return best;
}

/** 印 m の中の全部のキーが選ばれているか。 */
export function markSelected(m: Mark, selected: ReadonlySet<string>): boolean {
  return m.refs.length > 0 && m.refs.every((r) => selected.has(refId(r)));
}

/** 選びの作り直し: 押した印 m を選ぶ（add = Shift・全部選ばれていれば外す・そうでなければ足す）。 */
export function selectMark(cur: ReadonlySet<string>, m: Mark, add: boolean): Set<string> {
  const ids = m.refs.map(refId);
  if (!add) return new Set(ids);
  const next = new Set(cur);
  if (markSelected(m, cur)) for (const i of ids) next.delete(i);
  else for (const i of ids) next.add(i);
  return next;
}

/** anim に今もあるキーだけを残す。 */
export function pruneSelection(anim: RigAnimation, sel: ReadonlyMap<string, KeyRef>): Map<string, KeyRef> {
  const have = new Set<string>();
  for (const tr of anim.tracks) for (const k of tr.keys) have.add(`${tr.bone}|${tr.prop}|${k.t.toFixed(6)}`);
  const out = new Map<string, KeyRef>();
  for (const [id, r] of sel) if (have.has(id)) out.set(id, r);
  return out;
}

// ---- ドラッグ ----------------------------------------------------------------------------------
/**
 * 印を dxPx 動かしたときのずらし（秒）。押した印の時刻 anchorT が KEY_SNAP に吸着し、選んだ全部のキー
 * （minT〜maxT）が 0〜dur に収まるように止める。
 */
export function dragDt(anchorT: number, dxPx: number, dur: number, w: number, minT: number, maxT: number, snap?: SnapFn): number {
  const raw = anchorT + dxPx / pxPerSec(dur, w);
  const snapped = snap ? snap(raw) : snapT(raw, dur);
  const lo = -minT;
  const hi = dur - maxT;
  const dt = snapped - anchorT;
  return Math.min(hi < lo ? lo : hi, Math.max(lo, dt));
}

/** moveKeys が動かした後のキーの指し方（吸着・0〜長さ）。選びの引き継ぎ用。 */
export function movedRef(r: KeyRef, dt: number, dur: number, snap?: SnapFn): KeyRef {
  return { ...r, t: snap ? snap(r.t + dt) : snapT(r.t + dt, dur) };
}

// ---- 上の行を幅で畳む --------------------------------------------------------------------------
export type TopItemId = 'duration' | 'loop' | 'ground' | 'onion' | 'limits' | 'mirror' | 'copy' | 'paste' | 'poses';
/** 左から並ぶ順と幅（px）。右の物から先に `…` へ畳む。名前・「終わる」・`…` は畳まない。 */
export const TOP_ITEMS: readonly { id: TopItemId; w: number }[] = [
  { id: 'duration', w: 96 }, { id: 'loop', w: 72 }, { id: 'ground', w: 56 }, { id: 'onion', w: 72 }, { id: 'limits', w: 72 },
  { id: 'mirror', w: 88 }, { id: 'copy', w: 60 }, { id: 'paste', w: 72 }, { id: 'poses', w: 88 },
];
export const TOP_GAP = 6;
export const TOP_PAD = 8;
export const NAME_MIN_W = 80;
export const DONE_W = 64;
export const MORE_W = 32;

export interface TopPlan { visible: TopItemId[]; folded: TopItemId[]; compact: boolean }

/**
 * 上の行の幅 width で、並べる物と畳む物を決める。
 * COMPACT_W 以下は全部畳む。そうでなければ「名前の最小幅 + 並べる物 + 終わる（+ 畳んだ物があれば `…`）」が入る数まで並べる。
 */
export function planTopRow(width: number): TopPlan {
  const ids = TOP_ITEMS.map((i) => i.id);
  if (width <= COMPACT_W) return { visible: [], folded: ids, compact: true };
  const fits = (n: number): boolean => {
    const items = TOP_ITEMS.slice(0, n);
    const more = n < TOP_ITEMS.length;
    const parts = 1 + items.length + 1 + (more ? 1 : 0);
    const need = TOP_PAD * 2 + NAME_MIN_W + items.reduce((s, i) => s + i.w, 0) + DONE_W + (more ? MORE_W : 0) + (parts - 1) * TOP_GAP;
    return need <= width;
  };
  let n = TOP_ITEMS.length;
  while (n > 0 && !fits(n)) n--;
  return { visible: ids.slice(0, n), folded: ids.slice(n), compact: false };
}

// ---- 目盛り・印のキーボード ----------------------------------------------------------------------
/** 目盛り（slider）のキー → 行き先の時刻。←→ = 1 コマ（1/24 秒）・Home = 0・End = 長さ。対象外のキーは null。 */
export function rulerKeyTarget(key: string, t: number, dur: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return dur;
  if (key === 'ArrowLeft') return Math.min(dur, Math.max(0, t - KEY_SNAP));
  if (key === 'ArrowRight') return Math.min(dur, Math.max(0, t + KEY_SNAP));
  return null;
}

/**
 * 行の中で Tab で入る印（roving tabindex）の添字: 選んでいる印があれば最初のそれ・無ければ今の時刻 curT に一番近い印（同じ距離なら先）。印が無ければ -1。
 */
export function rovingIndex(marks: readonly Mark[], selected: ReadonlySet<string>, curT: number): number {
  if (marks.length === 0) return -1;
  const i = marks.findIndex((m) => markSelected(m, selected));
  if (i >= 0) return i;
  let best = 0;
  let bd = Infinity;
  marks.forEach((m, j) => { const d = Math.abs(m.t - curT); if (d < bd - 1e-9) { best = j; bd = d; } });
  return best;
}

/** 同じ行の前後の印の添字（端では動かない）。 */
export function adjacentMarkIndex(count: number, from: number, dir: -1 | 1): number {
  return Math.min(count - 1, Math.max(0, from + dir));
}

// ---- `…` の小窓の開く向き ----------------------------------------------------------------------
export interface PopPlace { dir: 'up' | 'down'; /** px。入らない時は空きに合わせ、中をその場でスクロール。 */ maxH: number }
/**
 * 小窓の高さ need が、上の空き above・下の空き below（px・ステージの上端／画面の下まで）に入るかで向きを決める。
 * 上に入れば上（今まで通り）・上に入らず下に入れば下・どちらにも入らなければ広い方（maxH をその空きに）。
 */
export function placePop(above: number, below: number, need: number): PopPlace {
  const a = Math.max(0, above);
  const b = Math.max(0, below);
  if (need <= a) return { dir: 'up', maxH: need };
  if (need <= b) return { dir: 'down', maxH: need };
  return a >= b ? { dir: 'up', maxH: Math.floor(a) } : { dir: 'down', maxH: Math.floor(b) };
}
