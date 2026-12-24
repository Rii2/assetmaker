// 読みの割り当て（docs/assetmaker/pro-contract.md §2.1 の alignReading）: 並びだけの音素を、声の音へ左から右に当てる。
//
// 音の仲間（母音 5 つ・鼻の音・息の音・止めの音…）ごとに「この枠がその音らしくない度合い」を出し、長さの癖と合わせて、
// 全体の合計がいちばん小さくなる切れ目を 1 回で選ぶ（動的計画法・刻み 10 ms）。当てた結果で見本をその声に寄せ直して、3 回くり返す。
import { clearFrames, listen, type Heard } from './analyze.ts';
import { COEFS, STEP, cepstrum, quantile, smear, type Frames } from './dsp.ts';
import { fitVoice, isVowel, tractSpectrum, VOWELS } from './profile.ts';
import type { Phone, Reading, VowelProfile } from './types.ts';

// ---- 音の仲間 ----------------------------------------------------------------------------------

/** 仲間の番号。0〜4 = 母音（a i u e o）。 */
const HUM = 5; const BAR = 6; const GLIDE = 7; const BUZZ = 8; const HISS = 9; const HUSH = 10; const STOP = 11; const BREATH = 12; const REST = 13; const KINDS = 14;
/** 音素 → 仲間・よくある長さ・最短・最長（10 ms 単位）。 */
type Sound = readonly [kind: number, usual: number, least: number, most: number];
const SOUNDS: Readonly<Record<string, Sound>> = {
  N: [HUM, 8, 4, 25], m: [HUM, 6, 2, 11], my: [HUM, 7, 2, 13], n: [HUM, 5, 2, 10], ny: [HUM, 7, 2, 13],
  b: [BAR, 5, 2, 10], by: [BAR, 6, 2, 12], d: [BAR, 4, 2, 8], dy: [BAR, 5, 2, 11], g: [BAR, 4.5, 2, 9], gy: [BAR, 5.5, 2, 12], gw: [BAR, 5.5, 2, 12], v: [BAR, 5, 2, 12],
  r: [GLIDE, 2.7, 2, 5], ry: [GLIDE, 4, 2, 9], w: [GLIDE, 4.5, 2, 10], y: [GLIDE, 5, 2, 11], z: [BUZZ, 6.5, 2, 12], j: [BUZZ, 7, 2, 13],
  s: [HISS, 9, 3, 15], ts: [HISS, 8, 3, 15], sh: [HUSH, 9.5, 3, 15], ch: [HUSH, 8, 3, 15], hy: [HUSH, 7, 2, 14], h: [BREATH, 6, 2, 12], f: [BREATH, 7, 2, 14],
  cl: [STOP, 11, 4, 35], k: [STOP, 6, 2, 13], ky: [STOP, 7, 2, 15], kw: [STOP, 7, 2, 15], t: [STOP, 5.5, 2, 12], ty: [STOP, 6, 2, 14], p: [STOP, 6, 2, 13], py: [STOP, 7, 2, 15],
};
const OTHER: Sound = [GLIDE, 5, 2, 14];
/** 声帯が震えない子音。これにはさまれた i・u は、息だけになることが多い（「です」「した」）。 */
const isHard = (p: string | undefined): boolean => p !== undefined && /^(k|ky|kw|s|sh|t|ch|ts|ty|h|hy|f|p|py)$/.test(p);

/** 仲間ごとの様子: 大きさ（その声の上から何 dB）・声帯の震え・1.2 kHz より下の割合・くぼみの深さ（dB）。それぞれ、真ん中と広がり。 */
const MANNER: readonly (readonly number[])[] = [
  ...VOWELS.map(() => [-5, 9, 0.85, 0.35, 0.8, 0.35, 0, 4]),
  [-12, 9, 0.85, 0.2, 0.98, 0.06, -7, 5], [-18, 10, 0.8, 0.25, 0.96, 0.1, -12, 6], [-10, 9, 0.8, 0.25, 0.85, 0.2, -4.5, 4], [-17, 9, 0.5, 0.3, 0.5, 0.3, -12, 6],
  [-24, 9, 0.2, 0.2, 0.1, 0.15, -15, 12], [-20, 9, 0.2, 0.2, 0.1, 0.15, -12, 12], [-34, 10, 0.4, 0.35, 0.5, 0.4, -25, 12], [-20, 8, 0.4, 0.3, 0.5, 0.35, -12, 8], [-50, 6, 0.4, 0.4, 0.5, 0.5, -25, 1e6],
];
/** 鼻の音（ま・な行・ん）の音色: 低い所に大きな山が 1 つ・上は弱く、ぼやける。 */
const HUM_SOUND = ((): Float64Array => { const c = new Float64Array(COEFS); cepstrum(smear(tractSpectrum([270, 1100, 2300, 3300], { gap: 1000, tilt: 1.7, wide: 3 }), 300), c); return c; })();

const PASSES = 3; const SHARP = 0.35; const LONG = 1.2; const BRIEF = 2; const TURN = 0.6; const GAP = 5;
const STRETCH = 15; // 子音の上限（枠 = 150 ms）。ゆっくりした声でも、ここまでしか延ばさない（ん・っ は別）
const TIMBRE = [3, 2.2, 1.8, 1.5, 1.5, 1.5, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2]; // 音色の広がり（標準の見本の時）
const sq = (x: number): number => x * x;

// ---- 枠ごとの「らしくなさ」---------------------------------------------------------------------

interface Voice { f: Frames; level: Float64Array; dip: Float64Array; change: Float64Array; restLevel: number; spread: readonly number[] }
/** 大きさ（その声の上から何 dB）・くぼみ（前後 0.12 秒の山から何 dB 低いか）・音色の変わり目。 */
function describe(f: Frames, voiced: ArrayLike<number>, spread: readonly number[]): Voice {
  // 声の上は全体の 95% の点。ほとんど静かな録音（声が 1/4 より短い）では、そこが静けさの大きさになってしまうので、声のある所の 80% の点を下限にする
  const db = Float64Array.from(f.rms, (r) => 20 * Math.log10(r + 1e-7)); const top = Math.max(quantile(db, 0.95), quantile(db.filter((_, k) => voiced[k] === 1), 0.8));
  const restLevel = Math.max(-50, Math.max(top - 60, quantile(db, 0.06)) - top);
  const level = db.map((d) => Math.max(-50, d - top));
  const dip = level.map((e, k) => {
    let a = -99; let b = -99;
    for (let i = 0; i <= 12; i++) { if (k >= i) a = Math.max(a, level[k - i]); if (k + i < f.n) b = Math.max(b, level[k + i]); }
    return e - Math.max(-30, Math.min(a, b));
  });
  const change = new Float64Array(f.n + 1);
  for (let k = 2; k < f.n - 2; k++) {
    let s = 0; for (let i = 0; i < COEFS; i++) s += sq((f.c[(k + 2) * COEFS + i] - f.c[(k - 2) * COEFS + i]) / spread[i]);
    change[k] = Math.min(3, s / COEFS + sq((level[k + 2] - level[k - 2]) / 8) / 2);
  }
  return { f, level, dip, change, restLevel, spread };
}

interface Models { timbre: Float64Array; manner: number[][] } // timbre = 仲間 0〜5 × 12
/** 仲間ごとの費用の足し上げ（[仲間][k] = 0〜k−1 枠の合計）。 */
function costs(v: Voice, m: Models): Float64Array[] {
  const { f, level, dip } = v; const out = Array.from({ length: KINDS }, () => new Float64Array(f.n + 1)); const near = new Float64Array(HUM + 1);
  for (let k = 0; k < f.n; k++) {
    let best = Infinity; let all = 0;
    for (let c = 0; c <= HUM; c++) {
      let s = 0; for (let i = 0; i < COEFS; i++) s += sq((f.c[k * COEFS + i] - m.timbre[c * COEFS + i]) / v.spread[i]);
      near[c] = (s * SHARP) / 2 / (c === HUM ? 2.56 : 1); if (c < HUM) best = Math.min(best, near[c]);
    }
    for (let c = 0; c < HUM; c++) all += Math.exp(best - near[c]);
    const quiet = level[k] < -30 ? 0.2 : 1; // とても静かな所では、震えと低い割合は当てにならない
    for (let c = 0; c < KINDS; c++) {
      const [e, eS, t, tS, l, lS, d, dS] = m.manner[c]; const vowel = c < HUM; const mute = c === STOP || c === REST;
      const de = level[k] - e; const dt = f.tone[k] - t; const dd = dip[k] - d;
      const manner = ((mute && de < 0) || (vowel && de > 0) ? 0 : sq(de / eS)) + (t > 0.7 && dt > 0 ? 0 : sq(dt / tS) * quiet) + sq((f.low[k] - l) / lS) * quiet + ((mute && dd < 0) || (vowel && dip[k] > 0) ? 0 : sq(dd / dS));
      const cost = vowel ? Math.min(9, near[c] - best + Math.log(all)) + Math.min(3, best * 0.15) + Math.min(6, manner / 2) : Math.min(12, (c === HUM ? Math.min(6, near[c]) : 0) + manner / 2);
      out[c][k + 1] = out[c][k] + cost;
    }
  }
  return out;
}

// ---- 切れ目を選ぶ -------------------------------------------------------------------------------

/** bound = 次の音から離れない子音（後ろに、読みに書いていない間を置かない）。 */
interface Slot { p: string; kind: number; usual: number; least: number; most: number; mute: boolean; pause: boolean; bound?: boolean }
function slotsOf(reading: Reading): Slot[] {
  const at = (i: number): string | undefined => (reading[i] === 'pau' ? undefined : reading[i]);
  return reading.map((p, i): Slot => {
    if (p === 'pau') return { p, kind: REST, usual: 0, least: 1, most: 0, mute: false, pause: true };
    const low = p.toLowerCase(); const before = at(i - 1); const after = at(i + 1);
    if (isVowel(low)) {
      const mute = p !== low || ((p === 'i' || p === 'u') && isHard(before) && (after === undefined || after === 'cl' || isHard(after) || before === 's' || before === 'sh'));
      const alone = before === undefined || before === 'N' || isVowel(before.toLowerCase());
      return { p, kind: VOWELS.indexOf(low), usual: alone ? 10 : 8, least: 4, most: 70, mute, pause: false };
    }
    const known = Object.hasOwn(SOUNDS, p); const [kind, usual, least, most] = known ? SOUNDS[p] : OTHER; // hasOwn: 表に元から付いている名前（constructor など）を拾わない
    return { p, kind, usual, least, most, mute: false, pause: false, bound: known && p !== 'N' && p !== 'cl' };
  });
}

type Cut = readonly [from: number, to: number];
const WIDE = 800; const NARROW = 200; // 長い声で調べる幅（枠）: 1 回目は見込みの前後 8 秒以上、2 回目からは前の結果の前後 2 秒
const LIMIT = 65000; // 覚えておける長さ（枠・Uint16）

/** 音素ごとの [始まり, 終わり)（枠の番号）。間に合わない（声が短すぎる）時は null。before = 前の回の結果（その近くだけを調べる）。 */
function solve(v: Voice, G: readonly Float64Array[], slots: readonly Slot[], tight: number, before: readonly Cut[] | null): Cut[] | null {
  const T = v.f.n; const rest = G[REST]; const loud = Math.min(-28, v.restLevel + 12); const done = new Float64Array(T + 1); // 声のある枠の数
  for (let k = 0; k < T; k++) done[k + 1] = done[k] + (v.level[k] > loud ? 1 : 0);
  const rate = Math.min(2.5, Math.max(0.6, done[T] / Math.max(1, slots.reduce((s, x) => s + x.usual, 0)))); const soft = Math.sqrt(Math.min(1.6, rate));
  const turn = v.change.map((c, k) => (k <= 0 || k >= T ? 0 : -TURN * c)); // 音色の変わり目で切る方が得
  const reach = before ? NARROW : Math.ceil(Math.max(NARROW, Math.min(2500, 3e7 / slots.length, Math.max(WIDE, T * 0.08, 1e6 / slots.length))));
  // prev[e] = ここまでの音素が、枠 e で終わる時の、いちばん小さい費用（low〜high の外は ∞）
  let prev = new Float64Array(T + 1).fill(Infinity); let cur = new Float64Array(T + 1).fill(Infinity); const head = new Float64Array(T + 1).fill(Infinity);
  let low = 0; let high = T; for (let e = 0; e <= T; e++) prev[e] = rest[e]; // 頭の静けさは自由
  const starts: Uint16Array[] = []; const pauses: Uint16Array[] = []; const lows: number[] = []; // e で終わる時の長さと、その後の書いていない間の長さ（枠・0 = 無い）
  // この音素の終わりを調べる幅 lo〜hi。1 回目は、見込みの前後を「声のある枠」で数える。2 回目からは、前の結果の終わりの手前から、次の音素の始まりの先まで。
  // どちらも、途中の間の長さは幅に入れない（入れると、読みに書いていない長い間の、先まで届かない）。頭と終わりの静けさは調べない
  let want = 0; let left = Math.max(0, done.findIndex((n) => n > 0) - reach); let right = left; const last = Math.min(T, done.indexOf(done[T]) + reach);
  slots.forEach((s, q) => {
    want += s.usual * rate; while (left < last && done[left] < want - reach) left++; while (right < last && done[right] < want + reach) right++;
    const lo = before ? Math.max(0, before[q][1] - reach) : left; const hi = Math.min(T, before ? (before[q + 1]?.[0] ?? before[q][1]) + reach : right, (s.pause ? Math.min(low, lo) : lo) + LIMIT);
    const start = new Uint16Array(hi - lo + 1); const pause = new Uint16Array(hi - lo + 1); const cost = G[s.kind];
    if (s.pause) {
      let best = Infinity; let at = -1; let a = low;
      for (let e = Math.max(lo, low + 1); e <= hi; e++) {
        for (; a < e && a <= high; a++) if (prev[a] - rest[a] < best) { best = prev[a] - rest[a]; at = a; }
        if (at >= 0) { cur[e] = best + rest[e] + turn[e]; start[e - lo] = e - at; }
      }
    } else {
      const vowel = s.kind < HUM; const mean = s.usual * (vowel ? rate : soft); const weight = vowel ? LONG : BRIEF;
      const least = Math.max(1, Math.round(s.least * tight)); const most = Math.max(least, vowel ? Math.ceil(s.most * rate) : Math.min(Math.max(STRETCH, s.most), Math.ceil(s.most * (tight < 1 ? 1 : soft))));
      const far = vowel ? most * 5 : most; const span = new Float64Array(far + 1); // 長さの癖。とても長く伸ばした母音も、粗い刻みで受ける
      const habit = (d: number): number => weight * sq(Math.log(d / mean)) * (d > mean ? 1.5 : 1); let next = low; let old = -1; // old = far より長い母音の、いちばん良い始まり
      for (let d = least; d <= far; d++) span[d] = habit(d);
      for (let a = low; a <= high; a++) head[a] = prev[a] - cost[a];
      for (let e = Math.max(lo, low + least); e <= hi; e++) {
        let best = Infinity; let at = -1; const end = Math.min(most, e - low);
        for (let d = Math.max(least, e - high); d <= end; d++) { const c = head[e - d] + span[d]; if (c < best) { best = c; at = e - d; } }
        for (let d = most + 8; d <= far && e - d >= low; d += 8) if (e - d <= high) { const c = head[e - d] + span[d]; if (c < best) { best = c; at = e - d; } }
        if (vowel) { // far より長い所（歌や叫び）は、癖がほとんど変わらないので、始まりを 1 つだけ覚えて比べる
          for (; next < e - far && next <= high; next++) if (old < 0 || head[next] + habit(e - next) < head[old] + habit(e - old)) old = next;
          if (old >= 0 && e - old <= LIMIT) { const c = head[old] + habit(e - old); if (c < best) { best = c; at = old; } }
        }
        best += cost[e];
        if (s.mute) for (let d = Math.max(least, e - high); d <= 9 && e - d >= low; d++) { // 息だけの母音
          const a = e - d; const breath = Math.min(G[HISS][e] - G[HISS][a], G[HUSH][e] - G[HUSH][a], G[STOP][e] - G[STOP][a], G[BREATH][e] - G[BREATH][a]);
          const c = prev[a] + breath + 0.4 * d + 0.5 * sq(Math.log(d / 4)) + 0.5; if (c < best) { best = c; at = a; }
        }
        if (at >= 0) { cur[e] = best + turn[e]; start[e - lo] = e - at; }
      }
      // 読みに書いていない間（0.08 秒より長い静けさ）
      let best = Infinity; let at = -1;
      if (!s.bound) for (let e = lo + 8; e <= hi; e++) {
        const a = e - 8; if (!pause[a - lo] && cur[a] - rest[a] < best) { best = cur[a] - rest[a]; at = a; }
        if (at >= 0 && best + rest[e] + GAP < cur[e]) { cur[e] = best + rest[e] + GAP; pause[e - lo] = e - at; }
      }
    }
    starts.push(start); pauses.push(pause); lows.push(lo);
    prev.fill(Infinity, low, high + 1); [prev, cur] = [cur, prev]; low = lo; high = hi;
  });
  let end = -1; let least = Infinity; // 終わりの静けさも自由
  for (let e = low; e <= high; e++) { const c = prev[e] + rest[T] - rest[e]; if (c < least) { least = c; end = e; } }
  if (end < 0) return null;
  const out = new Array<Cut>(slots.length);
  for (let q = slots.length - 1; q >= 0; q--) {
    end -= pauses[q][end - lows[q]]; const from = end - starts[q][end - lows[q]];
    out[q] = [from, end]; end = from;
  }
  return out;
}

/** 当てた結果で、仲間ごとの見本をその声に寄せる。 */
function relearn(v: Voice, m: Models, base: Models, slots: readonly Slot[], cut: readonly Cut[]): void {
  const { f } = v; const sum = new Float64Array((HUM + 1) * COEFS); const look = Array.from({ length: KINDS }, () => new Float64Array(4)); const n = new Float64Array(KINDS);
  cut.forEach(([a, b], q) => {
    const { kind, mute } = slots[q]; if (mute) return;
    const trim = (b - a) * 0.22; const from = Math.round(a + trim); const to = Math.max(from + 1, Math.round(b - trim));
    for (let k = from; k < to && k < f.n; k++) {
      if (kind < HUM && (f.tone[k] < 0.45 || v.level[k] < -22)) continue;
      if (kind <= HUM) for (let i = 0; i < COEFS; i++) sum[kind * COEFS + i] += f.c[k * COEFS + i];
      const w = look[kind]; w[0] += v.level[k]; w[1] += f.tone[k]; w[2] += f.low[k]; w[3] += v.dip[k]; n[kind]++;
    }
  });
  const all = n.subarray(0, HUM).reduce((s, x) => s + x, 0);
  for (let i = 0; i < COEFS; i++) {
    let more = 0; for (let c = 0; c < HUM; c++) more += sum[c * COEFS + i] - n[c] * base.timbre[c * COEFS + i];
    more /= all + 10; // 5 母音に共通のずれ
    for (let c = 0; c <= HUM; c++) { const q = c * COEFS + i; m.timbre[q] = (12 * (base.timbre[q] + (c < HUM ? more : 0)) + sum[q]) / (12 + n[c]); }
  }
  for (let c = 0; c < REST; c++) for (let i = 0; i < 4; i++) m.manner[c][i * 2] = (30 * base.manner[c][i * 2] + look[c][i]) / (30 + n[c]);
}

/** 声が無い・短すぎる時: よくある長さの割合で並べるだけ。 */
function spreadOut(slots: readonly Slot[], from: number, to: number): Phone[] {
  const total = slots.reduce((s, x) => s + Math.max(1, x.usual), 0); let at = from;
  return slots.map((x) => { const d = ((to - from) * Math.max(1, x.usual)) / total; const t = at; at += d; return { p: x.p, t, d }; });
}

/** 読み（音素の並び）を声に当てる。返る数と順は読みと同じ。間の空いた所は、前の音素の終わりと次の始まりの間のすき間で分かる。 */
export function alignReading(reading: Reading, pcm: Float32Array, rate: number, profiles?: readonly VowelProfile[]): Phone[] {
  return alignHeard(reading, listen(pcm, rate, profiles), secondsOf(pcm, rate), profiles);
}
/** 声の長さ（秒）。速さが使えない値なら 0。 */
export const secondsOf = (pcm: Float32Array, rate: number): number => (rate > 0 && Number.isFinite(rate) ? pcm.length / rate : 0);

/** 下ごしらえの済んだ声に当てる。heard が null（声が聞こえない）なら、長さの割合で並べるだけ。 */
export function alignHeard(reading: Reading, heard: Heard | null, duration: number, profiles?: readonly VowelProfile[]): Phone[] {
  const slots = slotsOf(reading.filter((p) => typeof p === 'string' && p !== ''));
  if (!slots.length || !(duration > 0)) return [];
  if (!heard) return spreadOut(slots, 0, duration);
  const { f, voiced } = heard; const first = voiced.indexOf(1); const last = voiced.lastIndexOf(1);
  const fit = fitVoice(f, clearFrames(f, voiced), profiles ?? []); const spread = TIMBRE.map((s) => (fit.profile.builtin ? s : s * 0.8));
  const v = describe(f, voiced, spread); const timbre = new Float64Array((HUM + 1) * COEFS); timbre.set(fit.mean);
  for (let i = 0; i < COEFS; i++) { let shift = 0; for (let j = 0; j < 5; j++) shift += (fit.mean[j * COEFS + i] - fit.profile.mean[j][i]) / 5; timbre[HUM * COEFS + i] = HUM_SOUND[i] + shift; }
  const manner = MANNER.map((x, c) => (c === REST ? [v.restLevel, ...x.slice(1)] : [...x]));
  const base: Models = { timbre, manner }; const m: Models = { timbre: timbre.slice(), manner: manner.map((x) => [...x]) };
  let cut: Cut[] | null = null;
  for (let pass = 0; pass < PASSES; pass++) {
    const G = costs(v, m); let now: Cut[] | null = null;
    for (const tight of [1, 0.6, 0.3, 0.01]) if ((now = solve(v, G, slots, tight, cut))) break; // 声が短すぎる時は、最短の長さをゆるめる
    if (!now) break;
    cut = now; if (pass + 1 < PASSES) relearn(v, m, base, slots, cut);
  }
  if (!cut) return spreadOut(slots, Math.max(0, first - 0.5) * STEP, Math.min(duration, (last + 0.5) * STEP));
  const time = (k: number): number => Math.min(duration, Math.max(0, (k - 0.5) * STEP)); // 枠 k − 1 と k の真ん中
  return cut.map(([a, b], q) => ({ p: slots[q].p, t: time(a), d: time(b) - time(a) }));
}
