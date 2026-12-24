// Run with: node --experimental-strip-types --no-warnings tests/rig-ui.test.ts
// WORKER: handler（createRigHandler）を Node で・ブラウザ用 PNG の自前の符号化と復号（png-browser.ts）を sharp と突き合わせる。
import { setFlagsFromString } from 'node:v8';
import { deflateSync } from 'node:zlib';
import { crc32 } from '../src/util/zip.ts';
import { runInNewContext } from 'node:vm';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { addCustomSlot, addVariant, emptyCharacter } from '../src/rig/character.ts';
import { createRigHandler, sanitizeJob } from '../src/rig/handler.ts';
import { duplicateMotion, newMotion, setKeysAt } from '../src/rig/motion-edit.ts';
import { createRigStore } from '../src/rig/store.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { decodePng, encodePng, browserPng, streamDeflate, streamInflate, unfilter } from '../src/rig/png-browser.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { ANIMAL_SLOT_IDS, HUMANOID_SLOTS, REST_BONE, RIG_EXPORT_DEFAULT, RIG_MAX_MOTIONS, RigError } from '../src/rig/types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigExportJob, RigReply, RigRequest, RigSource, RigStoreEvent, RigTemplate } from '../src/rig/types.ts';
import { unzip } from '../src/util/unzip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

// ---- PngCodec（試験は sharp）----
const sharpPng: PngCodec = {
  async encode(img) {
    return new Uint8Array(await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toBuffer());
  },
  async decode(bytes) {
    const { data, info } = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
  },
};

// ---- handler の呼び口 ----
interface Call { reply: RigReply; progress: RigReply[]; transfers: Transferable[] }
function setup(progressMs = 50) {
  const log: { reply: RigReply; transfer: Transferable[] }[] = [];
  const h = createRigHandler({ png: sharpPng, post: (reply, transfer) => { log.push({ reply, transfer: transfer ?? [] }); }, progressMs });
  let seq = 1;
  const nextId = () => seq++;
  async function call(make: (id: number) => RigRequest): Promise<Call> {
    const id = nextId();
    const from = log.length;
    await h.handle(make(id));
    const mine = log.slice(from).filter((l) => l.reply.id === id);
    const fin = mine.filter((l) => l.reply.type !== 'progress').pop();
    if (!fin) throw new Error('最終の返事がありません');
    return { reply: fin.reply, progress: mine.filter((l) => l.reply.type === 'progress').map((l) => l.reply), transfers: fin.transfer };
  }
  return { h, log, call, nextId };
}
function errCode(r: RigReply): string { return r.type === 'error' ? r.code : '(' + r.type + ')'; }
function char(r: RigReply): RigCharacter { if (r.type !== 'character' && r.type !== 'unpacked') throw new Error('character ではありません: ' + r.type + (r.type === 'error' ? ' ' + r.message : '')); return r.character; }

const T0 = BUILTIN_TEMPLATES[0], T1 = BUILTIN_TEMPLATES[1], T2 = BUILTIN_TEMPLATES[2];
function job(over: Partial<RigExportJob>): RigExportJob { return { ...RIG_EXPORT_DEFAULT, ...over }; }

function totalVariants(c: RigCharacter): number { return Object.values(c.slots).reduce((n, s) => n + s.variants.length, 0); }

console.log('--- png-browser（自前の PNG）---');
{
  // 半透明の画素の色が乗算で狂わない（canvas 経由だと狂う）。
  function rnd(w: number, h: number, seed: number): RGBAImage {
    const d = new Uint8ClampedArray(w * h * 4);
    let s = seed;
    for (let i = 0; i < d.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; d[i] = s >>> 24; }
    return { data: d, width: w, height: h };
  }
  const same = (a: RGBAImage, b: RGBAImage) => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);
  for (const [w, h] of [[1, 1], [7, 5], [64, 48], [3, 1], [1, 9]] as const) {
    const img = rnd(w, h, w * 31 + h);
    const bytes = await browserPng.encode(img);
    const viaSharp = await sharpPng.decode(bytes);
    check(`encode ${w}x${h}（半透明の乱数）を sharp が同じ画素で読む`, same(img, viaSharp));
    const back = await browserPng.decode(await sharpPng.encode(img));
    check(`decode ${w}x${h}: sharp が書いた PNG（フィルタ混在）を同じ画素で読む`, same(img, back));
    check(`自分で書いて自分で読む ${w}x${h}`, same(img, await browserPng.decode(bytes)));
  }
  // 大きめ（滑らかな絵・行ごとにフィルタが変わる）
  const g: RGBAImage = { data: new Uint8ClampedArray(200 * 150 * 4), width: 200, height: 150 };
  for (let y = 0; y < 150; y++) for (let x = 0; x < 200; x++) { const o = (y * 200 + x) * 4; g.data[o] = x; g.data[o + 1] = y; g.data[o + 2] = (x * y) & 255; g.data[o + 3] = 128 + ((x + y) & 63); }
  check('滑らかな 200x150 を sharp が書いた PNG から読む', same(g, await browserPng.decode(await sharpPng.encode(g))));
  // 別の型
  const src = rnd(13, 9, 7);
  const rgb = await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).removeAlpha().png().toBuffer();
  const rgbRef = await sharpPng.decode(new Uint8Array(rgb));
  check('RGB（αなし）→ α 255', same(rgbRef, await browserPng.decode(new Uint8Array(rgb))) && (await browserPng.decode(new Uint8Array(rgb))).data[3] === 255);
  const gray = await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).grayscale().png().toBuffer();
  check('グレー 8bit', same(await sharpPng.decode(new Uint8Array(gray)), await browserPng.decode(new Uint8Array(gray))));
  const gray4 = await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).grayscale().png({ colours: 4, palette: false }).toBuffer();
  void gray4;
  for (const colours of [2, 4, 16, 200]) {
    const pal = await sharp(Buffer.from(rnd(13, 9, 3).data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).png({ palette: true, colours }).toBuffer();
    const meta = await sharp(pal).metadata();
    const mine = await browserPng.decode(new Uint8Array(pal));
    check(`パレット PNG（${colours} 色・${meta.depth}）を sharp と同じ画素で読む`, same(await sharpPng.decode(new Uint8Array(pal)), mine));
  }
  const pal1 = await sharp({ create: { width: 9, height: 3, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png({ palette: true, colours: 2 }).toBuffer();
  check('パレットの α（tRNS）', same(await sharpPng.decode(new Uint8Array(pal1)), await browserPng.decode(new Uint8Array(pal1))));
  const ga = await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).grayscale().ensureAlpha().png().toBuffer();
  check('グレー + α', same(await sharpPng.decode(new Uint8Array(ga)), await browserPng.decode(new Uint8Array(ga))));
  // 読めない物 → bad_file
  const inter = new Uint8Array(await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).png({ progressive: true }).toBuffer());
  const e1 = await browserPng.decode(inter).catch((e) => e);
  check('インターレースは bad_file', e1 instanceof RigError && e1.code === 'bad_file', String(e1?.code));
  const p16 = new Uint8Array(await sharp(Buffer.from(src.data.buffer), { raw: { width: 13, height: 9, channels: 4 } }).toColourspace('rgb16').png().toBuffer());
  const meta16 = await sharp(p16).metadata();
  const e2 = await browserPng.decode(p16).catch((e) => e);
  check(`16bit（depth=${meta16.depth}）は bad_file`, e2 instanceof RigError && e2.code === 'bad_file', String(e2?.code));
  const e3 = await browserPng.decode(new Uint8Array([1, 2, 3, 4])).catch((e) => e);
  check('PNG でない物は bad_file', e3 instanceof RigError && e3.code === 'bad_file');
  const good = await browserPng.encode(rnd(10, 10, 1));
  const e4 = await browserPng.decode(good.subarray(0, good.length - 30)).catch((e) => e);
  check('途中で切れた PNG は bad_file', e4 instanceof RigError && e4.code === 'bad_file');
  const corrupt = good.slice();
  for (let i = 40; i < 50; i++) corrupt[i] ^= 0xff;
  const e5 = await browserPng.decode(corrupt).catch((e) => e);
  check('中身が壊れた PNG は bad_file の RigError', e5 instanceof RigError && e5.code === 'bad_file', String(e5?.code ?? e5));
  // 純粋な部分: フィルタの戻し（Sub・Up・Average・Paeth を手で組む）
  {
    const row = (ft: number, ...v: number[]) => [ft, ...v];
    const raw = new Uint8Array([...row(1, 10, 5, 5, 5), ...row(2, 1, 1, 1, 1), ...row(3, 2, 2, 2, 2), ...row(4, 1, 1, 1, 1)]);
    const out = unfilter(raw, 4, 4, 1);
    // 行 0: Sub → 10,15,20,25 ／ 行 1: Up → 11,16,21,26 ／ 行 2: Average
    const r2 = [2 + ((0 + 11) >> 1), 0, 0, 0];
    r2[0] = (2 + ((0 + 11) >> 1)) & 255; r2[1] = (2 + ((r2[0] + 16) >> 1)) & 255; r2[2] = (2 + ((r2[1] + 21) >> 1)) & 255; r2[3] = (2 + ((r2[2] + 26) >> 1)) & 255;
    check('unfilter: Sub・Up・Average', [...out.subarray(0, 4)].join() === '10,15,20,25' && [...out.subarray(4, 8)].join() === '11,16,21,26' && [...out.subarray(8, 12)].join() === r2.join(), [...out].join());
    // Paeth: 行 3 の先頭は a=0・c=0 → b を選ぶ
    check('unfilter: Paeth の先頭画素は上の画素を足す', out[12] === ((1 + out[8]) & 255));
    let threw = false;
    try { unfilter(new Uint8Array([9, 0]), 1, 1, 1); } catch (e) { threw = e instanceof RigError; }
    check('unfilter: 知らないフィルタは RigError', threw);
  }
  const raw2 = await streamInflate(await streamDeflate(new Uint8Array([1, 2, 3, 4, 5, 5, 5, 5])));
  check('streamDeflate → streamInflate が戻る', [...raw2].join() === '1,2,3,4,5,5,5,5');
  const big = rnd(1500, 1000, 5);
  const t0 = performance.now();
  const bb = await encodePng(big, streamDeflate);
  const dd = await decodePng(bb, streamInflate);
  check(`1500x1000 の往復（${(performance.now() - t0).toFixed(0)}ms・${(bb.length / 1e6).toFixed(1)}MB）`, same(big, dd));
}

console.log('--- handler: 包み・PSD ---');
{
  const { call } = setup();
  for (const T of [T0, T1, T2] as RigTemplate[]) {
    const c = buildMannequin(T);
    const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T, animations: [] }));
    const files = ex.reply.type === 'files' ? ex.reply.files : [];
    check(`${T.id}: package は 1 ファイル .amchar`, files.length === 1 && files[0].name === '人形.amchar', files.map((f) => f.name).join());
    check(`${T.id}: package の返事は data.buffer を transfer する`, files.length > 0 && ex.transfers.includes(files[0].data.buffer));
    const up = await call((id) => ({ id, type: 'unpack', bytes: files[0].data }));
    const back = char(up.reply);
    const ts = up.reply.type === 'unpacked' ? up.reply.template : null;
    const sameSlots = JSON.stringify(Object.keys(back.slots).sort()) === JSON.stringify(Object.keys(c.slots).sort());
    check(`${T.id}: unpack でスロットが同じ（${Object.keys(c.slots).length}）`, sameSlots);
    check(`${T.id}: 関節が同じ`, JSON.stringify(back.joints) === JSON.stringify(c.joints));
    check(`${T.id}: スキンが同じ（${c.skins.length}）`, JSON.stringify(back.skins) === JSON.stringify(c.skins));
    check(`${T.id}: バリエーションの数と画素が同じ（${totalVariants(c)}）`, totalVariants(back) === totalVariants(c)
      && Object.entries(c.slots).every(([k, s]) => s.variants.every((v, i) => { const w = back.slots[k].variants[i]; return w.name === v.name && w.x === v.x && w.y === v.y && w.image.data.every((x, j) => x === v.image.data[j]); })));
    check(`${T.id}: template が付いている`, ts !== null || T.builtin);
  }
  // PSD の往復
  for (const T of [T0, T1, T2] as RigTemplate[]) {
    const c = buildMannequin(T);
    const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'psd' }), character: c, template: T, animations: [] }));
    const files = ex.reply.type === 'files' ? ex.reply.files : [];
    check(`${T.id}: psd は 1 ファイル 人形.psd`, files.length === 1 && files[0].name === '人形.psd');
    const ps = await call((id) => ({ id, type: 'psd', bytes: files[0].data, name: '人形.psd' }));
    const source = ps.reply.type === 'source' ? ps.reply.source : null;
    check(`${T.id}: psd の返事は source`, source !== null, errCode(ps.reply));
    if (!source) continue;
    const bd = await call((id) => ({ id, type: 'build', source, template: T, options: { splitLimbs: false, fillHidden: false, joints: 'template' } }));
    const b = char(bd.reply);
    check(`${T.id}: build でスロットの数が同じ（${Object.keys(c.slots).length}）`, Object.keys(b.slots).length === Object.keys(c.slots).length);
    check(`${T.id}: バリエーションの数が同じ（${totalVariants(c)}）`, totalVariants(b) === totalVariants(c), String(totalVariants(b)));
    check(`${T.id}: 未割り当て 0`, b.loose.length === 0, String(b.loose.length));
    check(`${T.id}: build の notes が日本語の文`, bd.reply.type === 'character' && bd.reply.notes.length > 0);
  }
  // 素体 PSD（空）→ psd → build は empty
  {
    const e = emptyCharacter(T0, '素体', T0.width, T0.height);
    const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'template-psd' }), character: e, template: T0, animations: [] }));
    const files = ex.reply.type === 'files' ? ex.reply.files : [];
    check(`template-psd の名前（${files[0]?.name}）`, files.length === 1 && files[0].name === `${T0.name}-素体.psd`);
    const ps = await call((id) => ({ id, type: 'psd', bytes: files[0].data, name: 'x.psd' }));
    const source = ps.reply.type === 'source' ? ps.reply.source : null;
    check('template-psd → psd は読める', source !== null, errCode(ps.reply));
    if (source) {
      const bd = await call((id) => ({ id, type: 'build', source, template: T0, options: { splitLimbs: true, fillHidden: false, joints: 'auto' } }));
      check('template-psd → build は empty の error', errCode(bd.reply) === 'empty', errCode(bd.reply));
    }
  }
  // 壊れたバイト列
  const bad1 = await call((id) => ({ id, type: 'psd', bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), name: 'x.psd' }));
  check('壊れた PSD は bad_file', errCode(bad1.reply) === 'bad_file', errCode(bad1.reply));
  const bad2 = await call((id) => ({ id, type: 'unpack', bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) }));
  check('壊れた .amchar は bad_file', errCode(bad2.reply) === 'bad_file', errCode(bad2.reply));
  const bad3 = await call((id) => ({ id, type: 'unpack', bytes: new Uint8Array(0) }));
  check('空の .amchar は bad_file', errCode(bad3.reply) === 'bad_file', errCode(bad3.reply));
  const pk = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: buildMannequin(T0), template: T0, animations: [] }));
  const pkBytes = pk.reply.type === 'files' ? pk.reply.files[0].data : new Uint8Array(0);
  const bad4 = await call((id) => ({ id, type: 'unpack', bytes: pkBytes.subarray(0, Math.floor(pkBytes.length / 2)) }));
  check('半分に切れた .amchar は bad_file', errCode(bad4.reply) === 'bad_file', errCode(bad4.reply));
  const bad5 = await call((id) => ({ id, type: 'export', job: job({ kind: 'sheet', animIds: [] }), character: buildMannequin(T0), template: T0, animations: animationsFor('front') }));
  check('アニメーションを選ばない書き出しは empty', errCode(bad5.reply) === 'empty', errCode(bad5.reply));
  const bad6 = await call((id) => ({ id, type: 'export', job: job({ kind: 'sheet', animIds: ['idle'], scale: 2, maxSheet: 64 }), character: buildMannequin(T0), template: T0, animations: animationsFor('front') }));
  check('シートが入らないときは too_large', errCode(bad6.reply) === 'too_large', errCode(bad6.reply));
}

console.log('--- handler: 画像の書き出し ---');
{
  const { call, log } = setup();
  for (const T of [T0, T1, T2] as RigTemplate[]) {
    const c = buildMannequin(T);
    const anims = animationsFor(T.view);
    const ids2 = anims.slice(0, 2).map((a) => a.id);
    const id1 = [anims[0].id];
    for (const kind of ['sheet', 'frames', 'gif', 'apng'] as const) {
      const j = job({ kind, animIds: ids2, fps: 8 });
      const m = await call((id) => ({ id, type: 'measure', job: j, character: c, template: T, animations: anims }));
      const meas = m.reply.type === 'measure' ? m.reply.measure : null;
      const ex = await call((id) => ({ id, type: 'export', job: j, character: c, template: T, animations: anims }));
      const files = ex.reply.type === 'files' ? ex.reply.files : [];
      const inner = files.length === 1 && files[0].name.endsWith('.zip') ? await unzip(files[0].data) : files;
      const zipName = `人形-${kind}.zip`;
      check(`${T.id}/${kind}: 2 つ以上のファイルは ZIP 1 つ（${zipName}）`, files.length === 1 && files[0].name === zipName, files.map((f) => f.name).join());
      check(`${T.id}/${kind}: measure のファイル数 = 実際（${meas?.files}）`, meas !== null && meas.files === inner.length, String(inner.length));
      check(`${T.id}/${kind}: measure.tooBig は false・コマ ${meas?.frames}`, meas !== null && !meas.tooBig && meas.frames > 0);
      const names = inner.map((f) => f.name);
      const ia = ids2;
      const expectNames = kind === 'sheet' ? ia.flatMap((a) => [`人形_${a}.png`, `人形_${a}.json`])
        : kind === 'gif' ? ia.map((a) => `人形_${a}.gif`) : kind === 'apng' ? ia.map((a) => `人形_${a}_apng.png`) : null;
      if (expectNames) check(`${T.id}/${kind}: ファイル名`, JSON.stringify([...names].sort()) === JSON.stringify([...expectNames].sort()), names.join());
      else check(`${T.id}/frames: 名前が 人形/<id>/<id>_0001.png`, names.every((n) => /^人形\/[^/]+\/[^/]+_\d{4}\.png$/.test(n)) && names.length === meas?.frames, `${names.length}枚`);
      if (kind === 'sheet' && meas) {
        const png = inner.find((f) => f.name.endsWith('.png'));
        const info = png ? await sharp(Buffer.from(png.data)).metadata() : null;
        const s0 = meas.sheets[0];
        check(`${T.id}/sheet: 実際の大きさが見積もり以内（${info?.width}x${info?.height} ≤ ${s0.w}x${s0.h}）`, !!info && info.width! <= s0.w && info.height! <= s0.h && info.width! > 0);
        const js = JSON.parse(new TextDecoder().decode(inner.find((f) => f.name.endsWith('.json'))!.data));
        check(`${T.id}/sheet: JSON の meta.size が PNG と同じ`, js.meta.size.w === info?.width && js.meta.size.h === info?.height);
      }
      if (kind === 'gif') check(`${T.id}/gif: 先頭が GIF89a`, new TextDecoder().decode(inner[0].data.subarray(0, 6)) === 'GIF89a');
      if (kind === 'apng') {
        const d = inner[0].data;
        const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
        let frames = 0, p = 8;
        while (p + 12 <= d.length) { const len = dv.getUint32(p); if (String.fromCharCode(d[p + 4], d[p + 5], d[p + 6], d[p + 7]) === 'acTL') frames = dv.getUint32(p + 8); p += 12 + len; }
        const first = await sharp(Buffer.from(d)).metadata();
        check(`${T.id}/apng: acTL のコマ数 ${frames} 枚・sharp が 1 コマ目を読める（${first.width}x${first.height}）`, frames > 1 && (first.width ?? 0) > 0);
      }
    }
    // 1 アニメだけの gif・apng は ZIP にならない
    for (const [kind, ext] of [['gif', '.gif'], ['apng', '_apng.png']] as const) {
      const ex = await call((id) => ({ id, type: 'export', job: job({ kind, animIds: id1, fps: 8 }), character: c, template: T, animations: anims }));
      const files = ex.reply.type === 'files' ? ex.reply.files : [];
      check(`${T.id}/${kind} 1 アニメ: ZIP にしない（${files[0]?.name}）`, files.length === 1 && files[0].name === `人形_${id1[0]}${ext}`);
    }
  }
  // measure: ほかの種類
  const mm = await call((id) => ({ id, type: 'measure', job: job({ kind: 'package' }), character: buildMannequin(T0), template: T0, animations: [] }));
  check('measure(package) = コマ 0・ファイル 1', mm.reply.type === 'measure' && mm.reply.measure.frames === 0 && mm.reply.measure.files === 1);
  // スキン 2 × アニメ 2 のシート
  {
    const c = buildMannequin(T0);
    const anims = animationsFor('front');
    const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'sheet', animIds: [anims[0].id, anims[1].id], skinIds: c.skins.map((s) => s.id), fps: 8 }), character: c, template: T0, animations: anims }));
    const files = ex.reply.type === 'files' ? ex.reply.files : [];
    const inner = files.length === 1 ? await unzip(files[0].data) : [];
    const n = inner.map((f) => f.name);
    check(`スキン 2 × アニメ 2 のシート → ZIP の中が 8 ファイル（${n.length}）`, n.length === 8, n.join());
    check('スキン名が名前に入る', n.some((x) => x.startsWith('人形_基本_')) && n.some((x) => x.startsWith('人形_色違い_')));
  }
  // 名前に使えない字
  {
    const c = { ...buildMannequin(T0), name: 'a/b:c' };
    const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [] }));
    check('名前の / : は _ になる', ex.reply.type === 'files' && ex.reply.files[0].name === 'a_b_c.amchar');
  }
  // 進み
  {
    const s = setup(0);
    const c = buildMannequin(T0);
    const anims = animationsFor('front');
    const ex = await s.call((id) => ({ id, type: 'export', job: job({ kind: 'frames', animIds: [anims[0].id], fps: 8 }), character: c, template: T0, animations: anims }));
    const last = ex.progress[ex.progress.length - 1];
    check(`進みが出る（${ex.progress.length} 回・最後 ${last?.type === 'progress' ? last.done + '/' + last.total : '-'}）`, ex.progress.length > 2 && last?.type === 'progress' && last.done === last.total);
    // 間引き（既定 50ms）
    const s2 = setup();
    const t0 = performance.now();
    const ex2 = await s2.call((id) => ({ id, type: 'export', job: job({ kind: 'frames', animIds: anims.slice(0, 3).map((a) => a.id), fps: 15 }), character: c, template: T0, animations: anims }));
    const sec = (performance.now() - t0) / 1000;
    check(`進みは 1 秒に 20 回まで（${ex2.progress.length} 回 / ${sec.toFixed(2)} 秒）`, ex2.progress.length <= Math.ceil(sec * 20) + 2);
    void log;
  }
}

console.log('--- handler: 中止 ---');
{
  const { h, call, log, nextId } = setup(0);
  const c = buildMannequin(T0);
  const anims = animationsFor('front');
  const j = job({ kind: 'frames', animIds: anims.slice(0, 3).map((a) => a.id), fps: 15 });
  // 進みが出たら cancel を送る
  const id = nextId();
  let sent = false;
  const origLen = () => log.length;
  const p = h.handle({ id, type: 'export', job: j, character: c, template: T0, animations: anims });
  const poll = setInterval(() => {
    if (!sent && log.slice(0, origLen()).some((l) => l.reply.id === id && l.reply.type === 'progress')) { sent = true; void h.handle({ id: nextId(), type: 'cancel', target: id }); }
  }, 1);
  await p;
  clearInterval(poll);
  const fin = log.filter((l) => l.reply.id === id && l.reply.type !== 'progress').pop();
  check('途中で cancel → cancelled', sent && fin?.reply.type === 'error' && fin.reply.code === 'cancelled', fin ? errCode(fin.reply) : 'なし');
  const again = await call((i2) => ({ id: i2, type: 'export', job: job({ kind: 'gif', animIds: [anims[0].id], fps: 8 }), character: c, template: T0, animations: anims }));
  check('中止のあと、もう一度通る', again.reply.type === 'files');
  // 短い仕事: 受け取った直後の cancel
  const id3 = nextId();
  const p3 = h.handle({ id: id3, type: 'fit', character: c, template: T0 });
  void h.handle({ id: nextId(), type: 'cancel', target: id3 });
  await p3;
  const f3 = log.filter((l) => l.reply.id === id3).pop();
  check('短い仕事（fit）も cancel で cancelled（結果は捨てる）', f3?.reply.type === 'error' && f3.reply.code === 'cancelled');
  const id4 = nextId();
  await h.handle({ id: nextId(), type: 'cancel', target: 99999 });
  const r4 = await call((i2) => ({ id: i2, type: 'fit', character: c, template: T0 }));
  check('知らない target の cancel は無害', r4.reply.type === 'character');
  void id4;
}

console.log('--- handler: fit・split・fill・add-variants ---');
{
  const { call } = setup();
  const m = buildMannequin(T0);
  const fit = await call((id) => ({ id, type: 'fit', character: m, template: T0 }));
  check('fit: character が返る', fit.reply.type === 'character' && fit.reply.notes.length === 1);
  // split: 腕・脚を 1 枚だけにしたキャラクター
  const px = (w: number, h: number, v: number): RGBAImage => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) d.set([v, 100, 200, 255], i * 4); return { data: d, width: w, height: h }; };
  const ju = T0.joints.armUpperL, jl = T0.joints.armLowerL, jh = T0.joints.handL;
  let one = emptyCharacter(T0, '一枚', T0.width, T0.height);
  const ax = Math.min(ju.x, jh.x) - 10, ay = ju.y - 5;
  one = addVariant(one, 'armUpperL', '基本', px(20, Math.round(jh.y - ju.y + 10), 90), Math.round(ax), Math.round(ay));
  const sp = await call((id) => ({ id, type: 'split', character: one, template: T0 }));
  const spNote = sp.reply.type === 'character' ? sp.reply.notes[0] : '';
  check(`split: notes「n か所で分けました」（${spNote}）`, /^\d+ か所で分けました$/.test(spNote) && char(sp.reply).slots.armLowerL?.variants.length > 0, String(jl.y));
  const sp0 = await call((id) => ({ id, type: 'split', character: m, template: T0 }));
  check('split: 分けるものが無ければ「分けられる所がありませんでした」', sp0.reply.type === 'character' && sp0.reply.notes[0] === '分けられる所がありませんでした', sp0.reply.type === 'character' ? sp0.reply.notes[0] : '');
  // fill: 重なる 2 枚
  let ov = emptyCharacter(T0, '重なり', 200, 200);
  ov = addVariant(ov, 'body', '基本', px(60, 60, 10), 40, 40);
  ov = addVariant(ov, 'armUpperL', '基本', px(30, 30, 200), 70, 50);
  const fl = await call((id) => ({ id, type: 'fill', character: ov, template: T0 }));
  const flNote = fl.reply.type === 'character' ? fl.reply.notes[0] : '';
  check(`fill: notes（${flNote}）`, /^\d+ 枚を埋めました$/.test(flNote) || flNote === '埋める所がありませんでした');
  const fl0 = await call((id) => ({ id, type: 'fill', character: emptyCharacter(T0, '空', 100, 100), template: T0 }));
  check('fill: 何も無ければ「埋める所がありませんでした」', fl0.reply.type === 'character' && fl0.reply.notes[0] === '埋める所がありませんでした');
  // add-variants
  const mkSrc = (names: string[]): RigSource => ({
    name: 's', width: T0.width, height: T0.height, scale: 1, skipped: 0,
    layers: names.map((n) => ({ name: n, path: [], image: px(8, 8, 50), x: 10, y: 10, hidden: false })),
  });
  const base = addVariant(emptyCharacter(T0, '基', T0.width, T0.height), 'head', '基本', px(20, 20, 1), 5, 5);
  const av0 = await call((id) => ({ id, type: 'add-variants', character: base, template: T0, source: mkSrc(['zzzz']), label: '追加' }));
  check('add-variants: 0 枚「同じ名前のパーツがありませんでした」', av0.reply.type === 'character' && av0.reply.notes[0] === '同じ名前のパーツがありませんでした', av0.reply.type === 'character' ? av0.reply.notes.join('|') : errCode(av0.reply));
  const av1 = await call((id) => ({ id, type: 'add-variants', character: base, template: T0, source: mkSrc(['頭/笑顔', '頭/怒り']), label: '追加' }));
  check('add-variants: n 枚を足しました', av1.reply.type === 'character' && av1.reply.notes[0] === '2 枚を足しました' && char(av1.reply).slots.head.variants.length === 3, av1.reply.type === 'character' ? av1.reply.notes.join('|') : errCode(av1.reply));
  check('add-variants: 同じ意味の行が重ならない', av1.reply.type === 'character' && av1.reply.notes.filter((n) => n.includes('足しました')).length === 1);
  const src2 = await call((id) => ({ id, type: 'psd', bytes: new Uint8Array(0), name: 'z' }));
  check('空のバイト列の psd は bad_file', errCode(src2.reply) === 'bad_file');
}


console.log('--- png-browser: 大きさ・CRC・未処理の rejection ---');
{
  let unhandled = 0;
  const onUn = () => { unhandled++; };
  process.on('unhandledRejection', onUn);
  const ck = (type: string, data: Uint8Array, badCrc = false): Uint8Array => {
    const b = new Uint8Array(12 + data.length);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
    b.set(data, 8);
    dv.setUint32(8 + data.length, (crc32(b.subarray(4, 8 + data.length)) ^ (badCrc ? 1 : 0)) >>> 0);
    return b;
  };
  const ihdr = (w: number, h: number, depth = 8, ctype = 6) => { const d = new Uint8Array(13); const dv = new DataView(d.buffer); dv.setUint32(0, w); dv.setUint32(4, h); d[8] = depth; d[9] = ctype; return d; };
  const png = (parts: Uint8Array[]) => { const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); const o = new Uint8Array(8 + parts.reduce((n, p) => n + p.length, 0)); o.set(sig); let q = 8; for (const p of parts) { o.set(p, q); q += p.length; } return o; };
  const code = async (b: Uint8Array) => { const e = await browserPng.decode(b).then(() => null, (x) => x); return e instanceof RigError ? e.code : e === null ? 'ok' : 'other:' + e; };
  const END = ck('IEND', new Uint8Array(0));
  // 1×1 の IHDR に 50MB の 0 を展開する IDAT
  const bomb = deflateSync(new Uint8Array(50_000_000));
  const t0 = performance.now();
  const c1 = await code(png([ck('IHDR', ihdr(1, 1)), ck('IDAT', bomb), END]));
  check(`IHDR 1×1 + 展開 50MB の IDAT は bad_file（${(performance.now() - t0).toFixed(0)}ms・IDAT ${(bomb.length / 1000).toFixed(0)}KB）`, c1 === 'bad_file', c1);
  check('長辺 9000 の IHDR は too_large', (await code(png([ck('IHDR', ihdr(9000, 10)), ck('IDAT', deflateSync(new Uint8Array(5))), END]))) === 'too_large');
  check('5000×5000（1678 万画素超）の IHDR は too_large', (await code(png([ck('IHDR', ihdr(5000, 5000)), ck('IDAT', deflateSync(new Uint8Array(5))), END]))) === 'too_large');
  check('16000×16000 は IDAT を展開する前に too_large', (await code(png([ck('IHDR', ihdr(16000, 16000)), ck('IDAT', bomb), END]))) === 'too_large');
  check('長辺 8192 で 8192×2 は上限内（大きさでは止めない）', (await code(png([ck('IHDR', ihdr(8192, 2)), ck('IDAT', deflateSync(new Uint8Array(8192 * 2 * 4 + 2))), END]))) === 'ok');
  const goodRaw = deflateSync(new Uint8Array([0, 1, 2, 3, 4]));
  check('1×1 の自作 PNG は読める', (await code(png([ck('IHDR', ihdr(1, 1)), ck('IDAT', goodRaw), END]))) === 'ok');
  check('CRC 違い: IHDR は bad_file', (await code(png([ck('IHDR', ihdr(1, 1), true), ck('IDAT', goodRaw), END]))) === 'bad_file');
  check('CRC 違い: IDAT は bad_file', (await code(png([ck('IHDR', ihdr(1, 1)), ck('IDAT', goodRaw, true), END]))) === 'bad_file');
  check('CRC 違い: IEND は bad_file', (await code(png([ck('IHDR', ihdr(1, 1)), ck('IDAT', goodRaw), ck('IEND', new Uint8Array(0), true)]))) === 'bad_file');
  const pl = new Uint8Array([255, 0, 0]);
  const palIhdr = ihdr(1, 1, 8, 3);
  check('CRC 違い: PLTE は bad_file', (await code(png([ck('IHDR', palIhdr), ck('PLTE', pl, true), ck('IDAT', deflateSync(new Uint8Array([0, 0]))), END]))) === 'bad_file');
  check('CRC 違い: tRNS は bad_file', (await code(png([ck('IHDR', palIhdr), ck('PLTE', pl), ck('tRNS', new Uint8Array([128]), true), ck('IDAT', deflateSync(new Uint8Array([0, 0]))), END]))) === 'bad_file');
  check('展開が足りない IDAT は bad_file', (await code(png([ck('IHDR', ihdr(4, 4)), ck('IDAT', deflateSync(new Uint8Array(10))), END]))) === 'bad_file');
  check('展開が多すぎる IDAT は bad_file', (await code(png([ck('IHDR', ihdr(1, 1)), ck('IDAT', deflateSync(new Uint8Array(6))), END]))) === 'bad_file');
  // 壊れた deflate（CRC は合っている）を繰り返して、未処理の rejection が 0
  const junk = new Uint8Array(200).map((_, i) => (i * 37 + 11) & 255);
  let allBad = true;
  for (let i = 0; i < 10; i++) allBad = allBad && (await code(png([ck('IHDR', ihdr(20, 20)), ck('IDAT', junk.subarray(i)), END]))) === 'bad_file';
  check('壊れた IDAT（CRC は合う）10 回すべて bad_file', allBad);
  await new Promise((r) => setTimeout(r, 200));
  check(`未処理の rejection は 0（${unhandled}）`, unhandled === 0);
  process.off('unhandledRejection', onUn);
}

console.log('--- handler: 書き出しの設定を正す ---');
{
  const c = buildMannequin(T0);
  const anims = animationsFor('front');
  const a0 = anims[0].id, a1 = anims[1].id;
  const base = job({ kind: 'sheet', animIds: [a0] });
  check('fps が選択肢に無ければ 12（1e5・NaN・7）', [1e5, NaN, 7].every((f) => sanitizeJob({ ...base, fps: f }, c, anims).fps === 12) && sanitizeJob({ ...base, fps: 24 }, c, anims).fps === 24);
  check('scale は 0.25〜2・有限でなければ 1（-1・0・99・NaN・Infinity）', [-1, 0].every((v) => sanitizeJob({ ...base, scale: v }, c, anims).scale === 0.25) && sanitizeJob({ ...base, scale: 99 }, c, anims).scale === 2 && [NaN, Infinity].every((v) => sanitizeJob({ ...base, scale: v }, c, anims).scale === 1));
  check('padding は 0〜16 の整数（NaN・-3・99・2.6）', sanitizeJob({ ...base, padding: NaN }, c, anims).padding === 2 && sanitizeJob({ ...base, padding: -3 }, c, anims).padding === 0 && sanitizeJob({ ...base, padding: 99 }, c, anims).padding === 16 && sanitizeJob({ ...base, padding: 2.6 }, c, anims).padding === 3);
  check('maxSheet は 256〜4096', sanitizeJob({ ...base, maxSheet: 10 }, c, anims).maxSheet === 256 && sanitizeJob({ ...base, maxSheet: 1e9 }, c, anims).maxSheet === 4096 && sanitizeJob({ ...base, maxSheet: NaN }, c, anims).maxSheet === 4096);
  const j4 = sanitizeJob({ ...base, animIds: [a0, a1, a0, 'nope'], skinIds: ['skin1', 'skin1', 'ghost'] }, c, anims);
  check('animIds・skinIds は重複を除き、無い id を捨てる', j4.animIds.join() === `${a0},${a1}` && j4.skinIds.join() === 'skin1', j4.animIds.join() + '/' + j4.skinIds.join());
  let e5: unknown = null;
  try { sanitizeJob({ ...base, animIds: ['nope'] }, c, anims); } catch (e) { e5 = e; }
  check('animIds が 0 個（sheet）なら empty', e5 instanceof RigError && e5.code === 'empty');
  const tpl = sanitizeJob({ ...base, kind: 'package', animIds: [] }, c, anims);
  check('package は animIds が空でもよい', tpl.animIds.length === 0);
  const bg = (v: unknown) => sanitizeJob({ ...base, background: v as [number, number, number] }, c, anims).background;
  check('background は 0〜255 の整数 3 つか null', JSON.stringify(bg([300, -5, 7.4])) === '[255,0,7]' && bg([1, 2]) === null && bg([NaN, 0, 0]) === null && bg(null) === null && bg('x') === null);
  const { call } = setup();
  const t0 = performance.now();
  const bad = await call((id) => ({ id, type: 'export', job: job({ kind: 'gif', animIds: [a0], fps: 1e5, scale: -1, padding: NaN }), character: c, template: T0, animations: anims }));
  check(`handler: fps=1e5・scale=-1・padding=NaN でも普通に書き出せる（${(performance.now() - t0).toFixed(0)}ms）`, bad.reply.type === 'files' && performance.now() - t0 < 10000);
  const ghost = await call((id) => ({ id, type: 'export', job: job({ kind: 'sheet', animIds: [a0], skinIds: ['ghost'], fps: 8 }), character: c, template: T0, animations: anims }));
  const plain = await call((id) => ({ id, type: 'export', job: job({ kind: 'sheet', animIds: [a0], fps: 8 }), character: c, template: T0, animations: anims }));
  const names = (r: RigReply) => (r.type === 'files' ? r.files.map((f) => f.name).join() : errCode(r));
  check('知らないスキンの id は捨てて今の見た目で書き出す（名前が同じ）', names(ghost.reply) === names(plain.reply), names(ghost.reply));
  const noAnim = await call((id) => ({ id, type: 'measure', job: job({ kind: 'gif', animIds: ['nope'] }), character: c, template: T0, animations: anims }));
  check('measure も animIds が空なら empty', errCode(noAnim.reply) === 'empty');
  // RigError の code がそのまま返る（too_large が internal に化けない）
  const pk = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [] }));
  const pkBytes = pk.reply.type === 'files' ? pk.reply.files[0].data : new Uint8Array(0);
  const logs: RigReply[] = [];
  const big = createRigHandler({ png: { decode: sharpPng.decode, encode: async () => { throw new RigError('too_large', '大きすぎます'); } }, post: (r) => { logs.push(r); } });
  void pkBytes;
  await big.handle({ id: 1, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [] });
  const lr = logs[logs.length - 1];
  check('PNG の符号化の too_large（RigError）はそのまま too_large で返る', lr.type === 'error' && lr.code === 'too_large' && lr.message === '大きすぎます', lr.type === 'error' ? lr.code : lr.type);
}

console.log('--- handler: decode-png ---');
{
  const logs: { r: RigReply; tr: Transferable[] }[] = [];
  const h = createRigHandler({ png: browserPng, post: (r, tr) => { logs.push({ r, tr: tr ?? [] }); } });
  const run = async (bytes: Uint8Array, id: number) => { await h.handle({ id, type: 'decode-png', bytes }); return logs.filter((l) => l.r.id === id && l.r.type !== 'progress').pop()!; };
  const mk = (w: number, hh: number): RGBAImage => { const d = new Uint8ClampedArray(w * hh * 4); for (let i = 0; i < d.length; i++) d[i] = (i * 31 + 7) & 255; return { data: d, width: w, height: hh }; };
  for (const [w, hh] of [[1, 1], [256, 256]] as const) {
    const src = mk(w, hh);
    const out = await run(await sharpPng.encode(src), w);
    const ok = out.r.type === 'image' && out.r.image.width === w && out.r.image.height === hh && out.r.image.data.every((v, i) => v === src.data[i]);
    check(`decode-png ${w}×${hh} の往復（画素が同じ）`, ok);
    check(`decode-png ${w}×${hh}: 返事の画素の buffer を transfer する`, out.r.type === 'image' && out.tr.includes(out.r.image.data.buffer));
  }
  const b1 = await run(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]), 100);
  check('decode-png: 壊れた PNG は bad_file', b1.r.type === 'error' && b1.r.code === 'bad_file');
  const hdr = new Uint8Array(await sharpPng.encode(mk(4, 4)));
  const big = hdr.slice();
  new DataView(big.buffer).setUint32(16, 9000); new DataView(big.buffer).setUint32(20, 9000);
  const b2 = await run(big, 101);
  // IHDR を書き換えると CRC も合わなくなるので、CRC を付け直す
  const fixed = big.slice();
  new DataView(fixed.buffer).setUint32(29, crc32(fixed.subarray(12, 29)));
  const b3 = await run(fixed, 102);
  check('decode-png: 大きすぎる IHDR（CRC 付き直し）は too_large', b3.r.type === 'error' && b3.r.code === 'too_large', b3.r.type === 'error' ? b3.r.code : b3.r.type);
  check('decode-png: IHDR を書き換えて CRC が合わなければ bad_file', b2.r.type === 'error' && b2.r.code === 'bad_file');
}

console.log('--- メモリ: 長辺 4096・パーツ 40 枚・書き出し 3 回 ---');
{
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as (() => void) | undefined;
  const mem = () => { gc?.(); gc?.(); const u = process.memoryUsage(); return { heap: u.heapUsed / 1048576, ext: (u.arrayBuffers) / 1048576, rss: u.rss / 1048576 }; };
  const W = 4096, H = 2560;
  const T = { ...T0, width: W, height: H, joints: Object.fromEntries(Object.entries(T0.joints).map(([k, v]) => [k, { x: (v.x / T0.width) * W, y: (v.y / T0.height) * H }])) } as RigTemplate;
  let big = emptyCharacter(T, '大', W, H);
  const slotIds: string[] = HUMANOID_SLOTS.filter((s) => !ANIMAL_SLOT_IDS.has(s.id)).map((s) => s.id);
  for (let k = 0; k < 4; k++) { const r = addCustomSlot(big, `自由${k}`, 'head'); big = r.character; slotIds.push(r.slotId); }
  let n = 0;
  for (const sid of slotIds) {
    const w = 600, h = 600;
    const d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 7) & 255; d[i * 4 + 1] = (n * 13) & 255; d[i * 4 + 2] = (i >> 8) & 255; d[i * 4 + 3] = 255; }
    big = addVariant(big, sid, '基本', { data: d, width: w, height: h }, 200 + (n % 6) * 500, 100 + Math.floor(n / 6) * 300);
    n++;
  }
  // 返事は溜めない（試験の記録が画像を握るとメモリが増えて見える）。
  const anims = animationsFor('front');
  const heapAfter: number[] = [], extAfter: number[] = [];
  const base = mem();
  const t0 = performance.now();
  let okAll = true;
  for (let i = 0; i < 3; i++) {
    let outBytes = 0, kinds = '';
    const hh = createRigHandler({ png: sharpPng, post: (r) => { kinds = r.type; if (r.type === 'files') outBytes = r.files.reduce((n, f) => n + f.data.length, 0); else if (r.type === 'error') console.log(r.code, r.message); }, progressMs: 50 });
    await hh.handle({ id: 1, type: 'export', job: job({ kind: 'sheet', animIds: [anims[0].id], fps: 8, scale: 0.25 }), character: big, template: T, animations: anims });
    if (kinds !== 'files' || outBytes === 0) okAll = false;
    const u = mem();
    heapAfter.push(u.heap); extAfter.push(u.ext);
  }
  const ms = performance.now() - t0;
  check(`${slotIds.length} 枚・${W}x${H} の書き出しが 3 回通る（${(ms / 1000).toFixed(1)} 秒）`, okAll && slotIds.length === 40);
  console.log(`  測り方: 毎回 gc を 2 回呼んでから process.memoryUsage()。開始 heap ${base.heap.toFixed(1)}MB・外部 ${base.ext.toFixed(1)}MB`);
  console.log(`  回ごとの heap MB: ${heapAfter.map((v) => v.toFixed(1)).join(' → ')}／外部(ArrayBuffer) MB: ${extAfter.map((v) => v.toFixed(1)).join(' → ')}`);
  const growth = (extAfter[2] + heapAfter[2]) - (extAfter[1] + heapAfter[1]);
  check(`3 回目は 2 回目から増えていない（差 ${growth.toFixed(1)}MB < 10MB）`, !gc || growth < 10);
  check(`heapUsed が回ごとに増え続けない（${heapAfter.map((v) => v.toFixed(0)).join('→')}）`, !gc || !(heapAfter[1] > heapAfter[0] + 5 && heapAfter[2] > heapAfter[1] + 5));
}

console.log('--- store: 自分の動き（履歴・保存）---');
{
  const mem = (init: Record<string, string> = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
  };
  const log = (st: ReturnType<typeof createRigStore>) => { const ev: RigStoreEvent[] = []; st.subscribe((w) => ev.push(w)); return ev; };
  const mot = (name: string, head = 0): RigAnimation => setKeysAt(newMotion('front', { name, duration: 1, loop: false }), 0.5, { bones: { head: { ...REST_BONE, rot: head } }, slots: {} }, ['head']);
  const C0 = buildMannequin(T0);
  const C1 = { ...C0, name: 'C1' }, C2 = { ...C0, name: 'C2' };
  const A = mot('A', 1), B = mot('B', 2);

  const s = createRigStore({ templates: [T0, T1] });
  const ev = log(s);
  s.load(C0);
  ev.length = 0;
  check('motions: 最初は空', s.motions.length === 0);
  check('addMotion: 足せる・motions 合図 1 回・undoLabel', s.addMotion(A, '動きを足す') && s.motions.length === 1 && ev.join() === 'motions' && s.undoLabel === '動きを足す' && s.canUndo);
  s.addMotion(B, 'B を足す');
  const A2 = setKeysAt(A, 0.8, { bones: { head: { ...REST_BONE, rot: 9 } }, slots: {} }, ['head']);
  ev.length = 0;
  s.commitMotion(A2, 'A を直す');
  check('commitMotion: 同じ id を置き換える（順序そのまま）・1 手', s.motions[0] === A2 && s.motions[1] === B && ev.join() === 'motions' && s.undoLabel === 'A を直す');
  const before = s.motions;
  s.commitMotion(mot('X'), '無い id');
  check('commitMotion: 無い id は何もしない', s.motions === before);
  s.undo();
  check('undo: 動きが元に戻る（キャラクターの合図は出ない）', s.motions[0] === A && s.undoLabel === 'B を足す' && ev.join() === 'motions,motions', ev.join());
  s.redo();
  check('redo: やり直す', s.motions[0] === A2);
  // preview
  const A3 = setKeysAt(A2, 0.2, { bones: { head: { ...REST_BONE, rot: 4 } }, slots: {} }, ['head']);
  const labelBefore = s.undoLabel;
  s.previewMotion(A3);
  check('previewMotion: 履歴に積まず差し替える', s.motions[0] === A3 && s.undoLabel === labelBefore);
  s.previewMotion(mot('Y'));
  check('previewMotion: 無い id は何もしない', s.motions.length === 2 && s.motions[0] === A3);
  s.commitMotion(A3, '離した');
  check('previewMotion → commitMotion で 1 手', s.motions[0] === A3 && s.undoLabel === '離した');
  s.undo();
  check('その undo は preview 前の姿', s.motions[0] === A2);
  s.redo();
  s.previewMotion(A);
  s.commitMotion(A3, '元の位置で離す');
  check('preview の前と同じ物の commitMotion は積まず preview を解くだけ', s.motions[0] === A3 && s.undoLabel === '離した');
  // 積んでいない動きを、見ている間だけ見せる（プリセットに重ねる時の写し）
  s.undo();
  const try1 = mot('試し'), try2 = { ...try1, duration: try1.duration * 2 }, base = s.motions, kept = s.settled.motions, wasUndo = s.undoLabel;
  ev.length = 0;
  s.tryMotion(try1);
  s.tryMotion(try1);
  check('tryMotion: 一覧の最後に見える・合図は 1 回・積んである物には出ない・previewing', s.motions.length === base.length + 1 && s.motions.at(-1) === try1 && ev.join() === 'motions' && s.settled.motions === kept && s.previewing);
  check('tryMotion: 変わらない間は、同じ一覧を返す', s.motions === s.motions);
  s.tryMotion(try2);
  check('tryMotion: 差し替えると、最後の 1 つだけが替わる', s.motions.length === base.length + 1 && s.motions.at(-1) === try2);
  check('tryMotion: 元に戻す・やり直すの列に触らない', s.undoLabel === wasUndo && s.canRedo);
  s.tryMotion(null);
  check('tryMotion(null): 見せる前の一覧に戻る', s.motions === base && !s.previewing);
  s.redo();
  check('その後の「やり直す」は、前の列のまま', s.motions[0] === A3 && s.undoLabel === '離した');
  // remove
  s.removeMotion(B.id, 'B を消す');
  const afterRemove = s.motions.length === 1 && s.undoLabel === 'B を消す';
  s.undo();
  check('removeMotion: 消す・1 手・元に戻せる', afterRemove && s.motions.map((m) => m.id).join() === `${A3.id},${B.id}`);
  s.redo();
  ev.length = 0;
  s.removeMotion('nope', 'x');
  check('removeMotion: 無い id は何もしない', s.motions.length === 1 && ev.length === 0);

  // キャラクターと動きの履歴が 1 本
  const t = createRigStore({ templates: [T0] });
  const et = log(t);
  t.load(C0);
  t.commit(C1, 'キャラ 1');
  t.addMotion(A, '動き A');
  t.commit(C2, 'キャラ 2');
  check('commit（キャラクター）は今の motions を持ち越す', t.character === C2 && t.motions.length === 1 && t.motions[0] === A);
  et.length = 0;
  t.undo();
  check('undo: キャラクターだけ変わる手は character だけ出す・動きは持ち越し', t.character === C1 && t.motions[0] === A && et.join() === 'character', et.join());
  et.length = 0;
  t.undo();
  check('undo: 動きだけ変わる手は motions だけ出す', t.character === C1 && t.motions.length === 0 && et.join() === 'motions', et.join());
  t.undo();
  check('undo: 最初まで戻る（動きは空・キャラクターは C0）', t.character === C0 && t.motions.length === 0 && !t.canUndo);
  et.length = 0;
  t.redo(); t.redo(); t.redo();
  check('redo: 3 手進めると両方そろう', t.character === C2 && t.motions[0] === A && !t.canRedo && et.join() === 'character,motions,character', et.join());
  t.load(C0);
  check('load: 履歴は空・動きは残る', t.character === C0 && !t.canUndo && t.motions.length === 1 && t.motions[0] === A);
  t.undo();
  check('load の後の undo は何もしない', t.motions.length === 1);
  t.commit(C1, 'x');
  t.preview(C2);
  t.commit(C2, 'y');
  t.undo();
  check('キャラクターの preview → commit → undo も従来どおり', t.character === C1 && t.motions[0] === A);

  // import
  const u = createRigStore({ templates: [T0] });
  const eu = log(u);
  u.load(C0);
  u.addMotion(A, 'A');
  eu.length = 0;
  const A_changed = { ...A, name: 'A-changed', duration: A.duration + 0.5 };
  const n = u.importMotions([A, A_changed, B, B], '取り込み');
  check('importMotions: 同じ中身は飛ばす・同じ id で中身が違えば新しい id・足した数を返す', n === 2 && u.motions.length === 3
    && u.motions[1].name === 'A-changed' && u.motions[1].id !== A.id && /^user-[0-9a-f]{8}$/.test(u.motions[1].id) && u.motions[2].id === B.id, `${n} ${u.motions.map((m) => m.id).join()}`);
  check('importMotions: 1 手・motions 合図 1 回', eu.join() === 'motions' && u.undoLabel === '取り込み');
  u.undo();
  check('importMotions: undo で全部戻る', u.motions.length === 1);
  eu.length = 0;
  check('importMotions: 足せる物が無ければ 0・合図なし', u.importMotions([A], 'x') === 0 && eu.length === 0);
  check('importMotions: builtin・user- でない id は振り直して自分の動きにする', (() => {
    const w = createRigStore({ templates: [T0] });
    w.importMotions([{ ...A, id: 'walk', builtin: true }], 'x');
    return w.motions.length === 1 && w.motions[0].id.startsWith('user-') && w.motions[0].builtin === false;
  })());
  // 上限
  const full = createRigStore({ templates: [T0] });
  for (let i = 0; i < RIG_MAX_MOTIONS; i++) full.addMotion({ ...A, id: `user-${String(i).padStart(8, '0')}` }, 'x');
  check(`addMotion: 上限 ${RIG_MAX_MOTIONS} で足さず false・同じ id の置き換えはできる`, full.motions.length === RIG_MAX_MOTIONS && !full.addMotion({ ...A, id: 'user-ffffffff' }, 'x')
    && full.motions.length === RIG_MAX_MOTIONS && full.addMotion({ ...A, id: 'user-00000000', name: 'z' }, 'x') && full.motions[0].name === 'z');
  check('importMotions: 上限で止める', (() => { const k = full.importMotions([B, mot('C', 3)], 'x'); return k === 0 && full.motions.length === RIG_MAX_MOTIONS; })());
  const nearFull = createRigStore({ templates: [T0] });
  for (let i = 0; i < RIG_MAX_MOTIONS - 1; i++) nearFull.addMotion({ ...A, id: `user-${String(i).padStart(8, '0')}` }, 'x');
  check('importMotions: 残り 1 つなら 1 つだけ足す', nearFull.importMotions([B, mot('C', 3)], 'x') === 1 && nearFull.motions.length === RIG_MAX_MOTIONS);

  // 履歴の上限は動きにも効く（maxSteps）
  const lim = createRigStore({ templates: [T0], maxSteps: 3 });
  lim.load(C0);
  for (let i = 0; i < 8; i++) lim.addMotion({ ...A, id: `user-${String(i).padStart(8, '0')}` }, `m${i}`);
  let back = 0;
  while (lim.canUndo) { lim.undo(); back++; }
  check('maxSteps: 動きの手にも効く（3 回しか戻れない）・今の動きは残る', back === 3 && lim.motions.length === 5, `${back} / ${lim.motions.length}`);
  // 画像の合計で捨てる trim は動き 1 手でも効く
  const img = (n: number): RGBAImage => ({ data: new Uint8ClampedArray(n * n * 4).fill(n % 255), width: n, height: n });
  const bigC = (n: number) => addVariant(emptyCharacter(T0, 'x', 100, 100), 'head', 'b', img(n), 0, 0);
  const tb = createRigStore({ templates: [T0], maxBytes: 4 * 100 * 100 * 2.5 });
  tb.load(bigC(100));
  [bigC(101), bigC(102), bigC(103)].forEach((c, i) => { tb.commit(c, `c${i}`); tb.addMotion({ ...A, id: `user-0000000${i}` }, `m${i}`); });
  const nowMotions = tb.motions.length;
  let back2 = 0;
  while (tb.canUndo) { tb.undo(); back2++; }
  check('画像の合計の上限: 古い手から捨てる（動きの手が挟まっていても・今の動きは残る）', back2 >= 1 && back2 < 6 && nowMotions === 3, `${back2} 手`);

  // localStorage
  const st = mem();
  const p = createRigStore({ templates: [T0], storage: st });
  p.load(C0);
  check('保存: 何もしなければ motions のキーは書かない', !st.m.has('assetmaker.rig.motions'));
  p.addMotion(A, 'A'); p.addMotion(B, 'B');
  const saved = (): RigAnimation[] => JSON.parse(st.m.get('assetmaker.rig.motions') ?? '[]');
  check('保存: addMotion の後に書く', saved().map((m) => m.id).join() === `${A.id},${B.id}`);
  p.previewMotion(A3);
  check('保存: preview では書かない', saved()[0].tracks[0].keys.length === A.tracks[0].keys.length);
  p.commitMotion(A3, 'c');
  check('保存: commitMotion の後に書く', saved()[0].tracks[0].keys.length === A3.tracks[0].keys.length);
  p.undo();
  check('保存: undo の後に書く', saved()[0].tracks[0].keys.length === A.tracks[0].keys.length);
  p.redo();
  p.removeMotion(B.id, 'r');
  check('保存: removeMotion の後に書く', saved().length === 1);
  p.importMotions([B], 'i');
  check('保存: importMotions の後に書く', saved().length === 2);
  const q = createRigStore({ templates: [T0], storage: st });
  check('保存: 読み戻す（順序・中身・履歴は空）', q.motions.length === 2 && q.motions[0].id === A.id && q.motions[0].name === 'A' && q.motions[1].id === B.id && !q.canUndo && q.motions.every((m) => !m.builtin));
  q.load(C0);
  check('保存: 読み戻した動きは load でも残る', q.motions.length === 2);

  // 容量超え（§5）
  {
    const m = new Map<string, string>();
    let quota = 400;
    const qs = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (v.length > quota) throw new Error('QuotaExceededError'); m.set(k, v); } };
    const s1 = createRigStore({ templates: [T0], storage: qs });
    s1.load(C0);
    const ev = log(s1);
    const small = newMotion('front', { name: 'small', duration: 1, loop: false, id: 'user-aaaaaaaa' });
    s1.addMotion(small, 'a');
    check('容量: 書けた間は motionsSaveFailed は false', !s1.motionsSaveFailed && m.has('assetmaker.rig.motions'));
    ev.length = 0;
    const bigM: RigAnimation = { ...newMotion('front', { name: 'big', duration: 5, loop: false, id: 'user-bbbbbbbb' }), tracks: [{ bone: 'head', prop: 'rot', keys: Array.from({ length: 200 }, (_, i) => ({ t: i / 50, v: i })) }] };
    s1.addMotion(bigM, 'big');
    check('容量: 書けなかったら motionsSaveFailed が true・motions を 1 回出す・保存の中身は前のまま', s1.motionsSaveFailed && ev.join() === 'motions' && (JSON.parse(m.get('assetmaker.rig.motions')!) as RigAnimation[]).length === 1 && s1.motions.length === 2, ev.join());
    ev.length = 0;
    s1.commitMotion(setKeysAt(small, 0.5, { bones: { head: { ...REST_BONE, rot: 5 } }, slots: {} }, ['head']), 'edit');
    check('容量: 失敗が続いても失敗のまま・合図は commit の 1 回だけ', s1.motionsSaveFailed && ev.join() === 'motions', ev.join());
    check('容量: 失敗の間の小さい直しも書けた事にしない（開き直すと前の状態）', createRigStore({ templates: [T0], storage: qs }).motions.length === 1 && createRigStore({ templates: [T0], storage: qs }).motions[0].tracks.length === 0);
    // 大きい方を消して容量に収まるようにする → 次の commit で書かれる
    ev.length = 0;
    s1.removeMotion(bigM.id, 'rm');
    check('容量: 収まる大きさになった次の commit で書かれ、false に戻る・合図は 1 回', !s1.motionsSaveFailed && ev.join() === 'motions' && createRigStore({ templates: [T0], storage: qs }).motions[0].tracks.length === 1, ev.join());
    // 失敗の後に容量が空いた場合（quota を上げる）→ 次の commit で書く
    quota = 400;
    s1.addMotion(bigM, 'big2');
    check('容量: また失敗', s1.motionsSaveFailed);
    quota = 1_000_000;
    ev.length = 0;
    s1.commit(C1, 'char');
    check('容量: 容量が空いた後はキャラクターの commit でも書かれる・false に戻り motions を出す', !s1.motionsSaveFailed && ev.includes('motions') && createRigStore({ templates: [T0], storage: qs }).motions.length === 2, ev.join());
    quota = 400;
    s1.addMotion({ ...bigM, id: 'user-cccccccc' }, 'big3');
    quota = 1_000_000;
    ev.length = 0;
    s1.undo();
    check('容量: undo でも再び書く・false に戻る', !s1.motionsSaveFailed && ev.includes('motions'), ev.join());
  }
  // 足す → 直す → 開く → 直した方を消す → また開く（同じ中身が 2 件にならない）
  {
    const r = createRigStore({ templates: [T0] });
    r.load(C0);
    const x = newMotion('front', { name: 'x', duration: 1, loop: false, id: 'user-eeeeeeee' });
    const file = [JSON.parse(JSON.stringify(x)) as RigAnimation];
    r.importMotions(file, 'open#1');
    r.commitMotion(setKeysAt(r.motions[0], 0.5, { bones: { head: { ...REST_BONE, rot: 10 } }, slots: {} }, ['head']), 'edit');
    const a2 = r.importMotions(file, 'open#2');
    r.removeMotion(r.motions.find((m) => m.tracks.length > 0)!.id, 'remove edited');
    const a3 = r.importMotions(file, 'open#3');
    const a4 = r.importMotions(file, 'open#4');
    check('importMotions: 足す → 直す → 開く → 直した方を消す → また開く でも同じ中身が 2 件にならない', r.motions.length === 1 && a2 === 1 && a3 === 0 && a4 === 0, `${r.motions.length} ${a2},${a3},${a4}`);
  }
  // 同じ .amchar を開き直しても複製が増えない（§5）
  {
    const r = createRigStore({ templates: [T0] });
    r.load(C0);
    const orig = newMotion('front', { name: 'x', duration: 1, loop: false, id: 'user-dddddddd' });
    r.addMotion(orig, 'a');
    const fileCopy = JSON.parse(JSON.stringify(orig)) as RigAnimation;
    r.commitMotion(setKeysAt(orig, 0.5, { bones: { head: { ...REST_BONE, rot: 10 } }, slots: {} }, ['head']), 'edit');
    const n1 = r.importMotions([fileCopy], 'open'), n2 = r.importMotions([fileCopy], 'open'), n3 = r.importMotions([fileCopy], 'open');
    check('importMotions: 同じ .amchar を 3 回開いても複製は 1 件だけ増える', n1 === 1 && n2 === 0 && n3 === 0 && r.motions.length === 2, `${n1},${n2},${n3},${r.motions.length}`);
    const renamed = r.importMotions([{ ...fileCopy, name: '別名' }], 'open');
    check('importMotions: 名前だけ違う物は別の動きとして足す', renamed === 1 && r.motions.length === 3);
    check('importMotions: 名前も同じ物は足さない（その後も増えない）', r.importMotions([{ ...fileCopy, name: '別名' }], 'open') === 0 && r.importMotions([fileCopy], 'open') === 0);
    const other = r.importMotions([{ ...fileCopy, duration: 2 }], 'open');
    check('importMotions: 中身が違えば足す', other === 1 && r.motions.length === 4);
  }
  const junk = mem({ 'assetmaker.rig.motions': JSON.stringify([A, { id: 'user-zz' }, 5, null, { ...B, tracks: 'x' }, { ...A, name: 'dup' }, { ...B, builtin: true, id: 'walk' }]) });
  const jq = createRigStore({ templates: [T0], storage: junk });
  check('保存: 壊れた物は 1 件ずつ飛ばす・同じ id は 1 つ・builtin は自分の動きに直す', jq.motions.length === 2 && jq.motions[0].name === 'A' && jq.motions[1].id.startsWith('user-') && jq.motions.every((m) => !m.builtin), jq.motions.map((m) => m.id).join());
  check('保存: JSON でない物・配列でない物は無視', createRigStore({ templates: [T0], storage: mem({ 'assetmaker.rig.motions': '{{{' }) }).motions.length === 0 && createRigStore({ templates: [T0], storage: mem({ 'assetmaker.rig.motions': '{"a":1}' }) }).motions.length === 0);
  const many = mem({ 'assetmaker.rig.motions': JSON.stringify(Array.from({ length: RIG_MAX_MOTIONS + 30 }, (_, i) => ({ ...A, id: `user-${String(i).padStart(8, '0')}` }))) });
  check(`保存: 読み戻しは ${RIG_MAX_MOTIONS} 件まで`, createRigStore({ templates: [T0], storage: many }).motions.length === RIG_MAX_MOTIONS);
  const thrower = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
  check('保存: storage が例外でも動く', (() => { try { const w = createRigStore({ templates: [T0], storage: thrower }); w.addMotion(A, 'a'); w.commitMotion(A3, 'b'); w.undo(); return w.motions[0] === A; } catch { return false; } })());

  // view の覚える物
  const vs = mem();
  const v1 = createRigStore({ templates: [T0], storage: vs });
  v1.setView({ pins: ['handL', 'footR', 'bogus', 'handL'], limitsOn: false, onion: true, studio: true });
  check('view: pins は 4 つの名前だけ残す・重なりは 1 つ', v1.view.pins.join() === 'handL,footR' && v1.view.limitsOn === false && v1.view.onion === true && v1.view.studio === true);
  const v2 = createRigStore({ templates: [T0], storage: vs });
  check('view: pins・limitsOn・onion が戻る・studio は戻らない', v2.view.pins.join() === 'handL,footR' && v2.view.limitsOn === false && v2.view.onion === true && v2.view.studio === false);
  const ev1 = log(v1);
  v1.setView({ pins: ['handL', 'footR'] });
  v1.setView({ pins: 'x' as unknown as string[] });
  check('view: 同じ pins・配列でない pins は合図しない', ev1.length === 0);
  v1.setView({ pins: [] });
  check('view: pins を空にできる・覚える', v1.view.pins.length === 0 && createRigStore({ templates: [T0], storage: vs }).view.pins.length === 0);
  const vd = createRigStore({ templates: [T0], storage: mem({ 'assetmaker.rig.view': JSON.stringify({ pins: 'x', limitsOn: 'yes', onion: 1 }) }) });
  check('view: 壊れた pins・limitsOn・onion は既定のまま', vd.view.pins.join() === 'footL,footR' && vd.view.limitsOn === true && vd.view.onion === false);
  const vf = createRigStore({ templates: [T0], storage: mem({ 'assetmaker.rig.view': JSON.stringify({ pins: ['handR', 7, 'head'] }) }) });
  check('view: 読み戻しも名前を絞る', vf.view.pins.join() === 'handR');
  const dup = duplicateMotion(A);
  check('duplicateMotion を addMotion に足せる', createRigStore({ templates: [T0] }).addMotion(dup, 'コピー'));
}

console.log('--- handler: 包みの自分の動き ---');
{
  const { call } = setup();
  const mk = (name: string): RigAnimation => setKeysAt(newMotion('front', { name, duration: 1, loop: false }), 0.5, { bones: { head: { ...REST_BONE, rot: 5 } }, slots: {} }, ['head']);
  const m1 = mk('一'), m2 = mk('二');
  const builtins = animationsFor('front');
  const c = buildMannequin(T0);
  const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [...builtins, m1, m2] }));
  const files = ex.reply.type === 'files' ? ex.reply.files : [];
  const up = await call((id) => ({ id, type: 'unpack', bytes: files[0].data }));
  const got = up.reply.type === 'unpacked' ? up.reply.motions : [];
  check('package: 組み込みは入れず自分の動きだけ入り、unpack の motions に返る', got.length === 2 && got[0].id === m1.id && got[1].name === '二' && got.every((m) => !m.builtin), got.map((m) => m.id).join());
  const ex0 = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: builtins }));
  const f0 = ex0.reply.type === 'files' ? ex0.reply.files : [];
  const up0 = await call((id) => ({ id, type: 'unpack', bytes: f0[0].data }));
  check('package: 自分の動きが無ければ motions は空', up0.reply.type === 'unpacked' && up0.reply.motions.length === 0);
}

console.log('--- handler: 包みで入らなかった動きの notes ---');
{
  const { call } = setup();
  const mk = (name: string): RigAnimation => setKeysAt(newMotion('front', { name, duration: 1, loop: false }), 0.5, { bones: { head: { ...REST_BONE, rot: 5 } }, slots: {} }, ['head']);
  const small = mk('小');
  const huge: RigAnimation = { ...mk('大'), name: 'x'.repeat(24 * 1024 * 1024 + 10) }; // motions.json の上限（24MB）を超える
  const c = buildMannequin(T0);
  const ex = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [huge, small] }));
  const notes = ex.reply.type === 'files' ? ex.reply.notes : undefined;
  check('package: 入らなかった自分の動きの数が notes に出る', notes?.length === 1 && notes[0] === '自分の動きのうち 1 個は大きすぎて入りませんでした', String(notes));
  const files = ex.reply.type === 'files' ? ex.reply.files : [];
  const up = await call((id) => ({ id, type: 'unpack', bytes: files[0].data }));
  const got = up.reply.type === 'unpacked' ? up.reply.motions : [];
  check('package: 小さい動きは入る', got.length === 1 && got[0].id === small.id);
  const ok = await call((id) => ({ id, type: 'export', job: job({ kind: 'package' }), character: c, template: T0, animations: [small] }));
  check('package: 入りきる時は notes が無い', ok.reply.type === 'files' && ok.reply.notes === undefined);
}

console.log('--- handler: resize（開いている画像をキャンバスに合わせる）---');
{
  const { call } = setup();
  const src: RGBAImage = { width: 40, height: 60, data: new Uint8ClampedArray(40 * 60 * 4) };
  for (let y = 0; y < 30; y++) for (let x = 0; x < 20; x++) src.data.set([200, 10, 20, 255], (y * 40 + x) * 4); // 左上の 1/4 だけ
  const r = await call((id) => ({ id, type: 'resize', image: src, width: 20, height: 30 }));
  const img = r.reply.type === 'image' ? r.reply.image : null;
  const at = (x: number, y: number) => (img ? [...img.data.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 4)] : []);
  check('resize: 頼んだ大きさ・絵の位置が割合どおり', !!img && img.width === 20 && img.height === 30 && at(3, 3).join() === '200,10,20,255' && at(15, 25)[3] === 0, `${img?.width}×${img?.height} ${at(3, 3)} ${at(15, 25)}`);
  check('resize: 元の絵は空にならない（写しを返す）', src.data.length === 40 * 60 * 4 && !!img && img.data !== src.data);
}

console.log('--- handler: 返事の buffer を渡した後も、次の依頼に答えられる ---');
{
  // worker の postMessage と同じに、transfer の buffer を本当に渡す（渡した側は空になる）
  const got: RigReply[] = [];
  const h = createRigHandler({ png: sharpPng, post: (r, tr) => { got.push(structuredClone(r, { transfer: (tr ?? []) as ArrayBuffer[] })); } });
  const bar = (y0: number, y1: number): RGBAImage => { const d = new Uint8ClampedArray(20 * (y1 - y0) * 4).fill(255); return { data: d, width: 20, height: y1 - y0 }; };
  const j = T0.joints, x = Math.round(j.armUpperL.x) - 10, y0 = Math.round(j.armUpperL.y);
  // 替え絵の片方は、ひじより上だけ（半袖）。ひじから下は絵が無い
  const mk = (): RigCharacter => {
    let c = emptyCharacter({ ...T0, joints: { ...j, armLowerL: { x: j.armUpperL.x, y: y0 + 60 }, handL: { x: j.armUpperL.x, y: y0 + 120 } } }, '袖', T0.width, T0.height);
    c = addVariant(c, 'armUpperL', '長袖', bar(0, 120), x, y0);
    return addVariant(c, 'armUpperL', '半袖', bar(0, 20), x, y0);
  };
  for (let id = 1; id <= 2; id++) await h.handle({ id, type: 'split', character: mk(), template: T0 });
  const fin = got.filter((r) => r.type !== 'progress');
  check('split: 半分が空のバリエーションがあっても、2 回続けて返る', fin.length === 2 && fin.every((r) => r.type === 'character' && r.character.slots.armLowerL?.variants[1].image.data.length === 4), fin.map((r) => (r.type === 'error' ? `${r.code} ${r.message}` : r.type)).join(' / '));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
