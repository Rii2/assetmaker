/** 確かめのダイアログ（はい = true）。Esc・外を閉じる = やめる。 */
export function askDialog(message: string, okText: string, cancelText = 'やめる'): Promise<boolean> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'dialog pj-confirm';
    d.setAttribute('aria-label', '確認');
    d.innerHTML = '<div class="dialog-head"><h2>確認</h2></div><div class="dialog-body"><p></p></div><div class="dialog-foot"><button type="button" class="btn btn-ghost" data-v="no"></button><button type="button" class="btn btn-primary" data-v="yes"></button></div>';
    d.querySelector('p')!.textContent = message;
    const no = d.querySelector<HTMLButtonElement>('[data-v="no"]')!; const yes = d.querySelector<HTMLButtonElement>('[data-v="yes"]')!;
    no.textContent = cancelText; yes.textContent = okText;
    let ok = false;
    no.addEventListener('click', () => d.close());
    yes.addEventListener('click', () => { ok = true; d.close(); });
    d.addEventListener('close', () => { d.remove(); resolve(ok); });
    document.body.append(d);
    d.showModal();
    no.focus();
  });
}
