// Run with: node --experimental-strip-types --no-warnings tests/pro-curve.test.ts
// 自由な補間・動きの新しい項目（曲線・口の形・名指し・合図）の通り道・キーの間引き（docs/assetmaker/pro-contract.md §1.2・§1.4）の試験。
// 新しい項目の無い動きが今と同じ事は、変更前のコードの写しとの比べと、変更前のコード（da43968）で計算した目印（sha256 の頭 10 字）の両方で確かめる。
// 組み込みの動きをわざと変えた時は、FAIL の行の後ろに出る新しい目印へ書き換える（動きを足すだけなら変わらない）。
import { createHash } from 'node:crypto';
import { sampleAnimation, sampleKeys, validateAnimation } from '../src/rig/anim.ts';
import { bezierEase, cleanCurve, CURVE_PRESETS, CURVE_Y_MAX, CURVE_Y_MIN, curveOfEase, nearEase, sameCurve } from '../src/rig/curve.ts';
import { reduceKeys } from '../src/rig/key-reduce.ts';
import {
  applyPoseAt, closeLoop, deleteKeys, duplicateMotion, motionFromUnknown, motionToJson, moveKeys, newMotion, setDuration, setEase, setKeysAt, simplifyMotion,
} from '../src/rig/motion-edit.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { REST_BONE, RigError } from '../src/rig/types.ts';
import { ownMotionSig } from '../src/rig/ui-motion-model.ts';
import type { BoneProp, Ease, EaseCurve, FramePose, Key, RigAnimation, RigStoreEvent, SwapKey } from '../src/rig/types.ts';
import { removePresetHands } from './without-hands.ts';

removePresetHands(); // 目印は、手の形を足す前に取った値（手の形は rig-hands.test.ts で見る）

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 10);
/** 1/1,000,000 に丸めた JSON の目印。 */
const near = (v: unknown): string => hash(JSON.stringify(v, (_k, x: unknown) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 || 0 : x)));
/** JSON そのままの目印（1 バイトも変わらない）。 */
const raw = (v: unknown): string => hash(JSON.stringify(v));
/** 決まった乱数（0〜1）。 */
let seed = 1;
const rnd = (): number => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const valid = (a: RigAnimation): boolean => validateAnimation(a).length === 0;
const problems = (a: RigAnimation): string => validateAnimation(a).join(' / ');
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
/** 前からの変わり方の式（変更前のコードの写し）。 */
function oldEase(u: number, e: Ease): number {
  switch (e) {
    case 'linear': return u;
    case 'in': return u * u;
    case 'out': return 1 - (1 - u) * (1 - u);
    case 'step': return 0;
    default: return u * u * (3 - 2 * u);
  }
}
/** キーの読み取り（変更前のコードの写し）。 */
function oldSample(keys: readonly Key[], time: number): number {
  const n = keys.length;
  if (n === 0) return 0;
  if (time <= keys[0].t) return keys[0].v;
  if (time >= keys[n - 1].t) return keys[n - 1].v;
  let i = 0;
  while (i < n - 2 && time >= keys[i + 1].t) i++;
  const a = keys[i]; const b = keys[i + 1]; const span = b.t - a.t;
  if (!(span > 0)) return b.v;
  const e = a.ease ?? 'inOut';
  return e === 'step' ? a.v : a.v + (b.v - a.v) * oldEase((time - a.t) / span, e);
}

// ---- 曲線の計算 ----
{
  const us = Array.from({ length: 101 }, (_, i) => i / 100);
  const curves: EaseCurve[] = [...CURVE_PRESETS.map((p) => p.curve), [0, 0, 1, 1], [1, 0, 0, 1], [0, 1, 1, 0], [1, 1, 1, 1], [0, 0, 0, 0], [1, -1, 0, 2], [0.5, 0, 0.5, 1]];
  check('bezierEase: 始めは 0・終わりは 1・外は端の値', curves.every((c) => bezierEase(c, 0) === 0 && bezierEase(c, 1) === 1 && bezierEase(c, -3) === 0 && bezierEase(c, 7) === 1 && bezierEase(c, NaN) === 0));
  let far = 0;
  for (const e of ['linear', 'in', 'out', 'inOut'] as const) for (const u of us) far = Math.max(far, Math.abs(bezierEase(curveOfEase(e)!, u) - oldEase(u, e)));
  check('curveOfEase: 前からの変わり方と同じ形の曲線になる（差 1e-9 以下）・step は曲線に無い', far < 1e-9 && curveOfEase('step') === null, far.toExponential(1));
  // 曲線の上の点から作った答えと比べる（x(s) → y(s)）
  const point = (c: EaseCurve, s: number): [number, number] => { const w = 1 - s; return [3 * w * w * s * c[0] + 3 * w * s * s * c[2] + s ** 3, 3 * w * w * s * c[1] + 3 * w * s * s * c[3] + s ** 3]; };
  let worst = 0; let steep = 0; let bad = '';
  for (let q = 0; q < 4000; q++) {
    const c: EaseCurve = [rnd(), rnd() * 3 - 1, rnd(), rnd() * 3 - 1];
    for (let k = 1; k < 20; k++) {
      const s = k / 20; const [x, y] = point(c, s); const d = Math.abs(bezierEase(c, x) - y);
      // 時間がほとんど進まない所（傾きがほぼ 0）は、y の差が大きく見える。それでも 1/100 には収まる
      const slope = 3 * (1 - s) ** 2 * c[0] + 6 * (1 - s) * s * (c[2] - c[0]) + 3 * s * s * (1 - c[2]);
      if (slope > 0.02) { if (d > worst) { worst = d; bad = `${c.map((v) => v.toFixed(3)).join()} s=${s}`; } } else steep = Math.max(steep, d);
    }
  }
  check('bezierEase: でたらめな曲線 4,000 本で、曲線の上の点と合う', worst < 1e-8 && steep < 0.01, `差 ${worst.toExponential(1)}（${bad}）・急な所 ${steep.toExponential(1)}`);
  // 一番むずかしい形（真ん中で時間が止まる）でも、値は戻らず・真ん中は 1/2
  const hard = us.map((u) => bezierEase([1, 0, 0, 1], u));
  check('bezierEase: 真ん中で垂直に立つ曲線も、戻らずに進む', hard.every((v, i) => i === 0 || v >= hard[i - 1] - 1e-9) && Math.abs(bezierEase([1, 0, 0, 1], 0.5) - 0.5) < 1e-6 && Math.abs(bezierEase([1, 0, 0, 1], 0.25) + bezierEase([1, 0, 0, 1], 0.75) - 1) < 1e-6);
  check('bezierEase: ためと行き過ぎは 0〜1 の外へ出る', Math.min(...us.map((u) => bezierEase([0.36, 0, 0.66, -0.56], u))) < -0.05 && Math.max(...us.map((u) => bezierEase([0.34, 1.56, 0.64, 1], u))) > 1.05);
  const one = us.map((u) => bezierEase([0.17, -0.4, 0.21, 1.7], u));
  check('bezierEase: 同じ引数なら必ず同じ値（ほかの曲線を挟んでも）', us.every((u, i) => { bezierEase(curves[i % curves.length], u); return Object.is(bezierEase([0.17, -0.4, 0.21, 1.7], u), one[i]); }));

  check('cleanCurve: 4 つの有限な数でなければ null', [null, undefined, 'x', 3, {}, [], [0, 0, 1], [0, 0, 1, 1, 1], [0, 0, 1, '1'], [0, NaN, 1, 1], [0, 0, Infinity, 1], [0, null, 1, 1], { 0: 0, 1: 0, 2: 1, 3: 1, length: 4 }].every((v) => cleanCurve(v) === null));
  check('cleanCurve: x は 0〜1・y は -1〜2 に収め、1/1000 に丸める・-0 にしない', same(cleanCurve([-5, -5, 5, 5]), [0, -1, 1, 2]) && same(cleanCurve([0.12345, 0.98765, 1 / 3, 2 / 3]), [0.123, 0.988, 0.333, 0.667]) && Object.is(cleanCurve([0, -0.0001, 1, -0])![1], 0) && Object.is(cleanCurve([0, 0, 1, -0])![3], 0));
  check('cleanCurve: 2 回かけても同じ・元の列を書き換えない', (() => { const v = [0.1234, 5, 0.9, -7]; const a = cleanCurve(v)!; return same(cleanCurve(a), a) && same(v, [0.1234, 5, 0.9, -7]) && cleanCurve(a) !== a; })());
  check('見本の曲線: 5 つ・id と名前が重ならない・そのまま使える値', CURVE_PRESETS.map((p) => p.name).join() === 'ゆっくり出る,ゆっくり止まる,強いため,行き過ぎて戻る,一気に' && new Set(CURVE_PRESETS.map((p) => p.id)).size === 5 && CURVE_PRESETS.every((p) => same(cleanCurve(p.curve), p.curve)));
  check('見本の曲線: 名前どおりの形', bezierEase(CURVE_PRESETS[0].curve, 0.5) < 0.25 && bezierEase(CURVE_PRESETS[1].curve, 0.5) > 0.75 && us.some((u) => bezierEase(CURVE_PRESETS[2].curve, u) < -0.05) && us.some((u) => bezierEase(CURVE_PRESETS[3].curve, u) > 1.05) && bezierEase(CURVE_PRESETS[4].curve, 0.3) < 0.1 && bezierEase(CURVE_PRESETS[4].curve, 0.7) > 0.9);
  check('nearEase: 一番近い前からの変わり方', (['linear', 'in', 'out', 'inOut'] as const).every((e) => nearEase(curveOfEase(e)!) === e) && nearEase([0.32, 0, 0.67, 0]) === 'in' && nearEase([0.33, 1, 0.68, 1]) === 'out' && nearEase([0.87, 0, 0.13, 1]) === 'inOut');
  check('sameCurve', sameCurve(null, undefined) && sameCurve([0, 0, 1, 1], [0, 0, 1, 1]) && !sameCurve([0, 0, 1, 1], [0, 0, 1, 0.9]) && !sameCurve([0, 0, 1, 1], undefined) && !sameCurve(null, [0, 0, 1, 1]));
}

// ---- キーの読み取り ----
{
  let n = 0; let bad = 0;
  for (let q = 0; q < 600; q++) {
    let t = rnd() * 0.5; const keys: Key[] = [];
    for (let k = Math.floor(rnd() * 7); k > 0; k--) { const e = EASES[Math.floor(rnd() * 6)]; keys.push({ t, v: rnd() * 90 - 45, ...(e ? { ease: e } : {}) }); t += rnd() < 0.1 ? 0 : rnd(); }
    for (let k = 0; k < 40; k++) { const at = rnd() * (t + 1) - 0.5; n++; if (!Object.is(sampleKeys(keys, at), oldSample(keys, at))) bad++; }
    for (const k of keys) { n++; if (!Object.is(sampleKeys(keys, k.t), oldSample(keys, k.t))) bad++; }
  }
  check(`sampleKeys: 曲線の無いキーは変更前と同じ値（${n} 回）`, bad === 0, String(bad));
  const c: EaseCurve = [0.34, 1.56, 0.64, 1];
  const keys: Key[] = [{ t: 1, v: 10, ease: 'step', curve: c }, { t: 3, v: 30, ease: 'linear' }, { t: 4, v: 0, curve: [0.36, 0, 0.66, -0.56] }];
  check('sampleKeys: 曲線があれば ease より先・終わりは次のキーの値ちょうど', sampleKeys(keys, 2) === 10 + 20 * bezierEase(c, 0.5) && sampleKeys(keys, 1) === 10 && sampleKeys(keys, 3) === 30 && sampleKeys(keys, 3.5) === 15);
  check('sampleKeys: 行き過ぎる・最後のキーの曲線は見ない', Math.max(...Array.from({ length: 50 }, (_, i) => sampleKeys(keys, 1 + i / 25))) > 30 && sampleKeys(keys, 9) === 0);
}

// ---- 倍率（sx・sy）は、曲線が行き過ぎても 0.01 より下げない（0 を越えると、その間だけ絵が裏返る）----
{
  const BACK: EaseCurve = [0.34, 1.56, 0.64, 1]; const WIND: EaseCurve = [0.36, 0, 0.66, -0.56];
  const at = (prop: BoneProp, keys: Key[], t: number): number => sampleAnimation({ ...newMotion('front', { name: '倍率', duration: 1, loop: false, id: 'user-0000000c' }), tracks: [{ bone: 'head', prop, keys }] }, t).bones.head[prop];
  const two = (v0: number, v1: number, curve = BACK): Key[] => [{ t: 0, v: v0, curve }, { t: 1, v: v1 }];
  /** 止めない時の値（端は端の値）。 */
  const free = ([a, b]: Key[], t: number): number => (t <= a.t ? a.v : t >= b.t ? b.v : a.v + (b.v - a.v) * bezierEase(a.curve!, (t - a.t) / (b.t - a.t)));
  const ts = Array.from({ length: 1001 }, (_, i) => i / 1000);
  const low = (prop: BoneProp, keys: Key[]): number => Math.min(...ts.map((t) => at(prop, keys, t)));
  const down = two(1, 0.05);
  check('倍率: 1 → 0.05 を「行き過ぎて戻る」でつないでも、0.01 で止まる（止めなければ 0 を越える）', Math.min(...ts.map((t) => free(down, t))) < -0.04 && (['sx', 'sy'] as const).every((p) => low(p, down) === 0.01 && ts.every((t) => at(p, down, t) === Math.max(0.01, free(down, t)))), `${low('sx', down)} / ${Math.min(...ts.map((t) => free(down, t))).toFixed(4)}`);
  check('倍率: ための所（始まりの値の手前へ下がる）も同じ・上へは止めない', low('sx', two(0.05, 1, WIND)) === 0.01 && Math.max(...ts.map((t) => at('sx', two(0.05, 1), t))) === Math.max(...ts.map((t) => free(two(0.05, 1), t))) && Math.max(...ts.map((t) => at('sx', two(0.05, 1), t))) > 1.05);
  check('倍率でない値（rot・tx・ty）は、行き過ぎたまま', (['rot', 'tx', 'ty'] as const).every((p) => ts.every((t) => Object.is(at(p, down, t), free(down, t)))));
  check('倍率: どちらかの端が 0 以下なら止めない（わざと裏返す・消す）', [[1, 0], [1, -0.4], [-1, 0.05], [0, 1], [-1, -0.2]].every(([a, b]) => [BACK, WIND].every((c) => ts.every((t) => Object.is(at('sx', two(a, b, c), t), free(two(a, b, c), t))))));
  check('倍率: 端の値が 0.01 より小さければ、その値まで', low('sx', two(1, 0.004)) === 0.004 && low('sy', two(0.002, 0.9, WIND)) === 0.002 && low('sx', two(0.004, 0.003)) === 0.003);
  // 区間ごと: 0.5 → 0.02 は止め、その先の 0.02 → -0.6 は止めない
  const three: Key[] = [{ t: 0, v: 0.5, curve: BACK }, { t: 0.5, v: 0.02, curve: BACK }, { t: 1, v: -0.6 }];
  check('倍率: 止めるかは区間ごと', ts.every((t) => at('sx', three, t) === (t < 0.5 ? Math.max(0.01, free(three, t)) : free(three.slice(1), t))) && low('sx', three.slice(0, 2)) === 0.01 && low('sx', three) < -0.6);
  let n = 0; let bad = 0;
  for (let q = 0; q < 1500; q++) {
    const v = (): number => { const r = rnd(); return r < 0.2 ? 0.01 : r < 0.4 ? rnd() * 0.01 : r < 0.5 ? -rnd() : rnd() * 1.5; };
    const bent = two(v(), v(), [rnd(), rnd(), rnd(), rnd()]); const e = EASES[Math.floor(rnd() * 6)]; const plain: Key[] = [{ t: 0, v: v(), ...(e ? { ease: e } : {}) }, { t: 1, v: v() }];
    for (let k = 0; k < 30; k++) for (const p of ['sx', 'sy'] as const) { const t = k < 5 ? 1 - 10 ** -(k + 3) : rnd(); n += 2; if (!Object.is(at(p, bent, t), free(bent, t))) bad++; if (!Object.is(at(p, plain, t), oldSample(plain, t))) bad++; }
  }
  check(`倍率: 行き過ぎない曲線と、曲線の無いキーは 1 ビットも変わらない（${n} 回）`, bad === 0, String(bad));
}

// ---- 組み込みの動き: 読み取った姿勢が変更前と同じ ----
{
  const BEFORE = `idle:5265b117b1 walk:22dfa6a56a run:9ffe8d761d jump:79a240d36f attack:0d7efcf337 hit:2d5fa87ebc down:2d03ca3b2b joy:04cde73e12 wave:843d45098d nod:2aa5944b57 quarter-walk:50bb73fc03 quarter-run:f1460a2ac1
    crouch:8fd8ac7c88 guard:361e2d11f1 cast:ad8d1c9049 cry:ae436401fe talk:2c08973845 talk-big:bc969cba92 think:b671233e44 point:832c1658f8 shrug:1bd46ed98d bow:c6f655aac0 arms-crossed:052fb43220 clap:5f5e15c90f look-around:02cb016e38
    beckon:8a92f19ee2 laugh:af01d13752 angry:67c0e79f02 sad:ec27dcde56 surprise:c81a2a2b73 shy:5f7f8efa66 scared:3087cbcbbe sleepy:31c35668d7 tail-wag:674fe63184 ear-twitch:f11445fd95 howl:69bd80a510 sniff:209d876831 stance:fe2c479d3c
    punch:044c452d86 kick:9c4a40d16e dodge:4cf32f3f09 aim:d6d5dc8f3b shoot:e79d3a6235 charge:56799d971e blast:57c7c2ffd4 taunt:44cd310a13 victory:3969ef0b28 knockback:24174b44ef side-idle:2de834f03a side-walk:eccfeb64d3 side-run:abdac73177
    side-jump:235189316a side-attack:84962bc98b side-hit:f0398f03e8 side-down:e213e86e04 side-crouch:dde25683b2 side-talk:7744f68ee5 side-nod:d8cd683f34 side-point:6919bbb4d3 side-think:8610741737 side-bow:64d7c47974 side-wave:70df646f4c
    side-look:88202b0bd9 side-pick-up:6693b50db3 side-sit:c940181b06 side-sit-floor:2452b16ab2 side-joy:0d37a2e449 side-laugh:6c840c1b0a side-angry:6ce235b5e0 side-sad:540ebff5fb side-cry:c726ccdf34 side-surprise:517d951693
    side-scared:b98e2225a6 side-stance:6fc264badd side-punch:956edb764c side-kick:bdbd6b49f6 side-guard:eb13783204 side-dodge:a85a1d99df side-aim:b266bc21c7 side-shoot:5c99f394ae side-charge:ff67f5305c side-blast:1133d1b52a
    side-victory:d2acd9c97e side-knockback:6570123d89 side-get-up:fb028614d4 side-tail-wag:9ec7180449 side-howl:6197530f2f side-sniff:a3cb691a2e face-turn:1602b36651 face-glance:29b8a9fbe3 face-no:806b413562 face-yes:c6c95a06f1
    face-up:575dd87319 face-down:e5413deee6 face-half:fc62ba3cb9 face-jito:74aa5d905c face-wink:5082795055 face-wide:b73c8af2a8 face-doubt:cd3c4c5a7d quad-idle:f12ae76603 quad-walk:f8da21fdc4 quad-trot:e681a19aa6 quad-run:955f39e6f3
    quad-jump:89024e8127 quad-sit:eb8d875400 quad-lie:de1a8b653c quad-sleep:c273f069ce quad-talk:dab94500bc quad-eat:a2b9248290 quad-look:ac14f0d851 quad-paw:6593104b96 quad-happy:180d130269 quad-angry:e296bcb926 quad-scared:9643f1dfd8
    quad-sad:18718cd32a quad-surprise:64bb929ae5 quad-attack:50f3f1795b quad-claw:72f4c28fca quad-pounce:cde2bb300d quad-hit:7edf1b813d quad-down:e46fbc0ac7 quad-bark:c9e5e37432 quad-howl:1376822dea quad-sniff:14ec92edff
    quad-tail-wag:ed86e43440 quad-shake:fad31b3432 quad-scratch:c74892cd16 quad-stretch:5cd42d789e quad-play:87745369b6`.split(/\s+/).map((x) => x.split(':') as [string, string]);
  const wrong: string[] = [];
  for (const [id, want] of BEFORE) {
    const a = PRESET_ANIMATIONS.find((x) => x.id === id);
    if (!a) { wrong.push(`${id} が無い`); continue; }
    const ts = [-0.3, a.duration, a.duration + 0.1];
    for (let i = 0; i / 24 < a.duration; i++) ts.push(i / 24);
    const got = near(ts.map((t) => sampleAnimation(a, t)));
    if (got !== want) wrong.push(`${id}:${got}`);
  }
  check(`組み込みの動き ${BEFORE.length} 本: 1/24 秒ごとの姿勢が変更前と同じ`, wrong.length === 0 && BEFORE.length === 129, wrong.join(' '));
  check('組み込みの動き: 全部が検査に通る（後から足した物も）', PRESET_ANIMATIONS.every(valid), PRESET_ANIMATIONS.filter((a) => !valid(a)).map((a) => `${a.id} ${problems(a)}`).join(' '));
}

// ---- 絵の差し替えのキー ----
const base = (o: Partial<RigAnimation> = {}): RigAnimation => ({ ...newMotion('front', { name: '試し', duration: 2, loop: false, id: 'user-0000000b' }), ...o });
{
  const tags: SwapKey[] = [{ t: 0, tag: 'open', shape: 'a', level: 0.5, pick: '笑い' }, { t: 0.5, tag: 'closed' }, { t: 1, tag: null, shape: 'i', level: 0 }, { t: 1.2, tag: null, pick: null }, { t: 1.5, tag: null }];
  const at = (a: RigAnimation, t: number, slot = 'mouth') => sampleAnimation(a, t).slots[slot];
  const a = base({ slotTracks: [{ slot: 'mouth', tags }] });
  check('sampleAnimation: 印・形・開き具合・名指しを写す（0 と null も）', same(at(a, 0.2), { tag: 'open', shape: 'a', level: 0.5, pick: '笑い' }) && same(at(a, 1.1), { tag: null, shape: 'i', level: 0 }) && same(at(a, 1.3), { tag: null, pick: null }), JSON.stringify(at(a, 1.1)));
  check('sampleAnimation: 印だけのキーに替わったら、前の形・名指しは残らない', same(at(a, 0.6), { tag: 'closed' }) && same(at(a, 1.7), { tag: null }) && JSON.stringify(tags[0]) === '{"t":0,"tag":"open","shape":"a","level":0.5,"pick":"笑い"}');
  const two = base({ slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open', shape: 'a', pick: 'x' }] }, { slot: 'mouth', alpha: [{ t: 0, v: 0.5 }], tags: [{ t: 0.5, tag: 'closed' }] }] });
  check('sampleAnimation: 同じスロットの列が 2 本でも、後の列の物だけになる', same(at(two, 0.2), { tag: 'open', shape: 'a', pick: 'x', alpha: 0.5 }) && same(at(two, 1), { tag: 'closed', alpha: 0.5 }));
}

// ---- 検査 ----
{
  const tr = (curve: unknown): RigAnimation => base({ tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, curve: curve as EaseCurve }, { t: 1, v: 3 }] }] });
  check('検査: 曲線は 4 つの数・x 0〜1・y -1〜2', valid(tr([0, CURVE_Y_MIN, 1, CURVE_Y_MAX])) && [[0, 0, 1], 'x', null, [0, 0, 1, NaN], [-0.1, 0, 1, 1], [0, 0, 1.1, 1], [0, -1.1, 1, 1], [0, 0, 1, 2.1]].every((c) => !valid(tr(c))), problems(tr([0, -1.1, 1, 1])));
  const sw = (g: Record<string, unknown>, slot = 'mouth'): RigAnimation => base({ slotTracks: [{ slot, tags: [{ t: 0, tag: 'open', ...g } as unknown as SwapKey] }] });
  check('検査: 口の形は知っている形で「口」だけ・開き具合は 0〜1・名指しは 1〜40 字か null', valid(sw({ shape: 'a', level: 0 })) && valid(sw({ pick: '笑い' }, 'eyeL')) && valid(sw({ pick: null })) && valid(sw({ pick: 'あ'.repeat(40) }))
    && !valid(sw({ shape: 'x' })) && !valid(sw({ shape: 'a' }, 'eyeL')) && !valid(sw({ level: 1.1 })) && !valid(sw({ level: NaN })) && !valid(sw({ level: '1' })) && !valid(sw({ pick: '' })) && !valid(sw({ pick: 'あ'.repeat(41) })) && !valid(sw({ pick: 3 })));
  check('検査: 自分のパーツの行（@名前）は通る・知らないスロットは通らない', valid(sw({}, '@涙')) && !valid(sw({}, '涙')) && !valid(sw({}, '@')) && !valid(sw({}, '@' + 'x'.repeat(41))));
  const ev = (events: unknown): RigAnimation => base({ events: events as { t: number; name: string }[] });
  check('検査: 合図は長さの中で名前がある物・空の列はよい', valid(ev([])) && valid(ev([{ t: 0, name: 'step' }, { t: 2, name: 'land' }])) && !valid(ev([{ t: 2.1, name: 'x' }])) && !valid(ev([{ t: -1, name: 'x' }])) && !valid(ev([{ t: 1, name: ' ' }])) && !valid(ev([{ t: NaN, name: 'x' }])));
}

// ---- キーの編集が、新しい項目を落とさない ----
const BEND: EaseCurve = [0.34, 1.56, 0.64, 1];
const RICH = (): RigAnimation => base({
  duration: 2, tracks: [
    { bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'out', curve: BEND }, { t: 1, v: 20, ease: 'linear' }, { t: 2, v: 5 }] },
    { bone: 'chest', prop: 'sx', keys: [{ t: 0, v: 1, ease: 'in', curve: [0.36, 0, 0.66, -1] }, { t: 2, v: 3 }] },
  ],
  slotTracks: [
    { slot: 'mouth', tags: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.5, tag: 'open', shape: 'i', level: 0.4 }, { t: 1.6, tag: null, pick: '笑い' }] },
    { slot: '@涙', alpha: [{ t: 0, v: 0, ease: 'out', curve: BEND }, { t: 1.5, v: 1 }], z: [{ t: 0.25, z: 5 }] },
    { slot: 'eyeL', tags: [{ t: 0, tag: null, pick: null }] },
  ],
  events: [{ t: 0, name: 'step' }, { t: 1.8, name: 'land' }], baseId: 'walk',
});
{
  const R = RICH(); const text = JSON.stringify(R);
  const keysOf = (a: RigAnimation, bone = 'head', prop: BoneProp = 'rot'): Key[] => a.tracks.find((t) => t.bone === bone && t.prop === prop)?.keys ?? [];
  const ref = [{ bone: 'head', prop: 'rot' as const, t: 1 }]; const first = [{ bone: 'head', prop: 'rot' as const, t: 0 }];
  check('元の動き（曲線・形・名指し・合図・自分のパーツ入り）は検査に通る', valid(R), problems(R));
  const bent = setEase(R, ref, 'inOut', [0.1111, 9, 0.9, -9]);
  check('setEase: 曲線を渡すと、整えた曲線と近い ease が付く', same(keysOf(bent)[1], { t: 1, v: 20, ease: 'inOut', curve: [0.111, 2, 0.9, -1] }) && valid(bent));
  check('setEase: 曲線を渡さなければ、付いていた曲線を消す（null も同じ）', same(keysOf(setEase(R, first, 'out'))[0], { t: 0, v: 0, ease: 'out' }) && same(keysOf(setEase(R, first, 'linear', null))[0], { t: 0, v: 0, ease: 'linear' }) && !('curve' in keysOf(setEase(R, first, 'out'))[0]));
  check('setEase: 何も変わらなければ同じ物・曲線だけの違いは変える', setEase(R, first, 'out', BEND) === R && setEase(R, ref, 'linear') === R && setEase(R, first, 'out', [0.34, 1.5, 0.64, 1]) !== R && setEase(R, [], 'in') === R);
  check('setEase: 読めない曲線は ease だけにする', same(keysOf(setEase(R, first, 'in', [0, 1] as unknown as EaseCurve))[0], { t: 0, v: 0, ease: 'in' }));
  const pose: FramePose = { bones: { head: { ...REST_BONE, rot: 9 } }, slots: {} };
  const mid = setKeysAt(R, 0.5, pose, ['head']);
  check('setKeysAt: 新しいキーは、直前のキーの ease と曲線を継ぐ・上書きは曲線を残す', same(keysOf(mid)[1], { t: 0.5, v: 9, ease: 'out', curve: BEND }) && same(keysOf(setKeysAt(R, 0, pose, ['head']))[0], { t: 0, v: 9, ease: 'out', curve: BEND }) && !('curve' in keysOf(setKeysAt(R, 1.5, pose, ['head']))[2]) && valid(mid));
  check('moveKeys・deleteKeys: 残ったキーの曲線はそのまま', same(keysOf(moveKeys(R, ref, 0.25))[0], keysOf(R)[0]) && same(keysOf(moveKeys(R, first, 0.25))[0].curve, BEND) && same(keysOf(deleteKeys(R, ref))[0], keysOf(R)[0]) && valid(moveKeys(R, first, 0.25)));
  const loop = closeLoop({ ...R, loop: true });
  check('closeLoop: 曲線を残して閉じる', valid(loop) && same(keysOf(loop)[0].curve, BEND) && same(loop.events, R.events), problems(loop));

  // 長さを変える
  const long = setDuration(R, 3, 'scale');
  check('長さ（伸ばす）: 曲線・形・名指しはそのまま、合図も同じ割合で動く', valid(long) && same(long.events, [{ t: 0, name: 'step' }, { t: 2.7, name: 'land' }]) && same(keysOf(long)[0].curve, BEND) && same(long.slotTracks!.map((s) => s.slot), ['mouth', '@涙', 'eyeL'])
    && same(long.slotTracks![0].tags!.map(({ t: _t, ...g }) => g), R.slotTracks![0].tags!.map(({ t: _t, ...g }) => g)), problems(long));
  check('長さ（伸ばす）: 同じ割合の時刻の姿勢が同じ', Array.from({ length: 41 }, (_, i) => i / 20).every((t) => near(sampleAnimation(long, t * 1.5 + 1e-9)) === near(sampleAnimation(R, t + 1e-9 / 1.5))));
  const cut = setDuration(R, 1.2, 'trim');
  check('長さ（詰める）: 外の合図は落とす・中の合図と曲線は残る', valid(cut) && same(cut.events, [{ t: 0, name: 'step' }]) && same(keysOf(cut)[0], keysOf(R)[0]) && same(cut.slotTracks![0].tags, R.slotTracks![0].tags!.slice(0, 2)), problems(cut));
  check('長さ（詰める）: 終わりちょうどの合図は残る・外へ伸ばしても合図は動かない', same(setDuration(R, 1.8, 'trim').events, R.events) && same(setDuration(R, 5, 'trim').events, R.events));
  // 行き過ぎる曲線の途中で切っても、使えない値（0 以下の倍率・1 を超える透明度）のキーを打たない
  const odd = setDuration(R, 0.75, 'trim');
  check('長さ（詰める）: 曲線の行き過ぎの所で切っても検査に通る', valid(odd) && keysOf(odd, 'chest', 'sx').at(-1)!.v > 0 && odd.slotTracks![1].alpha!.at(-1)!.v === 1, `${problems(odd)} ${JSON.stringify(keysOf(odd, 'chest', 'sx').at(-1))} ${JSON.stringify(odd.slotTracks![1].alpha!.at(-1))}`);
  const none = base({ events: [] });
  check('長さ: 合図の空の列（「合図は無い」の印）は空のまま・無い時は付かない', same(setDuration(none, 4, 'scale').events, []) && same(setDuration(none, 1, 'trim').events, []) && !('events' in setDuration(base(), 4, 'scale')) && !('events' in setDuration(base(), 1, 'trim')));
  check('duplicateMotion・simplifyMotion: 新しい項目も写す', (() => { const d = duplicateMotion(R, { id: R.id, name: R.name }); return same(d.tracks, R.tracks) && same(d.slotTracks, R.slotTracks) && same(d.events, R.events) && d.baseId === 'walk' && same(simplifyMotion(R).slotTracks, R.slotTracks) && same(simplifyMotion(R).events, R.events) && same(keysOf(simplifyMotion(R))[0].curve, BEND); })());
  check('どの操作も元の動きを書き換えない', JSON.stringify(R) === text);

  // 保存と読み込み
  const back = motionFromUnknown(JSON.parse(motionToJson(R)));
  check('保存 → 読み込み: 曲線・形・開き具合・名指し・自分のパーツの行・合図・元の動きが全部そのまま', same(back, { ...R, slotTracks: back.slotTracks, events: back.events, baseId: 'walk' }) && same(back.slotTracks, R.slotTracks) && same(back.events, R.events), JSON.stringify(back.slotTracks));
  check('保存 → 読み込み: 合図の空の列は空のまま・無い時は付かない', same(motionFromUnknown(JSON.parse(motionToJson(none))).events, []) && !('events' in motionFromUnknown(JSON.parse(motionToJson(base())))));
  check('保存 → 読み込み: 2 回目も同じ', motionToJson(motionFromUnknown(JSON.parse(motionToJson(back)))) === motionToJson(back));
}
{
  // 壊れた・知らない中身は、直すか落とす（落ちない）
  const read = (o: Record<string, unknown>): RigAnimation => motionFromUnknown({ ...base(), ...o });
  const tagsOf = (slot: string, tags: unknown[]): unknown => read({ slotTracks: [{ slot, tags }] }).slotTracks?.[0]?.tags ?? null;
  check('読み込み: 曲線は範囲に収めて丸める・読めない曲線は落として ease を残す', same(read({ tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'in', curve: [-1, 9, 0.33333, 0] }, { t: 1, v: 1, ease: 'out', curve: [0, 'x', 1, 1] }, { t: 2, v: 2, curve: null }] }] }).tracks[0].keys,
    [{ t: 0, v: 0, ease: 'in', curve: [0, 2, 0.333, 0] }, { t: 1, v: 1, ease: 'out' }, { t: 2, v: 2 }]));
  check('読み込み: 口の形は「口」だけ・知らない形は落として印は残す', same(tagsOf('mouth', [{ t: 0, tag: 'open', shape: 'x' }, { t: 1, tag: 'open', shape: 'u', level: 7 }]), [{ t: 0, tag: 'open' }, { t: 1, tag: 'open', shape: 'u', level: 1 }]) && same(tagsOf('eyeL', [{ t: 0, tag: 'closed', shape: 'a' }]), [{ t: 0, tag: 'closed' }]));
  check('読み込み: 開き具合は 0〜1 に収める・数でなければ落とす', same(tagsOf('mouth', [{ t: 0, tag: 'open', shape: 'a', level: -2 }, { t: 1, tag: 'open', shape: 'a', level: '1' }]), [{ t: 0, tag: 'open', shape: 'a', level: 0 }, { t: 1, tag: 'open', shape: 'a' }]));
  check('読み込み: 名指しは 1〜40 字か null・印が無い時は形か名指しがあれば「印なし」で残す', same(tagsOf('mouth', [{ t: 0, pick: '笑い' }, { t: 0.2, tag: 'wide', shape: 'e' }, { t: 0.4, tag: 'wide', pick: null }, { t: 0.6, tag: 'open', pick: 'x'.repeat(41) }, { t: 0.8, tag: null, pick: '' }, { t: 1, tag: 'wide' }, { t: 1.2 }, { t: 1.4, tag: null, pick: 5 }]),
    [{ t: 0, tag: null, pick: '笑い' }, { t: 0.2, tag: null, shape: 'e' }, { t: 0.4, tag: null, pick: null }, { t: 0.6, tag: 'open' }, { t: 0.8, tag: null }, { t: 1.4, tag: null }]), JSON.stringify(tagsOf('mouth', [{ t: 0, pick: '笑い' }, { t: 0.4, tag: 'wide', pick: null }])));
  check('読み込み: 自分のパーツの行（@名前）は残す・知らないスロットの行は落とす', read({ slotTracks: [{ slot: '@涙', tags: [{ t: 0, tag: null }] }, { slot: '涙', tags: [{ t: 0, tag: null }] }, { slot: '@', tags: [{ t: 0, tag: null }] }, { slot: '@' + 'x'.repeat(41), tags: [{ t: 0, tag: null }] }] }).slotTracks?.map((s) => s.slot).join() === '@涙');
  check('読み込み: 合図は読める物だけ・全部壊れていれば付けない（前と同じ）', same(read({ events: [{ t: 1.5, name: ' b ' }, { t: 1, name: 'a' }, { t: 9, name: 'x' }, { t: 0, name: '' }, 3] }).events, [{ t: 1, name: 'a' }, { t: 1.5, name: 'b' }]) && !('events' in read({ events: [{ t: 'x' }, null] })) && !('events' in read({ events: 'x' })));
  let threw = 0;
  for (let q = 0; q < 400; q++) {
    // でたらめな中身: 読めるか RigError のどちらか。読めた物は必ず検査に通る
    const junk = (): unknown => [undefined, null, NaN, -1, 0.5, 1, 3, 'a', 'open', '笑い', [], {}, [0, 0, 1, 1], [1, 2]][Math.floor(rnd() * 14)];
    const key = (): unknown => ({ t: rnd() * 3 - 0.5, v: junk(), tag: junk(), shape: junk(), level: junk(), pick: junk(), ease: junk(), curve: junk(), z: junk(), name: junk() });
    const list = (): unknown[] => Array.from({ length: Math.floor(rnd() * 5) }, key);
    try { const m = read({ loop: rnd() < 0.5, tracks: [{ bone: 'head', prop: 'rot', keys: list() }, { bone: 'chest', prop: 'sx', keys: list() }], slotTracks: [{ slot: 'mouth', alpha: list(), tags: list(), z: list() }, { slot: '@涙', alpha: list(), tags: list() }], events: list() }); if (!valid(m)) threw++; } catch (e) { if (!(e instanceof RigError)) threw++; }
  }
  check('読み込み: でたらめな中身 400 個でも落ちない・読めた物は検査に通る', threw === 0, String(threw));
}

// ---- 新しい項目の無い動きの編集は、変更前と 1 バイトも変わらない ----
{
  const BEFORE = { idle: '71baa7a7c1', walk: '9516656cca', run: '4fed5f43f4', jump: '9c173c3a3e', wave: '39ee89a06f', talk: '4e70762670', cry: 'c366c75584', 'talk-big': 'df1b3acda9', laugh: 'cabfdbb9a5' };
  const pose: FramePose = { bones: { armUpperL: { rot: 33, tx: 0, ty: 0, sx: 1, sy: 1 }, root: { rot: 0, tx: 0.1, ty: -0.05, sx: 1, sy: 1 }, chest: { rot: 5, tx: 0.01, ty: 0, sx: 1.05, sy: 0.95 } }, slots: {} };
  for (const [id, want] of Object.entries(BEFORE)) {
    const a = duplicateMotion(PRESET_ANIMATIONS.find((x) => x.id === id)!, { id: 'user-0000000a' });
    const refs = a.tracks.slice(0, 5).flatMap((tr) => tr.keys.slice(1, 4).map((k) => ({ bone: tr.bone, prop: tr.prop, t: k.t })));
    const got = raw([
      setDuration(a, a.duration * 1.7, 'scale'), setDuration(a, a.duration * 0.6, 'scale'), setDuration(a, a.duration * 0.63, 'trim'), setDuration(a, a.duration * 2, 'trim'),
      setKeysAt(a, a.duration * 0.4, pose, ['armUpperL', 'root', 'chest'], { props: ['tx', 'ty', 'sx', 'sy'] }), setKeysAt(a, 0, pose, ['armUpperL', 'root']),
      deleteKeys(a, refs), moveKeys(a, refs, 0.09), setEase(a, refs, 'step'), setEase(a, refs, 'linear'),
      motionFromUnknown(JSON.parse(motionToJson(a))), simplifyMotion(a),
      applyPoseAt(a, a.duration * 0.25, pose),
    ]);
    check(`編集（${id}）: 長さ・キー・消す・動かす・ease・保存と読み込み・間引きが変更前と同じ`, got === want, got);
  }
}

// ---- 見積もりの目印（動きが同じかどうか）----
{
  const sig = (o: Partial<RigAnimation>): string => ownMotionSig([base(o)]);
  const track = (k: Partial<Key>): Partial<RigAnimation> => ({ tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'in', ...k }, { t: 1, v: 3 }] }] });
  const tag = (g: Partial<SwapKey>, slot = 'mouth'): Partial<RigAnimation> => ({ slotTracks: [{ slot, tags: [{ t: 0, tag: null, ...g }] }] });
  const alpha = (k: Partial<Key>): Partial<RigAnimation> => ({ slotTracks: [{ slot: 'mouth', alpha: [{ t: 0, v: 0, ...k }, { t: 1, v: 1 }] }] });
  const kinds: Partial<RigAnimation>[] = [
    {}, track({}), track({ curve: [0, 0, 1, 1] }), track({ curve: [0, 0, 1, 0.9] }), track({ ease: 'out' }), alpha({}), alpha({ curve: [0, 0, 1, 1] }), alpha({ curve: [0.1, 0, 1, 1] }),
    tag({}), tag({ tag: 'open' }), tag({ shape: 'a' }), tag({ shape: 'i' }), tag({ shape: 'a', level: 0 }), tag({ shape: 'a', level: 1 }), tag({ pick: null }), tag({ pick: '0' }), tag({ pick: 'null' }), tag({ pick: '笑い' }), tag({}, '@涙'), tag({}, '@汗'), tag({}, 'eyeL'),
    { events: [] }, { events: [{ t: 0, name: 'step' }] }, { events: [{ t: 0.1, name: 'step' }] }, { events: [{ t: 0, name: 'land' }] },
  ];
  const sigs = kinds.map(sig);
  check(`動きの目印: 曲線・口の形・開き具合・名指し・行の名前・合図の違い ${kinds.length} 通りが全部別`, new Set(sigs).size === kinds.length, kinds.filter((_, i) => sigs.indexOf(sigs[i]) !== i).map((k) => JSON.stringify(k)).join(' '));
  check('動きの目印: 同じ中身なら同じ', kinds.every((k, i) => sig(structuredClone(k)) === sigs[i]));
}

// ---- 画面の状態: 再生の範囲 ----
{
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } };
  const s = createRigStore({ templates: BUILTIN_TEMPLATES, storage });
  const ev: RigStoreEvent[] = []; s.subscribe((w) => ev.push(w));
  s.setView({ animId: 'walk' }); s.setView({ range: [0.5, 1] });
  check('range: 入る・同じ中身なら合図しない', same(s.view.range, [0.5, 1]) && ev.length === 2 && (s.setView({ range: [0.5, 1] }), ev.length === 2) && (s.setView({ animId: 'walk' }), same(s.view.range, [0.5, 1])));
  s.setView({ playing: false, showBones: true });
  check('range: ほかの項目を変えても残る', same(s.view.range, [0.5, 1]));
  s.setView({ animId: 'run' });
  check('range: 動きを替えたら null に戻る（合図は 1 回）', s.view.range === null && s.view.animId === 'run' && ev.length === 4, String(ev.length));
  s.setView({ animId: 'walk', range: [0.2, 0.4] });
  check('range: 動きと一緒に渡した範囲はそのまま', same(s.view.range, [0.2, 0.4]));
  s.setView({ animId: null });
  check('range: 動きを外しても null・自分で null にもできる', s.view.range === null && (s.setView({ range: [0, 1] }), s.setView({ range: null }), s.view.range === null));
  s.setView({ range: [0, 1], finish: true, speed: 1.5 });
  check('range・finish: 覚えない（保存しない）・開き直すと既定', !/range|finish/.test([...saved.values()].join()) && createRigStore({ templates: BUILTIN_TEMPLATES, storage }).view.range === null && createRigStore({ templates: BUILTIN_TEMPLATES, storage }).view.finish === false && createRigStore({ templates: BUILTIN_TEMPLATES, storage }).view.speed === 1.5, [...saved.values()].join());
  saved.set('assetmaker.rig.view', JSON.stringify({ speed: 1, range: [0, 1], finish: true }));
  check('range・finish: 保存に書いてあっても読まない', createRigStore({ templates: BUILTIN_TEMPLATES, storage }).view.range === null && createRigStore({ templates: BUILTIN_TEMPLATES, storage }).view.finish === false);
}

// ---- キーの間引き ----
{
  type S = { t: number; v: number };
  const make = (n: number, f: (t: number, i: number) => number, dt = 1 / 30): S[] => Array.from({ length: n }, (_, i) => ({ t: i * dt, v: f(i * dt, i) }));
  let walk = 0;
  const lists: Record<string, S[]> = {
    なめらかな波: make(600, (t) => 10 * Math.sin(t * 2)), 二つの波: make(500, (t) => 20 * Math.sin(t * 1.3) + 5 * Math.sin(t * 7.1), 0.01), 波と震え: make(600, (t) => 12 * Math.sin(t) + rnd() - 0.5), 震えだけ: make(400, () => rnd() * 3),
    酔歩: make(600, () => (walk += rnd() - 0.5)), 段: make(300, (t) => Math.floor(t) * 5), 一発: make(90, (_t, i) => (i === 40 ? 9 : 0)), 指数: make(300, (t) => Math.exp(t / 3)), 放物線: make(300, (t) => (t - 4) ** 2), まばらな時刻: (() => { let t = 0; return Array.from({ length: 200 }, () => ({ t: (t += 0.001 + rnd() ** 3 * 0.4), v: Math.sin(t * 3) * 7 + rnd() * 0.2 })); })(),
    とがった谷: make(200, (t) => Math.abs(t - 3) * 8), 二つだけ: [{ t: 0, v: 1 }, { t: 0.1, v: 4 }], 三つ: [{ t: 0, v: 1 }, { t: 0.1, v: 4 }, { t: 0.5, v: 2 }], ほとんど平ら: make(200, (t) => Math.sin(t) * 1e-4), 大きな値: make(200, (t) => 1e5 * Math.cos(t)),
  };
  const far = (keys: readonly Key[], s: readonly S[]): number => s.reduce((m, p) => Math.max(m, Math.abs(sampleKeys(keys, p.t) - p.v)), 0);
  /** 山と谷: 前後の折り返しが tol より大きい、いちばん高い・低い標本（同じ高さなら最初）。違う書き方で数える。 */
  const peaks = (s: readonly S[], tol: number): number[] => s.map((_, i) => i).filter((i) => i > 0 && i < s.length - 1 && [1, -1].some((sign) => {
    const h = sign * s[i].v; let l = i; let r = i;
    while (l > 0 && sign * s[l - 1].v < h) l--;
    while (r < s.length - 1 && sign * s[r + 1].v <= h) r++;
    // 左は「自分より低い」所が続く間・右は「自分以下」が続く間に、どちらも tol より深く下がる
    const dip = (a: number, b: number): boolean => { for (let k = a; k <= b; k++) if (h - sign * s[k].v > tol) return true; return false; };
    return dip(l, i) && dip(i, r);
  }));
  const wrong: string[] = []; const rows: string[] = [];
  for (const [name, s] of Object.entries(lists)) for (const tol of [0, 0.02, 0.35, 2]) for (const curve of [false, true]) {
    const before = JSON.stringify(s); const k = reduceKeys(s, tol, { curve }); const at = `${name} tol ${tol} ${curve ? '曲線' : '直線'}`;
    if (!(far(k, s) <= tol)) wrong.push(`${at}: 差 ${far(k, s)}`);
    if (k[0].t !== s[0].t || (k.length > 1 && k[k.length - 1].t !== s[s.length - 1].t)) wrong.push(`${at}: 端`);
    if (!k.every((x) => s.some((p) => p.t === x.t && p.v === x.v))) wrong.push(`${at}: 標本に無いキー`);
    if (!k.every((x, i) => i === 0 || x.t > k[i - 1].t)) wrong.push(`${at}: 時刻の順`);
    if (!k.every((x) => x.ease !== undefined && (curve || (x.curve === undefined && x.ease === 'linear')) && (x.curve ? same(cleanCurve(x.curve), x.curve) && x.curve[0] === 0.333 && x.curve[2] === 0.667 : x.ease === 'linear'))) wrong.push(`${at}: 変わり方`);
    const lost = peaks(s, tol).filter((i) => !k.some((x) => x.t === s[i].t)); if (lost.length) wrong.push(`${at}: 山か谷が ${lost.length} 個無い`);
    if (JSON.stringify(s) !== before) wrong.push(`${at}: 引数を書き換えた`);
    if (!same(reduceKeys(s, tol, { curve }), k)) wrong.push(`${at}: 2 回目が違う`);
    if (tol === 0.35) rows.push(`${name}${curve ? '~' : '-'}${s.length}→${k.length}`);
  }
  check(`reduceKeys: 列 ${Object.keys(lists).length} 種 × 許し 4 × 直線・曲線: 差は許しの中・端と山と谷はキー・値は標本のまま`, wrong.length === 0, wrong.length ? wrong.slice(0, 6).join(' / ') : rows.join(' '));
  check('reduceKeys: 山と谷の数え方が効いている（試験の試験）', peaks(lists.なめらかな波, 0.35).length === 13 && peaks(lists.一発, 0.35).length === 1 && peaks(lists.とがった谷, 0.35).length === 1, `${peaks(lists.なめらかな波, 0.35).length}`);
  const n = (name: string, tol: number, curve: boolean): number => reduceKeys(lists[name], tol, { curve }).length;
  check('reduceKeys: 曲線は直線よりずっと少ない（なめらかな波は、山と谷と両端だけ）', n('なめらかな波', 0.35, true) === 15 && n('なめらかな波', 0.35, false) > 45 && n('放物線', 0.02, true) <= 4 && Object.keys(lists).every((k) => n(k, 0.35, true) <= n(k, 0.35, false)), `${n('なめらかな波', 0.35, true)} / ${n('なめらかな波', 0.35, false)}・放物線 ${n('放物線', 0.02, true)}`);
  // 標本と標本の間でも、曲線が隣の値から大きくはみ出さない
  let out = 0;
  for (const s of Object.values(lists)) { const k = reduceKeys(s, 0.35, { curve: true }); for (let i = 1; i < s.length; i++) for (let u = 0.05; u < 1; u += 0.05) { const v = sampleKeys(k, s[i - 1].t + (s[i].t - s[i - 1].t) * u); out = Math.max(out, Math.min(s[i - 1].v, s[i].v) - v, v - Math.max(s[i - 1].v, s[i].v)); } }
  check('reduceKeys: 標本の間でも、隣の 2 つの値から許しより大きくはみ出さない', out <= 0.35 + 1e-9, out.toFixed(4));
  check('reduceKeys: ずっと同じ値なら 1 個・1 つだけなら 1 個・空なら空', same(reduceKeys(make(50, () => 7), 0.1), [{ t: 0, v: 7, ease: 'linear' }]) && same(reduceKeys([{ t: 3, v: 2 }], 0.1, { curve: true }), [{ t: 3, v: 2, ease: 'linear' }]) && reduceKeys([], 1).length === 0 && reduceKeys([{ t: NaN, v: 1 }], 1).length === 0);
  const holes: S[] = [{ t: NaN, v: 0 }, { t: 0, v: 0 }, { t: 0.1, v: NaN }, { t: 0.1, v: 1 }, { t: 0.05, v: 99 }, { t: 0.1, v: 98 }, { t: 0.2, v: Infinity }, { t: 0.2, v: 4 }, { t: 0.3, v: 0 }, { t: -1, v: 5 }];
  check('reduceKeys: 数でない値と、時刻が前へ進まない標本は飛ばす', same(reduceKeys(holes, 0.01), [{ t: 0, v: 0, ease: 'linear' }, { t: 0.1, v: 1, ease: 'linear' }, { t: 0.2, v: 4, ease: 'linear' }, { t: 0.3, v: 0, ease: 'linear' }]), JSON.stringify(reduceKeys(holes, 0.01)));
  check('reduceKeys: 許しが負や NaN なら 0 と同じ', same(reduceKeys(lists.三つ, -1), reduceKeys(lists.三つ, 0)) && same(reduceKeys(lists.波と震え, NaN), reduceKeys(lists.波と震え, 0)));
  // 保存して読み直しても、約束（差は許しの中）が崩れない・できた動きは検査に通る
  const kept = ['なめらかな波', '二つの波', '波と震え', '放物線'].map((name) => {
    const s = lists[name]; const k = reduceKeys(s, 0.35, { curve: true }); const d = s[s.length - 1].t;
    const m = motionFromUnknown(JSON.parse(motionToJson(base({ duration: d, tracks: [{ bone: 'head', prop: 'rot', keys: k }] }))));
    return valid(m) && same(m.tracks[0].keys, k) && far(m.tracks[0].keys, s) <= 0.35;
  });
  check('reduceKeys: 動きに入れて保存・読み込みをしても、キーは同じで差は許しの中', kept.every(Boolean), kept.join());
  // 録りの上限（20 秒・1/30 秒）: 震える列でも、キーは 600 個より少ない
  const shaky = [0.3, 0.6, 1, 3].map((a) => reduceKeys(make(601, (t) => 10 * Math.sin(t) + (rnd() - 0.5) * a), 0.35, { curve: true }).length);
  check('reduceKeys: 20 秒の震える列（601 個）', shaky.every((x) => x < 600), shaky.join());
  // 速さ: 2,000 個の列で 50 ms 以内（ほかの仕事に邪魔されても落ちないように、5 回のうち一番速い物で見る）
  walk = 0;
  const big = [make(2000, (t) => 20 * Math.sin(t * 1.3) + 5 * Math.sin(t * 7.1), 0.01), make(2000, (t) => 10 * Math.sin(t) + rnd(), 0.01), make(2000, () => (walk += rnd()), 0.01), make(2000, (t) => Math.exp(t / 4), 0.01)];
  let slow = 0;
  for (const s of big) for (const tol of [1e-4, 0.01, 0.35]) for (const curve of [false, true]) {
    let ms = Infinity;
    for (let q = 0; q < 5; q++) { const t0 = performance.now(); reduceKeys(s, tol, { curve }); ms = Math.min(ms, performance.now() - t0); }
    slow = Math.max(slow, ms);
  }
  check('reduceKeys: 2,000 個の列で 50 ms 以内', slow < 50, `${slow.toFixed(1)} ms`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
