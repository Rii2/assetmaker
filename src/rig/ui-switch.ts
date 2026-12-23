// `?` の付いたスイッチ（switchEl の helpText）の直し。
// label を押すと、その中の最初の「札を付けられる物」が押される。`?` はボタンなので、字やつまみを押しても説明が開くだけで、切り替わらなかった。行き先をスイッチに決める。
import { nextId } from './ui-motion-dom.ts';

/** root の中の全部のスイッチの label を、その input に結ぶ。 */
export function aimSwitches(root: HTMLElement): void {
  for (const l of root.querySelectorAll<HTMLLabelElement>('label.switch')) {
    const i = l.querySelector('input');
    if (!i) continue;
    i.id ||= nextId('rg-s');
    l.htmlFor = i.id;
  }
}
