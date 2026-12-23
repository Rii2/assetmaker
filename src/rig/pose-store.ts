// 自分のポーズ集の置き場（ブラウザの localStorage `assetmaker.rig.poses`）。契約は docs/assetmaker/pro-contract.md §3・型は pose-types.ts の SavedPose。
// getItem と setItem だけに依存する（Node で試験できる）。壊れた記録は 1 件ずつ捨てて、残りを生かす。
// 触るたびに読み直すので、ほかの窓で足した分を消さない。DOM は触らない。
import { cleanName } from './character.ts';
import { boneDef, isSlotKey } from './family.ts';
import { POSE_MAX } from './pose-types.ts';
import type { SavedPose } from './pose-types.ts';
import { Z_LIMIT } from './slot-keys.ts';
import { MOUTH_SHAPES, RIG_FAMILIES, RIG_NAME_MAX, RIG_VIEWS } from './types.ts';
import type { BonePose, FramePose, SlotPose } from './types.ts';

export const POSES_KEY = 'assetmaker.rig.poses';
/** 名前が空の時の名前。 */
const UNNAMED = 'ポーズ';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const oneOf = <T>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function cleanBone(b: Obj): BonePose {
  const num = (v: unknown): number => (isNum(v) ? v : 0), scale = (v: unknown): number => (isNum(v) && v > 0 ? v : 1);
  return { rot: num(b.rot), tx: num(b.tx), ty: num(b.ty), sx: scale(b.sx), sy: scale(b.sy) };
}
function cleanSlot(id: string, s: Obj): SlotPose {
  return {
    ...(s.tag === null || s.tag === 'closed' || s.tag === 'open' ? { tag: s.tag } : {}),
    ...(id === 'mouth' && oneOf(MOUTH_SHAPES, s.shape) ? { shape: s.shape } : {}),
    ...(isNum(s.level) ? { level: within(s.level, 0, 1) } : {}),
    ...(s.pick === null || (typeof s.pick === 'string' && s.pick !== '' && s.pick.length <= RIG_NAME_MAX) ? { pick: s.pick } : {}),
    ...(isNum(s.alpha) ? { alpha: within(s.alpha, 0, 1) } : {}),
    ...(isNum(s.z) ? { z: within(s.z, -Z_LIMIT, Z_LIMIT) } : {}),
  };
}
/** 姿勢の、使える所だけの写し（知らない骨とスロット・数でない値は落とす）。接地の印と揺れの途中の値は、その動きの物なので覚えない。 */
function cleanPose(v: unknown): FramePose | null {
  if (!isObj(v) || !isObj(v.bones)) return null;
  const out: FramePose = { bones: {}, slots: {} };
  for (const [id, b] of Object.entries(v.bones)) if (boneDef(id) && isObj(b)) out.bones[id] = cleanBone(b);
  for (const [id, s] of Object.entries(isObj(v.slots) ? v.slots : {})) {
    const slot = isSlotKey(id) && isObj(s) ? cleanSlot(id, s) : {};
    if (Object.keys(slot).length) out.slots[id] = slot;
  }
  return out;
}
function cleanSaved(v: unknown): SavedPose | null {
  if (!isObj(v) || typeof v.id !== 'string' || v.id === '' || typeof v.name !== 'string' || !oneOf(RIG_FAMILIES, v.family) || !oneOf(RIG_VIEWS, v.view)) return null;
  const pose = cleanPose(v.pose);
  return pose && { id: v.id, name: cleanName(v.name) || UNNAMED, family: v.family, view: v.view, pose };
}
/** 保存してある文字列 → ポーズ（足した順）。読めない物・同じ id の 2 つ目・上限を超えた分は飛ばす。 */
function parse(raw: string | null): readonly SavedPose[] {
  let list: unknown;
  try { list = raw ? JSON.parse(raw) : []; } catch { return []; }
  const out = new Map<string, SavedPose>();
  for (const v of Array.isArray(list) ? list : []) {
    const p = cleanSaved(v);
    if (p && !out.has(p.id) && out.size < POSE_MAX) out.set(p.id, p);
  }
  return [...out.values()];
}

function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } // 使えない設定では、触っただけで投げる
}

export interface PoseStore {
  /** 足した順。変わっていなければ、前と同じ列を返す。 */
  list(): readonly SavedPose[];
  /** 覚える。もう POSE_MAX 件ある・ブラウザに書けない（いっぱい）・姿勢として読めない時は null（何も変わらない）。名前が空なら「ポーズ」。 */
  add(p: Omit<SavedPose, 'id'>): SavedPose | null;
  /** 名前を変える（40 字まで）。空の名前・無い id なら何もしない。 */
  rename(id: string, name: string): void;
  remove(id: string): void;
  /** 中身が変わった後に呼ばれる。返り値で止める。 */
  subscribe(cb: () => void): () => void;
}

/** 自分のポーズ集。storage を渡さなければブラウザの localStorage（使えない所では、開いている間だけ覚える）。 */
export function createPoseStore(storage?: Pick<Storage, 'getItem' | 'setItem'>): PoseStore {
  const box = storage ?? browserStorage(), subs = new Set<() => void>();
  let raw: string | null = null, items: readonly SavedPose[] = [];
  /** 名前を変えた・消した後の、まだブラウザに書けていない中身。書けるまでは、保存してある物より優先する。 */
  let held = false;
  const read = (): readonly SavedPose[] => {
    let now = raw;
    if (box && !held) { try { now = box.getItem(POSES_KEY); } catch { /* 読めない時は、前に読んだ物のまま */ } }
    if (now !== raw) { raw = now; items = parse(now); }
    return items;
  };
  /** 書けたら true。must = 書けない時は、何も変えない。 */
  const write = (next: readonly SavedPose[], must: boolean): boolean => {
    const text = JSON.stringify(next);
    let ok = true;
    if (box) { try { box.setItem(POSES_KEY, text); } catch { ok = false; } }
    if (!ok && must) return false;
    raw = text; items = next; held = !ok;
    for (const cb of [...subs]) cb();
    return ok;
  };
  const newId = (): string => {
    const id = `pose-${Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0')}`;
    return items.some((p) => p.id === id) ? newId() : id;
  };
  return {
    list: read,
    add(p) {
      const now = read(), saved = now.length < POSE_MAX ? cleanSaved({ ...p, id: newId() }) : null;
      return saved && write([...now, saved], true) ? saved : null;
    },
    rename(id, name) {
      const now = read(), to = cleanName(name);
      if (to && now.some((p) => p.id === id && p.name !== to)) write(now.map((p) => (p.id === id ? { ...p, name: to } : p)), false);
    },
    remove(id) {
      const now = read();
      if (now.some((p) => p.id === id)) write(now.filter((p) => p.id !== id), false);
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
  };
}
