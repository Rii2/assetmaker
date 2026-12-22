// Run with: node --experimental-strip-types --no-warnings tests/parts.test.ts
// Phase 6「パーツ分け」の処理の本体（src/parts/*）の試験。出力 PNG は TEST_OUT（無ければ tests/out/parts/）へ。
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPsd } from 'ag-psd';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import type { Mask } from '../src/cutout/types.ts';
import { autoSegment, installModel, listModels, openSession, predict } from '../src/parts/client.ts';
import { buildManifest, buildPartsPsd, cutPart, exportParts, manifestCsv, partFileBase } from '../src/parts/export.ts';
import { createPartsHandler } from '../src/parts/handler.ts';
import { createHistory } from '../src/parts/history.ts';
import { clipMask, combine, cropMask, EMPTY_MASK, expandMask, maskArea, maskBytes, tighten } from '../src/parts/mask.ts';
import { renderOverlay } from '../src/parts/overlay.ts';
import { autoCandidates, backgroundMask, dropBackgroundCandidates, floodSelect, labelsToCandidates, lassoSelect, lineMask } from '../src/parts/select.ts';
import {
  addPart, applySelection, brushPart, createState, movePart, partInfo, removePart, restMask, snapshot, subtractAbove, updatePart,
} from '../src/parts/state.ts';
import {
  AUTO_DEFAULT, PART_COLORS, PARTS_EXPORT_DEFAULT, PARTS_MAX, PartsError, REGION_DEFAULT,
  type PartMask, type PartsReply, type PartsRequest, type PartsState,
} from '../src/parts/types.ts';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/parts/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(resolve(OUT, name));
}
async function loadPng(path: string): Promise<RGBAImage> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}
async function encodePng(img: RGBAImage): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toBuffer());
}
const ms = (f: () => void): number => { const t = performance.now(); f(); return performance.now() - t; };

// ---------------------------------------------------------------- 道具
function make(w: number, h: number, f: (x: number, y: number) => number[]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
}
const alphaOf = (img: RGBAImage): Uint8Array => { const a = new Uint8Array(img.width * img.height); for (let i = 0; i < a.length; i++) a[i] = img.data[i * 4 + 3]; return a; };
const rect = (x: number, y: number, w: number, h: number, v = 255): PartMask => ({ x, y, width: w, height: h, data: new Uint8Array(w * h).fill(v) });
const at = (pm: PartMask, x: number, y: number): number => (x < pm.x || y < pm.y || x >= pm.x + pm.width || y >= pm.y + pm.height ? 0 : pm.data[(y - pm.y) * pm.width + (x - pm.x)]);
const count = (pm: PartMask, thr = 128): number => { let n = 0; for (const v of pm.data) if (v >= thr) n++; return n; };
const px = (img: RGBAImage, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]; };
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const rejects = async (f: () => Promise<unknown>): Promise<unknown> => { try { await f(); return null; } catch (e) { return e; } };

const SKIN = [240, 200, 170], SHADOW = [226, 186, 156], HAIR = [120, 70, 30], BLUE = [40, 80, 200], BLACK = [10, 10, 10], WHITE = [255, 255, 255];
const BG = [0, 0, 0, 0];

/**
 * 平らな色の面 + 黒い主線の合成のキャラクター（300×300・背景は透明）。
 * 体（青い四角）・頭（肌色の円）・髪（頭の上の茶色）・頬の影（肌に近い色・線なし）・目（黒い円・白い点）。主線は 3 画素。
 */
function toon(): RGBAImage {
  return make(300, 300, (x, y) => {
    const dh = Math.hypot(x - 150, y - 100);
    const inBody = x >= 80 && x < 220 && y >= 150 && y < 290;
    const bodyLine = inBody && (x < 83 || x >= 217 || y < 153 || y >= 287);
    const inHead = dh < 60;
    const headLine = dh >= 57 && dh < 60;
    const hairLine = inHead && y >= 68 && y < 71;
    // 頭と体の間: 頭の線が上に載る
    if (inHead) {
      if (headLine || hairLine) return [...BLACK, 255];
      if (Math.hypot(x - 125, y - 100) < 12) return [...BLACK, 255]; // 目
      if (Math.hypot(x - 175, y - 100) < 12) return [...BLACK, 255];
      if (Math.hypot(x - 122, y - 97) < 2) return [...WHITE, 255];
      if (y < 68) return [...HAIR, 255];
      if (Math.hypot(x - 170, y - 118) < 22) return [...SHADOW, 255];
      return [...SKIN, 255];
    }
    if (inBody) return bodyLine ? [...BLACK, 255] : [...BLUE, 255];
    return BG;
  });
}

// ================================================================== マスク
{
  const full: Mask = { data: new Uint8Array(10 * 8), width: 10, height: 8 };
  for (let y = 2; y <= 4; y++) for (let x = 3; x <= 6; x++) full.data[y * 10 + x] = 200;
  const pm = cropMask(full);
  check('cropMask: 0 でない画素の外接矩形', pm.x === 3 && pm.y === 2 && pm.width === 4 && pm.height === 3 && pm.data.every((v) => v === 200));
  check('cropMask: 入力は書き換えない・複製', full.data[2 * 10 + 3] === 200 && pm.data.buffer !== full.data.buffer);
  const back = expandMask(pm, 10, 8);
  check('expandMask: 元に戻る', sameBytes(back.data, full.data) && back.width === 10 && back.height === 8);
  check('cropMask: 全部 0 なら EMPTY_MASK', cropMask({ data: new Uint8Array(12), width: 4, height: 3 }).width === 0);
  check('cropMask: 0×0 でも落ちない', cropMask({ data: new Uint8Array(0), width: 0, height: 0 }).width === 0);
  const clipped = expandMask(rect(-2, -2, 4, 4), 3, 3);
  check('expandMask: 絵の外へはみ出した分は捨てる', clipped.data.length === 9 && clipped.data[0] === 255 && clipped.data[1] === 255 && clipped.data[3] === 255 && clipped.data[4] === 255 && clipped.data[2] === 0 && clipped.data[8] === 0);
  check('expandMask: EMPTY_MASK は全部 0', expandMask(EMPTY_MASK, 4, 4).data.every((v) => v === 0));

  const a = rect(0, 0, 4, 4, 100), b = rect(2, 2, 4, 4, 200);
  const aSnap = new Uint8Array(a.data), bSnap = new Uint8Array(b.data);
  const add = combine(a, b, 'add');
  check('combine add: max・外接矩形は 2 つを合わせた範囲', add.x === 0 && add.y === 0 && add.width === 6 && add.height === 6 && at(add, 1, 1) === 100 && at(add, 3, 3) === 200 && at(add, 5, 5) === 200 && at(add, 5, 0) === 0);
  const sub = combine(a, b, 'subtract');
  check('combine subtract: min(a, 255 − b)', at(sub, 1, 1) === 100 && at(sub, 3, 3) === 55 && at(sub, 3, 1) === 100);
  const rep = combine(a, b, 'replace');
  check('combine replace: b', rep.x === 2 && rep.width === 4 && at(rep, 3, 3) === 200 && at(rep, 0, 0) === 0);
  check('combine: 入力は書き換えない', sameBytes(a.data, aSnap) && sameBytes(b.data, bSnap));
  const full255 = combine(rect(0, 0, 4, 4), rect(0, 0, 4, 4), 'subtract');
  check('combine subtract: 全部抜くと EMPTY_MASK', full255.width === 0);
  const sub2 = combine(rect(0, 0, 4, 4), rect(2, 0, 4, 4), 'subtract');
  check('combine subtract: 結果は切り直す', sub2.x === 0 && sub2.width === 2 && sub2.height === 4);
  check('combine subtract: 重ならなければそのまま（同じ物）', combine(a, rect(50, 50, 2, 2), 'subtract') === a);
  check('combine add: 空との足し算', combine(EMPTY_MASK, b, 'add') === b && combine(a, EMPTY_MASK, 'add') === a);
  // 全面の一時配列を作らない: 遠く離れた小さな 2 つ（外接矩形は広い）でも、結果は合わせた範囲だけ
  const far = combine(rect(0, 0, 2, 2), rect(30000, 30000, 2, 2), 'subtract');
  check('combine subtract: 遠い物の引き算は a の範囲だけで返る', far.width === 2 && far.height === 2);

  const alpha = new Uint8Array(6 * 6).fill(255);
  for (let x = 0; x < 6; x++) alpha[x] = 0;
  check('maskArea: ≥ 128 かつ alpha > 0', maskArea(rect(0, 0, 4, 4), alpha, 6) === 12);
  check('maskArea: 128 未満は数えない', maskArea(rect(0, 0, 4, 4, 127), alpha, 6) === 0);
  check('maskArea: 絵の外は数えない・空は 0', maskArea(rect(4, 4, 6, 6), alpha, 6) === 4 && maskArea(EMPTY_MASK, alpha, 6) === 0);
  check('maskBytes', maskBytes(rect(0, 0, 3, 5)) === 15 && maskBytes(EMPTY_MASK) === 0);
}

// ================================================================== 状態
{
  let s = createState(100, 80);
  check('createState', s.width === 100 && s.height === 80 && s.parts.length === 0 && s.nextId === 1);
  const s0 = s;
  const r1 = addPart(s, { kind: 'eye' });
  s = r1.state;
  check('addPart: 名前は種類の title・id は p1・色は PART_COLORS[0]', s.parts[0].name === '目' && r1.id === 'p1' && s.parts[0].color === PART_COLORS[0] && s.parts[0].visible && s.parts[0].mask.width === 0);
  check('addPart: 元の状態は変わらない', s0.parts.length === 0 && s0.nextId === 1);
  s = addPart(s, { kind: 'eye' }).state;
  s = addPart(s, { kind: 'eye' }).state;
  check('addPart: 同じ名前は「目 2」「目 3」・先頭が一番手前', s.parts.map((p) => p.name).join(',') === '目 3,目 2,目' && s.parts[0].id === 'p3');
  check('addPart: 名前を渡す・前後の空白を除く・40 字で切る', addPart(createState(1, 1), { kind: 'custom', name: '  ' + 'あ'.repeat(50) + ' ' }).state.parts[0].name === 'あ'.repeat(40));
  check('addPart: 空の名前は title', addPart(createState(1, 1), { kind: 'hair', name: '   ' }).state.parts[0].name === '髪');
  let big = createState(10, 10);
  for (let i = 0; i < PARTS_MAX; i++) big = addPart(big, { kind: 'custom' }).state;
  check('addPart: 色は 10 色で回る', big.parts[PARTS_MAX - 1].color === PART_COLORS[0] && big.parts[PARTS_MAX - 11].color === PART_COLORS[0] && big.parts[PARTS_MAX - 2].color === PART_COLORS[1]);
  const over = (() => { try { addPart(big, { kind: 'custom' }); return null; } catch (e) { return e; } })();
  check('addPart: PARTS_MAX を超えたら too_many', over instanceof PartsError && over.code === 'too_many');

  const ids = s.parts.map((p) => p.id);
  const keep = s.parts[1];
  s = updatePart(s, ids[0], { name: '  右目  ', visible: false });
  check('updatePart: 名前・表示', s.parts[0].name === '右目' && !s.parts[0].visible && s.parts[1] === keep);
  check('updatePart: 空の名前は変えない', updatePart(s, ids[0], { name: ' ' }).parts[0].name === '右目');
  check('updatePart: 変えるものが無ければ同じ状態', updatePart(s, ids[0], { name: '右目' }) === s);
  check('updatePart: 種類', updatePart(s, ids[0], { kind: 'mouth' }).parts[0].kind === 'mouth');
  check('updatePart: 無い id は状態をそのまま返す', updatePart(s, 'zzz', { name: 'x' }) === s && removePart(s, 'zzz') === s && movePart(s, 'zzz', 0) === s);
  s = movePart(s, ids[0], 2);
  check('movePart', s.parts[2].id === ids[0] && s.parts[0].id === ids[1]);
  check('movePart: 範囲に収める', movePart(s, ids[0], 99).parts[2].id === ids[0] && movePart(s, ids[0], -5).parts[0].id === ids[0]);
  s = removePart(s, ids[1]);
  check('removePart: 消す・nextId は戻さない', s.parts.length === 2 && s.nextId === 4);

  // 選択・ブラシ・手前を抜く
  const alpha = new Uint8Array(100 * 80).fill(255);
  for (let y = 0; y < 80; y++) for (let x = 60; x < 100; x++) alpha[y * 100 + x] = 0; // 右 40 列は透明
  let t = createState(100, 80);
  const a = addPart(t, { kind: 'body' }); t = a.state;
  const b = addPart(t, { kind: 'head' }); t = b.state;
  t = applySelection(t, a.id, rect(10, 10, 30, 30), 'replace');
  check('applySelection replace', t.parts[1].mask.x === 10 && t.parts[1].mask.width === 30);
  const t1 = t;
  t = applySelection(t, a.id, rect(30, 30, 30, 30), 'add');
  check('applySelection add・変えていないパーツは共有', t.parts[1].mask.width === 50 && t.parts[0] === t1.parts[0] && t1.parts[1].mask.width === 30);
  t = applySelection(t, a.id, rect(10, 10, 5, 5), 'subtract');
  check('applySelection subtract', at(t.parts[1].mask, 12, 12) === 0 && at(t.parts[1].mask, 20, 20) === 255);
  check('applySelection: 無い id は同じ状態', applySelection(t, 'q', rect(0, 0, 1, 1), 'add') === t);

  let u = createState(100, 80);
  const c = addPart(u, { kind: 'custom' }); u = c.state;
  u = brushPart(u, c.id, { mode: 'restore', radius: 6, hardness: 1, points: [20, 20] }, alpha);
  const m1 = u.parts[0].mask;
  check('brushPart restore: 足す（点 1 つ）', count(m1) > 80 && at(m1, 20, 20) === 255 && at(m1, 20, 40) === 0);
  u = brushPart(u, c.id, { mode: 'restore', radius: 6, hardness: 1, points: [50, 20, 70, 20] }, alpha);
  const m2 = u.parts[0].mask;
  check('brushPart restore: alpha > 0 の所まで（右の透明部分へは足さない）', at(m2, 55, 20) === 255 && at(m2, 62, 20) === 0 && at(m2, 69, 20) === 0 && at(m2, 20, 20) === 255, `x 範囲 ${m2.x}..${m2.x + m2.width}`);
  u = brushPart(u, c.id, { mode: 'erase', radius: 4, hardness: 1, points: [20, 20] }, alpha);
  check('brushPart erase: 消す', at(u.parts[0].mask, 20, 20) === 0 && at(u.parts[0].mask, 55, 20) === 255);
  check('brushPart: 無い id・空の erase は同じ状態', brushPart(u, 'zz', { mode: 'erase', radius: 3, hardness: 1, points: [1, 1] }, alpha) === u && brushPart(createState(10, 10), 'p1', { mode: 'erase', radius: 3, hardness: 1, points: [1, 1] }, new Uint8Array(100)) !== null);

  // 同じ筆を全面で適用した結果（cutout の applyStrokes）と窓の結果が一致する
  {
    const W = 120, H = 90;
    const al = new Uint8Array(W * H).fill(255);
    let v = createState(W, H);
    const p = addPart(v, { kind: 'custom', mask: rect(10, 10, 80, 60, 255) }); v = p.state;
    const stroke = { mode: 'erase' as const, radius: 9, hardness: 0.4, points: [30, 30, 60, 50, 80, 20] };
    v = brushPart(v, p.id, stroke, al);
    const { applyStrokes } = await import('../src/cutout/mask.ts');
    const ref = applyStrokes(expandMask(rect(10, 10, 80, 60, 255), W, H), [stroke]);
    check('brushPart: 全面で applyStrokes した結果と同じ', sameBytes(expandMask(v.parts[0].mask, W, H).data, ref.data));
  }

  // subtractAbove
  let w = createState(100, 80);
  const back = addPart(w, { kind: 'body', mask: rect(10, 10, 40, 40) }); w = back.state;
  const front = addPart(w, { kind: 'head', mask: rect(30, 30, 40, 40) }); w = front.state;
  w = updatePart(w, front.id, { visible: false });
  check('subtractAbove: 手前の非表示のパーツは「無い物」（抜かれない）', subtractAbove(w, back.id) === w);
  const w2 = subtractAbove(updatePart(w, front.id, { visible: true }), back.id);
  check('subtractAbove: 手前の表示中のパーツと重なる所を抜く', at(w2.parts[1].mask, 35, 35) === 0 && at(w2.parts[1].mask, 20, 20) === 255 && w2.parts[0].mask === w.parts[0].mask);
  check('subtractAbove: 一番手前は変わらない', subtractAbove(w, front.id) === w);
  // restMask・partInfo・snapshot
  const al2 = new Uint8Array(100 * 80).fill(0);
  for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) al2[(y + 5) * 100 + x + 5] = 255; // 被写体 60×60 = 3600
  const rest = restMask(w, al2);
  const covered = (() => { let n = 0; for (let y = 5; y < 65; y++) for (let x = 5; x < 65; x++) { const ib = x >= 10 && x < 50 && y >= 10 && y < 50, ih = x >= 30 && x < 70 && y >= 30 && y < 70; if (!ib && !ih) n++; } return n; })();
  check('restMask: 面積が数え直しと一致', maskArea(rest, al2, 100) === covered, `${maskArea(rest, al2, 100)} / ${covered}`);
  check('restMask: パーツが無ければ被写体の全部', maskArea(restMask(createState(100, 80), al2), al2, 100) === 3600);
  const info = partInfo(w.parts[1], al2, 100, 3600);
  check('partInfo: bbox・面積・割合', info.bbox?.x === 10 && info.area === 1600 && Math.abs(info.share - 1600 / 3600) < 1e-9 && info.name === '胴体');
  check('partInfo: 空のパーツは bbox null', partInfo(addPart(createState(5, 5), { kind: 'custom' }).state.parts[0], new Uint8Array(25), 5, 0).bbox === null);
  const snap = snapshot(w, al2, { canUndo: true, canRedo: false }, 'メモ');
  check('snapshot: parts・rest・undo・note', snap.parts.length === 2 && Math.abs(snap.rest - covered / 3600) < 1e-9 && snap.canUndo && !snap.canRedo && snap.note === 'メモ');
  check('snapshot: 被写体が無ければ rest 0', snapshot(createState(5, 5), new Uint8Array(25), { canUndo: false, canRedo: false }).rest === 0);
}

// ================================================================== 履歴
{
  let s = createState(10, 10);
  const h = createHistory(s);
  check('history: 初期は戻せない', !h.canUndo && !h.canRedo && h.state === s && h.undo() === null && h.redo() === null);
  const s1 = addPart(s, { kind: 'eye' }).state, s2 = addPart(s1, { kind: 'mouth' }).state;
  h.push(s1); h.push(s2);
  check('history: push', h.state === s2 && h.canUndo && !h.canRedo);
  check('history: undo', h.undo() === s1 && h.state === s1 && h.canRedo);
  check('history: redo', h.redo() === s2 && h.state === s2);
  h.undo();
  const s3 = addPart(s1, { kind: 'ear' }).state;
  h.push(s3);
  check('history: push で redo は捨てる', !h.canRedo && h.state === s3 && h.undo() === s1);
  h.clear(s);
  check('history: clear', h.state === s && !h.canUndo && !h.canRedo);
  const h2 = createHistory(s, { maxSteps: 3 });
  let cur = s;
  const list: PartsState[] = [];
  for (let i = 0; i < 6; i++) { cur = addPart(cur, { kind: 'custom' }).state; list.push(cur); h2.push(cur); }
  let steps = 0;
  while (h2.undo()) steps++;
  check('history: 段数の上限（maxSteps = 3 なら 3 回戻せる）', steps === 3 && h2.state === list[2]);
  // バイトの上限: 1 つ 100 バイトのパーツを 1 つずつ足していく（共有は数えない）
  const h3 = createHistory(createState(100, 100), { maxBytes: 350, maxSteps: 50 });
  let t = h3.state;
  for (let i = 0; i < 6; i++) { t = addPart(t, { kind: 'custom', mask: rect(0, 0, 10, 10) }).state; h3.push(t); }
  let n3 = 0;
  while (h3.undo()) n3++;
  check('history: バイトの上限で古い段が落ちる（今の段と 1 つ前は必ず残す）', n3 >= 1 && n3 < 6, `戻せた段 ${n3}`);
  const h4 = createHistory(createState(100, 100), { maxBytes: 1 });
  const g1 = addPart(h4.state, { kind: 'custom', mask: rect(0, 0, 50, 50) }).state;
  h4.push(g1);
  const g2 = addPart(g1, { kind: 'custom', mask: rect(0, 0, 50, 50) }).state;
  h4.push(g2);
  check('history: 上限が極端に小さくても今の段と 1 つ前は残る', h4.canUndo && h4.undo() === g1);
  // 共有は 1 回だけ数える: 同じ PartMask を共有する状態を並べても落ちない
  const shared = rect(0, 0, 100, 100);
  const base = addPart(createState(100, 100), { kind: 'custom', mask: shared }).state;
  const h5 = createHistory(base, { maxBytes: 12_000 });
  let cur5 = base;
  for (let i = 0; i < 8; i++) { cur5 = updatePart(cur5, 'p1', { name: 'n' + i }); h5.push(cur5); }
  let n5 = 0;
  while (h5.undo()) n5++;
  check('history: 共有しているマスクは重複して数えない（落ちない）', n5 === 8, `戻せた段 ${n5}`);
}

// ================================================================== 色の面・囲む・主線
const img = toon();
const alphaT = alphaOf(img);
const LM = lineMask(img);
{
  check('lineMask: 絵と同じ大きさ・黒い線の画素が立つ', LM.width === 300 && LM.height === 300 && LM.data[100 * 300 + 92] >= 128 && LM.data[69 * 300 + 150] >= 128 && LM.data[130 * 300 + 150] === 0, `頭の線 ${LM.data[100 * 300 + 92]}`);

  const SK = { x: 130, y: 135 }; // 肌（影の円の外・頭の左下）
  const noLines = floodSelect(img, SK.x, SK.y, { tolerance: 20, contiguous: true, includeLines: false });
  const withLines = floodSelect(img, SK.x, SK.y, { tolerance: 20, contiguous: true, includeLines: true }, LM);
  check('floodSelect: 肌の面（影も含む・目の中・髪は含まない）', at(noLines, SK.x, SK.y) === 255 && at(noLines, 170, 118) === 255 && at(noLines, 125, 100) === 0 && at(noLines, 150, 55) === 0, `面積 ${count(noLines)}`);
  check('floodSelect: includeLines=false は線の画素を含まない', at(noLines, 150, 69) === 0 && at(noLines, 92, 100) === 0);
  check('floodSelect: 線を含める（面積が増える・髪との間の線・頭の外周の線）', count(withLines) > count(noLines) + 200 && at(withLines, 150, 69) === 255 && at(withLines, 150, 70) === 255 && at(withLines, 92, 100) === 255 && at(withLines, 91, 100) === 255, `${count(noLines)} → ${count(withLines)}`);
  check('floodSelect: 線の向こう側の面（髪・背景・体）へは出ない', at(withLines, 150, 55) === 0 && at(withLines, 150, 66) === 0 && at(withLines, 70, 100) === 0 && at(withLines, 150, 200) === 0);
  const hairSel = floodSelect(img, 150, 55, REGION_DEFAULT, LM);
  check('floodSelect: 2 つの面の間の線は、どちらを選んでも含まれる（髪と肌の間の 3 画素）', at(withLines, 150, 68) === 255 && at(withLines, 150, 70) === 255 && at(hairSel, 150, 68) === 255 && at(hairSel, 150, 69) === 255 && at(hairSel, 150, 70) === 255);
  check('floodSelect: 線の幅の外へは広げない（線は 3 画素・その外の肌・髪は別の面）', at(hairSel, 150, 71) === 0 && at(withLines, 150, 71) === 255 && at(withLines, 150, 66) === 0);
  const eye = floodSelect(img, 125, 100, { ...REGION_DEFAULT, includeLines: false });
  check('floodSelect: 目（黒い面）は線でなく面として選べる', at(eye, 125, 100) === 255 && count(eye) > 100);
  const trans = floodSelect(img, 5, 5, REGION_DEFAULT, LM);
  check('floodSelect: クリックが透明なら空', trans.width === 0);
  check('floodSelect: 絵の外・0×0 は空', floodSelect(img, -3, 5, REGION_DEFAULT).width === 0 && floodSelect(img, 5, 999, REGION_DEFAULT).width === 0 && floodSelect({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, 0, 0, REGION_DEFAULT).width === 0);
  const tight = floodSelect(img, SK.x, SK.y, { tolerance: 3, contiguous: true, includeLines: false });
  const loose = floodSelect(img, SK.x, SK.y, { tolerance: 25, contiguous: true, includeLines: false });
  check('floodSelect: tolerance が小さいと影を含まない・大きいと含む', at(tight, 170, 118) === 0 && at(loose, 170, 118) === 255 && count(loose) > count(tight));
  // つながり
  const twin = make(60, 20, (x) => (x < 20 || x >= 40 ? [200, 30, 30, 255] : [30, 30, 200, 255]));
  const cont = floodSelect(twin, 5, 10, { tolerance: 5, contiguous: true, includeLines: false });
  const glob = floodSelect(twin, 5, 10, { tolerance: 5, contiguous: false, includeLines: false });
  check('floodSelect: contiguous = つながった所だけ・false = 絵じゅうの同じ色', count(cont) === 400 && count(glob) === 800 && at(glob, 50, 10) === 255 && at(cont, 50, 10) === 0);
  const flat = make(40, 40, () => [90, 90, 90, 255]);
  check('floodSelect: 1 色の絵は全面', count(floodSelect(flat, 3, 3, REGION_DEFAULT)) === 1600);
  check('floodSelect: 1×1', count(floodSelect(make(1, 1, () => [1, 2, 3, 255]), 0, 0, REGION_DEFAULT)) === 1);
  check('floodSelect: 全部透明は空', floodSelect(make(8, 8, () => BG), 3, 3, REGION_DEFAULT).width === 0);
  const snap = new Uint8ClampedArray(img.data);
  floodSelect(img, SK.x, SK.y, REGION_DEFAULT, LM);
  check('floodSelect: 入力の絵は書き換えない', sameBytes(snap, img.data));
  // 太い線は太さの分だけ・離れた線へはたどらない
  const bars = make(80, 40, (_x, y) => {
    if (y >= 18 && y < 22) return [0, 0, 0, 255]; // 太さ 4 の横線（全幅）
    return [220, 220, 220, 255];
  });
  const lmBars: Mask = { data: new Uint8Array(80 * 40), width: 80, height: 40 };
  for (let y = 18; y < 22; y++) for (let x = 0; x < 80; x++) lmBars.data[y * 80 + x] = 255;
  const top = floodSelect(bars, 10, 5, { tolerance: 8, contiguous: true, includeLines: true }, lmBars);
  check('floodSelect: 線は太さ（4）の分だけ含む・向こう側の面は含まない', at(top, 10, 21) === 255 && at(top, 10, 22) === 0 && at(top, 10, 17) === 255);
  const lonely = make(80, 40, (x, y) => (y >= 30 && y < 33 ? [0, 0, 0, 255] : x < 40 && y < 20 ? [220, 0, 0, 255] : [220, 220, 220, 255]));
  const lmL: Mask = { data: new Uint8Array(80 * 40), width: 80, height: 40 };
  for (let y = 30; y < 33; y++) for (let x = 0; x < 80; x++) lmL.data[y * 80 + x] = 255;
  const lonelySel = floodSelect(lonely, 10, 5, { tolerance: 8, contiguous: true, includeLines: true }, lmL);
  check('floodSelect: 面に接していない線は含めない', lonelySel.y + lonelySel.height <= 20 && at(lonelySel, 10, 31) === 0);
}
{
  const sq = lassoSelect(50, 50, [10, 10, 30, 10, 30, 30, 10, 30]);
  check('lassoSelect: 四角の面積・位置', sq.x === 10 && sq.y === 10 && sq.width === 20 && sq.height === 20 && count(sq) === 400 && at(sq, 10, 10) === 255 && at(sq, 29, 29) === 255 && at(sq, 30, 30) === 0);
  const half = lassoSelect(20, 20, [2.5, 2, 12.5, 2, 12.5, 12, 2.5, 12]);
  check('lassoSelect: 縁は 1 画素のなめらかさ（半端な座標は中間値）', at(half, 2, 5) > 100 && at(half, 2, 5) < 156 && at(half, 12, 5) > 100 && at(half, 12, 5) < 156 && at(half, 5, 5) === 255, `${at(half, 2, 5)} ${at(half, 12, 5)}`);
  // 星形（even-odd: 5 点の五芒星の真ん中は塗らない）
  const star: number[] = [];
  for (let i = 0; i < 5; i++) { const a = (i * 4 * Math.PI) / 5 - Math.PI / 2; star.push(50 + 40 * Math.cos(a), 50 + 40 * Math.sin(a)); }
  const st = lassoSelect(100, 100, star);
  check('lassoSelect: even-odd（五芒星の真ん中は抜ける・腕は塗る）', at(st, 50, 50) === 0 && at(st, 50, 18) === 255 && count(st) > 800);
  const circle: number[] = [];
  for (let i = 0; i < 90; i++) { const a = (i / 90) * Math.PI * 2; circle.push(50 + 30 * Math.cos(a), 50 + 30 * Math.sin(a)); }
  const cArea = count(lassoSelect(100, 100, circle), 128);
  check('lassoSelect: 円の面積が πr² に近い', Math.abs(cArea - Math.PI * 900) < 60, `${cArea} / ${Math.round(Math.PI * 900)}`);
  check('lassoSelect: 点が 3 つ未満・0×0 は空', lassoSelect(10, 10, [1, 1, 5, 5]).width === 0 && lassoSelect(0, 0, [0, 0, 5, 0, 5, 5]).width === 0 && lassoSelect(10, 10, []).width === 0);
  const clip = lassoSelect(20, 20, [-10, -10, 40, -10, 40, 40, -10, 40]);
  check('lassoSelect: 絵からはみ出した分は切る', clip.x === 0 && clip.y === 0 && clip.width === 20 && clip.height === 20 && count(clip) === 400);
  check('lassoSelect: NaN の点は捨てる', lassoSelect(20, 20, [1, 1, NaN, 5, 10, 1, 10, 10, 1, 10]).width > 0);
}

// ================================================================== 候補
{
  const t0 = performance.now();
  const c1 = autoCandidates(img, AUTO_DEFAULT);
  const dt = performance.now() - t0;
  const c2 = autoCandidates(img, AUTO_DEFAULT);
  check('autoCandidates: 決定的（同じ入力 → 同じ出力）', c1.length === c2.length && c1.every((c, i) => c.mask.x === c2[i].mask.x && c.mask.y === c2[i].mask.y && sameBytes(c.mask.data, c2[i].mask.data) && c.share === c2[i].share));
  check('autoCandidates: 数は max 以下・面積の大きい順', c1.length >= 3 && c1.length <= AUTO_DEFAULT.max && c1.every((c, i) => i === 0 || c1[i - 1].share >= c.share), `${c1.length} 個 ${c1.map((c) => (c.share * 100).toFixed(0)).join(',')}%`);
  const some = autoCandidates(img, { max: 3, minShare: 0.005 });
  check('autoCandidates: max を守る', some.length === 3);
  let bgHits = 0;
  for (const c of c1) if (at(c.mask, 5, 5) > 0 || at(c.mask, 290, 290) > 0) bgHits++;
  check('autoCandidates: 背景（alpha 0）は入れない', bgHits === 0);
  // 体・頭・髪が別の候補になる（髪と頭は線で隔てられている・影は肌と 1 つにまとまる）
  const owner = (x: number, y: number) => c1.findIndex((c) => at(c.mask, x, y) > 0);
  check('autoCandidates: 髪・肌・体が別の候補', owner(150, 55) >= 0 && owner(150, 120) >= 0 && owner(150, 220) >= 0 && new Set([owner(150, 55), owner(150, 120), owner(150, 220)]).size === 3);
  check('autoCandidates: 影（肌に近い色）は肌と同じ候補', owner(170, 118) === owner(150, 130) && owner(170, 118) >= 0);
  // 主線は接する面へ配られる（線の画素の多くがどれかの候補に入っている）
  let lineTotal = 0, lineHeld = 0;
  for (let y = 0; y < 300; y++) for (let x = 0; x < 300; x++) if (LM.data[y * 300 + x] >= 128) { lineTotal++; if (owner(x, y) >= 0) lineHeld++; }
  check('autoCandidates: 主線は接する面へ配られる', lineTotal > 300 && lineHeld / lineTotal > 0.9, `${lineHeld} / ${lineTotal}`);
  check('autoCandidates: 候補どうしは重ならない', (() => { const seen = new Uint8Array(300 * 300); for (const c of c1) for (let y = 0; y < c.mask.height; y++) for (let x = 0; x < c.mask.width; x++) if (c.mask.data[y * c.mask.width + x]) { const i = (c.mask.y + y) * 300 + c.mask.x + x; if (seen[i]) return false; seen[i] = 1; } return true; })());
  console.log(`      autoCandidates 300×300: ${dt.toFixed(0)} ms`);
  check('autoCandidates: 0×0・1×1・全部透明・1 色', autoCandidates({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, AUTO_DEFAULT).length === 0
    && autoCandidates(make(1, 1, () => [5, 5, 5, 255]), AUTO_DEFAULT).length <= 1
    && autoCandidates(make(30, 30, () => BG), AUTO_DEFAULT).length === 0
    && autoCandidates(make(30, 30, () => [10, 90, 200, 255]), AUTO_DEFAULT).length === 1);
  const one = autoCandidates(make(30, 30, () => [10, 90, 200, 255]), AUTO_DEFAULT);
  check('autoCandidates: 1 色は全面の 1 候補', one[0].share === 1 && count(one[0].mask) === 900);

  // AI サーバの番号の絵 → 候補
  const labels = new Uint8Array(10 * 10);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) labels[y * 10 + x] = x < 4 ? 1 : x < 7 ? 2 : 0;
  const al = new Uint8Array(100).fill(255);
  for (let x = 0; x < 10; x++) al[x] = 0; // 1 行目は透明
  const lc = labelsToCandidates(labels, 10, 10, al);
  check('labelsToCandidates: 番号ごとの候補・alpha 0 は入れない', lc.length === 2 && lc[0].mask.x === 0 && lc[0].mask.y === 1 && count(lc[0].mask) === 36 && count(lc[1].mask) === 27 && Math.abs(lc[0].share - 36 / 90) < 1e-9, lc.map((c) => count(c.mask)).join(','));
  check('labelsToCandidates: 全部 0 は空', labelsToCandidates(new Uint8Array(100), 10, 10, al).length === 0 && labelsToCandidates(new Uint8Array(0), 0, 0, new Uint8Array(0)).length === 0);
}

// ================================================================== 色分けの重ね絵
{
  let s = createState(300, 300);
  const body = addPart(s, { kind: 'body', mask: rect(80, 150, 140, 140) }); s = body.state;
  const head = addPart(s, { kind: 'head', mask: rect(90, 40, 120, 120) }); s = head.state;
  const tint = renderOverlay(s, alphaT, { mode: 'tint', opacity: 0.5 }, head.id)!;
  check('overlay tint: 大きさ・パーツの外は透明', tint.width === 300 && tint.height === 300 && px(tint, 5, 5)[3] === 0 && px(tint, 85, 280)[3] > 0);
  const [r, g, b, a] = px(tint, 150, 100);
  check('overlay tint: 手前のパーツの色 × opacity', a > 100 && a < 150 && r > g, `rgba(${r},${g},${b},${a})`);
  // 選んだパーツの縁に濃い線（不透明度 0.95）
  const edge = px(tint, 91, 100), inner = px(tint, 150, 100);
  check('overlay tint: 選んだパーツの縁は濃い', edge[3] >= 240 && inner[3] < 200, `縁 ${edge[3]} 内 ${inner[3]}`);
  check('overlay tint: 縁の幅は 2 画素', px(tint, 90, 100)[3] >= 240 && px(tint, 91, 100)[3] >= 240 && px(tint, 92, 100)[3] < 200);
  const hidden = updatePart(s, body.id, { visible: false });
  check('overlay tint: 非表示のパーツは塗らない', px(renderOverlay(hidden, alphaT, { mode: 'tint', opacity: 0.5 }, null)!, 85, 280)[3] === 0);
  const solo = renderOverlay(s, alphaT, { mode: 'solo', opacity: 0.5 }, head.id)!;
  check('overlay solo: 選んだパーツの外を覆う・中は透明', px(solo, 150, 100)[3] === 0 && Math.abs(px(solo, 5, 5)[3] - Math.round(0.72 * 255)) <= 1 && px(solo, 5, 5)[0] === 0x10 && px(solo, 5, 5)[2] === 0x14);
  check('overlay solo: 選んでいなければ null', renderOverlay(s, alphaT, { mode: 'solo', opacity: 0.5 }, null) === null);
  check('overlay none・パーツ無しは null', renderOverlay(s, alphaT, { mode: 'none', opacity: 0.5 }, null) === null && renderOverlay(createState(10, 10), new Uint8Array(100), { mode: 'tint', opacity: 0.5 }, null) === null);
  const small = renderOverlay(s, alphaT, { mode: 'tint', opacity: 0.5 }, head.id, 10_000)!;
  check('overlay: maxPixels を超えるなら縮めた大きさで作る', small.width * small.height <= 10_000 && small.width >= 90 && small.width < 300 && small.data.length === small.width * small.height * 4, `${small.width}×${small.height}`);
  check('overlay: 縮めても色が出る', px(small, Math.floor(small.width / 2), Math.floor(small.height / 3))[3] > 0);
  const t = ms(() => renderOverlay(s, alphaT, { mode: 'tint', opacity: 0.5 }, head.id));
  console.log(`      overlay 300×300: ${t.toFixed(1)} ms`);
  await writePng('synthetic-overlay-tint.png', tint);
  await writePng('synthetic-overlay-solo.png', solo);
  await writePng('synthetic-toon.png', img);
}

// ================================================================== 切り出し・書き出し
{
  const used = new Set<string>();
  const mk = (name: string, kind: Parameters<typeof addPart>[1]['kind'], mask = rect(0, 0, 1, 1)) => addPart(createState(1, 1), { name, kind, mask }).state.parts[0];
  check('partFileBase: 名前が title と同じなら slug', partFileBase(1, mk('髪', 'hair'), used) === '01_hair');
  check('partFileBase: 違う名前はそのまま・使えない字は _', partFileBase(2, mk('右/目:1', 'eye'), used) === '02_右_目_1');
  check('partFileBase: 重複は _2', partFileBase(1, mk('髪', 'hair'), used) === '01_hair_2' && partFileBase(1, mk('髪', 'hair'), used) === '01_hair_3');
  check('partFileBase: 大文字小文字は同じ', partFileBase(3, mk('Arm', 'custom'), new Set(['03_arm'])) === '03_Arm_2');
  check('partFileBase: custom の title は part', partFileBase(4, mk('パーツ', 'custom'), new Set()) === '04_part');
  check('partFileBase: 名前が空になるなら slug', partFileBase(5, mk('..', 'leg'), new Set()) === '05_leg' && partFileBase(5, mk('///', 'leg'), new Set()) === '05____');
  check('partFileBase: used に入る', used.has('01_hair') && used.has('02_右_目_1'));

  // cutPart
  const src = make(10, 10, (x, y) => [x * 20, y * 20, 100, x < 5 ? 255 : 128]);
  const part = addPart(createState(10, 10), { kind: 'custom', mask: rect(3, 4, 5, 4) }).state.parts[0];
  const cut = cutPart(src, part, { trim: true });
  check('cutPart trim: 位置と大きさ', cut.x === 3 && cut.y === 4 && cut.image.width === 5 && cut.image.height === 4);
  check('cutPart: 画素は元の絵・アルファ = min(絵, マスク)', sameBytes(px(cut.image, 0, 0), [60, 80, 100, 255]) && px(cut.image, 4, 3)[3] === 128 && sameBytes(px(cut.image, 4, 3).slice(0, 3), [140, 140, 100]));
  const half = addPart(createState(10, 10), { kind: 'custom', mask: rect(0, 0, 3, 3, 100) }).state.parts[0];
  check('cutPart: マスクが薄ければアルファも薄い', px(cutPart(src, half, { trim: true }).image, 1, 1)[3] === 100);
  const full = cutPart(src, part, { trim: false });
  check('cutPart: trim なしは元の絵と同じ大きさ・位置 0,0', full.image.width === 10 && full.image.height === 10 && full.x === 0 && full.y === 0 && px(full.image, 3, 4)[3] === 255 && px(full.image, 0, 0)[3] === 0);
  check('cutPart: アルファ 0 の画素の RGB は 0', sameBytes(px(full.image, 0, 0), [0, 0, 0, 0]) && sameBytes(px(full.image, 9, 9), [0, 0, 0, 0]));
  const front = rect(5, 4, 2, 2);
  const ex = cutPart(src, part, { trim: true, exclude: [front] });
  check('cutPart exclude: 手前のパーツの分を抜く', px(ex.image, 2, 0)[3] === 0 && sameBytes(px(ex.image, 2, 0), [0, 0, 0, 0]) && px(ex.image, 0, 0)[3] === 255);
  const exAll = cutPart(src, part, { trim: true, exclude: [rect(0, 0, 10, 10)] });
  check('cutPart: 全部抜くと 0×0', exAll.image.width === 0 && exAll.image.height === 0);
  check('cutPart: 空のパーツは 0×0（trim なしは全面の透明）', cutPart(src, addPart(createState(10, 10), { kind: 'custom' }).state.parts[0], { trim: true }).image.width === 0 && cutPart(src, addPart(createState(10, 10), { kind: 'custom' }).state.parts[0], { trim: false }).image.width === 10);
  const trimmed = cutPart(src, addPart(createState(10, 10), { kind: 'custom', mask: rect(8, 8, 10, 10) }).state.parts[0], { trim: true });
  check('cutPart: 絵の外にはみ出したマスクは絵の中だけ', trimmed.x === 8 && trimmed.image.width === 2 && trimmed.image.height === 2);
}

{
  // manifest・CSV・PSD・exportParts
  let s = createState(300, 300);
  const body = addPart(s, { kind: 'body', mask: rect(80, 150, 140, 140) }); s = body.state;
  const hairAdd = addPart(s, { kind: 'hair', mask: rect(90, 40, 120, 30) }); s = hairAdd.state;
  const head = addPart(s, { name: '頭 A', kind: 'head', mask: rect(90, 40, 120, 120) }); s = head.state;
  const empty = addPart(s, { kind: 'custom' }); s = empty.state;
  const hid = addPart(s, { kind: 'arm', mask: rect(80, 160, 20, 60) }); s = updatePart(hid.state, hid.id, { visible: false });
  const opts = { ...PARTS_EXPORT_DEFAULT, svg: true };
  const m = buildManifest({ name: 'toon.png', width: 300, height: 300 }, s.parts, alphaT, opts);
  check('manifest: 空のパーツ・非表示（onlyVisible）は出さない', m.parts.length === 3 && !m.parts.some((p) => p.id === empty.id || p.id === hid.id));
  check('manifest: 先頭が一番手前・order 0 から', m.parts[0].id === head.id && m.parts[0].order === 0 && m.parts[2].id === body.id && m.parts[2].order === 2);
  check('manifest: 番号は奥から（体 01・髪 02・頭 03）', m.parts[2].files.png === 'png/01_body.png' && m.parts[1].files.png === 'png/02_hair.png' && m.parts[0].files.png === 'png/03_頭 A.png' && m.parts[0].files.svg === 'svg/03_頭 A.svg');
  check('manifest: format・origin・unit・画像', m.format === 'assetmaker-parts' && m.version === 1 && m.origin === 'top-left' && m.unit === 'px' && m.image.name === 'toon.png' && m.image.width === 300);
  const hb = m.parts[0].bbox;
  check('manifest: bbox は絵に写っている所の外接矩形・center・面積', hb.x >= 90 && hb.y >= 40 && hb.x + hb.width <= 210 && Math.abs(m.parts[0].center.x - (hb.x + hb.width / 2)) < 1e-9 && m.parts[0].area > 3000, `${JSON.stringify(hb)} 面積 ${m.parts[0].area}`);
  const mAll = buildManifest({ name: 'toon.png', width: 300, height: 300 }, s.parts, alphaT, { ...opts, onlyVisible: false });
  check('manifest: onlyVisible=false なら非表示も出す', mAll.parts.length === 4 && mAll.parts.some((p) => p.id === hid.id && !p.visible));
  const mEx = buildManifest({ name: 'toon.png', width: 300, height: 300 }, s.parts, alphaT, { ...opts, exclusive: true });
  const bodyEx = mEx.parts.find((p) => p.id === body.id)!, bodyIn = m.parts.find((p) => p.id === body.id)!;
  check('manifest: exclusive は重なりを抜いた面積（頭と重なる体は減る）', bodyEx.area < bodyIn.area, `${bodyIn.area} → ${bodyEx.area}`);
  const mPng = buildManifest({ name: 'x', width: 300, height: 300 }, s.parts, alphaT, { ...opts, png: false, svg: false });
  check('manifest: 出した形式だけ files に入る', Object.keys(mPng.parts[0].files).length === 0 && m.parts[0].files.svg !== undefined);
  check('manifest: 同じ入力 → 同じ出力', JSON.stringify(m) === JSON.stringify(buildManifest({ name: 'toon.png', width: 300, height: 300 }, s.parts, alphaT, opts)));

  const csv = manifestCsv(m);
  const text = new TextDecoder('utf-8').decode(csv.subarray(3));
  const lines = text.split('\r\n');
  check('CSV: UTF-8 の BOM・CRLF・列', csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf && lines[0] === '番号,名前,種類,x,y,幅,高さ,面積,ファイル' && lines.length === 5 && lines[4] === '');
  check('CSV: 番号の小さい順（奥から）・種類は title・ファイル', lines[1].startsWith('01,胴体,胴体,') && lines[1].endsWith(',png/01_body.png') && lines[3].startsWith('03,頭 A,頭,'), lines[1]);
  const bad = manifestCsv({ ...m, parts: [{ ...m.parts[0], name: '=A,"B"' }] });
  check('CSV: コンマ・引用符・式の先頭を守る', new TextDecoder().decode(bad).includes('"\'=A,""B"""'));

  // PSD
  const cuts = m.parts.map((p) => {
    const part = s.parts.find((q) => q.id === p.id)!;
    const c = cutPart(img, part, { trim: true });
    return { name: part.name, image: c.image, x: c.x, y: c.y, visible: part.visible };
  });
  const psdBytes = buildPartsPsd(img, cuts);
  const readBack = (b: Uint8Array) => readPsd(b, { useImageData: true, skipThumbnail: true });
  const psd = readBack(psdBytes);
  const layers = psd.children ?? [];
  check('PSD: 大きさ・レイヤー数（パーツ + 元の絵）', psd.width === 300 && psd.height === 300 && layers.length === cuts.length + 1, `${layers.length} 枚`);
  check('PSD: 一番下は非表示の「元の絵」', layers[0].name === '元の絵' && layers[0].hidden === true);
  check('PSD: 手前のパーツが一番上・名前', layers[layers.length - 1].name === '頭 A' && layers[1].name === '胴体');
  const lh = layers[layers.length - 1], cutH = cuts[0];
  check('PSD: 位置（left・top）と大きさ', lh.left === cutH.x && lh.top === cutH.y && lh.imageData?.width === cutH.image.width && lh.imageData?.height === cutH.image.height, `left ${lh.left} top ${lh.top}`);
  let diff = 0;
  const d1 = lh.imageData!.data;
  for (let i = 0; i < d1.length; i++) if (d1[i] !== cutH.image.data[i]) diff++;
  check('PSD: レイヤーの画素が合う', diff === 0, `差 ${diff} / ${d1.length}`);
  check('PSD: 非表示のパーツは hidden', (() => { const c2 = [{ ...cuts[0], visible: false }]; const p2 = readBack(buildPartsPsd(img, c2)); return p2.children![1].hidden === true; })());

  // exportParts
  const progress: string[] = [];
  const svgCalls: number[] = [];
  const r = await exportParts(img, 'toon.png', s, opts, {
    encodePng,
    vectorize: async (im) => { svgCalls.push(im.width); return `<svg width="${im.width}"/>`; },
    onProgress: (d, t, l) => progress.push(`${d}/${t}:${l}`),
  });
  const names = r.files.map((f) => f.name);
  check('exportParts: ファイルの並び', names.join('|') === 'png/01_body.png|png/02_hair.png|png/03_頭 A.png|svg/01_body.svg|svg/02_hair.svg|svg/03_頭 A.svg|toon-parts.psd|parts.json|parts.csv', names.join('|'));
  const pngBody = r.files[0].data;
  const meta = await sharp(Buffer.from(pngBody)).metadata();
  check('exportParts: PNG が開ける・trim の大きさ', meta.format === 'png' && meta.width === 140 && meta.height === 140, `${meta.width}×${meta.height}`);
  check('exportParts: SVG は deps.vectorize の結果', svgCalls.length === 3 && new TextDecoder().decode(r.files[3].data).startsWith('<svg'));
  check('exportParts: parts.json は manifest と同じ', JSON.stringify(JSON.parse(new TextDecoder().decode(r.files[7].data))) === JSON.stringify(r.manifest));
  check('exportParts: 進み具合（最後が total/total）', progress.length > 3 && progress[progress.length - 1].startsWith(`${progress[0].split(':')[0].split('/')[1]}/`) && progress[progress.length - 1].split(':')[0].split('/')[0] === progress[progress.length - 1].split(':')[0].split('/')[1], progress.join(' '));
  const psdFromZip = readBack(r.files[6].data);
  check('exportParts: PSD が読める', (psdFromZip.children?.length ?? 0) === 4);
  const noTrim = await exportParts(img, 'toon.png', s, { ...opts, svg: false, trim: false, psd: false, json: false, csv: false }, { encodePng });
  const m3 = await sharp(Buffer.from(noTrim.files[0].data)).metadata();
  check('exportParts: trim なしは元の絵と同じ大きさ', m3.width === 300 && m3.height === 300 && noTrim.files.length === 3);
  const noSvgDep = await exportParts(img, 'toon.png', s, opts, { encodePng });
  check('exportParts: vectorize が無ければ SVG のファイルは作らない（manifest には名前が入る）', !noSvgDep.files.some((f) => f.name.startsWith('svg/')) && noSvgDep.manifest.parts[0].files.svg === 'svg/03_頭 A.svg');
  const only = await exportParts(img, 'toon.png', s, { png: false, svg: false, psd: false, json: true, csv: false, trim: true, exclusive: false, onlyVisible: true }, { encodePng });
  check('exportParts: json だけ', only.files.length === 1 && only.files[0].name === 'parts.json');
  const emptyExp = await exportParts(img, 'toon.png', createState(300, 300), PARTS_EXPORT_DEFAULT, { encodePng });
  check('exportParts: パーツが無くても落ちない（PSD・PNG は作らない）', emptyExp.files.map((f) => f.name).join() === 'parts.json,parts.csv' && emptyExp.manifest.parts.length === 0);
  const ac = new AbortController();
  ac.abort();
  const e1 = await rejects(() => exportParts(img, 'x', s, opts, { encodePng, signal: ac.signal }));
  check('exportParts: 中止は PartsError(cancelled)', e1 instanceof PartsError && e1.code === 'cancelled');
  const ac2 = new AbortController();
  let n = 0;
  const e2 = await rejects(() => exportParts(img, 'x', s, opts, { encodePng: async (im) => { if (++n === 2) ac2.abort(); return encodePng(im); }, signal: ac2.signal }));
  check('exportParts: 途中で中止しても cancelled', e2 instanceof PartsError && e2.code === 'cancelled' && n === 2);
  const ex = await exportParts(img, 'toon.png', s, { ...opts, svg: false, exclusive: true, psd: false, json: false, csv: false }, { encodePng });
  const bodyPng = await sharp(Buffer.from(ex.files[0].data)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // 体 (80..220, 150..290)・頭 (90..210, 40..160) の重なり (y 150..160) は体から抜かれている
  const bw = bodyPng.info.width;
  const bx = ex.manifest.parts.find((p) => p.id === body.id)!.bbox;
  const alphaAtBody = (x: number, y: number) => bodyPng.data[((y - bx.y) * bw + (x - bx.x)) * 4 + 3];
  check('exportParts exclusive: 頭と重なる所は体から抜ける・重ならない所は残る', alphaAtBody(150, 155) === 0 && alphaAtBody(150, 200) > 0 && alphaAtBody(84, 155) > 0, `重なり ${alphaAtBody(150, 155)}・下 ${alphaAtBody(150, 200)}・脇 ${alphaAtBody(84, 155)}`);
}

// ================================================================== AI のクライアント
{
  const BASE = 'http://127.0.0.1:8765';
  type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
  const calls: string[] = [];
  const server = (routes: Record<string, Route>): typeof fetch => (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const key = `${init.method ?? 'GET'} ${u.pathname}`;
    calls.push(key);
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const h = routes[key] ?? routes[`* ${u.pathname}`];
    if (!h) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'nf' } }), { status: 404 });
    return h(u, init);
  }) as typeof fetch;
  const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
  const jobDone = (id: string) => json({ job_id: id, state: 'done', progress: 1, stage: '完了', error: null });
  const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

  let bodySeen: unknown = null;
  const okServer = server({
    'POST /api/segment/session': () => json({ job_id: 'j1' }, 202),
    'GET /api/jobs/j1': () => jobDone('j1'),
    'GET /api/jobs/j1/result': () => json({ session: 's-1', width: 640, height: 480, engine: 'sam2.1-hiera-small', device: 'cpu', ms: 1234 }),
    'POST /api/segment/predict': (_u, init) => { bodySeen = JSON.parse(String(init.body)); return new Response(new Uint8Array([1, 2, 3]), { headers: { 'x-assetmaker-info': JSON.stringify({ engine: 'sam2.1', device: 'cpu', ms: 88, score: 0.93 }) } }); },
    'POST /api/segment/auto': (_u, init) => { bodySeen = JSON.parse(String(init.body)); return json({ job_id: 'j2' }, 202); },
    'GET /api/jobs/j2': () => jobDone('j2'),
    'GET /api/jobs/j2/result': () => new Response(new Uint8Array([9, 9]), { headers: { 'x-assetmaker-info': JSON.stringify({ count: 7, ms: 5000 }) } }),
    'GET /api/models': () => json({ models: [{ id: 'sam2.1-hiera-small', title: 'SAM 2.1 Small', purpose: 'segment', license: 'Apache-2.0', source: 'https://huggingface.co/x', bytes: 184115050, installed: false, active: true, files: [{ name: 'a.onnx', bytes: 10, present: false }] }, 5, { nope: 1 }] }),
    'POST /api/models/sam2.1-hiera-small/install': () => json({ job_id: 'j3' }, 202),
    'GET /api/jobs/j3': () => json({ job_id: 'j3', state: 'done', progress: 1, stage: '184 / 184 MB', error: null }),
  });
  const sess = await openSession(png, { baseUrl: BASE, fetch: okServer });
  check('client openSession: セッション', sess.id === 's-1' && sess.width === 640 && sess.height === 480 && sess.ms === 1234 && sess.engine === 'sam2.1-hiera-small');
  const pr = await predict(sess, { points: [{ x: 10.4, y: 20.6, positive: true }, { x: 5, y: 5, positive: false }], box: { x0: 1, y0: 2, x1: 30, y1: 40 } }, { baseUrl: BASE, fetch: okServer });
  check('client predict: 座標・点の種類・箱を送る', JSON.stringify(bodySeen) === JSON.stringify({ session: 's-1', points: [[10, 21, 1], [5, 5, 0]], box: [1, 2, 30, 40] }), JSON.stringify(bodySeen));
  check('client predict: マスクと info', pr.mask.size === 3 && pr.info.engine === 'sam2.1' && pr.info.ms === 88 && pr.info.score === 0.93 && pr.info.device === 'cpu');
  check('client predict: choices・choice を info に（旧サーバは 1 つだけ・0 番）', pr.info.choices === 1 && pr.info.choice === 0);
  const infoSeen: Record<string, unknown> = { engine: 'sam2.1', device: 'cpu', ms: 5, score: 0.8, choices: 3, choice: 1 };
  const choiceServer = server({
    'POST /api/segment/predict': (_u, init) => { bodySeen = JSON.parse(String(init.body)); return new Response(new Uint8Array([1]), { headers: { 'x-assetmaker-info': JSON.stringify(infoSeen) } }); },
  });
  const pc = await predict(sess, { points: [{ x: 1, y: 1, positive: true }], choice: 2 }, { baseUrl: BASE, fetch: choiceServer });
  check('client predict: choice を送る・info の choices と choice を読む', (bodySeen as { choice?: number }).choice === 2 && pc.info.choices === 3 && pc.info.choice === 1);
  await predict(sess, { points: [{ x: 1, y: 1, positive: true }], choice: null }, { baseUrl: BASE, fetch: choiceServer });
  check('client predict: choice が null なら送らない（サーバが自信の最大を選ぶ）', !('choice' in (bodySeen as object)));
  infoSeen.choices = 99; infoSeen.choice = 7;
  const pw = await predict(sess, { points: [{ x: 1, y: 1, positive: true }] }, { baseUrl: BASE, fetch: choiceServer });
  check('client predict: 範囲外の choices・choice は「1 つだけ」に直す', pw.info.choices === 1 && pw.info.choice === 0);
  const au = await autoSegment(sess, 99, { baseUrl: BASE, fetch: okServer });
  check('client autoSegment: max は 24 に収める・count', (bodySeen as { max: number }).max === 24 && au.count === 7 && au.labels.size === 2);
  const lm = await listModels({ baseUrl: BASE, fetch: okServer });
  check('client listModels: 壊れた項目は捨てる', lm.length === 1 && lm[0].id === 'sam2.1-hiera-small' && lm[0].active && !lm[0].installed && lm[0].files[0].name === 'a.onnx' && lm[0].bytes === 184115050);
  const prog: string[] = [];
  await installModel('sam2.1-hiera-small', { baseUrl: BASE, fetch: okServer, onProgress: (t, f) => prog.push(`${t}@${f}`) });
  check('client installModel: 進み具合（文と割合）', prog.some((p) => p === '184 / 184 MB@1'), prog.join());
  const e0 = await rejects(() => predict(sess, { points: [] }, { baseUrl: BASE, fetch: okServer }));
  check('client predict: 点も箱も無ければ engine_failed（送らない）', e0 instanceof PartsError && e0.code === 'engine_failed');

  const errOf = async (f: () => Promise<unknown>) => { const e = await rejects(f); return e instanceof PartsError ? e.code : `?${String(e)}`; };
  const code = (status: number, c: string) => server({ '* /api/segment/predict': () => json({ error: { code: c, message: 'm' } }, status), '* /api/segment/session': () => json({ error: { code: c, message: 'm' } }, status) });
  check('client: 404 session_expired → session_expired', await errOf(() => predict(sess, { points: [{ x: 1, y: 1, positive: true }] }, { baseUrl: BASE, fetch: code(404, 'session_expired') })) === 'session_expired');
  check('client: 503 model_missing → model_missing', await errOf(() => predict(sess, { points: [{ x: 1, y: 1, positive: true }] }, { baseUrl: BASE, fetch: code(503, 'model_missing') })) === 'model_missing');
  check('client: 古いサーバ（404・本文なし）→ ai_unavailable', await errOf(() => openSession(png, { baseUrl: BASE, fetch: server({}) })) === 'ai_unavailable');
  check('client: 400 bad_params → engine_failed', await errOf(() => predict(sess, { points: [{ x: 1, y: 1, positive: true }] }, { baseUrl: BASE, fetch: code(400, 'bad_params') })) === 'engine_failed');
  check('client: too_large → too_large', await errOf(() => openSession(png, { baseUrl: BASE, fetch: code(413, 'too_large') })) === 'too_large');
  check('client: 127.0.0.1 と localhost 以外は拒む（fetch を呼ばない）', await errOf(() => openSession(png, { baseUrl: 'http://example.com:8765', fetch: (() => { throw new Error('呼ばれた'); }) as unknown as typeof fetch })) === 'ai_unavailable' && await errOf(() => listModels({ baseUrl: 'http://192.168.0.5:8765' })) === 'ai_unavailable' && await errOf(() => listModels({ baseUrl: 'https://127.0.0.1:8765' })) === 'ai_unavailable');
  check('client: localhost は通る', (await listModels({ baseUrl: 'http://localhost:8765', fetch: okServer })).length === 1);
  const net = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
  check('client: 接続できない → ai_unavailable', await errOf(() => listModels({ baseUrl: BASE, fetch: net, retryDelayMs: 1 })) === 'ai_unavailable');
  const job = (state: string, error: unknown = null) => server({ 'POST /api/segment/session': () => json({ job_id: 'x' }, 202), 'GET /api/jobs/x': () => json({ job_id: 'x', state, progress: 0, stage: '', error }), 'DELETE /api/jobs/x': () => json({}) });
  check('client: job の失敗（model_missing）', await errOf(() => openSession(png, { baseUrl: BASE, fetch: job('error', { code: 'model_missing', message: '重みがありません' }) })) === 'model_missing');
  check('client: job の失敗（その他）→ engine_failed', await errOf(() => openSession(png, { baseUrl: BASE, fetch: job('error', 'boom') })) === 'engine_failed');
  check('client: job が canceled → cancelled', await errOf(() => openSession(png, { baseUrl: BASE, fetch: job('canceled') })) === 'cancelled');
  // 中止: 待っている間に abort → cancelled・DELETE を送る
  calls.length = 0;
  const ac = new AbortController();
  const slow = server({
    'POST /api/segment/session': () => json({ job_id: 'x' }, 202),
    'GET /api/jobs/x': () => { setTimeout(() => ac.abort(), 5); return new Promise<Response>((res) => setTimeout(() => res(json({ job_id: 'x', state: 'running', progress: 0.2, stage: '準備中', error: null })), 30)); },
    'DELETE /api/jobs/x': () => json({}),
  });
  const ce = await errOf(() => openSession(png, { baseUrl: BASE, fetch: slow, signal: ac.signal }));
  await new Promise((r) => setTimeout(r, 20));
  check('client: 待っている間の中止 → cancelled・サーバへ DELETE', ce === 'cancelled' && calls.includes('DELETE /api/jobs/x'), `${ce} ${calls.join(',')}`);
  const pre = new AbortController();
  pre.abort();
  check('client: 始める前に中止済みなら cancelled', await errOf(() => listModels({ baseUrl: BASE, fetch: okServer, signal: pre.signal })) === 'cancelled');
  // 一時的な失敗（500）はやり直す
  let tries = 0;
  const flaky = server({ 'GET /api/models': () => (++tries < 2 ? json({}, 503) : json({ models: [] })) });
  check('client: 一時的な失敗はやり直す', (await listModels({ baseUrl: BASE, fetch: flaky, retryDelayMs: 1 })).length === 0 && tries === 2);
}

// ================================================================== handler（頼みごと全種類）
{
  const hnd = createPartsHandler({ encodePng });
  let reqId = 0;
  type Ask = PartsRequest extends infer U ? (U extends { id: number } ? Omit<U, 'id'> : never) : never;
  async function ask(req: Ask, transferCheck?: (t: Transferable[] | undefined) => void): Promise<PartsReply[]> {
    const out: PartsReply[] = [];
    let last: Transferable[] | undefined;
    await hnd.handle({ ...req, id: ++reqId } as PartsRequest, (r, t) => { out.push(r); last = t; });
    transferCheck?.(last);
    return out;
  }
  const lastOf = (rs: PartsReply[]) => rs[rs.length - 1];
  const stateOf = (rs: PartsReply[]) => { const r = lastOf(rs); if (r.type !== 'state') throw new Error('state でない: ' + r.type + ' ' + JSON.stringify(r)); return r; };
  const open = (im: RGBAImage) => ask({ type: 'open', image: { data: new Uint8ClampedArray(im.data).buffer as ArrayBuffer, width: im.width, height: im.height } });

  const pre = lastOf(await ask({ type: 'add-part', name: '', kind: 'eye' }));
  check('handler: open の前は error(internal)', pre.type === 'error' && pre.code === 'internal');
  const o = stateOf(await open(img));
  check('handler open: state・パーツ無し・rest 1', o.state.parts.length === 0 && o.state.rest === 1 && !o.state.canUndo);
  const addR = stateOf(await ask({ type: 'add-part', name: '', kind: 'head' }));
  const headId = addR.activeId!;
  check('handler add-part: activeId・名前は title・undo 可', addR.state.parts[0].name === '頭' && headId === 'p1' && addR.state.canUndo);
  const skinR = stateOf(await ask({ type: 'select-region', partId: headId, x: 130, y: 135, op: 'replace', options: { ...REGION_DEFAULT, tolerance: 20 } }));
  check('handler select-region: 面を選ぶ', skinR.state.parts[0].area > 3000 && skinR.state.parts[0].bbox !== null && skinR.activeId === headId, `面積 ${skinR.state.parts[0].area}`);
  const same = stateOf(await ask({ type: 'select-region', partId: headId, x: 3, y: 3, op: 'add', options: REGION_DEFAULT }));
  check('handler select-region: 透明をクリックしたら状態は変えず note', same.state.note === '選べる所がありませんでした' && same.state.parts[0].area === skinR.state.parts[0].area && !same.activeId);
  const hairAdd = stateOf(await ask({ type: 'add-part', name: '髪', kind: 'hair' }));
  const hairId = hairAdd.activeId!;
  const lasso = stateOf(await ask({ type: 'select-lasso', partId: hairId, points: [90, 40, 210, 40, 210, 68, 90, 68], op: 'replace' }));
  check('handler select-lasso', lasso.state.parts[0].area > 1000 && lasso.state.parts[0].bbox?.x === 90 && lasso.state.parts[0].name === '髪');
  const aiMask = new Uint8Array(300 * 300);
  for (let y = 150; y < 290; y++) for (let x = 80; x < 220; x++) aiMask[y * 300 + x] = 255;
  const bodyId = stateOf(await ask({ type: 'add-part', name: '体', kind: 'body' })).activeId!;
  const mk = stateOf(await ask({ type: 'select-mask', partId: bodyId, mask: { data: aiMask.buffer as ArrayBuffer, width: 300, height: 300 }, op: 'replace' }));
  check('handler select-mask: AI のマスク（全面）を切って入れる', mk.state.parts[0].bbox?.x === 80 && mk.state.parts[0].bbox?.width === 140 && mk.state.parts[0].area > 10_000);
  const wrong = lastOf(await ask({ type: 'select-mask', partId: bodyId, mask: { data: new ArrayBuffer(100), width: 10, height: 10 }, op: 'replace' }));
  check('handler select-mask: 大きさが違えば error', wrong.type === 'error' && wrong.code === 'engine_failed');
  const br = stateOf(await ask({ type: 'brush', partId: bodyId, stroke: { mode: 'erase', radius: 10, hardness: 1, points: [150, 220] } }));
  check('handler brush: 消す', br.state.parts[0].area < mk.state.parts[0].area);
  const sub = stateOf(await ask({ type: 'subtract-above', partId: bodyId }));
  check('handler subtract-above', sub.state.parts[0].area <= br.state.parts[0].area);
  const upd = stateOf(await ask({ type: 'update-part', partId: hairId, name: '前髪', visible: false }));
  check('handler update-part', upd.state.parts.find((p) => p.id === hairId)!.name === '前髪' && !upd.state.parts.find((p) => p.id === hairId)!.visible);
  const mv = stateOf(await ask({ type: 'move-part', partId: bodyId, toIndex: 0 }));
  check('handler move-part', mv.state.parts[0].id === bodyId);
  const rest = stateOf(await ask({ type: 'rest-to-part', name: '残り' }));
  const restPart = rest.state.parts[rest.state.parts.length - 1];
  check('handler rest-to-part: 一番奥に入れる・rest が 0 近くに', restPart.name === '残り' && rest.activeId === restPart.id && rest.state.rest < 0.001, `rest ${rest.state.rest}`);
  const restAgain = stateOf(await ask({ type: 'rest-to-part', name: '残り' }));
  check('handler rest-to-part: 残りが無ければ note・パーツは増えない', restAgain.state.note !== undefined && restAgain.state.parts.length === rest.state.parts.length);
  const cl = stateOf(await ask({ type: 'clear' }));
  check('handler clear', cl.state.parts.length === 0 && cl.state.canUndo);
  const un = stateOf(await ask({ type: 'undo' }));
  check('handler undo: 戻る・canRedo', un.state.parts.length === rest.state.parts.length && un.state.canRedo);
  const re = stateOf(await ask({ type: 'redo' }));
  check('handler redo', re.state.parts.length === 0 && !re.state.canRedo);
  const manyUndo: PartsReply[] = [];
  for (let i = 0; i < 40; i++) manyUndo.push(...(await ask({ type: 'undo' })));
  check('handler undo: 戻し切っても落ちない（canUndo false）', stateOf(manyUndo).state.canUndo === false && stateOf(manyUndo).state.parts.length === 0);
  while (stateOf(await ask({ type: 'redo' })).state.canRedo) { /* 進める */ }
  // auto・candidates
  stateOf(await ask({ type: 'clear' }));
  const autoR = await ask({ type: 'auto', options: AUTO_DEFAULT });
  const autoS = stateOf(autoR);
  check('handler auto: 候補をパーツにする・note・progress が先に出る', autoS.state.parts.length >= 3 && autoS.state.note === `候補を ${autoS.state.parts.length} 個出しました` && autoR[0].type === 'progress' && autoS.state.parts.every((p) => p.kind === 'custom'), autoS.state.note);
  check('handler auto: 名前は候補 1…・先頭の候補が activeId・先頭の候補が一番奥（一番大きい）', autoS.state.parts[autoS.state.parts.length - 1].name === '候補 1' && autoS.activeId === autoS.state.parts[autoS.state.parts.length - 1].id);
  stateOf(await ask({ type: 'clear' }));
  const cb = new Uint8Array(20 * 10).fill(255);
  const candR = stateOf(await ask({ type: 'candidates', masks: [{ x: 100, y: 180, width: 20, height: 10, data: cb.buffer as ArrayBuffer }, { x: 150, y: 200, width: 10, height: 10, data: new Uint8Array(100).fill(255).buffer as ArrayBuffer }, { x: 0, y: 0, width: 2, height: 2, data: new ArrayBuffer(1) }] }));
  check('handler candidates: それぞれ新しいパーツ（壊れた物は捨てる）', candR.state.parts.length === 2 && candR.state.note === '候補を 2 個出しました' && candR.state.parts[1].name === '候補 1' && candR.state.parts[1].bbox?.x === 100);
  // overlay・cut・export
  const ovR = lastOf(await ask({ type: 'overlay', options: { mode: 'tint', opacity: 0.5 }, activeId: null }, (t) => { void t; }));
  check('handler overlay: 絵の返事（履歴に積まない）', ovR.type === 'overlay' && ovR.image !== null && ovR.image.width === 300 && ovR.image.data.byteLength === 300 * 300 * 4);
  const noOv = lastOf(await ask({ type: 'overlay', options: { mode: 'none', opacity: 0.5 }, activeId: null }));
  check('handler overlay: none は image null', noOv.type === 'overlay' && noOv.image === null);
  // 連打: 先に出した方は飛ばす（返事は最後の分だけ）
  const bursts: PartsReply[] = [];
  const idA = ++reqId, idB = ++reqId;
  const pa = hnd.handle({ id: idA, type: 'overlay', options: { mode: 'tint', opacity: 0.5 }, activeId: null }, (r) => bursts.push(r));
  const pb = hnd.handle({ id: idB, type: 'overlay', options: { mode: 'tint', opacity: 0.3 }, activeId: null }, (r) => bursts.push(r));
  await Promise.all([pa, pb]);
  check('handler overlay: 連打は最後の 1 つだけ返事する', bursts.length === 1 && bursts[0].id === idB, bursts.map((b) => b.id).join());
  // cut
  stateOf(await ask({ type: 'clear' }));
  const hp = stateOf(await ask({ type: 'add-part', name: '', kind: 'head' })).activeId!;
  stateOf(await ask({ type: 'select-lasso', partId: hp, points: [90, 40, 210, 40, 210, 160, 90, 160], op: 'replace' }));
  const bp = stateOf(await ask({ type: 'add-part', name: '', kind: 'body' })).activeId!;
  stateOf(await ask({ type: 'select-lasso', partId: bp, points: [80, 150, 220, 150, 220, 290, 80, 290], op: 'replace' }));
  stateOf(await ask({ type: 'move-part', partId: bp, toIndex: 1 }));
  const cutR = lastOf(await ask({ type: 'cut', partId: bp, trim: true, exclusive: false }));
  const cutEx = lastOf(await ask({ type: 'cut', partId: bp, trim: true, exclusive: true }));
  check('handler cut: 切り出し・位置', cutR.type === 'cut' && cutR.x === 80 && cutR.y === 150 && cutR.image.width === 140);
  const aAt = (r: PartsReply, gx: number, gy: number) => (r.type === 'cut' ? new Uint8ClampedArray(r.image.data)[((gy - r.y) * r.image.width + (gx - r.x)) * 4 + 3] : -1);
  check('handler cut: exclusive は手前の分（頭と重なる所）を抜く', aAt(cutR, 150, 155) > 0 && aAt(cutEx, 150, 155) === 0 && aAt(cutEx, 150, 200) > 0, `${aAt(cutR, 150, 155)} → ${aAt(cutEx, 150, 155)}`);
  const cutBad = lastOf(await ask({ type: 'cut', partId: 'nope', trim: true, exclusive: false }));
  check('handler cut: 無い id は error', cutBad.type === 'error' && cutBad.code === 'internal');
  const expR = await ask({ type: 'export', name: 'toon.png', options: PARTS_EXPORT_DEFAULT });
  const ex = lastOf(expR);
  check('handler export: files（ArrayBuffer）・manifest・progress', ex.type === 'export' && ex.files.some((f) => f.name === 'toon-parts.psd') && ex.files.every((f) => f.data instanceof ArrayBuffer) && ex.manifest.parts.length === 2 && expR.some((r) => r.type === 'progress'), ex.type === 'export' ? ex.files.map((f) => f.name).join() : '');
  const sv = await ask({ type: 'export', name: 'toon.png', options: { ...PARTS_EXPORT_DEFAULT, svg: true } });
  const sx = lastOf(sv);
  check('handler export: SVG は入らない（manifest に名前だけ）', sx.type === 'export' && !sx.files.some((f) => f.name.startsWith('svg/')) && sx.manifest.parts[0].files.svg !== undefined);
  // 大きさの検査・例外
  const bigOpen = lastOf(await ask({ type: 'open', image: { data: new ArrayBuffer(8), width: 5000, height: 5000 } }));
  check('handler open: 1,600 万画素超は too_large', bigOpen.type === 'error' && bigOpen.code === 'too_large');
  const badLen = lastOf(await ask({ type: 'open', image: { data: new ArrayBuffer(8), width: 4, height: 4 } }));
  check('handler open: データの長さが合わなければ error', badLen.type === 'error');
  const keepBefore = stateOf(await ask({ type: 'update-part', partId: 'none', visible: true })).state.parts.length;
  const keepFail = lastOf(await ask({ type: 'open', image: { data: new ArrayBuffer(8), width: 4, height: 4 } }));
  const keepAfter = stateOf(await ask({ type: 'update-part', partId: 'none', visible: true })).state.parts.length;
  check('handler: open が失敗しても、それまでの状態は残る', keepFail.type === 'error' && keepBefore > 0 && keepBefore === keepAfter, `${keepBefore} → ${keepAfter}`);
  // 0×0・1×1
  const z = stateOf(await open({ data: new Uint8ClampedArray(0), width: 0, height: 0 }));
  check('handler: 0×0 でも open・add・auto が落ちない', z.state.parts.length === 0 && stateOf(await ask({ type: 'add-part', name: '', kind: 'eye' })).state.parts.length === 1 && stateOf(await ask({ type: 'auto', options: AUTO_DEFAULT })).state.parts.length === 1);
  const one = stateOf(await open(make(1, 1, () => [9, 9, 9, 255])));
  check('handler: 1×1', one.state.rest === 1 && stateOf(await ask({ type: 'rest-to-part', name: '全部' })).state.parts[0].area === 1);
}


// ================================================================== 手直し（背景・線の壁・なめらかさ・非表示）
{
  // 1. 背景: 不透明の絵の外周の半分以上に接する候補は外す
  const onWhite = make(300, 300, (x, y) => { const p = px(img, x, y); return p[3] === 0 ? [255, 255, 255, 255] : p; });
  const cw = autoCandidates(onWhite, AUTO_DEFAULT);
  check('autoCandidates: 白地の絵で背景が候補に入らない', cw.length >= 3 && cw.every((c) => at(c.mask, 3, 3) === 0 && at(c.mask, 296, 296) === 0 && c.share < 0.5), `${cw.length} 個 ${cw.map((c) => (c.share * 100).toFixed(0)).join(',')}%`);
  const bands = make(120, 120, (x) => (x < 40 ? [200, 30, 30, 255] : x < 80 ? [30, 200, 30, 255] : [30, 30, 200, 255]));
  const cb = autoCandidates(bands, AUTO_DEFAULT);
  check('autoCandidates: 画面いっぱいの絵（外周の半分に接する面が無い）は何も外さない', cb.length === 3);
  const half = make(120, 120, (x) => (x < 60 ? [200, 30, 30, 255] : [30, 30, 200, 255]));
  check('autoCandidates: 全部が背景扱いになるときは何も外さない', autoCandidates(half, AUTO_DEFAULT).length === 2);
  check('autoCandidates: 透明の絵では今までどおり（背景を外す処理で何も消えない）', autoCandidates(img, AUTO_DEFAULT).length >= 3);

  // 2. 主線は壁: 同じ色でも線で隔てられていれば別の候補・線と同じ暗さの広い面は面として残る
  const twin = make(120, 60, (x, y) => {
    if (y < 10 || y >= 50) return BG;
    if (x >= 58 && x < 61) return [...BLACK, 255];
    if (x >= 10 && x < 110) return [210, 60, 60, 255];
    return BG;
  });
  const ct = autoCandidates(twin, { max: 12, minShare: 0.005 });
  const left = ct.findIndex((c) => at(c.mask, 30, 30) > 0), right = ct.findIndex((c) => at(c.mask, 90, 30) > 0);
  check('autoCandidates: 同じ色の 2 つの面が線で隔てられていれば別の候補', left >= 0 && right >= 0 && left !== right, `${left} ${right}`);
  const darkArea = make(120, 60, (x, y) => {
    if (y < 10 || y >= 50 || x < 10 || x >= 110) return BG;
    return x < 60 ? [...BLACK, 255] : [40, 120, 220, 255];
  });
  const cd = autoCandidates(darkArea, { max: 12, minShare: 0.005 });
  const dk = cd.find((c) => at(c.mask, 30, 30) > 0);
  check('autoCandidates: 線と同じ暗さの広い面は面として残る（輪郭だけの候補にならない）', dk !== undefined && dk.share > 0.35 && at(dk.mask, 15, 15) > 0 && at(dk.mask, 55, 45) > 0 && at(dk.mask, 90, 30) === 0, dk ? `share ${dk.share.toFixed(2)}` : '候補なし');

  // 3. 色の面のなめらかさ
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const rough = make(200, 200, (x, y) => {
    if (Math.hypot(x - 100, y - 100) < 25) return [30, 30, 30, 255]; // 大きい穴（目のような別の面）
    if (x >= 170 && x < 180 && y >= 20 && y < 30) return [150, 100, 60, 255]; // 同じ色の離れ小島（10×10）
    if (x >= 150 && x < 190 && y >= 15 && y < 35) return [20, 20, 200, 255]; // 島の背景
    return rnd() < 0.04 ? [60, 40, 20, 255] : [150, 100, 60, 255];
  });
  const raw = floodSelect(rough, 20, 20, { tolerance: 8, contiguous: true, includeLines: false });
  let pinholes = 0, expectedFilled = 0;
  for (let y = 5; y < 195; y++) for (let x = 5; x < 145; x++) if (Math.hypot(x - 100, y - 100) > 30) { expectedFilled++; if (at(raw, x, y) === 0) pinholes++; }
  check('floodSelect: ざらつきの穴が埋まる', pinholes === 0 && expectedFilled > 20000, `残った穴 ${pinholes}`);
  check('floodSelect: 大きい穴（目のような別の面）は残る', at(raw, 100, 100) === 0 && at(raw, 90, 100) === 0 && at(raw, 100, 80) === 0);
  const globalSel = floodSelect(rough, 20, 20, { tolerance: 8, contiguous: false, includeLines: false });
  check('floodSelect: contiguous = false では飛び地（10×10）が残る', at(globalSel, 175, 25) === 255 && at(globalSel, 172, 22) === 255);
  check('floodSelect: contiguous = true では別の面の中の島は選ばれない', at(raw, 175, 25) === 0);
  // 整形は、選ばれていた画素を 1 つも落とさない（1 画素の突起も、細い線の端も）
  const spike = make(60, 40, (x, y) => (x >= 10 && x < 40 && y >= 10 && y < 30) || (y === 20 && x === 40) ? [100, 150, 100, 255] : [250, 250, 250, 255]);
  const sp = floodSelect(spike, 20, 20, { tolerance: 5, contiguous: true, includeLines: false });
  check('floodSelect: 選ばれていた 1 画素の突起は落とさない', at(sp, 40, 20) === 255 && at(sp, 39, 20) === 255 && count(sp) === 30 * 20 + 1);
  // 面の縁は元の面から広がらない（閉じる処理で他の色へはみ出さない）
  const edge = make(60, 40, (x) => (x < 30 ? [100, 150, 100, 255] : [250, 250, 250, 255]));
  const es = floodSelect(edge, 10, 20, { tolerance: 5, contiguous: true, includeLines: false });
  check('floodSelect: なめらかにしても、他の色の画素へはみ出さない', at(es, 29, 20) === 255 && at(es, 30, 20) === 0 && count(es) === 30 * 40);

  // 4. 手前で抜く: 非表示のパーツは無い物（cut）
  const hnd = createPartsHandler({ encodePng });
  const rr: PartsReply[] = [];
  const send = async (req: Record<string, unknown>) => { rr.length = 0; await hnd.handle({ id: rr.length + 1, ...req } as unknown as PartsRequest, (r) => rr.push(r)); return rr[rr.length - 1]; };
  await send({ type: 'open', image: { data: new Uint8ClampedArray(img.data).buffer, width: 300, height: 300 } });
  const bid = ((await send({ type: 'add-part', name: '', kind: 'body' })) as { activeId?: string }).activeId!;
  await send({ type: 'select-lasso', partId: bid, points: [80, 150, 220, 150, 220, 290, 80, 290], op: 'replace' });
  const hid2 = ((await send({ type: 'add-part', name: '', kind: 'head' })) as { activeId?: string }).activeId!;
  await send({ type: 'select-lasso', partId: hid2, points: [90, 40, 210, 40, 210, 160, 90, 160], op: 'replace' });
  const alphaCut = (r: PartsReply, gx: number, gy: number) => (r.type === 'cut' ? new Uint8ClampedArray(r.image.data)[((gy - r.y) * r.image.width + (gx - r.x)) * 4 + 3] : -1);
  const shown = await send({ type: 'cut', partId: bid, trim: true, exclusive: true });
  const hidReply = await send({ type: 'update-part', partId: hid2, visible: false });
  const hiddenFront = await send({ type: 'cut', partId: bid, trim: true, exclusive: true });
  check('handler cut: 手前が非表示なら抜かない・表示中なら抜く', alphaCut(shown, 150, 155) === 0 && alphaCut(hiddenFront, 150, 155) > 0, `${alphaCut(shown, 150, 155)} / ${alphaCut(hiddenFront, 150, 155)}`);
  const areaBefore = hidReply.type === 'state' ? hidReply.state.parts.find((p) => p.id === bid)!.area : -1;
  const sub = await send({ type: 'subtract-above', partId: bid });
  const areaAfter = sub.type === 'state' ? sub.state.parts.find((p) => p.id === bid)!.area : -2;
  check('handler subtract-above: 手前が非表示なら何も抜かない', areaBefore > 15000 && areaBefore === areaAfter, `${areaBefore} → ${areaAfter}`);
}


// ================================================================== レビュー指摘の手直し
{
  let seed = 777;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const naiveFull = (pm: PartMask, W: number, H: number): Uint8Array => { const o = new Uint8Array(W * H); for (let y = 0; y < pm.height; y++) for (let x = 0; x < pm.width; x++) { const gx = pm.x + x, gy = pm.y + y; if (gx >= 0 && gy >= 0 && gx < W && gy < H) o[gy * W + gx] = pm.data[y * pm.width + x]; } return o; };
  const randMask = (W: number, H: number, sparse = false): PartMask => {
    const w = 1 + rnd(12), h = 1 + rnd(12), x = rnd(W + 6) - 3, y = rnd(H + 6) - 3;
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = sparse && rnd(3) === 0 ? 0 : [0, 100, 128, 255][rnd(4)];
    return tighten(data, x, y, w, h);
  };
  // 1. ブラシ: 既存マスクの左・右・上・下・斜め・接するだけの筆を、全面の applyStrokes と突き合わせる
  const { applyStrokes } = await import('../src/cutout/mask.ts');
  const W = 60, H = 50;
  const al = new Uint8Array(W * H).fill(255);
  let bad = 0, ran = 0, thrown = '';
  const maskPm = rect(30, 20, 15, 12, 255);
  const strokes: number[][] = [[5, 25], [55, 25], [35, 3], [35, 47], [5, 3], [55, 47], [29, 26], [45, 26], [37, 19], [37, 32]];
  for (let k = 0; k < 400; k++) {
    const pts = k < 20 ? strokes[k % strokes.length] : [rnd(W + 20) - 10, rnd(H + 20) - 10, rnd(W + 20) - 10, rnd(H + 20) - 10];
    const st = { mode: (k % 2 ? 'erase' : 'restore') as 'erase' | 'restore', radius: 1 + rnd(6), hardness: [0, 0.5, 1][rnd(3)], points: pts };
    const start = k % 3 === 0 ? EMPTY_MASK : k % 3 === 1 ? maskPm : randMask(W, H);
    let state = createState(W, H);
    const pp = addPart(state, { kind: 'custom', mask: start }); state = pp.state;
    try {
      const out = brushPart(state, pp.id, st, al).parts[0].mask;
      const ref = applyStrokes({ data: naiveFull(start, W, H), width: W, height: H }, [st], st.mode === 'restore' ? { data: new Uint8Array(W * H).fill(255), width: W, height: H } : undefined);
      if (!sameBytes(expandMask(out, W, H).data, ref.data)) bad++;
      ran++;
    } catch (e) { thrown = String(e); bad++; }
  }
  check('brushPart: 既存マスクと交わらない筆を含む 400 通りが、全面の applyStrokes と画素単位で一致・例外なし', bad === 0 && ran === 400, `${bad} 件ずれ ${thrown}`);
  const crash = brushPart(addPart(createState(300, 200), { kind: 'custom', mask: rect(150, 40, 100, 90) }).state, 'p1', { mode: 'restore', radius: 3, hardness: 1, points: [10, 60, 15, 62] }, new Uint8Array(300 * 200).fill(255));
  check('brushPart: マスク（x=150..249）の左を x=10..15 でなぞっても例外にならない', at(crash.parts[0].mask, 12, 61) === 255 && at(crash.parts[0].mask, 200, 80) === 255);

  // combine・expandMask・clipMask を全面の素朴な計算と突き合わせる
  let cb = 0, ce = 0, cc = 0;
  for (let k = 0; k < 400; k++) {
    const a = randMask(W, H, true), b = randMask(W, H, true);
    const a5 = { ...a, x: a.x + 5, y: a.y + 5 }, b5 = { ...b, x: b.x + 5, y: b.y + 5 };
    const fa = naiveFull(a5, 400, 400), fb = naiveFull(b5, 400, 400);
    for (const op of ['add', 'subtract', 'replace'] as const) {
      const exp = new Uint8Array(400 * 400);
      for (let i = 0; i < exp.length; i++) exp[i] = op === 'add' ? Math.max(fa[i], fb[i]) : op === 'subtract' ? Math.min(fa[i], 255 - fb[i]) : fb[i];
      const r = combine(a5, b5, op);
      const got = naiveFull(r, 400, 400);
      const edges = (): boolean => { let t = false, bt = false, l = false, rt = false; for (let x = 0; x < r.width; x++) { if (r.data[x]) t = true; if (r.data[(r.height - 1) * r.width + x]) bt = true; } for (let y = 0; y < r.height; y++) { if (r.data[y * r.width]) l = true; if (r.data[y * r.width + r.width - 1]) rt = true; } return t && bt && l && rt; };
      const tight = r.width === 0 ? r.height === 0 && r.data.length === 0 : edges();
      if (!sameBytes(got, exp) || !tight) cb++;
    }
    const clipped = clipMask(a, W, H);
    const e1 = expandMask(a, W, H);
    if (!sameBytes(naiveFull(clipped, W, H), e1.data)) cc++;
    if (!sameBytes(e1.data, (() => { const o = new Uint8Array(W * H); for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) { const gx = a.x + x, gy = a.y + y; if (gx >= 0 && gy >= 0 && gx < W && gy < H) o[gy * W + gx] = a.data[y * a.width + x]; } return o; })())) ce++;
  }
  check('combine（add・subtract・replace）: 400 通りが全面の素朴な計算と一致・結果は外接矩形に切れている', cb === 0, `${cb} 件ずれ`);
  check('clipMask: 400 通りが素朴な切り取りと一致', cc === 0, `${cc} 件ずれ`);
  check('expandMask: 400 通りが素朴な展開と一致', ce === 0, `${ce} 件ずれ`);
  check('clipMask: 絵の中でも全部 0 のマスクは EMPTY_MASK', clipMask(rect(2, 2, 3, 3, 0), 10, 10).width === 0);

  // 2. 整形は選んだ画素を落とさない（1 画素幅の線）
  const thin = (len: number, vertical = false) => make(40, 40, (x, y) => ((vertical ? x === 20 && y >= 10 && y < 10 + len : y === 20 && x >= 10 && x < 10 + len) ? [10, 10, 10, 255] : [240, 240, 240, 255]));
  const ropts = { tolerance: 5, contiguous: true, includeLines: false };
  check('floodSelect: 幅 1 画素の線（長さ 10）が欠けない', count(floodSelect(thin(10), 10, 20, ropts)) === 10 && count(floodSelect(thin(10, true), 20, 10, ropts)) === 10);
  check('floodSelect: 幅 1 画素の線（長さ 3・1）が欠けない', count(floodSelect(thin(3), 10, 20, ropts)) === 3 && count(floodSelect(thin(1), 10, 20, ropts)) === 1);
  const dark = floodSelect(thin(10), 10, 20, { ...ropts, contiguous: false });
  check('floodSelect: contiguous = false でも欠けない', count(dark) === 10);
  // 整形の前に選ばれていた画素は 1 つも落ちない（ざらつきの絵で、整形なし相当の素朴な塗りつぶしと突き合わせる）
  let seed2 = 99;
  const r2 = () => { seed2 = (seed2 * 1103515245 + 12345) & 0x7fffffff; return seed2 / 0x7fffffff; };
  const noisy = make(80, 80, () => (r2() < 0.3 ? [20, 20, 20, 255] : [200, 200, 200, 255]));
  const noisySel = floodSelect(noisy, 0, 0, { tolerance: 5, contiguous: true, includeLines: false });
  const naive = new Uint8Array(80 * 80);
  { const st: number[] = []; const first = 0; const c0 = noisy.data[0]; st.push(first); naive[first] = 1; while (st.length) { const p = st.pop()!; const x = p % 80, y = (p - x) / 80; for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) { if (nx < 0 || ny < 0 || nx >= 80 || ny >= 80) continue; const q = ny * 80 + nx; if (!naive[q] && Math.abs(noisy.data[q * 4] - c0) < 20) { naive[q] = 1; st.push(q); } } } }
  let dropped = 0;
  for (let i = 0; i < naive.length; i++) if (naive[i] && at(noisySel, i % 80, (i / 80) | 0) === 0) dropped++;
  check('floodSelect: 整形の前に選ばれていた画素を 1 つも落とさない（ざらつきの絵）', dropped === 0, `${dropped} 画素`);

  // 3. 閉じる半径の上限 3・穴埋めの上限は絵の大きさに合わせる
  const stripe = make(2600, 60, (x) => (x >= 1000 && x < 1008 ? [200, 30, 30, 255] : [30, 160, 60, 255]));
  const sg = floodSelect(stripe, 10, 30, { tolerance: 5, contiguous: false, includeLines: false });
  check('floodSelect: 4000px 級の絵でも、幅 8 画素の別の色の線は飲まない（閉じる半径は 3 まで）', at(sg, 1003, 30) === 0 && at(sg, 1000, 30) === 0 && at(sg, 999, 30) === 255 && at(sg, 1008, 30) === 255);
  const tiny = make(30, 30, (x, y) => (Math.hypot(x - 15, y - 15) < 14 ? (x >= 8 && x < 18 && y >= 10 && y < 20 ? [20, 20, 20, 255] : [240, 200, 170, 255]) : [0, 0, 0, 0]));
  const ts = floodSelect(tiny, 5, 15, { tolerance: 8, contiguous: true, includeLines: false });
  check('floodSelect: 30×30 の顔の 10×10 の目は埋まらない', at(ts, 12, 14) === 0 && at(ts, 5, 15) === 255);

  // 5. kind の検査
  check('addPart・updatePart: kind は Object.hasOwn で調べる（constructor・toString を通さない）',
    addPart(createState(1, 1), { kind: 'constructor' as never }).state.parts[0].kind === 'custom'
    && updatePart(addPart(createState(1, 1), { kind: 'eye' }).state, 'p1', { kind: 'toString' as never }).parts[0].kind === 'eye');
}

{
  const hnd = createPartsHandler({ encodePng });
  let rid = 0;
  const call = async (req: Record<string, unknown>): Promise<PartsReply[]> => { const out: PartsReply[] = []; await hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r)); return out; };
  const stateR = (rs: PartsReply[]) => { const r = rs[rs.length - 1]; if (r.type !== 'state') throw new Error('state でない ' + JSON.stringify(r).slice(0, 100)); return r; };
  await call({ type: 'open', image: { data: new Uint8ClampedArray(img.data).buffer, width: 300, height: 300 } });
  // 4. 全部 0 の候補は捨てる
  const zeros = { x: 10, y: 10, width: 5, height: 5, data: new ArrayBuffer(25) };
  const ok = { x: 100, y: 180, width: 10, height: 10, data: new Uint8Array(100).fill(255).buffer };
  const c1 = stateR(await call({ type: 'candidates', masks: [zeros, ok] }));
  check('handler candidates: 全部 0 のマスクは捨てる（note の数も合う）', c1.state.parts.length === 1 && c1.state.note === '候補を 1 個出しました', c1.state.note);
  await call({ type: 'clear' });
  const c0 = stateR(await call({ type: 'candidates', masks: [zeros] }));
  check('handler candidates: 全部 0 だけなら幽霊パーツを作らない', c0.state.parts.length === 0 && c0.state.note === '候補を出せませんでした', c0.state.note);
  // 6. cancel
  const slow = createPartsHandler({ encodePng: async (im) => { await new Promise((r) => setTimeout(r, 5)); return encodePng(im); } });
  const run = (h: ReturnType<typeof createPartsHandler>, req: Record<string, unknown>, out: PartsReply[]) => h.handle(req as unknown as PartsRequest, (r) => out.push(r));
  await run(slow, { id: 1, type: 'open', image: { data: new Uint8ClampedArray(img.data).buffer, width: 300, height: 300 } }, []);
  await run(slow, { id: 2, type: 'auto', options: AUTO_DEFAULT }, []);
  const exp: PartsReply[] = [], cancelOut: PartsReply[] = [];
  const pe = run(slow, { id: 10, type: 'export', name: 'x.png', options: { ...PARTS_EXPORT_DEFAULT, svg: false } }, exp);
  await new Promise((r) => setTimeout(r, 8));
  await run(slow, { id: 11, type: 'cancel', target: 10 }, cancelOut);
  await pe;
  const last = exp[exp.length - 1];
  check('handler cancel: 走っている export を止める（error cancelled・cancel 自身は返事なし）', last.type === 'error' && last.code === 'cancelled' && !exp.some((r) => r.type === 'export') && cancelOut.length === 0, JSON.stringify(last).slice(0, 80));
  const autoOut: PartsReply[] = [];
  const pa = run(slow, { id: 20, type: 'auto', options: AUTO_DEFAULT }, autoOut);
  await run(slow, { id: 21, type: 'cancel', target: 20 }, []);
  await pa;
  const la = autoOut[autoOut.length - 1];
  check('handler cancel: auto も合間に止まる（状態は変わらない）', la.type === 'error' && la.code === 'cancelled');
  const selOut: PartsReply[] = [];
  const ps = run(slow, { id: 30, type: 'select-region', partId: 'p1', x: 130, y: 135, op: 'replace', options: REGION_DEFAULT }, selOut);
  await run(slow, { id: 31, type: 'cancel', target: 30 }, []);
  await ps;
  check('handler cancel: select-region も止まる', selOut[selOut.length - 1].type === 'error' && (selOut[selOut.length - 1] as { code?: string }).code === 'cancelled');
  const none: PartsReply[] = [];
  await run(slow, { id: 40, type: 'cancel', target: 9999 }, none);
  await run(slow, { id: 41, type: 'cancel', target: 10 }, none);
  check('handler cancel: 無い・終わった id には何もしない', none.length === 0);
  // 最後の PNG のエンコード中に中止が来ても cancelled
  let calls = 0;
  let h2!: ReturnType<typeof createPartsHandler>;
  const total2 = 2;
  h2 = createPartsHandler({ encodePng: async (im) => { calls++; if (calls === total2) await h2.handle({ id: 91, type: 'cancel', target: 90 }, () => {}); return encodePng(im); } });
  await run(h2, { id: 80, type: 'open', image: { data: new Uint8ClampedArray(img.data).buffer, width: 300, height: 300 } }, []);
  await run(h2, { id: 81, type: 'candidates', masks: [{ x: 110, y: 60, width: 50, height: 50, data: new Uint8Array(2500).fill(255).buffer }, { x: 100, y: 160, width: 60, height: 60, data: new Uint8Array(3600).fill(255).buffer }] }, []);
  const lastOut: PartsReply[] = [];
  await run(h2, { id: 90, type: 'export', name: 'x.png', options: { png: true, svg: false, psd: false, json: false, csv: false, trim: true, exclusive: false, onlyVisible: true } }, lastOut);
  const ll = lastOut[lastOut.length - 1];
  check('handler cancel: 最後の PNG のエンコード中に中止が来ても cancelled', ll.type === 'error' && ll.code === 'cancelled' && calls >= 1, JSON.stringify(ll).slice(0, 80));
  const unk = await call({ type: 'frobnicate' });
  check('handler: 知らない type は error（internal）を返す', unk.length === 1 && unk[0].type === 'error' && unk[0].code === 'internal');
}

{
  // 7. client の code・/result が JSON の場合と PNG の場合
  const BASE = 'http://127.0.0.1:8765';
  const png8 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const mk = (routes: Record<string, () => Response>): typeof fetch => (async (input: RequestInfo | URL, init: RequestInit = {}) => { const u = new URL(String(input)); const h = routes[`${init.method ?? 'GET'} ${u.pathname}`]; return h ? h() : new Response('{}', { status: 404 }); }) as typeof fetch;
  const J = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
  const errc = async (f: () => Promise<unknown>) => { try { await f(); return 'ok'; } catch (e) { return e instanceof PartsError ? e.code : '?'; } };
  const png = new Blob([png8]);
  check('client installModel: 409 install_busy → install_busy', await errc(() => installModel('m', { baseUrl: BASE, fetch: mk({ 'POST /api/models/m/install': () => J({ error: { code: 'install_busy', message: '入れている途中' } }, 409) }) })) === 'install_busy');
  check('client installModel: 409（本文なし）も install_busy', await errc(() => installModel('m', { baseUrl: BASE, fetch: mk({ 'POST /api/models/m/install': () => new Response('', { status: 409 }) }) })) === 'install_busy');
  check('client: queue_full → busy', await errc(() => openSession(png, { baseUrl: BASE, fetch: mk({ 'POST /api/segment/session': () => J({ error: { code: 'queue_full', message: '混んでいます' } }, 429) }) })) === 'busy');
  const sessJob = (result: () => Response) => mk({ 'POST /api/segment/session': () => J({ job_id: 'a' }, 202), 'GET /api/jobs/a': () => J({ job_id: 'a', state: 'done', progress: 1, stage: '', error: null }), 'GET /api/jobs/a/result': result });
  check('client openSession: /result が PNG（JSON でない）なら ai_unavailable', await errc(() => openSession(png, { baseUrl: BASE, fetch: sessJob(() => new Response(png8, { headers: { 'content-type': 'image/png' } })) })) === 'ai_unavailable');
  check('client openSession: /result の JSON が足りなければ ai_unavailable', await errc(() => openSession(png, { baseUrl: BASE, fetch: sessJob(() => J({ session: 5 })) })) === 'ai_unavailable');
  const autoJob = (result: () => Response) => mk({ 'POST /api/segment/auto': () => J({ job_id: 'b' }, 202), 'GET /api/jobs/b': () => J({ job_id: 'b', state: 'done', progress: 1, stage: '', error: null }), 'GET /api/jobs/b/result': result });
  const sess = { id: 's', width: 4, height: 4, engine: 'e', ms: 1 };
  const au = await autoSegment(sess, 5, { baseUrl: BASE, fetch: autoJob(() => new Response(png8, { headers: { 'content-type': 'image/png', 'x-assetmaker-info': '{"count":3,"ms":9}' } })) });
  check('client autoSegment: /result が PNG（content-type 付き）なら labels と count', au.labels.size === 8 && au.count === 3);
  const au2 = await autoSegment(sess, 5, { baseUrl: BASE, fetch: autoJob(() => J({ note: 'json でも落ちない' })) });
  check('client autoSegment: /result が JSON でも落ちない（Blob として返す・count 0）', au2.labels.size > 0 && au2.count === 0);
}

// ================================================================== 大きい絵・性能
{
  // 1,600 万画素（4000×4000）: 落ちないこと・時間を測る
  const W = 4000, H = 4000;
  const big = make(W, H, (x, y) => (Math.hypot(x - 2000, y - 2000) < 1500 ? [200, 120, 60, 255] : [30, 40, 50, 255]));
  const bigAlpha = alphaOf(big);
  let sel: PartMask = EMPTY_MASK;
  const tFlood = ms(() => { sel = floodSelect(big, 2000, 2000, { tolerance: 10, contiguous: true, includeLines: false }); });
  check('1,600 万画素: floodSelect', count(sel) > 7_000_000, `${tFlood.toFixed(0)} ms・${count(sel)} 画素`);
  const tFlat = ms(() => floodSelect(make(1300, 1300, (x, y) => [x % 7 < 3 ? 200 : 40, y % 5 < 2 ? 100 : 60, 90, 255]), 650, 650, REGION_DEFAULT));
  const f1300 = make(1300, 1300, (x, y) => (Math.hypot(x - 650, y - 650) < 500 ? [200, 120, 60, 255] : [30, 40, 50, 255]));
  const t1300 = ms(() => floodSelect(f1300, 650, 650, { tolerance: 10, contiguous: true, includeLines: false }));
  console.log(`      floodSelect 1300×1300: ${t1300.toFixed(0)} ms（目安 60 ms）・縞の絵 ${tFlat.toFixed(0)} ms`);
  let st = createState(W, H);
  const p = addPart(st, { kind: 'body' }); st = p.state;
  const tApply = ms(() => { st = applySelection(st, p.id, sel, 'replace'); });
  const tBrush = ms(() => { st = brushPart(st, p.id, { mode: 'erase', radius: 100, hardness: 0.5, points: [1500, 1500, 2500, 2500] }, bigAlpha); });
  const tRest = ms(() => restMask(st, bigAlpha));
  const tSnap = ms(() => snapshot(st, bigAlpha, { canUndo: false, canRedo: false }));
  const tLasso = ms(() => lassoSelect(W, H, [100, 100, 3900, 100, 3900, 3900, 100, 3900]));
  let ov: RGBAImage | null = null;
  const tOv = ms(() => { ov = renderOverlay(st, bigAlpha, { mode: 'tint', opacity: 0.45 }, p.id); });
  check('1,600 万画素: apply・brush・restMask・snapshot・lasso・overlay が通る', ov !== null && (ov as RGBAImage).width * (ov as RGBAImage).height <= 4_000_000, `apply ${tApply.toFixed(0)} brush ${tBrush.toFixed(0)} rest ${tRest.toFixed(0)} snapshot ${tSnap.toFixed(0)} lasso ${tLasso.toFixed(0)} overlay ${tOv.toFixed(0)} ms`);
  let cutRes: { image: RGBAImage } | null = null;
  const tCut = ms(() => { cutRes = cutPart(big, st.parts[0], { trim: true }); });
  check('1,600 万画素: cutPart（trim）', cutRes !== null && (cutRes as { image: RGBAImage }).image.width > 2000, `${tCut.toFixed(0)} ms`);
  const tCombine = ms(() => combine(st.parts[0].mask, rect(0, 0, 4000, 4000), 'add'));
  console.log(`      combine（大きいマスク + 全面）: ${tCombine.toFixed(0)} ms`);
  let cands: ReturnType<typeof autoCandidates> = [];
  const tAuto = ms(() => { cands = autoCandidates(big, AUTO_DEFAULT); });
  check('1,600 万画素: autoCandidates が通る', cands.length >= 1, `${tAuto.toFixed(0)} ms・${cands.length} 個`);
  const mid = make(1300, 1300, (x, y) => {
    const a = Math.hypot(x - 650, y - 500) < 300 ? [240, 200, 170, 255] : y > 800 && x > 300 && x < 1000 ? [40, 80, 200, 255] : Math.hypot(x - 650, y - 380) < 340 && y < 340 ? [120, 70, 30, 255] : [0, 0, 0, 0];
    return Math.hypot(x - 650, y - 500) >= 297 && Math.hypot(x - 650, y - 500) < 300 ? [10, 10, 10, 255] : a;
  });
  const tMid = ms(() => autoCandidates(mid, AUTO_DEFAULT));
  console.log(`      autoCandidates 1300×1300: ${tMid.toFixed(0)} ms（目安 1500 ms）`);
  check('autoCandidates 1300×1300: 1.5 秒以内', tMid < 1500, `${tMid.toFixed(0)} ms`);
  const hnd = createPartsHandler({ encodePng });
  const rr: PartsReply[] = [];
  await hnd.handle({ id: 1, type: 'open', image: { data: big.data.buffer.slice(0) as ArrayBuffer, width: W, height: H } }, (r) => rr.push(r));
  check('1,600 万画素: handler open が通る', rr[0].type === 'state');
}

// ================================================================== 実物の絵（PNG にして目で見る）
{
  const BEAR = 'C:/Users/kuuso/AppData/Local/Temp/claude/s/225734760665/scratchpad/p678/fx/bear.png';
  const LEA = 'D:/AI/outputs/oracle/matte/20260823-114104-TMA-004-Lea.png';
  const fixDir = fileURLToPath(new URL('./fixtures/restore/', import.meta.url));
  const targets: { name: string; path: string; clicks: [string, number, number][] }[] = [];
  if (existsSync(BEAR)) targets.push({ name: 'bear', path: BEAR, clicks: [['muzzle', 480, 420], ['suit', 250, 650], ['ear', 320, 270], ['fur', 330, 380]] });
  if (existsSync(LEA)) targets.push({ name: 'lea', path: LEA, clicks: [['muzzle', 275, 270], ['suit', 80, 420], ['ear', 158, 125], ['fur', 210, 170], ['dark-suit', 330, 280]] });
  for (const f of existsSync(fixDir) ? readdirSync(fixDir).filter((n) => n.endsWith('.png') && n !== 'full-t-cugan2.png' && n !== 'esrgan-anime-4x.png') : []) targets.push({ name: 'fx-' + f.replace('.png', ''), path: resolve(fixDir, f), clicks: [] });
  for (const t of targets) {
    const im = await loadPng(t.path);
    const al = alphaOf(im);
    const lm = lineMask(im);
    const tAuto = performance.now();
    const cs = autoCandidates(im, AUTO_DEFAULT);
    const dtAuto = performance.now() - tAuto;
    let s = createState(im.width, im.height);
    cs.forEach((c, i) => { s = addPart(s, { name: `候補 ${i + 1}`, kind: 'custom', mask: c.mask }).state; });
    const ov = renderOverlay(s, al, { mode: 'tint', opacity: 0.55 }, s.parts[s.parts.length - 1]?.id ?? null);
    // 絵の上に重ねて見せる（透明な所は市松でなく灰色）
    const view = (base: RGBAImage, layer: RGBAImage | null): RGBAImage => {
      const out = new Uint8ClampedArray(base.width * base.height * 4);
      for (let i = 0; i < base.width * base.height; i++) {
        const ba = base.data[i * 4 + 3] / 255;
        for (let k = 0; k < 3; k++) out[i * 4 + k] = base.data[i * 4 + k] * ba + 150 * (1 - ba);
        out[i * 4 + 3] = 255;
        if (layer) { const a = layer.data[i * 4 + 3] / 255; for (let k = 0; k < 3; k++) out[i * 4 + k] = layer.data[i * 4 + k] * a + out[i * 4 + k] * (1 - a); }
      }
      return { data: out, width: base.width, height: base.height };
    };
    if (ov) await writePng(`${t.name}-auto.png`, view(im, ov));
    console.log(`      ${t.name} ${im.width}×${im.height}: 候補 ${cs.length} 個（${cs.map((c) => (c.share * 100).toFixed(1)).join(' ')}%）${dtAuto.toFixed(0)} ms`);
    check(`実物 ${t.name}: 候補が出る`, cs.length >= 1);
    for (const [label, x, y] of t.clicks) {
      const tf = performance.now();
      const sel = floodSelect(im, x, y, REGION_DEFAULT, lm);
      const dt = performance.now() - tf;
      let q = createState(im.width, im.height);
      q = addPart(q, { kind: 'face', mask: sel }).state;
      const o2 = renderOverlay(q, al, { mode: 'tint', opacity: 0.6 }, q.parts[0].id);
      if (o2) await writePng(`${t.name}-flood-${label}.png`, view(im, o2));
      const cut = cutPart(im, q.parts[0], { trim: true });
      await writePng(`${t.name}-cut-${label}.png`, { data: cut.image.data, width: Math.max(1, cut.image.width), height: Math.max(1, cut.image.height) }).catch(() => {});
      console.log(`      ${t.name} ${label} (${x},${y}): 面積 ${maskArea(sel, al, im.width)}・${dt.toFixed(0)} ms`);
    }
  }
  // 書き出し一式（クマ）
  if (existsSync(BEAR)) {
    const im = await loadPng(BEAR);
    const cs = autoCandidates(im, { max: 8, minShare: 0.005 });
    let s = createState(im.width, im.height);
    cs.forEach((c, i) => { s = addPart(s, { name: `候補 ${i + 1}`, kind: 'custom', mask: c.mask }).state; });
    const r = await exportParts(im, 'bear.png', s, { ...PARTS_EXPORT_DEFAULT, exclusive: true }, { encodePng });
    check('実物 bear: 書き出し一式（PNG・PSD・json・csv）', r.files.length === cs.length + 3, r.files.map((f) => f.name).join(','));
    const psd = readPsd(r.files.find((f) => f.name.endsWith('.psd'))!.data, { useImageData: true, skipThumbnail: true });
    check('実物 bear: PSD を読み戻せる', (psd.children?.length ?? 0) === r.manifest.parts.length + 1);
  }
}

// ---- UI レビュー追従 E1～E4 ----
{
  const mk = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255).buffer as ArrayBuffer, width: w, height: h });
  const halfAlpha = (w: number, h: number) => { const d = new Uint8ClampedArray(w * h * 4).fill(255); for (let i = 0; i < w * h; i++) if (i % w >= w / 2) d[i * 4 + 3] = 0; return { data: d.buffer as ArrayBuffer, width: w, height: h }; };
  const box = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h, data: new Uint8Array(w * h).fill(255).buffer as ArrayBuffer });
  const mkH = () => {
    const hnd = createPartsHandler({ encodePng });
    let rid = 0;
    const call = async (req: Record<string, unknown>): Promise<PartsReply[]> => { const out: PartsReply[] = []; await hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r)); return out; };
    const st = (rs: PartsReply[]) => { const r = rs[rs.length - 1]; if (r.type !== 'state') throw new Error('state でない ' + JSON.stringify(r).slice(0, 100)); return r.state; };
    const send = (req: Record<string, unknown>, out: PartsReply[]) => hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r));
    return { hnd, call, st, send, last: () => rid };
  };

  // E1: open keep
  {
    const { call, st } = mkH();
    await call({ type: 'open', image: mk(40, 40) });
    await call({ type: 'candidates', masks: [box(0, 0, 20, 20), box(20, 20, 10, 10)] });
    await call({ type: 'add-part', name: '空', kind: 'eye' });
    const a = st(await call({ type: 'update-part', partId: 'p2', visible: false }));
    const kept = st(await call({ type: 'open', image: halfAlpha(40, 40), keep: true }));
    const same = kept.parts.length === a.parts.length && kept.parts.every((p, i) => { const q = a.parts[i]; return p.id === q.id && p.name === q.name && p.kind === q.kind && p.visible === q.visible && p.color === q.color && p.area === q.area || (p.id === q.id && p.name === q.name && p.kind === q.kind && p.visible === q.visible && p.color === q.color); });
    check('E1 open keep: 同じ大きさならパーツ（名前・種類・表示・色・順）を残す', same && kept.parts.length === 3, kept.parts.map((p) => p.name).join());
    check('E1 open keep: 履歴は空', !kept.canUndo && !kept.canRedo);
    check('E1 open keep: 空のパーツも位置を保つ', kept.parts[0].name === '空' && kept.parts[0].bbox === null);
    const flatBefore = a.rest;
    check('E1 open keep: rest は新しい絵で数え直す（右半分が透明なので割合が変わる）', Math.abs(kept.rest - flatBefore) > 1e-6 || kept.parts.some((p, i) => p.area !== a.parts[i].area), `${flatBefore} -> ${kept.rest}`);
    const u = await call({ type: 'undo' });
    check('E1 open keep: 戻すは何もしない', u[u.length - 1].type === 'state' && st(u).parts.length === 3);
    const diff = st(await call({ type: 'open', image: mk(30, 40), keep: true }));
    check('E1 open keep: 大きさが違えば作り直す', diff.parts.length === 0 && !diff.canUndo);
    const { call: c2, st: s2 } = mkH();
    const fresh = s2(await c2({ type: 'open', image: mk(10, 10), keep: true }));
    check('E1 open keep: 状態がなければ普通に開く', fresh.parts.length === 0);
    const { call: c3, st: s3 } = mkH();
    await c3({ type: 'open', image: mk(10, 10) });
    await c3({ type: 'add-part', name: 'x', kind: 'custom' });
    const noKeep = s3(await c3({ type: 'open', image: mk(10, 10) }));
    check('E1 keep なしは従来どおり作り直す', noKeep.parts.length === 0);
  }

  // E2: 候補の番号
  {
    const { call, st } = mkH();
    await call({ type: 'open', image: mk(60, 60) });
    const r1 = st(await call({ type: 'candidates', masks: [box(0, 0, 10, 10), box(20, 0, 10, 10), box(40, 0, 10, 10)] }));
    check('E2 note は「個」', r1.note === '候補を 3 個出しました', r1.note);
    await call({ type: 'remove-part', partId: r1.parts[1].id });
    const r2 = st(await call({ type: 'candidates', masks: [box(0, 20, 10, 10), box(20, 20, 10, 10)] }));
    const names = r2.parts.map((p) => p.name);
    check('E2 候補の名前は重ならず全部「候補 N」', new Set(names).size === names.length && names.every((n) => /^候補 \d+$/.test(n)), names.join());
    check('E2 番号は今ある最大 + 1 から', names.includes('候補 4') && names.includes('候補 5'), names.join());
    const r3 = st(await call({ type: 'auto', options: { max: 4, minShare: 0.01 } }).catch(() => [] as PartsReply[]).then((x) => x.length ? x : [{ id: 0, type: 'state', state: r2 } as PartsReply]));
    const n3 = r3.parts.map((p) => p.name);
    check('E2 auto 後も名前は重ならない', new Set(n3).size === n3.length);
  }

  const reqOf = (kind: string, pid: string) => kind === 'select-region'
    ? { type: kind, partId: pid, x: 5, y: 5, op: 'add', options: { tolerance: 12, contiguous: true, includeLines: false } }
    : kind === 'auto' ? { type: kind, options: { max: 4, minShare: 0.01 } } : { type: kind, masks: [box(0, 0, 10, 10)] };

  // E3: 待っている間に open が来ても古い結果は入れない
  for (const kind of ['select-region', 'auto', 'candidates']) {
    const { call, st, send } = mkH();
    await call({ type: 'open', image: mk(40, 40) });
    const pid = st(await call({ type: 'add-part', name: 'A', kind: 'custom' })).parts[0].id;
    const out: PartsReply[] = [];
    const p1 = send(reqOf(kind, pid), out);
    const p2 = send({ type: 'open', image: mk(10, 10) }, out);
    await Promise.all([p1, p2]);
    const e = out.find((r) => r.type === 'error');
    const states = out.filter((r) => r.type === 'state');
    check(`E3 ${kind}: open と競ったら cancelled を返し、古い結果は入れない`, !!e && e.type === 'error' && e.code === 'cancelled' && states.length === 1 && states[0].type === 'state' && states[0].state.parts.length === 0, JSON.stringify(out.map((r) => r.type)));
    const u = st(await call({ type: 'undo' }));
    check(`E3 ${kind}: 新しい履歴は汚れない`, !u.canUndo && u.parts.length === 0);
  }

  // E4: 計算のあと commit の直前に cancel が届いたら、状態を変えず cancelled を返す
  for (const kind of ['select-region', 'auto', 'candidates']) {
    const { hnd, call, st, send, last } = mkH();
    await call({ type: 'open', image: mk(40, 40) });
    const pid = st(await call({ type: 'add-part', name: 'A', kind: 'custom' })).parts[0].id;
    const out: PartsReply[] = [];
    const p = send(reqOf(kind, pid), out);
    const target = last();
    const doCancel = () => { void hnd.handle({ id: 9999, type: 'cancel', target }, () => {}); };
    if (kind === 'candidates') doCancel(); // 計算の前の待ちが無いので、受け付けた直後が commit 直前の待ちにあたる
    else setTimeout(doCancel, 0); // 最初の待ちの次に積まれるので、計算が終わった後・commit 直前の待ちに届く
    await p;
    const e = out.find((r) => r.type === 'error');
    check(`E4 ${kind}: 計算のあとの cancel は state を返さず cancelled`, !!e && e.type === 'error' && e.code === 'cancelled' && !out.some((r) => r.type === 'state'), JSON.stringify(out.map((r) => r.type)));
    const after = st(await call({ type: 'redo' }));
    check(`E4 ${kind}: 状態は変わらない（パーツ数・面積・履歴）`, after.parts.length === 1 && after.parts[0].area === 0 && after.canUndo && !after.canRedo);
  }
}

// ---- 続けて押しても捨てない（順に流す）----
{
  // 左右で色の違う絵。1 回目の計算を待たずに 2 回目を頼む
  const W = 40;
  const d = new Uint8ClampedArray(W * W * 4);
  for (let i = 0; i < W * W; i++) d.set(i % W < W / 2 ? [200, 40, 40, 255] : [40, 40, 200, 255], i * 4);
  const hnd = createPartsHandler({ encodePng });
  let rid = 0;
  const out: PartsReply[] = [];
  const send = (req: Record<string, unknown>) => hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r));
  const region = (x: number) => ({ type: 'select-region', partId: 'p1', x, y: 5, op: 'add', options: { tolerance: 5, contiguous: true, includeLines: false } });
  await send({ type: 'open', image: { data: d.slice().buffer, width: W, height: W } });
  await send({ type: 'add-part', name: 'A', kind: 'custom' });
  out.length = 0;
  await Promise.all([send(region(5)), send(region(30)), send({ type: 'update-part', partId: 'p1', name: 'B' })]);
  const last = out[out.length - 1];
  check('続けて 2 回の色の面: 両方入る・後の頼みも入る・返事は頼んだ順', out.length === 3 && out.every((r) => r.type === 'state') && out.map((r) => r.id).join() === '3,4,5' && last.type === 'state' && last.state.parts[0].area === W * W && last.state.parts[0].name === 'B',
    out.map((r) => (r.type === 'state' ? r.state.parts[0]?.area : r.type)).join());
  // 待っている間の中止は、その頼みだけ止まる
  out.length = 0;
  const p1 = send({ type: 'undo' }), p2 = send(region(5)), p3 = send(region(30));
  void hnd.handle({ id: 999, type: 'cancel', target: rid }, () => {});
  await Promise.all([p1, p2, p3]);
  check('待っている頼みの中止: それだけ cancelled', out.map((r) => r.type).join() === 'state,state,error' && out[2].id === rid, out.map((r) => r.type).join());
  // 待っている間に別の絵を開いたら、前の絵への頼みは入らない
  out.length = 0;
  await Promise.all([send(region(5)), send({ type: 'add-part', name: 'X', kind: 'custom' }), send({ type: 'open', image: { data: d.slice().buffer, width: W, height: W } })]);
  const ls = out.filter((r) => r.type === 'state');
  check('待っている間に open: 前の頼みは入らない', ls.length === 1 && ls[0].type === 'state' && ls[0].state.parts.length === 0 && out.filter((r) => r.type === 'error').length === 2, out.map((r) => r.type).join());

  // 書き出しの SVG（cut）と PNG・一覧（export）の抜き方が同じ
  await send({ type: 'add-part', name: '奥', kind: 'body' });
  await send({ type: 'select-lasso', partId: 'p1', points: [0, 0, 20, 0, 20, 20, 0, 20], op: 'replace' });
  await send({ type: 'add-part', name: '手前', kind: 'head' });
  await send({ type: 'select-lasso', partId: 'p2', points: [0, 0, 20, 0, 20, 10, 0, 10], op: 'replace' });
  await send({ type: 'update-part', partId: 'p2', visible: false });
  for (const onlyVisible of [true, false]) {
    out.length = 0;
    await send({ type: 'export', name: 'a.png', options: { ...PARTS_EXPORT_DEFAULT, exclusive: true, onlyVisible, trim: true } });
    await send({ type: 'cut', partId: 'p1', trim: true, exclusive: true, onlyVisible });
    const ex = out.find((r) => r.type === 'export'), cut = out[out.length - 1];
    const box = ex?.type === 'export' ? ex.manifest.parts.find((p) => p.name === '奥')?.bbox : undefined;
    check(`cut と export の範囲が同じ（表示だけ ${onlyVisible}・手前が非表示）`, !!box && cut.type === 'cut' && box.width === cut.image.width && box.height === cut.image.height && box.x === cut.x && box.y === cut.y && cut.image.height === (onlyVisible ? 20 : 10), JSON.stringify({ box, cut: cut.type === 'cut' ? [cut.x, cut.y, cut.image.width, cut.image.height] : cut }));
  }
}

// ---- 被写体 = 透明でない画素から一色の背景を除いた物 ----
{
  const W = 100;
  const pix = (f: (x: number, y: number) => number[]) => { const d = new Uint8ClampedArray(W * W * 4); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) d.set(f(x, y), (y * W + x) * 4); return { data: d.buffer as ArrayBuffer, width: W, height: W }; };
  const inBox = (x: number, y: number) => x >= 30 && x < 70 && y >= 30 && y < 70;
  const onWhite = pix((x, y) => (inBox(x, y) ? [30, 60, 200, 255] : [255, 255, 255, 255]));
  const onClear = pix((x, y) => (inBox(x, y) ? [30, 60, 200, 255] : [255, 255, 255, 0]));
  const stripes = pix((x) => (x < 33 ? [200, 30, 30, 255] : x < 67 ? [30, 200, 30, 255] : [30, 30, 200, 255]));
  const hnd = createPartsHandler({ encodePng });
  let rid = 0;
  const call = async (req: Record<string, unknown>): Promise<PartsReply[]> => { const out: PartsReply[] = []; await hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r)); return out; };
  const st = (rs: PartsReply[]) => { const r = rs[rs.length - 1]; if (r.type !== 'state') throw new Error('state でない ' + JSON.stringify(r).slice(0, 100)); return r.state; };
  const rest = async (image: unknown, keep = false) => {
    st(await call({ type: 'open', image, keep }));
    return st(await call({ type: 'rest-to-part', name: '残り' }));
  };

  const w1 = await rest({ ...onWhite, data: onWhite.data.slice(0) });
  check('被写体: 白地の絵は「残りをパーツに」が被写体（背景を除く）の面積', w1.parts[0].area === 1600 && w1.parts[0].share === 1 && w1.rest === 0, `${w1.parts[0]?.area} ${w1.rest}`);
  check('被写体: 残りのパーツに背景の画素が入らない（bbox が図形と同じ）', JSON.stringify(w1.parts[0].bbox) === JSON.stringify({ x: 30, y: 30, width: 40, height: 40 }), JSON.stringify(w1.parts[0].bbox));
  const w0 = st(await call({ type: 'open', image: { ...onWhite, data: onWhite.data.slice(0) } }));
  check('被写体: 白地の絵は open 直後の rest が 1（分母が被写体）', w0.rest === 1);
  const t1 = await rest({ ...onClear, data: onClear.data.slice(0) });
  check('被写体: 透明背景の絵は今までと同じ（図形だけ）', t1.parts[0].area === 1600 && t1.parts[0].share === 1);
  const e1 = await rest({ ...stripes, data: stripes.data.slice(0) });
  check('被写体: 縁まで描き込まれた絵は何も除かれない', e1.parts[0].area === W * W && e1.parts[0].share === 1, String(e1.parts[0].area));
  // 背景そのものをパーツにできる
  await call({ type: 'open', image: { ...onWhite, data: onWhite.data.slice(0) } });
  const ap = st(await call({ type: 'add-part', name: '背景', kind: 'custom' }));
  const sel = st(await call({ type: 'select-region', partId: ap.parts[0].id, x: 2, y: 2, op: 'add', options: { tolerance: 12, contiguous: true, includeLines: false } }));
  const bp = sel.parts[0];
  check('被写体: 背景を色の面で選んでパーツにできる（割合は 100% を超えない）', !!bp.bbox && bp.bbox.width === W && bp.bbox.height === W && bp.share >= 0 && bp.share <= 1 && sel.rest <= 1, JSON.stringify(bp.bbox));
  // keep で絵が変われば被写体も求め直す
  await call({ type: 'open', image: { ...onWhite, data: onWhite.data.slice(0) } });
  const kp = await rest({ ...stripes, data: stripes.data.slice(0) }, true);
  check('被写体: keep で絵が変わったら被写体も求め直す', kp.parts[0].area === W * W, String(kp.parts[0].area));
}

// ---------------------------------------------------------------- 背景に取られた候補を落とす（Phase 8・契約 §5.2）
{
  // 100×100・白地・中央に半径 30 の黒い円・円の中に白い 8×8 の「レンズ」（外の白とはつながらない）
  const bear = make(100, 100, (x, y) => {
    if (x >= 46 && x < 54 && y >= 46 && y < 54) return [...WHITE, 255];
    return Math.hypot(x - 49.5, y - 49.5) <= 30 ? [...BLACK, 255] : [...WHITE, 255];
  });
  const maskWhere = (f: (x: number, y: number) => boolean): PartMask => {
    const data = new Uint8Array(100 * 100);
    for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) if (f(x, y)) data[y * 100 + x] = 255;
    return { x: 0, y: 0, width: 100, height: 100, data };
  };
  const isLens = (x: number, y: number) => x >= 46 && x < 54 && y >= 46 && y < 54;
  const isDisc = (x: number, y: number) => !isLens(x, y) && Math.hypot(x - 49.5, y - 49.5) <= 30;
  const bgPlusLens = maskWhere((x, y) => isLens(x, y) || Math.hypot(x - 49.5, y - 49.5) > 30);   // AI が背景として出した面
  const lens = maskWhere(isLens);
  const disc = maskWhere(isDisc);
  const speck = rect(10, 10, 2, 2);                                          // 背景の中の 4 画素
  const specInDisc = rect(40, 60, 2, 2);                                     // 被写体の中の 4 画素（絵全体の 0.05% = 5 画素 未満）
  const subjOf = (im: RGBAImage): Uint8Array => { const bg = backgroundMask(im); const a = alphaOf(im); if (bg) for (let i = 0; i < a.length; i++) if (bg[i]) a[i] = 0; return a; };
  const subj = subjOf(bear);
  const kept = dropBackgroundCandidates([bgPlusLens, disc, lens, speck, specInDisc], subj, 100, 100);
  check('背景に取られた候補: 背景＋レンズは落ちる（残りが元の 5% 未満）・円・レンズ単独は残る・絵全体の 0.05% 未満は落ちる',
    kept.length === 2 && kept[0] === disc && kept[1] === lens, String(kept.length));
  check('背景に取られた候補: 背景＋レンズの残りは 5% 未満（前提の確認）', (() => { let o = 0, r = 0; for (let i = 0; i < 10000; i++) if (bgPlusLens.data[i]) { o++; if (subj[i]) r++; } return r > 0 && r < 0.05 * o; })());
  // 5% ちょうどの境（残り = 元の 5%）は残す・1 画素足りなければ落とす
  const sub2 = new Uint8Array(100 * 100); for (let i = 0; i < 100; i++) sub2[i] = 255;           // 被写体 = 先頭の 1 行（100 画素）
  const big = rect(0, 0, 100, 20);                                                              // 元の面 2000 画素・残り 100 = 5.0%
  const big2 = rect(0, 0, 100, 21);                                                             // 元の面 2100 画素・残り 100 < 5%
  check('背景に取られた候補: 5% ちょうどは残す・それ未満は落とす', dropBackgroundCandidates([big], sub2, 100, 100).length === 1 && dropBackgroundCandidates([big2], sub2, 100, 100).length === 0);
  check('背景に取られた候補: 順序は保つ・空の入力・はみ出す窓でも落ちない',
    dropBackgroundCandidates([], subj, 100, 100).length === 0 && dropBackgroundCandidates([{ x: 95, y: 95, width: 20, height: 20, data: new Uint8Array(400).fill(255) }], new Uint8Array(10000).fill(255), 100, 100).length === 1);

  // 取り込み側（handler）: 番号が詰まる・全部落ちたら「出せませんでした」
  const hnd = createPartsHandler({ encodePng });
  let rid = 0;
  const call = async (req: Record<string, unknown>): Promise<PartsReply[]> => { const out: PartsReply[] = []; await hnd.handle({ id: ++rid, ...req } as unknown as PartsRequest, (r) => out.push(r)); return out; };
  const st = (rs: PartsReply[]) => { const r = rs[rs.length - 1]; if (r.type !== 'state') throw new Error('state でない ' + JSON.stringify(r).slice(0, 100)); return r; };
  const buf = (m: PartMask) => ({ x: m.x, y: m.y, width: m.width, height: m.height, data: m.data.slice().buffer as ArrayBuffer });
  await call({ type: 'open', image: { data: new Uint8ClampedArray(bear.data).buffer, width: 100, height: 100 } });
  const r1 = st(await call({ type: 'candidates', masks: [buf(bgPlusLens), buf(disc), buf(lens)] }));
  check('背景に取られた候補: handler は落とした分だけ数が減り、名前は「候補 1」から詰まる',
    r1.state.parts.length === 2 && r1.state.note === '候補を 2 個出しました' && r1.state.parts.map((p) => p.name).join() === '候補 2,候補 1' && r1.state.parts.every((p) => p.share >= 0.001), r1.state.parts.map((p) => p.name + ':' + p.share.toFixed(3)).join());
  await call({ type: 'clear' });
  const r0 = st(await call({ type: 'candidates', masks: [buf(bgPlusLens)] }));
  check('背景に取られた候補: 全部落ちたら幽霊パーツを作らない', r0.state.parts.length === 0 && r0.state.note === '候補を出せませんでした', r0.state.note);
  // 背景の無い絵（透明背景）では、小さすぎる物だけが落ちる
  const clear = make(100, 100, (x, y) => (Math.hypot(x - 49.5, y - 49.5) <= 30 ? [...BLACK, 255] : [0, 0, 0, 0]));
  const sC = subjOf(clear);
  check('背景に取られた候補: 透明背景の絵では、小さすぎる物（絵全体の 0.05% 未満）だけが落ちる', (() => { const k = dropBackgroundCandidates([disc, lens, speck], sC, 100, 100); return k.length === 2 && k[0] === disc && k[1] === lens; })());
}

console.log(`\n${passes} 件成功・${failures} 件失敗`);
process.exit(failures ? 1 : 0);
