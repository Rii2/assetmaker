// GIF89a エンコーダ（依存なし）。全コマ共通のパレット（番号 0 = 透明・1〜255 = 色）・LZW・コマごとに disposal 2。
import type { RGBAImage } from '../../core/types.ts';

interface Palette { rgb: Uint8Array; size: number }

/** 全コマの不透明画素から、最大 255 色のパレットと「色 → 番号」の引き方を作る。 */
function buildPalette(frames: readonly RGBAImage[]): { pal: Palette; lookup: (r: number, g: number, b: number) => number } {
  // 1) 正確な色で数える。4096 色を超えたら 5bit/チャンネルの度数表に切り替える。
  const exact = new Map<number, number>();
  let overflow = false;
  for (const f of frames) {
    const d = f.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      exact.set(k, (exact.get(k) ?? 0) + 1);
      if (exact.size > 4096) { overflow = true; break; }
    }
    if (overflow) break;
  }
  if (!overflow && exact.size <= 255) {
    const rgb = new Uint8Array(256 * 3);
    const index = new Map<number, number>();
    let n = 1;
    for (const k of exact.keys()) {
      rgb[n * 3] = k >> 16; rgb[n * 3 + 1] = (k >> 8) & 255; rgb[n * 3 + 2] = k & 255;
      index.set(k, n++);
    }
    return { pal: { rgb, size: n }, lookup: (r, g, b) => index.get((r << 16) | (g << 8) | b) ?? 1 };
  }

  // 2) 度数表（32768 マス）+ 中央値分割。
  const cnt = new Uint32Array(32768);
  const sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  for (const f of frames) {
    const d = f.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      cnt[k]++; sr[k] += d[i]; sg[k] += d[i + 1]; sb[k] += d[i + 2];
    }
  }
  const bins: number[] = [];
  for (let k = 0; k < 32768; k++) if (cnt[k] > 0) bins.push(k);
  const avg = (k: number): [number, number, number] => [sr[k] / cnt[k], sg[k] / cnt[k], sb[k] / cnt[k]];
  type Box = { items: number[]; total: number; ch: number; range: number };
  const measure = (items: number[]): Box => {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    let total = 0;
    for (const k of items) {
      const c = avg(k);
      for (let j = 0; j < 3; j++) { if (c[j] < lo[j]) lo[j] = c[j]; if (c[j] > hi[j]) hi[j] = c[j]; }
      total += cnt[k];
    }
    let ch = 0, range = hi[0] - lo[0];
    for (let j = 1; j < 3; j++) if (hi[j] - lo[j] > range) { range = hi[j] - lo[j]; ch = j; }
    return { items, total, ch, range };
  };
  const boxes: Box[] = [measure(bins)];
  while (boxes.length < 255) {
    let bi = -1, best = -1;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.items.length < 2) continue;
      const score = b.range * Math.sqrt(b.total);
      if (score > best) { best = score; bi = i; }
    }
    if (bi < 0) break;
    const b = boxes[bi];
    const ch = b.ch;
    const sorted = b.items.slice().sort((x, y) => avg(x)[ch] - avg(y)[ch]);
    let acc = 0, cut = 1;
    for (let i = 0; i < sorted.length - 1; i++) { acc += cnt[sorted[i]]; cut = i + 1; if (acc * 2 >= b.total) break; }
    boxes.splice(bi, 1, measure(sorted.slice(0, cut)), measure(sorted.slice(cut)));
  }
  const rgb = new Uint8Array(256 * 3);
  const bin2idx = new Int16Array(32768).fill(-1);
  boxes.forEach((b, bi) => {
    let r = 0, g = 0, bl = 0;
    for (const k of b.items) { r += sr[k]; g += sg[k]; bl += sb[k]; bin2idx[k] = bi + 1; }
    rgb[(bi + 1) * 3] = Math.round(r / b.total); rgb[(bi + 1) * 3 + 1] = Math.round(g / b.total); rgb[(bi + 1) * 3 + 2] = Math.round(bl / b.total);
  });
  const size = boxes.length + 1;
  return {
    pal: { rgb, size },
    lookup: (r, g, b) => {
      const v = bin2idx[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
      return v > 0 ? v : 1;
    },
  };
}

/** LZW（最小コード長 8）。コード表は prefix*256+byte の直引き。 */
function lzw(indices: Uint8Array): Uint8Array {
  const CLEAR = 256, EOI = 257;
  const out: number[] = [];
  let cur = 0, nbits = 0;
  const put = (code: number, size: number) => {
    cur |= code << nbits; nbits += size;
    while (nbits >= 8) { out.push(cur & 255); cur >>>= 8; nbits -= 8; }
  };
  const table = new Int32Array(4096 * 256);
  let next = 258, size = 9;
  put(CLEAR, size);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const c = indices[i];
    const k = prefix * 256 + c;
    const found = table[k];
    if (found !== 0) { prefix = found; continue; }
    put(prefix, size);
    if (next < 4096) {
      table[k] = next++;
      if (next > (1 << size) && size < 12) size++;
    } else {
      put(CLEAR, size);
      table.fill(0);
      next = 258; size = 9;
    }
    prefix = c;
  }
  put(prefix, size);
  put(EOI, size);
  if (nbits > 0) out.push(cur & 255);
  return Uint8Array.from(out);
}

/**
 * GIF にする。全コマ共通の 255 色 + 透明 1。α < 128 は透明。コマは毎回描き直す（disposal 2）。
 * 遅れは 1/100 秒で、丸めた誤差を次のコマへ送って配る（最小 2）。loop が false なら繰り返しの印（NETSCAPE2.0）を入れない。
 */
export function encodeGif(frames: readonly RGBAImage[], opt: { delayMs: number; loop: boolean }): Uint8Array {
  if (frames.length === 0) throw new Error('GIF: コマがありません');
  const w = frames[0].width, h = frames[0].height;
  if (w < 1 || h < 1 || w > 65535 || h > 65535) throw new Error('GIF: 大きさが範囲外です');
  for (const f of frames) if (f.width !== w || f.height !== h) throw new Error('GIF: コマの大きさが揃っていません');
  const { pal, lookup } = buildPalette(frames);
  const unit = Math.max(0, opt.delayMs / 10);

  const parts: Uint8Array[] = [];
  const head: number[] = [];
  const u16 = (v: number) => { head.push(v & 255, (v >> 8) & 255); };
  for (const ch of 'GIF89a') head.push(ch.charCodeAt(0));
  u16(w); u16(h);
  head.push(0xf7, 0, 0);
  parts.push(Uint8Array.from(head), pal.rgb.subarray(0, 768));
  if (opt.loop) parts.push(Uint8Array.from([0x21, 0xff, 0x0b, ...Array.from('NETSCAPE2.0', (c) => c.charCodeAt(0)), 3, 1, 0, 0, 0]));

  const cache = new Map<number, number>();
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi];
    // 丸めた誤差を次のコマへ送る（12 コマ／秒 = 8・8・9 …）。合計は長さ ±1/100 秒
    const delay = Math.max(2, Math.min(65535, Math.floor((fi + 1) * unit + 1e-9) - Math.floor(fi * unit + 1e-9)));
    const d = f.data;
    const idx = new Uint8Array(w * h);
    let last = -1, lastIdx = 0;
    for (let p = 0, i = 0; p < idx.length; p++, i += 4) {
      if (d[i + 3] < 128) { idx[p] = 0; continue; }
      const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      if (k === last) { idx[p] = lastIdx; continue; }
      let v = cache.get(k);
      if (v === undefined) { v = lookup(d[i], d[i + 1], d[i + 2]); cache.set(k, v); }
      last = k; lastIdx = v; idx[p] = v;
    }
    parts.push(Uint8Array.from([0x21, 0xf9, 4, 0x09, delay & 255, delay >> 8, 0, 0]));
    parts.push(Uint8Array.from([0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 8]));
    const data = lzw(idx);
    const blocks = new Uint8Array(data.length + Math.ceil(data.length / 255) + 1);
    let o = 0;
    for (let s = 0; s < data.length; s += 255) {
      const n = Math.min(255, data.length - s);
      blocks[o++] = n; blocks.set(data.subarray(s, s + n), o); o += n;
    }
    blocks[o++] = 0;
    parts.push(blocks.subarray(0, o));
  }
  parts.push(Uint8Array.of(0x3b));
  let total = 0;
  for (const p of parts) total += p.length;
  const res = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { res.set(p, o); o += p.length; }
  return res;
}
