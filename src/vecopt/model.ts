import { OPTIMIZE_PRESETS, type OptimizeDiff, type OptimizeOptions, type OptimizePresetId, type OptimizeReport } from './types.ts';

/**
 * 最適化パネルの「画面に依存しない」部分（設定の正規化・プリセットの判定・表の書式・要求の番号）。
 * DOM も CSS も読み込まない（Node の試験から読めるように）。画面は panel.ts。
 */

export type VecoptPreset = OptimizePresetId | 'custom';

export interface VecoptSettings {
  /** 最適化する（既定 OFF）。OFF のあいだ出力は今までと同じ。 */
  on: boolean;
  preset: VecoptPreset;
  opts: OptimizeOptions;
  /** 「最適化」の区画が開いているか。 */
  open: boolean;
  /** 「細かく設定」が開いているか。 */
  fine: boolean;
}

export const VECOPT_KEY = 'assetmaker.vecopt';

export const DEFAULT_VECOPT: VecoptSettings = {
  on: false,
  preset: 'standard',
  opts: { ...OPTIMIZE_PRESETS.standard },
  open: true,
  fine: false,
};

const PRESET_IDS: OptimizePresetId[] = ['light', 'standard', 'strong'];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 保存値・外から来た値を、画面が扱える範囲へ直す。足りない・壊れた項目は標準の値にする。 */
export function sanitizeOptions(raw: unknown, base: OptimizeOptions = OPTIMIZE_PRESETS.standard): OptimizeOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof OptimizeOptions, unknown>>;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    simplify: fin(r.simplify) ? Math.round(clamp(r.simplify, 0, 1) * 100) / 100 : base.simplify,
    smooth: fin(r.smooth) ? Math.round(clamp(r.smooth, 0, 1) * 100) / 100 : base.smooth,
    cornerAngle: fin(r.cornerAngle) ? clamp(Math.round(r.cornerAngle / 5) * 5, 90, 175) : base.cornerAngle,
    minArea: fin(r.minArea) ? Math.round(clamp(r.minArea, 0, 50)) : base.minArea,
    precision: fin(r.precision) ? Math.round(clamp(r.precision, 0, 3)) : base.precision,
    dedupe: bool(r.dedupe, base.dedupe),
    mergeSameColor: bool(r.mergeSameColor, base.mergeSameColor),
    straighten: bool(r.straighten, base.straighten),
    repair: bool(r.repair, base.repair),
  };
}

const sameNum = (a: number, b: number) => Math.abs(a - b) < 1e-6;
export function sameOptions(a: OptimizeOptions, b: OptimizeOptions): boolean {
  return sameNum(a.simplify, b.simplify) && sameNum(a.smooth, b.smooth) && sameNum(a.cornerAngle, b.cornerAngle) &&
    sameNum(a.minArea, b.minArea) && sameNum(a.precision, b.precision) && a.dedupe === b.dedupe &&
    a.mergeSameColor === b.mergeSameColor && a.straighten === b.straighten && a.repair === b.repair;
}

/** 値がどれかのプリセットとすべて同じならその id、1 つでも違えば 'custom'。 */
export function detectPreset(o: OptimizeOptions): VecoptPreset {
  for (const id of PRESET_IDS) if (sameOptions(o, OPTIMIZE_PRESETS[id])) return id;
  return 'custom';
}

export function sanitizeVecopt(raw: unknown): VecoptSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof VecoptSettings, unknown>>;
  const savedPreset = PRESET_IDS.includes(r.preset as OptimizePresetId) ? (r.preset as OptimizePresetId) : r.preset === 'custom' ? 'custom' : null;
  // opts が無くて preset の id だけが保存されていたら、そのプリセットの値を使う。
  const base = savedPreset && savedPreset !== 'custom' ? OPTIMIZE_PRESETS[savedPreset] : OPTIMIZE_PRESETS.standard;
  const opts = sanitizeOptions(r.opts, base);
  // 'custom' と保存されていれば、値がプリセットと同じでも「カスタム」のまま。それ以外は値から決める（食い違いを防ぐ）。
  const preset: VecoptPreset = savedPreset === 'custom' ? 'custom' : detectPreset(opts);
  return {
    on: r.on === true,
    preset,
    opts,
    open: typeof r.open === 'boolean' ? r.open : DEFAULT_VECOPT.open,
    fine: typeof r.fine === 'boolean' ? r.fine : DEFAULT_VECOPT.fine,
  };
}

export function loadVecopt(storage: Pick<Storage, 'getItem'>): VecoptSettings {
  try {
    const raw = storage.getItem(VECOPT_KEY);
    if (raw) return sanitizeVecopt(JSON.parse(raw));
  } catch { /* 読めない・壊れている */ }
  return sanitizeVecopt(null);
}
export function saveVecopt(storage: Pick<Storage, 'setItem'>, s: VecoptSettings): void {
  try { storage.setItem(VECOPT_KEY, JSON.stringify(s)); } catch { /* 保存できなくても動く */ }
}

/** 部品を動かして値が変わったあとの preset（値がプリセットと同じならそれ、違えば 'custom'）。 */
export function presetAfterEdit(o: OptimizeOptions): VecoptPreset {
  return detectPreset(o);
}

/** 形に効く強さの目安（許す誤差 + 小さな図形を除く分）。プリセットの強弱の比べに使う。 */
export function strengthScore(o: OptimizeOptions): number {
  return o.simplify * o.simplify * 1.5 + o.smooth + o.minArea * 0.02;
}

/** 「弱くする」の行き先。今より弱いプリセットのうち一番強い物。無ければ null（= 最適化を切るのを勧める）。 */
export function weakerPreset(o: OptimizeOptions): OptimizePresetId | null {
  const now = strengthScore(o);
  let best: OptimizePresetId | null = null;
  for (const id of PRESET_IDS) {
    const s = strengthScore(OPTIMIZE_PRESETS[id]);
    if (s < now - 1e-6 && (best === null || s > strengthScore(OPTIMIZE_PRESETS[best]))) best = id;
  }
  return best;
}

// ---- 表の数字の書式 ----------------------------------------------------------------------------

const MINUS = '−';
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');

/** 増減の割合。「−32%」「+4%」「0%」。前が 0 のときは「—」。 */
export function fmtDelta(before: number, after: number): string {
  if (!(before > 0) || !Number.isFinite(after)) return '—';
  const p = Math.round(((after - before) / before) * 100);
  return p === 0 ? '0%' : p < 0 ? `${MINUS}${-p}%` : `+${p}%`;
}

/** ファイルの大きさ。1,024 B 未満は「812 B」、1 MB 未満は「412 KB」（整数）、それ以上は「1.2 MB」。 */
export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024).toLocaleString('en-US')} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export interface ReportRow { key: 'nodes' | 'shapes' | 'bytes'; label: string; before: string; after: string; delta: string }

export function reportRows(r: OptimizeReport): ReportRow[] {
  return [
    { key: 'nodes', label: '節点', before: fmtInt(r.before.nodes), after: fmtInt(r.after.nodes), delta: fmtDelta(r.before.nodes, r.after.nodes) },
    { key: 'shapes', label: '図形', before: fmtInt(r.before.shapes), after: fmtInt(r.after.shapes), delta: fmtDelta(r.before.shapes, r.after.shapes) },
    { key: 'bytes', label: 'サイズ', before: fmtSize(r.before.bytes), after: fmtSize(r.after.bytes), delta: fmtDelta(r.before.bytes, r.after.bytes) },
  ];
}

/** 見出しの右。OFF は「オフ」、計算前は「計算中」、できたら「サイズ −19%」（節点より効果が分かるのでバイトの減り）。 */
export function summaryText(on: boolean, hasShapes: boolean, report: OptimizeReport | null, failed = false): string {
  if (!on) return 'オフ';
  if (!hasShapes) return 'オン';
  if (failed) return '失敗';
  if (!report) return '計算中';
  return `サイズ ${fmtDelta(report.before.bytes, report.after.bytes)}`;
}

/** 4 行目の「形の差 0.4%」。警告のときは diff.warn（「形が変わっています（2.4%）」）をそのまま出す。 */
export function diffText(d: OptimizeDiff | null): { text: string; warn: boolean } {
  if (!d) return { text: '形の差 —', warn: false };
  if (d.warn) return { text: d.warn, warn: true };
  return { text: `形の差 ${(d.changed * 100).toFixed(1)}%`, warn: false };
}

// ---- 要求の番号（連打しても古い結果を出さない）--------------------------------------------------

export interface Seq { next(): number; current(): number; isCurrent(n: number): boolean }
export function createSeq(): Seq {
  let n = 0;
  return { next: () => ++n, current: () => n, isCurrent: (x) => x === n };
}

/** 最適化の設定 + 書き出しの設定が同じかを見る鍵（同じ鍵なら計算し直さない）。 */
export function optionsKey(o: OptimizeOptions, gapFiller: boolean): string {
  return JSON.stringify([o.simplify, o.smooth, o.cornerAngle, o.minArea, o.precision, o.dedupe, o.mergeSameColor, o.straighten, o.repair, gapFiller]);
}

/**
 * 警告が出ているときの手当て。座標の細かさが 2 未満なら、まず「細かさを 2 に戻す」（形が変わる原因かもしれない）。
 * 弱くできるなら「弱くする」。どちらも無ければ「最適化をオフに」を勧める。
 */
export interface WarnPlan { precision: boolean; weaker: boolean; advice: boolean }
export function warnPlan(o: OptimizeOptions): WarnPlan {
  const precision = o.precision < 2;
  const weaker = weakerPreset(o) !== null;
  return { precision, weaker, advice: !precision && !weaker };
}
