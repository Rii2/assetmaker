// 時刻 → 姿勢（プリセット + 呼吸・まばたき + 揺れ）。なめらかな変形のあるキャラクターは、再生も書き出しもここから取る。
// 揺れは 1/120 秒の格子で 1 度だけ計算して覚え、間はまっすぐ混ぜる。どの順で聞いても、何度聞いても同じ姿勢になる。
// 契約は docs/assetmaker/p11-contract.md §5。
import { frameCount, frameTime, sampleAnimation } from '../anim.ts';
import { angleOfMat, breathAndBlink, createAuto, setPeriod } from '../auto.ts';
import { allSlots, boneDef, boneOrder, unitOf } from '../family.ts';
import { applyMat, normDeg } from '../math.ts';
import { applyGround, solveBones } from '../skeleton.ts';
import { REST_BONE } from '../types.ts';
import type { AutoMotion, FramePose, Mat, RigAnimation, RigCharacter, RigTemplate, SlotDef } from '../types.ts';
import { slotGeom } from './items.ts';
import { simulateChain } from './physics.ts';
import { ampOf, followSlot, modeOf } from './plan.ts';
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
    breathAndBlink(auto, c, p, m);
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
    interface Job { def: SlotDef; geom: NonNullable<ReturnType<typeof slotGeom>['geom']>; spec: SoftSpec }
    const jobs: Job[] = [];
    const softBones = new Set<string>();
    for (const def of allSlots(c)) {
      const ct = c.slots[def.id];
      if (!ct || ct.active < 0 || ct.variants.length === 0 || modeOf(c, def) !== 'soft' || followSlot(c, def)) continue;
      const { geom, spec } = slotGeom(c, t, def, ct.variants[ct.active]);
      if (!geom) continue;
      jobs.push({ def, geom, spec });
      if (!def.custom) softBones.add(def.bone);
    }
    const swayBones = boneOrder().filter((b) => b.sway && b.parent && !softBones.has(b.id));
    if (jobs.length === 0 && swayBones.length === 0) return;

    count = Math.max(1, Math.round(duration / STEP));
    h = duration / count;
    const N = loop ? count : count + 1;
    const need = new Set<string>([...jobs.map((j) => j.def.bone), ...swayBones.map((b) => b.parent!)]);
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
    const unit = unitOf(c.joints);
    const settle = loop ? Math.max(SETTLE, Math.min(duration, SETTLE)) : SETTLE;
    for (const j of jobs) {
      const data = simulateChain({ spec: j.spec, nodes: j.geom.nodes, roots: mats[j.def.bone] }, { h, unit, loop, settle, wind: c.deform?.wind ?? 0, duration });
      softs.push({ slot: j.def.id, n: j.geom.n * j.geom.cols, data, amp: ampOf(c, j.def.id), spec: j.spec });
    }
    for (const b of swayBones) {
      const data = swayBone(b.id, mats[b.parent!], { c, t, h, loop, unit, settle });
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
          const k = m.sway * s.amp; const lim = s.spec.max * Math.max(1, k);
          for (let i = 0; i < s.n; i++) v[i] = lim * Math.tanh((read(s.data, s.n, i, u) * k) / lim);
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
  if (o.loop && pre > 0) { const d = out[N - 1] - first; for (let q = 0; q < N; q++) out[q] -= (d * (q + 1)) / N; }
  return out;
}

/** 書き出しのコマごとの姿勢（コマの時刻は bakeFrames と同じ）。 */
export function bakeTimeline(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, fps: number, m: AutoMotion, opt?: { seed?: number; seconds?: number }): FramePose[] {
  const f = fps > 0 && Number.isFinite(fps) ? fps : 12;
  const tl = createTimeline(c, t, a, m, opt);
  const anim: RigAnimation = a ?? { ...REST, id: '', name: '', duration: tl.duration, loop: true };
  return Array.from({ length: frameCount(anim, f) }, (_, i) => tl.poseAt(frameTime(anim, f, i)));
}
