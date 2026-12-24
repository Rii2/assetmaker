// ③・④ が共有する DOM の小さな部品（既存の .seg・.switch・.field・.help の作りに合わせる）。
import { makeHelp } from '../help.ts';
import type { Attachment } from './types.ts';

let uid = 0;
export const nextId = (p: string): string => `${p}${++uid}`;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function help(text: string, label: string): HTMLElement { return makeHelp(text, `${label}の説明`, nextId('rg-h')); }

export function fieldEl(label: string, body: HTMLElement | null, helpText?: string): { el: HTMLElement; head: HTMLElement; text: HTMLElement } {
  const f = h('div', 'field');
  const l = h('div', 'label');
  const t = h('span', 'label-text');
  const name = h('span', undefined, label);
  t.append(name);
  if (helpText) t.append(help(helpText, label));
  l.append(t);
  f.append(l);
  if (body) f.append(body);
  return { el: f, head: l, text: name };
}

export function segEl(label: string, opts: { v: string; t: string }[], pick: (v: string) => void): { el: HTMLElement; set(v: string): void } {
  const seg = h('div', 'seg');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', label);
  const btns = opts.map((o) => {
    const b = h('button', undefined, o.t);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.v = o.v;
    b.addEventListener('click', () => pick(o.v));
    return b;
  });
  seg.append(...btns);
  return { el: seg, set(v) { for (const b of btns) b.setAttribute('aria-checked', String(b.dataset.v === v)); } };
}

export function switchEl(text: string, change: (on: boolean) => void, helpText?: string): { el: HTMLElement; set(on: boolean): void; input: HTMLInputElement } {
  const l = h('label', 'switch');
  const t = h('span', 'switch-text', text);
  if (helpText) t.append(' ', help(helpText, text));
  const i = h('input');
  i.type = 'checkbox';
  i.setAttribute('role', 'switch');
  // label の相手は、書かないと中で最初の押せる物 = 先に在る「?」になり、名前やつまみを押しても切り替わらない
  if (helpText) { i.id = nextId('rg-s'); l.htmlFor = i.id; }
  const tr = h('span', 'track');
  tr.setAttribute('aria-hidden', 'true');
  l.append(t, i, tr);
  i.addEventListener('change', () => change(i.checked));
  return { el: l, input: i, set(on) { if (i.checked !== on) i.checked = on; } };
}

export function rangeEl(label: string, min: number, max: number, step: number, fmt: (v: number) => string, input: (v: number) => void): { el: HTMLElement; set(v: number): void } {
  const id = nextId('rg-r');
  const f = h('div', 'field');
  const l = h('label', 'label');
  l.htmlFor = id;
  const name = h('span', undefined, label);
  const out = h('output');
  l.append(name, out);
  const r = h('input');
  r.type = 'range';
  r.id = id;
  r.min = String(min); r.max = String(max); r.step = String(step);
  const paint = (v: number): void => {
    out.textContent = fmt(v);
    r.style.setProperty('--fill', `${((v - min) / (max - min)) * 100}%`);
  };
  r.addEventListener('input', () => { const v = Number(r.value); paint(v); input(v); });
  f.append(l, r);
  return { el: f, set(v) { if (document.activeElement !== r) r.value = String(v); paint(v); } };
}

/** 札の小さな絵（48 px）。Attachment ごとに 1 回だけ作って覚える（Attachment は書き換えない）。 */
const THUMBS = new WeakMap<Attachment, string>();
export const THUMB = 48;
export function thumbUrl(a: Attachment): string {
  const hit = THUMBS.get(a);
  if (hit) return hit;
  let url = '';
  const { width: w, height: hgt, data } = a.image;
  if (w > 0 && hgt > 0) {
    const src = document.createElement('canvas');
    src.width = w; src.height = hgt;
    const sctx = src.getContext('2d');
    const dst = document.createElement('canvas');
    dst.width = THUMB * 2; dst.height = THUMB * 2;
    const dctx = dst.getContext('2d');
    if (sctx && dctx) {
      sctx.putImageData(new ImageData(new Uint8ClampedArray(data), w, hgt), 0, 0);
      const k = Math.min(1, (THUMB * 2 - 4) / Math.max(w, hgt));
      const dw = Math.max(1, Math.round(w * k)), dh = Math.max(1, Math.round(hgt * k));
      dctx.imageSmoothingQuality = 'high';
      dctx.drawImage(src, (THUMB * 2 - dw) / 2, (THUMB * 2 - dh) / 2, dw, dh);
      url = dst.toDataURL('image/png');
    }
  }
  THUMBS.set(a, url);
  return url;
}

/** 1 行の入力欄（Enter で決める・Esc でやめる）。 */
export function inlineInput(value: string, label: string, done: (v: string | null) => void): HTMLInputElement {
  const i = h('input', 'rg-input');
  i.type = 'text';
  i.maxLength = 40;
  i.value = value;
  i.setAttribute('aria-label', label);
  i.autocomplete = 'off';
  let fin = false;
  const end = (v: string | null): void => { if (fin) return; fin = true; done(v); };
  i.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); end(i.value); } else if (e.key === 'Escape') { e.preventDefault(); end(null); }
  });
  i.addEventListener('blur', () => end(null));
  requestAnimationFrame(() => { i.focus(); i.select(); });
  return i;
}
