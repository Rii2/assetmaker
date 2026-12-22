// 色分けの重ね絵（Phase 6・契約 §3.4）。DOM なし・Node でも動く。
import type { RGBAImage } from '../core/types.ts';
import { isEmptyMask } from './mask.ts';
import type { OverlayOptions, PartMask, PartsState } from './types.ts';

const SOLO_BASE = [0x10, 0x10, 0x14];
const SOLO_ALPHA = 0.72;
const OUTLINE_PX = 2;
const OUTLINE_ALPHA = 0.95;

function hexRgb(c: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [128, 128, 128];
}

/** 出力の大きさ（maxPixels を超えるときは縮める）。 */
export function overlaySize(width: number, height: number, maxPixels: number): { w: number; h: number } {
  const n = width * height;
  if (n <= maxPixels) return { w: width, h: height };
  const f = Math.sqrt(maxPixels / n);
  return { w: Math.max(1, Math.floor(width * f)), h: Math.max(1, Math.floor(height * f)) };
}

/** 出力画素 (ox, oy) が引く元画素の座標。 */
const srcOf = (o: number, outSize: number, srcSize: number) => Math.min(srcSize - 1, Math.floor(((o + 0.5) * srcSize) / outSize));

/** 出力の解像度でのパーツのマスク（0..255）。外接矩形 + 余白の窓。 */
function maskWindow(pm: PartMask, W: number, H: number, w: number, h: number, pad: number): { x0: number; y0: number; ww: number; wh: number; data: Uint8Array } | null {
  if (isEmptyMask(pm)) return null;
  // 元の座標の矩形 → 出力の座標
  const ox0 = Math.max(0, Math.floor((pm.x * w) / W) - pad), oy0 = Math.max(0, Math.floor((pm.y * h) / H) - pad);
  const ox1 = Math.min(w, Math.ceil(((pm.x + pm.width) * w) / W) + pad), oy1 = Math.min(h, Math.ceil(((pm.y + pm.height) * h) / H) + pad);
  const ww = ox1 - ox0, wh = oy1 - oy0;
  if (ww <= 0 || wh <= 0) return null;
  const data = new Uint8Array(ww * wh);
  for (let y = 0; y < wh; y++) {
    const sy = srcOf(oy0 + y, h, H) - pm.y;
    if (sy < 0 || sy >= pm.height) continue;
    for (let x = 0; x < ww; x++) {
      const sx = srcOf(ox0 + x, w, W) - pm.x;
      if (sx < 0 || sx >= pm.width) continue;
      data[y * ww + x] = pm.data[sy * pm.width + sx];
    }
  }
  return { x0: ox0, y0: oy0, ww, wh, data };
}

/** 非乗算・ストレートアルファの source-over。 */
function over(out: Uint8ClampedArray, o: number, r: number, g: number, b: number, a: number): void {
  if (a <= 0) return;
  const da = out[o + 3] / 255;
  const oa = a + da * (1 - a);
  out[o] = (r * a + out[o] * da * (1 - a)) / oa;
  out[o + 1] = (g * a + out[o + 1] * da * (1 - a)) / oa;
  out[o + 2] = (b * a + out[o + 2] * da * (1 - a)) / oa;
  out[o + 3] = oa * 255;
}

export function renderOverlay(s: PartsState, alpha: Uint8Array, o: OverlayOptions, activeId: string | null, maxPixels = 4_000_000): RGBAImage | null {
  const W = s.width, H = s.height;
  if (o.mode === 'none' || s.parts.length === 0 || W <= 0 || H <= 0) return null;
  const { w, h } = overlaySize(W, H, maxPixels);
  const out = new Uint8ClampedArray(w * h * 4);
  const active = activeId ? s.parts.find((p) => p.id === activeId) : undefined;

  if (o.mode === 'solo') {
    if (!active) return null;
    const win = maskWindow(active.mask, W, H, w, h, 0);
    // まず全面を覆い、パーツの中を抜く
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        out[p] = SOLO_BASE[0]; out[p + 1] = SOLO_BASE[1]; out[p + 2] = SOLO_BASE[2];
        let cover = SOLO_ALPHA;
        if (win && y >= win.y0 && y < win.y0 + win.wh && x >= win.x0 && x < win.x0 + win.ww) {
          const m = win.data[(y - win.y0) * win.ww + (x - win.x0)] / 255;
          cover *= 1 - m;
        }
        out[p + 3] = Math.round(cover * 255);
      }
    }
    // 隠れていた所の絵も見せる（AI で全部分けたパーツ）
    const L = active.layer;
    if (L) for (let y = 0; y < h; y++) {
      const ly = srcOf(y, h, H) - L.y;
      if (ly < 0 || ly >= L.image.height) continue;
      for (let x = 0; x < w; x++) {
        const lx = srcOf(x, w, W) - L.x;
        if (lx < 0 || lx >= L.image.width) continue;
        const li = ly * L.image.width + lx, d = L.image.data;
        if (L.visible[li] >= 128 || d[li * 4 + 3] === 0) continue;
        const la = d[li * 4 + 3] / 255, p = (y * w + x) * 4, under = (out[p + 3] / 255) * (1 - la), oa = la + under;
        for (let k = 0; k < 3; k++) out[p + k] = (d[li * 4 + k] * la + out[p + k] * under) / oa;
        out[p + 3] = Math.round(oa * 255);
      }
    }
    return { data: out, width: w, height: h };
  }

  // tint: 奥から手前へ
  const op = Math.max(0, Math.min(1, o.opacity));
  for (let i = s.parts.length - 1; i >= 0; i--) {
    const part = s.parts[i];
    if (!part.visible) continue;
    const win = maskWindow(part.mask, W, H, w, h, 0);
    if (!win) continue;
    const [r, g, b] = hexRgb(part.color);
    for (let y = 0; y < win.wh; y++) {
      const sy = srcOf(win.y0 + y, h, H);
      for (let x = 0; x < win.ww; x++) {
        const m = win.data[y * win.ww + x];
        if (m === 0) continue;
        if (alpha[sy * W + srcOf(win.x0 + x, w, W)] === 0) continue;
        over(out, ((win.y0 + y) * w + win.x0 + x) * 4, r, g, b, (m / 255) * op);
      }
    }
  }
  if (active && !isEmptyMask(active.mask)) {
    const win = maskWindow(active.mask, W, H, w, h, OUTLINE_PX + 1);
    if (win) {
      const [r, g, b] = hexRgb(active.color);
      const { ww, wh, data } = win;
      // 内側の縁 2 画素: 4 近傍で OUTLINE_PX 画素以内に「外」がある画素
      const inside = new Uint8Array(ww * wh);
      for (let i = 0; i < inside.length; i++) inside[i] = data[i] >= 128 ? 1 : 0;
      let cur = inside;
      for (let step = 0; step < OUTLINE_PX; step++) {
        const next = new Uint8Array(cur.length);
        for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) {
          const i = y * ww + x;
          if (!cur[i]) continue;
          if (x > 0 && x < ww - 1 && y > 0 && y < wh - 1 && cur[i - 1] && cur[i + 1] && cur[i - ww] && cur[i + ww]) next[i] = 1;
        }
        cur = next;
      }
      for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) {
        const i = y * ww + x;
        if (inside[i] && !cur[i]) {
          const p = ((win.y0 + y) * w + win.x0 + x) * 4;
          out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = Math.round(OUTLINE_ALPHA * 255);
        }
      }
    }
  }
  return { data: out, width: w, height: h };
}
