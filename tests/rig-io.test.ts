// Run with: node --experimental-strip-types --no-warnings tests/rig-io.test.ts
// 10 アニメの取り込み（src/rig/source・assign・fit・split・fill）の試験。確認用の PNG は TEST_OUT（無ければ tests/out/rig-io/）へ。
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsdUint8Array, type Layer } from 'ag-psd';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { addVariants, buildCharacter, isIgnoredName, matchSlotName, normalizeName } from '../src/rig/assign.ts';
import { fitGlobal, fitJoints, templateBox } from '../src/rig/fit.ts';
import { slotsBackToFront } from '../src/rig/family.ts';
import { fillHidden } from '../src/rig/fill.ts';
import { asRGBA, cropOversize, limitSource, sourceFromPsd } from '../src/rig/source.ts';
import { addSkin, addVariant, applySkin, emptyCharacter, setActive } from '../src/rig/character.ts';
import { browserPng } from '../src/rig/png-browser.ts';
import { splitLimbs } from '../src/rig/split.ts';
import { HUMANOID_BONES, RIG_MAX_MOTIONS, RIG_MAX_SIDE, RIG_MAX_VARIANTS, RigError } from '../src/rig/types.ts';
import type { Attachment, BuildOptions, Rect, RigCharacter, RigSource, RigSourceLayer, RigTemplate, RigView, SlotContent, Vec2 } from '../src/rig/types.ts';
import type { PartKind } from '../src/parts/types.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { buildRigPsd } from '../src/rig/psd-out.ts';
import { AMMOTION_MAX_BYTES, motionFromJson, motionToJson, newMotion, setKeysAt } from '../src/rig/motion-edit.ts';
import { MOTIONS_JSON_MAX, fitMotionsJson, packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';
import { usedBones } from '../src/rig/family.ts';
import { scaleLayerImage } from '../src/rig/source.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/rig-io/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(resolve(OUT, name));
}

// ---- 試験用の道具 -----------------------------------------------------------------------------

type RGB = [number, number, number];
interface Shape { image: RGBAImage; x: number; y: number }

function shape(box: Rect, inside: (px: number, py: number) => boolean, color: RGB, alpha = 255): Shape {
  const x = Math.floor(box.x), y = Math.floor(box.y);
  const w = Math.max(1, Math.ceil(box.x + box.w) - x), h = Math.max(1, Math.ceil(box.y + box.h) - y);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (!inside(x + i + 0.5, y + j + 0.5)) continue;
    data.set([color[0], color[1], color[2], alpha], (j * w + i) * 4);
  }
  return { image: { data, width: w, height: h }, x, y };
}
const rect = (x: number, y: number, w: number, h: number, c: RGB): Shape => shape({ x, y, w, h }, () => true, c);
const ellipse = (cx: number, cy: number, rx: number, ry: number, c: RGB): Shape =>
  shape({ x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 }, (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1, c);
function capsule(a: Vec2, b: Vec2, r: number, c: RGB): Shape {
  const x0 = Math.min(a.x, b.x) - r, y0 = Math.min(a.y, b.y) - r;
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  return shape({ x: x0, y: y0, w: Math.abs(dx) + r * 2, h: Math.abs(dy) + r * 2 }, (px, py) => {
    const tt = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2));
    return Math.hypot(px - (a.x + dx * tt), py - (a.y + dy * tt)) <= r;
  }, c);
}
const col = (i: number): RGB => [(60 + i * 37) % 230 + 20, (90 + i * 71) % 230 + 20, (30 + i * 53) % 230 + 20];

/** 試験用のテンプレート。キャンバス 400 × 800・関節は直書き（左 = 画面の左）。 */
function mkTemplate(view: RigView = 'front'): RigTemplate {
  const j: Record<string, Vec2> = {
    root: { x: 200, y: 780 }, hip: { x: 200, y: 420 }, chest: { x: 200, y: 330 }, neck: { x: 200, y: 260 }, head: { x: 200, y: 235 },
    eyeL: { x: 175, y: 150 }, eyeR: { x: 225, y: 150 }, browL: { x: 175, y: 130 }, browR: { x: 225, y: 130 }, mouth: { x: 200, y: 190 },
    hairBack: { x: 200, y: 90 }, hairSideL: { x: 150, y: 120 }, hairSideR: { x: 250, y: 120 }, hairFront: { x: 200, y: 90 },
    armUpperL: { x: 150, y: 270 }, armLowerL: { x: 130, y: 360 }, handL: { x: 115, y: 440 },
    armUpperR: { x: 250, y: 270 }, armLowerR: { x: 270, y: 360 }, handR: { x: 285, y: 440 },
    legUpperL: { x: 180, y: 430 }, legLowerL: { x: 175, y: 590 }, footL: { x: 170, y: 740 },
    legUpperR: { x: 220, y: 430 }, legLowerR: { x: 225, y: 590 }, footR: { x: 230, y: 740 },
    skirt: { x: 200, y: 430 }, tail: { x: 200, y: 440 }, cape: { x: 200, y: 265 },
  };
  return { version: 1, id: 'test-front', name: '試験', family: 'humanoid', view, width: 400, height: 800, joints: j, builtin: false };
}
const T = mkTemplate();

/** 真の関節 = テンプレートの関節を k 倍して (ox, oy) ずらした物。 */
function trueJoints(t: RigTemplate, k: number, ox: number, oy: number): Record<string, Vec2> {
  const out: Record<string, Vec2> = {};
  for (const [b, p] of Object.entries(t.joints)) out[b] = { x: p.x * k + ox, y: p.y * k + oy };
  return out;
}

/** 真の関節に合わせて、スロットごとの絵を作る（k = 大きさの倍率）。 */
function makeArt(J: Record<string, Vec2>, k: number, only?: readonly string[]): Record<string, Shape> {
  const P = (n: string): Vec2 => J[n];
  const a: Record<string, Shape> = {};
  const head = P('head');
  a.hairBack = rect(head.x - 75 * k, head.y - 165 * k, 150 * k, 225 * k, col(1));
  a.cape = rect(P('chest').x - 55 * k, P('neck').y, 110 * k, 200 * k, col(2));
  a.tail = capsule({ x: P('tail').x, y: P('tail').y }, { x: P('tail').x + 60 * k, y: P('tail').y + 80 * k }, 10 * k, col(3));
  a.legUpperL = capsule(P('legUpperL'), P('legLowerL'), 20 * k, col(4));
  a.legLowerL = capsule(P('legLowerL'), P('footL'), 16 * k, col(5));
  a.footL = ellipse(P('footL').x - 8 * k, P('footL').y + 12 * k, 26 * k, 14 * k, col(6));
  a.legUpperR = capsule(P('legUpperR'), P('legLowerR'), 20 * k, col(7));
  a.legLowerR = capsule(P('legLowerR'), P('footR'), 16 * k, col(8));
  a.footR = ellipse(P('footR').x + 8 * k, P('footR').y + 12 * k, 26 * k, 14 * k, col(9));
  a.neck = rect(P('neck').x - 12 * k, P('neck').y - 30 * k, 24 * k, 40 * k, col(10));
  a.hips = rect(P('hip').x - 50 * k, P('hip').y - 20 * k, 100 * k, 70 * k, col(11));
  a.body = rect(P('chest').x - 45 * k, P('neck').y - 10 * k, 90 * k, P('hip').y - P('neck').y + 30 * k, col(12));
  a.skirt = rect(P('hip').x - 70 * k, P('hip').y + 10 * k, 140 * k, 100 * k, col(13));
  a.bodyAcc = ellipse(P('chest').x, P('chest').y - 20 * k, 14 * k, 14 * k, col(14));
  a.armUpperL = capsule(P('armUpperL'), P('armLowerL'), 14 * k, col(15));
  a.armLowerL = capsule(P('armLowerL'), P('handL'), 12 * k, col(16));
  a.handL = ellipse(P('handL').x, P('handL').y + 8 * k, 14 * k, 16 * k, col(17));
  a.armUpperR = capsule(P('armUpperR'), P('armLowerR'), 14 * k, col(18));
  a.armLowerR = capsule(P('armLowerR'), P('handR'), 12 * k, col(19));
  a.handR = ellipse(P('handR').x, P('handR').y + 8 * k, 14 * k, 16 * k, col(20));
  a.earL = ellipse(head.x - 58 * k, P('eyeL').y, 8 * k, 14 * k, col(21));
  a.earR = ellipse(head.x + 58 * k, P('eyeR').y, 8 * k, 14 * k, col(21));
  a.head = ellipse(head.x, head.y - 75 * k, 55 * k, 75 * k, col(22));
  a.face = ellipse(head.x, head.y - 75 * k, 48 * k, 68 * k, col(23));
  a.mouth = ellipse(P('mouth').x, P('mouth').y, 14 * k, 5 * k, col(24));
  a.nose = ellipse(head.x, P('mouth').y - 22 * k, 4 * k, 6 * k, col(25));
  a.eyeL = ellipse(P('eyeL').x, P('eyeL').y, 12 * k, 8 * k, col(26));
  a.eyeR = ellipse(P('eyeR').x, P('eyeR').y, 12 * k, 8 * k, col(26));
  a.browL = rect(P('browL').x - 13 * k, P('browL').y - 2 * k, 26 * k, 5 * k, col(27));
  a.browR = rect(P('browR').x - 13 * k, P('browR').y - 2 * k, 26 * k, 5 * k, col(27));
  a.hairSideL = rect(P('hairSideL').x - 8 * k, P('eyeL').y - 30 * k, 16 * k, 120 * k, col(28));
  a.hairSideR = rect(P('hairSideR').x - 8 * k, P('eyeR').y - 30 * k, 16 * k, 120 * k, col(28));
  a.hairFront = rect(head.x - 60 * k, head.y - 160 * k, 120 * k, 50 * k, col(29));
  a.headAcc = ellipse(head.x, head.y - 160 * k, 16 * k, 10 * k, col(30));
  if (only) for (const id of Object.keys(a)) if (!only.includes(id)) delete a[id];
  return a;
}

/** スロットの並び（奥 → 手前）は family の既定。上（手前）から順の source を作る。 */
function sourceFromArt(art: Record<string, Shape>, w: number, h: number, nameOf: (id: string) => string = (id) => id, name = '試験'): RigSource {
  const order = slotsBackToFront({ customSlots: [], z: {} } as unknown as RigCharacter, T).map((s) => s.id).filter((id) => art[id]).reverse();
  const layers: RigSourceLayer[] = order.map((id) => ({ name: nameOf(id), path: [], image: art[id].image, x: art[id].x, y: art[id].y, hidden: false }));
  return { name, width: w, height: h, layers, scale: 1, skipped: 0 };
}
const SLOT_JP: Record<string, string> = {
  hairBack: '後ろ髪', cape: 'マント', tail: 'しっぽ', neck: '首', hips: '腰', body: '胴体', skirt: 'スカート', bodyAcc: '体の飾り',
  head: '頭', face: '顔', mouth: '口', nose: '鼻', hairFront: '前髪', headAcc: '頭の飾り',
  legUpperL: '太もも（左）', legLowerL: 'すね（左）', footL: '足（左）', legUpperR: '太もも（右）', legLowerR: 'すね（右）', footR: '足（右）',
  armUpperL: '上腕（左）', armLowerL: '前腕（左）', handL: '手（左）', armUpperR: '上腕（右）', armLowerR: '前腕（右）', handR: '手（右）',
  earL: '耳（左）', earR: '耳（右）', eyeL: '目（左）', eyeR: '目（右）', browL: '眉（左）', browR: '眉（右）', hairSideL: '横髪（左）', hairSideR: '横髪（右）',
};
const OPT: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto' };

function paint(dst: RGBAImage, img: RGBAImage, x: number, y: number): void {
  for (let j = 0; j < img.height; j++) {
    const dy = y + j;
    if (dy < 0 || dy >= dst.height) continue;
    for (let i = 0; i < img.width; i++) {
      const dx = x + i;
      if (dx < 0 || dx >= dst.width) continue;
      const s = (j * img.width + i) * 4, d = (dy * dst.width + dx) * 4;
      const sa = img.data[s + 3] / 255;
      if (sa === 0) continue;
      const da = dst.data[d + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let k = 0; k < 3; k++) dst.data[d + k] = (img.data[s + k] * sa + dst.data[d + k] * da * (1 - sa)) / oa;
      dst.data[d + 3] = oa * 255;
    }
  }
}
function canvas(w: number, h: number, bg: RGB | null = null): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  if (bg) for (let i = 0; i < w * h; i++) data.set([bg[0], bg[1], bg[2], 255], i * 4);
  return { data, width: w, height: h };
}
function dot(img: RGBAImage, p: Vec2, c: RGB, r = 4): void {
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
    const x = Math.round(p.x) + i, y = Math.round(p.y) + j;
    if (x < 0 || y < 0 || x >= img.width || y >= img.height || i * i + j * j > r * r) continue;
    img.data.set([c[0], c[1], c[2], 255], (y * img.width + x) * 4);
  }
}
function compose(c: RigCharacter, t: RigTemplate, bg: RGB | null = [235, 235, 240]): RGBAImage {
  const img = canvas(c.width, c.height, bg);
  for (const s of slotsBackToFront(c, t)) {
    const ct = c.slots[s.id];
    const a = ct && ct.active >= 0 ? ct.variants[ct.active] : undefined;
    if (a) paint(img, a.image, a.x, a.y);
  }
  return img;
}
const alphaAt = (a: Attachment, x: number, y: number): number => {
  const ix = x - a.x, iy = y - a.y;
  return ix < 0 || iy < 0 || ix >= a.image.width || iy >= a.image.height ? 0 : a.image.data[(iy * a.image.width + ix) * 4 + 3];
};
const lenOf = (a: Attachment): number => Math.max(a.image.width, a.image.height);
const firstAtt = (c: RigCharacter, slot: string): Attachment => c.slots[slot].variants[c.slots[slot].active];
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

// ---- PSD の組み立て（ag-psd） -----------------------------------------------------------------

function psdLayer(name: string, s: Shape, extra: Partial<Layer> = {}): Layer {
  return { name, left: s.x, top: s.y, imageData: { data: s.image.data, width: s.image.width, height: s.image.height } as ImageData, ...extra };
}
function groupLayer(name: string, children: Layer[], extra: Partial<Layer> = {}): Layer {
  return { name, opened: true, children, ...extra } as Layer;
}
function writeTestPsd(width: number, height: number, children: Layer[]): Uint8Array {
  return writePsdUint8Array({ width, height, children }, { noBackground: true });
}

// ======================================================================================
// 1. 名前の読み方
// ======================================================================================
{
  const cases: [string, RigView, string | null, string | null][] = [
    ['前髪', 'front', 'hairFront', null], ['後ろ髪', 'front', 'hairBack', null], ['後髪', 'front', 'hairBack', null],
    ['目（左）', 'front', 'eyeL', null], ['目（右）', 'front', 'eyeR', null], ['左目', 'front', 'eyeL', null], ['右目', 'front', 'eyeR', null],
    ['目左', 'front', 'eyeL', null], ['目_l', 'front', 'eyeL', null], ['eye_L', 'front', 'eyeL', null], ['eye_r', 'front', 'eyeR', null],
    ['l_eye', 'front', 'eyeL', null], ['Left Eye', 'front', 'eyeL', null], ['right eye', 'front', 'eyeR', null], ['eyeL', 'front', 'eyeL', null],
    ['目', 'front', 'eye?', null], ['眉', 'front', 'brow?', null], ['眉毛（右）', 'front', 'browR', null], ['eyebrow_l', 'front', 'browL', null],
    ['口', 'front', 'mouth', null], ['mouth', 'front', 'mouth', null], ['鼻', 'front', 'nose', null],
    ['耳', 'front', 'ear?', null], ['耳（左）', 'front', 'earL', null], ['ear_r', 'front', 'earR', null],
    ['横髪', 'front', 'hairSide?', null], ['横髪（右）', 'front', 'hairSideR', null], ['もみあげ左', 'front', 'hairSideL', null],
    ['hair_front', 'front', 'hairFront', null], ['Bangs', 'front', 'hairFront', null], ['hair_back', 'front', 'hairBack', null],
    ['首', 'front', 'neck', null], ['胴体', 'front', 'body', null], ['胴', 'front', 'body', null], ['体', 'front', 'body', null],
    ['torso', 'front', 'body', null], ['上半身', 'front', 'body', null],
    ['腰', 'front', 'hips', null], ['下半身', 'front', 'hips', null], ['waist', 'front', 'hips', null], ['スカート', 'front', 'skirt', null],
    ['上腕（左）', 'front', 'armUpperL', null], ['上腕右', 'front', 'armUpperR', null], ['upperarm_l', 'front', 'armUpperL', null],
    ['arm_upper_r', 'front', 'armUpperR', null], ['二の腕（左）', 'front', 'armUpperL', null],
    ['前腕（左）', 'front', 'armLowerL', null], ['forearm_r', 'front', 'armLowerR', null],
    ['腕', 'front', 'armUpper?', null], ['腕（左）', 'front', 'armUpperL', null], ['右腕', 'front', 'armUpperR', null],
    ['手（左）', 'front', 'handL', null], ['手', 'front', 'te?', null], ['hand_r', 'front', 'handR', null],
    ['太もも（右）', 'front', 'legUpperR', null], ['thigh_l', 'front', 'legUpperL', null], ['脚', 'front', 'legUpper?', null],
    ['左脚', 'front', 'legUpperL', null], ['leg_r', 'front', 'legUpperR', null],
    ['すね（左）', 'front', 'legLowerL', null], ['shin_r', 'front', 'legLowerR', null], ['ふくらはぎ', 'front', 'legLower?', null],
    ['足（左）', 'front', 'footL', null], ['足', 'front', 'ashi?', null], ['foot_r', 'front', 'footR', null], ['足先', 'front', 'foot?', null],
    ['しっぽ', 'front', 'tail', null], ['尻尾', 'front', 'tail', null], ['tail', 'front', 'tail', null], ['マント', 'front', 'cape', null], ['cape', 'front', 'cape', null],
    ['持ち物（左）', 'front', 'itemL', null], ['武器', 'front', 'item?', null], ['weapon_r', 'front', 'itemR', null],
    ['帽子', 'front', 'headAcc', null], ['頭の飾り', 'front', 'headAcc', null], ['体の飾り', 'front', 'bodyAcc', null], ['hat', 'front', 'headAcc', null],
    ['顔', 'front', 'face', null], ['頭', 'front', 'head', null], ['ＦＡＣＥ', 'front', 'face', null], ['  Hair Front ', 'front', 'hairFront', null],
    // 横向き
    ['腕（手前）', 'side', 'armUpperR', null], ['腕（奥）', 'side', 'armUpperL', null], ['手前の腕', 'side', 'armUpperR', null],
    ['arm_near', 'side', 'armUpperR', null], ['arm_far', 'side', 'armUpperL', null], ['奥の脚', 'side', 'legUpperL', null],
    ['前腕（手前）', 'side', 'armLowerR', null], ['足（手前）', 'side', 'footR', null],
    // / でバリエーション
    ['前髪/ロング', 'front', 'hairFront', 'ロング'], ['目（左）/閉じ目', 'front', 'eyeL', '閉じ目'], ['目／笑顔', 'front', 'eye?', '笑顔'],
    ['mouth/Open', 'front', 'mouth', 'Open'], ['前髪/', 'front', 'hairFront', null],
    // 読めない
    ['レイヤー 1', 'front', null, null], ['背景', 'front', null, null], ['background', 'front', null, null], ['', 'front', null, null], ['ガイド', 'front', null, null],
  ];
  let bad = 0;
  const bads: string[] = [];
  for (const [name, view, slot, variant] of cases) {
    const r = matchSlotName(name, view);
    const ok = slot === null ? r === null : !!r && r.slot === slot && r.variant === variant;
    if (!ok) { bad++; bads.push(`${JSON.stringify(name)}→${JSON.stringify(r)}`); }
  }
  check(`matchSlotName: 名前の表 ${cases.length} 例`, bad === 0 && cases.length >= 40, bads.join(' / '));
  check('matchSlotName: 標準スロット（左右あり）の名前はそのまま通る', (() => {
    const ids = Object.entries(SLOT_JP).map(([id, nm]) => [id, nm] as const);
    return ids.every(([id, nm]) => matchSlotName(nm, 'front')?.slot === id);
  })());
  check('normalizeName: 全角半角・大小・空白・記号', normalizeName('Ｅｙｅ＿Ｌ') === 'eye l' && normalizeName('目（左）') === '目 左'
    && normalizeName('  Hair   Front ') === 'hair front' && normalizeName('a/B-c') === 'a/b c');
  check('normalizeName: / と # は残す', normalizeName('前髪/ロング') === '前髪/ロング' && normalizeName('＃メモ') === '#メモ');
  const ig: [string, boolean][] = [['ガイド', true], ['guide', true], ['Guide_body', true], ['メモ', true], ['memo', true], ['#eye', true], ['＃メモ', true],
    ['ガイド 素体', true], ['目', false], ['my guide', false], ['前髪', false], ['', false]];
  check('isIgnoredName: ガイド・guide・メモ・memo・# 始まり', ig.every(([n, v]) => isIgnoredName(n) === v), ig.filter(([n, v]) => isIgnoredName(n) !== v).map((x) => x[0]).join(','));
}

// ======================================================================================
// 2. sourceFromPsd・limitSource
// ======================================================================================
{
  const eyeA = rect(150, 140, 30, 20, [10, 10, 10]);
  const eyeB = rect(150, 140, 30, 20, [200, 10, 10]);
  const psd = writeTestPsd(400, 800, [
    psdLayer('下の絵', rect(10, 700, 50, 40, [0, 0, 255])),
    groupLayer('目（左）', [
      psdLayer('閉じ目', eyeB, { hidden: true }),
      psdLayer('基本', eyeA),
    ]),
    psdLayer('空', { image: { data: new Uint8ClampedArray(20 * 20 * 4), width: 20, height: 20 }, x: 5, y: 5 }),
    groupLayer('隠しグループ', [psdLayer('中', rect(200, 200, 10, 10, [9, 9, 9]))], { hidden: true }),
    psdLayer('ガイド', rect(0, 0, 400, 800, [128, 128, 128])),
    psdLayer('前髪', rect(120, 80, 160, 40, [90, 60, 20])),
  ]);
  // グループ層の画像は付けない（親の imageData を外す）
  const src = sourceFromPsd(psd, '試験.psd');
  const names = src.layers.map((l) => l.name);
  check('sourceFromPsd: 大きさ・名前', src.width === 400 && src.height === 800 && src.name === '試験.psd' && src.scale === 1);
  check('sourceFromPsd: 上（手前）から順', names[0] === '前髪' && names[names.length - 1] === '下の絵', names.join(','));
  check('sourceFromPsd: グループの中身は path に親の名前', src.layers.filter((l) => l.path.join() === '目（左）').map((l) => l.name).join() === '基本,閉じ目', JSON.stringify(src.layers.map((l) => [l.name, l.path])));
  check('sourceFromPsd: 非表示（自分・親のグループ）', src.layers.find((l) => l.name === '閉じ目')?.hidden === true && src.layers.find((l) => l.name === '基本')?.hidden === false
    && src.layers.find((l) => l.name === '中')?.hidden === true && src.layers.find((l) => l.name === '前髪')?.hidden === false);
  check('sourceFromPsd: 空のレイヤーは skipped', !names.includes('空') && src.skipped >= 1, `skipped=${src.skipped}`);
  const mae = src.layers.find((l) => l.name === '前髪')!;
  check('sourceFromPsd: 位置と大きさ', mae.x === 120 && mae.y === 80 && mae.image.width === 160 && mae.image.height === 40);
  check('sourceFromPsd: ガイドも読む（割り当てで読み飛ばす）', names.includes('ガイド'));
  // 透明な縁は切り詰める
  const pad = canvasShape(60, 60, (x, y) => (x >= 20 && x < 30 && y >= 10 && y < 25 ? [255, 0, 0, 255] : [0, 0, 0, 0]), 100, 100);
  const psd2 = writeTestPsd(300, 300, [psdLayer('余白付き', pad)]);
  const l2 = sourceFromPsd(psd2, 'p').layers[0];
  check('sourceFromPsd: 透明な縁を切り詰めて位置を直す', l2.image.width === 10 && l2.image.height === 15 && l2.x === 120 && l2.y === 110, `${l2.image.width}x${l2.image.height}@${l2.x},${l2.y}`);
  let err: unknown = null;
  try { sourceFromPsd(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 'x.psd'); } catch (e) { err = e; }
  check('sourceFromPsd: PSD でなければ RigError(bad_file)', err instanceof RigError && err.code === 'bad_file');
  let err2: unknown = null;
  try { sourceFromPsd(new Uint8Array(0), 'x.psd'); } catch (e) { err2 = e; }
  check('sourceFromPsd: 空のファイルも bad_file', err2 instanceof RigError && err2.code === 'bad_file');
}
function canvasShape(w: number, h: number, f: (x: number, y: number) => number[], x: number, y: number): Shape {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data.set(f(i, j), (j * w + i) * 4);
  return { image: { data, width: w, height: h }, x, y };
}
{
  const big: RigSource = {
    name: 'big', width: 8192, height: 6144, scale: 1, skipped: 2,
    layers: [{ name: 'a', path: ['g'], image: rect(0, 0, 1000, 500, [10, 20, 30]).image, x: 2000, y: 1000, hidden: true, kind: 'arm' }],
  };
  const lim = limitSource(big);
  check('limitSource: 長辺が 4096 に', lim.width === RIG_MAX_SIDE && lim.height === 3072 && Math.abs(lim.scale - 0.5) < 1e-9);
  const l = lim.layers[0];
  check('limitSource: 位置と絵も縮む・ほかの印は保つ', l.x === 1000 && l.y === 500 && l.image.width === 500 && l.image.height === 250 && l.hidden && l.kind === 'arm' && l.path[0] === 'g' && lim.skipped === 2);
  check('limitSource: 縮めた絵の色が保たれる', l.image.data[(100 * 500 + 100) * 4] === 10 && l.image.data[(100 * 500 + 100) * 4 + 3] === 255);
  check('limitSource: 引数は変わらない', big.width === 8192 && big.layers[0].image.width === 1000 && big.scale === 1);
  const small: RigSource = { name: 's', width: 4096, height: 100, scale: 1, skipped: 0, layers: [] };
  check('limitSource: 超えなければ同じ物', limitSource(small) === small);
  const lim2 = limitSource({ ...big, scale: 0.5 }, 1024);
  check('limitSource: maxSide を指定・scale は掛け合わせる', lim2.width === 1024 && Math.abs(lim2.scale - 0.5 * 0.125) < 1e-9);
}

// ======================================================================================
// 3. buildCharacter
// ======================================================================================
{
  // 3-1 グループ = スロット・子がバリエーション
  const mk = (_n: string, x: number, y = 100): Shape => rect(x, y, 20, 10, [x % 255, 40, 40]);
  const layers: RigSourceLayer[] = [
    { name: '基本', path: ['目（左）'], image: mk('a', 150).image, x: 150, y: 150, hidden: false },
    { name: '閉じ目', path: ['目（左）'], image: mk('b', 150).image, x: 150, y: 150, hidden: true },
    { name: '笑顔', path: ['目（左）'], image: mk('c', 150).image, x: 150, y: 150, hidden: true },
    { name: '基本', path: ['目（右）'], image: mk('d', 230).image, x: 230, y: 150, hidden: true },
    { name: '怒り', path: ['目（右）'], image: mk('e', 230).image, x: 230, y: 150, hidden: false },
    { name: 'a', path: ['口'], image: mk('f', 190).image, x: 190, y: 190, hidden: true },
    { name: 'b', path: ['口'], image: mk('g', 190).image, x: 190, y: 190, hidden: true },
    { name: 'x', path: ['外', '前髪'], image: mk('h', 160).image, x: 160, y: 80, hidden: false },
    { name: 'レイヤー 9', path: [], image: mk('i', 10).image, x: 10, y: 10, hidden: false },
    { name: 'ガイド', path: [], image: mk('j', 0).image, x: 0, y: 0, hidden: false },
    { name: '体', path: ['ガイド'], image: mk('k', 0).image, x: 0, y: 0, hidden: false },
  ];
  const src: RigSource = { name: '試験キャラ', width: 400, height: 800, layers, scale: 1, skipped: 2 };
  const { character: c, notes } = buildCharacter(src, T, OPT);
  const eL = c.slots.eyeL;
  check('build: グループ = スロット・子がバリエーション', eL?.variants.map((v) => v.name).join() === '基本,閉じ目,笑顔' && eL.active === 0);
  check('build: 最初の表示中が active', c.slots.eyeR?.active === 1);
  check('build: 全部非表示なら active 0', c.slots.mouth?.active === 0 && c.slots.mouth.variants.length === 2);
  check('build: 外のグループの中のスロット名グループ', c.slots.hairFront?.variants.length === 1 && c.slots.hairFront.variants[0].name === 'x');
  check('build: 読めない名前は loose', c.loose.length === 1 && c.loose[0].name === 'レイヤー 9');
  check('build: ガイド（名前もグループも）は読み飛ばす', !Object.values(c.slots).some((s) => s.variants.some((v) => v.name === '体')) && !c.loose.some((l) => l.name === 'ガイド'));
  check('build: 名前・大きさ・テンプレートの物', c.name === '試験キャラ' && c.width === 400 && c.height === 800 && c.templateId === T.id && c.view === 'front' && c.family === 'humanoid' && c.version === 1);
  check('build: 既定の欄', c.customSlots.length === 0 && Object.keys(c.z).length === 0 && c.skins.length === 0 && c.poseMatch === 1);
  const ids = [...Object.values(c.slots).flatMap((s) => s.variants), ...c.loose].map((a) => a.id).sort();
  check('build: 絵の id は a + 番号・nextId は次', ids.every((i) => /^a\d+$/.test(i)) && new Set(ids).size === ids.length && ids.length === 9 && c.nextId === 10, `${ids.join()} next=${c.nextId}`);
  check('build: notes（割り当て・未割り当て・読み飛ばし）', notes.includes('8 枚を割り当て') && notes.includes('未割り当て 1') && notes.includes('4 枚を読み飛ばしました') && notes.length === 3, notes.join(' | '));
  check('build: 位置と画像は source のまま', eL.variants[0].x === 150 && eL.variants[0].image === layers[0].image);
}
{
  // 3-2 左右の無い名前を位置で分ける
  const L = (name: string, x: number, y: number, extra: Partial<RigSourceLayer> = {}): RigSourceLayer => ({ name, path: [], image: rect(0, 0, 20, 20, [9, 9, 9]).image, x, y, hidden: false, ...extra });
  const body = L('胴体', 150, 300);
  const sizeOf = (layers: RigSourceLayer[]): RigSource => ({ name: 's', width: 400, height: 800, layers, scale: 1, skipped: 0 });
  // 外接 = x 150..300 → 中心 225 を使うので、中心を作る基準の両端を足す
  const ref = [L('頭', 90, 20), L('足先（右）', 310, 740)]; // 外接 x 90..330 → 中心 210
  let r = buildCharacter(sizeOf([L('目', 250, 150), L('目', 150, 150), ...ref]), T, OPT).character;
  check('build: 左右なし 2 枚 → x の小さい方が L', r.slots.eyeL?.variants[0].x === 150 && r.slots.eyeR?.variants[0].x === 250);
  r = buildCharacter(sizeOf([L('目', 150, 150), L('目', 250, 150), ...ref]), T, OPT).character;
  check('build: 並びが逆でも同じ', r.slots.eyeL?.variants[0].x === 150 && r.slots.eyeR?.variants[0].x === 250);
  r = buildCharacter(sizeOf([L('腕', 120, 270), ...ref, body]), T, OPT).character;
  check('build: 1 枚だけ・中心より左 → L', !!r.slots.armUpperL && !r.slots.armUpperR);
  r = buildCharacter(sizeOf([L('腕', 280, 270), ...ref, body]), T, OPT).character;
  check('build: 1 枚だけ・中心より右 → R', !!r.slots.armUpperR && !r.slots.armUpperL);
  r = buildCharacter(sizeOf([L('耳', 100, 100), L('耳', 300, 100), ...ref]), T, OPT).character;
  check('build: 耳 2 枚 → 左右', r.slots.earL?.variants[0].x === 100 && r.slots.earR?.variants[0].x === 300);
  r = buildCharacter(sizeOf([L('目（左）', 150, 150), L('目', 260, 150), ...ref]), T, OPT).character;
  check('build: 片方が決まっていれば残りはもう片方', r.slots.eyeL?.variants.length === 1 && r.slots.eyeR?.variants[0].x === 260);
  r = buildCharacter(sizeOf([L('腕', 120, 270), L('腕', 280, 270), L('前腕', 100, 360), L('前腕', 300, 360), L('手', 90, 440), L('手', 310, 440), ...ref]), T, OPT).character;
  check('build: 腕・前腕・手がそれぞれ左右へ', r.slots.armUpperL!.variants[0].x === 120 && r.slots.armUpperR!.variants[0].x === 280 && r.slots.armLowerL!.variants[0].x === 100 && r.slots.handR!.variants[0].x === 310);
  // 足の読み
  r = buildCharacter(sizeOf([L('足', 180, 700), L('足', 230, 700), L('すね', 180, 600), L('すね', 230, 600), ...ref]), T, OPT).character;
  check('build: 「足」はすね・太ももがあれば足先', !!r.slots.footL && !!r.slots.footR && !!r.slots.legLowerL && !r.slots.legUpperL, Object.keys(r.slots).join());
  r = buildCharacter(sizeOf([L('足', 180, 500), L('足', 230, 500), ...ref]), T, OPT).character;
  check('build: 「足」だけなら脚（太もも）', !!r.slots.legUpperL && !!r.slots.legUpperR && !r.slots.footL, Object.keys(r.slots).join());
  r = buildCharacter(sizeOf([L('脚', 180, 500), L('脚', 230, 500), L('足', 180, 700), L('足', 230, 700), ...ref]), T, OPT).character;
  check('build: 脚 + 足 → 太もも + 足先', !!r.slots.legUpperL && !!r.slots.footR && !r.slots.legUpperL?.variants.some((v) => v.y === 700));
  // 重なる同名はバリエーション（同じ目の替え絵）
  r = buildCharacter(sizeOf([L('目/笑顔', 150, 150), L('目/基本', 151, 150), L('目/笑顔', 250, 150), ...ref]), T, OPT).character;
  check('build: 同じ場所で重なる「目/…」は 1 つのスロットのバリエーション', r.slots.eyeL?.variants.length === 2 && r.slots.eyeR?.variants.length === 1, JSON.stringify(Object.entries(r.slots).map(([k, v]) => [k, v.variants.length])));
  // 横向き
  const TS = mkTemplate('side');
  r = buildCharacter(sizeOf([L('腕', 150, 270), L('腕', 160, 280), ...ref]), TS, OPT).character;
  check('build: 横向きは上にある絵が R（手前）', r.slots.armUpperR?.variants[0].x === 150 && r.slots.armUpperL?.variants[0].x === 160 && r.view === 'side');
}
{
  // 3-3 08 の種類・同じスロットに複数・上限
  const L = (name: string, x: number, y: number, extra: Partial<RigSourceLayer> = {}): RigSourceLayer => ({ name, path: [], image: rect(0, 0, 20, 20, [9, 9, 9]).image, x, y, hidden: false, ...extra });
  const kinds: PartKind[] = ['head', 'face', 'mouth', 'hair', 'body', 'accessory'];
  const src: RigSource = { name: 'k', width: 400, height: 800, scale: 1, skipped: 0, layers: [
    ...kinds.map((k, i) => L(`パーツ${i}`, 100 + i * 30, 100, { kind: k })),
    L('パーツ目1', 150, 150, { kind: 'eye' }), L('パーツ目2', 250, 150, { kind: 'eye' }),
    L('パーツ腕1', 100, 300, { kind: 'arm' }), L('パーツ腕2', 300, 300, { kind: 'arm' }),
    L('パーツ耳', 90, 120, { kind: 'ear' }), L('自由', 0, 0, { kind: 'custom' }),
  ] };
  const r = buildCharacter(src, T, OPT).character;
  check('build: 08 の kind で割り当て（単独のスロット）', !!r.slots.head && !!r.slots.face && !!r.slots.mouth && !!r.slots.hairFront && !!r.slots.body && !!r.slots.bodyAcc);
  check('build: 08 の kind（目・腕・耳）は位置で左右へ', r.slots.eyeL?.variants[0].x === 150 && r.slots.eyeR?.variants[0].x === 250 && !!r.slots.armUpperL && !!r.slots.armUpperR && !!r.slots.earL);
  check('build: kind が custom は loose', r.loose.length === 1 && r.loose[0].name === '自由');
  const two: RigSource = { name: 'v', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('前髪', 100, 80), L('前髪', 110, 80), L('前髪/特別', 120, 80)] };
  const t2 = buildCharacter(two, T, OPT).character;
  check('build: 同じスロットの 2 枚目からはバリエーション', t2.slots.hairFront.variants.map((v) => v.name).join() === '基本,前髪,特別', t2.slots.hairFront.variants.map((v) => v.name).join());
  const many: RigSource = { name: 'm', width: 400, height: 800, scale: 1, skipped: 0, layers: Array.from({ length: 30 }, (_, i) => L(`前髪/案${i}`, 100, 80)) };
  const m = buildCharacter(many, T, OPT);
  check('build: 上限（RIG_MAX_VARIANTS）を超えた分は loose', m.character.slots.hairFront.variants.length === RIG_MAX_VARIANTS && m.character.loose.length === 30 - RIG_MAX_VARIANTS && m.notes.includes(`未割り当て ${30 - RIG_MAX_VARIANTS}`));
  const dup: RigSource = { name: 'd', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('前髪/A', 100, 80), L('前髪/A', 100, 80)] };
  check('build: 同じバリエーション名は番号を付けて区別', buildCharacter(dup, T, OPT).character.slots.hairFront.variants.map((v) => v.name).join() === 'A,A 2');
  const empty = buildCharacter({ name: 'e', width: 100, height: 100, layers: [], scale: 1, skipped: 0 }, T, { ...OPT, joints: 'fit', splitLimbs: true, fillHidden: true });
  check('build: 絵が無くても落ちない（notes は空）', Object.keys(empty.character.slots).length === 0 && empty.notes.length === 0);
}
{
  // 3-4 関節の決め方
  const art = makeArt(trueJoints(T, 2, 0, 0), 2);
  const src = sourceFromArt(art, 800, 1600, (id) => SLOT_JP[id] ?? id);
  const tpl = buildCharacter(src, T, { ...OPT, joints: 'template' }).character;
  check('build: template = テンプレートの関節 × 幅の比', Object.entries(T.joints).every(([b, p]) => Math.abs(tpl.joints[b].x - p.x * 2) < 1e-9 && Math.abs(tpl.joints[b].y - p.y * 2) < 1e-9));
  const auto = buildCharacter(src, T, OPT).character;
  check('build: auto・縦横比が同じ → template', Object.entries(tpl.joints).every(([b, p]) => auto.joints[b].x === p.x && auto.joints[b].y === p.y));
  const wide = buildCharacter({ ...src, width: 1200 }, T, OPT).character;
  const fit = buildCharacter(src, T, { ...OPT, joints: 'fit' }).character;
  check('build: auto・縦横比が違う → fit（template と違う）', wide.joints.elbowL === undefined && (wide.joints.head.x !== tpl.joints.head.x || wide.joints.head.y !== tpl.joints.head.y));
  const near = (a: Vec2, b: Vec2, e: number) => dist(a, b) <= e;
  check('build: fit はほぼ真の位置（ひじ・ひざ・首が 20 画素以内）', near(fit.joints.armLowerL, trueJoints(T, 2, 0, 0).armLowerL, 20) && near(fit.joints.legLowerR, trueJoints(T, 2, 0, 0).legLowerR, 20) && near(fit.joints.neck, trueJoints(T, 2, 0, 0).neck, 20),
    `elbow ${dist(fit.joints.armLowerL, trueJoints(T, 2, 0, 0).armLowerL).toFixed(1)}`);
  check('build: 関節は全部の骨', HUMANOID_BONES.every((b) => !!fit.joints[b.id]));
  await writePng('build-fit.png', (() => {
    const img = compose(fit, T);
    const J = trueJoints(T, 2, 0, 0);
    for (const b of HUMANOID_BONES) { if (J[b.id]) dot(img, J[b.id], [0, 160, 0], 5); dot(img, fit.joints[b.id], [230, 0, 0], 3); }
    return img;
  })());
}

// ======================================================================================
// 4. fitGlobal・fitJoints
// ======================================================================================
{
  const e = templateBox(T);
  const k = 1.5;
  const bounds: Rect = { x: 300, y: 200, w: e.w * k, h: e.h * k };
  const g = fitGlobal(T, bounds);
  const ok = Object.entries(T.joints).every(([b, p]) => {
    const ex = bounds.x + bounds.w / 2 + (p.x - (e.x + e.w / 2)) * k;
    const ey = bounds.y + bounds.h + (p.y - (e.y + e.h)) * k;
    return Math.abs(g[b].x - ex) < 1e-6 && Math.abs(g[b].y - ey) < 1e-6;
  });
  check('fitGlobal: 外接を bounds へ（倍率・足もと・中心）', ok);
  check('fitGlobal: 縦横同じ倍率', Math.abs(dist(g.head, g.root) / dist(T.joints.head, T.joints.root) - k) < 1e-9 && Math.abs(Math.abs(g.handR.x - g.handL.x) / Math.abs(T.joints.handR.x - T.joints.handL.x) - k) < 1e-9);
  const wide = fitGlobal(T, { x: 0, y: 0, w: 2000, h: e.h });
  check('fitGlobal: 横に余るときは縦に合わせ、中心を合わせる', Math.abs(dist(wide.head, wide.root) - dist(T.joints.head, T.joints.root)) < 1e-6 && Math.abs(wide.root.x - 1000) < 1e-6 && Math.abs(wide.root.y - (e.h + (T.joints.root.y - (e.y + e.h)))) < 1e-6);
  check('fitGlobal: 全部の骨を返す・テンプレートは変えない', HUMANOID_BONES.every((b) => !!g[b.id]) && T.joints.root.y === 780);
  const flat = fitGlobal(T, { x: 0, y: 0, w: 0, h: 0 });
  check('fitGlobal: 潰れた bounds でも有限', Object.values(flat).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
}
{
  // fitJoints: 絵を 1.3 倍・ずらした物
  const k = 1.3, ox = 140, oy = 60;
  const J = trueJoints(T, k, ox, oy);
  const art = makeArt(J, k);
  const W = 700, H = 1150;
  const src = sourceFromArt(art, W, H, (id) => SLOT_JP[id] ?? id);
  const base = buildCharacter(src, T, { ...OPT, joints: 'template' }).character; // 絵の入れ物
  const all = Object.values(art);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of all) { x0 = Math.min(x0, a.x); y0 = Math.min(y0, a.y); x1 = Math.max(x1, a.x + a.image.width); y1 = Math.max(y1, a.y + a.image.height); }
  const g = fitGlobal(T, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  const c0: RigCharacter = { ...base, joints: g };
  const before = JSON.stringify(c0.joints);
  const fj = fitJoints(c0, T);
  check('fitJoints: 引数は書き換えない', JSON.stringify(c0.joints) === before && fj !== c0.joints);
  const limits: [string, string, string][] = [['armLowerL', 'armLowerL', 'armUpperL'], ['armLowerR', 'armLowerR', 'armUpperR'], ['legLowerL', 'legLowerL', 'legUpperL'], ['legLowerR', 'legLowerR', 'legUpperR'], ['neck', 'neck', 'body']];
  const details: string[] = [];
  let all5 = true;
  for (const [bone, slotA, slotB] of limits) {
    const err = dist(fj[bone], J[bone]);
    const lim = 0.05 * Math.max(lenOf(firstAtt(c0, slotA)), lenOf(firstAtt(c0, slotB)));
    const gerr = dist(g[bone], J[bone]);
    details.push(`${bone} ${err.toFixed(1)}/${lim.toFixed(1)}(global ${gerr.toFixed(1)})`);
    if (err > lim) all5 = false;
  }
  check('fitJoints: ひじ・ひざ・首が真の位置から絵の長辺の 5% 以内', all5, details.join(' '));
  const lenOfBone = (b: string): number => lenOf(firstAtt(c0, b === 'handL' || b === 'handR' ? 'armLower' + b.slice(-1) : b === 'footL' || b === 'footR' ? 'legLower' + b.slice(-1) : b));
  const ends: [string, number][] = ['handL', 'handR', 'footL', 'footR'].map((b) => [b, dist(fj[b], J[b])]);
  check('fitJoints: 手首・足首も絵の長辺の 10% 以内', ends.every(([b, e]) => e <= 0.1 * Math.max(lenOfBone(b), 40)), ends.map(([b, e]) => `${b} ${e.toFixed(1)}`).join(' '));
  const roots: [string, number][] = ['armUpperL', 'armUpperR', 'legUpperL', 'legUpperR'].map((b) => [b, dist(fj[b], J[b])]);
  check('fitJoints: 肩・股も絵の長辺の 20% 以内', roots.every(([b, e]) => e <= 0.2 * lenOfBone(b)), roots.map(([b, e]) => `${b} ${e.toFixed(1)}`).join(' '));
  const head = fj.eyeL, mouth = fj.mouth;
  check('fitJoints: 目・口は絵の中心', dist(head, J.eyeL) < 2 && dist(mouth, J.mouth) < 2 && dist(fj.browR, J.browR) < 2);
  check('fitJoints: 髪は頭の関節との位置関係をテンプレートのまま保つ', (['hairFront', 'hairBack', 'hairSideL', 'hairSideR'] as const).every((h) => dist(fj[h], { x: g[h].x + fj.head.x - g.head.x, y: g[h].y + fj.head.y - g.head.y }) < 1e-6));
  const feet = [art.footL, art.footR];
  const fy = Math.max(...feet.map((s) => s.y + s.image.height));
  check('fitJoints: 足もと = 両足の絵の下端の中央', Math.abs(fj.root.y - fy) <= 1 && Math.abs(fj.root.x - (Math.min(art.footL.x, art.footR.x) + Math.max(art.footL.x + art.footL.image.width, art.footR.x + art.footR.image.width)) / 2) <= 1);
  // 絵の無い骨は元のまま
  const part = { ...c0, slots: { armUpperL: c0.slots.armUpperL, armLowerL: c0.slots.armLowerL } };
  const fp = fitJoints(part, T);
  check('fitJoints: 絵の無い骨は、いちばん近い合わせた親のずれを足す', Math.abs(fp.legLowerL.x - g.legLowerL.x - (fp.hip.x - g.hip.x)) < 1e-6 && Math.abs(fp.legLowerL.y - g.legLowerL.y - (fp.hip.y - g.hip.y)) < 1e-6 && Math.abs(fp.skirt.x - g.skirt.x - (fp.hip.x - g.hip.x)) < 1e-6);
  // 重ならないとき（パーツが離れている）は長い軸の端
  const sep = { ...c0, slots: { armUpperL: c0.slots.armUpperL, armLowerL: { variants: [{ ...c0.slots.armLowerL.variants[0], x: c0.slots.armLowerL.variants[0].x - 60, y: c0.slots.armLowerL.variants[0].y }], active: 0 } } };
  const fs = fitJoints(sep, T);
  const lw = sep.slots.armLowerL.variants[0];
  check('fitJoints: 重ならなければ長い軸の端（親の絵に近い方）', fs.armLowerL.y < lw.y + lw.image.height * 0.5 && fs.armLowerL.y >= lw.y, `${fs.armLowerL.y.toFixed(1)} in ${lw.y}..${lw.y + lw.image.height}`);
  await writePng('fit-joints.png', (() => {
    const img = compose(c0, T);
    for (const b of HUMANOID_BONES) { dot(img, g[b.id], [0, 0, 255], 3); if (J[b.id]) dot(img, J[b.id], [0, 170, 0], 6); dot(img, fj[b.id], [230, 0, 0], 3); }
    return img;
  })());
}

// ======================================================================================
// 5. splitLimbs
// ======================================================================================
function bend(upper: Attachment, lower: Attachment, pivot: Vec2, deg: number, w: number, h: number): RGBAImage {
  const img = canvas(w, h);
  paint(img, upper.image, upper.x, upper.y);
  const r = (deg * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  const out = canvas(w, h);
  // 下の絵を pivot まわりに逆写像で回す
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x + 0.5 - pivot.x, dy = y + 0.5 - pivot.y;
    const sx = Math.floor(dx * cs + dy * sn + pivot.x), sy = Math.floor(-dx * sn + dy * cs + pivot.y);
    const ix = sx - lower.x, iy = sy - lower.y;
    if (ix < 0 || iy < 0 || ix >= lower.image.width || iy >= lower.image.height) continue;
    const s = (iy * lower.image.width + ix) * 4;
    if (lower.image.data[s + 3] > 0) out.data.set(lower.image.data.subarray(s, s + 4), (y * w + x) * 4);
  }
  paint(img, out, 0, 0);
  return img;
}
{
  const J = trueJoints(T, 1, 0, 0);
  const W = 400, H = 800;
  const cap = capsule(J.armUpperL, J.handL, 15, [200, 80, 80]);
  const capV = capsule(J.armUpperL, J.handL, 15, [80, 80, 200]);
  const legL = capsule(J.legUpperL, J.footL, 20, [60, 160, 60]);
  const legR = capsule(J.legUpperR, J.footR, 20, [60, 160, 160]);
  const mkSlot = (...s: Shape[]): SlotContent => ({ active: 0, variants: s.map((x, i) => ({ id: 'a' + (i + 1), name: 'v' + i, image: x.image, x: x.x, y: x.y })) });
  const base: RigCharacter = {
    version: 1, name: 's', family: 'humanoid', templateId: T.id, view: 'front', width: W, height: H, joints: J,
    slots: { armUpperL: { ...mkSlot(cap, capV), variants: [
      { id: 'a1', name: '基本', image: cap.image, x: cap.x, y: cap.y }, { id: 'a2', name: '別色', image: capV.image, x: capV.x, y: capV.y }] },
      legUpperL: mkSlot(legL), legUpperR: mkSlot(legR) },
    customSlots: [], z: {}, skins: [], loose: [], poseMatch: 1, nextId: 10,
  };
  const snap = JSON.stringify(Object.keys(base.slots));
  const { character: sc, count } = splitLimbs(base, T);
  check('splitLimbs: 腕 1 + 脚 2 = 3 か所', count === 3 && !!sc.slots.armLowerL && !!sc.slots.legLowerL && !!sc.slots.legLowerR && !sc.slots.armLowerR);
  check('splitLimbs: 引数は書き換えない・変わらない物は共有', JSON.stringify(Object.keys(base.slots)) === snap && !base.slots.armLowerL && base.slots.armUpperL.variants[0].image === cap.image && sc.nextId === 10 + 2 + 1 + 1 && base.nextId === 10);
  check('splitLimbs: 全部のバリエーションを分ける・id は上は元のまま・下は新しい', sc.slots.armLowerL.variants.length === 2 && sc.slots.armUpperL.variants.map((v) => v.id).join() === 'a1,a2' && sc.slots.armLowerL.variants.every((v) => /^a1\d$/.test(v.id)) && sc.slots.armLowerL.variants.map((v) => v.name).join() === '基本,別色');
  const up = sc.slots.armUpperL.variants[0], lo = sc.slots.armLowerL.variants[0];
  const el = J.armLowerL;
  // 2 枚の和が元を覆う
  let missing = 0, total = 0;
  for (let y = cap.y; y < cap.y + cap.image.height; y++) for (let x = cap.x; x < cap.x + cap.image.width; x++) {
    const a = cap.image.data[((y - cap.y) * cap.image.width + (x - cap.x)) * 4 + 3];
    if (a === 0) continue;
    total++;
    if (alphaAt(up, x, y) === 0 && alphaAt(lo, x, y) === 0) missing++;
  }
  check('splitLimbs: 2 枚の和が元の絵を覆う', missing === 0 && total > 1000, `missing ${missing}/${total}`);
  // 上は肩側・下は手首側
  const upBottom = up.y + up.image.height, loTop = lo.y;
  check('splitLimbs: 上は肩側・下は手首側（関節の線で切れる）', up.y <= J.armUpperL.y && lo.y + lo.image.height >= J.handL.y && upBottom > el.y && loTop < el.y);
  // 関節の円が両方にある
  const r = 15 * 0.9;
  let holeU = 0, holeL = 0, inDisc = 0;
  for (let y = Math.floor(el.y - r); y <= el.y + r; y++) for (let x = Math.floor(el.x - r); x <= el.x + r; x++) {
    if (Math.hypot(x + 0.5 - el.x, y + 0.5 - el.y) > r) continue;
    if (alphaAt({ id: '', name: '', image: cap.image, x: cap.x, y: cap.y }, x, y) === 0) continue;
    inDisc++;
    if (alphaAt(up, x, y) === 0) holeU++;
    if (alphaAt(lo, x, y) === 0) holeL++;
  }
  check('splitLimbs: 関節を中心とした円が両方の絵にある', inDisc > 100 && holeU === 0 && holeL === 0, `disc ${inDisc} 上の穴 ${holeU} 下の穴 ${holeL}`);
  // 曲げても隙間が無い
  const results: string[] = [];
  let gapsAll = 0;
  for (const deg of [45, -45, 90]) {
    const img = bend(up, lo, el, deg, W, H);
    let gaps = 0;
    for (let y = Math.floor(el.y - r); y <= el.y + r; y++) for (let x = Math.floor(el.x - r); x <= el.x + r; x++) {
      if (Math.hypot(x + 0.5 - el.x, y + 0.5 - el.y) > r) continue;
      if (img.data[(y * W + x) * 4 + 3] === 0) gaps++;
    }
    results.push(`${deg}°:${gaps}`);
    gapsAll += gaps;
  }
  check('splitLimbs: ひじを 45・-45・90 度曲げても関節のまわりに α 0 の穴が無い', gapsAll === 0, results.join(' '));
  await writePng('split-before-after.png', (() => {
    const img = canvas(W * 3, H, [235, 235, 240]);
    const orig = compose(base, T, null), cut = compose(sc, T, null);
    paint(img, orig, 0, 0);
    paint(img, cut, W, 0);
    paint(img, bend(up, lo, el, 45, W, H), W * 2, 0);
    for (const b of ['armUpperL', 'armLowerL', 'handL', 'legLowerL', 'legLowerR']) { dot(img, J[b], [230, 0, 0], 4); dot(img, { x: J[b].x + W, y: J[b].y }, [230, 0, 0], 4); dot(img, { x: J[b].x + W * 2, y: J[b].y }, [230, 0, 0], 4); }
    return img;
  })());
  // 脚: 膝で曲げる
  const lu = sc.slots.legUpperR.variants[0], ll = sc.slots.legLowerR.variants[0];
  const kn = J.legLowerR;
  let kmiss = 0, kg = 0;
  const imgK = bend(lu, ll, kn, -45, W, H);
  for (let y = Math.floor(kn.y - 18); y <= kn.y + 18; y++) for (let x = Math.floor(kn.x - 18); x <= kn.x + 18; x++) {
    if (Math.hypot(x + 0.5 - kn.x, y + 0.5 - kn.y) > 18) continue;
    if (imgK.data[(y * W + x) * 4 + 3] === 0) kg++;
    if (alphaAt(lu, x, y) === 0 && alphaAt(ll, x, y) === 0) kmiss++;
  }
  check('splitLimbs: 脚もひざで分ける（隙間なし）', kmiss === 0 && kg === 0, `kmiss ${kmiss} gap ${kg}`);
  // 既に前腕がある・絵が無い・関節が重なる → 分けない
  const has = splitLimbs({ ...base, slots: { armUpperL: base.slots.armUpperL, armLowerL: mkSlot(capsule(J.armLowerL, J.handL, 10, [1, 1, 1])) } }, T);
  check('splitLimbs: 前腕が既にあれば分けない（同じ物を返す）', has.count === 0 && has.character.slots.armUpperL === base.slots.armUpperL);
  const none = splitLimbs({ ...base, slots: {} }, T);
  check('splitLimbs: 絵が無ければ 0', none.count === 0);
  const same = splitLimbs({ ...base, joints: { ...J, armLowerL: J.armUpperL, legLowerL: J.legUpperL, legLowerR: J.legUpperR } }, T);
  check('splitLimbs: 関節が同じ位置（向きが決まらない）なら分けない', same.count === 0);
  const shifted = splitLimbs({ ...base, joints: { ...J, armLowerL: { x: J.armLowerL.x + 3000, y: J.armLowerL.y } } }, T);
  check('splitLimbs: 絵の外に関節があれば分けない', shifted.count === 2, `count ${shifted.count}`);
}

// ======================================================================================
// 6. fillHidden
// ======================================================================================
{
  // 奥の「胴体」は手前の腕に隠れていた所が抜けている。腕は胴体の右へはみ出している
  const W = 400, H = 400;
  const bodyArt = shape({ x: 100, y: 100, w: 100, h: 200 }, (px, py) => !(px >= 150 && px < 200 && py >= 150 && py < 250), [180, 120, 60]);
  // 色に勾配を付ける（縁の色が広がることを見る）
  for (let j = 0; j < bodyArt.image.height; j++) for (let i = 0; i < bodyArt.image.width; i++) {
    const o = (j * bodyArt.image.width + i) * 4;
    if (bodyArt.image.data[o + 3]) bodyArt.image.data[o] = 100 + i;
  }
  const armArt = rect(140, 140, 120, 120, [60, 60, 200]);
  const att = (id: string, s: Shape): Attachment => ({ id, name: '基本', image: s.image, x: s.x, y: s.y });
  const base: RigCharacter = {
    version: 1, name: 'f', family: 'humanoid', templateId: T.id, view: 'front', width: W, height: H, joints: T.joints,
    slots: { body: { active: 0, variants: [att('a1', bodyArt)] }, armUpperL: { active: 0, variants: [att('a2', armArt)] } },
    customSlots: [], z: {}, skins: [], loose: [], poseMatch: 1, nextId: 3,
  };
  const body0 = base.slots.body.variants[0];
  const copy = new Uint8ClampedArray(body0.image.data);
  const res = fillHidden(base, T, { reach: 20 });
  check('fillHidden: 1 か所を埋める', res.filled === 1 && res.character !== base);
  const nb = res.character.slots.body.variants[0];
  check('fillHidden: 引数は書き換えない・手前のスロットは同じ物', body0.image.data.every((v, i) => v === copy[i]) && base.slots.body.variants[0] === body0
    && res.character.slots.armUpperL === base.slots.armUpperL);
  // 自分の画素は変わらない
  let changed = 0, own = 0;
  for (let y = body0.y; y < body0.y + body0.image.height; y++) for (let x = body0.x; x < body0.x + body0.image.width; x++) {
    const oi = ((y - body0.y) * body0.image.width + (x - body0.x)) * 4;
    if (body0.image.data[oi + 3] === 0) continue;
    own++;
    const ni = ((y - nb.y) * nb.image.width + (x - nb.x)) * 4;
    for (let k = 0; k < 4; k++) if (nb.image.data[ni + k] !== body0.image.data[oi + k]) { changed++; break; }
  }
  check('fillHidden: 自分の画素は変わらない', changed === 0 && own > 5000, `own ${own} changed ${changed}`);
  // 新しく増えた画素は全部、手前の絵の上（見えていた所へはみ出さない）
  let spill = 0, added = 0, nearOk = 0, nearTotal = 0;
  for (let y = nb.y; y < nb.y + nb.image.height; y++) for (let x = nb.x; x < nb.x + nb.image.width; x++) {
    const ni = ((y - nb.y) * nb.image.width + (x - nb.x)) * 4;
    if (nb.image.data[ni + 3] === 0 || alphaAt(body0, x, y) > 0) continue;
    added++;
    if (alphaAt(armArt as unknown as Attachment & { image: RGBAImage }, x, y) === 0 && !(x >= armArt.x && x < armArt.x + armArt.image.width && y >= armArt.y && y < armArt.y + armArt.image.height)) spill++;
  }
  check('fillHidden: 増えた画素は全部、手前の絵の下（はみ出さない）', spill === 0 && added > 500, `added ${added} spill ${spill}`);
  // 穴の縁（自分の画素に接する所）は埋まる
  for (let y = 150; y < 250; y++) {
    const x = 150; // 穴の左の縁のすぐ右
    nearTotal++;
    const ni = ((y - nb.y) * nb.image.width + (x - nb.x)) * 4;
    if (nb.image.data[ni + 3] > 200) nearOk++;
  }
  check('fillHidden: 隠れていた範囲（縁に近い所）が埋まる', nearOk === nearTotal, `${nearOk}/${nearTotal}`);
  // 色は縁の色が広がる
  const edge = ((200 - nb.y) * nb.image.width + (149 - nb.x)) * 4;
  const filled = ((200 - nb.y) * nb.image.width + (152 - nb.x)) * 4;
  check('fillHidden: 縁の色を内側へ広げる', nb.image.data[filled] === nb.image.data[edge] && nb.image.data[filled + 1] === 120 && nb.image.data[filled + 2] === 60,
    `edge ${nb.image.data[edge]} filled ${nb.image.data[filled]},${nb.image.data[filled + 1]},${nb.image.data[filled + 2]}`);  // 遠い所は埋めない（reach 20）。穴の中心は縁から 25 以上離れている
  const far = ((200 - nb.y) * nb.image.width + (175 - nb.x)) * 4;
  check('fillHidden: 縁から reach より遠い所は埋めない', nb.image.data[far + 3] === 0, `α ${nb.image.data[far + 3]}`);
  // α は端で薄くなる
  const a1 = nb.image.data[((200 - nb.y) * nb.image.width + (151 - nb.x)) * 4 + 3];
  const a2 = nb.image.data[((200 - nb.y) * nb.image.width + (166 - nb.x)) * 4 + 3];
  check('fillHidden: α は縁から離れるほど薄い', a1 > a2 && a2 > 0, `${a1} > ${a2}`);
  // 右へはみ出す手前の腕の下: 外接が広がり x・y が直る
  const grownL = nb.x === body0.x && nb.image.width >= body0.image.width;
  const growR = nb.x + nb.image.width > body0.x + body0.image.width && nb.y <= body0.y;
  check('fillHidden: 外へ広がった分、画像の大きさと x・y を直す', growR && grownL, `${nb.x},${nb.y} ${nb.image.width}x${nb.image.height} (元 ${body0.x},${body0.y} ${body0.image.width}x${body0.image.height})`);
  // 既定の reach: 長辺の 12% 最大 48
  const def = fillHidden(base, T);
  const nd = def.character.slots.body.variants[0];
  check('fillHidden: 既定の reach（長辺 200 の 12% = 24）', def.filled === 1 && nd.image.data[((200 - nd.y) * nd.image.width + (172 - nd.x)) * 4 + 3] > 0 && nd.image.data[((200 - nd.y) * nd.image.width + (178 - nd.x)) * 4 + 3] === 0);
  // 手前に何も無ければ同じ物
  const alone = fillHidden({ ...base, slots: { body: base.slots.body } }, T);
  check('fillHidden: 手前に絵が無ければ同じ物を返す', alone.filled === 0 && alone.character.slots.body === base.slots.body);
  // 手前でも後ろにあるスロット（奥）の絵は隠さない: 腕を奥の hairBack にしても埋まらない
  const behind = fillHidden({ ...base, slots: { hairBack: { active: 0, variants: [att('a9', armArt)] }, body: base.slots.body } }, T);
  check('fillHidden: 奥にある絵は隠さない（胴体は埋めない）', behind.character.slots.body === base.slots.body && behind.character.slots.hairBack !== undefined);
  // バリエーション全部・active はそのまま
  const two = fillHidden({ ...base, slots: { ...base.slots, body: { active: 1, variants: [att('a1', bodyArt), att('a5', bodyArt)] } } }, T, { reach: 20 });
  check('fillHidden: 全部のバリエーションを埋める・active と id はそのまま', two.character.slots.body.active === 1 && two.character.slots.body.variants.length === 2 && two.character.slots.body.variants[1].id === 'a5'
    && two.character.slots.body.variants.every((v) => v.image !== bodyArt.image));
  await writePng('fill-before-after.png', (() => {
    const img = canvas(W * 3, H, [235, 235, 240]);
    paint(img, compose({ ...base, slots: { body: base.slots.body } }, T, null), 0, 0);
    const behindArm = canvas(W, H, [235, 235, 240]);
    paint(behindArm, nb.image, nb.x, nb.y);
    paint(img, behindArm, W, 0);
    paint(img, compose(res.character, T, null), W * 2, 0);
    return img;
  })());
}

// ======================================================================================
// 7. addVariants
// ======================================================================================
{
  const L = (name: string, x: number, y: number, path: string[] = [], hidden = false, w = 20, h = 10): RigSourceLayer =>
    ({ name, path, image: rect(0, 0, w, h, [50, 50, 50]).image, x, y, hidden });
  const base = buildCharacter({ name: 'b', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('目（左）', 150, 150), L('前髪', 100, 80), L('頭', 100, 20)] }, T, OPT).character;
  const snap = JSON.stringify(Object.keys(base.slots).map((k) => [k, base.slots[k].variants.length]));
  const other: RigSource = { name: 'o', width: 800, height: 1600, scale: 1, skipped: 0, layers: [
    L('目（左）/笑顔', 300, 300, [], false, 40, 20),
    L('ショート', 200, 160, ['前髪'], false, 100, 40),
    L('ロング', 200, 160, ['前髪'], true, 100, 40),
    L('レイヤー 1', 0, 0), L('謎', 0, 0),
    L('ガイド', 0, 0),
    L('目（右）', 500, 300, [], false, 40, 20),
  ] };
  const r = addVariants(base, T, other, '追加');
  check('addVariants: 名前の合う物を足す', r.added === 4 && r.character.slots.eyeL.variants.length === 2 && r.character.slots.hairFront.variants.length === 3 && r.character.slots.eyeR.variants.length === 1, `added ${r.added}`);
  check('addVariants: 名前 = / の後ろ・グループの子の名前・無ければ label', r.character.slots.eyeL.variants[1].name === '笑顔' && r.character.slots.hairFront.variants.map((v) => v.name).join() === '基本,ショート,ロング' && r.character.slots.eyeR.variants[0].name === '追加');
  const ev = r.character.slots.eyeL.variants[1];
  check('addVariants: 幅の比（0.5）で位置と絵を合わせる', ev.x === 150 && ev.y === 150 && ev.image.width === 20 && ev.image.height === 10, `${ev.x},${ev.y} ${ev.image.width}x${ev.image.height}`);
  check('addVariants: 合わない名前は notes・ガイドは読み飛ばす', r.notes.includes('2 枚は名前が合いませんでした') && r.notes.includes('1 枚を読み飛ばしました'), r.notes.join(' | '));
  check('addVariants: 元は変えない・active はそのまま・id は続き', JSON.stringify(Object.keys(base.slots).map((k) => [k, base.slots[k].variants.length])) === snap
    && r.character.slots.eyeL.active === 0 && r.character.nextId === base.nextId + 4 && r.character.slots.eyeL.variants[1].id === 'a' + base.nextId && base.nextId === 4);
  check('addVariants: 足した先でない物は同じ物を共有', r.character.slots.head === base.slots.head && r.character.slots.eyeL.variants[0] === base.slots.eyeL.variants[0]);
  const same = addVariants(base, T, { ...other, layers: [L('レイヤー 3', 0, 0)] }, 'x');
  check('addVariants: 何も足せなければ同じキャラクター', same.added === 0 && same.character === base && same.notes.includes('1 枚は名前が合いませんでした'));
  // 上限
  const full = buildCharacter({ name: 'f', width: 400, height: 800, scale: 1, skipped: 0, layers: Array.from({ length: RIG_MAX_VARIANTS }, (_, i) => L(`前髪/案${i}`, 100, 80)) }, T, OPT).character;
  const over = addVariants(full, T, { name: 'o', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('前髪/あふれ', 100, 80)] }, 'x');
  check('addVariants: 上限を守る', over.added === 0 && over.character.slots.hairFront.variants.length === RIG_MAX_VARIANTS && over.notes.some((n) => n.includes('上限')));
  // 新しいスロット・左右なし
  const sideless = addVariants(base, T, { name: 's', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('眉', 260, 130)] }, '眉差し');
  check('addVariants: 左右なしの名前は位置で決める（新しいスロットは active 0）', sideless.character.slots.browR?.variants[0].name === '眉差し' && sideless.character.slots.browR.active === 0);
  const dupName = addVariants(base, T, { name: 's', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('前髪', 100, 80)] }, '基本');
  check('addVariants: 名前が重なれば番号を付ける', dupName.character.slots.hairFront.variants.map((v) => v.name).join() === '基本,基本 2');
  // 自由なパーツ
  const withCustom: RigCharacter = { ...base, customSlots: [{ id: 'c1', name: '羽', bone: 'chest', group: 'other', z: 5, custom: true }] };
  const cu = addVariants(withCustom, T, { name: 'c', width: 400, height: 800, scale: 1, skipped: 0, layers: [L('羽', 10, 10)] }, 'w');
  check('addVariants: 自由なパーツの名前にも合う', cu.added === 1 && cu.character.slots.c1?.variants.length === 1);
}

// ======================================================================================
// 8. 通し（PSD → source → character → split・fill）と速度
// ======================================================================================
{
  const k = 1.3;
  const J = trueJoints(T, k, 100, 40);
  const art = makeArt(J, k);
  // PSD へ: 目（左）はグループでバリエーション 2 つ
  const children: Layer[] = [];
  const order = slotsBackToFront({ customSlots: [], z: {} } as unknown as RigCharacter, T).map((s) => s.id).filter((id) => art[id]);
  for (const id of order) {
    if (id === 'eyeL') {
      const closed = rect(art.eyeL.x, art.eyeL.y + 6, art.eyeL.image.width, 4, [20, 20, 20]);
      children.push(groupLayer('目（左）', [psdLayer('閉じ目', closed, { hidden: true }), psdLayer('基本', art.eyeL)]));
    } else children.push(psdLayer(SLOT_JP[id] ?? id, art[id]));
  }
  children.push(psdLayer('ガイド', rect(0, 0, 700, 1150, [200, 200, 200]), { hidden: true }));
  const bytes = writeTestPsd(700, 1150, children);
  const src = sourceFromPsd(bytes, 'キャラ.psd');
  const { character: c, notes } = buildCharacter(src, T, { splitLimbs: true, fillHidden: true, joints: 'fit' });
  check('通し: PSD → 割り当て（32 スロット前後・loose なし）', Object.keys(c.slots).length === Object.keys(art).length && c.loose.length === 0, `${Object.keys(c.slots).length}/${Object.keys(art).length}`);
  check('通し: 目（左）はグループ = バリエーション 2 つ・基本が active', c.slots.eyeL.variants.map((v) => v.name).join() === '閉じ目,基本' || c.slots.eyeL.variants.map((v) => v.name).sort().join() === '基本,閉じ目');
  check('通し: active は表示中の方', c.slots.eyeL.variants[c.slots.eyeL.active].name === '基本');
  check('通し: notes に件数が入る', notes.some((n) => /^\d+ 枚を割り当て$/.test(n)) && notes.some((n) => n.endsWith('枚を読み飛ばしました')), notes.join(' | '));
  await writePng('build-psd-flow.png', (() => {
    const img = compose(c, T);
    for (const b of HUMANOID_BONES) dot(img, c.joints[b.id], [230, 0, 0], 3);
    return img;
  })());
  // 腕が 1 枚（前腕なし）の PSD
  const oneArm = makeArt(J, k);
  delete oneArm.armLowerL; delete oneArm.armLowerR;
  oneArm.armUpperL = capsule(J.armUpperL, J.handL, 14 * k, col(15));
  oneArm.armUpperR = capsule(J.armUpperR, J.handR, 14 * k, col(18));
  const armOnly = sourceFromArt(oneArm, 700, 1150, (id) => SLOT_JP[id]);
  const split = buildCharacter(armOnly, T, { splitLimbs: true, fillHidden: false, joints: 'fit' });
  check('通し: splitLimbs オプションで腕を分ける・notes', !!split.character.slots.armLowerL && !!split.character.slots.armLowerR && split.notes.includes('2 か所で分けました'), split.notes.join(' | '));
  const el = split.character.joints.armLowerL;
  check('通し: 分けたひじは真のひじの近く（腕 1 枚・手あり）', dist(el, J.armLowerL) < 25, `${dist(el, J.armLowerL).toFixed(1)}`);
  const fl = buildCharacter(sourceFromArt(makeArt(J, k, ['body', 'armUpperL', 'head', 'face', 'hairFront', 'eyeL']), 700, 1150, (id) => SLOT_JP[id]), T, { splitLimbs: false, fillHidden: true, joints: 'fit' });
  check('通し: fillHidden オプションで埋める・notes', fl.notes.some((n) => /^\d+ か所を埋めました$/.test(n)), fl.notes.join(' | '));
}
{
  // 速度: 2048 角・パーツ 32 枚（fit + split + fill 込み）
  const k = 2.56;
  const J = trueJoints(T, k, (2048 - 400 * k) / 2, 0);
  // 腕・脚は 1 枚（上腕だけ）にして split も動かす
  const art = makeArt(J, k);
  for (const side of ['L', 'R']) {
    art['armUpper' + side] = capsule(J['armUpper' + side], J['hand' + side], 14 * k, col(15));
    delete art['armLower' + side];
  }
  const src = sourceFromArt(art, 2048, 2048, (id) => SLOT_JP[id] ?? id);
  const t0 = performance.now();
  const r = buildCharacter(src, T, { splitLimbs: true, fillHidden: true, joints: 'auto' });
  const ms = performance.now() - t0;
  const bytes = Object.values(r.character.slots).reduce((n, s) => n + s.variants.reduce((m, v) => m + v.image.data.length, 0), 0);
  console.log(`      2048 角・パーツ ${src.layers.length} 枚: buildCharacter ${ms.toFixed(0)} ms（画像の合計 ${(bytes / 1048576).toFixed(1)} MB）  notes: ${r.notes.join(' / ')}`);
  check('速度: 2048 角・パーツ 30 枚（fit・split・fill 込み）が 10 秒以内', ms < 10000 && src.layers.length >= 30, `${ms.toFixed(0)} ms`);
  // 4096 角
  const k2 = 5.12;
  const J2 = trueJoints(T, k2, (4096 - 400 * k2) / 2, 0);
  const art2 = makeArt(J2, k2);
  const src2 = sourceFromArt(art2, 4096, 4096, (id) => SLOT_JP[id] ?? id);
  const t1 = performance.now();
  const r2 = buildCharacter(src2, T, { splitLimbs: true, fillHidden: true, joints: 'auto' });
  const ms2 = performance.now() - t1;
  console.log(`      4096 角・パーツ ${src2.layers.length} 枚: buildCharacter ${ms2.toFixed(0)} ms  notes: ${r2.notes.join(' / ')}`);
  check('速度: 4096 角・パーツ 30 枚超が 10 秒以内', ms2 < 10000 && src2.layers.length >= 30, `${ms2.toFixed(0)} ms`);
}

// ======================================================================================
// 10. レビューの指摘
// ======================================================================================
{
  const L = (name: string, x: number, y: number, extra: Partial<RigSourceLayer> = {}): RigSourceLayer => ({ name, path: [], image: rect(0, 0, 20, 20, [9, 9, 9]).image, x, y, hidden: false, ...extra });
  const mkSrc = (layers: RigSourceLayer[]): RigSource => ({ name: 's', width: 400, height: 800, layers, scale: 1, skipped: 0 });
  // 1. 辞書の名前
  const bad = ['constructor', 'Constructor', 'constructorL', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'];
  let thrown = '';
  let res: ReturnType<typeof buildCharacter> | null = null;
  try { res = buildCharacter(mkSrc(bad.map((n, i) => L(n, 10 + i * 30, 10))), T, OPT); } catch (e) { thrown = String(e); }
  check('名前: constructor 等 7 種でも落ちず、未割り当てに入る', !thrown && !!res && res.character.loose.length === 7 && Object.keys(res.character.slots).length === 0, thrown);
  check('名前: matchSlotName(constructor 等) は null', bad.every((n) => matchSlotName(n, 'front') === null));
  const g = buildCharacter(mkSrc(bad.map((n, i) => L('x', 10 + i * 30, 10, { path: [n] }))), T, OPT);
  check('名前: グループ名が constructor 等でも落ちない', g.character.loose.length === 7);
  const av = addVariants(g.character, T, mkSrc(bad.map((n, i) => L(n, 10 + i * 30, 10))), 'x');
  check('名前: addVariants も落ちない', av.added === 0 && av.notes.includes('7 枚は名前が合いませんでした'));
  // 2. 左足・右足・足（左）
  const ref = [L('頭', 90, 20), L('足（右）', 310, 740)];
  const leg = (r: RigCharacter): string => Object.keys(r.slots).filter((k) => /leg|foot/.test(k)).sort().join();
  let r = buildCharacter(mkSrc([L('左足', 150, 450), L('右足', 250, 450), L('頭', 90, 20)]), T, OPT).character;
  check('足: 左足・右足だけ → 脚 1 枚（legUpper）', leg(r) === 'legUpperL,legUpperR', leg(r));
  r = buildCharacter(mkSrc([L('足（左）', 150, 450), L('頭', 90, 20), L('足先', 300, 700)]), T, OPT).character;
  check('足: 足（左）だけ（右側に足先）→ 左は脚 1 枚', !!r.slots.legUpperL && !r.slots.footL, leg(r));
  r = buildCharacter(mkSrc([L('左足', 150, 700), L('左すね', 150, 600), L('頭', 90, 20)]), T, OPT).character;
  check('足: 同じ側にすねがあれば足先', !!r.slots.footL && !!r.slots.legLowerL && !r.slots.legUpperL, leg(r));
  r = buildCharacter(mkSrc([L('左足', 150, 700), L('左靴', 150, 720), L('頭', 90, 20)]), T, OPT).character;
  check('足: 足先と分かる名前（靴）が同じ側にあれば足先', !!r.slots.footL && r.slots.footL.variants.length === 2 && !r.slots.legUpperL, leg(r));
  r = buildCharacter(mkSrc([L('foot_l', 150, 700), L('頭', 90, 20)]), T, OPT).character;
  check('足: 英語の foot は常に足先', !!r.slots.footL && !r.slots.legUpperL);
  r = buildCharacter(mkSrc([L('左手', 100, 300), L('右手', 300, 300), L('頭', 90, 20)]), T, OPT).character;
  check('手: 左手・右手だけ → 腕 1 枚（armUpper）', Object.keys(r.slots).sort().join() === 'armUpperL,armUpperR,head', Object.keys(r.slots).join());
  r = buildCharacter(mkSrc([L('左手', 100, 400), L('左腕', 100, 300), L('頭', 90, 20)]), T, OPT).character;
  check('手: 同じ側に腕があれば手', !!r.slots.handL && !!r.slots.armUpperL);
  r = buildCharacter(mkSrc([L('手', 10, 300), L('頭', 90, 20)]), T, OPT).character;
  check('手: 左右なしの 1 枚だけ → 腕 1 枚', !!r.slots.armUpperL && !r.slots.handL);
  void ref;
  // 3. 不透明度・合成モード
  const op = writeTestPsd(200, 200, [
    psdLayer('影', rect(10, 10, 40, 40, [0, 0, 0]), { opacity: 0.3 }),
    groupLayer('グループ', [psdLayer('中', rect(60, 60, 40, 40, [255, 0, 0]))], { opacity: 0.5 }),
    psdLayer('乗算', rect(110, 110, 40, 40, [0, 255, 0]), { blendMode: 'multiply' }),
    psdLayer('スクリーン', rect(110, 10, 40, 40, [0, 0, 255]), { blendMode: 'screen' }),
    psdLayer('通常', rect(10, 110, 40, 40, [9, 9, 9]), { opacity: 1 }),
  ]);
  const so = sourceFromPsd(op, 'o.psd');
  const a = (n: string): number => so.layers.find((l) => l.name === n)!.image.data[3];
  check('不透明度: レイヤー 30% → α 77', Math.abs(a('影') - 77) <= 1, String(a('影')));
  check('不透明度: 親グループ 50% → α 128', Math.abs(a('中') - 128) <= 1, String(a('中')));
  check('不透明度: 通常は 255', a('通常') === 255);
  const bo = buildCharacter(so, T, OPT);
  check('合成モード: 通常でないレイヤー 2 枚が notes に出る', bo.notes.includes('合成モードが通常でないレイヤーが 2 枚ありました（通常として取り込みます）'), bo.notes.join(' | '));
  check('合成モード: limitSource でも数が残る', (limitSource({ ...so, width: 9000, height: 9000 }) as { nonNormalBlend?: number }).nonNormalBlend === 2);
  // 4. 合成画像なしでも読める・too_large
  check('PSD: 合成画像を読まない設定でも読める（レイヤー 5 枚）', so.layers.length === 5 && so.width === 200);
  let tl: unknown = null;
  try { sourceFromPsd(writeTestPsd(10, 10, Array.from({ length: 2001 }, (_, i) => psdLayer('l' + i, rect(0, 0, 1, 1, [1, 1, 1])))), 'many.psd'); } catch (e) { tl = e; }
  check('PSD: レイヤー 2,001 枚は RigError(too_large)（読んだ後）', tl instanceof RigError && tl.code === 'too_large');
  // 5. 名前 40 字
  const long = 'あ'.repeat(41);
  const ln = buildCharacter({ ...mkSrc([L('前髪/' + long, 100, 80), L('前髪/' + long, 100, 80), L('前髪/\u0007制御\u0000', 100, 80), L(long + 'x', 5, 5)]), name: long + '\n' }, T, OPT).character;
  const names = ln.slots.hairFront.variants.map((v) => v.name);
  check('名前: バリエーション名・キャラクター名・未割り当ての名前が 40 字以内', ln.name.length <= 40 && names.every((n) => n.length <= 40) && ln.loose.every((l) => l.name.length <= 40) && new Set(names).size === names.length, JSON.stringify([ln.name.length, names.map((n) => n.length), ln.loose.map((l) => l.name.length)]));
  check('名前: 制御文字を落とす', names.includes('制御') && !/[\u0000-\u001f]/.test(ln.name));
  const av2 = addVariants(ln, T, mkSrc([L('前髪/' + long, 100, 80)]), 'x');
  check('名前: addVariants でも 40 字以内・重複なし', av2.character.slots.hairFront.variants.every((v) => v.name.length <= 40) && new Set(av2.character.slots.hairFront.variants.map((v) => v.name)).size === av2.character.slots.hairFront.variants.length);
}
{
  // 6. splitLimbs: 半透明の縁
  const J = trueJoints(T, 1, 0, 0);
  const soft = (a: Vec2, b: Vec2, r: number): Shape => {
    const x0 = Math.floor(Math.min(a.x, b.x) - r - 2), y0 = Math.floor(Math.min(a.y, b.y) - r - 2);
    const w = Math.ceil(Math.abs(b.x - a.x) + r * 2 + 4), h = Math.ceil(Math.abs(b.y - a.y) + r * 2 + 4);
    const data = new Uint8ClampedArray(w * h * 4);
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const px = x0 + i + 0.5, py = y0 + j + 0.5;
      const tt = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2));
      const d = Math.hypot(px - (a.x + dx * tt), py - (a.y + dy * tt));
      const cov = Math.max(0, Math.min(1, r + 0.5 - d));
      if (cov > 0) data.set([200, 80, 80, Math.round(cov * 255)], (j * w + i) * 4);
    }
    return { image: { data, width: w, height: h }, x: x0, y: y0 };
  };
  const cap = soft(J.armUpperL, J.handL, 15);
  const c: RigCharacter = {
    version: 1, name: 's', family: 'humanoid', templateId: T.id, view: 'front', width: 400, height: 800, joints: J,
    slots: { armUpperL: { active: 0, variants: [{ id: 'a1', name: '基本', image: cap.image, x: cap.x, y: cap.y }] } },
    customSlots: [], z: {}, skins: [], loose: [], poseMatch: 1, nextId: 2,
  };
  const { character: sc, count } = splitLimbs(c, T);
  const up = sc.slots.armUpperL.variants[0], lo = sc.slots.armLowerL.variants[0];
  const over = canvas(400, 800);
  paint(over, up.image, up.x, up.y);
  paint(over, lo.image, lo.x, lo.y);
  let worst = 0, semi = 0;
  for (let y = 0; y < 800; y++) for (let x = 0; x < 400; x++) {
    const want = alphaAt({ id: '', name: '', image: cap.image, x: cap.x, y: cap.y }, x, y);
    if (want > 0 && want < 255) semi++;
    worst = Math.max(worst, Math.abs(over.data[(y * 400 + x) * 4 + 3] - want));
  }
  check('splitLimbs: 半透明の縁でも、2 枚を基準の姿勢で重ねると元の 1 枚と一致（α の差 ≤ 1）', count === 1 && semi > 50 && worst <= 1, `最大差 ${worst} 半透明 ${semi}`);
  const el = J.armLowerL;
  let gaps = 0;
  for (const deg of [45, -45, 90]) {
    const img = bend(up, lo, el, deg, 400, 800);
    for (let y = Math.floor(el.y - 13); y <= el.y + 13; y++) for (let x = Math.floor(el.x - 13); x <= el.x + 13; x++) {
      if (Math.hypot(x + 0.5 - el.x, y + 0.5 - el.y) <= 13 && img.data[(y * 400 + x) * 4 + 3] === 0) gaps++;
    }
  }
  check('splitLimbs: 半透明の縁でも 45・-45・90 度で隙間なし', gaps === 0, `gaps ${gaps}`);
}

// ======================================================================================
// 9. 本物の人形で測る（人形 → buildRigPsd → sourceFromPsd → buildCharacter(fit)）
// ======================================================================================
{
  const median = (a: number[]): number => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
  const rows: Record<string, Record<string, number>> = {};
  for (const t of BUILTIN_TEMPLATES) {
    const man = buildMannequin(t);
    const src = sourceFromPsd(buildRigPsd(man, t), t.id);
    const { character: c } = buildCharacter(src, t, { joints: 'fit', splitLimbs: false, fillHidden: false });
    const used = [...usedBones(c)];
    const errs = used.map((b) => [b, dist(c.joints[b], t.joints[b])] as const);
    const long = Math.max(src.width, src.height);
    const front = t.view === 'front';
    const lim = long * (front ? 0.025 : 0.04), medLim = front ? 4 : 8;
    const worst = errs.reduce((a, b) => (b[1] > a[1] ? b : a));
    rows[t.id] = Object.fromEntries(errs.map(([b, e]) => [b, +e.toFixed(1)]));
    console.log(`      ${t.id} ${src.width}x${src.height}: 最大 ${worst[0]} ${worst[1].toFixed(1)} px（上限 ${lim.toFixed(1)}）中央値 ${median(errs.map((e) => e[1])).toFixed(1)}（上限 ${medLim}） 絵のある骨 ${used.length}`);
    console.log('        ' + errs.filter((e) => e[1] > 4).map(([b, e]) => `${b} ${e.toFixed(0)}`).join(' '));
    check(`人形(${t.id}): 絵のある骨の関節が全部 ${front ? '2.5' : '4'}% 以内`, errs.every((e) => e[1] <= lim), errs.filter((e) => e[1] > lim).map((e) => `${e[0]} ${e[1].toFixed(1)}`).join(' '));
    check(`人形(${t.id}): 中央値 ${medLim} px 以内`, median(errs.map((e) => e[1])) <= medLim, median(errs.map((e) => e[1])).toFixed(1));
    check(`人形(${t.id}): 絵の無い骨も有限`, HUMANOID_BONES.every((b) => Number.isFinite(c.joints[b.id].x)));
  }
  // 0.7 倍・1.4 倍・ずらし
  const t = BUILTIN_TEMPLATES[0];
  const src0 = sourceFromPsd(buildRigPsd(buildMannequin(t), t), 'm');
  for (const [k, ox, oy] of [[0.7, 37, 21], [1.4, 100, 60]] as const) {
    const layers = src0.layers.map((l) => { const sc = scaleLayerImage(l.image, l.x, l.y, k); return { ...l, image: sc.image, x: sc.x + ox, y: sc.y + oy }; });
    const src: RigSource = { ...src0, width: Math.round(src0.width * k) + ox * 2, height: Math.round(src0.height * k) + oy * 2, layers };
    const { character: c } = buildCharacter(src, t, { joints: 'fit', splitLimbs: false, fillHidden: false });
    const errs = [...usedBones(c)].map((b) => dist(c.joints[b], { x: t.joints[b].x * k + ox, y: t.joints[b].y * k + oy }));
    const lim = Math.max(src.width, src.height) * 0.025;
    check(`人形(${t.id}) ${k} 倍・ずらしでも 2.5% 以内・中央値 4 px×倍率`, Math.max(...errs) <= lim && median(errs) <= 4 * Math.max(1, k), `最大 ${Math.max(...errs).toFixed(1)}/${lim.toFixed(1)} 中央値 ${median(errs).toFixed(1)}`);
  }
}

// ---- .amchar の自分の動き（motions.json）----
{
  const png = {
    async encode(im: RGBAImage) { return new Uint8Array(await sharp(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength), { raw: { width: im.width, height: im.height, channels: 4 } }).png().toBuffer()); },
    async decode(bytes: Uint8Array) { const { data, info } = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }; },
  };
  const T = BUILTIN_TEMPLATES[0];
  const c = buildMannequin(T);
  const mk = (name: string, v: number) => setKeysAt(newMotion('front', { name, duration: 1, loop: false }), 0.5, { bones: { head: { rot: v, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} }, ['head']);
  const m1 = mk('動き一', 3), m2 = mk('動き二', -4);
  const bytes = await packCharacter(c, T, png, [m1, m2, { ...mk('組み込み', 1), builtin: true }]);
  const names = (await unzip(bytes)).map((f) => f.name);
  check('.amchar: motions.json が入る（自分の動きだけ）', names.includes('motions.json') && names[0] === 'character.json' && names[1] === 'template.json');
  const r = await unpackCharacter(bytes, png);
  check('.amchar: 開くと motions に自分の動き 2 つ', r.motions.length === 2 && r.motions[0].id === m1.id && r.motions[1].id === m2.id && r.motions[0].name === '動き一' && r.motions[1].tracks[0].keys[0].v === -4 && r.motions.every((m) => !m.builtin));
  const old = await packCharacter(c, T, png);
  check('.amchar: motions.json の無い古い物も開ける・motions は空', !(await unzip(old)).some((f) => f.name === 'motions.json') && (await unpackCharacter(old, png)).motions.length === 0);
  const files = await unzip(bytes);
  const enc = new TextEncoder();
  const withMotions = (data: Uint8Array) => zipStore(files.map((f) => (f.name === 'motions.json' ? { name: f.name, data } : { name: f.name, data: f.data })));
  const broken = await unpackCharacter(withMotions(enc.encode(JSON.stringify([m1, { id: 'user-zz', tracks: 'x' }, null, 7, { ...m2, duration: 'x' }, m2]))), png);
  check('.amchar: 壊れた 1 件は飛ばして残りを返す', broken.motions.length === 2 && broken.motions[0].id === m1.id && broken.motions[1].id === m2.id, broken.motions.map((m) => m.id).join());
  const notJson = await unpackCharacter(withMotions(enc.encode('{{{')), png);
  check('.amchar: motions.json が JSON でなくてもキャラクターは開く', notJson.motions.length === 0 && notJson.character.name === c.name);
  const notArr = await unpackCharacter(withMotions(enc.encode('{"a":1}')), png);
  check('.amchar: motions.json が配列でなくてもキャラクターは開く', notArr.motions.length === 0);
  const dupIds = await unpackCharacter(withMotions(enc.encode(JSON.stringify([m1, m1, { ...m1, name: '別' }]))), png);
  check('.amchar: 同じ id は 1 つだけ', dupIds.motions.length === 1);
  const many = await unpackCharacter(withMotions(enc.encode(JSON.stringify(Array.from({ length: 250 }, (_, i) => ({ ...m1, id: `user-${String(i).padStart(8, '0')}` }))))), png);
  check('.amchar: 200 件まで', many.motions.length === 200);

  // motions.json が大きすぎる・壊れている（§5）: motions を空にしてキャラクターは開く
  const huge = await unpackCharacter(withMotions(enc.encode(JSON.stringify([m1]) + ' '.repeat(MOTIONS_JSON_MAX + 10))), png);
  check('.amchar: motions.json が上限を超えても開ける（motions は空・キャラクターは無事）', huge.motions.length === 0 && huge.character.name === c.name && huge.character.slots !== undefined);
  const justUnder = await unpackCharacter(withMotions(enc.encode(JSON.stringify([m1]) + ' '.repeat(1000))), png);
  check('.amchar: 上限の内側ならそのまま読む', justUnder.motions.length === 1);
  const truncated = (() => { const b = withMotions(enc.encode(JSON.stringify([m1]))); return b; })();
  check('.amchar: 普通に開ける（回帰）', (await unpackCharacter(truncated, png)).motions.length === 1);
  // 書く側
  const bigM = (i: number) => ({ ...newMotion('front', { name: `大${i}`, duration: 20, loop: false, id: `user-${String(i).padStart(8, '0')}` }), tracks: ['hip', 'chest', 'neck', 'head', 'armUpperL', 'armLowerL', 'handL', 'armUpperR', 'armLowerR', 'handR', 'legUpperL', 'legLowerL', 'legUpperR', 'legLowerR', 'footL', 'footR'].flatMap((b) => (['rot', 'tx', 'ty'] as const).map((prop) => ({ bone: b, prop, keys: Array.from({ length: 400 }, (_, k) => ({ t: k / 20, v: Math.sin(k + i) * 12.3456789 })) }))) });
  const smalls = [m1, m2];
  const size1 = JSON.stringify(bigM(1)).length;
  const set = [...Array.from({ length: Math.ceil(MOTIONS_JSON_MAX / size1) + 1 }, (_, i) => bigM(i + 1)), ...smalls]; // 上限を 1〜2 本だけ超える
  const fit = fitMotionsJson(set);
  check('motions.json を書く側にも上限: 入るだけ入れ・入らなかった数を返す・後ろの小さい物は入る', fit.bytes !== null && fit.bytes.length <= MOTIONS_JSON_MAX && fit.dropped >= 1 && fit.kept + fit.dropped === set.length && JSON.parse(new TextDecoder().decode(fit.bytes)).some((m: { id: string }) => m.id === m1.id), `${fit.kept}/${fit.dropped}/${fit.bytes?.length}`);
  let dropped = -1;
  const packed = await packCharacter(c, T, png, set, (n) => { dropped = n; });
  const back = await unpackCharacter(packed, png);
  check('packCharacter: 上限を超える時は入るだけ書き、onDropped に数を渡す・開き直せる', dropped === fit.dropped && back.motions.length === fit.kept && back.character.name === c.name, `${dropped} ${back.motions.length}`);
  // 20 秒の細かい録り（1 本 70 KB 前後）は、置ける本数の全部が入る
  const takes = Array.from({ length: RIG_MAX_MOTIONS }, (_, i) => ({ ...m1, id: `user-t${String(i).padStart(7, '0')}`, name: `録り${i}${'あ'.repeat(24_000)}` }));
  const all = await unpackCharacter(await packCharacter(c, T, png, takes, () => { dropped = -9; }), png);
  check('70 KB の動きを 200 本（14 MB）でも、全部入って全部開ける', MOTIONS_JSON_MAX === 24 * 1024 * 1024 && all.motions.length === RIG_MAX_MOTIONS && dropped !== -9, `${all.motions.length} 本`);
  let called = false;
  await packCharacter(c, T, png, [m1], () => { called = true; });
  check('packCharacter: 収まる時は onDropped を呼ばない', !called);

  // .ammotion の読み込みは 1MB まで
  check('.ammotion: 上限は 1MB', AMMOTION_MAX_BYTES === 1024 * 1024);
  const am = motionToJson(m1);
  check('.ammotion: 1MB 以内なら読める', motionFromJson(am).name === '動き一');
  const tooBig = (() => { try { motionFromJson(am, AMMOTION_MAX_BYTES + 1); return 'ok'; } catch (e) { return e instanceof RigError ? e.code : 'other'; } })();
  const tooBigText = (() => { try { motionFromJson(am + ' '.repeat(AMMOTION_MAX_BYTES)); return 'ok'; } catch (e) { return e instanceof RigError ? e.code : 'other'; } })();
  const notJsonAm = (() => { try { motionFromJson('{{'); return 'ok'; } catch (e) { return e instanceof RigError ? e.code : 'other'; } })();
  check('.ammotion: 1MB を超えたら bad_file（文字列でもバイト数の指定でも）・JSON でなくても bad_file', tooBig === 'bad_file' && tooBigText === 'bad_file' && notJsonAm === 'bad_file', `${tooBig} ${tooBigText} ${notJsonAm}`);
}

// ---- 取り込めた物は、保存して必ず開き直せる（保存だけできて開けない包みを作らない）----
{
  const px = (w: number, h: number): RGBAImage => { const d = new Uint8ClampedArray(w * h * 4); d.fill(255); return { data: d, width: w, height: h }; };
  const src = (width: number, height: number, layers: { name: string; image: RGBAImage; x: number; y: number }[]): RigSource => ({
    name: '往復', width, height, scale: 1, skipped: 0, layers: layers.map((l) => ({ ...l, path: [], hidden: false })),
  });
  const reopen = async (s: RigSource): Promise<{ made: RigCharacter; back: RigCharacter | string }> => {
    const made = buildCharacter(limitSource(s), T, OPT).character;
    try { return { made, back: (await unpackCharacter(await packCharacter(made, T, browserPng), browserPng)).character }; } catch (e) { return { made, back: String(e) }; }
  };
  const many = await reopen(src(200, 300, Array.from({ length: 300 }, (_, i) => ({ name: `レイヤー ${i}`, image: px(2, 2), x: 1, y: 1 }))));
  check('往復: 未割り当てが 300 枚でも開き直せる', typeof many.back !== 'string' && many.back.loose.length === 300, String(typeof many.back === 'string' ? many.back : ''));
  const parked = await reopen(src(200, 300, [{ name: '頭', image: px(20, 20), x: 90, y: 10 }, { name: '予備の絵', image: px(5, 5), x: -1500, y: 4000 }]));
  check('往復: キャンバスの外へ遠く置いたレイヤーがあっても開き直せる・位置も同じ', typeof parked.back !== 'string' && parked.back.loose[0].x === -1500 && parked.back.loose[0].y === 4000, String(typeof parked.back === 'string' ? parked.back : ''));
  const wide = src(3000, 100, [{ name: '背景', image: px(9000, 10), x: -2500, y: 40 }, { name: '頭', image: px(20, 20), x: 90, y: 10 }]);
  const w = await reopen(wide);
  const bg = w.made.loose[0];
  check('往復: キャンバスより大きすぎるレイヤーは長辺 4096 に切り、開き直せる', typeof w.back !== 'string' && bg.image.width === RIG_MAX_SIDE, String(typeof w.back === 'string' ? w.back : bg.image.width));
  check('往復: 切ってもキャンバスに見える所は全部残る', bg.x <= 0 && bg.x + bg.image.width >= 3000 && bg.y === 40 && bg.image.height === 10, `${bg.x}..${bg.x + bg.image.width}`);
  const edge = cropOversize(px(5000, 4), 2900, 0, 3000, 100)!;
  check('cropOversize: 端だけがキャンバスに掛かる絵は、掛かる側の端から残す', edge.x === 2900 && edge.image.width === RIG_MAX_SIDE);
  const same = cropOversize(wide.layers[1].image, 90, 10, 3000, 100)!;
  check('cropOversize: 収まる絵は同じ物を返す', same.image === wide.layers[1].image && same.x === 90);
  // 小さいキャンバスの PSD をバリエーションに足すと、拡大で 4096 を超えることがある
  const host = buildCharacter(src(4000, 4000, [{ name: '頭', image: px(20, 20), x: 90, y: 10 }]), T, OPT).character;
  const av = addVariants(host, T, src(1000, 1000, [{ name: '頭', image: px(1500, 4), x: -200, y: 10 }]), '大');
  check('add-variants: 拡大して 4096 を超えた絵も切る', av.added === 1 && av.character.slots.head.variants[1].image.width === RIG_MAX_SIDE);
}

// ---- ひじ・ひざで分けた後の着替え ----
{
  const j = T.joints, top = Math.round(Math.min(j.armUpperL.y, j.handL.y)) - 10;
  const left = Math.round(Math.min(j.armUpperL.x, j.handL.x)) - 10;
  const big = (v: number): RGBAImage => {
    const w = Math.abs(Math.round(j.handL.x - j.armUpperL.x)) + 40, h = Math.round(Math.abs(j.handL.y - j.armUpperL.y)) + 20;
    const d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < d.length; i += 4) d.set([v, 0, 0, 255], i);
    return { data: d, width: w, height: h };
  };
  let c = emptyCharacter(T, '着替え', T.width, T.height);
  c = addSkin(addVariant(c, 'armUpperL', '赤', big(200), left, top), '赤い服');
  c = addSkin(setActive(addVariant(c, 'armUpperL', '青', big(20), left, top), 'armUpperL', 1), '青い服');
  c = addSkin(setActive(c, 'armUpperL', -1), '腕なし');
  c = setActive(c, 'armUpperL', 0);
  const s = splitLimbs(c, T);
  const idx = (k: number): string => { const w = applySkin(s.character, s.character.skins[k].id); return `${w.slots.armUpperL.active}/${w.slots.armLowerL.active}`; };
  check('splitLimbs: 分けた後にスキンを着ると、上も下も同じ絵に替わる', s.count === 1 && idx(0) === '0/0' && idx(1) === '1/1' && idx(2) === '-1/-1', [0, 1, 2].map(idx).join(' '));
  check('splitLimbs: 元のスキンは書き換えない', c.skins.every((k) => !('armLowerL' in k.pick)));
}

// ---- 16bit・32bit の PSD ----
{
  const a16 = asRGBA({ data: Uint16Array.from([0, 32896, 65535, 65535]), width: 1, height: 1 });
  const a32 = asRGBA({ data: Float32Array.from([0, 0.5, 1, 1]), width: 1, height: 1 });
  check('asRGBA: 16bit は 257 で・32bit は 255 倍で 8bit にする（255 で頭打ちにしない）', [...a16.data].join() === '0,128,255,255' && [...a32.data].join() === '0,128,255,255', `${[...a16.data]} / ${[...a32.data]}`);
  // ag-psd は 16bit を書けないので、1 レイヤー（2×2・無圧縮）の PSD を手で組む
  const b: number[] = [];
  const u16 = (v: number): void => { b.push((v >> 8) & 255, v & 255); };
  const u32 = (v: number): void => { b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); };
  const s = (t: string): void => { for (const ch of t) b.push(ch.charCodeAt(0)); };
  s('8BPS'); u16(1); for (let i = 0; i < 6; i++) b.push(0);
  u16(3); u32(2); u32(2); u16(16); u16(3); // 3ch・2×2・16bit・RGB
  u32(0); u32(0);
  const record = 16 + 2 + 4 * 6 + 12 + 4 + 16, info = 2 + record + 4 * (2 + 8);
  u32(4 + info + 4); u32(info); u16(1);
  u32(0); u32(0); u32(2); u32(2); u16(4);
  for (const ch of [0, 1, 2, 0xffff]) { u16(ch); u32(2 + 8); }
  s('8BIMnorm'); b.push(255, 0, 0, 0);
  u32(16); u32(0); u32(0); b.push(4); s('head'); b.push(0, 0, 0);
  for (const v of [0x8000, 0x1000, 0xffff, 0xffff]) { u16(0); for (let i = 0; i < 4; i++) u16(v); }
  u32(0);
  u16(0); for (let i = 0; i < 12; i++) u16(0x8000);
  let got = '';
  try { const r = sourceFromPsd(Uint8Array.from(b), '16'); got = `${r.layers[0]?.name}:${[...(r.layers[0]?.image.data.slice(0, 4) ?? [])].join()}`; } catch (e) { got = String(e); }
  check('16bit の PSD: 色が 8bit に正しく直る', got === 'head:128,16,255,255' || got === 'head:127,16,255,255', got);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
