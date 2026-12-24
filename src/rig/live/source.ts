// カメラの顔・マイクの声・手の操作を 1 つにまとめて、ステージへ毎コマの姿勢を渡す（RigLiveSource）。録りもここ。
// 契約は docs/assetmaker/pro-contract.md §4。DOM を触らない。時刻は秒（now は performance.now() / 1000。setFace の at も同じ時計で渡す）。
//
//   顔（setFace）→ 見失いの扱い ─┐
//   手（setManual）─────────┼→ 1 つに混ぜる → なめらかに → livePose → ステージ・録り
//   声（setMouth）──────────┘
// 混ぜ方: 向き・かしげ・視線・体は足し算。まぶたは、閉じている方。まゆは顔だけ。口は 1 か所からだけ取る（下の pickMouth）。
import type { FramePose, RigAnimation, RigCharacter, RigTemplate } from '../types.ts';
import type { RigLiveSource } from '../ui-types.ts';
import type { MouthOptions } from '../../voice/index.ts';
import { createLiveFilter, createLiveTracker } from './filter.ts';
import { livePose, liveRise } from './pose.ts';
import { createRecorder } from './record.ts';
import type { Recorder } from './record.ts';
import { MOTION_MAX_SECONDS } from '../pose-types.ts';
import { LIVE_REST } from './types.ts';
import type { LiveMouth, LiveOptions, LiveParams, RecordOptions } from './types.ts';

/** 口を動かしている物（画面に「どれが口を動かしているか」を出すため）。null = どれも動かしていない（口の絵は、いつものまま）。 */
export type MouthFrom = 'mic' | 'manual' | 'camera';

export interface LiveRig extends RigLiveSource {
  /** 1 コマ進めて、今の姿勢を返す（null は返さない）。録りも、この時に 1 コマ入る。 */
  pose(dt: number): FramePose;
  /** カメラの顔。null = 顔が写っていない。at = 撮った時刻（秒）。見失いは、届いた時刻から数える（読むのが遅い PC で、顔が在るのに「見えない」とちらつかないように）。 */
  setFace(p: LiveParams | null, at: number): void;
  /** マイクの口。null = マイクを使っていない。声が無い間は { shape: 'n', level: 0 } を渡し続ける。 */
  setMouth(m: LiveMouth | null): void;
  /** 手の操作（manualParams の結果）。null = 使っていない。 */
  setManual(p: LiveParams | null): void;
  startRecord(o: RecordOptions): void;
  /** 録った動き。録っていない・何も動かなかった時は null。mouth = 口の間引きの設定。 */
  stopRecord(mouth?: Partial<MouthOptions>): RigAnimation | null;
  /** 録っている間 true。20 秒で自分から false になる（録れた物は stopRecord で受け取る）。 */
  readonly recording: boolean;
  /** 録れた長さ（秒）。録り始める前と、受け取った後は 0。 */
  readonly seconds: number;
  /** 今（最後の pose の時）の口と、それを動かしている物・顔が見えているか。 */
  readonly mouth: LiveMouth; readonly mouthFrom: MouthFrom | null; readonly seen: boolean;
}

/** マイクの口が届かなくなってから、口を閉じるまで（秒）。 */
const MIC_STALE = 0.3;
const SHUT: LiveMouth = { shape: 'n', level: 0 };
const opened = (m: LiveMouth | null | undefined): m is LiveMouth => !!m && m.shape !== 'n' && m.level > 0;

export function createLiveSource(d: { character(): RigCharacter; template(): RigTemplate; options(): LiveOptions; now?(): number }): LiveRig {
  const now = d.now ?? ((): number => performance.now() / 1000);
  const tracker = createLiveTracker(); const filter = createLiveFilter();
  let mic: LiveMouth | null = null; let micAt = 0; let hand: LiveParams | null = null;
  let mouth = SHUT; let from: MouthFrom | null = null; let seen = false;
  let recorder: Recorder | null = null; let began = 0;
  let target: { character: RigCharacter; view: RigCharacter['view']; family: RigTemplate['family'] } | null = null;

  /** 口を動かす物を 1 つ選ぶ: 鳴っているマイク → 押しているキー → マイク（閉じた口）→ カメラ。マイクがある間、カメラの口は使わない（2 つの遅れが混ざって口がばたつく）。 */
  function pickMouth(face: LiveParams, at: number): [LiveMouth, MouthFrom | null] {
    if (mic && at - micAt <= MIC_STALE && opened(mic)) return [mic, 'mic'];
    if (hand && opened(hand.mouth)) return [hand.mouth, 'manual'];
    if (mic) return [SHUT, 'mic'];
    return seen ? [face.mouth, 'camera'] : [SHUT, null];
  }

  return {
    setFace(p) { tracker.push(p, now()); },
    setMouth(m) { mic = m ? { shape: m.shape, level: m.level } : null; micAt = now(); },
    setManual(p) { hand = p; },
    pose(dt): FramePose {
      const at = now(); const o = d.options(); const c = d.character(); const t = d.template();
      const got = tracker.at(at); const f = got.params; seen = got.seen;
      [mouth, from] = pickMouth(f, at);
      const h = hand ?? LIVE_REST;
      // まぶたの強さは、閉じる線・開く線（filter.ts）の前に掛ける。後で掛けると、強さを変えた時に境目で絵がちらつく
      const lids = o.gain.lids >= 0 ? o.gain.lids : 1;
      const lid = (face: number, press: number): number => (press > 0 ? Math.max(face * lids, press) : face * lids);
      const p = filter.step({
        ...f, turnX: f.turnX + h.turnX, turnY: f.turnY + h.turnY, roll: f.roll + h.roll, gazeX: f.gazeX + h.gazeX, gazeY: f.gazeY + h.gazeY,
        lidL: lid(f.lidL, h.lidL), lidR: lid(f.lidR, h.lidR), shiftX: f.shiftX + h.shiftX, shiftY: f.shiftY + h.shiftY, mouth,
      }, dt, o.smooth);
      const pose = livePose(c, t, p, {
        ...o, gain: { ...o.gain, lids: 1 }, parts: from ? o.parts : { ...o.parts, mouth: false }, // 口を動かす物が無ければ、口の絵はいつものまま
      }, liveRise(c, t));
      if (recorder) recorder.push(at - began, pose);
      return pose;
    },
    blink: () => !(seen && d.options().parts.lids),
    startRecord(o) {
      const character = d.character();
      recorder = createRecorder(o); began = now(); target = { character, view: character.view, family: d.template().family };
    },
    stopRecord(options) {
      const r = recorder; const to = target;
      recorder = null; target = null;
      return r && to ? r.finish({ ...to, mouth: options }) : null;
    },
    get recording() { return !!recorder && recorder.seconds < MOTION_MAX_SECONDS; },
    get seconds() { return recorder?.seconds ?? 0; },
    get mouth() { return { ...mouth }; }, get mouthFrom() { return from; }, get seen() { return seen; },
  };
}
