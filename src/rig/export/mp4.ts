// H.264 の MP4 を組む（コマの並びは 1 本・トラック 1 本・moov を前に置く = 読み込みながら再生できる）。依存なし・Node で試験する。
// 入力は WebCodecs の VideoEncoder（avc: { format: 'avc' }）の出力: 長さ付きの NAL の塊と、decoderConfig.description（avcC の中身）。
// 契約 docs/assetmaker/top3-contract.md §3.3。

export interface VideoChunk {
  data: Uint8Array;
  key: boolean;
}

export interface Mp4Input {
  width: number;
  height: number;
  /** 1 秒あたりのコマ数（整数）。 */
  fps: number;
  /** avcC の中身（decoderConfig.description）。 */
  avcC: Uint8Array;
  chunks: readonly VideoChunk[];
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

export function muxMp4(i: Mp4Input): Uint8Array {
  const { width, height, fps, chunks } = i;
  if (!Number.isInteger(fps) || fps <= 0) throw new RangeError('fps は正の整数です');
  if (chunks.length === 0) throw new RangeError('コマがありません');
  if (!chunks[0].key) throw new RangeError('最初のコマはキーフレームです');
  const timescale = fps * 1000;
  const delta = 1000;
  const duration = chunks.length * delta;

  const ftyp = box('ftyp', new W().str('isom').u32(512).str('isom').str('iso2').str('avc1').str('mp41').out());
  const mdatSize = 8 + chunks.reduce((n, c) => n + c.data.length, 0);

  const moov = (chunkOffset: number): Uint8Array => {
    const mvhd = full('mvhd', 0, 0, matrix(new W().u32(0).u32(0).u32(timescale).u32(duration).u32(0x00010000).u16(0x0100).zeros(10))
      .zeros(24).u32(2).out());
    const tkhd = full('tkhd', 0, 3, matrix(new W().u32(0).u32(0).u32(1).u32(0).u32(duration).zeros(8).u16(0).u16(0).u16(0).u16(0))
      .u32(width << 16).u32(height << 16).out());
    const mdhd = full('mdhd', 0, 0, new W().u32(0).u32(0).u32(timescale).u32(duration).u16(0x55c4).u16(0).out());
    const hdlr = full('hdlr', 0, 0, new W().u32(0).str('vide').zeros(12).str('VideoHandler').u8(0).out());
    const vmhd = full('vmhd', 0, 1, new W().u16(0).u16(0).u16(0).u16(0).out());
    const dinf = box('dinf', full('dref', 0, 0, new W().u32(1).bytes(full('url ', 0, 1, new Uint8Array(0))).out()));
    const avc1 = box('avc1',
      new W().zeros(6).u16(1).u16(0).u16(0).zeros(12).u16(width).u16(height).u32(0x00480000).u32(0x00480000).u32(0).u16(1)
        .zeros(32).u16(0x0018).u16(0xffff).out(),
      box('avcC', i.avcC));
    const stsd = full('stsd', 0, 0, new W().u32(1).bytes(avc1).out());
    const stts = full('stts', 0, 0, new W().u32(1).u32(chunks.length).u32(delta).out());
    const keys = chunks.map((c, k) => (c.key ? k + 1 : 0)).filter(Boolean);
    const stssW = new W().u32(keys.length);
    for (const k of keys) stssW.u32(k);
    const stss = full('stss', 0, 0, stssW.out());
    const stsc = full('stsc', 0, 0, new W().u32(1).u32(1).u32(chunks.length).u32(1).out());
    const stszW = new W().u32(0).u32(chunks.length);
    for (const c of chunks) stszW.u32(c.data.length);
    const stsz = full('stsz', 0, 0, stszW.out());
    const stco = full('stco', 0, 0, new W().u32(1).u32(chunkOffset).out());
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    return box('moov', mvhd, trak);
  };
  // moov の大きさは chunkOffset の値に依らないので、1 回作って測り、本物の位置で作り直す
  const moovLen = moov(0).length;
  const dataStart = ftyp.length + moovLen + 8;
  if (dataStart + mdatSize > 0xffffffff) throw new RangeError('動画が大きすぎます（4GB 以上）');
  const out = new W().bytes(ftyp).bytes(moov(dataStart)).u32(mdatSize).str('mdat');
  for (const c of chunks) out.bytes(c.data);
  return out.out();
}
