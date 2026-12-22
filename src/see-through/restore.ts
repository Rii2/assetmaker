// 分けたレイヤーを、元の絵の大きさと画素に合わせ直す。
//   See-through は長辺 1280 などに縮めて描き直すので、そのままだと線がぼけ、色も少し変わる。
//   見えている所は元の絵の画素に戻し、隠れていた所だけ AI の描いた絵を使う。全部を重ね戻すと、元の絵と一致する。
// DOM も依存も無し。契約: docs/assetmaker/autosplit-contract.md §3。
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { label, type Box, type Piece } from './pixels.ts';

export interface RestoreLayer extends Piece { name: string }
export interface RestoredLayer extends RestoreLayer {
  /** 重ね戻したときに、この層が見えている割合（0..255・image と同じ大きさ）。08 パーツのマスクになる。 */
  visible: Uint8Array;
  /** AI が取りこぼした所から作った層。 */
  leftover?: boolean;
}

/** See-through の正方形のキャンバス（余白つき）→ 元の絵。本家の center_square_pad_resize の逆。 */
export function squareToOriginal(size: number, width: number, height: number): { scale: number; dx: number; dy: number } {
  const side = Math.max(width, height);
  return { scale: side / size, dx: -Math.floor((side - width) / 2), dy: -Math.floor((side - height) / 2) };
}

/** 1 枚を元の絵の座標へ。拡大するときは、ぼけた縁のアルファを少し締める。キャンバスの外は切る。 */
export function placeLayer(p: Piece, m: { scale: number; dx: number; dy: number }, width: number, height: number): Piece | null {
  const x0 = p.x * m.scale + m.dx, y0 = p.y * m.scale + m.dy;
  const X = Math.floor(x0), Y = Math.floor(y0);
  const w = Math.max(1, Math.round(x0 + p.image.width * m.scale) - X), h = Math.max(1, Math.round(y0 + p.image.height * m.scale) - Y);
  const img = m.scale === 1 ? p.image : resize(p.image, w, h);
  const cx0 = Math.max(0, X), cy0 = Math.max(0, Y), cx1 = Math.min(width, X + img.width), cy1 = Math.min(height, Y + img.height);
  if (cx1 <= cx0 || cy1 <= cy0) return null;
  const cw = cx1 - cx0, ch = cy1 - cy0;
  const out = new Uint8ClampedArray(cw * ch * 4);
  const gain = Math.min(3, Math.max(1, m.scale));
  for (let y = 0; y < ch; y++) {
    const s = ((cy0 - Y + y) * img.width + (cx0 - X)) * 4;
    out.set(img.data.subarray(s, s + cw * 4), y * cw * 4);
  }
  if (gain > 1.15) for (let i = 3; i < out.length; i += 4) { const a = out[i]; if (a > 0 && a < 255) out[i] = Math.round((a - 127.5) * gain + 127.5); }
  return { image: { data: out, width: cw, height: ch }, x: cx0, y: cy0 };
}

/** 取りこぼしを、近くの層へ入れる距離（長辺に対する割合）。 */
const REACH = 0.012;
/** 取りこぼしの塊が、被写体のこの割合より大きければ別の層にする。 */
const LEFTOVER_SHARE = 0.0008;

export interface RestoreOptions {
  /** 取りこぼした大きな塊の名前（位置から決める）。null なら近くの層へ入れる。 */
  leftoverName?: (box: Box, figure: Box) => string | null;
  signal?: { readonly aborted: boolean };
}

/**
 * layers = 手前から順（元の絵の座標）。original = 元の絵（同じキャンバス）。
 * 元の絵に透明な所があれば、アルファも元の絵に合わせる（輪郭の外は 0・取りこぼしは近くの層か新しい層へ）。
 * 透明な所が無い絵（背景つき）は、AI の描いた形をそのまま使い、色だけを合わせる。
 */
export function restoreLayers(layers: readonly RestoreLayer[], original: RGBAImage, o: RestoreOptions = {}): RestoredLayer[] {
  const { width: W, height: H, data: src } = original;
  const N = W * H;
  let transparent = 0;
  for (let i = 3; i < src.length; i += 4) if (src[i] < 8) transparent++;
  const cutout = transparent > N * 0.005;

  // 層を少し広い窓に置き直す（近くの取りこぼしを受けられるように）
  const reach = Math.max(2, Math.round(Math.max(W, H) * REACH));
  const L = layers.map((l) => {
    const x0 = Math.max(0, l.x - (cutout ? reach : 0)), y0 = Math.max(0, l.y - (cutout ? reach : 0));
    const x1 = Math.min(W, l.x + l.image.width + (cutout ? reach : 0)), y1 = Math.min(H, l.y + l.image.height + (cutout ? reach : 0));
    const w = Math.max(0, x1 - x0), h = Math.max(0, y1 - y0);
    const rgb = new Uint8ClampedArray(w * h * 3), a = new Uint8Array(w * h);
    for (let y = 0; y < l.image.height; y++) {
      const gy = l.y + y;
      if (gy < y0 || gy >= y1) continue;
      for (let x = 0; x < l.image.width; x++) {
        const gx = l.x + x;
        if (gx < x0 || gx >= x1) continue;
        const s = (y * l.image.width + x) * 4, d = (gy - y0) * w + gx - x0;
        a[d] = l.image.data[s + 3];
        rgb[d * 3] = l.image.data[s]; rgb[d * 3 + 1] = l.image.data[s + 1]; rgb[d * 3 + 2] = l.image.data[s + 2];
      }
    }
    return { name: l.name, x: x0, y: y0, w, h, rgb, a, vis: new Uint8Array(w * h), leftover: false };
  });
  type Lay = (typeof L)[number];

  // 1. 取りこぼし（被写体なのに、どの層も覆っていない所）
  if (cutout && L.length > 0) {
    const owner = new Int16Array(N).fill(-1); // いちばん見えている層
    const miss = new Uint8Array(N);
    const best = new Float32Array(N);
    const through = new Float32Array(N).fill(1);
    L.forEach((l, k) => {
      for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
        const v = l.a[y * l.w + x] / 255;
        if (v <= 0) continue;
        const g = (l.y + y) * W + l.x + x;
        const wgt = v * through[g];
        through[g] *= 1 - v;
        if (wgt > best[g]) { best[g] = wgt; owner[g] = k; }
      }
    });
    let figure = 0, missing = 0;
    for (let g = 0; g < N; g++) {
      const t = src[g * 4 + 3];
      if (t >= 128) figure++;
      // 薄い縁や影も、足りなければ取りこぼし（4 以下はごみ）
      if (t > 4 && (1 - through[g]) * 255 < t * 0.5) { miss[g] = 1; missing++; owner[g] = -1; }
    }
    if (missing > 0) {
      const spread = (own: Int16Array, steps: number): void => {
        let front: number[] = [];
        for (let g = 0; g < N; g++) if (miss[g] && own[g] < 0) {
          const x = g % W;
          if ((x > 0 && own[g - 1] >= 0) || (x < W - 1 && own[g + 1] >= 0) || (g >= W && own[g - W] >= 0) || (g < N - W && own[g + W] >= 0)) front.push(g);
        }
        for (let s = 0; s < steps && front.length; s++) {
          const set: [number, number][] = [];
          for (const g of front) {
            if (own[g] >= 0) continue;
            const x = g % W;
            const v = x > 0 && own[g - 1] >= 0 ? own[g - 1] : x < W - 1 && own[g + 1] >= 0 ? own[g + 1] : g >= W && own[g - W] >= 0 ? own[g - W] : g < N - W ? own[g + W] : -1;
            if (v >= 0) set.push([g, v]);
          }
          const next: number[] = [], done: number[] = [];
          for (const [g, v] of set) {
            if (own[g] >= 0) continue; // 同じ画素が何度も並ぶことがある
            own[g] = v;
            done.push(g);
          }
          for (const g of done) {
            const x = g % W;
            if (x > 0 && miss[g - 1] && own[g - 1] < 0) next.push(g - 1);
            if (x < W - 1 && miss[g + 1] && own[g + 1] < 0) next.push(g + 1);
            if (g >= W && miss[g - W] && own[g - W] < 0) next.push(g - W);
            if (g < N - W && miss[g + W] && own[g + W] < 0) next.push(g + W);
          }
          front = next;
        }
      };
      spread(owner, reach);
      // まだ残った芯 = 大きな取りこぼし。塊ごとに、広ければ新しい層にする（まわりの縁も取り返す）
      const core = new Uint8Array(N);
      let any = false;
      for (let g = 0; g < N; g++) if (miss[g] && owner[g] < 0) { core[g] = 1; any = true; }
      if (any) {
        const lab = label(core, W, H);
        const fb = figureBox(src, W, H);
        const made = new Map<string, number>();
        for (const c of lab.comps) {
          if (c.area < Math.max(24, figure * LEFTOVER_SHARE)) break; // 大きい順
          const box: Box = { x: c.x0, y: c.y0, w: c.x1 - c.x0 + 1, h: c.y1 - c.y0 + 1 };
          const name = o.leftoverName ? o.leftoverName(box, fb) : null;
          if (name === null) continue;
          let k = made.get(name);
          if (k === undefined) {
            k = L.length;
            made.set(name, k);
            L.push({ name, x: 0, y: 0, w: 0, h: 0, rgb: new Uint8ClampedArray(0), a: new Uint8Array(0), vis: new Uint8Array(0), leftover: true });
          }
          for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (lab.ids[y * W + x] === c.label) owner[y * W + x] = k;
        }
        if (made.size) {
          // 縁: 新しい層から reach だけ、近くの層へ入れた取りこぼしを取り返す
          const back = new Int16Array(N).fill(-1);
          const first = Math.min(...made.values());
          for (let g = 0; g < N; g++) if (miss[g] && owner[g] >= first) back[g] = owner[g];
          spread(back, reach + 1);
          for (let g = 0; g < N; g++) if (back[g] >= 0) owner[g] = back[g];
        }
        spread(owner, Math.max(W, H)); // 小さい芯は近くの層へ
      }
      const boxes = L.map(() => ({ x0: W, y0: H, x1: -1, y1: -1 }));
      for (let g = 0; g < N; g++) if (miss[g] && owner[g] >= 0) {
        const b = boxes[owner[g]], x = g % W, y = (g / W) | 0;
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
      }
      L.forEach((l, k) => { const b = boxes[k]; if (b.x1 >= 0) grow(l, b); });
      for (let g = 0; g < N; g++) if (miss[g] && owner[g] >= 0) {
        const l = L[owner[g]], i = (((g / W) | 0) - l.y) * l.w + (g % W) - l.x;
        l.a[i] = 255;
        l.rgb[i * 3] = src[g * 4]; l.rgb[i * 3 + 1] = src[g * 4 + 1]; l.rgb[i * 3 + 2] = src[g * 4 + 2];
      }
    }
  }

  // 2. 画素ごとに、重ね戻した絵が元の絵になるよう、アルファと色を直す
  const n = L.length;
  const A = new Float64Array(n), Wg = new Float64Array(n), V = new Float64Array(n), at = new Int32Array(n), who = new Int32Array(n);
  for (let gy = 0; gy < H; gy++) {
    if (o.signal?.aborted) return [];
    const rows = L.map((_, k) => k).filter((k) => gy >= L[k].y && gy < L[k].y + L[k].h);
    if (!rows.length) continue;
    for (let gx = 0; gx < W; gx++) {
      let m = 0;
      for (const k of rows) {
        const l = L[k], x = gx - l.x;
        if (x < 0 || x >= l.w) continue;
        const i = (gy - l.y) * l.w + x;
        if (l.a[i] <= 0) continue;
        who[m] = k; at[m] = i; A[m] = l.a[i] / 255; m++;
      }
      if (m === 0) continue;
      const g = (gy * W + gx) * 4;
      if (cutout) fitAlpha(A, m, src[g + 3] / 255);
      for (let j = 0; j < m; j++) A[j] = Math.round(A[j] * 255) / 255; // 覚えられる値に丸めてから色を合わせる
      let left = 1, sum2 = 0, total = 0;
      for (let j = 0; j < m; j++) { Wg[j] = left * A[j]; left *= 1 - A[j]; sum2 += Wg[j] * Wg[j]; total += Wg[j]; }
      for (let j = 0; j < m; j++) { const l = L[who[j]]; l.a[at[j]] = Math.round(A[j] * 255); l.vis[at[j]] = total > 0 ? Math.round((Wg[j] / total) * 255) : 0; }
      if (sum2 <= 1e-9) continue;
      for (let ch = 0; ch < 3; ch++) {
        const want = src[g + ch] * total;
        for (let j = 0; j < m; j++) V[j] = L[who[j]].rgb[at[j] * 3 + ch];
        // 重みの大きい層ほど多く直す（いちばん小さい直しで一致する）。範囲の外へ出た分は、もう一度配る
        for (let pass = 0; pass < 6; pass++) {
          let got = 0, s2 = 0;
          for (let j = 0; j < m; j++) got += Wg[j] * V[j];
          const r = want - got;
          if (Math.abs(r) < 0.05) break;
          for (let j = 0; j < m; j++) if (r > 0 ? V[j] < 255 : V[j] > 0) s2 += Wg[j] * Wg[j];
          if (s2 <= 1e-12) break;
          for (let j = 0; j < m; j++) if (r > 0 ? V[j] < 255 : V[j] > 0) V[j] = Math.min(255, Math.max(0, V[j] + (r * Wg[j]) / s2));
        }
        for (let j = 0; j < m; j++) L[who[j]].rgb[at[j] * 3 + ch] = Math.round(V[j]);
      }
    }
  }

  const res: RestoredLayer[] = [];
  for (const l of L) { const r = finish(l); if (r) res.push(r); }
  return res;

  function grow(l: Lay, b: { x0: number; y0: number; x1: number; y1: number }): void {
    if (l.w > 0 && b.x0 >= l.x && b.y0 >= l.y && b.x1 < l.x + l.w && b.y1 < l.y + l.h) return;
    const x0 = l.w ? Math.min(l.x, b.x0) : b.x0, y0 = l.w ? Math.min(l.y, b.y0) : b.y0;
    const x1 = l.w ? Math.max(l.x + l.w - 1, b.x1) : b.x1, y1 = l.w ? Math.max(l.y + l.h - 1, b.y1) : b.y1;
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const a = new Uint8Array(w * h), rgb = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < l.h; y++) {
      const d = (l.y - y0 + y) * w + l.x - x0;
      a.set(l.a.subarray(y * l.w, (y + 1) * l.w), d);
      rgb.set(l.rgb.subarray(y * l.w * 3, (y + 1) * l.w * 3), d * 3);
    }
    Object.assign(l, { x: x0, y: y0, w, h, a, rgb, vis: new Uint8Array(w * h) });
  }
}

/** 重ねた不透明度が t になるように、手前からの並び A[0..m) を直す。 */
function fitAlpha(A: Float64Array, m: number, t: number): void {
  if (t <= 0) { A.fill(0, 0, m); return; }
  let left = 1;
  for (let j = 0; j < m; j++) left *= 1 - A[j];
  const now = 1 - left;
  if (Math.abs(now - t) < 1e-3) return;
  if (now < t) {
    // 足りない: いちばん見えている層を濃くする
    let k = 0, best = -1, l2 = 1;
    for (let j = 0; j < m; j++) { const w = l2 * A[j]; l2 *= 1 - A[j]; if (w > best) { best = w; k = j; } }
    let others = 1;
    for (let j = 0; j < m; j++) if (j !== k) others *= 1 - A[j];
    A[k] = others > 1e-9 ? Math.min(1, Math.max(A[k], 1 - (1 - t) / others)) : A[k];
    return;
  }
  // 濃すぎる: 全部を同じ割合で薄くする
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) {
    const f = (lo + hi) / 2;
    let l2 = 1;
    for (let j = 0; j < m; j++) l2 *= 1 - f * A[j];
    if (1 - l2 > t) hi = f; else lo = f;
  }
  for (let j = 0; j < m; j++) A[j] *= lo;
}

function figureBox(src: Uint8ClampedArray, W: number, H: number): Box {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (src[(y * W + x) * 4 + 3] >= 128) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? { x: 0, y: 0, w: W, h: H } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function finish(l: { name: string; x: number; y: number; w: number; h: number; rgb: Uint8ClampedArray; a: Uint8Array; vis: Uint8Array; leftover: boolean }): RestoredLayer | null {
  let x0 = l.w, y0 = l.h, x1 = -1, y1 = -1;
  for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) if (l.a[y * l.w + x] > 0) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const data = new Uint8ClampedArray(w * h * 4), visible = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y0 + y) * l.w + x0 + x, d = y * w + x;
    const a = l.a[s];
    if (a === 0) continue;
    data[d * 4] = l.rgb[s * 3]; data[d * 4 + 1] = l.rgb[s * 3 + 1]; data[d * 4 + 2] = l.rgb[s * 3 + 2]; data[d * 4 + 3] = a;
    visible[d] = l.vis[s];
  }
  return { name: l.name, image: { data, width: w, height: h }, x: l.x + x0, y: l.y + y0, visible, ...(l.leftover ? { leftover: true } : {}) };
}


