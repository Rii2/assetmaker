// 音の符号化（WebCodecs の AudioEncoder。MP4 は AAC〔使えなければ Opus〕・WebM は Opus）。10 アニメと 11 動画の書き出しで使う。
// 中身は src/scene/export/encode.ts にあった物をそのまま移した（動きは同じ。音を入れられない時の文だけ、呼ぶ側が選べる）。
import type { Mp4Audio } from './mp4.ts';
import { AUDIO_RATE } from '../../scene/types.ts';
import { AUDIO_BITS } from '../../scene/export/job.ts';

const SCENE_LOST = 'このブラウザは音を入れられないので、音なしで作りました。「音だけ」の WAV を別に書き出せます';
export const copy = (b: AllowSharedBufferSource): Uint8Array => (b instanceof ArrayBuffer ? new Uint8Array(b.slice(0)) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : new Uint8Array(0));
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

export interface AudioPart { feed(l: Float32Array<ArrayBuffer>, r: Float32Array<ArrayBuffer>): Promise<void>; done(): Promise<Mp4Audio | null>; close(): void }

/** 音の符号化器を開く。lost = 音を入れられない環境で notes に足す文。開けなければ null（音なしで作る）。 */
export async function openAudio(format: 'mp4' | 'webm', notes: string[], lost: string = SCENE_LOST): Promise<AudioPart | null> {
  if (typeof AudioEncoder === 'undefined') { notes.push(lost); return null; }
  const base = { sampleRate: AUDIO_RATE, numberOfChannels: 2, bitrate: AUDIO_BITS };
  const tries: { codec: 'aac' | 'opus'; config: AudioEncoderConfig }[] = [{ codec: 'opus', config: { ...base, codec: 'opus' } }];
  if (format === 'mp4') tries.unshift({ codec: 'aac', config: { ...base, codec: 'mp4a.40.2' } });
  let picked: (typeof tries)[number] | null = null;
  for (const t of tries) if ((await AudioEncoder.isConfigSupported(t.config).catch(() => ({ supported: false }))).supported) { picked = t; break; }
  if (!picked) { notes.push(lost); return null; }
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
