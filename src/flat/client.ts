// worker（flat-worker.ts）とのやりとり。窓 1 つに 1 本。
import type { FlatReply, FlatRequest } from './flat-worker.ts';

type Body = FlatRequest extends infer T ? (T extends unknown ? Omit<T, 'id'> : never) : never;
type Reply<K> = Extract<FlatReply, { type: K }>;
export interface FlatClient { ask<B extends Body>(body: B): Promise<Reply<B['type']>>; close(): void }

export function createFlatClient(make: () => Worker = () => new Worker(new URL('./flat-worker.ts', import.meta.url), { type: 'module' })): FlatClient {
  const w = make(); let seq = 0; let dead: string | null = null;
  const pending = new Map<number, { ok(r: FlatReply): void; ng(e: Error): void }>();
  const fail = (message: string): void => { dead = message; w.terminate(); for (const p of pending.values()) p.ng(new Error(message)); pending.clear(); };
  w.addEventListener('message', (e: MessageEvent<FlatReply>) => {
    const p = pending.get(e.data.id); if (!p) return;
    pending.delete(e.data.id); if (e.data.type === 'error') p.ng(new Error(e.data.message)); else p.ok(e.data);
  });
  w.addEventListener('error', (e) => { e.preventDefault(); fail('計算が止まりました。絵が大きすぎるときは、小さくしてから試してください'); });
  w.addEventListener('messageerror', () => fail('結果を受け取れませんでした'));
  return {
    ask: (body) => new Promise((ok, ng) => { if (dead !== null) { ng(new Error(dead)); return; } const id = ++seq; pending.set(id, { ok: ok as (r: FlatReply) => void, ng }); w.postMessage({ ...body, id }); }),
    close: () => fail('閉じました'),
  };
}
