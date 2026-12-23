// See-through（shitagaki-lab/see-through・Apache-2.0）が出すレイヤーの名前と、アセメのパーツの名前の対応。
// 契約: docs/assetmaker/autosplit-contract.md §2。名前の別名の一部は Anime2.5DRig（852wa・MIT）の決まりに合わせた。
import type { PartKind } from '../parts/types.ts';
import type { RigSource, SlotGroup } from '../rig/types.ts';

/** 23 種（V3）と、顔の差分 3 種（Anime2.5DRig・PNGAL の決まり）。 */
export type SeeTag =
  | 'front hair' | 'back hair' | 'headwear' | 'face' | 'irides' | 'eyebrow' | 'eyewhite' | 'eyelash' | 'eyewear' | 'ears' | 'earwear' | 'nose' | 'mouth'
  | 'neck' | 'neckwear' | 'topwear' | 'handwear' | 'bottomwear' | 'legwear' | 'footwear' | 'tail' | 'wings' | 'objects'
  | 'eye_close' | 'mouth_open' | 'mouth_close';

export const SEE_TAGS_V3: readonly SeeTag[] = [
  'front hair', 'back hair', 'headwear', 'face', 'irides', 'eyebrow', 'eyewhite', 'eyelash', 'eyewear', 'ears', 'earwear', 'nose', 'mouth',
  'neck', 'neckwear', 'topwear', 'handwear', 'bottomwear', 'legwear', 'footwear', 'tail', 'wings', 'objects',
];

/** つめた形（小文字・空白と記号なし）→ 種類。左の列は本家の名前、右は古い版・後処理の名前。 */
const ALIASES: Readonly<Record<string, SeeTag>> = {
  fronthair: 'front hair', hairf: 'front hair', backhair: 'back hair', hairb: 'back hair',
  headwear: 'headwear', face: 'face', irides: 'irides', eyebrow: 'eyebrow', browl: 'eyebrow', browr: 'eyebrow',
  eyewhite: 'eyewhite', eyebg: 'eyewhite', eyelash: 'eyelash', eyewear: 'eyewear', ears: 'ears', earl: 'ears', earr: 'ears', earwear: 'earwear',
  nose: 'nose', mouth: 'mouth', neck: 'neck', neckwear: 'neckwear', topwear: 'topwear', handwear: 'handwear', bottomwear: 'bottomwear',
  legwear: 'legwear', footwear: 'footwear', tail: 'tail', wings: 'wings', objects: 'objects',
  eyeclose: 'eye_close', eyelashc: 'eye_close', mouthopen: 'mouth_open', mouthclose: 'mouth_close', mouthc: 'mouth_close',
};
/** これがあれば See-through の出力とみなせる名前（ふつうの PSD では使わない）。 */
const TELLTALE: ReadonlySet<SeeTag> = new Set<SeeTag>(['front hair', 'back hair', 'irides', 'eyewhite', 'eyelash', 'topwear', 'handwear', 'bottomwear', 'legwear', 'footwear', 'headwear', 'neckwear', 'earwear', 'eyewear']);

/**
 * レイヤーの名前 → 種類。後ろに付く番号・左右（`handwear-1`・`handwear-r`・`eyelash-l`）は外す。
 * 左右は読まない: 本家の `-r` は「キャラクターから見て右」= 画面の左で、アセメの決め（画面で見た左右）と逆なので、位置で決め直す。
 */
export function seeTag(name: string): SeeTag | null {
  const n = name.normalize('NFKC').trim().toLowerCase();
  const direct = ALIASES[n.replace(/[\s_\-・.]+/g, '')];
  if (direct) return direct;
  const m = /^(.+?)(?:[\s_-]*\d+|[\s_-]+(?:[lr]|left|right))+$/.exec(n);
  return m ? ALIASES[m[1].replace(/[\s_\-・.]+/g, '')] ?? null : null;
}

/** See-through の出した PSD か（目印の名前が 3 種以上・名前の読めるレイヤーが 6 割以上）。 */
export function isSeeThrough(source: Pick<RigSource, 'layers'>): boolean {
  const seen = new Set<SeeTag>();
  let hit = 0;
  for (const l of source.layers) {
    const t = seeTag(l.name);
    if (!t) continue;
    hit++;
    if (TELLTALE.has(t)) seen.add(t);
  }
  return seen.size >= 3 && hit >= source.layers.length * 0.6;
}

/** 自由なパーツとして骨に付ける物（標準のスロットが無い）。 */
export interface AttachDef { bone: string; group: SlotGroup }
export const LEFTOVER_NAME = '分けきれなかった所';
const ATTACH: Readonly<Record<string, AttachDef>> = {
  眼鏡: { bone: 'head', group: 'face' },
  耳飾り: { bone: 'head', group: 'head' },
  羽: { bone: 'chest', group: 'other' },
  小物: { bone: 'chest', group: 'other' },
  [LEFTOVER_NAME]: { bone: 'chest', group: 'body' },
};
/** 名前（後ろの「 2」は外す）→ 付ける骨。無ければ null。 */
export function attachFor(name: string): AttachDef | null {
  const base = name.replace(/ \d+$/, '');
  return Object.hasOwn(ATTACH, base) ? ATTACH[base] : null;
}

/** アセメの名前 → 08 パーツの種類。 */
export function kindFor(name: string): PartKind {
  const n = name.replace(/（.*$/, '').replace(/ \d+$/, '');
  switch (n) {
    case '前髪': case '後ろ髪': return 'hair';
    case '顔': return 'face';
    case '目': return 'eye';
    case '口': return 'mouth';
    case '耳': case '人の耳': case '動物の耳': return 'ear';
    case '胴体': case '腰': case 'スカート': return 'body';
    case '腕': return 'arm';
    case '脚': case '靴': return 'leg';
    case '頭の飾り': case '首飾り': case '眼鏡': case '耳飾り': case '持ち物': case '小物': return 'accessory';
    default: return 'custom';
  }
}
