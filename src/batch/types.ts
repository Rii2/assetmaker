/**
 * Phase 7（一括処理）の契約。正本は docs/assetmaker/p67-contract.md の §5。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */
import type { ColorProtect, QuantizerId, RGBAImage, VectorImage, VectorizeOptions } from '../core/types.ts';
import type { LineArtOptions, MaskRefine } from '../cutout/types.ts';
import type { Denoise, FinishParams, RestoreMode } from '../restore/types.ts';
import type { OptimizeOptions } from '../vecopt/types.ts';

// ---- 手順 --------------------------------------------------------------------------------

/** 画像の手順（順番を入れ替えられる）と、ベクターの手順（いつも最後・この順）。 */
export type RasterStepKind = 'restore' | 'cutout' | 'lineart' | 'reduce';
export type VectorStepKind = 'vectorize' | 'optimize';
export type StepKind = RasterStepKind | VectorStepKind;
export const RASTER_STEP_KINDS: readonly RasterStepKind[] = ['restore', 'cutout', 'lineart', 'reduce'];
export const VECTOR_STEP_KINDS: readonly VectorStepKind[] = ['vectorize', 'optimize'];
export const STEP_META: Record<StepKind, { title: string; sub: string; ws: string }> = {
  restore: { title: '復元', sub: 'AI で高画質にする', ws: 'restore' },
  cutout: { title: '背景を除く', sub: '被写体だけ残す', ws: 'cutout' },
  lineart: { title: '線画を取り出す', sub: '線だけ残す', ws: 'cutout' },
  reduce: { title: '減色', sub: '色数をそろえる', ws: 'color' },
  vectorize: { title: 'ベクター化', sub: 'SVG にする', ws: 'vector' },
  optimize: { title: '最適化', sub: 'SVG を軽くする', ws: 'vector' },
};

export interface RestoreStep {
  kind: 'restore';
  mode: RestoreMode;
  /** illustration・anime・general: 2|3|4、pixel: 2..8。 */
  scale: number;
  denoise: Denoise;
  /** auto = GPU が空いていれば GPU・だめなら CPU。browser は一括では使わない。 */
  device: 'auto' | 'gpu' | 'cpu';
  finish: FinishParams;
}
export interface CutoutStep {
  kind: 'cutout';
  /** ai = AI サーバ（/api/matte）・border = 縁の色。 */
  method: 'ai' | 'border';
  /** border のときの範囲 0..100。 */
  tolerance: number;
  /** border のとき、縁とつながった所だけ除く。 */
  contiguous: boolean;
  refine: MaskRefine;
}
export interface LineArtStep {
  kind: 'lineart';
  options: LineArtOptions;
}
export interface ReduceStep {
  kind: 'reduce';
  /** 2..256。palette があれば無視。 */
  colors: number;
  quantizer: QuantizerId;
  protect: ColorProtect;
  /** 決まった色だけで減色する（'#rrggbb'・2..256 色）。null = 絵ごとに色を決める。 */
  palette: string[] | null;
  keepEdges: boolean;
}
export interface VectorizeStep {
  kind: 'vectorize';
  /** ベクター化の設定（paletteEdits は持たない）。 */
  options: VectorizeOptions;
}
export interface OptimizeStep {
  kind: 'optimize';
  options: OptimizeOptions;
}
export type StepBody = RestoreStep | CutoutStep | LineArtStep | ReduceStep | VectorizeStep | OptimizeStep;
/** enabled が false の手順は飛ばす（設定は残す）。 */
export type BatchStep = StepBody & { enabled: boolean };

export interface BatchOutputs {
  /** 画像の手順を通した後の絵（ベクター化の前）。 */
  png: boolean;
  /** ベクター化の結果（最適化が入っていればその後）。 */
  svg: boolean;
  /** レイヤー分けの PSD（線画・色ごと・下塗り・背景。04 ベクターの「PSD で書き出す」と同じ物）。 */
  psd: boolean;
  /** ファイル名の末尾に足す文字（例 '-out'）。空でもよい。 */
  suffix: string;
}

/** 手順のひとまとまり（プリセットとして保存する単位）。steps は各 kind 0..1 個。画像の手順 → ベクターの手順の順。 */
export interface Workflow {
  format: 'assetmaker-workflow';
  version: 1;
  name: string;
  steps: BatchStep[];
  outputs: BatchOutputs;
}

export interface SavedWorkflow {
  id: string;
  workflow: Workflow;
  createdAt: number;
}
export const WORKFLOWS_MAX = 30;

export class WorkflowParseError extends Error {}

/** 手順の並びの点検の結果。error があると実行できない。 */
export interface WorkflowIssue {
  level: 'error' | 'warn';
  /** 'no_output' | 'svg_needs_vectorize' | 'psd_needs_vectorize' | 'optimize_needs_vectorize' | 'needs_ai' | 'nothing_to_do' | 'order' | 'scale_too_large' */
  code: string;
  message: string;
  step?: StepKind;
}

// ---- 実行 --------------------------------------------------------------------------------

export const BATCH_MAX_ITEMS = 500;
/** 1 枚の入力の上限（画素）。超える絵は省く。 */
export const BATCH_INPUT_MAX_PIXELS = 24_000_000;
/** ZIP にまとめるときの出力の合計の上限（バイト）。超えそうならフォルダへの保存を案内する。 */
export const BATCH_ZIP_MAX_BYTES = 500_000_000;

export type ItemStatus = 'waiting' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled';
export const ITEM_STATUS_TITLE: Record<ItemStatus, string> = {
  waiting: '待ち', running: '処理中', done: '完了', failed: '失敗', skipped: '省いた', cancelled: '中止',
};

/** 一括にかける 1 枚。read は呼ばれた時にだけ中身を読む（先に全部は読まない）。 */
export interface BatchItem {
  id: string;
  /** 拡張子つきの名前。 */
  name: string;
  /** フォルダで選んだときの相対パス（'sub/a.png'）。1 枚ずつ選んだときは name と同じ。 */
  path: string;
  bytes: number;
  read(): Promise<Uint8Array>;
}

/** 1 枚の進み具合（画面の 1 行）。 */
export interface ItemState {
  id: string;
  status: ItemStatus;
  /** 今やっている・最後にやった手順。 */
  step: StepKind | 'decode' | 'write' | null;
  /** 失敗・省いた理由、または完了の一言（「3 ファイル・4.2 秒」）。 */
  message: string;
  /** 失敗の種類（やり直しで直る見込みがあるかの判断に使う）。 */
  code?: string;
  /** 書き出したファイル（保存先での相対パス）。 */
  outputs: { path: string; bytes: number }[];
  ms: number;
}

/** 手順の実体（worker・AI サーバ・エンコーダ）。試験では偽物を渡す。 */
export interface StepExecutors {
  /** バイト列を絵にする（PNG・JPEG・WebP・PSD は表示中のレイヤーの合成）。大きすぎる・読めないは BatchError。 */
  decode(bytes: Uint8Array, name: string, signal: AbortSignal): Promise<RGBAImage>;
  restore(img: RGBAImage, step: RestoreStep, ctx: StepContext): Promise<RGBAImage>;
  cutout(img: RGBAImage, step: CutoutStep, ctx: StepContext): Promise<RGBAImage>;
  lineart(img: RGBAImage, step: LineArtStep, ctx: StepContext): Promise<RGBAImage>;
  reduce(img: RGBAImage, step: ReduceStep, ctx: StepContext): Promise<RGBAImage>;
  vectorize(img: RGBAImage, step: VectorizeStep, ctx: StepContext): Promise<VectorImage>;
  optimize(v: VectorImage, step: OptimizeStep, ctx: StepContext): Promise<VectorImage>;
  encodePng(img: RGBAImage, signal: AbortSignal): Promise<Uint8Array>;
  /** 最適化の手順があれば、その「座標の細かさ」を precision に渡す。 */
  toSvg(v: VectorImage, precision: number | undefined): Uint8Array;
  /** レイヤー分けの PSD（画像の手順を通した後の絵から作る）。 */
  toPsd(img: RGBAImage, step: VectorizeStep, ctx: StepContext): Promise<Uint8Array>;
}
export interface StepContext {
  signal: AbortSignal;
  /** 手順の中の進み具合 0..1 と一言。 */
  onProgress(fraction: number, text?: string): void;
  /** 記録に 1 行足す（「GPU が使えないので CPU で処理します」など）。 */
  log(text: string): void;
}

/** 保存先。ZIP にためる物と、フォルダへ 1 つずつ書く物がある。 */
export interface BatchSink {
  /** path は保存先での相対パス。同じ path が来たら「名前 (2)」にして、実際に使った path を返す。 */
  write(path: string, data: Uint8Array): Promise<string>;
  /** write が返した path の中身を読み直す（結果をほかの画面で開く）。もう無い・読めないは BatchError('read_failed')。 */
  read?(path: string): Promise<Uint8Array>;
  /** ここまでに書いた合計（バイト）。 */
  readonly bytes: number;
}

export type BatchEvent =
  | { type: 'start'; total: number }
  | { type: 'item'; index: number; state: ItemState }
  | { type: 'step'; index: number; step: StepKind | 'decode' | 'write'; fraction: number; text?: string }
  | { type: 'log'; line: LogLine }
  | { type: 'end'; summary: BatchSummary };

export interface LogLine {
  /** ミリ秒の時刻（Date.now()）。 */
  at: number;
  level: 'info' | 'warn' | 'error';
  /** どの 1 枚の話か（全体の話は null）。 */
  item: string | null;
  text: string;
}

export interface BatchSummary {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  cancelled: number;
  /** まだ手を付けていない数（中止したとき）。 */
  waiting: number;
  files: number;
  bytes: number;
  ms: number;
}

export interface RunOptions {
  signal: AbortSignal;
  onEvent(ev: BatchEvent): void;
  /** 前の回の状態。あれば、which に当たる行だけやり直す（ほかは触らない）。 */
  previous?: ItemState[];
  /** all = 全部（既定）・failed = 失敗と中止だけ・waiting = まだの物だけ。 */
  which?: 'all' | 'failed' | 'waiting';
  now?(): number;
}

/** code: 'cancelled' | 'too_large' | 'unreadable' | 'ai_unavailable' | 'gpu_busy' | 'engine_failed' | 'write_failed' | 'read_failed' | 'zip_full' | 'internal' */
export class BatchError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ---- 今の設定から作る --------------------------------------------------------------------

/** 各ワークスペースの今の設定の写し（画面の枠が集めて渡す）。null = その画面をまだ使っていない（既定を使う）。 */
export interface CurrentSettings {
  restore: { step: Omit<RestoreStep, 'kind'>; applied: boolean } | null;
  cutout: { step: Omit<CutoutStep, 'kind'>; applied: boolean } | null;
  lineart: { step: Omit<LineArtStep, 'kind'>; applied: boolean } | null;
  reduce: Omit<ReduceStep, 'kind'>;
  vectorize: VectorizeOptions;
  optimize: { options: OptimizeOptions; enabled: boolean };
}
