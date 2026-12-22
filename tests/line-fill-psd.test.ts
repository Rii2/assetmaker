// Run with: node --experimental-strip-types --no-warnings tests/line-fill-psd.test.ts
// 下塗りの PSD を ag-psd で読み直し、レイヤーの並び・画素・重ねた絵を確かめる。
import { readPsd } from 'ag-psd';
import type { RGBAImage } from '../src/core/types.ts';
import { readLines } from '../src/flat/line.ts';
import { fill, firstPlan, recolor, rename, rows } from '../src/flat/model.ts';
import { flatPicture, flatPsd, layLine } from '../src/flat/psd.ts';
import { segment } from '../src/flat/segment.ts';
import { FLAT_DEFAULT } from '../src/flat/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (ok) passes++; else failures++; }

const W = 240; const H = 160; const img: RGBAImage = { data: new Uint8ClampedArray(W * H * 4).fill(255), width: W, height: H };
const dark = (x0: number, y0: number, x1: number, y1: number, v = 0): void => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data.set([v, v, v, 255], (y * W + x) * 4); };
dark(39, 30, 200, 31, 128); for (const y of [31, 130]) dark(40, y, 200, y + 3); for (const x of [40, 90, 140, 197]) dark(x, 31, x + 3, 133); dark(90, 80, 93, 86, 255); // まん中の線に 6 画素のすき間
const sheet = readLines(img); const seg = segment(sheet, FLAT_DEFAULT); const face = (x: number, y: number): number => seg.labels[y * W + x];
let plan = firstPlan(seg.regions); check('4 つの面（左・中・右・背景）', seg.regions.length === 4, String(seg.regions.length));
const ear = plan.of[face(60, 60) - 1]; plan = fill(plan, [face(170, 60)], ear); plan = rename(recolor(plan, ear, { r: 250, g: 120, b: 30 }), ear, '耳');
for (const paper of [false, true]) {
  const list = rows(plan, seg.regions); const psd = readPsd(flatPsd({ width: W, height: H, line: sheet.line, labels: seg.labels, regions: seg.regions, plan, rows: list, paper }), { useImageData: true });
  const names = psd.children!.map((l) => l.name).join(); check(`レイヤーの並び（紙 ${paper}）`, names === (paper ? '紙,下塗り,線画' : '下塗り,線画') && psd.width === W && psd.height === H, names);
  const g = psd.children!.find((l) => l.name === '下塗り')!; check('色 1 つが 1 枚・名前が付く', g.children!.length === 2 && g.children![1].name === '耳' && /^面 1 #[0-9a-f]{6}$/.test(g.children![0].name!), g.children!.map((l) => l.name).join());
  const line = psd.children!.at(-1)!.imageData!; const lx = psd.children!.at(-1)!.left ?? 0; const ly = psd.children!.at(-1)!.top ?? 0; let diff = 0;
  for (let y = 0; y < line.height; y++) for (let x = 0; x < line.width; x++) for (let k = 0; k < 4; k++) { const p = ((y + ly) * W + x + lx) * 4; if (sheet.line.data[p + 3] && line.data[(y * line.width + x) * 4 + k] !== sheet.line.data[p + k]) diff++; }
  check('線画の画素はそのまま', diff === 0, `${diff}`);
  const e = g.children![1]; const d = e.imageData!; let bad = 0; let n = 0;
  for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) { const p = (y * d.width + x) * 4; const l = face(x + e.left!, y + e.top!); const on = plan.of[l - 1] === ear; if (on) n++; if ((d.data[p + 3] === 255) !== on || (on && (d.data[p] !== 250 || d.data[p + 1] !== 120 || d.data[p + 2] !== 30))) bad++; }
  check('離れた 2 つの面が、同じレイヤーに同じ色で入る', bad === 0 && n > 5000, `${bad} / ${n}`);
  const want = layLine(flatPicture(seg.labels, W, H, plan), sheet.line); const c = psd.imageData!; let far = 0;
  for (let i = 0; i < W * H * 4; i += 4) { const a = want.data[i + 3] / 255; for (let k = 0; k < 3; k++) { const v = paper ? want.data[i + k] * a + 255 * (1 - a) : want.data[i + k]; if ((paper || a > 0) && Math.abs(c.data[i + k] - v) > 2) far++; } if (Math.abs(c.data[i + 3] - (paper ? 255 : want.data[i + 3])) > 1) far++; }
  check('重ねた絵 = 線 + 色', far === 0, `${far}`);
}
console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
