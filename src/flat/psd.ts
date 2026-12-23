// 下塗りの書き出し: 線画と、色 1 つを 1 枚にした PSD。DOM なし。
import { initializeCanvas, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { toHex, type FlatPlan, type PaintRow } from './model.ts';
import type { Labels, Region } from './types.ts';

// 画素の入れ物だけを渡す（本物の canvas は使わない。src/export/psd.ts と同じ）
initializeCanvas(
  () => { throw new Error('canvas is not available (flat/psd.ts works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

/** 線画の下に置く、色だけの絵（透明な地）。 */
export function flatPicture(labels: Labels, w: number, h: number, plan: FlatPlan): RGBAImage {
  const lut = new Uint32Array(plan.of.length + 1); const rgb = new Map(plan.paints.map((p) => [p.id, p.rgb]));
  plan.of.forEach((id, i) => { const c = rgb.get(id); if (c) lut[i + 1] = ((255 << 24) | (c.b << 16) | (c.g << 8) | c.r) >>> 0; });
  const out = new Uint32Array(w * h); for (let i = 0; i < out.length; i++) out[i] = lut[labels[i]];
  return { data: new Uint8ClampedArray(out.buffer), width: w, height: h };
}
/** 線を色の上に重ねる（src-over・アルファは掛けていない値）。base を書き換える。 */
export function layLine(base: RGBAImage, line: RGBAImage): RGBAImage {
  const d = base.data; const s = line.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = s[i + 3]; if (a === 0) continue;
    if (a === 255 || d[i + 3] === 0) { d[i] = s[i]; d[i + 1] = s[i + 1]; d[i + 2] = s[i + 2]; d[i + 3] = a; continue; }
    const b = d[i + 3] * (255 - a) / 255; const o = a + b;
    for (let k = 0; k < 3; k++) d[i + k] = (s[i + k] * a + d[i + k] * b) / o;
    d[i + 3] = o;
  }
  return base;
}
/** 色 1 つ分のレイヤーの画素（塗った範囲だけに切り詰める）。 */
export function paintLayer(labels: Labels, w: number, regions: readonly Region[], row: PaintRow): { left: number; top: number; image: RGBAImage } {
  let x0 = Infinity; let y0 = Infinity; let x1 = 0; let y1 = 0; const on = new Uint8Array(regions.length + 1);
  for (const r of row.regions) { const b = regions[r - 1]; on[r] = 1; x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  const lw = x1 - x0; const lh = y1 - y0; const out = new Uint32Array(lw * lh); const c = row.paint.rgb; const v = ((255 << 24) | (c.b << 16) | (c.g << 8) | c.r) >>> 0;
  for (let y = 0; y < lh; y++) { const s = (y + y0) * w + x0; const o = y * lw; for (let x = 0; x < lw; x++) if (on[labels[s + x]]) out[o + x] = v; }
  return { left: x0, top: y0, image: { data: new Uint8ClampedArray(out.buffer), width: lw, height: lh } };
}

export interface FlatPsdInput { width: number; height: number; line: RGBAImage; labels: Labels; regions: readonly Region[]; plan: FlatPlan; rows: readonly PaintRow[]; /** いちばん下に白い紙を敷く。 */ paper: boolean }
/** 上から: 線画 / 下塗り（色ごとのレイヤーを入れたグループ）/ 紙。 */
export function flatPsd(o: FlatPsdInput): Uint8Array {
  const { width: w, height: h } = o; const px = (i: RGBAImage): ImageData => ({ data: i.data, width: i.width, height: i.height }) as ImageData;
  const children: Layer[] = []; // 下が先（ag-psd の並び）
  const comp = layLine(flatPicture(o.labels, w, h, o.plan), o.line);
  if (o.paper) {
    const white = new Uint8ClampedArray(w * h * 4).fill(255); children.push({ name: '紙', left: 0, top: 0, imageData: px({ data: white, width: w, height: h }) });
    const d = comp.data; for (let i = 0; i < d.length; i += 4) { const a = d[i + 3]; if (a === 255) continue; for (let k = 0; k < 3; k++) d[i + k] = (d[i + k] * a + 255 * (255 - a)) / 255; d[i + 3] = 255; }
  }
  const flats = [...o.rows].reverse().map((r): Layer => { const l = paintLayer(o.labels, w, o.regions, r); return { name: r.paint.name || `${r.label} ${toHex(r.paint.rgb)}`, left: l.left, top: l.top, imageData: px(l.image) }; });
  if (flats.length) children.push({ name: '下塗り', opened: true, children: flats });
  children.push({ name: '線画', left: 0, top: 0, imageData: px(o.line) });
  const psd: Psd = { width: w, height: h, imageData: px(comp), children };
  return writePsdUint8Array(psd, { noBackground: true });
}
