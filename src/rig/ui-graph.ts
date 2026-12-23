// 仮の部品。中身（グラフ）は CURVE の担当が入れる（docs/assetmaker/pro-ui-spec.md §4.2）。今は何も出さない。
import type { RigGraphFactory } from './ui-types.ts';

export const mountGraph: RigGraphFactory = () => ({ setActive() {}, dispose() {} });
