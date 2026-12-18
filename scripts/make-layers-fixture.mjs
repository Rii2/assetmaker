// 画面の確認に使う「絵らしい」レイヤー入り PSD を作る（Phase 2・レイヤー別加工の目視確認用）。
//
//   node --experimental-strip-types --no-warnings scripts/make-layers-fixture.mjs [--out tests/fixtures/layers/painted.psd] [--png 合成の確認用.png]
//
// 素材は tests/fixtures/restore の full-t.png（透明背景のキャラ絵）と full-w.png（白地のキャラ絵）。乱数は固定（毎回同じバイト列）。
// 640×640。下 → 上:
//   背景（グラデーション）
//   グループ「キャラ」: 塗り（キャラ・透明つき）/ 光（クリッピング・スクリーン）/ 影（乗算）
//   白地つき（背景除去の確認用・白い四角の中にキャラ）
//   ノイズ（JPEG 風）（強く圧縮した劣化つき・ノイズ除去 / AI でくっきりの確認用）
//   半透明 60%（不透明度 0.6）
//   非表示（hidden）
//   空（画素なし）
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { writePsdUint8Array } from 'ag-psd';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const outPath = arg('--out', join(root, 'tests/fixtures/layers/painted.psd'));
const pngPath = arg('--png', '');

// canvas 無しの ImageData 風実装を入れる（export/psd.ts を import するだけで入る）と、合成の関数も借りる。
await import('../src/export/psd.ts');
const { compositePsd } = await import('../src/export/psd-composite.ts');

const W = 640, H = 640;

// ---- 部品 ------------------------------------------------------------------------------------
let seed = 20261218;
const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const raw = async (file, size) => {
  let s = sharp(readFileSync(join(root, 'tests/fixtures/restore', file))).ensureAlpha();
  if (size) s = s.resize(size, size, { kernel: 'lanczos3' });
  const { data, info } = await s.raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
};
const blank = (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });

/** 画素を持つレイヤー（位置つき）。 */
const layer = (name, img, left, top, extra = {}) => ({ name, left, top, imageData: { data: img.data, width: img.width, height: img.height }, ...extra });

// ---- 背景: 空色 → 夕焼けのグラデーション + 斜めのやわらかい光 ----------------------------------------
const bg = blank(W, H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const t = y / (H - 1);
  const d = (x + y) / (W + H);
  const o = (y * W + x) * 4;
  bg.data[o] = lerp(150, 247, t) + 18 * Math.sin(d * 5);
  bg.data[o + 1] = lerp(196, 214, t) + 10 * Math.sin(d * 5);
  bg.data[o + 2] = lerp(232, 188, t);
  bg.data[o + 3] = 255;
}

// ---- キャラ（塗り）---------------------------------------------------------------------------------
const CH = 400, CL = 200, CT = 224;
const charT = await raw('full-t.png', CH);
const fill = charT; // 透明つき

// 光: キャラの上にクリッピング（スクリーン）。左上から暖かい光。
const light = blank(CH, CH);
for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
  const o = (y * CH + x) * 4;
  const d = Math.hypot(x - CH * 0.3, y - CH * 0.22) / (CH * 0.62);
  const a = Math.pow(Math.max(0, 1 - d), 1.6) * 0.8;
  light.data[o] = 255; light.data[o + 1] = 226; light.data[o + 2] = 160; light.data[o + 3] = Math.round(a * 255);
}

// 影: 乗算。キャラの形で、下と右ほど濃い青紫。キャラの外にも少し落ちる（ぼかした輪郭の影）。
const shadow = blank(CH, CH);
for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
  const o = (y * CH + x) * 4;
  const a = charT.data[o + 3] / 255;
  const s = smooth(0.35, 1.0, (y / CH) * 0.7 + (x / CH) * 0.5);
  shadow.data[o] = 120; shadow.data[o + 1] = 100; shadow.data[o + 2] = 175;
  shadow.data[o + 3] = Math.round(a * s * 0.85 * 255);
}

// ---- 白地つき（背景除去の確認用）: full-w を白い四角ごと。縁に JPEG 風の薄い汚れ。-----------------------
const SW = 210;
const white = await raw('full-w.png', SW);
for (let i = 0; i < white.data.length; i += 4) {
  white.data[i + 3] = 255;
  if (white.data[i] > 240 && white.data[i + 1] > 240 && white.data[i + 2] > 240) {
    const n = Math.round(gauss() * 1.2); // 白に近い所はごくわずかにざらつく
    white.data[i] = clamp8(255 + n); white.data[i + 1] = clamp8(255 + n); white.data[i + 2] = clamp8(255 + n);
  }
}

// ---- ノイズ（JPEG 風）: 小さく縮めて強く JPEG にし、ブロックノイズとガウスノイズを足す。透明の縁は残す。-------
const JW = 190;
const jsrc = await raw('full-t.png', JW);
const flatJ = await sharp(Buffer.from(jsrc.data.buffer), { raw: { width: JW, height: JW, channels: 4 } })
  .flatten({ background: { r: 128, g: 128, b: 128 } })
  .jpeg({ quality: 12, chromaSubsampling: '4:2:0' })
  .toBuffer();
const jdec = await sharp(flatJ).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const jpegLike = blank(JW, JW);
for (let i = 0; i < jpegLike.data.length; i += 4) {
  const a = jsrc.data[i + 3];
  const n = gauss() * 4;
  jpegLike.data[i] = clamp8(jdec.data[i] + n);
  jpegLike.data[i + 1] = clamp8(jdec.data[i + 1] + n);
  jpegLike.data[i + 2] = clamp8(jdec.data[i + 2] + n);
  jpegLike.data[i + 3] = a;
}

// ---- 半透明 60%: 藍色のやわらかい円（不透明度はレイヤー側で 0.6）----------------------------------------
const OR = 96;
const orb = blank(OR * 2, OR * 2);
for (let y = 0; y < OR * 2; y++) for (let x = 0; x < OR * 2; x++) {
  const d = Math.hypot(x - OR + 0.5, y - OR + 0.5);
  const o = (y * OR * 2 + x) * 4;
  const t = d / OR;
  orb.data[o] = lerp(70, 160, t); orb.data[o + 1] = lerp(110, 190, t); orb.data[o + 2] = lerp(230, 255, t);
  orb.data[o + 3] = Math.round(255 * Math.min(1, Math.max(0, (OR - d) / 1.5)));
}

// ---- 非表示: 橙の星（hidden）------------------------------------------------------------------------
const SR = 56;
const star = blank(SR * 2, SR * 2);
for (let y = 0; y < SR * 2; y++) for (let x = 0; x < SR * 2; x++) {
  const dx = x - SR + 0.5, dy = y - SR + 0.5;
  const ang = Math.atan2(dy, dx);
  const r = SR * (0.55 + 0.45 * Math.pow(Math.abs(Math.cos(ang * 2.5)), 1.5));
  const o = (y * SR * 2 + x) * 4;
  star.data[o] = 255; star.data[o + 1] = 150; star.data[o + 2] = 40;
  star.data[o + 3] = Math.round(255 * Math.min(1, Math.max(0, (r - Math.hypot(dx, dy)) / 1.5)));
}

// ---- PSD の組み立て（ag-psd の children は 下 → 上）-----------------------------------------------------
const children = [
  layer('背景', bg, 0, 0),
  {
    name: 'キャラ', opened: true, children: [
      layer('塗り', fill, CL, CT),
      layer('光', light, CL, CT, { clipping: true, blendMode: 'screen' }),
      layer('影', shadow, CL, CT, { blendMode: 'multiply', opacity: 0.8 }),
    ],
  },
  layer('白地つき', white, 16, 24),
  layer('ノイズ（JPEG 風）', jpegLike, 430, 24),
  layer('半透明 60%', orb, 24, 440, { opacity: 0.6 }),
  layer('非表示', star, 300, 40, { hidden: true }),
  { name: '空' },
];
const psd = { width: W, height: H, children };
const merged = compositePsd(psd).image;
psd.imageData = { data: merged.data, width: W, height: H };
const bytes = writePsdUint8Array(psd, { noBackground: true });
writeFileSync(outPath, bytes);
console.log(`${outPath}  ${(statSync(outPath).size / 1024).toFixed(0)} KB  ${W}x${H}  layers=${children.length}`);

if (pngPath) {
  await sharp(Buffer.from(merged.data.buffer), { raw: { width: W, height: H, channels: 4 } }).png().toFile(pngPath);
  console.log(`合成を書きました: ${pngPath}`);
}
