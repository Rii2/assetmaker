import { bilateral, resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { applyAlpha, bleed, extractAlpha, hasTransparency, scaleAlpha } from './alpha.ts';
import { finish } from './blend.ts';
import { checkFidelity } from './fidelity.ts';
import { pixelUpscale } from './pixelart.ts';
import { fitsLimit, MAX_OUTPUT_PX, MAX_SIDE_PX, type FidelityReport, type FinishParams } from './types.ts';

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

/** 倍率が出力の上限（3,600 万画素・1 辺 16,384px）に収まるか確かめ、収まらなければ投げる。 */
export function assertWithinLimit(w: number, h: number, scale: number): void {
  if (!fitsLimit(w, h, scale)) {
    if (w * scale > MAX_SIDE_PX || h * scale > MAX_SIDE_PX) {
      throw new SizeLimitError(`出力の 1 辺が ${MAX_SIDE_PX.toLocaleString('en-US')}px を超えます（${w * scale}×${h * scale}）`);
    }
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
  if (ai.width * ai.height > MAX_OUTPUT_PX || ai.width > MAX_SIDE_PX || ai.height > MAX_SIDE_PX) throw new SizeLimitError('AI の出力が大きすぎます');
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

/**
 * worker が持つ状態。表示中の結果の元（state）と、実行中の準備（pending）を分けて持つ。
 * 再実行が失敗・中止されても state は壊れず、仕上げの掛け直しが前の結果のまま使える。
 * pending は commit('pending') で state になる（finish が成功した時）。
 */
export class RestoreSession {
  private state: RestoreState | null = null;
  private pending: RestoreState | null = null;

  hasResult(): boolean { return this.state !== null; }
  hasPending(): boolean { return this.pending !== null; }

  prepare(original: RGBAImage, scale: number, prefilterSigma: number): RGBAImage {
    this.pending = null;
    const { state, aiInput } = prepare(original, scale, prefilterSigma);
    this.pending = state;
    return aiInput;
  }
  attachAi(ai: RGBAImage): void {
    if (!this.pending) throw new Error('先に prepare が要ります');
    attachAi(this.pending, ai);
  }
  finish(p: FinishParams, target: 'pending' | 'current' = 'current'): { image: RGBAImage; report: FidelityReport; heatmap: RGBAImage } {
    const t = target === 'pending' ? this.pending : this.state;
    if (!t) throw new Error('先に prepare が要ります');
    return finalize(t, p);
  }
  /** finish('pending') が成功し、結果を受け取れたあとに呼ぶ。 */
  commit(): void {
    if (this.pending) { this.state = this.pending; this.pending = null; }
  }
  pixel(original: RGBAImage, k: number): { image: RGBAImage; report: FidelityReport; heatmap: RGBAImage } {
    return pixelResult(original, k);
  }
  /** ドット絵の結果を受け取れたあと: AI の元は要らない。 */
  commitPixel(): void { this.state = null; this.pending = null; }
  discard(): void { this.pending = null; }
  drop(): void { this.state = null; this.pending = null; }
}
