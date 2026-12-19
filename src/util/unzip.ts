// ZIP の読み取り。中央ディレクトリから読む。無圧縮（method 0）と deflate（method 8・DecompressionStream('deflate-raw')）。
// CRC を確かめる。名前は UTF-8。フォルダの項目は飛ばす。壊れていれば Error。ZIP64・暗号化は未対応（Error）。
import { crc32 } from './zip.ts';

/** 上限を超えた（zip 爆弾よけ）。呼ぶ側が too_large などに直す。 */
export class UnzipLimitError extends Error {
  constructor(message: string) { super(message); this.name = 'UnzipLimitError'; }
}

export interface UnzipOptions {
  /** 展開後の合計（既定 512MB）。 */
  maxTotal?: number;
  /** 項目数（既定 4,096）。 */
  maxEntries?: number;
  /** 1 項目の展開後（既定 256MB）。 */
  maxEntry?: number;
  /** false を返した名前は展開しない（結果にも入れない）。 */
  filter?: (name: string) => boolean;
}

async function inflateRaw(data: Uint8Array, limit: number, onBytes: (n: number) => void): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const src = new Blob([data as unknown as BlobPart]).stream().pipeThrough(ds);
  const reader = src.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    total += r.value.length;
    try { onBytes(r.value.length); } catch (e) { await reader.cancel().catch(() => undefined); throw e; }
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error('ZIP: 展開した大きさが宣言と合いません');
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

export async function unzip(bytes: Uint8Array, opt: UnzipOptions = {}): Promise<{ name: string; data: Uint8Array }[]> {
  const maxTotal = opt.maxTotal ?? 512 * 1024 * 1024;
  const maxEntries = opt.maxEntries ?? 4096;
  const maxEntry = opt.maxEntry ?? 256 * 1024 * 1024;
  let spent = 0;
  const spend = (k: number): void => {
    spent += k;
    if (spent > maxTotal) throw new UnzipLimitError('ZIP: 展開後の合計が大きすぎます');
  };
  const n = bytes.length;
  if (n < 22) throw new Error('ZIP: 小さすぎます');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = n - 22; i >= Math.max(0, n - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: 終端が見つかりません');
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new Error('ZIP: ZIP64 は読めません');
  if (cdOff + cdSize > eocd) throw new Error('ZIP: 中央ディレクトリが壊れています');

  if (count > maxEntries) throw new UnzipLimitError('ZIP: 項目が多すぎます');
  const dec = new TextDecoder('utf-8');
  const out: { name: string; data: Uint8Array }[] = [];
  let p = cdOff;
  for (let k = 0; k < count; k++) {
    if (p + 46 > n || dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP: 中央ディレクトリの項目が壊れています');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    if (p + 46 + nameLen > n) throw new Error('ZIP: 名前が範囲外です');
    const rawName = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    const name = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (name.endsWith('/')) continue; // フォルダ
    if (flags & 1) throw new Error(`ZIP: 暗号化は読めません（${name}）`);
    if (csize === 0xffffffff || usize === 0xffffffff) throw new Error('ZIP: ZIP64 は読めません');
    if (opt.filter && !opt.filter(name)) continue;
    if (usize > maxEntry) throw new UnzipLimitError(`ZIP: ${name} が大きすぎます`);
    if (local + 30 > n || dv.getUint32(local, true) !== 0x04034b50) throw new Error(`ZIP: ${name} の本体が見つかりません`);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (start + csize > n) throw new Error(`ZIP: ${name} が途中で切れています`);
    const body = bytes.subarray(start, start + csize);

    let data: Uint8Array;
    if (method === 0) {
      if (csize !== usize) throw new Error(`ZIP: ${name} の大きさが合いません`);
      spend(csize);
      data = body.slice();
    } else if (method === 8) {
      try {
        data = await inflateRaw(body, usize, spend);
      } catch (e) {
        throw e instanceof UnzipLimitError || (e instanceof Error && e.message.startsWith('ZIP:')) ? e : new Error(`ZIP: ${name} を展開できません`);
      }
      if (data.length !== usize) throw new Error(`ZIP: ${name} の大きさが合いません`);
    } else {
      throw new Error(`ZIP: 圧縮方式 ${method} は読めません（${name}）`);
    }
    if (crc32(data) !== crc) throw new Error(`ZIP: ${name} の CRC が合いません`);
    out.push({ name, data });
  }
  return out;
}
