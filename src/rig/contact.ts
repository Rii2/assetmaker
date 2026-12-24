// 足の固定（足がすべらないようにする）。契約は docs/assetmaker/pro-contract.md §3・型は pose-types.ts の ContactRange。DOM を触らない・引数を書き換えない。
// 足の位置は、画面に出る姿勢で測る（接地をそろえる動き〔ground: 'lock'〕は、applyGround を掛けた後）。
// 直すのは、上の骨・下の骨・足の 3 本の rot だけ。固定する間と、その前後のなじませる間のほかは、元のキーのまま。
import { sampleAnimation } from './anim.ts';
import { boneDef, slotDef, unitOf } from './family.ts';
import { closeRows, EPS_T, openRows, rowId, shiftKeys } from './key-rows.ts';
import type { RowAt, Rows } from './key-rows.ts';
import { mixKeys } from './key-mix.ts';
import type { Blend } from './key-mix.ts';
import { reduceKeys } from './key-reduce.ts';
import { capKeys, dropHolds, JUMP, joinKeys, jumpsOf, sliceKeys } from './key-split.ts';
import { bendOf, bendSide, legOf, placeOf, rotsOf, solveLeg, withRots } from './leg-solve.ts';
import type { Foot, Leg, Rots } from './leg-solve.ts';
import { limitsFor } from './limits.ts';
import { applyMat, dist, normDeg } from './math.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { ContactRange } from './pose-types.ts';
import { rotateBone } from './pose-edit.ts';
import { applyGround, lowestPoint, solve, solveBones } from './skeleton.ts';
import type { FramePose, Key, RigAnimation, RigCharacter, RigTemplate, Vec2 } from './types.ts';

const FEET: readonly Foot[] = ['footL', 'footR'];
const QUAD_FEET: readonly Foot[] = ['footL', 'footR', 'handL', 'handR'];

const shown = (c: RigCharacter, t: RigTemplate, pose: FramePose): FramePose => (pose.ground ? applyGround(c, t, pose) : pose);
const jointOf = (c: RigCharacter, t: RigTemplate, id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };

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
/** 元の動きのままで、足のずれがこれ（画素）に収まっている間は、もう止まっているので触らない。 */
const RESTING = 0.1;
/** 標本の間で、足がこれ（画素）より外れる所は細かくする。 */
const GOAL = 0.2;
/** 接地をそろえる動きで、直した後の体の高さに合わせてやり直す、ずれの大きさ（画素）と、多くて何回か。 */
const AGAIN = 0.3;
const ROUNDS = 4;

type At<T> = (x: number) => T;
/**
 * 固定する 1 つの間。p = 足の関節を置く所・sole = 足の裏の高さ（接地をそろえる動きで、地面に付いている足だけ。p の高さより優先）・
 * turn = 足の向き（null = 元の動きの向き）・side = ひざの曲がる側・still = もう止まっている（触らない）。
 */
interface Pin { readonly from: number; readonly to: number; readonly p: Vec2; readonly sole: number | null; readonly turn: number | null; readonly side: 1 | -1; readonly still: boolean }
/** 時刻 t の 3 本の角度・足の関節を置いた所・残ったずれ（画素。脚が届かない時だけ大きい）。 */
interface Shot { readonly t: number; readonly r: Rots; readonly p: Vec2; readonly miss: number }
interface Job { readonly leg: Leg; readonly pins: readonly Pin[] }
interface Piece { readonly p: number; readonly q: number; readonly keys: readonly Key[] }
/** seen = 元の動きの、画面に出る姿勢（時刻は 2 周目まで）・ground = 地面の高さ（立っている時の、足の裏の高さ。接地をそろえる動きだけ）。 */
interface Ctx { readonly c: RigCharacter; readonly t: RigTemplate; readonly a: RigAnimation; readonly own: Rows; readonly seen: At<FramePose>; readonly ground: number | null }

/** 足の裏の高さ = 足先の骨に付いた絵の、いちばん低い所（絵が無ければ null）。すねやひじの絵は数えない（寝る・しゃがむ姿勢では、そちらが足より低い）。 */
const soleOf = (c: RigCharacter, t: RigTemplate, pose: FramePose | null, leg: Leg): number | null => lowestPoint(solve(c, t, pose).items.filter((it) => slotDef(c, it.slot)?.bone === leg[2]));

/** 使える間だけを、始まりの順に（重なりは後の方を縮める・使えない数は落とす）。 */
function cleanRanges(a: RigAnimation, foot: Foot, ranges: readonly ContactRange[]): { from: number; to: number }[] {
  const d = a.duration, out: { from: number; to: number }[] = [];
  // もう 0〜長さの中にある時刻は、計算を通さない（端数が付くと、隣り合う間の境目の時刻がずれる）
  const turned = (x: number): number => (x >= 0 && x < d ? x : ((x % d) + d) % d);
  const list = ranges.filter((r) => r.foot === foot && Number.isFinite(r.from) && Number.isFinite(r.to)).map((r) => {
    const from = a.loop ? turned(r.from) : Math.max(0, r.from);
    return { from, to: a.loop ? from + Math.min(d, r.to - r.from) : Math.min(d, r.to) };
  }).sort((x, y) => x.from - y.from);
  for (const r of list) {
    const from = Math.max(r.from, out.length ? out[out.length - 1].to : 0), to = a.loop && out.length ? Math.min(r.to, out[0].from + d) : r.to;
    if (to - from > 4 * EPS_T) out.push({ from, to });
  }
  return out;
}

/** 動きの、画面に出る姿勢（同じ時刻は 1 度だけ求める）。繰り返す動きは 2 周目の時刻も読める。 */
function viewOf(c: RigCharacter, t: RigTemplate, a: RigAnimation): At<FramePose> {
  const once: RigAnimation = { ...a, loop: false }, d = a.duration, got = new Map<number, FramePose>();
  return (x) => {
    const time = a.loop && x > d + EPS_T ? x - d : Math.min(d, x);
    let pose = got.get(time);
    if (!pose) { pose = shown(c, t, sampleAnimation(once, time)); got.set(time, pose); }
    return pose;
  };
}

/** from〜to を 1/24 秒ほどに等分した時刻（両端つき）。 */
const evenly = (from: number, to: number): number[] => { const n = Math.max(1, Math.round((to - from) / KEY_SNAP)); return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n); };

/**
 * ranges の間、足をその間の始めの位置に止める。太もも・すね・足（四足の前足は前脚の 3 本）の rot だけを、2 本の骨の逆算で焼き直す。
 * 届かない時は、伸び切る所まで。間の前後 0.15 秒で元の動きへなじませる。ほかの骨・絵・合図は変わらない。もう止まっている間のキーも変えない。
 * 接地をそろえる動きでは、体の高さを変えないように、地面に付く足は足の裏を地面に付けたまま止める（脚の倍率で靴の絵の高さが変わる分だけ、足首は上下する）。
 */
export function pinContacts(c: RigCharacter, t: RigTemplate, a: RigAnimation, ranges: readonly ContactRange[]): RigAnimation {
  if (!(a.duration > EPS_T)) return a;
  const lock = a.ground === 'lock', feet = a.family === 'quadruped' ? QUAD_FEET : FEET;
  const levels = lock ? feet.map((foot) => soleOf(c, t, null, legOf(foot))).filter((y) => y !== null) : [];
  const k: Ctx = { c, t, a, own: openRows(a), seen: viewOf(c, t, a), ground: levels.length ? Math.max(...levels) : null };
  const jobs = QUAD_FEET.map((foot): Job => ({ leg: legOf(foot), pins: cleanRanges(a, foot, ranges).map((r) => pinOf(k, legOf(foot), r)) })).filter((j) => j.pins.length > 0);
  let view = k.seen, best: { anim: RigAnimation; score: number } | null = null;
  for (let round = 0; round < ROUNDS; round++) {
    const rows = openRows(a), shots = new Map<Pin, readonly Shot[]>();
    for (const job of jobs) pinFoot(k, rows, job, view, shots);
    if (!shots.size) return a;
    const anim: RigAnimation = { ...a, tracks: closeRows(a, rows).tracks };
    if (!lock) return anim;
    // なじませる間の足が地面より下へ出ると、体ごと持ち上がって、止めた足も動く。そういう所があれば、その体の高さでやり直す
    const now = viewOf(c, t, anim);
    let sum = 0, count = 0, again = false;
    for (const { leg, pins } of jobs) for (const pin of pins) for (const s of shots.get(pin) ?? []) {
      const far = dist(placeOf(c, t, now(s.t), leg[2]).p, s.p);
      sum += far; count++;
      again ||= far - s.miss > AGAIN;
    }
    if (best && sum / count > best.score - 0.01) break;
    best = { anim, score: sum / count };
    if (!again) break;
    view = now;
  }
  return best!.anim;
}

/** 間 r の決まり（置く所・足の向き・ひざの側）を、元の動きから決める。 */
function pinOf({ c, t, a, seen, ground }: Ctx, leg: Leg, r: { from: number; to: number }): Pin {
  const times = evenly(r.from, r.to).flatMap((x, i, l) => (i ? [(l[i - 1] + x) / 2, x] : [x])), [first, ...rest] = times.map((x) => placeOf(c, t, seen(x), leg[2]));
  const sway = Math.max(...rest.map((q) => Math.abs(normDeg(q.turn - first.turn)))), slip = Math.max(...rest.map((q) => dist(q.p, first.p)));
  // 地面に付く足か（間のどこかで足の裏が地面の高さにあり、始めにもその近くにある）。奥の足のようにいつも地面より上にある足と、宙から始まる間（手で選んだ時）は、足の関節を止める
  const low = ground === null ? null : Math.max(...times.map((x) => soleOf(c, t, seen(x), leg) ?? -Infinity)), start = soleOf(c, t, seen(r.from), leg) ?? -Infinity;
  const sole = low !== null && low >= ground! - 0.1 && start >= ground! - STILL * unitOf(c.joints) ? low : null;
  // 接地をそろえる動きで足の向きが変わると、足の裏の高さが変わって体ごと上下する。だから、止める間は向きもいつも止める
  return { ...r, p: first.p, sole, turn: a.ground === 'lock' || sway <= FLAT ? first.turn : null, side: bendSide(limitsFor(t), leg, bendOf(c, t, seen(r.from), leg)), still: slip <= RESTING };
}

/** 1 本の足を直して rows へ入れる。view = 体の高さを読む姿勢（1 回目は元の動きの物）・shots へ、間ごとの標本を残す。 */
function pinFoot(k: Ctx, rows: Rows, { leg, pins }: Job, view: At<FramePose>, shots: Map<Pin, readonly Shot[]>): void {
  for (const pin of pins) if (!pin.still) shots.set(pin, shotsOf(k, leg, pin, view));
  if (!pins.some((p) => shots.has(p))) return;
  const { a, own, seen } = k, d = a.duration, n = pins.length;
  /** その間の、始め・終わりの角度と、元の角度との差（触らない間は 0）。 */
  const by = (pin: Pin, end: boolean): Rots => {
    const l = shots.get(pin);
    if (!l) return [0, 0, 0];
    const { t: x, r } = l[end ? l.length - 1 : 0], was = rotsOf(seen(x), leg);
    return [r[0] - was[0], r[1] - was[1], r[2] - was[2]];
  };
  const moved = (r: Rots): boolean => r.some((v) => Math.abs(v) > 0.02);
  // 間どうしのすき間（i の後ろ。繰り返す動きは輪・1 回きりの動きの前後の端は、動きの端まで）
  const gap = (i: number): number => (i < 0 ? (a.loop ? gap(n - 1) : pins[0].from) : (i + 1 < n ? pins[i + 1].from : a.loop ? pins[0].from + d : d) - pins[i].to);
  // 始めの位置へ止めるので、入りの直しは普通は 0（ひざの側や置く所を変えた時だけ、入る前からなじませる）。すき間は、前の間の出と分け合う
  const easeIn = pins.map((pin, i) => (moved(by(pin, false)) ? Math.min(EASE_SECONDS, gap(i - 1) / 2) : 0));
  const easeOut = pins.map((pin, i) => (moved(by(pin, true)) ? Math.min(EASE_SECONDS, gap(i) - (i + 1 < n ? easeIn[i + 1] : a.loop ? easeIn[0] : 0)) : 0));
  leg.forEach((bone, b) => {
    const at: RowAt = { kind: 'bone', bone, prop: 'rot' }, keys = (own.get(rowId(at))?.keys ?? [{ t: 0, v: 0 }]) as readonly Key[];
    const line = threeTimes(keys, a), add: Blend = { add: true, scale: false, tol: 0.1, fix: (v) => v }, pieces: Piece[] = [];
    const ramp = (p: number, q: number, v: number, w0: number, w1: number): void => { if (q - p > 4 * EPS_T) pieces.push({ p, q, keys: mixKeys(add, line, [{ t: p, v }], p, q, w0, w1) }); };
    pins.forEach((pin, i) => {
      const list = shots.get(pin);
      if (!list) return;
      ramp(pin.from - easeIn[i], pin.from, by(pin, false)[b], 0, 1);
      pieces.push({ p: pin.from, q: pin.to, keys: thinned(list, b) });
      ramp(pin.to, pin.to + easeOut[i], by(pin, true)[b], 1, 0);
    });
    rows.set(rowId(at), { at, keys: assemble(keys, pieces, d, a.loop) });
  });
}

/** 元の行を 3 周ぶん（1 周前〜2 周目）並べた物。継ぎ目をまたぐ所を続けて読むため。 */
function threeTimes(keys: readonly Key[], a: RigAnimation): readonly Key[] {
  const d = a.duration;
  if (!a.loop || keys.length < 2) return keys;
  const one = sliceKeys(keys, 0, d);
  return [-d, 0, d].map((by) => shiftKeys(one, by)).reduce((x, y) => joinKeys(x, y));
}

/** 固定する間の標本の時刻: 両端・脚とその親の骨のキー（値が跳ぶ所は、跳ぶ直前も）・1/24 秒の格子。 */
function timesOf({ a, own }: Ctx, leg: Leg, pin: Pin): number[] {
  const line = new Set<string>(), hard = [pin.from, pin.to];
  for (let b: string | null = leg[2]; b; b = boneDef(b)?.parent ?? null) line.add(b);
  for (const { at, keys } of own.values()) if (at.kind === 'bone' && line.has(at.bone)) {
    const all = [...keys.map((k) => k.t), ...jumpsOf(keys as readonly Key[], 0, a.duration).map((x) => x - JUMP)];
    for (const x of all) for (const y of a.loop ? [x, x + a.duration] : [x]) if (y > pin.from + EPS_T && y < pin.to - EPS_T) hard.push(y);
  }
  hard.sort((x, y) => x - y);
  const out = hard.filter((x, i) => i === 0 || x - hard[i - 1] > 2 * EPS_T);
  for (let i = Math.ceil(pin.from / KEY_SNAP); i * KEY_SNAP < pin.to; i++) { const x = i * KEY_SNAP; if (!hard.some((h) => Math.abs(h - x) < 2 * JUMP)) out.push(x); }
  return out.sort((x, y) => x - y);
}

/**
 * 時刻 x に、足の関節を置く所。ふつうは間の始めの位置のまま。足の裏を地面に付けておく足は、横だけ始めの位置で、高さは「地面 − 足首から足の裏まで」
 * （脚に倍率のある動きでは、靴の絵の高さが変わる。足首の高さを止めると、裏が地面にめり込んで体ごと持ち上がる）。
 */
function spotOf({ c, t, seen }: Ctx, leg: Leg, pin: Pin, x: number): Vec2 {
  if (pin.sole === null) return pin.p;
  const pose = seen(x), at = placeOf(c, t, pose, leg[2]), flat = pin.turn === null ? pose : rotateBone(pose, leg[2], normDeg(pin.turn - at.turn), null);
  return { x: pin.p.x, y: at.p.y + pin.sole - (soleOf(c, t, flat, leg) ?? pin.sole) };
}

/** 固定する間を標本の時刻で解き、標本の間で足が外れる所だけ、割って解き足す。 */
function shotsOf(k: Ctx, leg: Leg, pin: Pin, view: At<FramePose>): readonly Shot[] {
  const { c, t, a, seen } = k, limits = limitsFor(t), times = timesOf(k, leg, pin);
  const missOf = (x: number, r: Rots, p: Vec2): number => dist(placeOf(c, t, withRots(view(x), leg, r), leg[2]).p, p);
  const run = (side: 1 | -1): Shot[] => {
    const out: Shot[] = [];
    const shoot = (x: number, last: Shot | undefined): Shot => {
      const was = rotsOf(seen(x), leg), pose = withRots(view(x), leg, was), p = spotOf(k, leg, pin, x);
      const r = solveLeg(c, t, pose, leg, { p, turn: pin.turn ?? placeOf(c, t, pose, leg[2]).turn, side, near: last?.r[1] ?? was[1] }, limits);
      return { t: x, r, p, miss: missOf(x, r, p) };
    };
    const fill = (p: Shot, q: Shot, depth: number): void => {
      if (depth === 0 || q.t - p.t < 2 * JUMP) return;
      const x = (p.t + q.t) / 2, half: Rots = [(p.r[0] + q.r[0]) / 2, (p.r[1] + q.r[1]) / 2, (p.r[2] + q.r[2]) / 2];
      const now = missOf(x, half, spotOf(k, leg, pin, x));
      if (now <= GOAL) return;
      const m = shoot(x, p);
      if (m.miss > now - 0.01) return; // 届かない所は、割っても良くならない
      fill(p, m, depth - 1); out.push(m); fill(m, q, depth - 1);
    };
    for (const x of times) {
      const last = out[out.length - 1], s = shoot(x, last);
      if (last) fill(last, s, 5);
      out.push(s);
    }
    // 1 周まるごと止める時は、終わりは始めと同じ角度（繰り返す動きの継ぎ目）
    if (a.loop && pin.to - pin.from > a.duration - 2 * EPS_T) out[out.length - 1] = { ...out[out.length - 1], r: out[0].r };
    return out;
  };
  const worst = (l: readonly Shot[]): number => l.reduce((m, s) => Math.max(m, s.miss), 0);
  // 可動域のせいで、今の側へは曲げ切れない時だけ、反対の側も試す
  const first = run(pin.side);
  if (worst(first) <= 0.5) return first;
  const other = run(pin.side < 0 ? 1 : -1);
  return worst(other) < worst(first) - 0.5 ? other : first;
}

/** 標本 → キー。3 本の誤差が重なっても足が 0.75 画素の中に残るように、角度の許しは小さくする。 */
const thinned = (list: readonly Shot[], b: number): Key[] => {
  const keys = reduceKeys(list.map((s) => ({ t: s.t, v: s.r[b] })), 0.02);
  return keys.length > 1 ? keys : [keys[0], { t: list[list.length - 1].t, v: keys[0].v }];
};

/** 元のキーの中の、直した所（pieces。重ならない）だけを差し替える。長さの外へ出た分は、輪の反対側へ回す。 */
function assemble(keys: readonly Key[], pieces: readonly Piece[], d: number, loop: boolean): readonly Key[] {
  const parts: Piece[] = [];
  for (const { p, q, keys: k } of pieces) for (const by of [-d, 0, d]) {
    const from = Math.max(0, p + by), to = Math.min(d, q + by);
    if (to - from > 2 * EPS_T) parts.push({ p: from, q: to, keys: shiftKeys(sliceKeys(k, from - by, to - by), by, d) });
  }
  parts.sort((x, y) => x.p - y.p);
  let out: Key[] = [], at = 0;
  for (const part of parts) {
    if (part.p - at > EPS_T) out = joinKeys(out, sliceKeys(keys, at, part.p));
    out = joinKeys(out, part.keys);
    at = part.q;
  }
  if (d - at > EPS_T) out = joinKeys(out, sliceKeys(keys, at, d));
  // 継ぎ目の両側に別々の間がある時は、長さの時刻（= 次の周の頭）で、次の間の角度へ跳ぶ
  if (loop && Math.abs(out[0].v - out[out.length - 1].v) > 1e-6) out = joinKeys(out, [{ t: d, v: out[0].v }]);
  return capKeys(dropHolds(out, keys), d);
}
