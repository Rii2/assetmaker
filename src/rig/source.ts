// 取り込みの元（RigSource）を作る: PSD を読む・大きすぎる絵を縮める。画像まわりの小さな道具も置く（assign・fit・split・fill が使う）。
// 契約: docs/assetmaker/p9-contract.md §3。
import { initializeCanvas, readPsd, type Layer } from 'ag-psd';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { RIG_MAX_SIDE, RigError } from './types.ts';
import type { Rect, RigSource, RigSourceLayer } from './types.ts';

// ag-psd は読むとき canvas の工場を呼ぶ。Node でも worker でも要らない（imageData だけ使う）ので、素のバッファを渡す。
initializeCanvas(
  () => { throw new Error('canvas is not available (rig/source.ts works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

// ---- 画像の小さな道具 ------------------------------------------------------------------------

/** α > 0 の画素の外接（画像の中の座標）。無ければ null。 */
export function alphaBox(img: RGBAImage): Rect | null {
  const { data, width: w, height: h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (data[row + x * 4 + 3] > 0) { first = x; break; }
    if (first < 0) continue;
    for (let x = w - 1; x >= first; x--) if (data[row + x * 4 + 3] > 0) { last = x; break; }
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** 範囲 r（画像の中の座標）を切り出す。はみ出した所は透明。 */
export function cropImage(img: RGBAImage, r: Rect): RGBAImage {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  const sx0 = Math.max(0, r.x), sx1 = Math.min(img.width, r.x + r.w);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= img.height || sx1 <= sx0) continue;
    const from = (sy * img.width + sx0) * 4;
    out.set(img.data.subarray(from, from + (sx1 - sx0) * 4), (y * r.w + (sx0 - r.x)) * 4);
  }
  return { data: out, width: r.w, height: r.h };
}

/** 透明な縁を切り詰める。全部透明なら null。位置（x, y）も直す。切り詰める所が無ければ同じ画像を返す。 */
export function trimImage(img: RGBAImage, x: number, y: number): { image: RGBAImage; x: number; y: number } | null {
  const b = alphaBox(img);
  if (!b) return null;
  if (b.x === 0 && b.y === 0 && b.w === img.width && b.h === img.height) return { image: img, x, y };
  return { image: cropImage(img, b), x: x + b.x, y: y + b.y };
}

/** 倍率 f で拡大・縮小（位置も）。 */
export function scaleLayerImage(img: RGBAImage, x: number, y: number, f: number): { image: RGBAImage; x: number; y: number } {
  if (f === 1) return { image: img, x, y };
  const w = Math.max(1, Math.round(img.width * f));
  const h = Math.max(1, Math.round(img.height * f));
  return { image: resize(img, w, h), x: Math.round(x * f), y: Math.round(y * f) };
}

// ---- PSD ----------------------------------------------------------------------------------------

const asRGBA = (p: { data: ArrayLike<number>; width: number; height: number }): RGBAImage => ({
  data: p.data instanceof Uint8ClampedArray ? p.data : new Uint8ClampedArray(p.data as ArrayLike<number>),
  width: p.width,
  height: p.height,
});

/**
 * PSD を読む。layers は上（手前）から順。グループは出さず、入っているグループの名前を path に持つ。
 * 絵の無いレイヤー・調整レイヤー・全部透明なレイヤーは読み飛ばして skipped に数える。非表示のグループの中身は hidden。
 */
export function sourceFromPsd(bytes: Uint8Array, name: string): RigSource {
  let psd;
  try {
    psd = readPsd(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { useImageData: true, skipThumbnail: true });
  } catch (e) {
    throw new RigError('bad_file', 'PSD として読めませんでした' + (e instanceof Error && e.message ? `（${e.message}）` : ''));
  }
  if (!(psd.width > 0) || !(psd.height > 0)) throw new RigError('bad_file', 'PSD の大きさが読めませんでした');
  const layers: RigSourceLayer[] = [];
  let skipped = 0;
  const walk = (children: Layer[] | undefined, path: string[], hiddenAbove: boolean): void => {
    if (!children) return;
    for (let i = children.length - 1; i >= 0; i--) {
      const l = children[i];
      const hidden = hiddenAbove || !!l.hidden;
      if (Array.isArray(l.children)) { walk(l.children, [...path, l.name ?? ''], hidden); continue; }
      const id = l.imageData;
      if (l.adjustment || !id || !(id.width > 0) || !(id.height > 0)) { skipped++; continue; }
      const t = trimImage(asRGBA(id), l.left ?? 0, l.top ?? 0);
      if (!t) { skipped++; continue; }
      layers.push({ name: l.name ?? '', path, image: t.image, x: t.x, y: t.y, hidden });
    }
  };
  walk(psd.children, [], false);
  return { name, width: psd.width, height: psd.height, layers, scale: 1, skipped };
}

/** 長辺が maxSide を超えたら縮める（位置も）。超えなければ同じ物を返す。 */
export function limitSource(s: RigSource, maxSide: number = RIG_MAX_SIDE): RigSource {
  const side = Math.max(s.width, s.height);
  if (!(maxSide >= 1) || side <= maxSide) return s;
  const f = maxSide / side;
  const layers: RigSourceLayer[] = [];
  for (const l of s.layers) {
    const sc = scaleLayerImage(l.image, l.x, l.y, f);
    layers.push({ ...l, image: sc.image, x: sc.x, y: sc.y });
  }
  return {
    ...s,
    width: Math.max(1, Math.round(s.width * f)),
    height: Math.max(1, Math.round(s.height * f)),
    layers,
    scale: s.scale * f,
  };
}
