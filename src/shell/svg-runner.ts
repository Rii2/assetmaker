// 絵を SVG にするための専用の worker（StageApi.vectorizeToSvg の下請け）。
// 編集用のベクター化の worker（main.ts の `worker`）・最適化の worker（vecopt/runner.ts）とは別で、結果も表示も触らない。
// 頼みは 1 つずつ順に走らせる（パーツごとの SVG を何十枚頼まれても worker は 1 つ）。中止は、走っている物なら worker ごと捨てる。
import type { RGBAImage, VectorImage, VectorizeOptions } from '../core/types.ts';
import type { OptimizeOptions } from '../vecopt/types.ts';
import type { JobMessage, OptimizeJob, VectorizeJob } from '../worker.ts';

export interface SvgJobSpec {
  image: RGBAImage;
  opts: VectorizeOptions;
  /** 最適化を掛けるときだけ。 */
  optimize: { opts: OptimizeOptions; gapFiller: boolean } | null;
}

export interface SvgRunner {
  run(spec: SvgJobSpec, signal?: AbortSignal): Promise<VectorImage>;
  dispose(): void;
}

/** worker が空いてから捨てるまでの待ち（毎回作り直さないため、少し持っておく）。 */
const IDLE_MS = 10_000;

interface Task {
  spec: SvgJobSpec;
  signal?: AbortSignal;
  resolve(v: VectorImage): void;
  reject(e: Error): void;
  onAbort?: () => void;
}

const abortError = () => new DOMException('中止しました', 'AbortError');

export function createSvgRunner(makeWorker: () => Worker = () => new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' })): SvgRunner {
  let worker: Worker | null = null;
  let jobId = 0;
  let running: Task | null = null;
  let idleTimer = 0;
  const queue: Task[] = [];

  const drop = () => {
    if (worker) { worker.terminate(); worker = null; }
  };

  function finish(t: Task, err: Error | null, v?: VectorImage) {
    if (running !== t) return;
    running = null;
    if (t.onAbort) t.signal?.removeEventListener('abort', t.onAbort);
    if (err) t.reject(err); else t.resolve(v!);
    pump();
  }

  function pump() {
    if (running) return;
    const t = queue.shift();
    if (!t) {
      clearTimeout(idleTimer);
      if (worker) idleTimer = window.setTimeout(() => { if (!running && queue.length === 0) drop(); }, IDLE_MS);
      return;
    }
    clearTimeout(idleTimer);
    if (t.signal?.aborted) { t.reject(abortError()); pump(); return; }
    running = t;
    const wk = (worker ??= makeWorker());
    const vid = ++jobId;
    const { spec } = t;
    const fail = (e: Error) => { if (worker === wk) drop(); finish(t, e); };
    wk.onerror = (e) => fail(new Error(e.message || 'ワーカーのエラー'));
    wk.onmessage = (e: MessageEvent<JobMessage>) => {
      const m = e.data;
      if (worker !== wk || running !== t) return;
      if (m.type === 'error') { finish(t, new Error(m.message)); return; }
      if (m.type === 'done' && m.id === vid) {
        if (!spec.optimize) { finish(t, null, m.vector); return; }
        const oid = ++jobId;
        wk.onmessage = (e2: MessageEvent<JobMessage>) => {
          const m2 = e2.data;
          if (worker !== wk || running !== t || m2.id !== oid) return;
          if (m2.type === 'optimize-done') finish(t, null, m2.vector);
          else if (m2.type === 'error') finish(t, new Error(m2.message));
        };
        const oj: OptimizeJob = { type: 'optimize', id: oid, vector: m.vector, opts: spec.optimize.opts, gapFiller: spec.optimize.gapFiller };
        wk.postMessage(oj);
      }
    };
    const img = spec.image;
    const data = img.data.slice().buffer as ArrayBuffer; // 呼び出し側の絵は壊さない
    const job: VectorizeJob = { type: 'vectorize', id: vid, data, width: img.width, height: img.height, srcW: img.width, srcH: img.height, opts: spec.opts };
    wk.postMessage(job, [data]);
  }

  return {
    run(spec, signal) {
      return new Promise<VectorImage>((resolve, reject) => {
        if (signal?.aborted) { reject(abortError()); return; }
        const t: Task = { spec, signal, resolve, reject };
        if (signal) {
          t.onAbort = () => {
            const at = queue.indexOf(t);
            if (at >= 0) { queue.splice(at, 1); reject(abortError()); return; }
            if (running === t) { drop(); finish(t, abortError()); }
          };
          signal.addEventListener('abort', t.onAbort, { once: true });
        }
        queue.push(t);
        pump();
      });
    },
    dispose() {
      for (const t of queue.splice(0)) t.reject(abortError());
      const r = running;
      drop();
      if (r) finish(r, abortError());
      clearTimeout(idleTimer);
    },
  };
}
