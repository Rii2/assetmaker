// カットの中のキャラ 1 体の姿勢を、コマの番号から決める（同じ引数なら必ず同じ = プレビューと書き出しが一致する）。
// 揺れ（髪・しっぽ）は前のコマに依るので、頭から順に計算して覚える。骨の計算は rig の solve・stepAuto をそのまま使う。
import { sampleAnimation } from '../rig/anim.ts';
import { createAuto, stepAuto } from '../rig/auto.ts';
import type { AutoState } from '../rig/auto.ts';
import { applySkin } from '../rig/character.ts';
import { MOUTH_SLOT, mouthReadiness } from '../rig/lipsync.ts';
import { animationsFor } from '../rig/presets/index.ts';
import { solve } from '../rig/skeleton.ts';
import { REST_BONE } from '../rig/types.ts';
import type { BonePose, FramePose, RigAnimation, RigCharacter, SlotPose, SolvedPose } from '../rig/types.ts';
import type { ActorItem, CastMember, Line, MotionClip, MouthKey } from './types.ts';

/** その出演者が使える動き（プリセット + 取り込んだ自分の動き）。 */
export function castMotions(m: Pick<CastMember, 'character' | 'motions'>): RigAnimation[] {
  const v = m.character.view;
  return [...animationsFor(v), ...m.motions.filter((a) => a.views.includes(v))];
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
  const i = clipIndexAt(clips, t);
  // 頭より前（揺れの助走）は、最初の動きの頭から続いていた物として扱う
  if (i < 0) return t < 0 && clips[0]?.start === 0 ? clipPose(clips[0], t, find) : REST;
  const cur = clipPose(clips[i], t, find);
  const c = clips[i];
  const u = c.blend > 0 && c.start > 0 ? (t - c.start) / c.blend : 1;
  return u < 1 ? blendPose(clipPose(clips[i - 1], t, find), cur, smooth(Math.max(0, u))) : cur;
}

/** 口の印（u = セリフの頭からの秒）。 */
export function mouthAt(keys: readonly MouthKey[], u: number): 'open' | 'closed' {
  let tag: 'open' | 'closed' = 'closed';
  for (const k of keys) if (k.t <= u + 1e-9) tag = k.tag; else break;
  return tag;
}

export interface TrackInput { member: CastMember; item: ActorItem; lines: readonly Line[]; fps: number }

/** 種（id から）。 */
function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const PRE_ROLL = 1; // 揺れが落ち着くまでの助走（秒）

export class PoseTrack {
  readonly character: RigCharacter;
  private readonly inp: TrackInput;
  private readonly auto: AutoState;
  private readonly poses: FramePose[] = [];
  private readonly k: number;
  private readonly find: (id: string) => RigAnimation | null;
  /** 口に「開き」の絵が無いとき、口の骨を伸ばして話しているように見せる。 */
  private readonly stretchMouth: boolean;
  private solvedAt = -1;
  private solved: SolvedPose | null = null;

  constructor(inp: TrackInput) {
    this.inp = inp;
    this.character = skinnedCharacter(inp.member.character, inp.item.skinId);
    this.k = Math.max(1, Math.ceil(120 / inp.fps - 1e-9));
    const list = castMotions(inp.member);
    this.find = (id) => list.find((a) => a.id === id) ?? null;
    this.stretchMouth = mouthReadiness(this.character) === 'no-open';
    const seed = seedOf(inp.item.id);
    this.auto = createAuto(seed);
    this.auto.time = (seed % 320) / 100; // 並んだキャラの呼吸がそろわないように
  }

  /** 同じ結果になる入力か（なれば作り直さない）。 */
  matches(o: TrackInput): boolean {
    const a = this.inp;
    return a.member === o.member && a.fps === o.fps && a.item.id === o.item.id && a.item.motions === o.item.motions && a.item.auto === o.item.auto && a.item.skinId === o.item.skinId
      && a.lines.length === o.lines.length && a.lines.every((l, i) => l === o.lines[i] || (l.start === o.lines[i].start && l.duration === o.lines[i].duration && l.mouth === o.lines[i].mouth));
  }

  private base(t: number): FramePose {
    const p = motionPose(this.inp.item.motions, t, this.find);
    for (const l of this.inp.lines) {
      const u = t - l.start;
      if (u < 0 || u >= l.duration || !l.mouth.length) continue;
      const tag = mouthAt(l.mouth, u);
      if (this.stretchMouth) {
        if (tag === 'closed') return p;
        const m = p.bones.mouth ?? REST_BONE;
        return { ...p, bones: { ...p.bones, mouth: { ...m, sy: m.sy * 1.7, sx: m.sx * 0.92 } } };
      }
      return { ...p, slots: { ...p.slots, [MOUTH_SLOT]: { ...p.slots[MOUTH_SLOT], tag } } };
    }
    return p;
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
