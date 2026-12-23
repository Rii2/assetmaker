// 口の重い計算をどこでするか。長い声は働き手（mouth-worker.ts）へ出して画面を止めない。短い声は今の場所で（行き来の方が高くつく）。
// 働き手は 1 つを使い回す。依頼は 1 つずつ渡すので、中止で働き手を終えても、ほかの依頼は次の働き手で続きから作れる。
// Worker が無い・起こせない・途中で落ちた時は、同じ計算を今の場所でする（呼ぶ側には失敗を見せない）。
import { compute, type MouthJob, type MouthReply, type MouthRequest, type MouthResult } from './mouth-worker.ts';

/** この秒数以上の声だけ働き手へ出す。 */
const REMOTE_SECONDS = 2;
/** 使わないまま過ぎたら働き手を終える。 */
const IDLE_MS = 30_000;

export interface MouthSession {
  /** 投げるのは中止（signal.reason）と、今の場所で計算しても作れない時だけ。 */
  run<J extends MouthJob>(job: J): Promise<MouthResult<J>>;
  /** この声の計算は終わり。 */
  close(): void;
}
export interface MouthRunner { open(pcm: Float32Array, rate: number, signal?: AbortSignal): MouthSession }

interface Voice { id: number; pcm: Float32Array; rate: number; local: boolean; signal?: AbortSignal }
interface Task { id: number; voice: Voice; job: MouthJob; done(result: unknown): void; fail(reason: unknown): void }

export function createMouthRunner(o: { make?: () => Worker; idleMs?: number } = {}): MouthRunner {
  const make = o.make ?? (() => new Worker(new URL('./mouth-worker.ts', import.meta.url), { type: 'module' }));
  const idleMs = o.idleMs ?? IDLE_MS;
  let worker: Worker | null = null;
  let current: Task | null = null;
  const queue: Task[] = [];
  /** 今の働き手に届いている声。 */
  const sent = new Set<number>();
  let open = 0;
  let seq = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;

  const kill = (): void => {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    sent.clear();
  };
  const rest = (): void => {
    clearTimeout(idle);
    if (worker && !open && !current && !queue.length) idle = setTimeout(kill, idleMs);
  };
  /** 今の場所で作る。 */
  const here = (t: Task): void => {
    try { t.done(compute(t.job, t.voice.pcm, t.voice.rate)); } catch (e) { t.fail(e); }
  };
  /** 働き手が使えなかった: 頼んでいた物は今の場所で作り、その声の残りも出さない。 */
  const broke = (): void => {
    const t = current;
    current = null;
    kill();
    if (t) { t.voice.local = true; here(t); }
    pump();
  };
  const ensure = (): Worker => {
    if (worker) return worker;
    const w = make();
    w.addEventListener('message', (e: MessageEvent<MouthReply>) => {
      const m = e.data; const t = current;
      if (worker !== w || !t || m.id !== t.id) return;
      if ('error' in m) { broke(); return; }
      current = null;
      t.done(m.result);
      pump();
    });
    w.addEventListener('error', (e) => { e.preventDefault(); if (worker === w) broke(); });
    w.addEventListener('messageerror', () => { if (worker === w) broke(); });
    worker = w;
    return w;
  };
  const pump = (): void => {
    if (current) return;
    const t = queue.shift();
    if (!t) { rest(); return; }
    if (t.voice.signal?.aborted) { t.fail(t.voice.signal.reason); pump(); return; } // 一緒に中止された物のために、働き手を起こし直さない
    if (t.voice.local) { here(t); pump(); return; }
    current = t;
    clearTimeout(idle);
    try {
      const w = ensure();
      const m: MouthRequest = { type: 'run', id: t.id, voice: t.voice.id, rate: t.voice.rate, job: t.job };
      if (sent.has(t.voice.id)) w.postMessage(m);
      else {
        const pcm = t.voice.pcm.slice(); // 写しを渡す（呼ぶ側の配列は手放させない）
        w.postMessage({ ...m, pcm }, [pcm.buffer]);
        sent.add(t.voice.id);
      }
    } catch {
      broke();
    }
  };

  return {
    open(pcm, rate, signal) {
      const seconds = rate > 0 && Number.isFinite(rate) ? pcm.length / rate : 0;
      if (!(seconds >= REMOTE_SECONDS)) {
        return { run: async (job) => compute(job, pcm, rate), close: () => {} };
      }
      const voice: Voice = { id: ++seq, pcm, rate, local: false, signal };
      let closed = false;
      open++;
      clearTimeout(idle);
      return {
        run<J extends MouthJob>(job: J) {
          return new Promise<MouthResult<J>>((resolve, reject) => {
            if (signal?.aborted) { reject(signal.reason); return; }
            const off = (): void => signal?.removeEventListener('abort', stop);
            const t: Task = {
              id: ++seq, voice, job,
              done: (r) => { off(); resolve(r as MouthResult<J>); },
              fail: (e) => { off(); reject(e); },
            };
            const stop = (): void => {
              const i = queue.indexOf(t);
              if (i >= 0) queue.splice(i, 1);
              else if (current === t) { current = null; kill(); } // 計算の途中は知らせが届かないので、働き手ごと終える
              else return;
              t.fail(signal!.reason);
              pump();
            };
            signal?.addEventListener('abort', stop, { once: true });
            queue.push(t);
            pump();
          });
        },
        close() {
          if (closed) return;
          closed = true;
          open--;
          if (signal?.aborted && !current && !queue.length) kill();
          else if (sent.delete(voice.id)) worker?.postMessage({ type: 'drop', voice: voice.id } satisfies MouthRequest);
          rest();
        },
      };
    },
  };
}
