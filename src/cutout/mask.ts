// マスクの仕上げ・ブラシ・合成（Phase 5・契約 §5.2）。DOM なし・Node でも動く。
// どの関数も入力を書き換えない。元から透明な所を不透明にしない（アルファは min を取る）。
import type { RGBAImage } from '../core/types.ts';
import { ALPHA_EMPTY } from '../restore/alpha.ts';
import { dilateMask, gaussBlur } from '../layers/ops/util.ts';
import type { BrushStroke, Mask, MaskRefine } from './types.ts';

/** 絵のアルファをそのままマスクにする。 */
export function maskFromAlpha(img: RGBAImage): Mask {
  const n = img.width * img.height;
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i++) data[i] = img.data[i * 4 + 3];
  return { data, width: img.width, height: img.height };
}

// ------------------------------------------------------------------------------------------
// 広げる・縮める（円盤に近い八角形の最大／最小。端は最も近い画素で延ばす）

/** 3×3 の十字で 1 回広げる（a → b・上書きしない別の配列）。 */
function crossMax(a: Uint8Array, b: Uint8Array, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const up = y > 0 ? row - w : row, dn = y < h - 1 ? row + w : row;
    // 左端
    {
      let v = a[row]; let t = a[row + (w > 1 ? 1 : 0)]; if (t > v) v = t; t = a[up]; if (t > v) v = t; t = a[dn]; if (t > v) v = t;
      b[row] = v;
    }
    for (let i = row + 1, e = row + w - 1; i < e; i++) {
      let v = a[i]; let t = a[i - 1]; if (t > v) v = t; t = a[i + 1]; if (t > v) v = t;
      t = a[i - row + up]; if (t > v) v = t; t = a[i - row + dn]; if (t > v) v = t;
      b[i] = v;
    }
    if (w > 1) {
      const i = row + w - 1;
      let v = a[i]; let t = a[i - 1]; if (t > v) v = t; t = a[up + w - 1]; if (t > v) v = t; t = a[dn + w - 1]; if (t > v) v = t;
      b[i] = v;
    }
  }
}

/** 半径 a の正方形の最大（横 → 縦）。 */
function squareMax(src: Uint8Array, w: number, h: number, a: number): Uint8Array {
  if (a <= 0) return src;
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const lo = x - a < 0 ? 0 : x - a, hi = x + a > w - 1 ? w - 1 : x + a;
      let v = 0;
      for (let k = lo; k <= hi; k++) { const t = src[row + k]; if (t > v) v = t; }
      tmp[row + x] = v;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const lo = y - a < 0 ? 0 : y - a, hi = y + a > h - 1 ? h - 1 : y + a;
    const row = y * w;
    for (let k = lo; k <= hi; k++) {
      const o = k * w;
      if (k === lo) for (let x = 0; x < w; x++) out[row + x] = tmp[o + x];
      else for (let x = 0; x < w; x++) { const t = tmp[o + x]; if (t > out[row + x]) out[row + x] = t; }
    }
  }
  return out;
}

/** 整数半径 r の円盤（に近い八角形）で最大。r = 0 は入力そのもの（呼ぶ側は書き換えない）。 */
function growInt(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src;
  const a = Math.floor(0.414 * r + 0.1);
  const b = r - a;
  let cur: Uint8Array = squareMax(src, w, h, a);
  if (b > 0) {
    let t: Uint8Array = new Uint8Array(w * h);
    for (let k = 0; k < b; k++) { crossMax(cur, t, w, h); const s = cur; cur = t; t = s === src ? new Uint8Array(w * h) : s; }
  }
  return cur;
}

/** 半径 f（小数可）で広げる。小数の分は、整数半径の結果と、そこへ十字をもう 1 回掛けた結果の混ぜ合わせ。 */
export function growMask(src: Uint8Array, w: number, h: number, f: number): Uint8Array {
  const r0 = Math.floor(f), t = f - r0;
  const A = growInt(src, w, h, r0);
  if (t < 1e-3) return A === src ? new Uint8Array(src) : A;
  const B = new Uint8Array(w * h);
  crossMax(A, B, w, h);
  const out = A === src ? B : A; // A は新しい配列なので使い回す（src は書き換えない）
  for (let i = 0; i < out.length; i++) out[i] = A[i] + (B[i] - A[i]) * t + 0.5;
  return out;
}

/** 半径 f（小数可）で縮める。 */
export function shrinkMask(src: Uint8Array, w: number, h: number, f: number): Uint8Array {
  const inv = new Uint8Array(src.length);
  for (let i = 0; i < inv.length; i++) inv[i] = 255 - src[i];
  const g = growMask(inv, w, h, f);
  for (let i = 0; i < g.length; i++) g[i] = 255 - g[i];
  return g;
}

/** shift（負 = 縮める・正 = 広げる）→ feather（切り口のぼかし）。defringe は compose の側で効く。 */
export function refineMask(mask: Mask, o: MaskRefine): Mask {
  const { width: w, height: h } = mask;
  let data: Uint8Array = new Uint8Array(mask.data);
  const n = w * h;
  if (n === 0) return { data, width: w, height: h };
  const shift = Math.max(-5, Math.min(5, o.shift || 0));
  if (Math.abs(shift) > 1e-3) {
    const before = data;
    data = shift > 0 ? growMask(before, w, h, shift) : shrinkMask(before, w, h, -shift);
    // 八角形の階段をなめらかにする: 動いた縁と、その 1 画素まわりだけ、[1 2 1]² でぼかしてから締める
    const sm = new Uint8Array(data);
    const done = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (data[i] === before[i]) continue;
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (done[j]) continue;
          done[j] = 1;
          let acc = 0;
          for (let ky = -1; ky <= 1; ky++) {
            const sy = Math.min(h - 1, Math.max(0, yy + ky));
            for (let kx = -1; kx <= 1; kx++) {
              const sx = Math.min(w - 1, Math.max(0, xx + kx));
              acc += data[sy * w + sx] * (2 - Math.abs(kx)) * (2 - Math.abs(ky));
            }
          }
          const tt = (acc / 16 / 255 - 0.5) * 2.2 + 0.5;
          sm[j] = Math.round(Math.max(0, Math.min(1, tt)) * 255);
        }
      }
    }
    data = sm;
  }
  const feather = Math.max(0, Math.min(5, o.feather || 0));
  if (feather > 0.05) {
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = data[i];
    const blur = gaussBlur(f, w, h, feather * 0.6);
    // 切り口をやわらかくするだけ（マスクは増やさない）
    for (let i = 0; i < n; i++) { const v = Math.round(blur[i]); if (v < data[i]) data[i] = v; }
  }
  return { data, width: w, height: h };
}

// ------------------------------------------------------------------------------------------
// ブラシ

/** 点 (px,py) から線分 A-B までの距離。 */
function segDist(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
  return Math.sqrt(ex * ex + ey * ey);
}

/** 線分 (ax,ay)-(bx,by) を矩形 [lx,hx]×[ly,hy] で切る（Liang–Barsky）。外なら null。 */
function clipSegment(ax: number, ay: number, bx: number, by: number, lx: number, ly: number, hx: number, hy: number): [number, number, number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const edge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  if (!edge(-dx, ax - lx) || !edge(dx, hx - ax) || !edge(-dy, ay - ly) || !edge(dy, hy - ay)) return null;
  return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}

/** 行 py（画素の中心の y）で、半径 R のカプセル（線分 A-B のまわり）が横にかかる範囲 [xl, xr]。かからなければ null。 */
function capsuleRow(ax: number, ay: number, bx: number, by: number, R: number, py: number, out: [number, number]): boolean {
  let lo = Infinity, hi = -Infinity;
  const disc = (cx: number, cy: number) => {
    const d = py - cy;
    if (d >= R || d <= -R) return;
    const hw = Math.sqrt(R * R - d * d);
    if (cx - hw < lo) lo = cx - hw;
    if (cx + hw > hi) hi = cx + hw;
  };
  disc(ax, ay);
  const dx = bx - ax, dy = by - ay;
  const L = Math.hypot(dx, dy);
  if (L > 1e-9) {
    disc(bx, by);
    // 長方形: 0 ≤ s ≤ L, |q| ≤ R（s・q は x の 1 次式）
    const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    let xl = -Infinity, xr = Infinity, ok = true;
    const slab = (k: number, c: number, a: number, b: number) => { // a ≤ k·x + c ≤ b
      if (Math.abs(k) < 1e-12) { if (c < a || c > b) ok = false; return; }
      const x1 = (a - c) / k, x2 = (b - c) / k;
      const l = x1 < x2 ? x1 : x2, r = x1 < x2 ? x2 : x1;
      if (l > xl) xl = l;
      if (r < xr) xr = r;
    };
    slab(ux, -ax * ux + (py - ay) * uy, 0, L);
    slab(nx, -ax * nx + (py - ay) * ny, -R, R);
    if (ok && xl <= xr) { if (xl < lo) lo = xl; if (xr > hi) hi = xr; }
  }
  if (!(lo <= hi)) return false;
  out[0] = lo; out[1] = hi;
  return true;
}

/** 1 筆ぶんのかぶり具合（0..255）を stroke の外接矩形に描く。 */
function strokeCoverage(s: BrushStroke, w: number, h: number): { cov: Uint8Array; x0: number; y0: number; bw: number; bh: number } | null {
  const raw: number[] = [];
  for (let i = 0; i + 1 < s.points.length; i += 2) {
    const x = s.points[i], y = s.points[i + 1];
    if (Number.isFinite(x) && Number.isFinite(y)) raw.push(x, y);
  }
  if (raw.length < 2) return null;
  const r = Math.max(0.5, Math.min(200, s.radius || 1));
  const hard = Math.max(0, Math.min(1, Number.isFinite(s.hardness) ? s.hardness : 1));
  const inner = r * hard;
  const wdt = Math.max(1, r - inner);
  const reach = r + 0.5;
  const soft = wdt >= 6; // 縁がなだらかな筆: 粗い格子で距離を測る。硬い筆: 行ごとの範囲で塗る
  // 点の間引き: 間の点がすべて、残す点どうしを結ぶ線から eps 以内なら捨てる（eps は縁の幅の 1/64 = かぶり具合で 4/255 ほど）。硬い筆は間引かない
  const eps = soft ? wdt / 64 : 0;
  const pts: number[] = [raw[0], raw[1]];
  if (eps > 0) {
    const nPts = raw.length / 2;
    let anchor = 0;
    for (let j = 2; j < nPts; j++) {
      const ax = raw[anchor * 2], ay = raw[anchor * 2 + 1], bx = raw[j * 2], by = raw[j * 2 + 1];
      let bad = false;
      for (let m = anchor + 1; m < j; m++) {
        if (segDist(ax, ay, bx, by, raw[m * 2], raw[m * 2 + 1]) > eps) { bad = true; break; }
      }
      if (bad || j - anchor > 64) { anchor = j - 1; pts.push(raw[anchor * 2], raw[anchor * 2 + 1]); }
    }
    if (nPts > 1) pts.push(raw[(nPts - 1) * 2], raw[(nPts - 1) * 2 + 1]);
  } else for (let i = 2; i < raw.length; i += 2) pts.push(raw[i], raw[i + 1]);
  // 画像の範囲 ± 半径で線分を切る（座標が極端でも形は変わらない）
  const m = reach + 2;
  const segs: number[] = [];
  if (pts.length === 2) { if (pts[0] > -m && pts[0] < w + m && pts[1] > -m && pts[1] < h + m) segs.push(pts[0], pts[1], pts[0], pts[1]); }
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const c = clipSegment(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], -m, -m, w + m, h + m);
    if (c) segs.push(c[0], c[1], c[2], c[3]);
  }
  if (segs.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < segs.length; i += 2) {
    if (segs[i] < minX) minX = segs[i]; if (segs[i] > maxX) maxX = segs[i];
    if (segs[i + 1] < minY) minY = segs[i + 1]; if (segs[i + 1] > maxY) maxY = segs[i + 1];
  }
  const pad = r + 1;
  const x0 = Math.max(0, Math.floor(minX - pad)), y0 = Math.max(0, Math.floor(minY - pad));
  const x1 = Math.min(w - 1, Math.ceil(maxX + pad)), y1 = Math.min(h - 1, Math.ceil(maxY + pad));
  if (x1 < x0 || y1 < y0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const cov = new Uint8Array(bw * bh);
  const level = (d: number): number => {
    let c = (reach - d) / wdt;
    if (c > 1) c = 1;
    if (hard < 1) c = c * c * (3 - 2 * c);
    return Math.round(c * 255);
  };

  if (!soft) {
    // 硬い筆: 各線分について、行ごとに「完全に塗る範囲」を埋め、縁の 1 画素ほどだけ距離を測る
    const outer: [number, number] = [0, 0], innerR: [number, number] = [0, 0];
    const R1 = reach - wdt;
    for (let q = 0; q < segs.length; q += 4) {
      const ax = segs[q], ay = segs[q + 1], bx = segs[q + 2], by = segs[q + 3];
      const ya = Math.max(y0, Math.floor(Math.min(ay, by) - reach)), yb = Math.min(y1, Math.ceil(Math.max(ay, by) + reach));
      for (let y = ya; y <= yb; y++) {
        const py = y + 0.5;
        if (!capsuleRow(ax, ay, bx, by, reach, py, outer)) continue;
        const ox0 = Math.max(x0, Math.ceil(outer[0] - 0.5)), ox1 = Math.min(x1, Math.floor(outer[1] - 0.5));
        if (ox1 < ox0) continue;
        let ix0 = ox1 + 1, ix1 = ox1;
        if (R1 > 0 && capsuleRow(ax, ay, bx, by, R1, py, innerR)) {
          ix0 = Math.max(ox0, Math.ceil(innerR[0] - 0.5)); ix1 = Math.min(ox1, Math.floor(innerR[1] - 0.5));
          if (ix1 < ix0) { ix0 = ox1 + 1; ix1 = ox1; }
        }
        const row = (y - y0) * bw - x0;
        if (ix1 >= ix0) cov.fill(255, row + ix0, row + ix1 + 1);
        for (let x = ox0; x <= ox1; x++) {
          if (x === ix0 && ix1 >= ix0) { x = ix1; continue; }
          const k = row + x;
          if (cov[k] === 255) continue;
          const d = segDist(ax, ay, bx, by, x + 0.5, py);
          if (d >= reach) continue;
          const v = level(d);
          if (v > cov[k]) cov[k] = v;
        }
      }
    }
    return { cov, x0, y0, bw, bh };
  }

  // なだらかな筆: 距離を粗い格子（sc 画素おき）で測り、間は補間する。sc = 1 なら全画素で測る
  const sc = Math.max(1, Math.min(8, Math.floor(wdt / 18)));
  const cw = Math.ceil(bw / sc) + 2, ch = Math.ceil(bh / sc) + 2;
  const CAP = reach + 2 * sc;
  const dist = new Float32Array(cw * ch).fill(CAP);
  const rr = reach + sc;
  for (let q = 0; q < segs.length; q += 4) {
    const ax = segs[q], ay = segs[q + 1], bx = segs[q + 2], by = segs[q + 3];
    const ja = Math.max(0, Math.floor((Math.min(ay, by) - rr - y0) / sc)), jb = Math.min(ch - 1, Math.ceil((Math.max(ay, by) + rr - y0) / sc));
    const row: [number, number] = [0, 0];
    for (let j = ja; j <= jb; j++) {
      const py = y0 + j * sc + 0.5;
      if (!capsuleRow(ax, ay, bx, by, rr, py, row)) continue;
      const i0 = Math.max(0, Math.ceil((row[0] - 0.5 - x0) / sc)), i1 = Math.min(cw - 1, Math.floor((row[1] - 0.5 - x0) / sc));
      for (let i = i0; i <= i1; i++) {
        const d = segDist(ax, ay, bx, by, x0 + i * sc + 0.5, py);
        const k = j * cw + i;
        if (d < dist[k]) dist[k] = d;
      }
    }
  }
  for (let y = 0; y < bh; y++) {
    const fy = y / sc, j = Math.floor(fy), ty = fy - j;
    for (let x = 0; x < bw; x++) {
      let d: number;
      if (sc === 1) d = dist[y * cw + x];
      else {
        const fx = x / sc, i = Math.floor(fx), tx = fx - i;
        const k = j * cw + i;
        d = (dist[k] * (1 - tx) + dist[k + 1] * tx) * (1 - ty) + (dist[k + cw] * (1 - tx) + dist[k + cw + 1] * tx) * ty;
      }
      if (d >= reach) continue;
      cov[y * bw + x] = level(d);
    }
  }
  return { cov, x0, y0, bw, bh };
}

/** 筆を順に当てる。erase は 0 へ、restore は limit（無ければ 255）へ近づける。limit を超えて戻さない。 */
export function applyStrokes(mask: Mask, strokes: BrushStroke[], limit?: Mask): Mask {
  const { width: w, height: h } = mask;
  const data = new Uint8Array(mask.data);
  if (limit && (limit.width !== w || limit.height !== h)) throw new RangeError(`limit の大きさがマスクと合いません（${limit.width}×${limit.height} と ${w}×${h}）`);
  const lim = limit ? limit.data : null;
  for (const s of strokes) {
    const c = strokeCoverage(s, w, h);
    if (!c) continue;
    const { cov, x0, y0, bw, bh } = c;
    const erase = s.mode === 'erase';
    for (let y = 0; y < bh; y++) {
      let o = (y + y0) * w + x0;
      let k = y * bw;
      for (let x = 0; x < bw; x++, o++, k++) {
        const cv = cov[k];
        if (cv === 0) continue;
        const m = data[o];
        if (erase) data[o] = Math.round(m * (255 - cv) / 255);
        else {
          const L = lim ? lim[o] : 255;
          if (L > m) data[o] = Math.round(m + (L - m) * cv / 255);
        }
      }
    }
  }
  return { data, width: w, height: h };
}

// ------------------------------------------------------------------------------------------
// 合成

/**
 * known = 1 の画素の色を、未知の画素へ最大 steps 層まで広げる（各画素は 1 つ内側の層の隣接 8 画素の平均）。
 * rgb（4 バイト刻み）と known を書き換える。steps に届かなかった画素は未知のまま。
 */
export function spreadColors(rgb: Uint8ClampedArray, known: Uint8Array, w: number, h: number, steps: number): void {
  const n = w * h;
  if (n === 0) return;
  // 0 = 未知、1 = 確定、2 = 待ち行列に入れた
  const state = new Uint8Array(known);
  const NB = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  let cur: Int32Array = new Int32Array(1024), cn = 0;
  const grow = (arr: Int32Array): Int32Array => { const b = new Int32Array(arr.length * 2); b.set(arr); return b; };
  // 最初の層: 確定した画素に隣接する未知の画素
  for (let y = 0; y < h; y++) {
    const interiorY = y > 0 && y < h - 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (state[i] !== 0) continue;
      let adj = false;
      if (interiorY && x > 0 && x < w - 1) {
        for (let k = 0; k < 8; k++) if (state[i + NB[k]] === 1) { adj = true; break; }
      } else {
        for (let dy = -1; dy <= 1 && !adj; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            if (state[yy * w + xx] === 1) { adj = true; break; }
          }
        }
      }
      if (adj) { state[i] = 2; if (cn >= cur.length) cur = grow(cur); cur[cn++] = i; }
    }
  }
  let next: Int32Array = new Int32Array(1024);
  for (let step = 0; step < steps && cn > 0; step++) {
    for (let k = 0; k < cn; k++) {
      const i = cur[k];
      const x = i % w, y = (i - x) / w;
      let r = 0, g = 0, b = 0, c = 0;
      if (y > 0 && y < h - 1 && x > 0 && x < w - 1) {
        for (let q = 0; q < 8; q++) {
          const j = i + NB[q];
          if (state[j] === 1) { r += rgb[j * 4]; g += rgb[j * 4 + 1]; b += rgb[j * 4 + 2]; c++; }
        }
      } else {
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (state[j] === 1) { r += rgb[j * 4]; g += rgb[j * 4 + 1]; b += rgb[j * 4 + 2]; c++; }
          }
        }
      }
      if (c > 0) { rgb[i * 4] = r / c; rgb[i * 4 + 1] = g / c; rgb[i * 4 + 2] = b / c; }
    }
    let nn = 0;
    for (let k = 0; k < cn; k++) {
      const i = cur[k];
      state[i] = 1; known[i] = 1;
      const x = i % w, y = (i - x) / w;
      if (y > 0 && y < h - 1 && x > 0 && x < w - 1) {
        for (let q = 0; q < 8; q++) {
          const j = i + NB[q];
          if (state[j] === 0) { state[j] = 2; if (nn >= next.length) next = grow(next); next[nn++] = j; }
        }
      } else {
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (state[j] === 0) { state[j] = 2; if (nn >= next.length) next = grow(next); next[nn++] = j; }
          }
        }
      }
    }
    const t = cur; cur = next; next = t; cn = nn;
  }
}

/** known = 0 のまま残った画素を、行・列の走査で最も近い既知の色にする（遠い透明部分の色の始末）。 */
function sweepFill(rgb: Uint8ClampedArray, known: Uint8Array, w: number, h: number): void {
  const n = w * h;
  let left = 0;
  for (let i = 0; i < n; i++) if (!known[i]) left++;
  if (left === 0) return;
  for (let pass = 0; pass < 4 && left > 0; pass++) {
    const horiz = pass < 2, fwd = pass % 2 === 0;
    const outer = horiz ? h : w, inner = horiz ? w : h;
    for (let a = 0; a < outer; a++) {
      let have = -1;
      for (let b0 = 0; b0 < inner; b0++) {
        const b = fwd ? b0 : inner - 1 - b0;
        const i = horiz ? a * w + b : b * w + a;
        if (known[i]) { have = i; continue; }
        if (have >= 0) {
          rgb[i * 4] = rgb[have * 4]; rgb[i * 4 + 1] = rgb[have * 4 + 1]; rgb[i * 4 + 2] = rgb[have * 4 + 2];
          known[i] = 2; left--;
        }
      }
    }
    // 2 は「今の走査で埋めた」。次の走査では確定扱いにして連鎖を広げない
    for (let i = 0; i < n; i++) if (known[i] === 2) known[i] = 1;
  }
}

const SOLID = 250;
const ON_LINE = 24;

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
const DELTA = 10; // 色の距離でこれ以上増えていれば「まだ内側へ向かっている」
const BG_LIKE = 24; // 背景色にこれ以内なら、残っていても背景とみなして歩き続ける
const MIN_CONTRAST = 30; // 背景と内側の色がこれ未満しか違わないときは直さない

/**
 * 元から半透明の縁の色を内側の色へ寄せる（アルファは変えない）。以前からの処理で、切り口に隣り合う画素は unmixEdges が受け持つ。
 * 対象は元のアルファが SOLID 未満で、切り口でアルファが下がった画素と、その reach 画素以内。
 */
function legacySemiTransparent(
  sd: Uint8ClampedArray, out: Uint8ClampedArray, na: Uint8Array, removed: Uint8Array, edge: Uint8Array, nRemoved: number,
  w: number, h: number, reach: number, background?: { r: number; g: number; b: number },
): void {
  const n = w * h;
  const near = nRemoved > 0 ? dilateMask(removed, w, h, reach) : null;
  const fix = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) if (na[i] >= ALPHA_EMPTY && sd[i * 4 + 3] < SOLID && (edge[i] === 1 || (near !== null && near[i] === 1))) { fix[i] = 1; any = true; }
  if (!any) return;
  const unsafe = dilateMask(edge, w, h, reach + 1);
  const fg = new Uint8ClampedArray(sd);
  const fgKnown = new Uint8Array(n);
  let nCore = 0;
  for (let i = 0; i < n; i++) if (na[i] >= SOLID && !unsafe[i]) { fgKnown[i] = 1; nCore++; }
  if (nCore === 0) for (let i = 0; i < n; i++) if (na[i] >= SOLID && !edge[i]) { fgKnown[i] = 1; nCore++; }
  if (nCore === 0) return;
  spreadColors(fg, fgKnown, w, h, 12);
  let bgc: [number, number, number] | null = null;
  if (background) bgc = [background.r, background.g, background.b];
  const bgf = new Uint8ClampedArray(sd);
  const bgKnown = new Uint8Array(n);
  if (!bgc && nRemoved > 0) { for (let i = 0; i < n; i++) bgKnown[i] = removed[i]; spreadColors(bgf, bgKnown, w, h, 10); }
  for (let i = 0; i < n; i++) {
    if (!fix[i] || !fgKnown[i]) continue;
    const a8 = na[i];
    const partial = edge[i] === 1;
    const p = i * 4;
    const fr = fg[p], fgg = fg[p + 1], fb = fg[p + 2];
    let br: number, bgg: number, bb: number;
    if (bgc) { br = bgc[0]; bgg = bgc[1]; bb = bgc[2]; }
    else if (bgKnown[i]) { br = bgf[p]; bgg = bgf[p + 1]; bb = bgf[p + 2]; }
    else {
      if (partial && a8 < 250) { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; }
      continue;
    }
    const vr = fr - br, vg = fgg - bgg, vb = fb - bb;
    const len2 = vr * vr + vg * vg + vb * vb;
    const cr = sd[p] - br, cg = sd[p + 1] - bgg, cb = sd[p + 2] - bb;
    const a = a8 / 255;
    if (len2 > 900) {
      const t = Math.max(0, Math.min(1, (cr * vr + cg * vg + cb * vb) / len2));
      if (Math.hypot(cr - t * vr, cg - t * vg, cb - t * vb) < ON_LINE) { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; continue; }
    }
    if (partial && a < 0.98) {
      if (a >= 0.25) {
        out[p] = (sd[p] - (1 - a) * br) / a;
        out[p + 1] = (sd[p + 1] - (1 - a) * bgg) / a;
        out[p + 2] = (sd[p + 2] - (1 - a) * bb) / a;
      } else { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; }
    }
  }
}

/**
 * 切り口（消えた画素）から内側へ歩いて、背景色 B と内側の色 F が混ざった縁の画素をほどく。
 * 各画素は「消えた画素からの距離 k」の層に分ける。層 k の画素は、次の条件を満たすあいだ「混ざり」とみなす:
 *   前の層に混ざりの隣がある（k = 1 は無条件）、かつ（B にほぼ等しい色、または内側の層の色が B からさらに離れている）。
 * 内側の色が平ら・近づく所で止まる（その画素が F）。だから縁から 1 画素内側の明るい線や、2 画素以上の縁取りは残る。
 * 混ざりの画素は、色を F にして、アルファを min(今のアルファ, B→F の線上の位置 s) にする（元の背景に重ねると元に戻る）。
 * B は背景の指定か、消えた画素のうち切り口から 3 画素以上離れた所の色を縁へ広げたもの。戻りは「アルファが ALPHA_EMPTY 未満になった画素がある」。
 */
function unmixEdges(
  sd: Uint8ClampedArray, out: Uint8ClampedArray, na: Uint8Array, removed: Uint8Array,
  w: number, h: number, depth: number, background?: { r: number; g: number; b: number },
): boolean {
  const n = w * h;
  const kept = (i: number): boolean => na[i] >= ALPHA_EMPTY && removed[i] === 0;
  // 層（切り口からの距離）。255 = 未到達
  const layer = new Uint8Array(n).fill(255);
  let lists: number[][] = [[]];
  const L1 = lists[0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!kept(i)) continue;
      let adj = false;
      for (let dy = -1; dy <= 1 && !adj; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && removed[yy * w + xx]) { adj = true; break; } }
      }
      if (adj) { layer[i] = 1; L1.push(i); }
    }
  }
  if (L1.length === 0) return false;
  for (let k = 1; k <= depth; k++) {
    const next: number[] = [];
    for (const q of lists[k - 1]) {
      const x = q % w, y = (q - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (layer[j] === 255 && kept(j)) { layer[j] = k + 1; next.push(j); }
        }
      }
    }
    lists.push(next);
    if (next.length === 0) break;
  }
  // 背景色 B
  const bgc: [number, number, number] | null = background ? [background.r, background.g, background.b] : null;
  const bgf = new Uint8ClampedArray(sd);
  const bgKnown = new Uint8Array(n);
  if (!bgc) {
    const keptMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) keptMask[i] = kept(i) ? 255 : 0;
    const near = growMask(keptMask, w, h, 2);
    let deep = 0;
    for (let i = 0; i < n; i++) if (removed[i] && near[i] < 128) { bgKnown[i] = 1; deep++; }
    if (deep === 0) for (let i = 0; i < n; i++) bgKnown[i] = removed[i];
    spreadColors(bgf, bgKnown, w, h, depth + 4);
  }
  const bOf = (i: number, c: number): number => (bgc ? bgc[c] : bgf[i * 4 + c]);
  // 混ざりの判定（外側の層から）
  const mixed = new Uint8Array(n);
  const dist = (r: number, g: number, b: number, i: number): number => Math.hypot(r - bOf(i, 0), g - bOf(i, 1), b - bOf(i, 2));
  const members: number[][] = [];
  for (let k = 1; k < lists.length; k++) {
    const mem: number[] = [];
    members.push(mem);
    for (const q of lists[k - 1]) {
      if (!bgc && !bgKnown[q]) continue;
      const x = q % w, y = (q - x) / w;
      let reached = k === 1, ir = 0, ig = 0, ib = 0, ic = 0, orr = 0, og = 0, ob = 0, oc = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          const lj = layer[j];
          if (lj === k + 1) { ir += sd[j * 4]; ig += sd[j * 4 + 1]; ib += sd[j * 4 + 2]; ic++; }
          else if (lj === k - 1) { orr += sd[j * 4]; og += sd[j * 4 + 1]; ob += sd[j * 4 + 2]; oc++; if (mixed[j]) reached = true; }
        }
      }
      if (!reached || ic === 0) continue;
      const p = q * 4;
      const dq = dist(sd[p], sd[p + 1], sd[p + 2], q);
      const din = dist(ir / ic, ig / ic, ib / ic, q);
      // 外側の層より B に近づく向き（外側 → この画素 → 内側の順に B から離れる）のときだけ。細い線のように外側の方が離れているなら止まる
      if (k > 1 && oc > 0 && dq < dist(orr / oc, og / oc, ob / oc, q) - DELTA) continue;
      if (dq < BG_LIKE || din > dq + DELTA) { mixed[q] = 1; mem.push(q); }
    }
  }
  // 内側の色 F（内側の層から）
  const F = new Float32Array(n * 3);
  for (let k = members.length; k >= 1; k--) {
    for (const q of members[k - 1]) {
      const x = q % w, y = (q - x) / w;
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (layer[j] !== k + 1) continue;
          if (mixed[j]) { r += F[j * 3]; g += F[j * 3 + 1]; b += F[j * 3 + 2]; } else { r += sd[j * 4]; g += sd[j * 4 + 1]; b += sd[j * 4 + 2]; }
          c++;
        }
      }
      if (c > 0) { F[q * 3] = r / c; F[q * 3 + 1] = g / c; F[q * 3 + 2] = b / c; } else mixed[q] = 0;
    }
  }
  // 色を F に・アルファを下げる
  let lowered = false;
  for (const mem of members) {
    for (const q of mem) {
      if (!mixed[q]) continue;
      const p = q * 4;
      const br = bOf(q, 0), bgg = bOf(q, 1), bb = bOf(q, 2);
      const fr = F[q * 3], fgg = F[q * 3 + 1], fb = F[q * 3 + 2];
      const vr = fr - br, vg = fgg - bgg, vb = fb - bb;
      const len2 = vr * vr + vg * vg + vb * vb;
      if (len2 < MIN_CONTRAST * MIN_CONTRAST) continue;
      const cr = sd[p] - br, cg = sd[p + 1] - bgg, cb = sd[p + 2] - bb;
      const s = (cr * vr + cg * vg + cb * vb) / len2;
      const sc = s < 0 ? 0 : s > 1 ? 1 : s;
      if (Math.hypot(cr - sc * vr, cg - sc * vg, cb - sc * vb) > ON_LINE) continue;
      // 色は F。アルファが大きい画素は、元の背景に重ねたとき元の色に戻るよう、混ざりをほどいた色（F からのずれは線の外れ分だけ）にする
      const wu = Math.max(0, Math.min(1, (sc - 0.25) / 0.25));
      if (wu > 0) {
        out[p] = fr + (clamp8((sd[p] - (1 - sc) * br) / sc) - fr) * wu;
        out[p + 1] = fgg + (clamp8((sd[p + 1] - (1 - sc) * bgg) / sc) - fgg) * wu;
        out[p + 2] = fb + (clamp8((sd[p + 2] - (1 - sc) * bb) / sc) - fb) * wu;
      } else { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; }
      const a = Math.round(sc * 255);
      if (a < out[p + 3]) { out[p + 3] = a; if (a < ALPHA_EMPTY) lowered = true; }
    }
  }
  return lowered;
}

/**
 * 絵にマスクを掛ける。アルファ = min(元のアルファ, マスク)。
 * defringe: 切り口でできた縁（半透明・切り口の 2 画素以内）の色から、背景の色を引いて内側の色へ戻す（アルファは変えない）。
 *   background が無ければ、切り口の外側（消えた画素）の元の色から縁ごとに推定する。
 *   reach: 切り口から何画素までを縁とみなすか（既定 2）。マスクを広げて（shift > 0）背景の帯が戻るときは shift + 2 を渡す。
 * アルファが小さい画素の RGB は、近くの色で埋める（縁に白や黒がにじまないように）。
 */
export function compose(img: RGBAImage, mask: Mask, o: { defringe?: boolean; background?: { r: number; g: number; b: number }; reach?: number } = {}): RGBAImage {
  const reach = Math.max(2, Math.min(8, Math.round(o.reach ?? 2)));
  const { width: w, height: h } = img;
  if (mask.width !== w || mask.height !== h) throw new RangeError(`マスクの大きさが絵と合いません（${mask.width}×${mask.height} と ${w}×${h}）`);
  const n = w * h;
  const sd = img.data;
  const out = new Uint8ClampedArray(sd);
  if (n === 0) return { data: out, width: w, height: h };
  const na = new Uint8Array(n); // 新しいアルファ
  const cut = new Uint8Array(n); // マスクがアルファを下げた画素
  let nCut = 0, anyTransparent = false;
  for (let i = 0; i < n; i++) {
    const a = sd[i * 4 + 3], m = mask.data[i];
    const v = m < a ? m : a;
    na[i] = v;
    if (v < a) { cut[i] = 1; nCut++; }
    if (v < ALPHA_EMPTY) anyTransparent = true;
    out[i * 4 + 3] = v;
  }

  if (o.defringe && nCut > 0) {
    const removed = new Uint8Array(n);
    const edge = new Uint8Array(n);
    let nRemoved = 0, nEdge = 0;
    for (let i = 0; i < n; i++) {
      if (!cut[i]) continue;
      if (na[i] < ALPHA_EMPTY) { if (sd[i * 4 + 3] >= ALPHA_EMPTY) { removed[i] = 1; edge[i] = 1; nRemoved++; nEdge++; } }
      else if (na[i] < SOLID) { edge[i] = 1; nEdge++; }
    }
    // 元から半透明の縁（背景が最初から混ざっている画素）: 色だけ直す（アルファは変えない）
    if (nEdge > 0) legacySemiTransparent(sd, out, na, removed, edge, nRemoved, w, h, reach, o.background);
    // 切り口の外側から内側へ歩いて、背景との混ざりをほどく（色を内側の色に・アルファを下げる）
    if (nRemoved > 0 && unmixEdges(sd, out, na, removed, w, h, Math.max(reach, 8), o.background)) anyTransparent = true;
  }

  // アルファが小さい画素の色を、近くの色で埋める
  if (anyTransparent) {
    const known = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) if (out[i * 4 + 3] >= ALPHA_EMPTY) { known[i] = 1; any = true; }
    if (any) {
      spreadColors(out, known, w, h, 16);
      sweepFill(out, known, w, h);
    }
  }
  return { data: out, width: w, height: h };
}
