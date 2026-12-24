// 10 アニメで見ている動きと、それに敷いた音を、11 動画のカットに置く計算。契約は docs/assetmaker/pro-contract.md §11。DOM・乱数・時計なし・Node で試験できる。
// 音は WAV にした物を受け取る（途中から始まる音の頭を切るのも、WAV にするのも、画面の側 = panel.ts）。
import { mouthName, pickAttachment, pickHolds, variantTag, wornAlts } from '../rig/family.ts';
import { MOUTH_SLOT } from '../rig/lipsync.ts';
import type { RigAnimation, RigCharacter, SwapKey } from '../rig/types.ts';
import { mouthFromText } from '../voice/index.ts';
import { addActor, addClip, addLine, addSound, cutOf, putMotion, removeSound, setClip, setCutDuration, setLine, setLineMouth, setLineVoice, setMotion } from './edit.ts';
import { castMotions } from './pose-track.ts';
import { SCENE_MAX_CLIPS, SCENE_MAX_LINES, SCENE_MAX_SOUNDS } from './types.ts';
import type { ActorItem, Line, MotionClip, MouthKey, SceneProject } from './types.ts';
import { growCut, lineOf, putVoice } from './ui-voices-kit.ts';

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
  const seconds = lineOf(q, cutId, lineId)!.duration;
  const mouth = motion && mouthOf(motion, sound.offset, seconds, member.character);
  q = setLine(q, cutId, lineId, { volume: sound.volume });
  if (!mouth) return { p: q, itemId, lineId, left };
  // 口はセリフの側へ写した。動きの側の口は、もう使わない（セリフをずらす・消すと、元の場所の口は動かない）
  q = setLineMouth(q, cutId, lineId, mouth, false);
  const clip = cutOf(q, cutId)!.items.find((i) => i.id === itemId); const spoken = { from: sound.offset, to: sound.offset + seconds, volume: lineOf(q, cutId, lineId)!.volume };
  return { p: clip?.kind === 'actor' ? setMotion(q, cutId, itemId, clip.motions[0].id, { spoken }) : q, itemId, lineId, left };
}
/** この動きを、作品のどこかで使っているか。 */
export function usesMotion(p: SceneProject, castId: string, motionId: string): boolean {
  return p.cuts.some((c) => c.items.some((i) => i.kind === 'actor' && i.castId === castId && i.motions.some((m) => m.motionId === motionId)));
}
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
/** 敷いた音と同じ中身（長さとバイト列）の音を、その出演者のセリフか、その人の居るカットの効果音が使っているか。音の無い動きなら、いつも在る（足りない物は無い）。 */
export function hasSound(p: SceneProject, castId: string, s: Carry['sound']): boolean {
  if (!s) return true;
  const ids = new Set(p.sounds.filter((x) => sameBytes(x.bytes, s.bytes)).map((x) => x.id));
  return ids.size > 0 && p.cuts.some((c) => {
    const who = new Set(c.items.filter((i) => i.kind === 'actor' && i.castId === castId).map((i) => i.id));
    return who.size > 0 && (c.sounds.some((x) => ids.has(x.soundId)) || c.lines.some((l) => !!l.soundId && ids.has(l.soundId) && !!l.actorId && who.has(l.actorId)));
  });
}

// ---- アニメで直した物を、もう一度入れる（契約 §12.2） ---------------------------------------------

/** 口をセリフへ写した動き 1 つ（印 = spoken の在る物）。 */
interface Told { cutId: string; item: ActorItem; clip: MotionClip & { spoken: NonNullable<MotionClip['spoken']> } }
function toldBy(p: SceneProject, castId: string): Told[] {
  return p.cuts.flatMap((c) => c.items.flatMap((item) => (item.kind === 'actor' && item.castId === castId ? item.motions.flatMap((clip) => (clip.spoken ? [{ cutId: c.id, item, clip: { ...clip, spoken: clip.spoken } }] : [])) : [])));
}
/** セリフの始まりが、入れた時のままか（動きの始まり + ずれ ÷ 速さ）。 */
const unmoved = (p: SceneProject, l: Line, { clip }: Told): boolean => Math.abs(l.start - (clip.start + clip.spoken.from / clip.speed)) <= 0.5 / p.fps + 1e-6;
/** その人が話す、声つきのセリフ。 */
function voiced(p: SceneProject, t: Told): { l: Line; seconds: number; made: boolean; bytes: Uint8Array }[] {
  return cutOf(p, t.cutId)!.lines.flatMap((l) => { const s = l.actorId === t.item.id && l.soundId ? p.sounds.find((x) => x.id === l.soundId) : null; return s ? [{ l, seconds: s.duration, made: !!s.voice, bytes: s.bytes }] : []; });
}
/** その動きと一緒に入れたセリフ。動画で後から足したセリフ・声を付け替えたセリフの口は変えないように、声の長さが印と合う物だけ（字幕の余りの分 = tail まで同じ）。 */
function toldLines(p: SceneProject, t: Told, sound: Carry['sound']): Line[] {
  const { from, to } = t.clip.spoken;
  return voiced(p, t).filter((x) => (sound && sameBytes(x.bytes, sound.bytes)) || (!x.made && Math.abs(x.seconds + TAIL - (to - from)) <= 1.5 / p.fps)).map((x) => x.l);
}
/** 声を入れ替える相手（前の声のままのセリフ）。声を付け替えてあっても、入れた時の所に在ればその 1 つ。動かしてあっても、その人の声つきのセリフが 1 つだけなら、それ（録り直した後に「姿だけ新しくする」を選ぶと、印の長さでは見分けられない）。 */
function oldVoices(p: SceneProject, t: Told, sound: NonNullable<Carry['sound']>): Line[] {
  const lines = toldLines(p, t, null); const all = voiced(p, t).map((x) => x.l); const still = all.find((l) => unmoved(p, l, t));
  const at = lines.length ? lines : still ? [still] : all.length === 1 ? all : [];
  return at.filter((l) => !sameBytes(p.sounds.find((s) => s.id === l.soundId)!.bytes, sound.bytes));
}
/** セリフの長さは、声の長さ + これ（edit.ts の setLineVoice と同じ・秒）。 */
const TAIL = 0.25;

/** 見ている動きの声が前と変わっていて、前に入れたセリフの声を入れ替えられるか。 */
export function canRevoice(p: SceneProject, castId: string, c: Carry): boolean {
  const s = c.sound;
  return !!s?.text.trim() && !hasSound(p, castId, s) && toldBy(p, castId).some((t) => t.clip.motionId === c.motionId && oldVoices(p, t, s).length > 0);
}

/** 合わせた数（セリフの数）。hand = 口が変わったのに、手で直してあるので残した物。 */
export interface Synced { p: SceneProject; mouth: number; start: number; volume: number; voice: number; hand: number }
/**
 * 前に入れた声のセリフを、今の動きに合わせる: 口・始まり・音量（始まりと音量は、入れた時のままの物だけ）。印も新しい値にする。
 * before = 姿を入れ替える前の作品・p = 入れ替えた後（同じ姿なら before）・c = 見ている動きと音（ほかの動きは、口だけ）。
 * revoice = 声が変わっていたら、セリフの声・文・長さ・口も新しい物にする（音がいっぱいで入らなければ null）。false なら、前の声のセリフは、そのまま残す。
 */
export function syncSpoken(before: SceneProject, p: SceneProject, castId: string, c: Carry | null, revoice = false): Synced | null {
  const was = before.cast.find((m) => m.id === castId); const now = p.cast.find((m) => m.id === castId);
  const n: Synced = { p, mouth: 0, start: 0, volume: 0, voice: 0, hand: 0 };
  if (!was || !now) return n;
  const wasMoves = castMotions(was); const moves = castMotions(now); const text = c?.sound?.text.trim() ?? ''; const done = new Set<string>(); let fresh: string | null = null;
  for (const t of toldBy(p, castId)) {
    const { cutId, clip } = t; const { spoken } = clip; const motion = moves.find((a) => a.id === clip.motionId); const old = wasMoves.find((a) => a.id === clip.motionId);
    if (!motion || !old) continue;
    const sound = c && clip.motionId === c.motionId ? c.sound : null; const seconds = spoken.to - spoken.from;
    const swap = revoice && sound && text ? oldVoices(n.p, t, sound).map((l) => l.id) : [];
    let mark = spoken;
    for (const { id } of [...toldLines(n.p, t, sound), ...swap.map((k) => lineOf(n.p, cutId, k)!)]) {
      if (done.has(id)) continue;
      done.add(id);
      const l = lineOf(n.p, cutId, id)!; const mine = !!sound && sameBytes(n.p.sounds.find((s) => s.id === l.soundId)!.bytes, sound.bytes); const swapping = !mine && swap.includes(id);
      // 声が変わったのに入れ替えないセリフ: 前の声に、新しい声の口や始まりを付けない
      if (sound && text && !mine && !swapping) continue;
      const from = mine || swapping ? sound!.offset : spoken.from; const volume = mine || swapping ? Math.min(2, Math.max(0, sound!.volume)) : spoken.volume;
      const start = from !== spoken.from && unmoved(n.p, l, t) ? clip.start + from / clip.speed : l.start; const heard = swapping ? sound!.seconds : seconds - TAIL;
      const cut = cutOf(n.p, cutId)!; let q = n.p;
      // 始まりが後ろへ動いて声がカットからはみ出すなら、カットを伸ばす（前からはみ出していた物は、分けたカットなので伸ばさない）
      if (start > l.start && l.start + seconds - TAIL <= cut.duration + 1e-6 && start + heard > cut.duration + 1e-6) q = setCutDuration(q, cutId, Math.ceil((start + heard) * p.fps - 1e-6) / p.fps);
      q = setLine(q, cutId, id, { start, ...(l.volume === spoken.volume ? { volume } : {}) });
      if (swapping) {
        q = setLine(q, cutId, id, { text });
        if (fresh === null) {
          const r = putVoice(q, cutId, id, { mime: 'audio/wav', bytes: sound!.bytes, duration: sound!.seconds, mouth: mouthFromText(text, sound!.seconds, p.lips) });
          if (r === q) return null;
          q = r; fresh = lineOf(q, cutId, id)!.soundId;
        } else {
          // 同じ声を入れたセリフが幾つも在る時は、音は 1 つだけ
          q = setLine(q, cutId, id, { soundId: fresh, duration: sound!.seconds + TAIL, mouth: mouthFromText(text, sound!.seconds, p.lips), mouthByHand: false });
          if (l.soundId && !uses(q, l.soundId)) q = removeSound(q, l.soundId);
          q = growCut(q, cutId, id);
        }
        const mouth = mouthOf(motion, from, lineOf(q, cutId, id)!.duration, now.character);
        n.p = mouth ? setLineMouth(q, cutId, id, mouth, false) : q; n.voice++;
        mark = { from, to: from + lineOf(q, cutId, id)!.duration, volume };
        continue;
      }
      const mouth = mouthOf(motion, from, seconds, now.character);
      if (mouth && JSON.stringify(mouth) !== JSON.stringify(mouthOf(old, spoken.from, seconds, was.character))) { if (l.mouthByHand) n.hand++; else q = setLineMouth(q, cutId, id, mouth, false); }
      const x = lineOf(q, cutId, id)!; n.p = q;
      if (x.mouth !== l.mouth) n.mouth++;
      if (x.start !== l.start) n.start++;
      if (x.volume !== l.volume) n.volume++;
      mark = { from, to: from + seconds, volume };
    }
    // 前の声を残した所と、セリフの無い所（消した・分けた続き）でも、動きの口は今の声の物なので、使わない区間を今の声に合わせる
    if (sound && text && mark === spoken) {
      const to = sound.offset + (sameLength(sound.seconds + TAIL, seconds, p.fps) ? seconds : sound.seconds + TAIL);
      mark = oldVoices(n.p, t, sound).length ? { ...spoken, from: Math.min(spoken.from, sound.offset), to: Math.max(spoken.to, to) } : { from: sound.offset, to, volume: Math.min(2, Math.max(0, sound.volume)) };
    }
    if (mark.from !== spoken.from || mark.to !== spoken.to || mark.volume !== spoken.volume) n.p = setMotion(n.p, cutId, t.item.id, clip.id, { spoken: mark });
  }
  return n;
}
const uses = (p: SceneProject, soundId: string): boolean => p.music.some((m) => m.soundId === soundId) || p.cuts.some((c) => [...c.lines, ...c.sounds].some((x) => x.soundId === soundId));
const sameLength = (a: number, b: number, fps: number): boolean => Math.abs(a - b) <= 1.5 / fps;

// ---- 知らせ ----------------------------------------------------------------------------------

/** 名前を 3 つまで。 */
const few = (names: readonly string[]): string => `${names.slice(0, 3).join('・')}${names.length > 3 ? ` ほか ${names.length - 3} 個` : ''}`;
/** 今の姿に入れ替えた。使っていたのに無くなった動き・口の絵・衣装（replaceCastReport）があれば、その名前も言う。 */
export function swappedText(name: string, x: { lost: readonly string[]; faces: readonly string[]; skins: readonly string[] }): string {
  return `動画の「${name}」を、今の姿に入れ替えました${x.lost.length ? `。無くなった動き（${few(x.lost)}）の所は「待機」にしました` : ''}${x.faces.length ? `。無くなった口の絵（${few(x.faces)}）の所は、ふつうの口にしました` : ''}${x.skins.length ? `。無くなった衣装（${few(x.skins)}）の所は、今の見た目にしました` : ''}`;
}
/** 前に入れたセリフを、今の動きに合わせた（syncSpoken）。said = 姿の入れ替えの知らせ（姿が同じなら空）。何も変わっていなければ said のまま。 */
export function syncedText(name: string, said: string, x: Synced): string {
  const what = [x.mouth ? '口' : '', x.start ? '声の始まり' : '', x.volume ? '声の音量' : ''].filter(Boolean).join('・');
  const parts = [x.voice ? 'セリフの声を、今の声に入れ替えました' : '', what ? `${what}を、今の動きに合わせました` : ''].filter(Boolean);
  if (!said && parts.length) parts[0] = `動画の「${name}」の${parts[0]}`;
  return [said, ...parts, x.hand && (said || parts.length) ? `手で直した口 ${x.hand} 個は、そのままです` : ''].filter(Boolean).join('。');
}
/** 見ている動きで置いた。before = 置く前の作品・fresh = 新しいカットに置いた。 */
export function placedText(before: SceneProject, x: Carried, cutId: string, fresh: boolean): string {
  const it = cutOf(x.p, cutId)?.items.find((i) => i.id === x.itemId); const member = it?.kind === 'actor' && x.p.cast.find((m) => m.id === it.castId);
  const name = member ? castMotions(member).find((a) => a.id === it.motions[0].motionId)?.name ?? '待機' : '待機';
  const heard = x.p.sounds.length > before.sounds.length;
  return `「${name}」${fresh ? 'を、新しいカットに置きました' : 'で置きました'}${heard ? (x.lineId ? '。声は「セリフ」に入れました' : '。音は「効果音」に入れました') : ''}`;
}
