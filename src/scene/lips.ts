// 読み込んだ声（録音・歌）から口の開け閉めを作る。音の大きさだけを見る。
import { AUDIO_RATE } from './types.ts';
import type { MouthKey } from './types.ts';
import type { Pcm } from './mix.ts';

/** 50 ms ごとの大きさが、声の区間の平均の 6 割を超えたら開く。続けて開いている所は 0.12 秒ごとに小さく閉じる。 */
export function mouthFromPcm(pcm: Pcm): MouthKey[] {
  const d = pcm.channels[0]; const e = pcm.channels[1] ?? d;
  const out: MouthKey[] = [{ t: 0, tag: 'closed' }];
  if (!d) return out;
  const hop = AUDIO_RATE / 20;
  const n = Math.floor(pcm.length / hop);
  const rms: number[] = [];
  let top = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = i * hop; k < (i + 1) * hop; k += 4) s += Math.max(d[k] * d[k], e[k] * e[k]);
    const v = Math.sqrt(s / (hop / 4));
    rms.push(v); if (v > top) top = v;
  }
  if (top < 0.003) return out;
  const loud = rms.filter((v) => v > top * 0.1);
  const th = Math.max(top * 0.12, (loud.reduce((a, b) => a + b, 0) / loud.length) * 0.6);
  let run = 0; let open = false;
  for (let i = 0; i < n; i++) {
    let want = rms[i] >= th;
    if (want) { run++; if (run % 4 === 0) want = false; } else run = 0;
    if (want !== open) { out.push({ t: i / 20, tag: want ? 'open' : 'closed' }); open = want; }
  }
  if (open) out.push({ t: n / 20, tag: 'closed' });
  return out[1]?.t === 0 ? out.slice(1) : out;
}
