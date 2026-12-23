// 仮の部品。中身（演じる欄）は LIVE-UI の担当が入れる（docs/assetmaker/pro-ui-spec.md §5）。今は何も出さない（open しても開かない）。
import { h } from './ui-motion-dom.ts';
import type { RigLiveMount } from './ui-types.ts';

export const mountLive: RigLiveMount = () => {
  const el = h('div');
  el.hidden = true;
  return { el, opened: false, open() {}, close() {}, onToggle: () => () => {}, dispose() {} };
};
