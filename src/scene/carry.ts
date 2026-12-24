// 10 アニメで見ている動きと、それに敷いた音を、11 動画のカットに置く計算。契約は docs/assetmaker/pro-contract.md §11。DOM・乱数・時計なし・Node で試験できる。
// 音は WAV にした物を受け取る（途中から始まる音の頭を切るのも、WAV にするのも、画面の側 = panel.ts）。
import { mouthName, pickAttachment, pickHolds, variantTag, wornAlts } from '../rig/family.ts';
import { MOUTH_SLOT } from '../rig/lipsync.ts';
import type { RigAnimation, RigCharacter, SwapKey } from '../rig/types.ts';
import { mouthFromText } from '../voice/index.ts';
import { addActor, addClip, addLine, addSound, cutOf, putMotion, setClip, setCutDuration, setLine, setLineMouth, setLineVoice, setMotion } from './edit.ts';
import { castMotions } from './pose-track.ts';
import { SCENE_MAX_CLIPS, SCENE_MAX_LINES, SCENE_MAX_SOUNDS } from './types.ts';
import type { MouthKey, SceneProject } from './types.ts';

/** アニメから持って来る物。 */
export interface Carry {
  /** 見ている動き。 */
  motionId: string;
  /** 敷いた音。bytes = encodeWav した物・offset = 動きの頭から音の頭まで（秒・0 以上）・text = セリフの文（無ければ空）。 */
  sound: { name: string; bytes: Uint8Array; seconds: number; offset: number; volume: number; text: string } | null;
}
export interface Carried {
  p: SceneProject;
  /** 置いた人（もう置けなければ null）。 */
  itemId: string | null;
  lineId: string | null;
  /** 入らなかった物（音がいっぱい・カットの上限）。 */
  left: 'sound' | 'time' | null;
}
/** いちばん短いカット（秒）。 */
const SHORTEST = 0.5;

/** 名前 pick が、いつも出している口の絵を指すか（色違いを着ていれば、その元の名前でも）。「開き」と読める絵は、いつも出していても、開いた口。 */
function usualMouth(c: RigCharacter, pick: string): boolean {
  const m = c.slots[MOUTH_SLOT]; const own = wornAlts(c.skins, MOUTH_SLOT, m);
  return variantTag(pick) !== 'open' && pickHolds(m, { pick }, own) && pickAttachment(MOUTH_SLOT, m, { pick }, own) === m.variants[m.active];
}
/** 絵の差し替えのキーを、セリフの口に。名前で指す絵は、名前から形が読めればその形・読めなければ、いつも出している絵なら閉じ・違えば開き。「出さない」と「そのまま」は閉じ。 */
function mouthKey(k: SwapKey, t: number, c: RigCharacter): MouthKey {
  const shape = k.pick === null ? 'n' : k.pick ? mouthName(k.pick).shape ?? (usualMouth(c, k.pick) ? 'n' : null) : k.shape;
  const tag = shape ? (shape === 'n' ? 'closed' : 'open') : k.pick ? 'open' : k.tag ?? 'closed';
  return { t, tag, ...(shape ? { shape } : {}), ...(k.level !== undefined ? { level: k.level } : {}) };
}
/** 動きの口の行の、from 秒から seconds 秒ぶんを、c が話すセリフの口に（時刻はセリフの頭から）。口の行が無ければ null。 */
function mouthOf(a: RigAnimation, from: number, seconds: number, c: RigCharacter): MouthKey[] | null {
  const row = a.slotTracks?.find((s) => s.slot === MOUTH_SLOT && s.tags?.length)?.tags;
  if (!row) return null;
  // 最初のキーより前は、いつもの口。繰り返す動きは、セリフの終わりまで周を並べる
  const lap: readonly SwapKey[] = row[0].t > 0 ? [{ t: 0, tag: null }, ...row] : row;
  const keys: MouthKey[] = [];
  for (let at = 0; at < from + seconds; at += a.duration) {
    for (const k of lap) keys.push(mouthKey(k, at + k.t - from, c));
    if (!a.loop || !(a.duration > 0)) break;
  }
  const now = keys.filter((k) => k.t <= 0).at(-1)!;
  return [{ ...now, t: 0 }, ...keys.filter((k) => k.t > 0 && k.t < seconds)];
}

/**
 * 出演者を、見ている動きと音ごとカットに置く。
 * 動き: 頭からカットの終わりまで（その出演者に無い動きなら「待機」）。音: 文が在ればセリフの声・無ければ効果音。
 * カットの長さ: 何も無いカットなら、動きと音の遅い方の終わり。何か在るカットは、足りない時だけ伸ばす（繰り返す動きだけなら、どちらも今のまま）。
 */
export function carryInto(p: SceneProject, cutId: string, castId: string, c: Carry): Carried {
  const was = cutOf(p, cutId); const member = p.cast.find((m) => m.id === castId); const actor = addActor(p, cutId, castId);
  if (!was || !member || !actor.id) return { p, itemId: null, lineId: null, left: null };
  const itemId = actor.id; const motion = castMotions(member).find((a) => a.id === c.motionId);
  let q = motion ? putMotion(actor.p, cutId, itemId, 0, motion.id).p : actor.p;
  const text = c.sound?.text.trim() ?? '';
  const full = p.sounds.length >= SCENE_MAX_SOUNDS || (text ? was.lines.length >= SCENE_MAX_LINES : was.sounds.length >= SCENE_MAX_CLIPS);
  const sound = full ? null : c.sound;
  let left: Carried['left'] = c.sound && full ? 'sound' : null;
  if (sound || (motion && !motion.loop)) {
    const end = Math.max(motion?.duration ?? 0, sound ? sound.offset + sound.seconds : 0);
    const want = Math.max(SHORTEST, Math.ceil(end * p.fps - 1e-6) / p.fps);
    if (want > was.duration || was.items.length + was.lines.length + was.sounds.length === 0) q = setCutDuration(q, cutId, want);
    if (cutOf(q, cutId)!.duration < end - 1e-6) left ??= 'time';
  }
  // カットの終わりより後に始まる音は、置けない（置くと、違う時刻で鳴る）
  if (!sound || sound.offset >= cutOf(q, cutId)!.duration) return { p: q, itemId, lineId: null, left };
  const file = { mime: 'audio/wav', bytes: sound.bytes, duration: sound.seconds };
  if (!text) {
    const s = addSound(q, { ...file, name: sound.name }); const e = addClip(s.p, cutId, s.id!, sound.offset);
    return { p: setClip(e.p, cutId, e.id!, { volume: sound.volume }), itemId, lineId: null, left };
  }
  const line = addLine(q, cutId, sound.offset, { text, actorId: itemId }); const lineId = line.id!;
  q = setLineVoice(line.p, cutId, lineId, { ...file, mouth: mouthFromText(text, sound.seconds, p.lips) });
  const seconds = cutOf(q, cutId)!.lines.find((l) => l.id === lineId)!.duration;
  const mouth = motion && mouthOf(motion, sound.offset, seconds, member.character);
  q = setLine(q, cutId, lineId, { volume: sound.volume });
  if (!mouth) return { p: q, itemId, lineId, left };
  // 口はセリフの側へ写した。動きの側の口は、もう使わない（セリフをずらす・消すと、元の場所の口は動かない）
  q = setLineMouth(q, cutId, lineId, mouth, false);
  const clip = cutOf(q, cutId)!.items.find((i) => i.id === itemId); const spoken = { from: sound.offset, to: sound.offset + seconds, volume: cutOf(q, cutId)!.lines.find((l) => l.id === lineId)!.volume };
  return { p: clip?.kind === 'actor' ? setMotion(q, cutId, itemId, clip.motions[0].id, { spoken }) : q, itemId, lineId, left };
}
/** この動きを、作品のどこかで使っているか。 */
export function usesMotion(p: SceneProject, castId: string, motionId: string): boolean {
  return p.cuts.some((c) => c.items.some((i) => i.kind === 'actor' && i.castId === castId && i.motions.some((m) => m.motionId === motionId)));
}
/** 敷いた音と同じ中身（長さとバイト列）の音が、作品に在るか。音の無い動きなら、いつも在る（足りない物は無い）。 */
export function hasSound(p: SceneProject, s: Carry['sound']): boolean {
  return !s || p.sounds.some((x) => x.bytes.length === s.bytes.length && x.bytes.every((b, i) => b === s.bytes[i]));
}

// ---- 知らせ ----------------------------------------------------------------------------------

/** 名前を 3 つまで。 */
const few = (names: readonly string[]): string => `${names.slice(0, 3).join('・')}${names.length > 3 ? ` ほか ${names.length - 3} つ` : ''}`;
/** 今の姿に入れ替えた。使っていたのに無くなった動き・口の絵・衣装（replaceCastReport）があれば、その名前も言う。 */
export function swappedText(name: string, x: { lost: readonly string[]; faces: readonly string[]; skins: readonly string[] }): string {
  return `動画の「${name}」を、今の姿に入れ替えました${x.lost.length ? `。無くなった動き（${few(x.lost)}）の所は「待機」にしました` : ''}${x.faces.length ? `。無くなった口の絵（${few(x.faces)}）の所は、ふつうの口にしました` : ''}${x.skins.length ? `。無くなった衣装（${few(x.skins)}）の所は、今の見た目にしました` : ''}`;
}
/** 見ている動きで置いた。before = 置く前の作品・fresh = 新しいカットに置いた。 */
export function placedText(before: SceneProject, x: Carried, cutId: string, fresh: boolean): string {
  const it = cutOf(x.p, cutId)?.items.find((i) => i.id === x.itemId); const member = it?.kind === 'actor' && x.p.cast.find((m) => m.id === it.castId);
  const name = member ? castMotions(member).find((a) => a.id === it.motions[0].motionId)?.name ?? '待機' : '待機';
  const heard = x.p.sounds.length > before.sounds.length;
  return `「${name}」${fresh ? 'を、新しいカットに置きました' : 'で置きました'}${heard ? (x.lineId ? '。声は「セリフ」に入れました' : '。音は「効果音」に入れました') : ''}`;
}
