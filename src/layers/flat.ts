// flat-worker.ts の呼び手。返事と、途中でやめる口（worker ごと止める）。
import type { Decoded } from '../decode.ts';
import type { FlatReply } from './flat-worker.ts';

export function readFlat(file: File, onStatus: (text: string) => void): { promise: Promise<Decoded>; stop(): void } {
  const w = new Worker(new URL('./flat-worker.ts', import.meta.url), { type: 'module' });
  let fail: (e: Error) => void;
  const promise = new Promise<Decoded>((ok, no) => {
    fail = no;
    w.onerror = (e) => no(new Error(e.message || 'ワーカーのエラー'));
    w.onmessage = ({ data: m }: MessageEvent<FlatReply>) => { if (m.type === 'status') onStatus(m.text); else if (m.type === 'ok') ok(m.decoded); else no(new Error(m.message)); };
  }).finally(() => w.terminate());
  w.postMessage(file);
  return { promise, stop: () => fail(new Error('中止しました')) };
}
