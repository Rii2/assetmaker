// Edge-dot regression: dark / mid / light colours lying on one RGB line.
// A soft dark→mid edge must not sprout light-colour dots (unmix must prefer the near explanation).
import { quantize, TRANSPARENT } from '../src/core/quantize.ts';
import type { RGBAImage } from '../src/core/types.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

const DARK = [0x15, 0x11, 0x14], MID = [0x40, 0x24, 0x39], LIGHT = [0x64, 0x38, 0x53];
const BUMP = [30, 35, -10], SW = 8;
const W = 240, H = 140;
const lightBox = (x: number, y: number) => x >= 170 && x < 230 && y >= 20 && y < 120;
// A light stripe a few pixels beside the edge: the edge pixels can "see" it as a surrounding colour.
const lightStripe = (x: number, y: number) => y >= 10 && y < 130 && x >= 80 + 8 * Math.sin(y / 9) + 7 && x < 80 + 8 * Math.sin(y / 9) + 7 + SW;

function build(): RGBAImage {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // wavy boundary at x ≈ 80 + 8 sin(y/9), ~5 px wide linear ramp dark → mid
    const edge = 80 + 8 * Math.sin(y / 9);
    const a = Math.min(1, Math.max(0, (x - (edge - 2.5)) / 5));
    // edge pixels run slightly pinker than the straight dark→mid blend (resampling / JPEG-ish noise)
    const bump = Math.sin(Math.PI * a);
    let c = DARK.map((d, i) => d + (MID[i] - d) * a + BUMP[i] * bump);
    if (lightBox(x, y) || lightStripe(x, y)) c = LIGHT;
    const o = (y * W + x) * 4;
    data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
  }
  return { data, width: W, height: H };
}

const q = quantize(build(), 0, 1);
const near = (c: number, ref: number[]) => ref.every((v, i) => Math.abs(q.rgb[c * 3 + i] - v) <= 12);
let lightIdx = -1;
for (let c = 0; c < q.count; c++) if (near(c, LIGHT)) lightIdx = c;
check('light colour present in palette', lightIdx >= 0);
let stray = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < 150; x++) {
  if (lightStripe(x, y)) continue;
  const c = q.index[y * W + x];
  if (c !== TRANSPARENT && c === lightIdx) stray++;
}
check('no light-colour pixels on the dark/mid edge', stray === 0, `${stray} stray px`);
let box = 0;
for (let y = 20; y < 120; y++) for (let x = 172; x < 228; x++) if (q.index[y * W + x] === lightIdx) box++;
check('light box itself is kept', box > 0.95 * 56 * 100, `${box} px`);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
