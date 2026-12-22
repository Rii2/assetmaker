// 変形の網: 絵の不透明な所を覆う升目を作り、三角形に分ける。輪郭は絵の α がそのまま持つので、網は輪郭に沿わせない（1 画素外まで覆う）。
// DOM を使わない。契約は docs/assetmaker/p11-contract.md §2。
import type { RGBAImage } from '../../core/types.ts';
import type { RestMesh } from '../types.ts';

/** 1 枚の絵の頂点の上限（升目を粗くして収める）。 */
export const MESH_MAX_VERTS = 4000;
export const MESH_MIN_CELL = 2;
const EXT = 16;

/** 升目の大きさ（画素）を決める。want = 曲がる幅から決めた細かさ。 */
export function cellFor(img: { width: number; height: number }, want: number): number {
  const area = (img.width + 2) * (img.height + 2);
  // 頂点は (幅 / g + 1) × (高さ / g + 1)。余りの列と行の分を見込んで 0.85 を掛ける
  const cap = Math.sqrt(area / (MESH_MAX_VERTS * 0.85));
  const g = Number.isFinite(want) ? want : 16;
  return Math.max(MESH_MIN_CELL, Math.min(32, Math.max(img.width, img.height) / 2 + 1, g), cap);
}

/**
 * 升目の網を作る。(ax, ay) = 絵の左上（キャンバス座標）・cell = 升の大きさ。
 * order = 描く順の値（小さいほど先 = 奥）。折れて重なったとき、先の方が手前に出る。
 * 不透明な画素が無ければ null。
 */
export function buildMesh(img: RGBAImage, ax: number, ay: number, cell: number, order: (x: number, y: number) => number): RestMesh | null {
  const { width: w, height: h, data } = img;
  if (w <= 0 || h <= 0) return null;
  const cols = Math.max(1, Math.ceil((w + 2) / cell));
  const rows = Math.max(1, Math.ceil((h + 2) / cell));
  if ((cols + 1) * (rows + 1) > 65535) return buildMesh(img, ax, ay, cell * 1.5, order);
  const n = cols * rows;
  const touch = new Uint8Array(n);      // バイリニアで色が出る升
  const count = new Uint32Array(n);     // 不透明な画素の数
  // 升ごとの端の画素: 上 [x, y]・下・左・右と、斜めの 4 つ（x + y の最小・最大、x − y の最小・最大）
  const ext = new Int32Array(n * EXT);
  const cx = new Int32Array(w); const cx0 = new Int32Array(w); const cx1 = new Int32Array(w);
  const colOf = (v: number): number => Math.min(cols - 1, Math.max(0, Math.floor(v / cell)));
  const rowOf = (v: number): number => Math.min(rows - 1, Math.max(0, Math.floor(v / cell)));
  // 画素 x の中心は、網の原点（絵の左上の 1 画素外）から x + 1.5。色はその ±1 画素に出る
  for (let x = 0; x < w; x++) { cx[x] = colOf(x + 1.5); cx0[x] = colOf(x + 0.5); cx1[x] = colOf(x + 2.5 - 1e-6); }
  let any = false;
  for (let y = 0; y < h; y++) {
    const r = rowOf(y + 1.5); const r0 = rowOf(y + 0.5); const r1 = rowOf(y + 2.5 - 1e-6);
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] === 0) continue;
      any = true;
      touch[r0 * cols + cx0[x]] = 1; touch[r0 * cols + cx1[x]] = 1;
      touch[r1 * cols + cx0[x]] = 1; touch[r1 * cols + cx1[x]] = 1;
      const k = r * cols + cx[x];
      const o = k * EXT;
      if (count[k]++ === 0) {
        for (let e = 0; e < EXT; e += 2) { ext[o + e] = x; ext[o + e + 1] = y; }
      } else {
        ext[o + 2] = x; ext[o + 3] = y; // 行は上から来るので、上端は最初の画素・下端は最後の画素
        if (x < ext[o + 4]) { ext[o + 4] = x; ext[o + 5] = y; }
        if (x > ext[o + 6]) { ext[o + 6] = x; ext[o + 7] = y; }
        if (x + y < ext[o + 8] + ext[o + 9]) { ext[o + 8] = x; ext[o + 9] = y; }
        if (x + y > ext[o + 10] + ext[o + 11]) { ext[o + 10] = x; ext[o + 11] = y; }
        if (x - y < ext[o + 12] - ext[o + 13]) { ext[o + 12] = x; ext[o + 13] = y; }
        if (x - y > ext[o + 14] - ext[o + 15]) { ext[o + 14] = x; ext[o + 15] = y; }
      }
    }
  }
  if (!any) return null;

  const vid = new Int32Array((cols + 1) * (rows + 1)).fill(-1);
  const pts: number[] = [];
  const ox = ax - 1; const oy = ay - 1;
  const vert = (i: number, j: number): number => {
    const k = j * (cols + 1) + i;
    if (vid[k] < 0) { vid[k] = pts.length / 2; pts.push(ox + i * cell, oy + j * cell); }
    return vid[k];
  };
  const cells: { k: number; o: number }[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const k = j * cols + i;
    if (touch[k] || count[k]) cells.push({ k, o: order(ox + (i + 0.5) * cell, oy + (j + 0.5) * cell) });
  }
  cells.sort((a, b) => a.o - b.o || a.k - b.k);
  const tris = new Uint16Array(cells.length * 6);
  const pTri: number[] = [];
  const pW: number[] = [];
  let q = 0;
  const full = (i: number, j: number): boolean => {
    if (i < 0 || j < 0 || i >= cols || j >= rows) return false;
    const nx = Math.min(w, Math.ceil((i + 1) * cell - 1.5)) - Math.max(0, Math.ceil(i * cell - 1.5));
    const ny = Math.min(h, Math.ceil((j + 1) * cell - 1.5)) - Math.max(0, Math.ceil(j * cell - 1.5));
    // 絵の端に掛かる升は、画素が全部あっても輪郭
    if (i * cell < 1 || j * cell < 1 || (i + 1) * cell > w + 1 || (j + 1) * cell > h + 1) return false;
    return count[j * cols + i] >= nx * ny;
  };
  for (const { k } of cells) {
    const i = k % cols; const j = (k - i) / cols;
    const a = vert(i, j); const b = vert(i + 1, j); const c = vert(i, j + 1); const d = vert(i + 1, j + 1);
    // 対角線は 1 升おきに向きを変える（向きの癖を出さない）
    const flip = ((i + j) & 1) === 1;
    if (!flip) { tris[q++] = a; tris[q++] = b; tris[q++] = d; tris[q++] = a; tris[q++] = d; tris[q++] = c; }
    else { tris[q++] = a; tris[q++] = b; tris[q++] = c; tris[q++] = b; tris[q++] = d; tris[q++] = c; }
    if (!count[k] || (full(i, j) && full(i - 1, j) && full(i + 1, j) && full(i, j - 1) && full(i, j + 1))) continue;
    const e = k * EXT;
    const add = (px: number, py: number): void => {
      // 升の中の位置（0..1）→ 三角形の混ぜ具合。画素の角は升の外へ 0.5 画素まで出ることがある（そのまま外へ延ばす）
      const u = (px + 1 - i * cell) / cell; const v = (py + 1 - j * cell) / cell;
      if (!flip) {
        if (u >= v) { pTri.push(a, b, d); pW.push(1 - u, u - v, v); } else { pTri.push(a, d, c); pW.push(1 - v, u, v - u); }
      } else if (u + v <= 1) { pTri.push(a, b, c); pW.push(1 - u - v, u, v); } else { pTri.push(b, d, c); pW.push(1 - v, u + v - 1, 1 - u); }
    };
    add(ext[e], ext[e + 1]); add(ext[e] + 1, ext[e + 1]);
    add(ext[e + 2], ext[e + 3] + 1); add(ext[e + 2] + 1, ext[e + 3] + 1);
    add(ext[e + 4], ext[e + 5]); add(ext[e + 4], ext[e + 5] + 1);
    add(ext[e + 6] + 1, ext[e + 7]); add(ext[e + 6] + 1, ext[e + 7] + 1);
    add(ext[e + 8], ext[e + 9]); add(ext[e + 10] + 1, ext[e + 11] + 1); add(ext[e + 12], ext[e + 13] + 1); add(ext[e + 14] + 1, ext[e + 15]);
  }
  return { rest: Float32Array.from(pts), tris, probeTri: Uint16Array.from(pTri), probeW: Float32Array.from(pW) };
}

/** 動かした後の、不透明な所の外接 [x0, y0, x1, y1]。無ければ null。 */
export function meshBounds(m: { grid: RestMesh; xy: Float32Array }): [number, number, number, number] | null {
  const { probeTri: t, probeW: w } = m.grid;
  const xy = m.xy;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 2; const b = t[i + 1] * 2; const c = t[i + 2] * 2;
    const x = xy[a] * w[i] + xy[b] * w[i + 1] + xy[c] * w[i + 2];
    const y = xy[a + 1] * w[i] + xy[b + 1] * w[i + 1] + xy[c + 1] * w[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

/** 動かした後の点 (x, y) が、基準の姿勢のどこか（手前の三角形から探す）。網の外なら null。 */
export function meshRestPoint(m: { grid: RestMesh; xy: Float32Array }, x: number, y: number): { x: number; y: number } | null {
  const { tris, rest } = m.grid;
  const xy = m.xy;
  for (let i = tris.length - 3; i >= 0; i -= 3) {
    const a = tris[i] * 2; const b = tris[i + 1] * 2; const c = tris[i + 2] * 2;
    const ax = xy[a]; const ay = xy[a + 1];
    const e1x = xy[b] - ax; const e1y = xy[b + 1] - ay; const e2x = xy[c] - ax; const e2y = xy[c + 1] - ay;
    const det = e1x * e2y - e1y * e2x;
    if (Math.abs(det) < 1e-9) continue;
    const u = ((x - ax) * e2y - (y - ay) * e2x) / det;
    const v = (e1x * (y - ay) - e1y * (x - ax)) / det;
    if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
    return { x: rest[a] + (rest[b] - rest[a]) * u + (rest[c] - rest[a]) * v, y: rest[a + 1] + (rest[b + 1] - rest[a + 1]) * u + (rest[c + 1] - rest[a + 1]) * v };
  }
  return null;
}
