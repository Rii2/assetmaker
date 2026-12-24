// 補間する 2 つの列（同じ骨の同じ項目・同じスロットの透明度）を混ぜる。compose.ts の計算の部分。DOM を触らない・引数を書き換えない。
// 片方が動かない間は、もう片方のキーをそのまま写す（値だけ直す）。両方が動く間だけ標本にして、reduceKeys で間引く。
import { sampleKeys } from './anim.ts';
import { EPS_T, shiftKeys } from './key-rows.ts';
import { flatValue, JUMP, joinKeys, jumpsOf, lineOf, sliceKeys } from './key-split.ts';
import { reduceKeys } from './key-reduce.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { Key } from './types.ts';

/** 重ね方。add = 足す（scale の項目は掛ける）・そうでなければ置き換える。tol = 間引きの許し・fix = キーに書ける値に直す（標本のうちに直さないと、間引いた曲線の形が崩れる）。 */
export interface Blend { readonly add: boolean; readonly scale: boolean; readonly tol: number; readonly fix: (v: number) => number }
/** なじませる間の標本の数（少なくとも）。1/24 秒ごとだけだと、短いなじませの曲がりが角ばる。 */
const FADE_STEPS = 12;

/** b に o を割合 w で重ねた値。 */
const mixed = (m: Blend, b: number, o: number, w: number): number => (m.add ? (m.scale ? b * (1 + (o - 1) * w) : b + o * w) : b + (o - b) * w);
const withValue = (keys: readonly Key[], f: (v: number) => number): Key[] => keys.map((k) => ({ ...k, v: f(k.v) }));

/** 標本にする時刻: from・1/24 秒の格子・2 つの列のキー・（なじませる間は）等分・to。昇順で、EPS_T より近い物は 1 つ。 */
function sampleTimes(b: readonly Key[], o: readonly Key[], from: number, to: number, steps: number): number[] {
  const all: number[] = [];
  for (let i = Math.ceil(from / KEY_SNAP); i * KEY_SNAP < to; i++) all.push(i * KEY_SNAP);
  for (let i = 1; i < steps; i++) all.push(from + ((to - from) * i) / steps);
  for (const k of b) if (k.t > from && k.t < to) all.push(k.t);
  for (const k of o) if (k.t > from && k.t < to) all.push(k.t);
  const out = [from];
  for (const t of Float64Array.from(all).sort()) if (t > out[out.length - 1] + 2 * EPS_T && t < to - 2 * EPS_T) out.push(t);
  out.push(to);
  return out;
}

interface Sample { t: number; v: number }
/** 標本の列。隣り合う標本の間が、直線から許しより外れる所（速く曲がる所）だけ、半分ずつに割って細かくする。 */
function samplesOf(times: readonly number[], at: (t: number) => number, tol: number): Sample[] {
  const out: Sample[] = [];
  // 真ん中だけを見ると、S の字に曲がる所（真ん中がちょうど直線の上に来る）を見落とす
  const off = (a: Sample, b: Sample, u: number): boolean => Math.abs(at(a.t + (b.t - a.t) * u) - (a.v + (b.v - a.v) * u)) > tol;
  const bent = (a: Sample, b: Sample): boolean => off(a, b, 0.3) || off(a, b, 0.7);
  const fill = (a: Sample, b: Sample, depth: number): void => {
    if (depth === 0 || b.t - a.t <= JUMP || !bent(a, b)) return;
    const t = (a.t + b.t) / 2, m = { t, v: at(t) };
    fill(a, m, depth - 1); out.push(m); fill(m, b, depth - 1);
  };
  let prev: Sample | null = null;
  for (const t of times) {
    const now = { t, v: at(t) };
    if (prev) fill(prev, now, 5);
    out.push(now);
    prev = now;
  }
  return out;
}

/**
 * 標本 → キー。間引いた曲線は、標本の所でだけ許しを守る（1〜2 コマで急に変わる所では、標本と標本の間でふくらむ）。
 * 隣り合う標本を結んだ直線から許しの 1.5 倍より離れる所には標本を足してやり直し、3 回やってもだめなら直線でつなぐ。
 */
function thin(samples: readonly Sample[], at: (t: number) => number, tol: number): Key[] {
  for (let list = samples, round = 0; ; round++) {
    const keys = reduceKeys(list, tol, { curve: round < 3 }), more: Sample[] = [];
    let j = 0, pair = keys.slice(0, 2);
    const off = (a: Sample, b: Sample, u: number): boolean => Math.abs(sampleKeys(pair, a.t + (b.t - a.t) * u) - (a.v + (b.v - a.v) * u)) > 1.5 * tol;
    for (let i = 1; i < list.length && round < 3; i++) {
      const a = list[i - 1], b = list[i];
      while (j < keys.length - 2 && keys[j + 1].t <= a.t) pair = keys.slice(++j, j + 2);
      if (!keys[j].curve || b.t - a.t < JUMP || !(off(a, b, 0.3) || off(a, b, 0.7))) continue;
      const t = (a.t + b.t) / 2;
      more.push({ t, v: at(t) });
    }
    if (!more.length) return keys;
    list = [...list, ...more].sort((x, y) => x.t - y.t);
  }
}

/** p〜q を標本にして焼く。値が跳ぶ所（step）では切り分けて、跳びを跳びのまま残す。 */
function bake(m: Blend, b: readonly Key[], o: readonly Key[], p: number, q: number, weight: (t: number) => number, steps: number): Key[] {
  const rb = lineOf(b), ro = lineOf(o), at = (t: number): number => m.fix(mixed(m, rb(t), ro(t), weight(t)));
  const cuts = [...jumpsOf(b, p, q), ...jumpsOf(o, p, q)].sort((x, y) => x - y);
  const out: Key[] = [];
  let from = p;
  for (const cut of [...cuts, null]) {
    const to = cut ?? q;
    if (to - from <= 2 * EPS_T) continue;
    const last = cut === null ? q : cut - Math.min(JUMP, (cut - from) / 2);
    const keys = thin(samplesOf(sampleTimes(b, o, from, last, steps), at, m.tol / 2), at, m.tol);
    if (keys.length === 1) keys.push({ t: last, v: keys[0].v });
    if (cut !== null) { const { t, v } = keys[keys.length - 1]; keys[keys.length - 1] = { t, v, ease: 'step' }; }
    out.push(...keys);
    from = to;
  }
  if (!out.length || out[out.length - 1].t < q - EPS_T) out.push({ t: q, v: at(q) });
  return out;
}

/** p〜q の間、b に o を重ねたキー（両端つき）。割合は p で w0・q で w1（違えば、間はなめらかに変わる）。 */
export function mixKeys(m: Blend, b: readonly Key[], o: readonly Key[], p: number, q: number, w0: number, w1: number): Key[] {
  if (!(q - p > EPS_T)) return [];
  const cb = flatValue(b, p, q), co = flatValue(o, p, q);
  let out: Key[];
  if (w0 !== w1) {
    // smoothstep で変わる割合は、値が動かなければ inOut の 1 区間と同じ形
    if (cb !== null && co !== null) out = [{ t: p, v: mixed(m, cb, co, w0), ease: 'inOut' }, { t: q, v: mixed(m, cb, co, w1) }];
    else return bake(m, b, o, p, q, (t) => { const u = Math.min(1, Math.max(0, (t - p) / (q - p))); return w0 + (w1 - w0) * u * u * (3 - 2 * u); }, FADE_STEPS);
  } else if (w0 === 0) return sliceKeys(b, p, q);
  else if (!m.add && w0 === 1) return sliceKeys(o, p, q);
  else if (cb !== null) out = withValue(sliceKeys(o, p, q), (v) => mixed(m, cb, v, w0));
  else if (co !== null) out = withValue(sliceKeys(b, p, q), (v) => mixed(m, v, co, w0));
  else return bake(m, b, o, p, q, () => w0, 0);
  // ちょうど q で跳ぶ列は、最後のキーだけ跳んだ後の値にする
  return joinKeys(out, [{ t: q, v: mixed(m, lineOf(b)(q), lineOf(o)(q), w1) }]);
}

/**
 * 長さ len の 1 周ぶんの列を、s から e まで並べる（端の外は端の値のまま）。1 周の終わりと次の頭で値が跳ぶ列（1 回きりの動きを繰り返す時）は、
 * 次の頭の fade 秒でなじませる（0 なら跳びのまま）。
 */
export function tileKeys(m: Blend, keys: readonly Key[], len: number, s: number, e: number, fade: number): Key[] {
  const one = sliceKeys(keys, 0, len), end = one[one.length - 1].v;
  const soft = Math.abs(one[0].v - end) > 1e-6 ? Math.min(fade, len / 2) : 0;
  let out = shiftKeys(one, s);
  for (let i = 1; s + i * len < e - EPS_T; i++) {
    const from = s + i * len, next = shiftKeys(one, from);
    const head = soft > EPS_T ? mixKeys({ ...m, add: false }, [{ t: from, v: end }], next, from, from + soft, 0, 1) : [];
    out = joinKeys(out, head.length ? joinKeys(head, sliceKeys(next, from + soft, from + len)) : next);
  }
  return sliceKeys(out, s, e);
}
