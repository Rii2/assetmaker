// 書き出し用のソフトウェア描画（DOM・canvas を使わない）。逆行列で出力の画素から元の絵を引くバイリニア。乗算済みアルファで重ねる。
import { invert } from './math.ts';
import { meshBounds } from './deform/mesh.ts';
import { rasterMesh } from './deform/raster-mesh.ts';
import type { RGBAImage } from '../core/types.ts';
import type { DrawItem, Rect } from './types.ts';

/** 絵の四隅を動かした外接（整数に広げる）。絵が無ければ null。 */
export function itemsBounds(items: readonly DrawItem[]): Rect | null {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const it of items) {
    const { image, x, y } = it.attachment;
    if (image.width <= 0 || image.height <= 0) continue;
    if (it.mesh) {
      const b = meshBounds(it.mesh);
      // 網の外接は輪郭の代表の点から出すので、丸い輪郭では 1〜2 画素足りないことがある
      if (b) { x0 = Math.min(x0, b[0] - 2); y0 = Math.min(y0, b[1] - 2); x1 = Math.max(x1, b[2] + 2); y1 = Math.max(y1, b[3] + 2); }
      continue;
    }
    const m = it.m;
    for (const [cx, cy] of [[x, y], [x + image.width, y], [x, y + image.height], [x + image.width, y + image.height]] as const) {
      const px = m[0] * cx + m[2] * cy + m[4];
      const py = m[1] * cx + m[3] * cy + m[5];
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
  }
  if (!Number.isFinite(x0)) return null;
  const fx = Math.floor(x0 + 1e-6);
  const fy = Math.floor(y0 + 1e-6);
  // 縁のなじみ（0.5 画素）が出る分、上下左右へ 1 画素広げる
  return { x: fx - 1, y: fy - 1, w: Math.max(1, Math.ceil(x1 - 1e-6) - fx) + 2, h: Math.max(1, Math.ceil(y1 - 1e-6) - fy) + 2 };
}

/** α > 0 の外接。全部透明なら null。 */
export function alphaBounds(img: RGBAImage): Rect | null {
  const { width: w, height: h, data } = img;
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function renderFrame(items: readonly DrawItem[], region: Rect,
  opt?: { scale?: number; flipX?: boolean; background?: [number, number, number] | null }): RGBAImage {
  const sc = opt?.scale ?? 1;
  const W = Math.max(1, Math.round(region.w * sc));
  const H = Math.max(1, Math.round(region.h * sc));
  // 実際の倍率（丸めた大きさに合わせる）
  const sx = W / region.w;
  const sy = H / region.h;
  const flip = !!opt?.flipX;
  const acc = new Float32Array(W * H * 4); // 乗算済み・0..1
  for (const it of items) {
    const { image, x: ax, y: ay } = it.attachment;
    const iw = image.width;
    const ih = image.height;
    if (iw <= 0 || ih <= 0 || it.alpha <= 0) continue;
    if (it.mesh) { rasterMesh(it, { acc, W, H, region, sx, sy, flip }); continue; }
    const m = it.m;
    // 出力の範囲を、絵の四隅から絞る
    let bx0 = Infinity; let by0 = Infinity; let bx1 = -Infinity; let by1 = -Infinity;
    for (const [cx, cy] of [[ax, ay], [ax + iw, ay], [ax, ay + ih], [ax + iw, ay + ih]] as const) {
      const px = m[0] * cx + m[2] * cy + m[4];
      const py = m[1] * cx + m[3] * cy + m[5];
      let ox = (px - region.x) * sx;
      const oy = (py - region.y) * sy;
      if (flip) ox = W - ox;
      if (ox < bx0) bx0 = ox;
      if (ox > bx1) bx1 = ox;
      if (oy < by0) by0 = oy;
      if (oy > by1) by1 = oy;
    }
    const i0 = Math.max(0, Math.floor(bx0 - 1));
    const i1 = Math.min(W - 1, Math.ceil(bx1 + 1));
    const j0 = Math.max(0, Math.floor(by0 - 1));
    const j1 = Math.min(H - 1, Math.ceil(by1 + 1));
    if (i1 < i0 || j1 < j0) continue;
    const inv = invert(m);
    const data = image.data;
    const ga = it.alpha;
    // 縮小（出力 1 画素が元の 1 画素より大きい）ときは、出力 1 画素を n×n 点で引いて平均する（細い線が消えない）
    const kOut = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]) * sx * sy);
    const n = kOut < 1 ? Math.min(16, Math.ceil(1 / kOut - 1e-9)) : 1;
    const k0 = kOut * n;
    const inv_n2 = 1 / (n * n);
    if (n === 1) {
      // 等倍以上: 1 画素 1 点（速い道）
      for (let j = j0; j <= j1; j++) {
        const cy = region.y + (j + 0.5) / sy;
        for (let i = i0; i <= i1; i++) {
          const oi = flip ? W - 1 - i : i;
          const cx = region.x + (oi + 0.5) / sx;
          const u = inv[0] * cx + inv[2] * cy + inv[4] - ax - 0.5;
          const v = inv[1] * cx + inv[3] * cy + inv[5] - ay - 0.5;
          const su = u + 0.5;
          const sv = v + 0.5;
          const edge = Math.min(su, iw - su, sv, ih - sv);
          const cvg = Math.min(1, 0.5 + edge * k0);
          if (cvg <= 0) continue;
          const fu = Math.floor(u);
          const fv = Math.floor(v);
          const tu = u - fu;
          const tv = v - fv;
          let r = 0; let g = 0; let b = 0; let a = 0;
          for (let dv = 0; dv < 2; dv++) {
            const yy = Math.min(ih - 1, Math.max(0, fv + dv));
            const wv = dv ? tv : 1 - tv;
            for (let du = 0; du < 2; du++) {
              const xx = Math.min(iw - 1, Math.max(0, fu + du));
              const wgt = wv * (du ? tu : 1 - tu);
              if (wgt <= 0) continue;
              const o = (yy * iw + xx) * 4;
              const pa = data[o + 3] * wgt;
              if (pa <= 0) continue;
              r += data[o] * pa;
              g += data[o + 1] * pa;
              b += data[o + 2] * pa;
              a += pa;
            }
          }
          if (a <= 0) continue;
          a *= cvg; r *= cvg; g *= cvg; b *= cvg;
          const kk = ga / (255 * 255);
          const sa = a * ga / 255;
          const inva = 1 - sa;
          const o = (j * W + i) * 4;
          acc[o] = r * kk + acc[o] * inva;
          acc[o + 1] = g * kk + acc[o + 1] * inva;
          acc[o + 2] = b * kk + acc[o + 2] * inva;
          acc[o + 3] = sa + acc[o + 3] * inva;
        }
      }
      continue;
    }
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let r = 0; let g = 0; let b = 0; let a = 0;
        for (let sj = 0; sj < n; sj++) {
          const cy = region.y + (j + (sj + 0.5) / n) / sy;
          for (let si = 0; si < n; si++) {
            const oxc = i + (si + 0.5) / n;
            const cx = region.x + (flip ? W - oxc : oxc) / sx;
            // 絵の中の座標（画素の中心が +0.5）
            const u = inv[0] * cx + inv[2] * cy + inv[4] - ax - 0.5;
            const v = inv[1] * cx + inv[3] * cy + inv[5] - ay - 0.5;
            // 縁までの距離（元の絵の画素）→ 出力の画素へ直して、縁を 1 画素でなじませる
            const su = u + 0.5;
            const sv = v + 0.5;
            const edge = Math.min(su, iw - su, sv, ih - sv);
            const cvg = Math.min(1, 0.5 + edge * k0);
            if (cvg <= 0) continue;
            const fu = Math.floor(u);
            const fv = Math.floor(v);
            const tu = u - fu;
            const tv = v - fv;
            for (let dv = 0; dv < 2; dv++) {
              const yy = Math.min(ih - 1, Math.max(0, fv + dv));
              const wv = dv ? tv : 1 - tv;
              for (let du = 0; du < 2; du++) {
                const xx = Math.min(iw - 1, Math.max(0, fu + du));
                const wgt = wv * (du ? tu : 1 - tu) * cvg;
                if (wgt <= 0) continue;
                const o = (yy * iw + xx) * 4;
                const pa = data[o + 3] * wgt;
                if (pa <= 0) continue;
                r += data[o] * pa;
                g += data[o + 1] * pa;
                b += data[o + 2] * pa;
                a += pa;
              }
            }
          }
        }
        if (a <= 0) continue;
        if (n > 1) { r *= inv_n2; g *= inv_n2; b *= inv_n2; a *= inv_n2; }
        // r,g,b は 255·255 単位の乗算済み → 0..1
        const kk = ga / (255 * 255);
        const sa = a * ga / 255;
        const inva = 1 - sa;
        const o = (j * W + i) * 4;
        acc[o] = r * kk + acc[o] * inva;
        acc[o + 1] = g * kk + acc[o + 1] * inva;
        acc[o + 2] = b * kk + acc[o + 2] * inva;
        acc[o + 3] = sa + acc[o + 3] * inva;
      }
    }
  }
  const out = new Uint8ClampedArray(W * H * 4);
  const bg = opt?.background ?? null;
  for (let p = 0; p < W * H; p++) {
    const o = p * 4;
    const a = acc[o + 3];
    if (bg) {
      const ia = 1 - a;
      out[o] = Math.round(acc[o] * 255 + bg[0] * ia);
      out[o + 1] = Math.round(acc[o + 1] * 255 + bg[1] * ia);
      out[o + 2] = Math.round(acc[o + 2] * 255 + bg[2] * ia);
      out[o + 3] = 255;
    } else if (a > 0) {
      out[o] = Math.round(acc[o] / a * 255);
      out[o + 1] = Math.round(acc[o + 1] / a * 255);
      out[o + 2] = Math.round(acc[o + 2] / a * 255);
      out[o + 3] = Math.round(a * 255);
    }
  }
  return { data: out, width: W, height: H };
}
