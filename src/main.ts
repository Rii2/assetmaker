import './style.css';
import { aiFactorFor, aiUpscale } from './ai-upscale.ts';
import { autoUpscale } from './core/pipeline.ts';
import { DEFAULT_OPTIONS, type PaletteEdits, type RGBAImage, type VectorImage, type VectorizeOptions } from './core/types.ts';
import { decodeFile, encodePng } from './decode.ts';
import { BROWSER, dropImageUses, HERE, noteAi, onNote, savedNote, setLiveUses, setNote, EMPTY_NOTE, toolName } from './delivery/ai-log.ts';
import { dpiChoice, dpiOfFile, parseDpiChoice, setDpiChoice, setSourceDpi, sourceDpi, taggedBlob } from './delivery/out-dpi.ts';
import { bindHelp } from './help.ts';
import { rasterSize, toRaster } from './export/raster.ts';
import { toDXF, toEPS, toOutlineSVG, toPDF, toSVG } from './export/vector.ts';
import { createLayersUI } from './layers-ui.ts';
import { createLayersPanel } from './layers/panel.ts';
import { createColorPanel } from './color/panel.ts';
import { colorFingerprint, colorOptsOf, currentColors, normalizeColorSettings, rgbOfHex, type ColorSettings } from './color/ui-model.ts';
import { createPaletteLibrary } from './color/library.ts';
import { health as aiHealth } from './restore/client.ts';
import { createPaletteUI } from './palette-ui.ts';
import { createRestoreUI, restoreLabel } from './restore/restore-ui.ts';
import { restoreRows } from './restore/panel-state.ts';
import type { RestoreResult } from './restore/types.ts';
import type { CompareView, StageApi, StageResult } from './shell/stage.ts';
import type { CurrentSettings } from './batch/types.ts';
import { lineOptionsFor } from './cutout/state.ts';
import { projectClient } from './project/client.ts';
import { createSession, type Session } from './project/session.ts';
import { EMPTY_WORK, type Work } from './project/work.ts';
import { createSettingsLibrary } from './presets/library.ts';
import {
  PRESET_KEYS, cutoutPresetOf, sanitizeCutoutPreset, sanitizeRestorePreset, sanitizeVectorPreset, summarizeCutout, summarizeRestore, summarizeVector,
  type CutoutPresetValue, type RestorePresetValue, type VectorPresetValue,
} from './presets/places.ts';
import { createPresetUI } from './presets/ui.ts';
import { createSvgRunner } from './shell/svg-runner.ts';
import { createShell, type WorkspaceId } from './shell/workspaces.ts';
import { dropText } from './shell/groups.ts';
import { createHome, type HomeItem } from './shell/home.ts';
import { NEXT_LABEL, nextPlan, type NextId } from './shell/next-plan.ts';
import { createNextBar, type NextAction } from './shell/next-step.ts';
import { makeSample } from './sample.ts';
import { Viewer, bindCursorInfo, type ViewMode } from './viewer.ts';
import type { JobMessage, PsdExportJob, PsdUpscaleJob, VectorizeJob } from './worker.ts';
import { countNodes } from './core/optimize.ts';
import { createSeq, optionsKey, type VecoptSettings } from './vecopt/model.ts';
import { readFlat } from './layers/flat.ts';
import { openErrorText } from './layers/open-error.ts';
import { createVecoptPanel, type VecoptView } from './vecopt/panel.ts';
import { createOptimizeRunner } from './vecopt/runner.ts';
import type { OptimizeDiff, OptimizeReport } from './vecopt/types.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// =============================================================================================
// State

type Method = 'classic' | 'ai';
type Format = 'svg' | 'pdf' | 'eps' | 'dxf' | 'psd' | 'png' | 'jpg' | 'webp' | 'upscaled';
type Theme = 'light' | 'dark' | 'system';

/** PSD 書き出しの設定。lightness / width は「自動」のチェックが外れているときだけ使う。 */
interface PsdSettings {
  lightnessAuto: boolean;
  lightness: number;
  widthAuto: boolean;
  width: number;
  background: 'white' | 'transparent';
}

interface Settings {
  opts: VectorizeOptions;
  method: Method;
  gapFiller: boolean;
  preset: string; // '' = custom
  format: Format;
  rasterScale: number;
  bg: string;
  psd: PsdSettings;
  /** 当てているパレット（opts.fixedPalette）の名前。パレットを当てていないときは無い。 */
  paletteName?: string;
}

const PRESETS: Record<string, Partial<VectorizeOptions> & { method?: Method }> = {
  auto: {},
  logo: { speckle: 3, smoothness: 0.5, cornerAngle: 130 },
  lineart: { upscale: 4, speckle: 1, smoothness: 0.35, cornerAngle: 140 },
  illustration: { colors: 24, speckle: 4, smoothness: 0.6, cornerAngle: 125 },
  photo: { colors: 32, speckle: 12, smoothness: 0.9, cornerAngle: 115, denoise: true },
};

const DEFAULT_SETTINGS: Settings = {
  opts: { ...DEFAULT_OPTIONS },
  method: 'classic',
  gapFiller: false,
  preset: 'auto',
  format: 'svg',
  rasterScale: 2,
  bg: 'checker',
  psd: { lightnessAuto: true, lightness: 0.3, widthAuto: true, width: 6, background: 'white' },
};

/** 保存値の psd を検証して読む。無い・壊れている項目は既定値にする。 */
function sanitizePsd(raw: unknown): PsdSettings {
  const d = DEFAULT_SETTINGS.psd;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PsdSettings, unknown>>;
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const num = (v: unknown, lo: number, hi: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  return {
    lightnessAuto: bool(r.lightnessAuto, d.lightnessAuto),
    lightness: num(r.lightness, 0.05, 0.6, d.lightness),
    widthAuto: bool(r.widthAuto, d.widthAuto),
    width: Math.round(num(r.width, 1, 40, d.width)),
    background: r.background === 'transparent' ? 'transparent' : 'white',
  };
}

const STORE_KEY = 'vectorize.settings';
function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Settings>;
      const out: Settings = { ...DEFAULT_SETTINGS, ...s, opts: { ...DEFAULT_OPTIONS, ...(s.opts ?? {}) }, psd: sanitizePsd(s.psd) };
      writeColorSettings(out, normalizeColorSettings(out.opts, s.paletteName)); // 古い保存値（quantizer などが無い）・壊れた値を正す
      return out;
    }
  } catch { /* storage unavailable */ }
  return structuredClone(DEFAULT_SETTINGS);
}
/** 色まわりの設定（色数・方式・保護・当てているパレット）を設定へ書く。既定の値は opts に鍵を残さない。 */
function writeColorSettings(target: Settings, c: ColorSettings) {
  const o = colorOptsOf(c);
  const opts = target.opts as unknown as Record<string, unknown>;
  opts.colors = o.colors;
  for (const k of ['quantizer', 'protect', 'fixedPalette'] as const) { if (o[k] === undefined) delete opts[k]; else opts[k] = o[k]; }
  if (c.fixedPalette) target.paletteName = c.paletteName; else delete target.paletteName;
}
function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}

const settings = loadSettings();

interface Source {
  image: RGBAImage;
  name: string;
  url: string;
  via: string;
  originalSize?: { width: number; height: number };
  /** 開いたファイルに書いてあった解像度（保存する PNG に写す）。 */
  dpi?: number | null;
}
let source: Source | null = null;
/** 復元を適用している間だけ、読み込んだままの元画像を退避しておく（source は復元後の画像になる）。 */
let pristine: { image: RGBAImage; url: string } | null = null;
/** 適用中の復元の結果（無ければ null）。 */
let appliedResult: RestoreResult | null = null;
/** 切り抜きを適用している間だけ、その直前の画像（復元後、無ければ読み込んだままの元画像）を退避しておく（source は切り抜き後の画像になる）。 */
let preCutout: { image: RGBAImage; url: string } | null = null;
/** 適用中の切り抜きの結果（無ければ null）。 */
let appliedCutout: StageResult | null = null;
/** 復元パネルが出している「復元後」のプレビュー。URL の持ち主は restore-ui（main は revoke しない）。 */
let restorePreview: { url: string; width: number; height: number; scale: number; heatmapUrl: string | null; label: string; result: RestoreResult } | null = null;
/** 復元・切り抜き・レイヤーのワークスペースにいる間は run() を保留する。ほかへ移ったときに走らせる。 */
let pendingRun = false;
/** ワークスペースごとの比較の表示（showCompare。URL の持ち主は main）。owner を見ている間だけ出る。 */
interface CompareState { before: string; after: string; beforeImage: RGBAImage; w: number; h: number; tagLeft: string; tagRight: string; labels: [string, string, string] }
const compares = new Map<WorkspaceId, CompareState>();
const compareTokens = new Map<WorkspaceId, number>();
let restoreBusy = false;
let result: { vector: VectorImage; working: RGBAImage; svg: string; urls: string[]; opt: OptState | null } | null = null;
const aiCache = new Map<number, Promise<RGBAImage>>();

// =============================================================================================
// Elements & helpers

const app = $('app');
const shell = createShell();
const viewer = new Viewer($('viewport'), $<HTMLImageElement>('img-orig'), $<HTMLImageElement>('img-vec'), $('clip'), $('divider'));
viewer.onZoom = (z) => ($('zoom-label').textContent = `${z >= 10 ? Math.round(z * 100) : Math.round(z * 1000) / 10}%`);
const fileInput = $<HTMLInputElement>('file-input');
const progressEl = $('progress');

// パレット編集（円・一覧・キャンバス選択・履歴）。編集の持ち主は palette-ui.ts。
const pal = createPaletteUI({
  root: $('pal'),
  viewer,
  toast: (m) => toast(m),
  onEdits: (trace) => { if (trace) run(false, 150); session.touch(); },
  refresh: () => { if (result) { present(result.vector, result.working); renderStats(); updateLabels(); } },
  historyKeys: () => shell.current !== 'parts' && shell.current !== 'batch' && shell.current !== 'rig' && shell.current !== 'scene', // 08 パーツ・09 一括・10 アニメは自分の履歴を持つ（色の編集・レイヤーの履歴は動かさない）
  canStep: () => !layers.busy,
});
// PSD のレイヤー欄。開いた PSD は doc worker が持ち、操作のたびに合成画像を返す（layers-ui.ts）。
const layers = createLayersUI({
  root: $('layers'),
  toast: (m, kind, ms) => toast(m, kind, ms),
  onComposite: (img) => void applyLayerComposite(img),
  commit: () => pal.commit(),
  save: (blob, name) => save(blob, name),
});
// 色の編集とレイヤー操作を 1 本の履歴で戻す。
pal.setExtraHandler(layers.history);
// レイヤーワークスペースの設定欄（加工の選択・プレビュー・実行・保存と書き出し）。
const layersPanel = createLayersPanel({
  root: $('layers-panel'),
  layers,
  upscaleBtn: $('btn-psd-upscale'),
  toast: (m, kind, ms) => toast(m, kind, ms),
  save: (blob, name) => save(blob, name),
  sendToRig: (file) => sendPsdToRig(file),
  showPreview: (p) => void showLayerPreview(p),
  undo: () => pal.undo(),
  setJob: (j) => shell.setJob('layers', j),
});
layers.subscribe(() => {
  const n = layers.active ? layers.processedCount : 0;
  shell.setBadge('layers', n > 0 ? `加工済み ${n} 枚` : null);
  if (shell.current === 'layers') renderStats();
});
layers.subscribe((ev) => { if (ev === 'open') psdRev = 0; else if (ev === 'state') { psdRev++; session.touch(); } }); // [P12] 作品
/** 量子化の結果（基準パレット）を決める入力: 入力画像・方式・色数・拡大・ノイズ軽減。変わったら色の編集は合わなくなる。 */
let sourceSerial = 0;
const paletteFingerprint = () => {
  const o = settings.opts;
  return JSON.stringify([sourceSerial, settings.method, o.colors, o.upscale, o.denoise, colorFingerprint(o)]);
};
function checkPaletteFingerprint() {
  if (source && pal.sync(paletteFingerprint())) {
    // プリセットを当てている最中は、当てた知らせに「色の編集は外れました」を足す（別の知らせだと直後の知らせに上書きされて見えない）
    if (vectorApplying) vectorApplyNotes.push('色の編集は外れました');
    else toast('設定が変わったので色の編集を取り消しました');
  }
}
let vectorApplying = false;
const vectorApplyNotes: string[] = [];
let psdBusy = false;

// [P13] 入口（後ろの区画）の入れ物。復元パネルは作った時から呼ぶので、先に置く。
let nextQueued = false;
/** 復元を当てている最中（終わってから次の画面へ移る）。 */
let restoreApplying: Promise<void> = Promise.resolve();

// 復元パネル（src/restore）。元画像は pristine ?? source。適用・取り消しは applyRestore が受ける。
const restoreUI = createRestoreUI({
  root: $('restore-panel'),
  statusChip: $('ai-status'),
  getOriginal: () => (source ? { image: originalBase().image, name: source.name } : null),
  showPreview: (p) => {
    restorePreview = p;
    renderHistory();
    if (shell.current === 'restore') { syncViewer(true); renderStats(); }
  },
  apply: (r) => { restoreApplying = applyRestore(r); },
  progress: (text, f) => {
    restoreBusy = text !== null;
    shell.setJob('restore', text === null ? null : { text: '復元', ratio: f });
    if (text === null) hideProgress(); else showProgress(text, f ?? 0.03);
  },
  toast: (m, kind, ms) => toast(m, kind, ms),
  save: (blob, name) => save(blob, name),
  changed: () => syncNext(),
});
shell.onChange((id, prev) => {
  restoreUI.setActive(id === 'restore');
  layersPanel.setActive(id === 'layers');
  if (id === 'restore' || prev === 'restore' || id === 'layers' || prev === 'layers' || id === 'cutout' || prev === 'cutout' || id === 'parts' || prev === 'parts') { syncViewer(true); renderStats(); }
  else if (id === 'batch' || prev === 'batch' || id === 'rig' || prev === 'rig' || id === 'scene' || prev === 'scene') renderStats();
  if (id === 'layers' && layers.active) {
    // PSD があれば左欄の「レイヤー」を開く（閉じていたら）。
    const rail = document.querySelector<HTMLButtonElement>('#rail [data-lp="layers"]');
    if (rail && rail.getAttribute('aria-pressed') !== 'true') rail.click();
  }
  if (pendingRun && !deferRun()) { pendingRun = false; run(true); }
});
restoreUI.setActive(shell.current === 'restore');
layersPanel.setActive(shell.current === 'layers');

// =============================================================================================
// 共通の口（第 2 波のパネルが呼ぶ）: 比較の表示・切り抜きの段（型は shell/stage.ts）

/** 読み込んだままの元画像（復元を適用していればその前の画像。切り抜きだけ適用していればその前の画像）。 */
const originalBase = (): { image: RGBAImage; url: string } => pristine ?? preCutout ?? source!;

/** 中央に「前｜後」の比較を出す（owner のワークスペースを見ている間だけ。null で外す）。 */
async function showCompare(owner: WorkspaceId, view: CompareView | null): Promise<void> {
  const my = (compareTokens.get(owner) ?? 0) + 1;
  compareTokens.set(owner, my);
  const old = compares.get(owner);
  if (!view) {
    compares.delete(owner);
    syncViewer(true);
  } else {
    const [b, a] = await Promise.all([encodePng(view.before), encodePng(view.after)]);
    if (my !== compareTokens.get(owner)) return;
    compares.set(owner, {
      before: URL.createObjectURL(b), after: URL.createObjectURL(a), beforeImage: view.before, w: view.before.width, h: view.before.height,
      tagLeft: view.tagLeft, tagRight: view.tagRight, labels: view.labels ?? ['比較', '加工前', '加工後'],
    });
    syncViewer(true);
  }
  if (old) { URL.revokeObjectURL(old.before); URL.revokeObjectURL(old.after); }
}

/** 切り抜きの入力: 復元を適用していればその結果、していなければ元画像（PSD なら合成画像）。 */
function getStageInput(): { image: RGBAImage; name: string } | null {
  if (!source) return null;
  return { image: (preCutout ?? source).image, name: source.name };
}

/** 切り抜きの適用を外して source を直前の画像へ戻す（同期）。外れていたら true。ベクター化の後始末は呼び出し側。 */
let cutoutToken = 0;
function dropCutout(): boolean {
  cutoutToken++;
  const had = preCutout !== null;
  if (preCutout && source) {
    URL.revokeObjectURL(source.url);
    source.image = preCutout.image;
    source.url = preCutout.url;
  }
  preCutout = null;
  appliedCutout = null;
  shell.setBadge('cutout', null);
  return had;
}

/** 切り抜きの結果を作業画像にする（r）／外す（null）。source の画像を差し替えてベクター化し直す。 */
async function applyCutout(r: StageResult | null): Promise<void> {
  const token = ++cutoutToken;
  const src = source;
  if (!src) return;
  if (r) {
    const url = URL.createObjectURL(await encodePng(r.image));
    if (token !== cutoutToken || src !== source) { URL.revokeObjectURL(url); return; } // 途中で画像が変わった
    if (preCutout) URL.revokeObjectURL(src.url);
    else preCutout = { image: src.image, url: src.url };
    src.image = r.image;
    src.url = url;
    appliedCutout = r;
  } else {
    if (!preCutout) return;
    URL.revokeObjectURL(src.url);
    src.image = preCutout.image;
    src.url = preCutout.url;
    preCutout = null;
    appliedCutout = null;
  }
  // 走っているベクター化は古い画像のもの。
  jobCounter++;
  clearTimeout(debounce);
  if (busyJob && worker) { worker.terminate(); worker = null; busyJob = 0; }
  endVecJob();
  hideProgress();
  sourceSerial++;
  aiCache.clear();
  if (pal.reset()) toast('画像が変わったので色の編集を取り消しました');
  clearResult();
  updateFileInfo();
  shell.setBadge('cutout', appliedCutout ? '●' : null);
  syncViewer(true);
  renderHistory();
  renderStats();
  workingChanged();
  run(true);
}

// ---- 作業画像・重ね絵・SVG・設定の写し（Phase 6・7 の口。型は shell/stage.ts） -------------------
let workingToken = 0;
const workingListeners = new Set<() => void>();
/** 作業画像（source.image）が変わった。token を進めて、onWorkingImageChange の受け手へ知らせる。 */
function workingChanged(): void {
  workingToken++;
  session.touch(); // [P12] 復元・切り抜き・レイヤー・別の画像
  for (const cb of [...workingListeners]) {
    try { cb(); } catch (e) { console.error(e); }
  }
}
/** 作業画像（切り抜き後 > 復元後 > 元画像。PSD なら合成画像）。source.image がそのまま作業画像。 */
function getWorkingImage(): { image: RGBAImage; name: string; token: number } | null {
  return source ? { image: source.image, name: source.name, token: workingToken } : null;
}
function onWorkingImageChange(cb: () => void): () => void {
  workingListeners.add(cb);
  return () => { workingListeners.delete(cb); };
}
/** 作業画像の上に重ねる絵（viewer.setOverlay）。key ごとに 1 枚・null で外す。 */
function setOverlay(key: string, image: RGBAImage | null): void {
  viewer.setOverlay(key, image);
}
/** 絵を SVG にする専用の worker。編集中のベクター化・最適化・中央の表示・進み具合には触れない。 */
const svgRunner = createSvgRunner();
async function vectorizeToSvg(image: RGBAImage, signal?: AbortSignal): Promise<string> {
  // 今のベクターの設定（paletteEdits は付けない）。AI 拡大は重いので使わず、標準の拡大で走らせる。
  const opts = { ...settings.opts };
  const gapFiller = settings.gapFiller;
  const o = optSettings.on ? { opts: { ...optSettings.opts }, gapFiller } : null;
  const v = await svgRunner.run({ image, opts, optimize: o }, signal);
  return toSVG(v, o ? { gapFiller, precision: o.opts.precision } : { gapFiller });
}
/** PSD を開いて 06 レイヤーへ移る（ファイルを開いたのと同じ扱い）。開けなかったら Error。 */
async function openPsdInLayers(bytes: Uint8Array, name: string): Promise<void> {
  const file = new File([bytes as BlobPart], name || 'parts.psd', { type: 'image/vnd.adobe.photoshop' });
  await loadFile(file);
  if (!layers.active || source?.name !== file.name) throw new Error('PSD をレイヤーとして開けませんでした');
  shell.set('layers');
}
/** 画像を作業画像として開き、ベクターへ移る（一括の結果から）。開けなかったら Error。 */
async function openAsWorkingImage(bytes: Uint8Array, name: string): Promise<void> {
  const file = new File([bytes as BlobPart], name || 'image.png', { type: 'image/png' });
  const before = source;
  await loadFile(file);
  if (source === before || source?.name !== file.name) throw new Error('画像を開けませんでした');
  shell.set('vector');
}
/** 一括の「今の設定から作る」用。各画面の今の設定の写し（applied = その画面の結果を作業画像に使っているか）。 */
function getCurrentSettings(): CurrentSettings {
  const rs = restoreUI.settings();
  const cs = cutoutPanel.settings();
  const cut = appliedCutout?.label;
  const c = normalizeColorSettings(settings.opts, settings.paletteName);
  const hex = (x: { r: number; g: number; b: number }) => '#' + [x.r, x.g, x.b].map((n) => n.toString(16).padStart(2, '0')).join('');
  return {
    restore: {
      step: { mode: rs.params.mode, scale: rs.params.scale, denoise: rs.params.denoise, device: rs.params.device === 'browser' ? 'auto' : rs.params.device, finish: { ...rs.finish } },
      applied: pristine !== null,
    },
    cutout: {
      step: {
        method: cs.method === 'ai' ? 'ai' : 'border',
        tolerance: cs.settings.border.tolerance,
        contiguous: cs.settings.border.contiguous,
        refine: { ...cs.settings.refine },
      },
      applied: cut === '背景なし',
    },
    lineart: { step: { options: lineOptionsFor(cs.settings.line) }, applied: cut === '線画' },
    reduce: {
      colors: c.colors >= 2 ? c.colors : 32,
      quantizer: c.quantizer,
      protect: { ...c.protect },
      palette: c.fixedPalette ? c.fixedPalette.map(hex) : null,
      keepEdges: true,
    },
    vectorize: structuredClone(settings.opts),
    optimize: { options: { ...optSettings.opts }, enabled: optSettings.on },
  };
}
/** 第 2 波 b のパネルへ渡す口の束（切り抜きのパネルが host で受け取っているのと同じ関数を、型のとおりに 1 つにまとめた物）。 */
const stageApi: StageApi = {
  showCompare, getStageInput, applyCutout,
  getWorkingImage, onWorkingImageChange, setOverlay, vectorizeToSvg, openPsdInLayers, getCurrentSettings,
};

// 第 2 波のパネルの置き場。各担当は自分の区画の中にだけ、パネルの生成（createXxxPanel）と
// shell.onChange での setActive・展開を書く。showCompare・getStageInput・applyCutout・viewer・toast・save は上で使える。

// ==== [P3] 色 ====
// #color-panel（色数・方式・色の保護・保存したパレット・一括）。設定の持ち主は settings.opts。パネルは get / set でやりとりする。
const colorPanel = createColorPanel({
  root: $('color-panel'),
  dialog: $<HTMLDialogElement>('color-batch-dialog'),
  get: () => normalizeColorSettings(settings.opts, settings.paletteName),
  set: (patch) => {
    const next: ColorSettings = { ...normalizeColorSettings(settings.opts, settings.paletteName), ...patch };
    if ('fixedPalette' in patch && !patch.fixedPalette) { delete next.fixedPalette; delete next.paletteName; }
    writeColorSettings(settings, next);
    changed();
  },
  currentColors: () => { const e = pal.edits(); return result ? currentColors(result.vector.palette, e?.recolors, e?.merges, e?.removes) : []; },
  getImage: () => (source ? { image: source.image, name: source.name } : null),
  toast: (m, kind, ms) => toast(m, kind, ms),
  save: (blob, name) => save(blob, name),
});
// ==== [P3] 色 ここまで ====

// ==== [P4] 最適化 ====
// 04 ベクター の「最適化」。ON のあいだ、書き出し・コピー・中央・状態欄は最適化後のベクターを使う（PSD は対象外）。
// 計算は専用の worker（vecopt/runner.ts）。要求に番号を振り、最後の物だけ採る。
/** result.vector から作った最適化後のベクターと、その表示用の SVG・URL。 */
interface OptState {
  vector: VectorImage;
  report: OptimizeReport;
  diff: OptimizeDiff | null;
  /** 計算したときの設定の鍵（optionsKey）。 */
  key: string;
  /** 計算したときの元のベクターの色の署名。色の編集で変わったら古い。 */
  sig: number;
  precision: number;
  /** svg・urls を作ったときの gapFiller。 */
  gap: boolean;
  svg: string;
  urls: string[];
}
const optRunner = createOptimizeRunner();
const optSeq = createSeq();
let optTimer = 0;
let optPending = false; // 予約中か計算中
let optBusy = false; // 計算中（パネルの回る印）
let optError: string | null = null;
let optView: VecoptView = 'after';
// 試験用（?e2e=1 のときだけ window.__amOpt に出す）: 計算を遅らせる・わざと失敗させる。
const optHook = { delay: 0, fail: false };
if (new URLSearchParams(location.search).get('e2e') === '1') (window as unknown as { __amOpt: unknown }).__amOpt = optHook;
const vecopt = createVecoptPanel({
  root: $('vecopt-panel'),
  change: (s, what) => {
    optSettings = s;
    optError = null;
    if (!s.on) dropOptState(false);
    else scheduleOpt(what === 'on' ? 0 : 150);
    syncVecopt();
    applyVectorView();
    renderStats();
    updateExportUi();
  },
  view: (v) => { optView = v; applyVectorView(); },
});
let optSettings = vecopt.settings();

/** 図形の色の署名（色の編集で最適化の結果が古くなったかを見る）。 */
function colorSig(v: VectorImage): number {
  let h = (2166136261 ^ v.shapes.length) >>> 0;
  for (const s of v.shapes) h = Math.imul(h ^ ((s.r << 16) | (s.g << 8) | s.b), 16777619) >>> 0;
  return h;
}
const optKeyNow = () => optionsKey(optSettings.opts, settings.gapFiller);

function syncVecopt() {
  // 色を変えた直後（署名が合わない間）は、古い色の数字を札に出さず「計算中」にする
  const o = result?.opt && result.opt.sig === colorSig(result.vector) ? result.opt : null;
  vecopt.setState({
    hasShapes: !!result && result.vector.shapes.length > 0,
    busy: optBusy,
    report: o?.report ?? null,
    diff: o?.diff ?? null,
    error: optError,
  });
}

function finishOpt() {
  optPending = false;
}
/**
 * 書き出し・コピーの前に呼ぶ。ON のあいだは「今の設定・今のベクターに合う最適化後」ができるまで待つ
 * （予約中・計算中・再ベクター化中のどれでも、条件が整うまで待ち直す）。できたら true。
 * 30 秒で諦めたとき・最適化が失敗したときは false（呼び出し側が「そのまま書き出しました」と知らせる）。
 */
async function optReadyForExport(): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    if (!optSettings.on || !result || result.vector.shapes.length === 0) return true;
    if (!debounce && !vecBusy && activeOpt()) return true; // 再ベクター化が控えている間の最適化後は、前の設定の物
    if (optError) return false;
    if (!optPending && busyJob === 0) scheduleOpt(0); // 誰も計算していなければ始める
    await new Promise((r) => setTimeout(r, 40));
  }
  return false;
}

function revokeOptViews(o: OptState) {
  for (const u of o.urls) URL.revokeObjectURL(u);
  o.urls = [];
}
/** 最適化後の SVG と輪郭の URL を作る（書き出しと同じ桁・すき間埋めで）。 */
function buildOptViews(o: OptState) {
  revokeOptViews(o);
  o.gap = settings.gapFiller;
  o.svg = toSVG(o.vector, { gapFiller: o.gap, precision: o.precision });
  o.urls = [
    URL.createObjectURL(new Blob([o.svg], { type: 'image/svg+xml' })),
    URL.createObjectURL(new Blob([toOutlineSVG(o.vector)], { type: 'image/svg+xml' })),
  ];
}

/** 予約・計算を全部やめる。dropResult = result に付いた最適化の結果も捨てる。 */
function dropOptState(dropResult = true) {
  clearTimeout(optTimer);
  optSeq.next();
  optRunner.cancel();
  optBusy = false;
  if (dropResult && result?.opt) { revokeOptViews(result.opt); result.opt = null; }
  finishOpt();
}

/** 最適化を delay ms 後に走らせる（連打は最後の 1 回だけ）。同じ設定の新しい結果がもうあれば走らせない。 */
function scheduleOpt(delay = 150) {
  clearTimeout(optTimer);
  optSeq.next(); // 走っている物・予約は古い
  optRunner.cancel();
  optBusy = false;
  optError = null; // 新しい計算を始めたら、前の失敗の表示は消す
  const res = result;
  if (!optSettings.on || !res || res.vector.shapes.length === 0) { finishOpt(); syncVecopt(); return; }
  const o = res.opt;
  if (o && o.sig === colorSig(res.vector) && o.key === optKeyNow()) { finishOpt(); syncVecopt(); return; }
  optPending = true;
  optBusy = true;
  syncVecopt();
  optTimer = window.setTimeout(() => void runOpt(), delay);
}

async function runOpt() {
  const res = result;
  if (!res || !optSettings.on) { optBusy = false; finishOpt(); syncVecopt(); return; }
  const my = optSeq.current();
  const vec = res.vector;
  const sig = colorSig(vec);
  const key = optKeyNow();
  const opts = { ...optSettings.opts };
  try {
    if (optHook.delay) await new Promise((r) => setTimeout(r, optHook.delay));
    if (!optSeq.isCurrent(my)) return;
    if (optHook.fail) throw new Error('e2e: わざと失敗');
    const out = await optRunner.run(vec, opts, settings.gapFiller);
    if (!optSeq.isCurrent(my)) return; // もっと新しい要求がある
    if (!result || result.vector !== vec) return; // ベクター化の結果が差し替わった（showResult が掛け直す）
    if (colorSig(vec) !== sig) { scheduleOpt(0); return; } // 計算中に色が編集された
    const o: OptState = { vector: out.vector, report: out.report, diff: out.diff, key, sig, precision: opts.precision, gap: settings.gapFiller, svg: '', urls: [] };
    buildOptViews(o);
    if (result.opt) revokeOptViews(result.opt);
    result.opt = o;
    optBusy = false;
    optError = null;
    finishOpt();
    syncVecopt();
    applyVectorView();
    renderStats();
    updateExportUi();
  } catch (e) {
    if (!optSeq.isCurrent(my)) return; // 中止・上書き
    optBusy = false;
    optError = e instanceof Error ? e.message : String(e);
    if (result?.opt) { revokeOptViews(result.opt); result.opt = null; }
    finishOpt();
    syncVecopt();
    applyVectorView();
    renderStats();
    toast('最適化に失敗しました。そのまま書き出します', 'error', 5000);
  }
}

/** 中央・書き出しに使える最適化後の結果（ON で、今のベクター・色・設定で計算した物）。無ければ null。 */
function activeOpt(): OptState | null {
  const o = optSettings.on && result ? result.opt : null;
  return o && result && o.sig === colorSig(result.vector) && o.key === optKeyNow() ? o : null;
}
/** 書き出し・コピーが使うベクター・SVG・書き出しの設定。OFF（または最適化できていない）なら今までと同じ。 */
function exportTarget(): { vector: VectorImage; svg: string; eo: { gapFiller: boolean; precision?: number } } {
  const o = activeOpt();
  return o
    ? { vector: o.vector, svg: o.svg, eo: { gapFiller: settings.gapFiller, precision: o.precision } }
    : { vector: result!.vector, svg: result!.svg, eo: { gapFiller: settings.gapFiller } };
}
/** 中央に出す最適化後（ON で「最適化後」を選んでいるとき。計算し直しの間は前の結果のまま）。 */
function optShown(): OptState | null {
  // 色を変えた直後（署名が合わない間）は、古い色の最適化後を出さず、今のベクターを出す
  return optSettings.on && optView === 'after' && result?.opt && result.opt.sig === colorSig(result.vector) ? result.opt : null;
}
const shownUrls = (): string[] => optShown()?.urls ?? result!.urls;
const vectorTag = (): string => (optSettings.on && result?.opt && result.opt.sig === colorSig(result.vector) ? (optView === 'after' ? '最適化後' : '最適化前') : 'ベクター');
/** 中央のベクターを今の状態に合わせて出し直す（復元・切り抜き・レイヤーでは出さない既存の決まりのまま）。 */
function applyVectorView() {
  if (!result) return;
  const ws = shell.current;
  if (ws === 'restore' || ws === 'layers' || ws === 'cutout' || ws === 'parts' || ws === 'batch' || ws === 'rig' || ws === 'scene') return;
  const u = shownUrls();
  viewer.setVector(u[0], u[1]);
  $('tag-right').textContent = vectorTag();
}
// すき間埋めを変えたら、札のサイズも測り直す（表示用の SVG は present が作り直す）。
// （既存の change が settings.gapFiller を変えてから動くよう、1 拍置く）
$('opt-gap').addEventListener('change', () => setTimeout(() => { if (optSettings.on) { scheduleOpt(0); renderStats(); } }, 0));
// 「リセット」: 最適化の設定も既定（オフ・標準）に戻す。区画の開閉は変えない。
let resetPrev: ReturnType<typeof vectorSnapshot> | null = null; // 「リセット」の直前の設定（「元に戻す」用。設定本体のリセットの前に取る）
$('btn-reset').addEventListener('click', () => {
  resetPrev = vectorSnapshot();
  optSettings = vecopt.resetSettings();
  optError = null;
  dropOptState(false);
  syncVecopt();
  applyVectorView();
  renderStats();
  updateExportUi();
});
// ==== [P4] 最適化 ここまで ====

// ==== [P5] 切り抜き ====
// （T5-UI: #cutout-panel に src/cutout/panel.ts を入れる。結果は showCompare('cutout', …)・applyCutout へ）
import { createCutoutPanel } from './cutout/panel.ts';
import { CUTOUT_METHOD_META } from './cutout/types.ts';
const cutoutPanel = createCutoutPanel({
  root: $('cutout-panel'),
  viewer,
  viewport: $('viewport'),
  getInput: () => getStageInput(),
  getApplied: () => appliedCutout,
  showCompare: (v) => showCompare('cutout', v),
  apply: (r) => applyCutout(r),
  toast: (m, kind, ms) => toast(m, kind, ms),
  save: (blob, name) => save(blob, name),
  setJob: (j) => shell.setJob('cutout', j),
  changed: () => syncNext(),
});
shell.onChange((id) => cutoutPanel.setActive(id === 'cutout'));
cutoutPanel.setActive(shell.current === 'cutout');
// ==== [P5] 切り抜き ここまで ====

// ==== [P8] 名前付きプリセット（02 復元・03 切り抜き・04 ベクター） ====
// 入れ物は presets/library.ts・中身と丸めは presets/places.ts・吹き出しは presets/ui.ts。ここは「今の設定を取る／当てる」の口だけ。
const paletteLib = createPaletteLibrary(localStorage);
/** 04 の設定のうち「リセット」が戻す範囲（format・rasterScale・bg・psd 以外）と、最適化の設定。 */
function vectorSnapshot() {
  return { settings: structuredClone(settings), opt: structuredClone(optSettings) };
}
/** 04 の最適化の設定を当てる（区画の開閉は変えない）。パネルの「変えた」と同じ後始末。 */
function applyOptSettings(next: Pick<VecoptSettings, 'on' | 'preset' | 'opts'>) {
  vecopt.apply({ ...vecopt.settings(), on: next.on, preset: next.preset, opts: { ...next.opts } });
  optSettings = vecopt.settings();
  optError = null;
  if (!optSettings.on) dropOptState(false);
  else scheduleOpt(150);
  syncVecopt();
  applyVectorView();
  renderStats();
  updateExportUi();
}
function vectorRestore(snap: ReturnType<typeof vectorSnapshot>): boolean {
  const s = structuredClone(snap.settings);
  settings.opts = s.opts;
  settings.method = s.method;
  settings.gapFiller = s.gapFiller;
  settings.preset = s.preset;
  if (s.paletteName) settings.paletteName = s.paletteName; else delete settings.paletteName;
  applyOptSettings(snap.opt);
  syncControls();
  saveSettings();
  run();
  return true;
}
function vectorCapture(): VectorPresetValue {
  const c = normalizeColorSettings(settings.opts, settings.paletteName);
  const co = colorOptsOf(c);
  const o = optSettings;
  return sanitizeVectorPreset({
    opts: { ...settings.opts, colors: co.colors, quantizer: co.quantizer, protect: co.protect },
    method: settings.method,
    gapFiller: settings.gapFiller,
    preset: settings.preset,
    palette: c.fixedPalette ? c.paletteName : undefined,
    optimize: { on: o.on, preset: o.preset, opts: o.opts },
  })!;
}
function vectorApply(v: VectorPresetValue): boolean {
  const o: VectorizeOptions = { ...DEFAULT_OPTIONS, ...v.opts };
  vectorApplyNotes.length = 0;
  // 固定パレットは名前で持つ。保存したパレットが在れば当て直し、無ければ固定を外す
  let paletteName: string | undefined;
  if (v.palette) {
    const p = paletteLib.list().find((x) => x.name === v.palette);
    const cols = p?.colors.map((h) => rgbOfHex(h)) ?? [];
    if (p && cols.length >= 2 && cols.every((c) => c !== null)) {
      o.fixedPalette = cols as NonNullable<(typeof cols)[number]>[];
      paletteName = p.name;
    } else vectorApplyNotes.push('固定パレットは無いため外しました');
  }
  settings.opts = o;
  settings.method = v.method;
  settings.gapFiller = v.gapFiller;
  settings.preset = v.preset;
  writeColorSettings(settings, normalizeColorSettings(o, paletteName));
  applyOptSettings(v.optimize);
  syncControls();
  saveSettings();
  vectorApplying = true;
  try { run(); } finally { vectorApplying = false; }
  return true;
}
const presetUI = createPresetUI({
  button: $<HTMLButtonElement>('btn-presets'),
  current: () => {
    const ws = $('app').dataset.ws;
    return ws === 'restore' || ws === 'cutout' || ws === 'vector' ? ws : null;
  },
  places: {
    restore: {
      id: 'restore',
      lib: createSettingsLibrary<RestorePresetValue>({ key: PRESET_KEYS.restore, sanitize: sanitizeRestorePreset }),
      capture: () => sanitizeRestorePreset(restoreUI.settings())!,
      apply: (v) => restoreUI.apply(v),
      snapshot: () => restoreUI.settings(),
      restoreSnapshot: (s) => restoreUI.apply(s as ReturnType<typeof restoreUI.settings>),
      summarize: summarizeRestore,
    },
    cutout: {
      id: 'cutout',
      lib: createSettingsLibrary<CutoutPresetValue>({ key: PRESET_KEYS.cutout, sanitize: sanitizeCutoutPreset }),
      capture: () => { const c = cutoutPanel.settings(); return cutoutPresetOf({ ...c.settings, method: c.method }); },
      apply: (v) => cutoutPanel.apply(v),
      snapshot: () => cutoutPresetOf(cutoutPanel.settings().settings),
      restoreSnapshot: (s) => cutoutPanel.apply(s as CutoutPresetValue),
      summarize: summarizeCutout,
    },
    vector: {
      id: 'vector',
      lib: createSettingsLibrary<VectorPresetValue>({ key: PRESET_KEYS.vector, sanitize: sanitizeVectorPreset }),
      capture: vectorCapture,
      apply: vectorApply,
      takeNote: () => { const n = vectorApplyNotes.length ? vectorApplyNotes.join('・') : null; vectorApplyNotes.length = 0; return n; },
      snapshot: vectorSnapshot,
      restoreSnapshot: (s) => vectorRestore(s as ReturnType<typeof vectorSnapshot>),
      summarize: summarizeVector,
    },
  },
  toast: (m, kind, ms, action) => toast(m, kind, ms, action),
  save: (blob, name) => save(blob, name),
});
shell.onChange(() => presetUI.sync());
// ==== [P8] 名前付きプリセット ここまで ====

// ==== [P6] パーツ ====
// #parts-panel に src/parts/panel.ts を入れる。入力は stageApi.getWorkingImage()・重ね絵は stageApi.setOverlay('parts', …)。
// ワークスペースを離れたら道具（setTool）と重ね絵を外し、戻ったら出し直す（panel.setActive）。
// 08 を初めて開いたときに読み込む（動的 import。区画の外の import を増やさない）。読み込み中は shell の「画像を開くと使えます」の欄のまま。
type PartsPanel = ReturnType<typeof import('./parts/panel.ts').createPartsPanel>;
let partsPanel: PartsPanel | null = null;
let partsLoading: Promise<PartsPanel | null> | null = null;
let sendToRig: () => void = () => {}; // [P9] 後ろの区画で入れる（08 の「10 アニメで動かす」）
function loadParts(): Promise<PartsPanel | null> {
  if (partsLoading) return partsLoading;
  const note = document.createElement('p');
  note.className = 'pt-loading';
  note.textContent = '読み込み中…';
  $('parts-panel').append(note);
  partsLoading = import('./parts/panel.ts').then((m) => {
    note.remove();
    partsPanel = m.createPartsPanel({
      root: $('parts-panel'),
      viewer,
      viewport: $('viewport'),
      stage: stageApi,
      setBadge: (t) => shell.setBadge('parts', t),
      toast: (m2, kind, ms) => toast(m2, kind, ms),
      save: (blob, name) => save(blob, name),
      sendToRig: () => sendToRig(),
      toCutout: () => shell.set('cutout'),
      changed: () => { session.touch(); syncNext(); },
    });
    if (shell.current === 'parts') partsPanel.setActive(true); // 読み込み中に別へ移っていたら有効にしない
    return partsPanel;
  }).catch((e) => { note.textContent = '読み込めませんでした。ページを開き直してください'; partsLoading = null; console.error(e); return null; });
  return partsLoading;
}
shell.onChange((id) => {
  if (id === 'parts') { if (partsPanel) partsPanel.setActive(true); else void loadParts(); }
  else partsPanel?.setActive(false); // 離れるときは同期（遅れて走ると 03 の道具を外す）
});
if (shell.current === 'parts') void loadParts();
// ==== [P6] パーツ ここまで ====

// ==== [P7] 一括 ====
// （T7-UI: #batch-panel と #batch-stage に src/batch/panel.ts を入れる。bind は stageApi.getCurrentSettings()・vectorizeToSvg は使わない専用 worker）
// 画面の JS は、09 を初めて開いたときに読む（最初の画面を重くしない）。読み込みが終わる前に別の画面へ移っていたら、有効にしない。
import type { BatchTab } from './batch/tab.ts';
import type { SentCharacter } from './batch/rig-panel.ts';
let batchPanel: BatchTab | null = null;
/** 10 から送られて、09 の画面を待っているキャラクター。 */
const charsForBatch: SentCharacter[] = [];
let batchLoading = false;
/** 最初の画面の「納品前に絵を検品する」から来て、画面の読み込みを待っている。 */
let checkWanted = false;
$('btn-hero-check').addEventListener('click', () => { if (batchPanel) void batchPanel.openDelivery(); else checkWanted = true; shell.set('batch'); });
function syncBatch(): void {
  const on = shell.current === 'batch';
  if (batchPanel) { batchPanel.setActive(on); return; }
  if (!on || batchLoading) return;
  batchLoading = true;
  import('./batch/tab.ts').then((m) => {
    batchPanel = m.createBatchTab({
      root: $('batch-panel'),
      stage: $('batch-stage'),
      shell,
      getCurrentSettings: () => stageApi.getCurrentSettings(),
      toast: (msg, kind, ms) => toast(msg, kind, ms),
      save: (blob, name) => save(blob, name),
      hasImage: () => source !== null,
      openImage: openAsWorkingImage,
      openPsd: openPsdInLayers,
      openAiNote,
    });
    batchPanel.setActive(shell.current === 'batch');
    void batchPanel.addCharacters(charsForBatch.splice(0));
    if (checkWanted) { checkWanted = false; void batchPanel.openDelivery(); }
  }, () => { batchLoading = false; toast('一括の画面を読み込めませんでした', 'error'); });
}
shell.onChange(() => syncBatch());
syncBatch();
/** 10 の「09 一括へ送る」。 */
function sendCharacterToBatch(file: File, from: string): void {
  charsForBatch.push({ file, from });
  shell.set('batch');
  if (batchPanel) void batchPanel.addCharacters(charsForBatch.splice(0));
}
// ==== [P7] 一括 ここまで ====

// ==== [P9] アニメ ====
// #rig-panel と #rig-stage に src/rig/panel.ts を入れる。取り込みの元は 08 パーツ（partsPanel.getRigSource）。
// 09 と同じく、10 を初めて開いたときに読む。読み込みが終わる前に別の画面へ移っていたら有効にしない。
import type { RigPanel } from './rig/panel.ts';
let rigPanel: RigPanel | null = null;
let rigLoading: Promise<RigPanel | null> | null = null;
function loadRig(): Promise<RigPanel | null> {
  if (rigPanel) return Promise.resolve(rigPanel);
  rigLoading ??= import('./rig/panel.ts').then((m) => {
    rigPanel = m.createRigPanel({
      root: $('rig-panel'),
      stage: $('rig-stage'),
      shell,
      hasParts: () => partsPanel?.hasParts() ?? false,
      getPartsSource: async () => (partsPanel ? partsPanel.getRigSource() : null),
      stageApi,
      sendToBatch: sendCharacterToBatch,
      changed: () => syncNext(),
      toast: (msg, kind, ms) => toast(msg, kind, ms),
      save: (blob, name) => save(blob, name),
    });
    rigPanel.setActive(shell.current === 'rig');
    return rigPanel;
  }, () => { rigLoading = null; toast('アニメの画面を読み込めませんでした', 'error'); return null; });
  return rigLoading;
}
function syncRig(): void {
  const on = shell.current === 'rig';
  if (rigPanel) { rigPanel.setActive(on); return; }
  if (on) void loadRig();
}
shell.onChange(() => syncRig());
syncRig();
/** 08 の「10 アニメで動かす」: 10 へ移り、読み込みを待って 08 のパーツを取り込ませる。 */
sendToRig = () => {
  shell.set('rig');
  void loadRig().then((p) => { if (p && shell.current === 'rig') return p.importFromParts(); });
};
/** 06 の「動きへ送る」: 10 へ移り、その PSD を 10 で開いたのと同じに取り込む。 */
function sendPsdToRig(file: File): void {
  shell.set('rig');
  void loadRig().then((p) => { if (p && shell.current === 'rig') return p.openFile(file); });
}
// ==== [P9] アニメ ここまで ====

// ==== [P12] 作品 ====
// 作品ファイル（.amproj）と、01〜08 の作りかけの控え。段取りは src/project/session.ts。ここは 01〜08 の中身の出し入れだけ。
/** 開いた PSD の元のファイル（レイヤーを直していなければ、これをそのまま入れる）。 */
let workPsdFile: Blob | null = null;
/** レイヤーを直した回数（開くたびに 0）と、その時点の PSD。 */
let psdRev = 0;
let psdBytes: { rev: number; file: Blob | null; bytes: Uint8Array } | null = null;
async function workPsd(): Promise<Uint8Array> {
  if (!psdBytes || psdBytes.rev !== psdRev || psdBytes.file !== workPsdFile) {
    const at = { rev: psdRev, file: workPsdFile };
    psdBytes = { ...at, bytes: new Uint8Array(psdRev === 0 && workPsdFile ? await workPsdFile.arrayBuffer() : await layers.psdBytes()) };
  }
  return psdBytes.bytes;
}
/** 01〜08 の今の中身（パーツと PSD のほか）。待たずに 1 度に写す。 */
function workSnapshot(): Work {
  if (!source) return { ...EMPTY_WORK, screen: shell.current, ai: savedNote() };
  const c = normalizeColorSettings(settings.opts, settings.paletteName);
  const cs = cutoutPanel.settings();
  const colors = pal.edits();
  return {
    ...EMPTY_WORK,
    screen: shell.current,
    source: { name: source.name, via: source.via, ...(source.dpi ? { dpi: source.dpi } : {}), ...(source.originalSize ? { originalSize: source.originalSize } : {}), ...(layers.active ? {} : { image: originalBase().image }) },
    restore: pristine ? appliedResult : null,
    cutout: appliedCutout ? { ...appliedCutout } : null,
    ai: savedNote(),
    settings: {
      restore: restoreUI.settings(), cutout: cutoutPresetOf({ ...cs.settings, method: cs.method }), vector: vectorCapture(),
      ...(c.fixedPalette ? { palette: { colors: c.fixedPalette.map((x) => ({ ...x })), ...(c.paletteName ? { name: c.paletteName } : {}) } } : {}),
      ...(colors ? { colors } : {}),
    },
  };
}
async function captureWork(): Promise<Work | null> {
  for (let i = 0; i < 4; i++) {
    const at = workSerial;
    const w = workSnapshot();
    const psd = w.source && layers.active ? await workPsd() : null;
    const parts = w.source ? await partsPanel?.saveState() : null;
    if (at !== workSerial) continue; // 待つ間に変わった
    return { ...w, source: w.source && psd ? { ...w.source, psd } : w.source, parts: parts?.state ?? null, activePart: parts?.activeId ?? null };
  }
  return null;
}
/** 画像を閉じて、最初の状態に戻す。 */
function closeSource(): void {
  loadSeq.next();
  layers.close();
  dropCutout();
  dropRestore();
  jobCounter++;
  clearTimeout(debounce);
  debounce = 0;
  pendingRun = false;
  if (busyJob && worker) { worker.terminate(); worker = null; busyJob = 0; }
  endVecJob();
  hideProgress();
  for (const id of [...compares.keys()]) void showCompare(id, null);
  if (source) URL.revokeObjectURL(source.url);
  source = null;
  workPsdFile = null;
  dropImageUses();
  sourceSerial++;
  aiCache.clear();
  pal.reset();
  clearResult();
  viewer.clearOverlays();
  app.dataset.state = 'empty';
  $('file-chip').hidden = true;
  shell.setFile(null);
  restoreUI.originalChanged();
  renderHistory();
  renderStats();
  workingChanged();
}
async function applyWork(w: Work): Promise<string[]> {
  const lost: string[] = [];
  const s = w.source;
  if (!s) { if (source) closeSource(); setNote(w.ai ?? EMPTY_NOTE); return lost; }
  loadSeq.next(); // 読んでいる途中のファイルがあれば、捨てる
  if (s.psd) {
    const file = new Blob([s.psd as BlobPart]);
    const image = await layers.open(s.psd.slice().buffer as ArrayBuffer, s.name);
    setSource({ image, name: s.name, via: s.via, dpi: s.dpi, url: URL.createObjectURL(await encodePng(image)), ...(s.originalSize ? { originalSize: s.originalSize } : {}) }, true);
    workPsdFile = file;
  } else {
    setSource({ image: s.image!, name: s.name, via: s.via, dpi: s.dpi, url: URL.createObjectURL(await encodePng(s.image!)), ...(s.originalSize ? { originalSize: s.originalSize } : {}) });
  }
  const vector = sanitizeVectorPreset(w.settings.vector);
  if (vector) {
    delete vector.palette; // 色は下で直に当てる（保存したパレットが、この PC に無くてもよい）
    vectorApply(vector);
    const p = w.settings.palette;
    if (p) { writeColorSettings(settings, normalizeColorSettings({ ...settings.opts, fixedPalette: p.colors }, p.name)); syncControls(); saveSettings(); }
  }
  const restore = sanitizeRestorePreset(w.settings.restore);
  if (restore) restoreUI.apply(restore);
  const cutout = sanitizeCutoutPreset(w.settings.cutout);
  if (cutout) cutoutPanel.apply(cutout);
  if (w.restore) { await restoreUI.adopt(w.restore); await applyRestore(w.restore); }
  if (w.cutout) await applyCutout({ ...w.cutout });
  if (w.parts) {
    const p = await loadParts();
    if (!p || !(await p.loadState(w.parts, w.activePart))) lost.push('パーツを戻せませんでした');
  }
  if (w.settings.colors) pal.restore(w.settings.colors);
  setNote(w.ai ?? EMPTY_NOTE);
  return lost;
}
/** 絵の小さい写し（札用）。大きい絵は画素を飛ばして写してから縮める。 */
function smallPicture(img: RGBAImage, px = 112): string {
  const step = Math.max(1, Math.floor(Math.max(img.width, img.height) / (px * 4)));
  const w = Math.max(1, Math.floor(img.width / step)), hgt = Math.max(1, Math.floor(img.height / step));
  const from = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  const mid = document.createElement('canvas'); mid.width = w; mid.height = hgt;
  const data = new ImageData(w, hgt); const to = new Uint32Array(data.data.buffer);
  for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) to[y * w + x] = from[y * step * img.width + x * step];
  mid.getContext('2d')!.putImageData(data, 0, 0);
  const k = Math.min(1, px / Math.max(w, hgt));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(hgt * k));
  const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(mid, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}
/** 今の絵が、どこまで進んだか（札の文）。 */
const workStage = (w: Pick<Work, 'parts' | 'cutout' | 'restore'>): string =>
  (w.parts ? 'パーツ分けまで' : w.cutout ? `${w.cutout.label === '線画' ? '線画' : '切り抜き'}まで` : w.restore ? '復元まで' : layers.active ? 'レイヤーの途中' : '絵を開いた所');
function workLook(w: Work): { stage: string; thumb?: string } {
  return { stage: workStage(w), ...(source ? { thumb: smallPicture(source.image) } : {}) };
}
/** 中身が変わるたびに進む（控えを写している間に変わったかを見る）。 */
let workSerial = 0;
const workSession = createSession({
  shell,
  client: projectClient(),
  toast: (m, kind, ms) => toast(m, kind, ms),
  save: (blob, name) => save(blob, name),
  capture: captureWork,
  worth: () => source !== null && (pristine !== null || preCutout !== null || (partsPanel?.hasParts() ?? false) || (layers.active && psdRev > 0) || pal.hasEdits()),
  name: () => source?.name.replace(/\.[^.]+$/, '') ?? '',
  busy: () => layers.busy || psdBusy,
  apply: applyWork,
  loaded: () => { if (pendingRun && !deferRun()) { pendingRun = false; run(true); } }, // 保留していたベクター化を、見ている画面に合わせて走らせる
  rig: () => rigPanel,
  loadRig,
  scene: () => scenePanel,
  loadScene,
  look: workLook,
  rows: $('hero-drafts'),
});
const session: Pick<Session, 'touch'> = { touch() { workSerial++; workSession.touch(); } };
// AI を使った記録（申告用の 1 枚）。復元と切り抜きは、今その結果を使っている間だけ入る
setLiveUses(() => {
  const i = pristine ? appliedResult?.info : null; const at = '';
  return [
    ...(i && i.device !== 'none' ? [{ step: '復元（拡大・くっきり）', tool: toolName(i.engine), model: i.engine === 'browser' ? '' : i.model, where: i.device === 'browser' ? BROWSER : HERE, scope: 'image' as const, at, count: 1, on: true }] : []),
    ...(appliedCutout?.detail === CUTOUT_METHOD_META.ai.title ? [{ step: '背景を消す', tool: toolName('isnet-anime'), model: '', where: HERE, scope: 'image' as const, at, count: 1, on: true }] : []),
  ];
});
onNote(() => session.touch());
$('btn-ai-note').addEventListener('click', () => openAiNote());
function openAiNote(): void {
  void import('./delivery/ai-dialog.ts').then((m) => m.openAiDialog({ work: source?.name.replace(/\.[^.]+$/, '') ?? '', save: (b, n) => save(b, n), toast: (t, k, ms) => toast(t, k, ms) }), () => toast('画面を読み込めませんでした', 'error'));
}
$('btn-work-save').addEventListener('click', () => void workSession.save());
$('btn-hero-work').addEventListener('click', () => openWorkPicker());
const workInput = $<HTMLInputElement>('work-input');
const openWorkPicker = () => workInput.click();
workInput.addEventListener('change', () => {
  const f = workInput.files?.[0];
  workInput.value = '';
  if (f) void workSession.openFile(f);
});
const isWorkFile = (f: File) => /\.amproj$/i.test(f.name);
shell.onChange((id) => { if (id === 'import') workSession.refresh(); });
// 作品ファイルは、どの画面に落としても作品として開く（10・11・09 の受け口より先に見る）
window.addEventListener('drop', (e) => {
  const f = [...(e.dataTransfer?.files ?? [])].find(isWorkFile);
  if (!f || document.querySelector('dialog[open]')) return; // 窓が開いている間は、後ろの作品を替えない（下の受け口が止める）
  e.preventDefault();
  e.stopImmediatePropagation();
  dragDepth = 0;
  overlay.classList.remove('show');
  document.querySelectorAll('.se-over').forEach((x) => x.classList.remove('se-over'));
  void workSession.openFile(f);
}, true);
// ==== [P12] 作品 ここまで ====

// ==== [P11] 動画 ====
// #scene-panel と #scene-stage に src/scene/panel.ts を入れる。11 を初めて開いたときに読む。
import type { ScenePanel } from './scene/panel.ts';
let scenePanel: ScenePanel | null = null;
let sceneLoading: Promise<ScenePanel | null> | null = null;
function loadScene(): Promise<ScenePanel | null> {
  if (sceneLoading) return sceneLoading;
  sceneLoading = import('./scene/panel.ts').then((m) => {
    scenePanel = m.createScenePanel({
      root: $('scene-panel'),
      stage: $('scene-stage'),
      shell,
      getRigCharacter: () => rigPanel?.getCurrent() ?? null,
      toast: (msg, kind, ms) => toast(msg, kind, ms),
      save: (blob, name) => save(blob, name),
    });
    scenePanel.setActive(shell.current === 'scene');
    return scenePanel;
  }, () => { sceneLoading = null; toast('動画の画面を読み込めませんでした', 'error'); return null; });
  return sceneLoading;
}
function syncScene(): void {
  const on = shell.current === 'scene';
  if (scenePanel) scenePanel.setActive(on); else if (on) void loadScene();
}
shell.onChange(() => syncScene());
syncScene();
// ==== [P11] 動画 ここまで ====

// ==== [P12] 立体感とノーマルマップ ====
// 07 書き出しのボタン。今の絵（復元・切り抜きの後）を src/light/editor.ts の窓で開く。
const normalBtn = $<HTMLButtonElement>('btn-normal');
const syncNormal = (): void => { normalBtn.disabled = getWorkingImage() === null; };
normalBtn.addEventListener('click', () => openRelief());
function openRelief(): void {
  const w = getWorkingImage();
  if (!w) return;
  void Promise.all([import('./light/editor.ts'), import('./light/types.ts')]).then(([m, t]) => m.openReliefEditor({ name: w.name.replace(/\.[^.]+$/, ''), subject: { kind: 'image', image: w.image }, relief: t.RELIEF_DEFAULT, toast: (msg, kind, ms) => toast(msg, kind, ms), save: (blob, name) => save(blob, name) }), () => toast('立体感の画面を読み込めませんでした', 'error'));
}
shell.onChange(syncNormal); onWorkingImageChange(syncNormal); syncNormal();
// ==== [P12] 立体感とノーマルマップ ここまで ====

// ==== [P14] 線画の下塗り ====
// 今の絵を src/flat/editor.ts の窓で開く（最初の画面・切り抜きの線画の「次にすること」・07 書き出し）。
const flatBtn = $<HTMLButtonElement>('btn-flat');
const syncFlat = (): void => { flatBtn.disabled = getWorkingImage() === null; };
flatBtn.addEventListener('click', () => openFlat());
function openFlat(): void {
  const w = getWorkingImage();
  if (!w) return;
  void import('./flat/editor.ts').then((m) => m.openFlatEditor({ name: w.name.replace(/\.[^.]+$/, ''), image: w.image, toast: (msg, kind, ms) => toast(msg, kind, ms), save: (blob, name) => save(blob, name), openLayers: openPsdInLayers }), () => toast('下塗りの画面を読み込めませんでした', 'error'));
}
shell.onChange(syncFlat); onWorkingImageChange(syncFlat); syncFlat();
// ==== [P14] 線画の下塗り ここまで ====

let toastTimer = 0;
let toastMs = 3200;
function armToast(ms: number) {
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($('toast').hidden = true), ms);
}
/** action = 知らせの中のボタン（「元に戻す」など）。押すと知らせを閉じて run する。キーボードで届く。ボタンに触れている間は消えない。 */
function toast(msg: string, kind: 'info' | 'error' = 'info', ms = 3200, action?: { label: string; run(): void }) {
  const t = $('toast');
  t.className = `toast${kind === 'error' ? ' error' : ''}${action ? ' has-action' : ''}`;
  if (action) {
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = msg;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      clearTimeout(toastTimer);
      t.hidden = true;
      t.replaceChildren();
      action.run();
    });
    t.replaceChildren(text, b);
  } else {
    t.textContent = msg;
  }
  t.hidden = false;
  toastMs = ms;
  armToast(ms);
}
// 「元に戻す」に触れている・focus している間は消さない（離れたら少し置いて消す）
$('toast').addEventListener('pointerenter', () => clearTimeout(toastTimer));
$('toast').addEventListener('focusin', () => clearTimeout(toastTimer));
$('toast').addEventListener('pointerleave', () => { if (!$('toast').hidden && !$('toast').contains(document.activeElement)) armToast(Math.min(toastMs, 2500)); });
$('toast').addEventListener('focusout', () => { if (!$('toast').hidden) armToast(Math.min(toastMs, 2500)); });

/** 下の帯の「ベクター化」の札（中央の #progress とは別に出す）。 */
let vecBusy = false; // ベクター化の最中（AI 拡大の間も含む。busyJob は worker に渡してから立つ）
let vecFailed = false; // 直前のベクター化が失敗した（result は前の設定・前の絵の物）
const vecJob = (ratio?: number) => { vecBusy = true; shell.setJob('vector', { text: 'ベクター化', ratio }); };
const endVecJob = () => { vecBusy = false; shell.setJob('vector', null); };

function showProgress(text: string, fraction: number) {
  progressEl.hidden = false;
  $('progress-text').textContent = text;
  $('progress-fill').style.width = `${Math.round(Math.max(0.03, fraction) * 100)}%`;
}
function hideProgress() {
  if (psdBusy || restoreBusy) return; // PSD の書き出し・復元の実行中は、その進捗表示を消さない
  progressEl.hidden = true;
}

/** エンジン(core/pipeline.ts)の進捗名 → 日本語。知らない名前は原文のまま出す。 */
const STAGE_JA: Record<string, string> = {
  'Denoising': 'ノイズを軽減',
  'Upscaling': '拡大',
  'Finding colours': '色を検出',
  'Cleaning up regions': '領域を整理',
  'Tracing curves': '曲線をトレース',
  'Assembling shapes': '図形を組み立て',
  'Done': '完了',
  'Building PSD layers': 'PSD のレイヤーを作成',
  'Upscaling PSD': 'PSD を拡大',
};
const stageJa = (s: string) => STAGE_JA[s] ?? s;

/** デコーダ(decode.ts)の状況・エラー文 → 日本語。 */
function statusJa(msg: string): string {
  if (msg.startsWith('Loading universal decoder')) return '汎用デコーダを読み込み中（初回のみ）…';
  return msg;
}
function errorJa(msg: string): string {
  const m = /^Could not read [“"](.*)[”"]\. The format isn't supported or the file is damaged\.$/s.exec(msg);
  return m ? `「${m[1]}」を読み込めませんでした。未対応の形式か、ファイルが壊れています。` : msg;
}

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// =============================================================================================
// Theme

function applyTheme(t: Theme) {
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try {
    if (t === 'system') localStorage.removeItem('vectorize.theme');
    else localStorage.setItem('vectorize.theme', t);
  } catch { /* ignore */ }
  setRadio('theme', t);
}
const savedTheme = (document.documentElement.dataset.theme as Theme | undefined) ?? 'system';

// =============================================================================================
// Radio groups

function setRadio(groupId: string, value: string | null) {
  for (const b of $(groupId).querySelectorAll<HTMLButtonElement>('[role="radio"]')) {
    const on = b.dataset.value === value;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on || (value === null && b === $(groupId).querySelector('[role="radio"]')) ? 0 : -1;
  }
}

function bindRadio(groupId: string, onChange: (v: string) => void) {
  const group = $(groupId);
  const buttons = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const select = (b: HTMLButtonElement) => {
    const v = b.dataset.value ?? '';
    setRadio(groupId, v);
    onChange(v);
  };
  buttons.forEach((b, i) => {
    b.addEventListener('click', () => select(b));
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const next = buttons[(i + d + buttons.length) % buttons.length];
      next.focus();
      select(next);
    });
  });
}

// =============================================================================================
// Settings UI

const speckleIn = $<HTMLInputElement>('opt-speckle');
const smoothIn = $<HTMLInputElement>('opt-smooth');
const cornerIn = $<HTMLInputElement>('opt-corner');
const psdLight = $<HTMLInputElement>('psd-light');
const psdLightAuto = $<HTMLInputElement>('psd-light-auto');
const psdWidth = $<HTMLInputElement>('psd-width');
const psdWidthAuto = $<HTMLInputElement>('psd-width-auto');

function rangeFill(input: HTMLInputElement) {
  const f = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
  input.style.setProperty('--fill', `${f * 100}%`);
}

function syncControls() {
  const o = settings.opts;
  setRadio('presets', settings.preset || null);
  setRadio('opt-upscale', String(o.upscale));
  setRadio('opt-method', settings.method);
  setRadio('opt-layering', o.layering);
  setRadio('dl-format', settings.format);
  setRadio('bg-mode', settings.bg);
  $<HTMLInputElement>('opt-denoise').checked = o.denoise;
  $<HTMLInputElement>('opt-bg').checked = o.removeBackground;
  $<HTMLInputElement>('opt-gap').checked = settings.gapFiller;
  speckleIn.value = String(o.speckle);
  smoothIn.value = String(o.smoothness);
  cornerIn.value = String(o.cornerAngle);
  $<HTMLSelectElement>('dl-scale').value = String(settings.rasterScale);
  const ps = settings.psd;
  setRadio('psd-bg', ps.background);
  psdLightAuto.checked = ps.lightnessAuto;
  psdLight.value = String(ps.lightness);
  psdLight.disabled = ps.lightnessAuto;
  psdWidthAuto.checked = ps.widthAuto;
  psdWidth.value = String(ps.width);
  psdWidth.disabled = ps.widthAuto;
  viewer.setBackground(settings.bg);
  updateLabels();
}

function updateLabels() {
  const o = settings.opts;
  $('out-speckle').textContent = o.speckle === 0 ? 'オフ' : `${o.speckle} px`;
  $('out-smooth').textContent = o.smoothness.toFixed(2);
  $('out-corner').textContent = `${o.cornerAngle}°`;
  const ps = settings.psd;
  $('out-psd-light').textContent = ps.lightnessAuto ? '自動' : ps.lightness.toFixed(2);
  $('out-psd-width').textContent = ps.widthAuto ? '自動' : `${ps.width} px`;
  for (const r of [speckleIn, smoothIn, cornerIn, psdLight, psdWidth]) rangeFill(r);
  $('sum-upscale').textContent = `${o.upscale ? `${o.upscale}×` : '自動'} · ${settings.method === 'ai' ? 'AI' : '標準'}`;
  $('sum-colors').textContent = result ? `${result.vector.palette.length} 色` : o.fixedPalette ? `${o.fixedPalette.length} 色` : o.colors ? `最大 ${o.colors} 色` : '自動';
  $('sum-output').textContent = `${o.layering === 'stacked' ? '重ねる' : 'くり抜く'}${o.removeBackground ? ' · 背景なし' : ''}`;
  $('method-hint').textContent =
    settings.method === 'ai'
      ? 'GPU でニューラル超解像を行います。小さい・ぼやけた・低画質の画像向け。初回のみ 1 MB のモデルをダウンロードします。'
      : '高速でシャープなリサンプリング。小さい・ぼやけた画像には AI をお試しください。';
  $('layering-hint').textContent =
    o.layering === 'stacked'
      ? '図形を上に重ねていきます。つなぎ目が出にくく、編集もしやすい方式です。'
      : '図形が重ならず、パズルのピースのように隣り合います。カット・プロッタ・CAD 向け。';
  updateExportUi();
  colorPanel.refresh();
}

/** A setting changed by hand: the preset no longer applies. */
function changed(rerun = true) {
  settings.preset = '';
  setRadio('presets', null);
  updateLabels();
  saveSettings();
  if (rerun) run();
}

bindRadio('presets', (v) => {
  const p = PRESETS[v] ?? {};
  const prev = settings.opts as unknown as Record<string, unknown>;
  settings.opts = { ...DEFAULT_OPTIONS, ...p };
  // 色の方式・保護・当てているパレットはプリセットで変えない（同じパレットで何枚も作るため）
  for (const k of ['quantizer', 'protect', 'fixedPalette'] as const) if (prev[k] !== undefined) (settings.opts as unknown as Record<string, unknown>)[k] = prev[k];
  if (p.method) settings.method = p.method;
  settings.preset = v;
  syncControls();
  saveSettings();
  run();
});
bindRadio('opt-upscale', (v) => { settings.opts.upscale = Number(v); changed(); });
bindRadio('opt-method', (v) => { settings.method = v as Method; changed(); });
bindRadio('opt-layering', (v) => { settings.opts.layering = v as VectorizeOptions['layering']; changed(); });
$<HTMLInputElement>('opt-denoise').addEventListener('change', (e) => { settings.opts.denoise = (e.target as HTMLInputElement).checked; changed(); });
$<HTMLInputElement>('opt-bg').addEventListener('change', (e) => { settings.opts.removeBackground = (e.target as HTMLInputElement).checked; changed(); });
$<HTMLInputElement>('opt-gap').addEventListener('change', (e) => {
  settings.gapFiller = (e.target as HTMLInputElement).checked;
  saveSettings();
  if (result) present(result.vector, result.working);
});
speckleIn.addEventListener('input', () => { settings.opts.speckle = Number(speckleIn.value); changed(); });
smoothIn.addEventListener('input', () => { settings.opts.smoothness = Number(smoothIn.value); changed(); });
cornerIn.addEventListener('input', () => { settings.opts.cornerAngle = Number(cornerIn.value); changed(); });
$('btn-reset').addEventListener('click', () => {
  const prev = resetPrev ?? vectorSnapshot();
  resetPrev = null;
  const keep = { format: settings.format, rasterScale: settings.rasterScale, bg: settings.bg, psd: settings.psd };
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS), keep);
  delete settings.paletteName;
  syncControls();
  saveSettings();
  run();
  toast('設定を初期値に戻しました', 'info', 6000, { label: '元に戻す', run: () => vectorRestore(prev) });
});

bindRadio('theme', (v) => applyTheme(v as Theme));
bindRadio('view-mode', (v) => viewer.setMode(v as ViewMode));
// 画素表示（手で切り替える）。入／切は localStorage に残す
const PIXEL_KEY = 'assetmaker.view.pixel';
function setPixelMode(on: boolean, save = true) {
  viewer.setPixelMode(on);
  $('pixel-mode').setAttribute('aria-pressed', String(on));
  if (save) { try { localStorage.setItem(PIXEL_KEY, on ? '1' : '0'); } catch { /* 保存できなくても動く */ } }
}
$('pixel-mode').addEventListener('click', () => setPixelMode(!viewer.pixel));
try { if (localStorage.getItem(PIXEL_KEY) === '1') setPixelMode(true, false); } catch { /* 読めなければ切 */ }
// カーソルの位置と色（色は前の面に出している絵。RGBAImage を持っているときだけ）
function frontImage(): RGBAImage | null {
  if (!source) return null;
  const ws = shell.current;
  if (ws === 'layers' || ws === 'cutout' || ws === 'parts') {
    const cp = compares.get(ws);
    if (cp) return cp.beforeImage;
    return (ws === 'layers' ? originalBase() : ws === 'parts' ? source : (preCutout ?? source)).image;
  }
  return (ws === 'restore' ? originalBase() : source).image;
}
bindCursorInfo(viewer, $('cursor-info'), $('cursor-info').closest<HTMLElement>('.statusbar')!, frontImage);
shell.onChange(() => viewer.refreshHover());
bindRadio('bg-mode', (v) => { settings.bg = v; viewer.setBackground(v); saveSettings(); });

// PSD 書き出しの設定（プレビューには影響しないので再ベクター化はしない）。
function psdChanged() {
  psdLight.disabled = settings.psd.lightnessAuto;
  psdWidth.disabled = settings.psd.widthAuto;
  updateLabels();
  saveSettings();
}
psdLightAuto.addEventListener('change', () => { settings.psd.lightnessAuto = psdLightAuto.checked; psdChanged(); });
psdWidthAuto.addEventListener('change', () => { settings.psd.widthAuto = psdWidthAuto.checked; psdChanged(); });
psdLight.addEventListener('input', () => { settings.psd.lightness = Number(psdLight.value); psdChanged(); });
psdWidth.addEventListener('input', () => { settings.psd.width = Number(psdWidth.value); psdChanged(); });
bindRadio('psd-bg', (v) => { settings.psd.background = v === 'transparent' ? 'transparent' : 'white'; saveSettings(); });
$('zoom-in').addEventListener('click', () => viewer.zoomBy(1.25));
$('zoom-out').addEventListener('click', () => viewer.zoomBy(0.8));
$('zoom-fit').addEventListener('click', () => viewer.fit());
$('zoom-label').addEventListener('click', () => viewer.setZoom(1));

// =============================================================================================
// Loading images

/** 開いた後にすること。to = 見せる画面・rig = キャラを動かす（PSD はそのままアニメへ）・then = 開いた後に呼ぶ。 */
interface Opening { to?: WorkspaceId; rig?: boolean; then?(): void }

function setHeroLoading(text: string | null) {
  $('dz-loading').hidden = text === null;
  if (text) $('dz-loading-text').textContent = text;
}

/** 先頭が 8BPS・version 1（PSD。PSB の version 2 は対象外）か。 */
async function isPsdFile(file: File): Promise<boolean> {
  try {
    const head = new DataView(await file.slice(0, 6).arrayBuffer());
    return head.byteLength >= 6 && head.getUint32(0) === 0x38425053 && head.getUint16(4) === 1;
  } catch {
    return false;
  }
}

/** 読み込みの番号。遅い読み込み（HEIC・大きな PSD）が、後から選ばれた画像を上書きしないように、最後の 1 つだけを採る。 */
const loads = createSeq();
const loadSeq = { ...loads, next: () => { closeRigDoor(); flatRead?.stop(); flatRead = null; return loads.next(); } };
/** レイヤーの画面で開けなかった PSD を、1 枚の絵として読んでいる途中の物。 */
let flatRead: ReturnType<typeof readFlat> | null = null;

/** レイヤーの画面で開けなかった PSD の知らせに付けるボタン。最初の画面の「キャラを動かす」と同じ入口へ渡し、1 枚の絵としての読み込みはやめる。 */
const rigDoor = (file: File, live: () => boolean) => ({ label: 'アニメで開く', run: () => { if (live()) { loadSeq.next(); openInRig(file); } } });
/** その知らせが消えるまで（ms）。1 枚の絵として読む間（大きな PSD で数十秒）は出しておき、開いたら 6 秒で消す。 */
const RIG_DOOR_MS = 60000;
const rigDoorShown = () => !$('toast').hidden && $('toast').querySelector('.toast-action')?.textContent === 'アニメで開く';
/** 出ていれば消す。ほかの物を開き始めた後に、前の PSD のボタンを残さない。 */
function closeRigDoor(): void { if (rigDoorShown()) $('toast').hidden = true; }

/** PSD を doc worker で開いて Source にする。開けなかったら理由を toast して false（呼び出し側が従来の読み込みへ）。live = まだ最後に選ばれたファイルか。 */
async function loadPsd(file: File, live: () => boolean, how: Opening = {}): Promise<boolean> {
  try {
    const bytes = await file.arrayBuffer();
    const keep = new Blob([bytes]); // [P12] 作品に入れる元の PSD（ディスクの元ファイルが後で変わってもよいように写す）
    const dpi = await dpiOfFile(new Uint8Array(bytes));
    const composite = await layers.open(bytes, file.name || 'image.psd', live);
    const blob = await encodePng(composite);
    if (!live()) return true;
    setSource({ image: composite, name: file.name || 'image.psd', url: URL.createObjectURL(blob), via: 'PSD', dpi }, true, how.to ?? (shell.current === 'import' ? 'layers' : undefined));
    workPsdFile = keep;
    return true;
  } catch (e) {
    if (!live()) return true;
    console.info('[psd]', e); // 元の理由（英語）は、画面には出さない
    toast(`${openErrorText(e)}。通常の画像として読み込みます。`, 'error', RIG_DOOR_MS, rigDoor(file, live));
    return false;
  }
}

async function loadFile(file: File, how: Opening = {}) {
  closeRigDoor();
  if (isWorkFile(file)) { await workSession.openFile(file); return; } // [P12] 作品
  if (/\.amchar$/i.test(file.name)) { openInRig(file); return; }
  const my = loadSeq.next();
  const live = () => loadSeq.isCurrent(my);
  const tell = (text: string) => { if (source && shell.current !== 'import') showProgress(text, 0.05); else setHeroLoading(text); };
  tell('画像を読み込み中…');
  let psd = false;
  try {
    psd = await isPsdFile(file);
    if (!live()) return;
    if (psd && how.rig) { openInRig(file); return; } // レイヤーのまま、アニメがパーツとして取り込む
    if (psd) {
      tell('PSD を読み込み中…');
      if (await loadPsd(file, live, how)) { if (live()) how.then?.(); return; }
    }
    const onStatus = (msg: string) => { if (live()) tell(statusJa(msg)); };
    const decoded = await (psd ? (flatRead = readFlat(file, onStatus)).promise : decodeFile(file, onStatus));
    const blob = await encodePng(decoded.image);
    const dpi = await dpiOfFile(new Uint8Array(await file.arrayBuffer()));
    if (!live()) return;
    const door = rigDoorShown();
    setSource({
      image: decoded.image,
      name: file.name || 'pasted-image.png',
      url: URL.createObjectURL(blob),
      via: decoded.via === 'imagemagick' ? (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? 'file').toUpperCase() : (file.type.split('/')[1] || 'image').toUpperCase().replace('SVG+XML', 'SVG').replace('JPEG', 'JPG'),
      originalSize: decoded.originalSize,
      dpi,
    }, false, how.to);
    // 開いた後も、ボタンは 6 秒残す（「縮小しました」に替わっていれば、その知らせに付ける）。触れている間は消さない
    if (door && !rigDoorShown()) toast($('toast').textContent!, 'info', 6000, rigDoor(file, live));
    else if (door && !$('toast').matches(':hover, :focus-within')) armToast(6000);
    if (how.rig) splitParts();
    how.then?.();
  } catch (e) {
    if (!live()) return;
    hideProgress();
    const text = e instanceof Error ? errorJa(e.message) : 'このファイルを読み込めませんでした。';
    if (psd) toast(text, 'error', 12000, rigDoor(file, live)); else toast(text, 'error', 6000); // 1 枚の絵としても開けない PSD でも、アニメで開く道は残す
  } finally {
    if (live()) setHeroLoading(null);
  }
}

function setSource(s: Source, fromPsd = false, to?: WorkspaceId) {
  workSession.leave(); // [P12] 今の絵の控えは「前回の続き」に残す
  if (!fromPsd) layers.close(); // PSD 以外を開いたら doc worker を終了してレイヤー欄を消す
  optView = 'after'; vecopt.resetView(); // [P4] 別の画像では「最適化後」に戻す
  dropCutout(); // 切り抜きの適用は復元より先に外す（source が直前の画像へ戻る）
  dropRestore(); // 復元の適用を先に外す（source が元画像へ戻り、下の revoke が元画像の URL を捨てる）
  if (source) URL.revokeObjectURL(source.url);
  source = s;
  setSourceDpi(s.dpi);
  dropImageUses();
  sourceSerial++;
  aiCache.clear();
  const hadEdits = pal.reset();
  if (hadEdits) toast('画像が変わったので色の編集を取り消しました');
  clearResult();
  app.dataset.state = 'loaded';
  $('file-chip').hidden = false;
  $('file-name').textContent = s.name;
  $('file-chip').removeAttribute('title');
  $('file-chip').dataset.tip = s.name; // 帯が狭いとき名前は省略される。全部は吹き出しで読める
  $('file-meta').textContent = `${s.via} · ${s.image.width}×${s.image.height}`;
  shell.setFile({ name: s.name, meta: $('file-meta').textContent!, url: s.url });
  // 何をするかを決めて開いたら、その画面から。決めずに開いたら復元から（何も自動では始めない）
  if (to) shell.set(to); else if (shell.current === 'import' && !workSession.loading) shell.set('restore');
  restoreUI.originalChanged();
  viewer.clearOverlays(); // 別の画像: 古い重ね絵は外す（受け手は onWorkingImageChange で出し直す）
  syncViewer(false);
  renderHistory();
  renderStats();
  if (s.originalSize && !workSession.loading) toast(`大きな画像のため ${s.originalSize.width}×${s.originalSize.height} から ${s.image.width}×${s.image.height} に縮小しました。`, 'info', 5000);
  workingChanged();
  run(true);
}

/** 復元の適用を外して source を読み込んだままの画像へ戻す（同期）。ベクター化の後始末は呼び出し側。 */
function dropRestore(): void {
  restoreToken++;
  if (pristine && source) {
    URL.revokeObjectURL(source.url);
    source.image = pristine.image;
    source.url = pristine.url;
  }
  pristine = null;
  appliedResult = null;
  shell.setBadge('restore', null);
}

function updateFileInfo() {
  if (!source) return;
  $('file-meta').textContent = `${source.via} · ${source.image.width}×${source.image.height}`;
  shell.setFile({ name: source.name, meta: $('file-meta').textContent!, url: source.url });
}

/** レイヤー操作で合成画像が変わった。入力の指紋（sourceSerial）は変えず、元画像だけ差し替えて再ベクター化する。 */
let compositeToken = 0;
async function applyLayerComposite(img: RGBAImage) {
  const token = ++compositeToken;
  const src = source;
  if (!src || !layers.active) return;
  const url = URL.createObjectURL(await encodePng(img));
  if (token !== compositeToken || src !== source) { URL.revokeObjectURL(url); return; }
  const hadRestore = pristine !== null;
  const hadCutout = dropCutout();
  dropRestore();
  if (hadRestore || hadCutout) sourceSerial++; // 色の編集は復元後・切り抜き後の量子化に紐づいていた
  URL.revokeObjectURL(src.url);
  src.image = img;
  src.url = url;
  aiCache.clear();
  restoreUI.originalChanged(); // 復元の結果は古い元画像のもの。捨てて作り直す
  if (hadRestore || hadCutout) toast(`画像が変わったので${hadRestore && hadCutout ? '復元と切り抜き' : hadRestore ? '復元の適用' : '切り抜き'}を外しました`);
  syncViewer(true);
  updateFileInfo();
  renderHistory();
  renderStats();
  workingChanged();
  run(false, 120);
}

// ---- 復元の適用 -----------------------------------------------------------------------------
let restoreToken = 0;
/** 復元パネルの「この結果を使う」（r）／「元画像に戻す」（null）。source の画像を差し替えてベクター化し直す。 */
async function applyRestore(r: RestoreResult | null) {
  const token = ++restoreToken;
  let hadCutout = false;
  const src = source;
  if (!src) return;
  if (r) {
    const url = URL.createObjectURL(await encodePng(r.image));
    if (token !== restoreToken || src !== source) { URL.revokeObjectURL(url); return; } // 途中で画像が変わった
    hadCutout = dropCutout(); // 復元を掛け直すと切り抜きは外れる（source が復元前の画像へ戻る）
    if (pristine) URL.revokeObjectURL(src.url);
    else pristine = { image: src.image, url: src.url };
    src.image = r.image;
    src.url = url;
    appliedResult = r;
  } else {
    if (!pristine) return;
    hadCutout = dropCutout();
    URL.revokeObjectURL(src.url);
    src.image = pristine.image;
    src.url = pristine.url;
    pristine = null;
    appliedResult = null;
  }
  // 走っているベクター化は古い画像のもの。
  jobCounter++;
  clearTimeout(debounce);
  if (busyJob && worker) { worker.terminate(); worker = null; busyJob = 0; }
  endVecJob();
  hideProgress();
  sourceSerial++;
  aiCache.clear();
  if (pal.reset()) toast('画像が変わったので色の編集を取り消しました');
  clearResult();
  updateFileInfo();
  shell.setBadge('restore', pristine ? '●' : null);
  if (hadCutout) toast('画像が変わったので切り抜きを外しました');
  syncViewer(true);
  renderHistory();
  renderStats();
  workingChanged();
  run(true);
}

// ---- ビューア（ワークスペースごとの表示）---------------------------------------------------
bindHelp();
const VIEW_LABELS = {
  vector: ['比較', '元画像', 'ベクター', '輪郭'],
  restore: ['比較', '元画像', '復元後', '差分'],
  layers: ['比較', '加工前', '加工後', ''],
  cutout: ['比較', '元', '結果', ''],
} as const;
// 表示の切替のアイコン（index.html の sprite）。復元ワークスペースではベクター用の絵を使わない。
const VIEW_ICONS = {
  vector: ['i-split', 'i-image', 'i-vector', 'i-outline'],
  restore: ['i-split', 'i-image', 'i-sparkle', 'i-layers'],
  layers: ['i-split', 'i-image', 'i-sparkle', 'i-layers'],
  cutout: ['i-split', 'i-image', 'i-sparkle', 'i-layers'],
} as const;
/** VIEW_LABELS / VIEW_ICONS の並び（並べる = side は別に持つ）。 */
const VIEW_ORDER: readonly ViewMode[] = ['compare', 'original', 'vector', 'outlines'];
function syncViewer(keepView: boolean) {
  if (!source) return;
  const restoreWs = shell.current === 'restore';
  const layersWs = shell.current === 'layers';
  const cutoutWs = shell.current === 'cutout';
  const partsWs = shell.current === 'parts'; // 作業画像だけを出す（比較の切替は出さない。重ね絵は setOverlay）
  const cmpWs = layersWs || cutoutWs || partsWs; // 比較（showCompare）を出せるワークスペース（parts は出さない）
  viewer.clickEnabled = !restoreWs && !cmpWs;
  const kind = restoreWs ? 'restore' : layersWs ? 'layers' : cutoutWs ? 'cutout' : 'vector';
  const cp = cmpWs ? (compares.get(shell.current) ?? null) : null;
  const labels: readonly string[] = cp ? [...cp.labels, ''] : VIEW_LABELS[kind];
  const icons = VIEW_ICONS[kind];
  // 比較のワークスペースは作業前の絵だけ（切替は隠す）。比較が出ているあいだだけ 比較 / 前 / 後（4 つ目は隠す）。
  $('view-mode').parentElement!.hidden = cmpWs && !cp;
  $('view-mode').querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    const i = VIEW_ORDER.indexOf(b.dataset.value as ViewMode);
    if (i < 0) return; // 並べる（side）は文言・アイコン・キー（5）が固定。比較と同じ条件で出る
    b.querySelector('use')?.setAttribute('href', `#${icons[i]}`);
    b.querySelector('span')!.textContent = labels[i];
    b.dataset.tip = `${labels[i]} (${i + 1})`;
    b.hidden = cmpWs && i === 3;
  });
  if (cmpWs) {
    const cur = $('view-mode').querySelector<HTMLButtonElement>('[aria-checked="true"]')?.dataset.value;
    if ((!cp && cur !== 'side') || cur === 'outlines') { setRadio('view-mode', 'compare'); viewer.setMode('compare'); } // 並べる（side）は比較の仲間: 戻さない
    const base = layersWs ? originalBase() : partsWs ? source : (preCutout ?? source);
    viewer.setOriginal(cp ? cp.before : base.url, cp ? cp.w : base.image.width, cp ? cp.h : base.image.height, keepView);
    $('tag-left').textContent = cp ? cp.tagLeft : layersWs ? '加工前' : '元画像';
    $('tag-right').textContent = cp ? cp.tagRight : layersWs ? '加工後' : '結果';
    if (cp) viewer.setVector(cp.after, '', { raster: 1 });
    else viewer.clearVector();
    return;
  }
  const o = restoreWs ? originalBase() : source;
  viewer.setOriginal(o.url, o.image.width, o.image.height, keepView);
  if (restoreWs) {
    $('tag-left').textContent = '元画像';
    $('tag-right').textContent = '復元後';
    if (restorePreview) viewer.setVector(restorePreview.url, restorePreview.heatmapUrl ?? '', { raster: restorePreview.scale, overlay: true });
    else viewer.clearVector();
  } else {
    $('tag-left').textContent = appliedCutout ? appliedCutout.label : pristine ? '復元後' : '元画像';
    $('tag-right').textContent = vectorTag();
    if (result) viewer.setVector(shownUrls()[0], shownUrls()[1]);
    else viewer.clearVector();
  }
}

// ---- 履歴（左欄）--------------------------------------------------------------------------
const NBSP = ' ';
const RESTORE_MODE_JA: Record<string, string> = { illustration: 'イラスト', anime: 'アニメ', general: '写真・一般', pixel: 'ドット絵' };
/** 履歴の 2 行目「何をしたか」。手元に在る値だけを並べる（無い値は作らない）。 */
function originalDetail(): string {
  if (!source) return '';
  const parts = [source.via];
  if (source.originalSize) parts.push(`元 ${source.originalSize.width}×${source.originalSize.height}${NBSP}から縮小`);
  return parts.join(' · ');
}
function restoreDetail(r: RestoreResult): string {
  const p = r.params;
  const parts = [RESTORE_MODE_JA[p.mode] ?? '', `${p.scale}×`];
  if (p.mode !== 'pixel') parts.push(`強さ${NBSP}${Math.round(r.finish.strength * 100)}%`);
  const sec = r.info.seconds;
  if (Number.isFinite(sec) && sec > 0) parts.push(`${sec < 10 ? sec.toFixed(1) : Math.round(sec)}${NBSP}秒`);
  return parts.filter(Boolean).join(' · ');
}
/** 段を PNG にして保存する（段は切り替えない）。 */
async function saveStagePng(stage: string, make: () => Promise<Blob>): Promise<void> {
  if (!source) return;
  const base = source.name.replace(/\.[^.]+$/, '') || 'image';
  try {
    save(await make(), `${base}-${stage}.png`.replace(/[\\/:*?"<>|]/g, '_'));
  } catch (e) {
    toast(`PNG を保存できませんでした: ${e instanceof Error ? e.message : e}`, 'error', 5000);
  }
}
function renderHistory() {
  viewer.refreshHover(); // 履歴が変わった = 前の面の絵が変わった。下の帯の色を読み直す
  const ol = $('history');
  ol.replaceChildren();
  if (!source) return;
  const o = originalBase();
  const row = (name: string, size: string, detail: string, current: boolean, onClick: () => void, png: () => Promise<Blob>) => {
    const li = document.createElement('li');
    li.className = 'h-row';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'h-main';
    if (current) b.setAttribute('aria-current', 'true');
    const line = document.createElement('span');
    line.className = 'h-line';
    const n = document.createElement('span');
    n.className = 'h-name';
    n.textContent = name;
    n.title = name;
    const z = document.createElement('span');
    z.className = 'h-size';
    z.textContent = size;
    line.append(n, z);
    b.append(line);
    if (detail) {
      const d = document.createElement('span');
      d.className = 'h-detail';
      d.textContent = detail;
      b.append(d);
    }
    b.addEventListener('click', onClick);
    const sv = document.createElement('button');
    sv.type = 'button';
    sv.className = 'icon-btn h-save';
    sv.setAttribute('aria-label', `${name}を PNG で保存`);
    sv.title = 'この段を PNG で保存'; // data-tip の吹き出しは左欄の幅を超えてスクロール幅に入るので使わない
    sv.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-download" /></svg>';
    sv.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (sv.getAttribute('aria-busy') === 'true') return;
      sv.setAttribute('aria-busy', 'true');
      try { await saveStagePng(name, png); } finally { sv.removeAttribute('aria-busy'); }
    });
    li.append(b, sv);
    ol.append(li);
  };
  // 元画像 → 復元後（あれば）→ 切り抜き後（あれば）。行を押すとその段へ戻る（復元を外すと切り抜きも外れる）
  row('元画像', `${o.image.width}×${o.image.height}`, originalDetail(), !pristine && !appliedCutout, () => {
    if (pristine) void restoreUI.setApplied(false);
    else if (appliedCutout) void applyCutout(null);
  }, () => encodePng(o.image));
  const inUse = pristine ? appliedResult : null;
  for (const { result: r, applied } of restoreRows(inUse, restorePreview?.result ?? null)) {
    row(restoreLabel(r.params), `${r.image.width}×${r.image.height}`, applied ? restoreDetail(r) : inUse ? '未適用' : '', applied && !appliedCutout, () => {
      if (applied) { if (appliedCutout) void applyCutout(null); return; }
      if (appliedCutout) void applyCutout(null).then(() => { void restoreUI.setApplied(true); });
      else void restoreUI.setApplied(true);
    }, () => encodePng(r.image));
  }
  if (appliedCutout) {
    const img = source.image;
    row(appliedCutout.label, `${img.width}×${img.height}`, appliedCutout.detail ?? '', true, () => {}, () => encodePng(img));
  }
}

/** レイヤーのパネルの「加工前・加工後」を中央に出す（null で合成画像だけへ戻す）。 */
function showLayerPreview(p: { before: RGBAImage; after: RGBAImage } | null): Promise<void> {
  return showCompare('layers', p ? { before: p.before, after: p.after, tagLeft: '加工前', tagRight: '加工後' } : null);
}

function clearResult() {
  dropOptState(); // [P4] 最適化の予約・計算・結果を捨てる
  if (result) for (const u of result.urls) URL.revokeObjectURL(u);
  result = null;
  syncVecopt();
  if (shell.current !== 'restore' && shell.current !== 'layers' && shell.current !== 'cutout' && shell.current !== 'parts' && shell.current !== 'batch' && shell.current !== 'rig' && shell.current !== 'scene') viewer.clearVector(); // 復元ワークスペースでは「復元後」を出しているので触らない（出るときに syncViewer が直す）
  updateLabels();
}

/** 次に選ばれたファイルを、どう開くか。選ばずに閉じたら忘れる。 */
let opening: Opening = {};
const openPicker = (how: Opening = {}) => { opening = how; fileInput.click(); };
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0]; const how = opening;
  opening = {};
  if (f) void loadFile(f, how);
  fileInput.value = '';
});
fileInput.addEventListener('cancel', () => { opening = {}; });
$('btn-sample').addEventListener('click', async () => {
  const my = loadSeq.next();
  const img = makeSample();
  const blob = await encodePng(img);
  if (!loadSeq.isCurrent(my)) return;
  setHeroLoading(null); // 先に始めた読み込みの表示が残っていれば消す
  setSource({ image: img, name: 'sample.png', url: URL.createObjectURL(blob), via: 'PNG' });
});

// Drag & drop anywhere on the page.
const overlay = $('drop-overlay');
let dragDepth = 0;
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
const inBatch = () => shell.current === 'batch'; // 画像が無くても同じ（一覧が自分で受ける）
const inRigArea = (e: Event) => e.target instanceof Element && e.target.closest('#rig-stage, #rig-panel, #scene-stage, #scene-panel') !== null; // 10 アニメ・11 動画の画面の上へのドロップは、その画面が受ける
window.addEventListener('dragenter', (e) => { if (hasFiles(e) && !inBatch() && !inRigArea(e) && !document.querySelector('dialog[open]')) { dragDepth++; $('drop-text').textContent = dropText(shell.current, source !== null); overlay.classList.add('show'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; overlay.classList.remove('show'); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  overlay.classList.remove('show');
  if (inBatch()) return; // 09 一括の一覧が自分で受ける（開いている絵は替えない）
  if (inRigArea(e)) return; // 10 アニメの画面が自分で受ける
  if (document.querySelector('dialog[open]')) return; // 窓が開いている間は、後ろで絵を開かない（窓が受ける物は、窓の側が先に取る）
  const f = e.dataTransfer?.files?.[0];
  if (f) loadFile(f);
});

// Paste from clipboard.
window.addEventListener('paste', (e) => {
  if (inBatch() || shell.current === 'scene') return; // 11 動画は自分で受ける
  if (document.querySelector('dialog[open]')) return; // 窓が開いている間は、後ろの絵を貼った物に替えない
  const item = [...(e.clipboardData?.items ?? [])].find((i) => i.kind === 'file');
  const f = item?.getAsFile();
  if (f) { e.preventDefault(); loadFile(f); }
});

// =============================================================================================
// Processing

let worker: Worker | null = null;
let busyJob = 0;
let jobCounter = 0;
let debounce = 0;

function getWorker(): Worker {
  worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  return worker;
}

/**
 * 復元・切り抜きを見ている間と、レイヤーを見ている間は、ベクター化を走らせない（出るときに 1 回走る）。
 * ただしレイヤーでは、色の履歴の土台（ベクター化の結果）がまだ無いときだけ 1 回走らせる
 * （palette-ui の履歴は結果が出るまで積めず、Ctrl+Z でレイヤーの加工が戻せなくなるため）。
 */
function deferRun(): boolean {
  if (workSession.loading) return true; // [P12] 作品を読み込んでいる間は、終わってから 1 回だけ
  const ws = shell.current;
  return ws === 'import' || ws === 'restore' || ws === 'cutout' || ws === 'parts' || ws === 'batch' || ws === 'rig' || ws === 'scene' || (ws === 'layers' && result !== null);
}

function run(immediate = false, delay = 280) {
  clearTimeout(debounce);
  debounce = 0;
  if (!source) return;
  if (deferRun()) { pendingRun = true; return; } // 復元・切り抜き・レイヤーを見ている間は走らせない（出たときに走る）
  checkPaletteFingerprint();
  if (immediate) void process();
  else debounce = window.setTimeout(() => { debounce = 0; void process(); }, delay);
}

function aiUpscaled(src: Source, f: 2 | 4, onProgress: (p: number) => void): Promise<RGBAImage> {
  let p = aiCache.get(f);
  if (!p) {
    p = aiUpscale(src.image, f, onProgress);
    p.catch(() => aiCache.delete(f));
    aiCache.set(f, p);
  }
  return p;
}

async function process() {
  if (!source) return;
  if (deferRun()) { pendingRun = true; return; }
  pendingRun = false;
  const src = source;
  const id = ++jobCounter;
  vecFailed = false;
  vecJob();
  const opts = { ...settings.opts };
  // A previous job still running is outdated: restart the worker instead of waiting.
  if (busyJob && worker) { worker.terminate(); worker = null; busyJob = 0; }

  let input = src.image;
  const w = src.image.width, h = src.image.height;
  if (settings.method === 'ai') {
    const wanted = opts.upscale || autoUpscale(w, h);
    const f = wanted > 1 ? aiFactorFor(w, h, wanted) : 0;
    if (f) {
      try {
        showProgress(`AI 拡大中 ${f}×…`, 0.02);
        const up = await aiUpscaled(src, f, (p) => { if (id === jobCounter) { showProgress(`AI 拡大中 ${f}×…`, p * 0.5); vecJob(p * 0.5); } });
        if (id !== jobCounter || src !== source) { if (id === jobCounter) endVecJob(); return; }
        input = up;
        noteAi({ step: 'ベクター化の前の拡大', tool: toolName('browser'), model: '', where: BROWSER, scope: 'image', once: true });
      } catch (e) {
        console.error(e);
        if (id !== jobCounter) return;
        toast('このブラウザでは AI 拡大を使えません。標準の拡大に切り替えました。', 'error', 5000);
        settings.method = 'classic';
        setRadio('opt-method', 'classic');
        updateLabels();
        saveSettings();
      }
    } else if (wanted > 1) {
      toast('画像がすでに大きいため、AI 拡大は行いませんでした。');
    }
  }
  if (id !== jobCounter || src !== source) { if (id === jobCounter) endVecJob(); return; }

  checkPaletteFingerprint(); // AI 拡大が使えず方式が変わった場合など
  const sentEdits = pal.edits();
  const aiPart = input !== src.image ? 0.5 : 0;
  const req: VectorizeJob = {
    type: 'vectorize',
    id,
    data: input.data.slice().buffer,
    width: input.width,
    height: input.height,
    srcW: w,
    srcH: h,
    opts: { ...opts, upscale: aiPart ? Math.max(opts.upscale, input.width / w) : opts.upscale, ...(sentEdits ? { paletteEdits: sentEdits } : {}) },
  };
  busyJob = id;
  const wk = getWorker();
  showProgress('ベクター化中…', aiPart || 0.03);
  wk.onmessage = (e: MessageEvent<JobMessage>) => {
    const m = e.data;
    if (m.id !== jobCounter) return;
    if (m.type === 'progress') {
      showProgress(`${stageJa(m.stage)}…`, aiPart + m.fraction * (1 - aiPart));
      vecJob(aiPart + m.fraction * (1 - aiPart));
    } else if (m.type === 'done') {
      busyJob = 0;
      endVecJob();
      hideProgress();
      showResult(m.vector, { data: new Uint8ClampedArray(m.working.data), width: m.working.width, height: m.working.height }, sentEdits);
    } else if (m.type === 'error') {
      busyJob = 0;
      vecFailed = true;
      endVecJob();
      hideProgress();
      toast(`ベクター化に失敗しました: ${m.message}`, 'error', 6000);
    }
  };
  wk.onerror = (e) => {
    busyJob = 0;
    vecFailed = true;
    endVecJob();
    hideProgress();
    toast(`ベクター化に失敗しました: ${e.message || 'ワーカーのエラー'}`, 'error', 6000);
    worker = null;
  };
  wk.postMessage(req, [req.data]);
}

function showResult(vector: VectorImage, working: RGBAImage, sent?: PaletteEdits) {
  dropOptState(); // [P4] ベクター化の結果が差し替わった。古い最適化は捨てて掛け直す
  present(vector, working);
  scheduleOpt(0);
  pal.setResult(vector, sent);
  renderStats();
  updateLabels();
}

/** vector から SVG・輪郭を作って表示する（shapes の色を直接差し替えたときの更新にも使う）。 */
function present(vector: VectorImage, working: RGBAImage) {
  const prevOpt = result?.opt ?? null; // [P4] 色の編集・すき間埋めの変更で作り直すとき、最適化の結果は持ち越す
  if (result) for (const u of result.urls) URL.revokeObjectURL(u);
  const svg = toSVG(vector, { gapFiller: settings.gapFiller });
  const svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const outlineUrl = URL.createObjectURL(new Blob([toOutlineSVG(vector)], { type: 'image/svg+xml' }));
  result = { vector, working, svg, urls: [svgUrl, outlineUrl], opt: prevOpt };
  if (prevOpt && prevOpt.gap !== settings.gapFiller) buildOptViews(prevOpt);
  applyVectorView(); // 復元ワークスペースでは出さない（結果は持っておき、出たときに出す）。最適化後を出すかもここで決まる
  if (prevOpt && optSettings.on && prevOpt.sig !== colorSig(vector)) scheduleOpt(150); // 色の編集で変わった。最適化を掛け直す
}

// =============================================================================================
// Info

const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function renderStats() {
  const el = $('stats');
  if (!source) { el.replaceChildren(); return; }
  const s = source.image;
  const parts: string[] = [];
  if (shell.current === 'layers' && layers.active) {
    const n = (v: number) => v.toLocaleString('en-US');
    parts.push(`<span>レイヤー <b>${n(layers.layerCount)}</b> 枚</span>`);
    if (layers.processedCount > 0) parts.push(`<span>加工 <b>${n(layers.processedCount)}</b> 枚</span>`);
    const c = layers.size ?? s;
    parts.push(`<span><b>${c.width}×${c.height}</b></span>`);
    el.innerHTML = parts.join('<span class="sep" aria-hidden="true"></span>');
    return;
  }
  if (shell.current === 'parts' || shell.current === 'batch' || shell.current === 'rig' || shell.current === 'scene') {
    parts.push(`<span>作業画像 <b>${s.width}×${s.height}</b></span>`);
    el.innerHTML = parts.join('<span class="sep" aria-hidden="true"></span>');
    return;
  }
  if (shell.current === 'cutout') {
    const o = (preCutout ?? source).image;
    parts.push(`<span>作業前 <b>${o.width}×${o.height}</b></span>`);
    if (appliedCutout) parts.push(`<span><b>${escapeHtml(appliedCutout.label)}</b> 適用中</span>`);
    el.innerHTML = parts.join('<span class="sep" aria-hidden="true"></span>');
    return;
  }
  if (shell.current === 'restore') {
    const o = originalBase().image;
    parts.push(`<span>元画像 <b>${o.width}×${o.height}</b></span>`);
    if (restorePreview) parts.push(`<span>復元後 <b>${restorePreview.width}×${restorePreview.height}</b></span>`);
    el.innerHTML = parts.join('<span class="sep" aria-hidden="true"></span>');
    return;
  }
  if (pristine && appliedResult) {
    const p = appliedResult.params;
    parts.push(`<span><b>${p.mode === 'pixel' ? 'ドット絵' : '復元'} ${p.scale}×</b> 適用中</span>`);
  }
  if (appliedCutout) parts.push(`<span><b>${escapeHtml(appliedCutout.label)}</b> 適用中</span>`);
  if (result) {
    const v = result.vector;
    const scale = v.scale % 1 ? v.scale.toFixed(2) : String(v.scale);
    // [P4] 最適化が ON のあいだは、書き出される最適化後の数（図形・ノード・SVG）。ノードは OFF でも ON でも札の「節点」と同じ数え方（countNodes・M も数える）。
    const so = optSettings.on ? result.opt : null;
    parts.push(
      `<span class="opt"><b>${result.working.width}×${result.working.height}</b> でトレース (${scale}×)</span>`,
      `<span><b>${v.palette.length}</b> 色</span>`,
      `<span><b>${(so ? so.report.after.shapes : v.shapes.length).toLocaleString()}</b> 図形</span>`,
      `<span class="opt"><b>${(so ? so.report.after.nodes : countNodes(v)).toLocaleString()}</b> ノード</span>`,
      `<span>SVG <b>${fmtBytes((so ? so.svg : result.svg).length)}</b></span>`,
      `<span class="opt"><b>${(v.stats.ms / 1000).toFixed(2)}</b> s</span>`,
    );
  } else {
    parts.push(`<span><b>${s.width}×${s.height}</b></span>`, '<span>ベクター化中…</span>');
  }
  el.innerHTML = parts.join('<span class="sep opt" aria-hidden="true"></span>');
}

// =============================================================================================
// Export

const FORMAT_HINTS: Record<Format, string> = {
  svg: '拡大縮小に強いベクター形式。Illustrator・Inkscape・Figma・ブラウザで開けます。',
  pdf: 'ベクター PDF。Illustrator・Affinity・各種 PDF ビューアで開けます。',
  eps: '印刷所や古いツール向けの Encapsulated PostScript。',
  dxf: '閉じた輪郭を色ごとに 1 レイヤーで出力。CAD・レーザー・CNC 向け。',
  psd: '上から 線画・色ごと・下塗り・背景 のレイヤーに分けた PSD。',
  png: '',
  jpg: '',
  webp: '',
  upscaled: '',
};
const isRaster = (f: Format) => f === 'png' || f === 'jpg' || f === 'webp';

bindRadio('dl-format', (v) => { settings.format = v as Format; saveSettings(); updateExportUi(); });
$<HTMLSelectElement>('dl-scale').addEventListener('change', (e) => {
  settings.rasterScale = Number((e.target as HTMLSelectElement).value);
  saveSettings();
  updateExportUi();
});

$<HTMLSelectElement>('dl-dpi').addEventListener('change', (e) => setDpiChoice(parseDpiChoice((e.target as HTMLSelectElement).value)));

function updateExportUi() {
  const f = settings.format;
  $('dl-dpi-row').hidden = f !== 'png' && f !== 'upscaled';
  const dpiEl = $<HTMLSelectElement>('dl-dpi');
  dpiEl.options[0].textContent = sourceDpi() ? `元の絵と同じ（${sourceDpi()}）` : '書かない';
  dpiEl.value = dpiChoice() === null ? '' : String(dpiChoice());
  $('dl-size-row').hidden = !(isRaster(f) || f === 'psd');
  $('psd-opts').hidden = f !== 'psd';
  $('btn-download-label').textContent = f === 'upscaled' ? '拡大後の PNG をダウンロード' : `${f.toUpperCase()} をダウンロード`;
  $<HTMLButtonElement>('btn-download').disabled = !result;
  $<HTMLButtonElement>('btn-copy').disabled = !result;
  let hint = FORMAT_HINTS[f];
  if (result && isRaster(f)) {
    const r = rasterSize(result.vector, settings.rasterScale);
    hint = `${r.w}×${r.h} px。ベクターから書き出します。`;
  } else if (result && f === 'psd') {
    const r = rasterSize(result.vector, settings.rasterScale);
    hint = `${hint} ${r.w}×${r.h} px。`;
  } else if (result && f === 'upscaled') {
    hint = `${result.working.width}×${result.working.height} px。トレースに使った拡大後の画像です。`;
  }
  if (optSettings.on && f === 'psd') hint = `${hint} 最適化の対象外です。`; // [P4]
  $('dl-hint').textContent = hint;
}

/** 保存。PNG には sRGB の印と解像度を付ける（delivery-contract.md §1）。 */
function save(blob: Blob, filename: string) { void taggedBlob(blob).then((b) => saveAs(b, filename)); }
function saveAs(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * 書き出し・コピーの前に呼ぶ。保留・予約・計算中のベクター化が終わるまで待つ（待たないと、今の設定・今の絵ではない前の結果が保存される）。
 * 何も控えていなければすぐ返る。戻り: true = 書き出してよい（失敗・時間切れなら前の結果であることを知らせる）・false = 待つ間に別の画像になった。
 */
async function vectorReadyForExport(): Promise<boolean> {
  const src = source;
  if (debounce) run(true);
  if (pendingRun) shell.set('export'); // レイヤーなどを見ている間は保留になっている。書き出しへ移ると走る
  const t0 = Date.now();
  while ((debounce || vecBusy) && Date.now() - t0 < 120_000) await new Promise((r) => setTimeout(r, 40));
  if (source !== src || !result) return false;
  if (vecFailed || vecBusy) toast('今の設定でベクター化できていないため、前の結果を書き出します', 'error', 6000);
  return true;
}

let exporting = false; // 待っている間にもう一度押しても 2 つ保存しない
async function download() {
  if (!result && pendingRun && source && !psdBusy) { shell.set('export'); return; } // 保留中のベクター化は書き出しワークスペースで走る
  if (!result || !source || psdBusy || exporting) return;
  const f = settings.format;
  const base = `${source.name.replace(/\.[^.]+$/, '') || 'image'}-vector`;
  const btn = $<HTMLButtonElement>('btn-download');
  btn.disabled = true;
  exporting = true;
  try {
    if (f !== 'psd' && !(await vectorReadyForExport())) return; // PSD は今の設定で計算し直すので待たない
    if (optSettings.on && f !== 'psd' && f !== 'upscaled' && !(await optReadyForExport())) toast('最適化できなかったので、そのまま書き出しました', 'error', 5000); // [P4] 最適化後ができてから書き出す
    if (!result) return;
    const ex = exportTarget(); // [P4] ON なら最適化後。OFF は今までと同じ
    const v = ex.vector;
    switch (f) {
      case 'svg': save(new Blob([ex.svg], { type: 'image/svg+xml' }), `${base}.svg`); break;
      case 'pdf': save(new Blob([(await toPDF(v, ex.eo)) as BlobPart], { type: 'application/pdf' }), `${base}.pdf`); break;
      case 'eps': save(new Blob([toEPS(v, ex.eo)], { type: 'application/postscript' }), `${base}.eps`); break;
      case 'dxf': save(new Blob([toDXF(v, ex.eo.precision === undefined ? undefined : { precision: ex.eo.precision })], { type: 'application/dxf' }), `${base}.dxf`); break;
      case 'psd': await downloadPsd(); break;
      case 'png': case 'jpg': case 'webp': {
        const type = f === 'jpg' ? 'image/jpeg' : (`image/${f}` as 'image/png' | 'image/webp');
        save(await toRaster(v, settings.rasterScale, type, settings.gapFiller), `${base}.${f}`);
        break;
      }
      case 'upscaled': save(await encodePng(result.working), `${base.replace(/-vector$/, '')}-upscaled.png`); break;
    }
  } catch (e) {
    toast(`書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 'error');
  } finally {
    exporting = false;
    btn.disabled = !result;
  }
}

$('btn-download').addEventListener('click', () => void download());
$('btn-copy').addEventListener('click', async () => {
  if (!result) return;
  try {
    if (!(await vectorReadyForExport())) return;
    if (optSettings.on && !(await optReadyForExport())) toast('最適化できなかったので、そのまま書き出しました', 'error', 5000); // [P4]
    await navigator.clipboard.writeText(exportTarget().svg);
    toast('SVG コードをクリップボードにコピーしました');
  } catch {
    toast('ここではクリップボードを使えません', 'error');
  }
});

// =============================================================================================
// PSD (worker jobs)

type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;
type DoneOf<D extends JobMessage['type']> = Extract<JobMessage, { type: D }>;

/** PSD 用の仕事は専用のワーカーで走らせる（プレビュー用のワーカーを止めない）。cancel() でワーカーごと捨てる。 */
function auxJob<D extends 'psd-export-done' | 'psd-upscale-done'>(
  req: NoId<PsdExportJob | PsdUpscaleJob>,
  transfer: Transferable[],
  done: D,
  onProgress: (stage: string, fraction: number) => void,
): { promise: Promise<DoneOf<D>>; cancel: () => void } {
  const wk = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let reject!: (e: Error) => void;
  const promise = new Promise<DoneOf<D>>((res, rej) => {
    reject = rej;
    wk.onmessage = (e: MessageEvent<JobMessage>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.stage, m.fraction);
      else if (m.type === 'error') { wk.terminate(); rej(new Error(m.message)); }
      else if (m.type === done) { wk.terminate(); res(m as DoneOf<D>); }
    };
    wk.onerror = (e) => { wk.terminate(); rej(new Error(e.message || 'ワーカーのエラー')); };
  });
  wk.postMessage({ ...req, id: 1 }, transfer);
  return { promise, cancel: () => { wk.terminate(); reject(new Error('cancelled')); } };
}

const hex6 = (c: { r: number; g: number; b: number }) => '#' + [c.r, c.g, c.b].map((x) => x.toString(16).padStart(2, '0')).join('');
const PSD_MIME = 'image/vnd.adobe.photoshop';

/** 今の設定でベクター化し直し、レイヤー付き PSD として保存する。 */
async function downloadPsd() {
  if (!source || psdBusy) return;
  const src = source;
  const ps = settings.psd;
  const base = src.name.replace(/\.[^.]+$/, '') || 'image';
  const btn = $<HTMLButtonElement>('btn-download');
  psdBusy = true;
  btn.disabled = true;
  showProgress('PSD を作成中…', 0.03);
  shell.setJob('export', { text: 'PSD 書き出し' });
  try {
    const job = auxJob(
      {
        type: 'psd-export',
        data: src.image.data.slice().buffer,
        width: src.image.width,
        height: src.image.height,
        srcW: src.image.width,
        srcH: src.image.height,
        opts: { ...settings.opts, ...(pal.edits() ? { paletteEdits: pal.edits() } : {}) },
        lineArt: { maxLightness: ps.lightnessAuto ? 'auto' : ps.lightness, maxWidth: ps.widthAuto ? 'auto' : ps.width },
        scale: settings.rasterScale,
        background: ps.background,
      },
      [],
      'psd-export-done',
      (stage, f) => { showProgress(`${stageJa(stage)}…`, f); shell.setJob('export', { text: 'PSD 書き出し', ratio: f }); },
    );
    const m = await job.promise;
    save(new Blob([m.bytes], { type: PSD_MIME }), `${base}-layers.psd`);
    const parts = [`レイヤー ${m.layers.length} 枚`];
    if (m.lineArt) {
      const auto = ps.lightnessAuto ? '（自動）' : '';
      const autoW = ps.widthAuto ? '（自動）' : '';
      parts.push(`線画 L ${m.lineArt.maxLightness.toFixed(2)}${auto}`, `幅 ${+m.lineArt.maxWidth.toFixed(1)} px${autoW}`);
    }
    if (m.baseColor) parts.push(`下塗り ${hex6(m.baseColor)}`);
    toast(parts.join('・'), 'info', 7000);
  } catch (e) {
    toast(`PSD の書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
  } finally {
    psdBusy = false;
    shell.setJob('export', null);
    hideProgress();
    updateExportUi();
  }
}

// ---- PSD を高解像度化 ---------------------------------------------------------------------------

const psdDialog = $<HTMLDialogElement>('psd-dialog');
const psdInput = $<HTMLInputElement>('psd-input');
const psdStep = (s: 'setup' | 'busy' | 'result') => {
  for (const k of ['setup', 'busy', 'result'] as const) $(`psd-step-${k}`).hidden = k !== s;
  $('psd-run').hidden = s !== 'setup';
  $('psd-save').hidden = s !== 'result';
  $('psd-close').textContent = s === 'busy' ? '中止' : '閉じる';
};
let psdFile: { name: string; bytes: ArrayBuffer } | null = null;
let psdScale = 2;
let psdOut: { blob: Blob; name: string } | null = null;
let psdJob: { cancel: () => void } | null = null;

const METHOD_JA = { vector: 'ベクター化', smooth: 'なめらか拡大', ai: 'AI', skipped: '対象外' } as const;

/** 高解像度化の対象: 開いている PSD（編集後）か、別に選んだファイルか。 */
let psdTarget: 'doc' | 'file' = 'file';
let psdFileLabel = '';
/** 開いている PSD を高解像度化するとき、ぼかしのあるレイヤーを AI で拡大するか。 */
let psdEnlarge: 'smooth' | 'ai' = 'smooth';
let psdAiOk = false;
function psdBlurUi() {
  $('psd-blur-row').hidden = !(psdTarget === 'doc' && layers.active);
  const ai = $('psd-up-enlarge').querySelector<HTMLButtonElement>('[data-value="ai"]')!;
  ai.disabled = !psdAiOk;
  if (psdAiOk) delete ai.dataset.tip; else ai.dataset.tip = 'AI サーバが必要です';
  if (!psdAiOk && psdEnlarge === 'ai') psdEnlarge = 'smooth';
  setRadio('psd-up-enlarge', psdEnlarge);
}
bindRadio('psd-up-enlarge', (v) => { psdEnlarge = v === 'ai' ? 'ai' : 'smooth'; });
function psdCheckAi() {
  void aiHealth().then((h) => Object.values(h.modes).some((m) => m.available), () => false).then((ok) => { psdAiOk = ok; psdBlurUi(); });
}
function psdTargetUi() {
  $('psd-src-row').hidden = !layers.active;
  psdBlurUi();
  setRadio('psd-up-src', psdTarget);
  $('psd-file').textContent = psdTarget === 'doc' ? `${layers.baseName}.psd（開いている PSD・編集後）` : psdFileLabel;
}
bindRadio('psd-up-src', (v) => {
  if (v === 'file') {
    setRadio('psd-up-src', psdTarget); // 選び終わるまでは今のまま
    psdInput.click();
  } else {
    psdTarget = 'doc';
    psdTargetUi();
  }
});

$('btn-psd-upscale').addEventListener('click', () => {
  if (!layers.active) { psdInput.click(); return; }
  psdTarget = 'doc';
  psdFile = null;
  psdOut = null;
  psdEnlarge = 'smooth';
  psdTargetUi();
  psdStep('setup');
  if (!psdDialog.open) psdDialog.showModal();
  psdCheckAi();
});
psdInput.addEventListener('change', async () => {
  const f = psdInput.files?.[0];
  psdInput.value = '';
  if (!f) return;
  try {
    const bytes = await f.arrayBuffer();
    const head = new DataView(bytes);
    if (bytes.byteLength < 26 || head.getUint32(0) !== 0x38425053) throw new Error('PSD ファイルではありません。');
    if (head.getUint16(4) !== 1) throw new Error('PSB（大きなドキュメント）形式には対応していません。');
    psdFile = { name: f.name, bytes };
    psdOut = null;
    psdTarget = 'file';
    psdFileLabel = `${f.name}（${fmtBytes(f.size)}）`;
    psdTargetUi();
    psdStep('setup');
    if (!psdDialog.open) psdDialog.showModal();
  } catch (e) {
    toast(`PSD を読み込めませんでした: ${e instanceof Error ? e.message : e}`, 'error', 6000);
  }
});
bindRadio('psd-up-scale', (v) => { psdScale = Number(v); });

$('psd-run').addEventListener('click', async () => {
  const useDoc = psdTarget === 'doc' && layers.active;
  if (!useDoc && !psdFile) return;
  const file = psdFile;
  const scale = psdScale;
  psdStep('busy');
  let job: { cancel: () => void };
  let promise: Promise<{ bytes: ArrayBuffer | Uint8Array; report: Parameters<typeof showPsdResult>[0]; warnings: string[]; scale: number }>;
  let outBase: string;
  if (useDoc) {
    // 開いている PSD（編集後）。doc worker が持つ状態をそのまま拡大する。中止は結果を捨てるだけ（worker は止めない）。
    $('psd-busy-text').textContent = '編集後の PSD を高解像度化中…';
    outBase = layers.baseName || 'image';
    const ctl = new AbortController();
    job = { cancel: () => ctl.abort() };
    promise = layers.upscale(scale, {
      enlarge: psdEnlarge,
      signal: ctl.signal,
      onProgress: (done, total, name) => { if (psdJob === job) $('psd-busy-text').textContent = `${done.toLocaleString('en-US')} / ${total.toLocaleString('en-US')}　${name}`; },
    });
  } else {
    $('psd-busy-text').textContent = 'PSD を読み込み中…';
    outBase = file!.name.replace(/\.psd$/i, '') || 'image';
    const aux = auxJob(
      { type: 'psd-upscale', data: file!.bytes.slice(0), scale },
      [],
      'psd-upscale-done',
      (stage) => ($('psd-busy-text').textContent = `${stageJa(stage)}中…`),
    );
    job = aux;
    promise = aux.promise;
  }
  psdJob = job;
  try {
    const m = await promise;
    if (psdJob !== job) return;
    psdJob = null;
    psdOut = { blob: new Blob([m.bytes as BlobPart], { type: PSD_MIME }), name: `${outBase}-x${scale}.psd` };
    showPsdResult(m.report, m.warnings, m.scale, scale);
  } catch (e) {
    if (psdJob !== job) return; // 中止・閉じた
    psdJob = null;
    psdDialog.close();
    toast(`PSD の高解像度化に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
  }
});

function showPsdResult(report: { name: string; method: keyof typeof METHOD_JA; note?: string }[], warnings: string[], actual: number, wanted: number) {
  const count = (m: keyof typeof METHOD_JA) => report.filter((r) => r.method === m).length;
  const scaleText = Math.abs(actual - wanted) > 1e-6 ? `${+actual.toFixed(3)}×（${wanted}× から調整）` : `${wanted}×`;
  $('psd-summary').textContent =
    `${scaleText} に拡大しました。レイヤー ${report.length} 枚（ベクター化 ${count('vector')}・なめらか拡大 ${count('smooth')}${count('ai') ? `・AI ${count('ai')}` : ''}・対象外 ${count('skipped')}）`;
  $('psd-report').replaceChildren(
    ...report.map((r) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'lname';
      name.textContent = r.name || '(名前なし)';
      name.title = r.name;
      li.append(name);
      if (r.note) {
        const note = document.createElement('span');
        note.className = 'lnote';
        note.textContent = r.note;
        li.append(note);
      }
      const tag = document.createElement('span');
      tag.className = `method ${r.method}`;
      tag.textContent = METHOD_JA[r.method];
      li.append(tag);
      return li;
    }),
  );
  $('psd-warnings').replaceChildren(
    ...warnings.map((w) => {
      const li = document.createElement('li');
      li.textContent = w;
      return li;
    }),
  );
  $('psd-warn-wrap').hidden = warnings.length === 0;
  psdStep('result');
}

$('psd-save').addEventListener('click', () => { if (psdOut) save(psdOut.blob, psdOut.name); });
$('psd-close').addEventListener('click', () => psdDialog.close());
psdDialog.addEventListener('close', () => {
  psdJob?.cancel();
  psdJob = null;
  psdFile = null;
  psdOut = null;
});

// =============================================================================================
// Keyboard shortcuts

/** 10 アニメ・11 動画（表示部の代わりに自分の画面を出している）。 */
const otherStage = () => $('app').dataset.ws === 'rig' || $('app').dataset.ws === 'scene';
window.addEventListener('keydown', (e) => {
  if (psdDialog.open) return;
  const t = e.target as HTMLElement;
  const typing = t.closest('input, select, textarea, [contenteditable]') !== null;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key.toLowerCase() === 'o' || e.key.toLowerCase() === 's')) {
    e.preventDefault(); // ブラウザの既定（保存・開くダイアログ）は常に止める
    if (e.repeat || document.querySelector('dialog[open]') || otherStage()) return; // 10 アニメ・11 動画は自分で受ける（.amchar・.amscene の保存・開く）。ダイアログ（ショートカットの一覧・PSD など）が開いている間は保存も開くも走らせない
    if (e.key.toLowerCase() === 'o') openPicker(); else void workSession.save();
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') { // 書き出し（右上のボタンと同じ。色・ベクターでは、書き出しの設定のまますぐ保存する）
    e.preventDefault();
    if (!e.repeat && !document.querySelector('dialog[open]')) exportHere(true);
    return;
  }
  if (typing || mod || e.altKey || !source || document.querySelector('dialog[open]')) return; // 入力中・dialog が開いている間は 1 文字のキーを効かせない
  if (($('app').dataset.ws === 'batch' || otherStage()) && /^[0-5+=\-_pP]$/.test(e.key)) return; // 一括は画面が別（表示部は隠れている）。見えていない表示部のモード・拡大率を動かさない
  const modes: ViewMode[] = ['compare', 'original', 'vector', 'outlines', 'side']; // キー 1〜4 と 5（並べる）
  if ((shell.current === 'layers' || shell.current === 'cutout' || shell.current === 'parts') && e.key >= '1' && e.key <= '5' && (!compares.has(shell.current) || e.key === '4')) return; // 比較の確認中だけ切り替える
  if ((e.key === 'p' || e.key === 'P') && !e.shiftKey) {
    if ($('app').dataset.ws === 'batch' || otherStage()) return; // 一括・アニメは画面が別（表示部は隠れている）
    $('pixel-mode').click();
  } else if (e.key >= '1' && e.key <= '5') {
    const m = modes[Number(e.key) - 1];
    setRadio('view-mode', m);
    viewer.setMode(m);
  } else if (e.key === '0') viewer.fit();
  else if (e.key === '+' || e.key === '=') viewer.zoomBy(1.25);
  else if (e.key === '-' || e.key === '_') viewer.zoomBy(0.8);
  else return;
  e.preventDefault();
});

// ==== [P13] 入口 ====
// 最初の画面（目的の札・いま開いている物）・画面の下の「次にすること」・右上の「書き出し」。
// 札と帯の見た目は src/shell/home.ts と next-step.ts、何を出すかは next-plan.ts。ここは押した後の動き。

/** 復元・切り抜きの結果を出したまま次へ進むときは、その結果を使う。 */
async function useShownResult(): Promise<void> {
  if (shell.current === 'restore' && restoreUI.ready()) { restoreUI.setApplied(true); await restoreApplying; }
  if (shell.current === 'cutout' && cutoutPanel.ready()) await cutoutPanel.use();
}
/** .amchar・PSD をアニメで開く。 */
function openInRig(file: File): void { setHeroLoading(null); hideProgress(); sendPsdToRig(file); }
/** 今の絵のキャラを動かす。レイヤーか、分けたパーツがあればアニメへ。無ければパーツ分けから。 */
function moveCharacter(): void {
  if (layers.active) void layersPanel.sendToRig();
  else if (partsPanel?.hasParts()) sendToRig();
  else splitParts();
}
/** パーツ分けへ。まだ 1 つも無ければ、自動で分ける窓を開く（始めるのは押してから。AI が無ければ、入れ方と自分で分ける道を出す）。 */
function splitParts(): void {
  shell.set('parts');
  void loadParts().then((p) => { if (p && shell.current === 'parts') return p.openAutosplit(true); });
}

const nextBar = createNextBar($('next'));
const NEXT_RUN: Record<NextId, () => void> = {
  cutout: () => shell.set('cutout'),
  color: () => shell.set('color'),
  vector: () => shell.set('vector'),
  relief: () => openRelief(),
  flat: () => openFlat(),
  parts: () => splitParts(),
  layers: () => partsPanel?.openLayers(),
  rig: () => moveCharacter(),
  face: () => { rigPanel?.openFace(); },
  scene: () => { shell.set('scene'); void loadScene().then((p) => { if (shell.current === 'scene') p?.takeFromRig(); }); },
  batch: () => void rigPanel?.sendToBatch(),
  export: () => exportHere(),
};
const nextAction = (id: NextId): NextAction => ({ label: NEXT_LABEL[id], run: () => { void useShownResult().then(() => NEXT_RUN[id]()); } });
/** 「次にすること」を出し直す（続けて何度呼ばれても 1 回）。 */
function syncNext(): void {
  if (nextQueued) return;
  nextQueued = true;
  queueMicrotask(() => {
    nextQueued = false;
    const p = nextPlan(shell.current, {
      restore: restoreUI.ready(), cutout: cutoutPanel.ready(), parts: partsPanel?.hasParts() ?? false, psd: layers.active, character: rigPanel?.moving() ?? false,
    });
    nextBar.show(p && { done: p.done, main: nextAction(p.main), others: p.others.map(nextAction) });
  });
}
shell.onChange(syncNext);
layers.subscribe(syncNext);
onWorkingImageChange(syncNext);

/** 右上の「書き出し」: 今の画面の物を出す。quick = Ctrl+E（色・ベクターでは、設定の画面を挟まずに保存する）。 */
function exportHere(quick = false): void {
  const more = { label: 'ほかの形式で…', run: () => { void useShownResult().then(() => shell.set('export')); } };
  switch (shell.current) {
    case 'restore': case 'cutout':
      if (shell.current === 'restore' ? restoreUI.saveNow() : cutoutPanel.savePng()) toast('PNG を保存しました', 'info', 6000, more);
      else if (quick) shell.set('export');
      else toast(shell.current === 'restore' ? 'まだ復元していません' : 'まだ切り抜いていません', 'info', 6000, { label: '今の絵を書き出す', run: () => shell.set('export') });
      return;
    case 'color': case 'vector': if (quick) void download(); else shell.set('export'); return;
    case 'export': void download(); return;
    case 'layers': if (layers.active) void layersPanel.savePsd(); else shell.set('export'); return;
    case 'parts': if (partsPanel?.hasParts()) partsPanel.openExport(); else toast('まだパーツがありません', 'info', 6000, { label: '今の絵を書き出す', run: () => shell.set('export') }); return;
    case 'rig': if (!rigPanel?.openExport()) toast('書き出すキャラクターがいません'); return;
    case 'scene': scenePanel?.openExport(); return;
    case 'batch': if (!batchPanel?.exportNow()) toast('結果がまだありません。「実行」すると、ここから ZIP で保存できます'); return;
    default: return;
  }
}
shell.onExport(() => exportHere());
shell.onNeedImage((id) => openPicker({ to: id }));

/** 絵の作業で、最後に見ていた画面（最初の画面から「戻る」先）。 */
let lastImageWs: WorkspaceId = 'restore';
shell.onChange((id) => { if (id !== 'import' && id !== 'rig' && id !== 'scene' && id !== 'batch') lastImageWs = id; });
const home = createHome({
  onGoal(goal) {
    if (goal === 'scene' || goal === 'batch') { shell.set(goal); return; }
    if (goal === 'open') { openPicker(); return; }
    if (goal === 'rig') { if (source) moveCharacter(); else openPicker({ to: 'parts', rig: true }); return; }
    if (source) shell.set(goal); else openPicker({ to: goal });
  },
});
$('btn-hero-light').addEventListener('click', () => {
  if (source) openRelief(); else openPicker({ to: 'restore', then: () => openRelief() });
});
$('btn-hero-flat').addEventListener('click', () => {
  if (source) openFlat(); else openPicker({ to: 'cutout', then: () => openFlat() });
});
$('btn-hero-scene-light').addEventListener('click', () => {
  shell.set('scene');
  void loadScene().then((p) => p?.openLight());
});
async function showHome(): Promise<void> {
  const items: HomeItem[] = [];
  if (source) {
    items.push({
      name: source.name, meta: `開いている絵・${workStage({ parts: partsPanel?.hasParts() ? ({} as Work['parts']) : null, cutout: appliedCutout, restore: pristine ? appliedResult : null })}`,
      thumb: smallPicture(source.image), open: () => shell.set(lastImageWs),
    });
  }
  const c = rigPanel?.getCurrent();
  if (c) { const look = await rigPanel!.look().catch(() => ({}) as { stage?: string; thumb?: string }); items.push({ name: c.character.name, meta: `アニメ・${look.stage ?? '途中'}`, thumb: look.thumb, open: () => shell.set('rig') }); }
  const s = scenePanel?.current();
  if (s) items.push({ name: s.name, meta: '動画', thumb: s.thumb, open: () => shell.set('scene') });
  if (shell.current === 'import') home.show(items, source !== null);
}
shell.onChange((id) => { if (id === 'import') void showHome(); });
onWorkingImageChange(() => { if (shell.current === 'import') void showHome(); });
// 「キャラを動かす」の自動のパーツ分けが使えないときは、札の下に理由と入れ方への入口を出す
let splitAsked = 0;
async function syncSplitNote(): Promise<void> {
  const my = ++splitAsked;
  const [{ autosplitHealth }, { aiBaseUrl }] = await Promise.all([import('./see-through/client.ts'), import('./restore/client.ts')]);
  const h = await autosplitHealth(aiBaseUrl());
  if (my !== splitAsked) return;
  $('home-split').hidden = h.available;
  $('home-split-text').textContent = h.reason === 'unreachable' || h.reason === 'old_server'
    ? '「キャラを動かす」の自動パーツ分けは、AI サーバが動いていると使えます。'
    : '「キャラを動かす」の自動パーツ分けは、一度だけ準備が要ります。';
}
$('btn-split-setup').addEventListener('click', () => { void loadParts().then((p) => p?.openAutosplit()); });
shell.onChange((id) => { if (id === 'import') void syncSplitNote(); });
void syncSplitNote();
// ==== [P13] 入口 ここまで ====

// =============================================================================================

setRadio('theme', savedTheme);
setRadio('view-mode', 'compare');
syncControls();
viewer.clickEnabled = shell.current !== 'restore' && shell.current !== 'cutout';

// 通しの試験用（URL に ?e2e=1 が付いているときだけ。付いていなければ何も出さない）。切り抜きの段・比較・道具の口を試験から動かす。
if (new URLSearchParams(location.search).get('e2e') === '1') {
  (window as unknown as { __am: unknown }).__am = { applyCutout, showCompare, getStageInput, viewer, stageApi, shell, toast, work: workSession, client: projectClient(), get rig() { return rigPanel; }, get scene() { return scenePanel; }, get parts() { return partsPanel; } };
}
