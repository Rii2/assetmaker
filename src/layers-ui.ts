import type { RGBAImage } from './core/types.ts';
import type { ExtraHistoryHandler } from './palette-ui.ts';
import type { DocReply, LayerInfo, StateEntry } from './psd-doc-worker.ts';

// =============================================================================================
// PSD のレイヤー欄
//
// 開いた PSD は psd-doc-worker.ts（worker）が持ち続ける。このモジュールは
//   - worker とのやりとり（open / set / state / save / upscale）
//   - レイヤー欄の描画と操作（表示/非表示・消去・不透明度・グループの開閉）
//   - 履歴の出し入れ口（palette-ui の ExtraHistoryHandler）
// を持つ。合成画像が返ったら host.onComposite() で main.ts に渡し、そちらが元画像の差し替えと再ベクター化を行う。

export interface LayersHost {
  root: HTMLElement;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  /** レイヤー操作の結果の合成画像。元画像を差し替えて再ベクター化してください。 */
  onComposite(img: RGBAImage): void;
  /** レイヤー操作を履歴に積む。 */
  commit(): void;
  /** PSD の保存。 */
  save(blob: Blob, filename: string): void;
}

export interface UpscaleOut {
  bytes: ArrayBuffer;
  report: { name: string; method: 'vector' | 'smooth' | 'skipped'; note?: string }[];
  warnings: string[];
  scale: number;
}

export interface LayersUI {
  /** 開いている PSD があるか。 */
  readonly active: boolean;
  /** 開いている PSD のファイル名（拡張子なし）。 */
  readonly baseName: string;
  /** PSD を worker で開く。成功するまで今の PSD には触らない。 */
  open(bytes: ArrayBuffer, fileName: string): Promise<RGBAImage>;
  /** PSD を閉じ、worker を終了し、欄を消す。 */
  close(): void;
  /** 編集後の PSD を worker に作らせる。 */
  upscale(scale: number): Promise<UpscaleOut>;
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

interface Row {
  info: LayerInfo;
  /** 親（グループ）の行番号。最上位は -1。 */
  parent: number;
  hidden: boolean;
  opacity: number;
  deleted: boolean;
  open: boolean; // グループの開閉（履歴には載せない）
  el: HTMLElement;
  eye: HTMLButtonElement;
  range: HTMLInputElement;
  out: HTMLElement;
}

type Pending = { key: string; hidden?: boolean; opacity?: number; deleted?: boolean };
const COALESCE_MS = 120;
const WARN_FOLD = 3;

export function createLayersUI(host: LayersHost): LayersUI {
  const root = host.root;
  root.hidden = true;
  root.innerHTML = `
    <div class="ly-head"><h3>レイヤー</h3><span class="ly-count"></span></div>
    <div class="ly-list" role="tree" aria-label="レイヤー一覧"></div>
    <div class="ly-foot">
      <button type="button" class="btn btn-secondary btn-sm" data-act="save">編集した PSD を保存</button>
    </div>
    <p class="hint ly-hint">目のアイコンで表示/非表示、ゴミ箱で消去。操作はプレビュー・ベクター化・PSD の保存・高解像度化に反映され、Ctrl+Z で戻せます。</p>
    <div class="ly-warn" hidden></div>`;
  const listEl = root.querySelector<HTMLElement>('.ly-list')!;
  const countEl = root.querySelector<HTMLElement>('.ly-count')!;
  const warnEl = root.querySelector<HTMLElement>('.ly-warn')!;
  const saveBtn = root.querySelector<HTMLButtonElement>('[data-act="save"]')!;

  // ---- worker ---------------------------------------------------------------------------------
  interface Rpc {
    call<T>(req: Record<string, unknown>, transfer?: Transferable[]): Promise<T>;
    stop(): void;
  }
  function makeRpc(): Rpc {
    const wk = new Worker(new URL('./psd-doc-worker.ts', import.meta.url), { type: 'module' });
    let n = 0;
    const waiting = new Map<number, { res: (v: never) => void; rej: (e: Error) => void }>();
    const failAll = (err: Error) => { for (const w of waiting.values()) w.rej(err); waiting.clear(); };
    wk.onmessage = (e: MessageEvent<DocReply>) => {
      const m = e.data;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.type === 'error') w.rej(new Error(m.message));
      else w.res(m as never);
    };
    wk.onerror = (e) => failAll(new Error(e.message || 'ワーカーのエラー'));
    return {
      call<T>(req: Record<string, unknown>, transfer: Transferable[] = []) {
        const id = ++n;
        return new Promise<T>((res, rej) => {
          waiting.set(id, { res: res as (v: never) => void, rej });
          wk.postMessage({ ...req, id }, transfer);
        });
      },
      stop() { wk.terminate(); failAll(new Error('cancelled')); },
    };
  }

  // ---- 状態 -----------------------------------------------------------------------------------
  let rpc: Rpc | null = null;
  let rows: Row[] = [];
  let fileBase = '';
  let selected = -1;
  let docSerial = 0; // 開き直しで古い返信を捨てる
  const pending = new Map<string, Pending>();
  let timer = 0;
  let seq = 0; // 最後に送った合成の依頼番号。これ以外の返信は捨てる

  const statesOf = (): StateEntry[] => rows.map((r) => ({ key: r.info.key, hidden: r.hidden, opacity: r.opacity, deleted: r.deleted, name: r.info.name, rev: 0 }));
  const sameStates = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // ---- worker への送信 -------------------------------------------------------------------------
  function applyReply(r: { composite: { data: Uint8ClampedArray; width: number; height: number }; warnings: string[] }) {
    renderWarnings(r.warnings);
    host.onComposite({ data: r.composite.data, width: r.composite.width, height: r.composite.height });
  }

  async function send(req: Record<string, unknown>) {
    const mine = rpc;
    if (!mine) return;
    const my = ++seq;
    const serial = docSerial;
    try {
      const r = await mine.call<{ composite: { data: Uint8ClampedArray; width: number; height: number }; warnings: string[] }>(req);
      if (my === seq && serial === docSerial && mine === rpc) applyReply(r);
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
    return send({ type: 'set', changes });
  }
  function queue(ch: Pending) {
    pending.set(ch.key, { ...pending.get(ch.key), ...ch });
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), COALESCE_MS);
  }

  // ---- 行の操作 -------------------------------------------------------------------------------
  const descendants = (i: number): number[] => {
    const out: number[] = [];
    const d = rows[i].info.depth;
    for (let j = i + 1; j < rows.length && rows[j].info.depth > d; j++) out.push(j);
    return out;
  };
  const ancestorHidden = (r: Row) => { for (let p = r.parent; p >= 0; p = rows[p].parent) if (rows[p].hidden) return true; return false; };
  const ancestorDeleted = (r: Row) => { for (let p = r.parent; p >= 0; p = rows[p].parent) if (rows[p].deleted) return true; return false; };
  const collapsedAbove = (r: Row) => { for (let p = r.parent; p >= 0; p = rows[p].parent) if (!rows[p].open) return true; return false; };

  function toggleHidden(i: number) {
    const r = rows[i];
    r.hidden = !r.hidden;
    queue({ key: r.info.key, hidden: r.hidden });
    refresh();
    host.commit();
  }
  function remove(i: number) {
    const r = rows[i];
    if (r.deleted) return;
    for (const j of [i, ...descendants(i)]) {
      rows[j].deleted = true;
      queue({ key: rows[j].info.key, deleted: true });
    }
    if (selected >= 0 && (selected === i || descendants(i).includes(selected))) selected = -1;
    refresh();
    host.commit();
  }
  function select(i: number) {
    selected = selected === i ? -1 : i;
    refresh();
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
    const stack: number[] = []; // depth → その深さの直近のグループの行番号
    layers.forEach((info, idx) => {
      const parent = info.depth > 0 ? (stack[info.depth - 1] ?? -1) : -1;
      if (info.isGroup) stack[info.depth] = idx;
      const el = document.createElement('div');
      el.className = 'ly-row';
      el.setAttribute('role', 'treeitem');
      el.innerHTML = `
        <div class="ly-main" style="padding-left:${Math.min(info.depth, 8) * 14}px">
          <button type="button" class="ly-tw" aria-label="開閉" ${info.isGroup ? '' : 'disabled tabindex="-1"'}>${info.isGroup ? ICON.chev : ''}</button>
          <button type="button" class="ly-eye"></button>
          <span class="ly-thumb"></span>
          <button type="button" class="ly-name"></button>
          <button type="button" class="ly-del" title="このレイヤーを消去" aria-label="消去">${ICON.trash}</button>
        </div>
        <div class="ly-detail" hidden>
          <label class="ly-op"><span>不透明度</span><output></output></label>
          <input type="range" min="0" max="100" step="1" aria-label="不透明度" />
          <p class="ly-blend">描画モード: ${blendJa(info.blendMode)}${info.isGroup ? '（グループ）' : ''}</p>
        </div>`;
      const q = <T extends Element>(s: string) => el.querySelector(s) as T;
      const nameBtn = q<HTMLButtonElement>('.ly-name');
      nameBtn.textContent = info.name || '(名前なし)';
      nameBtn.title = info.name || '(名前なし)';
      const th = q<HTMLElement>('.ly-thumb');
      if (info.isGroup) { th.innerHTML = ICON.folder; th.classList.add('folder'); }
      else if (info.thumb) th.append(thumbCanvas(info.thumb));
      const row: Row = {
        info, parent, hidden: info.hidden, opacity: info.opacity, deleted: false, open: true,
        el, eye: q<HTMLButtonElement>('.ly-eye'), range: q<HTMLInputElement>('input[type="range"]'), out: q<HTMLElement>('.ly-op output'),
      };
      rows.push(row);
      row.eye.addEventListener('click', () => toggleHidden(idx));
      q<HTMLButtonElement>('.ly-del').addEventListener('click', () => remove(idx));
      nameBtn.addEventListener('click', () => select(idx));
      th.addEventListener('click', () => select(idx));
      if (info.isGroup) q<HTMLButtonElement>('.ly-tw').addEventListener('click', () => { row.open = !row.open; refresh(); });
      row.range.addEventListener('input', () => {
        row.opacity = Number(row.range.value) / 100;
        row.out.textContent = `${row.range.value}%`;
        row.range.style.setProperty('--fill', `${row.range.value}%`);
        queue({ key: info.key, opacity: row.opacity });
      });
      row.range.addEventListener('change', () => host.commit());
    });
    listEl.replaceChildren(...rows.map((r) => r.el));
    selected = -1;
    refresh();
  }

  /** 状態（表示/非表示・消去・開閉・選択・不透明度）を行へ反映する。行そのものは作り直さない。 */
  function refresh() {
    let live = 0;
    rows.forEach((r, i) => {
      const gone = r.deleted || ancestorDeleted(r);
      r.el.hidden = gone || collapsedAbove(r);
      const dim = !r.hidden && ancestorHidden(r);
      r.el.classList.toggle('is-hidden', r.hidden);
      r.el.classList.toggle('is-dim', dim);
      r.el.classList.toggle('is-selected', i === selected);
      r.el.classList.toggle('is-open', r.open);
      r.el.setAttribute('aria-selected', String(i === selected));
      if (r.info.isGroup) r.el.setAttribute('aria-expanded', String(r.open));
      const off = r.hidden || dim;
      r.eye.innerHTML = r.hidden ? ICON.eyeOff : ICON.eye;
      r.eye.title = r.hidden ? '表示する' : dim ? '親のグループが非表示です（クリックで自分も非表示）' : '非表示にする';
      r.eye.setAttribute('aria-label', r.hidden ? '表示する' : '非表示にする');
      r.eye.setAttribute('aria-pressed', String(!off));
      const detail = r.el.querySelector<HTMLElement>('.ly-detail')!;
      detail.hidden = i !== selected;
      const pctV = String(Math.round(r.opacity * 100));
      if (r.range.value !== pctV) r.range.value = pctV;
      r.range.style.setProperty('--fill', `${pctV}%`);
      r.out.textContent = `${pctV}%`;
      if (!gone && !r.info.isGroup) live++;
    });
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

  saveBtn.addEventListener('click', async () => {
    const mine = rpc;
    if (!mine) return;
    saveBtn.disabled = true;
    try {
      await flush();
      const m = await mine.call<{ bytes: ArrayBuffer }>({ type: 'save' });
      host.save(new Blob([m.bytes], { type: 'image/vnd.adobe.photoshop' }), `${fileBase || 'image'}-edited.psd`);
    } catch (e) {
      host.toast(`PSD の保存に失敗しました: ${e instanceof Error ? e.message : e}`, 'error', 6000);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // ---- 公開 -----------------------------------------------------------------------------------
  const api: LayersUI = {
    get active() { return rpc !== null; },
    get baseName() { return fileBase; },
    async open(bytes, fileName) {
      const next = makeRpc();
      try {
        const r = await next.call<{ layers: LayerInfo[]; composite: { data: Uint8ClampedArray; width: number; height: number }; warnings: string[] }>(
          { type: 'open', bytes },
          [bytes],
        );
        // 成功したので、前の PSD を片付けて入れ替える。
        clearTimeout(timer);
        timer = 0;
        pending.clear();
        rpc?.stop();
        rpc = next;
        docSerial++;
        seq++;
        fileBase = fileName.replace(/\.[^.]+$/, '') || 'image';
        build(r.layers);
        renderWarnings(r.warnings);
        root.hidden = false;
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
      rpc?.stop();
      rpc = null;
      docSerial++;
      seq++;
      rows = [];
      selected = -1;
      fileBase = '';
      listEl.replaceChildren();
      warnEl.replaceChildren();
      warnEl.hidden = true;
      root.hidden = true;
    },
    async upscale(scale) {
      const mine = rpc;
      if (!mine) throw new Error('PSD が開かれていません');
      await flush();
      return mine.call<UpscaleOut>({ type: 'upscale', scale });
    },
    history: {
      capture: () => (rpc ? statesOf() : undefined),
      restore(extra) {
        if (!rpc || !Array.isArray(extra)) return;
        const states = extra as StateEntry[];
        if (sameStates(states, statesOf())) return;
        const byKey = new Map(states.map((s) => [s.key, s]));
        for (const r of rows) {
          const s = byKey.get(r.info.key);
          if (s) { r.hidden = s.hidden; r.opacity = s.opacity; r.deleted = s.deleted; }
        }
        if (selected >= 0 && (rows[selected].deleted || ancestorDeleted(rows[selected]))) selected = -1;
        clearTimeout(timer);
        timer = 0;
        pending.clear();
        refresh();
        void send({ type: 'state', states });
      },
    },
  };
  return api;
}
