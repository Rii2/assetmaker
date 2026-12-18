import { bilateral, resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { applyAlpha, bleed, extractAlpha, hasTransparency, scaleAlpha } from './alpha.ts';
import { finish } from './blend.ts';
import { checkFidelity } from './fidelity.ts';
import { pixelUpscale } from './pixelart.ts';
import { fitsLimit, MAX_OUTPUT_PX, type FidelityReport, type FinishParams } from './types.ts';

// worker から呼ぶ重い計算（DOM なし・Node でも走る）。

export interface RestoreState {
  original: RGBAImage;
  /** 透明部分をにじませて埋めた不透明版（AI に見せる・base の元）。 */
  bled: RGBAImage;
  /** 元のアルファ（不透明な画像では null）。 */
  alpha: Uint8ClampedArray | null;
  ai: RGBAImage | null;
  base: RGBAImage | null;
  alphaBig: Uint8ClampedArray | null;
  scale: number;
}

export class SizeLimitError extends RangeError {}

/** 倍率が出力の上限（3,600 万画素）に収まるか確かめ、収まらなければ投げる。 */
export function assertWithinLimit(w: number, h: number, scale: number): void {
  if (!fitsLimit(w, h, scale)) {
    throw new SizeLimitError(`出力が ${(MAX_OUTPUT_PX / 1e6).toFixed(0)}M 画素を超えます（${w * scale}×${h * scale}）`);
  }
}

/** 前処理。prefilterSigma > 0 のとき AI に渡す画像だけノイズを軽くする（bilateral）。 */
export function prepare(original: RGBAImage, scale: number, prefilterSigma: number): { state: RestoreState; aiInput: RGBAImage } {
  assertWithinLimit(original.width, original.height, scale);
  const transparent = hasTransparency(original);
  const bled = transparent ? bleed(original) : original;
  const state: RestoreState = { original, bled, alpha: transparent ? extractAlpha(original) : null, ai: null, base: null, alphaBig: null, scale };
  const aiInput = prefilterSigma > 0 ? bilateral(bled, prefilterSigma) : bled;
  return { state, aiInput };
}

/** AI の出力を受ける。base（Mitchell 拡大）と拡大後のアルファを用意する。 */
export function attachAi(state: RestoreState, ai: RGBAImage): void {
  assertWithinLimit(state.original.width, state.original.height, 1);
  if (ai.width * ai.height > MAX_OUTPUT_PX) throw new SizeLimitError('AI の出力が大きすぎます');
  state.ai = ai;
  state.scale = ai.width / state.original.width;
  state.base = resize(state.bled, ai.width, ai.height);
  state.alphaBig = state.alpha ? scaleAlpha(state.alpha, state.original.width, state.original.height, ai.width, ai.height) : null;
}

/** 仕上げ → アルファを戻す → 忠実度検査。AI の出力は使い回すので、仕上げの調整だけなら何度でも呼べる。 */
export function finalize(state: RestoreState, p: FinishParams): { image: RGBAImage; report: FidelityReport; heatmap: RGBAImage } {
  if (!state.ai || !state.base) throw new Error('AI の出力がありません');
  const image = finish(state.base, state.ai, p, { scale: state.scale });
  applyAlpha(image, state.alphaBig);
  const { report, heatmap } = checkFidelity(state.original, image);
  return { image, report, heatmap };
}

/** ドット絵: 最近傍の整数倍。AI も混合も使わず、元の画素がそのまま並ぶので検査は恒等（ずれ 0）。 */
export function pixelResult(original: RGBAImage, k: number): { image: RGBAImage; report: FidelityReport; heatmap: RGBAImage } {
  assertWithinLimit(original.width, original.height, k);
  const image = pixelUpscale(original, k);
  const report: FidelityReport = { verdict: 'ok', deltaEMean: 0, deltaEP99: 0, edgeMissing: 0, edgeNew: 0, alphaDiff: 0, reasons: [] };
  const heatmap: RGBAImage = { data: new Uint8ClampedArray(original.width * original.height * 4), width: original.width, height: original.height };
  return { image, report, heatmap };
}
