import type { Layer, Psd } from 'ag-psd';

/**
 * PSD のレイヤー木を sRGB 8bit のまま下から合成する（純粋関数・Node でも worker でも動く）。
 * ag-psd の children は「下→上」の順。ここでの LayerKey は children の添字の列 ("0/3/1")。
 */

export type LayerKey = string;

/** 画面からの上書き（元ファイルは変えない）。 */
export interface LayerState { hidden: boolean; opacity: number; deleted: boolean }

/** 加工で差し替えた画素（rev）。レイヤー自身の imageData / left / top の代わりに使う。 */
export interface PixelOverride { data: ArrayLike<number>; width: number; height: number; left: number; top: number }

export interface CompositeImage { data: Uint8ClampedArray; width: number; height: number }
export interface CompositeResult { image: CompositeImage; warnings: string[] }

export interface LayerEntry {
  key: LayerKey;
  layer: Layer;
  /** 0 = 最上位。 */
  depth: number;
  /** children の添字の列。 */
  path: number[];
}

export const layerKey = (path: number[]): LayerKey => path.join('/');

/** 上から順（パネルと同じ）。グループはその子の直前に並ぶ。 */
export function listLayers(psd: Psd): LayerEntry[] {
  const out: LayerEntry[] = [];
  const walk = (children: Layer[] | undefined, prefix: number[], depth: number) => {
    if (!children) return;
    for (let i = children.length - 1; i >= 0; i--) {
      const path = [...prefix, i];
      const layer = children[i];
      out.push({ key: layerKey(path), layer, depth, path });
      if (layer.children) walk(layer.children, path, depth + 1);
    }
  };
  walk(psd.children, [], 0);
  return out;
}

/**
 * レイヤーの無い PSD（Photoshop の「背景」だけ・統合した物）は、絵が合成画像（psd.imageData）にしか無い。
 * 1 枚の「背景」レイヤーとして扱えるようにする（読んだ直後に 1 度だけ。全部消した文書と取り違えないため、合成の側では見ない）。
 */
export function withFlatLayer(psd: Psd): Psd {
  const id = psd.imageData;
  if (psd.children?.length || !id || !id.width || !id.height) return psd;
  return { ...psd, children: [{ name: '背景', left: 0, top: 0, imageData: id }] };
}

export const isGroup = (l: Layer): boolean => Array.isArray(l.children);

/** ファイル上の素の状態。 */
export function baseState(l: Layer): LayerState {
  return { hidden: !!l.hidden, opacity: l.opacity ?? 1, deleted: false };
}

// ---------------------------------------------------------------------------------------------
// ブレンド（各チャンネル 0..1）。Photoshop の式。

export type BlendFn = (cb: number, cs: number) => number;

const multiply: BlendFn = (b, s) => b * s;
const screen: BlendFn = (b, s) => b + s - b * s;
const hardLight: BlendFn = (b, s) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
const BLEND: Record<string, BlendFn> = {
  multiply,
  screen,
  overlay: (b, s) => hardLight(s, b),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  'linear dodge': (b, s) => Math.min(1, b + s),
  'color burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'color dodge': (b, s) => (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
};

/** 描画モードの式。通常・通り抜け・知らないモードは null（通常で近似し、warnings に 1 回だけ書く）。 */
export function blendFor(mode: string | undefined, name: string, warnings: string[], warned: Set<string>): BlendFn | null {
  if (!mode || mode === 'normal' || mode === 'pass through') return null;
  const f = BLEND[mode];
  if (f) return f;
  if (!warned.has(mode)) {
    warned.add(mode);
    warnings.push(`${name}: 描画モード ${mode} は通常で近似`);
  }
  return null;
}

export interface MaskInfo { data: ArrayLike<number>; w: number; h: number; left: number; top: number; def: number }

export interface BlendParams {
  /** opacity * fillOpacity (0..1) */
  alpha: number;
  fn: BlendFn | null;
  mask: MaskInfo | null;
  /** キャンバス全体の 8bit alpha（クリッピング先）。 */
  clip: Uint8Array | null;
}

/** src（sx, sy に置かれた w×h の画像）を dest（W×H・非乗算 RGBA）へ合成する。 */
export function blendInto(dest: Uint8ClampedArray, W: number, H: number, src: ArrayLike<number>, sw: number, sh: number, sx: number, sy: number, p: BlendParams): void {
  const x0 = Math.max(0, sx), x1 = Math.min(W, sx + sw);
  const y0 = Math.max(0, sy), y1 = Math.min(H, sy + sh);
  const { fn, mask, clip } = p;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const si = ((y - sy) * sw + (x - sx)) * 4;
      let as = (src[si + 3] / 255) * p.alpha;
      if (as <= 0) continue;
      if (mask) {
        const mx = x - mask.left, my = y - mask.top;
        const mv = mx >= 0 && my >= 0 && mx < mask.w && my < mask.h ? mask.data[(my * mask.w + mx) * 4] : mask.def;
        as *= mv / 255;
      }
      if (clip) as *= clip[y * W + x] / 255;
      if (as <= 0) continue;
      const di = (y * W + x) * 4;
      const ab = dest[di + 3] / 255;
      if (ab <= 0) {
        dest[di] = src[si]; dest[di + 1] = src[si + 1]; dest[di + 2] = src[si + 2];
        dest[di + 3] = Math.round(as * 255);
        continue;
      }
      const ar = as + ab * (1 - as);
      const k = as / ar;
      for (let c = 0; c < 3; c++) {
        const cb = dest[di + c] / 255, cs = src[si + c] / 255;
        const mixed = fn ? (1 - ab) * cs + ab * fn(cb, cs) : cs;
        dest[di + c] = Math.round(((1 - k) * cb + k * mixed) * 255);
      }
      dest[di + 3] = Math.round(ar * 255);
    }
  }
}

const hasPixels = (l: Layer): boolean => !!l.imageData && l.imageData.width > 0 && l.imageData.height > 0;

function maskOf(l: Layer): MaskInfo | null {
  const m = l.mask;
  if (!m || m.disabled) return null;
  const id = m.imageData;
  if (!id || !id.width || !id.height) {
    // 画素が無いマスクは defaultColor 一色（0 なら全消し）。
    return m.defaultColor === undefined || m.defaultColor === 255 ? null : { data: [], w: 0, h: 0, left: 0, top: 0, def: m.defaultColor };
  }
  return { data: id.data, w: id.width, h: id.height, left: m.left ?? 0, top: m.top ?? 0, def: m.defaultColor ?? 0 };
}

export function compositePsd(psd: Psd, overrides?: Map<LayerKey, Partial<LayerState>>, pixels?: Map<LayerKey, PixelOverride>): CompositeResult {
  const W = psd.width, H = psd.height;
  const warnings: string[] = [];
  const warnedModes = new Set<string>();
  const dest = new Uint8ClampedArray(W * H * 4);

  const render = (children: Layer[] | undefined, prefix: number[], target: Uint8ClampedArray) => {
    if (!children) return;
    let clipBase: Uint8Array | null = null; // 直下の非クリッピング層の alpha
    let clipBaseHidden = false;
    // 土台が半透明・描画モード付きのとき: 土台とクリッピングした層を先に 1 枚にまとめ、土台の不透明度・モード・マスクはその 1 枚に掛ける（Photoshop と同じ）
    let group = null as { buf: Uint8ClampedArray; base: Uint8Array; params: BlendParams } | null;
    const openGroup = (buf: Uint8ClampedArray, params: BlendParams) => {
      const base = alphaPlane(buf, W, H, 0, 0, W, H, null);
      for (let k = 0; k < base.length; k++) if (base[k]) buf[k * 4 + 3] = 255; // 上の層を土台の色に重ねる。形は閉じるときに戻す
      group = { buf, base, params };
    };
    const closeGroup = () => {
      if (!group) return;
      const { buf, base, params } = group;
      for (let k = 0; k < base.length; k++) buf[k * 4 + 3] = base[k];
      blendInto(target, W, H, buf, W, H, 0, 0, params);
      group = null;
    };
    for (let i = 0; i < children.length; i++) {
      const layer = children[i];
      const path = [...prefix, i];
      const ov = overrides?.get(layerKey(path));
      const po = pixels?.get(layerKey(path));
      const name = layer.name ?? layerKey(path);
      const clipped = !!layer.clipping;
      const hidden = ov?.hidden ?? !!layer.hidden;
      const deleted = !!ov?.deleted;
      const opacity = ov?.opacity ?? layer.opacity ?? 1;

      // クリッピングの土台（下の非クリッピング層）が見えていないなら、乗っている層も出ない。
      if (clipped && (clipBaseHidden || !clipBase)) {
        if (!clipBase && !clipBaseHidden && !deleted && !hidden) warnings.push(`${name}: クリッピング先が見つからないため通常で合成`);
        if (clipBaseHidden) continue;
      }
      if (!clipped) { closeGroup(); clipBase = null; clipBaseHidden = false; }
      if (deleted) {
        if (!clipped) clipBaseHidden = true;
        continue;
      }
      if (hidden) {
        if (!clipped) clipBaseHidden = true;
        continue;
      }

      const nextClipped = !!children[i + 1]?.clipping;
      const fillOpacity = layer.fillOpacity ?? 1;
      const mask = maskOf(layer);
      const into = clipped && group ? group.buf : target;
      const clip = clipped && !group ? clipBase : null;
      const params = (fn: BlendFn | null): BlendParams => ({ alpha: opacity * fillOpacity, fn, mask, clip });

      if (isGroup(layer)) {
        const passThrough = !layer.blendMode || layer.blendMode === 'pass through';
        if (passThrough && opacity >= 1 && !mask && !clipped && !nextClipped) {
          render(layer.children, path, target);
          continue;
        }
        const buf = new Uint8ClampedArray(W * H * 4);
        render(layer.children, path, buf);
        const fn = passThrough ? null : blendFor(layer.blendMode, name, warnings, warnedModes);
        if (!clipped && nextClipped) clipBase = alphaPlane(buf, W, H, 0, 0, W, H, mask);
        if (!clipped && nextClipped && (fn || opacity * fillOpacity < 1)) openGroup(buf, params(fn));
        else blendInto(into, W, H, buf, W, H, 0, 0, params(fn));
        continue;
      }

      if (!po && !hasPixels(layer)) {
        if (layer.adjustment) warnings.push(`${name}: 調整レイヤーは合成に入れていません`);
        else if (layer.text || layer.vectorFill || layer.vectorMask) warnings.push(`${name}: ラスタ画素が無いため合成に入れていません`);
        if (!clipped && nextClipped) clipBase = new Uint8Array(W * H);
        continue;
      }
      const id = po ?? layer.imageData!;
      const fn = blendFor(layer.blendMode, name, warnings, warnedModes);
      const left = po ? po.left : (layer.left ?? 0), top = po ? po.top : (layer.top ?? 0);
      if (!clipped && nextClipped) clipBase = alphaPlane(id.data, W, H, left, top, id.width, id.height, mask);
      if (!clipped && nextClipped && (fn || opacity * fillOpacity < 1)) {
        const buf = new Uint8ClampedArray(W * H * 4);
        blendInto(buf, W, H, id.data, id.width, id.height, left, top, { alpha: 1, fn: null, mask: null, clip: null });
        openGroup(buf, params(fn));
      } else blendInto(into, W, H, id.data, id.width, id.height, left, top, params(fn));
    }
    closeGroup();
  };

  render(psd.children, [], dest);
  return { image: { data: dest, width: W, height: H }, warnings };
}

/** 画像の alpha（とマスク）をキャンバス全体の 8bit 面にする。クリッピングの土台に使う。 */
function alphaPlane(src: ArrayLike<number>, W: number, H: number, sx: number, sy: number, sw: number, sh: number, mask: MaskInfo | null): Uint8Array {
  const out = new Uint8Array(W * H);
  const x0 = Math.max(0, sx), x1 = Math.min(W, sx + sw);
  const y0 = Math.max(0, sy), y1 = Math.min(H, sy + sh);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let a = src[((y - sy) * sw + (x - sx)) * 4 + 3];
      if (mask) {
        const mx = x - mask.left, my = y - mask.top;
        const mv = mx >= 0 && my >= 0 && mx < mask.w && my < mask.h ? mask.data[(my * mask.w + mx) * 4] : mask.def;
        a = Math.round((a * mv) / 255);
      }
      out[y * W + x] = a;
    }
  }
  return out;
}
