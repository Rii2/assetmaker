// 10 アニメの画面との口（契約 p9 §5.2）。今は仮の画面（「準備中」を出すだけ）。UI-1 が本物に差し替える。

import type { Shell } from '../shell/workspaces.ts';
import type { RigSource } from './types.ts';

export interface RigHost {
  /** #rig-panel（右の欄）。 */
  root: HTMLElement;
  /** #rig-stage（中央）。表示・非表示は枠が受け持つ。 */
  stage: HTMLElement;
  shell: Shell;
  /** 08 にパーツが 1 つでもあるか。 */
  hasParts(): boolean;
  /** 08 のパーツを取り込みの元にして返す（無ければ null）。 */
  getPartsSource(): Promise<RigSource | null>;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
export interface RigPanel {
  setActive(on: boolean): void;
  /** 08 のパーツを取り込む（08 の「10 アニメで動かす」から）。 */
  importFromParts(): Promise<void>;
  isBusy(): boolean;
  /** 通しの試験用（store など）。 */
  readonly debug: unknown;
}

export function createRigPanel(host: RigHost): RigPanel {
  const note = (text: string): HTMLParagraphElement => {
    const p = document.createElement('p');
    p.className = 'rig-soon';
    p.textContent = text;
    return p;
  };
  host.root.replaceChildren(note('アニメは準備中です'));
  host.stage.replaceChildren(note('アニメは準備中です'));
  return {
    setActive() { /* 仮の画面: 何もしない */ },
    async importFromParts() { /* 仮の画面: 何もしない */ },
    isBusy: () => false,
    debug: null,
  };
}
