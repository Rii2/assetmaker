// 標本の列（録った動き・重ね合わせた動き）→ 少ないキー。契約は docs/assetmaker/pro-contract.md §1.4。DOM を触らない・引数を書き換えない。
// どの標本でも、できたキーを sampleKeys で読み直した値との差が許し tol 以下になる（読み直しと同じ式で確かめてから採る）。
import { bezierEase, cleanCurve, nearEase } from './curve.ts';
import type { EaseCurve, Key } from './types.ts';

/** 曲線の x（1/3・2/3 を、保存する時と同じ 1/1000 に丸めた物。保存して読み直しても、許しの約束が崩れない）。 */
const X1 = 0.333;
const X2 = 0.667;

/** 整えた標本（時刻は昇順・数でない物は無い）と許し。 */
interface Line { t: readonly number[]; v: readonly number[]; tol: number }

/** 山と谷（許しより大きく折り返す所）の番号。両端も入れる。同じ高さが続く山は、最初の標本。 */
function turns({ v, tol }: Line): number[] {
  const out = [0];
  let hi = 0; let lo = 0;
  let dir = 0; // 1 = 上り・-1 = 下り・0 = まだ決まらない
  for (let i = 1; i < v.length; i++) {
    if (v[i] > v[hi]) hi = i;
    if (v[i] < v[lo]) lo = i;
    if (dir >= 0 && v[hi] - v[i] > tol) { if (hi > 0) out.push(hi); dir = -1; lo = i; }
    else if (dir <= 0 && v[i] - v[lo] > tol) { if (lo > 0) out.push(lo); dir = 1; hi = i; }
  }
  if (out[out.length - 1] !== v.length - 1) out.push(v.length - 1);
  return out;
}

/** i から直線 1 本で届く一番遠い標本（q まで・必ず i より後ろ）。通れる傾きの範囲を狭めながら進む。 */
function lineReach({ t, v, tol }: Line, i: number, q: number): number {
  const give = tol * (1 - 1e-9);
  let lo = -Infinity; let hi = Infinity;
  let best = i + 1;
  for (let j = i + 1; j <= q && lo <= hi; j++) {
    const dt = t[j] - t[i];
    const k = (v[j] - v[i]) / dt;
    if (k >= lo && k <= hi) best = j;
    lo = Math.max(lo, (v[j] - give - v[i]) / dt); hi = Math.min(hi, (v[j] + give - v[i]) / dt);
  }
  const fits = (j: number): boolean => {
    const d = v[j] - v[i]; const span = t[j] - t[i];
    for (let k = i + 1; k < j; k++) if (!(Math.abs(v[i] + d * ((t[k] - t[i]) / span) - v[k]) <= tol)) return false;
    return true;
  };
  while (best > i + 1 && !fits(best)) best--; // 計算の端数で外れた時だけ、手前へ戻る
  return best;
}

/** 3 次の曲線の値（0 → 1。制御点の値が p・q）。 */
const cubic = (p: number, q: number, s: number): number => (((1 + 3 * p - 3 * q) * s + 3 * q - 6 * p) * s + 3 * p) * s;
/** cubic が折り返す所（0〜1 の間・多くて 2 つ）。傾き ÷ 3 = a s² + b s + p。 */
function humps(p: number, q: number): number[] {
  const a = 1 + 3 * p - 3 * q; const b = 2 * q - 4 * p; const r = Math.sqrt(b * b - 4 * a * p);
  return (Math.abs(a) < 1e-9 ? [-p / b] : [(-b - r) / (2 * a), (-b + r) / (2 * a)]).filter((s) => s > 0 && s < 1);
}

/** i 〜 j を 1 本の曲線で結ぶ（y1・y2 は最小二乗）。許しに収まらない・標本の間で隣の 2 つの値からはみ出す時は null。 */
function bend({ t, v, tol }: Line, i: number, j: number): EaseCurve | null {
  const a = v[i]; const d = v[j] - a; const span = t[j] - t[i];
  if (d === 0) return null; // 両端が同じ値だと、どんな曲線でも平らになる
  // 直線（y1 = 1/3・y2 = 2/3）からの足し分を解く。標本が 1 つでも解けるように、足し分の小さい方へわずかに寄せる
  let aa = 1e-9; let bb = 1e-9; let ab = 0; let ra = 0; let rb = 0;
  for (let k = i + 1; k < j; k++) {
    const u = (t[k] - t[i]) / span; const w = 1 - u;
    const p = 3 * w * w * u; const q = 3 * w * u * u; const r = (v[k] - a) / d - u;
    aa += p * p; ab += p * q; bb += q * q; ra += p * r; rb += q * r;
  }
  const det = aa * bb - ab * ab;
  const c = cleanCurve([X1, 1 / 3 + (ra * bb - rb * ab) / det, X2, 2 / 3 + (rb * aa - ra * ab) / det]);
  if (!c) return null;
  for (let k = i + 1; k < j; k++) if (!(Math.abs(a + d * bezierEase(c, (t[k] - t[i]) / span) - v[k]) <= tol)) return null;
  // 標本の間ではみ出すとしたら、曲線が折り返す所だけ（ほかは、両隣の値の間を一方へ進む）
  for (const s of humps(c[1], c[3])) {
    const time = t[i] + span * cubic(c[0], c[2], s); const y = a + d * cubic(c[1], c[3], s);
    let k = i + 1;
    while (k < j && t[k] < time) k++;
    if (y < Math.min(v[k - 1], v[k]) - tol || y > Math.max(v[k - 1], v[k]) + tol) return null;
  }
  return c;
}

/** i から曲線 1 本で届く一番遠い標本（q まで）。直線で届く所 from より遠くへ行けなければ null。all = まず q まで 1 本で試す。 */
function curveReach(s: Line, i: number, q: number, from: number, all: boolean): { to: number; curve: EaseCurve } | null {
  const whole = all ? bend(s, i, q) : null;
  if (whole) return { to: q, curve: whole };
  let best: { to: number; curve: EaseCurve } | null = null;
  let good = from; let bad = q + 1;
  for (let n = (from - i) * 2; good < q; n *= 2) { // 倍々に伸ばして、だめになったら間を詰める
    const j = Math.min(q, i + n); const c = bend(s, i, j);
    if (!c) { bad = j; break; }
    good = j; best = { to: j, curve: c };
  }
  while (bad - good > 1) {
    const m = (good + bad) >> 1;
    const c = bend(s, i, m);
    if (c) { good = m; best = { to: m, curve: c }; } else bad = m;
  }
  return best;
}

/**
 * 等間隔でなくてよい標本の列 → 少ないキー。どの標本でも、読み直した値との差が tol 以下。
 * 始めと終わり・山と谷は必ずキー（値は標本のまま）。ずっと同じ値なら 1 個。数でない値と、時刻が前へ進まない標本は飛ばす。
 * curve: false（既定）は直線（ease: 'linear'）でつなぐ。true は、直線で足りない所を曲線（curve。ease には近い変わり方）で長くつなぐ。
 */
export function reduceKeys(samples: readonly { t: number; v: number }[], tol: number, o?: { curve?: boolean }): Key[] {
  const t: number[] = []; const v: number[] = [];
  for (const s of samples) {
    if (!Number.isFinite(s.t) || !Number.isFinite(s.v) || (t.length > 0 && !(s.t > t[t.length - 1] + 1e-9))) continue;
    t.push(s.t); v.push(s.v);
  }
  if (!t.length) return [];
  const s: Line = { t, v, tol: tol > 0 ? tol : 0 };
  const flat = Math.min(s.tol, 1e-9);
  if (v.every((x) => Math.abs(x - v[0]) <= flat)) return [{ t: t[0], v: v[0], ease: 'linear' }];
  const keys: Key[] = [];
  const stops = turns(s);
  for (let n = 1; n < stops.length; n++) {
    const q = stops[n];
    for (let i = stops[n - 1], m = 0; i < q; m++) {
      const line = lineReach(s, i, q);
      // 山から谷まで 1 本で済むことが多い。だめだった時に何度も試すと遅いので、0・1・2・4・8… 個目のキーだけで試す
      const far = o?.curve && line < q ? curveReach(s, i, q, line, (m & (m - 1)) === 0) : null;
      keys.push(far ? { t: t[i], v: v[i], ease: nearEase(far.curve), curve: far.curve } : { t: t[i], v: v[i], ease: 'linear' });
      i = far ? far.to : line;
    }
  }
  keys.push({ t: t[t.length - 1], v: v[v.length - 1], ease: 'linear' });
  return keys;
}
