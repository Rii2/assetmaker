import { initializeCanvas, readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { view8 } from '../delivery/doc-color.ts';
import { rgbToOklab } from '../core/color.ts';
import { resize } from '../core/resample.ts';
import { DEFAULT_OPTIONS, type RGBAImage, type VectorImage, type VectorizeOptions, type VectorShape } from '../core/types.ts';
import { cropToOpaque, countOpaque, type Renderer } from './render.ts';
import { SOFT_WARN, softAlphaRatio } from '../layers/soft-alpha.ts';
import { PSD_GPU_SHORTFALL } from '../ai/gpu-guard.ts';
import { rasterSize } from './raster.ts';

export interface PsdLayerInfo {
  name: string;
  kind: 'line' | 'color' | 'base' | 'background';
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LineArtOptions { maxLightness: number | 'auto'; maxWidth: number | 'auto' }

/** Default: both thresholds chosen per image (see VectorImage.lineArt for the resolved values). */
export const DEFAULT_LINE_ART: LineArtOptions = { maxLightness: 'auto', maxWidth: 'auto' };

/** Options the vectorizer should be run with to produce input for buildLayeredPsd. */
export function psdVectorizeOptions(base: Partial<VectorizeOptions> = {}, lineArt: LineArtOptions = DEFAULT_LINE_ART): VectorizeOptions {
  return { ...DEFAULT_OPTIONS, ...base, layering: 'cutouts', removeBackground: true, lineArt };
}

// ag-psd allocates pixel buffers through a canvas factory when reading, which does not exist in
// Node or in a worker. We only use imageData, so hand it plain buffers (a real canvas is never needed).
initializeCanvas(
  () => { throw new Error('canvas is not available (psd.ts works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

export interface BuildPsdOptions {
  scale: number;
  background: 'white' | 'transparent';
  render: Renderer;
}

export interface BuildPsdResult {
  bytes: Uint8Array;
  layers: PsdLayerInfo[];
  /** Colour of the 下塗り layer (undefined when there is none). */
  baseColor?: { r: number; g: number; b: number };
  /** Scale actually used (lowered when the canvas would exceed the size limits). */
  scale: number;
  width: number;
  height: number;
}

/**
 * Layered PSD from a vector image made with psdVectorizeOptions().
 * Layers, top to bottom: 線画, 色 1..N (biggest first), 下塗り, 背景.
 */
export async function buildLayeredPsd(vector: VectorImage, o: BuildPsdOptions): Promise<BuildPsdResult> {
  const { w, h, scale } = rasterSize(vector, o.scale);
  const draw = (shapes: VectorShape[], fill?: { r: number; g: number; b: number }, gap = false) =>
    o.render(shapes, vector.width, vector.height, scale, fill, { gapFiller: gap });

  const children: Layer[] = []; // bottom-first (ag-psd order)
  const info: PsdLayerInfo[] = []; // top-first
  const push = (name: string, kind: PsdLayerInfo['kind'], img: RGBAImage, left: number, top: number, extra: Partial<Layer> = {}) => {
    children.push({ name, left, top, imageData: { data: img.data, width: img.width, height: img.height }, ...extra });
    info.unshift({ name, kind, left, top, width: img.width, height: img.height });
  };

  const lineShapes = vector.shapes.filter((s) => s.role === 'line');
  const colorShapes = vector.shapes.filter((s) => s.role !== 'line');

  // Colour layers: one per colour, ordered by painted area.
  const groups = new Map<string, VectorShape[]>();
  for (const s of colorShapes) {
    const k = hex(s.r, s.g, s.b);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(s);
  }
  const colors: { key: string; shape: VectorShape; crop: NonNullable<ReturnType<typeof cropToOpaque>>; area: number }[] = [];
  for (const [key, shapes] of groups) {
    const img = await draw(shapes);
    const crop = cropToOpaque(img);
    if (crop) colors.push({ key, shape: shapes[0], crop, area: countOpaque(img) });
  }
  colors.sort((a, b) => b.area - a.area);

  // Bottom: background, base coat.
  const bgData = new Uint8ClampedArray(w * h * 4);
  if (o.background === 'white') bgData.fill(255);
  push('背景', 'background', { data: bgData, width: w, height: h }, 0, 0, { hidden: o.background !== 'white' });

  let baseColor: { r: number; g: number; b: number } | undefined;
  if (colors.length) {
    // The most-painted colour, ignoring colours as dark as the line art (thick black fills would win otherwise).
    const maxL = vector.lineArt?.maxLightness;
    const isLineDark = (sh: VectorShape) => {
      if (maxL === undefined) return false;
      const lab = new Float32Array(3);
      rgbToOklab(sh.r, sh.g, sh.b, lab, 0);
      return lab[0] <= maxL;
    };
    const dom = (colors.find((c) => !isLineDark(c.shape)) ?? colors[0]).shape;
    baseColor = { r: dom.r, g: dom.g, b: dom.b };
    const base = cropToOpaque(await draw(vector.shapes, { r: dom.r, g: dom.g, b: dom.b }, true));
    if (base) push('下塗り', 'base', base, base.left, base.top);
  }
  for (let i = colors.length - 1; i >= 0; i--) {
    const c = colors[i];
    push(`色 ${i + 1} ${c.key}`, 'color', c.crop, c.crop.left, c.crop.top);
  }
  if (lineShapes.length) {
    const line = cropToOpaque(await draw(lineShapes));
    if (line) push('線画', 'line', line, line.left, line.top);
  }

  // Composite of everything.
  const comp = await draw(vector.shapes, undefined, true);
  if (o.background === 'white') {
    const d = comp.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a === 255) continue;
      d[i] = (d[i] * a + 255 * (255 - a) + 127) / 255;
      d[i + 1] = (d[i + 1] * a + 255 * (255 - a) + 127) / 255;
      d[i + 2] = (d[i + 2] * a + 255 * (255 - a) + 127) / 255;
      d[i + 3] = 255;
    }
  }
  const psd: Psd = { width: w, height: h, imageData: { data: comp.data, width: w, height: h }, children };
  return { bytes: writePsdUint8Array(psd, { noBackground: true }), layers: info, baseColor, scale, width: w, height: h };
}

// ---------------------------------------------------------------------------------------------
// Upscaling an existing PSD

export type VectorizeFn = (input: RGBAImage, srcW: number, srcH: number, opts: VectorizeOptions) => { vector: VectorImage };

/** 塗りが平らでないレイヤーを AI で拡大する差し込み口（任意）。 */
export interface UpscaleAi {
  /**
   * img を nw×nh へ AI で拡大して返す（scale = キャンバスの倍率）。
   * null = このレイヤーは AI を使わず補間に回す。失敗は投げる（補間に落として warnings に書く）。
   */
  enlarge(img: RGBAImage, nw: number, nh: number, scale: number, signal?: AbortSignal): Promise<RGBAImage | null>;
}

export interface UpscalePsdOptions {
  scale: number;
  render: Renderer;
  vectorize: VectorizeFn;
  /** 1 レイヤー（グループを除く）終わるごとに呼ぶ。 */
  onProgress?: (done: number, total: number, name: string) => void;
  /** 止める。中止されたら投げる。 */
  signal?: AbortSignal;
}

export interface UpscaleReportEntry {
  name: string;
  method: 'vector' | 'smooth' | 'skipped';
  note?: string;
}
/** AI で拡大したレイヤーを含む report（ai を渡したときだけ）。 */
export interface UpscaleReportEntryAi extends Omit<UpscaleReportEntry, 'method'> {
  method: UpscaleReportEntry['method'] | 'ai';
}

export interface UpscalePsdResult {
  bytes: Uint8Array;
  report: UpscaleReportEntry[];
  warnings: string[];
  /** Scale actually applied. */
  scale: number;
}
export interface UpscalePsdAiOptions extends UpscalePsdOptions {
  /** 塗りが平らでないレイヤーは補間の代わりに AI で拡大する（method 'ai'）。 */
  ai: UpscaleAi;
}
export interface UpscalePsdAiResult extends Omit<UpscalePsdResult, 'report'> {
  report: UpscaleReportEntryAi[];
}

/** Options used to vectorize flat-colour (illustration) layers. */
export const LAYER_VECTORIZE_OPTIONS: VectorizeOptions = {
  ...DEFAULT_OPTIONS,
  colors: 0,
  speckle: 0.5,
  smoothness: 0.35,
  cornerAngle: 140,
  layering: 'stacked',
  removeBackground: false,
};

/** True when >= 95% of the opaque pixels fall in the 16 most common 15-bit colours. */
export function isFlatColor(img: RGBAImage): boolean {
  const { data } = img;
  const counts = new Map<number, number>();
  let opaque = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 250) continue;
    opaque++;
    const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (opaque < 64) return false;
  const top = [...counts.values()].sort((a, b) => b - a).slice(0, 16).reduce((s, n) => s + n, 0);
  return top >= opaque * 0.95;
}

const asRGBA = (p: { data: ArrayLike<number>; width: number; height: number }): RGBAImage => ({
  data: p.data instanceof Uint8ClampedArray ? p.data : new Uint8ClampedArray(p.data as ArrayLike<number>),
  width: p.width,
  height: p.height,
});

/** Enlarge a PSD: flat-colour layers are re-traced as vectors, the rest is resampled. */
export function upscalePsd(bytes: Uint8Array | ArrayBuffer, o: UpscalePsdAiOptions): Promise<UpscalePsdAiResult>;
export function upscalePsd(bytes: Uint8Array | ArrayBuffer, o: UpscalePsdOptions): Promise<UpscalePsdResult>;
export async function upscalePsd(bytes: Uint8Array | ArrayBuffer, o: UpscalePsdOptions & { ai?: UpscaleAi }): Promise<UpscalePsdAiResult> {
  const src = view8(readPsd(bytes, { useImageData: true, skipThumbnail: true }));
  const s = rasterSize({ width: src.width, height: src.height } as VectorImage, o.scale).scale;
  const W = Math.max(1, Math.round(src.width * s));
  const H = Math.max(1, Math.round(src.height * s));
  const report: UpscaleReportEntryAi[] = [];
  const warnings: string[] = [];
  if (s < o.scale) warnings.push(`キャンバスが大きすぎるため倍率を ${o.scale} から ${s.toFixed(3)} に下げました`);

  const countLeaves = (ls: Layer[] | undefined): number => (ls ?? []).reduce((n, l) => n + (l.children ? countLeaves(l.children) : 1), 0);
  const total = countLeaves(src.children);
  let done = 0;
  let aiDead = false; // AI サーバに届かないと分かったら、残りは試さない
  const abortIfNeeded = () => { if (o.signal?.aborted) throw new DOMException('cancelled', 'AbortError'); };

  const convert = async (layer: Layer): Promise<Layer> => {
    abortIfNeeded();
    const r = await convertLayer(layer);
    if (!layer.children) o.onProgress?.(++done, total, layer.name ?? '');
    return r;
  };

  const convertLayer = async (layer: Layer): Promise<Layer> => {
    const name = layer.name ?? '';
    const out: Layer = {
      name,
      hidden: layer.hidden,
      opacity: layer.opacity,
      fillOpacity: layer.fillOpacity,
      blendMode: layer.blendMode,
      clipping: layer.clipping,
      left: Math.round((layer.left ?? 0) * s),
      top: Math.round((layer.top ?? 0) * s),
    };
    if (layer.text) warnings.push(`${name}: テキストの編集情報は失われます`);
    if (layer.adjustment) warnings.push(`${name}: 調整レイヤーの設定は失われます`);
    if (layer.effects) warnings.push(`${name}: レイヤー効果は失われます`);
    if (layer.vectorMask || layer.vectorOrigination || layer.vectorStroke || layer.vectorFill) warnings.push(`${name}: ベクターシェイプの編集情報は失われます`);
    if (layer.placedLayer) warnings.push(`${name}: スマートオブジェクトの編集情報は失われます`);

    if (layer.mask?.imageData) {
      const m = layer.mask;
      const md = m.imageData!;
      const big = resize(asRGBA(md), Math.max(1, Math.round(md.width * s)), Math.max(1, Math.round(md.height * s)));
      const ml = Math.round((m.left ?? 0) * s), mt = Math.round((m.top ?? 0) * s);
      out.mask = {
        left: ml, top: mt, right: ml + big.width, bottom: mt + big.height,
        defaultColor: m.defaultColor, disabled: m.disabled, positionRelativeToLayer: m.positionRelativeToLayer,
        imageData: big,
      };
    } else if (layer.mask) {
      warnings.push(`${name}: マスクの画素を読めなかったため省きました`);
    }

    if (layer.children) {
      report.push({ name, method: 'skipped', note: 'グループ' });
      out.children = [];
      for (const c of layer.children) out.children.push(await convert(c));
      out.opened = layer.opened;
      delete out.left;
      delete out.top;
      return out;
    }

    const id = layer.imageData;
    if (!id || id.width === 0 || id.height === 0) {
      report.push({ name, method: 'skipped', note: '画素なし' });
      return out;
    }
    const img = asRGBA(id);
    const nw = Math.max(1, Math.round(id.width * s)), nh = Math.max(1, Math.round(id.height * s));
    // isFlatColor は不透明な画素しか見ない。影・光は 1 色でも、ベクターにすると不透明な塊になるので回さない
    if (isFlatColor(img) && softAlphaRatio(img) < SOFT_WARN) {
      try {
        const { vector } = o.vectorize(img, id.width, id.height, LAYER_VECTORIZE_OPTIONS);
        const big = await o.render(vector.shapes, id.width, id.height, s);
        if (big.width === nw && big.height === nh) {
          out.imageData = big;
          report.push({ name, method: 'vector' });
          return out;
        }
      } catch (e) {
        warnings.push(`${name}: ベクター化に失敗したため補間で拡大しました (${(e as Error).message})`);
      }
    }
    if (o.ai && !aiDead) {
      try {
        const big = await o.ai.enlarge(img, nw, nh, s, o.signal);
        if (big && big.width === nw && big.height === nh) {
          out.imageData = big;
          report.push({ name, method: 'ai' });
          return out;
        }
      } catch (e) {
        if (o.signal?.aborted) throw e;
        const code = (e as { code?: string }).code;
        if (code === 'ai_unavailable' || code === 'gpu_busy') {
          // 残りのレイヤーでも同じ失敗になる。AI は呼ばず、警告は 1 行だけ
          aiDead = true;
          warnings.push(code === 'gpu_busy' ? PSD_GPU_SHORTFALL : `AI が使えないため補間で拡大しました（${(e as Error).message}）`);
        } else warnings.push(`${name}: AI で拡大できなかったため補間で拡大しました (${(e as Error).message})`);
      }
    }
    out.imageData = resize(img, nw, nh);
    report.push({ name, method: 'smooth' });
    return out;
  };

  const children: Layer[] = [];
  for (const l of src.children ?? []) children.push(await convert(l));

  let composite: RGBAImage;
  if (src.imageData) composite = resize(asRGBA(src.imageData), W, H);
  else {
    composite = { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
    warnings.push('合成画像が無かったため空の合成画像を書きました');
  }
  // 色の設定と解像度は元の PSD のまま（画素の数もその設定のまま拡大している）
  const { iccProfile, iccUntaggedProfile, resolutionInfo } = src.imageResources ?? {};
  const keep = { ...(iccProfile ? { iccProfile } : {}), ...(iccUntaggedProfile !== undefined ? { iccUntaggedProfile } : {}), ...(resolutionInfo ? { resolutionInfo } : {}) };
  const psd: Psd = { width: W, height: H, imageData: composite, children, ...(Object.keys(keep).length ? { imageResources: keep } : {}) };
  return { bytes: writePsdUint8Array(psd, { noBackground: true }), report, warnings, scale: s };
}
