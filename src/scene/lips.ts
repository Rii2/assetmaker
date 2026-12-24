// 読み込んだ声（録音・歌）から、口の形を作る。計算は src/voice（docs/assetmaker/pro-contract.md §2.1）。
import { mouthFromVoice, toMono } from '../voice/index.ts';
import { AUDIO_RATE } from './types.ts';
import type { MouthKey } from './types.ts';
import type { Pcm } from './mix.ts';

/** 台本の無い声 → 口の印（形と開き具合つき・標準の作り方）。左右は 1 本にまとめてから聞く。声が聞こえなければ、閉じたまま。 */
export const mouthFromPcm = (pcm: Pcm): MouthKey[] => mouthFromVoice(toMono(pcm.channels), AUDIO_RATE);
