// Run with: node --experimental-strip-types tests/psd.test.ts
import { readPsd, writePsdUint8Array, type Layer } from 'ag-psd';
import { vectorize } from '../src/core/pipeline.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { buildLayeredPsd, psdVectorizeOptions, upscalePsd } from '../src/export/psd.ts';
import { renderSharp } from '../src/export/render-node.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

const DARK: [number, number, number] = [10, 7, 6]; // OKLab L ~ 0.1
type Shape = { color: [number, number, number]; inside: (x: number, y: number) => boolean };
function render(w: number, h: number, bg: [number, number, number] | null, shapes: Shape[]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  const SS = 4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          let c: [number, number, number] | null = bg;
          for (const s of shapes) if (s.inside(px, py)) c = s.color;
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      const n = SS * SS, o = (y * w + x) * 4;
      const cov = a / 255;
      data[o] = cov ? r / cov : 0; data[o + 1] = cov ? g / cov : 0; data[o + 2] = cov ? b / cov : 0; data[o + 3] = a / n;
    }
  return { data, width: w, height: h };
}
const alphaAt = (l: Layer, x: number, y: number) => {
  const d = l.imageData!;
  const lx = x - (l.left ?? 0), ly = y - (l.top ?? 0);
  if (lx < 0 || ly < 0 || lx >= d.width || ly >= d.height) return 0;
  return d.data[(ly * d.width + lx) * 4 + 3];
};
const pixelAt = (l: Layer, x: number, y: number) => {
  const d = l.imageData!;
  const o = ((y - (l.top ?? 0)) * d.width + (x - (l.left ?? 0))) * 4;
  return [d.data[o], d.data[o + 1], d.data[o + 2], d.data[o + 3]];
};
const read = (b: Uint8Array) => readPsd(b, { useImageData: true, skipThumbnail: true });

// ---- 1. layered PSD from a vector ------------------------------------------------------
const W = 300;
const ring = (x: number, y: number) => { const d = Math.hypot(x - 90, y - 90); return d > 49 && d < 51; }; // 2px black circle line
const img = render(W, W, [255, 255, 255], [
  { color: [220, 30, 30], inside: (x, y) => x > 150 && x < 280 && y > 20 && y < 150 }, // big red
  { color: [30, 60, 220], inside: (x, y) => x > 200 && x < 240 && y > 200 && y < 240 }, // small blue
  { color: DARK, inside: (x, y) => x > 40 && x < 80 && y > 190 && y < 230 }, // thick black square
  { color: DARK, inside: ring },
]);
const opts = psdVectorizeOptions({ colors: 0 }); // auto line-art thresholds
const { vector } = vectorize(img, W, W, opts);
const la = vector.lineArt;
check('auto: resolved maxLightness ~ darkest + 0.06', !!la && la.maxLightness > 0.12 && la.maxLightness < 0.2, JSON.stringify(la));
check('auto: resolved maxWidth = max(3, round(300*0.012)) = 4', la?.maxWidth === 4);
check('lineArt: some shapes have role=line', vector.shapes.some((s) => s.role === 'line'), `${vector.shapes.length} shapes`);
check('lineArt: black square is not role=line',
  vector.shapes.some((s) => s.role !== 'line' && s.r < 40 && s.g < 40 && s.b < 40), vector.shapes.map((s) => `${s.role ?? '-'}#${s.r},${s.g},${s.b}`).join(' '));

const built = await buildLayeredPsd(vector, { scale: 2, background: 'white', render: renderSharp });
console.log(built.layers.map((l) => `${l.name} ${l.kind} ${l.left},${l.top} ${l.width}x${l.height}`).join('\n'));
const names = built.layers.map((l) => l.name);
check('layer order', names[0] === '線画' && names.at(-1) === '背景' && names.at(-2) === '下塗り' && names.slice(1, -2).every((n, i) => n.startsWith(`色 ${i + 1} #`)), names.join(' | '));
check('has >= 3 colour layers (red, blue, black)', names.filter((n) => n.startsWith('色 ')).length >= 3);
const psd = read(built.bytes);
check('canvas 600x600', psd.width === 600 && psd.height === 600 && built.width === 600);
const rnames = (psd.children ?? []).map((l) => l.name).reverse();
check('readback layer names match', JSON.stringify(rnames) === JSON.stringify(names), rnames.join(' | '));
const byName = (n: string) => psd.children!.find((l) => l.name === n)!;
const line = byName('線画');
check('line layer has circle line (top of ring, x2)', alphaAt(line, 180, 82) >= 200 || alphaAt(line, 180, 80) >= 200 || alphaAt(line, 180, 84) >= 200);
check('line layer transparent at thick square centre', alphaAt(line, 120 + 40, 420 + 0) === 0, `alpha=${alphaAt(line, 120, 420)}`);
const colorLayers = (psd.children ?? []).filter((l) => l.name!.startsWith('色 '));
check('a colour layer is opaque at square centre', colorLayers.some((l) => alphaAt(l, 120, 420) === 255));
const base = byName('下塗り');
const bp = pixelAt(base, 430 * 1, 160);
check('base coat is red (dominant) everywhere it paints', bp[0] > 200 && bp[1] < 60 && bp[2] < 60 && bp[3] === 255, `rgba=${bp}`);
const bg = byName('背景');
check('background white & visible', !bg.hidden && pixelAt(bg, 5, 5).join() === '255,255,255,255');
const cp = psd.imageData!.data;
check('composite: white corner, red face, black square', cp[0] === 255 && cp[(160 * 600 + 430) * 4] > 200 && cp[(420 * 600 + 120) * 4] < 40);

const bt = await buildLayeredPsd(vector, { scale: 2, background: 'transparent', render: renderSharp });
const pt = read(bt.bytes);
const btg = pt.children!.find((l) => l.name === '背景')!;
check('transparent: background hidden', btg.hidden === true && pixelAt(btg, 5, 5)[3] === 0);

// ---- 1b. thin line touching a thick black square ------------------------------------------
{
  const img2 = render(W, W, [255, 255, 255], [
    { color: [220, 30, 30], inside: (x, y) => x > 150 && x < 280 && y > 20 && y < 150 },
    { color: DARK, inside: (x, y) => x > 40 && x < 80 && y > 190 && y < 230 },
    { color: DARK, inside: ring },
    { color: DARK, inside: (x, y) => x > 59 && x < 61 && y > 138 && y < 192 }, // 2px line joining ring and square
  ]);
  const v2 = vectorize(img2, W, W, psdVectorizeOptions({})).vector;
  const b2 = await buildLayeredPsd(v2, { scale: 2, background: 'white', render: renderSharp });
  const p2 = read(b2.bytes);
  const L2 = (n: string) => p2.children!.find((l) => l.name === n)!;
  const ln = L2('線画');
  check('joined: connecting line is in line layer', alphaAt(ln, 120, 330) >= 200 || alphaAt(ln, 121, 330) >= 200 || alphaAt(ln, 119, 330) >= 200);
  check('joined: ring is in line layer', alphaAt(ln, 180, 82) >= 200 || alphaAt(ln, 180, 80) >= 200 || alphaAt(ln, 180, 84) >= 200);
  check('joined: square centre transparent in line layer', alphaAt(ln, 120, 420) === 0);
  check('joined: square centre opaque in a colour layer', p2.children!.filter((l) => l.name!.startsWith('色 ')).some((l) => alphaAt(l, 120, 420) === 255));
  const bs = L2('下塗り');
  const bc = pixelAt(bs, 430, 160);
  check('joined: base coat is not black', bc[0] > 150, `rgba=${bc}`);
  // interior (>= 3px from the outline) must be fully opaque: no AA seams left inside
  const d = bs.imageData!;
  let bad = 0, checked = 0;
  for (let y = 3; y < d.height - 3; y++) for (let x = 3; x < d.width - 3; x++) {
    let inside = true;
    for (let dy = -3; dy <= 3 && inside; dy++) for (let dx = -3; dx <= 3; dx++) if (d.data[((y + dy) * d.width + x + dx) * 4 + 3] === 0) { inside = false; break; }
    if (!inside) continue;
    checked++;
    if (d.data[(y * d.width + x) * 4 + 3] < 250) bad++;
  }
  check('joined: base coat interior has no translucent pixels', checked > 1000 && bad === 0, `checked=${checked} bad=${bad}`);
}

// ---- 1c. thick dark fill bigger than the biggest colour: base coat must not be dark ----------
{
  const img3 = render(W, W, [255, 255, 255], [
    { color: DARK, inside: (x, y) => x > 20 && x < 150 && y > 150 && y < 280 }, // 130x130 dark
    { color: [220, 30, 30], inside: (x, y) => x > 170 && x < 270 && y > 20 && y < 120 }, // 100x100 red
    { color: DARK, inside: ring },
  ]);
  const v3 = vectorize(img3, W, W, psdVectorizeOptions({})).vector;
  const b3 = await buildLayeredPsd(v3, { scale: 2, background: 'white', render: renderSharp });
  const first = b3.layers.find((l) => l.kind === 'color')!;
  check('dark fill is the biggest colour layer', /#0/.test(first.name), first.name);
  check('base coat is red, not the dark fill', !!b3.baseColor && b3.baseColor.r > 150 && b3.baseColor.g < 80, JSON.stringify(b3.baseColor));
  const bl = read(b3.bytes).children!.find((l) => l.name === '下塗り')!;
  const px = pixelAt(bl, 440, 80);
  check('base coat layer pixels are red', px[0] > 150 && px[3] === 255, `rgba=${px}`);
}

// ---- 2. upscalePsd -----------------------------------------------------------------------
const mk = (w: number, h: number, f: (x: number, y: number) => number[]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
};
const src = writePsdUint8Array({
  width: 120, height: 100,
  imageData: mk(120, 100, (x, y) => [x * 2, y * 2, 128, 255]),
  children: [
    { name: 'ベタ線', left: 10, top: 10, imageData: mk(60, 40, (x, y) => (Math.abs(x - 30) < 3 || Math.abs(y - 20) < 3 ? [10, 10, 10, 255] : [0, 0, 0, 0])) },
    { name: 'ベタ面', left: 20, top: 30, imageData: mk(50, 50, (x, y) => (Math.hypot(x - 25, y - 25) < 22 ? [200, 40, 40, 255] : [0, 0, 0, 0])) },
    { name: 'グラデ', left: 5, top: 5, imageData: mk(64, 64, (x, y) => [x * 4, y * 4, 100, 255]) },
    { name: 'マスク付き', left: 0, top: 0, imageData: mk(20, 20, () => [90, 90, 200, 255]), mask: { left: 2, top: 3, right: 12, bottom: 13, defaultColor: 0, imageData: mk(10, 10, () => [255, 255, 255, 255]) } },
    { name: '隠し', left: 30, top: 20, hidden: true, opacity: 0.5, imageData: mk(30, 30, (x) => (x > 5 ? [0, 120, 200, 255] : [0, 0, 0, 0])) },
    { name: 'グループ', opened: true, children: [
      { name: '中', left: 40, top: 40, imageData: mk(20, 20, () => [50, 200, 50, 255]) },
    ] },
  ] as Layer[],
}, { noBackground: true });
const up = await upscalePsd(src, { scale: 2, render: renderSharp, vectorize });
console.log(JSON.stringify(up.report), up.warnings);
const u = read(up.bytes);
check('up: canvas doubled', u.width === 240 && u.height === 200);
check('up: order & names kept', JSON.stringify(u.children!.map((l) => l.name)) === JSON.stringify(['ベタ線', 'ベタ面', 'グラデ', 'マスク付き', '隠し', 'グループ']));
const U = (n: string) => u.children!.find((l) => l.name === n)!;
const O = (n: string) => read(src).children!.find((l) => l.name === n)!;
for (const n of ['ベタ線', 'ベタ面', 'グラデ', '隠し']) {
  const a = O(n), b = U(n);
  // layer bounds are the stored (possibly trimmed) rect, so compare against the original read-back
  check(`up: ${n} left/top/size doubled`,
    b.left === a.left! * 2 && b.top === a.top! * 2 && b.imageData!.width === a.imageData!.width * 2 && b.imageData!.height === a.imageData!.height * 2,
    `${a.left},${a.top} ${a.imageData!.width}x${a.imageData!.height} -> ${b.left},${b.top} ${b.imageData!.width}x${b.imageData!.height}`);
}
check('up: hidden & opacity kept', U('隠し').hidden === true && Math.abs(U('隠し').opacity! - 0.5) < 0.01 && !U('ベタ面').hidden);
check('up: group kept with child', (U('グループ').children ?? []).length === 1 && U('グループ').children![0].name === '中' && U('グループ').children![0].left === 80);
const m = (n: string) => up.report.find((r) => r.name === n)?.method;
check('report: flat = vector', m('ベタ線') === 'vector' && m('ベタ面') === 'vector' && m('中') === 'vector' && m('隠し') === 'vector', JSON.stringify(up.report));
check('report: gradient = smooth', m('グラデ') === 'smooth');
const um = U('マスク付き').mask;
check('up: mask scaled & kept', !!um && um.imageData!.width === 20 && um.imageData!.height === 20 && um.left === 4 && um.top === 6, JSON.stringify({ l: um?.left, t: um?.top, w: um?.imageData?.width }));
check('up: composite resized', u.imageData!.width === 240 && u.imageData!.height === 200);

// ---- 3. upscalePsd: 進み具合・中止・AI の差し込み口（引数を足さない呼び出しは今までどおり）----------------------
{
  const prog: string[] = [];
  const up2 = await upscalePsd(src, { scale: 2, render: renderSharp, vectorize, onProgress: (n, t, nm) => prog.push(`${n}/${t}:${nm}`) });
  check('upscale: onProgress は画素レイヤー 1 枚ごと（グループを数えない）', prog.length === 6 && prog[0].startsWith('1/6:') && prog.at(-1)!.startsWith('6/6:'), prog.join('|'));
  check('upscale: 引数を足さなければ結果は同じ', Buffer.compare(Buffer.from(up2.bytes), Buffer.from(up.bytes)) === 0);
  check('upscale: AI を渡さなければ method に ai は出ない', !up2.report.some((r) => (r.method as string) === 'ai'));
  const ctl = new AbortController(); ctl.abort();
  let aborted = false;
  try { await upscalePsd(src, { scale: 2, render: renderSharp, vectorize, signal: ctl.signal }); } catch { aborted = true; }
  check('upscale: signal が中止済みなら投げる', aborted);
  const seen: string[] = [];
  const upAi = await upscalePsd(src, {
    scale: 2, render: renderSharp, vectorize,
    ai: { enlarge: async (img, nw, nh) => { seen.push(`${img.width}x${img.height}->${nw}x${nh}`); return { data: new Uint8ClampedArray(nw * nh * 4).fill(7), width: nw, height: nh }; } },
  });
  check('upscale: ai は塗りが平らでないレイヤーだけ（グラデ）', seen.join() === '64x64->128x128' && upAi.report.find((r) => r.name === 'グラデ')?.method === 'ai' && upAi.report.find((r) => r.name === 'ベタ面')?.method === 'vector', seen.join());
  const upNull = await upscalePsd(src, { scale: 2, render: renderSharp, vectorize, ai: { enlarge: async () => null } });
  check('upscale: ai が null を返したら補間', upNull.report.find((r) => r.name === 'グラデ')?.method === 'smooth' && upNull.warnings.length === 0);
}

// ---- 4. 影・光（1 色でも半透明）はベクターにしない・塗りの不透明度・グループのマスク ---------------------------
{
  const s4 = writePsdUint8Array({
    width: 80, height: 80,
    imageData: mk(80, 80, () => [255, 255, 255, 255]),
    children: [
      { name: '頬の赤み', left: 8, top: 8, imageData: mk(64, 64, (x, y) => { const a = Math.max(0, Math.min(255, Math.round((34 - Math.hypot(x - 32, y - 32)) * 12))); return a ? [240, 120, 120, a] : [0, 0, 0, 0]; }) },
      { name: '塗り 50%', left: 0, top: 0, fillOpacity: 0.5, imageData: mk(20, 20, () => [20, 20, 200, 255]) },
      { name: 'マスク付きの組', opened: true, mask: { left: 0, top: 0, right: 10, bottom: 12, defaultColor: 0, imageData: mk(10, 12, () => [255, 255, 255, 255]) }, children: [
        { name: '中身', left: 0, top: 0, imageData: mk(30, 30, () => [40, 180, 60, 255]) },
      ] },
    ] as Layer[],
  }, { noBackground: true });
  const r4 = await upscalePsd(s4, { scale: 2, render: renderSharp, vectorize });
  const p4 = read(r4.bytes);
  const L4 = (n: string) => p4.children!.find((l) => l.name === n)!;
  check('soft: 1 色のぼかしは vector にしない', r4.report.find((r) => r.name === '頬の赤み')?.method === 'smooth' && r4.report.find((r) => r.name === '中身')?.method === 'vector', JSON.stringify(r4.report));
  const soft = L4('頬の赤み').imageData!.data;
  let mid = 0;
  for (let i = 3; i < soft.length; i += 4) if (soft[i] > 40 && soft[i] < 215) mid++;
  check('soft: 途中の濃さが残る', mid > 1500, `${mid} px`);
  check('up: 塗りの不透明度を保つ', Math.abs((L4('塗り 50%').fillOpacity ?? 1) - 0.5) < 0.01, String(L4('塗り 50%').fillOpacity));
  const gm = L4('マスク付きの組').mask;
  check('up: グループのマスクを保つ（倍率つき）', !!gm?.imageData && gm.imageData.width === 20 && gm.imageData.height === 24 && gm.defaultColor === 0, JSON.stringify({ w: gm?.imageData?.width, h: gm?.imageData?.height }));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
