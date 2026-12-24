// 動画（MP4 = H.264・WebM = VP9 / VP8）を作る。符号化はブラウザの WebCodecs（worker でも使える）。入れ物は mp4.ts・webm.ts。
// 契約 docs/assetmaker/top3-contract.md §3.3。
// - コマは 1 枚ずつ add する（全部を持ち続けない）。大きさは偶数にそろえる（右と下に 1 画素を足す）。
// - MP4 は透明が使えないので、背景色の上に重ねる。WebM は透明を頼まれたら alpha: 'keep' を試し、使えなければ背景色に重ねて notes で知らせる。
import type { RGBAImage } from '../../core/types.ts';
import { colorOf, muxMp4, type Mp4Audio, type VideoChunk, type VideoColor } from './mp4.ts';
import { openAudio } from './audio.ts';
import { muxWebm, type WebmChunk } from './webm.ts';

export type VideoFormat = 'mp4' | 'webm';
export interface VideoOptions {
  format: VideoFormat;
  fps: number;
  width: number;
  height: number;
  /** 透明のまま入れたい（WebM だけ効く）。 */
  alpha: boolean;
  /** 透明を使わないときの地の色。 */
  background: [number, number, number];
  /** 入れる音（48 kHz・左右・動画と同じ長さ）。省略 = 音なし。 */
  audio?: { l: Float32Array; r: Float32Array };
}
export interface VideoSink {
  add(img: RGBAImage): Promise<void>;
  finish(): Promise<{ data: Uint8Array; notes: string[] }>;
  close(): void;
}
/** 動画の作り手（worker は WebCodecs の版・試験は偽物）。 */
export type VideoFactory = (o: VideoOptions) => Promise<VideoSink>;

/** ビューの byteOffset・byteLength だけの写し（buffer 全体ではない）。 */
export function bytesOf(v: ArrayBufferView): Uint8Array {
  return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
}

export const even = (n: number): number => n + (n % 2);

/** 偶数の大きさに広げ、alpha でなければ地の色に重ねた RGBA（アルファ 255）。 */
export function prepareFrame(img: RGBAImage, w: number, h: number, keepAlpha: boolean, bg: [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  if (!keepAlpha) for (let i = 0; i < out.length; i += 4) { out[i] = bg[0]; out[i + 1] = bg[1]; out[i + 2] = bg[2]; out[i + 3] = 255; }
  const d = img.data;
  for (let y = 0; y < Math.min(h, img.height); y++) {
    for (let x = 0; x < Math.min(w, img.width); x++) {
      const s = (y * img.width + x) * 4, o = (y * w + x) * 4;
      const a = d[s + 3];
      if (keepAlpha) { out[o] = d[s]; out[o + 1] = d[s + 1]; out[o + 2] = d[s + 2]; out[o + 3] = a; continue; }
      if (a === 0) continue;
      const k = a / 255;
      out[o] = Math.round(d[s] * k + bg[0] * (1 - k));
      out[o + 1] = Math.round(d[s + 1] * k + bg[1] * (1 - k));
      out[o + 2] = Math.round(d[s + 2] * k + bg[2] * (1 - k));
    }
  }
  return out;
}

const MP4_CODECS = ['avc1.640034', 'avc1.640033', 'avc1.64002A', 'avc1.4D0034', 'avc1.42E034', 'avc1.42E01F'];
const WEBM_CODECS: readonly { codec: string; id: 'V_VP9' | 'V_VP8' }[] = [{ codec: 'vp09.00.10.08', id: 'V_VP9' }, { codec: 'vp8', id: 'V_VP8' }];

export function bitrate(w: number, h: number, fps: number): number {
  return Math.round(Math.min(40_000_000, Math.max(1_000_000, w * h * fps * 0.2)));
}

export interface Chosen { config: VideoEncoderConfig; webmId?: 'V_VP9' | 'V_VP8'; alpha: boolean }

/** 使える符号化の設定（11 動画も使う）。bps = 1 秒のビット数（省略 = 大きさから決める）。 */
export async function chooseVideo(o: Pick<VideoOptions, 'format' | 'fps' | 'alpha'>, w: number, h: number, bps = bitrate(w, h, o.fps)): Promise<Chosen | null> {
  const base = { width: w, height: h, framerate: o.fps, bitrate: bps, bitrateMode: 'variable' as const };
  if (o.format === 'mp4') {
    for (const codec of MP4_CODECS) {
      const config: VideoEncoderConfig = { ...base, codec, avc: { format: 'avc' } };
      if ((await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }))).supported) return { config, alpha: false };
    }
    return null;
  }
  for (const wantAlpha of o.alpha ? [true, false] : [false]) {
    for (const c of WEBM_CODECS) {
      const config: VideoEncoderConfig = { ...base, codec: c.codec, ...(wantAlpha ? { alpha: 'keep' as const } : {}) };
      if ((await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }))).supported) return { config, webmId: c.id, alpha: wantAlpha };
    }
  }
  return null;
}

const NO_SOUND = 'このブラウザは音を入れられないので、音なしで作りました';

/** 音を 1 本ぶん符号化する。入れられない・失敗した時は null（notes に書いて、音なしで作る）。 */
async function encodeSound(format: VideoFormat, sound: { l: Float32Array; r: Float32Array }, notes: string[]): Promise<Mp4Audio | null> {
  let part: Awaited<ReturnType<typeof openAudio>> = null;
  try {
    part = await openAudio(format, notes, NO_SOUND);
    if (!part) return null;
    const step = 4800; // 0.1 秒ずつ渡す
    for (let at = 0; at < sound.l.length; at += step) await part.feed(new Float32Array(sound.l.subarray(at, at + step)), new Float32Array(sound.r.subarray(at, at + step)));
    return await part.done();
  } catch (e) {
    notes.push(`音を入れられなかったので、音なしで作りました（${e instanceof Error ? e.message : String(e)}）`);
    return null;
  } finally {
    part?.close();
  }
}

/** WebCodecs の版。使えない環境（古いブラウザ・Node）では Error。 */
export const webCodecsVideo: VideoFactory = async (o) => {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') throw new Error('このブラウザは動画を作れません（WebCodecs がありません）');
  const w = even(o.width), h = even(o.height);
  const chosen = await chooseVideo(o, w, h);
  if (!chosen) throw new Error(`このブラウザでは ${o.format.toUpperCase()} を作れません（${w}×${h}）`);
  const notes: string[] = [];
  if (o.format === 'webm' && o.alpha && !chosen.alpha) notes.push('このブラウザは透明な WebM を作れないので、背景を塗りました');
  // 音は先に符号化してしまう（失敗に早く気づける）
  const audio = o.audio ? await encodeSound(o.format, o.audio, notes) : null;
  const chunks: (VideoChunk & { alpha?: Uint8Array })[] = [];
  let avcC: Uint8Array | null = null;
  // 色の決まり。WebM に書かないと、画像の回路で復号する PC の Edge と Chrome で 2 コマ目から絵が止まる（MP4 は書かなくても動くので、前のまま）
  let color: VideoColor | null = null;
  let failure: Error | null = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const desc = meta?.decoderConfig?.description;
      if (desc && !avcC) avcC = desc instanceof ArrayBuffer ? new Uint8Array(desc.slice(0)) : bytesOf(desc as ArrayBufferView);
      if (!color) color = colorOf(meta?.decoderConfig?.colorSpace);
      const side = (meta as { alphaSideData?: BufferSource } | undefined)?.alphaSideData;
      const alpha = side ? (side instanceof ArrayBuffer ? new Uint8Array(side.slice(0)) : bytesOf(side as ArrayBufferView)) : undefined;
      chunks.push({ data, key: chunk.type === 'key', alpha });
    },
    error: (e) => { failure = e instanceof Error ? e : new Error(String(e)); },
  });
  enc.configure(chosen.config);
  const keyEvery = Math.max(1, Math.round(o.fps * 2));
  let n = 0;
  const frameUs = 1_000_000 / o.fps;
  return {
    async add(img) {
      if (failure) throw failure;
      const data = prepareFrame(img, w, h, chosen.alpha, o.background);
      const frame = new VideoFrame(data, { format: 'RGBA', codedWidth: w, codedHeight: h, timestamp: Math.round(n * frameUs), duration: Math.round(frameUs) });
      try {
        enc.encode(frame, { keyFrame: n % keyEvery === 0 });
      } finally {
        frame.close();
      }
      n++;
      // 符号化が追いつくまで少し待つ（コマを溜めすぎない）
      while (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5));
    },
    async finish() {
      // 符号化器が終わり際に止まると、flush は「閉じた符号化器」のエラーになる。先に受け取った本当の理由を出す
      if (failure) throw failure;
      try { await enc.flush(); } catch (e) { throw failure ?? e; }
      if (failure) throw failure;
      enc.close();
      if (o.format === 'mp4') {
        if (!avcC) throw new Error('H.264 の設定（avcC）を受け取れませんでした');
        return { data: muxMp4({ width: w, height: h, fps: o.fps, avcC, chunks, audio }), notes };
      }
      const webmChunks: WebmChunk[] = chunks;
      const wa = audio && audio.codec === 'opus' ? { ...audio, codec: 'opus' as const } : null;
      return { data: muxWebm({ width: w, height: h, fps: o.fps, codec: chosen.webmId!, alpha: chosen.alpha, chunks: webmChunks, audio: wa, color }), notes };
    },
    close() { if (enc.state !== 'closed') enc.close(); },
  };
};
