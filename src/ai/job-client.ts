// AI サーバの「job を出して待って結果を受け取る」共通の口（描き足し・中割り。契約 docs/assetmaker/top3-contract.md §4）。
// src/cutout/client.ts と同じ流れ（POST → GET /api/jobs/{id}?wait → GET /result・中止とあきらめは DELETE）。DOM を使わない（Node の fetch でも動く）。
// 画像を外へ送らないため、接続先は 127.0.0.1 / localhost の http だけ受け付ける。
import { aiDownText, isLocalAiUrl } from '../restore/client.ts';

export type AiJobErrorCode = 'cancelled' | 'ai_unavailable' | 'model_missing' | 'too_large' | 'busy' | 'engine_failed';
export class AiJobError extends Error {
  readonly code: AiJobErrorCode;
  constructor(code: AiJobErrorCode, message: string) { super(message); this.code = code; this.name = 'AiJobError'; }
}

export interface AiJobOptions {
  baseUrl: string;
  signal?: AbortSignal;
  /** 進み具合。fraction は 0..1（無ければ未定）。 */
  onProgress?: (text: string, fraction?: number) => void;
  /** サーバが返した job そのもの（変わるたび）。自動パーツ分けの GPU の様子など、進み具合のほかに要る物を読む。 */
  onJob?: (job: Record<string, unknown>) => void;
  /** 試験用: fetch の差し替え。 */
  fetch?: typeof fetch;
  /** 1 回の長い待ちの秒数（サーバ上限 10）。 */
  waitSeconds?: number;
  /** ジョブ全体の上限（ms・既定 10 分）。 */
  timeoutMs?: number;
  /** 一時的な失敗のやり直しの前の待ち（ms・既定 400 × 回数）。 */
  retryDelayMs?: number;
}

export interface AiJobResult { blob: Blob; info: Record<string, unknown>; jobId: string }

class ServerFail extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const cancelled = () => new AiJobError('cancelled', '中止しました');

/** サーバ・通信のコードを AiJobError の code にそろえる。 */
export function toAiJobError(e: unknown, signal?: AbortSignal): AiJobError {
  if (e instanceof AiJobError) return e;
  if (signal?.aborted) return cancelled();
  if (e instanceof ServerFail) {
    switch (e.code) {
      case 'canceled': case 'cancelled': return cancelled();
      case 'too_large': return new AiJobError('too_large', e.message);
      case 'model_missing': return new AiJobError('model_missing', e.message);
      case 'queue_full': case 'gpu_busy': return new AiJobError('busy', e.message);
      case 'job_failed': case 'engine_failed': case 'internal': case 'bad_params': case 'unsupported': case 'timeout_job':
        return new AiJobError('engine_failed', e.message);
      // unreachable / timeout / bad_server / engine_missing / forbidden_origin / http_*（404 = この口の無い古いサーバ）
      default: return new AiJobError('ai_unavailable', e.message);
    }
  }
  return new AiJobError('engine_failed', e instanceof Error ? e.message : String(e));
}

function errorFrom(status: number, body: unknown): ServerFail {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (e && typeof e.code === 'string') return new ServerFail(e.code, e.message || `AI サーバのエラー (${e.code})`);
  return new ServerFail(`http_${status}`, `AI サーバが ${status} を返しました`);
}

function mapFetchError(e: unknown, signal?: AbortSignal): ServerFail {
  if (e instanceof ServerFail) return e;
  if (signal?.aborted) return new ServerFail('canceled', '中止しました');
  const name = (e as Error)?.name;
  if (name === 'TimeoutError') return new ServerFail('timeout', 'AI サーバの応答がありません');
  if (name === 'AbortError') return new ServerFail('canceled', '中止しました');
  return new ServerFail('unreachable', aiDownText('AI サーバに接続できません（ai-server を起こしてください）'));
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new ServerFail('canceled', '中止しました'));
    const t = setTimeout(() => { signal?.removeEventListener('abort', on); res(); }, ms);
    const on = () => { clearTimeout(t); rej(new ServerFail('canceled', '中止しました')); };
    signal?.addEventListener('abort', on, { once: true });
  });

const transient = (e: unknown): boolean =>
  e instanceof ServerFail && (e.code === 'unreachable' || e.code === 'timeout' || /^http_5\d\d$/.test(e.code));
const MAX_RETRY = 2;

function parseInfo(header: string | null): Record<string, unknown> {
  if (!header) return {};
  try {
    const j = JSON.parse(header) as unknown;
    return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const STAGE_TEXT: Record<string, string> = { queued: '順番待ち', loading: '準備', processing: '処理中', saving: '仕上げ' };

/**
 * path（'/api/inpaint' など）へ form を POST し、ジョブが終わるまで待って結果（多くは PNG。自動パーツ分けは PSD）を返す。
 * 失敗は AiJobError。ジョブができたあとで中止・あきらめたときは DELETE を送る。
 */
export async function runAiJob(path: string, form: FormData, o: AiJobOptions): Promise<AiJobResult> {
  const { signal, onProgress } = o;
  const f = o.fetch ?? fetch;
  try {
    if (!isLocalAiUrl(o.baseUrl)) throw new AiJobError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
    const base = o.baseUrl.replace(/\/+$/, '');
    const wait = Math.min(10, Math.max(0, o.waitSeconds ?? 5));
    const deadline = Date.now() + (o.timeoutMs ?? 600_000);
    const retryDelay = o.retryDelayMs ?? 400;
    if (signal?.aborted) throw cancelled();
    const call = async (url: string, init: RequestInit, sig?: AbortSignal): Promise<Response> => {
      try {
        return await f(url, { ...init, signal: sig });
      } catch (e) {
        throw mapFetchError(e, signal);
      }
    };
    const readJson = async (res: Response): Promise<unknown> => {
      const text = await res.text().catch((e: unknown) => { throw mapFetchError(e, signal); });
      try {
        return JSON.parse(text);
      } catch {
        if (res.ok) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
        return null;
      }
    };
    const del = (id: string) => { f(`${base}/api/jobs/${id}`, { method: 'DELETE' }).catch(() => {}); };

    // POST は中止の信号を渡さずに送る（job_id が無いと DELETE を送れないため）。中止されたら、応答が来た時点で DELETE する。
    const post = (async (): Promise<string> => {
      const res = await call(`${base}${path}`, { method: 'POST', body: form });
      const body = await readJson(res);
      if (!res.ok) throw errorFrom(res.status, body);
      const id = (body as { job_id?: unknown } | null)?.job_id;
      if (typeof id !== 'string' || !/^[0-9a-f]{8,64}$/.test(id)) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
      return id;
    })();
    post.catch(() => {});
    let jobId: string;
    if (!signal) jobId = await post;
    else {
      let on!: () => void;
      const aborted = new Promise<never>((_r, rej) => { on = () => rej(cancelled()); signal.addEventListener('abort', on, { once: true }); });
      try {
        jobId = await Promise.race([post, aborted]);
      } catch (e) {
        if (signal.aborted) post.then(del, () => {});
        throw e;
      } finally {
        signal.removeEventListener('abort', on);
      }
    }

    async function retrying<T>(fn: () => Promise<T>, ok: (e: unknown) => boolean): Promise<T> {
      for (let n = 0; ; n++) {
        try {
          return await fn();
        } catch (e) {
          if (n >= MAX_RETRY || !ok(e) || Date.now() > deadline) throw e;
          await sleep(retryDelay * (n + 1), signal);
        }
      }
    }
    let serverDone = false;
    try {
      let last = '';
      for (;;) {
        if (Date.now() > deadline) throw new ServerFail('timeout', 'AI の処理が時間内に終わりませんでした');
        const job = await retrying(async () => {
          const r = await call(`${base}/api/jobs/${jobId}?wait=${wait}`, {}, signal);
          const j = await readJson(r);
          if (!r.ok) throw errorFrom(r.status, j);
          return j as { state?: string; stage?: string; progress?: number; text?: string; gpu?: unknown; error?: { code?: string; message?: string } | null };
        }, transient);
        const frac = typeof job.progress === 'number' ? job.progress : undefined;
        const key = `${job.state}|${job.stage}|${frac}|${job.text ?? ''}|${job.gpu ? JSON.stringify(job.gpu) : ''}`;
        if (key !== last) {
          last = key;
          o.onJob?.(job as Record<string, unknown>);
          onProgress?.((job.state === 'running' && job.text) || (STAGE_TEXT[job.stage ?? ''] ?? job.state ?? ''), frac);
        }
        if (job.state === 'error') {
          serverDone = true;
          const raw = job.error?.code;
          const code = raw === 'model_missing' || raw === 'too_large' || raw === 'gpu_busy' || raw === 'engine_missing' ? raw : raw === 'timeout' ? 'timeout_job' : 'job_failed';
          throw new ServerFail(code, job.error?.message || 'AI の処理に失敗しました');
        }
        if (job.state === 'canceled') { serverDone = true; throw new ServerFail('canceled', '中止しました'); }
        if (job.state === 'done') {
          return await retrying(async () => {
            const rr = await call(`${base}/api/jobs/${jobId}/result`, {}, signal);
            if (!rr.ok) throw errorFrom(rr.status, await readJson(rr));
            const blob = await rr.blob().catch((e: unknown) => { throw mapFetchError(e, signal); });
            return { blob, info: parseInfo(rr.headers.get('x-assetmaker-info')), jobId };
          }, (e) => transient(e) || (e instanceof ServerFail && e.code === 'not_ready'));
        }
      }
    } catch (e) {
      if (!serverDone) del(jobId);
      throw e;
    }
  } catch (e) {
    throw toAiJobError(e, signal);
  }
}

/** health の中の 1 つの機能（inpaint・interpolate）の状態。届かなければ available: false・reason: 'unreachable'。 */
export interface FeatureStatus { available: boolean; reason: string | null }
export async function featureStatus(baseUrl: string, key: 'inpaint' | 'interpolate', o: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<FeatureStatus> {
  if (!isLocalAiUrl(baseUrl)) return { available: false, reason: 'unreachable' };
  const f = o.fetch ?? fetch;
  try {
    const res = await f(`${baseUrl.replace(/\/+$/, '')}/api/health`, { signal: o.signal ?? AbortSignal.timeout(4000) });
    if (!res.ok) return { available: false, reason: 'unreachable' };
    const h = (await res.json()) as Record<string, unknown>;
    const s = h[key] as { available?: unknown; reason?: unknown } | undefined;
    if (!s || typeof s !== 'object') return { available: false, reason: 'old_server' };
    return { available: s.available === true, reason: typeof s.reason === 'string' ? s.reason : null };
  } catch {
    return { available: false, reason: 'unreachable' };
  }
}

/** 状態の理由を、画面の 1 行に。 */
export function featureReasonText(key: 'inpaint' | 'interpolate', reason: string | null): string {
  if (reason === 'unreachable') return aiDownText('AI サーバに届きません（ai-server を起こしてください）');
  if (reason === 'old_server') return 'AI サーバが古いので、この機能がありません（ai-server を新しくしてください）';
  if (key === 'inpaint') {
    if (reason === 'model_missing') return '描き足しのモデル（LaMa・約 207MB）がまだ入っていません';
    if (reason === 'onnxruntime_missing') return 'AI サーバに onnxruntime が入っていません（uv sync）';
    return reason ? `描き足しは使えません（${reason}）` : '描き足しは使えません';
  }
  return reason || '中割りは使えません（rife-ncnn-vulkan を置いてください）';
}
