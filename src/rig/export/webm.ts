// VP9 / VP8 の WebM を組む（トラック 1 本・透明は BlockAdditions に入れる = Chrome・Firefox が透過で再生する形）。依存なし・Node で試験する。
// 入力は WebCodecs の VideoEncoder の出力（alpha: 'keep' のときは metadata.alphaSideData が透明の VP8/VP9 のコマ）。
// 契約 docs/assetmaker/top3-contract.md §3.3。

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
const elUint = (id: number, v: number) => el(id, uint(v));
const elStr = (id: number, s: string) => el(id, te.encode(s));
function elFloat(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}

/** Block / SimpleBlock の頭: トラック番号 1・相対の時刻（int16）・印。 */
function blockHead(rel: number, flags: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = 0x81;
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
  const video = el(0xe0, elUint(0xb0, width), elUint(0xba, height), ...(i.alpha ? [elUint(0x53c0, 1)] : []));
  const track = el(0xae, elUint(0xd7, 1), elUint(0x73c5, 1), elUint(0x83, 1), elUint(0x9c, 0), elStr(0x86, i.codec),
    ...(i.alpha ? [elUint(0x55ee, 1)] : []), video);
  const tracks = el(0x1654ae6b, track);

  const clusters: Uint8Array[] = [];
  let cur: Uint8Array[] = [];
  let base = 0;
  let prev = 0;
  const flush = () => { if (cur.length) clusters.push(el(0x1f43b675, elUint(0xe7, base), ...cur)); cur = []; };
  chunks.forEach((c, k) => {
    const t = Math.round(k * frameMs);
    if (cur.length === 0 || c.key || t - base > MAX_REL) { flush(); base = t; }
    const rel = t - base;
    if (i.alpha && c.alpha) {
      const parts = [el(0xa1, blockHead(rel, 0), c.data)];
      if (!c.key) parts.push(el(0xfb, new Uint8Array(new Int8Array([Math.max(-128, prev - t)]).buffer)));
      parts.push(el(0x75a1, el(0xa6, elUint(0xee, 1), el(0xa5, c.alpha))));
      cur.push(el(0xa0, ...parts));
    } else {
      cur.push(el(0xa3, blockHead(rel, c.key ? 0x80 : 0), c.data));
    }
    prev = t;
  });
  flush();
  const segment = el(0x18538067, info, tracks, ...clusters);
  return concat([header, segment]);
}
