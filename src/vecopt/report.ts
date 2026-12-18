import { countNodes } from '../core/optimize.ts';
import type { VectorImage } from '../core/types.ts';
import type { Renderer } from '../export/render.ts';
import { toSVG, type ExportOptions } from '../export/vector.ts';
import { DIFF_WARN, type OptimizeDiff, type OptimizeReport, type VectorSize } from './types.ts';

const enc = new TextEncoder();

/** 節点・図形の数と、toSVG の出力の UTF-8 バイト数。 */
export function measure(v: VectorImage, eo: ExportOptions): VectorSize {
  return { nodes: countNodes(v), shapes: v.shapes.length, bytes: enc.encode(toSVG(v, eo)).length };
}

export function buildReport(before: VectorImage, after: VectorImage, removed: OptimizeReport['removed'], eo: ExportOptions, ms: number): OptimizeReport {
  return { before: measure(before, eo), after: measure(after, eo), removed, ms };
}

/**
 * 最適化の前後を同じ大きさ（長辺 maxSide）で描いて比べる。
 * 画素の差 = 白の上に重ねた色と黒の上に重ねた色の、RGB 各チャンネルの差の最大（透明と不透明の差も拾う）。
 * mean = その平均・p99 = 99 パーセンタイル・changed = 差が 24 を超えた画素の割合。
 */
export async function diffVectors(a: VectorImage, b: VectorImage, render: Renderer, maxSide = 512): Promise<OptimizeDiff> {
  const long = Math.max(a.width, a.height, b.width, b.height, 1);
  const scale = Math.min(4, maxSide / long);
  const [ia, ib] = [await render(a.shapes, a.width, a.height, scale), await render(b.shapes, b.width, b.height, scale)];
  if (ia.width !== ib.width || ia.height !== ib.height) {
    return { mean: 255, p99: 255, changed: 1, warn: `形が変わっています（${(100).toFixed(1)}%）` };
  }
  const n = ia.width * ia.height;
  const hist = new Uint32Array(256);
  let sum = 0, changed = 0;
  const A = ia.data, B = ib.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const aa = A[o + 3] / 255, ab = B[o + 3] / 255;
    let d = 0;
    for (let c = 0; c < 3; c++) {
      const pa = A[o + c] * aa, pb = B[o + c] * ab;
      // 黒の上: premultiplied の差。白の上: premultiplied + (1 - alpha) * 255 の差。
      const dBlack = Math.abs(pa - pb);
      const dWhite = Math.abs(pa + (1 - aa) * 255 - (pb + (1 - ab) * 255));
      const m = dBlack > dWhite ? dBlack : dWhite;
      if (m > d) d = m;
    }
    const di = d > 255 ? 255 : Math.round(d);
    hist[di]++;
    sum += d;
    if (d > 24) changed++;
  }
  const mean = n ? sum / n : 0;
  let p99 = 0;
  if (n) {
    const target = Math.ceil(n * 0.99);
    let acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) { p99 = v; break; } }
  }
  const frac = n ? changed / n : 0;
  const warn = frac > DIFF_WARN.changed ? `形が変わっています（${(frac * 100).toFixed(1)}%）` : mean > DIFF_WARN.mean ? `色合いが変わっています（差 ${mean.toFixed(1)}）` : null;
  return { mean, p99, changed: frac, warn };
}
