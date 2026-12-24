// 収録した声の割り当て表の中身（画面なし・Node で試験できる）。自動の割り当て（voices-bulk.ts）の上に、手で直した所を重ねる。
// 仕様 docs/assetmaker/pro-ui-spec.md §11.2。
import type { SpeechSpan } from '../voice/types.ts';
import type { SceneProject } from './types.ts';
import { matchRecordings, matchSpans } from './voices-bulk.ts';
import type { MatchWhy } from './voices-bulk.ts';

/** voiced = もう声が付いている。cut = 何番目のカットか（1 から）。 */
export interface BulkLine { cutId: string; id: string; text: string; speaker: string; cut: number; voiced: boolean }
/** 割り当てる音 1 つ: ファイル（番号）の from〜to 秒。切り分けない時は、ファイル全部。 */
export interface Piece { file: number; from: number; to: number }
export interface BulkRow { line: number; piece: Piece | null; why: MatchWhy | 'hand' | null }
/** 音の出どころ: ファイルを 1 本ずつ・1 本の録音を間で切った区間。 */
export type BulkSource = { kind: 'files'; files: readonly { name: string; duration: number }[] } | { kind: 'split'; spans: readonly SpeechSpan[] };
/**
 * 表の中で手で直した所（行は、BulkLine の番号）。区間は時刻で覚えるので、切り直しても付いてくる。
 * hand = 選び直した行（null = 付けない）・skip = 録っていないセリフ（下の音を 1 つずつ下へ）・drop = 使わない音。
 */
export interface BulkEdits { hand: ReadonlyMap<number, Piece | null>; skip: ReadonlySet<number>; drop: readonly Piece[] }
export const NO_EDITS: BulkEdits = { hand: new Map(), skip: new Set(), drop: [] };
export const edited = (e: BulkEdits): boolean => e.hand.size + e.skip.size + e.drop.length > 0;

/** 文のあるセリフ全部（カットの順・時刻の順）。 */
export function bulkLines(p: SceneProject): BulkLine[] {
  return p.cuts.flatMap((c, i) => c.lines.filter((l) => l.text.trim()).map((l) => ({ cutId: c.id, id: l.id, text: l.text, speaker: l.speaker, cut: i + 1, voiced: l.soundId !== null })));
}
export const pieceKey = (x: Piece): string => `${x.file}|${x.from.toFixed(3)}|${x.to.toFixed(3)}`;
export const samePiece = (a: Piece | null, b: Piece | null): boolean => a === b || (!!a && !!b && pieceKey(a) === pieceKey(b));

/** これより短い切れ端は、音に数えない（区間の前後に足した余りなど。秒）。 */
const SCRAP = 0.2;
/** 区間から、もう決めた所と捨てた所を引く。 */
function without(spans: readonly SpeechSpan[], used: readonly SpeechSpan[]): SpeechSpan[] {
  let list = spans.map((s) => ({ from: s.from, to: s.to }));
  for (const u of used) list = list.flatMap((s) => (u.to <= s.from || u.from >= s.to ? [s] : [{ from: s.from, to: u.from }, { from: u.to, to: s.to }].filter((x) => x.to - x.from >= SCRAP)));
  return list;
}

/** 表の行（on が真のセリフだけ・上から）。 */
export function bulkRows(lines: readonly BulkLine[], on: (line: number) => boolean, source: BulkSource, e: BulkEdits): BulkRow[] {
  const act = lines.map((_, i) => i).filter(on); const rows = new Map<number, BulkRow>();
  const put = (line: number, piece: Piece | null, why: BulkRow['why']): void => { rows.set(line, { line, piece, why }); };
  const hands = [...e.hand].filter(([line]) => on(line));
  for (const [line, piece] of hands) put(line, piece, 'hand');
  for (const line of act) if (e.skip.has(line) && !rows.has(line)) put(line, null, 'hand');
  const used = [...hands.flatMap(([, piece]) => (piece ? [piece] : [])), ...e.drop];

  if (source.kind === 'split') {
    const free = act.filter((i) => !rows.has(i)); const pool = without(source.spans, used);
    for (const { line, span } of matchSpans(free.length, pool)) {
      // もう決めた所をまたいでつながった時は、その手前まで（残りは、使っていない音になる）
      const wall = Math.min(span.to, ...used.map((u) => u.from).filter((t) => t > span.from));
      put(free[line], { file: 0, from: span.from, to: Math.max(...pool.filter((x) => x.from >= span.from && x.to <= wall).map((x) => x.to)) }, 'order');
    }
  } else {
    const { files } = source; const taken = new Set(used.map((x) => x.file)); const whole = (f: number): Piece => ({ file: f, from: 0, to: files[f].duration });
    // 表に出していないセリフ（もう声がある物）の文が名前に入っている音は、ほかのセリフへ回さない
    const hits = act.length < lines.length ? matchRecordings(lines, files).filter((m) => m.why === 'text') : []; const late = hits.filter((m) => !on(m.line)).map((m) => m.file); const away = new Set(late);
    // ただし、同じくらい合うセリフが表に空いていれば、そちらの物（同じ文が 2 回出る台本で、1 つ目にもう声がある時）
    const open = act.filter((i) => !hits.some((m) => m.line === i));
    if (late.length) for (const m of matchRecordings([...open.map((i) => lines[i]), ...lines.filter((_, i) => !on(i))], late.map((f) => files[f]))) if (m.why === 'text' && m.line < open.length) away.delete(late[m.file]);
    const ids = files.map((_, f) => f).filter((f) => !away.has(f));
    const auto = matchRecordings(act.map((i) => lines[i]), ids.map((f) => files[f])).map((m) => ({ line: act[m.line], file: ids[m.file], why: m.why }));
    for (const m of auto) if (m.why !== 'order' && !rows.has(m.line) && !taken.has(m.file)) { put(m.line, whole(m.file), m.why); taken.add(m.file); }
    // 並びの順に当てた分は、手で直した後の残りを上から詰める
    const matched = new Set(auto.map((m) => m.file));
    const rest = auto.length < act.length ? [] : ids.filter((f) => !matched.has(f)).sort((a, b) => files[a].name.localeCompare(files[b].name, 'ja', { numeric: true }));
    const queue = [...auto.filter((m) => m.why === 'order').map((m) => m.file), ...rest].filter((f) => !taken.has(f));
    for (const line of act) if (!rows.has(line)) { const f = queue.shift(); if (f !== undefined) put(line, whole(f), 'order'); }
  }
  return act.map((line) => rows.get(line) ?? { line, piece: null, why: null });
}

/** 行の音を選び直す（null = 付けない）。ほかの行は動かない。ほかの行が使っている音を選んだら、入れ替える。 */
export function pickPiece(rows: readonly BulkRow[], e: BulkEdits, line: number, piece: Piece | null): BulkEdits {
  const hand = new Map(e.hand); const skip = new Set(e.skip); const old = rows.find((r) => r.line === line)?.piece ?? null;
  if (samePiece(old, piece) && (piece || hand.has(line))) return e;
  const other = piece && rows.find((r) => r.line !== line && samePiece(r.piece, piece));
  let drop = piece ? e.drop.filter((d) => !samePiece(d, piece)) : [...e.drop];
  if (other) { hand.set(other.line, old); skip.delete(other.line); } else if (old) drop = [...drop, old];
  hand.set(line, piece); skip.delete(line);
  return { hand, skip, drop };
}
/** このセリフは録っていない: 空けて、下の音を 1 つずつ下のセリフへずらす（並びの順に当てた行だけが動く）。 */
export function skipLine(e: BulkEdits, line: number): BulkEdits {
  const hand = new Map(e.hand); hand.delete(line);
  return { ...e, hand, skip: new Set(e.skip).add(line) };
}
/** この行の音は使わない（言い間違い・雑音）: 捨てて、下の音を 1 つずつ上へ詰める。 */
export function dropPiece(rows: readonly BulkRow[], e: BulkEdits, line: number): BulkEdits {
  const old = rows.find((r) => r.line === line)?.piece;
  if (!old) return e;
  const hand = new Map(e.hand); hand.delete(line);
  return { ...e, hand, drop: [...e.drop, old] };
}
/** どの行も使っていない音（選び直せるように、表の選びにも出す）。 */
export function sparePieces(rows: readonly BulkRow[], source: BulkSource, e: BulkEdits): Piece[] {
  const have = rows.flatMap((r) => (r.piece ? [r.piece] : [])); const used = new Set(have.map(pieceKey));
  const all: Piece[] = source.kind === 'files' ? source.files.map((f, i) => ({ file: i, from: 0, to: f.duration }))
    : [...new Map(e.drop.map((d) => [pieceKey(d), d])).values(), ...without(source.spans, [...have, ...e.drop]).map((s) => ({ file: 0, ...s }))].sort((a, b) => a.from - b.from);
  return all.filter((x) => !used.has(pieceKey(x)));
}
