// 腕・脚・胴・首の曲げ: どの関節で曲げるかを骨のつながりから決め、曲がる幅を絵の太さから決める。契約は docs/assetmaker/p11-contract.md §3。
import { ELBOW_SHAPE } from '../presets/hands.ts';
import { boneDef } from '../family.ts';
import { smooth01 } from './bend.ts';
import type { BendJoint, BendWeights } from './bend.ts';
import type { Attachment, RigCharacter, RigTemplate, SlotDef, Vec2 } from '../types.ts';

/** 曲がり角の内側への寄せ（0〜1）と、軸の成分が回る幅の比。 */
const ROUND = 0.3;
const AXIAL = 0.45;

export interface LimbJoint {
  bone: string;
  x: number; y: number; ex: number; ey: number;
  /** 曲がる範囲（関節の手前・先。画素）。 */
  b0: number; b1: number;
  /** 効く半径（関節から。無限 = 絵の全体）。離れた所は far の重み。 */
  reach: number;
  far: 0 | 1 | null;
  /** 足首だけ: 足の付け根の半分の太さ。これより横へ出た所（つま先・甲・かかと）は、曲げずに足の骨に付ける。 */
  side?: number;
}
/** cell = 網の細かさ（一番せまい曲がりの幅から）。 */
export interface LimbPlan { root: string; joints: LimbJoint[]; cell: number }

const jointAt = (c: RigCharacter, t: RigTemplate, id: string): Vec2 | null => c.joints[id] ?? t.joints[id] ?? null;
const hasArt = (c: RigCharacter, slot: string): boolean => (c.slots[slot]?.variants.length ?? 0) > 0;
const unit = (x: number, y: number): Vec2 | null => { const l = Math.hypot(x, y); return l > 1e-6 ? { x: x / l, y: y / l } : null; };
const TORSO = new Set(['hip', 'chest']);

/** 骨 id の先の骨（aim が自分の子のとき）。 */
function nextOf(id: string): string | null {
  const aim = boneDef(id)?.aim;
  return aim && boneDef(aim)?.parent === id ? aim : null;
}

/** 関節を通って軸に直角な線の上の、絵の半分の太さ。関節から左右へ、途切れる所まで測る。絵が無ければ 0。 */
export function halfWidthAt(list: readonly Attachment[], j: Vec2, e: Vec2, max: number): number {
  const opaque = (x: number, y: number): boolean => list.some((a) => {
    const px = Math.floor(x - a.x); const py = Math.floor(y - a.y);
    return px >= 0 && py >= 0 && px < a.image.width && py < a.image.height && a.image.data[(py * a.image.width + px) * 4 + 3] > 127;
  });
  if (!opaque(j.x, j.y)) return 0;
  let sum = 0;
  for (const dir of [1, -1]) {
    let last = 0;
    for (let d = 1; d <= max; d++) {
      if (opaque(j.x - e.y * d * dir, j.y + e.x * d * dir)) last = d; else if (d - last > 2) break;
    }
    sum += last;
  }
  return sum / 2;
}

/** この骨の側の絵（出している物）。 */
function artOf(c: RigCharacter, bones: readonly string[], slots: readonly SlotDef[]): Attachment[] {
  const out: Attachment[] = [];
  for (const s of slots) {
    if (s.custom || s.group === 'other' || !bones.includes(s.bone)) continue;
    const ct = c.slots[s.id];
    const a = ct?.variants[Math.max(0, ct.active)];
    if (a) out.push(a);
  }
  return out;
}

/** 足首の手前の絵: すね。分けていなければ、ももからの 1 枚。 */
function shinOf(c: RigCharacter, bone: string, slots: readonly SlotDef[]): Attachment[] {
  const own = artOf(c, [bone], slots); const up = boneDef(bone)?.parent;
  return own.length || !up ? own : artOf(c, [up], slots);
}
/** 足の付け根より広いと見なす倍率。 */
const WIDE = 1.3;
/**
 * 足首の太さ。関節を通る線は靴の長さまで測ってしまうので、少し上のすねで測る。
 * 筒が無く、すねの先がかぶさっている足（靴など）は null（曲げずに足の骨へ付ける。すねもまっすぐのまま）。
 */
function ankleOf(shin: readonly Attachment[], foot: readonly Attachment[], j: Vec2, e: Vec2, lp: number): { h: number; side: number } | null {
  /** 関節から u だけすねの側へ上がった所の太さ。 */
  const at = (list: readonly Attachment[], u: number): number => halfWidthAt(list, { x: j.x - e.x * u, y: j.y - e.y * u }, e, lp);
  let h = Infinity;
  for (let k = 2; k <= 6; k++) h = Math.min(h, at(shin.length ? shin : foot, 0.05 * k * lp) || Infinity);
  if (!Number.isFinite(h)) h = 0.2 * lp;
  if (!foot.length) return { h, side: Math.max(h, at(shin, h)) };
  let u = 0;
  while (u > -lp && !at(foot, u)) u--; // 足首より下から始まる絵
  let top = u;
  while (top < lp && at(foot, top + 1)) top++;
  // 筒の太さ: 上の端の丸みを除いた、いちばん細い所（すねより太い長ぐつも筒と見なす）
  let tube = Infinity;
  for (let v = u; v <= top - Math.max(0.5 * h, 0.25 * top); v++) tube = Math.min(tube, at(foot, v));
  tube = Number.isFinite(tube) ? Math.max(h, tube) : h;
  while (u < top && at(foot, u) > WIDE * tube) u++;
  // 広い所の上に、関節の丸みより長い筒があるか（長ぐつ・すねの途中まで描いた足）
  if (top >= u + 1.5 * h) return { h: Math.max(h, tube / WIDE), side: Math.max(h, at(foot, u), at(foot, u + h)) };
  // すねの絵が足の中まで届いていなければ、曲げて継ぎ目をつなぐ（平らに切り分けた絵）
  return shin.length && !at(shin, top - 0.8 * h) ? { h, side: h } : null;
}

/** スロットが曲がる関節の並び（親が先）。曲がる所が無ければ null。width = 曲がる幅の倍率。 */
export function limbPlan(c: RigCharacter, t: RigTemplate, def: SlotDef, slots: readonly SlotDef[], width: number, att: Attachment): LimbPlan | null {
  const own = boneDef(def.bone);
  if (!own || own.sway) return null;
  const chain: string[] = [];
  let root = own.id;
  const up = own.parent && nextOf(own.parent) === own.id ? own.parent : null;
  // 頭は硬いまま（顔をゆがめない）。首の絵が無く、頭の絵が首まで続いているときだけ、首の所で曲げる
  if (own.id === 'head') {
    if (def.id !== 'head' || hasArt(c, 'neck')) return null;
    const h = jointAt(c, t, 'head'); const n = jointAt(c, t, 'neck');
    if (!h || !n || att.y + att.image.height < h.y + 0.35 * (n.y - h.y)) return null;
    root = 'chest'; chain.push('neck', 'head');
  } else {
    // ひじの端まで線で閉じた前腕は、上腕の側へ曲げない（閉じた端が折れて崩れる。上腕は体の後ろに隠れている）
    if (up && att.name !== ELBOW_SHAPE) { root = up; chain.push(own.id); }
    let cur: string | null = nextOf(own.id);
    while (cur) {
      if (TORSO.has(own.id) && !TORSO.has(cur)) break; // 胴の絵は首では曲げない（肩が動いてしまう）
      chain.push(cur);
      cur = nextOf(cur);
    }
  }
  const joints: LimbJoint[] = [];
  let cell = Infinity;
  for (const id of chain) {
    const j = jointAt(c, t, id);
    const def2 = boneDef(id);
    const pj = def2?.parent ? jointAt(c, t, def2.parent) : null;
    if (!j || !pj) continue;
    const nid = nextOf(id);
    const nj = nid ? jointAt(c, t, nid) : null;
    const d1 = unit(j.x - pj.x, j.y - pj.y);
    const d2 = nj ? unit(nj.x - j.x, nj.y - j.y) : d1;
    if (!d1) { if (id === own.id) return null; continue; } // 親と同じ所にある関節では曲げられない → 自分の骨で硬いまま
    const e = unit(d1.x + (d2 ?? d1).x, d1.y + (d2 ?? d1).y) ?? d1;
    const lp = Math.hypot(j.x - pj.x, j.y - pj.y);
    const ln = nj ? Math.hypot(nj.x - j.x, nj.y - j.y) : lp;
    let b0: number; let b1: number; let reach = Infinity; let far: LimbJoint['far'] = null; let side: number | undefined;
    if (id === 'chest') {
      // 腰のくびれ: 腰の関節の手前から、胸の途中まで
      b0 = 0.9 * lp * width; b1 = 0.6 * ln * width;
      b0 = Math.min(b0, lp * 1.4); b1 = Math.min(b1, ln * 0.8);
    } else {
      const cap = 0.48 * Math.min(lp, ln);
      let h = halfWidthAt(artOf(c, [def2!.parent!, id], slots), j, e, Math.min(lp, ln)) || 0.2 * Math.min(lp, ln);
      const band = (half: number): number => Math.min(cap, Math.max(1, half * width));
      const mine = id === own.id;
      let ankle: ReturnType<typeof ankleOf> = null;
      if (/^foot[LR]$/.test(id)) {
        // 脚の絵の網の細かさは、足首の曲げ方によらない（ひざの絵を変えない）
        if (!mine) cell = Math.min(cell, (2 * band(h)) / 9);
        ankle = ankleOf(shinOf(c, def2!.parent!, slots), artOf(c, [id], slots), j, e, lp);
        if (!ankle) continue;
        h = ankle.h;
      }
      const b = band(h);
      b0 = b; b1 = b;
      if (own.id === 'head') { if (id === 'head') { b0 = Math.min(cap * 2, b * 2); b1 = 0.5; } }
      // 先（手前）に別の絵があるときは、関節から離れた所を曲げない（広い袖・裾が裂けない）
      const split = mine ? artOf(c, [def2!.parent!], slots).length > 0 : artOf(c, [id], slots).length > 0;
      if (ankle && (mine || !split)) side = ankle.side;
      else if (split) { reach = 1.6 * Math.max(b, h) + 1; far = mine ? 1 : 0; }
    }
    if (id === own.id || !/^foot/.test(id)) cell = Math.min(cell, (b0 + b1) / 9);
    joints.push({ bone: id, x: j.x, y: j.y, ex: e.x, ey: e.y, b0, b1, reach, far, side });
  }
  return joints.length ? { root, joints, cell } : null;
}

/** 頂点ごとの重み。 */
export function limbWeights(p: LimbPlan, rest: Float32Array): BendWeights {
  const n = rest.length / 2;
  const joints: BendJoint[] = p.joints.map((j) => ({ x: j.x, y: j.y, ex: j.ex, ey: j.ey, round: (ROUND * Math.min(j.b0, j.b1)) / 4, rho: 1 }));
  const w: Float32Array[] = []; const wa: Float32Array[] = []; const bump: Float32Array[] = [];
  for (const j of p.joints) {
    const wi = new Float32Array(n); const ai = new Float32Array(n); const bi = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dx = rest[i * 2] - j.x; const dy = rest[i * 2 + 1] - j.y;
      const s = dx * j.ex + dy * j.ey;
      let a = smooth01((s + j.b0) / (j.b0 + j.b1));
      let b = smooth01((s + AXIAL * j.b0) / (AXIAL * (j.b0 + j.b1)));
      let k = s < 0 ? Math.max(0, 1 + s / j.b0) : Math.max(0, 1 - s / j.b1);
      k *= k;
      if (j.far !== null) {
        const r = Math.hypot(dx, dy) / j.reach;
        const lim = 1 - smooth01((r - 1) / 0.7);
        a = j.far + (a - j.far) * lim; b = j.far + (b - j.far) * lim; k *= lim;
      }
      if (j.side) {
        const m = smooth01((Math.abs(dy * j.ex - dx * j.ey) - j.side) / (0.7 * j.side));
        const out = smooth01((s + 2 * j.b0) / j.b0);
        a += (out - a) * m; b += (out - b) * m; k *= 1 - m;
      }
      wi[i] = a; ai[i] = b; bi[i] = k;
    }
    w.push(wi); wa.push(ai); bump.push(bi);
  }
  return { joints, w, wa, bump };
}
/** 描く順の値: 先の骨ほど大きい。 */
export function limbOrder(p: LimbPlan): (x: number, y: number) => number {
  return (x, y) => {
    let o = 0;
    for (const j of p.joints) o += smooth01(((x - j.x) * j.ex + (y - j.y) * j.ey + j.b0) / (j.b0 + j.b1));
    return o;
  };
}
