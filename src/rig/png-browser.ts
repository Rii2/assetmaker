// ブラウザの PNG の符号化・復号（PngCodec）。画面（panel.ts）と worker（rig-worker.ts）の両方から使う。
// canvas を通さない（canvas は乗算済みα で保持するので、半透明の画素の色が狂う）。
// deflate／inflate は CompressionStream／DecompressionStream（Node 18+ にもある）。チャンクの組み立てとフィルタの戻しは純粋な関数で、Node で試験できる。
import type { RGBAImage } from '../core/types.ts';
import { crc32 } from '../util/zip.ts';
import { RigError } from './types.ts';
import type { PngCodec } from './types.ts';

/** max = 出力の上限（バイト）。超えたら流しながら打ち切って Error を投げる（試験用の偽物は無視してよい）。 */
export type ByteTransform = (bytes: Uint8Array, max?: number) => Promise<Uint8Array>;

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

async function pipeThrough(bytes: Uint8Array, stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }, max = Infinity): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  // 書き込みと読み出しを同時に進める（片方だけ待つと詰まる）。書き込み側の失敗は読み出し側でも出るので、ここでは握って未処理の rejection にしない。
  const writing = (async () => { await w.write(bytes); await w.close(); })();
  let writeErr: unknown = null;
  writing.catch((e) => { writeErr = e; });
  const chunks: Uint8Array[] = [];
  let total = 0;
  const r = stream.readable.getReader();
  try {
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total > max) throw new Error('展開した大きさが上限を超えました');
    }
  } catch (e) {
    r.cancel().catch(() => {});
    w.abort(e).catch(() => {});
    throw e;
  }
  await writing.catch(() => {});
  if (writeErr) throw writeErr;
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

export const streamDeflate: ByteTransform = (b) => pipeThrough(b, new CompressionStream('deflate') as unknown as Parameters<typeof pipeThrough>[1]);
export const streamInflate: ByteTransform = (b, max) => pipeThrough(b, new DecompressionStream('deflate') as unknown as Parameters<typeof pipeThrough>[1], max);

function chunk(type: string, data: Uint8Array): Uint8Array {
  const b = new Uint8Array(12 + data.length);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(data, 8);
  dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
  return b;
}

/** RGBA 8bit・フィルタ 0（全行）の PNG にする。画素の値はそのまま（乗算しない）。 */
export async function encodePng(img: RGBAImage, deflate: ByteTransform): Promise<Uint8Array> {
  const { width: w, height: h } = img;
  if (!(w > 0) || !(h > 0)) throw new RigError('internal', 'PNG にできない大きさです');
  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = await deflate(raw);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = 6; // 8bit・RGBA
  const parts = [new Uint8Array(SIG), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const c of parts) { out.set(c, p); p += c.length; }
  return out;
}

const CHECKED = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
/** 取り込みの上限（リグは長辺 4096）に余裕を持たせた、復号の上限。 */
const MAX_SIDE = 8192;
const MAX_PIXELS = 4096 * 4096;
export interface PngLimit { side: number; pixels: number }
const bad = (m: string) => new RigError('bad_file', m);

/** フィルタを戻す（その場で）。bpp = 1 画素のバイト数（8bit 未満は 1）。 */
export function unfilter(raw: Uint8Array, rowBytes: number, rows: number, bpp: number): Uint8Array {
  const out = new Uint8Array(rowBytes * rows);
  for (let y = 0; y < rows; y++) {
    const ft = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y > 0 ? out[up + i] : 0;
      const c = y > 0 && i >= bpp ? out[up + i - bpp] : 0;
      let v: number;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw bad('PNG のフィルタが読めません');
      }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

/** PNG を RGBA にする。8bit の RGBA／RGB／グレー／グレー+α／パレット（1・2・4・8bit）に対応。インターレースと 16bit は bad_file。 */
export async function decodePng(bytes: Uint8Array, inflate: ByteTransform, limit: PngLimit = { side: MAX_SIDE, pixels: MAX_PIXELS }): Promise<RGBAImage> {
  if (bytes.length < 33 || SIG.some((v, i) => bytes[i] !== v)) throw bad('PNG ではありません');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = 0, h = 0, depth = 0, ctype = -1, interlace = 0;
  let plte: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idats: Uint8Array[] = [];
  let p = 8, sawEnd = false;
  while (p + 12 <= bytes.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    if (p + 12 + len > bytes.length) throw bad('PNG が途中で切れています');
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (CHECKED.has(type) && crc32(bytes.subarray(p + 4, p + 8 + len)) !== dv.getUint32(p + 8 + len)) throw bad(`PNG の ${type} の CRC が合いません`);
    if (type === 'IHDR') {
      if (len < 13) throw bad('PNG のヘッダが壊れています');
      w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = data[8]; ctype = data[9]; interlace = data[12];
      if (Math.max(w, h) > limit.side || w * h > limit.pixels) throw new RigError('too_large', `PNG が大きすぎます（${w}×${h}。長辺 ${limit.side}・${limit.pixels} 画素まで）`);
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') { sawEnd = true; break; }
    p += 12 + len;
  }
  if (ctype < 0 || !sawEnd || idats.length === 0) throw bad('PNG が壊れています');
  if (!(w > 0) || !(h > 0)) throw bad('PNG の大きさが読めません');
  if (interlace !== 0) throw bad('インターレースの PNG は読めません');
  if (depth === 16) throw bad('16bit の PNG は読めません');
  const chans = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : ctype === 6 ? 4 : 0;
  if (!chans) throw bad('PNG の色の型が読めません');
  const okDepth = ctype === 0 || ctype === 3 ? [1, 2, 4, 8].includes(depth) : depth === 8;
  if (!okDepth) throw bad('PNG のビット数が読めません');
  if (ctype === 3 && !plte) throw bad('PNG のパレットがありません');

  const joined = idats.length === 1 ? idats[0] : (() => {
    const o = new Uint8Array(idats.reduce((n, c) => n + c.length, 0));
    let q = 0;
    for (const c of idats) { o.set(c, q); q += c.length; }
    return o;
  })();
  const bitsPerPixel = chans * depth;
  const rowBytes = Math.ceil((w * bitsPerPixel) / 8);
  const expected = (rowBytes + 1) * h;
  let raw: Uint8Array;
  try { raw = await inflate(joined, expected); } catch { throw bad('PNG の中身が壊れているか、大きさが合いません'); }
  if (raw.length !== expected) throw bad('PNG の中身の大きさが合いません');
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const px = unfilter(raw, rowBytes, h, bpp);

  const data = new Uint8ClampedArray(w * h * 4);
  const max = (1 << depth) - 1;
  const sample = (row: number, idx: number): number => {
    if (depth === 8) return px[row + idx];
    const bit = idx * depth;
    return (px[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & max;
  };
  // tRNS: グレー・RGB は「この色は透明」の印・パレットは α の表。
  const trnsGray = ctype === 0 && trns && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
  const trnsRgb = ctype === 2 && trns && trns.length >= 6 ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]] : null;
  for (let y = 0; y < h; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ctype === 6) {
        const s = row + x * 4;
        data[o] = px[s]; data[o + 1] = px[s + 1]; data[o + 2] = px[s + 2]; data[o + 3] = px[s + 3];
      } else if (ctype === 2) {
        const s = row + x * 3;
        data[o] = px[s]; data[o + 1] = px[s + 1]; data[o + 2] = px[s + 2];
        data[o + 3] = trnsRgb && px[s] === trnsRgb[0] && px[s + 1] === trnsRgb[1] && px[s + 2] === trnsRgb[2] ? 0 : 255;
      } else if (ctype === 4) {
        const s = row + x * 2;
        data[o] = data[o + 1] = data[o + 2] = px[s]; data[o + 3] = px[s + 1];
      } else if (ctype === 0) {
        const v = sample(row, x);
        const g = depth === 8 ? v : Math.round((v * 255) / max);
        data[o] = data[o + 1] = data[o + 2] = g;
        data[o + 3] = v === trnsGray ? 0 : 255;
      } else {
        const i = sample(row, x);
        const pl = plte as Uint8Array;
        if (i * 3 + 2 >= pl.length) throw bad('PNG のパレットの番号が範囲外です');
        data[o] = pl[i * 3]; data[o + 1] = pl[i * 3 + 1]; data[o + 2] = pl[i * 3 + 2];
        data[o + 3] = trns && i < trns.length ? trns[i] : 255;
      }
    }
  }
  return { data, width: w, height: h };
}

export const browserPng: PngCodec = {
  encode: (img) => encodePng(img, streamDeflate),
  decode: (bytes) => decodePng(bytes, streamInflate),
};
