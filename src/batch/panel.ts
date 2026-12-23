// 09 一括（#batch-panel の手順と、#batch-stage の画像の一覧）。仕様は docs/assetmaker/p67-ui-spec.md の §2。
// 編集中の絵・その設定・結果には一切触れない。実際の処理は executors.ts（専用の worker）。
import { aiBaseUrl, health as aiHealth } from '../restore/client.ts';
import { createPaletteLibrary } from '../color/library.ts';
import { QUANTIZER_IDS, QUANTIZER_META } from '../color/types.ts';
import type { QuantizerId } from '../core/types.ts';
import { makeHelp } from '../help.ts';
import { OPTIMIZE_PRESETS } from '../vecopt/types.ts';
import type { OptimizePresetId } from '../vecopt/types.ts';
import type { Shell } from '../shell/workspaces.ts';
import './batch.css';
import { createExecutors } from './executors.ts';
import { canWriteFolder, createFolderSink, filesFromDataTransfer, filesFromList, pickReadFolder, pickWriteFolder, type PickedList } from './fs.ts';
import type { DirHandleLike } from './fs.ts';
import { formatBytes, summaryText } from './files.ts';
import { createWorkflowLibrary } from './library.ts';
import { formatLogLine, logToText } from './log.ts';
import { forgetOutputs, runBatch, shouldRun } from './runner.ts';
import { createZipSink } from './sink.ts';
import { BATCH_MAX_ITEMS, BATCH_ZIP_MAX_BYTES, RASTER_STEP_KINDS, STEP_META, WorkflowParseError, WORKFLOWS_MAX } from './types.ts';
import type { BatchItem, BatchOutputs, BatchSink, BatchStep, BatchSummary, CurrentSettings, ItemState, LogLine, RasterStepKind, StepKind, Workflow } from './types.ts';
import {
  addItems, addToastText, hasUnsavedZip, nb, BUILTIN_PREFIX, defaultPrefs, deriveSummary, etaText, exampleOutName, fileNameOf, finishedCount, finishToastText, fixFor, listHeadText,
  LINE_SOURCE_NAME, OPEN_LABEL, openTargets, openTitle, optimizePresetOf, OPTIMIZE_NAME, parsePrefs, PREFS_KEY, progressLine, rowView, runButtonText, runDisabledReason, sanitizeSuffixInput,
  serializePrefs, STEP_LABEL, stepSub, tabBadgeText, workflowSig, zipFileName,
} from './ui-model.ts';
import type { DestKind, LiveStep, OpenTarget } from './ui-model.ts';
import { BUILTIN_WORKFLOWS, denoiseAllowed, describeWorkflow, moveStep, normalizeWorkflow, parseWorkflow, needsAi, serializeWorkflow, validateWorkflow, workflowFromSettings, outputSig } from './workflow.ts';

export interface BatchHost {
  /** #batch-panel（右の手順）。 */
  root: HTMLElement;
  /** #batch-stage（中央の画像の一覧）。表示・非表示は枠（shell）が受け持つ。 */
  stage: HTMLElement;
  shell: Shell;
  getCurrentSettings(): CurrentSettings;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 画像を開いているか（開いていれば、替える前に確かめる）。 */
  hasImage(): boolean;
  /** 結果を開く。PNG = 作業画像（01 で開いたのと同じ）・PSD = 06 レイヤー。開けなかったら Error。 */
  openImage(bytes: Uint8Array, name: string): Promise<void>;
  openPsd(bytes: Uint8Array, name: string): Promise<void>;
  /** 「AI を使った記録」の窓を出す（納品の検品から）。 */
  openAiNote?(): void;
  /** 走り終わった（中止・失敗も）。 */
  onIdle?(): void;
}

export interface BatchPanel {
  /** 09 一括を見始めた・離れた。見始めたとき AI サーバへの接続を確かめ直す。 */
  setActive(on: boolean): void;
  isRunning(): boolean;
  /** 「ZIP で保存」と同じ。まだ出ていなければ false。 */
  exportNow(): boolean;
}

const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const clone = <T>(v: T): T => structuredClone(v);
const LOG_KEEP = 5000;
const LOG_SHOW = 200;
const AI_RECHECK_MS = 4000;

const RESTORE_MODES: { id: string; name: string; sub: string }[] = [
  { id: 'illustration', name: 'イラスト', sub: '塗りと線を保つ' },
  { id: 'anime', name: 'アニメ', sub: 'セル塗りをくっきり' },
  { id: 'general', name: '写真・一般', sub: '質感を残す' },
  { id: 'pixel', name: 'ドット絵', sub: 'AI なし・整数倍' },
];
const DENOISES: { id: string; name: string }[] = [
  { id: 'conservative', name: '控えめ' }, { id: 'none', name: 'なし' }, { id: 'denoise1', name: '弱' }, { id: 'denoise2', name: '中' }, { id: 'denoise3', name: '強' },
];
const REDUCE_COUNTS = [4, 8, 16, 32, 64, 128, 256];
const VEC_COLORS = [0, 4, 8, 12, 16, 24, 32, 48, 64, 128, 256];

// ---- 部品（設定の欄） -----------------------------------------------------------------------

interface Ctl {
  el: HTMLElement;
  sync(s: BatchStep): void;
}

let uid = 0;
const nextUid = (p: string): string => `${p}${++uid}`;

export function field(label: string, body: HTMLElement, help?: string): HTMLElement {
  const f = document.createElement('div');
  f.className = 'field';
  const l = document.createElement('div');
  l.className = 'label';
  const t = document.createElement('span');
  t.className = 'label-text';
  t.textContent = label;
  if (help) t.append(makeHelp(help, `${label}の説明`, nextUid('bt-h')));
  l.append(t);
  f.append(l, body);
  return f;
}

export function segment(label: string, opts: { v: string; t: string }[], pick: (v: string) => void): { el: HTMLElement; set(v: string | null, off?: boolean): void } {
  const seg = document.createElement('div');
  seg.className = 'seg';
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', label);
  const btns = opts.map((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.bv = o.v;
    b.textContent = o.t;
    b.addEventListener('click', () => pick(o.v));
    return b;
  });
  seg.append(...btns);
  return {
    el: seg,
    set(v, off = false) {
      for (const b of btns) { b.setAttribute('aria-checked', String(b.dataset.bv === v)); b.disabled = off; }
    },
  };
}

function slider(label: string, min: number, max: number, step: number, fmt: (v: number) => string, input: (v: number) => void): { el: HTMLElement; set(v: number): void } {
  const id = nextUid('bt-r');
  const f = document.createElement('div');
  f.className = 'field';
  const l = document.createElement('label');
  l.className = 'label';
  l.htmlFor = id;
  const name = document.createElement('span');
  name.textContent = label;
  const out = document.createElement('output');
  l.append(name, out);
  const r = document.createElement('input');
  r.type = 'range';
  r.id = id;
  r.min = String(min); r.max = String(max); r.step = String(step);
  const paint = (v: number) => {
    out.textContent = fmt(v);
    r.style.setProperty('--fill', `${((v - min) / (max - min)) * 100}%`);
  };
  r.addEventListener('input', () => { const v = Number(r.value); paint(v); input(v); });
  f.append(l, r);
  return { el: f, set(v) { r.value = String(v); paint(v); } };
}

export function toggle(text: string, change: (on: boolean) => void): { el: HTMLElement; set(on: boolean): void } {
  const l = document.createElement('label');
  l.className = 'switch';
  const t = document.createElement('span');
  t.className = 'switch-text';
  t.textContent = text;
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.setAttribute('role', 'switch');
  const tr = document.createElement('span');
  tr.className = 'track';
  tr.setAttribute('aria-hidden', 'true');
  l.append(t, i, tr);
  i.addEventListener('change', () => change(i.checked));
  return { el: l, set(on) { i.checked = on; } };
}

/** 確かめる（「はい」なら true）。 */
export function confirmDialog(message: string, okText: string, cancelText: string): Promise<boolean> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'dialog bt-confirm';
    d.setAttribute('aria-labelledby', 'bt-confirm-t');
    d.innerHTML = `<div class="dialog-head"><h2 id="bt-confirm-t">確認</h2></div><div class="dialog-body"><p></p></div><div class="dialog-foot"><button type="button" class="btn btn-ghost" data-v="no"></button><button type="button" class="btn btn-primary" data-v="yes"></button></div>`;
    d.querySelector('p')!.textContent = message;
    d.querySelector('[data-v="no"]')!.textContent = cancelText;
    d.querySelector('[data-v="yes"]')!.textContent = okText;
    let result = false;
    d.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-v]'); if (b) { result = b.dataset.v === 'yes'; d.close(); } });
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    d.showModal();
    d.querySelector<HTMLElement>('[data-v="no"]')?.focus();
  });
}

// ---- 本体 -----------------------------------------------------------------------------------

export function createBatchPanel(host: BatchHost): BatchPanel {
  const { root, stage } = host;
  const lib = createWorkflowLibrary(localStorage);
  const paletteLib = createPaletteLibrary(localStorage);

  // ---- 状態
  let prefs = (() => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(PREFS_KEY); } catch { /* ignore */ }
    const p = raw ? parsePrefs(raw) : defaultPrefs();
    return p;
  })();
  let wf: Workflow = prefs.workflow;
  let dest: DestKind = prefs.dest === 'folder' && !canWriteFolder() ? 'zip' : prefs.dest;
  let presetId: string | null = prefs.presetId;
  let folder: DirHandleLike | null = null;
  let items: BatchItem[] = [];
  const states = new Map<string, ItemState>();
  const live = new Map<string, LiveStep>();
  let logs: LogLine[] = [];
  let sink: (BatchSink & { finish?(): Uint8Array; readonly count?: number; readonly folderName?: string }) | null = null;
  let sinkDest: DestKind | null = null;
  /** todo・finished = この回に走らせる行の数と、そのうち終わった数（残り時間に使う）。 */
  let running: { ac: AbortController; startedAt: number; total: number; todo: number; finished: number; cancelling: boolean; index: number } | null = null;
  let runMs = 0;
  let ranAny = false;
  let aiKnown = false;
  let aiOk = false;
  let aiCheckedAt = 0;
  let itemSeq = 0;
  let active = false;
  let starting = false;
  let zipSaved = false;
  /** 前の回に走らせた手順（outputSig）。 */
  let ranSig = '';
  /** 保存先を変えて待ちに戻したときの一文（下の帯の要約に出す。次の操作まで）。 */
  let destNote = '';

  const persist = () => {
    prefs = { workflow: wf, dest, presetId };
    try { localStorage.setItem(PREFS_KEY, serializePrefs(prefs)); } catch { /* ignore */ }
  };

  const toast = (m: string, kind: 'info' | 'error' = 'info', ms?: number) => host.toast(nb(m), kind, ms);

  // ---- 土台 -----------------------------------------------------------------------------------
  stage.innerHTML = `
  <div class="bt-root" data-bt="root">
    <div class="bt-empty" data-bt="empty">
      <div class="bt-drop" data-bt="drop" role="group" aria-label="画像やフォルダを落とす場所">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-upload" /></svg>
        <p>画像やフォルダをここへ落とす</p>
      </div>
      <div class="bt-pick">
        <button type="button" class="btn btn-secondary" data-bta="add-files">画像を選ぶ…</button>
        <button type="button" class="btn btn-secondary" data-bta="add-folder">フォルダを選ぶ…</button>
      </div>
      <p class="bt-limit">PNG・JPEG・WebP・PSD・${BATCH_MAX_ITEMS} 枚まで</p>
    </div>
    <div class="bt-main" data-bt="main" hidden>
      <div class="bt-head">
        <span class="bt-count" data-bt="count" aria-live="polite"></span>
        <span class="bt-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-bta="add-files">画像を足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-bta="add-folder">フォルダを足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-bta="clear">すべて外す</button>
        </span>
      </div>
      <div class="bt-scroll" data-bt="scroll">
        <table class="bt-table" data-bt="table">
          <caption class="bt-sr">一括にかける画像</caption>
          <colgroup><col class="k-name"><col class="k-size"><col class="k-st"><col class="k-detail"><col class="k-x"></colgroup>
          <thead><tr><th scope="col">名前</th><th scope="col" class="c-size">大きさ</th><th scope="col">状態</th><th scope="col" class="c-detail">一言</th><th scope="col"><span class="bt-sr">外す</span></th></tr></thead>
          <tbody data-bt="rows"></tbody>
        </table>
      </div>
      <details class="bt-log" data-bt="log">
        <summary><span>記録</span><span class="bt-log-n" data-bt="log-n"></span>${CHEV}</summary>
        <ol class="bt-log-list" data-bt="log-list" tabindex="0" aria-label="記録（新しい順）"></ol>
      </details>
      <div class="bt-foot" data-bt="foot" hidden>
        <div class="bt-run" data-bt="foot-run" hidden>
          <div class="bt-gbar" role="progressbar" aria-label="一括の進み具合" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-bt="gbar"><i></i></div>
          <span class="bt-run-text" data-bt="run-text"></span>
          <span class="bt-eta" data-bt="eta"></span>
          <button type="button" class="btn btn-secondary btn-sm" data-bta="cancel">中止</button>
        </div>
        <div class="bt-done" data-bt="foot-done" hidden>
          <span class="bt-sum" data-bt="sum" role="status" aria-live="polite"></span>
          <span class="bt-done-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-bta="retry" hidden>失敗をやり直す</button>
            <button type="button" class="btn btn-secondary btn-sm" data-bta="resume" hidden>残りを続ける</button>
            <button type="button" class="btn btn-primary btn-sm" data-bta="zip" hidden>ZIP で保存</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bta="save-log">記録を保存</button>
          </span>
        </div>
      </div>
    </div>
    <div class="bt-over" data-bt="over" hidden><div>ここへ落とす</div></div>
    <input type="file" hidden multiple accept=".png,.jpg,.jpeg,.webp,.psd,image/png,image/jpeg,image/webp,image/vnd.adobe.photoshop" data-bt="in-files" />
    <input type="file" hidden webkitdirectory data-bt="in-dir" />
  </div>`;

  const sb = <T extends HTMLElement = HTMLElement>(k: string): T => stage.querySelector<T>(`[data-bt="${k}"]`)!;
  const S = {
    root: sb('root'), empty: sb('empty'), drop: sb('drop'), main: sb('main'), count: sb('count'), scroll: sb('scroll'), rows: sb('rows'),
    log: sb<HTMLDetailsElement>('log'), logN: sb('log-n'), logList: sb('log-list'), foot: sb('foot'), footRun: sb('foot-run'), footDone: sb('foot-done'),
    gbar: sb('gbar'), runText: sb('run-text'), eta: sb('eta'), sum: sb('sum'), over: sb('over'),
    inFiles: sb<HTMLInputElement>('in-files'), inDir: sb<HTMLInputElement>('in-dir'),
    retry: stage.querySelector<HTMLButtonElement>('[data-bta="retry"]')!, resume: stage.querySelector<HTMLButtonElement>('[data-bta="resume"]')!,
    zip: stage.querySelector<HTMLButtonElement>('[data-bta="zip"]')!,
  };

  root.innerHTML = `
  <div class="bt-side" data-bts="side">
    <fieldset class="bt-lock" data-bts="lock">
      <section class="bt-sec bt-preset" aria-label="プリセット">
        <div class="bt-preset-row">
          <button type="button" class="bt-preset-btn" data-bta="preset-menu" aria-haspopup="menu" aria-expanded="false"><span class="bt-preset-name" data-bts="preset-name"></span>${CHEV}</button>
          <span class="bt-dirty" data-bts="dirty" hidden>変更あり</span>
          <button type="button" class="btn btn-ghost btn-sm bt-more" data-bta="preset-more" aria-haspopup="menu" aria-expanded="false" aria-label="プリセットの操作" data-tip="プリセットの操作">…</button>
        </div>
        <div class="bt-name-row" data-bts="name-row" hidden>
          <input type="text" class="bt-name-in" data-bts="name-in" maxlength="60" aria-label="プリセットの名前" />
          <button type="button" class="btn btn-primary btn-sm" data-bta="name-ok">保存</button>
          <button type="button" class="btn btn-ghost btn-sm" data-bta="name-cancel">やめる</button>
        </div>
        <p class="bt-desc" data-bts="desc"></p>
        <div class="bt-from" data-bts="from"><button type="button" class="btn btn-secondary btn-sm btn-block" data-bta="from-settings">今の設定から作る</button></div>
      </section>
      <section class="bt-sec" aria-label="手順">
        <div class="bt-sec-title">手順</div>
        <ol class="bt-steps" data-bts="steps"></ol>
        <div class="bt-issues" data-bts="issues" aria-live="polite"></div>
      </section>
      <section class="bt-sec" aria-label="出力">
        <div class="bt-sec-title">出力</div>
        <div class="bt-outs" data-bts="outs"></div>
        <div class="field bt-suffix-f">
          <label class="label" for="bt-suffix"><span>末尾に足す文字</span></label>
          <div class="bt-suffix-row"><input type="text" id="bt-suffix" class="bt-suffix" data-bts="suffix" maxlength="40" autocomplete="off" spellcheck="false" /><span class="bt-ex" data-bts="ex"></span></div>
        </div>
        <div class="field">
          <div class="label"><span class="label-text">保存先<span data-bts="help-dest"></span></span></div>
          <div data-bts="dest-seg"></div>
          <div class="bt-folder" data-bts="folder-row" hidden>
            <button type="button" class="btn btn-secondary btn-sm" data-bta="pick-folder">保存先を選ぶ…</button>
            <span class="bt-folder-name" data-bts="folder-name"></span>
          </div>
        </div>
      </section>
    </fieldset>
    <div class="rs-dock bt-dock"><button type="button" class="btn btn-primary btn-block rs-go" data-bta="go" data-bts="go"></button></div>
  </div>`;
  const rb = <T extends HTMLElement = HTMLElement>(k: string): T => root.querySelector<T>(`[data-bts="${k}"]`)!;
  const R = {
    lock: rb<HTMLFieldSetElement>('lock'), presetName: rb('preset-name'), dirty: rb('dirty'), nameRow: rb('name-row'), nameIn: rb<HTMLInputElement>('name-in'),
    desc: rb('desc'), steps: rb('steps'), issues: rb('issues'), outs: rb('outs'), suffix: rb<HTMLInputElement>('suffix'), ex: rb('ex'),
    destSeg: rb('dest-seg'), folderRow: rb('folder-row'), folderName: rb('folder-name'), go: rb<HTMLButtonElement>('go'),
    presetBtn: root.querySelector<HTMLButtonElement>('[data-bta="preset-menu"]')!, moreBtn: root.querySelector<HTMLButtonElement>('[data-bta="preset-more"]')!,
    from: rb('from'),
  };
  rb('help-dest').replaceWith(makeHelp(
    'フォルダは、選んだフォルダへ 1 枚ずつ書きます（下のフォルダも作ります）。同じ名前のファイルがあっても上書きせず「名前 (2)」にします。ZIP は最後にまとめて保存します（500 MB まで）。',
    '保存先の説明', 'bt-help-dest',
  ));
  R.from.append(makeHelp('各ワークスペースで今使っている設定を、そのまま手順にします', '今の設定から作るの説明', 'bt-help-from'));

  // jsonInput（プリセットの読み込み）
  const jsonInput = document.createElement('input');
  jsonInput.type = 'file';
  jsonInput.hidden = true;
  jsonInput.accept = '.json,application/json';
  jsonInput.dataset.bts = 'in-json';
  root.append(jsonInput);

  // ---- 手順の行 ---------------------------------------------------------------------------------
  const stepEls = new Map<StepKind, { li: HTMLLIElement; sw: HTMLInputElement; sub: HTMLElement; up: HTMLButtonElement; down: HTMLButtonElement; toggle: HTMLButtonElement; body: HTMLElement; ctls: Ctl[] }>();
  const divider = document.createElement('li');
  divider.className = 'bt-divider';
  divider.setAttribute('aria-hidden', 'true');
  divider.innerHTML = '<span>ベクター</span>';


  function edit(kind: StepKind, fn: (s: BatchStep & Record<string, unknown>) => void): void {
    if (running) return;
    const next = clone(wf);
    const s = next.steps.find((x) => x.kind === kind);
    if (!s) return;
    fn(s as BatchStep & Record<string, unknown>);
    wf = normalizeWorkflow(next);
    changed();
  }
  function editOut(fn: (o: BatchOutputs) => void): void {
    if (running) return;
    const next = clone(wf);
    fn(next.outputs);
    wf = normalizeWorkflow(next);
    changed();
  }
  function changed(): void {
    destNote = '';
    persist();
    syncSide();
    syncStage();
    if (aiNeeded()) void checkAi(false);
  }
  const aiNeeded = (): boolean => needsAi(wf);

  function buildSettings(kind: StepKind): Ctl[] {
    const out: Ctl[] = [];
    const add = (c: Ctl) => out.push(c);
    switch (kind) {
      case 'restore': {
        const modes = document.createElement('div');
        modes.className = 'presets rs-modes';
        modes.setAttribute('role', 'radiogroup');
        modes.setAttribute('aria-label', '復元の種類');
        const mbtn = RESTORE_MODES.map((m) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', 'false');
          b.dataset.bv = m.id;
          b.innerHTML = `<span class="rs-mode-name">${m.name}</span><span class="rs-mode-sub">${m.sub}</span>`;
          b.addEventListener('click', () => edit('restore', (s) => { s.mode = m.id; }));
          return b;
        });
        modes.append(...mbtn);
        const scale = segment('倍率', [2, 3, 4, 6, 8].map((n) => ({ v: String(n), t: `${n}×` })), (v) => edit('restore', (s) => { s.scale = Number(v); }));
        const dn = segment('ノイズ', DENOISES.map((d) => ({ v: d.id, t: d.name })), (v) => edit('restore', (s) => { s.denoise = v; }));
        add({ el: modes, sync: (s) => { if (s.kind === 'restore') for (const b of mbtn) b.setAttribute('aria-checked', String(b.dataset.bv === s.mode)); } });
        add({
          el: field('倍率', scale.el),
          sync: (s) => {
            if (s.kind !== 'restore') return;
            const allowed = s.mode === 'pixel' ? [2, 3, 4, 6, 8] : [2, 3, 4];
            scale.set(String(s.scale));
            for (const b of scale.el.querySelectorAll<HTMLButtonElement>('button')) {
              const ok = allowed.includes(Number(b.dataset.bv));
              b.disabled = !ok;
              if (!ok) b.dataset.tip = 'この種類では使えません'; else delete b.dataset.tip;
            }
          },
        });
        add({
          el: field('ノイズ除去', dn.el),
          sync: (s) => {
            if (s.kind !== 'restore') return;
            dn.set(s.denoise, s.mode === 'pixel');
            for (const b of dn.el.querySelectorAll<HTMLButtonElement>('button')) {
              const ok = denoiseAllowed(s, b.dataset.bv as typeof s.denoise);
              if (!ok) { b.disabled = true; b.dataset.tip = `${s.scale}× では使えません`; } else delete b.dataset.tip;
            }
          },
        });
        break;
      }
      case 'cutout': {
        const method = segment('方法', [{ v: 'ai', t: 'AI' }, { v: 'border', t: '縁の色' }], (v) => edit('cutout', (s) => { s.method = v; }));
        const tol = slider('範囲', 0, 100, 1, (v) => String(Math.round(v)), (v) => edit('cutout', (s) => { s.tolerance = v; }));
        const feather = slider('ぼかし', 0, 5, 0.5, (v) => `${v.toFixed(1)} px`, (v) => edit('cutout', (s) => { (s.refine as { feather: number }).feather = v; }));
        const fringe = toggle('縁の色のにじみを取る', (on) => edit('cutout', (s) => { (s.refine as { defringe: boolean }).defringe = on; }));
        add({ el: field('方法', method.el), sync: (s) => { if (s.kind === 'cutout') method.set(s.method); } });
        add({ el: tol.el, sync: (s) => { if (s.kind === 'cutout') { tol.set(s.tolerance); tol.el.hidden = s.method !== 'border'; } } });
        add({ el: feather.el, sync: (s) => { if (s.kind === 'cutout') feather.set(s.refine.feather); } });
        add({ el: fringe.el, sync: (s) => { if (s.kind === 'cutout') fringe.set(s.refine.defringe); } });
        break;
      }
      case 'lineart': {
        const src = segment('取り出す線', Object.keys(LINE_SOURCE_NAME).map((k) => ({ v: k, t: LINE_SOURCE_NAME[k] })), (v) => edit('lineart', (s) => { (s.options as { source: string }).source = v; }));
        const color = segment('線の色', [{ v: 'original', t: '元の色' }, { v: 'black', t: '黒' }], (v) => edit('lineart', (s) => { (s.options as { color: unknown }).color = v === 'black' ? { r: 0, g: 0, b: 0 } : 'original'; }));
        const bg = segment('背景', [{ v: 'transparent', t: '透明' }, { v: 'white', t: '白' }], (v) => edit('lineart', (s) => { (s.options as { background: string }).background = v; }));
        add({ el: field('取り出す線', src.el, '濃さと太さは、絵ごとに自動で決めます'), sync: (s) => { if (s.kind === 'lineart') src.set(s.options.source); } });
        add({
          el: field('線の色', color.el),
          sync: (s) => {
            if (s.kind !== 'lineart') return;
            const c = s.options.color;
            color.set(c === 'original' ? 'original' : c.r === 0 && c.g === 0 && c.b === 0 ? 'black' : null);
          },
        });
        add({ el: field('背景', bg.el), sync: (s) => { if (s.kind === 'lineart') bg.set(s.options.background); } });
        break;
      }
      case 'reduce': {
        const cnt = segment('色数', REDUCE_COUNTS.map((n) => ({ v: String(n), t: String(n) })), (v) => edit('reduce', (s) => { s.colors = Number(v); s.palette = null; }));
        cnt.el.classList.add('bt-count-seg');
        const other = document.createElement('div');
        other.className = 'bt-other';
        const oLabel = document.createElement('label');
        oLabel.textContent = 'ほかの数';
        const oIn = document.createElement('input');
        oIn.type = 'number'; oIn.min = '2'; oIn.max = '256'; oIn.step = '1'; oIn.id = nextUid('bt-n');
        oLabel.htmlFor = oIn.id;
        oIn.setAttribute('inputmode', 'numeric');
        other.append(oLabel, oIn);
        oIn.addEventListener('change', () => {
          const n = Math.round(Number(oIn.value));
          if (!oIn.value.trim() || !Number.isFinite(n)) { syncSide(); return; }
          edit('reduce', (s) => { s.colors = Math.max(2, Math.min(256, n)); s.palette = null; });
        });
        const quant = document.createElement('select');
        quant.setAttribute('aria-label', '方式');
        for (const q of QUANTIZER_IDS) { const o = document.createElement('option'); o.value = q; o.textContent = QUANTIZER_META[q].title; quant.append(o); }
        quant.addEventListener('change', () => edit('reduce', (s) => { s.quantizer = quant.value as QuantizerId; }));
        const pal = document.createElement('select');
        pal.setAttribute('aria-label', 'パレット');
        let palSig = '';
        pal.addEventListener('change', () => {
          const v = pal.value;
          if (v === '') { edit('reduce', (s) => { s.palette = null; }); return; }
          if (v === '__current') return;
          const p = paletteLib.list().find((x) => x.id === v);
          if (p) edit('reduce', (s) => { s.palette = p.colors.slice(); });
        });
        const countField = field('色数', cnt.el);
        countField.append(other);
        add({
          el: countField,
          sync: (s) => {
            if (s.kind !== 'reduce') return;
            const locked = s.palette !== null;
            cnt.set(REDUCE_COUNTS.includes(s.colors) && !locked ? String(s.colors) : null, locked);
            oIn.disabled = locked;
            oIn.value = !locked && !REDUCE_COUNTS.includes(s.colors) ? String(s.colors) : '';
            oIn.placeholder = locked ? '' : '2〜256';
          },
        });
        add({ el: field('方式', quant), sync: (s) => { if (s.kind === 'reduce') quant.value = s.quantizer; } });
        add({
          el: field('パレット', pal, '選ぶと、その色だけで減色します。色数は選べなくなります'),
          sync: (s) => {
            if (s.kind !== 'reduce') return;
            const list = paletteLib.list();
            const cur = s.palette ? JSON.stringify(s.palette) : '';
            const match = s.palette ? list.find((p) => JSON.stringify(p.colors) === cur) : undefined;
            const sig = `${list.map((p) => `${p.id}:${p.name}:${p.colors.length}`).join('|')}#${s.palette && !match ? s.palette.length : 0}`;
            if (sig !== palSig) {
              palSig = sig;
              pal.replaceChildren();
              const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '絵ごとに決める'; pal.append(o0);
              if (s.palette && !match) { const o = document.createElement('option'); o.value = '__current'; o.textContent = `今の設定のパレット（${s.palette.length} 色）`; pal.append(o); }
              for (const p of list) { const o = document.createElement('option'); o.value = p.id; o.textContent = `${p.name}（${p.colors.length} 色）`; pal.append(o); }
            }
            pal.value = !s.palette ? '' : match ? match.id : '__current';
          },
        });
        break;
      }
      case 'vectorize': {
        const col = document.createElement('select');
        col.setAttribute('aria-label', '色数');
        col.addEventListener('change', () => edit('vectorize', (s) => { (s.options as { colors: number }).colors = Number(col.value); }));
        const layer = segment('重ね方', [{ v: 'stacked', t: '重ね塗り' }, { v: 'cutouts', t: '切り抜き' }], (v) => edit('vectorize', (s) => { (s.options as { layering: string }).layering = v; }));
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'btn btn-secondary btn-sm';
        copy.textContent = '今のベクターの設定を写す';
        copy.addEventListener('click', () => {
          const cur = host.getCurrentSettings().vectorize;
          edit('vectorize', (s) => { s.options = clone(cur); });
          toast('今のベクターの設定を写しました');
        });
        let colSig = '';
        add({
          el: field('色数', col),
          sync: (s) => {
            if (s.kind !== 'vectorize') return;
            const n = s.options.colors >= 2 ? s.options.colors : 0;
            const list = VEC_COLORS.includes(n) ? VEC_COLORS : [...VEC_COLORS, n].sort((a, b) => a - b);
            const sig = list.join(',');
            if (sig !== colSig) {
              colSig = sig;
              col.replaceChildren(...list.map((v) => { const o = document.createElement('option'); o.value = String(v); o.textContent = v === 0 ? '自動' : `${v} 色`; return o; }));
            }
            col.value = String(n);
          },
        });
        add({ el: field('重ね方', layer.el), sync: (s) => { if (s.kind === 'vectorize') layer.set(s.options.layering); } });
        add({ el: copy, sync: () => {} });
        break;
      }
      case 'optimize': {
        const ids = Object.keys(OPTIMIZE_PRESETS) as OptimizePresetId[];
        const str = segment('強さ', ids.map((id) => ({ v: id, t: OPTIMIZE_NAME[id] })), (v) => edit('optimize', (s) => { s.options = { ...OPTIMIZE_PRESETS[v as OptimizePresetId] }; }));
        add({ el: field('強さ', str.el), sync: (s) => { if (s.kind === 'optimize') str.set(optimizePresetOf(s.options as unknown as Record<string, unknown>)); } });
        break;
      }
    }
    return out;
  }

  function buildStep(kind: StepKind): void {
    const li = document.createElement('li');
    li.className = 'bt-step';
    li.dataset.kind = kind;
    const head = document.createElement('div');
    head.className = 'bt-step-head';
    const sw = document.createElement('label');
    sw.className = 'switch bt-sw';
    const swIn = document.createElement('input');
    swIn.type = 'checkbox';
    swIn.setAttribute('role', 'switch');
    swIn.setAttribute('aria-label', `${STEP_META[kind].title}を入れる`);
    const tr = document.createElement('span');
    tr.className = 'track';
    tr.setAttribute('aria-hidden', 'true');
    sw.append(swIn, tr);
    swIn.addEventListener('change', () => edit(kind, (s) => { s.enabled = swIn.checked; }));
    const tg = document.createElement('button');
    tg.type = 'button';
    tg.className = 'bt-step-title';
    tg.setAttribute('aria-expanded', 'false');
    const bodyId = nextUid('bt-set');
    tg.setAttribute('aria-controls', bodyId);
    const name = document.createElement('b');
    name.textContent = STEP_META[kind].title;
    const sub = document.createElement('small');
    tg.append(name, sub);
    const body = document.createElement('div');
    body.className = 'bt-step-body';
    body.id = bodyId;
    body.hidden = true;
    tg.addEventListener('click', () => {
      const open = body.hidden;
      body.hidden = !open;
      tg.setAttribute('aria-expanded', String(open));
      li.classList.toggle('open', open);
    });
    const raster = (RASTER_STEP_KINDS as readonly string[]).includes(kind);
    const ud = document.createElement('span');
    ud.className = 'bt-ud';
    const mk = (dir: -1 | 1, label: string, path: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bt-arrow';
      b.setAttribute('aria-label', `${STEP_META[kind].title}を${label}`);
      b.dataset.tip = label;
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" /></svg>`;
      b.addEventListener('click', () => {
        if (running) return;
        const next = moveStep(wf, kind as RasterStepKind, dir);
        if (next === wf) return;
        wf = next;
        changed();
        const e = stepEls.get(kind);
        const t = dir < 0 ? e?.up : e?.down;
        (t && !t.disabled ? t : dir < 0 ? e?.down : e?.up)?.focus();
      });
      return b;
    };
    const up = mk(-1, '上へ', 'M6 15l6-6 6 6');
    const down = mk(1, '下へ', 'M6 9l6 6 6-6');
    if (raster) ud.append(up, down);
    const chev = document.createElement('span');
    chev.className = 'bt-chev';
    chev.innerHTML = CHEV;
    head.append(sw, tg, ud, chev);
    head.addEventListener('click', (e) => {
      const t = e.target as Element;
      if (!t.closest('.bt-sw') && !t.closest('.bt-ud') && !t.closest('.bt-step-title')) tg.click();
    });
    const ctls = buildSettings(kind);
    body.append(...ctls.map((c) => c.el));
    li.append(head, body);
    stepEls.set(kind, { li, sw: swIn, sub, up, down, toggle: tg, body, ctls });
  }
  for (const k of [...RASTER_STEP_KINDS, 'vectorize', 'optimize'] as StepKind[]) buildStep(k);

  // ---- プリセット -------------------------------------------------------------------------------
  interface PresetEntry { id: string; workflow: Workflow; builtin: boolean }
  const presets = (): { builtin: PresetEntry[]; saved: PresetEntry[] } => ({
    builtin: BUILTIN_WORKFLOWS.map((w, i) => ({ id: `${BUILTIN_PREFIX}${i}`, workflow: w, builtin: true })),
    saved: lib.list().map((p) => ({ id: p.id, workflow: p.workflow, builtin: false })),
  });
  const presetById = (id: string | null): PresetEntry | null => {
    if (!id) return null;
    const p = presets();
    return [...p.builtin, ...p.saved].find((e) => e.id === id) ?? null;
  };
  // 覚えていたプリセットが消えていたら、名前だけの手順に戻す
  if (presetId && !presetById(presetId)) presetId = null;

  function applyPreset(id: string): void {
    if (running) return;
    const p = presetById(id);
    if (!p) return;
    const next = clone(normalizeWorkflow(p.workflow));
    if (p.builtin) next.outputs.suffix = wf.outputs.suffix; // 組み込みは末尾の文字を持たない（今の欄を保つ）
    wf = next;
    presetId = id;
    closeNameRow();
    changed();
    toast(`『${wf.name}』にしました`);
  }

  let menu: HTMLElement | null = null;
  let menuCleanup: (() => void) | null = null;
  function closeMenu(): void {
    menu?.remove();
    menu = null;
    menuCleanup?.();
    menuCleanup = null;
    R.presetBtn.setAttribute('aria-expanded', 'false');
    R.moreBtn.setAttribute('aria-expanded', 'false');
  }
  type MenuItem = { label: string; fn: () => void; cls?: string; checked?: boolean; disabled?: boolean; tip?: string } | { head: string };
  function openMenu(anchor: HTMLElement, entries: MenuItem[], align: 'left' | 'right'): void {
    const same = menu?.dataset.anchor === anchor.dataset.bta;
    closeMenu();
    if (same) return;
    const m = document.createElement('div');
    m.className = 'cl-menu bt-menu';
    m.setAttribute('role', 'menu');
    m.dataset.anchor = anchor.dataset.bta ?? '';
    for (const e of entries) {
      if ('head' in e) {
        const h = document.createElement('div');
        h.className = 'cl-mh';
        h.textContent = e.head;
        h.setAttribute('role', 'presentation');
        m.append(h);
        continue;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', e.checked !== undefined ? 'menuitemradio' : 'menuitem');
      if (e.checked !== undefined) b.setAttribute('aria-checked', String(e.checked));
      b.className = `cl-mi ${e.cls ?? ''}${e.checked ? ' on' : ''}`.trim();
      b.textContent = e.label;
      b.disabled = !!e.disabled;
      b.addEventListener('click', () => { closeMenu(); e.fn(); });
      m.append(b);
    }
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    m.style.maxWidth = `${vw - 16}px`;
    const mw = m.offsetWidth, mh = m.offsetHeight;
    const left = align === 'left' ? r.left : r.right - mw;
    m.style.left = `${Math.max(8, Math.min(vw - mw - 8, left))}px`;
    m.style.top = `${r.bottom + 4 + mh <= vh - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - mh)}px`;
    menu = m;
    anchor.setAttribute('aria-expanded', 'true');
    (m.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
    const onDown = (ev: Event) => { const t = ev.target as Element; if (!t.closest('.bt-menu') && t !== anchor && !anchor.contains(t)) closeMenu(); };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(); anchor.focus(); return; }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const bs = [...m.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const i = bs.indexOf(document.activeElement as HTMLButtonElement);
        ev.preventDefault();
        bs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
      }
      if (ev.key === 'Tab') closeMenu();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closeMenu);
    menuCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closeMenu);
    };
  }

  function openPresetMenu(): void {
    const p = presets();
    const entries: MenuItem[] = [{ head: '組み込み' }];
    for (const e of p.builtin) entries.push({ label: e.workflow.name, checked: e.id === presetId, fn: () => applyPreset(e.id) });
    entries.push({ head: '保存した物' });
    if (p.saved.length === 0) entries.push({ label: 'まだありません', fn: () => {}, disabled: true });
    for (const e of p.saved) entries.push({ label: e.workflow.name, checked: e.id === presetId, fn: () => applyPreset(e.id) });
    openMenu(R.presetBtn, entries, 'left');
  }

  type NameMode = 'save' | 'rename';
  let nameMode: NameMode | null = null;
  function openNameRow(mode: NameMode): void {
    nameMode = mode;
    R.nameRow.hidden = false;
    R.nameIn.value = mode === 'rename' ? (presetById(presetId)?.workflow.name ?? wf.name) : wf.name;
    R.nameIn.select();
    R.nameIn.focus();
  }
  function closeNameRow(): void {
    nameMode = null;
    R.nameRow.hidden = true;
  }
  function commitName(): void {
    const mode = nameMode;
    const name = R.nameIn.value.trim();
    if (!mode) return;
    if (!name) { R.nameIn.focus(); return; }
    try {
      if (mode === 'save') {
        const saved = lib.save({ ...clone(wf), name });
        wf = { ...wf, name: saved.workflow.name };
        presetId = saved.id;
        toast(`『${saved.workflow.name}』を保存しました`);
      } else if (presetId && presetById(presetId) && !presetById(presetId)?.builtin) {
        lib.rename(presetId, name);
        const n = presetById(presetId)?.workflow.name ?? name;
        wf = { ...wf, name: n };
        toast(`名前を『${n}』にしました`);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存できませんでした', 'error', 6000);
      return;
    }
    closeNameRow();
    changed();
    R.presetBtn.focus();
  }

  function openMoreMenu(): void {
    const cur = presetById(presetId);
    const editable = !!cur && !cur.builtin;
    const entries: MenuItem[] = [
      { label: '名前を付けて保存', fn: () => openNameRow('save') },
      { label: '名前を変える', fn: () => openNameRow('rename'), disabled: !editable },
      { label: '書き出す（JSON）', fn: exportPreset },
      { label: '読み込む…', fn: () => jsonInput.click() },
      { label: '消す', fn: removePreset, cls: 'danger', disabled: !editable },
    ];
    openMenu(R.moreBtn, entries, 'right');
  }
  function exportPreset(): void {
    const name = (wf.name || 'workflow').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60);
    host.save(new Blob([serializeWorkflow(wf) as BlobPart], { type: 'application/json' }), `${name}.json`);
  }
  function removePreset(): void {
    const cur = presetById(presetId);
    if (!cur || cur.builtin) return;
    lib.remove(cur.id);
    presetId = null;
    changed();
    toast(`『${cur.workflow.name}』を消しました`);
  }
  jsonInput.addEventListener('change', async () => {
    const f = jsonInput.files?.[0];
    jsonInput.value = '';
    if (!f) return;
    if (f.size > 1_000_000) { toast('大きすぎて読めません（1 MB まで）', 'error', 6000); return; }
    try {
      const w = parseWorkflow(new Uint8Array(await f.arrayBuffer()));
      const saved = lib.save(w);
      wf = clone(saved.workflow);
      presetId = saved.id;
      changed();
      toast(`『${saved.workflow.name}』を読み込みました`);
    } catch (e) {
      toast(e instanceof WorkflowParseError || e instanceof Error ? e.message : '読み込めませんでした', 'error', 6000);
    }
  });

  // ---- 出力 -------------------------------------------------------------------------------------
  const outSw = (['png', 'svg', 'psd'] as const).map((k) => {
    const t = toggle(k.toUpperCase(), (on) => editOut((o) => { o[k] = on; }));
    t.el.classList.add('bt-out-sw');
    return { k, t };
  });
  R.outs.append(...outSw.map((o) => o.t.el));
  R.suffix.addEventListener('input', () => {
    const clean = sanitizeSuffixInput(R.suffix.value);
    if (clean !== R.suffix.value) R.suffix.value = clean;
    editOut((o) => { o.suffix = clean; });
  });
  const destSeg = segment('保存先', [{ v: 'folder', t: 'フォルダ' }, { v: 'zip', t: 'ZIP' }], (v) => {
    if (running) return;
    if (v === 'folder' && !canWriteFolder()) return;
    if (v === dest) return;
    void changeDestination(() => { dest = v as DestKind; persist(); syncSide(); });
  });
  R.destSeg.append(destSeg.el);

  // ---- 点検 -------------------------------------------------------------------------------------
  const envAi = (): boolean => (aiKnown ? aiOk : true);
  function renderIssues(): void {
    const issues = validateWorkflow(wf, { ai: envAi() });
    R.issues.replaceChildren(...issues.map((i) => {
      const d = document.createElement('div');
      d.className = `bt-issue ${i.level === 'error' ? 'is-error' : 'is-warn'}`;
      const t = document.createElement('span');
      t.textContent = i.message;
      d.append(t);
      const fix = fixFor(i.code);
      if (fix && i.level === 'error') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary btn-sm bt-fix';
        b.textContent = fix.label;
        b.setAttribute('aria-label', `${STEP_META[fix.kind].title}を入れる`);
        b.addEventListener('click', () => edit(fix.kind, (s) => { s.enabled = true; }));
        d.append(b);
      }
      return d;
    }));
  }

  // ---- 右の同期 ---------------------------------------------------------------------------------
  function syncSide(): void {
    // プリセット
    const cur = presetById(presetId);
    R.presetName.textContent = cur ? cur.workflow.name : wf.name;
    R.presetName.title = R.presetName.textContent;
    R.dirty.hidden = !(cur && workflowSig({ ...cur.workflow, outputs: { ...cur.workflow.outputs, suffix: wf.outputs.suffix } }) !== workflowSig(wf));
    R.desc.textContent = describeWorkflow(wf);
    const editable = !!cur && !cur.builtin;
    void editable;
    // 手順（並びを合わせる）
    const order = wf.steps.map((s) => s.kind);
    const want: HTMLElement[] = [];
    for (const k of order) {
      if (k === 'vectorize') want.push(divider);
      const e = stepEls.get(k);
      if (e) want.push(e.li);
    }
    const have = [...R.steps.children];
    if (want.length !== have.length || want.some((el, i) => el !== have[i])) R.steps.replaceChildren(...want);
    const rasterIdx = order.filter((k) => (RASTER_STEP_KINDS as readonly string[]).includes(k));
    for (const s of wf.steps) {
      const e = stepEls.get(s.kind);
      if (!e) continue;
      e.sw.checked = s.enabled;
      e.li.classList.toggle('off', !s.enabled);
      e.sub.textContent = stepSub(s);
      const at = rasterIdx.indexOf(s.kind);
      e.up.disabled = at <= 0;
      e.down.disabled = at < 0 || at >= rasterIdx.length - 1;
      for (const c of e.ctls) c.sync(s);
    }
    // 出力
    for (const { k, t } of outSw) t.set(wf.outputs[k]);
    if (document.activeElement !== R.suffix) R.suffix.value = wf.outputs.suffix;
    R.ex.textContent = exampleOutName(wf.outputs.suffix);
    // 保存先
    const folderOk = canWriteFolder();
    destSeg.set(dest);
    const fbtn = destSeg.el.querySelector<HTMLButtonElement>('[data-bv="folder"]');
    if (fbtn) {
      fbtn.disabled = !folderOk;
      if (!folderOk) fbtn.dataset.tip = 'このブラウザではフォルダへ保存できません'; else delete fbtn.dataset.tip;
    }
    R.folderRow.hidden = dest !== 'folder';
    R.folderName.textContent = folder ? folder.name : '未選択';
    R.folderName.title = folder ? folder.name : '';
    renderIssues();
    syncDock();
    // 走っている間は触れない
    R.lock.disabled = running !== null;
  }

  function disabledReason(): string | null {
    return runDisabledReason({ items: items.length, wf, ai: envAi(), dest, folderChosen: folder !== null });
  }
  function syncDock(): void {
    const go = R.go;
    if (running) {
      go.textContent = running.cancelling ? '中止しています…' : '中止';
      go.disabled = running.cancelling;
      go.classList.remove('btn-primary');
      go.classList.add('btn-secondary');
      delete go.dataset.tip;
      return;
    }
    go.classList.add('btn-primary');
    go.classList.remove('btn-secondary');
    go.textContent = runButtonText(items.length);
    const why = disabledReason();
    go.disabled = why !== null;
    if (why) go.dataset.tip = why; else delete go.dataset.tip;
  }

  // ---- 中央 -------------------------------------------------------------------------------------
  interface RowEls { tr: HTMLTableRowElement; badge: HTMLElement; run: HTMLElement; spin: HTMLElement; bar: HTMLElement; barFill: HTMLElement; detail: HTMLElement; open: HTMLElement; sub: HTMLElement; x: HTMLButtonElement; sig: string }
  const rowEls = new Map<string, RowEls>();
  const dirtyRows = new Set<string>();
  let frame = 0;
  let footDirty = false;
  let logDirty = false;

  /** 結果を開くボタンの置き場所。狭い幅では「一言」の列が隠れるので、名前の下へ移す。 */
  const narrow = window.matchMedia('(max-width: 760px)');
  const placeOpen = (e: RowEls): void => { if (narrow.matches) e.sub.after(e.open); else e.detail.after(e.open); };
  narrow.addEventListener('change', () => { for (const e of rowEls.values()) placeOpen(e); });
  function buildRow(it: BatchItem): RowEls {
    const tr = document.createElement('tr');
    tr.className = 'bt-row';
    tr.dataset.id = it.id;
    tr.innerHTML = `
      <td class="c-name" title="${esc(it.path)}"><span class="bt-name"><bdi>${esc(it.path)}</bdi></span><span class="bt-sub"></span></td>
      <td class="c-size">${esc(formatBytes(it.bytes))}</td>
      <td class="c-st"><span class="bt-badge"></span><span class="bt-runtext"></span><span class="bt-spin" hidden></span><span class="bt-bar" hidden><i></i></span></td>
      <td class="c-detail"><div class="bt-dwrap"><span class="bt-detail"></span><span class="bt-open" hidden></span></div></td>
      <td class="c-x"><button type="button" class="bt-x" aria-label="${esc(it.path)} を外す" title="外す">×</button></td>`;
    const q = <T extends HTMLElement>(s: string) => tr.querySelector<T>(s)!;
    const els: RowEls = {
      tr, badge: q('.bt-badge'), run: q('.bt-runtext'), spin: q('.bt-spin'), bar: q('.bt-bar'), barFill: q('.bt-bar i'), detail: q('.bt-detail'), open: q('.bt-open'), sub: q('.bt-sub'), x: q('.bt-x'), sig: '',
    };
    placeOpen(els);
    return els;
  }
  function paintRow(id: string): void {
    const els = rowEls.get(id);
    if (!els) return;
    const v = rowView(states.get(id), live.get(id) ?? null);
    const opens = sink?.read ? openTargets(states.get(id)) : [];
    const sig = `${v.status}|${v.label}|${v.running}|${v.percent}|${v.detail}|${opens.map((o) => o.path).join('|')}`;
    if (sig === els.sig) return;
    els.sig = sig;
    els.tr.dataset.status = v.status;
    els.badge.textContent = v.label;
    els.badge.className = `bt-badge bt-st-${v.status}`;
    els.run.textContent = nb(v.running);
    els.run.hidden = v.percent === null;
    els.spin.hidden = v.percent === null;
    els.bar.hidden = v.percent === null;
    if (v.percent !== null) els.barFill.style.width = `${v.percent}%`;
    els.detail.textContent = nb(v.detail);
    els.detail.closest('td')!.title = v.detail;
    els.open.hidden = opens.length === 0;
    els.open.replaceChildren(...opens.map((o) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-secondary btn-sm';
      b.dataset.open = o.kind;
      b.textContent = OPEN_LABEL[o.kind];
      b.title = openTitle(o);
      b.setAttribute('aria-label', openTitle(o));
      return b;
    }));
    els.sub.textContent = v.status === 'failed' || v.status === 'skipped' ? nb(v.detail) : '';
  }
  function totalBytes(): number { let n = 0; for (const it of items) n += it.bytes; return n; }
  function statesInOrder(): (ItemState | undefined)[] { return items.map((it) => states.get(it.id)); }
  function currentSummary(): BatchSummary { return deriveSummary(statesInOrder(), runMs); }

  function syncStage(): void {
    const has = items.length > 0;
    S.empty.hidden = has;
    S.main.hidden = !has;
    S.count.textContent = nb(listHeadText(items.length, totalBytes(), formatBytes));
    for (const b of S.main.querySelectorAll<HTMLButtonElement>('.bt-head [data-bta]')) b.disabled = running !== null;
    for (const b of S.empty.querySelectorAll<HTMLButtonElement>('[data-bta]')) b.disabled = running !== null;
    syncFoot();
  }

  function syncFoot(): void {
    const sum = currentSummary();
    const touched = ranAny && items.length > 0;
    const note = !running && !touched && destNote !== '' && items.length > 0;
    S.foot.hidden = !running && !touched && !note;
    S.footRun.hidden = !running;
    S.footDone.hidden = !!running || (!touched && !note);
    for (const b of S.footDone.querySelectorAll<HTMLButtonElement>('.bt-done-actions button')) if (note) b.hidden = true;
    if (running) {
      const fin = finishedCount(statesInOrder());
      const total = items.length;
      const cur = items.find((it) => states.get(it.id)?.status === 'running');
      const lv = cur ? live.get(cur.id) : undefined;
      const frac = total ? Math.min(1, (fin + (lv ? lv.fraction * 0.5 : 0)) / total) : 0;
      S.gbar.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
      (S.gbar.firstElementChild as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
      const rv = cur ? rowView(states.get(cur.id), lv ?? null) : null;
      S.runText.textContent = nb(running.cancelling ? '中止しています…' : progressLine(Math.min(total, fin + 1), total, cur?.name ?? '', rv?.running ?? ''));
      S.eta.textContent = nb(etaText(Date.now() - running.startedAt, running.finished, running.todo));
      const cancel = S.footRun.querySelector<HTMLButtonElement>('[data-bta="cancel"]')!;
      cancel.disabled = running.cancelling;
      return;
    }
    if (note) { S.sum.textContent = destNote; return; }
    stage.querySelector<HTMLButtonElement>('[data-bta="save-log"]')!.hidden = false;
    if (!touched) return;
    S.sum.textContent = nb(summaryText(sum));
    S.retry.hidden = !(sum.failed > 0 || sum.cancelled > 0);
    S.resume.hidden = !(sum.waiting > 0);
    S.zip.hidden = !(sinkDest === 'zip' && sink && (sink.count ?? 0) > 0);
  }

  function renderLog(): void {
    S.logN.textContent = logs.length ? `${logs.length.toLocaleString('en-US')} 行` : '';
    if (!S.log.open) return;
    const frag = document.createDocumentFragment();
    for (let i = logs.length - 1, n = 0; i >= 0 && n < LOG_SHOW; i--, n++) {
      const l = logs[i];
      const li = document.createElement('li');
      li.textContent = nb(formatLogLine(l));
      if (l.level !== 'info') li.className = 'is-warn';
      frag.append(li);
    }
    S.logList.replaceChildren(frag);
  }
  S.log.addEventListener('toggle', renderLog);

  function flush(): void {
    frame = 0;
    for (const id of dirtyRows) paintRow(id);
    dirtyRows.clear();
    if (footDirty) { footDirty = false; syncFoot(); }
    if (logDirty) { logDirty = false; renderLog(); }
    if (running) {
      const fin = finishedCount(statesInOrder());
      host.shell.setBadge('batch', tabBadgeText(fin, items.length));
      host.shell.setJob('batch', { text: `一括\u00A0${tabBadgeText(fin, items.length)}` });
    }
  }
  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(flush);
  }

  // ---- 一覧の足し引き ---------------------------------------------------------------------------
  function addPicked(files: PickedList): void {
    if (running || files.length === 0) return;
    const r = { ...addItems(items, files, () => `i${++itemSeq}`), truncated: files.truncated };
    items = r.items;
    if (r.added.length) destNote = '';
    if (r.added.length) {
      const frag = document.createDocumentFragment();
      for (const it of r.added) {
        const els = buildRow(it);
        rowEls.set(it.id, els);
        frag.append(els.tr);
        paintRow(it.id);
      }
      S.rows.append(frag);
    }
    const t = addToastText(r);
    if (t) toast(t, r.added.length ? 'info' : 'error', 4500);
    syncStage();
    syncSide();
  }
  /** 保存していない ZIP の結果を捨てる前に確かめる（無ければそのまま true）。 */
  async function okToDiscard(message: string, okText: string): Promise<boolean> {
    if (!hasUnsavedZip({ sinkDest, count: sink?.count ?? 0, saved: zipSaved })) return true;
    return (await confirmDialog(message, okText, 'やめる')) && !running;
  }
  async function removeItem(id: string): Promise<void> {
    if (running) return;
    if (items.length === 1 && items[0].id === id && !(await okToDiscard('まだ保存していない結果があります。最後の 1 枚を外すと、結果も消えます', '外す'))) return;
    const at = items.findIndex((i) => i.id === id);
    if (at < 0) return;
    destNote = '';
    items = items.filter((i) => i.id !== id);
    states.delete(id);
    live.delete(id);
    const els = rowEls.get(id);
    els?.tr.remove();
    rowEls.delete(id);
    if (items.length === 0) resetRun();
    syncStage();
    syncSide();
  }
  /** 結果の 1 つを、ファイルを選び直さずに開く。一括の一覧と、まだ保存していない ZIP はそのまま残る。 */
  let opening = false;
  async function openResult(id: string, kind: OpenTarget['kind']): Promise<void> {
    const t = openTargets(states.get(id)).find((o) => o.kind === kind);
    const from = sink;
    if (opening || !t || !from?.read) return;
    opening = true;
    try {
      const name = fileNameOf(t.path);
      const bytes = await from.read(t.path); // 先に読む（ファイルが無いのに、今の絵を閉じるか尋ねない）
      if (host.hasImage() && !(await confirmDialog(`今の絵を閉じて、${name} を開きます`, '開く', 'やめる'))) return;
      await (kind === 'image' ? host.openImage(bytes, name) : host.openPsd(bytes, name));
    } catch (e) {
      toast(`開けませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000);
    } finally { opening = false; }
  }
  function resetRun(): void {
    states.clear();
    live.clear();
    sink = null;
    sinkDest = null;
    ranAny = false;
    runMs = 0;
  }
  async function clearAll(): Promise<void> {
    if (running || !(await okToDiscard('まだ保存していない結果があります。すべて外すと、結果も消えます', 'すべて外す'))) return;
    destNote = '';
    items = [];
    rowEls.clear();
    S.rows.replaceChildren();
    resetRun();
    syncStage();
    syncSide();
  }

  async function chooseFiles(directory: boolean): Promise<void> {
    if (running) return;
    if (directory) {
      try {
        const picked = await pickReadFolder();
        if (picked === undefined) { S.inDir.click(); return; } // showDirectoryPicker が無いブラウザ
        if (picked) addPicked(picked);
      } catch (e) {
        toast(`フォルダを読めませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000);
      }
      return;
    }
    S.inFiles.click();
  }
  S.inFiles.addEventListener('change', () => {
    const l = S.inFiles.files;
    if (l && l.length) addPicked(filesFromList(l));
    S.inFiles.value = '';
  });
  S.inDir.addEventListener('change', () => {
    const l = S.inDir.files;
    if (l && l.length) addPicked(filesFromList(l));
    S.inDir.value = '';
  });

  // 落とす。イベントは全部ここで止める（枠の全体の drop は「画像を開く」なので、一括では渡さない）。
  let dragDepth = 0;
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  S.root.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); if (!running) { dragDepth++; S.root.classList.add('is-over'); S.drop.classList.add('over'); S.over.hidden = items.length === 0; } });
  S.root.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); if (e.dataTransfer) e.dataTransfer.dropEffect = running ? 'none' : 'copy'; });
  S.root.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) { S.root.classList.remove('is-over'); S.drop.classList.remove('over'); S.over.hidden = true; }
  });
  S.root.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    S.root.classList.remove('is-over');
    S.drop.classList.remove('over');
    S.over.hidden = true;
    if (running || !e.dataTransfer) return;
    filesFromDataTransfer(e.dataTransfer).then(addPicked, (err) => toast(`読めませんでした: ${err instanceof Error ? err.message : String(err)}`, 'error', 6000));
  });

  // ---- 実行 -------------------------------------------------------------------------------------
  const beforeUnload = (e: BeforeUnloadEvent) => { if (running) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);

  async function checkAi(force: boolean): Promise<boolean> {
    const now = Date.now();
    if (!force && aiKnown && now - aiCheckedAt < AI_RECHECK_MS) return aiOk;
    aiCheckedAt = now;
    let ok = false;
    try { await aiHealth({ baseUrl: aiBaseUrl() }); ok = true; } catch { ok = false; }
    const was = aiOk;
    const wasKnown = aiKnown;
    aiOk = ok;
    aiKnown = true;
    if (ok !== was || !wasKnown) { renderIssues(); syncDock(); }
    return ok;
  }

  function makeSink(): NonNullable<typeof sink> {
    if (dest === 'folder' && folder) return createFolderSink(folder);
    return createZipSink(BATCH_ZIP_MAX_BYTES);
  }

  /** 始めている間（AI の確認などを待つ間）も 2 回目は弾く。 */
  async function start(which: 'all' | 'failed' | 'waiting'): Promise<void> {
    if (running || starting) return;
    starting = true;
    try { if (which !== 'all' || (await okToDiscard('まだ保存していない結果があります。最初から処理すると、結果は消えます', '最初から処理する'))) await startRun(which); } finally { starting = false; host.onIdle?.(); }
  }

  /** フォルダへ書く権限（操作の中で確かめ直す。切れていれば頼む）。 */
  async function folderWritable(): Promise<boolean> {
    if (dest !== 'folder' || !folder) return true;
    const h = folder as unknown as { queryPermission?(o: { mode: string }): Promise<string>; requestPermission?(o: { mode: string }): Promise<string> };
    try {
      if (!h.queryPermission) return true;
      let p = await h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && h.requestPermission) p = await h.requestPermission({ mode: 'readwrite' });
      return p === 'granted';
    } catch { return false; }
  }

  async function startRun(which: 'all' | 'failed' | 'waiting'): Promise<void> {
    if (!(await folderWritable())) { toast('保存先のフォルダを選び直してください', 'error', 6000); return; }
    if (aiNeeded()) await checkAi(true);
    const why = disabledReason();
    if (why) { toast(why, 'error', 4000); return; }
    const fresh = which === 'all' || !sink || sinkDest !== dest;
    if (fresh && which === 'all') { logs = []; runMs = 0; }
    if (fresh) { sink = makeSink(); sinkDest = dest; }
    if (which === 'all') { states.clear(); live.clear(); for (const id of rowEls.keys()) dirtyRows.add(id); schedule(); } // 前の回の「完了」と、もう読めない結果のボタンを残さない
    ranAny = true;
    zipSaved = false;
    destNote = '';
    const ac = new AbortController();
    const runItems = items.slice();
    running = { ac, startedAt: Date.now(), total: runItems.length, cancelling: false, index: 0, todo: runItems.filter((it) => shouldRun(which, states.get(it.id))).length, finished: 0 };
    const sig = outputSig(wf);
    const sameWf = sig === ranSig;
    ranSig = sig;
    const rs = wf.steps.find((x) => x.kind === 'restore');
    const restoreScale = rs && rs.enabled ? (rs as { scale: number }).scale : 1;
    const psdBackground = wf.steps.some((x) => x.enabled && (x.kind === 'cutout' || x.kind === 'lineart')) ? 'transparent' as const : 'white' as const;
    const exec = createExecutors({ aiUrl: aiBaseUrl(), restoreScale, psdBackground });
    let previous: ItemState[] | undefined = which === 'all' ? undefined : runItems.map((it) => states.get(it.id) ?? { id: it.id, status: 'waiting', step: null, message: '', outputs: [], ms: 0 });
    if (previous && !sameWf) previous = forgetOutputs(previous, which); // 前の設定で書けた分は引き継がない
    closeMenu();
    closeNameRow();
    for (const e of rowEls.values()) e.x.disabled = true;
    syncSide();
    syncStage();
    host.shell.setBadge('batch', tabBadgeText(finishedCount(statesInOrder()), runItems.length));
    host.shell.setJob('batch', { text: `一括\u00A0${tabBadgeText(finishedCount(statesInOrder()), runItems.length)}` });
    const t0 = Date.now();
    let summary: BatchSummary | null = null;
    try {
      const r = await runBatch(runItems, wf, exec, sink as BatchSink, {
        signal: ac.signal,
        previous,
        which,
        onEvent: (ev) => {
          if (ev.type === 'item') {
            const id = runItems[ev.index]?.id;
            if (!id) return;
            states.set(id, ev.state);
            if (ev.state.status !== 'running' && running) running.finished++;
            if (ev.state.status !== 'running') live.delete(id);
            else if (!live.has(id)) live.set(id, { step: ev.state.step ?? 'decode', fraction: 0 });
            dirtyRows.add(id);
            footDirty = true;
          } else if (ev.type === 'step') {
            const id = runItems[ev.index]?.id;
            if (!id) return;
            live.set(id, { step: ev.step, fraction: ev.fraction });
            dirtyRows.add(id);
            footDirty = true;
          } else if (ev.type === 'log') {
            logs.push(ev.line);
            if (logs.length > LOG_KEEP) logs.splice(0, logs.length - LOG_KEEP);
            logDirty = true;
          } else if (ev.type === 'end') {
            summary = ev.summary;
          }
          schedule();
        },
      });
      for (let i = 0; i < runItems.length; i++) states.set(runItems[i].id, r.states[i]);
    } catch (e) {
      toast(`一括を始められませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 7000);
    } finally {
      exec.dispose();
    }
    runMs += Date.now() - t0;
    running = null;
    live.clear();
    host.shell.setBadge('batch', null);
    host.shell.setJob('batch', null);
    for (const id of rowEls.keys()) dirtyRows.add(id);
    for (const e of rowEls.values()) e.x.disabled = false;
    flush();
    syncSide();
    syncStage();
    renderLog();
    const sum = summary ? currentSummary() : null;
    if (sum) {
      const zipFull = [...states.values()].some((s) => s.code === 'zip_full');
      // 09 を見ている間は toast を出さない（下の帯の要約が同じことを言い、toast は「ZIP で保存」を隠す）。ZIP の満杯だけは大事なので出す。
      if (zipFull) toast('大きすぎるので、保存先をフォルダにしてください', 'error', 6000);
      else if (!active) toast(finishToastText(sum), sum.failed > 0 && sum.done === 0 ? 'error' : 'info', 6000);
    }
  }

  function cancelRun(): void {
    if (!running || running.cancelling) return;
    running.cancelling = true;
    running.ac.abort();
    footDirty = true;
    syncDock();
    schedule();
  }

  /** 保存先を変える。走らせた後で結果があれば、前の分は新しい保存先に無いので、全部を待ちに戻す（最初から）。 */
  async function changeDestination(apply: () => void): Promise<void> {
    destNote = '';
    const hasResults = ranAny && items.some((it) => { const st = states.get(it.id); return !!st && st.status !== 'waiting'; });
    if (!hasResults) { apply(); return; }
    if (!(await okToDiscard('まだ保存していない結果があります。保存先を変えると、最初から処理し直しになります', '変える'))) return;
    apply();
    resetRun();
    destNote = '保存先を変えたので、最初から処理し直します';
    for (const id of rowEls.keys()) dirtyRows.add(id);
    flush();
    syncStage();
    syncSide();
  }

  async function pickFolder(): Promise<void> {
    if (running) return;
    try {
      const h = await pickWriteFolder();
      if (h) await changeDestination(() => { folder = h; sink = null; sinkDest = null; syncSide(); });
    } catch (e) {
      toast(`保存先を選べませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000);
    }
  }

  function saveZip(): void {
    const z = sink && sinkDest === 'zip' ? (sink as { finish?(): Uint8Array }).finish : undefined;
    if (!sink || !z) return;
    try {
      const bytes = z.call(sink);
      host.save(new Blob([bytes as BlobPart], { type: 'application/zip' }), zipFileName());
      zipSaved = true;
    } catch (e) {
      toast(`ZIP を作れませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000);
    }
  }

  // ---- 「今の設定から作る」 ---------------------------------------------------------------------
  function fromSettings(): void {
    if (running) return;
    try {
      const next = workflowFromSettings(host.getCurrentSettings(), '今の設定');
      next.outputs.suffix = wf.outputs.suffix;
      wf = normalizeWorkflow(next);
      presetId = null;
      changed();
      toast('今の設定を手順にしました');
    } catch (e) {
      toast(`今の設定を読めませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000);
    }
  }

  // ---- イベント ---------------------------------------------------------------------------------
  stage.addEventListener('click', (e) => {
    const t = e.target as Element;
    const x = t.closest<HTMLButtonElement>('.bt-x');
    if (x) { const id = x.closest<HTMLElement>('tr')?.dataset.id; if (id) void removeItem(id); return; }
    const o = t.closest<HTMLButtonElement>('.bt-open [data-open]');
    if (o) { const id = o.closest<HTMLElement>('tr')?.dataset.id; if (id) void openResult(id, o.dataset.open as OpenTarget['kind']); return; }
    const a = t.closest<HTMLButtonElement>('[data-bta]');
    if (!a || a.disabled) return;
    switch (a.dataset.bta) {
      case 'add-files': void chooseFiles(false); break;
      case 'add-folder': void chooseFiles(true); break;
      case 'clear': void clearAll(); break;
      case 'cancel': cancelRun(); break;
      case 'retry': void start('failed'); break;
      case 'resume': void start('waiting'); break;
      case 'zip': saveZip(); break;
      case 'save-log': host.save(new Blob([logToText(logs) as BlobPart], { type: 'text/plain;charset=utf-8' }), 'batch-log.txt'); break;
    }
  });
  root.addEventListener('click', (e) => {
    const a = (e.target as Element).closest<HTMLButtonElement>('[data-bta]');
    if (!a || a.disabled) return;
    switch (a.dataset.bta) {
      case 'preset-menu': openPresetMenu(); break;
      case 'preset-more': openMoreMenu(); break;
      case 'name-ok': commitName(); break;
      case 'name-cancel': closeNameRow(); R.presetBtn.focus(); break;
      case 'from-settings': fromSettings(); break;
      case 'pick-folder': void pickFolder(); break;
      case 'go': if (running) cancelRun(); else void start('all'); break;
    }
  });
  R.nameIn.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitName(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeNameRow(); R.presetBtn.focus(); }
  });
  window.addEventListener('focus', () => { if (active && aiNeeded()) void checkAi(false); });

  // ---- 初期表示 ---------------------------------------------------------------------------------
  void WORKFLOWS_MAX;
  void STEP_LABEL;
  syncSide();
  syncStage();
  renderLog();

  return {
    setActive(on) {
      active = on;
      if (on) {
        syncSide(); // 色のパレットなど、ほかの画面で変わった物を読み直す
        void checkAi(true);
      } else closeMenu();
    },
    exportNow() { if (S.zip.hidden) return false; saveZip(); return true; },
    isRunning: () => running !== null || starting, // 始める前の確かめ（許可・AI）を待っている間も
  };
}
