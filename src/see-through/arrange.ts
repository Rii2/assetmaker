// See-through のレイヤー（最大 23 種）を、アセメのパーツ（骨のスロットの名前）へ組み替える。
//   白目・瞳・まつ毛 → 左右の目 1 枚ずつ / 手足・耳・眉 → 左右 / ズボン → 腰と両脚 / 眼鏡・耳飾り・羽・小物 → 自由なパーツ。
// 左右は「画面で見た左右」で、名前ではなく絵の位置から決める。DOM も依存も無し。契約: docs/assetmaker/autosplit-contract.md §2。
import type { RigSource, RigSourceLayer, RigView } from '../rig/types.ts';
import { attachFor, seeTag, type SeeTag } from './names.ts';
import { components, flatten, pick, solidBox, splitByComp, unionBoxes, type Box, type Comp, type Piece } from './pixels.ts';

/** 絵の中の 1 枚。order = 元のレイヤーの並び（小さいほど手前）。 */
interface Named extends Piece { name: string; order: number; hidden?: boolean }

/** これより薄い画素はごみとして捨てる（本家の後処理と同じ 10 / 255）。 */
const DUST_ALPHA = 10;
const FACE_PARTS: ReadonlySet<SeeTag> = new Set<SeeTag>(['irides', 'eyebrow', 'eyewhite', 'eyelash', 'nose', 'mouth', 'eye_close', 'mouth_open', 'mouth_close']);
const EYE_STACK: ReadonlySet<SeeTag> = new Set<SeeTag>(['eyewhite', 'irides', 'eyelash']);

const midX = (b: Box): number => b.x + b.w / 2;
const compBox = (p: Piece, c: Comp): Box => ({ x: p.x + c.x0, y: p.y + c.y0, w: c.x1 - c.x0 + 1, h: c.y1 - c.y0 + 1 });
const compX = (p: Piece, c: Comp): number => p.x + c.sx / c.area + 0.5;

/** 散った点を捨てる。顔の部品は顔のまわりだけ・ほかはごく小さい塊だけを捨てる。 */
function clean(p: Piece, tag: SeeTag, face: Box | null, side: number): Piece | null {
  const l = components(p, DUST_ALPHA);
  if (l.comps.length === 0) return null;
  const small = FACE_PARTS.has(tag) || tag === 'eyewear' || tag === 'earwear';
  const min = small ? 4 : Math.max(8, side * side * 3e-5);
  const zone = FACE_PARTS.has(tag) && face ? { x0: face.x - face.w * 0.25, x1: face.x + face.w * 1.25, y0: face.y - face.h * 0.25, y1: face.y + face.h * 1.15 } : null;
  const ok = new Uint8Array(l.comps.length + 1);
  let any = false;
  l.comps.forEach((c, i) => {
    const b = compBox(p, c);
    const cx = midX(b), cy = b.y + b.h / 2;
    const inside = !zone || (cx >= zone.x0 && cx <= zone.x1 && cy >= zone.y0 && cy <= zone.y1);
    if (inside && (c.area >= min || (i === 0 && !small))) { ok[c.label] = 1; any = true; }
  });
  if (!any) return null;
  const w = p.image.width;
  return pick(p, (x, y) => ok[l.ids[y * w + x]] === 1);
}

/** 目の左右を分ける線（x）。目が 1 つしか見えていなければ null。 */
function eyeCut(eyes: readonly Piece[], face: Box | null): number | null {
  const b = unionBoxes(eyes.map((e) => solidBox(e, 40)));
  if (!b || b.w < 3) return null;
  const col = new Uint8Array(b.w);
  for (const e of eyes) {
    const { data, width: w, height: h } = e.image;
    for (let x = 0; x < w; x++) {
      const cx = e.x + x - b.x;
      if (cx < 0 || cx >= b.w) continue;
      for (let y = 0; y < h; y++) if (data[(y * w + x) * 4 + 3] > 40) { col[cx] = 1; break; }
    }
  }
  // 両端を除いた所で、いちばん広いすき間
  let best = 0, at = 0, run = 0;
  for (let x = 0; x < b.w; x++) {
    if (col[x]) { run = 0; continue; }
    run++;
    const c = x - run / 2;
    if (run > best && c > b.w * 0.15 && c < b.w * 0.85) { best = run; at = c; }
  }
  if (best >= Math.max(2, b.w * 0.04)) return b.x + at + 0.5;
  // すき間が無い: 顔の幅に比べて狭ければ目は 1 つ
  if (face && b.w < face.w * 0.4) return null;
  return midX(b);
}

/** 縦の線 x で左右に切る。 */
const cutAt = (p: Piece, x: number): [Piece | null, Piece | null] => {
  const k = x - p.x;
  return [pick(p, (px) => px + 0.5 < k), pick(p, (px) => px + 0.5 >= k)];
};

/** x0..x1 の間で、絵のいちばん少ない列（つながった両手・両脚を切る所）。 */
function thinColumn(p: Piece, x0: number, x1: number, fallback: number): number {
  const { data, width: w, height: h } = p.image;
  let best = Infinity, at = fallback;
  for (let x = Math.max(0, Math.ceil(x0 - p.x)); x <= Math.min(w - 1, Math.floor(x1 - p.x)); x++) {
    let n = 0;
    for (let y = 0; y < h; y++) if (data[(y * w + x) * 4 + 3] > 40) n++;
    const score = n + Math.abs(p.x + x - fallback) * 0.02;
    if (score < best) { best = score; at = p.x + x + 0.5; }
  }
  return at;
}

/** 手足・耳などを画面の左右に分ける。1 つしか見えていなければ片方だけ返す。 */
function splitSides(p: Piece, center: number): [Piece | null, Piece | null] {
  const l = components(p, 24);
  if (l.comps.length === 0) return [null, null];
  const big = l.comps.filter((c) => c.area >= l.comps[0].area * 0.08).slice(0, 4);
  const spans = (c: Comp): boolean => {
    const b = compBox(p, c);
    if (!(b.x < center && b.x + b.w > center)) return false;
    let left = 0;
    const { width: w } = p.image;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (l.ids[y * w + x] === c.label && p.x + x + 0.5 < center) left++;
    return left >= c.area * 0.25 && left <= c.area * 0.75;
  };
  if (big.length === 1) {
    if (!spans(big[0])) return compX(p, big[0]) < center ? [p, null] : [null, p];
    const b = compBox(p, big[0]);
    return cutAt(p, thinColumn(p, center - b.w * 0.12, center + b.w * 0.12, center));
  }
  // いちばん大きい 2 つを左右の芯にし、残りは近い方へ
  let [a, b] = big;
  if (compX(p, a) > compX(p, b)) [a, b] = [b, a];
  const near = (c: Comp): number => {
    if (c === a) return 0;
    if (c === b) return 1;
    const x = p.x + c.sx / c.area, y = p.y + c.sy / c.area;
    const d = (t: Comp): number => { const q = compBox(p, t); return Math.hypot(Math.max(q.x - x, 0, x - q.x - q.w), Math.max(q.y - y, 0, y - q.y - q.h)); };
    return d(a) <= d(b) ? 0 : 1;
  };
  const r = splitByComp(p, l, 2, near);
  return [r[0], r[1]];
}

interface Trousers { hips: Piece | null; left: Piece | null; right: Piece | null }

/**
 * 下の服がズボンなら、腰と両脚に分ける（スカートなら null）。
 * ズボン = 下から続く「2 本に分かれた所」が高さの 35% 以上。すき間の無い立ち姿は、脚の層が無く靴が 2 つ見えていて細長いときだけ。
 */
export function splitTrousers(p: Piece, o: { hasLegs: boolean; feet: Piece | null }): Trousers | null {
  const box = solidBox(p, 128);
  if (!box || box.w < 8 || box.h < 12) return null;
  const { data, width: w } = p.image;
  const X0 = box.x - p.x, Y0 = box.y - p.y;
  const cuts = new Float64Array(box.h).fill(NaN);
  const width = new Int32Array(box.h);
  for (let r = 0; r < box.h; r++) {
    let first = -1, last = -1, run = 0, bestRun = 0, at = 0;
    for (let c = 0; c < box.w; c++) {
      if (data[((Y0 + r) * w + X0 + c) * 4 + 3] > 128) {
        if (first < 0) first = c;
        else if (run > bestRun && c - run / 2 > box.w * 0.25 && c - run / 2 < box.w * 0.75) { bestRun = run; at = c - run / 2; }
        last = c; run = 0;
      } else if (first >= 0) run++;
    }
    width[r] = first < 0 ? 0 : last - first + 1;
    if (bestRun >= Math.max(1, box.w * 0.004)) cuts[r] = X0 + at;
  }
  let crotch = box.h, miss = 0;
  for (let r = box.h - 1; r >= 0; r--) {
    if (!Number.isNaN(cuts[r])) { crotch = r; miss = 0; } else if (++miss > Math.max(2, box.h * 0.03)) break;
  }
  let cutX = Number.isNaN(cuts[crotch] ?? NaN) ? 0 : cuts[crotch];
  if (box.h - crotch < box.h * 0.35 || box.h < box.w * 0.6) {
    // すき間なし: 脚の層が無い・靴が 2 つ・下がすぼまった細長い形
    const feet = o.feet ? components(o.feet, 24) : null;
    const two = !!feet && !!o.feet && feet.comps.length >= 2 && feet.comps[1].area >= feet.comps[0].area * 0.3;
    const top = Math.max(1, ...width.slice(0, Math.ceil(box.h * 0.3)));
    const bottom = Math.max(1, ...width.slice(Math.floor(box.h * 0.85)));
    const feetTop = o.feet ? solidBox(o.feet, 24)?.y ?? Infinity : Infinity;
    if (o.hasLegs || !two || box.h < box.w * 1.3 || bottom > top * 1.1 || box.y + box.h < feetTop - box.h * 0.1) return null;
    crotch = Math.round(box.h * 0.28);
    cutX = (compX(o.feet!, feet!.comps[0]) + compX(o.feet!, feet!.comps[1])) / 2 - p.x;
  }
  // 股より上も脚の幅の半分だけ脚に残す（曲げたときにすき間が開かないように。不透明な画素だけ）
  const line = Y0 + crotch;
  const over = line - Math.max(2, Math.round((width[Math.min(crotch, box.h - 1)] || box.w) / 4));
  const cutOf = (y: number): number => { const c = cuts[y - Y0]; return y >= line && c !== undefined && !Number.isNaN(c) ? c : cutX; };
  const leg = (left: boolean): Piece | null => pick(p, (x, y, a) => {
    if (y < over || (y < line && a < 255)) return false;
    return (x + 0.5 < cutOf(y)) === left;
  });
  return { hips: pick(p, (_x, y) => y < line), left: leg(true), right: leg(false) };
}

/** 腕の先（首もとからいちばん遠い画素）。 */
function tipOf(p: Piece, from: { x: number; y: number }): { x: number; y: number } {
  const { data, width: w, height: h } = p.image;
  let best = -1;
  const out = { x: p.x, y: p.y };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] <= 128) continue;
    const d = (p.x + x - from.x) ** 2 + (p.y + y - from.y) ** 2;
    if (d > best) { best = d; out.x = p.x + x; out.y = p.y + y; }
  }
  return out;
}

const boxDist = (b: Box, q: { x: number; y: number }): number => Math.hypot(Math.max(b.x - q.x, 0, q.x - b.x - b.w), Math.max(b.y - q.y, 0, q.y - b.y - b.h));

export interface ArrangeOptions {
  /** 素体の向き。横向きは、左右ではなく「手前と奥」なので、左右を名前に入れず重なりの順に任せる。 */
  view?: RigView;
}

/** 組み替えた元（layers は手前から順）と、一言の説明。並びを保つ印（keepOrder）を付ける。 */
export function arrangeSeeThrough(source: RigSource, o: ArrangeOptions = {}): { source: RigSource; notes: string[] } {
  const sided = o.view !== 'side';
  const side = Math.max(source.width, source.height);
  const byTag = new Map<SeeTag, Named[]>();
  const out: Named[] = [];
  const rest: Named[] = [];
  const all: { tag: SeeTag; p: Named }[] = [];
  source.layers.forEach((l, order) => {
    const tag = seeTag(l.name);
    const p: Named = { image: l.image, x: l.x, y: l.y, name: l.name, order, hidden: l.hidden };
    if (tag) all.push({ tag, p }); else rest.push(p);
  });
  const faceBox0 = unionBoxes(all.filter((e) => e.tag === 'face').map((e) => bigBox(e.p)));
  let dropped = 0;
  for (const { tag, p } of all) {
    const c = clean(p, tag, faceBox0, side);
    if (!c) { dropped++; continue; }
    const n: Named = { ...p, ...c };
    const a = byTag.get(tag);
    if (a) a.push(n); else byTag.set(tag, [n]);
  }
  const get = (t: SeeTag): Named[] => byTag.get(t) ?? [];
  const boxOf = (...t: SeeTag[]): Box | null => unionBoxes(t.flatMap(get).map((p) => solidBox(p, 24)));
  const add = (name: string, p: Piece | null, order: number, hidden = false): void => { if (p) out.push({ ...p, name, order, hidden }); };
  const pair = (base: string, l: Piece | null, r: Piece | null, order: number, hidden = false, variant = ''): void => {
    add(`${base}${sided ? '（左）' : ''}${variant}`, l, order, hidden);
    add(`${base}${sided ? '（右）' : ''}${variant}`, r, order, hidden);
  };
  /** 同じ種類が何枚かあるとき（後処理で分けた PSD）は 1 枚に重ねる。 */
  const merged = (t: SeeTag): { p: Piece; order: number } | null => {
    const l = get(t);
    if (l.length === 0) return null;
    const vis = l.filter((x) => !x.hidden);
    const use = vis.length ? vis : l;
    return { p: flatten([...use].sort((a, b) => b.order - a.order))!, order: Math.min(...use.map((x) => x.order)) };
  };
  const single = (t: SeeTag, name: string): void => { const m = merged(t); if (m) add(name, m.p, m.order); };

  const face = boxOf('face');
  const headBox = face ?? boxOf('front hair', 'back hair');
  const topBox = boxOf('topwear');
  const figure = unionBoxes([...byTag.values()].flat().map((p) => solidBox(p, 24)));
  const cx = topBox ? midX(topBox) : headBox ? midX(headBox) : figure ? midX(figure) : source.width / 2;
  const faceX = face ? midX(face) : cx;

  // ---- 髪・頭・顔 ----
  single('front hair', '前髪');
  single('back hair', '後ろ髪');
  single('headwear', '頭の飾り');
  single('face', '顔');
  single('nose', '鼻');
  const mouthOpen = merged('mouth_open'), mouthClose = merged('mouth_close');
  single('mouth', '口');
  if (mouthClose) add('口/閉じ', mouthClose.p, mouthClose.order);
  if (mouthOpen) add('口/開き', mouthOpen.p, mouthOpen.order, !!mouthClose || get('mouth').length > 0);

  // ---- 目と眉 ----
  const eyeParts = [...EYE_STACK].flatMap(get);
  const cut = eyeCut(eyeParts.length ? eyeParts : get('eye_close'), face);
  const halves = (p: Piece): [Piece | null, Piece | null] => {
    if (cut !== null) return cutAt(p, cut);
    const b = solidBox(p, 24);
    return !b || midX(b) < faceX ? [p, null] : [null, p];
  };
  if (eyeParts.length) {
    const stack = [...eyeParts].sort((a, b) => b.order - a.order).map((p) => halves(p));
    const top = Math.min(...eyeParts.map((p) => p.order));
    const L = flatten(stack.flatMap((s) => (s[0] ? [s[0]] : []))), R = flatten(stack.flatMap((s) => (s[1] ? [s[1]] : [])));
    pair('目', L, R, top);
  }
  const shut = merged('eye_close');
  if (shut) { const [l, r] = halves(shut.p); pair('目', l, r, shut.order, eyeParts.length > 0, '/閉じ目'); }
  const brow = merged('eyebrow');
  if (brow) { const [l, r] = halves(brow.p); pair('眉', l, r, brow.order); }
  single('eyewear', '眼鏡');

  // ---- 耳（頭の上の方にある塊は動物の耳）----
  const ears = merged('ears');
  if (ears) {
    const l = components(ears.p, 24);
    const isAnimalEar = (c: Comp): boolean => !!face && ears.p.y + c.sy / c.area < face.y + face.h * 0.25;
    const [animal, human] = splitByComp(ears.p, l, 2, (c) => (isAnimalEar(c) ? 0 : 1));
    if (animal) { const [a, b] = splitSides(animal, faceX); pair('動物の耳', a, b, ears.order); }
    if (human) { const [a, b] = splitSides(human, faceX); pair(animal ? '人の耳' : '耳', a, b, ears.order); } // 両方あるときは、動物の素体で取り違えないように
  }
  single('earwear', '耳飾り');

  // ---- 胴と腕 ----
  single('neck', '首');
  single('neckwear', '首飾り');
  const top = merged('topwear');
  const hand = merged('handwear');
  const arms: { side: 'L' | 'R'; p: Piece }[] = [];
  // 上の服が無く、腕の層が体の真ん中をまたぐ 1 枚なら、それが胴体（腕と体が分かれなかった絵）
  let handIsBody = false;
  if (hand && !top) {
    const b = solidBox(hand.p, 24), l = components(hand.p, 24);
    handIsBody = !!b && b.x < cx && b.x + b.w > cx && l.comps[0].area > 0.9 * l.comps.reduce((n, c) => n + c.area, 0);
  }
  if (top) add('胴体', top.p, top.order);
  if (hand && handIsBody) add('胴体', hand.p, hand.order);
  else if (hand) {
    const [a, b] = splitSides(hand.p, cx);
    pair('腕', a, b, hand.order);
    if (a) arms.push({ side: 'L', p: a });
    if (b) arms.push({ side: 'R', p: b });
  }

  // ---- 腰と脚 ----
  const legs = merged('legwear');
  const feet = merged('footwear');
  const bottom = merged('bottomwear');
  const legL: { p: Piece; order: number }[] = [], legR: { p: Piece; order: number }[] = [];
  if (legs) {
    const [a, b] = splitSides(legs.p, bottom ? midX(solidBox(bottom.p, 24) ?? { x: cx, y: 0, w: 0, h: 0 }) : cx);
    if (a) legL.push({ p: a, order: legs.order });
    if (b) legR.push({ p: b, order: legs.order });
  }
  let trousers = false;
  if (bottom) {
    const t = splitTrousers(bottom.p, { hasLegs: !!legs, feet: feet?.p ?? null });
    if (t && t.left && t.right) {
      trousers = true;
      add('腰', t.hips, bottom.order);
      legL.push({ p: t.left, order: bottom.order + 0.5 });
      legR.push({ p: t.right, order: bottom.order + 0.5 });
    } else add(isFlared(bottom.p) ? 'スカート' : '腰', bottom.p, bottom.order);
  }
  const leg = (list: { p: Piece; order: number }[]): { p: Piece; order: number } | null => (list.length
    ? { p: flatten([...list].sort((a, b) => b.order - a.order).map((e) => e.p))!, order: Math.min(...list.map((e) => e.order)) } : null);
  const LL = leg(legL), RR = leg(legR);
  if (LL) add(`脚${sided ? '（左）' : ''}`, LL.p, LL.order);
  if (RR) add(`脚${sided ? '（右）' : ''}`, RR.p, RR.order);
  if (feet) { const [a, b] = splitSides(feet.p, LL && RR ? (centerOf(LL.p) + centerOf(RR.p)) / 2 : cx); pair('靴', a, b, feet.order); }

  // ---- しっぽ・羽・小物 ----
  single('tail', 'しっぽ');
  single('wings', '羽');
  const obj = merged('objects');
  if (obj) {
    const b = solidBox(obj.p, 24);
    const neck = { x: cx, y: topBox ? topBox.y : headBox ? headBox.y + headBox.h : 0 };
    const near = b ? arms.map((a) => ({ side: a.side, d: boxDist(b, tipOf(a.p, neck)) })).sort((p, q) => p.d - q.d)[0] : undefined;
    add(near && near.d < side * 0.04 && sided ? `持ち物（${near.side === 'L' ? '左' : '右'}）` : '小物', obj.p, obj.order);
  }
  for (const p of rest) add(p.name, p, p.order, p.hidden);

  out.sort((a, b) => a.order - b.order);
  const layers: RigSourceLayer[] = out.map((p) => {
    const attach = attachFor(p.name);
    return { name: p.name, path: [], image: p.image, x: p.x, y: p.y, hidden: p.hidden === true, ...(attach ? { attach } : {}) };
  });
  const notes = [`See-through のレイヤー ${all.length} 枚を読みました`];
  if (trousers) notes.push('ズボンを腰と両脚に分けました');
  return { source: { ...source, layers, skipped: source.skipped + dropped, keepOrder: true }, notes };
}

/** いちばん大きい塊の外接（端に散った点に引っ張られない）。 */
function bigBox(p: Piece): Box | null {
  const l = components(p, 40);
  return l.comps.length ? compBox(p, l.comps[0]) : null;
}
const centerOf = (p: Piece): number => { const b = solidBox(p, 24); return b ? midX(b) : p.x + p.image.width / 2; };

/** 裾が上より広がっているか（スカート）。 */
function isFlared(p: Piece): boolean {
  const b = solidBox(p, 128);
  if (!b || b.h < 4) return false;
  const { data, width: w } = p.image;
  const span = (r: number): number => {
    let first = -1, last = -1;
    for (let c = 0; c < b.w; c++) if (data[((b.y - p.y + r) * w + b.x - p.x + c) * 4 + 3] > 128) { if (first < 0) first = c; last = c; }
    return first < 0 ? 0 : last - first + 1;
  };
  const avg = (from: number, to: number): number => { let n = 0, s = 0; for (let r = Math.floor(b.h * from); r < b.h * to; r++) { s += span(r); n++; } return n ? s / n : 0; };
  return avg(0.75, 0.95) > avg(0.03, 0.2) * 1.08;
}


