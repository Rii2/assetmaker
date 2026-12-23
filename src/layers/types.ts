// Phase 2（PSD のレイヤー別加工）の契約。docs/assetmaker/p2-contract.md と対。
// このファイルは主（設計）の持ち物。担当は書き換えず、足りない物は報告する。
// DOM なし・Node（--experimental-strip-types）でも読める形に保つ（enum・実行時 import を足さない）。
import type { DocColor } from '../delivery/doc-color.ts';
import type { RGBAImage } from '../core/types.ts';
import type { Denoise, FidelityReport } from '../restore/types.ts';

/** psd-composite.ts と同じ。children の添字の列（"0/3/1"）。開いている間は変わらない。 */
export type LayerKey = string;

// =============================================================================================
// 1. 加工（op）

export type LayerOpId = 'ai-clean' | 'remove-bg' | 'reduce' | 'edges' | 'denoise' | 'redraw';

/** AI でくっきり: AI で 2 倍 → 色と形を元に固定 → 元の大きさへ戻す。大きさと位置は変わらない。 */
export interface AiCleanParams {
  mode: 'illustration' | 'anime' | 'general';
  denoise: Denoise;
  /** 0..1。AI の細部をどれだけ混ぜるか（復元の「強さ」と同じ）。 */
  strength: number;
}
/** 背景を除く: 縁に一番多い色を背景とみなして透明にする。 */
export interface RemoveBgParams {
  /** 'color' = 縁の色を透明に（未指定はこれ）。'ai' = AI で被写体を切り抜く（Phase 5・AI サーバが要る。tolerance と contiguous は使わない）。 */
  mode?: 'color' | 'ai';
  /** 0..100。背景色からどれだけ離れた色まで除くか。 */
  tolerance: number;
  /** true = 縁からつながっている所だけ除く。false = 絵の中の同じ色も除く。 */
  contiguous: boolean;
  /** 0..3 px。切り口のぼかし。 */
  feather: number;
}
/** 減色: 色数を N 色にまとめる。 */
export interface ReduceParams {
  /** 2..64 */
  colors: number;
  /** true = 色の境目のなめらかさ（中間色）を保つ。 */
  keepEdges: boolean;
}
/** 縁を整える（輪郭補正）: 透明との境目だけを直す。 */
export interface EdgesParams {
  /** 縁に残った背景色（白・黒のにじみ）を内側の色で置き換える。 */
  defringe: boolean;
  /** -3..3 px。負 = 縮める、正 = 広げる。 */
  shift: number;
  /** 0..3。階段状の縁をなめらかにする強さ。 */
  smooth: number;
}
/** ノイズ除去: 輪郭を残して平らな所のざらつきを消す（AI なし）。 */
export interface DenoiseParams {
  level: 1 | 2 | 3;
}
/** ベクターで描き直す: レイヤーをベクター化して同じ大きさで描き直す（塗りの平らな絵向け）。 */
export interface RedrawParams {
  /** 0 = 自動、2..64 */
  colors: number;
  /** 0..1。大きいほど線がなめらか（ベクター化の smoothness と同じ）。 */
  smoothness: number;
}

export type LayerOp =
  | { id: 'ai-clean'; params: AiCleanParams }
  | { id: 'remove-bg'; params: RemoveBgParams }
  | { id: 'reduce'; params: ReduceParams }
  | { id: 'edges'; params: EdgesParams }
  | { id: 'denoise'; params: DenoiseParams }
  | { id: 'redraw'; params: RedrawParams };

export const OP_DEFAULTS: { [K in LayerOpId]: Extract<LayerOp, { id: K }>['params'] } = {
  'ai-clean': { mode: 'anime', denoise: 'none', strength: 0.7 },   // 既定は Real-ESRGAN（Real-CUGAN はライセンス未確認）
  'remove-bg': { tolerance: 12, contiguous: true, feather: 1 },
  reduce: { colors: 16, keepEdges: true },
  edges: { defringe: true, shift: 0, smooth: 1 },
  denoise: { level: 2 },
  redraw: { colors: 0, smoothness: 0.35 },
};

/** 画面に出す名前。title = 加工の名前、sub = 1 行の説明（12 字前後）。 */
export const OP_META: { [K in LayerOpId]: { title: string; sub: string; needsAi: boolean } } = {
  'ai-clean': { title: 'AI でくっきり', sub: 'ぼけとノイズを直す', needsAi: true },
  'remove-bg': { title: '背景を除く', sub: '縁の色を透明に', needsAi: false },
  reduce: { title: '減色', sub: '色数をまとめる', needsAi: false },
  edges: { title: '縁を整える', sub: 'にじみとギザギザ', needsAi: false },
  denoise: { title: 'ノイズ除去', sub: 'ざらつきを消す', needsAi: false },
  redraw: { title: 'ベクターで描き直す', sub: '塗りをくっきり', needsAi: false },
};

const DENOISE_LEVEL = ['', '弱', '中', '強'];

/** 履歴・レイヤーの札に出す短い名前（例「減色 16 色」）。worker と画面の両方が使う。 */
export function opLabel(op: LayerOp): string {
  switch (op.id) {
    case 'ai-clean': return OP_META['ai-clean'].title;
    case 'remove-bg': return op.params.mode === 'ai' ? `${OP_META['remove-bg'].title}（AI）` : OP_META['remove-bg'].title;
    case 'reduce': return `減色 ${op.params.colors} 色`;
    case 'edges': return OP_META.edges.title;
    case 'denoise': return `ノイズ除去 ${DENOISE_LEVEL[op.params.level] ?? ''}`.trim();
    case 'redraw': return OP_META.redraw.title;
  }
}

/** レイヤーの画素。left/top はキャンバス上の位置（キャンバスの外にはみ出してよい）。 */
export interface LayerPixels extends RGBAImage {
  left: number;
  top: number;
}

export interface AiRequest {
  mode: 'illustration' | 'anime' | 'general';
  scale: 2 | 3 | 4;
  denoise: Denoise;
}
export interface AiInfo { engine: string; model: string; device: 'gpu' | 'cpu'; seconds: number }
/**
 * AI サーバを 1 回呼ぶ。input は不透明な画像（透明は呼ぶ側が bleed で埋めてから渡す）。
 * 戻りは input の scale 倍。失敗は Error（code を持つ: 'ai_unavailable' | 'gpu_busy' | 'too_large' | 'cancelled' | 'engine_failed'）。
 */
export type AiFn = (input: RGBAImage, req: AiRequest, signal?: AbortSignal) => Promise<{ image: RGBAImage; info: AiInfo }>;

/** 図形の列を w×h の画像に描く（export/render.ts の Renderer と同じ形）。 */
export type OpRenderer = (shapes: unknown, srcW: number, srcH: number, scale: number) => Promise<RGBAImage>;

export interface OpContext {
  canvas: { width: number; height: number };
  /** 無いときに 'ai-clean' を頼まれたら code 'ai_unavailable' の Error。 */
  ai?: AiFn;
  /** 'remove-bg' の mode 'ai' が使う（Phase 5）。無いときに頼まれたら code 'ai_unavailable' の Error。 */
  matte?: import('../cutout/types.ts').MatteFn;
  /** 'redraw' が使う。既定は worker が渡す（renderCanvas / 試験では renderSharp）。 */
  render?: OpRenderer;
  signal?: AbortSignal;
}

export interface OpOutput {
  /** 加工後の画素。skipped のときは入力そのもの。 */
  image: RGBAImage;
  left: number;
  top: number;
  /** 結果の一言（例「背景 #ffffff を除きました（62%）」）。画面にそのまま出す。 */
  note?: string;
  /** note が注意（黄）か。 */
  warn?: boolean;
  /** 'ai-clean' だけ: 元の画素と比べた忠実度。 */
  report?: FidelityReport;
  /** 加工しなかった理由（例「透明な部分がありません」）。あるとき image は入力のまま。 */
  skipped?: string;
}

/** 加工の本体（src/layers/ops.ts）。入力は書き換えない。 */
export type RunOp = (op: LayerOp, src: LayerPixels, ctx: OpContext) => Promise<OpOutput>;

/** Error に code を付ける共通の形。 */
export class LayerOpError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'LayerOpError';
    this.code = code;
  }
}

// =============================================================================================
// 2. 文書 worker の口（psd-doc-worker.ts）

export type LayerKind = 'raster' | 'group' | 'text' | 'adjustment' | 'shape' | 'smart' | 'empty';

/** 開いた時点の情報（ファイルの素の状態）。上から順（パネルと同じ）。 */
export interface LayerInfo {
  key: LayerKey;
  name: string;
  depth: number;
  isGroup: boolean;
  hidden: boolean;
  opacity: number;
  blendMode: string | null;
  thumb: RGBAImage | null;
  kind: LayerKind;
  /** 加工できる画素があるか（kind が raster でも 0×0 なら false）。 */
  hasPixels: boolean;
  width: number;
  height: number;
  left: number;
  top: number;
  clipping: boolean;
  hasMask: boolean;
  /** 塗りが平ら（export/psd.ts の isFlatColor）。「ベクターで描き直す」向きの目印。 */
  flat: boolean;
}

/** 履歴に載る 1 レイヤーの状態。rev 0 = ファイルの元の画素。 */
export interface StateEntry {
  key: LayerKey;
  hidden: boolean;
  opacity: number;
  deleted: boolean;
  name: string;
  rev: number;
}

/** 画素が変わったレイヤーの今の姿。 */
export interface LayerUpdate {
  key: LayerKey;
  rev: number;
  /** 元の画素から今までに掛けた加工の名前（opLabel）。rev 0 は空。 */
  chain: string[];
  thumb: RGBAImage | null;
  width: number;
  height: number;
  left: number;
  top: number;
}

export interface OpenResult {
  width: number;
  height: number;
  /** PSD の色の設定と細かさ（画面に 1 行で出す）。 */
  color?: DocColor;
  layers: LayerInfo[];
  states: StateEntry[];
  composite: RGBAImage;
  warnings: string[];
}

/** set / state の戻り。states は worker が持つ正の状態（画面はこれに合わせる）。 */
export interface SetResult {
  composite: RGBAImage;
  warnings: string[];
  states: StateEntry[];
  /** rev が変わったレイヤー。 */
  updates: LayerUpdate[];
  /** state で頼まれた rev が既に捨てられていたレイヤー（今の rev のまま）。 */
  missing: LayerKey[];
}

export interface LayerChange {
  key: LayerKey;
  hidden?: boolean;
  opacity?: number;
  deleted?: boolean;
  /** 名前の変更。前後の空白は落とす。空は無視。255 字まで。 */
  name?: string;
  /** 0 だけ受ける（元の画素に戻す）。 */
  rev?: 0;
}

export interface AiConfig { baseUrl: string }

export type ProcessStatus = 'done' | 'skipped' | 'failed';
export interface ProcessEntry {
  key: LayerKey;
  name: string;
  status: ProcessStatus;
  /** done: OpOutput.note / skipped: 理由 / failed: エラーの文。 */
  note?: string;
  warn?: boolean;
  report?: FidelityReport;
}
export interface ProcessResult extends SetResult {
  /** 頼まれた順。グループは中の画素レイヤーに開いて数える。 */
  results: ProcessEntry[];
}

export interface PreviewResult {
  /** キャンバスと同じ大きさ。view 'composite' = 全体の合成、'solo' = そのレイヤーだけ。 */
  before: RGBAImage;
  after: RGBAImage;
  note?: string;
  warn?: boolean;
  report?: FidelityReport;
  skipped?: string;
}

export interface UpscaleReportEntry {
  name: string;
  method: 'vector' | 'smooth' | 'ai' | 'skipped';
  note?: string;
}

export type DocRequest =
  | { id: number; type: 'open'; bytes: ArrayBuffer }
  | { id: number; type: 'set'; changes: LayerChange[] }
  | { id: number; type: 'state'; states: StateEntry[] }
  | { id: number; type: 'save' }
  /** enlarge: 塗りが平らでないレイヤーの拡大のしかた。'ai' は ai が要る。 */
  | { id: number; type: 'upscale'; scale: number; enlarge?: 'smooth' | 'ai'; ai?: AiConfig }
  /** keys のレイヤー（グループは中身）へ op を掛けて rev を進める。全部終わるまで状態は変えない（中止・失敗は全体を取り消す）。 */
  | { id: number; type: 'process'; keys: LayerKey[]; op: LayerOp; ai?: AiConfig }
  /** 1 枚だけ加工してみる。状態は変えない。同じ key・op の process は結果を使い回す。 */
  | { id: number; type: 'preview'; key: LayerKey; op: LayerOp; view: 'composite' | 'solo'; ai?: AiConfig }
  /** keys を 1 つのファイルに書き出す。svg = レイヤーごとの <g>、png = keys を合成した 1 枚（キャンバスの大きさ）。 */
  | { id: number; type: 'export'; keys: LayerKey[]; format: 'svg' | 'png' }
  /** target の process / preview / upscale を止める。target には code 'cancelled' の error が返る。 */
  | { id: number; type: 'cancel'; target: number };

export type DocErrorCode = 'cancelled' | 'ai_unavailable' | 'gpu_busy' | 'too_large' | 'engine_failed' | 'internal';

export type DocReply =
  | ({ id: number; type: 'ok'; op: 'open' } & OpenResult)
  | ({ id: number; type: 'ok'; op: 'set' | 'state' } & SetResult)
  | { id: number; type: 'ok'; op: 'save'; bytes: ArrayBuffer }
  | { id: number; type: 'ok'; op: 'upscale'; bytes: ArrayBuffer; report: UpscaleReportEntry[]; warnings: string[]; scale: number }
  | ({ id: number; type: 'ok'; op: 'process' } & ProcessResult)
  | ({ id: number; type: 'ok'; op: 'preview' } & PreviewResult)
  | { id: number; type: 'ok'; op: 'export'; bytes: ArrayBuffer; mime: string; ext: 'svg' | 'png' }
  | { id: number; type: 'ok'; op: 'cancel' }
  /** process / upscale の途中経過（返信ではない。id は元の依頼）。done 枚目を処理中（0 始まりではなく、終わった枚数）。 */
  | { id: number; type: 'progress'; done: number; total: number; name: string }
  | { id: number; type: 'error'; message: string; code?: DocErrorCode };

/** worker が持つ加工後の画素（rev 1 以上）の合計の上限。超えたら、今の状態が使っていない古い rev から捨てる。 */
export const REV_BUDGET_BYTES = 384 * 1024 * 1024;
/** AI に渡せるレイヤーの最小の辺。これ未満は skipped。 */
export const AI_MIN_SIDE = 16;
