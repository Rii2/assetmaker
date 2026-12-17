import { rgbToOklab } from './color.ts';
import { TRANSPARENT, type Quantized } from './quantize.ts';
import type { PaletteEdits, RGB } from './types.ts';

/** Palette of the quantizer as it comes out: fixed numbering, share = pixels / opaque pixels. */
export function basePaletteOf(q: Quantized): { r: number; g: number; b: number; share: number }[] {
  const counts = new Float64Array(q.count);
  let opaque = 0;
  for (let p = 0; p < q.index.length; p++) {
    const c = q.index[p];
    if (c !== TRANSPARENT) { counts[c]++; opaque++; }
  }
  const out = [];
  for (let c = 0; c < q.count; c++) {
    out.push({ r: q.rgb[c * 3], g: q.rgb[c * 3 + 1], b: q.rgb[c * 3 + 2], share: opaque ? counts[c] / opaque : 0 });
  }
  return out;
}

const rgbKey = (c: RGB): number =>
  Number.isInteger(c.r) && Number.isInteger(c.g) && Number.isInteger(c.b) && c.r >= 0 && c.r < 256 && c.g >= 0 && c.g < 256 && c.b >= 0 && c.b < 256
    ? (c.r << 16) | (c.g << 8) | c.b
    : -1;

const clamp8 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** Default OKLab distance within which an edit colour still counts as "this palette colour". */
export const DEFAULT_MATCH_TOLERANCE = 0.05;

type RgbLike = { r: number; g: number; b: number };

/**
 * Builds a matcher for one palette: exact RGB first, otherwise the nearest palette colour in OKLab
 * if it lies within `tol` (inclusive). Returns the palette index, or -1 when nothing is close enough.
 * `tol = Infinity` means "always the nearest". Among exact duplicates the first index wins.
 */
export function makePaletteMatcher(palette: RgbLike[] | Quantized): (rgb: RGB, tol?: number) => number {
  const isQ = !Array.isArray(palette);
  const n = isQ ? (palette as Quantized).count : (palette as RgbLike[]).length;
  const labs = new Float64Array(n * 3);
  const exact = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    let r: number, g: number, b: number;
    if (isQ) {
      const q = palette as Quantized;
      r = q.rgb[i * 3]; g = q.rgb[i * 3 + 1]; b = q.rgb[i * 3 + 2];
      labs[i * 3] = q.lab[i * 3]; labs[i * 3 + 1] = q.lab[i * 3 + 1]; labs[i * 3 + 2] = q.lab[i * 3 + 2];
    } else {
      const c = (palette as RgbLike[])[i];
      r = c.r; g = c.g; b = c.b;
      rgbToOklab(r, g, b, labs, i * 3);
    }
    const key = rgbKey({ r, g, b });
    if (key >= 0 && !exact.has(key)) exact.set(key, i);
  }
  const tmp = new Float64Array(3);
  return (c, tol = DEFAULT_MATCH_TOLERANCE) => {
    const key = rgbKey(c);
    if (key >= 0) {
      const i = exact.get(key);
      if (i !== undefined) return i;
    }
    if (!(tol >= 0) || n === 0) return -1;
    if (![c.r, c.g, c.b].every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) return -1;
    rgbToOklab(c.r, c.g, c.b, tmp, 0);
    let best = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(labs[i * 3] - tmp[0], labs[i * 3 + 1] - tmp[1], labs[i * 3 + 2] - tmp[2]);
      if (d < bd) { bd = d; best = i; }
    }
    return bd <= tol ? best : -1;
  };
}

/** One-shot version of {@link makePaletteMatcher}. */
export function matchPaletteIndex(palette: RgbLike[] | Quantized, rgb: RGB, tol = DEFAULT_MATCH_TOLERANCE): number {
  return makePaletteMatcher(palette)(rgb, tol);
}

/**
 * Apply the user's palette edits to a fresh quantisation (before line-art splitting and cleanup).
 *  - merges:  pixels of `from` get the palette number of `into` (chains resolved, cycles ignored)
 *  - removes: each 4-connected component of a removed colour is given to the touching kept colour
 *             closest in OKLab (ties: longer shared border); with no kept neighbour, to the closest
 *             remaining colour overall. Does nothing if every colour would be removed.
 *  - recolors: only the displayed RGB changes. The OKLab palette is left as it was on purpose, so
 *             that every later step (cleanup, line-art detection) sees the same colours and the
 *             traced shapes stay identical.
 * Colours are matched against the quantiser's palette by exact RGB first, otherwise by the nearest
 * colour within `tolerance` in OKLab (see makePaletteMatcher), so edits survive a slightly shifted
 * palette. A merge whose from/into resolve to the same colour is ignored; removes are de-duplicated.
 * Edits that match nothing are ignored and counted. Modifies `q` in place.
 * Cost is O(w·h + colours·edits).
 */
export function applyPaletteEdits(q: Quantized, w: number, h: number, edits: PaletteEdits, tolerance = DEFAULT_MATCH_TOLERANCE): { unmatched: number } {
  let unmatched = 0;
  const k = q.count;
  const merges = edits.merges ?? [], removes = edits.removes ?? [], recolors = edits.recolors ?? [];
  const byRgb = new Map<number, number[]>();
  for (let c = 0; c < k; c++) {
    const key = (q.rgb[c * 3] << 16) | (q.rgb[c * 3 + 1] << 8) | q.rgb[c * 3 + 2];
    const list = byRgb.get(key);
    if (list) list.push(c); else byRgb.set(key, [c]);
  }
  const near = makePaletteMatcher(q);
  const find = (c: RGB): number[] | undefined => {
    const key = rgbKey(c);
    const exact = key < 0 ? undefined : byRgb.get(key);
    if (exact) return exact;
    const i = near(c, tolerance);
    return i >= 0 ? [i] : undefined;
  };
  const index = q.index;
  const n = w * h;

  // --- merges ---------------------------------------------------------------------------------
  const redirect = new Int32Array(k).fill(-1);
  const resolve = (c: number): number => { for (let i = 0; i <= k && redirect[c] >= 0; i++) c = redirect[c]; return c; };
  let anyMerge = false;
  for (const [from, into] of merges) {
    const f = find(from), t = find(into);
    if (!f || !t) { unmatched++; continue; }
    const to = resolve(t[0]);
    for (const fc of f) {
      // fc must be a chain root; `to` is a root too, so fc !== to means no cycle can form.
      if (fc === to || redirect[fc] >= 0) continue;
      redirect[fc] = to;
      anyMerge = true;
    }
  }
  if (anyMerge) {
    const map = new Uint16Array(k);
    for (let c = 0; c < k; c++) map[c] = resolve(c);
    for (let p = 0; p < n; p++) { const c = index[p]; if (c !== TRANSPARENT) index[p] = map[c]; }
  }

  // --- removes --------------------------------------------------------------------------------
  const drop = new Uint8Array(k);
  let anyDrop = false;
  for (const r of removes) {
    const f = find(r);
    if (!f) { unmatched++; continue; }
    for (const c of f) { drop[c] = 1; anyDrop = true; }
  }
  if (anyDrop) {
    const counts = new Float64Array(k);
    for (let p = 0; p < n; p++) { const c = index[p]; if (c !== TRANSPARENT) counts[c]++; }
    const alive: number[] = [];
    let dropPixels = 0;
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      if (drop[c]) dropPixels += counts[c]; else alive.push(c);
    }
    if (alive.length > 0 && dropPixels > 0) {
      const lab = q.lab;
      const d2 = (a: number, b: number) =>
        (lab[a * 3] - lab[b * 3]) ** 2 + (lab[a * 3 + 1] - lab[b * 3 + 1]) ** 2 + (lab[a * 3 + 2] - lab[b * 3 + 2]) ** 2;
      const out = index.slice(); // neighbours are read from `index`, results go to `out`
      const seen = new Uint8Array(n);
      const queue = new Int32Array(n);
      const globalBest = new Map<number, number>(); // removed colour -> nearest alive colour
      const border = new Map<number, number>();
      for (let s = 0; s < n; s++) {
        const c = index[s];
        if (seen[s] || c === TRANSPARENT || !drop[c]) continue;
        let head = 0, tail = 0;
        const base = 0;
        // queue is reused per component: pixels of this component are queue[0..tail)
        queue[tail++] = s; seen[s] = 1;
        border.clear();
        while (head < tail) {
          const p = queue[head++];
          const x = p % w;
          const visit = (q2: number) => {
            const cc = index[q2];
            if (cc === c) { if (!seen[q2]) { seen[q2] = 1; queue[tail++] = q2; } }
            else if (cc !== TRANSPARENT && !drop[cc]) border.set(cc, (border.get(cc) ?? 0) + 1);
          };
          if (x > 0) visit(p - 1);
          if (x < w - 1) visit(p + 1);
          if (p >= w) visit(p - w);
          if (p + w < n) visit(p + w);
        }
        let best = -1;
        if (border.size > 0) {
          let bd = Infinity, bc = -1;
          for (const [cc, len] of border) {
            const d = d2(c, cc);
            if (d < bd - 1e-12 || (Math.abs(d - bd) <= 1e-12 && len > bc)) { best = cc; bd = d; bc = len; }
          }
        } else {
          let g = globalBest.get(c);
          if (g === undefined) {
            let bd = Infinity;
            for (const a of alive) { const d = d2(c, a); if (d < bd) { bd = d; g = a; } }
            globalBest.set(c, g as number);
          }
          best = g as number;
        }
        for (let i = base; i < tail; i++) out[queue[i]] = best;
      }
      index.set(out);
    }
  }

  // --- recolors (display colour only; see doc comment) -----------------------------------------
  const updates: [number, number[]][] = [];
  for (const [from, to] of recolors) {
    const f = find(from);
    if (!f) { unmatched++; continue; }
    const rgb = [clamp8(to.r), clamp8(to.g), clamp8(to.b)];
    for (const c of f) updates.push([c, rgb]);
  }
  for (const [c, rgb] of updates) q.rgb.set(rgb, c * 3);

  return { unmatched };
}
