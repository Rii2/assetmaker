// Run with: node --experimental-strip-types --no-warnings tests/palette.test.ts
import { existsSync, readFileSync } from 'node:fs';
import { vectorize } from '../src/core/pipeline.ts';
import { matchPaletteIndex } from '../src/core/palette-edits.ts';
import { createDocument } from '../src/psd-doc-worker.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { DEFAULT_OPTIONS, type PaletteEdits, type RGB, type RGBAImage, type VectorImage, type VectorizeOptions } from '../src/core/types.ts';
import { walkPath } from '../src/export/vector.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

type C3 = [number, number, number];
type Shape = { color: C3; inside: (x: number, y: number) => boolean };

function render(w: number, h: number, bg: C3, shapes: Shape[]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  const SS = 4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          let c = bg;
          for (const s of shapes) if (s.inside(px, py)) c = s.color;
          r += c[0]; g += c[1]; b += c[2];
        }
      const o = (y * w + x) * 4, n = SS * SS;
      data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = 255;
    }
  return { data, width: w, height: h };
}

function shapeArea(path: Float32Array): number {
  let area = 0, cx = 0, cy = 0, sx = 0, sy = 0;
  const seg = (x: number, y: number) => { area += cx * y - x * cy; cx = x; cy = y; };
  walkPath(path, {
    M(x, y) { cx = sx = x; cy = sy = y; },
    L: seg,
    C(x1, y1, x2, y2, x, y) {
      const x0 = cx, y0 = cy;
      for (let i = 1; i <= 32; i++) {
        const t = i / 32, m = 1 - t;
        seg(m * m * m * x0 + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * x, m * m * m * y0 + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * y);
      }
    },
    Z() { seg(sx, sy); },
  });
  return area / 2;
}

/** Non-zero winding point-in-shape test over all subpaths of one shape (holes are opposite winding). */
function shapeContains(path: Float32Array, x: number, y: number): boolean {
  const polys: number[][][] = [];
  let cur: number[][] = [];
  let cx = 0, cy = 0;
  walkPath(path, {
    M(px, py) { cur = [[px, py]]; cx = px; cy = py; },
    L(px, py) { cur.push([px, py]); cx = px; cy = py; },
    C(x1, y1, x2, y2, px, py) {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8, m = 1 - t;
        cur.push([m * m * m * cx + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * px, m * m * m * cy + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * py]);
      }
      cx = px; cy = py;
    },
    Z() { polys.push(cur); },
  });
  let wn = 0;
  for (const p of polys)
    for (let i = 0; i < p.length; i++) {
      const [ax, ay] = p[i], [bx, by] = p[(i + 1) % p.length];
      if (ay <= y) { if (by > y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) > 0) wn++; }
      else if (by <= y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) < 0) wn--;
    }
  return wn !== 0;
}

const dist = (a: RGB, b: C3) => Math.hypot(a.r - b[0], a.g - b[1], a.b - b[2]);
const nearest = <T extends RGB>(list: T[], c: C3): T | undefined => {
  let best: T | undefined, bd = Infinity;
  for (const e of list) { const d = dist(e, c); if (d < bd) { bd = d; best = e; } }
  return best;
};
const has = (list: RGB[], c: C3, tol = 40) => list.some((e) => dist(e, c) < tol);
const shapeOf = (v: VectorImage, c: C3) => nearest(v.shapes, c)!;
const areaOf = (v: VectorImage, c: C3) => v.shapes.filter((s) => dist(s, c) < 40).reduce((a, s) => a + shapeArea(s.path), 0);
const samePaths = (a: VectorImage, b: VectorImage) =>
  a.shapes.length === b.shapes.length && a.shapes.every((s, i) => s.path.length === b.shapes[i].path.length && s.path.every((v, j) => v === b.shapes[i].path[j]));

const W = 240, H = 180;
const WHITE: C3 = [255, 255, 255], RED: C3 = [220, 40, 40], PINK: C3 = [255, 150, 190];
const BLUE: C3 = [30, 80, 200], GREEN: C3 = [30, 170, 60], YELLOW: C3 = [250, 220, 20], BLACK: C3 = [20, 20, 20];
const disc = (cx: number, cy: number, r: number) => (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
const img = render(W, H, WHITE, [
  { color: RED, inside: disc(70, 90, 50) },
  { color: PINK, inside: disc(70, 90, 18) },
  { color: BLUE, inside: (x, y) => x > 140 && x < 210 && y > 30 && y < 100 },
  { color: GREEN, inside: disc(180, 150, 7) },
]);
const run = (edits?: PaletteEdits, extra: Partial<VectorizeOptions> = {}) =>
  vectorize(img, W, H, { ...DEFAULT_OPTIONS, layering: 'cutouts', ...extra, ...(edits ? { paletteEdits: edits } : {}) }).vector;
const none: PaletteEdits = { merges: [], removes: [], recolors: [] };

const base = run();
const bp = base.basePalette ?? [];
const bpColor = (c: C3) => nearest(bp, c)!;
const pink = bpColor(PINK), red = bpColor(RED), blue = bpColor(BLUE), green = bpColor(GREEN);

// --- basePalette ---------------------------------------------------------------------------
{
  const sum = bp.reduce((a, e) => a + e.share, 0);
  check('basePalette is returned, share sums to ~1', bp.length >= 5 && Math.abs(sum - 1) < 1e-9, `${bp.length} colours, sum ${sum.toFixed(6)}`);
  check('base has pink and green', dist(pink, PINK) < 25 && dist(green, GREEN) < 25, `pink ${pink.r},${pink.g},${pink.b} green ${green.r},${green.g},${green.b}`);
  const empty = run(none);
  check('empty edits: output identical to no edits', samePaths(base, empty) && empty.paletteEditStats?.unmatched === 0);
  check('no paletteEdits: no paletteEditStats', base.paletteEditStats === undefined);
  check('basePalette same with and without edits', JSON.stringify(run({ ...none, removes: [pink] }).basePalette) === JSON.stringify(bp));
}

// --- merge pink -> red -----------------------------------------------------------------------
{
  const v = run({ ...none, merges: [[pink, red]] });
  check('merge: pink gone from palette', !has(v.palette, PINK, 30) && has(v.palette, RED), `${v.palette.length} vs ${base.palette.length} colours`);
  check('merge: fewer shapes', v.shapes.length === base.shapes.length - 1, `${v.shapes.length} vs ${base.shapes.length}`);
  const a0 = areaOf(base, RED), a1 = areaOf(v, RED);
  check('merge: red area grows by the pink disc', a1 > a0 + 0.9 * Math.PI * 18 * 18 && Math.abs(a1 - Math.PI * 50 * 50) / (Math.PI * 2500) < 0.02, `${a0.toFixed(0)} -> ${a1.toFixed(0)} (circle ${(Math.PI * 2500).toFixed(0)})`);
  check('merge: unmatched 0', v.paletteEditStats?.unmatched === 0);

  // chain pink->red, red->blue : pink ends at blue; cycle red<->blue ignored second edge
  const chain = run({ ...none, merges: [[pink, red], [red, blue]] });
  check('merge chain: pink and red both end up blue', !has(chain.palette, RED, 30) && !has(chain.palette, PINK, 30) && has(chain.palette, BLUE));
  const cyc = run({ ...none, merges: [[red, blue], [blue, red]] });
  check('merge cycle: second edge ignored, no crash', has(cyc.palette, BLUE) && !has(cyc.palette, RED, 30) && cyc.paletteEditStats?.unmatched === 0);
}

// --- remove ----------------------------------------------------------------------------------
{
  const v = run({ ...none, removes: [pink] });
  check('remove pink: pink gone', !has(v.palette, PINK, 30) && v.shapes.length === base.shapes.length - 1);
  const r = shapeOf(v, RED);
  check('remove pink: centre of pink disc is inside the red shape', shapeContains(r.path, 70, 90) && shapeContains(r.path, 70, 108));
  check('remove pink: red area equals full circle', Math.abs(areaOf(v, RED) - Math.PI * 2500) / (Math.PI * 2500) < 0.02);

  const g = run({ ...none, removes: [green] });
  check('remove green dot: green gone', !has(g.palette, GREEN, 30));
  check('remove green dot: absorbed by white', shapeContains(shapeOf(g, WHITE).path, 180, 150));

  const all = run({ ...none, removes: bp.map((e) => ({ r: e.r, g: e.g, b: e.b })) });
  check('remove everything: no-op', samePaths(base, all));

  // merge happens before remove: merging pink into red and removing red leaves white/blue/green
  const mr = run({ merges: [[pink, red]], removes: [red], recolors: [] });
  check('merge then remove', !has(mr.palette, RED, 30) && !has(mr.palette, PINK, 30) && has(mr.palette, WHITE));
}

// --- recolor ---------------------------------------------------------------------------------
{
  const yel: RGB = { r: YELLOW[0], g: YELLOW[1], b: YELLOW[2] };
  const v = run({ ...none, recolors: [[blue, yel]] });
  check('recolor: shape paths identical to no edits', samePaths(base, v));
  const s = shapeOf(v, YELLOW);
  check('recolor: blue shape is now yellow', s.r === YELLOW[0] && s.g === YELLOW[1] && s.b === YELLOW[2] && !has(v.palette, BLUE, 30));
  // merge into a colour that is also recoloured: recolour applies to the merged result
  const mix = run({ merges: [[pink, red]], removes: [], recolors: [[red, yel]] });
  check('merge into recoloured colour: consistent', !has(mix.palette, RED, 30) && !has(mix.palette, PINK, 30) && Math.abs(areaOf(mix, YELLOW) - Math.PI * 2500) / (Math.PI * 2500) < 0.02);
}

// --- unmatched -------------------------------------------------------------------------------
{
  const ghost: RGB = { r: 1, g: 2, b: 3 };
  const v = run({ merges: [[ghost, red], [pink, ghost]], removes: [ghost], recolors: [[ghost, red]] });
  check('unmatched edits are counted', v.paletteEditStats?.unmatched === 4, `${v.paletteEditStats?.unmatched}`);
  check('unmatched edits: output equals no edits', samePaths(base, v));
}

// --- lineArt together ------------------------------------------------------------------------
{
  const lineImg = render(W, H, WHITE, [
    { color: RED, inside: disc(70, 90, 50) },
    { color: PINK, inside: disc(70, 90, 18) },
    { color: BLACK, inside: (x, y) => Math.abs(Math.hypot(x - 70, y - 90) - 50) < 1.2 },
    { color: BLACK, inside: (x, y) => x > 150 && x < 230 && Math.abs(y - 120) < 1.2 },
    { color: GREEN, inside: disc(180, 150, 7) },
  ]);
  const o: VectorizeOptions = { ...DEFAULT_OPTIONS, lineArt: { maxLightness: 'auto', maxWidth: 'auto' } };
  const b = vectorize(lineImg, W, H, o).vector;
  const bp2 = b.basePalette!;
  const p2 = nearest(bp2, PINK)!, r2 = nearest(bp2, RED)!, g2 = nearest(bp2, GREEN)!;
  let ok = true, detail = '';
  try {
    const v = vectorize(lineImg, W, H, { ...o, paletteEdits: { merges: [[p2, r2]], removes: [g2], recolors: [[r2, { r: 0, g: 120, b: 255 }]] } }).vector;
    const lines = v.shapes.filter((s) => s.role === 'line').length;
    ok = lines > 0 && !has(v.palette, PINK, 30) && !has(v.palette, GREEN, 30) && has(v.palette, [0, 120, 255]) && v.paletteEditStats?.unmatched === 0;
    detail = `${lines} line shapes (base ${b.shapes.filter((s) => s.role === 'line').length}), ${v.shapes.length} shapes`;
  } catch (e) { ok = false; detail = String(e); }
  check('lineArt + paletteEdits works', ok, detail);
}

// --- tolerant matching (colours shifted a little, as after a layer toggle) -------------------------
{
  const cl = (v: number) => Math.max(0, Math.min(255, v));
  const jit = (c: RGB, d: [number, number, number]): RGB => ({ r: cl(c.r + d[0]), g: cl(c.g + d[1]), b: cl(c.b + d[2]) });
  const yel: RGB = { r: YELLOW[0], g: YELLOW[1], b: YELLOW[2] };
  const sPink = jit(pink, [3, -3, 2]), sRed = jit(red, [-3, 2, 3]), sBlue = jit(blue, [2, 3, -3]), sGreen = jit(green, [-2, -3, 3]);

  check('matchPaletteIndex: exact', matchPaletteIndex(bp, red) === bp.indexOf(red));
  check('matchPaletteIndex: +-3 shift finds the colour', matchPaletteIndex(bp, sPink) === bp.indexOf(pink) && matchPaletteIndex(bp, sGreen) === bp.indexOf(green));
  check('matchPaletteIndex: far colour is -1', matchPaletteIndex(bp, { r: 1, g: 2, b: 3 }, 0.02) === -1);
  check('matchPaletteIndex: tol 0 means exact only', matchPaletteIndex(bp, sPink, 0) === -1 && matchPaletteIndex(bp, pink, 0) === bp.indexOf(pink));
  check('matchPaletteIndex: tol Infinity is always the nearest', matchPaletteIndex(bp, { r: 1, g: 2, b: 3 }, Infinity) >= 0);

  const m = run({ ...none, merges: [[sPink, sRed]] });
  check('shifted merge works like exact', samePaths(m, run({ ...none, merges: [[pink, red]] })) && m.paletteEditStats?.unmatched === 0);
  const r = run({ ...none, removes: [sPink] });
  check('shifted remove works like exact', samePaths(r, run({ ...none, removes: [pink] })) && r.paletteEditStats?.unmatched === 0);
  const rc = run({ ...none, recolors: [[sBlue, yel]] });
  check('shifted recolor works like exact', samePaths(rc, base) && has(rc.palette, YELLOW, 1) && !has(rc.palette, BLUE, 30) && rc.paletteEditStats?.unmatched === 0);

  const far1 = jit(pink, [70, -100, 60]), far2 = jit(green, [90, 60, -90]);
  check('far colours are really outside tolerance (precondition)', matchPaletteIndex(bp, far1) === -1 && matchPaletteIndex(bp, far2) === -1);
  const fv = run({ merges: [[far1, red]], removes: [far2], recolors: [[far1, yel]] });
  check('far colours stay unmatched', fv.paletteEditStats?.unmatched === 3 && samePaths(base, fv), `${fv.paletteEditStats?.unmatched}`);

  const same = run({ ...none, merges: [[pink, sPink]] });
  check('merge whose from and into resolve to the same colour is ignored', samePaths(base, same) && same.paletteEditStats?.unmatched === 0);
  const dup = run({ ...none, removes: [pink, sPink, pink] });
  check('removes resolving to one colour are de-duplicated', samePaths(dup, run({ ...none, removes: [pink] })) && dup.paletteEditStats?.unmatched === 0);
  const both = run({ ...none, merges: [[sPink, red], [pink, sRed]], recolors: [[sBlue, yel], [blue, yel]] });
  check('same colour edited twice (exact + shifted) does not break', both.paletteEditStats?.unmatched === 0 && !has(both.palette, PINK, 30) && has(both.palette, YELLOW, 1));
}

// --- Lea-layers.psd: palette edits survive hiding a layer ---------------------------------------
const LEA = 'D:/AI/outputs/vectorize/Lea-layers.psd';
if (existsSync(LEA)) {
  const d = createDocument(readFileSync(LEA), { render: renderSharp });
  const o = d.open();
  const line = o.layers.find((l) => l.name === '線画');
  if (!line) check('Lea-layers: has a 線画 layer', false);
  else {
    const rep = (opts: Partial<VectorizeOptions>, label: string) => {
      const vo: VectorizeOptions = { ...DEFAULT_OPTIONS, ...opts };
      d.state([]);
      const v0 = vectorize(o.composite, o.composite.width, o.composite.height, vo).vector;
      const p0 = v0.basePalette!;
      const edits: PaletteEdits = { merges: [[p0[2], p0[1]]], removes: [p0[3]], recolors: [] };
      const c2 = d.state([{ key: line.key, hidden: true, opacity: 1, deleted: false }]).composite;
      const v1 = vectorize(c2, c2.width, c2.height, { ...vo, paletteEdits: edits }).vector;
      const exact = new Set(v1.basePalette!.map((c) => `${c.r},${c.g},${c.b}`));
      const exactMiss = [p0[2], p0[1], p0[3]].filter((c) => !exact.has(`${c.r},${c.g},${c.b}`)).length;
      const un = v1.paletteEditStats?.unmatched ?? -1;
      d.state([]);
      console.log(`INFO  Lea-layers 線画 hidden (${label}): 2-colour merge + 1 remove -> unmatched ${un} (edit colours missing by exact RGB: ${exactMiss}/3)`);
      return un;
    };
    check('Lea-layers: unmatched 0 after hiding 線画 (colors 16)', rep({ colors: 16 }, 'colors 16') === 0);
    check('Lea-layers: unmatched 0 after hiding 線画 (colors 8, upscale 1)', rep({ colors: 8, upscale: 1 }, 'colors 8, upscale 1') === 0);
  }
} else console.log('SKIP  Lea-layers.psd not found');

// --- cost ------------------------------------------------------------------------------------
{
  const t0 = performance.now(); run(); const t1 = performance.now();
  run({ merges: [[pink, red]], removes: [green], recolors: [[blue, { r: 9, g: 9, b: 9 }]] });
  const t2 = performance.now();
  check('edits add little time', t2 - t1 < (t1 - t0) * 1.5 + 100, `${Math.round(t1 - t0)} ms -> ${Math.round(t2 - t1)} ms`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
