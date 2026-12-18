// 「?」の吹き出し（.help-wrap > .help + .help-pop）。hover・focus・クリックで開く。
// 吹き出しは position: fixed で画面の内側に収める（設定欄の端で切れない）。
// 一度だけ document に登録すれば、後から作られた「?」（復元パネルなど）にも効く。

const POP_W = 240;
let bound = false;

const wrapOf = (t: EventTarget | null): HTMLElement | null => (t instanceof Element ? t.closest<HTMLElement>('.help-wrap') : null);

function place(wrap: HTMLElement): void {
  const btn = wrap.querySelector<HTMLElement>('.help');
  const pop = wrap.querySelector<HTMLElement>('.help-pop');
  if (!btn || !pop) return;
  const r = btn.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const w = Math.min(POP_W, vw - 16);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2))}px`;
  const h = pop.offsetHeight;
  const below = r.bottom + 6 + h <= vh - 8;
  pop.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px`;
}

function refresh(wrap: HTMLElement): void {
  const open = wrap.matches(':hover') || wrap.contains(document.activeElement) || wrap.dataset.pinned === '1';
  wrap.classList.toggle('open', open);
  const btn = wrap.querySelector('.help');
  btn?.setAttribute('aria-expanded', String(open));
  if (open) place(wrap);
}

export function bindHelp(): void {
  if (bound) return;
  bound = true;
  const on = (type: string, fn: (e: Event, w: HTMLElement) => void) =>
    document.addEventListener(type, (e) => { const w = wrapOf(e.target); if (w) fn(e, w); }, true);
  on('pointerover', (_e, w) => refresh(w));
  on('pointerout', (e, w) => { if (!w.contains((e as PointerEvent).relatedTarget as Node | null)) setTimeout(() => refresh(w), 0); });
  on('focusin', (_e, w) => refresh(w));
  on('focusout', (_e, w) => setTimeout(() => refresh(w), 0));
  document.addEventListener('click', (e) => {
    const w = wrapOf(e.target);
    const onBtn = w && e.target instanceof Element && e.target.closest('.help');
    for (const o of document.querySelectorAll<HTMLElement>('.help-wrap[data-pinned="1"]')) if (o !== w) { delete o.dataset.pinned; refresh(o); }
    if (w && onBtn) { w.dataset.pinned = w.dataset.pinned === '1' ? '' : '1'; refresh(w); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = document.querySelectorAll<HTMLElement>('.help-wrap.open');
    if (!open.length) return;
    for (const o of open) { delete o.dataset.pinned; o.classList.remove('open'); }
    e.preventDefault(); // ほかの Esc（実行の中止・ダイアログ）に回さない
  }, true);
  window.addEventListener('resize', () => document.querySelectorAll<HTMLElement>('.help-wrap.open').forEach(place));
}

/** 復元パネルなど、JS で作る「?」の中身。 */
export function makeHelp(text: string, label: string, id: string): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = 'help-wrap';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'help';
  btn.textContent = '?';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-describedby', id);
  const pop = document.createElement('span');
  pop.className = 'help-pop';
  pop.setAttribute('role', 'tooltip');
  pop.id = id;
  pop.textContent = text;
  wrap.append(btn, pop);
  return wrap;
}
