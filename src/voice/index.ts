/**
 * 声から口の形を作る所の入口（docs/assetmaker/pro-contract.md §2.1）。どれも自前の計算だけ: モデルのファイルを使わない・外へ送らない・DOM を触らない。
 * 声は 1 本（モノラル）の Float32Array（-1〜1）と、その速さ（Hz）で渡す。左右のある音は toMono で 1 本にする。
 *
 *   台本の無い声 ─ mouthFromVoice ─┐
 *   台本のある声 ─ mouthFromReading（alignReading で時刻を決める）─┤
 *   時刻の分かる音素 ─ mouthFromPhones ─┼─ thinMouth ─ 口の印（MouthKey[]）
 *   声の無いセリフ ─ mouthFromText ─┘
 *   マイク ─ createVowelStream（今の口を聞く。録った後の間引きは thinMouth）
 */
import { alignReading } from './align.ts';
import { gateOf, noiseOf, openness, scaleOf, voicedAt } from './analyze.ts';
import { isRate, loudness, solid } from './dsp.ts';
import { mouthPieces } from './mouth.ts';
import { cleanMouthOptions, thinMouth } from './thin.ts';
import type { MouthKey, MouthOptions, Phone, Reading, VowelProfile } from './types.ts';

export { toMono } from './dsp.ts';
export { mouthFromVoice } from './analyze.ts';
export { mouthFromPhones } from './mouth.ts';
export { alignReading } from './align.ts';
export { mouthFromText } from './text.ts';
export { cleanMouthOptions, thinMouth, type MouthPiece } from './thin.ts';
export { speechSpans } from './spans.ts';
export { createVowelStream } from './stream.ts';
export { makeProfile, profileFromUnknown } from './calibrate.ts';
export { BUILTIN_PROFILES } from './profile.ts';
export { MOUTH_OPTIONS } from './types.ts';
export type * from './types.ts';

/**
 * 台本のある声 → 口。読みを声に当て、母音の形と順は台本のとおりに、開き具合はその母音の実際の大きさに合わせる（小さい声の所は 6 割まで小さく）。
 * 声が聞こえない音なら、口は閉じたまま。
 */
export function mouthFromReading(reading: Reading, pcm: Float32Array, rate: number, o?: Partial<MouthOptions>, profiles?: readonly VowelProfile[]): MouthKey[] {
  const q = cleanMouthOptions(o); const duration = rate > 0 && Number.isFinite(rate) ? pcm.length / rate : 0;
  const rms = isRate(rate) ? loudness(solid(pcm), rate) : new Float32Array(0); const voiced = voicedAt(rms, gateOf(rms, noiseOf(profiles)));
  if (!voiced.includes(1)) return thinMouth([], duration, q);
  const scale = scaleOf(rms, voiced);
  const open = (x: Phone): number => {
    let top = 0; for (let k = Math.round(x.t * 100); k <= Math.round((x.t + x.d) * 100) && k < rms.length; k++) top = Math.max(top, rms[k]);
    return 0.6 + 0.4 * openness(top, scale);
  };
  return thinMouth(mouthPieces(alignReading(reading, pcm, rate, profiles), q, open), duration, q);
}
