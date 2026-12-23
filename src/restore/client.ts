import { hideAiNote, showAiNote } from '../ai-note.ts';
import type { Denoise, Device, RestoreMode } from './types.ts';

// AI サーバ（契約 §4）の呼び出し。DOM を使わない（Node の fetch でも動く）。

export const DEFAULT_AI_URL = 'http://127.0.0.1:5181';

/** 画像を外へ送らないため、接続先は自分の PC（127.0.0.1 / localhost の http とポート）だけ受け付ける。 */
export function isLocalAiUrl(v: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}\/*$/.test(v);
}

// 公開ページ（手元以外で開いた時）は、開いただけでは利用者の PC を見に行かない。AI の要る操作を押してから。
export const isLocalPage = (host: string | undefined = globalThis.location?.hostname): boolean =>
  host === undefined || host === 'localhost' || host === '127.0.0.1';
let asked = false;
export const aiAllowed = (): boolean => asked || isLocalPage();
export const askAi = (): void => { asked = true; if (!isLocalPage()) showAiNote(); };
/** 届かない時の案内。公開ページでは「起こして」と言っても直らないので、差し替える。 */
export const aiDownText = (local: string): string => (isLocalPage() ? local : 'AI の機能は、手元で動かすと使えます');

export function aiBaseUrl(): string {
  try {
    const v = globalThis.localStorage?.getItem('assetmaker.aiUrl');
    if (v && isLocalAiUrl(v)) return v.replace(/\/+$/, '');
  } catch {
    /* localStorage が使えない環境 */
  }
  return DEFAULT_AI_URL;
}

export class AiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

export interface EngineHealth { available: boolean; cpu: boolean; gpu: boolean; reason: string | null }
export interface ModeHealth {
  available: boolean;
  engine: string;
  model: string;
  scales: number[];
  denoise: Record<string, string[]>;
  devices: string[];
  models: string[];
  /** 倍率ごとの内部倍率（例 {"2":4,"3":4,"4":4} は中で 4 倍にしてから縮める）。古いサーバには無い。 */
  native_scale?: Record<string, number>;
  /** モデルごとの native_scale。 */
  native_scale_by_model?: Record<string, Record<string, number>>;
}
export interface AiHealth {
  ok: boolean;
  name: string;
  version: string;
  api: number;
  engines: Record<string, EngineHealth>;
  modes: Record<string, ModeHealth>;
  gpu: {
    present: boolean;
    name: string | null;
    total_mb: number;
    free_mb: number;
    lane: { reachable: boolean; busy: boolean; holder: string | null };
  };
  limits: { max_input_px: number; max_output_px: number; max_upload_mb: number; max_engine_px?: number };
  queue: { running: number; queued: number };
  /** 背景の切り抜き（/api/matte）。古いサーバには無い。 */
  matte?: { available: boolean; engine?: string; device?: string; reason?: string | null };
}

export interface ServerParams {
  mode: Exclude<RestoreMode, 'pixel'>;
  scale: number;
  denoise: Denoise;
  device: Exclude<Device, 'browser'>;
  tile: number;
  model: string | null;
}

export interface JobStatus {
  job_id: string;
  state: 'queued' | 'running' | 'done' | 'error' | 'canceled';
  progress: number;
  stage: string;
  engine: string | null;
  model: string | null;
  device: 'gpu' | 'cpu' | null;
  device_reason?: string | null;
  tile: number;
  seconds: number;
  input?: { w: number; h: number };
  output?: { w: number; h: number };
  error: { code?: string; message?: string } | string | null;
}

export interface ClientOptions {
  baseUrl?: string;
  signal?: AbortSignal;
}
export interface RestoreOptions extends ClientOptions {
  onProgress?: (status: JobStatus) => void;
  /** 1 回の長い待ちの秒数（サーバ上限 10）。 */
  waitSeconds?: number;
  /** ジョブ全体の上限（ms）。 */
  timeoutMs?: number;
  /** 一時的な失敗のやり直しの前の待ち（ms・既定 400 × 回数）。 */
  retryDelayMs?: number;
  /** 待ちの問い合わせ 1 回の時間切れ（ms・既定 (waitSeconds + 5) 秒）。 */
  pollTimeoutMs?: number;
}

const HEALTH_TIMEOUT_MS = 1500;

function errorFrom(status: number, body: unknown): AiError {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (e && typeof e.code === 'string') return new AiError(e.code, e.message || `AI サーバのエラー (${e.code})`);
  return new AiError(`http_${status}`, `AI サーバが ${status} を返しました`);
}

const canceled = () => new AiError('canceled', '中止しました');

/** fetch / 本文の読み取りの失敗（中止・時間切れ・つながらない・途中で切れた）を AiError にそろえる。 */
function mapError(e: unknown, signal?: AbortSignal, what = '接続できません'): AiError {
  if (e instanceof AiError) return e;
  if (signal?.aborted) return canceled();
  const name = (e as Error)?.name;
  if (name === 'TimeoutError') return new AiError('timeout', 'AI サーバの応答がありません');
  if (name === 'AbortError') return canceled(); // 呼び出し側の signal 以外での中止
  return new AiError('unreachable', `AI サーバに${what}`);
}

/**
 * 本文を JSON として読む。中止は canceled・途中で切れたら unreachable。
 * JSON でなければ、成功（ok）の応答は bad_server・エラーの応答は null（http_<status> に回す）。
 */
async function readJson(res: Response, signal?: AbortSignal): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    throw mapError(e, signal, '接続できません（通信が途中で切れました）');
  }
  try {
    return JSON.parse(text);
  } catch {
    if (res.ok) throw new AiError('bad_server', 'AI サーバの応答が読めません');
    return null;
  }
}

/** fetch の失敗（サーバなし・切断・時間切れ）と中止を AiError にそろえる。timeoutMs で 1 回の問い合わせを切る。 */
async function call(url: string, init: RequestInit, signal?: AbortSignal, timeoutMs?: number): Promise<Response> {
  const sig = timeoutMs ? (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)) : signal;
  try {
    return await fetch(url, { ...init, signal: sig });
  } catch (e) {
    throw mapError(e, signal);
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(canceled());
    const t = setTimeout(() => { signal?.removeEventListener('abort', on); res(); }, ms);
    const on = () => { clearTimeout(t); rej(canceled()); };
    signal?.addEventListener('abort', on, { once: true });
  });

/** やり直してよい失敗か（つながらない・時間切れ・5xx）。 */
const transient = (e: unknown): boolean =>
  e instanceof AiError && (e.code === 'unreachable' || e.code === 'timeout' || /^http_5\d\d$/.test(e.code));
const MAX_RETRY = 2;

/** 1.5 秒で切る。つながらなければ AiError('unreachable')。 */
export async function health(opts: ClientOptions = {}): Promise<AiHealth> {
  const base = opts.baseUrl ?? aiBaseUrl();
  if (!aiAllowed()) throw new AiError('unreachable', 'AI サーバに接続できません');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException('timeout', 'TimeoutError')), HEALTH_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let res: Response;
    try {
      res = await fetch(`${base}/api/health`, { signal: ctl.signal });
    } catch {
      if (opts.signal?.aborted) throw new AiError('canceled', '中止しました');
      throw new AiError('unreachable', 'AI サーバに接続できません');
    }
    const body = await readJson(res, opts.signal);
    if (!res.ok) throw errorFrom(res.status, body);
    const h = body as AiHealth | null;
    if (!h || h.ok !== true || h.name !== 'assetmaker-ai') throw new AiError('bad_server', 'AI サーバではありません');
    hideAiNote();
    return h;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

const errorCode = (e: JobStatus['error']): string | undefined => (e && typeof e === 'object' ? e.code : undefined);
function errorText(e: unknown): string {
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object' && 'message' in e && (e as { message: unknown }).message) return String((e as { message: unknown }).message);
  return 'AI の処理に失敗しました';
}

/**
 * 画像を送り、ジョブが終わるまで待って結果の PNG を返す。
 * 待ちの問い合わせは wait + 5 秒で切り、一時的な失敗は 2 回までやり直す。
 * ジョブができたあとで中止・あきらめたときは DELETE を送る（サーバにジョブを残さない）。
 */
export async function restore(png: Blob, params: ServerParams, opts: RestoreOptions = {}): Promise<{ png: Blob; job: JobStatus }> {
  const base = opts.baseUrl ?? aiBaseUrl();
  const { signal, onProgress } = opts;
  const wait = Math.min(10, Math.max(0, opts.waitSeconds ?? 5));
  const deadline = Date.now() + (opts.timeoutMs ?? 660_000);
  const retryDelay = opts.retryDelayMs ?? 400;
  const pollTimeout = opts.pollTimeoutMs ?? (wait + 5) * 1000;
  if (signal?.aborted) throw canceled();

  const form = new FormData();
  form.append('image', png, 'input.png');
  form.append('params', JSON.stringify(params));
  // 後始末なので signal は付けない・失敗しても構わない。
  const deleteJob = (id: string) => { fetch(`${base}/api/jobs/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(3000) }).catch(() => {}); };
  // POST は中止の信号を渡さずに送る（応答の job_id が無いと DELETE を送れず、GPU の仕事が残るため。cutout/client.ts の matte と同じ）。
  // 中止されたら呼び出し側にはすぐ canceled を返し、応答が来た時点で job を DELETE する。
  const post = (async (): Promise<string> => {
    const res = await call(`${base}/api/restore`, { method: 'POST', body: form }, undefined, opts.timeoutMs ?? 660_000);
    const body = await readJson(res);
    if (!res.ok) throw errorFrom(res.status, body);
    const id = (body as { job_id?: string } | null)?.job_id;
    if (!id) throw new AiError('bad_server', 'AI サーバの応答が読めません');
    return id;
  })();
  post.catch(() => {});
  let onAbort!: () => void;
  const aborted = new Promise<never>((_res, rej) => { onAbort = () => rej(canceled()); signal?.addEventListener('abort', onAbort, { once: true }); });
  let jobId: string;
  try {
    jobId = await Promise.race([post, aborted]);
  } catch (e) {
    if (signal?.aborted) post.then(deleteJob, () => {});
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  const cancel = () => deleteJob(jobId);
  /** 1 回の問い合わせ。一時的な失敗・結果の未準備（not_ready）は retry 回までやり直す。 */
  async function request<T>(fn: () => Promise<T>, retryable: (e: unknown) => boolean): Promise<T> {
    for (let n = 0; ; n++) {
      try {
        return await fn();
      } catch (e) {
        if (n >= MAX_RETRY || !retryable(e) || Date.now() > deadline) throw e;
        await sleep(retryDelay * (n + 1), signal);
      }
    }
  }
  let serverDone = false; // サーバが error / canceled を返した（後始末は要らない）
  try {
    let last = '';
    for (;;) {
      if (Date.now() > deadline) throw new AiError('timeout', 'AI の処理が時間内に終わりませんでした');
      const job = await request(async () => {
        const r = await call(`${base}/api/jobs/${jobId}?wait=${wait}`, {}, signal, pollTimeout);
        const j = await readJson(r, signal);
        if (!r.ok) throw errorFrom(r.status, j);
        return j as JobStatus;
      }, transient);
      const key = `${job.state}|${job.stage}|${job.progress}`;
      if (key !== last) {
        last = key;
        onProgress?.(job);
      }
      if (job.state === 'error') { serverDone = true; throw new AiError(errorCode(job.error) === 'gpu_busy' ? 'gpu_busy' : 'job_failed', errorText(job.error)); } // 受け付けた後に GPU を取られた時も、受け付けの時と同じ案内（Real-CUGAN・一括の停止）へ回す
      if (job.state === 'canceled') { serverDone = true; throw canceled(); }
      if (job.state === 'done') {
        const out = await request(async () => {
          const rr = await call(`${base}/api/jobs/${jobId}/result`, {}, signal, pollTimeout);
          if (!rr.ok) throw errorFrom(rr.status, await readJson(rr, signal));
          try {
            return await rr.blob();
          } catch (e) {
            throw mapError(e, signal, '接続できません（結果の受け取りが途中で切れました）');
          }
        }, (e) => transient(e) || (e instanceof AiError && e.code === 'not_ready'));
        return { png: out, job };
      }
    }
  } catch (e) {
    if (!serverDone) cancel();
    throw e;
  }
}
