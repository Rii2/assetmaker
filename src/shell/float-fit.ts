// 表示部の左下（背景の切替・格子）と右下（拡大率）の浮き部品が横に並ばない狭さのとき、左下を右下の上の段へ積む。
// 並ばない = 表示部の幅 < 左の幅 + 右の幅 + 左右の余白 24 + 間 8。数字は測る（ボタンの数・文言で変わる）。
// 積んだ高さ（右下の高さ + 8）は html の --float-extra に入れ、知らせ（toast）がその上に出る。見た目は shell.css。

export function fitFloats(workspace: HTMLElement): void {
  const bl = workspace.querySelector<HTMLElement>('.float-bl');
  const br = workspace.querySelector<HTMLElement>('.float-br');
  if (!bl || !br) return;
  const root = document.documentElement;
  let raf = 0;
  function fit(): void {
    raf = 0;
    const vw = workspace.clientWidth;
    if (vw === 0 || !bl!.offsetWidth || !br!.offsetWidth) return; // 表示部が隠れている間は触らない
    const stack = vw < bl!.offsetWidth + br!.offsetWidth + 24 + 8;
    workspace.classList.toggle('stack-floats', stack);
    workspace.style.setProperty('--float-br-h', `${br!.offsetHeight}px`);
    root.style.setProperty('--float-extra', stack ? `${br!.offsetHeight + 8}px` : '0px');
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(fit); };
  const ro = new ResizeObserver(schedule);
  ro.observe(workspace);
  ro.observe(bl);
  ro.observe(br);
  schedule();
}
