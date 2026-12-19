// AI サーバ（SAM 2.1）のクライアント（Phase 6・契約 §3.7・§4）。src/cutout/client.ts と同じ作り。DOM なし（Node の fetch でも動く）。
// 画像を外へ送らないため、接続先は 127.0.0.1 / localhost の http だけ受け付ける。
import { isLocalAiUrl, type JobStatus } from '../restore/client.ts';
import { PartsError, type SegmentInfo, type SegmentPrompt, type SegmentSession } from './types.ts';

export interface AiOpts {
  baseUrl: string;
  signal?: AbortSignal;
  /** 進み具合。fraction は 0..1（無ければ未定）。 */
  onProgress?: (text: string, fraction?: number) => void;
  /** 試験用: fetch の差し替え。 */
  fetch?: typeof fetch;
  /** 1 回の長い待ちの秒数（サーバ上限 10）。 */
  waitSeconds?: number;
  /** ジョブ全体の上限（ms・既定 10 分）。 */
  timeoutMs?: number;
  /** 一時的な失敗のやり直しの前の待ち（ms・既定 400 × 回数）。 */
  retryDelayMs?: number;
  /** 待ちの問い合わせ 1 回の時間切れ（ms・既定 (waitSeconds + 5) 秒）。 */
  pollTimeoutMs?: number;
}

export interface ModelEntry {
  id: string;
  title: string;
  purpose: string;
  license: string;
  source: string;
  bytes: number;
  installed: boolean;
  active: boolean;
  files: { name: string; bytes: number; present: boolean }[];
}

/** サーバ側の失敗コード（サーバの error.code か、通信の失敗）。 */
class ServerFail extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const cancelled = () => new PartsError('cancelled', '中止しました');

function toPartsError(e: unknown, signal?: AbortSignal): PartsError {
  if (e instanceof PartsError) return e;
  if (signal?.aborted) return cancelled();
  if (e instanceof ServerFail) {
    switch (e.code) {
      case 'canceled': case 'cancelled': return cancelled();
      case 'too_large': return new PartsError('too_large', e.message);
      case 'model_missing': return new PartsError('model_missing', e.message);
      case 'install_busy': return new PartsError('install_busy', e.message);
      case 'queue_full': return new PartsError('busy', e.message);
      case 'session_expired': return new PartsError('session_expired', e.message);
      case 'job_failed': case 'engine_failed': case 'internal': case 'bad_params': case 'unsupported':
      case 'checksum_mismatch': case 'download_failed': case 'disk_full': case 'bad_request':
        return new PartsError('engine_failed', e.message);
      // unreachable / timeout / bad_server / engine_missing / queue_full / forbidden_origin / gpu_busy / http_*（404 = segment の無い古いサーバ）
      default: return new PartsError('ai_unavailable', e.message);
    }
  }
  if (e instanceof RangeError) return new PartsError('too_large', e.message);
  return new PartsError('engine_failed', e instanceof Error ? e.message : String(e));
}

function errorFrom(status: number, body: unknown): ServerFail {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (e && typeof e.code === 'string') return new ServerFail(e.code, e.message || `AI サーバのエラー (${e.code})`);
  if (status === 409) return new ServerFail('install_busy', '別のモデルを入れている途中です');
  if (status === 404) return new ServerFail('http_404', 'AI サーバが古いようです（パーツ分けの口がありません）');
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

function errorText(e: unknown, fallback: string): string {
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object' && 'message' in e && (e as { message: unknown }).message) return String((e as { message: unknown }).message);
  return fallback;
}

function parseInfo<T extends object>(header: string | null): Partial<T> {
  if (!header) return {};
  try {
    const j = JSON.parse(header) as unknown;
    return j && typeof j === 'object' ? (j as Partial<T>) : {};
  } catch {
    return {};
  }
}

/** 1 つの接続（接続先・fetch・中止・時間切れをまとめて持つ）。 */
class Conn {
  readonly base: string;
  readonly signal?: AbortSignal;
  readonly wait: number;
  readonly deadline: number;
  readonly timeoutMs: number;
  readonly retryDelay: number;
  readonly pollTimeout: number;
  readonly o: AiOpts;
  private readonly f: typeof fetch;
  constructor(o: AiOpts) {
    this.o = o;
    if (!isLocalAiUrl(o.baseUrl)) throw new PartsError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.signal = o.signal;
    this.wait = Math.min(10, Math.max(0, o.waitSeconds ?? 5));
    this.timeoutMs = o.timeoutMs ?? 600_000;
    this.deadline = Date.now() + this.timeoutMs;
    this.retryDelay = o.retryDelayMs ?? 400;
    this.pollTimeout = o.pollTimeoutMs ?? (this.wait + 5) * 1000;
    const impl = o.fetch ?? globalThis.fetch;
    this.f = (input, init) => impl(input, init);
    if (o.signal?.aborted) throw cancelled();
  }

  async call(path: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs?: number): Promise<Response> {
    const sig = timeoutMs ? (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)) : signal;
    try {
      return await this.f(`${this.base}${path}`, { ...init, signal: sig });
    } catch (e) {
      throw mapFetchError(e, signal);
    }
  }

  deleteJob(jobId: string): void {
    this.f(`${this.base}/api/jobs/${jobId}`, { method: 'DELETE', signal: AbortSignal.timeout(3000) }).catch(() => {});
  }

  async request<T>(fn: () => Promise<T>, retryable: (e: unknown) => boolean): Promise<T> {
    for (let n = 0; ; n++) {
      try {
        return await fn();
      } catch (e) {
        if (n >= MAX_RETRY || !retryable(e) || Date.now() > this.deadline) throw e;
        await sleep(this.retryDelay * (n + 1), this.signal);
      }
    }
  }

  /** job を投げる。中止されたら、job の id が分かった時点で DELETE する（POST 自体は中止の信号を付けずに送る）。 */
  async startJob(path: string, init: RequestInit): Promise<string> {
    const post = (async (): Promise<string> => {
      const res = await this.call(path, init, undefined, this.timeoutMs);
      const body = await readJson(res);
      if (!res.ok) throw errorFrom(res.status, body);
      const id = (body as { job_id?: string } | null)?.job_id;
      if (!id) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
      return id;
    })();
    post.catch(() => {});
    const signal = this.signal;
    if (!signal) return post;
    let on!: () => void;
    const aborted = new Promise<never>((_res, rej) => { on = () => rej(cancelled()); signal.addEventListener('abort', on, { once: true }); });
    try {
      return await Promise.race([post, aborted]);
    } catch (e) {
      if (signal.aborted) post.then((id) => this.deleteJob(id), () => {});
      throw e;
    } finally {
      signal.removeEventListener('abort', on);
    }
  }

  /** job が終わるまで待ち、結果の Response を返す。 */
  async finishJob(jobId: string, failText: string): Promise<Response>;
  async finishJob(jobId: string, failText: string, withResult: false): Promise<null>;
  async finishJob(jobId: string, failText: string, withResult = true): Promise<Response | null> {
    let serverDone = false;
    try {
      let last = '';
      for (;;) {
        if (Date.now() > this.deadline) throw new ServerFail('timeout', 'AI の処理が時間内に終わりませんでした');
        const job = await this.request(async () => {
          const r = await this.call(`/api/jobs/${jobId}?wait=${this.wait}`, {}, this.signal, this.pollTimeout);
          const j = await readJson(r, this.signal);
          if (!r.ok) throw errorFrom(r.status, j);
          return j as JobStatus;
        }, transient);
        const frac = typeof job.progress === 'number' && Number.isFinite(job.progress) ? Math.max(0, Math.min(1, job.progress)) : undefined;
        const key = `${job.state}|${job.stage}|${job.progress}`;
        if (key !== last) {
          last = key;
          this.o.onProgress?.(job.stage || job.state, frac);
        }
        if (job.state === 'error') {
          serverDone = true;
          const e = job.error;
          const code = e && typeof e === 'object' && typeof e.code === 'string' ? e.code : 'job_failed';
          throw new ServerFail(code, errorText(e, failText));
        }
        if (job.state === 'canceled') { serverDone = true; throw new ServerFail('canceled', '中止しました'); }
        if (job.state === 'done') {
          serverDone = true; // 結果の受け取りで失敗しても、ジョブは終わっている
          if (!withResult) return null;
          return await this.request(async () => {
            const rr = await this.call(`/api/jobs/${jobId}/result`, {}, this.signal, this.pollTimeout);
            if (!rr.ok) throw errorFrom(rr.status, await readJson(rr, this.signal));
            return rr;
          }, (e) => transient(e) || (e instanceof ServerFail && e.code === 'not_ready'));
        }
      }
    } catch (e) {
      if (!serverDone) this.deleteJob(jobId);
      throw e;
    }
  }
}

async function blobOf(res: Response, signal?: AbortSignal): Promise<Blob> {
  try {
    return await res.blob();
  } catch (e) {
    throw mapFetchError(e, signal, '接続できません（結果の受け取りが途中で切れました）');
  }
}

/** 画像（PNG）を送って、AI の準備（画像の特徴をサーバが覚える）をする。 */
export async function openSession(png: Blob, o: AiOpts): Promise<SegmentSession> {
  try {
    const c = new Conn(o);
    const form = new FormData();
    form.append('image', png, 'input.png');
    const id = await c.startJob('/api/segment/session', { method: 'POST', body: form });
    const res = await c.finishJob(id, 'AI の準備に失敗しました');
    const j = (await readJson(res, o.signal)) as { session?: unknown; width?: unknown; height?: unknown; engine?: unknown; ms?: unknown } | null;
    if (!j || typeof j.session !== 'string' || typeof j.width !== 'number' || typeof j.height !== 'number') throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
    return { id: j.session, width: j.width, height: j.height, engine: typeof j.engine === 'string' ? j.engine : 'sam2.1', ms: typeof j.ms === 'number' && Number.isFinite(j.ms) ? j.ms : 0 };
  } catch (e) {
    throw toPartsError(e, o.signal);
  }
}

/** サーバの choices・choice を整える。無い・壊れていれば「選べるのは 1 つ」。 */
function choiceOf(choices: unknown, choice: unknown): { choices: number; choice: number } {
  const n = typeof choices === 'number' && Number.isInteger(choices) && choices >= 1 && choices <= 16 ? choices : 1;
  const c = typeof choice === 'number' && Number.isInteger(choice) && choice >= 0 && choice < n ? choice : 0;
  return { choices: n, choice: c };
}

/** クリック・箱で指した所のマスク（8bit グレーの PNG・255 = 選んだ所）を返す。速いので列は待たない。 */
export async function predict(session: SegmentSession, prompt: SegmentPrompt, o: AiOpts): Promise<{ mask: Blob; info: SegmentInfo }> {
  try {
    const c = new Conn(o);
    const body: Record<string, unknown> & { points: unknown[]; box: unknown } = {
      session: session.id,
      points: prompt.points.map((p) => [Math.round(p.x), Math.round(p.y), p.positive ? 1 : 0]),
      box: prompt.box ? [Math.round(prompt.box.x0), Math.round(prompt.box.y0), Math.round(prompt.box.x1), Math.round(prompt.box.y1)] : null,
    };
    if (typeof prompt.choice === 'number') body.choice = Math.max(0, Math.round(prompt.choice));     // 省けば null（サーバが自信の最大を選ぶ）
    if (body.points.length === 0 && !body.box) throw new PartsError('engine_failed', '点か箱を指してください');
    const res = await c.request(async () => {
      const r = await c.call('/api/segment/predict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, o.signal, 60_000);
      if (!r.ok) throw errorFrom(r.status, await readJson(r, o.signal));
      return r;
    }, transient);
    const info = parseInfo<{ engine: string; device: string; ms: number; score: number; choices: number; choice: number }>(res.headers.get('x-assetmaker-info'));
    const mask = await blobOf(res, o.signal);
    return {
      mask,
      info: {
        engine: typeof info.engine === 'string' ? info.engine : 'sam2.1',
        device: info.device === 'gpu' ? 'gpu' : 'cpu',
        ms: typeof info.ms === 'number' && Number.isFinite(info.ms) ? info.ms : 0,
        score: typeof info.score === 'number' && Number.isFinite(info.score) ? info.score : null,
        ...choiceOf(info.choices, info.choice),
      },
    };
  } catch (e) {
    throw toPartsError(e, o.signal);
  }
}

/** 格子の点から候補を出す。labels = 8bit の番号の絵（0 = なし・1..N = 候補・面積の大きい順）。 */
export async function autoSegment(session: SegmentSession, max: number, o: AiOpts): Promise<{ labels: Blob; count: number }> {
  try {
    const c = new Conn(o);
    const m = Math.max(2, Math.min(24, Math.floor(max)));
    const id = await c.startJob('/api/segment/auto', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: session.id, max: m }) });
    const res = await c.finishJob(id, 'AI の候補出しに失敗しました');
    const info = parseInfo<{ count: number }>(res.headers.get('x-assetmaker-info'));
    const labels = await blobOf(res, o.signal);
    return { labels, count: typeof info.count === 'number' && Number.isFinite(info.count) ? info.count : 0 };
  } catch (e) {
    throw toPartsError(e, o.signal);
  }
}

function toEntry(m: unknown): ModelEntry | null {
  if (!m || typeof m !== 'object') return null;
  const r = m as Record<string, unknown>;
  if (typeof r.id !== 'string') return null;
  const files = Array.isArray(r.files)
    ? r.files.flatMap((f) => {
      const x = f as { name?: unknown; bytes?: unknown; present?: unknown };
      return typeof x?.name === 'string' ? [{ name: x.name, bytes: typeof x.bytes === 'number' ? x.bytes : 0, present: x.present === true }] : [];
    })
    : [];
  return {
    id: r.id,
    title: typeof r.title === 'string' ? r.title : r.id,
    purpose: typeof r.purpose === 'string' ? r.purpose : '',
    license: typeof r.license === 'string' ? r.license : '',
    source: typeof r.source === 'string' ? r.source : '',
    bytes: typeof r.bytes === 'number' ? r.bytes : files.reduce((a, f) => a + f.bytes, 0),
    installed: r.installed === true,
    active: r.active === true,
    files,
  };
}

/** 入れられるモデルの一覧。 */
export async function listModels(o: AiOpts): Promise<ModelEntry[]> {
  try {
    const c = new Conn(o);
    const res = await c.request(async () => {
      const r = await c.call('/api/models', {}, o.signal, c.pollTimeout);
      const j = await readJson(r, o.signal);
      if (!r.ok) throw errorFrom(r.status, j);
      return j;
    }, transient);
    const list = (res as { models?: unknown } | null)?.models;
    if (!Array.isArray(list)) throw new ServerFail('bad_server', 'AI サーバの応答が読めません');
    return list.map(toEntry).filter((e): e is ModelEntry => e !== null);
  } catch (e) {
    throw toPartsError(e, o.signal);
  }
}

/** モデルを入れる（サーバが決まった URL から取り、sha256 を確かめる）。進み具合は onProgress（「120 / 184 MB」と割合）。 */
export async function installModel(id: string, o: AiOpts): Promise<void> {
  try {
    const c = new Conn(o);
    const jobId = await c.startJob(`/api/models/${encodeURIComponent(id)}/install`, { method: 'POST' });
    await c.finishJob(jobId, 'モデルを入れられませんでした', false);
  } catch (e) {
    throw toPartsError(e, o.signal);
  }
}
