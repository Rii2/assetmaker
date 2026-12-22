// 試験の道具（試験ではない）: 素体の人形を See-through の 23 種のレイヤーにまとめ、縮めて色をずらした「AI の結果のつもり」を作る。
import { resize } from '../src/core/resample.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { slotsBackToFront } from '../src/rig/family.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { RigSource, RigSourceLayer, RigTemplate } from '../src/rig/types.ts';
import type { SeeTag } from '../src/see-through/names.ts';
import { flatten, type Piece } from '../src/see-through/pixels.ts';

const GROUP: Record<string, SeeTag> = {
  hairFront: 'front hair', hairSideL: 'front hair', hairSideR: 'front hair', hairBack: 'back hair', headAcc: 'headwear', head: 'face', face: 'face', muzzle: 'face', jaw: 'face',
  eyeL: 'eyewhite', eyeR: 'eyewhite', browL: 'eyebrow', browR: 'eyebrow', mouth: 'mouth', nose: 'nose', earL: 'ears', earR: 'ears', animalEarL: 'ears', animalEarR: 'ears',
  neck: 'neck', body: 'topwear', cape: 'topwear', bodyAcc: 'neckwear', hips: 'bottomwear', skirt: 'bottomwear', tail: 'tail', tailMid: 'tail', tailTip: 'tail',
  armUpperL: 'handwear', armLowerL: 'handwear', handL: 'handwear', armUpperR: 'handwear', armLowerR: 'handwear', handR: 'handwear', itemL: 'objects', itemR: 'objects',
  legUpperL: 'legwear', legLowerL: 'legwear', legUpperR: 'legwear', legLowerR: 'legwear', footL: 'footwear', footR: 'footwear',
};

/** 手前から順の絵を、W×H の 1 枚に重ねる。 */
export function compose(W: number, H: number, topFirst: readonly Piece[]): RGBAImage {
  const blank: Piece = { image: { data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, x: 0, y: 0 };
  const f = flatten([blank, ...[...topFirst].reverse()])!;
  if (f.x === 0 && f.y === 0 && f.image.width === W && f.image.height === H) return f.image;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = x - f.x, sy = y - f.y;
    if (sx < 0 || sy < 0 || sx >= f.image.width || sy >= f.image.height) continue;
    const s = (sy * f.image.width + sx) * 4;
    out.set(f.image.data.subarray(s, s + 4), (y * W + x) * 4);
  }
  return { data: out, width: W, height: H };
}

/** 乗算した値どうしの差（最大・4 を超える画素の割合）。 */
export function diff(a: RGBAImage, b: RGBAImage): { max: number; bad: number } {
  let max = 0, bad = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    let d = Math.abs(a.data[i * 4 + 3] - b.data[i * 4 + 3]);
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs((a.data[i * 4 + k] * a.data[i * 4 + 3] - b.data[i * 4 + k] * b.data[i * 4 + 3]) / 255));
    max = Math.max(max, d);
    if (d > 4) bad++;
  }
  return { max, bad: bad / n };
}

export interface Figure { template: RigTemplate; original: RGBAImage; source: RigSource }
/** k = 人形の拡大率。omit = AI が落としたことにする種類。 */
export function seeThroughFigure(id: string, k: number, omit: readonly SeeTag[] = []): Figure {
  const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!;
  const c = buildMannequin(t);
  const W = Math.round(t.width * k), H = Math.round(t.height * k);
  const order: SeeTag[] = [];
  const parts = new Map<SeeTag, Piece[]>();
  for (const s of slotsBackToFront(c, t)) {
    const slot = c.slots[s.id], v = slot?.variants[slot.active], tag = GROUP[s.id];
    if (!v || !tag) continue;
    if (!parts.has(tag)) { parts.set(tag, []); order.push(tag); }
    parts.get(tag)!.push({ image: resize(v.image, v.image.width * k, v.image.height * k), x: Math.round(v.x * k), y: Math.round(v.y * k) });
  }
  const topFirst = [...order].reverse().map((tag) => ({ tag, p: flatten(parts.get(tag)!)! }));
  const original = compose(W, H, topFirst.map((e) => e.p));
  // 正方形へ詰めて 1280 に縮め、色を少しずらし、アルファも変える（AI が描き直したつもり）
  const side = Math.max(W, H), s = 1280 / side, ox = Math.floor((side - W) / 2), oy = Math.floor((side - H) / 2);
  const layers: RigSourceLayer[] = topFirst.filter((e) => !omit.includes(e.tag)).map(({ tag, p }) => {
    const small = resize(p.image, Math.max(1, Math.round(p.image.width * s)), Math.max(1, Math.round(p.image.height * s)));
    const d = small.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = Math.min(255, d[i] + 9); d[i + 1] = Math.max(0, d[i + 1] - 7); if (d[i + 3] > 200) d[i + 3] = 247; }
    return { name: tag, path: [], image: small, x: Math.round((p.x + ox) * s), y: Math.round((p.y + oy) * s), hidden: false };
  });
  return { template: t, original, source: { name: 'figure', width: 1280, height: 1280, layers, scale: 1, skipped: 0 } };
}
