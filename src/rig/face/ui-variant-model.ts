// 「目と口の差分を AI で作る」の画面の、文と判断（DOM なし）。docs/assetmaker/face-contract.md §9。
import type { FaceAiStatus } from '../../ai/comfy-client.ts';
import { aiDownText } from '../../restore/client.ts';
import type { RigCharacter } from '../types.ts';
import type { CutPart } from './variant.ts';

export const VARIANT_HELP = 'ComfyUI（この PC で動く、絵の AI）が、塗った所だけを描き直します。できた絵は「閉じ」「開き」などのバリエーションになり、まばたきや口パクがそのまま使います。塗った所の外は 1 画素も変わりません';
export const COMFY_DOWNLOAD = 'https://comfy.org/download';

export interface Guide { title: string; steps: readonly string[]; link: boolean; note?: string }
/** 作れない時の案内。作れるなら null。 */
export function guideOf(s: FaceAiStatus): Guide | null {
  switch (s.state) {
    case 'ready': return null;
    case 'no_server': return { title: 'AI サーバにつながりません', steps: [aiDownText('ai-server を起こす（ほかの AI の機能と同じ物です）'), '「もう一度調べる」を押す'], link: false };
    case 'old_server': return { title: 'AI サーバが古いので、まだ使えません', steps: ['ai-server を止めて、この版で起こし直す', '「もう一度調べる」を押す'], link: false };
    case 'bad_url': return { title: 'ComfyUI の場所の設定が使えません', steps: ['AI サーバの設定の comfy_url を、この PC の中の場所（http://127.0.0.1:番号）にする', '「もう一度調べる」を押す'], link: false };
    case 'no_model': return { title: 'ComfyUI は動いていますが、絵のモデルがありません', steps: ['アニメ調の絵のモデル（.safetensors）を 1 つ用意する', 'ComfyUI の models の中の checkpoints フォルダに入れる', 'ComfyUI を開き直して、「もう一度調べる」を押す'], link: false, note: 'モデルごとに使える条件が違います。仕事の絵に使うときは、商用で使えるかを、配布元で確かめてください' };
    default: return { title: 'ComfyUI が動いていません', steps: ['入れてある場合は、ComfyUI を開く（開いたままにする）', 'まだの場合は、デスクトップ版を入れて、アニメ調の絵のモデルを 1 つ入れる', '「もう一度調べる」を押す'], link: true, note: '入れなくても、上の「顔の動き」のまぶた・視線・まゆは使えます' };
  }
}

/** 初めに選ぶモデル: 前に使った物 → アニメ調らしい名前 → 先頭。 */
export function pickModel(names: readonly string[], last: string | null): string | null {
  if (last && names.includes(last)) return last;
  return names.find((n) => /anime|anything|animagine|illustrious|noob|counterfeit|meina|pony|toon/i.test(n)) ?? names[0] ?? null;
}
/** 種。やり直すたびに変える（32 ビットの中）。 */
export const seedOf = (random: () => number = Math.random): number => Math.floor(random() * 0xffffffff);
export const joinPrompt = (base: string, extra: string): string => { const e = extra.trim().replace(/\s+/g, ' '); return (e ? `${base}, ${e}` : base).slice(0, 2000); };
/** 足した絵の、付いた後の名前（同じ名前が在ると番号が付く。両目が同じ名前なら 1 つだけ書く）。c = 足した後のキャラクター。 */
export function addedNames(c: RigCharacter, parts: readonly CutPart[]): string {
  const names = parts.flatMap((p) => c.slots[p.slot]?.variants.find((v) => v.image === p.image)?.name ?? []);
  return [...new Set(names)].map((n) => `「${n}」`).join('');
}
export const strengthText = (v: number): string => (v < 0.55 ? `弱め ${Math.round(v * 100)}%` : v > 0.85 ? `強め ${Math.round(v * 100)}%` : `${Math.round(v * 100)}%`);
