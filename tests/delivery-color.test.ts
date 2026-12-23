// Run with: node --experimental-strip-types --no-warnings tests/delivery-color.test.ts
// 色の設定（ICC）・PSD の往復・ファイルの頭・PNG の印。docs/assetmaker/delivery-contract.md §1・§2。
import { deflateSync, inflateSync } from 'node:zlib';
import { readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { fromSrgb, parseIcc, toSrgb } from '../src/delivery/icc.ts';
import { readFileInfo, tagPng } from '../src/delivery/file-info.ts';
import { createDocument } from '../src/psd-doc-worker.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import type { RunOp } from '../src/layers/types.ts';
import { ADOBE, P3, SRGB, buildIcc, SRGB_TRC } from './icc-build.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (ok) passes++; else failures++; }
const near = (a: ArrayLike<number>, b: readonly number[], d = 1): boolean => b.every((v, i) => Math.abs(a[i] - v) <= d);
const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);

// ---- 1. 直し方 --------------------------------------------------------------------------------
{
  const p3 = parseIcc(P3())!; const ad = parseIcc(ADOBE())!; const s = parseIcc(SRGB())!;
  check('名前を読む', p3.name === 'Display P3' && ad.name === 'Adobe RGB (1998)');
  check('sRGB は直さない・ほかは直す', s.srgb && !p3.srgb && !ad.srgb);
  // 値は Little CMS（相対的な色域・PIL 13）で出した物
  check('Display P3 → sRGB', near(toSrgb(p3, [96, 192, 96, 255]), [44, 195, 82, 255]), [...toSrgb(p3, [96, 192, 96, 255])].join(','));
  check('Adobe RGB → sRGB', near(toSrgb(ad, [96, 192, 96, 77]), [0, 193, 88, 77]));
  check('sRGB → Display P3・Adobe RGB', near(fromSrgb(p3, [96, 192, 96, 255]), [121, 190, 107]) && near(fromSrgb(ad, [96, 192, 96, 255]), [132, 191, 102]));
  check('白・黒・灰は変わらない', [0, 1, 64, 128, 200, 255].every((v) => near(toSrgb(p3, [v, v, v, 255]), [v, v, v, 255]) && near(toSrgb(ad, [v, v, v, 255]), v > 60 ? [v, v, v] : [toSrgb(ad, [v, v, v, 255])[0]], 2)));
  let over = 0; let n = 0; for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) { const back = toSrgb(p3, fromSrgb(p3, [r, g, b, 255])); n++; if (Math.max(Math.abs(back[0] - r), Math.abs(back[1] - g), Math.abs(back[2] - b)) > 3) over++; }
  check('sRGB → P3 → sRGB のずれは、ほとんどの色で 3 段まで（鮮やかな色の暗いチャンネルだけ、8bit の丸めで大きめ）', over / n < 0.02, `${over}/${n}`);
  check('壊れた物・空の物は null', parseIcc(new Uint8Array(10)) === null && parseIcc(new Uint8Array(400)) === null);
  const cut = P3(); check('途中で切れた物で止まらない', [140, 200, 260, 330].every((n) => { try { parseIcc(cut.slice(0, n)); return true; } catch { return false; } }));
  const cmyk = parseIcc(buildIcc({ name: 'Japan Color 2001 Coated', r: [0, 0, 0], g: [0, 0, 0], b: [0, 0, 0], trc: SRGB_TRC, space: 'CMYK' }))!;
  check('CMYK は名前だけ', cmyk.space === 'CMYK' && cmyk.toLinear === null && cmyk.name === 'Japan Color 2001 Coated');
}

// ---- 2. PSD を開いて書き戻す --------------------------------------------------------------------
const W = 40, H = 30;
const noise = (w: number, h: number, seed: number): Uint8ClampedArray => { const d = new Uint8ClampedArray(w * h * 4); let x = seed; for (let i = 0; i < d.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; d[i] = i % 4 === 3 ? (x & 0x10000 ? 255 : 120) : (x >> 8) & 255; } return d; };
const layer = (name: string, w: number, h: number, left: number, top: number, seed: number): Layer => ({ name, left, top, right: left + w, bottom: top + h, imageData: { data: noise(w, h, seed), width: w, height: h } });
const psdOf = (icc: Uint8Array | null): Uint8Array => {
  const children = [layer('下', 40, 30, 0, 0, 7), layer('上', 12, 10, 5, 6, 99)];
  const psd: Psd = { width: W, height: H, children, imageData: { data: noise(W, H, 5), width: W, height: H }, imageResources: { resolutionInfo: { horizontalResolution: 350, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches', verticalResolution: 350, verticalResolutionUnit: 'PPI', heightUnit: 'Inches' }, ...(icc ? { iccProfile: icc } : {}) } };
  return writePsdUint8Array(psd, { noBackground: true });
};
const leaf = (p: Psd, name: string): Layer => p.children!.find((l) => l.name === name)!;
const read = (b: Uint8Array): Psd => readPsd(b, { useImageData: true, skipThumbnail: true });
/** 上半分だけを、sRGB の赤（200,30,30）で塗る。 */
const paintHalf: RunOp = async (_op, src) => { const d = new Uint8ClampedArray(src.data); for (let i = 0; i < d.length / 2; i += 4) { d[i] = 200; d[i + 1] = 30; d[i + 2] = 30; } return { image: { data: d, width: src.width, height: src.height }, left: src.left, top: src.top }; };
{
  const bytes = psdOf(P3()); const p3 = parseIcc(P3())!; const src = read(bytes);
  const doc = createDocument(bytes, { runOp: paintHalf }); const o = doc.open();
  check('Display P3 の PSD: 画面は sRGB に直し、その 1 行を出す', o.color?.converted === true && o.color.name === 'Display P3' && /sRGB に直して/.test(o.color.note ?? ''), o.color?.note ?? '');
  const plain = createDocument(psdOf(null)).open();
  check('色の設定の無い PSD は今までと同じ（直さない・何も言わない）', plain.color?.note === null && !plain.color.converted);
  check('画面の絵 = 設定の無い時の絵を直した物', same(o.composite.data, toSrgb(p3, plain.composite.data)));
  const out = read(doc.save());
  check('そのまま保存: どのレイヤーの画素も 1 つも変わらない', src.children!.every((l) => same(l.imageData!.data, leaf(out, l.name!).imageData!.data)));
  check('そのまま保存: 色の設定と解像度が残る', same(out.imageResources!.iccProfile!, P3()) && out.imageResources?.resolutionInfo?.horizontalResolution === 350);
  check('そのまま保存: 見本の絵も元の設定の数で書く', same(out.imageData!.data, read(createDocument(psdOf(null)).save()).imageData!.data));
  const key = o.layers.find((l) => l.name === '上')!.key;
  await doc.process({ keys: [key], op: { id: 'denoise', params: { level: 2 } } });
  const ed = leaf(read(doc.save()), '上').imageData!.data; const was = leaf(src, '上').imageData!.data; const half = ed.length / 2;
  check('加工して保存: 変えた所は、P3 の数で書く', near(ed, [...fromSrgb(p3, [200, 30, 30, 255])].slice(0, 3)), `${ed[0]},${ed[1]},${ed[2]}`);
  let moved = 0; for (let i = half; i < ed.length; i++) if (ed[i] !== was[i]) moved++;
  check('加工して保存: 変えなかった画素は 1 段も動かない', moved === 0, String(moved));
  const rig = sourceFromPsd(bytes, 'x'); const top = rig.layers.find((l) => l.name === '上')!;
  check('アニメに取り込む絵は sRGB', near(top.image.data, [...toSrgb(p3, was)].slice(0, 3), 0));
  const big = await doc.upscale(2); const bp = read(big.bytes);
  check('高解像度化した PSD にも、色の設定と解像度が残る', !!bp.imageResources?.iccProfile && bp.imageResources.resolutionInfo?.horizontalResolution === 350 && bp.width === 80);
}
{
  // 16bit の PSD: 画面が白く飛ばない・そのまま保存なら 16bit のまま
  const d = new Uint16Array(4 * 4 * 4); for (let i = 0; i < d.length; i += 4) { d[i] = 30000; d[i + 1] = 12345; d[i + 2] = 60000; d[i + 3] = 65535; }
  const img = { data: d, width: 4, height: 4 } as unknown as ImageData;
  const bytes = writePsdUint8Array({ width: 4, height: 4, bitsPerChannel: 16, imageData: img, children: [{ name: 'a', left: 0, top: 0, right: 4, bottom: 4, imageData: img }] }, { noBackground: true });
  const doc = createDocument(bytes); const o = doc.open(); const out = read(doc.save());
  check('16bit の PSD: 画面の色が合う', near(o.composite.data, [117, 48, 233, 255]), [...o.composite.data.slice(0, 4)].join(','));
  check('16bit の PSD: 加工していなければ 16bit のまま', out.bitsPerChannel === 16 && same(out.children![0].imageData!.data, d));
}

// ---- 3. ファイルの頭と PNG の印 ----------------------------------------------------------------
const inflate = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(inflateSync(b));
const CRC = (b: Uint8Array): number => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
const chunk = (t: string, d: Uint8Array): Buffer => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); b.set(d, 8); b.writeUInt32BE(CRC(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
function png(w: number, h: number, type: number, extra: [string, Uint8Array][] = [], bits = 8): Uint8Array {
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = bits; head[9] = type; const ch = type === 6 ? 4 : 3;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...extra.map(([t, d]) => chunk(t, d)), chunk('IDAT', deflateSync(Buffer.alloc(h * (1 + w * ch)))), chunk('IEND', new Uint8Array(0))]));
}
{
  const phys = Buffer.alloc(9); phys.writeUInt32BE(13780); phys.writeUInt32BE(13780, 4); phys[8] = 1;
  const icc = Buffer.concat([Buffer.from('P3\0\0', 'latin1'), deflateSync(P3())]);
  const a = await readFileInfo(png(100, 60, 6, [['iCCP', icc], ['pHYs', phys]]), inflate);
  check('PNG: 大きさ・透明・色の設定・解像度', a?.format === 'png' && a.width === 100 && a.height === 60 && a.alpha && a.color.name === 'Display P3' && a.color.kind === 'other' && a.dpi === 350, JSON.stringify(a));
  const plain = await readFileInfo(png(10, 10, 2), inflate);
  check('PNG: 何も書いていない', plain?.color.kind === 'none' && !plain.alpha && plain.dpi === null);
  const tagged = tagPng(png(100, 60, 6, [['iCCP', icc], ['pHYs', phys], ['tEXt', Buffer.from('a\0b')]]), 300); const b = await readFileInfo(tagged, inflate);
  check('印: sRGB と 300dpi に付け替え、ほかの物は残す', b?.color.kind === 'srgb' && b.dpi === 300 && Buffer.from(tagged).includes('tEXt') && !Buffer.from(tagged).includes('iCCP') && (Buffer.from(tagged).toString('latin1').match(/pHYs/g) ?? []).length === 1, JSON.stringify(b));
  check('印: 2 回付けても同じ', same(tagPng(tagged, 300), tagged) && same(tagPng(tagged, null), tagged));
  let ok = true; const v = Buffer.from(tagged); for (let at = 8; at < v.length;) { const n = v.readUInt32BE(at); if (v.readUInt32BE(at + 8 + n) !== CRC(v.subarray(at + 4, at + 8 + n))) ok = false; at += 12 + n; }
  check('印: CRC が全部合う', ok);
  check('PNG でない物・壊れた物はそのまま', same(tagPng(new Uint8Array([1, 2, 3]), 300), [1, 2, 3]) && same(tagPng(tagged.slice(0, 60), 300), tagged.slice(0, 60)));
  const p = await readFileInfo(psdOf(P3()), inflate);
  check('PSD: 大きさ・色の設定・解像度', p?.format === 'psd' && p.width === W && p.height === H && p.mode === 'RGB' && p.color.name === 'Display P3' && p.dpi === 350, JSON.stringify(p));
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0'), Buffer.from([1, 2, 1, 1, 44, 1, 44, 0, 0]), Buffer.from([0xff, 0xe2]), (() => { const d = P3(); const q = Buffer.alloc(2); q.writeUInt16BE(16 + d.length); return Buffer.concat([q, Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1]), d]); })(), Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 50, 0, 70, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])]);
  const j = await readFileInfo(new Uint8Array(jpg), inflate);
  check('JPEG: 大きさ・色の設定・解像度', j?.format === 'jpg' && j.width === 70 && j.height === 50 && j.color.name === 'Display P3' && j.dpi === 300, JSON.stringify(j));
  check('知らない物は null', (await readFileInfo(new Uint8Array(100), inflate)) === null);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
