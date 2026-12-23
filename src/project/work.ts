// 作品ファイル（.amproj）の形と読み書き。包み = ZIP（無圧縮）: work.json と、下の中身。DOM なし（PNG は PngCodec に任せる）。約束ごとは docs/assetmaker/project-contract.md。
//   source/image.png か source/image.psd … 元の絵（PSD はレイヤーごと）
//   restore/image.png・restore/diff.png … 使っている復元の結果
//   cutout/image.png                    … 使っている切り抜き・線画の結果
//   parts/<id>.bin                      … 08 パーツのマスク（deflate・1 画素 1 バイト）
//   parts/<id>.layer.png・.layer.bin     … AI で全部分けたパーツの、隠れた所も入った絵と、見えていた割合（autosplit-contract.md §5）
//   rig/character.amchar・scene/scene.amscene … 10 アニメ・11 動画のファイルをそのまま（取り出せば単体でも開ける）
import type { PaletteEdits, RGB, RGBAImage } from '../core/types.ts';
import { PART_KIND_META, PARTS_MAX, PARTS_MAX_PIXELS } from '../parts/types.ts';
import type { Part, PartKind, PartLayer, PartsState } from '../parts/types.ts';
import { noteEmpty, noteFrom } from '../delivery/ai-log.ts';
import type { AiNote } from '../delivery/ai-log.ts';
import type { RestoreResult } from '../restore/types.ts';
import type { PngCodec } from '../rig/types.ts';
import { UnzipLimitError, unzip } from '../util/unzip.ts';
import { zipStore } from '../util/zip.ts';

export type WorkErrorCode = 'bad_file' | 'too_large' | 'unsupported' | 'internal';
export class WorkError extends Error {
  code: WorkErrorCode;
  constructor(code: WorkErrorCode, message: string) { super(message); this.name = 'WorkError'; this.code = code; }
}

export interface WorkSource {
  name: string;
  /** 形式の札（'PNG'・'PSD' など）。 */
  via: string;
  originalSize?: { width: number; height: number };
  /** 開いたファイルに書いてあった解像度。 */
  dpi?: number | null;
  /** どちらか 1 つ。 */
  image?: RGBAImage;
  psd?: Uint8Array;
}
export interface WorkCutout { image: RGBAImage; label: string; detail?: string }
/** 設定。形の確認は使う側（各画面の sanitize）がする。 */
export interface WorkSettings {
  restore?: unknown;
  cutout?: unknown;
  vector?: unknown;
  /** 当てているパレット（プリセットは名前だけなので、色も持つ）。 */
  palette?: { name?: string; colors: RGB[] };
  /** 05 の色の編集。 */
  colors?: PaletteEdits;
}
export interface Work {
  name: string;
  /** 開いていた画面。 */
  screen: string;
  source: WorkSource | null;
  restore: RestoreResult | null;
  cutout: WorkCutout | null;
  parts: PartsState | null;
  activePart: string | null;
  settings: WorkSettings;
  rig: Uint8Array | null;
  scene: Uint8Array | null;
  /** AI を使った工程の記録（delivery-contract.md §6）。無ければ、何も使っていない。 */
  ai?: AiNote;
}
export const EMPTY_WORK: Work = { name: '', screen: 'import', source: null, restore: null, cutout: null, parts: null, activePart: null, settings: {}, rig: null, scene: null };

/** マスクの圧縮（png-browser.ts の streamDeflate・streamInflate と同じ形）。 */
export interface Zlib { deflate(b: Uint8Array): Promise<Uint8Array>; inflate(b: Uint8Array, max: number): Promise<Uint8Array> }

/** 包みの大きさの上限（読むときと同じ。保存した物は必ず開ける）。 */
export const WORK_MAX = 1800 * 1024 * 1024;
const ENTRY_MAX = 1600 * 1024 * 1024;
const NAME_MAX = 60;
const bad = (m: string): WorkError => new WorkError('bad_file', m);

export async function packWork(w: Work, png: PngCodec, zlib: Zlib, onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
  const files: { name: string; data: Uint8Array }[] = [];
  const total = [w.source, w.restore, w.cutout, w.parts].filter(Boolean).length + 1; let done = 0;
  const step = (): void => onProgress?.(++done, total);
  const s = w.source;
  if (s) {
    if (s.psd) files.push({ name: 'source/image.psd', data: s.psd });
    else if (s.image) files.push({ name: 'source/image.png', data: await png.encode(s.image) });
    else throw new WorkError('internal', '元の絵がありません');
    step();
  }
  if (w.restore) {
    files.push({ name: 'restore/image.png', data: await png.encode(w.restore.image) }, { name: 'restore/diff.png', data: await png.encode(w.restore.heatmap) });
    step();
  }
  if (w.cutout) { files.push({ name: 'cutout/image.png', data: await png.encode(w.cutout.image) }); step(); }
  if (w.parts) {
    for (const p of w.parts.parts) if (p.mask.width > 0) files.push({ name: `parts/${p.id}.bin`, data: await zlib.deflate(p.mask.data) });
    for (const p of w.parts.parts) if (p.layer) files.push({ name: `parts/${p.id}.layer.png`, data: await png.encode(p.layer.image) }, { name: `parts/${p.id}.layer.bin`, data: await zlib.deflate(p.layer.visible) });
    step();
  }
  if (w.rig) files.push({ name: 'rig/character.amchar', data: w.rig });
  if (w.scene) files.push({ name: 'scene/scene.amscene', data: w.scene });
  const doc = {
    format: 'amproj', version: 1, name: w.name, screen: w.screen,
    ...(s ? { source: { name: s.name, via: s.via, kind: s.psd ? 'psd' : 'image', ...(s.originalSize ? { originalSize: s.originalSize } : {}), ...(s.dpi ? { dpi: s.dpi } : {}) } } : {}),
    ...(w.restore ? { restore: { params: w.restore.params, finish: w.restore.finish, report: w.restore.report, info: w.restore.info } } : {}),
    ...(w.cutout ? { cutout: { label: w.cutout.label, ...(w.cutout.detail ? { detail: w.cutout.detail } : {}) } } : {}),
    ...(w.parts ? { parts: { width: w.parts.width, height: w.parts.height, nextId: w.parts.nextId, active: w.activePart, list: w.parts.parts.map(({ mask: m, layer: l, ...p }) => ({ ...p, box: [m.x, m.y, m.width, m.height], ...(l ? { layer: [l.x, l.y] } : {}) })) } } : {}),
    settings: w.settings,
    ...(w.ai && !noteEmpty(w.ai) ? { ai: w.ai } : {}),
  };
  if (files.reduce((n, f) => n + f.data.length, 0) > WORK_MAX - 16 * 1024 * 1024 || files.some((f) => f.data.length > ENTRY_MAX)) {
    throw new WorkError('too_large', '作品が大きすぎて 1 つにまとめられません（1.8 GB まで）。アニメと動画は、それぞれの画面で保存してください');
  }
  const out = zipStore([{ name: 'work.json', data: new TextEncoder().encode(JSON.stringify(doc)) }, ...files]);
  onProgress?.(total, total);
  return out;
}

// ---- 読む ------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, d = ''): string => (typeof v === 'string' ? Array.from(v.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, max).join('') : d);
const num = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

function restoreMeta(o: Obj): Omit<RestoreResult, 'image' | 'heatmap'> {
  const p = isObj(o.params) ? o.params : {}; const f = isObj(o.finish) ? o.finish : {}; const r = isObj(o.report) ? o.report : {}; const i = isObj(o.info) ? o.info : {};
  const one = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
  return {
    params: {
      mode: one(p.mode, ['illustration', 'anime', 'general', 'pixel'] as const, 'anime'), scale: num(p.scale, 1, 8, 2), denoise: one(p.denoise, ['conservative', 'none', 'denoise1', 'denoise2', 'denoise3'] as const, 'none'),
      device: one(p.device, ['auto', 'gpu', 'cpu', 'browser'] as const, 'auto'), model: typeof p.model === 'string' ? str(p.model, 120) : null,
    },
    finish: { strength: num(f.strength, 0, 1, 0.7), colorLock: f.colorLock !== false, sharpen: num(f.sharpen, 0, 1, 0) },
    report: {
      verdict: r.verdict === 'warn' ? 'warn' : 'ok', deltaEMean: num(r.deltaEMean, 0, 1e4, 0), deltaEP99: num(r.deltaEP99, 0, 1e4, 0), edgeMissing: num(r.edgeMissing, 0, 1, 0), edgeNew: num(r.edgeNew, 0, 1, 0), alphaDiff: num(r.alphaDiff, 0, 1, 0),
      reasons: (Array.isArray(r.reasons) ? r.reasons : []).filter((x) => typeof x === 'string').slice(0, 8).map((x) => str(x, 80)),
    },
    info: { engine: str(i.engine, 80), model: str(i.model, 120), device: one(i.device, ['gpu', 'cpu', 'browser', 'none'] as const, 'none'), tile: num(i.tile, 0, 1e5, 0), seconds: num(i.seconds, 0, 1e6, 0) },
  };
}

/** 05 の色の編集。色が 0〜255 の整数でない項目は捨てる。 */
export function paletteEditsOf(v: unknown): PaletteEdits | undefined {
  if (!isObj(v)) return undefined;
  const rgb = (c: unknown): RGB | null => (isObj(c) && [c.r, c.g, c.b].every((x) => { const n = int(x); return n !== null && n >= 0 && n <= 255; }) ? { r: c.r as number, g: c.g as number, b: c.b as number } : null);
  const list = (x: unknown): unknown[] => (Array.isArray(x) ? x.slice(0, 4096) : []);
  const pairs = (x: unknown): [RGB, RGB][] => list(x).flatMap((p) => { const a = Array.isArray(p) ? rgb(p[0]) : null; const b = Array.isArray(p) ? rgb(p[1]) : null; return a && b ? [[a, b] as [RGB, RGB]] : []; });
  const out: PaletteEdits = { merges: pairs(v.merges), removes: list(v.removes).flatMap((c) => rgb(c) ?? []), recolors: pairs(v.recolors) };
  return out.merges.length + out.removes.length + out.recolors.length ? out : undefined;
}

export async function unpackWork(bytes: Uint8Array, png: PngCodec, zlib: Zlib, onProgress?: (done: number, total: number) => void): Promise<{ work: Work; notes: string[] }> {
  let entries: { name: string; data: Uint8Array }[];
  try { entries = await unzip(bytes, { maxTotal: WORK_MAX, maxEntry: ENTRY_MAX }); } catch (e) {
    if (e instanceof UnzipLimitError) throw new WorkError('too_large', 'ファイルが大きすぎます');
    throw bad('作品ファイルとして開けませんでした。途中で切れているか、壊れています');
  }
  const files = new Map(entries.map((e) => [e.name, e.data]));
  const main = files.get('work.json');
  if (!main) throw bad('作品ファイル（.amproj）ではありません');
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(main)); } catch { throw bad('作品ファイルの中身が読めません'); }
  if (!isObj(raw) || raw.format !== 'amproj') throw bad('作品ファイル（.amproj）ではありません');
  const ver = int(raw.version);
  if (ver === null || ver < 1) throw bad('作品ファイルの版が読めません');
  if (ver > 1) throw new WorkError('unsupported', '新しい版のアセットメーカーで作られた作品ファイルです');

  const notes: string[] = [];
  const total = 5; let done = 0; const step = (): void => onProgress?.(++done, total);
  const picture = async (name: string): Promise<RGBAImage | null> => {
    const d = files.get(name);
    if (!d) return null;
    try { return await png.decode(d); } catch { return null; }
  };

  let source: WorkSource | null = null;
  if (isObj(raw.source)) {
    const s = raw.source; const name = str(s.name, 200) || '画像';
    const size = isObj(s.originalSize) ? { width: num(s.originalSize.width, 1, 1e6, 1), height: num(s.originalSize.height, 1, 1e6, 1) } : undefined;
    const dpi = num(s.dpi, 1, 30000, 0);
    const base = { name, via: str(s.via, 12) || 'PNG', ...(size ? { originalSize: size } : {}), ...(dpi ? { dpi } : {}) };
    if (s.kind === 'psd') { const psd = files.get('source/image.psd'); if (psd) source = { ...base, psd }; }
    else { const image = await picture('source/image.png'); if (image) source = { ...base, image }; }
    if (!source) notes.push('元の絵を読めませんでした');
  }
  step();
  let restore: RestoreResult | null = null;
  if (source && isObj(raw.restore)) {
    const image = await picture('restore/image.png'); const heatmap = await picture('restore/diff.png');
    if (image) restore = { image, heatmap: heatmap ?? { data: new Uint8ClampedArray(4), width: 1, height: 1 }, ...restoreMeta(raw.restore) };
    else notes.push('復元の結果を読めませんでした');
  }
  step();
  let cutout: WorkCutout | null = null;
  if (source && isObj(raw.cutout)) {
    const image = await picture('cutout/image.png');
    if (image) cutout = { image, label: str(raw.cutout.label, 20) || '切り抜き', ...(raw.cutout.detail ? { detail: str(raw.cutout.detail, 40) } : {}) };
    else notes.push('切り抜きの結果を読めませんでした');
  }
  step();
  let parts: PartsState | null = null; let activePart: string | null = null;
  if (source && isObj(raw.parts)) {
    const o = raw.parts; const W = int(o.width) ?? 0; const H = int(o.height) ?? 0;
    if (W > 0 && H > 0 && W * H <= PARTS_MAX_PIXELS) {
      const list: Part[] = []; let lost = 0; let flat = 0; let maxId = 0;
      for (const p of (Array.isArray(o.list) ? o.list : []).filter(isObj).slice(0, PARTS_MAX)) {
        const id = typeof p.id === 'string' && /^p\d{1,9}$/.test(p.id) && !list.some((x) => x.id === p.id) ? p.id : null;
        const box = Array.isArray(p.box) && p.box.length === 4 ? p.box.map(int) : [];
        const [x, y, w, h] = box as (number | null)[];
        if (!id || x == null || y == null || w == null || h == null || x < 0 || y < 0 || w < 0 || h < 0 || x + w > W || y + h > H) { lost++; continue; }
        let data = new Uint8Array(0);
        if (w * h > 0) {
          const d = files.get(`parts/${id}.bin`);
          try { data = d ? new Uint8Array(await zlib.inflate(d, w * h)) : data; } catch { /* 下で数える */ }
          if (data.length !== w * h) { lost++; continue; }
        }
        let layer: PartLayer | undefined;
        if (Array.isArray(p.layer)) {
          const lx = int(p.layer[0]), ly = int(p.layer[1]); const image = await picture(`parts/${id}.layer.png`); const vis = files.get(`parts/${id}.layer.bin`);
          if (image && vis && lx !== null && ly !== null && lx >= 0 && ly >= 0 && lx + image.width <= W && ly + image.height <= H) {
            try { const visible = new Uint8Array(await zlib.inflate(vis, image.width * image.height)); if (visible.length === image.width * image.height) layer = { image, x: lx, y: ly, visible }; } catch { /* 下で数える */ }
          }
          if (!layer) flat++;
        }
        maxId = Math.max(maxId, Number(id.slice(1)));
        list.push({
          id, name: str(p.name, 40) || 'パーツ', kind: Object.hasOwn(PART_KIND_META, p.kind as string) ? (p.kind as PartKind) : 'custom',
          color: typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#0090ff', visible: p.visible !== false,
          mask: w * h > 0 ? { x, y, width: w, height: h, data } : { x: 0, y: 0, width: 0, height: 0, data }, ...(layer ? { layer } : {}),
        });
      }
      if (lost) notes.push(`読めないパーツが ${lost} 個ありました`);
      if (flat) notes.push(`${flat} 個のパーツは、隠れていた所の絵を読めませんでした`);
      if (list.length) parts = { width: W, height: H, parts: list, nextId: Math.max(int(o.nextId) ?? 1, maxId + 1) };
      if (list.some((p) => p.id === o.active)) activePart = o.active as string;
    } else notes.push('パーツを読めませんでした');
  }
  step();
  const st = isObj(raw.settings) ? raw.settings : {};
  const pal = isObj(st.palette) && Array.isArray(st.palette.colors) ? paletteEditsOf({ removes: st.palette.colors })?.removes : undefined;
  const colors = paletteEditsOf(st.colors);
  const settings: WorkSettings = {
    ...(isObj(st.restore) ? { restore: st.restore } : {}), ...(isObj(st.cutout) ? { cutout: st.cutout } : {}), ...(isObj(st.vector) ? { vector: st.vector } : {}),
    ...(pal && pal.length >= 2 ? { palette: { colors: pal, ...(isObj(st.palette) && typeof st.palette.name === 'string' ? { name: str(st.palette.name, NAME_MAX) } : {}) } } : {}),
    ...(colors ? { colors } : {}),
  };
  step();
  const work: Work = {
    name: str(raw.name, NAME_MAX).trim(), screen: str(raw.screen, 12) || 'import', source, restore, cutout, parts, activePart, settings,
    rig: files.get('rig/character.amchar') ?? null, scene: files.get('scene/scene.amscene') ?? null,
    ...(isObj(raw.ai) ? { ai: noteFrom(raw.ai) } : {}),
  };
  if (!work.source && !work.rig && !work.scene) throw bad(notes.length ? '作品ファイルの中身が壊れています' : '作品ファイルの中が空です');
  return { work, notes };
}
