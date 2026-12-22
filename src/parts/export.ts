// パーツの書き出し（Phase 6・契約 §3.6）。DOM なし・Node と worker で動く。ZIP にするのは呼ぶ側（src/util/zip.ts の zipStore）。
import { initializeCanvas, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { cutLayer } from './layer-cut.ts';
import { combine, isEmptyMask, maskArea } from './mask.ts';
import {
  PART_KIND_META, PartsError,
  type Part, type PartMask, type PartsExportDeps, type PartsExportOptions, type PartsManifest, type PartsState,
} from './types.ts';

// ag-psd は読み書きで canvas を使う。Node・worker には無いので、imageData だけで足りるように素の配列を渡す（src/export/psd.ts と同じ）。
initializeCanvas(
  () => { throw new Error('canvas is not available (parts export works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

// ------------------------------------------------------------------------------------------
// 名前

const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

/** ファイル名に使えない字を '_' にする。前後の空白とドットは除く。 */
export function safeFileName(name: string): string {
  return name.replace(BAD_CHARS, '_').trim().replace(/^\.+|[. ]+$/g, '');
}

/**
 * '01_hair'。number は番号（奥から 1, 2, …）。名前が種類の title と同じなら slug、違えば名前（使えない字は '_'）。
 * used にある名前（大文字小文字は同じとみなす）と重なれば '_2'・'_3'。決めた名前は used に入れる。
 */
export function partFileBase(number: number, part: Part, used: Set<string>): string {
  const meta = PART_KIND_META[part.kind] ?? PART_KIND_META.custom;
  const label = part.name === meta.title ? meta.slug : safeFileName(part.name) || meta.slug;
  const head = `${String(Math.max(0, Math.trunc(number))).padStart(2, '0')}_${label}`;
  const lower = new Set(Array.from(used, (u) => u.toLowerCase()));
  let base = head;
  for (let n = 2; lower.has(base.toLowerCase()); n++) base = `${head}_${n}`;
  used.add(base);
  return base;
}

// ------------------------------------------------------------------------------------------
// 切り出し

/** アルファ = min(絵のアルファ, マスク)。隠れた所の絵を持つパーツ（layer）は、exclude が無ければ（重なりを抜かなければ）その絵も入れる。exclude（手前のパーツ）の分は抜く。アルファ 0 の画素の RGB は 0。 */
export function cutPart(img: RGBAImage, part: Part, o: { trim: boolean; exclude?: PartMask[] }): { image: RGBAImage; x: number; y: number } {
  const { width: W, height: H, data: src } = img;
  const empty = { image: { data: new Uint8ClampedArray(0), width: 0, height: 0 }, x: 0, y: 0 };
  if (part.layer && !o.exclude) {
    const full = cutLayer(img, part)!;
    return o.trim ? full : { image: placeOnCanvas(full, W, H), x: 0, y: 0 };
  }
  const m = part.mask;
  if (isEmptyMask(m) || W <= 0 || H <= 0) {
    if (o.trim) return empty;
    return { image: { data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, x: 0, y: 0 };
  }
  const rx0 = Math.max(0, m.x), ry0 = Math.max(0, m.y);
  const rx1 = Math.min(W, m.x + m.width), ry1 = Math.min(H, m.y + m.height);
  const rw = rx1 - rx0, rh = ry1 - ry0;
  if (rw <= 0 || rh <= 0) {
    if (o.trim) return empty;
    return { image: { data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, x: 0, y: 0 };
  }
  const ex = (o.exclude ?? []).filter((e) => !isEmptyMask(e));
  const a = new Uint8Array(rw * rh);
  let bx0 = rw, by0 = rh, bx1 = -1, by1 = -1;
  for (let y = 0; y < rh; y++) {
    const gy = ry0 + y;
    for (let x = 0; x < rw; x++) {
      const gx = rx0 + x;
      let v = m.data[(gy - m.y) * m.width + (gx - m.x)];
      if (v === 0) continue;
      for (const e of ex) {
        const ex0 = gx - e.x, ey0 = gy - e.y;
        if (ex0 < 0 || ey0 < 0 || ex0 >= e.width || ey0 >= e.height) continue;
        const inv = 255 - e.data[ey0 * e.width + ex0];
        if (inv < v) v = inv;
      }
      const sa = src[(gy * W + gx) * 4 + 3];
      if (sa < v) v = sa;
      if (v === 0) continue;
      a[y * rw + x] = v;
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
    }
  }
  if (bx1 < 0) {
    if (o.trim) return empty;
    return { image: { data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, x: 0, y: 0 };
  }
  const put = (out: Uint8ClampedArray, ow: number, ox: number, oy: number) => {
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) {
        const v = a[y * rw + x];
        if (v === 0) continue;
        const s = ((ry0 + y) * W + rx0 + x) * 4;
        const d = ((oy + y - by0) * ow + (ox + x - bx0)) * 4;
        out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = v;
      }
    }
  };
  if (o.trim) {
    const tw = bx1 - bx0 + 1, th = by1 - by0 + 1;
    const out = new Uint8ClampedArray(tw * th * 4);
    put(out, tw, 0, 0);
    return { image: { data: out, width: tw, height: th }, x: rx0 + bx0, y: ry0 + by0 };
  }
  const out = new Uint8ClampedArray(W * H * 4);
  put(out, W, rx0 + bx0, ry0 + by0);
  return { image: { data: out, width: W, height: H }, x: 0, y: 0 };
}

/** 切り詰めた絵を、元の絵と同じ大きさの透明な絵の上に置く（trim: false の PNG 用）。 */
function placeOnCanvas(cut: { image: RGBAImage; x: number; y: number }, W: number, H: number): RGBAImage {
  const out = new Uint8ClampedArray(W * H * 4);
  const { image, x, y } = cut;
  for (let r = 0; r < image.height; r++) {
    if (y + r < 0 || y + r >= H) continue;
    const w = Math.max(0, Math.min(image.width, W - x));
    out.set(image.data.subarray(r * image.width * 4, (r * image.width + w) * 4), ((y + r) * W + x) * 4);
  }
  return { data: out, width: W, height: H };
}

// ------------------------------------------------------------------------------------------
// 書き出す物の計画（manifest と実際の書き出しで同じ並び・名前にする）

interface Planned {
  part: Part;
  /** 重なりを抜いたあとのマスク（exclusive でなければ part.mask）。 */
  mask: PartMask;
  /** 抜く相手（手前の、書き出すパーツのマスク）。 */
  exclude: PartMask[];
  order: number;
  number: number;
  base: string;
  bbox: { x: number; y: number; width: number; height: number };
  area: number;
}

/** マスク > 0 かつ alpha > 0 の画素の外接矩形。 */
function contentBBox(pm: PartMask, alpha: Uint8Array, width: number): { x: number; y: number; width: number; height: number } | null {
  if (isEmptyMask(pm)) return null;
  const height = width > 0 ? Math.floor(alpha.length / width) : 0;
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let r = 0; r < pm.height; r++) {
    const y = pm.y + r;
    if (y < 0 || y >= height) continue;
    for (let c = 0; c < pm.width; c++) {
      const x = pm.x + c;
      if (x < 0 || x >= width) continue;
      if (pm.data[r * pm.width + c] > 0 && alpha[y * width + x] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function planParts(width: number, parts: readonly Part[], alpha: Uint8Array, o: PartsExportOptions, img?: RGBAImage): Planned[] {
  const picked: Omit<Planned, 'number' | 'base' | 'order'>[] = [];
  const frontMasks: PartMask[] = [];
  for (const part of parts) {
    if (o.onlyVisible && !part.visible) continue;
    const exclude = o.exclusive ? frontMasks.slice() : [];
    let mask = part.mask;
    for (const e of exclude) mask = combine(mask, e, 'subtract');
    const area = maskArea(mask, alpha, width);
    if (area === 0) continue;
    let bbox = contentBBox(mask, alpha, width);
    if (!bbox) continue;
    if (part.layer && img && !o.exclusive) { const c = cutLayer(img, part)!; bbox = { x: c.x, y: c.y, width: c.image.width, height: c.image.height }; }
    picked.push({ part, mask, exclude, bbox, area });
    frontMasks.push(part.mask);
  }
  const m = picked.length;
  const used = new Set<string>();
  const planned: Planned[] = picked.map((p, k) => ({ ...p, order: k, number: m - k, base: '' }));
  // 名前は奥（番号の小さい方）から決める
  for (let k = m - 1; k >= 0; k--) planned[k].base = partFileBase(planned[k].number, planned[k].part, used);
  return planned;
}

export function buildManifest(img: { name: string; width: number; height: number }, parts: readonly Part[], alpha: Uint8Array, o: PartsExportOptions): PartsManifest {
  const plan = planParts(img.width, parts, alpha, o);
  return manifestOf(img, plan, o);
}

function manifestOf(img: { name: string; width: number; height: number }, plan: Planned[], o: PartsExportOptions): PartsManifest {
  return {
    format: 'assetmaker-parts',
    version: 1,
    image: { name: img.name, width: img.width, height: img.height },
    origin: 'top-left',
    unit: 'px',
    parts: plan.map((p) => {
      const files: { png?: string; svg?: string } = {};
      if (o.png) files.png = `png/${p.base}.png`;
      if (o.svg) files.svg = `svg/${p.base}.svg`;
      return {
        id: p.part.id,
        name: p.part.name,
        kind: p.part.kind,
        order: p.order,
        visible: p.part.visible,
        bbox: { ...p.bbox },
        center: { x: p.bbox.x + p.bbox.width / 2, y: p.bbox.y + p.bbox.height / 2 },
        area: p.area,
        files,
      };
    }),
  };
}

function csvCell(v: string | number): string {
  let s = String(v);
  // 表計算ソフトが式として読まないように
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8（BOM 付き）・CRLF。列: 番号, 名前, 種類, x, y, 幅, 高さ, 面積, ファイル。番号の小さい順（奥から）。 */
export function manifestCsv(m: PartsManifest): Uint8Array {
  const rows: string[] = ['番号,名前,種類,x,y,幅,高さ,面積,ファイル'];
  const total = m.parts.length;
  const list = m.parts.map((p) => ({ p, no: total - p.order })).sort((a, b) => a.no - b.no);
  for (const { p, no } of list) {
    rows.push([
      String(no).padStart(2, '0'), csvCell(p.name), csvCell(PART_KIND_META[p.kind]?.title ?? p.kind),
      p.bbox.x, p.bbox.y, p.bbox.width, p.bbox.height, p.area, csvCell(p.files.png ?? p.files.svg ?? ''),
    ].join(','));
  }
  const body = new TextEncoder().encode(rows.join('\r\n') + '\r\n');
  const out = new Uint8Array(3 + body.length);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(body, 3);
  return out;
}

// ------------------------------------------------------------------------------------------
// PSD

/** レイヤー付き PSD。cuts は手前から。一番下に非表示の「元の絵」。合成画像は元の絵。 */
export function buildPartsPsd(img: RGBAImage, cuts: { name: string; image: RGBAImage; x: number; y: number; visible: boolean }[]): Uint8Array {
  const children: Layer[] = [{
    name: '元の絵', left: 0, top: 0, hidden: true,
    imageData: { data: img.data, width: img.width, height: img.height },
  }];
  for (let i = cuts.length - 1; i >= 0; i--) {
    const c = cuts[i];
    if (c.image.width <= 0 || c.image.height <= 0) continue;
    children.push({
      name: c.name, left: c.x, top: c.y,
      ...(c.visible ? {} : { hidden: true }),
      imageData: { data: c.image.data, width: c.image.width, height: c.image.height },
    });
  }
  const psd: Psd = { width: img.width, height: img.height, imageData: { data: img.data, width: img.width, height: img.height }, children };
  return writePsdUint8Array(psd, { noBackground: true });
}

// ------------------------------------------------------------------------------------------
// ZIP の中身

const cancelled = () => new PartsError('cancelled', '中止しました');

/** 拡張子を除き、使えない字を '_' にした名前。 */
function stem(name: string): string {
  const s = safeFileName(name.replace(/\.[A-Za-z0-9]{1,5}$/, ''));
  return s || 'image';
}

/**
 * ZIP に入れるファイルを作る。png/<名前>.png・svg/<名前>.svg（deps.vectorize があるときだけ）・<名前>-parts.psd・parts.json・parts.csv。
 * PSD のレイヤーは、trim の設定にかかわらず余白を切り詰める（位置は left・top で持つので見た目は同じ）。
 */
export async function exportParts(
  img: RGBAImage, name: string, s: PartsState, o: PartsExportOptions, deps: PartsExportDeps,
): Promise<{ files: { name: string; data: Uint8Array }[]; manifest: PartsManifest }> {
  const check = () => { if (deps.signal?.aborted) throw cancelled(); };
  check();
  const alpha = new Uint8Array(img.width * img.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = img.data[i * 4 + 3];
  const plan = planParts(img.width, s.parts, alpha, o, img);
  const manifest = manifestOf({ name, width: img.width, height: img.height }, plan, o);
  const files: { name: string; data: Uint8Array }[] = [];
  const enc = new TextEncoder();

  const wantsCuts = o.png || o.svg || o.psd;
  const total = (wantsCuts ? plan.length : 0) + (o.psd ? 1 : 0) + (o.json ? 1 : 0) + (o.csv ? 1 : 0);
  let done = 0;
  const step = (label: string) => { done++; deps.onProgress?.(done, total, label); };
  deps.onProgress?.(0, total, '書き出しを始めます');

  const psdCuts: { name: string; image: RGBAImage; x: number; y: number; visible: boolean }[] = [];
  const png: { name: string; data: Uint8Array }[] = [];
  const svg: { name: string; data: Uint8Array }[] = [];
  // 奥から（ファイルを名前順に並べると元の絵の順になる）。PSD は手前から。
  const cutsFront: ({ image: RGBAImage; x: number; y: number; visible: boolean; name: string } | null)[] = new Array(plan.length).fill(null);
  if (wantsCuts) {
    for (let k = plan.length - 1; k >= 0; k--) {
      check();
      const p = plan[k];
      const cut = cutPart(img, { ...p.part, mask: p.part.mask }, { trim: true, exclude: o.exclusive ? p.exclude : undefined });
      if (o.png) {
        const target = o.trim ? cut.image : placeOnCanvas(cut, img.width, img.height);
        check();
        png.push({ name: `png/${p.base}.png`, data: await deps.encodePng(target) });
      }
      if (o.svg && deps.vectorize) {
        check();
        const text = await deps.vectorize(cut.image);
        svg.push({ name: `svg/${p.base}.svg`, data: enc.encode(text) });
      }
      if (o.psd) cutsFront[k] = { name: p.part.name, image: cut.image, x: cut.x, y: cut.y, visible: p.part.visible };
      step(p.part.name);
    }
  }
  files.push(...png, ...svg);
  if (o.psd) {
    check();
    for (const c of cutsFront) if (c) psdCuts.push(c);
    if (plan.length > 0) files.push({ name: `${stem(name)}-parts.psd`, data: buildPartsPsd(img, psdCuts) });
    step('PSD');
  }
  if (o.json) { files.push({ name: 'parts.json', data: enc.encode(JSON.stringify(manifest, null, 2)) }); step('parts.json'); }
  if (o.csv) { files.push({ name: 'parts.csv', data: manifestCsv(manifest) }); step('parts.csv'); }
  return { files, manifest };
}
