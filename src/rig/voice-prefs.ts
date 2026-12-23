// 口の動かし方と、覚えた声の見本（10 アニメと 11 動画で共通）。仕様 docs/assetmaker/pro-ui-spec.md §1.3。
// localStorage に覚える。書けない時も、この画面を開いている間は効く。
import { MOUTH_OPTIONS } from '../voice/types.ts';
import type { MouthOptions, VowelProfile } from '../voice/types.ts';

const OPTIONS_KEY = 'assetmaker.rig.mouthOptions';
const PROFILE_KEY = 'assetmaker.voice.profile';
/** 保存に失敗した値（null = 消した）。 */
const unsaved = new Map<string, string | null>();
const profileSubs = new Set<() => void>();

function read(key: string): unknown {
  try {
    const raw = unsaved.has(key) ? unsaved.get(key) : localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function write(key: string, v: unknown): void {
  const raw = v === null ? null : JSON.stringify(v);
  try {
    if (raw === null) localStorage.removeItem(key); else localStorage.setItem(key, raw);
    unsaved.delete(key);
  } catch { unsaved.set(key, raw); }
}

const whole = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
const flag = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

export function readMouthOptions(): MouthOptions {
  const v = read(OPTIONS_KEY);
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  return {
    fps: whole(o.fps, 8, 60, MOUTH_OPTIONS.fps),
    hold: whole(o.hold, 1, 6, MOUTH_OPTIONS.hold),
    lead: whole(o.lead, 0, 3, MOUTH_OPTIONS.lead),
    lips: flag(o.lips, MOUTH_OPTIONS.lips),
    shapes: flag(o.shapes, MOUTH_OPTIONS.shapes),
  };
}
export function saveMouthOptions(o: MouthOptions): void { write(OPTIONS_KEY, o); }

/** 有限の数が n 個。 */
const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

export function readVoiceProfile(): VowelProfile | null {
  const v = read(PROFILE_KEY);
  if (typeof v !== 'object' || v === null) return null;
  const { version, name, builtin, mean, spread, noise } = v as Record<string, unknown>;
  if (version !== 1 || typeof name !== 'string' || typeof builtin !== 'boolean') return null;
  if (!Array.isArray(mean) || mean.length !== 5 || !mean.every((m) => numbers(m, 12))) return null;
  if (!numbers(spread, 12) || !spread.every((x) => x > 0)) return null;
  if (typeof noise !== 'number' || !Number.isFinite(noise) || noise < 0) return null;
  return { version, name, builtin, mean: mean as number[][], spread, noise };
}
export function saveVoiceProfile(p: VowelProfile | null): void {
  write(PROFILE_KEY, p);
  for (const cb of [...profileSubs]) cb();
}
export function onVoiceProfile(cb: () => void): () => void {
  profileSubs.add(cb);
  return () => { profileSubs.delete(cb); };
}
