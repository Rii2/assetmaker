// 隠れた所を AI で描き足す（契約 docs/assetmaker/top3-contract.md §1）。DOM を使わない（Node で試験する）。
// 流れ: worker の planFill（色を広げて埋めた絵と、埋めた所の印）→ 絵ごとに AI サーバの /api/inpaint → 埋めた所の RGB だけ差し替える。
// アルファは色を広げたときの値のまま（遠い所ほど薄い）。見えていた所・自分の画素には触れない。
import type { RGBAImage } from '../core/types.ts';
import type { FillItem } from './fill.ts';
import type { Attachment, PngCodec, RigCharacter, SlotContent } from './types.ts';

/** 1 枚の描き足し: image（PNG）と mask（PNG・白 = 塗る）→ 結果の PNG（同じ大きさの RGBA）。 */
export type InpaintCall = (image: Uint8Array, mask: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array>;

/** 埋めた所の印を、白黒の不透明な絵にする（白 = 塗る）。 */
export function maskImage(mask: Uint8Array, width: number, height: number): RGBAImage {
  if (mask.length !== width * height) throw new RangeError('印の大きさが絵と違います');
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i] ? 255 : 0;
    const o = i * 4;
    data[o] = v; data[o + 1] = v; data[o + 2] = v; data[o + 3] = 255;
  }
  return { data, width, height };
}

/** base の、mask が 1 の画素の RGB だけを painted の RGB にした新しい絵（アルファは base のまま）。 */
export function mergePainted(base: RGBAImage, painted: RGBAImage, mask: Uint8Array): RGBAImage {
  if (painted.width !== base.width || painted.height !== base.height) throw new RangeError('描き足しの結果の大きさが違います');
  const data = new Uint8ClampedArray(base.data);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const o = i * 4;
    data[o] = painted.data[o];
    data[o + 1] = painted.data[o + 1];
    data[o + 2] = painted.data[o + 2];
  }
  return { data, width: base.width, height: base.height };
}

function findAttachment(c: RigCharacter, slotId: string, id: string): { content: SlotContent; index: number } | null {
  const content = Object.hasOwn(c.slots, slotId) ? c.slots[slotId] : undefined;
  if (!content) return null;
  const index = content.variants.findIndex((v) => v.id === id);
  return index < 0 ? null : { content, index };
}

/**
 * planFill の結果（character・items）の絵を、AI で塗り直す。1 枚ずつ（サーバの列は 1 本）。
 * 戻り値の painted = 塗り直せた枚数。中止は signal（途中までの物は捨てず、塗れた所まで返す）。
 */
export async function aiFillCharacter(c: RigCharacter, items: readonly FillItem[], png: PngCodec, call: InpaintCall,
  hooks?: { signal?: AbortSignal; onProgress?(done: number, total: number): void }): Promise<{ character: RigCharacter; painted: number }> {
  let slots: Record<string, SlotContent> | null = null;
  let painted = 0;
  let done = 0;
  for (const it of items) {
    if (hooks?.signal?.aborted) break;
    const found = findAttachment(c, it.slotId, it.attachmentId);
    if (!found) { hooks?.onProgress?.(++done, items.length); continue; }
    const att = found.content.variants[found.index];
    const img = att.image;
    if (it.mask.length !== img.width * img.height) { hooks?.onProgress?.(++done, items.length); continue; }
    const [imageBytes, maskBytes] = await Promise.all([png.encode(img), png.encode(maskImage(it.mask, img.width, img.height))]);
    const out = await png.decode(await call(imageBytes, maskBytes, hooks?.signal));
    const next: Attachment = { ...att, image: mergePainted(img, out, it.mask) };
    slots ??= { ...c.slots };
    const cur = slots[it.slotId];
    slots[it.slotId] = { variants: cur.variants.map((v, k) => (k === found.index ? next : v)), active: cur.active };
    painted++;
    hooks?.onProgress?.(++done, items.length);
  }
  return { character: slots ? { ...c, slots } : c, painted };
}
