// キャラクターを、スロットごとのグループ付き PSD にする（契約 §3）。DOM なし・Node と worker で動く。
// 上 = 手前。グループ名 = slotLabel、中 = バリエーション（active 以外は非表示。variants[0] が一番上）。
import { initializeCanvas, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { drawSlots, slotLabel, slotsBackToFront } from './family.ts';
import { guideImage } from './mannequin.ts';
import type { Attachment, RigCharacter, RigTemplate } from './types.ts';

// ag-psd は canvas を使う。Node・worker には無いので imageData だけで足りるようにする（src/parts/export.ts と同じ）。
initializeCanvas(
  () => { throw new Error('canvas is not available (rig psd works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

function layerOf(name: string, img: RGBAImage, x: number, y: number, hidden: boolean): Layer {
  return {
    name, left: Math.round(x), top: Math.round(y), ...(hidden ? { hidden: true } : {}),
    imageData: { data: img.data, width: img.width, height: img.height },
  };
}

/** 出している絵を奥 → 手前に重ねる（PSD のサムネイル用）。 */
function composite(c: RigCharacter, t: RigTemplate): Uint8ClampedArray {
  const W = c.width, H = c.height;
  const px = new Uint8ClampedArray(W * H * 4);
  const shown = slotsBackToFront(c, t).flatMap((def): Attachment[] => {
    const content = c.slots[def.id];
    const a = content && content.active >= 0 ? content.variants[content.active] : undefined;
    return a ? [a] : [];
  });
  if (shown.length === 0) return px; // 空の素体。下の控えは 1 画素に 16 バイト使うので、要らない時は作らない
  const acc = new Float32Array(W * H * 4);
  for (const a of shown) {
    const { width: w, height: h, data } = a.image;
    const x0 = Math.round(a.x), y0 = Math.round(a.y);
    for (let y = Math.max(0, -y0); y < h && y0 + y < H; y++) {
      for (let x = Math.max(0, -x0); x < w && x0 + x < W; x++) {
        const s = (y * w + x) * 4;
        const sa = data[s + 3] / 255;
        if (sa <= 0) continue;
        const d = ((y0 + y) * W + x0 + x) * 4;
        const da = acc[d + 3];
        const oa = sa + da * (1 - sa);
        for (let k = 0; k < 3; k++) acc[d + k] = (data[s + k] * sa + acc[d + k] * da * (1 - sa)) / oa;
        acc[d + 3] = oa;
      }
    }
  }
  for (let i = 0; i < px.length; i++) px[i] = i % 4 === 3 ? acc[i] * 255 : acc[i];
  return px;
}

export function buildRigPsd(c: RigCharacter, t: RigTemplate, opt?: { guide?: RGBAImage | null; empty?: boolean }): Uint8Array {
  const children: Layer[] = []; // 下（奥）から
  if (opt?.guide) {
    children.push({ ...layerOf('ガイド', opt.guide, 0, 0, false), opacity: 0.4 });
  }
  if (c.loose.length && !opt?.empty) {
    const kids = [...c.loose].reverse().filter((a) => a.image.width > 0 && a.image.height > 0)
      .map((a) => layerOf(a.name, a.image, a.x, a.y, true));
    if (kids.length) children.push({ name: '未割り当て', hidden: true, opened: false, children: kids });
  }
  // 空の素体には、その体つきで描く物だけを出す（人の素体に動物の耳、動物の素体に人の耳は出さない）
  const draw = new Set(drawSlots(t).map((s) => s.id));
  for (const def of slotsBackToFront(c, t)) {
    if (opt?.empty && !def.custom && !draw.has(def.id)) continue;
    const label = slotLabel(t, def);
    if (opt?.empty) {
      children.push({ name: label, opened: true, children: [{ name: '基本', left: 0, top: 0 }] });
      continue;
    }
    const content = c.slots[def.id];
    if (!content) continue;
    const kids: Layer[] = [];
    for (let i = content.variants.length - 1; i >= 0; i--) {
      const v = content.variants[i];
      if (v.image.width <= 0 || v.image.height <= 0) continue;
      kids.push(layerOf(v.name, v.image, v.x, v.y, i !== content.active));
    }
    if (kids.length) children.push({ name: label, opened: true, children: kids });
  }
  const psd: Psd = {
    width: c.width, height: c.height,
    imageData: { data: composite(c, t), width: c.width, height: c.height },
    children,
  };
  return writePsdUint8Array(psd, { noBackground: true });
}

/**
 * 空の素体の PSD（この上に描いてもらう下敷き）。side = キャンバスの長辺（省略 = c の大きさのまま）。
 * ガイドの人形も同じ倍率にする。縦横の比は素体と同じなので、描いた PSD を取り込むと、関節は素体どおりの所に来る。
 */
export function buildTemplatePsd(c: RigCharacter, t: RigTemplate, side?: number): Uint8Array {
  const guide = guideImage(t);
  if (side === undefined) return buildRigPsd(c, t, { guide, empty: true });
  const k = side / Math.max(t.width, t.height);
  const width = Math.max(1, Math.round(t.width * k)), height = Math.max(1, Math.round(t.height * k));
  return buildRigPsd({ ...c, width, height, slots: {}, loose: [] }, t, { guide: resize(guide, width, height), empty: true });
}
