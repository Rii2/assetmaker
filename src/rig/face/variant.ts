// 目と口の差分を絵の AI（ComfyUI）で作るときの計算: 渡す絵・塗る所・返った絵からパーツを切り出す。DOM も通信も持たない。
// 決まり: 塗った所の外の画素は 1 つも変えない（塗った所の外は、今のパーツの画素をそのまま写す）。docs/assetmaker/face-contract.md §9。
import { resize } from '../../core/resample.ts';
import type { RGBAImage } from '../../core/types.ts';
import { addVariant } from '../character.ts';
import { boneOrder, slotDef, variantTag } from '../family.ts';
import { renderFrame } from '../raster.ts';
import { solve } from '../skeleton.ts';
import { opaqueBox } from './box.ts';
import { headShape } from './warp.ts';
import type { Attachment, DrawItem, Rect, RigCharacter, RigTemplate } from '../types.ts';

export type VariantKind = 'eyesClosed' | 'eyesSmile' | 'eyesWide' | 'mouthOpen' | 'mouthClosed' | 'mouthSmile';
export interface KindDef {
  id: VariantKind;
  /** 画面の名前と、できたバリエーションの名前（「閉じ」「開き」は、まばたきと口パクがそのまま使う）。 */
  label: string; variant: string;
  part: 'eyes' | 'mouth';
  prompt: string; negative: string;
  /** 描き直しの強さの初めの値。 */
  strength: number;
}
const STYLE = 'anime style, clean lineart, flat cel shading, same art style';
const BAD = 'blurry, lowres, extra eyes, extra mouth, deformed, text, watermark';
export const VARIANT_KINDS: readonly KindDef[] = [
  { id: 'eyesClosed', label: '閉じた目', variant: '閉じ（AI）', part: 'eyes', prompt: `closed eyes, eyelashes, relaxed face, ${STYLE}`, negative: `open eyes, iris, pupils, ${BAD}`, strength: 0.8 },
  { id: 'eyesSmile', label: '笑った目', variant: '笑い目（AI）', part: 'eyes', prompt: `happy closed eyes, smiling eyes, curved eyelids, ${STYLE}`, negative: `open eyes, iris, pupils, ${BAD}`, strength: 0.8 },
  { id: 'eyesWide', label: '驚いた目', variant: '驚き目（AI）', part: 'eyes', prompt: `wide-eyed, surprised, small pupils, ${STYLE}`, negative: `closed eyes, ${BAD}`, strength: 0.6 },
  { id: 'mouthOpen', label: '開いた口', variant: '開き（AI）', part: 'mouth', prompt: `open mouth, talking, ${STYLE}`, negative: `closed mouth, ${BAD}`, strength: 0.75 },
  { id: 'mouthClosed', label: '閉じた口', variant: '閉じ（AI）', part: 'mouth', prompt: `closed mouth, thin line mouth, calm, ${STYLE}`, negative: `open mouth, teeth, tongue, ${BAD}`, strength: 0.75 },
  { id: 'mouthSmile', label: '笑った口', variant: '笑い口（AI）', part: 'mouth', prompt: `big smile, grin, ${STYLE}`, negative: `frown, ${BAD}`, strength: 0.75 },
];
export const kindOf = (id: VariantKind): KindDef => VARIANT_KINDS.find((k) => k.id === id)!;

/** AI に渡す絵の 1 辺。大きい型のモデル（XL 系）は 1024、ほかは 768。 */
export const aiSize = (checkpoint: string): number => (/xl|pony|illustrious|noob|animagine|anima/i.test(checkpoint) ? 1024 : 768);
/** 塗る所を持つ絵の 1 辺（画面で塗る細かさ）。 */
export const MASK_SIZE = 384;

/** 今出ている絵と、その見えている所の外接（キャンバスの座標）。 */
export interface OldPart { slot: string; a: Attachment; box: Rect }
export interface VariantPlan {
  kind: KindDef;
  /** 切り出す正方形（キャンバスの座標・整数）。 */
  region: Rect;
  /** 今の絵（スロットごと）。 */
  old: readonly OldPart[];
  /** 目を左右に分ける線（キャンバスの x）と、左にある方の番号。 */
  cut: { x: number; left: number } | null;
  /** 髪と飾りを除いた頭（パーツあり）と、そこからパーツを抜いた物。 */
  face: readonly DrawItem[]; skin: readonly DrawItem[];
}

/** 頭の骨と、その先の骨。 */
const HEAD_BONES = (() => {
  const set = new Set(['head']);
  for (const b of boneOrder()) if (b.parent && set.has(b.parent)) set.add(b.id);
  return set;
})();
const BG: [number, number, number] = [238, 238, 240];

/** 作る前の下ごしらえ。パーツが無ければ理由の文。 */
export function planVariant(char: RigCharacter, t: RigTemplate, id: VariantKind): VariantPlan | string {
  const kind = kindOf(id);
  // いつもの顔（向き・まぶた）は掛けず、描いたままの絵を渡す
  const { face: _face, ...c } = char as RigCharacter;
  const old: OldPart[] = [];
  for (const slot of kind.part === 'eyes' ? ['eyeL', 'eyeR'] : ['mouth']) {
    const s = c.slots[slot]; const a: Attachment | undefined = s && s.active >= 0 ? s.variants[s.active] : undefined;
    const b = a && opaqueBox(a.image);
    if (a && b) old.push({ slot, a, box: { x: a.x + b.x, y: a.y + b.y, w: b.w, h: b.h } });
  }
  if (!old.length) return kind.part === 'eyes' ? '目のパーツが出ていません。② で「目」に絵を入れると作れます' : '口のパーツが出ていません。② で「口」に絵を入れると作れます';
  const boxes = old.map((o) => o.box);
  const x0 = Math.min(...boxes.map((b) => b.x)); const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y0 = Math.min(...boxes.map((b) => b.y)); const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  // 顔の様子が分かるだけの広さ: パーツの 1.5〜2.2 倍か、頭の幅の 0.8 倍の大きい方
  const side = Math.max(32, Math.ceil(Math.max((x1 - x0) * 1.5, (y1 - y0) * 2.2, headShape(c, t).rx * 1.6)));
  const region = { x: Math.round((x0 + x1) / 2 - side / 2), y: Math.round((y0 + y1) / 2 - side / 2), w: side, h: side };
  // 髪・飾り・自由なパーツは除く（目や口に掛かっていると、差分に写り込む）
  const face = solve(c, t, null).items.filter((it) => {
    const def = slotDef(c, it.slot);
    return !!def && !def.custom && def.id !== 'headAcc' && def.group !== 'hair' && (HEAD_BONES.has(def.bone) || def.id === 'neck' || def.id === 'body');
  });
  const mid = (b: Rect): number => b.x + b.w / 2;
  return {
    kind, region, old, face, skin: face.filter((it) => !old.some((o) => o.slot === it.slot)),
    cut: old.length === 2 ? { x: (mid(boxes[0]) + mid(boxes[1])) / 2, left: mid(boxes[0]) < mid(boxes[1]) ? 0 : 1 } : null,
  };
}

/** AI に渡す絵（不透明・size 四方）。 */
export const planImage = (p: VariantPlan, size: number): RGBAImage => fit(renderFrame(p.face, p.region, { scale: size / p.region.w, background: BG }), size);
const fit = (im: RGBAImage, size: number): RGBAImage => (im.width === size && im.height === size ? im : resize(im, size, size));

/** 塗る所の初めの形（MASK_SIZE 四方・0〜255）: パーツをゆったり囲む、角の丸い四角。口は、開いた分が入るように下へ広く取る。 */
export function defaultMask(p: VariantPlan, grow = 1): Uint8Array {
  const n = MASK_SIZE; const out = new Uint8Array(n * n); const k = n / p.region.w;
  for (const { box: b } of p.old) {
    const mouth = p.kind.part === 'mouth';
    const rx = Math.max(b.w * (mouth ? 0.85 : 0.68), mouth ? b.h * 0.7 : 0) * k * grow;
    const up = (mouth ? Math.max(b.h * 0.8, b.w * 0.3) : b.h * 0.66) * k * grow;
    const down = (mouth ? Math.max(b.h * 1.2, b.w * 0.75) : b.h * 0.66) * k * grow;
    const cx = (b.x + b.w / 2 - p.region.x) * k; const cy = (b.y + b.h / 2 - p.region.y) * k;
    for (let y = Math.max(0, Math.floor(cy - up)); y < Math.min(n, cy + down); y++) for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(n, cx + rx); x++) {
      const u = (x + 0.5 - cx) / rx; const v = (y + 0.5 - cy) / (y + 0.5 < cy ? up : down);
      if (u ** 4 + v ** 4 <= 1) out[y * n + x] = 255;
    }
  }
  // まゆは別のパーツなので、まゆとその上は塗らない（描き直されると、まゆが二重になる）。目に重なっている所は、目を優先する
  const alphaAt = (a: Attachment, x: number, y: number): number => { const i = Math.floor(x) - a.x; const j = Math.floor(y) - a.y; return i < 0 || j < 0 || i >= a.image.width || j >= a.image.height ? 0 : a.image.data[(j * a.image.width + i) * 4 + 3]; };
  const brows = p.kind.part === 'eyes' ? p.face.filter((it) => it.slot === 'browL' || it.slot === 'browR') : [];
  if (brows.length) for (let x = 0; x < n; x++) {
    const cx = (x + 0.5) / k + p.region.x; let above = false;
    for (let y = n - 1; y >= 0; y--) {      // 下から上へ。まゆに当たったら、そこから上は塗らない
      const cy = (y + 0.5) / k + p.region.y;
      above ||= brows.some((b) => [[0, 0], [2, 0], [-2, 0], [0, -2]].some(([dx, dy]) => alphaAt(b.attachment, cx + dx, cy + dy) > 0));
      if (above && !p.old.some((o) => alphaAt(o.a, cx, cy) > 0)) out[y * n + x] = 0;
    }
  }
  return out;
}
/** 丸い筆で塗る（add = false は消す）。書き換える。 */
export function paintMask(m: Uint8Array, x: number, y: number, r: number, add: boolean): void {
  const n = MASK_SIZE;
  for (let j = Math.max(0, Math.floor(y - r)); j < Math.min(n, y + r); j++) for (let i = Math.max(0, Math.floor(x - r)); i < Math.min(n, x + r); i++) {
    if ((i + 0.5 - x) ** 2 + (j + 0.5 - y) ** 2 <= r * r) m[j * n + i] = add ? 255 : 0;
  }
}
export const maskEmpty = (m: Uint8Array): boolean => !m.some((v) => v > 0);
/** AI に渡す印（白 = 描き直す所・不透明）。 */
export function maskImage(m: Uint8Array, size: number): RGBAImage {
  const n = MASK_SIZE; const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < n * n; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = m[i]; data[i * 4 + 3] = 255; }
  return fit({ data, width: n, height: n }, size);
}

/** 少しでも見える画素の外接。 */
function shownBox({ data, width: w, height: h }: RGBAImage): Rect | null {
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const step = (v: number, a: number, b: number): number => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
export interface CutPart { slot: string; image: RGBAImage; x: number; y: number }

/**
 * 返った絵から、新しいパーツを切り出す（キャンバスの画素）。
 * 塗った所: 肌と同じ所は透明、違う所だけを残す。塗った所の外: 今のパーツの画素をそのまま写す（= 替えても 1 画素も変わらない）。
 * 塗った所に何も描かれていなければ、そのスロットは返さない。
 */
export function cutVariant(p: VariantPlan, result: RGBAImage, mask: Uint8Array): CutPart[] {
  const { w, h } = p.region;
  const got = result.width === w && result.height === h ? result : resize(result, w, h);
  const face = renderFrame(p.face, p.region, { background: BG }); const skin = renderFrame(p.skin, p.region, { background: BG });
  const bare = renderFrame(p.skin, p.region);
  const n = MASK_SIZE;
  const inside = (x: number, y: number): boolean => {
    const i = Math.min(n - 1, Math.floor(((x + 0.5) / w) * n)); const j = Math.min(n - 1, Math.floor(((y + 0.5) / h) * n));
    return mask[j * n + i] >= 128;
  };
  // 塗っていない所で、全体の色のずれを測って戻す（絵を通しただけで少し変わるため）
  const drift = [0, 0, 0]; let c = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (y * w + x) * 4;
    if (inside(x, y) || bare.data[i + 3] < 250) continue;
    c++; for (let k = 0; k < 3; k++) drift[k] += Math.max(-24, Math.min(24, got.data[i + k] - face.data[i + k]));
  }
  if (c > 50) for (let k = 0; k < 3; k++) drift[k] /= c; else drift.fill(0);

  const alpha = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!inside(x, y)) continue;
    const i = (y * w + x) * 4; let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(got.data[i + k] - drift[k] - skin.data[i + k]));
    // パーツの下に肌が描かれていない所は、返った絵をそのまま使う
    alpha[y * w + x] = bare.data[i + 3] < 200 ? 1 : step(d, 12, 40);
  }
  // 小さな点（ざらつき）を落とす: まわりにほとんど何も無い画素
  const kept = alpha.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = alpha[y * w + x];
    if (v === 0) continue;
    let s = 0;
    for (let j = Math.max(0, y - 2); j <= Math.min(h - 1, y + 2); j++) for (let i = Math.max(0, x - 2); i <= Math.min(w - 1, x + 2); i++) s += alpha[j * w + i];
    if (s < 3.5) kept[y * w + x] = 0;
  }
  const out: CutPart[] = [];
  p.old.forEach(({ slot, a }, si) => {
    const mine = (x: number): boolean => !p.cut || (x + p.region.x + 0.5 < p.cut.x) === (si === p.cut.left);
    // 今の絵と切り出す正方形の両方を覆う広さで組み、最後に透明なふちを落とす
    const bx = Math.min(a.x, p.region.x); const by = Math.min(a.y, p.region.y);
    const bw = Math.max(a.x + a.image.width, p.region.x + w) - bx; const bh = Math.max(a.y + a.image.height, p.region.y + h) - by;
    const full: RGBAImage = { data: new Uint8ClampedArray(bw * bh * 4), width: bw, height: bh };
    for (let y = 0; y < a.image.height; y++) {
      const s = y * a.image.width * 4;
      full.data.set(a.image.data.subarray(s, s + a.image.width * 4), ((y + a.y - by) * bw + a.x - bx) * 4);
    }
    let drawn = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!inside(x, y)) continue;
      const s = y * w + x; const i = s * 4; const o = ((y + p.region.y - by) * bw + x + p.region.x - bx) * 4;
      const v = mine(x) ? Math.round(kept[s] * 255) : 0;
      if (v > 0) { drawn++; for (let k = 0; k < 3; k++) full.data[o + k] = got.data[i + k] - drift[k]; } else full.data.fill(0, o, o + 3);
      full.data[o + 3] = v;
    }
    const box = drawn >= 4 ? shownBox(full) : null;
    if (!box) return;
    const data = new Uint8ClampedArray(box.w * box.h * 4);
    for (let y = 0; y < box.h; y++) { const s = ((y + box.y) * bw + box.x) * 4; data.set(full.data.subarray(s, s + box.w * 4), y * box.w * 4); }
    out.push({ slot, image: { data, width: box.w, height: box.h }, x: box.x + bx, y: box.y + by });
  });
  return out;
}

/**
 * 切り出したパーツをバリエーションに足す。「閉じ」「開き」は、同じ印の絵が前からあっても、足した方が先に選ばれる（出している絵は変えない）。
 * 入らなければ（数の上限など）元のまま。
 */
export function addParts(c: RigCharacter, p: VariantPlan, parts: readonly CutPart[]): RigCharacter {
  let out = c;
  for (const part of parts) {
    const before = out.slots[part.slot];
    const next = addVariant(out, part.slot, p.kind.variant, part.image, part.x, part.y);
    if (next === out || !before) return c;
    const s = next.slots[part.slot]; const added = s.variants[s.variants.length - 1]; const tag = variantTag(added.name);
    const at = tag ? before.variants.findIndex((v) => variantTag(v.name) === tag) : -1;
    if (at < 0) { out = next; continue; }
    const variants = [...before.variants.slice(0, at), added, ...before.variants.slice(at)];
    out = { ...next, slots: { ...next.slots, [part.slot]: { variants, active: before.active >= at ? before.active + 1 : before.active } } };
  }
  return out;
}
