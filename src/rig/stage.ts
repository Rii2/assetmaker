// 中央のステージ（契約 p9 §6・src/rig/ui-types.ts）。今は仮の物（canvas を 1 枚置くだけ）。STAGE が本物に差し替える。
import type { RigStage, RigStageDeps } from './ui-types.ts';

export function createRigStage(deps: RigStageDeps): RigStage {
  const canvas = document.createElement('canvas');
  deps.root.replaceChildren(canvas);
  return {
    canvas,
    setActive() { /* 仮 */ },
    renderAt() { /* 仮 */ },
    time: () => 0,
    dispose() { canvas.remove(); },
  };
}
