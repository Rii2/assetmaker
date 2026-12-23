// 字幕の折り返しと並べ方（測る関数を受け取る。DOM なし・Node で試験できる）。
// 改行は書いたとおり。長い行は語の切れ目で折り、行の長さをそろえる（1〜2 字だけの行を作らない）。行頭・行末に置けない字を守る。
import type { SubtitleFont } from './types.ts';

export const FONT_STACK: Record<SubtitleFont, string> = {
  gothic: '"Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic UI", "Yu Gothic", "Hiragino Sans", Meiryo, "IPAPGothic", sans-serif',
  maru: '"M PLUS Rounded 1c", "Zen Maru Gothic", "BIZ UDPGothic", "HG丸ｺﾞｼｯｸM-PRO", "HGMaruGothicMPRO", "Hiragino Maru Gothic ProN", "Yu Gothic UI", Meiryo, "IPAPGothic", sans-serif',
  mincho: '"Noto Serif JP", "Noto Serif CJK JP", "Yu Mincho", "Hiragino Mincho ProN", "BIZ UDPMincho", "IPAPMincho", serif',
};
export const FONT_WEIGHT: Record<SubtitleFont, number> = { gothic: 700, maru: 700, mincho: 600 };

const NO_START = new Set([...'、。，．・：；？！?!,.:;゛゜ヽヾゝゞ々ー〜～…‥）)」』】〉》〕］]｝}’”ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ%％℃']);
const NO_END = new Set([...'（(「『【〈《〔［[｛{‘“¥￥$＄']);

interface Seg { segment(s: string): Iterable<{ segment: string }> }
let segmenter: Seg | null | undefined;
function words(s: string): string[] {
  if (segmenter === undefined) {
    const I = Intl as unknown as { Segmenter?: new (l: string, o: { granularity: string }) => Seg };
    try { segmenter = I.Segmenter ? new I.Segmenter('ja', { granularity: 'word' }) : null; } catch { segmenter = null; }
  }
  if (segmenter) return Array.from(segmenter.segment(s), (x) => x.segment);
  return s.match(/[A-Za-z0-9'’_-]+|\s+|[\s\S]/gu) ?? [];
}

const HIRA = /^[ぁ-ゖー]+$/u;
const PAUSE = /[。．.！!？?、，,…‥」』）)]$/u;
/** 折ってよい所で切った塊（行頭・行末の決まりを塊の中に閉じ込める。「天気」「だ」「ね」は「天気だね」にまとめる）。 */
export function chunks(s: string): string[] {
  const out: string[] = [];
  let glue = false;
  for (const w of words(s)) {
    const last = out[out.length - 1];
    const tail = last !== undefined && HIRA.test(w) && !PAUSE.test(last) && !/\s$/.test(last) && [...last].length + [...w].length <= 9;
    if (last !== undefined && (glue || tail || NO_START.has([...w][0]))) out[out.length - 1] += w; else out.push(w);
    glue = NO_END.has([...w].at(-1)!);
  }
  return out;
}

type Measure = (s: string) => number;
function greedy(parts: readonly string[], max: number, m: Measure): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (cur && m((cur + p).trimEnd()) > max) { lines.push(cur.trimEnd()); cur = p.trimStart(); } else cur += cur ? p : p.trimStart();
    // 1 つの塊が幅より長い（長い英単語・URL）: 字で切る
    while (m(cur.trimEnd()) > max && [...cur].length > 1) {
      const cs = [...cur]; let n = cs.length - 1;
      while (n > 1 && m(cs.slice(0, n).join('')) > max) n--;
      let k = n; while (k > 1 && NO_START.has(cs[k])) k--; // 次の行の頭に「ッ」「ー」などを置かない
      if (!NO_START.has(cs[k])) n = k;
      lines.push(cs.slice(0, n).join('')); cur = cs.slice(n).join('');
    }
  }
  if (cur.trimEnd() || !lines.length) lines.push(cur.trimEnd());
  return lines;
}

/** n 行に分けるいちばん良い切り方: 行の長さがそろい、句読点の後で折れる所を選ぶ。収まらなければ null。 */
function balanced(parts: readonly string[], n: number, max: number, m: Measure): string[] | null {
  const k = parts.length;
  if (n < 2 || k < n || k > 200) return null;
  const at = [0];
  for (const p of parts) at.push(at[at.length - 1] + m(p));
  const goal = at[k] / n;
  const cost: number[][] = []; const from: number[][] = [];
  for (let l = 0; l <= n; l++) { cost.push(new Array<number>(k + 1).fill(Infinity)); from.push(new Array<number>(k + 1).fill(0)); }
  cost[0][0] = 0;
  for (let l = 1; l <= n; l++) for (let j = l; j <= k; j++) for (let i = l - 1; i < j; i++) {
    const w = at[j] - at[i];
    if (w > max || cost[l - 1][i] === Infinity) continue;
    const c = cost[l - 1][i] + ((w - goal) / max) ** 2 - (j < k && PAUSE.test(parts[j - 1].trimEnd()) ? 0.08 : 0);
    if (c < cost[l][j]) { cost[l][j] = c; from[l][j] = i; }
  }
  if (cost[n][k] === Infinity) return null;
  const out: string[] = [];
  for (let l = n, j = k; l > 0; l--) { const i = from[l][j]; out.unshift(parts.slice(i, j).join('').trim()); j = i; }
  return out.every((x) => m(x) <= max) ? out : null;
}

export function wrapText(text: string, max: number, m: Measure): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (m(raw) <= max) { out.push(raw.trimEnd()); continue; }
    const parts = chunks(raw);
    const base = greedy(parts, max, m);
    out.push(...(balanced(parts, base.length, max, m) ?? base));
  }
  while (out.length > 1 && !out[out.length - 1]) out.pop();
  return out;
}

const seg = new Intl.Segmenter('ja', { granularity: 'grapheme' });
/** 見た目の 1 文字ずつに分ける（絵文字・旗を割らない）。 */
export const letters = (s: string): string[] => Array.from(seg.segment(s), (x) => x.segment);

/** 1 文字ずつ出すとき、u 秒で何字まで出すか。セリフの 7 割の時間で出し切る（1 字 0.09 秒まで）。 */
export function typedCount(total: number, duration: number, u: number): number {
  if (total <= 0) return 0;
  const per = Math.min(0.09, Math.max(0.005, (duration * 0.7) / total));
  return Math.max(1, Math.min(total, Math.floor(u / per + 1e-6) + 1));
}

// ---- 声の無いセリフ -------------------------------------------------------------------------

const kana = (s: string): number => {
  let n = 0;
  for (const c of s) {
    if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ\s]/u.test(c)) continue;
    if (/[、，,]/u.test(c)) n += 1.5;
    else if (/[。．.！!？?…‥]/u.test(c)) n += 2.5;
    else if (/[\p{sc=Han}]/u.test(c)) n += 1.9; // 漢字 1 字はおよそ 2 拍
    else if (/[A-Za-z0-9]/u.test(c)) n += 0.7;
    else if (/[\p{L}ー]/u.test(c)) n += 1;
  }
  return n;
};
/** 読むのに要る秒（声なしのときの長さの目安）。1 拍 0.13 秒・1 秒〜20 秒。 */
export function readSeconds(text: string): number {
  return Math.round(Math.min(20, Math.max(1, kana(text) * 0.13 + 0.4)) * 10) / 10;
}

/** 声が無いときの口の開け閉め。字ごとに開けて閉じ、句読点で休む。 */
export function guessMouth(text: string, duration: number): { t: number; tag: 'open' | 'closed' }[] {
  const out: { t: number; tag: 'open' | 'closed' }[] = [{ t: 0, tag: 'closed' }];
  const total = kana(text);
  if (total <= 0 || !(duration > 0)) return out;
  const talk = Math.max(0.2, duration - 0.3); // 終わりは閉じて余韻
  let at = 0.05;
  for (const c of text) {
    const n = kana(c);
    if (n <= 0) continue;
    const d = (n / total) * talk;
    if (!/[、，,。．.！!？?…‥]/u.test(c)) {
      const beats = Math.max(1, Math.round(d / 0.15));
      for (let i = 0; i < beats; i++) out.push({ t: at + (d * i) / beats, tag: 'open' }, { t: at + (d * (i + 0.6)) / beats, tag: 'closed' });
    }
    at += d;
  }
  return out.filter((k) => k.t < duration);
}
