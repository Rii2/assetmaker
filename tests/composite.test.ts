// Run with: node --experimental-strip-types --no-warnings tests/composite.test.ts
import { existsSync, readFileSync } from 'node:fs';
import { readPsd, type Layer, type Psd } from 'ag-psd';
import { compositePsd, layerKey, listLayers, withFlatLayer } from '../src/export/psd-composite.ts';
import { createDocument } from '../src/psd-doc-worker.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { vectorize } from '../src/core/pipeline.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const near = (a: ArrayLike<number>, b: number[], tol = 2) => b.every((v, i) => Math.abs(a[i] - v) <= tol);

const N = 4;
const solid = (w: number, h: number, c: number[], left = 0, top = 0, extra: Partial<Layer> = {}): Layer => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(c.length === 3 ? [...c, 255] : c, i * 4);
  return { name: 'L', left, top, imageData: { data, width: w, height: h }, ...extra };
};
const doc = (children: Layer[]): Psd => ({ width: N, height: N, children });
const px = (psd: Psd, x = 1, y = 1, ov?: Parameters<typeof compositePsd>[1]) => {
  const r = compositePsd(psd, ov);
  const o = (y * N + x) * 4;
  return Array.from(r.image.data.subarray(o, o + 4));
};

// ---- blend modes (backdrop B, source S, opaque) ----
const B = [200, 100, 50], S = [100, 200, 150];
const f = (v: number) => v / 255;
const r8 = (v: number) => Math.round(v * 255);
const modes: Record<string, (b: number, s: number) => number> = {
  normal: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  'linear dodge': (b, s) => Math.min(1, b + s),
  'color burn': (b, s) => 1 - Math.min(1, (1 - b) / s),
  'color dodge': (b, s) => Math.min(1, b / (1 - s)),
};
for (const [mode, fn] of Object.entries(modes)) {
  const psd = doc([solid(N, N, B), solid(N, N, S, 0, 0, { blendMode: mode as Layer['blendMode'] })]);
  const exp = [0, 1, 2].map((c) => r8(fn(f(B[c]), f(S[c]))));
  const got = px(psd);
  check(`mode ${mode}`, near(got, [...exp, 255]), `got ${got} exp ${exp}`);
}
{
  const r = compositePsd(doc([solid(N, N, B), solid(N, N, S, 0, 0, { blendMode: 'hue', name: 'H' }), solid(N, N, S, 0, 0, { blendMode: 'hue', name: 'H2' })]));
  const w = r.warnings.filter((x) => x.includes('hue'));
  check('unsupported mode: normal + warning once', w.length === 1 && w[0].includes('描画モード hue は通常で近似'), JSON.stringify(r.warnings));
  check('unsupported mode drawn as normal', near(r.image.data.subarray(20, 24), [...S, 255]));
}

// ---- opacity / hidden / transparent background ----
check('opacity 0.5', near(px(doc([solid(N, N, B), solid(N, N, S, 0, 0, { opacity: 0.5 })])), [150, 150, 100, 255]));
check('hidden layer skipped', near(px(doc([solid(N, N, B), solid(N, N, S, 0, 0, { hidden: true })])), [...B, 255]));
check('empty canvas transparent', px(doc([solid(2, 2, B)]), 3, 3)[3] === 0);
check('opacity over transparent keeps colour, alpha 0.5', near(px(doc([solid(N, N, S, 0, 0, { opacity: 0.5 })])), [...S, 128]));
check('fillOpacity 0.5', near(px(doc([solid(N, N, B), solid(N, N, S, 0, 0, { fillOpacity: 0.5 })])), [150, 150, 100, 255]));

// ---- left/top ----
{
  const psd = doc([solid(N, N, B), solid(2, 2, S, 1, 2)]);
  check('left/top inside', near(px(psd, 1, 2), [...S, 255]) && near(px(psd, 2, 3), [...S, 255]));
  check('left/top outside', near(px(psd, 0, 2), [...B, 255]) && near(px(psd, 1, 1), [...B, 255]) && near(px(psd, 3, 3), [...B, 255]));
  const off = doc([solid(N, N, B), solid(3, 3, S, -2, -2)]); // はみ出し
  check('layer partly off canvas', near(px(off, 0, 0), [...S, 255]) && near(px(off, 1, 1), [...B, 255]));
}

// ---- groups ----
{
  const mkGroup = (extra: Partial<Layer>): Psd => doc([solid(N, N, B), { name: 'G', children: [solid(N, N, S, 0, 0, { blendMode: 'multiply' })], ...extra }]);
  const pass = mkGroup({ blendMode: 'pass through' });
  check('group pass through: child multiplies the backdrop', near(px(pass), [r8(f(B[0]) * f(S[0])), r8(f(B[1]) * f(S[1])), r8(f(B[2]) * f(S[2])), 255]));
  const normal = mkGroup({ blendMode: 'normal', opacity: 0.5 });
  // 孤立: 子の multiply は透明の上 → S のまま、グループを 0.5 で通常合成。
  check('group normal + opacity: isolated', near(px(normal), [150, 150, 100, 255]), String(px(normal)));
  const hid = mkGroup({ blendMode: 'pass through', hidden: true });
  check('hidden group skips children', near(px(hid), [...B, 255]));
  const ptOp = mkGroup({ blendMode: 'pass through', opacity: 0.5 });
  check('pass through + opacity < 1 is composited as a group', near(px(ptOp), [150, 150, 100, 255]));
}

// ---- レイヤーの無い PSD（背景だけ・統合した物）----
{
  // ag-psd で書くと空のレイヤーが 1 枚付くので、本物の「背景だけ」の PSD（レイヤーの節の長さ 0・無圧縮）を手で組む
  const flat = new Uint8Array(26 + 4 * 3 + 2 + N * N * 3);
  const fv = new DataView(flat.buffer);
  flat.set([0x38, 0x42, 0x50, 0x53, 0, 1]); // 8BPS・版 1
  fv.setUint16(12, 3); fv.setUint32(14, N); fv.setUint32(18, N); fv.setUint16(22, 8); fv.setUint16(24, 3); // 3 チャンネル・高さ・幅・8bit・RGB
  [200, 40, 30].forEach((v, c) => flat.fill(v, 40 + c * N * N, 40 + (c + 1) * N * N));
  const back = readPsd(flat, { useImageData: true, skipThumbnail: true });
  check('flat: ag-psd は children なし・合成画像ありで返す（この前提で背景を作る）', !back.children?.length && !!back.imageData && back.imageData.width === N);
  check('flat: 1 枚の背景として合成に出る', near(px(withFlatLayer(back)), [200, 40, 30, 255]), `${px(withFlatLayer(back))}`);
  const d = createDocument(flat, { render: renderSharp });
  const o = d.open();
  check('flat: 06 では「背景」1 枚になる', o.layers.length === 1 && o.layers[0].name === '背景' && near(o.composite.data.subarray(0, 4), [200, 40, 30, 255]));
  check('flat: 背景を消したら空（合成画像が代わりに出ない）', d.set([{ key: '0', deleted: true }]).composite.data.every((v) => v === 0));
  const keep = doc([solid(N, N, B)]);
  check('flat: レイヤーがあればそのまま', withFlatLayer({ ...keep, imageData: solid(N, N, S).imageData }).children === keep.children);
}

// ---- clipping ----
{
  const base = solid(2, 2, [255, 0, 0], 0, 0); // 左上 2x2 だけ
  const clipped = solid(N, N, [0, 0, 255], 0, 0, { clipping: true });
  const psd = doc([solid(N, N, [255, 255, 255]), base, clipped]);
  check('clipping: inside base', near(px(psd, 1, 1), [0, 0, 255, 255]));
  check('clipping: outside base untouched', near(px(psd, 3, 3), [255, 255, 255, 255]));
  const hidBase = doc([solid(N, N, [255, 255, 255]), { ...base, hidden: true }, clipped]);
  // 土台の不透明度・描画モードは、クリッピングした層にも掛かる（Photoshop の「クリップされたレイヤーをまとめて描画」）
  const half = doc([solid(N, N, [255, 255, 255]), { ...base, opacity: 0.5 }, clipped]);
  check('clipping: 土台 50% なら上の層も 50%', near(px(half, 1, 1), [127, 127, 255, 255]) && near(px(half, 3, 3), [255, 255, 255, 255]), `${px(half, 1, 1)}`);
  const fill = doc([solid(N, N, [255, 255, 255]), { ...base, fillOpacity: 0.5 }, clipped, solid(1, 1, [0, 255, 0], 0, 0)]);
  check('clipping: 塗りの不透明度も同じ・後ろに続く層は普通に載る', near(px(fill, 1, 1), [127, 127, 255, 255]) && near(px(fill, 0, 0), [0, 255, 0, 255]), `${px(fill, 1, 1)}`);
  const mul = doc([solid(N, N, [128, 128, 128]), solid(N, N, [10, 20, 30], 0, 0, { blendMode: 'multiply' }), solid(N, N, [255, 255, 255], 0, 0, { clipping: true })]);
  check('clipping: 乗算の土台に白をクリップ → 下の絵のまま', near(px(mul), [128, 128, 128, 255]), `${px(mul)}`);
  const soft = doc([solid(2, 2, [255, 0, 0, 100], 0, 0, { opacity: 0.5 }), clipped]);
  check('clipping: 半透明の土台の形（α）は濃くならない', near(px(soft, 1, 1), [0, 0, 255, 50]) && px(soft, 3, 3)[3] === 0, `${px(soft, 1, 1)}`);
  check('clipping: hidden base hides clipped layer', near(px(hidBase, 1, 1), [255, 255, 255, 255]));
  const hidBase2 = px(psd, 1, 1, new Map([['1', { hidden: true }]]));
  check('clipping: override hides base -> clipped gone', near(hidBase2, [255, 255, 255, 255]));
}

// ---- mask ----
{
  // 4x4 のマスク、上半分 白・下半分 黒（R チャンネルが値）。
  const md = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) md.set(y < 2 ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * N + x) * 4);
  const masked = solid(N, N, S, 0, 0, { mask: { left: 0, top: 0, right: N, bottom: N, defaultColor: 0, imageData: { data: md, width: N, height: N } } });
  const psd = doc([solid(N, N, B), masked]);
  check('mask: white part shows', near(px(psd, 1, 0), [...S, 255]));
  check('mask: black part hides', near(px(psd, 1, 3), [...B, 255]));
  const small = solid(N, N, S, 0, 0, { mask: { left: 0, top: 0, right: 2, bottom: 2, defaultColor: 0, imageData: { data: md.subarray(0, 16), width: 2, height: 2 } } });
  check('mask: outside mask uses defaultColor (0 = hidden)', near(px(doc([solid(N, N, B), small]), 3, 3), [...B, 255]) && near(px(doc([solid(N, N, B), small]), 1, 1), [...S, 255]));
  const dis = solid(N, N, S, 0, 0, { mask: { left: 0, top: 0, right: N, bottom: N, defaultColor: 0, disabled: true, imageData: { data: md, width: N, height: N } } });
  check('mask: disabled is ignored', near(px(doc([solid(N, N, B), dis]), 1, 3), [...S, 255]));
}

// ---- adjustment ----
{
  const adj: Layer = { name: '補正', adjustment: { type: 'brightness/contrast' } as never };
  const r = compositePsd(doc([solid(N, N, B), adj]));
  check('adjustment layer: warning, not composited', r.warnings.some((w) => w.includes('補正') && w.includes('調整レイヤー')) && near(r.image.data.subarray(0, 4), [...B, 255]));
}

// ---- overrides ----
{
  const psd = doc([solid(N, N, B, 0, 0, { name: 'bg' }), solid(N, N, S, 0, 0, { name: 'top' })]);
  check('overrides: none', near(px(psd), [...S, 255]));
  check('overrides: hidden', near(px(psd, 1, 1, new Map([['1', { hidden: true }]])), [...B, 255]));
  check('overrides: deleted', near(px(psd, 1, 1, new Map([['1', { deleted: true }]])), [...B, 255]));
  check('overrides: opacity', near(px(psd, 1, 1, new Map([['1', { opacity: 0.5 }]])), [150, 150, 100, 255]));
  check('overrides: hidden:false un-hides', near(px(doc([solid(N, N, B), solid(N, N, S, 0, 0, { hidden: true })]), 1, 1, new Map([['1', { hidden: false }]])), [...S, 255]));
  check('overrides: input psd untouched', psd.children![1].hidden === undefined && psd.children![1].opacity === undefined);
}

// ---- pixel overrides（加工後の画素 rev）----
{
  const psd = doc([solid(N, N, B, 0, 0, { name: 'bg' }), solid(2, 2, S, 0, 0, { name: 'top' })]);
  const red = new Uint8ClampedArray(2 * 2 * 4);
  for (let i = 0; i < 4; i++) red.set([255, 0, 0, 255], i * 4);
  const ov = new Map([['1', { data: red, width: 2, height: 2, left: 2, top: 2 }]]);
  const at = (x: number, y: number) => Array.from(compositePsd(psd, undefined, ov).image.data.subarray((y * N + x) * 4, (y * N + x) * 4 + 4));
  check('pixels override: 差し替えた画素と位置で描く', near(at(2, 2), [255, 0, 0, 255]) && near(at(3, 3), [255, 0, 0, 255]));
  check('pixels override: 元の位置には出ない（下の層が見える）', near(at(0, 0), [...B, 255]) && near(at(1, 1), [...B, 255]));
  check('pixels override: 入力の psd は変わらない', psd.children![1].left === 0 && psd.children![1].imageData!.data[0] === S[0]);
  const empty = doc([solid(N, N, B), { name: '空' }]);
  const r = compositePsd(empty, undefined, new Map([['1', { data: red, width: 2, height: 2, left: 0, top: 0 }]]));
  check('pixels override: 画素の無いレイヤーにも置ける', near(r.image.data.subarray(0, 4), [255, 0, 0, 255]) && r.warnings.length === 0);
  const hid = compositePsd(psd, new Map([['1', { hidden: true }]]), ov);
  check('pixels override: 非表示は効く', near(hid.image.data.subarray((2 * N + 2) * 4, (2 * N + 2) * 4 + 4), [...B, 255]));
}

// ---- listLayers / layerKey ----
{
  const psd = doc([
    solid(N, N, B, 0, 0, { name: 'a' }),
    { name: 'G', children: [solid(2, 2, S, 0, 0, { name: 'g0' }), solid(2, 2, S, 0, 0, { name: 'g1' })] },
    solid(N, N, S, 0, 0, { name: 'z' }),
  ]);
  const l = listLayers(psd);
  check('listLayers order: top first, group before its children', l.map((e) => e.layer.name).join(',') === 'z,G,g1,g0,a', l.map((e) => e.layer.name).join(','));
  check('listLayers keys', l.map((e) => e.key).join(' ') === '2 1 1/1 1/0 0', l.map((e) => e.key).join(' '));
  check('listLayers depth', l.map((e) => e.depth).join('') === '00110');
  check('layerKey', layerKey([0, 3, 1]) === '0/3/1' && layerKey([5]) === '5');
  check('keys stable (second call)', listLayers(psd).map((e) => e.key).join() === l.map((e) => e.key).join());
}

// ---- document (worker 本体の関数) ----
{
  const { writePsdUint8Array } = await import('ag-psd');
  const sq = (c: number[]): Layer => solid(40, 40, c);
  const src: Psd = {
    width: 40, height: 40,
    children: [
      { ...sq([255, 255, 255]), name: '背景' },
      { name: 'グループ', children: [{ ...sq([255, 0, 0]), name: '赤' }, { ...sq([0, 0, 255]), name: '青' }] },
      { ...sq([0, 255, 0]), name: '緑', opacity: 0.5 },
    ],
  };
  const bytes = writePsdUint8Array({ ...src, imageData: compositePsd(src).image }, { noBackground: true });
  const d = createDocument(bytes, { render: renderSharp, vectorize: (i, w, h, o) => vectorize(i, w, h, o) });
  const o = d.open();
  check('open: size and layer order', o.width === 40 && o.layers.map((l) => l.name).join(',') === '緑,グループ,青,赤,背景', o.layers.map((l) => l.name).join(','));
  check('open: group flag/depth', o.layers[1].isGroup && o.layers[1].depth === 0 && o.layers[2].depth === 1 && o.layers[2].thumb !== null && o.layers[1].thumb === null);
  check('open: thumb size <= 48', o.layers[2].thumb!.width <= 48);
  check('open: opacity read', Math.abs(o.layers[0].opacity - 0.5) < 0.01);
  const mid = (c: { composite: { data: Uint8ClampedArray; width: number } }) => Array.from(c.composite.data.subarray((20 * 40 + 20) * 4, (20 * 40 + 20) * 4 + 4));
  check('open: composite = 緑 0.5 over 青', near(mid(o), [0, 128, 128, 255], 3), String(mid(o)));
  const keyBlue = o.layers[2].key, keyGreen = o.layers[0].key;
  const s1 = d.set([{ key: keyGreen, hidden: true }]);
  check('set: hide 緑', near(mid(s1), [0, 0, 255, 255]), String(mid(s1)));
  const s2 = d.set([{ key: keyBlue, deleted: true }]);
  check('set: delete 青 (not in tree, undoable)', near(mid(s2), [255, 0, 0, 255]), String(mid(s2)));
  const s3 = d.state(o.layers.map((l) => ({ key: l.key, hidden: l.hidden, opacity: l.opacity, deleted: false })));
  check('state: restores original', near(mid(s3), [0, 128, 128, 255]), String(mid(s3)));
  d.set([{ key: keyBlue, deleted: true }, { key: keyGreen, hidden: true }, { key: o.layers[4].key, opacity: 0.5 }]);
  const saved = d.save();
  const back = readPsd(saved, { useImageData: true, skipThumbnail: true });
  const names = listLayers(back).map((e) => e.layer.name);
  check('save: deleted layer removed, others kept', names.join(',') === '緑,グループ,赤,背景', names.join(','));
  const green = listLayers(back).find((e) => e.layer.name === '緑')!.layer;
  const bg = listLayers(back).find((e) => e.layer.name === '背景')!.layer;
  check('save: hidden/opacity reflected', green.hidden === true && Math.abs((bg.opacity ?? 1) - 0.5) < 0.01);
  const bi = back.imageData!, mi = (20 * 40 + 20) * 4;
  check('save: composite updated', near(Array.from(bi.data.subarray(mi, mi + 4)), [255, 0, 0, 255], 2), String(Array.from(bi.data.subarray(mi, mi + 4))));
  const again = d.open();
  check('open after edits: base state unchanged, all layers still listed', again.layers.length === 5 && again.layers[0].hidden === false);
  d.state([]);
  const up = await d.upscale(2);
  const upPsd = readPsd(up.bytes, { useImageData: true, skipThumbnail: true });
  check('upscale: width doubled', upPsd.width === 80 && upPsd.height === 80 && up.scale === 2, `${upPsd.width}x${upPsd.height}`);
  check('upscale: reflects state (nothing deleted)', listLayers(upPsd).length === 5);
  d.set([{ key: keyBlue, deleted: true }]);
  const up2 = await d.upscale(2);
  check('upscale: reflects deleted layer', listLayers(readPsd(up2.bytes, { useImageData: true, skipThumbnail: true })).length === 4);
}

// ---- 実ファイル ----
const REAL = 'D:/AI/outputs/vectorize/Lea-layers.psd';
if (existsSync(REAL)) {
  const bytes = readFileSync(REAL);
  const d = createDocument(bytes);
  const o = d.open();
  const ref = readPsd(bytes, { useImageData: true, skipThumbnail: true });
  const a = o.composite.data, b = ref.imageData!.data;
  let sum = 0, max = 0, bad = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) {
    // 不透明部分の RGB と alpha を比較（alpha 0 の画素は色が意味を持たない）
    const da = Math.abs(a[i + 3] - b[i + 3]);
    let dm = da;
    if (a[i + 3] > 0 && b[i + 3] > 0) dm = Math.max(da, Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    sum += dm; n++;
    if (dm > max) max = dm;
    if (dm > 16) bad++;
  }
  const mean = sum / n;
  console.log(`INFO  Lea-layers: ${o.width}x${o.height}, layers=${o.layers.map((l) => l.name).join(' | ')}`);
  console.log(`INFO  mean abs diff=${mean.toFixed(3)} max=${max} pixels>16: ${bad} (${((bad / n) * 100).toFixed(3)}%) warnings=${JSON.stringify(o.warnings)}`);
  // 許容: 8bit の丸め・Photoshop の内部精度差を見て平均 1.0 以下、16 超の画素は 2% 未満。差は輪郭の半透明画素に集中する（PSD 側の合成は色別レイヤーの積み重ねでなく、gapFiller 付きの一括描画のため。a=255 のまま色が 10〜20 違う）。
  check('Lea-layers: composite ≈ PSD composite', mean <= 1.0 && bad / n < 0.02, `mean ${mean.toFixed(3)} bad ${((bad / n) * 100).toFixed(3)}%`);
} else console.log('SKIP  Lea-layers.psd not found');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
