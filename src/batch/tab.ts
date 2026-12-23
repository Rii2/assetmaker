// 09 一括の入口。「画像」（panel.ts）と「キャラクター」（rig-panel.ts）を切り替える。
// 中央と右の欄を 2 組に分けて、見ていない方は隠すだけ（一覧と結果は残る）。「キャラクター」は、初めて開いたときに読む。
import { createBatchPanel, segment } from './panel.ts';
import type { BatchHost, BatchPanel } from './panel.ts';
import type { RigBatchPanel, SentCharacter } from './rig-panel.ts';

export type BatchMode = 'image' | 'character';
export interface BatchTab extends BatchPanel {
  /** 「キャラクター」へ切り替えて足す（10 の「09 一括へ送る」から）。 */
  addCharacters(list: readonly SentCharacter[]): Promise<void>;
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
  const image = createBatchPanel({ ...host, root: sides.image, stage: stages.image, onIdle: () => void flush() });
  /** 一括が動いている間に送られたキャラクター（終わったら足す）。 */
  let waiting: SentCharacter[] = [];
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
      chars = m.createRigBatchPanel({ root: sides.character, stage: stages.character, shell: host.shell, toast: host.toast, save: host.save, onIdle: () => void flush() });
      return chars;
    }).catch((e) => { loading = null; console.error(e); host.toast('キャラクターの一括を読み込めませんでした', 'error'); return null; });
    return loading;
  }
  const runningIn = (): BatchMode | null => (image.isRunning() ? 'image' : chars?.isRunning() ? 'character' : null);
  /** 下の帯とバッジは 1 つしか無いので、動いている間は、動いている方しか見せない。 */
  async function setMode(next: BatchMode): Promise<boolean> {
    if (next === mode) return true;
    const blocked = (): boolean => { const r = runningIn(); if (r === null || r === next) return false; host.toast('一括が終わってから切り替えます'); show(); return true; };
    if (blocked()) return false;
    if (next === 'character' && !(await loadChars())) { show(); return false; }
    if (blocked()) return false; // 読み込みを待つ間に始まった
    mode = next;
    show();
    return true;
  }
  /** 待っていた分を足す。画面は切り替えない（終わった一括の結果を見ている所なので）。 */
  async function flush(): Promise<void> {
    if (waiting.length === 0 || runningIn() !== null) return;
    const list = waiting;
    waiting = [];
    const p = await loadChars();
    if (p && !p.isRunning()) p.add(list); else waiting = [...list, ...waiting];
  }
  show();
  return {
    setActive(on) { active = on; show(); },
    isRunning: () => image.isRunning() || (chars?.isRunning() ?? false),
    exportNow: () => (mode === 'character' ? (chars?.exportNow() ?? false) : image.exportNow()),
    async addCharacters(list) {
      if (list.length === 0) return;
      waiting.push(...list);
      if (runningIn() !== null) { host.toast(`今の一括が終わったら、${list.map((s) => s.file.name).join('・')} を足します`); return; }
      await setMode('character');
      await flush();
    },
  };
}
