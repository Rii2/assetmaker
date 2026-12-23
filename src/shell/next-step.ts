// 「次にすること」の帯。作業が終わると画面の下に出て、次の行き先を 1 つだけ大きく見せる（ほかは「ほかの行き先」の中）。
// 何を出すかは main.ts が決める。ここは出すことと、メニューの開け閉めだけ。

export interface NextAction { label: string; run(): void }
export interface NextStep { /** できたこと（「切り抜きができました」）。 */ done: string; main: NextAction; others: readonly NextAction[] }
export interface NextBar { show(step: NextStep | null): void }

export function createNextBar(root: HTMLElement): NextBar {
  root.innerHTML = `
    <div class="next-text" aria-live="polite"><b></b><small>次にすること</small></div>
    <div class="next-more">
      <button type="button" class="btn btn-ghost btn-sm" data-next="more" aria-haspopup="menu" aria-expanded="false">ほかの行き先<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg></button>
      <div class="next-menu" role="menu" hidden></div>
    </div>
    <button type="button" class="btn btn-primary next-main" data-next="main"></button>`;
  const done = root.querySelector('b')!;
  const more = root.querySelector<HTMLButtonElement>('[data-next="more"]')!;
  const menu = root.querySelector<HTMLElement>('.next-menu')!;
  const main = root.querySelector<HTMLButtonElement>('[data-next="main"]')!;
  let now: NextStep | null = null;

  const isOpen = (): boolean => !menu.hidden;
  function close(focus = false): void {
    if (!isOpen()) return;
    menu.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (focus) more.focus();
  }
  function open(): void {
    menu.replaceChildren(...now!.others.map((a) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = a.label;
      b.addEventListener('click', () => { close(); a.run(); });
      return b;
    }));
    menu.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    menu.querySelector<HTMLElement>('button')?.focus();
  }
  more.addEventListener('click', () => (isOpen() ? close() : open()));
  main.addEventListener('click', () => { close(); now?.main.run(); });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll<HTMLElement>('button')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 + items.length : -1;
    if (to >= 0) { e.preventDefault(); items[to % items.length].focus(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.preventDefault(); e.stopPropagation(); close(true); } }, true);
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !root.querySelector('.next-more')!.contains(e.target as Node)) close(); });
  document.addEventListener('am:close-popups', () => close());
  // 知らせ（.toast）が帯の上に出るように、帯の高さを渡す
  new ResizeObserver(() => document.documentElement.style.setProperty('--next-h', `${root.offsetHeight}px`)).observe(root);

  return {
    show(step) {
      const same = step !== null && now !== null && step.done === now.done && step.main.label === now.main.label && step.others.map((a) => a.label).join() === now.others.map((a) => a.label).join();
      now = step;
      if (same) return; // 押している最中に作り直さない（中身は now から読む）
      close();
      root.hidden = step === null;
      if (!step) return;
      done.textContent = step.done;
      main.textContent = step.main.label;
      more.hidden = step.others.length === 0;
    },
  };
}
