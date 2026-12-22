// 線画を取り出す（Phase 5・契約 §5.3）。DOM なし・Node でも動く。
// 減色を通さず画素のまま、暗くて細い所を線とみなす（src/core/lineart.ts の splitLineArt と同じ考え）。
// アンチエイリアスはなめらかなまま残す（アルファ = 暗さの傾斜と被覆の見積もりから決める。2 値にしない）。
import { rgbToOklab } from '../core/color.ts';
import { distanceSq } from '../core/lineart.ts';
import type { RGBAImage } from '../core/types.ts';
import { dilateMask } from '../layers/ops/util.ts';
import { ALPHA_EMPTY } from '../restore/alpha.ts';
import { keyMask } from './key.ts';
import { growMask, refineMask, shrinkMask, spreadColors } from './mask.ts';
import type { LineArtOptions, LineArtResult, Mask } from './types.ts';

/** OKLab の L（0..1）。透明な画素（アルファ < ALPHA_EMPTY）は紙の色（1）として扱う。 */
function lightness(img: RGBAImage): Float32Array {
  const n = img.width * img.height;
  const L = new Float32Array(n);
  const d = img.data;
  const lab = new Float32Array(3);
  let pk = -1, pl = 1;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (d[o + 3] < ALPHA_EMPTY) { L[i] = 1; continue; }
    const k = (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
    if (k !== pk) { rgbToOklab(d[o], d[o + 1], d[o + 2], lab, 0); pl = lab[0]; pk = k; }
    L[i] = pl;
  }
  return L;
}

/**
 * 'auto' の暗さ: 暗い側から数えて不透明な画素の 0.5% に届く所の L + 0.06（0.2〜0.35）。
 * 下限が要るのは、黒い線でも縮小や JPEG で画素が 1〜20 ほど明るくなるため（L は暗い所で急に上がり、4/255 でもう 0.1）。無いと、黒い線画の線が抜け落ちる。
 */
function autoLightness(L: Float32Array, d: Uint8ClampedArray): number {
  const BINS = 1024;
  const hist = new Float64Array(BINS);
  let opaque = 0;
  for (let i = 0; i < L.length; i++) {
    if (d[i * 4 + 3] < ALPHA_EMPTY) continue;
    const b = Math.max(0, Math.min(BINS - 1, Math.floor(L[i] * BINS)));
    hist[b]++; opaque++;
  }
  if (opaque === 0) return 0.35;
  const need = opaque * 0.005;
  let acc = 0, darkest = 1;
  for (let b = 0; b < BINS; b++) { acc += hist[b]; if (acc >= need) { darkest = (b + 0.5) / BINS; break; } }
  return Math.min(0.35, Math.max(0.2, darkest + 0.06));
}

/**
 * 紙の明るさ（まわりの L の最大）。粗くていいので、4×4 の最大を取ってから、その上で半径 R の最大を取る。
 * 戻りは 4×4 ごとの値（添字は blockIndex で引く）。
 */
const BLOCK = 4;
function paperLevel(src: Float32Array, w: number, h: number, R: number): { ref: Float32Array; bw: number; bh: number } {
  const bw = Math.ceil(w / BLOCK), bh = Math.ceil(h / BLOCK);
  const pool = new Float32Array(bw * bh).fill(0);
  for (let y = 0; y < h; y++) {
    const by = (y / BLOCK) | 0;
    for (let x = 0; x < w; x++) {
      const k = by * bw + ((x / BLOCK) | 0);
      const v = src[y * w + x];
      if (v > pool[k]) pool[k] = v;
    }
  }
  const Rb = Math.max(1, Math.ceil(R / BLOCK));
  const tmp = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    let v = 0;
    for (let k = Math.max(0, x - Rb); k <= Math.min(bw - 1, x + Rb); k++) { const t = pool[y * bw + k]; if (t > v) v = t; }
    tmp[y * bw + x] = v;
  }
  const ref = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    let v = 0;
    for (let k = Math.max(0, y - Rb); k <= Math.min(bh - 1, y + Rb); k++) { const t = tmp[k * bw + x]; if (t > v) v = t; }
    ref[y * bw + x] = v;
  }
  return { ref, bw, bh };
}

/** 8 近傍でつながった塊を数え、面積が min 未満の物を消す（in 場所を書き換える）。 */
function dropSmall(flag: Uint8Array, w: number, h: number, min: number): void {
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const comp: number[] = [];
  for (let st = 0; st < n; st++) {
    if (!flag[st] || seen[st]) continue;
    comp.length = 0;
    let sp = 0;
    stack[sp++] = st; seen[st] = 1;
    while (sp > 0) {
      const p = stack[--sp];
      comp.push(p);
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (flag[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    if (comp.length < min) for (const p of comp) flag[p] = 0;
  }
}

/**
 * 線の太さを絵から見積もる（'auto'）。暗い所の距離変換の尾根（芯線）の半幅の分布を取り、その裾（97 パーセンタイル）の 2 倍を上限にする。
 * 大きなベタは尾根の半幅が長辺の 3% を超えるので数えない。上限も長辺の 3%。
 * 山が見つからなければ従来の長辺 × 1.2%。
 */
export function estimateLineWidth(dark: Uint8Array, w: number, h: number): number {
  const long = Math.max(w, h);
  const fallback = Math.max(3, Math.round(long * 0.012));
  const n = w * h;
  const notDark = new Uint8Array(n);
  for (let i = 0; i < n; i++) notDark[i] = dark[i] ? 0 : 1;
  const d2 = distanceSq(notDark, w, h);
  const cap = Math.max(4, long * 0.03); // 尾根の値（半幅）の上限
  const BIN = 0.5;
  const nb = Math.ceil(cap / BIN) + 1;
  const hist = new Float64Array(nb);
  let total = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = d2[i];
      if (v < 1 || !dark[i]) continue;
      if (v < d2[i - 1] || v < d2[i + 1] || v < d2[i - w] || v < d2[i + w] || v < d2[i - w - 1] || v < d2[i - w + 1] || v < d2[i + w - 1] || v < d2[i + w + 1]) continue;
      const hw = Math.sqrt(v);
      if (hw > cap) continue;
      hist[Math.min(nb - 1, Math.floor(hw / BIN))]++;
      total++;
    }
  }
  if (total < 40) return fallback;
  // 尾根の値は細い線ほど多く、太い主線は裾に出る。裾の 97 パーセンタイル（太い主線まで入る）の 2 倍を上限にする。
  let acc = 0, hw97 = 0;
  for (let b = 0; b < nb; b++) { acc += hist[b]; if (acc >= total * 0.97) { hw97 = (b + 0.5) * BIN; break; } }
  return Math.max(3, Math.min(Math.round(long * 0.03), Math.round(2 * hw97)));
}

/**
 * 周りより暗い細い所を 0..1 で返す: 明るさの black top-hat = closing（半径 = 太さの上限の半分）− 元。
 * 暗さのしきい値（maxLightness）には依らない。だから「濃さを上げても線は減らない」が作りから成り立つ。
 * 太い塗り・ベタの中と縁は 0（closing で埋まらない）。細い線は周りの明るさまで埋まるので、線の上は「周りとの差」になる。
 * 半径が大きいときは粗い格子（max プーリング → 3×3 の最小）で計算する。プーリングで細い線は消え、周りの明るさだけが残る。
 */
function blackTopHat(L: Float32Array, w: number, h: number, radius: number): Float32Array {
  const sc = Math.max(1, Math.min(4, Math.round(radius / 8)));
  const cw = Math.ceil(w / sc), ch = Math.ceil(h / sc);
  const q = new Uint8Array(cw * ch);
  for (let y = 0; y < h; y++) {
    const r = ((y / sc) | 0) * cw;
    for (let x = 0; x < w; x++) {
      const v = Math.round(L[y * w + x] * 255);
      const k = r + ((x / sc) | 0);
      if (v > q[k]) q[k] = v;
    }
  }
  const rc = Math.max(1, Math.round(radius / sc));
  let closed = shrinkMask(growMask(q, cw, ch, rc), cw, ch, rc);
  if (sc > 1) { // ベタの縁がプーリングで外へずれた分を、周りの最小で打ち消す
    const m = new Uint8Array(closed);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      let v = closed[y * cw + x];
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= ch) continue;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < cw) { const t = closed[yy * cw + xx]; if (t < v) v = t; } }
      }
      m[y * cw + x] = v;
    }
    closed = m;
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, (y + 0.5) / sc - 0.5), j0 = Math.min(ch - 1, Math.floor(fy)), j1 = Math.min(ch - 1, j0 + 1), ty = fy - j0;
    for (let x = 0; x < w; x++) {
      let c: number;
      if (sc === 1) c = closed[y * cw + x];
      else {
        const fx = Math.max(0, (x + 0.5) / sc - 0.5), i0 = Math.min(cw - 1, Math.floor(fx)), i1 = Math.min(cw - 1, i0 + 1), tx = fx - i0;
        c = (closed[j0 * cw + i0] * (1 - tx) + closed[j0 * cw + i1] * tx) * (1 - ty) + (closed[j1 * cw + i0] * (1 - tx) + closed[j1 * cw + i1] * tx) * ty;
      }
      const v = c / 255 - L[y * w + x];
      out[y * w + x] = v > 0 ? v : 0;
    }
  }
  return out;
}

const TH_ON = 0.07; // top-hat がこれ以上なら「周りより暗い細い所」
const SOFT_CORE = 0.7; // 近くの一番暗い所までの深さのこの割合で、アルファが 1 になる（芯まで薄くならないように）
const INK_MARGIN = 0.2; // autoL（インクの暗さ）より明るくなるにつれ、この幅で「インクとして不透明」から「被覆の見積もりだけ」へ移る
const SOFT_DEPTH = 0.12; // 深さがこれより浅い所は、これを深さとみなす（紙のざらつきなど、浅い凹みが濃い線にならないように）

/**
 * 中の線: 周りより暗い細い所（top-hat ≥ TH_ON）のうち、L ≤ maxL の画素。戻りは 0..1 のなめらかなアルファ。
 * 細さの判定が maxL に依らないので、maxL を上げて線が減ることは無い（maxW を上げても、太さの見積もり以外は同じ）。
 * 'auto' の太さは、自動の暗さ（autoL）の暗い所から見積もる（maxL に依らない）。
 */
function innerLines(img: RGBAImage, L: Float32Array, maxL: number, maxWReq: number | null, autoL: number): { A: Float32Array; maxW: number } {
  const { width: w, height: h, data: d } = img;
  const n = w * h;
  const long = Math.max(w, h);
  const A = new Float32Array(n);
  // 大きな絵では太さの見積もりも back の計算も半分の大きさで行う（誤差は 1 画素ほど。速さのため）
  const half = long >= 900;
  const hw = half ? (w + 1) >> 1 : w, hh = half ? (h + 1) >> 1 : h;
  const down = (m: Uint8Array): Uint8Array => {
    const q = new Uint8Array(hw * hh);
    if (!half) { for (let i = 0; i < q.length; i++) q[i] = m[i] ? 255 : 0; return q; }
    for (let y = 0; y < h; y++) { const r = (y >> 1) * hw; for (let x = 0; x < w; x++) if (m[y * w + x]) q[r + (x >> 1)] = 255; }
    return q;
  };
  let maxW: number;
  if (maxWReq !== null) maxW = maxWReq;
  else {
    const est = new Uint8Array(n);
    let anyEst = false;
    for (let i = 0; i < n; i++) if (d[i * 4 + 3] >= ALPHA_EMPTY && L[i] <= autoL) { est[i] = 1; anyEst = true; }
    maxW = anyEst ? (half ? 2 * estimateLineWidth(down(est), hw, hh) : estimateLineWidth(est, w, h)) : Math.max(3, Math.round(long * 0.012));
  }
  const radius = maxW / 2;
  const dark = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] >= ALPHA_EMPTY && L[i] <= maxL) { dark[i] = 1; any = true; }
  if (!any) return { A, maxW };
  const th = blackTopHat(L, w, h, radius);
  const thin = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (dark[i] && th[i] >= TH_ON) thin[i] = 1;
  // ベタとの継ぎ目: closing で食われた線の端を、暗い所へ半径の 1/4 だけ戻す（細い所に隣り合う所だけ）
  const sc = half ? 2 : 1;
  const backH = dilateMask(down(thin), hw, hh, Math.max(1, Math.round(radius * 0.25 / sc)));
  for (let y = 0; y < h; y++) {
    const r = (half ? y >> 1 : y) * hw;
    for (let x = 0; x < w; x++) { const i = y * w + x; if (dark[i] && backH[r + (half ? x >> 1 : x)]) thin[i] = 1; }
  }
  // ベタの角は円盤の closing で丸まって、小さな「細い所」に見える（面積は半径の 2 乗ほど）。それより小さい塊は捨てる
  const lg = long / 300;
  dropSmall(thin, w, h, Math.max(20, Math.round(lg * lg * 0.5)));
  // 線のまわり 1 画素までを、なめらかなアルファにする。アルファ = min(暗さの傾斜 D, 細さの濃淡 S)。
  //  D: L ≤ maxL なら 1、それより明るい所は紙の明るさへ向けて 1 → 0（maxL を上げると増える一方）。
  //  S: その画素がどれだけ「周りより暗いか」を、すぐ近く（半径 2）の一番暗い所までの深さに対する比で見る（= 縁の画素の被覆率に近い。maxL に依らない）。
  //     しきい値で 2 値に切ると、maxL を上げたとき（D が 1 のまま）縁に中間のアルファが残らず階段状になる。
  const zone = dilateMask(thin, w, h, 1);
  const R = Math.max(2, Math.ceil(radius) + 2);
  const pl = paperLevel(L, w, h, R);
  for (let i = 0; i < n; i++) {
    if (!zone[i] || d[i * 4 + 3] < ALPHA_EMPTY) continue;
    const x = i % w, y = (i - x) / w;
    // 近くの一番暗い所（十字に半径 2・斜めに 1）。5×5 全部より読む数が少ない
    let lmin = L[i];
    const x1 = x > 0 ? i - 1 : i, x2 = x > 1 ? i - 2 : x1, x3 = x < w - 1 ? i + 1 : i, x4 = x < w - 2 ? i + 2 : x3;
    const y1 = y > 0 ? i - w : i, y2 = y > 1 ? i - 2 * w : y1, y3 = y < h - 1 ? i + w : i, y4 = y < h - 2 ? i + 2 * w : y3;
    const dy1 = y1 - i, dy3 = y3 - i;
    lmin = Math.min(lmin, L[x1], L[x2], L[x3], L[x4], L[y1], L[y2], L[y3], L[y4], L[x1 + dy1], L[x3 + dy1], L[x1 + dy3], L[x3 + dy3]);
    // 周りの明るさ（closing の値）= th + L。そこから、近くの一番暗い所までの深さに対する、この画素の深さの比
    const depth = th[i] + L[i] - lmin;
    const s = Math.max(0, Math.min(1, th[i] / (Math.max(depth, SOFT_DEPTH) * SOFT_CORE)));
    let dk = 1;
    if (L[i] > maxL) {
      const top = Math.max(pl.ref[((y / BLOCK) | 0) * pl.bw + ((x / BLOCK) | 0)], maxL + 0.1);
      dk = Math.max(0, Math.min(1, (top - L[i]) / (top - maxL)));
    }
    const ink = Math.max(0, Math.min(1, (autoL + INK_MARGIN - L[i]) / INK_MARGIN)); // インクそのものの暗さ（絵だけから決まる autoL 以下）は薄くしない
    A[i] = Math.min(dk, Math.max(s, ink), d[i * 4 + 3] / 255); // 透明な絵の縁（半透明の画素）は、元の絵より濃くしない
  }
  return { A, maxW };
}

/** 外の輪郭: 絵の外形の境目に、内側へ outlineWidth の線。戻りは 0..1 のなめらかなアルファ。 */
function outerLine(img: RGBAImage, width: number): { A: Float32Array; found: boolean } {
  const { width: w, height: h, data: d } = img;
  const n = w * h;
  const A = new Float32Array(n);
  let opaque = true;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { opaque = false; break; }
  const soft = new Float32Array(n); // 0..1 の「絵の中」
  if (opaque) {
    const k = keyMask(img, { colors: 'border', tolerance: 12, contiguous: true });
    if (k.removed < 0.005) return { A, found: false };
    for (let i = 0; i < n; i++) soft[i] = k.mask.data[i] / 255;
  } else {
    for (let i = 0; i < n; i++) soft[i] = d[i * 4 + 3] >= ALPHA_EMPTY ? d[i * 4 + 3] / 255 : 0;
  }
  const soft8 = new Uint8Array(n);
  let nIn = 0;
  for (let i = 0; i < n; i++) { soft8[i] = Math.round(soft[i] * 255); if (soft[i] >= 0.5) nIn++; }
  if (nIn === 0 || nIn === n) return { A, found: false }; // 絵が無い・全面が絵（境目が無い）
  // 輪郭 = 外形 − 内側へ outlineWidth 縮めた外形（外形のアンチエイリアスがそのまま残る）
  const inner = shrinkMask(soft8, w, h, Math.max(1, width));
  for (let i = 0; i < n; i++) A[i] = Math.max(0, soft8[i] - inner[i]) / 255;
  return { A, found: true };
}

/**
 * 線の向き（横・縦・斜め 2 本）に沿った closing（1 画素幅の線状の要素で広げてから縮める）。
 * 向きの合った途切れだけが、線と同じ太さのままつながる。円盤の closing と違い、角や穴を丸く埋めない。
 */
function directionalClose(m: Mask, h: number): Uint8Array {
  const { width: w, height: hh } = m;
  const n = w * hh;
  const out = new Uint8Array(n);
  const dil = new Uint8Array(n);
  const ero = new Uint8Array(n);
  /** src を方向 (dx, dy) に k 画素ずらした物との max（grow）か min を dst へ重ねる。範囲外の画素は無視。 */
  const stamp = (src: Uint8Array, dst: Uint8Array, k: number, dx: number, dy: number, grow: boolean) => {
    const ox = k * dx, oy = k * dy, off = oy * w + ox;
    const y0 = Math.max(0, -oy), y1 = Math.min(hh, hh - oy);
    const x0 = Math.max(0, -ox), x1 = Math.min(w, w - ox);
    for (let y = y0; y < y1; y++) {
      const row = y * w;
      if (grow) for (let i = row + x0, e = row + x1; i < e; i++) { const v = src[i + off]; if (v > dst[i]) dst[i] = v; }
      else for (let i = row + x0, e = row + x1; i < e; i++) { const v = src[i + off]; if (v < dst[i]) dst[i] = v; }
    }
  };
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
    dil.fill(0);
    for (let k = -h; k <= h; k++) stamp(m.data, dil, k, dx, dy, true);
    ero.fill(255);
    for (let k = -h; k <= h; k++) stamp(dil, ero, k, dx, dy, false);
    for (let i = 0; i < n; i++) if (ero[i] > out[i]) out[i] = ero[i];
  }
  return out;
}

/** 途切れをつなぐ: 向きに沿った closing で埋まった所のうち、細い橋だけを足す（面積の大きい塊は足さない）。 */
function bridgeGaps(m: Mask, gap: number, maxW: number): Mask {
  const { width: w, height: h } = m;
  const n = w * h;
  const closed = { data: directionalClose(m, Math.max(1, Math.ceil(gap / 2))), width: w, height: h };
  // 今の線の太さの見積もり（面積 ÷ 縁の長さの半分）
  let area = 0, edgeN = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (m.data[i] < 128) continue;
      area++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || m.data[i - 1] < 128 || m.data[i + 1] < 128 || m.data[i - w] < 128 || m.data[i + w] < 128) edgeN++;
    }
  }
  const wEst = edgeN > 0 ? Math.min(maxW, (2 * area) / edgeN) : 1;
  const limit = 1.5 * gap * (wEst + 1) + 2;
  const add = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (closed.data[i] > m.data[i] + 64) add[i] = 1;
  // 塊ごとに、面積が limit 以下の物だけ受ける
  const keep = new Uint8Array(n);
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const comp: number[] = [];
  for (let st = 0; st < n; st++) {
    if (!add[st] || seen[st]) continue;
    comp.length = 0;
    let sp = 0;
    stack[sp++] = st; seen[st] = 1;
    while (sp > 0) {
      const p = stack[--sp];
      comp.push(p);
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (add[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    if (comp.length <= limit) for (const p of comp) keep[p] = 1;
  }
  const keepD = dilateMask(keep, w, h, 1);
  const out = new Uint8Array(m.data);
  for (let i = 0; i < n; i++) if (keepD[i] && closed.data[i] > out[i]) out[i] = closed.data[i];
  return { data: out, width: w, height: h };
}

/**
 * 線画を取り出す。入力は書き換えない。
 * 戻りの image は入力と同じ大きさ。background 'transparent' は線のアルファ、'white' は白地に合成した不透明な絵。
 */
export function extractLineArt(img: RGBAImage, o: LineArtOptions): LineArtResult {
  const { width: w, height: h } = img;
  const n = w * h;
  const longSide = Math.max(w, h);
  let maxW = o.maxWidth === 'auto' ? Math.max(3, Math.round(longSide * 0.012)) : Math.max(1, o.maxWidth);
  if (n === 0) return { image: { data: new Uint8ClampedArray(0), width: w, height: h }, mask: { data: new Uint8Array(0), width: w, height: h }, resolved: { maxLightness: o.maxLightness === 'auto' ? 0.35 : o.maxLightness, maxWidth: maxW }, coverage: 0, note: '線が見つかりませんでした' };

  const needInner = o.source !== 'outer';
  const needOuter = o.source !== 'inner';
  let L: Float32Array | null = null;
  let maxL = o.maxLightness === 'auto' ? 0.35 : o.maxLightness;
  let autoL = 0.35;
  if (needInner) {
    L = lightness(img);
    autoL = autoLightness(L, img.data);
    if (o.maxLightness === 'auto') maxL = autoL;
  }
  const A = new Float32Array(n);
  if (needInner && L) { const r = innerLines(img, L, maxL, o.maxWidth === 'auto' ? null : maxW, autoL); A.set(r.A); maxW = r.maxW; }
  let outerNote: string | undefined;
  if (needOuter) {
    const ol = outerLine(img, o.outlineWidth);
    if (!ol.found) outerNote = '外の輪郭が見つかりませんでした';
    else for (let i = 0; i < n; i++) if (ol.A[i] > A[i]) A[i] = ol.A[i];
  }
  let m: Mask = { data: new Uint8Array(n), width: w, height: h };
  for (let i = 0; i < n; i++) m.data[i] = Math.round(A[i] * 255);
  const core = m.data; // 取り出したままの線（色の元にする。つないだ・太らせた分はここから色をにじませる）
  if (o.closeGaps > 0) m = bridgeGaps(m, Math.min(6, o.closeGaps), maxW);
  const th = Math.max(-3, Math.min(3, o.thickness || 0));
  if (Math.abs(th) > 1e-3) m = refineMask(m, { shift: th, feather: 0, defringe: false });

  let sum = 0;
  for (let i = 0; i < n; i++) sum += m.data[i];
  const coverage = sum / 255 / n;
  const result: LineArtResult = {
    image: finish(img, m.data, core, o),
    mask: m,
    resolved: { maxLightness: maxL, maxWidth: maxW },
    coverage,
  };
  if (coverage < 0.0005) result.note = outerNote && !needInner ? outerNote : '線が見つかりませんでした';
  else if (outerNote && o.source === 'outer') result.note = outerNote;
  return result;
}

/** 線のアルファから絵を作る。色は original（線の芯の色をなじませる）か指定色。 */
function finish(img: RGBAImage, alpha: Uint8Array, core: Uint8Array, o: LineArtOptions): RGBAImage {
  const { width: w, height: h } = img;
  const n = w * h;
  const out = new Uint8ClampedArray(n * 4);
  const sd = img.data;
  if (o.color === 'original') {
    // 縁の半透明の画素は、混ざった色ではなく線の芯の色にする（straight alpha で合成したとき明るくならないように）
    out.set(sd);
    const known = new Uint8Array(n);
    let nk = 0;
    for (let i = 0; i < n; i++) if (core[i] >= 250) { known[i] = 1; nk++; }
    if (nk === 0) for (let i = 0; i < n; i++) if (core[i] >= 128) { known[i] = 1; nk++; }
    if (nk > 0) {
      const col = new Uint8ClampedArray(sd);
      const had = new Uint8Array(known);
      spreadColors(col, known, w, h, 8);
      for (let i = 0; i < n; i++) if (!had[i] && known[i]) { out[i * 4] = col[i * 4]; out[i * 4 + 1] = col[i * 4 + 1]; out[i * 4 + 2] = col[i * 4 + 2]; }
    }
  } else {
    const { r, g, b } = o.color;
    for (let i = 0; i < n; i++) { out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; }
  }
  if (o.background === 'white') {
    for (let i = 0; i < n; i++) {
      const a = alpha[i] / 255;
      const p = i * 4;
      out[p] = out[p] * a + 255 * (1 - a);
      out[p + 1] = out[p + 1] * a + 255 * (1 - a);
      out[p + 2] = out[p + 2] * a + 255 * (1 - a);
      out[p + 3] = 255;
    }
  } else {
    for (let i = 0; i < n; i++) out[i * 4 + 3] = alpha[i];
    // 透明な所の色: 線の色をにじませる（RGB が白や黒に偏らないように）
    if (o.color === 'original') {
      const known = new Uint8Array(n);
      let nk = 0;
      for (let i = 0; i < n; i++) if (alpha[i] >= ALPHA_EMPTY) { known[i] = 1; nk++; }
      if (nk > 0 && nk < n) spreadColors(out, known, w, h, 2);
    }
  }
  return { data: out, width: w, height: h };
}
