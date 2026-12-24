// 「演じる」欄の部品どうしで使う、小さな DOM の道具（見た目は ③ の部品と style.css の物）。
import { cancelled, listDevices } from './live/device.ts';
import type { LiveKind } from './live/device.ts';
import type { LiveRig } from './live/source.ts';
import type { LiveDevice } from './live/types.ts';
import { CHEV } from './ui-a-kit.ts';
import type { LivePrefs } from './ui-live-model.ts';
import { h } from './ui-motion-dom.ts';
import type { RigSectionCtx } from './ui-types.ts';

/** 欄を 1 回開いている間、部品どうしで共有する物。 */
export interface LiveHub {
  readonly ctx: RigSectionCtx;
  readonly rig: LiveRig;
  /** 欄を閉じたら切れる（耳・待ち・許しの待ちは、これで片付く）。 */
  readonly signal: AbortSignal;
  readonly prefs: LivePrefs;
  save(p: Partial<LivePrefs>): void;
}
/** 使う物 1 つ（カメラ・マイク・手で）。 */
export interface LiveUse {
  readonly el: HTMLElement;
  /** 使い始める。使えなければ、理由の文（画面にそのまま出せる）を投げる。 */
  start(): Promise<void>;
  /** 放す（使っていなければ何もしない）。 */
  stop(): void;
  /** 正面や声を覚えている途中か（その間は録れない）。 */
  readonly busy: boolean;
  /** 機械を開いている途中か（許しを待っている・別の機械につなぎ替えている）。その間に録ると、その物の音や顔が抜ける。 */
  readonly opening: boolean;
  /** 覚えている途中なら、やめて true。 */
  cancel(): boolean;
  /** ステージの 1 コマごと（計器と字を描き直す）。 */
  paint(): void;
}

/** 秒。LiveRig・カメラと同じ時計。 */
export const clock = (): number => performance.now() / 1000;

/** 文を、折らない所（数と単位の間・空白や閉じかっこと助詞の間）を囲んで返す。 */
export const nb = (t: string): (Node | string)[] => t.split(/([\w./-]+ [ぁ-ん秒周個枚本コ]|「[^「」|]{1,12}」[ぁ-ん]|[^「」|]」[ぁ-ん])/).map((x, i) => (i % 2 ? h('span', 'lv-nb', x) : x));
/** 文を入れる。| は、行を折ってよい所。「PC の」「ai-server を」のような空白では折らない（行の頭を、助詞にしない）。 */
export function say(el: HTMLElement, text: string): void {
  if (el.dataset.said === text) return;
  el.dataset.said = text;
  el.replaceChildren(...text.split('|').flatMap((t, i) => (i ? [document.createElement('wbr'), ...nb(t)] : nb(t))));
}
/** 1 行の知らせ（空なら場所を取らない）。bad = 失敗の色。 */
export interface Note { readonly el: HTMLElement; say(text: string | null, bad?: boolean): void }
export function note(cls = ''): Note {
  const el = h('p', `rm-note lv-note ${cls}`.trim()); el.setAttribute('role', 'status'); el.hidden = true;
  return { el, say(text, bad = false) { el.hidden = !text; el.classList.toggle('lv-bad', bad); say(el, text ?? ''); } };
}
/** いつも出ている 1 行。 */
export function line(text: string, cls = ''): HTMLElement {
  const el = h('p', `rm-note ${cls}`.trim()); say(el, text);
  return el;
}

export function button(text: string, cls = 'btn-secondary'): HTMLButtonElement {
  const b = h('button', `btn ${cls} btn-sm`, text); b.type = 'button';
  return b;
}
export function row(...els: (Node | string)[]): HTMLElement { const el = h('div', 'rm-bar lv-row'); el.append(...els); return el; }
/** 枠で囲んだ 1 まとまり。 */
export function box(name: string): HTMLElement {
  const el = h('div', 'lv-box'); el.setAttribute('role', 'group'); el.setAttribute('aria-label', name);
  return el;
}
/** 録っている間は触れなくする物の囲み（録りの間、session が disabled にする）。 */
export function lockable(...els: (Node | string)[]): HTMLFieldSetElement { const f = h('fieldset', 'lv-lock'); f.append(...els); return f; }
/** 畳んだ欄。 */
export function folder(title: string): { el: HTMLDetailsElement; body: HTMLElement } {
  const el = h('details', 'section rm-details lv-fold'); const summary = h('summary'); const body = h('div', 'section-body');
  summary.append(h('span', undefined, title)); summary.insertAdjacentHTML('beforeend', CHEV);
  el.append(summary, body);
  return { el, body };
}
/** 左に短い名前・右に選ぶ物、の 1 行。 */
export function pickRow(name: string, select: HTMLSelectElement): HTMLElement {
  const l = h('label', 'lv-pick'); l.append(h('span', undefined, name), select);
  return l;
}

/**
 * 機械（カメラ・マイク）を選ぶ 1 行。つなぎ替えたら、並べ直す。
 * 一覧は、初めての時に数秒遅れて届くことがある（ブラウザが、カメラもマイクも全部調べる）。その間も、取れなかった時も、空の箱にはしない。
 */
export function devicePicker(kind: LiveKind, name: string, change: (id: string) => void): { readonly el: HTMLElement; show(current: string): void; hide(): void } {
  const select = h('select'); const el = pickRow(name, select); let current = ''; let on = false; let turn = 0;
  const media = navigator.mediaDevices as MediaDevices | undefined;
  const pick = (): void => { if ([...select.options].some((o) => o.value === current)) select.value = current; };
  const fill = (list: readonly LiveDevice[]): void => { select.replaceChildren(...list.map((d) => { const o = h('option', undefined, d.name); o.value = d.id; return o; })); pick(); };
  const load = async (): Promise<void> => {
    const mine = ++turn;
    if (select.options.length) pick(); else fill([{ id: current, name: '調べています…' }]);
    const list = await listDevices(kind);
    if (mine === turn && on) fill(list.length ? list : [{ id: current, name: `今の${name}` }]);
  };
  const again = (): void => { void load(); };
  select.addEventListener('change', () => { current = select.value; change(current); });
  return {
    el,
    show(id) { current = id; if (!on) { on = true; media?.addEventListener?.('devicechange', again); } again(); },
    hide() { on = false; media?.removeEventListener?.('devicechange', again); },
  };
}

/** signal が切れたら一緒に切れる、内側の中止。 */
export function inner(signal: AbortSignal): AbortController {
  const c = new AbortController(); const quit = (): void => c.abort();
  if (signal.aborted) quit();
  else { signal.addEventListener('abort', quit, { once: true }); c.signal.addEventListener('abort', () => signal.removeEventListener('abort', quit), { once: true }); }
  return c;
}
/** 秒を待つ。signal が切れたら投げる（LiveError の cancelled）。 */
export function sleep(seconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const quit = (): void => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', quit); resolve(); }, seconds * 1000);
    if (signal.aborted) quit(); else signal.addEventListener('abort', quit, { once: true });
  });
}
/** 中止・閉じた時の投げ物か（画面には出さない）。 */
export const isCancel = (e: unknown): boolean => typeof e === 'object' && e !== null && ((e as { code?: unknown }).code === 'cancelled' || (e as { name?: unknown }).name === 'AbortError');
export const textOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'うまくいきませんでした。|もう一度試してください');
