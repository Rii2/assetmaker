// Node のスレッドを、画面の worker と同じ形で使えるようにする（一括の実行役と、アニメの口が、そのまま動く）。
import { Worker as Thread } from 'node:worker_threads';

type Listener = (e: { data?: unknown; message?: string; preventDefault?(): void }) => void;
export function threadWorker(file: string): Worker {
  const t = new Thread(new URL(file, import.meta.url), { stdout: true, stderr: false });
  t.stdout.resume(); // 標準出力は Claude との通信に使うので、スレッドの文は混ぜない
  const on: Record<string, Set<Listener>> = { message: new Set(), error: new Set(), messageerror: new Set() };
  const self = {
    onmessage: null as Listener | null, onerror: null as Listener | null, onmessageerror: null as Listener | null,
    postMessage(m: unknown, transfer: Transferable[] = []) { t.postMessage(m, transfer as unknown as Parameters<Thread['postMessage']>[1]); },
    terminate() { void t.terminate(); },
    addEventListener(type: string, f: Listener) { on[type]?.add(f); },
    removeEventListener(type: string, f: Listener) { on[type]?.delete(f); },
  };
  const tell = (type: 'message' | 'error' | 'messageerror', e: Parameters<Listener>[0]): void => { self[`on${type}`]?.(e); for (const f of on[type]) f(e); };
  t.on('message', (data) => tell('message', { data }));
  t.on('error', (e) => tell('error', { message: e instanceof Error ? e.message : String(e), preventDefault() {} }));
  t.on('messageerror', () => tell('messageerror', {}));
  return self as unknown as Worker;
}
export const batchThread = (): Worker => threadWorker('./batch-thread.ts');
export const rigThread = (): Worker => threadWorker('./rig-thread.ts');
