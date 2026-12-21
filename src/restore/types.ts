import type { RGBAImage } from '../core/types.ts';

export type RestoreMode = 'illustration' | 'anime' | 'general' | 'pixel';
/**
 * 既定の AI（2026-12-21 から 'anime' = Real-ESRGAN・BSD-3-Clause）。
 * 'illustration'（Real-CUGAN・bilibili/ailab）は元のリポジトリにコードと重みのライセンスの記載が無いので、
 * 商用の仕事で既定にしない（選べば使える）。docs/assetmaker/more-contract.md §1。
 */
export const DEFAULT_RESTORE_MODE: RestoreMode = 'anime';
export type RestoreScale = 2 | 3 | 4; // pixel は 2〜8 の整数（PixelScale）
export type PixelScale = 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type Denoise = 'conservative' | 'none' | 'denoise1' | 'denoise2' | 'denoise3';
export type Device = 'auto' | 'gpu' | 'cpu' | 'browser'; // browser = ブラウザ内の簡易 AI（ESRGAN-slim）

/** AI を走らせ直す必要がある設定。 */
export interface RestoreParams {
  mode: RestoreMode;
  scale: number; // illustration/anime/general: 2|3|4, pixel: 2..8
  denoise: Denoise;
  device: Device;
  model: string | null; // null = モードの既定
}
/** AI を走らせ直さずに掛け直せる仕上げ。 */
export interface FinishParams {
  strength: number; // 0..1 既定 0.7  AI と Mitchell 拡大の混合
  colorLock: boolean; // 既定 true     低い周波数（色と形）を元画像側に固定
  sharpen: number; // 0..1 既定 0
}

export interface FidelityReport {
  verdict: 'ok' | 'warn';
  deltaEMean: number; // OKLab の色差 ×100（1 ≒ 見分けがつく最小）
  deltaEP99: number;
  edgeMissing: number; // 0..1 元にあった輪郭が、結果で消えた・弱まった（1px 以内の最大勾配が 0.7 倍未満）割合
  edgeNew: number; // 0..1 結果にだけある輪郭の割合（描き足し）
  alphaDiff: number; // 0..1 アルファの平均差
  reasons: string[]; // warn の理由（日本語・画面にそのまま出す短い文）
}

export interface RestoreResult {
  image: RGBAImage; // 仕上げ後（元の scale 倍）
  params: RestoreParams;
  finish: FinishParams;
  report: FidelityReport;
  heatmap: RGBAImage; // 元画像と同じ大きさ。差の無い所は透明
  info: { engine: string; model: string; device: 'gpu' | 'cpu' | 'browser' | 'none'; tile: number; seconds: number };
}

export const DEFAULT_FINISH: FinishParams = { strength: 0.7, colorLock: true, sharpen: 0 };

/** 出力の画素数の上限（契約 §4 の limits.max_output_px と同じ）。 */
export const MAX_OUTPUT_PX = 36_000_000;
/** AI サーバに送る入力の画素数の上限（health.limits.max_input_px の既定）。 */
export const MAX_INPUT_PX = 16_000_000;
/** ブラウザ内 AI の出力上限（ai-upscale.ts の MAX_AI_OUTPUT と同じ）。 */
export const MAX_BROWSER_OUTPUT_PX = 8_000_000;

/** 出力の 1 辺の上限（canvas・PNG の実用上の上限）。面積が収まっても、これを超える細長い出力は断る。 */
export const MAX_SIDE_PX = 16_384;

export function outputPixels(w: number, h: number, scale: number): number {
  return w * scale * (h * scale);
}
/** 出力が上限（面積・1 辺）に収まるか。 */
export function fitsLimit(w: number, h: number, scale: number, limit = MAX_OUTPUT_PX): boolean {
  return outputPixels(w, h, scale) <= limit && w * scale <= MAX_SIDE_PX && h * scale <= MAX_SIDE_PX;
}
