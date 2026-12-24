// スタジオのタイムラインの純粋な計算（DOM を触らない・Node で試験できる）。画面は ui-timeline.ts。
// 時刻 ↔ x の写し・目盛り・行（口・全部・区分・骨・絵）・キーの印のまとめ・当たり判定・ドラッグの吸着・上の行を幅で畳む決め。
// 拡大と送りは timeline-axis.ts・四角の選びと選びの帯は timeline-select.ts・口の塊と合図と絵の行の中身は timeline-lanes.ts。
import { labelFor } from './family.ts';
import { listRefs, refId } from './key-ops.ts';
import { rowId } from './key-rows.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { AnyRef, SlotRowKind } from './pose-types.ts';
import type { RigAnimation, RigFamily, RigView } from './types.ts';

export { refId } from './key-ops.ts';

// ---- 大きさ（px）------------------------------------------------------------------------------
export const TOP_H = 32;
/** 見えている範囲の帯（上の行と目盛りの間）。 */
export const BAR_H = 10;
export const RULER_H = 16;
export const ROW_H = 24;
/** 音の行（波形）と、絵の行（名前と種類の 2 行）。 */
export const SOUND_H = 32;
export const SLOT_H = 28;
/** 高さを決めていない時の、全体の高さの上限（上の行 + 範囲の帯 + 目盛り + 行 8 つ）。越えたら行の所がその場でスクロール。 */
export const OPEN_MAX_H = 250;
/** 畳んだ時の全体（上の行 + 範囲の帯 + 目盛り + 全部の行）。利用者が決められる高さの下限でもある。 */
export const CLOSED_H = TOP_H + BAR_H + RULER_H + ROW_H;
/** 再生の帯（ステージの下）と、高さを広げても絵に残す高さ。 */
export const BAND_H = 44;
export const KEEP_STAGE_H = 160;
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

/** 絵の行が指す所。 */
export interface SlotRowAt { slot: string; kind: SlotRowKind }
export interface Row {
  /** 'mouth' | 'all' | 'g:<区分>' | 'b:<骨>' | 's:<スロット>|<種類>' */
  id: string;
  kind: 'mouth' | 'all' | 'group' | 'bone' | 'slot';
  label: string;
  /** 2 行目の小さな字（絵の行の種類）。 */
  sub?: string;
  /** 印をまとめる骨（all は全部）。 */
  bones: readonly string[];
  /** 区分・全部だけ。 */
  expandable: boolean;
  expanded: boolean;
  /** 字下げ（0・1・2）。 */
  depth: 0 | 1 | 2;
  /** 口の行と絵の行だけ。 */
  slot?: SlotRowAt;
}
/** 絵の区分の id（openGroups と行の id に使う）。 */
export const SLOTS_GROUP = 'slots';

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
  /** 口の絵のキーがあるか（口の行を出す）。 */
  mouth?: boolean;
  /** キーのある絵の行（口の絵は除く）。label = スロットの画面名・sub = 種類の名前。 */
  slots?: readonly (SlotRowAt & { label: string; sub: string })[];
}

/** 行の並び:（あれば）口 → 全部 →（開いていれば）区分 →（開いていれば）骨・絵。 */
export function buildRows(o: RowOpts): Row[] {
  const rows: Row[] = [];
  if (o.mouth && !o.compact) rows.push({ id: 'mouth', kind: 'mouth', label: '口', bones: [], expandable: false, expanded: false, depth: 0, slot: { slot: 'mouth', kind: 'swap' } });
  rows.push({
    id: 'all', kind: 'all', label: '全部', bones: ALL_BONES, expandable: !o.compact, expanded: !o.compact && o.openAll, depth: 0,
  });
  if (o.compact || !o.openAll) return rows;
  for (const g of GROUPS) {
    const open = o.openGroups.has(g.id);
    rows.push({ id: `g:${g.id}`, kind: 'group', label: groupLabel(o.view, g.id, o.family), bones: g.bones, expandable: true, expanded: open, depth: 1 });
    if (!open) continue;
    for (const b of g.bones) rows.push({ id: `b:${b}`, kind: 'bone', label: o.boneName(b), bones: [b], expandable: false, expanded: false, depth: 2 });
  }
  if (o.slots?.length) {
    const open = o.openGroups.has(SLOTS_GROUP);
    rows.push({ id: `g:${SLOTS_GROUP}`, kind: 'group', label: '絵', bones: [], expandable: true, expanded: open, depth: 1 });
    if (open) for (const { slot, kind, label, sub } of o.slots) rows.push({ id: `s:${slot}|${kind}`, kind: 'slot', label, sub, bones: [], expandable: false, expanded: false, depth: 2, slot: { slot, kind } });
  }
  return rows;
}

/** 高さを決めていない時の全体の高さ（上の行 + 範囲の帯 + 目盛り + 行）。more = 24 px の行のほかに要る高さ（音の行など）。OPEN_MAX_H までで、越えたらスクロール。 */
export function totalHeight(rowCount: number, more = 0): number {
  return Math.min(OPEN_MAX_H, TOP_H + BAR_H + RULER_H + rowCount * ROW_H + more);
}
/** 利用者が決めた高さ want を、ステージ全体の高さ rootH の中で使える所に収める（絵を KEEP_STAGE_H 残す。畳んだ時の高さより小さくはしない）。 */
export function fitHeight(want: number, rootH: number): number {
  const w = Number.isFinite(want) ? want : OPEN_MAX_H;
  return Math.round(Math.max(CLOSED_H, Math.min(w, rootH - BAND_H - KEEP_STAGE_H)));
}

/** 骨の画面名: family.ts の名前を向きに合わせる。 */
export function boneNameFor(view: RigView, defName: string): string {
  return labelFor(view, defName);
}

// ---- キーの印 ----------------------------------------------------------------------------------
export interface Mark<R extends AnyRef = AnyRef> {
  t: number;
  /** この行のキー（同じ時刻のものをまとめた）。 */
  refs: R[];
  /** まとめたキーの補間。全部同じならその値・違えば 'mixed'。補間しないキー（絵・描く順）だけなら 'step'。 */
  ease: string;
}
export type BoneRef = Extract<AnyRef, { kind: 'bone' }>;
/** 印にする前の、キー 1 つ。ease が null の物（補間しないキー）は、ほかと一緒の印の補間を変えない。 */
export interface KeyAt<R extends AnyRef = AnyRef> { ref: R; ease: string | null }

/** キーを、同じ時刻（1e-6 以内）で 1 つの印にまとめる（時刻の昇順）。 */
export function groupMarks<R extends AnyRef>(keys: readonly KeyAt<R>[]): Mark<R>[] {
  const out: Mark<R>[] = [];
  /** out の最後の印の、補間するキーの補間（まだ 1 つも無ければ null）。 */
  let ease: string | null = null;
  const close = (): void => { if (out.length) out[out.length - 1].ease = ease ?? 'step'; };
  for (const k of [...keys].sort((a, b) => a.ref.t - b.ref.t)) {
    const last = out[out.length - 1];
    if (last && k.ref.t - last.t <= EPS) {
      last.refs.push(k.ref);
      if (k.ease !== null) ease = ease === null || ease === k.ease ? k.ease : 'mixed';
    } else { close(); out.push({ t: k.ref.t, refs: [k.ref], ease: '' }); ease = k.ease; }
  }
  close();
  return out;
}
/** bones に含まれる骨のキー。 */
export function boneKeys(anim: RigAnimation, bones: readonly string[]): KeyAt<BoneRef>[] {
  const set = new Set(bones), out: KeyAt<BoneRef>[] = [];
  for (const tr of anim.tracks) {
    if (!set.has(tr.bone)) continue;
    for (const k of tr.keys) out.push({ ref: { kind: 'bone', bone: tr.bone, prop: tr.prop, t: k.t }, ease: k.ease ?? 'inOut' });
  }
  return out;
}
/** bones に含まれる骨のキーの印。 */
export const buildMarks = (anim: RigAnimation, bones: readonly string[]): Mark<BoneRef>[] => groupMarks(boneKeys(anim, bones));

/** x（時間軸の左端から。拡大している時は帯の左端から、w = 帯の幅）に一番近い印（HIT_TOL px 以内）。無ければ null。同じ距離なら先の物。 */
export function hitMark<M extends { readonly t: number }>(marks: readonly M[], x: number, dur: number, w: number, tol = HIT_TOL): M | null {
  let best: M | null = null;
  let bd = Infinity;
  for (const m of marks) {
    const d = Math.abs(timeToX(m.t, dur, w) - x);
    if (d <= tol && d < bd - 1e-9) { best = m; bd = d; }
  }
  return best;
}

/** 印 m の中の全部のキーが選ばれているか。 */
export function markSelected(m: Pick<Mark, 'refs'>, selected: { has(id: string): boolean }): boolean {
  return m.refs.length > 0 && m.refs.every((r) => selected.has(refId(r)));
}

/** 印 m の中のキーの、一部だけが選ばれているか（畳んだ行にも、中の行で選んだ物があると分かるように）。 */
export function markPart(m: Pick<Mark, 'refs'>, selected: ReadonlySet<string>): boolean {
  if (m.refs.length < 2 || !selected.size) return false;
  const n = m.refs.filter((r) => selected.has(refId(r))).length;
  return n > 0 && n < m.refs.length;
}

/** 選びの作り直し: 押した印 m を選ぶ（add = Shift・全部選ばれていれば外す・そうでなければ足す）。 */
export function selectMark(cur: ReadonlySet<string>, m: Pick<Mark, 'refs'>, add: boolean): Set<string> {
  const ids = m.refs.map(refId);
  if (!add) return new Set(ids);
  const next = new Set(cur);
  if (markSelected(m, cur)) for (const i of ids) next.delete(i);
  else for (const i of ids) next.add(i);
  return next;
}

/** anim に今もあるキーだけを残す。 */
export function pruneSelection<R extends AnyRef>(anim: RigAnimation, sel: ReadonlyMap<string, R>): Map<string, R> {
  const have = new Set(listRefs(anim).map(refId));
  const out = new Map<string, R>();
  for (const [id, r] of sel) if (have.has(id)) out.set(id, r);
  return out;
}
/** refs の居る行の、キーの時刻の並びが、a と b で同じか。違えば、同じ時刻の印でも、別のキーを指していることがある（元に戻した後の選び）。 */
export function sameKeyTimes(a: RigAnimation, b: RigAnimation, refs: readonly AnyRef[]): boolean {
  const rows = new Set(refs.map(rowId)), timesOf = (m: RigAnimation): string => listRefs(m).filter((r) => rows.has(rowId(r))).map(refId).sort().join();
  return timesOf(a) === timesOf(b);
}

// ---- ドラッグ ----------------------------------------------------------------------------------
/**
 * 印を dxPx 動かしたときのずらし（秒）。押した印の時刻 anchorT が KEY_SNAP に吸着し、選んだ全部のキー
 * （minT〜maxT）が 0〜dur に収まるように止める。w = 時間軸の幅（拡大している時は帯の幅）。
 */
export function dragDt(anchorT: number, dxPx: number, dur: number, w: number, minT: number, maxT: number, snap?: SnapFn): number {
  const raw = anchorT + dxPx / pxPerSec(dur, w);
  const snapped = snap ? snap(raw) : snapT(raw, dur);
  const lo = -minT;
  const hi = dur - maxT;
  const dt = snapped - anchorT;
  return Math.min(hi < lo ? lo : hi, Math.max(lo, dt));
}

// ---- 上の行を幅で畳む --------------------------------------------------------------------------
export type TopItemId = 'duration' | 'loop' | 'ground' | 'finish' | 'graph' | 'onion' | 'copy' | 'paste' | 'poses' | 'limits' | 'trail' | 'mirror';
/** 左から並ぶ順と幅（px）。右の物から先に `…` へ畳む。名前・「終わる」・`…` は畳まない（`…` には、いつも入る物があるので、いつも出す）。 */
export const TOP_ITEMS: readonly { id: TopItemId; w: number }[] = [
  { id: 'duration', w: 96 }, { id: 'loop', w: 72 }, { id: 'ground', w: 56 }, { id: 'finish', w: 72 }, { id: 'graph', w: 60 }, { id: 'onion', w: 72 },
  { id: 'copy', w: 60 }, { id: 'paste', w: 72 }, { id: 'poses', w: 88 }, { id: 'limits', w: 72 }, { id: 'trail', w: 60 }, { id: 'mirror', w: 88 },
];
export const TOP_GAP = 6;
export const TOP_PAD = 8;
export const NAME_MIN_W = 80;
export const DONE_W = 64;
export const MORE_W = 32;

export interface TopPlan { visible: TopItemId[]; folded: TopItemId[]; compact: boolean }

/**
 * 上の行の幅 width で、並べる物と畳む物を決める。
 * COMPACT_W 以下は全部畳む。そうでなければ「名前の最小幅 + 並べる物 + `…` + 終わる」が入る数まで並べる。
 */
export function planTopRow(width: number): TopPlan {
  const ids = TOP_ITEMS.map((i) => i.id);
  if (width <= COMPACT_W) return { visible: [], folded: ids, compact: true };
  const fits = (n: number): boolean => {
    const items = TOP_ITEMS.slice(0, n);
    const parts = 1 + items.length + 2;
    const need = TOP_PAD * 2 + NAME_MIN_W + items.reduce((s, i) => s + i.w, 0) + MORE_W + DONE_W + (parts - 1) * TOP_GAP;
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
export function rovingIndex(marks: readonly Pick<Mark, 't' | 'refs'>[], selected: { has(id: string): boolean }, curT: number): number {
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
