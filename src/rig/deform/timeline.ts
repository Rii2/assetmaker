// 時刻 → 姿勢（プリセット + 呼吸・まばたき + 揺れ）。なめらかな変形のあるキャラクターは、再生も書き出しもここから取る。
// 揺れは 1/120 秒の格子で 1 度だけ計算して覚え、間はまっすぐ混ぜる。どの順で聞いても、何度聞いても同じ姿勢になる。
// 契約は docs/assetmaker/p11-contract.md §5。
import { frameCount, frameTime, sampleAnimation } from '../anim.ts';
import { angleOfMat, breathAndBlink, createAuto, setPeriod } from '../auto.ts';
import { allSlots, boneDef, boneOrder, unitOf } from '../family.ts';
import { applyMat, normDeg } from '../math.ts';
import { applyGround, solveBones } from '../skeleton.ts';
import { REST_BONE } from '../types.ts';
import type { AutoState } from '../auto.ts';
import type { AutoMotion, BoneDef, FramePose, Mat, RigAnimation, RigCharacter, RigTemplate, SlotDef } from '../types.ts';
import { slotGeom } from './items.ts';
import { ChainSim, closeLoop, simulateChain } from './physics.ts';
import { ampOf, followSlot, leadSlot, modeOf, swayTop } from './plan.ts';
import type { SoftSpec } from './plan.ts';

const STEP = 1 / 120;
/** 先に回す秒数。 */
const SETTLE = 3;
/** 接地のずれを先に求める間隔（秒）。 */
const GROUND_STEP = 1 / 30;

export interface MotionTimeline {
  readonly duration: number;
  readonly loop: boolean;
  /** 時刻（秒）の姿勢。loop は折り返し・そうでなければ端で止める。 */
  poseAt(time: number): FramePose;
}

interface SoftTrack { slot: string; n: number; data: Float32Array; amp: number; spec: SoftSpec }
interface BoneTrack { bone: string; data: Float32Array }

interface Job { def: SlotDef; geom: NonNullable<ReturnType<typeof slotGeom>['geom']>; spec: SoftSpec }
/** 揺れの鎖になるスロットと、その鎖が受け持つ骨（硬い揺れを掛けない骨）。 */
function softJobs(c: RigCharacter, t: RigTemplate): { jobs: Job[]; bones: Set<string> } {
  const jobs: Job[] = [];
  const tops = new Set<string>();
  for (const def of allSlots(c)) {
    const ct = c.slots[def.id];
    if (!ct || ct.active < 0 || ct.variants.length === 0 || modeOf(c, def) !== 'soft' || followSlot(c, def)) continue;
    const { geom, spec } = slotGeom(c, t, def, ct.variants[ct.active]);
    if (!geom) continue;
    jobs.push({ def, geom, spec });
    if (boneDef(def.bone)?.sway && !leadSlot(c, def)) tops.add(def.bone);
  }
  return { jobs, bones: new Set(boneOrder().filter((b) => tops.has(b.id) || tops.has(swayTop(b.id) ?? '')).map((b) => b.id)) };
}
/** 揺れの角度に、自動の動きの強さとスロットの強さを掛け、上限へなめらかに寄せる。 */
function limited(v: number, sway: number, amp: number, max: number): number {
  const k = sway * amp; const lim = max * Math.min(2.2, Math.max(1, k));
  return lim * Math.tanh((v * k) / lim);
}

/** 直前に求めた根もとの動き。揺れ方のつまみを動かしている間は、体の動きを計算し直さない。 */
let rootCache: { ids: readonly unknown[]; key: string; mats: Record<string, Mat[]> } | null = null;
function rootMats(ids: readonly unknown[], key: string, make: () => Record<string, Mat[]>): Record<string, Mat[]> {
  if (!rootCache || rootCache.key !== key || rootCache.ids.some((x, i) => x !== ids[i])) rootCache = { ids, key, mats: make() };
  return rootCache.mats;
}

const REST: Pick<RigAnimation, 'version' | 'family' | 'views' | 'tracks' | 'builtin'> = { version: 1, family: 'humanoid', views: ['front', 'side'], tracks: [], builtin: false };

/** a = null は「基準の姿勢 + 自動の動き」を seconds 秒で繰り返す。 */
export function createTimeline(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, m: AutoMotion, opt?: { seed?: number; seconds?: number }): MotionTimeline {
  const seconds = opt?.seconds && opt.seconds > 0 ? opt.seconds : 2;
  const anim: RigAnimation = a ?? { ...REST, id: '', name: '', duration: seconds, loop: true };
  const duration = Number.isFinite(anim.duration) && anim.duration > 0 ? anim.duration : 0;
  const loop = anim.loop && duration > 0;
  const auto = createAuto(opt?.seed ?? 1);
  // まばたきの時刻は 1 度で決める（どの時刻から聞いても同じ）
  const firstBlink = auto.nextBlink;
  setPeriod(auto, Math.max(duration, 1e-6));
  if (!loop) { auto.blinks = []; for (let b = firstBlink, k = 0; b < duration && k < 1000; k++) { auto.blinks.push(b); b += 3.2 + ((k * 7 + 3) % 5) * 0.55; } }

  const wrap = (time: number): number => {
    const x = Number.isFinite(time) ? time : 0;
    if (!(duration > 0)) return 0;
    return loop ? ((x % duration) + duration) % duration : Math.min(duration, Math.max(0, x));
  };
  /** 揺れと接地の前の姿勢。 */
  const base = (time: number): FramePose => {
    const p = a ? sampleAnimation(a, time) : { bones: {}, slots: {} };
    auto.time = time;
    breathAndBlink(auto, c, t, p, m);
    return p;
  };

  const softs: SoftTrack[] = [];
  const bones: BoneTrack[] = [];
  let count = 1; let h = STEP;
  let ready = false;

  /** 揺れを計算する（最初に聞かれたときに 1 度だけ）。 */
  const prepare = (): void => {
    ready = true;
    if (!(m.sway > 0) || !(duration > 0)) return;
    // 揺れる物の一覧
    const { jobs, bones: softBones } = softJobs(c, t);
    const swayBones = boneOrder().filter((b) => b.sway && b.parent && !softBones.has(b.id));
    if (jobs.length === 0 && swayBones.length === 0) return;

    count = Math.max(1, Math.round(duration / STEP));
    h = duration / count;
    const N = loop ? count : count + 1;
    const need = [...new Set<string>([...jobs.map((j) => j.def.bone), ...swayBones.map((b) => b.parent!)])];
    const mats = rootMats([c.joints, c.slots, t, a], JSON.stringify([m, c.poseMatch, need, duration, count, opt?.seed ?? 1]), () => computeMats(need, N));
    simulate(jobs, swayBones, mats);
  };

  /** 揺れ物の付く骨の行列を、格子の時刻ぶん求める。 */
  const computeMats = (need: readonly string[], N: number): Record<string, Mat[]> => {
    const mats: Record<string, Mat[]> = {};
    for (const b of need) mats[b] = [];
    // 接地（倒れるなど）で体が上下する分も、根もとの動きに入れる
    let dyAt: ((time: number) => number) | null = null;
    if (anim.ground === 'lock') {
      const gn = Math.max(1, Math.ceil(duration / GROUND_STEP));
      const dy = Array.from({ length: gn + 1 }, (_, i) => {
        const p = base((duration * i) / gn);
        const g = applyGround(c, t, { bones: p.bones, slots: p.slots });
        return ((g.bones.root ?? REST_BONE).ty - (p.bones.root ?? REST_BONE).ty) * unitOf(c.joints);
      });
      dyAt = (time) => { const u = (time / duration) * gn; const i = Math.min(gn - 1, Math.floor(u)); return dy[i] + (dy[i + 1] - dy[i]) * (u - i); };
    }
    for (let q = 0; q < N; q++) {
      const time = q * h;
      const all = solveBones(c, t, base(time));
      const dy = dyAt ? dyAt(time) : 0;
      for (const b of need) { const x = all[b]; mats[b].push(dy ? [x[0], x[1], x[2], x[3], x[4], x[5] + dy] : x); }
    }
    return mats;
  };

  const simulate = (jobs: readonly Job[], swayBones: readonly BoneDef[], mats: Record<string, Mat[]>): void => {
    const unit = unitOf(c.joints);
    for (const j of jobs) {
      const data = simulateChain(j.spec, j.geom.nodes, mats[j.def.bone], { h, unit, loop, settle: SETTLE, wind: c.deform?.wind ?? 0 });
      softs.push({ slot: j.def.id, n: j.geom.n * j.geom.cols, data, amp: ampOf(c, j.def.id), spec: j.spec });
    }
    for (const b of swayBones) {
      const data = swayBone(b.id, mats[b.parent!], { c, t, h, loop, unit, settle: SETTLE });
      if (data) bones.push({ bone: b.id, data });
    }
  };

  const read = (d: Float32Array, n: number, i: number, u: number): number => {
    const N = d.length / n;
    const k = Math.min(N - 1, Math.floor(u)); const k1 = loop ? (k + 1) % N : Math.min(N - 1, k + 1);
    const f = u - Math.floor(u);
    return d[k * n + i] * (1 - f) + d[k1 * n + i] * f;
  };

  return {
    duration, loop,
    poseAt(time: number): FramePose {
      if (!ready) prepare();
      const at = wrap(time);
      const p = base(at);
      const u = at / h;
      if (softs.length) {
        p.soft = {};
        for (const s of softs) {
          const v = new Float32Array(s.n);
          for (let i = 0; i < s.n; i++) v[i] = limited(read(s.data, s.n, i, u), m.sway, s.amp, s.spec.max);
          p.soft[s.slot] = v;
        }
      }
      for (const b of bones) {
        const cur = p.bones[b.bone] ?? { ...REST_BONE };
        p.bones[b.bone] = { ...cur, rot: cur.rot + read(b.data, 1, 0, u) * m.sway };
      }
      return p.ground ? applyGround(c, t, p) : p;
    },
  };
}

/** 硬いまま揺れる骨（auto.ts のばねと同じ式を、決まった刻みで）。 */
function swayBone(id: string, parent: readonly Mat[], o: { c: RigCharacter; t: RigTemplate; h: number; loop: boolean; unit: number; settle: number }): Float32Array | null {
  const sw = boneDef(id)?.sway;
  const j = o.c.joints[id] ?? o.t.joints[id];
  if (!sw || !j) return null;
  const N = parent.length;
  const pos = parent.map((m) => applyMat(m, j).x);
  const th = parent.map(angleOfMat);
  const at = (q: number): number => (o.loop ? ((q % N) + N) % N : Math.min(N - 1, Math.max(0, q)));
  const out = new Float32Array(N);
  let phi = 0; let omega = 0; let first = 0;
  const pre = Math.round(o.settle / o.h);
  for (let q = -pre; q < N; q++) {
    const a = at(q); const b = at(q - 1); const c2 = at(q - 2);
    const ax = (pos[a] - 2 * pos[b] + pos[c2]) / (o.h * o.h);
    const al = (normDeg(th[a] - th[b]) - normDeg(th[b] - th[c2])) / (o.h * o.h);
    const acc = -sw.k * phi - sw.c * omega + sw.inertia * (120 * (ax / o.unit) - al);
    omega += acc * o.h; phi += omega * o.h;
    if (phi > sw.max) { phi = sw.max; omega = Math.min(0, omega); } else if (phi < -sw.max) { phi = -sw.max; omega = Math.max(0, omega); }
    if (q >= 0) out[q] = phi; else if (q === -1) first = phi;
  }
  if (o.loop && pre > 0) closeLoop(out, 1, [first]);
  return out;
}

// ---- ステージの再生 -----------------------------------------------------------------------------

/** 動きを選んでいないときの、繰り返しの長さ（呼吸の 4 回ぶん）。 */
const IDLE_SECONDS = 12.8;
let last: { c: RigCharacter; t: RigTemplate; a: RigAnimation | null; key: string; tl: MotionTimeline } | null = null;
/** ステージが時刻の姿勢を取る口（同じ物を続けて聞く間は、計算を使い回す）。 */
export function stagePose(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, m: AutoMotion, time: number): FramePose {
  const key = `${m.breath},${m.blink},${m.sway}`;
  if (!last || last.c !== c || last.t !== t || last.a !== a || last.key !== key) last = { c, t, a, key, tl: createTimeline(c, t, a, m, { seconds: IDLE_SECONDS }) };
  return last.tl.poseAt(time);
}

// ---- 1 コマずつ進める（stepAuto）----------------------------------------------------------------

type Nodes = Job['geom']['nodes'];
/** at = 最後に進めた後の SoftLive.time（今の time と違えば、その間は揺らしていない）。 */
interface LiveChain { sim: ChainSim; nodes: Nodes; hz: number; m0: Mat | null; m1: Mat | null; at: number }
export interface SoftLive { time: number; chains: Record<string, LiveChain> }
/** 節の数も座標も全部同じ網か（色違いの写しは、絵が別の物でも網の形は同じ）。 */
const sameNodes = (a: Nodes, b: Nodes): boolean =>
  a.length === b.length && a.every((p, q) => p.length === b[q].length && p.every((v, i) => v.x === b[q][i].x && v.y === b[q][i].y));

/**
 * 先の決まっていない動き（動画スタジオの演技など）で、揺れの鎖を step 秒進めて out.soft に入れる。
 * 根もとの行列は、前の 2 コマと今のコマをなめらかにつないで n 回に分けて渡す。返すのは、鎖が受け持つ骨。
 * 揺れている途中で絵が替わっても、網の形が同じなら（衣装の替え）揺れは続く。形の違う絵・しまっていた間に替えた絵は、揺れの初めから。
 */
export function stepSoft(s: AutoState, c: RigCharacter, t: RigTemplate, out: FramePose, mats: Record<string, Mat>, step: number, n: number, m: AutoMotion): Set<string> {
  const live = (s.soft ??= { time: 0, chains: {} });
  const { jobs, bones } = softJobs(c, t);
  const unit = unitOf(c.joints); const h = step / n;
  out.soft = {};
  for (const j of jobs) {
    const id = j.def.id;
    let e = live.chains[id];
    if (e && e.nodes !== j.geom.nodes && e.at === live.time && sameNodes(e.nodes, j.geom.nodes)) e.nodes = j.geom.nodes; // 中身を比べるのは、替わったコマだけ
    if (!e || e.nodes !== j.geom.nodes) { e = { sim: new ChainSim(j.spec, j.geom.nodes, unit), nodes: j.geom.nodes, hz: j.spec.hz, m0: null, m1: null, at: 0 }; live.chains[id] = e; }
    if (e.hz !== j.spec.hz) { e.sim.tune(j.spec); e.hz = j.spec.hz; } // かたさを変えたとき
    const m2 = mats[j.def.bone]; const m1 = e.m1 ?? m2; const m0 = e.m0 ?? m1;
    for (let q = 1; q <= n; q++) {
      const u = q / n; const u2 = u * u; const u3 = u2 * u;
      const mat = m2.map((v, i) => (2 * u3 - 3 * u2 + 1) * m1[i] + (u3 - 2 * u2 + u) * (m1[i] - m0[i]) + (3 * u2 - 2 * u3) * v + (u3 - u2) * (v - m1[i])) as unknown as Mat;
      e.sim.step(mat, h, c.deform?.wind ?? 0, live.time + q * h, null);
    }
    e.m0 = m1; e.m1 = m2; e.at = live.time + step;
    const amp = ampOf(c, id);
    out.soft[id] = e.sim.angles.map((v) => limited(v, m.sway, amp, j.spec.max));
  }
  live.time += step;
  return bones;
}

/** 書き出しのコマごとの姿勢（コマの時刻は bakeFrames と同じ）。 */
export function bakeTimeline(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, fps: number, m: AutoMotion, opt?: { seed?: number; seconds?: number }): FramePose[] {
  const f = fps > 0 && Number.isFinite(fps) ? fps : 12;
  const tl = createTimeline(c, t, a, m, opt);
  const anim: RigAnimation = a ?? { ...REST, id: '', name: '', duration: tl.duration, loop: true };
  return Array.from({ length: frameCount(anim, f) }, (_, i) => tl.poseAt(frameTime(anim, f, i)));
}
