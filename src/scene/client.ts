// worker（scene-worker.ts）とのやりとり。最初の依頼で作り、落ちたら作り直す。
import type { SceneReply, SceneRequest } from './protocol.ts';
import { SceneError } from './types.ts';

type Omit2<T> = T extends unknown ? Omit<T, 'id'> : never;
export type SceneBody = Omit2<Exclude<SceneRequest, { type: 'cancel' }>>;
export type SceneResult = Exclude<SceneReply, { type: 'progress' | 'error' }>;
interface Pending { resolve(r: SceneResult): void; reject(e: unknown): void; onProgress?: (done: number, total: number, label: string) => void }
export interface SceneClient { request(body: SceneBody, o?: { signal?: AbortSignal; onProgress?: Pending['onProgress']; transfer?: Transferable[] }): Promise<SceneResult>; dispose(): void }

const GRACE_MS = 6000;

export function createSceneClient(make: () => Worker = () => new Worker(new URL('./scene-worker.ts', import.meta.url), { type: 'module' })): SceneClient {
  let worker: Worker | null = null;
  let seq = 0;
  const pending = new Map<number, Pending>();
  const drop = (w: Worker, message: string, cancelled = -1): void => {
    if (worker !== w) return;
    worker = null;
    w.terminate();
    const list = [...pending]; pending.clear();
    for (const [id, p] of list) p.reject(id === cancelled ? new SceneError('cancelled', '中止しました') : new SceneError('internal', message));
  };
  const ensure = (): Worker => {
    if (worker) return worker;
    const w = make();
    w.addEventListener('message', (e: MessageEvent<SceneReply>) => {
      const m = e.data; const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.done, m.total, m.label); return; }
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new SceneError(m.code, m.message)); else p.resolve(m);
    });
    w.addEventListener('error', (e) => { e.preventDefault(); drop(w, '処理が止まりました。大きさを下げるか、カットごとに試してください'); });
    w.addEventListener('messageerror', () => drop(w, '結果を受け取れませんでした'));
    worker = w;
    return w;
  };
  return {
    request(body, o = {}) {
      return new Promise((resolve, reject) => {
        if (o.signal?.aborted) { reject(new SceneError('cancelled', '中止しました')); return; }
        const id = ++seq;
        const off = (): void => o.signal?.removeEventListener('abort', abort);
        const abort = (): void => {
          const w = worker;
          if (!w || !pending.has(id)) return;
          w.postMessage({ id: ++seq, type: 'cancel', target: id } satisfies SceneRequest);
          setTimeout(() => { if (pending.has(id)) drop(w, '中止に応えなかったので作り直しました', id); }, GRACE_MS);
        };
        pending.set(id, { resolve: (r) => { off(); resolve(r); }, reject: (e) => { off(); reject(e); }, onProgress: o.onProgress });
        o.signal?.addEventListener('abort', abort, { once: true });
        try { ensure().postMessage({ ...body, id }, o.transfer ?? []); } catch (e) { pending.delete(id); off(); reject(new SceneError('internal', e instanceof Error ? e.message : String(e))); }
      });
    },
    dispose() { if (worker) drop(worker, '閉じました'); },
  };
}
