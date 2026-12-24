import type { RGB, RGBAImage } from '../core/types.ts';
import { DEFAULT_OPTIONS } from '../core/types.ts';
import { encodePng } from '../decode.ts';
import { toSVG } from '../export/vector.ts';
import { makeHelp } from '../help.ts';
import { aiAllowed, aiBaseUrl, askAi, health as fetchHealth } from '../restore/client.ts';
import type { CompareView, StageResult } from '../shell/stage.ts';
import type { JobMessage, VectorizeJob } from '../worker.ts';
import type { Viewer } from '../viewer.ts';
import { createBrush, createPickTool, type Brush } from './brush.ts';
import { createMatteFn } from './client.ts';
import './cutout.css';
import {
  AI_LOW_KEPT, AI_LOW_TEXT, isNothingLeft, remainNote, replaceLabel, aiNote, autoWidthText, clamp, clearStrokes, coverageText, cutoutFileName, effectiveMethod, errorText,
  keyOptionsFor, leaveAuto, lineOptionsFor, loadSettings, normalizeHex, reachFor, rgbToHex, saveSettings, strokeCountText, undoStroke,
  addStroke, BACKDROPS, type Backdrop, type CutoutSettings, type SaveKind, type Task,
} from './state.ts';
import {
  CUTOUT_METHOD_META, CutoutError, LINE_SOURCE_META,
  type BrushStroke, type CutoutMethod, type LineSource, type Mask,
} from './types.ts';
import type { CutoutReply, CutoutRequest, RawImage } from './cutout-worker.ts';
import type { CutoutPresetValue } from '../presets/places.ts';

// =============================================================================================
// 03 切り抜き（#cutout-panel の中身）。仕様: docs/assetmaker/p345-ui-spec.md §1
//   背景を除く（AI・縁の色・色を選ぶ → 仕上げ → ブラシ）／線画を取り出す → 中央に比較 → 下端で「この結果を使う」。
// 重い計算は worker.ts。AI の切り抜きだけ主スレッドの fetch（client.ts）。

export interface CutoutHost {
  root: HTMLElement;
  viewer: Viewer;
  viewport: HTMLElement;
  /** 切り抜きの入力（復元を適用していればその結果）。 */
  getInput(): { image: RGBAImage; name: string } | null;
  /** 適用中の切り抜き（無ければ null）。 */
  getApplied(): StageResult | null;
  showCompare(view: CompareView | null): Promise<void>;
  apply(r: StageResult | null): Promise<void>;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 下の帯の仕事の札。AI の切り抜きが動いている間だけ {text}・終わったら（成功・失敗・中止・入力が変わった）null。 */
  setJob?: (j: { text: string; ratio?: number } | null) => void;
  /** 結果が出た・使った・外した（下の「次にすること」を出し直す）。 */
  changed?: () => void;
}
export interface CutoutPanel {
  /** 今の設定の写し（読むだけ。一括の「今の設定から作る」用）。method = 今使っている方法。 */
  settings(): { settings: CutoutSettings; method: CutoutMethod };
  /** 設定を外から当てる（名前付きプリセット・元に戻す）。手で同じ値にしたのと同じ（AI の実行はしない・色で抜く方法と線画は計算し直す）。AI の実行中は当てずに false。 */
  apply(v: CutoutPresetValue): boolean;
  setActive(on: boolean): void;
  /** 次の画面へ持っていける結果があれば、その種類。「元に戻す」を押した後・結果が空のときは null。 */
  ready(): 'bg' | 'line' | null;
  /** 今の結果を使う（もう使っていれば何もしない）。 */
  use(): Promise<void>;
  /** 「PNG で保存」と同じ。結果が無ければ false。 */
  savePng(): boolean;
  dispose(): void;
}

interface Result { image: RGBAImage; note: string; warn: boolean; coverage?: number; kept?: number }

const NEED_SERVER = 'AI サーバが必要です';
const DELAY_MS = 250;
const POLL_MS = 300;
const HEALTH_MS = 10_000;
const MAX_PICKS = 4;
const LOW_COVERAGE = 0.05; // これ未満なら「線が少ない」の「?」を出す
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const LABEL = { bg: '背景なし', line: '線画' } as const;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function rangeHtml(id: string, label: string, min: number, max: number, step: number, o: { help?: string; ends?: [string, string] } = {}): string {
  return `<div class="field" data-f="${id}">
    <label class="label" for="ct-${id}"><span class="label-text">${esc(label)}${o.help ? `<span data-help="${esc(o.help)}" data-hl="${esc(label)}"></span>` : ''}</span><output data-o="${id}"></output></label>
    <input type="range" id="ct-${id}" data-k="${id}" min="${min}" max="${max}" step="${step}" />
    ${o.ends ? `<div class="ct-ends" aria-hidden="true"><span>${o.ends[0]}</span><span>${o.ends[1]}</span></div>` : ''}
  </div>`;
}
function switchHtml(id: string, label: string, help?: string): string {
  // label の相手は、書かないと中で最初の押せる物 = 先に在る「?」になり、名前やつまみを押しても切り替わらない
  return `<label class="switch" data-f="${id}"${help ? ` for="ct-sw-${id}"` : ''}><span class="switch-text"><span class="label-text">${esc(label)}${help ? `<span data-help="${esc(help)}" data-hl="${esc(label)}"></span>` : ''}</span></span><input type="checkbox" role="switch"${help ? ` id="ct-sw-${id}"` : ''} data-k="${id}" /><span class="track" aria-hidden="true"></span></label>`;
}
function segHtml(id: string, label: string, opts: [string, string][]): string {
  return `<div class="field" data-f="${id}"><div class="label"><span class="label-text">${esc(label)}</span></div><div class="seg" role="radiogroup" aria-label="${esc(label)}" data-seg="${id}">${opts.map(([v, t]) => `<button type="button" role="radio" aria-checked="false" data-v="${v}">${t}</button>`).join('')}</div></div>`;
}
const methodBtn = (id: string, title: string, sub: string, attr: string) =>
  `<button type="button" role="radio" aria-checked="false" ${attr}="${id}"><span class="rs-mode-name">${title}</span><span class="rs-mode-sub">${sub}</span></button>`;

export function createCutoutPanel(host: CutoutHost): CutoutPanel {
  const root = host.root;
  const S: CutoutSettings = loadSettings(typeof localStorage === 'undefined' ? null : localStorage);
  S.refineOpen = S.refineOpen !== false;

  root.innerHTML = `<div class="ct-root">
    <div class="ct-body" data-r="body" hidden>
      <div class="seg ct-task" role="radiogroup" aria-label="作業" data-seg="task">
        <button type="button" role="radio" aria-checked="false" data-v="bg">背景を除く</button>
        <button type="button" role="radio" aria-checked="false" data-v="line">線画を取り出す</button>
      </div>

      <div class="ct-block" data-r="bg-box">
        <div class="presets rs-modes ct-modes" role="radiogroup" aria-label="方法" data-r="methods">
          ${(['ai', 'border', 'pick'] as CutoutMethod[]).map((m) => methodBtn(m, CUTOUT_METHOD_META[m].title, m === 'pick' ? 'クリックで指定' : CUTOUT_METHOD_META[m].sub, 'data-m')).join('')}
        </div>
        <div class="ct-set" data-for="ai">
          <button type="button" class="btn btn-secondary btn-block" data-act="ai-run">切り抜く</button>
          <p class="ct-note is-warn" data-r="ai-down" hidden>AI サーバに繋がりません</p>
        </div>
        <div class="ct-set" data-for="border">
          ${rangeHtml('b-tol', '範囲', 0, 100, 1, { help: '縁の色からどれだけ離れた色まで除くか' })}
          ${switchHtml('b-con', 'つながった所だけ', 'OFF にすると絵の中の同じ色も除く')}
        </div>
        <div class="ct-set" data-for="pick">
          <div class="ct-pick">
            <p class="ct-hint" data-r="pick-hint">絵をクリックして色を選ぶ</p>
            <div class="ct-dots" data-r="dots" aria-label="選んだ色"></div>
          </div>
          ${rangeHtml('p-tol', '範囲', 0, 100, 1, { help: '選んだ色からどれだけ離れた色まで除くか' })}
          ${switchHtml('p-con', 'つながった所だけ', 'OFF にすると絵の中の同じ色も除く')}
        </div>
        <p class="ct-note" data-r="note" aria-live="polite"><span class="spinner ct-spin" data-r="spin" role="status" aria-label="計算中" hidden></span><span data-r="note-text"></span></p>

        <details class="section ct-sec" data-r="refine-d">
          <summary><span>仕上げ</span>${CHEV}</summary>
          <div class="section-body ct-sec-body">
            ${rangeHtml('r-shift', '縁', -5, 5, 1, { ends: ['縮める', '広げる'] })}
            ${rangeHtml('r-feather', 'ぼかし', 0, 5, 0.5)}
            ${switchHtml('r-defringe', '縁の色のにじみを取る')}
          </div>
        </details>

        <details class="section ct-sec" data-r="brush-d">
          <summary data-r="brush-sum"><span>ブラシで直す</span><span class="summary-value" data-r="brush-count"></span>${CHEV}</summary>
          <div class="section-body ct-sec-body">
            <div class="field">
              <div class="label"><span class="label-text">ブラシ<span data-help="X で「消す」「戻す」を切り替え・[ ] で太さを 4 ずつ変更。Space+ドラッグで絵を動かせます" data-hl="ブラシ"></span></span></div>
              <div class="seg" role="radiogroup" aria-label="ブラシ" data-seg="br-mode">
                <button type="button" role="radio" aria-checked="false" data-v="erase">消す</button>
                <button type="button" role="radio" aria-checked="false" data-v="restore">戻す</button>
              </div>
            </div>
            ${rangeHtml('br-size', '太さ', 1, 200, 1)}
            ${rangeHtml('br-hard', '硬さ', 0, 100, 1)}
            <div class="ct-row">
              <button type="button" class="btn btn-ghost btn-sm" data-act="stroke-undo">1 筆戻す</button>
              <button type="button" class="btn btn-ghost btn-sm" data-act="stroke-clear">すべて消す</button>
            </div>
          </div>
        </details>
      </div>

      <div class="ct-block" data-r="line-box" hidden>
        <div class="presets rs-modes ct-modes" role="radiogroup" aria-label="取り出す線" data-r="sources">
          ${(['inner', 'outer', 'both'] as LineSource[]).map((m) => methodBtn(m, LINE_SOURCE_META[m].title, LINE_SOURCE_META[m].sub, 'data-s')).join('')}
        </div>
        <div class="field" data-f="l-light">
          <label class="label" for="ct-l-light"><span class="label-text">線の濃さ</span><output data-o="l-light"></output></label>
          <div class="ct-auto-row">
            <input type="range" id="ct-l-light" data-k="l-light" min="0" max="100" step="1" />
            <label class="switch ct-auto"><span class="switch-text">自動</span><input type="checkbox" role="switch" data-k="l-light-auto" aria-label="線の濃さを自動にする" /><span class="track" aria-hidden="true"></span></label>
          </div>
        </div>
        <div class="field" data-f="l-width">
          <label class="label" for="ct-l-width"><span class="label-text">線の太さまで<span data-help="これより太い黒い面は線にしない" data-hl="線の太さまで"></span></span><output data-o="l-width"></output></label>
          <div class="ct-auto-row">
            <input type="range" id="ct-l-width" data-k="l-width" min="1" max="40" step="1" />
            <label class="switch ct-auto"><span class="switch-text">自動</span><input type="checkbox" role="switch" data-k="l-width-auto" aria-label="線の太さを自動にする" /><span class="track" aria-hidden="true"></span></label>
          </div>
        </div>
        ${rangeHtml('l-thick', '太さの調整', -3, 3, 1, { ends: ['細く', '太く'] })}
        ${rangeHtml('l-gap', '途切れをつなぐ', 0, 6, 1)}
        <div class="field" data-f="l-color">
          <div class="label"><span class="label-text">線の色</span></div>
          <div class="seg" role="radiogroup" aria-label="線の色" data-seg="l-color">
            <button type="button" role="radio" aria-checked="false" data-v="original">元の色</button>
            <button type="button" role="radio" aria-checked="false" data-v="black">黒</button>
            <button type="button" role="radio" aria-checked="false" data-v="custom">色…</button>
          </div>
          <div class="ct-color" data-r="color-row" hidden>
            <input type="color" data-k="l-color-pick" aria-label="線の色" />
            <input type="text" class="ct-hex" data-k="l-color-hex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="線の色の HEX" />
          </div>
        </div>
        ${segHtml('l-bg', '背景', [['transparent', '透明'], ['white', '白']])}
        ${rangeHtml('l-outline', '輪郭の太さ', 1, 12, 1)}
        <p class="ct-note" data-r="line-note" aria-live="polite"><span class="spinner ct-spin" data-r="line-spin" role="status" aria-label="計算中" hidden></span><span data-r="line-note-text"></span><span class="ct-low" data-r="low-help" hidden><span data-help="線が少ないときは「線の濃さ」を上げるか「両方」を試してください" data-hl="線が少ないとき"></span></span></p>
      </div>

      <div class="rs-dock ct-dock" data-r="dock">
        <div class="ct-using" data-r="using" hidden>
          <span class="ct-using-text" data-r="using-text"></span>
          <button type="button" class="btn btn-secondary btn-sm" data-act="revert">元に戻す</button>
        </div>
        <button type="button" class="btn btn-primary btn-block rs-go" data-act="use" data-r="use">この結果を使う</button>
        <div class="ct-save">
          <button type="button" class="btn btn-ghost btn-sm" data-act="save-png">PNG で保存</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="save-svg" data-r="save-svg" hidden>SVG で保存</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="save-psd" data-r="save-psd" hidden>PSD で保存</button>
        </div>
      </div>
    </div>
  </div>`;
  // 画像が無いあいだは欄を空に戻す（:empty）。シェルの「画像を開くと使えます」だけが出る。
  const ctRoot = root.firstElementChild as HTMLElement;

  const $ = <T extends HTMLElement = HTMLElement>(k: string) => ctRoot.querySelector<T>(`[data-r="${k}"]`)!;
  const el = {
    body: $('body'), bgBox: $('bg-box'), lineBox: $('line-box'), methods: $('methods'), sources: $('sources'),
    note: $('note'), noteText: $('note-text'), spin: $('spin'), lineNote: $('line-note'), lineNoteText: $('line-note-text'), lowHelp: $('low-help'), aiDown: $('ai-down'), lineSpin: $('line-spin'),
    dots: $('dots'), pickHint: $('pick-hint'),
    refineD: $<HTMLDetailsElement>('refine-d'), brushD: $<HTMLDetailsElement>('brush-d'), brushSum: $('brush-sum'), brushCount: $('brush-count'),
    colorRow: $('color-row'), using: $('using'), usingText: $('using-text'), use: $<HTMLButtonElement>('use'),
    saveSvg: $<HTMLButtonElement>('save-svg'), savePsd: $<HTMLButtonElement>('save-psd'),
  };
  const sets = [...ctRoot.querySelectorAll<HTMLElement>('[data-for]')];
  const input = <T extends HTMLElement = HTMLInputElement>(k: string) => ctRoot.querySelector<T>(`[data-k="${k}"]`)!;
  const outputOf = (k: string) => ctRoot.querySelector<HTMLOutputElement>(`[data-o="${k}"]`)!;
  const fieldOf = (k: string) => ctRoot.querySelector<HTMLElement>(`[data-f="${k}"]`)!;
  const segBtns = (id: string) => [...ctRoot.querySelectorAll<HTMLButtonElement>(`[data-seg="${id}"] button`)];

  // 「?」（スイッチの中の「?」は押しても入り切りしない）
  ctRoot.querySelectorAll<HTMLElement>('[data-help]').forEach((h, i) => {
    const wrap = makeHelp(h.dataset.help!, `${h.dataset.hl}の説明`, `ct-help-${i}`);
    h.replaceWith(wrap);
    wrap.addEventListener('click', (e) => e.preventDefault());
  });

  // ---- 状態 -----------------------------------------------------------------------------------
  let active = false;
  let disposed = false;
  let curInput: { image: RGBAImage; name: string } | null = null;
  let epoch = 0; // 入力の世代。古い返事・AI を捨てる
  let picks: RGB[] = [];
  let strokes: BrushStroke[] = [];
  const res: { bg: Result | null; line: Result | null } = { bg: null, line: null };
  let lineResolved: { maxLightness: number; maxWidth: number } | null = null;
  let aiOk = false;
  let healthChecked = false;
  let aiDown = false; // AI の方法のままサーバが落ちている（結果は残す）
  let healthBusy = false;
  let aiMask: Mask | null = null;
  let aiMs = 0;
  let aiCtl: AbortController | null = null;
  let aiError = '';
  let aiBusy = false;
  let method: CutoutMethod = 'border'; // 今効いている方法
  let dirtyKey = true;
  let used: { image: RGBAImage; task: Task } | null = null;
  let toolOwned = false;
  let timer = 0;
  let lineTimer = 0;
  let poll = 0;
  let healthTimer = 0;
  let sawApplied: StageResult | null = null;

  // ---- worker ---------------------------------------------------------------------------------
  let worker: Worker | null = null;
  let reqId = 0;
  let bgLatest = 0;
  let lineLatest = 0;
  let bgPending = 0;
  let linePending = 0;
  // worker への依頼は「実行中 1 つ + 待ち 1 つ（最新の設定で上書き）」。返事が来たら待ちを送る
  let bgBusy = false, bgQueued = false, lineBusy = false, lineQueued = false;
  const flushBg = () => { bgBusy = false; if (bgQueued) { bgQueued = false; runBg(); } };
  const flushLine = () => { lineBusy = false; if (lineQueued) { lineQueued = false; runLine(); } };
  const bgInfo = new Map<number, { epoch: number; strokes: number; method: CutoutMethod }>();
  const waiting = new Map<number, { res: (r: CutoutReply) => void; rej: (e: Error) => void }>();
  function getWorker(): Worker {
    if (worker) return worker;
    const w = new Worker(new URL('./cutout-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<CutoutReply>) => onReply(e.data);
    w.onerror = (e) => {
      for (const p of waiting.values()) p.rej(new Error(e.message || 'ワーカーのエラー'));
      waiting.clear();
      bgPending = linePending = 0;
      bgBusy = lineBusy = bgQueued = lineQueued = false;
      render();
      host.toast(`切り抜きの計算に失敗しました: ${e.message || 'ワーカーのエラー'}`, 'error', 6000);
      worker = null;
    };
    worker = w;
    return w;
  }
  const post = (m: CutoutRequest, transfer: Transferable[] = []) => getWorker().postMessage(m, transfer);
  const rawOf = (img: RGBAImage): RawImage => ({ data: img.data.slice().buffer as ArrayBuffer, width: img.width, height: img.height });
  const imgOf = (r: RawImage): RGBAImage => ({ data: new Uint8ClampedArray(r.data), width: r.width, height: r.height });

  function onReply(m: CutoutReply): void {
    if (disposed) return;
    if (m.type === 'ok' || m.type === 'psd') {
      const p = waiting.get(m.id);
      if (p) { waiting.delete(m.id); p.res(m); }
      return;
    }
    if (m.type === 'error') {
      const p = waiting.get(m.id);
      if (p) { waiting.delete(m.id); p.rej(new Error(m.message)); return; }
      if (bgInfo.has(m.id)) { bgInfo.delete(m.id); bgPending = Math.max(0, bgPending - 1); bgBusy = false; bgQueued = false; }
      else { linePending = Math.max(0, linePending - 1); lineBusy = false; lineQueued = false; }
      render();
      host.toast(`切り抜きの計算に失敗しました: ${m.message}`, 'error', 6000);
      return;
    }
    if (m.type === 'bg') {
      const info = bgInfo.get(m.id);
      bgInfo.delete(m.id);
      bgPending = Math.max(0, bgPending - 1);
      if (!info || info.epoch !== epoch || m.id !== bgLatest || info.method !== method) { render(); flushBg(); return; }
      if (!m.image) { res.bg = null; setBgNote(m.note, m.removed === 0 && !!m.note); }
      else {
        setBgNote('', false);
        const lowAi = info.method === 'ai' && m.kept < AI_LOW_KEPT;
        const warn = lowAi || (info.method !== 'ai' && m.removed === 0);
        const note = info.method === 'ai' ? (lowAi ? AI_LOW_TEXT : aiNote(m.kept, aiMs)) : remainNote(m.note, m.kept);
        res.bg = { image: imgOf(m.image), note, warn, kept: m.kept };
      }
      if (info.strokes === strokes.length) brush.settle(Infinity);
      afterResult();
      flushBg();
      return;
    }
    if (m.type === 'line') {
      linePending = Math.max(0, linePending - 1);
      if (m.id !== lineLatest) { render(); flushLine(); return; }
      lineResolved = m.resolved;
      res.line = { image: imgOf(m.image), note: m.note || coverageText(m.coverage), warn: !!m.note, coverage: m.coverage };
      afterResult();
      flushLine();
    }
  }
  let bgNoteOverride: { text: string; warn: boolean } | null = null;
  function setBgNote(text: string, warn: boolean): void { bgNoteOverride = text ? { text, warn } : null; }

  // ---- 中央の比較 -----------------------------------------------------------------------------
  let cmpBusy = false;
  let cmpDirty = false;
  function currentView(): CompareView | null {
    const r = S.task === 'bg' ? res.bg : res.line;
    if (!curInput) return null;
    if (!r) {
      // 自分の結果はまだ無いが、適用済みの切り抜きがある（外から適用した・戻ってきた）: 適用中の絵を見せる
      const ap = host.getApplied();
      return ap ? { before: curInput.image, after: ap.image, tagLeft: '元', tagRight: ap.label, labels: ['比較', '元', '結果'] } : null;
    }
    return { before: curInput.image, after: r.image, tagLeft: '元', tagRight: LABEL[S.task], labels: ['比較', '元', '結果'] };
  }
  function pushCompare(): void {
    if (!active) return;
    cmpDirty = true;
    if (cmpBusy) return;
    cmpBusy = true;
    void (async () => {
      try {
        while (cmpDirty && !disposed) {
          cmpDirty = false;
          try { await host.showCompare(currentView()); } catch { /* 無視 */ }
        }
      } finally { cmpBusy = false; }
    })();
  }
  function afterResult(): void {
    if (S.task === 'bg' && !res.bg && el.brushD.open) { el.brushD.open = false; }
    render();
    pushCompare();
    syncTool();
  }

  // ---- 計算の依頼 -----------------------------------------------------------------------------
  function scheduleBg(delay = DELAY_MS): void {
    clearTimeout(timer);
    timer = window.setTimeout(() => void runBg(), delay);
    render();
  }
  function scheduleLine(delay = DELAY_MS): void {
    clearTimeout(lineTimer);
    lineTimer = window.setTimeout(() => void runLine(), delay);
    render();
  }
  function runBg(): void {
    clearTimeout(timer);
    if (!curInput || disposed) return;
    if (method === 'ai') {
      if (!aiMask) { res.bg = null; render(); pushCompare(); return; }
    } else if (method === 'pick' && !picks.length) {
      res.bg = null;
      bgLatest = ++reqId; // 計算中の返事を捨てる
      setBgNote('', false);
      afterResult();
      return;
    }
    if (bgBusy) { bgQueued = true; render(); return; } // 実行中の返事を待つ。そのときの最新の設定で 1 回だけ送る
    bgBusy = true;
    const key = keyOptionsFor(S, method, picks);
    const id = ++reqId;
    bgLatest = id;
    bgPending++;
    bgInfo.set(id, { epoch, strokes: strokes.length, method });
    const useKey = method !== 'ai' && dirtyKey;
    if (useKey) dirtyKey = false;
    post({ type: 'bg', id, key, useKey, strokes: strokes.slice(), refine: { ...S.refine }, reach: reachFor(S.refine.shift) });
    render();
  }
  function runLine(): void {
    clearTimeout(lineTimer);
    if (!curInput || disposed) return;
    if (lineBusy) { lineQueued = true; render(); return; }
    lineBusy = true;
    const id = ++reqId;
    lineLatest = id;
    linePending++;
    post({ type: 'line', id, options: lineOptionsFor(S.line) });
    render();
  }
  function request(m: CutoutRequest, transfer: Transferable[] = []): Promise<CutoutReply> {
    return new Promise((res2, rej) => { waiting.set(m.id, { res: res2, rej }); post(m, transfer); });
  }

  /** 方法の変化（AI が使えなくなった等も含む）。結果を捨てて、その方法の結果を出し直す。 */
  function onMethodChanged(): void {
    aiCtl?.abort();
    clearTimeout(timer);
    res.bg = null;
    bgLatest = ++reqId;
    setBgNote('', false);
    aiError = '';
    if (method === 'ai') {
      if (aiMask) {
        const m = aiMask;
        const id = ++reqId;
        void request({ type: 'base', id, mask: { data: m.data.slice().buffer as ArrayBuffer, width: m.width, height: m.height } }).then(() => { if (method === 'ai') runBg(); });
      }
    } else {
      dirtyKey = true;
      if (method === 'border' || picks.length) scheduleBg(0);
    }
    if (el.brushD.open) el.brushD.open = false;
    afterResult();
  }

  /** 設定から今の方法を決める。変わっていたら true。 */
  function resolveMethod(): boolean {
    let m = effectiveMethod(S.method, aiOk);
    // 見えている結果・適用している物・利用者が選んだ AI は、サーバが落ちても勝手に「縁の色」へ替えない
    if (method === 'ai' && !aiOk && m !== 'ai' && (res.bg || host.getApplied() || S.method === 'ai')) m = 'ai';
    aiDown = m === 'ai' && !aiOk;
    if (m === method) return false;
    method = m;
    return true;
  }

  // ---- AI -------------------------------------------------------------------------------------
  async function runAi(): Promise<void> {
    if (aiBusy) { aiCtl?.abort(); return; }
    if (!curInput || !aiOk) return;
    const my = epoch;
    const ctl = new AbortController();
    aiCtl = ctl;
    aiBusy = true;
    aiError = '';
    host.setJob?.({ text: '切り抜き' });
    render();
    try {
      const r = await createMatteFn({ baseUrl: aiBaseUrl() })(curInput.image, ctl.signal);
      if (my !== epoch || disposed) return;
      aiMask = r.mask;
      aiMs = r.info.ms;
      const id = ++reqId;
      const m = r.mask;
      await request({ type: 'base', id, mask: { data: m.data.slice().buffer as ArrayBuffer, width: m.width, height: m.height } });
      if (my !== epoch || method !== 'ai') return;
      runBg();
    } catch (e) {
      if (my !== epoch || disposed) return;
      if (e instanceof CutoutError && e.code === 'cancelled') host.toast('中止しました');
      else {
        aiError = errorText(e);
        host.toast(aiError, 'error', 6000);
        if (e instanceof CutoutError && e.code === 'ai_unavailable') void checkHealth();
      }
    } finally {
      if (aiCtl === ctl) { aiCtl = null; aiBusy = false; host.setJob?.(null); }
      if (my === epoch) render();
    }
  }

  async function checkHealth(): Promise<void> {
    if (healthBusy || disposed) return;
    healthBusy = true;
    const was = aiOk;
    try {
      const h = await fetchHealth();
      aiOk = h.matte?.available === true;
    } catch {
      aiOk = false;
    } finally {
      healthBusy = false;
      healthChecked = true;
    }
    const changed = resolveMethod();
    if (changed && curInput) onMethodChanged();
    else if (curInput && !res.bg && method !== 'ai' && S.method === null) ensureAuto();
    if (was !== aiOk || changed) render();
  }

  /** 縁の色を既定で出す（AI が使えるか分かってから）。 */
  function ensureAuto(): void {
    if (!curInput || S.task !== 'bg' || res.bg || bgPending > 0 || method !== 'border') return;
    if (S.method === null && !healthChecked) return;
    scheduleBg(0);
  }

  // ---- 入力の追跡 -----------------------------------------------------------------------------
  function resetForInput(next: { image: RGBAImage; name: string } | null): void {
    epoch++;
    aiCtl?.abort();
    aiCtl = null;
    if (aiBusy) host.setJob?.(null);
    aiBusy = false;
    aiMask = null;
    aiError = '';
    clearTimeout(timer);
    clearTimeout(lineTimer);
    picks = [];
    strokes = clearStrokes();
    res.bg = null;
    res.line = null;
    lineResolved = null;
    bgLatest = lineLatest = ++reqId;
    bgPending = linePending = 0;
    bgInfo.clear();
    bgNoteOverride = null;
    used = null;
    dirtyKey = true;
    brush.clear();
    if (el.brushD.open) el.brushD.open = false;
    curInput = next;
    if (next) post({ type: 'input', id: ++reqId, image: rawImage(next.image) });
    resolveMethod();
    if (active) void host.showCompare(null);
  }
  const rawImage = (img: RGBAImage): RawImage => rawOf(img);

  function refreshInput(): void {
    const next = host.getInput();
    if (next?.image !== curInput?.image) {
      resetForInput(next);
      if (next) {
        if (S.task === 'line') scheduleLine(0);
        else ensureAuto();
      }
      render();
      syncTool();
    } else if (next && curInput && next.name !== curInput.name) curInput = next;
    // 外で適用が外れた（履歴・復元・レイヤー）
    const ap = host.getApplied();
    if (ap !== sawApplied) { sawApplied = ap; render(); }
  }

  // ---- 中央の道具 -----------------------------------------------------------------------------
  const brush: Brush = createBrush({
    viewer: host.viewer,
    viewport: host.viewport,
    settings: () => ({ mode: S.brush.mode, size: S.brush.size, hardness: S.brush.hardness }),
    onStroke: (s) => {
      strokes = addStroke(strokes, s);
      clearTimeout(timer);
      runBg();
      render();
    },
    onKey: (k) => {
      if (k.mode) S.brush.mode = k.mode;
      if (k.size !== undefined) S.brush.size = k.size;
      persist();
      render();
      brush.redraw();
    },
  });
  const pickTool = createPickTool((pt) => {
    if (!curInput) return;
    const { width: w, height: h, data } = curInput.image;
    const x = Math.floor(pt.x), y = Math.floor(pt.y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    if (data[o + 3] < 128) { host.toast('そこは透明です。色のある所を押してください'); return; }
    const c = { r: data[o], g: data[o + 1], b: data[o + 2] };
    if (picks.some((p) => p.r === c.r && p.g === c.g && p.b === c.b)) return;
    if (picks.length >= MAX_PICKS) { host.toast(`選べる色は ${MAX_PICKS} つまでです。丸の × で外してください`); return; }
    picks = [...picks, c];
    dirtyKey = true;
    scheduleBg(0);
  });
  /** 中央の道具を、今の状態に合わせて付け替える。付けた物がなければ外す（ほかの画面に道具を残さない）。 */
  function syncTool(): void {
    const brushOn = active && !!curInput && S.task === 'bg' && el.brushD.open && !!res.bg;
    const pickOn = active && !!curInput && S.task === 'bg' && method === 'pick' && !brushOn;
    brush.setKeys(brushOn);
    if (brushOn) { host.viewer.setTool(brush.tool); toolOwned = true; }
    else if (pickOn) { host.viewer.setTool(pickTool); toolOwned = true; brush.clear(); }
    else {
      if (toolOwned) { host.viewer.setTool(null); toolOwned = false; }
      brush.clear();
    }
  }

  // ---- 描画 -----------------------------------------------------------------------------------
  const persist = () => saveSettings(typeof localStorage === 'undefined' ? null : localStorage, S);
  const setRange = (k: string, v: number, text: string) => {
    const i = input(k);
    if (document.activeElement !== i || i.value !== String(v)) i.value = String(v);
    const min = Number(i.min), max = Number(i.max);
    i.style.setProperty('--fill', `${((v - min) / (max - min)) * 100}%`);
    outputOf(k).textContent = text;
  };
  const sgn = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');
  const noteHtml = (box: HTMLElement, textEl: HTMLElement, text: string, warn: boolean) => {
    textEl.textContent = text;
    box.classList.toggle('is-warn', warn);
    box.classList.toggle('is-empty', !text);
  };
  function usingNow(): boolean {
    const ap = host.getApplied();
    return !!ap && !!used && ap.image === used.image;
  }

  function render(): void {
    if (disposed) return;
    const has = !!curInput;
    if (!has) { ctRoot.remove(); return; }
    if (ctRoot.parentElement !== root) root.append(ctRoot);
    el.body.hidden = false;
    const bg = S.task === 'bg';
    segBtns('task').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === S.task)));
    el.bgBox.hidden = !bg;
    el.lineBox.hidden = bg;

    // 方法
    for (const b of el.methods.querySelectorAll<HTMLButtonElement>('button[data-m]')) {
      const m = b.dataset.m as CutoutMethod;
      b.setAttribute('aria-checked', String(m === method));
      const block = CUTOUT_METHOD_META[m].needsAi === true && !aiOk && aiAllowed(); // まだ見に行っていなければ押せる
      b.disabled = block;
      if (block) b.dataset.tip = NEED_SERVER; else delete b.dataset.tip;
    }
    for (const s of sets) s.hidden = s.dataset.for !== method;
    const aiBtn = ctRoot.querySelector<HTMLButtonElement>('[data-act="ai-run"]')!;
    aiBtn.textContent = aiBusy ? '中止' : aiMask ? '切り抜き直す' : '切り抜く';
    aiBtn.className = `btn ${aiBusy ? 'btn-secondary' : 'btn-secondary'} btn-block`;
    aiBtn.disabled = !aiBusy && !aiOk && aiAllowed();
    el.aiDown.hidden = !(aiDown && method === 'ai');
    // 範囲・つながった所
    setRange('b-tol', S.border.tolerance, String(S.border.tolerance));
    input('b-con').checked = S.border.contiguous;
    setRange('p-tol', S.pick.tolerance, String(S.pick.tolerance));
    input('p-con').checked = S.pick.contiguous;
    renderDots();
    // 一言
    const spinning = bgPending > 0 || bgQueued || aiBusy;
    el.spin.hidden = !spinning;
    let text = '', warn = false;
    if (aiBusy) text = 'AI が切り抜いています…';
    else if (aiError && method === 'ai') { text = aiError; warn = true; }
    else if (res.bg) { text = res.bg.note; warn = res.bg.warn; }
    else if (bgNoteOverride) { text = bgNoteOverride.text; warn = bgNoteOverride.warn; }
    noteHtml(el.note, el.noteText, text, warn);
    el.note.hidden = !text && !spinning;
    // 仕上げ
    setRange('r-shift', S.refine.shift, sgn(S.refine.shift));
    setRange('r-feather', S.refine.feather, S.refine.feather.toFixed(1));
    input('r-defringe').checked = S.refine.defringe;
    // ブラシ
    const canBrush = bg && !!res.bg;
    el.brushSum.setAttribute('aria-disabled', String(!canBrush));
    if (canBrush) delete el.brushSum.dataset.tip; else el.brushSum.dataset.tip = '結果が出ると使えます';
    el.brushCount.textContent = strokes.length ? strokeCountText(strokes.length) : '';
    segBtns('br-mode').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === S.brush.mode)));
    setRange('br-size', S.brush.size, `${S.brush.size} px`);
    setRange('br-hard', S.brush.hardness, `${S.brush.hardness}%`);
    ctRoot.querySelector<HTMLButtonElement>('[data-act="stroke-undo"]')!.disabled = strokes.length === 0;
    ctRoot.querySelector<HTMLButtonElement>('[data-act="stroke-clear"]')!.disabled = strokes.length === 0;

    // 線画
    for (const b of el.sources.querySelectorAll<HTMLButtonElement>('button[data-s]')) b.setAttribute('aria-checked', String(b.dataset.s === S.line.source));
    const L = S.line;
    const lightShown = L.lightAuto ? Math.round((lineResolved?.maxLightness ?? 0.35) * 100) : L.lightness;
    setRange('l-light', lightShown, lineResolved || !L.lightAuto ? String(lightShown) : '自動');
    input('l-light').disabled = L.lightAuto;
    input('l-light-auto').checked = L.lightAuto;
    const widthShown = L.widthAuto ? clamp(Math.round(lineResolved?.maxWidth ?? 8), 1, 40) : L.width;
    setRange('l-width', widthShown, L.widthAuto ? (lineResolved ? autoWidthText(lineResolved.maxWidth) : '自動') : `${L.width} px`);
    input('l-width').disabled = L.widthAuto;
    input('l-width-auto').checked = L.widthAuto;
    setRange('l-thick', L.thickness, sgn(L.thickness));
    setRange('l-gap', L.closeGaps, `${L.closeGaps} px`);
    segBtns('l-color').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === L.colorMode)));
    el.colorRow.hidden = L.colorMode !== 'custom';
    input('l-color-pick').value = L.customColor;
    if (document.activeElement !== input('l-color-hex')) input('l-color-hex').value = L.customColor;
    segBtns('l-bg').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === L.background)));
    setRange('l-outline', L.outlineWidth, `${L.outlineWidth} px`);
    fieldOf('l-outline').hidden = L.source === 'inner';
    const lr = res.line;
    el.lineSpin.hidden = linePending === 0 && !lineQueued;
    noteHtml(el.lineNote, el.lineNoteText, lr ? lr.note : '', !!lr && lr.warn);
    el.lineNote.hidden = !lr && linePending === 0 && !lineQueued;
    el.lowHelp.hidden = !(lr && lr.coverage !== undefined && lr.coverage > 0 && lr.coverage < LOW_COVERAGE); // 線が少ないときだけ「?」を出す

    // 下端
    const r = bg ? res.bg : res.line;
    const ap = host.getApplied();
    const using = usingNow();
    el.using.hidden = !ap;
    el.usingText.textContent = ap ? `${ap.label}を使っています` : '';
    const sameTask = using && used?.task === S.task;
    const changed = !!r && !(using && used?.image === r.image);
    el.use.hidden = !!ap && !changed && sameTask;
    const nothing = bg && !!res.bg && isNothingLeft(res.bg.kept ?? 1);
    el.use.disabled = !r || nothing;
    if (nothing) el.use.dataset.tip = '残っている所が無いので使えません'; else delete el.use.dataset.tip;
    el.use.textContent = ap && using ? (sameTask ? 'この結果に更新' : replaceLabel(S.task)) : 'この結果を使う';
    for (const b of ctRoot.querySelectorAll<HTMLButtonElement>('.ct-save button')) b.disabled = !r;
    el.saveSvg.hidden = bg;
    el.savePsd.hidden = bg;
    el.saveSvg.textContent = saving === 'svg' ? 'SVG を作成中…' : 'SVG で保存';
    el.savePsd.textContent = saving === 'psd' ? 'PSD を作成中…' : 'PSD で保存';
    if (saving) for (const b of ctRoot.querySelectorAll<HTMLButtonElement>('.ct-save button')) b.disabled = true;
    host.changed?.();
  }
  /** 今の作業で使える結果（消えて何も残っていない物は除く）。 */
  function usable(): Result | null {
    const r = S.task === 'bg' ? res.bg : res.line;
    return r && !(S.task === 'bg' && isNothingLeft(r.kept ?? 1)) ? r : null;
  }

  function renderDots(): void {
    el.dots.replaceChildren(...picks.map((c, i) => {
      const hex = rgbToHex(c);
      const d = document.createElement('span');
      d.className = 'ct-dot';
      d.style.setProperty('--c', hex);
      d.title = hex;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'ct-dot-x';
      x.textContent = '×';
      x.dataset.x = String(i);
      x.setAttribute('aria-label', `${hex} を外す`);
      d.append(x);
      return d;
    }));
    el.dots.hidden = picks.length === 0;
    el.pickHint.textContent = picks.length >= MAX_PICKS ? `${MAX_PICKS} 色まで選べます` : picks.length ? '続けてクリックすると色を足せます' : '絵をクリックして色を選ぶ';
  }

  // ---- 操作 -----------------------------------------------------------------------------------
  function setRangeSetting(k: string, v: number): void {
    switch (k) {
      case 'b-tol': S.border.tolerance = v; dirtyKey = true; scheduleBg(); break;
      case 'p-tol': S.pick.tolerance = v; dirtyKey = true; scheduleBg(); break;
      case 'r-shift': S.refine.shift = v; scheduleBg(); break;
      case 'r-feather': S.refine.feather = v; scheduleBg(); break;
      case 'br-size': S.brush.size = v; brush.redraw(); break;
      case 'br-hard': S.brush.hardness = v; break;
      case 'l-light': S.line.lightness = v; delete S.line.lightExact; scheduleLine(); break;
      case 'l-width': S.line.width = v; delete S.line.widthExact; scheduleLine(); break;
      case 'l-thick': S.line.thickness = v; scheduleLine(); break;
      case 'l-gap': S.line.closeGaps = v; scheduleLine(); break;
      case 'l-outline': S.line.outlineWidth = v; scheduleLine(); break;
    }
    persist();
    render();
  }
  function setSwitch(k: string, on: boolean): void {
    switch (k) {
      case 'b-con': S.border.contiguous = on; dirtyKey = true; scheduleBg(); break;
      case 'p-con': S.pick.contiguous = on; dirtyKey = true; scheduleBg(); break;
      case 'r-defringe': S.refine.defringe = on; scheduleBg(); break;
      case 'l-light-auto': S.line = on ? { ...S.line, lightAuto: true } : leaveAuto(S.line, 'light', lineResolved); scheduleLine(0); break;
      case 'l-width-auto': S.line = on ? { ...S.line, widthAuto: true } : leaveAuto(S.line, 'width', lineResolved); scheduleLine(0); break;
    }
    persist();
    render();
  }
  function setTask(t: Task): void {
    if (S.task === t) return;
    S.task = t;
    persist();
    if (active) applyBackdrop();
    if (el.brushD.open) el.brushD.open = false;
    if (t === 'line' && !res.line) scheduleLine(0);
    else if (t === 'bg' && !res.bg && !bgPending) ensureAuto();
    render();
    pushCompare();
    syncTool();
  }
  function setMethod(m: CutoutMethod): void {
    if (CUTOUT_METHOD_META[m].needsAi && !aiOk) {
      if (!aiAllowed()) { askAi(); void checkHealth().then(() => { render(); setMethod(m); }); }
      return;
    }
    S.method = m;
    persist();
    if (resolveMethod()) onMethodChanged();
    render();
    syncTool();
  }

  // ---- 下地: 「背景を除く」と「線画を取り出す」で別々に覚える（#bg-mode は main.ts の共有部品なので、押して合わせる） ----
  const curBackdrop = (): Backdrop => (BACKDROPS.includes(host.viewport.dataset.bg as Backdrop) ? (host.viewport.dataset.bg as Backdrop) : 'checker');
  let enteredBackdrop: Backdrop = 'checker';
  let lastBackdrop: Backdrop = 'checker';
  let backdropTouched = false;
  let backdropObs: MutationObserver | null = null;
  // 同じ下地をもう一度押した（値が変わらない）ときも「自分で選んだ」に数える。applyBackdrop の自動の click は lastBackdrop を先に合わせているので除ける。
  const onBackdropClick = (e: Event) => {
    const b = (e.target as Element | null)?.closest?.('#bg-mode [role="radio"]') as HTMLElement | null;
    if (!b || !active) return;
    const v = b.dataset.value as Backdrop;
    if (!BACKDROPS.includes(v) || autoClicking) return;
    backdropTouched = true; lastBackdrop = v; S.backdrop[S.task] = v; persist();
  };
  let autoClicking = false;
  function applyBackdrop(): void {
    const want = S.backdrop[S.task] ?? enteredBackdrop;
    lastBackdrop = want;
    backdropTouched = false;
    if (curBackdrop() === want) return;
    clickBackdrop(want);
  }
  function clickBackdrop(v: Backdrop): void {
    autoClicking = true;
    try { document.querySelector<HTMLButtonElement>(`#bg-mode [role="radio"][data-value="${v}"]`)?.click(); } finally { autoClicking = false; }
  }
  function watchBackdrop(on: boolean): void {
    backdropObs?.disconnect();
    backdropObs = null;
    document.removeEventListener('click', onBackdropClick, true);
    if (!on) return;
    enteredBackdrop = curBackdrop();
    lastBackdrop = enteredBackdrop;
    backdropObs = new MutationObserver(() => {
      const v = curBackdrop();
      if (v === lastBackdrop) return;
      lastBackdrop = v; backdropTouched = true; // 自分で押した（applyBackdrop の分は lastBackdrop が先に合っている）
      S.backdrop[S.task] = v;
      persist();
    });
    backdropObs.observe(host.viewport, { attributes: true, attributeFilter: ['data-bg'] });
    document.addEventListener('click', onBackdropClick, true);
    applyBackdrop();
  }

  async function doUse(): Promise<void> {
    const r = S.task === 'bg' ? res.bg : res.line;
    if (!r || !curInput) return;
    const my = epoch;
    declined = null;
    used = { image: r.image, task: S.task };
    await host.apply({ image: r.image, label: LABEL[S.task], detail: S.task === 'bg' ? CUTOUT_METHOD_META[method].title : '線画を取り出す' });
    if (my !== epoch) return;
    sawApplied = host.getApplied();
    render();
  }
  /** 「元に戻す」を押したときの結果（同じ結果を、次の画面へ勝手に持っていかない）。 */
  let declined: RGBAImage | null = null;
  async function doRevert(): Promise<void> {
    declined = usable()?.image ?? null;
    await host.apply(null);
    used = null;
    sawApplied = host.getApplied();
    render();
  }

  let saving: 'png' | 'svg' | 'psd' | null = null;
  async function save(kind: 'png' | 'svg' | 'psd'): Promise<void> {
    const r = S.task === 'bg' ? res.bg : res.line;
    if (!r || !curInput || saving) return;
    const my = epoch;
    const what: SaveKind = S.task === 'bg' ? 'cutout' : 'lineart';
    const name = curInput.name;
    saving = kind;
    render();
    try {
      if (kind === 'png') {
        host.save(await encodePng(r.image), cutoutFileName(name, what, 'png'));
      } else if (kind === 'psd') {
        const id = ++reqId;
        const m = await request({
          type: 'psd', id, width: r.image.width, height: r.image.height,
          layers: [{ name: '線画', image: rawOf(r.image) }, { name: '元の絵', image: rawOf(curInput.image) }],
        });
        if (m.type === 'psd') host.save(new Blob([m.bytes], { type: 'image/vnd.adobe.photoshop' }), cutoutFileName(name, what, 'psd'));
      } else {
        host.save(new Blob([await toSvg(r.image, S)], { type: 'image/svg+xml' }), cutoutFileName(name, what, 'svg'));
      }
    } catch (e) {
      if (my === epoch) host.toast(`保存に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
    } finally {
      saving = null;
      render();
    }
  }

  // ---- イベント -------------------------------------------------------------------------------
  root.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    const k = t.dataset.k;
    if (!k) return;
    if (t.type === 'range') setRangeSetting(k, Number(t.value));
    else if (k === 'l-color-pick') { S.line.customColor = t.value; persist(); scheduleLine(); render(); }
    else if (k === 'l-color-hex') {
      const h = normalizeHex(t.value);
      t.classList.toggle('is-bad', !h && t.value !== '');
      if (h) { S.line.customColor = h; persist(); scheduleLine(); input('l-color-pick').value = h; }
    }
  });
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const k = t.dataset.k;
    if (!k) return;
    if (t.type === 'checkbox') setSwitch(k, t.checked);
    else if (k === 'l-color-hex') { t.classList.remove('is-bad'); render(); }
  });
  el.refineD.open = S.refineOpen;
  el.refineD.addEventListener('toggle', () => { S.refineOpen = el.refineD.open; persist(); });
  el.brushD.addEventListener('toggle', () => {
    if (el.brushD.open && !(S.task === 'bg' && res.bg)) el.brushD.open = false;
    syncTool();
  });
  el.brushSum.addEventListener('click', (e) => { if (!el.brushD.open && !(S.task === 'bg' && res.bg)) e.preventDefault(); });
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const x = t.closest<HTMLElement>('.ct-dot-x');
    if (x) {
      picks = picks.filter((_, i) => i !== Number(x.dataset.x));
      dirtyKey = true;
      scheduleBg(0);
      return;
    }
    const seg = t.closest<HTMLButtonElement>('[data-seg] button');
    if (seg && !seg.disabled) {
      const id = seg.closest<HTMLElement>('[data-seg]')!.dataset.seg;
      const v = seg.dataset.v!;
      if (id === 'task') setTask(v as Task);
      else if (id === 'br-mode') { S.brush.mode = v === 'restore' ? 'restore' : 'erase'; persist(); render(); }
      else if (id === 'l-color') { S.line.colorMode = v as typeof S.line.colorMode; persist(); scheduleLine(0); render(); }
      else if (id === 'l-bg') { S.line.background = v === 'white' ? 'white' : 'transparent'; persist(); scheduleLine(0); render(); }
      return;
    }
    const mb = t.closest<HTMLButtonElement>('button[data-m]');
    if (mb) { if (!mb.disabled) setMethod(mb.dataset.m as CutoutMethod); return; }
    const sb = t.closest<HTMLButtonElement>('button[data-s]');
    if (sb) { S.line.source = sb.dataset.s as LineSource; persist(); scheduleLine(0); render(); return; }
    const b = t.closest<HTMLButtonElement>('button[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'ai-run': void runAi(); break;
      case 'stroke-undo': strokes = undoStroke(strokes); brush.clear(); runBg(); render(); break;
      case 'stroke-clear': strokes = clearStrokes(); brush.clear(); runBg(); render(); break;
      case 'use': void doUse(); break;
      case 'revert': void doRevert(); break;
      case 'save-png': void save('png'); break;
      case 'save-svg': void save('svg'); break;
      case 'save-psd': void save('psd'); break;
    }
  });
  // Esc で AI を中止（ほかの Esc の持ち主がいないとき）
  const onEsc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !active || !aiBusy || e.defaultPrevented) return;
    if (document.querySelector('dialog[open], .about-pop:not([hidden]), .help-wrap.open')) return;
    e.preventDefault();
    aiCtl?.abort();
  };
  document.addEventListener('keydown', onEsc);
  // Ctrl+Z: 切り抜きを開いていて筆があるとき、1 筆戻す（入力欄にいるときは効かせない・ほかの Ctrl+Z より先に受ける）
  const onUndoKey = (e: KeyboardEvent) => {
    if (!active || disposed || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
    if (S.task !== 'bg' || strokes.length === 0) return;
    if (e.target instanceof Element && e.target.closest('input:not([type="range"]):not([type="checkbox"]), textarea, select, [contenteditable]')) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    strokes = undoStroke(strokes); brush.clear(); runBg(); render();
  };
  window.addEventListener('keydown', onUndoKey, true);

  // ---- 外とのやりとり -------------------------------------------------------------------------
  resolveMethod();
  render();
  return {
    settings: () => ({ settings: structuredClone(S), method }),
    apply(v) {
      if (disposed || aiBusy) return false;
      const lineChanged = JSON.stringify(S.line) !== JSON.stringify(v.line);
      const taskChanged = S.task !== v.task;
      S.border = { ...v.border };
      S.pick = { ...v.pick };
      S.refine = { ...v.refine };
      S.line = { ...v.line };
      S.method = v.method;
      dirtyKey = true;
      if (lineChanged) { res.line = null; lineLatest = ++reqId; } // 古い設定の線画は捨てる（開き直したとき・切り替えたときに計算し直す）
      if (resolveMethod()) onMethodChanged();
      else if (method !== 'ai') scheduleBg(0);
      else if (aiMask) runBg();
      if (taskChanged) setTask(v.task);
      else if (S.task === 'line') scheduleLine(0);
      persist();
      render();
      return true;
    },
    ready() {
      const r = usable();
      return curInput && r && r.image !== declined ? S.task : null;
    },
    async use() { if (usable() && !(usingNow() && used?.image === usable()!.image)) await doUse(); },
    savePng() { if (!usable()) return false; void save('png'); return true; },
    setActive(on) {
      if (on === active || disposed) return;
      active = on;
      if (on) {
        watchBackdrop(true);
        refreshInput();
        void checkHealth();
        healthTimer = window.setInterval(() => { if (!document.hidden) void checkHealth(); }, HEALTH_MS);
        poll = window.setInterval(refreshInput, POLL_MS);
        render();
        pushCompare();
        syncTool();
        if (curInput) { if (S.task === 'line' && !res.line && !linePending) scheduleLine(0); else ensureAuto(); }
      } else {
        clearInterval(healthTimer);
        clearInterval(poll);
        healthTimer = poll = 0;
        syncTool(); // active が false なので道具を外す
        brush.clear();
        // 切り抜きが自動で合わせた下地は、出るときに入った時の下地へ戻す（自分で選び直した分はそのまま）
        const restore = !backdropTouched && curBackdrop() !== enteredBackdrop;
        watchBackdrop(false);
        if (restore) clickBackdrop(enteredBackdrop);
      }
    },
    dispose() {
      disposed = true;
      active = false;
      watchBackdrop(false);
      clearInterval(healthTimer);
      clearInterval(poll);
      clearTimeout(timer);
      clearTimeout(lineTimer);
      aiCtl?.abort();
      if (aiBusy) host.setJob?.(null);
      document.removeEventListener('keydown', onEsc);
      window.removeEventListener('keydown', onUndoKey, true);
      if (toolOwned) host.viewer.setTool(null);
      brush.dispose();
      worker?.terminate();
      worker = null;
    },
  };
}

// ---- 線画の SVG ---------------------------------------------------------------------------------
/** 線画の絵を 2 色前後でベクター化して SVG にする（ベクター化は専用の worker で。終わったら捨てる）。 */
function toSvg(img: RGBAImage, s: CutoutSettings): Promise<string> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
    const done = () => w.terminate();
    w.onmessage = (e: MessageEvent<JobMessage>) => {
      const m = e.data;
      if (m.type === 'done') {
        done();
        try { resolve(toSVG(m.vector, { gapFiller: false })); } catch (err) { reject(err); }
      } else if (m.type === 'error') { done(); reject(new Error(m.message)); }
    };
    w.onerror = (e) => { done(); reject(new Error(e.message || 'ワーカーのエラー')); };
    const data = img.data.slice().buffer as ArrayBuffer;
    const job: VectorizeJob = {
      type: 'vectorize', id: 1, data, width: img.width, height: img.height, srcW: img.width, srcH: img.height,
      opts: { ...DEFAULT_OPTIONS, colors: s.line.colorMode === 'original' ? 6 : 2, upscale: Math.max(img.width, img.height) > 1600 ? 1 : 0, removeBackground: false },
    };
    w.postMessage(job, [data]);
  });
}
