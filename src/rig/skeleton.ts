// 姿勢の計算。式は rig-design.md §2.1。
//   W_b = W_親 · T(関節_b − 関節_親) · T(tx·u, ty·u) · R(rot + 寄せ) · S(sx, sy)　／　D_b = W_b · T(−関節_b)
import { deformItems, deformOn } from './deform/items.ts';
import { meshBounds } from './deform/mesh.ts';
import { faceItems } from './face/warp.ts';
import { faceAt, LID_SHUT } from './face/params.ts';
import { IDENTITY, mul, normDeg, rotate, scale, translate } from './math.ts';
import { pickAttachment, wornAlts, boneDir, boneOrder, slotDef, slotPoseOf, slotsBackToFront, slotZ, unitOf } from './family.ts';
import { REST_BONE } from './types.ts';
import type { RGBAImage } from '../core/types.ts';
import type { DrawItem, FramePose, Mat, RigCharacter, RigTemplate, SlotWant, SolvedPose, Vec2 } from './types.ts';

/** 骨ごとの寄せの角度。δ_b = テンプレートの向き − キャラクターの向き（aim の無い骨は親の δ を継ぐ）。 */
function alignAngles(c: RigCharacter, t: RigTemplate, match: number): Record<string, number> {
  const delta: Record<string, number> = {};
  const out: Record<string, number> = {};
  for (const b of boneOrder()) {
    const dt = boneDir(t.joints, b.id);
    const dc = boneDir(c.joints, b.id);
    const parentDelta = b.parent ? delta[b.parent] ?? 0 : 0;
    const d = dt !== null && dc !== null ? normDeg(dt - dc) : parentDelta;
    delta[b.id] = d;
    out[b.id] = match * normDeg(d - parentDelta);
  }
  return out;
}

function jointOf(c: RigCharacter, t: RigTemplate, id: string): Vec2 {
  return c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
}

/** 骨ごとの、親に対する動き（寄せも入れた角度・移動は画素）。なめらかな変形が関節ごとに配る。 */
export interface LocalMotion { rot: number; tx: number; ty: number; sx: number; sy: number }
export function localMotions(c: RigCharacter, t: RigTemplate, pose: FramePose, opt?: { match?: number }): Record<string, LocalMotion> {
  const match = Math.max(0, Math.min(1, opt?.match ?? c.poseMatch));
  const align = match > 0 ? alignAngles(c, t, match) : null;
  const u = unitOf(c.joints);
  const out: Record<string, LocalMotion> = {};
  for (const b of boneOrder()) {
    const p = pose.bones[b.id];
    out[b.id] = { rot: (p?.rot ?? 0) + (align?.[b.id] ?? 0), tx: (p?.tx ?? 0) * u, ty: (p?.ty ?? 0) * u, sx: p?.sx ?? 1, sy: p?.sy ?? 1 };
  }
  return out;
}

/** 骨ごとの描く行列 D だけを計算する（揺れの元の計算が使う）。pose = null は全部 IDENTITY。 */
export function solveBones(c: RigCharacter, t: RigTemplate, pose: FramePose | null, opt?: { match?: number }): Record<string, Mat> {
  const bones: Record<string, Mat> = {};
  if (!pose) {
    for (const b of boneOrder()) bones[b.id] = IDENTITY;
    return bones;
  }
  const locals = localMotions(c, t, pose, opt);
  const world: Record<string, Mat> = {};
  for (const b of boneOrder()) {
    const j = jointOf(c, t, b.id);
    const { rot, tx, ty, sx, sy } = locals[b.id];
    const parentW = b.parent ? world[b.parent] : null;
    const pj = b.parent ? jointOf(c, t, b.parent) : null;
    const local = pj ? translate(j.x - pj.x, j.y - pj.y) : translate(j.x, j.y);
    let w = mul(local, mul(translate(tx, ty), mul(rotate(rot), scale(sx, sy))));
    if (parentW) w = mul(parentW, w);
    world[b.id] = w;
    bones[b.id] = mul(w, translate(-j.x, -j.y));
  }
  return bones;
}

const SHUT: SlotWant = { tag: 'closed' };

export function solve(c: RigCharacter, t: RigTemplate, pose: FramePose | null, opt?: { match?: number }): SolvedPose {
  const bones = solveBones(c, t, pose, opt);
  const items: DrawItem[] = [];
  const face = pose ? faceAt(c, pose) : null;
  let lift: Map<string, number> | null = null; // 描く順の足し分（スロット → z。在るコマだけ）
  for (const def of slotsBackToFront(c, t)) {
    const content = c.slots[def.id];
    if (!content) continue;
    const sp = slotPoseOf(pose, def);
    const alpha = sp?.alpha ?? 1;
    if (alpha <= 0) continue;
    // ほとんど閉じたまぶたは、閉じた目の絵があればそれを出す（印や、名前で選んだ絵が先）
    const shut = !!face && !sp?.tag && ((def.id === 'eyeL' && face.lidL >= LID_SHUT) || (def.id === 'eyeR' && face.lidR >= LID_SHUT));
    const want = !shut ? sp : sp ? { ...sp, ...SHUT } : SHUT;
    const att = pickAttachment(def.id, content, want, want && (want.tag || want.shape || want.pick) ? wornAlts(c.skins, def.id, content) : undefined);
    if (!att) continue;
    if (!slotDef(c, def.id)) continue;
    items.push({ slot: def.id, attachment: att, m: bones[def.bone] ?? IDENTITY, alpha: Math.min(1, alpha) });
    if (sp?.z) (lift ??= new Map()).set(def.id, sp.z);
  }
  // 動きの中の描く順の切り替え（z の足し分があるコマだけ・安定な並べ直しを 1 回）
  if (lift) {
    const up = lift;
    const key = (it: DrawItem): number => slotZ(c, t, it.slot) + (up.get(it.slot) ?? 0);
    const idx = new Map(items.map((it, i) => [it, i] as const));
    items.sort((a, b) => key(a) - key(b) || idx.get(a)! - idx.get(b)!);
  }
  // なめらかな変形（deform のあるキャラクターだけ。無ければ items はそのまま）
  if (pose && deformOn(c)) deformItems(c, t, pose, localMotions(c, t, pose, opt), bones, items);
  // 顔の向き・視線・まぶた・まゆ（描いたままの顔なら何もしない）
  if (pose) faceItems(c, t, pose, bones, items);
  return { bones, items };
}

/** 何も動かしていない姿。いつもの顔だけは掛ける（無ければ描いたまま）。 */
export function solveStill(c: RigCharacter, t: RigTemplate): SolvedPose {
  return c.face ? solve(c, t, { bones: {}, slots: {} }, { match: 0 }) : solve(c, t, null);
}

/** 不透明な画素（α > 0）の凸包の頂点（画素の四隅・画像の左上が原点）。絵ごとに 1 回だけ求めて覚える。 */
const hullCache = new WeakMap<RGBAImage, readonly (readonly [number, number])[]>();
export function opaqueHull(img: RGBAImage): readonly (readonly [number, number])[] {
  const hit = hullCache.get(img);
  if (hit) return hit;
  const { width: w, height: h, data } = img;
  const pts: [number, number][] = [];
  for (let y = 0; y < h; y++) {
    let l = -1; let r = -1;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) if (data[row + x * 4 + 3] > 0) { l = x; break; }
    if (l < 0) continue;
    for (let x = w - 1; x >= l; x--) if (data[row + x * 4 + 3] > 0) { r = x; break; }
    pts.push([l, y], [l, y + 1], [r + 1, y], [r + 1, y + 1]);
  }
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o: readonly number[], p: readonly number[], q: readonly number[]) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  hullCache.set(img, hull);
  return hull;
}

/** 見えている絵の一番低い点（不透明な画素の凸包の頂点を、そのコマの行列で移した y の最大）。無ければ null。 */
export function lowestPoint(items: readonly DrawItem[]): number | null {
  let low = -Infinity;
  for (const it of items) {
    if (it.mesh) { const b = meshBounds(it.mesh); if (b) low = Math.max(low, b[3]); continue; }
    const m = it.m;
    const ox = it.attachment.x; const oy = it.attachment.y;
    for (const p of opaqueHull(it.attachment.image)) low = Math.max(low, m[1] * (ox + p[0]) + m[3] * (oy + p[1]) + m[5]);
  }
  return Number.isFinite(low) ? low : null;
}

/** 接地の高さを測るときに数えない骨（そこに付いた自由なパーツも）。しっぽは体の下へ回っても体を持ち上げない。 */
const NO_GROUND: ReadonlySet<string> = new Set(['tail', 'tailMid', 'tailTip']);
/** 四足: 首から先（頭・耳・髪など）の骨か。頭は足ではないので、体の高さは頭を除いて決める。 */
const NECK_UP: ReadonlySet<string> = new Set(boneOrder().filter((b) => {
  for (let p: string | null = b.id; p; p = boneOrder().find((x) => x.id === p)?.parent ?? null) if (p === 'neck') return true;
  return false;
}).map((b) => b.id));

type GroundPart = 'body' | 'head' | 'all';
/**
 * 基準の姿勢の低い点の覚え。基準の姿勢は行列が全部そのままなので、絵（slots・customSlots）と骨格の型だけで決まる（関節・寄せ・スキンは効かない）。
 * 接地は毎コマ呼ばれるので、キャラクターと素体の組で 1 度だけ測る。中身を差し替えた時は、測り直す。
 */
interface RestLows { t: RigTemplate; slots: RigCharacter['slots']; customSlots: RigCharacter['customSlots']; family: RigCharacter['family']; low: Map<GroundPart, number | null> }
const restCache = new WeakMap<RigCharacter, RestLows>();
function restLow(c: RigCharacter, t: RigTemplate, part: GroundPart, measure: () => number | null): number | null {
  let e = restCache.get(c);
  if (!e || e.t !== t || e.slots !== c.slots || e.customSlots !== c.customSlots || e.family !== c.family) {
    e = { t, slots: c.slots, customSlots: c.customSlots, family: c.family, low: new Map() };
    restCache.set(c, e);
  }
  let v = e.low.get(part);
  if (v === undefined) e.low.set(part, v = measure());
  return v;
}

/**
 * 接地（ground: 'lock'）: 一番低い点が基準の姿勢の一番低い点と同じ高さになるよう、足もとの骨 root を縦にずらす。
 * 四足は頭を除いて測り、頭が地面より下へ出るとき（頭の大きい素体で、下を向く動き）はその分だけ首を起こす。
 * stepAuto が最後に 1 回だけ掛ける（ステージの再生も書き出しもここを通る）。pose を書き換えず新しい物を返す。
 */
export function applyGround(c: RigCharacter, t: RigTemplate, pose: FramePose): FramePose {
  const quad = c.family === 'quadruped';
  const ofHead = (it: DrawItem): boolean => NECK_UP.has(slotDef(c, it.slot)?.bone ?? '');
  const low = (p: FramePose | null, part: GroundPart): number | null => lowestPoint(solve(c, t, p).items
    .filter((it) => !NO_GROUND.has(slotDef(c, it.slot)?.bone ?? '') && (part === 'all' || ofHead(it) === (part === 'head'))));
  const still = (part: GroundPart): number | null => restLow(c, t, part, () => low(null, part));
  const split = quad && still('body') !== null;
  const rest = still(split ? 'body' : 'all');
  const now = low(pose, split ? 'body' : 'all');
  if (rest === null || now === null) return pose;
  const dy = rest - now;
  let out = pose;
  if (Math.abs(dy) >= 1e-9) {
    const rb = pose.bones.root ?? REST_BONE;
    out = { ...pose, bones: { ...pose.bones, root: { ...rb, ty: rb.ty + dy / unitOf(c.joints) } } };
  }
  if (!split) return out;
  // 首から先の絵だけを、起こす角度を変えながら測る（二分探索）。届かないほど大きい頭は、あきらめて一番起こした所にする
  // 立っているときから足より下にある物（長いたてがみ・手綱など）は、その高さまで許す
  const floor = Math.max(rest, still('head') ?? -Infinity) + 0.5;
  const over = (p: FramePose): boolean => (low(p, 'head') ?? -Infinity) > floor;
  if (!over(out)) return out;
  const raised = (a: number): FramePose => { const nb = out.bones.neck ?? REST_BONE; return { ...out, bones: { ...out.bones, neck: { ...nb, rot: nb.rot - a } } }; };
  let lo = 0; let hi = 90;
  for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; if (over(raised(m))) lo = m; else hi = m; }
  return raised(hi);
}
