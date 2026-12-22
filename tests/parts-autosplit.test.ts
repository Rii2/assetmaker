// Run with: node --experimental-strip-types --no-warnings tests/parts-autosplit.test.ts
// See-through の PSD（本物の形で書き出した物）→ 08 パーツの worker → 書き出し・10 アニメ。画素の細かい検査は tests/see-through.test.ts。
import { readPsd, writePsdUint8Array } from 'ag-psd';
import type { RGBAImage } from '../src/core/types.ts';
import { createPartsHandler } from '../src/parts/handler.ts';
import type { PartsReply, PartsRequest } from '../src/parts/types.ts';
import { buildCharacter } from '../src/rig/assign.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import type { RigSource } from '../src/rig/types.ts';
import { compose, diff, seeThroughFigure } from './see-through-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
/** 本家と同じ形: 正方形のキャンバス・奥から順・レイヤー名 = 種類。 */
function psdOf(s: RigSource): Uint8Array {
  return writePsdUint8Array({
    width: s.width, height: s.height,
    children: [...s.layers].reverse().map((l) => ({ name: l.name, left: l.x, top: l.y, imageData: { data: l.image.data, width: l.image.width, height: l.image.height } })),
  }, { noBackground: true });
}
const h = createPartsHandler({ encodePng: async (img) => new Uint8Array([img.width & 255, img.height & 255]) });
let seq = 0;
type Req = PartsRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
async function ask(req: Req): Promise<PartsReply> {
  let last: PartsReply | null = null;
  await h.handle({ ...req, id: ++seq } as PartsRequest, (r) => { if (r.type !== 'progress') last = r; });
  return last!;
}
const buf = (u: Uint8Array | Uint8ClampedArray): ArrayBuffer => u.slice().buffer as ArrayBuffer;

const { template: t, original, source } = seeThroughFigure('beast-front', 1);
const psd = psdOf(source);
{
  const s = sourceFromPsd(psd, 'x');
  check('書いた PSD を読み戻せる', s.layers.length === source.layers.length && s.layers[0].name === source.layers[0].name);
  const { character: c, notes } = buildCharacter(s, t, { splitLimbs: true, fillHidden: false, joints: 'fit' });
  check('10 アニメで開くと、全部の骨に付く', c.loose.length === 0 && ['armUpperL', 'armLowerL', 'legUpperR', 'legLowerR', 'eyeL', 'animalEarL', 'tail'].every((k) => c.slots[k]?.variants.length), notes.join('・'));
}
await ask({ type: 'open', image: { data: buf(original.data), width: original.width, height: original.height } });
await ask({ type: 'add-part', name: '前からある', kind: 'custom' });
const r = await ask({ type: 'autosplit', psd: buf(psd) });
if (r.type !== 'state') throw new Error(JSON.stringify(r));
const names = r.state.parts.map((p) => p.name);
check('全部置き換わって、隠れた所を持つパーツになる', !names.includes('前からある') && names.includes('腕（左）') && names.includes('動物の耳（右）') && r.state.parts.every((p) => p.full === true), names.join('・'));
check('被写体の残りが無い', r.state.rest < 0.002, String(r.state.rest));
check('一言', /^\d+ 個のパーツに分けました/.test(r.state.note ?? ''), r.state.note);
{
  const cuts: { image: RGBAImage; x: number; y: number }[] = [];
  let bigger = 0;
  for (const p of r.state.parts) {
    const a = await ask({ type: 'cut', partId: p.id, trim: true, exclusive: false });
    const b = await ask({ type: 'cut', partId: p.id, trim: true, exclusive: true });
    if (a.type !== 'cut' || b.type !== 'cut') throw new Error('cut');
    const n = (x: ArrayBuffer): number => { const d = new Uint8Array(x); let c = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) c++; return c; };
    if (n(a.image.data) > n(b.image.data) + 50) bigger++;
    cuts.push({ image: { data: new Uint8ClampedArray(a.image.data), width: a.image.width, height: a.image.height }, x: a.x, y: a.y });
  }
  check('重ねると元の絵と同じ', diff(compose(original.width, original.height, cuts), original).max <= 6, JSON.stringify(diff(compose(original.width, original.height, cuts), original)));
  check('隠れていた所の絵を持つパーツがある', bigger >= 3, `${bigger} 個`);
}
{
  const ex = await ask({ type: 'export', name: 'x.png', options: { png: true, svg: false, psd: true, json: true, csv: false, trim: true, exclusive: false, onlyVisible: false } });
  if (ex.type !== 'export') throw new Error(JSON.stringify(ex));
  const p = readPsd(new Uint8Array(ex.files.find((f) => f.name.endsWith('.psd'))!.data), { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
  const top = [...p.children!].reverse().filter((l) => !l.hidden).map((l) => ({ image: { data: new Uint8ClampedArray(l.imageData!.data), width: l.imageData!.width, height: l.imageData!.height }, x: l.left!, y: l.top! }));
  check('書き出した PSD も、重ねると元の絵', top.length === names.length && diff(compose(original.width, original.height, top), original).max <= 6);
  const face = ex.manifest.parts.find((q) => q.name === '顔')!, png = ex.files.find((f) => f.name === face.files.png)!;
  check('位置情報の大きさは、書き出した絵と同じ', String([...new Uint8Array(png.data)]) === String([face.bbox.width & 255, face.bbox.height & 255]));
}
{
  const u = await ask({ type: 'undo' });
  check('1 手で元に戻せる', u.type === 'state' && u.state.parts.length === 1 && u.state.parts[0].name === '前からある');
  const bad = await ask({ type: 'autosplit', psd: new Uint8Array([1, 2, 3]).buffer });
  check('壊れた PSD は、パーツを変えずに断る', bad.type === 'error');
}
console.log(`\n${passes} 件成功・${failures} 件失敗`);
if (failures) process.exit(1);
