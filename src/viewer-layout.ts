// 表示部（viewer.ts）の計算だけを DOM から切り離した物。並べ方・全体表示・にじませるか・格子を出すか・カーソルの文言。
// ここは DOM を触らない（node の試験で動く）。

export interface Rect { x: number; y: number; w: number; h: number }
export type PaneKind = 'single' | 'h' | 'v';
export interface PaneLayout {
  kind: PaneKind;
  /** [前の面, 後の面]。single は両方とも表示部の全体。座標は表示部の左上が原点。 */
  panes: [Rect, Rect];
}
export interface View { z: number; tx: number; ty: number }

/** 並べるとき、この幅（px）以上なら左右・未満なら上下。 */
export const SIDE_MIN_WIDTH = 560;
/** 2 面の境（px）。 */
export const SIDE_GAP = 1;
/** 画素の格子を出す最小の拡大率。 */
export const GRID_MIN_ZOOM = 8;
/** 並べる（side）のとき、後の面があるか（結果が無ければ元と同じ 1 面）。 */
export function layoutFor(vw: number, vh: number, side: boolean): PaneLayout {
  const full: Rect = { x: 0, y: 0, w: vw, h: vh };
  if (!side) return { kind: 'single', panes: [full, full] };
  if (vw >= SIDE_MIN_WIDTH) {
    const a = Math.floor((vw - SIDE_GAP) / 2);
    return { kind: 'h', panes: [{ x: 0, y: 0, w: a, h: vh }, { x: a + SIDE_GAP, y: 0, w: vw - a - SIDE_GAP, h: vh }] };
  }
  const a = Math.floor((vh - SIDE_GAP) / 2);
  return { kind: 'v', panes: [{ x: 0, y: 0, w: vw, h: a }, { x: 0, y: a + SIDE_GAP, w: vw, h: vh - a - SIDE_GAP }] };
}

/** 表示部の点がどちらの面か（0 = 前・1 = 後）。single は 0。境は後の面。 */
export function paneIndexAt(layout: PaneLayout, x: number, y: number): 0 | 1 {
  if (layout.kind === 'h') return x >= layout.panes[1].x ? 1 : 0;
  if (layout.kind === 'v') return y >= layout.panes[1].y ? 1 : 0;
  return 0;
}

/** 全体表示（1 面に収まる大きさ）。tx, ty は面の左上が原点。単独は左右 32・並べるは左右 16（面ごと）。上下は浮いている道具の分。 */
export function fitView(pane: { w: number; h: number }, img: { w: number; h: number }, kind: PaneKind): View | null {
  if (!img.w || !img.h || pane.w <= 0 || pane.h <= 0) return null;
  const padX = kind === 'single' ? 32 : 16;
  const padTop = kind === 'v' ? 52 : 64;
  const padBottom = kind === 'v' ? 52 : 64;
  const z = Math.max(Math.min((pane.w - padX * 2) / img.w, (pane.h - padTop - padBottom) / img.h, 8), 0.01);
  return { z, tx: (pane.w - img.w * z) / 2, ty: padTop + (pane.h - padTop - padBottom - img.h * z) / 2 };
}

/** 面の大きさが変わっても、面の中央にある画素を保つ。 */
export function recenter(v: View, from: { w: number; h: number }, to: { w: number; h: number }): View {
  if (!v.z) return v;
  const px = (from.w / 2 - v.tx) / v.z;
  const py = (from.h / 2 - v.ty) / v.z;
  return { z: v.z, tx: to.w / 2 - px * v.z, ty: to.h / 2 - py * v.z };
}

/** 面の中の点（面の左上が原点）→ 画像の画素（小数）。 */
export function paneToImage(v: View, x: number, y: number): { x: number; y: number } {
  return { x: (x - v.tx) / (v.z || 1), y: (y - v.ty) / (v.z || 1) };
}

/**
 * 要素（画像の大きさ W×H・表示部の (ox, oy) に置く）を面 pane の中だけに切る clip-path inset（要素の中の px。上・右・下・左）。
 * clip-path は要素の座標系で効くので、面の辺を要素の中へ直す。面が絵より大きい辺は 0。
 */
export function clipInset(pane: Rect, ox: number, oy: number, W: number, H: number): [number, number, number, number] {
  return [
    Math.max(0, pane.y - oy),
    Math.max(0, oy + H - (pane.y + pane.h)),
    Math.max(0, ox + W - (pane.x + pane.w)),
    Math.max(0, pane.x - ox),
  ].map((n) => Math.round(n * 100) / 100) as [number, number, number, number];
}

/** 絵の 1 画素が画面の何 px か → にじませないか。切（既定）は 2 px 以上・入は 1 px 以上。 */
export function shouldPixelate(screenPxPerPixel: number, pixelMode: boolean): boolean {
  return screenPxPerPixel >= (pixelMode ? 1 : 2);
}

/** 画素の格子を出すか。画素表示が入のとき、8 倍以上。 */
export function showGrid(z: number, pixelMode: boolean): boolean {
  return pixelMode && z >= GRID_MIN_ZOOM;
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, '0');

/** カーソルの文言。color = 前の面の画素（RGBA）。無ければ位置だけ。例: `x 123  y 45  #AABBCC`。 */
export function formatCursor(pt: { x: number; y: number } | null, color: readonly [number, number, number, number] | null): string {
  if (!pt) return '';
  const head = `x ${pt.x}  y ${pt.y}`;
  if (!color) return head;
  const [r, g, b, a] = color;
  if (a <= 0) return `${head}  透明`;
  const base = `${head}  #${hex2(r)}${hex2(g)}${hex2(b)}`;
  if (a >= 255) return base;
  return `${base} ${Math.max(1, Math.min(99, Math.round((a / 255) * 100)))}%`;
}

/** 画像（RGBA）の画素。範囲の外・画像が無いときは null。 */
export function pixelAt(img: { width: number; height: number; data: ArrayLike<number> } | null, x: number, y: number): [number, number, number, number] | null {
  if (!img || x < 0 || y < 0 || x >= img.width || y >= img.height) return null;
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]];
}
