// 自動の動き: 呼吸・まばたき・揺れ。乱数は種から作る自前の物（Math.random は使わない）。
import { applyMat, normDeg } from './math.ts';
import { boneDef, boneOrder, pickHolds, variantTag, wornAlts } from './family.ts';
import { frameCount, frameTime, sampleAnimation } from './anim.ts';
import { applyGround, solveBones } from './skeleton.ts';
import { unitOf } from './family.ts';
import { deformOn } from './deform/plan.ts';
import { bakeTimeline, stepSoft } from './deform/timeline.ts';
import type { SoftLive } from './deform/timeline.ts';
import { REST_BONE } from './types.ts';
import type { AutoMotion, BonePose, FramePose, Mat, RigAnimation, RigCharacter, RigTemplate, SlotPose } from './types.ts';

const BREATH_PERIOD = 3.2;
const BREATH_AMP = 0.012;
const BREATH_RISE = 0.004; // 胸が上へ動く量（unit の比）
const BLINK_TIME = 0.2;
const SIM_STEP = 1 / 120;
/** 親の動きがばねへ伝わる強さ（度 / (unit/秒²)・度 / (度/秒²)）。 */
const DRIVE_LIN = 120;
const DRIVE_ANG = 1.0;
const EYES: readonly { slot: string; lid: string }[] = [{ slot: 'eyeL', lid: 'lidL' }, { slot: 'eyeR', lid: 'lidR' }];

/** 種から作る乱数（mulberry32）。 */
function nextRand(s: { rng: number }): number {
  s.rng = (s.rng + 0x6d2b79f5) >>> 0;
  let t = s.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

interface SwayState {
  phi: number; // 度
  omega: number; // 度/秒
  px: number; py: number; // 付け根の画面上の位置
  vx: number;
  th: number; // 親の角度
  w: number; // 親の角速度
  steps: number;
}

export interface AutoState {
  seed: number;
  rng: number;
  time: number;
  /** 繰り返しの長さ（秒）。あれば呼吸とまばたきがこの長さで閉じる。 */
  period: number | null;
  /** period があるときの、まばたきの開始時刻。 */
  blinks: number[];
  /** period が無いときの次のまばたき。 */
  nextBlink: number;
  sway: Record<string, SwayState>;
  /** なめらかな変形の揺れ（deform のあるキャラクターだけ）。 */
  soft?: SoftLive;
}

export function createAuto(seed = 1): AutoState {
  const s: AutoState = { seed, rng: (seed >>> 0) ^ 0x9e3779b9, time: 0, period: null, blinks: [], nextBlink: 0, sway: {} };
  nextRand(s); nextRand(s);
  s.nextBlink = 0.6 + nextRand(s) * 2.4;
  return s;
}

/** 繰り返す長さを決める（まばたきをこの中に収める）。 */
export function setPeriod(s: AutoState, period: number): void {
  s.period = period;
  s.blinks = [];
  let cur = 0.4 + nextRand(s) * 1.6;
  while (cur + BLINK_TIME <= period - 0.01) {
    s.blinks.push(cur);
    cur += BLINK_TIME + 3 + nextRand(s) * 3;
  }
}

/** いま閉じている度合い 0..1。 */
function blinkAmount(s: AutoState): number {
  let start: number | null = null;
  if (s.period !== null) {
    const tt = s.time % s.period;
    for (const b of s.blinks) if (tt >= b && tt < b + BLINK_TIME) { start = b; break; }
    if (start === null) return 0;
    const u = (tt - start) / BLINK_TIME;
    return 1 - Math.abs(2 * u - 1);
  }
  while (s.time >= s.nextBlink + BLINK_TIME) s.nextBlink += BLINK_TIME + 3 + nextRand(s) * 3;
  if (s.time < s.nextBlink) return 0;
  const u = (s.time - s.nextBlink) / BLINK_TIME;
  return 1 - Math.abs(2 * u - 1);
}

export function clonePose(p: FramePose): FramePose {
  const bones: Record<string, BonePose> = {};
  for (const [k, v] of Object.entries(p.bones)) bones[k] = { ...v };
  const slots: Record<string, SlotPose> = {};
  for (const [k, v] of Object.entries(p.slots)) slots[k] = { ...v };
  const out: FramePose = { bones, slots };
  if (p.ground) out.ground = true;
  return out;
}
const boneOf = (p: FramePose, id: string): BonePose => p.bones[id] ?? (p.bones[id] = { ...REST_BONE });

function hasClosed(c: RigCharacter, slot: string): boolean {
  const content = c.slots[slot];
  return !!content && content.variants.some((v) => variantTag(v.name) === 'closed');
}

export function angleOfMat(m: Mat): number { return (Math.atan2(m[1], m[0]) * 180) / Math.PI; }

/** 呼吸とまばたきを out に重ねる（out を書き換える）。時刻は s.time。 */
export function breathAndBlink(s: AutoState, c: RigCharacter, t: RigTemplate, out: FramePose, m: AutoMotion): void {
  void t;
  const T = s.period;
  const clock = T !== null ? s.time % T : s.time;

  // 呼吸: 繰り返しの長さに合う周期にして、つなぎ目で連続にする
  if (m.breath > 0) {
    const cycles = T !== null ? Math.max(1, Math.round(T / BREATH_PERIOD)) : 0;
    const period = T !== null ? T / cycles : BREATH_PERIOD;
    const ph = Math.sin((2 * Math.PI * clock) / period);
    const chest = boneOf(out, 'chest');
    chest.sy *= 1 + BREATH_AMP * m.breath * ph;
    chest.ty -= BREATH_RISE * m.breath * ph;
    // 四足: 前脚は胸の下で体を支えているので、胸の伸び縮みと上下を打ち消して足先を地面に残す
    if (t.family === 'quadruped') {
      const k = 1 + BREATH_AMP * m.breath * ph;
      for (const b of ['armUpperL', 'armUpperR']) {
        const arm = boneOf(out, b);
        const jc = c.joints.chest; const ja = c.joints[b];
        const dy = jc && ja ? (ja.y - jc.y) / unitOf(c.joints) : 0;
        arm.sy /= k;
        arm.ty += (BREATH_RISE * m.breath * ph - dy * (k - 1)) / k;
      }
    }
  }

  // まばたき
  if (m.blink > 0) {
    const amt = blinkAmount(s);
    if (amt > 0) {
      for (const e of EYES) {
        // 名前で絵を選んでいる目（「笑い目」など）は、絵もまぶたも自動では閉じない
        if (pickHolds(c.slots[e.slot], out.slots[e.slot], wornAlts(c.skins, e.slot, c.slots[e.slot]))) continue;
        const sp = out.slots[e.slot] ?? (out.slots[e.slot] = {});
        if (hasClosed(c, e.slot)) {
          if (amt >= 0.5 && (sp.tag === undefined || sp.tag === null)) sp.tag = 'closed';
        } else {
          // 閉じた目の絵が無ければ、まぶたを下ろす（目の絵をつぶさない。docs/assetmaker/face-contract.md）
          const lid = boneOf(out, e.lid);
          lid.ty += (1 - lid.ty) * Math.min(1, m.blink) * amt;
        }
      }
    }
  }
}

/** base に自動の動きを重ねた新しい姿勢（base は書き換えない）。dt 秒ぶん進める。 */
export function stepAuto(s: AutoState, c: RigCharacter, t: RigTemplate, base: FramePose, dt: number, m: AutoMotion): FramePose {
  const out = clonePose(base);
  const step = dt > 0 && Number.isFinite(dt) ? dt : 0;
  s.time += step;
  breathAndBlink(s, c, t, out, m);

  // 揺れ: 親の画面上の動きにばねで付いていく。1/120 秒刻み
  if (m.sway > 0 && step > 0) {
    const n = Math.max(1, Math.ceil(step / SIM_STEP - 1e-9));
    const h = step / n;
    const unit = unitOf(c.joints);
    const mats = solveBones(c, t, out);
    const soft = deformOn(c) ? stepSoft(s, c, t, out, mats, step, n, m) : null;
    for (const b of boneOrder()) {
      if (soft?.has(b.id)) continue;
      const def = boneDef(b.id);
      if (!def || !def.sway || !def.parent) continue;
      const sw = def.sway;
      const dm = mats[def.parent];
      const j = c.joints[b.id] ?? t.joints[b.id];
      if (!j) continue;
      const pos = applyMat(dm, j);
      const th = angleOfMat(dm);
      let st = s.sway[b.id];
      if (!st) { st = { phi: 0, omega: 0, px: pos.x, py: pos.y, vx: 0, th, w: 0, steps: 0 }; s.sway[b.id] = st; }
      // 親の動き（この呼び出しの間は一定の加速度として扱う）
      const vx = (pos.x - st.px) / step;
      const w = normDeg(th - st.th) / step;
      let ax = 0; let al = 0;
      if (st.steps >= 2) { ax = (vx - st.vx) / step; al = (w - st.w) / step; }
      st.px = pos.x; st.py = pos.y; st.th = th; st.vx = vx; st.w = w; st.steps++;
      const drive = sw.inertia * (DRIVE_LIN * (ax / unit) - DRIVE_ANG * al);
      for (let k = 0; k < n; k++) {
        const acc = -sw.k * st.phi - sw.c * st.omega + drive;
        st.omega += acc * h;
        st.phi += st.omega * h;
        if (st.phi > sw.max) { st.phi = sw.max; if (st.omega > 0) st.omega = 0; }
        else if (st.phi < -sw.max) { st.phi = -sw.max; if (st.omega < 0) st.omega = 0; }
      }
      boneOf(out, b.id).rot += st.phi * m.sway;
    }
  }
  // 接地は最後に全体へ掛ける（呼吸・揺れで動いた絵も含めて、一番低い点を地面にそろえる）
  return out.ground ? applyGround(c, t, out) : out;
}

/**
 * 全コマの姿勢を作る（自動の動きを重ねて）。a = null は「基準の姿勢 + 自動の動き」を seconds 秒ぶん。
 * 繰り返す物は、1 周ぶん（短ければ 3 秒以上になる整数周）先に回してから記録する。同じ引数なら必ず同じ結果。
 */
export function bakeFrames(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, fps: number, m: AutoMotion,
  opt?: { seed?: number; seconds?: number }): FramePose[] {
  // なめらかな変形のあるキャラクターは、再生と同じ「時刻 → 姿勢」から取る（docs/assetmaker/p11-contract.md §5）
  if (deformOn(c)) return bakeTimeline(c, t, a, fps, m, opt);
  const f = fps > 0 && Number.isFinite(fps) ? fps : 12;
  const seconds = opt?.seconds && opt.seconds > 0 ? opt.seconds : 2;
  // a = null は「基準の姿勢 + 自動の動き」を繰り返す物として扱う
  const anim: RigAnimation = a ?? { version: 1, id: '', name: '', family: t.family, views: [t.view], duration: seconds, loop: true, tracks: [], builtin: false };
  const dur = anim.duration;
  const loop = anim.loop && dur > 0;
  const n = frameCount(anim, f);
  const times = Array.from({ length: n }, (_, i) => frameTime(anim, f, i));
  // 内部の刻み: 1/120 秒以下（8・12・15・24・30fps はちょうど 1/120）。繰り返す物は 1 周を n コマの等間隔で割る
  const fEff = loop ? n / dur : f;
  const k = Math.max(1, Math.ceil(120 / fEff - 1e-9));
  const h = 1 / (fEff * k);
  const s = createAuto(opt?.seed ?? 1);
  if (loop) setPeriod(s, dur);
  const sample = (time: number): FramePose => (a ? sampleAnimation(a, time) : { bones: {}, slots: {} });
  s.time = -h;
  if (loop) {
    const cycles = Math.ceil(Math.max(1, 3 / dur) - 1e-9);
    const pre = Math.round((cycles * dur) / h);
    for (let q = 0; q < pre; q++) stepAuto(s, c, t, sample((q * h) % dur), h, m);
    s.time = -h;
  }
  const out: FramePose[] = [];
  let cur = 0;
  for (let i = 0; i < n; i++) {
    const target = times[i];
    let pose: FramePose;
    if (i === 0) pose = stepAuto(s, c, t, sample(0), h, m);
    else {
      const steps = Math.max(1, Math.ceil((target - cur) / h - 1e-9));
      const dt = (target - cur) / steps;
      pose = out[i - 1];
      for (let q = 1; q <= steps; q++) pose = stepAuto(s, c, t, sample(cur + dt * q), dt, m);
    }
    cur = target;
    out.push(pose);
  }
  return out;
}
