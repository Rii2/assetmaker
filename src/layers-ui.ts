import type { RGBAImage } from './core/types.ts';
import { makeHelp } from './help.ts';
import './layers/layers.css';
import {
  clickSelect, collapsedAbove, expandLayers, expandTargets, extendTo, moveCursor, pruneCollapsed, pruneSelection,
  rowGone, selectAllRows, descendantsOf, type SelRow, type SelState,
} from './layers/selection.ts';
import type {
  DocReply, LayerInfo, LayerKey, LayerKind, LayerOp, LayerUpdate, PreviewResult, ProcessResult, StateEntry, UpscaleReportEntry,
} from './layers/types.ts';
import { aiBaseUrl } from './restore/client.ts';

// =============================================================================================
// PSD のレイヤー欄（左欄の一覧）
//
// 開いた PSD は psd-doc-worker.ts（worker）が持ち続ける。このモジュールは
//   - worker とのやりとり（open / set / state / save / upscale / process / preview / export / cancel）
//   - 一覧の描画と操作（選択・名前の変更・表示/非表示・消去・不透明度・グループの開閉・元の画素に戻す）
//   - 履歴の出し入れ口（palette-ui の ExtraHistoryHandler）
// を持つ。合成画像が返ったら host.onComposite() で main.ts に渡し、そちらが元画像の差し替えと再ベクター化を行う。
// 設定欄のパネル（加工の選択・プレビュー・実行）は layers/panel.ts。選択と加工の口はこのモジュールの公開 API を通す。

import type { ExtraHistoryHandler } from './palette-ui.ts';

export interface LayersHost {
  root: HTMLElement;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  /** レイヤー操作の結果の合成画像。元画像を差し替えて再ベクター化してください。 */
  onComposite(img: RGBAImage): void;
  /** レイヤー操作を履歴に積む。 */
  commit(): void;
  /** ファイルの保存。 */
  save(blob: Blob, filename: string): void;
}

export interface UpscaleOut {
  bytes: ArrayBuffer;
  report: UpscaleReportEntry[];
  warnings: string[];
  scale: number;
}

export type LayersEvent = 'open' | 'close' | 'select' | 'state';

export interface LayerTarget {
  key: LayerKey;
  name: string;
  /** 自分か親が非表示（合成画像には出ていない）。 */
  hidden: boolean;
}

/** 今の選択（グループは中身に開いた後の数）。 */
export interface SelectionInfo {
  /** 選んでいる行の数（グループを含む）。 */
  rows: number;
  /** 選択が指すレイヤーの数（グループは中身・消去済みを除く）。 */
  layers: number;
  /** そのうち加工できる枚数。 */
  processable: number;
  /** 加工できるレイヤー（上から順）。 */
  targets: LayerTarget[];
  /** 選択が指すレイヤーすべて（加工できない物も。上から順）。 */
  keys: LayerKey[];
  /** 選択がちょうど 1 行で、グループでないときのレイヤー名（書き出しのファイル名に使う）。 */
  single: string | null;
}

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?(done: number, total: number, name: string): void;
  /** AI を使う（ai-clean・AI 拡大）。接続先は aiBaseUrl()。 */
  ai?: boolean;
}

/** worker のエラー（code つき）。 */
export class DocError extends Error {
  code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'DocError';
    this.code = code;
  }
}

export interface LayersUI {
  /** 開いている PSD があるか。 */
  readonly active: boolean;
  /** 開いている PSD のファイル名（拡張子なし）。 */
  readonly baseName: string;
  /** キャンバスの大きさ。PSD が無ければ null。 */
  readonly size: { width: number; height: number } | null;
  /** 消去していない画素レイヤー（グループを除く）の数。 */
  readonly layerCount: number;
  /** 加工済み（rev > 0）のレイヤーの数。 */
  readonly processedCount: number;
  /** 加工の状態の署名（rev の並び）。外から変わったかを見る。 */
  revSignature(): string;
  /** PSD を worker で開く。成功するまで今の PSD には触らない。wanted が偽を返したら（読む間に別のファイルが選ばれた）、入れ替えずに DocError('cancelled')。 */
  open(bytes: ArrayBuffer, fileName: string, wanted?: () => boolean): Promise<RGBAImage>;
  /** PSD を閉じ、worker を終了し、欄を消す。 */
  close(): void;
  /** 開いている PSD（編集後）を高解像度化する。signal で中止（worker に cancel を送る）。 */
  upscale(scale: number, o?: RunOptions & { enlarge?: 'smooth' | 'ai' }): Promise<UpscaleOut>;
  /** 編集した PSD を保存する。 */
  savePsd(): Promise<void>;
  /** 編集した PSD の中身（保存と同じ物）。ほかの画面へそのまま渡すとき用。 */
  psdBytes(): Promise<ArrayBuffer>;
  selection(): SelectionInfo;
  selectAll(): void;
  clearSelection(): void;
  /** 加工の実行中か（setBusy で入れた値）。 */
  readonly busy: boolean;
  /** 実行中は一覧を触れなくする。 */
  setBusy(on: boolean): void;
  /** keys に加工を掛ける。成功したら履歴に 1 つ積む。中止・失敗は DocError（code 付き）で投げ、何も変わらない。 */
  process(op: LayerOp, keys: LayerKey[], o?: RunOptions): Promise<ProcessResult>;
  /** 1 枚だけ加工してみる（状態は変えない）。 */
  preview(key: LayerKey, op: LayerOp, view: 'composite' | 'solo', o?: RunOptions): Promise<PreviewResult>;
  /** keys を 1 つのファイルに書き出す。 */
  exportLayers(keys: LayerKey[], format: 'svg' | 'png', o?: RunOptions): Promise<{ bytes: ArrayBuffer; mime: string; ext: string }>;
  subscribe(cb: (ev: LayersEvent) => void): () => void;
  /** palette-ui の履歴に載せる出し入れ口。PSD が無いときは capture が undefined を返す。 */
  history: ExtraHistoryHandler;
}

const SVG = (body: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  eye: SVG('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: SVG('<path d="M10.7 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6A16.6 16.6 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/>'),
  trash: SVG('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>'),
  folder: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>'),
  chev: SVG('<path d="m9 6 6 6-6 6"/>'),
};

const BLEND_JA: Record<string, string> = {
  'pass through': '通過',
  normal: '通常',
  dissolve: 'ディザ合成',
  darken: '比較(暗)',
  multiply: '乗算',
  'color burn': '焼き込みカラー',
  'linear burn': '焼き込み(リニア)',
  'darker color': 'カラー比較(暗)',
  lighten: '比較(明)',
  screen: 'スクリーン',
  'color dodge': '覆い焼きカラー',
  'linear dodge': '覆い焼き(リニア)−加算',
  'lighter color': 'カラー比較(明)',
  overlay: 'オーバーレイ',
  'soft light': 'ソフトライト',
  'hard light': 'ハードライト',
  'vivid light': 'ビビッドライト',
  'linear light': 'リニアライト',
  'pin light': 'ピンライト',
  'hard mix': 'ハードミックス',
  difference: '差の絶対値',
  exclusion: '除外',
  subtract: '減算',
  divide: '除算',
  hue: '色相',
  saturation: '彩度',
  color: 'カラー',
  luminosity: '輝度',
};
const blendJa = (m: string | null) => (m ? (BLEND_JA[m] ?? m) : '通常');

/** 加工できない種類の札。 */
const KIND_TAG: Partial<Record<LayerKind, string>> = { text: '文字', adjustment: '調整', shape: '図形', smart: 'スマート', empty: '空' };
const HELP_TEXT = '目で表示/非表示、ゴミ箱で消去。名前はダブルクリックで変更。Ctrl / Shift で複数選択。すべて Ctrl+Z で戻せます';
const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');

interface Row extends SelRow {
  info: LayerInfo;
  key: LayerKey;
  name: string;
  hidden: boolean;
  opacity: number;
  /** 今の rev（0 = ファイルの元の画素）。 */
  rev: number;
  /** 掛けた加工の名前（opLabel）。 */
  chain: string[];
  /** 今の画素の大きさと位置。 */
  box: { w: number; h: number; left: number; top: number };
  el: HTMLElement;
  eye: HTMLButtonElement;
  thumbEl: HTMLElement;
  nameEl: HTMLElement;
  dot: HTMLElement;
  range: HTMLInputElement;
  out: HTMLElement;
  boxEl: HTMLElement;
  chainBox: HTMLElement;
  chainEl: HTMLElement;
}

type Pending = { key: string; hidden?: boolean; opacity?: number; deleted?: boolean; name?: string; rev?: 0 };
const COALESCE_MS = 120;
const WARN_FOLD = 3;

interface Rpc {
  start<T>(req: Record<string, unknown>, transfer?: Transferable[], onProgress?: (done: number, total: number, name: string) => void): { id: number; promise: Promise<T> };
  cancel(target: number): void;
  stop(): void;
}

export function createLayersUI(host: LayersHost): LayersUI {
  const root = host.root;
  root.hidden = true;
  root.innerHTML = `
    <div class="ly-head"><h3>レイヤー</h3><span class="ly-count"></span><span class="ly-help"></span></div>
    <div class="ly-list" role="tree" aria-label="レイヤー一覧" aria-multiselectable="true" tabindex="0"></div>
    <p class="ly-color" hidden></p>
    <div class="ly-warn" hidden></div>`;
  const listEl = root.querySelector<HTMLElement>('.ly-list')!;
  const countEl = root.querySelector<HTMLElement>('.ly-count')!;
  const warnEl = root.querySelector<HTMLElement>('.ly-warn')!;
  const colorEl = root.querySelector<HTMLElement>('.ly-color')!;
  root.querySelector('.ly-help')!.replaceWith(makeHelp(HELP_TEXT, 'レイヤー一覧の説明', 'ly-help-pop'));

  // ---- worker ---------------------------------------------------------------------------------
  function makeRpc(): Rpc {
    const wk = new Worker(new URL('./psd-doc-worker.ts', import.meta.url), { type: 'module' });
    let n = 0;
    const waiting = new Map<number, { res: (v: never) => void; rej: (e: Error) => void; progress?: (d: number, t: number, name: string) => void }>();
    const failAll = (err: Error) => { for (const w of waiting.values()) w.rej(err); waiting.clear(); };
    wk.onmessage = (e: MessageEvent<DocReply>) => {
      const m = e.data;
      const w = waiting.get(m.id);
      if (!w) return;
      if (m.type === 'progress') { w.progress?.(m.done, m.total, m.name); return; }
      waiting.delete(m.id);
      if (m.type === 'error') w.rej(new DocError(m.message, m.code));
      else w.res(m as never);
    };
    wk.onerror = (e) => failAll(new DocError(e.message || 'ワーカーのエラー', 'internal'));
    return {
      start<T>(req: Record<string, unknown>, transfer: Transferable[] = [], onProgress?: (d: number, t: number, name: string) => void) {
        const id = ++n;
        const promise = new Promise<T>((res, rej) => {
          waiting.set(id, { res: res as (v: never) => void, rej, progress: onProgress });
          wk.postMessage({ ...req, id }, transfer);
        });
        return { id, promise };
      },
      cancel(target: number) { wk.postMessage({ id: ++n, type: 'cancel', target }); },
      stop() { wk.terminate(); failAll(new DocError('中止しました', 'cancelled')); },
    };
  }

  // ---- 状態 -----------------------------------------------------------------------------------
  let rpc: Rpc | null = null;
  let rows: Row[] = [];
  let fileBase = '';
  let canvas: { width: number; height: number } | null = null;
  let sel: SelState = { sel: [], anchor: -1 };
  let cursor = -1;
  let busy = false;
  let renaming: { finish(commit: boolean): void } | null = null;
  let docSerial = 0; // 開き直しで古い返信を捨てる
  const pending = new Map<string, Pending>();
  let timer = 0;
  let seq = 0; // 最後に送った合成の依頼番号。これ以外の返信の合成は捨てる
  let compositeStale = false; // 見た目に効く依頼を送ったが、その合成をまだ中央へ渡していない（名前だけの依頼が追い越しても最新の合成を渡す）
  const listeners = new Set<(ev: LayersEvent) => void>();
  const emit = (ev: LayersEvent) => { for (const cb of [...listeners]) cb(ev); };

  const selRows = (): SelRow[] => rows;
  const byKey = new Map<string, number>();
  const statesOf = (): StateEntry[] => rows.map((r) => ({ key: r.key, hidden: r.hidden, opacity: r.opacity, deleted: r.deleted, name: r.name, rev: r.rev }));
  const sameStates = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const gone = (i: number) => rowGone(selRows(), i);

  // ---- worker への送信 -------------------------------------------------------------------------
  type Composite = { data: Uint8ClampedArray; width: number; height: number };
  interface Reply { composite: Composite; warnings: string[]; states?: StateEntry[]; updates?: LayerUpdate[]; missing?: LayerKey[] }

  function applyComposite(r: { composite: Composite; warnings: string[] }) {
    renderWarnings(r.warnings);
    host.onComposite({ data: r.composite.data, width: r.composite.width, height: r.composite.height });
  }

  function setPixels(r: Row, u: { rev: number; chain: string[]; thumb: RGBAImage | null; width: number; height: number; left: number; top: number }) {
    r.rev = u.rev;
    r.chain = u.chain;
    r.box = { w: u.width, h: u.height, left: u.left, top: u.top };
    r.thumbEl.replaceChildren();
    if (u.thumb) r.thumbEl.append(thumbCanvas(u.thumb));
  }
  /** 返信の updates / states / missing を行へ反映する。states は最新の返信（latest）のときだけ見る。 */
  function applyDelta(r: { updates?: LayerUpdate[]; states?: StateEntry[]; missing?: LayerKey[] }, latest: boolean) {
    for (const u of r.updates ?? []) {
      const i = byKey.get(u.key);
      if (i !== undefined) setPixels(rows[i], u);
    }
    if (latest) {
      for (const s of r.states ?? []) {
        const i = byKey.get(s.key);
        if (i === undefined) continue;
        const row = rows[i];
        if (!(renaming && cursor === i)) row.name = s.name;
        row.rev = s.rev;
      }
    }
    if (r.missing?.length) host.toast('一部のレイヤーは古い加工まで戻せませんでした', 'info', 5000);
    refresh();
    emit('state');
  }

  async function send(req: Record<string, unknown>, withComposite = true) {
    const mine = rpc;
    if (!mine) return;
    const my = ++seq;
    const serial = docSerial;
    if (withComposite) compositeStale = true;
    try {
      const r = await mine.start<Reply>(req).promise;
      if (serial !== docSerial || mine !== rpc) return;
      applyDelta(r, my === seq);
      if (my === seq && (withComposite || compositeStale)) { compositeStale = false; applyComposite(r); }
    } catch (e) {
      if (serial !== docSerial) return;
      host.toast(`レイヤーの反映に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = 0;
    if (!pending.size) return Promise.resolve();
    const changes = [...pending.values()];
    pending.clear();
    // 名前だけの変更は合成画像を変えない（再ベクター化を起こさない）。
    const visual = changes.some((c) => c.hidden !== undefined || c.opacity !== undefined || c.deleted !== undefined || c.rev !== undefined);
    return send({ type: 'set', changes }, visual);
  }
  function queue(ch: Pending) {
    pending.set(ch.key, { ...pending.get(ch.key), ...ch });
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), COALESCE_MS);
  }

  // ---- 選択 -----------------------------------------------------------------------------------
  const setSel = (next: SelState, move?: number) => {
    sel = { sel: pruneSelection(selRows(), next.sel), anchor: next.anchor };
    if (move !== undefined) cursor = move;
    refresh();
    emit('select');
  };
  function selection(): SelectionInfo {
    const live = pruneSelection(selRows(), sel.sel);
    const layers = expandLayers(selRows(), live);
    const targets = expandTargets(selRows(), live);
    return {
      rows: live.length,
      layers: layers.length,
      processable: targets.length,
      targets: targets.map((i) => ({ key: rows[i].key, name: rows[i].name, hidden: rows[i].hidden || ancestorHidden(rows[i]) })),
      keys: layers.map((i) => rows[i].key),
      single: live.length === 1 && !rows[live[0]].isGroup ? rows[live[0]].name : null,
    };
  }

  // ---- 行の操作 -------------------------------------------------------------------------------
  const ancestorHidden = (r: Row) => { for (let p = r.parent; p >= 0; p = rows[p].parent) if (rows[p].hidden) return true; return false; };

  function toggleHidden(i: number) {
    const r = rows[i];
    r.hidden = !r.hidden;
    queue({ key: r.key, hidden: r.hidden });
    refresh();
    host.commit();
  }
  function remove(idx: number[]) {
    let any = false;
    for (const i of idx) {
      if (rows[i].deleted) continue;
      any = true;
      rows[i].deleted = true;
      queue({ key: rows[i].key, deleted: true });
      for (const j of descendantsOf(selRows(), i)) if (!rows[j].deleted) { rows[j].deleted = true; queue({ key: rows[j].key, deleted: true }); }
    }
    if (!any) return;
    setSel({ sel: sel.sel, anchor: sel.anchor });
    if (cursor >= 0 && gone(cursor)) {
      const vis = selRows().map((_, i) => i).filter((i) => !gone(i) && !collapsedAbove(selRows(), i));
      cursor = vis.find((i) => i > cursor) ?? vis[vis.length - 1] ?? -1;
    }
    refresh();
    emit('state');
    host.commit();
  }
  function toggleOpen(i: number) {
    const r = rows[i];
    if (!r.isGroup) return;
    r.open = !r.open;
    sel = { sel: pruneCollapsed(selRows(), sel.sel), anchor: sel.anchor };
    if (cursor >= 0 && collapsedAbove(selRows(), cursor)) cursor = i;
    refresh();
    emit('select');
  }
  function revert(i: number) {
    const r = rows[i];
    if (r.rev === 0) return;
    r.rev = 0;
    r.chain = [];
    r.box = { w: r.info.width, h: r.info.height, left: r.info.left, top: r.info.top };
    r.thumbEl.replaceChildren();
    if (r.info.thumb) r.thumbEl.append(thumbCanvas(r.info.thumb));
    queue({ key: r.key, rev: 0 });
    refresh();
    emit('state');
    host.commit();
  }

  function startRename(i: number) {
    if (busy || rows[i].deleted) return;
    renaming?.finish(true);
    const r = rows[i];
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ly-rename';
    input.value = r.name;
    input.maxLength = 255;
    input.setAttribute('aria-label', 'レイヤー名');
    r.nameEl.hidden = true;
    r.nameEl.after(input);
    cursor = i;
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean, refocus = false) => {
      if (done) return;
      done = true;
      renaming = null;
      const v = input.value.trim();
      input.remove();
      r.nameEl.hidden = false;
      if (commit && v && v !== r.name) {
        r.name = v;
        queue({ key: r.key, name: v });
        refresh();
        emit('state');
        host.commit();
      }
      if (refocus) listEl.focus({ preventScroll: true });
    };
    renaming = { finish };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finish(true, true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false, true); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  // ---- 描画 -----------------------------------------------------------------------------------
  function thumbCanvas(t: NonNullable<LayerInfo['thumb']>): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = t.width;
    c.height = t.height;
    c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(t.data), t.width, t.height), 0, 0);
    return c;
  }

  function build(layers: LayerInfo[]) {
    rows = [];
    byKey.clear();
    const stack: number[] = []; // depth → その深さの直近のグループの行番号
    layers.forEach((info, idx) => {
      const parent = info.depth > 0 ? (stack[info.depth - 1] ?? -1) : -1;
      if (info.isGroup) stack[info.depth] = idx;
      const el = document.createElement('div');
      el.className = 'ly-row';
      el.id = `ly-row-${idx}`;
      el.dataset.i = String(idx);
      el.setAttribute('role', 'treeitem');
      el.setAttribute('aria-level', String(info.depth + 1));
      const tag = info.isGroup ? '' : KIND_TAG[info.kind];
      el.innerHTML = `
        <div class="ly-main" style="padding-left:${Math.min(info.depth, 8) * 14 + 4}px">
          <button type="button" class="ly-tw" tabindex="-1" aria-label="開閉" ${info.isGroup ? '' : 'disabled'}>${info.isGroup ? ICON.chev : ''}</button>
          <button type="button" class="ly-eye" tabindex="-1"></button>
          <span class="ly-tpos"><span class="ly-thumb"></span><i class="ly-dot" hidden></i></span>
          <span class="ly-name"></span>
          ${tag ? `<span class="ly-kind">${tag}</span>` : ''}
          <button type="button" class="ly-del" tabindex="-1" title="このレイヤーを消去" aria-label="消去">${ICON.trash}</button>
        </div>
        <div class="ly-detail" hidden>
          <label class="ly-op"><span>不透明度</span><output></output></label>
          <input type="range" min="0" max="100" step="1" aria-label="不透明度" />
          <p class="ly-box"></p>
          <p class="ly-blend">描画モード: ${blendJa(info.blendMode)}${info.isGroup ? '（グループ）' : ''}</p>
          <div class="ly-chain" hidden><span class="ly-chain-text"></span><button type="button" class="btn btn-ghost btn-sm" data-act="revert">元の画素に戻す</button></div>
        </div>`;
      const q = <T extends Element>(s: string) => el.querySelector(s) as T;
      const th = q<HTMLElement>('.ly-thumb');
      if (info.isGroup) { th.innerHTML = ICON.folder; th.classList.add('folder'); }
      else if (info.thumb) th.append(thumbCanvas(info.thumb));
      const row: Row = {
        parent, isGroup: info.isGroup, deleted: false, open: true, kind: info.kind, hasPixels: info.hasPixels,
        info, key: info.key, name: info.name, hidden: info.hidden, opacity: info.opacity, rev: 0, chain: [],
        box: { w: info.width, h: info.height, left: info.left, top: info.top },
        el, eye: q<HTMLButtonElement>('.ly-eye'), thumbEl: th, nameEl: q<HTMLElement>('.ly-name'), dot: q<HTMLElement>('.ly-dot'),
        range: q<HTMLInputElement>('input[type="range"]'), out: q<HTMLElement>('.ly-op output'),
        boxEl: q<HTMLElement>('.ly-box'), chainBox: q<HTMLElement>('.ly-chain'), chainEl: q<HTMLElement>('.ly-chain-text'),
      };
      rows.push(row);
      byKey.set(info.key, idx);
      row.range.addEventListener('input', () => {
        row.opacity = Number(row.range.value) / 100;
        row.out.textContent = `${row.range.value}%`;
        row.range.style.setProperty('--fill', `${row.range.value}%`);
        queue({ key: info.key, opacity: row.opacity });
      });
      row.range.addEventListener('change', () => host.commit());
    });
    listEl.replaceChildren(...rows.map((r) => r.el));
    sel = { sel: [], anchor: -1 };
    cursor = -1;
    refresh();
  }

  /** 状態（表示/非表示・消去・開閉・選択・名前・加工の印）を行へ反映する。行そのものは作り直さない。 */
  function refresh() {
    const R = selRows();
    const selSet = new Set(pruneSelection(R, sel.sel));
    const single = selSet.size === 1 ? [...selSet][0] : -1;
    let live = 0;
    rows.forEach((r, i) => {
      const g = rowGone(R, i);
      r.el.hidden = g || collapsedAbove(R, i);
      const dim = !r.hidden && ancestorHidden(r);
      const on = selSet.has(i);
      r.el.classList.toggle('is-hidden', r.hidden);
      r.el.classList.toggle('is-dim', dim);
      r.el.classList.toggle('is-selected', on);
      r.el.classList.toggle('is-cursor', i === cursor);
      r.el.classList.toggle('is-open', r.open);
      r.el.setAttribute('aria-selected', String(on));
      if (r.isGroup) r.el.setAttribute('aria-expanded', String(r.open));
      const label = r.name || '(名前なし)';
      if (r.nameEl.textContent !== label) r.nameEl.textContent = label;
      r.nameEl.title = label;
      const off = r.hidden || dim;
      r.eye.innerHTML = r.hidden ? ICON.eyeOff : ICON.eye;
      r.eye.title = r.hidden ? '表示する' : dim ? '親のグループが非表示です（クリックで自分も非表示）' : '非表示にする';
      r.eye.setAttribute('aria-label', r.hidden ? '表示する' : '非表示にする');
      r.eye.setAttribute('aria-pressed', String(!off));
      const chain = r.chain.join(' → ');
      r.dot.hidden = r.rev === 0;
      r.dot.title = chain ? `加工済み: ${chain}` : '加工済み';
      r.dot.setAttribute('role', 'img');
      r.dot.setAttribute('aria-label', r.rev === 0 ? '' : '加工済み');
      const detail = r.el.querySelector<HTMLElement>('.ly-detail')!;
      detail.hidden = i !== single;
      const pctV = String(Math.round(r.opacity * 100));
      if (r.range.value !== pctV) r.range.value = pctV;
      r.range.style.setProperty('--fill', `${pctV}%`);
      r.out.textContent = `${pctV}%`;
      r.boxEl.hidden = r.isGroup || r.box.w === 0;
      r.boxEl.textContent = `${fmtN(r.box.w)}×${fmtN(r.box.h)} ・ 位置 ${fmtN(r.box.left)}, ${fmtN(r.box.top)}`;
      r.chainBox.hidden = r.rev === 0;
      r.chainEl.textContent = chain;
      r.chainEl.title = chain;
      if (!g && !r.isGroup) live++;
    });
    if (cursor >= 0 && rows[cursor]) listEl.setAttribute('aria-activedescendant', rows[cursor].el.id);
    else listEl.removeAttribute('aria-activedescendant');
    countEl.textContent = `${live} 枚`;
    countEl.title = 'グループを除いた、消去していないレイヤーの数';
  }

  function renderWarnings(ws: string[]) {
    warnEl.hidden = ws.length === 0;
    warnEl.replaceChildren();
    if (!ws.length) return;
    const ul = document.createElement('ul');
    for (const w of ws) {
      const li = document.createElement('li');
      li.textContent = w;
      ul.append(li);
    }
    if (ws.length > WARN_FOLD) {
      const d = document.createElement('details');
      const s = document.createElement('summary');
      s.textContent = `合成の注意 ${ws.length} 件`;
      d.append(s, ul);
      warnEl.append(d);
    } else {
      const t = document.createElement('div');
      t.className = 'ly-warn-title';
      t.textContent = '合成の注意';
      warnEl.append(t, ul);
    }
  }

  // ---- 一覧のクリック・キー -------------------------------------------------------------------
  const rowIndexOf = (t: EventTarget | null): number => {
    const el = t instanceof Element ? t.closest<HTMLElement>('.ly-row') : null;
    return el ? Number(el.dataset.i) : -1;
  };
  listEl.addEventListener('click', (e) => {
    if (busy) return;
    const t = e.target as HTMLElement;
    const i = rowIndexOf(t);
    if (i < 0) return;
    if (t.closest('.ly-detail')) {
      if (t.closest('[data-act="revert"]')) { revert(i); listEl.focus({ preventScroll: true }); }
      return;
    }
    if (t.closest('.ly-rename')) return;
    if (t.closest('.ly-eye')) { toggleHidden(i); listEl.focus({ preventScroll: true }); return; }
    if (t.closest('.ly-del')) { remove([i]); listEl.focus({ preventScroll: true }); return; }
    if (t.closest('.ly-tw')) { toggleOpen(i); listEl.focus({ preventScroll: true }); return; }
    const st = clickSelect(selRows(), sel, i, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    setSel(st, i);
    listEl.focus({ preventScroll: true });
  });
  listEl.addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); }); // Shift+クリックで文字が選ばれないように
  listEl.addEventListener('dblclick', (e) => {
    const t = e.target as HTMLElement;
    const i = rowIndexOf(t);
    if (i < 0 || !t.closest('.ly-name, .ly-thumb')) return;
    if (!e.ctrlKey && !e.shiftKey && !e.metaKey && sel.sel.length !== 1) setSel({ sel: [i], anchor: i }, i);
    startRename(i);
  });
  listEl.addEventListener('keydown', (e) => {
    if (busy || e.target !== listEl || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const R = selRows();
    const reveal = () => { if (cursor >= 0) rows[cursor]?.el.scrollIntoView({ block: 'nearest' }); };
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const to = moveCursor(R, cursor, e.key === 'ArrowDown' ? 1 : -1);
        if (to < 0) return;
        if (e.shiftKey) setSel(extendTo(R, sel, to), to);
        else if (mod) { cursor = to; refresh(); }
        else setSel({ sel: [to], anchor: to }, to);
        reveal();
        break;
      }
      case 'ArrowRight':
      case 'ArrowLeft': {
        if (cursor < 0) return;
        const r = rows[cursor];
        if (r.isGroup && r.open === (e.key === 'ArrowLeft')) toggleOpen(cursor);
        else if (e.key === 'ArrowLeft' && r.parent >= 0) setSel({ sel: [r.parent], anchor: r.parent }, r.parent);
        else return;
        reveal();
        break;
      }
      case 'Home':
      case 'End': {
        const to = moveCursor(R, -1, e.key === 'Home' ? 1 : -1);
        if (to < 0) return;
        if (e.shiftKey) setSel(extendTo(R, sel, to), to); else setSel({ sel: [to], anchor: to }, to);
        reveal();
        break;
      }
      case ' ':
        if (cursor < 0) return;
        setSel(clickSelect(R, sel, cursor, { ctrl: true }), cursor);
        break;
      case 'a':
      case 'A':
        if (!mod) return;
        setSel({ sel: selectAllRows(R), anchor: sel.anchor }, cursor);
        break;
      case 'Escape':
        if (!sel.sel.length) return;
        setSel({ sel: [], anchor: sel.anchor });
        break;
      case 'F2':
        if (cursor < 0) return;
        startRename(cursor);
        break;
      case 'h':
      case 'H':
        if (mod || cursor < 0) return;
        toggleHidden(cursor);
        break;
      case 'Delete': {
        const live = pruneSelection(R, sel.sel);
        if (!live.length) return;
        remove(live);
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  });

  // ---- 加工・書き出し --------------------------------------------------------------------------
  function withSignal<T>(h: { id: number; promise: Promise<T> }, mine: Rpc, signal?: AbortSignal): Promise<T> {
    if (!signal) return h.promise;
    const abort = () => mine.cancel(h.id);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    return h.promise.finally(() => signal.removeEventListener('abort', abort));
  }
  const aiCfg = (o: RunOptions) => (o.ai ? { baseUrl: aiBaseUrl() } : undefined);
  const stale = () => new DocError('中止しました', 'cancelled');

  async function saveCall<T>(fn: (mine: Rpc) => Promise<T>): Promise<T> {
    const mine = rpc;
    if (!mine) throw new DocError('PSD が開かれていません', 'internal');
    const serial = docSerial;
    await flush();
    if (serial !== docSerial || mine !== rpc) throw stale();
    const r = await fn(mine);
    if (serial !== docSerial || mine !== rpc) throw stale();
    return r;
  }

  // ---- 公開 -----------------------------------------------------------------------------------
  const api: LayersUI = {
    get active() { return rpc !== null; },
    get baseName() { return fileBase; },
    get size() { return rpc ? canvas : null; },
    get busy() { return busy; },
    get layerCount() { return rows.reduce((n, r, i) => n + (!r.isGroup && !gone(i) ? 1 : 0), 0); },
    get processedCount() { return rows.reduce((n, r, i) => n + (!r.isGroup && !gone(i) && r.rev > 0 ? 1 : 0), 0); },
    revSignature: () => rows.map((r) => r.rev).join(','),
    async open(bytes, fileName, wanted) {
      const next = makeRpc();
      try {
        const r = await next.start<{ width: number; height: number; layers: LayerInfo[]; composite: Composite; warnings: string[]; color?: { note: string | null } }>(
          { type: 'open', bytes },
          [bytes],
        ).promise;
        if (wanted && !wanted()) throw stale();
        // 成功したので、前の PSD を片付けて入れ替える。
        clearTimeout(timer);
        timer = 0;
        pending.clear();
        renaming?.finish(false);
        rpc?.stop();
        rpc = next;
        docSerial++;
        seq++;
        compositeStale = false;
        busy = false;
        listEl.inert = false;
        root.classList.remove('is-busy');
        listEl.removeAttribute('aria-busy');
        fileBase = fileName.replace(/\.[^.]+$/, '') || 'image';
        canvas = { width: r.width || r.composite.width, height: r.height || r.composite.height };
        build(r.layers);
        renderWarnings(r.warnings);
        colorEl.textContent = r.color?.note ?? '';
        colorEl.hidden = !r.color?.note;
        root.hidden = false;
        emit('open');
        return { data: r.composite.data, width: r.composite.width, height: r.composite.height };
      } catch (e) {
        next.stop();
        throw e;
      }
    },
    close() {
      clearTimeout(timer);
      timer = 0;
      pending.clear();
      renaming?.finish(false);
      rpc?.stop();
      rpc = null;
      docSerial++;
      seq++;
      compositeStale = false;
      rows = [];
      byKey.clear();
      sel = { sel: [], anchor: -1 };
      cursor = -1;
      busy = false;
      listEl.inert = false;
      root.classList.remove('is-busy');
      listEl.removeAttribute('aria-busy');
      canvas = null;
      fileBase = '';
      listEl.replaceChildren();
      warnEl.replaceChildren();
      warnEl.hidden = true;
      root.hidden = true;
      emit('close');
    },
    async upscale(scale, o = {}) {
      const r = await saveCall((mine) => withSignal(
        mine.start<UpscaleOut>({ type: 'upscale', scale, enlarge: o.enlarge, ai: aiCfg({ ...o, ai: o.enlarge === 'ai' }) }, [], o.onProgress),
        mine, o.signal,
      ));
      return r;
    },
    async savePsd() {
      host.save(new Blob([await api.psdBytes()], { type: 'image/vnd.adobe.photoshop' }), `${fileBase || 'image'}-edited.psd`);
    },
    async psdBytes() {
      return (await saveCall((mine) => mine.start<{ bytes: ArrayBuffer }>({ type: 'save' }).promise)).bytes;
    },
    selection,
    selectAll() { setSel({ sel: selectAllRows(selRows()), anchor: sel.anchor }, cursor); },
    clearSelection() { setSel({ sel: [], anchor: sel.anchor }); },
    setBusy(on) {
      busy = on;
      listEl.inert = on;
      root.classList.toggle('is-busy', on);
      listEl.setAttribute('aria-busy', String(on));
      if (on) renaming?.finish(true);
    },
    async process(op, keys, o = {}) {
      const serial = docSerial;
      const r = await saveCall((mine) => withSignal(
        mine.start<ProcessResult & { composite: Composite }>({ type: 'process', keys, op, ai: aiCfg(o) }, [], o.onProgress),
        mine, o.signal,
      ));
      if (serial !== docSerial) throw stale();
      // 成功: 行を更新 → 合成を反映 → 履歴に 1 つ積む（1 回の適用 = 履歴 1 つ）。
      seq++;
      compositeStale = false;
      applyDelta(r, true);
      applyComposite(r);
      host.commit();
      return r;
    },
    async preview(key, op, view, o = {}) {
      return saveCall((mine) => withSignal(mine.start<PreviewResult>({ type: 'preview', key, op, view, ai: aiCfg(o) }), mine, o.signal));
    },
    async exportLayers(keys, format, o = {}) {
      return saveCall((mine) => withSignal(
        mine.start<{ bytes: ArrayBuffer; mime: string; ext: string }>({ type: 'export', keys, format }),
        mine, o.signal,
      ));
    },
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    history: {
      capture: () => (rpc ? statesOf() : undefined),
      restore(extra) {
        if (!rpc || !Array.isArray(extra)) return;
        const states = extra as StateEntry[];
        if (sameStates(states, statesOf())) return;
        const by = new Map(states.map((s) => [s.key, s]));
        for (const r of rows) {
          const s = by.get(r.key);
          if (!s) continue;
          r.hidden = s.hidden;
          r.opacity = s.opacity;
          r.deleted = s.deleted;
          r.name = s.name;
          if (s.rev !== r.rev) {
            r.rev = s.rev;
            if (s.rev === 0) {
              r.chain = [];
              r.box = { w: r.info.width, h: r.info.height, left: r.info.left, top: r.info.top };
              r.thumbEl.replaceChildren();
              if (r.info.thumb) r.thumbEl.append(thumbCanvas(r.info.thumb));
            }
          }
        }
        renaming?.finish(false);
        sel = { sel: pruneCollapsed(selRows(), sel.sel), anchor: sel.anchor };
        if (cursor >= 0 && gone(cursor)) cursor = -1;
        clearTimeout(timer);
        timer = 0;
        pending.clear();
        refresh();
        emit('select');
        emit('state');
        void send({ type: 'state', states });
      },
    },
  };
  return api;
}
