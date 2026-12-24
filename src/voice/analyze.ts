// 台本の無い声 → 口（docs/assetmaker/pro-contract.md §2.1「声の有無」「開き具合」）: どこで声が出ているか・どの母音か・どれだけ開くか。
import { HOP, STEP, analyse, createTreble, decibel, quantile, resample, rmsOf, type Frames } from './dsp.ts';
import { VOWELS, fitVoice, nearest, type Fit } from './profile.ts';
import { cleanMouthOptions, thinMouth, type MouthPiece } from './thin.ts';
import type { MouthKey, MouthOptions, VowelProfile } from './types.ts';

/** これより小さい音しか無ければ、声は無いとみなす（RMS）。 */
export const SILENT = 0.003;
/** 声の有無の境目（RMS）。on を超えたら声・off を下回ったら終わり。 */
export interface Gate { readonly on: number; readonly off: number }

/** 声帯がはっきり震えている音か（Frames.tone の値で決める）。 */
export const isToned = (tone: number): boolean => tone > 0.45;

/**
 * 雑音の床（下から 10% の大きさ）の 3 倍と、最大の 8% の、大きい方。床が高くてそれでは声まで消える時は、最大の 1/4 まで下げる:
 *   間の無い録音（いちばん静かな所も声）… そのまま 1/4。
 *   雑音の多い録音 … 雑音より上に少し余裕を取り、そこより大きい所で声帯の震えが聞こえる時だけ（雑音だけの録音を、声とみなさない）。
 * hums(k) = 枠 k で声帯が震えているか。0.5 秒より長いのに大きさがまったく揺れない音（笛・うなり）は、震えていても声ではない。
 * 最大は 99% の点（カチッという音に引きずられない）。長い録音で声が 1% より短いと、そこに声が出てこないので、いちばん大きい 0.08 秒の所で測り直す（声帯の震えが聞こえる時だけ）。
 * noise = 見本に入っている、静かな時の大きさ。較正した時と録音の時で部屋や機械が違うことがあるので、床はいつも録音から決め、noise は 1/4 までの下限にだけ使う。
 */
export function gateOf(rms: ArrayLike<number>, noise: number, hums: (k: number) => boolean): Gate {
  let peak = quantile(rms, 0.99); const low = quantile(rms, 0.1);
  if (!(peak >= SILENT) || (rms.length > 50 && low > peak * 0.97)) {
    const rare = rms.length > 800 ? quantile(rms, 1 - 8 / rms.length) : 0; const line = Math.max(low * 3, rare * 0.25);
    if (!(rare >= SILENT && tonedShare(rms, (x) => x > line, hums) > 0.5)) return { on: Infinity, off: Infinity };
    peak = rare;
  }
  let on = Math.max(low * 3, peak * 0.08); const cap = peak * 0.25;
  if (on > cap) {
    const full = tonedShare(rms, (x) => x <= low * 1.2, hums) > 0.5; const line = full ? cap : Math.max(cap, low * 1.9);
    if (full || tonedShare(rms, (x) => x > line, hums) > 0.3) on = line; // 声なら 6 割から上・雑音なら 2 割まで
  }
  on = Math.max(on, Math.min(noise * 3, cap), Math.min(SILENT, peak * 0.1)); // 小さく録れた声の、弱い母音まで消さない
  return { on, off: on * 0.7 };
}
/** keep に合う大きさの枠を 40 か所まで調べて、声帯の震えが聞こえる割合。 */
function tonedShare(rms: ArrayLike<number>, keep: (x: number) => boolean, hums: (k: number) => boolean): number {
  const list: number[] = [];
  for (let k = 0; k < rms.length; k++) if (keep(rms[k])) list.push(k);
  const step = Math.max(1, list.length / 40); let n = 0; let yes = 0;
  for (let i = 0; i < list.length; i += step) { n++; if (hums(list[Math.floor(i)])) yes++; }
  return n ? yes / n : 0;
}
/** 枠ごとの声の有無（1 = 声）。 */
export function voicedAt(rms: ArrayLike<number>, gate: Gate): Uint8Array {
  const out = new Uint8Array(rms.length); let on = false;
  for (let k = 0; k < rms.length; k++) { on = rms[k] > (on ? gate.off : gate.on); out[k] = on ? 1 : 0; }
  return out;
}

/** 声の大きさ → 開き具合（0〜1）。その声の下と上（10%・95% の点）の間を、大きさの対数で割り振る。 */
export interface Scale { readonly low: number; readonly high: number }
export function scaleOf(rms: ArrayLike<number>, voiced: ArrayLike<number>): Scale {
  const v: number[] = [];
  for (let k = 0; k < rms.length; k++) if (voiced[k]) v.push(Math.log10(rms[k] + 1e-7));
  const high = quantile(v, 0.95);
  return { low: Math.min(quantile(v, 0.1), high - 0.6), high }; // 大きさがほぼ一定の声でも、わずかな揺れで口を閉じない
}
export const openness = (rms: number, s: Scale): number => Math.min(1, Math.max(0, (Math.log10(rms + 1e-7) - s.low) / (s.high - s.low)));

/** その枠が、母音を聞き分けられる音か（s・sh のような息の音ではない）。 */
export const sounding = (f: Frames, k: number): boolean => f.low[k] > 0.4 || f.tone[k] > 0.6;
/** 見本を声に寄せる時に使う枠（声帯がしっかり震えている所）。 */
export function clearFrames(f: Frames, voiced: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let k = 0; k < f.n; k++) if (voiced[k] && isToned(f.tone[k])) out.push(k);
  return out;
}
/** 見本に入っている「静かな時の大きさ」（いちばん小さい物。無ければ 0）。 */
export const noiseOf = (profiles: readonly VowelProfile[] | undefined): number => {
  const v = (profiles ?? []).map((p) => p.noise).filter((x) => x > 0);
  return v.length ? Math.min(...v) : 0;
};

/** 聞き取りの下ごしらえが済んだ声。x = 16 kHz の音・voiced = 枠ごとの声の有無。 */
export interface Heard { readonly x: Float32Array; readonly f: Frames; readonly voiced: Uint8Array }
/** 声を枠の列にして、声のある所を決める。声が聞こえない録音（無音・雑音だけ・使えない速さ）なら null。 */
export function listen(pcm: Float32Array, rate: number, profiles?: readonly VowelProfile[]): Heard | null {
  const x = resample(pcm, rate); const f = analyse(x);
  const voiced = voicedAt(f.rms, gateOf(f.rms, noiseOf(profiles), (k) => isToned(f.tone[k])));
  return voiced.includes(1) ? { x, f, voiced } : null;
}

/** 枠ごとの母音（a i u e o の番号・声が無い所は −1）。息の音は次の母音の形で待つ。直近 5 枠の多数決で、1 枠だけの間違いを消す。 */
export function vowelsAt(f: Frames, voiced: ArrayLike<number>, fit: Fit): Int8Array {
  const raw = new Int8Array(f.n).fill(-1); const out = new Int8Array(f.n).fill(-1);
  let next = -1; let since = 0;
  for (let k = f.n - 1; k >= 0; k--) { // 後ろから: 息の音の所へ、次の母音を写す（0.15 秒まで）
    if (!voiced[k]) { next = -1; continue; }
    if (sounding(f, k)) { next = raw[k] = nearest(f, k, fit); since = 0; } else if (next >= 0 && ++since <= 15) raw[k] = next; else next = -1;
  }
  for (let k = 0, last = -1; k < f.n; k++) { // 前から: 残った所（終わりの息など）は、前の母音のまま
    if (!voiced[k]) { last = -1; continue; }
    if (raw[k] < 0) raw[k] = last >= 0 ? last : nearest(f, k, fit); else last = raw[k];
  }
  const votes = new Float64Array(5);
  for (let k = 0; k < f.n; k++) {
    if (raw[k] < 0) continue;
    votes.fill(0); votes[raw[k]] = 0.5;
    for (let q = Math.max(0, k - 2); q <= Math.min(f.n - 1, k + 2); q++) if (raw[q] >= 0) votes[raw[q]]++;
    out[k] = votes.indexOf(Math.max(...votes));
  }
  return out;
}

const DROP = -9; // こもった音とみなす、高い所の落ち込み（dB）
/**
 * 口の中か唇がふさがって、音がこもっている所（ま・な・ば行・ん など。1 = こもっている）。声は続いているのに、2.2 kHz より上だけが、
 * 前後 0.08 秒のどちらの山よりも落ちる。母音ではまず起きないので、台本が無くても口を閉じる目印になる。x = 16 kHz の音。
 */
export function muffledAt(x: Float32Array, f: Frames, voiced: ArrayLike<number>): Uint8Array {
  const top = createTreble()(x); const high = Float64Array.from({ length: f.n }, (_, k) => decibel(rmsOf(top, Math.max(0, (k - 1) * HOP), Math.min(top.length, (k + 1) * HOP))));
  return Uint8Array.from(high, (h, k) => {
    if (!voiced[k] || f.tone[k] < 0.5 || f.low[k] < 0.75) return 0;
    let a = -Infinity; let b = -Infinity;
    for (let i = 1; i <= 8; i++) { if (k >= i) a = Math.max(a, high[k - i]); if (k + i < f.n) b = Math.max(b, high[k + i]); }
    return h - Math.min(a, b) < DROP ? 1 : 0;
  });
}

/** 台本の無い声 → 元の口の列（間引く前）。lips = こもった所で口を閉じる。 */
export function voicePieces(pcm: Float32Array, rate: number, lips = true, profiles?: readonly VowelProfile[]): MouthPiece[] {
  const heard = listen(pcm, rate, profiles);
  if (!heard) return [];
  const { x, f, voiced } = heard;
  const vowels = vowelsAt(f, voiced, fitVoice(f, clearFrames(f, voiced), profiles ?? [])); const scale = scaleOf(f.rms, voiced);
  const muffled = lips ? muffledAt(x, f, voiced) : new Uint8Array(f.n); const out: MouthPiece[] = [];
  for (let k = 0; k < f.n; k++) {
    const t = Math.max(0, (k - 0.5) * STEP); let e = k; while (e < f.n && muffled[e]) e++;
    if (e - k >= 2) { out.push({ t, shape: 'n', level: 0, close: 'lips' }); k = e - 1; continue; } // 1 枠だけの落ち込みは数えない
    out.push(vowels[k] < 0 ? { t, shape: 'n', level: 0, close: 'rest' } : { t, shape: VOWELS[vowels[k]], level: Math.max(0.15, openness(f.rms[k], scale)) });
  }
  return out;
}

/** 台本の無い声 → 口の印。 */
export function mouthFromVoice(pcm: Float32Array, rate: number, o?: Partial<MouthOptions>, profiles?: readonly VowelProfile[]): MouthKey[] {
  const q = cleanMouthOptions(o);
  return thinMouth(voicePieces(pcm, rate, q.lips, profiles), rate > 0 ? pcm.length / rate : 0, q);
}
