// DragonBones 5.5 の JSON（*_ske.json + *_tex.json + ページの PNG）。形式は docs/assetmaker/game-contract.md §3。
// 自動の動き（呼吸・まばたき・揺れ）と接地は相手の形式に無いので、30 コマ／秒で焼いてから、直線でつないで変わらないキーを間引く。
import { applySkin } from '../character.ts';
import { rigidFace } from '../face/warp.ts';
import { activeAttachment, boneOrder, unitOf, wornAlts } from '../family.ts';
import { bakeFrames } from '../auto.ts';
import { REST_BONE } from '../types.ts';
import type { Attachment, BonePose, FramePose, RigAnimation, RigCharacter, RigExportJob, RigTemplate, Vec2 } from '../types.ts';
import { EDGE, TAGS, uniqueName, wearLook } from './look.ts';
import type { Atlas, Look, LookSlot } from './look.ts';
import { motionLabels, safeName } from './names.ts';
import { motionEvents, reach, restRotation } from './web.ts';

export const DB_FPS = 30;
const rnd = (v: number, d = 2): number => { const k = 10 ** d; const r = Math.round(v * k) / k; return r === 0 ? 0 : r; };

/** 直線でつないで tol より外れない最小に近いキーの番号（最初と最後を含む）。maxStep = となりのキーどうしの差の上限。 */
export function thinKeys(rows: readonly (readonly number[])[], tol: number, maxStep = Infinity): number[] {
  const n = rows.length;
  if (n <= 1) return n ? [0] : [];
  const keep = new Set<number>([0, n - 1]);
  const split = (a: number, b: number): void => {
    if (b - a < 2) return;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) for (let k = 0; k < rows[i].length; k++) {
      const v = rows[a][k] + ((rows[b][k] - rows[a][k]) * (i - a)) / (b - a);
      const e = Math.abs(rows[i][k] - v);
      if (e > worst) { worst = e; at = i; }
    }
    const step = Math.max(...rows[a].map((v, k) => Math.abs(rows[b][k] - v)));
    if (worst <= tol && step <= maxStep) return;
    if (worst <= tol) at = (a + b) >> 1;
    keep.add(at);
    split(a, at); split(at, b);
  };
  split(0, n - 1);
  return [...keep].sort((x, y) => x - y);
}

type Frame = Record<string, unknown> & { duration: number };
/** キーの列。全部が base なら null・ずっと同じなら 1 つ。 */
function track(rows: readonly (readonly number[])[], base: readonly number[], tol: number, maxStep: number, value: (row: readonly number[]) => Record<string, unknown>): Frame[] | null {
  const flat = (ref: readonly number[]): boolean => rows.every((r) => r.every((v, k) => Math.abs(v - ref[k]) <= tol / 2));
  if (flat(base)) return null;
  if (flat(rows[0])) return [{ duration: 0, ...value(rows[0]) }];
  const ks = thinKeys(rows, tol, maxStep);
  return ks.map((i, j) => (j + 1 < ks.length ? { duration: ks[j + 1] - i, tweenEasing: 0, ...value(rows[i]) } : { duration: 0, ...value(rows[i]) }));
}
/** 補間しない列（値が変わったコマだけ）。 */
function steps<T>(values: readonly T[], same: (a: T, b: T) => boolean): { at: number; value: T; duration: number }[] {
  const out: { at: number; value: T; duration: number }[] = [];
  values.forEach((v, i) => { if (i === 0 || !same(v, values[i - 1])) out.push({ at: i, value: v, duration: 0 }); });
  out.forEach((o, i) => { o.duration = i + 1 < out.length ? out[i + 1].at - o.at : 0; });
  return out;
}

export interface DragonBonesOut { ske: string; tex: string[] }

export function buildDragonBones(o: {
  job: RigExportJob; character: RigCharacter; template: RigTemplate; anims: readonly RigAnimation[]; look: Look; atlas: Atlas; pageNames: readonly string[]; name: string;
}): DragonBonesOut {
  const { job, template: t, anims, look, atlas } = o;
  const s = atlas.scale;
  // look の最初の見た目（スキンを選んだときは 1 つ目のスキン）にそろえる
  const c = wearLook(o.character, look);
  const joint = (id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
  const rot = restRotation(c, t);
  const u = unitOf(c.joints);
  const origin = joint('root');

  // ---- 絵の名前（スロット_バリエーション）----
  const texName = new Map<string, string>();
  const names = new Set<string>();
  for (const x of look.slots) for (const v of x.images) texName.set(v.id, uniqueName(names, safeName(`${x.def.id}_${v.name}`).replace(/\s+/g, '_')));

  const display = (x: LookSlot, v: Attachment | null): Record<string, unknown> | null => {
    if (!v || !texName.has(v.id)) return null;
    const j = joint(x.def.bone), e = atlas.entries[atlas.of.get(v.id)!];
    return { type: 'image', name: texName.get(v.id), transform: { x: rnd(v.x - EDGE / s + e.w / s / 2 - j.x), y: rnd(v.y - EDGE / s + e.h / s / 2 - j.y) } };
  };
  /** 番号の決まり: 0 = 今の絵・1 = 閉じ・2 = 開き・3〜 = 全部のバリエーション（順のまま）。どのスキンでも同じ番号が同じ意味になる。 */
  const displays = (look1: RigCharacter, x: LookSlot): (Record<string, unknown> | null)[] => {
    const content = look1.slots[x.def.id];
    const alts = wornAlts(look1.skins, x.def.id, content);
    const list = [display(x, activeAttachment(content)), ...TAGS.map((tag) => display(x, activeAttachment(content, tag, alts)))];
    return job.allVariants && x.images.length > 1 ? [...list, ...x.images.map((v) => display(x, v))] : list;
  };

  const skins = [
    { name: 'default', slot: look.slots.map((x) => ({ name: x.def.id, display: displays(c, x) })) },
    ...look.skins.map((k) => {
      const worn = applySkin(c, k.id);
      return { name: k.name, slot: look.slots.filter((x) => x.def.id in k.pick).map((x) => ({ name: x.def.id, display: displays(worn, x) })) };
    }),
  ];
  const skinNames = new Set<string>(['default']);
  skins.slice(1).forEach((k) => { k.name = uniqueName(skinNames, k.name); });

  // ---- 動き ----
  const labels = motionLabels(anims);
  const bones = boneOrder();
  const animation = anims.map((a) => {
    const poses = bakeFrames(c, t, a, DB_FPS, job.auto).map((p) => rigidFace(c, t, p)); // 顔の動きは、骨のずれと伸び縮みに直して渡す
    if (a.loop) poses.push(poses[0]);
    const last = poses.length - 1;
    const bone: Record<string, unknown>[] = [];
    for (const b of bones) {
      const at = (p: FramePose): Readonly<BonePose> => p.bones[b.id] ?? REST_BONE;
      const r = track(poses.map((p) => [at(p).rot]), [0], 0.1, 150, ([v]) => ({ rotate: rnd(v) }));
      const m = track(poses.map((p) => [at(p).tx * u, at(p).ty * u]), [0, 0], 0.1, Infinity, ([x, y]) => ({ x: rnd(x), y: rnd(y) }));
      const z = track(poses.map((p) => [at(p).sx, at(p).sy]), [1, 1], 0.001, Infinity, ([x, y]) => ({ x: rnd(x, 4), y: rnd(y, 4) }));
      if (r || m || z) bone.push({ name: b.id, ...(m ? { translateFrame: m } : {}), ...(r ? { rotateFrame: r } : {}), ...(z ? { scaleFrame: z } : {}) });
    }
    const slot: Record<string, unknown>[] = [];
    for (const x of look.slots) {
      const tag = steps(poses.map((p) => { const g = p.slots[x.def.id]?.tag; return g ? TAGS.indexOf(g) + 1 : 0; }), (p, q) => p === q);
      const alpha = track(poses.map((p) => [(p.slots[x.def.id]?.alpha ?? 1) * 100]), [100], 0.5, Infinity, ([v]) => ({ value: { aM: Math.round(v) } }));
      const swap = tag.length > 1 || tag[0].value !== 0;
      if (swap || alpha) slot.push({ name: x.def.id, ...(swap ? { displayFrame: tag.map((g) => ({ duration: g.duration, value: g.value })) } : {}), ...(alpha ? { colorFrame: alpha } : {}) });
    }
    // 重なり順: 並びが変わるコマだけ。値は [元の番号, ずれ, …]（番号の小さい順）
    const orders = steps(poses.map((p) => {
      const idx = look.slots.map((x, i) => ({ i, z: x.z + (p.slots[x.def.id]?.z ?? 0) })).sort((q, w) => q.z - w.z || q.i - w.i);
      const pairs: number[] = [];
      const pos = new Map(idx.map((e, k) => [e.i, k]));
      for (let i = 0; i < look.slots.length; i++) if (pos.get(i) !== i) pairs.push(i, pos.get(i)! - i);
      return pairs;
    }), (p, q) => p.length === q.length && p.every((v, i) => v === q[i]));
    const zOrder = orders.length > 1 || orders[0].value.length ? { frame: orders.map((x) => ({ duration: x.duration, zOrder: x.value })) } : null;
    // 合図
    const ev = new Map<number, string[]>();
    for (const e of motionEvents(c, t, a)) {
      const f = Math.min(last, Math.round((e.t / a.duration) * last));
      ev.set(f, [...(ev.get(f) ?? []), e.name]);
    }
    const marks = [...new Set([0, ...ev.keys()])].sort((p, q) => p - q);
    const frame = ev.size ? marks.map((f, i) => ({ duration: i + 1 < marks.length ? marks[i + 1] - f : 0, ...(ev.has(f) ? { events: ev.get(f)!.map((name) => ({ name })) } : {}) })) : null;
    return {
      name: labels.get(a.id) ?? a.id, duration: last, playTimes: a.loop ? 0 : 1, fadeInTime: 0.15,
      ...(frame ? { frame } : {}), ...(zOrder ? { zOrder } : {}), bone, slot,
    };
  });

  const box = reach(job, c, t, anims, look, { x: 0, y: 0 });
  const rel = (id: string, parent: string | null): Record<string, number> => {
    // 足もと（root）を原点に置く
    const j = joint(id), p = parent ? joint(parent) : origin;
    const r = rnd(rot[id], 3);
    return { x: rnd(j.x - p.x, 3), y: rnd(j.y - p.y, 3), ...(r !== 0 ? { skX: r, skY: r } : {}) };
  };
  const ske = {
    name: o.name, version: '5.5', compatibleVersion: '5.5', frameRate: DB_FPS,
    armature: [{
      type: 'Armature', name: o.name, frameRate: DB_FPS,
      aabb: { x: rnd(box.x - origin.x), y: rnd(box.y - origin.y), width: box.w, height: box.h },
      bone: bones.map((b) => ({ name: b.id, ...(b.parent ? { parent: b.parent } : {}), transform: rel(b.id, b.parent) })),
      slot: look.slots.map((x) => ({ name: x.def.id, parent: x.def.bone })),
      skin: skins,
      animation,
      ...(animation.length ? { defaultActions: [{ gotoAndPlay: animation[0].name }] } : {}),
    }],
  };
  const tex = atlas.layout.pages.map((p, page) => {
    const sub: Record<string, unknown>[] = [];
    for (const [id, name] of texName) {
      const k = atlas.of.get(id)!, at = atlas.layout.places[k], e = atlas.entries[k];
      if (at.page === page) sub.push({ name, x: at.x, y: at.y, width: e.w, height: e.h });
    }
    return JSON.stringify({ name: o.name, imagePath: o.pageNames[page], width: p.w, height: p.h, ...(s !== 1 ? { scale: s } : {}), SubTexture: sub });
  });
  return { ske: JSON.stringify(ske), tex };
}
