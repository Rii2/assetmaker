import { encodePng } from '../decode.ts';
import type { QuantizerId, RGB, RGBAImage } from '../core/types.ts';
import { makeHelp } from '../help.ts';
import { zipStore } from '../util/zip.ts';
import './color.css';
import { createPaletteLibrary, type PaletteLibrary } from './library.ts';
import { parsePalette, serializePalette } from './palette-io.ts';
import {
  BATCH_MAX_FILES, PALETTE_FORMAT_META, PaletteParseError, PROTECT_KEYS, PROTECT_META, QUANTIZER_IDS, QUANTIZER_META,
  type ColorReply, type ColorRequest, type PaletteFormat, type ReduceResult, type SavedPalette,
} from './types.ts';
import {
  appliedLabel, batchOutName, batchSkipReason, batchZipName, CIRCLE_NOTE_FROM, COMPARE_SIDE, compareColors, compareWinner,
  COUNT_SEG, defaultPaletteName, fileSafe, fmtBytes, isBatchImage, parseColorsInput, protectSummary, rgbOfHex, hexOf, uniqueHexes, otherInputText, readImageSize, paletteLimitReached, PALETTE_LIMIT_MESSAGE,
  segValueFor, type ColorSettings,
} from './ui-model.ts';

// =============================================================================================
// 05 色 の設定欄（#color-panel）
//   [適用中のパレット] → 色数 → 方式（4 つを比べる）→ 色の保護 → 保存したパレット（一括で当てる）
// 設定の持ち主は main.ts（settings.opts）。ここは host の get / set でやりとりする。
// 計算（比べる・一括）は worker（src/color/worker.ts）。中止・古い結果の破棄は worker を作り直す + 世代番号で行う。

export interface ColorHost {
  root: HTMLElement;
  /** 一括で当てるダイアログ（index.html の <dialog>。中身はここで作る）。 */
  dialog: HTMLDialogElement;
  get(): ColorSettings;
  /** 設定を変える。main が opts に書き・保存し・ベクター化し直す。fixedPalette: undefined で外す。 */
  set(patch: Partial<ColorSettings>): void;
  /** 今の結果の色（#rrggbb・多い順。結合・消去・色変更の後）。まだ結果が無ければ []。 */
  currentColors(): string[];
  /** 今の作業画像（復元・切り抜きを適用していればその絵）。 */
  getImage(): { image: RGBAImage; name: string } | null;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}

export interface ColorPanel {
  /** 設定・結果・画像が変わった。表示を合わせ、古くなった「比べた結果」を捨てる。軽い。 */
  refresh(): void;
}

const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const SECTIONS_KEY = 'assetmaker.sections';
const LOCK_TIP = 'パレットを当てている間は使えません';
const fmtN = (n: number) => n.toLocaleString('en-US');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface CompareState {
  image: RGBAImage;
  key: string;
  colors: number;
  entries: { quantizer: QuantizerId; url: string; error: number }[];
  winner: QuantizerId | null;
}
type ItemState = 'ready' | 'run' | 'done' | 'skip' | 'fail' | 'cancel';
interface BatchItem { file: File; name: string; size: number; state: ItemState; note: string; blob?: Blob; outName?: string; edges?: boolean }

export function createColorPanel(host: ColorHost): ColorPanel {
  const root = host.root;
  let lib: PaletteLibrary;
  try {
    lib = createPaletteLibrary(localStorage);
  } catch {
    const mem = new Map<string, string>();
    lib = createPaletteLibrary({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) });
  }

  // ---- DOM ------------------------------------------------------------------------------------
  root.innerHTML = `
  <div class="cl-root">
    <div class="cl-applied" data-r="applied" hidden>
      <span class="cl-applied-text" data-r="applied-text"></span>
      <button type="button" class="cl-x" data-act="unapply" aria-label="パレットを外す" data-tip="パレットを外す"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
    </div>
    <div class="cl-top">
      <div class="field cl-count" data-r="count">
        <div class="label"><span class="label-text">色数<span data-help="count"></span></span></div>
        <div class="seg cl-seg" role="radiogroup" aria-label="色数" data-r="seg">
          ${COUNT_SEG.map((v) => `<button type="button" role="radio" aria-checked="false" tabindex="-1" data-n="${v}">${v === 0 ? '自動' : v}</button>`).join('')}
        </div>
        <div class="cl-other">
          <label for="cl-other-in">ほかの数</label>
          <input type="number" id="cl-other-in" data-r="other" min="2" max="256" step="1" inputmode="numeric" placeholder="2〜256" aria-label="ほかの色数（2〜256）" />
        </div>
        <p class="hint cl-note" data-r="note" hidden>色が多いと、色の編集の円は上位 64 色だけ出ます</p>
      </div>
    </div>
    <details class="section" data-sec="quantizer">
      <summary><span>方式</span><span class="summary-value" data-r="sum-q"></span>${CHEV}</summary>
      <div class="section-body" data-r="q-body">
        <div class="presets cl-cards" role="radiogroup" aria-label="方式" data-r="quantizers">
          ${QUANTIZER_IDS.map((id) => `<button type="button" role="radio" aria-checked="false" tabindex="-1" data-q="${id}"><span class="cl-c-name">${esc(QUANTIZER_META[id].title)}</span><span class="cl-c-sub">${esc(QUANTIZER_META[id].sub)}</span><span class="cl-c-media" data-media="${id}"></span></button>`).join('')}
        </div>
        <div class="cl-row">
          <button type="button" class="btn btn-secondary btn-sm" data-act="compare">4 つを比べる</button>
          <span data-help="compare"></span>
          <span class="cl-spin" data-r="cmp-spin" role="status" aria-label="比べています" hidden></span>
        </div>
      </div>
    </details>
    <details class="section" data-sec="protect">
      <summary><span class="label-text">色の保護<span data-help="protect"></span></span><span class="summary-value" data-r="sum-p"></span>${CHEV}</summary>
      <div class="section-body" data-r="p-body">
        <div class="cl-cards cl-protect" data-r="protects">
          ${PROTECT_KEYS.map((k) => `<button type="button" aria-pressed="false" data-p="${k}" aria-label="${esc(PROTECT_META[k].title)}（${esc(PROTECT_META[k].sub)}）"><span class="cl-c-name">${esc(PROTECT_META[k].title)}</span></button>`).join('')}
        </div>
      </div>
    </details>
    <details class="section" data-sec="palettes">
      <summary><span>保存したパレット</span><span class="summary-value" data-r="sum-pal"></span>${CHEV}</summary>
      <div class="section-body">
        <div class="cl-row cl-pbtns">
          <button type="button" class="btn btn-secondary btn-sm" data-act="save" >今の色を保存</button>
          <button type="button" class="btn btn-secondary btn-sm" data-act="load">読み込む…</button>
          <input type="file" data-r="file" accept=".json,.gpl,.ase,.hex,.txt" hidden />
        </div>
        <form class="cl-save" data-r="save-form" hidden>
          <input type="text" class="cl-name" data-r="save-name" maxlength="60" aria-label="パレットの名前" />
          <button type="submit" class="btn btn-primary btn-sm">保存</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="save-cancel">やめる</button>
        </form>
        <ul class="cl-plist" data-r="plist" aria-label="保存したパレット"></ul>
        <p class="cl-empty" data-r="pempty">まだありません</p>
        <button type="button" class="btn btn-secondary btn-sm btn-block cl-batch-btn" data-act="batch">ほかの画像にも当てる…</button>
      </div>
    </details>
  </div>`;
  const $r = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`[data-r="${k}"]`)!;
  const $all = <T extends HTMLElement = HTMLElement>(sel: string) => [...root.querySelectorAll<T>(sel)];

  const helps: Record<string, string> = {
    count: '「自動」は画像に合わせて色数を決めます。',
    compare: '長辺を 512 px に縮めた絵で 4 つの方式を試し、元との色の差を出します。差が小さいほど元に近く、絵を押すとその方式にします。',
    protect: '押した種類の色に、パレットの枠を先に取ります。そのぶん、ほかの色に回る枠は減ります。',
  };
  for (const slot of $all('[data-help]')) {
    const k = slot.dataset.help!;
    slot.replaceWith(makeHelp(helps[k], `${k === 'count' ? '色数' : k === 'compare' ? '4 つを比べる' : '色の保護'}の説明`, `cl-help-${k}`));
  }

  // <details> の開閉を覚える（shell が起動時に読むのは、この時点で在る物だけ）
  const readSections = (): Record<string, boolean> => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, boolean>) : {}; // null・数・配列などは捨てる
    } catch { return {}; }
  };
  const savedSec = readSections();
  for (const d of $all<HTMLDetailsElement>('details.section[data-sec]')) {
    const key = d.dataset.sec!;
    if (typeof savedSec[key] === 'boolean') d.open = savedSec[key];
    d.addEventListener('toggle', () => {
      const all = readSections();
      all[key] = d.open;
      try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(all)); } catch { /* ignore */ }
    });
  }

  /** ←→↑↓で隣へ動かして選ぶ（role=radio の並び）。 */
  function roving(group: HTMLElement, buttons: () => HTMLButtonElement[], pick: (b: HTMLButtonElement) => void) {
    group.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      const list = buttons().filter((b) => !b.disabled);
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0 || !list.length) return;
      e.preventDefault();
      const next = list[(i + d + list.length) % list.length];
      next.focus();
      pick(next);
    });
  }

  // ---- 色数 -----------------------------------------------------------------------------------
  const segEl = $r('seg');
  const otherIn = $r<HTMLInputElement>('other');
  const segBtns = () => $all<HTMLButtonElement>('[data-r="seg"] button');
  const pickCount = (n: number) => { host.set({ colors: n }); render(); };
  segEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-n]');
    if (b && !b.disabled) pickCount(Number(b.dataset.n));
  });
  roving(segEl, segBtns, (b) => pickCount(Number(b.dataset.n)));
  const syncOther = () => { otherIn.value = otherInputText(host.get().colors); };
  const commitOther = () => {
    const n = parseColorsInput(otherIn.value);
    if (n !== null) pickCount(n);
    else render();
    syncOther(); // 確定したら、欄も補正後の値（257 → 256 は seg の側・0 → 2）か今の値に書き直す。入力の途中では触らない
  };
  otherIn.addEventListener('change', commitOther);
  otherIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitOther(); } });

  // ---- 方式・保護 -----------------------------------------------------------------------------
  const qBtns = () => $all<HTMLButtonElement>('[data-r="quantizers"] button');
  const pickQuantizer = (id: QuantizerId) => { host.set({ quantizer: id }); render(); };
  $r('quantizers').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-q]');
    if (b && !b.disabled) pickQuantizer(b.dataset.q as QuantizerId);
  });
  roving($r('quantizers'), qBtns, (b) => pickQuantizer(b.dataset.q as QuantizerId));
  $r('protects').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-p]');
    if (!b || b.disabled) return;
    const k = b.dataset.p as (typeof PROTECT_KEYS)[number];
    const protect = { ...host.get().protect };
    if (protect[k]) delete protect[k]; else protect[k] = true;
    host.set({ protect });
    render();
  });

  // ---- 適用中のパレット -------------------------------------------------------------------------
  root.querySelector('[data-act="unapply"]')!.addEventListener('click', () => {
    host.set({ fixedPalette: undefined, paletteName: undefined });
    render();
  });
  function applyPalette(p: { name: string; colors: string[] }) {
    const rgb = uniqueHexes(p.colors).map((c) => rgbOfHex(c)).filter((c): c is RGB => c !== null);
    if (rgb.length < 2) { host.toast('2 色以上のパレットだけ当てられます', 'error'); return; }
    host.set({ fixedPalette: rgb, paletteName: p.name });
    render();
  }

  // ---- 4 つを比べる -----------------------------------------------------------------------------
  let cmp: CompareState | null = null;
  let cmpJob: { image: RGBAImage; key: string } | null = null;
  let cmpEpoch = 0;
  let cmpWorker: Worker | null = null;
  let cmpMediaSig = '';
  let reqId = 0;
  const cmpKey = (s: ColorSettings) => JSON.stringify([s.colors, PROTECT_KEYS.filter((k) => s.protect[k] === true)]);
  const killCmp = () => { cmpWorker?.terminate(); cmpWorker = null; };
  function dropCompare() {
    if (cmp) for (const e of cmp.entries) URL.revokeObjectURL(e.url);
    cmp = null;
    cmpMediaSig = '\0'; // 絵の枠を空にさせる
  }
  function cancelCompare() {
    cmpEpoch++;
    killCmp();
    cmpJob = null;
  }
  async function runCompare() {
    const s = host.get();
    const im = host.getImage();
    if (!im || s.fixedPalette || cmpJob) return;
    dropCompare();
    const epoch = ++cmpEpoch;
    const colors = compareColors(s.colors, host.currentColors().length);
    const job = { image: im.image, key: cmpKey(s) };
    cmpJob = job;
    killCmp();
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    cmpWorker = w;
    const id = ++reqId;
    const fail = (msg: string) => {
      if (epoch !== cmpEpoch) return;
      cmpJob = null;
      killCmp();
      host.toast(`比べられませんでした（${msg}）`, 'error', 5000);
      render();
    };
    w.onmessage = async (ev: MessageEvent<ColorReply>) => {
      const m = ev.data;
      if (epoch !== cmpEpoch || m.id !== id) return;
      if (m.type === 'error') { fail(m.message); return; }
      if (m.type !== 'compare') return;
      try {
        const entries = await Promise.all(m.entries.map(async (x) => ({ quantizer: x.quantizer, url: URL.createObjectURL(await encodePng(x.result.image)), error: x.result.error })));
        if (epoch !== cmpEpoch) { for (const e of entries) URL.revokeObjectURL(e.url); return; }
        killCmp();
        cmpJob = null;
        cmp = { image: job.image, key: job.key, colors, entries, winner: compareWinner(m.entries) };
        render();
      } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
    };
    w.onerror = (ev) => fail(ev.message || 'ワーカーのエラー');
    const req: ColorRequest = { id, type: 'compare', image: { data: im.image.data, width: im.image.width, height: im.image.height }, colors, protect: s.protect, maxSide: COMPARE_SIDE };
    w.postMessage(req);
    render();
  }
  root.querySelector('[data-act="compare"]')!.addEventListener('click', () => void runCompare());

  function renderCompare(s: ColorSettings, im: ReturnType<ColorHost['getImage']>) {
    // 色数・保護・画像・当てているパレットが変わったら、比べた結果は捨てる（計算中なら止める）
    const key = cmpKey(s);
    if (cmp && (cmp.image !== im?.image || cmp.key !== key || s.fixedPalette)) dropCompare();
    if (cmpJob && (cmpJob.image !== im?.image || cmpJob.key !== key || s.fixedPalette)) cancelCompare();
    const sig = cmp ? `${cmp.entries.map((e) => e.url).join()}|${cmp.winner}` : '';
    if (sig !== cmpMediaSig) {
      cmpMediaSig = sig;
      for (const slot of $all<HTMLElement>('[data-media]')) {
        const id = slot.dataset.media as QuantizerId;
        const e = cmp?.entries.find((x) => x.quantizer === id);
        slot.replaceChildren();
        if (!e || !cmp) continue;
        const img = document.createElement('img');
        img.className = 'cl-c-img';
        img.src = e.url;
        img.alt = `${QUANTIZER_META[id].title} で ${cmp.colors} 色にした絵`;
        img.draggable = false;
        const row = document.createElement('span');
        row.className = 'cl-c-diff';
        row.innerHTML = `<span>元との差 <b>${e.error.toFixed(2)}</b></span>`;
        if (cmp.winner === id) { const t = document.createElement('span'); t.className = 'cl-min'; t.textContent = '最小'; row.append(t); }
        slot.append(img, row);
      }
    }
    $r('cmp-spin').hidden = !cmpJob;
    const btn = root.querySelector<HTMLButtonElement>('[data-act="compare"]')!;
    btn.disabled = !im || !!s.fixedPalette || !!cmpJob;
    if (s.fixedPalette) btn.dataset.tip = LOCK_TIP; else if (!im) btn.dataset.tip = '画像を開くと使えます'; else delete btn.dataset.tip;
  }

  // ---- 保存したパレット -------------------------------------------------------------------------
  const plist = $r('plist');
  let plistSig = '';
  const saveForm = $r<HTMLFormElement>('save-form');
  const saveName = $r<HTMLInputElement>('save-name');
  const sameColors = (p: SavedPalette, fp?: RGB[]) => !!fp && fp.length === p.colors.length && fp.every((c, i) => hexOf(c) === p.colors[i]);

  function bandEl(colors: string[], max: number): HTMLElement {
    const band = document.createElement('span');
    band.className = 'cl-band';
    for (const c of colors.slice(0, max)) { const i = document.createElement('i'); i.style.background = c; band.append(i); }
    return band;
  }

  function renderList(s: ColorSettings) {
    const items = lib.list();
    const sig = JSON.stringify(items.map((p) => [p.id, p.name, p.colors.length, p.colors.slice(0, 12).join('')]));
    $r('sum-pal').textContent = `${items.length} 件`;
    $r('pempty').hidden = items.length > 0;
    plist.hidden = items.length === 0;
    // 当てている行の印は、一覧を作り直さずに付け替える（作り直すと、スクロールの位置や開いた… メニューが飛ぶ）
    const markOn = () => { for (const li of plist.querySelectorAll<HTMLElement>('.cl-prow')) { const p = items.find((x) => x.id === li.dataset.id); li.classList.toggle('on', !!p && sameColors(p, s.fixedPalette)); } };
    if (sig === plistSig) { markOn(); return; }
    plistSig = sig;
    closeMenu();
    plist.replaceChildren(
      ...items.map((p) => {
        const li = document.createElement('li');
        li.className = 'cl-prow';
        li.dataset.id = p.id;
        if (sameColors(p, s.fixedPalette)) li.classList.add('on');
        const main = document.createElement('button');
        main.type = 'button';
        main.className = 'cl-prow-main';
        main.dataset.act = 'apply';
        main.setAttribute('aria-label', `パレット『${p.name}』（${p.colors.length} 色）を当てる`);
        const name = document.createElement('span');
        name.className = 'cl-pname';
        name.textContent = p.name;
        name.title = p.name;
        const n = document.createElement('span');
        n.className = 'cl-pn';
        n.textContent = `${p.colors.length} 色`;
        main.append(bandEl(p.colors, 12), name, n);
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'cl-more';
        more.dataset.act = 'menu';
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-label', `『${p.name}』のメニュー`);
        more.textContent = '…';
        li.append(main, more);
        return li;
      }),
    );
  }

  plist.addEventListener('click', (e) => {
    const t = e.target as Element;
    const li = t.closest<HTMLElement>('.cl-prow');
    if (!li) return;
    const p = lib.list().find((x) => x.id === li.dataset.id);
    if (!p) return;
    if (t.closest('[data-act="menu"]')) { openMenu(li.querySelector<HTMLElement>('.cl-more')!, p); return; }
    if (t.closest('input')) return;
    if (t.closest('[data-act="apply"]')) applyPalette(p);
  });
  function startRename(nameEl: HTMLElement, p: SavedPalette) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cl-name cl-rename';
    input.maxLength = 60;
    input.value = p.name;
    input.setAttribute('aria-label', 'パレットの名前');
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      if (commit && input.value.trim() && input.value.trim() !== p.name) {
        try { lib.rename(p.id, input.value); } catch (e) { host.toast(e instanceof Error ? e.message : '名前を変えられませんでした', 'error'); }
      }
      plistSig = '';
      render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  // … メニュー（当てる・書き出す・消す）。リストは縦にスクロールするので、画面に固定して出す。
  let menu: HTMLElement | null = null;
  let menuCleanup: (() => void) | null = null;
  function closeMenu() {
    menu?.remove();
    menu = null;
    menuCleanup?.();
    menuCleanup = null;
  }
  function openMenu(anchor: HTMLElement, p: SavedPalette) {
    const wasOpen = menu?.dataset.id === p.id;
    closeMenu();
    if (wasOpen) return;
    const m = document.createElement('div');
    m.className = 'cl-menu';
    m.setAttribute('role', 'menu');
    m.dataset.id = p.id;
    const item = (label: string, fn: () => void, cls = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.className = `cl-mi ${cls}`.trim();
      b.textContent = label;
      b.addEventListener('click', () => { closeMenu(); fn(); });
      return b;
    };
    const head = (t: string) => { const h = document.createElement('div'); h.className = 'cl-mh'; h.textContent = t; return h; };
    m.append(
      item('当てる', () => applyPalette(p)),
      item('名前を変える', () => { const el = plist.querySelector<HTMLElement>(`.cl-prow[data-id="${p.id}"] .cl-pname`); if (el) startRename(el, p); }),
      head('書き出す'),
      ...(Object.keys(PALETTE_FORMAT_META) as PaletteFormat[]).map((f) => item(PALETTE_FORMAT_META[f].title, () => exportPalette(p, f))),
      item('消す', () => {
        lib.remove(p.id);
        plistSig = '';
        render();
        host.toast(`『${p.name}』を消しました`);
      }, 'danger'),
    );
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const mw = m.offsetWidth, mh = m.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    m.style.left = `${Math.max(8, Math.min(vw - mw - 8, r.right - mw))}px`;
    m.style.top = `${r.bottom + 4 + mh <= vh - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - mh)}px`;
    menu = m;
    (m.querySelector('button') as HTMLElement | null)?.focus();
    const onDown = (e: Event) => { if (!(e.target as Element).closest('.cl-menu') && !(e.target as Element).closest('.cl-more')) closeMenu(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); (anchor as HTMLElement).focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const bs = [...m.querySelectorAll<HTMLButtonElement>('button')];
        const i = bs.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
      }
    };
    const onScroll = (e: Event) => { if (!(e.target as Element | Document).nodeType || !m.contains(e.target as Node)) closeMenu(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', closeMenu);
    menuCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', closeMenu);
    };
  }
  function exportPalette(p: SavedPalette, f: PaletteFormat) {
    try {
      const bytes = serializePalette({ name: p.name, colors: p.colors }, f);
      host.save(new Blob([bytes as BlobPart], { type: PALETTE_FORMAT_META[f].mime }), `${fileSafe(p.name)}.${PALETTE_FORMAT_META[f].ext}`);
    } catch (e) { host.toast(e instanceof Error ? e.message : '書き出せませんでした', 'error'); }
  }

  // 今の色を保存
  root.querySelector('[data-act="save"]')!.addEventListener('click', () => {
    const colors = host.currentColors();
    if (colors.length < 2) { host.toast(colors.length ? '色が 1 色だけなので保存できません' : 'まだ色がありません（ベクター化の結果が出てから）', 'error'); return; }
    if (paletteLimitReached(lib.list().length)) { host.toast(PALETTE_LIMIT_MESSAGE, 'error', 5000); return; }
    saveForm.hidden = false;
    saveName.value = defaultPaletteName(host.getImage()?.name);
    saveName.focus();
    saveName.select();
  });
  root.querySelector('[data-act="save-cancel"]')!.addEventListener('click', () => { saveForm.hidden = true; });
  saveName.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); saveForm.hidden = true; root.querySelector<HTMLElement>('[data-act="save"]')!.focus(); } });
  saveForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const colors = host.currentColors();
    if (colors.length < 2) { saveForm.hidden = true; host.toast('保存できる色がありません', 'error'); return; }
    if (paletteLimitReached(lib.list().length)) { saveForm.hidden = true; host.toast(PALETTE_LIMIT_MESSAGE, 'error', 5000); return; }
    try {
      const p = lib.save(saveName.value, colors);
      saveForm.hidden = true;
      plistSig = '';
      render();
      host.toast(`パレット『${p.name}』を保存しました（${colors.length} 色）`);
    } catch (err) { host.toast(err instanceof Error ? err.message : '保存できませんでした', 'error', 5000); }
  });

  // 読み込む
  const fileIn = $r<HTMLInputElement>('file');
  root.querySelector('[data-act="load"]')!.addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0];
    fileIn.value = '';
    if (!f) return;
    try {
      if (f.size > 2_000_000) throw new PaletteParseError('パレットのファイルとして大きすぎます（2 MB まで）');
      const parsed = parsePalette(new Uint8Array(await f.arrayBuffer()), f.name);
      const uniq = uniqueHexes(parsed.colors); // 同じ色の繰り返しは数えない
      if (uniq.length < 2) throw new PaletteParseError(`色が ${uniq.length} 色だけです（2 色以上が必要です）`);
      if (paletteLimitReached(lib.list().length)) throw new PaletteParseError(PALETTE_LIMIT_MESSAGE);
      const p = lib.save(parsed.name || defaultPaletteName(f.name), uniq);
      plistSig = '';
      applyPalette(p);
      host.toast(`『${p.name}』を読み込んで当てました（${p.colors.length} 色）`);
    } catch (e) {
      host.toast(e instanceof Error && e.message ? e.message : '読み込めませんでした', 'error', 5000);
    }
  });

  // =============================================================================================
  // 一括で当てる（ダイアログ）
  const dlg = host.dialog;
  dlg.innerHTML = `
    <div class="dialog-head"><h2 id="cb-title">ほかの画像にも当てる</h2></div>
    <div class="dialog-body cb-body">
      <div class="cb-pal">
        <span class="label"><span class="label-text">使う色</span></span>
        <p class="cb-pal-line" data-b="pal-line"></p>
        <span class="cb-pal-band" data-b="pal-band"></span>
      </div>
      <div class="cb-drop" data-b="drop">
        <button type="button" class="btn btn-secondary btn-sm" data-b="pick">画像を選ぶ…</button>
        <span class="cb-drop-text">ここへ落とす（PNG・JPEG・WebP・最大 ${BATCH_MAX_FILES} 枚）</span>
        <input type="file" data-b="files" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" multiple hidden />
      </div>
      <ul class="dialog-list cb-files" data-b="list" aria-label="画像の一覧"></ul>
      <p class="cb-empty" data-b="empty">画像を選ぶと、ここに並びます</p>
      <div class="cb-switch-row">
        <label class="switch-text" for="cb-smooth">縁をなめらかに</label>
        <span data-b="smooth-help"></span>
        <label class="switch cb-switch">
          <input type="checkbox" role="switch" id="cb-smooth" data-b="smooth" />
          <span class="track" aria-hidden="true"></span>
        </label>
      </div>
      <div class="cb-prog" data-b="prog" hidden>
        <div class="rs-bar"><i data-b="bar"></i></div>
        <p class="rs-prog" data-b="prog-text" aria-live="polite"></p>
      </div>
      <p class="cb-sum" data-b="sum" aria-live="polite" hidden></p>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn btn-ghost" data-b="close">閉じる</button>
      <button type="button" class="btn btn-secondary" data-b="save" hidden>ZIP で保存</button>
      <button type="button" class="btn btn-primary" data-b="run" disabled>画像を選んでください</button>
    </div>`;
  dlg.setAttribute('aria-labelledby', 'cb-title');
  const $b = <T extends HTMLElement = HTMLElement>(k: string) => dlg.querySelector<T>(`[data-b="${k}"]`)!;
  $b('smooth-help').replaceWith(makeHelp('縁にだけ、混ざった中間の色が入ります。パレットの色だけにはなりません', '縁をなめらかにの説明', 'cb-help-smooth'));
  let items: BatchItem[] = [];
  let batchState: 'setup' | 'running' | 'done' = 'setup';
  let batchEpoch = 0;
  let batchWorker: Worker | null = null;
  let batchReject: ((e: Error) => void) | null = null;
  let batchPalette: { name: string; colors: RGB[] } = { name: 'palette', colors: [] };

  function batchColors(): { name: string; colors: RGB[] } {
    const s = host.get();
    if (s.fixedPalette) return { name: s.paletteName || 'パレット', colors: s.fixedPalette };
    const colors = host.currentColors().map((c) => rgbOfHex(c)).filter((c): c is RGB => c !== null);
    return { name: defaultPaletteName(host.getImage()?.name), colors };
  }

  function renderBatch() {
    const running = batchState === 'running';
    $b('pal-line').textContent = `${fmtN(batchPalette.colors.length)} 色を使います${host.get().fixedPalette ? `（パレット『${batchPalette.name}』）` : '（今の結果の色）'}`;
    const band = $b('pal-band');
    band.replaceChildren(...batchPalette.colors.map((c) => { const i = document.createElement('i'); i.style.background = hexOf(c); return i; }));
    $b('empty').hidden = items.length > 0;
    $b('list').hidden = items.length === 0;
    const list = $b('list');
    list.replaceChildren(
      ...items.map((it) => {
        const li = document.createElement('li');
        li.dataset.state = it.state;
        const name = document.createElement('span');
        name.className = 'lname';
        name.textContent = it.name;
        name.title = it.name;
        const size = document.createElement('span');
        size.className = 'lnote cb-size';
        size.textContent = fmtBytes(it.size);
        const st = document.createElement('span');
        st.className = `cb-st cb-st-${it.state}`;
        st.textContent = it.state === 'ready' ? '待ち' : it.state === 'run' ? '処理中' : it.state === 'done' ? '済み' : it.state === 'skip' ? '省きました' : it.state === 'cancel' ? '中止' : '失敗';
        if (it.note) st.title = it.note;
        li.append(name, size, st);
        if (it.note && (it.state === 'skip' || it.state === 'fail')) {
          const why = document.createElement('span');
          why.className = 'cb-why';
          why.textContent = it.note;
          li.append(why);
        } else if (it.state === 'done' && it.edges) {
          const info = document.createElement('span');
          info.className = 'cb-why cb-info';
          info.textContent = '縁に中間の色あり';
          li.append(info);
        }
        return li;
      }),
    );
    const ready = items.filter((i) => i.state === 'ready').length;
    $b('pick').toggleAttribute('disabled', running);
    $b('smooth').toggleAttribute('disabled', running);
    const run = $b<HTMLButtonElement>('run');
    run.disabled = running || ready === 0 || batchPalette.colors.length < 2;
    run.textContent = items.length === 0 ? '画像を選んでください' : `${fmtN(ready || items.length)} 枚に当てる`;
    run.hidden = batchState !== 'setup';
    const done = items.filter((i) => i.state === 'done');
    const saveBtn = $b<HTMLButtonElement>('save');
    saveBtn.hidden = !(batchState === 'done' && done.length > 0);
    saveBtn.textContent = done.length === 1 ? 'PNG で保存' : 'ZIP で保存';
    $b('close').textContent = running ? '中止' : '閉じる';
    $b('prog').hidden = !running;
    const sum = $b('sum');
    if (batchState === 'done') {
      const skipped = items.filter((i) => i.state === 'skip' || i.state === 'fail').length;
      const cancelled = items.some((i) => i.state === 'cancel');
      sum.hidden = false;
      sum.textContent = `${cancelled ? '中止しました。' : ''}${fmtN(done.length)} 枚に当てました${skipped ? `（${fmtN(skipped)} 枚は省きました）` : ''}`;
    } else { sum.hidden = true; sum.textContent = ''; }
  }

  function openBatch() {
    batchPalette = batchColors();
    if (batchPalette.colors.length < 2) { host.toast('まだ使える色がありません（結果が出てから、またはパレットを当ててから）', 'error'); return; }
    stopBatch(); // 前の回が残っていたら止める（閉じたあとの 'close' は非同期で届くので、開き直しの方で先に片付ける）
    items = [];
    batchState = 'setup';
    renderBatch();
    if (!dlg.open) dlg.showModal();
  }
  root.querySelector('[data-act="batch"]')!.addEventListener('click', openBatch);

  function addFiles(list: FileList | File[]) {
    if (batchState !== 'setup') return;
    const files = [...list];
    const ok = files.filter((f) => isBatchImage(f.name, f.type));
    if (ok.length < files.length) host.toast(`${fmtN(files.length - ok.length)} 個は画像（PNG・JPEG・WebP）ではないので省きました`);
    let over = 0;
    for (const f of ok) {
      if (items.some((i) => i.name === f.name && i.size === f.size)) continue;
      if (items.length >= BATCH_MAX_FILES) { over++; continue; }
      items.push({ file: f, name: f.name, size: f.size, state: 'ready', note: '' });
    }
    if (over) host.toast(`${BATCH_MAX_FILES} 枚までです（${fmtN(over)} 枚は入れませんでした）`);
    renderBatch();
  }
  const filesIn = $b<HTMLInputElement>('files');
  $b('pick').addEventListener('click', () => filesIn.click());
  filesIn.addEventListener('change', () => { addFiles(filesIn.files ?? []); filesIn.value = ''; });
  // ダイアログの中の drop は、ページ全体の「画像を開く」に渡さない。
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  for (const t of ['dragenter', 'dragleave'] as const) dlg.addEventListener(t, (e) => { e.stopPropagation(); if (hasFiles(e)) $b('drop').classList.toggle('over', t === 'dragenter'); });
  dlg.addEventListener('dragover', (e) => { e.stopPropagation(); if (hasFiles(e)) { e.preventDefault(); $b('drop').classList.add('over'); } });
  dlg.addEventListener('drop', (e) => {
    e.stopPropagation();
    e.preventDefault();
    $b('drop').classList.remove('over');
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  function stopBatch() {
    batchEpoch++;
    batchWorker?.terminate();
    batchWorker = null;
    batchReject?.(new Error('cancelled'));
    batchReject = null;
  }

  /** 画像 1 枚を worker で減色する。中止（stopBatch）で reject。 */
  function reduceInWorker(w: Worker, image: RGBAImage, keepEdges: boolean): Promise<ReduceResult> {
    return new Promise((resolve, reject) => {
      const id = ++reqId;
      batchReject = reject;
      w.onmessage = (ev: MessageEvent<ColorReply>) => {
        const m = ev.data;
        if (m.id !== id) return;
        batchReject = null;
        if (m.type === 'reduce') resolve(m.result);
        else if (m.type === 'error') reject(new Error(m.message));
      };
      w.onerror = (ev) => { batchReject = null; reject(new Error(ev.message || 'ワーカーのエラー')); };
      const req: ColorRequest = { id, type: 'reduce', image, options: { colors: batchPalette.colors.length, fixedPalette: batchPalette.colors, keepEdges } };
      w.postMessage(req, [image.data.buffer]);
    });
  }

  /** ファイルの先頭だけから寸法を読む（デコードしない）。JPEG は EXIF が長いと SOF が後ろなので、見つからなければ 1 回だけ 1 MB まで広げる。読めなければ null。 */
  async function headSize(file: File): Promise<{ width: number; height: number } | null> {
    for (const len of [65536, 1 << 20]) {
      const b = new Uint8Array(await file.slice(0, len).arrayBuffer());
      const r = readImageSize(b);
      if (r) return r;
      if (file.size <= len || !(b[0] === 0xff && b[1] === 0xd8)) break; // 広げて見つかり得るのは JPEG だけ
    }
    return null;
  }
  const DECODE_TIMEOUT_MS = 30000;
  async function decodeToRgba(file: File): Promise<{ image?: RGBAImage; reason?: string; fail?: boolean }> {
    // 大きすぎる絵は、省くためだけに丸ごとデコードしない（96 MB 以上を確保して止まる・メモリを食うのを避ける）
    try {
      const head = await headSize(file);
      const why0 = head ? batchSkipReason(head.width, head.height) : null;
      if (why0) return { reason: why0 };
    } catch { /* 読めなければ、従来どおりデコードしてから判定 */ }
    let bmp: ImageBitmap;
    const pending = createImageBitmap(file);
    let timer = 0;
    try {
      bmp = await Promise.race([pending, new Promise<never>((_, rej) => { timer = window.setTimeout(() => rej(new Error('timeout')), DECODE_TIMEOUT_MS); })]);
    } catch (e) {
      if (e instanceof Error && e.message === 'timeout') {
        pending.then((late) => late.close(), () => { /* 失敗は無視 */ }); // 後から戻ってきた bitmap は閉じる
        return { reason: '読み込みに時間が掛かりすぎました', fail: true };
      }
      return { reason: '読み込めません（壊れているか、未対応の形式です）' };
    } finally { clearTimeout(timer); }
    try {
      const why = batchSkipReason(bmp.width, bmp.height);
      if (why) return { reason: why };
      const cv = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
      cv.width = 0;
      return { image: { data: d.data, width: d.width, height: d.height } };
    } finally { bmp.close(); }
  }

  async function runBatch() {
    if (batchState !== 'setup') return;
    const todo = items.filter((i) => i.state === 'ready');
    if (!todo.length) return;
    batchState = 'running';
    const epoch = ++batchEpoch;
    const keepEdges = $b<HTMLInputElement>('smooth').checked;
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    batchWorker = w;
    renderBatch();
    let n = 0;
    for (const it of todo) {
      if (epoch !== batchEpoch) break;
      n++;
      it.state = 'run';
      $b('prog-text').textContent = `${fmtN(n)} / ${fmtN(todo.length)}　${it.name}`;
      $b('bar').style.width = `${Math.round(((n - 1) / todo.length) * 100)}%`;
      renderBatch();
      try {
        const dec = await decodeToRgba(it.file);
        if (epoch !== batchEpoch) break;
        if (!dec.image) { it.state = dec.fail ? 'fail' : 'skip'; it.note = dec.reason ?? '読み込めません'; continue; }
        const res = await reduceInWorker(w, dec.image, keepEdges);
        if (epoch !== batchEpoch) break;
        it.blob = await encodePng(res.image);
        if (epoch !== batchEpoch) break;
        it.outName = batchOutName(it.name);
        it.state = 'done';
        it.note = `${res.image.width}×${res.image.height}`;
        it.edges = keepEdges;
      } catch (e) {
        if (epoch !== batchEpoch) break;
        it.state = 'fail';
        it.note = e instanceof Error && e.message ? e.message : '処理できませんでした';
      }
    }
    if (epoch === batchEpoch) {
      w.terminate();
      if (batchWorker === w) batchWorker = null;
    }
    // 中止された回は stopBatch が後始末と表示を済ませている
    if (epoch !== batchEpoch) return;
    finishBatch();
  }
  function finishBatch() {
    for (const it of items) if (it.state === 'ready' || it.state === 'run') it.state = 'cancel';
    batchState = 'done';
    $b('bar').style.width = '100%';
    renderBatch();
  }
  $b('run').addEventListener('click', () => void runBatch());
  $b('close').addEventListener('click', () => {
    if (batchState === 'running') { stopBatch(); finishBatch(); } else dlg.close();
  });
  $b('save').addEventListener('click', () => {
    const done = items.filter((i) => i.state === 'done' && i.blob && i.outName);
    if (!done.length) return;
    if (done.length === 1) { host.save(done[0].blob!, done[0].outName!); return; }
    void (async () => {
      try {
        const files = await Promise.all(done.map(async (i) => ({ name: i.outName!, data: new Uint8Array(await i.blob!.arrayBuffer()) })));
        host.save(new Blob([zipStore(files) as BlobPart], { type: 'application/zip' }), batchZipName(batchPalette.name));
      } catch (e) { host.toast(e instanceof Error ? e.message : 'ZIP を作れませんでした', 'error', 5000); }
    })();
  });
  dlg.addEventListener('close', () => {
    if (dlg.open) return; // 閉じる直後に開き直された。'close' は遅れて届くので、新しい回を壊さない
    // 閉じたら止める。持っていた PNG も捨てる。
    stopBatch();
    items = [];
    batchState = 'setup';
    $b('drop').classList.remove('over');
  });

  // ---- 表示を合わせる ---------------------------------------------------------------------------
  function render() {
    const s = host.get();
    const im = host.getImage();
    const locked = !!s.fixedPalette;

    const applied = $r('applied');
    applied.hidden = !locked;
    if (locked) {
      const t = appliedLabel(s.paletteName || 'パレット', s.fixedPalette!.length);
      const te = $r('applied-text');
      te.textContent = t;
      te.title = t;
    }

    const segV = segValueFor(s.colors);
    const tabbable = segV ?? 0;
    for (const b of segBtns()) {
      const v = Number(b.dataset.n);
      b.setAttribute('aria-checked', String(!locked && v === segV));
      b.tabIndex = v === tabbable ? 0 : -1;
      b.disabled = locked;
    }
    if (document.activeElement !== otherIn) otherIn.value = otherInputText(s.colors);
    otherIn.disabled = locked;
    const count = $r('count');
    if (locked) count.dataset.tip = LOCK_TIP; else delete count.dataset.tip;
    $r('note').hidden = locked || s.colors < CIRCLE_NOTE_FROM;

    $r('sum-q').textContent = QUANTIZER_META[s.quantizer].title;
    for (const b of qBtns()) {
      const on = b.dataset.q === s.quantizer;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.disabled = locked;
    }
    const qb = $r('q-body');
    if (locked) qb.dataset.tip = LOCK_TIP; else delete qb.dataset.tip;

    $r('sum-p').textContent = protectSummary(s.protect);
    for (const b of $all<HTMLButtonElement>('[data-r="protects"] button')) {
      const k = b.dataset.p as (typeof PROTECT_KEYS)[number];
      b.setAttribute('aria-pressed', String(s.protect[k] === true));
      b.disabled = locked;
      if (locked) delete b.dataset.tip; else b.dataset.tip = PROTECT_META[k].sub; // 説明は押す前の吹き出しに畳む
    }
    const pb = $r('p-body');
    if (locked) pb.dataset.tip = LOCK_TIP; else delete pb.dataset.tip;

    renderCompare(s, im);
    renderList(s);

    const cur = host.currentColors();
    const saveBtn = root.querySelector<HTMLButtonElement>('[data-act="save"]')!;
    saveBtn.disabled = cur.length < 2;
    if (cur.length < 2) saveBtn.dataset.tip = 'ベクター化の結果が出ると保存できます'; else delete saveBtn.dataset.tip;
    const batchBtn = root.querySelector<HTMLButtonElement>('[data-act="batch"]')!;
    const noColors = !locked && cur.length < 2;
    batchBtn.disabled = noColors;
    if (noColors) batchBtn.dataset.tip = '使う色がありません'; else delete batchBtn.dataset.tip;
  }

  render();
  return { refresh: render };
}

