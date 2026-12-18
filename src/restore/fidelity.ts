import { rgbToOklab } from '../core/color.ts';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import type { FidelityReport } from './types.ts';

/** warn にする境目（Real-CUGAN / Real-ESRGAN の実出力と、わざと壊した版を測って決めた値。2026-12-18）。 */
export const FIDELITY_LIMITS = {
  deltaEMean: 1.5,
  deltaEP99: 6.0,
  edgeMissing: 0.06,
  edgeNew: 0.02,
  alphaDiff: 0.02,
};
/** 比べる画素の最小アルファ（両方がこれ以上のときだけ色を比べる）。 */
const OPAQUE = 200;
/** 輪郭とみなす明るさ（OKLab L・0..1）の勾配。 */
const EDGE_T = 0.05;

export interface FidelityMetrics {
  deltaEMean: number;
  deltaEP99: number;
  edgeMissing: number;
  edgeNew: number;
  alphaDiff: number;
}

function lightness(img: RGBAImage): Float32Array {
  const n = img.width * img.height;
  const L = new Float32Array(n);
  const tmp = new Float32Array(3);
  const d = img.data;
  let pr = -1, pg = -1, pb = -1, pl = 0;
  for (let i = 0; i < n; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    if (r !== pr || g !== pg || b !== pb) {
      rgbToOklab(r, g, b, tmp, 0);
      pl = tmp[0]; pr = r; pg = g; pb = b;
    }
    L[i] = pl;
  }
  return L;
}

/** 明るさの Sobel で輪郭の地図（1 = 輪郭）。 */
function edgeMap(L: Float32Array, w: number, h: number): Uint8Array {
  const e = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w, y1 = y * w, y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - 1), xb = Math.min(w - 1, x + 1);
      const gx = (L[y0 + xb] + 2 * L[y1 + xb] + L[y2 + xb]) - (L[y0 + xa] + 2 * L[y1 + xa] + L[y2 + xa]);
      const gy = (L[y2 + xa] + 2 * L[y2 + x] + L[y2 + xb]) - (L[y0 + xa] + 2 * L[y0 + x] + L[y0 + xb]);
      if (Math.hypot(gx, gy) / 4 > EDGE_T) e[y * w + x] = 1;
    }
  }
  return e;
}

/** 1px 膨らませる（3×3）。 */
function dilate(e: Uint8Array, w: number, h: number): Uint8Array {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      t[i] = e[i] | (x > 0 ? e[i - 1] : 0) | (x < w - 1 ? e[i + 1] : 0);
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      o[i] = t[i] | (y > 0 ? t[i - w] : 0) | (y < h - 1 ? t[i + w] : 0);
    }
  return o;
}

const BINS = 20000; // 0.01 刻み・0..200
export function computeMetrics(original: RGBAImage, restored: RGBAImage): { metrics: FidelityMetrics; dE: Float32Array; small: RGBAImage } {
  const { width: w, height: h } = original;
  const small = restored.width === w && restored.height === h ? restored : resize(restored, w, h);
  const n = w * h;
  const a = original.data, b = small.data;
  const dE = new Float32Array(n);
  const hist = new Uint32Array(BINS + 1);
  const la = new Float32Array(3), lb = new Float32Array(3);
  let sum = 0, cnt = 0, aSum = 0;
  let pa = -1, pb = -1;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    aSum += Math.abs(a[o + 3] - b[o + 3]);
    if (a[o + 3] < OPAQUE || b[o + 3] < OPAQUE) continue;
    const ka = (a[o] << 16) | (a[o + 1] << 8) | a[o + 2];
    const kb = (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
    if (ka !== pa) { rgbToOklab(a[o], a[o + 1], a[o + 2], la, 0); pa = ka; }
    if (kb !== pb) { rgbToOklab(b[o], b[o + 1], b[o + 2], lb, 0); pb = kb; }
    const d = 100 * Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
    dE[i] = d;
    sum += d; cnt++;
    hist[Math.min(BINS, Math.round(d * 100))]++;
  }
  let p99 = 0;
  if (cnt > 0) {
    const target = cnt * 0.99;
    let acc = 0;
    for (let k = 0; k <= BINS; k++) {
      acc += hist[k];
      if (acc >= target) { p99 = k / 100; break; }
    }
  }
  const ea = edgeMap(lightness(original), w, h);
  const eb = edgeMap(lightness(small), w, h);
  const da = dilate(ea, w, h), db = dilate(eb, w, h);
  let na = 0, miss = 0, nb = 0, add = 0;
  for (let i = 0; i < n; i++) {
    if (ea[i]) { na++; if (!db[i]) miss++; }
    if (eb[i]) { nb++; if (!da[i]) add++; }
  }
  return {
    metrics: {
      deltaEMean: cnt ? sum / cnt : 0,
      deltaEP99: p99,
      edgeMissing: na ? miss / na : 0,
      edgeNew: nb ? add / nb : 0,
      alphaDiff: aSum / 255 / n,
    },
    dE,
    small,
  };
}

export function judge(m: FidelityMetrics): FidelityReport {
  const L = FIDELITY_LIMITS;
  const reasons: string[] = [];
  if (m.deltaEMean > L.deltaEMean) reasons.push('色が元画像からずれています');
  else if (m.deltaEP99 > L.deltaEP99) reasons.push('一部の色が大きくずれています');
  if (m.edgeMissing > L.edgeMissing) reasons.push('元の輪郭が失われています');
  if (m.edgeNew > L.edgeNew) reasons.push('輪郭が描き足されています');
  if (m.alphaDiff > L.alphaDiff) reasons.push('透明部分が元と合いません');
  return { verdict: reasons.length ? 'warn' : 'ok', ...m, reasons };
}

/** 差が小さい所は透明・黄→赤の熱の色（元画像と同じ大きさ）。 */
export function makeHeatmap(dE: Float32Array, w: number, h: number): RGBAImage {
  const out = new Uint8ClampedArray(w * h * 4);
  const lo = 1.5, hi = 10;
  for (let i = 0; i < dE.length; i++) {
    const d = dE[i];
    if (d <= lo) continue;
    const t = Math.min(1, (d - lo) / (hi - lo));
    out[i * 4] = 255;
    out[i * 4 + 1] = 220 * (1 - t);
    out[i * 4 + 2] = 0;
    out[i * 4 + 3] = 90 + 150 * t;
  }
  return { data: out, width: w, height: h };
}

/** 結果を元の大きさに縮めて元画像と比べる。 */
export function checkFidelity(original: RGBAImage, restored: RGBAImage): { report: FidelityReport; heatmap: RGBAImage } {
  const { metrics, dE } = computeMetrics(original, restored);
  return { report: judge(metrics), heatmap: makeHeatmap(dE, original.width, original.height) };
}
