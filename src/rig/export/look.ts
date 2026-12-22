// ゲーム向けの書き出し（web・dragonbones・parts）で共通の下ごしらえ: どの絵とスキンを入れるか・縮めた絵・詰めたページ。
import type { RGBAImage } from '../../core/types.ts';
import { activeAttachment, slotLabel, slotsBackToFront, slotZ, variantTag, wornAlts } from '../family.ts';
import { applySkin } from '../character.ts';
import { IDENTITY } from '../math.ts';
import { renderFrame } from '../raster.ts';
import { RigError } from '../types.ts';
import type { Attachment, RigCharacter, RigExportJob, RigTemplate, SlotDef, VariantTag } from '../types.ts';
import { packAtlas } from './atlas.ts';
import type { AtlasLayout } from './atlas.ts';

export const TAGS: readonly VariantTag[] = ['closed', 'open'];

export interface LookSlot {
  def: SlotDef;
  label: string;
  z: number;
  /** 入れる絵（キャラクターのバリエーションの順のまま）。 */
  images: Attachment[];
  /** 最初に出す絵の id（null = 出さない）。 */
  use: string | null;
}
export interface LookSkin { id: string; name: string; pick: Record<string, string | null>; alts?: Record<string, string[]> }
export interface Look { slots: LookSlot[]; skins: LookSkin[] }

/** その見た目で出る絵の id（今の絵と、閉じ・開きの印で差し替わる絵）。 */
function visible(c: RigCharacter, slot: string): string[] {
  const content = c.slots[slot];
  if (!content) return [];
  const out: string[] = [];
  for (const tag of [null, ...TAGS]) {
    const a = activeAttachment(content, tag, tag ? wornAlts(c.skins, slot, content) : undefined);
    if (a && !out.includes(a.id)) out.push(a.id);
  }
  return out;
}

/**
 * 入れる絵とスキンを決める。
 * allVariants = 全部のバリエーションと全部のスキン（ゲームの中で着せ替える）。
 * そうでなければ、選んだスキン（skinIds）で出る絵。スキンも無ければ今の見た目だけ。
 */
export function collectLook(c: RigCharacter, t: RigTemplate, job: Pick<RigExportJob, 'skinIds' | 'allVariants'>): Look {
  const all = job.allVariants === true;
  const chosen = all ? [...c.skins] : c.skins.filter((s) => job.skinIds.includes(s.id));
  // スキンを選んだときは、1 つ目のスキンを着た姿から始める
  const base = !all && chosen.length > 0 ? applySkin(c, chosen[0].id) : c;
  const keep = new Map<string, Set<string>>();
  const looks = all ? [] : chosen.length > 0 ? chosen.map((s) => applySkin(c, s.id)) : [c];
  for (const look of looks) for (const id of Object.keys(look.slots)) {
    const set = keep.get(id) ?? new Set<string>();
    for (const v of visible(look, id)) set.add(v);
    keep.set(id, set);
  }
  const slots: LookSlot[] = [];
  for (const def of slotsBackToFront(c, t)) {
    const content = base.slots[def.id];
    if (!content) continue;
    const images = content.variants.filter((v) => (all || keep.get(def.id)?.has(v.id)) && v.image.width > 0 && v.image.height > 0);
    if (images.length === 0) continue;
    const cur = content.active >= 0 ? content.variants[content.active]?.id ?? null : null;
    slots.push({ def, label: slotLabel(t, def), z: slotZ(c, t, def.id), images, use: cur && images.some((v) => v.id === cur) ? cur : null });
  }
  if (slots.length === 0) throw new RigError('empty', '描く物がありません');
  const has = new Map(slots.map((s) => [s.def.id, new Set(s.images.map((v) => v.id))]));
  const skins = chosen.map((s): LookSkin => {
    const pick: Record<string, string | null> = {};
    for (const [slot, id] of Object.entries(s.pick)) if (has.has(slot) && (id === null || has.get(slot)!.has(id))) pick[slot] = id;
    const alts: Record<string, string[]> = {};
    // 閉じ・開きの対は、編集画面と同じにキャラクターの全部のスキンから引く（対を持つスキンを入れなくても、色が元に戻らないように）
    for (const [slot, id] of Object.entries(pick)) {
      const content = c.slots[slot], active = id === null ? -1 : content.variants.findIndex((v) => v.id === id);
      const list = (wornAlts(c.skins, slot, { variants: content.variants, active }) ?? []).filter((k) => has.get(slot)!.has(k));
      if (list.length) alts[slot] = list;
    }
    return { id: s.id, name: s.name, pick, ...(Object.keys(alts).length ? { alts } : {}) };
  });
  return { slots, skins };
}

export interface AtlasEntry {
  /** 同じ画素を指す絵は 1 つにまとめる（画像と位置の合う最初の絵）。 */
  image: RGBAImage;
  /** ページの画素での大きさ（まわりに 1 画素の透明な縁を含む）。 */
  w: number;
  h: number;
}
export interface Atlas {
  entries: AtlasEntry[];
  /** 絵の id → entries の番号。 */
  of: Map<string, number>;
  layout: AtlasLayout;
  scale: number;
}

/** 縁の幅（ページの画素）。回したときに縁がなめらかになり、隣の絵もにじまない。 */
export const EDGE = 1;

/** 入れる絵をページに詰める（描かない）。1 枚が上限より大きければ too_large。 */
export function planAtlas(look: Look, scale: number, maxSide: number): Atlas {
  const entries: AtlasEntry[] = [];
  const seen = new Map<RGBAImage, number>();
  const of = new Map<string, number>();
  for (const s of look.slots) for (const v of s.images) {
    let k = seen.get(v.image);
    if (k === undefined) {
      k = entries.push({ image: v.image, w: Math.ceil(v.image.width * scale - 1e-9) + EDGE * 2, h: Math.ceil(v.image.height * scale - 1e-9) + EDGE * 2 }) - 1;
      seen.set(v.image, k);
    }
    of.set(v.id, k);
  }
  const layout = packAtlas(entries, maxSide);
  if (!layout) throw new RigError('too_large', '1 枚の絵がシートの上限より大きいです。大きさを下げてください');
  return { entries, of, layout, scale };
}

/** entries の 1 つを、縁つき・縮尺どおりに描く。 */
export function drawEntry(e: AtlasEntry, scale: number): RGBAImage {
  const att: Attachment = { id: '', name: '', image: e.image, x: 0, y: 0 };
  const region = { x: -EDGE / scale, y: -EDGE / scale, w: e.w / scale, h: e.h / scale };
  return renderFrame([{ slot: '', attachment: att, m: IDENTITY, alpha: 1 }], region, { scale });
}

export function blit(dst: RGBAImage, src: RGBAImage, x: number, y: number): void {
  for (let r = 0; r < src.height; r++) dst.data.set(src.data.subarray(r * src.width * 4, (r + 1) * src.width * 4), ((y + r) * dst.width + x) * 4);
}

/** ページ 1 枚を描く（1 枚ずつ描いて符号化し、手放す。全部を同時に持たない）。tick は 1 枚の絵ごとに呼ぶ（中止と進み）。 */
export async function drawPage(a: Atlas, page: number, tick: () => Promise<void>): Promise<RGBAImage> {
  const { w, h } = a.layout.pages[page];
  const out: RGBAImage = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  for (let i = 0; i < a.entries.length; i++) {
    const p = a.layout.places[i];
    if (p.page !== page) continue;
    blit(out, drawEntry(a.entries[i], a.scale), p.x, p.y);
    await tick();
  }
  return out;
}

export const tagOf = (a: Attachment): VariantTag | null => variantTag(a.name);

/** 名前の重なりを避ける（大文字小文字は同じ扱い）。2 つ目からは _2・_3…。 */
export function uniqueName(used: Set<string>, name: string): string {
  let n = name;
  // 'constructor' のような名前は、名前を鍵に引く側（DragonBones の再生コード）で最初からある物とぶつかる
  for (let i = 2; used.has(n.toLowerCase()) || n in {}; i++) n = `${name}_${i}`;
  used.add(n.toLowerCase());
  return n;
}

/** look の「最初に出す絵」を着せたキャラクター。 */
export function wearLook(c: RigCharacter, look: Look): RigCharacter {
  let slots = c.slots;
  for (const x of look.slots) {
    const cur = c.slots[x.def.id];
    const active = x.use === null ? -1 : cur.variants.findIndex((v) => v.id === x.use);
    if (active !== cur.active) slots = { ...slots, [x.def.id]: { variants: cur.variants, active } };
  }
  return slots === c.slots ? c : { ...c, slots };
}
