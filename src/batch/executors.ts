// 一括の「実行役」（StepExecutors の本物）。契約 §5（types.ts の StepExecutors）。
// 重い計算は一括専用の worker（batch-worker.ts）へ。AI サーバとの通信（復元・切り抜き）は主の側でやり、
// 中止したときはサーバのジョブも消せるようにする。編集の画面の worker・結果・設定には一切触れない。
// 使い終わったら dispose()（worker を閉じる）。中止（signal）は、走っている worker を捨てて BatchError('cancelled') にする。
import type { RGBAImage, VectorImage } from '../core/types.ts';
import { toSVG } from '../export/vector.ts';
import { rgbOfHex } from '../color/ui-model.ts';
import { matte } from '../cutout/client.ts';
import { MATTE_MAX_PIXELS } from '../cutout/types.ts';
import { toLayerOpError } from '../layers/ai.ts';
import { restore as callRestore } from '../restore/client.ts';
import type { JobStatus, ServerParams } from '../restore/client.ts';
import { MAX_INPUT_PX } from '../restore/types.ts';
import type { Denoise } from '../restore/types.ts';
import { BatchError } from './types.ts';
import type { CutoutStep, LineArtStep, OptimizeStep, ReduceStep, RestoreStep, StepContext, StepExecutors, VectorizeStep } from './types.ts';
import type { BatchWorkerReply, BatchWorkerRequest, RawImage } from './worker-ops.ts';

/** 送る前のノイズ軽減（restore-ui.ts の PREFILTER と同じ値）。 */
const PREFILTER: Partial<Record<Denoise, number>> = { denoise1: 18, denoise2: 24, denoise3: 34 };

type Extra<T extends BatchWorkerRequest> = T extends unknown ? Omit<T, 'id'> : never;

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  onProgress?(fraction: number, text?: string): void;
}

/** worker との頼みごと。1 つの worker を使い回し、中止・壊れたときは捨てて、次の頼みで作り直す。 */
export class WorkerHost {
  private wk: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();

  private readonly make: () => Worker;

  constructor(make: () => Worker) { this.make = make; } // 引数に private を書く形は、Node がそのまま読めない（tools/mcp）

  private kill(err: Error): void {
    if (this.wk) {
      this.wk.onmessage = null;
      this.wk.onerror = null;
      this.wk.onmessageerror = null;
      this.wk.terminate();
      this.wk = null;
    }
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) p.reject(err);
  }

  private worker(): Worker {
    if (this.wk) return this.wk;
    const w = this.make();
    w.onmessage = (e: MessageEvent<BatchWorkerReply>) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.fraction, m.text); return; }
      this.pending.delete(m.id);
      if (m.type === 'done') p.resolve(m.result);
      else p.reject(new BatchError(m.code, m.message));
    };
    w.onerror = (e) => this.kill(new BatchError('internal', e.message || 'ワーカーが止まりました'));
    w.onmessageerror = () => this.kill(new BatchError('internal', 'ワーカーの返事を読めませんでした'));
    this.wk = w;
    return w;
  }

  call<T>(req: Extra<BatchWorkerRequest>, o: { signal: AbortSignal; transfer?: Transferable[]; onProgress?: (fraction: number, text?: string) => void }): Promise<T> {
    if (o.signal.aborted) return Promise.reject(new BatchError('cancelled', '中止しました'));
    return new Promise<T>((resolve, reject) => {
      const id = ++this.seq;
      let on: (() => void) | null = null;
      const cleanup = () => { if (on) o.signal.removeEventListener('abort', on); };
      this.pending.set(id, {
        resolve: (v) => { cleanup(); resolve(v as T); },
        reject: (e) => { cleanup(); reject(e); },
        onProgress: o.onProgress,
      });
      on = () => this.kill(new BatchError('cancelled', '中止しました'));
      o.signal.addEventListener('abort', on, { once: true });
      try {
        this.worker().postMessage({ ...req, id }, o.transfer ?? []);
      } catch (e) {
        this.pending.delete(id);
        cleanup();
        reject(new BatchError('internal', e instanceof Error ? e.message : String(e)));
      }
    });
  }

  dispose(): void {
    this.kill(new BatchError('cancelled', '中止しました'));
  }
}

/** 絵を worker へ渡す形にする。consume = 渡した後はもう使わない（バッファごと渡す）。使い回す絵は複製する。 */
function toRaw(img: RGBAImage, consume: boolean): { raw: RawImage; transfer: Transferable[] } {
  const whole = img.data.byteOffset === 0 && img.data.byteLength === img.data.buffer.byteLength && img.data.buffer instanceof ArrayBuffer;
  if (consume && whole) return { raw: { data: img.data.buffer as ArrayBuffer, width: img.width, height: img.height }, transfer: [img.data.buffer as ArrayBuffer] };
  const copy = img.data.slice().buffer as ArrayBuffer;
  return { raw: { data: copy, width: img.width, height: img.height }, transfer: [copy] };
}
const fromRaw = (r: RawImage): RGBAImage => ({ data: new Uint8ClampedArray(r.data), width: r.width, height: r.height });
const vectorBuffers = (v: VectorImage): Transferable[] => [...new Set(v.shapes.map((s) => s.path.buffer as ArrayBuffer))];

/** AI まわりの失敗（AiError・CutoutError・RangeError・中止）を BatchError にそろえる。 */
function toBatchError(e: unknown, signal: AbortSignal): BatchError {
  if (e instanceof BatchError) return e;
  if (signal.aborted) return new BatchError('cancelled', '中止しました');
  const le = toLayerOpError(e);
  return new BatchError(le.code, le.message);
}

export interface ExecutorOptions {
  /** AI サーバの接続先（127.0.0.1 / localhost だけ）。 */
  aiUrl: string;
  /** 手順の復元の倍率（入れていなければ 1）。絵を開く前に、拡大後の大きさを確かめる。 */
  restoreScale?: number;
  /** PSD の背景。背景を除く・線画を取り出すが手順にあれば透明、無ければ白。 */
  psdBackground?: 'white' | 'transparent';
  /** 試験用: worker の作り方。 */
  makeWorker?: () => Worker;
}

export function createExecutors(o: ExecutorOptions): StepExecutors & { dispose(): void } {
  const host = new WorkerHost(o.makeWorker ?? (() => new Worker(new URL('./batch-worker.ts', import.meta.url), { type: 'module' })));
  const baseUrl = o.aiUrl.replace(/\/+$/, '');

  const run = async <T>(ctx: { signal: AbortSignal; onProgress?: StepContext['onProgress'] } , req: Extra<BatchWorkerRequest>, transfer: Transferable[], map?: (f: number) => number): Promise<T> =>
    host.call<T>(req, { signal: ctx.signal, transfer, onProgress: ctx.onProgress ? (f, t) => ctx.onProgress!(map ? map(f) : f, t) : undefined });

  return {
    async decode(bytes, name, signal) {
      const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer;
      const buf = whole ? (bytes.buffer as ArrayBuffer) : (bytes.buffer as ArrayBuffer).slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return fromRaw(await host.call<RawImage>({ op: 'decode', bytes: buf, name, scale: o.restoreScale ?? 1 }, { signal, transfer: [buf] }));
    },

    async restore(img, step: RestoreStep, ctx) {
      const { signal } = ctx;
      if (step.mode === 'pixel') {
        const t = toRaw(img, true);
        return fromRaw(await run<RawImage>(ctx, { op: 'restore-pixel', image: t.raw, scale: step.scale }, t.transfer));
      }
      if (img.width * img.height > MAX_INPUT_PX) throw new BatchError('too_large', `復元の入力が大きすぎます（${(MAX_INPUT_PX / 1e6).toFixed(0)}M 画素まで）`);
      const sigma = step.mode !== 'illustration' ? (PREFILTER[step.denoise] ?? 0) : 0;
      ctx.onProgress(0, '準備');
      const t = toRaw(img, true);
      const prep = await run<{ png: Blob }>(ctx, { op: 'restore-prepare', image: t.raw, scale: step.scale, sigma }, t.transfer);
      const params: ServerParams = {
        mode: step.mode, scale: step.scale, denoise: step.mode === 'illustration' ? step.denoise : 'none',
        device: step.device, tile: 0, model: null,
      };
      let logged = false;
      let out: Blob;
      try {
        const r = await callRestore(prep.png, params, {
          baseUrl, signal,
          onProgress: (j: JobStatus) => {
            if (!logged && j.device) {
              logged = true;
              ctx.log(j.device === 'gpu' ? 'GPU で処理します' : step.device === 'auto' ? 'GPU が使えないので CPU で処理します' : 'CPU で処理します');
            }
            ctx.onProgress(0.05 + 0.85 * (j.state === 'queued' ? 0 : j.progress), j.state === 'queued' ? '順番待ち' : 'AI 処理中');
          },
        });
        out = r.png;
      } catch (e) {
        throw toBatchError(e, signal);
      }
      ctx.onProgress(0.92, '仕上げ');
      return fromRaw(await run<RawImage>(ctx, { op: 'restore-finish', png: out, finish: step.finish }, []));
    },

    async cutout(img, step: CutoutStep, ctx) {
      const { signal } = ctx;
      if (step.method === 'border') {
        const t = toRaw(img, true);
        return fromRaw(await run<RawImage>(ctx, { op: 'cutout-border', image: t.raw, tolerance: step.tolerance, contiguous: step.contiguous, refine: step.refine }, t.transfer));
      }
      if (img.width * img.height > MATTE_MAX_PIXELS) throw new BatchError('too_large', `背景を除くには大きすぎます（${MATTE_MAX_PIXELS / 10_000} 万画素まで）`);
      const t = toRaw(img, true);
      const enc = await run<{ png: Blob }>(ctx, { op: 'cutout-ai-encode', image: t.raw }, t.transfer);
      let mask: Blob;
      try {
        ctx.onProgress(0.1, 'AI 処理中');
        mask = (await matte(enc.png, { baseUrl, signal, onProgress: (text) => ctx.onProgress(0.5, text) })).mask;
      } catch (e) {
        throw toBatchError(e, signal);
      }
      return fromRaw(await run<RawImage>(ctx, { op: 'cutout-ai-apply', mask, refine: step.refine }, []));
    },

    async lineart(img, step: LineArtStep, ctx) {
      const t = toRaw(img, true);
      const r = await run<{ image: RawImage; note: string }>(ctx, { op: 'lineart', image: t.raw, options: step.options }, t.transfer);
      if (r.note) ctx.log(r.note);
      return fromRaw(r.image);
    },

    async reduce(img, step: ReduceStep, ctx) {
      const fixed = step.palette ? step.palette.map(rgbOfHex).filter((c): c is NonNullable<typeof c> => c !== null) : [];
      const t = toRaw(img, true);
      return fromRaw(await run<RawImage>(ctx, {
        op: 'reduce', image: t.raw,
        options: { colors: step.colors, quantizer: step.quantizer, protect: step.protect, keepEdges: step.keepEdges, ...(fixed.length >= 2 ? { fixedPalette: fixed } : {}) },
      }, t.transfer));
    },

    async vectorize(img, step: VectorizeStep, ctx) {
      const t = toRaw(img, false); // この後 PSD にも使うので複製を渡す
      return run<VectorImage>(ctx, { op: 'vectorize', image: t.raw, opts: step.options }, t.transfer);
    },

    async optimize(v, step: OptimizeStep, ctx) {
      return run<VectorImage>(ctx, { op: 'optimize', vector: v, opts: step.options }, vectorBuffers(v));
    },

    async encodePng(img, signal) {
      const t = toRaw(img, false);
      return new Uint8Array(await host.call<ArrayBuffer>({ op: 'encode-png', image: t.raw }, { signal, transfer: t.transfer }));
    },

    toSvg(v, precision) {
      return new TextEncoder().encode(toSVG(v, { gapFiller: false, ...(precision !== undefined ? { precision } : {}) }));
    },

    async toPsd(img, step: VectorizeStep, ctx) {
      const t = toRaw(img, false);
      return new Uint8Array(await run<ArrayBuffer>(ctx, { op: 'psd', image: t.raw, opts: step.options, background: o.psdBackground ?? 'white' }, t.transfer));
    },

    dispose() { host.dispose(); },
  };
}
