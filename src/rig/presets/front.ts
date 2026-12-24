// 正面の動き。正面は奥行きの回転ができないので、足踏み・伸び縮み・傾きで表す。
// 約束: ひじ・ひざ・手首・足首の骨（前腕・すね・手・足）には tx・ty を打たない（関節が離れるため）。
//   脚の付け根（太もも）は、腰が動いた分を打ち消して足を地面に残す（ty→sy・tx→−tx・rot→−rot）。
import type { BoneTrack, RigAnimation } from '../types.ts';
import { LEG_RATIO, TAU, Z_FRONT, handSlots, loop, make, once, reshaped, tagAlways, tagSpan, zAt, zSpan } from './dsl.ts';
import type { Pt } from './dsl.ts';

const sin = Math.sin;
const cos = Math.cos;
const pos = (v: number): number => Math.max(0, v);

/** 左の関数 fn から左右の 2 本を作る。右は半周ずらし（rot・tx は符号も逆）。 */
function pair(bones: [string, string], prop: 'rot' | 'tx' | 'ty' | 'sx' | 'sy', dur: number, fn: (p: number) => number, n = 24): BoneTrack[] {
  const mirror = prop === 'rot' || prop === 'tx';
  return [
    loop(bones[0], prop, dur, fn, n),
    loop(bones[1], prop, dur, (p) => (mirror ? -fn(p + 0.5) : fn(p + 0.5)), n),
  ];
}

// ---- 歩き・走り（足踏み）----------------------------------------------------------------------

interface StepSpec {
  dur: number;
  bob: number; // 腰の上下（1 周に 2 回・上へ）
  sway: number; // 腰の左右
  tilt: number; // 腰の傾き（度）
  lift: number; // ひざを上げたときの太ももの縮み
  liftTy: number; // 足を上へ（unit の比）
  knee: number; // すねの縮み
  thighOut: number; // ひざを上げたときの外向き（度）
  armRot: number; // 腕の振り（度）
  armSy: number; // 腕の伸び縮み
  elbow: number; // ひじの曲げ（度。0 = 曲げない）
  elbowSwing: number;
  head: number;
}

function stepFront(id: string, name: string, s: StepSpec): RigAnimation {
  const d = s.dur;
  const lifted = (p: number): number => pos(sin(TAU * p)); // 左足が上がる 0..1
  const hipTy = (p: number): number => -s.bob * Math.abs(sin(TAU * p));
  const hipTx = (p: number): number => s.sway * sin(TAU * p);
  const hipRot = (p: number): number => s.tilt * sin(TAU * p);
  const tracks: BoneTrack[] = [
    loop('hip', 'ty', d, hipTy),
    loop('hip', 'tx', d, hipTx),
    loop('hip', 'rot', d, hipRot),
    loop('chest', 'rot', d, (p) => -0.55 * hipRot(p)),
    loop('chest', 'sy', d, (p) => 1 + 0.01 * Math.abs(sin(TAU * p))),
    loop('head', 'rot', d, (p) => -0.35 * hipRot(p) + s.head * sin(TAU * p + 1.2)),
    loop('head', 'ty', d, (p) => 0.004 * Math.abs(sin(TAU * p))),
    // 脚: 腰の動きを打ち消して足を地面に残し、片方ずつひざを上げる
    ...pair(['legUpperL', 'legUpperR'], 'sy', d, (p) => 1 - hipTy(p) / LEG_RATIO - s.lift * lifted(p)),
    ...pair(['legUpperL', 'legUpperR'], 'ty', d, (p) => -s.liftTy * lifted(p)),
    ...pair(['legUpperL', 'legUpperR'], 'tx', d, (p) => -hipTx(p)),
    ...pair(['legUpperL', 'legUpperR'], 'rot', d, (p) => -hipRot(p) + s.thighOut * lifted(p)),
    ...pair(['legLowerL', 'legLowerR'], 'sy', d, (p) => 1 - s.knee * lifted(p)),
    ...pair(['legLowerL', 'legLowerR'], 'rot', d, (p) => -4 * lifted(p)),
    // 腕: 脚と逆に小さく振る
    ...pair(['armUpperL', 'armUpperR'], 'rot', d, (p) => -s.armRot * sin(TAU * p) + 0.3 * hipRot(p)),
    ...pair(['armUpperL', 'armUpperR'], 'sy', d, (p) => 1 - s.armSy * sin(TAU * p)),
  ];
  if (s.elbow > 0) {
    // 内側（体のほう）へ曲げる。左は負・右は正
    tracks.push(...pair(['armLowerL', 'armLowerR'], 'rot', d, (p) => -s.elbow - s.elbowSwing * sin(TAU * p)));
  } else {
    tracks.push(...pair(['armLowerL', 'armLowerR'], 'rot', d, (p) => -2 * sin(TAU * p)));
  }
  return make(id, name, ['front'], d, true, tracks);
}

const walk = stepFront('walk', '歩き', {
  dur: 0.9, bob: 0.012, sway: 0.02, tilt: 2.5, lift: 0.16, liftTy: 0.03, knee: 0.06, thighOut: 3,
  armRot: 6, armSy: 0.05, elbow: 0, elbowSwing: 0, head: 1.2,
});

const run = stepFront('run', '走り', {
  dur: 0.5, bob: 0.03, sway: 0.028, tilt: 4, lift: 0.3, liftTy: 0.07, knee: 0.1, thighOut: 5,
  armRot: 12, armSy: 0.1, elbow: 14, elbowSwing: 9, head: 2,
});

// ---- ジャンプ --------------------------------------------------------------------------------

function jump(): RigAnimation {
  const d = 0.9;
  // 進み: 0 基準 → .14 しゃがむ → .3 跳ぶ（床を離れる）→ .5 頂点 → .7 着地 → .8 沈む → 1 基準
  const hipTy: Pt[] = [[0, 0], [0.14, 0.12], [0.3, -0.03, 'out'], [0.5, 0.0], [0.68, 0.0, 'in'], [0.76, 0.1, 'out'], [0.88, 0.02], [1, 0]];
  const hipTrack = once('hip', 'ty', d, hipTy);
  const tracks: BoneTrack[] = [
    once('root', 'ty', d, [[0, 0], [0.14, 0], [0.3, 0, 'out'], [0.5, -0.8, 'out'], [0.68, 0, 'in'], [1, 0]]),
    hipTrack,
    // 脚は腰の沈みを吸って縮む（足は床に残る）。空中ではたたむ
    once('legUpperL', 'sy', d, [[0, 1], [0.14, 0.78], [0.3, 1.05, 'out'], [0.5, 0.88], [0.68, 1.0, 'in'], [0.76, 0.76, 'out'], [0.9, 0.97], [1, 1]]),
    once('legUpperR', 'sy', d, [[0, 1], [0.14, 0.78], [0.3, 1.05, 'out'], [0.5, 0.88], [0.68, 1.0, 'in'], [0.76, 0.76, 'out'], [0.9, 0.97], [1, 1]]),
    once('legLowerL', 'sy', d, [[0, 1], [0.14, 0.9], [0.5, 0.88], [0.76, 0.9], [1, 1]]),
    once('legLowerR', 'sy', d, [[0, 1], [0.14, 0.9], [0.5, 0.88], [0.76, 0.9], [1, 1]]),
    once('legUpperL', 'rot', d, [[0, 0], [0.14, 6], [0.5, 12], [0.76, 6], [1, 0]]),
    once('legUpperR', 'rot', d, [[0, 0], [0.14, -6], [0.5, -12], [0.76, -6], [1, 0]]),
    // 腕: 後ろへ引く → 振り上げる → 降りる
    once('armUpperL', 'rot', d, [[0, 0], [0.14, 22], [0.32, 150, 'out'], [0.5, 165], [0.68, 110], [0.78, 24, 'out'], [0.92, 4], [1, 0]]),
    once('armUpperR', 'rot', d, [[0, 0], [0.14, -22], [0.32, -150, 'out'], [0.5, -165], [0.68, -110], [0.78, -24, 'out'], [0.92, -4], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.14, -8], [0.32, -10], [0.5, -16], [0.78, -6], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.14, 8], [0.32, 10], [0.5, 16], [0.78, 6], [1, 0]]),
    once('chest', 'sy', d, [[0, 1], [0.14, 0.96], [0.3, 1.03], [0.76, 0.96], [1, 1]]),
    once('head', 'ty', d, [[0, 0], [0.14, 0.012], [0.3, -0.01], [0.76, 0.012], [1, 0]]),
    once('head', 'rot', d, [[0, 0], [0.32, -3], [0.76, 2], [1, 0]]),
  ];
  return make('jump', 'ジャンプ', ['front', 'quarter'], d, false, tracks);
}

// ---- 攻撃（画面右の腕で斜めに振り下ろす）-------------------------------------------------------

function attack(): RigAnimation {
  const d = 0.6;
  // 進み: 0 → .4 振りかぶる（ため）→ .55 振り抜く → .75 余韻 → 1 基準
  const tracks: BoneTrack[] = [
    once('armUpperR', 'rot', d, [[0, 0], [0.4, -135, 'out'], [0.5, -140, 'linear'], [0.62, 28, 'in'], [0.78, 22], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.4, -80, 'out'], [0.5, -85], [0.62, -4, 'in'], [0.78, -8], [1, 0]]),
    once('handR', 'rot', d, [[0, 0], [0.4, -20], [0.62, 14], [1, 0]]),
    // 左の腕は逆へ引いてバランスをとる
    once('armUpperL', 'rot', d, [[0, 0], [0.4, 18], [0.62, -10], [0.78, 8], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.4, -12], [0.62, -4], [1, 0]]),
    // 胸のひねり: ためで少し反らし、振り抜きで前へ
    once('chest', 'rot', d, [[0, 0], [0.4, -9, 'out'], [0.5, -10], [0.62, 12, 'in'], [0.78, 8], [1, 0]]),
    once('chest', 'sy', d, [[0, 1], [0.4, 1.02], [0.62, 0.96], [0.78, 0.97], [1, 1]]),
    once('head', 'rot', d, [[0, 0], [0.4, 4], [0.62, -5], [1, 0]]),
    // 腰: ためで沈み、踏み込んで前へ（体が沈む）
    once('hip', 'ty', d, [[0, 0], [0.4, 0.035], [0.62, 0.075, 'in'], [0.78, 0.04], [1, 0]]),
    once('hip', 'tx', d, [[0, 0], [0.4, -0.015], [0.62, 0.035], [0.78, 0.02], [1, 0]]),
    once('hip', 'rot', d, [[0, 0], [0.4, -2], [0.62, 4], [1, 0]]),
    ...legsFollowHip([[0, 0], [0.4, 0.035], [0.62, 0.075, 'in'], [0.78, 0.04], [1, 0]], [[0, 0], [0.4, -0.015], [0.62, 0.035], [0.78, 0.02], [1, 0]],
      [[0, 0], [0.4, -2], [0.62, 4], [1, 0]], d),
  ];
  return make('attack', '攻撃', ['front', 'quarter'], d, false, tracks);
}

/** 腰の ty・tx・rot と同じ点を渡して、両脚の付け根が足を地面に残す打ち消しを作る。 */
function legsFollowHip(ty: readonly Pt[], tx: readonly Pt[], rot: readonly Pt[], d: number): BoneTrack[] {
  const out: BoneTrack[] = [];
  for (const b of ['legUpperL', 'legUpperR']) {
    out.push(once(b, 'sy', d, ty.map((p) => (p[2] ? [p[0], 1 - p[1] / LEG_RATIO, p[2]] : [p[0], 1 - p[1] / LEG_RATIO]) as Pt)));
    out.push(once(b, 'tx', d, tx.map((p) => (p[2] ? [p[0], -p[1], p[2]] : [p[0], -p[1]]) as Pt)));
    out.push(once(b, 'rot', d, rot.map((p) => (p[2] ? [p[0], -p[1], p[2]] : [p[0], -p[1]]) as Pt)));
  }
  return out;
}

// ---- 被ダメージ ------------------------------------------------------------------------------

function hit(): RigAnimation {
  const d = 0.5;
  const hipTx: Pt[] = [[0, 0], [0.18, 0.09, 'out'], [0.5, 0.06], [1, 0]];
  const hipRot: Pt[] = [[0, 0], [0.18, 4, 'out'], [0.5, 3], [1, 0]];
  const tracks: BoneTrack[] = [
    once('hip', 'tx', d, hipTx),
    once('hip', 'rot', d, hipRot),
    once('hip', 'ty', d, [[0, 0], [0.18, 0.015], [0.5, 0.01], [1, 0]]),
    once('chest', 'rot', d, [[0, 0], [0.18, -16, 'out'], [0.5, -10], [1, 0]]),
    once('chest', 'sy', d, [[0, 1], [0.18, 1.03], [0.5, 1.015], [1, 1]]),
    once('head', 'rot', d, [[0, 0], [0.18, -22, 'out'], [0.5, -12], [1, 0]]),
    once('head', 'ty', d, [[0, 0], [0.18, -0.01], [0.5, -0.005], [1, 0]]),
    once('armUpperL', 'rot', d, [[0, 0], [0.18, 38, 'out'], [0.5, 22], [1, 0]]),
    once('armUpperR', 'rot', d, [[0, 0], [0.18, -30, 'out'], [0.5, -16], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.18, -14], [0.5, -8], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.18, 14], [0.5, 8], [1, 0]]),
    once('legUpperL', 'sy', d, [[0, 1], [0.18, 1 - 0.015 / LEG_RATIO], [0.5, 1 - 0.01 / LEG_RATIO], [1, 1]]),
    once('legUpperR', 'sy', d, [[0, 1], [0.18, 1 - 0.015 / LEG_RATIO], [0.5, 1 - 0.01 / LEG_RATIO], [1, 1]]),
    once('legUpperL', 'tx', d, [[0, 0], [0.18, -0.09, 'out'], [0.5, -0.06], [1, 0]]),
    once('legUpperR', 'tx', d, [[0, 0], [0.18, -0.09, 'out'], [0.5, -0.06], [1, 0]]),
    once('legUpperL', 'rot', d, [[0, 0], [0.18, -4, 'out'], [0.5, -3], [1, 0]]),
    once('legUpperR', 'rot', d, [[0, 0], [0.18, -4, 'out'], [0.5, -3], [1, 0]]),
  ];
  return make('hit', '被ダメージ', ['front', 'quarter'], d, false, tracks,
    [tagSpan('eyeL', d, 'closed', 0.03, 0.8), tagSpan('eyeR', d, 'closed', 0.03, 0.8)]);
}

// ---- 倒れる（戻らない）------------------------------------------------------------------------

function down(): RigAnimation {
  const d = 1.0;
  // 進み: 0 → .2 ひざが落ちる → .75 横へ倒れる → 1 横たわって止まる
  const T = (pts: Pt[]) => (b: string, p: 'rot' | 'tx' | 'ty' | 'sx' | 'sy') => once(b, p, d, pts, { hold: true });
  const hipRot = T([[0, 0], [0.22, 3, 'out'], [0.78, 88, 'in'], [1, 88, 'out']]);
  const hipTy = T([[0, 0], [0.22, 0.28, 'out'], [0.78, 1.12, 'in'], [1, 1.12]]);
  const hipTx = T([[0, 0], [0.22, 0.02], [0.78, -0.42, 'in'], [1, -0.42]]);
  const tracks: BoneTrack[] = [
    hipRot('hip', 'rot'), hipTy('hip', 'ty'), hipTx('hip', 'tx'),
    // ひざが落ちる（腰の沈みに合わせて脚が縮み、倒れる間にまた伸びる）
    once('legUpperL', 'sy', d, [[0, 1], [0.22, 0.8, 'out'], [0.78, 0.9], [1, 0.9]], { hold: true }),
    once('legUpperR', 'sy', d, [[0, 1], [0.22, 0.8, 'out'], [0.78, 0.9], [1, 0.9]], { hold: true }),
    once('legUpperL', 'rot', d, [[0, 0], [0.22, 5], [0.78, 8], [1, 8]], { hold: true }),
    once('legUpperR', 'rot', d, [[0, 0], [0.22, -5], [0.78, -2], [1, -2]], { hold: true }),
    once('chest', 'rot', d, [[0, 0], [0.22, -6, 'out'], [0.78, -2], [1, -2]], { hold: true }),
    once('head', 'rot', d, [[0, 0], [0.22, -12, 'out'], [0.78, 8], [1, 8]], { hold: true }),
    once('armUpperL', 'rot', d, [[0, 0], [0.22, 30, 'out'], [0.78, 14], [1, 14]], { hold: true }),
    once('armUpperR', 'rot', d, [[0, 0], [0.22, -30, 'out'], [0.78, 4], [1, 4]], { hold: true }),
    once('armLowerL', 'rot', d, [[0, 0], [0.22, -10], [0.78, -6], [1, -6]], { hold: true }),
    once('armLowerR', 'rot', d, [[0, 0], [0.22, 10], [0.78, 6], [1, 6]], { hold: true }),
    // しっぽは足の側へ寝かせ、耳は寝かせる（絵が無ければ何も起きない）
    once('tail', 'rot', d, [[0, 0], [0.22, 20, 'out'], [0.78, -62, 'in'], [1, -66]], { hold: true }),
    once('tailMid', 'rot', d, [[0, 0], [0.78, -8], [1, -14]], { hold: true }), once('tailTip', 'rot', d, [[0, 0], [0.78, -8], [1, -14]], { hold: true }),
    once('earL', 'rot', d, [[0, 0], [0.22, -30, 'out'], [1, -20]], { hold: true }), once('earR', 'rot', d, [[0, 0], [0.22, 30, 'out'], [1, 20]], { hold: true }),
  ];
  const a = make('down', '倒れる', ['front', 'quarter'], d, false, tracks,
    [tagSpan('eyeL', d, 'closed', 0.2, null), tagSpan('eyeR', d, 'closed', 0.2, null)]);
  // 素体ごとに体の厚みが違うので、腰の沈みでなく接地（一番低い点を足の裏の高さに）で地面に付ける
  a.ground = 'lock';
  return a;
}

// ---- 喜ぶ（繰り返し）-------------------------------------------------------------------------

function joy(): RigAnimation {
  const d = 1.0;
  const h = (p: number): number => Math.abs(sin(TAU * p)); // 2 回跳ねる（0 = 着地・1 = 頂点）
  const c = (p: number): number => (1 - h(p)) ** 3; // 着地の沈み
  const hipTy = (p: number): number => 0.05 * c(p);
  const tracks: BoneTrack[] = [
    loop('root', 'ty', d, (p) => -0.15 * h(p)),
    loop('hip', 'ty', d, hipTy),
    loop('legUpperL', 'sy', d, (p) => 1 - hipTy(p) / LEG_RATIO - 0.1 * h(p)),
    loop('legUpperR', 'sy', d, (p) => 1 - hipTy(p) / LEG_RATIO - 0.1 * h(p)),
    loop('legLowerL', 'sy', d, (p) => 1 - 0.05 * h(p)),
    loop('legLowerR', 'sy', d, (p) => 1 - 0.05 * h(p)),
    // 両腕を上げて、跳ぶときにさらに伸ばす
    loop('armUpperL', 'rot', d, (p) => 138 + 14 * h(p)),
    loop('armUpperR', 'rot', d, (p) => -(138 + 14 * h(p))),
    loop('armLowerL', 'rot', d, (p) => 10 - 8 * h(p)),
    loop('armLowerR', 'rot', d, (p) => -(10 - 8 * h(p))),
    loop('chest', 'sy', d, (p) => 1 + 0.03 * h(p) - 0.02 * c(p)),
    loop('head', 'ty', d, (p) => 0.012 * c(p)),
    loop('head', 'rot', d, (p) => 4 * sin(TAU * p / 1)),
  ];
  return make('joy', '喜ぶ', ['front', 'quarter'], d, true, tracks, [tagAlways('mouth', 'open')]);
}

// ---- 手を振る（繰り返し・画面右の腕）---------------------------------------------------------

function wave(): RigAnimation {
  const d = 1.2;
  const tracks: BoneTrack[] = [
    loop('armUpperR', 'rot', d, (p) => -128 + 4 * sin(TAU * p * 3 + 0.8)),
    loop('armLowerR', 'rot', d, (p) => -48 + 22 * sin(TAU * p * 3)),
    loop('handR', 'rot', d, (p) => 10 * sin(TAU * p * 3 - 0.9)),
    loop('chest', 'rot', d, (p) => -2 - 0.8 * cos(TAU * p * 3)),
    loop('head', 'rot', d, (p) => -7 + 1 * sin(TAU * p * 3)),
    loop('armUpperL', 'rot', d, (p) => 3 + 0.6 * sin(TAU * p)),
    loop('hip', 'ty', d, (p) => 0.004 * (1 - cos(TAU * p * 3))),
  ];
  return make('wave', '手を振る', ['front', 'quarter'], d, true, tracks);
}

// ---- うなずく ------------------------------------------------------------------------------

function nod(): RigAnimation {
  const d = 0.8;
  // 進み: 2 回（.1 下 → .3 戻る → .5 下 → .75 戻る）
  const ty = (a: number): Pt[] => [[0, 0], [0.18, a, 'out'], [0.4, 0.002], [0.62, a, 'out'], [0.85, 0], [1, 0]];
  const tracks: BoneTrack[] = [
    once('head', 'ty', d, ty(0.034)),
    once('head', 'sy', d, [[0, 1], [0.18, 0.95, 'out'], [0.4, 0.995], [0.62, 0.95, 'out'], [0.85, 1], [1, 1]]),
    once('head', 'rot', d, [[0, 0], [0.18, 2], [0.4, 0], [0.62, 2], [0.85, 0], [1, 0]]),
    once('chest', 'rot', d, [[0, 0], [0.18, 1.2], [0.4, 0.2], [0.62, 1.2], [0.85, 0], [1, 0]]),
    once('neck', 'sy', d, [[0, 1], [0.18, 0.96, 'out'], [0.4, 0.995], [0.62, 0.96, 'out'], [0.85, 1], [1, 1]]),
  ];
  return make('nod', 'うなずく', ['front', 'quarter'], d, false, tracks);
}

export const FRONT_PRESETS: readonly RigAnimation[] = [walk, run, jump(), attack(), hit(), down(), joy(), wave(), nod()];

// ---- 斜めの形（斜めの一覧でだけ、同じ id の上の動きと替わる。index.ts の animationsFor）-----------------------------
// 斜めは腕が頭の奥に描かれるので、正面と同じ角度で上げた手は、頭の大きい素体では頭の後ろに隠れる。前へ出すだけだと、今度は目と口に掛かる。
// そこで、上腕は肩の高さで外へ開き、前腕を立てて手を顔の輪郭の外に置き、前腕と手だけを頭より手前に描く
// （肩は胴の後ろのまま。持ち物も元の描く順のままなので、振り上げた剣が顔の前を横切らない）。
// 高さは、頭の大きい SD でも手が目と口に掛からない所まで: いちばん上げた所で、奥（右）は上腕 100 度 + 前腕 24 度、手前（左）は 118 度 + 20 度
// （顔が右を向いているので、奥の手の方が目に近い）。

/** 奥の手を頬の横で振る（頭を反対の側へ傾けているので、前腕は 50 度まで立てても目に掛からない）。 */
function waveQuarter(): RigAnimation {
  const a = wave(); const d = a.duration;
  return reshaped(a, [
    loop('armUpperR', 'rot', d, (p) => -92 + 4 * sin(TAU * p * 3 + 0.8)),
    loop('armLowerR', 'rot', d, (p) => -30 + 20 * sin(TAU * p * 3)),
  ], handSlots('R').map((s) => zAt(s, [[0, Z_FRONT]])));
}

/** 両手を顔の両わきへ上げて跳ねる。 */
function joyQuarter(): RigAnimation {
  const a = joy(); const d = a.duration;
  const h = (p: number): number => Math.abs(sin(TAU * p)); // 0 = 着地・1 = 頂点（joy と同じ）
  return reshaped(a, [
    loop('armUpperL', 'rot', d, (p) => 104 + 14 * h(p)),
    loop('armUpperR', 'rot', d, (p) => -(90 + 10 * h(p))),
    loop('armLowerL', 'rot', d, (p) => 30 - 10 * h(p)),
    loop('armLowerR', 'rot', d, (p) => -(36 - 12 * h(p))),
  ], handSlots('LR').map((s) => zAt(s, [[0, Z_FRONT]])));
}

/** 奥の手を頭の横へ構えて、画面の右へ振り下ろす（正面の形のままだと、振り抜いた手が胴の後ろへ入る）。 */
function attackQuarter(): RigAnimation {
  const a = attack(); const d = a.duration;
  return reshaped(a, [
    once('armUpperR', 'rot', d, [[0, 0], [0.4, -88, 'out'], [0.5, -92, 'linear'], [0.62, -52, 'in'], [0.78, -26], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.4, -36, 'out'], [0.5, -34], [0.62, 4, 'in'], [0.78, 2], [1, 0]]),
  ], handSlots('R').map((s) => zSpan(s, d, Z_FRONT, 0.12, 0.9)));
}

/** 両手を顔の両わきへ振り上げて跳ぶ。 */
function jumpQuarter(): RigAnimation {
  const a = jump(); const d = a.duration;
  return reshaped(a, [
    once('armUpperL', 'rot', d, [[0, 0], [0.14, 22], [0.32, 106, 'out'], [0.5, 116], [0.68, 88], [0.78, 24, 'out'], [0.92, 4], [1, 0]]),
    once('armUpperR', 'rot', d, [[0, 0], [0.14, -22], [0.32, -92, 'out'], [0.5, -100], [0.68, -80], [0.78, -24, 'out'], [0.92, -4], [1, 0]]),
    once('armLowerL', 'rot', d, [[0, 0], [0.14, -8], [0.32, 30], [0.5, 22], [0.68, 20], [0.78, -6], [1, 0]]),
    once('armLowerR', 'rot', d, [[0, 0], [0.14, 8], [0.32, -32], [0.5, -24], [0.68, -20], [0.78, 6], [1, 0]]),
  ], handSlots('LR').map((s) => zSpan(s, d, Z_FRONT, 0.18, 0.8)));
}

export const FRONT_QUARTER_FORMS: readonly RigAnimation[] = [jumpQuarter(), attackQuarter(), joyQuarter(), waveQuarter()];
