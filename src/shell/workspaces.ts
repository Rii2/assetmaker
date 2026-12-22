// 画面の枠: ワークスペースのタブ・左の帯と左欄・設定欄の開閉の記憶・ⓘの吹き出し。
// 既存の要素（id）は動かさず、置き場所の切替と見た目だけを受け持つ（契約 5.1 / 5.3）。

import './shell.css';
import { createShortcuts } from './shortcuts.ts';
import { fitStatusbar } from './statusbar-fit.ts';
import { fitFloats } from './float-fit.ts';

export type WorkspaceId = 'import' | 'restore' | 'cutout' | 'vector' | 'color' | 'layers' | 'export' | 'parts' | 'batch' | 'rig' | 'scene';

export interface Shell {
  readonly current: WorkspaceId;
  set(id: WorkspaceId): void;
  onChange(cb: (id: WorkspaceId, prev: WorkspaceId) => void): () => void;
  /** タブの右肩の小さな印。null で消す。 */
  setBadge(id: WorkspaceId, text: string | null): void;
  /** 左欄「ファイル」の札を更新する。null で空にする。url は縮小画像に使う（持ち主は呼ぶ側）。 */
  setFile(f: { name: string; meta: string; url: string } | null): void;
  /** 下の帯の「いま動いている仕事」。null で消す。ratio（0〜1）があれば「復元 42%」のように百分率を添える。 */
  setJob(ws: WorkspaceId, job: { text: string; ratio?: number } | null): void;
}

export const WORKSPACE_IDS: readonly WorkspaceId[] = ['import', 'restore', 'cutout', 'vector', 'color', 'layers', 'export', 'parts', 'batch', 'rig', 'scene'];
const NAMES: Record<WorkspaceId, string> = { import: '読み込み', restore: '復元', cutout: '切り抜き', vector: 'ベクター', color: '色', layers: 'レイヤー', export: '書き出し', parts: 'パーツ', batch: '一括', rig: 'アニメ', scene: '動画' };
declare const __APP_VERSION__: string;
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

const K_WS = 'assetmaker.ws';
const K_SECTIONS = 'assetmaker.sections';
const K_LEFT = 'assetmaker.left';

type LeftSec = 'file' | 'layers' | 'history';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v: unknown = JSON.parse(raw);
    // 設定の入れ物（{}）を期待する所へ null・数・配列が入っていたら、読めなかった扱いにする（TypeError でアプリ全体が止まらないように）
    if (typeof fallback === 'object' && fallback !== null && !Array.isArray(fallback) && (typeof v !== 'object' || v === null || Array.isArray(v))) return fallback;
    return v as T;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}
const isWs = (v: unknown): v is WorkspaceId => typeof v === 'string' && (WORKSPACE_IDS as readonly string[]).includes(v);

export function createShell(): Shell {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const app = $('app');
  const tablist = $('ws-tabs');
  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"][data-ws]')];
  const title = $('ws-title');
  const exportGo = $<HTMLButtonElement>('btn-export-go');
  const batchStage = $('batch-stage');
  const rigStage = $('rig-stage');
  const sceneStage = $('scene-stage');
  const leftpane = $('leftpane');
  const rail = $('rail');
  const railBtns = [...rail.querySelectorAll<HTMLButtonElement>('[data-lp]')];
  const layersRoot = $('layers');

  // ---- ワークスペース --------------------------------------------------------------------
  let stored: unknown = null;
  try { stored = localStorage.getItem(K_WS); } catch { /* ignore */ }
  // 空のとき保存値が batch でも、再読み込み後は今までどおり import から始める
  let current: WorkspaceId = isWs(stored) && !((stored === 'batch' || stored === 'rig' || stored === 'scene') && app.dataset.state === 'empty') ? stored : 'import';
  const listeners = new Set<(id: WorkspaceId, prev: WorkspaceId) => void>();
  const isEmpty = () => app.dataset.state === 'empty';
  /** 画像を開いていなくても使える画面。 */
  const standalone = (id: WorkspaceId) => id === 'import' || id === 'batch' || id === 'rig' || id === 'scene';
  const tabOf = (id: WorkspaceId) => tabs.find((t) => t.dataset.ws === id)!;

  /** タブの列が幅に収まらないか（収まらないときだけ、その場で横スクロールにする）。 */
  const tabsOverflow = () => { const last = tabs[tabs.length - 1]; return last.offsetLeft + last.offsetWidth > tablist.clientWidth + 1; };
  /** 選んだタブが見える位置に来るようにする（タブの列の中だけ動かす。ページは動かさない）。 */
  function keepVisible(t: HTMLElement) {
    const over = tabsOverflow();
    tablist.classList.toggle('scrolls', over);
    if (!over) return;
    const pad = 8;
    if (t.offsetLeft - pad < tablist.scrollLeft) tablist.scrollLeft = Math.max(0, t.offsetLeft - pad);
    else if (t.offsetLeft + t.offsetWidth + pad > tablist.scrollLeft + tablist.clientWidth) tablist.scrollLeft = t.offsetLeft + t.offsetWidth + pad - tablist.clientWidth;
  }

  function render() {
    const empty = isEmpty();
    // 画像が無くても使えるのは 01 読み込み・09 一括・10 アニメ・11 動画だけ（別の仕事の画面）
    const shown: WorkspaceId = empty && !standalone(current) ? 'import' : current;
    app.dataset.ws = shown;
    title.textContent = NAMES[shown];
    for (const t of tabs) {
      const id = t.dataset.ws as WorkspaceId;
      const on = id === shown;
      const disabled = empty && !standalone(id);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on) keepVisible(t);
      if (disabled) t.setAttribute('aria-disabled', 'true');
      else t.removeAttribute('aria-disabled');
    }
    exportGo.hidden = empty;
    // 09 一括は、中央をビューアの代わりに #batch-stage へ差し替える（ほかへ戻ればビューアは元の拡大率・位置のまま）
    batchStage.hidden = shown !== 'batch';
    // 10 アニメ・11 動画も同じ
    rigStage.hidden = shown !== 'rig';
    sceneStage.hidden = shown !== 'scene';
  }

  function set(id: WorkspaceId) {
    if (!isWs(id)) return;
    if (isEmpty() && !standalone(id)) return;
    if (id === current) { render(); return; }
    const prev = current;
    current = id;
    try { localStorage.setItem(K_WS, id); } catch { /* ignore */ }
    render();
    for (const cb of [...listeners]) cb(id, prev);
  }

  for (const t of tabs) t.addEventListener('click', () => { if (t.getAttribute('aria-disabled') !== 'true') set(t.dataset.ws as WorkspaceId); });
  tablist.addEventListener('keydown', (e) => {
    const enabled = tabs.filter((t) => t.getAttribute('aria-disabled') !== 'true');
    const at = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (at + 1) % enabled.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (at - 1 + enabled.length) % enabled.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = enabled.length - 1;
    if (next < 0) return;
    e.preventDefault();
    enabled[next].focus();
    set(enabled[next].dataset.ws as WorkspaceId);
  });
  exportGo.addEventListener('click', () => set('export'));

  // Alt+1〜9・Alt+0・Alt+-
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const m = /^Digit([0-9])$/.exec(e.code);
    if ((!m && e.code !== 'Minus') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (!m) { set('scene'); return; } // Alt+- = 11
    set(WORKSPACE_IDS[(Number(m[1]) + 9) % 10]); // Alt+1〜9 = 01〜09・Alt+0 = 10
  });

  new MutationObserver(render).observe(app, { attributes: true, attributeFilter: ['data-state'] });
  new ResizeObserver(() => keepVisible(tabOf(isEmpty() && !standalone(current) ? 'import' : current))).observe(tablist);

  // ---- 左の帯と左欄 -----------------------------------------------------------------------
  const savedLeft = readJson<{ open?: boolean; sec?: string }>(K_LEFT, {});
  let leftOpen = savedLeft.open === true;
  let leftSec: LeftSec = savedLeft.sec === 'layers' || savedLeft.sec === 'history' ? savedLeft.sec : 'file';

  function renderLeft(scroll: boolean) {
    leftpane.hidden = !leftOpen;
    for (const b of railBtns) b.setAttribute('aria-pressed', String(leftOpen && b.dataset.lp === leftSec));
    if (leftOpen && scroll) {
      const target = leftpane.querySelector<HTMLElement>(`.lp-sec[data-lp="${leftSec}"]`);
      if (target) leftpane.scrollTo({ top: target.offsetTop - leftpane.offsetTop, behavior: 'auto' });
    }
  }
  function setLeft(open: boolean, sec: LeftSec) {
    leftOpen = open;
    leftSec = sec;
    writeJson(K_LEFT, { open, sec });
    renderLeft(true);
  }
  for (const b of railBtns) {
    b.addEventListener('click', () => {
      const sec = b.dataset.lp as LeftSec;
      setLeft(!(leftOpen && leftSec === sec), sec);
    });
  }

  // PSD を開いたら（#layers が表示されたら）左欄を開いてレイヤーを見せる。
  let psd = !layersRoot.hidden;
  app.dataset.psd = psd ? '1' : '0';
  new MutationObserver(() => {
    const now = !layersRoot.hidden;
    if (now === psd) return;
    psd = now;
    app.dataset.psd = now ? '1' : '0';
    if (now) setLeft(true, 'layers');
  }).observe(layersRoot, { attributes: true, attributeFilter: ['hidden'] });

  // ---- 設定欄の <details> の開閉 -----------------------------------------------------------
  const savedSections = readJson<Record<string, boolean>>(K_SECTIONS, {});
  for (const d of document.querySelectorAll<HTMLDetailsElement>('details.section[data-sec]')) {
    const key = d.dataset.sec!;
    if (d.hasAttribute('data-fixed')) {
      d.open = true;
      d.addEventListener('toggle', () => { if (!d.open) d.open = true; });
      continue;
    }
    if (typeof savedSections[key] === 'boolean') d.open = savedSections[key];
    d.addEventListener('toggle', () => {
      const all = readJson<Record<string, boolean>>(K_SECTIONS, {});
      all[key] = d.open;
      writeJson(K_SECTIONS, all);
    });
  }

  // ---- ⓘ ---------------------------------------------------------------------------------
  const aboutBtn = $<HTMLButtonElement>('btn-about');
  const aboutPop = $('about-pop');
  $('about-ver').textContent = APP_VERSION;
  const closeAbout = () => { aboutPop.hidden = true; aboutBtn.setAttribute('aria-expanded', 'false'); };
  aboutBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = aboutPop.hidden;
    aboutPop.hidden = !open;
    aboutBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('am:close-popups', closeAbout);
  document.addEventListener('click', (e) => { if (!aboutPop.hidden && !aboutPop.contains(e.target as Node)) closeAbout(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !aboutPop.hidden) { closeAbout(); aboutBtn.focus(); }
  });

  // ---- ファイルの札 -----------------------------------------------------------------------
  const fcRow = leftpane.querySelector<HTMLElement>('.fc-row')!;
  const fcImg = fcRow.querySelector<HTMLImageElement>('img')!;
  const fcName = fcRow.querySelector<HTMLElement>('.fc-name')!;
  const fcMeta = fcRow.querySelector<HTMLElement>('.fc-meta')!;
  const info = (k: string) => document.querySelector<HTMLElement>(`[data-info="${k}"]`)!;

  function setFile(f: { name: string; meta: string; url: string } | null) {
    fcRow.hidden = f === null;
    if (!f) {
      fcImg.removeAttribute('src');
      fcName.textContent = fcMeta.textContent = '';
      for (const k of ['name', 'format', 'size']) info(k).textContent = '—';
      return;
    }
    fcImg.src = f.url;
    fcName.textContent = f.name;
    fcName.title = f.name;
    fcMeta.textContent = f.meta;
    const [format, size] = f.meta.split(' · ');
    info('name').textContent = f.name;
    info('name').title = f.name;
    info('format').textContent = format || '—';
    info('size').textContent = size || '—';
  }

  // ---- バッジ -----------------------------------------------------------------------------
  function setBadge(id: WorkspaceId, text: string | null) {
    const dot = tabOf(id).querySelector<HTMLElement>('.ws-dot')!;
    dot.hidden = text === null;
    if (text === null) { dot.removeAttribute('aria-label'); dot.removeAttribute('role'); }
    else { dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', text); dot.title = text; }
  }

  // ---- 仕事の札（下の帯） -----------------------------------------------------------------
  const jobsEl = $('jobs');
  const jobs = new Map<WorkspaceId, { text: string; ratio?: number }>();
  const NB = '\u00A0';
  const jobLabel = (j: { text: string; ratio?: number }) => (j.ratio === undefined ? j.text : `${j.text}${NB}${Math.round(Math.max(0, Math.min(1, j.ratio)) * 100)}%`);
  const jobBtns = new Map<WorkspaceId, { btn: HTMLButtonElement; label: HTMLElement }>();
  let moreEl: HTMLElement | null = null;
  function renderJobs() {
    const ids = [...jobs.keys()];
    jobsEl.hidden = ids.length === 0;
    // 札の要素は使い回す（進み具合が変わるたびに作り直すと、押している最中の札が消える）
    for (const [id, b] of [...jobBtns]) if (!jobs.has(id)) { b.btn.remove(); jobBtns.delete(id); }
    ids.slice(0, 2).forEach((id, i) => {
      let b = jobBtns.get(id);
      if (!b) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'job';
        btn.dataset.ws = id;
        const sp = document.createElement('span');
        sp.className = 'spinner';
        sp.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        btn.append(sp, label);
        btn.addEventListener('click', () => set(id));
        b = { btn, label };
        jobBtns.set(id, b);
      }
      b.label.textContent = jobLabel(jobs.get(id)!);
      b.btn.setAttribute('aria-label', `${NAMES[id]}の仕事: ${jobLabel(jobs.get(id)!).replace(NB, ' ')}。押すとその画面へ移ります`);
      if (jobsEl.children[i] !== b.btn) jobsEl.insertBefore(b.btn, jobsEl.children[i] ?? null);
    });
    for (const [id, b] of jobBtns) if (!ids.slice(0, 2).includes(id)) { b.btn.remove(); jobBtns.delete(id); }
    if (ids.length > 2) {
      if (!moreEl) { moreEl = document.createElement('span'); moreEl.className = 'job-more'; }
      moreEl.textContent = `ほか${NB}${ids.length - 2}`;
      jobsEl.append(moreEl);
    } else if (moreEl) { moreEl.remove(); moreEl = null; }
  }
  function setJob(ws: WorkspaceId, job: { text: string; ratio?: number } | null) {
    if (job === null) { if (!jobs.delete(ws)) return; }
    else {
      const prev = jobs.get(ws);
      if (prev && prev.text === job.text && prev.ratio === job.ratio) return;
      jobs.set(ws, { text: job.text, ratio: job.ratio });
    }
    renderJobs();
  }

  // ---- ショートカットの一覧 ----------------------------------------------------------------
  const shortcuts = createShortcuts();
  $('btn-shortcuts').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAbout();
    shortcuts.open(aboutBtn);
  });

  const bar = document.querySelector<HTMLElement>('.statusbar');
  if (bar) fitStatusbar(bar);
  const vpEl = document.getElementById('workspace');
  if (vpEl) fitFloats(vpEl);

  render();
  renderLeft(false);

  return {
    get current() { return current; },
    set,
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    setBadge,
    setFile,
    setJob,
  };
}
