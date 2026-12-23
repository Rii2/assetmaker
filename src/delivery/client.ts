// 検品の worker とのやりとり。最初の依頼で作り、落ちたら作り直す。止めるときは worker ごと捨てる。
import type { Facts } from './facts.ts';
import type { DeliveryReply, DeliveryRequest } from './delivery-worker.ts';
import type { Finding } from './judge.ts';
import type { DeliveryRule } from './rule.ts';

export interface DeliveryClient {
  inspect(name: string, bytes: Uint8Array): Promise<{ facts: Facts; thumb: Blob | null }>;
  fix(name: string, bytes: Uint8Array, rule: DeliveryRule): Promise<{ png: Uint8Array; left: Finding[] }>;
  /** 走っている分を止める（待っている依頼は Error になる）。 */
  stop(): void;
}
export function createDeliveryClient(): DeliveryClient {
  let worker: Worker | null = null; let seq = 0;
  const waiting = new Map<number, { res(r: DeliveryReply & { ok: true }): void; rej(e: Error): void }>();
  const drop = (why: string): void => { worker?.terminate(); worker = null; const list = [...waiting.values()]; waiting.clear(); for (const p of list) p.rej(new Error(why)); };
  function ensure(): Worker {
    if (worker) return worker;
    const w = new Worker(new URL('./delivery-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<DeliveryReply>) => { const p = waiting.get(e.data.id); if (!p) return; waiting.delete(e.data.id); if (e.data.ok) p.res(e.data); else p.rej(new Error(e.data.message)); };
    w.onerror = () => { if (worker === w) drop('メモリが足りないか、処理が止まりました'); };
    return (worker = w);
  }
  const own = (b: Uint8Array): ArrayBuffer => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer as ArrayBuffer : b.slice().buffer as ArrayBuffer);
  const call = (m: DeliveryRequest): Promise<DeliveryReply & { ok: true }> => new Promise((res, rej) => { waiting.set(m.id, { res, rej }); try { ensure().postMessage(m, [m.bytes]); } catch (e) { waiting.delete(m.id); rej(e as Error); } });
  return {
    async inspect(name, bytes) { const r = await call({ id: ++seq, op: 'inspect', name, bytes: own(bytes) }); if (r.op !== 'inspect') throw new Error('internal'); return { facts: r.facts, thumb: r.thumb }; },
    async fix(name, bytes, rule) { const r = await call({ id: ++seq, op: 'fix', name, bytes: own(bytes), rule }); if (r.op !== 'fix') throw new Error('internal'); return { png: new Uint8Array(r.png), left: r.left }; },
    stop: () => drop('中止しました'),
  };
}
