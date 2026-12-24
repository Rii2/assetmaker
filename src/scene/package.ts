// .amscene（作品の包み）の読み書き。包み = ZIP（無圧縮）: project.json・cast/<id>.amchar・images/<id>・sounds/<id>。
// 出演者は 10 アニメの .amchar をそのまま入れる（10 でも開ける）。絵と音は元のファイルのまま。DOM なし（PNG は PngCodec に任せる）。
import { droppedNotes, fitMotionsJson, packCharacter, unpackCharacter } from '../rig/package.ts';
import { AUTO_DEFAULT, RigError } from '../rig/types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigTemplate } from '../rig/types.ts';
import { UnzipLimitError, unzip } from '../util/unzip.ts';
import { zipStore } from '../util/zip.ts';
import { EFFECTS, effectInfo } from './effects.ts';
import { cleanRelief } from '../light/types.ts';
import { LIGHT_KINDS, LIGHTING_DEFAULT, limLight, limLightKey } from './lights.ts';
import { BG_DEFAULT, CAMERA_DEFAULT, SUBTITLE_DEFAULT, clamp, cleanText, dropUnusedVoices } from './edit.ts';
import { FACE_FADE, FACE_FADE_MAX, cleanFace } from './faces.ts';
import { cleanBeat } from './markers.ts';
import { cleanLips, cleanMouth } from './mouth.ts';
import { cleanFps } from './timeline.ts';
import {
  CUT_MAX, CUT_MIN, FRAME_MAX, FRAME_MIN, SCENE_MAX_CAST, SCENE_MAX_CLIPS, SCENE_MAX_CUTS, SCENE_MAX_EFFECTS, SCENE_MAX_FACES, SCENE_MAX_IMAGES, SCENE_MAX_ITEMS, SCENE_MAX_KEYS, SCENE_MAX_LIGHTS, SCENE_MAX_LINES,
  SCENE_MAX_MARKERS, SCENE_MAX_SECONDS, SCENE_MAX_SKIN_KEYS, SCENE_MAX_SOUNDS, SCENE_TEXT_MAX, SceneError, TRANSITIONS,
} from './types.ts';
import type { Background, Bubble, CameraKey, CastMember, Cut, Ease, Effect, FaceClip, ImageAsset, LightKey, Lighting, Line, Marker, MotionClip, PlaceKey, Relief, SceneItem, SceneLight, SceneProject, Shake, SkinKey, SoundAsset, SoundClip } from './types.ts';

const bad = (m: string): SceneError => new SceneError('bad_file', m);
const enc = new TextEncoder();

/** 包みの大きさの上限。 */
const PACKAGE_MAX = 1536 * 1024 * 1024;
/** 入りきらない時だけ、カットで使っている動きを先に並べる（どれも入る時は、並びも中身も変えない）。 */
function usedFirst(p: SceneProject, m: CastMember): readonly RigAnimation[] {
  if (fitMotionsJson(m.motions).dropped === 0) return m.motions;
  const used = new Set(p.cuts.flatMap((c) => c.items.flatMap((i) => (i.kind === 'actor' && i.castId === m.id ? i.motions.map((x) => x.motionId) : []))));
  return [...m.motions.filter((a) => used.has(a.id)), ...m.motions.filter((a) => !used.has(a.id))];
}
/** onNotes = 大きすぎて入らなかった物の知らせ（在る時だけ呼ぶ）。 */
export async function packScene(project: SceneProject, png: PngCodec, onProgress?: (done: number, total: number) => void, onNotes?: (notes: string[]) => void): Promise<Uint8Array> {
  const p = dropUnusedVoices(project);
  const files: { name: string; data: Uint8Array }[] = [];
  const n = p.cast.length + 1;
  let lost = 0;
  for (const [i, m] of p.cast.entries()) {
    onProgress?.(i, n);
    files.push({ name: `cast/${m.id}.amchar`, data: await packCharacter(m.character, m.template, png, usedFirst(p, m), (k) => { lost += k; }) });
  }
  for (const a of p.images) files.push({ name: `images/${a.id}`, data: a.bytes });
  for (const a of p.sounds) files.push({ name: `sounds/${a.id}`, data: a.bytes });
  const doc = {
    format: 'amscene', ...p,
    cast: p.cast.map((m) => ({ id: m.id, name: m.name, ...(m.voice ? { voice: m.voice } : {}), ...(m.relief ? { relief: m.relief } : {}) })),
    images: p.images.map(({ bytes: _b, ...a }) => a),
    sounds: p.sounds.map(({ bytes: _b, ...a }) => a),
  };
  // 読むときの上限（unpackScene）より大きい物は作らない = 保存した物は必ず開ける
  if (files.reduce((s, x) => s + x.data.length, 0) > PACKAGE_MAX - 16 * 1024 * 1024) throw new SceneError('too_large', '素材の合計が大きすぎて保存できません（1.5 GB まで）。使っていない音や絵を消してください');
  const out = zipStore([{ name: 'project.json', data: enc.encode(JSON.stringify(doc)) }, ...files]);
  onProgress?.(n, n);
  if (lost) onNotes?.(droppedNotes(lost));
  return out;
}

// ---- 読む ----------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown, what: string): Obj => { if (!isObj(v)) throw bad(`${what} が読めません`); return v; };
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const num = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
const str = (v: unknown, max = 40): string => (typeof v === 'string' ? cleanText(v, max) : '');
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const color = (v: unknown, d: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
const mime = (v: unknown, ok: RegExp, d: string): string => (typeof v === 'string' && ok.test(v) ? v : d);
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const ease = (v: unknown): { ease?: Ease } => (EASES.includes(v as Ease) ? { ease: v as Ease } : {});

/** 時刻の昇順・同じ時刻は後の物。空なら既定 1 つ。 */
function keysOf<K extends { t: number }>(v: unknown, one: (o: Obj) => K, dflt: K): K[] {
  const list = arr(v, SCENE_MAX_KEYS).filter(isObj).map(one).sort((a, b) => a.t - b.t);
  const out: K[] = [];
  for (const k of list) { if (out.length && Math.abs(out[out.length - 1].t - k.t) < 1e-4) out[out.length - 1] = k; else out.push(k); }
  return out.length ? out : [dflt];
}

export interface Loaded { project: SceneProject; notes: string[] }

export async function unpackScene(bytes: Uint8Array, png: PngCodec, onProgress?: (done: number, total: number) => void): Promise<Loaded> {
  let entries: { name: string; data: Uint8Array }[];
  try {
    entries = await unzip(bytes, { maxTotal: PACKAGE_MAX, maxEntry: 1024 * 1024 * 1024 });
  } catch (e) {
    if (e instanceof UnzipLimitError) throw new SceneError('too_large', 'ファイルが大きすぎます');
    throw bad('作品のファイルとして開けませんでした');
  }
  const files = new Map(entries.map((e) => [e.name, e.data]));
  const main = files.get('project.json');
  if (!main) throw bad('作品のファイルではありません');
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(main)); } catch { throw bad('作品の中身が読めません'); }
  const d = obj(raw, '作品');
  if (d.format !== 'amscene') throw bad('作品のファイルではありません');
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 1) throw bad('作品の版が読めません');
  if (d.version > 1) throw new SceneError('unsupported', '新しい版で作られたファイルです');
  const notes: string[] = [];
  const ids = new Set<string>();
  /** 使える id だけ（重なり・変な字はその物ごと捨てる）。 */
  const own = (v: unknown): string | null => { if (typeof v !== 'string' || !/^[a-z][a-z0-9]{0,15}$/.test(v) || ids.has(v)) return null; ids.add(v); return v; };

  const cast: CastMember[] = [];
  const castRaw = arr(d.cast, SCENE_MAX_CAST).filter(isObj);
  for (const [i, c] of castRaw.entries()) {
    onProgress?.(i, castRaw.length);
    const id = own(c.id); const data = id ? files.get(`cast/${id}.amchar`) : undefined;
    const name = str(c.name) || 'キャラクター';
    if (!id || !data) { notes.push(`${name} の絵が入っていません`); continue; }
    let r: { character: RigCharacter; template: RigTemplate | null; motions: RigAnimation[] };
    try { r = await unpackCharacter(data, png); } catch (e) { notes.push(`${name} を読めませんでした（${e instanceof RigError ? e.message : 'ファイルが壊れています'}）`); continue; }
    if (!r.template) { notes.push(`${name} の素体を読めませんでした`); continue; }
    const v = isObj(c.voice) ? { voice: { speaker: Math.round(num(c.voice.speaker, 0, 1e9, 0)), speed: num(c.voice.speed, 0.5, 2, 1) } } : {};
    cast.push({ id, name, character: r.character, template: r.template, motions: r.motions, ...v, ...reliefOf(c.relief) });
  }
  const images: ImageAsset[] = [];
  for (const a of arr(d.images, SCENE_MAX_IMAGES).filter(isObj)) {
    const id = own(a.id); const data = id ? files.get(`images/${id}`) : undefined;
    const width = num(a.width, 0, 20000, 0); const height = num(a.height, 0, 20000, 0);
    if (!id || !data || !(width >= 1) || !(height >= 1)) { notes.push(`絵「${str(a.name) || '名前なし'}」が入っていません`); continue; }
    images.push({ id, name: str(a.name) || '絵', mime: mime(a.mime, /^image\/[a-z0-9.+-]+$/i, 'image/png'), bytes: data, width, height, ...reliefOf(a.relief), ...(typeof a.normalId === 'string' ? { normalId: a.normalId } : {}) });
  }
  // 入っていないノーマルマップを指していたら外す
  images.forEach((a, i) => { if (a.normalId !== undefined && (a.normalId === a.id || !images.some((b) => b.id === a.normalId))) { const { normalId: _n, ...rest } = a; images[i] = rest; } });
  const sounds: SoundAsset[] = [];
  for (const a of arr(d.sounds, SCENE_MAX_SOUNDS).filter(isObj)) {
    const id = own(a.id); const data = id ? files.get(`sounds/${id}`) : undefined;
    const duration = num(a.duration, 0, 36000, 0);
    if (!id || !data || !(duration > 0)) { notes.push(`音「${str(a.name) || '名前なし'}」が入っていません`); continue; }
    const v = isObj(a.voice) ? { voice: { text: str(a.voice.text, SCENE_TEXT_MAX), speaker: num(a.voice.speaker, 0, 1e9, 0), speed: num(a.voice.speed, 0.5, 2, 1) } } : {};
    sounds.push({ id, name: str(a.name) || '音', mime: mime(a.mime, /^(audio|video)\/[a-z0-9.+-]+$/i, 'audio/wav'), bytes: data, duration, ...v });
  }
  const soundId = (v: unknown): string | null => (sounds.some((s) => s.id === v) ? (v as string) : null);

  const clip = (o: Obj): SoundClip | null => {
    const id = own(o.id); const s = soundId(o.soundId);
    if (!id || !s) return null;
    return {
      id, soundId: s, start: num(o.start, -CUT_MAX, SCENE_MAX_SECONDS, 0), offset: num(o.offset, 0, 36000, 0), duration: o.duration === null || o.duration === undefined ? null : num(o.duration, 0.05, SCENE_MAX_SECONDS, 1),
      volume: num(o.volume, 0, 2, 1), fadeIn: num(o.fadeIn, 0, 30, 0), fadeOut: num(o.fadeOut, 0, 30, 0), loop: bool(o.loop, false),
    };
  };
  const byStart = <T extends { start: number }>(xs: T[]): T[] => xs.sort((a, b) => a.start - b.start);
  const some = <T>(v: unknown, max: number, f: (o: Obj) => T | null): T[] => arr(v, max).filter(isObj).map(f).filter((x): x is T => x !== null);

  const placeKey = (o: Obj): PlaceKey => ({ t: num(o.t, 0, CUT_MAX, 0), x: num(o.x, -2, 3, 0.5), y: num(o.y, -2, 3, 0.5), size: num(o.size, 0.02, 6, 0.5), rot: num(o.rot, -3600, 3600, 0), alpha: num(o.alpha, 0, 1, 1), flip: bool(o.flip, false), ...ease(o.ease) });
  const cameraKey = (o: Obj): CameraKey => ({ t: num(o.t, 0, CUT_MAX, 0), x: num(o.x, -1, 2, 0.5), y: num(o.y, -1, 2, 0.5), zoom: num(o.zoom, 0.3, 6, 1), rot: num(o.rot, -360, 360, 0), ...ease(o.ease) });
  const scroll = (v: unknown): { scroll?: { x: number; y: number } } => { const s = isObj(v) ? { x: num(v.x, -4, 4, 0), y: num(v.y, -4, 4, 0) } : null; return s && (s.x || s.y) ? { scroll: { ...s, ...(isObj(v) && typeof v.from === 'number' ? { from: num(v.from, 0, 120, 0) } : {}) } } : {}; };
  const bubble = (v: unknown): { bubble?: Bubble } => (isObj(v) ? { bubble: { kind: oneOf(v.kind, ['round', 'shout', 'think', 'box'] as const, 'round'), vertical: bool(v.vertical, true), size: num(v.size, 0.4, 3, 1), at: isObj(v.at) ? { x: num(v.at.x, 0, 1, 0.5), y: num(v.at.y, 0, 1, 0.3) } : null } } : {});
  // 知らない種類の効果は捨てる
  const effect = (o: Obj): Effect | null => {
    const kind = EFFECTS.find((e) => e.id === o.kind)?.id; const id = own(o.id);
    if (!kind || !id) return null;
    const d = effectInfo(kind);
    return {
      id, kind, start: num(o.start, -CUT_MAX, CUT_MAX, 0), duration: o.duration === null ? null : num(o.duration, 0.05, CUT_MAX, d.duration ?? 1), amount: num(o.amount, 0, 1, d.amount), speed: num(o.speed, 0, 5, 1), angle: num(o.angle, -360, 360, d.angle ?? 0),
      x: num(o.x, -0.5, 1.5, 0.5), y: num(o.y, -0.5, 1.5, 0.4), color: color(o.color, d.color), seed: Math.round(num(o.seed, 0, 1e12, 1)), layer: oneOf(o.layer, ['back', 'front'] as const, d.layer),  ...(o.soft === true ? { soft: true } : {}),
    };
  };
  const lightKey = (o: Obj): LightKey => limLightKey({ t: num(o.t, 0, CUT_MAX, 0), x: num(o.x, -1, 2, 0.5), y: num(o.y, -1, 2, 0.3), level: num(o.level, 0, 4, 1), ...ease(o.ease) });
  const light = (o: Obj): SceneLight | null => {
    const kind = LIGHT_KINDS.find((k) => k.id === o.kind)?.id; const id = own(o.id);
    if (!kind || !id) return null;
    return limLight({
      id, kind, name: str(o.name), color: color(o.color, '#ffffff'), depth: num(o.depth, -0.5, 1, -0.25), radius: num(o.radius, 0.05, 4, 1), angle: num(o.angle, -3600, 3600, 90), cone: num(o.cone, 5, 170, 50), flicker: num(o.flicker, 0, 1, 0), glow: num(o.glow, 0, 1, 0),
      off: bool(o.off, false), seed: Math.round(num(o.seed, 0, 1e12, 1)), keys: keysOf(o.keys, lightKey, lightKey({})), ...(typeof o.from === 'number' ? { from: num(o.from, 0, SCENE_MAX_SECONDS, 0) } : {}),
    });
  };
  const lighting = (v: unknown): { lighting?: Lighting } => (isObj(v) ? { lighting: {
    on: bool(v.on, true), ambient: color(v.ambient, LIGHTING_DEFAULT.ambient), level: num(v.level, 0, 2, LIGHTING_DEFAULT.level), look: oneOf(v.look, ['soft', 'toon'] as const, 'soft'), gloss: num(v.gloss, 0, 1, LIGHTING_DEFAULT.gloss), lights: some(v.lights, SCENE_MAX_LIGHTS, light),
  } } : {});
  const item = (o: Obj): SceneItem | null => {
    const id = own(o.id);
    if (!id) return null;
    const base = { id, name: str(o.name) || '置いた物', depth: num(o.depth, -0.5, 1, 0), hidden: bool(o.hidden, false), keys: keysOf(o.keys, placeKey, placeKey({})), ...(o.unlit === true ? { unlit: true } : {}) };
    if (o.kind === 'image') return images.some((a) => a.id === o.imageId) ? { kind: 'image', ...base, imageId: o.imageId as string, ...scroll(o.scroll) } : null;
    const m = cast.find((c) => c.id === o.castId);
    if (o.kind !== 'actor' || !m) return null;
    const a = isObj(o.auto) ? o.auto : {};
    /** 口をセリフへ写した区間。数でない・空の区間は、印の無い動きと同じ。 */
    const spoken = (v: unknown): Pick<MotionClip, 'spoken'> => (isObj(v) && typeof v.from === 'number' && typeof v.to === 'number' && v.to > v.from ? { spoken: { from: num(v.from, 0, CUT_MAX, 0), to: num(v.to, 0, CUT_MAX, 0), volume: num(v.volume, 0, 2, 1) } } : {});
    const motions = byStart(some(o.motions, SCENE_MAX_CLIPS, (x): MotionClip | null => {
      const mid = own(x.id);
      // 知らない動きの id もそのまま持つ（描くときは基準の姿勢）
      return mid ? { id: mid, motionId: typeof x.motionId === 'string' ? x.motionId.slice(0, 80) : null, start: num(x.start, -SCENE_MAX_SECONDS, CUT_MAX, 0), speed: num(x.speed, 0.1, 5, 1), blend: num(x.blend, 0, 2, 0.2), ...spoken(x.spoken) } : null;
    }));
    const skin = (v: unknown): string | null => (m.character.skins.some((s) => s.id === v) ? (v as string) : null);
    const faces = byStart(some(o.faces, SCENE_MAX_FACES, (x): FaceClip | null => {
      const fid = own(x.id);
      return fid ? cleanFace({
        id: fid, name: str(x.name), start: num(x.start, -SCENE_MAX_SECONDS, CUT_MAX, 0), duration: typeof x.duration === 'number' ? num(x.duration, 1 / 60, SCENE_MAX_SECONDS, 1) : null,
        face: x.face as FaceClip['face'], mouth: str(x.mouth), fade: num(x.fade, 0, FACE_FADE_MAX, FACE_FADE),
      }) : null;
    }));
    // 入っていない衣装への切り替えは「今の見た目」に
    const dressed = some(o.skinKeys, SCENE_MAX_SKIN_KEYS, (x) => (typeof x.t === 'number' ? x : null));
    const skinKey = (x: Obj): SkinKey => ({ t: num(x.t, 0, CUT_MAX, 0), skinId: skin(x.skinId) });
    return {
      kind: 'actor', ...base, castId: m.id, skinId: skin(o.skinId), motions, shadow: num(o.shadow, 0, 1, 0),
      auto: { breath: num(a.breath, 0, 2, AUTO_DEFAULT.breath), blink: num(a.blink, 0, 2, AUTO_DEFAULT.blink), sway: num(a.sway, 0, 2, AUTO_DEFAULT.sway) },
      ...(faces.length ? { faces } : {}), ...(dressed.length ? { skinKeys: keysOf(dressed, skinKey, skinKey({})) } : {}),
    };
  };
  let seconds = 0;
  const cuts: Cut[] = [];
  for (const [i, c] of arr(d.cuts, SCENE_MAX_CUTS).filter(isObj).entries()) {
    const id = own(c.id);
    if (!id) continue;
    const full = num(c.duration, CUT_MIN, CUT_MAX, Math.max(CUT_MIN, 3)); const duration = Math.min(full, SCENE_MAX_SECONDS - seconds);
    if (duration < CUT_MIN - 1e-6) { notes.push('長すぎる所を切りました'); break; }
    if (full - duration > 0.1) notes.push('長すぎる所を切りました');
    seconds += duration;
    const b = isObj(c.bg) ? c.bg : {};
    const imageId = images.some((a) => a.id === b.imageId) ? (b.imageId as string) : null;
    const kind = oneOf(b.kind, ['color', 'gradient', 'image', 'none'] as const, BG_DEFAULT.kind);
    const bg: Background = {
      kind: kind === 'image' && !imageId ? 'color' : kind, color: color(b.color, BG_DEFAULT.color), color2: color(b.color2, BG_DEFAULT.color2), imageId, fit: oneOf(b.fit, ['cover', 'contain'] as const, 'cover'),
      scale: num(b.scale, 0.1, 3, 1.1), x: num(b.x, 0, 1, 0.5), y: num(b.y, 0, 1, 0.5), depth: num(b.depth, -0.5, 1, 0.5), blur: num(b.blur, 0, 0.1, 0),
    };
    const items = some(c.items, SCENE_MAX_ITEMS, item);
    const tr = isObj(c.transition) ? c.transition : {};
    const lines = byStart(some(c.lines, SCENE_MAX_LINES, (o): Line | null => {
      const lid = own(o.id);
      if (!lid) return null;
      const dur = num(o.duration, 1 / 60, CUT_MAX, 1);
      return {
        id: lid, text: str(o.text, SCENE_TEXT_MAX), actorId: items.some((x) => x.id === o.actorId && x.kind === 'actor') ? (o.actorId as string) : null, speaker: str(o.speaker), start: num(o.start, 0, CUT_MAX, 0), duration: dur,
        soundId: soundId(o.soundId), volume: num(o.volume, 0, 2, 1), mouth: cleanMouth(o.mouth, CUT_MAX), subtitle: bool(o.subtitle, true), position: oneOf(o.position, ['bottom', 'top', 'center'] as const, 'bottom'), ...bubble(o.bubble), ...(o.mouthByHand === true ? { mouthByHand: true } : {}),
        ...(!items.some((x) => x.id === o.actorId && x.kind === 'actor') && cast.some((m) => m.id === o.away) ? { away: o.away as string } : {}),
      };
    }));
    cuts.push({
      id, name: str(c.name) || `カット ${i + 1}`, duration, bg, items, camera: keysOf(c.camera, cameraKey, CAMERA_DEFAULT), lines,
      shakes: byStart(some(c.shakes, SCENE_MAX_CLIPS, (o): Shake | null => { const sid = own(o.id); return sid ? { id: sid, start: num(o.start, -30, CUT_MAX, 0), duration: num(o.duration, 0.05, 30, 0.5), amp: num(o.amp, 0, 0.2, 0.02), freq: num(o.freq, 1, 30, 14) } : null; })),
      effects: byStart(some(c.effects, SCENE_MAX_EFFECTS, effect)), ...lighting(c.lighting),
      transition: { kind: oneOf(tr.kind, TRANSITIONS.map((t) => t.id), 'cut'), duration: num(tr.duration, 0.1, 5, 0.5) },
      sounds: byStart(some(c.sounds, SCENE_MAX_CLIPS, clip)),
    });
  }
  if (!cuts.length) throw bad('カットが 1 つもありません');
  const sb = isObj(d.subtitle) ? d.subtitle : {};
  const en = isObj(d.ending) ? d.ending : {};
  const music = byStart(some(d.music, SCENE_MAX_CLIPS, clip));
  const markers = some(d.markers, SCENE_MAX_MARKERS, (o): Marker | null => { const id = typeof o.t === 'number' ? own(o.id) : null; return id ? { id, t: num(o.t, 0, SCENE_MAX_SECONDS, 0), name: str(o.name) || '目印' } : null; }).sort((a, b) => a.t - b.t);
  const beat = cleanBeat(d.beat); const lips = cleanLips(d.lips);
  // 次の id は、読んだどの id の番号よりも大きくする（段と動きの多い作品では十万を超えるので、引数に並べない）
  let maxId = 0;
  for (const x of ids) maxId = Math.max(maxId, Number(/\d+$/.exec(x)?.[0] ?? 0));
  const project: SceneProject = {
    version: 1, name: str(d.name).trim() || '動画', width: evenIn(d.width, 1080), height: evenIn(d.height, 1920), fps: cleanFps(num(d.fps, 1, 60, 30)), cast, images, sounds, cuts, music,
    ducking: num(d.ducking, 0, 1, 0.6), ending: { kind: oneOf(en.kind, ['none', 'black', 'white'] as const, 'none'), duration: num(en.duration, 0.1, 10, 1) },
    subtitle: {
      look: oneOf(sb.look, ['outline', 'box', 'plain'] as const, SUBTITLE_DEFAULT.look), font: oneOf(sb.font, ['gothic', 'maru', 'mincho'] as const, SUBTITLE_DEFAULT.font), size: num(sb.size, 0.02, 0.15, SUBTITLE_DEFAULT.size),
      color: color(sb.color, SUBTITLE_DEFAULT.color), edge: color(sb.edge, SUBTITLE_DEFAULT.edge), showSpeaker: bool(sb.showSpeaker, false), typing: bool(sb.typing, false),
    },
    ...(markers.length ? { markers } : {}), ...(beat ? { beat } : {}), ...(lips ? { lips } : {}),
    nextId: Math.max(Math.floor(num(d.nextId, 1, 1e12, 1)), maxId + 1),
  };
  onProgress?.(castRaw.length, castRaw.length);
  return { project, notes: [...new Set(notes)] };
}
const reliefOf = (v: unknown): { relief?: Relief } => { const r = cleanRelief(v); return r ? { relief: r } : {}; };
const evenIn = (v: unknown, d: number): number => { const r = Math.round(num(v, FRAME_MIN, FRAME_MAX, d)); return r + (r % 2); };
