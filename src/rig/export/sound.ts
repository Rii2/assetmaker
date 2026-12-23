// 動きの動画に入れる音を作る（pro-contract.md §9）。hooks.sounds（RigExportSound）から、その動画の長さぶんを切り出す。純粋な計算だけ。
import { AUDIO_RATE } from '../../scene/types.ts';
import type { RigAnimation, RigExportSound } from '../types.ts';

/** 切った終わりを下げる長さ（秒）。 */
const FADE = 0.01;

/**
 * frames コマ・fps の動画に入れる左右の音（48 kHz・動画と同じ長さ）。この動きの音が 1 つも鳴らなければ null。
 * - offset = 動きの頭から音の頭までの秒（負 = 音の途中から）。音量を掛け、複数あれば足し合わせ、±1 に収める。
 * - 動きの長さで切り、終わり 10 ms を下げる。
 * - 繰り返す動きで、動画が 1 周ぶんより長い時は、動きの長さごとに頭から鳴らし直す（コマの丸めの端数〔2 コマ以内〕は鳴らし直さない）。
 */
export function motionSound(sounds: readonly RigExportSound[] | undefined, a: Pick<RigAnimation, 'id' | 'duration' | 'loop'>, frames: number, fps: number): { l: Float32Array; r: Float32Array } | null {
  const mine = (sounds ?? []).filter((s) => s.animId === a.id && s.channels.length > 0 && s.volume > 0);
  if (mine.length === 0 || !(frames > 0) || !(fps > 0)) return null;
  const total = Math.round((frames / fps) * AUDIO_RATE);
  const lap = a.duration > 0 ? Math.round(a.duration * AUDIO_RATE) : total;
  const slack = Math.round((2 / fps) * AUDIO_RATE);
  const l = new Float32Array(total), r = new Float32Array(total);
  let wrote = false;
  for (let from = 0; from < total && lap > 0; from += lap) {
    if (from > 0 && (!a.loop || total - from <= slack)) break;
    const len = Math.min(lap, total - from);
    const fade = Math.min(len, Math.round(FADE * AUDIO_RATE));
    for (const s of mine) {
      const left = s.channels[0], right = s.channels[1] ?? left;
      const shift = Math.round((Number.isFinite(s.offset) ? s.offset : 0) * AUDIO_RATE);
      const i1 = Math.min(len, shift + left.length);
      for (let i = Math.max(0, shift); i < i1; i++) {
        const gain = s.volume * (i >= len - fade ? (len - 1 - i) / fade : 1);
        l[from + i] += (left[i - shift] || 0) * gain;
        r[from + i] += (right[i - shift] || 0) * gain;
        wrote = true;
      }
    }
  }
  if (!wrote) return null;
  for (const ch of [l, r]) for (let i = 0; i < total; i++) if (ch[i] > 1) ch[i] = 1; else if (ch[i] < -1) ch[i] = -1;
  return { l, r };
}
