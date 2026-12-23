// 一括の実行（DOM に依らない）。実際の処理は StepExecutors、保存先は BatchSink として外から渡る。契約 §5.3。
import type { RGBAImage } from '../core/types.ts';
import { BatchError } from './types.ts';
import type {
  BatchEvent, BatchItem, BatchSink, BatchStep, BatchSummary, ItemState, LogLine, OptimizeStep, RasterStepKind, RunOptions, StepContext, StepExecutors,
  StepKind, VectorizeStep, Workflow,
} from './types.ts';
import { formatDuration, outputPath } from './files.ts';
import { normalizeWorkflow, stepText, validateWorkflow } from './workflow.ts';

/** AI サーバに届かない失敗がこの枚数続いたら、残りを止める。 */
export const AI_UNAVAILABLE_STOP = 2;

const yieldToLoop = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const RASTER = new Set<string>(['restore', 'cutout', 'lineart', 'reduce']);

function toBatchError(e: unknown, signal: AbortSignal): BatchError {
  if (e instanceof BatchError) return e;
  if (signal.aborted) return new BatchError('cancelled', '中止しました');
  return new BatchError('internal', e instanceof Error && e.message ? e.message : String(e));
}

function summarize(states: readonly ItemState[], ms: number): BatchSummary {
  const s: BatchSummary = { total: states.length, done: 0, failed: 0, skipped: 0, cancelled: 0, waiting: 0, files: 0, bytes: 0, ms };
  for (const st of states) {
    if (st.status === 'done') s.done++;
    else if (st.status === 'failed') s.failed++;
    else if (st.status === 'skipped') s.skipped++;
    else if (st.status === 'cancelled') s.cancelled++;
    else s.waiting++; // waiting（running は残らない）
    s.files += st.outputs.length;
    for (const o of st.outputs) s.bytes += o.bytes;
  }
  return s;
}

/** which で走らせる行か。 */
export const shouldRun = (which: NonNullable<RunOptions['which']>, s: Pick<ItemState, 'status'> | undefined): boolean => {
  const st = s?.status ?? 'waiting';
  return which === 'all' || (which === 'failed' ? st === 'failed' || st === 'cancelled' : st === 'waiting');
};

/** やり直す行の、前の回に書けた出力を忘れる（手順を変えた後。引き継ぐと 1 枚の中で設定が混ざる）。ほかの行はそのまま。 */
export const forgetOutputs = (states: readonly ItemState[], which: NonNullable<RunOptions['which']>): ItemState[] =>
  states.map((s) => (s.outputs.length && shouldRun(which, s) ? { ...s, outputs: [] } : s));

const waitingState = (id: string): ItemState => ({ id, status: 'waiting', step: null, message: '', outputs: [], ms: 0 });

export async function runBatch(
  items: readonly BatchItem[], wf: Workflow, exec: StepExecutors, sink: BatchSink, o: RunOptions,
): Promise<{ states: ItemState[]; summary: BatchSummary }> {
  const w = normalizeWorkflow(wf);
  // 画面が先に止める誤り（出力なし・SVG／PSD にベクター化が要る）だけ、ここでも拒む。
  const FATAL = ['no_output', 'svg_needs_vectorize', 'psd_needs_vectorize'];
  const bad = validateWorkflow(w, { ai: true }).find((i) => FATAL.includes(i.code));
  if (bad) throw new Error(`手順に誤りがあります: ${bad.message}`);

  const now = o.now ?? Date.now;
  const { signal } = o;
  const t0 = now();
  const emit = (ev: BatchEvent) => { try { o.onEvent(ev); } catch { /* 画面側の例外で実行を止めない */ } };
  const log = (level: LogLine['level'], item: string | null, text: string) => emit({ type: 'log', line: { at: now(), level, item, text } });

  // 前の回の状態を引き継ぐ（id で引く）。
  const prev = new Map<string, ItemState>();
  for (const s of o.previous ?? []) prev.set(s.id, s);
  const states: ItemState[] = items.map((it) => prev.get(it.id) ?? waitingState(it.id));
  const which = o.which ?? 'all';
  const todo: number[] = [];
  items.forEach((_, i) => { if (shouldRun(which, states[i])) todo.push(i); });
  if (which === 'all') for (const i of todo) states[i] = waitingState(items[i].id);

  const rasterSteps = w.steps.filter((s) => s.enabled && RASTER.has(s.kind));
  const vecStep = w.steps.find((s) => s.kind === 'vectorize') as (VectorizeStep & { enabled: boolean }) | undefined;
  const optStep = w.steps.find((s) => s.kind === 'optimize') as (OptimizeStep & { enabled: boolean }) | undefined;
  const vecOn = !!vecStep?.enabled, optOn = !!optStep?.enabled;

  emit({ type: 'start', total: items.length });
  log('info', null, `${todo.length} 枚を処理します`);

  let aiFails = 0;
  let stoppedBy: 'cancel' | 'ai' | 'gpu' | 'zip' | null = null;

  // 1 枚ぶん。絵はこの関数の中だけで持ち、戻ったら手放す。
  const processItem = async (index: number, carried: ItemState['outputs']): Promise<ItemState> => {
    const item = items[index];
    const started = now();
    // やり直しでは前の回に書けた出力を引き継ぎ、同じ種類（拡張子）は書き直さない。
    const outputs: ItemState['outputs'] = carried.map((c) => ({ ...c }));
    const have = (ext: string): boolean => carried.some((c) => c.path.slice(c.path.lastIndexOf('.') + 1).toLowerCase() === ext);
    let step: ItemState['step'] = null;
    const setState = (status: ItemState['status'], message: string, code?: string): ItemState => ({
      id: item.id, status, step, message, ...(code ? { code } : {}), outputs: outputs.slice(), ms: now() - started,
    });
    const stepEvent = (st: NonNullable<ItemState['step']>, fraction: number, text?: string) =>
      emit({ type: 'step', index, step: st, fraction, ...(text !== undefined ? { text } : {}) });
    const check = () => { if (signal.aborted) throw new BatchError('cancelled', '中止しました'); };
    const ctxFor = (kind: StepKind): StepContext => ({
      signal,
      onProgress: (fraction, text) => stepEvent(kind, Math.max(0, Math.min(1, fraction)), text),
      log: (text) => log('info', item.path, text),
    });
    const timed = async <T>(kind: NonNullable<ItemState['step']>, label: string, fn: () => Promise<T>): Promise<T> => {
      check();
      step = kind;
      stepEvent(kind, 0);
      emit({ type: 'item', index, state: setState('running', label) });
      const t = now();
      const r = await fn();
      stepEvent(kind, 1);
      log('info', item.path, `${label} ${formatDuration(now() - t)}`);
      return r;
    };
    const write = async (ext: 'png' | 'svg' | 'psd', data: Uint8Array) => {
      check();
      step = 'write';
      let actual: string;
      try {
        actual = await sink.write(outputPath(item.path, w.outputs.suffix, ext), data);
      } catch (e) {
        if (e instanceof BatchError) throw e;
        if (signal.aborted) throw new BatchError('cancelled', '中止しました');
        throw new BatchError('write_failed', `書き込めませんでした: ${e instanceof Error ? e.message : String(e)}`);
      }
      outputs.push({ path: actual, bytes: data.length });
    };

    emit({ type: 'item', index, state: setState('running', '') });
    try {
      step = 'decode';
      let bytes: Uint8Array | null;
      try {
        check();
        bytes = await item.read();
      } catch (e) {
        if (e instanceof BatchError) throw e;
        if (signal.aborted) throw new BatchError('cancelled', '中止しました');
        throw new BatchError('unreadable', `読めませんでした: ${e instanceof Error ? e.message : String(e)}`);
      }
      let img: RGBAImage | null;
      try {
        img = await timed('decode', '読み込み', () => exec.decode(bytes as Uint8Array, item.name, signal));
      } catch (e) {
        const be = toBatchError(e, signal);
        if (be.code === 'too_large' || be.code === 'unreadable') {
          log('warn', item.path, `省きました: ${be.message}`);
          return setState('skipped', be.message, be.code);
        }
        throw be;
      }
      bytes = null;

      for (const s of rasterSteps) {
        const kind = s.kind as RasterStepKind;
        const input: RGBAImage = img as RGBAImage;
        img = null; // 入力を持ち続けない
        img = await timed(kind, stepText(s), () => runRaster(exec, input, s, ctxFor(kind)));
      }

      if (w.outputs.png && !have('png')) {
        const png = await timed('write', 'PNG に書き出し', () => exec.encodePng(img as RGBAImage, signal));
        await write('png', png);
      }
      if (w.outputs.svg && vecOn && !have('svg')) {
        const vstep = vecStep as VectorizeStep;
        let v = await timed('vectorize', 'ベクター化', () => exec.vectorize(img as RGBAImage, vstep, ctxFor('vectorize')));
        if (optOn) {
          const ostep = optStep as OptimizeStep;
          const input = v;
          v = await timed('optimize', '最適化', () => exec.optimize(input, ostep, ctxFor('optimize')));
        }
        const svg = exec.toSvg(v, optOn ? (optStep as OptimizeStep).options.precision : undefined);
        await write('svg', svg);
      }
      if (w.outputs.psd && vecOn && !have('psd')) {
        const vstep = vecStep as VectorizeStep;
        const psd = await timed('write', 'PSD を作成', () => exec.toPsd(img as RGBAImage, vstep, ctxFor('vectorize')));
        await write('psd', psd);
      }
      img = null;
      const ms = now() - started;
      return setState('done', `${outputs.length} ファイル・${formatDuration(ms)}`);
    } catch (e) {
      const be = toBatchError(e, signal);
      if (be.code === 'cancelled') {
        log('warn', item.path, '中止しました');
        return setState('cancelled', '中止');
      }
      log('error', item.path, `失敗: ${be.message}`);
      return setState('failed', be.message, be.code);
    }
  };

  for (const index of todo) {
    if (signal.aborted) { stoppedBy = 'cancel'; break; }
    const st = await processItem(index, which === 'all' ? [] : states[index].outputs);
    states[index] = st;
    emit({ type: 'item', index, state: st });
    if (st.status === 'cancelled') { stoppedBy = 'cancel'; break; }
    aiFails = st.code === 'ai_unavailable' ? aiFails + 1 : 0;
    if (aiFails >= AI_UNAVAILABLE_STOP) {
      stoppedBy = 'ai';
      log('error', null, 'AI サーバに届かないので止めました');
      break;
    }
    if (st.code === 'gpu_busy') {
      // Oracle が GPU を使用中・空き不足。Real-ESRGAN は GPU でしか動かない（黙って Real-CUGAN には落とさない）ので、残りを失敗にせず待たせたまま止める
      stoppedBy = 'gpu';
      log('error', null, 'GPU が使えないので止めました（Oracle が使用中・空き不足）。空いてから「残りを続ける」か、AI を Real-CUGAN（CPU）に替えてください');
      break;
    }
    if (st.code === 'zip_full') {
      stoppedBy = 'zip';
      log('error', null, 'ZIP がいっぱいなので止めました');
      break;
    }
    await yieldToLoop();
  }
  if (stoppedBy === 'cancel') log('warn', null, '中止しました');

  const summary = summarize(states, now() - t0);
  log('info', null, `終了: ${summary.done} 枚が完了`);
  emit({ type: 'end', summary });
  return { states, summary };
}

function runRaster(exec: StepExecutors, img: RGBAImage, s: BatchStep, ctx: StepContext): Promise<RGBAImage> {
  switch (s.kind) {
    case 'restore': return exec.restore(img, s, ctx);
    case 'cutout': return exec.cutout(img, s, ctx);
    case 'lineart': return exec.lineart(img, s, ctx);
    case 'reduce': return exec.reduce(img, s, ctx);
    default: return Promise.reject(new BatchError('internal', `画像の手順ではありません: ${s.kind}`));
  }
}
