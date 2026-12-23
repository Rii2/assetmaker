// スタジオの部品（key-ops・key-paste・compose・contact）の試験で共通の道具: 合否の数え方・姿勢の比べ方・でたらめな動きの作り方。
import { validateAnimation } from '../src/rig/anim.ts';
import type { Ease, EaseCurve, FramePose, Key, RigAnimation, SlotTrack, SwapKey } from '../src/rig/types.ts';

export interface Kit { check(name: string, ok: boolean, detail?: string): void; done(): void }
export function createKit(): Kit {
  let passes = 0, failures = 0;
  return {
    check(name, ok, detail = '') {
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
      if (ok) passes++; else failures++;
    },
    done() {
      console.log(`\n${passes} PASS・${failures} FAIL`);
      if (failures) process.exit(1);
    },
  };
}

export const problems = (a: RigAnimation): string => validateAnimation(a).slice(0, 3).join(' / ');
export const valid = (a: RigAnimation): boolean => validateAnimation(a).length === 0;
export const row = (a: RigAnimation, bone: string, prop = 'rot'): Key[] | undefined => a.tracks.find((t) => t.bone === bone && t.prop === prop)?.keys;
/** キーの列を短い字にする（時刻:値）。 */
export const text = (keys: readonly { t: number; v: number }[] | undefined): string => (keys ?? []).map((k) => `${+k.t.toFixed(4)}:${+k.v.toFixed(4)}`).join(',');

/** 組み込みの動きを試す 24 の時刻（キーの真上を避ける）。 */
export const times = (a: Pick<RigAnimation, 'duration'>, n = 24): number[] => Array.from({ length: n }, (_, i) => (a.duration * (i + 0.37)) / n);

const REST: Readonly<Record<string, number>> = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };
/** 2 つの姿勢の、いちばん大きな違い（骨の 5 つの値・透明度・描く順）。出す絵が違えば 999。 */
export function far(a: FramePose, b: FramePose): number {
  let w = 0;
  for (const id of new Set([...Object.keys(a.bones), ...Object.keys(b.bones)])) for (const p of ['rot', 'tx', 'ty', 'sx', 'sy'] as const) {
    w = Math.max(w, Math.abs((a.bones[id]?.[p] ?? REST[p]) - (b.bones[id]?.[p] ?? REST[p])));
  }
  for (const id of new Set([...Object.keys(a.slots), ...Object.keys(b.slots)])) {
    const x = a.slots[id] ?? {}, y = b.slots[id] ?? {};
    w = Math.max(w, Math.abs((x.alpha ?? 1) - (y.alpha ?? 1)), Math.abs((x.z ?? 0) - (y.z ?? 0)));
    if ((x.tag ?? null) !== (y.tag ?? null) || x.shape !== y.shape || x.pick !== y.pick || (x.level ?? 1) !== (y.level ?? 1)) w = Math.max(w, 999);
  }
  return w;
}

/** 種から決まる乱数（毎回同じ列）。 */
export interface Dice { (): number; pick<T>(l: readonly T[]): T; int(lo: number, hi: number): number }
export function dice(seed: number): Dice {
  let s = seed | 0;
  const next = (): number => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Object.assign(next, { pick: <T>(l: readonly T[]): T => l[Math.floor(next() * l.length)], int: (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1)) });
}

const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const BONES = ['root', 'hip', 'chest', 'head', 'armUpperL', 'armLowerL', 'handL', 'armUpperR', 'legUpperL', 'legLowerR', 'mouth', 'jaw', 'browL', 'tail', 'lidL'];
const SLOTS = ['mouth', 'handR', 'eyeL', '@剣'];

/** でたらめな動き。grid = キーの時刻を 1/24 秒の格子に置く・step = 跳ぶ変わり方も混ぜる。曲線は行き過ぎ（-0.5〜1.5）も入る（透明度だけは、行き過ぎない）。 */
export function randomMotion(d: Dice, o: { id?: string; grid?: boolean; step?: boolean; loop?: boolean } = {}): RigAnimation {
  const duration = o.grid ? d.int(8, 72) / 24 : 0.3 + d() * 2.5, loop = o.loop ?? d() < 0.5;
  const timesOf = (ends: boolean): number[] => {
    const out = new Set<number>(), n = d.int(1, 6);
    if (ends) { out.add(0); if (loop) out.add(duration); }
    while (out.size < n) { const g = d.int(0, Math.floor(duration * 24)) / 24; out.add(o.grid || d() < 0.5 ? g : d() * duration); }
    return [...out].sort((x, y) => x - y).filter((t, i, l) => i === 0 || t - l[i - 1] > 0.003 || t === duration);
  };
  const curve = (calm: boolean): EaseCurve => (calm ? [d(), d(), d(), d()] : [d(), d() * 2 - 0.5, d(), d() * 2 - 0.5]);
  const keys = (value: () => number, calm = false): Key[] => {
    const l = timesOf(d() < 0.75).map((t): Key => {
      const q = d();
      return { t, v: value(), ...(q < 0.5 ? { ease: d.pick(o.step ? EASES : EASES.slice(0, 4)) } : q < 0.75 ? { curve: curve(calm) } : {}) };
    });
    if (loop && l.length > 1) l[l.length - 1].v = l[0].v;
    return l;
  };
  const tracks: RigAnimation['tracks'] = [], slotTracks: SlotTrack[] = [];
  for (const bone of BONES) for (const prop of ['rot', 'tx', 'sy'] as const) if (d() < 0.3) tracks.push({ bone, prop, keys: keys(() => (prop === 'rot' ? d() * 80 - 40 : prop === 'tx' ? d() * 0.4 - 0.2 : 0.5 + d())) });
  for (const slot of SLOTS) {
    const st: SlotTrack = { slot };
    if (d() < 0.4) st.alpha = keys(d, true);
    if (d() < 0.4) st.tags = timesOf(d() < 0.5).map((t): SwapKey => ({ t, tag: d.pick(['open', 'closed', null] as const), ...(slot === 'mouth' && d() < 0.5 ? { shape: d.pick(['a', 'i', 'n'] as const), level: d.pick([0.3, 1]) } : {}), ...(d() < 0.2 ? { pick: d.pick(['笑い', null]) } : {}) }));
    if (d() < 0.4) st.z = timesOf(d() < 0.5).map((t) => ({ t, z: d.int(-9, 9) * 10 }));
    if (st.alpha || st.tags || st.z) slotTracks.push(st);
  }
  return {
    version: 1, id: o.id ?? 'user-00000001', name: 'でたらめ', family: 'humanoid', views: ['front'], duration, loop, builtin: false, tracks,
    ...(slotTracks.length ? { slotTracks } : {}), ...(d() < 0.5 ? { events: timesOf(false).filter((t) => !loop || t < duration).map((t) => ({ t, name: d.pick(['step', 'hit']) })) } : {}),
  };
}

/** f を n 回動かした時間（ms）の真ん中の値。最初の warm 回は数えない（読み込んだ直後の 1 回目は、式の組み立てが入る）。 */
export function median(f: () => unknown, n: number, warm: number): number {
  const l: number[] = [];
  for (let i = 0; i < n + warm; i++) { const s = performance.now(); f(); if (i >= warm) l.push(performance.now() - s); }
  return l.sort((x, y) => x - y)[n >> 1];
}
