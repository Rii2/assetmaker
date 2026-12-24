// 出演者の表情の段（FaceClip）と衣装の切り替え（SkinKey）: 足す・直す・消す、時刻 → 顔と衣装、カットを分けた時の引き継ぎ。
// どちらも無いキャラには何もしない（同じ物を返す）。DOM なし・Node で試験できる。契約は docs/assetmaker/pro-contract.md §7.3。
import { BROW_TILT, FACE_KEYS, FACE_REST, faceFromUnknown, fullFace } from '../rig/face/params.ts';
import type { FaceState } from '../rig/face/params.ts';
import { REST_BONE } from '../rig/types.ts';
import type { BonePose, FramePose } from '../rig/types.ts';
import { clamp, cleanName, cleanText, cutOf, editItem, snapSec, take } from './edit.ts';
import type { Added } from './edit.ts';
import { CUT_MAX, SCENE_MAX_FACES, SCENE_MAX_SECONDS, SCENE_MAX_SKIN_KEYS } from './types.ts';
import type { ActorItem, FaceClip, SceneProject, SkinKey } from './types.ts';

/** 入りと終わりのなめらかさ: 足した時の秒と、上限。 */
export const FACE_FADE = 0.2;
export const FACE_FADE_MAX = 5;
/** 同じ時刻とみなす幅（edit.ts と同じ）と、コマの時刻の端数を見込む幅（秒）。 */
const EPS = 1e-4;
const TIE = 1e-9;

// ---- 時刻 → 顔 -----------------------------------------------------------------------------

/** 段 1 つの出方。rise 秒でいっぱいになり、end まで続く（fall 秒で消えていく）。 */
interface Span { readonly c: FaceClip; readonly face: Readonly<FaceState>; readonly start: number; readonly rise: number; readonly end: number; readonly fall: number }
const compiled = new WeakMap<readonly FaceClip[], readonly Span[]>();
/** 出入りになじませる秒。短い段では、長さの半分まで。EPS より短い物は、なじませない（同じ時刻とみなす幅の中で終わるので、カットを分けた所で前の段が先に消える）。 */
const fadeOf = (c: FaceClip): number => { const f = c.duration === null ? c.fade : Math.min(c.fade, c.duration / 2); return f < EPS ? 0 : f; };
/**
 * 後ろの段が前の段の終わりに重なる・触れている時は、前の段は消えていかず、後ろの段がいっぱいになった所で終わる（間に素の顔が挟まらない）。
 * 後ろの段が前の段より先に終わる時は、前の段はそのまま（後ろの段が消えると、また見える）。
 */
function spansOf(faces: readonly FaceClip[]): readonly Span[] {
  const hit = compiled.get(faces);
  if (hit) return hit;
  const list = [...faces].sort((a, b) => a.start - b.start); const n = list.length;
  const until = (i: number): number => { const d = list[i].duration; return d === null ? (i + 1 < n ? list[i + 1].start : Infinity) : list[i].start + d; };
  const out: Span[] = new Array<Span>(n); const handed: boolean[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const c = list[i]; const end = until(i); const fade = fadeOf(c);
    // カットの頭からの段は、なじませずに出す（動きの最初の 1 つと同じ）
    const rise = i === 0 && Math.abs(c.start) < TIE ? 0 : fade;
    let j = i + 1;
    while (j < n && list[j].start <= end + EPS && until(j) < end - EPS) j++;
    handed[i] = j < n && list[j].start <= end + EPS;
    out[i] = { c, face: fullFace(c.face), start: c.start, rise, ...(handed[i] ? { end: Math.min(list[j].start + out[j].rise, handed[j] ? out[j].end : Infinity), fall: 0 } : { end, fall: fade }) };
  }
  compiled.set(faces, out);
  return out;
}
const smooth = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
function weightAt(s: Span, t: number): number {
  if (t < s.start - TIE || t >= s.end - TIE) return 0;
  return Math.min(s.rise > 0 ? smooth((t - s.start) / s.rise) : 1, s.fall > 0 ? smooth((s.end - t) / s.fall) : 1);
}
/** 口の絵が出る間（なじみの半分を境に替わる）。ちょうど半分の所はコマの時刻に乗りやすいので、端数で行き来しないように少し幅を見る。 */
const mouthOn = (s: Span, t: number): boolean => t >= s.start + s.rise / 2 - 1e-5 && t <= s.end - s.fall / 2 + 1e-5;
/**
 * 時刻 t（カットの中の秒）の顔。どの段も出ていなければ null。重なった所は、後から始まった段が勝つ（なじむ間は混ざる）。
 * mouth = セリフの無い間に出す口の絵の名前（undefined = 今の口のまま）。
 */
export function faceAtTime(faces: readonly FaceClip[] | undefined, t: number): { face: FaceState; mouth: string | null | undefined } | null {
  if (!faces || !faces.length) return null;
  let face: FaceState | null = null; let mouth: string | undefined;
  for (const s of spansOf(faces)) {
    const w = weightAt(s, t);
    if (!(w > 0)) continue;
    const from: Readonly<FaceState> = face ?? FACE_REST;
    face = w >= 1 ? { ...s.face } : Object.fromEntries(FACE_KEYS.map((k) => [k, from[k] + (s.face[k] - from[k]) * w])) as FaceState;
    if (mouthOn(s, t)) mouth = s.c.mouth || undefined;
  }
  return face && { face, mouth };
}
/** a と b で顔が同じになる時刻（秒・これより前は同じ。ずっと同じなら Infinity）。 */
export function facesSameUntil(a: readonly FaceClip[] | undefined, b: readonly FaceClip[] | undefined): number {
  if (a === b) return Infinity;
  const x = a ? spansOf(a) : []; const y = b ? spansOf(b) : [];
  let t = Infinity;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i]; const q = y[i];
    if (!p || !q || p.start !== q.start || p.rise !== q.rise || (p.c.mouth || '') !== (q.c.mouth || '') || FACE_KEYS.some((k) => p.face[k] !== q.face[k])) t = Math.min(t, p?.start ?? Infinity, q?.start ?? Infinity);
    // 終わりだけが違う時は、消え始める所までは同じ
    else if (p.end !== q.end || p.fall !== q.fall) t = Math.min(t, p.end - p.fall, q.end - q.fall);
  }
  return t;
}
/** タイムラインに出す範囲（カットの中の秒）。終わりを決めていない段は、次の段か、カットの終わりまで。カットの外だけに在る段は null。 */
export function faceRange(faces: readonly FaceClip[], id: string, seconds: number): { start: number; end: number } | null {
  const i = faces.findIndex((c) => c.id === id); const c = faces[i];
  if (!c) return null;
  const start = Math.max(0, c.start); const end = Math.min(seconds, c.duration === null ? faces[i + 1]?.start ?? Infinity : c.start + c.duration);
  return end > start ? { start, end } : null;
}

/**
 * 姿勢（動きの顔）に、顔の値を足した新しい姿勢。いっぱい（-1〜1）で止める。rise = まゆの高さ 1 の動き（params.ts の browRise）。
 * 動きの側がもういっぱいを越えている所は、そこから先へ広げないだけにする（段の入りで値が飛ばない）。
 */
export function poseWithFace(pose: FramePose, f: Readonly<FaceState>, rise: number): FramePose {
  const bones: Record<string, BonePose> = { ...pose.bones }; let changed = false;
  const add = (id: string, prop: 'tx' | 'ty' | 'rot', v: number, unit: number): void => {
    const b = bones[id] ?? REST_BONE; const now = b[prop]; const top = Math.abs(unit);
    const next = Math.min(Math.max(top, now), Math.max(Math.min(-top, now), now + v * unit));
    if (v !== 0 && next !== now) { bones[id] = { ...b, [prop]: next }; changed = true; }
  };
  add('faceTurn', 'tx', f.turnX, 1); add('faceTurn', 'ty', f.turnY, 1); add('gaze', 'tx', f.gazeX, 1); add('gaze', 'ty', f.gazeY, 1); add('lidL', 'ty', f.lidL, 1); add('lidR', 'ty', f.lidR, 1);
  add('browL', 'ty', f.browL, -rise); add('browR', 'ty', f.browR, -rise); add('browL', 'rot', f.browTilt, BROW_TILT); add('browR', 'rot', f.browTilt, -BROW_TILT);
  return changed ? { ...pose, bones } : pose;
}

// ---- 表情の段の編集 --------------------------------------------------------------------------

const editActor = (p: SceneProject, cutId: string, itemId: string, f: (it: ActorItem) => ActorItem): SceneProject => editItem(p, cutId, itemId, (it) => (it.kind === 'actor' ? f(it) : it));
/** 差し替える（空なら項目ごと外す）。 */
function putFaces(it: ActorItem, faces: readonly FaceClip[]): ActorItem {
  const { faces: _f, ...rest } = it;
  return faces.length ? { ...rest, faces: [...faces].sort((a, b) => a.start - b.start) } : rest;
}
const sameFace = (a: FaceClip, b: FaceClip): boolean => a.name === b.name && a.start === b.start && a.duration === b.duration && a.fade === b.fade && (a.mouth || '') === (b.mouth || '') && JSON.stringify(a.face) === JSON.stringify(b.face);
/** 段の中身を範囲に収める。口の絵の名前は、空・null・undefined なら「今の口のまま」（項目を持たない）。 */
export function cleanFace(c: FaceClip): FaceClip {
  const mouth = c.mouth ? cleanText(c.mouth) : '';
  return { id: c.id, name: cleanName(c.name, '表情'), start: c.start, duration: c.duration === null ? null : clamp(c.duration, 1 / 60, SCENE_MAX_SECONDS), face: faceFromUnknown(c.face) ?? {}, ...(mouth ? { mouth } : {}), fade: clamp(c.fade, 0, FACE_FADE_MAX) };
}
/** 段の始まりに使える時刻（コマの頭・カットの中）。 */
const inCut = (p: SceneProject, cutId: string, t: number): number => snapSec(clamp(t, 0, Math.max(0, (cutOf(p, cutId)?.duration ?? 0) - 1 / p.fps)), p.fps);
const wholeFrames = (d: number | null, fps: number): number | null => (d === null ? null : Math.max(1 / fps, snapSec(clamp(d, 0, SCENE_MAX_SECONDS), fps)));

/** t から表情の段を始める（o.start は見ない）。長さを決めなければ、次の表情か、カットの終わりまで。同じ時刻に始まる段があれば、中身を入れ替える（id はそのまま）。 */
export function addFace(p: SceneProject, cutId: string, itemId: string, t: number, o: Partial<Omit<FaceClip, 'id'>>): Added {
  const it = cutOf(p, cutId)?.items.find((i) => i.id === itemId);
  if (!it || it.kind !== 'actor') return { p, id: null };
  const have = it.faces ?? []; const start = inCut(p, cutId, t);
  // 頭では、前のカットから続いている（負の時刻の）段もまとめて入れ替える（動きの putMotion と同じ）
  const under = (c: FaceClip): boolean => Math.abs(c.start - start) < EPS || (start === 0 && c.start < 0);
  const old = have.filter(under).at(-1);
  if (!old && have.length >= SCENE_MAX_FACES) return { p, id: null };
  const a = old ? { id: old.id, p } : take(p, 'x');
  const next = cleanFace({ id: a.id, name: o.name ?? '', start, duration: wholeFrames(o.duration ?? null, p.fps), face: o.face ?? {}, mouth: o.mouth, fade: o.fade ?? FACE_FADE });
  if (old && sameFace(old, next)) return { p, id: old.id };
  return { p: editActor(a.p, cutId, itemId, (x) => putFaces(x, [...have.filter((c) => !under(c)), next])), id: a.id };
}
/** 段を直す。始まりは、ほかの段と同じ時刻には動かさない（一緒に渡した長さも使わない）。mouth は、項目があれば（undefined・null でも）その値にする。 */
export function setFaceClip(p: SceneProject, cutId: string, itemId: string, id: string, patch: Partial<Omit<FaceClip, 'id'>>): SceneProject {
  return editActor(p, cutId, itemId, (it) => {
    const cur = it.faces?.find((c) => c.id === id);
    if (!cur) return it;
    let start = patch.start === undefined ? cur.start : inCut(p, cutId, patch.start);
    const stay = it.faces!.some((c) => c !== cur && Math.abs(c.start - start) < EPS);
    if (stay) start = cur.start;
    const next = cleanFace({ id, start, name: patch.name === undefined ? cur.name : cleanName(patch.name, cur.name), duration: patch.duration === undefined || (stay && patch.start !== undefined) ? cur.duration : wholeFrames(patch.duration, p.fps), face: patch.face ?? cur.face, mouth: 'mouth' in patch ? patch.mouth : cur.mouth, fade: patch.fade ?? cur.fade });
    return sameFace(cur, next) ? it : putFaces(it, it.faces!.map((c) => (c === cur ? next : c)));
  });
}
export const removeFace = (p: SceneProject, cutId: string, itemId: string, id: string): SceneProject => editActor(p, cutId, itemId, (it) => (it.faces?.some((c) => c.id === id) ? putFaces(it, it.faces.filter((c) => c.id !== id)) : it));

// ---- 衣装の切り替え ---------------------------------------------------------------------------

/** 時刻 t の衣装（null = 今の見た目）。最初の切り替えより前は、置いた物の skinId。 */
export function skinAtTime(item: Pick<ActorItem, 'skinId' | 'skinKeys'>, t: number): string | null {
  let id = item.skinId;
  for (const k of item.skinKeys ?? []) { if (k.t > t + 1e-6) break; id = k.skinId; }
  return id;
}
/** a と b で衣装が同じになる時刻（秒・これより前は同じ）。 */
export function skinsSameUntil(a: Pick<ActorItem, 'skinId' | 'skinKeys'>, b: Pick<ActorItem, 'skinId' | 'skinKeys'>): number {
  if (a.skinId !== b.skinId) return 0;
  const x = a.skinKeys ?? []; const y = b.skinKeys ?? [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i]?.t !== y[i]?.t || x[i]?.skinId !== y[i]?.skinId) return Math.min(x[i]?.t ?? Infinity, y[i]?.t ?? Infinity);
  return Infinity;
}
function putSkins(it: ActorItem, keys: readonly SkinKey[]): ActorItem {
  const { skinKeys: _k, ...rest } = it;
  return keys.length ? { ...rest, skinKeys: [...keys].sort((a, b) => a.t - b.t) } : rest;
}
const isAt = (t: number) => (k: SkinKey): boolean => Math.abs(k.t - t) < EPS;

/** t から先の衣装を替える（null = 今の見た目に戻す）。同じ時刻の切り替えは入れ替える。その出演者に無い衣装・上限なら、作品はそのまま。 */
export function setSkinKey(p: SceneProject, cutId: string, itemId: string, t: number, skinId: string | null): SceneProject {
  const at = inCut(p, cutId, t);
  return editActor(p, cutId, itemId, (it) => {
    const have = it.skinKeys ?? []; const old = have.find(isAt(at));
    if (skinId !== null && !p.cast.find((m) => m.id === it.castId)?.character.skins.some((s) => s.id === skinId)) return it;
    if (old ? old.skinId === skinId : have.length >= SCENE_MAX_SKIN_KEYS) return it;
    return putSkins(it, [...have.filter((k) => k !== old), { t: at, skinId }]);
  });
}
/** 切り替えの時刻を動かす（動かした先に別の切り替えがあれば、それと入れ替わる）。 */
export function moveSkinKey(p: SceneProject, cutId: string, itemId: string, from: number, to: number): SceneProject {
  const at = inCut(p, cutId, to);
  return editActor(p, cutId, itemId, (it) => {
    const k = it.skinKeys?.find(isAt(from));
    return !k || isAt(at)(k) ? it : putSkins(it, [...it.skinKeys!.filter((x) => x !== k && !isAt(at)(x)), { ...k, t: at }]);
  });
}
export const removeSkinKey = (p: SceneProject, cutId: string, itemId: string, t: number): SceneProject => editActor(p, cutId, itemId, (it) => (it.skinKeys?.some(isAt(t)) ? putSkins(it, it.skinKeys.filter((k) => !isAt(t)(k))) : it));

// ---- カットを分ける ---------------------------------------------------------------------------

/** 分けた所ちょうどで始まる段は、ごくわずかに前から続いている事にする（頭から始まる段は、なじませずに出すため）。 */
const JOINT = 1e-8;
/** at で分けた後ろの側の段。またがる段は負の時刻から続け、入りの途中・終わりの途中でも同じ顔から始まる。 */
function carryFaces(faces: readonly FaceClip[], at: number): FaceClip[] {
  const out: FaceClip[] = [];
  for (const s of spansOf(faces)) {
    const c = s.c;
    if (c.start > at + EPS) { out.push({ ...c, start: Math.min(CUT_MAX, c.start - at) }); continue; }
    if (s.end <= at + EPS) continue;
    const gone = at - c.start; const fade = fadeOf(c);
    // なじませずに出ていた段を、なじみ終わる前に分けた: もういっぱいに出ている所から続ける
    if (s.rise < fade && gone < fade) out.push({ ...c, start: -fade, fade, ...(c.duration === null ? {} : { duration: Math.min(SCENE_MAX_SECONDS, c.duration - gone + fade) }) });
    else out.push({ ...c, start: Math.min(-JOINT, c.start - at) });
  }
  return out;
}
/** カットを at で分けた後ろの側の、表情と衣装（どちらも無ければ同じ物）。前の側は何もしない（終わりで消えていかない）。 */
export function splitLook(it: ActorItem, at: number): ActorItem {
  if (!it.faces && !it.skinKeys) return it;
  const next = putSkins(putFaces(it, it.faces ? carryFaces(it.faces, at) : []), (it.skinKeys ?? []).filter((k) => k.t > at + EPS).map((k) => ({ ...k, t: k.t - at })));
  return { ...next, skinId: skinAtTime(it, at + EPS) };
}
