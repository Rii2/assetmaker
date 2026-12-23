// Run with: node --experimental-strip-types --no-warnings tests/rig-see-through.test.ts
// See-through の結果 → 08 のパーツ（Part.layer）→ 10 アニメのキャラクター。PSD の読み書きは使わない（それは tests/parts-autosplit.test.ts）。
import type { RGBAImage } from '../src/core/types.ts';
import { cutLayer } from '../src/parts/layer-cut.ts';
import { cropMask } from '../src/parts/mask.ts';
import { renderOverlay } from '../src/parts/overlay.ts';
import { addPart, applySelection, brushPart, createState, snapshot } from '../src/parts/state.ts';
import type { PartsState } from '../src/parts/types.ts';
import { sampleAnimation } from '../src/rig/anim.ts';
import { buildCharacter } from '../src/rig/assign.ts';
import { slotLabel, slotsBackToFront } from '../src/rig/family.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { renderFrame } from '../src/rig/raster.ts';
import { solve } from '../src/rig/skeleton.ts';
import type { BuildOptions, RigCharacter, RigSource, RigTemplate } from '../src/rig/types.ts';
import { attachFor } from '../src/see-through/names.ts';
import { splitWithOriginal } from '../src/see-through/split.ts';
import { compose, diff, seeThroughFigure } from './see-through-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const FIT: BuildOptions = { splitLimbs: true, fillHidden: true, joints: 'fit' };
const rest = (c: RigCharacter, t: RigTemplate): RGBAImage => renderFrame(solve(c, t, null).items, { x: 0, y: 0, w: c.width, h: c.height });
const names = (c: RigCharacter, t: RigTemplate): string[] => slotsBackToFront(c, t).filter((s) => c.slots[s.id]?.variants.length).map((s) => slotLabel(t, s));

for (const id of ['front-standard', 'beast-front']) {
  const { template: t, original, source } = seeThroughFigure(id, 1.5);
  const { width: W, height: H } = original;

  // 1. PSD をそのまま「10 アニメ」で開く
  const direct = buildCharacter(source, t, FIT);
  const c0 = direct.character;
  check(`${id}: PSD を開くと、腕・脚・目が左右の骨に付く`, ['armUpperL', 'armLowerL', 'armUpperR', 'armLowerR', 'legUpperL', 'legLowerL', 'legUpperR', 'legLowerR', 'eyeL', 'eyeR', 'body', 'face'].every((s) => c0.slots[s]?.variants.length), names(c0, t).join('・'));
  check(`${id}: 未割り当てが残らない`, c0.loose.length === 0, c0.loose.map((l) => l.name).join('・'));
  check(`${id}: 基準の姿勢は、PSD を重ねた絵と同じ`, (() => { const d = diff(rest(c0, t), compose(1280, 1280, source.layers)); return d.bad < 0.001; })(), JSON.stringify(diff(rest(c0, t), compose(1280, 1280, source.layers))));

  // 2. 08 のパーツにしてから渡す
  const r = splitWithOriginal(source, original);
  let s: PartsState = createState(W, H);
  for (const p of [...r.parts].reverse()) {
    const m = cropMask({ data: p.visible, width: p.image.width, height: p.image.height });
    s = addPart(s, { name: p.name, kind: p.kind, mask: { ...m, x: m.x + p.x, y: m.y + p.y }, layer: { image: p.image, x: p.x, y: p.y, visible: p.visible } }).state;
  }
  const cuts = s.parts.map((p) => ({ p, c: cutLayer(original, p)! }));
  check(`${id}: パーツを重ねると元の絵`, diff(compose(W, H, cuts.map((e) => e.c)), original).max <= 6, JSON.stringify(diff(compose(W, H, cuts.map((e) => e.c)), original)));
  const src: RigSource = {
    name: 'x', width: W, height: H, scale: 1, skipped: 0, keepOrder: true,
    layers: cuts.map(({ p, c }) => { const a = attachFor(p.name); return { name: p.name, path: [], image: c.image, x: c.x, y: c.y, hidden: false, kind: p.kind, ...(a ? { attach: a } : {}) }; }),
  };
  const { character: c, notes } = buildCharacter(src, t, FIT);
  const d = diff(rest(c, t), original);
  check(`${id}: 08 から渡しても、ひじ・ひざの 4 か所で分かれる`, notes.includes('4 か所で分けました') && c.loose.length === 0, notes.join('・'));
  check(`${id}: 骨に付けても、基準の姿勢は元の絵と同じ`, d.bad < 0.001, `${JSON.stringify(d)} ${notes.join('・')}`);
  const walk = PRESET_ANIMATIONS.find((a) => a.name === '歩き' && a.views.includes(t.view))!;
  const frame = renderFrame(solve(c, t, sampleAnimation(walk, walk.duration * 0.25)).items, { x: 0, y: 0, w: W, h: H });
  const solid = (im: RGBAImage): number => { let n = 0; for (let i = 3; i < im.data.length; i += 4) if (im.data[i] > 128) n++; return n; };
  check(`${id}: 「歩き」で動く`, diff(frame, original).bad > 0.02 && solid(frame) > solid(original) * 0.85, `動いた画素 ${(diff(frame, original).bad * 100).toFixed(1)}%・面積 ${(solid(frame) / solid(original) * 100).toFixed(0)}%`);
}

{
  // 眼鏡・羽などは自由なパーツ。重なりの順は分けた順のまま（後ろ髪より奥の羽・顔より手前の眼鏡）
  const box = (w: number, h: number, v: number): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) data.set([v, v, v, 255], i * 4); return { data, width: w, height: h }; };
  const { template: t } = seeThroughFigure('front-standard', 1);
  const L = (name: string, x: number, y: number, w: number, h: number, v: number) => ({ name, path: [], x, y, hidden: false, image: box(w, h, v) });
  const source: RigSource = { name: 'x', width: 600, height: 900, scale: 1, skipped: 0, layers: [
    L('handwear', 180, 300, 60, 260, 10), L('handwear', 360, 300, 60, 260, 11), L('eyewear', 260, 150, 80, 20, 20), L('front hair', 230, 60, 140, 60, 30), L('eyewhite', 265, 150, 20, 12, 40), L('irides', 310, 150, 20, 12, 41),
    L('face', 240, 80, 120, 150, 50), L('topwear', 230, 240, 140, 260, 60), L('neck', 280, 220, 40, 40, 70), L('legwear', 240, 480, 50, 380, 80), L('legwear', 310, 480, 50, 380, 81), L('back hair', 220, 60, 160, 260, 90), L('wings', 60, 240, 480, 200, 100),
  ] };
  const { character: c } = buildCharacter(source, t, FIT);
  const order = names(c, t);
  check('眼鏡と羽は自由なパーツになる', c.customSlots.some((s) => s.name === '眼鏡' && s.bone === 'head') && c.customSlots.some((s) => s.name === '羽' && s.bone === 'chest') && c.loose.length === 0, order.join('→'));
  check('重なりの順は分けた順のまま', order[0] === '羽' && order.indexOf('眼鏡') > order.indexOf('前髪') && order.indexOf('腕（左）') > order.indexOf('眼鏡') || diff(rest(c, t), compose(600, 900, source.layers)).max < 3, order.join('→'));
  check('基準の姿勢は重ねた絵と同じ', diff(rest(c, t), compose(600, 900, source.layers)).max < 3, JSON.stringify(diff(rest(c, t), compose(600, 900, source.layers))));
}
{
  // ふつうの PSD は今までどおり（素体の重なり順・埋める）
  const { template: t } = seeThroughFigure('front-standard', 1);
  const px: RGBAImage = { data: new Uint8ClampedArray(40 * 40 * 4).fill(255), width: 40, height: 40 };
  const { character: c, notes } = buildCharacter({ name: 'x', width: 600, height: 900, scale: 1, skipped: 0, layers: ['胴体', '顔', '左腕'].map((name, i) => ({ name, path: [], x: 100 + i * 100, y: 100, hidden: false, image: px })) }, t, FIT);
  check('ふつうの PSD の重なり順は変えない', Object.keys(c.z).length === 0 && !notes.some((n) => n.includes('See-through')));
}
{
  // 08 での手直し
  const W = 60, H = 40;
  const img: RGBAImage = { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
  for (let i = 0; i < W * H; i++) img.data.set([200, 100, 50, 255], i * 4);
  const layer = { image: { data: new Uint8ClampedArray(20 * 20 * 4), width: 20, height: 20 }, x: 10, y: 10, visible: new Uint8Array(400) };
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) { const i = y * 20 + x; layer.visible[i] = x < 10 ? 255 : 0; layer.image.data.set(x < 10 ? [199, 100, 50, 255] : [1, 2, 3, 255], i * 4); }
  const m = cropMask({ data: layer.visible, width: 20, height: 20 });
  const s = addPart(createState(W, H), { name: '胴体', kind: 'body', mask: { ...m, x: m.x + 10, y: m.y + 10 }, layer }).state;
  const at = (c: { image: RGBAImage; x: number; y: number }, x: number, y: number): string => { const i = ((y - c.y) * c.image.width + x - c.x) * 4; return x < c.x || y < c.y || x >= c.x + c.image.width || y >= c.y + c.image.height ? '-' : String([...c.image.data.subarray(i, i + 4)]); };
  const c0 = cutLayer(img, s.parts[0])!;
  check('切り出しは、隠れていた所の絵も入る', c0.x === 10 && c0.image.width === 20 && at(c0, 25, 20) === '1,2,3,255' && at(c0, 12, 20) === '200,100,50,255', [at(c0, 25, 20), at(c0, 12, 20)].join(' '));
  const alpha = new Uint8Array(W * H).fill(255);
  const er = cutLayer(img, brushPart(s, s.parts[0].id, { mode: 'erase', radius: 3, hardness: 1, points: [12, 20] }, alpha).parts[0])!;
  check('ブラシで消した所は抜ける・隠れた所は残る', at(er, 12, 20) === '0,0,0,0' && at(er, 25, 20) === '1,2,3,255', at(er, 12, 20));
  const ad = cutLayer(img, brushPart(s, s.parts[0].id, { mode: 'restore', radius: 3, hardness: 1, points: [45, 20] }, alpha).parts[0])!;
  check('ブラシで足した所は元の絵', at(ad, 45, 20) === '200,100,50,255', at(ad, 45, 20));
  const over = cutLayer(img, brushPart(s, s.parts[0].id, { mode: 'restore', radius: 3, hardness: 1, points: [25, 20] }, alpha).parts[0])!;
  check('隠れた所に足すと元の絵になる', at(over, 25, 20) === '200,100,50,255', at(over, 25, 20));
  const rep = applySelection(s, s.parts[0].id, { x: 30, y: 0, width: 2, height: 2, data: new Uint8Array(4).fill(255) }, 'replace').parts[0];
  check('選び直したパーツは、前の絵を持たない', rep.layer === undefined && cutLayer(img, rep) === null);
  check('一覧の情報に、隠れた所を持つ印', snapshot(s, alpha, { canUndo: false, canRedo: false }).parts[0].full === true);
  const solo = renderOverlay(s, alpha, { mode: 'solo', opacity: 1 }, s.parts[0].id)!;
  check('「選んだ物だけ」に隠れた所も出る', String([...solo.data.subarray((20 * W + 25) * 4, (20 * W + 25) * 4 + 4)]) === '1,2,3,255' && solo.data[(20 * W + 12) * 4 + 3] === 0);
}

console.log(`\n${passes} 件成功・${failures} 件失敗`);
if (failures) process.exit(1);
