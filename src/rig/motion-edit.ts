// 自分の動きのキー編集（純粋な関数）。型と意味の正本は pose-types.ts。DOM を触らない・引数を書き換えない。
// どの操作の結果も validateAnimation が空になるように作る（loop の両端は同じ値・時刻は昇順・長さの中）。
import { sampleKeys, validateAnimation } from './anim.ts';
import { boneDef } from './family.ts';
import { AMMOTION_FORMAT, KEY_SNAP, MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import type {
  DeleteKeysFn, DuplicateMotionFn, KeyTimesFn, MotionFromUnknownFn, MotionToJsonFn, MoveKeysFn, NewMotionFn, SetDurationFn,
  SetEaseFn, SetKeysAtFn, SnapMotionTimeFn, CloseLoopFn,
} from './pose-types.ts';
import { HUMANOID_SLOTS, RIG_NAME_MAX, RigError } from './types.ts';
import type { BoneProp, BoneTrack, Ease, Key, RigAnimation, RigView, SlotTrack, VariantTag } from './types.ts';

const EPS = 1e-6;
const SNAP_N = Math.round(1 / KEY_SNAP);
/** 1 トラックのキーの数の上限（.ammotion・.amchar の読み込み）。 */
export const MOTION_MAX_KEYS = 2000;
const MAX_TRACKS = 200;
const MAX_SLOT_TRACKS = 200;
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const PROPS: readonly BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];

const bad = (msg: string): RigError => new RigError('bad_file', msg);
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 自分の動きの id（'user-' + 乱数 8 桁の 16 進）。 */
export function newMotionId(): string {
  return 'user-' + Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
}

function cutName(s: string, fallback: string): string {
  const t = s.trim().slice(0, RIG_NAME_MAX).trim();
  return t || fallback;
}

function clampDuration(d: number): number {
  return clamp(Number.isFinite(d) ? d : 1, MOTION_MIN_SECONDS, MOTION_MAX_SECONDS);
}

/** 〔仮〕約束 SnapMotionTimeFn の置き場。担当 ENGINE が作り直す（今は格子だけ）。 */
export const snapMotionTime: SnapMotionTimeFn = (anim, t) => snapTime(t, anim ? anim.duration : Number.POSITIVE_INFINITY);
/** 〔仮〕約束 CloseLoopFn の置き場。担当 ENGINE が作る（今はそのまま返す）。 */
export const closeLoop: CloseLoopFn = (anim) => anim;

/** KEY_SNAP に吸着して 0〜dur に収める。 */
function snapTime(t: number, dur: number): number {
  const s = Math.round((Number.isFinite(t) ? t : 0) * SNAP_N) / SNAP_N;
  return Math.min(dur, Math.max(0, s));
}

const isStart = (t: number): boolean => Math.abs(t) <= EPS;
const isEnd = (t: number, dur: number): boolean => Math.abs(t - dur) <= EPS;

/** 時刻 t のキーを書く（同じ時刻は値だけ上書き・新しいキーの ease は直前のキーの物）。 */
function upsert(keys: readonly Key[], t: number, v: number): Key[] {
  const i = keys.findIndex((k) => Math.abs(k.t - t) <= EPS);
  if (i >= 0) return keys.map((k, j) => (j === i ? { ...k, t, v } : { ...k }));
  let prevT = -Infinity;
  let prevEase: Ease | undefined;
  for (const k of keys) if (k.t < t && k.t > prevT) { prevT = k.t; prevEase = k.ease; }
  const nk: Key = prevEase !== undefined ? { t, v, ease: prevEase } : { t, v };
  return [...keys.map((k) => ({ ...k })), nk].sort((a, b) => a.t - b.t);
}

/** loop のトラックで最初と最後の値が違うなら、両端（0 と長さ）に endV を打って閉じる。 */
function closeKeysLoop(keys: Key[], dur: number, endV: number): Key[] {
  if (keys.length < 2) return keys;
  if (Math.abs(keys[0].v - keys[keys.length - 1].v) <= EPS) return keys;
  return upsert(upsert(keys, 0, endV), dur, endV);
}

const trackKey = (bone: string, prop: BoneProp): string => `${bone}.${prop}`;

function writeKey(tracks: BoneTrack[], bone: string, prop: BoneProp, t: number, v: number, dur: number, loop: boolean): BoneTrack[] {
  const idx = tracks.findIndex((tr) => tr.bone === bone && tr.prop === prop);
  const old = idx >= 0 ? tracks[idx].keys : [];
  let keys: Key[];
  if (loop && (isStart(t) || isEnd(t, dur))) keys = upsert(upsert(old, 0, v), dur, v);
  else {
    keys = upsert(old, t, v);
    if (loop) keys = closeKeysLoop(keys, dur, old.length ? old[0].v : v);
  }
  if (idx >= 0) return tracks.map((tr, i) => (i === idx ? { ...tr, keys } : tr));
  return [...tracks, { bone, prop, keys }];
}

export const setKeysAt: SetKeysAtFn = (anim, time, pose, bones) => {
  const dur = anim.duration;
  const t = snapTime(time, dur);
  let tracks = anim.tracks;
  const seen = new Set<string>();
  for (const bone of bones) {
    if (seen.has(bone) || !boneDef(bone)) continue;
    seen.add(bone);
    const bp = pose.bones[bone];
    const props: BoneProp[] = bone === 'root' ? ['rot', 'tx', 'ty'] : ['rot'];
    for (const prop of props) {
      const raw = bp ? bp[prop] : 0;
      tracks = writeKey(tracks, bone, prop, t, isNum(raw) ? raw : 0, dur, anim.loop);
    }
  }
  return { ...anim, tracks };
};

interface Ref { bone: string; prop: BoneProp; t: number }
function refsOf(refs: readonly Ref[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const r of refs) {
    const k = trackKey(r.bone, r.prop);
    const l = m.get(k);
    if (l) l.push(r.t); else m.set(k, [r.t]);
  }
  return m;
}
const hits = (ts: readonly number[], t: number): boolean => ts.some((x) => Math.abs(x - t) <= EPS);

export const deleteKeys: DeleteKeysFn = (anim, keys) => {
  const by = refsOf(keys);
  const dur = anim.duration;
  const tracks: BoneTrack[] = [];
  for (const tr of anim.tracks) {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts) { tracks.push(tr); continue; }
    const endsHit = anim.loop && ts.some((x) => isStart(x) || isEnd(x, dur)) && tr.keys.some((k) => hits(ts, k.t) && (isStart(k.t) || isEnd(k.t, dur)));
    let rest = tr.keys.filter((k) => !hits(ts, k.t) && !(endsHit && (isStart(k.t) || isEnd(k.t, dur))));
    if (anim.loop && endsHit) {
      // 両端を消した後に最初と最後の値が違う（間にキーが残る）なら、閉じた loop でなくなるので消さない
      if (rest.length >= 2 && Math.abs(rest[0].v - rest[rest.length - 1].v) > EPS) { tracks.push(tr); continue; }
    } else if (anim.loop) rest = closeKeysLoop(rest, dur, tr.keys[0].v);
    if (rest.length) tracks.push({ ...tr, keys: rest });
  }
  return { ...anim, tracks };
};

export const moveKeys: MoveKeysFn = (anim, keys, dt) => {
  const by = refsOf(keys);
  const dur = anim.duration;
  const lastGrid = Math.max(KEY_SNAP, (Math.ceil(dur * SNAP_N - 1e-9) - 1) / SNAP_N);
  const dest = (t: number): number => {
    let n = snapTime(t + dt, dur);
    if (anim.loop) {
      // loop の 0 と長さは両端の物。中のキーはそこへは動かさない
      if (n <= EPS) n = 1 / SNAP_N;
      if (n >= dur - EPS) n = lastGrid;
    }
    return n;
  };
  const tracks = anim.tracks.map((tr) => {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts || !Number.isFinite(dt)) return tr;
    const mover = (k: Key): boolean => hits(ts, k.t) && !(anim.loop && (isStart(k.t) || isEnd(k.t, dur)));
    const movers = tr.keys.filter(mover);
    if (!movers.length) return tr;
    const moved = new Map<number, Key>();
    for (const k of movers) { const n = dest(k.t); moved.set(n, { ...k, t: n }); }
    const rest = tr.keys.filter((k) => !mover(k) && ![...moved.keys()].some((n) => Math.abs(n - k.t) <= EPS)).map((k) => ({ ...k }));
    let out = [...rest, ...moved.values()].sort((a, b) => a.t - b.t);
    if (anim.loop) out = closeKeysLoop(out, dur, tr.keys[0].v);
    return { ...tr, keys: out };
  });
  return { ...anim, tracks };
};

export const setEase: SetEaseFn = (anim, keys, ease) => {
  const by = refsOf(keys);
  const tracks = anim.tracks.map((tr) => {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts || !tr.keys.some((k) => hits(ts, k.t))) return tr;
    return { ...tr, keys: tr.keys.map((k) => (hits(ts, k.t) ? { ...k, ease } : k)) };
  });
  return { ...anim, tracks };
};

export const keyTimes: KeyTimesFn = (anim, bones) => {
  const only = bones ? new Set(bones) : null;
  const all: number[] = [];
  for (const tr of anim.tracks) {
    if (only && !only.has(tr.bone)) continue;
    for (const k of tr.keys) all.push(k.t);
  }
  all.sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of all) if (!out.length || t - out[out.length - 1] > EPS) out.push(t);
  return out;
};

export const newMotion: NewMotionFn = (view: RigView, o) => ({
  version: 1,
  id: o.id ?? newMotionId(),
  name: cutName(String(o.name ?? ''), '新しい動き'),
  family: 'humanoid',
  views: [view],
  duration: clampDuration(o.duration),
  loop: !!o.loop,
  tracks: [],
  builtin: false,
});

export const duplicateMotion: DuplicateMotionFn = (src, o) => {
  const copy = structuredClone(src) as RigAnimation;
  const suffix = '（コピー）';
  const name = o?.name !== undefined
    ? cutName(o.name, cutName(src.name, '動き') + suffix)
    : cutName(src.name.slice(0, Math.max(1, RIG_NAME_MAX - suffix.length)) + suffix, '動き' + suffix);
  copy.id = o?.id ?? newMotionId();
  copy.name = name;
  copy.builtin = false;
  copy.baseId = src.baseId ?? src.id;
  return copy;
};

/** keys の d より後ろを消して、端（d）に今の値のキーを打つ。loop は最初のキーと同じ値で閉じる。 */
function trimKeys(keys: readonly Key[], d: number, loop: boolean): Key[] {
  const kept = keys.filter((k) => k.t <= d + EPS).map((k) => ({ ...k, t: Math.min(k.t, d) }));
  if (kept.length === keys.length) return kept;
  return upsert(kept, d, loop ? keys[0].v : sampleKeys(keys, d));
}

export const setDuration: SetDurationFn = (anim, duration, mode) => {
  const d = clampDuration(duration);
  const old = anim.duration;
  const out: RigAnimation = { ...anim, duration: d };
  if (!(old > 0) || Math.abs(d - old) <= EPS) { out.duration = d; return out; }
  if (mode === 'scale') {
    const r = d / old;
    const sk = (keys: readonly Key[]): Key[] => keys.map((k) => ({ ...k, t: Math.min(d, k.t * r) }));
    out.tracks = anim.tracks.map((tr) => ({ ...tr, keys: sk(tr.keys) }));
    if (anim.slotTracks) {
      out.slotTracks = anim.slotTracks.map((st): SlotTrack => ({
        slot: st.slot,
        ...(st.alpha ? { alpha: sk(st.alpha) } : {}),
        ...(st.tags ? { tags: st.tags.map((g) => ({ ...g, t: Math.min(d, g.t * r) })) } : {}),
        ...(st.z ? { z: st.z.map((g) => ({ ...g, t: Math.min(d, g.t * r) })) } : {}),
      }));
    }
    return out;
  }
  if (d >= old) return out;
  out.tracks = anim.tracks.map((tr) => ({ ...tr, keys: trimKeys(tr.keys, d, anim.loop) })).filter((tr) => tr.keys.length > 0);
  if (anim.slotTracks) {
    out.slotTracks = anim.slotTracks.map((st): SlotTrack => ({
      slot: st.slot,
      ...(st.alpha ? { alpha: trimKeys(st.alpha, d, anim.loop) } : {}),
      ...(st.tags ? { tags: st.tags.filter((g) => g.t <= d + EPS).map((g) => ({ ...g, t: Math.min(d, g.t) })) } : {}),
      ...(st.z ? { z: st.z.filter((g) => g.t <= d + EPS).map((g) => ({ ...g, t: Math.min(d, g.t) })) } : {}),
    }));
  }
  return out;
};

export const motionToJson: MotionToJsonFn = (anim) => JSON.stringify({ format: AMMOTION_FORMAT, version: 1, animation: anim }, null, 2);

// ---- 読み込み（検査して直す）-------------------------------------------------------------------

function cleanKeys(raw: unknown, dur: number, what: string, o: { positive?: boolean; range?: [number, number] } = {}): Key[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw bad(`${what}: キーが配列ではありません`);
  if (raw.length > MOTION_MAX_KEYS) throw bad(`${what}: キーが ${MOTION_MAX_KEYS} 個を超えています`);
  const list: Key[] = [];
  for (const k of raw) {
    if (!isObj(k) || !isNum(k.t) || !isNum(k.v)) continue;
    if (k.t < -EPS || k.t > dur + 1e-9) continue;
    if (o.positive && !(k.v > 0)) continue;
    const v = o.range ? clamp(k.v, o.range[0], o.range[1]) : k.v;
    const t = clamp(k.t, 0, dur);
    list.push(typeof k.ease === 'string' && (EASES as readonly string[]).includes(k.ease) ? { t, v, ease: k.ease as Ease } : { t, v });
  }
  list.sort((a, b) => a.t - b.t);
  const out: Key[] = [];
  for (const k of list) {
    if (out.length && k.t === out[out.length - 1].t) out[out.length - 1] = k; else out.push(k);
  }
  return out;
}

function cleanSlotTracks(raw: unknown, dur: number): SlotTrack[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw bad('slotTracks が配列ではありません');
  if (raw.length > MAX_SLOT_TRACKS) throw bad('slotTracks が多すぎます');
  const out: SlotTrack[] = [];
  for (const s of raw) {
    if (!isObj(s) || typeof s.slot !== 'string' || !HUMANOID_SLOTS.some((x) => x.id === s.slot)) continue;
    const st: SlotTrack = { slot: s.slot };
    const alpha = cleanKeys(s.alpha, dur, `slot ${s.slot}.alpha`, { range: [0, 1] });
    if (alpha.length) st.alpha = alpha;
    if (Array.isArray(s.tags)) {
      if (s.tags.length > MOTION_MAX_KEYS) throw bad(`slot ${s.slot}.tags が多すぎます`);
      const tags: { t: number; tag: VariantTag | null }[] = [];
      for (const g of s.tags) {
        if (!isObj(g) || !isNum(g.t) || g.t < -EPS || g.t > dur + 1e-9) continue;
        if (g.tag !== null && g.tag !== 'closed' && g.tag !== 'open') continue;
        tags.push({ t: clamp(g.t, 0, dur), tag: g.tag });
      }
      tags.sort((a, b) => a.t - b.t);
      if (tags.length) st.tags = tags;
    }
    if (Array.isArray(s.z)) {
      if (s.z.length > MOTION_MAX_KEYS) throw bad(`slot ${s.slot}.z が多すぎます`);
      const zs: { t: number; z: number }[] = [];
      for (const g of s.z) {
        if (!isObj(g) || !isNum(g.t) || !isNum(g.z) || g.t < -EPS || g.t > dur + 1e-9) continue;
        zs.push({ t: clamp(g.t, 0, dur), z: g.z });
      }
      zs.sort((a, b) => a.t - b.t);
      const uniq: { t: number; z: number }[] = [];
      for (const g of zs) { if (uniq.length && g.t === uniq[uniq.length - 1].t) uniq[uniq.length - 1] = g; else uniq.push(g); }
      if (uniq.length) st.z = uniq;
    }
    if (st.alpha || st.tags || st.z) out.push(st);
  }
  return out;
}

export const motionFromUnknown: MotionFromUnknownFn = (v) => {
  if (!isObj(v)) throw bad('動きの形ではありません');
  let a: Obj = v;
  if (v.format !== undefined || v.animation !== undefined) {
    if (v.format !== undefined && v.format !== AMMOTION_FORMAT) throw bad('.ammotion の形式ではありません');
    if (v.version !== undefined && v.version !== 1) throw bad('知らない版の動きです');
    if (!isObj(v.animation)) throw bad('animation がありません');
    a = v.animation;
  }
  if (a.version !== undefined && a.version !== 1) throw bad('知らない版の動きです');
  if (a.family !== undefined && a.family !== 'humanoid') throw bad('family が humanoid ではありません');
  if (!isNum(a.duration)) throw bad('長さが数ではありません');
  const duration = clampDuration(a.duration);
  const views: RigView[] = [];
  if (Array.isArray(a.views)) for (const x of a.views) if ((x === 'front' || x === 'side') && !views.includes(x)) views.push(x);
  if (!views.length) throw bad('使える向きがありません');
  if (!Array.isArray(a.tracks)) throw bad('tracks が配列ではありません');
  if (a.tracks.length > MAX_TRACKS) throw bad('トラックが多すぎます');

  const loop = a.loop === true;
  const tracks: BoneTrack[] = [];
  const seen = new Set<string>();
  for (const tr of a.tracks) {
    if (!isObj(tr) || typeof tr.bone !== 'string' || !boneDef(tr.bone)) continue;
    if (typeof tr.prop !== 'string' || !(PROPS as readonly string[]).includes(tr.prop)) continue;
    const prop = tr.prop as BoneProp;
    const label = trackKey(tr.bone, prop);
    if (seen.has(label)) continue;
    const keys = cleanKeys(tr.keys, duration, label, { positive: prop === 'sx' || prop === 'sy' });
    if (!keys.length) continue;
    seen.add(label);
    tracks.push({ bone: tr.bone, prop, keys });
  }
  const id = typeof a.id === 'string' && a.id.startsWith('user-') && a.id.length <= 64 && !/[\u0000-\u001f]/.test(a.id) ? a.id : newMotionId();
  const out: RigAnimation = {
    version: 1,
    id,
    name: cutName(typeof a.name === 'string' ? a.name : '', '自分の動き'),
    family: 'humanoid',
    views,
    duration,
    loop,
    tracks,
    builtin: false,
  };
  const slotTracks = cleanSlotTracks(a.slotTracks, duration);
  if (slotTracks.length) out.slotTracks = slotTracks;
  if (a.ground === 'lock') out.ground = 'lock';
  if (typeof a.baseId === 'string' && a.baseId && a.baseId.length <= 64) out.baseId = a.baseId;
  const problems = validateAnimation(out);
  if (problems.length) throw bad(`動きを読めません: ${problems.slice(0, 3).join(' / ')}`);
  return out;
};

// ---- 間引き -----------------------------------------------------------------------------------

/** simplifyMotion の許し（プロパティごと）。 */
export const SIMPLIFY_TOL: Readonly<Record<BoneProp, number>> = { rot: 0.5, tx: 0.005, ty: 0.005, sx: 0.005, sy: 0.005 };

function simplifyKeys(keys: readonly Key[], dur: number, tol: number): Key[] {
  const n = keys.length;
  if (n < 3) return keys.map((k) => ({ ...k }));
  // 比べる点: 1/96 秒ごと・元のキーの時刻
  const pts: number[] = [];
  for (let i = 0; i / 96 <= dur + 1e-9; i++) pts.push(Math.min(i / 96, dur));
  for (const k of keys) pts.push(k.t);
  pts.sort((a, b) => a - b);
  const want = pts.map((t) => sampleKeys(keys, t));
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = keep[n - 1] = true;
  keys.forEach((k, i) => { if (k.ease === 'step') { keep[i] = true; if (i > 0) keep[i - 1] = true; if (i < n - 1) keep[i + 1] = true; } });
  for (let guard = 0; guard < n; guard++) {
    const sub = keys.filter((_, i) => keep[i]);
    let worst = -1, wt = 0, werr = tol;
    for (let j = 0; j < pts.length; j++) {
      const e = Math.abs(sampleKeys(sub, pts[j]) - want[j]);
      if (e > werr) { werr = e; worst = j; wt = pts[j]; }
    }
    if (worst < 0) break;
    // 山・谷のすぐそばの、まだ残していない元のキーを足す（その区間の中で一番近い物）
    let a = -1, b = n;
    for (let i = 0; i < n; i++) if (keep[i]) { if (keys[i].t <= wt) a = i; else { b = i; break; } }
    let best = -1, bd = Infinity;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(keys[i].t - wt); if (d < bd) { bd = d; best = i; } }
    if (best < 0) break;
    keep[best] = true;
  }
  return keys.filter((_, i) => keep[i]).map((k) => ({ ...k }));
}

/**
 * 詰まったキーを間引く（プリセットを写して直すとき用）。骨のトラックごとに、元と 1/96 秒ごと（と元のキーの時刻）で
 * 許し以下の差に収まるまで、元のキーを足していく。両端と step のキー（とその前後）は残す。ease は残したキーの物。
 * スロットのトラック・id・名前・長さなどは変えない。引数は書き換えない。
 */
export function simplifyMotion(anim: RigAnimation, tol: Partial<Record<BoneProp, number>> = {}): RigAnimation {
  return {
    ...anim,
    tracks: anim.tracks.map((tr) => ({ ...tr, keys: simplifyKeys(tr.keys, anim.duration, tol[tr.prop] ?? SIMPLIFY_TOL[tr.prop]) })),
  };
}
