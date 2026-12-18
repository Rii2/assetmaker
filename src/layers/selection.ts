// レイヤー一覧の選択の計算（純粋な関数・DOM なし）。
// 行は「上から順」の平らな配列。親は添字（最上位は -1）。選択は行の添字の昇順の配列で持つ。
import type { LayerKind } from './types.ts';

export interface SelRow {
  /** 親（グループ）の行番号。最上位は -1。 */
  parent: number;
  isGroup: boolean;
  /** 自分が消去済みか（親の消去は rowGone が見る）。 */
  deleted: boolean;
  /** グループの開閉（グループでなければ無視）。 */
  open: boolean;
  kind: LayerKind;
  hasPixels: boolean;
}

export interface SelState {
  /** 選んでいる行の添字（昇順・重複なし）。 */
  sel: number[];
  /** Shift で範囲を取るときの起点（最後に押した行）。無ければ -1。 */
  anchor: number;
}

export interface ClickMods { ctrl?: boolean; shift?: boolean }

export interface SelSummary {
  /** 選んでいる行の数（グループを含む）。 */
  rows: number;
  /** 選択が指すレイヤーの数（グループは中身に開く・消去済みを除く・重複は 1 回）。 */
  layers: number;
  /** そのうち加工できる枚数。 */
  processable: number;
}

/** 加工できる種類か（画素を持つ普通のレイヤー）。 */
export const canProcess = (r: SelRow): boolean => !r.isGroup && r.kind === 'raster' && r.hasPixels;

/** 自分か祖先が消去されているか。 */
export function rowGone(rows: readonly SelRow[], i: number): boolean {
  for (let p = i; p >= 0; p = rows[p].parent) if (rows[p].deleted) return true;
  return false;
}

/** 祖先のどれかが畳まれているか。 */
export function collapsedAbove(rows: readonly SelRow[], i: number): boolean {
  for (let p = rows[i].parent; p >= 0; p = rows[p].parent) if (!rows[p].open) return true;
  return false;
}

/** 一覧に見えている行（消去されておらず、畳まれた親の中でもない）。上から順。 */
export function visibleRows(rows: readonly SelRow[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) if (!rowGone(rows, i) && !collapsedAbove(rows, i)) out.push(i);
  return out;
}

/** i の子孫の行番号（深さ優先の並びのまま）。親の添字をたどるので、行が上から順に並んでいなくても正しい。 */
export function descendantsOf(rows: readonly SelRow[], i: number): number[] {
  const out: number[] = [];
  for (let j = 0; j < rows.length; j++) {
    if (j === i) continue;
    for (let p = rows[j].parent; p >= 0; p = rows[p].parent) if (p === i) { out.push(j); break; }
  }
  return out;
}

const uniqSorted = (a: Iterable<number>): number[] => [...new Set(a)].sort((x, y) => x - y);

/** 消去された行・無い行を選択から外す。 */
export function pruneSelection(rows: readonly SelRow[], sel: readonly number[]): number[] {
  return sel.filter((i) => i >= 0 && i < rows.length && !rowGone(rows, i));
}

/** 畳まれて見えなくなった行を選択から外す（畳んだグループ自身は残す）。 */
export function pruneCollapsed(rows: readonly SelRow[], sel: readonly number[]): number[] {
  return pruneSelection(rows, sel).filter((i) => !collapsedAbove(rows, i));
}

/**
 * クリック。
 * - 何も押さない: その 1 行だけ。選ばれている 1 行だけをもう一度押すと解除。
 * - Ctrl(⌘): 足す・外す。
 * - Shift: 起点から押した行までの、見えている行の範囲（Ctrl と一緒なら今の選択に足す）。起点は動かさない。
 */
export function clickSelect(rows: readonly SelRow[], st: SelState, i: number, mods: ClickMods = {}): SelState {
  if (i < 0 || i >= rows.length || rowGone(rows, i)) return st;
  const cur = pruneSelection(rows, st.sel);
  if (mods.shift) {
    const vis = visibleRows(rows);
    const from = st.anchor >= 0 && vis.includes(st.anchor) ? st.anchor : i;
    const a = vis.indexOf(from), b = vis.indexOf(i);
    if (b < 0) return st;
    const range = vis.slice(Math.min(a, b), Math.max(a, b) + 1);
    return { sel: uniqSorted(mods.ctrl ? [...cur, ...range] : range), anchor: from };
  }
  if (mods.ctrl) {
    const has = cur.includes(i);
    return { sel: has ? cur.filter((x) => x !== i) : uniqSorted([...cur, i]), anchor: i };
  }
  if (cur.length === 1 && cur[0] === i) return { sel: [], anchor: i };
  return { sel: [i], anchor: i };
}

/** 見えている行の中で、from の delta 行先（上下の端で止まる）。from が見えていない・-1 のときは先頭（delta>0）か末尾。 */
export function moveCursor(rows: readonly SelRow[], from: number, delta: number): number {
  const vis = visibleRows(rows);
  if (!vis.length) return -1;
  const at = vis.indexOf(from);
  if (at < 0) return delta > 0 ? vis[0] : vis[vis.length - 1];
  return vis[Math.max(0, Math.min(vis.length - 1, at + delta))];
}

/** Shift+↑↓: 起点からカーソルまでを選ぶ。 */
export function extendTo(rows: readonly SelRow[], st: SelState, to: number): SelState {
  return clickSelect(rows, { sel: st.sel, anchor: st.anchor >= 0 ? st.anchor : to }, to, { shift: true });
}

/** 見えている行すべて。 */
export function selectAllRows(rows: readonly SelRow[]): number[] {
  return visibleRows(rows);
}

/**
 * 選択が指すレイヤー（グループは中身に開く・消去済みを除く・重複は 1 回・上から順）。
 * 畳まれていても中身は数える。
 */
export function expandLayers(rows: readonly SelRow[], sel: readonly number[]): number[] {
  const out = new Set<number>();
  for (const i of sel) {
    if (i < 0 || i >= rows.length || rowGone(rows, i)) continue;
    if (!rows[i].isGroup) { out.add(i); continue; }
    for (const j of descendantsOf(rows, i)) if (!rows[j].isGroup && !rowGone(rows, j)) out.add(j);
  }
  return uniqSorted(out);
}

/** 選択が指すレイヤーのうち、加工できる物（上から順）。 */
export function expandTargets(rows: readonly SelRow[], sel: readonly number[]): number[] {
  return expandLayers(rows, sel).filter((i) => canProcess(rows[i]));
}

export function summarize(rows: readonly SelRow[], sel: readonly number[]): SelSummary {
  const live = pruneSelection(rows, sel);
  const layers = expandLayers(rows, live);
  return { rows: live.length, layers: layers.length, processable: layers.filter((i) => canProcess(rows[i])).length };
}
