// 取り込んだレイヤーの名前を読む: スロットの辞書・左右の印・骨に付く物・目の部品・線や塗りだけの名前。
// 契約: docs/assetmaker/p9-contract.md §3「名前の読み方」・pro-contract.md §6.2。DOM も外の部品も使わない。
import type { RigView, SlotGroup } from './types.ts';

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

/** ゆずる名前: スロットに入るが、本来の名前の絵が同じスロットに在れば、骨に付けた自分のパーツになる（1 つのスロットには 1 枚しか出ないため）。 */
export interface SoftName { bone: string; group: SlotGroup }
const SOFT = new Map<string, SoftName>();
function soft(key: string, to: SoftName, ...names: string[]): void { def(key, ...names); for (const n of names) SOFT.set(n, to); }
soft('hairFront', { bone: 'head', group: 'hair' }, '髪', '頭髪', '頭の髪', 'hair');
soft('headAcc', { bone: 'head', group: 'head' }, '額当て', 'ひたいあて', '額あて', '鉢巻', '鉢巻き', 'はちまき', 'バンダナ', 'カチューシャ', 'headband', 'bandana');
soft('hips', { bone: 'hip', group: 'body' }, 'ズボン', 'パンツ', 'ボトムス', 'pants', 'trousers');
soft('armUpper?', { bone: 'armUpper?', group: 'arm' }, '肩', 'shoulder');

type Side = 'L' | 'R';

/** 名前から左右の印を取り除く。「両目」「左右の目」は、左右の決まっていない「目」と読む。 */
function stripSide(n: string, view: RigView = 'front'): { rest: string; side: Side | null } {
  let side: Side | null = null;
  let s = n.replace(/^(?:両方|両|左右|both )の?/, '');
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

/** `eye?` と側 → `eyeL`。 */
export function pairId(key: string, side: 'L' | 'R'): string { return key.slice(0, -1) + side; }

/** 名前（`/` の前）の中身と側。 */
function readHead(name: string, view: RigView): { rest: string; side: Side | null } {
  return stripSide(normalizeName(name.normalize('NFKC').split('/')[0] ?? ''), view);
}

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

const AMBIG: ReadonlySet<string> = new Set(['足', '手', '前足', '後ろ足', '後足']);
/** 名前の中身が「足」「手」だけか（左右の印を除いて）。 */
export function isAmbigName(name: string): boolean { return AMBIG.has(readHead(name, 'front').rest); }

/** スロットの種類（左右の印と `?` を外した形。「足」「手」は foot・hand と同じ種類）。 */
export function slotKind(slot: string): string {
  if (slot === 'ashi?') return 'foot';
  if (slot === 'te?') return 'hand';
  return slot.replace(/(?<=[a-z])[LR?]$/, '');
}

/** ゆずる名前（髪・肩・額当て・ズボンなど）か。付ける骨の `?` は、その絵の側に合わせて呼ぶ側が決める。 */
export function softName(name: string): SoftName | null { return SOFT.get(readHead(name, 'front').rest) ?? null; }
/** 腕ぜんたいを指す名前（「腕」「arm」）か。同じ側に「肩」があれば、前腕と読む。 */
export function isWholeArmName(name: string): boolean { return ['腕', 'arm'].includes(readHead(name, 'front').rest); }
const LIMB: ReadonlySet<string> = new Set([...AMBIG, '腕', 'arm', '肩', 'shoulder', '脚', 'leg', '前脚', '前あし', 'frontleg', 'foreleg', '後ろ脚', '後脚', '後ろあし', 'hindleg', 'backleg', 'rearleg']);
/** 描き分け方しだいで、付け根とも先とも全体とも読める手足の名前（「腕」「脚」「肩」「手」「足」）か。 */
export function isLimbName(name: string): boolean { return LIMB.has(readHead(name, 'front').rest); }

// ---- 名前の芯（後ろの番号・コピーを外す）----------------------------------------------------------

/** 名前の芯: 全角半角・大小をそろえ、後ろの番号と「のコピー」「copy」を外す。「レイヤー 3 のコピー 2」→「レイヤー」。 */
export function nameStem(name: string): string {
  let s = normalizeName(name);
  for (;;) {
    const t = s.replace(/\s*(?:の?コピー|copy|\d+)$/, '').trim();
    if (t === s) return s;
    s = t;
  }
}
/** 左右の印も外した芯（空白なし）。 */
const coreName = (name: string): string => nameStem(stripSide(nameStem(name.normalize('NFKC').split('/')[0] ?? '')).rest).replace(/ /g, '');

// ---- 付ける骨が名前で分かる物 -------------------------------------------------------------------

export interface AttachTo { bone: string; group: SlotGroup }
const ATTACH = new Map<string, AttachTo>();
function attach(bone: string, group: SlotGroup, ...names: string[]): void { for (const n of names) ATTACH.set(n, { bone, group }); }
attach('head', 'face', '眼鏡', 'メガネ', 'めがね', 'ゴーグル', '頬', 'ほほ', 'ほっぺ', 'チーク', 'ほくろ', 'ホクロ', 'そばかす', '傷', 'ひげ', 'ヒゲ', '髭', '涙', '汗',
  'glasses', 'eyeglasses', 'goggles', 'cheek', 'cheeks', 'blush', 'mole', 'freckles', 'scar', 'beard', 'mustache', 'tear', 'tears', 'sweat');
attach('head', 'head', '角', 'ツノ', 'つの', 'horn', 'horns');
attach('head', 'hair', 'リボン', 'アホ毛', 'あほ毛', 'ribbon', 'ahoge');
attach('neck', 'other', 'マフラー', 'スカーフ', '首輪', 'scarf', 'muffler', 'choker');
attach('chest', 'other', 'ネクタイ', '羽', '羽根', '翼', 'リュック', 'necktie', 'tie', 'wing', 'wings', 'backpack');
attach('hip', 'other', 'ベルト', '刀', '剣', '鞘', 'ポーチ', 'belt', 'sword', 'katana', 'sheath', 'scabbard', 'pouch');
/** 標準のスロットは無いが、付ける骨が名前で分かる物（眼鏡 → 頭・マフラー → 首・刀 → 腰）。左右の印と番号は外して読む。 */
export function attachOf(name: string): AttachTo | null { return ATTACH.get(coreName(name)) ?? null; }

// ---- 目の部品・線と塗り・背景 ---------------------------------------------------------------------

const EYE_PARTS: ReadonlySet<string> = new Set(['白目', '黒目', '瞳', '虹彩', '瞳孔', 'まつ毛', 'まつげ', '睫毛', 'アイライン', '二重', '目のハイライト', '瞳のハイライト',
  'eyewhite', 'iris', 'irides', 'pupil', 'eyelash', 'eyelashes', 'eyeline', 'eyeliner', 'eyehighlight']);
/** 目の部品（白目・黒目・まつ毛など）なら、その側（分からなければ '?'）。目の部品でなければ null。 */
export function eyePartSide(name: string, view: RigView): Side | '?' | null {
  const core = coreName(name);
  if (!EYE_PARTS.has(core) && !EYE_PARTS.has(core.replace(/^[上下]の?|の?[上下]$/g, ''))) return null;
  return stripSide(nameStem(name.normalize('NFKC').split('/')[0] ?? ''), view).side ?? '?';
}

const ROLES: ReadonlySet<string> = new Set(['線', '線画', '主線', '塗り', '下塗り', 'ベース', '影', '陰', 'ハイライト', '光',
  'line', 'lines', 'lineart', 'color', 'colour', 'fill', 'base', 'shadow', 'shadows', 'shade', 'highlight', 'highlights', 'light', 'multiply']);
/** 役割だけの名前（線画・塗り・影・ハイライトなど）か。どのパーツの物かは、入っているグループの名前で決まる。 */
export function isRoleName(name: string): boolean {
  const s = nameStem(name);
  return s !== '' && (ROLES.has(s.replace(/ /g, '')) || s.split(' ').every((w) => ROLES.has(nameStem(w))));
}

const PAPERS: ReadonlySet<string> = new Set(['背景', 'background', 'bg', '用紙', '紙', 'paper']);
/** 背景の紙の名前か（中身が 1 色で画面を覆っていれば読み飛ばす。psd-read.ts）。 */
export function isPaperName(name: string): boolean { return PAPERS.has(nameStem(name)); }
