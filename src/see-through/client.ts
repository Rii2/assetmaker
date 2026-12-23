// AI サーバの自動パーツ分け（/api/autosplit）の口。DOM なし（Node の fetch でも動く）。契約: docs/assetmaker/autosplit-contract.md §6・§7。
import { AiJobError, runAiJob, type AiJobOptions } from '../ai/job-client.ts';
import { aiDownText, aiAllowed, isLocalAiUrl } from '../restore/client.ts';

export interface AutosplitHealth { available: boolean; reason: string | null; needMb: number; timeoutSec: number }
export type GpuPhase = 'idle' | 'freeing' | 'paused' | 'restoring' | 'restored' | 'restore_failed';
export interface GpuYieldItem { app: string; name: string; mb: number | null; state: string }
/** GPU を空けている様子（サーバの gpu_yield.GpuYield.status）。 */
export interface GpuYieldStatus { phase: GpuPhase; items: GpuYieldItem[]; beforeMb: number | null; afterMb: number | null }
/** 始める前の様子: 今の空きと、足りないときに下ろす物。 */
export interface GpuPlan { present: boolean; freeMb: number; needMb: number; freeGpu: boolean; oracleBusy: boolean; loaded: { app: string; name: string; mb: number | null }[]; status: GpuYieldStatus }

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const PHASES: readonly GpuPhase[] = ['idle', 'freeing', 'paused', 'restoring', 'restored', 'restore_failed'];

export function parseYield(v: unknown): GpuYieldStatus {
  const o = obj(v);
  return {
    phase: PHASES.includes(o.phase as GpuPhase) ? (o.phase as GpuPhase) : 'idle',
    items: list(o.items).map((i) => ({ app: String(i.app ?? ''), name: String(i.name ?? ''), mb: numOrNull(i.mb), state: String(i.state ?? '') })),
    beforeMb: numOrNull(o.before_mb), afterMb: numOrNull(o.after_mb),
  };
}

async function getJson(url: string, f: typeof fetch, ms: number): Promise<Record<string, unknown> | null> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(ms) });
    return r.ok ? obj(await r.json()) : null;
  } catch { return null; }
}
const baseOf = (u: string): string => u.replace(/\/+$/, '');

/** 使えるか。届かない = reason 'unreachable'・この口の無い古いサーバ = 'old_server'。 */
export async function autosplitHealth(baseUrl: string, f: typeof fetch = (i, o) => fetch(i, o)): Promise<AutosplitHealth> {
  const off = (reason: string): AutosplitHealth => ({ available: false, reason, needMb: 9000, timeoutSec: 3600 });
  if (!isLocalAiUrl(baseUrl) || !aiAllowed()) return off('unreachable');
  const h = await getJson(`${baseOf(baseUrl)}/api/health`, f, 6000);
  if (!h) return off('unreachable');
  if (!h.autosplit) return off('old_server');
  const a = obj(h.autosplit);
  return { available: a.available === true, reason: typeof a.reason === 'string' ? a.reason : null, needMb: num(a.need_mb, 9000), timeoutSec: num(a.timeout, 3600) };
}
export async function gpuPlan(baseUrl: string, f: typeof fetch = (i, o) => fetch(i, o)): Promise<GpuPlan | null> {
  if (!isLocalAiUrl(baseUrl)) return null;
  const g = await getJson(`${baseOf(baseUrl)}/api/autosplit/gpu`, f, 15_000);
  if (!g) return null;
  return {
    present: g.present === true, freeMb: num(g.free_mb, 0), needMb: num(g.need_mb, 9000), freeGpu: g.free_gpu !== false, oracleBusy: g.oracle_busy === true,
    loaded: list(g.loaded).map((i) => ({ app: String(i.app ?? ''), name: String(i.name ?? ''), mb: numOrNull(i.mb) })), status: parseYield(g.yield),
  };
}

export type SplitQuality = 'standard' | 'light';
export const SPLIT_QUALITY: Readonly<Record<SplitQuality, { resolution: number; steps: number }>> = {
  standard: { resolution: 1280, steps: 30 },
  light: { resolution: 1024, steps: 20 },
};

export interface AutosplitResult { psd: ArrayBuffer; /** 同じ並びの奥行き（グレー）の PSD。無いこともある。 */ depth: ArrayBuffer | null; ms: number }
export interface AutosplitOptions extends Omit<AiJobOptions, 'timeoutMs' | 'onJob'> { quality: SplitQuality; timeoutSec: number; onGpu?: (s: GpuYieldStatus) => void }

export async function runAutosplit(png: Blob, o: AutosplitOptions): Promise<AutosplitResult> {
  const form = new FormData();
  form.append('image', png, 'input.png');
  form.append('params', JSON.stringify({ ...SPLIT_QUALITY[o.quality], free_gpu: true }));
  // 前の仕事の順番待ちと、GPU を空ける時間も待てるように、サーバの上限より 20 分長く待つ
  const r = await runAiJob('/api/autosplit', form, { ...o, timeoutMs: (o.timeoutSec + 1200) * 1000, onJob: (j) => { if (j.gpu) o.onGpu?.(parseYield(j.gpu)); } });
  const psd = await r.blob.arrayBuffer();
  if (new TextDecoder('latin1').decode(psd.slice(0, 4)) !== '8BPS') throw new AiJobError('engine_failed', 'AI サーバの結果（PSD）が読めません');
  let depth: ArrayBuffer | null = null;
  if (Array.isArray(r.info.parts) && r.info.parts.includes('depth')) {
    try {
      const d = await (o.fetch ?? fetch)(`${baseOf(o.baseUrl)}/api/jobs/${r.jobId}/result?part=depth`, { signal: o.signal });
      if (d.ok) depth = await d.arrayBuffer();
    } catch { /* 奥行きは添え物。無くても続ける */ }
  }
  return { psd, depth, ms: num(r.info.ms, 0) };
}

// ---- 画面の文 ------------------------------------------------------------------------------

export const gb = (mb: number): string => `${(mb / 1000).toFixed(1)}GB`;

export function unavailableText(reason: string | null): string {
  if (reason === 'unreachable') return aiDownText('AI サーバに届きません。ai-server を起こしてください');
  if (reason === 'old_server') return 'AI サーバが古いので、この機能がありません。アセットメーカーを起動し直してください';
  return reason || 'この PC では使えません';
}

/** 始める前の GPU の説明。stop = 下ろす物の一覧。enough = このまま始められる見込み。 */
export function planText(p: GpuPlan): { text: string; stop: GpuPlan['loaded']; enough: boolean } {
  if (!p.present) return { text: 'NVIDIA の GPU が見つかりません', stop: [], enough: false };
  if (p.oracleBusy) return { text: 'Oracle が GPU を使っています。終わってから始めてください', stop: [], enough: false };
  if (p.freeMb >= p.needMb) return { text: `GPU の空きは ${gb(p.freeMb)} で、足りています`, stop: [], enough: true };
  const head = `GPU の空きが ${gb(p.freeMb)} で、${gb(p.needMb)} に足りません`;
  if (!p.freeGpu || p.loaded.length === 0) return { text: `${head}。ほかに GPU を使うアプリを閉じてください`, stop: [], enough: false };
  const after = p.freeMb + p.loaded.reduce((n, i) => n + (i.mb ?? 0), 0);
  const known = p.loaded.every((i) => i.mb !== null);
  if (known && after < p.needMb * 0.95) return { text: `${head}。下の物を止めても ${gb(after)} ほどなので、ほかに GPU を使うアプリも閉じてください`, stop: p.loaded, enough: false };
  return { text: `${head}。分けている間だけ次を止めて、終わったら元に戻します`, stop: p.loaded, enough: true };
}

const STATE_TEXT: Readonly<Record<string, string>> = {
  stopping: '止めています…', paused: '止めました', stop_failed: '止められませんでした', restoring: '戻しています…', restored: '戻しました',
  restore_failed: '戻せませんでした', closed: '閉じられていました',
};
export const itemStateText = (s: string): string => STATE_TEXT[s] ?? '';

/** 今の様子の 1 行。止めた物が無ければ null。 */
export function yieldText(s: GpuYieldStatus): string | null {
  if (s.phase === 'idle' || s.items.length === 0) return null;
  const from = s.beforeMb !== null && s.afterMb !== null ? `（GPU の空き ${gb(s.beforeMb)} → ${gb(s.afterMb)}）` : '';
  switch (s.phase) {
    case 'freeing': return 'GPU を空けるため、次を止めています';
    case 'paused': return `分けている間だけ、次を止めています${from}`;
    case 'restoring': return '止めた物を元に戻しています';
    case 'restored': return '止めた物を元に戻しました';
    default: return '戻せなかった物があります。次に使うときに自動で載ります';
  }
}
/** もう変わらない様子か（見に行くのをやめてよい）。 */
export const yieldSettled = (s: GpuYieldStatus): boolean => s.phase === 'idle' || s.phase === 'restored' || s.phase === 'restore_failed';
