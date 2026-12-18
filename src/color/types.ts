/**
 * Phase 3（色の管理）の契約。正本は docs/assetmaker/p345-contract.md の §3。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */
import type { ColorProtect, QuantizerId, RGB, RGBAImage } from '../core/types.ts';

export const MAX_COLORS = 256;
export const COLOR_COUNTS = [4, 8, 16, 32, 64, 128, 256] as const;

export const QUANTIZER_IDS: readonly QuantizerId[] = ['kmeans', 'median-cut', 'octree', 'wu'];
export const QUANTIZER_META: Record<QuantizerId, { title: string; sub: string }> = {
  kmeans: { title: 'K-Means', sub: '色のまとまりを追う（既定）' },
  'median-cut': { title: 'Median Cut', sub: '色の広がりを半分ずつ' },
  octree: { title: 'Octree', sub: '速い・色数が多いとき' },
  wu: { title: 'Wu', sub: 'ばらつきを最小に' },
};

export const PROTECT_KEYS: readonly (keyof ColorProtect)[] = ['outline', 'skin', 'shadow', 'highlight', 'alpha', 'gradient'];
export const PROTECT_META: Record<keyof ColorProtect, { title: string; sub: string }> = {
  outline: { title: '輪郭の色', sub: '線の色を塗りに混ぜない' },
  skin: { title: '肌の色', sub: '肌と肌の影を分けて残す' },
  shadow: { title: '影の色', sub: '暗い色をひとつに潰さない' },
  highlight: { title: 'ハイライト', sub: '小さな明るい色を残す' },
  alpha: { title: '透明の縁', sub: '半透明の色を数に入れない' },
  gradient: { title: 'グラデーション', sub: 'なだらかな面に色を多く割く' },
};

/** 保存したパレット。colors は '#rrggbb'（小文字）で 2..256 色。 */
export interface SavedPalette {
  id: string;
  name: string;
  colors: string[];
  createdAt: number;
}

export type PaletteFormat = 'json' | 'gpl' | 'ase' | 'hex';
export const PALETTE_FORMAT_META: Record<PaletteFormat, { title: string; ext: string; mime: string }> = {
  json: { title: 'JSON', ext: 'json', mime: 'application/json' },
  gpl: { title: 'GIMP（.gpl）', ext: 'gpl', mime: 'text/plain' },
  ase: { title: 'Adobe（.ase）', ext: 'ase', mime: 'application/octet-stream' },
  hex: { title: 'HEX の一覧（.hex）', ext: 'hex', mime: 'text/plain' },
};
export class PaletteParseError extends Error {}

/** 画像をそのままの大きさで減色する（ベクター化はしない）。比べる・一括で当てる・試験が使う。 */
export interface ReduceOptions {
  /** 2..256。fixedPalette があれば無視。 */
  colors: number;
  quantizer?: QuantizerId;
  protect?: ColorProtect;
  fixedPalette?: RGB[];
  /** true = 縁の中間色を残す（既定）。false = 全画素をパレットの色にする。 */
  keepEdges?: boolean;
}
export interface ReduceResult {
  image: RGBAImage;
  /** 使われた色。share = 不透明な画素に占める割合。多い順。 */
  palette: { r: number; g: number; b: number; share: number }[];
  /** 入力との色の差（OKLab の距離 × 100 の平均。不透明な画素だけ）。小さいほど元に近い。 */
  error: number;
  ms: number;
}

// ---- 色のパネルの worker（src/color/worker.ts）とのやりとり ----
export type ColorRequest =
  | { id: number; type: 'compare'; image: RGBAImage; colors: number; protect?: ColorProtect; maxSide: number }
  | { id: number; type: 'reduce'; image: RGBAImage; options: ReduceOptions }
  | { id: number; type: 'cancel'; target: number };
export type ColorReply =
  | { id: number; type: 'compare'; entries: { quantizer: QuantizerId; result: ReduceResult }[] }
  | { id: number; type: 'reduce'; result: ReduceResult }
  | { id: number; type: 'cancel' }
  | { id: number; type: 'error'; message: string; code?: 'cancelled' | 'too_large' | 'internal' };

/** 一括で当てるときの上限。 */
export const BATCH_MAX_FILES = 50;
export const BATCH_MAX_PIXELS = 24_000_000;
