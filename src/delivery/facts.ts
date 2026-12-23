// 絵 1 枚から読み取る事実（画素・レイヤー）。合否は judge.ts が決める。DOM なし。docs/assetmaker/delivery-contract.md §4。
import type { RGBAImage } from '../core/types.ts';
import type { FileInfo } from './file-info.ts';

export interface Margins { left: number; right: number; top: number; bottom: number }
export interface PixelFacts {
  /** 調べた絵の大きさ（ファイルの大きさと同じ）。 */
  width: number; height: number;
  /** 中身の外接から端まで。透けているか、四隅が同じ色のときだけ。中身が無ければ null。 */
  margins: Margins | null;
  /** 余白を何で測ったか。 */
  by: 'alpha' | 'color' | null;
  /** 全部透けている画素の割合。 */
  clear: number;
  /** 本体から離れた、とても小さな点の数と、最初の点の場所。 */
  specks: { count: number; x: number; y: number };
}
export interface LayerFact { name: string; path: string; hidden: boolean; empty: boolean }
export interface Facts {
  /** 一覧に出す名前（フォルダつき）。 */
  name: string;
  bytes: number;
  info: FileInfo | null;
  pix: PixelFacts | null;
  /** PSD だけ。 */
  layers: LayerFact[] | null;
  /** 読めなかった理由・画素を見られなかった理由。 */
  error?: string;
}

/** これより薄い所は、見えていないものとして扱う。 */
export const SEEN = 8;
/** 点と見なす大きさ: 24 画素まで、かつ、いちばん大きいかたまりの 1/500 まで。 */
const SPECK_MAX = 24;

export interface Blob4 { size: number; x0: number; y0: number; x1: number; y1: number; root: number }
/** 見えている画素のかたまり（8 方向のつながり）。横の並びごとにまとめて数える。 */
export function blobsOf(seen: (i: number) => boolean, w: number, h: number): { blobs: Map<number, Blob4>; runs: { y: number; a: number; b: number; id: number }[]; find(i: number): number } {
  const parent: number[] = []; const runs: { y: number; a: number; b: number; id: number }[] = [];
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  let prev: number[] = [];
  for (let y = 0; y < h; y++) {
    const cur: number[] = []; let k = 0;
    for (let x = 0; x < w;) {
      if (!seen(y * w + x)) { x++; continue; }
      const a = x; while (x < w && seen(y * w + x)) x++;
      const id = parent.length; parent.push(id); runs.push({ y, a, b: x, id }); cur.push(runs.length - 1);
      while (k < prev.length && runs[prev[k]].b < a) k++;
      for (let j = k; j < prev.length && runs[prev[j]].a <= x; j++) { const p = find(runs[prev[j]].id); const q = find(id); if (p !== q) parent[q] = p; }
    }
    prev = cur;
  }
  const blobs = new Map<number, Blob4>();
  for (const r of runs) {
    const root = find(r.id); const b = blobs.get(root);
    if (!b) blobs.set(root, { size: r.b - r.a, x0: r.a, y0: r.y, x1: r.b, y1: r.y + 1, root });
    else { b.size += r.b - r.a; b.x0 = Math.min(b.x0, r.a); b.x1 = Math.max(b.x1, r.b); b.y1 = r.y + 1; }
  }
  return { blobs, runs, find };
}
const isSpeck = (b: Blob4, big: number): boolean => b.size <= SPECK_MAX && b.size * 500 <= big;

/** 余白を測る基準（透明か、四隅の色）。どちらでも測れなければ null。 */
function seenOf(img: RGBAImage): { seen: (i: number) => boolean; by: 'alpha' | 'color'; clear: number } | { seen: null; by: null; clear: number } {
  const { data: d, width: w, height: h } = img; let clear = 0; let soft = false;
  for (let i = 3; i < d.length; i += 4) { if (d[i] === 0) clear++; if (d[i] < 250) soft = true; }
  const share = clear / Math.max(1, w * h);
  if (soft && clear > 0) return { seen: (i) => d[i * 4 + 3] >= SEEN, by: 'alpha', clear: share };
  const c = [0, w - 1, (h - 1) * w, h * w - 1].map((i) => i * 4); const [r, g, b] = [d[0], d[1], d[2]];
  const near = (o: number): boolean => Math.abs(d[o] - r) <= 10 && Math.abs(d[o + 1] - g) <= 10 && Math.abs(d[o + 2] - b) <= 10;
  if (!c.every(near)) return { seen: null, by: null, clear: share };
  return { seen: (i) => !near(i * 4), by: 'color', clear: share };
}

export function pixelFacts(img: RGBAImage): PixelFacts {
  const { width: w, height: h } = img; const s = seenOf(img); const none = { count: 0, x: 0, y: 0 };
  if (!s.seen) return { width: w, height: h, margins: null, by: null, clear: s.clear, specks: none };
  const { blobs } = blobsOf(s.seen, w, h); let big = 0; for (const b of blobs.values()) big = Math.max(big, b.size);
  let x0 = w, y0 = h, x1 = 0, y1 = 0; const specks = { ...none };
  for (const b of blobs.values()) {
    if (isSpeck(b, big)) { if (specks.count === 0) { specks.x = b.x0; specks.y = b.y0; } specks.count++; continue; } // 点は、余白を測るときは無いものとする
    x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
  }
  return { width: w, height: h, margins: x1 > x0 ? { left: x0, right: w - x1, top: y0, bottom: h - y1 } : null, by: s.by, clear: s.clear, specks: s.by === 'alpha' ? specks : none };
}

/** はぐれた点を消した写し（透けた絵だけ）。 */
export function withoutSpecks(img: RGBAImage): RGBAImage {
  const { width: w, height: h } = img; const s = seenOf(img);
  if (s.by !== 'alpha') return img;
  const data = new Uint8ClampedArray(img.data); const { blobs, runs, find } = blobsOf(s.seen, w, h);
  let big = 0; for (const b of blobs.values()) big = Math.max(big, b.size);
  const bad = new Set([...blobs.values()].filter((b) => isSpeck(b, big)).map((b) => b.root));
  if (!bad.size) return img;
  // 点のまわりの薄いにじみ（SEEN より薄い画素）も、2 画素の内だけ消す
  for (const r of runs) if (bad.has(find(r.id))) for (let y = Math.max(0, r.y - 2); y <= Math.min(h - 1, r.y + 2); y++) for (let x = Math.max(0, r.a - 2); x < Math.min(w, r.b + 2); x++) {
    const o = (y * w + x) * 4; if (y === r.y && x >= r.a && x < r.b ? true : data[o + 3] < SEEN) data.fill(0, o, o + 4);
  }
  return { data, width: w, height: h };
}

const DEFAULT_NAME = /^(レイヤー|グループ|layer|group|背景|background|新規レイヤー|shape|シェイプ|curve|トーンカーブ)\s*\d*(\s*(のコピー|copy)\s*\d*)?$/i;
/** 描くソフトが付けたままの名前（「レイヤー 12」「Layer 3 copy」「レイヤー 1 のコピー」）。「背景」は番号も「のコピー」も無ければ、名前として認める。 */
export const isDefaultLayerName = (n: string): boolean => { const t = n.normalize('NFKC').trim(); return t === '' || (DEFAULT_NAME.test(t) && !/^(背景|background)$/i.test(t)); };
