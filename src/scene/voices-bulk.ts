// 収録した声をまとめて割り当てる計算: ファイルの名前からセリフを当てる・1 本の長い録音を間で切って順に当てる。
// DOM なし・Node で試験できる。契約は docs/assetmaker/pro-contract.md §7.5。
import type { SpeechSpan } from '../voice/types.ts';

/** 当てた訳: text = 名前に入っている文・number = 名前の番号・order = 並びの順。 */
export type MatchWhy = 'text' | 'number' | 'order';
export interface RecordingMatch { line: number; file: number; why: MatchWhy }

/** 途中で切れた文として当てる長さと、名前のどこかに入っている文として当てる長さ（字）。 */
const CUT_MIN_CHARS = 6;
const INSIDE_MIN_CHARS = 4;
/** 文の当たりの強さ: 全部同じ > 途中まで同じ（長いほど強い）> 名前のどこかに入っている（長いほど強い）。 */
const EXACT = 2000;
const HEAD = 1000;

const chars = (s: string): number => [...s].length;
/** 比べるための文: 全角半角・大小・濁点の持ち方をそろえ、空白と句読点と記号を抜く。 */
const fold = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\p{C}]/gu, '');
const onlyDigits = (s: string): boolean => /^\d*$/.test(s);

interface FileName {
  /** 拡張子と置き場所を除いた名前（全角半角をそろえた物）。 */
  base: string;
  /** 文が入っていそうな所（全体・「_」より後ろ・それぞれ先頭の番号を除いた物）。 */
  parts: readonly string[];
  whole: string;
  /** 「001_名前（スタイル）_文」の形（VOICEVOX・AivisSpeech）。文の所がはっきりしているので、ほかの所は見ない。 */
  shaped: boolean;
  /** 名前の中の数字（左から）。 */
  numbers: readonly number[];
}
function readName(name: string): FileName {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{1,5}$/i, '').normalize('NFKC').toLowerCase();
  const text = base.replace(/\s*\(\d+\)$/, '').split('_'); // 「こんにちは (1)」= 同じ名前の写し
  const tails = text.map((_, i) => text.slice(i).join('_'));
  const parts = [...new Set([...tails, ...tails.map((s) => s.replace(/^\d+/, ''))].map(fold))].filter((s) => !onlyDigits(s));
  return { base, parts, whole: fold(base), shaped: /^\d+_[^_]*\([^)]*\)_/.test(base), numbers: [...base.matchAll(/\d+/g)].map((m) => Number(m[0])) };
}
/** 名前の並び（数字は大きさで比べる）。 */
function natural(a: string, b: string): number {
  const x = a.match(/\d+|\D+/g) ?? []; const y = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = onlyDigits(x[i]) && onlyDigits(y[i]) ? Number(x[i]) - Number(y[i]) : x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0;
    if (d) return d;
  }
  return x.length - y.length;
}
/** 番号の付いた名前があれば名前の順・無ければ渡された順。 */
const inOrder = (files: readonly number[], names: readonly FileName[]): number[] => (files.some((f) => names[f].numbers.length) ? [...files].sort((a, b) => natural(names[a].base, names[b].base) || a - b) : [...files]);

function textScore(text: string, f: FileName): number {
  if (onlyDigits(text)) return 0;
  let best = 0;
  for (const part of f.parts) {
    if (part === text) return EXACT;
    if (chars(part) >= CUT_MIN_CHARS && text.startsWith(part)) best = Math.max(best, HEAD + chars(part));
  }
  return best || (!f.shaped && chars(text) >= INSIDE_MIN_CHARS && f.whole.includes(text) ? chars(text) : 0);
}

/**
 * ファイル → セリフ。名前に入っている文 → 番号 → 並びの順に当てる。1 つのセリフに 1 つだけ（同じ文が続けば、番号の若い順に上から）。
 * 番号は、残ったファイルの番号が 1 つも重ならず、全部がセリフの数に収まる時だけ信じる（録音機の通し番号や日付は、並びの順になる）。
 */
export function matchRecordings(lines: readonly { cutId: string; id: string; text: string; speaker: string }[], files: readonly { name: string; duration: number }[]): RecordingMatch[] {
  const names = files.map((f) => readName(f.name)); const texts = lines.map((l) => fold(l.text)); const who = lines.map((l) => fold(l.speaker));
  const all = files.map((_, i) => i); const rank = new Map(inOrder(all, names).map((f, i) => [f, i]));
  const out: RecordingMatch[] = []; const usedLine = new Set<number>(); const usedFile = new Set<number>();
  const put = (line: number, file: number, why: MatchWhy): void => { out.push({ line, file, why }); usedLine.add(line); usedFile.add(file); };

  // ---- 文 ----
  const pairs: { line: number; file: number; score: number }[] = [];
  texts.forEach((t, line) => names.forEach((f, file) => {
    const s = textScore(t, f);
    if (s) pairs.push({ line, file, score: s + (who[line] && f.whole.includes(who[line]) ? 0.5 : 0) }); // 同じ文なら、話す人の名前が入っている方
  }));
  pairs.sort((a, b) => b.score - a.score || rank.get(a.file)! - rank.get(b.file)! || a.line - b.line);
  for (const m of pairs) if (!usedLine.has(m.line) && !usedFile.has(m.file)) put(m.line, m.file, 'text');
  // 文は当たったのに、そのセリフがもう埋まっている（録り直しの残り）: 関係のないセリフには回さない
  for (const m of pairs) if (m.score >= HEAD) usedFile.add(m.file);

  // ---- 番号 ----
  const rest = all.filter((f) => !usedFile.has(f));
  // 番号の無い元の名前は、続きの番号の 1 つ前: 「録音」「録音 (1)」は 0 番・「録音」「録音 (2)」「録音 (3)」は 1 番
  const numbersOf = (f: number): readonly number[] => {
    const kin = names[f].numbers.length ? [] : rest.filter((o) => o !== f && names[o].base.startsWith(names[f].base));
    return kin.length ? [Math.min(...kin.map((o) => names[o].numbers[0] ?? 1)) === 2 ? 1 : 0] : names[f].numbers;
  };
  const numbered = rest.filter((f) => numbersOf(f).length);
  const anchors = out.map((m) => ({ line: m.line, numbers: names[m.file].numbers }));
  for (let k = 0; numbered.length && k < Math.min(...numbered.map((f) => numbersOf(f).length)); k++) {
    const values = numbered.map((f) => numbersOf(f)[k]);
    // 文で当たった物があれば、その番号とセリフのずれに合わせる（ずれがそろわない番号は信じない）
    const shifts = new Set(anchors.filter((a) => a.numbers.length > k).map((a) => a.line - a.numbers[k]));
    if (shifts.size > 1) continue;
    const shift = shifts.size ? [...shifts][0] : values.includes(0) ? 0 : -1;
    const to = values.map((v) => v + shift);
    if (new Set(to).size < to.length || to.some((l) => l < 0 || l >= lines.length || usedLine.has(l))) continue;
    numbered.forEach((f, i) => put(to[i], f, 'number'));
    break;
  }

  // ---- 並びの順 ----
  const free = lines.map((_, i) => i).filter((l) => !usedLine.has(l));
  inOrder(rest.filter((f) => !usedFile.has(f)), names).slice(0, free.length).forEach((f, i) => put(free[i], f, 'order'));
  return out.sort((a, b) => a.line - b.line);
}

/**
 * 1 本の長い録音の「しゃべっている所」を、上のセリフから順に当てる。区間がセリフより多い時は、間の短い所からつないで数を合わせる
 * （1 つのセリフの中の息つぎ）。少ない時は、ある分だけ。
 * walls = またいではいけない所（もう別のセリフに決めた区間など）。それをはさむ 2 つはつながない。つなげずに余った後ろの区間は、当てない。
 */
export function matchSpans(lines: number, spans: readonly SpeechSpan[], walls: readonly SpeechSpan[] = []): { line: number; span: SpeechSpan }[] {
  const real = (s: SpeechSpan): boolean => Number.isFinite(s.from) && Number.isFinite(s.to) && s.to > s.from;
  const list = spans.filter(real).map((s) => ({ from: s.from, to: s.to })).sort((a, b) => a.from - b.from); const shut = walls.filter(real);
  if (!(lines >= 1)) return [];
  /** i 番目と次の間（秒）。間に、またいではいけない所が在れば Infinity。 */
  const gap = (i: number): number => (shut.some((w) => w.from < list[i + 1].from && w.to > list[i].to) ? Infinity : list[i + 1].from - list[i].to);
  const gaps = list.slice(1).map((_, i) => gap(i)); // 1 回だけ数えて、つないだ所だけ数え直す（表を描くたびに呼ばれる。つなぐたびに全部を数え直すと、1,500 個に分かれた録音で 0.4 秒かかる）
  while (list.length > lines) {
    let at = 0;
    for (let i = 1; i < gaps.length; i++) if (gaps[i] < gaps[at] - 1e-9) at = i;
    if (gaps[at] === Infinity) break;
    list.splice(at, 2, { from: list[at].from, to: Math.max(list[at].to, list[at + 1].to) }); gaps.splice(at, 1);
    if (at < gaps.length) gaps[at] = gap(at);
  }
  return list.slice(0, lines).map((span, line) => ({ line, span }));
}
