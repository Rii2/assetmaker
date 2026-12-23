// 取り込みの元（RigSource）を作る: PSD を読む・大きすぎる絵を縮める。画像まわりの小さな道具は layer-image.ts。
// 契約: docs/assetmaker/p9-contract.md §3。
import { initializeCanvas, readPsd, type Layer } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { colorViewOf } from '../delivery/doc-color.ts';
import { RIG_MAX_SIDE, RigError } from './types.ts';
import { cropOversize, scaleLayerImage, trimImage } from './layer-image.ts';
import type { RigSource, RigSourceLayer } from './types.ts';

export { alphaBox, cropImage, cropOversize, scaleLayerImage, trimImage } from './layer-image.ts';

// ag-psd は読むとき canvas の工場を呼ぶ。Node でも worker でも要らない（imageData だけ使う）ので、素のバッファを渡す。
initializeCanvas(
  () => { throw new Error('canvas is not available (rig/source.ts works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

// ---- PSD ----------------------------------------------------------------------------------------

/** 8bit の RGBA にそろえる。16bit（Uint16Array・0〜65535）と 32bit（Float32Array・0〜1）の PSD は、そのまま写すと 255 で頭打ちになるので割り戻す。 */
export function asRGBA(p: { data: ArrayLike<number>; width: number; height: number }): RGBAImage {
  const { data: d, width, height } = p;
  if (d instanceof Uint8ClampedArray) return { data: d, width, height };
  const k = d instanceof Uint16Array ? 1 / 257 : d instanceof Float32Array ? 255 : 1;
  const data = new Uint8ClampedArray(d.length);
  for (let i = 0; i < d.length; i++) data[i] = d[i] * k;
  return { data, width, height };
}

/**
 * PSD を読む。layers は上（手前）から順。グループは出さず、入っているグループの名前を path に持つ。
 * 絵の無いレイヤー・調整レイヤー・全部透明なレイヤーは読み飛ばして skipped に数える。非表示のグループの中身は hidden。
 */
/** RigSource に、合成モードが通常でないレイヤーの数を添えた物（types.ts は変えない。assign.ts の notes が読む）。 */
export interface RigSourceX extends RigSource { nonNormalBlend?: number }

/** 宣言された画素数の合計の上限（4 億）とレイヤー数の上限。 */
export const PSD_MAX_PIXELS = 400_000_000;
export const PSD_MAX_LAYERS = 2000;

export function sourceFromPsd(bytes: Uint8Array, name: string): RigSourceX {
  let psd;
  try {
    psd = readPsd(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
  } catch (e) {
    throw new RigError('bad_file', 'PSD として読めませんでした' + (e instanceof Error && e.message ? `（${e.message}）` : ''));
  }
  if (!(psd.width > 0) || !(psd.height > 0)) throw new RigError('bad_file', 'PSD の大きさが読めませんでした');
  // ag-psd は先に全部読むので、大きさの確かめは読んだ後
  let declared = 0, count = 0;
  const tally = (children: Layer[] | undefined): void => {
    for (const l of children ?? []) {
      if (Array.isArray(l.children)) { tally(l.children); continue; }
      count++;
      declared += Math.max(0, (l.right ?? 0) - (l.left ?? 0)) * Math.max(0, (l.bottom ?? 0) - (l.top ?? 0));
    }
  };
  tally(psd.children);
  if (count > PSD_MAX_LAYERS) throw new RigError('too_large', `レイヤーが多すぎます（${count} 枚・上限 ${PSD_MAX_LAYERS} 枚）`);
  if (declared > PSD_MAX_PIXELS) throw new RigError('too_large', 'レイヤーの画素の合計が大きすぎます（上限 4 億画素）');
  // PSD の色の設定が sRGB でなければ、骨に付ける絵は sRGB に直す（書き出す PNG・動画は sRGB なので）
  const color = colorViewOf(psd);
  const layers: RigSourceLayer[] = [];
  let skipped = 0;
  let nonNormal = 0;
  const walk = (children: Layer[] | undefined, path: string[], hiddenAbove: boolean, opAbove: number): void => {
    if (!children) return;
    for (let i = children.length - 1; i >= 0; i--) {
      const l = children[i];
      const hidden = hiddenAbove || !!l.hidden;
      const op = opAbove * (typeof l.opacity === 'number' ? Math.min(1, Math.max(0, l.opacity)) : 1);
      if (Array.isArray(l.children)) { walk(l.children, [...path, l.name ?? ''], hidden, op); continue; }
      const id = l.imageData;
      if (l.adjustment || !id || !(id.width > 0) || !(id.height > 0)) { skipped++; continue; }
      const t = trimImage(color.show(asRGBA(id)), l.left ?? 0, l.top ?? 0);
      if (!t) { skipped++; continue; }
      let image = t.image;
      if (op < 1) {
        if (op <= 0) { skipped++; continue; }
        const d = new Uint8ClampedArray(image.data);
        for (let k = 3; k < d.length; k += 4) d[k] = Math.round(d[k] * op);
        image = { data: d, width: image.width, height: image.height };
      }
      if (l.blendMode && l.blendMode !== 'normal') nonNormal++;
      layers.push({ name: l.name ?? '', path, image, x: t.x, y: t.y, hidden });
    }
  };
  walk(psd.children, [], false, 1);
  const out: RigSourceX = { name, width: psd.width, height: psd.height, layers, scale: 1, skipped };
  if (nonNormal > 0) out.nonNormalBlend = nonNormal;
  return out;
}

/** 長辺が maxSide を超えたら縮める（位置も）。キャンバスより大きすぎるレイヤーは cropOversize で切る。どちらも要らなければ同じ物を返す。 */
export function limitSource(src: RigSource, maxSide: number = RIG_MAX_SIDE): RigSource {
  const s = shrinkSource(src, maxSide);
  if (!(maxSide >= 1) || !s.layers.some((l) => l.image.width > maxSide || l.image.height > maxSide)) return s;
  const layers: RigSourceLayer[] = [];
  let skipped = s.skipped;
  for (const l of s.layers) {
    const c = cropOversize(l.image, l.x, l.y, s.width, s.height, maxSide);
    if (c) layers.push(c.image === l.image ? l : { ...l, ...c }); else skipped++;
  }
  return { ...s, layers, skipped };
}

function shrinkSource(s: RigSource, maxSide: number): RigSource {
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
