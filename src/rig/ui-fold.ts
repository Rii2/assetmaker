// ③ の畳める欄。欄の題（`?` と数も）を summary に移して、開け閉めを覚える（docs/assetmaker/pro-ui-spec.md §6.1）。
import { CHEV } from './ui-a-kit.ts';
import { h } from './ui-motion-dom.ts';
import { foldsFromText } from './ui-motion-model.ts';
import type { FoldId } from './ui-motion-model.ts';

const KEY = 'assetmaker.rig.folds';
/** 書けない環境でも、この画面を開いている間は効く。 */
let folds: Record<FoldId, boolean> | null = null;
function read(): Record<FoldId, boolean> {
  if (folds) return folds;
  let text: string | null = null;
  try { text = localStorage.getItem(KEY); } catch { /* 使えない環境 */ }
  folds = foldsFromText(text);
  return folds;
}

/** 欄（最初の子が題の行 .label）を畳める形にする。欄そのものは、題の行だけを外して中に残る。 */
export function foldField(id: FoldId, field: HTMLElement): HTMLDetailsElement {
  const el = h('details', 'ra-details rm-fold');
  el.dataset.fold = id;
  const summary = h('summary');
  const head = field.querySelector<HTMLElement>(':scope > .label');
  if (head) { summary.append(...head.childNodes); head.remove(); }
  summary.insertAdjacentHTML('beforeend', CHEV);
  const body = h('div', 'rm-fold-body');
  body.append(field);
  el.append(summary, body);
  el.open = read()[id];
  el.addEventListener('toggle', () => {
    if (read()[id] === el.open) return;
    folds = { ...read(), [id]: el.open };
    try { localStorage.setItem(KEY, JSON.stringify(folds)); } catch { /* 使えない環境 */ }
  });
  return el;
}
