/** Path command opcodes used in the packed path buffers. */
export const CMD_M = 0; // M x y
export const CMD_L = 1; // L x y
export const CMD_C = 2; // C x1 y1 x2 y2 x y
export const CMD_Z = 3; // Z

export type Layering = 'stacked' | 'cutouts';

/** パレットの作り方（Phase 3）。'kmeans' が今までの方式。 */
export type QuantizerId = 'kmeans' | 'median-cut' | 'octree' | 'wu';

/**
 * 色の保護（Phase 3）。減色でまとめられやすい色に、パレットの枠を先に取っておく。
 * outline = 輪郭の色 / skin = 肌の色 / shadow = 影の色 / highlight = ハイライト /
 * alpha = 半透明の縁の色を学習に使わない / gradient = グラデーションに多めに色を割く。
 */
export interface ColorProtect {
  outline?: boolean;
  skin?: boolean;
  shadow?: boolean;
  highlight?: boolean;
  alpha?: boolean;
  gradient?: boolean;
}

export interface VectorizeOptions {
  /** Requested upscale factor; 0 = automatic. */
  upscale: number;
  /** Edge-preserving denoise before tracing (helps photos / JPEG artifacts). */
  denoise: boolean;
  /** Number of colors; 0 = automatic. 2..256 (Phase 3 で上限を 64 から 256 へ). */
  colors: number;
  /** Regions smaller than this many source pixels are merged into a neighbour. */
  speckle: number;
  /** Curve fitting tolerance in source pixels. Higher = smoother, fewer nodes. */
  smoothness: number;
  /** Interior angle in degrees below which a bend is kept as a sharp corner. */
  cornerAngle: number;
  layering: Layering;
  /** Drop the dominant colour that touches the image border. */
  removeBackground: boolean;
  /**
   * Split thin dark regions (line art) out as their own `role: 'line'` shapes.
   * Implies cutouts layering. Undefined = off (output identical to before).
   * maxLightness: OKLab L (0..1) upper bound; maxWidth: stroke width in source pixels.
   * 'auto' is resolved per image (see VectorImage.lineArt for the values used).
   */
  lineArt?: { maxLightness: number | 'auto'; maxWidth: number | 'auto' };
  /** パレットの作り方。未指定 = 'kmeans'（出力は今までと 1 バイトも変わらない）。 */
  quantizer?: QuantizerId;
  /** 色の保護。未指定・全部 false = 保護なし（出力は今までと同じ）。 */
  protect?: ColorProtect;
  /** 保存したパレットを当てる: 学習せず、この色だけで減色する（colors・quantizer・protect は無視）。2..256 色。 */
  fixedPalette?: RGB[];
  /** User edits of the quantised palette (merge / remove / recolor). Undefined = none. */
  paletteEdits?: PaletteEdits;
}

export type RGB = { r: number; g: number; b: number };

/** Colours are matched against `VectorImage.basePalette`: exact RGB first, else nearest within OKLab 0.05. */
export interface PaletteEdits {
  /** from の色を into の色に統合 */
  merges: [from: RGB, into: RGB][];
  /** 消去: 接している色に吸収 */
  removes: RGB[];
  /** 表示色の変更（形は変えない） */
  recolors: [from: RGB, to: RGB][];
}

export const DEFAULT_OPTIONS: VectorizeOptions = {
  upscale: 0,
  denoise: false,
  colors: 0,
  speckle: 1,
  smoothness: 0.5,
  cornerAngle: 130,
  layering: 'stacked',
  removeBackground: false,
};

export interface VectorShape {
  /** sRGB colour. */
  r: number;
  g: number;
  b: number;
  /** Packed path commands (see CMD_*), coordinates in source-image pixels. */
  path: Float32Array;
  /** Set only when `lineArt` was requested and this shape holds line-art regions. */
  role?: 'line';
}

export interface VectorImage {
  width: number;
  height: number;
  shapes: VectorShape[];
  palette: { r: number; g: number; b: number; share: number }[];
  /** Working resolution / source resolution. */
  scale: number;
  /** Resolved line-art thresholds actually used (only when `lineArt` was requested). */
  lineArt?: { maxLightness: number; maxWidth: number };
  /** Quantiser palette before any edit / line-art copies / cleanup, in the quantiser's fixed numbering. share = fraction of opaque pixels. */
  basePalette?: { r: number; g: number; b: number; share: number }[];
  /** Present when paletteEdits was given: number of edits that matched no palette colour. */
  paletteEditStats?: { unmatched: number };
  stats: { regions: number; nodes: number; ms: number };
}

export interface RGBAImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export type ProgressFn = (stage: string, fraction: number) => void;
