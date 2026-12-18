/// <reference lib="webworker" />
// 切り抜きの重い計算（色で抜く・マスクの仕上げ・ブラシ・合成・線画・PSD の書き出し）。
// 入力の絵・元のマスク（base）は worker が持つ。要求には番号が付き、返事は同じ番号で返る（古い返事は画面側が捨てる）。
import { initializeCanvas, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { keyMask } from './key.ts';
import { extractLineArt } from './lineart.ts';
import { applyStrokes, compose, maskFromAlpha, refineMask } from './mask.ts';
import { keptRatio } from './state.ts';
import type { BrushStroke, KeyOptions, LineArtOptions, Mask, MaskRefine } from './types.ts';

export interface RawImage { data: ArrayBuffer; width: number; height: number }

export type CutoutRequest =
  | { type: 'input'; id: number; image: RawImage }
  | { type: 'base'; id: number; mask: { data: ArrayBuffer; width: number; height: number } }
  /** key があれば色で抜き直して base にする（無ければ今の base）。base が無ければ empty を返す。 */
  | { type: 'bg'; id: number; key: KeyOptions | null; useKey: boolean; strokes: BrushStroke[]; refine: MaskRefine; reach: number }
  | { type: 'line'; id: number; options: LineArtOptions }
  | { type: 'psd'; id: number; layers: { name: string; image: RawImage }[]; width: number; height: number };

export type CutoutReply =
  | { type: 'ok'; id: number }
  | { type: 'bg'; id: number; image: RawImage | null; note: string; removed: number; kept: number }
  | { type: 'line'; id: number; image: RawImage; resolved: { maxLightness: number; maxWidth: number }; coverage: number; note: string }
  | { type: 'psd'; id: number; bytes: ArrayBuffer }
  | { type: 'error'; id: number; message: string };

const post = (m: CutoutReply, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

let input: RGBAImage | null = null;
let limit: Mask | null = null;
let base: Mask | null = null;

const raw = (img: RGBAImage): RawImage => ({ data: img.data.buffer as ArrayBuffer, width: img.width, height: img.height });

initializeCanvas(
  () => { throw new Error('canvas is not available'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

/** src を dst の上に重ねる（非乗算・source-over）。PSD の合成画像用。 */
function overlay(dst: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < dst.length; i += 4) {
    const sa = src[i + 3] / 255;
    if (sa === 0) continue;
    const da = dst[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    for (let c = 0; c < 3; c++) dst[i + c] = (src[i + c] * sa + dst[i + c] * da * (1 - sa)) / oa;
    dst[i + 3] = oa * 255;
  }
}

function handle(m: CutoutRequest): void {
  switch (m.type) {
    case 'input': {
      input = { data: new Uint8ClampedArray(m.image.data), width: m.image.width, height: m.image.height };
      limit = maskFromAlpha(input);
      base = null;
      post({ type: 'ok', id: m.id });
      return;
    }
    case 'base': {
      base = { data: new Uint8Array(m.mask.data), width: m.mask.width, height: m.mask.height };
      post({ type: 'ok', id: m.id });
      return;
    }
    case 'bg': {
      if (!input) { post({ type: 'bg', id: m.id, image: null, note: '', removed: 0, kept: 0 }); return; }
      let note = '';
      let removed = -1;
      if (m.useKey) {
        if (!m.key) { base = null; } else {
          const k = keyMask(input, m.key);
          base = k.mask;
          note = k.note;
          removed = k.removed;
        }
      }
      if (!base) { post({ type: 'bg', id: m.id, image: null, note, removed: Math.max(0, removed), kept: 0 }); return; }
      const edited = m.strokes.length ? applyStrokes(base, m.strokes, limit ?? undefined) : base;
      const refined = refineMask(edited, m.refine);
      const image = compose(input, refined, { defringe: m.refine.defringe, reach: m.reach });
      const kept = keptRatio(input.data, image.data);
      post({ type: 'bg', id: m.id, image: raw(image), note, removed, kept }, [image.data.buffer as ArrayBuffer]);
      return;
    }
    case 'line': {
      if (!input) { post({ type: 'error', id: m.id, message: '画像がありません' }); return; }
      const r = extractLineArt(input, m.options);
      post({ type: 'line', id: m.id, image: raw(r.image), resolved: r.resolved, coverage: r.coverage, note: r.note ?? '' }, [r.image.data.buffer as ArrayBuffer]);
      return;
    }
    case 'psd': {
      // 下が先（ag-psd の並び）。layers は上から。
      const children: Layer[] = [...m.layers].reverse().map((l) => ({
        name: l.name, left: 0, top: 0,
        imageData: { data: new Uint8ClampedArray(l.image.data), width: l.image.width, height: l.image.height },
      }));
      const comp = new Uint8ClampedArray(m.width * m.height * 4);
      for (const l of [...m.layers].reverse()) overlay(comp, new Uint8ClampedArray(l.image.data));
      const psd: Psd = { width: m.width, height: m.height, imageData: { data: comp, width: m.width, height: m.height }, children };
      const u = writePsdUint8Array(psd, { noBackground: true });
      const buf = u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
      post({ type: 'psd', id: m.id, bytes: buf }, [buf]);
      return;
    }
  }
}

self.onmessage = (e: MessageEvent<CutoutRequest>) => {
  try {
    handle(e.data);
  } catch (err) {
    post({ type: 'error', id: e.data.id, message: err instanceof Error ? err.message : String(err) });
  }
};
