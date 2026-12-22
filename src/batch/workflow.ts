// 一括処理の手順の並び（DOM に依らない）。契約 §5.1。試験は tests/batch.test.ts。
import { DEFAULT_OPTIONS } from '../core/types.ts';
import type { RGB, VectorizeOptions } from '../core/types.ts';
import { LINEART_DEFAULT, REFINE_DEFAULT } from '../cutout/types.ts';
import type { LineArtOptions, LineSource } from '../cutout/types.ts';
import { DEFAULT_FINISH } from '../restore/types.ts';
import type { Denoise, RestoreMode } from '../restore/types.ts';
import { OPTIMIZE_PRESETS } from '../vecopt/types.ts';
import type { OptimizeOptions } from '../vecopt/types.ts';
import { normalizeHex } from '../color/palette-io.ts';
import { sanitizeFixedPalette, sanitizeProtect, sanitizeQuantizer } from '../color/ui-model.ts';
import { RASTER_STEP_KINDS, WorkflowParseError } from './types.ts';
import type {
  BatchOutputs, BatchStep, CurrentSettings, CutoutStep, LineArtStep, OptimizeStep, RasterStepKind, ReduceStep, RestoreStep, StepKind,
  VectorizeStep, Workflow, WorkflowIssue,
} from './types.ts';

export const STEP_DEFAULTS: { restore: RestoreStep; cutout: CutoutStep; lineart: LineArtStep; reduce: ReduceStep; vectorize: VectorizeStep; optimize: OptimizeStep } = {
  restore: { kind: 'restore', mode: 'anime', scale: 2, denoise: 'none', device: 'auto', finish: { ...DEFAULT_FINISH } },   // 既定は Real-ESRGAN（restore/types.ts の DEFAULT_RESTORE_MODE）
  cutout: { kind: 'cutout', method: 'ai', tolerance: 12, contiguous: true, refine: { ...REFINE_DEFAULT } },
  lineart: { kind: 'lineart', options: { ...LINEART_DEFAULT } },
  reduce: { kind: 'reduce', colors: 32, quantizer: 'kmeans', protect: {}, palette: null, keepEdges: true },
  vectorize: { kind: 'vectorize', options: { ...DEFAULT_OPTIONS } },
  optimize: { kind: 'optimize', options: { ...OPTIMIZE_PRESETS.standard } },
};

const ALL_KINDS: readonly StepKind[] = ['restore', 'cutout', 'lineart', 'reduce', 'vectorize', 'optimize'];
export const WORKFLOW_NAME_MAX = 60;
const SUFFIX_MAX = 40;
const DEFAULT_NAME = '新しい手順';

// ---- 値を範囲に収める部品 -----------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function num(v: unknown, lo: number, hi: number, def: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
}
function int(v: unknown, lo: number, hi: number, def: number): number {
  return Math.round(num(v, lo, hi, def));
}
const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def);
function pick<T extends string>(v: unknown, allowed: readonly T[], def: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def;
}
const clone = <T>(v: T): T => structuredClone(v);

const RESTORE_MODES: readonly RestoreMode[] = ['illustration', 'anime', 'general', 'pixel'];
const DENOISES: readonly Denoise[] = ['conservative', 'none', 'denoise1', 'denoise2', 'denoise3'];
const LINE_SOURCES: readonly LineSource[] = ['inner', 'outer', 'both'];

/** Real-CUGAN の「弱」「中」は 2× のモデルにしか無い（ほかの倍率で頼むと、サーバが 1 枚ごとに断る）。 */
export const denoiseAllowed = (s: { mode: RestoreMode; scale: number }, d: Denoise): boolean =>
  s.mode !== 'illustration' || s.scale === 2 || (d !== 'denoise1' && d !== 'denoise2');

function sanitizeRestore(r: Record<string, unknown>): RestoreStep {
  const d = STEP_DEFAULTS.restore;
  const mode = pick(r.mode, RESTORE_MODES, d.mode);
  // pixel は 2..8、ほかは 2..4（整数）。
  const scale = mode === 'pixel' ? int(r.scale, 2, 8, d.scale) : int(r.scale, 2, 4, d.scale);
  const f = isObj(r.finish) ? r.finish : {};
  const denoise = pick(r.denoise, DENOISES, d.denoise);
  return {
    kind: 'restore', mode, scale,
    denoise: denoiseAllowed({ mode, scale }, denoise) ? denoise : 'conservative', // 02 復元と同じ直し方
    device: pick(r.device, ['auto', 'gpu', 'cpu'] as const, d.device), // browser は一括では使わない（auto に直す）
    finish: { strength: num(f.strength, 0, 1, d.finish.strength), colorLock: bool(f.colorLock, d.finish.colorLock), sharpen: num(f.sharpen, 0, 1, d.finish.sharpen) },
  };
}

function sanitizeCutout(r: Record<string, unknown>): CutoutStep {
  const d = STEP_DEFAULTS.cutout;
  const f = isObj(r.refine) ? r.refine : {};
  return {
    kind: 'cutout',
    method: pick(r.method, ['ai', 'border'] as const, d.method),
    tolerance: num(r.tolerance, 0, 100, d.tolerance),
    contiguous: bool(r.contiguous, d.contiguous),
    refine: { shift: num(f.shift, -5, 5, d.refine.shift), feather: num(f.feather, 0, 5, d.refine.feather), defringe: bool(f.defringe, d.refine.defringe) },
  };
}

function sanitizeLineArt(r: Record<string, unknown>): LineArtStep {
  const d = LINEART_DEFAULT;
  const o = isObj(r.options) ? r.options : {};
  let color: LineArtOptions['color'] = 'original';
  if (isObj(o.color)) {
    const c = o.color;
    color = { r: int(c.r, 0, 255, 0), g: int(c.g, 0, 255, 0), b: int(c.b, 0, 255, 0) } satisfies RGB;
  }
  return {
    kind: 'lineart',
    options: {
      source: pick(o.source, LINE_SOURCES, d.source),
      maxLightness: typeof o.maxLightness === 'number' && Number.isFinite(o.maxLightness) ? num(o.maxLightness, 0.05, 1, 0.35) : 'auto',
      maxWidth: typeof o.maxWidth === 'number' && Number.isFinite(o.maxWidth) ? num(o.maxWidth, 1, 400, 8) : 'auto',
      thickness: num(o.thickness, -3, 3, d.thickness),
      closeGaps: num(o.closeGaps, 0, 6, d.closeGaps),
      color,
      background: pick(o.background, ['transparent', 'white'] as const, d.background),
      outlineWidth: num(o.outlineWidth, 1, 12, d.outlineWidth),
    },
  };
}

function sanitizeReduce(r: Record<string, unknown>): ReduceStep {
  const d = STEP_DEFAULTS.reduce;
  let palette: string[] | null = null;
  if (Array.isArray(r.palette)) {
    const hs = r.palette.map((c) => (typeof c === 'string' ? normalizeHex(c) : null));
    // 不正な色だけ捨て、残りが 2 色以上ならそれを使う（256 色まで）。
    const ok = hs.filter((h): h is string => h !== null);
    if (hs.length <= 256 && ok.length >= 2) palette = ok;
  }
  return {
    kind: 'reduce',
    colors: int(r.colors, 2, 256, d.colors),
    quantizer: sanitizeQuantizer(r.quantizer),
    protect: sanitizeProtect(r.protect),
    palette,
    keepEdges: bool(r.keepEdges, d.keepEdges),
  };
}

/** VectorizeOptions: DEFAULT_OPTIONS の鍵と、任意の lineArt・quantizer・protect・fixedPalette だけを受ける。paletteEdits は捨てる。 */
function sanitizeVectorizeOptions(v: unknown): VectorizeOptions {
  const d = DEFAULT_OPTIONS;
  const o = isObj(v) ? v : {};
  const colors = typeof o.colors === 'number' && Number.isFinite(o.colors) ? Math.round(o.colors) : d.colors;
  const out: VectorizeOptions = {
    upscale: num(o.upscale, 0, 8, d.upscale),
    denoise: bool(o.denoise, d.denoise),
    colors: colors < 2 ? 0 : Math.min(256, colors), // 0 = 自動
    speckle: num(o.speckle, 0, 100, d.speckle),
    smoothness: num(o.smoothness, 0.1, 5, d.smoothness),
    cornerAngle: num(o.cornerAngle, 90, 175, d.cornerAngle),
    layering: pick(o.layering, ['stacked', 'cutouts'] as const, d.layering),
    removeBackground: bool(o.removeBackground, d.removeBackground),
  };
  if (isObj(o.lineArt)) {
    const l = o.lineArt;
    out.lineArt = {
      maxLightness: typeof l.maxLightness === 'number' && Number.isFinite(l.maxLightness) ? num(l.maxLightness, 0.05, 1, 0.35) : 'auto',
      maxWidth: typeof l.maxWidth === 'number' && Number.isFinite(l.maxWidth) ? num(l.maxWidth, 1, 400, 8) : 'auto',
    };
  }
  if (typeof o.quantizer === 'string') {
    const q = sanitizeQuantizer(o.quantizer);
    if (q !== 'kmeans') out.quantizer = q;
  }
  const protect = sanitizeProtect(o.protect);
  if (Object.keys(protect).length) out.protect = protect;
  const fp = sanitizeFixedPalette(o.fixedPalette);
  if (fp) out.fixedPalette = fp;
  return out;
}

function sanitizeOptimizeOptions(v: unknown): OptimizeOptions {
  const d = STEP_DEFAULTS.optimize.options;
  const o = isObj(v) ? v : {};
  return {
    simplify: num(o.simplify, 0, 1, d.simplify),
    smooth: num(o.smooth, 0, 1, d.smooth),
    cornerAngle: num(o.cornerAngle, 90, 175, d.cornerAngle),
    minArea: num(o.minArea, 0, 10000, d.minArea),
    precision: int(o.precision, 0, 3, d.precision),
    dedupe: bool(o.dedupe, d.dedupe),
    mergeSameColor: bool(o.mergeSameColor, d.mergeSameColor),
    straighten: bool(o.straighten, d.straighten),
    repair: bool(o.repair, d.repair),
  };
}

/** 1 つの手順を、知っている鍵だけ・範囲内の値にする。kind が知らない物なら null。 */
function sanitizeStep(raw: unknown): BatchStep | null {
  if (!isObj(raw) || typeof raw.kind !== 'string' || !(ALL_KINDS as readonly string[]).includes(raw.kind)) return null;
  const enabled = raw.enabled === true;
  switch (raw.kind as StepKind) {
    case 'restore': return { ...sanitizeRestore(raw), enabled };
    case 'cutout': return { ...sanitizeCutout(raw), enabled };
    case 'lineart': return { ...sanitizeLineArt(raw), enabled };
    case 'reduce': return { ...sanitizeReduce(raw), enabled };
    case 'vectorize': return { kind: 'vectorize', options: sanitizeVectorizeOptions(raw.options), enabled };
    case 'optimize': return { kind: 'optimize', options: sanitizeOptimizeOptions(raw.options), enabled };
  }
}

function sanitizeName(v: unknown): string {
  return (typeof v === 'string' ? v.trim().slice(0, WORKFLOW_NAME_MAX).trim() : '') || DEFAULT_NAME;
}

function sanitizeSuffix(v: unknown): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, SUFFIX_MAX);
}

function sanitizeOutputs(v: unknown): BatchOutputs {
  const o = isObj(v) ? v : {};
  return { png: bool(o.png, true), svg: bool(o.svg, false), psd: bool(o.psd, false), suffix: sanitizeSuffix(o.suffix) };
}

export function defaultStep(kind: StepKind): BatchStep {
  return { ...clone(STEP_DEFAULTS[kind]), enabled: false } as BatchStep;
}

// ---- 公開 ---------------------------------------------------------------------------------

export function emptyWorkflow(name: string = DEFAULT_NAME): Workflow {
  return {
    format: 'assetmaker-workflow', version: 1, name: sanitizeName(name),
    steps: ALL_KINDS.map(defaultStep),
    outputs: { png: true, svg: false, psd: false, suffix: '' },
  };
}

/**
 * 各 kind 1 つに（最初の物を残す）・足りない kind は既定で足す（enabled: false）・画像の手順 → vectorize → optimize の順に・値を範囲に収める。
 * 画像の手順の並びは、与えられた並びを保つ（足りない物は後ろに既定の順で足す）。入力は書き換えない。
 */
export function normalizeWorkflow(w: Workflow): Workflow {
  const src = Array.isArray(w?.steps) ? w.steps : [];
  const byKind = new Map<StepKind, BatchStep>();
  const rasterOrder: RasterStepKind[] = [];
  for (const raw of src) {
    const s = sanitizeStep(raw);
    if (!s || byKind.has(s.kind)) continue;
    byKind.set(s.kind, s);
    if ((RASTER_STEP_KINDS as readonly string[]).includes(s.kind)) rasterOrder.push(s.kind as RasterStepKind);
  }
  for (const k of RASTER_STEP_KINDS) if (!rasterOrder.includes(k)) rasterOrder.push(k);
  const order: StepKind[] = [...rasterOrder, 'vectorize', 'optimize'];
  return {
    format: 'assetmaker-workflow', version: 1,
    name: sanitizeName(w?.name),
    steps: order.map((k) => byKind.get(k) ?? defaultStep(k)),
    outputs: sanitizeOutputs(w?.outputs),
  };
}

/** 画像の手順どうしで 1 つ入れ替える。端・ない kind のときは何もしない（同じ物を返す）。 */
export function moveStep(w: Workflow, kind: RasterStepKind, delta: -1 | 1): Workflow {
  const rasterIdx: number[] = [];
  w.steps.forEach((s, i) => { if ((RASTER_STEP_KINDS as readonly string[]).includes(s.kind)) rasterIdx.push(i); });
  const pos = rasterIdx.findIndex((i) => w.steps[i].kind === kind);
  const to = pos + delta;
  if (pos < 0 || to < 0 || to >= rasterIdx.length) return w;
  const steps = w.steps.slice();
  const a = rasterIdx[pos], b = rasterIdx[to];
  [steps[a], steps[b]] = [steps[b], steps[a]];
  return { ...w, steps };
}

const stepOf = (w: Workflow, kind: StepKind): BatchStep | undefined => w.steps.find((s) => s.kind === kind);
const isOn = (w: Workflow, kind: StepKind): boolean => stepOf(w, kind)?.enabled === true;
const indexOfKind = (w: Workflow, kind: StepKind): number => w.steps.findIndex((s) => s.kind === kind);

/** AI（サーバ）が要る手順があるか。 */
export function needsAi(w: Workflow): boolean {
  // ドット絵の復元（整数倍）と、背景の「縁の色」は AI サーバを呼ばない。
  return w.steps.some((s) => s.enabled && ((s.kind === 'restore' && s.mode !== 'pixel') || (s.kind === 'cutout' && s.method === 'ai')));
}

export function validateWorkflow(w: Workflow, env: { ai: boolean }): WorkflowIssue[] {
  const out: WorkflowIssue[] = [];
  const o = w.outputs;
  if (!o.png && !o.svg && !o.psd) out.push({ level: 'error', code: 'no_output', message: '出力が選ばれていません。PNG・SVG・PSD のどれかを入れてください' });
  if (o.svg && !isOn(w, 'vectorize')) out.push({ level: 'error', code: 'svg_needs_vectorize', message: 'SVG を出すにはベクター化を入れてください', step: 'vectorize' });
  if (o.psd && !isOn(w, 'vectorize')) out.push({ level: 'error', code: 'psd_needs_vectorize', message: 'PSD を出すにはベクター化を入れてください', step: 'vectorize' });
  if (isOn(w, 'optimize') && !isOn(w, 'vectorize')) out.push({ level: 'error', code: 'optimize_needs_vectorize', message: '最適化はベクター化の後に行います。ベクター化を入れてください', step: 'optimize' });
  if (!env.ai && needsAi(w)) {
    const r = w.steps.some((x) => x.enabled && x.kind === 'restore' && x.mode !== 'pixel');
    out.push({ level: 'error', code: 'needs_ai', message: 'AI サーバに届きません。復元と、背景を除く（AI）は使えません', step: r ? 'restore' : 'cutout' });
  }
  const rs = stepOf(w, 'restore');
  if (rs?.enabled && rs.kind === 'restore' && rs.mode !== 'pixel' && rs.scale > 4) {
    out.push({ level: 'warn', code: 'scale_too_large', message: `復元の倍率 ${rs.scale}× は大きすぎます。時間とメモリがかかります`, step: 'restore' });
  }
  if (!w.steps.some((s) => s.enabled)) out.push({ level: 'warn', code: 'nothing_to_do', message: '手順がありません。PNG に変換するだけになります' });
  const iRestore = indexOfKind(w, 'restore'), iReduce = indexOfKind(w, 'reduce'), iCut = indexOfKind(w, 'cutout'), iLine = indexOfKind(w, 'lineart');
  if (isOn(w, 'restore') && isOn(w, 'reduce') && iReduce < iRestore) {
    out.push({ level: 'warn', code: 'order', message: '減色の後に復元があります。色が増え直します', step: 'restore' });
  }
  if (isOn(w, 'cutout') && isOn(w, 'lineart') && iLine < iCut) {
    out.push({ level: 'warn', code: 'order', message: '線画の後に背景を除く手順があります。線だけの絵に背景の除去は不要です', step: 'cutout' });
  }
  return out;
}

/** 書き出した中身に効く設定の指紋（入れてある手順と末尾の文字）。前の回と違えば、書けた分を引き継がない。 */
export function outputSig(w: Workflow): string {
  const n = normalizeWorkflow(w);
  return JSON.stringify([n.steps.filter((s) => s.enabled), n.outputs.suffix]);
}

/** 記録や一覧に出す、手順 1 つの短い名前（「復元 2×」「32 色」）。 */
export function stepText(s: BatchStep): string {
  switch (s.kind) {
    case 'restore': return `復元 ${s.scale}×`;
    case 'cutout': return '背景を除く';
    case 'lineart': return '線画';
    case 'reduce': return `${s.palette ? s.palette.length : s.colors} 色`;
    case 'vectorize': return 'ベクター化';
    case 'optimize': return '最適化';
  }
}

/** 「復元 2× → 背景を除く → 32 色 → SVG・PSD」。手順が無く PNG だけなら「PNG に変換」。 */
export function describeWorkflow(w: Workflow): string {
  const steps = w.steps.filter((s) => s.enabled && s.kind !== 'vectorize' && s.kind !== 'optimize').map(stepText);
  const outs = [w.outputs.png ? 'PNG' : '', w.outputs.svg ? 'SVG' : '', w.outputs.psd ? 'PSD' : ''].filter(Boolean).join('・');
  if (!outs) return steps.length ? `${steps.join(' → ')}（出力なし）` : '出力なし';
  if (!steps.length) return `${outs} に変換`;
  return [...steps, outs].join(' → ');
}

/** 各ワークスペースの今の設定から手順を作る。使った（applied）手順だけ enabled・減色はパレットを当てているときだけ。 */
export function workflowFromSettings(s: CurrentSettings, name: string): Workflow {
  const palette = s.reduce.palette && s.reduce.palette.length >= 2 ? s.reduce.palette : null;
  const raw: Workflow = {
    format: 'assetmaker-workflow', version: 1, name,
    steps: [
      { ...(s.restore?.step ?? STEP_DEFAULTS.restore), kind: 'restore', enabled: s.restore?.applied === true },
      { ...(s.cutout?.step ?? STEP_DEFAULTS.cutout), kind: 'cutout', enabled: s.cutout?.applied === true },
      { ...(s.lineart?.step ?? STEP_DEFAULTS.lineart), kind: 'lineart', enabled: s.lineart?.applied === true },
      { ...s.reduce, kind: 'reduce', enabled: palette !== null },
      { kind: 'vectorize', options: s.vectorize, enabled: true },
      { kind: 'optimize', options: s.optimize.options, enabled: s.optimize.enabled },
    ] as BatchStep[],
    outputs: { png: true, svg: true, psd: false, suffix: '' },
  };
  return normalizeWorkflow(raw);
}

export function serializeWorkflow(w: Workflow): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(normalizeWorkflow(w), null, 2) + '\n');
}

const PARSE_MAX_BYTES = 1_000_000;

export function parseWorkflow(bytes: Uint8Array): Workflow {
  if (bytes.length > PARSE_MAX_BYTES) throw new WorkflowParseError('ファイルが大きすぎます（1 MB まで）');
  let text = new TextDecoder('utf-8').decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WorkflowParseError('手順のファイルを読めませんでした（JSON として壊れています）');
  }
  if (!isObj(json) || json.format !== 'assetmaker-workflow') throw new WorkflowParseError('アセットメーカーの手順のファイルではありません');
  if (json.version !== 1) throw new WorkflowParseError(`この版の手順のファイルは読めません（version ${String(json.version)}）`);
  if (!Array.isArray(json.steps)) throw new WorkflowParseError('手順のファイルに steps がありません');
  return normalizeWorkflow({ format: 'assetmaker-workflow', version: 1, name: json.name as string, steps: json.steps as BatchStep[], outputs: json.outputs as BatchOutputs });
}

// ---- 組み込み -----------------------------------------------------------------------------

function builtin(name: string, on: Partial<Record<StepKind, Record<string, unknown>>>, outputs: Partial<BatchOutputs>): Workflow {
  const w = emptyWorkflow(name);
  w.steps = w.steps.map((s) => (on[s.kind] ? ({ ...s, ...on[s.kind], enabled: true } as BatchStep) : s));
  w.outputs = { ...w.outputs, ...outputs };
  return normalizeWorkflow(w);
}

export const BUILTIN_WORKFLOWS: readonly Workflow[] = [
  builtin('きれいにする', { restore: { scale: 2 } }, { png: true }),
  builtin('背景を除く', { cutout: { method: 'ai' } }, { png: true }),
  builtin('32 色にそろえる', { reduce: { colors: 32 } }, { png: true }),
  builtin('素材にする', { restore: { scale: 4 }, cutout: { method: 'ai' }, reduce: { colors: 32 }, vectorize: {}, optimize: {} }, { png: true, svg: true, psd: true }),
];
