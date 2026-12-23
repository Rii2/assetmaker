// rig-worker とのやりとり（10 アニメの枠と、09 一括のキャラクターが使う）。
import { RigError } from './types.ts';
import type { RigErrorCode, RigReply } from './types.ts';
import type { RigCall, RigProgressFn, RigRequestBody, RigRequestFn } from './ui-types.ts';

interface Pending { resolve(r: RigReply): void; reject(e: unknown): void; onProgress?: RigProgressFn }
const CANCEL_GRACE_MS = 5000;

/** worker は最初の依頼で作る。落ちたら待っている物を全部 internal で reject して、次の依頼で作り直す。 */
export function createRequester(make: () => Worker = () => new Worker(new URL('./rig-worker.ts', import.meta.url), { type: 'module' })): { request: RigRequestFn; dispose(): void } {
  let worker: Worker | null = null;
  let seq = 0;
  const pending = new Map<number, Pending>();

  const failAll = (message: string, except?: { id: number; code: RigErrorCode }): void => {
    const list = [...pending.entries()];
    pending.clear();
    for (const [id, p] of list) p.reject(new RigError(except && except.id === id ? except.code : 'internal', message));
  };
  const drop = (w: Worker, message: string): void => {
    if (worker === w) worker = null;
    try { w.terminate(); } catch { /* 済み */ }
    failAll(message);
  };
  const ensure = (): Worker => {
    if (worker) return worker;
    const w = make();
    w.addEventListener('message', (ev: MessageEvent<RigReply>) => {
      const m = ev.data;
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.done, m.total, m.label); return; }
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new RigError(m.code, m.message));
      else p.resolve(m);
    });
    w.addEventListener('error', (ev) => { ev.preventDefault?.(); drop(w, 'worker が止まりました'); });
    w.addEventListener('messageerror', () => drop(w, 'worker からの返事を読めませんでした'));
    worker = w;
    return w;
  };

  const request = (<T extends RigReply['type']>(req: RigRequestBody, onProgress?: RigProgressFn): RigCall<Extract<RigReply, { type: T }>> => {
    const id = ++seq;
    const promise = new Promise<Extract<RigReply, { type: T }>>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (r: RigReply) => void, reject, onProgress });
      try {
        // PNG の中身は渡す（コピーしない）。ほかの依頼は、呼ぶ側がまだ使うかもしれないのでコピーのまま。
        ensure().postMessage({ ...req, id }, req.type === 'decode-png' && req.bytes.buffer instanceof ArrayBuffer ? [req.bytes.buffer] : []);
      } catch (e) {
        pending.delete(id);
        reject(new RigError('internal', e instanceof Error ? e.message : String(e)));
      }
    });
    const cancel = (): void => {
      const w = worker;
      if (!w || !pending.has(id)) return;
      try { w.postMessage({ type: 'cancel', id: ++seq, target: id }); } catch { /* 無視 */ }
      // worker が応えないときの逃げ道: 一定の時間のあとも待っていたら worker ごと捨てる（この依頼は cancelled・ほかは internal）
      setTimeout(() => {
        if (!pending.has(id) || worker !== w) return;
        worker = null;
        try { w.terminate(); } catch { /* 済み */ }
        failAll('中止に応えなかったので worker を作り直します', { id, code: 'cancelled' });
      }, CANCEL_GRACE_MS);
    };
    return { promise, cancel };
  }) as RigRequestFn;

  return {
    request,
    dispose() {
      const w = worker;
      worker = null;
      try { w?.terminate(); } catch { /* 済み */ }
      failAll('閉じました');
    },
  };
}
