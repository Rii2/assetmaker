// 網で変形した絵のソフトウェア描画（書き出し用）。三角形ごとに元の絵をバイリニアで引く。乗算済み・0..1 の acc へ重ねる。
// 隣り合う三角形の境目は「上と左の辺だけ入る」決まりで、どの点もちょうど 1 回だけ塗る（すき間も二重も出ない）。
import type { DrawItem, Rect } from '../types.ts';

export interface MeshTarget { acc: Float32Array; W: number; H: number; region: Rect; sx: number; sy: number; flip: boolean }

const BAND = 96; // 1 度に塗る行数（出力の画素）

export function rasterMesh(it: DrawItem, o: MeshTarget): void {
  const mesh = it.mesh;
  if (!mesh || it.alpha <= 0) return;
  const { acc, W, H, region, sx, sy, flip } = o;
  const { image, x: ax, y: ay } = it.attachment;
  const iw = image.width; const ih = image.height; const data = image.data;
  const { rest, tris } = mesh.grid; const xy = mesh.xy;
  const nv = rest.length / 2;
  // 出力の座標へ
  const px = new Float64Array(nv); const py = new Float64Array(nv);
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (let i = 0; i < nv; i++) {
    let x = (xy[i * 2] - region.x) * sx;
    const y = (xy[i * 2 + 1] - region.y) * sy;
    if (flip) x = W - x;
    px[i] = x; py[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const i0 = Math.max(0, Math.floor(minX)); const i1 = Math.min(W, Math.ceil(maxX));
  const j0 = Math.max(0, Math.floor(minY)); const j1 = Math.min(H, Math.ceil(maxY));
  if (!(i1 > i0) || !(j1 > j0)) return;
  // 縮小のときは、出力 1 画素を n×n 点で引いて平均する（硬い絵の描画と同じ考え方）
  let aOut = 0; let aIn = 0;
  for (let k = 0; k < tris.length; k += 3) {
    const a = tris[k]; const b = tris[k + 1]; const c = tris[k + 2];
    aOut += Math.abs((px[b] - px[a]) * (py[c] - py[a]) - (px[c] - px[a]) * (py[b] - py[a]));
    aIn += Math.abs((rest[b * 2] - rest[a * 2]) * (rest[c * 2 + 1] - rest[a * 2 + 1]) - (rest[c * 2] - rest[a * 2]) * (rest[b * 2 + 1] - rest[a * 2 + 1]));
  }
  if (!(aOut > 0) || !(aIn > 0)) return;
  const kOut = Math.sqrt(aOut / aIn);
  const n = kOut < 1 ? Math.min(16, Math.ceil(1 / kOut - 1e-3)) : 1;
  const bw = (i1 - i0) * n;
  const tmp = new Float32Array(bw * BAND * n * 4);
  const nTri = tris.length / 3;
  for (let band = j0; band < j1; band += BAND) {
    const bEnd = Math.min(j1, band + BAND);
    const bh = (bEnd - band) * n;
    tmp.fill(0, 0, bw * bh * 4);
    let drew = false;
    for (let k = 0; k < nTri; k++) {
      let a = tris[k * 3]; let b = tris[k * 3 + 1]; const c = tris[k * 3 + 2];
      // 細かい点の座標（点の中心が +0.5）
      let x0 = (px[a] - i0) * n; let y0 = (py[a] - band) * n; let x1 = (px[b] - i0) * n; let y1 = (py[b] - band) * n;
      const x2 = (px[c] - i0) * n; const y2 = (py[c] - band) * n;
      const ty0 = Math.min(y0, y1, y2); const ty1 = Math.max(y0, y1, y2);
      if (ty1 <= 0 || ty0 >= bh) continue;
      let det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(det) < 1e-9) continue;
      if (det < 0) { let q = a; a = b; b = q; q = x0; x0 = x1; x1 = q; q = y0; y0 = y1; y1 = q; det = -det; }
      // 元の絵の座標は (点の x, y) の 1 次式
      const u0 = rest[a * 2] - ax; const v0 = rest[a * 2 + 1] - ay;
      const u1 = rest[b * 2] - ax; const v1 = rest[b * 2 + 1] - ay; const u2 = rest[c * 2] - ax; const v2 = rest[c * 2 + 1] - ay;
      const dudx = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / det; const dudy = ((u2 - u0) * (x1 - x0) - (u1 - u0) * (x2 - x0)) / det;
      const dvdx = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / det; const dvdy = ((v2 - v0) * (x1 - x0) - (v1 - v0) * (x2 - x0)) / det;
      const ys = Math.max(0, Math.ceil(ty0 - 0.5)); const ye = Math.min(bh - 1, Math.ceil(ty1 - 0.5) - 1);
      for (let y = ys; y <= ye; y++) {
        const yc = y + 0.5;
        // この行での左右の端（辺との交点）。左は含む・右は含まない
        let lo = -Infinity; let hi = Infinity;
        for (let e = 0; e < 3; e++) {
          const exa = e === 0 ? x0 : e === 1 ? x1 : x2; const eya = e === 0 ? y0 : e === 1 ? y1 : y2;
          const exb = e === 0 ? x1 : e === 1 ? x2 : x0; const eyb = e === 0 ? y1 : e === 1 ? y2 : y0;
          if (eya === eyb) continue;
          // 辺の向きをそろえて交点を出す（隣の三角形と同じ数になり、境目がずれない）
          const x = eya < eyb ? exa + ((exb - exa) * (yc - eya)) / (eyb - eya) : exb + ((exa - exb) * (yc - eyb)) / (eya - eyb);
          if (eyb < eya) { if (x > lo) lo = x; } else if (x < hi) hi = x;
        }
        if (!(hi > lo)) continue;
        const xs = Math.max(0, Math.ceil(lo - 0.5)); const xe = Math.min(bw - 1, Math.ceil(hi - 0.5) - 1);
        if (xe < xs) continue;
        let u = u0 + dudx * (xs + 0.5 - x0) + dudy * (yc - y0) - 0.5;
        let v = v0 + dvdx * (xs + 0.5 - x0) + dvdy * (yc - y0) - 0.5;
        let q = (y * bw + xs) * 4;
        for (let x = xs; x <= xe; x++, u += dudx, v += dvdx, q += 4) {
          const fu = Math.floor(u); const fv = Math.floor(v);
          if (fu < -1 || fv < -1 || fu >= iw || fv >= ih) continue;
          const tu = u - fu; const tv = v - fv;
          let r = 0; let g = 0; let bl = 0; let al = 0;
          for (let dv = 0; dv < 2; dv++) {
            const yy = fv + dv;
            if (yy < 0 || yy >= ih) continue;
            const wv = dv ? tv : 1 - tv;
            for (let du = 0; du < 2; du++) {
              const xx = fu + du;
              if (xx < 0 || xx >= iw) continue;
              const s = (yy * iw + xx) * 4;
              const pa = data[s + 3] * wv * (du ? tu : 1 - tu);
              if (pa <= 0) continue;
              r += data[s] * pa; g += data[s + 1] * pa; bl += data[s + 2] * pa; al += pa;
            }
          }
          if (al <= 0) continue;
          drew = true;
          const inv = 1 - al / 255;
          tmp[q] = r / 65025 + tmp[q] * inv; tmp[q + 1] = g / 65025 + tmp[q + 1] * inv;
          tmp[q + 2] = bl / 65025 + tmp[q + 2] * inv; tmp[q + 3] = al / 255 + tmp[q + 3] * inv;
        }
      }
    }
    if (!drew) continue;
    // 平均して acc へ重ねる
    const n2 = (1 / (n * n)) * it.alpha;
    for (let j = band; j < bEnd; j++) for (let i = i0; i < i1; i++) {
      let r = 0; let g = 0; let b = 0; let al = 0;
      for (let sj = 0; sj < n; sj++) {
        let q = (((j - band) * n + sj) * bw + (i - i0) * n) * 4;
        for (let si = 0; si < n; si++, q += 4) { r += tmp[q]; g += tmp[q + 1]; b += tmp[q + 2]; al += tmp[q + 3]; }
      }
      if (al <= 0) continue;
      const d = (j * W + i) * 4; const inv = 1 - al * n2;
      acc[d] = r * n2 + acc[d] * inv; acc[d + 1] = g * n2 + acc[d + 1] * inv; acc[d + 2] = b * n2 + acc[d + 2] * inv; acc[d + 3] = al * n2 + acc[d + 3] * inv;
    }
  }
}
