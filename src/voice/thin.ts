// 口の間引き（docs/assetmaker/pro-contract.md §2.1 の thinMouth）。声・音素・文のどの入口も、最後にここを通る。
//
// 短い口を 1 つずつ消していくと、短い口が続く所が丸ごと消える。そこで「コマごとに、どの口を出すと元の口といちばん重なるか」を、
// 最短のコマ数を守る並びの中から 1 回で選ぶ（動的計画法）。ま・ば・ぱ行の閉じは、始まるたびに大きなほうびを付けて残す。
import { MOUTH_OPTIONS, type MouthKey, type MouthOptions, type MouthShape } from './types.ts';

/** 元の口 1 つ。次の物の t まで続く。close = 閉じる訳（lips = ま・ば・ぱ行、rest = 間。どちらも同じコマの中で優先）。 */
export interface MouthPiece { readonly t: number; readonly shape: MouthShape; readonly level: number; readonly close?: 'lips' | 'rest' }

/** 1 本の口の並びの上限（印の数）と、調べるコマの上限（60 コマで 4 時間半。ここから後は閉じる）。 */
export const MOUTH_MAX = 4000;
const COUNT_MAX = 1_000_000;
/** 開け閉めだけの絵で「開いている」とみなす開き具合。絵の選び方（半開きの絵を出す境目 = 0.5）と同じ。 */
const HALF_OPEN = 0.5;

const num = (v: unknown, low: number, high: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : or);
/** 外から来た設定を、使える設定に直す（足りない・型が違う物は標準の値）。 */
export function cleanMouthOptions(v: unknown): MouthOptions {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>; const d = MOUTH_OPTIONS;
  return {
    fps: num(o.fps, 8, 60, d.fps), hold: Math.round(num(o.hold, 1, 6, d.hold)), lead: Math.round(num(o.lead, 0, 3, d.lead)),
    lips: typeof o.lips === 'boolean' ? o.lips : d.lips, shapes: typeof o.shapes === 'boolean' ? o.shapes : d.shapes,
  };
}

// ---- 得点 -------------------------------------------------------------------------------------

const REST = 1.2; // 間と ま・ば・ぱ行の重み（ほかの口は 1）
const FADE = 0.6; // 形が同じで開き具合だけ違う時に、差 1 あたり引く分
const TURN = 0.1; // 形を変える手間（コマ）。ほとんど差が無い切り替えをしない
const STIR = 0.15; // 形はそのままで、開き具合だけ変える手間
const LIPS = 2; // ま・ば・ぱ行で閉じ始めるほうび（最短のコマ 1 つあたり。長く閉じる設定でも、となりの口に負けない）
const EVEN = 1e-3; // 同点の時の決め手（長い方のとなりへ吸わせる）

interface Piece { from: number; to: number; state: number; close?: 'lips' | 'rest' }
/** 口の状態。0 = 閉じ、1〜 = 開いた口（形と開き具合の組）。 */
interface State { shape: MouthShape; level: number }
const CLOSED: State = { shape: 'n', level: 0 };

const SHAPES = new Set<unknown>(['a', 'i', 'u', 'e', 'o', 'n']);
/** 壊れた物を除き、時刻の順に並べ、状態の番号へ直す。時刻の単位はコマ（先に動かす分だけ早めておく）。turns = 開いたまま形が変わる所（開け閉めだけの時に使う）。 */
function prepare(frames: readonly MouthPiece[], o: MouthOptions, end: number): { pieces: Piece[]; states: State[]; turns: number[] } {
  const fine = end > COUNT_MAX / 5 ? 5 : 20; // 開き具合の刻み（とても長い声では、覚えておく量を減らすために粗くする）
  const list = frames.filter((f) => f && Number.isFinite(f.t) && SHAPES.has(f.shape)); let sorted = true;
  for (let i = 1; i < list.length; i++) if (list[i].t < list[i - 1].t) sorted = false;
  if (!sorted) list.sort((a, b) => a.t - b.t);
  const states: State[] = [CLOSED]; const index = new Map<string, number>(); const pieces: Piece[] = []; const turns: number[] = [];
  const put = (from: number, to: number, state: number, close?: 'lips' | 'rest'): void => {
    const last = pieces[pieces.length - 1];
    if (!(to > from)) return;
    if (last && last.state === state && last.close === close && close !== 'lips') last.to = to; else pieces.push({ from, to, state, close });
  };
  const at = (t: number): number => Math.min(end, t * o.fps) - o.lead;
  put(-o.lead, list.length ? at(list[0].t) : end - o.lead, 0, 'rest');
  list.forEach((f, i) => {
    const from = Math.max(-o.lead, at(f.t)); const to = i + 1 < list.length ? at(list[i + 1].t) : end - o.lead;
    const level = Math.min(1, Math.max(1 / fine, Math.round((Number.isFinite(f.level) ? f.level : 1) * fine) / fine));
    if (f.shape === 'n') return put(from, to, 0, f.close);
    if (!o.shapes && level < HALF_OPEN) return put(from, to, 0);
    const state: State = o.shapes ? { shape: f.shape, level } : { shape: 'a', level: 1 }; const id = `${state.shape}${state.level}`;
    let k = index.get(id); if (k === undefined) { k = states.length; states.push(state); index.set(id, k); }
    if (i > 0 && to > from && (list[i - 1].shape !== f.shape || list[i - 1].level !== f.level)) turns.push(from);
    put(from, to, k);
  });
  put(end - o.lead, Math.ceil(end) + 1, 0, 'rest'); // 声の後は閉じる
  return { pieces, states, turns };
}

/** コマ k（0〜count−1）に口 s を出した時の得点を row に入れる。cursor は、そのコマに掛かる最初の口の番号（返り値 = 次のコマの分）。 */
function scoreFrame(k: number, cursor: number, pieces: readonly Piece[], states: readonly State[], row: Float64Array): number {
  row.fill(0); let i = cursor;
  while (i < pieces.length && pieces[i].to <= k) i++;
  const first = i;
  for (; i < pieces.length && pieces[i].from < k + 1; i++) {
    const p = pieces[i]; const share = Math.min(k + 1, p.to) - Math.max(k, p.from); const own = states[p.state];
    if (p.state === 0) row[0] += share * (p.close ? REST : 1);
    else for (let s = 1; s < states.length; s++) if (states[s].shape === own.shape) row[s] += share * (1 - FADE * Math.abs(states[s].level - own.level));
    // 消える口は、前後の長い方へ（同じ長さなら開いた口、次に前）
    const a = pieces[i - 1]; const b = pieces[i + 1]; const la = a ? a.to - a.from : 0; const lb = b ? b.to - b.from : 0;
    if (a) row[a.state] += share * EVEN * (la / (la + lb) + (a.state ? 0.02 : 0) + 0.01);
    if (b) row[b.state] += share * EVEN * (lb / (la + lb) + (b.state ? 0.02 : 0));
  }
  return first;
}

/**
 * ま・ば・ぱ行の閉じを j コマ目から始めた時の、当たり具合（0〜1）。いちばん重なる所（同じなら早い方）で 1、離れるほど小さい（1 つの音で 2 回閉じない）。
 * 「んま」「、ま」のように閉じが続く所は、ひと続きの閉じとして数える（途中で開き直したり、「ま」まで待って閉じたりしない）。
 */
function lipStarts(pieces: readonly Piece[], count: number, short: number): Float64Array {
  const gain = new Float64Array(count + 1);
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i].state !== 0) continue;
    const { from } = pieces[i]; let to = -Infinity; // 続いている閉じの始まりと、その中の最後の ま・ば・ぱ行の終わり
    for (; i < pieces.length && pieces[i].state === 0; i++) if (pieces[i].close === 'lips') to = pieces[i].to;
    if (!(to > from)) continue;
    const over = (j: number): number => Math.max(0, Math.min(j + short, to) - Math.max(j, from));
    const low = Math.max(0, Math.floor(from) - short + 1); const high = Math.min(count - short, Math.ceil(to) - 1);
    let best = 0; let at = low;
    for (let j = low; j <= high; j++) if (over(j) > best + 1e-9) { best = over(j); at = j; }
    if (best > 0) for (let j = low; j <= high; j++) gain[j] = Math.max(gain[j], (over(j) / best) ** 2 * 0.5 ** Math.abs(j - at));
    if (best > 0 && at > low && at - from >= 0.5) gain[at - 1] = 1; // 1 つ前のコマも半分から後ろが閉じなら、そこから閉じてもよい
  }
  return gain;
}

// ---- 選ぶ --------------------------------------------------------------------------------------

/** 得点がいちばん高い並び（コマごとの口の番号）。開いた口は hold コマ、閉じは hold コマ（ま・ば・ぱ行は hold − 1）以上続く。終わりは必ず閉じる。 */
function choose(pieces: readonly Piece[], states: readonly State[], count: number, hold: number): Uint8Array {
  // 番号 S = 「ま・ば・ぱ行で閉じた口」（出る絵は 0 と同じ。最短だけが違う）
  const S = states.length; const short = Math.max(1, hold - 1); const lips = lipStarts(pieces, count, short); const span = hold + 1;
  const least = (s: number): number => (s === S ? short : hold);
  const shapeOf = states.map((s) => 'naiueo'.indexOf(s.shape)); shapeOf.push(0);
  const sums = new Float64Array(span * (S + 1)); // 得点の足し上げ（直近 hold + 1 コマ分だけ持つ）
  const enter = new Float64Array(span * (S + 1)); const from = new Uint8Array((count + 1) * (S + 1)); // j コマ目から口 s を始める時の、それまでの最高点と、その前の口
  const began = new Uint8Array((count + 1) * (S + 1)); // 1 = 最短の長さでちょうど始まった、0 = 前のコマの続き
  let now = new Float64Array(S + 1).fill(-Infinity); const row = new Float64Array(S); let cursor = 0;
  let end = -Infinity; let endAt = 0; let endFrom = 0; let tail = 0; // tail = コマ j から最後まで閉じている時の得点を、後から足すための足し上げ
  const top = new Float64Array(6); const second = new Float64Array(6); const topAt = new Int16Array(6);
  for (let k = 0; k <= count; k++) {
    // 今ここ（コマ k の頭）で口を替える時の、それまでの最高点
    if (k === 0) { enter.fill(0, 0, S + 1); end = 0; } else {
      top.fill(-Infinity); second.fill(-Infinity); topAt.fill(-1);
      for (let s = 0; s <= S; s++) { const h = shapeOf[s]; const v = now[s]; if (v > top[h]) { second[h] = top[h]; top[h] = v; topAt[h] = s; } else if (v > second[h]) second[h] = v; }
      let one = -1; let two = -1; // 形ごとの最高点の、1 番と 2 番
      for (let h = 0; h < 6; h++) { if (one < 0 || top[h] > top[one]) { two = one; one = h; } else if (two < 0 || top[h] > top[two]) two = h; }
      const base = (k % span) * (S + 1);
      for (let s = 0; s <= S; s++) {
        const h = shapeOf[s]; const other = h === one ? two : one; let v = top[other] - TURN; let prev = topAt[other];
        if (h !== 0 && topAt[h] >= 0) {
          const same = topAt[h] === s ? second[h] : top[h];
          if (same - STIR > v) { v = same - STIR; prev = topAt[h] === s ? secondAt(now, shapeOf, h, s) : topAt[h]; }
        }
        enter[base + s] = v; from[k * (S + 1) + s] = prev < 0 ? 0 : prev;
      }
      let best = -Infinity; let bestAt = 0;
      for (let s = 1; s < S; s++) if (now[s] > best) { best = now[s]; bestAt = s; }
      if (k < count && best - TURN - tail > end) { end = best - TURN - tail; endAt = k; endFrom = bestAt; }
    }
    if (k === count) break;
    cursor = scoreFrame(k, cursor, pieces, states, row); tail += row[0];
    const next = new Float64Array(S + 1); const a = (k % span) * (S + 1); const b = ((k + 1) % span) * (S + 1);
    const flags = (k + 1) * (S + 1);
    for (let s = 0; s <= S; s++) {
      const g = s === S ? row[0] : row[s]; const m = least(s); const j = k + 1 - m;
      let v = now[s] + g;
      const total = sums[a + s] + g;
      if (j >= 0 && (s < S || lips[j] > 0)) {
        const c = (j % span) * (S + 1);
        const fresh = enter[c + s] + total - sums[c + s] + (s === S ? LIPS * short * lips[j] : 0);
        if (fresh > v) { v = fresh; began[flags + s] = 1; }
      }
      next[s] = v; sums[b + s] = total;
    }
    now = next;
  }
  // 後ろからたどる
  const out = new Uint8Array(count);
  const closed = Math.max(now[0], now[S]); let k = count; let s = now[S] > now[0] ? S : 0;
  if (!(closed >= end + tail)) { out.fill(0, endAt, count); k = endAt; s = endFrom; }
  while (k > 0) {
    const m = least(s); let start = k;
    while (!began[start * (S + 1) + s]) { start--; if (start <= 0) return out; }
    start -= m; out.fill(s === S ? 0 : s, start, k);
    if (start <= 0) break;
    s = from[start * (S + 1) + s]; k = start;
  }
  return out;
}
/** 同じ形の中で、s のほかにいちばん点の高い口。 */
function secondAt(now: Float64Array, shapeOf: readonly number[], h: number, s: number): number {
  let best = -1;
  for (let q = 0; q < now.length; q++) if (q !== s && shapeOf[q] === h && (best < 0 || now[q] > now[best])) best = q;
  return best;
}

/** 開け閉めだけの時に、開いたまま固まって見えないよう、母音の変わり目で小さく閉じる（開いた所も閉じた所も hold コマ以上を守る）。 */
function flap(pick: Uint8Array, turns: readonly number[], hold: number): void {
  let from = 0; // 今の開いた口の始まり
  for (const x of turns) {
    const c = Math.round(x) - (hold >> 1);
    if (c < hold || c + 2 * hold > pick.length || !pick[c]) continue;
    from = Math.max(from, 0); let a = c; while (a > from && pick[a - 1]) a--;
    let b = c; while (b < pick.length && b < c + 2 * hold && pick[b]) b++;
    if (c - a >= hold && b - c >= 2 * hold) { pick.fill(0, c, c + hold); from = c + hold; }
  }
}

/**
 * 口の列 → 画面のコマにそろえた印。frames の 1 つは、次の t まで続く（最後の物は duration まで）。
 * 決まり: 時刻はコマの頭・昇順・頭は必ず 0・開いた口は hold コマ以上（ま・ば・ぱ行の閉じは hold − 1 コマ以上）・lead コマ早める・終わりは必ず閉じる・
 * 開き具合は 0.05 刻み・同じ口は 1 つにまとめる。shapes が false なら、開きと閉じだけ。
 */
export function thinMouth(frames: readonly MouthPiece[], duration: number, o?: Partial<MouthOptions>): MouthKey[] {
  const q = cleanMouthOptions({ ...MOUTH_OPTIONS, ...o }); const long = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const end = Math.min(COUNT_MAX, long * q.fps); const count = Math.max(1, Math.ceil(end - 1e-6));
  const { pieces, states, turns } = prepare(frames, q, end);
  for (let hold = q.hold; ;) { // 印が多すぎる時は、最短のコマ数を延ばして選び直す
    const pick = choose(pieces, states, count, hold); const keys: MouthKey[] = [];
    if (!q.shapes) flap(pick, turns, hold);
    for (let k = 0; k < count; k++) {
      if (k > 0 && pick[k] === pick[k - 1]) continue;
      const t = k / q.fps; const { shape, level } = states[pick[k]];
      const tag = pick[k] === 0 ? 'closed' : 'open';
      keys.push(q.shapes ? { t, tag, shape, level } : { t, tag });
    }
    if (keys.length <= MOUTH_MAX) return keys;
    hold = Math.max(hold + 1, Math.ceil((hold * keys.length) / MOUTH_MAX));
  }
}
