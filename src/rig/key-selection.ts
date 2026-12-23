// 選んでいるキー（タイムライン・数値の欄・グラフで共通）。枠（panel.ts）が 1 つ作って、それぞれに渡す。DOM を触らない。
// 仕様 docs/assetmaker/pro-ui-spec.md §1.1。
import { refId } from './key-ops.ts';
import type { AnyRef } from './pose-types.ts';
import type { RigKeySelection } from './ui-types.ts';

/** キー 1 つの印（形は pro-contract.md §3 の refId）。画面の選びも、キーの操作（key-ops.ts）と同じ 1 つの式を使う。 */
export { refId as anyRefId };

export function createKeySelection(): RigKeySelection {
  let refs: AnyRef[] = [];
  let ids: string[] = [];
  const subs = new Set<() => void>();
  return {
    get refs() { return refs.slice(); },
    get ids() { return new Set(ids); },
    set(next) {
      const nextIds = next.map(refId);
      if (nextIds.length === ids.length && nextIds.every((v, i) => v === ids[i])) return;
      refs = next.slice();
      ids = nextIds;
      for (const cb of [...subs]) cb();
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
  };
}
