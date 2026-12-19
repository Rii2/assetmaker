// 下の帯（.statusbar）が足りないときに、譲る順に隠す: カーソル → 統計の .opt → 統計。重ねない・字を切らない。
// 隠す印は帯の data-fit（空白区切り: cur / opt / stats）。見た目は shell.css。
// 毎回「全部出す」から測り直す（隠したまま戻らない・行き来しない）。

export function fitStatusbar(bar: HTMLElement): () => void {
  const stats = bar.querySelector<HTMLElement>('.stats');
  if (!stats) return () => {};
  const over = () => stats.scrollWidth > stats.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1;
  let raf = 0;
  function fit(): void {
    raf = 0;
    const steps = ['cur', 'opt', 'stats'];
    let on = '';
    bar.dataset.fit = on;
    for (const s of steps) {
      if (!over()) break;
      on = on ? `${on} ${s}` : s;
      bar.dataset.fit = on;
    }
    if (!on) delete bar.dataset.fit;
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(fit); };
  new ResizeObserver(schedule).observe(bar);
  const mo = new MutationObserver(schedule);
  for (const id of ['stats', 'jobs', 'ai-status']) {
    const el = bar.querySelector(`#${id}`);
    if (el) mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  }
  schedule();
  return schedule;
}
