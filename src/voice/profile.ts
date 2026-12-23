// 声の見本（docs/assetmaker/pro-contract.md §2.1）: 標準の見本を計算で作る・見本をその声に寄せる・いちばん近い母音を選ぶ。
// 自分の声から見本を作る方（較正）は calibrate.ts。
import { BINS_HZ, COEFS, EMPHASIS, cepstrum, smear, type Frames } from './dsp.ts';
import type { MouthShape, VowelProfile } from './types.ts';

export const VOWELS = ['a', 'i', 'u', 'e', 'o'] as const satisfies readonly MouthShape[];
export type Vowel = (typeof VOWELS)[number];
export const isVowel = (p: string): p is Vowel => (VOWELS as readonly string[]).includes(p);

// ---- 標準の見本 -------------------------------------------------------------------------------

/**
 * 日本語の長い母音の F1・F2（Hz・公表値）と、よくある F3・F4。声道の長さが違う声は、全体を同じ倍率で動かす。
 * 並びは a・i・u・e・o。
 */
const MALE = [[656, 1345, 2550, 3500], [305, 2101, 2950, 3550], [350, 1653, 2350, 3450], [447, 1871, 2550, 3500], [422, 1102, 2500, 3450]] as const;
const FEMALE = [[763, 1568, 2950, 4100], [329, 2472, 3300, 4200], [388, 1817, 2800, 4050], [472, 2232, 3000, 4150], [458, 1187, 2900, 4050]] as const;

/** 声道の形の作り方。gap = F4 より上の山の間隔（Hz）・tilt = 声帯の音の落ち方（1 で 1 オクターブ 6 dB）・wide = 山の太さの倍率。 */
export interface Tract { gap: number; scale?: number; tilt?: number; wide?: number }
/** 山の並び（F1〜F4）→ 声の強さのスペクトル（FFT の点ごと・プリエンファシス込み）。 */
export function tractSpectrum(formants: readonly number[], o: Tract): Float64Array {
  const scale = o.scale ?? 1; const tilt = o.tilt ?? 1.2; const wide = o.wide ?? 1;
  const f = formants.map((x) => x * scale); const gap = o.gap * scale;
  while (f[f.length - 1] < 8500) f.push(f[f.length - 1] + gap);
  const width = f.map((x, i) => (i < 2 ? 70 - i * 10 + x * 0.03 : 50 + x * 0.035) * wide);
  const end = f[f.length - 1] + gap / 2; // ここから上にも山は続く。その分の持ち上がりをまとめて足す（足さないと高い所が落ちすぎる）
  return Float64Array.from(EMPHASIS, (emphasis, k) => {
    const hz = Math.max(20, k * BINS_HZ); const r = (hz / end) ** 2;
    let g = Math.exp(((2 * end) / gap) * (r + r ** 2 / 6 + r ** 3 / 15 + r ** 4 / 28));
    f.forEach((c, i) => { const w = c * c + width[i] ** 2 / 4; g *= (w * w) / ((hz * hz - w) ** 2 + (width[i] * hz) ** 2); });
    return g * (1 + (hz / 300) ** 2) ** -tilt * emphasis;
  });
}

/**
 * 標準の見本のばらつき（c1〜c12）。c1 は声の明るさ（息・マイク）で大きく動き、c7 より上は声道の形の細かい差なので、
 * 計算の山と本物の声の差が大きい。合わせて、c2〜c6（F1・F2 の並び）を重く見る。
 */
export const SPREAD: readonly number[] = [3, 2.3, 2.3, 2, 1.7, 1.7, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5];
/** 本物の声と計算の見本の、全体のずれの大きさ（声とマイクの癖。c1〜c12）。 */
const DRIFT = [3.5, 2.8, 2.4, 1.8, 1.5, 1.5, 1.1, 1.1, 1, 1, 1, 1];

function builtin(name: string, table: readonly (readonly number[])[], gap: number, scale: number, pitch: number): VowelProfile {
  const mean = table.map((f) => {
    const sum = new Float64Array(COEFS); const c = new Float64Array(COEFS); const tilts = [0.9, 1.2, 1.5];
    for (const tilt of tilts) { cepstrum(smear(tractSpectrum(f, { gap, scale, tilt, wide: 1.4 }), pitch), c); c.forEach((v, i) => { sum[i] += v / tilts.length; }); }
    return Array.from(sum, (v) => Math.round(v * 1000) / 1000);
  });
  return { version: 1, name, builtin: true, mean, spread: SPREAD, noise: 0 };
}
/** 標準の見本 3 本: 男・女・高い声（女の値を 1.15 倍した、声道の短い声）。 */
export const BUILTIN_PROFILES: readonly VowelProfile[] = [
  builtin('男の声', MALE, 1000, 1, 130), builtin('女の声', FEMALE, 1150, 1, 230), builtin('高い声', FEMALE, 1150, 1.15, 350),
];

// ---- 見本を声に寄せる ----------------------------------------------------------------------------

/** 声に寄せた後の見本。mean は 5 母音 × 12 を並べた物。cost が小さいほど、その声に合っている。 */
export interface Fit { readonly profile: VowelProfile; readonly mean: Float64Array; readonly cost: number }

/** 話し言葉で、それぞれの母音が出てくる割合（あ・い・う・え・お）。 */
const COMMON = [0.27, 0.2, 0.16, 0.13, 0.24];
const SHARP = 0.6; // 係数どうしは独立ではないので、距離を割り引く
const STIFF = 150; // 母音ごとの寄せにくさ（枠の数）

/** 枠 k と、母音 j の見本の距離（ばらつきで割った 2 乗和）。 */
export function distance(c: ArrayLike<number>, k: number, mean: ArrayLike<number>, j: number, spread: readonly number[]): number {
  let s = 0;
  for (let i = 0, a = k * COEFS, b = j * COEFS; i < COEFS; i++, a++, b++) { const d = (c[a] - mean[b]) / spread[i]; s += d * d; }
  return s;
}

/**
 * 1 本の見本を、その声の枠（use 番）に寄せる: 全体のずれ（声とマイクの癖）と、母音ごとの少しのずれ。
 * どの枠がどの母音かは分からないので、「らしさ」の割合で数えて直すのを繰り返す（EM・事前の広がりつき）。
 */
function settle(f: Frames, use: readonly number[], p: VowelProfile, start: Float64Array): Fit {
  const base = Float64Array.from(p.mean.flat()); const mean = base.slice(); const drift = DRIFT.map((d) => (p.builtin ? d : d * 0.7));
  const shift = start.slice(); const w = new Float64Array(5);
  const move = (): void => { for (let q = 0; q < mean.length; q++) mean[q] += shift[q % COEFS]; };
  move();
  for (let pass = 0; pass < 6; pass++) {
    const sum = new Float64Array(mean.length); const n = new Float64Array(5); const off = new Float64Array(COEFS);
    for (const k of use) {
      let low = Infinity; let all = 0;
      for (let j = 0; j < 5; j++) low = Math.min(low, w[j] = (distance(f.c, k, mean, j, p.spread) * SHARP) / 2 - Math.log(COMMON[j]));
      for (let j = 0; j < 5; j++) all += w[j] = Math.exp(low - w[j]);
      for (let j = 0; j < 5; j++) { const v = w[j] / all; n[j] += v; for (let i = 0; i < COEFS; i++) sum[j * COEFS + i] += v * f.c[k * COEFS + i]; }
    }
    for (let j = 0; j < 5; j++) for (let i = 0; i < COEFS; i++) off[i] += (sum[j * COEFS + i] - n[j] * base[j * COEFS + i]) / use.length;
    const seen = use.length * 0.05; // 隣の枠は似ているので、数を割り引く
    for (let i = 0; i < COEFS; i++) { const g = seen * drift[i] ** 2; shift[i] = (off[i] * g) / (g + p.spread[i] ** 2); }
    for (let j = 0; j < 5; j++) for (let i = 0, q = j * COEFS; i < COEFS; i++, q++) mean[q] = shift[i] + (base[q] * STIFF + sum[q] - n[j] * shift[i]) / (STIFF + n[j]);
  }
  let cost = 0;
  // 見本どうしを比べる物差しは共通にする（自分の声の見本はばらつきが狭く、そのままでは損をする）
  for (const k of use) { let best = Infinity; for (let j = 0; j < 5; j++) best = Math.min(best, distance(f.c, k, mean, j, SPREAD)); cost += best / use.length; }
  for (let i = 0; i < COEFS; i++) cost += (shift[i] / drift[i]) ** 2 * 0.3;
  return { profile: p, mean, cost };
}

/** 声の枠（use 番）にいちばん合う見本を選び、その声に寄せる。use が少なすぎる時は寄せずに 1 本目。 */
export function fitVoice(f: Frames, use: readonly number[], profiles: readonly VowelProfile[]): Fit {
  const list = profiles.length ? profiles : BUILTIN_PROFILES;
  if (use.length < 5) return { profile: list[0], mean: Float64Array.from(list[0].mean.flat()), cost: Infinity };
  const step = Math.max(1, use.length / 600); const some = Array.from({ length: Math.floor(use.length / step) }, (_, i) => use[Math.floor(i * step)]);
  let best: Fit | null = null;
  for (const p of list) {
    // 始め方は 2 通り: ずれ無し / 声の平均が、よくある割合の平均に重なる所。長い声は後の方、母音が片寄った短い声は前の方が当たる
    const middle = new Float64Array(COEFS);
    for (const k of some) for (let i = 0; i < COEFS; i++) middle[i] += f.c[k * COEFS + i] / some.length;
    for (let j = 0; j < 5; j++) for (let i = 0; i < COEFS; i++) middle[i] -= COMMON[j] * p.mean[j][i];
    for (const start of [new Float64Array(COEFS), middle]) { const fit = settle(f, some, p, start); if (!best || fit.cost < best.cost) best = fit; }
  }
  return best!;
}

/** いちばん近い母音の番号（a i u e o の順）。 */
export function nearest(f: Frames, k: number, fit: Fit): number {
  let best = 0; let low = Infinity;
  for (let j = 0; j < 5; j++) { const d = distance(f.c, k, fit.mean, j, fit.profile.spread); if (d < low) { low = d; best = j; } }
  return best;
}
