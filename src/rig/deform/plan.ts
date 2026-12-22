// スロットごとの曲げ方（自動の決め方と手直し）。DOM も時刻も持たない。契約は docs/assetmaker/p11-contract.md §2・§4。
import { allSlots, boneDef, slotDef } from '../family.ts';
import type { SoftGeomOptions } from './soft-geom.ts';
import type { Attachment, DeformMode, RigCharacter, RigDeform, RigTemplate, SlotDeform, SlotDef, Vec2 } from '../types.ts';

export const DEFORM_DEFAULT: RigDeform = { version: 1, enabled: true, wind: 0.5, slots: {} };
/** 変形を使うキャラクターか。形の足りない物・知らない版は、硬いパーツとして扱う。 */
export const deformOn = (c: Pick<RigCharacter, 'deform'>): boolean => c.deform?.enabled === true && c.deform.version === 1 && !!c.deform.slots;

const clamp = (v: unknown, lo: number, hi: number): number | undefined =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

/** 1 つのスロットの手直しを正す（知らない項目・数でない値は捨てる）。 */
export function cleanSlotDeform(v: unknown): SlotDeform {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const out: { -readonly [K in keyof SlotDeform]: SlotDeform[K] } = {};
  if (o.mode === 'rigid' || o.mode === 'bend' || o.mode === 'soft') out.mode = o.mode;
  const width = clamp(o.width, 0.25, 3); if (width !== undefined) out.width = width;
  const pin = clamp(o.pin, 0, 0.9); if (pin !== undefined) out.pin = pin;
  const amp = clamp(o.amp, 0, 3); if (amp !== undefined) out.amp = amp;
  const stiff = clamp(o.stiff, 0.25, 4); if (stiff !== undefined) out.stiff = stiff;
  return out;
}
/** 読み込んだ物を正す。形が違う・知らない版なら undefined（= 硬いパーツのまま開く）。 */
export function deformFromUnknown(v: unknown, slotIds: ReadonlySet<string>): RigDeform | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (o.version !== 1) return undefined;
  const slots: Record<string, SlotDeform> = {};
  if (typeof o.slots === 'object' && o.slots !== null && !Array.isArray(o.slots)) {
    for (const [k, s] of Object.entries(o.slots)) {
      if (!slotIds.has(k)) continue;
      const d = cleanSlotDeform(s);
      if (Object.keys(d).length) slots[k] = d;
    }
  }
  return { version: 1, enabled: o.enabled === true, wind: clamp(o.wind, 0, 2) ?? DEFORM_DEFAULT.wind, slots };
}

// ---- 編集（新しいキャラクターを返す。変わらなければ同じ物）---------------------------------------

export function setDeform(c: RigCharacter, patch: Partial<Pick<RigDeform, 'enabled' | 'wind'>>): RigCharacter {
  const cur = c.deform ?? { ...DEFORM_DEFAULT, enabled: false };
  const next: RigDeform = { ...cur, enabled: patch.enabled ?? cur.enabled, wind: clamp(patch.wind, 0, 2) ?? cur.wind };
  if (c.deform && next.enabled === cur.enabled && next.wind === cur.wind) return c;
  return { ...c, deform: next };
}
/** undefined の項目は自動へ戻す。 */
export function setSlotDeform(c: RigCharacter, slotId: string, patch: { [K in keyof SlotDeform]?: SlotDeform[K] | undefined }): RigCharacter {
  if (!slotDef(c, slotId)) return c;
  const cur = c.deform ?? DEFORM_DEFAULT;
  const merged = cleanSlotDeform({ ...cur.slots[slotId], ...patch });
  const slots: Record<string, SlotDeform> = { ...cur.slots };
  if (Object.keys(merged).length) slots[slotId] = merged; else delete slots[slotId];
  if (JSON.stringify(slots) === JSON.stringify(cur.slots) && c.deform) return c;
  return { ...c, deform: { ...cur, slots } };
}

/** スロットの手直しを、別のスロットへ移す（to = null は消す）。パーツを移した・消したとき。 */
export function moveSlotDeform(c: RigCharacter, from: string, to: string | null): RigCharacter {
  const d = c.deform;
  if (!d || (!d.slots[from] && !(to && d.slots[to]))) return c;
  const { [from]: v, ...rest } = d.slots; const slots: Record<string, SlotDeform> = rest;
  if (to) { if (v) slots[to] = v; else delete slots[to]; }
  return { ...c, deform: { ...d, slots } };
}

// ---- 自動の決め方 ------------------------------------------------------------------------------

/** 揺れの決まり: 形（節・列・根もとの固定・横のずれ方・細い物か・向き）と、ばね。 */
export interface SoftSpec extends Omit<SoftGeomOptions, 'dir'> {
  down: boolean;
  /** 鎖全体のゆっくりした揺れの速さ（回／秒）と、減り方（1 = 行き過ぎない）。 */
  hz: number; zeta: number;
  /** 根もとの動きの効き（1 = 物理どおり）・傾いたとき下へ垂れる強さ（1 = ばねと同じ強さ）・1 節の曲がりの上限（度）・風の受けやすさ。 */
  inertia: number; gravity: number; max: number; wind: number;
}
const SPEC: Record<string, SoftSpec> = {
  hairBack: { joints: 5, columns: 5, pin: 0.3, rho: 0.35, path: false, down: true, hz: 1.5, zeta: 0.2, inertia: 2.2, gravity: 0.6, max: 15, wind: 1 },
  hairSide: { joints: 4, columns: 1, pin: 0.12, rho: 1, path: false, down: false, hz: 1.7, zeta: 0.2, inertia: 1.8, gravity: 0.6, max: 16, wind: 1 },
  hairFront: { joints: 3, columns: 5, pin: 0.35, rho: 0.5, path: false, down: true, hz: 2.2, zeta: 0.24, inertia: 1.2, gravity: 0.4, max: 13, wind: 0.8 },
  skirt: { joints: 4, columns: 5, pin: 0.1, rho: 0.25, path: false, down: true, hz: 1.9, zeta: 0.26, inertia: 1.8, gravity: 0.5, max: 12, wind: 0.7 },
  cape: { joints: 5, columns: 5, pin: 0.06, rho: 0.3, path: false, down: true, hz: 1.3, zeta: 0.22, inertia: 2, gravity: 0.6, max: 15, wind: 1.3 },
  tail: { joints: 6, columns: 1, pin: 0.04, rho: 1, path: true, down: false, hz: 1.3, zeta: 0.18, inertia: 2.2, gravity: 0.15, max: 16, wind: 0.6 },
  ear: { joints: 3, columns: 1, pin: 0.25, rho: 1, path: true, down: false, hz: 3.2, zeta: 0.2, inertia: 1.3, gravity: 0.1, max: 12, wind: 0.5 },
  other: { joints: 4, columns: 1, pin: 0.1, rho: 1, path: true, down: false, hz: 1.7, zeta: 0.2, inertia: 1.4, gravity: 0.5, max: 16, wind: 1 },
};
function specKey(def: SlotDef): string {
  if (def.kinds?.includes('ear') || /^(animal)?ear/i.test(def.id)) return 'ear';
  if (/^hairSide/.test(def.bone)) return 'hairSide';
  return !def.custom && SPEC[def.bone] ? def.bone : 'other';
}

/** 自動のときの曲げ方。 */
export function autoMode(def: SlotDef): DeformMode {
  if (boneDef(def.bone)?.sway || specKey(def) === 'ear') return 'soft';
  if (def.custom ? def.bone === 'head' || /^(hand|foot)[LR]$/.test(def.bone) : def.group === 'head' && def.id !== 'head') return 'rigid';
  if (!def.custom && def.group === 'other' && def.id !== 'bodyAcc') return 'rigid'; // 持ち物・頭の飾り
  return 'bend';
}
export function modeOf(c: RigCharacter, def: SlotDef): DeformMode {
  const own = c.deform?.slots[def.id]?.mode;
  if (own) return own;
  // 揺れる骨の飾りや先のパーツは、根もとの絵が揺れないなら一緒に硬いまま（別々に揺れて離れない）
  const lead = leadSlot(c, def);
  return lead && modeOf(c, lead) !== 'soft' ? 'rigid' : autoMode(def);
}

/** 揺れの決まり（手直しを掛けた物）。att = 出している絵。 */
export function softSpec(c: RigCharacter, t: RigTemplate, def: SlotDef, att: Attachment): SoftSpec {
  const base = SPEC[specKey(def)];
  const d = c.deform?.slots[def.id];
  let pin = base.pin;
  if (def.bone === 'hairBack') {
    // 頭に重なる所は動かさない: あごの高さまでの 7 割
    const root = c.joints.hairBack ?? t.joints.hairBack; const chin = c.joints.head ?? t.joints.head;
    const len = root && chin ? att.y + att.image.height - root.y : 0;
    if (len > 1) pin = Math.min(0.7, Math.max(0.12, (0.7 * (chin.y - root.y)) / len));
  }
  const stiff = d?.stiff ?? 1;
  return { ...base, pin: d?.pin ?? pin, hz: base.hz * Math.sqrt(stiff) };
}
export function ampOf(c: RigCharacter, slotId: string): number { return c.deform?.slots[slotId]?.amp ?? 1; }

/** 鎖の根もと。揺れる骨の関節。耳や飾りは、絵の中で付く骨（頭など）に一番近い所。 */
export function softRoot(c: RigCharacter, t: RigTemplate, def: SlotDef, att: Attachment): Vec2 {
  const j = c.joints[def.bone] ?? t.joints[def.bone] ?? { x: 0, y: 0 };
  if (boneDef(def.bone)?.sway && !def.custom) return j;
  // 頭の骨は首もとにあるので、耳は頭の絵の真ん中へ向かって測る
  let to = j;
  if (def.bone === 'head') {
    const h = c.slots.head; const a = h?.variants[Math.max(0, h.active)];
    if (a) to = { x: a.x + a.image.width / 2, y: a.y + a.image.height / 2 };
  }
  const { width: w, height: h, data } = att.image;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 160));
  let best = Infinity; let bx = 0; let by = 0; let c0 = 0;
  const near: [number, number, number][] = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    if (data[(y * w + x) * 4 + 3] < 48) continue;
    const d = Math.hypot(att.x + x + 0.5 - to.x, att.y + y + 0.5 - to.y);
    near.push([d, att.x + x + 0.5, att.y + y + 0.5]);
    if (d < best) best = d;
  }
  const r = best + Math.max(w, h) * 0.12;
  for (const [d, x, y] of near) if (d <= r) { bx += x; by += y; c0++; }
  return c0 ? { x: bx / c0, y: by / c0 } : j;
}

/** 揺れる骨がつながっているとき（しっぽ → しっぽの先）の、一番根もとの揺れる骨。揺れない骨なら null。 */
export function swayTop(bone: string): string | null {
  let top: string | null = null;
  for (let b = boneDef(bone); b?.sway; b = b.parent ? boneDef(b.parent) : null) top = b.id;
  return top;
}

/**
 * 1 本の鎖として付いて行く相手のスロット。無ければ null。
 * 同じ揺れる骨に付く飾り（リボンなど）と、しっぽの先のように揺れる骨の先に付くパーツが、根もとの絵の鎖に付いて行く。
 */
export function followSlot(c: RigCharacter, def: SlotDef): SlotDef | null {
  if (c.deform?.slots[def.id]?.mode) return null;
  const lead = leadSlot(c, def);
  return lead && modeOf(c, lead) === 'soft' ? lead : null;
}
/** 同じ揺れる骨のつながりの、根もとの絵のスロット（出している物）。自分が根もと・無ければ null。 */
export function leadSlot(c: RigCharacter, def: SlotDef): SlotDef | null {
  const top = swayTop(def.bone);
  if (!top || (!def.custom && top === def.bone)) return null;
  const main = allSlots(c).find((s) => !s.custom && s.bone === top);
  return main && (c.slots[main.id]?.variants.length ?? 0) > 0 && c.slots[main.id].active >= 0 ? main : null;
}
