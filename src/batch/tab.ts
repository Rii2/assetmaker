// 09 一括の入口。「画像」（panel.ts）・「キャラクター」（rig-panel.ts）・「納品の検品」（../delivery/check-panel.ts）を切り替える。
// 中央と右の欄を組に分けて、見ていない方は隠すだけ（一覧と結果は残る）。「キャラクター」と「納品の検品」は、初めて開いたときに読む。
import { createBatchPanel, segment } from './panel.ts';
import type { BatchHost, BatchPanel } from './panel.ts';
import type { RigBatchPanel, SentCharacter } from './rig-panel.ts';

export type BatchMode = 'image' | 'character' | 'delivery';
const MODES: readonly BatchMode[] = ['image', 'character', 'delivery'];
export interface BatchTab extends BatchPanel {
  /** 「キャラクター」へ切り替えて足す（10 の「09 一括へ送る」から）。 */
  addCharacters(list: readonly SentCharacter[]): Promise<void>;
  /** 「納品の検品」へ切り替える（最初の画面から）。 */
  openDelivery(): Promise<void>;
}

export function createBatchTab(host: BatchHost): BatchTab {
  const pane = (parent: HTMLElement, cls: string): HTMLElement => { const d = document.createElement('div'); d.className = cls; parent.append(d); return d; };
  const seg = segment('一括にかける物', [{ v: 'image', t: '画像' }, { v: 'character', t: 'キャラクター' }, { v: 'delivery', t: '納品の検品' }], (v) => void setMode(v as BatchMode));
  const bar = pane(host.root, 'bt-mode');
  bar.append(seg.el);
  const sides = { image: pane(host.root, 'bt-pane'), character: pane(host.root, 'bt-pane'), delivery: pane(host.root, 'bt-pane') };
  const stages = { image: pane(host.stage, 'bt-spane'), character: pane(host.stage, 'bt-spane'), delivery: pane(host.stage, 'bt-spane') };
  let mode: BatchMode = 'image';
  let active = false;
  const image = createBatchPanel({ ...host, root: sides.image, stage: stages.image, onIdle: () => void flush() });
  /** 一括が動いている間に送られたキャラクター（終わったら足す）。 */
  let waiting: SentCharacter[] = [];
  let chars: RigBatchPanel | null = null;
  let loading: Promise<RigBatchPanel | null> | null = null;
  let check: BatchPanel | null = null;

  function show(): void {
    for (const k of MODES) { sides[k].hidden = k !== mode; stages[k].hidden = k !== mode; }
    seg.set(mode);
    image.setActive(active && mode === 'image');
    chars?.setActive(active && mode === 'character');
    check?.setActive(active && mode === 'delivery');
  }
  function loadChars(): Promise<RigBatchPanel | null> {
    if (chars) return Promise.resolve(chars);
    loading ??= import('./rig-panel.ts').then((m) => {
      chars = m.createRigBatchPanel({ root: sides.character, stage: stages.character, shell: host.shell, toast: host.toast, save: host.save, onIdle: () => void flush() });
      return chars;
    }).catch((e) => { loading = null; console.error(e); host.toast('キャラクターの一括を読み込めませんでした', 'error'); return null; });
    return loading;
  }
  async function loadCheck(): Promise<boolean> {
    if (check) return true;
    try {
      const m = await import('../delivery/check-panel.ts');
      check ??= m.createCheckPanel({ root: sides.delivery, stage: stages.delivery, shell: host.shell, toast: host.toast, save: host.save, openAiNote: host.openAiNote, onIdle: () => void flush() });
      return true;
    } catch (e) { console.error(e); host.toast('納品の検品を読み込めませんでした', 'error'); return false; }
  }
  const runningIn = (): BatchMode | null => (image.isRunning() ? 'image' : chars?.isRunning() ? 'character' : check?.isRunning() ? 'delivery' : null);
  /** 下の帯とバッジは 1 つしか無いので、動いている間は、動いている方しか見せない。 */
  async function setMode(next: BatchMode): Promise<boolean> {
    if (next === mode) return true;
    const blocked = (): boolean => { const r = runningIn(); if (r === null || r === next) return false; host.toast('一括が終わってから切り替えます'); show(); return true; };
    if (blocked()) return false;
    if ((next === 'character' && !(await loadChars())) || (next === 'delivery' && !(await loadCheck()))) { show(); return false; }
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
    isRunning: () => runningIn() !== null,
    exportNow: () => (mode === 'character' ? (chars?.exportNow() ?? false) : mode === 'delivery' ? (check?.exportNow() ?? false) : image.exportNow()),
    async openDelivery() { await setMode('delivery'); },
    async addCharacters(list) {
      if (list.length === 0) return;
      waiting.push(...list);
      if (runningIn() !== null) { host.toast(`今の一括が終わったら、${list.map((s) => s.file.name).join('・')} を足します`); return; }
      await setMode('character');
      await flush();
    },
  };
}
