// 絵に合う素体を選ぶ: 絵を小さく写し、素体ごとに名前と形でスロットへ振り分けて、人形の形との重なりを点にする。
// 契約: docs/assetmaker/pro-contract.md §6.9。DOM は触らない。引数は書き換えない。
import type { RGBAImage } from '../core/types.ts';
import { arranged } from './assign.ts';
import { boundsOf, isIgnoredLayer, readSource, unwrapped } from './assign-read.ts';
import { isAnimal } from './family.ts';
import { templateBox } from './fit.ts';
import { guessSlots, isGuessTarget } from './guess.ts';
import { buildMannequin } from './mannequin.ts';
import { isForeName, isHindName, matchSlotName, slotKind } from './slot-names.ts';
import type { BuildOptions, Rect, RigSource, RigSourceLayer, RigTemplate, RigView, TemplatePick, TemplateRank } from './types.ts';

/** 比べる時の、絵の載っている所の長辺（画素）。 */
const SIDE = 512;
/** いちばん高い点がこれより低い時・今の素体との差がこれより小さい時は、素体を替えない。 */
const ENOUGH = 0.3, CLEAR = 0.05;

// ---- 形 ------------------------------------------------------------------------------------------

/** 1 枚の形（外接で切り詰めた α）。(cx, cy) = 重心。 */
interface Shape { x: number; y: number; w: number; h: number; on: Uint8Array; area: number; cx: number; cy: number }

/** 大きさ w×h の印（0 か 1）から、外接で切り詰めた形を作る。何も無ければ null。 */
function shapeOf(on: Uint8Array, w: number, h: number, x: number, y: number): Shape | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0, sx = 0, sy = 0;
  for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k++) if (on[k]) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; y1 = j; area++; sx += i; sy += j; }
  if (area === 0) return null;
  const cut = new Uint8Array((x1 - x0 + 1) * (y1 - y0 + 1));
  for (let j = y0; j <= y1; j++) cut.set(on.subarray(j * w + x0, j * w + x1 + 1), (j - y0) * (x1 - x0 + 1));
  return { x: x + x0, y: y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1, on: cut, area, cx: x + sx / area + 0.5, cy: y + sy / area + 0.5 };
}
function imageShape({ data, width, height }: RGBAImage, x: number, y: number): Shape | null {
  const on = new Uint8Array(width * height);
  for (let i = 0; i < on.length; i++) if (data[i * 4 + 3] >= 128) on[i] = 1;
  return shapeOf(on, width, height, Math.round(x), Math.round(y));
}
/** 重ねて 1 つにした形。 */
function join(list: readonly Shape[]): Shape {
  if (list.length === 1) return list[0];
  const x = Math.min(...list.map((p) => p.x)), y = Math.min(...list.map((p) => p.y)), w = Math.max(...list.map((p) => p.x + p.w)) - x, h = Math.max(...list.map((p) => p.y + p.h)) - y;
  const on = new Uint8Array(w * h);
  for (const p of list) for (let j = 0; j < p.h; j++) for (let i = 0; i < p.w; i++) if (p.on[j * p.w + i]) on[(p.y - y + j) * w + p.x - x + i] = 1;
  return shapeOf(on, w, h, x, y)!;
}

// ---- 小さい写し ----------------------------------------------------------------------------------

/** 形だけの小さい写し（色は捨てる）。広い画面の隅の小さな絵が粗くならないように、画面ではなく、絵の載っている所の大きさで決める。 */
function shrink(s: RigSource): RigSource {
  const size = Math.max(1, s.width, s.height), covers = (l: RigSourceLayer): boolean => l.image.width >= s.width * 0.9 && l.image.height >= s.height * 0.9;
  // 画面からはるかに離れた絵は使わない（重ねた形が、どこまでも大きくならないように）
  const near = s.layers.filter((l) => l.x < s.width + size && l.y < s.height + size && l.x + l.image.width > -size && l.y + l.image.height > -size);
  const art = boundsOf(near.filter((l) => !l.hidden && !isIgnoredLayer(l) && !covers(l)));
  const f = Math.min(1, SIDE / (art ? Math.max(1, art.w, art.h) : size), (SIDE * 4) / Math.max(size, ...near.flatMap((l) => [l.image.width, l.image.height])));
  const layers = near.map((l): RigSourceLayer => ({ ...l, image: shrinkImage(l.image, f), x: Math.round(l.x * f), y: Math.round(l.y * f) }));
  return { ...s, width: Math.max(1, Math.round(s.width * f)), height: Math.max(1, Math.round(s.height * f)), layers, scale: s.scale * f };
}
/** 1 マスを 4×4 点まで見て、半分より濃い所を残す。細い線は、いちばん濃い所の半分を境にする（消えないように）。 */
function shrinkImage({ data, width: w, height: h }: RGBAImage, f: number): RGBAImage {
  const W = Math.max(1, Math.round(w * f)), H = Math.max(1, Math.round(h * f)), n = new Uint8Array(W * H), out = new Uint8ClampedArray(W * H * 4);
  const grain = (from: number, to: number): number => Math.min(4, Math.max(1, Math.ceil(from / to))), nx = grain(w, W), ny = grain(h, H);
  const xs = Int32Array.from({ length: W * nx }, (_, i) => Math.floor(((i + 0.5) / nx) * (w / W)) * 4 + 3);
  let most = 0;
  for (let j = 0; j < H * ny; j++) {
    const row = Math.floor(((j + 0.5) / ny) * (h / H)) * w * 4, to = Math.floor(j / ny) * W;
    for (let i = 0; i < xs.length; i++) if (data[row + xs[i]] >= 128) { const k = to + Math.floor(i / nx); if (++n[k] > most) most = n[k]; }
  }
  if (most > 0) for (let k = 0; k < n.length; k++) if (n[k] * 2 >= most) out[k * 4 + 3] = 255;
  return { data: out, width: W, height: H };
}

// ---- 素体の人形 ----------------------------------------------------------------------------------

/** 素体の人形の、スロットごとの形。t = 人形を描いた大きさの素体・tall = 人形の高さ・face = 顔の部品の位置（faceOf）・joined = つないだ形の覚え。 */
interface Doll { t: RigTemplate; parts: ReadonlyMap<string, Shape>; tall: number; face: Face; joined: Map<string, Shape | null> }

const scaled = (t: RigTemplate, f: number): RigTemplate => (f === 1 ? t : { ...t, width: t.width * f, height: t.height * f, joints: Object.fromEntries(Object.entries(t.joints).map(([id, p]) => [id, { x: p.x * f, y: p.y * f }])) });
/** 人形を描く倍率。人は組み込みの素体と同じくらいの大きさ（太さや丸みの一部が画素で決まっていて、大きさを変えると体つきが変わる）・動物は形が変わらないので半分（人形を描くのがいちばん重い。これより小さくすると、頭を大きく描いた獣人の SD が、正面の SD に負ける）。 */
function drawScale(t: RigTemplate): number {
  const e = templateBox(t), k = Math.min(925 / Math.max(e.w, e.h), 220 / Math.max(1, Math.abs(t.joints.head.y - t.joints.hairFront.y)));
  return (k < 1 || k > 2 ? k : 1) * (isAnimal(t) ? 0.5 : 1);
}
function dollOf(given: RigTemplate): Doll | null {
  const f = drawScale(given), parts = new Map<string, Shape>();
  if (!(f > 0 && f < Infinity)) return null;
  const t = scaled(given, f);
  for (const [id, { variants: [v] }] of Object.entries(buildMannequin(t, { variants: false }).slots)) {
    const p = id === 'face' ? null : imageShape(v.image, v.x, v.y); // 人形の「顔」は、ほおの赤みだけ
    if (p) parts.set(id, p);
  }
  const all = [...parts.values()];
  return all.length > 0 ? { t, parts, tall: Math.max(...all.map((p) => p.y + p.h)) - Math.min(...all.map((p) => p.y)), face: faceOf([...parts].map(([slot, shape]) => ({ slot, shape }))), joined: new Map() } : null;
}
/** 人形のスロットをつないだ形（在る物だけ）。 */
function dollShape(d: Doll, ids: readonly string[]): Shape | null {
  const key = ids.join();
  let s = d.joined.get(key);
  if (s === undefined) { const list = ids.flatMap((id) => d.parts.get(id) ?? []); s = list.length > 0 ? join(list) : null; d.joined.set(key, s); }
  return s;
}

// ---- 写し方と重なり ------------------------------------------------------------------------------

/** 人形の写し方（縦横同じ倍率）: 絵の点 = o + 人形の点 × s。 */
interface Place { s: number; ox: number; oy: number }
/** 絵の形と、比べる人形の形。 */
type Pair = readonly [art: Shape, doll: Shape];

/** 重心の組に、いちばんよく合う写し方。組が 3 つに満たない・人形の上で一か所に（least より狭く）固まっている時は null。 */
function settle(pairs: readonly Pair[], least: number): Place | null {
  if (pairs.length < 3) return null;
  const w = pairs.map(([, d]) => Math.sqrt(d.area)), n = w.reduce((a, b) => a + b, 0), mean = (of: (a: Shape, d: Shape) => number): number => pairs.reduce((v, [a, d], i) => v + of(a, d) * w[i], 0) / n;
  const ax = mean((a) => a.cx), ay = mean((a) => a.cy), dx = mean((_, d) => d.cx), dy = mean((_, d) => d.cy);
  const wide = mean((_, d) => (d.cx - dx) ** 2 + (d.cy - dy) ** 2), s = mean((a, d) => (d.cx - dx) * (a.cx - ax) + (d.cy - dy) * (a.cy - ay)) / wide;
  return Math.sqrt(wide) >= least && s > 0 ? { s, ox: ax - dx * s, oy: ay - dy * s } : null;
}
/** 外接どうしを合わせる写し方（fitGlobal と同じ: 縦横の小さい方の倍率・下の端と左右の真ん中）。 */
function byBounds(pairs: readonly Pair[]): Place {
  const of = (k: 0 | 1): number[] => { const l = pairs.map((p) => p[k]); return [Math.min(...l.map((p) => p.x)), Math.max(...l.map((p) => p.x + p.w)), Math.min(...l.map((p) => p.y)), Math.max(...l.map((p) => p.y + p.h))]; };
  const [ax0, ax1, ay0, ay1] = of(0), [dx0, dx1, dy0, dy1] = of(1), s = Math.min((ax1 - ax0) / (dx1 - dx0), (ay1 - ay0) / (dy1 - dy0));
  return { s, ox: (ax0 + ax1) / 2 - ((dx0 + dx1) / 2) * s, oy: ay1 - dy1 * s };
}
/** 重なり ÷ 合わせた広さ（0〜1）。box = 外接の四角で比べる。 */
function overlap(a: Shape, d: Shape, { s, ox, oy }: Place, box: boolean): number {
  if (box) {
    const x = d.x * s + ox, y = d.y * s + oy, w = d.w * s, h = d.h * s;
    const n = Math.max(0, Math.min(a.x + a.w, x + w) - Math.max(a.x, x)) * Math.max(0, Math.min(a.y + a.h, y + h) - Math.max(a.y, y));
    return n / (a.w * a.h + w * h - n);
  }
  const xs = Float64Array.from({ length: a.w }, (_, i) => Math.floor((a.x + i + 0.5 - ox) / s) - d.x);
  let n = 0;
  for (let j = 0; j < a.h; j++) {
    const y = Math.floor((a.y + j + 0.5 - oy) / s) - d.y;
    if (y >= 0 && y < d.h) for (let i = 0; i < a.w; i++) if (a.on[j * a.w + i] && xs[i] >= 0 && xs[i] < d.w && d.on[y * d.w + xs[i]]) n++;
  }
  return Math.min(1, n / Math.max(1, a.area + d.area * s * s - n)); // 数画素の絵では、画素の丸めで 1 を超えることがある
}

// ---- 絵の読み分け --------------------------------------------------------------------------------

/** スロットに入る、見えている 1 枚。slot は左右 1 組の形（`eye?`）のこともある。guessed = 名前ではなく、形から当てた物。 */
interface Part { slot: string; shape: Shape; guessed?: boolean }
const CHAINS = [['armUpper', 'armLower', 'hand'], ['legUpper', 'legLower', 'foot']] as const;
const LIMBS: readonly string[] = CHAINS.flat();
/** 点に数えるスロット（髪・服・飾り・自分のパーツは、絵ごとに大きさが違うので数えない）。 */
const COUNTED: ReadonlySet<string> = new Set(['head', 'body', 'hips', ...LIMBS.flatMap((id) => [id + 'L', id + 'R']), 'eyeL', 'eyeR', 'mouth']);

/** 「左手」などの左右を、キャラクターから見た向き（画面の右が左）で付けた絵か。両側の揃った所の並ぶ向きで決める。 */
function mirrored(parts: readonly Part[], d: Doll): boolean {
  let sum = 0;
  for (const id of [...LIMBS, 'eye']) {
    const [a, b] = ['L', 'R'].map((s) => parts.find((p) => p.slot === id + s)?.shape), [p, q] = ['L', 'R'].map((s) => d.parts.get(id + s));
    if (a && b && p && q) sum += Math.sign(a.cx - b.cx) * (p.cx - q.cx);
  }
  return sum < 0;
}

/** 名前と形で、絵を人形のスロットへ振り分ける。 */
function readParts(given: RigSource, d: Doll, guess: boolean, shape: (l: RigSourceLayer) => Shape | null): Part[] {
  const source = guess ? unwrapped(given, d.t) : given;
  const r = readSource(source, d.t, { custom: new Map(), occupied: new Set(), guess, shapes: false });
  let named = [...r.placed].flatMap(([slot, list]) => {
    const layer = list.flatMap((u) => u.layers).find((p) => !p.layer.hidden)?.layer, s = layer && shape(layer);
    return layer && s ? [{ slot, shape: s, layer }] : [];
  });
  if (d.t.view !== 'side' && mirrored(named, d)) named = named.map((p) => ({ ...p, slot: p.slot.replace(/(?<=[a-z])[LR]$/, (s) => (s === 'L' ? 'R' : 'L')) }));
  const canvas: Rect = { x: 0, y: 0, w: source.width, h: source.height };
  const nameless = new Map((guess && !r.flat ? r.loose : []).filter((p) => isGuessTarget(p.layer, canvas)).flatMap((p) => { const s = shape(p.layer); return s ? [[p.index, s] as const] : []; }));
  if (nameless.size === 0) return named;

  // 人形を置く所: 名前で分かった絵の重心から。足りなければ、全部の絵を重ねた形の上下の端と、左右の重心から。
  // guessSlots は外接（templateBox）の幅と高さの小さい方で大きさを決めるので、ちょうどこの置き方になる四角を渡す（しっぽや広がった髪で外接がずれるため）
  let at = settle(named.flatMap((p): Pair[] => { const q = COUNTED.has(p.slot) ? d.parts.get(p.slot) : undefined; return q ? [[p.shape, q]] : []; }), d.tall * 0.15);
  if (!at) {
    const all = join([...named.filter((p) => !/^(item|cape)/.test(p.slot)).map((p) => p.shape), ...nameless.values()]), doll = dollShape(d, [...d.parts.keys()])!, s = all.h / doll.h;
    at = { s, ox: all.cx - doll.cx * s, oy: all.y - doll.y * s };
  }
  const e = templateBox(d.t), box: Rect = { x: at.ox + e.x * at.s, y: at.oy + e.y * at.s, w: e.w * at.s, h: e.h * at.s };
  // 当てる時は粗い格子で比べるので、人形も小さくてよい（速さのため）
  const hits = guessSlots(source.layers, scaled(d.t, 0.6), new Set(named.map((p) => p.slot)), box, new Map(named.map((p) => [p.slot, p.layer])));
  return [...named, ...hits.flatMap((h): Part[] => { const s = nameless.get(h.index); return s && h.slot ? [{ slot: h.slot, shape: s, guessed: true }] : []; })];
}

/** 1 枚の絵が受け持てるスロットの組（短い順）。腕 1 枚・髪も描いてある頭のように、先の絵が無ければ、そこまで入っているかもしれない。 */
function spans(slot: string, have: ReadonlySet<string>): string[][] {
  const [, base, side] = /^(.*?)([LR?]?)$/.exec(slot)!, sides = side === '?' ? ['L', 'R'] : [side], out = [sides.map((s) => base + s)];
  const grow = (...more: string[]): boolean => { if (more.some((id) => have.has(id))) return false; out.push([...out[out.length - 1], ...more]); return true; };
  const chain: readonly string[] | undefined = side ? CHAINS.find((c) => (c as readonly string[]).includes(base)) : undefined;
  if (chain) for (const id of chain.slice(chain.indexOf(base) + 1)) if (!grow(...sides.map((s) => id + s))) break;
  if (slot === 'head') grow('hairFront', 'hairBack', 'hairSideL', 'hairSideR');
  if (slot === 'hips') for (const id of CHAINS[1]) if (!grow(id + 'L', id + 'R')) break;
  if (slot === 'body') { grow('hips'); if (!have.has('neck')) out.push(...out.map((ids) => [...ids, 'neck'])); }
  return out;
}

/** 顔の部品（eye = 両目・eyeL・eyeR・mouth）→ 頭の重心からどれだけ右にあるか（頭の幅で割った数）。向きの分からない読み方は空: 頭が無い・両目が頭の幅の 3/4 より離れている（名前の無い絵で、両腕を目に取り違えている）・形から当てた片目だけが、頭の真ん中（幅の 1/10 まで）に在る（右を向いた人の左目も、左を向いた人の右目も、そこに来る）。 */
type Face = ReadonlyMap<string, number>;
function faceOf(parts: readonly Part[]): Face {
  const get = (id: string): Shape | undefined => parts.find((p) => p.slot === id)?.shape, head = get('head'), pair = get('eye?'), out = new Map<string, number>();
  const put = (id: string, ...given: (Shape | undefined)[]): void => { const l = given.flatMap((s) => s ?? []); if (head && l.length === given.length) out.set(id, ((Math.min(...l.map((p) => p.x)) + Math.max(...l.map((p) => p.x + p.w))) / 2 - head.cx) / head.w); };
  if (pair) put('eye', pair); else { put('eye', get('eyeL'), get('eyeR')); put('eyeL', get('eyeL')); put('eyeR', get('eyeR')); }
  put('mouth', get('mouth'));
  const lone = out.size === 1 ? parts.find((p) => p.guessed && /^eye[LR]$/.test(p.slot)) : undefined;
  return Math.abs((out.get('eyeR') ?? 0) - (out.get('eyeL') ?? 0)) > 0.75 || (lone && Math.abs(out.get(lone.slot)!) < 0.1) ? new Map() : out;
}
/** 顔がどれだけそろって読めたか（0〜3）: 両目 2・片目 1、口 1。 */
const seen = (f: Face): number => (f.has('eye') ? 2 : f.has('eyeL') || f.has('eyeR') ? 1 : 0) + (f.has('mouth') ? 1 : 0);
/** 顔の向きの合い方（0.7〜1）。正面の素体は、横を向いた分だけ（わずかな向きは正面のうち）引く。斜めと横の素体（右を向く）は、人形より浅い分だけ引く。ただし両目が読めた絵は、人形の向きの 4 割まで右を向いていれば引かず、そこから正面までの間で少しずつ引く（人形より浅い斜めの絵も、斜めのうち。片目だけでは、左を向いた人の右目を取り違えていても、浅い斜めに見える）。手足の重なりだけでは、正面の SD の絵が斜めの SD に、左を向いた絵が右を向く素体に替わる。 */
function facing(face: Face, d: Doll): number {
  const q = d.face.get('eye') ?? d.face.get('eyeR') ?? d.face.get('eyeL'); // 人形の向き（正面 = 0）。横向きの人形は、目が 1 つ
  const off = (face.has('eye') ? ['eye', 'mouth'] : ['eyeL', 'eyeR', 'mouth']).flatMap((id) => { const a = face.get(id), b = id === 'eye' ? q : d.face.get(id); return a === undefined || b === undefined ? [] : [a - b]; });
  if (q === undefined || off.length === 0) return 1;
  const p = q + off.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)); // 絵の向き。目と口で違えば、この素体に近い方
  const miss = Math.abs(q) < 0.03 ? (Math.abs(p) - 0.06) * 4 : face.has('eye') ? (0.4 - p / q) * 0.75 : (Math.abs(q) - p * Math.sign(q)) * 4;
  return 1 - Math.min(0.3, Math.max(0, miss));
}
/** 体つき（人か獣人か）の合い方（0.4〜1）。獣人の素体は 4 頭身ほどなので、重なりだけでは 3.5〜5 頭身の人の絵が獣人に替わる。絵に在る目印（マズルとしっぽ。「耳」は人の耳にも付く名前なので軽い）の分だけ点を残す。人の素体は、マズルのある絵だけ引く（猫耳としっぽだけの子は人の体）。四足は、名前で絞ってあるので引かない。 */
function kin({ t }: Doll, have: ReadonlySet<string>): number {
  const has = (id: string): number => ([...have].some((slot) => slot.startsWith(id)) ? 1 : 0);
  if (t.family === 'quadruped') return 1;
  return isAnimal(t) ? [0.4, 0.7, 0.9][has('muzzle') + has('tail')] + has('animalEar') * 0.1 : has('muzzle') ? 0.6 : 1;
}

/** 点（0〜1。顔の向きを掛ける前）: 数えるスロットごとの「重なり ÷ 合わせた広さ」の平均に、体つきの合い方を掛ける。人形か絵の片方にしか無いスロットは 0 とみなす（1 つしか当たらない素体が高い点にならない）。 */
function scoreOf(given: readonly Part[], d: Doll): number {
  let parts = given;
  if (d.t.view === 'side') {
    // 横向きは手前と奥が重なって見え、左右を描いた人しだいで取り違えるので、両側をまとめて比べる
    const both = new Map<string, Shape[]>();
    for (const p of given) { const id = p.slot.slice(0, -1), key = LIMBS.includes(id) ? id + '?' : p.slot; both.set(key, [...both.get(key) ?? [], p.shape]); }
    parts = [...both].map(([slot, list]) => ({ slot, shape: join(list) }));
  }
  const have = new Set(parts.flatMap(({ slot }) => (slot.endsWith('?') ? [slot.slice(0, -1) + 'L', slot.slice(0, -1) + 'R'] : [slot])));
  const rows = parts.filter((p) => COUNTED.has(p.slot.replace('?', 'L'))).flatMap(({ slot, shape }) => {
    const list = spans(slot, have).flatMap((ids) => { const doll = dollShape(d, ids); return doll ? [{ doll, ids: ids.filter((id) => COUNTED.has(id) && d.parts.has(id)) }] : []; });
    return list.length > 0 ? [{ slot, shape, list }] : [];
  });
  if (rows.length === 0) return 0;

  // 1 枚の腕が付け根だけか、手まで入っているかは、置いてみないと分からない。いちばん短い形と長い形の両方から始めて、よく重なる形で置き直す
  let sum = 0;
  for (const start of rows.some((r) => r.list.length > 1) ? [0, -1] : [0]) {
    let pick = rows.map((r) => r.list.at(start)!);
    for (let n = 0; n < 3; n++) {
      const pairs = rows.map((r, i): Pair => [r.shape, pick[i].doll]), at = settle(pairs, d.tall * 0.1) ?? byBounds(pairs);
      const best = rows.map((r) => r.list.map((c) => ({ c, v: overlap(r.shape, c.doll, at, r.slot === 'mouth') })).reduce((a, b) => (b.v > a.v ? b : a))); // 口は細い線が多いので、外接で比べる
      const per = new Map<string, number>();
      for (const { c, v } of best) for (const id of c.ids) per.set(id, Math.max(per.get(id) ?? 0, v));
      sum = Math.max(sum, [...per.values()].reduce((a, b) => a + b, 0));
      if (best.every((e, i) => e.c === pick[i])) break;
      pick = best.map((e) => e.c);
    }
  }
  const count = [...COUNTED].filter((id) => d.parts.has(id) || have.has(id)).length;
  return (sum / count) * kin(d, have);
}

// ---- 比べる相手 ----------------------------------------------------------------------------------

/** 名前から、比べる素体を絞る。四足だけの名前（前足・後ろ足・しっぽ・マズル）が 2 種類以上ある時だけ四足を入れ、その中に脚が在って人の腕の名前が無ければ、人型を外す。 */
function rivals(source: RigSource, templates: readonly RigTemplate[]): RigTemplate[] {
  const quad = new Set<string>();
  let arm = false;
  for (const l of source.layers) for (const name of isIgnoredLayer(l) ? [] : [l.name, ...l.path]) {
    const slot = matchSlotName(name, 'front')?.slot, kind = slot ? slotKind(slot) : '', text = name.normalize('NFKC').toLowerCase();
    if (/^tail/.test(kind)) quad.add('tail');
    else if (kind === 'muzzle' || kind === 'jaw') quad.add('muzzle');
    // 腕か手の字が在れば、スロットに読めない書き方（「前の腕」「前手」「front arm」「FrontArm」）でも人の腕（「手前」は手ではない）。前足は腕・後ろ足は脚のスロットに読むので、字で見分ける（「腕（手前）」の「前」・「forearm」は前足ではない）
    else if (/腕|手(?!前)|(arm|hand)s?(?![a-z])/.test(text)) arm = true;
    else if (/^(arm|hand)/.test(kind)) { if (isForeName(name)) quad.add('front'); else arm = true; }
    else if (/^(leg|foot)/.test(kind) && isHindName(name)) quad.add('hind');
  }
  const four = quad.size >= 2, two = !(four && !arm && (quad.has('front') || quad.has('hind')));
  return templates.filter((t) => (t.family === 'quadruped' ? four : two));
}

/** 素体を 1 つ比べるたびに手放す（worker が、間で中止を受けるため）。最後に、点の高い順の一覧を返す（同じ点は、渡した並びの順）。 */
function* rankSteps(source: RigSource, templates: readonly RigTemplate[], o: BuildOptions): Generator<{ done: number; total: number }, TemplateRank[]> {
  const list = rivals(source, templates), rows: { id: string; fit: number; d: Doll | null; face: Face }[] = [];
  if (list.length === 0) return [];
  const small = shrink(source), views = new Map<RigView, RigSource>(), shapes = new WeakMap<RGBAImage, { s: Shape | null }>();
  const shape = (l: RigSourceLayer): Shape | null => { let e = shapes.get(l.image); if (!e) { e = { s: imageShape(l.image, l.x, l.y) }; shapes.set(l.image, e); } return e.s; };
  for (const t of list) {
    yield { done: rows.length, total: list.length };
    let s = views.get(t.view); // See-through の PSD の組み替えは、向きだけで決まる
    if (!s) { s = arranged(small, t).source; views.set(t.view, s); }
    const d = dollOf(t), parts = d ? readParts(s, d, o.guess === true, shape) : [];
    rows.push({ id: t.id, fit: d ? scoreOf(parts, d) : 0, d, face: faceOf(parts) });
  }
  // 絵の向きは 1 つなので、顔がいちばんよく読めた所の物を全部の素体に使う（名前の無い絵は、合わない素体では目や口を取り違える）
  const { face } = rows.reduce((a, b) => (seen(b.face) > seen(a.face) || (seen(b.face) === seen(a.face) && b.fit > a.fit) ? b : a));
  return rows.map(({ id, fit, d }): TemplateRank => ({ id, score: Math.round((d ? fit * facing(face, d) : 0) * 1e4) / 1e4 })).sort((a, b) => b.score - a.score);
}

/** 絵が、それぞれの素体にどれだけ合うか（点の高い順・同じ点は渡した並びの順）。四足は、四足の名前が在る絵だけ比べる。名前に意味の無い絵は、o.guess の時だけ形から当てて使う。 */
export function rankTemplates(source: RigSource, templates: readonly RigTemplate[], o: BuildOptions): TemplateRank[] {
  const steps = rankSteps(source, templates, o);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/** 使う素体の id: いちばん高い点の物（同じ点は並びの早い方）。0.3 に満たない・今の素体との差が 0.05 に満たない時は、currentId のまま。比べていない素体は 0 点とみなす。 */
export function chooseTemplate(ranks: readonly TemplateRank[], currentId: string): string {
  const at = (v: number): number => Math.round(v * 1e4); // 引き算の端数で境目がゆれないように、1 万分の 1 で比べる
  const best = ranks.reduce<TemplateRank | null>((b, r) => (b && at(b.score) >= at(r.score) ? b : r), null), now = ranks.find((r) => r.id === currentId)?.score ?? 0;
  return best && at(best.score) >= at(ENOUGH) && at(best.score) - at(now) >= at(CLEAR) ? best.id : currentId;
}

/** 組み立てに使う素体を決める（worker の build が pick を受けた時）。rest = 素体を 1 つ比べる前に呼ぶ（進みを出し、中止を見る）。notes = 素体を替えた時の知らせ。 */
export async function pickTemplate(source: RigSource, current: RigTemplate, pick: TemplatePick, o: BuildOptions, rest: (done: number, total: number) => Promise<void>): Promise<{ template: RigTemplate; ranks: TemplateRank[]; notes: string[] }> {
  // 今の素体が一覧に無くても、比べてから替える
  const given = Array.isArray(pick.templates) ? pick.templates : [], list = given.some((t) => t.id === current.id) ? given : [...given, current];
  const steps = rankSteps(source, list, o);
  for (;;) {
    const r = steps.next();
    if (!r.done) { await rest(r.value.done, r.value.total); continue; }
    const id = pick.mode === 'auto' ? chooseTemplate(r.value, current.id) : current.id, to = id === current.id ? undefined : list.find((t) => t.id === id);
    return { template: to ?? current, ranks: r.value, notes: to ? [`素体は、絵の形から「${to.name}」にしました`] : [] };
  }
}
