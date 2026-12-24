/**
 * 声から口の形を作る所（docs/assetmaker/pro-contract.md §2）の型。このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 *
 * どれも自前の計算だけ（モデルのファイルを使わない・外へ送らない）。DOM を触らない・Node で試験できる。
 * 時刻は秒。声の波形は 1 本（モノラル）の Float32Array（-1〜1）と、その速さ（Hz）で渡す。
 */
import type { MouthKey, MouthShape } from '../rig/types.ts';

export type { MouthKey, MouthShape };

/**
 * 音素。母音 = 'a'・'i'・'u'・'e'・'o'（無声の母音は大文字）・'N' = ん・'cl' = っ・'pau' = 間・ほかは子音（'k'・'sh'・'my' など）。
 * AI サーバの /api/voice と /api/voice/reading が返す（VOICEVOX 互換エンジンの moras から）。
 */
export interface Phone { readonly p: string; readonly t: number; readonly d: number }
/** 時刻の分からない読み（AivisSpeech は長さを返さない・収録した声の台本）。並びだけ。 */
export type Reading = readonly string[];

/** 1 コマ分の判定（実時間のマイクと、録音の下ごしらえで共通）。 */
export interface VowelFrame { shape: MouthShape; level: number }

/** 口の作り方（10 アニメと 11 動画の「口パクの設定」で共通）。 */
export interface MouthOptions {
  /** 口を切り替える細かさ（1 秒のコマ数・8〜60）。印の時刻はこのコマの頭にそろう。 */
  fps: number;
  /** 1 つの口を保つ最短のコマ数（1〜6）。 */
  hold: number;
  /** 口を音より先に動かすコマ数（0〜3）。 */
  lead: number;
  /** ま・ば・ぱ行で必ず閉じる。 */
  lips: boolean;
  /** 母音の形を使う（false = 開け閉めだけ）。 */
  shapes: boolean;
}
export const MOUTH_OPTIONS: Readonly<MouthOptions> = { fps: 24, hold: 2, lead: 1, lips: true, shapes: true };

/** 声の見本（母音ごとの音色の平均とばらつき）。builtin は公表されている F1・F2 から計算で作った標準の見本。 */
export interface VowelProfile {
  readonly version: 1;
  readonly name: string;
  readonly builtin: boolean;
  /** a・i・u・e・o の順。1 本 = MFCC の c1〜c12。 */
  readonly mean: readonly (readonly number[])[];
  /** 次元ごとのばらつき（5 母音で共通・正の数）。 */
  readonly spread: readonly number[];
  /** 静かな時の大きさ（RMS）。これより十分大きい所だけを声とみなす。0 = その場で決める。 */
  readonly noise: number;
}
/** 較正の素材（あ・い・う・え・お を 1 つずつ伸ばした声と、静かな所）。 */
export interface ProfileTakes { readonly a: Float32Array; readonly i: Float32Array; readonly u: Float32Array; readonly e: Float32Array; readonly o: Float32Array; readonly silence?: Float32Array }

/** 声の区間（しゃべっている所）。 */
export interface SpeechSpan { from: number; to: number }

/** マイクの音を少しずつ渡して、今の口の形を聞く（実時間）。push は何サンプルでもよい（中で窓にまとめる）。 */
export interface VowelStream {
  push(samples: Float32Array, rate: number): void;
  /** 今の口。声が無ければ { shape: 'n', level: 0 }。 */
  readonly now: VowelFrame;
  /** 今の大きさ（RMS・0〜1）。音の計器に使う。 */
  readonly loudness: number;
  /** 見本を替える（null = 標準の見本）。 */
  setProfiles(profiles: readonly VowelProfile[] | null): void;
  reset(): void;
}
