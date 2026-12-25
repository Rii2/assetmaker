import type { RGBAImage } from '../core/types.ts';
import { makeHelp } from '../help.ts';
import { DocError, type LayersUI, type SelectionInfo } from '../layers-ui.ts';
import { noteAi, toolName } from '../delivery/ai-log.ts';
import { aiAllowed, askAi, health as fetchHealth } from '../restore/client.ts';
import { LAYER_GPU_SHORTFALL } from '../ai/gpu-guard.ts';
import './layers.css';
import { OP_DEFAULTS, OP_META, type LayerOp, type LayerOpId, type ProcessEntry } from './types.ts';

// =============================================================================================
// レイヤーワークスペースの設定欄（#layers-panel の中身）
//   選択の行 → 加工の札 6 つ → 設定 → プレビュー → 保存と書き出し → 下端の実行（進捗・結果の札・ボタン）
// 選ぶ・名前を変える・表示を切り替えるのは左欄の一覧（layers-ui.ts）。ここは「何をするか」だけを持つ。
// 見た目の部品（札・結果の札・下端固定・進捗）は復元パネル（restore.css の rs-*）と同じ。

export interface PanelHost {
  root: HTMLElement;
  layers: LayersUI;
  /** 既存の「PSD を高解像度化…」ボタン（id はそのまま。中身の置き場へ動かす）。 */
  upscaleBtn: HTMLElement;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 編集した PSD を 10 アニメへ渡す（無ければボタンを出さない）。 */
  sendToRig?(file: File): void;
  /** 中央の表示（加工前・加工後）。null で合成画像だけに戻す。 */
  showPreview(p: { before: RGBAImage; after: RGBAImage } | null): void;
  /** Ctrl+Z と同じ。 */
  undo(): void;
  /** 下の帯の「いま動いている仕事」（加工の実行中だけ出す）。 */
  setJob?(job: { text: string; ratio?: number } | null): void;
}

export interface LayersPanel {
  /** レイヤーワークスペースにいるか。出たらプレビューを消し、AI の確認も止める。 */
  setActive(on: boolean): void;
  /** 「編集した PSD を保存」「アニメで動かす」のボタンと同じ。 */
  savePsd(): Promise<void>;
  sendToRig(): Promise<void>;
}

type Params = { [K in LayerOpId]: Extract<LayerOp, { id: K }>['params'] };
type Val = string | number | boolean;

interface SegCtl { t: 'seg'; key: string; label: string; opts: [Val, string][]; help?: string; when?: (p: Record<string, Val>) => boolean }
interface RangeCtl { t: 'range'; key: string; label: string; min: number; max: number; to: (v: number) => number; from: (ui: number) => number; fmt: (ui: number) => string; help?: string; when?: (p: Record<string, Val>) => boolean }
interface SwitchCtl { t: 'switch'; key: string; label: string; small?: string; when?: (p: Record<string, Val>) => boolean }
type Ctl = SegCtl | RangeCtl | SwitchCtl;

const OPS: LayerOpId[] = ['ai-clean', 'remove-bg', 'reduce', 'edges', 'denoise', 'redraw'];
const NEED_SERVER = 'AI サーバが必要です';
const HEALTH_MS = 30_000;
const PREVIEW_DELAY_MS = 250;
const SAVE_KEY = 'assetmaker.layers.save';

const CTLS: Record<LayerOpId, Ctl[]> = {
  'ai-clean': [
    { t: 'seg', key: 'mode', label: '種類', opts: [['illustration', 'イラスト'], ['anime', 'アニメ'], ['general', '写真']] },
    { t: 'seg', key: 'denoise', label: 'ノイズ除去', when: (p) => p.mode === 'illustration', opts: [['conservative', '控えめ'], ['none', 'なし'], ['denoise1', '弱'], ['denoise2', '中'], ['denoise3', '強']] },
    { t: 'range', key: 'strength', label: '強さ', min: 0, max: 100, to: (v) => v * 100, from: (u) => u / 100, fmt: (u) => `${Math.round(u)}%` },
  ],
  'remove-bg': [
    { t: 'seg', key: 'mode', label: '方法', opts: [['color', '縁の色'], ['ai', 'AI']] },
    { t: 'range', key: 'tolerance', label: '範囲', min: 0, max: 100, to: (v) => v, from: (u) => u, fmt: (u) => String(Math.round(u)), help: '背景の色からどれだけ離れた色まで除くか', when: (p) => p.mode !== 'ai' },
    { t: 'switch', key: 'contiguous', label: 'つながった所だけ', small: '絵の中の同じ色は残す', when: (p) => p.mode !== 'ai' },
    { t: 'seg', key: 'feather', label: '切り口のぼかし', opts: [[0, '0'], [1, '1'], [2, '2'], [3, '3']] },
  ],
  reduce: [
    { t: 'seg', key: 'colors', label: '色数', opts: [[2, '2'], [4, '4'], [8, '8'], [16, '16'], [32, '32'], [64, '64']] },
    { t: 'switch', key: 'keepEdges', label: '境目をなめらかに' },
  ],
  edges: [
    { t: 'switch', key: 'defringe', label: 'にじみを消す', small: '縁の白・黒を内側の色に' },
    { t: 'seg', key: 'shift', label: '太さ', opts: [[-2, '−2'], [-1, '−1'], [0, '0'], [1, '+1'], [2, '+2']], help: '縁を縮める・広げる（px）' },
    { t: 'seg', key: 'smooth', label: 'なめらかさ', opts: [[0, '0'], [1, '1'], [2, '2'], [3, '3']] },
  ],
  denoise: [{ t: 'seg', key: 'level', label: '強さ', opts: [[1, '弱'], [2, '中'], [3, '強']] }],
  redraw: [
    { t: 'seg', key: 'colors', label: '色数', opts: [[0, '自動'], [8, '8'], [16, '16'], [32, '32'], [64, '64']] },
    { t: 'range', key: 'smoothness', label: 'なめらかさ', min: 0, max: 100, to: (v) => v * 100, from: (u) => u / 100, fmt: (u) => String(Math.round(u)) },
  ],
};

interface Result {
  title: string;
  bad: boolean;
  meta: string;
  fid: string;
  entries: { name: string; note: string; status: ProcessEntry['status']; warn?: boolean }[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'layer';
const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');

export function createLayersPanel(host: PanelHost): LayersPanel {
  const root = host.root;
  const layers = host.layers;

  const params: Params = JSON.parse(JSON.stringify(OP_DEFAULTS)) as Params;
  params['remove-bg'].mode ??= 'color';
  let op: LayerOpId | null = null;
  let active = false;
  let aiOk: boolean | null = null;
  let matteOk: boolean | null = null; // 「背景を除く」の AI（/api/matte）が使えるか
  let aiWhy = NEED_SERVER;
  let healthTimer = 0;
  let healthBusy = false;
  let pvOn = true;
  let solo = false;
  let busy = false;
  let saving = false;
  let sending = false; // 10 アニメへ渡す PSD を作っている
  let exporting: 'svg' | 'png' | null = null;
  let prog = { done: 0, total: 0, name: '' };
  let result: Result | null = null;
  let sigAfter = '';
  let runCtl: AbortController | null = null;
  let docEpoch = 0; // PSD の開き直し・閉じるで進める。古い返信を捨てる
  let suppress = false; // 適用の直後は、次の変更までプレビューを作り直さない
  const pv = {
    token: 0, ctl: null as AbortController | null, running: false, timer: 0,
    name: '', note: '', warn: false, skipped: '', verdict: '' as '' | 'ok' | 'warn', error: '', shown: false,
  };

  // ---- DOM ------------------------------------------------------------------------------------
  const blockHtml = (id: LayerOpId) => `<div class="lp-block" data-block="${id}" hidden>${CTLS[id].map((c) => ctlHtml(id, c)).join('')}</div>`;
  const labelHtml = (c: Ctl, forId: string, out = '') =>
    `<${forId ? 'label' : 'div'} class="label" ${forId ? `for="${forId}"` : ''}><span class="label-text">${esc(c.label)}${'help' in c && c.help ? '<span data-help></span>' : ''}</span>${out}</${forId ? 'label' : 'div'}>`;
  function ctlHtml(id: LayerOpId, c: Ctl): string {
    const uid = `lp-${id}-${c.key}`;
    if (c.t === 'seg') {
      return `<div class="field" data-ctl="${c.key}">${labelHtml(c, '')}<div class="seg" role="radiogroup" aria-label="${esc(c.label)}">${c.opts.map(([v, t]) => `<button type="button" role="radio" aria-checked="false" data-k="${c.key}" data-v="${esc(String(v))}">${esc(t)}</button>`).join('')}</div></div>`;
    }
    if (c.t === 'range') {
      return `<div class="field" data-ctl="${c.key}">${labelHtml(c, uid, `<output data-out="${c.key}"></output>`)}<input type="range" id="${uid}" min="${c.min}" max="${c.max}" step="1" data-k="${c.key}" /></div>`;
    }
    return `<label class="switch" data-ctl="${c.key}"><span class="switch-text">${esc(c.label)}${c.small ? `<small>${esc(c.small)}</small>` : ''}</span><input type="checkbox" role="switch" data-k="${c.key}" /><span class="track" aria-hidden="true"></span></label>`;
  }

  root.innerHTML = `
  <div class="lp-root">
    <div class="lp-plain" data-r="plain">
      <p class="rs-empty" data-r="empty">PSD を開くと、レイヤーごとに扱えます</p>
      <div data-r="slot-plain"></div>
    </div>
    <div class="rs-body" data-r="body" hidden>
      <div class="lp-ctl" data-r="ctl">
        <div class="lp-sel">
          <span class="lp-sel-text" data-r="seltext" aria-live="polite"></span>
          <span class="lp-sel-btns">
            <button type="button" class="btn btn-ghost btn-sm" data-act="all">すべて</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="none">解除</button>
          </span>
        </div>
        <div class="presets rs-modes lp-ops" role="radiogroup" aria-label="加工" data-r="ops">
          ${OPS.map((id) => `<button type="button" role="radio" aria-checked="false" data-op="${id}"><span class="rs-mode-name">${OP_META[id].title}</span><span class="rs-mode-sub">${OP_META[id].sub}</span></button>`).join('')}
        </div>
        <div class="lp-set" data-r="settings" hidden>${OPS.map(blockHtml).join('')}</div>
        <div class="lp-prev" data-r="prev" hidden>
          <div class="lp-prev-row">
            <label class="switch lp-pv-switch" data-r="pv-switch"><span class="switch-text">プレビュー</span><input type="checkbox" role="switch" data-r="pv-on" checked /><span class="track" aria-hidden="true"></span></label>
            <button type="button" class="btn btn-secondary btn-sm lp-try" data-act="try" data-r="try" hidden>1 枚で試す</button>
            <span class="spinner lp-spin" data-r="spin" role="status" aria-label="計算中" hidden></span>
            <button type="button" class="btn btn-ghost btn-sm lp-solo" data-act="solo" data-r="solo" aria-pressed="false" data-tip="そのレイヤーだけを出す">単体</button>
          </div>
          <p class="lp-prev-target" data-r="target" hidden><span class="lp-t-name" data-r="t-name"></span><span class="lp-t-suffix" data-r="t-suffix"></span></p>
          <p class="lp-prev-note" data-r="note" hidden><span class="rs-verdict" data-r="fid" hidden></span><span data-r="note-text"></span></p>
        </div>
        <details class="section lp-save" data-r="savebox">
          <summary><span>保存と書き出し</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg></summary>
          <div class="section-body lp-save-body">
            <button type="button" class="btn btn-secondary btn-block" data-act="save-psd" data-r="save-psd">編集した PSD を保存</button>
            ${host.sendToRig ? '<button type="button" class="btn btn-secondary btn-block" data-act="to-rig" data-r="to-rig" data-tip="レイヤーをパーツにして動かします">アニメで動かす</button>' : ''}
            <div class="lp-export">
              <button type="button" class="btn btn-secondary btn-sm" data-act="exp-svg" data-r="exp-svg">SVG に書き出す</button>
              <button type="button" class="btn btn-secondary btn-sm" data-act="exp-png" data-r="exp-png">PNG に書き出す</button>
            </div>
            <div data-r="slot-save"></div>
          </div>
        </details>
      </div>
      <div class="lp-dock" data-r="dock" hidden>
        <div class="rs-run-prog" data-r="progwrap" hidden>
          <div class="rs-bar"><i data-r="bar"></i></div>
          <p class="rs-prog" data-r="prog" aria-live="polite"></p>
        </div>
        <div class="rs-card lp-card" data-r="card" hidden>
          <div class="rs-card-head">
            <span class="rs-card-title" data-r="card-title"></span>
            <button type="button" class="btn btn-ghost btn-sm lp-undo" data-act="undo">元に戻す</button>
          </div>
          <details class="lp-detail">
            <summary><span class="lp-sum" data-r="card-meta"></span><span class="lp-sum-end">内訳<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg></span></summary>
            <ul class="lp-entries" data-r="entries"></ul>
          </details>
        </div>
        <button type="button" class="btn btn-primary btn-block rs-go" data-r="go" data-act="go">適用</button>
      </div>
    </div>
  </div>`;

  const $ = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`[data-r="${k}"]`)!;
  const el = {
    plain: $('plain'), slotPlain: $('slot-plain'), body: $('body'), ctl: $('ctl'), seltext: $('seltext'), ops: $('ops'),
    settings: $('settings'), prev: $('prev'), pvSwitch: $('pv-switch'), pvOn: $<HTMLInputElement>('pv-on'), tryBtn: $<HTMLButtonElement>('try'),
    spin: $('spin'), solo: $<HTMLButtonElement>('solo'), target: $('target'), tName: $('t-name'), tSuffix: $('t-suffix'),
    note: $('note'), fid: $('fid'), noteText: $('note-text'), savebox: $<HTMLDetailsElement>('savebox'), savePsd: $<HTMLButtonElement>('save-psd'),
    toRig: root.querySelector<HTMLButtonElement>('[data-r="to-rig"]'),
    expSvg: $<HTMLButtonElement>('exp-svg'), expPng: $<HTMLButtonElement>('exp-png'), slotSave: $('slot-save'),
    dock: $('dock'), progWrap: $('progwrap'), bar: $('bar'), prog: $('prog'), card: $('card'), cardTitle: $('card-title'),
    cardMeta: $('card-meta'), entries: $('entries'), go: $<HTMLButtonElement>('go'),
  };
  const opBtns = [...el.ops.querySelectorAll<HTMLButtonElement>('button')];
  const allBtn = root.querySelector<HTMLButtonElement>('[data-act="all"]')!;
  const noneBtn = root.querySelector<HTMLButtonElement>('[data-act="none"]')!;
  // 「?」
  for (const id of OPS) {
    CTLS[id].forEach((c, i) => {
      const h = root.querySelector<HTMLElement>(`[data-block="${id}"] [data-ctl="${c.key}"] [data-help]`);
      if (h && 'help' in c && c.help) h.replaceWith(makeHelp(c.help, `${c.label}の説明`, `lp-help-${id}-${i}`));
    });
  }
  host.upscaleBtn.classList.add('btn-block');
  try { el.savebox.open = localStorage.getItem(SAVE_KEY) === '1'; } catch { /* 無視 */ }
  const scroller = () => root.closest<HTMLElement>('.inspector-scroll');
  /** 固定欄（実行ボタン）の裏に隠れないよう、保存欄の全体が固定欄の上端より上に見える位置までスクロールする。 */
  function revealSave() {
    const sc = scroller();
    if (!sc || !active || !el.savebox.open) return;
    const bottom = (el.dock.hidden ? sc.getBoundingClientRect().bottom : el.dock.getBoundingClientRect().top) - 8;
    const box = el.savebox.getBoundingClientRect();
    const over = box.bottom - bottom;
    if (over > 0) sc.scrollTop += Math.min(over, Math.max(0, box.top - sc.getBoundingClientRect().top - 4));
  }
  el.savebox.addEventListener('toggle', () => {
    try { localStorage.setItem(SAVE_KEY, el.savebox.open ? '1' : '0'); } catch { /* 無視 */ }
    if (el.savebox.open) requestAnimationFrame(revealSave);
  });
  // キーボードのフォーカスが固定欄の裏へ行かないよう、スクロールの余白を固定欄の高さに合わせる
  const dockRo = new ResizeObserver(() => {
    const sc = scroller();
    if (sc) sc.style.scrollPaddingBottom = active && !el.dock.hidden ? `${el.dock.offsetHeight + 8}px` : '';
    if (el.savebox.open) revealSave();
  });
  dockRo.observe(el.dock);

  // ---- 派生値 ---------------------------------------------------------------------------------
  const setTip = (b: HTMLElement, why: string | null) => { if (why) b.dataset.tip = why; else delete b.dataset.tip; };
  const info = (): SelectionInfo => layers.selection();
  function buildOp(): LayerOp {
    const id = op!;
    const p = { ...params[id] } as Record<string, Val>;
    if (id === 'ai-clean' && p.mode !== 'illustration') p.denoise = 'none';
    return { id, params: p } as unknown as LayerOp;
  }
  const isAi = () => op === 'ai-clean' || (op === 'remove-bg' && params['remove-bg'].mode === 'ai');
  const aiBlock = () => (isAi() && (op === 'ai-clean' ? aiOk : matteOk) !== true ? (aiWhy || NEED_SERVER) : null);

  /** 実行（適用）できない理由。できるなら null。 */
  function goProblem(s: SelectionInfo): string | null {
    if (s.rows === 0) return 'レイヤーを選ぶと使えます';
    if (s.processable === 0) return '加工できるレイヤーがありません';
    return aiBlock();
  }

  // ---- 描画 -----------------------------------------------------------------------------------
  function renderSettings() {
    el.settings.hidden = !op;
    for (const b of el.settings.querySelectorAll<HTMLElement>('[data-block]')) b.hidden = b.dataset.block !== op;
    if (!op) return;
    const p = params[op] as unknown as Record<string, Val>;
    CTLS[op].forEach((c) => {
      const f = el.settings.querySelector<HTMLElement>(`[data-block="${op}"] [data-ctl="${c.key}"]`)!;
      if (c.t === 'seg') {
        f.hidden = c.when ? !c.when(p) : false;
        f.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
          b.setAttribute('aria-checked', String(b.dataset.v === String(p[c.key])));
          const noAi = op === 'remove-bg' && c.key === 'mode' && b.dataset.v === 'ai' && matteOk !== true && aiAllowed(); // サーバが無ければ AI は選べない
          b.disabled = noAi;
          setTip(b, noAi ? (aiWhy || NEED_SERVER) : null);
        });
      } else if (c.t === 'range') {
        f.hidden = c.when ? !c.when(p) : false;
        const inp = f.querySelector<HTMLInputElement>('input')!;
        const ui = c.to(p[c.key] as number);
        inp.value = String(Math.round(ui));
        inp.style.setProperty('--fill', `${((ui - c.min) / (c.max - c.min)) * 100}%`);
        f.querySelector('output')!.textContent = c.fmt(ui);
      } else {
        f.hidden = c.when ? !c.when(p) : false;
        f.querySelector<HTMLInputElement>('input')!.checked = p[c.key] === true;
      }
    });
  }

  function renderCard() {
    el.card.hidden = !result;
    if (!result) return;
    el.cardTitle.textContent = result.title;
    el.cardTitle.classList.toggle('lp-bad', result.bad);
    // 忠実度を先に、省いた・失敗は 0 のときは出さない（1 行にまとめる）
    const sum = [result.fid, result.meta].filter(Boolean).join(' ・ ');
    el.cardMeta.textContent = sum;
    el.cardMeta.title = sum;
    el.entries.replaceChildren(...result.entries.map((e) => {
      const li = document.createElement('li');
      const n = document.createElement('span');
      n.className = 'lp-e-name';
      n.textContent = e.name || '(名前なし)';
      n.title = e.name;
      const t = document.createElement('span');
      t.className = `lp-e-note lp-e-${e.status}${e.warn ? ' lp-e-failed' : ''}`;
      t.textContent = e.note;
      t.title = e.note;
      li.append(n, t);
      return li;
    }));
  }

  function renderPreview() {
    const s = info();
    const show = !!op && s.processable > 0;
    el.prev.hidden = !op;
    el.pvSwitch.hidden = isAi();
    el.tryBtn.hidden = !isAi();
    el.pvOn.checked = pvOn;
    el.solo.setAttribute('aria-pressed', String(solo));
    el.spin.hidden = !(pv.running && !isAi());
    const first = s.targets[0];
    el.target.hidden = !op || !first;
    if (first) {
      el.tName.textContent = first.name || '(名前なし)';
      el.tName.title = first.name;
      el.tSuffix.textContent = (isAi() ? (pv.shown || pv.running ? ' で確認中' : ' で試せます') : (pvOn ? ' で確認中' : ' で確認できます')) + (first.hidden ? '（非表示なので単体で表示）' : '');
    }
    // 一言
    const text = pv.error || (pv.skipped ? `このレイヤーには掛けられません（${pv.skipped}）` : pv.note);
    const noteOn = !!text && show;
    el.note.hidden = !noteOn;
    el.note.classList.toggle('is-warn', !!pv.error || pv.warn);
    el.note.classList.toggle('is-muted', !pv.error && !!pv.skipped);
    el.fid.hidden = !(noteOn && pv.verdict);
    if (pv.verdict) {
      el.fid.textContent = pv.verdict === 'ok' ? '良好' : '注意';
      el.fid.className = `rs-verdict rs-${pv.verdict}`;
    }
    el.noteText.textContent = text;
    // AI の「1 枚で試す」
    const why = !first ? (s.rows === 0 ? 'レイヤーを選ぶと使えます' : '加工できるレイヤーがありません') : aiBlock();
    el.tryBtn.textContent = pv.running ? '中止' : '1 枚で試す';
    el.tryBtn.disabled = !pv.running && why !== null;
    setTip(el.tryBtn, pv.running ? null : why);
    el.pvOn.disabled = !first;
  }

  function render() {
    const has = layers.active;
    el.plain.hidden = has;
    el.body.hidden = !has;
    const slot = has ? el.slotSave : el.slotPlain;
    if (host.upscaleBtn.parentElement !== slot) slot.append(host.upscaleBtn);
    if (!has) return;
    const s = info();
    // 選択の行
    el.seltext.classList.toggle('is-muted', s.rows === 0);
    const main = s.rows === 0 ? 'レイヤーを選ぶと加工できます' : `${fmtN(s.layers)} 枚を選択`;
    const sub = s.rows > 0 && s.processable < s.layers ? ` ・ 加工できるのは ${fmtN(s.processable)} 枚` : '';
    el.seltext.replaceChildren();
    const mainEl = document.createElement('span');
    mainEl.className = 'lp-sel-main';
    mainEl.textContent = main;
    el.seltext.append(mainEl);
    if (sub) {
      const subEl = document.createElement('span');
      subEl.className = 'lp-sel-sub';
      subEl.textContent = sub;
      el.seltext.append(subEl);
    }
    el.seltext.title = main + sub;
    allBtn.disabled = layers.layerCount === 0;
    noneBtn.disabled = s.rows === 0;
    // 加工の札
    opBtns.forEach((b) => {
      const id = b.dataset.op as LayerOpId;
      b.setAttribute('aria-checked', String(id === op));
      const block = OP_META[id].needsAi && aiOk !== true && aiAllowed();
      b.disabled = block;
      setTip(b, block ? aiWhy : null);
    });
    renderSettings();
    renderPreview();
    // 保存と書き出し
    const none = s.layers === 0;
    const making = saving || sending || exporting !== null;
    el.savePsd.disabled = making;
    el.savePsd.textContent = saving ? '保存中…' : '編集した PSD を保存';
    if (el.toRig) {
      el.toRig.disabled = making;
      el.toRig.textContent = sending ? '送っています…' : 'アニメで動かす';
    }
    for (const [b, f, label] of [[el.expSvg, 'svg', 'SVG に書き出す'], [el.expPng, 'png', 'PNG に書き出す']] as const) {
      b.disabled = none || making;
      b.textContent = exporting === f ? '書き出し中…' : label;
      setTip(b, none ? 'レイヤーを選ぶと使えます' : null);
    }
    // 実行
    el.dock.hidden = !op;
    el.ctl.inert = busy;
    el.ctl.setAttribute('aria-busy', String(busy));
    el.ctl.classList.toggle('is-busy', busy);
    el.progWrap.hidden = !busy;
    host.setJob?.(busy ? (prog.total ? { text: `加工 ${fmtN(prog.done)}/${fmtN(prog.total)}` .replace(' ', '\u00A0') } : { text: '加工' }) : null);
    if (busy) {
      el.prog.textContent = prog.total ? `${fmtN(prog.done)} / ${fmtN(prog.total)}　${prog.name}` : '準備中';
      el.bar.style.width = `${prog.total ? Math.round((prog.done / prog.total) * 100) : 0}%`;
    }
    renderCard();
    const why = goProblem(s);
    el.go.textContent = busy ? '中止' : `${fmtN(s.processable)} 枚に適用`;
    el.go.className = `btn ${busy ? 'btn-secondary' : 'btn-primary'} btn-block rs-go`;
    el.go.disabled = !busy && why !== null;
    setTip(el.go, busy ? null : why);
  }

  // ---- プレビュー -----------------------------------------------------------------------------
  function clearPreview() {
    clearTimeout(pv.timer);
    pv.timer = 0;
    pv.token++;
    pv.ctl?.abort();
    pv.ctl = null;
    pv.running = false;
    pv.note = pv.skipped = pv.error = '';
    pv.warn = false;
    pv.verdict = '';
    if (pv.shown) host.showPreview(null);
    pv.shown = false;
  }
  const canPreview = () => active && layers.active && !!op && !isAi() && pvOn && info().processable > 0 && !busy && !suppress;

  async function runPreview() {
    const s = info();
    const first = s.targets[0];
    if (!op || !first || busy) { clearPreview(); render(); return; }
    pv.ctl?.abort();
    const ctl = new AbortController();
    pv.ctl = ctl;
    const my = ++pv.token;
    const epoch = docEpoch;
    pv.running = true;
    pv.error = '';
    render();
    try {
      // 非表示のレイヤーは合成画像に出ていないので、そのまま比べても変わって見えない。単体で出す。
      const r = await layers.preview(first.key, buildOp(), solo || first.hidden ? 'solo' : 'composite', { signal: ctl.signal, ai: isAi() });
      if (my !== pv.token || epoch !== docEpoch) return;
      pv.running = false;
      pv.note = r.note ?? '';
      pv.warn = !!r.warn;
      pv.skipped = r.skipped ?? '';
      pv.verdict = r.report ? r.report.verdict : '';
      if (r.skipped) {
        if (pv.shown) host.showPreview(null);
        pv.shown = false;
      } else {
        host.showPreview({ before: r.before, after: r.after });
        pv.shown = true;
      }
    } catch (e) {
      if (my !== pv.token || epoch !== docEpoch) return;
      pv.running = false;
      const code = e instanceof DocError ? e.code : undefined;
      if (code === 'cancelled') { pv.error = ''; }
      else {
        if (code === 'ai_unavailable') { aiOk = false; matteOk = false; aiWhy = NEED_SERVER; }
        pv.error = code === 'gpu_busy' ? LAYER_GPU_SHORTFALL : code === 'ai_unavailable' ? NEED_SERVER : e instanceof Error ? e.message : String(e);
        if (pv.shown) host.showPreview(null);
        pv.shown = false;
      }
    } finally {
      if (my === pv.token) { pv.running = false; pv.ctl = null; }
      render();
    }
  }

  /** 選択・加工・設定が変わった。プレビューを作り直す（AI は自動では作らない）。 */
  function touch(resetResult = false) {
    suppress = false;
    if (resetResult) { result = null; }
    if (!op || !layers.active) { clearPreview(); render(); return; }
    if (isAi()) { clearPreview(); render(); return; }
    clearTimeout(pv.timer);
    if (!canPreview()) { clearPreview(); render(); return; }
    pv.timer = window.setTimeout(() => void runPreview(), PREVIEW_DELAY_MS);
    render();
  }

  // ---- 実行 -----------------------------------------------------------------------------------
  async function run() {
    if (busy || !op || !layers.active) return;
    const s = info();
    if (goProblem(s) !== null) return;
    const operation = buildOp();
    const label = OP_META[operation.id].title;
    const epoch = docEpoch;
    clearPreview();
    suppress = true;
    result = null;
    busy = true;
    prog = { done: 0, total: s.processable, name: '' };
    const ctl = new AbortController();
    runCtl = ctl;
    layers.setBusy(true);
    render();
    try {
      const r = await layers.process(operation, s.keys, {
        signal: ctl.signal,
        ai: isAi(),
        onProgress: (done, total, name) => { prog = { done, total, name }; render(); },
      });
      if (epoch !== docEpoch) return;
      const done = r.results.filter((e) => e.status === 'done');
      const skipped = r.results.filter((e) => e.status === 'skipped').length;
      const failed = r.results.filter((e) => e.status === 'failed').length;
      const none = done.length === 0;
      if (!none && isAi()) {
        const o = operation; const engine = o.id === 'remove-bg' ? 'isnet-anime' : o.id === 'ai-clean' && o.params.mode === 'illustration' ? 'realcugan' : 'realesrgan';
        noteAi({ step: `レイヤーの加工（${label}）`, tool: toolName(engine), model: '', scope: 'image' });
      }
      const fidOk = done.filter((e) => e.report && e.report.verdict === 'ok').length;
      const fidWarn = done.filter((e) => e.report && e.report.verdict === 'warn').length;
      result = {
        title: none ? '適用できるレイヤーがありませんでした' : `${fmtN(done.length)} 枚に適用しました`,
        bad: none,
        meta: [skipped ? `省いた ${fmtN(skipped)} 枚` : '', failed ? `失敗 ${fmtN(failed)} 枚` : ''].filter(Boolean).join(' ・ '),
        fid: operation.id === 'ai-clean' && done.length ? `忠実度　良好 ${fmtN(fidOk)} ・ 注意 ${fmtN(fidWarn)}` : '',
        entries: r.results.map((e) => ({
          name: e.name,
          status: e.status,
          warn: e.status === 'done' && e.warn === true,
          note: e.status === 'done' ? (e.warn ? `注意: ${e.note ?? label}` : (e.note ?? label)) : e.status === 'skipped' ? `省いた: ${e.note ?? ''}` : `失敗: ${e.note ?? ''}`,
        })),
      };
      sigAfter = layers.revSignature();
    } catch (e) {
      if (epoch !== docEpoch) return;
      const code = e instanceof DocError ? e.code : undefined;
      if (code === 'cancelled') host.toast('中止しました');
      else if (code === 'ai_unavailable') { aiOk = false; matteOk = false; aiWhy = NEED_SERVER; host.toast(NEED_SERVER, 'error', 6000); }
      else if (code === 'gpu_busy') host.toast(LAYER_GPU_SHORTFALL, 'error', 9000);
      else if (code === 'too_large') host.toast(e instanceof Error ? e.message : '一度に加工する枚数が多すぎます', 'error', 7000);
      else host.toast(`加工に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 7000);
    } finally {
      if (runCtl === ctl) runCtl = null;
      if (epoch === docEpoch) {
        busy = false;
        layers.setBusy(false);
        render();
      }
    }
  }

  const cancelRun = () => { runCtl?.abort(); };

  // ---- 保存・書き出し -------------------------------------------------------------------------
  async function savePsd() {
    if (saving || sending || exporting) return;
    const epoch = docEpoch;
    saving = true;
    render();
    try { await layers.savePsd(); }
    catch (e) { if (epoch === docEpoch) host.toast(`PSD の保存に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000); }
    finally { saving = false; render(); }
  }
  /** 保存したファイルを 10 で開くのと同じ物を、ファイルを経ずに渡す。名前は「-edited」を付けない（キャラクターの名前になる）。 */
  async function sendToRig() {
    if (!host.sendToRig || saving || sending || exporting) return;
    const epoch = docEpoch;
    sending = true;
    render();
    try {
      const bytes = await layers.psdBytes();
      if (epoch === docEpoch) host.sendToRig(new File([bytes], `${layers.baseName || 'image'}.psd`, { type: 'image/vnd.adobe.photoshop' }));
    } catch (e) {
      if (epoch === docEpoch) host.toast(`アニメへ送れませんでした: ${e instanceof Error ? e.message : e}`, 'error', 6000);
    } finally { sending = false; render(); }
  }
  async function exportAs(fmt: 'svg' | 'png') {
    const s = info();
    if (saving || sending || exporting || s.layers === 0) return;
    const epoch = docEpoch;
    exporting = fmt;
    render();
    try {
      const m = await layers.exportLayers(s.keys, fmt);
      if (epoch !== docEpoch) return;
      const base = layers.baseName || 'image';
      const name = s.single !== null ? `${fileSafe(base)}-${fileSafe(s.single)}` : `${fileSafe(base)}-layers`;
      host.save(new Blob([m.bytes], { type: m.mime }), `${name}.${fmt}`);
    } catch (e) {
      if (epoch === docEpoch) host.toast(`書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
    } finally { exporting = null; render(); }
  }

  // ---- AI サーバ ------------------------------------------------------------------------------
  async function checkHealth() {
    if (healthBusy) return;
    healthBusy = true;
    const was = aiOk;
    const wasM = matteOk;
    try {
      const h = await fetchHealth();
      aiOk = Object.values(h.modes).some((m) => m.available);
      matteOk = h.matte?.available === true;
      aiWhy = aiOk || matteOk ? '' : 'このサーバでは使えません';
    } catch {
      aiOk = false;
      matteOk = false;
      aiWhy = NEED_SERVER;
    } finally {
      healthBusy = false;
    }
    if (was !== aiOk || wasM !== matteOk) render();
  }

  /** 公開ページで初めて AI の要るボタンを押した時: サーバを見に行き、使えれば押し直す。 */
  function pressWithAi(btn: HTMLButtonElement): void {
    askAi();
    void checkHealth().then(() => { render(); if (!btn.disabled) btn.click(); });
  }

  // ---- 操作 -----------------------------------------------------------------------------------
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const opBtn = t.closest<HTMLButtonElement>('button[data-op]');
    if (opBtn) {
      if (opBtn.disabled || busy) return;
      const id = opBtn.dataset.op as LayerOpId;
      if (OP_META[id].needsAi && !aiAllowed()) { pressWithAi(opBtn); return; }
      op = op === id ? null : id;
      result = null;
      touch();
      return;
    }
    const kb = t.closest<HTMLButtonElement>('button[data-k]');
    if (kb && op) {
      const c = CTLS[op].find((x) => x.key === kb.dataset.k);
      if (!c || c.t !== 'seg' || kb.disabled) return;
      const v = c.opts.find(([val]) => String(val) === kb.dataset.v)?.[0];
      if (v === undefined) return;
      if (op === 'remove-bg' && v === 'ai' && !aiAllowed()) { pressWithAi(kb); return; }
      (params[op] as unknown as Record<string, Val>)[c.key] = v;
      touch();
      return;
    }
    const b = t.closest<HTMLButtonElement>('button[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'all': layers.selectAll(); break;
      case 'none': layers.clearSelection(); break;
      case 'go': if (busy) cancelRun(); else void run(); break;
      case 'try': if (pv.running) { pv.ctl?.abort(); pv.token++; pv.running = false; render(); } else void runPreview(); break;
      case 'solo': solo = !solo; touch(); break;
      case 'save-psd': void savePsd(); break;
      case 'to-rig': void sendToRig(); break;
      case 'exp-svg': void exportAs('svg'); break;
      case 'exp-png': void exportAs('png'); break;
      case 'undo': host.undo(); break;
    }
  });
  root.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!op || t.type !== 'range' || !t.dataset.k) return;
    const c = CTLS[op].find((x) => x.key === t.dataset.k);
    if (!c || c.t !== 'range') return;
    (params[op] as unknown as Record<string, Val>)[c.key] = c.from(Number(t.value));
    renderSettings();
    touch();
  });
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t === el.pvOn) { pvOn = el.pvOn.checked; touch(); return; }
    if (!op || t.type !== 'checkbox' || !t.dataset.k) return;
    (params[op] as unknown as Record<string, Val>)[t.dataset.k] = t.checked;
    touch();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    const t = e.target as HTMLElement;
    if (t.closest('button, summary, select, a')) return;
    if (!el.go.disabled && !el.dock.hidden) { e.preventDefault(); void run(); }
  });
  // 実行中は Ctrl+Z / Ctrl+Y を通さない（worker の処理と履歴がずれる）。
  window.addEventListener('keydown', (e) => {
    if (!busy) return;
    if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // Esc: 実行中（または AI の確認中）で、ほかの Esc の持ち主（「?」・ダイアログ）がいないとき中止する。
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !active || e.defaultPrevented) return;
    if (document.querySelector('dialog[open], .about-pop:not([hidden]), .help-wrap.open')) return;
    if (busy) { e.preventDefault(); cancelRun(); }
    else if (pv.running && isAi()) { e.preventDefault(); pv.ctl?.abort(); pv.token++; pv.running = false; render(); }
  });

  // ---- レイヤーの変化 -------------------------------------------------------------------------
  layers.subscribe((ev) => {
    if (ev === 'open' || ev === 'close') {
      docEpoch++;
      runCtl?.abort();
      busy = false;
      result = null;
      clearPreview();
      suppress = false;
      render();
      if (ev === 'open' && active) void checkHealth();
      return;
    }
    if (ev === 'select') { touch(true); return; }
    // 'state': 加工の状態が外から変わった（Ctrl+Z など）ら結果の札は古い。自分の適用の直後は残す。
    if (result && layers.revSignature() !== sigAfter) { result = null; suppress = false; }
    if (!busy && op && !isAi() && !suppress) touch(); else render();
  });

  render();
  return {
    savePsd,
    sendToRig,
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) {
        void checkHealth();
        healthTimer = window.setInterval(() => { if (!document.hidden) void checkHealth(); }, HEALTH_MS);
        suppress = false;
        const sc = scroller();
        if (sc && !el.dock.hidden) sc.style.scrollPaddingBottom = `${el.dock.offsetHeight + 8}px`;
        touch();
      } else {
        const sc = scroller();
        if (sc) sc.style.scrollPaddingBottom = '';
        clearInterval(healthTimer);
        healthTimer = 0;
        clearPreview();
        render();
      }
    },
  };
}
