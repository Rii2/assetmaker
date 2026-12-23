// 仮の部品。中身（選んだ骨とキーの数値の欄）は CURVE の担当が入れる（docs/assetmaker/pro-ui-spec.md §4.1）。今は何も出さない。
import { h } from './ui-motion-dom.ts';
import type { RigInspectorMount } from './ui-types.ts';

export const mountInspector: RigInspectorMount = () => {
  const el = h('div');
  el.hidden = true;
  return { el, dispose() {} };
};
