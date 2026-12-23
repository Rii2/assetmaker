// Phase 4（ベクターの最適化）の試験。
// Run with: node --experimental-strip-types --no-warnings tests/optimize.test.ts
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { optimizeVector, countNodes } from '../src/core/optimize.ts';
import { vectorize } from '../src/core/pipeline.ts';
import { CMD_C, CMD_L, CMD_M, CMD_Z, DEFAULT_OPTIONS, type RGBAImage, type VectorImage, type VectorShape } from '../src/core/types.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { toDXF, toEPS, toOutlineSVG, toPDF, toSVG, walkPath } from '../src/export/vector.ts';
import { buildReport, diffVectors, measure } from '../src/vecopt/report.ts';
import { DIFF_WARN, OPTIMIZE_PRESETS, type OptimizeOptions } from '../src/vecopt/types.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
const STD = OPTIMIZE_PRESETS.standard;
const tolOf = (o: OptimizeOptions) => o.simplify * o.simplify * 1.5 + o.smooth * 1.0;

// ---- 作図の補助 -------------------------------------------------------------------------------------
type RGB3 = [number, number, number];
const shape = (c: RGB3, path: number[] | Float32Array, role?: 'line'): VectorShape => ({ r: c[0], g: c[1], b: c[2], path: Float32Array.from(path), ...(role ? { role } : {}) });
const vec = (shapes: VectorShape[], w: number, h: number): VectorImage => ({ width: w, height: h, shapes, palette: [{ r: 1, g: 2, b: 3, share: 1 }], basePalette: [{ r: 4, g: 5, b: 6, share: 1 }], scale: 2, stats: { regions: shapes.length, nodes: 0, ms: 7 } });
const poly = (pts: [number, number][]): number[] => {
  const p: number[] = [CMD_M, pts[0][0], pts[0][1]];
  for (let i = 1; i < pts.length; i++) p.push(CMD_L, pts[i][0], pts[i][1]);
  p.push(CMD_L, pts[0][0], pts[0][1], CMD_Z);
  return p;
};
/** 辺を step ごとに細かく分けた長方形（途中の点は一直線上） */
const denseRect = (x: number, y: number, w: number, h: number, step: number): number[] => {
  const pts: [number, number][] = [];
  for (let t = 0; t < w; t += step) pts.push([x + t, y]);
  for (let t = 0; t < h; t += step) pts.push([x + w, y + t]);
  for (let t = 0; t < w; t += step) pts.push([x + w - t, y + h]);
  for (let t = 0; t < h; t += step) pts.push([x, y + h - t]);
  return poly(pts);
};
const rect = (x: number, y: number, w: number, h: number) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
/** 楕円を n 個の 3 次ベジェで（rx = ry で円） */
const ellipse = (cx: number, cy: number, rx: number, ry: number, n: number, cw = true): number[] => {
  const p: number[] = [CMD_M, cx + rx, cy];
  const a = (4 / 3) * Math.tan(Math.PI / (2 * n));
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * 2 * Math.PI * (cw ? 1 : -1), t1 = ((i + 1) / n) * 2 * Math.PI * (cw ? 1 : -1);
    const d = cw ? a : -a;
    p.push(CMD_C,
      cx + rx * (Math.cos(t0) - d * Math.sin(t0)), cy + ry * (Math.sin(t0) + d * Math.cos(t0)),
      cx + rx * (Math.cos(t1) + d * Math.sin(t1)), cy + ry * (Math.sin(t1) - d * Math.cos(t1)),
      cx + rx * Math.cos(t1), cy + ry * Math.sin(t1));
  }
  p.push(CMD_Z);
  return p;
};
const anchors = (path: Float32Array): [number, number][] => {
  const out: [number, number][] = [];
  walkPath(path, { M: (x, y) => out.push([x, y]), L: (x, y) => out.push([x, y]), C: (_a, _b, _c, _d, x, y) => out.push([x, y]), Z() {} });
  return out;
};
/** 曲線を折れ線にした点列 */
const flat = (path: Float32Array): [number, number][] => {
  const out: [number, number][] = [];
  let cx = 0, cy = 0;
  walkPath(path, {
    M(x, y) { out.push([x, y]); cx = x; cy = y; },
    L(x, y) { out.push([x, y]); cx = x; cy = y; },
    C(x1, y1, x2, y2, x, y) {
      for (let i = 1; i <= 24; i++) {
        const t = i / 24, m = 1 - t;
        out.push([m * m * m * cx + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * x, m * m * m * cy + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * y]);
      }
      cx = x; cy = y;
    },
    Z() {},
  });
  return out;
};
const allFinite = (v: VectorImage) => v.shapes.every((s) => s.path.every((x) => Number.isFinite(x)));
const snapshot = (v: VectorImage) => v.shapes.map((s) => ({ r: s.r, g: s.g, b: s.b, role: s.role, path: Array.from(s.path) }));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const countAlpha = (img: RGBAImage, pred: (a: number) => boolean) => { let n = 0; for (let i = 3; i < img.data.length; i += 4) if (pred(img.data[i])) n++; return n; };
const opt = (v: VectorImage, o: Partial<OptimizeOptions> = {}) => optimizeVector(v, { ...STD, ...o });
const NONE: Partial<OptimizeOptions> = { simplify: 0, smooth: 0, minArea: 0, dedupe: false, mergeSameColor: false, straighten: false, repair: false };

// ===== 1. 既定の書き出しは 1 バイトも変わらない（変更前の実装の出力の SHA-256 を固定） ======================
function handmade(): VectorImage {
  const r4 = (x: number, y: number, w: number, h: number) => [CMD_M, x, y, CMD_L, x + w, y, CMD_L, x + w, y + h, CMD_L, x, y + h, CMD_L, x, y, CMD_Z];
  const blob: number[] = [CMD_M, 10.123, 20.456];
  let s = 12345;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  let x = 10.123, y = 20.456;
  for (let i = 0; i < 300; i++) {
    const nx = x + (rnd() - 0.4) * 7.77, ny = y + (rnd() - 0.5) * 7.77;
    if (i % 3 === 0) blob.push(CMD_L, nx, ny);
    else blob.push(CMD_C, x + (rnd() - 0.5) * 5, y + (rnd() - 0.5) * 5, nx + (rnd() - 0.5) * 5, ny + (rnd() - 0.5) * 5, nx, ny);
    x = nx; y = ny;
  }
  blob.push(CMD_L, 10.123, 20.456, CMD_Z);
  const shapes = [
    shape([255, 255, 255], r4(0, 0, 200, 100)),
    shape([12, 34, 56], r4(10.005, 10.994, 50.5, 20.25)),
    shape([200, 20, 20], [CMD_M, -3.5, 7.125, CMD_C, 1, 2, 3, 4, 5.555, 6.666, CMD_L, 5.555, 90, CMD_L, -3.5, 7.125, CMD_Z]),
    shape([0, 128, 255], blob, 'line'),
  ];
  return { width: 200, height: 100, shapes, palette: [], scale: 1, stats: { regions: shapes.length, nodes: 0, ms: 0 } };
}
{
  const v = handmade();
  const want = {
    svg0: '71216829751a8171868aaed5750066333839975826d19225840489e668617886',
    svg1: '7fb6e8392570b6ea4369c269c0003175344b1dfffe95a4265d419ede885c7e25',
    eps0: '8b781c5e748e6d62b5aad410ad4c055455d022fe3f63f80f13535c7d4da59504',
    eps1: '10636f6bb1b315fb35308443cb13c7a18eeed162cc89decedff230ac14d9b064',
    pdf0: '4abc2d42bd9fe352b23f150474cbeec2da67d8617947ad2bb25d9cd5eeb3c2db',
    pdf1: '4bebc2b261320a167521487734852bf4d83f0fedf3730199acc931815e71a21a',
    dxf: '69c2e4b9773936f984b3b160e93e24df06c60bdb26672006df24071c581ebf4e',
    outline: 'fb484573604edd55e417b4b8081813f0570098374903d267c0af9bebc1b5cda9',
  };
  check('既定の出力: 手作りの絵の SVG（gapFiller 無し・有り）が変更前と同じ', sha(toSVG(v, { gapFiller: false })) === want.svg0 && sha(toSVG(v, { gapFiller: true })) === want.svg1);
  check('既定の出力: 手作りの絵の EPS・PDF が変更前と同じ', sha(toEPS(v, { gapFiller: false })) === want.eps0 && sha(toEPS(v, { gapFiller: true })) === want.eps1 && sha(await toPDF(v, { gapFiller: false })) === want.pdf0 && sha(await toPDF(v, { gapFiller: true })) === want.pdf1);
  check('既定の出力: 手作りの絵の DXF・輪郭 SVG が変更前と同じ', sha(toDXF(v)) === want.dxf && sha(toOutlineSVG(v)) === want.outline);
  check('precision: 2 を明示しても未指定と同じ（SVG・EPS・DXF）', toSVG(v, { gapFiller: true, precision: 2 }) === toSVG(v, { gapFiller: true }) && toEPS(v, { gapFiller: false, precision: 2 }) === toEPS(v, { gapFiller: false }) && toDXF(v, { precision: 2 }) === toDXF(v));
}

// 実物（vectorize の結果）の書き出しも、変更前の実装の出力と同じ（upscale 1・colors 24 の設定）
// EPS・PDF の値は 2026-12-22 に取り直した（色を 2 桁 → 4 桁で書くようにしたため。色の行のほかは 1 文字も変わっていないことを確かめてある）
// 2026-12-23 の取り込みで、PC の減色の直し（unmix・a346c45）の出力に対して EPS・PDF を取り直した（EPS は a346c45 の 2 桁の出力と行ごとに比べ、違うのは色の行だけ。PDF は中身が圧縮されているので、行ごとの比べはしていない）
const REAL_HASH: Record<string, { svg: string; svgG: string; eps: string; dxf: string; pdf: string }> = {
  'full-w-cugan2.png stacked': { svg: '09487b023906e8e0ada229d071bad162ae5929287000d3b13cf8267c521cb95c', svgG: 'cf1889bd98ff7f9e154bcf0d353a9d2850027ace94855183e6230b00b6b71f45', eps: 'eab1416358c8738d1e08f18b5f5082748443aedb23a1fe4a1c3fa675f89b6601', dxf: 'd04a6115013cf705b8d2d8d9e4a60944df39b213b8e82cad02eff60c05d2b3ef', pdf: '4677460e72a7172c2fde0fb62fa01f28f67b8aca7618951688225920f123b0a9' },
  'full-w-cugan2.png cutouts': { svg: '7bdab7844cfd2043f9c7b9724e45284925d2be6231c884505da75ed5cab2a39c', svgG: 'a2c881e936325854c486aaa5c899e1951065befa5cb2df0ebc3532c04d6f2dff', eps: '3fa1eec0463885c4fd64bcb1c942ec2d177ba0bd29d7b1be5ecd50e721b430da', dxf: 'ebf36d75785894bac36afb21cb4fa046114a61bf7184dee0d8c347749a35ec23', pdf: '3e9b384e777e9f23f8c4b4bf71cf4eb77bf77a662c2961398e7f0c3e5893b899' },
  'esrgan-anime-4x.png stacked': { svg: '8073792eb5d3f1437d7759c5a6e075f2008bb848840d3d10f6287b35bc177c65', svgG: '4d37ebe36a21f4aed4e470848596de88b8047cb48abc92ffe92e51ea4deb1651', eps: 'bb27aadaa43c02c7a47a68dcbed5e9d08a8b4bf35677295d0e7829c3351e4ea8', dxf: '1b33d7ecb327ac226a7b68fcbc0afdd335d069e0aef10042585557cc3527f2cf', pdf: '0fe5cb1ceae1d3fa159b12191e67fb800d146c2f30a331acef8ee1c06b4dcf65' },
  'esrgan-anime-4x.png cutouts': { svg: '24dc65072359472df614e1f04e8298a8a10808dee57e10644803eb9d1b3b653b', svgG: '841ffd7b325edd4a9d1e39d331016361453d74f5a4cb68c4385863f8282c9d2b', eps: 'e53e91ef00ce46d66cff38b94e88d82091df8d93416e41ce5d069311d9a973c8', dxf: '30000789c7e86bf48da76a3a2e0091a181af97c2119e630776776830880b0c61', pdf: 'e162454c0722dc3437c918d65745fe8bbd3566933342fb268a07c196991d4d7f' },
};
async function loadPngEarly(name: string): Promise<RGBAImage> {
  const { data, info } = await sharp(new URL('./fixtures/restore/' + name, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}
for (const [key, want] of Object.entries(REAL_HASH)) {
  const [file, layering] = key.split(' ') as [string, 'stacked' | 'cutouts'];
  const img = await loadPngEarly(file);
  const { vector } = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, upscale: 1, colors: 24, layering });
  const got = { svg: sha(toSVG(vector, { gapFiller: false })), svgG: sha(toSVG(vector, { gapFiller: true })), eps: sha(toEPS(vector, { gapFiller: false })), dxf: sha(toDXF(vector)), pdf: sha(await toPDF(vector, { gapFiller: false })) };
  check(`既定の出力: ${key} の SVG・EPS・DXF・PDF が変更前と同じ`, same(got, want), JSON.stringify(Object.keys(got).filter((k) => (got as Record<string, string>)[k] !== (want as Record<string, string>)[k])));
}

// ===== 2. precision（座標の桁）===========================================================================
/** 相対コマンドの path データを、節点の絶対座標の列に戻す（読み手が足していく通りに） */
function parseAnchors(d: string): [number, number][] {
  const out: [number, number][] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  for (const m of d.matchAll(/([MhvlcZz])([^MhvlcZz]*)/g)) {
    const n = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    switch (m[1]) {
      case 'M': x = sx = n[0]; y = sy = n[1]; out.push([x, y]); break;
      case 'h': x += n[0]; out.push([x, y]); break;
      case 'v': y += n[0]; out.push([x, y]); break;
      case 'l': x += n[0]; y += n[1]; out.push([x, y]); break;
      case 'c': x += n[4]; y += n[5]; out.push([x, y]); break;
      default: x = sx; y = sy;
    }
  }
  return out;
}
{
  // 細かく曲がる長い path（相対座標の丸め誤差がたまりやすい）
  let st = 987654321;
  const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st / 4294967296; };
  const p: number[] = [CMD_M, 1234.5678, 987.6543];
  let x = 1234.5678, y = 987.6543;
  for (let i = 0; i < 3000; i++) {
    const nx = x + (rnd() - 0.5) * 3.3, ny = y + (rnd() - 0.5) * 3.3;
    if (i % 2) p.push(CMD_L, nx, ny); else p.push(CMD_C, x + rnd(), y + rnd(), nx + rnd(), ny + rnd(), nx, ny);
    x = nx; y = ny;
  }
  p.push(CMD_Z);
  const v = vec([shape([10, 20, 30], p)], 2000, 2000);
  const orig = anchors(v.shapes[0].path);
  for (const pr of [0, 1, 3]) {
    const got = parseAnchors(/ d="([^"]*)"/.exec(toSVG(v, { gapFiller: false, precision: pr }))![1]);
    const f = 10 ** pr;
    let worst = 0, gridErr = 0;
    got.forEach((g, i) => {
      worst = Math.max(worst, Math.abs(g[0] - orig[i][0]), Math.abs(g[1] - orig[i][1]));
      gridErr = Math.max(gridErr, Math.abs(g[0] * f - Math.round(g[0] * f)), Math.abs(g[1] * f - Math.round(g[1] * f)));
    });
    check(`precision ${pr}: 3,000 区間たどっても誤差がたまらない（各節点が元の座標から 0.5×10^-${pr} 以内・桁の格子の上）`, got.length === orig.length && gridErr < 1e-4 && worst <= 0.5 / f + 1e-6, `n=${got.length} 最大のずれ ${worst.toFixed(4)}（上限 ${(0.5 / f).toFixed(4)}）`);
  }
  const b = (pr?: number) => toSVG(v, { gapFiller: false, precision: pr }).length;
  check('precision: 桁を減らすほど SVG が小さくなる（0 < 1 < 2 < 3）', b(0) < b(1) && b(1) < b(2) && b(2) < b(3), `${b(0)} < ${b(1)} < ${b(2)} < ${b(3)}`);
  check('precision: 範囲外は 0..3 に丸める（-5 → 0・9 → 3・NaN → 2）', toSVG(v, { gapFiller: false, precision: -5 }) === toSVG(v, { gapFiller: false, precision: 0 }) && toSVG(v, { gapFiller: false, precision: 9 }) === toSVG(v, { gapFiller: false, precision: 3 }) && toSVG(v, { gapFiller: false, precision: NaN }) === toSVG(v, { gapFiller: false }));
  // EPS・PDF・DXF の座標も同じ桁に
  const maxDec = (txt: string) => Math.max(0, ...(txt.match(/-?\d+\.\d+/g) ?? []).map((s) => s.split('.')[1].length));
  const eps0 = toEPS(v, { gapFiller: false, precision: 0 }).split('\n').filter((l) => / (m|l|c)$/.test(l)).join('\n');
  const eps1 = toEPS(v, { gapFiller: false, precision: 1 }).split('\n').filter((l) => / (m|l|c)$/.test(l)).join('\n');
  check('precision: EPS の座標が指定の桁以内（0 桁は整数のみ・1 桁は小数 1 桁まで）', maxDec(eps0) === 0 && maxDec(eps1) <= 1 && eps0.length > 0);
  const dxf1 = toDXF(v, { precision: 1 });
  check('precision: DXF の座標が指定の桁以内・既定より小さい', maxDec(dxf1) <= 1 && dxf1.length < toDXF(v).length);
  const pdfTxt = (u: Uint8Array) => new TextDecoder('latin1').decode(u);
  const pdf0 = await toPDF(v, { gapFiller: false, precision: 0 }), pdf3 = await toPDF(v, { gapFiller: false, precision: 3 });
  check('precision: PDF は桁を減らすと小さくなり、構造は保たれる', pdf0.length < pdf3.length && pdfTxt(pdf0).startsWith('%PDF-1.4') && pdfTxt(pdf0).trimEnd().endsWith('%%EOF'), `${pdf0.length} < ${pdf3.length}`);
  const colorSame = (a: string, b: string) => (a.match(/fill="#[0-9a-f]{6}"/g) ?? []).join() === (b.match(/fill="#[0-9a-f]{6}"/g) ?? []).join();
  check('precision: 色は変わらない', colorSame(toSVG(v, { gapFiller: false, precision: 0 }), toSVG(v, { gapFiller: false })));
}

// ===== 3. 入力を書き換えない・設定の取り違えがない ======================================================
{
  const v = vec([
    shape([255, 255, 255], rect(0, 0, 100, 100)),
    shape([10, 20, 30], ellipse(50, 50, 30, 30, 24)),
    shape([200, 0, 0], denseRect(10, 10, 20, 15, 2.5), 'line'),
  ], 100, 100);
  const before = snapshot(v);
  const paths = v.shapes.map((s) => s.path);
  const { vector: w } = opt(v);
  check('入力を書き換えない（shapes・path・色・role が同じ）', same(before, snapshot(v)) && v.shapes.every((s, i) => s.path === paths[i]));
  check('返す vector は別の配列（shapes・path が入力と共有されない）', w.shapes !== v.shapes && w.shapes.every((s) => !paths.includes(s.path)));
  check('width・height・scale・palette・basePalette は入力のまま', w.width === 100 && w.height === 100 && w.scale === 2 && same(w.palette, v.palette) && same(w.basePalette, v.basePalette));
  check('role: line は保たれる', w.shapes.some((s) => s.role === 'line') && w.shapes.filter((s) => s.role === 'line').length === 1);
  check('stats: regions・nodes が更新され、ms は入力のまま', w.stats.regions === w.shapes.length && w.stats.nodes > 0 && w.stats.nodes < countNodes(w) + 1 && w.stats.ms === 7, `nodes=${w.stats.nodes} countNodes=${countNodes(w)}`);
  const two = opt(w).vector;
  check('もう一度かけても落ちず、節点は増えない', allFinite(two) && countNodes(two) <= countNodes(w));
  const none = opt(v, NONE).vector;
  check('全部オフの設定: 図形・節点が変わらない', same(snapshot(none), before));
}

// ===== 4. 角は丸まらない・円と楕円は誤差以内 ============================================================
{
  const sq = denseRect(20, 20, 60, 40, 5); // 一直線上に余分な点がある長方形
  const tri = poly([[10, 10], [90, 20], [40, 80]]);
  const star: [number, number][] = [];
  for (let i = 0; i < 10; i++) { const r = i % 2 ? 15 : 38, a = (i / 10) * 2 * Math.PI; star.push([50 + r * Math.cos(a), 50 + r * Math.sin(a)]); }
  const v = vec([shape([1, 1, 1], sq), shape([2, 2, 2], tri), shape([3, 3, 3], poly(star))], 100, 100);
  for (const id of ['light', 'standard', 'strong'] as const) {
    const w = optimizeVector(v, OPTIMIZE_PRESETS[id]).vector;
    const key = (a: [number, number][]) => a.map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`);
    const corners = [[20, 20], [80, 20], [80, 60], [20, 60]].map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`);
    const got = new Set(key(anchors(w.shapes[0].path)));
    check(`${id}: 余分な点のある長方形 → 4 隅だけ残る（角は丸まらない・隅の座標は不変）`, corners.every((c) => got.has(c)) && anchors(w.shapes[0].path).length === 5, `${anchors(w.shapes[0].path).length} 点`);
    check(`${id}: 三角形・星の頂点は全部そのまま（1 つも消えない・動かない）`, same(key(anchors(w.shapes[1].path)), key(anchors(v.shapes[1].path))) && same(key(anchors(w.shapes[2].path)), key(anchors(v.shapes[2].path))));
  }
  // 円・楕円: 節点が減り、元の曲線からのずれが許す誤差以内（理想の円・楕円からも）
  for (const [name, rx, ry, n] of [['円 r=40', 40, 40, 48], ['楕円 60×25', 60, 25, 48], ['小さい円 r=6', 6, 6, 16]] as const) {
    const circle = vec([shape([9, 9, 9], ellipse(100, 100, rx, ry, n))], 200, 200);
    for (const id of ['light', 'standard', 'strong'] as const) {
      const o = OPTIMIZE_PRESETS[id];
      const w = optimizeVector(circle, o).vector;
      const orig = flat(circle.shapes[0].path);
      let dev = 0;
      for (const q of flat(w.shapes[0].path)) {
        // 理想の楕円との距離（楕円の式の近似: 法線方向のずれ）
        const nx = (q[0] - 100) / rx, ny = (q[1] - 100) / ry;
        const k = Math.hypot(nx, ny);
        dev = Math.max(dev, Math.abs(k - 1) * Math.min(rx, ry));
      }
      void orig;
      const nOpt = countNodes(w), nOrg = countNodes(circle);
      const limit = Math.max(tolOf(o), 0.05) + 0.12; // 許す誤差 + 元の曲線自体の近似誤差
      check(`${name} ${id}: 節点が減る（または同じ）・ずれ ≤ 許す誤差`, nOpt <= nOrg && dev <= limit && allFinite(w), `節点 ${nOrg}→${nOpt}・最大のずれ ${dev.toFixed(3)} 画素（上限 ${limit.toFixed(2)}）`);
    }
  }
  const big = vec([shape([9, 9, 9], ellipse(100, 100, 40, 40, 48))], 200, 200);
  check('標準: 円 48 区間が大きく減る（≤ 8 節点）', countNodes(opt(big).vector) <= 8, `${countNodes(opt(big).vector)}`);
}

// ===== 5. repair ===========================================================================================
{
  const bad = vec([
    shape([0, 0, 0], rect(0, 0, 50, 50)),
    shape([1, 1, 1], [CMD_M, 10, 10, CMD_L, 30, 10, CMD_L, 30, 30, CMD_L, 10, 30]), // Z が無い
    shape([2, 2, 2], [CMD_M, 5, 5, CMD_L, 9, 9, CMD_Z]), // 点が 2 つ
    shape([3, 3, 3], [CMD_M, 5, 5, CMD_L, 15, 5, CMD_L, 25, 5, CMD_L, 5, 5, CMD_Z]), // 面積 0（一直線）
    shape([4, 4, 4], [CMD_M, 5, 5, CMD_L, NaN, 5, CMD_L, 25, 25, CMD_Z]), // NaN
    shape([5, 5, 5], [CMD_M, 5, 5, CMD_L, Infinity, 5, CMD_L, 25, 25, CMD_Z]), // 無限大
    shape([6, 6, 6], [...rect(1, 1, 20, 20), CMD_M, 30, 30, CMD_L, 31, 31, CMD_Z]), // 良い輪 + 点が 2 つの輪
  ], 60, 60);
  const { vector: w, removed } = opt(bad, { ...NONE, repair: true });
  check('repair: 閉じていない path は閉じる', w.shapes.some((s) => s.r === 1 && s.path[s.path.length - 1] === CMD_Z));
  check('repair: 点が足りない・面積 0・NaN・無限大の図形は除く（良い図形は残る）', w.shapes.map((s) => s.r).join() === '0,1,6' && allFinite(w), w.shapes.map((s) => s.r).join());
  check('repair: 良い輪と同じ path の中の、点が 2 つの輪だけ除く', anchors(w.shapes[2].path).length === 5);
  check('repair: removed.repaired に数える（閉じた 1 + 除いた 5 + 輪 1）', removed.repaired >= 6, `repaired=${removed.repaired}`);
  const off = opt(bad, { ...NONE, repair: false }).vector;
  check('repair 無効: 何も除かない・落ちない', off.shapes.length === bad.shapes.length);
  const allBad = vec([shape([4, 4, 4], [CMD_M, 5, 5, CMD_L, NaN, 5, CMD_L, 25, 25, CMD_Z])], 60, 60);
  const ab = opt(allBad, { ...NONE, repair: true }).vector;
  check('repair で図形が全部消えるなら除かない（図形 0 にしない）', ab.shapes.length === 1);
}

// ===== 6. dedupe ===========================================================================================
{
  const A = ellipse(30, 30, 12, 12, 8), A2 = A.slice();
  const v = vec([
    shape([200, 0, 0], A),
    shape([0, 200, 0], rect(5, 5, 55, 20)), // 間に別の色（Aの上を一部覆う）
    shape([200, 0, 0], A2), // A と同じ形・色
    shape([0, 0, 200], A), // 同じ形で色が違う
  ], 60, 60);
  const { vector: w, removed } = opt(v, { ...NONE, dedupe: true });
  check('dedupe: 同じ色・同じ形は 1 つに（後ろ＝上に描かれる方を残す）', w.shapes.length === 3 && removed.duplicates === 1 && w.shapes.map((s) => s.r).join() === '0,200,0', `残り ${w.shapes.map((s) => `${s.r},${s.g},${s.b}`).join(' / ')}`);
  // 同じ形が 2 回塗られていた縁（半透明の縁が二重になる）だけが違う。それ以外は同じ。
  const dd0 = await diffVectors(v, w, renderSharp, 240);
  check('dedupe: 描いた結果がほぼ変わらない（差 > 24 の画素 < 1%）', dd0.changed < 0.01, `mean=${dd0.mean.toFixed(3)} changed=${(dd0.changed * 100).toFixed(2)}%`);
  const near = vec([shape([1, 2, 3], rect(0, 0, 10, 10)), shape([1, 2, 3], rect(0.04, 0.04, 10, 10)), shape([1, 2, 3], rect(0.3, 0, 10, 10))], 20, 20);
  const nd = opt(near, { ...NONE, dedupe: true });
  check('dedupe: 誤差 0.05 以内は同じ・それより離れたら別（0.04 ずれ → 除く / 0.3 ずれ → 残す）', nd.vector.shapes.length === 2 && nd.removed.duplicates === 1);
  const dd = opt(vec(Array.from({ length: 50 }, () => shape([9, 9, 9], rect(3, 3, 5, 5))), 20, 20), { ...NONE, dedupe: true });
  check('dedupe: 50 個の同じ形 → 1 つだけ残る（図形 0 にならない）', dd.vector.shapes.length === 1 && dd.removed.duplicates === 49);
}

// ===== 7. minArea: 確かめられた物だけ除く =================================================================
const maxPixelDiff = async (a: VectorImage, b: VectorImage, scale = 4) => {
  const ia = await renderSharp(a.shapes, a.width, a.height, scale), ib = await renderSharp(b.shapes, b.width, b.height, scale);
  let m = 0, n = 0;
  for (let i = 0; i < ia.data.length; i++) { const d = Math.abs(ia.data[i] - ib.data[i]); if (d > m) m = d; if (d > 24) n++; }
  return { max: m, over: n, ia, ib };
};
{
  const GREY: RGB3 = [100, 100, 100];
  const v = vec([
    shape(GREY, rect(0, 0, 100, 100)),
    shape([110, 105, 100], rect(10, 10, 2, 2)), // 下の色に近い小さな点（Δ=10）→ 除く
    shape([255, 255, 255], rect(30, 10, 1, 1)), // 下の色と大きく違う面積 1 の点（Δ=155）→ 残す
    shape([255, 255, 255], rect(50, 10, 0.2, 0.2)), // 面積 0.04: 1 画素に占められる割合が小さく、差 155 × 0.04 ≤ 24 → 除く
    shape([0, 0, 0], rect(70, 70, 2, 2)), // 小さな黒い点。ただし後ろに大きな図形が重なる → 見えない → 除く
    shape([20, 90, 20], rect(60, 60, 30, 30)),
    shape([200, 40, 40], rect(20, 20, 20, 20)), // 大きい → 残す
  ], 100, 100);
  const { vector: w, removed } = opt(v, { ...NONE, minArea: 8 });
  const colors = w.shapes.map((s) => `${s.r},${s.g},${s.b}`);
  check('minArea(重ねる): 色が近い点・割合の小さい点・後ろに隠れる点は除く / 色が大きく違う点・大きい図形は残す', w.shapes.length === 4 && colors.includes('255,255,255') && !colors.includes('110,105,100') && !colors.includes('0,0,0') && removed.tiny === 3, `残り ${colors.join(' ')} tiny=${removed.tiny}`);
  const d = await maxPixelDiff(v, w, 1); // 1 画素 ≥ 元画像の 1 画素の大きさで描く（diffVectors と同じ前提）
  check('minArea(重ねる): 除いた前後で、どの画素も 24 を超えて変わらない（元の 1 画素の大きさで比べる）', d.over === 0, `最大 ${d.max}`);
  // 下に何も無い小さな図形（背景が透明になる）は除かない
  const solo = vec([shape([5, 5, 5], rect(10, 10, 2, 2)), shape([9, 9, 9], rect(50, 50, 30, 30))], 100, 100);
  check('minArea: 下に何も無い小さな図形は除かない（透明な穴にしない）', opt(solo, { ...NONE, minArea: 8 }).vector.shapes.length === 2);
  // 巨大な minArea でも全部は消えない
  const all = vec(Array.from({ length: 6 }, (_, i) => shape([100 + i, 100, 100], rect(i * 10, 0, 5, 5))), 60, 10);
  const huge = opt(all, { ...NONE, minArea: 1e9 }).vector;
  check('minArea が極端に大きくても、図形が 0・節点が 0 にならない', huge.shapes.length >= 1 && countNodes(huge) > 0, `${huge.shapes.length} 図形`);
}
{
  // 切り抜き: 親 A（穴 2 つ）・穴に入る B と C（C は面積 1 の小さな島）。C を除くと透明な穴になる。
  const rev = (pts: [number, number][]) => poly(pts.slice().reverse());
  const A = [...rect(0, 0, 100, 100), ...rev([[40, 40], [60, 40], [60, 60], [40, 60]]), ...rev([[10, 10], [11, 10], [11, 11], [10, 11]])];
  const v = vec([shape([120, 120, 120], A), shape([200, 40, 40], rect(40, 40, 20, 20)), shape([255, 255, 255], rect(10, 10, 1, 1))], 100, 100);
  const { vector: w, removed } = opt(v, { ...NONE, minArea: 8 });
  const d = await maxPixelDiff(v, w);
  const t0 = countAlpha(d.ia, (a) => a < 10), t1 = countAlpha(d.ib, (a) => a < 10);
  check('minArea(切り抜き): 小さな島は穴になるので除かない・透明な画素が増えない', w.shapes.length === 3 && removed.tiny === 0 && t1 === t0 && d.over === 0, `透明 ${t0}→${t1} tiny=${removed.tiny}`);
  check('minArea(切り抜き): 穴（負の輪）は除かない', anchors(w.shapes[0].path).length === anchors(v.shapes[0].path).length);
}

// ===== 8. mergeSameColor ===================================================================================
{
  const same = async (a: VectorImage, b: VectorImage) => (await diffVectors(a, b, renderSharp, 200)).changed === 0;
  const C1: RGB3 = [50, 60, 70], C2: RGB3 = [200, 10, 10];
  const far = vec([shape(C1, rect(5, 5, 20, 20)), shape(C1, rect(60, 60, 20, 20))], 100, 100);
  const m1 = opt(far, { ...NONE, mergeSameColor: true });
  check('mergeSameColor: 隣り合う同じ色（離れている）は 1 つの path に', m1.vector.shapes.length === 1 && m1.removed.merged === 1 && anchors(m1.vector.shapes[0].path).length === 10 && await same(far, m1.vector));
  const over = vec([shape(C1, rect(5, 5, 40, 40)), shape(C1, rect(30, 30, 40, 40))], 100, 100);
  const m2 = opt(over, { ...NONE, mergeSameColor: true });
  check('mergeSameColor: 重なる同じ色も（向きが揃っていれば）まとめ、描いた結果が同じ', m2.vector.shapes.length === 1 && await same(over, m2.vector));
  // 向きが逆の図形（塗りの規則で重なりが抜ける）はまとめない
  const flip = vec([shape(C1, rect(5, 5, 40, 40)), shape(C1, poly([[30, 30], [30, 70], [70, 70], [70, 30]]))], 100, 100);
  const m3 = opt(flip, { ...NONE, mergeSameColor: true });
  check('mergeSameColor: 向きが逆で重なる組はまとめない（重なりが抜けるため）', m3.vector.shapes.length === 2 && m3.removed.merged === 0 && await same(flip, m3.vector));
  // 間に別の色があるとまとめない・role が違うとまとめない
  const mid = vec([shape(C1, rect(5, 5, 20, 20)), shape(C2, rect(10, 10, 20, 20)), shape(C1, rect(60, 60, 20, 20))], 100, 100);
  check('mergeSameColor: 間に別の色の図形があればまとめない', opt(mid, { ...NONE, mergeSameColor: true }).vector.shapes.length === 3);
  const roles = vec([shape(C1, rect(5, 5, 20, 20)), shape(C1, rect(60, 60, 20, 20), 'line')], 100, 100);
  check('mergeSameColor: role が違う物はまとめない', opt(roles, { ...NONE, mergeSameColor: true }).vector.shapes.length === 2);
  // 穴のある図形に、穴の上で重なる同じ色の図形
  const rev = (pts: [number, number][]) => poly(pts.slice().reverse());
  const holey = vec([shape(C1, [...rect(0, 0, 80, 80), ...rev([[20, 20], [60, 20], [60, 60], [20, 60]])]), shape(C1, rect(30, 30, 20, 20))], 100, 100);
  const m4 = opt(holey, { ...NONE, mergeSameColor: true });
  check('mergeSameColor: 穴のある図形と、その穴を埋める同じ色の図形 → まとめても穴が抜けない', await same(holey, m4.vector), `shapes=${m4.vector.shapes.length}`);
}

// ===== 9. どの設定でも壊れない ==============================================================================
{
  const empty = vec([], 10, 10);
  const e1 = opt(empty).vector;
  check('図形 0 → そのまま 0（落ちない）', e1.shapes.length === 0 && countNodes(e1) === 0);
  const zero = vec([shape([1, 2, 3], [])], 0, 0);
  check('0×0・空の path でも落ちない', opt(zero).vector.shapes.length >= 0 && allFinite(opt(zero).vector));
  const one = vec([shape([1, 2, 3], rect(0, 0, 1, 1))], 1, 1);
  const o1 = opt(one).vector;
  check('1×1・図形 1 つ・面積 1 → 残る', o1.shapes.length === 1 && countNodes(o1) === 5);
  const flatc = vec([shape([7, 7, 7], rect(0, 0, 50, 50))], 50, 50);
  check('1 色だけ → 図形・節点がそのまま', opt(flatc).vector.shapes.length === 1 && countNodes(opt(flatc).vector) === 5);
  const nanv = vec([shape([1, 1, 1], [CMD_M, 0, 0, CMD_L, NaN, 0, CMD_L, 5, 5, CMD_Z]), shape([2, 2, 2], rect(0, 0, 9, 9))], 10, 10);
  let threw = false;
  try { opt(nanv, { repair: false }); opt(nanv, { repair: true }); } catch { threw = true; }
  check('NaN を含む入力でも落ちない（repair 有効なら NaN を除く）', !threw && allFinite(opt(nanv, { repair: true }).vector));
  // 乱数の絵 × 乱数の設定
  let st = 42;
  const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st / 4294967296; };
  let bad = 0, ran = 0;
  for (let it = 0; it < 150; it++) {
    const shapes: VectorShape[] = [];
    const n = 1 + Math.floor(rnd() * 12);
    for (let i = 0; i < n; i++) {
      const cx = rnd() * 80, cy = rnd() * 80, r = 0.2 + rnd() * 25, k = 3 + Math.floor(rnd() * 14);
      const p: number[] = [CMD_M, cx + r, cy];
      for (let j = 1; j <= k; j++) {
        const a = (j / k) * 2 * Math.PI, rr = r * (0.7 + rnd() * 0.6);
        if (rnd() < 0.5) p.push(CMD_L, cx + rr * Math.cos(a), cy + rr * Math.sin(a));
        else p.push(CMD_C, cx + rr * Math.cos(a - 0.3), cy + rr * Math.sin(a - 0.3), cx + rr * Math.cos(a - 0.1), cy + rr * Math.sin(a - 0.1), cx + rr * Math.cos(a), cy + rr * Math.sin(a));
      }
      p.push(CMD_Z);
      shapes.push(shape([Math.floor(rnd() * 3) * 100, 50, 50], p, rnd() < 0.1 ? 'line' : undefined));
    }
    const v = vec(shapes, 100, 100);
    const snap = snapshot(v);
    const o: OptimizeOptions = {
      simplify: rnd(), smooth: rnd(), cornerAngle: 90 + rnd() * 85, minArea: rnd() < 0.3 ? 0 : rnd() * 400, precision: Math.floor(rnd() * 4),
      dedupe: rnd() < 0.5, mergeSameColor: rnd() < 0.5, straighten: rnd() < 0.5, repair: rnd() < 0.5,
    };
    try {
      const w = optimizeVector(v, o).vector;
      ran++;
      if (!allFinite(w) || w.shapes.length < 1 || countNodes(w) < 1 || !same(snap, snapshot(v)) || w.stats.regions !== w.shapes.length) bad++;
    } catch { bad++; }
  }
  check('乱数の絵 150 枚 × 乱数の設定（simplify・smooth・cornerAngle・minArea・各スイッチ）: 落ちない・NaN なし・図形/節点が 0 にならない・入力不変', bad === 0 && ran === 150, `不良 ${bad}`);
}

// ===== 10. 切り抜きで隣り合う図形が、すき間なく合わさったまま ==============================================
{
  // 左右 2 つの図形が、波打つ 1 本の境界を共有（節点を細かく、ぎざぎざも混ぜる）
  const pts: [number, number][] = [];
  for (let y = 0; y <= 100; y += 1.7) pts.push([50 + 8 * Math.sin(y / 9) + (Math.sin(y * 7.3) > 0.8 ? 0.35 : 0), Math.min(100, y)]);
  pts[pts.length - 1][1] = 100;
  const left = [CMD_M, 0, 0, ...pts.flatMap((q) => [CMD_L, q[0], q[1]]), CMD_L, 0, 100, CMD_L, 0, 0, CMD_Z];
  const right = [CMD_M, 100, 0, CMD_L, 100, 100, ...pts.slice().reverse().flatMap((q) => [CMD_L, q[0], q[1]]), CMD_L, 100, 0, CMD_Z];
  const v = vec([shape([220, 60, 60], left), shape([60, 60, 220], right)], 100, 100);
  for (const id of ['light', 'standard', 'strong'] as const) {
    const w = optimizeVector(v, OPTIMIZE_PRESETS[id]).vector;
    const inner = (p: Float32Array) => anchors(p).filter(([x]) => x > 0.5 && x < 99.5).map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).sort();
    const a = inner(w.shapes[0].path), b = inner(w.shapes[1].path);
    check(`${id}: 共有する境界の節点が両側で完全に同じ（すき間・重なりが出ない）`, a.length > 0 && same(a, b), `左 ${a.length} 点・右 ${b.length} 点`);
    const ra = await renderSharp(v.shapes, 100, 100, 4), rb = await renderSharp(w.shapes, 100, 100, 4);
    const minA = (img: RGBAImage) => { let m = 255; for (let i = 3; i < img.data.length; i += 4) m = Math.min(m, img.data[i]); return m; };
    // 縁を完全に共有する 2 つの図形は、縁の画素が半分ずつ覆われても合成のアルファは 0.75（= 191）まで。すき間（0.5 画素幅）があれば 128 前後に落ちる。
    check(`${id}: 境界に透明なすき間ができない（最小のアルファ ≥ 188。縁を共有した理論上の下限は 191）`, minA(rb) >= 188, `最小アルファ ${minA(ra)}→${minA(rb)}・節点 ${countNodes(v)}→${countNodes(w)}`);
    if (id !== 'light') check(`${id}: 節点は減る`, countNodes(w) < countNodes(v) * 0.8);
  }
}

// ===== 11. 実物（tests/fixtures/restore の絵。Lea = 熊の絵）===============================================
const loadPng = loadPngEarly;
const REAL: { name: string; file: string }[] = [{ name: 'Lea', file: 'full-w-cugan2.png' }, { name: 'esrgan', file: 'esrgan-anime-4x.png' }];
const stats: string[] = [];
for (const r of REAL) {
  const img = await loadPng(r.file);
  for (const layering of ['stacked', 'cutouts'] as const) {
    const { vector: v } = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, layering });
    const before = measure(v, { gapFiller: false });
    const snap = snapshot(v);
    const base = await renderSharp(v.shapes, v.width, v.height, 1);
    const res: Record<string, { nodes: number; diff: Awaited<ReturnType<typeof diffVectors>>; trans: number; ms: number; w: VectorImage; bytes: number; shapes: number }> = {};
    for (const id of ['light', 'standard', 'strong'] as const) {
      const t = performance.now();
      const { vector: w } = optimizeVector(v, OPTIMIZE_PRESETS[id]);
      const ms = performance.now() - t;
      const after = measure(w, { gapFiller: false, precision: OPTIMIZE_PRESETS[id].precision });
      const diff = await diffVectors(v, w, renderSharp, 512);
      const img1 = await renderSharp(w.shapes, w.width, w.height, 1);
      const trans = countAlpha(img1, (a) => a < 128) - countAlpha(base, (a) => a < 128);
      res[id] = { nodes: after.nodes, diff, trans, ms, w, bytes: after.bytes, shapes: after.shapes };
      stats.push(`${r.name} ${layering} ${id}: 節点 ${before.nodes}→${after.nodes}（${((after.nodes / before.nodes - 1) * 100).toFixed(1)}%）図形 ${before.shapes}→${after.shapes} バイト ${before.bytes}→${after.bytes}（${((after.bytes / before.bytes - 1) * 100).toFixed(1)}%） mean ${diff.mean.toFixed(3)} p99 ${diff.p99} changed ${(diff.changed * 100).toFixed(2)}% 透明の増減 ${trans} ${ms.toFixed(0)}ms`);
    }
    const tag = `${r.name} ${layering}`;
    const red = (id: 'light' | 'standard' | 'strong') => 1 - res[id].nodes / before.nodes;
    check(`${tag}: 入力を書き換えない`, same(snap, snapshot(v)));
    check(`${tag}: 標準 — 見た目を守る（changed < 1%・mean < 1.5・警告なし）`, res.standard.diff.changed < 0.01 && res.standard.diff.mean < DIFF_WARN.mean && res.standard.diff.warn === null, `changed=${(res.standard.diff.changed * 100).toFixed(2)}% mean=${res.standard.diff.mean.toFixed(3)}`);
    check(`${tag}: 標準 — 節点が減る（目安 −25% には届かない。ここでは −${layering === 'stacked' ? 10 : 7}% 以上を確かめる。小さな図形を丸めない上限の引き換えで 15/12 から下げた）`, red('standard') >= (layering === 'stacked' ? 0.10 : 0.07), `${(red('standard') * 100).toFixed(1)}%`);
    check(`${tag}: 弱 — ほぼ見た目が変わらない（changed < 0.1%）`, res.light.diff.changed < 0.001 && red('light') > 0.01, `changed=${(res.light.diff.changed * 100).toFixed(3)}% 節点 −${(red('light') * 100).toFixed(1)}%`);
    check(`${tag}: 強 — 標準より節点が減る・changed < 3%`, red('strong') > red('standard') && res.strong.diff.changed < 0.03, `節点 −${(red('strong') * 100).toFixed(1)}% changed=${(res.strong.diff.changed * 100).toFixed(2)}%`);
    for (const id of ['light', 'standard', 'strong'] as const) {
      check(`${tag} ${id}: 穴が増えない（透明な画素の増加 ≤ 全体の 0.02%）・図形/節点が残る・NaN なし`, res[id].trans <= img.width * img.height * 0.0002 && res[id].shapes >= 1 && res[id].nodes > 0 && allFinite(res[id].w), `透明の増減 ${res[id].trans}`);
    }
    if (r.name === 'Lea') {
      const { ms } = await (async () => { const t = performance.now(); optimizeVector(v, STD); return { ms: performance.now() - t }; })();
      check(`${tag}: optimizeVector は 300ms 以内（標準・${v.shapes.length} 図形・${before.nodes} 節点）`, ms <= 300, `${ms.toFixed(0)}ms`);
    }
  }
}
console.log('\n--- 実物の数字（プリセット × 絵 × 重ね方）---');
for (const l of stats) console.log('  ' + l);

// ===== 12. 線画（role: line）つきの実物 =====================================================================
{
  const img = await loadPng('full-w-cugan2.png');
  const { vector: v } = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, lineArt: { maxLightness: 'auto', maxWidth: 'auto' } });
  const lines0 = v.shapes.filter((s) => s.role === 'line').length;
  for (const id of ['standard', 'strong'] as const) {
    const { vector: w } = optimizeVector(v, OPTIMIZE_PRESETS[id]);
    const d = await diffVectors(v, w, renderSharp, 512);
    const lines1 = w.shapes.filter((s) => s.role === 'line').length;
    const t0 = countAlpha(await renderSharp(v.shapes, v.width, v.height, 1), (a) => a < 128), t1 = countAlpha(await renderSharp(w.shapes, w.width, w.height, 1), (a) => a < 128);
    check(`線画つき ${id}: role: line が残る・節点が減る・changed < ${id === 'standard' ? 1 : 3}%・穴が増えない`, lines0 > 0 && lines1 === lines0 && countNodes(w) < countNodes(v) && d.changed < (id === 'standard' ? 0.01 : 0.03) && t1 - t0 <= 20, `line ${lines0}→${lines1} 節点 ${countNodes(v)}→${countNodes(w)} changed=${(d.changed * 100).toFixed(2)}% 透明 ${t0}→${t1}`);
  }
}

// ===== 13. 図形 2 万個 =====================================================================================
{
  let st = 123456789;
  const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st / 4294967296; };
  const N = 20000;
  const shapes: VectorShape[] = [];
  for (let i = 0; i < N; i++) {
    const cx = rnd() * 2000, cy = rnd() * 2000, r = 1 + rnd() * 12, k = 8 + Math.floor(rnd() * 10);
    const pt = (a: number): [number, number] => [cx + Math.cos(a) * r * (0.8 + rnd() * 0.4), cy + Math.sin(a) * r * (0.8 + rnd() * 0.4)];
    const a0 = pt(0);
    const p: number[] = [CMD_M, a0[0], a0[1]];
    for (let j = 1; j < k; j++) {
      const a = pt((j / k) * Math.PI * 2);
      if (j % 2) p.push(CMD_L, a[0], a[1]);
      else { const b = pt(((j - 0.6) / k) * Math.PI * 2), c = pt(((j - 0.3) / k) * Math.PI * 2); p.push(CMD_C, b[0], b[1], c[0], c[1], a[0], a[1]); }
    }
    p.push(CMD_L, a0[0], a0[1], CMD_Z);
    shapes.push(shape([Math.floor(rnd() * 8) * 30, Math.floor(rnd() * 8) * 30, 40], p));
  }
  const v = vec(shapes, 2000, 2000);
  const lines: string[] = [];
  let ok = true;
  for (const id of ['light', 'standard', 'strong'] as const) {
    const t = performance.now();
    const { vector: w } = optimizeVector(v, OPTIMIZE_PRESETS[id]);
    const ms = performance.now() - t;
    lines.push(`${id} ${ms.toFixed(0)}ms 節点 ${countNodes(v)}→${countNodes(w)} 図形 ${v.shapes.length}→${w.shapes.length}`);
    if (!(allFinite(w) && w.shapes.length >= 1 && countNodes(w) > 0 && ms < 10000)) ok = false;
  }
  check('図形 2 万個 × 3 つのプリセット: 落ちない・固まらない（各 10 秒以内）・NaN なし', ok, lines.join(' / '));
}

// ===== 14. measure・buildReport・diffVectors ================================================================
{
  const v = handmade();
  const eo = { gapFiller: false };
  const m = measure(v, eo);
  const n2 = countNodes(v);
  check('measure: bytes = toSVG の UTF-8 バイト数・shapes = 図形数・nodes = M+L+C', m.bytes === Buffer.byteLength(toSVG(v, eo), 'utf8') && m.shapes === v.shapes.length && m.nodes === n2, `${m.nodes} nodes ${m.bytes} bytes`);
  const manual = [CMD_M, 0, 0, CMD_L, 1, 0, CMD_C, 1, 1, 2, 2, 3, 3, CMD_Z];
  check('countNodes: M・L・C を 1 つずつ数え、Z は数えない', countNodes(vec([shape([0, 0, 0], manual)], 5, 5)) === 3);
  check('measure: precision が bytes に効く', measure(v, { gapFiller: false, precision: 0 }).bytes < m.bytes);
  const { vector: w, removed } = optimizeVector(v, STD);
  const rep = buildReport(v, w, removed, eo, 12.5);
  check('buildReport: before・after・removed・ms がそのまま入る', rep.before.nodes === m.nodes && rep.after.nodes === countNodes(w) && rep.removed === removed && rep.ms === 12.5 && rep.after.bytes === measure(w, eo).bytes);

  const A = vec([shape([255, 255, 255], rect(0, 0, 100, 100)), shape([20, 20, 20], rect(20, 20, 60, 60))], 100, 100);
  const same0 = await diffVectors(A, A, renderSharp);
  check('diffVectors: 同じ物 → mean 0・p99 0・changed 0・警告なし', same0.mean === 0 && same0.p99 === 0 && same0.changed === 0 && same0.warn === null);
  const shifted = vec([shape([255, 255, 255], rect(0, 0, 100, 100)), shape([20, 20, 20], rect(26, 20, 60, 60))], 100, 100);
  const dd = await diffVectors(A, shifted, renderSharp);
  check('diffVectors: 6 画素ずらす → changed ≈ 7.2%・警告「形が変わっています（7.2%）」', Math.abs(dd.changed - 0.072) < 0.005 && dd.warn === `形が変わっています（${(dd.changed * 100).toFixed(1)}%）` && dd.mean > DIFF_WARN.mean, `changed=${(dd.changed * 100).toFixed(2)}% warn=${dd.warn}`);
  const tiny = vec([shape([255, 255, 255], rect(0, 0, 100, 100)), shape([20, 20, 20], rect(20, 20, 60, 60.4))], 100, 100);
  const dt = await diffVectors(A, tiny, renderSharp);
  check('diffVectors: わずかな差（0.4 画素）→ 警告なし', dt.warn === null && dt.changed < DIFF_WARN.changed, `changed=${(dt.changed * 100).toFixed(2)}%`);
  const gone = vec([shape([255, 255, 255], rect(0, 0, 100, 100))], 100, 100);
  const dg = await diffVectors(A, gone, renderSharp);
  check('diffVectors: 図形を除く → 差が出る（警告つき）', dg.changed > 0.3 && dg.warn !== null);
  const hole = vec([shape([20, 20, 20], rect(20, 20, 60, 60))], 100, 100);
  const dh = await diffVectors(hole, vec([], 100, 100), renderSharp);
  check('diffVectors: 不透明 → 透明の差も拾う', dh.changed > 0.3 && dh.warn !== null, `changed=${(dh.changed * 100).toFixed(1)}%`);
  const big = vec([shape([1, 2, 3], rect(0, 0, 3000, 3000))], 3000, 3000);
  const t0 = performance.now();
  const db = await diffVectors(big, big, renderSharp, 256);
  check('diffVectors: maxSide で小さく描く（3000×3000 でも速い）', db.changed === 0 && performance.now() - t0 < 3000, `${(performance.now() - t0).toFixed(0)}ms`);
  const dz = await diffVectors(vec([], 0, 0), vec([], 0, 0), renderSharp);
  check('diffVectors: 0×0 でも落ちない', dz.changed === 0 && dz.warn === null);
}

// ===== 15. 独立レビューでの追加 ============================================================================
{
  // 1. 空の path の図形が 2 つ以上 × dedupe・repair の全部の組み合わせで例外 0
  const empties = vec([shape([1, 1, 1], []), shape([1, 1, 1], []), shape([1, 1, 1], [CMD_M, 1, 1]), shape([1, 1, 1], [CMD_M, 2, 2]), shape([1, 1, 1], [CMD_Z]), shape([1, 1, 1], [CMD_Z]), shape([2, 2, 2], rect(0, 0, 9, 9))], 10, 10);
  let threw = 0;
  for (const dedupe of [false, true]) for (const repair of [false, true]) for (const mergeSameColor of [false, true]) for (const minArea of [0, 5]) {
    try { const w = opt(empties, { dedupe, repair, mergeSameColor, minArea }).vector; if (!allFinite(w) || w.shapes.length < 1) threw++; } catch { threw++; }
  }
  check('空の path の図形が複数あっても例外が出ない（dedupe・repair・mergeSameColor・minArea の全組み合わせ）', threw === 0, `不良 ${threw}`);
  let st2 = 7;
  const rnd2 = () => { st2 ^= st2 << 13; st2 >>>= 0; st2 ^= st2 >>> 17; st2 ^= st2 << 5; st2 >>>= 0; return st2 / 4294967296; };
  let thrown = 0;
  for (let it = 0; it < 300; it++) {
    const shapes: VectorShape[] = [];
    for (let i = 0; i < 1 + Math.floor(rnd2() * 8); i++) {
      const k = rnd2();
      const path = k < 0.2 ? [] : k < 0.3 ? [CMD_M, 1, 1] : k < 0.4 ? [CMD_Z] : k < 0.5 ? [CMD_M, 0, 0, CMD_L, NaN, 1, CMD_Z] : k < 0.6 ? [CMD_M, 0, 0, CMD_L, 5, 0, CMD_L, 10, 0, CMD_Z] : rect(rnd2() * 5, 0, 5 + rnd2() * 5, 6);
      shapes.push(shape([Math.floor(rnd2() * 2), 0, 0], path));
    }
    const o: OptimizeOptions = { simplify: rnd2(), smooth: rnd2(), cornerAngle: 90 + rnd2() * 85, minArea: rnd2() < 0.5 ? 0 : 20, precision: 2, dedupe: rnd2() < 0.5, mergeSameColor: rnd2() < 0.5, straighten: rnd2() < 0.5, repair: rnd2() < 0.5 };
    try { optimizeVector(vec(shapes, 20, 20), o); } catch { thrown++; }
  }
  check('壊れた・空の path 入りの乱数入力 300 件（各スイッチの全組み合わせ）で例外 0', thrown === 0, `例外 ${thrown}`);

  // 2. 一直線上の C で出来た正方形: simplify の有無に関わらず L になる・数が実際と合う
  const cs = (x0: number, y0: number, x1: number, y1: number): number[] => [CMD_C, x0 + (x1 - x0) / 3, y0 + (y1 - y0) / 3, x0 + (2 * (x1 - x0)) / 3, y0 + (2 * (y1 - y0)) / 3, x1, y1];
  const sqC = vec([shape([5, 5, 5], [CMD_M, 0, 0, ...cs(0, 0, 40, 0), ...cs(40, 0, 40, 40), ...cs(40, 40, 0, 40), ...cs(0, 40, 0, 0), CMD_Z])], 40, 40);
  const kinds = (w: VectorImage) => { let L = 0, C = 0; walkPath(w.shapes[0].path, { M() {}, L() { L++; }, C() { C++; }, Z() {} }); return [L, C]; };
  for (const simplify of [0, 0.5]) {
    const r = opt(sqC, { ...NONE, straighten: true, simplify, smooth: 0 });
    const [l, c] = kinds(r.vector);
    check(`straighten: 一直線上の C の正方形は simplify ${simplify} でも L 4 本・数が実際と合う`, l === 4 && c === 0 && r.removed.straightened === 4, `L=${l} C=${c} straightened=${r.removed.straightened}`);
  }

  // 3. repaired の二重の数え
  const nanOne = vec([shape([1, 1, 1], [CMD_M, 0, 0, CMD_L, NaN, 0, CMD_L, 5, 5, CMD_Z]), shape([2, 2, 2], rect(0, 0, 9, 9))], 10, 10);
  check('repaired: NaN の輪を持つ図形 1 つで 1', opt(nanOne, { ...NONE, repair: true }).removed.repaired === 1, `${opt(nanOne, { ...NONE, repair: true }).removed.repaired}`);

  // 4. diffVectors の警告の文
  const P1 = vec([shape([100, 100, 100], rect(0, 0, 100, 100))], 100, 100), P2 = vec([shape([110, 100, 100], rect(0, 0, 100, 100))], 100, 100);
  const dm = await diffVectors(P1, P2, renderSharp);
  check('diffVectors: mean だけがしきい値を超えたら「色合いが変わっています（差 x.x）」', dm.changed === 0 && dm.mean > DIFF_WARN.mean && dm.warn === `色合いが変わっています（差 ${dm.mean.toFixed(1)}）`, `${dm.warn}`);
}


// ---- 16. 小さな図形（ドット絵・網点）を丸めない -------------------------------------------------------
{
  const dotImg = (kind: 'square' | 'circle' | 'tri', d: number): RGBAImage => {
    const n = 8, p = d * 2.5, W = Math.ceil(p * n + p);
    const data = new Uint8ClampedArray(W * W * 4).fill(255);
    for (let gy = 0; gy < n; gy++) for (let gx = 0; gx < n; gx++) {
      const x0 = Math.round(p / 2 + gx * p), y0 = Math.round(p / 2 + gy * p);
      for (let y = y0; y < y0 + d; y++) for (let x = x0; x < x0 + d; x++) {
        const u = (x - x0 + 0.5) / d, v = (y - y0 + 0.5) / d;
        const ins = kind === 'square' ? true : kind === 'circle' ? (u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25 : v >= Math.abs(u - 0.5) * 2;
        if (ins) { const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = 30; }
      }
    }
    return { data, width: W, height: W };
  };
  const bboxOf = (path: Float32Array) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    walkPath(path, { M(x, y) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }, L(x, y) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }, C(_a, _b, _c, _d, x, y) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }, Z() {} });
    return [x0, y0, x1, y1];
  };
  for (const layering of ['stacked', 'cutouts'] as const) for (const kind of ['square', 'circle', 'tri'] as const) for (const d of [4, 6, 8]) {
    const img = dotImg(kind, d);
    const { vector: v } = vectorize(img, img.width, img.height, { ...DEFAULT_OPTIONS, layering });
    for (const [id, limit] of [['standard', 1], ['strong', 2]] as const) {
      const { vector: w } = optimizeVector(v, OPTIMIZE_PRESETS[id]);
      const df = await diffVectors(v, w, renderSharp);
      check(`小図形 ${kind}${d}px ${layering} ${id}: changed < ${limit}%`, df.changed * 100 < limit, `${(df.changed * 100).toFixed(2)}%`);
      if (kind === 'square') {
        // 四角の角が残る: 各暗い図形の外接矩形の 4 隅に、最適化後も節点がある
        const dark = w.shapes.filter(sh => sh.r < 100);
        let ok = dark.length > 0;
        for (const sh of dark) {
          const [x0, y0, x1, y1] = bboxOf(sh.path);
          const pts: [number, number][] = [];
          walkPath(sh.path, { M(x, y) { pts.push([x, y]); }, L(x, y) { pts.push([x, y]); }, C(_a, _b, _c, _d, x, y) { pts.push([x, y]); }, Z() {} });
          for (const [cx, cy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) if (!pts.some(([x, y]) => Math.hypot(x - cx, y - cy) <= 0.5)) ok = false;
        }
        check(`小図形 square${d}px ${layering} ${id}: 四角の角の節点が残る`, ok);
      }
    }
  }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
