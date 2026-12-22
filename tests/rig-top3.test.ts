// Run with: node --experimental-strip-types --no-warnings tests/rig-top3.test.ts
// アセメの上位 3 機能（docs/assetmaker/top3-contract.md）の試験: AI の描き足しの下ごしらえと差し替え・色違いのスキン・
// MP4／WebM の入れ物・動画の書き出しの流れ・AI サーバの共通の口（偽の fetch）。外の依存なしで動く。
import { AiJobError, featureStatus, runAiJob } from '../src/ai/job-client.ts';
import { aiFillCharacter, maskImage, mergePainted } from '../src/rig/ai-fill.ts';
import { addSkin, addVariant, emptyCharacter } from '../src/rig/character.ts';
import { fillHidden, planFill } from '../src/rig/fill.ts';
import { characterPalette, hueRecipes, makeColorSkins, recolorImage, rotateHue } from '../src/rig/recolor.ts';
import type { RGB } from '../src/rig/recolor.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type { PngCodec, RigCharacter } from '../src/rig/types.ts';
import { muxMp4 } from '../src/rig/export/mp4.ts';
import { muxWebm, vint } from '../src/rig/export/webm.ts';
import { even, prepareFrame, webCodecsVideo } from '../src/rig/export/video.ts';
import type { VideoFactory } from '../src/rig/export/video.ts';
import { runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import { fromHex, nextColorName, toHex } from '../src/rig/ui-recolor-model.ts';
import { checkKeys, exportKeyFrames, naturalSort, outCount, splitGrid } from '../src/rig/ui-keys-model.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const T = BUILTIN_TEMPLATES[0];
function solid(w: number, h: number, rgba: [number, number, number, number]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { data, width: w, height: h };
}
/** 胴（40×40・真ん中 16×16 が抜けている）と、その抜けを覆う手前の上腕。 */
function holeCharacter(): RigCharacter {
  let c = emptyCharacter(T, 'テスト', 200, 200);
  const body = solid(40, 40, [200, 100, 50, 255]);
  for (let y = 12; y < 28; y++) for (let x = 12; x < 28; x++) body.data[(y * 40 + x) * 4 + 3] = 0;
  c = addVariant(c, 'body', '基本', body, 50, 50);
  c = addVariant(c, 'armUpperL', '基本', solid(20, 20, [10, 200, 10, 255]), 60, 60);
  return c;
}

// ---- 1. 描き足しの下ごしらえ ----
{
  const c = holeCharacter();
  const plan = planFill(c, T);
  const old = fillHidden(c, T);
  const att = plan.character.slots.body.variants[0];
  check('planFill の絵は fillHidden と同じ（色を広げる所は変えていない）',
    old.filled === plan.filled && old.character.slots.body.variants[0].image.data.every((v, i) => v === att.image.data[i]));
  check('印は胴の 1 枚・大きさは絵と同じ', plan.items.length === 1 && plan.items[0].slotId === 'body'
    && plan.items[0].mask.length === att.image.width * att.image.height);
  const marked = plan.items[0].mask.reduce((n, v) => n + v, 0);
  // reach = 40 × 12% = 5 画素: 抜け 16×16 のうち、縁から 5 画素の帯（256 − 6×6 = 220）
  check('印は埋めた所だけ（抜けの縁から 5 画素の帯 = 220 画素）', marked === 220, String(marked));
  const original = c.slots.body.variants[0].image;
  let touched = false;
  plan.items[0].mask.forEach((v, i) => { if (v && original.data[i * 4 + 3] !== 0) touched = true; });
  check('印は元の絵の見えていた所に掛からない', !touched);
  const m = maskImage(Uint8Array.from([1, 0]), 2, 1);
  check('印の絵: 白 = 塗る・黒 = 触らない・不透明', m.data[0] === 255 && m.data[4] === 0 && m.data[3] === 255 && m.data[7] === 255);
  const base = solid(2, 1, [1, 2, 3, 77]);
  const painted = solid(2, 1, [9, 9, 9, 255]);
  const merged = mergePainted(base, painted, Uint8Array.from([0, 1]));
  check('差し替えは印の所の RGB だけ・アルファは元のまま', merged.data[0] === 1 && merged.data[4] === 9 && merged.data[7] === 77);
}

// 偽の PNG: 大きさ 8 バイト + 画素をそのまま
const fakePng: PngCodec = {
  async encode(img) {
    const out = new Uint8Array(8 + img.data.length);
    new DataView(out.buffer).setUint32(0, img.width); new DataView(out.buffer).setUint32(4, img.height);
    out.set(img.data, 8);
    return out;
  },
  async decode(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) };
  },
};

{
  const c = holeCharacter();
  const plan = planFill(c, T);
  const seen: number[] = [];
  const r = await aiFillCharacter(plan.character, plan.items, fakePng, async (image, mask) => {
    const im = await fakePng.decode(image);
    const mk = await fakePng.decode(mask);
    seen.push(im.width * im.height === mk.width * mk.height ? 1 : 0);
    // 偽の AI: 印の所を青にする
    const out = new Uint8ClampedArray(im.data);
    for (let i = 0; i < mk.data.length; i += 4) if (mk.data[i] === 255) { out[i] = 0; out[i + 1] = 0; out[i + 2] = 255; out[i + 3] = 255; }
    return fakePng.encode({ data: out, width: im.width, height: im.height });
  });
  const before = plan.character.slots.body.variants[0];
  const after = r.character.slots.body.variants[0];
  let insideBlue = true, outsideSame = true;
  plan.items[0].mask.forEach((v, i) => {
    const o = i * 4;
    if (v) { if (!(after.image.data[o + 2] === 255 && after.image.data[o] === 0)) insideBlue = false; if (after.image.data[o + 3] !== before.image.data[o + 3]) insideBlue = false; }
    else if (after.image.data[o] !== before.image.data[o] || after.image.data[o + 3] !== before.image.data[o + 3]) outsideSame = false;
  });
  check('AI の描き足し: 1 枚送った・印の所だけ塗り替わる', r.painted === 1 && seen.length === 1 && insideBlue && outsideSame);
  check('AI の描き足し: 絵の id と位置は同じ・ほかのスロットはそのまま', after.id === before.id && after.x === before.x
    && r.character.slots.armUpperL === plan.character.slots.armUpperL);
  const ctl = new AbortController();
  ctl.abort();
  const none = await aiFillCharacter(plan.character, plan.items, fakePng, async () => { throw new Error('呼ばれない'); }, { signal: ctl.signal });
  check('中止してあれば送らない', none.painted === 0 && none.character === plan.character);
}

// ---- 2. 色違いのスキン ----
{
  let c = emptyCharacter(T, '色', 100, 100);
  const hair = solid(10, 10, [220, 40, 40, 255]);           // 赤い髪
  for (let i = 0; i < 20; i++) hair.data.set([20, 20, 20, 255], i * 4);   // 線（黒）
  c = addVariant(c, 'hairFront', '基本', hair, 0, 0);
  c = addVariant(c, 'body', '基本', solid(10, 10, [40, 80, 220, 255]), 20, 20);   // 青い服
  const pal = characterPalette(c, 8);
  check('主な色: 赤・青・黒が出る・多い順', pal.length === 3 && pal[0].share >= pal[1].share && pal[1].share >= pal[2].share, JSON.stringify(pal));
  check('主な色: 何度やっても同じ', JSON.stringify(characterPalette(c, 8)) === JSON.stringify(pal));
  const sources = pal.map((p) => p.rgb);
  const red = sources.findIndex((s) => s[0] > 150);
  const targets: (RGB | null)[] = sources.map((_, i) => (i === red ? [40, 200, 60] : null));
  const r = recolorImage(hair, { sources, targets });
  const px = (img: RGBAImage, i: number) => Array.from(img.data.slice(i * 4, i * 4 + 4));
  check('塗り替え: 赤は緑へ・線の黒は変わらない', px(r.image, 50)[1] > 150 && px(r.image, 50)[0] < 100 && px(r.image, 0).join() === '20,20,20,255');
  const same = recolorImage(solid(4, 4, [40, 80, 220, 255]), { sources, targets });
  check('塗り替え: 変える色が無い絵は同じ物を返す', same.changed === 0 && same.image.data.length === 64);
  const made = makeColorSkins(c, [{ name: '緑髪', sources, targets }]);
  const hf = made.character.slots.hairFront;
  check('スキン: 1 個できる・髪にだけバリエーションが足される', made.skins === 1 && made.variants === 1 && hf.variants.length === 2
    && made.character.slots.body.variants.length === 1);
  check('スキン: 元の見た目（active）は変えない', hf.active === 0);
  const sk = made.character.skins[0];
  check('スキン: 選ぶ絵は塗り替えた物・名前', sk.name === '緑髪' && sk.pick.hairFront === hf.variants[1].id && sk.pick.body === c.slots.body.variants[0].id);
  check('スキン: 絵の名前は「元の名前 スキン名」', hf.variants[1].name === '基本 緑髪');
  const hr = hueRecipes(sources, sources.map((_, i) => i === red), 3, '色相');
  check('色相を回す: 3 個・変える色だけ回る', hr.length === 3 && hr.every((x, k) => x.name === `色相 ${k + 1}` && x.targets.filter(Boolean).length === 1));
  const rot = rotateHue([220, 40, 40], 120);
  check('色相を回す: 120 度で赤が別の色になる', Math.abs(rot[0] - 220) > 60);
  const many = makeColorSkins(addSkin(c, 'x'), hr);
  check('色相を回す: 3 個のスキンが足される', many.skins === 3 && many.character.skins.length === 4);
  const noColor = makeColorSkins(c, [{ name: '無', sources, targets: sources.map(() => null) }]);
  check('変える色が無ければスキンを作らず知らせる', noColor.skins === 0 && noColor.notes.length === 1 && noColor.character === c);
  check('色の文字列', toHex([255, 0, 16]) === '#ff0010' && JSON.stringify(fromHex('#FF0010')) === '[255,0,16]' && fromHex('zz') === null
    && nextColorName(['色違い 1', '色違い 3']) === '色違い 2');
}

// ---- 3. 入れ物（MP4・WebM）----
function boxes(b: Uint8Array, from = 0, to = b.length): { type: string; at: number; size: number }[] {
  const out = [];
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = from; at < to;) {
    const size = v.getUint32(at);
    out.push({ type: String.fromCharCode(...b.slice(at + 4, at + 8)), at, size });
    if (size < 8) break;
    at += size;
  }
  return out;
}
function find(b: Uint8Array, path: string[]): { at: number; size: number } | null {
  let from = 0, to = b.length;
  let hit: { at: number; size: number } | null = null;
  for (const p of path) {
    const skip = p === 'stsd' ? 0 : 0;
    hit = boxes(b, from, to).find((x) => x.type === p) ?? null;
    if (!hit) return null;
    from = hit.at + 8 + skip; to = hit.at + hit.size;
  }
  return hit;
}
{
  const chunks = [
    { data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x88]), key: true },
    { data: Uint8Array.from([0, 0, 0, 1, 0x41]), key: false },
    { data: Uint8Array.from([0, 0, 0, 1, 0x41, 7]), key: false },
  ];
  const mp4 = muxMp4({ width: 64, height: 48, fps: 12, avcC: Uint8Array.from([1, 0x64, 0, 0x1f, 0xff]), chunks });
  const top = boxes(mp4);
  check('MP4: ftyp・moov・mdat の順で、大きさが全体に一致', top.map((x) => x.type).join() === 'ftyp,moov,mdat'
    && top.reduce((n, x) => n + x.size, 0) === mp4.length);
  const v = new DataView(mp4.buffer);
  const stco = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stco'])!;
  const off = v.getUint32(stco.at + 16);
  const mdat = top[2];
  check('MP4: stco はコマの頭（mdat の中身の先頭）', off === mdat.at + 8 && mp4[off + 4] === 0x65);
  const stsz = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsz'])!;
  check('MP4: stsz はコマ 3 つの大きさ', v.getUint32(stsz.at + 16) === 3 && v.getUint32(stsz.at + 20) === 6 && v.getUint32(stsz.at + 28) === 6);
  const stss = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stss'])!;
  check('MP4: キーフレームは 1 番だけ', v.getUint32(stss.at + 12) === 1 && v.getUint32(stss.at + 16) === 1);
  const mdhd = find(mp4, ['moov', 'trak', 'mdia', 'mdhd'])!;
  check('MP4: 時間の目盛り = 12000・長さ = 3000（0.25 秒）', v.getUint32(mdhd.at + 20) === 12000 && v.getUint32(mdhd.at + 24) === 3000);
  const tkhd = find(mp4, ['moov', 'trak', 'tkhd'])!;
  check('MP4: 幅と高さ', v.getUint32(tkhd.at + tkhd.size - 8) === 64 << 16 && v.getUint32(tkhd.at + tkhd.size - 4) === 48 << 16);
  let threw = false;
  try { muxMp4({ width: 2, height: 2, fps: 12, avcC: new Uint8Array(1), chunks: [{ data: new Uint8Array(1), key: false }] }); } catch { threw = true; }
  check('MP4: 最初がキーフレームでなければ断る', threw);
}
{
  check('vint: 1 バイト・2 バイト・全部 1 は使わない', vint(5).join() === '133' && vint(127).join() === '64,127' && vint(200).join() === '64,200');
  const chunks = [
    { data: Uint8Array.from([1, 2, 3]), key: true, alpha: Uint8Array.from([9]) },
    { data: Uint8Array.from([4]), key: false, alpha: Uint8Array.from([8]) },
  ];
  const wm = muxWebm({ width: 30, height: 20, fps: 12, codec: 'V_VP9', alpha: true, chunks });
  const has = (seq: number[]) => { outer: for (let i = 0; i + seq.length <= wm.length; i++) { for (let k = 0; k < seq.length; k++) if (wm[i + k] !== seq[k]) continue outer; return true; } return false; };
  check('WebM: EBML の頭と webm', wm[0] === 0x1a && wm[1] === 0x45 && wm[2] === 0xdf && wm[3] === 0xa3 && has([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
  check('WebM: VP9・AlphaMode = 1・BlockAdditions に透明', has([0x86, 0x85, 0x56, 0x5f, 0x56, 0x50, 0x39]) && has([0x53, 0xc0, 0x81, 0x01]) && has([0x75, 0xa1]) && has([0xee, 0x81, 0x01]));
  const opaque = muxWebm({ width: 30, height: 20, fps: 12, codec: 'V_VP8', alpha: false, chunks: chunks.map((c) => ({ data: c.data, key: c.key })) });
  const hasO = (seq: number[]) => { outer: for (let i = 0; i + seq.length <= opaque.length; i++) { for (let k = 0; k < seq.length; k++) if (opaque[i + k] !== seq[k]) continue outer; return true; } return false; };
  check('WebM（不透明）: SimpleBlock・キーの印・AlphaMode なし', hasO([0xa3, 0x87, 0x81, 0x00, 0x00, 0x80, 1, 2, 3]) && !hasO([0x53, 0xc0]));
}
{
  check('偶数にそろえる', even(5) === 6 && even(6) === 6);
  const img = solid(1, 1, [255, 0, 0, 128]);
  const a = prepareFrame(img, 2, 2, false, [0, 0, 255]);
  check('動画のコマ: 地の色に重ねる・広げた所は地の色', a[0] === 128 && a[2] === 127 && a[3] === 255 && a[4] === 0 && a[6] === 255);
  const b = prepareFrame(img, 2, 2, true, [0, 0, 255]);
  check('動画のコマ（透明を残す）: アルファはそのまま・広げた所は透明', b[3] === 128 && b[7] === 0);
}

// ---- 動画の書き出しの流れ（偽のエンジン・偽の作り手）----
{
  const engine: ExportEngine = {
    bake: () => [{ bones: {}, slots: {} }, { bones: {}, slots: {} }, { bones: {}, slots: {} }],
    solve: () => ({ bones: {}, items: [] }),
    itemsBounds: () => ({ x: 0, y: 0, w: 5, h: 3 }),
    render: (_i, r) => solid(r.w, r.h, [1, 2, 3, 255]),
    applySkin: (c) => c,
  };
  const c = emptyCharacter(T, '動画', 10, 10);
  const anim = { version: 1 as const, id: 'idle', name: '待機', family: 'humanoid' as const, views: ['front' as const], duration: 0.25, loop: true, tracks: [], builtin: true };
  const seen: { opts: unknown; n: number }[] = [];
  const factory: VideoFactory = async (o) => {
    const rec = { opts: o, n: 0 };
    seen.push(rec);
    return { async add() { rec.n++; }, async finish() { return { data: Uint8Array.from([7]), notes: ['透明は塗りました'] }; }, close() {} };
  };
  const notes: string[] = [];
  const job = { ...RIG_EXPORT_DEFAULT, kind: 'webm' as const, animIds: ['idle'], padding: 0 };
  const files = await runExport(job, c, T, [anim], engine, fakePng, { video: factory, onNote: (t) => notes.push(t) });
  const o = seen[0]?.opts as { format: string; width: number; height: number; alpha: boolean } | undefined;
  check('動画の書き出し: 1 ファイル（.webm）・3 コマ送る', files.length === 1 && files[0].name.endsWith('.webm') && seen[0]?.n === 3);
  check('動画の書き出し: 大きさ・透明・知らせ', !!o && o.format === 'webm' && o.width === 5 && o.height === 3 && o.alpha === true && notes[0] === '透明は塗りました');
  let code = '';
  try { await runExport({ ...job, kind: 'mp4' }, c, T, [anim], engine, fakePng); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('動画の書き出し: 作り手が無ければ unsupported', code === 'unsupported');
}

// ---- 手描きのコマ（中割り）----
{
  check('自然な並び: key2 < key10', naturalSort([{ name: 'key10.png' }, { name: 'key2.png' }, { name: 'key1.png' }]).map((f) => f.name).join() === 'key1.png,key2.png,key10.png');
  check('できるコマの数', outCount(4, 3) === 13 && outCount(2, 0) === 2);
  check('キーの検査: 1 枚・大きさ違い・同じ大きさ', checkKeys([solid(2, 2, [0, 0, 0, 255])]) !== null
    && checkKeys([solid(2, 2, [0, 0, 0, 255]), solid(3, 2, [0, 0, 0, 255])]) !== null
    && checkKeys([solid(2, 2, [0, 0, 0, 255]), solid(2, 2, [0, 0, 0, 255])]) === null);
  // 3 列 × 2 行の格子にコマ 5 つ（最後の 1 枠は空）
  const w = 2, h = 1, cols = 3;
  const sheet: RGBAImage = { data: new Uint8ClampedArray(w * cols * h * 2 * 4), width: w * cols, height: h * 2 };
  for (let k = 0; k < 5; k++) {
    const ox = (k % cols) * w, oy = Math.floor(k / cols) * h;
    for (let x = 0; x < w; x++) sheet.data.set([k * 10, x, 0, 255], ((oy * sheet.width) + ox + x) * 4);
  }
  const parts = splitGrid(sheet, 5, w, h, cols);
  check('格子を切る: 5 コマ・並び・1 コマの中身', parts.length === 5 && parts.every((p, k) => p.data[0] === k * 10 && p.data[5] === 1 && p.width === 2));
  let threw = false;
  try { splitGrid(sheet, 5, 3, 1, 3); } catch { threw = true; }
  check('格子を切る: 大きさが合わなければ断る', threw);
  const fr = [solid(3, 3, [255, 0, 0, 255]), solid(3, 3, [0, 255, 0, 128])];
  const gif = await exportKeyFrames(fr, { kind: 'gif', fps: 12, loop: true, name: 'run', png: fakePng });
  check('書き出し: GIF 1 枚', gif.files.length === 1 && gif.files[0].name === 'run.gif' && gif.files[0].data[0] === 0x47);
  const zip = await exportKeyFrames(fr, { kind: 'frames', fps: 12, loop: true, name: 'run', png: fakePng });
  check('書き出し: 連番は ZIP 1 つ', zip.files.length === 1 && zip.files[0].name === 'run-frames.zip' && zip.files[0].data[0] === 0x50);
  let opts: { alpha?: boolean; format?: string } = {};
  const fakeVideo: VideoFactory = async (o) => { opts = o; return { async add() {}, async finish() { return { data: Uint8Array.from([1]), notes: [] }; }, close() {} }; };
  const mp4 = await exportKeyFrames(fr, { kind: 'mp4', fps: 12, loop: true, name: 'run', png: fakePng, video: fakeVideo });
  check('書き出し: MP4・透明がある絵は知らせる', mp4.files[0].name === 'run.mp4' && opts.format === 'mp4' && opts.alpha === true && mp4.notes.length === 1);
}

// ---- AI サーバの共通の口（偽の fetch）----
function fakeFetch(script: (url: string, init?: RequestInit) => Response | Promise<Response>): { f: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return script(url, init);
  }) as typeof fetch;
  return { f, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
{
  let polls = 0;
  const { f, calls } = fakeFetch((url) => {
    if (url.endsWith('/api/inpaint')) return json({ job_id: 'abcdef0123', state: 'queued' }, 202);
    if (url.includes('/api/jobs/abcdef0123?wait')) return json({ state: ++polls < 2 ? 'running' : 'done', stage: 'processing', progress: 0.5 });
    if (url.endsWith('/api/jobs/abcdef0123/result')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'x-assetmaker-info': '{"engine":"lama","ms":5}' } });
    return json({ error: { code: 'not_found', message: 'x' } }, 404);
  });
  const progress: string[] = [];
  const r = await runAiJob('/api/inpaint', new FormData(), { baseUrl: 'http://127.0.0.1:5181', fetch: f, waitSeconds: 0, onProgress: (t) => progress.push(t) });
  check('AI の口: POST → 待つ → 結果・情報のヘッダ', (await r.blob.arrayBuffer()).byteLength === 3 && r.info.engine === 'lama' && calls[0] === 'POST http://127.0.0.1:5181/api/inpaint' && progress.includes('処理中'));
}
{
  const { f } = fakeFetch(() => json({ error: { code: 'model_missing', message: 'モデルが無い' } }, 503));
  let e: unknown = null;
  try { await runAiJob('/api/inpaint', new FormData(), { baseUrl: 'http://127.0.0.1:5181', fetch: f }); } catch (x) { e = x; }
  check('AI の口: model_missing はそのままの code', e instanceof AiJobError && e.code === 'model_missing');
  e = null;
  try { await runAiJob('/api/inpaint', new FormData(), { baseUrl: 'http://example.com:5181', fetch: f }); } catch (x) { e = x; }
  check('AI の口: 自分の PC 以外へは送らない', e instanceof AiJobError && e.code === 'ai_unavailable');
}
{
  const { f, calls } = fakeFetch((url) => {
    if (url.endsWith('/api/interpolate')) return json({ job_id: 'abcdef0124', state: 'queued' }, 202);
    if (url.includes('?wait')) return json({ state: 'error', error: { code: 'engine_failed', message: '止まった' } });
    return json({}, 200);
  });
  let e: unknown = null;
  try { await runAiJob('/api/interpolate', new FormData(), { baseUrl: 'http://127.0.0.1:5181', fetch: f, waitSeconds: 0 }); } catch (x) { e = x; }
  check('AI の口: job の失敗は engine_failed・DELETE は送らない（サーバが終えた）', e instanceof AiJobError && e.code === 'engine_failed'
    && e.message === '止まった' && !calls.some((c) => c.startsWith('DELETE')));
}
{
  const { f } = fakeFetch(() => json({ inpaint: { available: false, reason: 'model_missing' } }));
  const s = await featureStatus('http://127.0.0.1:5181', 'inpaint', { fetch: f });
  const old = await featureStatus('http://127.0.0.1:5181', 'interpolate', { fetch: f });
  const down = await featureStatus('http://127.0.0.1:5181', 'inpaint', { fetch: (async () => { throw new TypeError('x'); }) as typeof fetch });
  check('health の読み: 理由・古いサーバ・届かない', s.reason === 'model_missing' && old.reason === 'old_server' && down.reason === 'unreachable');
}

// ---- 動画: 符号化器が最後に止まったら、本当の理由を出す ----
{
  const g = globalThis as Record<string, unknown>;
  const old = { e: g.VideoEncoder, f: g.VideoFrame };
  class FakeEncoder {
    static async isConfigSupported() { return { supported: true }; }
    state = 'configured'; encodeQueueSize = 0;
    init: { error(e: Error): void };
    constructor(init: { error(e: Error): void }) { this.init = init; }
    configure() { /* なし */ }
    encode() { /* なし */ }
    async flush() {
      if (lateError) { this.state = 'closed'; this.init.error(new Error('GPU の符号化器が止まりました')); }
      if (this.state === 'closed') throw new Error("Cannot call 'flush' on a closed codec");
    }
    close() { if (this.state === 'closed') throw new Error("Cannot call 'close' on a closed codec"); this.state = 'closed'; }
  }
  let lateError = false;
  let made: FakeEncoder | null = null;
  g.VideoEncoder = class extends FakeEncoder { constructor(i: { error(e: Error): void }) { super(i); made = this; } };
  g.VideoFrame = class { close() { /* なし */ } };
  const reason = async (late: boolean): Promise<string> => {
    lateError = late;
    const sink = await webCodecsVideo({ format: 'webm', fps: 12, width: 8, height: 8, alpha: false, background: [255, 255, 255] });
    await sink.add(solid(8, 8, [1, 2, 3, 255]));
    if (!late) { made!.state = 'closed'; made!.init.error(new Error('GPU の符号化器が止まりました')); }
    try { await sink.finish(); return ''; } catch (e) { return (e as Error).message; }
  };
  const r1 = await reason(false), r2 = await reason(true);
  g.VideoEncoder = old.e; g.VideoFrame = old.f;
  check('動画: 最後のコマの後・flush の間に符号化器が止まったら、その理由のまま失敗する', r1 === 'GPU の符号化器が止まりました' && r2 === r1, `${r1} / ${r2}`);
}

console.log(failures === 0 ? `\nALL PASS  ${passes} 件 PASS・0 件 FAIL` : `\n${failures} 件 FAIL・${passes} 件 PASS`);
if (failures) process.exit(1);
