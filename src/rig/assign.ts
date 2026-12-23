// 取り込んだ絵（RigSource）をスロットへ割り当てる: 名前の辞書・グループ = バリエーション・左右なしの名前を位置で分ける・08 の種類。
// 契約: docs/assetmaker/p9-contract.md §3「名前の読み方」「buildCharacter」「addVariants」。
import { allSlots, completeJoints, isAnimal } from './family.ts';
import { addCustomSlot, cleanName } from './character.ts';
import { TAIL_BONES, fitGlobal, fitJoints } from './fit.ts';
import { fillHidden } from './fill.ts';
import { zFromOrder } from './keep-order.ts';
import { cropOversize, scaleLayerImage } from './layer-image.ts';
import { splitLimbs } from './split.ts';
import { arrangeSeeThrough } from '../see-through/arrange.ts';
import { isSeeThrough } from '../see-through/names.ts';
import { ANIMAL_SLOT_IDS, HUMANOID_SLOTS, RIG_MAX_SLOTS, RIG_MAX_VARIANTS, RIG_NAME_MAX } from './types.ts';
import type { RigSourceX } from './source.ts';
import type {
  Attachment, BuildOptions, Rect, RigCharacter, RigSource, RigSourceLayer, RigTemplate, RigView, SlotContent, SlotDef, Vec2,
} from './types.ts';

// ---- 名前 ---------------------------------------------------------------------------------------

/** 全角半角（NFKC）・大小・空白と記号をそろえる。語の切れ目は 1 個の空白にする。`/` と `#` は残す。 */
export function normalizeName(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/(?![/#])[\s\p{P}\p{S}]+/gu, ' ').trim();
}

const IGNORED_PREFIXES = ['ガイド', 'guide', 'メモ', 'memo'];
/** ガイド・guide・メモ・memo・# 始まり。 */
export function isIgnoredName(name: string): boolean {
  const raw = name.normalize('NFKC').trim().toLowerCase();
  if (raw.startsWith('#')) return true;
  const n = normalizeName(name).replace(/ /g, '');
  return IGNORED_PREFIXES.some((p) => n.startsWith(p));
}

/** 名前の辞書。値の末尾の `?` は左右の対（左右が決まっていない）。`ashi?` は「足」（すね・太ももがあるかで変わる）。 */
const BASE = new Map<string, string>();
function def(key: string, ...names: string[]): void { for (const n of names) BASE.set(n, key); }
def('head', '頭', 'head');
def('face', '顔', 'face');
def('eye?', '目', 'eye', 'eyes');
def('brow?', '眉', '眉毛', 'brow', 'eyebrow');
def('mouth', '口', 'mouth');
def('nose', '鼻', 'nose');
def('ear?', '耳', '人の耳', 'ear');
def('hairFront', '前髪', 'hairfront', 'bangs', 'fringe');
def('hairBack', '後ろ髪', '後髪', '後ろがみ', 'hairback');
def('hairSide?', '横髪', 'もみあげ', 'サイドヘア', 'hairside');
def('neck', '首', 'neck');
def('body', '胴', '胴体', '体', '上半身', 'body', 'torso');
def('hips', '腰', '下半身', 'hips', 'hip', 'waist');
def('skirt', 'スカート', 'skirt');
def('armUpper?', '上腕', '二の腕', '腕', 'armupper', 'upperarm', 'arm');
def('armLower?', '前腕', 'armlower', 'forearm', 'lowerarm');
def('hand?', 'hand');
def('te?', '手');
def('legUpper?', '太もも', 'もも', '太腿', '腿', '大腿', '脚', 'legupper', 'upperleg', 'thigh', 'leg');
def('legLower?', 'すね', 'ふくらはぎ', '脛', 'leglower', 'lowerleg', 'shin', 'calf');
def('foot?', '足先', '足首', '靴', 'foot');
def('ashi?', '足');
def('tail', 'しっぽ', '尻尾', 'しっぽの根元', 'しっぽ根元', 'tail');
def('tailMid', 'しっぽの中', 'しっぽ中', 'しっぽの真ん中', '尻尾の中', '尻尾中', 'tailmid', 'midtail');
def('tailTip', 'しっぽの先', 'しっぽ先', '尻尾の先', '尻尾先', 'tailtip', 'tipoftail');
def('muzzle', 'マズル', '口先', '鼻先', 'muzzle', 'snout');
def('jaw', '下あご', 'あご', '顎', '下顎', 'jaw', 'lowerjaw');
def('animalEar?', '動物の耳', '獣耳', 'けも耳', 'ケモ耳', 'けもの耳', 'ケモノ耳', '猫耳', 'ネコ耳', '犬耳', 'うさ耳', '獣の耳', 'animalear');
def('hairBack', 'たてがみ', 'mane');
// 四足の脚。前 = 腕の骨・後ろ = 脚の骨
def('armUpper?', '前脚', '前あし', '前脚上', '前脚の上', '前もも', 'frontleg', 'foreleg', 'frontlegupper', 'frontupperleg');
def('armLower?', '前脚下', '前脚の下', '前すね', 'frontleglower', 'frontlowerleg');
def('hand?', '前足先', '前足首', 'frontpaw', 'forepaw', 'frontfoot');
def('te?', '前足');
def('legUpper?', '後ろ脚', '後脚', '後ろあし', '後ろ脚上', '後ろ脚の上', '後脚上', '後ろもも', 'hindleg', 'backleg', 'rearleg', 'hindlegupper', 'hindupperleg');
def('legLower?', '後ろ脚下', '後ろ脚の下', '後脚下', '後ろすね', 'hindleglower', 'hindlowerleg');
def('foot?', '後ろ足先', '後足先', '後ろ足首', 'hindpaw', 'backpaw', 'rearpaw', 'hindfoot');
def('ashi?', '後ろ足', '後足');
def('cape', 'マント', 'cape');
def('item?', '前足の持ち物', '持ち物', '武器', 'item', 'weapon');
def('headAcc', '頭の飾り', '帽子', 'headacc', 'hat');
def('bodyAcc', '体の飾り', '首飾り', 'bodyacc');

type Side = 'L' | 'R';

/** 名前から左右の印を取り除く。 */
function stripSide(n: string, view: RigView = 'front'): { rest: string; side: Side | null } {
  let side: Side | null = null;
  let s = n;
  const take = (word: string, v: Side): void => { if (s.includes(word)) { side ??= v; s = s.split(word).join(' '); } };
  // 横向きは L = 奥。斜め（右を向く）は L = 画面の左 = 手前
  const near: Side = view === 'quarter' ? 'L' : 'R'; const far: Side = near === 'L' ? 'R' : 'L';
  take('手前', near);
  take('奥', far);
  take('左', 'L');
  take('右', 'R');
  const tokens = s.split(' ').filter(Boolean);
  const kept: string[] = [];
  for (const t of tokens) {
    if (t === 'l' || t === 'left') { side ??= 'L'; continue; }
    if (t === 'far') { side ??= far; continue; }
    if (t === 'near') { side ??= near; continue; }
    if (t === 'r' || t === 'right') { side ??= 'R'; continue; }
    kept.push(t);
  }
  let rest = kept.join('');
  if (side) rest = rest.replace(/^の+|の+$/g, '');
  return { rest, side };
}

function pairId(key: string, side: Side): string { return key.slice(0, -1) + side; }

/**
 * レイヤー名・グループ名からスロットを読む。`名前/バリエーション` の後ろは variant。
 * 左右が決まらない対の名前は slot に `eye?` のような形を返す（`buildCharacter` が位置で決める）。「足」は `ashi?`。読めなければ null。
 */
export function matchSlotName(name: string, view: RigView): { slot: string; variant: string | null } | null {
  const parts = name.normalize('NFKC').split('/');
  const head = parts[0] ?? '';
  const variantRaw = parts.slice(1).join('/').trim();
  const variant = variantRaw ? variantRaw : null;
  const n = normalizeName(head);
  if (!n) return null;
  const { rest, side } = stripSide(n, view);
  let key = BASE.get(rest);
  let sd: Side | null = side;
  if (!key && !side) {
    // eyeL・armUpperR のような詰めた書き方
    const last = rest.slice(-1);
    if ((last === 'l' || last === 'r') && BASE.has(rest.slice(0, -1))) { key = BASE.get(rest.slice(0, -1)); sd = last === 'l' ? 'L' : 'R'; }
  }
  if (!key) return null;
  if (!key.endsWith('?')) return { slot: key, variant };
  if (key === 'ashi?') return { slot: sd ? pairId('foot?', sd) : 'ashi?', variant };
  if (key === 'te?') return { slot: sd ? pairId('hand?', sd) : 'te?', variant };
  return { slot: sd ? pairId(key, sd) : key, variant };
}

// ---- 割り当ての下ごしらえ -------------------------------------------------------------------------

interface Placed { index: number; layer: RigSourceLayer; variant: string | null }
/** ambig = 「足」「手」だけの名前（左右付き）。同じ側に太もも・すね・足先（腕・前腕・手）が無ければ脚（腕）1 枚とみなす。 */
interface Unit { key: string; layers: Placed[]; box: Rect; first: number; ambig?: boolean }

const AMBIG: ReadonlySet<string> = new Set(['足', '手', '前足', '後ろ足', '後足']);
/** 名前の中身が「足」「手」だけか（左右の印を除いて）。 */
function isAmbigName(name: string): boolean {
  const rest = stripSide(normalizeName(name.normalize('NFKC').split('/')[0] ?? '')).rest;
  return AMBIG.has(rest);
}

/** 取り込みの入口で名前を整える（キャラクターの編集と同じ決まり。character.ts の物を使う）。 */
export { cleanName };

const boxOf = (l: RigSourceLayer): Rect => ({ x: l.x, y: l.y, w: l.image.width, h: l.image.height });
function unionBox(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
function overlapRatio(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}

/** 08 の種類 → スロット（対なら `eye?`）。 */
function kindKey(kind: RigSourceLayer['kind']): string | null {
  if (!kind) return null;
  const s = HUMANOID_SLOTS.find((d) => d.kinds?.includes(kind));
  if (!s) return null;
  return s.side ? s.id.slice(0, -1) + '?' : s.id;
}

interface Collected { units: Unit[]; loose: Placed[]; ignored: number }

/** 動物の素体での読み替え: 「耳」は動物の耳。四足で前後の書いていない「脚」「足」は、体の前（右）半分なら前脚。 */
function animalSlot(slot: string, name: string, t: Pick<RigTemplate, 'family' | 'anatomy'>, x: number, midX: number): string {
  if (!isAnimal(t)) return slot;
  if (/^ear[LR?]$/.test(slot) && !name.includes('人')) return 'animalEar' + slot.slice(3);
  if (t.family !== 'quadruped' || x <= midX || /後|hind|back|rear/i.test(name.normalize('NFKC'))) return slot;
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
  const use = source.layers.filter((l) => !isIgnoredName(l.name) && !l.path.some(isIgnoredName));
  const nameOf = (l: RigSourceLayer): { slot: string } | null => [...l.path].reverse().concat(l.name).map((n) => matchSlotName(n, view)).find(Boolean) ?? null;
  const body = boundsOf(use.filter((l) => nameOf(l)?.slot === 'body')) ?? boundsOf(use.filter((l) => { const s = nameOf(l)?.slot; return !!s && !/^(tail|item|bodyAcc|headAcc|cape)/.test(s); }));
  const width = body?.w ?? source.width;
  const xs = use.filter((l) => [l.name, ...l.path].some((n) => plainLeg(n, view))).map((l) => l.x + l.image.width / 2).sort((a, b) => a - b);
  let gap = 0, mid = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; mid = (xs[i] + xs[i - 1]) / 2; }
  if (gap > width * 0.3) return mid;
  return body ? body.x + body.w / 2 : source.width / 2;
}

/** split = 四足の前後の境（分かっているとき。替え絵だけの PSD からは決められないので、今の関節から渡す）。 */
function collect(source: RigSource, t: RigTemplate, custom: ReadonlyMap<string, string>, split?: number): Collected {
  const view = t.view;
  const midX = split ?? (t.family === 'quadruped' ? quadMidX(source, view) : 0);
  const animal = isAnimal(t);
  const units: Unit[] = [];
  const loose: Placed[] = [];
  let ignored = 0;
  const resolve = (name: string, layer: RigSourceLayer): { slot: string; variant: string | null } | null => {
    // 自分で足したパーツの名前が先（後から増えた読み名に取られないように）
    const own = custom.get(normalizeName(name));
    if (own) return { slot: own, variant: null };
    const m = matchSlotName(name, view);
    // 人の素体で、パーツの種類（08）が分かっている絵は、動物の部分の名前より種類を信じる
    if (m && !animal && layer.kind && ANIMAL_SLOT_IDS.has(m.slot.replace('?', 'L')) && kindKey(layer.kind)) return null;
    if (m) return { ...m, slot: animalSlot(m.slot, name, t, layer.x + layer.image.width / 2, midX) };
    return null;
  };
  let lastG: string | null = null;
  let lastUnit: Unit | null = null;
  source.layers.forEach((layer, index) => {
    if (isIgnoredName(layer.name) || layer.path.some(isIgnoredName)) { ignored++; lastG = null; return; }
    let gHit: { slot: string; gkey: string; ambig: boolean } | null = null;
    for (let d = layer.path.length - 1; d >= 0; d--) {
      const m = resolve(layer.path[d], layer);
      if (m) { gHit = { slot: m.slot, gkey: layer.path.slice(0, d + 1).join('\u0000'), ambig: /^(foot|hand)[LR]$/.test(m.slot) && isAmbigName(layer.path[d]) }; break; }
    }
    if (gHit) {
      const p: Placed = { index, layer, variant: layer.name.trim() || null };
      if (lastG === gHit.gkey && lastUnit) { lastUnit.layers.push(p); lastUnit.box = unionBox(lastUnit.box, boxOf(layer)); }
      else { lastUnit = { key: gHit.slot, layers: [p], box: boxOf(layer), first: index, ambig: gHit.ambig }; units.push(lastUnit); }
      lastG = gHit.gkey;
      return;
    }
    lastG = null;
    const m = resolve(layer.name, layer);
    const kk = layer.attach ? null : kindKey(layer.kind); // 付ける骨が決まっている物は、種類では読まない
    const key = m?.slot ?? (kk ? animalSlot(kk, '', t, layer.x + layer.image.width / 2, midX) : null);
    if (!key) { loose.push({ index, layer, variant: null }); return; }
    units.push({ key, layers: [{ index, layer, variant: m?.variant ?? null }], box: boxOf(layer), first: index, ambig: !!m && /^(foot|hand)[LR]$/.test(key) && isAmbigName(layer.name) });
  });
  return { units, loose, ignored };
}

interface PlaceCtx { view: RigView; quad: boolean; center: Vec2; occupied: ReadonlySet<string> }

/** 左右が決まっていない物を位置で決め、スロット → 単位の並びにする。 */
function placeUnits(units: Unit[], ctx: PlaceCtx): Map<string, Unit[]> {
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
  const resolveKey = (key: string, list: Unit[]): void => {
    // 絵が重なる単位は同じ場所の替え絵とみなす
    const merged: Unit[] = [];
    for (const u of list) {
      // 四足の横向きは、手前と奥の脚がほとんど重なる。両方見えている絵なら別の脚とみなす
      const shown = (x: Unit): boolean => x.layers.some((p) => !p.layer.hidden);
      const hit = merged.find((m) => overlapRatio(m.box, u.box) >= 0.5 && !(ctx.quad && shown(m) && shown(u)));
      if (hit) { hit.layers.push(...u.layers); hit.box = unionBox(hit.box, u.box); hit.first = Math.min(hit.first, u.first); }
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
      else push(bySide(u), u);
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

function boundsOf(layers: readonly RigSourceLayer[]): Rect | null {
  let r: Rect | null = null;
  for (const l of layers) r = r ? unionBox(r, boxOf(l)) : boxOf(l);
  return r;
}

function uniqueName(base: string, used: Set<string>): string {
  const b = cleanName(base) || '基本';
  let n = b;
  if (used.has(n)) {
    let i = 2;
    const cand = (k: number): string => { const suf = ` ${k}`; return b.slice(0, RIG_NAME_MAX - suf.length).trimEnd() + suf; };
    while (used.has(cand(i))) i++;
    n = cand(i);
  }
  used.add(n);
  return n;
}

// ---- buildCharacter ---------------------------------------------------------------------------

/** See-through の PSD なら、骨のスロットの名前へ組み替える（docs/assetmaker/autosplit-contract.md §2）。 */
function arranged(source: RigSource, t: RigTemplate): { source: RigSource; notes: string[] } {
  return isSeeThrough(source) ? arrangeSeeThrough(source, { view: t.view }) : { source, notes: [] };
}

export function buildCharacter(given: RigSource, t: RigTemplate, o: BuildOptions): { character: RigCharacter; notes: string[] } {
  const { source, notes: before } = arranged(given, t);
  const { units, loose: looseIn, ignored } = collect(source, t, new Map());
  const active = source.layers.filter((l) => !isIgnoredName(l.name) && !l.path.some(isIgnoredName));
  const bounds = boundsOf(active);
  const center: Vec2 = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : { x: source.width / 2, y: source.height / 2 };
  const placed = placeUnits(units, { view: t.view, quad: t.family === 'quadruped', center, occupied: new Set() });

  // id は上から順に、読み飛ばさなかった絵へ振る
  const ids = new Map<number, string>();
  let next = 1;
  source.layers.forEach((l, i) => { if (!isIgnoredName(l.name) && !l.path.some(isIgnoredName)) ids.set(i, 'a' + next++); });
  const att = (p: Placed, name: string): Attachment => ({ id: ids.get(p.index)!, name, image: p.layer.image, x: p.layer.x, y: p.layer.y });

  const slots: Record<string, SlotContent> = {};
  const free = looseIn.filter((p) => p.layer.attach); // 眼鏡・羽など: 下で自由なパーツにする
  const loose: Attachment[] = looseIn.filter((p) => !p.layer.attach).map((p) => att(p, cleanName(p.layer.name) || '無題'));
  const orderOf = new Map<string, number>(); // スロット → 元の並び（keepOrder）
  let assigned = 0;
  const known = new Set(allSlots(null).map((s) => s.id));
  for (const [slotId, list] of placed) {
    if (!known.has(slotId) || Object.keys(slots).length >= RIG_MAX_SLOTS) {
      for (const u of list) for (const p of u.layers) loose.push(att(p, cleanName(p.layer.name) || '無題'));
      continue;
    }
    const variants: Attachment[] = [];
    const flags: boolean[] = [];
    const used = new Set<string>();
    for (const u of list) {
      for (const p of u.layers) {
        if (variants.length >= RIG_MAX_VARIANTS) { loose.push(att(p, cleanName(p.layer.name) || '無題')); continue; }
        const base = p.variant ?? (variants.length === 0 ? '基本' : p.layer.name);
        variants.push(att(p, uniqueName(base, used)));
        flags.push(p.layer.hidden);
        assigned++;
      }
    }
    if (variants.length === 0) continue;
    const firstVisible = flags.findIndex((h) => !h);
    slots[slotId] = { variants, active: firstVisible >= 0 ? firstVisible : 0 };
    const placedLayers = list.flatMap((u) => u.layers);
    orderOf.set(slotId, Math.min(...(firstVisible >= 0 ? placedLayers.filter((p) => !p.layer.hidden) : placedLayers).map((p) => p.index)));
  }
  loose.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

  const ratio = t.width > 0 ? source.width / t.width : 1;
  const tJoints: Record<string, Vec2> = {};
  for (const [b, p] of Object.entries(completeJoints(t.joints))) tJoints[b] = { x: p.x * ratio, y: p.y * ratio };
  let c: RigCharacter = {
    version: 1,
    name: cleanName(source.name) || '無題',
    family: t.family,
    templateId: t.id,
    view: t.view,
    width: source.width,
    height: source.height,
    joints: tJoints,
    slots,
    customSlots: [],
    z: {},
    skins: [],
    loose,
    poseMatch: 1,
    nextId: next,
  };
  for (const p of free) {
    const name = cleanName(p.layer.name) || '無題';
    const r = Object.keys(c.slots).length < RIG_MAX_SLOTS ? addCustomSlot(c, name, p.layer.attach!.bone) : { character: c, slotId: '' };
    if (!r.slotId) { c = { ...c, loose: [...c.loose, att(p, name)] }; continue; }
    const customSlots = r.character.customSlots.map((s) => (s.id === r.slotId ? { ...s, group: p.layer.attach!.group } : s));
    c = { ...r.character, customSlots, slots: { ...r.character.slots, [r.slotId]: { variants: [att(p, '基本')], active: p.layer.hidden ? -1 : 0 } } };
    orderOf.set(r.slotId, p.index);
    assigned++;
  }
  let useFit = o.joints === 'fit';
  if (o.joints === 'auto') {
    const a = source.width / Math.max(1, source.height);
    const b = t.width / Math.max(1, t.height);
    useFit = Math.abs(a / b - 1) > 0.01;
  }
  if (useFit && bounds) {
    // 動物の素体は、しっぽの絵を大きさ合わせに数えない（templateBox と同じ）
    const tails = new Set([...placed].filter(([k]) => TAIL_BONES.has(k)).flatMap(([, l]) => l.flatMap((u) => u.layers.map((p) => p.layer))));
    const core = isAnimal(t) ? boundsOf(active.filter((l) => !tails.has(l))) ?? bounds : bounds;
    c = { ...c, joints: fitGlobal(t, core) };
    c = { ...c, joints: fitJoints(c, t) };
  }
  const notes: string[] = [...before];
  if (assigned > 0) notes.push(`${assigned} 枚を割り当て`);
  if (c.loose.length > 0) notes.push(`未割り当て ${c.loose.length}`);
  if (o.splitLimbs) {
    const r = splitLimbs(c, t);
    c = r.character;
    if (r.count > 0) notes.push(`${r.count} か所で分けました`);
  }
  if (source.keepOrder) {
    for (const [up, low] of [['armUpper', 'armLower'], ['legUpper', 'legLower']]) for (const s of ['L', 'R']) {
      const n = orderOf.get(up + s);
      if (n !== undefined && !orderOf.has(low + s)) orderOf.set(low + s, n); // ひじ・ひざで分けた先
    }
    c = { ...c, z: zFromOrder(c, t, orderOf) };
  }
  if (o.fillHidden && !source.keepOrder) { // 分けた絵は、隠れた所も描いてある
    const r = fillHidden(c, t);
    c = r.character;
    if (r.filled > 0) notes.push(`${r.filled} か所を埋めました`);
  }
  const skipped = source.skipped + ignored;
  if (skipped > 0) notes.push(`${skipped} 枚を読み飛ばしました`);
  const nn = (source as RigSourceX).nonNormalBlend ?? 0;
  if (nn > 0) notes.push(`合成モードが通常でないレイヤーが ${nn} 枚ありました（通常として取り込みます）`);
  return { character: c, notes };
}

// ---- addVariants ------------------------------------------------------------------------------

/** 別の PSD の絵を、名前の合うスロットへバリエーションとして足す。 */
export function addVariants(c: RigCharacter, t: RigTemplate, given: RigSource, label: string): { character: RigCharacter; added: number; notes: string[] } {
  const { source, notes: before } = arranged(given, t);
  const defs: SlotDef[] = allSlots(c);
  const custom = new Map<string, string>();
  for (const s of c.customSlots) custom.set(normalizeName(s.name), s.id);
  // 四足の前後の境は、今のキャラクターの前脚と後ろ脚の付け根の真ん中（取り込む PSD の大きさに直す）
  const J = c.joints; const legs = [J.armUpperL, J.armUpperR, J.legUpperL, J.legUpperR];
  const split = t.family === 'quadruped' && legs.every(Boolean) && c.width > 0 ? (legs.reduce((n, p) => n + p.x, 0) / 4) * (source.width / c.width) : undefined;
  const { units, loose, ignored } = collect(source, t, custom, split);
  const act = source.layers.filter((l) => !isIgnoredName(l.name) && !l.path.some(isIgnoredName));
  const bounds = boundsOf(act);
  const center: Vec2 = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : { x: source.width / 2, y: source.height / 2 };
  const occupied = new Set(Object.entries(c.slots).filter(([, v]) => v.variants.length > 0).map(([k]) => k));
  const placed = placeUnits(units, { view: t.view, quad: t.family === 'quadruped', center, occupied });
  const f = source.width > 0 ? c.width / source.width : 1;
  const ok = new Set(defs.map((s) => s.id));

  const slots: Record<string, SlotContent> = { ...c.slots };
  let nextId = c.nextId;
  let added = 0;
  let overLimit = 0;
  let unmatched = loose.length;
  for (const [slotId, list] of placed) {
    if (!ok.has(slotId)) { for (const u of list) unmatched += u.layers.length; continue; }
    const cur = slots[slotId] ?? { variants: [], active: -1 };
    const variants = [...cur.variants];
    const used = new Set(variants.map((v) => v.name));
    for (const u of list) {
      for (const p of u.layers) {
        if (variants.length >= RIG_MAX_VARIANTS) { overLimit++; continue; }
        const big = scaleLayerImage(p.layer.image, p.layer.x, p.layer.y, f);
        const sc = cropOversize(big.image, big.x, big.y, c.width, c.height); // 拡大で長辺 4096 を超えることがある
        if (!sc) continue;
        variants.push({ id: 'a' + nextId++, name: uniqueName(p.variant ?? label, used), image: sc.image, x: sc.x, y: sc.y });
        added++;
      }
    }
    if (variants.length !== cur.variants.length) slots[slotId] = { variants, active: cur.active === -1 && cur.variants.length === 0 ? 0 : cur.active };
  }
  const notes: string[] = [...before];
  if (added > 0) notes.push(`${added} 枚をバリエーションに足しました`);
  if (unmatched > 0) notes.push(`${unmatched} 枚は名前が合いませんでした`);
  if (overLimit > 0) notes.push(`${overLimit} 枚は上限のため足せませんでした`);
  if (ignored > 0) notes.push(`${ignored} 枚を読み飛ばしました`);
  const nn = (source as RigSourceX).nonNormalBlend ?? 0;
  if (nn > 0) notes.push(`合成モードが通常でないレイヤーが ${nn} 枚ありました（通常として取り込みます）`);
  if (added === 0) return { character: c, added: 0, notes };
  return { character: { ...c, slots, nextId }, added, notes };
}
