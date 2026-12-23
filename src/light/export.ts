// ノーマルマップの書き出し（PNG と、キャラのパーツの ZIP）。DOM なし（PNG は PngCodec に任せる）。
import type { RGBAImage } from '../core/types.ts';
import { safeName } from '../rig/export/names.ts';
import { slotLabel, slotsBackToFront } from '../rig/family.ts';
import type { Attachment, PngCodec, RigCharacter, RigTemplate } from '../rig/types.ts';
import { zipStore } from '../util/zip.ts';
import { FLAT_NORMAL, HEIGHT_MAX_SIDE, encodeSlope, imageNormal } from './height.ts';
import { flipGreen, partNormal, resizeNormal } from './parts.ts';
import { sampleSlope } from './shade.ts';
import type { NormalMap, Relief } from './types.ts';

/** 緑の向き。gl = 上が明るい（Blender・Unity・Godot）・dx = 下が明るい（Unreal Engine）。 */
export type GreenAxis = 'gl' | 'dx';
/** 書き出すときに計算する大きさ（画面で使う物より細かい）。 */
export const EXPORT_MAX_SIDE = HEIGHT_MAX_SIDE * 2;
const axis = (n: NormalMap, g: GreenAxis): NormalMap => (g === 'dx' ? flipGreen(n) : n);

/** 絵 1 枚ぶん（絵と同じ画素の大きさ）。 */
export function exportImageNormal(img: RGBAImage, r: Relief, g: GreenAxis = 'gl'): NormalMap {
  return axis(resizeNormal(imageNormal(img, r, EXPORT_MAX_SIDE), img.width, img.height), g);
}

/** 出している絵を奥から順に。 */
export function shownParts(c: RigCharacter, t: RigTemplate): { slot: string; name: string; att: Attachment }[] {
  const out: { slot: string; name: string; att: Attachment }[] = [];
  for (const s of slotsBackToFront(c, t)) { const v = c.slots[s.id]; const att = v && v.active >= 0 ? v.variants[v.active] : undefined; if (att && att.image.width > 0 && att.image.height > 0) out.push({ slot: s.id, name: slotLabel(t, s), att }); }
  return out;
}
/** 基準の姿勢の全身（色とノーマルマップ）。 */
export function wholeFigure(c: RigCharacter, t: RigTemplate, r: Relief, max?: number): { color: RGBAImage; normal: NormalMap } {
  const W = Math.max(1, Math.round(c.width)); const H = Math.max(1, Math.round(c.height));
  const col = new Float32Array(W * H * 4); const sl = new Float32Array(W * H * 2); const s: [number, number] = [0, 0];
  for (const { slot, att } of shownParts(c, t)) {
    const n = partNormal(c, slot, att, r, max); const { width: w, height: h, data } = att.image; const ox = Math.round(att.x); const oy = Math.round(att.y);
    for (let y = Math.max(0, -oy); y < h && y + oy < H; y++) for (let x = Math.max(0, -ox); x < w && x + ox < W; x++) {
      const i = (y * w + x) * 4; const a = data[i + 3] / 255;
      if (a <= 0) continue;
      sampleSlope(n, (x + 0.5) / w, (y + 0.5) / h, s);
      const o = (y + oy) * W + x + ox; const q = o * 4; const b = 1 - a;
      // 半透明の縁は、下の絵の向きと混ぜる。下に何も無い所は、この絵の向きのまま
      const k = col[q + 3] > 0 ? a : 1;
      sl[o * 2] = s[0] * k + sl[o * 2] * (1 - k); sl[o * 2 + 1] = s[1] * k + sl[o * 2 + 1] * (1 - k);
      for (let j = 0; j < 3; j++) col[q + j] = (data[i + j] / 255) * a + col[q + j] * b;
      col[q + 3] = a + col[q + 3] * b;
    }
  }
  const color = new Uint8ClampedArray(W * H * 4); const normal = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const a = col[i * 4 + 3];
    if (a > 0) { for (let j = 0; j < 3; j++) color[i * 4 + j] = Math.round((col[i * 4 + j] / a) * 255); color[i * 4 + 3] = Math.round(a * 255); }
    encodeSlope(normal, i * 4, sl[i * 2], sl[i * 2 + 1]);
  }
  return { color: { data: color, width: W, height: H }, normal: { data: normal, width: W, height: H } };
}
/** キャラの ZIP: 全身と、パーツごとの色とノーマルマップ。 */
export async function exportCharacterNormals(c: RigCharacter, t: RigTemplate, r: Relief, g: GreenAxis, png: PngCodec, onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
  const files: { name: string; data: Uint8Array }[] = []; const parts: { name: string; att: Attachment; slot: string }[] = [];
  for (const s of slotsBackToFront(c, t)) for (const v of c.slots[s.id]?.variants ?? []) if (v.image.width > 0 && v.image.height > 0) parts.push({ slot: s.id, att: v, name: `${slotLabel(t, s)}${(c.slots[s.id]?.variants.length ?? 0) > 1 ? `_${v.name}` : ''}` });
  const all = wholeFigure(c, t, r, EXPORT_MAX_SIDE);
  files.push({ name: '全身_color.png', data: await png.encode(all.color) }, { name: '全身_normal.png', data: await png.encode(axis(all.normal, g)) });
  const used = new Set<string>();
  for (const [i, p] of parts.entries()) {
    onProgress?.(i, parts.length);
    const base = safeName(p.name); let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;
    used.add(name.toLowerCase());
    const n = resizeNormal(partNormal(c, p.slot, p.att, r, EXPORT_MAX_SIDE), p.att.image.width, p.att.image.height);
    files.push({ name: `parts/${name}_color.png`, data: await png.encode(p.att.image) }, { name: `parts/${name}_normal.png`, data: await png.encode(axis(n, g)) });
  }
  onProgress?.(parts.length, parts.length);
  return zipStore(files);
}
export { FLAT_NORMAL };
