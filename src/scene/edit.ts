// 作品の編集。どれも引数を書き換えず新しい物を返す。できない操作（上限・無い id）は同じ物を返す。DOM なし・Node で試験できる。
import { pickAttachment, pickHolds, wornAlts } from '../rig/family.ts';
import { MOUTH_SLOT } from '../rig/lipsync.ts';
import { AUTO_DEFAULT } from '../rig/types.ts';
import type { Attachment, RigAnimation, RigCharacter, RigTemplate } from '../rig/types.ts';
import { MOUTH_OPTIONS, mouthFromText } from '../voice/index.ts';
import { effectInfo } from './effects.ts';
import { faceRange, skinAtTime, splitLook } from './faces.ts';
import { editLight, isLight, sampleLightKey } from './lights.ts';
import { cleanLips, cleanMouth, sameLips, sameMouth } from './mouth.ts';
import { castMotions, skinnedCharacter } from './pose-track.ts';
import { readSeconds } from './text.ts';
import { cleanFps, layoutOf } from './timeline.ts';
import {
  CUT_MAX, CUT_MIN, FRAME_MAX, FRAME_MIN, SCENE_MAX_CAST, SCENE_MAX_CLIPS, SCENE_MAX_CUTS, SCENE_MAX_EFFECTS, SCENE_MAX_IMAGES, SCENE_MAX_ITEMS, SCENE_MAX_KEYS, SCENE_MAX_LINES,
  SCENE_MAX_SECONDS, SCENE_MAX_SOUNDS, SCENE_NAME_MAX, SCENE_TEXT_MAX,
} from './types.ts';
import type {
  ActorItem, Background, Bubble, CameraKey, CastMember, Cut, Effect, EffectKind, FaceClip, ImageAsset, ImageItem, Line, MotionClip, MouthKey, PlaceKey, SceneItem, SceneProject, Shake, SoundAsset, SoundClip,
  SubtitleStyle, Transition,
} from './types.ts';
import { samplePlace, sampleCamera, parallax } from './view.ts';

/** 同じ時刻とみなす幅（秒）。 */
const EPS = 1e-4;
export const clamp = (v: number, a: number, b: number): number => (Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : a);
export const cleanText = (s: string, max = SCENE_NAME_MAX): string => [...String(s ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')].slice(0, max).join('');
export const cleanName = (s: string, fallback: string): string => cleanText(s).replace(/\n/g, ' ').trim() || fallback;
/** コマの境目に合わせた秒。 */
export const snapSec = (t: number, fps: number): number => Math.round(t * fps) / fps;
const even = (n: number): number => { const r = Math.round(n); return r + (r % 2); };

// ---- 既定 ----------------------------------------------------------------------------------

export const BG_DEFAULT: Background = { kind: 'gradient', color: '#bfe3ff', color2: '#fdf3e0', imageId: null, fit: 'cover', scale: 1.1, x: 0.5, y: 0.5, depth: 0.5, blur: 0 };
export const CAMERA_DEFAULT: CameraKey = { t: 0, x: 0.5, y: 0.5, zoom: 1, rot: 0 };
export const SUBTITLE_DEFAULT: SubtitleStyle = { look: 'outline', font: 'gothic', size: 0.055, color: '#ffffff', edge: '#1b1b22', showSpeaker: false, typing: false };
export const CUT_SECONDS = 3;

function blankCut(id: string, n: number): Cut {
  return { id, name: `カット ${n}`, duration: CUT_SECONDS, bg: BG_DEFAULT, items: [], camera: [CAMERA_DEFAULT], shakes: [], effects: [], transition: { kind: 'cut', duration: 0.5 }, lines: [], sounds: [] };
}
export function newProject(o: Partial<Pick<SceneProject, 'name' | 'width' | 'height' | 'fps'>> = {}): SceneProject {
  return {
    version: 1, name: cleanName(o.name ?? '', '新しい動画'), width: o.width ?? 1080, height: o.height ?? 1920, fps: cleanFps(o.fps ?? 30),
    cast: [], images: [], sounds: [], cuts: [blankCut('c1', 1)], music: [], ducking: 0.6, subtitle: SUBTITLE_DEFAULT, ending: { kind: 'none', duration: 1 }, nextId: 2,
  };
}

// ---- 全体 ----------------------------------------------------------------------------------

/** patch で何も変わらないなら元の物（空の 1 手を積まないため）。 */
const merged = <T extends object>(o: T, patch: Partial<T>): T => ((Object.keys(patch) as (keyof T)[]).every((k) => o[k] === patch[k]) ? o : { ...o, ...patch });
export function setProject(p: SceneProject, patch: Partial<Pick<SceneProject, 'name' | 'width' | 'height' | 'fps' | 'ducking' | 'subtitle' | 'ending' | 'lips'>>): SceneProject {
  return merged(putLips(p, patch.lips), {
    ...(patch.name !== undefined ? { name: cleanName(patch.name, p.name) } : {}),
    ...(patch.width !== undefined ? { width: even(clamp(patch.width, FRAME_MIN, FRAME_MAX)) } : {}),
    ...(patch.height !== undefined ? { height: even(clamp(patch.height, FRAME_MIN, FRAME_MAX)) } : {}),
    ...(patch.fps !== undefined ? { fps: cleanFps(patch.fps) } : {}),
    ...(patch.ducking !== undefined ? { ducking: clamp(patch.ducking, 0, 1) } : {}),
    ...(patch.subtitle ? { subtitle: merged(p.subtitle, patch.subtitle) } : {}),
    ...(patch.ending ? { ending: merged(p.ending, patch.ending) } : {}),
  });
}

/** 口の作り方。標準と同じなら項目を持たない（持たない作品は、保存した物も今までと同じ）。 */
function putLips(p: SceneProject, v: SceneProject['lips']): SceneProject {
  const lips = cleanLips(v);
  if (!lips || sameLips(p.lips ?? MOUTH_OPTIONS, lips)) return p;
  const { lips: _l, ...rest } = p;
  return sameLips(lips, MOUTH_OPTIONS) ? rest : { ...rest, lips };
}

/** 新しい id を振る。 */
export function take(p: SceneProject, prefix: string): { id: string; p: SceneProject } {
  return { id: `${prefix}${p.nextId}`, p: { ...p, nextId: p.nextId + 1 } };
}
export interface Added { p: SceneProject; id: string | null }

// ---- 素材 ----------------------------------------------------------------------------------

export function addCast(p: SceneProject, m: { name?: string; character: RigCharacter; template: RigTemplate; motions?: readonly RigAnimation[] }): Added {
  if (p.cast.length >= SCENE_MAX_CAST) return { p, id: null };
  const { id, p: q } = take(p, 'm');
  const base = cleanName(m.name ?? m.character.name, 'キャラクター');
  let name = base; let n = 2;
  while (p.cast.some((c) => c.name === name)) name = `${base} ${n++}`;
  return { p: { ...q, cast: [...q.cast, { id, name, character: m.character, template: m.template, motions: m.motions ?? [] }] }, id };
}
/** 出演者の中身を入れ替える（カットの置き場所・動きはそのまま。無くなった動きは待機に・無いスキンは今の見た目に）。 */
export const replaceCast = (p: SceneProject, id: string, m: { character: RigCharacter; template: RigTemplate; motions?: readonly RigAnimation[] }): SceneProject => replaceCastReport(p, id, m).p;
/** 名前 name が指す口の絵（探し方は、段の口を出す pose-track.ts と同じ。口を出していないキャラでも探す）。own = 着ている色違いの写し。 */
function mouthNamed(c: RigCharacter, name: string, own?: readonly string[]): Attachment | null {
  const m = c.slots[MOUTH_SLOT];
  return m && pickHolds(m, { pick: name }, own) ? pickAttachment(MOUTH_SLOT, { ...m, active: 0 }, { pick: name }, own) : null;
}
const sameImage = (a: Attachment['image'], b: Attachment['image']): boolean => a === b || (a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]));
/**
 * 名前だけが変わった口の絵の、新しい名前。絵は id で対応するが、別のキャラに入れ替えると関係の無い絵が同じ id を持つので、絵も同じ時だけ。
 * 同じ名前の絵が先に在って、新しい名前ではその絵を指せない時も null。
 */
function renamedMouth(before: RigCharacter, after: RigCharacter, name: string): string | null {
  const was = mouthNamed(before, name); const now = was && after.slots[MOUTH_SLOT]?.variants.find((v) => v.id === was.id);
  return now && now.name !== was.name && sameImage(was.image, now.image) && mouthNamed(after, now.name) === now ? now.name : null;
}
/**
 * 入れ替えて、使っていたのに無くなった物の名前も返す（使っている順・同じ名前は 1 回）。
 * lost = 待機に替えた動き（向きの違うキャラの「待機」になっただけの待機は入れない）。
 * faces = 表情の段の口の絵（段はそのまま残る。絵を戻して入れ替え直せば、また出る）。名前だけが変わった絵は、段の名前を付け替えて、入れない。
 * skins = 今の見た目に替えた衣装（初めの見た目と、着替えのキー）。
 */
export function replaceCastReport(p: SceneProject, id: string, m: { character: RigCharacter; template: RigTemplate; motions?: readonly RigAnimation[] }): { p: SceneProject; lost: string[]; faces: string[]; skins: string[] } {
  const old = p.cast.find((c) => c.id === id);
  if (!old) return { p, lost: [], faces: [], skins: [] };
  const next: CastMember = { ...old, character: m.character, template: m.template, motions: m.motions ?? [] };
  const have = new Set(castMotions(next).map((a) => a.id)); const had = castMotions(old); const lost = new Set<string>();
  const idle = idleOf(next); const wasIdle = idleOf(old);
  const gone = (c: MotionClip): boolean => !!c.motionId && !have.has(c.motionId);
  const worn = (s: string | null): string | null => (s && next.character.skins.some((k) => k.id === s) ? s : null); const off = new Set<string>();
  const noArt = new Set<string>(); const newNames = new Map<string, string | null>(); // 絵の画素まで比べるので、同じ口の絵を使う段が何個あっても、調べるのは名前ごとに 1 回
  const fixMouth = (it: ActorItem, f: FaceClip): FaceClip => {
    const name = f.mouth; const r = name ? faceRange(it.faces!, f.id, Infinity) : null;
    if (!name || !r) return f;
    // 段が出ている間に着る衣装ごとに、前に指していた絵と、今指す絵を比べる（色の写しだけが残っていても、着ていれば在る）
    const art = (c: RigCharacter, s: string | null, n = name): Attachment | null => { const w = skinnedCharacter(c, s); return mouthNamed(w, n, wornAlts(w.skins, MOUTH_SLOT, w.slots[MOUTH_SLOT])); };
    const skins = [skinAtTime(it, r.start), ...(it.skinKeys ?? []).filter((k) => k.t > r.start && k.t < r.end).map((k) => k.skinId)];
    const seen = skins.map((s) => ({ s: worn(s), was: art(old.character, s), now: art(next.character, worn(s)) })); const moved = seen.filter((x) => x.was && x.was.id !== x.now?.id);
    if (moved.length && !newNames.has(name)) newNames.set(name, renamedMouth(old.character, next.character, name));
    const named = moved.length ? newNames.get(name) : null;
    // 元の絵だけ名前を変えると、色の写しは前の名前でしか当たらない。付け替えて、前と同じ絵の出ている衣装の絵が変わるなら、付け替えない
    const to = named && seen.every((x) => !x.was || x.was.id !== x.now?.id || art(next.character, x.s, named)?.id === x.was.id) ? named : null;
    if (!to && moved.some((x) => !x.now)) noArt.add(name);
    return to ? { ...f, mouth: to } : f;
  };
  const fix = (it: SceneItem): SceneItem => {
    if (it.kind !== 'actor' || it.castId !== id) return it;
    const skinId = worn(it.skinId);
    const motions = it.motions.some(gone) ? it.motions.map((c) => (gone(c) ? otherMotion(c, idle) : c)) : it.motions;
    for (const c of it.motions) { const a = gone(c) && c.motionId !== wasIdle && had.find((x) => x.id === c.motionId); if (a) lost.add(a.name); }
    const skinKeys = it.skinKeys?.some((k) => worn(k.skinId) !== k.skinId) ? it.skinKeys.map((k) => ({ ...k, skinId: worn(k.skinId) })) : it.skinKeys;
    for (const s of [it.skinId, ...(it.skinKeys ?? []).map((k) => k.skinId)]) { const x = worn(s) !== s && old.character.skins.find((k) => k.id === s); if (x) off.add(x.name); }
    const fixed = it.faces?.map((f) => fixMouth(it, f)); const faces = fixed?.some((f, i) => f !== it.faces![i]) ? fixed : it.faces;
    return skinId === it.skinId && motions === it.motions && skinKeys === it.skinKeys && faces === it.faces ? it : { ...it, skinId, motions, ...(skinKeys ? { skinKeys } : {}), ...(faces ? { faces } : {}) };
  };
  return { p: { ...p, cast: p.cast.map((c) => (c.id === id ? next : c)), cuts: p.cuts.map((c) => (c.items.some((i) => fix(i) !== i) ? { ...c, items: c.items.map(fix) } : c)) }, lost: [...lost], faces: [...noArt], skins: [...off] };
}
export function setCastVoice(p: SceneProject, id: string, voice: CastMember['voice']): SceneProject {
  return p.cast.some((c) => c.id === id) ? { ...p, cast: p.cast.map((c) => (c.id === id ? { ...c, voice } : c)) } : p;
}
/** 出演者の名前を変える。前の名前のままの、置いた人の名前と、その人のセリフの名前も変わる（手で書き替えた名前・空の名前は残す）。 */
export function renameCast(p: SceneProject, id: string, name: string): SceneProject {
  const old = p.cast.find((c) => c.id === id); const next = old ? cleanName(name, old.name) : '';
  if (!old || next === old.name) return p;
  const cuts = p.cuts.map((c) => {
    const own = new Set(c.items.filter((i) => i.kind === 'actor' && i.castId === id).map((i) => i.id));
    const its = (l: Line): boolean => l.speaker === old.name && (l.actorId ? own.has(l.actorId) : l.away === id);
    return !own.size && !c.lines.some(its) ? c : { ...c, items: c.items.map((i) => (own.has(i.id) && i.name === old.name ? { ...i, name: next } : i)), lines: c.lines.map((l) => (its(l) ? { ...l, speaker: next } : l)) };
  });
  return { ...p, cast: p.cast.map((c) => (c === old ? { ...c, name: next } : c)), cuts };
}
/** 出演者を消す（どのカットからも居なくなる。セリフは残り、話し手だけ外れる。もう戻って来ないので、控えも消す）。 */
export function removeCast(p: SceneProject, id: string): SceneProject {
  if (!p.cast.some((c) => c.id === id)) return p;
  let q: SceneProject = { ...p, cast: p.cast.filter((c) => c.id !== id) };
  for (const cut of p.cuts) for (const it of cut.items) if (it.kind === 'actor' && it.castId === id) q = removeItem(q, cut.id, it.id);
  return { ...q, cuts: q.cuts.map((c) => (c.lines.some((l) => l.away === id) ? { ...c, lines: c.lines.map((l) => (l.away === id ? spokenBy(l, null) : l)) } : c)) };
}
export const castUses = (p: SceneProject, id: string): number => p.cuts.filter((c) => c.items.some((i) => i.kind === 'actor' && i.castId === id)).length;

export function addImage(p: SceneProject, a: Omit<ImageAsset, 'id'>): Added {
  if (p.images.length >= SCENE_MAX_IMAGES) return { p, id: null };
  const { id, p: q } = take(p, 'i');
  return { p: { ...q, images: [...q.images, { ...a, id, name: cleanName(a.name, '絵') }] }, id };
}
export function addSound(p: SceneProject, a: Omit<SoundAsset, 'id'>): Added {
  if (p.sounds.length >= SCENE_MAX_SOUNDS) return { p, id: null };
  const { id, p: q } = take(p, 's');
  return { p: { ...q, sounds: [...q.sounds, { ...a, id, name: cleanName(a.name, '音') }] }, id };
}
export function removeImage(p: SceneProject, id: string): SceneProject {
  if (!p.images.some((a) => a.id === id)) return p;
  return {
    ...p, images: p.images.filter((a) => a.id !== id).map((a) => { if (a.normalId !== id) return a; const { normalId: _n, ...rest } = a; return rest; }),
    cuts: p.cuts.map((c) => {
      const bg = c.bg.imageId === id ? { ...c.bg, imageId: null, kind: 'color' as const } : c.bg;
      const items = c.items.some((i) => i.kind === 'image' && i.imageId === id) ? c.items.filter((i) => !(i.kind === 'image' && i.imageId === id)) : c.items;
      return bg === c.bg && items === c.items ? c : { ...c, bg, items };
    }),
  };
}
export function removeSound(p: SceneProject, id: string): SceneProject {
  if (!p.sounds.some((a) => a.id === id)) return p;
  return {
    ...p, sounds: p.sounds.filter((a) => a.id !== id), music: p.music.filter((c) => c.soundId !== id),
    cuts: p.cuts.map((c) => {
      const sounds = c.sounds.some((s) => s.soundId === id) ? c.sounds.filter((s) => s.soundId !== id) : c.sounds;
      const lines = c.lines.some((l) => l.soundId === id) ? c.lines.map((l) => (l.soundId === id ? { ...l, soundId: null } : l)) : c.lines;
      return sounds === c.sounds && lines === c.lines ? c : { ...c, sounds, lines };
    }),
  };
}
/** どこからも使われていない声・絵・音を捨てる（保存する前。声を作り直すと古い声が残るため）。 */
export function dropUnusedVoices(p: SceneProject): SceneProject {
  const used = new Set<string>();
  for (const c of p.cuts) { for (const l of c.lines) if (l.soundId) used.add(l.soundId); for (const s of c.sounds) used.add(s.soundId); }
  for (const m of p.music) used.add(m.soundId);
  const sounds = p.sounds.filter((s) => !s.voice || used.has(s.id));
  return sounds.length === p.sounds.length ? p : { ...p, sounds };
}

// ---- カット --------------------------------------------------------------------------------

export const cutOf = (p: SceneProject, id: string): Cut | null => p.cuts.find((c) => c.id === id) ?? null;
export function editCut(p: SceneProject, id: string, f: (c: Cut) => Cut): SceneProject {
  let changed = false;
  const cuts = p.cuts.map((c) => { if (c.id !== id) return c; const n = f(c); if (n !== c) changed = true; return n; });
  return changed ? { ...p, cuts } : p;
}
const total = (p: SceneProject): number => p.cuts.reduce((n, c) => n + c.duration, 0);

/** after の後ろに足す（null = 最後）。背景と出演者は引き継がない。 */
export function addCut(p: SceneProject, after: string | null): Added {
  if (p.cuts.length >= SCENE_MAX_CUTS || total(p) + CUT_SECONDS > SCENE_MAX_SECONDS) return { p, id: null };
  const { id, p: q } = take(p, 'c');
  const i = after ? p.cuts.findIndex((c) => c.id === after) : -1;
  const at = i < 0 ? p.cuts.length : i + 1;
  let n = p.cuts.length + 1;
  while (p.cuts.some((c) => c.name === `カット ${n}`)) n++;
  const cut = blankCut(id, n);
  const prev = p.cuts[at - 1];
  return { p: { ...q, cuts: [...p.cuts.slice(0, at), prev ? { ...cut, bg: prev.bg } : cut, ...p.cuts.slice(at)] }, id };
}

/** 中身の id を全部振り直した写し。 */
function reid(p: SceneProject, c: Cut): { p: SceneProject; cut: Cut } {
  let q = p;
  const next = (prefix: string): string => { const r = take(q, prefix); q = r.p; return r.id; };
  const id = next('c');
  const map = new Map<string, string>();
  const items = c.items.map((it): SceneItem => {
    const nid = next('n'); map.set(it.id, nid);
    return it.kind === 'actor' ? { ...it, id: nid, motions: it.motions.map((m) => ({ ...m, id: next('v') })), ...(it.faces ? { faces: it.faces.map((f) => ({ ...f, id: next('x') })) } : {}) } : { ...it, id: nid };
  });
  const cut: Cut = {
    ...c, id, items, shakes: c.shakes.map((s) => ({ ...s, id: next('k') })), effects: c.effects.map((s) => ({ ...s, id: next('f') })), ...(c.lighting ? { lighting: { ...c.lighting, lights: c.lighting.lights.map((l) => ({ ...l, id: next('g') })) } } : {}), sounds: c.sounds.map((s) => ({ ...s, id: next('e') })),
    lines: c.lines.map((l) => ({ ...l, id: next('l'), actorId: l.actorId ? map.get(l.actorId) ?? null : null })),
  };
  return { p: q, cut };
}
export function duplicateCut(p: SceneProject, id: string): Added {
  const i = p.cuts.findIndex((c) => c.id === id);
  if (i < 0 || p.cuts.length >= SCENE_MAX_CUTS || total(p) + p.cuts[i].duration > SCENE_MAX_SECONDS) return { p, id: null };
  const r = reid(p, p.cuts[i]);
  const cut = { ...r.cut, name: cleanName(`${[...p.cuts[i].name].slice(0, SCENE_NAME_MAX - 5).join('')} の写し`, 'カット') };
  return { p: { ...r.p, cuts: [...p.cuts.slice(0, i + 1), cut, ...p.cuts.slice(i + 1)] }, id: cut.id };
}
/** 最後の 1 つは消せない。 */
export function removeCut(p: SceneProject, id: string): SceneProject {
  return p.cuts.length <= 1 || !p.cuts.some((c) => c.id === id) ? p : { ...p, cuts: p.cuts.filter((c) => c.id !== id) };
}
export function moveCut(p: SceneProject, id: string, to: number): SceneProject {
  const i = p.cuts.findIndex((c) => c.id === id);
  if (i < 0) return p;
  const rest = p.cuts.filter((c) => c.id !== id);
  const at = Math.round(clamp(to, 0, rest.length));
  return at === i ? p : { ...p, cuts: [...rest.slice(0, at), p.cuts[i], ...rest.slice(at)] };
}
export function setCutDuration(p: SceneProject, id: string, sec: number): SceneProject {
  const c = cutOf(p, id);
  if (!c) return p;
  const room = SCENE_MAX_SECONDS - (total(p) - c.duration);
  const top = Math.min(CUT_MAX, Math.max(CUT_MIN, room));
  const d = Math.min(snapSec(clamp(sec, CUT_MIN, top), p.fps), Math.floor(top * p.fps + 1e-6) / p.fps);
  const v = Math.max(Math.ceil(CUT_MIN * p.fps - 1e-6) / p.fps, d);
  return Math.abs(v - c.duration) < 1e-9 ? p : editCut(p, id, (x) => ({ ...x, duration: v }));
}
export function setCut(p: SceneProject, id: string, patch: { name?: string; bg?: Partial<Background>; transition?: Partial<Transition> }): SceneProject {
  return editCut(p, id, (c) => merged(c, {
    ...(patch.name !== undefined ? { name: cleanName(patch.name, c.name) } : {}),
    ...(patch.bg ? { bg: merged(c.bg, patch.bg) } : {}),
    ...(patch.transition ? { transition: merged(c.transition, { ...patch.transition, duration: clamp(patch.transition.duration ?? c.transition.duration, 0.1, 5) }) } : {}),
  }));
}
/** 中身（セリフと声・効果音）が収まる長さ。 */
export function contentSeconds(p: SceneProject, c: Cut): number {
  let end = 0;
  const len = (id: string | null): number => p.sounds.find((s) => s.id === id)?.duration ?? 0;
  for (const l of c.lines) end = Math.max(end, l.start + Math.max(l.duration, len(l.soundId)));
  for (const s of c.sounds) if (!s.loop) end = Math.max(end, s.start + (s.duration ?? Math.max(0, len(s.soundId) - s.offset)));
  return end;
}
export function fitCut(p: SceneProject, id: string, pad = 0.4): SceneProject {
  const c = cutOf(p, id);
  const end = c ? contentSeconds(p, c) : 0;
  return end > 0 ? setCutDuration(p, id, Math.ceil((end + pad) * p.fps) / p.fps) : p;
}

/** カットを時刻 t（カットの中の秒）で 2 つに分ける。後ろの物は時刻をずらし、キーは境目の値で引き継ぐ。 */
export function splitCut(p: SceneProject, id: string, t: number): Added {
  const i = p.cuts.findIndex((c) => c.id === id);
  if (i < 0 || p.cuts.length >= SCENE_MAX_CUTS) return { p, id: null };
  // 効果は、分けても見え方が変わらないように直してから分ける: 終わりまで続く閃光は長さを決め、途中から出る物は「なだらかに出る」印を付ける
  const c0 = p.cuts[i];
  const c: Cut = c0.effects.some((e) => (e.kind === 'flash' && e.duration === null) || e.start > 0) ? { ...c0, effects: c0.effects.map((e) => ({ ...e, ...(e.kind === 'flash' && e.duration === null ? { duration: c0.duration - e.start } : {}), ...(e.start > 0 ? { soft: true } : {}) })) } : c0;
  const at = snapSec(t, p.fps);
  if (at < CUT_MIN - EPS || c.duration - at < CUT_MIN - EPS) return { p, id: null };
  const r = reid(p, c);
  const isLater = (x: { start: number }): boolean => x.start >= at - EPS;
  const before: Cut = { ...c, duration: at, lines: c.lines.filter((l) => !isLater(l)), sounds: c.sounds.filter((s) => !isLater(s)), shakes: c.shakes.filter((s) => !isLater(s)), effects: c.effects.filter((s) => !isLater(s)) };
  const head = <K extends { t: number }>(keys: readonly K[], now: K): K[] => [{ ...now, t: 0 }, ...keys.filter((k) => k.t > at + EPS).map((k) => ({ ...k, t: k.t - at }))];
  const easeAt = (keys: readonly { t: number; ease?: PlaceKey['ease'] }[]): PlaceKey['ease'] => { let e: PlaceKey['ease']; for (const k of keys) if (k.t <= at + EPS) e = k.ease; return e; };
  // 境目ちょうどのキーがあれば、その値から始める
  const from = <K extends { t: number }>(keys: readonly K[]): number => keys.find((k) => Math.abs(k.t - at) < EPS)?.t ?? at;
  const later = <K extends { start: number }>(xs: readonly K[]): K[] => xs.filter(isLater).map((x) => ({ ...x, start: Math.max(0, x.start - at) }));
  /** 境目で続いている物は、負の時刻から始まっていたことにして続ける。 */
  const going = <K extends { start: number }>(xs: readonly K[], on: (x: K) => boolean): K[] => xs.filter((x) => !isLater(x) && on(x)).map((x) => ({ ...x, start: x.start - at }));
  const after: Cut = {
    ...r.cut, name: cleanName(`${[...c.name].slice(0, SCENE_NAME_MAX - 4).join('')} の続き`, 'カット'), duration: snapSec(c.duration - at, p.fps), transition: { kind: 'cut', duration: c.transition.duration },
    camera: head(c.camera, { ...sampleCamera(c.camera, from(c.camera)), t: 0, ease: easeAt(c.camera) }),
    shakes: [...going(r.cut.shakes, (s) => s.start + s.duration > at + EPS), ...later(r.cut.shakes)],
    effects: [...going(r.cut.effects, (s) => s.duration === null || s.start + s.duration > at + EPS), ...later(r.cut.effects)],
    ...(r.cut.lighting ? { lighting: { ...r.cut.lighting, lights: r.cut.lighting.lights.map((l) => ({ ...l, from: (l.from ?? 0) + at, keys: head(l.keys, { ...sampleLightKey(l.keys, from(l.keys)), t: 0, ease: easeAt(l.keys) }) })) } } : {}),
    lines: later(r.cut.lines),
    sounds: [...going(r.cut.sounds, (s) => s.loop && s.duration === null), ...later(r.cut.sounds)],
    items: r.cut.items.map((it, k): SceneItem => {
      const src = c.items[k];
      const keys = head(src.keys, { ...samplePlace(src.keys, from(src.keys)), t: 0, ease: easeAt(src.keys) });
      if (it.kind !== 'actor') return { ...it, keys, ...(it.scroll ? { scroll: { ...it.scroll, from: (it.scroll.from ?? 0) + at } } : {}) };
      const n = it.motions.filter((m) => m.start <= at + EPS).length - 1;
      const cur = it.motions[n];
      const mixing = n > 0 && at - cur.start < cur.blend - EPS;
      const carried = [...(mixing ? [{ ...it.motions[n - 1], start: it.motions[n - 1].start - at, blend: 0 }] : []), ...(cur ? [{ ...cur, start: Math.min(0, cur.start - at), ...(mixing ? {} : { blend: 0 }) }] : [])];
      return splitLook({ ...it, keys, motions: [...carried, ...it.motions.slice(n + 1).map((m) => ({ ...m, start: m.start - at }))] }, at);
    }),
  };
  return { p: { ...r.p, cuts: [...p.cuts.slice(0, i), before, after, ...p.cuts.slice(i + 1)] }, id: after.id };
}

// ---- 置く物 --------------------------------------------------------------------------------

export function editItem(p: SceneProject, cutId: string, itemId: string, f: (it: SceneItem) => SceneItem): SceneProject {
  return editCut(p, cutId, (c) => {
    let changed = false;
    const items = c.items.map((it) => { if (it.id !== itemId) return it; const n = f(it); if (n !== it) changed = true; return n; });
    return changed ? { ...c, items } : c;
  });
}
/** その出演者の「待機」。無ければ最初の動き。 */
export function idleOf(m: Pick<CastMember, 'character' | 'motions'>): string | null {
  const list = castMotions(m);
  return (list.find((a) => a.builtin && a.name === '待機') ?? list[0])?.id ?? null;
}
/** 空いている横の位置（人数で等分した所のうち、いちばん離れた所）。 */
function freeX(c: Cut): number {
  const xs = c.items.filter((i) => i.kind === 'actor').map((i) => i.keys[0].x);
  let best = 0.5; let gap = -1;
  for (const x of [0.5, 0.28, 0.72, 0.15, 0.85, 0.4, 0.6]) {
    const d = xs.length ? Math.min(...xs.map((v) => Math.abs(v - x))) : 1;
    if (d > gap + 1e-9) { gap = d; best = x; }
  }
  return best;
}
/** 話す人を替えたセリフ。away = このカットに居ない、話していた出演者の控え（居る時・初めからナレーションの時は無い）。出す名前は触らない。 */
function spokenBy(l: Line, actorId: string | null, away?: string): Line {
  const { away: _a, ...rest } = l;
  return { ...rest, actorId, ...(actorId === null && away ? { away } : {}) };
}
/** その出演者を控えているセリフは、足した人が話す。 */
export function addActor(p: SceneProject, cutId: string, castId: string, at?: { x: number; y: number }): Added {
  const c = cutOf(p, cutId); const m = p.cast.find((x) => x.id === castId);
  if (!c || !m || c.items.length >= SCENE_MAX_ITEMS) return { p, id: null };
  const a = take(p, 'n'); const b = take(a.p, 'v');
  const x = at?.x ?? freeX(c);
  // 横向きの絵（右を向く）は、右側に置いたら左を向かせて向かい合わせにする
  const flip = m.character.view === 'side' && x > 0.5 && c.items.some((i) => i.kind === 'actor');
  const item: ActorItem = {
    kind: 'actor', id: a.id, name: m.name, castId, skinId: null, depth: 0, hidden: false,
    keys: [{ t: 0, x, y: at?.y ?? (p.height > p.width ? 0.8 : 0.93), size: p.height > p.width ? 0.55 : 0.82, rot: 0, alpha: 1, flip }],
    motions: [{ id: b.id, motionId: idleOf(m), start: 0, speed: 1, blend: 0.2 }], auto: AUTO_DEFAULT, shadow: 0,
  };
  return { p: editCut(b.p, cutId, (k) => ({ ...k, items: [...k.items, item], ...(k.lines.some((l) => l.away === castId) ? { lines: k.lines.map((l) => (l.away === castId ? spokenBy(l, a.id) : l)) } : {}) })), id: a.id };
}
export function addImageItem(p: SceneProject, cutId: string, imageId: string): Added {
  const c = cutOf(p, cutId); const img = p.images.find((x) => x.id === imageId);
  if (!c || !img || c.items.length >= SCENE_MAX_ITEMS) return { p, id: null };
  const a = take(p, 'n');
  // 枠の 8 割に収まる大きさ
  const size = Math.min(0.8, (0.8 * p.width * img.height) / Math.max(1, img.width * p.height), img.height / p.height);
  const item: ImageItem = { kind: 'image', id: a.id, name: img.name, imageId, depth: 0, hidden: false, keys: [{ t: 0, x: 0.5, y: 0.5, size: Math.max(0.02, size), rot: 0, alpha: 1, flip: false }] };
  return { p: editCut(a.p, cutId, (k) => ({ ...k, items: [...k.items, item] })), id: a.id };
}
/** 背景の層にする大きさ（枠を埋めて、カメラが少し動いても端が出ない）。 */
export function layerSize(p: Pick<SceneProject, 'width' | 'height'>, img: Pick<ImageAsset, 'width' | 'height'>): number {
  return clamp(Math.max(1, (p.width / p.height) * (img.height / Math.max(1, img.width))) * 1.12, 0.02, 6);
}
/** 絵を、枠いっぱいの層として足す（奥行き違いで重ねると、カメラが動いたとき立体に見える）。 */
export function addLayer(p: SceneProject, cutId: string, imageId: string, depth: number): Added {
  const r = addImageItem(p, cutId, imageId);
  return r.id ? { p: makeLayer(r.p, cutId, r.id, depth), id: r.id } : r;
}
export function makeLayer(p: SceneProject, cutId: string, itemId: string, depth?: number): SceneProject {
  return editItem(p, cutId, itemId, (it) => {
    const img = it.kind === 'image' ? p.images.find((a) => a.id === it.imageId) : undefined;
    if (!img) return it;
    const n: SceneItem = { ...it, depth: depth === undefined ? it.depth : clamp(depth, -0.5, 1), keys: [{ t: 0, x: 0.5, y: 0.5, size: layerSize(p, img), rot: 0, alpha: samplePlace(it.keys, 0).alpha, flip: it.keys[0].flip }] };
    return JSON.stringify([n.depth, n.keys]) === JSON.stringify([it.depth, it.keys]) ? it : n;
  });
}
export function setScroll(p: SceneProject, cutId: string, itemId: string, x: number, y: number): SceneProject {
  return editItem(p, cutId, itemId, (it) => {
    if (it.kind !== 'image' || ((it.scroll?.x ?? 0) === x && (it.scroll?.y ?? 0) === y)) return it;
    const { scroll: _s, ...rest } = it;
    return x || y ? { ...rest, scroll: { x: clamp(x, -4, 4), y: clamp(y, -4, 4) } } : rest;
  });
}
/** 置いた物を消す。その人のセリフは残り、話す人が外れる（置き直せば戻る）。 */
export function removeItem(p: SceneProject, cutId: string, itemId: string): SceneProject {
  return editCut(p, cutId, (c) => {
    const it = c.items.find((i) => i.id === itemId);
    if (!it) return c;
    return { ...c, items: c.items.filter((i) => i !== it), lines: it.kind === 'actor' && c.lines.some((l) => l.actorId === itemId) ? c.lines.map((l) => (l.actorId === itemId ? spokenBy(l, null, it.castId) : l)) : c.lines };
  });
}
/** 置いた物を消した時の知らせ（消す前の作品で聞く）。その人の話すセリフが無ければ空。 */
export function leftText(p: SceneProject, cutId: string, itemId: string): string {
  const c = cutOf(p, cutId); const it = c?.items.find((i) => i.id === itemId); const n = c?.lines.filter((l) => l.actorId === itemId).length;
  const name = it?.kind === 'actor' && n && p.cast.find((m) => m.id === it.castId)?.name;
  return name ? `「${name}」のセリフ ${n} 個は残ります。「${name}」を置くと、また話します` : '';
}
export function setItem(p: SceneProject, cutId: string, itemId: string, patch: { name?: string; depth?: number; hidden?: boolean; skinId?: string | null; auto?: ActorItem['auto']; shadow?: number; unlit?: boolean }): SceneProject {
  return editItem(p, cutId, itemId, (it): SceneItem => {
    const base = { name: patch.name !== undefined ? cleanName(patch.name, it.name) : it.name, depth: patch.depth !== undefined ? clamp(patch.depth, -0.5, 1) : it.depth, hidden: patch.hidden ?? it.hidden, ...(patch.unlit !== undefined && patch.unlit !== (it.unlit === true) ? { unlit: patch.unlit } : {}) };
    if (it.kind === 'image') return merged(it, base);
    return merged(it, { ...base, ...(patch.skinId !== undefined ? { skinId: patch.skinId } : {}), ...(patch.auto ? { auto: merged(it.auto, patch.auto) } : {}), ...(patch.shadow !== undefined ? { shadow: clamp(patch.shadow, 0, 1) } : {}) });
  });
}
/** 同じ奥行きの中での前後。 */
export function shiftItem(p: SceneProject, cutId: string, itemId: string, dir: 1 | -1): SceneProject {
  return editCut(p, cutId, (c) => {
    const i = c.items.findIndex((x) => x.id === itemId); const j = i + dir;
    if (i < 0 || j < 0 || j >= c.items.length) return c;
    const items = [...c.items]; [items[i], items[j]] = [items[j], items[i]];
    return { ...c, items };
  });
}

// ---- キー（置き場所・カメラ）-----------------------------------------------------------------

function putKey<K extends { t: number }>(keys: readonly K[], k: K): readonly K[] {
  const i = keys.findIndex((x) => Math.abs(x.t - k.t) < EPS);
  if (i >= 0) return keys.map((x, n) => (n === i ? k : x));
  if (keys.length >= SCENE_MAX_KEYS) return keys; // いっぱい（呼ぶ側は「変わらない」と扱う）
  return [...keys, k].sort((a, b) => a.t - b.t);
}
const limPlace = (k: PlaceKey): PlaceKey => ({ ...k, x: clamp(k.x, -2, 3), y: clamp(k.y, -2, 3), size: clamp(k.size, 0.02, 6), rot: clamp(k.rot, -3600, 3600), alpha: clamp(k.alpha, 0, 1) });
const limCamera = (k: CameraKey): CameraKey => ({ ...k, x: clamp(k.x, -1, 2), y: clamp(k.y, -1, 2), zoom: clamp(k.zoom, 0.3, 6), rot: clamp(k.rot, -360, 360) });

/**
 * 置き場所を変える。キーが 1 つだけで key = false なら、そのキーを直す（カットの間ずっと同じ所）。
 * それ以外は時刻 t のキーを打つ（無ければその時刻の値から作る）。
 */
export function place(p: SceneProject, cutId: string, itemId: string, t: number, patch: Partial<Omit<PlaceKey, 't'>>, key = false): SceneProject {
  const at = snapSec(Math.max(0, t), p.fps);
  return editItem(p, cutId, itemId, (it) => {
    if (it.keys.length === 1 && !key) return { ...it, keys: [limPlace({ ...it.keys[0], ...patch })] };
    const have = it.keys.find((k) => Math.abs(k.t - at) < EPS);
    const keys = putKey(it.keys, limPlace({ ...(have ?? samplePlace(it.keys, at)), t: at, ...patch }));
    return keys === it.keys ? it : { ...it, keys };
  });
}
/** 「話す人に寄ったり引いたりする」が、start から話すセリフのために打つキーの時刻（話し始める少し前）。 */
export const shotTime = (start: number, fps: number): number => snapSec(Math.max(0, start - 0.1), fps);
export function camera(p: SceneProject, cutId: string, t: number, patch: Partial<Omit<CameraKey, 't'>>, key = false): SceneProject {
  const at = snapSec(Math.max(0, t), p.fps);
  return editCut(p, cutId, (c) => {
    if (c.camera.length === 1 && !key) return { ...c, camera: [limCamera({ ...c.camera[0], ...patch })] };
    const have = c.camera.find((k) => Math.abs(k.t - at) < EPS);
    const keys = putKey(c.camera, limCamera({ ...(have ?? sampleCamera(c.camera, at)), t: at, ...patch }));
    return keys === c.camera ? c : { ...c, camera: keys };
  });
}
function dropKey<K extends { t: number }>(keys: readonly K[], t: number): readonly K[] {
  return keys.length <= 1 || !keys.some((k) => Math.abs(k.t - t) < EPS) ? keys : keys.filter((k) => Math.abs(k.t - t) >= EPS);
}
function shiftKey<K extends { t: number }>(keys: readonly K[], from: number, to: number): readonly K[] {
  const k = keys.find((x) => Math.abs(x.t - from) < EPS);
  if (!k || Math.abs(from - to) < EPS) return keys;
  return [...keys.filter((x) => x !== k && Math.abs(x.t - to) >= EPS), { ...k, t: to }].sort((a, b) => a.t - b.t);
}
/** who = null はカメラ・置いた物か照明の id。 */
export function removeKey(p: SceneProject, cutId: string, who: string | null, t: number): SceneProject {
  if (who === null) return editCut(p, cutId, (c) => { const camera_ = dropKey(c.camera, t); return camera_ === c.camera ? c : { ...c, camera: camera_ }; });
  if (isLight(cutOf(p, cutId), who)) return editLight(p, cutId, who, (l) => { const keys = dropKey(l.keys, t); return keys === l.keys ? l : { ...l, keys }; });
  return editItem(p, cutId, who, (it) => { const keys = dropKey(it.keys, t); return keys === it.keys ? it : { ...it, keys }; });
}
export function moveKey(p: SceneProject, cutId: string, who: string | null, from: number, to: number): SceneProject {
  const c = cutOf(p, cutId);
  if (!c) return p;
  const at = snapSec(clamp(to, 0, c.duration), p.fps);
  if (who === null) return editCut(p, cutId, (x) => { const k = shiftKey(x.camera, from, at); return k === x.camera ? x : { ...x, camera: k }; });
  if (isLight(c, who)) return editLight(p, cutId, who, (l) => { const keys = shiftKey(l.keys, from, at); return keys === l.keys ? l : { ...l, keys }; });
  return editItem(p, cutId, who, (it) => { const keys = shiftKey(it.keys, from, at); return keys === it.keys ? it : { ...it, keys }; });
}
export function setKeyEase(p: SceneProject, cutId: string, who: string | null, t: number, ease: PlaceKey['ease']): SceneProject {
  const f = <K extends { t: number; ease?: PlaceKey['ease'] }>(keys: readonly K[]): readonly K[] => (keys.some((k) => Math.abs(k.t - t) < EPS) ? keys.map((k) => (Math.abs(k.t - t) < EPS ? { ...k, ease } : k)) : keys);
  if (who === null) return editCut(p, cutId, (c) => { const k = f(c.camera); return k === c.camera ? c : { ...c, camera: k }; });
  if (isLight(cutOf(p, cutId), who)) return editLight(p, cutId, who, (l) => { const keys = f(l.keys); return keys === l.keys ? l : { ...l, keys }; });
  return editItem(p, cutId, who, (it) => { const keys = f(it.keys); return keys === it.keys ? it : { ...it, keys }; });
}
export function clearKeys(p: SceneProject, cutId: string, who: string | null, t: number): SceneProject {
  if (who === null) return editCut(p, cutId, (c) => (c.camera.length <= 1 ? c : { ...c, camera: [{ ...sampleCamera(c.camera, t), t: 0 }] }));
  if (isLight(cutOf(p, cutId), who)) return editLight(p, cutId, who, (l) => (l.keys.length <= 1 ? l : { ...l, keys: [{ ...sampleLightKey(l.keys, t), t: 0 }] }));
  return editItem(p, cutId, who, (it) => (it.keys.length <= 1 ? it : { ...it, keys: [{ ...samplePlace(it.keys, t), t: 0 }] }));
}

/** よく使うカメラの動き。カットの長さに合わせてキーを置き換える。 */
export const CAMERA_MOVES: readonly { id: string; name: string }[] = [
  { id: 'still', name: '止める' }, { id: 'zoom-in', name: 'ゆっくり寄る' }, { id: 'zoom-out', name: 'ゆっくり引く' },
  { id: 'pan-right', name: '右へ流す' }, { id: 'pan-left', name: '左へ流す' }, { id: 'tilt-up', name: '下から上へ' }, { id: 'punch', name: '一気に寄る' },
];
export function applyCameraMove(p: SceneProject, cutId: string, move: string): SceneProject {
  const q = editCut(p, cutId, (c) => {
    // もとの構図: 2 つ以上のキーがあれば、両端の真ん中・いちばん引いた寄り（同じボタンを何度押しても、ずれていかない）
    const a0 = c.camera[0]; const z0 = c.camera[c.camera.length - 1]; const d = c.duration;
    const now = { x: (a0.x + z0.x) / 2, y: (a0.y + z0.y) / 2, zoom: Math.min(...c.camera.map((q) => q.zoom)) };
    const k = (t: number, o: Partial<CameraKey>): CameraKey => limCamera({ ...CAMERA_DEFAULT, x: now.x, y: now.y, zoom: now.zoom, t: snapSec(t, p.fps), ...o });
    const z = now.zoom;
    const two = (a: Partial<CameraKey>, b: Partial<CameraKey>): CameraKey[] => (d > 2 / p.fps ? [k(0, a), k(d, b)] : [k(0, a)]);
    switch (move) {
      case 'zoom-in': return { ...c, camera: two({ zoom: z }, { zoom: z * 1.25 }) };
      case 'zoom-out': return { ...c, camera: two({ zoom: z * 1.25 }, { zoom: z }) };
      case 'pan-right': return { ...c, camera: two({ x: now.x - 0.12, zoom: Math.max(z, 1.15) }, { x: now.x + 0.12, zoom: Math.max(z, 1.15) }) };
      case 'pan-left': return { ...c, camera: two({ x: now.x + 0.12, zoom: Math.max(z, 1.15) }, { x: now.x - 0.12, zoom: Math.max(z, 1.15) }) };
      case 'tilt-up': return { ...c, camera: two({ y: now.y + 0.125, zoom: Math.max(z, 1.3) }, { y: now.y - 0.125, zoom: Math.max(z, 1.3) }) };
      case 'punch': { const e = Math.min(d, 0.25); return { ...c, camera: d > 3 / p.fps ? [k(0, { zoom: z, ease: 'out' }), k(e, { zoom: z * 1.5 })] : [k(0, { zoom: z * 1.5 })] }; }
      default: return { ...c, camera: [k(0, {})] };
    }
  });
  return JSON.stringify(cutOf(q, cutId)?.camera) === JSON.stringify(cutOf(p, cutId)?.camera) ? p : q;
}
/** 出ているキャラの上半身に寄る（t の時刻のキーか、カット全体）。 */
export function cameraToItem(p: SceneProject, cutId: string, itemId: string, t: number, zoom = 1.8, key = false): SceneProject {
  const it = cutOf(p, cutId)?.items.find((i) => i.id === itemId);
  if (!it) return p;
  const pl = samplePlace(it.keys, t);
  const cy = it.kind === 'actor' ? pl.y - pl.size * 0.72 : pl.y;
  // 奥の物ほどカメラの動きが効かない分だけ、大きく動かす
  const k = parallax(it.depth);
  return camera(p, cutId, t, { x: 0.5 + (pl.x - 0.5) / k, y: 0.5 + (cy - 0.5) / k, zoom }, key);
}

export function addShake(p: SceneProject, cutId: string, t: number, o: Partial<Omit<Shake, 'id'>> = {}): Added {
  const c = cutOf(p, cutId);
  if (!c || c.shakes.length >= SCENE_MAX_CLIPS) return { p, id: null };
  const a = take(p, 'k');
  const s: Shake = { id: a.id, start: snapSec(clamp(t, 0, c.duration), p.fps), duration: o.duration ?? 0.5, amp: o.amp ?? 0.02, freq: o.freq ?? 14 };
  return { p: editCut(a.p, cutId, (x) => ({ ...x, shakes: [...x.shakes, s].sort((m, n) => m.start - n.start) })), id: a.id };
}
export function setShake(p: SceneProject, cutId: string, id: string, patch: Partial<Omit<Shake, 'id'>>): SceneProject {
  return editCut(p, cutId, (c) => (!c.shakes.some((s) => s.id === id) ? c : {
    ...c, shakes: c.shakes.map((s) => (s.id === id ? {
      ...s, start: patch.start === undefined ? s.start : snapSec(clamp(patch.start, 0, c.duration), p.fps), duration: clamp(patch.duration ?? s.duration, 0.05, 30), amp: clamp(patch.amp ?? s.amp, 0, 0.2), freq: clamp(patch.freq ?? s.freq, 1, 30),
    } : s)).sort((m, n) => m.start - n.start),
  }));
}
export const removeShake = (p: SceneProject, cutId: string, id: string): SceneProject => editCut(p, cutId, (c) => (c.shakes.some((s) => s.id === id) ? { ...c, shakes: c.shakes.filter((s) => s.id !== id) } : c));

// ---- 効果 ----------------------------------------------------------------------------------

export function addEffect(p: SceneProject, cutId: string, t: number, kind: EffectKind, o: Partial<Omit<Effect, 'id' | 'kind'>> = {}): Added {
  const c = cutOf(p, cutId);
  if (!c || c.effects.length >= SCENE_MAX_EFFECTS) return { p, id: null };
  const a = take(p, 'f'); const d = effectInfo(kind);
  // 天気や帯のように続く物は、カットの頭から
  const e: Effect = limEffect({ id: a.id, kind, start: d.duration === null ? 0 : snapSec(clamp(t, 0, Math.max(0, c.duration - 1 / p.fps)), p.fps), duration: d.duration, amount: d.amount, speed: 1, angle: d.angle ?? 0, x: 0.5, y: 0.4, color: d.color, seed: p.nextId, layer: d.layer, ...o });
  return { p: editCut(a.p, cutId, (x) => ({ ...x, effects: [...x.effects, e].sort((m, n) => m.start - n.start) })), id: a.id };
}
const limEffect = (e: Effect): Effect => ({ ...e, duration: e.duration === null ? null : clamp(e.duration, 0.05, CUT_MAX), amount: clamp(e.amount, 0, 1), speed: clamp(e.speed, 0, 5), angle: clamp(e.angle, -360, 360), x: clamp(e.x, -0.5, 1.5), y: clamp(e.y, -0.5, 1.5) });
export function setEffect(p: SceneProject, cutId: string, id: string, patch: Partial<Omit<Effect, 'id'>>): SceneProject {
  return editCut(p, cutId, (c) => {
    const cur = c.effects.find((e) => e.id === id);
    if (!cur) return c;
    const n = merged(cur, limEffect({ ...cur, ...patch, start: patch.start === undefined ? cur.start : snapSec(clamp(patch.start, 0, Math.max(0, c.duration - 1 / p.fps)), p.fps) }));
    return n === cur ? c : { ...c, effects: c.effects.map((e) => (e === cur ? n : e)).sort((a, b) => a.start - b.start) };
  });
}
export const removeEffect = (p: SceneProject, cutId: string, id: string): SceneProject => editCut(p, cutId, (c) => (c.effects.some((e) => e.id === id) ? { ...c, effects: c.effects.filter((e) => e.id !== id) } : c));

// ---- 動き ----------------------------------------------------------------------------------

/** 動きを別の物に替える。口をセリフへ写した印（spoken）は、前の動きの物なので外す。 */
function otherMotion(m: MotionClip, motionId: string | null): MotionClip {
  if (m.motionId === motionId) return m;
  const { spoken: _s, ...rest } = m;
  return { ...rest, motionId };
}

function editMotions(p: SceneProject, cutId: string, itemId: string, f: (ms: readonly MotionClip[]) => readonly MotionClip[]): SceneProject {
  return editItem(p, cutId, itemId, (it) => {
    if (it.kind !== 'actor') return it;
    const ms = f(it.motions);
    return ms === it.motions ? it : { ...it, motions: [...ms].sort((a, b) => a.start - b.start) };
  });
}
/** t から動きを始める（同じ時刻に始まる物があれば置き換え）。 */
export function putMotion(p: SceneProject, cutId: string, itemId: string, t: number, motionId: string | null): Added {
  const it = cutOf(p, cutId)?.items.find((i) => i.id === itemId);
  if (!it || it.kind !== 'actor') return { p, id: null };
  const at = snapSec(Math.max(0, t), p.fps);
  // 頭では、前のカットから続いている（負の時刻の）動きもまとめて置き換える
  const same = it.motions.filter((m) => Math.abs(m.start - at) < EPS || (at === 0 && m.start < 0)).at(-1);
  if (same) return { p: editMotions(p, cutId, itemId, (ms) => ms.filter((m) => m === same || at > 0 || m.start >= 0).map((m) => (m === same ? { ...otherMotion(m, motionId), start: at } : m))), id: same.id };
  if (it.motions.length >= SCENE_MAX_CLIPS) return { p, id: null };
  const a = take(p, 'v');
  return { p: editMotions(a.p, cutId, itemId, (ms) => [...ms, { id: a.id, motionId, start: at, speed: 1, blend: 0.2 }]), id: a.id };
}
export function setMotion(p: SceneProject, cutId: string, itemId: string, id: string, patch: Partial<Omit<MotionClip, 'id'>>): SceneProject {
  const c = cutOf(p, cutId);
  if (!c) return p;
  return editMotions(p, cutId, itemId, (ms) => {
    const cur = ms.find((m) => m.id === id);
    if (!cur) return ms;
    let start = cur.start;
    if (patch.start !== undefined) {
      start = snapSec(clamp(patch.start, 0, Math.max(0, c.duration - 1 / p.fps)), p.fps);
      if (ms.some((m) => m.id !== id && Math.abs(m.start - start) < EPS)) start = cur.start; // 重ねない
    }
    return ms.map((m) => (m.id === id ? { ...(patch.motionId === undefined ? m : otherMotion(m, patch.motionId)), ...patch, start, speed: clamp(patch.speed ?? m.speed, 0.1, 5), blend: clamp(patch.blend ?? m.blend, 0, 2) } : m));
  });
}
export const removeMotion = (p: SceneProject, cutId: string, itemId: string, id: string): SceneProject => editMotions(p, cutId, itemId, (ms) => (ms.some((m) => m.id === id) ? ms.filter((m) => m.id !== id) : ms));

// ---- セリフ --------------------------------------------------------------------------------

export function addLine(p: SceneProject, cutId: string, t: number, o: { text?: string; actorId?: string | null; position?: Line['position']; bubble?: Bubble | null } = {}): Added {
  const c = cutOf(p, cutId);
  if (!c || c.lines.length >= SCENE_MAX_LINES) return { p, id: null };
  const a = take(p, 'l');
  const text = cleanText(o.text ?? '', SCENE_TEXT_MAX);
  const actor = c.items.find((i) => i.id === o.actorId && i.kind === 'actor');
  const duration = snapSec(readSeconds(text || 'セリフ'), p.fps);
  const line: Line = {
    id: a.id, text, actorId: actor?.id ?? null, speaker: actor?.name ?? '', start: snapSec(clamp(t, 0, Math.max(0, c.duration - 1 / p.fps)), p.fps), duration, soundId: null, volume: 1,
    mouth: mouthFromText(text, duration, p.lips), subtitle: true, position: o.position ?? 'bottom',
  };
  if (o.bubble) (line as { bubble?: Bubble }).bubble = limBubble(o.bubble);
  return { p: editCut(a.p, cutId, (x) => ({ ...x, lines: [...x.lines, line].sort((m, n) => m.start - n.start) })), id: a.id };
}
const limBubble = (b: Bubble): Bubble => ({ ...b, size: clamp(b.size, 0.4, 3), at: b.at ? { x: clamp(b.at.x, 0, 1), y: clamp(b.at.y, 0, 1) } : null });
export function setLine(p: SceneProject, cutId: string, id: string, patch: Partial<Omit<Line, 'id'>>): SceneProject {
  const c = cutOf(p, cutId);
  if (!c?.lines.some((l) => l.id === id)) return p;
  const q = editCut(p, cutId, (x) => ({
    ...x,
    lines: x.lines.map((l) => {
      if (l.id !== id) return l;
      const text = patch.text !== undefined ? cleanText(patch.text, SCENE_TEXT_MAX) : l.text;
      const actorId = patch.actorId !== undefined ? (x.items.some((i) => i.id === patch.actorId && i.kind === 'actor') ? patch.actorId : null) : l.actorId;
      // 話し手を変えたら、名前も付いてくる（自分で書いた名前は patch.speaker で勝つ）
      const speaker = patch.speaker !== undefined ? cleanText(patch.speaker) : patch.actorId !== undefined ? x.items.find((i) => i.id === actorId)?.name ?? '' : l.speaker;
      let duration = patch.duration !== undefined ? snapSec(clamp(patch.duration, 1 / p.fps, CUT_MAX), p.fps) : l.duration;
      const soundId = patch.soundId !== undefined ? patch.soundId : l.soundId;
      // 声が無いセリフは、文を直すと長さと口もその文に合わせる
      if (!soundId && patch.text !== undefined && patch.duration === undefined) duration = snapSec(readSeconds(text || 'セリフ'), p.fps);
      // 手で直した口は、長さが同じ間は残す。作り直す時は、作品の口の動かし方（lips）で作る
      const kept = l.mouthByHand === true && sameLength(duration, l.duration);
      const mouth = patch.mouth ?? (!soundId && !kept && (text !== l.text || duration !== l.duration || patch.soundId === null) ? mouthFromText(text, duration, p.lips) : l.mouth);
      const byHand = patch.mouthByHand ?? (l.mouthByHand === true && mouth === l.mouth);
      const { bubble: _b, mouthByHand: _h, away, ...rest } = { ...l, ...patch };
      const bubble = patch.bubble === undefined ? l.bubble : patch.bubble;
      return { ...rest, ...(bubble ? { bubble: limBubble(bubble) } : {}), ...(away && patch.actorId === undefined ? { away } : {}), text, actorId, speaker, duration, soundId, mouth, volume: clamp(patch.volume ?? l.volume, 0, 2), start: snapSec(clamp(patch.start ?? l.start, 0, Math.max(0, x.duration - 1 / p.fps)), p.fps), ...(byHand ? { mouthByHand: true } : {}) };
    }).sort((m, n) => m.start - n.start),
  }));
  // 何も変わらないなら元の物（空の 1 手を積まない）
  const a = c.lines.find((l) => l.id === id)!; const b = cutOf(q, cutId)!.lines.find((l) => l.id === id)!;
  return sameLine(a, b) ? p : q;
}
const sameLine = (a: Line, b: Line): boolean => a.text === b.text && a.start === b.start && a.duration === b.duration && a.soundId === b.soundId && a.actorId === b.actorId && a.away === b.away && a.speaker === b.speaker && a.volume === b.volume && a.subtitle === b.subtitle
  && a.position === b.position && JSON.stringify(a.bubble ?? null) === JSON.stringify(b.bubble ?? null) && (a.mouth === b.mouth || JSON.stringify(a.mouth) === JSON.stringify(b.mouth)) && (a.mouthByHand === true) === (b.mouthByHand === true);
/** 手で直した口が、そのまま合う長さの差か（秒）。 */
const sameLength = (a: number, b: number): boolean => Math.abs(a - b) <= 0.05 + 1e-6;
/** セリフの口を差し替える。byHand = 手で直した（声を作り直しても、長さが同じ間は残る）。同じ時刻の印は後の物。 */
export function setLineMouth(p: SceneProject, cutId: string, lineId: string, mouth: readonly MouthKey[], byHand: boolean): SceneProject {
  const l = cutOf(p, cutId)?.lines.find((x) => x.id === lineId);
  if (!l) return p;
  const next = cleanMouth(mouth, CUT_MAX).filter((k, i, a) => i === a.length - 1 || a[i + 1].t - k.t > EPS);
  return setLine(p, cutId, lineId, { mouth: sameMouth(next, l.mouth) ? l.mouth : next, mouthByHand: byHand });
}
export const removeLine = (p: SceneProject, cutId: string, id: string): SceneProject => editCut(p, cutId, (c) => (c.lines.some((l) => l.id === id) ? { ...c, lines: c.lines.filter((l) => l.id !== id) } : c));
/** 作った声をセリフに付ける（古い声は捨てる）。手で直した口は、声の長さが同じ（差が 0.05 秒以内）なら残し、違えば新しい口にする。 */
export function setLineVoice(p: SceneProject, cutId: string, id: string, v: Omit<SoundAsset, 'id' | 'name'> & { mouth: Line['mouth'] }): SceneProject {
  const l = cutOf(p, cutId)?.lines.find((x) => x.id === id);
  if (!l) return p;
  const { mouth, ...asset } = v;
  const cur = l.soundId; const had = p.sounds.find((s) => s.id === cur);
  const kept = l.mouthByHand === true && (had ? sameLength(had.duration, v.duration) : sameLength(l.duration, v.duration + VOICE_TAIL));
  // 先に古い声を外す（音の数が上限でも、作り直しはできるように）
  const base = cur ? dropUnusedVoices(setLine(p, cutId, id, { soundId: null, mouth: l.mouth })) : p;
  const r = addSound(base, { ...asset, name: `声: ${[...l.text.replace(/\s+/g, ' ')].slice(0, 16).join('')}` });
  if (!r.id) return p;
  return setLine(r.p, cutId, id, { soundId: r.id, duration: v.duration + VOICE_TAIL, mouth: kept ? l.mouth : mouth, mouthByHand: kept });
}
/** 字幕は、声の終わりより少しだけ長く残す（秒）。 */
const VOICE_TAIL = 0.25;
/** 声が鳴り終わる時刻（カットの頭からの秒。字幕が残る分は入れる。字幕の長さだけを手で変えても、声の鳴っている所で見る）。 */
function voiceEnd(p: SceneProject, l: Line): number {
  const d = p.sounds.find((s) => s.id === l.soundId)?.duration ?? l.duration;
  return l.start + clamp(l.duration, d, d + VOICE_TAIL);
}
const byStart = (c: Cut): Line[] => [...c.lines].sort((a, b) => a.start - b.start);
/** 声の付いたセリフ l が、次のセリフ next に重なっているか。 */
const laps = (p: SceneProject, l: Line | undefined, next: Line | undefined): boolean => !!l?.soundId && !!next && voiceEnd(p, l) > next.start + 0.05;
/** 声の付いたセリフが、次のセリフに重なっている所の数（cutId を省くと、全部のカット）。 */
export const overlaps = (p: SceneProject, cutId?: string): number => p.cuts.reduce((n, c) => (cutId !== undefined && c.id !== cutId ? n : n + byStart(c).filter((l, i, a) => laps(p, l, a[i + 1])).length), 0);
/** 重なりを直した時に、声の後ろに空ける間（秒）。 */
const LAP_GAP = 0.15;
/**
 * 声の重なったセリフから後ろを、重なりが無くなるまで後ろへずらす（後ろのセリフどうしの間は保つ）。カットが足りなければ伸ばす。
 * ずらすセリフに付いたカメラのキー（shotTime か、話し始めと同じコマ）も、同じだけ動かす。
 * 伸ばせない時は、入る所まで。moved = 動かしたセリフの数・left = まだ重なっている所の数。
 */
export function pushLines(p: SceneProject, cutId: string): { p: SceneProject; moved: number; left: number } {
  const c = cutOf(p, cutId); const left = overlaps(p, cutId);
  if (!c || !left) return { p, moved: 0, left };
  const ls = byStart(c); const room = Math.max(c.duration, cutOf(setCutDuration(p, cutId, CUT_MAX), cutId)!.duration);
  const endOf = (l: Line): number => Math.max(l.start + l.duration, voiceEnd(p, l));
  let shift = 0; const to = new Map<string, number>();
  ls.forEach((l, i) => {
    if (laps(p, ls[i - 1], l)) {
      const want = Math.ceil((voiceEnd(p, ls[i - 1]) + LAP_GAP - l.start) * p.fps - 1e-6); const can = Math.floor((room - Math.max(...ls.slice(i).map(endOf)) - shift) * p.fps + 1e-6);
      shift += Math.max(0, Math.min(want, can)) / p.fps;
    }
    if (shift > 0) to.set(l.id, l.start + shift);
  });
  if (!to.size) return { p, moved: 0, left };
  const end = Math.max(...ls.flatMap((l) => { const t = to.get(l.id); return t === undefined ? [] : [endOf(l) - l.start + t]; }));
  let q = end > c.duration && room > c.duration ? setCutDuration(p, cutId, Math.ceil((end + 0.2) * p.fps) / p.fps) : p;
  for (const [id, start] of [...to].reverse()) q = setLine(q, cutId, id, { start }); // 後ろから動かす（同じ時刻に始まるセリフの並びが、入れ替わらない）
  // 同じコマに 2 つ当たる時は、話し始める前のキー・後のセリフの物とみる。頭のキーは、カットの初めの構図なので動かさない
  const at = (t: number): number => Math.round(t * p.fps); const by = new Map<number, number>();
  for (const time of [(l: Line) => l.start, (l: Line) => shotTime(l.start, p.fps)]) for (const l of c.lines) by.set(at(time(l)), (to.get(l.id) ?? l.start) - l.start);
  const stay = c.camera.filter((k) => at(k.t) === 0 || !by.get(at(k.t))); const go = c.camera.filter((k) => !stay.includes(k)).map((k) => ({ ...k, t: snapSec(k.t + by.get(at(k.t))!, p.fps) }));
  if (go.length) q = editCut(q, cutId, (x) => ({ ...x, camera: [...stay, ...go.filter((k) => !stay.some((s) => at(s.t) === at(k.t)))].sort((m, n) => m.t - n.t) }));
  return { p: q, moved: to.size, left: overlaps(q, cutId) };
}
/** 前のセリフの後ろに空いている所（続けて足すとき）。 */
export function nextLineTime(c: Cut, gap = 0.2): number {
  const end = c.lines.reduce((m, l) => Math.max(m, l.start + l.duration), -gap);
  return Math.max(0, end + gap);
}

// ---- 効果音・BGM -----------------------------------------------------------------------------

/** cutId = null は BGM（全体の時刻）。 */
export function addClip(p: SceneProject, cutId: string | null, soundId: string, t: number): Added {
  const s = p.sounds.find((x) => x.id === soundId);
  const list = cutId === null ? p.music : cutOf(p, cutId)?.sounds;
  if (!s || !list || list.length >= SCENE_MAX_CLIPS) return { p, id: null };
  const a = take(p, 'e');
  const bgm = cutId === null;
  const limit = bgm ? layoutOf(p).seconds : cutOf(p, cutId)!.duration;
  const clip: SoundClip = { id: a.id, soundId, start: snapSec(clamp(t, 0, Math.max(0, limit - 1 / p.fps)), p.fps), offset: 0, duration: null, volume: bgm ? 0.5 : 1, fadeIn: bgm ? 0.5 : 0, fadeOut: bgm ? 1.5 : 0, loop: bgm };
  return { p: editClips(a.p, cutId, (cs) => [...cs, clip]), id: a.id };
}
function editClips(p: SceneProject, cutId: string | null, f: (cs: readonly SoundClip[]) => readonly SoundClip[]): SceneProject {
  const sort = (cs: readonly SoundClip[]): SoundClip[] => [...cs].sort((a, b) => a.start - b.start);
  if (cutId === null) { const m = f(p.music); return m === p.music ? p : { ...p, music: sort(m) }; }
  return editCut(p, cutId, (c) => { const s = f(c.sounds); return s === c.sounds ? c : { ...c, sounds: sort(s) }; });
}
export function setClip(p: SceneProject, cutId: string | null, id: string, patch: Partial<Omit<SoundClip, 'id'>>): SceneProject {
  const limit = cutId === null ? layoutOf(p).seconds : cutOf(p, cutId)?.duration ?? 0;
  return editClips(p, cutId, (cs) => (cs.some((c) => c.id === id) ? cs.map((c) => {
    if (c.id !== id) return c;
    const n = { ...c, ...patch };
    const len = p.sounds.find((s) => s.id === n.soundId)?.duration ?? 0;
    return {
      ...n, start: patch.start === undefined ? c.start : snapSec(clamp(patch.start, 0, Math.max(0, limit - 1 / p.fps)), p.fps), offset: clamp(n.offset, 0, Math.max(0, len - 0.05)),
      duration: n.duration === null ? null : clamp(n.duration, 0.05, SCENE_MAX_SECONDS), volume: clamp(n.volume, 0, 2), fadeIn: clamp(n.fadeIn, 0, 30), fadeOut: clamp(n.fadeOut, 0, 30),
    };
  }) : cs));
}
export const removeClip = (p: SceneProject, cutId: string | null, id: string): SceneProject => editClips(p, cutId, (cs) => (cs.some((c) => c.id === id) ? cs.filter((c) => c.id !== id) : cs));
/** 効果音を別のカットへ移す。 */
export function moveClipToCut(p: SceneProject, from: string, id: string, to: string, start: number): SceneProject {
  const clip = cutOf(p, from)?.sounds.find((c) => c.id === id);
  if (!clip || from === to || !cutOf(p, to) || cutOf(p, to)!.sounds.length >= SCENE_MAX_CLIPS) return p;
  return setClip(editClips(removeClip(p, from, id), to, (cs) => [...cs, clip]), to, id, { start });
}
/** セリフを別のカットへ移す（話し手は、移った先に同じ出演者が居ればその人に。居なければ外して、誰だったかを控える）。 */
export function moveLineToCut(p: SceneProject, from: string, id: string, to: string, start: number): SceneProject {
  const a = cutOf(p, from); const b = cutOf(p, to);
  const l = a?.lines.find((x) => x.id === id);
  if (!a || !b || !l || from === to || b.lines.length >= SCENE_MAX_LINES) return p;
  const who = a.items.find((i) => i.id === l.actorId);
  const castId = who?.kind === 'actor' ? who.castId : l.away;
  const same = castId ? b.items.find((i) => i.kind === 'actor' && i.castId === castId) : undefined;
  const q = editCut(removeLine(p, from, id), to, (c) => ({ ...c, lines: [...c.lines, spokenBy(l, same?.id ?? null, castId)] }));
  // カットの中の時刻が前と同じだと、setLine は何もしないので、時刻の順はここでそろえる（収録の声は、並びの順に割り当てる）
  return editCut(setLine(q, to, id, { start }), to, (c) => ({ ...c, lines: [...c.lines].sort((m, n) => m.start - n.start) }));
}
