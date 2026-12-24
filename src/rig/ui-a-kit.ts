// ① 素体・② パーツと骨 が共通で使う小さな道具（DOM 側）。純粋な部分は ui-setup-model.ts・ui-bones-model.ts。
import type { RGBAImage } from '../core/types.ts';
import { makeHelp } from '../help.ts';

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const I_MORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>';
export const I_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>';
export const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';

let helpN = 0;
/** 本文中の `<span data-help="…" data-hl="…">` を「?」に置き換える。 */
export function mountHelps(root: HTMLElement, prefix: string): void {
  for (const h of root.querySelectorAll<HTMLElement>('[data-help]')) {
    h.replaceWith(makeHelp(h.dataset.help!, `${h.dataset.hl ?? ''}の説明`, `${prefix}-help-${helpN++}`));
  }
}
export const helpSpan = (text: string, label: string): string => `<span data-help="${esc(text)}" data-hl="${esc(label)}"></span>`;

// ---- 小さな絵 ----------------------------------------------------------------------------------
const thumbCache = new WeakMap<RGBAImage, string>();
const thumbKey = new Map<number, WeakMap<RGBAImage, string>>();

/** image を縦横 box に収めた PNG の data URL（devicePixelRatio 2 倍で作る）。同じ image には 1 回だけ作る。 */
export function thumbUrl(img: RGBAImage, box: number): string {
  let cache = thumbCache;
  if (box !== 28) {
    let c = thumbKey.get(box);
    if (!c) { c = new WeakMap(); thumbKey.set(box, c); }
    cache = c;
  }
  const hit = cache.get(img);
  if (hit !== undefined) return hit;
  let url = '';
  try {
    const px = box * 2;
    const k = Math.min(px / img.width, px / img.height, 1);
    const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
    const src = document.createElement('canvas');
    src.width = img.width; src.height = img.height;
    src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const dst = document.createElement('canvas');
    dst.width = w; dst.height = h;
    const g = dst.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
    url = dst.toDataURL('image/png');
  } catch { url = ''; }
  cache.set(img, url);
  return url;
}

export function thumbEl(img: RGBAImage, box: number, cls = 'ra-thumb'): HTMLElement {
  const s = document.createElement('span');
  s.className = cls;
  const url = thumbUrl(img, box);
  if (url) {
    const i = document.createElement('img');
    i.alt = ''; i.draggable = false; i.src = url;
    s.append(i);
  }
  return s;
}

// ---- メニュー（`…`）--------------------------------------------------------------------------
export interface MenuItem { label: string; run(): void; disabled?: boolean; danger?: boolean; sep?: boolean }

let openMenu: { el: HTMLElement; off(): void } | null = null;
export function closeMenu(refocus = false): void {
  if (!openMenu) return;
  const m = openMenu;
  openMenu = null;
  m.off();
  const anchor = (m.el as HTMLElement & { _anchor?: HTMLElement })._anchor;
  m.el.remove();
  if (refocus && anchor?.isConnected) anchor.focus();
}

export function showMenu(anchor: HTMLElement, items: MenuItem[], label: string): void {
  closeMenu();
  const m = document.createElement('div') as HTMLElement & { _anchor?: HTMLElement };
  m.className = 'ra-menu';
  m.setAttribute('role', 'menu');
  m.setAttribute('aria-label', label);
  m._anchor = anchor;
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'ra-mi-sep'; s.setAttribute('role', 'separator'); m.append(s); continue; }
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.className = 'ra-mi' + (it.danger ? ' is-danger' : '');
    b.textContent = it.label;
    b.disabled = !!it.disabled;
    b.addEventListener('click', () => { closeMenu(!it.danger); it.run(); });
    m.append(b);
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  let w = Math.min(220, vw - 16);
  m.style.width = `${w}px`;
  // 長い名前（自分のポーズ・合図）が在る時だけ広げる。それでも切れる分は「…」で省き、全部の名前は title で読める
  const long = [...m.querySelectorAll<HTMLElement>('.ra-mi')].filter((b) => b.scrollWidth > b.clientWidth);
  if (long.length) {
    for (const b of long) b.title = b.textContent ?? '';
    w = Math.min(320, vw - 16);
    m.style.width = `${w}px`;
  }
  m.style.left = `${Math.min(Math.max(r.right - w, 8), vw - w - 8)}px`;
  const h = m.offsetHeight;
  m.style.top = `${r.bottom + 4 + h <= vh - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - h)}px`;
  const onOutside = (e: PointerEvent): void => { if (!m.contains(e.target as Node)) closeMenu(); };
  document.addEventListener('pointerdown', onOutside, true);
  openMenu = { el: m, off: () => document.removeEventListener('pointerdown', onOutside, true) };
  m.querySelector<HTMLElement>('.ra-mi:not(:disabled)')?.focus();
  m.addEventListener('keydown', (e) => {
    const list = [...m.querySelectorAll<HTMLElement>('.ra-mi:not(:disabled)')];
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Tab') closeMenu();
  });
}

export function moreButton(label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ra-ibtn';
  b.setAttribute('aria-haspopup', 'menu');
  b.setAttribute('aria-label', label);
  b.innerHTML = I_MORE;
  return b;
}
