/**
 * Phase 4（ベクターの最適化）の契約。正本は docs/assetmaker/p345-contract.md の §4。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */

export interface OptimizeOptions {
  /** 節点の削減の強さ 0..1（0 = しない）。許す誤差 = simplify² × 1.5（元画像の画素）。 */
  simplify: number;
  /** 曲線の滑らかさ 0..1。隣り合う曲線をまとめ直すときに許す誤差への上乗せ（+ smooth × 1.0 画素）。 */
  smooth: number;
  /** これより鋭い角（度・内角）は角として残す。90..175。 */
  cornerAngle: number;
  /** これより小さい図形（元画像の画素²）を除く。0 = しない。 */
  minArea: number;
  /** 座標の小数の桁 0..3（今までの出力は 2）。 */
  precision: number;
  /** 同じ形・同じ色の重なった図形を 1 つにする。 */
  dedupe: boolean;
  /** 重なり順で隣り合う同じ色の図形を 1 つの path にまとめる（見た目が変わらないときだけ）。 */
  mergeSameColor: boolean;
  /** ほぼまっすぐな曲線を直線にする。 */
  straighten: boolean;
  /** 閉じていない path を閉じ、点が足りない・面積が無い path を除く。 */
  repair: boolean;
}

export type OptimizePresetId = 'light' | 'standard' | 'strong';
export const OPTIMIZE_PRESETS: Record<OptimizePresetId, OptimizeOptions> = {
  light: { simplify: 0.25, smooth: 0, cornerAngle: 135, minArea: 0, precision: 2, dedupe: true, mergeSameColor: true, straighten: true, repair: true },
  standard: { simplify: 0.5, smooth: 0.2, cornerAngle: 130, minArea: 2, precision: 2, dedupe: true, mergeSameColor: true, straighten: true, repair: true },
  strong: { simplify: 0.8, smooth: 0.5, cornerAngle: 120, minArea: 8, precision: 1, dedupe: true, mergeSameColor: true, straighten: true, repair: true },
};
export const OPTIMIZE_PRESET_META: Record<OptimizePresetId, { title: string; sub: string }> = {
  light: { title: '弱', sub: '形はそのまま' },
  standard: { title: '標準', sub: '軽さと形の両立' },
  strong: { title: '強', sub: 'できるだけ軽く' },
};

export interface VectorSize {
  /** アンカーポイントの数（M と L と C を 1 つずつ数える。Z は数えない）。 */
  nodes: number;
  /** path の数（図形の数）。 */
  shapes: number;
  /** toSVG の出力の UTF-8 バイト数。 */
  bytes: number;
}

export interface OptimizeReport {
  before: VectorSize;
  after: VectorSize;
  removed: { anchors: number; duplicates: number; tiny: number; merged: number; repaired: number; straightened: number };
  ms: number;
}

/** 最適化の前後を同じ大きさで描いて比べた差。 */
export interface OptimizeDiff {
  /** RGB の差の平均（0..255）。 */
  mean: number;
  /** 99 パーセンタイル。 */
  p99: number;
  /** 差が 24 を超える画素の割合 0..1。 */
  changed: number;
  /** しきい値を超えたときの一言（「形が変わっています（2.4%）」）。超えていなければ null。 */
  warn: string | null;
}
/** これを超えたら警告。 */
export const DIFF_WARN = { mean: 1.5, changed: 0.02 } as const;
