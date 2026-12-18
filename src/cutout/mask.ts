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

/** 1 筆ぶんのかぶり具合（0..255）を stroke の外接矩形に描く。 */
function strokeCoverage(s: BrushStroke, w: number, h: number): { cov: Uint8Array; x0: number; y0: number; bw: number; bh: number } | null {
  const pts: number[] = [];
  for (let i = 0; i + 1 < s.points.length; i += 2) {
    const x = s.points[i], y = s.points[i + 1];
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push(x, y);
  }
  if (pts.length < 2) return null;
  const r = Math.max(0.5, Math.min(200, s.radius || 1));
  const hard = Math.max(0, Math.min(1, Number.isFinite(s.hardness) ? s.hardness : 1));
  const inner = r * hard;
  const wdt = Math.max(1, r - inner);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < minX) minX = pts[i]; if (pts[i] > maxX) maxX = pts[i];
    if (pts[i + 1] < minY) minY = pts[i + 1]; if (pts[i + 1] > maxY) maxY = pts[i + 1];
  }
  const pad = r + 1;
  const x0 = Math.max(0, Math.floor(minX - pad)), y0 = Math.max(0, Math.floor(minY - pad));
  const x1 = Math.min(w - 1, Math.ceil(maxX + pad)), y1 = Math.min(h - 1, Math.ceil(maxY + pad));
  if (x1 < x0 || y1 < y0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const cov = new Uint8Array(bw * bh);
  const stamp = (ax: number, ay: number, bx: number, by: number) => {
    const sx0 = Math.max(x0, Math.floor(Math.min(ax, bx) - pad)), sx1 = Math.min(x1, Math.ceil(Math.max(ax, bx) + pad));
    const sy0 = Math.max(y0, Math.floor(Math.min(ay, by) - pad)), sy1 = Math.min(y1, Math.ceil(Math.max(ay, by) + pad));
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const reach = r + 0.5;
    for (let y = sy0; y <= sy1; y++) {
      const py = y + 0.5;
      for (let x = sx0; x <= sx1; x++) {
        const px = x + 0.5;
        let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
        const d2 = ex * ex + ey * ey;
        if (d2 >= reach * reach) continue;
        let c = (reach - Math.sqrt(d2)) / wdt;
        if (c > 1) c = 1;
        if (hard < 1) c = c * c * (3 - 2 * c);
        const v = Math.round(c * 255);
        const k = (y - y0) * bw + (x - x0);
        if (v > cov[k]) cov[k] = v;
      }
    }
  };
  if (pts.length === 2) stamp(pts[0], pts[1], pts[0], pts[1]);
  const chunk = Math.max(8, r * 2);
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
    const len = Math.hypot(bx - ax, by - ay);
    const pieces = Math.max(1, Math.ceil(len / chunk));
    for (let k = 0; k < pieces; k++) {
      const t0 = k / pieces, t1 = (k + 1) / pieces;
      stamp(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1);
    }
  }
  return { cov, x0, y0, bw, bh };
}

/** 筆を順に当てる。erase は 0 へ、restore は limit（無ければ 255）へ近づける。limit を超えて戻さない。 */
export function applyStrokes(mask: Mask, strokes: BrushStroke[], limit?: Mask): Mask {
  const { width: w, height: h } = mask;
  const data = new Uint8Array(mask.data);
  const lim = limit && limit.width === w && limit.height === h ? limit.data : null;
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
    if (nEdge > 0) {
      const unsafe = dilateMask(edge, w, h, reach + 1);
      const near = nRemoved > 0 ? dilateMask(removed, w, h, reach) : null;
      // 内側の色
      const fg = new Uint8ClampedArray(sd);
      const fgKnown = new Uint8Array(n);
      let nCore = 0;
      for (let i = 0; i < n; i++) if (na[i] >= SOLID && !unsafe[i]) { fgKnown[i] = 1; nCore++; }
      if (nCore === 0) for (let i = 0; i < n; i++) if (na[i] >= SOLID && !edge[i]) { fgKnown[i] = 1; nCore++; }
      if (nCore > 0) {
        spreadColors(fg, fgKnown, w, h, 12);
        // 背景の色（切り口の外側の元の色を縁へ広げる）
        let bgc: [number, number, number] | null = null;
        if (o.background) bgc = [o.background.r, o.background.g, o.background.b];
        const bgf = new Uint8ClampedArray(sd);
        const bgKnown = new Uint8Array(n);
        if (!bgc && nRemoved > 0) { for (let i = 0; i < n; i++) bgKnown[i] = removed[i]; spreadColors(bgf, bgKnown, w, h, 10); }
        for (let i = 0; i < n; i++) {
          const a8 = na[i];
          if (a8 < ALPHA_EMPTY) continue;
          const partial = edge[i] === 1; // 切り口でアルファが下がった半透明の画素
          if (!partial && !(near && near[i])) continue;
          if (!fgKnown[i]) continue;
          const p = i * 4;
          const fr = fg[p], fgg = fg[p + 1], fb = fg[p + 2];
          let br: number, bgg: number, bb: number;
          if (bgc) { br = bgc[0]; bgg = bgc[1]; bb = bgc[2]; }
          else if (bgKnown[i]) { br = bgf[p]; bgg = bgf[p + 1]; bb = bgf[p + 2]; }
          else {
            // 背景が分からない: 半透明の縁は内側の色にする
            if (partial && a8 < 250) { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; }
            continue;
          }
          const vr = fr - br, vg = fgg - bgg, vb = fb - bb;
          const len2 = vr * vr + vg * vg + vb * vb;
          const cr = sd[p] - br, cg = sd[p + 1] - bgg, cb = sd[p + 2] - bb;
          const a = a8 / 255;
          if (len2 > 900) {
            const t = Math.max(0, Math.min(1, (cr * vr + cg * vg + cb * vb) / len2));
            const er = cr - t * vr, eg = cg - t * vg, eb = cb - t * vb;
            if (Math.hypot(er, eg, eb) < ON_LINE) { out[p] = fr; out[p + 1] = fgg; out[p + 2] = fb; continue; }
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
    }
  }

  // アルファが小さい画素の色を、近くの色で埋める
  if (anyTransparent) {
    const known = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) if (na[i] >= ALPHA_EMPTY) { known[i] = 1; any = true; }
    if (any) {
      spreadColors(out, known, w, h, 16);
      sweepFill(out, known, w, h);
    }
  }
  return { data: out, width: w, height: h };
}
