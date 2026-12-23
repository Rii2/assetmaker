// セリフの声と口パクの時刻を AI サーバから受け取る（契約 docs/assetmaker/more-contract.md §3）。
// AI サーバは利用者の PC の VOICEVOX 互換エンジン（AivisSpeech / VOICEVOX）へ中継するだけ。DOM を使わない（Node の fetch でも動く）。
// 接続先は 127.0.0.1 / localhost の http だけ受け付ける。
import { aiBaseUrl, isLocalAiUrl } from '../restore/client.ts';
import type { Phone, Reading } from '../voice/types.ts';

export type VoiceErrorCode = 'cancelled' | 'ai_unavailable' | 'voice_unavailable' | 'bad_input' | 'failed';
export class VoiceError extends Error {
  readonly code: VoiceErrorCode;
  constructor(code: VoiceErrorCode, message: string) { super(message); this.code = code; this.name = 'VoiceError'; }
}

export interface VoiceStyle { id: number; name: string }
export interface VoiceSpeaker { name: string; styles: VoiceStyle[] }
export interface MouthTag { t: number; tag: 'open' | 'closed' }
/** phones = 音素の並び。timed = false は時刻が分からない（t・d は 0・並びだけ）。古い AI サーバは [] と false。 */
export interface VoiceResult { duration: number; mouth: MouthTag[]; wav: Blob; phones: Phone[]; timed: boolean }

export interface VoiceOptions { baseUrl: string; signal?: AbortSignal; fetch?: typeof fetch; timeoutMs?: number }

export const VOICE_TEXT_MAX = 200;
export const VOICE_SPEED_RANGE: readonly [number, number] = [0.5, 2.0];
export const PHONE_MAX = 4000;

function base(o: VoiceOptions): string {
  if (!isLocalAiUrl(o.baseUrl)) throw new VoiceError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
  return o.baseUrl.replace(/\/+$/, '');
}

async function call(url: string, init: RequestInit, o: VoiceOptions): Promise<unknown> {
  if (o.signal?.aborted) throw new VoiceError('cancelled', '中止しました');
  const f = o.fetch ?? fetch;
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 60_000);
  let res: Response;
  let text: string;
  try {
    res = await f(url, { ...init, signal: ctl.signal });
    text = await res.text();
  } catch {
    if (o.signal?.aborted) throw new VoiceError('cancelled', '中止しました');
    throw new VoiceError('ai_unavailable', 'AI サーバに接続できません（ai-server を起こしてください）');
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
  }
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* 下で扱う */ }
  if (!res.ok) {
    const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
    const msg = e?.message || `AI サーバが ${res.status} を返しました`;
    if (e?.code === 'engine_missing') throw new VoiceError('voice_unavailable', msg);
    if (e?.code === 'bad_params' || e?.code === 'too_large') throw new VoiceError('bad_input', msg);
    // 404 = この口の無い古い AI サーバ
    if (res.status === 404) throw new VoiceError('ai_unavailable', 'AI サーバが古いようです（声の口がありません）。ai-server を新しくしてください');
    throw new VoiceError('failed', msg);
  }
  if (body === null) throw new VoiceError('failed', 'AI サーバの応答が読めません');
  return body;
}

/** 話者の一覧（型が 1 つ以上ある物だけ）。 */
export async function listSpeakers(o: VoiceOptions): Promise<VoiceSpeaker[]> {
  const body = await call(`${base(o)}/api/voice/speakers`, { method: 'GET' }, o);
  const raw = (body as { speakers?: unknown }).speakers;
  const out: VoiceSpeaker[] = [];
  for (const sp of Array.isArray(raw) ? raw : []) {
    if (!sp || typeof sp !== 'object') continue;
    const s = sp as { name?: unknown; styles?: unknown };
    const styles: VoiceStyle[] = [];
    for (const st of Array.isArray(s.styles) ? s.styles : []) {
      const x = st as { id?: unknown; name?: unknown };
      if (Number.isInteger(x?.id) && (x.id as number) >= 0) styles.push({ id: x.id as number, name: String(x.name ?? '').slice(0, 40) });
    }
    if (styles.length) out.push({ name: String(s.name ?? '').slice(0, 40), styles });
  }
  return out;
}

/** 口の印を整える: 0..duration に収め・時刻順・続けて同じ印は 1 つに・最初は 0 秒。 */
export function cleanMouth(raw: unknown, duration: number): MouthTag[] {
  const tags: MouthTag[] = [];
  for (const g of Array.isArray(raw) ? raw : []) {
    const x = g as { t?: unknown; tag?: unknown };
    if (typeof x?.t !== 'number' || !Number.isFinite(x.t) || (x.tag !== 'open' && x.tag !== 'closed')) continue;
    if (x.t < 0 || x.t > duration + 1e-6) continue;
    tags.push({ t: Math.min(duration, x.t), tag: x.tag });
  }
  tags.sort((a, b) => a.t - b.t);
  const out: MouthTag[] = [];
  for (const g of tags) {
    if (out.length && out[out.length - 1].tag === g.tag) continue;
    if (out.length && Math.abs(out[out.length - 1].t - g.t) < 1e-6) { out[out.length - 1] = g; continue; }
    out.push(g);
  }
  if (!out.length || out[0].t > 0) out.unshift({ t: 0, tag: 'closed' });
  return out;
}

/** 音素の並びを整える: 名前は英字 1〜4 文字だけ・時刻は 0 以上の有限な数。timed なら時刻順にして長さの中へ収め、違えば 0 にする。 */
export function cleanPhones(raw: unknown, timed: boolean, duration = Infinity): Phone[] {
  const out: Phone[] = [];
  for (const g of Array.isArray(raw) ? raw : []) {
    if (out.length >= PHONE_MAX) break;
    const x = g as { p?: unknown; t?: unknown; d?: unknown } | null;
    if (typeof x?.p !== 'string' || !/^[A-Za-z]{1,4}$/.test(x.p)) continue;
    if (!timed) { out.push({ p: x.p, t: 0, d: 0 }); continue; }
    if (typeof x.t !== 'number' || typeof x.d !== 'number' || !Number.isFinite(x.t) || !Number.isFinite(x.d) || x.t < 0 || x.d < 0) continue;
    const t = Math.min(x.t, duration);
    out.push({ p: x.p, t, d: Math.min(x.d, duration - t) });
  }
  if (timed) out.sort((a, b) => a.t - b.t);
  return out;
}

function b64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** セリフ → 声（WAV）と口の開け閉めの時刻。 */
export async function synthVoice(p: { text: string; speaker: number; speed: number }, o: VoiceOptions): Promise<VoiceResult> {
  const text = p.text.trim();
  if (!text) throw new VoiceError('bad_input', 'セリフを入れてください');
  if (text.length > VOICE_TEXT_MAX) throw new VoiceError('bad_input', `セリフは ${VOICE_TEXT_MAX} 文字までです`);
  const [lo, hi] = VOICE_SPEED_RANGE;
  const speed = Math.min(hi, Math.max(lo, p.speed));
  const body = await call(`${base(o)}/api/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, speaker: p.speaker, speed }),
  }, o) as { duration?: unknown; mouth?: unknown; wav?: unknown; phones?: unknown; timed?: unknown };
  const duration = typeof body.duration === 'number' && Number.isFinite(body.duration) && body.duration > 0 ? body.duration : NaN;
  if (!Number.isFinite(duration) || typeof body.wav !== 'string') throw new VoiceError('failed', 'AI サーバの応答が読めません');
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = b64ToBytes(body.wav); } catch { throw new VoiceError('failed', 'AI サーバの声が読めません'); }
  const phones = cleanPhones(body.phones, body.timed === true, duration);
  return {
    duration, mouth: cleanMouth(body.mouth, duration), wav: new Blob([bytes], { type: 'audio/wav' }),
    phones, timed: body.timed === true && phones.length > 0,
  };
}

/** セリフ → 読み（音素の並び）。声は作らない。speaker を省くと、エンジンの先頭の話者の読み。 */
export async function readText(text: string, o: Partial<VoiceOptions> & { speaker?: number } = {}): Promise<Reading> {
  const line = text.trim();
  if (!line) throw new VoiceError('bad_input', 'セリフを入れてください');
  if (line.length > VOICE_TEXT_MAX) throw new VoiceError('bad_input', `セリフは ${VOICE_TEXT_MAX} 文字までです`);
  const opts: VoiceOptions = { ...o, baseUrl: o.baseUrl ?? aiBaseUrl() };
  const body = await call(`${base(opts)}/api/voice/reading`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(o.speaker === undefined ? { text: line } : { text: line, speaker: o.speaker }),
  }, opts) as { phones?: unknown };
  if (!Array.isArray(body.phones)) throw new VoiceError('failed', 'AI サーバの応答が読めません');
  return cleanPhones(body.phones, false).map((x) => x.p);
}
