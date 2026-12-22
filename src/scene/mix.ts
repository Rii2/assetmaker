// 音の混合（48 kHz・左右 2 本）。プレビューの再生も書き出しも、この mixRange の結果だけを使う（だから必ず同じ音になる）。
// どの範囲を切り出しても、つなげば全体と同じ（前の状態を持たない）。DOM なし・Node で試験できる。
import { layoutOf } from './timeline.ts';
import { AUDIO_RATE } from './types.ts';
import type { SceneProject, SoundClip } from './types.ts';

/** 復号した音（48 kHz）。1 本なら左右に同じ物を出す。 */
export interface Pcm { readonly channels: readonly Float32Array[]; readonly length: number }
export type PcmBank = (soundId: string) => Pcm | null;

export type MixKind = 'voice' | 'se' | 'bgm';
/** 置いた音 1 つ（サンプル単位・全体の時刻）。 */
export interface MixClip {
  readonly soundId: string; readonly kind: MixKind;
  readonly start: number;
  /** これより前では鳴らさない（分けたカットで続いている音の、カットの頭）。 */
  readonly from: number;
  /** 音の中の始まり。 */
  readonly offset: number;
  /** null = 音の終わりまで。 */
  readonly length: number | null;
  readonly gain: number; readonly fadeIn: number; readonly fadeOut: number; readonly loop: boolean;
}
export interface MixPlan {
  readonly clips: readonly MixClip[];
  readonly length: number;
  /** 声の区間（始まり・声の id）。BGM を下げる所。 */
  readonly duck: number;
  /** 終わりに向けて全体を小さくする長さ。 */
  readonly tail: number;
}

const S = (sec: number): number => Math.round(sec * AUDIO_RATE);
const DUCK_IN = S(0.18); const DUCK_OUT = S(0.45);

export function mixPlan(p: SceneProject): MixPlan {
  const l = layoutOf(p);
  const length = Math.round((l.frames * AUDIO_RATE) / p.fps);
  const clips: MixClip[] = [];
  const place = (c: SoundClip, base: number, kind: MixKind, limit: number): void => {
    const start = base + S(c.start);
    // 繰り返す音で長さの指定が無い物は、入れ物の終わりまで
    const len = c.duration !== null ? S(c.duration) : c.loop ? Math.max(0, limit - start) : null;
    clips.push({ soundId: c.soundId, kind, start, from: base, offset: S(c.offset), length: len, gain: c.volume, fadeIn: S(c.fadeIn), fadeOut: S(c.fadeOut), loop: c.loop });
  };
  for (const s of l.spans) {
    const base = Math.round((s.start * AUDIO_RATE) / p.fps);
    const end = Math.round(((s.start + s.frames) * AUDIO_RATE) / p.fps);
    // 短くしたカットの終わりより後ろに残っている物は鳴らさない（字幕も出ない）
    for (const ln of s.cut.lines) if (ln.soundId && ln.start < s.cut.duration) clips.push({ soundId: ln.soundId, kind: 'voice', start: base + S(ln.start), from: base, offset: 0, length: null, gain: ln.volume, fadeIn: 0, fadeOut: 0, loop: false });
    for (const c of s.cut.sounds) if (c.start < s.cut.duration) place(c, base, 'se', end);
  }
  for (const c of p.music) place(c, 0, 'bgm', length);
  return { clips, length, duck: Math.max(0, Math.min(1, p.ducking)), tail: p.ending.kind === 'none' ? 0 : S(p.ending.duration) };
}

/** その音が実際に鳴る長さ（サンプル）。 */
function lengthOf(c: MixClip, pcm: Pcm): number {
  const left = Math.max(0, pcm.length - c.offset);
  if (left <= 0) return 0;
  if (c.length === null) return left;
  return c.loop ? c.length : Math.min(c.length, left);
}

/** 大きすぎる音を丸める（0.8 までは素通し）。 */
export function softClip(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  const y = 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2);
  return x < 0 ? -y : y;
}

/** 全体の from サンプル目から n サンプル（左・右）。 */
export function mixRange(plan: MixPlan, bank: PcmBank, from: number, n: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const L = new Float32Array(n); const R = new Float32Array(n);
  const duckAt = plan.duck > 0 ? duckCurve(plan, bank, from, n) : null;
  for (const c of plan.clips) {
    const pcm = bank(c.soundId);
    if (!pcm || !pcm.channels.length) continue;
    const len = lengthOf(c, pcm);
    const a = Math.max(0, from - c.start, c.from - c.start); const b = Math.min(len, from + n - c.start);
    if (b <= a) continue;
    const l = pcm.channels[0]; const r = pcm.channels[1] ?? l;
    const period = Math.max(1, pcm.length - c.offset);
    for (let i = a; i < b; i++) {
      const k = c.offset + (c.loop ? i % period : i);
      let g = c.gain;
      if (i < c.fadeIn) g *= i / c.fadeIn;
      if (len - i < c.fadeOut) g *= (len - i) / c.fadeOut;
      const o = c.start + i - from;
      if (duckAt && c.kind === 'bgm') g *= 1 - plan.duck * duckAt[o];
      L[o] += l[k] * g; R[o] += r[k] * g;
    }
  }
  for (let i = 0; i < n; i++) {
    const at = from + i;
    const g = at < 0 || at >= plan.length ? 0 : plan.tail > 0 && plan.length - at < plan.tail ? (plan.length - at) / plan.tail : 1;
    L[i] = softClip(L[i]) * g; R[i] = softClip(R[i]) * g;
  }
  return [L, R];
}

/** BGM を下げる強さ（0〜1）。声の前後になだらかな坂を付ける。 */
function duckCurve(plan: MixPlan, bank: PcmBank, from: number, n: number): Float32Array | null {
  let out: Float32Array | null = null;
  for (const c of plan.clips) {
    if (c.kind !== 'voice' || c.gain <= 0) continue;
    const pcm = bank(c.soundId);
    if (!pcm) continue;
    const s = c.start; const e = s + lengthOf(c, pcm);
    const a = Math.max(from, s - DUCK_IN); const b = Math.min(from + n, e + DUCK_OUT);
    if (b <= a) continue;
    out ??= new Float32Array(n);
    for (let t = a; t < b; t++) {
      const v = t < s ? 1 - (s - t) / DUCK_IN : t < e ? 1 : 1 - (t - e) / DUCK_OUT;
      if (v > out[t - from]) out[t - from] = v;
    }
  }
  return out;
}

/** 鳴る音が 1 つでもあるか。 */
export function hasSound(plan: MixPlan, bank: PcmBank): boolean {
  return plan.clips.some((c) => { const p = bank(c.soundId); return !!p && c.gain > 0 && c.start < plan.length && lengthOf(c, p) > 0; });
}

/** 波形の小さな絵用: buckets 個の区間の最大の振れ（0〜1）。 */
export function peaks(pcm: Pcm, buckets: number): Float32Array {
  const out = new Float32Array(buckets);
  const d = pcm.channels[0];
  if (!d || !(buckets > 0)) return out;
  const step = pcm.length / buckets;
  for (let i = 0; i < buckets; i++) {
    let m = 0;
    const b = Math.min(pcm.length, Math.floor((i + 1) * step));
    const hop = Math.max(1, Math.floor(step / 200));
    for (let k = Math.floor(i * step); k < b; k += hop) { const v = Math.abs(d[k]); if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

/** 16bit の WAV。 */
export function encodeWav(chunks: readonly (readonly [Float32Array, Float32Array])[]): Uint8Array {
  const n = chunks.reduce((s, c) => s + c[0].length, 0);
  const out = new Uint8Array(44 + n * 4);
  const dv = new DataView(out.buffer);
  const str = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, AUDIO_RATE, true); dv.setUint32(28, AUDIO_RATE * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, n * 4, true);
  let o = 44;
  const q = (v: number): number => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
  for (const [l, r] of chunks) for (let i = 0; i < l.length; i++) { dv.setInt16(o, q(l[i]), true); dv.setInt16(o + 2, q(r[i]), true); o += 4; }
  return out;
}
