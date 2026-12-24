// 口の動かし方と、覚えた声の見本（10 アニメと 11 動画で共通）。仕様 docs/assetmaker/pro-ui-spec.md §1.3。
// localStorage に覚える。書けない時も、この画面を開いている間は効く。
import { profileFromUnknown } from '../voice/calibrate.ts';
import { cleanMouthOptions } from '../voice/thin.ts';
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

/** 覚えた設定（足りない・壊れた物は標準の値）。確かめ方は、声から口を作る側と同じ 1 つの物。 */
export const readMouthOptions = (): MouthOptions => cleanMouthOptions(read(OPTIONS_KEY));
export function saveMouthOptions(o: MouthOptions): void { write(OPTIONS_KEY, o); }

/** 覚えた声の見本。無い・形が違う・数が範囲の外なら null。 */
export const readVoiceProfile = (): VowelProfile | null => profileFromUnknown(read(PROFILE_KEY));
export function saveVoiceProfile(p: VowelProfile | null): void {
  write(PROFILE_KEY, p);
  for (const cb of [...profileSubs]) cb();
}
export function onVoiceProfile(cb: () => void): () => void {
  profileSubs.add(cb);
  return () => { profileSubs.delete(cb); };
}
