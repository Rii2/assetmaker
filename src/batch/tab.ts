// 09 一括の入口。「画像」（panel.ts）と「キャラクター」（rig-panel.ts）を切り替える。
// 中央と右の欄を 2 組に分けて、見ていない方は隠すだけ（一覧と結果は残る）。「キャラクター」は、初めて開いたときに読む。
import { createBatchPanel, segment } from './panel.ts';
import type { BatchHost, BatchPanel } from './panel.ts';
import type { RigBatchPanel } from './rig-panel.ts';

export type BatchMode = 'image' | 'character';
export interface BatchTab extends BatchPanel {
  /** 「キャラクター」へ切り替えて足す（10 の「09 一括へ送る」から）。 */
  addCharacters(files: readonly File[]): Promise<void>;
}

export function createBatchTab(host: BatchHost): BatchTab {
  const pane = (parent: HTMLElement, cls: string): HTMLElement => { const d = document.createElement('div'); d.className = cls; parent.append(d); return d; };
  const seg = segment('一括にかける物', [{ v: 'image', t: '画像' }, { v: 'character', t: 'キャラクター' }], (v) => void setMode(v as BatchMode));
  const bar = pane(host.root, 'bt-mode');
  bar.append(seg.el);
  const sides = { image: pane(host.root, 'bt-pane'), character: pane(host.root, 'bt-pane') };
  const stages = { image: pane(host.stage, 'bt-spane'), character: pane(host.stage, 'bt-spane') };
  let mode: BatchMode = 'image';
  let active = false;
  const image = createBatchPanel({ ...host, root: sides.image, stage: stages.image });
  let chars: RigBatchPanel | null = null;
  let loading: Promise<RigBatchPanel | null> | null = null;

  function show(): void {
    for (const k of ['image', 'character'] as const) { sides[k].hidden = k !== mode; stages[k].hidden = k !== mode; }
    seg.set(mode);
    image.setActive(active && mode === 'image');
    chars?.setActive(active && mode === 'character');
  }
  function loadChars(): Promise<RigBatchPanel | null> {
    if (chars) return Promise.resolve(chars);
    loading ??= import('./rig-panel.ts').then((m) => {
      chars = m.createRigBatchPanel({ root: sides.character, stage: stages.character, shell: host.shell, toast: host.toast, save: host.save });
      return chars;
    }).catch((e) => { loading = null; console.error(e); host.toast('キャラクターの一括を読み込めませんでした', 'error'); return null; });
    return loading;
  }
  /** 下の帯とバッジは 1 つしか無いので、動いている間は切り替えない。 */
  async function setMode(next: BatchMode): Promise<boolean> {
    if (next === mode) return true;
    if (image.isRunning() || chars?.isRunning()) { host.toast('一括が終わってから切り替えます'); show(); return false; }
    if (next === 'character' && !(await loadChars())) { show(); return false; }
    mode = next;
    show();
    return true;
  }
  show();
  return {
    setActive(on) { active = on; show(); },
    isRunning: () => image.isRunning() || (chars?.isRunning() ?? false),
    async addCharacters(files) { if (files.length > 0 && (await setMode('character'))) chars?.add(files); },
  };
}
