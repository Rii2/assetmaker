// See-through の結果を整えるための画素の道具（DOM も依存も無し）。
import type { RGBAImage } from '../core/types.ts';

/** 切り詰めた絵と、キャンバスでの左上。 */
export interface Piece { image: RGBAImage; x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

/** α > th の画素の外接（キャンバスの座標）。無ければ null。 */
export function solidBox(p: Piece, th = 0): Box | null {
  const { data, width: w, height: h } = p.image;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    let k = y * w * 4 + 3, first = -1, last = -1;
    for (let x = 0; x < w; x++, k += 4) if (data[k] > th) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: p.x + x0, y: p.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function unionBoxes(list: readonly (Box | null)[]): Box | null {
  let r: Box | null = null;
  for (const b of list) {
    if (!b) continue;
    if (!r) { r = { ...b }; continue; }
    const x0 = Math.min(r.x, b.x), y0 = Math.min(r.y, b.y);
    r = { x: x0, y: y0, w: Math.max(r.x + r.w, b.x + b.w) - x0, h: Math.max(r.y + r.h, b.y + b.h) - y0 };
  }
  return r;
}

/** keep(x, y, α)（x・y は絵の中の座標）が残す画素だけの絵。何も残らなければ null。 */
export function pick(p: Piece, keep: (x: number, y: number, a: number) => boolean): Piece | null {
  const { data, width: w, height: h } = p.image;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  const on = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = data[(y * w + x) * 4 + 3];
    if (a === 0 || !keep(x, y, a)) continue;
    on[y * w + x] = 1;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const i = (y0 + y) * w + x0 + x;
    if (on[i]) out.set(data.subarray(i * 4, i * 4 + 4), (y * nw + x) * 4);
  }
  return { image: { data: out, width: nw, height: nh }, x: p.x + x0, y: p.y + y0 };
}

export interface Comp { label: number; area: number; x0: number; y0: number; x1: number; y1: number; sx: number; sy: number }
export interface Labels { ids: Int32Array; comps: Comp[] }

/** つながった塊（8 近傍・α > th）。座標は絵の中。大きい順。 */
export function components(p: Piece, th = 24): Labels {
  const { data, width: w, height: h } = p.image;
  const on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) if (data[i * 4 + 3] > th) on[i] = 1;
  return label(on, w, h);
}

export function label(on: Uint8Array, w: number, h: number): Labels {
  const ids = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const comps: Comp[] = [];
  for (let s = 0; s < ids.length; s++) {
    if (!on[s] || ids[s]) continue;
    const c: Comp = { label: comps.length + 1, area: 0, x0: w, y0: h, x1: -1, y1: -1, sx: 0, sy: 0 };
    let sp = 0;
    stack[sp++] = s;
    ids[s] = c.label;
    while (sp) {
      const i = stack[--sp];
      const x = i % w, y = (i / w) | 0;
      c.area++; c.sx += x; c.sy += y;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const j = ny * w + nx;
          if (on[j] && !ids[j]) { ids[j] = c.label; stack[sp++] = j; }
        }
      }
    }
    comps.push(c);
  }
  comps.sort((a, b) => b.area - a.area);
  return { ids, comps };
}

/** 塊ごとに振り分ける。薄い縁（どの塊でもない画素）は、いちばん近い塊（半径 r まで）に付ける。of(comp) = 行き先の番号（-1 = 捨てる）。 */
export function splitByComp(p: Piece, l: Labels, n: number, of: (c: Comp) => number, r = 4): (Piece | null)[] {
  const { width: w, height: h, data } = p.image;
  const to = new Int32Array(l.comps.length + 1).fill(-1);
  for (const c of l.comps) to[c.label] = of(c);
  // 行き先の番号 + 1（0 = 未定・-1 = 捨てる塊）を r 回だけ広げる
  let cur = new Int32Array(w * h);
  for (let i = 0; i < cur.length; i++) if (l.ids[i]) cur[i] = to[l.ids[i]] >= 0 ? to[l.ids[i]] + 1 : -1;
  for (let k = 0; k < r; k++) {
    const next = cur.slice();
    let any = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (cur[i] || data[i * 4 + 3] === 0) continue;
      const v = (x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w]);
      if (v) { next[i] = v; any = true; }
    }
    cur = next;
    if (!any) break;
  }
  return Array.from({ length: n }, (_, k) => pick(p, (x, y) => cur[y * w + x] === k + 1));
}

/** 奥 → 手前に重ねた 1 枚（アルファは乗算していない値）。 */
export function flatten(list: readonly Piece[]): Piece | null {
  const b = unionBoxes(list.map((p) => ({ x: p.x, y: p.y, w: p.image.width, h: p.image.height })));
  if (!b) return null;
  if (list.length === 1) return list[0];
  const out = new Uint8ClampedArray(b.w * b.h * 4);
  for (const p of list) {
    const { data, width: w, height: h } = p.image;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const a = data[s + 3];
      if (a === 0) continue;
      const d = ((p.y - b.y + y) * b.w + (p.x - b.x + x)) * 4;
      const ua = out[d + 3];
      if (a === 255 || ua === 0) { out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = a; continue; }
      const fa = a / 255, ba = (ua / 255) * (1 - fa), t = fa + ba;
      for (let k = 0; k < 3; k++) out[d + k] = Math.round((data[s + k] * fa + out[d + k] * ba) / t);
      out[d + 3] = Math.round(t * 255);
    }
  }
  return { image: { data: out, width: b.w, height: b.h }, x: b.x, y: b.y };
}
