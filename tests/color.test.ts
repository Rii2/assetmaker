// Phase 3（色の管理）の試験。node --experimental-strip-types --no-warnings tests/color.test.ts
// GOLDEN=print で「既定の呼び方の出力」の SHA-256 の表を出す（変更前の実装で一度だけ取り、定数に固定した）。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { vectorize } from '../src/core/pipeline.ts';
import { reduceImage } from '../src/color/reduce.ts';
import { normalizeHex, parsePalette, serializePalette } from '../src/color/palette-io.ts';
import { createPaletteLibrary } from '../src/color/library.ts';
import { PaletteParseError, QUANTIZER_IDS, PROTECT_KEYS, type PaletteFormat } from '../src/color/types.ts';
import { crc32, zipStore } from '../src/util/zip.ts';
import { rgbToOklab } from '../src/core/color.ts';
import { quantize, TRANSPARENT } from '../src/core/quantize.ts';
import { DEFAULT_OPTIONS, type RGBAImage } from '../src/core/types.ts';
import { toSVG } from '../src/export/vector.ts';
import { createDocument } from '../src/psd-doc-worker.ts';
import { renderSharp } from '../src/export/render-node.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// ---- 試験の絵 ---------------------------------------------------------------------------------
/** 合成の絵: 平らな色・グラデーション・細線・半透明の縁・小さなハイライト・肌色 2 段・暗い影・透明の余白。決定的。 */
export function synthScene(w = 240, h = 180): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    const o = (y * w + x) * 4;
    data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x < 8 || y < 8) { put(x, y, 0, 0, 0, 0); continue; } // 透明の余白
      put(x, y, 70, 120, 200); // 青い地
      if (y > h * 0.7) put(x, y, 40 + Math.round(((x - 8) / (w - 8)) * 180), 160, 90 - Math.round(((x - 8) / (w - 8)) * 60)); // グラデーションの帯
    }
  const disc = (cx: number, cy: number, r: number, f: (d: number, x: number, y: number) => [number, number, number, number?] | null) => {
    for (let y = Math.max(0, cy - r - 2); y < Math.min(h, cy + r + 3); y++)
      for (let x = Math.max(0, cx - r - 2); x < Math.min(w, cx + r + 3); x++) {
        const d = Math.hypot(x - cx, y - cy);
        const c = f(d, x, y);
        if (c) put(x, y, c[0], c[1], c[2], c[3] ?? 255);
      }
  };
  // 肌: 明るい面と影の面（2 段）。縁はなめらか（アンチエイリアス）
  disc(70, 70, 42, (d, x, y) => {
    if (d > 42.5) return null;
    const cov = Math.max(0, Math.min(1, 42.5 - d));
    const skin = x - y > 14 ? [214, 150, 120] : [240, 196, 168];
    return [Math.round(skin[0] * cov + 70 * (1 - cov)), Math.round(skin[1] * cov + 120 * (1 - cov)), Math.round(skin[2] * cov + 200 * (1 - cov))];
  });
  // 暗い影の塊
  disc(170, 60, 22, (d) => (d <= 22 ? [34, 28, 48] : null));
  // 小さなハイライト
  disc(60, 52, 3, (d) => (d <= 3 ? [255, 250, 245] : null));
  // 半透明の縁を持つ円
  disc(180, 120, 20, (d) => (d <= 17 ? [230, 80, 90, 255] : d <= 20 ? [230, 80, 90, Math.round(255 * (1 - (d - 17) / 3) * 0.9)] : null));
  // 細線（暗い 1px）: 斜め 2 本と横 1 本
  for (let i = 0; i < 90; i++) {
    const x = 100 + i, y = 100 + Math.round(i * 0.35);
    if (x < w && y < h) put(x, y, 20, 20, 30);
    const y2 = 30 + Math.round(i * 0.1);
    if (x < w) put(x, y2, 24, 24, 36);
  }
  for (let x = 20; x < 120; x++) put(x, 150, 25, 25, 25);
  return { data, width: w, height: h };
}

async function loadPng(path: string): Promise<RGBAImage> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}
const LEA_PSD = new URL('./fixtures/layers/lea-layers.psd', import.meta.url);
export function loadLea(): RGBAImage | null {
  if (!existsSync(LEA_PSD)) return null;
  return createDocument(readFileSync(LEA_PSD), { render: renderSharp }).open().composite;
}
const fx = (n: string) => new URL('./fixtures/restore/' + n, import.meta.url);

const sha = (...parts: ArrayBufferView[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
  return h.digest('hex').slice(0, 16);
};

// ---- 変更前の実装の出力（既定の呼び方）。この値が動いたら「既定の出力が変わった」ということ -----------
// 形式: 絵 -> 色数 -> [quantize の index+rgb, vectorize(upscale 1) の toSVG]
const COLOR_COUNTS = [0, 8, 24, 64];
const GOLDEN: Record<string, Record<number, [string, string]>> = {
  'synth': {
    0: ['00dd2c34806dfe34', '57eed72836881c14'],
    8: ['ce376260bd5e0aca', 'ee1f375da93cbdab'],
    24: ['f923e3a6b88f39a5', 'e1f971fbb56f0f59'],
    64: ['a2010f54aebba770', '19d700672b157984'],
  },
  'lea': {
    0: ['dba9fd4d807b8eeb', '78504b0b9a757a56'],
    8: ['99a1cbcdbc43d96e', 'a8d29a4b469de11f'],
    24: ['f8839b8cb3d501ba', '2039b1fa42866581'],
    64: ['2b130cdfb33a6bd6', 'b15880fa6edcc387'],
  },
  'full-t': {
    0: ['6932a2f32760fe6e', '98652abe7451fff2'],
    8: ['b1c59c1274f4322e', 'ff818a559f2d5de7'],
    24: ['84f4bb2dffd682fb', 'f2719bb0abe5468d'],
    64: ['e699b93e6de3a290', '0a9f580e4107f58a'],
  },
  'full-w': {
    0: ['8097f60ec88ee7d0', 'c06a9c6e616d5b5e'],
    8: ['0bf7d0cf5e8dbe9b', '547e8c46e27a9493'],
    24: ['e214e34ede4f26f8', 'e7b6d406abc1586b'],
    64: ['5ab617e5c863e5dd', 'c6d48df3d24c0718'],
  },
  'crop-192': {
    0: ['1e1704197fc6602e', '6ab55615b9616290'],
    8: ['1d11212b46c2f1bc', '78e1d61ce3efff06'],
    24: ['6799559b46b6c070', '19b5cb41ecda7d6a'],
    64: ['5d7024977d4b3aba', 'e269450b4de625e8'],
  },
};

const scenes: [string, () => Promise<RGBAImage | null>][] = [
  ['synth', async () => synthScene()],
  ['lea', async () => loadLea()],
  ['full-t', async () => loadPng(fileURLToPath(fx('full-t.png')))],
  ['full-w', async () => loadPng(fileURLToPath(fx('full-w.png')))],
  ['crop-192', async () => loadPng(fileURLToPath(fx('crop-192.png')))],
];

async function golden() {
  const printing = process.env.GOLDEN === 'print';
  const table: typeof GOLDEN = {};
  for (const [name, load] of scenes) {
    const img = await load();
    if (!img) { console.log(`SKIP  golden ${name}（画像なし）`); continue; }
    table[name] = {};
    for (const colors of COLOR_COUNTS) {
      const q = quantize(img, colors);
      const qh = sha(q.index, q.rgb);
      const v = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, colors, upscale: 1 }).vector;
      const sh = createHash('sha256').update(toSVG(v, { gapFiller: false })).digest('hex').slice(0, 16);
      table[name][colors] = [qh, sh];
      if (!printing) {
        const g = GOLDEN[name]?.[colors];
        check(`既定の出力が変わらない: ${name} 色数${colors}`, !!g && g[0] === qh && g[1] === sh, g ? `quantize ${g[0] === qh ? 'ok' : qh + '≠' + g[0]} / svg ${g[1] === sh ? 'ok' : sh + '≠' + g[1]}` : '定数なし');
      }
    }
  }
  if (printing) console.log(JSON.stringify(table, null, 2));
}


// 既定の呼び方の変種（upscale 自動・切り抜き重ね・線画・背景除去）。synth と crop-192 だけ。
const VARIANTS: Record<string, Partial<import('../src/core/types.ts').VectorizeOptions>> = {
  auto24: { colors: 24, upscale: 0 },
  cutouts16: { colors: 16, upscale: 1, layering: 'cutouts' },
  lineart16: { colors: 16, upscale: 1, lineArt: { maxLightness: 'auto', maxWidth: 'auto' } },
  nobg8: { colors: 8, upscale: 1, removeBackground: true },
};
const GOLDEN_VARIANTS: Record<string, Record<string, string>> = {
  'synth': { auto24: '19204594c8d86ce0', cutouts16: 'c87fb6cfd1bb0604', lineart16: '51346b448aacf0d1', nobg8: '03bcdcf1d39eeb0a' },
  'crop-192': { auto24: 'e715373fe054ea7b', cutouts16: '0419b8fe676a9762', lineart16: '3820274c80564437', nobg8: '8d8f895aa23ea8f3' },
};
async function goldenVariants() {
  const printing = process.env.GOLDEN === 'print';
  const table: typeof GOLDEN_VARIANTS = {};
  for (const [name, load] of scenes) {
    if (name !== 'synth' && name !== 'crop-192') continue;
    const img = (await load())!;
    table[name] = {};
    for (const [vn, vo] of Object.entries(VARIANTS)) {
      const v = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, ...vo }).vector;
      const sh = createHash('sha256').update(toSVG(v, { gapFiller: true })).digest('hex').slice(0, 16);
      table[name][vn] = sh;
      if (!printing) check(`既定の出力が変わらない: ${name} ${vn}`, GOLDEN_VARIANTS[name]?.[vn] === sh, GOLDEN_VARIANTS[name]?.[vn] === sh ? '' : sh);
    }
  }
  if (printing) console.log(JSON.stringify(table, null, 2));
}

// ---- 道具 -------------------------------------------------------------------------------------
const lab3 = (r: number, g: number, b: number) => { const o = new Float32Array(3); rgbToOklab(r, g, b, o, 0); return o; };
/** 指定した画素の、入力と結果の OKLab の距離 × 100 の平均。 */
function setError(a: RGBAImage, b: RGBAImage, pixels: number[]): number {
  let s = 0;
  for (const p of pixels) {
    const x = lab3(a.data[p * 4], a.data[p * 4 + 1], a.data[p * 4 + 2]), y = lab3(b.data[p * 4], b.data[p * 4 + 1], b.data[p * 4 + 2]);
    s += Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  }
  return (s / pixels.length) * 100;
}
const blank = (w: number, h: number, c: [number, number, number, number]): RGBAImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(c, i * 4);
  return { data, width: w, height: h };
};
const hexOf = (d: Uint8ClampedArray | Uint8Array, i: number) => '#' + [0, 1, 2].map((j) => d[i + j].toString(16).padStart(2, '0')).join('');
const hexSet = (r: ReturnType<typeof reduceImage>) => new Set(r.palette.map((c) => '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('')));
type Protect = NonNullable<Parameters<typeof reduceImage>[1]['protect']>;
const ALL_PROTECT: Protect = { outline: true, skin: true, shadow: true, highlight: true, alpha: true, gradient: true };

async function main() {
  const lea = loadLea();
  const synth = synthScene();
  await edgeCases();
  await methods(synth, lea);
  await fixedPalette(synth);
  await protection(synth, lea);
  await reduceChecks(synth, lea);
  paletteIo();
  library();
  zip();
}

// ---- 端の入力 --------------------------------------------------------------------------------
async function edgeCases() {
  const e0 = quantize({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, 8);
  check('0×0: quantize は空を返す', e0.count === 0 && e0.index.length === 0);
  const r0 = reduceImage({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, { colors: 8 });
  check('0×0: reduceImage は空を返す', r0.image.width === 0 && r0.palette.length === 0 && r0.error === 0);
  const one = reduceImage(blank(1, 1, [10, 200, 30, 255]), { colors: 16 });
  check('1×1: 1 色', one.palette.length === 1 && one.image.data[0] === 10 && one.image.data[1] === 200 && one.image.data[3] === 255, JSON.stringify(one.palette));
  const clear = blank(9, 9, [5, 6, 7, 0]);
  for (const method of QUANTIZER_IDS) {
    const r = reduceImage(clear, { colors: 8, quantizer: method, protect: ALL_PROTECT });
    check(`全部透明 (${method}): 色 0・入力のまま`, r.palette.length === 0 && r.error === 0 && r.image.data.every((v, i) => v === clear.data[i]));
  }
  const fixedClear = reduceImage(clear, { colors: 8, fixedPalette: [{ r: 1, g: 2, b: 3 }, { r: 4, g: 5, b: 6 }] });
  check('全部透明 + 固定パレット: 落ちない', fixedClear.palette.length === 0);
  const flat = blank(32, 32, [90, 90, 200, 255]);
  for (const method of QUANTIZER_IDS) {
    const r = reduceImage(flat, { colors: 64, quantizer: method, protect: ALL_PROTECT });
    check(`1 色だけ (${method}): 1 色・そのまま`, r.palette.length === 1 && r.error < 0.5 && r.image.data[0] === 90 && r.image.data[2] === 200, `${r.palette.length} 色 err ${r.error.toFixed(3)}`);
  }
  const half = blank(20, 20, [255, 0, 0, 255]);
  for (let i = 0; i < 200; i++) half.data[i * 4 + 3] = 0; // 上半分が透明
  const rh = reduceImage(half, { colors: 4 });
  check('一部だけ透明: 透明部分のアルファは入力のまま', rh.image.data[3] === 0 && rh.image.data[300 * 4 + 3] === 255 && rh.image.data[300 * 4] === 255);
  // 24M 画素（落ちないことだけ）
  const W = 6000, H = 4000;
  const huge = { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
  for (let i = 0; i < W * H; i++) { const x = i % W, y = (i / W) | 0; huge.data[i * 4] = (x >> 5) & 255; huge.data[i * 4 + 1] = (y >> 5) & 255; huge.data[i * 4 + 2] = ((x ^ y) >> 4) & 255; huge.data[i * 4 + 3] = 255; }
  const t = performance.now();
  const rb = reduceImage(huge, { colors: 16, quantizer: 'wu', protect: { shadow: true, gradient: true } });
  check('24M 画素: 落ちずに減色できる', rb.palette.length >= 2 && rb.palette.length <= 16 && rb.image.width === W, `${rb.palette.length} 色 ${Math.round(performance.now() - t)} ms`);
}

// ---- 方式 4 つ -------------------------------------------------------------------------------
async function methods(synth: RGBAImage, lea: RGBAImage | null) {
  const targets: [string, RGBAImage][] = [['synth', synth]];
  if (lea) targets.push(['lea', lea]);
  for (const [name, img] of targets) {
    const errs: Record<string, number[]> = {};
    for (const method of QUANTIZER_IDS) {
      errs[method] = [];
      for (const colors of [8, 16, 64, 256]) {
        const a = reduceImage(img, { colors, quantizer: method });
        const b = reduceImage(img, { colors, quantizer: method });
        const same = a.image.data.every((v, i) => v === b.image.data[i]);
        const share = a.palette.reduce((x, c) => x + c.share, 0);
        check(`${name} ${method} ${colors}色: 色数 ≤ 指定・決定的・割合の合計 1`, a.palette.length >= 1 && a.palette.length <= colors && same && Math.abs(share - 1) < 1e-6, `${a.palette.length} 色 err ${a.error.toFixed(2)} ${Math.round(a.ms)}ms`);
        errs[method].push(a.error);
      }
    }
    for (const method of QUANTIZER_IDS) check(`${name} ${method}: 色数を増やすと誤差が増えない（8→256）`, errs[method][3] <= errs[method][0] + 1e-9, errs[method].map((v) => v.toFixed(2)).join(' → '));
    if (process.env.TABLE) console.log(`TABLE ${name}`, JSON.stringify(errs));
  }
  const q = quantize(synth, 24, 1, undefined, { method: 'octree' });
  let okIdx = true;
  for (const c of q.index) if (c !== TRANSPARENT && c >= q.count) okIdx = false;
  check('octree: index が範囲内', okIdx && q.count <= 24);
  const q256 = quantize(lea ?? synth, 999);
  check('maxColors 999 は 256 に丸める', q256.count <= 256 && q256.rgb.length === q256.count * 3);
  if (lea) {
    const a = reduceImage(lea, { colors: 64 }), b = reduceImage(lea, { colors: 256 });
    check('Lea: 256 色は 64 色より色が多く誤差が小さい', b.palette.length > a.palette.length && b.error < a.error, `${a.palette.length} → ${b.palette.length} 色 / ${a.error.toFixed(3)} → ${b.error.toFixed(3)}`);
  }
}

// ---- 固定パレット ----------------------------------------------------------------------------
async function fixedPalette(synth: RGBAImage) {
  const fixed = [{ r: 255, g: 255, b: 255 }, { r: 20, g: 20, b: 30 }, { r: 70, g: 120, b: 200 }, { r: 240, g: 196, b: 168 }, { r: 70, g: 120, b: 200 }];
  const allowed = new Set(['#ffffff', '#14141e', '#4678c8', '#f0c4a8']);
  const r = reduceImage(synth, { colors: 64, fixedPalette: fixed });
  const outside = [...hexSet(r)].filter((h) => !allowed.has(h));
  check('固定パレット: 結果の色は渡した色だけ（重複は 1 つ）', outside.length === 0 && r.palette.length <= 4, `外れ ${outside.join(',')} / ${r.palette.length} 色`);
  const hard = reduceImage(synth, { colors: 64, fixedPalette: fixed, keepEdges: false });
  let off = 0;
  for (let i = 0; i < hard.image.data.length; i += 4) if (synth.data[i + 3] >= 128 && !allowed.has(hexOf(hard.image.data, i))) off++;
  check('固定パレット + keepEdges なし: 全画素が渡した色', off === 0, `外れ ${off} 画素`);
  const again = reduceImage(hard.image, { colors: 64, fixedPalette: fixed, keepEdges: false });
  check('固定パレット: もう一度かけても変わらない', again.image.data.every((v, i) => v === hard.image.data[i]));
  const q = quantize(synth, 0, 1, undefined, { fixed: [{ r: 1, g: 2, b: 3 }, { r: 250, g: 250, b: 250 }, { r: 1, g: 2, b: 3 }] });
  check('固定パレット: rgb は渡した値そのまま・重複は除く', q.count <= 2 && [...q.rgb].every((v, i) => (i % 3 === 0 ? v === 1 || v === 250 : true)), `count ${q.count}`);
  const nothing = quantize(synth, 8, 1, undefined, { fixed: [] });
  const plain = quantize(synth, 8);
  check('fixed が空配列なら学習する（今までと同じ）', nothing.count === plain.count && sha(nothing.index, nothing.rgb) === sha(plain.index, plain.rgb));
  const many256 = Array.from({ length: 300 }, (_, i) => ({ r: i % 256, g: (i * 7) % 256, b: (i * 13) % 256 }));
  const rm = reduceImage(synth, { colors: 2, fixedPalette: many256 });
  check('固定パレット 300 色: 256 色までで落ちない', rm.palette.length <= 256 && rm.palette.length >= 1);
}

// ---- 色の保護 --------------------------------------------------------------------------------
async function protection(synth: RGBAImage, lea: RGBAImage | null) {
  const w = synth.width;
  // 青い地の上に小さな白いハイライトを足した絵
  const sc = { data: new Uint8ClampedArray(synth.data), width: w, height: synth.height };
  for (let y = 0; y < sc.height; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 205, y - 30) <= 3) sc.data.set([255, 252, 245, 255], (y * w + x) * 4);
  const sets: Record<string, number[]> = { outline: [], highlight: [], skinLight: [], skinDark: [], gradient: [] };
  for (let i = 0; i < 90; i++) sets.outline.push((100 + Math.round(i * 0.35)) * w + 100 + i);
  for (let x = 20; x < 120; x++) sets.outline.push(150 * w + x);
  for (let y = 27; y <= 33; y++) for (let x = 202; x <= 208; x++) if (Math.hypot(x - 205, y - 30) <= 2.5) sets.highlight.push(y * w + x);
  for (let y = 40; y < 110; y++) for (let x = 30; x < 110; x++) if (Math.hypot(x - 70, y - 70) < 38 && Math.hypot(x - 60, y - 52) > 6) sets[x - y > 14 ? 'skinDark' : 'skinLight'].push(y * w + x);
  for (let y = 130; y < 175; y++) for (let x = 20; x < 230; x++) sets.gradient.push(y * w + x);
  const e = (K: number, set: string, protect?: Protect) => setError(sc, reduceImage(sc, { colors: K, protect }).image, sets[set]);
  const gain = (K: number, key: keyof Protect, set: string) => {
    const a = e(K, set), b = e(K, set, { [key]: true });
    check(`保護 ${key} (${K}色): ${set} の誤差が下がる`, b < a * 0.8, `${a.toFixed(2)} → ${b.toFixed(2)}`);
  };
  gain(4, 'outline', 'outline'); gain(6, 'outline', 'outline');
  gain(4, 'highlight', 'highlight'); gain(6, 'highlight', 'highlight');
  gain(4, 'skin', 'skinLight'); gain(4, 'skin', 'skinDark'); gain(6, 'skin', 'skinDark');
  gain(4, 'gradient', 'gradient'); gain(8, 'gradient', 'gradient');
  // 影: 実物の暗い画素（不透明な画素の L の下位 20%）
  if (lea) {
    const n = lea.width * lea.height;
    const L: number[] = [];
    for (let p = 0; p < n; p++) if (lea.data[p * 4 + 3] >= 128) L.push(lab3(lea.data[p * 4], lea.data[p * 4 + 1], lea.data[p * 4 + 2])[0]);
    L.sort((a, b) => a - b);
    const p20 = L[Math.floor(L.length * 0.2)];
    const dark: number[] = [];
    for (let p = 0; p < n; p++) if (lea.data[p * 4 + 3] >= 128 && lab3(lea.data[p * 4], lea.data[p * 4 + 1], lea.data[p * 4 + 2])[0] <= p20) dark.push(p);
    for (const K of [8, 16]) {
      const a = setError(lea, reduceImage(lea, { colors: K }).image, dark), b = setError(lea, reduceImage(lea, { colors: K, protect: { shadow: true } }).image, dark);
      check(`保護 shadow (Lea ${K}色): 暗い画素の誤差が増えない（8 色では下がる）`, K === 8 ? b < a : b <= a + 1e-9, `${a.toFixed(3)} → ${b.toFixed(3)}`);
    }
  }
  // alpha: 半透明の輪の色（緑）がパレットの色にならない
  {
    const n = 64, img = blank(n, n, [60, 60, 220, 255]);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - 32, y - 32);
      if (d <= 16) img.data.set([220, 40, 40, 255], (y * n + x) * 4);
      else if (d <= 22) img.data.set([20, 230, 40, 200], (y * n + x) * 4);
    }
    const green = lab3(20, 230, 40);
    const hasGreen = (r: ReturnType<typeof reduceImage>) => r.palette.some((c) => { const l = lab3(c.r, c.g, c.b); return Math.hypot(l[0] - green[0], l[1] - green[1], l[2] - green[2]) < 0.05; });
    const a = reduceImage(img, { colors: 3 }), b = reduceImage(img, { colors: 3, protect: { alpha: true } });
    check('保護 alpha: 半透明の輪の色がパレットに入らない（入れないときは入る）', hasGreen(a) && !hasGreen(b), `なし ${hasGreen(a)} / あり ${hasGreen(b)}`);
    check('保護 alpha: 半透明しかない絵でも落ちない', reduceImage(blank(8, 8, [10, 20, 30, 128]), { colors: 4, protect: { alpha: true } }).palette.length === 1);
  }
  for (const method of QUANTIZER_IDS) for (const key of PROTECT_KEYS) {
    const r = reduceImage(sc, { colors: 8, quantizer: method, protect: { [key]: true } });
    check(`保護 ${key} × ${method}: 色数 ≤ 8`, r.palette.length >= 1 && r.palette.length <= 8, `${r.palette.length} 色`);
  }
  const all = reduceImage(sc, { colors: 3, protect: ALL_PROTECT });
  check('保護を全部入れても指定の色数（3）を超えない', all.palette.length <= 3, `${all.palette.length} 色`);
  const off = quantize(synth, 12, 1, undefined, { method: 'kmeans', protect: { outline: false, skin: false } });
  const plain = quantize(synth, 12);
  check('protect が全部 false なら既定と同じ出力', sha(off.index, off.rgb) === sha(plain.index, plain.rgb));
}

// ---- reduceImage -----------------------------------------------------------------------------
async function reduceChecks(synth: RGBAImage, lea: RGBAImage | null) {
  const r = reduceImage(synth, { colors: 8 });
  check('reduceImage: 同じ大きさ・アルファは入力のまま', r.image.width === synth.width && r.image.height === synth.height && r.image.data.every((v, i) => i % 4 !== 3 || v === synth.data[i]));
  const hard = reduceImage(synth, { colors: 8, keepEdges: false });
  const hs = hexSet(hard);
  let off = 0;
  for (let i = 0; i < hard.image.data.length; i += 4) if (synth.data[i + 3] >= 128 && !hs.has(hexOf(hard.image.data, i))) off++;
  check('keepEdges なし: 全画素がパレットの色', off === 0, `外れ ${off}`);
  check('keepEdges あり: 誤差は なし 以下', r.error <= hard.error + 1e-9, `${r.error.toFixed(3)} ≤ ${hard.error.toFixed(3)}`);
  check('palette は多い順・割合の合計 1', r.palette.every((c, i) => i === 0 || r.palette[i - 1].share >= c.share) && Math.abs(r.palette.reduce((s, c) => s + c.share, 0) - 1) < 1e-6);
  if (lea) {
    const N = 1300, big = new Uint8ClampedArray(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const o = (Math.floor((y * lea.height) / N) * lea.width + Math.floor((x * lea.width) / N)) * 4;
      big.set(lea.data.subarray(o, o + 4), (y * N + x) * 4);
    }
    const t1 = performance.now();
    const rb = reduceImage({ data: big, width: N, height: N }, { colors: 64 });
    const ms = performance.now() - t1;
    check('1300×1300・64 色が 1 秒以内', ms < 1000, `${Math.round(ms)} ms（${rb.palette.length} 色）`);
  }
}

// ---- パレットの読み書き ----------------------------------------------------------------------
const raises = (fn: () => unknown) => { try { fn(); return null; } catch (e) { return e as Error; } };
function paletteIo() {
  check('normalizeHex', normalizeHex('#abc') === '#aabbcc' && normalizeHex('ABCDEF') === '#abcdef' && normalizeHex(' #AaBbCc ') === '#aabbcc' && normalizeHex('#abcd') === null && normalizeHex('xyz') === null && normalizeHex('') === null && normalizeHex('#12345g') === null);
  const colors = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#123456', '#abcdef', '#7f7f80'];
  const FMTS: PaletteFormat[] = ['json', 'gpl', 'ase', 'hex'];
  for (const fmt of FMTS) {
    const bytes = serializePalette({ name: '試験パレット', colors }, fmt);
    const back = parsePalette(bytes, `x.${fmt}`);
    check(`往復 ${fmt}: 同じ色の並び`, JSON.stringify(back.colors) === JSON.stringify(colors), back.colors.join(','));
    if (fmt === 'json' || fmt === 'gpl') check(`往復 ${fmt}: 名前も戻る`, back.name === '試験パレット', back.name);
    check(`往復 ${fmt}: 拡張子が違っても中身で判定`, JSON.stringify(parsePalette(bytes, 'whatever.bin').colors) === JSON.stringify(colors));
  }
  const full = Array.from({ length: 256 }, (_, i) => '#' + [i, 255 - i, (i * 3) % 256].map((v) => v.toString(16).padStart(2, '0')).join(''));
  for (const fmt of FMTS) check(`256 色の往復 ${fmt}`, JSON.stringify(parsePalette(serializePalette({ name: 'n', colors: full }, fmt), 'a.' + fmt).colors) === JSON.stringify(full));
  const over = Array.from({ length: 257 }, (_, i) => '#' + [i % 256, 0, Math.floor(i / 256)].map((v) => v.toString(16).padStart(2, '0')).join(''));
  for (const fmt of FMTS) {
    const e = raises(() => parsePalette(serializePalette({ name: 'n', colors: over }, fmt), 'a.' + fmt));
    check(`257 色は PaletteParseError (${fmt})`, e instanceof PaletteParseError && /256/.test(e.message), e?.message);
  }
  const ase = serializePalette({ name: 'n', colors }, 'ase');
  const ase2 = ase.slice();
  new DataView(ase2.buffer).setUint32(14, 0x7fffffff); // 1 つ目のブロックの長さを壊す
  const enc = (t: string) => new TextEncoder().encode(t);
  const bad: [string, Uint8Array, string][] = [
    ['空の HEX', new Uint8Array(0), 'a.hex'],
    ['色のない JSON', enc('{"colors":[]}'), 'a.json'],
    ['壊れた JSON', enc('{"colors":['), 'a.json'],
    ['色でない行の HEX', enc('ff0000\nnot a color\n'), 'a.hex'],
    ['色のない GPL', enc('GIMP Palette\nName: x\n#\n'), 'a.gpl'],
    ['範囲外の GPL', enc('GIMP Palette\n300 0 0 x\n'), 'a.gpl'],
    ['途中で切れた ASE', ase.slice(0, ase.length - 7), 'a.ase'],
    ['短すぎる ASE', ase.slice(0, 8), 'a.ase'],
    ['長さの壊れた ASE', ase2, 'a.ase'],
    ['ASE でない .ase', enc('hello'), 'a.ase'],
  ];
  for (const [name, bytes, file] of bad) {
    const e = raises(() => parsePalette(bytes, file));
    check(`失敗は PaletteParseError: ${name}`, e instanceof PaletteParseError && e.message.length > 0, e?.message);
  }
  check('GPL: # の行・空行・名前つきの行を読む', JSON.stringify(parsePalette(enc('GIMP Palette\nName: テスト\nColumns: 4\n# memo\n\n  0   0   0\tblack\n255 128   0 orange peel\n'), 'a.gpl').colors) === JSON.stringify(['#000000', '#ff8000']));
  check('HEX: # は有っても無くても・3 桁も', JSON.stringify(parsePalette(enc('#FF0000\r\n00ff00\n\nabc\n'), 'p.hex').colors) === JSON.stringify(['#ff0000', '#00ff00', '#aabbcc']));
  check('JSON: 配列だけでも読む・名前はファイル名', (() => { const r = parsePalette(enc('["#fff","#000"]'), 'dir/mine.json'); return r.name === 'mine' && r.colors.join() === '#ffffff,#000000'; })());
  // UTF-16（BOM つき）の .hex（Windows のメモ帳などが保存する）
  const u16 = (str: string, le: boolean) => { const b = new Uint8Array(2 + str.length * 2); b[0] = le ? 0xff : 0xfe; b[1] = le ? 0xfe : 0xff; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); b[2 + i * 2 + (le ? 0 : 1)] = c & 255; b[2 + i * 2 + (le ? 1 : 0)] = c >> 8; } return b; };
  for (const le of [true, false]) {
    const r = raises(() => parsePalette(u16('#FF0000\r\n#00ff00\r\n', le), 'u.hex'));
    check(`HEX: UTF-16 ${le ? 'LE' : 'BE'}（BOM つき）も読める`, !(r instanceof Error) && JSON.stringify(parsePalette(u16('#FF0000\r\n#00ff00\r\n', le), 'u.hex').colors) === JSON.stringify(['#ff0000', '#00ff00']), r?.message);
  }
  check('GPL: UTF-16 も読める', JSON.stringify(parsePalette(u16('GIMP Palette\n255 0 0 a\n0 0 255 b\n', true), 'a.gpl').colors) === JSON.stringify(['#ff0000', '#0000ff']));
  // Shift_JIS（色名が日本語の古い GPL・HEX・JSON）。UTF-8 として読めないときだけ Shift_JIS で読み直す。バイト列は手で組む（赤=90 D4・青=90 C2・テスト=83 65 83 58 83 67）。
  const SJ = { aka: [0x90, 0xd4], ao: [0x90, 0xc2], test: [0x83, 0x65, 0x83, 0x58, 0x83, 0x67] };
  const bytesOf = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p)));
  {
    const gpl = bytesOf('GIMP Palette\r\nName: ', SJ.test, '\r\nColumns: 2\r\n255 0 0 ', SJ.aka, '\r\n0 0 255 ', SJ.ao, '\r\n');
    const r = parsePalette(gpl, 'sj.gpl');
    check('GPL: Shift_JIS の色名・パレット名でも読める（名前が化けない）', r.colors.join() === '#ff0000,#0000ff' && r.name === 'テスト', JSON.stringify(r));
    check('GPL: Shift_JIS でも拡張子が違っても読める', parsePalette(gpl, 'sj.txt').colors.join() === '#ff0000,#0000ff');
    check('HEX: Shift_JIS のコメント行（; の行）があっても読める', parsePalette(bytesOf('; ', SJ.aka, '\r\n#ff0000\r\n#0000ff\r\n'), 'sj.hex').colors.join() === '#ff0000,#0000ff');
    const js = parsePalette(bytesOf('{"name":"', SJ.test, '","colors":["#fff","#000"]}'), 'sj.json');
    check('JSON: Shift_JIS の name でも読める', js.name === 'テスト' && js.colors.join() === '#ffffff,#000000', JSON.stringify(js));
    // 今までの動き: UTF-8（BOM あり・なし）は変えない
    const utf = 'GIMP Palette\nName: 赤と青\n255 0 0 赤\n0 0 255 青\n';
    const noBom = parsePalette(new TextEncoder().encode(utf), 'u.gpl');
    const bom = parsePalette(bytesOf([0xef, 0xbb, 0xbf], utf), 'u.gpl');
    check('GPL: UTF-8（BOM なし）は今までどおり', noBom.name === '赤と青' && noBom.colors.join() === '#ff0000,#0000ff', JSON.stringify(noBom));
    check('GPL: UTF-8（BOM あり）は今までどおり（BOM は名前に混ざらない）', bom.name === '赤と青' && bom.colors.join() === '#ff0000,#0000ff', JSON.stringify(bom));
    check('HEX: UTF-8（BOM あり）の先頭行が読める', parsePalette(bytesOf([0xef, 0xbb, 0xbf], '#ff0000\n#00ff00\n'), 'b.hex').colors.join() === '#ff0000,#00ff00');
    check('ASCII だけの物は変わらない', parsePalette(enc('#112233\n'), 'a.hex').colors.join() === '#112233');
  }
  // ASE の他の色モデル（手で組む）
  const mk = (model: string, vals: number[]) => {
    const nameLen = 2, body = 2 + nameLen * 2 + 4 + vals.length * 4 + 2;
    const b = new Uint8Array(12 + 6 + body), dv = new DataView(b.buffer);
    b.set([0x41, 0x53, 0x45, 0x46]); dv.setUint16(4, 1); dv.setUint32(8, 1);
    dv.setUint16(12, 1); dv.setUint32(14, body); dv.setUint16(18, nameLen); dv.setUint16(20, 0x61); dv.setUint16(22, 0);
    for (let i = 0; i < 4; i++) b[24 + i] = model.charCodeAt(i);
    vals.forEach((v, i) => dv.setFloat32(28 + i * 4, v));
    return b;
  };
  check('ASE: Gray', parsePalette(mk('Gray', [0.5]), 'g.ase').colors[0] === '#808080');
  check('ASE: CMYK（単純換算）', parsePalette(mk('CMYK', [0, 1, 1, 0]), 'c.ase').colors[0] === '#ff0000' && parsePalette(mk('CMYK', [0, 0, 0, 1]), 'c.ase').colors[0] === '#000000');
  const white = parsePalette(mk('LAB ', [1, 0, 0]), 'l.ase').colors[0], black = parsePalette(mk('LAB ', [0, 0, 0]), 'l.ase').colors[0];
  const red = parsePalette(mk('LAB ', [0.5, 70, 50]), 'l.ase').colors[0];
  check('ASE: LAB (D50 → sRGB)', white === '#ffffff' && black === '#000000' && parseInt(red.slice(1, 3), 16) > 200 && parseInt(red.slice(3, 5), 16) < 100, `${white} ${black} ${red}`);
  {
    const grp = (type: number, name: string) => { const len = name ? 2 + (name.length + 1) * 2 : 0; const b = new Uint8Array(6 + len), dv = new DataView(b.buffer); dv.setUint16(0, type); dv.setUint32(2, len); if (name) { dv.setUint16(6, name.length + 1); for (let i = 0; i < name.length; i++) dv.setUint16(8 + i * 2, name.charCodeAt(i)); } return b; };
    const parts = [grp(0xc001, 'Group'), ase.slice(12), grp(0xc002, '')];
    const out = new Uint8Array(12 + parts.reduce((s, x) => s + x.length, 0));
    out.set(ase.slice(0, 12)); new DataView(out.buffer).setUint32(8, colors.length + 2);
    let pos = 12; for (const x of parts) { out.set(x, pos); pos += x.length; }
    check('ASE: グループのブロックは飛ばして色だけ読む', JSON.stringify(parsePalette(out, 'g.ase').colors) === JSON.stringify(colors));
  }
  check('serializePalette: 不正な色は拒む', !!raises(() => serializePalette({ name: 'n', colors: ['red'] }, 'json')));
  check('ASE のヘッダ', (() => { const a = serializePalette({ name: 'n', colors: ['#010203'] }, 'ase'); return String.fromCharCode(...a.slice(0, 4)) === 'ASEF' && new DataView(a.buffer).getUint32(8) === 1; })());
}

// ---- 保管庫 ----------------------------------------------------------------------------------
function library() {
  const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  const st = mem();
  const lib = createPaletteLibrary(st);
  check('空の保管庫', lib.list().length === 0);
  const a = lib.save('空', ['#fff', '#000000']);
  const b = lib.save('空', ['#112233', '#445566', '#778899']);
  const c = lib.save('空', ['#000', '#111']);
  check('同じ名前は「名前 2」「名前 3」', a.name === '空' && b.name === '空 2' && c.name === '空 3', [a.name, b.name, c.name].join(','));
  check('色は #rrggbb（小文字）に直して保存', a.colors.join() === '#ffffff,#000000');
  check('新しい順', lib.list().map((p) => p.id).join() === [c.id, b.id, a.id].join());
  lib.rename(b.id, '空 3');
  check('rename: 重なる名前は番号をつける', lib.list().find((p) => p.id === b.id)!.name === '空 3 2', lib.list().map((p) => p.name).join('|'));
  lib.rename(b.id, '  ');
  check('rename: 空の名前は「パレット」', lib.list().find((p) => p.id === b.id)!.name === 'パレット');
  lib.remove(a.id);
  check('remove', lib.list().length === 2 && !lib.list().some((p) => p.id === a.id));
  lib.remove('nope'); lib.rename('nope', 'x');
  check('知らない id は何もしない', lib.list().length === 2);
  check('別のインスタンスからも同じ内容が見える', createPaletteLibrary(st).list().length === 2);
  for (let i = 0; i < 60; i++) lib.save(`p${i}`, ['#000000', '#ffffff']);
  const l = lib.list();
  check('上限 50 件（古い物から捨てる）', l.length === 50 && l[0].name === 'p59' && l[49].name === 'p10', `${l.length} 件 ${l[0].name}..${l[l.length - 1].name}`);
  for (const junk of ['{oops', '"str"', '{"a":1}', '[1,2,{"id":1}]', 'null', '[{"id":"x","name":"n","colors":["zzz"],"createdAt":1}]']) {
    const s = mem(); s.m.set('assetmaker.palettes', junk);
    let ok = false; try { ok = createPaletteLibrary(s).list().length === 0; } catch { ok = false; }
    check(`壊れた内容は空として扱う: ${junk.slice(0, 20)}`, ok);
  }
  const s3 = mem(); s3.m.set('assetmaker.palettes', JSON.stringify([{ id: 'ok', name: 'n', colors: ['#fff', '#000'], createdAt: 1 }, 5, { id: 1 }]));
  check('壊れた項目だけ捨てる', createPaletteLibrary(s3).list().length === 1);
  const s4 = mem(); s4.m.set('assetmaker.palettes', JSON.stringify([
    { id: 'a', name: '', colors: ['#fff', '#000'], createdAt: 1 },
    { id: 'a', name: '2 件目', colors: ['#f00', '#0f0'], createdAt: 2 },
    { id: 'b', name: '   ', colors: ['#f00', '#0f0'], createdAt: 3 },
  ]));
  const l4 = createPaletteLibrary(s4).list();
  check('読み込み: 名前が空の物は「パレット」・同じ id の 2 件目以降は捨てる', l4.length === 2 && l4.every((p) => p.name === 'パレット') && l4.filter((p) => p.id === 'a').length === 1 && l4.find((p) => p.id === 'a')?.colors[0] === '#ffffff', JSON.stringify(l4.map((p) => [p.id, p.name])));
  const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  const msg = raises(() => createPaletteLibrary(full).save('x', ['#000000', '#ffffff']))?.message ?? '';
  check('保存の失敗は日本語の Error', /保存できません/.test(msg), msg);
  const bad = raises(() => lib.save('x', ['#000000']))?.message ?? '';
  check('1 色・不正な色は保存を拒む', /正しくありません/.test(bad), bad);
  const k2 = createPaletteLibrary(st, 'other.key'); k2.save('z', ['#000000', '#ffffff']);
  check('key を変えると別の置き場', k2.list().length === 1 && lib.list().length === 50);
}

// ---- ZIP -------------------------------------------------------------------------------------
function zip() {
  check('crc32', crc32(new TextEncoder().encode('123456789')) === 0xcbf43926 && crc32(new Uint8Array(0)) === 0);
  const files = [
    { name: 'a.png', data: new Uint8Array([1, 2, 3, 4, 5]) },
    { name: 'a.png', data: new Uint8Array([9]) },
    { name: 'パレット/日本語.txt', data: new TextEncoder().encode('こんにちは') },
    { name: 'empty', data: new Uint8Array(0) },
    { name: 'a.png', data: new Uint8Array([7, 7]) },
  ];
  const z = zipStore(files);
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const eocd = z.length - 22;
  check('ZIP: 終端レコードと件数', dv.getUint32(eocd, true) === 0x06054b50 && dv.getUint16(eocd + 10, true) === 5 && dv.getUint16(eocd + 8, true) === 5);
  const got: { name: string; data: Uint8Array; ok: boolean }[] = [];
  let pos = dv.getUint32(eocd + 16, true);
  for (let i = 0; i < 5; i++) {
    const sig = dv.getUint32(pos, true), flags = dv.getUint16(pos + 8, true), crc = dv.getUint32(pos + 16, true), size = dv.getUint32(pos + 24, true);
    const nl = dv.getUint16(pos + 28, true), off = dv.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(z.subarray(pos + 46, pos + 46 + nl));
    const lnl = dv.getUint16(off + 26, true);
    const data = z.subarray(off + 30 + lnl, off + 30 + lnl + size);
    got.push({ name, data, ok: sig === 0x02014b50 && (flags & 0x800) !== 0 && crc32(data) === crc && dv.getUint32(off, true) === 0x04034b50 && dv.getUint32(off + 14, true) === crc });
    pos += 46 + nl;
  }
  check('ZIP: 中央ディレクトリ・ローカルヘッダ・CRC・UTF-8 フラグが一致', got.every((g) => g.ok));
  check('ZIP: 同名は「名前 (2)」「名前 (3)」・日本語の名前', got.map((g) => g.name).join('|') === 'a.png|a (2).png|パレット/日本語.txt|empty|a (3).png', got.map((g) => g.name).join('|'));
  check('ZIP: 中身が戻る', got[0].data.join() === '1,2,3,4,5' && new TextDecoder().decode(got[2].data) === 'こんにちは' && got[3].data.length === 0 && got[4].data.join() === '7,7');
  check('ZIP: 空の一覧も書ける', zipStore([]).length === 22);
  if (process.env.ZIP_OUT) writeFileSync(process.env.ZIP_OUT, z);
}

// 目視用の道具（scratchpad の script）が synthScene などを import できるよう、直接実行のときだけ試験を走らせる。
const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('tests/color.test.ts');
if (isMain) {
  await golden();
  await goldenVariants();
  await main();

  if (failures > 0) { console.log(`\n${failures} 件失敗`); process.exit(1); }
  console.log('\nすべて通りました');
}
