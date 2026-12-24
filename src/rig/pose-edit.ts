// ポーズ操作の純粋なエンジン（IK・FK・可動域・ピン・左右の写し）。型の正本は pose-types.ts・決まりは docs/assetmaker/studio-contract.md。
// DOM を触らない・引数を書き換えない。変えるのは rot と root の tx/ty だけ（sx/sy・slots は触らない）。
//
// 回す計算: 骨 b の rot を δ 足すと、b の子の関節は「b の関節」を中心に、親の世界の線形部分 Lp を通した回転 Lp·R(δ)·Lp⁻¹ で動く。
// Lp が等方でない（親に sx ≠ sy がある）と世界の角度の差 ≠ δ になるので、角度は必ず「親の局所の座標」（Lp⁻¹ で戻した座標）で測る。
// IK = 余弦定理の解析解（2 つの曲がり）→ CCD（先 → 付け根の順に、局所の座標で先を target へ向ける）で 0.02px まで詰める。
// 縦横で違う倍率の掛かった腕・脚だけは、骨の画面の長さが回すたびに変わって余弦定理が合わないので、長さの式（leg-solve.ts の limbOf）を直接解く。
import { applyMat, dist, invert, mul, normDeg, rotate, scale, translate } from './math.ts';
import { boneDef, boneOrder, unitOf } from './family.ts';
import { bendsIn, limbOf, nearestIn, sameSlope } from './leg-solve.ts';
import { limitsFor } from './limits.ts';
import { localMotions, solveBones } from './skeleton.ts';
import { FACE_CONTROLS, HUMANOID_BONES, REST_BONE } from './types.ts';
import type {
  ChangedBonesFn, ClampPoseFn, DragJointFn, GrabKind, GrabKindFn, JointLimits, JointWorldFn, MirrorPoseFn, PoseEditOptions, RotateBoneFn,
} from './pose-types.ts';
import type { LocalMotion } from './skeleton.ts';
import type { BoneDef, BonePose, FramePose, Mat, RigCharacter, RigTemplate, Vec2 } from './types.ts';

const RAD = Math.PI / 180;

// ---- 掴める物 ---------------------------------------------------------------------------------

export const grabKind: GrabKindFn = (bone): GrabKind => {
  if (/^(hand|foot)[LR]$/.test(bone)) return 'ik';
  if (/^(armLower|legLower)[LR]$/.test(bone) || bone === 'chest' || bone === 'neck' || bone === 'head') return 'fk-parent';
  if (bone === 'root' || bone === 'hip') return 'move-body';
  return 'none';
};

// ---- 関節の位置 -------------------------------------------------------------------------------

function restJoint(c: RigCharacter, t: RigTemplate, id: string): Vec2 {
  return c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
}

export const jointWorld: JointWorldFn = (c, t, pose, match) => {
  const bones = solveBones(c, t, pose, match === undefined ? undefined : { match });
  const out: Record<string, Vec2> = {};
  for (const b of boneOrder()) out[b.id] = applyMat(bones[b.id], restJoint(c, t, b.id));
  return out;
};

// ---- 可動域・基本の操作 -----------------------------------------------------------------------

/** rot を、ref から ±180 度以内の表し方（±360）に直す。 */
function nearRot(rot: number, ref: number): number { const k = Math.round((rot - ref) / 360); return Number.isFinite(k) ? rot - 360 * k : rot; }

/**
 * cur に delta を足した rot。足す角度は delta・delta±360（±720 まで）のうち、結果が可動域に入る物で |delta| が一番小さい物。
 * どれも入らなければ、可動域に一番近い物を選んでから止める（inRange = false）。可動域が無ければそのまま足し、prev に近い表し方にする
 * （引いている間に 180 度を越えても、-175 のように折り返さない。折り返した値をキーに打つと、再生で反対回りに 345 度回る）。
 */
function addRot(limits: JointLimits | null, bone: string, cur: number, delta: number, prevRot?: number): { rot: number; inRange: boolean } {
  const l = limits?.[bone];
  if (!l) return { rot: prevRot !== undefined && Number.isFinite(prevRot) ? nearRot(cur + delta, prevRot) : cur + delta, inRange: true };
  const [lo, hi] = l;
  let best = Number.NaN, bestC = Number.POSITIVE_INFINITY, inside = false, bestDist = Number.POSITIVE_INFINITY;
  for (let k = -2; k <= 2; k++) {
    const c = delta + 360 * k;
    const r = cur + c;
    const dist = r < lo ? lo - r : r > hi ? r - hi : 0;
    const ok = dist <= 1e-9;
    if (ok) {
      if (!inside || Math.abs(c) < bestC) { inside = true; best = r; bestC = Math.abs(c); }
    } else if (!inside && (dist < bestDist - 1e-9 || (Math.abs(dist - bestDist) <= 1e-9 && Math.abs(c) < bestC))) {
      bestDist = dist; best = r; bestC = Math.abs(c);
    }
  }
  if (!inside && prevRot !== undefined && Number.isFinite(prevRot)) {
    // 動かせない範囲を指した: 指した角度を prev の rot から ±180 以内の表し方に直してから可動域で切る
    // （prev から短い方に回って先に当たる端で止まる。反対の端へ飛ばない）
    return { rot: Math.min(hi, Math.max(lo, nearRot(cur + delta, prevRot))), inRange: false };
  }
  return { rot: Math.min(hi, Math.max(lo, best)), inRange: inside };
}

function boneOf(pose: FramePose, id: string): BonePose { return pose.bones[id] ?? REST_BONE; }

function withBone(pose: FramePose, id: string, patch: Partial<BonePose>): FramePose {
  return { ...pose, bones: { ...pose.bones, [id]: { ...boneOf(pose, id), ...patch } } };
}

export const rotateBone: RotateBoneFn = (pose, bone, deltaDeg, limits) => {
  if (!Number.isFinite(deltaDeg)) return pose;
  const cur = boneOf(pose, bone).rot;
  const l = limits?.[bone];
  if (!l) return withBone(pose, bone, { rot: cur + deltaDeg });
  // r0 = 今の rot を可動域に一番近い表し方（±360）に直した物。足すのは続いた数（折り返さない）
  let r0 = cur, best = Number.POSITIVE_INFINITY;
  for (let k = -2; k <= 2; k++) {
    const r = cur + 360 * k;
    const d = r < l[0] ? l[0] - r : r > l[1] ? r - l[1] : 0;
    if (d < best - 1e-9 || (Math.abs(d - best) <= 1e-9 && Math.abs(k) < Math.abs((r0 - cur) / 360))) { best = d; r0 = r; }
  }
  return withBone(pose, bone, { rot: Math.min(l[1], Math.max(l[0], r0 + deltaDeg)) });
};

export const clampPose: ClampPoseFn = (pose, limits) => {
  const bones: Record<string, BonePose> = { ...pose.bones };
  for (const [id, [lo, hi]] of Object.entries(limits)) {
    const cur = bones[id];
    const rot = cur ? cur.rot : 0;
    const next = Math.min(hi, Math.max(lo, rot));
    if (next !== rot || (cur === undefined && next !== 0)) bones[id] = { ...(cur ?? REST_BONE), rot: next };
  }
  return { ...pose, bones };
};

// ---- 左右の写し -------------------------------------------------------------------------------

const BONE_IDS = new Set([...HUMANOID_BONES, ...FACE_CONTROLS].map((b) => b.id));
function swapSide(id: string): string {
  const m = /^(.*)([LR])$/.exec(id);
  if (!m) return id;
  const other = m[1] + (m[2] === 'L' ? 'R' : 'L');
  return BONE_IDS.has(id) && BONE_IDS.has(other) ? other : id;
}

export const mirrorPose: MirrorPoseFn = (pose, view) => {
  if (view === 'side') return pose;
  const bones: Record<string, BonePose> = {};
  for (const [id, b] of Object.entries(pose.bones)) {
    // 斜めの脚は、手前と奥を入れ替えるだけ（どちらの脚も前は画面の右で、ひざの曲がる向きが同じ）
    if (view === 'quarter' && /^(leg|foot)/.test(id)) { bones[swapSide(id)] = { ...b }; continue; }
    bones[swapSide(id)] = { ...b, rot: b.rot === 0 ? 0 : -b.rot, tx: b.tx === 0 ? 0 : -b.tx };
  }
  return { ...pose, bones };
};

export const changedBones: ChangedBonesFn = (a, b) => {
  const out: string[] = [];
  const ids = new Set([...Object.keys(a.bones), ...Object.keys(b.bones)]);
  for (const id of ids) {
    const p = boneOf(a, id);
    const q = boneOf(b, id);
    if (Math.abs(p.rot - q.rot) > 1e-6 || Math.abs(p.tx - q.tx) > 1e-6 || Math.abs(p.ty - q.ty) > 1e-6) out.push(id);
  }
  return out;
};

// ---- ドラッグ ---------------------------------------------------------------------------------

/** still = 何も動かしていない時の、骨ごとの動き（rot = 寄せの角度だけ）・u = 腰 → 首の長さ。引いている間は変わらないので、1 回だけ求める。 */
interface Ctx { c: RigCharacter; t: RigTemplate; match: number | undefined; limits: JointLimits | null; prev?: FramePose; still: Record<string, LocalMotion>; u: number }
const prevRotOf = (ctx: Ctx, bone: string): number | undefined => (ctx.prev ? boneOf(ctx.prev, bone).rot : undefined);
interface Solved { D: Record<string, Mat>; J: Record<string, Vec2> }

function evaluate(ctx: Ctx, pose: FramePose): Solved {
  const D = solveBones(ctx.c, ctx.t, pose, ctx.match === undefined ? undefined : { match: ctx.match });
  const J: Record<string, Vec2> = {};
  for (const b of boneOrder()) J[b.id] = applyMat(D[b.id], restJoint(ctx.c, ctx.t, b.id));
  return { D, J };
}

/** 足もとから tip までの骨（親が先）。 */
function lineTo(tip: string): readonly BoneDef[] {
  const out: BoneDef[] = [];
  for (let b = boneDef(tip); b; b = b.parent ? boneDef(b.parent) : null) out.unshift(b);
  return out;
}
const LINES: Readonly<Record<string, readonly BoneDef[]>> = Object.fromEntries(['handL', 'handR', 'footL', 'footR'].map((tip) => [tip, lineTo(tip)]));

/**
 * evaluate の、tip（手・足）とその先祖だけの版。逆算は 1 回の引きで何百回もここを呼ぶので、関わらない骨（髪・反対の手足など）は解かない。
 * 式も計算の順も solveBones と同じにして、値を 1 ビットも変えない（ずれると、手先が目標から外れて tests/rig-pose.test.ts の「届く所へ引く」と「寄せ」が落ちる）。
 */
function evaluateLine(ctx: Ctx, pose: FramePose, tip: string): Solved {
  const W: Record<string, Mat> = {}; const D: Record<string, Mat> = {}; const J: Record<string, Vec2> = {};
  for (const b of LINES[tip]) {
    const j = restJoint(ctx.c, ctx.t, b.id);
    const pj = b.parent ? restJoint(ctx.c, ctx.t, b.parent) : null;
    const p = pose.bones[b.id];
    const local = pj ? translate(j.x - pj.x, j.y - pj.y) : translate(j.x, j.y);
    let w = mul(local, mul(translate((p?.tx ?? 0) * ctx.u, (p?.ty ?? 0) * ctx.u), mul(rotate((p?.rot ?? 0) + ctx.still[b.id].rot), scale(p?.sx ?? 1, p?.sy ?? 1))));
    if (b.parent) w = mul(W[b.parent], w);
    W[b.id] = w;
    D[b.id] = mul(w, translate(-j.x, -j.y));
    J[b.id] = applyMat(D[b.id], j);
  }
  return { D, J };
}

function parentOf(bone: string): string | null { return boneDef(bone)?.parent ?? null; }

/** pivot を中心に from → to へ向けるのに足す rot（度）。角度は親の世界の線形部分を戻した局所の座標で測る。 */
function localDelta(D: Record<string, Mat>, parent: string | null, pivot: Vec2, from: Vec2, to: Vec2): number {
  const m = parent ? D[parent] : null;
  const inv = m ? invert([m[0], m[1], m[2], m[3], 0, 0]) : null;
  const a = { x: from.x - pivot.x, y: from.y - pivot.y };
  const b = { x: to.x - pivot.x, y: to.y - pivot.y };
  const la = inv ? applyMat(inv, a) : a;
  const lb = inv ? applyMat(inv, b) : b;
  if (Math.hypot(la.x, la.y) < 1e-9 || Math.hypot(lb.x, lb.y) < 1e-9) return 0;
  const d = normDeg((Math.atan2(lb.y, lb.x) - Math.atan2(la.y, la.x)) / RAD);
  return Number.isFinite(d) ? d : 0;
}

function turn(ctx: Ctx, pose: FramePose, bone: string, delta: number): FramePose {
  return withBone(pose, bone, { rot: addRot(ctx.limits, bone, boneOf(pose, bone).rot, delta, prevRotOf(ctx, bone)).rot });
}

/** CCD: 先 → 付け根の順に、先を target へ向ける。 */
function refine(ctx: Ctx, start: FramePose, chain: readonly string[], tip: string, target: Vec2): FramePose {
  let pose = start;
  for (let it = 0; it < 80; it++) {
    let moved = 0;
    for (const bone of chain) {
      const { D, J } = evaluateLine(ctx, pose, tip);
      if (dist(J[tip], target) < 0.01) return pose;
      const d = localDelta(D, parentOf(bone), J[bone], J[tip], target);
      if (Math.abs(d) < 1e-10) continue;
      const next = turn(ctx, pose, bone, d);
      moved += Math.abs(boneOf(next, bone).rot - boneOf(pose, bone).rot);
      pose = next;
    }
    if (moved < 1e-9) break;
  }
  return pose;
}

interface Cand { pose: FramePose; valid: boolean; dRot: number; err: number }

/** 曲がりがこの角度（度）より小さい腕・脚は「ほぼ真っすぐ」と見る。 */
const NEAR_STRAIGHT = 10;
/** 可動域の両側の広さの差がこの角度（度）までなら、どちらへ曲がるのが自然かを決めない。 */
const EVEN_LIMITS = 10;
/** 直前の形の曲がりがこの角度（度）より小さければ「伸び切った」と見る（手を届かない所まで引いた形。どちらへ曲がっていたかは残っていない）。 */
const STRETCHED = 1;
/** 胸・首を引いた時、触っていない（ピンの）ひざ・ひじを今の側のまま曲げておくのは、引き始めの曲がり + この角度（度）まで。 */
const KEEP_BEND = 4;

/** 上の骨をまっすぐ伸ばした向き → 下の骨の向き（度・時計回りが +）。rot と同じ「上の骨の局所の座標」で測る。 */
function bendOf({ D, J }: Solved, upper: string, lower: string, tip: string): number {
  const A = J[upper]; const B = J[lower];
  return localDelta(D, upper, B, { x: 2 * B.x - A.x, y: 2 * B.y - A.y }, J[tip]);
}

/**
 * 引き始めに、先に選ぶ曲がりの側（+1・-1。0 = 決めない＝今の rot に近い方）。ほぼ真っすぐな腕・脚が今どちらへわずかに曲がっているかは、
 * 絵の描き方で決まるだけなので当てにせず（従うと不自然な側へ曲がり始め、引いている途中で反対の曲がりへ入れ替わる）、
 * 可動域の広い側＝ひじ・ひざの自然な側を先に選ぶ。
 */
function easySide(ctx: Ctx, now: Solved, upper: string, lower: string, tip: string): number {
  const given = ctx.limits?.[lower]; const own = limitsFor(ctx.t)[lower];
  // 広げた可動域（widenLimits）なら、広げる前の物で見る。逆へ曲がったひざは逆の側の方が広くなっているので、そのまま比べると不自然な側へ曲がる
  const l = given && own && given[0] <= own[0] && given[1] >= own[1] ? own : given;
  const lean = l ? Math.abs(l[1]) - Math.abs(l[0]) : 0;
  if (Math.abs(lean) <= EVEN_LIMITS) return 0;
  return Math.abs(bendOf(now, upper, lower, tip)) < NEAR_STRAIGHT ? Math.sign(lean) : 0;
}

/** 縦横で違う倍率を持つ行列（円が楕円になる）。 */
function uneven(m: Mat): boolean {
  const a = m[0] * m[0] + m[1] * m[1]; const b = m[2] * m[2] + m[3] * m[3];
  return Math.hypot(a - b, 2 * (m[0] * m[2] + m[1] * m[3])) > 1e-9 * (a + b);
}
/** 潰れていて、元へ戻せない行列（math.ts の invert と同じ境目）。 */
const flat = (m: Mat): boolean => Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-12;

/** easy = ほぼ真っすぐなら自然な側へ曲げ始める（easySide）。false は、今の側のまま曲げ始めて、引き始めより深く曲げる時（KEEP_BEND）と伸び切った後に、自然な側へ移す。 */
function solveIK(ctx: Ctx, pose: FramePose, tip: string, target: Vec2, easy = true): FramePose {
  const lower = parentOf(tip);
  const upper = lower ? parentOf(lower) : null;
  if (!lower || !upper) return pose;
  const chain = [lower, upper];
  const now = evaluateLine(ctx, pose, tip);
  const { D, J } = now;
  const A = J[upper]; const B = J[lower]; const C = J[tip];
  const L1 = dist(A, B); const L2 = dist(B, C);
  const cur = boneOf(pose, lower).rot;
  const P = D[parentOf(upper)!]; const U = D[upper];
  /** 付け根の親か上の骨に、縦横で違う倍率（しゃがむ・構え などの sy）が掛かっている時の、長さの式。掛かっていなければ null。 */
  const limb = L1 > 1e-6 && L2 > 1e-6 && (uneven(P) || uneven(U)) && !flat(P) && !flat(U) ? limbOf(ctx.c, ctx.t, D, [upper, lower, tip], cur, target) : null;
  /** 直前の結果から続けた形。 */
  const cont = ctx.prev ? withBone(withBone(pose, upper, { rot: boneOf(ctx.prev, upper).rot }), lower, { rot: boneOf(ctx.prev, lower).rot }) : null;
  const held = cont ? bendOf(evaluateLine(ctx, cont, tip), upper, lower, tip) : 0;
  const last = cont ? boneOf(cont, lower).rot : cur;
  /** 直前の形が、いちばん伸びた所にある（どちらへ曲げても縮む）。倍率が掛かっていると、真っすぐな所とは限らない。 */
  const atTop = !!cont && !!limb && limb.gap(last) > Math.max(limb.gap(last - STRETCHED), limb.gap(last + STRETCHED));
  const stretched = !!cont && (Math.abs(held) < STRETCHED || atTop);
  let side = (easy && !cont) || stretched ? easySide(ctx, now, upper, lower, tip) : 0;
  // 手を届かない所まで引いて伸び切ると、どちらへ曲がっていたかが prev に残らない。そこから戻す時は、引き始めと同じ側（掴んだ時の姿勢の側）へ曲げる
  if (stretched) side ||= Math.sign(bendOf(now, upper, lower, tip));
  // 曲がりが残っている間は、その側のまま。rot の近さだけで選ぶと、浅い曲がりから速く引いた時（1 回の動きが大きい時）に、反対側の解の方が近くなって入れ替わる
  else if (cont) side = Math.sign(held);
  const free = !ctx.limits?.[lower];
  const cands: Cand[] = [];
  const finish = (solved: FramePose, inRange: boolean): void => {
    let p = solved;
    // 可動域が無い骨は何周でも回るので、同じ形の解を続きとして比べられるように、直前の rot に近い表し方へ直す
    if (cont) for (const b of chain) if (!ctx.limits?.[b]) p = withBone(p, b, { rot: nearRot(boneOf(p, b).rot, boneOf(cont, b).rot) });
    const s = evaluateLine(ctx, p, tip);
    const from = atTop ? null : cont; // いちばん伸びた所から戻す時は、続きでなく、掴んだ時の形に近い方を採る（同じ側に、同じ長さの曲がりが 2 つある）
    const turned = from ? boneOf(p, lower).rot - boneOf(from, lower).rot : 0;
    // 伸び切った解（曲がり 0）は、どちらの側でもない。曲げを深める向きに回って、折りたたんだ所（180 度）を越えた解も、入れ替わりではない（可動域が無い時に、手が肩を通り抜ける動き）
    // 倍率が掛かっていて、いちばん伸びる所が真っすぐな所からずれていると、続けて引くだけで真っすぐを通り抜ける。可動域が無ければ、長さの山も谷も越えずに続く解は（1 度手前から見る）、これも入れ替わりではない
    // （可動域がある時は、逆の側はすぐ端で行き止まりになって、もっと大きく跳ぶので、今の側のまま）
    const wrongSide = bendOf(s, upper, lower, tip) * side < (stretched ? -STRETCHED : -0.01) && turned * side <= 0
      && !(free && from && limb && sameSlope(limb.gap, last - Math.sign(turned) * STRETCHED, boneOf(p, lower).rot));
    // いちばん伸びた所からの近さ: 可動域が無ければ回り込めるので、回り込んだ近さ。可動域があれば、その中を回る近さ（回り込みで比べると、端で行き止まりになる方へ戻って、後で跳ぶ）
    const far = from ? Math.abs(turned) + Math.abs(boneOf(p, upper).rot - boneOf(from, upper).rot) : Math.abs(atTop && free ? normDeg(boneOf(p, lower).rot - cur) : boneOf(p, lower).rot - cur);
    cands.push({ pose: p, valid: inRange, dRot: far + (wrongSide ? 360 : 0), err: dist(s.J[tip], target) });
  };
  if (limb) {
    // 下の余弦定理だと最初の形からずれていて、CCD も伸び切りの近くと可動域の端で止まるので、長さの式を直接解く。どの解を採るかの決まり（曲がりの側・可動域・rot の近さ）は、倍率の無い時と同じ
    const cu = boneOf(pose, upper).rot;
    /** 下の骨を b 度へ、上の骨を target の方へ回す（どちらも可動域で止める）。off = 残る外れ（px）。 */
    const put = (b: number): { up: number; low: number; inRange: boolean; off: number } => {
      const low = addRot(ctx.limits, lower, cur, normDeg(b - cur), prevRotOf(ctx, lower));
      const up = addRot(ctx.limits, upper, cu, limb.turn(low.rot), prevRotOf(ctx, upper));
      const m = limb.miss(low.rot, up.rot - cu);
      return { up: up.rot, low: low.rot, inRange: low.inRange && up.inRange, off: Math.hypot(P[0] * m.x + P[2] * m.y, P[1] * m.x + P[3] * m.y) };
    };
    const halves = [limb.straight, limb.straight - 180]; // 曲げる側ごとの、下の骨の角度の始まり（180 度ぶん）
    const bends = halves.map((lo) => bendsIn(limb.gap, lo, lo + 180));
    const need = Math.min(...bends.flat().map((b) => Math.abs(b - limb.straight)));
    if (!easy && need > Math.abs(bendOf(now, upper, lower, tip)) + KEEP_BEND) side = easySide(ctx, now, upper, lower, tip) || side;
    halves.forEach((lo, i) => {
      // 可動域の中で届く曲がり（2 つある事がある）は全部。無ければ、いちばん近づく所
      const fits = bends[i].map(put).filter((p) => p.inRange);
      for (const p of fits.length ? fits : [put(nearestIn((b) => put(b).off, lo, lo + 180))]) {
        finish(withBone(withBone(pose, lower, { rot: p.low }), upper, { rot: p.up }), p.inRange || !!cont);
      }
    });
  } else if (L1 > 1e-6 && L2 > 1e-6) {
    const vx = target.x - A.x; const vy = target.y - A.y;
    const dT = Math.hypot(vx, vy);
    let ux = 1; let uy = 0;
    if (dT > 1e-9) { ux = vx / dT; uy = vy / dT; } else {
      const cd = dist(A, C);
      if (cd > 1e-9) { ux = (C.x - A.x) / cd; uy = (C.y - A.y) / cd; }
    }
    const d = Math.min(L1 + L2, Math.max(Math.abs(L1 - L2), dT));
    const need = Math.acos(Math.min(1, Math.max(-1, (d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2)))) / RAD; // target に届く曲がり（度）
    // 今の側のまま深く曲げていくと、逆へ反って、可動域の端でいっぺんに跳ぶ（斜めの SD の胸を引くと、ひざが逆へ 16 度反ってから 37 度跳んだ）
    if (!easy && need > Math.abs(bendOf(now, upper, lower, tip)) + KEEP_BEND) side = easySide(ctx, now, upper, lower, tip) || side;
    const cosA = Math.min(1, Math.max(-1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * Math.max(d, 1e-9))));
    const alpha = Math.acos(cosA);
    const reach = { x: A.x + ux * d, y: A.y + uy * d };
    for (const s of [1, -1]) {
      const ca = Math.cos(s * alpha); const sa = Math.sin(s * alpha);
      const Bs = { x: A.x + (ux * ca - uy * sa) * L1, y: A.y + (ux * sa + uy * ca) * L1 };
      let p = turn(ctx, pose, upper, localDelta(D, parentOf(upper), A, B, Bs));
      const s2 = evaluateLine(ctx, p, tip);
      const next = addRot(ctx.limits, lower, boneOf(p, lower).rot, localDelta(s2.D, upper, s2.J[lower], s2.J[tip], reach), prevRotOf(ctx, lower));
      p = withBone(p, lower, { rot: next.rot });
      finish(refine(ctx, p, chain, tip, target), next.inRange);
    }
  } else {
    finish(refine(ctx, pose, chain, tip, target), true);
  }
  // 直前の結果から続けた解（CCD）。届かない向きで 2 つの曲がりが両方外れる時も、続いた形に留まる
  if (cont && !limb) finish(refine(ctx, cont, chain, tip, target), true);
  // 先の外れ（err）が一番小さい解（端で止まって大きく外れる解より、少し外れる解）。差が 0.5px 以内なら、可動域に入る曲がりが先・
  // 両方入れば今（prev があれば prev）の rot に近い方（side と反対へ曲がる物は後回し）・どちらも入らなければ err の小さい方。
  cands.sort((a, b) => {
    if (Math.abs(a.err - b.err) > 0.5) return a.err - b.err;
    if (a.valid !== b.valid) return a.valid ? -1 : 1;
    if (a.valid) return Math.abs(a.dRot - b.dRot) > 1e-6 ? a.dRot - b.dRot : a.err - b.err;
    return Math.abs(a.err - b.err) > 1e-6 ? a.err - b.err : a.dRot - b.dRot;
  });
  return cands[0].pose;
}

/** 先（手・足）の骨の世界の向き = 行列の x 軸の向き。 */
function worldAxis(D: Record<string, Mat>, tip: string): Vec2 { return { x: D[tip][0], y: D[tip][1] }; }

/** 先の骨の rot を、世界の向きが axis0（掴んだ時の向き）と同じになる値にする（親の線形部分で戻して測る・可動域で止める）。 */
function holdOrientation(ctx: Ctx, pose: FramePose, tip: string, axis0: Vec2): FramePose {
  let p = pose;
  for (let i = 0; i < 4; i++) {
    const { D } = evaluateLine(ctx, p, tip);
    const d = localDelta(D, parentOf(tip), { x: 0, y: 0 }, worldAxis(D, tip), axis0);
    if (Math.abs(d) < 1e-9) break;
    p = turn(ctx, p, tip, d);
  }
  return p;
}

/**
 * ピンの鎖（先・下の骨・上の骨）に、掴んだ骨か今回 rot を変えた骨が入っているピンは飛ばす（足・手が付いてくる）。
 * easy = 体ごと動かした時（腰を下げる = ひざを曲げる）。胸や頭を引いた時は false で、少し引いただけでは、触っていないひざが反対側へ跳ばないようにする。
 */
function applyPins(ctx: Ctx, pose: FramePose, opt: PoseEditOptions, touched: readonly string[], orig: Record<string, Vec2>, origD: Record<string, Mat>, easy: boolean): FramePose {
  let p = pose;
  for (const pin of opt.pins) {
    if (grabKind(pin) !== 'ik') continue;
    const lowerB = parentOf(pin);
    const chain = [pin, lowerB, lowerB ? parentOf(lowerB) : null];
    if (touched.some((b) => chain.includes(b))) continue;
    const tgt = opt.pinTargets?.[pin] ?? orig[pin];
    if (!tgt || !Number.isFinite(tgt.x) || !Number.isFinite(tgt.y)) continue;
    if (dist(evaluateLine(ctx, p, pin).J[pin], tgt) < 1e-4) continue;
    p = holdOrientation(ctx, solveIK(ctx, p, pin, tgt, easy), pin, worldAxis(origD, pin));
  }
  return p;
}

/** 可動域の無い骨を、1 回の引きで続けて回せるのは、±この角度（度）まで（4 周）。 */
const TURN_MAX = 1440;
/** TURN_MAX を越えた骨の rot は、1 周ぶん戻した表し方にする（見た目は同じ）。引く前から近くまで回してある骨は、前のキーから離れないように、引く前の角度 +180 度までそのまま。 */
function capTurns(before: FramePose, after: FramePose): FramePose {
  let p = after;
  for (const b of changedBones(before, after)) {
    const r = boneOf(after, b).rot; const max = Math.max(TURN_MAX, Math.abs(boneOf(before, b).rot) + 180);
    if (Math.abs(r) > max) p = withBone(p, b, { rot: r - Math.sign(r) * 360 * Math.ceil((Math.abs(r) - max) / 360) });
  }
  return p;
}

function allFinite(pose: FramePose): boolean {
  return Object.values(pose.bones).every((b) => Number.isFinite(b.rot) && Number.isFinite(b.tx) && Number.isFinite(b.ty));
}

export const dragJoint: DragJointFn = (c, t, pose, bone, target, opt) => {
  const kind = grabKind(bone);
  if (kind === 'none' || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return pose;
  const ctx: Ctx = {
    c, t, match: opt.match, limits: opt.limits, ...(opt.prev ? { prev: opt.prev } : {}),
    still: localMotions(c, t, { bones: {}, slots: {} }, opt.match === undefined ? undefined : { match: opt.match }), u: unitOf(c.joints),
  };
  const ev0 = kind === 'ik' ? evaluateLine(ctx, pose, bone) : evaluate(ctx, pose);
  const orig = ev0.J;
  let out = pose;
  if (kind === 'ik') {
    out = solveIK(ctx, pose, bone, target);
    // 足首は足の世界の向きを保つ（足を上げても靴は水平）。手首は前腕に付いてくる。
    if (bone.startsWith('foot')) out = holdOrientation(ctx, out, bone, worldAxis(ev0.D, bone));
  } else if (kind === 'fk-parent') {
    const parent = parentOf(bone);
    if (!parent) return pose;
    const { D, J } = ev0;
    out = turn(ctx, pose, parent, localDelta(D, parentOf(parent), J[parent], J[bone], target));
    out = applyPins(ctx, out, opt, [bone, parent], orig, ev0.D, false);
  } else {
    const cur = orig[bone];
    const root = boneOf(pose, 'root');
    out = withBone(pose, 'root', { tx: root.tx + (target.x - cur.x) / ctx.u, ty: root.ty + (target.y - cur.y) / ctx.u });
    out = applyPins(ctx, out, opt, [bone], orig, ev0.D, true);
  }
  return allFinite(out) ? capTurns(pose, out) : pose;
};
