// 切り抜きの画面（panel.ts）の「DOM に頼らない部分」: 設定の正規化・筆の一覧・ファイル名・一言の組み立て。
// 試験は tests/cutout-ui.test.ts。Node の strip-types で動くよう、import は型と types.ts だけ。
import type { RGB } from '../core/types.ts';
import {
  CutoutError, LINEART_DEFAULT, REFINE_DEFAULT,
  type BrushStroke, type CutoutMethod, type KeyOptions, type LineArtOptions, type LineSource, type MaskRefine,
} from './types.ts';

export const STORAGE_KEY = 'assetmaker.cutout';

export type Task = 'bg' | 'line';
export type BrushMode = 'erase' | 'restore';
export type LineColorMode = 'original' | 'black' | 'custom';

export interface RangeSetting { tolerance: number; contiguous: boolean }
export interface LineSetting {
  source: LineSource;
  lightAuto: boolean;
  /** 0..100（OKLab の L × 100）。 */
  lightness: number;
  /** 自動を切った直後だけ持つ、決まっていた正確な値（保存しない）。スライダーの値と丸めて同じなら計算にはこちらを使い、結果を変えない。 */
  lightExact?: number;
  widthAuto: boolean;
  /** 1..40 px。 */
  width: number;
  widthExact?: number;
  thickness: number;
  closeGaps: number;
  colorMode: LineColorMode;
  /** #rrggbb */
  customColor: string;
  background: 'transparent' | 'white';
  outlineWidth: number;
}
/** プレビューの下地（#bg-mode の 3 つ: 格子・白・黒）。 */
export type Backdrop = 'checker' | 'light' | 'dark';
export const BACKDROPS: Backdrop[] = ['checker', 'light', 'dark'];
export interface CutoutSettings {
  task: Task;
  /** 作業ごとに覚える下地。bg が null = まだ選んでいない（入ったときの下地のまま）。線画の既定は白（暗い線が黒で潰れない）。 */
  backdrop: { bg: Backdrop | null; line: Backdrop };
  /** null = まだ選んでいない（AI が使えれば AI・使えなければ縁の色）。 */
  method: CutoutMethod | null;
  border: RangeSetting;
  pick: RangeSetting;
  refine: MaskRefine;
  refineOpen: boolean;
  brush: { mode: BrushMode; size: number; hardness: number };
  line: LineSetting;
}

export const DEFAULT_SETTINGS: CutoutSettings = {
  task: 'bg',
  backdrop: { bg: null, line: 'light' },
  method: null,
  border: { tolerance: 12, contiguous: true },
  pick: { tolerance: 12, contiguous: false },
  refine: { ...REFINE_DEFAULT },
  refineOpen: true,
  brush: { mode: 'erase', size: 24, hardness: 80 },
  line: {
    source: 'inner', lightAuto: true, lightness: 35, widthAuto: true, width: 8, thickness: 0, closeGaps: 0,
    colorMode: 'original', customColor: '#000000', background: 'transparent', outlineWidth: LINEART_DEFAULT.outlineWidth,
  },
};

const METHODS: CutoutMethod[] = ['ai', 'border', 'pick'];
const SOURCES: LineSource[] = ['inner', 'outer', 'both'];

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, d: number, lo: number, hi: number, step = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return d;
  const c = clamp(v, lo, hi);
  return step ? Math.round(c / step) * step : c;
};
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** #rgb・#rrggbb（# は有っても無くても）→ #rrggbb。だめなら null。 */
export function normalizeHex(s: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return `#${h}`;
}
export function hexToRgb(hex: string): RGB {
  const h = normalizeHex(hex) ?? '#000000';
  return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
}
export const rgbToHex = (c: RGB): string => '#' + [c.r, c.g, c.b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');

function normRange(v: unknown, d: RangeSetting): RangeSetting {
  const o = obj(v);
  return { tolerance: num(o.tolerance, d.tolerance, 0, 100, 1), contiguous: bool(o.contiguous, d.contiguous) };
}

const normBackdrop = (v: unknown, d: Backdrop | null): Backdrop | null => (BACKDROPS.includes(v as Backdrop) ? (v as Backdrop) : d);

/** 保存された物（壊れていてもよい）を、範囲内の設定に直す。 */
export function normalizeSettings(raw: unknown): CutoutSettings {
  const o = obj(raw);
  const d = DEFAULT_SETTINGS;
  const r = obj(o.refine), b = obj(o.brush), l = obj(o.line), bd = obj(o.backdrop);
  return {
    task: o.task === 'line' ? 'line' : 'bg',
    backdrop: { bg: normBackdrop(bd.bg, d.backdrop.bg), line: normBackdrop(bd.line, d.backdrop.line) ?? 'light' },
    method: METHODS.includes(o.method as CutoutMethod) ? (o.method as CutoutMethod) : null,
    border: normRange(o.border, d.border),
    pick: normRange(o.pick, d.pick),
    refine: { shift: num(r.shift, d.refine.shift, -5, 5, 1), feather: num(r.feather, d.refine.feather, 0, 5, 0.5), defringe: bool(r.defringe, d.refine.defringe) },
    refineOpen: bool(o.refineOpen, d.refineOpen),
    brush: { mode: b.mode === 'restore' ? 'restore' : 'erase', size: num(b.size, d.brush.size, 1, 200, 1), hardness: num(b.hardness, d.brush.hardness, 0, 100, 1) },
    line: {
      source: SOURCES.includes(l.source as LineSource) ? (l.source as LineSource) : d.line.source,
      lightAuto: bool(l.lightAuto, d.line.lightAuto),
      lightness: num(l.lightness, d.line.lightness, 0, 100, 1),
      widthAuto: bool(l.widthAuto, d.line.widthAuto),
      width: num(l.width, d.line.width, 1, 40, 1),
      thickness: num(l.thickness, d.line.thickness, -3, 3, 1),
      closeGaps: num(l.closeGaps, d.line.closeGaps, 0, 6, 1),
      colorMode: l.colorMode === 'black' || l.colorMode === 'custom' ? l.colorMode : 'original',
      customColor: typeof l.customColor === 'string' ? (normalizeHex(l.customColor) ?? d.line.customColor) : d.line.customColor,
      background: l.background === 'white' ? 'white' : 'transparent',
      outlineWidth: num(l.outlineWidth, d.line.outlineWidth, 1, 12, 1),
    },
  };
}

/** 既定の方法: AI が使えれば AI、使えなければ縁の色。選んだ方法が AI で AI が使えなくなったら縁の色。 */
export function effectiveMethod(chosen: CutoutMethod | null, aiAvailable: boolean): CutoutMethod {
  if (chosen === 'ai') return aiAvailable ? 'ai' : 'border';
  if (chosen) return chosen;
  return aiAvailable ? 'ai' : 'border';
}

/** 色で抜く設定。pick で色が 0 のときは null（結果を出さない）。ai は null。 */
export function keyOptionsFor(s: CutoutSettings, method: CutoutMethod, picks: RGB[]): KeyOptions | null {
  if (method === 'border') return { colors: 'border', tolerance: s.border.tolerance, contiguous: s.border.contiguous };
  if (method === 'pick') return picks.length ? { colors: picks.slice(0, 4), tolerance: s.pick.tolerance, contiguous: s.pick.contiguous } : null;
  return null;
}

/** 縁の広げ幅に応じた compose の reach（契約 §5.2）。 */
export const reachFor = (shift: number): number => (shift > 0 ? shift + 2 : 2);

/** 線画の設定。自動のときは 'auto'（使った値は結果の resolved に出る）。 */
export function lineOptionsFor(l: LineSetting): LineArtOptions {
  return {
    source: l.source,
    maxLightness: l.lightAuto ? 'auto' : l.lightExact !== undefined && Math.round(l.lightExact * 100) === l.lightness ? l.lightExact : l.lightness / 100,
    maxWidth: l.widthAuto ? 'auto' : l.widthExact !== undefined && clamp(Math.round(l.widthExact), 1, 40) === l.width ? l.widthExact : l.width,
    thickness: l.thickness,
    closeGaps: l.closeGaps,
    color: l.colorMode === 'original' ? 'original' : l.colorMode === 'black' ? { r: 0, g: 0, b: 0 } : hexToRgb(l.customColor),
    background: l.background,
    outlineWidth: l.outlineWidth,
  };
}

/** 自動を切ったとき、決まっていた値からスライダーを始める。 */
export function leaveAuto(l: LineSetting, which: 'light' | 'width', resolved: { maxLightness: number; maxWidth: number } | null): LineSetting {
  if (which === 'light') {
    return { ...l, lightAuto: false, lightness: resolved ? clamp(Math.round(resolved.maxLightness * 100), 0, 100) : l.lightness, lightExact: resolved?.maxLightness };
  }
  return { ...l, widthAuto: false, width: resolved ? clamp(Math.round(resolved.maxWidth), 1, 40) : l.width, widthExact: resolved?.maxWidth };
}

/** 線の幅が「自動」で 40px を超えたとき、スライダーの上限へ丸めた値の表示。 */
export const autoWidthText = (w: number): string => `${Math.round(w * 10) / 10} px`;

// ---- 筆の一覧 -------------------------------------------------------------------------------
export const MAX_STROKES = 500;
/** 「色を選ぶ」: 押した所から（画面の px で）これを超えて動いたらドラッグ。拾わない。 */
export const PICK_MOVE_LIMIT = 4;
export const isPickClick = (a: { x: number; y: number }, b: { x: number; y: number }): boolean => Math.hypot(b.x - a.x, b.y - a.y) <= PICK_MOVE_LIMIT;
/** 筆を足す（元の一覧は変えない）。点が無い筆は足さない。 */
export function addStroke(list: readonly BrushStroke[], s: BrushStroke): BrushStroke[] {
  if (s.points.length < 2) return [...list];
  const next = [...list, s];
  return next.length > MAX_STROKES ? next.slice(next.length - MAX_STROKES) : next;
}
export const undoStroke = (list: readonly BrushStroke[]): BrushStroke[] => list.slice(0, Math.max(0, list.length - 1));
export const clearStrokes = (): BrushStroke[] => [];
export const strokeCountText = (n: number): string => `${n} 筆`;

/** 太さ（[ ] で ±4・1..200）。 */
export const stepBrushSize = (size: number, dir: 1 | -1): number => clamp(Math.round(size) + dir * 4, 1, 200);

/** ブラシの 1 筆。size = 直径（画面の太さ・元画像の画素）。 */
export function makeStroke(mode: BrushMode, size: number, hardness: number, points: number[]): BrushStroke {
  return { mode, radius: clamp(size / 2, 0.5, 200), hardness: clamp(hardness / 100, 0, 1), points: points.slice() };
}

/** 動いた距離が小さい点は捨てる（筆の点が増えすぎない）。 */
export function pushPoint(points: number[], x: number, y: number, minDist: number): boolean {
  const n = points.length;
  if (n >= 2 && Math.hypot(x - points[n - 2], y - points[n - 1]) < minDist) return false;
  points.push(x, y);
  return true;
}

// ---- 名前・一言 -----------------------------------------------------------------------------
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
export function baseName(name: string): string {
  return safe(name.replace(/\.[^.]+$/, '')).slice(0, 80) || 'image';
}
export type SaveKind = 'cutout' | 'lineart';
export const cutoutFileName = (name: string, kind: SaveKind, ext: 'png' | 'svg' | 'psd'): string => `${baseName(name)}-${kind}.${ext}`;

export const aiNote = (kept: number, ms: number): string =>
  `AI で切り抜きました（残り ${Math.round(kept * 100)}%）・${(Math.max(0, ms) / 1000).toFixed(1)} 秒`;
/** AI の結果で残りがこれ未満なら警告（ほとんど消えた）。 */
export const AI_LOW_KEPT = 0.02;
export const AI_LOW_TEXT = 'ほとんど残りませんでした。『縁の色』か『色を選ぶ』を試してください';
/** 残りがほぼ 0%（四捨五入で 0%）。「この結果を使う」を押せなくする。 */
export const isNothingLeft = (kept: number): boolean => kept < 0.005;
/** 縁の色・色を選ぶの一言の「（NN%）」（除いた割合）を「（残り NN%）」に揃える。 */
export const remainNote = (note: string, kept: number): string => note.replace(/（\d+%）/, `（残り ${Math.round(kept * 100)}%）`);
/** 使っている種類と見ている種類が違うときの主ボタン。 */
export const replaceLabel = (task: 'bg' | 'line'): string => (task === 'bg' ? '背景なしに置き換える' : '線画に置き換える');
export const coverageText = (c: number): string => `線 ${(c * 100).toFixed(1)}%`;

/** CutoutError の code → 日本語の 1 行。 */
export function errorText(e: unknown): string {
  if (e instanceof CutoutError) {
    switch (e.code) {
      case 'cancelled': return '中止しました';
      case 'ai_unavailable': return 'AI サーバが必要です';
      case 'too_large': return '画像が大きすぎて AI に送れません（1,600 万画素まで）';
      case 'engine_failed': return `AI の切り抜きに失敗しました${e.message ? `（${e.message}）` : ''}`;
      default: return e.message || '切り抜きに失敗しました';
    }
  }
  return e instanceof Error && e.message ? e.message : '切り抜きに失敗しました';
}

/** 不透明（alpha >= 128）の画素のうち残った割合。 */
export function keptRatio(before: Uint8ClampedArray, after: Uint8ClampedArray): number {
  let content = 0, kept = 0;
  for (let i = 3; i < before.length; i += 4) {
    if (before[i] >= 128) { content++; if (after[i] >= 128) kept++; }
  }
  return content ? kept / content : 0;
}

/** 設定の保存・読み込み。 */
export function loadSettings(storage: Pick<Storage, 'getItem'> | null): CutoutSettings {
  try {
    const t = storage?.getItem(STORAGE_KEY);
    return normalizeSettings(t ? JSON.parse(t) : null);
  } catch {
    return normalizeSettings(null);
  }
}
export function saveSettings(storage: Pick<Storage, 'setItem'> | null, s: CutoutSettings): void {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* 無視 */ }
}
