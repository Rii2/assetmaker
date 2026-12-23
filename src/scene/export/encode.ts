// 音つきの動画を作る（WebCodecs。worker で動く）。入れ物は rig の mp4.ts・webm.ts。
// - 絵: canvas をそのまま VideoFrame にする。時刻はコマの番号から（1 秒 = fps コマ）。
// - 音: MP4 は AAC（使えなければ Opus）・WebM は Opus。符号化で頭に付く余り（delay）は入れ物に書いて、絵とのずれを無くす。
import { chooseVideo } from '../../rig/export/video.ts';
import { muxMp4 } from '../../rig/export/mp4.ts';
import type { Mp4Audio, VideoColor } from '../../rig/export/mp4.ts';
import { muxWebm } from '../../rig/export/webm.ts';
import { AUDIO_RATE, SceneError } from '../types.ts';
import { AUDIO_BITS } from './job.ts';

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
/** 符号化器が使った色の決まり → 入れ物に書く番号（分からなければ書かない）。 */
export function colorOf(c: VideoColorSpaceInit | null | undefined): VideoColor | null {
  if (!c || !c.primaries || !c.transfer || !c.matrix) return null;
  const primaries = PRIM[c.primaries]; const transfer = TRC[c.transfer]; const matrix = MTX[c.matrix];
  return primaries === undefined || transfer === undefined || matrix === undefined ? null : { primaries, transfer, matrix, fullRange: c.fullRange === true };
}

const copy = (b: AllowSharedBufferSource): Uint8Array => (b instanceof ArrayBuffer ? new Uint8Array(b.slice(0)) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : new Uint8Array(0));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** OpusHead（48 kHz・2 本）。符号化器が設定を出さないときの既定。 */
export function defaultOpusHead(preSkip = 312): Uint8Array {
  const b = new Uint8Array(19);
  b.set(new TextEncoder().encode('OpusHead')); b[8] = 1; b[9] = 2;
  const dv = new DataView(b.buffer);
  dv.setUint16(10, preSkip, true); dv.setUint32(12, AUDIO_RATE, true);
  return b;
}
/** AAC-LC・48 kHz・2 本の AudioSpecificConfig。 */
export const AAC_CONFIG = Uint8Array.from([0x11, 0x90]);
/** AAC の頭に付く余り。符号化器で違い（0・1024・2112 など）、WebCodecs は値を教えてくれない。測れないときの既定。 */
export const AAC_DELAY = 1024;

/** 元の音 a が、b の中で何サンプル遅れて出てくるか（0〜most）。はっきりしなければ null。 */
export function lagOf(a: Float32Array, b: Float32Array, from: number, len: number, most: number): number | null {
  let best = -1; let top = 0; let ea = 0;
  for (let i = 0; i < len; i++) ea += a[from + i] ** 2;
  for (let lag = 0; lag <= most && from + lag + len <= b.length; lag++) {
    let s = 0; let eb = 0;
    for (let i = 0; i < len; i++) { const y = b[from + lag + i]; s += a[from + i] * y; eb += y * y; }
    const c = s / Math.sqrt(ea * eb + 1e-12);
    if (c > top) { top = c; best = lag; }
  }
  return top > 0.7 ? best : null;
}
let aacDelay: Promise<number> | null = null;
/** 短い音を符号化して戻し、頭の余りを測る（測れたら覚える・数十 ms）。混んでいて間に合わないことがあるので 3 回まで試し、測れなかった値は覚えない。 */
function measureAacDelay(config: AudioEncoderConfig): Promise<number> {
  if (typeof AudioDecoder === 'undefined') return Promise.resolve(AAC_DELAY);
  return (aacDelay ??= (async () => {
    for (let i = 0; i < 3; i++) { const d = await tryAacDelay(config); if (d !== null) return d; }
    aacDelay = null;
    return AAC_DELAY;
  })());
}
async function tryAacDelay(config: AudioEncoderConfig): Promise<number | null> {
  const from = 12288; const len = 960; const n = 24576; const a = new Float32Array(n);
  // 高さが変わる短い音（同じ波がくり返さないので、ずれが 1 つに決まる）
  for (let i = 0; i < len; i++) { const t = i / AUDIO_RATE; a[from + i] = 0.5 * Math.sin((Math.PI * i) / len) ** 2 * Math.sin(2 * Math.PI * (400 * t + 90_000 * t * t)); }
  const packets: EncodedAudioChunk[] = []; const out: Float32Array[] = []; let description: Uint8Array = AAC_CONFIG;
  const enc = new AudioEncoder({ output: (c, meta) => { const d = meta?.decoderConfig?.description; if (d) description = copy(d); packets.push(c); }, error: () => undefined });
  const dec = new AudioDecoder({ output: (d) => { const x = new Float32Array(d.numberOfFrames); d.copyTo(x, { planeIndex: 0, format: 'f32-planar' }); out.push(x); d.close(); }, error: () => undefined });
  try {
    const work = (async (): Promise<number | null> => {
      enc.configure(config);
      const data = new Float32Array(n * 2); data.set(a); data.set(a, n);
      const src = new AudioData({ format: 'f32-planar', sampleRate: AUDIO_RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: 0, data });
      enc.encode(src); src.close();
      await enc.flush();
      dec.configure({ codec: config.codec, sampleRate: AUDIO_RATE, numberOfChannels: 2, description });
      packets.forEach((p) => dec.decode(p));
      await dec.flush();
      const b = new Float32Array(out.reduce((s, x) => s + x.length, 0)); let at = 0;
      for (const x of out) { b.set(x, at); at += x.length; }
      return lagOf(a, b, from, len, 4608);
    })();
    return await Promise.race([work, sleep(6000).then(() => null)]);
  } catch { return null; } finally {
    if (enc.state !== 'closed') enc.close();
    if (dec.state !== 'closed') dec.close();
  }
}

interface AudioPart { feed(l: Float32Array<ArrayBuffer>, r: Float32Array<ArrayBuffer>): Promise<void>; done(): Promise<Mp4Audio | null>; close(): void }

async function openAudio(format: 'mp4' | 'webm', notes: string[]): Promise<AudioPart | null> {
  if (typeof AudioEncoder === 'undefined') { notes.push('このブラウザは音を入れられないので、音なしで作りました。「音だけ」の WAV を別に書き出せます'); return null; }
  const base = { sampleRate: AUDIO_RATE, numberOfChannels: 2, bitrate: AUDIO_BITS };
  const tries: { codec: 'aac' | 'opus'; config: AudioEncoderConfig }[] = [{ codec: 'opus', config: { ...base, codec: 'opus' } }];
  if (format === 'mp4') tries.unshift({ codec: 'aac', config: { ...base, codec: 'mp4a.40.2' } });
  let picked: (typeof tries)[number] | null = null;
  for (const t of tries) if ((await AudioEncoder.isConfigSupported(t.config).catch(() => ({ supported: false }))).supported) { picked = t; break; }
  if (!picked) { notes.push('このブラウザは音を入れられないので、音なしで作りました。「音だけ」の WAV を別に書き出せます'); return null; }
  if (format === 'mp4' && picked.codec === 'opus') notes.push('このブラウザは AAC の音を作れないので、Opus の音を入れました。古い再生ソフトや編集ソフトでは鳴らないことがあります');
  const { codec, config } = picked;
  const aacSkip = codec === 'aac' ? await measureAacDelay(config) : 0;
  const chunks: { data: Uint8Array; samples: number }[] = [];
  let head: Uint8Array | null = null;
  let failure: Error | null = null;
  const enc = new AudioEncoder({
    output: (c, meta) => {
      const data = new Uint8Array(c.byteLength);
      c.copyTo(data);
      const d = meta?.decoderConfig?.description;
      if (d && !head) head = copy(d);
      const n = c.duration ? Math.round((c.duration * AUDIO_RATE) / 1_000_000) : 0;
      chunks.push({ data, samples: codec === 'aac' ? 1024 : n > 0 ? n : 960 });
    },
    error: (e) => { failure = e instanceof Error ? e : new Error(String(e)); },
  });
  enc.configure(config);
  let at = 0;
  const feed: AudioPart['feed'] = async (l, r) => {
    if (failure) throw failure;
    const n = l.length;
    if (!n) return;
    const data = new Float32Array(n * 2);
    data.set(l); data.set(r, n);
    const a = new AudioData({ format: 'f32-planar', sampleRate: AUDIO_RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((at * 1_000_000) / AUDIO_RATE), data });
    try { enc.encode(a); } finally { a.close(); }
    at += n;
    while (enc.encodeQueueSize > 16 && !failure) await sleep(2);
  };
  return {
    feed,
    async done() {
      // 符号化の遅れの分だけ終わりが欠けないように、無音を足して押し出す
      await feed(new Float32Array(4096), new Float32Array(4096));
      try { await enc.flush(); } catch (e) { throw failure ?? e; }
      if (failure) throw failure;
      enc.close();
      if (!chunks.length) return null;
      if (codec === 'aac') return { codec, sampleRate: AUDIO_RATE, channels: 2, config: head ?? AAC_CONFIG, chunks, delay: aacSkip };
      const h = head && head.length >= 19 ? head : defaultOpusHead();
      return { codec, sampleRate: AUDIO_RATE, channels: 2, config: h, chunks, delay: new DataView(h.buffer, h.byteOffset).getUint16(10, true) };
    },
    close() { if (enc.state !== 'closed') enc.close(); },
  };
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
