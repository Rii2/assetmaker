// Run with: node --experimental-strip-types --no-warnings tests/see-through.test.ts
// See-through の結果の組み替え（src/see-through）の試験。外の部品（ag-psd・sharp）は使わない。PSD と骨への割り当ては tests/rig-see-through.test.ts。
import type { RGBAImage } from '../src/core/types.ts';
import type { RigSource, RigSourceLayer } from '../src/rig/types.ts';
import { arrangeSeeThrough, splitTrousers } from '../src/see-through/arrange.ts';
import { SEE_TAGS_V3, attachFor, isSeeThrough, kindFor, seeTag, type SeeTag } from '../src/see-through/names.ts';
import { flatten, type Piece } from '../src/see-through/pixels.ts';
import { placeLayer, restoreLayers, squareToOriginal } from '../src/see-through/restore.ts';
import { splitWithOriginal } from '../src/see-through/split.ts';
import { compose, diff, seeThroughFigure } from './see-through-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

type RGB = [number, number, number];
/** 楕円・四角の絵（縁は 1 画素のなめらかさ）。 */
function shape(x: number, y: number, w: number, h: number, c: RGB, kind: 'rect' | 'ellipse' = 'rect'): Piece {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let a = 255;
    if (kind === 'ellipse') {
      const d = Math.hypot((i + 0.5 - w / 2) / (w / 2), (j + 0.5 - h / 2) / (h / 2));
      a = Math.max(0, Math.min(255, Math.round((1 - d) * Math.min(w, h) * 0.5 * 255)));
    }
    if (a > 0) data.set([c[0], c[1], c[2], a], (j * w + i) * 4);
  }
  return { image: { data, width: w, height: h }, x, y };
}
const layer = (name: string, ...p: Piece[]): RigSourceLayer => { const f = flatten(p)!; return { name, path: [], image: f.image, x: f.x, y: f.y, hidden: false }; };
const src = (w: number, h: number, layers: RigSourceLayer[]): RigSource => ({ name: 't', width: w, height: h, layers, scale: 1, skipped: 0 });
const byName = (s: RigSource, n: string): RigSourceLayer | undefined => s.layers.find((l) => l.name === n);
const mid = (l: RigSourceLayer | undefined): number => (l ? l.x + l.image.width / 2 : NaN);

// ---- 名前 ----
check('23 種の名前が全部読める', SEE_TAGS_V3.every((t) => seeTag(t) === t));
check('後処理の名前（番号・左右・詰めた形）', seeTag('handwear-1') === 'handwear' && seeTag('eyelash-l') === 'eyelash' && seeTag('handwear-1-r') === 'handwear' && seeTag('Front_Hair') === 'front hair' && seeTag('hairb') === 'back hair' && seeTag('eye_close') === 'eye_close' && seeTag('eyelash_c') === 'eye_close');
check('ふつうの名前は読まない', seeTag('前髪') === null && seeTag('arm') === null && seeTag('レイヤー 1') === null && seeTag('hair') === null);
check('ふつうの PSD は See-through とみなさない', !isSeeThrough(src(10, 10, ['face', 'mouth', 'nose', 'neck', 'tail'].map((n) => layer(n, shape(0, 0, 2, 2, [0, 0, 0]))))));
check('See-through の PSD を見分ける', isSeeThrough(src(10, 10, ['face', 'topwear', 'handwear', 'front hair'].map((n) => layer(n, shape(0, 0, 2, 2, [0, 0, 0]))))));
check('自由なパーツの骨・08 の種類', attachFor('眼鏡')?.bone === 'head' && attachFor('羽 2')?.bone === 'chest' && attachFor('前髪') === null && kindFor('目（左）') === 'eye' && kindFor('動物の耳（右）') === 'ear' && kindFor('靴（左）') === 'leg' && kindFor('しっぽ') === 'custom');

// ---- 23 種をひと通り（1280 角・立ち姿）----
const SKIN: RGB = [250, 220, 200];
function figure23(): RigSourceLayer[] {
  const L: Record<SeeTag, Piece[]> = {} as Record<SeeTag, Piece[]>;
  const put = (t: SeeTag, ...p: Piece[]): void => { L[t] = p; };
  put('headwear', shape(590, 40, 100, 40, [200, 30, 30]));
  put('front hair', shape(540, 80, 200, 90, [90, 60, 40], 'ellipse'));
  put('eyewear', shape(570, 205, 60, 30, [20, 20, 20]), shape(650, 205, 60, 30, [20, 20, 20]));
  put('eyebrow', shape(575, 180, 45, 6, [60, 40, 30]), shape(660, 180, 45, 6, [60, 40, 30]));
  put('eyelash', shape(575, 200, 50, 8, [10, 10, 10]), shape(655, 200, 50, 8, [10, 10, 10]));
  put('irides', shape(590, 206, 20, 24, [40, 90, 180], 'ellipse'), shape(670, 206, 20, 24, [40, 90, 180], 'ellipse'));
  put('eyewhite', shape(578, 204, 44, 28, [255, 255, 255], 'ellipse'), shape(658, 204, 44, 28, [255, 255, 255], 'ellipse'));
  put('nose', shape(636, 236, 8, 10, [220, 170, 150]));
  put('mouth', shape(625, 262, 30, 10, [200, 60, 70], 'ellipse'));
  put('earwear', shape(536, 250, 10, 20, [230, 200, 60]), shape(734, 250, 10, 20, [230, 200, 60]));
  put('ears', shape(535, 210, 25, 40, SKIN, 'ellipse'), shape(720, 210, 25, 40, SKIN, 'ellipse'), shape(545, 40, 45, 60, [120, 80, 50], 'ellipse'), shape(690, 40, 45, 60, [120, 80, 50], 'ellipse'));
  put('face', shape(555, 90, 170, 210, SKIN, 'ellipse'));
  put('objects', shape(440, 640, 40, 160, [130, 130, 140]));
  put('neckwear', shape(615, 320, 50, 90, [150, 20, 40]));
  put('topwear', shape(560, 310, 160, 260, [40, 60, 120]));
  put('neck', shape(620, 280, 40, 50, SKIN));
  put('handwear', shape(420, 330, 130, 330, [40, 60, 120], 'ellipse'), shape(735, 330, 130, 330, [40, 60, 120], 'ellipse'));
  put('bottomwear', shape(570, 560, 140, 90, [30, 30, 40]), shape(560, 650, 160, 60, [30, 30, 40]));
  put('footwear', shape(575, 1150, 55, 60, [70, 40, 20]), shape(650, 1150, 55, 60, [70, 40, 20]));
  put('legwear', shape(580, 690, 45, 470, SKIN), shape(655, 690, 45, 470, SKIN));
  put('tail', shape(720, 560, 180, 60, [120, 80, 50], 'ellipse'));
  put('wings', shape(300, 300, 200, 160, [240, 240, 255], 'ellipse'), shape(780, 300, 200, 160, [240, 240, 255], 'ellipse'));
  put('back hair', shape(530, 80, 220, 260, [70, 45, 30], 'ellipse'));
  return (Object.keys(L) as SeeTag[]).map((t) => layer(t, ...L[t]));
}
const all23 = figure23();
check('見本に 23 種がある', all23.length === 23 && SEE_TAGS_V3.every((t) => all23.some((l) => l.name === t)));
const arr = arrangeSeeThrough(src(1280, 1280, all23));
{
  const s = arr.source;
  const names = s.layers.map((l) => l.name);
  const want = ['頭の飾り', '前髪', '眼鏡', '眉（左）', '眉（右）', '目（左）', '目（右）', '鼻', '口', '耳飾り', '人の耳（左）', '人の耳（右）', '動物の耳（左）', '動物の耳（右）', '顔', '首飾り', '胴体', '首', '腕（左）', '腕（右）', '靴（左）', '靴（右）', '脚（左）', '脚（右）', 'しっぽ', '羽', '後ろ髪'];
  check('23 種が全部パーツになる', want.every((n) => names.includes(n)) && names.length === want.length + 2, names.filter((n) => !want.includes(n)).join('・'));
  check('左右は画面の位置（左の名前が左にある）', ['眉', '目', '人の耳', '動物の耳', '腕', '靴', '脚'].every((n) => mid(byName(s, `${n}（左）`)) < mid(byName(s, `${n}（右）`))));
  check('手の近くの小物は持ち物になる', names.includes('持ち物（左）'), names.join('・'));
  check('並びを保つ印と、手前から順の並び', s.keepOrder === true && names[0] === '頭の飾り' && names[names.length - 1] === '後ろ髪');
  const eye = byName(s, '目（左）')!;
  const at = (x: number, y: number): number[] => [...eye.image.data.subarray(((y - eye.y) * eye.image.width + x - eye.x) * 4, ((y - eye.y) * eye.image.width + x - eye.x) * 4 + 3)];
  check('目は白目・瞳・まつ毛を重ねた 1 枚', at(600, 218)[2] === 180 && at(584, 216)[0] > 240 && at(600, 202)[0] === 10, JSON.stringify([at(600, 218), at(584, 216), at(600, 202)]));
  check('自由なパーツに付く骨', byName(s, '眼鏡')?.attach?.bone === 'head' && byName(s, '羽')?.attach?.bone === 'chest' && !byName(s, '顔')?.attach);
  check('下の服（広がった裾）はスカート', names.includes('スカート') && !names.includes('腰'));
}
{
  const s = arrangeSeeThrough(src(1280, 1280, all23), { view: 'side' }).source;
  check('横向きは左右を名前に入れない', s.layers.filter((l) => l.name === '腕').length === 2 && !s.layers.some((l) => l.name.includes('（左）')));
}
{
  // 本家の左右の名前（-r = 画面の左）に引っ張られない
  const hands = [layer('handwear-r', shape(300, 300, 60, 200, [1, 2, 3])), layer('handwear-l', shape(700, 300, 60, 200, [9, 9, 9]))];
  const s = arrangeSeeThrough(src(1000, 1000, [...hands, layer('topwear', shape(400, 300, 260, 300, [0, 0, 0])), layer('eyewhite', shape(500, 100, 10, 10, [0, 0, 0]))])).source;
  check('後処理の -r・-l は位置で決め直す', byName(s, '腕（左）')?.image.data[0] === 1 && byName(s, '腕（右）')?.image.data[0] === 9);
}
{
  // つながった両手（体の前で組む）は真ん中で切る・片方だけ見えていれば片方
  const base = [layer('topwear', shape(400, 300, 200, 300, [0, 0, 0])), layer('front hair', shape(400, 100, 200, 50, [0, 0, 0])), layer('face', shape(420, 100, 160, 200, SKIN))];
  const both = arrangeSeeThrough(src(1000, 1000, [layer('handwear', shape(350, 320, 60, 200, [5, 5, 5]), shape(590, 320, 60, 200, [5, 5, 5]), shape(350, 500, 300, 30, [5, 5, 5])), ...base])).source;
  check('組んだ両手は左右に切る', Math.abs((byName(both, '腕（左）')!.x + byName(both, '腕（左）')!.image.width) - 500) < 40 && !!byName(both, '腕（右）'));
  const one = arrangeSeeThrough(src(1000, 1000, [layer('handwear', shape(620, 320, 60, 200, [5, 5, 5])), ...base])).source;
  check('片腕だけ見えていれば片方だけ', !byName(one, '腕（左）') && !!byName(one, '腕（右）'));
  const merged = arrangeSeeThrough(src(1000, 1000, [layer('handwear', shape(350, 300, 300, 400, [5, 5, 5])), base[1], base[2], layer('eyewhite', shape(500, 200, 10, 10, [0, 0, 0]))])).source;
  check('腕と体が 1 枚なら胴体にする', !!byName(merged, '胴体') && !byName(merged, '腕（左）'));
}
{
  // ズボン
  const pants = layer('bottomwear', shape(500, 500, 200, 100, [30, 30, 30]), shape(500, 600, 90, 400, [30, 30, 30]), shape(610, 600, 90, 400, [30, 30, 30]));
  const t = splitTrousers(pants, { hasLegs: false, feet: null });
  check('ズボンを腰と両脚に分ける', !!t && !!t.left && !!t.right && t.hips!.y + t.hips!.image.height === 600 && t.left!.y < 600 && t.left!.x + t.left!.image.width <= 610 && t.right!.x >= 590, JSON.stringify(t && [t.hips?.image.height, t.left?.y, t.right?.x]));
  const back = compose(1200, 1200, [t!.hips!, t!.left!, t!.right!]);
  check('ズボンは重ね戻すと元のまま', diff(back, compose(1200, 1200, [pants])).max === 0);
  const s = arrangeSeeThrough(src(1200, 1200, [pants, layer('topwear', shape(480, 200, 240, 320, [0, 0, 0])), layer('footwear', shape(500, 990, 90, 50, [1, 1, 1]), shape(610, 990, 90, 50, [1, 1, 1])), layer('handwear', shape(400, 200, 60, 200, [0, 0, 0]))]));
  check('ズボンの脚が左右のパーツになる', !!byName(s.source, '腰') && !!byName(s.source, '脚（左）') && !!byName(s.source, '脚（右）') && s.notes.some((n) => n.includes('ズボン')));
  const long = splitTrousers(layer('bottomwear', shape(500, 500, 160, 480, [3, 3, 3])), { hasLegs: false, feet: layer('footwear', shape(510, 970, 60, 40, [1, 1, 1]), shape(590, 970, 60, 40, [1, 1, 1])) });
  check('すき間の無い立ち姿も、靴が 2 つ見えていれば両脚に', !!long?.left && !!long.right && Math.abs(long.right.x - 580) <= 6);
  check('スカートは分けない', splitTrousers(layer('bottomwear', shape(500, 500, 200, 90, [3, 3, 3]), shape(470, 590, 260, 90, [3, 3, 3])), { hasLegs: true, feet: null }) === null);
}
{
  // 散った点
  const face = shape(400, 200, 200, 240, SKIN, 'ellipse');
  const s = arrangeSeeThrough(src(1000, 1000, [
    layer('eyewhite', shape(440, 300, 40, 20, [255, 255, 255]), shape(520, 300, 40, 20, [255, 255, 255]), shape(0, 0, 6, 6, [255, 0, 0]), shape(990, 990, 6, 6, [255, 0, 0])),
    layer('face', face, shape(0, 990, 5, 5, [0, 0, 0])), layer('topwear', shape(350, 440, 300, 300, [0, 0, 0])), layer('handwear', shape(280, 440, 60, 200, [0, 0, 0]))])).source;
  check('端に散った点を捨てる', byName(s, '目（左）')!.x >= 440 && byName(s, '目（右）')!.x + byName(s, '目（右）')!.image.width <= 560 && byName(s, '顔')!.x >= 400);
}
{
  // 顔の差分つき（Anime2.5DRig の決まり）
  const s = arrangeSeeThrough(src(1000, 1000, [
    layer('mouth_close', shape(480, 380, 40, 5, [0, 0, 0])), layer('eye_close', shape(440, 300, 40, 5, [0, 0, 0]), shape(520, 300, 40, 5, [0, 0, 0])), layer('mouth_open', shape(485, 375, 30, 20, [0, 0, 0])),
    layer('irides', shape(450, 300, 20, 20, [0, 0, 0]), shape(530, 300, 20, 20, [0, 0, 0])), layer('eyewhite', shape(440, 300, 40, 20, [255, 255, 255]), shape(520, 300, 40, 20, [255, 255, 255])), layer('face', shape(400, 200, 200, 240, SKIN))])).source;
  const h = (n: string): boolean | undefined => byName(s, n)?.hidden;
  check('閉じ目・開き口は替え絵（ふだんは隠す）', h('目（左）') === false && h('目（左）/閉じ目') === true && h('目（右）/閉じ目') === true && h('口/閉じ') === false && h('口/開き') === true, s.layers.map((l) => `${l.name}:${l.hidden}`).join(' '));
}

// ---- 元の絵に合わせ直す ----
{
  const m = squareToOriginal(1280, 900, 1601);
  check('正方形の余白を戻す', m.dy === 0 && m.dx === -350 && Math.abs(m.scale - 1601 / 1280) < 1e-12);
}
{
  // 人形を高い解像度で描き、See-through と同じように「まとめて縮めた」層にして戻す
  for (const id of ['front-standard', 'beast-front']) {
    const { original, source } = seeThroughFigure(id, 2, id === 'front-standard' ? ['footwear'] : []);
    const { width: W, height: H } = original;
    const t0 = performance.now();
    const r = splitWithOriginal(source, original);
    const ms = performance.now() - t0;
    const d = diff(compose(W, H, r.parts), original);
    check(`${id}: 重ね戻すと元の絵と一致する（${W}×${H}）`, d.max <= 6 && d.bad < 1e-4, `最大の差 ${d.max.toFixed(1)}・4 を超える画素 ${(d.bad * 100).toFixed(3)}%・${ms.toFixed(0)}ms`);
    const names = r.parts.map((p) => p.name);
    check(`${id}: 腕・脚・目が左右のパーツになる`, ['腕', '脚', '目'].every((n) => names.includes(`${n}（左）`) && names.includes(`${n}（右）`)), names.join('・'));
    if (id === 'front-standard') check('AI が落とした靴を、元の絵から戻す', names.includes('靴（左）') && names.includes('靴（右）') && r.notes.some((n) => n.includes('靴')), r.parts.filter((p) => /靴|分け/.test(p.name)).map((p) => [p.name, p.x, p.y, p.image.width, p.image.height].join(' ')).join(' / '));
    if (id === 'beast-front') check('獣人の耳は動物の耳になる', names.includes('動物の耳（左）') && names.includes('動物の耳（右）'), names.join('・'));
    // 見えている割合の合計 = 1（被写体の上）
    const sum = new Float32Array(W * H);
    for (const p of r.parts) for (let y = 0; y < p.image.height; y++) for (let x = 0; x < p.image.width; x++) sum[(p.y + y) * W + p.x + x] += p.visible[y * p.image.width + x];
    let off = 0;
    for (let i = 0; i < sum.length; i++) if (original.data[i * 4 + 3] === 255 && Math.abs(sum[i] - 255) > 4) off++;
    check(`${id}: 見えている割合を足すと 1 になる`, off < W * H * 1e-4, `${off} 画素`);
  }
}
{
  // 隠れた所は AI の絵のまま・見えている所は元の絵
  const W = 120, H = 120;
  const back = shape(20, 20, 80, 80, [10, 200, 10]), front = shape(50, 50, 40, 40, [200, 10, 10]);
  const orig = compose(W, H, [front, back]);
  const ai = [{ ...shape(50, 50, 40, 40, [190, 20, 20]), name: '前' }, { ...shape(20, 20, 80, 80, [30, 180, 30]), name: '奥' }];
  const r = restoreLayers(ai, orig);
  const px = (l: (typeof r)[number], x: number, y: number): number[] => [...l.image.data.subarray(((y - l.y) * l.image.width + x - l.x) * 4, ((y - l.y) * l.image.width + x - l.x) * 4 + 4)];
  check('見えている所は元の画素・隠れた所は AI の絵', String(px(r[0], 60, 60)) === '200,10,10,255' && String(px(r[1], 25, 25)) === '10,200,10,255' && String(px(r[1], 60, 60)) === '30,180,30,255', JSON.stringify([px(r[0], 60, 60), px(r[1], 25, 25), px(r[1], 60, 60)]));
}
{
  // 背景つきの絵: 背景は拾わず、輪郭の形は AI の物
  const W = 100, H = 100;
  const orig: RGBAImage = { data: new Uint8ClampedArray(W * H * 4).fill(255), width: W, height: H };
  const r = restoreLayers([{ ...shape(30, 30, 40, 40, [100, 100, 100]), name: 'a' }], orig);
  check('背景つきの絵では、背景をパーツに入れない', r.length === 1 && r[0].x === 30 && r[0].image.width === 40);
}
{
  const W = 200, H = 200;
  const orig = compose(W, H, [shape(20, 20, 60, 160, [1, 100, 1]), shape(120, 60, 60, 60, [100, 1, 1])]);
  const r = restoreLayers([{ ...shape(20, 20, 60, 160, [1, 90, 1]), name: 'a' }], orig, { leftoverName: () => '残り' });
  check('大きな取りこぼしは別の層にする', r.length === 2 && r[1].name === '残り' && r[1].leftover === true && r[1].image.width === 60, JSON.stringify(r.map((l) => [l.name, l.x, l.image.width])));
  const r2 = restoreLayers([{ ...shape(20, 20, 60, 160, [1, 90, 1]), name: 'a' }], compose(W, H, [shape(18, 18, 64, 164, [1, 100, 1])]));
  check('細い縁の取りこぼしは隣の層へ入る', r2.length === 1 && r2[0].x === 18 && r2[0].image.width === 64);
}
check('置き直し: キャンバスの外は切る', (() => { const p = placeLayer(shape(0, 0, 10, 10, [1, 1, 1]), { scale: 2, dx: -5, dy: 0 }, 30, 30)!; return p.x === 0 && p.image.width === 15 && p.image.height === 20; })());

console.log(`\n${passes} 件成功・${failures} 件失敗`);
if (failures) process.exit(1);
