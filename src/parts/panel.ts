// 08 パーツ（#parts-panel の中身）。仕様: docs/assetmaker/p67-ui-spec.md §1
//   名前の札でパーツを足す → 選び方（AI・色の面・ブラシ・囲む）で絵の上を選ぶ → 色分けで確かめる → 書き出し／レイヤーとして開く。
// 重い計算は全部 parts-worker.ts（番号で返事を照合する）。AI の呼び出しだけ主スレッドの fetch（client.ts）。
import { encodePng } from '../decode.ts';
import type { RGBAImage } from '../core/types.ts';
import { createBrush } from '../cutout/brush.ts';
import { makeHelp } from '../help.ts';
import { noteAi, toolName } from '../delivery/ai-log.ts';
import { aiAllowed, aiBaseUrl, askAi, health as fetchHealth } from '../restore/client.ts';
import type { RigSource, RigSourceLayer } from '../rig/types.ts';
import { attachFor } from '../see-through/names.ts';
import type { StageApi } from '../shell/stage.ts';
import { zipStore } from '../util/zip.ts';
import type { Viewer, ViewerTool } from '../viewer.ts';
import { createAutosplitDialog } from './autosplit-dialog.ts';
import { autoSegment, openSession, predict } from './client.ts';
import { createModelsDialog, type ModelsDialog } from './models-dialog.ts';
import './parts.css';
import { labelsToCandidates } from './select.ts';
import {
  AUTO_DEFAULT, PARTS_MAX, PARTS_MAX_PIXELS, PART_KINDS, PART_KIND_META, PART_TOOL_META, PartsError,
  type PartInfo, type PartKind, type PartTool, type PartsReply, type PartsRequest, type PartsSnapshot, type PartsState, type SegmentSession,
} from './types.ts';
import {
  aiStateFromHealth, aiTip, candidateOverlay, candidateText, chipAction, clamp, effectiveTool, exportSummary, grayFromRgba,
  hexRgb, isCandidate, isEmptyPart, loadSettings, opOf, partPngName, polyArea, progressLine, pushLassoPoint, restText, safeFileName, sameBytes,
  saveSettings, shareText, stem, stepBrush, stepChoice, summaryLine, tooLarge, uniqueName, zipName,
  type AiState, type Op, type PartsUiSettings,
} from './ui-model.ts';

export interface PartsHost {
  root: HTMLElement;
  viewer: Viewer;
  viewport: HTMLElement;
  stage: Pick<StageApi, 'getWorkingImage' | 'onWorkingImageChange' | 'setOverlay' | 'vectorizeToSvg' | 'openPsdInLayers'>;
  /** タブの印（パーツが 1 つでもあれば ●）。 */
  setBadge(text: string | null): void;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 「10 アニメで動かす」（main.ts が 10 へ移って取り込ませる）。無ければボタンは出さない。 */
  sendToRig?(): void;
  /** 切り抜きの画面へ（自動のパーツ分けの前に、背景を消す）。 */
  toCutout?(): void;
  /** パーツの状態が変わった（控えを書く側が見る。閉じる前の確認も呼ぶ側がする）。 */
  changed(): void;
}
export interface PartsPanel {
  setActive(on: boolean): void;
  hasParts(): boolean;
  /** 「書き出す」の窓を開く。 */
  openExport(): void;
  /** 「レイヤーとして開く」の確かめを出す。 */
  openLayers(): void;
  /** 「AI で全部分ける」の窓を開く。guide = 自分で選んで分ける道も出す（パーツが無いときだけ開く）。 */
  openAutosplit(guide?: boolean): Promise<void>;
  /** 10 アニメへ渡す元（書き出しと同じ切り方: 重なりは手前が勝つ・非表示のパーツも hidden: true で含む）。パーツが無ければ null。 */
  getRigSource(): Promise<RigSource | null>;
  /** 作品ファイル・控えに入れる今の状態（マスクごと）。パーツが無ければ null。 */
  saveState(): Promise<{ state: PartsState; activeId: string | null } | null>;
  /** 作品ファイル・控えから戻す。今の作業画像と大きさが合わなければ false。 */
  loadState(state: PartsState, active: string | null): Promise<boolean>;
  dispose(): void;
}

type Req = PartsRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
interface Waiter { res: (r: PartsReply) => void; rej: (e: Error) => void; onProgress?: (done: number, total: number, label: string) => void; epoch: number }
interface Box { x0: number; y0: number; x1: number; y1: number }
interface Candidate {
  points: { x: number; y: number; positive: boolean }[]; box: Box | null; mask: Uint8Array | null; ms: number | null; order: ('p' | 'b')[];
  /** 利用者が「狭く／広く」で選んだ番号。null = サーバに任せる（点・箱を足したら null に戻る）。 */
  want: number | null;
  /** 今出ている結果の番号と、選べる数（結果が出るまで 0 / 1）。 */
  choice: number; choices: number;
}
const newCand = (): Candidate => ({ points: [], box: null, mask: null, ms: null, order: [], want: null, choice: 0, choices: 1 });

const KEEP_NOTE = '絵が変わりました。パーツはそのまま使えます';
const MOVED_NOTE = '絵の大きさが変わったので、パーツを作り直してください';
const OVERLAY_DELAY = 150;
const CLICK_SLOP = 5;
const HEALTH_MS = 12_000;
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const I_UNDO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></svg>';
const I_REDO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></svg>';
const I_EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>';
const I_EYE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6A16 16 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 4.4-1" /></svg>';
const I_MORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>';
const I_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const typing = (t: EventTarget | null) => t instanceof Element && t.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]') !== null;
const interactive = (t: EventTarget | null) => t instanceof Element && t.closest('button, a, input, select, textarea, summary, [role="option"], [role="menuitem"]') !== null;
const cancelled = () => new PartsError('cancelled', '中止しました');

function rangeHtml(id: string, label: string, min: number, max: number, step: number, help?: string): string {
  return `<div class="field" data-f="${id}"><label class="label" for="pt-${id}"><span class="label-text">${esc(label)}${help ? `<span data-help="${esc(help)}" data-hl="${esc(label)}"></span>` : ''}</span><output data-o="${id}"></output></label><input type="range" id="pt-${id}" data-k="${id}" min="${min}" max="${max}" step="${step}" /></div>`;
}
function switchHtml(id: string, label: string, help?: string): string {
  // label の相手は、書かないと中で最初の押せる物 = 先に在る「?」になり、名前やつまみを押しても切り替わらない
  return `<label class="switch" data-f="${id}"${help ? ` for="pt-sw-${id}"` : ''}><span class="switch-text"><span class="label-text">${esc(label)}${help ? `<span data-help="${esc(help)}" data-hl="${esc(label)}"></span>` : ''}</span></span><input type="checkbox" role="switch"${help ? ` id="pt-sw-${id}"` : ''} data-k="${id}" /><span class="track" aria-hidden="true"></span></label>`;
}

export function createPartsPanel(host: PartsHost): PartsPanel {
  const { viewer, viewport, stage } = host;
  const S: PartsUiSettings = loadSettings(typeof localStorage === 'undefined' ? null : localStorage);
  const persist = () => saveSettings(typeof localStorage === 'undefined' ? null : localStorage, S);

  // ---- DOM ------------------------------------------------------------------------------------
  const ptRoot = document.createElement('div');
  ptRoot.className = 'pt-root';
  ptRoot.innerHTML = `
    <div class="pt-warn" data-r="big" role="status" hidden>大きすぎてパーツ分けに使えません（1,600 万画素まで）</div>
    <div class="pt-body" data-r="body">
      <div class="pt-head">
        <h3 class="pt-title"><span data-r="title-text">パーツ</span><span data-help="先に「切り抜き」で背景を除くと、パーツの縁がきれいになります。一色の背景は「残り」に数えません" data-hl="パーツ"></span><span class="pt-count" data-r="count" aria-label="パーツの数">0</span></h3>
        <div class="pt-hbtns">
          <button type="button" class="icon-btn" data-act="undo" data-tip="元に戻す（Ctrl+Z）" aria-label="元に戻す" disabled>${I_UNDO}</button>
          <button type="button" class="icon-btn" data-act="redo" data-tip="やり直す（Ctrl+Shift+Z）" aria-label="やり直す" disabled>${I_REDO}</button>
        </div>
      </div>
      <div class="pt-auto"><button type="button" class="btn btn-secondary btn-block" data-act="autosplit" aria-haspopup="dialog">AI で全部分ける</button></div>
      <div class="pt-kinds" role="group" aria-label="パーツの名前" data-r="kinds">
        ${PART_KINDS.map((k) => `<button type="button" class="pt-kind" data-kind="${k}" aria-pressed="false">${PART_KIND_META[k].title}</button>`).join('')}
        <button type="button" class="pt-kind pt-kind-plus" data-kind="custom" aria-label="自由な名前で足す" data-tip="自由な名前で足す">＋</button>
      </div>
      <form class="pt-newname" data-r="newname" hidden>
        <input type="text" class="pt-input" data-r="newname-input" maxlength="40" placeholder="名前" aria-label="新しいパーツの名前" autocomplete="off" />
        <button type="submit" class="btn btn-secondary btn-sm">足す</button>
      </form>
      <div class="pt-list" role="listbox" aria-label="パーツの一覧" data-r="list"></div>
      <p class="pt-empty" data-r="empty">上の名前を押して、絵の上を選びます</p>
      <div class="pt-rest">
        <span class="pt-rest-text" data-r="rest"></span>
        <button type="button" class="btn btn-ghost btn-sm" data-act="rest" hidden>残りをパーツに</button>
        <span class="pt-grow"></span>
        <button type="button" class="btn btn-ghost btn-sm" data-act="cands">候補を出す</button>
        <span data-help="絵を自動で分けて、名前の無い候補を並べます。名前は札で付けます" data-hl="候補を出す"></span>
      </div>
      <p class="pt-note" data-r="note" aria-live="polite"><span class="spinner pt-spin" data-r="spin" role="status" aria-label="計算中" hidden></span><span data-r="note-text"></span><button type="button" class="btn btn-ghost btn-sm pt-stop" data-act="stop" hidden>中止</button></p>

      <div class="pt-block">
        <div class="presets rs-modes pt-modes" role="radiogroup" aria-label="選び方" data-r="modes">
          ${(Object.keys(PART_TOOL_META) as PartTool[]).map((t) => `<button type="button" role="radio" aria-checked="false" data-tool="${t}"><span class="rs-mode-name">${PART_TOOL_META[t].title}</span><span class="rs-mode-sub">${PART_TOOL_META[t].sub}</span></button>`).join('')}
        </div>
        <div class="pt-modelrow" data-r="modelrow" hidden><button type="button" class="btn btn-ghost btn-sm" data-act="models">AI のモデルを入れる…</button></div>
        <div class="seg" role="radiogroup" aria-label="足す・引く" data-seg="op">
          <button type="button" role="radio" aria-checked="true" data-v="add" data-tip="X で切り替え。Alt を押している間は引く">足す</button>
          <button type="button" role="radio" aria-checked="false" data-v="subtract" data-tip="X で切り替え。Alt を押している間は引く">引く</button>
        </div>
        <div class="pt-set" data-for="ai">
          <div class="pt-ai-row">
            <p class="pt-ai-line" data-r="ai-line"></p>
            <span class="pt-ai-size" data-r="ai-size" hidden>
              <button type="button" class="btn btn-ghost btn-sm" data-act="ai-narrow" data-tip="狭く ([)">狭く</button>
              <button type="button" class="btn btn-ghost btn-sm" data-act="ai-wide" data-tip="広く (])">広く</button>
            </span>
          </div>
          <div class="pt-ai-btns" data-r="ai-btns" hidden>
            <button type="button" class="btn btn-primary btn-sm" data-act="ai-accept">決める</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="ai-cancel">やめる</button>
          </div>
        </div>
        <div class="pt-set" data-for="region">
          ${rangeHtml('r-tol', '範囲', 0, 100, 1)}
          ${switchHtml('r-con', 'つながった所だけ')}
          ${switchHtml('r-lines', '線も含める', '面を囲む主線もパーツに入れます')}
        </div>
        <div class="pt-set" data-for="brush">
          ${rangeHtml('b-size', '太さ', 1, 200, 1, '[ ] で太さを 4 ずつ変えられます')}
          ${rangeHtml('b-hard', '硬さ', 0, 100, 1)}
        </div>
      </div>

      <div class="pt-block">
        <div class="field">
          <div class="label"><span class="label-text">表示</span></div>
          <div class="seg" role="radiogroup" aria-label="表示" data-seg="view">
            <button type="button" role="radio" aria-checked="true" data-v="tint">色分け</button>
            <button type="button" role="radio" aria-checked="false" data-v="solo">選んだ物だけ</button>
            <button type="button" role="radio" aria-checked="false" data-v="none">元の絵</button>
          </div>
        </div>
        <details class="section pt-sec" data-r="view-d">
          <summary><span>細かい設定</span>${CHEV}</summary>
          <div class="section-body pt-sec-body">${rangeHtml('v-opa', '色分けの濃さ', 20, 80, 1)}</div>
        </details>
      </div>

      <div class="rs-dock pt-dock" data-r="dock">
        <button type="button" class="btn btn-primary btn-block rs-go" data-act="export" disabled>書き出す…</button>
        <div class="pt-dock-sub"><button type="button" class="btn btn-ghost btn-sm" data-act="to-layers" disabled>レイヤーとして開く</button></div>
      </div>
    </div>`;
  const $ = <T extends HTMLElement = HTMLElement>(k: string) => ptRoot.querySelector<T>(`[data-r="${k}"]`)!;
  const el = {
    big: $('big'), body: $('body'), count: $('count'), kinds: $('kinds'), newname: $<HTMLFormElement>('newname'), newnameInput: $<HTMLInputElement>('newname-input'),
    list: $('list'), empty: $('empty'), rest: $('rest'), note: $('note'), spin: $('spin'), noteText: $('note-text'), modes: $('modes'), modelrow: $('modelrow'),
    aiLine: $('ai-line'), aiSize: $('ai-size'), aiBtns: $('ai-btns'), viewD: $<HTMLDetailsElement>('view-d'),
  };
  const act = (a: string) => ptRoot.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
  const input = <T extends HTMLElement = HTMLInputElement>(k: string) => ptRoot.querySelector<T>(`[data-k="${k}"]`)!;
  const outputOf = (k: string) => ptRoot.querySelector<HTMLOutputElement>(`[data-o="${k}"]`)!;
  const segBtns = (id: string) => [...ptRoot.querySelectorAll<HTMLButtonElement>(`[data-seg="${id}"] button`)];
  let helpN = 0;
  ptRoot.querySelectorAll<HTMLElement>('[data-help]').forEach((h) => {
    const wrap = makeHelp(h.dataset.help!, `${h.dataset.hl}の説明`, `pt-help-${helpN++}`);
    h.replaceWith(wrap);
    wrap.addEventListener('click', (e) => e.preventDefault());
  });

  // ---- 状態 -----------------------------------------------------------------------------------
  let active = false;
  let disposed = false;
  let opened = false;
  let cur: { name: string; width: number; height: number; token: number; data: Uint8ClampedArray; image: RGBAImage } | null = null;
  let epoch = 0;
  let snap: PartsSnapshot | null = null;
  let activeId: string | null = null;
  let op: Op = 'add';
  let altHeld = false;
  let ai: AiState = 'down';
  let aiChecked = false;
  let busy = 0;
  let busyTimer = 0;
  let creating: Promise<string> | null = null;
  let lastStateId = 0;
  let renaming: { id: string; value: string } | null = null;
  let ownedTool: ViewerTool | null = null;

  const op_ = () => opOf(op, altHeld);
  const tool_ = (): PartTool => effectiveTool(S.tool, ai);

  // ---- worker ---------------------------------------------------------------------------------
  let worker: Worker | null = null;
  let seq = 0;
  const waiting = new Map<number, Waiter>();
  let ovLatest = 0;
  let ovTimer = 0;

  function getWorker(): Worker {
    if (worker) return worker;
    const w = new Worker(new URL('./parts-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<PartsReply>) => onReply(e.data);
    w.onerror = (e) => {
      console.error('parts worker', e.message);
      w.terminate();
      if (worker !== w) return;
      worker = null;
      void recoverWorker();
    };
    worker = w;
    return w;
  }
  /** worker が落ちた: 作り直して今の絵を開き直す（パーツは失われる）。続けて落ちたら諦めて 1 回だけ知らせる。 */
  let recovering = false;
  async function recoverWorker(): Promise<void> {
    const c = cur;
    opened = false;
    if (recovering || !c || disposed) { newEpoch(); return; }
    recovering = true;
    try {
      await openImage({ image: c.image, name: c.name, token: c.token }); // resetState が待ち中の呼び出しを「中止」で終える
      if (opened) host.toast('パーツ分けを読み込み直しました。パーツは作り直してください');
      else if (el.big.hidden && !disposed) host.toast('パーツ分けが動きません。画像を開き直してください', 'error');
    } finally { recovering = false; }
  }
  function onReply(r: PartsReply): void {
    if (r.type === 'overlay') {
      if (r.id !== ovLatest || !active) return;
      stage.setOverlay('parts', r.image ? { data: new Uint8ClampedArray(r.image.data), width: r.image.width, height: r.image.height } : null);
      return;
    }
    const w = waiting.get(r.id);
    if (!w) return; // 捨てた世代の返事
    if (r.type === 'progress') { w.onProgress?.(r.done, r.total, r.label); return; }
    waiting.delete(r.id);
    if (r.type === 'error') w.rej(new PartsError(r.code, r.message));
    else w.res(r);
  }
  /** 動いている頼みごとを止める（worker は止めない）。cancel 自身には返事が無く、止まった頼みごとが code 'cancelled' の error で返る。 */
  function sendCancel(target: number): void {
    if (!worker || !target) return;
    worker.postMessage({ id: ++seq, type: 'cancel', target } satisfies PartsRequest);
  }
  function call(req: Req, onProgress?: Waiter['onProgress'], transfer: Transferable[] = [], idOut?: { id: number }): Promise<PartsReply> {
    const id = ++seq;
    if (idOut) idOut.id = id;
    return new Promise<PartsReply>((res, rej) => {
      waiting.set(id, { res, rej, onProgress, epoch });
      getWorker().postMessage({ ...req, id }, transfer);
    });
  }
  /** 世代を進める。待っている呼び出しは「中止」で終える。 */
  function newEpoch(): void {
    epoch++;
    for (const [, w] of waiting) w.rej(cancelled());
    waiting.clear();
    ovLatest = 0;
    clearTimeout(ovTimer);
  }

  // ---- 通知・計算中の印 ------------------------------------------------------------------------
  const setNote = (t: string) => { el.noteText.textContent = t; };
  const fail = (e: unknown) => {
    if (e instanceof PartsError && e.code === 'cancelled') return;
    const msg = e instanceof Error && e.message ? e.message : '失敗しました';
    host.toast(msg, 'error');
  };
  function renderBusy(): void {
    const on = busy > 0;
    el.spin.hidden = !on;
    el.list.querySelectorAll<HTMLElement>('.pt-row[aria-selected="true"] .pt-rspin').forEach((s) => { s.hidden = !on; });
  }
  /** 計算中の印つきで実行。短い処理ではちらつかないよう少し待ってから出す。 */
  async function track<T>(p: Promise<T>): Promise<T> {
    busy++;
    if (busy === 1) { clearTimeout(busyTimer); busyTimer = window.setTimeout(renderBusy, 120); }
    try { return await p; } finally {
      busy--;
      if (busy === 0) { clearTimeout(busyTimer); renderBusy(); }
    }
  }
  async function run(req: Req, o: { onProgress?: Waiter['onProgress']; idOut?: { id: number } } = {}): Promise<PartsReply | null> {
    try {
      const r = await track(call(req, o.onProgress, [], o.idOut));
      if (r.type === 'state') applyState(r);
      return r;
    } catch (e) {
      fail(e);
      return null;
    }
  }

  // ---- 状態の反映 -----------------------------------------------------------------------------
  function applyState(r: Extract<PartsReply, { type: 'state' }>): void {
    if (r.id < lastStateId) return;
    lastStateId = r.id;
    dropUndoToast(r.id);
    const prevIdx = snap && activeId ? snap.parts.findIndex((p) => p.id === activeId) : -1;
    snap = r.state;
    if (r.activeId) activeId = r.activeId;
    else if (activeId && !snap.parts.some((p) => p.id === activeId)) activeId = snap.parts.length ? snap.parts[clamp(prevIdx, 0, snap.parts.length - 1)].id : null;
    if (!activeId && snap.parts.length) activeId = snap.parts[0].id;
    setNote(snap.note ?? '');
    renderAll();
    requestOverlay();
    saved = null;
    host.changed();
  }
  /** saveState の写し（状態が変わるまで同じ物を返す = 控えを書き直すとき、マスクを渡し直さない）。 */
  let saved: PartsState | null = null;

  // ---- 描画 -----------------------------------------------------------------------------------
  function renderKinds(): void {
    const parts = snap?.parts ?? [];
    const full = parts.length >= PARTS_MAX;
    const act0 = parts.find((p) => p.id === activeId);
    el.kinds.querySelectorAll<HTMLButtonElement>('.pt-kind').forEach((b) => {
      const k = b.dataset.kind as PartKind;
      const pressed = !!act0 && !isCandidate(act0) && act0.kind === k && k !== 'custom';
      b.setAttribute('aria-pressed', String(pressed));
      const hasEmpty = k !== 'custom' && parts.some((p) => p.kind === k && isEmptyPart(p));
      const disabled = full && !hasEmpty && !(act0 && isCandidate(act0));
      b.disabled = disabled;
      if (disabled) b.dataset.tip = `パーツは ${PARTS_MAX} 個までです`;
      else if (k === 'custom') b.dataset.tip = '自由な名前で足す';
      else delete b.dataset.tip;
    });
  }
  function rowHtml(p: PartInfo, i: number, selId: string | null, tabId: string | null): string {
    const sel = p.id === selId;
    const name = renaming && renaming.id === p.id
      ? `<input type="text" class="pt-rename" data-a="rename-input" maxlength="40" value="${esc(renaming.value)}" aria-label="パーツの名前" autocomplete="off" />`
      : `<span class="pt-name" data-a="name" title="${esc(p.name)}">${esc(p.name)}</span>`;
    return `<div class="pt-row" role="option" id="pt-opt-${p.id}" data-id="${p.id}" data-i="${i}" aria-selected="${sel}" tabindex="${p.id === tabId ? 0 : -1}">
      <i class="pt-dot" style="--c:${esc(p.color)}" aria-hidden="true"></i>${name}
      <span class="spinner pt-rspin" role="status" aria-label="計算中" hidden></span>
      <span class="pt-share">${shareText(p)}</span>
      <button type="button" class="pt-ibtn" data-a="eye" aria-pressed="${p.visible}" aria-label="${esc(p.name)}を表示" title="${p.visible ? '隠す' : '表示する'}">${p.visible ? I_EYE : I_EYE_OFF}</button>
      <button type="button" class="pt-ibtn" data-a="menu" aria-haspopup="menu" aria-label="${esc(p.name)}のメニュー">${I_MORE}</button>
    </div>`;
  }
  function renderList(): void {
    const parts = snap?.parts ?? [];
    const f = document.activeElement instanceof HTMLElement && el.list.contains(document.activeElement)
      ? { id: (document.activeElement.closest('.pt-row') as HTMLElement | null)?.dataset.id, a: document.activeElement.dataset.a, input: document.activeElement.classList.contains('pt-rename') }
      : null;
    const top = el.list.scrollTop;
    const tabId = activeId && parts.some((p) => p.id === activeId) ? activeId : parts[0]?.id ?? null;
    el.list.innerHTML = parts.map((p, i) => rowHtml(p, i, activeId, tabId)).join('');
    el.list.scrollTop = top;
    if (activeId) el.list.setAttribute('aria-activedescendant', `pt-opt-${activeId}`); else el.list.removeAttribute('aria-activedescendant');
    el.list.hidden = parts.length === 0;
    el.empty.hidden = parts.length > 0;
    if (renaming) {
      const inp = el.list.querySelector<HTMLInputElement>('.pt-rename');
      if (inp && (f?.input || !document.activeElement || document.activeElement === document.body)) { const first = !f?.input; inp.focus(); if (first) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length); }
    } else if (f?.id) {
      const row = el.list.querySelector<HTMLElement>(`.pt-row[data-id="${f.id}"]`);
      (f.a ? row?.querySelector<HTMLElement>(`[data-a="${f.a}"]`) : row)?.focus();
    }
    renderBusy();
  }
  function scrollToActive(): void {
    const row = activeId ? el.list.querySelector<HTMLElement>(`.pt-row[data-id="${activeId}"]`) : null;
    if (!row) return;
    const l = el.list;
    if (row.offsetTop < l.scrollTop) l.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > l.scrollTop + l.clientHeight) l.scrollTop = row.offsetTop + row.offsetHeight - l.clientHeight;
  }
  function renderRest(): void {
    const t = snap && snap.parts.length > 0 ? restText(snap.rest) : null;
    el.rest.textContent = t ?? '';
    act('rest').hidden = t === null;
  }
  function renderAll(): void {
    const n = snap?.parts.length ?? 0;
    el.count.textContent = String(n);
    renderKinds();
    renderList();
    scrollToActive();
    renderRest();
    act('undo').disabled = !snap?.canUndo;
    act('redo').disabled = !snap?.canRedo;
    const filled = !!snap && snap.parts.some((p) => !isEmptyPart(p));
    act('export').disabled = !filled;
    act('to-layers').disabled = !filled;
    host.setBadge(n > 0 ? '●' : null);
    refreshExportDialog();
  }
  function renderTools(): void {
    const t = tool_();
    el.modes.querySelectorAll<HTMLButtonElement>('button[data-tool]').forEach((b) => {
      const k = b.dataset.tool as PartTool;
      b.setAttribute('aria-checked', String(k === t));
      const lock = PART_TOOL_META[k].needsAi === true && ai !== 'ok' && aiAllowed(); // まだ見に行っていなければ押せる
      b.disabled = lock;
      if (lock) b.dataset.tip = aiTip(ai) ?? ''; else b.dataset.tip = PART_TOOL_META[k].tip;
    });
    el.modelrow.hidden = ai !== 'nomodel';
    ptRoot.querySelectorAll<HTMLElement>('[data-for]').forEach((s) => { s.hidden = s.dataset.for !== t; });
    renderOp();
    renderAi();
    syncTool();
  }
  function renderOp(): void {
    const o = op_();
    segBtns('op').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === o)));
  }
  function renderSettings(): void {
    input('r-tol').value = String(S.region.tolerance);
    input<HTMLInputElement>('r-con').checked = S.region.contiguous;
    input<HTMLInputElement>('r-lines').checked = S.region.includeLines;
    input('b-size').value = String(S.brush.size);
    input('b-hard').value = String(S.brush.hardness);
    input('v-opa').value = String(Math.round(S.opacity * 100));
    for (const k of ['r-tol', 'b-size', 'b-hard', 'v-opa']) {
      const i = input(k);
      outputOf(k).textContent = k === 'v-opa' ? `${i.value}%` : i.value;
      i.style.setProperty('--fill', `${((Number(i.value) - Number(i.min)) / (Number(i.max) - Number(i.min))) * 100}%`);
    }
    segBtns('view').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === S.view)));
  }

  // ---- 名前の札・一覧の操作 --------------------------------------------------------------------
  async function addPartNamed(name: string, kind: PartKind): Promise<void> {
    const r = await run({ type: 'add-part', name, kind });
    if (r) { /* 返事の activeId で選ばれる */ }
  }
  async function onChip(kind: PartKind, customName?: string): Promise<void> {
    if (!opened) return;
    const a = chipAction(snap?.parts ?? [], activeId, kind, customName);
    if (a.type === 'full') { host.toast(`パーツは ${PARTS_MAX} 個までです`); return; }
    if (a.type === 'select') { selectPart(a.id); return; }
    if (a.type === 'rename') { await run({ type: 'update-part', partId: a.id, name: a.name, kind: a.kind }); return; }
    await addPartNamed(a.name, a.kind);
  }
  function selectPart(id: string): void {
    if (activeId === id) return;
    activeId = id;
    renderKinds();
    renderList();
    scrollToActive();
    requestOverlay();
  }
  /** パーツを選んでいないまま絵を操作したとき、「パーツ 1」を足してそこへ入れる。 */
  function ensureTarget(): Promise<string> {
    if (activeId && snap?.parts.some((p) => p.id === activeId)) return Promise.resolve(activeId);
    if (creating) return creating;
    creating = (async () => {
      const name = uniqueName(snap?.parts ?? [], 'パーツ 1');
      const r = await track(call({ type: 'add-part', name, kind: 'custom' }));
      if (r.type !== 'state') throw new PartsError('internal', '返事が読めません');
      applyState(r);
      if (!activeId) throw new PartsError('internal', 'パーツを足せませんでした');
      return activeId;
    })();
    const p = creating;
    const done = () => { if (creating === p) creating = null; };
    p.then(done, done);
    return p;
  }
  // 「消しました」の「元に戻す」: 消した直後の状態から動いたら外す（別の操作を巻き戻さない）
  let undoToast: { btn: HTMLButtonElement; stateId: number } | null = null;
  function dropUndoToast(nowId?: number): void {
    if (!undoToast || (nowId !== undefined && nowId === undoToast.stateId)) return;
    const t = document.getElementById('toast');
    if (t && undoToast.btn.parentElement === t) t.hidden = true;
    undoToast.btn.remove();
    undoToast = null;
  }
  async function removePart(id: string): Promise<void> {
    const p = snap?.parts.find((x) => x.id === id);
    if (!p) return;
    const r = await run({ type: 'remove-part', partId: id });
    if (!r) return;
    host.toast(`「${p.name}」を消しました`, 'info', 6000);
    const t = document.getElementById('toast');
    if (t && !t.hidden) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pt-toast-undo';
      b.textContent = '元に戻す';
      const stateId = lastStateId;
      b.addEventListener('click', () => {
        if (!undoToast || lastStateId !== stateId) { dropUndoToast(); return; }
        void undo();
        t.hidden = true;
      });
      t.append(' ', b);
      undoToast = { btn: b, stateId };
    }
  }
  const undo = async () => { if (opened && snap?.canUndo) await run({ type: 'undo' }); };
  const redo = async () => { if (opened && snap?.canRedo) await run({ type: 'redo' }); };
  async function movePart(id: string, delta: number): Promise<void> {
    const i = snap?.parts.findIndex((p) => p.id === id) ?? -1;
    if (i < 0 || !snap) return;
    const to = clamp(i + delta, 0, snap.parts.length - 1);
    if (to !== i) await run({ type: 'move-part', partId: id, toIndex: to });
  }
  function startRename(id: string): void {
    const p = snap?.parts.find((x) => x.id === id);
    if (!p) return;
    selectPart(id);
    renaming = { id, value: p.name };
    renderList();
  }
  async function commitRename(): Promise<void> {
    const r = renaming;
    if (!r) return;
    renaming = null;
    const p = snap?.parts.find((x) => x.id === r.id);
    const v = r.value.trim().slice(0, 40);
    if (p && v && v !== p.name) await run({ type: 'update-part', partId: r.id, name: uniqueName(snap?.parts ?? [], v, r.id) });
    else renderList();
  }
  function cancelRename(): void {
    if (!renaming) return;
    renaming = null;
    renderList();
    (el.list.querySelector('.pt-row[aria-selected="true"]') as HTMLElement | null)?.focus();
  }
  async function savePartPng(id: string): Promise<void> {
    const p = snap?.parts.find((x) => x.id === id);
    if (!p || !cur) return;
    try {
      const r = await track(call({ type: 'cut', partId: id, trim: true, exclusive: false }));
      if (r.type !== 'cut') return;
      const blob = await encodePng({ data: new Uint8ClampedArray(r.image.data), width: r.image.width, height: r.image.height });
      host.save(blob, partPngName(cur.name, p.name));
    } catch (e) { fail(e); }
  }

  /**
   * 10 アニメへ渡す元。パーツごとに「書き出しと同じ切り方」（余白を切り詰める・重なりは手前が勝つ）で切る。
   * AI で全部分けた物（full）があれば、隠れていた所の絵も入れて、分けた重なりの順のまま渡す（autosplit-contract.md §4）。
   */
  async function getRigSource(): Promise<RigSource | null> {
    if (!cur || !snap) return null;
    const infos = snap.parts.filter((p) => !isEmptyPart(p));
    if (infos.length === 0) return null;
    const my = epoch;
    const full = infos.some((p) => p.full);
    try {
      const layers: RigSourceLayer[] = [];
      for (const p of infos) {
        const rep = await track(call({ type: 'cut', partId: p.id, trim: true, exclusive: !full }));
        if (my !== epoch || !cur) return null;
        if (rep.type !== 'cut' || rep.image.width <= 0 || rep.image.height <= 0) continue;
        const attach = full ? attachFor(p.name) : null;
        layers.push({
          name: p.name, path: [], x: rep.x, y: rep.y, hidden: !p.visible, kind: p.kind, ...(attach ? { attach } : {}),
          image: { data: new Uint8ClampedArray(rep.image.data), width: rep.image.width, height: rep.image.height },
        });
      }
      if (layers.length === 0) return null;
      return { name: stem(cur.name), width: cur.width, height: cur.height, layers, scale: 1, skipped: 0, ...(full ? { keepOrder: true } : {}) };
    } catch (e) { fail(e); return null; }
  }

  // ---- 一覧のイベント -------------------------------------------------------------------------
  el.list.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.pt-row');
    if (!row) return;
    const id = row.dataset.id!;
    const a = (e.target as Element).closest<HTMLElement>('[data-a]')?.dataset.a;
    if (a === 'rename-input') return;
    if (a === 'eye') {
      const p = snap?.parts.find((x) => x.id === id);
      if (p) void run({ type: 'update-part', partId: id, visible: !p.visible });
      return;
    }
    if (a === 'menu') { selectPart(id); openMenu(id, e.target as HTMLElement); return; }
    selectPart(id);
  });
  el.list.addEventListener('dblclick', (e) => {
    const n = (e.target as Element).closest<HTMLElement>('[data-a="name"]');
    const row = n?.closest<HTMLElement>('.pt-row');
    if (row) startRename(row.dataset.id!);
  });
  el.list.addEventListener('input', (e) => {
    if (renaming && (e.target as HTMLElement).classList.contains('pt-rename')) renaming.value = (e.target as HTMLInputElement).value;
  });
  el.list.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.classList.contains('pt-rename')) {
      if (e.key === 'Enter') { e.preventDefault(); void commitRename(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelRename(); }
      return;
    }
    const row = t.closest<HTMLElement>('.pt-row');
    if (!row) return;
    const rows = [...el.list.querySelectorAll<HTMLElement>('.pt-row')];
    const i = rows.indexOf(row);
    if (t === row && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const n = rows[clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, rows.length - 1)];
      selectPart(n.dataset.id!);
      el.list.querySelector<HTMLElement>(`.pt-row[data-id="${n.dataset.id}"]`)?.focus();
    } else if (t === row && (e.key === 'Enter' || e.key === 'F2')) { e.preventDefault(); startRename(row.dataset.id!); }
    else if (t === row && e.key === ' ') { e.preventDefault(); selectPart(row.dataset.id!); }
  });
  el.list.addEventListener('focusout', (e) => {
    if ((e.target as HTMLElement).classList.contains('pt-rename') && renaming) void commitRename();
  });

  // ---- 行のメニュー ---------------------------------------------------------------------------
  let menu: HTMLElement | null = null;
  let menuAnchor: HTMLElement | null = null;
  function closeMenu(refocus = false): void {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener('pointerdown', onMenuOutside, true);
    if (refocus && menuAnchor?.isConnected) menuAnchor.focus();
    menuAnchor = null;
  }
  const onMenuOutside = (e: PointerEvent) => { if (menu && !menu.contains(e.target as Node)) closeMenu(); };
  function openMenu(id: string, anchor: HTMLElement): void {
    closeMenu();
    const parts = snap?.parts ?? [];
    const i = parts.findIndex((p) => p.id === id);
    const p = parts[i];
    if (!p) return;
    const m = document.createElement('div');
    m.className = 'pt-menu';
    m.setAttribute('role', 'menu');
    m.setAttribute('aria-label', `${p.name}のメニュー`);
    const item = (a: string, label: string, o: { disabled?: boolean; danger?: boolean } = {}) =>
      `<button type="button" role="menuitem" class="pt-mi${o.danger ? ' is-danger' : ''}" data-m="${a}"${o.disabled ? ' disabled' : ''}>${esc(label)}</button>`;
    m.innerHTML = `${item('rename', '名前を変える')}
      <div class="pt-mi-label" id="pt-mi-kinds">名前を選ぶ</div>
      <div class="pt-mi-kinds" role="group" aria-labelledby="pt-mi-kinds">${PART_KINDS.map((k) => `<button type="button" role="menuitem" class="pt-mi pt-mi-kind" data-m="kind" data-kind="${k}">${PART_KIND_META[k].title}</button>`).join('')}</div>
      <div class="pt-mi-sep" role="separator"></div>
      ${item('front', '手前へ', { disabled: i === 0 })}${item('back', '奥へ', { disabled: i === parts.length - 1 })}
      ${item('above', '手前のパーツと重なる所を抜く', { disabled: i === 0 || isEmptyPart(p) })}
      ${item('png', 'PNG で保存', { disabled: isEmptyPart(p) })}
      <div class="pt-mi-sep" role="separator"></div>
      ${item('delete', '消す', { danger: true })}`;
    ptRoot.append(m);
    const r = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const w = Math.min(232, vw - 16);
    m.style.width = `${w}px`;
    m.style.left = `${clamp(r.right - w, 8, vw - w - 8)}px`;
    const h = m.offsetHeight;
    m.style.top = `${r.bottom + 4 + h <= vh - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - h)}px`;
    menu = m;
    menuAnchor = anchor;
    document.addEventListener('pointerdown', onMenuOutside, true);
    (m.querySelector('.pt-mi:not(:disabled)') as HTMLElement | null)?.focus();
    m.addEventListener('keydown', (e) => {
      const items = [...m.querySelectorAll<HTMLElement>('.pt-mi:not(:disabled)')];
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
      else if (e.key === 'Tab') closeMenu();
    });
    m.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>('button[data-m]');
      if (!b || b.disabled) return;
      const a = b.dataset.m;
      const kind = b.dataset.kind as PartKind | undefined;
      closeMenu(a !== 'rename' && a !== 'delete');
      if (a === 'rename') startRename(id);
      else if (a === 'kind' && kind) void run({ type: 'update-part', partId: id, name: uniqueName(snap?.parts ?? [], PART_KIND_META[kind].title, id), kind });
      else if (a === 'front') void movePart(id, -1);
      else if (a === 'back') void movePart(id, 1);
      else if (a === 'above') void run({ type: 'subtract-above', partId: id });
      else if (a === 'png') void savePartPng(id);
      else if (a === 'delete') void removePart(id);
    });
  }

  // ---- 選び方の道具 ---------------------------------------------------------------------------
  const inImage = (pt: { x: number; y: number }) => !!cur && pt.x >= 0 && pt.y >= 0 && pt.x < cur.width && pt.y < cur.height;

  // 中央の上に重ねる印（AI の点と箱・囲む線）。画面の座標。
  const marks = document.createElement('canvas');
  marks.className = 'pt-overlay';
  marks.setAttribute('aria-hidden', 'true');
  viewport.append(marks);
  const mctx = marks.getContext('2d')!;
  let lasso: number[] = [];
  let dragBox: Box | null = null;
  let marksRaf = 0;
  const hasMarks = () => lasso.length > 0 || dragBox !== null || (cand !== null && (cand.points.length > 0 || cand.box !== null));
  function drawMarks(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, viewport.clientWidth), h = Math.max(1, viewport.clientHeight);
    if (marks.width !== Math.round(w * dpr) || marks.height !== Math.round(h * dpr)) { marks.width = Math.round(w * dpr); marks.height = Math.round(h * dpr); }
    mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mctx.clearRect(0, 0, w, h);
    if (!active) return;
    const vr = viewport.getBoundingClientRect();
    const to = (x: number, y: number) => { const p = viewer.imageToClient(x, y); return { x: p.x - vr.left, y: p.y - vr.top }; };
    const cs = getComputedStyle(viewport);
    const accent = cs.getPropertyValue('--accent').trim() || '#5046e5';
    const danger = cs.getPropertyValue('--danger').trim() || '#d92d20';
    const rect = (b: Box, dash: boolean) => {
      const a = to(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1)), c = to(Math.max(b.x0, b.x1), Math.max(b.y0, b.y1));
      mctx.lineWidth = 3; mctx.strokeStyle = 'rgba(255,255,255,.9)'; mctx.setLineDash([]); mctx.strokeRect(a.x, a.y, c.x - a.x, c.y - a.y);
      mctx.lineWidth = 1.5; mctx.strokeStyle = accent; mctx.setLineDash(dash ? [6, 4] : []); mctx.strokeRect(a.x, a.y, c.x - a.x, c.y - a.y);
      mctx.setLineDash([]);
    };
    if (cand?.box) rect(cand.box, false);
    if (dragBox) rect(dragBox, true);
    for (const p of cand?.points ?? []) {
      const c = to(p.x, p.y);
      mctx.beginPath(); mctx.arc(c.x, c.y, 6, 0, Math.PI * 2);
      mctx.fillStyle = p.positive ? accent : danger; mctx.fill();
      mctx.lineWidth = 2; mctx.strokeStyle = '#fff'; mctx.stroke();
    }
    if (lasso.length >= 2) {
      mctx.beginPath();
      const a = to(lasso[0], lasso[1]);
      mctx.moveTo(a.x, a.y);
      for (let i = 2; i < lasso.length; i += 2) { const q = to(lasso[i], lasso[i + 1]); mctx.lineTo(q.x, q.y); }
      mctx.lineJoin = 'round';
      mctx.lineWidth = 3; mctx.strokeStyle = 'rgba(255,255,255,.9)'; mctx.stroke();
      mctx.lineWidth = 1.5; mctx.strokeStyle = op_() === 'subtract' ? danger : accent; mctx.setLineDash([5, 4]); mctx.stroke(); mctx.setLineDash([]);
      mctx.beginPath(); mctx.moveTo(to(lasso[lasso.length - 2], lasso[lasso.length - 1]).x, to(lasso[lasso.length - 2], lasso[lasso.length - 1]).y); mctx.lineTo(a.x, a.y);
      mctx.lineWidth = 1; mctx.strokeStyle = 'rgba(128,128,128,.8)'; mctx.stroke();
    }
  }
  function marksLoop(): void {
    marksRaf = 0;
    drawMarks();
    if (active && hasMarks()) marksRaf = requestAnimationFrame(marksLoop);
  }
  const touchMarks = () => { drawMarks(); if (!marksRaf && active && hasMarks()) marksRaf = requestAnimationFrame(marksLoop); };
  const marksRo = new ResizeObserver(() => drawMarks());
  marksRo.observe(viewport);

  const brush = createBrush({
    viewer, viewport,
    settings: () => ({ mode: op_() === 'subtract' ? 'erase' : 'restore', size: S.brush.size, hardness: S.brush.hardness }),
    onStroke: (s) => {
      void (async () => {
        try {
          const id = await ensureTarget();
          await run({ type: 'brush', partId: id, stroke: s });
        } catch (e) { fail(e); } finally { brush.settle(1); }
      })();
    },
    onKey: () => { /* X と [ ] は panel の keydown が受ける */ },
  });

  /** ほぼ動かないクリックだけを拾う道具の下地。 */
  function clickTool(cursor: string, onClick: (pt: { x: number; y: number }, ev: PointerEvent) => void, extra: Partial<ViewerTool> = {}): ViewerTool {
    let start: { x: number; y: number } | null = null;
    return {
      cursor,
      down(pt, ev) { start = { x: ev.clientX, y: ev.clientY }; extra.down?.(pt, ev); },
      move(pt, ev) { extra.move?.(pt, ev); },
      up(pt, ev) {
        const s = start;
        start = null;
        if (extra.up) { extra.up(pt, ev); return; }
        if (s && Math.hypot(ev.clientX - s.x, ev.clientY - s.y) <= CLICK_SLOP) onClick(pt, ev);
      },
      cancel() { start = null; extra.cancel?.(); },
    };
  }
  const regionTool = clickTool('crosshair', (pt) => {
    if (!inImage(pt)) return;
    void (async () => {
      try {
        const id = await ensureTarget();
        await run({ type: 'select-region', partId: id, x: Math.floor(pt.x), y: Math.floor(pt.y), op: op_(), options: { ...S.region } });
      } catch (e) { fail(e); }
    })();
  });
  const lassoTool: ViewerTool = {
    cursor: 'crosshair',
    down(pt) { lasso = [pt.x, pt.y]; touchMarks(); },
    move(pt) { if (lasso.length && pushLassoPoint(lasso, pt.x, pt.y, Math.max(1, 2 / (viewer.scale || 1)))) touchMarks(); },
    up() {
      const pts = lasso.slice();
      lasso = [];
      touchMarks();
      if (pts.length < 6 || polyArea(pts) < 1) { if (pts.length) host.toast('囲んでください'); return; } // 点 3 つ未満・面積 0 は頼まない
      void (async () => {
        try {
          const id = await ensureTarget();
          await run({ type: 'select-lasso', partId: id, points: pts, op: op_() });
        } catch (e) { fail(e); }
      })();
    },
    cancel() { lasso = []; touchMarks(); },
  };
  let aiStart: { x: number; y: number; cx: number; cy: number } | null = null;
  const aiTool: ViewerTool = {
    cursor: 'crosshair',
    down(pt, ev) { aiStart = { x: pt.x, y: pt.y, cx: ev.clientX, cy: ev.clientY }; },
    move(pt, ev) {
      if (!aiStart) return;
      if (Math.hypot(ev.clientX - aiStart.cx, ev.clientY - aiStart.cy) > CLICK_SLOP) { dragBox = { x0: aiStart.x, y0: aiStart.y, x1: pt.x, y1: pt.y }; touchMarks(); }
    },
    up(pt, ev) {
      const s = aiStart;
      aiStart = null;
      const wasBox = dragBox !== null;
      dragBox = null;
      if (!s || !cur) { touchMarks(); return; }
      if (wasBox) {
        const b: Box = { x0: clamp(Math.min(s.x, pt.x), 0, cur.width), y0: clamp(Math.min(s.y, pt.y), 0, cur.height), x1: clamp(Math.max(s.x, pt.x), 0, cur.width), y1: clamp(Math.max(s.y, pt.y), 0, cur.height) };
        if (b.x1 - b.x0 < 2 || b.y1 - b.y0 < 2) { touchMarks(); return; }
        cand = cand ?? newCand();
        cand.want = null;
        cand.box = b;
        cand.order = cand.order.filter((k) => k !== 'b');
        cand.order.push('b');
      } else {
        if (Math.hypot(ev.clientX - s.cx, ev.clientY - s.cy) > CLICK_SLOP || !inImage(pt)) { touchMarks(); return; }
        cand = cand ?? newCand();
        cand.want = null;
        cand.points.push({ x: Math.floor(pt.x), y: Math.floor(pt.y), positive: op_() !== 'subtract' });
        cand.order.push('p');
      }
      touchMarks();
      renderAi();
      void predictNow();
    },
    cancel() { aiStart = null; dragBox = null; touchMarks(); },
  };
  function toolObject(t: PartTool): ViewerTool {
    return t === 'ai' ? aiTool : t === 'region' ? regionTool : t === 'brush' ? brush.tool : lassoTool;
  }
  function syncTool(): void {
    const want = active && opened && !!snap ? toolObject(tool_()) : null;
    if (want) { viewer.setTool(want); ownedTool = want; }
    else if (ownedTool) { viewer.clearTool(ownedTool); ownedTool = null; }
    if (tool_() !== 'brush') brush.clear();
  }

  // ---- AI -------------------------------------------------------------------------------------
  let cand: Candidate | null = null;
  let predSeq = 0;
  /** 点・箱（や狭く／広く）の依頼の返事を待っている間 true。古い choices を基準にした choice を新しい依頼に付けない（サーバが 422 を返す）ため、その間は「狭く／広く」を効かせない。 */
  let predPending = false;
  let predCtl: AbortController | null = null;
  let sessPromise: Promise<SegmentSession> | null = null;
  let sessCtl: AbortController | null = null;
  let sessEpoch = -1;
  let preparing = false;
  let candCtl: AbortController | null = null;
  let candBusy = false;

  async function refreshHealth(): Promise<void> {
    let st: AiState = 'down';
    try { st = aiStateFromHealth(await fetchHealth()); } catch { st = 'down'; }
    if (disposed) return;
    const changed = st !== ai || !aiChecked;
    ai = st;
    aiChecked = true;
    if (changed) {
      if (ai !== 'ok' && S.tool === 'ai') dropCandidate();
      renderTools();
    }
  }
  function renderAi(): void {
    const has = !!cand && (cand.points.length > 0 || cand.box !== null);
    if (preparing) el.aiLine.textContent = '準備中…';
    else if (has) el.aiLine.textContent = candidateText(cand!.points.length, cand!.box !== null, cand!.ms);
    else el.aiLine.textContent = 'クリックで選ぶ。ドラッグで箱で囲む';
    el.aiBtns.hidden = !(has && cand!.mask);
    const many = !preparing && has && !!cand!.mask && (cand!.choices > 1);
    el.aiSize.hidden = !many;
    if (many) {
      const now = cand!.want ?? cand!.choice;
      act('ai-narrow').disabled = predPending || stepChoice(now, cand!.choices, -1) === null;
      act('ai-wide').disabled = predPending || stepChoice(now, cand!.choices, 1) === null;
    }
  }
  /** 「狭く」「広く」: 同じ点・箱で、面積が 1 つ小さい／大きい候補へ。端では何もしない。 */
  function stepSize(dir: 1 | -1): void {
    const c = cand;
    if (!c?.mask || c.choices <= 1 || predPending) return;
    const next = stepChoice(c.want ?? c.choice, c.choices, dir);
    if (next === null) return;
    c.want = next;
    renderAi();
    void predictNow();
  }
  function showCandOverlay(): void {
    if (!cur || !cand?.mask) { stage.setOverlay('parts-ai', null); return; }
    const color = hexRgb(getComputedStyle(viewport).getPropertyValue('--accent').trim() || '#5046e5');
    stage.setOverlay('parts-ai', candidateOverlay(cand.mask, cur.width, cur.height, color, 0.5, 2));
  }
  function dropCandidate(): void {
    predSeq++;
    predPending = false; // 依頼を取りやめた（古い依頼の finally は predSeq が違うので解けない）
    predCtl?.abort();
    predCtl = null;
    cand = null;
    preparing = false;
    stage.setOverlay('parts-ai', null);
    touchMarks();
    renderAi();
  }
  async function pngBlob(): Promise<Blob> {
    if (!cur) throw new PartsError('internal', '画像がありません');
    return encodePng(cur.image);
  }
  function ensureSession(): Promise<SegmentSession> {
    if (sessPromise && sessEpoch === epoch) return sessPromise;
    sessCtl?.abort();
    const ctl = new AbortController();
    sessCtl = ctl;
    sessEpoch = epoch;
    const my = epoch;
    preparing = true;
    renderAi();
    const p = (async () => {
      try {
        const s = await openSession(await pngBlob(), { baseUrl: aiBaseUrl(), signal: ctl.signal });
        return s;
      } finally {
        if (my === epoch) { preparing = false; renderAi(); }
      }
    })();
    sessPromise = p;
    p.catch(() => { if (sessPromise === p) sessPromise = null; });
    return p;
  }
  async function predictNow(): Promise<void> {
    if (!cand || !cur) return;
    const my = ++predSeq;
    predCtl?.abort();
    const ctl = new AbortController();
    predCtl = ctl;
    const prompt = { points: cand.points.map((p) => ({ ...p })), box: cand.box ? { ...cand.box } : undefined, choice: cand.want };
    const my0 = epoch;
    predPending = true;
    renderAi();
    await track((async () => {
      try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const sess = await ensureSession();
          if (my !== predSeq || my0 !== epoch) return;
          const r = await predict(sess, prompt, { baseUrl: aiBaseUrl(), signal: ctl.signal });
          if (my !== predSeq || my0 !== epoch || !cand || !cur) return;
          const gray = await decodeGray(r.mask, cur.width, cur.height);
          if (my !== predSeq || my0 !== epoch || !cand) return;
          cand.mask = gray;
          cand.ms = r.info.ms;
          cand.choice = r.info.choice;
          cand.choices = r.info.choices;
          if (cand.want !== null) cand.want = r.info.choice;
          let any = false;
          for (let i = 0; i < gray.length; i++) if (gray[i] >= 128) { any = true; break; }
          if (!any) { cand.mask = null; setNote('選べる所がありませんでした'); stage.setOverlay('parts-ai', null); } else { setNote(''); showCandOverlay(); }
          renderAi();
          return;
        } catch (e) {
          if (my !== predSeq || my0 !== epoch) return;
          const code = e instanceof PartsError ? e.code : '';
          if (code === 'cancelled') return;
          if (attempt === 0 && (code === 'session_expired' || code === 'ai_unavailable')) { sessPromise = null; sessCtl?.abort(); continue; }
          if (code === 'model_missing') { host.toast('AI のモデルが要ります', 'error'); void refreshHealth(); }
          else if (code === 'busy') host.toast('AI が混んでいます。少し待ってください', 'error');
          else if (code === 'ai_unavailable' || code === 'session_expired') host.toast('AI に届きません', 'error');
          else fail(e);
          return;
        }
      }
      } finally {
        if (my === predSeq) { predPending = false; renderAi(); }
      }
    })());
  }
  /** Ctrl+Z: 候補の一番新しい 1 手（点 1 つか枠）を戻す。何も残らなければ候補を捨てる。 */
  function undoCandStep(): void {
    const c = cand;
    if (!c) return;
    const last = c.order.pop() ?? (c.points.length ? 'p' : 'b');
    if (last === 'p') c.points.pop(); else c.box = null;
    c.want = null;
    if (c.points.length === 0 && !c.box) dropCandidate();
    else void predictNow();
    touchMarks();
    renderAi();
  }
  async function acceptCandidate(): Promise<void> {
    const c = cand;
    if (!c?.mask || !cur) return;
    const mask = c.mask;
    const { width, height } = cur;
    dropCandidate();
    try {
      const id = await ensureTarget();
      await run({ type: 'select-mask', partId: id, mask: { data: mask.slice().buffer as ArrayBuffer, width, height }, op: 'add' });
      noteAi({ step: 'パーツの範囲選び', tool: toolName('sam2.1'), model: '', scope: 'image' });
    } catch (e) { fail(e); }
  }

  /** 画像（PNG）を 1 画素 1 バイトの絵に。8bit グレー（0..255）の PNG を想定。 */
  async function decodeGray(blob: Blob, w: number, h: number): Promise<Uint8Array> {
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    try {
      if (bmp.width !== w || bmp.height !== h) throw new PartsError('engine_failed', `AI の絵の大きさが合いません（${bmp.width}×${bmp.height}）`);
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const c = cv.getContext('2d', { willReadFrequently: true })!;
      c.drawImage(bmp, 0, 0);
      return grayFromRgba(c.getImageData(0, 0, w, h).data, w * h);
    } finally { bmp.close(); }
  }

  // ---- 候補を出す -----------------------------------------------------------------------------
  async function makeCandidates(): Promise<void> {
    if (!opened || !cur || candBusy) return;
    candBusy = true;
    act('cands').disabled = true;
    const my = epoch;
    const ctl = new AbortController();
    candCtl = ctl;
    const stop = ptRoot.querySelector<HTMLButtonElement>('[data-act="stop"]')!;
    try {
      let viaAi = ai === 'ok';
      if (viaAi) {
        stop.hidden = false;
        setNote('AI で候補を出しています…');
        let masks: { x: number; y: number; width: number; height: number; data: ArrayBuffer }[] | null = null;
        for (let attempt = 0; attempt < 2 && !masks; attempt++) {
          try {
            masks = await track((async () => {
              const sess = await ensureSession();
              const r = await autoSegment(sess, AUTO_DEFAULT.max, { baseUrl: aiBaseUrl(), signal: ctl.signal, onProgress: (t) => { if (my === epoch) setNote(t ? `AI で候補を出しています（${t}）` : 'AI で候補を出しています…'); } });
              if (my !== epoch || !cur) return null;
              const labels = await decodeGray(r.labels, cur.width, cur.height);
              const alpha = new Uint8Array(cur.width * cur.height);
              for (let i = 0; i < alpha.length; i++) alpha[i] = cur.data[i * 4 + 3];
              const list = labelsToCandidates(labels, cur.width, cur.height, alpha);
              return list.map((c) => ({ x: c.mask.x, y: c.mask.y, width: c.mask.width, height: c.mask.height, data: c.mask.data.slice().buffer as ArrayBuffer }));
            })());
            if (!masks) return; // 絵が替わった
          } catch (e) {
            const code = e instanceof PartsError ? e.code : '';
            if (code === 'cancelled') { setNote(''); return; }
            if (my !== epoch) return;
            if (attempt === 0 && code === 'session_expired') { sessPromise = null; sessCtl?.abort(); continue; } // 道を開き直して 1 回だけ
            const why = code === 'model_missing' ? 'AI のモデルが要ります'
              : code === 'busy' ? 'AI が混んでいます'
              : code === 'session_expired' ? 'AI の準備が切れました'
              : code === 'ai_unavailable' ? 'AI に届きません'
              : 'AI がうまく動きませんでした';
            host.toast(`${why}。色の面から出します`, 'error');
            viaAi = false;
            void refreshHealth();
            break;
          }
        }
        if (masks) {
          // ここからは AI ではなくパーツ分けの側。失敗は AI のせいにしない
          const rep = await track(call({ type: 'candidates', masks }, undefined, masks.map((m) => m.data)));
          if (rep.type === 'state') { applyState(rep); noteAi({ step: 'パーツの範囲選び', tool: toolName('sam2.1'), model: '', scope: 'image' }); }
          return;
        }
      }
      if (!viaAi) {
        stop.hidden = false;
        setNote('候補を出しています…');
        const idOut = { id: 0 };
        const onStop = () => sendCancel(idOut.id);
        ctl.signal.addEventListener('abort', onStop, { once: true });
        const r = await run({ type: 'auto', options: { ...AUTO_DEFAULT } }, { idOut });
        if (!r) setNote(''); // 中止なら状態は変わっていない。state が返ったら間に合わなかった結果としてそのまま受ける
      }
    } catch (e) {
      if (e instanceof PartsError && e.code === 'cancelled') setNote('');
      else if (my === epoch) fail(e);
    } finally {
      stop.hidden = true;
      candBusy = false;
      candCtl = null;
      act('cands').disabled = false;
    }
  }

  // ---- 重ね絵 ---------------------------------------------------------------------------------
  function requestOverlay(): void {
    clearTimeout(ovTimer);
    if (!active || !opened) return;
    ovTimer = window.setTimeout(() => {
      if (!active || !opened) return;
      const id = ++seq;
      ovLatest = id;
      getWorker().postMessage({ id, type: 'overlay', options: { mode: S.view, opacity: S.opacity }, activeId } satisfies PartsRequest);
    }, OVERLAY_DELAY);
  }

  // ---- 絵の入れ替え・同期 ---------------------------------------------------------------------
  function showEmpty(): void { ptRoot.remove(); }
  function mount(): void { if (!ptRoot.isConnected) host.root.append(ptRoot); }
  function resetState(): void {
    newEpoch();
    dropCandidate();
    sessPromise = null;
    sessCtl?.abort();
    sessCtl = null;
    candCtl?.abort();
    snap = null;
    activeId = null;
    renaming = null;
    lastStateId = 0;
    opened = false;
    setNote('');
    stage.setOverlay('parts', null);
    host.setBadge(null);
    renderAll();
    saved = null;
    host.changed();
  }
  /** keep = 同じ大きさならパーツを残して絵だけ差し替える（履歴は空になる）。 */
  async function openImage(w: { image: RGBAImage; name: string; token: number }, keep = false): Promise<void> {
    if (keep && snap) {
      newEpoch();
      dropCandidate();
      sessPromise = null;
      sessCtl?.abort();
      sessCtl = null;
      candCtl?.abort();
      lastStateId = 0;
    } else resetState();
    cur = { name: w.name, width: w.image.width, height: w.image.height, token: w.token, data: w.image.data, image: w.image };
    mount();
    if (tooLarge(w.image.width, w.image.height, PARTS_MAX_PIXELS)) { el.big.hidden = false; el.body.hidden = true; syncTool(); return; }
    el.big.hidden = true;
    el.body.hidden = false;
    const data = w.image.data.slice().buffer as ArrayBuffer;
    try {
      const r = await call({ type: 'open', image: { data, width: w.image.width, height: w.image.height }, ...(keep ? { keep: true } : {}) }, undefined, [data]);
      if (r.type === 'state') { opened = true; applyState(r); }
    } catch (e) { fail(e); return; }
    renderTools();
    if (active) { requestOverlay(); touchMarks(); }
  }
  let syncing: Promise<void> = Promise.resolve();
  function syncImage(): void {
    syncing = syncing.then(doSync).catch((e) => console.error(e));
  }
  async function doSync(): Promise<void> {
    if (disposed) return;
    const w = stage.getWorkingImage();
    if (!w) {
      if (cur || opened) { resetState(); cur = null; }
      showEmpty();
      syncTool();
      return;
    }
    if (!opened && !active && !snap) { cur = cur && cur.token === w.token ? cur : null; return; } // 08 を一度も開いていない間は何もしない
    if (cur && opened && cur.token === w.token) return;
    const hadParts = (snap?.parts.length ?? 0) > 0;
    if (cur && opened) {
      const sameSize = cur.width === w.image.width && cur.height === w.image.height;
      const sameName = cur.name === w.name;
      if (sameSize && sameName && sameBytes(cur.data, w.image.data)) { cur.token = w.token; cur.data = w.image.data; cur.image = w.image; return; }
      await openImage(w, sameSize && hadParts);
      if (hadParts && opened) host.toast((snap?.parts.length ?? 0) > 0 ? KEEP_NOTE : MOVED_NOTE);
      return;
    }
    await openImage(w);
  }

  // ---- 書き出し・ダイアログ -------------------------------------------------------------------
  function makeDialog(id: string, title: string, bodyHtml: string, footHtml: string): HTMLDialogElement {
    const d = document.createElement('dialog');
    d.className = 'dialog pt-dialog';
    d.id = id;
    d.setAttribute('aria-labelledby', `${id}-title`);
    d.innerHTML = `<div class="dialog-head pt-dhead"><h2 id="${id}-title">${esc(title)}</h2><button type="button" class="icon-btn" data-d="x" aria-label="閉じる">${I_CLOSE}</button></div>
      <div class="dialog-body">${bodyHtml}</div><div class="dialog-foot">${footHtml}</div>`;
    document.body.append(d);
    d.querySelector('[data-d="x"]')!.addEventListener('click', () => d.close());
    return d;
  }
  const exportDlg = makeDialog('parts-export-dialog', '書き出し', `
      <div class="pt-x-set" data-r="x-set">
        ${switchHtml('x-png', 'PNG')}
        ${switchHtml('x-svg', 'SVG', '今のベクターの設定で、パーツごとにベクター化します')}
        ${switchHtml('x-psd', 'PSD')}
        ${switchHtml('x-json', '位置情報（JSON）')}
        ${switchHtml('x-csv', '一覧（CSV）')}
      </div>
      <div class="pt-x-set pt-x-opts">
        ${switchHtml('x-trim', '余白を切り詰める', 'パーツの外接矩形で切ります。位置は位置情報に入ります')}
        ${switchHtml('x-excl', '重なりを抜く', 'どの画素も、一番手前のパーツにだけ入れます')}
        ${switchHtml('x-vis', '表示しているパーツだけ')}
      </div>
      <p class="pt-x-sum" data-r="x-sum" aria-live="polite"></p>
      <div class="pt-x-prog" data-r="x-prog" hidden>
        <div class="pt-m-bar" role="progressbar" aria-label="書き出しの進み具合" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
        <p class="pt-x-ptext" data-r="x-ptext" aria-live="polite"></p>
      </div>`,
    `<button type="button" class="btn btn-ghost" data-r="x-cancel">閉じる</button><button type="button" class="btn btn-primary" data-r="x-go">ZIP で保存</button>`);
  const xq = <T extends HTMLElement = HTMLElement>(k: string) => exportDlg.querySelector<T>(`[data-r="${k}"]`)!;
  const xin = (k: string) => exportDlg.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!;
  exportDlg.querySelectorAll<HTMLElement>('[data-help]').forEach((h) => {
    const wrap = makeHelp(h.dataset.help!, `${h.dataset.hl}の説明`, `pt-help-${helpN++}`);
    h.replaceWith(wrap);
    wrap.addEventListener('click', (e) => e.preventDefault());
  });
  const X_KEYS: [string, keyof PartsUiSettings['export']][] = [['x-png', 'png'], ['x-svg', 'svg'], ['x-psd', 'psd'], ['x-json', 'json'], ['x-csv', 'csv'], ['x-trim', 'trim'], ['x-excl', 'exclusive'], ['x-vis', 'onlyVisible']];
  let exporting: { ctl: AbortController } | null = null;
  function refreshExportDialog(): void {
    if (!exportDlg.open && !exporting) return;
    for (const [k, f] of X_KEYS) xin(k).checked = S.export[f];
    const sum = snap ? exportSummary(snap.parts, S.export) : { parts: 0, files: 0, canExport: false, approx: false };
    xq('x-sum').textContent = summaryLine(sum);
    xq<HTMLButtonElement>('x-go').disabled = !sum.canExport || !!exporting;
    for (const [k] of X_KEYS) xin(k).disabled = !!exporting;
  }
  function openExport(): void {
    if (!snap) return;
    closeMenu();
    xq('x-prog').hidden = true;
    xq('x-cancel').textContent = '閉じる';
    exportDlg.showModal();
    refreshExportDialog();
    (xq<HTMLButtonElement>('x-go').disabled ? xin('x-png') : xq<HTMLButtonElement>('x-go')).focus();
  }
  function setExportProgress(done: number, total: number, label: string): void {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const bar = xq('x-prog').querySelector<HTMLElement>('.pt-m-bar')!;
    bar.setAttribute('aria-valuenow', String(pct));
    bar.querySelector<HTMLElement>('i')!.style.width = `${pct}%`;
    xq('x-ptext').textContent = progressLine(done, total, label);
  }
  const mimeOf = (name: string) => (/\.png$/i.test(name) ? 'image/png' : /\.psd$/i.test(name) ? 'image/vnd.adobe.photoshop' : /\.json$/i.test(name) ? 'application/json' : /\.csv$/i.test(name) ? 'text/csv' : /\.svg$/i.test(name) ? 'image/svg+xml' : 'application/octet-stream');
  async function doExport(): Promise<void> {
    if (!cur || !snap || exporting) return;
    const o = { ...S.export };
    const sum = exportSummary(snap.parts, o);
    if (!sum.canExport) return;
    const ctl = new AbortController();
    exporting = { ctl };
    const my = epoch;
    xq('x-prog').hidden = false;
    xq('x-cancel').textContent = '中止';
    refreshExportDialog();
    setExportProgress(0, Math.max(1, sum.files), '書き出しを始めます');
    const exId = { id: 0 };
    const aborted = new Promise<never>((_r, rej) => ctl.signal.addEventListener('abort', () => { sendCancel(exId.id); rej(cancelled()); }, { once: true }));
    aborted.catch(() => {});
    try {
      const rep = await Promise.race([call({ type: 'export', name: cur.name, options: o }, (d, t, l) => setExportProgress(d, t, l), [], exId), aborted]);
      if (rep.type !== 'export') throw new PartsError('internal', '書き出しの返事が読めません');
      const files = rep.files.map((f) => ({ name: f.name, data: new Uint8Array(f.data) }));
      if (o.svg) {
        const targets = rep.manifest.parts.filter((p) => p.files.svg);
        const enc = new TextEncoder();
        for (let i = 0; i < targets.length; i++) {
          const p = targets[i];
          setExportProgress(i, targets.length, `SVG　${p.name}`);
          const cut = await Promise.race([call({ type: 'cut', partId: p.id, trim: true, exclusive: o.exclusive, onlyVisible: o.onlyVisible }), aborted]);
          if (cut.type !== 'cut') continue;
          const img: RGBAImage = { data: new Uint8ClampedArray(cut.image.data), width: cut.image.width, height: cut.image.height };
          const svg = await Promise.race([stage.vectorizeToSvg(img, ctl.signal), aborted]);
          files.push({ name: p.files.svg!, data: enc.encode(svg) });
          setExportProgress(i + 1, targets.length, `SVG　${p.name}`);
        }
      }
      if (ctl.signal.aborted || my !== epoch) throw cancelled();
      if (files.length === 1) {
        const f = files[0];
        const base = f.name.split('/').pop() ?? f.name;
        host.save(new Blob([f.data as BlobPart], { type: mimeOf(f.name) }), f.name.includes('/') ? `${safeFileName(stem(cur.name))}-${base}` : base);
      } else {
        host.save(new Blob([zipStore(files) as BlobPart], { type: 'application/zip' }), zipName(cur.name));
      }
      exporting = null;
      exportDlg.close();
      host.toast(`${files.length} ファイルを書き出しました`);
    } catch (e) {
      exporting = null;
      fail(e);
    } finally {
      exporting = null;
      if (exportDlg.open) { xq('x-prog').hidden = true; xq('x-cancel').textContent = '閉じる'; refreshExportDialog(); }
    }
  }
  exportDlg.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const m = X_KEYS.find(([k]) => k === t.dataset.k);
    if (!m) return;
    S.export[m[1]] = t.checked;
    persist();
    refreshExportDialog();
  });
  xq('x-go').addEventListener('click', () => void doExport());
  xq('x-cancel').addEventListener('click', () => { if (exporting) { exporting.ctl.abort(); } else exportDlg.close(); });
  exportDlg.addEventListener('cancel', () => { exporting?.ctl.abort(); });
  exportDlg.addEventListener('close', () => { exporting?.ctl.abort(); (document.querySelector('#parts-panel [data-act="export"]') as HTMLElement | null)?.focus(); });

  // レイヤーとして開く（確認 → PSD だけ書き出して 06 へ）
  const confirmDlg = makeDialog('parts-layers-dialog', 'レイヤーとして開く', `<p class="pt-confirm">今の絵を閉じて、パーツを PSD として開きます</p>`,
    `<button type="button" class="btn btn-ghost" data-r="c-no">やめる</button><button type="button" class="btn btn-primary" data-r="c-yes">開く</button>`);
  confirmDlg.querySelector('[data-r="c-no"]')!.addEventListener('click', () => confirmDlg.close());
  confirmDlg.querySelector('[data-r="c-yes"]')!.addEventListener('click', () => {
    confirmDlg.close();
    void toLayers();
  });
  function askLayers(): void { confirmDlg.showModal(); (confirmDlg.querySelector('[data-r="c-yes"]') as HTMLElement).focus(); }
  async function toLayers(): Promise<void> {
    if (!cur) return;
    const name = cur.name;
    try {
      const rep = await track(call({ type: 'export', name, options: { png: false, svg: false, psd: true, json: false, csv: false, trim: true, exclusive: false, onlyVisible: false } }));
      if (rep.type !== 'export') return;
      const f = rep.files.find((x) => /\.psd$/i.test(x.name));
      if (!f) throw new PartsError('internal', 'PSD を作れませんでした');
      await stage.openPsdInLayers(new Uint8Array(f.data), f.name);
    } catch (e) { fail(e); }
  }

  // AI のモデル
  const models: ModelsDialog = createModelsDialog({
    baseUrl: () => aiBaseUrl(),
    toast: (m, k, ms) => host.toast(m, k, ms),
    onInstalled: () => { void refreshHealth(); },
  });

  // AI で全部分ける（docs/assetmaker/autosplit-contract.md §8）
  const autosplit = createAutosplitDialog({
    baseUrl: () => aiBaseUrl(),
    toast: (m, k, ms) => host.toast(m, k, ms),
    save: (b, n) => host.save(b, n),
    image: () => (cur && opened ? { image: cur.image, name: stem(cur.name), parts: snap?.parts.length ?? 0 } : null),
    async apply(img, psd) {
      if (!cur || !opened || cur.width !== img.width || cur.height !== img.height || !sameBytes(cur.data, img.data)) return null;
      dropCandidate();
      closeMenu();
      const r = await track(call({ type: 'autosplit', psd }, undefined, [psd]));
      if (r.type !== 'state') return null;
      applyState(r);
      return { count: r.state.parts.length, note: r.state.note ?? '' };
    },
    onBusy(text) { act('autosplit').textContent = text ?? 'AI で全部分ける'; },
    toRig: host.sendToRig ? () => host.sendToRig!() : undefined,
    toCutout: host.toCutout,
  });

  // ---- 入力の配線 ------------------------------------------------------------------------------
  el.kinds.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('.pt-kind');
    if (!b || b.disabled) return;
    const kind = b.dataset.kind as PartKind;
    if (kind === 'custom') {
      el.newname.hidden = !el.newname.hidden;
      if (!el.newname.hidden) el.newnameInput.focus();
      return;
    }
    void onChip(kind);
  });
  el.newname.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = el.newnameInput.value.trim();
    if (!v) return;
    el.newnameInput.value = '';
    el.newname.hidden = true;
    void onChip('custom', v);
  });
  el.newnameInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); el.newname.hidden = true; (el.kinds.querySelector('.pt-kind-plus') as HTMLElement).focus(); } });

  ptRoot.addEventListener('click', (e) => {
    const t = e.target as Element;
    const b = t.closest<HTMLButtonElement>('button[data-act]');
    if (b && !b.disabled) {
      switch (b.dataset.act) {
        case 'undo': void undo(); break;
        case 'redo': void redo(); break;
        case 'rest': void run({ type: 'rest-to-part', name: '残り' }); break;
        case 'cands': void makeCandidates(); break;
        case 'stop': candCtl?.abort(); break;
        case 'autosplit': autosplit.open(b); break;
        case 'models': models.open(b); break;
        case 'ai-accept': void acceptCandidate(); break;
        case 'ai-cancel': dropCandidate(); break;
        case 'ai-narrow': stepSize(-1); break;
        case 'ai-wide': stepSize(1); break;
        case 'export': openExport(); break;
        case 'to-layers': askLayers(); break;
        default: break;
      }
      return;
    }
    const tool = t.closest<HTMLButtonElement>('button[data-tool]');
    if (tool && !tool.disabled) {
      if (PART_TOOL_META[tool.dataset.tool as PartTool].needsAi && !aiAllowed()) { // 公開ページで初めて押した時に見に行く
        askAi();
        void refreshHealth().then(() => { renderTools(); if (!tool.disabled) tool.click(); });
        return;
      }
      S.tool = tool.dataset.tool as PartTool;
      persist();
      dropCandidate();
      renderTools();
      return;
    }
    const seg = t.closest<HTMLButtonElement>('[data-seg] button');
    if (seg) {
      const id = (seg.closest('[data-seg]') as HTMLElement).dataset.seg;
      if (id === 'op') { op = seg.dataset.v as Op; renderOp(); }
      else if (id === 'view') { S.view = seg.dataset.v as PartsUiSettings['view']; persist(); renderSettings(); requestOverlay(); }
    }
  });
  ptRoot.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    const k = t.dataset.k;
    if (!k) return;
    if (k === 'r-tol') S.region.tolerance = Number(t.value);
    else if (k === 'r-con') S.region.contiguous = t.checked;
    else if (k === 'r-lines') S.region.includeLines = t.checked;
    else if (k === 'b-size') S.brush.size = Number(t.value);
    else if (k === 'b-hard') S.brush.hardness = Number(t.value);
    else if (k === 'v-opa') { S.opacity = Number(t.value) / 100; requestOverlay(); }
    persist();
    renderSettings();
  });
  // ワークスペース内のどこかに入った札は、空いている間だけ Alt・キーを受ける
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!active || !opened) return;
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Alt') { if (!altHeld) { altHeld = true; renderOp(); } return; }
    if (typing(e.target)) return;
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (k === 'z' || k === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) void redo();
      else if (cand && (cand.points.length > 0 || cand.box)) { undoCandStep(); }
      else void undo();
      return;
    }
    if (mod && !e.altKey && (k === 'y' || k === 'Y')) { e.preventDefault(); void redo(); return; }
    if (mod || e.altKey) return;
    if (k === 'x' || k === 'X') { e.preventDefault(); op = op === 'add' ? 'subtract' : 'add'; renderOp(); touchMarks(); return; }
    if ((k === '[' || k === ']') && tool_() === 'ai' && cand?.mask) { e.preventDefault(); stepSize(k === ']' ? 1 : -1); return; }
    if ((k === '[' || k === ']') && tool_() === 'brush') { e.preventDefault(); S.brush.size = stepBrush(S.brush.size, k === ']' ? 1 : -1); persist(); renderSettings(); brush.redraw(); return; }
    if (k === 'Enter' && cand?.mask && !interactive(e.target)) { e.preventDefault(); void acceptCandidate(); return; }
    if (k === 'Escape') {
      if (menu) { closeMenu(true); e.preventDefault(); return; }
      if (cand) { e.preventDefault(); dropCandidate(); return; }
      if (lasso.length) { lasso = []; touchMarks(); }
      return;
    }
    if (k === 'Delete' && activeId && !(e.target instanceof Element && e.target.closest('dialog'))) { e.preventDefault(); void removePart(activeId); }
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === 'Alt' && altHeld) { altHeld = false; renderOp(); if (active) e.preventDefault(); }
  };
  const onBlur = () => { if (altHeld) { altHeld = false; renderOp(); } };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  const onFocus = () => { if (active) void refreshHealth(); };
  window.addEventListener('focus', onFocus);
  const offChange = stage.onWorkingImageChange(syncImage);
  const healthTimer = window.setInterval(() => { if (active && document.visibilityState === 'visible' && ai !== 'ok') void refreshHealth(); }, HEALTH_MS);

  renderSettings();
  renderTools();
  renderAll();

  return {
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) {
        syncImage();
        void refreshHealth();
        syncing = syncing.then(() => { syncTool(); requestOverlay(); touchMarks(); showCandOverlay(); });
      } else {
        closeMenu();
        dropCandidate();
        lasso = [];
        dragBox = null;
        altHeld = false;
        clearTimeout(ovTimer);
        ovLatest = 0;
        stage.setOverlay('parts', null);
        brush.clear();
        syncTool();
        touchMarks();
        drawMarks();
      }
    },
    hasParts: () => (snap?.parts.length ?? 0) > 0,
    openExport,
    openLayers: askLayers,
    async openAutosplit(guide = false) {
      await syncing; // 絵を読み終わってから（読む前だと「分ける」を押せない）
      if (disposed || (guide && ((snap?.parts.length ?? 0) > 0 || !active || document.querySelector('dialog[open]')))) return;
      autosplit.open(null, guide);
    },
    getRigSource,
    async saveState() {
      if (!snap?.parts.length) return null;
      if (!saved) {
        const my = epoch;
        const r = await call({ type: 'dump' });
        if (r.type !== 'dump' || my !== epoch) throw cancelled();
        saved = r.state;
      }
      return { state: saved, activeId };
    },
    async loadState(state, want) {
      // 08 をまだ一度も開いていなくても、ここで今の絵を渡す
      syncing = syncing.then(async () => { const w = stage.getWorkingImage(); if (w && !(opened && cur?.token === w.token)) await openImage(w); }).catch((e) => console.error(e));
      await syncing;
      if (!opened || !cur || cur.width !== state.width || cur.height !== state.height) return false;
      const r = await run({ type: 'load', state });
      if (r?.type !== 'state') return false;
      if (want && snap?.parts.some((p) => p.id === want)) selectPart(want);
      return true;
    },
    dispose() {
      disposed = true;
      active = false;
      offChange();
      clearInterval(healthTimer);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      marksRo.disconnect();
      marks.remove();
      brush.dispose();
      if (ownedTool) viewer.clearTool(ownedTool);
      stage.setOverlay('parts', null);
      stage.setOverlay('parts-ai', null);
      worker?.terminate();
      models.dispose();
      autosplit.dispose();
      exportDlg.remove();
      confirmDlg.remove();
      closeMenu();
    },
  };
}

