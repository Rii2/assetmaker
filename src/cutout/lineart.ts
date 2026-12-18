// 線画を取り出す（Phase 5・契約 §5.3）。DOM なし・Node でも動く。
// 減色を通さず画素のまま、暗くて細い所を線とみなす（src/core/lineart.ts の splitLineArt と同じ考え）。
// アンチエイリアスはなめらかなまま残す（アルファ = 暗さから決める。2 値にしない）。
import { rgbToOklab } from '../core/color.ts';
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

/** 'auto' の暗さ: 暗い側から数えて不透明な画素の 0.5% に届く所の L + 0.06（上限 0.35）。 */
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
  return Math.min(0.35, darkest + 0.06);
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

/** 中の線: 暗くて細い所。戻りは 0..1 のなめらかなアルファ。 */
function innerLines(img: RGBAImage, L: Float32Array, maxL: number, maxW: number): Float32Array {
  const { width: w, height: h, data: d } = img;
  const n = w * h;
  const dark = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] >= ALPHA_EMPTY && L[i] <= maxL) { dark[i] = 1; any = true; }
  const A = new Float32Array(n);
  if (!any) return A;
  const radius = maxW / 2;
  // 芯 = 暗くない所から radius 以上離れた暗い画素（太い所だけ残る）。それを radius だけ戻した外が細い所。
  // 円盤に近い八角形の縮め・広げで見る（距離変換より速い。画像の端は暗いとみなす）
  const dark255 = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark255[i] = dark[i] ? 255 : 0;
  const core = shrinkMask(dark255, w, h, radius);
  const reopen = growMask(core, w, h, radius);
  const thin = new Uint8Array(n);
  for (let i = 0; i < n; i++) thin[i] = dark[i] && reopen[i] < 128 ? 1 : 0;
  dropSmall(thin, w, h, Math.max(6, Math.round(maxW * maxW * 0.5)));
  // 線のまわり 1 画素までを、暗さからなめらかなアルファにする
  const zone = dilateMask(thin, w, h, 1);
  const R = Math.max(2, Math.ceil(radius) + 2);
  const pl = paperLevel(L, w, h, R);
  for (let i = 0; i < n; i++) {
    if (!zone[i] || d[i * 4 + 3] < ALPHA_EMPTY) continue;
    if (thin[i]) { A[i] = 1; continue; }
    const x = i % w, y = (i - x) / w;
    const top = Math.max(pl.ref[((y / BLOCK) | 0) * pl.bw + ((x / BLOCK) | 0)], maxL + 0.1);
    A[i] = Math.max(0, Math.min(1, (top - L[i]) / (top - maxL)));
  }
  return A;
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
  const maxW = o.maxWidth === 'auto' ? Math.max(3, Math.round(longSide * 0.012)) : Math.max(1, o.maxWidth);
  if (n === 0) return { image: { data: new Uint8ClampedArray(0), width: w, height: h }, mask: { data: new Uint8Array(0), width: w, height: h }, resolved: { maxLightness: o.maxLightness === 'auto' ? 0.35 : o.maxLightness, maxWidth: maxW }, coverage: 0, note: '線が見つかりませんでした' };

  const needInner = o.source !== 'outer';
  const needOuter = o.source !== 'inner';
  let L: Float32Array | null = null;
  let maxL = o.maxLightness === 'auto' ? 0.35 : o.maxLightness;
  if (needInner) {
    L = lightness(img);
    if (o.maxLightness === 'auto') maxL = autoLightness(L, img.data);
  }
  const A = new Float32Array(n);
  if (needInner && L) A.set(innerLines(img, L, maxL, maxW));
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
