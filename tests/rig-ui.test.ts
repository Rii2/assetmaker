// Run with: node --experimental-strip-types --no-warnings tests/rig-ui.test.ts
// WORKER: handler（createRigHandler）を Node で・ブラウザ用 PNG の自前の符号化と復号（png-browser.ts）を sharp と突き合わせる。
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { addCustomSlot, addVariant, emptyCharacter } from '../src/rig/character.ts';
import { createRigHandler } from '../src/rig/handler.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { decodePng, encodePng, browserPng, streamDeflate, streamInflate, unfilter } from '../src/rig/png-browser.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { HUMANOID_SLOTS, RIG_EXPORT_DEFAULT, RigError } from '../src/rig/types.ts';
import type { PngCodec, RigCharacter, RigExportJob, RigReply, RigRequest, RigSource, RigTemplate } from '../src/rig/types.ts';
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
  check('中身が壊れた PNG は bad_file か読めても落ちない', e5 instanceof RigError ? e5.code === 'bad_file' : true);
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

console.log('--- メモリ: 長辺 4096・パーツ 40 枚・書き出し 3 回 ---');
{
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as (() => void) | undefined;
  const mem = () => { gc?.(); gc?.(); const u = process.memoryUsage(); return { heap: u.heapUsed / 1048576, ext: (u.arrayBuffers) / 1048576, rss: u.rss / 1048576 }; };
  const W = 4096, H = 2560;
  const T = { ...T0, width: W, height: H, joints: Object.fromEntries(Object.entries(T0.joints).map(([k, v]) => [k, { x: (v.x / T0.width) * W, y: (v.y / T0.height) * H }])) } as RigTemplate;
  let big = emptyCharacter(T, '大', W, H);
  const slotIds: string[] = HUMANOID_SLOTS.map((s) => s.id);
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

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
