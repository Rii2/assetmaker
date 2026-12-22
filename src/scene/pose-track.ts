// カットの中のキャラ 1 体の姿勢を、コマの番号から決める（同じ引数なら必ず同じ = プレビューと書き出しが一致する）。
// 揺れ（髪・しっぽ）は前のコマに依るので、頭から順に計算して覚える。骨の計算は rig の solve・stepAuto をそのまま使う。
import { sampleAnimation } from '../rig/anim.ts';
import { createAuto, stepAuto } from '../rig/auto.ts';
import type { AutoState } from '../rig/auto.ts';
import { applySkin } from '../rig/character.ts';
import { lipSyncMotion, mouthReadiness } from '../rig/lipsync.ts';
import { animationsFor } from '../rig/presets/index.ts';
import { solve } from '../rig/skeleton.ts';
import { REST_BONE } from '../rig/types.ts';
import type { BonePose, FramePose, RigAnimation, RigCharacter, RigView, SlotPose, SolvedPose } from '../rig/types.ts';
import type { ActorItem, CastMember, Line, MotionClip } from './types.ts';

/** その出演者が使える動き（プリセット + 取り込んだ自分の動き）。 */
export function castMotions(m: Pick<CastMember, 'character' | 'motions'>): RigAnimation[] {
  const v = m.character.view; const fam = m.character.family;
  // 2 つ目の引数（骨格の型）は、型が増えた後の animationsFor のため。無い版では無視される
  const presets = (animationsFor as (view: RigView, family?: string) => RigAnimation[])(v, fam);
  return [...presets, ...m.motions.filter((a) => a.views.includes(v) && a.family === fam)];
}

const skinned = new WeakMap<RigCharacter, Map<string, RigCharacter>>();
export function skinnedCharacter(c: RigCharacter, skinId: string | null): RigCharacter {
  if (skinId === null) return c;
  let m = skinned.get(c);
  if (!m) { m = new Map(); skinned.set(c, m); }
  let out = m.get(skinId);
  if (!out) { out = applySkin(c, skinId); m.set(skinId, out); }
  return out;
}

const lerp = (a: number, b: number, w: number): number => a + (b - a) * w;
const smooth = (u: number): number => u * u * (3 - 2 * u);

/** a → b を w（0〜1）で混ぜる。印と描く順は半分を境に切り替える。 */
export function blendPose(a: FramePose, b: FramePose, w: number): FramePose {
  if (w <= 0) return a;
  if (w >= 1) return b;
  const bones: Record<string, BonePose> = {};
  for (const id of new Set([...Object.keys(a.bones), ...Object.keys(b.bones)])) {
    const x = a.bones[id] ?? REST_BONE; const y = b.bones[id] ?? REST_BONE;
    bones[id] = { rot: lerp(x.rot, y.rot, w), tx: lerp(x.tx, y.tx, w), ty: lerp(x.ty, y.ty, w), sx: lerp(x.sx, y.sx, w), sy: lerp(x.sy, y.sy, w) };
  }
  const slots: Record<string, SlotPose> = {};
  for (const id of new Set([...Object.keys(a.slots), ...Object.keys(b.slots)])) {
    const x = a.slots[id]; const y = b.slots[id];
    const near = w < 0.5 ? x : y;
    const s: SlotPose = {};
    const al = lerp(x?.alpha ?? 1, y?.alpha ?? 1, w);
    if (al !== 1) s.alpha = al;
    if (near?.tag !== undefined) s.tag = near.tag;
    if (near?.z !== undefined) s.z = near.z;
    slots[id] = s;
  }
  const out: FramePose = { bones, slots };
  if (a.ground || b.ground) out.ground = true;
  return out;
}

/** 時刻 t に効いている動きの番号（まだ始まっていなければ -1）。 */
export function clipIndexAt(clips: readonly MotionClip[], t: number): number {
  let at = -1;
  for (let i = 0; i < clips.length; i++) if (clips[i].start <= t + 1e-9) at = i; else break;
  return at;
}

const REST: FramePose = { bones: {}, slots: {} };
function clipPose(clip: MotionClip | undefined, t: number, find: (id: string) => RigAnimation | null): FramePose {
  const a = clip?.motionId ? find(clip.motionId) : null;
  return a && clip ? sampleAnimation(a, (t - clip.start) * clip.speed) : REST;
}
/** 動きだけの姿勢（自動の動きと口を掛ける前）。 */
export function motionPose(clips: readonly MotionClip[], t: number, find: (id: string) => RigAnimation | null): FramePose {
  const at = (i: number): FramePose => {
    // 頭より前（揺れの助走）は、最初の動きの頭から続いていた物として扱う
    if (i < 0) return t < 0 && clips[0]?.start <= 0 ? clipPose(clips[0], t, find) : REST;
    const c = clips[i];
    const cur = clipPose(c, t, find);
    const u = c.blend > 0 && (i > 0 || c.start > 0) ? (t - c.start) / c.blend : 1;
    // 前の動きもまだ移っている途中なら、その途中の姿勢から移る
    return u < 1 ? blendPose(at(i - 1), cur, smooth(Math.max(0, u))) : cur;
  };
  return at(clipIndexAt(clips, t));
}

export interface TrackInput { member: CastMember; item: ActorItem; lines: readonly Line[]; fps: number }

/** 種（id から）。 */
function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** 口パクを区切る長さ（秒）。 */
const LIP_PART = 15;
/** 型（クラス）を保った深い写し。 */
function dup<T>(v: T): T {
  if (typeof v !== 'object' || v === null) return v;
  if (ArrayBuffer.isView(v)) return (v as unknown as Float32Array).slice() as unknown as T;
  if (Array.isArray(v)) return v.map(dup) as unknown as T;
  const o = Object.create(Object.getPrototypeOf(v) as object | null) as Record<string, unknown>;
  for (const [k, x] of Object.entries(v)) o[k] = dup(x);
  return o as T;
}
/** 自動の動きの状態の写し。なめらかな変形の鎖は、網の節（nodes）を同じ物のまま持つ（違う物だと揺れが初めからになる）。 */
function cloneAuto(s: AutoState): AutoState {
  const { soft, ...rest } = s;
  return { ...structuredClone(rest), ...(soft ? { soft: { ...soft, chains: Object.fromEntries(Object.entries(soft.chains).map(([k, e]) => [k, { ...e, sim: dup(e.sim) }])) } } : {}) };
}

const PRE_ROLL = 1; // 揺れが落ち着くまでの助走（秒）

export class PoseTrack {
  readonly character: RigCharacter;
  private readonly inp: TrackInput;
  private readonly auto: AutoState;
  private poses: FramePose[] = [];
  private readonly k: number;
  private readonly find: (id: string) => RigAnimation | null;
  /** 口に「開き」の絵が無いとき、口の骨を伸ばして話しているように見せる。 */
  private readonly stretchMouth: boolean;
  /** セリフ → 口の動き（10 アニメの口パクと同じ物。口のバリエーションや下あごの動かし方は lipsync.ts が決める）。 */
  private readonly lips: readonly { start: number; end: number; anim: RigAnimation }[];
  /** 途中の状態の控え（2 秒ごと）。後ろだけ直したときに、そこから計算し直す。 */
  private marks: { frame: number; auto: AutoState }[] = [];
  private solvedAt = -1;
  private solved: SolvedPose | null = null;

  /** old = 直す前の物。変わった時刻より前は計算し直さない。 */
  constructor(inp: TrackInput, old?: PoseTrack) {
    this.inp = inp;
    this.character = skinnedCharacter(inp.member.character, inp.item.skinId);
    this.k = Math.max(1, Math.ceil(120 / inp.fps - 1e-9));
    const list = castMotions(inp.member);
    this.find = (id) => list.find((a) => a.id === id) ?? null;
    this.stretchMouth = mouthReadiness(this.character) === 'no-open';
    const lips: { start: number; end: number; anim: RigAnimation }[] = [];
    for (const l of inp.lines) {
      if (!l.mouth.length) continue;
      // 口パクの動きは 20 秒までなので、長いセリフ（録音・歌）は区切って並べる
      for (let a = 0; a < l.duration - 1e-6; a += LIP_PART) {
        const b = Math.min(l.duration, a + LIP_PART);
        const before = l.mouth.filter((k) => k.t <= a + 1e-9).at(-1);
        const mouth = [...(before ? [{ t: 0, tag: before.tag }] : []), ...l.mouth.filter((k) => k.t > a + 1e-9 && k.t < b).map((k) => ({ t: k.t - a, tag: k.tag }))];
        lips.push({ start: l.start + a, end: l.start + b, anim: lipSyncMotion(this.character.view, { name: 'セリフ', duration: b - a, mouth, id: `line-${l.id}-${a}`, family: this.character.family } as Parameters<typeof lipSyncMotion>[1]) });
      }
    }
    this.lips = lips;
    const seed = seedOf(inp.item.id);
    const keep = old ? old.sameUntil(inp) : 0;
    const mark = old?.marks.filter((m) => m.frame / inp.fps < keep - 1e-6).at(-1);
    if (old && mark) {
      this.marks = old.marks.filter((m) => m.frame <= mark.frame);
      this.poses = old.poses.slice(0, mark.frame + 1);
      this.auto = cloneAuto(mark.auto);
    } else {
      this.auto = createAuto(seed);
      this.auto.time = (seed % 320) / 100; // 並んだキャラの呼吸がそろわないように
    }
  }

  /** 同じ結果になる入力か（なれば作り直さない）。 */
  matches(o: TrackInput): boolean {
    const a = this.inp;
    return a.member === o.member && a.fps === o.fps && a.item.id === o.item.id && a.item.motions === o.item.motions && a.item.auto === o.item.auto && a.item.skinId === o.item.skinId
      && a.lines.length === o.lines.length && a.lines.every((l, i) => l === o.lines[i] || (l.start === o.lines[i].start && l.duration === o.lines[i].duration && l.mouth === o.lines[i].mouth));
  }

  /** o と同じ姿勢になる時刻（秒・これより前は同じ）。 */
  private sameUntil(o: TrackInput): number {
    const a = this.inp;
    if (a.member !== o.member || a.fps !== o.fps || a.item.id !== o.item.id || a.item.auto !== o.item.auto || a.item.skinId !== o.item.skinId) return 0;
    let t = Infinity;
    const x = a.item.motions; const y = o.item.motions;
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const m = x[i]; const n = y[i];
      if (m === n || (m && n && m.motionId === n.motionId && m.start === n.start && m.speed === n.speed && m.blend === n.blend)) continue;
      t = Math.min(t, m?.start ?? Infinity, n?.start ?? Infinity);
      break;
    }
    const key = (l: Line): string => `${l.start}|${l.duration}`;
    for (const [p, q] of [[a.lines, o.lines], [o.lines, a.lines]] as const) for (const l of p) if (!q.some((z) => z.mouth === l.mouth && key(z) === key(l))) t = Math.min(t, l.start);
    return t;
  }

  private base(t: number): FramePose {
    const p = motionPose(this.inp.item.motions, t, this.find);
    const l = this.lips.find((x) => t >= x.start - 1e-9 && t < x.end - 1e-9);
    if (!l) return p;
    const lip = sampleAnimation(l.anim, t - l.start);
    const bones = { ...p.bones, ...lip.bones };
    if (this.stretchMouth && Object.values(lip.slots).some((x) => x.tag === 'open')) {
      const m = bones.mouth ?? REST_BONE;
      bones.mouth = { ...m, sy: m.sy * 1.7, sx: m.sx * 0.92 };
    }
    const slots = { ...p.slots };
    for (const [id, x] of Object.entries(lip.slots)) slots[id] = { ...slots[id], ...x };
    return { ...p, bones, slots };
  }

  private step(t: number, dt: number): FramePose {
    return stepAuto(this.auto, this.character, this.inp.member.template, this.base(t), dt, this.inp.item.auto);
  }

  pose(frame: number): FramePose {
    const f = Math.max(0, Math.floor(frame));
    const h = 1 / (this.inp.fps * this.k);
    if (this.poses.length === 0) {
      if (this.inp.item.auto.sway > 0) {
        const n = Math.round(PRE_ROLL / h);
        for (let q = n; q >= 1; q--) this.step(-q * h, h);
      }
      this.poses.push(this.step(0, h));
    }
    while (this.poses.length <= f) {
      const i = this.poses.length;
      let p: FramePose = this.poses[i - 1];
      for (let q = 1; q <= this.k; q++) p = this.step((i - 1) / this.inp.fps + q * h, h);
      this.poses.push(p);
      if (i % Math.round(this.inp.fps * 2) === 0) this.marks.push({ frame: i, auto: cloneAuto(this.auto) });
    }
    return this.poses[f];
  }

  solve(frame: number): SolvedPose {
    const f = Math.max(0, Math.floor(frame));
    if (this.solved && this.solvedAt === f) return this.solved;
    this.solved = solve(this.character, this.inp.member.template, this.pose(f));
    this.solvedAt = f;
    return this.solved;
  }
}
