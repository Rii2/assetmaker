// AI の切り抜き（Phase 5・契約 §5.4）。AI サーバの POST /api/matte → job → 結果は 8bit グレーの PNG。
// src/restore/client.ts と同じ作り。DOM を使わない（Node の fetch でも動く）。
// 画像を外へ送らないため、接続先は 127.0.0.1 / localhost の http だけ受け付ける。
import type { RGBAImage } from '../core/types.ts';
import { canvasCodec } from '../layers/ai.ts';
import { isLocalAiUrl, type JobStatus } from '../restore/client.ts';
import { CutoutError, MATTE_MAX_PIXELS, type Mask, type MatteFn, type MatteInfo } from './types.ts';

export interface MatteOptions {
  baseUrl: string;
  signal?: AbortSignal;
  onProgress?: (text: string) => void;
  /** 1 回の長い待ちの秒数（サーバ上限 10）。 */
  waitSeconds?: number;
  /** ジョブ全体の上限（ms・既定 5 分）。 */
  timeoutMs?: number;
  /** 一時的な失敗のやり直しの前の待ち（ms・既定 400 × 回数）。 */
  retryDelayMs?: number;
  /** 待ちの問い合わせ 1 回の時間切れ（ms・既定 (waitSeconds + 5) 秒）。 */
  pollTimeoutMs?: number;
}

/** AI サーバ側の失敗コード（サーバの error.code か、通信の失敗）。code が cancelled のときだけ中止。 */
class ServerFail extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const cancelled = () => new CutoutError('cancelled', '中止しました');

/** サーバ・通信のコードを CutoutError の code にそろえる。 */
function toCutoutError(e: unknown, signal?: AbortSignal): CutoutError {
  if (e instanceof CutoutError) return e;
  if (signal?.aborted) return cancelled();
  if (e instanceof ServerFail) {
    switch (e.code) {
      case 'canceled': case 'cancelled': return cancelled();
      case 'too_large': return new CutoutError('too_large', e.message);
      case 'job_failed': case 'engine_failed': case 'internal': case 'bad_params': case 'unsupported':
        return new CutoutError('engine_failed', e.message);
      // unreachable / timeout / bad_server / engine_missing / queue_full / forbidden_origin / gpu_busy / http_*（404 = matte の無い古いサーバ）
      default: return new CutoutError('ai_unavailable', e.message);
    }
  }
  if (e instanceof RangeError) return new CutoutError('too_large', e.message);
  return new CutoutError('engine_failed', e instanceof Error ? e.message : String(e));
}

function errorFrom(status: number, body: unknown): ServerFail {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (e && typeof e.code === 'string') return new ServerFail(e.code, e.message || `AI サーバのエラー (${e.code})`);
  return new ServerFail(`http_${status}`, `AI サーバが ${status} を返しました`);
}

function mapFetchError(e: unknown, signal?: AbortSignal, what = '接続できません'): ServerFail {
  if (e instanceof ServerFail) return e;
  if (signal?.aborted) return new ServerFail('canceled', '中止しました');
  const name = (e as Error)?.name;
  if (name === 'TimeoutError') return new ServerFail('timeout', 'AI サーバの応答がありません');
  if (name === 'AbortError') return new ServerFail('canceled', '中止しました');
  return new ServerFail('unreachable', `AI サーバに${what}`);
}

async function call(url: string, init: RequestInit, signal?: AbortSignal, timeoutMs?: number): Promise<Response> {
  const sig = timeoutMs ? (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)) : signal;
  try {
    return await fetch(url, { ...init, signal: sig });
  } catch (e) {
    throw mapFetchError(e, signal);
  }
}

async function readJson(res: Response, signal?: AbortSignal): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    throw mapFetchError(e, signal, '接続できません（通信が途中で切れました）');
  }
  try {
    return JSON.parse(text);
  } catch {
    if (res.ok) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
    return null;
  }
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

function errorText(e: unknown): string {
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object' && 'message' in e && (e as { message: unknown }).message) return String((e as { message: unknown }).message);
  return 'AI の切り抜きに失敗しました';
}

function parseInfo(header: string | null): MatteInfo {
  const fallback: MatteInfo = { engine: 'isnet-anime', device: 'cpu', ms: 0 };
  if (!header) return fallback;
  try {
    const j = JSON.parse(header) as { engine?: unknown; device?: unknown; ms?: unknown };
    return {
      engine: typeof j.engine === 'string' ? j.engine : fallback.engine,
      device: j.device === 'gpu' ? 'gpu' : 'cpu',
      ms: typeof j.ms === 'number' && Number.isFinite(j.ms) ? j.ms : 0,
    };
  } catch {
    return fallback;
  }
}

function deleteJob(base: string, jobId: string): void {
  fetch(`${base}/api/jobs/${jobId}`, { method: 'DELETE', signal: AbortSignal.timeout(3000) }).catch(() => {});
}

/**
 * 画像（PNG/JPEG/WebP）を送り、ジョブが終わるまで待って、マスクの PNG（8bit グレー・255 = 被写体）を返す。
 * 失敗は CutoutError（cancelled / ai_unavailable / too_large / engine_failed）。
 * ジョブができたあとで中止・あきらめたときは DELETE を送る。
 */
export async function matte(png: Blob, o: MatteOptions): Promise<{ mask: Blob; info: MatteInfo }> {
  const { signal, onProgress } = o;
  try {
    if (!isLocalAiUrl(o.baseUrl)) throw new CutoutError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
    const base = o.baseUrl.replace(/\/+$/, '');
    const wait = Math.min(10, Math.max(0, o.waitSeconds ?? 5));
    const deadline = Date.now() + (o.timeoutMs ?? 300_000);
    const retryDelay = o.retryDelayMs ?? 400;
    const pollTimeout = o.pollTimeoutMs ?? (wait + 5) * 1000;
    if (signal?.aborted) throw cancelled();

    const form = new FormData();
    form.append('image', png, 'input.png');
    form.append('model', 'isnet-anime');
    // POST は中止の信号を渡さずに送る（応答の job_id が無いと DELETE を送れないため）。
    // 中止されたら呼び出し側にはすぐ cancelled を返し、応答が来た時点で job を DELETE する。
    const post = (async (): Promise<string> => {
      const res = await call(`${base}/api/matte`, { method: 'POST', body: form }, undefined, o.timeoutMs ?? 300_000);
      const body = await readJson(res);
      if (!res.ok) throw errorFrom(res.status, body);
      const id = (body as { job_id?: string } | null)?.job_id;
      if (!id) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
      return id;
    })();
    post.catch(() => {});
    let jobId: string;
    if (!signal) jobId = await post;
    else {
      let on!: () => void;
      const aborted = new Promise<never>((_res, rej) => { on = () => rej(cancelled()); signal.addEventListener('abort', on, { once: true }); });
      try {
        jobId = await Promise.race([post, aborted]);
      } catch (e) {
        if (signal.aborted) post.then((id) => deleteJob(base, id), () => {});
        throw e;
      } finally {
        signal.removeEventListener('abort', on);
      }
    }

    const cancel = () => deleteJob(base, jobId);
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
    let serverDone = false;
    try {
      let last = '';
      for (;;) {
        if (Date.now() > deadline) throw new ServerFail('timeout', 'AI の処理が時間内に終わりませんでした');
        const job = await request(async () => {
          const r = await call(`${base}/api/jobs/${jobId}?wait=${wait}`, {}, signal, pollTimeout);
          const j = await readJson(r, signal);
          if (!r.ok) throw errorFrom(r.status, j);
          return j as JobStatus;
        }, transient);
        const key = `${job.state}|${job.stage}|${job.progress}`;
        if (key !== last) {
          last = key;
          onProgress?.(job.stage ? `${job.stage}${typeof job.progress === 'number' ? `（${Math.round(job.progress * 100)}%）` : ''}` : job.state);
        }
        if (job.state === 'error') { serverDone = true; throw new ServerFail('job_failed', errorText(job.error)); }
        if (job.state === 'canceled') { serverDone = true; throw new ServerFail('canceled', '中止しました'); }
        if (job.state === 'done') {
          return await request(async () => {
            const rr = await call(`${base}/api/jobs/${jobId}/result`, {}, signal, pollTimeout);
            if (!rr.ok) throw errorFrom(rr.status, await readJson(rr, signal));
            let blob: Blob;
            try {
              blob = await rr.blob();
            } catch (e) {
              throw mapFetchError(e, signal, '接続できません（結果の受け取りが途中で切れました）');
            }
            return { mask: blob, info: parseInfo(rr.headers.get('x-assetmaker-info')) };
          }, (e) => transient(e) || (e instanceof ServerFail && e.code === 'not_ready'));
        }
      }
    } catch (e) {
      if (!serverDone) cancel();
      throw e;
    }
  } catch (e) {
    throw toCutoutError(e, signal);
  }
}

/** 画素 ⇄ PNG。既定は OffscreenCanvas（worker・ブラウザ）。Node の試験では sharp などの版を渡す。 */
export interface MatteCodec {
  encode(img: RGBAImage): Promise<Blob>;
  decodeMask(blob: Blob): Promise<Mask>;
}

export const canvasMatteCodec: MatteCodec = {
  encode: (img) => canvasCodec.encode(img),
  async decodeMask(blob) {
    const img = await canvasCodec.decode(blob);
    const n = img.width * img.height;
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = img.data[i * 4];
    return { data, width: img.width, height: img.height };
  },
};

/** AI サーバを 1 回呼ぶ MatteFn。入力と同じ大きさのマスクを返す。 */
export function createMatteFn(cfg: { baseUrl: string }, codec: MatteCodec = canvasMatteCodec): MatteFn {
  return async (input, signal) => {
    try {
      if (signal?.aborted) throw cancelled();
      if (!isLocalAiUrl(cfg.baseUrl)) throw new CutoutError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
      if (input.width * input.height > MATTE_MAX_PIXELS) throw new CutoutError('too_large', `画像が大きすぎます（${MATTE_MAX_PIXELS / 10_000} 万画素まで）`);
      const png = await codec.encode(input);
      const { mask: blob, info } = await matte(png, { baseUrl: cfg.baseUrl, signal });
      let mask: Mask;
      try {
        mask = await codec.decodeMask(blob);
      } catch {
        throw new CutoutError('engine_failed', '切り抜きの結果を読めませんでした');
      }
      if (mask.width !== input.width || mask.height !== input.height) {
        throw new CutoutError('engine_failed', `AI の結果の大きさが合いません（${mask.width}×${mask.height}）`);
      }
      return { mask, info };
    } catch (e) {
      throw toCutoutError(e, signal);
    }
  };
}
