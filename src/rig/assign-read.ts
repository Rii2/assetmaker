// 取り込んだレイヤーを読み分ける: スロットに入る組・骨に付ける自分のパーツ・どこにも入らない絵。buildCharacter・addVariants・replaceArt が同じ読み方をする。
// 契約: docs/assetmaker/p9-contract.md §3・pro-contract.md §6.2〜6.4。名前の辞書は slot-names.ts・左右の分けは pair-split.ts・名前の無い物は guess.ts。
import { flatten } from '../see-through/pixels.ts';
import { isAnimal, labelFor, slotDef, variantTag } from './family.ts';
import { covers, fullness, givenName, guessSlots, isGuessTarget, isPlainName, readable } from './guess.ts';
import type { Tip } from './guess.ts';
import { cropOversize } from './layer-image.ts';
import { splitPairs } from './pair-split.ts';
import { attachOf, easyName, eyePartSide, isAmbigName, isFormName, isHindName, isIgnoredName, isKnownName, isLaterName, isLimbName, isPaperName, isRoleName, isWholeArmName, isWideWear, limbStem, matchSlotName, nearFar, normalizeName, pairId, slotKind, softName, wearOf } from './slot-names.ts';
import type { AttachTo, SoftName, WearName } from './slot-names.ts';
import { ANIMAL_SLOT_IDS, HUMANOID_SLOTS } from './types.ts';
import type { Rect, RigSource, RigSourceLayer, RigTemplate, RigView, SlotGroup, Vec2 } from './types.ts';

/** 絵 1 枚。layer は元のレイヤーか、重ねた・左右に分けた新しい絵。from = 使った元のレイヤーの番号（省略 = index だけ）。 */
export interface Placed {
  index: number; layer: RigSourceLayer; variant: string | null; from?: readonly number[];
  /** スロットの名前のグループより内側のグループ・目の部品か・名前で付ける骨が分かる物か・口の部品（「上唇」「歯」）か「左目_線」のような、1 枚の絵の一部の名前か。 */
  sub?: readonly string[]; part?: boolean; word?: AttachTo; piece?: boolean;
}
/** 同じスロットに入る絵の組。label = 読んだ名前。ambig = 「足」「手」だけの名前（左右付き）。同じ側に太もも・すね・足先（腕・前腕・手）が無ければ脚（腕）1 枚とみなす。 */
export interface Unit {
  key: string; label: string; layers: Placed[]; box: Rect; first: number; ambig?: boolean;
  /** ゆずる名前（髪・肩など）・「腕」だけの名前・グループから作った組・中身が全部替え絵の組（持ち物・自分のパーツ）。 */
  soft?: SoftName; arm?: boolean; group?: boolean; folded?: boolean;
  /** 付け根とも先とも全体とも読める手足の名前（「腕」「足」）・ゆずる言い方（着る物など）・そのままでは読めなかった名前（番号を外した物。同じスロットに、そのまま読めた名前の絵が在れば、そちらが先）・「左腕_線」「左腕_塗り」のような、1 枚の絵の一部。 */
  limb?: boolean; wear?: WearName; easy?: boolean; role?: boolean;
  /** 左右の印・番号・「コピー」を外した、手足の名前（「足」「腕」「leg」）。番号で分けた手足（settleLimbs）を見つける時に使う。 */
  stem?: string;
  /** グループの中の、付ける骨が分かる物（頬・ネクタイなど）。 */
  extras?: Placed[];
}
/** 骨に付ける自分のパーツ。given = 元のデータが骨を決めている物（08 の自動パーツ分け）。guessed = 形から当てた物。 */
export interface OwnPart { name: string; bone: string; group: SlotGroup; layers: Placed[]; given?: boolean; guessed?: boolean }

export interface ReadOptions {
  /** 自分で足したパーツの名前（normalizeName）→ スロット。 */
  custom: ReadonlyMap<string, string>;
  /** グループの名前としてだけ合わせる、自分のパーツの名前（「レイヤー 2」など。PSD に書き出すと、この名前のグループになる）。 */
  groups?: ReadonlyMap<string, string>;
  /** もう絵の入っているスロット。 */
  occupied: ReadonlySet<string>;
  /** 四足の前後の境（分かっているとき。替え絵だけの PSD からは決められないので、今の関節から渡す）。 */
  split?: number;
  /** 名前に意味の無い絵を、形と場所から当てる。 */
  guess: boolean;
  /** false = 素体の人形とは比べない（名前に意味の無い絵は loose に残す。絵の差し替えは、今のキャラクターの絵と比べるため）。 */
  shapes?: boolean;
}
export interface ReadResult {
  placed: Map<string, Unit[]>;
  own: OwnPart[];
  loose: Placed[];
  ignored: number;
  /** 形から当ててスロットに入れた数。unread = そのうち、名前は在るが読めなかった絵の名前。 */
  guessed: number;
  unread: string[];
  /** 手首・足首の先まで 1 枚の絵（前腕・すねのスロット → 先のスロットと、切る所）。 */
  tips: Map<string, Tip>;
  /** 部位に分かれていない絵（色ごとのレイヤーなど）とみなして、形からも当てなかったか（inColors）。 */
  flat: boolean;
}

export const boxOf = (l: RigSourceLayer): Rect => ({ x: l.x, y: l.y, w: l.image.width, h: l.image.height });
function unionBox(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export function boundsOf(layers: readonly RigSourceLayer[]): Rect | null {
  let r: Rect | null = null;
  for (const l of layers) r = r ? unionBox(r, boxOf(l)) : boxOf(l);
  return r;
}
function overlapRatio(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}
/** 読み飛ばす絵（ガイド・メモ・# 始まり。グループの名前も見る）。 */
export const isIgnoredLayer = (l: RigSourceLayer): boolean => isIgnoredName(l.name) || l.path.some(isIgnoredName);
const midX = (l: RigSourceLayer): number => l.x + l.image.width / 2;
const shown = (p: Placed): boolean => !p.layer.hidden;

// ---- 名前を読む ----------------------------------------------------------------------------------

/** 08 の種類 → スロット（対なら `eye?`）。 */
function kindKey(kind: RigSourceLayer['kind']): string | null {
  if (!kind) return null;
  const s = HUMANOID_SLOTS.find((d) => d.kinds?.includes(kind));
  if (!s) return null;
  return s.side ? s.id.slice(0, -1) + '?' : s.id;
}

/** 動物の素体での読み替え: 「耳」は動物の耳。四足で前後の書いていない「脚」「足」は、体の前（右）半分なら前脚。 */
function animalSlot(slot: string, name: string, t: Pick<RigTemplate, 'family' | 'anatomy'>, x: number, mid: number): string {
  if (!isAnimal(t)) return slot;
  if (/^ear[LR?]$/.test(slot) && !name.includes('人')) return 'animalEar' + slot.slice(3);
  if (t.family !== 'quadruped' || x <= mid || isHindName(name)) return slot;
  if (slot === 'ashi?') return 'te?';
  return slot.replace(/^legUpper/, 'armUpper').replace(/^legLower/, 'armLower').replace(/^foot/, 'hand');
}

/** 前後の書いていない四足の脚の名前か（「脚」「すね」「足先（手前）」など）。 */
function plainLeg(name: string, view: RigView): boolean {
  const m = matchSlotName(name, view);
  return !!m && /^(leg|foot|ashi)/.test(m.slot) && !isHindName(name);
}

/** 四足の前脚と後ろ脚の境（x）。脚の絵の並びのいちばん大きいすき間。脚が片方の側にしか無ければ、胴（無ければしっぽ・持ち物を除いた全体）の真ん中。easy = 読む時の名前。 */
function quadMidX(source: RigSource, view: RigView, easy: (name: string, seen: boolean) => { name: string }): number {
  const use = source.layers.filter((l) => !isIgnoredLayer(l));
  const nameOf = (l: RigSourceLayer): { slot: string } | null => [...l.path].reverse().concat(l.name).map((n) => matchSlotName(easy(n, !l.hidden).name, view)).find(Boolean) ?? null;
  const body = boundsOf(use.filter((l) => nameOf(l)?.slot === 'body')) ?? boundsOf(use.filter((l) => { const s = nameOf(l)?.slot; return !!s && !/^(tail|item|bodyAcc|headAcc|cape)/.test(s); }));
  const width = body?.w ?? source.width;
  const xs = use.filter((l) => [l.name, ...l.path].some((n) => plainLeg(easy(n, !l.hidden).name, view))).map(midX).sort((a, b) => a - b);
  let gap = 0, mid = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; mid = (xs[i] + xs[i - 1]) / 2; }
  if (gap > width * 0.3) return mid;
  return body ? body.x + body.w / 2 : source.width / 2;
}

/** 名前 1 つを読んだ結果。slot か to（付ける骨）のどちらか。 */
interface Hit { slot?: string; to?: AttachTo; variant: string | null; soft?: SoftName; arm?: boolean; ambig?: boolean; folded?: boolean; limb?: boolean; wear?: WearName; easy?: boolean; role?: boolean; stem?: string }
/** 中の絵が全部「替え絵」のグループ（子の名前が別のスロットと読めても、そのグループの物）。 */
const FOLDED: ReadonlySet<string> = new Set(['item', 'headAcc', 'bodyAcc', 'cape']);
const sideOf = (slot: string | undefined): 'L' | 'R' | null => (slot && /[LR]$/.test(slot) ? (slot.slice(-1) as 'L' | 'R') : null);
/** 左右の決まっていない読みに、外側のグループの側（「右腕」の中の「手」）を付ける。 */
function withSide(h: Hit, side: 'L' | 'R' | null): Hit {
  if (!side || !h.slot?.endsWith('?')) return h;
  if (h.slot === 'te?' || h.slot === 'ashi?') return { ...h, slot: (h.slot === 'te?' ? 'hand' : 'foot') + side, ambig: true };
  return { ...h, slot: pairId(h.slot, side) };
}

interface EyePart { p: Placed; side: 'L' | 'R' | '?' }
/** wears = ゆずる言い方の組（ほかの名前の絵を全部置いてから、行き先を決める）。 */
interface Collected { units: Unit[]; wears: Unit[]; own: OwnPart[]; loose: Placed[]; eyes: EyePart[]; ignored: number }
/** グループの道筋（上から n 段）の鍵。 */
const pathKey = (path: readonly string[], n = path.length): string => path.slice(0, n).map((s) => s + '\u0000').join('');
/** スロット（対の形・「足」「手」も）の仲間。 */
const slotGroup = (slot: string): SlotGroup | undefined => slotDef(null, slot.replace(/^ashi\?$/, 'footL').replace(/^te\?$/, 'handL').replace('?', 'L'))?.group;
/** グループ g の中の絵でも、絵の名前（mine）の行き先を採るか: 「顔」の中の「目」「口」・「目」の中の「右目」。name = 絵の名前・bent = グループの中が、ひじ・ひざで分けて描いてあるか。 */
function goesAlone(mine: Hit, g: Hit | null, name: string, bent: boolean): boolean {
  if (!g) return true;
  if (g.slot && g.folded) return false;
  if (!mine.wear && (!g.slot || g.wear)) return true;
  if (!g.slot) return false;
  const kind = slotKind(mine.slot!), on = slotKind(g.slot);
  if (mine.wear && !g.wear) {
    // 「下半身」の中の「ブーツ」・「頭」の中の「唇」は、その所へ。「左腕」の中の「袖」や「服」は、腕の絵の一部
    if (kind === 'mouth') return on === 'head' || on === 'face';
    return kind !== on && !isWideWear(kind) && (!!g.soft || bent || /^(hand|foot)$/.test(kind) || slotGroup(mine.slot!) !== slotGroup(g.slot));
  }
  // 「レイヤー 5」のような意味の無い名前が、たまたま同じ名前の自分のパーツに当たっても、グループの方
  return !isPlainName(name) && (!!g.soft || kind !== on || (sideOf(mine.slot) !== null && sideOf(mine.slot) !== sideOf(g.slot)));
}

function collect(source: RigSource, t: RigTemplate, o: ReadOptions): Collected {
  const view = t.view, animal = isAnimal(t);
  /** 読む時の名前。形から当てる時は、番号やコピーの付いた名前（見えている絵だけ）と、「口_あ」のような替え絵の名前も、読める形に直す。後から足した言い方は、見えている絵だけ。 */
  const easy = (name: string, seen: boolean): { name: string; role?: boolean } => {
    if (!seen && isLaterName(name, view)) return { name: '' };
    if (!o.guess) return { name };
    const n = animal ? name : nearFar(name), e = easyName(n, view);
    return e && (seen || e.form) ? e : { name: n };
  };
  const mid = o.split ?? (t.family === 'quadruped' ? quadMidX(source, view, easy) : 0);
  const out: Collected = { units: [], wears: [], own: [], loose: [], eyes: [], ignored: 0 };
  /** この道具が書き出した PSD か（並んでいる物の半分より多くが、「基本」の入ったグループ）。脚は「太もも」・腕は「上腕」と書くので、グループの名前の「足（左）」「手（左）」は、いつも足先と手先。 */
  const ours = o.guess && new Set(source.layers.filter((l) => l.path.length === 1 && l.name === '基本').map((l) => l.path[0])).size * 2 > source.layers.filter((l) => l.path.length === 0).length + new Set(source.layers.flatMap((l) => l.path.slice(0, 1))).size;
  /** グループ → 中の見えている絵の数・中に、ひじ・ひざから先の名前の見えている絵が在るグループ。 */
  const count = new Map<string, number>(), bent = new Set<string>();
  for (const l of source.layers) {
    if (l.hidden || isIgnoredLayer(l)) continue;
    l.path.forEach((_, d) => { const k = pathKey(l.path, d + 1); count.set(k, (count.get(k) ?? 0) + 1); });
    const low = [...l.path, l.name].findLastIndex((n) => /^(arm|leg)Lower/.test(matchSlotName(easy(n, true).name, view)?.slot ?? ''));
    for (let d = 1; d <= low; d++) bent.add(pathKey(l.path, d));
  }
  /** 名前を読む。inside = グループの名前の時の、中の見えている絵の数。 */
  const read = (name: string, layer: RigSourceLayer, inside?: number): Hit | null => {
    // 自分で足したパーツの名前が先（後から増えた読み名に取られないように）
    const n = normalizeName(name), mine = o.custom.get(n) ?? (inside !== undefined ? o.groups?.get(n) : undefined);
    if (mine) return { slot: mine, variant: null, folded: true };
    const kind = kindKey(layer.kind), bare = kind !== null || layer.attach !== undefined, seen = inside === undefined ? !layer.hidden : inside > 0;
    const { name: word, role } = bare ? { name, role: false } : easy(name, seen), m = matchSlotName(word, view);
    if (!m) {
      if (bare) return null;
      // ゆずる言い方は、見えている物だけ。「服」「からだ」のグループに絵が何枚も在れば、体の別の所も入っているので、中の 1 枚ずつを見る
      const w = seen ? wearOf(word, view) : null;
      if (w) return isWideWear(w.slot) && (inside ?? 1) > 1 ? null : { slot: animalSlot(w.slot, name, t, midX(layer), mid), variant: null, wear: w, easy: true, folded: FOLDED.has(slotKind(w.slot)) };
      const to = attachOf(word);
      return to ? { to, variant: null } : null;
    }
    const soft = softName(word) ?? undefined;
    // パーツの種類（08）が分かっている絵は、人の素体での動物の部分の名前と、ゆずる名前より種類を信じる
    if (kind && (soft || (!animal && ANIMAL_SLOT_IDS.has(m.slot.replace('?', 'L'))))) return null;
    const slot = animalSlot(m.slot, name, t, midX(layer), mid);
    return { slot, variant: m.variant, soft, arm: isWholeArmName(word), limb: isLimbName(word), ambig: !(ours && inside !== undefined) && /^(foot|hand)[LR]$/.test(slot) && isAmbigName(word), folded: FOLDED.has(slotKind(slot)), easy: word !== name, role, stem: limbStem(word) ?? undefined };
  };
  const unitOf = (h: Hit, label: string, p: Placed): Unit => ({ key: h.slot!, label, layers: [p], box: boxOf(p.layer), first: p.index, ambig: h.ambig, soft: h.soft, arm: h.arm, folded: h.folded, limb: h.limb, wear: h.wear, easy: h.easy, role: h.role, stem: h.stem });

  // いま入っているグループの組。グループから出たら閉じる（中に別のスロットの絵がはさまっても、1 つの組のまま）。
  // 形から当てない時は、読み飛ばす絵や別のグループがはさまった所でも閉じる（今までと同じ結果にする）
  const open = new Map<string, Unit | OwnPart>();
  source.layers.forEach((layer, index) => {
    const here = pathKey(layer.path);
    for (const k of [...open.keys()]) if (!here.startsWith(k)) open.delete(k);
    if (isIgnoredLayer(layer)) { out.ignored++; if (!o.guess) open.clear(); return; }
    // いちばん内側の読めるグループ。左右が決まっていなければ、（形から当てる時は）外側のグループの側を使う
    let g: Hit | null = null, depth = 0;
    for (let d = layer.path.length - 1; d >= 0; d--) {
      const h = read(layer.path[d], layer, count.get(pathKey(layer.path, d + 1)) ?? 0);
      if (!h) continue;
      if (!g) { g = h; depth = d + 1; } else g = withSide(g, sideOf(h.slot));
      if (!o.guess || !g.slot?.endsWith('?')) break;
    }
    const name = o.guess && !g && isRoleName(layer.name) ? givenName(layer) : layer.name; // 「服」のグループの中の「影」は、「服」の絵
    const mine = read(name, layer);
    const p: Placed = { index, layer, variant: mine?.variant ?? null };
    if (mine?.slot && goesAlone(mine, g, layer.name, bent.has(pathKey(layer.path, depth)))) {
      (mine.wear ? out.wears : out.units).push(unitOf(withSide(mine, sideOf(g?.slot)), name, p));
      return;
    }
    const names = layer.kind || layer.attach ? [] : [layer.name, ...layer.path.slice(depth).reverse()].map((n) => easy(n, !layer.hidden).name);
    const eye = names.map((n) => eyePartSide(n, view)).find((s) => s !== null) ?? null;
    if (eye !== null && !(g?.slot && (g.folded || slotKind(g.slot) === 'eye'))) {
      out.eyes.push({ p, side: eye === '?' ? sideOf(g?.slot) ?? '?' : eye });
      return;
    }
    if (g) {
      const gkey = pathKey(layer.path, depth);
      if (!o.guess) for (const k of [...open.keys()]) if (k !== gkey) open.delete(k);
      const sub = layer.path.slice(depth); // 形から当てる時は、「口/あ」のグループを「口」の中の「あ」と同じに読む
      const q: Placed = { index, layer, variant: layer.name.trim() || null, sub: o.guess && g.variant ? [g.variant, ...sub] : sub, part: eye !== null, word: g.wear ? undefined : mine?.to, piece: o.guess && (mine?.role === true || mine?.wear?.slot === 'mouth') };
      const cur = open.get(gkey);
      if (cur) { cur.layers.push(q); if ('box' in cur) cur.box = unionBox(cur.box, boxOf(layer)); return; }
      const label = layer.path[depth - 1];
      const made: Unit | OwnPart = g.slot ? { ...unitOf(g, label, q), group: true } : { name: label, ...g.to!, layers: [q] };
      if (!('box' in made)) out.own.push(made); else (made.wear ? out.wears : out.units).push(made);
      open.set(gkey, made);
      return;
    }
    if (mine?.to) { out.own.push({ name, ...mine.to, layers: [p] }); return; }
    const kk = layer.attach ? null : kindKey(layer.kind); // 付ける骨が決まっている物は、種類では読まない
    if (kk) out.units.push(unitOf({ slot: animalSlot(kk, '', t, midX(layer), mid), variant: null }, layer.name, p));
    else if (layer.attach) out.own.push({ name: layer.name, ...layer.attach, layers: [p], given: true });
    else out.loose.push(p);
  });
  return out;
}

// ---- 重ねる・名前を整える -------------------------------------------------------------------------

type Canvas = Pick<RigSource, 'width' | 'height'>;
/** 見えている絵を 1 枚に重ねる（どれも見えていなければ全部）。番号は、いちばん手前の物。 */
export function fuse(list: readonly Placed[], name: string, size: Canvas): Placed {
  const use = list.some(shown) ? list.filter(shown) : [...list];
  use.sort((a, b) => b.index - a.index); // 奥 → 手前
  const top = use[use.length - 1];
  const f = use.length > 1 ? flatten(use.map((p) => p.layer))! : top.layer;
  const c = cropOversize(f.image, f.x, f.y, size.width, size.height) ?? f;
  return { index: top.index, layer: { ...top.layer, name, image: c.image, x: c.x, y: c.y }, variant: name, from: use.flatMap((p) => p.from ?? [p.index]) };
}
/** 表情で出し分けるスロット（子は 1 枚ずつが替え絵）。 */
const FACE_KIND = /^(eye|brow|mouth)$/;
const vague = (p: Placed): boolean => isPlainName(p.layer.name) || isRoleName(p.layer.name);

/** グループの組を整える: 骨に付く物を分け、中のグループと目の部品を 1 枚に重ね、意味の無い名前を付け直す。 */
function tidyGroup(u: Unit, guess: boolean, size: Canvas, loose: Placed[]): void {
  const kind = slotKind(u.key), face = FACE_KIND.test(kind);
  /** gone を外し、その 1 枚目の所へ one を入れる。 */
  const swap = (gone: readonly Placed[], at: Placed, one: Placed): void => { u.layers = u.layers.flatMap((p) => (p === at ? [one] : []).concat(gone.includes(p) ? [] : [p])); };
  /** 重ねる時に使わない、消してある絵。替え絵にはならないので、どこにも入らなかった絵の一覧に残す。 */
  const drop = (list: readonly Placed[]): void => { if (list.some(shown)) loose.push(...list.filter((p) => !shown(p))); };
  if (!u.folded && u.layers.filter(shown).length > 1) {
    // 「顔」の中の「頬」、「胴」の中の「ネクタイ」など。替え絵にすると、どちらかしか出ない
    u.extras = u.layers.filter((p) => p.word && shown(p));
    u.layers = u.layers.filter((p) => !u.extras!.includes(p));
  }
  for (const name of new Set(u.layers.flatMap((p) => p.sub?.slice(0, 1) ?? []))) {
    const list = u.layers.filter((p) => p.sub?.[0] === name);
    if (!guess && !list.some((p) => p.part)) continue;
    drop(list);
    swap(list, list[0], { ...fuse(list, name, size), part: eyePartSide(name, 'front') !== null, piece: guess && wearOf(name, 'front')?.slot === 'mouth' });
  }
  /** 同時に見えていれば、重ねて 1 つの見た目にする絵か（「閉じ」「あ」「笑顔」のような、替え絵の名前でない物）。 */
  const base = (p: Placed): boolean => {
    if (!face) return variantTag(p.layer.name) === null;
    const e = easyName(p.layer.name, 'front');
    return !isFormName((e?.form ? e.name : p.layer.name).split('/').at(-1)!, kind);
  };
  const parts = face ? u.layers.filter((p) => p.piece || (kind === 'eye' && p.part)) : [];
  if (parts.length > 0) {
    const use = parts.some(shown) ? u.layers.filter((p) => shown(p) && (parts.includes(p) || vague(p) || (guess && base(p)))) : parts;
    drop(parts);
    swap([...use, ...parts], use[0], fuse(use, '基本', size));
  }
  if (!guess || (u.folded && !FOLDED.has(kind))) return; // 自分で足したパーツのグループは、足した時と同じ重ね方（assign.ts の ownVariants）で読む
  // 2 枚以上が同時に見えているグループ（武器・帽子なども）は、重ねた物がいつもの見た目。意味のある名前の絵は、替え絵としても残す
  const look = u.layers.filter((p) => shown(p) && (vague(p) || base(p)));
  if (look.length > 1) swap(look.filter(vague), look[0], fuse(look, '基本', size));
  const lead = u.layers.find(shown);
  let n = 1;
  for (const p of u.layers) if (p.variant !== '基本' && isPlainName(p.layer.name)) p.variant = p === lead ? '基本' : `絵 ${++n}`;
}

/** 替え絵ではなく、PSD でいつも見えている絵の組か（グループか、バリエーションの名前の無い 1 枚）。 */
const always = (u: Unit): boolean => u.layers.some(shown) && (u.group === true || (u.layers.length === 1 && u.layers[0].variant === null));
/** 同じ名前で同時に見えている組 b を、a の出している絵に重ねる（目の線と塗りなど）。別の物のままだと、まばたきや口の形で片方だけ残る。 */
function joinUnit(a: Unit, b: Unit, size: Canvas): void {
  const p = a.layers.find(shown)!, q = b.layers.find(shown)!, one = { ...fuse([p, q], p.layer.name, size), variant: p.variant };
  a.layers = [...a.layers.map((v) => (v === p ? one : v)), ...b.layers.filter((v) => v !== q)];
  a.box = unionBox(a.box, b.box); a.first = Math.min(a.first, b.first);
  if (b.extras) a.extras = [...a.extras ?? [], ...b.extras];
}

/** 目の部品（白目・黒目・まつ毛など）を、左右ごとに 1 枚の目にする。替えの絵の在る「目」には混ぜず、目の骨に付ける。 */
function joinEyes(c: Collected, center: Vec2, size: Canvas): void {
  if (c.eyes.length === 0) return;
  const eyes = c.units.filter((u) => slotKind(u.key) === 'eye' && (!u.easy || u.layers.some(shown))); // 隠してある「左目_閉じ」は、替え絵のまま
  // 替え絵どうしか（「左目_線」と「左目_塗り」のように、番号などを外して読んで同時に見えている物は、後で 1 枚になる）
  const rival = (u: Unit, v: Unit): boolean => v !== u && v.key === u.key && (sideOf(u.key) !== null || overlapRatio(u.box, v.box) >= 0.5) && !((u.easy || v.easy) && always(u) && always(v));
  if (eyes.some((u) => u.layers.length > 1 || eyes.some((v) => rival(u, v)))) {
    for (const { p, side } of c.eyes) c.own.push({ name: p.layer.name, bone: side === '?' ? 'head' : 'eye' + side, group: 'face', layers: [p] });
    return;
  }
  const all: EyePart[] = [...c.eyes, ...eyes.filter((u) => u.layers.length > 0).map((u): EyePart => ({ p: u.layers[0], side: sideOf(u.key) ?? '?' }))];
  c.units = c.units.filter((u) => !eyes.includes(u));
  const add = (key: string, list: Placed[]): void => {
    if (list.length === 0) return;
    const one = { ...fuse(list, '基本', size), variant: null };
    if (list.some(shown)) c.loose.push(...list.filter((p) => !shown(p)));
    c.units.push({ key, label: '目', layers: [one], box: boxOf(one.layer), first: one.index });
  };
  const by = (s: 'L' | 'R'): Placed[] => all.filter((e) => e.side === s).map((e) => e.p);
  const L = by('L'), R = by('R'), rest = all.filter((e) => e.side === '?').map((e) => e.p);
  if (L.length + R.length === 0) { add('eye?', rest); return; }
  // 左右の書いていない部品は、書いてある部品の間で分ける
  const lb = boundsOf(L.map((p) => p.layer)), rb = boundsOf(R.map((p) => p.layer));
  const line = lb && rb ? (lb.x + lb.w + rb.x) / 2 : lb ? lb.x + lb.w : rb ? rb.x : center.x;
  for (const p of rest) {
    const cut = splitPairs([p.layer], line)?.[0];
    if (cut?.left && cut.right) { L.push({ ...p, layer: cut.left }); R.push({ ...p, layer: cut.right }); } else (midX(p.layer) < line ? L : R).push(p);
  }
  add('eyeL', L); add('eyeR', R);
}

/** 「肩」と「腕」・ゆずる名前（髪・額当て・ズボン）を、ほかの絵の名前と見比べて決める。 */
function settleSoft(c: Collected, center: Vec2): void {
  const side = (u: Unit): string => u.key.slice(-1);
  const near = (kind: string, s: Unit, ok: (u: Unit) => boolean): Unit[] => c.units.filter((u) => u !== s && slotKind(u.key) === kind && ok(u) && (side(u) === side(s) || side(u) === '?' || side(s) === '?'));
  const give = new Set<Unit>(), lower = new Set<Unit>();
  for (const u of c.units) {
    if (!u.soft) continue;
    if (u.soft.bone === 'armUpper?') {
      // 肩 = 上腕。同じ側に「腕」があれば、腕が前腕。上腕がほかに在れば、肩は上腕の骨に付ける
      const arms = near('armUpper', u, (v) => !!v.arm);
      if (near('armUpper', u, (v) => !v.arm && !v.soft).length > 0 || (arms.length > 0 && near('armLower', u, () => true).length > 0)) give.add(u);
      else for (const a of arms) lower.add(a);
    } else if (c.units.some((v) => v !== u && v.key === u.key && (!v.soft || v.first < u.first))) give.add(u);
  }
  for (const u of lower) u.key = 'armLower' + side(u);
  c.units = c.units.filter((u) => !give.has(u));
  for (const u of give) {
    const s = sideOf(u.key) ?? (u.box.x + u.box.w / 2 < center.x ? 'L' : 'R');
    c.own.push({ name: u.label, bone: u.soft!.bone.replace('?', s), group: u.soft!.group, layers: u.layers });
  }
}

// ---- 左右を決める ---------------------------------------------------------------------------------

/** 着る物などの、決まった行き先（dressUp）。 */
interface Worn { slot: string; u: Unit; name: string }
/** size = 形から当てる時の、キャンバスの大きさ（同時に見えている同じ名前の絵を、どれも出したままにする）。worn = 着る物の行き先。 */
interface PlaceCtx { view: RigView; quad: boolean; center: Vec2; occupied: ReadonlySet<string>; size?: Canvas; worn?: readonly Worn[] }

/** 左右が決まっていない物を位置で決め、スロット → 単位の並びにする。左右 1 組の 1 枚は、間のすき間で分ける。 */
function placeUnits(units: readonly Unit[], ctx: PlaceCtx): Map<string, Unit[]> {
  const out = new Map<string, Unit[]>();
  const taken = new Set(ctx.occupied);
  const push = (slot: string, u: Unit): void => { const a = out.get(slot); if (a) a.push(u); else out.set(slot, [u]); taken.add(slot); };
  const pending = new Map<string, Unit[]>();
  const ambig: Unit[] = [];
  for (const u of units) {
    if (u.ambig) ambig.push(u);
    else if (!u.key.endsWith('?')) push(u.key, u);
    else { const a = pending.get(u.key); if (a) a.push(u); else pending.set(u.key, [u]); }
  }
  /** 1 枚に左右が描いてある組を分けて入れる。2 つに分かれていなければ false。 */
  const pushPair = (key: string, u: Unit): boolean => {
    const cut = key === 'item?' ? null : splitPairs(u.layers.map((p) => p.layer), ctx.center.x);
    if (!cut) return false;
    for (const s of ['L', 'R'] as const) {
      const layers = u.layers.flatMap((p, i) => { const layer = s === 'L' ? cut[i].left : cut[i].right; return layer ? [{ ...p, layer }] : []; });
      if (layers.length === 0) continue;
      const half = u.box.x + u.box.w / 2;
      push(pairId(key, s), { ...u, layers, box: boundsOf(layers.map((p) => p.layer))!, extras: u.extras?.filter((p) => (midX(p.layer) < half) === (s === 'L')) });
    }
    return true;
  };
  const resolveKey = (key: string, list: Unit[]): void => {
    // 絵が重なる単位は同じ場所の替え絵とみなす
    const merged: Unit[] = [], limbs = ctx.quad || (ctx.size !== undefined && ctx.view === 'side' && /^(arm|hand|leg|foot)/.test(key));
    for (const u of list) {
      // 四足の横向きは、手前と奥の脚がほとんど重なる。両方見えている絵なら別の脚とみなす（形から当てる時は、人の横向きの腕と脚も）
      const hit = merged.find((m) => overlapRatio(m.box, u.box) >= 0.5 && !(limbs && m.layers.some(shown) && u.layers.some(shown)));
      if (hit && ctx.size && always(hit) && always(u)) joinUnit(hit, u, ctx.size);
      else if (hit) { hit.layers.push(...u.layers); hit.box = unionBox(hit.box, u.box); hit.first = Math.min(hit.first, u.first); if (u.extras) hit.extras = [...hit.extras ?? [], ...u.extras]; }
      else merged.push({ ...u, layers: [...u.layers] });
    }
    const L = pairId(key, 'L'), R = pairId(key, 'R');
    const cx = (u: Unit): number => u.box.x + u.box.w / 2;
    const bySide = (u: Unit): string => (cx(u) < ctx.center.x ? L : R);
    if (ctx.view === 'side') {
      // 横向き: 上（手前）にある絵 = R（手前）
      merged.sort((a, b) => a.first - b.first);
      merged.forEach((u, i) => push(i === 0 ? (taken.has(R) && !taken.has(L) ? L : R) : i === 1 ? L : (i % 2 ? L : R), u));
      return;
    }
    if (merged.length === 1) {
      const u = merged[0];
      if (taken.has(L) && !taken.has(R)) push(R, u);
      else if (taken.has(R) && !taken.has(L)) push(L, u);
      else if (!pushPair(key, u)) push(bySide(u), u);
    } else if (merged.length === 2) {
      const [a, b] = [...merged].sort((p, q) => cx(p) - cx(q));
      push(L, a);
      push(R, b);
    } else {
      for (const u of merged) push(bySide(u), u);
    }
  };
  for (const [key, list] of pending) if (key !== 'ashi?' && key !== 'te?') resolveKey(key, list);
  /** 腕・脚が、袖・靴下の絵か（u と離れて在る。重なっていれば、u は袖や靴下を着けた腕・脚 1 枚）。 */
  const dressed = (u: Unit, slots: readonly string[]): boolean => ctx.worn?.some((w) => w.u.wear!.seat > 0 && slots.includes(w.slot) && overlapRatio(w.u.box, u.box) < 0.5) ?? false;
  // 左右付きの「足」「手」: 同じ側に付け根・先の絵が無ければ脚・腕 1 枚。
  // 形から当てる時は、見えている大きい絵から決める。「左足」の足先だけが別に在れば（「左靴」）、脚の方。
  // 同じ所に重なって見えている 2 枚（「左足_線」と「左足_塗り」）は、同じ所へ（体から離れた端の小さい絵は、足先）
  const went = new Map<Unit, string>(), size = (u: Unit): number => (u.layers.some(shown) ? u.box.w * u.box.h : 0);
  const away = (u: Unit): number => Math.hypot(u.box.x + u.box.w / 2 - ctx.center.x, u.box.y + u.box.h / 2 - ctx.center.y);
  for (const u of ctx.size ? ambig.sort((a, b) => size(b) - size(a)) : ambig) {
    const side = u.key.slice(-1);
    const isFoot = u.key.startsWith('foot');
    const mates = isFoot ? ['legUpper', 'legLower', 'foot'] : ['armUpper', 'armLower', 'hand'];
    const seen = ctx.size !== undefined && u.layers.some(shown), twin = seen ? [...went.keys()].find((v) => v.key === u.key && size(v) > 0 && overlapRatio(v.box, u.box) >= 0.5 && (u.role || away(u) - away(v) < Math.max(v.box.w, v.box.h) / 4)) : undefined;
    const tip = mates.some((m) => taken.has(m + side) && !(seen && m + side === u.key && out.has(u.key))) || dressed(u, [mates[0] + side, mates[1] + side]);
    went.set(u, twin ? went.get(twin)! : tip ? u.key : (isFoot ? 'legUpper' : 'armUpper') + side);
    push(went.get(u)!, u);
  }
  const ashi = pending.get('ashi?');
  if (ashi) {
    const legs = ['legUpperL', 'legUpperR', 'legLowerL', 'legLowerR'], hasLeg = legs.some((s) => taken.has(s)) || ashi.every((u) => dressed(u, legs));
    resolveKey(hasLeg ? 'foot?' : 'legUpper?', ashi);
  }
  const te = pending.get('te?');
  if (te) {
    const arms = ['armUpperL', 'armUpperR', 'armLowerL', 'armLowerR'], hasArm = arms.some((s) => taken.has(s)) || te.every((u) => dressed(u, arms));
    resolveKey(hasArm ? 'hand?' : 'armUpper?', te);
  }
  for (const list of out.values()) list.sort((a, b) => a.first - b.first);
  return out;
}

// ---- 番号で分けた手足 -----------------------------------------------------------------------------

/** 手足の絵の形（粗い点の集まり）。step = 点の間・(cx, cy) = 重心・(ux, uy) = 長い方の向き。 */
interface Shape { layer: RigSourceLayer; pts: readonly Vec2[]; step: number; area: number; cx: number; cy: number; ux: number; uy: number }
function shapeOf(layer: RigSourceLayer): Shape {
  const { width: w, height: h, data } = layer.image, step = Math.max(1, Math.ceil(Math.max(w, h) / 24)), pts: Vec2[] = [];
  for (let y = step >> 1; y < h; y += step) for (let x = step >> 1; x < w; x += step) if (data[(y * w + x) * 4 + 3] >= 64) pts.push({ x: layer.x + x, y: layer.y + y });
  if (pts.length === 0) pts.push({ x: layer.x + w / 2, y: layer.y + h / 2 }); // 点の間に入った細い線
  const n = pts.length, cx = pts.reduce((v, p) => v + p.x, 0) / n, cy = pts.reduce((v, p) => v + p.y, 0) / n;
  let xx = 0, yy = 0, xy = 0;
  for (const p of pts) { xx += (p.x - cx) ** 2; yy += (p.y - cy) ** 2; xy += (p.x - cx) * (p.y - cy); }
  const turn = Math.atan2(2 * xy, xx - yy) / 2;
  return { layer, pts, step, area: n * step * step, cx, cy, ux: Math.cos(turn), uy: Math.sin(turn) };
}
/** 組の、見えている絵の形。 */
const shapeIn = (u: Unit): Shape => shapeOf(u.layers.find(shown)!.layer);
/** (ux, uy) の向きに測った、形の両端。 */
function reach(s: Shape, ux: number, uy: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const p of s.pts) { const v = p.x * ux + p.y * uy; if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi + s.step];
}
/** a の点のうち、b の絵の上に在る割合。 */
function covered(a: Shape, b: Shape): number {
  const { image: { width: w, height: h, data }, x: bx, y: by } = b.layer;
  return a.pts.filter((p) => { const x = Math.floor(p.x - bx), y = Math.floor(p.y - by); return x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] >= 64; }).length / a.pts.length;
}
/** 絵どうしの、いちばん近い所の間。 */
function gapOf(a: Shape, b: Shape): number {
  let near = Infinity;
  for (const p of a.pts) for (const q of b.pts) near = Math.min(near, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
  return Math.max(0, Math.sqrt(near) - Math.max(a.step, b.step) * 1.5);
}
const between = (a: Shape, b: Shape): number => Math.hypot(a.cx - b.cx, a.cy - b.cy);
const longOf = (s: Shape): number => { const [lo, hi] = reach(s, s.ux, s.uy); return hi - lo; };
/** 小さい方 b が、a と同じ所の絵か（線と塗り・上に重ねた柄・腕の横に少しはみ出した飾り）。 */
function samePlace(a: Shape, b: Shape): boolean {
  const on = Math.max(covered(b, a), covered(a, b)), [a0, a1] = reach(a, a.ux, a.uy), [b0, b1] = reach(b, a.ux, a.uy);
  return on >= 0.6 || between(a, b) < (a1 - a0) * 0.1 || (on >= 0.5 && b.area < a.area / 4 && Math.min(a1, b1) - Math.max(a0, b0) >= (b1 - b0) * 0.7);
}
/** a から b へ、手足の 1 節ずつとして続いているか: 向きに沿って並び（横に並ばない・真ん中が相手の端の先に在る）、離れすぎていない。 */
function follows(a: Shape, b: Shape): boolean {
  const d = between(a, b), ux = (b.cx - a.cx) / d, uy = (b.cy - a.cy) / d;
  if (!(d > 0)) return false;
  const [a0, a1] = reach(a, ux, uy), [b0, b1] = reach(b, ux, uy), [p0, p1] = reach(a, -uy, ux), [q0, q1] = reach(b, -uy, ux), la = a1 - a0, lb = b1 - b0, ca = a.cx * ux + a.cy * uy, cb = b.cx * ux + b.cy * uy;
  return Math.max(a1, b1) - Math.min(a0, b0) >= (Math.max(p1, q1) - Math.min(p0, q0)) * 0.8
    && cb >= a0 + la * 0.75 && ca <= b1 - lb * 0.75 && gapOf(a, b) <= Math.max(la, lb) * 0.4;
}
/** 続いている a と b の長さのうち、b が a の先へ伸ばしている割合（足先と手 = 0.2 くらい・すねと前腕 = 0.5 くらい）。 */
function adds(a: Shape, b: Shape): number {
  const d = between(a, b), ux = (b.cx - a.cx) / d, uy = (b.cy - a.cy) / d, [a0, a1] = reach(a, ux, uy), [, b1] = reach(b, ux, uy);
  return (b1 - a1) / (b1 - a0);
}
/** 2〜3 枚を、続いている順に並べる（どちらが付け根かは決めない）。続いていなければ null。 */
function inLine(list: readonly Shape[]): Shape[] | null {
  let line = [...list];
  if (line.length === 3) {
    // 重心がいちばん離れた 2 枚が両端
    const [a, b, c] = line, ab = between(a, b), bc = between(b, c), ca = between(c, a);
    line = ab >= bc && ab >= ca ? [a, c, b] : bc >= ca ? [b, a, c] : [a, b, c];
  }
  return line.every((s, i) => i === 0 || follows(line[i - 1], s)) ? line : null;
}

/** 「足」「手」だけの名前の組か（左右の印の無い物も）。 */
const tipWord = (u: Unit): boolean => u.ambig === true || u.key === 'ashi?' || u.key === 'te?';
const CHAINS = [['armUpper', 'armLower', 'hand'], ['legUpper', 'legLower', 'foot']] as const;
/** 手足の付け根に近い、体の所。腕 = 胴の上の端（その腕の側へ寄せる）・脚と四足の脚 = 胴と腰の真ん中。胴が分からなければ、頭の下の端。どちらも無ければ null。 */
function rootOf(arm: boolean, line: readonly Shape[], placed: ReadonlyMap<string, Unit[]>, ctx: PlaceCtx): Vec2 | null {
  const box = (...slots: string[]): Rect | null => boundsOf([...slots.flatMap((s) => placed.get(s) ?? []), ...(ctx.worn ?? []).filter((w) => w.u.wear!.seat > 0 && slots.includes(w.slot)).map((w) => w.u)].flatMap((u) => u.layers).filter(shown).map((p) => p.layer));
  const body = arm ? box('body') : box('body', 'hips'), head = body ? null : box('head', 'face');
  if (head) return { x: head.x + head.w / 2, y: head.y + head.h };
  if (!body) return null;
  const x = body.x + body.w / 2;
  return arm ? { x: x + (Math.sign(line.reduce((v, s) => v + s.cx - x, 0)) * body.w) / 4, y: body.y } : { x, y: body.y + body.h / 2 };
}
/** 並んだ絵の、どちらの端が付け根か（-1 = 並びの終わりの方・1 = 始めの方・0 = 分からない）。体に近い方。体の絵が無ければ、ずっと大きい方か、上の方。 */
function rootEnd(line: readonly Shape[], root: Vec2 | null): number {
  const a = line[0], b = line[line.length - 1], long = between(a, b) * 0.4, side = (v: number): number => (Math.abs(v) >= long ? Math.sign(v) : 0);
  if (root) return side(Math.hypot(b.cx - root.x, b.cy - root.y) - Math.hypot(a.cx - root.x, a.cy - root.y));
  return Math.min(a.area, b.area) < Math.max(a.area, b.area) * 0.6 ? Math.sign(a.area - b.area) : side(b.cy - a.cy);
}
/** 横向きで左右の書いていない絵は、描いた順で手前と奥へ 1 枚ずつ振ってある。1 本の腕・脚を分けた物（もう片方は名前で決まっているか、続いた 3 枚だけ）なら、同じ側へ戻す。 */
function oneSide(placed: Map<string, Unit[]>): void {
  for (const chain of CHAINS) {
    const [L, R] = ['L', 'R'].map((s) => chain.flatMap((id) => placed.get(id + s) ?? []).filter(always)), free = (u: Unit): boolean => u.key.endsWith('?'), far = L.some((u) => !free(u)), near = R.some((u) => !free(u));
    for (const stem of new Set([...L, ...R].filter(free).flatMap((u) => u.stem ?? []))) {
      const list = [...L, ...R].filter((u) => free(u) && u.stem === stem), to = near ? 'L' : 'R';
      if (list.length < 2 || (near && far) || (!near && !far && (list.length !== 3 || !inLine(list.map(shapeIn))))) continue;
      for (const id of chain) {
        const from = id + (near ? 'R' : 'L'), move = (placed.get(from) ?? []).filter((u) => list.includes(u)), rest = (placed.get(from) ?? []).filter((u) => !list.includes(u));
        if (move.length === 0) continue;
        if (rest.length > 0) placed.set(from, rest); else placed.delete(from);
        placed.set(id + to, [...placed.get(id + to) ?? [], ...move].sort((a, b) => a.first - b.first));
      }
    }
  }
}
/**
 * 番号などで分けた、同じ側の同じ名前の手足（「左足1・2・3」「arm_L_1〜3」「左脚・左脚 のコピー」）を、番号ではなく場所の順（体に近い方から）で、付け根・中・先のスロットへ入れ直す（契約 §6.10）。
 * ほかの名前の絵（「左靴」「左すね」）が在れば、それも 1 節に数える。同じ所に重なる絵（線と塗り）は、まとめて 1 節。1 節しか無ければ、何も変えない。
 * 「太もも」と「靴」の間に在る「足」は、すね。返す物 = 順に並んでいると言えない組（placed から外してある。未割り当てへ出す）。
 */
function settleLimbs(placed: Map<string, Unit[]>, ctx: PlaceCtx): Unit[] {
  const out: Unit[] = [];
  if (ctx.view === 'side' && !ctx.quad) oneSide(placed);
  const part = ctx.occupied.size > 0 || !['body', 'hips', 'head', 'face'].some((id) => placed.has(id)); // 差し替え・描き直した所だけの PSD: 決められない絵は、今の絵と合わせる側が決める（未割り当てに出すと、合わせられない）
  for (const chain of CHAINS) for (const side of ['L', 'R']) {
    const ids = chain.map((id) => id + side), arm = chain === CHAINS[0], here = (): Unit[] => ids.flatMap((id) => placed.get(id) ?? []).filter(always), worn = (id: string): Unit[] => (ctx.worn ?? []).filter((w) => w.slot === id && w.u.wear!.seat > 0 && w.u.layers.some(shown)).map((w) => w.u);
    const stems = [...new Set(here().filter((u) => u.stem).sort((a, b) => Number(tipWord(a)) - Number(tipWord(b))).map((u) => u.stem!))]; // 「腕」「脚」を先に決める（「足」「手」は先のことが多い）
    for (const stem of stems) {
      const mine = here().filter((u) => u.stem === stem), ambig = tipWord(mine[0]);
      if (mine.length < 2 && !(ambig && !arm && here().length + worn(ids[2]).length > 2)) continue;
      let folded = false; // 折り曲げて重なった 2 節か、同じ所の 2 枚か分からない組が在る
      const nodes: { s: Shape; units: Unit[] }[] = [];
      for (const { u, s } of mine.map((u) => ({ u, s: shapeIn(u) })).sort((a, b) => b.s.area - a.s.area)) {
        const on = nodes.filter((n) => samePlace(n.s, s)).sort((a, b) => covered(s, b.s) - covered(s, a.s))[0];
        if (!on) { nodes.push({ s, units: [u] }); continue; }
        on.units.push(u);
        if (!u.role && s.area > on.s.area * 0.4 && between(on.s, s) > longOf(on.s) * 0.2) folded = true;
      }
      // ほかの名前で決まっている節（上に重ねてある物は数えない）。着る物は、離れて在る時だけ
      const apart = (u: Unit): Shape[] => { const s = shapeIn(u); return nodes.some((n) => (n.s.area >= s.area ? samePlace(n.s, s) : samePlace(s, n.s))) ? [] : [s]; };
      const named = ids.map((id) => (placed.get(id) ?? []).filter((u) => always(u) && u.stem !== stem && !(u.soft && nodes.length > 2))), known = named.map((l) => l.flatMap(apart)[0]);
      const one = nodes.length === 1;
      if (one) known[2] ??= worn(ids[2]).flatMap(apart)[0]; // 「太もも・足・ブーツ」
      if (one && !(ambig && !arm && known[0] && !known[1] && known[2] && !named[0].some((u) => u.limb))) continue;
      ids.forEach((id, i) => { known[i] ??= worn(id).flatMap(apart)[0]; });
      if ((one && known[1]) || (ambig && arm && known[0])) continue; // 腕の先の「手」が何枚か = 手のひらと指など

      const others = known.flatMap((s) => s ?? []), all = nodes.length + others.length, row = [...nodes.map((n) => n.s), ...others], line = folded || (all !== 2 && all !== 3) ? null : inLine(row) ?? (part && all === 2 && gapOf(row[0], row[1]) < Math.max(...row.map(longOf)) ? row : null); // 描き直した所だけの PSD は、中の 1 枚が無くて離れていてもよい
      let seats: number[] | null = null, bit = false, hole = false;
      if (line) {
        // 付け根の側: ほかの名前の節が端に在れば、その名前から。無ければ、体に近い方
        const end = line.length - 1, root = known[0] ? (line[0] === known[0] ? 1 : -1) : known[2] ? (line[end] === known[2] ? 1 : -1) : rootEnd(line, rootOf(arm && !ctx.quad, line, placed, ctx)), sure = root !== 0;
        if (root < 0) line.reverse();
        bit = end === 1 && line[0].area < line[1].area * 0.45; // 付け根の側に小さい絵 = 肩のフリルなど、腕や脚 1 枚に付く物
        hole = end === 1 && gapOf(line[0], line[1]) > longOf(line[0]) * 0.1 && longOf(line[0]) > longOf(line[1]) * 1.3; // すき間が在って先が短い = 中の 1 枚が無い（隠してある・描き直した所だけの PSD）
        if (sure && end === 1 && !bit && !ctx.occupied.has(ids[1])) seats = !hole && adds(line[0], line[1]) >= (ctx.quad ? 0.4 : 0.25) ? [0, 1] : [0, 2]; // 先の方が短ければ、足先・手
        else if (sure && end === 2 && known.every((s, i) => !s || line[i] === s) && adds(line[0], line[1]) >= 0.2 && adds(line[1], line[2]) <= 0.6 && line[2].area <= line[0].area * 1.5) seats = [0, 1, 2];
      }
      if (!seats && (one || bit || known[1] || (ambig && known[0]) || part)) continue; // ほかの名前で、付け根か中が決まっている（足先が 2 枚など）
      for (const id of ids) { const rest = (placed.get(id) ?? []).filter((u) => !mine.includes(u)); if (rest.length > 0) placed.set(id, rest); else placed.delete(id); }
      if (!seats) { out.push(...mine); continue; }
      for (const { s, units } of nodes) {
        const seat = seats[line!.indexOf(s)], id = ids[seat];
        placed.set(id, [...placed.get(id) ?? [], ...units.map((u) => ({ ...u, limb: seat === 0 && !seats!.includes(1) && !hole }))].sort((a, b) => a.first - b.first));
      }
    }
  }
  return out;
}

/** ゆずる言い方の組の行き先（席を取る順。同じなら広い物から）。同じ言葉の物どうしで左右を決める（「指輪」と「爪」を、左と右の 1 組とみなさない）。name = 自分のパーツにする時の名前。 */
function dressUp(wears: readonly Unit[], ctx: PlaceCtx): Worn[] {
  return [...new Set(wears.map((u) => u.wear!.word))].flatMap((word) => {
    const at = placeUnits(wears.filter((u) => u.wear!.word === word), { ...ctx, occupied: new Set() });
    return [...at].flatMap(([slot, list]) => list.map((u) => ({ slot, u, name: at.size > 1 && u.key.endsWith('?') ? u.label + labelFor(ctx.view, slot.endsWith('L') ? '（左）' : '（右）') : u.label })));
  }).sort((a, b) => b.u.wear!.seat - a.u.wear!.seat || b.u.box.w * b.u.box.h - a.u.box.w * a.u.box.h);
}

// ---- 全体を包むグループ ---------------------------------------------------------------------------

/** 見えている絵（ガイドと、背景の名前の絵と、「レイヤー 0」のような名前でも画面をほとんど覆う白地などを除く）。 */
export const drawn = (source: RigSource): RigSourceLayer[] => source.layers.filter((l) => !l.hidden && !isIgnoredLayer(l) && ![l.name, ...l.path].some(isPaperName) && !covers(l, { x: 0, y: 0, w: source.width, h: source.height }));
/** 顔だけの PSD と見分けるのに数える、胴と脚のスロット。 */
const LOWER = /^(body|hips|leg|foot)/;
/**
 * 見えている絵（ガイドと背景を除く）が全部入っているグループの名前は、部品の名前ではなく、描いた人や人物の名前（「まゆ」「くび」）か、「体」「キャラ」のような全体の名前。
 * 部品の名前として読むと、中の名前の無い絵が全部 1 つのスロットに重なるので、道筋から外した写しを返す。外す物が無ければ、渡した物のまま。
 * 「頭」「顔」は、顔だけを描いた PSD が在り得るので、外して読むと胴と脚に 3 つ以上入る時だけ外す。「左腕」のように左右の決まった名前は、その部品だけの PSD なので外さない。形から当てる時だけ使う。
 */
export function unwrapped(source: RigSource, t: RigTemplate): RigSource {
  const seen = drawn(source);
  if (seen.length < 2) return source; // 1 枚だけなら、グループの名前がその絵の名前
  const first = seen[0].path, split = first.findIndex((n, d) => seen.some((l) => l.path[d] !== n)), outer = split < 0 ? first : first.slice(0, split);
  const slotOf = (n: string): string => (matchSlotName(readable(n), t.view) ?? wearOf(readable(n), t.view))?.slot ?? '';
  const gone = outer.map((n) => isKnownName(readable(n), t.view) && sideOf(slotOf(n)) === null && !/^[LR]$/.test(eyePartSide(readable(n), t.view) ?? ''));
  if (!gone.includes(true)) return source;
  const strip = (drop: readonly boolean[]): RigSource => ({ ...source, layers: source.layers.map((l) => {
    const off = l.path.findIndex((n, d) => n !== outer[d]), same = off < 0 ? l.path.length : off;
    return drop.slice(0, same).includes(true) ? { ...l, path: l.path.filter((_, d) => d >= same || !drop[d]) } : l;
  }) });
  const heads = outer.map((n, d) => gone[d] && /^(head|face)$/.test(slotOf(n))), all = strip(gone);
  if (!heads.includes(true)) return all;
  const lower = [...readSource(all, t, { custom: new Map(), occupied: new Set(), guess: true }).placed].filter(([slot, list]) => LOWER.test(slot) && list.some((u) => u.layers.some(shown))).length;
  return lower >= 3 ? all : heads.every((h, d) => h === gone[d]) ? source : strip(gone.map((g, d) => g && !heads[d]));
}

// ---- まとめ ---------------------------------------------------------------------------------------

/** 小物の付く骨は名前で決まる（ベルト → 腰）。手足・髪・しっぽのグループの中の小物は、そのグループの骨（右手の中の剣 → 右手）。 */
const FOLLOW = /^(arm|hand|leg|foot|hair|tail|animalEar)/;
export const boneGroup = (bone: string): SlotGroup => (/^(arm|hand)/.test(bone) ? 'arm' : /^(leg|foot)/.test(bone) ? 'leg' : bone === 'head' ? 'head' : 'other');

/**
 * 部位ではなく、色ごとに分けたレイヤー（線画・色 1・色 2…）か。色の面は体じゅうに散っているので、1 枚の外接が広く、ほかの絵の真ん中の半分より多くを囲む。
 * 広さ（全部の外接に対する割合の、真ん中の値）は、部位ごとの絵で 0.01〜0.05・色ごとで 0.3 より上。3〜6 枚だけの大まかな部位は 0.37 まで広いが、どれも体の別の所に在るので、ほかの絵の真ん中を囲むのは半分まで。
 */
function inColors(layers: readonly RigSourceLayer[]): boolean {
  const all = boundsOf(layers);
  if (!all || layers.length < 3) return false;
  const middle = (list: number[]): number => list.sort((a, b) => a - b)[(list.length - 1) >> 1];
  const holds = (a: RigSourceLayer, b: RigSourceLayer): boolean => { const x = midX(b), y = b.y + b.image.height / 2; return a !== b && x > a.x && x < a.x + a.image.width && y > a.y && y < a.y + a.image.height; };
  return middle(layers.map((l) => (l.image.width * l.image.height) / (all.w * all.h))) >= 0.15
    && middle(layers.map((a) => layers.filter((b) => holds(a, b)).length / (layers.length - 1))) > 0.5;
}

/** 取り込んだレイヤーを読み分ける。source は書き換えない。 */
export function readSource(source: RigSource, t: RigTemplate, o: ReadOptions): ReadResult {
  const c = collect(source, t, o);
  const use = source.layers.filter((l) => !isIgnoredLayer(l));
  // 左右を見分ける真ん中は、体の絵の真ん中（骨に付ける物と、形から当てる時はどこにも入らない物を数えない）
  const out = new Set([...[...c.own.filter((w) => !w.given), ...c.wears.filter((u) => u.wear!.seat === 0)].flatMap((w) => w.layers), ...(o.guess ? c.loose.filter((p) => !shown(p) || !isPlainName(givenName(p.layer))) : [])].map((p) => p.layer));
  const bounds = boundsOf(use.filter((l) => !out.has(l))) ?? boundsOf(use);
  const center: Vec2 = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : { x: source.width / 2, y: source.height / 2 };
  for (const u of [...c.units, ...c.wears]) if (u.group) tidyGroup(u, o.guess, source, c.loose);
  joinEyes(c, center, source);
  settleSoft(c, center);

  const ctx: PlaceCtx = { view: t.view, quad: t.family === 'quadruped', center, occupied: o.occupied, ...(o.guess ? { size: source } : {}) };
  const wears = dressUp(c.wears, ctx), placed = placeUnits(c.units.filter((u) => u.layers.length > 0), { ...ctx, worn: wears });
  if (o.guess) for (const u of settleLimbs(placed, { ...ctx, worn: wears })) c.loose.push(...[...u.layers, ...u.extras ?? []].map((p) => (p.layer.name === '基本' ? { ...p, layer: { ...p.layer, name: u.label } } : p)));
  /** 組を、スロットの骨に付けた自分のパーツにする。形から当てる時、グループの中の、出している絵のほか（重ねた「基本」に入っている元の絵）は、替え絵に回す。 */
  const attachUnit = (u: Unit, slot: string, name: string): void => {
    const face = u.layers.find(shown), def = slotDef(null, slot)!;
    c.own.push({ name, bone: def.bone, group: def.group, layers: u.layers.map((p) => (!o.guess || p === face || !shown(p) ? p : { ...p, layer: { ...p.layer, hidden: true } })) });
  };
  // ゆずる言い方: 同じ所に絵が在れば、その骨に付けた自分のパーツ。無ければ、そのスロットの絵
  const dress = (list: readonly Worn[]): void => {
    for (const { slot, u, name } of list) {
      const cur = placed.get(slot), whole = /^(arm|leg)Lower/.test(slot) && placed.get(slot.replace('Lower', 'Upper'))?.some((v) => v.limb); // 脚・腕 1 枚の絵は、ひざ・ひじで切れるように、先のスロットを空けておく
      if (u.wear!.seat > 0 && !cur && !whole) placed.set(slot, [u]);
      else if (cur && o.guess && slot === 'mouth') cur.push(u); // 下で 1 枚に重ねる
      else attachUnit(u, slot, name);
    }
  };
  dress(wears.filter((w) => !o.guess || isWideWear(w.slot)));
  for (const [slot, list] of placed) for (const u of list) for (const p of u.extras ?? []) {
    c.own.push({ name: p.layer.name, ...p.word!, ...(FOLLOW.test(slot) ? { bone: slotDef(null, slot)!.bone } : {}), layers: [p] });
  }
  for (const u of c.units) if (u.layers.length === 0) for (const p of u.extras ?? []) c.own.push({ name: p.layer.name, ...p.word!, layers: [p] });

  // 名前で読めた絵が 1 枚も無い時だけ見る
  const flat = o.guess && placed.size === 0 && c.own.length === 0 && wears.length === 0 && inColors(use.filter((l) => !l.hidden));
  const tips: ReadResult['tips'] = new Map();
  const unread: string[] = [];
  let guessed = 0;
  if (o.guess) {
    // 同じスロットの名前の絵（グループも）が 2 つとも見えている時は、2 つ目からを同じ骨に付けた自分のパーツにする（1 つのスロットには 1 枚しか出ない）。
    // 目・まゆ・口は、表情で入れ替わる物なので 1 枚に重ねる。「左腕_線」「左腕_塗り」のように、1 枚の絵の一部の名前も
    for (const [slot, list] of placed) {
      const seen = list.filter((u) => u.layers.some(shown)), lead = seen.find((u) => !u.easy) ?? seen[0], def = slotDef(null, slot);
      const extra = def ? list.filter((u) => u !== lead && always(u)) : [];
      if (extra.length === 0) continue;
      const whole = always(lead!), face = FACE_KIND.test(slotKind(slot));
      for (const u of extra) {
        if (whole && (face || u.role)) joinUnit(lead!, u, source); else attachUnit(u, slot, u.label);
      }
      placed.set(slot, list.filter((u) => !extra.includes(u)));
    }
    // 「頭」が無く、「顔」が頭の形の 1 枚（ほおの赤みだけの絵でない）なら、それが頭
    const face = placed.get('face');
    const skin = face && !placed.has('head') ? face.flatMap((u) => u.layers).find(shown) : undefined;
    if (skin && fullness(skin.layer) >= 0.45) { placed.delete('face'); placed.set('head', face!); }

    const canvas: Rect = { x: 0, y: 0, w: source.width, h: source.height };
    const nameless = new Map(o.shapes === false || flat ? [] : c.loose.filter((p) => isGuessTarget(p.layer, canvas)).map((p) => [p.index, p]));
    const meant = (p: Placed): boolean => !isPlainName(givenName(p.layer)); // 名前は在るが、読めなかった絵
    // 手足の着る物の行き先は、脚・腕 1 枚の絵を当てた後で決める。ここでは、人形を合わせる目印にだけ使う
    const known = new Map([...wears.filter((w) => w.u.wear!.seat > 0).reverse().map((w): [string, Unit[]] => [w.slot, [w.u]]), ...placed].flatMap(([slot, list]): [string, RigSourceLayer][] => { const p = list.flatMap((u) => u.layers).find(shown); return p ? [[slot, p.layer]] : []; }));
    const body = [...[...known].filter(([slot]) => !/^(item|cape|tail)/.test(slot)).map(([, l]) => l), ...[...nameless.values()].filter((p) => !meant(p)).map((p) => p.layer)];
    const box = boundsOf(body.length > 0 ? body : [...nameless.values()].map((p) => p.layer));
    const hits = box && nameless.size > 0 ? guessSlots(source.layers, t, new Set([...placed.keys(), ...o.occupied]), box, known, new Set(nameless.keys())).filter((h) => nameless.has(h.index)) : [];
    const units: Unit[] = [];
    for (const h of hits) {
      const p = nameless.get(h.index)!, name = givenName(p.layer);
      if (!h.slot) { c.own.push({ name, bone: h.bone, group: boneGroup(h.bone), layers: [p], guessed: true }); continue; }
      units.push({ key: h.slot, label: name, layers: [p], box: boxOf(p.layer), first: p.index, limb: h.whole });
      if (h.tip) tips.set(h.slot, h.tip);
      guessed++;
      if (meant(p)) unread.push(name);
    }
    const gone = new Set(hits.map((h) => nameless.get(h.index)));
    c.loose = c.loose.filter((p) => !gone.has(p));
    for (const [slot, list] of placeUnits(units, { ...ctx, occupied: new Set([...o.occupied, ...placed.keys()]) })) placed.set(slot, list);
    dress(wears.filter((w) => !isWideWear(w.slot)));
  }
  c.own.sort((a, b) => a.layers[0].index - b.layers[0].index);
  return { placed, own: c.own, loose: c.loose, ignored: c.ignored, guessed, unread, tips, flat };
}
