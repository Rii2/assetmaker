// 詰めたシート（job.trim）: コマごとに透明な縁を切り、同じ絵は 1 つにまとめて、atlas.ts の並べ方で 1 枚にする（pro-contract.md §9）。
import type { RGBAImage } from '../../core/types.ts';
import { RigError } from '../types.ts';
import { packAtlas } from './atlas.ts';

export interface TrimRect { x: number; y: number; w: number; h: number }
/** コマ 1 つの置き場所。frame = シートの中・source = 切る前のコマ（cellW × cellH）の中。 */
export interface TrimFrame { frame: TrimRect; source: TrimRect }

/** 不透明（α > 0）な所の外接。全部透明なら左上の 1 画素。 */
export function opaqueRect(img: RGBAImage): TrimRect {
  const { width: w, height: h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] === 0) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? { x: 0, y: 0, w: 1, h: 1 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function crop(img: RGBAImage, r: TrimRect): RGBAImage {
  const data = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) { const from = ((r.y + y) * img.width + r.x) * 4; data.set(img.data.subarray(from, from + r.w * 4), y * r.w * 4); }
  return { data, width: r.w, height: r.h };
}

const keyOf = (img: RGBAImage): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < img.data.length; i++) h = Math.imul(h ^ img.data[i], 0x01000193);
  return `${img.width}x${img.height}:${h >>> 0}`;
};
const sameImage = (a: RGBAImage, b: RGBAImage): boolean => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);

const tooBig = (): RigError => new RigError('too_large', '詰めてもシートが上限に入りません。大きさかコマ数を下げるか、動きごとのシートにしてください');

/** コマを順に add して、最後に finish で 1 枚にする。持つのは、切ったあとの違う絵だけ。 */
export function trimPacker(maxSide: number): { add(cell: RGBAImage): void; finish(): { sheet: RGBAImage; frames: TrimFrame[] } } {
  const images: RGBAImage[] = [];
  const seen = new Map<string, number[]>();
  const list: { image: number; source: TrimRect }[] = [];
  let area = 0;
  return {
    add(cell) {
      const source = opaqueRect(cell);
      const cut = crop(cell, source);
      const key = keyOf(cut);
      const same = seen.get(key) ?? [];
      let at = same.find((i) => sameImage(images[i], cut));
      if (at === undefined) {
        area += cut.width * cut.height;
        if (area > maxSide * maxSide) throw tooBig(); // 入り切らないと分かった時点で止める（持つ量もここまで）
        at = images.push(cut) - 1;
        same.push(at);
        seen.set(key, same);
      }
      list.push({ image: at, source });
    },
    finish() {
      const layout = packAtlas(images.map((i) => ({ w: i.width, h: i.height })), maxSide);
      if (!layout || layout.pages.length !== 1) throw tooBig();
      const { w, h } = layout.pages[0];
      const sheet: RGBAImage = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      images.forEach((img, i) => {
        const p = layout.places[i];
        for (let y = 0; y < img.height; y++) sheet.data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), ((p.y + y) * w + p.x) * 4);
      });
      return { sheet, frames: list.map((f) => { const p = layout.places[f.image]; return { frame: { x: p.x, y: p.y, w: f.source.w, h: f.source.h }, source: f.source }; }) };
    },
  };
}
