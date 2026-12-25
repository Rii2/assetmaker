// solve の結果（硬い行列）に、なめらかな変形の網を付ける。絵ごとの網と重みは 1 度作って覚える。契約は docs/assetmaker/p11-contract.md §2。
import { ELBOW_SHAPE } from '../presets/hands.ts';
import { allSlots, boneOrder, slotDef } from '../family.ts';
import { mul, rotate, translate } from '../math.ts';
import { bendChain, bendLimb, isStill } from './bend.ts';
import type { BendWeights } from './bend.ts';
import { limbOrder, limbPlan, limbWeights } from './limb.ts';
import type { LimbPlan } from './limb.ts';
import { buildMesh, cellFor } from './mesh.ts';
import { deformOn, followSlot, modeOf, softRoot, softSpec, swayTop } from './plan.ts';
import type { SoftSpec } from './plan.ts';
import { softGeom, softWeights } from './soft-geom.ts';
import type { SoftGeom } from './soft-geom.ts';
import type { RGBAImage } from '../../core/types.ts';
import type { LocalMotion } from '../skeleton.ts';
import type { Attachment, DrawItem, FramePose, Mat, RestMesh, RigCharacter, RigTemplate, SlotDef } from '../types.ts';

export { deformOn } from './plan.ts';

/** 絵 1 枚の変形の形。 */
export type SlotRig =
  | { kind: 'bend'; mesh: RestMesh; weights: BendWeights; plan: LimbPlan }
  /** source = 角度を読むスロット（付いて行く飾りは相手のスロット）。 */
  | { kind: 'soft'; mesh: RestMesh; weights: BendWeights; col: Float32Array; geom: SoftGeom; source: string; bone: string };

const uids = new WeakMap<RGBAImage, number>();
let uidNext = 1;
const uid = (img: RGBAImage): number => { let n = uids.get(img); if (!n) { n = uidNext++; uids.set(img, n); } return n; };

/** 絵 → 作った形（作った条件の印つき・新しい順に少しだけ）。 */
const rigCache = new WeakMap<RGBAImage, { sig: string; rig: SlotRig | null }[]>();
const geomCache = new WeakMap<RGBAImage, { sig: string; geom: SoftGeom | null }[]>();
const KEEP = 6;
function remember<T extends { sig: string }>(map: WeakMap<RGBAImage, T[]>, img: RGBAImage, e: T): T {
  const list = map.get(img) ?? [];
  map.set(img, [e, ...list.filter((x) => x.sig !== e.sig)].slice(0, KEEP));
  return e;
}

const shown = (c: RigCharacter, slotId: string): Attachment | null => {
  const s = c.slots[slotId];
  return s ? s.variants[Math.max(0, s.active)] ?? null : null;
};

/** 鎖の形を決める絵。しっぽの先のように分かれた絵があれば、つないだ 1 枚にする（飾りは入れない）。 */
function chainArt(c: RigCharacter, def: SlotDef, att: Attachment): { key: string; art: () => Attachment } {
  const list = allSlots(c).filter((s) => !s.custom && s.bone !== def.bone && (c.slots[s.id]?.active ?? -1) >= 0 && followSlot(c, s)?.id === def.id)
    .map((s) => shown(c, s.id)).filter((a): a is Attachment => a !== null);
  if (!list.length) return { key: '', art: () => att };
  const all = [att, ...list];
  return {
    key: JSON.stringify(all.map((a) => [uid(a.image), a.x, a.y])),
    art: () => {
      const x0 = Math.floor(Math.min(...all.map((a) => a.x))); const y0 = Math.floor(Math.min(...all.map((a) => a.y)));
      const width = Math.ceil(Math.max(...all.map((a) => a.x + a.image.width))) - x0; const height = Math.ceil(Math.max(...all.map((a) => a.y + a.image.height))) - y0;
      const data = new Uint8ClampedArray(width * height * 4);
      for (const a of all) {
        const ox = Math.round(a.x - x0); const oy = Math.round(a.y - y0);
        for (let y = 0; y < a.image.height; y++) for (let x = 0; x < a.image.width; x++) {
          const v = a.image.data[(y * a.image.width + x) * 4 + 3]; const k = ((y + oy) * width + x + ox) * 4 + 3;
          if (v > data[k]) data[k] = v;
        }
      }
      return { ...att, x: x0, y: y0, image: { width, height, data } };
    },
  };
}

/** スロットの鎖の形（出している絵で決める。目ぱちのような印の差し替えでは変えない）。 */
export function slotGeom(c: RigCharacter, t: RigTemplate, def: SlotDef, att: Attachment): { geom: SoftGeom | null; spec: SoftSpec } {
  const spec = softSpec(c, t, def, att);
  const root = softRoot(c, t, def, att);
  const chain = chainArt(c, def, att);
  const sig = JSON.stringify([chain.key, att.x, att.y, root.x, root.y, spec.joints, spec.columns, spec.pin, spec.rho, spec.path, spec.down]);
  const hit = geomCache.get(att.image)?.find((e) => e.sig === sig);
  if (hit) return { geom: hit.geom, spec };
  const geom = softGeom(chain.art(), root, { ...spec, dir: spec.down ? { x: 0, y: 1 } : null });
  remember(geomCache, att.image, { sig, geom });
  return { geom, spec };
}

function build(c: RigCharacter, t: RigTemplate, def: SlotDef, att: Attachment): SlotRig | null {
  const mode = modeOf(c, def);
  if (mode === 'rigid') return null;
  if (mode === 'soft') {
    const lead = followSlot(c, def);
    const src = lead ?? def;
    const srcAtt = lead ? shown(c, lead.id) : att;
    if (!srcAtt) return null;
    const { geom, spec } = slotGeom(c, t, src, srcAtt);
    // 出している絵と節・列の数がそろわない替えの絵は、角度の並びが合わないので、出している絵の形を使う
    const cur = shown(c, src.id);
    const main = cur && cur !== srcAtt ? slotGeom(c, t, src, cur).geom : geom;
    const g = geom && main && geom.n === main.n && geom.cols === main.cols ? geom : main;
    if (!g) return null;
    const cell = cellFor(att.image, Math.min(g.seg / 2.5, spec.columns > 1 ? att.image.width / (g.cols * 2.5) : Infinity));
    const mesh = buildMesh(att.image, att.x, att.y, cell, (x, y) => g.field(x, y));
    if (!mesh) return null;
    const { weights, col } = softWeights(g, mesh.rest);
    return { kind: 'soft', mesh, weights, col, geom: g, source: src.id, bone: src.bone };
  }
  const plan = limbPlan(c, t, def, allSlots(c), c.deform?.slots[def.id]?.width ?? 1, att);
  if (!plan) return null;
  const mesh = buildMesh(att.image, att.x, att.y, cellFor(att.image, plan.cell), limbOrder(plan));
  return mesh ? { kind: 'bend', mesh, weights: limbWeights(plan, mesh.rest), plan } : null;
}

/** この絵の形に効く物を全部並べた印。 */
function signature(c: RigCharacter, t: RigTemplate, def: SlotDef, att: Attachment): string {
  const ids: (number | string)[] = [];
  for (const s of allSlots(c)) {
    const a = shown(c, s.id);
    if (a && (s.group === 'arm' || s.group === 'leg' || s.group === 'body' || s.bone === def.bone || (swayTop(s.bone) && swayTop(s.bone) === swayTop(def.bone)) || s.id === 'head')) ids.push(s.id, uid(a.image), a.x, a.y, c.slots[s.id].active < 0 ? 0 : 1);
  }
  // 手直しは、この形に効く物だけを見る（揺れの大きさ・かたさを変えても作り直さない）
  const d = c.deform?.slots ?? {}; const lead = followSlot(c, def)?.id ?? def.id;
  return JSON.stringify([def.id, def.bone, att.name === ELBOW_SHAPE, att.x, att.y, c.joints, t.id, modeOf(c, def), Object.entries(d).map(([k, v]) => (v.mode ? k + v.mode : '')), d[def.id]?.width, d[lead]?.pin, ids]);
}

const charCache = new WeakMap<RigCharacter, { t: RigTemplate; map: Map<string, SlotRig | null> }>();
/** 絵の変形の形（無ければ null = 硬いまま）。同じキャラクターでは 1 度だけ作る。 */
export function slotRig(c: RigCharacter, t: RigTemplate, slotId: string, att: Attachment): SlotRig | null {
  let e = charCache.get(c);
  if (!e || e.t !== t) { e = { t, map: new Map() }; charCache.set(c, e); }
  const key = `${slotId}\n${att.id}`;
  const hit = e.map.get(key);
  if (hit !== undefined) return hit;
  const def = slotDef(c, slotId);
  let rig: SlotRig | null = null;
  if (def) {
    const sig = signature(c, t, def, att);
    const old = rigCache.get(att.image)?.find((x) => x.sig === sig);
    rig = old ? old.rig : remember(rigCache, att.image, { sig, rig: build(c, t, def, att) }).rig;
  }
  e.map.set(key, rig);
  return rig;
}

/** 揺れの鎖を、硬い 1 枚の回転で近似した行列（網を扱えない描き手のため）。 */
function chainAsRigid(rig: Extract<SlotRig, { kind: 'soft' }>, angles: Float32Array, root: Mat): Mat {
  const { n, cols, joints } = rig.geom;
  let sum = 0;
  for (let k = 0; k < cols; k++) for (let j = 0; j < n; j++) sum += angles[k * n + j] * (1 - j / n);
  const J = joints[0];
  return mul(root, mul(translate(J.x, J.y), mul(rotate(sum / cols), translate(-J.x, -J.y))));
}

/** 点の位置は、使うときに計算する。書き出しは全コマの solve を持ち続けるので、点は要らなくなったら手放せるようにする。 */
function lazyMesh(grid: RestMesh, make: () => Float32Array): NonNullable<DrawItem['mesh']> {
  let ref: WeakRef<Float32Array> | null = null;
  return { grid, get xy(): Float32Array { const hit = ref?.deref(); if (hit) return hit; const v = make(); ref = new WeakRef(v); return v; } };
}

/**
 * 鎖の角度: 揺れ（pose.soft）に、揺れる骨の先の骨（しっぽの先など）へ付けた動きを足す。
 * 先の骨の関節に一番近い節へ足すので、1 枚の絵のしっぽでも、分けた絵のしっぽと同じに動く。
 */
function chainAngles(c: RigCharacter, t: RigTemplate, rig: Extract<SlotRig, { kind: 'soft' }>, soft: Float32Array | undefined, locals: Record<string, LocalMotion>): Float32Array | null {
  const { n, cols } = rig.geom;
  let out: Float32Array | null = soft && soft.length === n * cols ? soft : null;
  for (const b of boneOrder()) {
    if (!b.sway || b.id === rig.bone || swayTop(b.id) !== rig.bone) continue;
    const rot = locals[b.id]?.rot ?? 0; const j = c.joints[b.id] ?? t.joints[b.id];
    if (Math.abs(rot) < 1e-6 || !j) continue;
    if (!out || out === soft) out = out ? out.slice() : new Float32Array(n * cols);
    const u = Math.min(n - 1, Math.max(0, (rig.geom.field(j.x, j.y) - rig.geom.s0) / rig.geom.seg));
    const i = Math.min(n - 1, Math.floor(u)); const f = Number.isFinite(u) ? u - i : 0;
    for (let q = 0; q < cols; q++) { out[q * n + i] += rot * (1 - f); if (f > 0) out[q * n + i + 1] += rot * f; }
  }
  return out;
}

/** items に網を付ける（書き換える）。曲がっていない絵は硬いまま残す（画素が従来と同じになる）。 */
export function deformItems(c: RigCharacter, t: RigTemplate, pose: FramePose, locals: Record<string, LocalMotion>, bones: Record<string, Mat>, items: DrawItem[]): void {
  if (!deformOn(c)) return;
  for (const it of items) {
    const rig = slotRig(c, t, it.slot, it.attachment);
    if (!rig) continue;
    if (rig.kind === 'bend') {
      const motions = rig.plan.joints.map((j) => locals[j.bone]);
      if (motions.every(isStill)) continue;
      const root = bones[rig.plan.root];
      if (!root) continue;
      it.mesh = lazyMesh(rig.mesh, () => bendLimb(rig.mesh.rest, rig.weights, motions, root));
    } else {
      const angles = chainAngles(c, t, rig, pose.soft?.[rig.source], locals);
      const root = bones[rig.bone];
      if (!root || !angles || angles.every((v) => Math.abs(v) < 1e-6)) continue;
      it.mesh = lazyMesh(rig.mesh, () => bendChain(rig.mesh.rest, rig.weights, rig.col, rig.geom.cols, angles, root));
      it.m = chainAsRigid(rig, angles, root);
    }
  }
}
