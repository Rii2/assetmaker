// 「AI を使った記録」の窓。今の作品で使った AI を並べ、申告用の 1 枚（HTML）か文にする。入れる物・書き足す物は本人が決める。
import './delivery.css';
import { currentNote, noteAi, rememberAuthor, savedNote, setNote, sheetHtml, sheetOf, sheetText } from './ai-log.ts';
import type { AiUse } from './ai-log.ts';

export interface AiDialogHost { work: string; save(blob: Blob, name: string): void; toast(m: string, kind?: 'info' | 'error', ms?: number): void }
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const same = (a: AiUse, b: AiUse): boolean => a.step === b.step && a.tool === b.tool && a.model === b.model && a.scope === b.scope && !a.live === !b.live;

export function openAiDialog(host: AiDialogHost): void {
  const d = document.createElement('dialog');
  d.className = 'dialog dv-ai';
  d.setAttribute('aria-labelledby', 'dv-ai-t');
  d.innerHTML = `<div class="dialog-head"><h2 id="dv-ai-t">AI を使った記録</h2></div>
  <div class="dialog-body">
    <p class="dv-hint">この作品で、アセットメーカーの中の AI を使った工程です。納品先へ渡す 1 枚にできます。</p>
    <ul class="dv-uses" data-v="uses"></ul>
    <form class="dv-add" data-v="add"><b>ほかで使った AI を書き足す</b><div class="dv-line"><input type="text" data-v="step" maxlength="60" placeholder="工程（例: 背景のラフ）" aria-label="工程" /><input type="text" data-v="tool" maxlength="80" placeholder="使った AI の名前" aria-label="使った AI の名前" /><button type="submit" class="btn btn-secondary btn-sm">足す</button></div></form>
    <div class="dv-meta"><label>作品 <input type="text" data-v="work" maxlength="80" /></label><label>作った人 <input type="text" data-v="author" maxlength="60" /></label><label>納品先 <input type="text" data-v="client" maxlength="60" /></label></div>
    <label class="dv-memo">書き添える文<textarea data-v="memo" maxlength="2000" placeholder="例: 線と塗りは手で描き、AI は拡大と背景を消す所だけに使いました"></textarea></label>
    <p class="dv-hint">一括の画面で使った AI は、ここには入りません（一括の「記録」にあります）。</p>
  </div>
  <div class="dialog-foot"><button type="button" class="btn btn-ghost" data-v="close">閉じる</button><button type="button" class="btn btn-secondary" data-v="copy">文をコピー</button><button type="button" class="btn btn-primary" data-v="save">1 枚を保存</button></div>`;
  const q = <T extends HTMLElement = HTMLElement>(k: string): T => d.querySelector<T>(`[data-v="${k}"]`)!;
  const val = (k: string): string => q<HTMLInputElement>(k).value;
  const first = currentNote();
  q<HTMLInputElement>('work').value = host.work; q<HTMLInputElement>('author').value = first.author; q<HTMLInputElement>('client').value = first.client; q<HTMLTextAreaElement>('memo').value = first.memo;

  function paint(): void {
    const { uses } = currentNote();
    q('uses').innerHTML = uses.length ? uses.map((u, i) => `<li><label><input type="checkbox" data-i="${i}" ${u.on ? 'checked' : ''} /><span><b>${esc(u.step)}</b><small>${esc([u.tool, u.model && u.model !== u.tool ? u.model : '', u.where, u.count > 1 ? `${u.count} 回` : ''].filter(Boolean).join('・'))}</small></span></label>${u.scope === 'hand' ? `<button type="button" class="bt-x" data-del="${i}" aria-label="${esc(u.step)} を消す" title="消す">×</button>` : ''}</li>`).join('') : '<li class="dv-hint">まだありません</li>';
  }
  /** 欄の中身を作品に覚える。 */
  function keep(): void { rememberAuthor(val('author')); setNote({ ...savedNote(), author: val('author'), client: val('client'), memo: val('memo') }); }
  q('uses').addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement; const u = currentNote().uses[Number(box.dataset.i)]; if (!u) return;
    const n = savedNote(); const known = n.uses.some((x) => same(x, u));
    setNote({ ...n, uses: known ? n.uses.map((x) => (same(x, u) ? { ...x, on: box.checked } : x)) : [...n.uses, { ...u, on: box.checked }] });
  });
  q('uses').addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-del]'); const u = b && currentNote().uses[Number(b.dataset.del)]; if (u) { const n = savedNote(); setNote({ ...n, uses: n.uses.filter((x) => !same(x, u)) }); paint(); } });
  q('add').addEventListener('submit', (e) => {
    e.preventDefault(); const step = val('step').trim(); if (!step) { q('step').focus(); return; }
    noteAi({ step, tool: val('tool').trim(), model: '', where: '', scope: 'hand', once: true });
    q<HTMLInputElement>('step').value = ''; q<HTMLInputElement>('tool').value = ''; paint();
  });
  for (const k of ['author', 'client', 'memo']) q(k).addEventListener('change', keep);
  const sheet = (): ReturnType<typeof sheetOf> => { keep(); return sheetOf({ ...currentNote(), author: val('author') }, val('work').trim()); };
  q('save').addEventListener('click', () => { host.save(new Blob([sheetHtml(sheet())], { type: 'text/html;charset=utf-8' }), `${(val('work').trim() || 'work').replace(/[\\/:*?"<>|]/g, '_')}-AI.html`); host.toast('保存しました。開いて印刷すると、PDF にもできます'); });
  q('copy').addEventListener('click', () => { navigator.clipboard.writeText(sheetText(sheet())).then(() => host.toast('コピーしました'), () => host.toast('コピーできませんでした', 'error')); });
  q('close').addEventListener('click', () => d.close());
  d.addEventListener('close', () => { keep(); d.remove(); });
  paint();
  document.body.append(d);
  d.showModal();
}
