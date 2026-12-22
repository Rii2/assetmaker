// ひじ・ひざで分ける: 腕・脚が 1 枚（上腕・太ももだけ）のとき、関節を通る線で 2 枚に切る。
// 両方に関節を中心とした円を残すので、曲げても隙間が開かない。契約: docs/assetmaker/p9-contract.md §3「splitLimbs」。
import type { RGBAImage } from '../core/types.ts';
import type { Attachment, RigCharacter, RigTemplate, Skin, SlotContent, Vec2 } from './types.ts';

const PAIRS: readonly (readonly [upper: string, lower: string])[] = [
  ['armUpperL', 'armLowerL'], ['armUpperR', 'armLowerR'], ['legUpperL', 'legLowerL'], ['legUpperR', 'legLowerR'],
];

/** 絵の無い側の 1 画素。毎回新しく作る（使い回すと、worker の返事で buffer を渡した後は空になり、次の返事が送れない）。 */
const emptyPx = (): RGBAImage => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });

interface Cut { ex: number; ey: number; dx: number; dy: number; r: number }
interface Piece { image: RGBAImage; x: number; y: number; empty: boolean }

/** 切る場所での絵の幅（線に直角の向き）。線から離れた所へ少しずつ広げて探す。 */
function widthAt(list: readonly Attachment[], ex: number, ey: number, dx: number, dy: number): number {
  let best = 0;
  for (let band = 1.5; band <= 4096 && best === 0; band *= 2.5) {
    let lo = Infinity, hi = -Infinity;
    for (const a of list) {
      const { data, width: w, height: h } = a.image;
      for (let j = 0; j < h; j++) {
        const py = a.y + j + 0.5 - ey;
        for (let i = 0; i < w; i++) {
          if (data[(j * w + i) * 4 + 3] === 0) continue;
          const px = a.x + i + 0.5 - ex;
          if (Math.abs(px * dx + py * dy) > band) continue;
          const u = -px * dy + py * dx;
          if (u < lo) lo = u;
          if (u > hi) hi = u;
        }
      }
    }
    if (hi >= lo) best = hi - lo + 1;
  }
  return best;
}

function cutOne(a: Attachment, cut: Cut): { upper: Piece; lower: Piece } {
  const { data, width: w, height: h } = a.image;
  const code = new Uint8Array(w * h);
  const r2 = cut.r * cut.r;
  const box = [[w, h, -1, -1], [w, h, -1, -1]]; // 上・下の x0 y0 x1 y1
  for (let j = 0; j < h; j++) {
    const py = a.y + j + 0.5 - cut.ey;
    for (let i = 0; i < w; i++) {
      if (data[(j * w + i) * 4 + 3] === 0) continue;
      const px = a.x + i + 0.5 - cut.ex;
      const s = px * cut.dx + py * cut.dy;
      const inDisc = px * px + py * py <= r2;
      // 円の中で二重に持つのは不透明の画素だけ（半透明は元の側だけ。重ねると α が上がるため）
      const both = inDisc && data[(j * w + i) * 4 + 3] === 255;
      let k = 0;
      if (s <= 0 || both) k |= 1;
      if (s > 0 || both) k |= 2;
      code[j * w + i] = k;
      for (let side = 0; side < 2; side++) {
        if (!(k & (1 << side))) continue;
        const b = box[side];
        if (i < b[0]) b[0] = i;
        if (j < b[1]) b[1] = j;
        if (i > b[2]) b[2] = i;
        if (j > b[3]) b[3] = j;
      }
    }
  }
  const make = (side: number): Piece => {
    const b = box[side];
    if (b[2] < 0) return { image: emptyPx(), x: Math.round(cut.ex), y: Math.round(cut.ey), empty: true };
    const bw = b[2] - b[0] + 1, bh = b[3] - b[1] + 1;
    const out = new Uint8ClampedArray(bw * bh * 4);
    for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
      const si = (b[1] + j) * w + (b[0] + i);
      if (code[si] & (1 << side)) out.set(data.subarray(si * 4, si * 4 + 4), (j * bw + i) * 4);
    }
    return { image: { data: out, width: bw, height: bh }, x: a.x + b[0], y: a.y + b[1], empty: false };
  };
  return { upper: make(0), lower: make(1) };
}

/** 上の絵を選んでいるスキンに、分けた下の絵も選ばせる（無いと、着替えても上だけ替わる）。lowerOf = 上の絵の id → 下の絵の id。 */
function pairSkin(s: Skin, upper: string, lower: string, lowerOf: ReadonlyMap<string, string>): Skin {
  const p = s.pick[upper];
  const to = typeof p === 'string' ? lowerOf.get(p) : p;
  if (to === undefined) return s;
  const alts = (s.alts?.[upper] ?? []).flatMap((id) => lowerOf.get(id) ?? []);
  return { ...s, pick: { ...s.pick, [lower]: to }, ...(alts.length > 0 ? { alts: { ...s.alts, [lower]: alts } } : {}) };
}

export function splitLimbs(c: RigCharacter, t: RigTemplate): { character: RigCharacter; count: number } {
  void t;
  const slots: Record<string, SlotContent> = { ...c.slots };
  let nextId = c.nextId;
  let skins = c.skins;
  let count = 0;
  for (const [upper, lower] of PAIRS) {
    const up = c.slots[upper];
    const lo = c.slots[lower];
    if (!up || up.variants.length === 0 || (lo && lo.variants.length > 0)) continue;
    const sh: Vec2 | undefined = c.joints[upper];
    const el: Vec2 | undefined = c.joints[lower];
    if (!sh || !el) continue;
    const len = Math.hypot(el.x - sh.x, el.y - sh.y);
    if (!(len > 0.5)) continue;
    const dx = (el.x - sh.x) / len, dy = (el.y - sh.y) / len;
    const width = widthAt(up.variants, el.x, el.y, dx, dy);
    if (!(width > 0)) continue;
    const cut: Cut = { ex: el.x, ey: el.y, dx, dy, r: Math.max(1, width / 2) };
    const pieces = up.variants.map((v) => cutOne(v, cut));
    const ref = pieces[Math.min(Math.max(up.active, 0), pieces.length - 1)];
    if (ref.upper.empty || ref.lower.empty) continue;
    slots[upper] = {
      active: up.active,
      variants: up.variants.map((v, i) => ({ id: v.id, name: v.name, image: pieces[i].upper.image, x: pieces[i].upper.x, y: pieces[i].upper.y })),
    };
    slots[lower] = {
      active: up.active,
      variants: up.variants.map((v, i) => ({ id: 'a' + nextId++, name: v.name, image: pieces[i].lower.image, x: pieces[i].lower.x, y: pieces[i].lower.y })),
    };
    const lowerOf = new Map(up.variants.map((v, i) => [v.id, slots[lower].variants[i].id]));
    skins = skins.map((s) => pairSkin(s, upper, lower, lowerOf));
    count++;
  }
  if (count === 0) return { character: c, count: 0 };
  return { character: { ...c, slots, skins, nextId }, count };
}
