// Run with: node --experimental-strip-types --no-warnings tests/compose.test.ts
// KEYS: 動きの重ね合わせ（composeMotion）と、長く並べる計算（extendMotion）。どちらも「時刻ごとの姿勢を手で混ぜた手本」と比べる。
import { sampleAnimation, sampleKeys } from '../src/rig/anim.ts';
import { composeMotion, extendMotion, maskBones, maskSlots } from '../src/rig/compose.ts';
import { EVENT_MAX } from '../src/rig/event-keys.ts';
import { familyOf } from '../src/rig/family.ts';
import { deleteRefs, listRefs, moveRefs, shiftMotion } from '../src/rig/key-ops.ts';
import { sliceKeys } from '../src/rig/key-split.ts';
import { MOTION_MAX_KEYS, motionFromJson, motionToJson, newMotion } from '../src/rig/motion-edit.ts';
import { COMPOSE_DEFAULT, COMPOSE_MASKS, MOTION_MAX_SECONDS } from '../src/rig/pose-types.ts';
import type { ComposeMask, ComposeOptions } from '../src/rig/pose-types.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { HUMANOID_BONES, HUMANOID_SLOTS, REST_BONE } from '../src/rig/types.ts';
import type { FramePose, Key, RigAnimation, SlotPose, SwapKey } from '../src/rig/types.ts';
import { createKit, dice, far, median, problems, randomMotion, row, text, times, valid } from './key-kit.ts';

const { check, done } = createKit();
const find = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!;
const one = (loop: boolean, duration = 1): RigAnimation => newMotion('front', { name: 'x', duration, loop, id: 'user-00000001' });
const keysOf = (...l: [number, number][]): Key[] => l.map(([t, v]) => ({ t, v }));
/** 動きの時刻 t（0〜長さ）の姿勢（長さの時刻を 0 に折り返さない）。 */
const at = (a: RigAnimation, t: number): FramePose => sampleAnimation({ ...a, loop: false }, t);
const smooth = (u: number): number => u * u * (3 - 2 * u);
const MASKS = COMPOSE_MASKS.map((m) => m.id);

// ---- 覆う所 ----
{
  const ids = (f: 'humanoid' | 'quadruped'): string[] => [...familyOf(f).bones.map((b) => b.id), 'faceTurn', 'gaze', 'lidL', 'lidR'];
  const has = (m: ComposeMask, ...l: string[]): boolean => l.every((x) => maskBones(m, 'humanoid').has(x)), not = (m: ComposeMask, ...l: string[]): boolean => l.every((x) => !maskBones(m, 'humanoid').has(x));
  check('maskBones: 上半身と下半身で、重ならずに全部になる（人型・四足）', (['humanoid', 'quadruped'] as const).every((f) => ids(f).every((id) => maskBones('all', f).has(id) && maskBones('upper', f).has(id) !== maskBones('lower', f).has(id))));
  check('maskBones: 上半身 = 胸から上と腕・下半身 = 足もと・腰・脚', has('upper', 'chest', 'neck', 'head', 'armUpperL', 'handR', 'lidL', 'mouth') && has('lower', 'root', 'hip', 'legUpperL', 'footR', 'tail', 'skirt'));
  check('maskBones: 両腕 = 左の腕 ＋ 右の腕', [...maskBones('arms', 'humanoid')].sort().join() === [...maskBones('armL', 'humanoid'), ...maskBones('armR', 'humanoid')].sort().join() && [...maskBones('armL', 'humanoid')].join() === 'armUpperL,armLowerL,handL');
  check('maskBones: 頭と顔は首から先・表情は顔のつまみと目とまゆ・口は口と下あご', has('head', 'neck', 'head', 'hairFront', 'faceTurn', 'jaw', 'browR') && not('head', 'chest', 'armUpperL') && [...maskBones('face', 'humanoid')].sort().join() === 'browL,browR,eyeL,eyeR,faceTurn,gaze,lidL,lidR' && [...maskBones('mouth', 'humanoid')].join() === 'mouth,jaw');
  check('maskBones: 揺れ物は sway の骨の全部', HUMANOID_BONES.every((b) => maskBones('sway', 'humanoid').has(b.id) === (b.sway !== undefined)));
  check('maskSlots: 覆う骨に付くスロット（表情には顔の絵も）', MASKS.every((m) => HUMANOID_SLOTS.every((s) => maskSlots(m).has(s.id) === (maskBones(m, 'humanoid').has(s.bone) || (m === 'face' && s.id === 'face')))) && maskSlots('mouth').has('mouth') && maskSlots('mouth').size === 2);
}

// ---- 手本: 時刻ごとの姿勢を、言葉どおりに混ぜる ----
const TOL: Readonly<Record<string, number>> = { rot: 0.25, tx: 0.002, ty: 0.002, sx: 0.004, sy: 0.004 };
const PROPS = ['rot', 'tx', 'ty', 'sx', 'sy'] as const;
const blankSwap = (s: SlotPose | undefined): boolean => !s || (!s.tag && !s.shape && s.pick === undefined);
interface Plan { s: number; e: number; f: number; o: ComposeOptions }
function planOf(base: RigAnimation, over: RigAnimation, part: Partial<ComposeOptions>): Plan {
  const o = { ...COMPOSE_DEFAULT, ...part }, D = base.duration, L = over.duration, s = o.start, e = o.repeat || s + L > D - 1e-6 ? D : s + L;
  const whole = base.loop && over.loop && s <= 1e-6 && e === D && Math.abs(D - Math.round(D / L) * L) <= 1e-6;
  return { s, e, f: whole ? 0 : Math.min(o.fade, (e - s) / 2), o };
}
function expected(base: RigAnimation, over: RigAnimation, { s, e, f, o }: Plan, t: number): FramePose {
  const b = at(base, t);
  if (t < s || t >= e) return b;
  const L = over.duration, c = Math.floor((t - s) / L + 1e-12), local = t - s - c * L, p = at(over, local), end = at(over, L), head = at(over, 0), g = Math.min(o.fade, L / 2);
  const w = o.amount * (f > 1e-4 ? (t < s + f ? smooth((t - s) / f) : t > e - f ? smooth((e - t) / f) : 1) : 1);
  // 1 回きりの動きを繰り返す時は、次の頭の fade 秒で、前の終わりからなじませる
  const joint = (v: number, v1: number, v0: number): number => (c > 0 && Math.abs(v1 - v0) > 1e-6 && g > 1e-6 && local < g ? v1 + (v - v1) * smooth(local / g) : v);
  const mix = (x: number, y: number, rest: number): number => (o.mode === 'add' ? (rest === 1 ? x * (1 + (y - 1) * w) : x + y * w) : x + (y - x) * w);
  const out: FramePose = { bones: { ...b.bones }, slots: { ...b.slots } };
  for (const id of maskBones(o.mask, base.family)) {
    const x = b.bones[id] ?? REST_BONE, y = p.bones[id] ?? REST_BONE, y1 = end.bones[id] ?? REST_BONE, y0 = head.bones[id] ?? REST_BONE;
    out.bones[id] = Object.fromEntries(PROPS.map((k) => [k, mix(x[k], joint(y[k], y1[k], y0[k]), REST_BONE[k])])) as unknown as typeof x;
  }
  for (const id of new Set([...Object.keys(b.slots), ...Object.keys(p.slots)])) {
    if (!maskSlots(o.mask).has(id) && !(o.mask === 'all' && id[0] === '@')) continue;
    const x = b.slots[id] ?? {}, y = p.slots[id] ?? {}, src = o.amount < 0.5 || (o.mode === 'add' && blankSwap(y)) ? x : y;
    const { tag, shape, level, pick } = src;
    out.slots[id] = {
      ...(tag ? { tag } : {}), ...(shape ? { shape } : {}), ...(level !== undefined && !blankSwap(src) ? { level } : {}), ...(pick !== undefined ? { pick } : {}),
      alpha: Math.min(1, Math.max(0, mix(x.alpha ?? 1, joint(y.alpha ?? 1, end.slots[id]?.alpha ?? 1, head.slots[id]?.alpha ?? 1), 1))),
      z: o.amount < 0.5 ? x.z ?? 0 : (y.z ?? 0) + (o.mode === 'add' ? x.z ?? 0 : 0),
    };
  }
  return out;
}
/** 2 つの姿勢の違いを、間引きの許しの何倍かで測る（出す絵・描く順が違えば 999）。 */
function ratio(a: FramePose, b: FramePose): number {
  let w = 0;
  for (const id of new Set([...Object.keys(a.bones), ...Object.keys(b.bones)])) for (const k of PROPS) w = Math.max(w, Math.abs((a.bones[id] ?? REST_BONE)[k] - (b.bones[id] ?? REST_BONE)[k]) / TOL[k]);
  for (const id of new Set([...Object.keys(a.slots), ...Object.keys(b.slots)])) {
    const x = a.slots[id] ?? {}, y = b.slots[id] ?? {}, pic = (s: SlotPose): string => JSON.stringify([s.tag || null, s.shape ?? 0, s.pick === undefined ? 0 : s.pick, blankSwap(s) ? 1 : s.level ?? 1, s.z ?? 0]);
    w = Math.max(w, Math.abs((x.alpha ?? 1) - (y.alpha ?? 1)) / 0.004, pic(x) === pic(y) ? 0 : 999);
  }
  return w;
}
/** 値が跳ぶ時刻の直前 2/1000 秒（跳ぶ直前の値を持たせる短い区間が入る）か。 */
function nearJump(base: RigAnimation, over: RigAnimation, { s, e }: Plan, t: number): boolean {
  const L = over.duration, near = (x: number): boolean => t < x + 1e-9 && x - t < 0.0021;
  if (near(s) || near(e)) return true;
  const c = Math.floor((t - s) / L), hit = (a: RigAnimation, by: number): boolean => a.tracks.some((tr) => tr.keys.some((k) => near(k.t + by))) || (a.slotTracks ?? []).some((st) => [...(st.alpha ?? []), ...(st.tags ?? []), ...(st.z ?? [])].some((k) => near(k.t + by)));
  return hit(base, 0) || hit(over, s + c * L) || hit(over, s + (c + 1) * L);
}

// ---- 組み込みの動きどうし ----
{
  const PAIRS: readonly [string, Partial<ComposeOptions>][] = [
    ['wave', {}], ['wave', { mask: 'armR', start: 0.3, repeat: false }], ['run', { mask: 'lower', amount: 0.5 }], ['talk-big', { mask: 'head', mode: 'add', fade: 0.3 }], ['shrug', { mask: 'upper', start: 0.1 }], ['joy', { mask: 'all', start: 0.2, amount: 0.7, repeat: false }],
  ];
  const QUADS: readonly [string, Partial<ComposeOptions>][] = [['quad-tail-wag', { mask: 'sway' }], ['quad-bark', { mask: 'head', start: 0.2, repeat: false }], ['quad-stretch', { mask: 'all', amount: 0.5 }]];
  let n = 0, bad = '', free = '', outside = 0, inside = 0, insideAt = '', kept = '', zero = '';
  for (const base of PRESET_ANIMATIONS) for (const [id, o] of base.family === 'quadruped' ? QUADS : PAIRS) {
    const over = find(id), r = composeMotion(base, over, o), p = planOf(base, over, o), bones = maskBones(p.o.mask, base.family), slots = maskSlots(p.o.mask), name = `${base.id} ＋ ${id} ${JSON.stringify(o)}`;
    n++;
    if (!valid(r) || r.duration !== base.duration || r.loop !== base.loop || r.name !== base.name || r.id !== base.id) bad ||= `${name} ${problems(r)}`;
    if (composeMotion(base, over, { ...o, amount: 0 }) !== base) zero ||= name;
    // 覆わない骨とスロットの行は、同じ物のまま（同じスロットの行が 2 本ある動きは、1 本にまとまるので、出る絵で見る）
    const twins = new Set((base.slotTracks ?? []).map((st) => st.slot).filter((s, i, l) => l.indexOf(s) !== i));
    if (!base.tracks.every((tr) => bones.has(tr.bone) || r.tracks.includes(tr)) || !r.tracks.every((tr) => bones.has(tr.bone) || base.tracks.includes(tr))) free ||= `骨 ${name}`;
    if (!(base.slotTracks ?? []).every((st) => slots.has(st.slot) || twins.has(st.slot) || r.slotTracks!.includes(st))) free ||= `絵 ${name}`;
    for (const t of times(base, 48)) {
      if (t < p.s || t >= p.e) { outside = Math.max(outside, far(at(r, t), at(base, t))); continue; }
      if (nearJump(base, over, p, t)) continue;
      const v = ratio(at(r, t), expected(base, over, p, t));
      if (v > inside) { inside = v; insideAt = `${name} ${t.toFixed(3)}`; }
    }
    // 混ざらない所のキーは、重ねる動きのキーのまま（時刻だけずれる）。なじませる所にまたがる最後の 1 つは、曲線を途中で切るので値だけを見る
    if ((o.amount ?? 1) === 1 && p.o.mode === 'replace') for (const tr of over.tracks) if (bones.has(tr.bone)) tr.keys.forEach((k, i) => {
      const t = p.s + k.t, next = tr.keys[i + 1];
      if (t <= p.s + p.f + 1e-6 || t >= p.e - p.f - 1e-6 || k.t < 1e-6 || k.t > over.duration - 1e-6) return;
      const got = row(r, tr.bone, tr.prop)?.find((x) => Math.abs(x.t - t) < 1e-9), whole = next && p.s + next.t <= p.e - p.f + 1e-6;
      if (!got || got.v !== k.v || (whole && JSON.stringify({ ...got, t: 0 }) !== JSON.stringify({ ...k, t: 0 }))) kept ||= `${name} ${tr.bone}.${tr.prop} ${t}`;
    });
  }
  check(`組み込みの動きへの重ね合わせ ${n} 組: validateAnimation が空・長さと繰り返しと名前は元のまま`, !bad, bad);
  check('覆わない骨とスロットの行は 1 つも変わらない（同じ物のまま）', !free, free);
  check('重ねる間の外は、元の動きと同じ', outside < 1e-9, String(outside));
  // 許し（角度 0.25 度・位置 0.002・倍率 0.004）は、1/24 秒ごとの標本で守る。標本と標本の間は、その 2 倍まで
  check('重ねる間の中は、手本どおり（間引きの許しの 2 倍以内）', inside <= 2, `最大 ${inside.toFixed(3)} 倍 ${insideAt}`);
  check('混ざらない所のキーは、重ねる動きのキーのまま（時刻だけずれる）', !kept, kept);
  check('amount: 0 は、同じ動きのまま', !zero, zero);
}

// ---- 重ねない時 ----
{
  const walk = find('walk'), wave = find('wave');
  check('骨格の型が違う・重ねる間が無い時は、同じ動きのまま', composeMotion(walk, find('quad-walk')) === walk && composeMotion(walk, wave, { start: walk.duration }) === walk && composeMotion(walk, wave, { start: 99 }) === walk);
  check('数でない指定は既定の値・範囲の外は端の値', JSON.stringify(composeMotion(walk, wave, { start: Number.NaN, amount: Number.NaN, fade: Number.NaN })) === JSON.stringify(composeMotion(walk, wave)) && JSON.stringify(composeMotion(walk, wave, { start: -1, amount: 9 })) === JSON.stringify(composeMotion(walk, wave)));
  const before = JSON.stringify([walk, wave]);
  composeMotion(walk, wave, { mask: 'all', mode: 'add', start: 0.2 });
  check('元の動きも重ねる動きも書き換えない', JSON.stringify([walk, wave]) === before);
}

// ---- 端（fade）と、重ねる動きの長さ ----
{
  const base: RigAnimation = { ...one(false, 4), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: keysOf([0, 0], [2, 10], [4, -10]) }, { bone: 'head', prop: 'rot', keys: keysOf([0, 5]) }] };
  const over: RigAnimation = { ...one(false, 1), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 80, ease: 'linear' }, { t: 1, v: 100 }] }, { bone: 'armUpperR', prop: 'sy', keys: keysOf([0, 1.5]) }] };
  const r = composeMotion(base, over, { mask: 'arms', start: 1, fade: 0.2, repeat: false }), v = (a: RigAnimation, t: number): number => sampleKeys(row(a, 'armUpperL')!, t);
  check('重ねる動きが短い（繰り返さない）: 間は start〜start＋長さ。入り終わった所から、重ねる動きの値', Math.abs(v(r, 1.5) - 90) < 1e-9 && Math.abs(v(r, 1.2) - 84) < 1e-9 && Math.abs(v(r, 1.8) - 96) < 1e-9 && Math.abs(v(r, 2.5) - v(base, 2.5)) < 1e-9, text(row(r, 'armUpperL')));
  check('重ねる動きに在って元に無い行は、基準の値からなじむ', Math.abs(sampleKeys(row(r, 'armUpperR', 'sy')!, 1.5) - 1.5) < 1e-9 && sampleKeys(row(r, 'armUpperR', 'sy')!, 0.9) === 1 && sampleKeys(row(r, 'armUpperR', 'sy')!, 2.1) === 1);
  // 端で値が飛ばない: 1/1000 秒ごとの変わり方が、なじませのいちばん急な所（1.5 × 差 ÷ fade）を超えない
  const jump = (a: RigAnimation, from: number, to: number): number => { let m = 0; for (let t = from; t < to; t += 0.001) m = Math.max(m, Math.abs(v(a, t + 0.001) - v(a, t))); return m; };
  const steep = (1.5 * 100) / 0.2 / 1000 + 0.03;
  check('重ねる間の始まりと終わりで、値が飛ばない', jump(r, 0.9, 1.3) <= steep * 1.1 && jump(r, 1.7, 2.1) <= steep * 1.1, `${jump(r, 0.9, 1.3).toFixed(3)}・${jump(r, 1.7, 2.1).toFixed(3)} ≤ ${steep.toFixed(3)}`);
  const hard = composeMotion(base, over, { mask: 'arms', start: 1, fade: 0, repeat: false });
  check('fade 0: start でちょうど切り替わる・終わりちょうどで元に戻る', v(hard, 1) === 80 && Math.abs(v(hard, 0.998) - v(base, 0.998)) < 1e-6 && Math.abs(v(hard, 1.998) - 99.96) < 1e-6 && Math.abs(v(hard, 2) - 10) < 1e-9 && valid(hard), text(row(hard, 'armUpperL')));
  const long = composeMotion({ ...base, duration: 4 }, { ...over, duration: 6, tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 6, v: 60 }] }] }, { start: 1, fade: 0.2 });
  check('重ねる動きの方が長い: 元の終わりで切る（長さは伸びない）・終わりは元の姿勢へなじむ', long.duration === 4 && Math.abs(v(long, 3) - 20) < 1e-9 && Math.abs(v(long, 4) - -10) < 1e-9 && valid(long), text(row(long, 'armUpperL')));
  const short = composeMotion(base, over, { start: 1.9, fade: 9, repeat: false });
  check('fade が間より長い時は、半分ずつ', valid(short) && Math.abs(v(short, 2.4) - 90) < 0.3 && Math.abs(v(short, 1.9) - v(base, 1.9)) < 1e-9, String(v(short, 2.4)));
}

// ---- 繰り返し ----
{
  const loop: RigAnimation = { ...one(true, 0.5), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: keysOf([0, 0], [0.25, 30], [0.5, 0]) }] }, stand = one(true, 2);
  const r = composeMotion(stand, loop), v = (a: RigAnimation, t: number): number => sampleKeys(row(a, 'armUpperL')!, t);
  check('ちょうど整数回で収まる繰り返しどうしは、なじませない（どの周も重ねる動きのまま・継ぎ目がつながる）', valid(r) && times(r, 96).every((t) => Math.abs(v(r, t) - v(loop, t % 0.5)) < 1e-9), text(row(r, 'armUpperL')));
  const odd = composeMotion({ ...stand, duration: 1.7 }, loop);
  check('整数回で収まらない時も、繰り返しの継ぎ目（0 と長さ）で値が飛ばない', valid(odd) && Math.abs(v(odd, 0) - v(odd, 1.7)) < 1e-9 && Math.abs(v(odd, 1.699)) < 0.1 && Math.abs(v(odd, 0.75) - 30) < 1e-9);
  const swing: RigAnimation = { ...one(false, 0.5), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 0.5, v: 60 }] }] };
  const s = composeMotion({ ...stand, loop: false }, swing, { fade: 0.1 });
  let step = 0;
  for (let t = 0.4; t < 1.2; t += 0.001) step = Math.max(step, Math.abs(v(s, t + 0.001) - v(s, t)));
  check('1 回きりの動きを繰り返す時は、次の周の頭でなじませる（終わりの 60 度 → 頭の 0 度が飛ばない）', valid(s) && Math.abs(v(s, 0.5) - 60) < 0.3 && Math.abs(v(s, 0.75) - 30) < 0.01 && step < 1.2, `1/1000 秒で最大 ${step.toFixed(3)} 度`);
  check('fade 0 なら、次の周の頭で跳ぶ', (() => { const x = composeMotion({ ...stand, loop: false }, swing, { fade: 0 }); return valid(x) && Math.abs(v(x, 0.498) - 59.76) < 1e-6 && v(x, 0.5) === 0; })());
}

// ---- 跳ぶ変わり方（step）が混ざる ----
{
  const base: RigAnimation = { ...one(false, 2), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'step' }, { t: 0.5, v: 20, ease: 'step' }, { t: 1.5, v: -20 }] }] };
  const over: RigAnimation = { ...one(false, 2), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 10, ease: 'step' }, { t: 1.25, v: 40 }] }] };
  const r = composeMotion(base, over, { mask: 'head', amount: 0.5, fade: 0 }), v = (t: number): number => sampleKeys(row(r, 'head')!, t);
  check('step の列と混ぜても、跳ぶ所は跳びのまま・ほかはなめらかなまま', valid(r) && Math.abs(v(0.498) - 2.49) < 0.05 && Math.abs(v(0.5) - 12.5) < 0.05 && Math.abs(v(1.248) - 15) < 0.05 && Math.abs(v(1.25) - 30) < 0.05 && Math.abs(v(1.5) - 10) < 0.05, `${v(0.498).toFixed(2)}→${v(0.5).toFixed(2)}・${v(1.248).toFixed(2)}→${v(1.25).toFixed(2)}`);
}

// ---- 口だけ ----
{
  const len = 1.4, talk: RigAnimation = {
    ...one(false, len), tracks: [{ bone: 'mouth', prop: 'sy', keys: keysOf([0, 0.7], [0.7, 1.3], [1.4, 0.7]) }, { bone: 'jaw', prop: 'rot', keys: keysOf([0, 0], [0.7, 9], [1.4, 0]) }, { bone: 'armUpperL', prop: 'rot', keys: keysOf([0, 99]) }],
    slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.2, tag: 'open', shape: 'a', level: 0.8 }, { t: 1.3, tag: 'closed', shape: 'n' }] }, { slot: 'eyeL', tags: [{ t: 0, tag: 'closed' }] }],
  };
  const o = { mask: 'mouth', mode: 'replace', start: 0, fade: 0, repeat: false } as const;
  for (const id of ['walk', 'talk', 'hit', 'think']) {
    const base = extendMotion(find(id), len), r = composeMotion(base, talk, o), D = base.duration;
    const mouth = (a: RigAnimation, t: number): string => { const p = at(a, t); return JSON.stringify([p.slots.mouth?.tag ?? null, p.slots.mouth?.shape ?? 0, (p.bones.mouth?.sy ?? 1).toFixed(6), (p.bones.jaw?.rot ?? 0).toFixed(6)]); };
    const rest = (a: RigAnimation, t: number): FramePose => { const p = at(a, t); return { bones: Object.fromEntries(Object.entries(p.bones).filter(([k]) => k !== 'mouth' && k !== 'jaw')), slots: Object.fromEntries(Object.entries(p.slots).filter(([k]) => k !== 'mouth' && k !== 'jaw')) }; };
    const list = times(r, 60).filter((t) => !nearJump(base, talk, planOf(base, talk, o), t));
    check(`mask mouth（${id}）: 口の絵と一緒に、口と下あごの骨も入れ替わる。ほかは変わらない`, valid(r) && list.every((t) => mouth(r, t) === mouth(t < Math.min(len, D) ? talk : base, t)) && list.every((t) => far(rest(r, t), rest(base, t)) < 1e-9), problems(r));
  }
  const flat = composeMotion(find('talk'), { ...talk, tracks: [], duration: 2.8 }, o);
  check('mask mouth: 重ねる声に口の骨の行が無ければ、元の動きの口の骨の動きは消えて基準に戻る', !flat.tracks.some((tr) => tr.bone === 'mouth' || tr.bone === 'jaw') && find('talk').tracks.some((tr) => tr.bone === 'mouth' || tr.bone === 'jaw'));
}

// ---- 絵の行・合図 ----
{
  const tags = (...l: [number, SwapKey['tag']][]): SwapKey[] => l.map(([t, tag]) => ({ t, tag })), show = (a: RigAnimation): string => (a.slotTracks?.[0]?.tags ?? []).map((k) => `${+k.t.toFixed(3)}${k.tag}`).join();
  const base: RigAnimation = { ...one(true, 2), slotTracks: [{ slot: 'handL', tags: tags([0, 'open'], [1.5, 'closed']) }], events: [{ t: 0.5, name: 'step' }] };
  const over: RigAnimation = { ...one(false, 0.5), slotTracks: [{ slot: 'handL', tags: tags([0.1, 'closed']), z: [{ t: 0.1, z: 7 }] }], events: [{ t: 0.1, name: 'hit' }, { t: 0.5, name: 'hit' }] };
  const r = composeMotion(base, over, { start: 0.5, repeat: false });
  check('絵の差し替え: 重ねる間だけ入れ替わる（重ねる動きがまだ指していない間は「そのまま」・終わったら元の絵）', show(r) === '0open,0.5null,0.6closed,1open,1.5closed' && r.slotTracks![0].z!.map((k) => `${+k.t.toFixed(3)}:${k.z}`).join() === '0.6:7,1:0' && valid(r), show(r));
  check('絵の差し替え（足す）: 重ねる動きが指していない間は、元の絵のまま', show(composeMotion(base, over, { mode: 'add', start: 0.5, repeat: false })) === '0open,0.6closed,1open,1.5closed', show(composeMotion(base, over, { mode: 'add', start: 0.5, repeat: false })));
  check('絵の差し替え: 効きが半分より小さい時は、元の絵のまま', composeMotion(base, over, { amount: 0.4, start: 0.5 }).slotTracks === base.slotTracks);
  check('合図: 重ねる間の分を足す（1 回きりの動きの終わりちょうども）', composeMotion(base, over, { start: 0.5, repeat: false }).events!.map((e) => `${+e.t.toFixed(3)}${e.name}`).join() === '0.5step,0.6hit,1hit');
  check('合図: 繰り返す分も入る（繰り返す動きの長さの時刻は 0 と同じ所なので、入れない）', composeMotion(base, over, { start: 0.5 }).events!.map((e) => `${+e.t.toFixed(3)}${e.name}`).join() === '0.5step,0.6hit,1hit,1.1hit,1.5hit,1.6hit', JSON.stringify(composeMotion(base, over, { start: 0.5 }).events));
  const { events: _, ...plain } = base;
  check('合図: どちらにも無ければ、付かない・元に自分の合図が無ければ、重ねる動きの分だけになる', composeMotion(plain, { ...over, events: undefined }).events === undefined && composeMotion(plain, over, { repeat: false }).events!.every((e) => e.name === 'hit'));
  const many = Array.from({ length: EVENT_MAX - 1 }, (_x, i) => ({ t: i / 200, name: 'a' }));
  check(`合図: 合わせて ${EVENT_MAX} 個まで`, composeMotion({ ...base, events: many }, over, { start: 1 }).events!.length === EVENT_MAX);
}

// ---- でたらめな動きを、手本と比べる ----
{
  const d = dice(51);
  let bad = '', most = 0, mostAt = '', over1 = 0, count = 0, outside = 0;
  for (let i = 0; i < 700; i++) {
    const step = i % 2 === 1, base = randomMotion(d, { step }), over = randomMotion(d, { step, id: 'user-00000002' });
    const o: Partial<ComposeOptions> = { mask: d.pick(MASKS), mode: d.pick(['replace', 'add'] as const), start: d() < 0.5 ? 0 : d() * base.duration, amount: d() < 0.5 ? 1 : d(), fade: d() < 0.3 ? 0 : d() * 0.4, repeat: d() < 0.5 };
    const before = JSON.stringify([base, over]), r = composeMotion(base, over, o), p = planOf(base, over, o);
    if (JSON.stringify([base, over]) !== before) bad ||= `${i} 書き換えた`;
    if (!valid(r)) { bad ||= `${i} ${problems(r)}`; continue; }
    if (r === base) continue;
    const bones = maskBones(p.o.mask, 'humanoid');
    if (!base.tracks.every((tr) => bones.has(tr.bone) || r.tracks.includes(tr))) bad ||= `${i} 覆わない行が変わった`;
    for (const t of times(base, 40)) {
      if (nearJump(base, over, p, t)) continue;
      const v = ratio(at(r, t), expected(base, over, p, t));
      count++;
      if (t < p.s || t >= p.e) outside = Math.max(outside, v);
      if (v > 1.0001) over1++;
      if (v > most) { most = v; mostAt = `${i} ${JSON.stringify(o)} ${t.toFixed(4)}`; }
    }
  }
  check('でたらめな 700 組（跳び・行き過ぎる曲線つき）: 検査が空・書き換えない・覆わない行は同じ物', !bad, bad);
  check('でたらめな 700 組: 重ねる間の外は元と同じ', outside < 1e-6, String(outside));
  check('でたらめな 700 組: 重ねる間の中は手本どおり（許しの 2.5 倍以内。どれかの行が許しを超える時刻は 100 に 1 つより少ない）', most <= 2.5 && over1 * 100 < count, `最大 ${most.toFixed(3)} 倍（${mostAt}）・許しを超えた ${over1}／${count}`);
}

// ---- 長く並べる ----
{
  let bad = '', worst = 0, worstAt = '';
  for (const a of PRESET_ANIMATIONS) {
    const r = extendMotion(a, a.duration * 3.3);
    if (!valid(r)) bad ||= `${a.id} ${problems(r)}`;
    if (a.loop ? Math.abs(r.duration - a.duration * 4) > 1e-9 || !r.loop : Math.abs(r.duration - a.duration * 3.3) > 1e-9) bad ||= `${a.id} 長さ ${r.duration}`;
    for (const t of times(r, 48)) { const v = far(at(r, t), a.loop ? sampleAnimation(a, t) : at(a, Math.min(t, a.duration))); if (v > worst) { worst = v; worstAt = `${a.id} ${t}`; } }
    if (a.loop && listRefs(r).length > listRefs(a).length * 4) bad ||= `${a.id} キーが増えすぎ`;
  }
  check('extendMotion（組み込み全部・3.3 倍）: 繰り返す動きは回数を切り上げて 4 周・どの時刻も同じ位相の姿勢。1 回きりは終わりの姿勢のまま伸びる', !bad && worst < 1e-9, bad || `${worst} ${worstAt}`);
  const walk = find('walk');
  check('extendMotion: 元の方が長い・同じ・数でない時は、同じ動きのまま', extendMotion(walk, 0.5) === walk && extendMotion(walk, walk.duration) === walk && extendMotion(walk, Number.NaN) === walk);
  check('extendMotion: 20 秒に入る周まで', Math.abs(extendMotion(walk, 99).duration - 19.8) < 1e-9 && extendMotion({ ...walk, duration: 12, tracks: [] }, 20).duration === 12);
  const dense: RigAnimation = { ...one(true, 1), tracks: [{ bone: 'head', prop: 'rot', keys: Array.from({ length: 601 }, (_, i): Key => ({ t: i / 600, v: Math.sin((i * Math.PI) / 300), ease: 'linear' })) }] };
  dense.tracks[0].keys[600].v = dense.tracks[0].keys[0].v;
  const cut = extendMotion(dense, 9);
  check(`extendMotion: 1 行 ${MOTION_MAX_KEYS} 個に入る周まで`, cut.duration === 3 && row(cut, 'head')!.length <= MOTION_MAX_KEYS && valid(cut), `${cut.duration} 秒・${row(cut, 'head')!.length} 個`);
  const ev = extendMotion({ ...one(true, 1), events: [{ t: 0.25, name: 'step' }, { t: 1, name: 'land' }] }, 3);
  check('extendMotion: 合図も周の数だけ並ぶ（長さの時刻の合図は、次の周の頭）', ev.events!.map((e) => `${e.t}${e.name}`).join() === '0land,0.25step,1land,1.25step,2land,2.25step', JSON.stringify(ev.events));
}

// ---- 端数の付いた時刻 ----
{
  // 時刻が切り口からちょうど 1e-6 秒離れていると（小数 6 桁に丸めた動きの 0.249999 と 0.25 など）、「同じ時刻か」の判定が足し算の丸めでどちらにも転ぶ。そこで終わりのキーが見つからず、例外で落ちていた
  const keys = keysOf([0, 0], [0.3, 2], [0.5, 1], [0.7, 4], [1, 3]);
  let bad = '', n = 0;
  for (const mid of [0, 0.3, 0.5, 0.7, 1]) for (let i = -30; i <= 30; i++) for (let w = 1; w <= 40; w++) {
    const from = mid + i * 1e-7, to = from + w * 1e-7, name = `${mid} の ${i}e-7 から幅 ${w}e-7`;
    n++;
    try {
      const r = sliceKeys(keys, from, to), a = r[0], b = r[r.length - 1];
      if (to - from > 1e-6 ? r.length < 2 || Math.abs(a.t - from) > 1.001e-6 || b.t !== to || !r.every((k, j) => !j || k.t > r[j - 1].t) || Math.abs(a.v - sampleKeys(keys, from)) > 1e-3 || Math.abs(b.v - sampleKeys(keys, to)) > 1e-3 : r.length > 0) bad ||= `${name}: ${JSON.stringify(r)}`;
    } catch (e) { bad ||= `${name}: ${(e as Error).message}`; }
  }
  check('sliceKeys: 元のキーのすぐそば（1e-7 秒きざみ・幅 4e-6 秒まで）で切っても、両端のキーがそろう', !bad, bad || `${n} 通り`);

  // 組み込みの動きの、頭・終わり・途中のキーを 1e-6 秒だけずらした物（丸めた動きの形）を、並べる・回す・重ねる
  let worst = 0, worstAt = '', ops = 0;
  const off = (a: RigAnimation, by: number): RigAnimation => ({ ...a, tracks: a.tracks.map((tr) => ({ ...tr, keys: tr.keys.map((k, i) => ({ ...k, t: Math.min(a.duration, Math.max(0, k.t + (i % 2 ? -by : by))) })) })) });
  for (const src of PRESET_ANIMATIONS) for (const by of [1e-6, -1e-6]) {
    const a = off(src, by), D = a.duration, cut = src.tracks[0].keys[src.tracks[0].keys.length >> 1].t;
    if (!valid(a)) continue;
    const turned = [D / 3, cut, D - cut].map((dt): [string, RigAnimation, (t: number) => number] => [`回す ${dt}`, shiftMotion(a, dt), (t) => (a.loop ? (t - dt + D) % D : -1)]);
    const cases: [string, RigAnimation, (t: number) => number][] = [['並べる', extendMotion(a, D * 2.3), (t) => (a.loop ? t % D : Math.min(t, D))], ...turned, ['重ねる', composeMotion(a, a, { mask: 'all', start: cut, fade: 0, repeat: true }), (t) => (t < cut ? t : (t - cut) % D)]];
    for (const [name, r, from] of cases) {
      ops++;
      if (!valid(r)) bad ||= `${src.id} ${by} ${name} ${problems(r)}`;
      for (const t of times(r, 12)) {
        const x = from(t), near = (k: { t: number }): boolean => Math.abs(k.t - x) < 0.0021;
        if (x < 0 || x < 0.0021 || x > D - 0.0021 || t > r.duration - 0.0021 || Math.abs(t - cut) < 0.0021 || a.tracks.some((tr) => tr.keys.some(near)) || a.slotTracks?.some((st) => [...(st.alpha ?? []), ...(st.tags ?? []), ...(st.z ?? [])].some(near))) continue;
        const v = far(at(r, t), at(a, x));
        if (v > worst) { worst = v; worstAt = `${src.id} ${by} ${name} ${t}`; }
      }
    }
  }
  check('組み込み全部の、キーを 1e-6 秒ずらした物: 並べる・回す・重ねるが落ちない・検査が空・姿勢は元の同じ位相の物', !bad && worst < 0.01 && ops > 500, bad || `${ops} 回・最大の差 ${worst.toExponential(1)} ${worstAt}`);
}

// ---- 操作の列（重ねる・並べるを、回す・動かす・消すと続ける）----
{
  const d = dice(52);
  let bad = '', ops = 0;
  for (let i = 0; i < 200 && !bad; i++) {
    let a = randomMotion(d, { step: true, grid: d() < 0.5 });
    for (let j = 0; j < 6 && !bad; j++) {
      const n = d.int(0, 6), b = randomMotion(d, { step: true, id: 'user-00000002' }), refs = listRefs(a).filter(() => d() < 0.4), before = JSON.stringify([a, b]);
      const o: Partial<ComposeOptions> = { mask: d.pick(MASKS), mode: d.pick(['replace', 'add'] as const), start: d() < 0.4 ? 0 : d() * a.duration * 1.1, amount: d.pick([0, 0.4, 0.5, 1]), fade: d.pick([0, 0.05, 0.4]), repeat: d() < 0.5 };
      const next = n < 3 ? composeMotion(a, b, o) : n === 3 ? extendMotion(a, a.duration * (1 + d() * 2)) : n === 4 ? shiftMotion(a, d() * 4 - 2) : n === 5 ? moveRefs(a, refs, d() - 0.5).anim : deleteRefs(a, refs);
      ops++;
      if (JSON.stringify([a, b]) !== before) bad = `${i}/${j}: 操作 ${n} が元の動きを書き換えた`;
      else if (!valid(next)) bad = `${i}/${j}: 操作 ${n} の後 ${problems(next)}`;
      else try { motionFromJson(motionToJson(next)); } catch (e) { bad = `${i}/${j}: 操作 ${n} の後、保存した物が開けない ${(e as Error).message}`; }
      a = next;
    }
  }
  check('重ねる・並べる・回す・動かす・消すを続けても、毎回 検査が空・元の動きを書き換えない・保存して開ける', !bad && ops === 1200, bad || `${ops} 回`);
}

// ---- 速さ ----
{
  const walk = extendMotion(find('walk'), 19), run = find('run'), wave = find('wave');
  const cases: readonly [string, () => RigAnimation][] = [
    ['歩き ＋ 手を振る（両腕）', () => composeMotion(walk, wave)], ['歩き ＋ 走り（全部・半分）', () => composeMotion(walk, run, { mask: 'all', amount: 0.5 })], ['歩き ＋ 走り（全部・足す）', () => composeMotion(walk, run, { mask: 'all', mode: 'add' })],
  ];
  for (const [name, f] of cases) { const ms = median(f, 9, 2); check(`速さ: ${walk.duration.toFixed(1)} 秒・${listRefs(walk).length} キーの動きで ${name} が 300 ms 以内`, ms <= 300 && valid(f()), `${ms.toFixed(0)} ms（真ん中の値）`); }
  check('長さの上限は 20 秒', MOTION_MAX_SECONDS === 20);
}

done();
