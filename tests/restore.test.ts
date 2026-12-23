// Run with: node --experimental-strip-types --no-warnings tests/restore.test.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { resize } from '../src/core/resample.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { applyAlpha, bleed, extractAlpha, hasTransparency, scaleAlpha } from '../src/restore/alpha.ts';
import { finish } from '../src/restore/blend.ts';
import { aiBaseUrl, AiError, health, isLocalAiUrl, restore, type ServerParams } from '../src/restore/client.ts';
import { CUGAN_BUTTON, GPU_SHORTFALL_REASON, cuganCpuParams, cuganCpuProblem, gpuShortfallBeforeRun, isGpuOnlyMode, isGpuShortfall } from '../src/ai/gpu-guard.ts';
import type { RestoreParams } from '../src/restore/types.ts';
import { actionView, finishChanged, pickWhileDown, restoreRows, scaleLimitProblem } from '../src/restore/panel-state.ts';
import { boxDownscale, checkFidelity, computeMetrics, FIDELITY_LIMITS } from '../src/restore/fidelity.ts';
import { pixelUpscale } from '../src/restore/pixelart.ts';
import { assertWithinLimit, attachAi, finalize, prepare, RestoreSession, SizeLimitError } from '../src/restore/process.ts';
import { fitsLimit, MAX_OUTPUT_PX, MAX_SIDE_PX } from '../src/restore/types.ts';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const FIX = new URL('./fixtures/restore/', import.meta.url);
async function loadPng(buf: Buffer | Uint8Array): Promise<RGBAImage> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}
const fixture = (n: string) => loadPng(readFileSync(new URL(n, FIX)));
const clone = (i: RGBAImage): RGBAImage => ({ width: i.width, height: i.height, data: new Uint8ClampedArray(i.data) });
function maxDiff(a: RGBAImage, b: RGBAImage, skipAlpha = false): number {
  let m = 0;
  for (let i = 0; i < a.data.length; i++) if (!(skipAlpha && i % 4 === 3)) m = Math.max(m, Math.abs(a.data[i] - b.data[i]));
  return m;
}
/** 粗くぼかして（縮小→拡大）平均絶対差を取る。 */
function lowFreqDiff(a: RGBAImage, b: RGBAImage, f = 12): number {
  const w = Math.round(a.width / f), h = Math.round(a.height / f);
  const x = resize(a, w, h).data, y = resize(b, w, h).data;
  let s = 0, n = 0;
  for (let i = 0; i < x.length; i++) if (i % 4 !== 3) { s += Math.abs(x[i] - y[i]); n++; }
  return s / n;
}

const crop = await fixture('crop-192.png');
const cugan2 = await fixture('cugan-2x-conservative.png');
const esrAnime4 = await fixture('esrgan-anime-4x.png');

// ================================================================== alpha
{
  const w = 16, h = 16;
  const img: RGBAImage = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const inside = x >= 5 && x < 11 && y >= 5 && y < 11;
    img.data.set(inside ? [200, 30, 30, 255] : [0, 0, 0, 0], o);
  }
  check('alpha: 透明を含むと判定する', hasTransparency(img) && !hasTransparency(crop));
  const b = bleed(img);
  let opaqueSame = true, allOpaque = true, filled = true;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (b.data[o + 3] !== 255) allOpaque = false;
    const inside = x >= 5 && x < 11 && y >= 5 && y < 11;
    if (inside) { if (b.data[o] !== 200 || b.data[o + 1] !== 30 || b.data[o + 2] !== 30) opaqueSame = false; }
    else if (Math.abs(b.data[o] - 200) > 1 || Math.abs(b.data[o + 1] - 30) > 1 || Math.abs(b.data[o + 2] - 30) > 1) filled = false;
  }
  check('alpha: bleed は不透明な RGB 画像を返す', allOpaque);
  check('alpha: 不透明な画素は変わらない', opaqueSame);
  check('alpha: 透明な縁（角まで）に近くの色がにじむ', filled);
  check('alpha: 元の画像は壊さない', img.data[3] === 0 && img.data[0] === 0);
  const empty = bleed({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
  check('alpha: 全部透明でも落ちない（灰色・不透明）', empty.data[0] === 128 && empty.data[3] === 255);
  const a = extractAlpha(img)!;
  const big = scaleAlpha(a, w, h, 48, 48);
  check('alpha: 拡大したアルファは中が 255・外が 0', big[24 * 48 + 24] === 255 && big[0] === 0 && big.length === 48 * 48);
  check('alpha: 不透明な画像の extractAlpha は null', extractAlpha(crop) === null);
  const t = clone(b); applyAlpha(t, null);
  check('alpha: applyAlpha(null) は何もしない', maxDiff(t, b) === 0);
}

// ================================================================== blend
{
  const base = resize(crop, cugan2.width, cugan2.height);
  const s0 = finish(base, cugan2, { strength: 0, colorLock: true, sharpen: 0 }, { scale: 2 });
  check('blend: strength 0 は base と完全一致', maxDiff(s0, base, true) === 0, `最大差 ${maxDiff(s0, base, true)}`);
  const s1 = finish(base, cugan2, { strength: 1, colorLock: false, sharpen: 0 }, { scale: 2 });
  check('blend: strength 1・色を固定なし は ai と完全一致', maxDiff(s1, cugan2, true) === 0, `最大差 ${maxDiff(s1, cugan2, true)}`);
  check('blend: 結果は不透明', s1.data.every((v, i) => i % 4 !== 3 || v === 255));

  // 低い周波数だけを赤方向へずらした ai（細部は同じ）。色を固定すると、ずれが消えて base 側へ戻る
  const shifted = clone(cugan2);
  for (let i = 0; i < shifted.data.length; i += 4) shifted.data[i] = Math.min(255, shifted.data[i] + 25);
  const locked = finish(base, shifted, { strength: 1, colorLock: true, sharpen: 0 }, { scale: 2 });
  const unlocked = finish(base, shifted, { strength: 1, colorLock: false, sharpen: 0 }, { scale: 2 });
  const dLock = lowFreqDiff(locked, base), dFree = lowFreqDiff(unlocked, base);
  check('blend: 色を固定で低い周波数が base に一致', dLock < 1.5 && dFree > 5, `固定あり ${dLock.toFixed(2)} / なし ${dFree.toFixed(2)}（ぼかして比べた平均差）`);

  // 細部は ai から来る: 固定ありの結果は、細部（高周波）では ai に近い
  const detail = (img: RGBAImage) => { const bl = resize(resize(img, 48, 48), img.width, img.height); let s = 0; for (let i = 0; i < img.data.length; i += 4) s += Math.abs(img.data[i + 1] - bl.data[i + 1]); return s; };
  check('blend: 色を固定しても細部は残る（ベースより鮮明）', detail(locked) > detail(base) * 1.02, `${(detail(locked) / detail(base)).toFixed(3)} 倍`);

  // シャープ: 値域（近傍の最小・最大）を外れない = 白い縁が出ない
  const sh = finish(base, cugan2, { strength: 1, colorLock: false, sharpen: 1 }, { scale: 2 });
  let out = 0, changed = 0;
  const { width: W, height: H } = sh;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    let lo = 255, hi = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const v = cugan2.data[(Math.min(H - 1, Math.max(0, y + dy)) * W + Math.min(W - 1, Math.max(0, x + dx))) * 4 + c];
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    const v = sh.data[(y * W + x) * 4 + c];
    if (v < lo || v > hi) out++;
    if (v !== cugan2.data[(y * W + x) * 4 + c]) changed++;
  }
  check('blend: シャープで近傍の値域を外れない（ハロなし）', out === 0, `外れ ${out} 画素`);
  check('blend: シャープは実際に効く', changed > W * H * 0.05, `変化 ${changed} 画素`);

  // 帯で割っても同じ（帯の境目に継ぎ目が出ない）
  const full = finish(base, cugan2, { strength: 0.7, colorLock: true, sharpen: 0.5 }, { scale: 2 });
  const banded = finish(base, cugan2, { strength: 0.7, colorLock: true, sharpen: 0.5 }, { scale: 2, bandRows: 23 });
  check('blend: 帯処理の継ぎ目が出ない', maxDiff(full, banded) <= 1, `最大差 ${maxDiff(full, banded)}`);
}

// ================================================================== fidelity
{
  const same = checkFidelity(crop, crop);
  check('fidelity: 同じ画像は ok・ずれ 0', same.report.verdict === 'ok' && same.report.deltaEMean === 0 && same.report.edgeMissing === 0 && same.report.edgeNew === 0 && same.report.alphaDiff === 0,
    `平均 ${same.report.deltaEMean} 欠け ${same.report.edgeMissing} 描き足し ${same.report.edgeNew}`);
  check('fidelity: ずれが無ければ熱の図は透明', same.heatmap.data.every((v, i) => i % 4 !== 3 || v === 0));

  const rows: [string, ReturnType<typeof computeMetrics>['metrics'], 'ok' | 'warn'][] = [];
  const cases: [string, RGBAImage, 'ok' | 'warn'][] = [];
  const base2 = resize(crop, cugan2.width, cugan2.height);
  cases.push(['Real-CUGAN 2× 控えめ（実出力）', cugan2, 'ok']);
  cases.push(['Real-ESRGAN anime 4×（実出力）', esrAnime4, 'ok']);
  cases.push(['仕上げ 70% + 色を固定（CUGAN）', finish(base2, cugan2, { strength: 0.7, colorLock: true, sharpen: 0 }, { scale: 2 }), 'ok']);
  cases.push(['Mitchell 2×（AI なし）', base2, 'ok']);
  const blurred = (img: RGBAImage, f: number) => resize(resize(img, Math.round(img.width / f), Math.round(img.height / f)), img.width, img.height);
  const bl3 = blurred(cugan2, 3);
  const strong = clone(cugan2);
  for (let i = 0; i < strong.data.length; i++) if (i % 4 !== 3) strong.data[i] = cugan2.data[i] + 3 * (cugan2.data[i] - bl3.data[i]);
  cases.push(['強いシャープ（アンシャープ ×3）', strong, 'warn']);
  const shift = clone(cugan2);
  for (let i = 0; i < shift.data.length; i += 4) { shift.data[i] += 10; shift.data[i + 2] -= 10; }
  cases.push(['色をずらした（R+10・B−10）', shift, 'warn']);
  cases.push(['ぼかした（1/3 に縮めて戻す）', bl3, 'warn']);
  const thick = clone(cugan2);
  for (let y = 0; y < cugan2.height; y++) for (let x = 0; x < cugan2.width; x++) for (let c = 0; c < 3; c++) {
    let mn = 255;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mn = Math.min(mn, cugan2.data[(Math.min(cugan2.height - 1, Math.max(0, y + dy)) * cugan2.width + Math.min(cugan2.width - 1, Math.max(0, x + dx))) * 4 + c]);
    thick.data[(y * cugan2.width + x) * 4 + c] = mn;
  }
  cases.push(['輪郭を太らせた（3×3 の最小値）', thick, 'warn']);
  const noisy = clone(cugan2);
  let seed = 1;
  for (let i = 0; i < noisy.data.length; i++) if (i % 4 !== 3) { seed = (seed * 1664525 + 1013904223) >>> 0; noisy.data[i] += ((seed >>> 24) - 128) / 4; }
  cases.push(['ノイズを足した（±32）', noisy, 'warn']);
  for (const [name, img, want] of cases) {
    const { metrics } = computeMetrics(crop, img);
    rows.push([name, metrics, want]);
  }
  console.log('  ' + '種類'.padEnd(34) + ' 色平均  色最大域  欠け   描き足し');
  for (const [name, m, want] of rows) {
    const r = checkFidelity(crop, cases.find((c) => c[0] === name)![1]).report;
    console.log(`  ${name.padEnd(34)} ${m.deltaEMean.toFixed(2).padStart(6)} ${m.deltaEP99.toFixed(2).padStart(8)} ${(m.edgeMissing * 100).toFixed(1).padStart(5)}% ${(m.edgeNew * 100).toFixed(1).padStart(6)}%  → ${r.verdict}`);
    check(`fidelity: ${name} は ${want}`, r.verdict === want, r.reasons.join(' / '));
  }
  check('fidelity: warn には理由が付く', checkFidelity(crop, shift).report.reasons.length > 0);
  const heat = checkFidelity(crop, shift).heatmap;
  let hot = 0;
  for (let i = 3; i < heat.data.length; i += 4) if (heat.data[i] > 0) hot++;
  check('fidelity: ずれた所は熱の色になる（元と同じ大きさ）', hot > 1000 && heat.width === crop.width && heat.height === crop.height, `${hot} 画素`);
  check('fidelity: しきい値は定義済み', FIDELITY_LIMITS.deltaEMean > 0 && FIDELITY_LIMITS.edgeNew > 0);

  // アルファ
  const withAlpha = clone(crop);
  for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) withAlpha.data[(y * crop.width + x) * 4 + 3] = x < 96 ? 255 : 0;
  const gone = clone(withAlpha);
  for (let i = 3; i < gone.data.length; i += 4) gone.data[i] = 255;
  const ra = checkFidelity(withAlpha, gone).report;
  check('fidelity: 透明部分が合わなければ warn', ra.verdict === 'warn' && ra.alphaDiff > 0.4, `差 ${ra.alphaDiff.toFixed(3)}`);
}

// ================================================================== fidelity（全体画像・透明背景）
{
  // 箱平均: 整数倍の縮小は Float32 の複製を作らずに平均する・透明画素の RGB は縁へ漏れない
  const src: RGBAImage = { width: 4, height: 2, data: new Uint8ClampedArray([
    10, 20, 30, 255, 30, 40, 50, 255, 200, 0, 0, 0, 250, 250, 250, 0,
    50, 60, 70, 255, 70, 80, 90, 255, 200, 0, 0, 0, 250, 250, 250, 0]) };
  const bx = boxDownscale(src, 2, 1);
  check('fidelity: 箱平均は 2×2 の平均（不透明）', bx.data[0] === 40 && bx.data[1] === 50 && bx.data[2] === 60 && bx.data[3] === 255, [...bx.data.slice(0, 4)].join(','));
  check('fidelity: 箱平均は透明画素の RGB を無視する（アルファ 0 の赤・白が混ざらない）', bx.data[7] === 0 && bx.data[8 - 1] === 0 && boxDownscale(src, 4, 2) === src);

  const fullW = await fixture('full-w.png');
  const fullT = await fixture('full-t.png'); // 透明部分の RGB は黒
  const fullTWhite = clone(fullT); // 透明部分の RGB が白（レビューで「描き足し 100%」になった素材）
  for (let i = 0; i < fullTWhite.data.length; i += 4) if (fullTWhite.data[i + 3] === 0) fullTWhite.data[i] = fullTWhite.data[i + 1] = fullTWhite.data[i + 2] = 255;
  const wCugan = await fixture('full-w-cugan2.png');
  const tCugan = await fixture('full-t-cugan2.png');
  const run = (o: RGBAImage, ai: RGBAImage, f: { strength: number; colorLock: boolean; sharpen: number }, degrade?: (img: RGBAImage) => void) => {
    const { state } = prepare(o, 2, 0);
    attachAi(state, ai);
    const img = finish(state.base!, state.ai!, f, { scale: state.scale });
    degrade?.(img);
    applyAlpha(img, state.alphaBig);
    return { img, metrics: computeMetrics(o, img).metrics, report: checkFidelity(o, img).report };
  };
  const DEF = { strength: 0.7, colorLock: true, sharpen: 0 };
  const rows: [string, RGBAImage, RGBAImage, RGBAImage, 'ok' | 'warn', (img: RGBAImage) => void][] = [];
  const noop = () => {};
  const rgbOnly = (fn: (v: number, i: number, img: RGBAImage) => number) => (img: RGBAImage) => { for (let i = 0; i < img.data.length; i++) if (i % 4 !== 3) img.data[i] = fn(img.data[i], i, img); };
  const blurAll = (img: RGBAImage) => { const bl = resize(resize(img, Math.round(img.width / 3), Math.round(img.height / 3)), img.width, img.height); for (let i = 0; i < img.data.length; i++) if (i % 4 !== 3) img.data[i] = bl.data[i]; };
  let nseed = 1;
  const noise = rgbOnly((v) => { nseed = (nseed * 1664525 + 1013904223) >>> 0; return v + ((nseed >>> 24) - 128) / 4; });
  const names: Record<string, [RGBAImage, RGBAImage]> = { '白背景': [fullW, wCugan], '透明（RGB 黒）': [fullT, tCugan], '透明（RGB 白）': [fullTWhite, tCugan] };
  for (const [nm, [o, ai]] of Object.entries(names)) {
    rows.push([`${nm}・Real-CUGAN 2× 既定の仕上げ`, o, ai, ai, 'ok', noop]);
    rows.push([`${nm}・Mitchell のみ`, o, ai, ai, 'ok', noop]);
    rows.push([`${nm}・色ずらし R+10 B−10`, o, ai, ai, 'warn', rgbOnly((v, i) => (i % 4 === 0 ? v + 10 : i % 4 === 2 ? v - 10 : v))]);
    rows.push([`${nm}・1/3 に縮めて戻したぼかし`, o, ai, ai, 'warn', blurAll]);
    rows.push([`${nm}・ノイズ ±32`, o, ai, ai, 'warn', noise]);
  }
  console.log('  ' + '全体画像'.padEnd(40) + ' 色平均  色最大域  欠け   描き足し  アルファ差');
  for (const [name, o, ai, , want, deg] of rows) {
    const f = name.includes('Mitchell') ? { strength: 0, colorLock: true, sharpen: 0 } : DEF;
    const r = run(o, ai, f, deg);
    const m = r.metrics;
    console.log(`  ${name.padEnd(40)} ${m.deltaEMean.toFixed(2).padStart(6)} ${m.deltaEP99.toFixed(2).padStart(8)} ${(m.edgeMissing * 100).toFixed(1).padStart(5)}% ${(m.edgeNew * 100).toFixed(1).padStart(6)}% ${(m.alphaDiff * 100).toFixed(2).padStart(7)}%  → ${r.report.verdict}`);
    check(`fidelity(全体): ${name} は ${want === 'ok' ? '良好' : '注意'}`, r.report.verdict === want, r.report.reasons.join(' / '));
  }
  // 透明部分の RGB を変えても、同じ絵なら判定・数値は同じ（黒でも白でも）
  const rb = run(fullT, tCugan, DEF), rw = run(fullTWhite, tCugan, DEF);
  check('fidelity: 透明部分の RGB が黒でも白でも描き足しは同じ', Math.abs(rb.metrics.edgeNew - rw.metrics.edgeNew) < 0.002 && rw.metrics.edgeNew < FIDELITY_LIMITS.edgeNew, `黒 ${rb.metrics.edgeNew.toFixed(4)} / 白 ${rw.metrics.edgeNew.toFixed(4)}`);
  // 結果の透明部分の RGB だけ白に差し替えても、元（黒）と比べて良好
  const resWhite = clone(rb.img);
  for (let i = 0; i < resWhite.data.length; i += 4) if (resWhite.data[i + 3] === 0) resWhite.data[i] = resWhite.data[i + 1] = resWhite.data[i + 2] = 255;
  const rm = computeMetrics(fullT, resWhite).metrics;
  check('fidelity: 結果の透明部分が白い RGB でも描き足し・色ずれは増えない', rm.edgeNew < FIDELITY_LIMITS.edgeNew && rm.deltaEMean < FIDELITY_LIMITS.deltaEMean, `描き足し ${rm.edgeNew.toFixed(4)} 平均 ${rm.deltaEMean.toFixed(2)}`);
  // 理想的な結果（元そのもの）は透明が白でも「描き足し 0」
  const ideal = computeMetrics(fullTWhite, fullTWhite).metrics;
  check('fidelity: 透明が白い元そのものは描き足し 0・欠け 0', ideal.edgeNew === 0 && ideal.edgeMissing === 0);
  // アルファを失った結果は注意
  const lost = run(fullT, tCugan, DEF);
  for (let i = 3; i < lost.img.data.length; i += 4) lost.img.data[i] = 255;
  check('fidelity(全体): 透明を失った結果は注意（アルファ差）', checkFidelity(fullT, lost.img).report.verdict === 'warn' && computeMetrics(fullT, lost.img).metrics.alphaDiff > 0.3);
  // 大きい出力でも元画像 1 枚分以上の追加バッファを取らない（ここでは結果 → 元の縮小が箱平均であること）
  const big = pixelUpscale(fullW, 8);
  const small = boxDownscale(big, fullW.width, fullW.height);
  check('fidelity: 8 倍の結果を箱平均で元の大きさへ縮めると元と一致', maxDiff(small, fullW) === 0 && small.data.length === fullW.data.length);
}

// ================================================================== process（前処理 → 仕上げ → 検査）
{
  const o = clone(crop);
  for (let y = 0; y < o.height; y++) for (let x = 0; x < o.width; x++) {
    const inside = Math.hypot(x - 96, y - 96) < 70;
    const i = (y * o.width + x) * 4;
    if (!inside) { o.data[i] = o.data[i + 1] = o.data[i + 2] = 0; o.data[i + 3] = 0; }
  }
  const { state, aiInput } = prepare(o, 2, 0);
  check('process: AI に渡す画像は不透明', aiInput.data.every((v, i) => i % 4 !== 3 || v === 255));
  check('process: 透明部分は黒のまま渡さない', aiInput.data[0] !== 0 || aiInput.data[1] !== 0 || aiInput.data[2] !== 0);
  attachAi(state, cugan2);
  const r = finalize(state, { strength: 0.7, colorLock: true, sharpen: 0 });
  const corner = r.image.data[3], center = r.image.data[(192 * 384 + 192) * 4 + 3];
  check('process: 拡大後のアルファが戻る', corner === 0 && center === 255 && r.report.alphaDiff < 0.01, `alphaDiff ${r.report.alphaDiff.toFixed(4)}`);
  const r2 = finalize(state, { strength: 0, colorLock: true, sharpen: 0 });
  check('process: AI の出力を使い回して掛け直せる（strength 0 でも成立）', r2.image.width === 384 && r2.report.verdict === 'ok');
}

// ================================================================== pixelart
{
  const px: RGBAImage = { width: 2, height: 2, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 8, 7, 6]) };
  const up = pixelUpscale(px, 3);
  let ok = up.width === 6 && up.height === 6;
  for (let y = 0; y < 6 && ok; y++) for (let x = 0; x < 6; x++) {
    const s = ((y / 3 | 0) * 2 + (x / 3 | 0)) * 4, d = (y * 6 + x) * 4;
    for (let c = 0; c < 4; c++) if (up.data[d + c] !== px.data[s + c]) ok = false;
  }
  check('pixelart: 画素がそのまま k×k に並ぶ', ok);
  const big = pixelUpscale(crop, 8);
  check('pixelart: 8 倍の大きさ・縮めると元と一致', big.width === 192 * 8 && big.data[(8 * big.width + 8) * 4] === crop.data[(1 * 192 + 1) * 4]);
  let threw = false;
  try { pixelUpscale(px, 2.5); } catch { threw = true; }
  check('pixelart: 整数以外は断る', threw);
}

// ================================================================== 大きさの上限
{
  check('limit: 出力 3,600 万画素ちょうどは通る', fitsLimit(1500, 1500, 4) && fitsLimit(6000, 6000, 1) && MAX_OUTPUT_PX === 36_000_000);
  check('limit: 3,600 万画素を 1 つでも超えると断る', !fitsLimit(1501, 1500, 4) && !fitsLimit(6001, 6000, 1));
  let err: unknown = null;
  try { assertWithinLimit(3000, 3000, 4); } catch (e) { err = e; }
  check('limit: assertWithinLimit が SizeLimitError を投げる', err instanceof SizeLimitError);
  err = null;
  try { prepare({ width: 3000, height: 3000, data: new Uint8ClampedArray(3000 * 3000 * 4) }, 4, 0); } catch (e) { err = e; }
  check('limit: prepare は重い処理の前に断る', err instanceof SizeLimitError);
  check('limit: 面積が収まっても 1 辺が 16,384px を超えれば断る', MAX_SIDE_PX === 16384 && fitsLimit(8192, 8, 2) && !fitsLimit(8193, 8, 2) && !fitsLimit(4, 8193, 2));
  err = null;
  try { assertWithinLimit(9000, 100, 2); } catch (e) { err = e; }
  check('limit: 細長い出力は「1 辺」の理由で断る（面積は 3,600 万以下）', err instanceof SizeLimitError && /1 辺/.test((err as Error).message) && 9000 * 2 * 100 * 2 < MAX_OUTPUT_PX, (err as Error | null)?.message ?? '');
}

// ================================================================== client（契約どおりの偽サーバ）
interface FakeJob { polls: number; mode: string; cancelWait: boolean; cuts: number; hangs: number; nr: number }
interface FakeState { deleted: string[]; jobs: Map<string, FakeJob>; posted: { params: ServerParams | null; bytes: number }[] }
async function withFakeServer<T>(fn: (base: string, st: FakeState) => Promise<T>): Promise<T> {
  const st: FakeState = { deleted: [], jobs: new Map(), posted: [] };
  const pngBytes = readFileSync(new URL('cugan-2x-conservative.png', FIX));
  const send = (res: ServerResponse, code: number, body: unknown, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type });
    res.end(type === 'application/json' ? JSON.stringify(body) : (body as Buffer));
  };
  const readBody = (req: IncomingMessage) => new Promise<Buffer>((res) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });
  const srv = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      if (req.headers['x-hang']) return; // 応答しない
      return send(res, 200, { ok: true, name: 'assetmaker-ai', version: '0.1.0', api: 1, engines: { realcugan: { available: true, cpu: true, gpu: true, reason: null } },
        modes: { illustration: { available: true, engine: 'realcugan', model: 'models-se', scales: [2, 3, 4], denoise: { '2': ['conservative', 'none'] }, devices: ['gpu', 'cpu'], models: ['models-se'] } },
        gpu: { present: true, name: 'RTX', total_mb: 12282, free_mb: 800, lane: { reachable: true, busy: false, holder: null } },
        limits: { max_input_px: 16000000, max_output_px: 36000000, max_upload_mb: 64 }, queue: { running: 0, queued: 0 } });
    }
    if (req.method === 'POST' && url.pathname === '/api/restore') {
      const body = (await readBody(req)).toString('latin1');
      const m = /name="params"\r\n\r\n([^\r]*)/.exec(body);
      const params = m ? (JSON.parse(m[1]) as ServerParams) : null;
      st.posted.push({ params, bytes: body.length });
      const e = /^err:(\w+)$/.exec(params?.model ?? '');
      if (e) {
        const codes: Record<string, number> = { bad_params: 400, unsupported: 400, too_large: 413, engine_missing: 503, gpu_busy: 409, forbidden_origin: 403, queue_full: 429 };
        return send(res, codes[e[1]], { error: { code: e[1], message: `日本語のメッセージ ${e[1]}` } });
      }
      const id = `job${st.jobs.size + 1}`;
      if (params?.model === 'slowpost') await new Promise((r) => setTimeout(r, 200)); // 受け付けの返事が遅い
      st.jobs.set(id, { polls: 0, mode: params?.model ?? 'ok', cancelWait: params?.model === 'hold', cuts: 0, hangs: 0, nr: 0 });
      return send(res, 202, { job_id: id, state: 'queued' });
    }
    const jm = /^\/api\/jobs\/(\w+)(\/result)?$/.exec(url.pathname);
    if (jm) {
      const job = st.jobs.get(jm[1]);
      if (!job) return send(res, 404, { error: { code: 'not_found', message: '見つかりません' } });
      if (req.method === 'DELETE') { st.deleted.push(jm[1]); return send(res, 200, { ok: true }); }
      if (jm[2]) {
        if (job.mode === 'nr2' || job.mode === 'nr9') { if (job.mode === 'nr9' || job.nr++ < 2) return send(res, 409, { error: { code: 'not_ready', message: 'まだ結果がありません' } }); }
        if (job.mode === 'res500') { res.writeHead(500, { 'Content-Type': 'text/html' }); return res.end('<html>boom</html>'); }
        if (job.mode === 'stall') { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pngBytes.length }); res.write(pngBytes.subarray(0, 1000)); return; } // 本文の途中で止まる
        return send(res, 200, pngBytes, 'image/png');
      }
      job.polls++;
      if (job.mode === 'badjson') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('<html>not json</html>'); }
      if (job.mode === 'cut1' || job.mode === 'cut9') { if (job.cuts < (job.mode === 'cut1' ? 1 : 99)) { job.cuts++; req.socket.destroy(); return; } }
      if (job.mode === 'hang1' || job.mode === 'hang9') { if (job.hangs < (job.mode === 'hang1' ? 1 : 99)) { job.hangs++; return; } }
      const base = { job_id: jm[1], stage: 'processing', engine: 'realcugan', model: 'models-se/up2x-conservative', device: 'gpu', tile: 64, seconds: 1.9, error: null };
      if (job.cancelWait) { await new Promise((r) => setTimeout(r, 150)); return send(res, 200, { ...base, state: 'running', progress: 0.3 }); }
      if (job.mode === 'fail' && job.polls >= 2) return send(res, 200, { ...base, state: 'error', progress: 0.3, error: { code: 'engine_failed', message: 'エンジンが失敗しました' } });
      if (job.mode === 'gpulate' && job.polls >= 2) return send(res, 200, { ...base, state: 'error', progress: 0, error: { code: 'gpu_busy', message: 'GPU の空きが足りません' } });
      if (job.polls === 1) return send(res, 200, { ...base, state: 'queued', progress: 0, stage: 'queued' });
      if (job.polls === 2) return send(res, 200, { ...base, state: 'running', progress: 0.42 });
      return send(res, 200, { ...base, state: 'done', progress: 1, stage: 'saving' });
    }
    send(res, 404, { error: { code: 'not_found', message: 'x' } });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try { return await fn(base, st); } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
}
const sp = (model: string | null = null): ServerParams => ({ mode: 'illustration', scale: 2, denoise: 'conservative', device: 'auto', tile: 0, model });
const png = new Blob([readFileSync(new URL('crop-192.png', FIX))], { type: 'image/png' });

await withFakeServer(async (base, st) => {
  const h = await health({ baseUrl: base });
  check('client: health を読む', h.ok && h.modes.illustration.scales.length === 3 && h.gpu.free_mb === 800);

  const seen: number[] = [];
  const r = await restore(png, sp(), { baseUrl: base, waitSeconds: 1, onProgress: (j) => seen.push(j.progress) });
  check('client: 成功して結果の PNG が返る', r.png.size > 1000 && r.job.state === 'done' && r.job.tile === 64);
  check('client: 進捗が順に届く', seen.join(',') === '0,0.42,1', seen.join(','));
  check('client: params が JSON で送られる', st.posted[0].params?.scale === 2 && st.posted[0].params?.mode === 'illustration' && st.posted[0].bytes > png.size);

  for (const code of ['bad_params', 'unsupported', 'too_large', 'engine_missing', 'gpu_busy', 'forbidden_origin', 'queue_full']) {
    let e: unknown = null;
    try { await restore(png, sp('err:' + code), { baseUrl: base }); } catch (x) { e = x; }
    check(`client: エラー ${code} を { code, message } で投げる`, e instanceof AiError && e.code === code && e.message.includes('日本語'), e instanceof AiError ? e.code : String(e));
  }
  let e: unknown = null;
  try { await restore(png, sp('fail'), { baseUrl: base, waitSeconds: 1 }); } catch (x) { e = x; }
  check('client: ジョブの失敗は job_failed', e instanceof AiError && e.code === 'job_failed' && e.message === 'エンジンが失敗しました');

  // 中止
  const ac = new AbortController();
  const t0 = Date.now();
  const p = restore(png, sp('hold'), { baseUrl: base, waitSeconds: 1, signal: ac.signal, onProgress: () => ac.abort() });
  e = null;
  try { await p; } catch (x) { e = x; }
  await new Promise((r) => setTimeout(r, 100));
  check('client: 中止で canceled を投げ、DELETE を送る', e instanceof AiError && e.code === 'canceled' && st.deleted.length === 1, `${Date.now() - t0}ms・DELETE ${st.deleted.join(',')}`);
  const pre = new AbortController(); pre.abort();
  e = null;
  try { await restore(png, sp(), { baseUrl: base, signal: pre.signal }); } catch (x) { e = x; }
  check('client: 開始前に中止済みなら何も送らない', e instanceof AiError && e.code === 'canceled' && st.posted.length === 10);
  // GPU の使用中・空き不足（偽の gpu_busy）→ 理由と Real-CUGAN（CPU）への道（黙って落とさない）
  {
    let g: unknown = null;
    try { await restore(png, { ...sp('err:gpu_busy'), mode: 'anime' }, { baseUrl: base }); } catch (x) { g = x; }
    check('gpu-guard: 偽の gpu_busy は GPU 不足と判定される', isGpuShortfall(g) && isGpuOnlyMode('anime') && !isGpuOnlyMode('illustration'));
    check('gpu-guard: 案内の文は理由とボタン名を持つ', GPU_SHORTFALL_REASON.includes('Real-ESRGAN') && GPU_SHORTFALL_REASON.includes('Oracle が使用中・空き不足') && CUGAN_BUTTON === 'Real-CUGAN（CPU）で復元する');
    const hl = (busy: boolean, free: number, cpuOk = true) => ({
      gpu: { present: true, free_mb: free, lane: { busy } },
      modes: { anime: { available: true, devices: ['auto', 'gpu'], scales: [2, 3, 4] }, illustration: { available: cpuOk, devices: ['auto', 'gpu', 'cpu'], scales: [2, 3, 4] } },
    });
    const base0 = { mode: 'anime' as const, scale: 3, denoise: 'none' as const, device: 'auto' as const, model: null };
    check('gpu-guard: Oracle 使用中なら押す前から分かる', gpuShortfallBeforeRun(hl(true, 9000), base0));
    check('gpu-guard: 空きが足りなくても分かる', gpuShortfallBeforeRun(hl(false, 100), base0));
    check('gpu-guard: 空いていれば出さない・Real-CUGAN とブラウザ内は対象外・health なしは出さない', !gpuShortfallBeforeRun(hl(false, 9000), base0) && !gpuShortfallBeforeRun(hl(true, 9000), { ...base0, mode: 'illustration' }) && !gpuShortfallBeforeRun(hl(true, 9000), { ...base0, device: 'browser' }) && !gpuShortfallBeforeRun(null, base0));
    const alt = cuganCpuParams(hl(true, 0), base0);
    check('gpu-guard: Real-CUGAN（CPU）の 1 回分は illustration・cpu・同じ倍率', alt?.mode === 'illustration' && alt.device === 'cpu' && alt.scale === 3 && alt.denoise === 'conservative' && base0.mode === 'anime');
    check('gpu-guard: Real-CUGAN が使えなければ null（黙って別の物にしない）', cuganCpuParams(hl(true, 0, false), base0) === null && cuganCpuParams(null, base0) === null);
  }

  // 受け付けた後（順番待ちの間）に GPU を取られた: 受け付けの時に断られたのと同じ gpu_busy にする
  {
    let g: unknown = null;
    try { await restore(png, sp('gpulate'), { baseUrl: base, waitSeconds: 1 }); } catch (x) { g = x; }
    check('client: ジョブが gpu_busy で終わったら gpu_busy（Real-CUGAN の案内・一括の停止が効く）', isGpuShortfall(g) && (g as Error).message === 'GPU の空きが足りません', String((g as AiError)?.code));
  }
  // 送信中（job_id をもらう前）の中止: すぐ戻り、返事が来たら DELETE を送る（GPU の仕事を残さない）
  {
    const n0 = st.deleted.length;
    const acp = new AbortController();
    setTimeout(() => acp.abort(), 60);
    const tp = Date.now();
    let g: unknown = null;
    try { await restore(png, sp('slowpost'), { baseUrl: base, signal: acp.signal }); } catch (x) { g = x; }
    const took = Date.now() - tp;
    await new Promise((r) => setTimeout(r, 400));
    check('client: 送信中に中止するとすぐ canceled・後から DELETE が届く', g instanceof AiError && g.code === 'canceled' && took < 180 && st.deleted.length === n0 + 1, `${took}ms・DELETE ${st.deleted.length - n0}`);
  }

  // JSON でない本文は bad_server（TypeError にしない）
  const settle = () => new Promise((r) => setTimeout(r, 120)); // DELETE は待たずに送る後始末なので、届くのを待ってから数える
  const nDel = () => st.deleted.length;
  await settle();
  let d0 = nDel();
  e = null;
  try { await restore(png, sp('badjson'), { baseUrl: base, waitSeconds: 1 }); } catch (x) { e = x; }
  await settle();
  check('client: JSON でない本文は bad_server・DELETE を送る', e instanceof AiError && e.code === 'bad_server' && nDel() === d0 + 1, e instanceof AiError ? e.code : String(e));

  // done の直後の 409 not_ready は 2 回までやり直す
  await settle();
  d0 = nDel();
  const rnr = await restore(png, sp('nr2'), { baseUrl: base, waitSeconds: 1, retryDelayMs: 10 });
  await settle();
  check('client: 結果の 409 not_ready を 2 回やり直して受け取る', rnr.png.size > 1000 && nDel() === d0);
  e = null;
  try { await restore(png, sp('nr9'), { baseUrl: base, waitSeconds: 1, retryDelayMs: 10 }); } catch (x) { e = x; }
  await settle();
  check('client: not_ready が続けばあきらめ（not_ready）・DELETE を送る', e instanceof AiError && e.code === 'not_ready' && nDel() === d0 + 1, e instanceof AiError ? e.code : String(e));

  // 待ちの問い合わせが 1 回つながらなくても、やり直して終わる
  await settle();
  d0 = nDel();
  const rc = await restore(png, sp('cut1'), { baseUrl: base, waitSeconds: 1, retryDelayMs: 10 });
  await settle();
  check('client: 待ちの問い合わせが 1 回切れてもやり直して成功する（DELETE は送らない）', rc.png.size > 1000 && nDel() === d0);
  e = null;
  try { await restore(png, sp('cut9'), { baseUrl: base, waitSeconds: 1, retryDelayMs: 10 }); } catch (x) { e = x; }
  await settle();
  check('client: つながらない状態が続けば 3 回目で unreachable・DELETE を試みる', e instanceof AiError && e.code === 'unreachable' && nDel() === d0 + 1, e instanceof AiError ? e.code : String(e));

  // 問い合わせ 1 回ごとの時間切れ（wait + 5 秒が既定。試験では 300ms に縮める）
  await settle();
  d0 = nDel();
  const rh = await restore(png, sp('hang1'), { baseUrl: base, waitSeconds: 0, retryDelayMs: 10, pollTimeoutMs: 300 });
  await settle();
  check('client: 応答しない問い合わせは時間で切ってやり直す', rh.png.size > 1000 && nDel() === d0);
  const t1 = Date.now();
  e = null;
  try { await restore(png, sp('hang9'), { baseUrl: base, waitSeconds: 0, retryDelayMs: 10, pollTimeoutMs: 200 }); } catch (x) { e = x; }
  await settle();
  check('client: 応答しない状態が続けば timeout・DELETE を試みる', e instanceof AiError && e.code === 'timeout' && nDel() === d0 + 1 && Date.now() - t1 < 4000, e instanceof AiError ? `${e.code} ${Date.now() - t1}ms` : String(e));

  // 結果の PNG を受け取っている最中の中止
  await settle();
  d0 = nDel();
  const acb = new AbortController();
  setTimeout(() => acb.abort(), 350);
  const tb = Date.now();
  e = null;
  try { await restore(png, sp('stall'), { baseUrl: base, waitSeconds: 1, signal: acb.signal }); } catch (x) { e = x; }
  await new Promise((r) => setTimeout(r, 100));
  await settle();
  check('client: 結果の本文を受け取り中に中止すると canceled・DELETE を送る', e instanceof AiError && e.code === 'canceled' && nDel() === d0 + 1, e instanceof AiError ? `${e.code} ${Date.now() - tb}ms` : String(e));
  e = null;
  try { await restore(png, sp('res500'), { baseUrl: base, waitSeconds: 1, retryDelayMs: 10 }); } catch (x) { e = x; }
  check('client: 5xx（HTML の本文）は http_500 に（やり直したあとで）', e instanceof AiError && e.code === 'http_500', e instanceof AiError ? e.code : String(e));
});
{
  const dead = await new Promise<string>((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => res(`http://127.0.0.1:${p}`)); }); });
  const t0 = Date.now();
  let e: unknown = null;
  try { await health({ baseUrl: dead }); } catch (x) { e = x; }
  check('client: サーバなしは unreachable（health）', e instanceof AiError && e.code === 'unreachable', `${Date.now() - t0}ms`);
  e = null;
  try { await restore(png, sp(), { baseUrl: dead }); } catch (x) { e = x; }
  check('client: サーバなしは unreachable（restore）', e instanceof AiError && e.code === 'unreachable');
}
{
  // 応答しないサーバ: health は 1.5 秒で切る
  const hang = createServer(() => { /* 何も返さない */ });
  await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
  const t0 = Date.now();
  let e: unknown = null;
  try { await health({ baseUrl: `http://127.0.0.1:${(hang.address() as AddressInfo).port}` }); } catch (x) { e = x; }
  const ms = Date.now() - t0;
  check('client: health は 1.5 秒で切る', e instanceof AiError && ms >= 1400 && ms < 2500, `${ms}ms`);
  hang.closeAllConnections(); hang.close();
}

// ================================================================== 接続先（画像を外へ送らない）
{
  const ok = ['http://127.0.0.1:5181', 'http://localhost:5181', 'http://127.0.0.1:5181/', 'http://localhost:8080'];
  const ng = ['http://evil.example:5181', 'https://127.0.0.1:5181', 'http://127.0.0.1', 'http://127.0.0.1:5181/api', 'http://127.0.0.1.evil.com:5181', 'http://user@127.0.0.1:5181', 'http://127.0.0.1:5181@evil.com', 'http://0.0.0.0:5181', 'http://[::1]:5181', 'ftp://127.0.0.1:21'];
  check('url: 127.0.0.1 / localhost の http:ポート だけ受け付ける', ok.every(isLocalAiUrl) && ng.every((u) => !isLocalAiUrl(u)), ng.filter(isLocalAiUrl).join(','));
  const setLs = (v: string | null) => Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => v }, configurable: true });
  setLs('http://localhost:6000/');
  const a = aiBaseUrl();
  setLs('http://evil.example:5181');
  const b = aiBaseUrl();
  setLs(null);
  const c = aiBaseUrl();
  check('url: aiUrl の保存値は検証する（外のホストは既定に戻す）', a === 'http://localhost:6000' && b === 'http://127.0.0.1:5181' && c === 'http://127.0.0.1:5181', `${a} / ${b} / ${c}`);
}
{
  const txt = createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/plain' }); r.end('hello'); });
  await new Promise<void>((r) => txt.listen(0, '127.0.0.1', r));
  let e: unknown = null;
  try { await health({ baseUrl: `http://127.0.0.1:${(txt.address() as AddressInfo).port}` }); } catch (x) { e = x; }
  check('client: health が JSON でない本文なら bad_server', e instanceof AiError && e.code === 'bad_server', e instanceof AiError ? e.code : String(e));
  txt.closeAllConnections(); txt.close();
  const hdr = createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 5000 }); r.write('{"ok":'); /* 途中で止まる */ });
  await new Promise<void>((r) => hdr.listen(0, '127.0.0.1', r));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  e = null;
  try { await health({ baseUrl: `http://127.0.0.1:${(hdr.address() as AddressInfo).port}`, signal: ac.signal }); } catch (x) { e = x; }
  check('client: health の本文の受信中に中止すると canceled（null を返さない）', e instanceof AiError && e.code === 'canceled', e instanceof AiError ? e.code : String(e));
  hdr.closeAllConnections(); hdr.close();
}

// ================================================================== panel-state（ボタンの出し分け・倍率の上限）
{
  const base = { hasCurrent: false, appliedAny: false, appliedIsCurrent: false, stale: false, busy: false, uncancelable: false, cannotRun: false };
  const v = (o: Partial<typeof base>) => actionView({ ...base, ...o });
  const purple = (x: ReturnType<typeof actionView>) => (x.go.primary ? 1 : 0) + (x.use.show && x.use.primary ? 1 : 0);
  const a0 = v({});
  check('panel: 結果なし → 「復元する」が紫・使う/戻すは出ない', a0.go.label === '復元する' && a0.go.primary && !a0.use.show && !a0.revert.show && !a0.badge);
  const a1 = v({ hasCurrent: true });
  check('panel: 新しい結果・未適用 → 「この結果を使う」が紫・「復元する」は secondary', a1.use.show && a1.use.primary && !a1.go.primary && a1.go.label === '復元する' && !a1.revert.show);
  const a2 = v({ hasCurrent: true, stale: true });
  check('panel: 結果が古い → 「もう一度復元する」が紫・「この結果を使う」は secondary', a2.go.label === 'もう一度復元する' && a2.go.primary && a2.use.show && !a2.use.primary);
  const a3 = v({ hasCurrent: true, appliedAny: true, appliedIsCurrent: true });
  check('panel: 適用中（同じ結果）→ 紫なし・「適用中」の札・「元画像に戻す」・使うは出ない', purple(a3) === 0 && a3.badge && a3.revert.show && !a3.use.show);
  const a4 = v({ hasCurrent: true, appliedAny: true, appliedIsCurrent: false });
  check('panel: 適用中でも見えている結果が違う → 札なし・「元画像に戻す」と「この結果を使う」（紫）', !a4.badge && a4.revert.show && a4.use.show && a4.use.primary && purple(a4) === 1);
  const a5 = v({ hasCurrent: true, appliedAny: true, appliedIsCurrent: true, stale: true });
  check('panel: 適用中で設定を変えても「元画像に戻す」は出る・紫は「もう一度復元する」だけ', a5.revert.show && a5.go.primary && purple(a5) === 1 && a5.badge);
  const a6 = v({ hasCurrent: true, busy: true });
  check('panel: 実行中は「中止」（secondary・押せる）', a6.go.label === '中止' && !a6.go.primary && !a6.go.disabled);
  const a7 = v({ uncancelable: true });
  check('panel: ブラウザ内 AI が走っている間は再実行できない', a7.go.disabled);
  check('panel: 紫は常に 1 つ以下（全組み合わせ）', [false, true].every((hc) => [false, true].every((ap) => [false, true].every((ac) => [false, true].every((st) => [false, true].every((bz) => {
    const x = v({ hasCurrent: hc, appliedAny: ap || ac, appliedIsCurrent: hc && ac, stale: st, busy: bz });
    return purple(x) <= 1;
  }))))));
  check('panel: 適用中は常に「元画像に戻す」（全組み合わせ）', [false, true].every((hc) => [false, true].every((ac) => [false, true].every((st) => [false, true].every((bz) => v({ hasCurrent: hc, appliedAny: true, appliedIsCurrent: hc && ac, stale: st, busy: bz }).revert.show)))));
  check('panel: finishChanged', !finishChanged({ strength: 0.7, colorLock: true, sharpen: 0 }, { strength: 0.7, colorLock: true, sharpen: 0 }) && finishChanged({ strength: 0.7, colorLock: true, sharpen: 0 }, { strength: 0.6, colorLock: true, sharpen: 0 }));

  const A = { n: 'A' }, B = { n: 'B' };
  const rowsOf = (x: object | null, y: object | null) => restoreRows(x, y).map((r) => `${(r.result as { n: string }).n}${r.applied ? '*' : ''}`).join(',');
  // サーバが一瞬落ちて「ブラウザ内」に寄せている間に選び直した所だけが、戻ったときの設定に入る
  const want: RestoreParams = { mode: 'illustration', scale: 3, denoise: 'conservative', device: 'gpu', model: 'm' };
  const fell: RestoreParams = { ...want, scale: 2, denoise: 'none', device: 'browser', model: null };
  const same = (x: object, y: object) => JSON.stringify(x) === JSON.stringify(y);
  check('panel: 寄せている間に倍率・ノイズ除去を選ぶと、そこだけ写る（実行先とほかは元のまま）',
    same(pickWhileDown(want, { ...fell, scale: 4 }, 'scale'), { ...want, scale: 4 }) && same(pickWhileDown(want, { ...fell, denoise: 'denoise3' }, 'denoise'), { ...want, denoise: 'denoise3' }));
  check('panel: 寄せている間にモードを替えると、ノイズ除去とモデルは新しいモードの既定・実行先と倍率は元のまま',
    same(pickWhileDown(want, { ...fell, mode: 'anime' }, 'mode'), { mode: 'anime', scale: 3, denoise: 'none', device: 'gpu', model: null })
    && pickWhileDown(want, { ...fell, mode: 'pixel', scale: 4 }, 'mode').scale === 4);
  check('履歴: 適用中の結果と出ている結果が別なら 2 行（混ぜない）・同じなら 1 行', rowsOf(A, B) === 'A*,B' && rowsOf(A, A) === 'A*' && rowsOf(null, B) === 'B' && rowsOf(A, null) === 'A*' && rowsOf(null, null) === '');

  // 2480×3508（A4 300dpi）: Real-ESRGAN は中で 4 倍にするので上限を超えるが、Real-CUGAN の 2 倍は通る。ボタンの可否は Real-CUGAN の側で見る
  const big = { gpu: { present: true, free_mb: 0, lane: { busy: true } }, limits: { max_output_px: 36_000_000, max_engine_px: 64_000_000 },
    modes: { anime: { available: true, devices: ['auto', 'gpu'], scales: [2, 3, 4], native_scale: { '2': 4 } }, illustration: { available: true, devices: ['auto', 'gpu', 'cpu'], scales: [2, 3, 4], native_scale: { '2': 2, '3': 3, '4': 4 } } } };
  const cu = cuganCpuParams(big, { mode: 'anime', scale: 2, denoise: 'none', device: 'auto', model: null })!;
  check('gpu-guard: Real-CUGAN の可否は Real-CUGAN の内部倍率で見る（大きな絵でも押せる・本当に大きすぎれば理由を返す）',
    scaleLimitProblem({ w: 2480, h: 3508, scale: 2, maxOut: 36_000_000, maxEngine: 64_000_000, native: 4 }) !== null && cuganCpuProblem(big, cu, 2480, 3508) === null && /36M/.test(cuganCpuProblem(big, cu, 4000, 4000) ?? ''));

  const sl = (o: Partial<Parameters<typeof scaleLimitProblem>[0]>) => scaleLimitProblem({ w: 650, h: 650, scale: 2, maxOut: 36_000_000, maxEngine: 64_000_000, native: 4, ...o });
  check('scale: 650×650・内部 4 倍は通る', sl({}) === null && sl({ scale: 4, native: 4 }) === null);
  const why = sl({ w: 2001, h: 2000, scale: 2, native: 4 });
  check('scale: 幅×高さ×内部倍率² が max_engine_px を超えると、中で 4 倍にする旨で選べない', !!why && /中で 4 倍にしてから縮めるため、この大きさでは使えません/.test(why) && sl({ w: 2000, h: 2000, scale: 2, native: 4 }) === null, why ?? '');
  check('scale: 出力面積・1 辺の上限', /36M/.test(sl({ w: 1501, h: 1500, scale: 4, native: 4, maxEngine: null }) ?? '') && /1 辺/.test(sl({ w: 9000, h: 100, scale: 2, native: null, maxEngine: null }) ?? ''));
  check('scale: 古いサーバ（native_scale / max_engine_px なし）では余計な制限をしない', sl({ w: 2001, h: 2000, scale: 2, native: null, maxEngine: null }) === null);
}

// ================================================================== RestoreSession（再実行の失敗・中止で前の結果を壊さない）
{
  const DEFF = { strength: 0.7, colorLock: true, sharpen: 0 };
  const s = new RestoreSession();
  const r0 = (() => { s.prepare(crop, 2, 0); s.attachAi(cugan2); const r = s.finish(DEFF, 'pending'); s.commit(); return r; })();
  check('session: 準備 → AI → 仕上げ → 確定で今の結果になる', s.hasResult() && !s.hasPending() && r0.image.width === 384);
  // 再実行（4×）を準備して中止
  s.prepare(crop, 4, 0);
  const mid = s.finish(DEFF, 'current');
  check('session: 再実行を準備している間も、仕上げの掛け直しは前の結果の AI の出力で動く', s.hasPending() && mid.image.width === 384 && maxDiff(mid.image, r0.image) === 0);
  s.discard();
  const after = s.finish({ ...DEFF, strength: 0.3 }, 'current');
  check('session: 中止（discard）しても前の結果は残る（強さを動かせる）', !s.hasPending() && s.hasResult() && after.image.width === 384);
  // 準備が失敗（大きすぎ）しても前の結果は残る
  let threw = false;
  try { s.prepare({ width: 3000, height: 3000, data: new Uint8ClampedArray(3000 * 3000 * 4) }, 4, 0); } catch { threw = true; }
  check('session: 準備が失敗しても前の結果は残る', threw && s.hasResult() && s.finish(DEFF).image.width === 384 && !s.hasPending());
  // 成功して確定すると、結果が入れ替わる
  s.prepare(crop, 4, 0);
  s.attachAi(esrAnime4);
  const fin = s.finish(DEFF, 'pending');
  check('session: 確定する前は、まだ前の結果のまま', s.finish(DEFF, 'current').image.width === 384 && fin.image.width === 768);
  s.commit();
  check('session: 確定すると新しい結果（4×）に替わる', s.finish(DEFF, 'current').image.width === 768 && !s.hasPending());
  // ドット絵: 確定するまで AI の元を捨てない
  const px = s.pixel(crop, 2);
  check('session: ドット絵の結果を出しても、確定するまで AI の元は残る', px.image.width === 384 && s.hasResult() && s.finish(DEFF).image.width === 768);
  s.commitPixel();
  let t2 = false;
  try { s.finish(DEFF); } catch { t2 = true; }
  check('session: ドット絵を確定すると AI の元は無い（掛け直しは断る）', t2 && !s.hasResult());
  s.prepare(crop, 2, 0); s.drop();
  check('session: drop で準備も結果も捨てる', !s.hasPending() && !s.hasResult());
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
