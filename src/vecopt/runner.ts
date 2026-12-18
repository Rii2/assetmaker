import type { VectorImage } from '../core/types.ts';
import type { JobMessage, OptimizeJob } from '../worker.ts';
import type { OptimizeDiff, OptimizeOptions, OptimizeReport } from './types.ts';

/**
 * 最適化専用の worker の持ち主。ベクター化の worker とは別（ベクター化を待たせず、最適化のために画面も固めない）。
 * 新しい要求が来たとき、まだ走っている物は worker ごと捨てる（古い結果は返さない）。空いていれば worker を使い回す。
 */
export interface OptimizeOutput { vector: VectorImage; report: OptimizeReport; diff: OptimizeDiff | null }

export interface OptimizeRunner {
  /** 走らせる。後から run / cancel が来たら、この約束は Error('cancelled') で拒まれる。 */
  run(vector: VectorImage, opts: OptimizeOptions, gapFiller: boolean): Promise<OptimizeOutput>;
  cancel(): void;
  dispose(): void;
}

export function createOptimizeRunner(): OptimizeRunner {
  let worker: Worker | null = null;
  let busy = false;
  let jobId = 0;
  let reject: ((e: Error) => void) | null = null;

  const cancel = () => {
    if (busy && worker) { worker.terminate(); worker = null; }
    busy = false;
    const r = reject;
    reject = null;
    r?.(new Error('cancelled'));
  };

  return {
    run(vector, opts, gapFiller) {
      cancel();
      const id = ++jobId;
      const wk = (worker ??= new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' }));
      busy = true;
      return new Promise<OptimizeOutput>((res, rej) => {
        reject = rej;
        const settle = () => { busy = false; reject = null; };
        wk.onmessage = (e: MessageEvent<JobMessage>) => {
          const m = e.data;
          if (m.id !== id || worker !== wk) return;
          if (m.type === 'optimize-done') { settle(); res({ vector: m.vector, report: m.report, diff: m.diff }); }
          else if (m.type === 'error') { settle(); rej(new Error(m.message)); }
        };
        wk.onerror = (e) => {
          if (worker === wk) { wk.terminate(); worker = null; }
          settle();
          rej(new Error(e.message || 'ワーカーのエラー'));
        };
        const job: OptimizeJob = { type: 'optimize', id, vector, opts, gapFiller };
        wk.postMessage(job);
      });
    },
    cancel,
    dispose() {
      cancel();
      if (worker) { worker.terminate(); worker = null; }
    },
  };
}
