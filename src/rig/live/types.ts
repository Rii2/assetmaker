/**
 * 「演じる」（カメラ・マイク・手動の盤でキャラクターを動かし、録って自分の動きにする）の型。正本は docs/assetmaker/pro-contract.md §4。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 *
 * 流れ: カメラの 1 コマ → AI サーバ（この PC の中の MediaPipe）→ FaceRaw → faceToLive（鏡・較正・強さ）→ なめらかに（filter）
 *       マイク → VowelStream（src/voice）→ 口だけ
 *       → LiveParams → livePose（FramePose）→ ステージ（setLive）と、録り（record）。
 * 映像と音は PC の外へ出さない・保存しない（録った音だけは、利用者が録った時に手元に残る）。
 */
import type { VowelProfile } from '../../voice/types.ts';
import type { MouthShape } from '../types.ts';

/**
 * AI サーバの /api/face/frame が返す、顔 1 つ分の生の値。左右は「写っている人から見た左右」（絵は反転せずに送る）。
 * shapes = ARKit と同じ名前の 52 の表情（0〜1）・matrix = 顔の向きと位置の 4×4（行ごとに 16 個）・box = 顔の外接（絵の幅と高さの比 [x, y, w, h]）。
 */
export interface FaceRaw {
  readonly shapes: Readonly<Record<string, number>>;
  readonly matrix: readonly number[];
  readonly box: readonly [number, number, number, number];
}

/** 口の今の形。 */
export interface LiveMouth { shape: MouthShape; level: number }

/**
 * 1 コマ分の演技の値。左右と向きは「画面で見た」もの（+ = 画面の右・下・時計回り）。L = 画面の左。
 * lid は 0 = 開いたまま・1 = 閉じる・負 = 見開く。brow は + = 上げる。tilt は + = 怒り。
 */
export interface LiveParams {
  turnX: number; turnY: number;
  /** 首のかしげ（度）。 */
  roll: number;
  gazeX: number; gazeY: number;
  lidL: number; lidR: number;
  browL: number; browR: number; browTilt: number;
  mouth: LiveMouth;
  /** 体のずれ（頭の幅を 1 とした比）。 */
  shiftX: number; shiftY: number;
  /** 近さ（1 = いつもの距離）。 */
  near: number;
}
export const LIVE_REST: Readonly<LiveParams> = {
  turnX: 0, turnY: 0, roll: 0, gazeX: 0, gazeY: 0, lidL: 0, lidR: 0, browL: 0, browR: 0, browTilt: 0,
  mouth: { shape: 'n', level: 0 }, shiftX: 0, shiftY: 0, near: 1,
};

/** 動かす所。切った所は 0（描いたまま）。 */
export type LivePart = 'turn' | 'gaze' | 'lids' | 'brows' | 'mouth' | 'body';
export const LIVE_PARTS: readonly { id: LivePart; name: string }[] = [
  { id: 'turn', name: '顔の向き' }, { id: 'gaze', name: '視線' }, { id: 'lids', name: 'まぶた' }, { id: 'brows', name: 'まゆ' }, { id: 'mouth', name: '口' }, { id: 'body', name: '体' },
];
export interface LiveOptions {
  /** 鏡のように動く（自分の右 = 画面の右）。false = 向かい合った人のように動く。 */
  mirror: boolean;
  /** なめらかさ（0 = そのまま・1 = とてもなめらか）。 */
  smooth: number;
  parts: Readonly<Record<LivePart, boolean>>;
  /** 効きの強さ（0〜2・1 = 標準）。 */
  gain: Readonly<Record<LivePart, number>>;
}
export const LIVE_OPTIONS: Readonly<LiveOptions> = {
  mirror: true, smooth: 0.5,
  parts: { turn: true, gaze: true, lids: true, brows: true, mouth: true, body: true },
  gain: { turn: 1, gaze: 1, lids: 1, brows: 1, mouth: 1, body: 1 },
};

/** 「正面を向いて、力を抜いた顔」の時の値（較正）。ここからの差で動かす。 */
export interface FaceCalib {
  readonly version: 1;
  /** 度。 */
  readonly yaw: number; readonly pitch: number; readonly roll: number;
  /** 顔の中心（絵の幅と高さの比）と、顔の幅（絵の幅の比）。 */
  readonly cx: number; readonly cy: number; readonly size: number;
  /** 力を抜いた時の表情の値（使う物だけ）。 */
  readonly shapes: Readonly<Record<string, number>>;
}

/** 録りの設定。 */
export interface RecordOptions {
  name: string;
  /** キーを置く細かさ（1 秒のコマ数）。 */
  fps: number;
  /** 間引きの強さ（0 = 全部のコマにキー・1 = 標準・2 = 強く間引く）。 */
  thin: number;
}

// ---- 顔を読む相手（作るのは src/ai/face-client.ts・動くのは ai-server の face.py）-----------------

export interface FaceStatus {
  /** この PC で使える（別の Python と、モデルのファイルが在る）。 */
  available: boolean;
  /** 読む係が今動いている。 */
  running: boolean;
  /** 使えない時の理由（画面にそのまま出す文）。 */
  reason: string;
}
/** 選べる機械（カメラ・マイク）。許しが出る前は、名前が空のことがある（その時は「カメラ 1」と出す）。 */
export interface LiveDevice { readonly id: string; readonly name: string }
/** 開いているカメラ（camera.ts の openCamera）。 */
export interface CameraLive {
  /** 自分の映像（小さな枠に出す。音は無い）。 */
  readonly video: HTMLVideoElement;
  readonly deviceId: string;
  /** 直近 1 秒に読めた顔の枚数。 */
  readonly rate: number;
  stop(): void;
}
/** 開いているマイク（mic.ts の openMic）。 */
export interface MicLive {
  readonly deviceId: string;
  readonly sampleRate: number;
  /** 見本を替える（null = 標準）。 */
  setProfiles(profiles: readonly VowelProfile[] | null): void;
  /** これから seconds 秒の音を集めて返す（声の見本づくり）。 */
  take(seconds: number, signal?: AbortSignal): Promise<Float32Array>;
  /** 音も録る。stopRecord は 48 kHz・モノラル（録っていなければ null）。 */
  startRecord(): void;
  stopRecord(): Float32Array | null;
  stop(): void;
}
export interface FaceLink {
  status(): Promise<FaceStatus>;
  /** JPEG を 1 枚渡す。null = 顔が写っていない・'busy' = 前の 1 枚を読んでいる途中（この 1 枚は捨てた）。 */
  send(jpeg: Blob, signal?: AbortSignal): Promise<FaceRaw | null | 'busy'>;
  /** 読む係を止める（メモリを返す）。 */
  stop(): Promise<void>;
}
