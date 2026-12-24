// 自分の動きのキー編集（純粋な関数）。型と意味の正本は pose-types.ts。DOM を触らない・引数を書き換えない。
// どの操作の結果も validateAnimation が空になるように作る（loop の両端は同じ値・時刻は昇順・長さの中）。
import { sampleKeys, SCALE_LOW, validateAnimation } from './anim.ts';
import { cleanCurve, sameCurve } from './curve.ts';
import { boneDef, isFaceControl, isSlotKey } from './family.ts';
import { AMMOTION_FORMAT, KEY_SNAP, MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import type {
  DeleteKeysFn, DuplicateMotionFn, KeyTimesFn, MotionFromUnknownFn, MotionToJsonFn, MoveKeysFn, NewMotionFn, SetDurationFn,
  SetKeysAtFn, SnapMotionTimeFn, CloseLoopFn,
} from './pose-types.ts';
import { MOUTH_SHAPES, REST_BONE, RIG_FAMILIES, RIG_NAME_MAX, RIG_VIEWS, RigError } from './types.ts';
import type { BoneProp, BoneTrack, Ease, EaseCurve, FramePose, Key, MouthShape, RigAnimation, RigFamily, RigView, SlotTrack, SwapKey, VariantTag } from './types.ts';

const EPS = 1e-6;
const SNAP_N = Math.round(1 / KEY_SNAP);
/** 1 トラックのキーの数の上限（.ammotion・.amchar の読み込み）。 */
export const MOTION_MAX_KEYS = 2000;
const MAX_TRACKS = 200;
const MAX_SLOT_TRACKS = 200;
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const PROPS: readonly BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];

const bad = (msg: string): RigError => new RigError('bad_file', msg);
// 読めないファイルの断りの文（画面にそのまま出る）。何が起きたか・次に何をすればよいか。中のどの項目が違うかは、選んだ人には直せないので言わない
const NOT_MOTION = '動きのファイルではないか、壊れています。アセットメーカーで書き出した .ammotion を選んでください';
const TOO_MANY_KEYS = `1 つの行のキーが ${MOTION_MAX_KEYS} 個を超えています。キーを減らして、書き出し直してください`;
const TOO_MANY_ROWS = '動きの行が多すぎます。行を減らして、書き出し直してください';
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

/** 格子（KEY_SNAP）で一番近い時刻を 0〜dur に収めた物。 */
function gridTime(t: number, dur: number): number {
  const s = Math.round((Number.isFinite(t) ? t : 0) * SNAP_N) / SNAP_N;
  return Math.min(dur, Math.max(0, s));
}

/** 時刻の吸着: 格子・全部のキーの時刻・0・長さのうち、t に一番近い物（0〜長さに収める）。anim が null なら格子だけ。 */
export const snapMotionTime: SnapMotionTimeFn = (anim, t) => {
  const dur = anim ? anim.duration : Number.POSITIVE_INFINITY;
  const x = Math.min(dur, Math.max(0, Number.isFinite(t) ? t : 0));
  let best = gridTime(x, dur);
  if (!anim) return best;
  let bd = Math.abs(best - x);
  const consider = (c: number): void => {
    if (!Number.isFinite(c) || c < 0 || c > dur) return;
    const d = Math.abs(c - x);
    if (d < bd - 1e-12) { bd = d; best = c; }
  };
  consider(0);
  consider(dur);
  for (const tr of anim.tracks) for (const k of tr.keys) consider(k.t);
  for (const st of anim.slotTracks ?? []) {
    for (const k of st.alpha ?? []) consider(k.t);
    for (const g of st.tags ?? []) consider(g.t);
    for (const g of st.z ?? []) consider(g.t);
  }
  return best;
};

const isStart = (t: number): boolean => Math.abs(t) <= EPS;
const isEnd = (t: number, dur: number): boolean => Math.abs(t - dur) <= EPS;

/** 時刻 t のキーを書く（同じ時刻は値だけ上書き・新しいキーの ease と curve は直前のキーの物）。 */
function upsert(keys: readonly Key[], t: number, v: number): Key[] {
  const i = keys.findIndex((k) => Math.abs(k.t - t) <= EPS);
  if (i >= 0) return keys.map((k, j) => (j === i ? { ...k, t, v } : { ...k }));
  let prev: Key | null = null;
  for (const k of keys) if (k.t < t && (!prev || k.t > prev.t)) prev = k;
  const nk: Key = { t, v, ...(prev?.ease !== undefined ? { ease: prev.ease } : {}), ...(prev?.curve ? { curve: prev.curve } : {}) };
  return [...keys.map((k) => ({ ...k })), nk].sort((a, b) => a.t - b.t);
}

/**
 * 繰り返しの継ぎ目（0 と長さ）に v を打つ。打つと 1 行の上限（MOTION_MAX_KEYS）を超える時は、キーを足さずに、最初と最後のキーの値を v にそろえる
 * （超えた動きは、保存しても開けない。key-rows.ts の writeSeam と同じ決まり）。
 */
function writeEnds(keys: readonly Key[], dur: number, v: number): Key[] {
  const next = upsert(upsert(keys, 0, v), dur, v);
  return next.length <= MOTION_MAX_KEYS ? next : keys.map((k, i) => (i === 0 || i === keys.length - 1 ? { ...k, v } : k));
}

/** loop のトラックで最初と最後の値が違うなら、両端（0 と長さ）に endV を打って閉じる。 */
function closeKeysLoop(keys: Key[], dur: number, endV: number): Key[] {
  if (keys.length < 2) return keys;
  if (Math.abs(keys[0].v - keys[keys.length - 1].v) <= EPS) return keys;
  return writeEnds(keys, dur, endV);
}

/** 繰り返しの継ぎ目を閉じる: loop なら、骨のトラックとスロットの alpha のトラックの長さの値を 0 の値にそろえる。 */
export const closeLoop: CloseLoopFn = (anim) => {
  if (!anim.loop) return anim;
  const dur = anim.duration;
  const close = (keys: readonly Key[]): Key[] => {
    if (keys.length < 2 || Math.abs(keys[0].v - keys[keys.length - 1].v) <= EPS) return keys as Key[];
    return writeEnds(keys, dur, sampleKeys(keys, 0));
  };
  let changed = false;
  const tracks = anim.tracks.map((tr) => {
    const keys = close(tr.keys);
    if (keys === tr.keys) return tr;
    changed = true;
    return { ...tr, keys };
  });
  let slotTracks = anim.slotTracks;
  if (slotTracks) {
    slotTracks = slotTracks.map((st) => {
      if (!st.alpha) return st;
      const alpha = close(st.alpha);
      if (alpha === st.alpha) return st;
      changed = true;
      return { ...st, alpha };
    });
  }
  if (!changed) return anim;
  return { ...anim, tracks, ...(slotTracks ? { slotTracks } : {}) };
};

const trackKey = (bone: string, prop: BoneProp): string => `${bone}.${prop}`;

function writeKey(tracks: BoneTrack[], bone: string, prop: BoneProp, t: number, v: number, dur: number, loop: boolean): BoneTrack[] {
  const idx = tracks.findIndex((tr) => tr.bone === bone && tr.prop === prop);
  const old = idx >= 0 ? tracks[idx].keys : [];
  let keys: Key[];
  if (loop && (isStart(t) || isEnd(t, dur))) keys = writeEnds(old, dur, v);
  else {
    keys = upsert(old, t, v);
    if (keys.length > MOTION_MAX_KEYS) return tracks; // いっぱいの行には足さない
    if (loop) keys = closeKeysLoop(keys, dur, old.length ? old[0].v : v);
  }
  if (idx >= 0) return tracks.map((tr, i) => (i === idx ? { ...tr, keys } : tr));
  return [...tracks, { bone, prop, keys }];
}

const PROP_DEFAULT: Readonly<Record<BoneProp, number>> = { rot: REST_BONE.rot, tx: REST_BONE.tx, ty: REST_BONE.ty, sx: REST_BONE.sx, sy: REST_BONE.sy };

export const setKeysAt: SetKeysAtFn = (anim, time, pose, bones, opts) => {
  const dur = anim.duration;
  const t = snapMotionTime(anim, time);
  const extra = opts?.props;
  let tracks = anim.tracks;
  const seen = new Set<string>();
  for (const bone of bones) {
    if (seen.has(bone) || !boneDef(bone)) continue;
    seen.add(bone);
    const bp = pose.bones[bone];
    const props: BoneProp[] = bone === 'root' ? ['rot', 'tx', 'ty'] : isFaceControl(bone) ? [] : ['rot'];
    const diffOnly = new Set<BoneProp>();
    if (extra) for (const p of extra) if (PROPS.includes(p) && !props.includes(p)) { props.push(p); diffOnly.add(p); }
    for (const prop of props) {
      const raw = bp ? bp[prop] : PROP_DEFAULT[prop];
      const v = isNum(raw) ? raw : PROP_DEFAULT[prop];
      if (diffOnly.has(prop)) {
        const tr = tracks.find((x) => x.bone === bone && x.prop === prop);
        const scale = prop === 'sx' || prop === 'sy';
        const cur = tr && tr.keys.length ? sampleKeys(tr.keys, t, scale ? SCALE_LOW : undefined) : PROP_DEFAULT[prop]; // 画面の姿勢と同じ読み方で比べる（倍率の行き過ぎは止めた値）
        if (Math.abs(v - cur) <= 1e-9) continue;
        if (scale && !(v > 0)) continue;
      }
      tracks = writeKey(tracks, bone, prop, t, v, dur, anim.loop);
    }
  }
  return { ...anim, tracks };
};

/**
 * ポーズを付ける操作で 0 秒より後に初めて打った行（骨の項目・透明度）に、直す前の値のキーを 0 秒にも足す。足す物が無ければ after をそのまま返す。
 * 最初のキーより前はその値で埋まるので、足さないと 0 秒の姿まで変わる。差し替えと描く順は、最初のキーの前が「いつもの物」なので足さない。
 * 骨の動きを付ける入口（ステージ・数値の欄・表情・ポーズ集・ポーズの貼り付け）だけが通す。キーの貼り付け・重ねる・録り・読み込みは通さない。
 */
export function keepStart(before: RigAnimation, after: RigAnimation): RigAnimation {
  if (after === before) return after;
  const rows = new Set(before.tracks.filter((x) => x.keys.length).map((x) => trackKey(x.bone, x.prop)));
  const seen = new Set((before.slotTracks ?? []).filter((x) => x.alpha?.length).map((x) => x.slot));
  let changed = false;
  const from0 = (keys: Key[], v: number): Key[] => {
    if (!keys.length || keys[0].t <= EPS) return keys;
    changed = true;
    return after.loop ? writeEnds(keys, after.duration, v) : upsert(keys, 0, v);
  };
  const tracks = after.tracks.map((x) => { const keys = rows.has(trackKey(x.bone, x.prop)) ? x.keys : from0(x.keys, PROP_DEFAULT[x.prop]); return keys === x.keys ? x : { ...x, keys }; });
  const slotTracks = after.slotTracks?.map((x) => { const alpha = !x.alpha || seen.has(x.slot) ? x.alpha : from0(x.alpha, 1); return alpha === x.alpha ? x : { ...x, alpha }; });
  return changed ? { ...after, tracks, ...(slotTracks ? { slotTracks } : {}) } : after;
}

/** ポーズ集の姿勢を時刻 time に当てる。姿勢に無い物は基準へ戻す（沈み込み hip.ty などの位置・大きさも）。打つ骨が無ければ null。 */
export function applyPoseAt(anim: RigAnimation, time: number, pose: FramePose): RigAnimation | null {
  const bones = [...new Set([...Object.keys(pose.bones), ...anim.tracks.map((x) => x.bone)])].filter((b) => boneDef(b) !== null);
  return bones.length ? setKeysAt(anim, time, pose, bones, { props: PROPS }) : null;
}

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

/** 両端の無い間のキー rest から、継ぎ目（最後 → 最初を、継ぎ目をまたいで時刻の比で結ぶ）の値。 */
function seamValue(rest: readonly Key[], dur: number): number {
  const f = rest[0], l = rest[rest.length - 1];
  const span = (dur - l.t) + f.t;
  if (!(span > EPS)) return f.v;
  return l.v + (f.v - l.v) * ((dur - l.t) / span);
}

export const deleteKeys: DeleteKeysFn = (anim, keys) => {
  const by = refsOf(keys);
  const dur = anim.duration;
  const tracks: BoneTrack[] = [];
  for (const tr of anim.tracks) {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts) { tracks.push(tr); continue; }
    const isEndKey = (k: Key): boolean => isStart(k.t) || isEnd(k.t, dur);
    const endsHit = anim.loop && tr.keys.some((k) => hits(ts, k.t) && isEndKey(k));
    let rest = tr.keys.filter((k) => !hits(ts, k.t) && !(endsHit && isEndKey(k)));
    if (endsHit) {
      if (!rest.length) continue;
      rest = writeEnds(rest, dur, seamValue(rest, dur));
    } else if (anim.loop) rest = closeKeysLoop(rest, dur, tr.keys[0].v);
    if (rest.length) tracks.push({ ...tr, keys: rest });
  }
  return { ...anim, tracks };
};

/**
 * 長さの手前の最後の格子（繰り返す動きのキーを動かせる右端。key-ops.ts の reach と同じ決まり）。
 * 長さが格子より EPS 以内だけ長い時（小数 6 桁に丸めた長さ）、その格子は長さと同じ時刻と見なされるので数えない（そこへ動かすと、継ぎ目のキーに飲まれて消える）。
 */
export const lastGridOf = (dur: number): number => Math.max(KEY_SNAP, (Math.ceil((dur - EPS) * SNAP_N - 1e-9) - 1) / SNAP_N);

/**
 * moveKeys で本当に動く量。繰り返す動きの 0 と長さのキーは動かないので数えず、残りのまとまりが 1/24 秒〜最後の格子に収まる所で止める
 * （1 つずつ端で止めると、並んだキーが同じ時刻に重なって片方が消える）。動く物が無ければ 0。
 */
export function clampMoveDt(anim: RigAnimation, keys: readonly Ref[], dt: number): number {
  if (!anim.loop || !Number.isFinite(dt)) return dt;
  const by = refsOf(keys);
  let lo = Infinity, hi = -Infinity;
  for (const tr of anim.tracks) {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (ts) for (const k of tr.keys) if (hits(ts, k.t) && !isStart(k.t) && !isEnd(k.t, anim.duration)) { lo = Math.min(lo, k.t); hi = Math.max(hi, k.t); }
  }
  if (lo > hi) return 0;
  return Math.max(Math.min(0, KEY_SNAP - lo), Math.min(Math.max(0, lastGridOf(anim.duration) - hi), dt));
}

export const moveKeys: MoveKeysFn = (anim, keys, dt0) => {
  const by = refsOf(keys);
  const dur = anim.duration;
  const lastGrid = lastGridOf(dur);
  const dt = clampMoveDt(anim, keys, dt0);
  const dest = (t: number): number => {
    let n = snapMotionTime(anim, t + dt);
    if (anim.loop) {
      // loop の 0 と長さは両端の物。中のキーはそこへは動かさない
      if (n <= EPS) n = 1 / SNAP_N;
      if (n >= dur - EPS) n = lastGrid;
    }
    return n;
  };
  let changed = false;
  const tracks = anim.tracks.map((tr) => {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts || !Number.isFinite(dt)) return tr;
    const mover = (k: Key): boolean => hits(ts, k.t) && !(anim.loop && (isStart(k.t) || isEnd(k.t, dur)));
    const movers = tr.keys.filter(mover);
    if (movers.every((k) => dest(k.t) === k.t)) return tr;
    changed = true;
    const moved = new Map<number, Key>();
    for (const k of movers) { const n = dest(k.t); moved.set(n, { ...k, t: n }); }
    const rest = tr.keys.filter((k) => !mover(k) && ![...moved.keys()].some((n) => Math.abs(n - k.t) <= EPS)).map((k) => ({ ...k }));
    let out = [...rest, ...moved.values()].sort((a, b) => a.t - b.t);
    if (anim.loop) out = closeKeysLoop(out, dur, tr.keys[0].v);
    return { ...tr, keys: out };
  });
  return changed ? { ...anim, tracks } : anim; // 何も動かなければ元のまま（空の 1 手を積まない）
};

/**
 * キーの変わり方を変える。curve を渡せば自由な曲線（ease には、曲線を知らない古い読み手のための近い変わり方 = curve.ts の nearEase を渡す）・
 * 渡さなければ、付いていた曲線を消してただの ease に戻す。何も変わらなければ同じ物を返す。
 */
export function setEase(anim: RigAnimation, keys: readonly Ref[], ease: Ease, curve?: EaseCurve | null): RigAnimation {
  const by = refsOf(keys);
  const bent = curve ? cleanCurve(curve) : null;
  const same = (k: Key): boolean => (k.ease ?? 'inOut') === ease && sameCurve(k.curve, bent);
  const put = (k: Key): Key => { const { curve: _old, ...rest } = k; return bent ? { ...rest, ease, curve: bent } : { ...rest, ease }; };
  let changed = false;
  const tracks = anim.tracks.map((tr) => {
    const ts = by.get(trackKey(tr.bone, tr.prop));
    if (!ts || !tr.keys.some((k) => hits(ts, k.t) && !same(k))) return tr;
    changed = true;
    return { ...tr, keys: tr.keys.map((k) => (hits(ts, k.t) ? put(k) : k)) };
  });
  return changed ? { ...anim, tracks } : anim;
}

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
  family: o.family ?? 'humanoid',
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

/** keys の d より後ろを消して、端（d）に今の値のキーを打つ（曲線の行き過ぎで使えない値になる所は fix で直す）。loop は最初のキーと同じ値で閉じる。 */
function trimKeys(keys: readonly Key[], d: number, loop: boolean, fix: (v: number) => number = (v) => v): Key[] {
  const kept = keys.filter((k) => k.t <= d + EPS).map((k) => ({ ...k, t: Math.min(k.t, d) }));
  if (kept.length === keys.length) return kept;
  return upsert(kept, d, fix(loop ? keys[0].v : sampleKeys(keys, d)));
}
/** 倍率は 0 より大きく・透明度は 0〜1。 */
const fixScale = (v: number): number => (v > 0 ? v : 0.01);
const fixAlpha = (v: number): number => clamp(v, 0, 1);

export const setDuration: SetDurationFn = (anim, duration, mode) => {
  const d = clampDuration(duration);
  const old = anim.duration;
  const out: RigAnimation = { ...anim, duration: d };
  if (!(old > 0) || Math.abs(d - old) <= EPS) { out.duration = d; return out; }
  if (mode === 'scale') {
    const r = d / old;
    if (anim.events) out.events = anim.events.map((e) => ({ ...e, t: Math.min(d, e.t * r) }));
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
  if (anim.events) out.events = anim.events.filter((e) => e.t <= d + EPS).map((e) => ({ ...e, t: Math.min(d, e.t) }));
  out.tracks = anim.tracks.map((tr) => ({ ...tr, keys: trimKeys(tr.keys, d, anim.loop, tr.prop === 'sx' || tr.prop === 'sy' ? fixScale : undefined) })).filter((tr) => tr.keys.length > 0);
  if (anim.slotTracks) {
    out.slotTracks = anim.slotTracks.map((st): SlotTrack => ({
      slot: st.slot,
      ...(st.alpha ? { alpha: trimKeys(st.alpha, d, anim.loop, fixAlpha) } : {}),
      ...(st.tags ? { tags: st.tags.filter((g) => g.t <= d + EPS).map((g) => ({ ...g, t: Math.min(d, g.t) })) } : {}),
      ...(st.z ? { z: st.z.filter((g) => g.t <= d + EPS).map((g) => ({ ...g, t: Math.min(d, g.t) })) } : {}),
    }));
  }
  return out;
};

export const motionToJson: MotionToJsonFn = (anim) => {
  const doc = { format: AMMOTION_FORMAT, version: 1, animation: anim };
  const pretty = JSON.stringify(doc, null, 2);
  // 字下げ付きが読み込みの上限を超える時は字下げ無しで書く（書いた物は読み直せる）
  return new TextEncoder().encode(pretty).length > AMMOTION_MAX_BYTES ? JSON.stringify(doc) : pretty;
};

// ---- 読み込み（検査して直す）-------------------------------------------------------------------

function cleanKeys(raw: unknown, dur: number, o: { positive?: boolean; range?: [number, number] } = {}): Key[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw bad(NOT_MOTION);
  if (raw.length > MOTION_MAX_KEYS) throw bad(TOO_MANY_KEYS);
  const list: Key[] = [];
  for (const k of raw) {
    if (!isObj(k) || !isNum(k.t) || !isNum(k.v)) continue;
    if (k.t < -EPS || k.t > dur + 1e-9) continue;
    if (o.positive && !(k.v > 0)) continue;
    const key: Key = { t: clamp(k.t, 0, dur), v: o.range ? clamp(k.v, o.range[0], o.range[1]) : k.v };
    if (typeof k.ease === 'string' && (EASES as readonly string[]).includes(k.ease)) key.ease = k.ease as Ease;
    const curve = cleanCurve(k.curve);
    if (curve) key.curve = curve;
    list.push(key);
  }
  list.sort((a, b) => a.t - b.t);
  const out: Key[] = [];
  for (const k of list) {
    if (out.length && k.t === out[out.length - 1].t) out[out.length - 1] = k; else out.push(k);
  }
  return out;
}

/** 差し替えのキーの指し方を正す。印が読めない物は、口の形か絵の名前があれば「印なし」で残し、どれも無ければ null（そのキーは落とす）。 */
function cleanWant(g: Obj, slot: string): Omit<SwapKey, 't'> | null {
  const known = g.tag === null || g.tag === 'closed' || g.tag === 'open';
  const shape = slot === 'mouth' && (MOUTH_SHAPES as readonly unknown[]).includes(g.shape) ? g.shape as MouthShape : undefined;
  const pick = g.pick === null || (typeof g.pick === 'string' && g.pick !== '' && g.pick.length <= RIG_NAME_MAX) ? g.pick : undefined;
  if (!known && shape === undefined && pick === undefined) return null;
  return {
    tag: known ? g.tag as VariantTag | null : null, ...(shape !== undefined ? { shape } : {}),
    ...(isNum(g.level) ? { level: clamp(g.level, 0, 1) } : {}), ...(pick !== undefined ? { pick } : {}),
  };
}

function cleanSlotTracks(raw: unknown, dur: number): SlotTrack[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw bad(NOT_MOTION);
  if (raw.length > MAX_SLOT_TRACKS) throw bad(TOO_MANY_ROWS);
  const out: SlotTrack[] = [];
  for (const s of raw) {
    if (!isObj(s) || typeof s.slot !== 'string' || !isSlotKey(s.slot)) continue;
    const st: SlotTrack = { slot: s.slot };
    const alpha = cleanKeys(s.alpha, dur, { range: [0, 1] });
    if (alpha.length) st.alpha = alpha;
    if (Array.isArray(s.tags)) {
      if (s.tags.length > MOTION_MAX_KEYS) throw bad(TOO_MANY_KEYS);
      const tags: SwapKey[] = [];
      for (const g of s.tags) {
        if (!isObj(g) || !isNum(g.t) || g.t < -EPS || g.t > dur + 1e-9) continue;
        const want = cleanWant(g, s.slot);
        if (want) tags.push({ t: clamp(g.t, 0, dur), ...want });
      }
      tags.sort((a, b) => a.t - b.t);
      if (tags.length) st.tags = tags;
    }
    if (Array.isArray(s.z)) {
      if (s.z.length > MOTION_MAX_KEYS) throw bad(TOO_MANY_KEYS);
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

/** .ammotion 1 つの読み込みの上限（バイト）。大きな動きで localStorage が溢れるのを防ぐ。 */
export const AMMOTION_MAX_BYTES = 1024 * 1024;

/** .ammotion の文字列（またはバイト数 size）を読む: AMMOTION_MAX_BYTES を超えたら RigError('bad_file')。 */
export function motionFromJson(text: string, size: number = text.length): RigAnimation {
  if (size > AMMOTION_MAX_BYTES) throw bad('動きのファイルが大きすぎます');
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw bad(NOT_MOTION); }
  return motionFromUnknown(v);
}

export const motionFromUnknown: MotionFromUnknownFn = (v) => {
  if (!isObj(v)) throw bad(NOT_MOTION);
  let a: Obj = v;
  if (v.format !== undefined || v.animation !== undefined) {
    if (v.format !== undefined && v.format !== AMMOTION_FORMAT) throw bad('.ammotion の形式ではありません');
    if (v.version !== undefined && v.version !== 1) throw bad('知らない版の動きです');
    if (!isObj(v.animation)) throw bad(NOT_MOTION);
    a = v.animation;
  }
  if (a.version !== undefined && a.version !== 1) throw bad('知らない版の動きです');
  if (a.family !== undefined && !(RIG_FAMILIES as readonly unknown[]).includes(a.family)) throw bad('人の形でも四足でもない骨格の動きです。人の形か四足の動きを選んでください');
  if (!isNum(a.duration)) throw bad(NOT_MOTION);
  const duration = clampDuration(a.duration);
  const views: RigView[] = [];
  if (Array.isArray(a.views)) for (const x of a.views) if ((RIG_VIEWS as readonly unknown[]).includes(x) && !views.includes(x as RigView)) views.push(x as RigView);
  if (!views.length) throw bad('使える向きがありません');
  if (!Array.isArray(a.tracks)) throw bad(NOT_MOTION);
  if (a.tracks.length > MAX_TRACKS) throw bad(TOO_MANY_ROWS);

  const loop = a.loop === true;
  const tracks: BoneTrack[] = [];
  const seen = new Set<string>();
  for (const tr of a.tracks) {
    if (!isObj(tr) || typeof tr.bone !== 'string' || !boneDef(tr.bone)) continue;
    if (typeof tr.prop !== 'string' || !(PROPS as readonly string[]).includes(tr.prop)) continue;
    const prop = tr.prop as BoneProp;
    const label = trackKey(tr.bone, prop);
    if (seen.has(label)) continue;
    const keys = cleanKeys(tr.keys, duration, { positive: prop === 'sx' || prop === 'sy' });
    if (!keys.length) continue;
    seen.add(label);
    tracks.push({ bone: tr.bone, prop, keys });
  }
  const id = typeof a.id === 'string' && a.id.startsWith('user-') && a.id.length <= 64 && !/[\u0000-\u001f]/.test(a.id) ? a.id : newMotionId();
  const out: RigAnimation = {
    version: 1,
    id,
    name: cutName(typeof a.name === 'string' ? a.name : '', '自分の動き'),
    family: (a.family as RigFamily | undefined) ?? 'humanoid',
    views,
    duration,
    loop,
    tracks,
    builtin: false,
  };
  const slotTracks = cleanSlotTracks(a.slotTracks, duration);
  if (slotTracks.length) out.slotTracks = slotTracks;
  if (a.ground === 'lock') out.ground = 'lock';
  if (Array.isArray(a.events)) {
    // 合図（ゲーム向けの書き出しに付く印）。読めない物だけ落とす
    const events = a.events.filter((e): e is { t: number; name: string } => isObj(e) && isNum(e.t) && e.t >= 0 && e.t <= duration && typeof e.name === 'string' && e.name.trim() !== '')
      .slice(0, 200).map((e) => ({ t: e.t, name: cutName(e.name, '') })).sort((x, y) => x.t - y.t);
    if (events.length || !a.events.length) out.events = events; // 空の列は「合図は無い」と決めた印なので、空のまま残す
  }
  if (typeof a.baseId === 'string' && a.baseId && a.baseId.length <= 64) out.baseId = a.baseId;
  // 継ぎ目の開いた loop は閉じてから検査する（断らない）
  const closed = closeLoop(out);
  if (validateAnimation(closed).length) throw bad(NOT_MOTION);
  return closed;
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
