// VP9 / VP8 の WebM を組む（透明は BlockAdditions に入れる = Chrome・Firefox が透過で再生する形）。依存なし・Node で試験する。
// 音（Opus）を渡すと 2 本目のトラックを足し、時刻の順にクラスタへ混ぜて、頭出しの表（SeekHead・Cues）も書く。
// 入力は WebCodecs の VideoEncoder の出力（alpha: 'keep' のときは metadata.alphaSideData が透明の VP8/VP9 のコマ）。
// 契約 docs/assetmaker/top3-contract.md §3.3。

import { opusHead, usableAudio, type Mp4Audio, type VideoColor } from './mp4.ts';

export interface WebmChunk {
  data: Uint8Array;
  key: boolean;
  /** 透明のコマ（alphaSideData）。無ければ不透明。 */
  alpha?: Uint8Array;
}

export interface WebmInput {
  width: number;
  height: number;
  fps: number;
  codec: 'V_VP9' | 'V_VP8';
  /** 透明を入れるか（AlphaMode = 1・BlockAdditions）。 */
  alpha: boolean;
  chunks: readonly WebmChunk[];
  /** 音（Opus だけ）。 */
  audio?: (Mp4Audio & { codec: 'opus' }) | null;
  color?: VideoColor | null;
}

const te = new TextEncoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const o = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { o.set(p, at); at += p.length; }
  return o;
}

/** 大きさの可変長の整数（1〜8 バイト）。 */
export function vint(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('大きさが正しくありません');
  for (let len = 1; len <= 8; len++) {
    if (n < 2 ** (7 * len) - 1) {
      const o = new Uint8Array(len);
      let v = n;
      for (let i = len - 1; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); }
      o[0] |= 1 << (8 - len);
      return o;
    }
  }
  throw new RangeError('大きすぎます');
}

function idBytes(id: number): Uint8Array {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return Uint8Array.from(out);
}

export function el(id: number, ...body: Uint8Array[]): Uint8Array {
  const data = concat(body);
  return concat([idBytes(id), vint(data.length), data]);
}
function uint(v: number): Uint8Array {
  const out: number[] = [];
  let x = Math.max(0, Math.floor(v));
  do { out.unshift(x % 256); x = Math.floor(x / 256); } while (x > 0);
  return Uint8Array.from(out);
}
/** 大きい塊を何度も写さないための形: 頭だけ作り、中身は並びのまま後ろに付ける。 */
function elList(id: number, body: readonly Uint8Array[]): Uint8Array[] {
  let n = 0;
  for (const b of body) n += b.length;
  const out = [concat([idBytes(id), vint(n)])];
  for (const b of body) out.push(b);
  return out;
}
const sizeOf = (parts: readonly Uint8Array[]) => { let n = 0; for (const p of parts) n += p.length; return n; };
const elUint = (id: number, v: number) => el(id, uint(v));
const elStr = (id: number, s: string) => el(id, te.encode(s));
/** 位置は 8 バイトに固定（書く値で表の大きさが変わらない）。 */
function elPos(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v));
  return el(id, b);
}
function elFloat(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}

/** 正の整数（符号つきの欄）。先頭のビットが立つときは 0 を足す。 */
function sint(v: number): Uint8Array {
  const b = uint(v);
  return b[0] & 0x80 ? concat([Uint8Array.of(0), b]) : b;
}

/** Block / SimpleBlock の頭: トラック番号・相対の時刻（int16）・印。 */
function blockHead(rel: number, flags: number, track = 1): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = 0x80 | track;
  new DataView(b.buffer).setInt16(1, rel);
  b[3] = flags;
  return b;
}

const MAX_REL = 30_000;   // クラスタの中の相対の時刻（ms）は int16 に収める

export function muxWebm(i: WebmInput): Uint8Array {
  const { width, height, fps, chunks } = i;
  if (!(fps > 0)) throw new RangeError('fps は正の数です');
  if (chunks.length === 0) throw new RangeError('コマがありません');
  if (!chunks[0].key) throw new RangeError('最初のコマはキーフレームです');
  const frameMs = 1000 / fps;
  const durationMs = chunks.length * frameMs;
  const header = el(0x1a45dfa3,
    elUint(0x4286, 1), elUint(0x42f7, 1), elUint(0x42f2, 4), elUint(0x42f3, 8),
    elStr(0x4282, 'webm'), elUint(0x4287, 4), elUint(0x4285, 2));
  const info = el(0x1549a966, elUint(0x2ad7b1, 1_000_000), elStr(0x4d80, 'assetmaker'), elStr(0x5741, 'assetmaker'), elFloat(0x4489, durationMs));
  const color = i.color ? [el(0x55b0, elUint(0x55b1, i.color.matrix), elUint(0x55b9, i.color.fullRange ? 2 : 1),
    elUint(0x55ba, i.color.transfer), elUint(0x55bb, i.color.primaries))] : [];
  const video = el(0xe0, elUint(0xb0, width), elUint(0xba, height), ...(i.alpha ? [elUint(0x53c0, 1)] : []), ...color);
  const track = el(0xae, elUint(0xd7, 1), elUint(0x73c5, 1), elUint(0x83, 1), elUint(0x9c, 0), elStr(0x86, i.codec),
    ...(i.alpha ? [elUint(0x55ee, 1)] : []), video);
  const sound = soundBlocks(i.audio, durationMs);
  const tracks = el(0x1654ae6b, track, ...(sound ? [sound.track] : []));

  // クラスタは [頭, 中身, 中身…] の並びで持ち、写すのは最後の 1 回だけ
  const clusters: Uint8Array[][] = [];
  const cues: { time: number; cluster: number }[] = [];
  let cur: Uint8Array[] = [];
  let base = 0;
  let prev = 0;
  const flush = () => { if (cur.length) clusters.push(elList(0x1f43b675, [elUint(0xe7, base), ...cur])); cur = []; };
  const add = (parts: readonly Uint8Array[]) => { for (const p of parts) cur.push(p); };
  /** 時刻が until より前の音を入れる（同じ時刻なら映像が先 = キーフレームがクラスタの頭に来る）。 */
  let nextSound = 0;
  const addSound = (until: number) => {
    for (; sound && nextSound < sound.blocks.length && sound.blocks[nextSound].t < until; nextSound++) {
      const b = sound.blocks[nextSound];
      if (cur.length === 0 || b.t - base > MAX_REL) { flush(); base = b.t; }
      const head = blockHead(b.t - base, b.discardNs ? 0 : 0x80, 2);
      add(b.discardNs ? elList(0xa0, [...elList(0xa1, [head, b.data]), el(0x75a2, sint(b.discardNs))]) : elList(0xa3, [head, b.data]));
    }
  };
  chunks.forEach((c, k) => {
    const t = Math.round(k * frameMs);
    addSound(t);
    if (cur.length === 0 || c.key || t - base > MAX_REL) { flush(); base = t; }
    if (c.key) cues.push({ time: t, cluster: clusters.length });
    const rel = t - base;
    if (i.alpha && c.alpha) {
      const parts = elList(0xa1, [blockHead(rel, 0), c.data]);
      if (!c.key) parts.push(el(0xfb, new Uint8Array(new Int8Array([Math.max(-128, prev - t)]).buffer)));
      parts.push(el(0x75a1, el(0xa6, elUint(0xee, 1), el(0xa5, c.alpha))));
      add(elList(0xa0, parts));
    } else {
      add(elList(0xa3, [blockHead(rel, c.key ? 0x80 : 0), c.data]));
    }
    prev = t;
  });
  addSound(Infinity);
  flush();
  const body = [...(sound ? withIndex(info, tracks, clusters, cues) : [info, tracks])];
  for (const c of clusters) for (const p of c) body.push(p);
  return concat([header, ...elList(0x18538067, body)]);
}

interface SoundBlock { t: number; data: Uint8Array; discardNs: number }

/**
 * 音のトラックと、時刻（ms）つきの塊。時刻は遅れ（CodecDelay）を含む = 最初の塊が 0。
 * 映像より後ろに始まる塊は入れず、最後の塊のはみ出しは DiscardPadding で捨てる。
 */
function soundBlocks(a: WebmInput['audio'], durationMs: number): { track: Uint8Array; blocks: SoundBlock[] } | null {
  const ok = usableAudio(a);
  if (!ok) return null;
  const { audio } = ok;
  if (audio.codec !== 'opus') throw new RangeError('WebM の音は Opus だけです');
  const ns = (samples: number) => Math.round((samples * 1e9) / audio.sampleRate);
  const track = el(0xae, elUint(0xd7, 2), elUint(0x73c5, 2), elUint(0x83, 2), elUint(0x9c, 0), elStr(0x22b59c, 'und'), elStr(0x86, 'A_OPUS'),
    elUint(0x56aa, ns(audio.delay)), elUint(0x56bb, 80_000_000), el(0x63a2, opusHead(audio.config, audio.delay)),
    el(0xe1, elFloat(0xb5, audio.sampleRate), elUint(0x9f, audio.channels)));
  const end = audio.delay + Math.round((durationMs * audio.sampleRate) / 1000);
  const blocks: SoundBlock[] = [];
  let at = 0;
  for (const c of audio.chunks) {
    if (at >= end) break;
    const over = at + c.samples - end;
    blocks.push({ t: Math.round((at * 1000) / audio.sampleRate), data: c.data, discardNs: over > 0 ? ns(over) : 0 });
    at += c.samples;
  }
  return { track, blocks };
}

/** SeekHead・Info・Tracks・Cues（キーフレームごとにクラスタの位置）。位置は Segment の中身の先頭から。 */
function withIndex(info: Uint8Array, tracks: Uint8Array, clusters: readonly Uint8Array[][], cues: readonly { time: number; cluster: number }[]): Uint8Array[] {
  const seekHead = (infoAt: number, tracksAt: number, cuesAt: number) => {
    const seek = (id: number, at: number) => el(0x4dbb, el(0x53ab, idBytes(id)), elPos(0x53ac, at));
    return el(0x114d9b74, seek(0x1549a966, infoAt), seek(0x1654ae6b, tracksAt), seek(0x1c53bb6b, cuesAt));
  };
  const at: number[] = [];
  let n = 0;
  for (const c of clusters) { at.push(n); n += sizeOf(c); }
  const table = (first: number) => concat(elList(0x1c53bb6b,
    cues.map((c) => el(0xbb, elUint(0xb3, c.time), el(0xb7, elUint(0xf7, 1), elPos(0xf1, first + at[c.cluster]))))));
  const infoAt = seekHead(0, 0, 0).length;
  const tracksAt = infoAt + info.length;
  const cuesAt = tracksAt + tracks.length;
  return [seekHead(infoAt, tracksAt, cuesAt), info, tracks, table(cuesAt + table(0).length)];
}
