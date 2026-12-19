/**
 * 10 アニメの画面どうしの約束（UI-1 の枠と UI-2 の段が、互いのファイルを読まずに組めるようにする）。
 * 正本は docs/assetmaker/p9-contract.md §6。このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */
import type { PngCodec, RigAnimation, RigReply, RigRequest, RigStore } from './types.ts';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** worker への依頼（id は枠が振る）。 */
export type RigRequestBody = DistributiveOmit<RigRequest, 'id' | 'target'> extends infer R ? Exclude<R, { type: 'cancel' }> : never;
export interface RigCall<R> {
  /** error の返事は RigError で reject する。中止も RigError('cancelled')。 */
  promise: Promise<R>;
  cancel(): void;
}
export type RigProgressFn = (done: number, total: number, label: string) => void;

/** 段（③ 動きと着せ替え・④ 書き出し）が枠から受け取る物。 */
export interface RigSectionCtx {
  /** その段の中身を入れる要素（見出しと開け閉めは枠が持つ）。 */
  root: HTMLElement;
  store: RigStore;
  /** 今の向きで使えるプリセット。 */
  animations(): RigAnimation[];
  /** worker へ依頼する。T は返事の種類（'character'・'files'・'measure' など）。 */
  request<T extends RigReply['type']>(req: RigRequestBody, onProgress?: RigProgressFn): RigCall<Extract<RigReply, { type: T }>>;
  /** ファイルを 1 つ選ばせる（accept は '.psd' のような形）。やめたら null。 */
  pickFile(accept: string): Promise<File | null>;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  png: PngCodec;
  /** 処理中の表示（その段の下の進みの帯と「中止」・下の帯の仕事の札）。null で消す。 */
  setBusy(job: { text: string; ratio?: number; cancel?(): void } | null): void;
  /** 段の右の状態の文（「歩き・スキン 2」など）。 */
  setStatus(text: string): void;
}
export interface RigSection { dispose(): void }

/** `?e2e=1` のとき `window.__am.rig.debug` に出す物（通しの試験用）。 */
export interface RigDebug {
  store: RigStore;
  /** ステージの canvas。 */
  canvas: HTMLCanvasElement;
  /** 再生を止めて、時刻 t（秒）の絵を描く。自動の動きは、時刻 0 から同じ種で進めた物（毎回同じ絵になる）。 */
  renderAt(t: number): void;
  animations(): RigAnimation[];
  request: RigSectionCtx['request'];
  png: PngCodec;
}
