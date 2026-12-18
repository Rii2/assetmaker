// 無圧縮（store）の ZIP。CRC32・UTF-8 の名前・同名は「名前 (2)」。依存なし。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const name = raw.replace(/\\/g, '/').replace(/^\/+/, '') || 'file';
    let cand = name, i = 2;
    while (used.has(cand)) {
      const dot = name.lastIndexOf('.');
      const slash = name.lastIndexOf('/');
      cand = dot > slash + 1 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
      i++;
    }
    used.add(cand);
    return cand;
  });
}

export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  if (files.length > 0xfffe) throw new Error('ファイルが多すぎます');
  const enc = new TextEncoder();
  const names = uniqueNames(files.map((f) => f.name)).map((n) => enc.encode(n));
  let size = 22, total = 0;
  files.forEach((f, i) => { size += 30 + names[i].length + f.data.length + 46 + names[i].length; total += f.data.length; });
  if (total > 0xfff00000) throw new Error('ZIP が大きすぎます（4GB 未満）');
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let pos = 0;
  const offsets: number[] = [], crcs: number[] = [];
  const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01（出力を決定的にする）
  files.forEach((f, i) => {
    const crc = crc32(f.data);
    crcs.push(crc); offsets.push(pos);
    dv.setUint32(pos, 0x04034b50, true);
    dv.setUint16(pos + 4, 20, true);
    dv.setUint16(pos + 6, 0x0800, true); // UTF-8 の名前
    dv.setUint16(pos + 8, 0, true); // store
    dv.setUint16(pos + 10, DOS_TIME, true); dv.setUint16(pos + 12, DOS_DATE, true);
    dv.setUint32(pos + 14, crc, true);
    dv.setUint32(pos + 18, f.data.length, true); dv.setUint32(pos + 22, f.data.length, true);
    dv.setUint16(pos + 26, names[i].length, true); dv.setUint16(pos + 28, 0, true);
    out.set(names[i], pos + 30);
    out.set(f.data, pos + 30 + names[i].length);
    pos += 30 + names[i].length + f.data.length;
  });
  const cdStart = pos;
  files.forEach((f, i) => {
    dv.setUint32(pos, 0x02014b50, true);
    dv.setUint16(pos + 4, 20, true); dv.setUint16(pos + 6, 20, true);
    dv.setUint16(pos + 8, 0x0800, true); dv.setUint16(pos + 10, 0, true);
    dv.setUint16(pos + 12, DOS_TIME, true); dv.setUint16(pos + 14, DOS_DATE, true);
    dv.setUint32(pos + 16, crcs[i], true);
    dv.setUint32(pos + 20, f.data.length, true); dv.setUint32(pos + 24, f.data.length, true);
    dv.setUint16(pos + 28, names[i].length, true);
    dv.setUint32(pos + 42, offsets[i], true);
    out.set(names[i], pos + 46);
    pos += 46 + names[i].length;
  });
  dv.setUint32(pos, 0x06054b50, true);
  dv.setUint16(pos + 8, files.length, true); dv.setUint16(pos + 10, files.length, true);
  dv.setUint32(pos + 12, pos - cdStart, true); dv.setUint32(pos + 16, cdStart, true);
  return out;
}
