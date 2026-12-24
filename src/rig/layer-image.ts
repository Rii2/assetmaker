// 切り詰めた絵の小さな道具（外接・切り出し・拡大縮小）。外の部品を使わないので、どこからでも読める（source.ts が同じ名前で出し直す）。
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { RIG_MAX_SIDE } from './types.ts';
import type { Rect } from './types.ts';

/** α > 0 の画素の外接（画像の中の座標）。無ければ null。 */
export function alphaBox(img: RGBAImage): Rect | null {
  const { data, width: w, height: h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (data[row + x * 4 + 3] > 0) { first = x; break; }
    if (first < 0) continue;
    for (let x = w - 1; x >= first; x--) if (data[row + x * 4 + 3] > 0) { last = x; break; }
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** 範囲 r（画像の中の座標）を切り出す。はみ出した所は透明。 */
export function cropImage(img: RGBAImage, r: Rect): RGBAImage {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  const sx0 = Math.max(0, r.x), sx1 = Math.min(img.width, r.x + r.w);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= img.height || sx1 <= sx0) continue;
    const from = (sy * img.width + sx0) * 4;
    out.set(img.data.subarray(from, from + (sx1 - sx0) * 4), (y * r.w + (sx0 - r.x)) * 4);
  }
  return { data: out, width: r.w, height: r.h };
}

/** 透明な縁を切り詰める。全部透明なら null。位置（x, y）も直す。切り詰める所が無ければ同じ画像を返す。 */
export function trimImage(img: RGBAImage, x: number, y: number): { image: RGBAImage; x: number; y: number } | null {
  const b = alphaBox(img);
  if (!b) return null;
  if (b.x === 0 && b.y === 0 && b.w === img.width && b.h === img.height) return { image: img, x, y };
  return { image: cropImage(img, b), x: x + b.x, y: y + b.y };
}

/** 倍率 f で拡大・縮小（位置も）。 */
export function scaleLayerImage(img: RGBAImage, x: number, y: number, f: number): { image: RGBAImage; x: number; y: number } {
  if (f === 1) return { image: img, x, y };
  const w = Math.max(1, Math.round(img.width * f));
  const h = Math.max(1, Math.round(img.height * f));
  return { image: resize(img, w, h), x: Math.round(x * f), y: Math.round(y * f) };
}

/**
 * 絵が maxSide より大きい（キャンバスの外へ大きくはみ出した背景など）とき、キャンバスを真ん中に置いた maxSide 角の窓で切る。
 * キャンバス（長辺 maxSide まで）に見える所は必ず残る。大きいまま持つと、保存した .amchar を開けない（1 枚は長辺 4096 まで）。
 * 収まっていれば同じ画像を返す。切った後に絵が残らなければ null。
 */
export function cropOversize(img: RGBAImage, x: number, y: number, width: number, height: number, maxSide: number = RIG_MAX_SIDE): { image: RGBAImage; x: number; y: number } | null {
  if (img.width <= maxSide && img.height <= maxSide) return { image: img, x, y };
  /** 窓の始まり（絵の中の座標）。絵の端より外へは出さない（残せる絵を減らさない）。 */
  const start = (pos: number, size: number, canvas: number): number => (size <= maxSide ? 0
    : Math.min(size - maxSide, Math.max(0, Math.round((canvas - maxSide) / 2) - pos)));
  const sx = start(x, img.width, width), sy = start(y, img.height, height);
  return trimImage(cropImage(img, { x: sx, y: sy, w: Math.min(img.width, maxSide), h: Math.min(img.height, maxSide) }), x + sx, y + sy);
}

// ---- PSD を読む時の画素の道具（pro-contract.md §6.1）。どれも絵をその場で書き換えるので、読んだばかりの自分の絵にだけ使う。

/** つながった塊（8 近傍・α > 0）の大きさと外接（絵の中の座標。x1・y1 は 1 つ外）。 */
export interface Blob { area: number; x0: number; y0: number; x1: number; y1: number }
interface BlobRuns { blobs: Blob[]; /** 横に並んだ画素（行・始まり・終わりの 1 つ外・塊の番号）。 */ y: number[]; from: number[]; to: number[]; of: number[] }
/** これより細切れの絵（ざらついた模様など）は、塊に分けずにあきらめる（メモリを守る）。 */
const MAX_RUNS = 2_000_000;

/** 絵を塊に分ける。細切れすぎる絵は null。 */
function blobRuns(img: RGBAImage): BlobRuns | null {
  const { data, width: w, height: h } = img;
  const y: number[] = [], from: number[] = [], to: number[] = [], up: number[] = [];
  const find = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  let p0 = 0, p1 = 0; // 1 つ上の行の並び
  for (let j = 0; j < h; j++) {
    const start = y.length;
    for (let i = 0, k = j * w * 4 + 3, end = k + w * 4; k < end;) {
      if (data[k] === 0) { k += 4; i++; continue; }
      const s = i;
      while (k < end && data[k] !== 0) { k += 4; i++; }
      y.push(j); from.push(s); to.push(i); up.push(up.length);
    }
    if (y.length > MAX_RUNS) return null;
    for (let k = start, q = p0; k < y.length; k++) {
      while (q < p1 && to[q] < from[k]) q++;
      for (let r = q; r < p1 && from[r] <= to[k]; r++) { const a = find(k), b = find(r); if (a !== b) up[Math.max(a, b)] = Math.min(a, b); }
    }
    p0 = start; p1 = y.length;
  }
  const index = new Map<number, number>();
  const blobs: Blob[] = [];
  const of: number[] = new Array<number>(y.length);
  for (let k = 0; k < y.length; k++) {
    const root = find(k);
    let n = index.get(root);
    if (n === undefined) { n = blobs.length; index.set(root, n); blobs.push({ area: 0, x0: w, y0: h, x1: 0, y1: 0 }); }
    of[k] = n;
    const b = blobs[n];
    b.area += to[k] - from[k];
    b.x0 = Math.min(b.x0, from[k]); b.x1 = Math.max(b.x1, to[k]);
    b.y0 = Math.min(b.y0, y[k]); b.y1 = Math.max(b.y1, y[k] + 1);
  }
  return { blobs, y, from, to, of };
}

/** 絵の塊の一覧（大きい順）。細切れすぎる絵は 1 つの塊とみなす。 */
export function blobsOf(img: RGBAImage): Blob[] {
  const r = blobRuns(img);
  if (r) return r.blobs.sort((a, b) => b.area - a.area);
  return [{ area: img.width * img.height, x0: 0, y0: 0, x1: img.width, y1: img.height }];
}

/** 2 つの塊の外接の間の長さ（重なっていれば 0）。 */
const blobGap = (a: Blob, b: Blob): number => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));

/**
 * 塊 b から d 以内に、main のどれか（b 自身を除く）が在るかを調べる関数。外接を粗い升 cell に入れておき、近くの升だけを見る
 * （ざらついた絵では塊が 10 万個を超え、総当たりでは 1 枚に 1 分かかる）。
 */
function finder(main: readonly Blob[], cell: number): (b: Blob, d: number) => boolean {
  const grid = new Map<number, Blob[]>();
  const walk = (b: Blob, d: number, f: (key: number) => boolean): boolean => {
    for (let j = Math.floor((b.y0 - d) / cell), j1 = Math.floor((b.y1 + d) / cell); j <= j1; j++) for (let i = Math.floor((b.x0 - d) / cell), i1 = Math.floor((b.x1 + d) / cell); i <= i1; i++) if (f(j * 65536 + i)) return true;
    return false;
  };
  for (const m of main) walk(m, 0, (k) => { const list = grid.get(k); if (list) list.push(m); else grid.set(k, [m]); return false; });
  return (b, d) => walk(b, d, (k) => grid.get(k)?.some((m) => m !== b && blobGap(m, b) <= d) === true);
}

/**
 * はぐれ点を消す（絵を書き換える）。消した塊の数を返す。いちばん大きな塊は消さない。(x, y) = 絵の左上・(W, H) = キャンバス。
 * - 小さな点: いちばん大きな塊の面積の 0.05% より小さく、小さな点でない塊から画面の長辺の 6% より離れている。近くの点（ほくろ・飛沫）は残す。
 * - 画面の縁に張り付いた細い線: 厚さ 2 画素まで（大きなキャンバスでは長辺の 0.1% まで）。小さな点より大きい塊は、長さが厚さの 10 倍以上の物だけ
 *   （小さなドット絵の、画面の下の端に立つ靴の片方などを消さない）。
 * - 離れた所の細い線: 厚さが長辺の 0.1% まで・長さが厚さの 20 倍以上・いちばん大きな塊の面積の 1% より小さく、長辺の 2% より離れている
 *   （切り抜きで残った、足もとの地面の線など。残すと、絵の下の端を足もとと間違える）。
 */
export function removeStray(img: RGBAImage, x: number, y: number, W: number, H: number): number {
  const r = blobRuns(img);
  if (!r || r.blobs.length < 2) return 0;
  const long = Math.max(W, H), thin = long / 1000;
  let top = 0;
  r.blobs.forEach((b, i) => { if (b.area > r.blobs[top].area) top = i; });
  const max = r.blobs[top].area;
  const main = r.blobs.filter((b) => b.area >= max * 0.0005);
  const near = finder(main, Math.max(1, long * 0.06, img.width / 64, img.height / 64));
  const drop = r.blobs.map((b, i) => {
    if (i === top) return false;
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0, edge = Math.max(2, thin), t = Math.min(bw, bh), size = Math.max(bw, bh), speck = b.area < max * 0.0005;
    if ((speck || size >= t * 10) && ((bh <= edge && (y + b.y0 <= 0 || y + b.y1 >= H)) || (bw <= edge && (x + b.x0 <= 0 || x + b.x1 >= W)))) return true;
    if (speck) return !near(b, long * 0.06);
    return t <= thin && size >= t * 20 && b.area < max * 0.01 && !near(b, long * 0.02);
  });
  const n = drop.filter(Boolean).length;
  if (n > 0) for (let k = 0; k < r.y.length; k++) if (drop[r.of[k]]) img.data.fill(0, (r.y[k] * img.width + r.from[k]) * 4, (r.y[k] * img.width + r.to[k]) * 4);
  return n;
}

/** キャンバスに置いた 1 画素 1 バイトの面（マスク・クリッピングの土台の α）。外は def。 */
export interface AlphaPlane { data: Uint8Array; width: number; height: number; x: number; y: number; def: number }

/** 絵の α を面にする（外は 0）。 */
export function planeOf(img: RGBAImage, x: number, y: number): AlphaPlane {
  const data = new Uint8Array(img.width * img.height);
  for (let i = 0; i < data.length; i++) data[i] = img.data[i * 4 + 3];
  return { data, width: img.width, height: img.height, x, y, def: 0 };
}

/** 面を α に掛ける（絵を書き換える）。変わった画素があれば true。(x, y) = 絵の左上。 */
export function applyPlane(img: RGBAImage, x: number, y: number, m: AlphaPlane): boolean {
  const { data, width: w, height: h } = img;
  let hit = false;
  for (let j = 0; j < h; j++) {
    const my = y + j - m.y, inside = my >= 0 && my < m.height;
    for (let i = 0, k = j * w * 4 + 3; i < w; i++, k += 4) {
      const a = data[k];
      if (a === 0) continue;
      const mx = x + i - m.x;
      const v = inside && mx >= 0 && mx < m.width ? m.data[my * m.width + mx] : m.def;
      if (v === 255) continue;
      data[k] = Math.round((a * v) / 255);
      hit = true;
    }
  }
  return hit;
}
