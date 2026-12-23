// 音つきの動画を作る（WebCodecs。worker で動く）。入れ物は rig の mp4.ts・webm.ts。
// - 絵: canvas をそのまま VideoFrame にする。時刻はコマの番号から（1 秒 = fps コマ）。
// - 音: MP4 は AAC（使えなければ Opus）・WebM は Opus。符号化で頭に付く余り（delay）は入れ物に書いて、絵とのずれを無くす。
import { chooseVideo } from '../../rig/export/video.ts';
import { muxMp4 } from '../../rig/export/mp4.ts';
import type { Mp4Audio, VideoColor } from '../../rig/export/mp4.ts';
import { copy, openAudio, sleep } from '../../rig/export/audio.ts';
import { muxWebm } from '../../rig/export/webm.ts';
import { SceneError } from '../types.ts';

export interface AvOptions { format: 'mp4' | 'webm'; width: number; height: number; fps: number; bits: number; alpha: boolean; audio: boolean }
export interface AvSink {
  /** n 番目のコマ（0 から順に）。 */
  addFrame(canvas: OffscreenCanvas): Promise<void>;
  /** 続きの音（48 kHz・左右）。 */
  addAudio(l: Float32Array<ArrayBuffer>, r: Float32Array<ArrayBuffer>): Promise<void>;
  /** 音はここまで（絵を描く前に、音の符号化を終わらせてしまう = 失敗に早く気づける）。 */
  endAudio(): Promise<void>;
  finish(): Promise<{ data: Uint8Array; notes: string[] }>;
  close(): void;
}
export type AvFactory = (o: AvOptions) => Promise<AvSink>;

const PRIM: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRC: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MTX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
export { AAC_CONFIG, AAC_DELAY, defaultOpusHead, lagOf } from '../../rig/export/audio.ts';

/** 符号化器が使った色の決まり → 入れ物に書く番号（分からなければ書かない）。 */
export function colorOf(c: VideoColorSpaceInit | null | undefined): VideoColor | null {
  if (!c || !c.primaries || !c.transfer || !c.matrix) return null;
  const primaries = PRIM[c.primaries]; const transfer = TRC[c.transfer]; const matrix = MTX[c.matrix];
  return primaries === undefined || transfer === undefined || matrix === undefined ? null : { primaries, transfer, matrix, fullRange: c.fullRange === true };
}

/** WebCodecs の版。使えない環境では SceneError('unsupported')。 */
export const webCodecsAv: AvFactory = async (o) => {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') throw new SceneError('unsupported', 'このブラウザは動画を作れません。Chrome か Edge の新しい版で開くか、「連番 PNG」を使ってください');
  const chosen = await chooseVideo({ format: o.format, fps: o.fps, alpha: o.alpha }, o.width, o.height, o.bits);
  if (!chosen) throw new SceneError('unsupported', `このブラウザでは ${o.format === 'mp4' ? 'MP4' : 'WebM'} を作れません（${o.width}×${o.height}）。大きさを下げるか、ほかの種類を使ってください`);
  const notes: string[] = [];
  if (o.alpha && !chosen.alpha) notes.push('このブラウザは透明な動画を作れないので、背景を黒で塗りました');
  const audio = o.audio ? await openAudio(o.format, notes) : null;
  const chunks: { data: Uint8Array; key: boolean; alpha?: Uint8Array }[] = [];
  let avcC: Uint8Array | null = null;
  let color: VideoColor | null = null;
  let failure: Error | null = null;
  let lastTs = -1;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const dc = meta?.decoderConfig;
      if (dc?.description && !avcC) avcC = copy(dc.description);
      if (dc?.colorSpace && !color) color = colorOf(dc.colorSpace);
      if (chunk.timestamp <= lastTs) failure = new Error('コマの順が入れ替わりました');
      lastTs = chunk.timestamp;
      const side = (meta as { alphaSideData?: AllowSharedBufferSource } | undefined)?.alphaSideData;
      chunks.push({ data, key: chunk.type === 'key', ...(side ? { alpha: copy(side) } : {}) });
    },
    error: (e) => { failure = e instanceof Error ? e : new Error(String(e)); },
  });
  try { enc.configure(chosen.config); } catch (e) { audio?.close(); throw e; }
  const keyEvery = Math.max(1, Math.round(o.fps * 2));
  const us = 1_000_000 / o.fps;
  let n = 0;
  let sound: Mp4Audio | null = null;
  return {
    async endAudio() { if (audio) sound = await audio.done(); },
    async addFrame(canvas) {
      if (failure) throw failure;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(n * us), duration: Math.round(us), alpha: chosen.alpha ? 'keep' : 'discard' });
      try { enc.encode(frame, { keyFrame: n % keyEvery === 0 }); } finally { frame.close(); }
      n++;
      while (enc.encodeQueueSize > 6 && !failure) await sleep(2);
    },
    async addAudio(l, r) { if (audio) await audio.feed(l, r); },
    async finish() {
      if (failure) throw failure;
      try { await enc.flush(); } catch (e) { throw failure ?? e; }
      if (failure) throw failure;
      enc.close();
      if (chunks.length !== n) throw new Error(`コマが欠けました（${chunks.length} / ${n}）`);
      const a = sound;
      if (o.format === 'mp4') {
        if (!avcC) throw new Error('H.264 の設定（avcC）を受け取れませんでした');
        return { data: muxMp4({ width: o.width, height: o.height, fps: o.fps, avcC, chunks, audio: a, color }), notes };
      }
      const wa = a && a.codec === 'opus' ? { ...a, codec: 'opus' as const } : null;
      return { data: muxWebm({ width: o.width, height: o.height, fps: o.fps, codec: chosen.webmId!, alpha: chosen.alpha, chunks, audio: wa, color }), notes };
    },
    close() { if (enc.state !== 'closed') enc.close(); audio?.close(); },
  };
};
