// 取り込んだレイヤーを読み分ける: スロットに入る組・骨に付ける自分のパーツ・どこにも入らない絵。buildCharacter・addVariants・replaceArt が同じ読み方をする。
// 契約: docs/assetmaker/p9-contract.md §3・pro-contract.md §6.2〜6.4。名前の辞書は slot-names.ts・左右の分けは pair-split.ts・名前の無い物は guess.ts。
import { flatten } from '../see-through/pixels.ts';
import { isAnimal, slotDef, variantTag } from './family.ts';
import { fullness, givenName, guessSlots, isGuessTarget, isPlainName } from './guess.ts';
import type { Tip } from './guess.ts';
import { cropOversize } from './layer-image.ts';
import { splitPairs } from './pair-split.ts';
import { attachOf, eyePartSide, isAmbigName, isIgnoredName, isRoleName, isWholeArmName, matchSlotName, normalizeName, pairId, slotKind, softName } from './slot-names.ts';
import type { AttachTo, SoftName } from './slot-names.ts';
import { ANIMAL_SLOT_IDS, HUMANOID_SLOTS } from './types.ts';
import type { Rect, RigSource, RigSourceLayer, RigTemplate, RigView, SlotGroup, Vec2 } from './types.ts';

/** 絵 1 枚。layer は元のレイヤーか、重ねた・左右に分けた新しい絵。from = 使った元のレイヤーの番号（省略 = index だけ）。 */
export interface Placed {
  index: number; layer: RigSourceLayer; variant: string | null; from?: readonly number[];
  /** スロットの名前のグループより内側のグループ・目の部品か・名前で付ける骨が分かる物か。 */
  sub?: readonly string[]; part?: boolean; word?: AttachTo;
}
/** 同じスロットに入る絵の組。label = 読んだ名前。ambig = 「足」「手」だけの名前（左右付き）。同じ側に太もも・すね・足先（腕・前腕・手）が無ければ脚（腕）1 枚とみなす。 */
export interface Unit {
  key: string; label: string; layers: Placed[]; box: Rect; first: number; ambig?: boolean;
  /** ゆずる名前（髪・肩など）・「腕」だけの名前・グループから作った組・中身が全部替え絵の組（持ち物・自分のパーツ）。 */
  soft?: SoftName; arm?: boolean; group?: boolean; folded?: boolean;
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
  /** 形から当ててスロットに入れた数。 */
  guessed: number;
  /** 手首・足首の先まで 1 枚の絵（前腕・すねのスロット → 先のスロットと、切る所）。 */
  tips: Map<string, Tip>;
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
  if (t.family !== 'quadruped' || x <= mid || /後|hind|back|rear/i.test(name.normalize('NFKC'))) return slot;
  if (slot === 'ashi?') return 'te?';
  return slot.replace(/^legUpper/, 'armUpper').replace(/^legLower/, 'armLower').replace(/^foot/, 'hand');
}

/** 前後の書いていない四足の脚の名前か（「脚」「すね」「足先（手前）」など）。 */
function plainLeg(name: string, view: RigView): boolean {
  const m = matchSlotName(name, view);
  return !!m && /^(leg|foot|ashi)/.test(m.slot) && !/後|hind|back|rear/i.test(name.normalize('NFKC'));
}

/** 四足の前脚と後ろ脚の境（x）。脚の絵の並びのいちばん大きいすき間。脚が片方の側にしか無ければ、胴（無ければしっぽ・持ち物を除いた全体）の真ん中。 */
function quadMidX(source: RigSource, view: RigView): number {
  const use = source.layers.filter((l) => !isIgnoredLayer(l));
  const nameOf = (l: RigSourceLayer): { slot: string } | null => [...l.path].reverse().concat(l.name).map((n) => matchSlotName(n, view)).find(Boolean) ?? null;
  const body = boundsOf(use.filter((l) => nameOf(l)?.slot === 'body')) ?? boundsOf(use.filter((l) => { const s = nameOf(l)?.slot; return !!s && !/^(tail|item|bodyAcc|headAcc|cape)/.test(s); }));
  const width = body?.w ?? source.width;
  const xs = use.filter((l) => [l.name, ...l.path].some((n) => plainLeg(n, view))).map(midX).sort((a, b) => a - b);
  let gap = 0, mid = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; mid = (xs[i] + xs[i - 1]) / 2; }
  if (gap > width * 0.3) return mid;
  return body ? body.x + body.w / 2 : source.width / 2;
}

/** 名前 1 つを読んだ結果。slot か to（付ける骨）のどちらか。 */
interface Hit { slot?: string; to?: AttachTo; variant: string | null; soft?: SoftName; arm?: boolean; ambig?: boolean; folded?: boolean }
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
interface Collected { units: Unit[]; own: OwnPart[]; loose: Placed[]; eyes: EyePart[]; ignored: number }

function collect(source: RigSource, t: RigTemplate, o: ReadOptions): Collected {
  const view = t.view, animal = isAnimal(t);
  const mid = o.split ?? (t.family === 'quadruped' ? quadMidX(source, view) : 0);
  const out: Collected = { units: [], own: [], loose: [], eyes: [], ignored: 0 };
  const read = (name: string, layer: RigSourceLayer, group = false): Hit | null => {
    // 自分で足したパーツの名前が先（後から増えた読み名に取られないように）
    const n = normalizeName(name), mine = o.custom.get(n) ?? (group ? o.groups?.get(n) : undefined);
    if (mine) return { slot: mine, variant: null, folded: true };
    const m = matchSlotName(name, view), kind = kindKey(layer.kind);
    if (!m) { const to = kind || layer.attach ? null : attachOf(name); return to ? { to, variant: null } : null; }
    const soft = softName(name) ?? undefined;
    // パーツの種類（08）が分かっている絵は、人の素体での動物の部分の名前と、ゆずる名前より種類を信じる
    if (kind && (soft || (!animal && ANIMAL_SLOT_IDS.has(m.slot.replace('?', 'L'))))) return null;
    const slot = animalSlot(m.slot, name, t, midX(layer), mid);
    return { slot, variant: m.variant, soft, arm: isWholeArmName(name), ambig: /^(foot|hand)[LR]$/.test(slot) && isAmbigName(name), folded: FOLDED.has(slotKind(slot)) };
  };
  const unitOf = (h: Hit, label: string, p: Placed): Unit => ({ key: h.slot!, label, layers: [p], box: boxOf(p.layer), first: p.index, ambig: h.ambig, soft: h.soft, arm: h.arm, folded: h.folded });

  // いま入っているグループの組。グループから出たら閉じる（中に別のスロットの絵がはさまっても、1 つの組のまま）。
  // 形から当てない時は、読み飛ばす絵や別のグループがはさまった所でも閉じる（今までと同じ結果にする）
  const open = new Map<string, Unit | OwnPart>();
  source.layers.forEach((layer, index) => {
    const here = layer.path.map((s) => s + '\u0000').join('');
    for (const k of [...open.keys()]) if (!here.startsWith(k)) open.delete(k);
    if (isIgnoredLayer(layer)) { out.ignored++; if (!o.guess) open.clear(); return; }
    // いちばん内側の読めるグループ。左右が決まっていなければ、（形から当てる時は）外側のグループの側を使う
    let g: Hit | null = null, depth = 0;
    for (let d = layer.path.length - 1; d >= 0; d--) {
      const h = read(layer.path[d], layer, true);
      if (!h) continue;
      if (!g) { g = h; depth = d + 1; } else g = withSide(g, sideOf(h.slot));
      if (!o.guess || !g.slot?.endsWith('?')) break;
    }
    const mine = read(layer.name, layer);
    const p: Placed = { index, layer, variant: mine?.variant ?? null };
    // グループの名前が当たっても、子の名前が別のスロットに当たれば子の名前（「顔」の中の「目」「口」、「目」の中の「右目」）。
    // 「レイヤー 5」のような意味の無い名前が、たまたま同じ名前の自分のパーツに当たっても、グループの方
    const gs = g?.slot;
    if (mine?.slot && (!gs || (!g!.folded && !isPlainName(layer.name) && (!!g!.soft || slotKind(mine.slot) !== slotKind(gs) || (sideOf(mine.slot) !== null && sideOf(mine.slot) !== sideOf(gs)))))) {
      out.units.push(unitOf(withSide(mine, sideOf(gs)), layer.name, p));
      return;
    }
    const names = layer.kind || layer.attach ? [] : [layer.name, ...layer.path.slice(depth).reverse()];
    const eye = names.map((n) => eyePartSide(n, view)).find((s) => s !== null) ?? null;
    if (eye !== null && !(g?.slot && (g.folded || slotKind(g.slot) === 'eye'))) {
      out.eyes.push({ p, side: eye === '?' ? sideOf(g?.slot) ?? '?' : eye });
      return;
    }
    if (g) {
      const gkey = layer.path.slice(0, depth).map((s) => s + '\u0000').join('');
      if (!o.guess) for (const k of [...open.keys()]) if (k !== gkey) open.delete(k);
      const sub = layer.path.slice(depth); // 形から当てる時は、「口/あ」のグループを「口」の中の「あ」と同じに読む
      const q: Placed = { index, layer, variant: layer.name.trim() || null, sub: o.guess && g.variant ? [g.variant, ...sub] : sub, part: eye !== null, word: mine?.to };
      const cur = open.get(gkey);
      if (cur) { cur.layers.push(q); if ('box' in cur) cur.box = unionBox(cur.box, boxOf(layer)); return; }
      const label = layer.path[depth - 1];
      const made: Unit | OwnPart = g.slot ? { ...unitOf(g, label, q), group: true } : { name: label, ...g.to!, layers: [q] };
      if ('box' in made) out.units.push(made); else out.own.push(made);
      open.set(gkey, made);
      return;
    }
    if (mine?.to) { out.own.push({ name: layer.name, ...mine.to, layers: [p] }); return; }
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
  const kind = slotKind(u.key);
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
    swap(list, list[0], { ...fuse(list, name, size), part: eyePartSide(name, 'front') !== null });
  }
  const parts = kind === 'eye' ? u.layers.filter((p) => p.part) : [];
  if (parts.length > 0) {
    const use = parts.some(shown) ? u.layers.filter((p) => shown(p) && (p.part || vague(p))) : parts;
    drop(parts);
    swap([...use, ...parts], use[0], fuse(use, '基本', size));
  }
  if (!guess || (u.folded && !FOLDED.has(kind))) return; // 自分で足したパーツのグループは、足した時と同じ重ね方（assign.ts の ownVariants）で読む
  // 2 枚以上が同時に見えているグループ（武器・帽子なども）は、重ねた物がいつもの見た目。意味のある名前の絵は、替え絵としても残す
  const look = u.layers.filter((p) => shown(p) && (vague(p) || (!FACE_KIND.test(kind) && variantTag(p.layer.name) === null)));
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
  const eyes = c.units.filter((u) => slotKind(u.key) === 'eye');
  const rival = (u: Unit, v: Unit): boolean => v !== u && v.key === u.key && (sideOf(u.key) !== null || overlapRatio(u.box, v.box) >= 0.5);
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

/** size = 形から当てる時の、キャンバスの大きさ（同時に見えている同じ名前の絵を、どれも出したままにする）。 */
interface PlaceCtx { view: RigView; quad: boolean; center: Vec2; occupied: ReadonlySet<string>; size?: Canvas }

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
  // 左右付きの「足」「手」: 同じ側に付け根・先の絵が無ければ脚・腕 1 枚
  for (const u of ambig) {
    const side = u.key.slice(-1);
    const isFoot = u.key.startsWith('foot');
    const mates = isFoot ? ['legUpper', 'legLower', 'foot'] : ['armUpper', 'armLower', 'hand'];
    push(mates.some((m) => taken.has(m + side)) ? u.key : (isFoot ? 'legUpper' : 'armUpper') + side, u);
  }
  const ashi = pending.get('ashi?');
  if (ashi) {
    const hasLeg = ['legUpperL', 'legUpperR', 'legLowerL', 'legLowerR'].some((s) => taken.has(s));
    resolveKey(hasLeg ? 'foot?' : 'legUpper?', ashi);
  }
  const te = pending.get('te?');
  if (te) {
    const hasArm = ['armUpperL', 'armUpperR', 'armLowerL', 'armLowerR'].some((s) => taken.has(s));
    resolveKey(hasArm ? 'hand?' : 'armUpper?', te);
  }
  for (const list of out.values()) list.sort((a, b) => a.first - b.first);
  return out;
}

// ---- まとめ ---------------------------------------------------------------------------------------

/** 小物の付く骨は名前で決まる（ベルト → 腰）。手足・髪・しっぽのグループの中の小物は、そのグループの骨（右手の中の剣 → 右手）。 */
const FOLLOW = /^(arm|hand|leg|foot|hair|tail|animalEar)/;
export const boneGroup = (bone: string): SlotGroup => (/^(arm|hand)/.test(bone) ? 'arm' : /^(leg|foot)/.test(bone) ? 'leg' : bone === 'head' ? 'head' : 'other');

/** 取り込んだレイヤーを読み分ける。source は書き換えない。 */
export function readSource(source: RigSource, t: RigTemplate, o: ReadOptions): ReadResult {
  const c = collect(source, t, o);
  const use = source.layers.filter((l) => !isIgnoredLayer(l));
  // 左右を見分ける真ん中は、体の絵の真ん中（骨に付ける物と、形から当てる時はどこにも入らない物を数えない）
  const out = new Set([...c.own.filter((w) => !w.given).flatMap((w) => w.layers), ...(o.guess ? c.loose.filter((p) => !shown(p) || !isPlainName(givenName(p.layer))) : [])].map((p) => p.layer));
  const bounds = boundsOf(use.filter((l) => !out.has(l))) ?? boundsOf(use);
  const center: Vec2 = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : { x: source.width / 2, y: source.height / 2 };
  for (const u of c.units) if (u.group) tidyGroup(u, o.guess, source, c.loose);
  joinEyes(c, center, source);
  settleSoft(c, center);

  const ctx: PlaceCtx = { view: t.view, quad: t.family === 'quadruped', center, occupied: o.occupied, ...(o.guess ? { size: source } : {}) };
  const placed = placeUnits(c.units.filter((u) => u.layers.length > 0), ctx);
  for (const [slot, list] of placed) for (const u of list) for (const p of u.extras ?? []) {
    c.own.push({ name: p.layer.name, ...p.word!, ...(FOLLOW.test(slot) ? { bone: slotDef(null, slot)!.bone } : {}), layers: [p] });
  }
  for (const u of c.units) if (u.layers.length === 0) for (const p of u.extras ?? []) c.own.push({ name: p.layer.name, ...p.word!, layers: [p] });

  const tips: ReadResult['tips'] = new Map();
  let guessed = 0;
  if (o.guess) {
    // 同じスロットの名前の絵（グループも）が 2 つとも見えている時は、2 つ目からを同じ骨に付けた自分のパーツにする（1 つのスロットには 1 枚しか出ない）。
    // 目・まゆ・口は、表情で入れ替わる物なので 1 枚に重ねる
    for (const [slot, list] of placed) {
      const lead = list.find((u) => u.layers.some(shown)), def = slotDef(null, slot);
      const extra = def ? list.filter((u) => u !== lead && always(u)) : [];
      if (extra.length === 0) continue;
      const merge = FACE_KIND.test(slotKind(slot)) && always(lead!);
      for (const u of extra) {
        if (merge) { joinUnit(lead!, u, source); continue; }
        const face = u.layers.find(shown); // グループの中の、出している絵。重ねた「基本」に入っている元の絵は、替え絵に回す
        c.own.push({ name: u.label, bone: def!.bone, group: def!.group, layers: u.layers.map((p) => (p === face || !shown(p) ? p : { ...p, layer: { ...p.layer, hidden: true } })) });
      }
      placed.set(slot, list.filter((u) => !extra.includes(u)));
    }
    // 「頭」が無く、「顔」が頭の形の 1 枚（ほおの赤みだけの絵でない）なら、それが頭
    const face = placed.get('face');
    const skin = face && !placed.has('head') ? face.flatMap((u) => u.layers).find(shown) : undefined;
    if (skin && fullness(skin.layer) >= 0.45) { placed.delete('face'); placed.set('head', face!); }

    const canvas: Rect = { x: 0, y: 0, w: source.width, h: source.height };
    const nameless = new Map(o.shapes === false ? [] : c.loose.filter((p) => isGuessTarget(p.layer, canvas)).map((p) => [p.index, p]));
    const known = new Map([...placed].flatMap(([slot, list]): [string, RigSourceLayer][] => { const p = list.flatMap((u) => u.layers).find(shown); return p ? [[slot, p.layer]] : []; }));
    const box = boundsOf([...[...known].filter(([slot]) => !/^(item|cape|tail)/.test(slot)).map(([, l]) => l), ...[...nameless.values()].map((p) => p.layer)]);
    const hits = box && nameless.size > 0 ? guessSlots(source.layers, t, new Set([...placed.keys(), ...o.occupied]), box, known).filter((h) => nameless.has(h.index)) : [];
    const units: Unit[] = [];
    for (const h of hits) {
      const p = nameless.get(h.index)!, name = givenName(p.layer);
      if (!h.slot) { c.own.push({ name, bone: h.bone, group: boneGroup(h.bone), layers: [p], guessed: true }); continue; }
      units.push({ key: h.slot, label: name, layers: [p], box: boxOf(p.layer), first: p.index });
      if (h.tip) tips.set(h.slot, h.tip);
      guessed++;
    }
    const gone = new Set(hits.map((h) => nameless.get(h.index)));
    c.loose = c.loose.filter((p) => !gone.has(p));
    for (const [slot, list] of placeUnits(units, { ...ctx, occupied: new Set([...o.occupied, ...placed.keys()]) })) placed.set(slot, list);
  }
  c.own.sort((a, b) => a.layers[0].index - b.layers[0].index);
  return { placed, own: c.own, loose: c.loose, ignored: c.ignored, guessed, tips };
}
