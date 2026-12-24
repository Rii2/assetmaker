// 取り込んだレイヤーの名前を読む: スロットの辞書・左右の印・骨に付く物・目の部品・線や塗りだけの名前。
// 契約: docs/assetmaker/p9-contract.md §3「名前の読み方」・pro-contract.md §6.2・§6.4。DOM も外の部品も使わない。
import { mouthName, variantTag } from './family.ts';
import type { RigView, SlotGroup } from './types.ts';

/** 名前 → 読んだ結果 を覚える（素体 11 種・読み方 4 通りと見比べる間に、同じ名前を何度も読むため）。数が増えすぎたら忘れて覚え直す。 */
function remember<T>(read: (name: string) => T): (name: string) => T {
  const seen = new Map<string, T>();
  return (name) => {
    let v = seen.get(name);
    if (v === undefined) { v = read(name); if (seen.size >= 4096) seen.clear(); seen.set(name, v); }
    return v;
  };
}
/** 全角半角（NFKC）・大小・空白と記号をそろえる。語の切れ目は 1 個の空白にする。`/` と `#` は残す。 */
export function normalizeName(s: string): string { return evenName(s); }
const evenName = remember((s) => s.normalize('NFKC').toLowerCase().replace(/(?![/#])[\s\p{P}\p{S}]+/gu, ' ').trim());

const IGNORED_PREFIXES = ['ガイド', 'guide', 'メモ', 'memo'];
/** ガイド・guide・メモ・memo・# 始まり。 */
export function isIgnoredName(name: string): boolean {
  const raw = name.normalize('NFKC').trim().toLowerCase();
  if (raw.startsWith('#')) return true;
  const n = normalizeName(name).replace(/ /g, '');
  return IGNORED_PREFIXES.some((p) => n.startsWith(p));
}

/** カタカナをひらがなにそろえる。辞書をそのままで引けなかった名前（「ウデ」「マエガミ」）を、もう一度引く時に使う。 */
const hira = (s: string): string => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** 書いてあるとおりに引き、無ければひらがなにそろえて引く。 */
const either = <T>(dict: ReadonlyMap<string, T>, word: string): T | undefined => dict.get(word) ?? dict.get(hira(word));
const listed = (words: ReadonlySet<string>, word: string): boolean => words.has(word) || words.has(hira(word));

/** 名前の辞書。値の末尾の `?` は左右の対（左右が決まっていない）。`ashi?` は「足」（すね・太ももがあるかで変わる）。 */
const BASE = new Map<string, string>();
/** 後から足した言い方（later = 足している間）。見えている絵だけを読む: 見えていない絵は、今までどおり未割り当てのまま。 */
const LATER = new Map<string, true>();
let later = false;
const note = (names: readonly string[]): void => { if (later) for (const n of names) LATER.set(n, true); };
function def(key: string, ...names: string[]): void { for (const n of names) BASE.set(n, key); note(names); }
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
// 描く人それぞれの言い方（かな・別の呼び名・複数形・ローマ字）。体のおおまかな言い方（からだ・口もと など）は、下の「ゆずる言い方」
later = true;
def('eye?', '眼', 'me');
def('brow?', 'まゆ', 'まゆげ', 'まゆ毛', 'マユ', 'マユゲ', '眉げ', 'brows', 'eyebrows', 'mayu', 'mayuge');
def('mouth', 'くち', 'kuchi', 'kuti');
def('ear?', 'みみ', 'ミミ', 'エルフ耳', 'ears', 'elfear', 'elfears', 'mimi');
def('hairFront', '前がみ', 'まえがみ', '髪前', '前髪中', '前髪中央', '前髪真ん中', 'fronthair', 'frontbangs', 'hairf', 'maegami');
def('hairBack', 'うしろ髪', 'うしろがみ', '髪後ろ', '髪後', '襟足', 'えり足', 'バックヘア', 'backhair', 'rearhair', 'hairb', 'ushirogami');
def('hairSide?', 'よこ髪', '横がみ', 'よこがみ', '髪横', 'サイド髪', 'サイドの髪', 'もみ上げ', '揉み上げ', 'sidehair', 'sidelock', 'sidelocks', 'yokogami', 'momiage');
def('neck', 'くび', 'kubi');
def('skirt', 'ミニスカート', 'ロングスカート', 'プリーツスカート', 'フレアスカート', 'スカート前', 'miniskirt', 'skirtfront');
def('armUpper?', 'うで', '腕上', '上うで', 'arms', 'ude');
def('armLower?', '下腕', '腕下', '下うで', '前うで', '肘下', 'ひじ下', 'forearms');
def('hand?', '拳', 'こぶし', 'hands', 'fist', 'fists');
def('te?', 'te');
def('legUpper?', 'ふともも', '太股', 'ふと腿', 'モモ', '脚上', 'thighs', 'legs', 'futomomo', 'momo');
def('legLower?', 'スネ', '脚下', '膝下', 'ひざ下', 'ヒザ下', 'shins', 'calves', 'sune');
def('foot?', 'feet');
def('ashi?', 'あし', 'ashi');
def('armUpper?', 'まえあし', '前肢');
def('legUpper?', 'うしろあし', '後あし', '後肢', '後ろ肢');
def('tail', 'シッポ', '尾', 'shippo');
def('animalEar?', '獣みみ', 'けもみみ', 'ケモミミ', '猫みみ', 'ねこみみ', 'ねこ耳', 'ネコミミ', 'うさみみ', 'ウサ耳', '兎耳', '犬みみ', '狐耳', 'きつね耳', 'animalears', 'catear', 'catears', 'bunnyears', 'foxears');
def('cape', 'ケープ', '外套', 'cloak', 'mantle');
later = false;
/** 短くて、人の名前や別の語とまぎれる名前。左右の印が付いている時だけ読む（「me_L」「左モモ」）。 */
const SIDED: ReadonlySet<string> = new Set(['me', 'te', 'mimi', 'みみ', 'ミミ', 'momo', 'モモ']);

/** ゆずる名前: スロットに入るが、本来の名前の絵が同じスロットに在れば、骨に付けた自分のパーツになる（1 つのスロットには 1 枚しか出ないため）。 */
export interface SoftName { bone: string; group: SlotGroup }
const SOFT = new Map<string, SoftName>();
function soft(key: string, to: SoftName, ...names: string[]): void { def(key, ...names); for (const n of names) SOFT.set(n, to); }
soft('hairFront', { bone: 'head', group: 'hair' }, '髪', '頭髪', '頭の髪', 'hair');
soft('headAcc', { bone: 'head', group: 'head' }, '額当て', 'ひたいあて', '額あて', '鉢巻', '鉢巻き', 'はちまき', 'バンダナ', 'カチューシャ', 'headband', 'bandana');
soft('hips', { bone: 'hip', group: 'body' }, 'ズボン', 'パンツ', 'ボトムス', 'pants', 'trousers');
soft('armUpper?', { bone: 'armUpper?', group: 'arm' }, '肩', 'shoulder');
later = true;
soft('hairFront', { bone: 'head', group: 'hair' }, '髪の毛', 'ヘア', 'ヘアー');
later = false;

type Side = 'L' | 'R';

/** 名前から左右の印を取り除く。「両目」「左右の目」は、左右の決まっていない「目」と読む。words = 印を外した語（rest はつないだ物）。 */
function stripSide(n: string, view: RigView = 'front'): { rest: string; side: Side | null; words: string[] } {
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
  return { rest, side, words: kept };
}
/** 辞書 dict を、左右の印を外した名前で引く。eyeL・armUpperR・ブーツL のような詰めた書き方も読む。カタカナの名前は、そのままで引けなければ、ひらがなにそろえて引く。 */
function lookUp<T>(dict: ReadonlyMap<string, T>, n: string, view: RigView): { hit: T; word: string; side: Side | null } | null {
  const e = lookIn(dict, n, view), even = hira(n);
  if (e || even === n) return e;
  const { rest } = stripSide(n, view);
  return SIDED.has(rest) || SIDED.has(rest.slice(0, -1)) ? null : lookIn(dict, even, view); // 「モモ」は「もも」と違い、左右の印の無い時は読まない
}
function lookIn<T>(dict: ReadonlyMap<string, T>, n: string, view: RigView): { hit: T; word: string; side: Side | null } | null {
  const { rest, side } = stripSide(n, view), hit = dict.get(rest);
  if (hit !== undefined) return side || !SIDED.has(rest) ? { hit, word: rest, side } : null;
  const last = rest.slice(-1), word = rest.slice(0, -1), near = side || SIDED.has(word) || (last !== 'l' && last !== 'r') ? undefined : dict.get(word);
  return near === undefined ? null : { hit: near, word, side: last === 'l' ? 'L' : 'R' };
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
  const n = normalizeName(head), e = n ? lookUp(BASE, n, view) : null;
  if (!e) return null;
  const { hit: key, side: sd } = e;
  if (!key.endsWith('?')) return { slot: key, variant };
  if (key === 'ashi?') return { slot: sd ? pairId('foot?', sd) : 'ashi?', variant };
  if (key === 'te?') return { slot: sd ? pairId('hand?', sd) : 'te?', variant };
  return { slot: sd ? pairId(key, sd) : key, variant };
}

const AMBIG: ReadonlySet<string> = new Set(['足', '手', '前足', '後ろ足', '後足', 'あし', 'ashi', 'te']);
/** 名前の中身が「足」「手」だけか（左右の印を除いて）。 */
export function isAmbigName(name: string): boolean { return listed(AMBIG, readHead(name, 'front').rest); }

/** スロットの種類（左右の印と `?` を外した形。「足」「手」は foot・hand と同じ種類）。 */
export function slotKind(slot: string): string {
  if (slot === 'ashi?') return 'foot';
  if (slot === 'te?') return 'hand';
  return slot.replace(/(?<=[a-z])[LR?]$/, '');
}

/** ゆずる名前（髪・肩・額当て・ズボンなど）か。付ける骨の `?` は、その絵の側に合わせて呼ぶ側が決める。 */
export function softName(name: string): SoftName | null { return either(SOFT, readHead(name, 'front').rest) ?? null; }
/** 腕ぜんたいを指す名前（「腕」「arm」）か。同じ側に「肩」があれば、前腕と読む。 */
export function isWholeArmName(name: string): boolean { return ['腕', 'arm', 'うで', 'arms', 'ude'].includes(hira(readHead(name, 'front').rest)); }
const LIMB: ReadonlySet<string> = new Set([...AMBIG, '腕', 'arm', 'うで', 'arms', 'ude', '肩', 'shoulder', '脚', 'leg', 'legs', '前脚', '前あし', 'まえあし', '前肢', 'frontleg', 'foreleg', '後ろ脚', '後脚', '後ろあし', 'うしろあし', '後あし', '後肢', '後ろ肢', 'hindleg', 'backleg', 'rearleg']);
/** 描き分け方しだいで、付け根とも先とも全体とも読める手足の名前（「腕」「脚」「肩」「手」「足」）か。 */
export function isLimbName(name: string): boolean { return listed(LIMB, readHead(name, 'front').rest); }
/** 手足の名前（肩を除く）の、左右の印を外した言葉。手足の名前でなければ null。 */
export function limbStem(name: string): string | null { const { rest } = readHead(name, 'front'); return isLimbName(name) && softName(name) === null ? hira(rest) : null; }

// ---- 名前の芯（後ろの番号・コピーを外す）----------------------------------------------------------

/** 名前の芯: 全角半角・大小をそろえ、後ろの番号と「のコピー」「copy」を外す。「レイヤー 3 のコピー 2」→「レイヤー」。 */
export function nameStem(name: string): string { return stemOf(name); }
const stemOf = remember((name) => {
  let s = normalizeName(name);
  for (;;) {
    const t = s.replace(/\s*(?:の?コピー|copy|\d+)$/, '').trim();
    if (t === s) return s;
    s = t;
  }
});
/** 左右の印も外した芯（空白なし）。 */
const coreName = (name: string): string => nameStem(stripSide(nameStem(name.normalize('NFKC').split('/')[0] ?? '')).rest).replace(/ /g, '');

// ---- 付ける骨が名前で分かる物 -------------------------------------------------------------------

export interface AttachTo { bone: string; group: SlotGroup }
const ATTACH = new Map<string, AttachTo>();
function attach(bone: string, group: SlotGroup, ...names: string[]): void { for (const n of names) ATTACH.set(n, { bone, group }); note(names); }
attach('head', 'face', '眼鏡', 'メガネ', 'めがね', 'ゴーグル', '頬', 'ほほ', 'ほっぺ', 'チーク', 'ほくろ', 'ホクロ', 'そばかす', '傷', 'ひげ', 'ヒゲ', '髭', '涙', '汗',
  'glasses', 'eyeglasses', 'goggles', 'cheek', 'cheeks', 'blush', 'mole', 'freckles', 'scar', 'beard', 'mustache', 'tear', 'tears', 'sweat');
attach('head', 'head', '角', 'ツノ', 'つの', 'horn', 'horns');
attach('head', 'hair', 'リボン', 'アホ毛', 'あほ毛', 'ribbon', 'ahoge');
attach('neck', 'other', 'マフラー', 'スカーフ', '首輪', 'scarf', 'muffler', 'choker');
attach('chest', 'other', 'ネクタイ', '羽', '羽根', '翼', 'リュック', 'necktie', 'tie', 'wing', 'wings', 'backpack');
attach('hip', 'other', 'ベルト', '刀', '剣', '鞘', 'ポーチ', 'belt', 'sword', 'katana', 'sheath', 'scabbard', 'pouch');
// 描く人それぞれの言い方
later = true;
attach('head', 'face', 'サングラス', 'マスク', '眼帯', 'アイパッチ', '仮面', 'お面', '目隠し', 'ほお', '頬紅', '頬染め', '照れ', '照れ線', '赤面', 'なみだ', 'あせ', '冷や汗', '傷跡', 'しわ', 'シワ', '口ひげ', '口髭', 'あごひげ', '顎髭',
  'ピアス', 'イヤリング', '耳飾り', '耳当て', 'sunglasses', 'monocle', 'mask', 'facemask', 'eyepatch', 'earring', 'earrings', 'megane', 'hoho');
attach('head', 'hair', '髪飾り', '髪かざり', '花飾り', 'ヘアピン', 'ヘアゴム', 'ヘアクリップ', 'ヘアバンド', 'ヘアアクセ', '髪留め', '髪どめ', '髪リボン', 'かんざし', '簪', 'シュシュ', 'ヘッドドレス', '毛束', 'お団子', 'おだんご',
  'hairpin', 'hairpins', 'hairclip', 'hairclips', 'hairtie', 'hairacc', 'hairaccessory', 'hairornament', 'hairribbon', 'headdress', 'bun', 'buns', 'hairbun', 'hairbuns', 'kamikazari');
attach('head', 'head', 'ハット', 'キャップ', 'ぼうし', 'ベレー帽', 'ニット帽', '麦わら帽子', 'ヘルメット', '兜', '王冠', '冠', 'ティアラ', 'ヘッドホン', 'ヘッドフォン', 'ヘッドセット', '天使の輪',
  'cap', 'beret', 'helmet', 'crown', 'tiara', 'headphone', 'headphones', 'headset', 'halo', 'boushi', 'tsuno');
attach('hairBack', 'hair', 'ポニーテール', 'ポニテ', 'ponytail');
attach('neck', 'other', 'チョーカー', 'ストール', 'ネックウォーマー', '鈴', 'stole');
attach('chest', 'other', 'えり', 'エリ', '襟', '衿', 'ネックレス', 'ペンダント', 'ブローチ', 'バッジ', '名札', '勲章', 'ボタン', 'ポケット', '胸ポケット', '胸当て', '胸リボン', '胸飾り', '蝶ネクタイ', 'リボンタイ', 'タイ', 'エプロン', 'つばさ', '天使の羽', '天使の翼', '悪魔の羽', '悪魔の翼', 'ランドセル', 'へそ', 'おへそ',
  'collar', 'necklace', 'pendant', 'brooch', 'badge', 'button', 'buttons', 'pocket', 'apron', 'bowtie');
attach('hip', 'other', '帯', '腰布', '腰飾り', 'バックル', 'かばん', 'カバン', '鞄', 'バッグ', 'ポシェット', 'ホルスター', 'ガーターベルト', 'buckle', 'sash', 'obi', 'bag', 'holster', 'kaban');
attach('tail', 'other', 'しっぽ飾り', 'しっぽの飾り', '尻尾飾り', 'しっぽリボン', 'しっぽのリボン', '尻尾のリボン');
attach('skirt', 'body', 'スカート後ろ', 'スカート裏', 'スカートの裏', 'skirtback');
attach('cape', 'other', 'マント裏', 'マントの裏', 'capeback');
later = false;
/** 標準のスロットは無いが、付ける骨が名前で分かる物（眼鏡 → 頭・マフラー → 首・刀 → 腰）。左右の印と番号は外して読む。 */
export function attachOf(name: string): AttachTo | null { return either(ATTACH, coreName(name)) ?? null; }

// ---- ゆずる言い方: 着る物・持つ物・体のおおまかな言い方 -----------------------------------------------

/**
 * 体の名前の絵にゆずる言い方。スロット（slot）に体の名前の絵が無ければ、そのスロットの絵。在れば、その骨に付けた自分のパーツ。
 * seat = 席の取り合いの順: 2 = 体のおおまかな言い方（からだ・口もと）・1 = 着る物（服・ブーツ）・0 = いつも自分のパーツ（指輪・杖）。
 * スロットの名前（matchSlotName）とは別にしておく: 腕にクリッピングした「服」や、「左腕」のグループの中の「袖」は、腕の絵の一部なので。
 */
export interface WearName { slot: string; seat: number; word: string }
const WEAR = new Map<string, { key: string; seat: number }>();
function wear(key: string, seat: number, ...names: string[]): void { for (const n of names) WEAR.set(n, { key, seat }); }
wear('head', 2, 'あたま', '頭部', 'atama');
wear('face', 2, 'かお', '輪郭', '顔の輪郭', '顔輪郭', 'フェイスライン', 'faceline', 'faceoutline', 'kao', 'rinkaku');
wear('eye?', 2, '目元', '目もと');
wear('mouth', 2, '口元', '口もと');
wear('hairSide?', 2, '触角');
wear('neck', 2, '首元', '首もと');
wear('body', 2, 'からだ', '身体', 'ボディ', 'ボディー', '素体', 'upperbody', 'karada', 'doutai');
wear('hips', 2, 'お尻', 'おしり', '尻', '腰回り', '腰まわり', 'ウエスト', 'pelvis', 'lowerbody', 'koshi');
wear('hand?', 2, '手のひら', 'てのひら', '手首', '手先');
wear('foot?', 2, 'つま先', 'つまさき', 'ankle', 'ankles', 'toes');
wear('foot?', 1, 'ブーツ', 'くつ', 'クツ', 'シューズ', 'スニーカー', 'サンダル', 'ローファー', 'パンプス', 'ヒール', 'ハイヒール', '長靴', '上履き', '下駄', '草履', '足袋', 'shoe', 'shoes', 'boot', 'boots', 'sneaker', 'sneakers', 'sandal', 'sandals', 'heels', 'kutsu');
wear('legLower?', 1, '靴下', 'くつ下', 'くつした', 'ソックス', 'ハイソックス', 'ニーソ', 'ニーソックス', 'ニーハイ', 'ストッキング', 'sock', 'socks', 'stocking', 'stockings', 'kneesocks', 'kutsushita');
wear('hand?', 1, '手袋', 'てぶくろ', 'グローブ', 'ミトン', 'glove', 'gloves', 'tebukuro');
wear('armUpper?', 1, '袖', 'そで', 'スリーブ', 'パフスリーブ', 'sleeve', 'sleeves', 'sode');
wear('armLower?', 1, '籠手', 'ガントレット', 'アームカバー', 'gauntlet', 'gauntlets', 'bracer', 'bracers');
wear('body', 1, '服', 'ふく', '洋服', '衣服', '衣装', '服装', '服上', '上着', 'うわぎ', 'アウター', 'インナー', 'トップス', 'シャツ', 'tシャツ', 'yシャツ', 'ワイシャツ', 'ポロシャツ', 'タンクトップ', 'ブラウス', 'ジャケット', 'ブレザー', 'コート', 'パーカー', 'セーター', 'ニット', 'ベスト', 'カーディガン',
  '制服', 'セーラー服', '学ラン', 'ワンピース', 'ドレス', '着物', '浴衣', '和服', '羽織', 'ローブ', 'スーツ', '白衣', 'ジャージ', '水着', '鎧', 'アーマー', '胸', 'むね', '胸元', 'バスト', '腹', 'お腹', 'おなか', '背中',
  'clothes', 'cloth', 'clothing', 'outfit', 'costume', 'uniform', 'top', 'tops', 'shirt', 'tshirt', 'blouse', 'jacket', 'blazer', 'coat', 'hoodie', 'sweater', 'vest', 'cardigan', 'dress', 'kimono', 'robe', 'suit', 'swimsuit', 'armor', 'armour', 'chest', 'breast', 'breasts', 'bust', 'belly', 'stomach', 'fuku', 'mune');
wear('hips', 1, '服下', '短パン', '半ズボン', 'ショートパンツ', 'ハーフパンツ', 'ジーンズ', 'ジーパン', 'デニム', 'スラックス', 'スパッツ', 'レギンス', 'タイツ', '袴', 'bottoms', 'shorts', 'jeans', 'leggings', 'tights', 'zubon', 'hakama');
wear('mouth', 1, '唇', 'くちびる', 'リップ', '上唇', '下唇', '口の中', '口内', '舌', 'ベロ', '歯', '上の歯', '下の歯', '牙', '八重歯', '口紅', 'lip', 'lips', 'upperlip', 'lowerlip', 'tongue', 'tooth', 'teeth', 'fang', 'fangs');
wear('armUpper?', 0, '肩当て', '肩パッド', '肩アーマー', '肩飾り', '腕章', 'アームバンド', 'shoulderpad', 'shoulderpads', 'pauldron', 'armband');
wear('armLower?', 0, '袖口', 'カフス', '腕輪', '腕飾り', 'ブレスレット', 'リストバンド', '腕時計', 'bracelet', 'wristband', 'watch', 'cuff', 'cuffs');
wear('hand?', 0, '指', '指輪', '爪', 'ネイル', 'finger', 'fingers', 'ring', 'rings', 'nail', 'nails');
wear('legLower?', 0, '膝', 'ひざ', 'ヒザ', '膝当て', 'ひざ当て', '脛当て', 'すね当て', 'レッグウォーマー', 'knee', 'knees', 'kneepad', 'kneepads', 'hiza');
wear('foot?', 0, '靴ひも', '靴紐', 'アンクレット', 'anklet', 'shoelace');
wear('hairSide?', 0, 'ツインテール', 'ツインテ', 'おさげ', '三つ編み', 'みつあみ', 'twintail', 'twintails', 'pigtail', 'pigtails', 'braid', 'braids');
wear('item?', 0, '杖', '槍', '弓', '盾', '銃', '斧', '鎌', 'ハンマー', 'ステッキ', '傘', 'staff', 'wand', 'spear', 'shield', 'gun', 'pistol', 'rifle', 'axe', 'hammer', 'umbrella');
/** 体の広い所か、口の部品の言い方か。この名前のグループには、体の別の所（「服」の中の「袖」）や、描き分けた部品も入る。 */
export const isWideWear = (slot: string): boolean => /^(head|face|mouth|body|hips)$/.test(slot);
/** ゆずる言い方なら、その行き先（左右が決まっていなければ `foot?` の形）。 */
export function wearOf(name: string, view: RigView): WearName | null {
  const e = lookUp(WEAR, normalizeName(name), view);
  return e && { slot: e.side && e.hit.key.endsWith('?') ? pairId(e.hit.key, e.side) : e.hit.key, seat: e.hit.seat, word: e.word };
}

// ---- 目の部品・線と塗り・背景 ---------------------------------------------------------------------

const EYE_PARTS = new Set<string>();
function eyePart(...names: string[]): void { for (const n of names) EYE_PARTS.add(n); note(names); }
eyePart('白目', '黒目', '瞳', '虹彩', '瞳孔', 'まつ毛', 'まつげ', '睫毛', 'アイライン', '二重', '目のハイライト', '瞳のハイライト',
  'eyewhite', 'iris', 'irides', 'pupil', 'eyelash', 'eyelashes', 'eyeline', 'eyeliner', 'eyehighlight');
later = true;
eyePart('まぶた', '瞼', '二重まぶた', '目玉', '眼球', '涙袋', '目の白', '目ハイライト', '瞳ハイライト', '黒目ハイライト', '黒目のハイライト', '目の光', '瞳の光', '目の影', '瞳の影', '白目の影', 'アイシャドウ',
  'eyelid', 'eyelids', 'uppereyelid', 'lowereyelid', 'eyelidupper', 'eyelidlower', 'eyeball', 'eyeballs', 'sclera', 'pupils', 'eyelight', 'catchlight', 'irishighlight', 'pupilhighlight',
  'lash', 'lashes', 'upperlash', 'lowerlash', 'upperlashes', 'lowerlashes', 'uppereyelash', 'lowereyelash', 'uppereyelashes', 'lowereyelashes', 'eyelashupper', 'eyelashlower', 'matsuge', 'hitomi');
later = false;
/** 「上まつ毛」「まぶた 下」の、上と下を外した名前。 */
const midCore = (core: string): string => core.replace(/^[上下]の?|の?[上下]$/g, '');
/** 目の部品（白目・黒目・まつ毛など）なら、その側（分からなければ '?'）。目の部品でなければ null。 */
export function eyePartSide(name: string, view: RigView): Side | '?' | null {
  const core = coreName(name);
  if (!listed(EYE_PARTS, core) && !listed(EYE_PARTS, midCore(core))) return null;
  return stripSide(nameStem(name.normalize('NFKC').split('/')[0] ?? ''), view).side ?? '?';
}
/** 四足の後ろ脚の名前か・前脚の名前か（「前」「後」の字が在るか。かなで書いた物も）。 */
export const isHindName = (name: string): boolean => /後|hind|back|rear|うしろ/i.test(hira(name.normalize('NFKC')));
export const isForeName = (name: string): boolean => /(?<!手)前|front|fore(?!arm)|まえ/i.test(hira(name.normalize('NFKC')));
/** 辞書の言葉のとおりに書いてある名前か（ひらがなにそろえて、やっと読める名前でない）。 */
const spelled = (name: string, core: string, view: RigView): boolean => { const n = normalizeName(name); return lookIn(BASE, n, view) !== null || lookIn(WEAR, n, view) !== null || ATTACH.has(core) || EYE_PARTS.has(core) || EYE_PARTS.has(midCore(core)); };
/** 後から足した言い方か（ひらがなにそろえて読む名前も）。`くち/い` のような替え絵の名前は、見えていなくても読む。 */
export function isLaterName(name: string, view: RigView): boolean {
  const core = coreName(name);
  return !name.normalize('NFKC').includes('/') && (lookIn(LATER, normalizeName(name), view) !== null || LATER.has(core) || LATER.has(midCore(core)) || (isKnownName(name, view) && !spelled(name, core, view)));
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

// ---- ゆるい読み方（形から当てる時だけ）---------------------------------------------------------------

/** 何の名前か分かるか（スロット・ゆずる言い方・付ける骨の分かる物・目の部品）。 */
export const isKnownName = (name: string, view: RigView): boolean => matchSlotName(name, view) !== null || wearOf(name, view) !== null || attachOf(name) !== null || eyePartSide(name, view) !== null;

/** いつもの絵の印・表情の名前。目・まゆ・口の名前の後ろに付いていれば、替え絵の名前と読む。 */
const NORMAL: ReadonlySet<string> = new Set(['通常', '普通', '基本', '標準', 'ノーマル', 'デフォルト', 'normal', 'default', 'neutral']);
const FEELING: ReadonlySet<string> = new Set(['笑顔', '笑い', '笑', '微笑み', '怒り', '怒', '困り', '困', '悲しみ', '悲しい', '泣き', '驚き', '驚', '照れ', 'ジト目', '半目', 'ウインク', 'ウィンク',
  'smile', 'happy', 'angry', 'sad', 'surprise', 'surprised', 'cry', 'wink', 'grin', 'indifferent']);
/** 替え絵の名前か: 形や印（「閉じ」「あ」）か、表情（「笑顔」）。kind = スロットの種類（口の形は、口の時だけ）。 */
export const isFormName = (name: string, kind: string): boolean => variantTag(name) !== null || FEELING.has(normalizeName(name).replace(/ /g, '')) || (kind === 'mouth' && mouthName(name).shape !== null);
/** 影と光は、ほかの絵に落ちた物のことがある（「前髪の影」は、顔の上の絵）。 */
const SHADES: ReadonlySet<string> = new Set(['影', '陰', '光', 'ハイライト', 'shadow', 'shadows', 'shade', 'light', 'highlight', 'highlights', 'multiply']);
/** 読める形に直した名前。form = `口/あ` の形にした替え絵の名前・role = 後ろの「線」「塗り」を外した物（1 枚の絵の一部）。 */
export interface EasyName { name: string; form: boolean; role?: boolean }
/**
 * そのままでは読めない名前を、読める形に直す。そのままで読める名前と、直しても読めない名前は null。
 * 番号・「のコピー」・後ろの A〜D は外す（「前髪 2」「目2_L」「左目のコピー」「右腕A」）。後ろの「線」「塗り」「通常」も外す（「左腕_線」）。
 * 目・まゆ・口の名前の後ろに形や印の名前が付いた物は、`口/あ` と同じ形にする（「口_あ」「目閉じ」「mouth_a」）。
 */
export function easyName(name: string, view: RigView): EasyName | null { return EASY[view](name); }
const easier = (view: RigView) => remember((name) => (isKnownName(name, view) ? null : loosen(name, view)));
const EASY: Readonly<Record<RigView, (name: string) => EasyName | null>> = { front: easier('front'), side: easier('side'), quarter: easier('quarter') };
function loosen(name: string, view: RigView): EasyName | null {
  const raw = name.normalize('NFKC');
  if (raw.includes('/')) return null;
  // LeftEye・目L・袖A のような詰めた書き方も、語に分ける
  const { side, words } = stripSide(normalizeName(raw.replace(/の?コピー|\d+/g, ' ').replace(/(?<=[a-z])(?=[A-Z])|(?<=[^\x00-\x7f])(?=[A-Za-z])/g, ' ')), view);
  const list = words.map((w) => w.replace(/^の+|の+$/g, '')).filter((w) => w !== '' && w !== 'copy'), text = list.join(' '), mark = side ? ` ${side}` : '';
  const plain = (s: string, role?: boolean): EasyName | null => (s !== '' && isKnownName(s + mark, view) ? { name: s + mark, form: false, ...(role ? { role } : {}) } : null);
  if (plain(text)) return plain(text);
  for (let n = text.length - 1; n > 0; n--) {
    const head = text.slice(0, n).trim(), slot = matchSlotName(head + mark, view)?.slot, kind = slot ? slotKind(slot) : '', tail = text.slice(n).replace(/^[ の]+/, '').replace(/ /g, '');
    if (!tail || /( |腕|脚|服)下\|塗り$/.test(`${text.slice(0, n)}|${text.slice(n)}`)) continue; // 「左腕_下塗り」は、「腕下」の塗りではなく、「腕」の下塗り（「靴下塗り」は、靴下の塗り）
    if (kind === 'eye' && eyePartSide(tail, view) !== null) return { name: tail + mark, form: false }; // 「左目_まつ毛」
    if (/^(eye|brow|mouth)$/.test(kind)) {
      const word = /^(閉|閉眼|つぶり|つむり|瞑り|shut)$/.test(tail) ? '閉じ' : tail;
      if (isRoleName(tail)) return plain(head, true);
      if (NORMAL.has(word) || isFormName(word, kind)) return { name: `${head + mark}/${word}`, form: true };
    } else if ((NORMAL.has(tail) || (isRoleName(tail) && !SHADES.has(tail))) && plain(head)) return plain(head, !NORMAL.has(tail));
  }
  return list.length > 1 && /^[a-d]$/.test(list[list.length - 1]) ? plain(list.slice(0, -1).join(' ')) : null;
}
/** Spine の作法の手足の名前（「front-foot」「rear-upper-arm」）を、「near」「far」に直す。人の体では、前脚・後ろ脚ではなく、手前と奥。 */
export const nearFar = (name: string): string => name.replace(/^(front|rear|back)[\s_-]+(?=((upper|lower)[\s_-]*)?(arm|forearm|bracer|sleeve|hand|glove|fist|leg|thigh|shin|calf|foot|shoe|boot)s?(?![a-z]))/i, (_, w: string) => (/front/i.test(w) ? 'near ' : 'far '));
