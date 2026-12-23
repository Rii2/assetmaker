// 絵の名前を変えた後の 1 行「この名前を使っている動きが N 本あります」と「動きも直す」。
// 自分の動きは全部のキャラクターで共用なので、勝手には直さない。押した時に、今のキャラクターと動きで数え直す。別の事をしたら消える。
import { renameRefs } from './rename-refs.ts';
import type { RigAnimation, RigCharacter } from './types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { h } from './ui-motion-dom.ts';
import { RENAME_FIX_LABEL, renameNoteText } from './ui-motion-model.ts';

export interface RenameNote {
  readonly el: HTMLElement;
  /** 名前を変えた直後に、変える前のキャラクターを渡す。 */
  show(before: RigCharacter): void;
  clear(): void;
  dispose(): void;
}

export function mountRenameNote(ctx: RigSectionCtx): RenameNote {
  const { store } = ctx;
  const el = h('div', 'rm-rename-note');
  el.setAttribute('role', 'status');
  el.hidden = true;
  const text = h('span');
  const fix = h('button', 'btn btn-ghost btn-sm re-mini', RENAME_FIX_LABEL);
  fix.type = 'button';
  el.append(text, fix);

  let pair: { before: RigCharacter; after: RigCharacter } | null = null;
  const stale = (): RigAnimation[] => (pair && store.character === pair.after ? renameRefs(pair.before, pair.after, store.settled.motions) : []);
  const paint = (): void => {
    const n = stale().length;
    if (n === 0) pair = null;
    el.hidden = n === 0;
    if (n > 0) text.textContent = renameNoteText(n);
  };
  const clear = (): void => { pair = null; el.hidden = true; };
  fix.addEventListener('click', () => {
    const list = stale();
    clear();
    const n = store.commitMotions(list, '動きの中の名前を直す');
    if (n > 0) ctx.toast(`${n} 本の動きの中の名前を直しました`);
  });
  const off = store.subscribe((what) => {
    if (!pair) return;
    if (what === 'character' ? store.character !== pair.after : what === 'view' && store.view.step !== 3) clear();
    else if (what === 'motions') paint();
  });
  return {
    el, clear,
    show(before) {
      const after = store.character;
      pair = after && after !== before ? { before, after } : null;
      paint();
      // 絵の一覧は、その場でスクロールする箱。下に隠れていたら見せる（呼ぶ側が描き直した後で）
      requestAnimationFrame(() => { if (!el.hidden) el.scrollIntoView({ block: 'nearest' }); });
    },
    dispose: off,
  };
}
