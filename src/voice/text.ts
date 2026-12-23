// 声の無いセリフ → 口（docs/assetmaker/pro-contract.md §2.1 の mouthFromText）。かなは読めるとおり、漢字と英数字は字の番号から決めた母音。
import { mouthFromPhones } from './mouth.ts';
import { VOWELS } from './profile.ts';
import type { MouthKey, MouthOptions, Phone } from './types.ts';

/** 五十音の並び（ア〜ヺ の 1 字ごとに、子音と母音）。小さい字は、前の字とまとめて読む。 */
const ROWS: Readonly<Record<string, string>> = {
  '': 'アイウエオ', k: 'カキクケコ', g: 'ガギグゲゴ', s: 'サ_スセソ', z: 'ザ_ズゼゾ', t: 'タ__テト', d: 'ダ__デド', n: 'ナニヌネノ', h: 'ハヒ_ヘホ', b: 'バビブベボ', p: 'パピプペポ',
  m: 'マミムメモ', y: 'ヤ_ユ_ヨ', r: 'ラリルレロ', w: 'ワ____', sh: '_シ___', j: '_ジ___', ch: '_チ___', ts: '__ツ__', f: '__フ__', v: 'ヷヸヴヹヺ',
};
const KANA = new Map<string, readonly [string, string]>([['ヰ', ['', 'i']], ['ヱ', ['', 'e']], ['ヲ', ['', 'o']], ['ヂ', ['j', 'i']], ['ヅ', ['z', 'u']], ['ヵ', ['k', 'a']], ['ヶ', ['k', 'e']]]);
for (const [c, row] of Object.entries(ROWS)) [...row].forEach((ch, i) => { if (ch !== '_') KANA.set(ch, [c, VOWELS[i]]); });
const SMALL: Readonly<Record<string, string>> = { ァ: 'a', ィ: 'i', ゥ: 'u', ェ: 'e', ォ: 'o', ャ: 'a', ュ: 'u', ョ: 'o', ヮ: 'a' };
const DIGITS = 'eiiaoooaau'; // ゼロ・イチ・ニ・サン・ヨン・ゴ・ロク・ナナ・ハチ・キュウ の頭

/** 1 字の長さ（拍）。src/scene/text.ts の「声なしのときの長さの目安」と同じ割り振り。 */
function beats(c: string): number {
  if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ\s]/u.test(c)) return 0;
  if (/[、，,]/u.test(c)) return 1.5;
  if (/[。．.！!？?…‥]/u.test(c)) return 2.5;
  if (/\p{sc=Han}/u.test(c)) return 1.9;
  if (/[A-Za-z0-9]/u.test(c)) return 0.7;
  return /[\p{L}ー]/u.test(c) ? 1 : 0;
}
const katakana = (c: string): string => (c >= 'ぁ' && c <= 'ゖ' ? String.fromCharCode(c.charCodeAt(0) + 0x60) : c);
const mix = (n: number): number => { let h = Math.imul(n ^ 0x5bd1e995, 0x9e3779b1); h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); return (h ^ (h >>> 13)) >>> 0; };

/** かな 1 字（と、後ろの小さい字）の読み。 */
function readKana(c: string, small: string): readonly [string, string] | null {
  const base = KANA.get(c); if (!base) return null;
  const v = SMALL[small]; const [con, own] = base;
  if (!v || v === own) return base;
  if (/[ャュョ]/.test(small)) return own === 'i' ? [/^(sh|j|ch|)$/.test(con) ? con || 'y' : `${con}y`, v] : /^(テ|デ|フ|ヴ)$/.test(c) ? [con, v] : base;
  if (own === 'u' || own === 'i' || (own === 'e' && small === 'ィ') || (own === 'o' && small === 'ゥ')) return [con || (own === 'u' ? 'w' : 'y'), v];
  return base;
}

/** 文 → 音素（時刻は字の長さの割り振り）。声の長さのうち、終わりの 0.3 秒は閉じて余韻にする。 */
export function textPhones(text: string, duration: number): Phone[] {
  const chars = [...text.replace(/[\uff61-\uff9f]+/gu, (s) => s.normalize('NFKC'))]; // 半角のカナは、濁点をまとめてから読む
  const total = chars.reduce((s, c) => s + beats(c), 0); const out: Phone[] = [];
  if (!(total > 0) || !(duration > 0) || !Number.isFinite(duration)) return out;
  const talk = Math.max(0.2, duration - 0.3); let at = 0.05; let vowel = 'a'; let lastHan = 0;
  const put = (p: string, d: number): void => { out.push({ p, t: at, d }); at += d; };
  const mora = (con: string, v: string, d: number): void => { const head = con ? Math.min(0.35 * d, 0.06) : 0; if (head) put(con, head); put(v, d - head); vowel = v; };
  chars.forEach((raw, i) => {
    const n = beats(raw); if (n <= 0) return;
    const d = (n / total) * talk; const c = katakana(raw); const kana = readKana(c, katakana(chars[i + 1] ?? ''));
    if (/[、，,。．.！!？?…‥]/u.test(c)) put('pau', d);
    else if (c === 'ン') put('N', d);
    else if (c === 'ッ') put('cl', d);
    else if (c === 'ー') put(vowel, d);
    else if (kana) mora(kana[0], kana[1], d);
    else if (/\p{sc=Han}/u.test(c)) {
      const code = c === '々' && lastHan ? lastHan : c.codePointAt(0)!; lastHan = code;
      const h = mix(code); const a = h % 5; const b = (a + 1 + ((h >>> 8) % 4)) % 5; const con = ['k', 's', 't', 'n', 'h', 'r', '', ''][(h >>> 16) % 8];
      if ((h >>> 20) % 5 === 0) mora(con, VOWELS[a], d); else { mora(con, VOWELS[a], d / 2); mora('', VOWELS[b], d / 2); }
    } else {
      const w = c.normalize('NFKC').toLowerCase(); const digit = /^[0-9]$/.test(w) ? DIGITS[Number(w)] : '';
      mora('', digit || (/^[aiueo]$/.test(w) ? w : VOWELS[mix(w.codePointAt(0)!) % 5]), d);
    }
  });
  return out;
}

/** 声の無いセリフの口。かなは読めるとおりの母音で、句読点で閉じる。同じ文なら必ず同じ。 */
export function mouthFromText(text: string, duration: number, o?: Partial<MouthOptions>): MouthKey[] {
  return mouthFromPhones(textPhones(text, duration), duration, o);
}
