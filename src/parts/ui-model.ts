// 08 パーツの画面の純関数（DOM なし・Node の試験で通せる）。画面は panel.ts・models-dialog.ts。
import type { RGBAImage } from '../core/types.ts';
import type { BrushStroke } from '../cutout/types.ts';
import {
  OVERLAY_DEFAULT, PARTS_EXPORT_DEFAULT, PARTS_MAX, PART_KIND_META, REGION_DEFAULT,
  type PartInfo, type PartKind, type PartTool, type PartsExportOptions, type RegionOptions,
} from './types.ts';

export const STORAGE_KEY = 'assetmaker.parts';

export type ViewMode = 'tint' | 'solo' | 'none';
export type Op = 'add' | 'subtract';

export interface PartsUiSettings {
  /** null = まだ利用者が選んでいない（AI が使えれば AI・使えなければ色の面）。 */
  tool: PartTool | null;
  region: RegionOptions;
  brush: { size: number; hardness: number };
  view: ViewMode;
  /** 色分けの濃さ 0.2..0.8。 */
  opacity: number;
  export: PartsExportOptions;
}

export const UI_DEFAULT: PartsUiSettings = {
  tool: null,
  region: { ...REGION_DEFAULT },
  brush: { size: 24, hardness: 80 },
  view: OVERLAY_DEFAULT.mode,
  opacity: OVERLAY_DEFAULT.opacity,
  export: { ...PARTS_EXPORT_DEFAULT },
};

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const TOOLS: readonly PartTool[] = ['ai', 'region', 'brush', 'lasso'];
const VIEWS: readonly ViewMode[] = ['tint', 'solo', 'none'];

/** 壊れた・古い保存を、既定へ戻しながら読む。 */
export function normalizeSettings(raw: unknown): PartsUiSettings {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rg = r.region && typeof r.region === 'object' ? (r.region as Record<string, unknown>) : {};
  const br = r.brush && typeof r.brush === 'object' ? (r.brush as Record<string, unknown>) : {};
  const ex = r.export && typeof r.export === 'object' ? (r.export as Record<string, unknown>) : {};
  const D = UI_DEFAULT;
  return {
    tool: TOOLS.includes(r.tool as PartTool) ? (r.tool as PartTool) : null,
    region: {
      tolerance: Math.round(num(rg.tolerance, D.region.tolerance, 0, 100)),
      contiguous: bool(rg.contiguous, D.region.contiguous),
      includeLines: bool(rg.includeLines, D.region.includeLines),
    },
    brush: { size: Math.round(num(br.size, D.brush.size, 1, 200)), hardness: Math.round(num(br.hardness, D.brush.hardness, 0, 100)) },
    view: VIEWS.includes(r.view as ViewMode) ? (r.view as ViewMode) : D.view,
    opacity: Math.round(num(r.opacity, D.opacity, 0.2, 0.8) * 100) / 100,
    export: {
      png: bool(ex.png, D.export.png), svg: bool(ex.svg, D.export.svg), psd: bool(ex.psd, D.export.psd),
      json: bool(ex.json, D.export.json), csv: bool(ex.csv, D.export.csv),
      trim: bool(ex.trim, D.export.trim), exclusive: bool(ex.exclusive, D.export.exclusive), onlyVisible: bool(ex.onlyVisible, D.export.onlyVisible),
    },
  };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
export function loadSettings(storage: Store | null): PartsUiSettings {
  try {
    const t = storage?.getItem(STORAGE_KEY);
    return normalizeSettings(t ? JSON.parse(t) : null);
  } catch {
    return normalizeSettings(null);
  }
}
export function saveSettings(storage: Store | null, s: PartsUiSettings): void {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* 容量・無効は無視 */ }
}

// ---- 一覧の文言 --------------------------------------------------------------------------

/** 割合「12%」。空は「—」・ごく小さい物は「<1%」。 */
export function shareText(p: Pick<PartInfo, 'area' | 'share'>): string {
  if (p.area <= 0) return '—';
  const pct = p.share * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}
/** 「残り 12%」。0.5% 未満は出さない（null）。 */
export function restText(rest: number): string | null {
  if (!(rest >= 0.005)) return null;
  const pct = rest * 100;
  return `残り ${pct < 1 ? '<1' : Math.round(pct)}%`;
}
/** 半角の数・単位の前に半角の空き。 */
export const mbText = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;
export const msText = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)} 秒`;

export const isEmptyPart = (p: PartInfo): boolean => p.area <= 0 || p.bbox === null;
/** 「候補 3」のように、まだ名前を付けていない候補。 */
export const isCandidate = (p: Pick<PartInfo, 'name' | 'kind'>): boolean => p.kind === 'custom' && /^候補 \d+$/.test(p.name);

/** 同じ名前があれば「目 2」「目 3」にする（exceptId の自分は数えない）。40 文字で切る。 */
export function uniqueName(parts: readonly Pick<PartInfo, 'id' | 'name'>[], base: string, exceptId?: string): string {
  const b = base.trim().slice(0, 40);
  if (!b) return '';
  const used = new Set(parts.filter((p) => p.id !== exceptId).map((p) => p.name));
  if (!used.has(b)) return b;
  for (let i = 2; i < 1000; i++) {
    const c = `${b} ${i}`;
    if (!used.has(c)) return c;
  }
  return b;
}

export type ChipAction =
  | { type: 'full' }
  | { type: 'rename'; id: string; name: string; kind: PartKind }
  | { type: 'select'; id: string }
  | { type: 'add'; name: string; kind: PartKind };

/** 名前の札を押したときの動き。候補を選んでいれば名前を変える・同じ種類の空のパーツがあればそれを選ぶ・無ければ足す。 */
export function chipAction(parts: readonly PartInfo[], activeId: string | null, kind: PartKind, customName?: string): ChipAction {
  const title = customName?.trim() ? customName.trim().slice(0, 40) : PART_KIND_META[kind].title;
  const active = activeId ? parts.find((p) => p.id === activeId) : undefined;
  if (active && isCandidate(active)) return { type: 'rename', id: active.id, name: uniqueName(parts, title, active.id), kind };
  if (kind !== 'custom' && !customName) {
    const empty = parts.find((p) => p.kind === kind && isEmptyPart(p));
    if (empty) return { type: 'select', id: empty.id };
  }
  if (parts.length >= PARTS_MAX) return { type: 'full' };
  return { type: 'add', name: title, kind };
}

// ---- AI の状態 ---------------------------------------------------------------------------

export type AiState = 'ok' | 'down' | 'nomodel';
/** /api/health の応答（または null = 届かない）から、AI の使える状態を決める。segment が無い古いサーバは down。 */
export function aiStateFromHealth(h: unknown): AiState {
  if (!h || typeof h !== 'object') return 'down';
  const seg = (h as { segment?: { available?: unknown; reason?: unknown } }).segment;
  if (!seg || typeof seg !== 'object') return 'down';
  if (seg.available === true) return 'ok';
  return seg.reason === 'model_missing' ? 'nomodel' : 'down';
}
export function aiTip(s: AiState): string | null {
  return s === 'ok' ? null : s === 'nomodel' ? 'AI のモデルが要ります' : 'AI サーバが要ります';
}
/** 今効かせる選び方。利用者が決めていなければ AI（使えれば）か色の面。AI が使えないとき AI は色の面に退く。 */
export function effectiveTool(pref: PartTool | null, ai: AiState): PartTool {
  if (pref === 'ai') return ai === 'ok' ? 'ai' : 'region';
  return pref ?? (ai === 'ok' ? 'ai' : 'region');
}
export const opOf = (op: Op, alt: boolean): Op => (alt ? 'subtract' : op);

/** 「点 2・箱・0.1 秒」。 */
export function candidateText(points: number, box: boolean, ms: number | null): string {
  const parts: string[] = [];
  if (points > 0) parts.push(`点 ${points}`);
  if (box) parts.push('箱');
  if (ms !== null) parts.push(msText(ms));
  return parts.join('・');
}

/** 「狭く」「広く」: 今の番号から dir 個ずれた番号。端を越えるなら null（押せない）。choices が 1 以下なら常に null。 */
export function stepChoice(choice: number, choices: number, dir: 1 | -1): number | null {
  if (!(choices > 1) || !Number.isInteger(choice)) return null;
  const n = choice + dir;
  return n >= 0 && n < choices ? n : null;
}

/** ブラシの太さを [ ] で 4 ずつ（1..200）。 */
export const stepBrush = (size: number, dir: 1 | -1): number => clamp(Math.round(size) + dir * 4, 1, 200);

// ---- 書き出し ----------------------------------------------------------------------------

/** approx = 重なりを抜く ON のとき、全部隠れたパーツは出ないので数は「最大」。 */
export interface ExportSummary { parts: number; files: number; canExport: boolean; approx: boolean }
/** 出るパーツの数とファイルの数（中身の無いパーツと、onlyVisible のときの非表示は出さない）。 */
export function exportSummary(parts: readonly PartInfo[], o: PartsExportOptions): ExportSummary {
  const n = parts.filter((p) => !isEmptyPart(p) && (!o.onlyVisible || p.visible)).length;
  const files = n === 0 ? 0 : (o.png ? n : 0) + (o.svg ? n : 0) + (o.psd ? 1 : 0) + (o.json ? 1 : 0) + (o.csv ? 1 : 0);
  return { parts: n, files, canExport: n > 0 && files > 0, approx: o.exclusive && n > 0 };
}
export const summaryLine = (s: ExportSummary): string => `${s.parts} パーツ・${s.approx ? '最大 ' : ''}${s.files} ファイル`;
/** 進み具合「3 / 5　髪」（全角の空き 1 つ）。 */
export const progressLine = (done: number, total: number, label: string): string => `${done} / ${total}${label ? `　${label}` : ''}`;

export function stem(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base) || 'image';
}
export const safeFileName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'part';
export const zipName = (imageName: string): string => `${safeFileName(stem(imageName))}-parts.zip`;
export const partPngName = (imageName: string, partName: string): string => `${safeFileName(stem(imageName))}-${safeFileName(partName)}.png`;

// ---- モデルのダイアログ ------------------------------------------------------------------

export const purposeText = (purpose: string): string => (purpose === 'segment' ? 'クリックで選ぶ' : purpose === 'inpaint' ? '隠れた所の描き足し' : purpose);
const INSTALL_FALLBACK: Record<string, string> = {
  checksum_mismatch: 'ファイルが壊れています（照合が合いません）',
  disk_full: '空きが足りません',
  download_failed: '途中で切れました。もう一度試してください',
  install_busy: '少し待ってからもう一度試してください',
};
/** 取り込みの失敗の文。サーバの文があればそれ・無ければ code から。 */
export function installErrorText(code: string, message: string): string {
  if (code === 'install_busy') return INSTALL_FALLBACK.install_busy;
  if (message.trim()) return message.trim();
  return INSTALL_FALLBACK[code] ?? '入れられませんでした。もう一度試してください';
}

// ---- 画素の処理（主スレッドで 1 回だけ通る軽い物）-----------------------------------------

/** RGBA のうち R を 1 画素 1 バイトに（8bit グレーの PNG をデコードした後）。 */
export function grayFromRgba(rgba: Uint8ClampedArray | Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = rgba[i * 4];
  return out;
}

export const sameBytes = (a: Uint8ClampedArray | Uint8Array, b: Uint8ClampedArray | Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

export function hexRgb(c: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [128, 128, 128];
}

/**
 * AI の候補（全面のマスク 0..255）を、絵の上に重ねる半透明の絵にする。中は色 × alpha・縁は edge 画素の太さで不透明に近い線。
 * maxPixels を超える絵は縮めた大きさで作る（ビューアが引き伸ばす）。
 */
export function candidateOverlay(mask: Uint8Array, width: number, height: number, color: [number, number, number], alpha = 0.5, edge = 2, maxPixels = 4_000_000): RGBAImage {
  const f = width * height > maxPixels ? Math.sqrt(maxPixels / (width * height)) : 1;
  const w = Math.max(1, Math.floor(width * f)), h = Math.max(1, Math.floor(height * f));
  const sx = (x: number) => Math.min(width - 1, Math.floor(((x + 0.5) * width) / w));
  const sy = (y: number) => Math.min(height - 1, Math.floor(((y + 0.5) * height) / h));
  const inside = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = sy(y) * width;
    for (let x = 0; x < w; x++) inside[y * w + x] = mask[row + sx(x)] >= 128 ? 1 : 0;
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const e = Math.max(1, Math.round(edge));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!inside[y * w + x]) continue;
      let border = false;
      for (let d = 1; d <= e && !border; d++) {
        if (x - d < 0 || x + d >= w || y - d < 0 || y + d >= h || !inside[y * w + x - d] || !inside[y * w + x + d] || !inside[(y - d) * w + x] || !inside[(y + d) * w + x]) border = true;
      }
      const i = (y * w + x) * 4;
      out[i] = color[0]; out[i + 1] = color[1]; out[i + 2] = color[2];
      out[i + 3] = Math.round(255 * (border ? 0.95 : alpha));
    }
  }
  return { data: out, width: w, height: h };
}

/** ブラシの 1 筆を「足す／引く」に合わせる（restore = 足す・erase = 引く）。 */
export const strokeFor = (s: BrushStroke, op: Op): BrushStroke => ({ ...s, mode: op === 'subtract' ? 'erase' : 'restore' });

/** 1,600 万画素を超えるか。 */
export const tooLarge = (w: number, h: number, max: number): boolean => w * h > max;

/** 囲む道具: 画素単位で間引いて点を足す（同じ点・近すぎる点は入れない）。 */
export function pushLassoPoint(points: number[], x: number, y: number, minDist: number): boolean {
  const n = points.length;
  if (n >= 2) {
    const dx = x - points[n - 2], dy = y - points[n - 1];
    if (dx * dx + dy * dy < minDist * minDist) return false;
  }
  points.push(x, y);
  return true;
}

/** 囲みの点（x0,y0,x1,y1,…）の面積（靴ひも公式・閉じた多角形として）。点が 3 つ未満なら 0。 */
export function polyArea(pts: readonly number[]): number {
  const n = Math.floor(pts.length / 2);
  if (n < 3) return 0;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
  }
  return Math.abs(a) / 2;
}

/**
 * 取り込みの進み具合の文。サーバの仕事の stage（jobs.py: downloading / loading / processing / saving、
 * 状態 queued / running / done / canceled）を日本語に。英字の生の値は出さない。数字と単位の間は折り返さない（NBSP）。
 */
export function installStageText(stage: string, fraction: number | null | undefined, totalBytes: number): string {
  const key = stage.trim().toLowerCase();
  if (key === 'downloading') {
    if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return '取得中…';
    const f = Math.max(0, Math.min(1, fraction));
    const total = Math.floor(totalBytes / 1_000_000);
    const pct = `取得中 ${Math.round(f * 100)}%`;
    return total > 0 ? `${pct}（${Math.floor(f * total)}\u00a0/\u00a0${total}\u00a0MB）` : pct;
  }
  if (key === 'verifying' || key === 'checking' || key === 'saving') return '確かめています';
  if (key === 'done') return '入れ終わりました';
  if (key === 'queued') return '順番を待っています…';
  return '入れています…';
}
