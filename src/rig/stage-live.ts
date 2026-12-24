// ステージの状態の表・再生範囲の時刻・演じる姿勢（DOM を触らない。Node で試験する）。仕様は docs/assetmaker/pro-ui-spec.md §2。
//
// ステージは、いつでも次のどれか 1 つ（上の行ほど先に決まる）。答えるのは stageMode だけ。
// 「何を描くか」は stage.ts の computePose、「時刻を誰が進めるか」は stage.ts の advance が、この表のとおりに分ける。
//
//   状態   | 条件                     | 描く姿勢                               | 時刻を進める物（再生中だけ）     | 範囲 | 音 | つかむ物・印
//   -------|--------------------------|----------------------------------------|----------------------------------|------|----|------------------------------------------
//   live   | 演じている（source あり）| source ＋ 自動（motion なら動きの上）  | 演じる用の時計（motion の時だけ）| ―    | ―  | 無し（B で骨を見るだけ）
//   frozen | ② 骨を直す段             | 基準の姿勢                             | 進めない                         | ―    | ―  | 関節を直す
//   pose   | スタジオ                 | 動きの今の時刻そのまま                 | 音の時計。無ければ画面の時計     | 効く | 鳴る | 関節・取っ手・ピン・弧・前後の姿勢・通り道
//   finish | スタジオ ＋ 仕上がり     | 普通の再生と同じ（自動・接地・変形）   | 同じ                             | 効く | 鳴る | 無し
//   play   | ほか                     | 動き ＋ 自動（接地・変形）             | 同じ                             | ―    | 鳴る | 無し（B で骨を見るだけ）
//
// 重なった時: 演じている間も、② ・スタジオ・仕上がり・範囲・再生の入切（store の物）はそのまま残り、外すと元の行へ戻る。
// 演じる用の時計と自動の動きは別に持ち、ステージの時計・自動の動き・最後の姿勢には触らない（外した時に、元の時刻と元の絵へ戻る）。
import { sampleAnimation } from './anim.ts';
import { createAuto, stepAuto } from './auto.ts';
import type { AutoState } from './auto.ts';
import { keyTimes } from './motion-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import { advanceClock } from './stage-model.ts';
import type { Clock } from './stage-model.ts';
import { REST_BONE } from './types.ts';
import type { AutoMotion, BonePose, FramePose, RigAnimation, RigCharacter, RigTemplate, SlotPose } from './types.ts';
import type { RigLiveSource } from './ui-types.ts';

export type StageMode = 'live' | 'frozen' | 'pose' | 'finish' | 'play';
/** 今の状態。studio = スタジオの条件（③・自分の動き・キャラクターあり）が全部そろっているか。 */
export function stageMode(s: { live: boolean; step: number; studio: boolean; finish: boolean }): StageMode {
  if (s.live) return 'live';
  if (s.step === 2) return 'frozen';
  if (s.studio) return s.finish ? 'finish' : 'pose';
  return 'play';
}

// ---- 時刻 ----------------------------------------------------------------------------------

/** 繰り返す区間（動きの時刻・秒）。[from, to)。 */
export interface Span { readonly from: number; readonly to: number }
/** これより短い範囲（1 コマの半分）は、無い物として扱う。 */
const MIN_SPAN = KEY_SNAP / 2;

/** 再生範囲のうち、今の動きの長さに入っている所。数でない・逆さ・長さの外なら null（範囲は無い）。 */
export function rangeIn(range: readonly [number, number] | null | undefined, dur: number): Span | null {
  if (!range || !(dur > 0) || !Number.isFinite(dur)) return null;
  const [a, b] = range;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const from = Math.max(0, a);
  const to = Math.min(dur, b);
  return to - from >= MIN_SPAN ? { from, to } : null;
}

/** 範囲の中へ入れる: 外に居たら始めへ。 */
export const enterSpan = (c: Clock, r: Span): Clock => (c.t >= r.from && c.t < r.to ? c : { t: r.from, hold: 0 });

/** 範囲を繰り返しながら dt 秒（速さを掛けた後）進める。外から始めた時は、始めの絵を 1 コマ見せてから進む。 */
export function advanceInRange(c: Clock, dt: number, r: Span): Clock {
  const inside = enterSpan(c, r);
  if (inside !== c) return inside;
  const t = c.t + (Number.isFinite(dt) && dt > 0 ? dt : 0);
  if (t < r.to) return { t, hold: 0 };
  const back = r.from + ((t - r.from) % (r.to - r.from));
  return { t: back < r.to ? back : r.from, hold: 0 };
}

/** 1 コマ前・次（1/24 秒の格子で、t より厳密に前・後ろ）。格子の外に居ても必ず動く。0〜dur に収める。 */
export function frameStepTime(t: number, dir: 1 | -1, dur: number): number {
  const n = Math.round(1 / KEY_SNAP);
  const x = (Number.isFinite(t) ? t : 0) * n;
  const k = dir > 0 ? Math.floor(x + 1e-6) + 1 : Math.ceil(x - 1e-6) - 1;
  return Math.min(Math.max(0, Number.isFinite(dur) ? dur : 0), Math.max(0, k / n));
}

/** 「前・次のキー」が止まり、通り道の大きい点が付く時刻: 選んだ骨のキー。選んでいないか、その骨にキーが無ければ全部の骨のキー。 */
export function boneKeyTimes(anim: RigAnimation, bone: string | null): number[] {
  const own = bone ? keyTimes(anim, [bone]) : [];
  return own.length ? own : keyTimes(anim);
}

// ---- 姿勢の重ね ------------------------------------------------------------------------------

/** 絵の選び方（決まる順は pick → shape → tag）。1 組で扱う。 */
const WANTS = ['tag', 'shape', 'level', 'pick'] as const;

function overlaySlot(base: SlotPose | undefined, top: SlotPose): SlotPose {
  const out: SlotPose = { ...base };
  // 上が絵を選んでいるなら、下の選び方は全部外す（下の pick や shape が残ると、上の tag が負ける）
  if (top.tag !== undefined || top.shape !== undefined || top.pick !== undefined) for (const k of WANTS) delete out[k];
  for (const [k, v] of Object.entries(top)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** 動きの姿勢 base の上に top を重ねる: rot・tx・ty は足し算、sx・sy は掛け算、スロットは top に在る項目だけ入れ替え。どちらも書き換えない。 */
export function overlayPose(base: FramePose | null, top: FramePose | null): FramePose {
  const bones: Record<string, BonePose> = {};
  for (const [id, b] of Object.entries(base?.bones ?? {})) bones[id] = { ...b };
  for (const [id, a] of Object.entries(top?.bones ?? {})) {
    const b = bones[id] ?? REST_BONE;
    bones[id] = { rot: b.rot + a.rot, tx: b.tx + a.tx, ty: b.ty + a.ty, sx: b.sx * a.sx, sy: b.sy * a.sy };
  }
  const slots: Record<string, SlotPose> = {};
  for (const [id, s] of Object.entries(base?.slots ?? {})) slots[id] = { ...s };
  for (const [id, s] of Object.entries(top?.slots ?? {})) slots[id] = overlaySlot(slots[id], s);
  const out: FramePose = { bones, slots };
  if (base?.ground || top?.ground) out.ground = true;
  return out;
}

// ---- 演じる ---------------------------------------------------------------------------------

export interface ActingStep {
  c: RigCharacter; t: RigTemplate; anim: RigAnimation | null; auto: AutoMotion;
  /** 下に敷いた動きを進めるか（store の playing）と、その速さ。 */
  playing: boolean; speed: number;
}
/** 演じている間だけの時計と自動の動き。つなぐ前のステージの物は持たない・触らない。 */
export interface Acting {
  readonly on: boolean;
  /** 今の動きの上に足しているか（source.over）。 */
  readonly over: boolean;
  /** 下に敷いた動きの時刻（over の間だけ意味がある）。 */
  readonly time: number;
  /** つなぐ・つなぎ替える・外す。from = つなぐ前のステージの時刻と自動の動き（初めてつなぐ時だけ使う）。つなぎ替えでは、時計も自動の動きも続きから。 */
  connect(source: RigLiveSource | null, from: { t: number; auto: AutoState }): void;
  /** dt 秒（実時間）進めて、このコマの姿勢を作る。 */
  step(dt: number, s: ActingStep): FramePose;
  /** 下に敷いた動きの時刻を動かす。 */
  seek(t: number): void;
}

export function createActing(): Acting {
  let source: RigLiveSource | null = null;
  let clock: Clock = { t: 0, hold: 0 };
  let auto: AutoState = createAuto(1);
  let over = false;
  let animId: string | null = null;
  /** 出どころが投げた時は、そのコマだけ基準の姿勢にして続ける（ステージのコマを止めない）。知らせは 1 回だけ。 */
  let warned = false;
  const ask = <T>(f: () => T, or: T): T => {
    try { return f(); } catch (e) { if (!warned) { warned = true; console.error('演じる姿勢を受け取れませんでした', e); } return or; }
  };
  const readOver = (): boolean => source !== null && ask(() => source?.over?.() === 'motion', false);
  return {
    get on() { return source !== null; },
    get over() { return over; },
    get time() { return clock.t; },
    connect(next, from) {
      if (next && !source) {
        clock = { t: Math.max(0, Number.isFinite(from.t) ? from.t : 0), hold: 0 };
        // 息とまばたきは続きから。揺れは今の姿勢から新しく（前の絵との差で跳ねない）
        auto = { ...createAuto(1), rng: from.auto.rng, time: from.auto.time, nextBlink: from.auto.nextBlink };
        animId = null;
      }
      source = next;
      warned = false;
      over = readOver();
    },
    step(dt, s) {
      over = readOver() && s.anim !== null;
      const top = ask(() => source?.pose(dt) ?? null, null);
      let want: FramePose = top ?? { bones: {}, slots: {} };
      if (over && s.anim) {
        if (animId !== null && animId !== s.anim.id) clock = { t: 0, hold: 0 };
        animId = s.anim.id;
        // 1 回きりの動きも、終わりまで行ったら頭へ（終わりで止まらない）。録っている間だけは、録った物と同じに、終わりの姿勢のまま
        const once = !s.anim.loop && ask(() => source?.once?.() ?? false, false);
        if (s.playing && once) clock = { t: Math.min(s.anim.duration, clock.t + Math.max(0, dt * s.speed || 0)), hold: 0 };
        else if (s.playing) clock = advanceClock(clock, dt * s.speed, s.anim.duration, true);
        else if (clock.t > s.anim.duration) clock = { t: s.anim.duration, hold: 0 };
        want = overlayPose(sampleAnimation(s.anim, clock.t), top);
      }
      const blink = ask(() => source?.blink() ?? true, true);
      return stepAuto(auto, s.c, s.t, want, dt, blink ? s.auto : { ...s.auto, blink: 0 });
    },
    seek(t) { clock = { t: Math.max(0, Number.isFinite(t) ? t : 0), hold: 0 }; },
  };
}
