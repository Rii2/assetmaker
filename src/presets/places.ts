// 名前付きプリセットの「中身」（02 復元・03 切り抜き・04 ベクター）。契約 §3.2。
// DOM を触らない（Node の試験から読める）。sanitize は「知らない鍵は捨て、範囲の外は各ワークスペースの今の正し方で丸める」。
import type { ColorProtect, QuantizerId, VectorizeOptions } from '../core/types.ts';
import { sanitizeColors, sanitizeProtect, sanitizeQuantizer, protectCount } from '../color/ui-model.ts';
import { normalizeSettings, type CutoutSettings } from '../cutout/state.ts';
import { sanitizeVecopt, type VecoptSettings } from '../vecopt/model.ts';
import type { Denoise, Device, FinishParams, RestoreMode, RestoreParams } from '../restore/types.ts';

export type PresetPlaceId = 'restore' | 'cutout' | 'vector';
export const PRESET_KEYS: Record<PresetPlaceId, string> = {
  restore: 'assetmaker.presets.restore',
  cutout: 'assetmaker.presets.cutout',
  vector: 'assetmaker.presets.vector',
};
export const PRESET_PLACE_LABEL: Record<PresetPlaceId, string> = { restore: '復元', cutout: '切り抜き', vector: 'ベクター' };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const nb = (s: string): string => s.replace(/(?<=\d) (?=\S)/g, ' ').replace(/(?<=\S) (?=\d)/g, ' ');

// ---- 02 復元 -----------------------------------------------------------------------------------
export interface RestorePresetValue {
  params: RestoreParams;
  finish: FinishParams;
}
export const RESTORE_MODES: RestoreMode[] = ['illustration', 'anime', 'general', 'pixel'];
export const RESTORE_MODE_NAMES: Record<RestoreMode, string> = { illustration: 'イラスト', anime: 'アニメ', general: '写真・一般', pixel: 'ドット絵' };
const RESTORE_PIXEL_SCALES = [2, 3, 4, 6, 8];
const RESTORE_DENOISE: Denoise[] = ['conservative', 'none', 'denoise1', 'denoise2', 'denoise3'];
const RESTORE_DEVICES: Device[] = ['auto', 'gpu', 'cpu', 'browser'];

export function sanitizeRestorePreset(raw: unknown): RestorePresetValue | null {
  if (!isObj(raw) || !isObj(raw.params)) return null;
  const p = raw.params;
  const f = isObj(raw.finish) ? raw.finish : {};
  if (!RESTORE_MODES.includes(p.mode as RestoreMode)) return null;
  const mode = p.mode as RestoreMode;
  let scale = fin(p.scale) ? Math.round(p.scale) : 2;
  if (mode === 'pixel') scale = RESTORE_PIXEL_SCALES.reduce((a, b) => (Math.abs(b - scale) < Math.abs(a - scale) ? b : a), RESTORE_PIXEL_SCALES[0]);
  else scale = clamp(scale, 2, 4);
  const model = typeof p.model === 'string' && p.model.length > 0 && p.model.length <= 120 ? p.model : null;
  const pct = (v: unknown, d: number) => (fin(v) ? Math.round(clamp(v, 0, 1) * 100) / 100 : d);
  return {
    params: {
      mode,
      scale,
      denoise: RESTORE_DENOISE.includes(p.denoise as Denoise) ? (p.denoise as Denoise) : 'conservative',
      device: RESTORE_DEVICES.includes(p.device as Device) ? (p.device as Device) : 'auto',
      model,
    },
    finish: { strength: pct(f.strength, 0.7), colorLock: typeof f.colorLock === 'boolean' ? f.colorLock : true, sharpen: pct(f.sharpen, 0) },
  };
}
export function summarizeRestore(v: RestorePresetValue): string {
  const head = `${RESTORE_MODE_NAMES[v.params.mode]} ${v.params.scale}×`;
  return nb(v.params.mode === 'pixel' ? head : `${head} · 強さ ${Math.round(v.finish.strength * 100)}%`);
}

// ---- 03 切り抜き -------------------------------------------------------------------------------
/** 方法とその設定・線画の設定（筆のあと・適用済みの結果・下地・ブラシは入れない）。 */
export type CutoutPresetValue = Pick<CutoutSettings, 'task' | 'method' | 'border' | 'pick' | 'refine' | 'line'>;

export function cutoutPresetOf(s: CutoutSettings): CutoutPresetValue {
  const line = { ...s.line };
  delete line.lightExact;
  delete line.widthExact;
  return structuredClone({ task: s.task, method: s.method, border: s.border, pick: s.pick, refine: s.refine, line });
}
export function sanitizeCutoutPreset(raw: unknown): CutoutPresetValue | null {
  if (!isObj(raw)) return null;
  return cutoutPresetOf(normalizeSettings({ task: raw.task, method: raw.method, border: raw.border, pick: raw.pick, refine: raw.refine, line: raw.line }));
}
const SOURCE_NAMES = { inner: '内側', outer: '外側', both: '両方' } as const;
export function summarizeCutout(v: CutoutPresetValue): string {
  if (v.task === 'line') return `線画 · ${SOURCE_NAMES[v.line.source]}`;
  if (v.method === 'ai') return '背景 · AI';
  if (v.method === 'pick') return nb(`色を選ぶ · 範囲 ${v.pick.tolerance}`);
  return nb(`縁の色 · 範囲 ${v.border.tolerance}`);
}

// ---- 04 ベクター -------------------------------------------------------------------------------
export const VECTOR_PRESET_IDS = ['auto', 'logo', 'lineart', 'illustration', 'photo'] as const;
export const VECTOR_PRESET_NAMES: Record<string, string> = { auto: '自動', logo: 'ロゴ', lineart: '線画・文字', illustration: 'イラスト', photo: '写真' };
export interface VectorPresetValue {
  opts: Pick<VectorizeOptions, 'upscale' | 'denoise' | 'colors' | 'speckle' | 'smoothness' | 'cornerAngle' | 'layering' | 'removeBackground'> & {
    quantizer?: QuantizerId;
    protect?: ColorProtect;
  };
  method: 'classic' | 'ai';
  gapFiller: boolean;
  /** 組み込みの 5 個のどれか（手で変えたあとは ''）。 */
  preset: string;
  /** 当てていたパレットの名前（色そのものは持たない。当てる時に無ければ固定を外す）。 */
  palette?: string;
  optimize: { on: boolean; preset: VecoptSettings['preset']; opts: VecoptSettings['opts'] };
}
export function sanitizeVectorPreset(raw: unknown): VectorPresetValue | null {
  if (!isObj(raw) || !isObj(raw.opts)) return null;
  const o = raw.opts;
  const num = (v: unknown, lo: number, hi: number, d: number, step = 0) => {
    if (!fin(v)) return d;
    const c = clamp(v, lo, hi);
    return step ? Math.round(c / step) * step : c;
  };
  const quantizer = sanitizeQuantizer(o.quantizer);
  const protect = sanitizeProtect(o.protect);
  const opts: VectorPresetValue['opts'] = {
    upscale: [0, 1, 2, 4].includes(o.upscale as number) ? (o.upscale as number) : 0,
    denoise: o.denoise === true,
    colors: sanitizeColors(o.colors),
    speckle: Math.round(num(o.speckle, 0, 60, 1)),
    smoothness: Math.round(num(o.smoothness, 0.2, 3, 0.5) * 100) / 100,
    cornerAngle: num(o.cornerAngle, 90, 170, 130, 5),
    layering: o.layering === 'cutouts' ? 'cutouts' : 'stacked',
    removeBackground: o.removeBackground === true,
    ...(quantizer !== 'kmeans' ? { quantizer } : {}),
    ...(protectCount(protect) ? { protect } : {}),
  };
  const v = sanitizeVecopt(isObj(raw.optimize) ? raw.optimize : null);
  const palette = typeof raw.palette === 'string' && raw.palette.trim() ? raw.palette.trim().slice(0, 60) : undefined;
  return {
    opts,
    method: raw.method === 'ai' ? 'ai' : 'classic',
    gapFiller: raw.gapFiller === true,
    preset: typeof raw.preset === 'string' && (VECTOR_PRESET_IDS as readonly string[]).includes(raw.preset) ? raw.preset : '',
    ...(palette ? { palette } : {}),
    optimize: { on: v.on, preset: v.preset, opts: v.opts },
  };
}
export function summarizeVector(v: VectorPresetValue): string {
  const parts = [VECTOR_PRESET_NAMES[v.preset] ?? 'カスタム', v.opts.colors ? `${v.opts.colors} 色` : '色 自動'];
  if (v.optimize.on) parts.push('最適化');
  return nb(parts.join(' · '));
}
