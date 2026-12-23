// セリフの口の印（MouthKey）と、作品の「口の作り方」を正す。保存した物を読む時と、手で直した時の両方が通る。DOM なし・Node で試験できる。
import { MOUTH_SHAPES } from '../rig/types.ts';
import type { MouthShape } from '../rig/types.ts';
import { MOUTH_OPTIONS } from '../voice/types.ts';
import type { MouthOptions } from '../voice/types.ts';
import { SCENE_MAX_MOUTH } from './types.ts';
import type { MouthKey } from './types.ts';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 印 1 つ。時刻と印が読めなければ null。形は印と合う時だけ（n ⇔ 閉じ）・開き具合は形のある時だけ持つ。 */
function cleanKey(v: unknown, max: number): MouthKey | null {
  if (!isObj(v) || !isNum(v.t) || (v.tag !== 'open' && v.tag !== 'closed')) return null;
  const shape = (MOUTH_SHAPES as readonly unknown[]).includes(v.shape) && (v.shape === 'n') === (v.tag === 'closed') ? (v.shape as MouthShape) : undefined;
  return { t: Math.min(max, Math.max(0, v.t)), tag: v.tag, ...(shape ? { shape, ...(isNum(v.level) ? { level: Math.min(1, Math.max(0, v.level)) } : {}) } : {}) };
}
/** 口の印の列（時刻の昇順・SCENE_MAX_MOUTH まで）。max = 時刻の上限（秒）。同じ印が続くのは、わざと分けた物なので残す。 */
export function cleanMouth(v: unknown, max: number): MouthKey[] {
  return (Array.isArray(v) ? v.slice(0, SCENE_MAX_MOUTH) : []).map((k) => cleanKey(k, max)).filter((k): k is MouthKey => k !== null).sort((a, b) => a.t - b.t);
}
/** 同じ口か（中身で比べる）。 */
export const sameMouth = (a: readonly MouthKey[], b: readonly MouthKey[]): boolean => a === b || (a.length === b.length && a.every((k, i) => { const x = b[i]; return k.t === x.t && k.tag === x.tag && k.shape === x.shape && k.level === x.level; }));

/** 口の作り方を範囲の中へ。形になっていなければ null。範囲と標準は voice/types.ts の約束。 */
export function cleanLips(v: unknown): MouthOptions | null {
  if (!isObj(v)) return null;
  const whole = (x: unknown, lo: number, hi: number, d: number): number => (isNum(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d);
  const flag = (x: unknown, d: boolean): boolean => (typeof x === 'boolean' ? x : d);
  return {
    fps: whole(v.fps, 8, 60, MOUTH_OPTIONS.fps), hold: whole(v.hold, 1, 6, MOUTH_OPTIONS.hold), lead: whole(v.lead, 0, 3, MOUTH_OPTIONS.lead),
    lips: flag(v.lips, MOUTH_OPTIONS.lips), shapes: flag(v.shapes, MOUTH_OPTIONS.shapes),
  };
}
export const sameLips = (a: MouthOptions | undefined, b: MouthOptions): boolean => !!a && a.fps === b.fps && a.hold === b.hold && a.lead === b.lead && a.lips === b.lips && a.shapes === b.shapes;
