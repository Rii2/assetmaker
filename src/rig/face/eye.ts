// 目の絵 1 枚から、上まぶたの線・下の縁・瞳の場所を読む。層に分かれていない目でも、視線とまぶたを動かすため。
// 数は絵の画素（左上が原点）。DOM を使わない。契約は docs/assetmaker/face-contract.md §3。
import type { RGBAImage } from '../../core/types.ts';

export interface EyeShape {
  /** 不透明な所の外接（x1・y1 は外側）。 */
  x0: number; x1: number; y0: number; y1: number;
  /** 列ごと: 絵の上端・上まぶたの線（まつ毛）の下端・下の縁取りの上端・絵の下端。 */
  top: Float32Array; lash: Float32Array; lower: Float32Array; low: Float32Array;
  /** 行ごと: 左右の縁取りの内側。瞳はこの中だけを動く。 */
  left: Float32Array; right: Float32Array;
  /** 瞳の外接。白目が見えない目（点の目など）では null。 */
  iris: { x0: number; x1: number; y0: number; y1: number } | null;
}

const cache = new WeakMap<RGBAImage, EyeShape | null>();
export function eyeShape(img: RGBAImage): EyeShape | null {
  const hit = cache.get(img);
  if (hit !== undefined) return hit;
  const v = read(img);
  cache.set(img, v);
  return v;
}

/** 列の値をならす（幅 2r + 1 の平均を 2 回）。 */
function smooth(a: Float32Array, lo: number, hi: number, r: number): Float32Array {
  let cur = a;
  for (let k = 0; k < 2; k++) {
    const out = cur.slice();
    for (let x = lo; x < hi; x++) {
      let s = 0; let n = 0;
      for (let q = Math.max(lo, x - r); q <= Math.min(hi - 1, x + r); q++) { s += cur[q]; n++; }
      out[x] = s / n;
    }
    cur = out;
  }
  return cur;
}

function read(img: RGBAImage): EyeShape | null {
  const { width: w, height: h, data } = img;
  const top = new Float32Array(w).fill(-1); const low = new Float32Array(w).fill(-1);
  let x0 = w; let x1 = 0; let y0 = h; let y1 = 0;
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    if (data[(y * w + x) * 4 + 3] < 128) continue;
    if (top[x] < 0) top[x] = y;
    low[x] = y + 1;
    if (x < x0) x0 = x;
    if (x + 1 > x1) x1 = x + 1;
    if (y < y0) y0 = y;
    if (y + 1 > y1) y1 = y + 1;
  }
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  // 絵の無い列は、一番近い列の値で埋める
  for (let x = 0; x < w; x++) if (top[x] < 0) {
    let d = 1;
    while (d < w && !(low[x - d] > 0) && !(low[x + d] > 0)) d++;
    const k = low[x - d] > 0 ? x - d : x + d;
    top[x] = top[k] >= 0 ? top[k] : (y0 + y1) / 2; low[x] = low[k] > 0 ? low[k] : (y0 + y1) / 2;
  }
  const H = y1 - y0; const W = x1 - x0;
  const at = (x: number, y: number): 'none' | 'white' | 'dark' | 'color' => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 128) return 'none';
    const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
    const l = (r * 0.299 + g * 0.587 + b * 0.114) / 255; const hi = Math.max(r, g, b); const sat = hi > 0 ? (hi - Math.min(r, g, b)) / hi : 0;
    if (l > 0.72 && sat < 0.28) return 'white';
    return l < 0.42 ? 'dark' : 'color';
  };

  // ---- 瞳: 白でない列が続く、真ん中に一番近い所 ----
  const ya = Math.round(y0 + H * 0.35); const yb = Math.max(ya + 1, Math.round(y0 + H * 0.85));
  let whites = 0; let solids = 0;
  const score = new Float32Array(w);
  for (let x = x0; x < x1; x++) {
    let n = 0; let c = 0;
    for (let y = ya; y < yb; y++) { const k = at(x, y); if (k === 'none') continue; n++; if (k === 'white') whites++; else c++; }
    solids += n;
    score[x] = n >= (yb - ya) * 0.4 ? c / n : 0;
  }
  let iris: EyeShape['iris'] = null;
  if (solids > 0 && whites / solids > 0.05) {
    const s = smooth(score, x0, x1, Math.max(1, Math.round(W * 0.02)));
    let best = 0; const mid = (x0 + x1) / 2;
    for (let x = x0; x < x1;) {
      if (s[x] < 0.42) { x++; continue; }
      let e = x; let sum = 0;
      while (e < x1 && s[e] >= 0.42) { sum += s[e]; e++; }
      // 目の端の縁取りは数えない（真ん中から遠い細い所）
      const far = Math.abs((x + e) / 2 - mid) / W;
      const v = sum * (1 - Math.min(0.9, far * 1.6));
      if (e - x >= W * 0.12 && e - x < W * 0.94 && v > best) { best = v; iris = { x0: x, x1: e, y0, y1 }; }
      x = e;
    }
  }

  // ---- 縁取り: 端から、端の色と明るさがはっきり変わるまで ----
  const luma = (x: number, y: number): number => { const i = (y * w + x) * 4; return data[i + 3] < 128 ? -1 : (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255; };
  /** (x, y) から (dx, dy) へ進んだ縁取りの太さ。変わり目が無ければ -1。 */
  const edge = (x: number, y: number, dx: number, dy: number, max: number): number => {
    let ref = 1; let n = 0;
    for (; n < max; n++) {
      const l = luma(x + dx * n, y + dy * n); const l2 = luma(x + dx * (n + 1), y + dy * (n + 1));
      if (l < 0) return n > 0 ? -1 : 0;
      if (n > 0 && l > ref + 0.12 && l2 > ref + 0.12) return n;
      ref = Math.min(ref, l);
      if (n === 0 && l > 0.72) return 0; // 縁取りが無い
    }
    return -1;
  };
  /** 列（行）ごとの太さ: 測れない所・太すぎる所は、測れた所の細い方の値にそろえる。 */
  const line = (n0: number, n1: number, max: number, dflt: number, f: (k: number) => number): Float32Array => {
    const out = new Float32Array(n1).fill(-1); const good: number[] = [];
    for (let k = n0; k < n1; k++) { const v = f(k); if (v >= 0 && v <= max) { out[k] = v; good.push(v); } }
    const s = good.sort((p, q) => p - q); const typ = s.length >= 3 ? s[Math.floor(s.length * 0.4)] : dflt;
    for (let k = n0; k < n1; k++) if (out[k] < 0 || out[k] > typ * 1.8 + 1) out[k] = typ;
    return out;
  };
  const lashW = line(x0, x1, H * 0.35, H * 0.14, (x) => edge(x, Math.round(top[x]), 0, 1, Math.ceil(H * 0.4)));
  const lowW = line(x0, x1, H * 0.12, 0, (x) => edge(x, Math.round(low[x]) - 1, 0, -1, Math.ceil(H * 0.14)));
  const r = Math.max(1, Math.round(W * 0.03));
  const topS = smooth(top, x0, x1, r); const lowS = smooth(low, x0, x1, r);
  const lash = new Float32Array(w); const lower = new Float32Array(w);
  for (let x = x0; x < x1; x++) { lash[x] = top[x] + lashW[x]; lower[x] = low[x] - lowW[x]; }
  const lashS = smooth(lash, x0, x1, r); const lowerS = smooth(lower, x0, x1, r);
  for (let x = 0; x < w; x++) {
    const k = Math.min(x1 - 1, Math.max(x0, x));
    topS[x] = topS[k]; lowS[x] = lowS[k];
    lashS[x] = Math.min(lashS[k], lowS[k]); lowerS[x] = Math.min(lowS[k], Math.max(lashS[x], lowerS[k]));
  }

  // 左右の縁取り（行ごと）
  const L0 = new Float32Array(h).fill(x0); const R0 = new Float32Array(h).fill(x1);
  for (let y = y0; y < y1; y++) {
    let a = x0; while (a < x1 && luma(a, y) < 0) a++;
    let b = x1 - 1; while (b > a && luma(b, y) < 0) b--;
    if (b > a) { L0[y] = a; R0[y] = b + 1; }
  }
  const sideMax = Math.ceil(W * 0.3);
  const lw = line(y0, y1, W * 0.28, W * 0.04, (y) => edge(L0[y], y, 1, 0, sideMax));
  const rw = line(y0, y1, W * 0.28, W * 0.04, (y) => edge(R0[y] - 1, y, -1, 0, sideMax));
  const left = new Float32Array(h); const right = new Float32Array(h);
  for (let y = y0; y < y1; y++) { left[y] = L0[y] + lw[y]; right[y] = R0[y] - rw[y]; }
  const rr = Math.max(1, Math.round(H * 0.03));
  const leftS = smooth(left, y0, y1, rr); const rightS = smooth(right, y0, y1, rr);
  for (let y = 0; y < h; y++) { const k = Math.min(y1 - 1, Math.max(y0, y)); leftS[y] = leftS[k]; rightS[y] = Math.max(leftS[k], rightS[k]); }

  if (iris) {
    const c = Math.min(w - 1, Math.max(0, Math.round((iris.x0 + iris.x1) / 2)));
    iris.y0 = lashS[c];
    let y = Math.min(h - 1, Math.ceil(lowerS[c]) - 1);
    while (y > iris.y0 && at(c, y) === 'white') y--;
    iris.y1 = Math.max(iris.y0 + H * 0.2, y + 1);
  }
  return { x0, x1, y0, y1, top: topS, lash: lashS, lower: lowerS, low: lowS, left: leftS, right: rightS, iris };
}

const lookup = (a: Float32Array, x: number): number => {
  const u = Math.min(a.length - 1, Math.max(0, x - 0.5)); const i = Math.floor(u); const f = u - i;
  return a[i] + (a[Math.min(a.length - 1, i + 1)] - a[i]) * f;
};
const ramp = (u: number): number => { const t = Math.min(1, Math.max(0, u)); return t * t * (3 - 2 * t); };

/** 下を見ると上まぶたも少し下りる量。 */
const LID_FOLLOW = 0.2;
/** 見開くときの大きさ。 */
const WIDE_X = 0.05; const WIDE_Y = 0.14;

/**
 * 目の絵の点 → 動かした点（絵の画素）。
 * 視線: 瞳は形を保って動き、白目が伸び縮みする。まぶた: まつ毛は太さを保って下り、その上に出る所は畳んで隠す（瞳はつぶれない）。
 */
export function eyeWarp(s: EyeShape, gazeX: number, gazeY: number, lid: number): (x: number, y: number) => [number, number] {
  const W = s.x1 - s.x0; const H = s.y1 - s.y0;
  const ir = s.iris;
  const my = ir ? (ir.y0 + ir.y1) / 2 : 0;
  const mL = ir ? Math.max(0, ir.x0 - lookup(s.left, my)) : 0; const mR = ir ? Math.max(0, lookup(s.right, my) - ir.x1) : 0;
  // 白目の無い目は、目ごと少し動かす。瞳は、白目の幅の 8 割弱まで（反対側へ寄り過ぎない）
  const dx = ir ? gazeX * Math.min((ir.x1 - ir.x0) * 0.42, 0.78 * (gazeX > 0 ? mR : mL)) : 0;
  const whole = ir ? 0 : gazeX * W * 0.12;
  const dy = gazeY * H * (gazeY < 0 ? 0.16 : 0.12);
  const inset = 1 + H / 40;
  const wide = Math.max(0, -lid);
  const close = lid < 0 ? 0 : Math.min(1, lid + Math.max(0, gazeY) * LID_FOLLOW * (1 - lid));
  const cx = (s.x0 + s.x1) / 2; const cy = (s.y0 + s.y1) / 2;
  return (x, y) => {
    const B = lookup(s.lash, x); const low = lookup(s.low, x); const F = Math.max(B, lookup(s.lower, x));
    let px = x + whole; let py = y;
    if (!ir) py += gazeY * H * 0.1;
    else if (dx !== 0 || dy !== 0) {
      // 窓: 縁取りの内側（にじんだ縁の画素を引き伸ばさないよう、少し内へ）
      const l = lookup(s.left, y) + inset; const r = lookup(s.right, y) - inset; const u = B + inset * 0.5; const d = F - inset;
      if (x > l && x < r && y > u && y < d) {
        // 瞳の幅と高さの中は同じだけ動かして形を保ち、外は縁取りへ向かって 0 に。上を見た瞳は、まつ毛の裏へ入る
        const wx = Math.min(1, (x - l) / Math.max(ir.x0 - l, Math.abs(dx) * 1.9), (r - x) / Math.max(r - ir.x1, Math.abs(dx) * 1.9));
        const wb = Math.min(1, (d - y) / Math.max(d - ir.y1, Math.abs(dy) * 1.8, H * 0.08));
        const wu = Math.min(1, (y - u) / (H * 0.07));
        const wt = dy > 0 ? ramp((y - u) / Math.max(1, (ir.y1 - B) * 0.45)) : wu;
        px = x + dx * wx * Math.min(1, (d - y) / (H * 0.07)) * wu;
        py = Math.max(u, y + dy * wb * wx * wt);
      }
    }
    if (close > 0) {
      const D = close * (F + (low - F) * 0.35 - B);
      py = y <= B ? py + D : Math.max(py, B + D);
    }
    if (wide > 0) { px = cx + (px - cx) * (1 + WIDE_X * wide); py = cy + (py - cy) * (1 + WIDE_Y * wide); }
    return [px, py];
  };
}
