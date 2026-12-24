// 声の下ごしらえ（docs/assetmaker/pro-contract.md §2.1）: 標本化の変換・窓・FFT・メル・MFCC・大きさ。
// 自前の計算だけ。DOM も Node だけの物も使わない（ブラウザの worker でも試験でも同じ値になる）。
// 枠（frame）は 10 ms ごと。k 番目の枠の真ん中が、ちょうど k × 10 ms の所に来る。

/** 分析の速さ（Hz）・窓と刻み（サンプル）・メルの帯の数・使う係数（c1〜c12）の数。 */
export const RATE = 16000;
export const WINDOW = 1024;
export const HOP = 160;
export const BANDS = 30;
export const COEFS = 12;
/** 1 枠の秒・FFT の 1 点の幅（Hz）。 */
export const STEP = HOP / RATE;
export const BINS_HZ = RATE / WINDOW;

/** 左右などを 1 本にまとめる（平均）。長さが違えば短い方は無音とみなす。 */
export function toMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  let n = 0;
  for (const c of channels) n = Math.max(n, c.length);
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < c.length; i++) out[i] += c[i] / channels.length;
  return out;
}

// ---- 標本化の変換 ----------------------------------------------------------------------------

export interface Resampler {
  /** 続きを渡す → その分だけできた 16 kHz の音。どこで切って渡しても、つなげば同じ値。 */
  push(x: Float32Array): Float32Array;
  /** 残りを出す（この後は渡さない）。 */
  end(): Float32Array;
}

const gcd = (a: number, b: number): number => { while (b) [a, b] = [b, a % b]; return a; };
/** 0 次の変形ベッセル関数（カイザー窓に使う）。 */
function bessel(x: number): number {
  let sum = 1; let term = 1;
  for (let k = 1; k < 40 && term > sum * 1e-10; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
  return sum;
}
const LOBES = 14; const KAISER = 5.65;

/** 16 kHz への変換器。窓つき sinc で、7.7 kHz より上を先に落とす（折り返しの雑音を防ぐ）。 */
export function createResampler(rate: number): Resampler {
  const from = Math.round(rate);
  if (from === RATE) return { push: (x) => x, end: () => new Float32Array(0) };
  const g = gcd(from, RATE); const up = RATE / g; const down = from / g; // 出力 n 番目 = 入力の n × down / up 番目
  const cut = 0.481 * Math.min(1, RATE / from);
  const half = LOBES / (2 * cut); const reach = Math.ceil(half);
  const taps: (Float32Array | undefined)[] = new Array<Float32Array | undefined>(up);
  const tapsOf = (phase: number): Float32Array => {
    const h = new Float32Array(reach * 2); let sum = 0;
    for (let i = 0; i < h.length; i++) {
      const d = i - reach + 1 - phase / up;
      if (Math.abs(d) >= half) continue;
      const a = Math.PI * 2 * cut * d;
      h[i] = (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * bessel(KAISER * Math.sqrt(1 - (d / half) ** 2));
      sum += h[i];
    }
    for (let i = 0; i < h.length; i++) h[i] /= sum;
    return h;
  };
  // buf[0] は入力の first 番目。頭より前は無音
  let buf = new Float32Array(reach); let first = -reach; let total = 0; let next = 0;
  function feed(x: Float32Array, limit: number): Float32Array {
    const joined = new Float32Array(buf.length + x.length);
    joined.set(buf); joined.set(x, buf.length);
    const have = first + joined.length; // ここより前の入力がそろっている
    const out: number = Math.max(0, Math.min(limit, Math.ceil(((have - reach) * up) / down)) - next);
    const y = new Float32Array(out);
    for (let k = 0; k < out; k++) {
      const pos = (next + k) * down; const phase = pos % up; const base = (pos - phase) / up;
      const h = taps[phase] ??= tapsOf(phase);
      let s = 0; // 係数の数は偶数（reach × 2）。2 つずつ足す方が、同じ答えで速い
      for (let i = 0, at = base - reach + 1 - first; i < h.length; i += 2, at += 2) s = s + h[i] * joined[at] + h[i + 1] * joined[at + 1];
      y[k] = s;
    }
    next += out;
    const keep = Math.max(first, Math.floor((next * down) / up) - reach + 1);
    buf = joined.slice(Math.min(joined.length, keep - first)); first = have - buf.length;
    return y;
  }
  return {
    push(x) { total += x.length; return feed(x, Infinity); },
    end() { return feed(new Float32Array(reach + 1), Math.ceil((total * up) / down)); },
  };
}

/** 数でない値（壊れた音）が混ざっていれば 0 にした写し。無ければそのまま。 */
export function solid(x: Float32Array): Float32Array {
  for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) return x.map((v) => (Number.isFinite(v) ? v : 0));
  return x;
}
/** 使える速さか（1 kHz〜1 MHz）。 */
export const isRate = (rate: number): boolean => rate >= 1000 && rate <= 1e6;
/** 16 kHz にした音。速さが使えない値なら空。 */
export function resample(pcm: Float32Array, rate: number): Float32Array {
  if (!isRate(rate) || !pcm.length) return new Float32Array(0);
  const r = createResampler(rate); const a = r.push(solid(pcm)); const b = r.end();
  if (!b.length) return a;
  const out = new Float32Array(a.length + b.length);
  out.set(a); out.set(b, a.length);
  return out;
}

// ---- FFT（実数 1024 点）-----------------------------------------------------------------------

const HALF = WINDOW / 2; const BINS = HALF + 1;
const COS = Float64Array.from({ length: HALF }, (_, k) => Math.cos((2 * Math.PI * k) / WINDOW));
const SIN = Float64Array.from({ length: HALF }, (_, k) => Math.sin((2 * Math.PI * k) / WINDOW));
const HAMMING = Float64Array.from({ length: WINDOW }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));
const FLIP = new Uint16Array(HALF);
for (let i = 1; i < HALF; i++) FLIP[i] = (FLIP[i >> 1] >> 1) | (i & 1 ? HALF >> 1 : 0);

const re = new Float64Array(HALF); const im = new Float64Array(HALF);
/** re・im の 512 点の FFT（FLIP の順に入れておく）。実数 1024 点は、偶数番を re・奇数番を im に入れて半分で解く。 */
function transform(): void {
  for (let size = 2; size <= HALF; size *= 2) {
    const h = size / 2; const step = WINDOW / size;
    for (let j = 0; j < h; j++) {
      const c = COS[j * step]; const s = SIN[j * step];
      for (let k = j; k < HALF; k += size) {
        const m = k + h; const tr = re[m] * c + im[m] * s; const ti = im[m] * c - re[m] * s;
        re[m] = re[k] - tr; im[m] = im[k] - ti; re[k] += tr; im[k] += ti;
      }
    }
  }
}

const power = new Float64Array(BINS);
/** x[at …] の 1024 サンプル（外は無音）→ プリエンファシスと窓を掛けた強さのスペクトル（power）。 */
function spectrum(x: Float32Array, at: number): void {
  let last = at > 0 && at <= x.length ? x[at - 1] : 0;
  for (let i = 0; i < HALF; i++) {
    const p = at + 2 * i;
    const a = p >= 0 && p < x.length ? x[p] : 0; const b = p + 1 >= 0 && p + 1 < x.length ? x[p + 1] : 0;
    const k = FLIP[i];
    re[k] = (a - 0.97 * last) * HAMMING[2 * i]; im[k] = (b - 0.97 * a) * HAMMING[2 * i + 1];
    last = b;
  }
  transform();
  power[0] = (re[0] + im[0]) ** 2; power[HALF] = (re[0] - im[0]) ** 2;
  for (let k = 1; k < HALF; k++) {
    const j = HALF - k;
    const er = (re[k] + re[j]) / 2; const ei = (im[k] - im[j]) / 2; const or = (im[k] + im[j]) / 2; const oi = (re[j] - re[k]) / 2;
    const xr = er + or * COS[k] + oi * SIN[k]; const xi = ei + oi * COS[k] - or * SIN[k];
    power[k] = xr * xr + xi * xi;
  }
}

// ---- 声帯の震え（高さとそろい方）--------------------------------------------------------------

/** プリエンファシスの強さ（点ごと）。元の音の強さへ戻す時に割る。 */
export const EMPHASIS = Float64Array.from({ length: BINS }, (_, k) => 1 + 0.97 ** 2 - 2 * 0.97 * Math.cos((2 * Math.PI * k) / WINDOW));
const SHORTEST = Math.floor(RATE / 650); const LONGEST = Math.ceil(RATE / 70); // 声の高さ 70〜650 Hz
/** 声の高さを見る重み（1.2 kHz より下。息の音が混ざる高い所は見ない）。 */
const TONE = Float64Array.from({ length: BINS }, (_, k) => {
  const hz = (k * RATE) / WINDOW;
  return hz < 60 ? 0 : Math.min(1, Math.max(0, (1700 - hz) / 500)) / Math.sqrt(EMPHASIS[k]);
});
/** 窓そのものの自己相関（割って戻す）。 */
const FADE = Float64Array.from({ length: LONGEST + 2 }, (_, lag) => {
  let s = 0; let all = 0;
  for (let i = 0; i < WINDOW; i++) { all += HAMMING[i] ** 2; if (i + lag < WINDOW) s += HAMMING[i] * HAMMING[i + lag]; }
  return s / all;
});
const lagged = new Float64Array(LONGEST + 2);
let pitch = 0;
/** power から、そろい方（0〜1 くらい。母音で高く、息の音で低い）を返す。高さ（Hz・無ければ 0）は pitch に入る。 */
function periodicity(): number {
  const at = (n: number): number => { const k = n > HALF ? WINDOW - n : n; return power[k] * TONE[k]; };
  for (let i = 0; i < HALF; i++) { const k = FLIP[i]; re[k] = at(2 * i); im[k] = at(2 * i + 1); }
  transform();
  const all = re[0] + im[0]; pitch = 0;
  if (!(all > 1e-20)) return 0;
  for (let l = SHORTEST - 1; l < lagged.length; l++) {
    const j = HALF - l; // 左右対称の列なので、答えは実数だけ
    lagged[l] = ((re[l] + re[j]) / 2 + ((im[l] + im[j]) / 2) * COS[l] + ((re[j] - re[l]) / 2) * SIN[l]) / all / FADE[l];
  }
  let best = 0; let lag = 0;
  for (let l = SHORTEST; l <= LONGEST; l++) {
    if (!(lagged[l] > lagged[l - 1] && lagged[l] >= lagged[l + 1])) continue;
    const s = lagged[l] - 0.02 * Math.log2(l / SHORTEST); // 同じくらいなら短い方（1 オクターブ下と間違えない）
    if (s > best) { best = s; lag = l; }
  }
  if (!lag) return 0;
  const a = lagged[lag - 1]; const b = lagged[lag]; const c = lagged[lag + 1]; const bend = a - 2 * b + c;
  pitch = RATE / (lag + (bend < 0 ? (a - c) / (2 * bend) : 0));
  return Math.min(1, b);
}

const sums = new Float64Array(BINS + 1); const smooth = new Float64Array(BINS);
/** 強さのスペクトルを hz の幅でならす（倍音の縞を消して、声道の山だけを残す）。0 Hz より下は折り返す。 */
export function smear(spec: Float64Array, hz: number): Float64Array {
  const half = (hz / RATE) * WINDOW / 2;
  for (let i = 0; i < BINS; i++) sums[i + 1] = sums[i] + spec[i];
  const upTo = (p: number): number => { if (p >= BINS) return sums[BINS]; const i = Math.floor(p); return sums[i] + spec[i] * (p - i); };
  for (let i = 0; i < BINS; i++) {
    const a = i + 0.5 - half; const b = i + 0.5 + half;
    smooth[i] = (upTo(b) - (a >= 0 ? upTo(a) : -upTo(-a))) / (2 * half);
  }
  return smooth;
}

// ---- メルと MFCC -----------------------------------------------------------------------------

const LOW_HZ = 100; const HIGH_HZ = 7200;
const mel = (hz: number): number => 2595 * Math.log10(1 + hz / 700);
/** FFT の各点が、どの帯の三角にどれだけ入るか（隣り合う 2 つの帯に分ける）。 */
const BAND = new Int8Array(BINS); const FRAC = new Float64Array(BINS);
for (let k = 0; k < BINS; k++) {
  const p = ((mel((k * RATE) / WINDOW) - mel(LOW_HZ)) / (mel(HIGH_HZ) - mel(LOW_HZ))) * (BANDS + 1);
  BAND[k] = p <= 0 || p >= BANDS + 1 ? -1 : Math.floor(p); FRAC[k] = p - Math.floor(p);
}
const DCT = Float64Array.from({ length: COEFS * BANDS }, (_, i) => Math.sqrt(2 / BANDS) * Math.cos((Math.PI * (Math.floor(i / BANDS) + 1) * ((i % BANDS) + 0.5)) / BANDS));
/** 谷の底: その枠の強さの合計に対する割合（雑音で埋まる深さより下は見ない）。 */
const FLOOR = 1e-5;
const bands = new Float64Array(BANDS);

/** 強さのスペクトル（FFT の点ごと・513 個）→ c1〜c12。見本を計算で作る時（profile.ts）も、同じ道を通す。 */
export function cepstrum(spec: Float64Array, out: Float32Array | Float64Array, at = 0): void {
  bands.fill(0); let sum = 1e-20;
  for (let k = 0; k < BINS; k++) {
    const b = BAND[k];
    if (b < 0) continue;
    const v = spec[k]; sum += v;
    if (b > 0) bands[b - 1] += v * (1 - FRAC[k]);
    if (b < BANDS) bands[b] += v * FRAC[k];
  }
  for (let b = 0; b < BANDS; b++) bands[b] = Math.log(bands[b] + sum * FLOOR);
  for (let c = 0; c < COEFS; c++) {
    let s = 0;
    for (let b = 0; b < BANDS; b++) s += DCT[c * BANDS + b] * bands[b];
    out[at + c] = s;
  }
}

/** 1.2 kHz より下の強さの割合（0〜1。s・sh のような息の音で小さい）。プリエンファシスは戻して数える。 */
const SPLIT = Math.round((1200 * WINDOW) / RATE);
function lowShare(): number {
  let low = 0; let all = 1e-20;
  for (let k = 6; k < BINS; k++) { const v = power[k] / EMPHASIS[k]; all += v; if (k < SPLIT) low += v; }
  return low / all;
}

// ---- 枠の列 ---------------------------------------------------------------------------------

/** 声の枠の列。k 番目 = k × 10 ms の所。 */
export interface Frames {
  readonly n: number;
  /** c1〜c12 を枠ごとに並べた物（k × 12 番目から 12 個）。 */
  readonly c: Float32Array;
  /** 大きさ（RMS・0〜1）。 */
  readonly rms: Float32Array;
  /** 声帯の震えのそろい方（0〜1。母音で高い）。 */
  readonly tone: Float32Array;
  /** 1.2 kHz より下の強さの割合（0〜1。息の音で低い）。 */
  readonly low: Float32Array;
}
export function createFrames(n: number): Frames {
  return { n, c: new Float32Array(n * COEFS), rms: new Float32Array(n), tone: new Float32Array(n), low: new Float32Array(n) };
}

/** 音（16 kHz）の at 番目から 1 窓を調べて、k 番目の枠に入れる（大きさは別に入れる）。 */
export function analyseAt(x: Float32Array, at: number, into: Frames, k: number): void {
  spectrum(x, at);
  into.low[k] = lowShare(); const tone = into.tone[k] = periodicity();
  cepstrum(smear(power, tone > 0.5 ? pitch : 200), into.c, k * COEFS);
}

/** 16 kHz の音を丸ごと枠の列に。 */
export function analyse(x: Float32Array): Frames {
  const rms = loudness(x); const f = { ...createFrames(rms.length), rms };
  for (let k = 0; k < f.n; k++) analyseAt(x, k * HOP - WINDOW / 2, f, k);
  return f;
}

/** 音（どの速さでもよい）の k 番目の枠（k × 10 ms の所）の、声帯の震えのそろい方。少しの枠だけ聞きたい時に、全部を調べずに済ませる。 */
export function toneAt(pcm: Float32Array, rate: number, k: number): number {
  const mid = Math.round((k * rate) / 100); const wide = Math.ceil(rate * 0.036); const from = Math.max(0, mid - wide); const one = createFrames(1);
  analyseAt(resample(pcm.subarray(from, mid + wide), rate), Math.round(((mid - from) * RATE) / rate) - WINDOW / 2, one, 0);
  return one.tone[0];
}

/** x[a, b) の大きさ（RMS）。中の平均を引く（直流とゆっくりした揺れを数えない）。 */
export function rmsOf(x: Float32Array, a: number, b: number): number {
  let s = 0; let q = 0;
  for (let i = a; i < b; i++) { s += x[i]; q += x[i] * x[i]; }
  return b > a ? Math.sqrt(Math.max(0, q / (b - a) - (s / (b - a)) ** 2)) : 0;
}
/** 10 ms ごとの大きさ。窓は 25 ms。どの速さの録音でも、聞き取りに使う 8 kHz までの音で測る（その上の雑音を数えない）。wide = 上の端まで全部で測る。 */
export function loudness(pcm: Float32Array, rate = RATE, wide = false): Float32Array {
  const n = Math.max(1, Math.floor(rate / RATE)); const x = rate > RATE ? thinned(pcm, n, wide ? null : createFilter(1, 7800, rate)) : pcm;
  const hop = rate / n / 100; const w = Math.round(rate / n / 80); const out = new Float32Array(pcm.length ? Math.floor((pcm.length * 100) / rate) + 1 : 0);
  for (let k = 0; k < out.length; k++) { const mid = Math.round(k * hop); out[k] = rmsOf(x, Math.max(0, mid - w), Math.min(x.length, mid + w)); }
  return out;
}
/** pass を通して、n 個に 1 個だけ残した音。折り返しは残るが、大きさは変わらない（大きさを測る時だけに使う）。16 kHz への変換よりずっと速い。 */
function thinned(pcm: Float32Array, n: number, pass: ((x: Float32Array) => Float32Array) | null): Float32Array {
  const out = new Float32Array(Math.ceil(pcm.length / n)); const block = n * 8192;
  for (let i = 0; i < pcm.length; i += block) { const x = pcm.subarray(i, i + block); const y = pass ? pass(x) : x; for (let k = 0; k < y.length; k += n) out[(i + k) / n] = y[k]; }
  return out;
}

/** hz より低い所（side = 1）か高い所（side = -1）だけを通す。続けて渡せば、つながった音として扱う。 */
function createFilter(side: 1 | -1, hz: number, rate: number): (x: Float32Array) => Float32Array {
  const w = (2 * Math.PI * hz) / rate; const c = Math.cos(w); const twice = 2 * side;
  const stages = [0.541, 1.307].map((q) => { const a = Math.sin(w) / (2 * q); return { gain: (1 - side * c) / 2 / (1 + a), p: (-2 * c) / (1 + a), q: (1 - a) / (1 + a), x1: 0, x2: 0, y1: 0, y2: 0 }; });
  return (x) => {
    const out = x.slice();
    for (const s of stages) {
      const { gain, p, q } = s; let { x1, x2, y1, y2 } = s;
      for (let i = 0; i < out.length; i++) {
        const v = out[i]; const y = gain * (v + twice * x1 + x2) - p * y1 - q * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = Math.abs(y) < 1e-20 ? 0 : y; out[i] = y;
      }
      s.x1 = x1; s.x2 = x2; s.y1 = y1; s.y2 = y2;
    }
    return out;
  };
}
/** 高い所（2.2 kHz より上）だけを通す（16 kHz の音）。 */
export const createTreble = (): ((x: Float32Array) => Float32Array) => createFilter(-1, 2200, RATE);
/** 大きさ（RMS）→ dB。 */
export const decibel = (rms: number): number => 20 * Math.log10(rms + 1e-5);

/** 列の下から q（0〜1）の所の値。 */
export function quantile(v: ArrayLike<number>, q: number): number {
  if (!v.length) return 0;
  const s = Float64Array.from(v).sort(); const p = (s.length - 1) * Math.min(1, Math.max(0, q)); const i = Math.floor(p);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (p - i) : s[i];
}
