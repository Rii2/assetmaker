// 公開ページで AI の要る操作を押した後の案内（手元で開いた時は出さない。呼ぶ側が確かめる）。
export const RUN_LOCALLY = 'https://github.com/Rii2/assetmaker/blob/main/README.ja.md#' + encodeURIComponent('手元で動かす');

export function showAiNote(): void {
  if (typeof document === 'undefined' || !document.body || document.getElementById('ai-note')) return;
  const box = document.createElement('div');
  box.id = 'ai-note';
  box.className = 'ai-note';
  box.setAttribute('role', 'status');
  box.innerHTML = `<p><span>AI の機能は、</span><span>手元で動かすと</span><span>使えます</span></p>
    <a href="${RUN_LOCALLY}" target="_blank" rel="noopener">手元で動かす</a>
    <button type="button" class="btn btn-ghost btn-sm">閉じる</button>`;
  box.querySelector('button')!.addEventListener('click', hideAiNote);
  document.body.append(box);
}

export function hideAiNote(): void {
  if (typeof document !== 'undefined') document.getElementById('ai-note')?.remove();
}
