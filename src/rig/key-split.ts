// キーの列を、形を変えずに切る・つなぐ（shiftMotion・extendMotion・composeMotion の土台）。DOM を触らない・引数を書き換えない。
// 補間する列（Key）は、区間の途中で切っても前と同じ曲線になる（3 次の曲線をド・カステリョの分け方で割る）。
// 補間しない列（絵の差し替え・描く順）は「その時刻に効いている中身」を頭に置いて切る。
import { sampleKeys } from './anim.ts';
import { CURVE_Y_MAX, CURVE_Y_MIN, curveOfEase, nearEase } from './curve.ts';
import { EPS_T, indexAt } from './key-rows.ts';
import type { Timed, ZKey } from './key-rows.ts';
import { MOTION_MAX_KEYS } from './motion-edit.ts';
import type { Ease, EaseCurve, Key, SlotWant, SwapKey } from './types.ts';

/** 値が跳ぶ所を残す時に、跳ぶ直前の値を持たせておく長さ（秒）。1/60 秒のコマより十分短い。 */
export const JUMP = 0.001;

// ---- 曲線を割る -------------------------------------------------------------------------------

/** 0 → 1 の 3 次の曲線（制御点の値が p・q）の、s での値と傾き。 */
const cubic = (p: number, q: number, s: number): number => (((1 + 3 * p - 3 * q) * s + 3 * q - 6 * p) * s + 3 * p) * s;
const slope = (p: number, q: number, s: number): number => (3 * (1 + 3 * p - 3 * q) * s + 2 * (3 * q - 6 * p)) * s + 3 * p;
/** 曲線 c の x（時間）が u になる所。x は戻らないので二分法で必ず求まる。 */
function paramAt(c: EaseCurve, u: number): number {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (cubic(c[0], c[2], m) < u) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** 割る所の候補: 値が折り返す所と、時間の進み方がいちばん遅い所。ここで割れば、どの切れ端も決まりの範囲（x 0〜1・y -1〜2）に入る。 */
function splitPoints([x1, y1, x2, y2]: EaseCurve): number[] {
  const out: number[] = [];
  const a = 3 * (1 + 3 * y1 - 3 * y2), b = 2 * (3 * y2 - 6 * y1), d = b * b - 12 * a * y1;
  if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) out.push((-3 * y1) / b); }
  else if (d >= 0) out.push((-b - Math.sqrt(d)) / (2 * a), (-b + Math.sqrt(d)) / (2 * a));
  const ax = 1 + 3 * x1 - 3 * x2;
  if (Math.abs(ax) > 1e-12) out.push((2 * x1 - x2) / ax);
  return out.sort((p, q) => p - q);
}

/** 曲線の一部。u0・y0 = 始まり（元の曲線の 0〜1 の中）・curve が null ならまっすぐ。 */
interface Piece { u0: number; y0: number; curve: EaseCurve | null }
const LO = [0, CURVE_Y_MIN, 0, CURVE_Y_MIN];
const HI = [1, CURVE_Y_MAX, 1, CURVE_Y_MAX];
/** 曲線 c の s0〜s1 を、決まりの範囲に入る曲線の並びにする。 */
function pieces(c: EaseCurve, s0: number, s1: number, depth = 0): Piece[] {
  const [x1, y1, x2, y2] = c;
  const u0 = cubic(x1, x2, s0), y0 = cubic(y1, y2, s0);
  const du = cubic(x1, x2, s1) - u0, dy = cubic(y1, y2, s1) - y0, h = (s1 - s0) / 3;
  if (!(du > 1e-12)) return []; // 時間が進まない
  if (Math.abs(dy) > 1e-12) {
    const n = [(slope(x1, x2, s0) * h) / du, (slope(y1, y2, s0) * h) / dy, 1 - (slope(x1, x2, s1) * h) / du, 1 - (slope(y1, y2, s1) * h) / dy];
    if (n.every((v, i) => v >= LO[i] - 1e-9 && v <= HI[i] + 1e-9)) {
      const [a, b, p, q] = n.map((v, i) => Math.min(HI[i], Math.max(LO[i], v)));
      return [{ u0, y0, curve: [a, b, p, q] }];
    }
  }
  const inside = splitPoints(c).filter((s) => s > s0 + 1e-6 && s < s1 - 1e-6);
  if (depth > 8 || (!inside.length && Math.abs(dy) <= 1e-12)) return [{ u0, y0, curve: null }];
  const m = inside.length ? inside[0] : (s0 + s1) / 2;
  return [...pieces(c, s0, m, depth + 1), ...pieces(c, m, s1, depth + 1)];
}

const PLAIN: readonly Ease[] = ['linear', 'in', 'out', 'inOut'];
/** 曲線つきのキー。前からの変わり方と同じ形なら、曲線を持たせない。 */
function bentKey(t: number, v: number, curve: EaseCurve | null): Key {
  if (!curve) return { t, v, ease: 'linear' };
  const same = PLAIN.find((e) => curveOfEase(e)!.every((x, i) => Math.abs(x - curve[i]) <= 1e-9));
  return same ? { t, v, ease: same } : { t, v, ease: nearEase(curve), curve };
}

const isHeld = (k: Key): boolean => k.ease === 'step' && !k.curve;

/** a → b の区間の t0〜t1 だけのキー（両端つき・最後のキーは値だけ）。 */
function cutSegment(a: Key, b: Key, t0: number, t1: number): Key[] {
  const at = (t: number): number => (t <= a.t + EPS_T ? a.v : t >= b.t - EPS_T ? b.v : sampleKeys([a, b], t));
  const end: Key = { t: t1, v: at(t1) };
  if (a.v === b.v || (!a.curve && (a.ease === 'step' || a.ease === 'linear'))) return [{ ...a, t: t0, v: at(t0) }, end];
  const c = a.curve ?? curveOfEase(a.ease ?? 'inOut')!;
  const span = b.t - a.t, dv = b.v - a.v;
  const s = (t: number): number => (t <= a.t + EPS_T ? 0 : t >= b.t - EPS_T ? 1 : paramAt(c, (t - a.t) / span));
  const out: Key[] = [];
  for (const p of pieces(c, s(t0), s(t1))) {
    const t = out.length ? a.t + span * p.u0 : t0, last = out[out.length - 1];
    if (last && t >= t1 - 2 * EPS_T) break; // 1 つの時刻に重なるほど短い切れ端は、隣の物に含める
    if (last && t <= last.t + 2 * EPS_T) out[out.length - 1] = bentKey(last.t, last.v, p.curve);
    else out.push(bentKey(t, last ? a.v + dv * p.y0 : at(t0), p.curve));
  }
  return [...(out.length ? out : [{ t: t0, v: at(t0), ease: 'linear' as const }]), end];
}

/**
 * keys の from〜to を、形を変えずに切り出す（時刻は元のまま）。両端に必ずキーが入る。途中のキーは元の物のまま。
 * 端の外は端の値（sampleKeys と同じ）。keys が空か、幅が無ければ空。
 */
export function sliceKeys(keys: readonly Key[], from: number, to: number): Key[] {
  const n = keys.length;
  if (!n || !(to - from > EPS_T)) return [];
  const first = keys[0], last = keys[n - 1];
  if (last.t <= from + EPS_T) return [{ ...last, t: from }, { t: to, v: last.v }];
  if (first.t >= to - EPS_T) return [{ t: from, v: first.v, ease: 'linear' }, { ...first, t: to }];
  const out: Key[] = first.t > from + EPS_T ? [{ t: from, v: first.v, ease: 'linear' }] : [];
  for (let i = 0; i < n - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (b.t <= from + EPS_T) continue;
    if (a.t >= to - EPS_T) break;
    const t0 = Math.max(a.t, from), t1 = Math.min(b.t, to);
    if (t0 <= a.t + EPS_T && t1 >= b.t - EPS_T) { out.push(a.t === t0 ? a : { ...a, t: t0 }); continue; }
    const cut = cutSegment(a, b, t0, t1);
    out.push(...cut.slice(0, -1));
    if (b.t > to + EPS_T) out.push(cut[cut.length - 1]);
  }
  // 終わりのキー: ちょうどの所に元のキーがあればそれ・最後のキーより後ろなら、そのままの値。
  // 探し方は、上の輪の止まり方（to - EPS_T 以上）と同じにする。差の大きさで比べると、ちょうど 1e-6 秒離れたキーが丸めで外れて、見つからない
  if (last.t < to - EPS_T) out.push(last, { t: to, v: last.v });
  else if (out.length < 2 || out[out.length - 1].t < to - EPS_T) {
    const k = keys.find((x) => x.t >= to - EPS_T)!;
    if (!out.length) out.push({ t: from, v: k.v, ease: 'linear' }); // 幅が 2e-6 秒より狭く、両端のそばに同じ元のキーがある
    out.push(k.t === to ? k : { ...k, t: to });
  }
  return out;
}

/**
 * 切り口の時刻が同じ 2 つの列をつなぐ（left の最後と right の最初が同じ時刻）。切り口のキーは right の物 1 つになる。
 * 切り口で値が違えば、直前まで left の形のまま進んで、その時刻に跳ぶ。
 */
export function joinKeys(left: readonly Key[], right: readonly Key[]): Key[] {
  if (!right.length) return [...left];
  if (left.length < 2) return [...right];
  const end = left[left.length - 1], prev = left[left.length - 2], head = left.slice(0, -1);
  if (isHeld(prev) || Math.abs(end.v - right[0].v) <= 1e-6) return [...head, ...right];
  if (prev.v === end.v) return [...head.slice(0, -1), { t: prev.t, v: prev.v, ease: 'step' }, ...right];
  const cut = cutSegment(prev, end, prev.t, right[0].t - Math.min(JUMP, (right[0].t - prev.t) / 2));
  cut[cut.length - 1].ease = 'step';
  return [...head.slice(0, -1), ...cut, ...right];
}

/** 切った時に足したキーのうち、前後と同じ値で、無くても形が変わらない物を落とす。own = 元からあったキーの時刻（昇順。落とさない）。 */
export function dropHolds(keys: readonly Key[], own: readonly Timed[]): Key[] {
  const out: Key[] = [];
  keys.forEach((k, i) => {
    const prev = out[out.length - 1], next = keys[i + 1];
    if ((prev || next) && (!prev || prev.v === k.v) && (!next || next.v === k.v) && indexAt(own, k.t) < 0) return;
    out.push(k);
  });
  return out.length ? out : [keys[0]];
}

/** 1 行のキーの数を上限（MOTION_MAX_KEYS。超えると、保存した動きを開けなくなる）に収める。超えた時だけ、上限に入る細かさの直線に焼き直す。 */
export function capKeys(keys: readonly Key[], dur: number): readonly Key[] {
  if (keys.length <= MOTION_MAX_KEYS) return keys;
  const read = lineOf(keys), n = MOTION_MAX_KEYS - 1;
  return Array.from({ length: n + 1 }, (_, i): Key => ({ t: (dur * i) / n, v: read((dur * i) / n), ease: 'linear' }));
}
/** 補間しない行は、入る所まで。 */
export const capped = <K>(keys: K[]): K[] => (keys.length > MOTION_MAX_KEYS ? keys.slice(0, MOTION_MAX_KEYS) : keys);

/** a → b の間で値が変わらない（曲線の行き過ぎも無い）なら、その値。変わるなら null。 */
export function flatValue(keys: readonly Key[], from: number, to: number): number | null {
  const v = sampleKeys(keys, from);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], next = keys[i + 1];
    if (k.t > from + EPS_T && k.t < to - EPS_T && k.v !== v) return null;
    if (!next || next.t <= from + EPS_T || k.t >= to - EPS_T) continue;
    if (k.v !== v || (next.v !== v && !isHeld(k))) return null;
  }
  return v;
}

/** 時刻 → 値（キーの多い列を何度も読む時用。読み方は sampleKeys のまま）。前に読んだ区間を覚えておくので、時刻の順に読むと速い。 */
export function lineOf(keys: readonly Key[]): (t: number) => number {
  if (keys.length < 3) return (t) => sampleKeys(keys, t);
  const last = keys.length - 2;
  let at = 0, pair: readonly Key[] = [keys[0], keys[1]];
  return (t) => {
    if (at < last && keys[at + 1].t <= t && (at + 1 === last || keys[at + 2].t > t)) { at++; pair = [keys[at], keys[at + 1]]; }
    else if (keys[at].t > t || (at < last && keys[at + 1].t <= t)) {
      let lo = 0, hi = keys.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= t) lo = m; else hi = m; }
      at = lo; pair = [keys[lo], keys[hi]];
    }
    return sampleKeys(pair, t);
  };
}
/** 値が跳ぶ時刻（step の次のキー）のうち、from より後・to まで。 */
export function jumpsOf(keys: readonly Key[], from: number, to: number): number[] {
  return keys.filter((k, i) => i > 0 && isHeld(keys[i - 1]) && keys[i - 1].v !== k.v && k.t > from + EPS_T && k.t <= to + EPS_T).map((k) => k.t);
}

// ---- 補間しない列（絵の差し替え・描く順）------------------------------------------------------------

/** 補間しない行の「そのまま」（何も指していない）のキーと、中身の比べ方。null = まだキーが無い（そのまま）。 */
export interface Held<K extends Timed> { blank(t: number): K; same(a: K | null, b: K | null): boolean }

const wantKey = (k: SlotWant | null): string => (k ? JSON.stringify([k.pick === undefined ? 0 : k.pick, k.shape ?? 0, k.tag ?? null, k.level !== undefined && (k.shape || k.tag) ? k.level : 1]) : '[0,0,null,1]');
/** 2 つの指し方が同じ絵を指すか（書いていない項目は「そのまま」・開き具合は 1）。 */
export const sameWant = (a: SlotWant | null, b: SlotWant | null): boolean => wantKey(a) === wantKey(b);
export const SWAP_HELD: Held<SwapKey> = { blank: (t) => ({ t, tag: null }), same: sameWant };
export const Z_HELD: Held<ZKey> = { blank: (t) => ({ t, z: 0 }), same: (a, b) => (a?.z ?? 0) === (b?.z ?? 0) };

/** 時刻 t に効いているキー（t までの最後の物）。無ければ null。 */
export function stateAt<K extends Timed>(keys: readonly K[], t: number): K | null {
  let out: K | null = null;
  for (const k of keys) { if (k.t > t + EPS_T) break; out = k; }
  return out;
}
/** from 以上・to より前のキー（時刻は元のまま）。from で効いている中身があれば、それを from のキーにする。 */
export function takeStates<K extends Timed>(keys: readonly K[], from: number, to: number): K[] {
  const now = stateAt(keys, from);
  const out = keys.filter((k) => k.t > from + EPS_T && k.t < to - EPS_T);
  return now ? [now.t === from ? now : { ...now, t: from }, ...out] : out;
}
/**
 * 補間しない列を、始まり from の順に並べて 1 本にする。どの列も「頭ではまだ何も指していない」ので、頭にキーが無くて前の列の中身が残っていれば「そのまま」へ戻す。
 * 列の頭のキーが前の列の中身と同じなら、継ぎ目のキーは足さない。
 */
export function layStates<K extends Timed>(parts: readonly { readonly from: number; readonly keys: readonly K[] }[], held: Held<K>): K[] {
  const out: K[] = [];
  let now: K | null = null;
  for (const { from, keys } of parts) {
    const headed = keys.length > 0 && keys[0].t <= from + EPS_T;
    if (!headed && !held.same(now, null)) { now = held.blank(from); out.push(now); }
    keys.forEach((k, i) => {
      if (i === 0 && headed && now && held.same(now, k)) return;
      out.push(k);
      now = k;
    });
  }
  return out;
}
