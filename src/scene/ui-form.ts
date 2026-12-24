// 右の欄の部品と、作り直しの仕組み。
// build(鍵, 作る関数): 鍵が同じ間は DOM を作り直さず、値だけを入れ直す（入力の途中でフォーカスを失わない）。
import { fieldEl, h, help, nextId, rangeEl, segEl, switchEl } from '../rig/ui-motion-dom.ts';
import type { MenuItem } from '../rig/ui-a-kit.ts';
import { moreButton, showMenu } from '../rig/ui-a-kit.ts';
import { isLight } from './lights.ts';
import type { ScenePlayer } from './player.ts';
import type { SceneMedia } from './media.ts';
import type { SceneStage } from './ui-stage.ts';
import type { SceneStore } from './store.ts';
import type { SceneProject, SceneItem, Cut } from './types.ts';
import type { SceneExportJob } from './export/job.ts';

export { h, help };

export interface SceneCtx {
  store: SceneStore;
  media: SceneMedia;
  player: ScenePlayer;
  stage: SceneStage;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  confirm(message: string, ok: string): Promise<boolean>;
  pickFiles(accept: string, many: boolean): Promise<File[]>;
  seek(frame: number): void;
  /** 今のカットと、その中の時刻。 */
  /** 今の時刻でカットを分ける。 */
  split(): void;
  now(): { cut: Cut; t: number; frame: number };
  commit(next: SceneProject, label: string, merge?: string): void;
  /** 進みの帯と中止つきで 1 つ走らせる。失敗は段の 1 行に出して null。 */
  run<T>(step: Step, text: string, f: (progress: (ratio: number | undefined, text?: string) => void, signal: AbortSignal) => Promise<T>): Promise<T | null>;
  readonly busy: boolean;
  addFiles(files: File[], how?: { slot?: Slot }): Promise<void>;
  /** 引いている途中なら終わるまで待つ（待っている間に積むと、離したときに消えてしまう）。 */
  settled(): Promise<void>;
  addRigCast(): void;
  replaceWithRig(castId: string): void;
  addSampleCast(): void;
  castThumb(id: string): HTMLElement;
  imageThumb(id: string): HTMLElement;
  /** 立体感の窓を開く。 */
  editRelief(kind: 'cast' | 'image', id: string): void;
  export(job: SceneExportJob): Promise<void>;
  audition(soundId: string): void;
  /** 下の時間の帯で、そのセリフの口の行を開いて見せる。 */
  editMouth(lineId: string): void;
  saveProject(): Promise<void>;
}
/** 足した物の置き方: 今のカットの背景・置く（絵は画面に・音は効果音に）・効果音・BGM。 */
export type Slot = 'bg' | 'place' | 'se' | 'bgm';
export type Step = 1 | 2 | 3 | 4 | 5 | 6;
export interface Section { render(): void; status(): string; dispose?(): void }

export class Form {
  readonly root: HTMLElement;
  private key = '\u0000';
  private sets: (() => void)[] = [];
  private box: HTMLElement;
  constructor(root: HTMLElement) { this.root = root; this.box = root; }

  build(key: string, make: (f: Form) => void): void {
    if (key !== this.key) {
      this.key = key; this.sets = [];
      const active = document.activeElement;
      const had = active instanceof HTMLElement && this.root.contains(active) ? active : null;
      const id = had?.dataset.fid; const text = had instanceof HTMLTextAreaElement || (had instanceof HTMLInputElement && had.type === 'text') ? had : null;
      const caret = text ? [text.selectionStart, text.selectionEnd] : null;
      this.root.replaceChildren(); this.box = this.root;
      make(this);
      // 作り直しても同じ所にフォーカスを戻せるよう、名前と順番で印を付ける
      const n = new Map<string, number>();
      for (const e of this.root.querySelectorAll<HTMLElement>('button, input, select, textarea, summary')) {
        if (e.dataset.fid) continue;
        const k = `${e.tagName}|${e.getAttribute('aria-label') ?? e.textContent}`; const c = n.get(k) ?? 0; n.set(k, c + 1);
        e.dataset.fid = `${k}|${c}`;
      }
      for (const s of this.sets) s(); // 値を入れてからフォーカスする（フォーカス中の欄には値を入れないため）
      if (id) {
        const e = this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(id)}"]`);
        e?.focus({ preventScroll: true });
        if (caret && (e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement)) e.setSelectionRange(caret[0], caret[1]);
      }
      return;
    }
    for (const s of this.sets) s();
  }
  /** 次に呼ばれたとき、必ず作り直す。 */
  reset(): void { this.key = '\u0000'; }
  on(set: () => void): void { this.sets.push(set); }
  add<T extends HTMLElement>(e: T): T { this.box.append(e); return e; }
  title(text: string, helpText?: string): HTMLElement {
    const t = h('h4', 'se-h', text);
    if (helpText) t.append(' ', help(helpText, text));
    return this.add(t);
  }
  note(text: string): HTMLElement { return this.add(h('p', 'se-note', text)); }
  /** 折りたたみ。中は f に作る。 */
  fold(label: string, make: () => void, open = false): HTMLDetailsElement {
    const d = h('details', 'se-fold'); d.open = open || FOLDS.has(label);
    d.append(h('summary', undefined, label));
    d.addEventListener('toggle', () => { if (d.open) FOLDS.add(label); else FOLDS.delete(label); });
    const body = h('div', 'se-fold-body'); d.append(body);
    this.add(d);
    const old = this.box; this.box = body; make(); this.box = old;
    return d;
  }
  row(...els: HTMLElement[]): HTMLElement { const r = h('div', 'se-row'); r.append(...els); return this.add(r); }
  button(text: string, run: () => void, o: { cls?: string; disabled?: () => boolean; show?: () => boolean; tip?: string; hint?: string } = {}): HTMLButtonElement {
    const b = h('button', `btn btn-sm ${o.cls ?? 'btn-secondary'}`);
    b.append(h('span', 'se-ell', text));
    b.type = 'button';
    if (o.tip) { b.dataset.tip = o.tip; }
    if (o.hint) b.title = o.hint; // 長い説明（欄の端で切れないように、ブラウザの吹き出しで出す）
    b.addEventListener('click', run);
    if (o.disabled) this.on(() => { b.disabled = o.disabled!(); });
    if (o.show) this.on(() => { b.hidden = !o.show!(); });
    return b;
  }
  range(label: string, o: { min: number; max: number; step: number; fmt(v: number): string; get(): number; set(v: number): void; help?: string }): HTMLElement {
    const r = rangeEl(label, o.min, o.max, o.step, o.fmt, o.set);
    if (o.help) r.el.querySelector('label > span')?.append(' ', help(o.help, label));
    this.on(() => r.set(o.get()));
    return this.add(r.el);
  }
  select(label: string, opts: readonly { id: string; name: string }[], get: () => string, set: (v: string) => void, helpText?: string): HTMLSelectElement {
    const s = h('select', 'ra-input se-select');
    s.setAttribute('aria-label', label);
    for (const o of opts) { const e = h('option', undefined, o.name); e.value = o.id; s.append(e); }
    s.addEventListener('change', () => set(s.value));
    this.on(() => { s.value = get(); });
    this.add(fieldEl(label, s, helpText).el);
    return s;
  }
  seg(label: string, opts: readonly { id: string; name: string }[], get: () => string, set: (v: string) => void, helpText?: string): void {
    const s = segEl(label, opts.map((o) => ({ v: o.id, t: o.name })), (v) => { if (v !== get()) set(v); });
    this.on(() => s.set(get()));
    this.add(fieldEl(label, s.el, helpText).el);
  }
  toggle(label: string, get: () => boolean, set: (v: boolean) => void, helpText?: string): HTMLElement {
    const s = switchEl(label, set, helpText);
    this.on(() => s.set(get()));
    return this.add(s.el);
  }
  text(label: string, get: () => string, set: (v: string) => void, o: { max?: number; bare?: boolean; placeholder?: string; fid?: string } = {}): HTMLInputElement {
    const i = h('input', 'ra-input');
    i.type = 'text'; i.maxLength = o.max ?? 40; i.setAttribute('aria-label', label); i.autocomplete = 'off';
    if (o.placeholder) i.placeholder = o.placeholder;
    if (o.fid) i.dataset.fid = o.fid;
    i.addEventListener('input', () => { if (!i.value.trim() && !o.placeholder) return; set(i.value); });
    i.addEventListener('blur', () => { i.value = get(); });
    this.on(() => { if (document.activeElement !== i) i.value = get(); });
    if (!o.bare) this.add(fieldEl(label, i).el);
    return i;
  }
  /** 数の入力（Enter か離れたときに決める）。 */
  number(label: string, get: () => number, set: (v: number) => void, o: { min: number; max: number; step: number; digits?: number; unit?: string }): HTMLElement {
    const i = h('input', 'ra-input se-num');
    i.type = 'number'; i.min = String(o.min); i.max = String(o.max); i.step = String(o.step); i.setAttribute('aria-label', label);
    const show = (): string => String(Number(get().toFixed(o.digits ?? 2)));
    const done = (): void => { const v = Number(i.value); if (i.value !== '' && Number.isFinite(v)) set(Math.min(o.max, Math.max(o.min, v))); i.value = show(); };
    i.addEventListener('change', done);
    this.on(() => { if (document.activeElement !== i) i.value = show(); });
    const w = h('label', 'se-numw'); w.append(h('span', undefined, label), i);
    if (o.unit) w.append(h('span', 'se-unit', o.unit));
    return w;
  }
  color(label: string, get: () => string, set: (v: string) => void): HTMLElement {
    const id = nextId('se-c');
    const w = h('label', 'se-color'); w.htmlFor = id;
    const i = h('input'); i.type = 'color'; i.id = id;
    i.addEventListener('input', () => set(i.value));
    this.on(() => { if (document.activeElement !== i) i.value = get(); });
    w.append(i, h('span', undefined, label));
    return w;
  }
  more(label: string, items: () => MenuItem[]): HTMLButtonElement {
    const b = moreButton(label);
    b.addEventListener('click', () => showMenu(b, items(), label));
    return b;
  }
}
const FOLDS = new Set<string>();

export const pct = (v: number): string => `${Math.round(v * 100)}%`;
export const sec = (v: number): string => `${v.toFixed(v < 10 ? 2 : 1)} 秒`;
export const deg = (v: number): string => `${Math.round(v)}°`;

/** 今のカットで選んでいる置いた物。 */
export function pickedItem(store: SceneStore): SceneItem | null {
  const v = store.view; const p = v.pick;
  const id = p.kind === 'item' ? p.id : p.kind === 'motion' || p.kind === 'face' || p.kind === 'skin' ? p.itemId : p.kind === 'key' ? p.who : null;
  return id ? store.project.cuts.find((c) => c.id === v.cutId)?.items.find((i) => i.id === id) ?? null : null;
}
/** 今のカットで選んでいる照明の id（照明のキーを選んでいるときも）。 */
export function pickedLight(store: SceneStore): string | null {
  const v = store.view; const p = v.pick; const id = p.kind === 'light' ? p.id : p.kind === 'key' ? p.who : null;
  return isLight(store.project.cuts.find((c) => c.id === v.cutId), id) ? id : null;
}
export const EASE_OPTIONS = [
  { id: 'inOut', name: 'なめらか' }, { id: 'linear', name: '一定の速さ' }, { id: 'in', name: 'だんだん速く' }, { id: 'out', name: 'だんだん遅く' }, { id: 'step', name: '次のキーで切り替わる' },
] as const;

const ids = new WeakMap<object, number>(); let idN = 0;
/** 同じ物なら同じ番号（作り直しの鍵に使う）。 */
export const objId = (o: object): number => { let n = ids.get(o); if (n === undefined) { n = ++idN; ids.set(o, n); } return n; };
