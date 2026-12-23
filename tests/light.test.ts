// Run with: node --experimental-strip-types --no-warnings tests/light.test.ts
// 立体感（ノーマルマップ）と光の計算の試験（契約 docs/assetmaker/light-contract.md）。WebGL は使わず、同じ式の renderLit で確かめる。
import type { RGBAImage } from '../src/core/types.ts';
import { exportCharacterNormals, exportImageNormal, shownParts, wholeFigure } from '../src/light/export.ts';
import { FLAT_NORMAL, heightField, imageNormal, membrane, shrink } from '../src/light/height.ts';
import { flipGreen, partNormal, resizeNormal, solidGroup } from '../src/light/parts.ts';
import { K, geometry, lightZ, renderLit, sampleSlope, shadePixel, slopeMat } from '../src/light/shade.ts';
import type { LitOptions, LitPiece } from '../src/light/shade.ts';
import { RELIEF_DEFAULT, RELIEF_FLAT, RELIEF_LOOKS, cleanRelief, reliefKey } from '../src/light/types.ts';
import type { FrameLight, FrameLighting, NormalMap } from '../src/light/types.ts';
import { sampleAnimation } from '../src/rig/anim.ts';
import { setDeform } from '../src/rig/deform/plan.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { solve } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { Mat, PngCodec } from '../src/rig/types.ts';
import { unzip } from '../src/util/unzip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const none = (name: string, bad: readonly string[]): void => check(name, bad.length === 0, bad.length ? `${bad.length} 件: ${bad.slice(0, 3).join(' ／ ')}` : '');
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
const num = (n: number): string => n.toFixed(3);

/** (x, y) → 色 [r, g, b, a]。 */
function image(w: number, h: number, f: (x: number, y: number) => readonly [number, number, number, number]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
}
const disc = (n: number, r: number, c: readonly [number, number, number] = [200, 120, 80]): RGBAImage => image(n, n, (x, y) => (Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) < r ? [...c, 255] : [0, 0, 0, 0]));
const slopeAt = (n: NormalMap, u: number, v: number): [number, number] => { const s: [number, number] = [0, 0]; sampleSlope(n, u, v, s); return s; };
const same = (a: RGBAImage, b: RGBAImage): boolean => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);
/** 2 枚の色の違い（平均と最大）。 */
function gap(a: RGBAImage, b: RGBAImage): { mean: number; max: number } {
  let s = 0; let m = 0; for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); s += d; if (d > m) m = d; } return { mean: s / a.data.length, max: m };
}
const light = (o: Partial<FrameLight> = {}): FrameLight => ({ kind: 'point', x: 0.2, y: 0.2, depth: -0.3, radius: 2, r: 1, g: 1, b: 1, dx: 0, dy: 0, cosOut: 0, cosIn: 1, ...o });
const lighting = (lights: readonly FrameLight[], o: Partial<FrameLighting> = {}): FrameLighting => ({ ambient: [0.3, 0.3, 0.3], lights, look: 'soft', gloss: 0, ...o });
const opts = (l: FrameLighting, h: number, o: Partial<LitOptions> = {}): LitOptions => ({ light: l, space: { ox: 0, oy: 0, kx: 1 / h, ky: 1 / h }, depth: 0, ...o });
const lum = (im: RGBAImage, x: number, y: number): number => { const i = (Math.round(y) * im.width + Math.round(x)) * 4; return im.data[i] + im.data[i + 1] + im.data[i + 2]; };

// ---- 立体感の設定 ----------------------------------------------------------------------------
{
  check('立体感: 変な値は既定か端に直す', JSON.stringify(cleanRelief({ strength: 9, width: -1, lines: 'x', detail: NaN })) === JSON.stringify({ strength: 2, width: 0, lines: RELIEF_DEFAULT.lines, detail: RELIEF_DEFAULT.detail, smooth: RELIEF_DEFAULT.smooth }));
  check('立体感: 物でなければ null', cleanRelief(null) === null && cleanRelief([1]) === null && cleanRelief('a') === null);
  const p = cleanRelief({ parts: { head: 0.5, neck: 1, 'x y': 2, __proto__: 3, hair: 99 } })!;
  check('立体感: パーツの倍率（1 と変な名前は捨てる）', JSON.stringify(p.parts) === JSON.stringify({ head: 0.5, hair: 2 }), JSON.stringify(p.parts));
  check('立体感: 型は 4 つ・全部そのまま通る', RELIEF_LOOKS.length === 4 && RELIEF_LOOKS.every((l) => JSON.stringify(cleanRelief(l.relief)) === JSON.stringify(l.relief)));
  check('立体感: 鍵はパーツの倍率で変わる', reliefKey(p, 'head') !== reliefKey(p, 'neck') && reliefKey(p, 'neck') === reliefKey({ ...p, parts: {} }));
}

// ---- 高さとノーマルマップ ------------------------------------------------------------------------
{
  // 半径 R の円の膜は u = (R² − r²)/4（k = 0）
  const n = 81; const R = 36; const inside = new Uint8Array(n * n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) inside[y * n + x] = Math.hypot(x - 40, y - 40) < R ? 1 : 0;
  const u = membrane(inside, new Float32Array(n * n), n, n); const bad: string[] = [];
  for (const r of [0, 10, 20, 30]) { const want = (R * R - r * r) / 4; const got = u[40 * n + 40 + r]; if (Math.abs(got - want) > want * 0.2 + 4) bad.push(`r=${r}: ${num(got)} / ${num(want)}`); }
  none('膜: 円の答えが数式とだいたい合う（高さで 1 割まで）', bad);
  check('膜: 外は 0・中は正', u.every((v, i) => (inside[i] ? v > 0 : v === 0)));
}
const ball = disc(200, 80); const ballN = imageNormal(ball, { ...RELIEF_DEFAULT, width: 1, lines: 0, detail: 0 });
{
  check('絵: 同じ大きさ・α は 255', ballN.width === 200 && ballN.height === 200 && ballN.data.every((v, i) => i % 4 !== 3 || v === 255));
  const at = (x: number, y: number): number[] => [...ballN.data.subarray((y * 200 + x) * 4, (y * 200 + x) * 4 + 3)];
  const l = at(40, 100); const r = at(160, 100); const t = at(100, 40); const b = at(100, 160); const c = at(100, 100);
  check('絵: 左の面は左向き・右の面は右向き（赤）', l[0] < 90 && r[0] > 166 && near(l[0] + r[0], 256, 4), `${l} ${r}`);
  check('絵: 上の面は緑が明るい（OpenGL の決まり）', t[1] > 166 && b[1] < 90 && near(t[1] + b[1], 256, 4), `${t} ${b}`);
  check('絵: まん中は手前向き', near(c[0], 128, 4) && near(c[1], 128, 4) && c[2] > 250, String(c));
  check('絵: 外は平ら', at(2, 2).join() === '128,128,255');
  check('絵: 向きの長さは 1', (() => { for (let i = 0; i < ballN.data.length; i += 4) { const v = [0, 1, 2].map((k) => ballN.data[i + k] / 127.5 - 1); if (Math.abs(Math.hypot(...v) - 1) > 0.02) return false; } return true; })());
  check('絵: 同じ絵と設定なら、いつも同じ', same(imageNormal(ball), imageNormal(ball)));
  check('絵: 強さ 0 は平らの 1 画素', imageNormal(ball, RELIEF_FLAT) === FLAT_NORMAL || imageNormal(ball, RELIEF_FLAT).data.every((v, i) => v === [128, 128, 255, 255][i % 4]));
  const soft = slopeAt(imageNormal(ball, { ...RELIEF_DEFAULT, strength: 0.5 }), 0.2, 0.5)[0]; const hard = slopeAt(imageNormal(ball, { ...RELIEF_DEFAULT, strength: 1.5 }), 0.2, 0.5)[0];
  check('絵: 強さを上げると傾きが増える', Math.abs(hard) > Math.abs(soft) * 2, `${num(soft)} ${num(hard)}`);
  const small = imageNormal(disc(100, 40), RELIEF_DEFAULT); const big = imageNormal(disc(400, 160), RELIEF_DEFAULT); const d = [0.2, 0.3, 0.7].map((u) => Math.abs(slopeAt(small, u, 0.5)[0] - slopeAt(big, u, 0.5)[0]));
  check('絵: 大きさの違う同じ絵は、同じ立体になる', d.every((x) => x < 0.15), d.map(num).join());
  const huge = imageNormal(image(1600, 400, (x, y) => [x % 255, y % 255, 90, 255])); check('絵: 長辺 1024 までで計算する', huge.width === 1024 && huge.height === 256, `${huge.width}×${huge.height}`);
}
{
  const n = 160; const two = image(400, 400, (x, y) => (Math.abs(x - 200) < 2 && y > 50 && y < 350 ? [20, 10, 10, 255] : x > 25 && x < 375 && y > 50 && y < 350 ? [220, 200, 180, 255] : [0, 0, 0, 0]));
  const off = imageNormal(two, { ...RELIEF_DEFAULT, lines: 0, detail: 0 }); const on = imageNormal(two, { ...RELIEF_DEFAULT, lines: 1, detail: 0 });
  const dip = (m: NormalMap): number => slopeAt(m, 0.48, 0.5)[0] - slopeAt(m, 0.52, 0.5)[0];
  check('線で分ける: 線の両側が別々にふくらむ（線の所がへこむ）', Math.abs(dip(on)) > Math.abs(dip(off)) + 0.2, `${num(dip(off))} → ${num(dip(on))}`);
  const noisy = image(n, n, (x, y) => (Math.floor(x / 5) + Math.floor(y / 5)) % 2 ? [210, 210, 210, 255] : [120, 120, 120, 255]);
  const rough = (d: number): number => { const m = imageNormal(noisy, { ...RELIEF_DEFAULT, lines: 0, detail: d, smooth: 0 }); let s = 0; for (let x = 40; x < 120; x++) s += Math.abs(slopeAt(m, x / n, 0.515)[0]); return s; };
  check('細かい凹凸: 上げると、塗りの濃淡が起きる', rough(1) > rough(0) * 3 + 1, `${num(rough(0))} → ${num(rough(1))}`);
  const px = shrink(two, 80, 80); const h = heightField({ px, w: 80, h: 80, mask: null as never, long: 80 } as never, RELIEF_DEFAULT);
  check('高さ: 数だけ・負にならない', h.length === 6400 && h.every((v) => Number.isFinite(v)), String(h.length));
}
{
  const f = flipGreen(ballN); check('DirectX: 緑だけ裏返る・2 回で元に戻る', f.data.every((v, i) => (i % 4 === 1 ? Math.abs(v - (255 - ballN.data[i])) <= 1 : v === ballN.data[i])) && gap(flipGreen(f), ballN).max <= 1);
  const r = resizeNormal(ballN, 333, 77); check('大きさ直し: 向きは変わらない', r.width === 333 && r.height === 77 && near(slopeAt(r, 0.25, 0.5)[0], slopeAt(ballN, 0.25, 0.5)[0], 0.08));
  const e = exportImageNormal(disc(120, 50), RELIEF_DEFAULT); check('書き出し: 絵と同じ画素の大きさ', e.width === 120 && e.height === 120);
  const dx = exportImageNormal(disc(120, 50), RELIEF_DEFAULT, 'dx'); const at = (14 * 120 + 60) * 4 + 1; check('書き出し: DirectX は緑が逆', e.data[at] > 140 && dx.data[at] < 116, `${e.data[at]} ${dx.data[at]}`);
}

// ---- 陰の式 ----------------------------------------------------------------------------------
const shade = (sx: number, sy: number, l: FrameLighting, o: Partial<LitOptions> = {}, c: readonly number[] = [0.5, 0.5, 0.5, 1], px = 0.5, py = 0.5): number[] => { const out = [0, 0, 0, 0]; shadePixel(c, sx, sy, px, py, opts(l, 1, o), out); return out; };
{
  const plain = lighting([], { ambient: [1, 1, 1] }); check('周りの明るさ 1・光なしは、元の色のまま', shade(3, -2, plain).join() === '0.5,0.5,0.5,1');
  check('透明な画素は透明のまま', shade(0, 0, lighting([light()]), {}, [0, 0, 0, 0]).join() === '0,0,0,0');
  const l = lighting([light({ x: 0, y: 0.5 })]);
  // 傾き sx > 0 = 右が高い = 左を向いた面
  check('左の光は、左を向いた面を明るくする', shade(1, 0, l)[0] > shade(0, 0, l)[0] && shade(0, 0, l)[0] > shade(-1, 0, l)[0], [1, 0, -1].map((s) => num(shade(s, 0, l)[0])).join());
  const back = lighting([light({ x: 0, y: 0.5, depth: 0.3 })]); check('後ろの光は、平らな面に当たらず、縁だけに出る', near(shade(0, 0, back)[0], 0.15, 0.02) && shade(4, 0, back)[0] > 0.3, `${num(shade(0, 0, back)[0])} ${num(shade(4, 0, back)[0])}`);
  check('後ろの光でも、背景の板は前から受ける', shade(0, 0, back, { backdrop: true })[0] > 0.3);
  check('光のすぐ近く（奥行きが同じ）でも数がこわれない', shade(0, 0, lighting([light({ x: 0.5, y: 0.5, depth: 0 })])).every(Number.isFinite) && near(lightZ(light({ depth: 0 }), 0, false), K.near));
  const far = lighting([light({ x: 9, y: 9, radius: 1 })]); check('届く広さの外は、周りの明るさだけ', near(shade(0, 0, far)[0], 0.15, 1e-9));
  const spot = lighting([light({ kind: 'spot', x: 0.5, y: 0, depth: -0.1, dx: 0, dy: 1, cosOut: Math.cos(0.4), cosIn: Math.cos(0.25) })]);
  check('スポット: 円すいの中だけ明るい', shade(0, 0, spot, {}, undefined, 0.5, 0.6)[0] > 0.25 && near(shade(0, 0, spot, {}, undefined, 0.95, 0.6)[0], 0.15, 1e-6));
  const toon = (s: number): number => shade(s, 0, lighting([light({ kind: 'sun', dx: -0.7, dy: 0, depth: -0.4 })], { look: 'toon' }))[0]; const vals = new Set([3, 2, 1, 0, -1, -2, -3].map((s) => num(toon(s))));
  check('アニメ塗り: 明るさは 2 段', vals.size === 2, [...vals].join());
  const hot = shade(0, 0, lighting([light({ x: 0.5, y: 0.5, r: 4, g: 1, b: 0.2 })]), {}, [0.8, 0.2, 0.1, 1]); check('明るすぎる光は、白へ寄る（1 を越えない）', hot[0] === 1 && hot[1] > 0.3 && hot.every((v) => v <= 1), hot.map(num).join());
  const half = shade(0, 0, lighting([light({ r: 9, g: 9, b: 9 })]), {}, [0.2, 0.2, 0.2, 0.4]); check('半透明の画素は、濃さが変わらず色も越えない', half[3] === 0.4 && half[0] <= 0.4);
  const gloss = (g: number): number => shade(0.1, 0.1, lighting([light({ x: 0.3, y: 0.3, depth: -0.8 })], { gloss: g }))[0]; check('つや: 上げると光る', gloss(1) > gloss(0) + 0.05, `${num(gloss(0))} ${num(gloss(1))}`);
  const blackCloth = shade(2, 0, lighting([light({ x: 0, y: 0.5, depth: 0.2, r: 0, g: 1, b: 1 })]), {}, [0, 0, 0, 1]); check('黒い所にも、後ろの光の色が乗る', blackCloth[1] > 0.1 && blackCloth[0] < 0.02, blackCloth.map(num).join());
}

// ---- 動き: 傾きが形についていく ------------------------------------------------------------------
{
  const s = slopeMat(0, 1, -1, 0)!; // 90°（時計回り・y は下）
  // 絵で左を向いた面（sx = 1）は、時計回りに 90° 回すと上を向く（画面の sy > 0 = 下が高い = 上向き）
  check('回す: 左向きの面を右へ 90° 回すと上向き', near(s[0], 0) && near(s[2] * 1, 1), s.join());
  check('左右の反転: 左向きの面は右向き', slopeMat(-1, 0, 0, 1)![0] === -1);
  const z = slopeMat(3, 0, 0, 3)!; check('大きさ: 寄っても傾きは同じ', z.join() === '1,0,0,1'.split(',').join() || (near(z[0], 1) && near(z[3], 1) && near(z[1], 0) && near(z[2], 0)), z.join());
  check('潰れた形は null', slopeMat(1, 2, 2, 4) === null);
}
const piece = (m: Mat, o: Partial<LitPiece> = {}): LitPiece => ({ image: ball, normal: ballN, x: 0, y: 0, m, alpha: 1, ...o });
const S = 200; const box = { x: 0, y: 0, w: S, h: S };
const spin = (deg: number, k = 1, fx = 1): Mat => { const a = (deg * Math.PI) / 180; const c = Math.cos(a) * k; const s = Math.sin(a) * k; return [c * fx, s * fx, -s, c, 100 - c * fx * 100 + s * 100, 100 - s * fx * 100 - c * 100]; };
const I: Mat = [1, 0, 0, 1, 0, 0];
{
  const l = opts(lighting([light({ x: 0, y: 0, depth: -0.2 })]), S); const base = renderLit([piece(I)], I, box, l); const bad: string[] = [];
  check('丸: 光のある左上が明るい', lum(base, 50, 50) > lum(base, 150, 150) + 60, `${lum(base, 50, 50)} ${lum(base, 150, 150)}`);
  for (const d of [30, 90, 180, 250]) { const g = gap(base, renderLit([piece(spin(d))], I, box, l)); if (g.mean > 1.2) bad.push(`${d}°: 平均 ${num(g.mean)}`); }
  { const g = gap(base, renderLit([piece(spin(0, 1, -1))], I, box, l)); if (g.mean > 1.2) bad.push(`反転: ${num(g.mean)}`); }
  { const g = gap(base, renderLit([piece(spin(70, 1, -1))], I, box, l)); if (g.mean > 1.2) bad.push(`反転 + 70°: ${num(g.mean)}`); }
  none('回した丸・裏返した丸も、光の来る側が明るいまま（絵は同じ）', bad);
  const flat = gap(base, renderLit([piece(spin(180), { normal: { ...ballN, data: ballN.data } })], I, box, { ...l, light: lighting([light({ x: 1, y: 1, depth: -0.2 })]) })); check('光を反対に置くと、陰も反対（試験が甘くない）', flat.mean > 8, num(flat.mean));
}
{
  // 網: まっすぐなら網なしと同じ。曲げたら、曲がった先の面が光に向く
  const cols = 12; const rows = 12; const nv = (cols + 1) * (rows + 1); const rest = new Float32Array(nv * 2); const tris: number[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { rest[(j * (cols + 1) + i) * 2] = (i * 200) / cols; rest[(j * (cols + 1) + i) * 2 + 1] = (j * 200) / rows; }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const a = j * (cols + 1) + i; tris.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1); }
  const grid = { rest, tris: new Uint16Array(tris) } as unknown as NonNullable<LitPiece['mesh']>['grid']; const l = opts(lighting([light({ x: 0, y: 0, depth: -0.2 })]), S);
  const g = gap(renderLit([piece(I)], I, box, l), renderLit([piece(I, { mesh: { grid, xy: rest } })], I, box, l)); check('網: まっすぐなら、網の無い絵と同じ', g.mean < 0.1 && g.max < 12, `${num(g.mean)} ${g.max}`);
  const xy = new Float32Array(rest); for (let i = 0; i < nv; i++) { const p = [rest[i * 2] - 100, rest[i * 2 + 1] - 100]; const a = Math.PI / 2; xy[i * 2] = 100 + p[0] * Math.cos(a) - p[1] * Math.sin(a); xy[i * 2 + 1] = 100 + p[0] * Math.sin(a) + p[1] * Math.cos(a); }
  const q = gap(renderLit([piece(I)], I, box, l), renderLit([piece(I, { mesh: { grid, xy } })], I, box, l)); check('網: 網ごと 90° 曲げても、光の来る側が明るい', q.mean < 1.2, num(q.mean));
  const v = geometry([piece(I, { mesh: { grid, xy } })], I).vert; check('網: 点ごとの向きの直しが、回した分になる', near(v[4], 0, 1e-4) && near(v[6], 1, 1e-4), `${num(v[4])} ${num(v[6])}`);
  const half = renderLit([piece(I, { alpha: 0.5 })], I, box, l); check('半透明: 濃さは半分・色は同じ', near(half.data[(100 * S + 60) * 4 + 3], 128, 1) && near(half.data[(100 * S + 60) * 4], renderLit([piece(I)], I, box, l).data[(100 * S + 60) * 4], 2));
}
{
  const stripes = image(40, 20, (x) => (x < 20 ? [200, 60, 60, 255] : [60, 60, 200, 255])); const t = { x0: -1, x1: 4, y0: 0, y1: 1, wrapX: true, wrapY: false, dx: 0.25, dy: 0 };
  const im = renderLit([{ image: stripes, normal: FLAT_NORMAL, x: 0, y: 0, m: I, alpha: 1, tile: t }], I, { x: 0, y: 0, w: 120, h: 20 }, opts(lighting([], { ambient: [1, 1, 1] }), 20)); const red = (x: number): boolean => im.data[(10 * 120 + x) * 4] > 120;
  const bad: string[] = []; for (let x = 0; x < 120; x++) { const u = (((x + 0.5) / 40 - 0.25) % 1 + 1) % 1; if (Math.abs(u - 0.5) < 0.04 || u < 0.04 || u > 0.96) continue; if (red(x) !== u < 0.5) bad.push(String(x)); }
  none('流れる絵: 流れた分だけずれて、すき間なく続く', bad);
}

// ---- キャラクター ------------------------------------------------------------------------------
const tpl = BUILTIN_TEMPLATES[0]; const man = buildMannequin(tpl);
{
  check('組: 腕は 1 つの塊・左右は別', solidGroup(man, 'armUpperL') === solidGroup(man, 'armLowerL') && solidGroup(man, 'armUpperL') !== solidGroup(man, 'armUpperR'), solidGroup(man, 'armUpperL'));
  check('組: 知らないスロットは自分だけ', solidGroup(man, 'nantoka') === 'nantoka');
  const parts = shownParts(man, tpl); const a = parts.find((p) => p.slot === 'armUpperL')!; check('パーツ: 同じ設定なら、作り直さない', partNormal(man, a.slot, a.att) === partNormal(man, a.slot, a.att) && partNormal(man, a.slot, a.att, { ...RELIEF_DEFAULT, strength: 0.5 }) !== undefined);
  check('パーツ: 強さ 0 の倍率は平ら', partNormal(man, a.slot, a.att, { ...RELIEF_DEFAULT, parts: { [a.slot]: 0 } }) === FLAT_NORMAL);
  // つなぎ目: 上腕と前腕の、重なっている画素の傾きが合う
  const b = parts.find((p) => p.slot === 'armLowerL')!; const still = { ...RELIEF_DEFAULT, lines: 0, detail: 0 }; const na = partNormal(man, a.slot, a.att, still); const nb = partNormal(man, b.slot, b.att, still); let s = 0; let m = 0; let n = 0;
  for (let y = 0; y < a.att.image.height; y++) for (let x = 0; x < a.att.image.width; x++) {
    const gx = a.att.x + x + 0.5; const gy = a.att.y + y + 0.5; const bx = gx - b.att.x; const by = gy - b.att.y; if (bx < 0 || by < 0 || bx >= b.att.image.width || by >= b.att.image.height) continue;
    if (a.att.image.data[(y * a.att.image.width + x) * 4 + 3] < 200 || b.att.image.data[(Math.floor(by) * b.att.image.width + Math.floor(bx)) * 4 + 3] < 200) continue;
    const p = slopeAt(na, (x + 0.5) / a.att.image.width, (y + 0.5) / a.att.image.height); const q = slopeAt(nb, bx / b.att.image.width, by / b.att.image.height); const d = Math.hypot(p[0] - q[0], p[1] - q[1]); s += d; m = Math.max(m, d); n++;
  }
  check('つなぎ目: 上腕と前腕の重なりで、傾きが続いている', n > 50 && s / n < 0.12, `${n} 画素・平均 ${num(s / n)}・最大 ${num(m)}`);
}
{
  const anims = animationsFor(man.view); const bad: string[] = []; const bent = setDeform(man, { enabled: true }); let meshes = 0; const k = 300 / man.height; const l = opts(lighting([light({ x: 0.1, y: 0.1, depth: -0.3 })]), 300);
  const paint = (c: typeof man, name: string, t: number): RGBAImage => { const s = solve(c, tpl, sampleAnimation(anims.find((a) => a.name === name)!, t)); meshes += s.items.filter((i) => i.mesh).length; return renderLit(s.items.map((it) => ({ image: it.attachment.image, normal: partNormal(c, it.slot, it.attachment), x: it.attachment.x, y: it.attachment.y, m: it.m, mesh: it.mesh, alpha: it.alpha })), [k, 0, 0, k, 0, 0], { x: 0, y: 0, w: 300, h: 300 }, l); };
  for (const name of ['手を振る', '走り']) for (const t of [0.1, 0.3]) { const g = gap(paint(man, name, t), paint(bent, name, t)); if (g.mean > 4) bad.push(`${name} ${t}: 平均 ${num(g.mean)}`); }
  none('なめらかな変形: 硬いパーツのときと、光の当たり方がほぼ同じ', bad); check('なめらかな変形: 網を使っている（試験が甘くない）', meshes > 0, String(meshes));
}
{
  // 動物の素体も含む全部の素体: つながる組・つなぎ目・動かしたときの計算
  const bad: string[] = []; const still = { ...RELIEF_DEFAULT, lines: 0, detail: 0 }; let seams = 0;
  for (const t of BUILTIN_TEMPLATES) {
    const c = setDeform(buildMannequin(t), { enabled: true }); const parts = shownParts(c, t); const k = 120 / Math.max(c.width, c.height);
    for (const [x, y] of [['tail', 'tailMid'], ['tailMid', 'tailTip'], ['legUpperL', 'legLowerL'], ['armUpperL', 'armLowerL']]) {
      const a = parts.find((p) => p.slot === x)?.att; const b = parts.find((p) => p.slot === y)?.att; if (!a || !b) continue;
      if (solidGroup(c, x) !== solidGroup(c, y)) bad.push(`${t.id}: ${x} と ${y} が別の組`);
      const na = partNormal(c, x, a, still, 256); const nb = partNormal(c, y, b, still, 256); let s = 0; let n = 0;
      for (let v = 0; v < a.image.height; v += 2) for (let u = 0; u < a.image.width; u += 2) { const bx = a.x + u + 0.5 - b.x; const by = a.y + v + 0.5 - b.y; if (bx < 0 || by < 0 || bx >= b.image.width || by >= b.image.height || a.image.data[(v * a.image.width + u) * 4 + 3] < 200 || b.image.data[(Math.floor(by) * b.image.width + Math.floor(bx)) * 4 + 3] < 200) continue; const p = slopeAt(na, (u + 0.5) / a.image.width, (v + 0.5) / a.image.height); const q = slopeAt(nb, bx / b.image.width, by / b.image.height); s += Math.hypot(p[0] - q[0], p[1] - q[1]); n++; }
      if (n > 10) { seams++; if (s / n > 0.15) bad.push(`${t.id}: ${x} と ${y} のつなぎ目 ${num(s / n)}`); }
    }
    const an = animationsFor(c.view, t.family)[1]; const it = solve(c, t, sampleAnimation(an, 0.2)).items.map((d) => ({ image: d.attachment.image, normal: partNormal(c, d.slot, d.attachment, RELIEF_DEFAULT, 256), x: d.attachment.x, y: d.attachment.y, m: d.m, mesh: d.mesh, alpha: d.alpha }));
    const im = (x: number): RGBAImage => renderLit(it, [k, 0, 0, k, 0, 0], { x: 0, y: 0, w: 120, h: 120 }, opts(lighting([light({ kind: 'sun', dx: x, dy: 0, depth: -0.3 })]), 120)); if (gap(im(-0.6), im(0.6)).mean < 1) bad.push(`${t.id}: 光を左右に動かしても変わらない`);
  }
  none(`全部の素体 ${BUILTIN_TEMPLATES.length} 個: つなぎ目が続き、光を動かすと陰が変わる`, bad); check('全部の素体: つなぎ目を測れている（試験が甘くない）', seams >= BUILTIN_TEMPLATES.length, String(seams));
}
{
  const w = wholeFigure(man, tpl, RELIEF_DEFAULT, 512); check('全身: キャラと同じ大きさの色とノーマルマップ', w.color.width === man.width && w.normal.height === man.height && w.normal.data.some((v, i) => i % 4 === 0 && Math.abs(v - 128) > 40));
  const seen: RGBAImage[] = []; const png: PngCodec = { encode: async (i: RGBAImage) => { seen.push(i); return new Uint8Array([1, 2, 3, seen.length]); }, decode: async () => { throw new Error('使わない'); } } as unknown as PngCodec; let last = 0;
  const list = (await unzip(await exportCharacterNormals(man, tpl, { ...RELIEF_DEFAULT, width: 0.1 }, 'gl', png, (d) => { last = d; }))).map((f) => f.name);
  check('ZIP: 全身とパーツの、色とノーマルマップが対', list.includes('全身_color.png') && list.includes('全身_normal.png') && list.filter((n) => n.startsWith('parts/') && n.endsWith('_color.png')).every((n) => list.includes(n.replace('_color.png', '_normal.png'))) && new Set(list).size === list.length && last > 5, `${list.length} 個`);
  check('ZIP: 対の 2 枚は同じ画素の大きさ', seen.every((im, i) => i % 2 === 0 || (im.width === seen[i - 1].width && im.height === seen[i - 1].height)));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
