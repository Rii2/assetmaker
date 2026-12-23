// キャラクターのパーツのノーマルマップ。DOM なし。
//
// パーツを 1 枚ずつふくらませると、ひじやひざの切れ目に丸い段が出る。そこで、つながっているパーツ（上腕・前腕・手など）は基準の姿勢で
// 1 つの塊とみなしてふくらませ、自分の分だけ切り出す。動かすときは、向きを骨や網の動きに合わせて回す（shade.ts）ので、つなぎ目は合ったまま。
import type { RGBAImage } from '../core/types.ts';
import { slotDef } from '../rig/family.ts';
import type { Attachment, RigCharacter } from '../rig/types.ts';
import { FLAT_NORMAL, fitSide, heightField, normalsOf, shrink } from './height.ts';
import { RELIEF_DEFAULT, reliefKey } from './types.ts';
import type { NormalMap, Relief } from './types.ts';

/** キャラ全体の長辺をここまでにして計算する。 */
export const CHARACTER_MAX_SIDE = 1024;

/** 1 つの塊としてふくらませる組の名前。組の無いスロットは自分だけ。 */
export function solidGroup(c: RigCharacter, slot: string): string {
  const d = slotDef(c, slot);
  if (!d || d.custom) return slot;
  if (d.group === 'arm' || d.group === 'leg') return `${d.group}-${d.side ?? ''}`;
  if (d.group === 'face' || (d.group === 'head' && !/ear/i.test(slot))) return 'head';
  if (/^tail/.test(slot)) return 'tail';
  if (slot === 'neck' || slot === 'hips' || slot === 'body') return 'torso';
  return slot;
}
const onFace = (c: RigCharacter, slot: string): boolean => slotDef(c, slot)?.group === 'face';
/** そのスロットの代表の絵（出している物。無ければ最初の物）。 */
const shown = (c: RigCharacter, slot: string): Attachment | null => { const s = c.slots[slot]; return s ? s.variants[s.active >= 0 ? s.active : 0] ?? null : null; };

interface Info { long: number; groups: Map<string, string[]> }
const infos = new WeakMap<RigCharacter, Info>();
function infoOf(c: RigCharacter): Info {
  let v = infos.get(c);
  if (!v) {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; const groups = new Map<string, string[]>();
    for (const id of Object.keys(c.slots)) {
      const a = shown(c, id);
      if (!a) continue;
      x0 = Math.min(x0, a.x); y0 = Math.min(y0, a.y); x1 = Math.max(x1, a.x + a.image.width); y1 = Math.max(y1, a.y + a.image.height);
      const g = solidGroup(c, id); groups.set(g, [...(groups.get(g) ?? []), id]);
    }
    v = { long: Number.isFinite(x0) ? Math.max(1, x1 - x0, y1 - y0) : Math.max(1, c.width, c.height), groups };
    infos.set(c, v);
  }
  return v;
}

const caches = new WeakMap<RGBAImage, { key: string; group: readonly (RGBAImage | null)[]; map: NormalMap }>();

/** パーツ 1 枚のノーマルマップ（同じ絵・同じ組・同じ設定なら覚えた物を返す）。 */
export function partNormal(c: RigCharacter, slot: string, att: Attachment, r: Relief = RELIEF_DEFAULT, max = CHARACTER_MAX_SIDE): NormalMap {
  const strength = r.strength * (r.parts?.[slot] ?? 1);
  if (!(strength > 0) || !(att.image.width > 0) || !(att.image.height > 0)) return FLAT_NORMAL;
  const info = infoOf(c);
  const mates = (info.groups.get(solidGroup(c, slot)) ?? []).filter((s) => s !== slot).map((s) => shown(c, s)).filter((a): a is Attachment => a !== null && a.image !== att.image);
  const key = `${reliefKey(r, slot)}|${max}|${info.long}|${att.x},${att.y}|${mates.map((a) => `${a.x},${a.y}`).join(';')}`;
  const hit = caches.get(att.image);
  if (hit && hit.key === key && hit.group.length === mates.length && hit.group.every((g, i) => g === mates[i].image)) return hit.map;
  const map = solvePart(c, slot, att, mates, info.long, r, strength, max);
  caches.set(att.image, { key, group: mates.map((a) => a.image), map });
  return map;
}

function solvePart(c: RigCharacter, slot: string, att: Attachment, mates: readonly Attachment[], longSrc: number, r: Relief, strength: number, max: number): NormalMap {
  const k = Math.min(1, max / longSrc); const long = longSrc * k;
  const iw = att.image.width; const ih = att.image.height;
  const w = Math.max(1, Math.round(iw * k)); const h = Math.max(1, Math.round(ih * k));
  // つながる相手がいるときは、その分だけ広い範囲で解く（ふくらみは丸みの幅くらいまで効く）
  const pad = mates.length ? Math.ceil(Math.min(long * 0.25, long * (0.012 + 0.3 * r.width * r.width) * 1.2)) + 3 : 3;
  const W = w + pad * 2; const H = h + pad * 2;
  const own = shrink(att.image, w, h); const px = new Float32Array(W * H * 4); const mask = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) px.set(own.subarray(y * w * 4, (y + 1) * w * 4), ((y + pad) * W + pad) * 4);
  for (let i = 0; i < W * H; i++) mask[i] = px[i * 4 + 3] >= 0.5 ? 1 : 0;
  const ux = iw / w; const uy = ih / h;
  for (const m of mates) {
    const { width: mw, height: mh, data } = m.image;
    for (let y = 0; y < H; y++) {
      const v = Math.floor(att.y + (y - pad + 0.5) * uy - m.y);
      if (v < 0 || v >= mh) continue;
      for (let x = 0; x < W; x++) { const i = y * W + x; if (mask[i]) continue; const u = Math.floor(att.x + (x - pad + 0.5) * ux - m.x); if (u >= 0 && u < mw && data[(v * mw + u) * 4 + 3] >= 128) mask[i] = 1; }
    }
  }
  const hf = heightField({ px, w: W, h: H, mask, long, lineScale: onFace(c, slot) ? 0.35 : 1 }, r);
  const big = normalsOf(hf, mask, W, H, strength);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) data.set(big.data.subarray(((y + pad) * W + pad) * 4, ((y + pad) * W + pad + w) * 4), y * w * 4);
  return { data, width: w, height: h };
}

/** 書き出し用: 絵と同じ画素の大きさに伸ばした物。 */
export function resizeNormal(n: NormalMap, w: number, h: number): NormalMap {
  if (n.width === w && n.height === h) return n;
  const data = new Uint8ClampedArray(w * h * 4); const s = n.data;
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(n.height - 1, ((y + 0.5) * n.height) / h - 0.5)); const y0 = Math.floor(fy); const y1 = Math.min(n.height - 1, y0 + 1); const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(n.width - 1, ((x + 0.5) * n.width) / w - 0.5)); const x0 = Math.floor(fx); const x1 = Math.min(n.width - 1, x0 + 1); const tx = fx - x0;
      const v = [0, 0, 0];
      for (let q = 0; q < 3; q++) v[q] = ((s[(y0 * n.width + x0) * 4 + q] * (1 - tx) + s[(y0 * n.width + x1) * 4 + q] * tx) * (1 - ty) + (s[(y1 * n.width + x0) * 4 + q] * (1 - tx) + s[(y1 * n.width + x1) * 4 + q] * tx) * ty) / 127.5 - 1;
      const l = 1 / Math.max(1e-6, Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])); const o = (y * w + x) * 4;
      for (let q = 0; q < 3; q++) data[o + q] = Math.round((v[q] * l * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}
/** 緑を裏返す（DirectX の決まり = 下が正。Unreal Engine など）。 */
export function flipGreen(n: NormalMap): NormalMap {
  const data = n.data.slice() as Uint8ClampedArray;
  for (let i = 1; i < data.length; i += 4) data[i] = 255 - data[i];
  return { ...n, data };
}
export { fitSide };
