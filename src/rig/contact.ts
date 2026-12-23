// 足の固定（足がすべらないようにする）。契約は docs/assetmaker/pro-contract.md §3・型は pose-types.ts の ContactRange。DOM を触らない・引数を書き換えない。
// 足の位置は、画面に出る姿勢で測る（接地をそろえる動き〔ground: 'lock'〕は、applyGround を掛けた後）。
// 直すのは、上の骨・下の骨・足の 3 本の rot だけ。固定する間と、その前後のなじませる間のほかは、元のキーのまま。
import { sampleAnimation } from './anim.ts';
import { boneDef, unitOf } from './family.ts';
import { closeRows, EPS_T, openRows, rowId, shiftKeys } from './key-rows.ts';
import type { RowAt, Rows } from './key-rows.ts';
import { mixKeys } from './key-mix.ts';
import type { Blend } from './key-mix.ts';
import { reduceKeys } from './key-reduce.ts';
import { capKeys, dropHolds, joinKeys, sliceKeys } from './key-split.ts';
import { limitsFor, widenLimits } from './limits.ts';
import { applyMat, dist, normDeg } from './math.ts';
import { dragJoint, rotateBone } from './pose-edit.ts';
import type { ContactRange } from './pose-types.ts';
import { applyGround, solveBones } from './skeleton.ts';
import type { FramePose, Key, RigAnimation, RigCharacter, RigTemplate, Vec2 } from './types.ts';

type Foot = ContactRange['foot'];
const FEET: readonly Foot[] = ['footL', 'footR'];
const QUAD_FEET: readonly Foot[] = ['footL', 'footR', 'handL', 'handR'];

const shown = (c: RigCharacter, t: RigTemplate, pose: FramePose): FramePose => (pose.ground ? applyGround(c, t, pose) : pose);
const jointOf = (c: RigCharacter, t: RigTemplate, id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
/** 画面に出る姿勢 pose での、足の関節の位置と、足の向き（度）。 */
function footAt(c: RigCharacter, t: RigTemplate, pose: FramePose, foot: Foot): { p: Vec2; turn: number } {
  const m = solveBones(c, t, pose)[foot];
  return { p: applyMat(m, jointOf(c, t, foot)), turn: (Math.atan2(m[1], m[0]) * 180) / Math.PI };
}

// ---- 付いている間を見つける -------------------------------------------------------------------------

/** 測る間隔（秒）・動いていないと見なす広さ（体の大きさの比）・地面と見なす高さ（いちばん低い所からの比）・いちばん短い間（秒）。 */
const STEP = 1 / 48;
const STILL = 0.03;
const NEAR = 0.06;
const SHORTEST = 0.1;

/**
 * 足が地面に付いて、動いていない間。足の関節が、間の始めの位置から体の大きさの 3% より動かない所を返す（始まりの順）。
 * 足が後ろへ流れ続ける、その場の歩き・走り（横・斜め）の足は、付いている間に数えない。
 * 繰り返す動きで継ぎ目をまたぐ間は、to が長さより大きい（to - 長さ = 次の周での終わり）。ずっと付いている足は 0〜長さ。
 */
export function findContacts(c: RigCharacter, t: RigTemplate, a: RigAnimation): ContactRange[] {
  const d = a.duration;
  if (!(d > EPS_T)) return [];
  const n = Math.max(8, Math.ceil(d / STEP)), h = d / n, u = unitOf(c.joints);
  const feet = a.family === 'quadruped' ? QUAD_FEET : FEET, once: RigAnimation = { ...a, loop: false };
  const at = Array.from({ length: n + 1 }, (_, i) => solveBones(c, t, shown(c, t, sampleAnimation(once, a.loop && i === n ? 0 : i * h))));
  const out: ContactRange[] = [];
  for (const foot of feet) {
    const p = at.map((m) => applyMat(m[foot], jointOf(c, t, foot))), low = Math.max(...p.map((q) => q.y)) - NEAR * u;
    const spot = (i: number): Vec2 => p[i > n ? i - n : i];
    const calm = (i: number, speed: number): boolean => { const x = spot(i), y = spot(i + 1); return x.y >= low && y.y >= low && dist(x, y) <= speed * u * h; };
    // i0〜i1 の中の、速さ speed 以下の続き。3% より流れていたら、もっと遅い所だけに絞ってやり直す（ゆっくり動き続ける足を、止まっていると見ないように、その分長く止まっている事を求める）
    const scan = (i0: number, i1: number, speed: number): void => {
      if (speed < 0.01) return;
      for (let i = i0; i < i1; i++) {
        if (!calm(i, speed)) continue;
        let j = i + 1;
        while (j < i1 && calm(j, speed)) j++;
        let far = 0;
        for (let k = i + 1; k <= j; k++) far = Math.max(far, dist(spot(k), spot(i)));
        if (far > STILL * u) scan(i, j, speed / 2);
        else if ((j - i) * h >= (speed >= STILL / SHORTEST ? SHORTEST : (2 * STILL) / speed) - 1e-9) out.push({ foot, from: i * h, to: j === n ? d : j * h });
        i = j;
      }
    };
    // 繰り返す動きは、足が動いている所から 1 周ぶん見る（継ぎ目をまたぐ間を 2 つに切らない）
    const top = STILL / SHORTEST;
    let start = 0;
    if (a.loop) { while (start < n && calm(start, top)) start++; if (start === n) start = 0; }
    scan(start, a.loop ? start + n : n, top);
  }
  return out.map((r) => (r.from >= d - EPS_T ? { ...r, from: r.from - d, to: r.to - d } : r)).sort((x, y) => x.from - y.from || feet.indexOf(x.foot) - feet.indexOf(y.foot));
}

// ---- 固定する ------------------------------------------------------------------------------------

/** 固定する前後で、元の動きへなじませる長さ（秒）。 */
const EASE_SECONDS = 0.15;
/** 固定する間の、足の向きの揺れがこれ（度）より小さければ、向きも始めのまま止める。大きければ（かかとが上がるなど）元の動きの向きを残す。 */
const FLAT = 5;
/** 標本の間で、足がこれ（画素）より外れる所は細かくする。 */
const GOAL = 0.2;

interface Pin { readonly from: number; readonly to: number; readonly p: Vec2; readonly turn: number | null }
type Bones3 = readonly [string, string, string];
type Rots = readonly [number, number, number];
interface Shot { readonly t: number; readonly r: Rots }

const chainOf = (foot: Foot): Bones3 => { const lower = boneDef(foot)!.parent!; return [boneDef(lower)!.parent!, lower, foot]; };
const rotsOf = (pose: FramePose, b: Bones3): Rots => [pose.bones[b[0]]?.rot ?? 0, pose.bones[b[1]]?.rot ?? 0, pose.bones[b[2]]?.rot ?? 0];
function withRots(pose: FramePose, b: Bones3, r: Rots): FramePose {
  const bones = { ...pose.bones };
  b.forEach((id, i) => { bones[id] = { ...(bones[id] ?? { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 }), rot: r[i] }; });
  return { ...pose, bones };
}

/** 使える間だけを、始まりの順に（重なりは後の方を縮める・使えない数は落とす）。 */
function cleanRanges(a: RigAnimation, foot: Foot, ranges: readonly ContactRange[]): { from: number; to: number }[] {
  const d = a.duration, out: { from: number; to: number }[] = [];
  const list = ranges.filter((r) => r.foot === foot && Number.isFinite(r.from) && Number.isFinite(r.to)).map((r) => {
    const from = a.loop ? ((r.from % d) + d) % d : Math.max(0, r.from);
    return { from, to: a.loop ? from + Math.min(d, r.to - r.from) : Math.min(d, r.to) };
  }).sort((x, y) => x.from - y.from);
  for (const r of list) {
    const from = Math.max(r.from, out.length ? out[out.length - 1].to : 0), to = a.loop && out.length ? Math.min(r.to, out[0].from + d) : r.to;
    if (to - from > 4 * EPS_T) out.push({ from, to });
  }
  return out;
}

/**
 * ranges の間、足をその間の始めの位置に止める。2 本の骨の逆算（pose-edit.ts の dragJoint）で、太もも・すね・足（四足の前足は前脚の 3 本）の rot をキーに焼く。
 * 届かない時は、伸び切る所まで。間の前後 0.15 秒で元の動きへなじませる。ほかの骨・絵・合図は変わらない。
 */
export function pinContacts(c: RigCharacter, t: RigTemplate, a: RigAnimation, ranges: readonly ContactRange[]): RigAnimation {
  if (!(a.duration > EPS_T)) return a;
  const once: RigAnimation = { ...a, loop: false }, d = a.duration, wrap = (x: number): number => (a.loop && x > d + EPS_T ? x - d : Math.min(d, x));
  const jobs = QUAD_FEET.map((foot) => ({ foot, pins: cleanRanges(a, foot, ranges).map((r): Pin => {
    const seen = (x: number): { p: Vec2; turn: number } => footAt(c, t, shown(c, t, sampleAnimation(once, wrap(x))), foot), first = seen(r.from);
    let sway = 0;
    for (let x = r.from; x <= r.to; x += STEP) sway = Math.max(sway, Math.abs(normDeg(seen(x).turn - first.turn)));
    return { ...r, p: first.p, turn: sway <= FLAT ? first.turn : null };
  }) })).filter((j) => j.pins.length > 0);
  // 接地をそろえる動きでは、片足を直すと体の高さが変わり、もう片足がずれる。何回か繰り返して合わせる
  const rounds = a.ground === 'lock' && jobs.length > 1 ? 3 : 1;
  let out = a;
  for (let k = 0; k < rounds; k++) for (const { foot, pins } of jobs) out = pinFoot(c, t, a, out, foot, pins);
  return out;
}

/** 1 本の足を直す。orig = 直す前の動き（足の 3 本の元の角度）・now = ほかの足を直した動き。 */
function pinFoot(c: RigCharacter, t: RigTemplate, orig: RigAnimation, now: RigAnimation, foot: Foot, pins: readonly Pin[]): RigAnimation {
  const bones = chainOf(foot), d = orig.duration, limits = limitsFor(t);
  const wrap = (x: number): number => (orig.loop && x > d + EPS_T ? x - d : Math.min(d, x));
  const once: RigAnimation = { ...now, loop: false }, was: RigAnimation = { ...orig, loop: false, slotTracks: [], tracks: orig.tracks.filter((tr) => bones.includes(tr.bone)) };
  const wasAt = (x: number): Rots => rotsOf(sampleAnimation(was, wrap(x)), bones);
  const poseAt = (x: number): FramePose => withRots(sampleAnimation(once, wrap(x)), bones, wasAt(x));
  /** 時刻 x で、足を pin の位置に置く 3 本の角度。 */
  const solve = (x: number, pin: Pin): Rots => {
    let pose = poseAt(x);
    const lim = widenLimits(limits, pose);
    for (let i = 0; i < (pose.ground ? 12 : 1); i++) {
      const view = shown(c, t, pose);
      if (i > 0 && dist(footAt(c, t, view, foot).p, pin.p) < 0.03) break;
      let next = dragJoint(c, t, view, foot, pin.p, { limits: lim, pins: [] });
      if (pin.turn !== null) next = rotateBone(next, foot, normDeg(pin.turn - footAt(c, t, next, foot).turn), lim);
      pose = withRots(pose, bones, rotsOf(next, bones));
    }
    return rotsOf(pose, bones);
  };
  const missAt = (x: number, r: Rots, pin: Pin): number => dist(footAt(c, t, shown(c, t, withRots(poseAt(x), bones, r)), foot).p, pin.p);
  const rows = openRows(now), own = openRows(orig);
  const pieces = bones.map(() => [] as { p: number; q: number; keys: Key[] }[]);
  const shots = pins.map((pin) => sampled(pin, own, bones, orig, (x) => solve(x, pin), (x, r) => missAt(x, r, pin)));
  pins.forEach((pin, i) => {
    const list = shots[i], first = list[0], last = list[list.length - 1];
    const before = i ? pins[i - 1].to : orig.loop ? pins[pins.length - 1].to - d : 0, after = i + 1 < pins.length ? pins[i + 1].from : orig.loop ? pins[0].from + d : d;
    // 始めの位置へ止めるので、入りの直しは普通は 0（ひざを自然な側へ直した時だけ、入る前からなじませる）
    const easeIn = first.r.some((v, b) => Math.abs(v - wasAt(first.t)[b]) > 0.02) ? Math.min(EASE_SECONDS, (pin.from - before) / 2) : 0;
    const easeOut = Math.min(EASE_SECONDS, i + 1 < pins.length || orig.loop ? Math.max(0, after - pin.to) : d - pin.to);
    bones.forEach((_, b) => {
      const line = twice(own, bones[b], orig), blend: Blend = { add: true, scale: false, tol: 0.1, fix: (v) => v };
      const ramp = (p: number, q: number, by: number, w0: number, w1: number): void => { if (q - p > 4 * EPS_T) pieces[b].push({ p, q, keys: mixKeys(blend, line, [{ t: p, v: by }], p, q, w0, w1) }); };
      ramp(pin.from - easeIn, pin.from, first.r[b] - wasAt(first.t)[b], 0, 1);
      pieces[b].push({ p: pin.from, q: pin.to, keys: thinned(list, b) });
      ramp(pin.to, pin.to + easeOut, last.r[b] - wasAt(last.t)[b], 1, 0);
    });
  });
  bones.forEach((bone, b) => {
    const at: RowAt = { kind: 'bone', bone, prop: 'rot' }, id = rowId(at);
    const keys = assemble((own.get(id)?.keys ?? [{ t: 0, v: 0 }]) as readonly Key[], pieces[b], d);
    if (keys.every((k) => k.v === 0)) rows.delete(id); else rows.set(id, { at, keys });
  });
  return closeRows(now, rows);
}

/** 元の行を、2 周ぶん並べた物（継ぎ目をまたぐ所を続けて読むため）。始まりの前の分は、1 周前にずらした物を頭に足す。 */
function twice(rows: Rows, bone: string, a: RigAnimation): readonly Key[] {
  const keys = (rows.get(rowId({ kind: 'bone', bone, prop: 'rot' }))?.keys ?? [{ t: 0, v: 0 }]) as readonly Key[], d = a.duration;
  if (!a.loop || keys.length < 2) return keys;
  const one = sliceKeys(keys, 0, d);
  return [-d, 0, d].map((by) => shiftKeys(one, by)).reduce((x, y) => joinKeys(x, y));
}

/** 固定する間の標本。1/24 秒ごとと元のキーの時刻で解き、間で足が外れる所だけ、割って解き足す。 */
function sampled(pin: Pin, own: Rows, bones: Bones3, a: RigAnimation, solve: (x: number) => Rots, miss: (x: number, r: Rots) => number): Shot[] {
  const times = [pin.from, pin.to], n = Math.max(1, Math.round((pin.to - pin.from) * 24));
  for (let i = 1; i < n; i++) times.push(pin.from + ((pin.to - pin.from) * i) / n);
  for (const { at, keys } of own.values()) if (at.kind === 'bone' && (bones.includes(at.bone) || at.bone === 'hip' || at.bone === 'root' || at.bone === 'chest')) {
    for (const k of keys) for (const x of a.loop ? [k.t, k.t + a.duration] : [k.t]) if (x > pin.from && x < pin.to) times.push(x);
  }
  times.sort((x, y) => x - y);
  const out: Shot[] = [];
  const fill = (p: Shot, q: Shot, depth: number): void => {
    if (depth === 0 || q.t - p.t < 1 / 400) return;
    const x = (p.t + q.t) / 2, half: Rots = [(p.r[0] + q.r[0]) / 2, (p.r[1] + q.r[1]) / 2, (p.r[2] + q.r[2]) / 2];
    if (miss(x, half) <= GOAL) return;
    const m: Shot = { t: x, r: solve(x) };
    if (miss(x, m.r) > miss(x, half) - 0.01) return; // 届かない所は、割っても良くならない
    fill(p, m, depth - 1); out.push(m); fill(m, q, depth - 1);
  };
  for (const x of times) {
    const last = out[out.length - 1];
    if (last && x - last.t < 1e-4) continue;
    const s: Shot = { t: x, r: solve(x) };
    if (last) fill(last, s, 4);
    out.push(s);
  }
  if (out[out.length - 1].t !== pin.to) out[out.length - 1] = { t: pin.to, r: solve(pin.to) };
  return out;
}

/** 標本 → キー。3 本の誤差が重なっても足が 0.75 画素の中に残るように、角度の許しは小さくする。 */
const thinned = (list: readonly Shot[], b: number): Key[] => {
  const keys = reduceKeys(list.map((s) => ({ t: s.t, v: s.r[b] })), 0.02);
  return keys.length > 1 ? keys : [keys[0], { t: list[list.length - 1].t, v: keys[0].v }];
};

/** 元のキーの中の、直した所（pieces）だけを差し替える。長さの外へ出た分は、輪の反対側へ回す。 */
function assemble(keys: readonly Key[], pieces: readonly { p: number; q: number; keys: Key[] }[], d: number): readonly Key[] {
  const parts: { p: number; q: number; keys: Key[] }[] = [];
  for (const { p, q, keys: k } of pieces) {
    for (const by of [-d, 0, d]) {
      const from = Math.max(0, p + by), to = Math.min(d, q + by);
      if (to - from > 2 * EPS_T) parts.push({ p: from, q: to, keys: shiftKeys(sliceKeys(k, from - by, to - by), by, d) });
    }
  }
  parts.sort((x, y) => x.p - y.p);
  let out: Key[] = [], at = 0;
  for (const part of parts) {
    if (part.p - at > EPS_T) out = joinKeys(out, sliceKeys(keys, at, part.p));
    out = joinKeys(out, part.keys);
    at = part.q;
  }
  if (d - at > EPS_T) out = joinKeys(out, sliceKeys(keys, at, d));
  return capKeys(dropHolds(out, keys), d);
}
