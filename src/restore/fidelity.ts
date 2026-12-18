import { rgbToOklab } from '../core/color.ts';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import type { FidelityReport } from './types.ts';

/**
 * warn にする境目。実出力（Real-CUGAN 2×/4×・Real-ESRGAN anime 4×・Mitchell のみ）と、わざと壊した版を、
 * 白背景・透明背景の 6 枚（650px 以下の全体画像）で測って決めた（2026-12-18・表は報告と tests/restore.test.ts）。
 * 各しきい値は、良好側の最大と、その指標が担当する注意側の最小の幾何平均（どちらにも 1.5 倍以上の開き）。
 *   色の平均      良好 ≤ 0.70   色ずらし ≥ 1.74
 *   色の最大域    良好 ≤ 6.56   強いシャープ・輪郭太らせ ≥ 16.9
 *   欠け          良好 ≤ 0.46%  ぼかし ≥ 2.7%
 *   描き足し      良好 ≤ 0.70%  ノイズ ≥ 11.5%
 *   アルファ差    良好 ≤ 0.08%  透明を失う ≥ 50%
 */
export const FIDELITY_LIMITS = {
  deltaEMean: 1.1,
  deltaEP99: 10.5,
  edgeMissing: 0.012,
  edgeNew: 0.03,
  alphaDiff: 0.02,
};
/** 比べる画素の最小アルファ（両方がこれ以上のときだけ色を比べる）。 */
const OPAQUE = 200;
/** 輪郭とみなす明るさ（OKLab L・0..1）の勾配。 */
export const EDGE_T = 0.05;
/**
 * 輪郭の「あり・なし」は 2 段で決める（ヒステリシス）。
 * 描き足し = 結果に EDGE_T 以上の勾配があり、元の 1px 以内に EDGE_T × EDGE_LOW 以上の勾配が無い。
 * 欠け = 元に EDGE_T 以上の勾配があり、結果の 1px 以内の最大勾配が元の EDGE_KEEP 倍に届かない（消えた・なまった）。
 * 絶対値 1 本だと、元 0.048・結果 0.052 のような境目すれすれの弱い模様（毛並み・紙の質感）が全部「描き足し」になる。
 */
export const EDGE_LOW = 0.5;
/** 元の輪郭がこの割合より弱くなったら「欠け」（ぼかし・なまりを拾う。輪郭の有無だけだと、ぼかした絵が「輪郭は残っている」になる）。 */
export const EDGE_KEEP = 0.7;

export interface FidelityMetrics {
  deltaEMean: number;
  deltaEP99: number;
  edgeMissing: number;
  edgeNew: number;
  alphaDiff: number;
}

/**
 * 整数倍の画像を、箱平均で (w, h) に縮める。追加のバッファは出力 1 枚分だけ（Float32 の複製を作らない）。
 * RGB はアルファで重みを付けて平均する（透明画素の RGB が縁へ漏れない）。整数倍でなければ resize に任せる。
 */
export function boxDownscale(src: RGBAImage, w: number, h: number): RGBAImage {
  if (src.width === w && src.height === h) return src;
  const k = src.width / w;
  if (!Number.isInteger(k) || src.height !== h * k) return resize(src, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const d = src.data, sw = src.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0, pr = 0, pg = 0, pb = 0;
      for (let dy = 0; dy < k; dy++) {
        let o = ((y * k + dy) * sw + x * k) * 4;
        for (let dx = 0; dx < k; dx++, o += 4) {
          const al = d[o + 3];
          a += al;
          r += d[o] * al; g += d[o + 1] * al; b += d[o + 2] * al;
          pr += d[o]; pg += d[o + 1]; pb += d[o + 2];
        }
      }
      const q = (y * w + x) * 4, kk = k * k;
      if (a > 0) { out[q] = r / a; out[q + 1] = g / a; out[q + 2] = b / a; }
      else { out[q] = pr / kk; out[q + 1] = pg / kk; out[q + 2] = pb / kk; }
      out[q + 3] = a / kk;
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * 明るさ（OKLab L・0..1）。アルファで中間の灰色（0.5）へ寄せて合成する。
 * 透明画素の RGB（白でも黒でも任意）は結果に効かない・輪郭の位置はアルファの形だけで決まる。
 */
export function lightness(img: RGBAImage): Float32Array {
  const n = img.width * img.height;
  const L = new Float32Array(n);
  const tmp = new Float32Array(3);
  const d = img.data;
  let pr = -1, pg = -1, pb = -1, pl = 0;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3];
    if (a === 0) { L[i] = 0.5; continue; }
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    if (r !== pr || g !== pg || b !== pb) {
      rgbToOklab(r, g, b, tmp, 0);
      pl = tmp[0]; pr = r; pg = g; pb = b;
    }
    L[i] = a === 255 ? pl : 0.5 + (pl - 0.5) * (a / 255);
  }
  return L;
}

/** 明るさの Sobel の大きさ（/4 で 0..1 の勾配に正規化）。 */
export function gradient(L: Float32Array, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w, y1 = y * w, y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - 1), xb = Math.min(w - 1, x + 1);
      const gx = (L[y0 + xb] + 2 * L[y1 + xb] + L[y2 + xb]) - (L[y0 + xa] + 2 * L[y1 + xa] + L[y2 + xa]);
      const gy = (L[y2 + xa] + 2 * L[y2 + x] + L[y2 + xb]) - (L[y0 + xa] + 2 * L[y0 + x] + L[y0 + xb]);
      g[y * w + x] = Math.hypot(gx, gy) / 4;
    }
  }
  return g;
}

/** 3×3 の最大値（1px の許容）。 */
export function max3(g: Float32Array, w: number, h: number): Float32Array {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      t[i] = Math.max(g[i], x > 0 ? g[i - 1] : 0, x < w - 1 ? g[i + 1] : 0);
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      o[i] = Math.max(t[i], y > 0 ? t[i - w] : 0, y < h - 1 ? t[i + w] : 0);
    }
  return o;
}

const BINS = 20000; // 0.01 刻み・0..200
export function computeMetrics(original: RGBAImage, restored: RGBAImage): { metrics: FidelityMetrics; dE: Float32Array; small: RGBAImage } {
  const { width: w, height: h } = original;
  const small = boxDownscale(restored, w, h);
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
  const ga = gradient(lightness(original), w, h), gb = gradient(lightness(small), w, h);
  const ma = max3(ga, w, h), mb = max3(gb, w, h);
  const low = EDGE_T * EDGE_LOW;
  let na = 0, miss = 0, nb = 0, add = 0;
  for (let i = 0; i < n; i++) {
    if (ga[i] >= EDGE_T) { na++; if (mb[i] < ga[i] * EDGE_KEEP) miss++; }
    if (gb[i] >= EDGE_T) { nb++; if (ma[i] < low) add++; }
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
  if (m.edgeMissing > L.edgeMissing) reasons.push('元の輪郭が弱まっています');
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
