// 録った後のまとめ（画面の無い関数）: 口を、録った音から作り直す・音を敷く・今の動きに重ねる・撮った動画の顔を動きにする。
// 仕様は docs/assetmaker/pro-ui-spec.md §5.3・§5.6。計算は live/*・src/voice・src/ai/mouth.ts・compose.ts の物を使い、ここは順番だけを決める。
import { mouthForVoice } from '../ai/mouth.ts';
import type { Pcm } from '../scene/mix.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import { toMono } from '../voice/index.ts';
import type { MouthKey, MouthOptions, VowelProfile } from '../voice/index.ts';
import { composeMotion, maskBones, stretchMotion } from './compose.ts';
import { lipSyncMotion, MOUTH_SLOT } from './lipsync.ts';
import { calibrate, faceToLive } from './live/map.ts';
import { createLiveSource } from './live/source.ts';
import type { FaceCalib, FaceRaw, LiveOptions, RecordOptions } from './live/types.ts';
import { duplicateMotion, newMotion } from './motion-edit.ts';
import { KEY_SNAP, MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import type { RigAnimation, RigCharacter, RigFamily, RigStore, RigTemplate } from './types.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

/** 音のいちばん大きい所がこれより小さければ、何も入っていない（マイクの消音など）とみなす。 */
const NOTHING = 0.002;
/** 重ねる両端を、元の動きとなじませる秒。 */
const BLEND = 0.15;

/** 動きの長さに切った音。何も入っていなければ null。 */
export function cutSound(p: Pcm, seconds: number): Pcm | null {
  const length = Math.min(p.length, Math.round(seconds * AUDIO_RATE));
  if (!(length > 0)) return null;
  const channels = p.channels.slice(0, 2).map((c) => (c.length === length ? c : c.slice(0, length)));
  return channels.some((c) => c.some((v) => Math.abs(v) >= NOTHING)) ? { channels, length } : null;
}

/** 録れた物（1 回分）。 */
export interface TakeParts {
  name: string;
  /** 録った動き（LiveRig.stopRecord の結果）。null = 何も動かなかった。 */
  motion: RigAnimation | null;
  /** 録った長さ（秒）。声だけが録れた時の、動きの長さになる。 */
  seconds: number;
  /** 録った音（48 kHz）と、その名前。null = 音は録っていない。 */
  sound: Pcm | null; soundName: string;
  character: RigCharacter; family: RigFamily;
  /** 口を動かす（切ってあれば、音は敷くだけ）。 */
  talk: boolean;
  /** 口の強さ（「動かす所と強さ」の 0〜2）。声から作る口にも掛ける。 */
  gain: number;
  /** 録った動きの口に、声のほかの物（キー・カメラ）で動かした所がある。声が聞こえなければ、その口を残す。 */
  ownMouth: boolean;
  options: MouthOptions; profile: VowelProfile | null; signal?: AbortSignal;
}
/** still = 声から作った口だけを除いた動き（keepSound で使う）。声の口が無ければ、motion と同じ物。 */
export interface Take { readonly motion: RigAnimation; readonly still: RigAnimation; readonly guide: RigGuide | null }

/** 口（と下あご）だけを、mouth の物に入れ替える。mouth が空なら、口は動かさない（描いたまま）。 */
function putMouth(a: RigAnimation, mouth: readonly MouthKey[], i: TakeParts): RigAnimation {
  const { duration, name } = a; const { view, slots } = i.character;
  const said = mouth.length ? lipSyncMotion(view, { name, duration, mouth, family: i.family, character: i.character }) : newMotion(view, { name, duration, loop: false, family: i.family });
  const over = slots.jaw?.variants.length ? said : { ...said, tracks: said.tracks.filter((x) => x.bone !== 'jaw') }; // 下あごの絵が無いキャラクターに、下あごのキーを足さない
  return composeMotion(a, over, { mask: 'mouth', mode: 'replace', start: 0, amount: 1, fade: 0, repeat: false });
}

/** 録った動きと音 → 仕上げた動きと、敷く音。口は、声が聞こえれば、録った音から作り直す。動きも声も無ければ null。中止の時だけ投げる。 */
export async function finishTake(i: TakeParts): Promise<Take | null> {
  const duration = i.motion?.duration ?? Math.min(MOTION_MAX_SECONDS, Math.max(MOTION_MIN_SECONDS, Math.ceil(i.seconds / KEY_SNAP - 1e-3) * KEY_SNAP));
  let motion = i.motion ?? newMotion(i.character.view, { name: i.name, duration, loop: false, family: i.family }); let still = motion;
  const sound = i.sound && cutSound(i.sound, duration);
  if (sound && i.talk) {
    const { mouth: said } = await mouthForVoice({ pcm: toMono(sound.channels), rate: AUDIO_RATE }, { options: i.options, profile: i.profile, signal: i.signal });
    const mouth = said.map((k) => (k.level ? { ...k, level: Math.round(Math.min(1, k.level * i.gain) * 100) / 100 } : k)); // 演じている間と同じ開きに（live/pose.ts と同じ: 1 まで・0 なら動かさない）
    const heard = i.gain > 0 && mouth.some((k) => k.tag === 'open');
    if (heard || !i.ownMouth) { still = putMouth(motion, [], i); motion = heard ? putMouth(motion, mouth, i) : still; } // 声が無いのに開いた口は、雑音で動いた物
  }
  if (!motion.tracks.length && !motion.slotTracks?.length) return null;
  return { motion, still, guide: sound && { name: i.soundName, pcm: sound, offset: 0, volume: 1 } };
}

/** 録った動きを、今の動きの上に足す（今の動きは、録った長さまで伸ばす。輪が 20 秒に収まらなければ、途中で切って繰り返しを切る）。プリセットは、name の名前で複製してから。何も変わらなければ null。 */
export function layTake(base: RigAnimation, take: RigAnimation, name: string): RigAnimation | null {
  const long = stretchMotion(base.builtin ? duplicateMotion(base, { name }) : base, take.duration);
  const head = maskBones('head', base.family); const mask = take.tracks.every((x) => head.has(x.bone)) ? 'head' : 'all'; // 体も動かしていれば、全部
  const out = composeMotion(long, take, { mask, mode: 'add', start: 0, amount: 1, fade: BLEND, repeat: false });
  return out === long ? null : out;
}

/** 今の音のままにする（録った音を敷かない）時に、base へ重ねる物: base に口が在れば、その音に合っている口を残す。無ければ（曲や効果音だけの動き）、演じた口も入れる。 */
export const keepSound = (base: RigAnimation, t: Take): RigAnimation => (base.slotTracks?.some((s) => s.slot === MOUTH_SLOT && s.tags?.length) ? t.still : t.motion);

/** 自分の動きに重ねて、音も替えた 1 回: 重ねる前と後の動きと、その時に敷いてあった音。 */
export interface Laid { readonly before: RigAnimation; readonly after: RigAnimation; readonly was: RigGuide | null; readonly now: RigGuide }
/** 重ねた 1 手を元に戻す・やり直す時に、敷いた音も合わせる（音は履歴に入らないため）。その後で音を替えた・外したなら、触らない。戻り値で外す。 */
export function followSound(store: Pick<RigStore, 'motions' | 'subscribe'>, guide: Pick<RigGuideStore, 'get' | 'set'>, s: Laid): () => void {
  const { id } = s.after; let laid = true; let here: RigGuide | null = s.now; let other = s.was; // 今の側の音・もう片方の側の音
  return store.subscribe((what) => {
    if (what !== 'motions' || store.motions.find((m) => m.id === id) !== (laid ? s.before : s.after)) return;
    const now = guide.get(id); if (now?.pcm !== here?.pcm) return;
    laid = !laid; here = other; other = now; guide.set(id, here);
  });
}

// ---- 撮った動画 ----------------------------------------------------------------------------------

/** 動画から読んだ顔（readVideoFaces の結果）。raw = null は、顔が写っていないコマ。 */
export type FaceFrames = readonly { readonly t: number; readonly raw: FaceRaw | null }[];

/** 初めて顔が写ってから 1 秒ぶんを「正面」とみなす。その間に顔が動いている・見えないなら null。 */
export function frontOf(frames: FaceFrames): FaceCalib | null {
  const from = frames.find((f) => f.raw)?.t ?? 0;
  const c = calibrate(frames.flatMap(({ t, raw }) => (raw && t < from + 1 ? [raw] : [])));
  return typeof c === 'string' ? null : c;
}

/** 動画の顔を、カメラで演じた時と同じ道（鏡・見失い・なめらかさ・間引き）で動きにする。時計は、動画の時刻。 */
export function recordFaces(frames: FaceFrames, d: { character: RigCharacter; template: RigTemplate; options: LiveOptions; calib: FaceCalib | null; record: RecordOptions; mouth: MouthOptions }): RigAnimation | null {
  let now = 0;
  const rig = createLiveSource({ character: () => d.character, template: () => d.template, options: () => d.options, now: () => now });
  rig.startRecord(d.record);
  for (const { t, raw } of frames) {
    const dt = t - now; now = t;
    rig.setFace(raw && faceToLive(raw, d.calib, d.options), t); rig.pose(dt);
  }
  return rig.stopRecord(d.mouth);
}
