// ③ 動きと着せ替え（契約 p9 §6・src/rig/ui-types.ts）。今は仮の物。SECT-B が本物に差し替える。
import type { RigSection, RigSectionCtx } from './ui-types.ts';

export function mountMotion(ctx: RigSectionCtx): RigSection {
  const p = document.createElement('p');
  p.className = 'rig-soon';
  p.textContent = '準備中です';
  ctx.root.replaceChildren(p);
  return { dispose() { p.remove(); } };
}
