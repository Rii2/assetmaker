// Real-ESRGAN（既定の AI）は GPU でしか動かない（この PC の ncnn は CPU で動かない）。Oracle が GPU を使用中・空きが足りない時、
// Real-CUGAN には黙って落とさない（ライセンスが理由で既定から外した・docs/assetmaker/top3-contract.md §3）。理由を出して、
// 利用者が選んだ時だけ Real-CUGAN（CPU）に切り替える。DOM なし（Node の試験でも動く）。
import { scaleLimitProblem } from '../restore/panel-state.ts';
import { MAX_OUTPUT_PX, type RestoreParams } from '../restore/types.ts';

/** 復元・AI でくっきり・AI 拡大で GPU が使えない時の理由（画面にそのまま出す）。 */
export const GPU_SHORTFALL_REASON = 'GPU が使えないため Real-ESRGAN で復元できません（Oracle が使用中・空き不足）';
/** 1 回だけ Real-CUGAN（CPU）で流すボタンの文。 */
export const CUGAN_BUTTON = 'Real-CUGAN（CPU）で復元する';
/** レイヤーの「AI でくっきり」で、種類を替える道を添えた文。 */
export const LAYER_GPU_SHORTFALL = 'GPU が使えないため Real-ESRGAN で処理できません（Oracle が使用中・空き不足）。待つか、種類を「イラスト」（Real-CUGAN・CPU）に切り替えてください';
/** PSD の AI 拡大が補間に落ちた時の警告。 */
export const PSD_GPU_SHORTFALL = 'GPU が使えないため Real-ESRGAN で拡大できず、補間で拡大しました（Oracle が使用中・空き不足）。空いてからもう一度書き出すと AI で拡大します';

/** GPU でしか動かない AI（Real-ESRGAN）のモードか。 */
export const isGpuOnlyMode = (mode: string): boolean => mode === 'anime' || mode === 'general';

/** 失敗が GPU の使用中・空き不足か（restore の AiError・LayerOpError・BatchError は gpu_busy。AiJobError は message が元の文）。 */
export const isGpuShortfall = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'gpu_busy';

interface HealthLike {
  gpu: { present: boolean; free_mb: number; lane: { busy: boolean } };
  modes: Record<string, { available: boolean; devices: string[]; scales: number[]; native_scale?: Record<string, number> } | undefined>;
  limits?: { max_output_px: number; max_engine_px?: number };
}

/** 押す前に分かる GPU 不足（health から）。Real-ESRGAN のモードで、GPU があるのに Oracle が使用中か空きが足りない時だけ。 */
export function gpuShortfallBeforeRun(hl: HealthLike | null, p: Pick<RestoreParams, 'mode' | 'device'>, minFreeMb = 350): boolean {
  if (!hl || !isGpuOnlyMode(p.mode) || p.device === 'browser' || p.device === 'cpu') return false;
  return hl.gpu.present && (hl.gpu.lane.busy || hl.gpu.free_mb < minFreeMb);
}

/**
 * 「Real-CUGAN（CPU）で復元する」の 1 回分の設定。使えない（Real-CUGAN が無い・CPU で動かない）なら null。
 * 倍率は Real-CUGAN の対応する中で今の倍率以下の最大（無ければ最小）。設定の既定は変えない。
 */
export function cuganCpuParams(hl: HealthLike | null, p: RestoreParams): RestoreParams | null {
  const m = hl?.modes.illustration;
  if (!m || !m.available || !m.devices.includes('cpu')) return null;
  const scales = m.scales.length ? m.scales : [2, 3, 4];
  const below = scales.filter((s) => s <= p.scale);
  const scale = below.length ? below[below.length - 1] : scales[0];
  return { mode: 'illustration', scale, denoise: 'conservative', device: 'cpu', model: null };
}

/** その 1 回分（cuganCpuParams の戻り）を w×h の絵に掛けられない理由（掛けられるなら null）。今の設定（Real-ESRGAN は中で 4 倍）ではなく、Real-CUGAN の内部倍率で見る。 */
export function cuganCpuProblem(hl: HealthLike | null, alt: RestoreParams, w: number, h: number): string | null {
  return scaleLimitProblem({
    w, h, scale: alt.scale,
    maxOut: Math.min(MAX_OUTPUT_PX, hl?.limits?.max_output_px ?? MAX_OUTPUT_PX),
    maxEngine: hl?.limits?.max_engine_px ?? null,
    native: hl?.modes[alt.mode]?.native_scale?.[String(alt.scale)] ?? null,
  });
}
