// 録った音の断片をつなぐ・48 kHz にそろえる（計算だけ。DOM を触らない）。
import { AUDIO_RATE } from '../../scene/types.ts';

export function joinPcm(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, x) => s + x.length, 0)); let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}

/** 音を 48 kHz へ。機械の音は初めから 48 kHz で受け取るので、ふだんは何もしない（48 kHz を頼めないブラウザの時だけ、前後 4 点を通る 3 次の曲線で読み直す）。 */
export function toAudioRate(x: Float32Array, rate: number): Float32Array {
  if (rate === AUDIO_RATE || !(rate > 0) || !x.length) return x;
  const out = new Float32Array(Math.round((x.length * AUDIO_RATE) / rate)); const n = x.length;
  const at = (i: number): number => x[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let k = 0; k < out.length; k++) {
    const p = (k * rate) / AUDIO_RATE; const i = Math.floor(p); const u = p - i;
    const a = at(i - 1); const b = at(i); const c = at(i + 1); const d = at(i + 2);
    out[k] = b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
  }
  return out;
}
