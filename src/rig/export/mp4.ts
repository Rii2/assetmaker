// H.264 の MP4 を組む（コマの並びは 1 本・moov を前に置く = 読み込みながら再生できる）。依存なし・Node で試験する。
// 音（AAC / Opus）を渡すと 2 本目のトラックを足し、映像と音を約 0.5 秒ずつ交互に置く。音が無ければ映像だけの 1 本。
// 入力は WebCodecs の VideoEncoder（avc: { format: 'avc' }）の出力: 長さ付きの NAL の塊と、decoderConfig.description（avcC の中身）。
// 契約 docs/assetmaker/top3-contract.md §3.3。

export interface VideoChunk {
  data: Uint8Array;
  key: boolean;
}

export interface Mp4Audio {
  codec: 'aac' | 'opus';
  sampleRate: number;
  channels: number;
  /** aac = AudioSpecificConfig・opus = OpusHead（WebCodecs の decoderConfig.description のまま）。 */
  config: Uint8Array;
  /** samples = その塊のサンプル数（1 チャンネルあたり）。 */
  chunks: readonly { data: Uint8Array; samples: number }[];
  /** 頭で捨てるサンプル数（エンコーダの遅れ）。 */
  delay: number;
}

/** 色の決まり（ISO/IEC 23091-2 の番号）。 */
export interface VideoColor {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}
const PRIM: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRC: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MTX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
/** 符号化器が使った色の決まり → 入れ物に書く番号（分からなければ書かない）。 */
export function colorOf(c: VideoColorSpaceInit | null | undefined): VideoColor | null {
  if (!c || !c.primaries || !c.transfer || !c.matrix) return null;
  const primaries = PRIM[c.primaries]; const transfer = TRC[c.transfer]; const matrix = MTX[c.matrix];
  return primaries === undefined || transfer === undefined || matrix === undefined ? null : { primaries, transfer, matrix, fullRange: c.fullRange === true };
}

export interface Mp4Input {
  width: number;
  height: number;
  /** 1 秒あたりのコマ数（整数）。 */
  fps: number;
  /** avcC の中身（decoderConfig.description）。 */
  avcC: Uint8Array;
  chunks: readonly VideoChunk[];
  audio?: Mp4Audio | null;
  color?: VideoColor | null;
}

class W {
  private parts: Uint8Array[] = [];
  length = 0;
  u8(v: number) { this.push(Uint8Array.of(v & 255)); return this; }
  u16(v: number) { this.push(Uint8Array.of((v >>> 8) & 255, v & 255)); return this; }
  u32(v: number) { this.push(Uint8Array.of((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255)); return this; }
  str(s: string) { this.push(new TextEncoder().encode(s)); return this; }
  zeros(n: number) { this.push(new Uint8Array(n)); return this; }
  bytes(b: Uint8Array) { this.push(b); return this; }
  private push(b: Uint8Array) { this.parts.push(b); this.length += b.length; }
  out(): Uint8Array {
    const o = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) { o.set(p, at); at += p.length; }
    return o;
  }
}

function box(type: string, ...body: Uint8Array[]): Uint8Array {
  const w = new W();
  const size = 8 + body.reduce((n, b) => n + b.length, 0);
  w.u32(size).str(type);
  for (const b of body) w.bytes(b);
  return w.out();
}
const full = (type: string, version: number, flags: number, body: Uint8Array): Uint8Array =>
  box(type, new W().u8(version).u8(flags >>> 16).u16(flags & 0xffff).bytes(body).out());

const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
const matrix = (w: W) => { for (const v of MATRIX) w.u32(v); return w; };

/** 音の検査。塊が無い・遅れを引くと何も残らないときは null（= 音なし）。 */
export function usableAudio(a: Mp4Audio | null | undefined): { audio: Mp4Audio; total: number } | null {
  if (!a || a.chunks.length === 0) return null;
  if (!Number.isInteger(a.sampleRate) || a.sampleRate <= 0) throw new RangeError('音の sampleRate は正の整数です');
  if (!Number.isInteger(a.channels) || a.channels < 1 || a.channels > 255) throw new RangeError('音の channels が正しくありません');
  if (!Number.isInteger(a.delay) || a.delay < 0) throw new RangeError('音の delay は 0 以上の整数です');
  if (a.codec === 'opus' && a.sampleRate !== 48000) throw new RangeError('Opus の sampleRate は 48000 です');
  if (a.config.length === 0) throw new RangeError('音の config がありません');
  let total = 0;
  for (const c of a.chunks) {
    if (!Number.isInteger(c.samples) || c.samples <= 0) throw new RangeError('音の塊の samples は正の整数です');
    total += c.samples;
  }
  return total > a.delay ? { audio: a, total } : null;
}

/** OpusHead を確かめて、pre-skip を delay にそろえた写しを返す（入れ物の遅れと食い違うと再生を断るブラウザがある）。 */
export function opusHead(config: Uint8Array, delay: number): Uint8Array {
  const magic = config.length >= 19 && String.fromCharCode(...config.subarray(0, 8)) === 'OpusHead';
  if (!magic || (config[18] !== 0 && config.length < 21 + config[9])) throw new RangeError('OpusHead が正しくありません');
  if (delay > 0xffff) throw new RangeError('Opus の delay が大きすぎます');
  const o = Uint8Array.from(config);   // slice は Buffer だと写しにならない
  new DataView(o.buffer).setUint16(10, delay, true);
  return o;
}

/** MPEG-4 の記述子（長さは 7 ビットずつの可変長）。 */
function descriptor(tag: number, ...body: Uint8Array[]): Uint8Array {
  const n = body.reduce((s, b) => s + b.length, 0);
  const len = [n & 0x7f];
  for (let v = n >>> 7; v > 0; v >>>= 7) len.unshift((v & 0x7f) | 0x80);
  const w = new W().u8(tag).bytes(Uint8Array.from(len));
  for (const b of body) w.bytes(b);
  return w.out();
}

function esds(a: Mp4Audio, total: number): Uint8Array {
  let bytes = 0;
  let biggest = 0;
  let peak = 0;
  // 1 秒の窓をずらして、いちばん多い所を最大ビットレートにする
  let from = 0;
  let winBytes = 0;
  let winSamples = 0;
  for (const c of a.chunks) {
    bytes += c.data.length;
    biggest = Math.max(biggest, c.data.length);
    winBytes += c.data.length;
    winSamples += c.samples;
    while (winSamples - a.chunks[from].samples >= a.sampleRate) {
      winBytes -= a.chunks[from].data.length;
      winSamples -= a.chunks[from].samples;
      from++;
    }
    peak = Math.max(peak, (winBytes * 8 * a.sampleRate) / Math.max(winSamples, a.sampleRate));
  }
  const avg = Math.round((bytes * 8 * a.sampleRate) / total);
  const max = Math.max(avg, Math.round(peak));
  const decoder = descriptor(4, new W().u8(0x40).u8(0x15).u8(biggest >>> 16).u16(biggest & 0xffff).u32(max).u32(avg).out(),
    descriptor(5, a.config));
  return full('esds', 0, 0, descriptor(3, new W().u16(0).u8(0).out(), decoder, descriptor(6, Uint8Array.of(2))));
}

function dOps(a: Mp4Audio): Uint8Array {
  const h = opusHead(a.config, a.delay);   // OpusHead は小さい桁が先・dOps は大きい桁が先
  const v = new DataView(h.buffer);
  return box('dOps', new W().u8(0).u8(h[9]).u16(v.getUint16(10, true)).u32(v.getUint32(12, true)).u16(v.getUint16(16, true))
    .u8(h[18]).bytes(h[18] === 0 ? new Uint8Array(0) : h.subarray(19, 21 + h[9])).out());
}

/** mdat の中のひと続き（同じトラックの塊の並び）。at = mdat の中身の先頭からの位置。 */
interface Run { count: number; at: number }

function stscOf(runs: readonly Run[]): Uint8Array {
  const w = new W();
  let entries = 0;
  runs.forEach((r, k) => {
    if (k > 0 && runs[k - 1].count === r.count) return;
    w.u32(k + 1).u32(r.count).u32(1);
    entries++;
  });
  return full('stsc', 0, 0, new W().u32(entries).bytes(w.out()).out());
}
function stszOf(list: readonly { data: Uint8Array }[]): Uint8Array {
  const w = new W().u32(0).u32(list.length);
  for (const c of list) w.u32(c.data.length);
  return full('stsz', 0, 0, w.out());
}
function stcoOf(runs: readonly Run[], base: number): Uint8Array {
  const w = new W().u32(runs.length);
  for (const r of runs) w.u32(base + r.at);
  return full('stco', 0, 0, w.out());
}

function audioTrak(a: Mp4Audio, total: number, runs: readonly Run[], base: number, presented: number): Uint8Array {
  const tkhd = full('tkhd', 0, 3, matrix(new W().u32(0).u32(0).u32(2).u32(0).u32(presented).zeros(8).u16(0).u16(1).u16(0x0100).u16(0))
    .u32(0).u32(0).out());
  const edts = box('edts', full('elst', 0, 0, new W().u32(1).u32(presented).u32(a.delay).u32(0x00010000).out()));
  const mdhd = full('mdhd', 0, 0, new W().u32(0).u32(0).u32(a.sampleRate).u32(total).u16(0x55c4).u16(0).out());
  const hdlr = full('hdlr', 0, 0, new W().u32(0).str('soun').zeros(12).str('SoundHandler').u8(0).out());
  const smhd = full('smhd', 0, 0, new W().u16(0).u16(0).out());
  const dinf = box('dinf', full('dref', 0, 0, new W().u32(1).bytes(full('url ', 0, 1, new Uint8Array(0))).out()));
  // samplerate は 16.16 なので 65535 を超える値は入らない（0 にして esds に任せる）
  const entry = box(a.codec === 'aac' ? 'mp4a' : 'Opus',
    new W().zeros(6).u16(1).zeros(8).u16(a.channels).u16(16).u16(0).u16(0).u16(a.sampleRate > 0xffff ? 0 : a.sampleRate).u16(0).out(),
    a.codec === 'aac' ? esds(a, total) : dOps(a));
  const stsd = full('stsd', 0, 0, new W().u32(1).bytes(entry).out());
  const sttsW = new W();
  let entries = 0;
  for (let k = 0; k < a.chunks.length;) {
    let n = 1;
    while (k + n < a.chunks.length && a.chunks[k + n].samples === a.chunks[k].samples) n++;
    sttsW.u32(n).u32(a.chunks[k].samples);
    entries++;
    k += n;
  }
  const stts = full('stts', 0, 0, new W().u32(entries).bytes(sttsW.out()).out());
  // 途中から再生するときに前もって読む数: AAC は 1 つ・Opus は 80 ms 分（いちばん短い塊で数える。最後の端数は除く）
  const shortest = a.chunks.reduce((m, c, k) => (k > 0 && k === a.chunks.length - 1 ? m : Math.min(m, c.samples)), Infinity);
  const roll = a.codec === 'aac' ? 1 : Math.ceil(3840 / shortest);
  const sgpd = full('sgpd', 1, 0, new W().str('roll').u32(2).u32(1).u16(-roll & 0xffff).out());
  const sbgp = full('sbgp', 0, 0, new W().str('roll').u32(1).u32(a.chunks.length).u32(1).out());
  const stbl = box('stbl', stsd, stts, stscOf(runs), stszOf(a.chunks), stcoOf(runs, base), sgpd, sbgp);
  return box('trak', tkhd, edts, box('mdia', mdhd, hdlr, box('minf', smhd, dinf, stbl)));
}

export function muxMp4(i: Mp4Input): Uint8Array {
  const { width, height, fps, chunks } = i;
  if (!Number.isInteger(fps) || fps <= 0) throw new RangeError('fps は正の整数です');
  if (chunks.length === 0) throw new RangeError('コマがありません');
  if (!chunks[0].key) throw new RangeError('最初のコマはキーフレームです');
  const timescale = fps * 1000;
  const delta = 1000;
  const duration = chunks.length * delta;
  const sound = usableAudio(i.audio);

  // 置く順: 音が無ければ映像をひと続き。あれば約 0.5 秒ずつ映像・音の順（音の時刻は遅れを引いた物）
  const order: Uint8Array[] = [];
  const videoRuns: Run[] = [];
  const audioRuns: Run[] = [];
  let bytes = 0;
  const place = (runs: Run[], list: readonly { data: Uint8Array }[], first: number, end: number) => {
    if (end <= first) return;
    runs.push({ count: end - first, at: bytes });
    for (let k = first; k < end; k++) { order.push(list[k].data); bytes += list[k].data.length; }
  };
  if (!sound) place(videoRuns, chunks, 0, chunks.length);
  else {
    const { audio } = sound;
    let v = 0;
    let s = 0;
    let at = -audio.delay;   // 次の音の塊の時刻（サンプル）
    for (let half = 1; v < chunks.length || s < audio.chunks.length; half++) {
      let end = v;
      while (end < chunks.length && end * 2 < half * fps) end++;
      place(videoRuns, chunks, v, end);
      v = end;
      end = s;
      while (end < audio.chunks.length && at * 2 < half * audio.sampleRate) at += audio.chunks[end++].samples;
      place(audioRuns, audio.chunks, s, end);
      s = end;
    }
  }
  // 音の見せる長さ（動画の目盛り）: 遅れを引いた残り。映像より長い分は見せない
  const presented = sound ? Math.max(1, Math.min(duration, Math.floor(((sound.total - sound.audio.delay) * timescale) / sound.audio.sampleRate))) : 0;

  const ftyp = box('ftyp', new W().str('isom').u32(512).str('isom').str('iso2').str('avc1').str('mp41').out());
  const mdatSize = 8 + bytes;

  const moov = (chunkOffset: number): Uint8Array => {
    const mvhd = full('mvhd', 0, 0, matrix(new W().u32(0).u32(0).u32(timescale).u32(duration).u32(0x00010000).u16(0x0100).zeros(10))
      .zeros(24).u32(sound ? 3 : 2).out());
    const tkhd = full('tkhd', 0, 3, matrix(new W().u32(0).u32(0).u32(1).u32(0).u32(duration).zeros(8).u16(0).u16(0).u16(0).u16(0))
      .u32(width << 16).u32(height << 16).out());
    const mdhd = full('mdhd', 0, 0, new W().u32(0).u32(0).u32(timescale).u32(duration).u16(0x55c4).u16(0).out());
    const hdlr = full('hdlr', 0, 0, new W().u32(0).str('vide').zeros(12).str('VideoHandler').u8(0).out());
    const vmhd = full('vmhd', 0, 1, new W().u16(0).u16(0).u16(0).u16(0).out());
    const dinf = box('dinf', full('dref', 0, 0, new W().u32(1).bytes(full('url ', 0, 1, new Uint8Array(0))).out()));
    const avc1 = box('avc1',
      new W().zeros(6).u16(1).u16(0).u16(0).zeros(12).u16(width).u16(height).u32(0x00480000).u32(0x00480000).u32(0).u16(1)
        .zeros(32).u16(0x0018).u16(0xffff).out(),
      box('avcC', i.avcC),
      ...(i.color ? [box('colr', new W().str('nclx').u16(i.color.primaries).u16(i.color.transfer).u16(i.color.matrix)
        .u8(i.color.fullRange ? 0x80 : 0).out())] : []));
    const stsd = full('stsd', 0, 0, new W().u32(1).bytes(avc1).out());
    const stts = full('stts', 0, 0, new W().u32(1).u32(chunks.length).u32(delta).out());
    const keys = chunks.map((c, k) => (c.key ? k + 1 : 0)).filter(Boolean);
    const stssW = new W().u32(keys.length);
    for (const k of keys) stssW.u32(k);
    const stss = full('stss', 0, 0, stssW.out());
    const stbl = box('stbl', stsd, stts, stss, stscOf(videoRuns), stszOf(chunks), stcoOf(videoRuns, chunkOffset));
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    if (!sound) return box('moov', mvhd, trak);
    return box('moov', mvhd, trak, audioTrak(sound.audio, sound.total, audioRuns, chunkOffset, presented));
  };
  // moov の大きさは chunkOffset の値に依らないので、1 回作って測り、本物の位置で作り直す
  const moovLen = moov(0).length;
  const dataStart = ftyp.length + moovLen + 8;
  if (dataStart + mdatSize > 0xffffffff) throw new RangeError('動画が大きすぎます（4GB 以上）');
  const out = new W().bytes(ftyp).bytes(moov(dataStart)).u32(mdatSize).str('mdat');
  for (const b of order) out.bytes(b);
  return out.out();
}
