// 仮の部品。中身（動きを重ねる欄）は MOTION の担当が入れる（docs/assetmaker/pro-ui-spec.md §6.3）。今は何も出さない。
import { h } from './ui-motion-dom.ts';
import type { RigSectionCtx } from './ui-types.ts';

export function mountCompose(_ctx: RigSectionCtx): { el: HTMLElement; open(baseId: string): void; dispose(): void } {
  const el = h('div');
  el.hidden = true;
  return { el, open() {}, dispose() {} };
}
