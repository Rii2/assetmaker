import type { Denoise, Device, RestoreMode } from './types.ts';

// AI サーバ（契約 §4）の呼び出し。DOM を使わない（Node の fetch でも動く）。

export const DEFAULT_AI_URL = 'http://127.0.0.1:5181';

export function aiBaseUrl(): string {
  try {
    const v = globalThis.localStorage?.getItem('assetmaker.aiUrl');
    if (v && /^https?:\/\//.test(v)) return v.replace(/\/+$/, '');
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
  limits: { max_input_px: number; max_output_px: number; max_upload_mb: number };
  queue: { running: number; queued: number };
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
  error: unknown;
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
}

const HEALTH_TIMEOUT_MS = 1500;

function errorFrom(status: number, body: unknown): AiError {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (e && typeof e.code === 'string') return new AiError(e.code, e.message || `AI サーバのエラー (${e.code})`);
  return new AiError(`http_${status}`, `AI サーバが ${status} を返しました`);
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** fetch の失敗（サーバなし・切断）と中止を AiError にそろえる。 */
async function call(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal });
  } catch (e) {
    if (signal?.aborted) throw new AiError('canceled', '中止しました');
    if ((e as Error)?.name === 'TimeoutError') throw new AiError('timeout', 'AI サーバの応答がありません');
    throw new AiError('unreachable', 'AI サーバに接続できません');
  }
}

/** 1.5 秒で切る。つながらなければ AiError('unreachable')。 */
export async function health(opts: ClientOptions = {}): Promise<AiHealth> {
  const base = opts.baseUrl ?? aiBaseUrl();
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
    const body = await readJson(res);
    if (!res.ok) throw errorFrom(res.status, body);
    const h = body as AiHealth | null;
    if (!h || h.ok !== true || h.name !== 'assetmaker-ai') throw new AiError('bad_server', 'AI サーバではありません');
    return h;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

function errorText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return 'AI の処理に失敗しました';
}

/** 画像を送り、ジョブが終わるまで待って結果の PNG を返す。中止すると DELETE を送る。 */
export async function restore(png: Blob, params: ServerParams, opts: RestoreOptions = {}): Promise<{ png: Blob; job: JobStatus }> {
  const base = opts.baseUrl ?? aiBaseUrl();
  const { signal, onProgress } = opts;
  const wait = Math.min(10, Math.max(0, opts.waitSeconds ?? 5));
  const deadline = Date.now() + (opts.timeoutMs ?? 660_000);
  if (signal?.aborted) throw new AiError('canceled', '中止しました');

  const form = new FormData();
  form.append('image', png, 'input.png');
  form.append('params', JSON.stringify(params));
  const res = await call(`${base}/api/restore`, { method: 'POST', body: form }, signal);
  const body = await readJson(res);
  if (!res.ok) throw errorFrom(res.status, body);
  const jobId = (body as { job_id?: string } | null)?.job_id;
  if (!jobId) throw new AiError('bad_server', 'AI サーバの応答が読めません');

  const cancel = () => {
    // 中止後の後始末なので signal は付けない。失敗しても構わない。
    fetch(`${base}/api/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {});
  };
  try {
    let last = '';
    for (;;) {
      if (Date.now() > deadline) {
        cancel();
        throw new AiError('timeout', 'AI の処理が時間内に終わりませんでした');
      }
      const r = await call(`${base}/api/jobs/${jobId}?wait=${wait}`, {}, signal);
      const j = await readJson(r);
      if (!r.ok) throw errorFrom(r.status, j);
      const job = j as JobStatus;
      const key = `${job.state}|${job.stage}|${job.progress}`;
      if (key !== last) {
        last = key;
        onProgress?.(job);
      }
      if (job.state === 'error') throw new AiError('job_failed', errorText(job.error));
      if (job.state === 'canceled') throw new AiError('canceled', '中止しました');
      if (job.state === 'done') {
        const rr = await call(`${base}/api/jobs/${jobId}/result`, {}, signal);
        if (!rr.ok) throw errorFrom(rr.status, await readJson(rr));
        return { png: await rr.blob(), job };
      }
    }
  } catch (e) {
    if (e instanceof AiError && e.code === 'canceled' && signal?.aborted) cancel();
    throw e;
  }
}
