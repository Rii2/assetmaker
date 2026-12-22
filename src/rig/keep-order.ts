// 1 枚の絵を分けた物（RigSource.keepOrder）の重なり順: 分けたレイヤーの順を、スロットの z に写す。
// 素体の既定の z を入れ替えて使うので、動きの中の前後の切り替え（SlotTrack.z = 足し分）はそのまま効く。契約: docs/assetmaker/autosplit-contract.md §4。
import { slotDef, slotZ } from './family.ts';
import type { RigCharacter, RigTemplate } from './types.ts';

/** orderOf = スロット → 元のレイヤーの並び（小さいほど手前）。ひじ・ひざで分けた先は、付け根と同じ番号にして渡す。 */
export function zFromOrder(c: RigCharacter, t: RigTemplate, orderOf: ReadonlyMap<string, number>): Record<string, number> {
  const base = (id: string): number => slotZ({ ...c, z: {} }, t, id);
  const list = [...orderOf].filter(([id]) => c.slots[id]?.variants.length)
    .map(([id, order]) => ({ id, order, z: base(id), custom: slotDef(c, id)?.custom === true }))
    .sort((a, b) => b.order - a.order || a.z - b.z); // 奥 → 手前
  const pool = list.filter((e) => !e.custom).map((e) => e.z).sort((a, b) => a - b);
  for (let i = 1; i < pool.length; i++) if (pool[i] <= pool[i - 1]) pool[i] = pool[i - 1] + 0.01;
  const out: Record<string, number> = {};
  let k = 0;
  for (const e of list) if (!e.custom) out[e.id] = pool[k++];
  // 自由なパーツは、前後のスロットの間に等しく並べる
  for (let i = 0; i < list.length;) {
    if (!list[i].custom) { i++; continue; }
    let j = i;
    while (j < list.length && list[j].custom) j++;
    const lo = i > 0 ? out[list[i - 1].id] : j < list.length ? out[list[j].id] - 10 : 0;
    const hi = j < list.length ? out[list[j].id] : lo + 10;
    for (let n = i; n < j; n++) out[list[n].id] = lo + ((hi - lo) * (n - i + 1)) / (j - i + 1);
    i = j;
  }
  const z: Record<string, number> = { ...c.z };
  for (const e of list) if (out[e.id] !== e.z) z[e.id] = Math.round(out[e.id] * 1000) / 1000; else delete z[e.id];
  return z;
}
