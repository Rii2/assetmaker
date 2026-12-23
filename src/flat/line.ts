// 線画の絵 → 線だけの絵と、線の濃さ。DOM なし。
// 白い紙の線画は「白の上に置くと元と同じに見える透明」に直す（線の形も色も変えない）。色の付いた絵は、切り抜きの「線画」と同じ計算で線を取り出す。
import type { RGBAImage } from '../core/types.ts';
import { distanceSq } from '../core/lineart.ts';
import { extractLineArt } from '../cutout/lineart.ts';
import { LINEART_DEFAULT } from '../cutout/types.ts';
import { ALPHA_EMPTY } from '../restore/alpha.ts';
import type { LineSheet } from './types.ts';

/** 透明な所の割合がこれ以上なら「透明な地」とみなす。 */
const CLEAR_SHARE = 0.05;
/** 紙が白くない（スキャンなど）とみなす、いちばん多い明るさ。これより明るければ白い紙としてそのまま使う。 */
const WHITE = 250;

/** 紙の明るさ: 明るい側（128 以上）で、いちばん多い「いちばん暗い成分」。スキャンのむらの分だけ下げて返す。 */
export function paperLevel(img: RGBAImage): number {
  const d = img.data; const hist = new Float64Array(256);
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] >= ALPHA_EMPTY) hist[Math.min(d[i], d[i + 1], d[i + 2])]++;
  let best = 255;
  for (let v = 254; v >= 128; v--) if (hist[v] > hist[best]) best = v;
  if (best >= WHITE) return 255;
  // むらの幅 = 山の明るい側の裾（暗い側には線の縁が混ざるので使わない）
  let all = 0; for (let v = best; v < 256; v++) all += hist[v];
  let acc = 0, hi = best;
  for (let v = best; v < 256; v++) { acc += hist[v]; if (acc >= all * 0.98) { hi = v; break; } }
  return Math.max(100, best - Math.max(4, hi - best) - 2);
}

/** 色の付いた絵か: 紙でも黒でもない色が、線より太い塊で広がっている。黒ベタと細い色の線は数えない。 */
function isPicture(img: RGBAImage, paper: number): boolean {
  const { width: w, height: h, data: d } = img; const n = w * h;
  const k = Math.max(1, Math.floor(Math.max(w, h) / 700)); // 数えるだけなので間引く
  const sw = Math.ceil(w / k), sh = Math.ceil(h / k);
  const bare = new Uint8Array(sw * sh); const color = new Uint8Array(sw * sh);
  let marks = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = Math.min(n - 1, y * k * w + x * k) * 4; const q = y * sw + x;
    const lo = Math.min(d[i], d[i + 1], d[i + 2]); const hi = Math.max(d[i], d[i + 1], d[i + 2]);
    if (d[i + 3] < 200 || lo >= paper * 0.94) { bare[q] = 1; continue; }
    marks++;
    if (hi >= 90) color[q] = 1;
  }
  if (marks === 0) return false;
  const d2 = distanceSq(bare, sw, sh); const r = Math.max(3, Math.max(sw, sh) * 0.012);
  let thick = 0;
  for (let q = 0; q < color.length; q++) if (color[q] && d2[q] >= r * r) thick++;
  return thick > marks * 0.12;
}

/** 線だけの絵と濃さを作る。入力は書き換えない。 */
export function readLines(img: RGBAImage): LineSheet {
  const { width: w, height: h, data: d } = img; const n = w * h;
  let clear = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < ALPHA_EMPTY) clear++;
  const paper = paperLevel(img); const hasClear = clear > n * CLEAR_SHARE;
  const ink = new Uint8Array(n);
  if (isPicture(img, hasClear ? 255 : paper)) {
    const r = extractLineArt(img, LINEART_DEFAULT);
    let outside: Uint8Array | null = null;
    if (hasClear) { outside = new Uint8Array(n); for (let i = 0; i < n; i++) if (d[i * 4 + 3] < ALPHA_EMPTY) outside[i] = 1; }
    return { kind: 'picture', line: r.image, ink: r.mask.data, outside };
  }
  if (hasClear) {
    // 透明な地の線画: 画素はそのまま。白で塗った下地が付いていても、線の濃さは暗さから見る
    for (let i = 0; i < n; i++) { const o = i * 4; ink[i] = Math.round((d[o + 3] * (255 - Math.min(d[o], d[o + 1], d[o + 2]))) / 255); }
    let sum = 0; let cover = 0; for (let i = 0; i < n; i++) { sum += ink[i]; cover += d[i * 4 + 3]; }
    // 白など明るい色だけで描いた線: 暗さでは見えないので、不透明さを濃さにする
    if (cover > 0 && sum < cover * 0.15) for (let i = 0; i < n; i++) ink[i] = d[i * 4 + 3];
    else if (hasWhiteFill(img)) return { kind: 'clear', line: fromWhite(img, 255, ink), ink, outside: null };
    return { kind: 'clear', line: { data: new Uint8ClampedArray(d), width: w, height: h }, ink, outside: null };
  }
  return { kind: 'white', line: fromWhite(img, paper, ink), ink, outside: null };
}

/** 透明な地に、白い塗りの下地が広く付いている（線の下に色を置くと隠れてしまう）。 */
function hasWhiteFill(img: RGBAImage): boolean {
  const d = img.data; let white = 0; let solid = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 200) continue; solid++; if (Math.min(d[i], d[i + 1], d[i + 2]) >= 245) white++; }
  return white > solid * 0.3;
}

/** 紙の色を抜く。紙が白なら、結果を白の上に置くと元の絵と同じ（丸めの差 1 まで）。ink に濃さを入れる。 */
function fromWhite(img: RGBAImage, paper: number, ink: Uint8Array): RGBAImage {
  const { width: w, height: h, data: d } = img; const out = new Uint8ClampedArray(d.length); const c = [0, 0, 0];
  for (let i = 0, p = 0; i < ink.length; i++, p += 4) {
    const a0 = d[p + 3];
    let lo = 255;
    for (let k = 0; k < 3; k++) { const v = a0 === 255 ? d[p + k] : (d[p + k] * a0 + 255 * (255 - a0)) / 255; c[k] = paper === 255 ? v : Math.min(255, (v * 255) / paper); if (c[k] < lo) lo = c[k]; }
    const a = 255 - lo; const A = Math.round(a); ink[i] = A;
    if (A === 0) continue;
    for (let k = 0; k < 3; k++) out[p + k] = Math.round((c[k] - (255 - A)) * 255 / A);
    out[p + 3] = A;
  }
  return { data: out, width: w, height: h };
}
