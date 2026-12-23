/**
 * Phase 6（キャラクターのパーツ分け）の契約。正本は docs/assetmaker/p67-contract.md の §3。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 */
import type { RGBAImage } from '../core/types.ts';
import type { BrushStroke, Mask } from '../cutout/types.ts';

// ---- パーツ ------------------------------------------------------------------------------

/** 計画書の 10 種 + 自由な名前。 */
export type PartKind = 'head' | 'face' | 'eye' | 'mouth' | 'ear' | 'hair' | 'body' | 'arm' | 'leg' | 'accessory' | 'custom';
/** 名前の札に並べる順（計画書の順）。custom は含めない。 */
export const PART_KINDS: readonly Exclude<PartKind, 'custom'>[] = ['head', 'face', 'eye', 'mouth', 'ear', 'hair', 'body', 'arm', 'leg', 'accessory'];
/** title = 画面の名前・slug = ファイル名に使う英字。 */
export const PART_KIND_META: Record<PartKind, { title: string; slug: string }> = {
  head: { title: '頭', slug: 'head' },
  face: { title: '顔', slug: 'face' },
  eye: { title: '目', slug: 'eye' },
  mouth: { title: '口', slug: 'mouth' },
  ear: { title: '耳', slug: 'ear' },
  hair: { title: '髪', slug: 'hair' },
  body: { title: '胴体', slug: 'body' },
  arm: { title: '腕', slug: 'arm' },
  leg: { title: '足', slug: 'leg' },
  accessory: { title: '装飾品', slug: 'accessory' },
  custom: { title: 'パーツ', slug: 'part' },
};
/** 色分けの色（足した順に回す。パーツの見分け用で、絵の色とは関係ない）。 */
export const PART_COLORS: readonly string[] = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#6e56cf', '#d6409f', '#978365', '#8b8d98'];

export const PARTS_MAX = 32;
/** パーツ分けが受ける入力の上限（画素）。AI サーバの上限と同じ。 */
export const PARTS_MAX_PIXELS = 16_000_000;

/** パーツのマスク。外接矩形で切って持つ（全面のマスクを何枚も持たない）。空は width・height 0。255 = パーツ。 */
export interface PartMask {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array;
}

/** AI の自動パーツ分けで作った絵（隠れていた所も描いてある）。マスクは「見えている所」。契約: docs/assetmaker/autosplit-contract.md §5。 */
export interface PartLayer {
  readonly image: RGBAImage;
  /** 元の絵の中の左上。 */
  readonly x: number;
  readonly y: number;
  /** 分けたときに見えていた割合（image と同じ大きさ・0..255）。今のマスクとの差が、あとから手で直した所。 */
  readonly visible: Uint8Array;
}

/** 1 つのパーツ。書き換えない（変えるときは新しい物を作る。履歴が同じ PartMask を共有するため）。 */
export interface Part {
  readonly id: string;
  readonly name: string;
  readonly kind: PartKind;
  /** '#rrggbb'。色分けの色。 */
  readonly color: string;
  readonly visible: boolean;
  readonly mask: PartMask;
  /** あれば、隠れていた所の絵も持っている。 */
  readonly layer?: PartLayer;
}

/** パーツの並び。先頭 = 一番手前。書き換えない。 */
export interface PartsState {
  readonly width: number;
  readonly height: number;
  readonly parts: readonly Part[];
  /** 次に振る id の番号（'p1'・'p2'…。消しても戻さない）。 */
  readonly nextId: number;
}

/** 画面に渡す軽い情報（マスクは worker が持つ）。 */
export interface PartInfo {
  id: string;
  name: string;
  kind: PartKind;
  color: string;
  visible: boolean;
  /** 空のパーツは null。 */
  bbox: { x: number; y: number; width: number; height: number } | null;
  /** 画素数（マスク ≥ 128 かつ絵のアルファ > 0）。 */
  area: number;
  /** 被写体（アルファ > 0 の画素）に占める割合 0..1。 */
  share: number;
  /** 隠れていた所の絵も持っている（AI で全部分けた物）。 */
  full?: boolean;
}

// ---- 選び方 ------------------------------------------------------------------------------

export type PartTool = 'ai' | 'region' | 'brush' | 'lasso';
export const PART_TOOL_META: Record<PartTool, { title: string; sub: string; tip: string; needsAi?: boolean }> = {
  ai: { title: 'AI', sub: '物を選ぶ', tip: 'クリックした物を選ぶ', needsAi: true },
  region: { title: '色の面', sub: '同じ色', tip: 'クリックした色の面を選ぶ' },
  brush: { title: 'ブラシ', sub: 'なぞる', tip: 'なぞって足す・消す' },
  lasso: { title: '囲む', sub: '中を選ぶ', tip: '囲んだ中を選ぶ' },
};

/** 選んだ所をパーツにどう入れるか。 */
export type SelectOp = 'add' | 'subtract' | 'replace';

/** 色の面で選ぶ。 */
export interface RegionOptions {
  /** 0..100。OKLab の距離 T = tolerance / 100 × 0.35 までを同じ色とみなす（切り抜きの「範囲」と同じ物差し）。 */
  tolerance: number;
  /** true = クリックした所とつながっている面だけ。false = 絵じゅうの同じ色。 */
  contiguous: boolean;
  /** true = 面を囲む主線も含める（線の太さぶんだけ線の中へ広げる）。 */
  includeLines: boolean;
}
export const REGION_DEFAULT: RegionOptions = { tolerance: 12, contiguous: true, includeLines: true };

/** AI に渡す指定。座標は元画像の画素。 */
export interface SegmentPrompt {
  /** positive: true = ここを含める・false = ここは除く。 */
  points: { x: number; y: number; positive: boolean }[];
  /** 箱で指す（左上と右下）。 */
  box?: { x0: number; y0: number; x1: number; y1: number };
  /** 候補の番号（0 = 一番狭い）。省く・null = 自信が最大の候補（サーバが選ぶ）。 */
  choice?: number | null;
}
export interface SegmentInfo {
  engine: string;
  device: 'cpu' | 'gpu';
  ms: number;
  /** モデルが返す自信 0..1（無ければ null）。 */
  score: number | null;
  /** 選べる候補の数（面積の小さい順に 0..choices-1）。古いサーバは 1。 */
  choices: number;
  /** 選ばれた番号。 */
  choice: number;
}
/** AI の 1 枚ぶんの準備（画像の特徴をサーバが覚えている間だけ有効）。 */
export interface SegmentSession {
  id: string;
  width: number;
  height: number;
  engine: string;
  /** 準備にかかった時間。 */
  ms: number;
}

/** 自動の候補。面積の大きい順。 */
export interface Candidate {
  mask: PartMask;
  /** 被写体に占める割合 0..1。 */
  share: number;
}
export interface AutoOptions {
  /** 候補の数の上限。2..24。 */
  max: number;
  /** これより小さい面（被写体に占める割合）は隣へまとめる。 */
  minShare: number;
}
export const AUTO_DEFAULT: AutoOptions = { max: 12, minShare: 0.005 };

// ---- 書き出し ----------------------------------------------------------------------------

export interface PartsExportOptions {
  /** パーツごとの PNG。 */
  png: boolean;
  /** パーツごとの SVG（今のベクターの設定でベクター化する）。 */
  svg: boolean;
  /** レイヤー付きの PSD（パーツ 1 つ = レイヤー 1 枚。一番下に非表示の「元の絵」）。 */
  psd: boolean;
  /** 位置情報（parts.json）。 */
  json: boolean;
  /** パーツ一覧（parts.csv）。 */
  csv: boolean;
  /** true = 余白を切り詰める（パーツの外接矩形で切る）。false = 元の絵と同じ大きさ。 */
  trim: boolean;
  /** true = 重なりを抜く（どの画素も、一番手前のパーツにだけ入れる）。 */
  exclusive: boolean;
  /** true = 表示しているパーツだけ。 */
  onlyVisible: boolean;
}
export const PARTS_EXPORT_DEFAULT: PartsExportOptions = { png: true, svg: false, psd: true, json: true, csv: true, trim: true, exclusive: false, onlyVisible: true };

/** parts.json の中身。座標は元の絵の左上が原点・単位は画素。 */
export interface PartsManifest {
  format: 'assetmaker-parts';
  version: 1;
  image: { name: string; width: number; height: number };
  origin: 'top-left';
  unit: 'px';
  /** 先頭 = 一番手前。 */
  parts: {
    id: string;
    name: string;
    kind: PartKind;
    /** 0 = 一番手前。 */
    order: number;
    visible: boolean;
    bbox: { x: number; y: number; width: number; height: number };
    /** 外接矩形の中心。 */
    center: { x: number; y: number };
    /** 画素数。 */
    area: number;
    /** ZIP の中の相対パス（出した形式だけ）。 */
    files: { png?: string; svg?: string };
  }[];
}

/** 書き出しが外から借りる物（worker・ブラウザに依る処理）。 */
export interface PartsExportDeps {
  encodePng(img: RGBAImage): Promise<Uint8Array>;
  /** 絵をベクター化して SVG の文字列にする。svg を出すときだけ要る。 */
  vectorize?(img: RGBAImage): Promise<string>;
  onProgress?(done: number, total: number, label: string): void;
  signal?: AbortSignal;
}

// ---- worker との約束 ---------------------------------------------------------------------

/** 中央に重ねる色分けの絵の出し方。 */
export interface OverlayOptions {
  /** tint = 全部のパーツを色分け / solo = 選んだパーツだけ切り出して見せる / none = 重ねない。 */
  mode: 'tint' | 'solo' | 'none';
  /** 色分けの濃さ 0..1。 */
  opacity: number;
}
export const OVERLAY_DEFAULT: OverlayOptions = { mode: 'tint', opacity: 0.45 };

/** worker への頼みごと。id は呼ぶ側が振る通し番号。 */
export type PartsRequest =
  /** keep: true で、今の状態があり新しい絵の幅・高さが同じなら、パーツをそのまま残して絵だけ差し替える（履歴は空・rest は数え直す）。違う大きさ・状態なしなら作り直す。 */
  | { id: number; type: 'open'; image: { data: ArrayBuffer; width: number; height: number }; keep?: boolean }
  | { id: number; type: 'add-part'; name: string; kind: PartKind }
  | { id: number; type: 'remove-part'; partId: string }
  | { id: number; type: 'update-part'; partId: string; name?: string; kind?: PartKind; visible?: boolean }
  | { id: number; type: 'move-part'; partId: string; toIndex: number }
  | { id: number; type: 'select-region'; partId: string; x: number; y: number; op: SelectOp; options: RegionOptions }
  | { id: number; type: 'select-lasso'; partId: string; points: number[]; op: SelectOp }
  | { id: number; type: 'select-mask'; partId: string; mask: { data: ArrayBuffer; width: number; height: number }; op: SelectOp }
  | { id: number; type: 'brush'; partId: string; stroke: BrushStroke }
  | { id: number; type: 'subtract-above'; partId: string }
  | { id: number; type: 'rest-to-part'; name: string }
  | { id: number; type: 'auto'; options: AutoOptions }
  /** AI の自動パーツ分けの結果（See-through の PSD）で、パーツを全部置き換える。1 手で元に戻せる。 */
  | { id: number; type: 'autosplit'; psd: ArrayBuffer }
  | { id: number; type: 'candidates'; masks: { x: number; y: number; width: number; height: number; data: ArrayBuffer }[] }
  | { id: number; type: 'undo' }
  | { id: number; type: 'redo' }
  | { id: number; type: 'overlay'; options: OverlayOptions; activeId: string | null }
  | { id: number; type: 'cut'; partId: string; trim: boolean; exclusive: boolean; /** false = 非表示の手前も抜く（書き出しで「表示しているパーツだけ」を切ったときと合わせる）。既定 true。 */ onlyVisible?: boolean }
  | { id: number; type: 'export'; name: string; options: PartsExportOptions }
  | { id: number; type: 'clear' }
  /** 作品ファイル・控え: 今の状態をマスクごと写して返す（dump）／開いている絵の上に状態を入れる（load。大きさが違えば error・履歴は空になる）。 */
  | { id: number; type: 'dump' }
  | { id: number; type: 'load'; state: PartsState }
  /** 走っている頼みごと（export・auto・select-region など時間のかかる物）を止める。target = 止めたい頼みごとの id。止まった頼みごとは error（code 'cancelled'）で返る。この頼みごと自身には返事を出さない。 */
  | { id: number; type: 'cancel'; target: number };

/** 状態が変わる頼みごとの返事は、どれも state を返す。 */
export interface PartsSnapshot {
  parts: PartInfo[];
  /** どのパーツにも入っていない被写体の割合 0..1。被写体 = 透明でない画素から、縁の半分以上に接する一色の背景（autoCandidates が外す物と同じ判定）を除いた物。 */
  rest: number;
  canUndo: boolean;
  canRedo: boolean;
  /** 一言（「候補を 9 個出しました」「選べる所がありませんでした」など）。 */
  note?: string;
}
export type PartsReply =
  | { id: number; type: 'state'; state: PartsSnapshot; activeId?: string }
  | { id: number; type: 'overlay'; image: { data: ArrayBuffer; width: number; height: number } | null }
  | { id: number; type: 'cut'; image: { data: ArrayBuffer; width: number; height: number }; x: number; y: number }
  | { id: number; type: 'progress'; done: number; total: number; label: string }
  | { id: number; type: 'dump'; state: PartsState }
  /** SVG は入っていない（manifest の files.svg に名前だけ入る。呼ぶ側が cut → ベクター化して足す）。 */
  | { id: number; type: 'export'; files: { name: string; data: ArrayBuffer }[]; manifest: PartsManifest }
  | { id: number; type: 'error'; code: string; message: string };

/** code: 'cancelled' | 'ai_unavailable' | 'model_missing' | 'session_expired' | 'too_large' | 'too_many' | 'engine_failed' | 'install_busy' | 'busy' | 'internal' */
export class PartsError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** マスクの受け渡し用（全面のマスク）。 */
export type { Mask };
