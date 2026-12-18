// Phase 3（色の管理）の試験。node --experimental-strip-types --no-warnings tests/color.test.ts
// GOLDEN=print で「既定の呼び方の出力」の SHA-256 の表を出す（変更前の実装で一度だけ取り、定数に固定した）。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import { vectorize } from '../src/core/pipeline.ts';
import { quantize } from '../src/core/quantize.ts';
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
    0: ['ae1754a0b5c43589', '3867df5881f2feb4'],
    8: ['e308af738fba4571', 'ee1f375da93cbdab'],
    24: ['9a302c71aa3d6b42', '73cdbed9f9f594d4'],
    64: ['3afa2dcd9a7086c4', '7506ee4ba49ff3a4'],
  },
  'lea': {
    0: ['6d823c745d206d22', 'f934c15a9aee7c9b'],
    8: ['b70d92bd917c83b9', 'bdfefde68f2b9c19'],
    24: ['717e5af2579d92cc', 'eef700f0e8613195'],
    64: ['08027c76c91b93f9', '6fcb6fe5725b8829'],
  },
  'full-t': {
    0: ['38f455f2f8e646e8', '8268b4a6abf1035f'],
    8: ['38dfdf969cd90018', '49ca89cb9144c33d'],
    24: ['4061714a6c37eba7', '05ee067442d4b945'],
    64: ['aab90ecfb1d30a07', '1a7bfd2248d383a3'],
  },
  'full-w': {
    0: ['1f88933ce4d34ebf', '779a0672c6b37b6a'],
    8: ['5587695682fb6589', 'b3990f3e009fda33'],
    24: ['4e9abec72a29d33d', 'bbc82c1136993fd9'],
    64: ['38bc865774eaefca', '6aefde9fda7a53a1'],
  },
  'crop-192': {
    0: ['06c3ba24d890ddb8', 'f1cd69b172b203a5'],
    8: ['adad60a049327303', '3ae98f3b6af1c10b'],
    24: ['e2d8e6a514f043ac', 'dd9cea32bdc12c70'],
    64: ['9d2ea0c58a56e9eb', 'f32a15f879dc0919'],
  },
};

const scenes: [string, () => Promise<RGBAImage | null>][] = [
  ['synth', async () => synthScene()],
  ['lea', async () => loadLea()],
  ['full-t', async () => loadPng(fx('full-t.png').pathname.slice(1))],
  ['full-w', async () => loadPng(fx('full-w.png').pathname.slice(1))],
  ['crop-192', async () => loadPng(fx('crop-192.png').pathname.slice(1))],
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
  'synth': { auto24: 'b76f7ae282b8b60d', cutouts16: '055056c07857d9e9', lineart16: 'c1f2da547aa5cd62', nobg8: '03bcdcf1d39eeb0a' },
  'crop-192': { auto24: '375f6d0b473cea69', cutouts16: '1cf7ea74d720485a', lineart16: '620d68f9fb426a59', nobg8: 'b9b1d70759e86887' },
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

// 目視用の道具（scratchpad の script）が synthScene などを import できるよう、直接実行のときだけ試験を走らせる。
const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('tests/color.test.ts');
if (isMain) {
  await golden();
  await goldenVariants();

  if (failures > 0) { console.log(`\n${failures} 件失敗`); process.exit(1); }
  console.log('\nすべて通りました');
}
