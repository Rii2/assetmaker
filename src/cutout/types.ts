/**
 * Phase 5（背景の除去と線画）の契約。正本は docs/assetmaker/p345-contract.md の §5。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */
import type { RGB, RGBAImage } from '../core/types.ts';

/** 1 画素 1 バイトのマスク。255 = 残す・0 = 消す。 */
export interface Mask {
  data: Uint8Array;
  width: number;
  height: number;
}

export type CutoutMethod = 'ai' | 'border' | 'pick';
export const CUTOUT_METHOD_META: Record<CutoutMethod, { title: string; sub: string; needsAi?: boolean }> = {
  ai: { title: 'AI', sub: '被写体を見分ける', needsAi: true },
  border: { title: '縁の色', sub: '単色の背景に' },
  pick: { title: '色を選ぶ', sub: '絵をクリックして指定' },
};

/** 色で抜く。colors: 'border' = 四辺で一番多い色 / RGB[] = 選んだ色（1..4 色）。 */
export interface KeyOptions {
  colors: 'border' | RGB[];
  /** 0..100。OKLab の距離 T = tolerance / 100 × 0.35 まで除く。 */
  tolerance: number;
  /** true = 縁からつながっている所だけ（pick では、選んだ色の画素のうち縁とつながっている所）。 */
  contiguous: boolean;
}

/** マスクの仕上げ。 */
export interface MaskRefine {
  /** -5..5 px。負 = 縁を縮める・正 = 広げる。 */
  shift: number;
  /** 0..5 px。切り口のぼかし。 */
  feather: number;
  /** 縁に残った背景の色を除く（アルファは変えない）。 */
  defringe: boolean;
}
export const REFINE_DEFAULT: MaskRefine = { shift: 0, feather: 1, defringe: true };

/** ブラシの 1 筆。points は元画像の画素の x0,y0,x1,y1,…（1 点だけなら点を打つ）。 */
export interface BrushStroke {
  mode: 'erase' | 'restore';
  /** 半径（元画像の画素）。1..200。 */
  radius: number;
  /** 0..1。1 = くっきり。 */
  hardness: number;
  points: number[];
}

export type LineSource = 'inner' | 'outer' | 'both';
export const LINE_SOURCE_META: Record<LineSource, { title: string; sub: string }> = {
  inner: { title: '中の線', sub: '絵の中の主線' },
  outer: { title: '外の輪郭', sub: 'シルエットの縁' },
  both: { title: '両方', sub: '主線と輪郭' },
};

export interface LineArtOptions {
  source: LineSource;
  /** 線とみなす暗さの上限（OKLab の L・0..1）。'auto' は絵ごとに決める。 */
  maxLightness: number | 'auto';
  /** 線とみなす太さの上限（元画像の画素）。'auto' = 長辺 × 1.2%。 */
  maxWidth: number | 'auto';
  /** -3..3 px。線を細く／太くする。 */
  thickness: number;
  /** 0..6 px。これ以下の途切れをつなぐ。 */
  closeGaps: number;
  /** 線の色。'original' = 元の色のまま。 */
  color: RGB | 'original';
  background: 'transparent' | 'white';
  /** outer・both で、外の輪郭の線の太さ（元画像の画素）。1..12。 */
  outlineWidth: number;
}
export const LINEART_DEFAULT: LineArtOptions = {
  source: 'inner', maxLightness: 'auto', maxWidth: 'auto', thickness: 0, closeGaps: 0, color: 'original', background: 'transparent', outlineWidth: 3,
};

export interface LineArtResult {
  /** 線だけの絵（入力と同じ大きさ）。 */
  image: RGBAImage;
  /** 線のマスク（255 = 線）。 */
  mask: Mask;
  resolved: { maxLightness: number; maxWidth: number };
  /** 線が占める割合 0..1。 */
  coverage: number;
  /** 「線が見つかりませんでした」など。 */
  note?: string;
}

export interface MatteInfo {
  engine: string;
  device: 'cpu' | 'gpu';
  ms: number;
}
/** AI の切り抜き。入力と同じ大きさのマスクを返す。失敗は CutoutError。 */
export type MatteFn = (input: RGBAImage, signal?: AbortSignal) => Promise<{ mask: Mask; info: MatteInfo }>;

/** code: 'cancelled' | 'ai_unavailable' | 'too_large' | 'engine_failed' | 'internal' */
export class CutoutError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** AI サーバの /api/matte が受ける入力の上限（画素）。 */
export const MATTE_MAX_PIXELS = 16_000_000;
