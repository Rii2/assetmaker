// ③「セリフから口パクを作る」の純粋な部分（DOM・CSS を読まない。Node で試験する）。docs/assetmaker/pro-ui-spec.md §7。
import { AUDIO_RATE } from '../scene/types.ts';
import type { Pcm } from '../scene/mix.ts';
import type { MouthKey } from '../voice/types.ts';
import { composeMotion, stretchMotion } from './compose.ts';
import { mouthName, pickAttachment } from './family.ts';
import { GUIDE_MAX_LENGTH } from './guide-store.ts';
import { MOUTH_READINESS_TEXT, MOUTH_SLOT, mouthReadiness, mouthShapes } from './lipsync.ts';
import { setDuration } from './motion-edit.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import { MOUTH_SHAPES } from './types.ts';
import type { MouthShape, RigAnimation, RigCharacter } from './types.ts';

/** 作り方の札: 声のエンジンで声を作る・声のファイルを使う・声は無しで文字だけ。 */
export type VoiceWay = 'synth' | 'file' | 'text';
export const VOICE_WAYS: readonly { v: VoiceWay; t: string }[] = [{ v: 'synth', t: '声を作る' }, { v: 'file', t: '声のファイル' }, { v: 'text', t: '文字だけ' }];
/** 行き先: 新しい動き・今選んでいる動きの口。 */
export type VoiceAim = 'new' | 'current';
export const VOICE_AIMS: readonly { v: VoiceAim; t: string }[] = [{ v: 'new', t: '新しい動きにする' }, { v: 'current', t: '今の動きの口にする' }];

export const TEXT_HOW = '文字だけから作りました（音は入りません）';
/** できた動きを、頭から見せるボタン。 */
export const watchText = (sound: boolean): string => (sound ? '口と一緒に聞く' : '動かして見る');
export const SOUND_IN_VIDEO = 'MP4 と WebM には、この声も入ります';
export const NO_AIM_TEXT = '「今の動きの口にする」は、動きを選ぶと使えます';
/** 「今の動きの口にする」の時に、何がどうなるかの 1 行。 */
export function aimText(cur: Pick<RigAnimation, 'name' | 'builtin'> | null, hasSound: boolean): string {
  if (!cur) return NO_AIM_TEXT;
  if (cur.builtin) return `「${cur.name}」を複製して、口を付けます`;
  return hasSound ? `「${cur.name}」の口と音を替えます` : `「${cur.name}」の口を替えます`;
}

// ---- 声 ------------------------------------------------------------------------------------------

const NAME_MAX = 20;
/** 動きに敷く音の名前（セリフの頭。長ければ 20 字で切る）。 */
export function soundName(title: string): string {
  const chars = [...title.replace(/\s+/g, ' ').trim()];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('')}…` : chars.join('') || '声';
}

export const LONG_VOICE_TEXT = `長いので、初めの ${MOTION_MAX_SECONDS} 秒を使います`;
/** 初めの max 秒だけにする（短ければ同じ物を返す）。 */
export function cutPcm(p: Pcm, max: number): Pcm {
  const n = Math.round(max * AUDIO_RATE);
  return p.length <= n ? p : { channels: p.channels.map((c) => c.slice(0, n)), length: n };
}

/**
 * 作った声 a が、動きに敷いてある音 b と同じ音か。音の置き場は、読み直し・包み・ほかの窓を通ると Int16 で書いた別の配列になるので、中身で比べる
 * （±1 に収めて、差が 1/32767 まで。置き場は 60 秒・2 本までなので、長い声はそこまで）。
 */
export function samePcm(a: Pcm, b: Pcm): boolean {
  if (a === b) return true;
  if (b.length !== Math.min(a.length, GUIDE_MAX_LENGTH) || b.channels.length !== Math.min(2, a.channels.length)) return false;
  const near = 1 / 32767 + 1e-6, cut = (v: number): number => Math.min(1, Math.max(-1, v));
  return b.channels.every((c, n) => { const o = a.channels[n]; for (let i = 0; i < b.length; i++) if (Math.abs(cut(o[i]) - cut(c[i])) > near) return false; return true; });
}

/** 口の印を by 秒ずらす（音を置いた時刻に合わせる）。動きの頭より前へ出た分は、頭で効いている 1 つだけを残す。 */
export function shiftMouth(mouth: readonly MouthKey[], by: number): MouthKey[] {
  if (by === 0) return [...mouth];
  const moved = mouth.map((k) => ({ ...k, t: k.t + by })), first = moved.findLastIndex((k) => k.t <= 0);
  return first < 0 ? moved : [{ ...moved[first], t: 0 }, ...moved.slice(first + 1)];
}

// ---- 今の動きに口を付ける ----------------------------------------------------------------------

export const LOOP_CUT_TEXT = '繰り返しを切りました';

/**
 * 動きの口と下あごだけを、口パクの動き lip の物に替える。声より短い動きは、先に声の終わりまで伸ばす（繰り返す動きは周を並べる・1 回きりは終わりの姿勢のまま。輪が 20 秒に収まらなければ、最後の周を途中で切って、繰り返しを切る）。
 * 声の後は、口を閉じたままにする（前のセリフの口や、今の見た目の口が、終わりだけ覗かない）。
 */
export function putMouth(base: RigAnimation, lip: RigAnimation): RigAnimation {
  const long = stretchMotion(base, lip.duration);
  const whole = long.duration > lip.duration ? setDuration(lip, long.duration, 'trim') : lip;
  return composeMotion(long, whole, { mask: 'mouth', mode: 'replace', start: 0, amount: 1, fade: 0, repeat: false });
}
/** できた動きの長さと、伸ばす時に起きた事。base = 付ける前の動き（新しい動きなら null）・voice = 声の長さ（秒）。 */
export function lengthText(base: Pick<RigAnimation, 'loop'> | null, made: Pick<RigAnimation, 'loop' | 'duration'>, voice: number): string {
  return `（${made.duration.toFixed(1)} 秒）${base?.loop && !made.loop ? `。${LOOP_CUT_TEXT}` : ''}${voice > MOTION_MAX_SECONDS ? `。${MOTION_MAX_SECONDS} 秒より後は入りません` : ''}`;
}

// ---- 足りない口の絵 ------------------------------------------------------------------------------

const KANA: Readonly<Record<MouthShape, string>> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お', n: 'ん' };
const quoted = (list: readonly string[]): string => [...new Set(list)].map((s) => `「${s}」`).join('');
/** 口の絵が足りない時に、何がどう代わるかの 1 行（足りていれば空）。shapes = あいうえおの形を使うか。 */
export function mouthGapText(c: RigCharacter | null | undefined, shapes: boolean): string {
  const ready = mouthReadiness(c), content = c?.slots[MOUTH_SLOT], n = content?.variants.length ?? 0;
  if (ready === 'no-mouth' || ready === 'no-closed') return MOUTH_READINESS_TEXT[ready];
  if (ready === 'no-open') return n > 1 ? '口の「開き」の絵が無いので、口の形は伸び縮みで表します' : '口の絵が 1 枚なので、口の形は伸び縮みで表します';
  const have = mouthShapes(c), vowels = MOUTH_SHAPES.filter((s) => s !== 'n'), miss = vowels.filter((s) => !have.includes(s));
  if (!shapes || !miss.length || !content) return '';
  if (miss.length === vowels.length) return n > 1 ? '「あいうえお」の口の絵が無いので、開きと閉じで表します' : '';
  // 選び方は描く時と同じ（pickAttachment）。「出さない」口でも、代わりの絵は同じ
  const subs = miss.flatMap((s) => {
    const a = pickAttachment(MOUTH_SLOT, { ...content, active: Math.max(0, content.active) }, { shape: s, tag: 'open' });
    if (!a) return [];
    const to = mouthName(a.name).shape;
    return [to ? KANA[to] : a.name];
  });
  return `${quoted(miss.map((s) => KANA[s]))}の絵が無いので、${quoted(subs)}で代わります`;
}
