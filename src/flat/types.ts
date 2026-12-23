// 線画の自動下塗りの型と既定（契約 docs/assetmaker/flat-contract.md）。DOM なし。
import type { RGBAImage } from '../core/types.ts';

/** 面 0 = どの面でもない（絵の外・点ほどの塊だけの絵）。1.. が面。 */
export type Labels = Uint16Array;
/** 面の数の上限。越えるときは「小さい面をまとめる」を自動で大きくする。 */
export const MAX_REGIONS = 600;

export interface FlatOptions {
  /** この幅（元の絵の画素）までの線のすき間は、色を通さない。'auto' は絵の大きさから。 */
  gap: number | 'auto';
  /** 1 辺がこの長さ（元の絵の画素）の四角より小さい面は、隣にまとめる。'auto' は絵の大きさから。 */
  small: number | 'auto';
  /** 0..1。この濃さから線とみなす。 */
  ink: number;
}
export const FLAT_DEFAULT: FlatOptions = { gap: 'auto', small: 'auto', ink: 0.3 };
export const GAP_MAX = 80;
export const SMALL_MAX = 60;
export const autoGap = (w: number, h: number): number => Math.min(GAP_MAX, Math.max(6, Math.round(Math.max(w, h) * 0.009)));
export const autoSmall = (w: number, h: number): number => Math.min(SMALL_MAX, Math.max(3, Math.round(Math.max(w, h) * 0.004)));

/** 「区切る」の 1 筆。points は元の絵の画素の x0,y0,x1,y1,…。 */
export interface Fence { points: number[]; /** 半径（画素）。 */ radius: number }

export interface Region {
  area: number;
  /** 線の下へ広げた後の範囲（x1・y1 は含まない）。 */
  x0: number; y0: number; x1: number; y1: number;
  /** 線の下へ広げる前の、面の中のいちばん広い所の 1 点（小さい面でもここを押せば当たる）。 */
  cx: number; cy: number;
  /** 絵の四隅につながる（= 背景とみなす）。 */
  corner: boolean;
}
export interface Segmentation {
  width: number; height: number;
  labels: Labels;
  /** regions[i] が面 i + 1。広い順。 */
  regions: Region[];
  /** 'auto' を直した後の値。 */
  resolved: { gap: number; small: number };
}

/** 線の取り出し方。white = 白い紙の線画・clear = 透明な地の線画・picture = 色の付いた絵から線を取り出した。 */
export type LineKind = 'white' | 'clear' | 'picture';
export interface LineSheet {
  kind: LineKind;
  /** 線だけの絵（透明な地）。PSD の「線画」になる。 */
  line: RGBAImage;
  /** 線の濃さ 0..255。面を分ける壁はここから作る。 */
  ink: Uint8Array;
  /** 絵の外（透明な所）。picture で透明な所があるときだけ。塗らない。 */
  outside: Uint8Array | null;
}
export interface Rgb { r: number; g: number; b: number }
