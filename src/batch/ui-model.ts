// 09 一括の画面の、DOM に依らない部分（一覧の足し引き・行の見え方・残り時間・覚える設定）。試験は tests/batch-ui.test.ts。
import { OPTIMIZE_PRESETS } from '../vecopt/types.ts';
import type { OptimizePresetId } from '../vecopt/types.ts';
import { BATCH_MAX_ITEMS, ITEM_STATUS_TITLE } from './types.ts';
import type { BatchItem, BatchOutputs, BatchStep, BatchSummary, ItemState, ItemStatus, StepKind, Workflow } from './types.ts';
import { isSupportedName } from './files.ts';
import { describeWorkflow, emptyWorkflow, normalizeWorkflow, validateWorkflow } from './workflow.ts';
import type { RestoreMode } from '../restore/types.ts';

// ---- 一覧に足す ----------------------------------------------------------------------------

/** 一覧に足す前の 1 枚（id はここで付ける）。 */
export interface PickedFile {
  /** フォルダで選んだときの相対パス。1 枚ずつなら name と同じ。 */
  path: string;
  name: string;
  bytes: number;
  read(): Promise<Uint8Array>;
}

export interface AddResult {
  items: BatchItem[];
  added: BatchItem[];
  unsupported: number;
  duplicate: number;
  over: number;
}

const keyOf = (path: string, bytes: number): string => `${path}\u0000${bytes}`;

/**
 * 一覧へ足す。同じ物（相対パスと大きさが同じ）・対応していない拡張子・上限（500 枚）を超えた分は足さない。
 * current は書き換えない。
 */
export function addItems(current: readonly BatchItem[], incoming: readonly PickedFile[], nextId: () => string, max: number = BATCH_MAX_ITEMS): AddResult {
  const have = new Set(current.map((c) => keyOf(c.path, c.bytes)));
  const items = current.slice();
  const added: BatchItem[] = [];
  let unsupported = 0, duplicate = 0, over = 0;
  for (const f of incoming) {
    if (!isSupportedName(f.name)) { unsupported++; continue; }
    const k = keyOf(f.path, f.bytes);
    if (have.has(k)) { duplicate++; continue; }
    if (items.length >= max) { over++; continue; }
    have.add(k);
    const it: BatchItem = { id: nextId(), name: f.name, path: f.path, bytes: f.bytes, read: f.read };
    items.push(it);
    added.push(it);
  }
  return { items, added, unsupported, duplicate, over };
}

/** 足したときの toast の文（言うことが無ければ null）。 */
export function addToastText(r: Pick<AddResult, 'unsupported' | 'duplicate' | 'over'> & { truncated?: boolean }, max: number = BATCH_MAX_ITEMS): string | null {
  const parts: string[] = [];
  if (r.truncated) parts.push('ファイルが多すぎるので、途中までしか見ていません');
  if (r.unsupported) parts.push(`${r.unsupported} つは対応していない形式なので省きました`);
  if (r.duplicate) parts.push(`${r.duplicate} つは同じ物なので足しませんでした`);
  if (r.over) parts.push(`${max} 枚を超えた ${r.over} 枚は足しませんでした`);
  return parts.length ? parts.join('。') : null;
}

/** 数字に接する空白を改行しない空白（U+00A0）にする。「3.4 MB」「2 枚完了」などが行の途中で分かれない。 */
export const nb = (s: string): string => s.replace(/(?<=\d) (?=\S)/g, '\u00a0').replace(/(?<=\S) (?=\d)/g, '\u00a0');

export const fmtN = (n: number): string => Math.round(n).toLocaleString('en-US');

/** 「12 枚・34 MB」。 */
export function listHeadText(count: number, bytes: number, fmtBytes: (n: number) => string): string {
  return `${fmtN(count)} 枚・${fmtBytes(bytes)}`;
}

// ---- 行の見え方 ----------------------------------------------------------------------------

export const STEP_LABEL: Record<StepKind | 'decode' | 'write', string> = {
  decode: '読み込み', restore: '復元', cutout: '背景', lineart: '線画', reduce: '減色', vectorize: 'ベクター化', optimize: '最適化', write: '書き出し',
};

export interface LiveStep {
  step: StepKind | 'decode' | 'write';
  /** 0..1 */
  fraction: number;
}

export interface RowView {
  status: ItemStatus;
  /** 札の文字（「完了」「処理中」…）。 */
  label: string;
  /** 処理中のとき 0..100（それ以外は null）。 */
  percent: number | null;
  /** 処理中の「復元 40%」。 */
  running: string;
  /** 一言（完了「3 ファイル・4.2 秒」・失敗と省いた理由）。 */
  detail: string;
}

export function rowView(state: ItemState | undefined, live: LiveStep | null): RowView {
  const status: ItemStatus = state?.status ?? 'waiting';
  const label = ITEM_STATUS_TITLE[status];
  if (status === 'running') {
    const s = live?.step ?? state?.step ?? null;
    const pct = live ? Math.round(Math.max(0, Math.min(1, live.fraction)) * 100) : 0;
    return { status, label, percent: pct, running: s ? `${STEP_LABEL[s]} ${pct}%` : '', detail: '' };
  }
  const detail = status === 'done' || status === 'failed' || status === 'skipped' ? (state?.message ?? '') : '';
  return { status, label, percent: null, running: '', detail };
}

// ---- 進み具合 ------------------------------------------------------------------------------

/** 「残り 約 2 分」。1 枚終わるまでは空。finished・total は**この回**に走らせる分だけ（前の回に終わった行を入れると、短く出る）。 */
export function etaText(elapsedMs: number, finished: number, total: number): string {
  if (finished < 1 || total <= finished || elapsedMs <= 0) return '';
  const left = (elapsedMs / finished) * (total - finished) / 1000;
  if (left < 55) return `残り 約 ${Math.max(5, Math.round(left / 5) * 5)} 秒`;
  return `残り 約 ${Math.max(1, Math.round(left / 60))} 分`;
}

/** 「3 / 12　a.png　復元 40%」。 */
export function progressLine(index: number, total: number, name: string, running: string): string {
  return [`${fmtN(index)} / ${fmtN(total)}`, name, running].filter(Boolean).join('　');
}

/** タブの印「3/12」。 */
export const tabBadgeText = (done: number, total: number): string => `${done}/${total}`;

/** 結果をほかの画面で開くボタン。image = 作業画像として開く（01 と同じ）・layers = 06 レイヤーで開く。 */
export interface OpenTarget { kind: 'image' | 'layers'; path: string }
/** 完了した行だけ・PNG と PSD だけ（SVG は開ける画面が無い）。やり直しで同じ種類が 2 つあれば後の物。 */
export function openTargets(s: ItemState | undefined): OpenTarget[] {
  if (s?.status !== 'done') return [];
  const last = (ext: RegExp): string | undefined => s.outputs.filter((o) => ext.test(o.path)).pop()?.path;
  const png = last(/\.png$/i), psd = last(/\.psd$/i);
  return [...(png !== undefined ? [{ kind: 'image' as const, path: png }] : []), ...(psd !== undefined ? [{ kind: 'layers' as const, path: psd }] : [])];
}
export const OPEN_LABEL: Record<OpenTarget['kind'], string> = { image: '開く', layers: 'レイヤーで開く' };
export const openTitle = (t: OpenTarget): string => `${t.path} を${t.kind === 'image' ? '画像として' : 'レイヤーとして'}開く`;
/** path の最後の名前（開いたファイルの名前にする）。 */
export const fileNameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** 終わった数（棒の長さ）= 完了・失敗・省いた・中止のどれかになった行。 */
export function finishedCount(states: readonly (ItemState | undefined)[]): number {
  let n = 0;
  for (const s of states) if (s && s.status !== 'waiting' && s.status !== 'running') n++;
  return n;
}

/** 今の行の状態から数え直した合計（やり直しの後・足した後でも合う）。files・bytes は出力の合計。 */
export function deriveSummary(states: readonly (ItemState | undefined)[], ms: number): BatchSummary {
  const s: BatchSummary = { total: states.length, done: 0, failed: 0, skipped: 0, cancelled: 0, waiting: 0, files: 0, bytes: 0, ms };
  for (const st of states) {
    if (!st) { s.waiting++; continue; }
    if (st.status === 'done') s.done++;
    else if (st.status === 'failed') s.failed++;
    else if (st.status === 'skipped') s.skipped++;
    else if (st.status === 'cancelled') s.cancelled++;
    else s.waiting++;
    s.files += st.outputs.length;
    for (const o of st.outputs) s.bytes += o.bytes;
  }
  return s;
}

/** toast「一括が終わりました（10 枚完了・失敗 1）」。 */
export function finishToastText(s: BatchSummary): string {
  const parts = [`${s.done} 枚完了`];
  if (s.failed) parts.push(`失敗 ${s.failed}`);
  if (s.skipped) parts.push(`省いた ${s.skipped}`);
  if (s.cancelled || s.waiting) parts.push(`止めた ${s.cancelled + s.waiting}`);
  return `一括が終わりました（${parts.join('・')}）`;
}

// ---- 出力 ----------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const BAD_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
export const SUFFIX_MAX = 40;

/** 末尾の文字の欄に入れられる字だけにする（ファイル名に使えない字は入れられない）。 */
export const sanitizeSuffixInput = (s: string): string => s.replace(BAD_NAME_CHARS, '').slice(0, SUFFIX_MAX);

/** 欄の右の例「a-out.png」。 */
export const exampleOutName = (suffix: string): string => `a${sanitizeSuffixInput(suffix)}.png`;

export type DestKind = 'folder' | 'zip';

/** ZIP にたまっていて、まだ保存していない結果があるか（捨てる前に確かめる）。 */
export const hasUnsavedZip = (o: { sinkDest: DestKind | null; count: number; saved: boolean }): boolean => o.sinkDest === 'zip' && o.count > 0 && !o.saved;

/** 実行ボタンが選べない理由（選べるなら null）。 */
export function runDisabledReason(o: { items: number; wf: Workflow; ai: boolean; dest: DestKind; folderChosen: boolean }): string | null {
  if (o.items === 0) return '画像がありません';
  if (o.dest === 'folder' && !o.folderChosen) return '保存先を選びます';
  const issues = validateWorkflow(o.wf, { ai: o.ai });
  if (issues.some((i) => i.level === 'error' && i.code !== 'needs_ai')) return '手順に直す所があります';
  if (issues.some((i) => i.code === 'needs_ai')) return 'AI サーバが要ります';
  return null;
}

/** 実行ボタンの文字「12 枚を処理する」。 */
export const runButtonText = (items: number): string => (items > 0 ? `${fmtN(items)} 枚を処理する` : '処理する');

/** ZIP の保存名（<最初の名前>-<日付>.zip ではなく、固定の短い名前に日付だけ）。 */
export function zipFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `batch-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.zip`;
}

// ---- 手順の一言 ----------------------------------------------------------------------------

export const RESTORE_MODE_NAME: Record<RestoreMode, string> = { illustration: 'イラスト', anime: 'アニメ', general: '写真・一般', pixel: 'ドット絵' };
export const DENOISE_NAME: Record<string, string> = { conservative: '控えめ', none: 'なし', denoise1: '弱', denoise2: '中', denoise3: '強' };
export const LINE_SOURCE_NAME: Record<string, string> = { inner: '中の線', outer: '外の輪郭', both: '両方' };
export const OPTIMIZE_NAME: Record<OptimizePresetId, string> = { light: '弱', standard: '標準', strong: '強' };

/** 最適化の設定が組み込みの強さのどれかと同じなら、その id。 */
export function optimizePresetOf(o: Record<string, unknown>): OptimizePresetId | null {
  for (const id of Object.keys(OPTIMIZE_PRESETS) as OptimizePresetId[]) {
    const p = OPTIMIZE_PRESETS[id] as unknown as Record<string, unknown>;
    if (Object.keys(p).every((k) => p[k] === o[k])) return id;
  }
  return null;
}

/** 手順 1 つの今の設定の一言（12px・--muted）。 */
export function stepSub(s: BatchStep): string {
  switch (s.kind) {
    case 'restore': return `${RESTORE_MODE_NAME[s.mode]}・${s.scale}×`;
    case 'cutout': return s.method === 'ai' ? 'AI' : '縁の色';
    case 'lineart': return LINE_SOURCE_NAME[s.options.source] ?? '';
    case 'reduce': return s.palette ? `パレット ${s.palette.length} 色` : `${s.colors} 色`;
    case 'vectorize': return `${s.options.colors >= 2 ? `${s.options.colors} 色` : '色数 自動'}・${s.options.layering === 'cutouts' ? '切り抜き' : '重ね塗り'}`;
    case 'optimize': {
      const id = optimizePresetOf(s.options as unknown as Record<string, unknown>);
      return id ? OPTIMIZE_NAME[id] : 'カスタム';
    }
  }
}

// ---- プリセットの見え方 --------------------------------------------------------------------

/** 名前を除いた手順の中身の署名（「変更あり」の判定）。 */
export function workflowSig(w: Workflow): string {
  const n = normalizeWorkflow(w);
  return JSON.stringify({ steps: n.steps, outputs: n.outputs });
}

export const BUILTIN_PREFIX = 'builtin:';

/** 保存先の覚え方。画像の一覧と保存先のフォルダは覚えない。 */
export interface BatchPrefs {
  workflow: Workflow;
  dest: DestKind;
  /** 'builtin:0' など、選んでいるプリセット。 */
  presetId: string | null;
}

export const PREFS_KEY = 'assetmaker.batch';

export const DEFAULT_SUFFIX = '-out';

export function defaultPrefs(): BatchPrefs {
  const w = emptyWorkflow();
  w.outputs.suffix = DEFAULT_SUFFIX;
  return { workflow: w, dest: 'zip', presetId: null };
}

/** 壊れた中身・型違いは既定にする。 */
export function parsePrefs(raw: string | null): BatchPrefs {
  const d = defaultPrefs();
  if (!raw) return d;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return d; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return d;
  const o = j as Record<string, unknown>;
  const wf = o.workflow && typeof o.workflow === 'object' && !Array.isArray(o.workflow) && (o.workflow as Record<string, unknown>).format === 'assetmaker-workflow'
    ? normalizeWorkflow(o.workflow as Workflow) : d.workflow;
  return {
    workflow: wf,
    dest: o.dest === 'folder' ? 'folder' : 'zip',
    presetId: typeof o.presetId === 'string' && o.presetId.length <= 80 ? o.presetId : null,
  };
}

export function serializePrefs(p: BatchPrefs): string {
  return JSON.stringify({ workflow: normalizeWorkflow(p.workflow), dest: p.dest, presetId: p.presetId });
}

/** 手順の一言（describeWorkflow）。画面は 1 行に収める。 */
export const workflowLine = (w: Workflow): string => describeWorkflow(w);

/** 出力の入り切り 3 つの名前。 */
export const OUTPUT_KEYS: readonly (keyof Pick<BatchOutputs, 'png' | 'svg' | 'psd'>)[] = ['png', 'svg', 'psd'];
export const OUTPUT_NAME: Record<'png' | 'svg' | 'psd', string> = { png: 'PNG', svg: 'SVG', psd: 'PSD' };

/** 点検の「入れる」で直せる物の、直し方（なければ null）。 */
export function fixFor(code: string): { kind: StepKind; label: string } | null {
  if (code === 'svg_needs_vectorize' || code === 'psd_needs_vectorize' || code === 'optimize_needs_vectorize') return { kind: 'vectorize', label: '入れる' };
  return null;
}
