// ファイル 1 つを開いて、検品に使う事実にする。絵の読み込みと展開は、呼ぶ側（worker・tools/）が渡す。DOM なし。docs/assetmaker/delivery-contract.md §4。
import { readPsd } from 'ag-psd';
import type { Layer, Psd } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { compositePsd, withFlatLayer } from '../export/psd-composite.ts';
import '../export/psd.ts'; // ag-psd の canvas の代わりを用意する
import { colorViewOf, view8 } from './doc-color.ts';
import { pixelFacts, SEEN } from './facts.ts';
import type { Facts, LayerFact } from './facts.ts';
import { readFileInfo } from './file-info.ts';
import type { FileInfo, Inflate } from './file-info.ts';

export interface InspectIo {
  inflate: Inflate;
  /** PNG・JPG・WebP・GIF を sRGB・8bit の画素にする（縮めない）。 */
  decode(bytes: Uint8Array, info: FileInfo): Promise<RGBAImage>;
}
/** 画素まで調べる上限（メモリ）。超えた物は、大きさと名前などだけを見る。 */
export const INSPECT_MAX_PIXELS = 100_000_000;

const empty = (l: Layer): boolean => {
  if (l.children) return l.children.length === 0;
  if (l.text || l.adjustment || l.vectorFill || l.vectorMask || l.placedLayer) return false;
  const d = l.imageData; if (!d || !d.width || !d.height) return true;
  const k = d.data instanceof Uint16Array ? 257 : d.data instanceof Float32Array ? 1 / 255 : 1;
  for (let i = 3; i < d.data.length; i += 4) if (d.data[i] >= SEEN * k) return false;
  return true;
};
/** 上から順。グループの中の物は、隠れたグループの中なら非表示とする。 */
export function layerFacts(psd: Psd): LayerFact[] {
  const out: LayerFact[] = [];
  const walk = (list: Layer[] | undefined, path: string, hidden: boolean): void => {
    for (const l of [...(list ?? [])].reverse()) {
      const name = l.name ?? ''; const h = hidden || !!l.hidden;
      out.push({ name, path, hidden: h, empty: empty(l) });
      if (l.children) walk(l.children, path ? `${path}/${name}` : name, h);
    }
  };
  walk(psd.children, '', false);
  return out;
}

/** 事実と、開けたときの絵（見出しの絵・直した写しに使う。呼ぶ側はすぐ捨てる）。 */
export async function inspect(name: string, bytes: Uint8Array, io: InspectIo): Promise<{ facts: Facts; image: RGBAImage | null }> {
  const facts: Facts = { name, bytes: bytes.length, info: null, pix: null, layers: null };
  const fail = (error: string): { facts: Facts; image: null } => ({ facts: { ...facts, error }, image: null });
  if (bytes.length === 0) return fail('空のファイルです');
  const info = await readFileInfo(bytes, io.inflate).catch(() => null);
  if (!info || info.format === 'other' || info.format === 'svg') return fail('開けません。形式が対応していないか、ファイルが壊れています');
  facts.info = info;
  if (info.width * info.height > INSPECT_MAX_PIXELS) return fail(`大きすぎるので、余白と透過は調べていません（${INSPECT_MAX_PIXELS / 1e8} 億画素まで）`);
  try {
    let image: RGBAImage;
    if (info.format === 'psd') {
      const psd = view8(readPsd(bytes, { useImageData: true, skipThumbnail: true }));
      facts.layers = layerFacts(psd);
      image = colorViewOf(psd).show(compositePsd(withFlatLayer(psd)).image);
    } else image = await io.decode(bytes, info);
    facts.pix = pixelFacts(image);
    if (image.width !== info.width || image.height !== info.height) facts.info = { ...info, width: image.width, height: image.height }; // 回転の印（EXIF）がある写真は、見えている向きで数える
    return { facts, image };
  } catch (e) {
    console.warn(name, e);
    // PSD は、絵が読めなくても、頭が読めていれば大きさなどは見られる。ほかの形式で絵が読めないのは、壊れている
    return info.format === 'psd' ? fail('PSD の中の絵を読めないので、余白とレイヤーは調べていません') : { facts: { ...facts, info: null, error: '開けません。ファイルが壊れています' }, image: null };
  }
}
