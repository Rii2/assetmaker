// 自由な補間（3 次ベジェ・CSS の cubic-bezier と同じ [x1, y1, x2, y2]）。契約は docs/assetmaker/pro-contract.md §1.2。
// 四則だけで書く（ゲーム用の player〔素の JS〕へ同じ決まりのまま写せるように）。DOM を触らない・同じ引数なら必ず同じ値。
import type { Ease, EaseCurve } from './types.ts';

/** y の範囲（-1 = ため・2 = 行き過ぎ）。x は 0〜1（時間が戻らない）。 */
export const CURVE_Y_MIN = -1;
export const CURVE_Y_MAX = 2;

/**
 * 曲線 c の、時間の割合 u（0〜1）での変わり方。u が 0 以下なら 0・1 以上なら 1。間の値は 0〜1 の外へ出ることがある（ため・行き過ぎ）。
 * x(s) = u をニュートン法（8 回まで）で解き、だめなら二分法で解く（x1・x2 が 0〜1 なら x(s) は戻らないので必ず解ける）。
 */
export function bezierEase(c: EaseCurve, u: number): number {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const cx = 3 * c[0]; const bx = 3 * (c[2] - c[0]) - cx; const ax = 1 - cx - bx;
  const cy = 3 * c[1]; const by = 3 * (c[3] - c[1]) - cy; const ay = 1 - cy - by;
  let s = u;
  let ok = false;
  for (let i = 0; i < 8; i++) {
    const e = ((ax * s + bx) * s + cx) * s - u;
    if (Math.abs(e) < 1e-12) { ok = true; break; }
    const d = (3 * ax * s + 2 * bx) * s + cx;
    if (Math.abs(d) < 1e-6) break; // ほとんど平らな所では、ニュートン法が遠くへ飛ぶ
    s -= e / d;
  }
  if (!ok || !(s >= 0 && s <= 1)) {
    let lo = 0; let hi = 1;
    for (let i = 0; i < 60; i++) {
      s = (lo + hi) / 2;
      const e = ((ax * s + bx) * s + cx) * s - u;
      if (Math.abs(e) < 1e-12) break;
      if (e < 0) lo = s; else hi = s;
    }
  }
  return ((ay * s + by) * s + cy) * s;
}

const tidy = (v: number, lo: number, hi: number): number => Math.round(Math.min(hi, Math.max(lo, v)) * 1000) / 1000 || 0;

/** 読み込んだ物を正す: x は 0〜1・y は -1〜2 に収めて 1/1000 に丸める。4 つの有限な数の列でなければ null。 */
export function cleanCurve(v: unknown): EaseCurve | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  const n = v as number[];
  return [tidy(n[0], 0, 1), tidy(n[1], CURVE_Y_MIN, CURVE_Y_MAX), tidy(n[2], 0, 1), tidy(n[3], CURVE_Y_MIN, CURVE_Y_MAX)];
}

const EASE_CURVES: Readonly<Record<Ease, EaseCurve | null>> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3], in: [1 / 3, 0, 2 / 3, 1 / 3], out: [1 / 3, 2 / 3, 2 / 3, 1], inOut: [1 / 3, 0, 2 / 3, 1], step: null,
};
/** 前からの変わり方と同じ形の曲線（step は曲線にできないので null）。 */
export function curveOfEase(e: Ease): EaseCurve | null { return EASE_CURVES[e] ?? null; }

const NEAR_EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut'];
/** 曲線に一番近い、前からの変わり方（曲線を知らない古い読み手のために、キーの ease に書いておく値）。 */
export function nearEase(c: EaseCurve): Ease {
  let best: Ease = 'linear'; let least = Infinity;
  for (const e of NEAR_EASES) {
    let far = 0;
    for (let i = 1; i < 10; i++) far = Math.max(far, Math.abs(bezierEase(c, i / 10) - bezierEase(EASE_CURVES[e]!, i / 10)));
    if (far < least - 1e-9) { least = far; best = e; }
  }
  return best;
}

/** 2 つの曲線が同じか（どちらも無い時も同じ）。 */
export const sameCurve = (a: EaseCurve | null | undefined, b: EaseCurve | null | undefined): boolean =>
  (!a && !b) || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);

/** 曲線の見本。 */
export const CURVE_PRESETS: readonly { id: string; name: string; curve: EaseCurve }[] = [
  { id: 'slow-in', name: 'ゆっくり出る', curve: [0.32, 0, 0.67, 0] },
  { id: 'slow-out', name: 'ゆっくり止まる', curve: [0.33, 1, 0.68, 1] },
  { id: 'windup', name: '強いため', curve: [0.36, 0, 0.66, -0.56] },
  { id: 'overshoot', name: '行き過ぎて戻る', curve: [0.34, 1.56, 0.64, 1] },
  { id: 'snap', name: '一気に', curve: [0.87, 0, 0.13, 1] },
];
