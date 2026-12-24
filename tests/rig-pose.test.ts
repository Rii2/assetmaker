// Run with: node --experimental-strip-types --no-warnings tests/rig-pose.test.ts
// ポーズ操作のエンジン（limits.ts・pose-edit.ts）の試験。組み込みの素体ぜんぶ × poseMatch 0／0.5／1 × 基準の姿勢とプリセットの途中のコマ。
import { angleOf, applyMat, invert, normDeg } from '../src/rig/math.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { sampleAnimation } from '../src/rig/anim.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { solveBones } from '../src/rig/skeleton.ts';
import { setKeysAt } from '../src/rig/motion-edit.ts';
import { HUMANOID_BONES, REST_BONE } from '../src/rig/types.ts';
import { boneDef } from '../src/rig/family.ts';
import { DEFAULT_LIMITS, QUAD_LIMITS, coverLimits, limitsFor, widenLimits } from '../src/rig/limits.ts';
import { limitHits } from '../src/rig/stage-model.ts';
import { changedBones, clampPose, dragJoint, grabKind, jointWorld, mirrorPose, rotateBone } from '../src/rig/pose-edit.ts';
import type { JointLimits, PoseEditOptions } from '../src/rig/pose-types.ts';
import type { FramePose, Mat, RigAnimation, RigCharacter, RigTemplate, Vec2 } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const anim = (id: string): RigAnimation => {
  const a = PRESET_ANIMATIONS.find((x) => x.id === id);
  if (!a) throw new Error('no ' + id);
  return a;
};
const bp = (p: FramePose, b: string) => p.bones[b] ?? REST_BONE;

const TIPS = ['handL', 'handR', 'footL', 'footR'] as const;
const CHAIN: Record<string, [string, string]> = { handL: ['armUpperL', 'armLowerL'], handR: ['armUpperR', 'armLowerR'], footL: ['legUpperL', 'legLowerL'], footR: ['legUpperR', 'legLowerR'] };
const SAMPLES: Record<string, [string, number][]> = {
  front: [['walk', 0.3], ['attack', 0.2], ['crouch', 0.4], ['cry', 0.5]],
  side: [['side-walk', 0.3], ['side-attack', 0.2], ['side-crouch', 0.4], ['side-down', 0.5]],
  quarter: [['quarter-walk', 0.3], ['think', 0.4]],
  quadruped: [['quad-walk', 0.3], ['quad-sit', 0.4]],
};
const MATCHES = [0, 0.5, 1];

/** 素体の人形。絵を描くのに時間がかかるので、素体ごとに 1 回だけ作って使い回す（エンジンが見るのは関節と寄せだけ・書き換えない事は最後に見る）。 */
const PUPPETS = new Map(BUILTIN_TEMPLATES.map((t) => [t.id, buildMannequin(t, { variants: false })] as const));
const puppet = (t: RigTemplate, poseMatch = 0): RigCharacter => ({ ...PUPPETS.get(t.id)!, poseMatch });
const puppetJoints = () => JSON.stringify([...PUPPETS.values()].map((m) => m.joints));
const jointsAtStart = puppetJoints();

/** 腕・脚の曲がり（度。+ = 画面で時計回り。上の骨をまっすぐ伸ばした向き → 下の骨の向き）。 */
const bendOf = (J: Readonly<Record<string, Vec2>>, tip: string): number => { const [up, lo] = CHAIN[tip]; return normDeg(angleOf(J[lo], J[tip]) - angleOf(J[up], J[lo])); };
/**
 * 曲がりの側 s（+1・-1）のまま、可動域の中で、先を g へいちばん近づけた時の外れ（px）。エンジンを使わない別の計算（寄せ 0・基準の姿勢の親）:
 * 下の骨の rot を 0.02 度ずつ振り、そのたびに、いちばん良い上の骨の rot（g の向き − 先の向き）を可動域で切って、残りの外れを余弦定理で出す。
 */
function missOnSide(c: RigCharacter, t: RigTemplate, tip: string, g: Vec2, s: number): number {
  const [up, lo] = CHAIN[tip]; const J = c.joints; const lim = limitsFor(t); const rad = Math.PI / 180;
  const L1 = dist(J[up], J[lo]); const L2 = dist(J[lo], J[tip]); const d = dist(J[up], g);
  const need = angleOf(J[up], g) - angleOf(J[up], J[lo]); const b0 = bendOf(J, tip);
  let best = Infinity;
  for (let rot = lim[lo][0]; rot <= lim[lo][1]; rot += 0.02) {
    const b = normDeg(b0 + rot); if (Math.sign(b) !== s) continue;
    const x = L1 + L2 * Math.cos(b * rad); const y = L2 * Math.sin(b * rad); // 上の骨を x 軸に置いた時の先
    const want = need - Math.atan2(y, x) / rad;
    const short = Math.min(180, ...[-720, -360, 0, 360, 720].map((k) => Math.abs(want + k - Math.min(lim[up][1], Math.max(lim[up][0], want + k))))); // 上の骨が端で足りない角度
    best = Math.min(best, Math.sqrt(Math.max(0, x * x + y * y + d * d - 2 * Math.hypot(x, y) * d * Math.cos(short * rad))));
  }
  return best;
}

interface Scene { name: string; t: RigTemplate; c: RigCharacter; pose: FramePose; match: number }
const scenes: Scene[] = [];
for (const t of BUILTIN_TEMPLATES) {
  for (const match of MATCHES) {
    const c = puppet(t, match);
    scenes.push({ name: `${t.id}/match${match}/rest`, t, c, pose: { bones: {}, slots: {} }, match });
    for (const [id, time] of SAMPLES[t.family === 'quadruped' ? 'quadruped' : t.view]) scenes.push({ name: `${t.id}/match${match}/${id}@${time}`, t, c, pose: sampleAnimation(anim(id), time), match });
  }
}
const optOf = (t: RigTemplate, o: Partial<PoseEditOptions> = {}): PoseEditOptions => ({ limits: limitsFor(t), pins: [], ...o });
const noLimit = (o: Partial<PoseEditOptions> = {}): PoseEditOptions => ({ limits: null, pins: [], ...o });
const snap = (p: FramePose) => JSON.stringify(p);

// ---- 可動域の表 ----
{
  const v = ['front', 'side', 'quarter'] as const;
  const free = ['hairBack', 'hairSideL', 'hairSideR', 'hairFront', 'skirt', 'tail', 'cape', 'eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'root'];
  check('DEFAULT_LIMITS: 正面・横・斜めの 3 向き・揺れ物・目・眉・口・root は自由', v.every((k) => free.every((b) => DEFAULT_LIMITS[k][b] === undefined)));
  check('DEFAULT_LIMITS: 骨 id が実在・下限 ≤ 0 ≤ 上限', v.every((k) => Object.entries(DEFAULT_LIMITS[k]).every(([b, [lo, hi]]) => boneDef(b) && lo <= 0 && hi >= 0 && lo < hi)));
  check('limitsFor: t.limits が勝つ・無ければ向きの既定', BUILTIN_TEMPLATES.every((t) => limitsFor(t) === (t.family === 'quadruped' ? QUAD_LIMITS : DEFAULT_LIMITS[t.view]))
    && limitsFor({ ...BUILTIN_TEMPLATES[0], limits: { head: [-1, 1] } }).head[1] === 1);
  const sym = Object.entries(DEFAULT_LIMITS.front).filter(([b]) => /L$/.test(b)).every(([b, [lo, hi]]) => {
    const r = DEFAULT_LIMITS.front[b.slice(0, -1) + 'R'];
    return r && r[0] === -hi && r[1] === -lo;
  });
  check('正面の可動域は左右の鏡（L の [a,b] ↔ R の [-b,-a]）', sym);
  const out: string[] = [];
  // 最初からある動き（正面・横）と、四足の動きは全部この中。後から足した大きい動きは widenLimits で受ける
  const LATER = PRESET_ANIMATIONS.filter((a) => a.group && a.family === 'humanoid');
  for (const a of PRESET_ANIMATIONS.filter((x) => !LATER.includes(x))) for (const view of a.views.filter((v) => v !== 'quarter')) {
    const lim = a.family === 'quadruped' ? QUAD_LIMITS : DEFAULT_LIMITS[view];
    for (const tr of a.tracks) {
      if (tr.prop !== 'rot') continue;
      const l = lim[tr.bone];
      if (!l) continue;
      for (const k of tr.keys) if (k.v < l[0] || k.v > l[1]) out.push(`${a.id}(${view}).${tr.bone}=${k.v.toFixed(1)} ∉ [${l}]`);
    }
  }
  const wide = LATER.flatMap((a) => a.views.flatMap((view) => [0.2, 0.5, 0.8].flatMap((k) => { const p = sampleAnimation(a, a.duration * k); return inLimits(p, widenLimits(DEFAULT_LIMITS[view], p)); })));
  check('widenLimits: どの動きの途中の姿勢も入る・入っている姿勢では同じ物を返す', wide.length === 0 && widenLimits(DEFAULT_LIMITS.front, { bones: { head: { ...REST_BONE, rot: 10 } }, slots: {} }) === DEFAULT_LIMITS.front, wide.slice(0, 4).join(' | '));
  check('基本の動き（正面・横・四足）の rot のキーが全部 DEFAULT_LIMITS の中', out.length === 0, [...new Set(out)].slice(0, 6).join(' | '));
}

// ---- grabKind ----
{
  const kinds = Object.fromEntries(HUMANOID_BONES.map((b) => [b.id, grabKind(b.id)]));
  check('grabKind: 手・足 = ik', TIPS.every((b) => kinds[b] === 'ik'));
  check('grabKind: 前腕・すね・胸・首・頭 = fk-parent', ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR', 'chest', 'neck', 'head'].every((b) => kinds[b] === 'fk-parent'));
  check('grabKind: root・hip = move-body', kinds.root === 'move-body' && kinds.hip === 'move-body');
  check('grabKind: 目・眉・口・揺れ物・上腕・太もも = none', ['eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'hairBack', 'hairSideL', 'hairSideR', 'hairFront', 'skirt', 'tail', 'cape', 'armUpperL', 'armUpperR', 'legUpperL', 'legUpperR'].every((b) => kinds[b] === 'none'));
  check('grabKind: 34 本すべてに答える（未知の骨は none）', HUMANOID_BONES.length === 34 && grabKind('nothing') === 'none');
}

// ---- jointWorld ----
{
  const bad: string[] = [];
  for (const s of scenes) {
    const w0 = jointWorld(s.c, s.t, null);
    for (const b of HUMANOID_BONES) { const r = s.c.joints[b.id] ?? s.t.joints[b.id]; if (dist(w0[b.id], r) > 1e-9) bad.push(`${s.name}.${b.id}`); }
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    if (Object.values(w).some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)) || Object.keys(w).length !== 34) bad.push(s.name + ' finite');
  }
  check('jointWorld: pose=null は基準の関節・34 本・有限', bad.length === 0, bad.slice(0, 4).join(' | '));
}

// ---- 長さの不変 ----
function lengthProblems(s: Scene, before: FramePose, after: FramePose): string[] {
  const bad: string[] = [];
  const w0 = jointWorld(s.c, s.t, before, s.match);
  const w1 = jointWorld(s.c, s.t, after, s.match);
  const rotChanged = new Set(changedBones(before, after));
  for (const b of HUMANOID_BONES) {
    if (!b.parent) continue;
    // 親の祖先に sx≠sy があり、その下の骨の rot を変えたときだけ、長さは変わってよい（W = … R S の積が等方でない）。
    const chain: string[] = [];
    for (let p: string | null = b.parent; p; p = boneDef(p)?.parent ?? null) chain.unshift(p);
    let exempt = false;
    chain.forEach((x, i) => {
      if (!rotChanged.has(x)) return;
      for (let k = 0; k < i; k++) { const q = bp(after, chain[k]); if (Math.abs(q.sx - q.sy) > 1e-9) exempt = true; }
    });
    if (exempt) continue;
    const a = dist(w0[b.parent], w0[b.id]);
    const d = dist(w1[b.parent], w1[b.id]);
    if (Math.abs(a - d) > 1e-6 * Math.max(1, a)) bad.push(`${b.id} ${a.toFixed(6)}→${d.toFixed(6)}`);
  }
  return bad;
}
function inLimits(pose: FramePose, lim: JointLimits): string[] {
  return Object.entries(lim).filter(([b, [lo, hi]]) => { const r = bp(pose, b).rot; return r < lo - 1e-6 || r > hi + 1e-6; }).map(([b]) => `${b}=${bp(pose, b).rot.toFixed(2)}`);
}

// ---- IK ----
{
  const reachFail: string[] = []; const farFail: string[] = []; const lenFail: string[] = []; const limFail: string[] = []; const nanFail: string[] = []; const mutFail: string[] = [];
  let reachN = 0; let farN = 0; let worstReach = 0;
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    const lim = limitsFor(s.t);
    for (const tip of TIPS) {
      const [up, lo] = CHAIN[tip];
      const A = w[up]; const B = w[lo]; const C = w[tip];
      const L1 = dist(A, B); const L2 = dist(B, C);
      const before = snap(s.pose);
      // 届く所（可動域なし）
      for (const ang of [0, 60, 120, 180, 240, 300]) {
        const r = 0.75 * (L1 + L2);
        const target = { x: A.x + r * Math.cos((ang * Math.PI) / 180), y: A.y + r * Math.sin((ang * Math.PI) / 180) };
        const out = dragJoint(s.c, s.t, s.pose, tip, target, noLimit({ match: s.match }));
        const e = dist(jointWorld(s.c, s.t, out, s.match)[tip], target);
        reachN++; worstReach = Math.max(worstReach, e);
        if (!(e <= 0.5)) reachFail.push(`${s.name}.${tip}@${ang}: ${e.toFixed(3)}px`);
        const lp = lengthProblems(s, s.pose, out); if (lp.length) lenFail.push(`${s.name}.${tip}@${ang}: ${lp[0]}`);
        if (snap(out) === before && e > 1) nanFail.push('no-op ' + s.name);
      }
      // 届かない所（4 倍遠く）
      for (const ang of [30, 150, 270]) {
        const rr = 4 * (L1 + L2);
        const dirx = Math.cos((ang * Math.PI) / 180); const diry = Math.sin((ang * Math.PI) / 180);
        const target = { x: A.x + rr * dirx, y: A.y + rr * diry };
        const out = dragJoint(s.c, s.t, s.pose, tip, target, noLimit({ match: s.match }));
        const wo = jointWorld(s.c, s.t, out, s.match);
        const ext = dist(wo[up], wo[tip]);
        const ang1 = Math.atan2(wo[tip].y - wo[up].y, wo[tip].x - wo[up].x);
        const dAng = Math.abs((((ang1 - Math.atan2(diry, dirx)) * 180) / Math.PI + 540) % 360 - 180);
        farN++;
        // 長さが保たれる姿勢（等方でない祖先の下で回していない）は L1+L2 の 99% 以上。そうでなければ（世界の長さが回りで変わる）下の骨を総当たりして求めた最大の届きの 99% 以上。
        let okExt = ext >= 0.99 * (L1 + L2);
        if (!okExt) okExt = ext >= 0.99 * maxReach(s, s.pose, up, lo, tip, { x: dirx, y: diry }, target);
        if (!okExt || !(dAng <= 2)) farFail.push(`${s.name}.${tip}@${ang}: ${(ext / (L1 + L2)).toFixed(4)} / ${dAng.toFixed(2)}°`);
      }
      // 可動域あり: 外へ出ない・有限・引数を書き換えない・ひじ/ひざが逆に折れない
      for (const ang of [0, 90, 180, 270]) {
        const r = 0.6 * (L1 + L2);
        const target = { x: A.x + r * Math.cos((ang * Math.PI) / 180), y: A.y + r * Math.sin((ang * Math.PI) / 180) };
        const start = clampPose(s.pose, lim);
        const sb = snap(start);
        const out = dragJoint(s.c, s.t, start, tip, target, optOf(s.t, { match: s.match }));
        if (snap(start) !== sb) mutFail.push(s.name);
        const bad = inLimits(out, lim);
        if (bad.length) limFail.push(`${s.name}.${tip}@${ang}: ${bad.join(',')}`);
        if (!allFinitePose(out)) nanFail.push(`${s.name}.${tip}@${ang}`);
        if (!(bp(out, lo).rot >= lim[lo][0] - 1e-6 && bp(out, lo).rot <= lim[lo][1] + 1e-6)) limFail.push(`${s.name}.${tip}@${ang} 逆折れ`);
      }
    }
  }
  check(`IK: 届く所へ引く → 先が 0.5px 以内（${reachN} 回・最悪 ${worstReach.toFixed(4)}px）`, reachFail.length === 0, reachFail.slice(0, 5).join(' | '));
  check(`IK: 届かない所（4 倍遠く）→ 伸び切って向きが 2 度以内（${farN} 回）`, farFail.length === 0, farFail.slice(0, 5).join(' | '));
  check('IK: 骨の長さ（親の関節 → 子の関節）が 1e-6 の相対誤差以内', lenFail.length === 0, lenFail.slice(0, 5).join(' | '));
  check('IK: 可動域あり → 全部の rot が可動域の中・ひじ/ひざが逆に折れない', limFail.length === 0, limFail.slice(0, 5).join(' | '));
  check('IK: 引数を書き換えない', mutFail.length === 0, mutFail.slice(0, 3).join(' | '));
  check('IK: NaN・Infinity が出ない・動くべき所で動く', nanFail.length === 0, nanFail.slice(0, 3).join(' | '));
}
/**
 * 等方でない祖先（sx ≠ sy）の下では、下の骨を回すと世界の長さが変わり、伸び切りの長さは L1+L2 にならない。
 * 下の骨の rot を 15 度刻みで変えた別々の出発点から同じ遠い target へ解き、先が dir の向き（3 度以内）に来た中の最大の届きを返す（出発点によらず同じ最大に着くことの確認）。
 */
function maxReach(s: Scene, pose: FramePose, up: string, lo: string, tip: string, dir: Vec2, target: Vec2): number {
  let best = 0;
  const aim = Math.atan2(dir.y, dir.x);
  for (let r = -180; r <= 180; r += 15) {
    const start: FramePose = { ...pose, bones: { ...pose.bones, [lo]: { ...bp(pose, lo), rot: r } } };
    const w = jointWorld(s.c, s.t, dragJoint(s.c, s.t, start, tip, target, noLimit({ match: s.match })), s.match);
    const a = Math.atan2(w[tip].y - w[up].y, w[tip].x - w[up].x);
    if (Math.abs((((a - aim) * 180) / Math.PI + 540) % 360 - 180) < 3) best = Math.max(best, dist(w[up], w[tip]));
  }
  return best;
}
function allFinitePose(p: FramePose): boolean {
  return Object.values(p.bones).every((b) => [b.rot, b.tx, b.ty, b.sx, b.sy].every(Number.isFinite));
}

// ---- 曲がる向き ----
{
  const bad: string[] = [];
  for (const s of scenes.filter((x) => x.name.endsWith('/rest'))) {
    const lim = limitsFor(s.t);
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const tip of TIPS) {
      const [up, lo] = CHAIN[tip];
      // 腕・脚を縮める（根元へ 15% 寄せる）→ ひじ・ひざは可動域の曲がる側へ
      const A = w[up]; const C = w[tip];
      const target = { x: A.x + (C.x - A.x) * 0.85, y: A.y + (C.y - A.y) * 0.85 };
      const out = dragJoint(s.c, s.t, s.pose, tip, target, optOf(s.t, { match: s.match }));
      const e = dist(jointWorld(s.c, s.t, out, s.match)[tip], target);
      const r = bp(out, lo).rot;
      if (e > 0.5) bad.push(`${s.name}.${tip} 縮め ${e.toFixed(2)}px`);
      // 可動域に入る側へ曲げる（逆側へは折れない）
      if (r < lim[lo][0] - 1e-6 || r > lim[lo][1] + 1e-6) bad.push(`${s.name}.${tip} rot ${r}`);
    }
  }
  check('IK: 縮める → 可動域の中の曲がりで先が届く（全部の素体 × 寄せ 3）', bad.length === 0, bad.slice(0, 5).join(' | '));
  // 横向き: すねは正（後ろへ）・前腕は負（前へ）へ曲がる
  const ss = scenes.find((x) => x.name === 'side-standard/match1/rest')!;
  const w = jointWorld(ss.c, ss.t, ss.pose, 1);
  const shrink = (tip: string): FramePose => dragJoint(ss.c, ss.t, ss.pose, tip, { x: w[CHAIN[tip][0]].x + (w[tip].x - w[CHAIN[tip][0]].x) * 0.85, y: w[CHAIN[tip][0]].y + (w[tip].y - w[CHAIN[tip][0]].y) * 0.85 }, optOf(ss.t, { match: 1 }));
  const o1 = shrink('footR'); const o2 = shrink('handR');
  check('横向き: ひざを曲げるとすねの rot ≥ -5・前腕の rot ≤ 5 の側へ', bp(o1, 'legLowerR').rot > 5 && bp(o2, 'armLowerR').rot < -5, `${bp(o1, 'legLowerR').rot.toFixed(1)} / ${bp(o2, 'armLowerR').rot.toFixed(1)}`);
}

// ---- 寄せ（絵の関節が素体とずれたキャラクター）----
// 人形は関節が素体と同じなので、寄せの角度がいつも 0 になり、上の試験では寄せを見ていない。関節をずらしたキャラクターで引いて、先が目標へ届く事を見る
// （逆算の中の位置の計算 evaluateLine が、描く時の計算 solveBones と食い違うと、ここが落ちる）
{
  const bad: string[] = []; let n = 0; let worst = 0; let turned = 0;
  for (const t of BUILTIN_TEMPLATES) for (const match of [0.5, 1]) {
    const m = puppet(t, match);
    const c: RigCharacter = { ...m, joints: Object.fromEntries(Object.entries(m.joints).map(([id, p], i) => [id, { x: p.x + ((i * 37) % 23) - 11, y: p.y + ((i * 53) % 19) - 9 }])) };
    const o = match === 1 ? noLimit() : noLimit({ match }); // 寄せの強さを渡さない時は、キャラクターの値（c.poseMatch）を使う
    const [id, time] = SAMPLES[t.family === 'quadruped' ? 'quadruped' : t.view][0];
    if (dist(jointWorld(c, t, { bones: {}, slots: {} }, match).handL, c.joints.handL) > 1) turned++;
    for (const pose of [{ bones: {}, slots: {} } as FramePose, sampleAnimation(anim(id), time)]) {
      const w = jointWorld(c, t, pose, match);
      for (const tip of TIPS) {
        const [up, lo] = CHAIN[tip]; const L1 = dist(w[up], w[lo]); const L2 = dist(w[lo], w[tip]); const r = Math.abs(L1 - L2) + 0.6 * (L1 + L2 - Math.abs(L1 - L2));
        for (const ang of [20, 110, 200, 290]) {
          const g = { x: w[up].x + r * Math.cos((ang * Math.PI) / 180), y: w[up].y + r * Math.sin((ang * Math.PI) / 180) };
          const e = dist(jointWorld(c, t, dragJoint(c, t, pose, tip, g, o), match)[tip], g); n++; worst = Math.max(worst, e);
          if (!(e <= 0.5)) bad.push(`${t.id}/match${match}.${tip}@${ang}: ${e.toFixed(2)}px`);
        }
      }
      const feet = jointWorld(c, t, dragJoint(c, t, pose, 'hip', { x: w.hip.x + 3, y: w.hip.y + 6 }, { ...o, pins: ['footL', 'footR'] }), match);
      for (const f of ['footL', 'footR']) { const e = dist(feet[f], w[f]); n++; if (!(e <= 0.5)) bad.push(`${t.id}/match${match} ピン ${f}: ${e.toFixed(2)}px`); }
    }
  }
  check(`寄せ: 関節が素体とずれたキャラクターでも、引いた手・足は目標へ、ピンの足は元の位置へ 0.5px 以内（${n} 回・最悪 ${worst.toFixed(4)}px）`, turned === 2 * BUILTIN_TEMPLATES.length && bad.length === 0, bad.slice(0, 4).join(' | '));
}

// ---- ひざ（fk-parent）----
{
  const bad: string[] = [];
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const knee of ['legLowerL', 'legLowerR', 'armLowerL', 'armLowerR']) {
      const upper = knee.replace('Lower', 'Upper');
      const P = w[upper]; const K = w[knee];
      const ang = Math.atan2(K.y - P.y, K.x - P.x) + 0.35;
      const len = dist(P, K);
      const target = { x: P.x + 3 * len * Math.cos(ang), y: P.y + 3 * len * Math.sin(ang) };
      const out = dragJoint(s.c, s.t, s.pose, knee, target, noLimit({ match: s.match }));
      const ch = changedBones(s.pose, out);
      if (ch.length !== 1 || ch[0] !== upper) bad.push(`${s.name}.${knee}: ${ch.join(',')}`);
      const w2 = jointWorld(s.c, s.t, out, s.match);
      const a1 = Math.atan2(w2[knee].y - w2[upper].y, w2[knee].x - w2[upper].x);
      // 親の関節は動かない・掴んだ関節は target の向きへ
      if (dist(w2[upper], P) > 1e-6) bad.push(`${s.name}.${knee} 軸が動いた`);
      if (Math.abs(((a1 - Math.atan2(target.y - P.y, target.x - P.x)) * 180) / Math.PI) > 1e-3 && !/crouch|cry|down/.test(s.name)) bad.push(`${s.name}.${knee} 向き`);
    }
  }
  check('fk-parent: ひざ・ひじを掴むと上の骨の rot だけが変わる・軸は動かない', bad.length === 0, bad.slice(0, 5).join(' | '));
  const ch: string[] = [];
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const [j, parent] of [['chest', 'hip'], ['neck', 'chest'], ['head', 'neck']] as const) {
      const P = w[parent]; const K = w[j];
      const ang = Math.atan2(K.y - P.y, K.x - P.x) + 0.2;
      const out = dragJoint(s.c, s.t, s.pose, j, { x: P.x + 100 * Math.cos(ang), y: P.y + 100 * Math.sin(ang) }, optOf(s.t, { match: s.match }));
      const c2 = changedBones(s.pose, out);
      if (c2.length !== 1 || c2[0] !== parent) ch.push(`${s.name}.${j}: ${c2.join(',')}`);
      if (inLimits(out, limitsFor(s.t)).filter((x) => x.startsWith(parent)).length) ch.push(`${s.name}.${j} 可動域`);
    }
  }
  check('fk-parent: 胸・首・頭を掴むと親（腰・胸・首）の rot だけが変わる', ch.length === 0, ch.slice(0, 5).join(' | '));
  // 可動域で止まる
  const s0 = scenes.find((x) => x.name === 'front-standard/match1/rest')!;
  const w = jointWorld(s0.c, s0.t, null, 1);
  const out = dragJoint(s0.c, s0.t, s0.pose, 'head', { x: w.neck.x + 300, y: w.neck.y + 1 }, optOf(s0.t));
  check('fk-parent: 可動域で止まる（首 ±35）', Math.abs(bp(out, 'neck').rot - 35) < 1e-9, `${bp(out, 'neck').rot}`);
}

// ---- 腰を下げる・ピン ----
{
  const bad: string[] = []; const info: string[] = [];
  for (const s of scenes) {
    if (!/\/(rest|walk@0.3|side-walk@0.3)$/.test(s.name)) continue;
    const lim = limitsFor(s.t);
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    const legTotal = dist(w.legUpperL, w.legLowerL) + dist(w.legLowerL, w.footL);
    const drop = Math.min(40, 0.1166 * legTotal);
    const bendBefore = Math.abs(bp(s.pose, 'legLowerL').rot) + Math.abs(bp(s.pose, 'legLowerR').rot);
    for (const useLimits of [false, true]) {
      const opt = { limits: useLimits ? lim : null, pins: ['footL', 'footR'], match: s.match };
      const out = dragJoint(s.c, s.t, s.pose, 'hip', { x: w.hip.x, y: w.hip.y + drop }, opt);
      const w2 = jointWorld(s.c, s.t, out, s.match);
      for (const f of ['footL', 'footR']) {
        const e = dist(w2[f], w[f]);
        if (e > 0.5) bad.push(`${s.name}.${f} lim=${useLimits} ${e.toFixed(2)}px`);
      }
      const bendAfter = Math.abs(bp(out, 'legLowerL').rot) + Math.abs(bp(out, 'legLowerR').rot);
      if (!(bendAfter > bendBefore + 1)) bad.push(`${s.name} 曲がりが増えない ${bendBefore.toFixed(1)}→${bendAfter.toFixed(1)}`);
      for (const h of ['handL', 'handR']) if (Math.abs(w2[h].y - w[h].y - drop) > 1 || Math.abs(w2[h].x - w[h].x) > 1) bad.push(`${s.name}.${h} 手が付いてこない`);
      if (Math.abs(w2.hip.y - w.hip.y - drop) > 1e-6) bad.push(`${s.name} 腰が動かない`);
      if (useLimits && inLimits(out, lim).length) bad.push(`${s.name} 可動域 ${inLimits(out, lim)}`);
      const lp = lengthProblems(s, s.pose, out); if (lp.length) bad.push(`${s.name} 長さ ${lp[0]}`);
      if (!useLimits && /\/rest$/.test(s.name) && s.match === 1) info.push(`${s.t.id} drop=${drop.toFixed(1)} 曲がり ${bendBefore.toFixed(1)}→${bendAfter.toFixed(1)}`);
    }
  }
  check('move-body（腰）: 40px 下げる・ピンは両足 → 足が 0.5px 以内・ひざの曲がりが増える・手が付いてくる', bad.length === 0, bad.slice(0, 5).join(' | ') || info.join(' ; '));
  // ピンの指定先・掴んでいる骨のピンは飛ばす
  const s = scenes.find((x) => x.name === 'front-standard/match1/rest')!;
  const w = jointWorld(s.c, s.t, null, 1);
  const tgt = { x: w.footL.x - 30, y: w.footL.y - 40 };
  const o = dragJoint(s.c, s.t, s.pose, 'root', { x: w.root.x + 20, y: w.root.y }, noLimit({ pins: ['footL', 'footR'], pinTargets: { footL: tgt }, match: 1 }));
  const w2 = jointWorld(s.c, s.t, o, 1);
  check('ピン: pinTargets の位置へ・無い物は元の位置へ', dist(w2.footL, tgt) < 0.5 && dist(w2.footR, w.footR) < 0.5, `${dist(w2.footL, tgt).toFixed(3)} / ${dist(w2.footR, w.footR).toFixed(3)}`);
  const o2 = dragJoint(s.c, s.t, s.pose, 'footL', { x: w.footL.x + 20, y: w.footL.y - 30 }, noLimit({ pins: ['footL', 'footR'], match: 1 }));
  const w3 = jointWorld(s.c, s.t, o2, 1);
  check('ピン: 掴んでいる骨のピンは飛ばす（掴んだ足は動く・もう一方は ik では触らない）', dist(w3.footL, { x: w.footL.x + 20, y: w.footL.y - 30 }) < 0.5 && dist(w3.footR, w.footR) < 1e-6);
  // 胸を回す + 両足ピン: 腰を回すので足が動くが、ピンで戻る
  // （脚が伸び切っていると動かせないので、先に腰を 40px 下げて膝を曲げておく）
  const bent = dragJoint(s.c, s.t, s.pose, 'hip', { x: w.hip.x, y: w.hip.y + 40 }, optOf(s.t, { pins: ['footL', 'footR'], match: 1 }));
  const wb = jointWorld(s.c, s.t, bent, 1);
  const o3 = dragJoint(s.c, s.t, bent, 'chest', { x: wb.chest.x + 40, y: wb.chest.y }, optOf(s.t, { pins: ['footL', 'footR'], match: 1 }));
  const w4 = jointWorld(s.c, s.t, o3, 1);
  check('ピン: 胸を引く（腰が回る）→ 両足は元の位置に残る', Math.abs(bp(o3, 'hip').rot) > 1 && dist(w4.footL, wb.footL) < 0.5 && dist(w4.footR, wb.footR) < 0.5, `${bp(o3, 'hip').rot.toFixed(1)}° ${dist(w4.footL, wb.footL).toFixed(2)}/${dist(w4.footR, wb.footR).toFixed(2)}px`);
  const o4 = dragJoint(s.c, s.t, s.pose, 'hip', { x: w.hip.x, y: w.hip.y + 40 }, noLimit({ pins: ['footL'], match: 1 }));
  const w5 = jointWorld(s.c, s.t, o4, 1);
  check('ピン: 片足だけなら、もう一方の足は腰に付いて動く', dist(w5.footL, w.footL) < 0.5 && Math.abs(w5.footR.y - w.footR.y - 40) < 1e-6);
  // 足もと（root）を掴むと全身が動く
  const o5 = dragJoint(s.c, s.t, s.pose, 'root', { x: w.root.x + 50, y: w.root.y - 10 }, noLimit({ match: 1 }));
  const w6 = jointWorld(s.c, s.t, o5, 1);
  check('root: tx/ty だけが変わり全身が同じだけ動く', changedBones(s.pose, o5).join() === 'root' && HUMANOID_BONES.every((b) => Math.abs(w6[b.id].x - w[b.id].x - 50) < 1e-6 && Math.abs(w6[b.id].y - w[b.id].y + 10) < 1e-6));
}

// ---- 既定のピン（両足・両手）のまま、ひざ・ひじを掴む ----
{
  const bad: string[] = [];
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const [grab, upper, tip, otherTip] of [['legLowerL', 'legUpperL', 'footL', 'footR'], ['legLowerR', 'legUpperR', 'footR', 'footL'], ['armLowerL', 'armUpperL', 'handL', 'handR'], ['armLowerR', 'armUpperR', 'handR', 'handL']] as const) {
      const P = w[upper]; const K = w[grab];
      const ang = Math.atan2(K.y - P.y, K.x - P.x) + 0.35;
      const target = { x: P.x + 3 * dist(P, K) * Math.cos(ang), y: P.y + 3 * dist(P, K) * Math.sin(ang) };
      const out = dragJoint(s.c, s.t, s.pose, grab, target, { limits: null, pins: ['footL', 'footR', 'handL', 'handR'], match: s.match });
      const w2 = jointWorld(s.c, s.t, out, s.match);
      const ch = changedBones(s.pose, out);
      if (ch.length !== 1 || ch[0] !== upper) bad.push(`${s.name}.${grab}: ${ch.join(',')}`);
      if (dist(w2[tip], w[tip]) < Math.min(5, 0.3 * dist(w[upper], w[tip]))) bad.push(`${s.name}.${tip} が付いてこない`);
      if (dist(w2[otherTip], w[otherTip]) > 0.5) bad.push(`${s.name}.${otherTip} が動いた`);
    }
  }
  check('既定のピンのまま、ひざ・ひじを掴む → 同じ側の足・手は付いてくる・反対は 0.5px 以内・上の骨の rot だけが変わる', bad.length === 0, bad.slice(0, 4).join(' | '));
}

// ---- 先（手・足）の世界の向き ----
{
  const ang = (s: Scene, p: FramePose, b: string): number => { const D = solveBones(s.c, s.t, p, { match: s.match })[b]; return (Math.atan2(D[1], D[0]) * 180) / Math.PI; };
  const dAng = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
  const bad: string[] = []; let n = 0;
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    const lim = limitsFor(s.t);
    for (const useLimits of [false, true]) {
      const opt: PoseEditOptions = { limits: useLimits ? lim : null, pins: ['footL', 'footR', 'handL', 'handR'], match: s.match };
      const out = dragJoint(s.c, s.t, s.pose, 'hip', { x: w.hip.x, y: w.hip.y + 12 }, opt);
      for (const f of ['footL', 'footR']) {
        n++;
        const stopped = useLimits && Math.abs(bp(out, f).rot - lim[f][0]) < 1e-6 || useLimits && Math.abs(bp(out, f).rot - lim[f][1]) < 1e-6;
        if (!stopped && dAng(ang(s, out, f), ang(s, s.pose, f)) > 0.5) bad.push(`${s.name}.${f} 腰 lim=${useLimits}: ${dAng(ang(s, out, f), ang(s, s.pose, f)).toFixed(2)}°`);
      }
    }
    // 足首を掴む: 足の世界の向きは同じ
    for (const f of ['footL', 'footR']) {
      const up = f.replace('foot', 'legUpper');
      const A = w[up]; const r = 0.7 * dist(A, w[f]);
      for (const ang0 of [75, 105]) {
        const target = { x: A.x + r * Math.cos((ang0 * Math.PI) / 180), y: A.y + r * Math.sin((ang0 * Math.PI) / 180) };
        const out = dragJoint(s.c, s.t, s.pose, f, target, noLimit({ match: s.match }));
        n++;
        if (dAng(ang(s, out, f), ang(s, s.pose, f)) > 0.5) bad.push(`${s.name}.${f} 足首: ${dAng(ang(s, out, f), ang(s, s.pose, f)).toFixed(2)}°`);
      }
    }
    // 手首を掴む: hand の rot は変わらない
    for (const h of ['handL', 'handR']) {
      const up = h.replace('hand', 'armUpper');
      const A = w[up]; const target = { x: A.x, y: A.y - 0.7 * dist(A, w[h]) };
      const out = dragJoint(s.c, s.t, s.pose, h, target, optOf(s.t, { match: s.match }));
      n++;
      if (bp(out, h).rot !== bp(s.pose, h).rot) bad.push(`${s.name}.${h} rot が変わった`);
    }
  }
  check(`先の向き: 腰を下げてもピンの足・手は世界の向きを保つ・足首を掴んでも足の向きが 0.5 度以内・手首を掴むと hand の rot は不変（${n} 回）`, bad.length === 0, bad.slice(0, 4).join(' | '));
}

// ---- none・不変・NaN ----
{
  const bad: string[] = [];
  for (const s of scenes) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const b of HUMANOID_BONES) {
      if (grabKind(b.id) !== 'none') continue;
      const before = snap(s.pose);
      const out = dragJoint(s.c, s.t, s.pose, b.id, { x: w[b.id].x + 30, y: w[b.id].y - 20 }, optOf(s.t, { pins: ['footL'], match: s.match }));
      if (snap(out) !== before || snap(s.pose) !== before) bad.push(`${s.name}.${b.id}`);
    }
  }
  check('none の骨は何も変わらない', bad.length === 0, bad.slice(0, 4).join(' | '));
  const nan: string[] = [];
  for (const s of scenes.slice(0, 12)) {
    const w = jointWorld(s.c, s.t, s.pose, s.match);
    for (const b of HUMANOID_BONES) {
      if (grabKind(b.id) === 'none') continue;
      for (const target of [w[b.id], { x: w.root.x, y: w.root.y }, { x: NaN, y: 0 }, { x: Infinity, y: -Infinity }]) {
        for (const limits of [null, limitsFor(s.t)]) {
          const out = dragJoint(s.c, s.t, s.pose, b.id, target, { limits, pins: ['footL', 'footR', 'handL'], match: s.match });
          if (!allFinitePose(out)) nan.push(`${s.name}.${b.id}`);
        }
      }
    }
  }
  check('NaN・Infinity が出ない（target が関節と同じ点・足もと・NaN・∞）', nan.length === 0, nan.slice(0, 4).join(' | '));
  // 長さ 0 の骨（上腕と前腕の関節が同じ点）
  const t = BUILTIN_TEMPLATES[0];
  const m = puppet(t);
  const c0: RigCharacter = { ...m, poseMatch: 1, joints: { ...m.joints, armLowerL: m.joints.armUpperL, legLowerR: m.joints.legUpperR, handR: m.joints.armLowerR } };
  const zero: string[] = [];
  const pose = sampleAnimation(anim('walk'), 0.3);
  for (const tip of TIPS) {
    for (const target of [{ x: 100, y: 100 }, { x: c0.joints[tip].x, y: c0.joints[tip].y }, { x: 0, y: 0 }]) {
      const out = dragJoint(c0, t, pose, tip, target, { limits: limitsFor(t), pins: ['footL'], match: 1 });
      if (!allFinitePose(out)) zero.push(tip);
      const out2 = dragJoint(c0, t, pose, tip, target, noLimit());
      if (!allFinitePose(out2)) zero.push(tip + ' nolimit');
    }
  }
  check('NaN・Infinity が出ない（長さ 0 の骨）', zero.length === 0, zero.join(','));
  // 直前の結果（prev）の rot が壊れていても、引きは止まらない（可動域が無い時は、直前の rot に近い表し方へ直すので、NaN が移ると全部の解が使えなくなる）
  const stuck: string[] = [];
  for (const tip of TIPS) for (const v of [NaN, Infinity]) for (const limits of [null, limitsFor(t)]) {
    const [up, lo] = CHAIN[tip]; const w = jointWorld(m, t, null, 0); const g = { x: w[up].x + (w[tip].x - w[up].x) * 0.8, y: w[up].y + (w[tip].y - w[up].y) * 0.8 };
    const out = dragJoint({ ...m, poseMatch: 0 }, t, { bones: {}, slots: {} }, tip, g, { limits, pins: [], match: 0, prev: { bones: { [up]: { ...REST_BONE, rot: v }, [lo]: { ...REST_BONE, rot: v } }, slots: {} } });
    if (!allFinitePose(out) || dist(jointWorld({ ...m, poseMatch: 0 }, t, out, 0)[tip], g) > 0.5) stuck.push(`${tip} ${v} ${limits ? '可動域あり' : '可動域なし'}`);
  }
  check('直前の結果の rot が NaN・Infinity でも、手足は目標へ届く（可動域あり・なし）', stuck.length === 0, stuck.join(' | '));
}

// ---- rotateBone・clampPose・mirrorPose・changedBones ----
{
  const lim = DEFAULT_LIMITS.front;
  const p0: FramePose = { bones: { head: { rot: 30, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: { eyeL: { alpha: 0.5 } }, ground: true };
  const b0 = snap(p0);
  const p1 = rotateBone(p0, 'head', 3, lim);
  check('rotateBone: 足す・引数は不変・他は同じ', bp(p1, 'head').rot === 33 && snap(p0) === b0 && p1.slots.eyeL.alpha === 0.5 && p1.ground === true);
  check('rotateBone: 可動域で止まる・null なら自由・無い骨も回せる', bp(rotateBone(p0, 'head', 50, lim), 'head').rot === 35 && bp(rotateBone(p0, 'head', 50, null), 'head').rot === 80
    && bp(rotateBone(p0, 'hairBack', 99, lim), 'hairBack').rot === 99 && bp(rotateBone(p0, 'neck', -99, lim), 'neck').rot === -35);
  check('rotateBone: NaN の差は何もしない', bp(rotateBone(p0, 'head', NaN, lim), 'head').rot === 30);

  const wild: FramePose = { bones: {}, slots: {} };
  for (const b of HUMANOID_BONES) wild.bones[b.id] = { rot: 500, tx: 0.1, ty: -0.2, sx: 1.1, sy: 0.9 };
  for (const view of ['front', 'side'] as const) {
    const out = clampPose(wild, DEFAULT_LIMITS[view]);
    check(`clampPose(${view}): 全部が可動域の中・可動域の無い骨と他の値はそのまま`, inLimits(out, DEFAULT_LIMITS[view]).length === 0
      && HUMANOID_BONES.every((b) => DEFAULT_LIMITS[view][b.id] || bp(out, b.id).rot === 500) && bp(out, 'head').tx === 0.1 && bp(out, 'head').sy === 0.9);
    const neg: FramePose = { bones: {}, slots: {} };
    check(`clampPose(${view}): 空の姿勢は空のまま（0 が範囲内）`, Object.keys(clampPose(neg, DEFAULT_LIMITS[view]).bones).length === 0);
  }
  check('clampPose: 0 を含まない可動域なら、無い骨も範囲へ', bp(clampPose({ bones: {}, slots: {} }, { head: [10, 20] }), 'head').rot === 10);

  const bad: string[] = [];
  for (const s of scenes) {
    const m1 = mirrorPose(s.pose, s.t.view);
    const m2 = mirrorPose(m1, s.t.view);
    if (s.t.view === 'side') { if (snap(m1) !== snap(s.pose)) bad.push(s.name + ' side'); continue; }
    for (const b of HUMANOID_BONES) {
      const a = bp(s.pose, b.id); const o = bp(m2, b.id);
      if (Math.abs(a.rot - o.rot) > 1e-9 || Math.abs(a.tx - o.tx) > 1e-9 || Math.abs(a.ty - o.ty) > 1e-9 || Math.abs(a.sx - o.sx) > 1e-9 || Math.abs(a.sy - o.sy) > 1e-9) bad.push(`${s.name}.${b.id} 2 回`);
    }
    if (changedBones(s.pose, m2).length) bad.push(s.name + ' changed');
    if (JSON.stringify(m1.slots) !== JSON.stringify(s.pose.slots)) bad.push(s.name + ' slots');
    // 可動域を保つ
    const lim2 = DEFAULT_LIMITS.front;
    if (inLimits(clampPose(s.pose, lim2), lim2).length === 0 && inLimits(mirrorPose(clampPose(s.pose, lim2), 'front'), lim2).length) bad.push(s.name + ' 写した後に可動域の外');
  }
  check('mirrorPose: 2 回で元と同じ（1e-9）・横向きはそのまま・slots はそのまま・写しても可動域の中', bad.length === 0, bad.slice(0, 4).join(' | '));
  const demo: FramePose = { bones: { armUpperL: { rot: 40, tx: 0.1, ty: 0.2, sx: 1, sy: 0.8 }, head: { rot: 10, tx: 0.05, ty: 0, sx: 1, sy: 1 }, hairSideR: { rot: -5, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: { eyeL: { alpha: 0.3 } } };
  const dm = mirrorPose(demo, 'front');
  check('mirrorPose: L ↔ R を入れ替え・rot と tx の符号・ty と sx/sy はそのまま・真ん中の骨も符号', bp(dm, 'armUpperR').rot === -40 && bp(dm, 'armUpperR').tx === -0.1 && bp(dm, 'armUpperR').ty === 0.2 && bp(dm, 'armUpperR').sy === 0.8
    && dm.bones.armUpperL === undefined && bp(dm, 'head').rot === -10 && bp(dm, 'head').tx === -0.05 && bp(dm, 'hairSideL').rot === 5 && dm.slots.eyeL.alpha === 0.3);
  const a = { bones: { head: { rot: 1, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  check('changedBones: rot・tx・ty が 1e-6 より違う骨だけ・sx/sy は無視・片方に無い骨は基準と比べる', changedBones(a, { bones: { head: { rot: 1 + 5e-7, tx: 0, ty: 0, sx: 2, sy: 2 } }, slots: {} }).length === 0
    && changedBones(a, { bones: { head: { rot: 1.00001, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} }).join() === 'head'
    && changedBones(a, { bones: {}, slots: {} }).join() === 'head' && changedBones({ bones: {}, slots: {} }, { bones: { root: { rot: 0, tx: 0, ty: 0.01, sx: 1, sy: 1 } }, slots: {} }).join() === 'root');
}

// ---- 可動域が 180 度より広い骨（レビューの再現）----
{
  const tF = BUILTIN_TEMPLATES.find((x) => x.id === 'front-standard')!;
  const tS = BUILTIN_TEMPLATES.find((x) => x.view === 'side')!;
  const cF = puppet(tF);
  const cS = puppet(tS);
  const limF = limitsFor(tF), limS = limitsFor(tS);
  const swing = (c: RigCharacter, t: RigTemplate, lim: JointLimits, upper: string, lower: string, start: number, want: number): number => {
    const p0: FramePose = { bones: { [upper]: { ...REST_BONE, rot: start } }, slots: {} };
    const J = jointWorld(c, t, p0, 0);
    const sh = J[upper], el = J[lower];
    const r = dist(sh, el), a0 = Math.atan2(el.y - sh.y, el.x - sh.x);
    const a = a0 + ((want - start) * Math.PI) / 180;
    return bp(dragJoint(c, t, p0, lower, { x: sh.x + Math.cos(a) * r, y: sh.y + Math.sin(a) * r }, { limits: lim, pins: [], match: 0 }), upper).rot;
  };
  const near = (a: number, b: number, e = 0.5) => Math.abs(a - b) <= e;
  const g1 = swing(cF, tF, limF, 'armUpperL', 'armLowerL', 160, -25);
  check('可動域 > 180: 正面 armUpperL=160 からひじを下へ 185 度回すと -25 付近', near(g1, -25), String(g1));
  const g2 = swing(cF, tF, limF, 'armUpperL', 'armLowerL', 160, 160 - 20);
  check('可動域 > 180: 同じく 20 度なら 140（遠回りに飛ばない）', near(g2, 140), String(g2));
  const sideOk = [-170, -185, -195, -200].map((w) => swing(cS, tS, limS, 'armUpperR', 'armLowerR', 0, w));
  check('可動域 > 180: 横向き armUpperR を静止から -185〜-200 へ回せる', sideOk.every((g, i) => near(g, [-170, -185, -195, -200][i])), sideOk.join());
  const sideOk2 = [-170, -200].map((w) => swing(cS, tS, limS, 'armUpperR', 'armLowerR', -150, w));
  check('可動域 > 180: 横向き -150 から -200 へも回せる', sideOk2.every((g, i) => near(g, [-170, -200][i])), sideOk2.join());
  const rb = rotateBone({ bones: { armUpperR: { ...REST_BONE, rot: -150 } }, slots: {} }, 'armUpperR', -50, limS);
  check('可動域 > 180: rotateBone は足す角度を可動域の中で選ぶ（-150 + -50 = -200）', near(bp(rb, 'armUpperR').rot, -200));
  const rb2 = rotateBone({ bones: { armUpperL: { ...REST_BONE, rot: 160 } }, slots: {} }, 'armUpperL', 175, limF);
  check('可動域 > 180: rotateBone は折り返さない（160 + 175 は上限 170 に留まる）', near(bp(rb2, 'armUpperL').rot, 170), String(bp(rb2, 'armUpperL').rot));
  const rb3 = rotateBone({ bones: {} , slots: {} }, 'head', 90, limitsFor(tF));
  check('可動域 > 180: 狭い骨は今までどおり止まる（head +90 → 上限 35）', near(bp(rb3, 'head').rot, 35), String(bp(rb3, 'head').rot));
  // IK
  const J0 = jointWorld(cF, tF, { bones: {}, slots: {} }, 0);
  const A = J0.armUpperL, Cc = J0.handL;
  const R = dist(A, Cc) * 0.95, a0 = Math.atan2(Cc.y - A.y, Cc.x - A.x);
  const reach = (deg: number) => {
    const a = a0 + (deg * Math.PI) / 180;
    const tg = { x: A.x + Math.cos(a) * R, y: A.y + Math.sin(a) * R };
    const out = dragJoint(cF, tF, { bones: {}, slots: {} }, 'handL', tg, { limits: limF, pins: [], match: 0 });
    return { out, miss: dist(jointWorld(cF, tF, out, 0).handL, tg) };
  };
  const r1 = [120, 160, 175, 185].map(reach);
  check('IK: 正面で handL を頭の上へ回して届く（120・160・175・185 度で 0.5px 以内）', r1.every((r) => r.miss < 0.5), r1.map((r) => r.miss.toFixed(2)).join());
  const r200 = reach(200);
  check('IK: 200 度は届かない所（総当たりの最小 24.1px）でも可動域の中の最良に止まる', r200.miss < 25 && bp(r200.out, 'armUpperL').rot <= limF.armUpperL[1] + 1e-9, r200.miss.toFixed(2));
  const p60: FramePose = { bones: { armLowerL: { ...REST_BONE, rot: 60 } }, slots: {} };
  const J60 = jointWorld(cF, tF, p60, 0);
  const sh = J60.armUpperL, h = J60.handL;
  const L1 = dist(sh, J60.armLowerL), L2 = dist(J60.armLowerL, h);
  const d = Math.abs(L1 - L2) + 0.35 * (L1 + L2 - Math.abs(L1 - L2));
  const dir = { x: (h.x - sh.x) / dist(sh, h), y: (h.y - sh.y) / dist(sh, h) };
  const tgt = { x: sh.x + dir.x * d, y: sh.y + dir.y * d };
  const o60 = dragJoint(cF, tF, p60, 'handL', tgt, { limits: limF, pins: [], match: 0 });
  check('IK: armLowerL=60 から手を肩へ寄せると可動域の中の解（-134 付近）', near(bp(o60, 'armLowerL').rot, -134.1, 1) && dist(jointWorld(cF, tF, o60, 0).handL, tgt) < 0.5, `${bp(o60, 'armLowerL').rot}`);
}

// ---- opt.prev（連続したドラッグの途中で反対の端へ飛ばない）----
{
  const sweepOne = (t: RigTemplate, dir: 1 | -1, usePrev: boolean): { rots: number[]; hit: number; lim: readonly [number, number] } => {
    const c = puppet(t);
    const lim = limitsFor(t).armUpperL;
    const start = dir === 1 ? lim[1] - 70 : lim[0] + 70;
    const p0: FramePose = { bones: { armUpperL: { ...REST_BONE, rot: start } }, slots: {} };
    const J = jointWorld(c, t, p0, 0);
    const sh = J.armUpperL, el = J.armLowerL;
    const r = dist(sh, el), a0 = Math.atan2(el.y - sh.y, el.x - sh.x);
    let prev: FramePose | undefined;
    const rots: number[] = [];
    for (let d = 10; d <= 150; d += 10) {
      const a = a0 + (dir * d * Math.PI) / 180;
      const out = dragJoint(c, t, p0, 'armLowerL', { x: sh.x + Math.cos(a) * r, y: sh.y + Math.sin(a) * r }, { limits: limitsFor(t), pins: [], match: 0, ...(usePrev && prev ? { prev } : {}) });
      rots.push(bp(out, 'armUpperL').rot);
      prev = out;
    }
    return { rots, hit: dir === 1 ? lim[1] : lim[0], lim };
  };
  for (const t of BUILTIN_TEMPLATES) {
    for (const dir of [1, -1] as const) {
      const { rots, hit, lim } = sweepOne(t, dir, true);
      const i = rots.findIndex((x) => Math.abs(x - hit) < 1e-6);
      const stays = i >= 0 && rots.slice(i).every((x) => Math.abs(x - hit) < 1e-6);
      const inside = rots.every((x) => x >= lim[0] - 1e-9 && x <= lim[1] + 1e-9);
      check(`prev: ${t.id} 上腕を${dir > 0 ? '+' : '-'}方向へ 150 度まで 10 度ずつ引く → 端に当たった後は端のまま・反対へ飛ばない`, stays && inside, rots.map((x) => x.toFixed(0)).join(','));
    }
  }
  // IK: 手首を大きく円を描くように引く。今の側（ひじの曲がる向き）のままで届く間は、側が入れ替わらない。
  // 前は「1 周で符号の変化 0 回」だけを見ていたが、0 回になるのは、片方の側がこの円では初めから使えない素体だけ（前からの 10 種。狭い側に要る前腕の rot が可動域の上限を超える）。
  // 斜めの SD は 0 回にならないのが正しい: 腕の基準の曲がりが +3.8 度なので、どちらの側（前腕の rot で -96 度と +88 度）も可動域に入る。上腕が端に着いて今の側では
  // 届かなくなると、もう一方の側へ替わって届き続ける（130 度では、今の側のままだと 1.05px 外れる。210〜255 度はどちらの側でも届かず、260 度で戻る時は 62px 外れる）。
  // 外れの小さい解を先に取るのは約束（pose-types.ts の prev の説明）どおりなので、「まだ届くのに替わった」を missOnSide で分けて、全部の素体で 0 回を見る。
  // 前からの 10 種は、入れ替わりそのものが 0 回のまま固定する。
  for (const t of BUILTIN_TEMPLATES) {
    const c = puppet(t);
    const lim = limitsFor(t);
    const p0: FramePose = { bones: {}, slots: {} };
    const J = jointWorld(c, t, p0, 0);
    const A = J.armUpperL, Cc = J.handL;
    const R = dist(A, Cc) * 0.7, a0 = Math.atan2(Cc.y - A.y, Cc.x - A.x);
    let prev: FramePose | undefined;
    let side = 0;
    const needless: string[] = []; const forced: string[] = [];
    for (let d = 5; d <= 360; d += 5) {
      const a = a0 + (d * Math.PI) / 180;
      const g = { x: A.x + Math.cos(a) * R, y: A.y + Math.sin(a) * R };
      const out = dragJoint(c, t, p0, 'handL', g, { limits: lim, pins: [], match: 0, ...(prev ? { prev } : {}) });
      const r = bp(out, 'armLowerL').rot;
      if (dist(jointWorld(c, t, out, 0).handL, g) < 0.5 && Math.abs(r) > 1) {
        if (side && side !== Math.sign(r)) { const was = missOnSide(c, t, 'handL', g, side); (was <= 0.5 ? needless : forced).push(`${d} 度: 前の側のままだと ${was.toFixed(2)}px 外れる`); }
        side = Math.sign(r);
      }
      prev = out;
    }
    const flips = needless.length + forced.length;
    check(`prev: ${t.id} 手首を 1 周引いても、今の側でまだ届く間は、ひじの曲がる向きが入れ替わらない（まだ届くのに ${needless.length} 回）`, needless.length === 0, needless.join(' | '));
    if (t.id === 'quarter-sd') check('prev: quarter-sd 手首の 1 周で替わるのは、今の側では届かなくなった 2 回だけ', needless.length === 0 && forced.length === 2, forced.join(' | '));
    else check(`prev: ${t.id} 手首を 1 周引いても、届く間はひじの曲がる向きが入れ替わらない（符号の変化 ${flips} 回）`, flips === 0, String(flips));
  }
}

// ---- 2 回目のレビュー: 回す関数は折り返さない・prev は短い方に回って当たる端・IK は err 優先 ----
{
  const tOf = (view: 'front' | 'side') => BUILTIN_TEMPLATES.find((x) => x.view === view)!;
  for (const [view, bone] of [['side', 'armUpperR'], ['front', 'head'], ['front', 'armLowerL']] as const) {
    const t = tOf(view), lim = limitsFor(t), [lo, hi] = lim[bone];
    const p0: FramePose = { bones: { [bone]: { ...REST_BONE, rot: 0 } }, slots: {} };
    let ok = true, why = '';
    for (let acc = 0; acc <= 400; acc += 10) {
      const r = bp(rotateBone(p0, bone, acc, lim), bone).rot, r2 = bp(rotateBone(p0, bone, -acc, lim), bone).rot;
      if (Math.abs(r - Math.min(hi, acc)) > 1e-9 || Math.abs(r2 - Math.max(lo, -acc)) > 1e-9) { ok = false; why += ` ${acc}:${r}/${r2}`; }
    }
    check(`rotateBone: ${view} ${bone} は ±400 度まで積んでも端に留まり、戻すとすぐ中へ戻る`, ok, why);
  }
  check('rotateBone: limits が null なら素直に足す', bp(rotateBone({ bones: { head: { ...REST_BONE, rot: 10 } }, slots: {} }, 'head', 400, null), 'head').rot === 410);
  check('rotateBone: 今の rot が可動域の外の表し方でも一番近い表し方から足す', near2(bp(rotateBone({ bones: { head: { ...REST_BONE, rot: 350 } }, slots: {} }, 'head', 10, limitsFor(tOf('front'))), 'head').rot, 0));

  // prev: 短い方に回って先に当たる端
  const run = (view: 'front' | 'side', grab: string, parent: string, path: number[]): number[] => {
    const t = tOf(view);
    const c = puppet(t);
    const lim = limitsFor(t);
    const p0: FramePose = { bones: { [parent]: { ...REST_BONE, rot: 0 } }, slots: {} };
    const J = jointWorld(c, t, p0, 0);
    const piv = J[parent], tip = J[grab];
    const r = dist(piv, tip), a0 = Math.atan2(tip.y - piv.y, tip.x - piv.x);
    let prev: FramePose | undefined;
    return path.map((want) => {
      const a = a0 + (want * Math.PI) / 180;
      const pose = dragJoint(c, t, p0, grab, { x: piv.x + Math.cos(a) * r, y: piv.y + Math.sin(a) * r }, { limits: lim, pins: [], match: 0, ...(prev ? { prev } : {}) });
      prev = pose;
      return bp(pose, parent).rot;
    });
  };
  const n1 = run('front', 'head', 'neck', [-5, -10, 50, 55]);
  check('prev: 首 0 → -10 → +50 は +35（反対の端 -35 へ飛ばない）', Math.abs(n1[2] - 35) < 1e-6 && Math.abs(n1[3] - 35) < 1e-6, n1.join());
  const n2 = run('side', 'armLowerR', 'armUpperR', [-50, -100, 60, 70]);
  check('prev: 横の上腕 -100 → +60 は 45（-203 へ飛ばない）', Math.abs(n2[2] - 45) < 1e-6 && Math.abs(n2[3] - 45) < 1e-6, n2.join());

  // IK: 端で止まって大きく外れる解が、少しだけ外れる解に勝たない（1 度ごとの形の変化が 30 度以内）
  let worst = 0, worstWhy = '';
  for (const t of BUILTIN_TEMPLATES) {
    const c = puppet(t);
    const lim = limitsFor(t);
    for (const tip of ['handL', 'handR', 'footL', 'footR']) {
      const lower = tip.replace(/^hand/, 'armLower').replace(/^foot/, 'legLower'), upper = tip.replace(/^hand/, 'armUpper').replace(/^foot/, 'legUpper');
      const p0: FramePose = { bones: {}, slots: {} };
      const J = jointWorld(c, t, p0, 0);
      const A = J[upper], B = J[lower], C = J[tip];
      const full = dist(A, B) + dist(B, C), a0 = Math.atan2(C.y - A.y, C.x - A.x);
      for (const frac of [0.6, 0.7]) for (const dir of [1, -1]) {
        let prev: FramePose | undefined;
        let last: [number, number] | null = null;
        let lastMiss = 0;
        for (let d = 0; d <= 360; d++) {
          const a = a0 + (dir * d * Math.PI) / 180;
          const out = dragJoint(c, t, p0, tip, { x: A.x + Math.cos(a) * full * frac, y: A.y + Math.sin(a) * full * frac }, { limits: lim, pins: [], match: 0, ...(prev ? { prev } : {}) });
          prev = out;
          const cur: [number, number] = [bp(out, upper).rot, bp(out, lower).rot];
          const miss = dist(jointWorld(c, t, out, 0)[tip], { x: A.x + Math.cos(a) * full * frac, y: A.y + Math.sin(a) * full * frac });
          // 外れが増えない移り（届く向きへの移り・より近い解への乗り換え）は正しい跳びなので数えない。外れが 60px 以内から 2px より増える形の跳びだけ数える（遠く外れた向きでの乗り換えは数えない）
          if (last && miss - lastMiss > 2 && lastMiss < 60) { const dd = Math.max(Math.abs(cur[0] - last[0]), Math.abs(cur[1] - last[1])); if (dd > worst) { worst = dd; worstWhy = `${t.id} ${tip} ${frac} dir${dir} @${d}`; } }
          last = cur; lastMiss = miss;
        }
      }
    }
  }
  {
    // レビューの再現: side の手首 L を届く長さ 0.6 の円で − 方向へ 1 度ずつ、198〜210 度（形が数度だけ跳んでいた）
    const t = tOf('side'), c = puppet(t), lim = limitsFor(t);
    const p0: FramePose = { bones: {}, slots: {} };
    const J = jointWorld(c, t, p0, 0);
    const A = J.armUpperL, B = J.armLowerL, C = J.handL;
    const full = dist(A, B) + dist(B, C), a0 = Math.atan2(C.y - A.y, C.x - A.x);
    let prev: FramePose | undefined, last: number | null = null, wd = 0;
    const seq: number[] = [];
    for (let d = 0; d <= 210; d++) {
      const a = a0 - (d * Math.PI) / 180;
      const out = dragJoint(c, t, p0, 'handL', { x: A.x + Math.cos(a) * full * 0.6, y: A.y + Math.sin(a) * full * 0.6 }, { limits: lim, pins: [], match: 0, ...(prev ? { prev } : {}) });
      prev = out;
      const u = bp(out, 'armUpperL').rot;
      if (d >= 190) { seq.push(u); if (last !== null) wd = Math.max(wd, Math.abs(u - last)); }
      last = u;
    }
    check('IK: side の手首 L を 0.6 の円で − 方向へ 190〜210 度、1 度ごとの上腕の変化が小さい（形が数度だけ跳ばない）', wd <= 3, `${wd} ${seq.slice(0, 5).join(',')}`);
  }
  check('IK: 円（0.6・0.7）を 1 度ずつ引いても、1 度ごとの上腕・前腕の rot の変化が 30 度以内（全部の素体・手足 4 本・両向き）', worst <= 30, `${worst.toFixed(1)} ${worstWhy}`);
}
function near2(a: number, b: number): boolean { return Math.abs(a - b) < 1e-6; }

// ---- ほぼ真っすぐな腕・脚は、自然な側（可動域の広い側）へ曲がり始める（1 回目の引きは opt.prev が無い）----
{
  /** 可動域の広い側（+1 = 画面で時計回りに曲がる側）。 */
  const wideSide = (t: RigTemplate, tip: string): number => { const [lo, hi] = limitsFor(t)[CHAIN[tip][1]]; return Math.sign(hi + lo); };
  /** 基準の曲がりが b 度になるように、先の関節だけを動かしたキャラクター（絵の腕がほぼ真っすぐな時の、描き方のばらつき）。 */
  const withBend = (m: RigCharacter, tip: string, b: number): RigCharacter => {
    const [up, lo] = CHAIN[tip]; const L2 = dist(m.joints[lo], m.joints[tip]); const a = ((angleOf(m.joints[up], m.joints[lo]) + b) * Math.PI) / 180;
    return { ...m, joints: { ...m.joints, [tip]: { x: m.joints[lo].x + Math.cos(a) * L2, y: m.joints[lo].y + Math.sin(a) * L2 } } };
  };
  /** 曲がりの側 s のまま、可動域の中で先が g に届くか。エンジンを使わず三角形の角度だけで出す（端から 0.5 度の間は、届かない方に数える）。 */
  const canReach = (c: RigCharacter, t: RigTemplate, tip: string, g: Vec2, s: number): boolean => {
    const [up, lo] = CHAIN[tip]; const J = c.joints; const lim = limitsFor(t);
    const L1 = dist(J[up], J[lo]); const L2 = dist(J[lo], J[tip]); const d = dist(J[up], g);
    if (d > L1 + L2 || d < Math.abs(L1 - L2)) return false;
    const alpha = (Math.acos((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)) * 180) / Math.PI;
    const beta = 180 - (Math.acos((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2)) * 180) / Math.PI;
    const fits = (rot: number, [a, b]: readonly [number, number]): boolean => [-360, 0, 360].some((k) => rot + k >= a + 0.5 && rot + k <= b - 0.5);
    return fits(normDeg(angleOf(J[up], g) - s * alpha - angleOf(J[up], J[lo])), lim[up]) && fits(s * beta - bendOf(J, tip), lim[lo]);
  };
  const rest: FramePose = { bones: {}, slots: {} };
  const still = (t: RigTemplate): RigCharacter => puppet(t);
  const tally = { first: 0, wrong: [] as string[], needless: [] as string[], small: [] as string[], forced: 0, laps: 0 };
  /** 肩を中心に、手首までの長さの frac 倍の円で 1 周引く。 */
  const lap = (t: RigTemplate, c: RigCharacter, tip: string, frac: number, dir: 1 | -1, step: number, tag: string): void => {
    const J = c.joints; const A = J[CHAIN[tip][0]]; const R = dist(A, J[tip]) * frac; const a0 = angleOf(A, J[tip]);
    let prev: FramePose | undefined; let last = 0; tally.laps++;
    for (let d = step; d <= 360; d += step) {
      const a = ((a0 + dir * d) * Math.PI) / 180; const g = { x: A.x + Math.cos(a) * R, y: A.y + Math.sin(a) * R };
      const out = dragJoint(c, t, rest, tip, g, optOf(t, { match: 0, ...(prev ? { prev } : {}) }));
      const w = jointWorld(c, t, out, 0); const s = dist(w[tip], g) < 0.5 ? Math.sign(bendOf(w, tip)) : 0;
      const where = `${t.id} ${tip} ${tag} 円${frac} ${dir > 0 ? '+' : '-'}${d}度`;
      if (!prev && canReach(c, t, tip, g, 1) && canReach(c, t, tip, g, -1)) { tally.first++; if (s !== wideSide(t, tip)) tally.wrong.push(where); }
      if (s && last && s !== last) { if (missOnSide(c, t, tip, g, last) <= 0.5) tally.needless.push(where); else tally.forced++; if (frac === 0.6) tally.small.push(where); }
      if (s) last = s;
      prev = out;
    }
  };
  // 円が大きいと、今の側のままでは可動域の中で届かない向きがあるので、1 周で 0 回にはならない（先の外れを優先する決まり）。そこは「まだ届くのに入れ替わった」回数を見る。
  // 6 割の円は、どの素体でも狭い側では届かないので、丸ごと 0 回になる
  const report = (name: string, least: number): void => {
    check(`${name}: 1 回目は可動域の広い側へ曲がり始める（どちらの側でも届く ${tally.first} 回）`, tally.first >= least && tally.wrong.length === 0, tally.wrong.slice(0, 4).join(' | '));
    check(`${name}: 今の側でまだ届くのに、ひじが入れ替わらない（${tally.laps} 周・届かなくなって替わった ${tally.forced} 回は数えない）`, tally.needless.length === 0, tally.needless.slice(0, 4).join(' | '));
    check(`${name}: 手首までの長さの 6 割の円なら、1 周で入れ替わり 0 回`, tally.small.length === 0, tally.small.slice(0, 4).join(' | '));
    Object.assign(tally, { first: 0, wrong: [], needless: [], small: [], forced: 0, laps: 0 });
  };
  const sd = BUILTIN_TEMPLATES.find((x) => x.id === 'quarter-sd')!;
  for (const tip of ['handL', 'handR']) for (const frac of [0.6, 0.7, 0.85]) for (const dir of [1, -1] as const) lap(sd, still(sd), tip, frac, dir, 5, '基準');
  report('曲がり始め: 斜めの SD の左右の腕を 1 周', 6);
  for (const t of BUILTIN_TEMPLATES) for (const tip of ['handL', 'handR']) for (const b of [-5, -2, 0, 2, 5]) for (const frac of [0.6, 0.7]) for (const dir of [1, -1] as const) lap(t, withBend(still(t), tip, b), tip, frac, dir, 15, `曲がり${b}`);
  report('曲がり始め: 全部の素体・基準の曲がり -5〜+5 度の腕を 1 周', 40);

  // 実際の 1 回目の引きは数画素だけ。手・足とも、どの向きへ引いても広い側から始まる
  const bad: string[] = []; let n = 0;
  for (const t of BUILTIN_TEMPLATES) for (const tip of TIPS) for (const b of [-5, -2, 2, 5]) {
    const c = withBend(still(t), tip, b); const C = c.joints[tip]; const L = dist(c.joints[CHAIN[tip][0]], C);
    for (let k = 0; k < 8; k++) {
      const g = { x: C.x + Math.cos((k * Math.PI) / 4) * 0.03 * L, y: C.y + Math.sin((k * Math.PI) / 4) * 0.03 * L };
      if (!canReach(c, t, tip, g, 1) || !canReach(c, t, tip, g, -1)) continue;
      const w = jointWorld(c, t, dragJoint(c, t, rest, tip, g, optOf(t, { match: 0 })), 0); n++;
      if (dist(w[tip], g) > 0.5 || Math.sign(bendOf(w, tip)) !== wideSide(t, tip)) bad.push(`${t.id} ${tip} 曲がり${b} 向き${k * 45}度 → ${bendOf(w, tip).toFixed(1)}`);
    }
  }
  check(`曲がり始め: 長さの 3% だけ引いた 1 回目も、広い側へ曲がる（手足 4 本・どちらの側でも届く ${n} 回）`, n > 200 && bad.length === 0, bad.slice(0, 4).join(' | '));

  // ピンの鎖: 腰をゆっくり下げる間に、ひざの向きが入れ替わらない（前は、横向きと斜めの SD で、逆へ少し反ってから入れ替わった）
  const knee: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    const c = still(t); const J = jointWorld(c, t, rest, 0); const L = dist(J.legUpperL, J.footL); const last: Record<string, number> = {};
    let prev: FramePose | undefined;
    for (let i = 1; i <= 24; i++) {
      const out = dragJoint(c, t, rest, 'hip', { x: J.hip.x, y: J.hip.y + (0.1 * L * i) / 24 }, optOf(t, { pins: ['footL', 'footR'], match: 0, ...(prev ? { prev } : {}) }));
      const w = jointWorld(c, t, out, 0);
      for (const f of ['footL', 'footR']) { const b = bendOf(w, f); if (Math.abs(b) < 0.5) continue; const s = Math.sign(b); if (last[f] && last[f] !== s) knee.push(`${t.id} ${f} ${i} 回目`); last[f] = s; }
      prev = out;
    }
    for (const f of ['footL', 'footR']) if (last[f] !== wideSide(t, f)) knee.push(`${t.id} ${f} 終わりの向き`);
  }
  check('曲がり始め: 腰をゆっくり下げても、ピンの足のひざは広い側へ曲がったまま（全部の素体）', knee.length === 0, knee.slice(0, 4).join(' | '));

  // 手を届かない所まで引いて伸び切ると、どちらへ曲がっていたかが直前の形に残らない。そこから戻しても、引き始めと同じ側へ曲がる
  // （前は、戻す時に手がどちら回りに動いたかで決まり、反対へ曲がる事があった）。引き始めがほぼ真っすぐなら広い側・曲がっていればその側・可動域が無ければ今の側
  const back: string[] = []; let returns = 0;
  for (const t of BUILTIN_TEMPLATES) for (const tip of TIPS) {
    const c = still(t); const [up, lo] = CHAIN[tip]; const A = c.joints[up]; const L = dist(A, c.joints[lo]) + dist(c.joints[lo], c.joints[tip]);
    const range = limitsFor(t)[lo]; const wide = wideSide(t, tip);
    const at = (r: number, deg: number): Vec2 => ({ x: A.x + Math.cos((deg * Math.PI) / 180) * r * L, y: A.y + Math.sin((deg * Math.PI) / 180) * r * L });
    for (const b of [0, 40 * wide, -40 * wide]) {
      const rot = b ? b - bendOf(c.joints, tip) : 0; if (rot < range[0] || rot > range[1]) continue;
      const p0: FramePose = { bones: { [lo]: { ...REST_BONE, rot } }, slots: {} }; const b0 = bendOf(jointWorld(c, t, p0, 0), tip);
      for (const free of [false, true]) for (let deg = 0; deg < 360; deg += 60) for (const by of [-8, 8]) {
        const home = at(0.9, deg + by); if (!free && (!canReach(c, t, tip, home, 1) || !canReach(c, t, tip, home, -1))) continue;
        const opt = free ? noLimit({ match: 0 }) : optOf(t, { match: 0 }); let prev = dragJoint(c, t, p0, tip, at(1.2, deg), opt);
        for (let i = 0; i < 2; i++) prev = dragJoint(c, t, p0, tip, at(1.2, deg), { ...opt, prev });
        if (Math.abs(bendOf(jointWorld(c, t, prev, 0), tip)) > 0.9) continue; // 上か下の骨が端で、伸び切れない向き
        const w = jointWorld(c, t, dragJoint(c, t, p0, tip, home, { ...opt, prev }), 0); returns++;
        if (dist(w[tip], home) > 0.5 || Math.sign(bendOf(w, tip)) !== (!free && Math.abs(b0) < 10 ? wide : Math.sign(b0))) back.push(`${t.id} ${tip} 引き始め ${b0.toFixed(0)}度 向き${deg}${by > 0 ? '+' : ''}${by}度${free ? ' 可動域なし' : ''} → ${bendOf(w, tip).toFixed(1)}`);
      }
    }
  }
  check(`曲がり始め: 届かない所まで引いて伸び切ってから戻しても、引き始めと同じ側へ曲がる（手足 4 本・${returns} 回）`, returns > 1000 && back.length === 0, back.slice(0, 4).join(' | '));
  const stand: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    const c = still(t); const J = c.joints; const L = dist(J.legUpperL, J.footL);
    for (const dx of [-0.05, 0.05]) {
      let prev: FramePose | undefined;
      const hipTo = (x: number, y: number): Record<string, Vec2> => { prev = dragJoint(c, t, rest, 'hip', { x: J.hip.x + x * L, y: J.hip.y + y * L }, optOf(t, { pins: ['footL', 'footR'], match: 0, ...(prev ? { prev } : {}) })); return jointWorld(c, t, prev, 0); };
      const up = [-0.06, -0.12, -0.2, -0.2, -0.2].map((y) => hipTo(0, y))[4];
      const down = Array.from({ length: 80 }, (_, i) => hipTo((dx * (i + 1)) / 80, -0.041 + (0.1 * (i + 1)) / 80)); // 少しずつ横へ寄りながら下げる
      for (const f of ['footL', 'footR']) {
        const b0 = bendOf(J, f); const [lo, hi] = limitsFor(t)[CHAIN[f][1]]; const want = Math.abs(b0) < 10 ? wideSide(t, f) : Math.sign(b0);
        if (-b0 >= lo && -b0 <= hi && Math.abs(bendOf(up, f)) > 1) stand.push(`${t.id} ${f} 伸び切らない ${bendOf(up, f).toFixed(1)}`); // 真っすぐが可動域に入らない脚（横向きの獣人）は、伸び切らないのが正しい
        const i = down.findIndex((w) => Math.abs(bendOf(w, f)) > 1 && Math.sign(bendOf(w, f)) !== want);
        if (i >= 0) stand.push(`${t.id} ${f} 横 ${dx} ${i + 1} 回目 ${bendOf(down[i], f).toFixed(1)}`);
        if (Math.abs(bendOf(down[79], f)) < 20) stand.push(`${t.id} ${f} 横 ${dx} 終わりの曲がり ${bendOf(down[79], f).toFixed(1)}`);
      }
    }
  }
  check('曲がり始め: 腰を持ち上げて脚が伸び切ってから下げる間、ピンの足のひざは引き始めと同じ側へ曲がる（全部の素体・左右へ寄りながら 80 段）', stand.length === 0, stand.slice(0, 4).join(' | '));

  // 触っていない足のひざは、胸を引いただけでは反対側へ跳ばない（狭い側へ少し曲がっていても、そのまま。引く量は、狭い側の可動域で足が届く 0.5px）
  const hop: string[] = [];
  for (const t of BUILTIN_TEMPLATES) for (const f of ['footL', 'footR']) for (const dx of [-0.5, 0.5]) {
    const c = withBend(still(t), f, -6 * wideSide(t, f)); const at = c.joints.chest;
    const b = bendOf(jointWorld(c, t, dragJoint(c, t, rest, 'chest', { x: at.x + dx, y: at.y }, optOf(t, { pins: [f], match: 0 })), 0), f);
    if (Math.abs(b) > 0.5 && Math.sign(b) === wideSide(t, f)) hop.push(`${t.id} ${f} ${b.toFixed(1)}`);
  }
  check('曲がり始め: 胸を引いただけでは、ピンの足のひざは反対側へ跳ばない（全部の素体）', hop.length === 0, hop.slice(0, 4).join(' | '));
  // 胸・首を引いていって、ピンの手足が引き始めより深く曲がる時は、自然な側へ移る。前は、狭い側へわずかに曲がった手足がそのまま逆へ反っていき（斜めの SD のひざ 16 度・ひじ 94 度、斜めのひじ 63 度）、
  // 可動域の端でいっぺんに跳んだ（37 度・190 度）。足のピンは初めから付いているので、斜めの SD は胸を引くだけで起きていた
  const arch: string[] = [];
  for (const t of BUILTIN_TEMPLATES) for (const [grab, axis] of [['chest', 'hip'], ['neck', 'chest']] as const) for (const dir of [1, -1]) {
    const c = still(t); const J = c.joints; const pins = TIPS.filter((f) => grab === 'chest' || f.startsWith('hand')); const r = dist(J[axis], J[grab]);
    const last = Object.fromEntries(pins.map((f) => [f, bendOf(J, f)])); const turns = Object.fromEntries(pins.map((f) => [f, 0])); let prev: FramePose | undefined;
    for (let d = 2; d <= 30; d += 2) {
      const a = ((angleOf(J[axis], J[grab]) + dir * d) * Math.PI) / 180;
      prev = dragJoint(c, t, rest, grab, { x: J[axis].x + Math.cos(a) * r, y: J[axis].y + Math.sin(a) * r }, optOf(t, { pins, match: 0, ...(prev ? { prev } : {}) }));
      const w = jointWorld(c, t, prev, 0);
      for (const f of pins) {
        const b = bendOf(w, f); const b0 = bendOf(J, f); const where = `${t.id} ${grab} ${dir * d}度 ${f} ${last[f].toFixed(1)} → ${b.toFixed(1)}`;
        if (Math.sign(b) !== wideSide(t, f) && Math.abs(b) > (Math.sign(b0) === wideSide(t, f) ? 1 : Math.abs(b0) + 5)) arch.push(`${where} 逆へ反る`);
        if (Math.abs(b) >= 1 && Math.sign(b) !== Math.sign(last[f]) && ++turns[f] > 1) arch.push(`${where} 行き来する`);
        last[f] = b;
      }
    }
  }
  check('曲がり始め: 胸・首を引いていくと、ピンの手足は自然な側へ曲がる（逆へ反っていかない・側が替わるのは 1 回まで。全部の素体・両向き）', arch.length === 0, arch.slice(0, 4).join(' | '));
  // 上の骨が可動域の端で、広い側の解だけが少し外れて深く曲がる姿勢（パンチの奥の脚）。外れが 0.5px までなら広い側のまま
  const punch = sampleAnimation(anim('punch'), anim('punch').duration * 0.4); const hipAt = jointWorld(still(sd), sd, punch, 0).hip;
  const low = jointWorld(still(sd), sd, dragJoint(still(sd), sd, punch, 'hip', { x: hipAt.x, y: hipAt.y + 1.2 }, { limits: widenLimits(limitsFor(sd), punch), pins: ['footL', 'footR'], match: 0 }), 0);
  check('曲がり始め: 広い側の解が少し外れる姿勢でも、広い側を先に選ぶ（斜めの SD・パンチの奥の脚）', bendOf(low, 'footR') > 10, bendOf(low, 'footR').toFixed(1));

  // 1 回の動きが大きい引き（速いドラッグ）。曲がりの残った直前（prev）から、向きも遠さも変わる所へ 1 回で引いても、今の側で届く間は、その側のまま。
  // 前は rot の近さだけで選んでいたので、浅い曲がりから引くと反対側の解の方が近くなって入れ替わった（この引き方で、可動域ありが 1,312 回中 140 回・可動域なしが 880 回中 378 回）。
  // 巻いた後 = 可動域なしで、上の骨を 1 周・下の骨を逆へ 2 周回した続き。形も、rot の表し方も、直前の続きになる
  const FAST = { あり: { limits: true, wound: 0, turns: [-75, -45, -15, 15, 45, 75], fars: [0.6, 0.85] }, なし: { limits: false, wound: 0, turns: [-60, -20, 20, 60], fars: [0.7] }, 'なし・巻いた後': { limits: false, wound: 360, turns: [-60, -20, 20, 60], fars: [0.7] } };
  for (const [tag, o] of Object.entries(FAST)) {
    const flip: string[] = []; let pulls = 0;
    for (const t of BUILTIN_TEMPLATES) for (const tip of TIPS) for (const held of [-20, -6, -2, 2, 6, 20]) {
      const c = still(t); const J = c.joints; const [up, lo] = CHAIN[tip]; const L = dist(J[up], J[lo]) + dist(J[lo], J[tip]); const [low, high] = limitsFor(t)[lo];
      const bent = held - bendOf(J, tip); if (bent < low || bent > high) continue;
      const prev: FramePose = { bones: { [up]: { ...REST_BONE, rot: o.wound }, [lo]: { ...REST_BONE, rot: bent - 2 * o.wound } }, slots: {} };
      const a0 = angleOf(J[up], jointWorld(c, t, prev, 0)[tip]);
      for (const turn of o.turns) for (const far of o.fars) {
        const a = ((a0 + turn) * Math.PI) / 180; const g = { x: J[up].x + Math.cos(a) * far * L, y: J[up].y + Math.sin(a) * far * L };
        if (o.limits && !canReach(c, t, tip, g, Math.sign(held))) continue;
        const out = dragJoint(c, t, rest, tip, g, { ...(o.limits ? optOf(t) : noLimit()), match: 0, prev }); const w = jointWorld(c, t, out, 0); pulls++;
        const jump = Math.max(Math.abs(bp(out, up).rot - o.wound), Math.abs(bp(out, lo).rot - bent + 2 * o.wound));
        if (dist(w[tip], g) > 0.5 || Math.sign(bendOf(w, tip)) !== Math.sign(held) || jump > 180) flip.push(`${t.id} ${tip} ${held}度から${turn}度回す → ${bendOf(w, tip).toFixed(1)}（rot の動き ${jump.toFixed(0)}）`);
      }
    }
    check(`速く引く（可動域${tag}）: 曲がりの残った所から 1 回で大きく引いても、今の側で届く間は入れ替わらない（手足 4 本・${pulls} 回・入れ替わり ${flip.length} 回）`, pulls > 800 && flip.length === 0, flip.slice(0, 4).join(' | '));
  }
  // 可動域が無ければ、深く曲げた手を肩の向こうへ引くと、折りたたんだ所（180 度）を越えて続く。これは入れ替わりではない（曲がりの符号だけを見て今の側に留めると、上の骨が大きく回って跳ぶ）
  const through: string[] = [];
  for (const t of BUILTIN_TEMPLATES) for (const tip of TIPS) for (const s of [1, -1]) {
    const c = still(t); const [up, lo] = CHAIN[tip]; const at = (bend: number): FramePose => ({ bones: { [lo]: { ...REST_BONE, rot: s * bend - bendOf(c.joints, tip) } }, slots: {} });
    const out = dragJoint(c, t, rest, tip, jointWorld(c, t, at(200), 0)[tip], noLimit({ match: 0, prev: at(160) }));
    if (Math.abs(bp(out, up).rot) > 0.1 || Math.abs(bp(out, lo).rot - bp(at(200), lo).rot) > 0.1) through.push(`${t.id} ${tip} 上 ${bp(out, up).rot.toFixed(1)} 下 ${bp(out, lo).rot.toFixed(1)}`);
  }
  check('速く引く（可動域なし）: 深く曲げた手足を付け根の向こうへ引くと、折りたたんだ所を越えて続き、上の骨は跳ばない（全部の素体・手足 4 本・両側）', through.length === 0, through.slice(0, 4).join(' | '));

  // 決まりが効かない時: 可動域が無い・左右がほぼ同じ広さ・曲がった prev がある → 今（prev）の曲がりの側のまま
  const J = still(sd).joints; const pull = { x: J.handL.x + 4, y: J.handL.y - 12 };
  const sideWith = (o: Partial<PoseEditOptions>): number => Math.sign(bendOf(jointWorld(still(sd), sd, dragJoint(still(sd), sd, rest, 'handL', pull, optOf(sd, { match: 0, ...o })), 0), 'handL'));
  const lim = limitsFor(sd); const prevOut: FramePose = { bones: { armUpperL: { ...REST_BONE, rot: -14 }, armLowerL: { ...REST_BONE, rot: 45 } }, slots: {} };
  check('曲がり始め: 可動域が無い・左右の差が 10 度まで・曲がった prev がある時は、今（prev）の側のまま', bendOf(J, 'handL') > 0 && sideWith({}) === -1
    && sideWith({ limits: null }) === 1 && sideWith({ limits: { ...lim, armLowerL: [-100, 90] } }) === 1 && sideWith({ limits: { ...lim, armLowerL: [-101, 90] } }) === -1 && sideWith({ prev: prevOut }) === 1);

  // 曲がりが 10 度以上ある姿勢からの引きは、この決まりを入れる前のコードの結果と同じ（値は前のコードで取った物。狭い側へ 10 度を少し超えた姿勢も、その側のまま）
  const FIXED: [string, string, number, number, number, number, number, number][] = [
    // 素体, 先, 上の骨の rot, 下の骨の rot, 引く量 x, y → 上の骨, 下の骨
    ['front-standard', 'handL', 0, 12.5, 6, -40, -22.953950348, 61.995725345],
    ['front-standard', 'handL', 30, -60, 40, -30, 30.794080094, -80.543327978],
    ['front-standard', 'handR', -20, 60, -50, -60, -20.14035613, 90.844946961],
    ['front-standard', 'footL', 10, -30, 5, -40, 24.326588338, -63.313432662],
    ['front-sd', 'handR', 0, -18, -4, -12, 21.55554853, -68.146272565],
    ['front-sd', 'handL', 20, -12, 10, -14, 43.360640651, -66.035109327],
    ['side-standard', 'handR', -20, -40, 40, -40, -32.238637979, -37.830403699],
    ['side-standard', 'footR', -30, 30, 20, -30, -44.811853145, 50.413764207],
    ['quarter-standard', 'handR', -30, 90, -30, 20, -16.670015628, 75.33863269],
    ['quarter-standard', 'footR', -10, 25, 20, -30, -27.174283132, 53.719487212],
    ['quarter-sd', 'handL', 0, 6.5, 2, -12, -18.34352766, 52.786050419],
    ['quarter-sd', 'handL', 0, -14.5, 6, -14, 21.805076246, -67.913651272],
    ['quarter-sd', 'handR', 0, -8.5, -4, -14, 20.837622613, -60.875361815],
    ['quarter-sd', 'handR', 0, 30, -20, -20, -9.486675115, 82.824741454],
    ['quarter-sd', 'footL', 0, 13, 6, -16, -28.617625967, 62.808280507],
    ['beast-front', 'handL', 0, 40, 20, -20, -16.538987345, 70.126005767],
    ['beast-sd', 'handL', 0, 0, 4, -12, 24.41876485, -50.698772218],
    ['beast-side', 'footL', 0, 10, 10, -20, -16.344280615, 40.763356983],
    ['quad-standard', 'handR', 0, 0, 10, -20, 15.269819144, -38.957415214],
    ['quad-sd', 'footR', 0, 0, 8, -12, -21.166858853, 32.289905447],
  ];
  const off: string[] = [];
  for (const [id, tip, up0, lo0, dx, dy, up1, lo1] of FIXED) {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!; const c = still(t); const [up, lo] = CHAIN[tip];
    const p0: FramePose = { bones: { [up]: { ...REST_BONE, rot: up0 }, [lo]: { ...REST_BONE, rot: lo0 } }, slots: {} };
    const w = jointWorld(c, t, p0, 0);
    if (Math.abs(bendOf(w, tip)) < 10) off.push(`${id} ${tip} 曲がりが 10 度未満`);
    const out = dragJoint(c, t, p0, tip, { x: w[tip].x + dx, y: w[tip].y + dy }, optOf(t, { match: 0 }));
    if (Math.abs(bp(out, up).rot - up1) > 1e-7 || Math.abs(bp(out, lo).rot - lo1) > 1e-7) off.push(`${id} ${tip} ${bp(out, up).rot.toFixed(3)},${bp(out, lo).rot.toFixed(3)}（前 ${up1.toFixed(3)},${lo1.toFixed(3)}）`);
  }
  for (const [id, a, b, want] of [['front-standard', 20, -40, [24.863108454, -48.585552035, -23.543121827, 48.898992435]], ['quarter-sd', -20, 40, [-28.035150146, 59.417964541, -30.300391156, 62.072629509]]] as const) {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!; const c = still(t); const m = t.view === 'front' ? -1 : 1; const r = (rot: number) => ({ ...REST_BONE, rot });
    const p0: FramePose = { bones: { legUpperL: r(a), legLowerL: r(b), legUpperR: r(m * a), legLowerR: r(m * b) }, slots: {} };
    const w = jointWorld(c, t, p0, 0); const out = dragJoint(c, t, p0, 'hip', { x: w.hip.x + 4, y: w.hip.y + 10 }, optOf(t, { pins: ['footL', 'footR'], match: 0 }));
    ['legUpperL', 'legLowerL', 'legUpperR', 'legLowerR'].forEach((x, i) => { if (Math.abs(bp(out, x).rot - want[i]) > 1e-7) off.push(`${id} ピン ${x} ${bp(out, x).rot.toFixed(3)}（前 ${want[i].toFixed(3)}）`); });
  }
  check(`曲がり始め: 曲がりが 10 度以上ある姿勢からの引きは、前と同じ値（${FIXED.length} 通り・ピン 2 通り）`, off.length === 0, off.slice(0, 4).join(' | '));
}

// ---- 縦横で違う倍率（sx・sy）の入った姿勢（しゃがむ・構え・吹き飛ぶ など）を引く ----
// 上の骨か、その親に倍率が入っていると、画面で測った骨の長さが、骨を回すたびに変わる。画面の長さで解くと、届く所でも最大 34 画素外れた（しゃがんだ足を引くと、カーソルから離れる）
{
  /**
   * 可動域の中で、先を g へいちばん近づけた時の外れ（px）。エンジンを使わない総当たり: 下の骨を 0.05 度ずつ振り、上の骨は g の方へ向けて可動域で切る
   * （上の骨の親の座標で見ると、上の骨を回すのは形を変えない回転なので、向きはその座標で決まる）。
   */
  const closest = (c: RigCharacter, t: RigTemplate, pose: FramePose, tip: string, g: Vec2, lim: JointLimits | null): number => {
    const [up, lo] = CHAIN[tip]; const D = solveBones(c, t, pose, { match: 0 }); const at = (b: string): Vec2 => applyMat(D[b], c.joints[b]); const A = at(up);
    const P = D[boneDef(up)!.parent!]; const lin: Mat = [P[0], P[1], P[2], P[3], 0, 0]; const back = invert(lin); const local = (p: Vec2): Vec2 => applyMat(back, { x: p.x - A.x, y: p.y - A.y });
    const w = local(g); const k = applyMat(invert(D[up]), at(lo)); const f = applyMat(invert(D[up]), at(tip)); const turnBy = (v: Vec2, deg: number): Vec2 => { const r = (deg * Math.PI) / 180; return { x: v.x * Math.cos(r) - v.y * Math.sin(r), y: v.x * Math.sin(r) + v.y * Math.cos(r) }; };
    const rl = bp(pose, lo).rot; const ru = bp(pose, up).rot; const [min, max] = lim?.[lo] ?? [rl - 180, rl + 180]; const [umin, umax] = lim?.[up] ?? [-Infinity, Infinity];
    let best = Infinity;
    for (let b = min; b <= max + 1e-9; b += 0.05) {
      const arm = turnBy({ x: f.x - k.x, y: f.y - k.y }, b - rl); const v = local(applyMat(D[up], { x: k.x + arm.x, y: k.y + arm.y }));
      for (const q of [-360, 0, 360]) { const e = turnBy(v, Math.min(umax, Math.max(umin, ru + normDeg(angleOf({ x: 0, y: 0 }, w) - angleOf({ x: 0, y: 0 }, v)) + q)) - ru); const m = applyMat(lin, { x: e.x - w.x, y: e.y - w.y }); best = Math.min(best, Math.hypot(m.x, m.y)); }
    }
    return best;
  };
  const uneven = (p: FramePose, tip: string): boolean => ['root', 'hip', 'chest', CHAIN[tip][0]].some((b) => Math.abs(bp(p, b).sx - bp(p, b).sy) > 1e-9);
  /** rot のほか（大きさ・位置・ほかの骨・差し替え）が変わっていない。 */
  const onlyRots = (a: FramePose, b: FramePose, bones: readonly string[]): boolean => JSON.stringify(a.slots) === JSON.stringify(b.slots)
    && [...new Set([...Object.keys(a.bones), ...Object.keys(b.bones)])].every((id) => { const p = bp(a, id); const q = bp(b, id); return p.sx === q.sx && p.sy === q.sy && p.tx === q.tx && p.ty === q.ty && (p.rot === q.rot || bones.includes(id)); });
  const miss: string[] = []; const other: string[] = []; const pinned: string[] = []; const back: string[] = []; const away: string[] = []; const jumped: string[] = [];
  let pulls = 0; let worst = 0; let hips = 0; let slips = 0; let turns = 0; let tops = 0; let walked = 0; const used = new Set<string>();
  for (const t of BUILTIN_TEMPLATES) for (const a of PRESET_ANIMATIONS) {
    if (a.family !== t.family || !a.views.includes(t.view) || !a.tracks.some((x) => x.prop === 'sx' || x.prop === 'sy')) continue;
    const c = puppet(t); const p0 = sampleAnimation(a, a.duration * 0.4); const lim = widenLimits(limitsFor(t), p0); const w0 = jointWorld(c, t, p0, 0); const name = `${t.id}/${a.id}`;
    for (const tip of TIPS) {
      if (!uneven(p0, tip)) continue;
      used.add(a.id); const [up, lo] = CHAIN[tip];
      // 届く所: 上の骨と下の骨を可動域の中で少し回した時に、先が来る所（4〜20 画素くらい）。1 回で引く・4 歩に分けて prev をつないで引く
      for (const [du, dl] of [[0, -9], [0, 9], [5, -14], [-5, 14]] as const) for (const limits of [lim, null]) {
        const g = jointWorld(c, t, rotateBone(rotateBone(p0, up, du, limits), lo, dl, limits), 0)[tip];
        const one = dragJoint(c, t, p0, tip, g, { limits, pins: [], match: 0 }); let prev = p0;
        for (let i = 1; i <= 4; i++) prev = dragJoint(c, t, p0, tip, { x: w0[tip].x + ((g.x - w0[tip].x) * i) / 4, y: w0[tip].y + ((g.y - w0[tip].y) * i) / 4 }, { limits, pins: [], match: 0, ...(i > 1 ? { prev } : {}) });
        for (const [how, out] of [['1 回', one], ['4 歩', prev]] as const) {
          const e = dist(jointWorld(c, t, out, 0)[tip], g); pulls++; worst = Math.max(worst, e);
          if (!(e <= 0.5)) miss.push(`${name}.${tip} ${how} ${e.toFixed(1)}px`);
          if (!onlyRots(p0, out, [up, lo, ...(/^foot/.test(tip) ? [tip] : [])]) || (limits && inLimits(out, limits).length)) other.push(`${name}.${tip} ${how}`);
        }
      }
      const far = (k: number): Vec2 => ({ x: w0[up].x + (w0[tip].x - w0[up].x) * k, y: w0[up].y + (w0[tip].y - w0[up].y) * k });
      const pull = (g: Vec2, limits: JointLimits | null, prev?: FramePose): FramePose => dragJoint(c, t, p0, tip, g, { limits, pins: [], match: 0, ...(prev ? { prev } : {}) });
      const long = dist(w0[up], w0[lo]) + dist(w0[lo], w0[tip]); const full = long / Math.max(dist(w0[up], w0[tip]), 0.05 * long); // far(full) = 真っすぐ伸ばした長さの所
      // 可動域あり: 伸び切るまで引いてから少し戻すと、下の骨は、掴んだ時の角度の方へ回り始める（その間に届く形があるのに反対へ回ると、可動域の端で行き止まりになって、後で跳ぶ）
      const top = pull(far(1.6 * full), lim, pull(far(1.2 * full), lim)); const r0 = bp(p0, lo).rot; const r1 = bp(top, lo).rot;
      if (Math.abs(r0 - r1) > 15) {
        const g = far(dist(jointWorld(c, t, top, 0)[tip], w0[up]) / dist(w0[tip], w0[up]) - 0.03 * full); const r2 = bp(pull(g, lim, top), lo).rot; tops++;
        if ((r2 - r1) * (r0 - r1) < 0 && closest(c, t, p0, tip, g, { [up]: lim[up], [lo]: [Math.min(r0, r1), Math.max(r0, r1)] }) < 0.3) away.push(`${name}.${tip} ${r1.toFixed(0)}→${r2.toFixed(0)}（掴んだ時 ${r0.toFixed(0)}）`);
      }
      // 伸ばし切った所から、少しずつ内側へ引く: 直前の形のすぐ近く（2 本とも 12 度以内）に届く形があるのに、25 度より大きく跳ばない（頭身の低い素体は、いちばん伸びる所が真っすぐな所から大きくずれるので、途中で真っすぐを通り抜ける）
      if (/-sd$/.test(t.id)) for (const limits of [lim, null]) {
        let was = pull(far(1.3 * full), limits); let ok = false;
        for (let q = 1.44; q > 0.35; q -= 0.02) {
          const g = far(q * full); const now = pull(g, limits, was); const hit = dist(jointWorld(c, t, now, 0)[tip], g) < 0.5; walked++;
          const near = (b: string): [number, number] => { const r = bp(was, b).rot; const l = limits?.[b] ?? [-Infinity, Infinity]; return [Math.max(l[0], r - 12), Math.min(l[1], r + 12)]; };
          if (ok && hit && [up, lo].some((b) => Math.abs(bp(now, b).rot - bp(was, b).rot) > 25) && closest(c, t, was, tip, g, { [up]: near(up), [lo]: near(lo) }) < 0.3) jumped.push(`${name}.${tip} ${bp(was, lo).rot.toFixed(0)}→${bp(now, lo).rot.toFixed(0)}`);
          was = now; ok = hit;
        }
      }
      // 届かない所まで引いてから、元の所へ戻す: 掴んだ時の形に戻る（同じ側に、同じ長さになる曲がりが 2 つある）。真っすぐに近い手足（自然な側へ移る）・4 倍でもまだ届く手足（折りたたんである）・途中で反対の側の方が長く届いて入れ替わった物は除く
      if (Math.abs(bendOf(w0, tip)) < 10) continue;
      let last: FramePose | undefined; let stayed = true;
      for (const k of [1.05, 1.2, 1.6, 2.4, 4, 2.4, 1.6, 1.2, 1.05, 1.02, 1]) { last = dragJoint(c, t, p0, tip, far(k), { limits: null, pins: [], match: 0, ...(last ? { prev: last } : {}) }); const w = jointWorld(c, t, last, 0); if (bendOf(w, tip) * bendOf(w0, tip) < 0 || (k === 4 && dist(w[tip], far(k)) < 1)) stayed = false; }
      if (!stayed) continue;
      turns++; if (Math.abs(bp(last!, lo).rot - bp(p0, lo).rot) > 0.5 || Math.abs(bp(last!, up).rot - bp(p0, up).rot) > 0.5) back.push(`${name}.${tip} 下 ${bp(p0, lo).rot.toFixed(1)}→${bp(last!, lo).rot.toFixed(1)}`);
    }
    // 腰を動かした時の、ピンの足・手: 可動域の中で届くなら 0.5px 以内
    for (const [dx, dy] of [[0, 6], [5, -3], [-8, 2]] as const) {
      const out = dragJoint(c, t, p0, 'hip', { x: w0.hip.x + dx, y: w0.hip.y + dy }, { limits: lim, pins: TIPS, match: 0 }); const w = jointWorld(c, t, out, 0);
      for (const tip of TIPS) {
        if (!uneven(p0, tip)) continue;
        const e = dist(w[tip], w0[tip]); hips++;
        if (e > 0.5) { slips++; const can = closest(c, t, out, tip, w0[tip], lim); if (can < e - 0.5) pinned.push(`${name}.${tip} ${e.toFixed(1)}px（${can.toFixed(1)}px まで届く）`); }
      }
    }
  }
  check(`倍率のある姿勢: 届く所へ引くと、手足の先が 0.5px 以内（組み込みの動き ${used.size} 本の途中・手足 4 本・${pulls} 回・最悪 ${worst.toFixed(3)}px・外れ ${miss.length} 回）`, used.size >= 35 && pulls > 10000 && miss.length === 0, miss.slice(0, 4).join(' | '));
  check('倍率のある姿勢: 変わるのは引いた手足の rot だけ（大きさ・位置・ほかの骨はそのまま）・可動域から出ない', other.length === 0, other.slice(0, 4).join(' | '));
  check(`倍率のある姿勢: 届かない所まで引いてから戻すと、掴んだ時の形に戻る（${turns} 回・戻らない ${back.length} 回）`, turns > 300 && back.length === 0, back.slice(0, 4).join(' | '));
  check(`倍率のある姿勢: 可動域ありで、伸び切るまで引いてから戻すと、掴んだ時の形の方へ曲がり始める（${tops} 通り・反対へ ${away.length} 通り）`, tops > 250 && away.length === 0, away.slice(0, 4).join(' | '));
  check(`倍率のある姿勢: 少しずつ引いて真っすぐを通り抜けても、続きの形があるのに跳ばない（${walked} 歩・跳んだ ${jumped.length} 回）`, walked > 30000 && jumped.length === 0, jumped.slice(0, 4).join(' | '));
  check(`倍率のある姿勢: 腰を動かしても、届くピンの足・手はずれない（${hips} 回。可動域の中では届かない物 ${slips - pinned.length} 回）`, hips > 2000 && pinned.length === 0, pinned.slice(0, 4).join(' | '));
}

// ---- 可動域の外まで、逆の側へ曲がったひじ・ひざ（しゃがみ・お手上げ・手招き・拍手 など）を引く ----
// 端が今の角度ちょうどだと、1 画素引いて少し深く曲げたいだけで、可動域に入る反対側の形へ折れ替わる（斜めのしゃがみの手前のひざが -38 → +33 度・手招きのひじが -161 → +167 度）
{
  const PINS = ['footL', 'footR'];
  const poses = (ids: readonly string[], who: RegExp, at: readonly number[] = [0.1, 0.35, 0.6, 0.85]): [RigTemplate, RigCharacter, string, FramePose][] => BUILTIN_TEMPLATES.filter((t) => who.test(t.id)).flatMap((t) => ids.map(anim).filter((a) => a.family === t.family && a.views.includes(t.view)).flatMap((a) => at.map((k): [RigTemplate, RigCharacter, string, FramePose] => [t, puppet(t, 1), `${t.id}/${a.id} ${k}`, sampleAnimation(a, a.duration * k)])));
  /** 掴んだ時の曲がり（度）。エンジンと同じく、上の骨の局所の座標で測る（倍率が掛かっていると、画面の上の曲がりとは少し違う）。 */
  const bentBy = (t: RigTemplate, c: RigCharacter, p: FramePose, tip: string): number => {
    const D = solveBones(c, t, p, { match: c.poseMatch }); const w = jointWorld(c, t, p, c.poseMatch); const [up, lo] = CHAIN[tip]; const m = invert([D[up][0], D[up][1], D[up][2], D[up][3], 0, 0])!;
    return normDeg(angleOf(applyMat(m, w[lo]), applyMat(m, w[tip])) - angleOf(applyMat(m, w[up]), applyMat(m, w[lo])));
  };
  /** grab を 8 方向へ 1 画素ずつ far 画素まで引いて、ひじ・ひざが可動域の外に在る手足（曲がり 10 度以上）の関節が、1 画素で 20 度より大きく動いた所を数える（舞台と同じく、広げるのは掴んだ時の 1 回・前の結果を prev で渡す・両足がピン）。 */
  const walk = (list: ReturnType<typeof poses>, grabs: readonly string[], far: number): { pulls: number; bad: string[] } => {
    const bad: string[] = []; let pulls = 0;
    for (const [t, c, name, p0] of list) {
      const base = limitsFor(t); const limits = widenLimits(base, p0); const w = jointWorld(c, t, p0, c.poseMatch);
      for (const grab of grabs) {
        const bones = (grab === 'hip' ? PINS : [grab]).filter((x) => limits[CHAIN[x][1]] !== base[CHAIN[x][1]] && Math.abs(bentBy(t, c, p0, x)) >= 10).flatMap((x) => [...CHAIN[x], x]);
        if (!bones.length) continue;
        for (let d = 0; d < 8; d++) {
          let was = p0;
          for (let s = 1; s <= far; s++) {
            const g = { x: w[grab].x + Math.cos((d * Math.PI) / 4) * s, y: w[grab].y + Math.sin((d * Math.PI) / 4) * s };
            const out = dragJoint(c, t, p0, grab, g, { limits, pins: PINS, match: c.poseMatch, ...(s > 1 ? { prev: was } : {}) }); pulls++;
            for (const b of bones) if (Math.abs(bp(out, b).rot - bp(was, b).rot) > 20) bad.push(`${name} ${grab} ${d * 45} 度へ ${s}px: ${b} ${bp(was, b).rot.toFixed(0)}→${bp(out, b).rot.toFixed(0)}`);
            was = out;
          }
        }
      }
    }
    return { pulls, bad };
  };
  const show = ({ bad }: { bad: string[] }): string => (bad.length ? `${bad.length} 回: ${bad.slice(0, 3).join(' | ')}` : '');
  // しゃがみは、上へ 8 画素から先は今の側では届かなくなって、反対側へ移る（外れの小さい方を採る決まり）ので、6 画素まで
  const squat = walk(poses(['crouch'], /quarter/), ['hip', 'footL'], 6);
  check(`逆へ曲がったひざ: 斜めのしゃがみの途中で、腰・足もとを 1 画素ずつ 6 画素まで引いても、関節が跳ばない（${squat.pulls} 回）`, squat.pulls > 1000 && squat.bad.length === 0, show(squat));
  const legs = walk(poses(['scared', 'punch', 'charge', 'blast'], /quarter/), ['hip', 'footL'], 24);
  check(`逆へ曲がったひざ: 斜めの怖がる・パンチ・ためる・放つの途中で、腰・足もとを 1 画素ずつ 24 画素まで引いても、関節が跳ばない（${legs.pulls} 回）`, legs.pulls > 5000 && legs.bad.length === 0, show(legs));
  // ほぼ真っすぐ（曲がり 10 度未満）なひざは、可動域の端を少し越えていても、端の中に在る時と同じ。逆の側を先まで広げると「広い側」が入れ替わって、腰を下げるほど逆へ折れていった（怖がる・パンチ・放つで、40 画素下げて +59 → -63 度）
  const soft: string[] = []; let softs = 0;
  for (const [t, c, name, p0] of poses(['scared', 'punch', 'blast'], /quarter/, Array.from({ length: 20 }, (_, i) => i / 20))) {
    const limits = widenLimits(limitsFor(t), p0); if (limits.legLowerL === limitsFor(t).legLowerL || Math.abs(bentBy(t, c, p0, 'footL')) >= 10) continue;
    const w = jointWorld(c, t, p0, c.poseMatch);
    for (const [grab, dir] of [['hip', 1], ['footL', -1]] as const) {
      let was: FramePose | undefined;
      for (let s = 1; s <= 40; s++) {
        const out = dragJoint(c, t, p0, grab, { x: w[grab].x, y: w[grab].y + dir * s }, { limits, pins: PINS, match: c.poseMatch, ...(was ? { prev: was } : {}) }); softs++;
        const knee = bp(out, 'legLowerL').rot; const from = was && bp(was, 'legLowerL').rot;
        if (knee < 5 || (from !== undefined && Math.abs(knee - from) > 20)) soft.push(`${name} ${grab} ${s}px: ${bp(p0, 'legLowerL').rot.toFixed(0)} から ${from === undefined ? '' : `${from.toFixed(0)}→`}${knee.toFixed(0)}`);
        was = out;
      }
    }
  }
  check(`逆へ曲がったひざ: ほぼ真っすぐ（曲がり 10 度未満）なら、可動域の外でも、腰を下げる・足もとを上げると自然な側へ曲がっていく（${softs} 回）`, softs > 500 && soft.length === 0, show({ bad: soft }));
  const arms = walk(poses(['talk', 'talk-big', 'shrug', 'surprise', 'beckon', 'taunt', 'quarter-run'], /./), ['handL', 'handR'], 16);
  check(`逆へ曲がったひじ: お手上げ・手招き・驚きなどの途中で、手を 1 画素ずつ 16 画素まで引いても、関節が跳ばない（${arms.pulls} 回）`, arms.pulls > 5000 && arms.bad.length === 0, show(arms));
  const claps = walk(poses(['clap'], /^(front-standard|quarter-)/), ['handL', 'handR'], 1);
  check(`折りたたみ切る所を越えかけたひじ: 拍手の途中で、手を 1 画素引いても、関節が跳ばない（${claps.pulls} 回）`, claps.pulls > 80 && claps.bad.length === 0, show(claps));

  // 広げた範囲: 折れ替わる物だけを広げ、広い側へ出ている物（横向き・けり など）は今の角度ちょうどのまま
  const q = BUILTIN_TEMPLATES.find((x) => x.id === 'quarter-sd')!; const down = sampleAnimation(anim('crouch'), 0.4); const wide = widenLimits(limitsFor(q), down);
  const range = (l: JointLimits, b: string): string => l[b].map((v) => +v.toFixed(3)).join();
  const front = (id: string, k: number): JointLimits => widenLimits(DEFAULT_LIMITS.front, sampleAnimation(anim(id), anim(id).duration * k));
  const got = [range(wide, 'legLowerL'), range(wide, 'legUpperL'), range(wide, 'legLowerR'), range(wide, 'legUpperR'), range(front('shrug', 0.4), 'armLowerL'), range(front('shrug', 0.4), 'armUpperL'), range(front('clap', 0.35), 'armLowerL')];
  check('widenLimits: 逆へ曲がったひざは反対側＋15 度まで（太ももの端も 15 度先）・折りたたみ切れるひじは 195 度まで・ほかは変えない', got.join(' ') === '-120,105 -100,75 -10,105 -100,60 -169,195 -60,170 -195,90', got.join(' '));
  const other = BUILTIN_TEMPLATES.filter((t) => t.view === 'side').flatMap((t) => PRESET_ANIMATIONS.filter((a) => a.family === t.family && a.views.includes('side')).flatMap((a) => [0.2, 0.5, 0.8].filter((k) => { const p = sampleAnimation(a, a.duration * k); return JSON.stringify(widenLimits(limitsFor(t), p)) !== JSON.stringify(coverLimits(limitsFor(t), p)); }).map((k) => `${t.id}/${a.id} ${k}`)));
  check('widenLimits: 横向き・四足は、今の角度ちょうどまで（折れ替わらないので、先へは広げない）', other.length === 0, other.slice(0, 4).join(' | '));
  // 端の印（可動域の弧）は、広げた範囲の端で出る: 掴んだ時の -38 度では出ない
  const turned = (deg: number): string => { const p = rotateBone(down, 'legLowerL', deg, wide); return `${+bp(p, 'legLowerL').rot.toFixed(3)}${limitHits(p, wide, ['legLowerL']).map((h) => h.edge).join()}`; };
  check('可動域の端の印: 広げた範囲の端（-120 度・105 度）で出て、掴んだ時の角度では出ない', [0, -200, 200].map(turned).join(' ') === '-38 -120lo 105hi', [0, -200, 200].map(turned).join(' '));
}

// ---- 可動域を外して、180 度を越えて回す ----
// rot が 180 → -175 と折り返すと、自動のキーで打って再生した時に、残りの 15 度でなく反対回りに 345 度回る
{
  const t = BUILTIN_TEMPLATES[0]; const c = puppet(t);
  /** p0 から、掴んだ関節を付け根のまわりに deg 度まで 10 度ずつ回す（stage.ts と同じく、前の結果を prev で渡す）。 */
  const spin = (p0: FramePose, grab: string, pivot: string, deg: number, size = 1): FramePose[] => {
    const w = jointWorld(c, t, p0, 0); const A = w[pivot]; const r = dist(A, w[grab]) * size; const a0 = angleOf(A, w[grab]); const out: FramePose[] = [];
    for (let d = 10; d <= Math.abs(deg); d += 10) { const a = ((a0 + Math.sign(deg) * d) * Math.PI) / 180; const g = { x: A.x + Math.cos(a) * r, y: A.y + Math.sin(a) * r }; const p = dragJoint(c, t, p0, grab, g, noLimit({ match: 0, ...(out.length ? { prev: out[out.length - 1] } : {}) })); if (dist(jointWorld(c, t, p, 0)[grab], g) > 0.5) lost.push(`${grab} ${d}`); out.push(p); }
    return out;
  };
  const lost: string[] = []; const wrap: string[] = []; const high: string[] = []; const rest: FramePose = { bones: {}, slots: {} };
  const GRAB = [['head', 'neck', 1], ['chest', 'hip', 1], ['armLowerL', 'armUpperL', 1], ['legLowerR', 'legUpperR', 1], ['handR', 'armUpperR', 0.8], ['footL', 'legUpperL', 0.8]] as const;
  for (const [grab, bone, size] of GRAB) for (const dir of [1, -1]) {
    const rots = spin(rest, grab, bone, dir * 6 * 360, size).map((p) => bp(p, bone).rot);
    for (let i = 1; i < 72; i++) if (Math.abs(rots[i] - rots[i - 1] - dir * 10) > 0.01) { wrap.push(`${bone} ${(i + 1) * 10} 度: ${rots[i - 1].toFixed(1)}→${rots[i].toFixed(1)}`); break; }
    if (size === 1 && Math.abs(rots[71] - dir * 720) > 0.01) wrap.push(`${bone} 2 周で ${rots[71].toFixed(1)}`);
    if (rots.some((r) => Math.abs(r) > 1440 + 1e-6)) high.push(`${bone} ${Math.max(...rots.map(Math.abs)).toFixed(0)}`);
  }
  check('可動域なし: 頭・胸・ひじ・ひざ・手・足を続けて 2 周回すと、rot も 180 度で折り返さずに ±720 度まで続く（両回り）', wrap.length === 0, wrap.slice(0, 4).join(' | '));
  check('可動域なし: 6 周回しても rot は ±1440 度まで・見た目はカーソルに付いてくる', high.length === 0 && lost.length === 0, [...high, ...lost].slice(0, 4).join(' | '));
  // 自動のキー: 1 秒の姿勢を引いて、変わった骨に打つ → 再生は、引いた向きに回る
  const keyed = (from: number, at1: number, deg: number): number[] => {
    const a: RigAnimation = { version: 1, builtin: false, id: 'spin', name: '頭を回す', family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: [{ bone: 'neck', prop: 'rot', keys: [{ t: 0, v: from, ease: 'linear' }, { t: 1, v: at1 }] }] };
    const p0 = sampleAnimation(a, 1); const out = spin(p0, 'head', 'neck', deg).at(-1)!; const m = setKeysAt(a, 1, out, changedBones(p0, out));
    return [0, 0.5, 1].map((s) => bp(sampleAnimation(m, s), 'neck').rot);
  };
  const near3 = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  const seen = [keyed(170, 0, 190), keyed(-170, 0, -190), keyed(0, 0, 360), keyed(1430, 1430, 20)];
  check('可動域なし: 0 秒 170 度・1 秒の頭を 190 度まで回して打つ → 再生は 170 → 180 → 190（反対回りに戻らない）・1 周は 0 → 180 → 360・4 周の手前（1430 度）からの続きも戻らない', near3(seen[0], [170, 180, 190]) && near3(seen[1], [-170, -180, -190]) && near3(seen[2], [0, 180, 360]) && near3(seen[3], [1430, 1440, 1450]), seen.map((x) => x.map((v) => v.toFixed(1)).join('→')).join(' ・ '));
}

check('使い回した人形の関節を、エンジンが書き換えていない', puppetJoints() === jointsAtStart);
void applyMat;
console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
