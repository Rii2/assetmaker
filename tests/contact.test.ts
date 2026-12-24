// Run with: node --experimental-strip-types --no-warnings tests/contact.test.ts
// KEYS: 足の固定（contact.ts の findContacts・pinContacts と、その中の 2 本の骨の逆算 leg-solve.ts）。足の位置は、画面に出る姿勢（接地を通した後）で測る。
import { sampleAnimation } from '../src/rig/anim.ts';
import { findContacts, pinContacts } from '../src/rig/contact.ts';
import { slotDef, unitOf } from '../src/rig/family.ts';
import { bendOf, legOf, placeOf, rotsOf, solveLeg, withRots } from '../src/rig/leg-solve.ts';
import type { Rots } from '../src/rig/leg-solve.ts';
import { limitsFor, widenLimits } from '../src/rig/limits.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { applyMat, dist, normDeg } from '../src/rig/math.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import type { ContactRange } from '../src/rig/pose-types.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { applyGround, lowestPoint, solve, solveBones } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { REST_BONE } from '../src/rig/types.ts';
import type { FramePose, Key, RigAnimation, RigCharacter, RigTemplate, Vec2 } from '../src/rig/types.ts';
import { createKit, dice, problems, row, valid } from './key-kit.ts';

const { check, done } = createKit();
interface Body { readonly id: string; readonly t: RigTemplate; readonly c: RigCharacter }
const bodies: readonly Body[] = BUILTIN_TEMPLATES.map((t) => ({ id: t.id, t, c: buildMannequin(t) }));
const body = (id: string): Body => bodies.find((b) => b.id === id)!;
const motionsOf = ({ t }: Body): RigAnimation[] => PRESET_ANIMATIONS.filter((a) => a.family === t.family && a.views.includes(t.view));
const keysOf = (...l: [number, number][]): Key[] => l.map(([t, v]) => ({ t, v, ease: 'linear' }));
const motion = (loop: boolean, duration: number, tracks: RigAnimation['tracks'], family: RigAnimation['family'] = 'humanoid'): RigAnimation => ({ ...newMotion(family === 'quadruped' ? 'side' : 'front', { name: 'x', duration, loop, family, id: 'user-00000001' }), tracks });
const show = (l: readonly ContactRange[]): string => l.map((r) => `${r.foot} ${+r.from.toFixed(2)}-${+r.to.toFixed(2)}`).join(' ');

/** 画面に出る姿勢（2 周目の時刻も読める・同じ時刻は 1 度だけ求める）。 */
function screen({ c, t }: Body, a: RigAnimation): (x: number) => FramePose {
  const once = { ...a, loop: false }, got = new Map<number, FramePose>();
  return (x) => {
    const time = a.loop && x > a.duration + 1e-6 ? x - a.duration : Math.min(a.duration, x);
    let p = got.get(time);
    if (!p) { p = sampleAnimation(once, time); if (p.ground) p = applyGround(c, t, p); got.set(time, p); }
    return p;
  };
}
const joints = ({ c, t }: Body, p: FramePose, ids: readonly string[]): Vec2[] => { const m = solveBones(c, t, p); return ids.map((id) => applyMat(m[id], c.joints[id])); };
/** 足先の絵の、いちばん低い所。 */
const soleOf = ({ c, t }: Body, p: FramePose, foot: string): number => lowestPoint(solve(c, t, p).items.filter((it) => slotDef(c, it.slot)?.bone === foot)) ?? 0;

interface Slip { side: number; up: number; short: number; before: number; knee: number }
/**
 * 間 r の、足のずれ（画素・間の始めから）。side = 横・up = 縦（足首と足の裏のうち、よく止まっている方）・short = 脚が届かない時刻の、伸び切った所からのずれ・
 * before = 直す前のずれ・knee = ひざが、自然な側と逆へ元より深く折れた角度。
 */
function slipOf(b: Body, was: RigAnimation, now: RigAnimation, r: ContactRange, n = 40): Slip {
  const seen = screen(b, was), fixed = screen(b, now), leg = legOf(r.foot), [p0] = joints(b, fixed(r.from), [r.foot]), [o0] = joints(b, seen(r.from), [r.foot]), s0 = soleOf(b, fixed(r.from), r.foot);
  const l = limitsFor(b.t)[leg[1]], lean = l ? Math.abs(l[1]) - Math.abs(l[0]) : 0, out: Slip = { side: 0, up: 0, short: 0, before: 0, knee: 0 };
  let ankle = 0, sole = 0;
  for (let i = 0; i <= n; i++) {
    const x = r.from + ((r.to - r.from) * i) / n, pose = fixed(x), [U, K, F] = joints(b, pose, leg), need = dist(U, p0) - dist(U, K) - dist(K, F);
    out.before = Math.max(out.before, dist(joints(b, seen(x), [r.foot])[0], o0));
    if (need > 0.02) out.short = Math.max(out.short, dist(F, p0) - need);
    else { out.side = Math.max(out.side, Math.abs(F.x - p0.x)); ankle = Math.max(ankle, Math.abs(F.y - p0.y)); sole = Math.max(sole, Math.abs(soleOf(b, pose, r.foot) - s0)); }
    if (Math.abs(lean) > 10) { const s = Math.sign(lean); out.knee = Math.max(out.knee, Math.min(0, bendOf(b.c, b.t, seen(x), leg) * s) - bendOf(b.c, b.t, pose, leg) * s); }
  }
  out.up = was.ground === 'lock' ? Math.min(ankle, sole) : ankle;
  return out;
}
/** 直したのが、固定した足の 3 本の rot の行だけか（ほかの行は、同じ物のまま）。 */
function onlyLegs(was: RigAnimation, now: RigAnimation, ranges: readonly ContactRange[]): boolean {
  const legs = new Set(ranges.flatMap((r) => legOf(r.foot).map((id) => `${id}.rot`))), mine = (tr: { bone: string; prop: string }): boolean => legs.has(`${tr.bone}.${tr.prop}`);
  return was.tracks.every((tr) => mine(tr) || now.tracks.includes(tr)) && now.tracks.every((tr) => mine(tr) || was.tracks.includes(tr)) && now.slotTracks === was.slotTracks && now.events === was.events && now.duration === was.duration;
}

// ---- 付いている間を見つける（手で作った動き）----
{
  const b = body('front-standard'), find = (a: RigAnimation): string => show(findContacts(b.c, b.t, a));
  check('findContacts: 立っているだけなら、両足とも初めから終わりまで', find(motion(true, 2, [])) === 'footL 0-2 footR 0-2' && find(motion(false, 2, [])) === 'footL 0-2 footR 0-2', find(motion(true, 2, [])));
  const lift = keysOf([0, 0], [0.5, 0], [0.75, 60], [1, 0], [2, 0]);
  const once = find(motion(false, 2, [{ bone: 'legUpperL', prop: 'rot', keys: lift }]));
  check('findContacts: 上げている間だけ外れる（1 回きり）', /^footL 0-0\.5\d* footR 0-2 footL (0\.9\d|1)-2$/.test(once), once);
  const wrap = findContacts(b.c, b.t, motion(true, 2, [{ bone: 'legUpperL', prop: 'rot', keys: lift }])).filter((r) => r.foot === 'footL');
  check('findContacts: 繰り返す動きは、継ぎ目をまたぐ間を 1 つで返す（to が長さより大きい）', wrap.length === 1 && wrap[0].from > 0.9 && wrap[0].from < 1.05 && wrap[0].to > 2.45 && wrap[0].to < 2.6, show(wrap));
  const raised = find(motion(false, 2, [{ bone: 'legUpperR', prop: 'rot', keys: keysOf([0, 0], [0.2, 0], [0.4, 30], [2, 30]) }]));
  check('findContacts: 途中で上げて、上げたまま止まっている間は数えない', /^footL 0-2 footR 0-0\.\d+$/.test(raised), raised);
  check('findContacts: 流れ続ける足（ゆっくりでも）は数えない', find(motion(false, 2, [{ bone: 'root', prop: 'tx', keys: keysOf([0, 0], [2, 0.6]) }])) === '' && find(motion(false, 4, [{ bone: 'root', prop: 'tx', keys: keysOf([0, 0], [4, 0.3]) }])) === '');
  check('findContacts: 0.1 秒より短い間は数えない', find(motion(false, 1, [{ bone: 'root', prop: 'tx', keys: keysOf([0, 0], [0.45, 0.5], [0.52, 0.5], [1, 0]) }])) === '');
  const q = body('quad-standard');
  check('findContacts: 四足は、前足も', show(findContacts(q.c, q.t, motion(true, 1, [], 'quadruped'))) === 'footL 0-1 footR 0-1 handL 0-1 handR 0-1');
  let bad = '';
  for (const x of bodies) for (const a of motionsOf(x)) {
    const u = unitOf(x.c.joints), seen = screen(x, a);
    for (const r of findContacts(x.c, x.t, a)) {
      const p0 = joints(x, seen(r.from), [r.foot])[0];
      if (!(r.from >= 0 && r.from < a.duration && r.to - r.from >= 0.1 - 1e-6 && r.to - r.from <= a.duration + 1e-6 && (a.loop || r.to <= a.duration))) bad ||= `${x.id} ${a.id} ${show([r])}`;
      for (let i = 0; i <= 8; i++) if (dist(joints(x, seen(r.from + ((r.to - r.from) * i) / 8), [r.foot])[0], p0) > 0.032 * u) bad ||= `${x.id} ${a.id} ${show([r])} 動いている`;
    }
  }
  check('findContacts: 組み込み全部で、返した間の足は体の大きさの 3% より動かない・時刻は決まりの中', !bad, bad);
}

// ---- 1 姿勢の逆算 ----
{
  // 可動域の中の角度から足の置き所を作り（だから必ず届く）、その置き所だけを渡して解き直す
  const d = dice(61);
  let worst = 0, at = '', turn = 0, turnAt = '', side = 0, n = 0, squashed = 0;
  for (const b of bodies) for (const a of motionsOf(b)) for (const foot of b.t.family === 'quadruped' ? (['footL', 'handR'] as const) : (['footL', 'footR'] as const)) {
    const pose = screen(b, a)(d() * a.duration), limits = limitsFor(b.t), wide = widenLimits(limits, pose), leg = legOf(foot), name = `${b.id} ${a.id} ${foot}`;
    const want = rotsOf(pose, leg).map((v, i) => { const l = wide[leg[i]]; return Math.min(l?.[1] ?? 180, Math.max(l?.[0] ?? -180, v + (d() * 2 - 1) * [15, 25, 10][i])); }) as unknown as Rots;
    const goal = placeOf(b.c, b.t, withRots(pose, leg, want), foot), bend = bendOf(b.c, b.t, withRots(pose, leg, want), leg), s = bend < 0 ? -1 : 1;
    const r = solveLeg(b.c, b.t, pose, leg, { ...goal, side: s, near: rotsOf(pose, leg)[1] }, limits), now = withRots(pose, leg, r), got = placeOf(b.c, b.t, now, foot);
    const e = dist(got.p, goal.p), o = Math.abs(normDeg(got.turn - goal.turn));
    n++;
    if (leg.some((id) => (pose.bones[id]?.sy ?? 1) !== 1)) squashed++;
    if (e > worst) { worst = e; at = name; }
    if (o > turn) { turn = o; turnAt = name; }
    side = Math.max(side, -bendOf(b.c, b.t, now, leg) * s);
  }
  check('solveLeg: 組み込みの姿勢（脚に倍率のある物も）から、可動域の中で届く所へは、ぴったり置ける', worst < 0.01 && n > 900 && squashed > 100, `${n} 回（脚に倍率あり ${squashed}）・最大 ${worst.toFixed(4)} 画素 ${at}`);
  check('solveLeg: 先の骨の向きも合う・曲がる側は言われたとおり', turn < 0.01 && side < 0.01, `${turn.toFixed(4)} 度 ${turnAt}・逆へ ${side.toFixed(4)} 度`);
}

// ---- 固定する（手で作った動き）----
{
  const b = body('front-standard'), u = unitOf(b.c.joints);
  const sway = motion(true, 1, [{ bone: 'hip', prop: 'tx', keys: keysOf([0, 0], [0.25, 0.03], [0.75, -0.03], [1, 0]) }, { bone: 'hip', prop: 'ty', keys: keysOf([0, 0.04]) }, { bone: 'head', prop: 'rot', keys: keysOf([0, 3]) }]);
  const both: ContactRange[] = [{ foot: 'footL', from: 0, to: 1 }, { foot: 'footR', from: 0, to: 1 }], r = pinContacts(b.c, b.t, sway, both);
  const s = both.map((x) => slipOf(b, sway, r, x));
  check('pinContacts: 腰を落として左右に揺れる動きで、足が 0.75 画素より動かない（直す前は 7 画素より大きく動く）', valid(r) && s.every((x) => x.side <= 0.75 && x.up <= 0.75 && x.short <= 0.75 && x.before > 7), `${s.map((x) => `${x.before.toFixed(1)}→${Math.max(x.side, x.up).toFixed(2)}`).join('・')} ${problems(r)}`);
  check('pinContacts: 変えるのは、太もも・すね・足の角度の行だけ・元の動きは変わらない', onlyLegs(sway, r, both) && sway.tracks.length === 3 && r.tracks.length === 9);
  const same = (m: RigAnimation, l: readonly ContactRange[]): boolean => pinContacts(b.c, b.t, m, l) === m;
  check('pinContacts: 直す間が無い・もう止まっている・使えない指定は、同じ動きのまま', same(sway, []) && same(motion(true, 1, []), both) && same(motion(true, 1, [{ bone: 'head', prop: 'rot', keys: keysOf([0, 9]) }]), both)
    && same(sway, [{ foot: 'footL', from: Number.NaN, to: 1 }, { foot: 'footL', from: 0.5, to: 0.5 }, { foot: 'footR', from: 0.6, to: 0.2 }]));

  const kick = motion(false, 2, [{ bone: 'legUpperL', prop: 'rot', keys: keysOf([0, 0], [0.4, 0], [0.6, 30], [0.8, 4], [2, -4]) }, { bone: 'hip', prop: 'ty', keys: keysOf([0, 0.03]) }]);
  const range: ContactRange = { foot: 'footL', from: 1, to: 1.5 }, k = pinContacts(b.c, b.t, kick, [range]), e = slipOf(b, kick, k, range);
  const near = (x: number): number => Math.abs((sampleAnimation(k, x).bones.legUpperL?.rot ?? 0) - (sampleAnimation(kick, x).bones.legUpperL?.rot ?? 0));
  const apart = [0, 0.3, 0.6, 0.84, 1.66, 1.9].map(near), kept = row(kick, 'legUpperL')!.slice(0, 4).map((x) => row(k, 'legUpperL')!.some((y) => JSON.stringify(y) === JSON.stringify(x)));
  check('pinContacts: 間の前後 0.15 秒のほかは、元の動きと同じ（キーも元のまま）', valid(k) && e.side <= 0.75 && e.up <= 0.75 && e.before > 5 && apart.every((x) => x < 1e-9) && kept.every(Boolean), `${e.before.toFixed(1)}→${Math.max(e.side, e.up).toFixed(2)} 差 ${Math.max(...apart)} キー ${kept.join()}`);
  let jump = 0;
  for (let x = 0; x < 2; x += 0.001) for (const id of legOf('footL')) jump = Math.max(jump, Math.abs((sampleAnimation(k, x + 0.001).bones[id]?.rot ?? 0) - (sampleAnimation(k, x).bones[id]?.rot ?? 0)));
  check('pinContacts: 間の始まりと終わりで、角度が飛ばない', jump < 0.6, `1/1000 秒で最大 ${jump.toFixed(3)} 度`);

  // すき間 0.1 秒の 2 つの間・重なった間・継ぎ目をまたぐ間
  const slide = motion(true, 1, [{ bone: 'hip', prop: 'tx', keys: keysOf([0, 0], [0.5, 0.06], [1, 0]) }, { bone: 'hip', prop: 'ty', keys: keysOf([0, 0.05]) }]);
  for (const [name, l] of [['すき間が 0.1 秒', [[0.1, 0.4], [0.5, 0.8]]], ['すき間が無い', [[0.1, 0.4], [0.4, 0.8]]], ['重なっている', [[0.1, 0.5], [0.3, 0.8]]], ['継ぎ目をまたぐ', [[0.8, 1.2], [0.3, 0.6]]], ['1 周まるごと 2 つ', [[0, 0.5], [0.5, 1]]]] as const) {
    const list = l.map(([from, to]): ContactRange => ({ foot: 'footL', from, to })), x = pinContacts(b.c, b.t, slide, list);
    // 重なった分は、先の間の物（後の間は、先の間が終わってから）。すき間が無いと、終わりの時刻で次の間の所へ移るので、その手前まで見る
    const m = list.map((w, i) => slipOf(b, slide, x, { ...w, from: i && w.from > list[i - 1].from ? Math.max(w.from, list[i - 1].to) : w.from, to: w.to - 0.002 }));
    check(`pinContacts: 間が 2 つ（${name}）でも、どちらの間も足が止まる`, valid(x) && m.every((w) => w.side <= 0.75 && w.up <= 0.75), `${m.map((w) => Math.max(w.side, w.up).toFixed(2)).join('・')} ${problems(x)}`);
  }

  // 間の終わりと次の始まりが 1.4e-6 秒だけ離れていて、そのすき間に脚の元のキーがある（手で選んだ間や、丸めた時刻）。そこを切り出す所で落ちていた
  const thin = motion(true, 1, [...slide.tracks, { bone: 'legUpperL', prop: 'rot', keys: keysOf([0, 0], [0.5, 2], [1, 0]) }]), pair: ContactRange[] = [{ foot: 'footL', from: 0.1, to: 0.5 - 7e-7 }, { foot: 'footL', from: 0.5 + 7e-7, to: 0.8 }];
  const joined = pinContacts(b.c, b.t, thin, pair), both2 = pair.map((w) => slipOf(b, thin, joined, { ...w, to: w.to - 0.002 }));
  check('pinContacts: 間どうしが 1e-6 秒ほどしか離れていなくても、落ちない・足が止まる', valid(joined) && both2.every((w) => w.side <= 0.75 && w.up <= 0.75), `${both2.map((w) => Math.max(w.side, w.up).toFixed(2)).join('・')} ${problems(joined)}`);

  // 届かない時
  const rise = motion(false, 1, [{ bone: 'root', prop: 'ty', keys: keysOf([0, 0], [1, -0.2]) }, { bone: 'root', prop: 'tx', keys: keysOf([0, 0], [1, 0.1]) }]), all: ContactRange = { foot: 'footL', from: 0, to: 1 };
  const up = pinContacts(b.c, b.t, rise, [all]), end = screen(b, up)(1), start = joints(b, screen(b, up)(0), ['footL'])[0], leg = legOf('footL'), [U, K, F] = joints(b, end, leg);
  const miss = dist(F, start), need = dist(U, start) - dist(U, K) - dist(K, F);
  check('pinContacts: 脚が届かない時は、伸び切って、置く所の方を向く', valid(up) && need > 0.1 * u && miss - need < 0.75 && Math.abs(bendOf(b.c, b.t, end, leg)) < 1, `${miss.toFixed(1)} 画素（届かない分 ${need.toFixed(1)}）・ひざ ${bendOf(b.c, b.t, end, leg).toFixed(2)} 度`);
}

// ---- 歩き・走り（正面・斜め・横）----
{
  let n = 0, found = 0, side = 0, up = 0, short = 0, before = 0, knee = 0, bad = '', at = '';
  for (const b of bodies) for (const a of motionsOf(b)) {
    if (!/(^|-)(walk|run|trot)$/.test(a.id)) continue;
    n++;
    // 見つかった間。その場の歩き（足が流れ続ける）では見つからないので、接地する頃の間も手で渡して確かめる
    const seen = findContacts(b.c, b.t, a), D = a.duration, by = seen.length ? seen : (b.t.family === 'quadruped' ? (['footL', 'footR', 'handL', 'handR'] as const) : (['footL', 'footR'] as const)).flatMap((foot, i): ContactRange[] => [{ foot, from: (0.05 + (i % 2) * 0.5) * D, to: (0.3 + (i % 2) * 0.5) * D }]);
    if (seen.length) found++;
    const r = pinContacts(b.c, b.t, a, by);
    if (!valid(r) || !onlyLegs(a, r, by)) bad ||= `${b.id} ${a.id} ${problems(r)}`;
    for (const x of by) {
      const s = slipOf(b, a, r, x);
      if (Math.max(s.side, s.up) > Math.max(side, up)) at = `${b.id} ${a.id} ${x.foot}`;
      side = Math.max(side, s.side); up = Math.max(up, s.up); short = Math.max(short, s.short); before = Math.max(before, s.before); knee = Math.max(knee, s.knee);
    }
  }
  check(`歩き・走り ${n} 組（素体 × 向き）: 直した後の足のずれが 0.75 画素以下`, n >= 20 && side <= 0.75 && up <= 0.75 && short <= 0.75, `横 ${side.toFixed(3)}・縦 ${up.toFixed(3)}（${at}）・届かない時の余り ${short.toFixed(3)}・直す前は最大 ${before.toFixed(1)}・自動で見つかった組 ${found}`);
  check('歩き・走り: 検査が空・脚のほかの行は同じ物のまま', !bad, bad);
  check('歩き・走り: ひざが逆に折れない', knee <= 1, `${knee.toFixed(2)} 度`);
}

// ---- 組み込みの動き全部 ----
{
  // 全部の素体で流すと 2 分かかるので、向きと型ごとに 1 体ずつ。脚に倍率のある動き（しゃがむ・構え・勝ち など）は、小さい体と獣の体でも確かめる
  const some = new Set(['crouch', 'stance', 'victory', 'punch', 'blast', 'think', 'joy', 'down']), jobs: [Body, RigAnimation][] = [];
  for (const id of ['front-standard', 'side-standard', 'quarter-standard', 'quad-standard']) for (const a of motionsOf(body(id))) jobs.push([body(id), a]);
  for (const id of ['front-sd', 'quarter-sd', 'beast-front', 'beast-quarter']) for (const a of motionsOf(body(id))) if (some.has(a.id)) jobs.push([body(id), a]);
  let ranges = 0, bad = '', side = 0, sideAt = '', up = 0, upAt = '', short = 0, shortAt = '', knee = 0, sink = 0, sinkAt = '', slow = 0, slowAt = '', moved = 0;
  for (const [b, a] of jobs) {
    const list = findContacts(b.c, b.t, a), t0 = performance.now(), r = pinContacts(b.c, b.t, a, list), ms = performance.now() - t0, name = `${b.id} ${a.id}`;
    if (ms > slow) { slow = ms; slowAt = name; }
    if (!valid(r) || !onlyLegs(a, r, list)) bad ||= `${name} ${problems(r)}`;
    if (r === a) continue;
    moved++;
    for (const x of list) {
      const s = slipOf(b, a, r, x, 24);
      ranges++;
      if (s.side > side) { side = s.side; sideAt = `${name} ${x.foot}`; }
      if (s.up > up) { up = s.up; upAt = `${name} ${x.foot}`; }
      if (s.short > short) { short = s.short; shortAt = `${name} ${x.foot}`; }
      knee = Math.max(knee, s.knee);
    }
    // 接地をそろえる動きで、足を直したせいで体ごと上下しないか（腰の高さ）
    const seen = screen(b, a), now = screen(b, r);
    for (let i = 0; i <= 24; i++) { const v = Math.abs(joints(b, now((a.duration * i) / 24), ['hip'])[0].y - joints(b, seen((a.duration * i) / 24), ['hip'])[0].y); if (v > sink) { sink = v; sinkAt = name; } }
  }
  check(`組み込みの動き ${jobs.length} 組: 直した後も検査が空・脚のほかの行は同じ物のまま`, !bad && moved > 100, bad || `直した ${moved} 組・${ranges} 区間・いちばん遅い物 ${slow.toFixed(0)} ms（${slowAt}）`);
  check('組み込みの動き: 届く所では、足のずれが 0.75 画素以下（縦は、足首か足の裏のどちらかが止まっている）', side <= 0.75 && up <= 0.75, `横 ${side.toFixed(3)}（${sideAt}）・縦 ${up.toFixed(3)}（${upAt}）`);
  check('組み込みの動き: 届かない所では、伸び切った所から 0.75 画素以内', short <= 0.75, `${short.toFixed(3)}（${shortAt}）`);
  check('組み込みの動き: ひざが逆に折れない', knee <= 1, `${knee.toFixed(2)} 度`);
  check('組み込みの動き: 体が沈まない・浮かない（腰の高さの変わりが 3 画素以下）', sink <= 3, `${sink.toFixed(2)} 画素（${sinkAt}）`);
}

// ---- 逆算の部品 ----
{
  const b = body('front-standard'), pose: FramePose = { bones: { legUpperL: { ...REST_BONE, rot: 10, sy: 0.7 } }, slots: {} };
  const next = withRots(pose, legOf('footL'), [1, 2, 3]);
  check('withRots・rotsOf: 角度だけを差し替える（倍率は残る・元は変わらない）', rotsOf(next, legOf('footL')).join() === '1,2,3' && next.bones.legUpperL.sy === 0.7 && pose.bones.legUpperL.rot === 10 && b.c.joints.footL !== undefined);
}

done();
