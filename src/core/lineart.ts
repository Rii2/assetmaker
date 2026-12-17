import { TRANSPARENT, type Quantized } from './quantize.ts';

const INF = 1e20;

/** Squared Euclidean distance from every pixel to the nearest pixel where `src` is 1 (Felzenszwalb). */
export function distanceSq(src: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = src[i] ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float32Array(n), z = new Float32Array(n + 1), v = new Int32Array(n), g = new Float32Array(n);
  const pass = (len: number, get: (i: number) => number, set: (i: number, val: number) => void) => {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s: number;
      for (;;) {
        const p = v[k];
        s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
        if (s <= z[k] && k > 0) k--; else break;
      }
      if (s <= z[k]) { v[k] = q; z[k] = -INF; z[k + 1] = INF; continue; }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const p = v[k];
      g[q] = (q - p) * (q - p) + f[p];
    }
    for (let i = 0; i < len; i++) set(i, g[i]);
  };
  for (let x = 0; x < w; x++) pass(h, (y) => d[y * w + x], (y, val) => { d[y * w + x] = val; });
  for (let y = 0; y < h; y++) pass(w, (x) => d[y * w + x], (x, val) => { d[y * w + x] = val; });
  return d;
}

/**
 * Re-labels the thin dark pixels of `q.index` (opening of the dark mask with radius `radius`
 * removes the thick parts) with duplicated palette entries. Returns the first duplicate's index
 * (`base`), for every duplicate the colour it was copied from, and the resolved thresholds ('auto' -> numbers). `q.rgb` is extended in place
 * of a new array; `q.index` is modified.
 */
export function splitLineArt(
  q: Quantized, w: number, h: number, srcW: number, srcH: number, scale: number,
  req: { maxLightness: number | 'auto'; maxWidth: number | 'auto' },
): { base: number; source: number[]; rgb: Uint8Array; resolved: { maxLightness: number; maxWidth: number } } {
  const maxWidth = req.maxWidth === 'auto' ? Math.max(3, Math.round(Math.max(srcW, srcH) * 0.012)) : req.maxWidth;
  let maxLightness: number;
  if (req.maxLightness === 'auto') {
    const counts = new Float64Array(q.count);
    let opaque = 0;
    for (let p = 0; p < q.index.length; p++) { const c = q.index[p]; if (c !== TRANSPARENT) { counts[c]++; opaque++; } }
    let darkest = Infinity, darkestAny = Infinity;
    for (let c = 0; c < q.count; c++) {
      if (counts[c] === 0) continue;
      const L = q.lab[c * 3];
      if (L < darkestAny) darkestAny = L;
      if (counts[c] >= opaque * 0.005 && L < darkest) darkest = L;
    }
    if (!isFinite(darkest)) darkest = isFinite(darkestAny) ? darkestAny : 0;
    maxLightness = Math.min(0.35, darkest + 0.06);
  } else maxLightness = req.maxLightness;
  const resolved = { maxLightness, maxWidth };
  const radius = (maxWidth / 2) * scale;
  const dark = new Uint8Array(w * h);
  const isDark = new Uint8Array(q.count);
  for (let c = 0; c < q.count; c++) isDark[c] = q.lab[c * 3] <= maxLightness ? 1 : 0;
  let any = false;
  for (let p = 0; p < dark.length; p++) {
    const c = q.index[p];
    if (c !== TRANSPARENT && isDark[c]) { dark[p] = 1; any = true; }
  }
  const base = q.count;
  if (!any) return { base, source: [], rgb: q.rgb, resolved };

  // Erode: core = dark pixels at least `radius` away from any non-dark pixel (image border counts as dark).
  const notDark = new Uint8Array(w * h);
  for (let p = 0; p < notDark.length; p++) notDark[p] = dark[p] ? 0 : 1;
  const toEdge = distanceSq(notDark, w, h);
  const r2 = radius * radius;
  const core = new Uint8Array(w * h);
  for (let p = 0; p < core.length; p++) core[p] = dark[p] && toEdge[p] >= r2 ? 1 : 0;
  // Dilate the core back by `radius`; what the dilation does not reach is thin.
  const toCore = distanceSq(core, w, h);
  const dup = new Map<number, number>();
  const source: number[] = [];
  for (let p = 0; p < dark.length; p++) {
    if (!dark[p] || toCore[p] <= r2) continue;
    const c = q.index[p];
    let n = dup.get(c);
    if (n === undefined) { n = base + source.length; dup.set(c, n); source.push(c); }
    q.index[p] = n;
  }
  // Drop isolated specks of line (area < (maxWidth*scale)^2): give them their original colour back.
  const minArea = (maxWidth * scale) ** 2;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const comp: number[] = [];
  for (let st = 0; st < seen.length; st++) {
    if (seen[st] || q.index[st] === TRANSPARENT || q.index[st] < base) continue;
    comp.length = 0;
    let sp = 0;
    stack[sp++] = st; seen[st] = 1;
    while (sp > 0) {
      const p = stack[--sp];
      comp.push(p);
      const x = p % w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p + w < seen.length ? p + w : -1];
      for (const n of nb) if (n >= 0 && !seen[n] && q.index[n] !== TRANSPARENT && q.index[n] >= base) { seen[n] = 1; stack[sp++] = n; }
    }
    if (comp.length < minArea) for (const p of comp) q.index[p] = source[q.index[p] - base];
  }
  const rgb = new Uint8Array((base + source.length) * 3);
  rgb.set(q.rgb.subarray(0, base * 3));
  source.forEach((c, i) => rgb.set(q.rgb.subarray(c * 3, c * 3 + 3), (base + i) * 3));
  return { base, source, rgb, resolved };
}
