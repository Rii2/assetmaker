// 選んでいるキー（タイムライン・数値の欄・グラフで共通）。枠（panel.ts）が 1 つ作って、それぞれに渡す。DOM を触らない。
// 仕様 docs/assetmaker/pro-ui-spec.md §1.1。
import type { AnyRef } from './pose-types.ts';
import type { RigKeySelection } from './ui-types.ts';

/** 名前の中の区切りの字は逃がす（'%' を先に）。 */
const esc = (name: string): string => name.replaceAll('%', '%25').replaceAll('|', '%7C');

/**
 * キー 1 つの印。形は pro-contract.md §3 の refId と同じ（骨 = `骨|種類|時刻`・絵 = `@スロット|種類|時刻`・合図 = `!名前|時刻|番号`・時刻は小数 6 桁）。
 * key-ops.ts の refId ができたら、統合の時に 1 つへまとめる。
 */
export function anyRefId(r: AnyRef): string {
  const t = r.t.toFixed(6);
  switch (r.kind) {
    case 'bone': return `${esc(r.bone)}|${r.prop}|${t}`;
    case 'event': return `!${esc(r.name)}|${t}|${r.n}`;
    default: return `@${esc(r.slot)}|${r.kind}|${t}`;
  }
}

export function createKeySelection(): RigKeySelection {
  let refs: AnyRef[] = [];
  let ids: string[] = [];
  const subs = new Set<() => void>();
  return {
    get refs() { return refs.slice(); },
    get ids() { return new Set(ids); },
    set(next) {
      const nextIds = next.map(anyRefId);
      if (nextIds.length === ids.length && nextIds.every((v, i) => v === ids[i])) return;
      refs = next.slice();
      ids = nextIds;
      for (const cb of [...subs]) cb();
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
  };
}
