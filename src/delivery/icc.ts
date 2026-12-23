// 色の設定（ICC プロファイル）を読み、画素を sRGB との間で直す。DOM なし・依存なし。docs/assetmaker/delivery-contract.md §1。
// 直せるのは「RGB の行列 + 階調」の物（sRGB・Display P3・Adobe RGB・ProPhoto など、絵の制作で使う RGB の設定はほとんどこの形）。
// 表（LUT）だけの物・CMYK・グレーは名前だけ読む。計算は相対的な色域（白は白のまま）。はみ出した色は端に寄せる。

export type IccSpace = 'RGB' | 'CMYK' | 'GRAY' | 'other';
export interface IccInfo {
  name: string;
  space: IccSpace;
  /** sRGB と見分けが付かない（どの色も 2 段階以内）。 */
  srgb: boolean;
  /** 直せないときは null（空・表だけの物）。 */
  curves: readonly [Float64Array, Float64Array, Float64Array] | null;
  /** 線形の RGB → 線形の sRGB（行ごと 3 つ・計 9 つ）。 */
  toLinear: readonly number[] | null;
}
export const PROFILE_MAX = 8 * 1024 * 1024;

/** sRGB の 3 原色（D50 に合わせた XYZ）。 */
const SRGB_XYZ = [0.4360747, 0.3850649, 0.1430804, 0.2225045, 0.7168786, 0.0606169, 0.0139322, 0.0971045, 0.7141733];
const mul = (a: readonly number[], b: readonly number[]): number[] => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6]));
function invert(m: readonly number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m; const A = e * i - f * h; const B = f * g - d * i; const C = d * h - e * g; const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}
const SRGB_INV = invert(SRGB_XYZ)!;
const decodeS = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encodeS = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

const ascii = (b: Uint8Array, at: number, n: number): string => { let s = ''; for (let i = at; i < at + n && i < b.length; i++) if (b[i] >= 32 && b[i] < 127) s += String.fromCharCode(b[i]); return s; };

/** 階調の曲線を 256 段に。読めなければ null。 */
function curve(b: Uint8Array, v: DataView, at: number, size: number): Float64Array | null {
  const out = new Float64Array(256); const type = ascii(b, at, 4);
  if (type === 'curv' && size >= 12) {
    const n = v.getUint32(at + 8);
    if (n > 65536 || 12 + n * 2 > size) return null;
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      if (n === 0) out[i] = x;
      else if (n === 1) out[i] = x ** (v.getUint16(at + 12) / 256);
      else { const p = x * (n - 1); const k = Math.min(n - 2, Math.floor(p)); const a = v.getUint16(at + 12 + k * 2); const c = v.getUint16(at + 14 + k * 2); out[i] = (a + (c - a) * (p - k)) / 65535; }
    }
  } else if (type === 'para' && size >= 16) {
    const kind = v.getUint16(at + 8); const count = [1, 3, 4, 5, 7][kind];
    if (count === undefined || 12 + count * 4 > size) return null;
    const [g, a = 1, bb = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length: count }, (_, i) => v.getInt32(at + 12 + i * 4) / 65536);
    for (let i = 0; i < 256; i++) {
      const x = i / 255; const p = Math.max(0, a * x + bb) ** g;
      if (kind === 0) out[i] = x ** g;
      else if (kind === 1) out[i] = x >= -bb / a ? p : 0;
      else if (kind === 2) out[i] = x >= -bb / a ? p + c : c;
      else if (kind === 3) out[i] = x >= d ? p : c * x;
      else out[i] = x >= d ? p + e : c * x + f;
    }
  } else return null;
  for (let i = 0; i < 256; i++) { if (!Number.isFinite(out[i])) return null; out[i] = Math.min(1, Math.max(0, out[i])); }
  return out;
}

function nameOf(b: Uint8Array, v: DataView, at: number, size: number): string {
  const type = ascii(b, at, 4);
  if (type === 'desc' && size > 12) return ascii(b, at + 12, Math.min(size - 12, Math.max(0, v.getUint32(at + 8) - 1), 120)).trim();
  if (type === 'mluc' && size >= 28) {
    // 英語があれば英語、無ければ最初の物
    const n = Math.min(100, v.getUint32(at + 8)); let pick = -1;
    for (let i = 0; i < n && 16 + i * 12 + 12 <= size; i++) if (pick < 0 || ascii(b, at + 16 + i * 12, 2) === 'en') { pick = i; if (ascii(b, at + 16 + i * 12, 2) === 'en') break; }
    if (pick < 0) return '';
    const len = Math.min(240, v.getUint32(at + 20 + pick * 12)); const off = v.getUint32(at + 24 + pick * 12);
    if (off + len > size) return '';
    return new TextDecoder('utf-16be').decode(b.subarray(at + off, at + off + (len & ~1))).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  }
  return '';
}

/** 壊れた物・ICC でない物は null。 */
export function parseIcc(bytes: Uint8Array): IccInfo | null {
  if (bytes.length < 132 || bytes.length > PROFILE_MAX || ascii(bytes, 36, 4) !== 'acsp') return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = ascii(bytes, 16, 4).trim();
  const space: IccSpace = sig === 'RGB' ? 'RGB' : sig === 'CMYK' ? 'CMYK' : sig === 'GRAY' ? 'GRAY' : 'other';
  const tags = new Map<string, { at: number; size: number }>();
  const n = Math.min(200, v.getUint32(128));
  for (let i = 0; i < n && 144 + i * 12 <= bytes.length; i++) {
    const at = v.getUint32(136 + i * 12); const size = v.getUint32(140 + i * 12);
    if (size >= 8 && at + size <= bytes.length) tags.set(ascii(bytes, 132 + i * 12, 4), { at, size });
  }
  const d = tags.get('desc');
  const name = (d && nameOf(bytes, v, d.at, d.size)) || (space === 'RGB' ? '名前の無い RGB' : space);
  const none: IccInfo = { name, space, srgb: false, curves: null, toLinear: null };
  if (space !== 'RGB' || ascii(bytes, 20, 4).trim() !== 'XYZ') return none;
  const xyz = (t: string): number[] | null => { const x = tags.get(t); return x && x.size >= 20 && ascii(bytes, x.at, 3) === 'XYZ' ? [8, 12, 16].map((o) => v.getInt32(x.at + o) / 65536) : null; };
  const trc = (t: string): Float64Array | null => { const x = tags.get(t); return x ? curve(bytes, v, x.at, x.size) : null; };
  const [r, g, b] = [xyz('rXYZ'), xyz('gXYZ'), xyz('bXYZ')]; const [cr, cg, cb] = [trc('rTRC'), trc('gTRC'), trc('bTRC')];
  if (!r || !g || !b || !cr || !cg || !cb) return none;
  const m = mul(SRGB_INV, [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]]);
  // 白がちょうど白になるようにそろえる（プロファイルの数の丸めの分）
  for (let k = 0; k < 9; k += 3) { const s = m[k] + m[k + 1] + m[k + 2]; if (!(s > 0.5 && s < 2)) return none; m[k] /= s; m[k + 1] /= s; m[k + 2] /= s; }
  if (!invert(m)) return none;
  const info: IccInfo = { name, space, srgb: false, curves: [cr, cg, cb], toLinear: m };
  return { ...info, srgb: nearSrgb(info) };
}

function nearSrgb(p: IccInfo): boolean {
  const steps = [0, 24, 64, 128, 200, 255]; const list: number[] = [];
  for (const r of steps) for (const g of steps) for (const b of steps) list.push(r, g, b, 255);
  const src = new Uint8ClampedArray(list); const out = toSrgb(p, src);
  return src.every((v, i) => Math.abs(v - out[i]) <= 2);
}

const OUT = 8192;
let encTable: Uint8ClampedArray | null = null;
/** 線形 0..1 → sRGB の 8bit。暗い所が粗くならないよう、平方根の刻みで引く。 */
function srgbTable(): Uint8ClampedArray {
  if (!encTable) { encTable = new Uint8ClampedArray(OUT + 1); for (let i = 0; i <= OUT; i++) encTable[i] = encodeS((i / OUT) ** 2) * 255; }
  return encTable;
}
const at = (t: Uint8ClampedArray, v: number): number => t[v <= 0 ? 0 : v >= 1 ? OUT : Math.round(Math.sqrt(v) * OUT)];

function apply(src: ArrayLike<number>, lin: readonly (Float64Array)[], m: readonly number[], out: readonly Uint8ClampedArray[]): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(src.length); const [L0, L1, L2] = lin; const [O0, O1, O2] = out; const [a, b, c, d, e, f, g, h, i9] = m;
  let pr = -1, pg = -1, pb = -1, qr = 0, qg = 0, qb = 0;
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i], gg = src[i + 1], bb = src[i + 2];
    if (r !== pr || gg !== pg || bb !== pb) {   // 同じ色が続く所（ベタ塗り）は計算し直さない
      const x = L0[r], y = L1[gg], z = L2[bb];
      qr = at(O0, a * x + b * y + c * z); qg = at(O1, d * x + e * y + f * z); qb = at(O2, g * x + h * y + i9 * z);
      pr = r; pg = gg; pb = bb;
    }
    dst[i] = qr; dst[i + 1] = qg; dst[i + 2] = qb; dst[i + 3] = src[i + 3];
  }
  return dst;
}

/** 8bit の RGBA を sRGB に直した写し。直せない設定なら、そのままの写し。 */
export function toSrgb(p: IccInfo, src: ArrayLike<number>): Uint8ClampedArray {
  if (!p.curves || !p.toLinear) return new Uint8ClampedArray(src);
  const t = srgbTable();
  return apply(src, p.curves, p.toLinear, [t, t, t]);
}

const SRGB_LIN = Float64Array.from({ length: 256 }, (_, i) => decodeS(i / 255));
const backCache = new WeakMap<IccInfo, { m: number[]; tables: Uint8ClampedArray[] }>();
/** sRGB の RGBA を、その設定の数に直した写し。 */
export function fromSrgb(p: IccInfo, src: ArrayLike<number>): Uint8ClampedArray {
  if (!p.curves || !p.toLinear) return new Uint8ClampedArray(src);
  let c = backCache.get(p);
  if (!c) {
    const tables = p.curves.map((cv) => {
      const t = new Uint8ClampedArray(OUT + 1); let k = 0;
      // 曲線は上がって行くだけなので、いちばん近い段を順に探す
      for (let i = 0; i <= OUT; i++) { const v = (i / OUT) ** 2; while (k < 255 && Math.abs(cv[k + 1] - v) <= Math.abs(cv[k] - v)) k++; t[i] = k; }
      return t;
    });
    backCache.set(p, (c = { m: invert(p.toLinear)!, tables }));
  }
  return apply(src, [SRGB_LIN, SRGB_LIN, SRGB_LIN], c.m, c.tables);
}

/** 画面の 1 行に出す名前。 */
export const profileLabel = (p: IccInfo): string => (p.srgb ? 'sRGB' : p.name.replace(/^sRGB IEC61966.*$/, 'sRGB'));
/** sRGB へ直す必要があり、直せる。 */
export const needsConvert = (p: IccInfo | null): p is IccInfo => !!p && !p.srgb && !!p.toLinear;
