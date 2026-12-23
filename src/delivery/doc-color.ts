// PSD の色の設定。中の画素は元の数のまま持ち、画面・加工に渡す所でだけ sRGB に直す（docs/assetmaker/delivery-contract.md §1）。
import type { Layer, Psd } from 'ag-psd';
import type { LayerPixels } from '../layers/types.ts';
import { fromSrgb, needsConvert, parseIcc, profileLabel, toSrgb } from './icc.ts';
import type { IccInfo } from './icc.ts';

export interface DocColor {
  /** 設定の名前（付いていなければ null）。 */
  name: string | null;
  /** sRGB に直して見せている。 */
  converted: boolean;
  bits: number;
  /** 画面に出す 1 行。何も言うことが無ければ null。 */
  note: string | null;
}
type Pixels = { data: ArrayLike<number>; width: number; height: number };

/** 8bit にそろえる（16bit = 0〜65535・32bit = 線形の 0〜1）。8bit ならそのまま。 */
export function to8bit<T extends Pixels>(p: T): T {
  const d = p.data;
  const k = d instanceof Uint16Array ? 1 / 257 : d instanceof Float32Array ? -1 : 0;
  if (k === 0) return p;
  const out = new Uint8ClampedArray(d.length);
  for (let i = 0; i < d.length; i++) {
    if (k > 0) out[i] = d[i] * k;
    else { const v = Math.min(1, Math.max(0, d[i])); out[i] = 255 * (i % 4 === 3 ? v : v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055); }
  }
  return { ...p, data: out };
}

/** 16・32bit の PSD を、同じ並びの 8bit の写しにする（合成と画面の計算は 8bit）。8bit なら同じ物を返す。 */
export function view8(psd: Psd): Psd {
  if ((psd.bitsPerChannel ?? 8) <= 8) return psd;
  const walk = (list: Layer[] | undefined): Layer[] | undefined => list?.map((l) => ({
    ...l,
    ...(l.imageData ? { imageData: to8bit(l.imageData) } : {}),
    ...(l.mask?.imageData ? { mask: { ...l.mask, imageData: to8bit(l.mask.imageData) } } : {}),
    ...(l.children ? { children: walk(l.children) } : {}),
  }));
  return { ...psd, bitsPerChannel: 8, ...(psd.imageData ? { imageData: to8bit(psd.imageData) } : {}), children: walk(psd.children) };
}

const CMYK = 4;
export interface ColorView {
  info: DocColor;
  /** 画面・加工に渡す画素（直す必要が無ければ同じ物）。 */
  show<T extends Pixels>(p: T): T;
  /** 加工した sRGB の画素を、元の設定の数に戻す。加工で変わらなかった画素は、元の数をそのまま使う（1 段も動かない）。 */
  keep(out: LayerPixels, shown: LayerPixels, native: LayerPixels): LayerPixels;
}

export function colorViewOf(psd: Pick<Psd, 'imageResources' | 'bitsPerChannel' | 'colorMode'>): ColorView {
  const raw = (psd.imageResources as { iccProfile?: Uint8Array } | undefined)?.iccProfile;
  const icc = raw && raw.length ? parseIcc(raw) : null; const bits = psd.bitsPerChannel ?? 8; const cmyk = (psd.colorMode as number | undefined) === CMYK;
  // 32bit は、上で線形から sRGB の階調に直している
  const p: IccInfo | null = needsConvert(icc) && !cmyk && bits <= 16 ? icc : null;
  const name = icc ? profileLabel(icc) : null;
  const notes: string[] = [];
  if (p) notes.push(`${name} の PSD です。画面は sRGB に直して見せ、PSD の保存は ${name} のままです`);
  else if (cmyk) notes.push(`CMYK の PSD です${name ? `（${name}）` : ''}。画面の色は、おおよその色です`);
  else if (icc && !icc.srgb && icc.space === 'RGB' && !icc.toLinear) notes.push(`この PSD の色の設定（${name}）は直せないので、画面の色が少し違います。PSD の保存では、設定はそのまま残ります`);
  if (bits > 8) notes.push(`${bits}bit の PSD です。加工したレイヤーだけ 8bit の細かさになります`);
  return {
    info: { name, converted: p !== null, bits, note: notes.join('。') || null },
    show: (x) => (p ? { ...x, data: toSrgb(p, x.data) } : x),
    keep(out, shown, native) {
      if (!p) return out;
      if (out.data === shown.data) return { ...out, data: new Uint8ClampedArray(native.data) };
      const data = fromSrgb(p, out.data); const s = shown.data; const n = native.data; const o = out.data;
      const dx = out.left - shown.left; const dy = out.top - shown.top;
      for (let y = Math.max(0, -dy); y < Math.min(out.height, shown.height - dy); y++) for (let x = Math.max(0, -dx); x < Math.min(out.width, shown.width - dx); x++) {
        const i = (y * out.width + x) * 4; const j = ((y + dy) * shown.width + x + dx) * 4;
        if (o[i] === s[j] && o[i + 1] === s[j + 1] && o[i + 2] === s[j + 2]) { data[i] = n[j]; data[i + 1] = n[j + 1]; data[i + 2] = n[j + 2]; }
      }
      return { ...out, data };
    },
  };
}
