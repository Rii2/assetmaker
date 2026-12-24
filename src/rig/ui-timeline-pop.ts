// タイムラインの小さな窓: 値を直す札（body の直下・押した所のそば）と、確かめる窓。
import { h, nextId } from './ui-motion-dom.ts';
import { ICON, iconBtn } from './ui-timeline-ctx.ts';

export interface Card { readonly el: HTMLElement; readonly body: HTMLElement; close(refocus?: boolean): void; /** 中身の高さが変わった後に、場所を取り直す。 */ place(): void }
let open: Card | null = null;
export const closeCard = (refocus = false): void => open?.close(refocus);
export const cardOpen = (): boolean => open !== null;

/**
 * 小さな窓を anchor のそばに開く（下に入らなければ上・画面からはみ出さない）。Esc・× ・外を押す = 閉じる。Tab は中で回る。
 * role="dialog" なので、開いている間は、ステージとタイムラインのキーは効かない。back = 閉じた後のフォーカスの戻り先。
 */
export function openCard(anchor: HTMLElement | DOMRect, title: string, back: () => void, onClose?: () => void): Card {
  closeCard();
  const el = h('div', 'tl-card'), body = h('div', 'tl-card-body'), id = nextId('tl-c');
  const name = h('span', 'tl-card-t', title), x = iconBtn('tl-card-x', ICON.close, '閉じる');
  const head = h('div', 'tl-card-head');
  name.id = id;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-labelledby', id);
  el.tabIndex = -1;
  head.append(name, x);
  el.append(head, body);
  document.body.append(el);
  const rect = (): DOMRect => (anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor);
  /** 開いた側（上か下）。中身の高さが変わっても、反対側へ飛ばさない。 */
  let above: boolean | null = null;
  function place(): void {
    const r = rect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    el.style.maxHeight = `${vh - 16}px`;
    const w = el.offsetWidth, H = el.offsetHeight, fits = r.bottom + 6 + H <= vh - 8;
    above ??= !fits;
    el.style.left = `${Math.max(8, Math.min(vw - w - 8, r.left))}px`;
    el.style.top = `${!above && fits ? r.bottom + 6 : Math.max(8, Math.min(vh - H - 8, r.top - 6 - H))}px`;
  }
  // 確かめる窓（body の別の所に出る）を押した時は閉じない
  const outside = (e: PointerEvent): void => { const t = e.target as Element; if (!el.contains(t) && !t.closest?.('dialog, .ra-menu')) close(false); };
  function close(refocus = true): void {
    if (open?.el !== el) return;
    open = null;
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', place);
    el.remove();
    onClose?.();
    if (refocus) back();
  }
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('resize', place);
  x.addEventListener('click', () => close());
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      const list = [...el.querySelectorAll<HTMLElement>('button, input, select')].filter((b) => !(b as HTMLButtonElement).disabled && b.offsetParent !== null && b.tabIndex >= 0);
      const at = list.indexOf(document.activeElement as HTMLElement), to = e.shiftKey ? at - 1 : at + 1;
      if (to < 0 || to >= list.length || at < 0) { e.preventDefault(); list[e.shiftKey ? list.length - 1 : 0]?.focus(); }
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation(); // 中で打った字を、画面全体のキーにしない
  });
  // 押すと押せなくなるボタン（頭をそろえる・もとの順）がある。そのままだとフォーカスが窓の外（body）へ落ちて、Esc と Tab が窓に届かなくなる
  el.addEventListener('click', () => { const at = document.activeElement; if (open?.el === el && (at === document.body || (at instanceof HTMLButtonElement && at.disabled))) el.focus({ preventScroll: true }); });
  open = { el, body, close, place };
  // 中身は呼んだ側が、すぐ後に入れる。次のコマまでに場所を決めて、初めの部品へ
  queueMicrotask(() => { if (open?.el !== el) return; place(); (body.querySelector<HTMLElement>('[data-first], input, select, button') ?? el).focus({ preventScroll: true }); });
  return open;
}

/** 「はい・やめる」を尋ねる（枠の確かめる窓と同じ作り）。 */
export function confirmBox(message: string, okText: string, cancelText = 'やめる', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const id = nextId('tl-q'), d = h('dialog', 'dialog rig-confirm tl-confirm');
    d.setAttribute('aria-labelledby', id);
    const head = h('div', 'dialog-head'), title = h('h2', undefined, '確認'), body = h('div', 'dialog-body'), foot = h('div', 'dialog-foot');
    title.id = id;
    head.append(title);
    body.append(h('p', undefined, message));
    const btn = (cls: string, text: string, v: string): HTMLButtonElement => { const b = h('button', cls, text); b.type = 'button'; b.addEventListener('click', () => d.close(v)); return b; };
    const no = btn('btn btn-ghost', cancelText, 'no');
    foot.append(no, btn(danger ? 'btn btn-secondary tl-danger' : 'btn btn-primary', okText, 'yes'));
    d.append(head, body, foot);
    document.body.append(d);
    d.addEventListener('keydown', (e) => e.stopPropagation()); // 窓の裏の画面のキーにしない（Esc は dialog が閉じる）
    d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'yes'); });
    d.showModal();
    no.focus();
  });
}
