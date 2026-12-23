// 時刻の分かる音素 → 口（docs/assetmaker/pro-contract.md §2.1「口の決まり」）。
import { isVowel } from './profile.ts';
import { cleanMouthOptions, thinMouth, type MouthPiece } from './thin.ts';
import type { MouthKey, MouthOptions, MouthShape, Phone } from './types.ts';

/** 唇を閉じる子音（ま・ば・ぱ行）と、唇をすぼめる子音（わ・ふぁ・ヴ・くぁ）。 */
export const isLips = (p: string): boolean => /^[mbp]y?$/.test(p);
const isRound = (p: string): boolean => /^(w|f|fy|v|kw|gw)$/.test(p);

const LONG = 0.6; const MUTE = 0.35; const ROUND = 0.35; const READY = 0.45; const STOP = 0.3; // 開き具合: 伸ばす音・無声の母音・すぼめる子音・ほかの子音・っ
const SHORT_N = 0.06; // 母音にはさまれた「ん」は、これより短ければ閉じない（秒）
const GAP = 0.03; // 音素の間がこれより空いていれば閉じる（秒）

/** 壊れた物を除いて時刻の順に並べ、重なりは後の音に譲る。 */
function tidy(phones: readonly Phone[]): Phone[] {
  const list = phones.filter((x) => x && typeof x.p === 'string' && Number.isFinite(x.t) && Number.isFinite(x.d) && x.d > 0).sort((a, b) => a.t - b.t);
  return list.map((x, i) => (i + 1 < list.length && x.t + x.d > list[i + 1].t ? { ...x, d: list[i + 1].t - x.t } : x)).filter((x) => x.d > 0);
}

/** 音素の並び → 元の口の列。open = 母音ごとの開き具合の倍率（声の大きさに合わせる時。無ければ 1）。 */
export function mouthPieces(phones: readonly Phone[], o: MouthOptions, open: (x: Phone) => number = () => 1): MouthPiece[] {
  const list = tidy(phones);
  const vowels = list.map((x): MouthShape | null => { const p = x.p.toLowerCase(); return isVowel(p) ? p : null; });
  const wall = (i: number): boolean => !list[i] || /^(N|cl|pau)$/.test(list[i].p);
  const brief = (0.75 * o.hold) / o.fps; // これより短い子音は、間引きで消える
  let soft = false; // 同じ母音が続く時（ああ・間の子音が短い「なな」）は、1 つおきに小さくする
  const levels = list.map((x, i) => {
    if (!vowels[i]) return 0;
    const mute = x.p !== vowels[i]; let k = i - 1; let between = 0;
    while (k >= 0 && !vowels[k] && between < brief && !wall(k) && !(o.lips && isLips(list[k].p))) between += list[k--].d;
    soft = k >= 0 && between < brief && list[k].p === x.p && !mute && !soft;
    return mute ? MUTE : (soft ? LONG : 1) * open(x);
  });
  const out: MouthPiece[] = []; let before: { shape: MouthShape; level: number } | null = null; // 直前の開いた口
  list.forEach((x, i) => {
    let shape: MouthShape = 'n'; let level = 0; let close: MouthPiece['close'];
    if (vowels[i]) { shape = vowels[i]!; level = levels[i]; }
    else if (x.p === 'pau') close = 'rest';
    else if (x.p === 'N') { if (x.d < SHORT_N && vowels[i - 1] && vowels[i + 1] && before) ({ shape, level } = before); }
    else if (x.p === 'cl') { if (before) { shape = before.shape; level = STOP; } }
    else if (o.lips && isLips(x.p)) close = 'lips';
    else if (isRound(x.p)) { shape = 'u'; level = ROUND; }
    else {
      let k = i + 1; while (!wall(k) && !vowels[k]) k++;
      if (vowels[k]) { shape = vowels[k]!; level = x.d < brief ? levels[k] : Math.min(READY, levels[k]); } // 短い子音は、次の母音を早く始めるだけ
      else if (before) { shape = before.shape; level = STOP; }
    }
    before = shape === 'n' ? null : { shape, level };
    out.push(close ? { t: x.t, shape, level, close } : { t: x.t, shape, level });
    const end = x.t + x.d; const next = list[i + 1];
    if (!next || next.t - end > GAP) { out.push({ t: end, shape: 'n', level: 0, close: 'rest' }); before = null; }
  });
  return out;
}

/** 時刻の分かる音素（VOICEVOX 互換エンジンの長さ・読みを声に当てた結果）→ 口の印。 */
export function mouthFromPhones(phones: readonly Phone[], duration: number, o?: Partial<MouthOptions>): MouthKey[] {
  const q = cleanMouthOptions(o);
  return thinMouth(mouthPieces(phones, q), duration, q);
}
