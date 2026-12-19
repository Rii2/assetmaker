// APNG の組み立て。PNG の列（同じ大きさ・同じ色の型）から acTL・fcTL・fdAT を作り直す。依存は crc32 だけ。
import { crc32 } from '../../util/zip.ts';

interface Chunk { type: string; data: Uint8Array }
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

function readChunks(png: Uint8Array, idx: number): Chunk[] {
  if (png.length < 8 || SIG.some((v, i) => png[i] !== v)) throw new Error(`APNG: ${idx + 1} コマ目が PNG ではありません`);
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: Chunk[] = [];
  let p = 8;
  while (p + 12 <= png.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (p + 12 + len > png.length) throw new Error(`APNG: ${idx + 1} コマ目が途中で切れています`);
    out.push({ type, data: png.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  if (out.length === 0 || out[0].type !== 'IHDR' || out[out.length - 1].type !== 'IEND') throw new Error(`APNG: ${idx + 1} コマ目の PNG が壊れています`);
  return out;
}

function chunkBytes(type: string, data: Uint8Array): Uint8Array {
  const b = new Uint8Array(12 + data.length);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(data, 8);
  dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
  return b;
}

const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** 同じ大きさ・同じ色の型の PNG を APNG に組み直す。違う型が混じっていれば Error。loop = false は繰り返し 1 回。 */
export function assembleApng(pngs: readonly Uint8Array[], opt: { delayMs: number; loop: boolean }): Uint8Array {
  if (pngs.length === 0) throw new Error('APNG: コマがありません');
  const all = pngs.map(readChunks);
  const ihdr0 = all[0][0].data;
  if (ihdr0.length !== 13) throw new Error('APNG: IHDR が壊れています');
  const find = (cs: Chunk[], t: string) => cs.find((c) => c.type === t)?.data;
  all.forEach((cs, i) => {
    if (!same(cs[0].data, ihdr0)) throw new Error(`APNG: ${i + 1} コマ目の大きさ・色の型が 1 コマ目と違います`);
    if (cs[0].data[12] !== 0) throw new Error('APNG: インターレースの PNG は使えません');
    if (!same(find(cs, 'PLTE'), find(all[0], 'PLTE')) || !same(find(cs, 'tRNS'), find(all[0], 'tRNS'))) throw new Error(`APNG: ${i + 1} コマ目のパレットが違います`);
    if (!cs.some((c) => c.type === 'IDAT')) throw new Error(`APNG: ${i + 1} コマ目に画素がありません`);
  });
  const dv0 = new DataView(ihdr0.buffer, ihdr0.byteOffset, 13);
  const w = dv0.getUint32(0), h = dv0.getUint32(4);

  const out: Uint8Array[] = [Uint8Array.from(SIG), chunkBytes('IHDR', ihdr0)];
  // 1 コマ目の IDAT より前の補助チャンク（PLTE・tRNS・gAMA・sRGB…）はそのまま写す。
  for (const c of all[0].slice(1)) {
    if (c.type === 'IDAT') break;
    out.push(chunkBytes(c.type, c.data));
  }
  const act = new Uint8Array(8);
  const adv = new DataView(act.buffer);
  adv.setUint32(0, pngs.length); adv.setUint32(4, opt.loop ? 0 : 1);
  out.push(chunkBytes('acTL', act));

  // fps が整数なら delay_num = 1・delay_den = fps で正確に。そうでなければミリ秒（1/1000）に丸める
  const fpsExact = opt.delayMs > 0 ? 1000 / opt.delayMs : 0;
  const intFps = fpsExact >= 1 && fpsExact <= 65535 && Math.abs(fpsExact - Math.round(fpsExact)) < 1e-6;
  const delayNum = intFps ? 1 : Math.max(0, Math.min(65535, Math.round(opt.delayMs)));
  const delayDen = intFps ? Math.round(fpsExact) : 1000;
  let seq = 0;
  all.forEach((cs, i) => {
    const fc = new Uint8Array(26);
    const fv = new DataView(fc.buffer);
    fv.setUint32(0, seq++); fv.setUint32(4, w); fv.setUint32(8, h); fv.setUint32(12, 0); fv.setUint32(16, 0);
    fv.setUint16(20, delayNum); fv.setUint16(22, delayDen);
    fc[24] = 1; // dispose: 背景（透明）に戻す
    fc[25] = 0; // blend: 上書き
    out.push(chunkBytes('fcTL', fc));
    for (const c of cs) {
      if (c.type !== 'IDAT') continue;
      if (i === 0) out.push(chunkBytes('IDAT', c.data));
      else {
        const d = new Uint8Array(4 + c.data.length);
        new DataView(d.buffer).setUint32(0, seq++);
        d.set(c.data, 4);
        out.push(chunkBytes('fdAT', d));
      }
    }
  });
  out.push(chunkBytes('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of out) total += p.length;
  const res = new Uint8Array(total);
  let o = 0;
  for (const p of out) { res.set(p, o); o += p.length; }
  return res;
}
