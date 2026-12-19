// 姿勢の計算。式は rig-design.md §2.1。
//   W_b = W_親 · T(関節_b − 関節_親) · T(tx·u, ty·u) · R(rot + 寄せ) · S(sx, sy)　／　D_b = W_b · T(−関節_b)
import { IDENTITY, mul, normDeg, rotate, scale, translate } from './math.ts';
import { activeAttachment, boneDir, boneOrder, slotDef, slotsBackToFront, unitOf } from './family.ts';
import type { DrawItem, FramePose, Mat, RigCharacter, RigTemplate, SolvedPose, Vec2 } from './types.ts';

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

/** 骨ごとの描く行列 D だけを計算する（揺れの元の計算が使う）。pose = null は全部 IDENTITY。 */
export function solveBones(c: RigCharacter, t: RigTemplate, pose: FramePose | null, opt?: { match?: number }): Record<string, Mat> {
  const bones: Record<string, Mat> = {};
  if (!pose) {
    for (const b of boneOrder()) bones[b.id] = IDENTITY;
    return bones;
  }
  const match = Math.max(0, Math.min(1, opt?.match ?? c.poseMatch));
  const align = match > 0 ? alignAngles(c, t, match) : null;
  const u = unitOf(c.joints);
  const world: Record<string, Mat> = {};
  for (const b of boneOrder()) {
    const j = jointOf(c, t, b.id);
    const p = pose.bones[b.id];
    const tx = (p?.tx ?? 0) * u;
    const ty = (p?.ty ?? 0) * u;
    const rot = (p?.rot ?? 0) + (align?.[b.id] ?? 0);
    const sx = p?.sx ?? 1;
    const sy = p?.sy ?? 1;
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

export function solve(c: RigCharacter, t: RigTemplate, pose: FramePose | null, opt?: { match?: number }): SolvedPose {
  const bones = solveBones(c, t, pose, opt);
  const items: DrawItem[] = [];
  for (const def of slotsBackToFront(c, t)) {
    const content = c.slots[def.id];
    if (!content) continue;
    const sp = pose?.slots[def.id];
    const alpha = sp?.alpha ?? 1;
    if (alpha <= 0) continue;
    const att = activeAttachment(content, sp?.tag ?? null);
    if (!att) continue;
    if (!slotDef(c, def.id)) continue;
    items.push({ slot: def.id, attachment: att, m: bones[def.bone] ?? IDENTITY, alpha: Math.min(1, alpha) });
  }
  return { bones, items };
}
