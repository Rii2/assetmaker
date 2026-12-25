// ゲーム向けの書き出し（web・dragonbones・parts）で共通の下ごしらえ: どの絵とスキンを入れるか・縮めた絵・詰めたページ。
import type { RGBAImage } from '../../core/types.ts';
import { pickAttachment, pickHolds, slotKey, slotLabel, slotsBackToFront, slotZ, variantTag, wornAlts } from '../family.ts';
import { applySkin } from '../character.ts';
import { IDENTITY } from '../math.ts';
import { ELBOW_SHAPE, HAND_SHAPES } from '../presets/hands.ts';
import { renderFrame } from '../raster.ts';
import { RigError } from '../types.ts';
import type { Attachment, RigAnimation, RigCharacter, RigExportJob, RigTemplate, SlotDef, SlotWant, SwapKey, VariantTag } from '../types.ts';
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

/** 動きの中の、そのスロットの差し替えのキー（姿勢と同じく、id の行が先・無ければ「@ 名前」の行。family.ts の slotPoseOf）。 */
export function swapKeys(a: RigAnimation, def: SlotDef): SwapKey[] {
  const rows = a.slotTracks ?? [];
  const mine = rows.some((s) => s.slot === def.id) ? def.id : slotKey(def);
  return rows.flatMap((s) => (s.slot === mine ? s.tags ?? [] : []));
}

const HAND_SLOTS: ReadonlySet<string> = new Set(['handL', 'handR', 'armLowerR']);
const HAND_NAMES: ReadonlySet<string> = new Set([...HAND_SHAPES, ELBOW_SHAPE]);

/**
 * 手の形とひじの名指し（presets/hands.ts）のうち、このキャラクターのどの見た目でも効かない物を落とした動き。
 * 手の差し替えの絵が無いキャラクターの書き出しに、何もしないキーを入れないため。落とす物が無ければ、同じ物を返す。
 */
export function dropIdleHands(c: RigCharacter, anims: readonly RigAnimation[]): RigAnimation[] {
  const holds = (slot: string, pick: string): boolean => {
    const content = c.slots[slot];
    if (!content) return false;
    // 今の見た目と、各スキンを着た時（元の絵を消して、色の写しだけが残る事がある）
    const worn = c.skins.map((s) => content.variants.findIndex((v) => v.id === s.pick[slot])).filter((i) => i >= 0);
    return [content.active, ...worn].some((active) => pickHolds({ ...content, active }, { pick }, wornAlts(c.skins, slot, { ...content, active })));
  };
  return anims.map((a) => {
    let changed = false;
    const rows = (a.slotTracks ?? []).flatMap((st) => {
      if (!HAND_SLOTS.has(st.slot) || !st.tags) return [st];
      const idle = (g: SwapKey): boolean => typeof g.pick === 'string' && HAND_NAMES.has(g.pick) && !holds(st.slot, g.pick);
      if (!st.tags.some(idle)) return [st];
      changed = true;
      const tags = st.tags.map((g): SwapKey => { if (!idle(g)) return g; const { pick: _p, ...rest } = g; return rest; });
      if (tags.some((g) => g.tag !== null || g.shape !== undefined || g.level !== undefined || g.pick !== undefined)) return [{ ...st, tags }];
      const { tags: _t, ...rest } = st;
      return rest.alpha || rest.z ? [rest] : [];
    });
    if (!changed) return a;
    const out: RigAnimation = { ...a, slotTracks: rows };
    if (!rows.length) delete out.slotTracks;
    return out;
  });
}

/**
 * そのスロットの絵を、名前で指す動きがあるか。色違いを着ていて、対になる写しが 1 枚も無いスロット（髪など）は、この時だけ空の一覧を書く
 * （player は、一覧があれば今の絵を「その名前の絵を塗った物」に数える。family.ts の wornAlts の空の一覧と同じ意味）。
 */
export const namesImage = (anims: readonly RigAnimation[], def: SlotDef): boolean => anims.some((a) => swapKeys(a, def).some((g) => !!g.pick));

/** 指し方に合う絵を、画面（skeleton.ts の solve）と同じ決まりで 1 枚選ぶ。 */
export function shownFor(c: RigCharacter, slot: string, want: SlotWant | null): Attachment | null {
  const content = c.slots[slot];
  const named = !!want && !!(want.tag || want.shape || want.pick);
  return pickAttachment(slot, content, want, named ? wornAlts(c.skins, slot, content) : undefined);
}

/** その見た目で出る絵の id（今の絵・閉じ・開きと、動きが指す絵）。 */
function visible(c: RigCharacter, slot: string, wants: readonly SlotWant[]): string[] {
  if (!c.slots[slot]) return [];
  const out: string[] = [];
  for (const want of [null, ...TAGS.map((tag): SlotWant => ({ tag })), ...wants]) {
    const a = shownFor(c, slot, want);
    if (a && !out.includes(a.id)) out.push(a.id);
  }
  return out;
}

/**
 * 入れる絵とスキンを決める。
 * allVariants = 全部のバリエーションと全部のスキン（ゲームの中で着せ替える）。
 * そうでなければ、選んだスキン（skinIds）で出る絵。スキンも無ければ今の見た目だけ。
 * anims = 書き出す動き（口の形・名前で指す絵も入れる）。
 */
export function collectLook(c: RigCharacter, t: RigTemplate, job: Pick<RigExportJob, 'skinIds' | 'allVariants'>, anims: readonly RigAnimation[] = []): Look {
  const all = job.allVariants === true;
  const chosen = all ? [...c.skins] : c.skins.filter((s) => job.skinIds.includes(s.id));
  // スキンを選んだときは、1 つ目のスキンを着た姿から始める
  const base = !all && chosen.length > 0 ? applySkin(c, chosen[0].id) : c;
  const keep = new Map<string, Set<string>>();
  const looks = all ? [] : chosen.length > 0 ? chosen.map((s) => applySkin(c, s.id)) : [c];
  const defs = new Map(slotsBackToFront(c, t).map((d) => [d.id, d]));
  const wants = new Map<string, SwapKey[]>();
  for (const look of looks) for (const id of Object.keys(look.slots)) {
    const set = keep.get(id) ?? new Set<string>();
    const def = defs.get(id);
    let w = wants.get(id);
    if (!w) wants.set(id, (w = def ? anims.flatMap((a) => swapKeys(a, def)) : []));
    for (const v of visible(look, id, w)) set.add(v);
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
      const worn = wornAlts(c.skins, slot, { variants: content.variants, active }), list = worn?.filter((k) => has.get(slot)!.has(k)) ?? [];
      if (list.length || (worn && namesImage(anims, defs.get(slot)!))) alts[slot] = list;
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
