// 絵のファイルの頭を読む: 形式・大きさ・細かさ・透明・色の設定・解像度。画素は開かない。DOM なし。docs/assetmaker/delivery-contract.md §2。
// 保存する PNG に「sRGB・解像度」の印を付けるのもここ（tagPng）。
import { parseIcc, profileLabel } from './icc.ts';

export type FileFormat = 'png' | 'jpg' | 'webp' | 'gif' | 'psd' | 'svg' | 'other';
export type ColorMode = 'RGB' | 'CMYK' | 'グレー' | 'インデックス' | 'ほか';
export interface FileInfo {
  format: FileFormat;
  width: number;
  height: number;
  /** 1 チャンネルの細かさ（8・16 など）。 */
  bits: number;
  mode: ColorMode;
  /** 透明を持てる形で書かれている（実際に透けているかは画素を見る）。 */
  alpha: boolean;
  /** 色の設定。none = 何も書いていない（sRGB と見なされる）。 */
  color: { kind: 'none' | 'srgb' | 'other'; name: string | null };
  dpi: number | null;
  /** 動く絵（APNG・動く GIF・動く WebP）。 */
  animated: boolean;
}
export type Inflate = (b: Uint8Array, max: number) => Promise<Uint8Array>;

const text = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));
const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const isPng = (b: Uint8Array): boolean => PNG_SIG.every((v, i) => b[i] === v);
const cleanDpi = (v: number): number | null => (Number.isFinite(v) && v >= 1 && v <= 30000 ? Math.round(v * 10) / 10 : null);

interface Chunk { type: string; at: number; size: number }
function pngChunks(b: Uint8Array): Chunk[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const out: Chunk[] = [];
  for (let at = 8; at + 12 <= b.length;) {
    const size = v.getUint32(at); const type = text(b, at + 4, 4);
    if (at + 12 + size > b.length) break;
    out.push({ type, at: at + 8, size });
    if (type === 'IEND') break;
    at += 12 + size;
  }
  return out;
}

function iccColor(profile: Uint8Array): FileInfo['color'] {
  const p = parseIcc(profile);
  if (!p) return { kind: 'other', name: '読めない設定' };
  return p.srgb ? { kind: 'srgb', name: 'sRGB' } : { kind: 'other', name: profileLabel(p) };
}

async function readPng(b: Uint8Array, inflate: Inflate): Promise<FileInfo | null> {
  const list = pngChunks(b); const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const h = list[0];
  if (!h || h.type !== 'IHDR' || h.size < 13) return null;
  const type = b[h.at + 9]; const find = (t: string): Chunk | undefined => list.find((c) => c.type === t);
  let color: FileInfo['color'] = { kind: 'none', name: null };
  const icc = find('iCCP'); const cicp = find('cICP');
  if (cicp && cicp.size >= 4) color = b[cicp.at] === 1 && b[cicp.at + 1] === 13 ? { kind: 'srgb', name: 'sRGB' } : { kind: 'other', name: b[cicp.at] === 12 ? 'Display P3' : b[cicp.at] === 9 ? 'BT.2020' : 'ほかの色の設定' };
  else if (icc) {
    const end = b.indexOf(0, icc.at);
    try { color = end > 0 && end < icc.at + icc.size ? iccColor(await inflate(b.subarray(end + 2, icc.at + icc.size), 8 * 1024 * 1024)) : { kind: 'other', name: '読めない設定' }; } catch { color = { kind: 'other', name: '読めない設定' }; }
  } else if (find('sRGB')) color = { kind: 'srgb', name: 'sRGB' };
  const p = find('pHYs');
  return {
    format: 'png', width: v.getUint32(h.at), height: v.getUint32(h.at + 4), bits: b[h.at + 8], mode: type === 3 ? 'インデックス' : type === 0 || type === 4 ? 'グレー' : 'RGB',
    alpha: type === 4 || type === 6 || !!find('tRNS'), color, dpi: p && p.size >= 9 && b[p.at + 8] === 1 ? cleanDpi(v.getUint32(p.at) * 0.0254) : null, animated: !!find('acTL'),
  };
}

function readJpg(b: Uint8Array): FileInfo | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const icc: { n: number; d: Uint8Array }[] = [];
  let size: { w: number; h: number; bits: number; n: number } | null = null; let dpi: number | null = null; let exifDpi: number | null = null;
  for (let at = 2; at + 4 <= b.length;) {
    if (b[at] !== 0xff) { at++; continue; }
    const m = b[at + 1];
    if (m === 0xff) { at++; continue; }
    if (m === 0xda || m === 0xd9) break;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { at += 2; continue; }
    const len = v.getUint16(at + 2); const d = at + 4; const end = Math.min(b.length, at + 2 + len);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && end - d >= 6) size = { bits: b[d], h: v.getUint16(d + 1), w: v.getUint16(d + 3), n: b[d + 5] };
    else if (m === 0xe0 && text(b, d, 4) === 'JFIF' && end - d >= 12) { const x = v.getUint16(d + 8); dpi = b[d + 7] === 1 ? cleanDpi(x) : b[d + 7] === 2 ? cleanDpi(x * 2.54) : null; }
    else if (m === 0xe1 && text(b, d, 4) === 'Exif') exifDpi = readExifDpi(b.subarray(d + 6, end));
    else if (m === 0xe2 && text(b, d, 11) === 'ICC_PROFILE') icc.push({ n: b[d + 12], d: b.subarray(d + 14, end) });
    at += 2 + Math.max(2, len);
  }
  if (!size) return null;
  let color: FileInfo['color'] = { kind: 'none', name: null };
  if (icc.length) {
    icc.sort((x, y) => x.n - y.n); const all = new Uint8Array(icc.reduce((s, c) => s + c.d.length, 0)); let o = 0;
    for (const c of icc) { all.set(c.d, o); o += c.d.length; }
    color = iccColor(all);
  }
  return { format: 'jpg', width: size.w, height: size.h, bits: size.bits, mode: size.n === 4 ? 'CMYK' : size.n === 1 ? 'グレー' : 'RGB', alpha: false, color, dpi: exifDpi ?? dpi, animated: false };
}
function readExifDpi(t: Uint8Array): number | null {
  if (t.length < 14) return null;
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength); const le = t[0] === 0x49; const ifd = v.getUint32(4, le);
  if (ifd + 2 > t.length) return null;
  let res: number | null = null; let unit = 2;
  for (let i = 0, n = v.getUint16(ifd, le); i < n && ifd + 14 + i * 12 <= t.length; i++) {
    const e = ifd + 2 + i * 12; const tag = v.getUint16(e, le);
    if (tag === 0x011a) { const o = v.getUint32(e + 8, le); if (o + 8 <= t.length) res = v.getUint32(o, le) / (v.getUint32(o + 4, le) || 1); }
    if (tag === 0x0128) unit = v.getUint16(e + 8, le);
  }
  return res === null || unit === 1 ? null : cleanDpi(unit === 3 ? res * 2.54 : res);
}

function readWebp(b: Uint8Array): FileInfo | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); let out: FileInfo | null = null; let color: FileInfo['color'] = { kind: 'none', name: null };
  for (let at = 12; at + 8 <= b.length;) {
    const type = text(b, at, 4); const size = v.getUint32(at + 4, true); const d = at + 8;
    if (d + size > b.length) break;
    if (type === 'VP8X' && size >= 10) out = { format: 'webp', width: 1 + (b[d + 4] | (b[d + 5] << 8) | (b[d + 6] << 16)), height: 1 + (b[d + 7] | (b[d + 8] << 8) | (b[d + 9] << 16)), bits: 8, mode: 'RGB', alpha: (b[d] & 16) !== 0, color, dpi: null, animated: (b[d] & 2) !== 0 };
    else if (type === 'ICCP') color = iccColor(b.subarray(d, d + size));
    else if (type === 'VP8L' && !out && size >= 5) { const n = v.getUint32(d + 1, true); out = { format: 'webp', width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff), bits: 8, mode: 'RGB', alpha: ((n >>> 28) & 1) === 1, color, dpi: null, animated: false }; }
    else if (type === 'VP8 ' && !out && size >= 10) out = { format: 'webp', width: v.getUint16(d + 6, true) & 0x3fff, height: v.getUint16(d + 8, true) & 0x3fff, bits: 8, mode: 'RGB', alpha: false, color, dpi: null, animated: false };
    at = d + size + (size & 1);
  }
  return out ? { ...out, color } : null;
}

const PSD_MODES: Record<number, ColorMode> = { 1: 'グレー', 2: 'インデックス', 3: 'RGB', 4: 'CMYK' };
function readPsdHead(b: Uint8Array): FileInfo | null {
  if (b.length < 38) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const channels = v.getUint16(12); const mode = PSD_MODES[v.getUint16(24)] ?? 'ほか';
  let at = 30 + v.getUint32(26);
  if (at + 4 > b.length) return null;
  const end = Math.min(b.length, at + 4 + v.getUint32(at)); at += 4;
  let color: FileInfo['color'] = { kind: 'none', name: null }; let dpi: number | null = null;
  while (at + 12 <= end && text(b, at, 4) === '8BIM') {
    const id = v.getUint16(at + 4); const name = b[at + 6] + 1; const s = at + 6 + name + (name & 1);
    if (s + 4 > end) break;
    const size = v.getUint32(s); const d = s + 4;
    if (d + size > end) break;
    if (id === 1039 && size > 0) color = iccColor(b.subarray(d, d + size));
    // 横の解像度（16.16 の固定小数・1 = 1 インチあたり・2 = 1 cm あたりの表示だけの違いで、数は必ずインチ）
    if (id === 1005 && size >= 4) dpi = cleanDpi(v.getUint32(d) / 65536);
    at = d + size + (size & 1);
  }
  return { format: 'psd', width: v.getUint32(18), height: v.getUint32(14), bits: v.getUint16(22), mode, alpha: channels > (mode === 'CMYK' ? 4 : mode === 'グレー' ? 1 : 3), color, dpi, animated: false };
}

function readGif(b: Uint8Array): FileInfo {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); let frames = 0; let alpha = false;
  let at = 13 + (b[10] & 128 ? 3 << ((b[10] & 7) + 1) : 0);
  const skip = (): void => { while (at < b.length && b[at] !== 0) at += b[at] + 1; at++; };
  while (at < b.length && b[at] !== 0x3b) {
    if (b[at] === 0x21) { if (b[at + 1] === 0xf9 && b[at + 3] & 1) alpha = true; at += 2; skip(); } else if (b[at] === 0x2c) { frames++; at += 10 + (b[at + 9] & 128 ? 3 << ((b[at + 9] & 7) + 1) : 0) + 1; skip(); } else break;
  }
  return { format: 'gif', width: v.getUint16(6, true), height: v.getUint16(8, true), bits: 8, mode: 'インデックス', alpha, color: { kind: 'none', name: null }, dpi: null, animated: frames > 1 };
}

/** 読めない・知らない形式は null。 */
export async function readFileInfo(b: Uint8Array, inflate: Inflate): Promise<FileInfo | null> {
  try {
    if (b.length < 12) return null;
    if (isPng(b)) return await readPng(b, inflate);
    if (b[0] === 0xff && b[1] === 0xd8) return readJpg(b);
    if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return readWebp(b);
    if (text(b, 0, 4) === '8BPS') return readPsdHead(b);
    if (text(b, 0, 3) === 'GIF') return readGif(b);
  } catch { /* 途中で切れている */ }
  return null;
}

// ---- PNG に印を付ける ---------------------------------------------------------------------------

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function chunk(type: string, data: readonly number[]): Uint8Array {
  const out = new Uint8Array(12 + data.length); const v = new DataView(out.buffer);
  v.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let c = 0xffffffff; for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  v.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/** 前から付いている印（付け直す物）。 */
const REPLACED = new Set(['sRGB', 'gAMA', 'cHRM', 'iCCP', 'cICP']);

/** アセメの書き出す PNG（中の数は必ず sRGB）に、sRGB の印と解像度を付ける。dpi が null なら解像度は触らない。PNG でなければそのまま。 */
export function tagPng(b: Uint8Array, dpi: number | null): Uint8Array {
  if (!isPng(b)) return b;
  const list = pngChunks(b);
  if (list[0]?.type !== 'IHDR' || list[list.length - 1]?.type !== 'IEND') return b;
  const parts: Uint8Array[] = [b.subarray(0, 8 + 25), chunk('sRGB', [0])];
  if (dpi !== null) { const p = Math.round(dpi / 0.0254); parts.push(chunk('pHYs', [...u32(p), ...u32(p), 1])); }
  let from = 8 + 25;
  for (const c of list.slice(1)) {
    if (!REPLACED.has(c.type) && !(c.type === 'pHYs' && dpi !== null)) continue;
    parts.push(b.subarray(from, c.at - 8)); from = c.at + c.size + 4;
  }
  parts.push(b.subarray(from));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
