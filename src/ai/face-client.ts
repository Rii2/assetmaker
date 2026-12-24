// 顔を読む相手（AI サーバの /api/face/*・契約 docs/assetmaker/pro-contract.md §2.2）。型は src/rig/live/types.ts。
// 映像は PC の外へ出さないため、接続先は 127.0.0.1 / localhost の http だけ受け付ける。画面の部品は持たない（fetch だけ）。
import { aiAllowed, aiBaseUrl, aiDownText, askAi, isLocalAiUrl } from '../restore/client.ts';
import type { FaceLink, FaceRaw, FaceStatus } from '../rig/live/types.ts';

export type FaceErrorCode = 'ai_offline' | 'unavailable' | 'bad_image' | 'failed' | 'cancelled';
export class FaceError extends Error {
  readonly code: FaceErrorCode;
  constructor(code: FaceErrorCode, message: string) { super(message); this.code = code; this.name = 'FaceError'; }
}

export const FACE_JPEG_MAX = 2 * 1024 * 1024;

export interface FaceLinkOptions { baseUrl?: () => string; fetch?: typeof fetch; timeoutMs?: number }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: number, lo: number, hi: number) => v >= lo && v <= hi;

/** 返事の顔を確かめて FaceRaw にする。形や範囲が違えば null。 */
export function cleanFaceRaw(v: unknown): FaceRaw | null {
  const x = v as { shapes?: unknown; matrix?: unknown; box?: unknown } | null;
  if (!x || typeof x !== 'object' || !x.shapes || typeof x.shapes !== 'object' || Array.isArray(x.shapes)) return null;
  const entries = Object.entries(x.shapes as Record<string, unknown>);
  if (!entries.length || entries.length > 100) return null;
  const shapes: Record<string, number> = {};
  for (const [name, s] of entries) {
    if (!/^[A-Za-z_]{1,40}$/.test(name) || name === '__proto__' || !finite(s)) return null;
    shapes[name] = Math.min(1, Math.max(0, s));
  }
  const m = x.matrix, b = x.box;
  if (!Array.isArray(m) || m.length !== 16 || !m.every((n) => finite(n) && within(n, -1e6, 1e6))) return null;
  if (!Array.isArray(b) || b.length !== 4 || !b.every(finite)) return null;
  const [bx, by, bw, bh] = b as number[];
  // 顔が絵の端にかかると、点は 0〜1 を少し出る
  if (!within(bx, -1, 2) || !within(by, -1, 2) || !within(bw, 0, 3) || !within(bh, 0, 3)) return null;
  return { shapes, matrix: [...(m as number[])], box: [bx, by, bw, bh] };
}

const OFFLINE = 'AI サーバに接続できません（ai-server を起こしてください）';
const UNREADABLE = 'AI サーバの応答が読めません';

function serverError(status: number, body: unknown): FaceError {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  const msg = e?.message || `AI サーバが ${status} を返しました`;
  switch (e?.code) {
    case 'face_unavailable': return new FaceError('unavailable', msg);
    case 'bad_image': case 'too_large': case 'bad_params': return new FaceError('bad_image', msg);
    case 'face_stopped': return new FaceError('cancelled', msg);
    default:
      // 404 = この口の無い古い AI サーバ
      if (status === 404) return new FaceError('unavailable', 'AI サーバが古いようです（顔を読む口がありません）。ai-server を新しくしてください');
      return new FaceError('failed', msg);
  }
}

export function createFaceLink(o: FaceLinkOptions = {}): FaceLink {
  const timeoutMs = o.timeoutMs ?? 30_000;          // 最初の 1 枚は係の起動（20 秒まで）を待つ

  /** 返事の JSON。'busy' = 前の 1 枚を読んでいる途中。 */
  async function call(path: string, init: RequestInit, signal?: AbortSignal): Promise<Record<string, unknown> | 'busy'> {
    const base = (o.baseUrl ?? aiBaseUrl)().replace(/\/+$/, '');
    if (!isLocalAiUrl(base)) throw new FaceError('ai_offline', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
    if (signal?.aborted) throw new FaceError('cancelled', '中止しました');
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    const f = o.fetch ?? fetch;
    let res: Response;
    let text: string;
    try {
      res = await f(`${base}${path}`, { ...init, redirect: 'error', signal: ctl.signal });      // 転送（307 など）に従うと、絵を別の所へ送り直してしまう
      text = await res.text();
    } catch {
      if (signal?.aborted) throw new FaceError('cancelled', '中止しました');
      if (timedOut) throw new FaceError('failed', '顔を読む返事がありません（時間切れ）。もう一度試してください');
      throw new FaceError('ai_offline', aiDownText(OFFLINE));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* 下で扱う */ }
    if (res.status === 429 && (body as { error?: { code?: string } } | null)?.error?.code === 'face_busy') return 'busy';
    if (!res.ok) throw serverError(res.status, body);
    if (!body || typeof body !== 'object') throw new FaceError('failed', UNREADABLE);
    return body as Record<string, unknown>;
  }

  return {
    async status(): Promise<FaceStatus> {
      const b = await call('/api/face/status', { method: 'GET' }).catch((e: unknown) => {
        if (e instanceof FaceError && e.code === 'ai_offline') askAi(); // 押して始めた操作。公開ページでは案内が出る
        throw e;
      });
      if (b === 'busy' || typeof b.available !== 'boolean') throw new FaceError('failed', UNREADABLE);
      return { available: b.available, running: b.running === true, reason: typeof b.reason === 'string' ? b.reason.slice(0, 600) : '' };
    },
    async send(jpeg: Blob, signal?: AbortSignal): Promise<FaceRaw | null | 'busy'> {
      if (jpeg.size > FACE_JPEG_MAX) throw new FaceError('bad_image', '絵が大きすぎます（2MB まで）。縮めて送ってください');
      const b = await call('/api/face/frame', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg }, signal);
      if (b === 'busy') return 'busy';
      if (b.face === null) return null;
      const face = cleanFaceRaw(b.face);
      if (!face) throw new FaceError('failed', UNREADABLE);
      return face;
    },
    /** AI サーバに届かない時と、顔の口の無い古いサーバの時は、何もしない（止める係が居ない）。 */
    async stop(): Promise<void> {
      if (!aiAllowed()) return; // 公開ページで、まだ見に行っていない
      try { await call('/api/face/stop', { method: 'POST' }); } catch (e) {
        if (!(e instanceof FaceError && (e.code === 'ai_offline' || e.code === 'unavailable'))) throw e;
      }
    },
  };
}
