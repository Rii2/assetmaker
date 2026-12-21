// 隠れた所を埋める: 1 枚絵から切ったパーツは、手前のパーツの下が抜けている。動かすと穴が見えるので、
// 手前に隠れていた範囲だけ、縁の色を広げて埋める（見えていた所・自分の画素には触れない）。契約: docs/assetmaker/p9-contract.md §3「fillHidden」。
import type { RGBAImage } from '../core/types.ts';
import { slotsBackToFront } from './family.ts';
import type { Attachment, Rect, RigCharacter, RigTemplate, SlotContent } from './types.ts';

const STRAIGHT = 10;
const DIAG = 14;
const NEIGH: readonly (readonly [number, number, number])[] = [
  [1, 0, STRAIGHT], [-1, 0, STRAIGHT], [0, 1, STRAIGHT], [0, -1, STRAIGHT],
  [1, 1, DIAG], [-1, 1, DIAG], [1, -1, DIAG], [-1, -1, DIAG],
];
const MAX_REACH = 256;
const DEFAULT_REACH_MAX = 48;

function intersect(a: Rect, b: Rect): Rect | null {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
const rectOf = (a: Attachment): Rect => ({ x: a.x, y: a.y, w: a.image.width, h: a.image.height });

/** 1 枚の絵のうち、occluders（手前の絵）に隠れている範囲を、reach 以内で埋める。埋める所が無ければ同じ物を返す。
 *  mask = 新しい絵と同じ大きさで、埋めた画素が 1（AI の描き足しはこの所だけ塗り直す）。 */
function fillOne(v: Attachment, occluders: readonly Attachment[], reach: number): { att: Attachment; changed: boolean; mask: Uint8Array | null } {
  const own = rectOf(v);
  const grown: Rect = { x: own.x - reach, y: own.y - reach, w: own.w + reach * 2, h: own.h + reach * 2 };
  const near = occluders.filter((o) => intersect(rectOf(o), grown));
  if (near.length === 0) return { att: v, changed: false, mask: null };
  // 埋められる範囲 = 手前の絵の外接の和 ∩ 自分の外接 + reach。そのまわり 1 画素までを見る
  let u: Rect | null = null;
  for (const o of near) {
    const r = intersect(rectOf(o), grown);
    if (!r) continue;
    if (!u) u = r;
    else {
      const x0 = Math.min(u.x, r.x), y0 = Math.min(u.y, r.y);
      u = { x: x0, y: y0, w: Math.max(u.x + u.w, r.x + r.w) - x0, h: Math.max(u.y + u.h, r.y + r.h) - y0 };
    }
  }
  if (!u) return { att: v, changed: false, mask: null };
  const W = u.w, H = u.h;
  if (W * H > 48_000_000) return { att: v, changed: false, mask: null };
  const occ = new Uint8Array(W * H);
  for (const o of near) {
    const r = intersect(rectOf(o), u);
    if (!r) continue;
    const d = o.image.data, ow = o.image.width;
    for (let y = r.y; y < r.y + r.h; y++) {
      const orow = (y - o.y) * ow - o.x;
      const row = (y - u.y) * W - u.x;
      for (let x = r.x; x < r.x + r.w; x++) if (d[(orow + x) * 4 + 3] > 0) occ[row + x] = 1;
    }
  }
  const ow = v.image.width, oh = v.image.height, od = v.image.data;
  const ownAlpha = (x: number, y: number): number => {
    const ix = x - v.x, iy = y - v.y;
    return ix < 0 || iy < 0 || ix >= ow || iy >= oh ? 0 : od[(iy * ow + ix) * 4 + 3];
  };
  // 埋める候補 = 隠れていて、自分の画素が無い所
  const fillable = new Uint8Array(W * H);
  let any = false;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (occ[y * W + x] && ownAlpha(u.x + x, u.y + y) === 0) { fillable[y * W + x] = 1; any = true; }
  }
  if (!any) return { att: v, changed: false, mask: null };

  const maxD = reach * STRAIGHT;
  const dist = new Uint16Array(W * H).fill(65535);
  const src = new Int32Array(W * H).fill(-1);
  const buckets: number[][] = Array.from({ length: maxD + DIAG + 1 }, () => []);
  // 種 = 自分の画素のうち、埋める候補に隣り合う物
  const x0 = Math.max(own.x, u.x - 1), x1 = Math.min(own.x + ow, u.x + W + 1);
  const y0 = Math.max(own.y, u.y - 1), y1 = Math.min(own.y + oh, u.y + H + 1);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const si = (y - v.y) * ow + (x - v.x);
    if (od[si * 4 + 3] === 0) continue;
    for (const [dx, dy, cost] of NEIGH) {
      const nx = x + dx - u.x, ny = y + dy - u.y;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (!fillable[ni] || cost >= dist[ni]) continue;
      dist[ni] = cost;
      src[ni] = si;
      buckets[cost].push(ni);
    }
  }
  const filledCells: number[] = [];
  for (let b = 0; b <= maxD; b++) {
    const list = buckets[b];
    for (let k = 0; k < list.length; k++) {
      const ci = list[k];
      if (dist[ci] !== b) continue;
      filledCells.push(ci);
      const cx = ci % W, cy = (ci - cx) / W;
      for (const [dx, dy, cost] of NEIGH) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        const nd = b + cost;
        if (!fillable[ni] || nd > maxD || nd >= dist[ni]) continue;
        dist[ni] = nd;
        src[ni] = src[ci];
        buckets[nd].push(ni);
      }
    }
  }
  if (filledCells.length === 0) return { att: v, changed: false, mask: null };

  // 新しい外接
  let bx0 = own.x, by0 = own.y, bx1 = own.x + ow, by1 = own.y + oh;
  for (const ci of filledCells) {
    const cx = u.x + (ci % W), cy = u.y + Math.floor(ci / W);
    if (cx < bx0) bx0 = cx;
    if (cy < by0) by0 = cy;
    if (cx + 1 > bx1) bx1 = cx + 1;
    if (cy + 1 > by1) by1 = cy + 1;
  }
  const nw = bx1 - bx0, nh = by1 - by0;
  const out = new Uint8ClampedArray(nw * nh * 4);
  const mask = new Uint8Array(nw * nh);
  for (let y = 0; y < oh; y++) out.set(od.subarray(y * ow * 4, (y + 1) * ow * 4), ((v.y - by0 + y) * nw + (v.x - bx0)) * 4);
  for (const ci of filledCells) {
    const cx = ci % W, cy = Math.floor(ci / W);
    const o = ((u.y + cy - by0) * nw + (u.x + cx - bx0)) * 4;
    const s = src[ci] * 4;
    const frac = dist[ci] / maxD;
    out[o] = od[s];
    out[o + 1] = od[s + 1];
    out[o + 2] = od[s + 2];
    out[o + 3] = Math.max(1, Math.round(255 * (1 - frac * frac)));
    mask[o >> 2] = 1;
  }
  const image: RGBAImage = { data: out, width: nw, height: nh };
  return { att: { id: v.id, name: v.name, image, x: bx0, y: by0 }, changed: true, mask };
}

/** 埋めた 1 枚（AI の描き足しの下ごしらえ）。mask は att.image と同じ大きさで、埋めた画素が 1。 */
export interface FillItem { slotId: string; attachmentId: string; mask: Uint8Array }

/**
 * スロットごとに、手前にある物（重なり順で後ろの物）に隠れている範囲のうち、自分の絵の縁から reach 以内を埋める。
 * reach の既定 = 絵の長辺の 12%（最大 48 画素）。全部のバリエーションを同じ手前の絵で埋める。filled = 絵が変わったスロットの数。
 * items = 埋めた絵ごとの、埋めた所の印（AI で塗り直すときに使う。色を広げただけの絵が下地になる）。
 */
export function planFill(c: RigCharacter, t: RigTemplate, opt?: { reach?: number }): { character: RigCharacter; filled: number; items: FillItem[] } {
  const order = slotsBackToFront(c, t);
  const front: (Attachment | null)[] = order.map((s) => {
    const content = c.slots[s.id];
    return content && content.active >= 0 ? content.variants[content.active] ?? null : null;
  });
  const slots: Record<string, SlotContent> = { ...c.slots };
  const items: FillItem[] = [];
  let filled = 0;
  order.forEach((s, k) => {
    const content = c.slots[s.id];
    if (!content || content.variants.length === 0) return;
    const occluders = front.slice(k + 1).filter((a): a is Attachment => !!a);
    if (occluders.length === 0) return;
    let changed = false;
    const variants = content.variants.map((v) => {
      const longSide = Math.max(v.image.width, v.image.height);
      const reach = Math.min(MAX_REACH, Math.max(1, Math.round(opt?.reach ?? Math.min(DEFAULT_REACH_MAX, longSide * 0.12))));
      const r = fillOne(v, occluders, reach);
      if (r.changed && r.mask) { changed = true; items.push({ slotId: s.id, attachmentId: v.id, mask: r.mask }); }
      return r.att;
    });
    if (!changed) return;
    slots[s.id] = { variants, active: content.active };
    filled++;
  });
  if (filled === 0) return { character: c, filled: 0, items: [] };
  return { character: { ...c, slots }, filled, items };
}

/** 隠れた所を、縁の色を広げて埋める（planFill の絵だけ）。契約は planFill と同じ。 */
export function fillHidden(c: RigCharacter, t: RigTemplate, opt?: { reach?: number }): { character: RigCharacter; filled: number } {
  const r = planFill(c, t, opt);
  return { character: r.character, filled: r.filled };
}
