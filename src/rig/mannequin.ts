// サンプルの素体（コードで描く人形）。関節どうしを結ぶカプセル・楕円・台形を、単色 + 濃い色の線 2 px で描く。
// 距離関数で塗る（アンチエイリアスは縁の 1 画素）。人形の絵は全部 template.joints だけから決まる。
import { isAnimal, unitOf } from './family.ts';
import { solve } from './skeleton.ts';
import { renderFrame } from './raster.ts';
import { HUMANOID_SLOTS } from './types.ts';
import { animalArt, animalSkins } from './mannequin-animal.ts';
import { capsule, clip, dark, ellipse, paint, stroke, trap, tri } from './mannequin-shapes.ts';
import type { Rgb, Shape } from './mannequin-shapes.ts';
import type { RGBAImage } from '../core/types.ts';
import type { Attachment, RigCharacter, RigTemplate, Skin, SlotContent, Vec2 } from './types.ts';

const SKIN: Rgb = [255, 224, 200];
const SKIN_LINE: Rgb = [140, 90, 70];
const HAIR: Rgb = [150, 100, 60];
const HAIR_LINE: Rgb = [85, 55, 30];
const SHIRT: Rgb = [90, 140, 215];
const SHIRT_LINE: Rgb = [40, 70, 130];
const SHIRT2: Rgb = [215, 100, 110];
const SHIRT2_LINE: Rgb = [130, 45, 55];
const PANTS: Rgb = [85, 95, 150];
const PANTS_LINE: Rgb = [45, 50, 95];
const SHOE: Rgb = [130, 90, 70];
const SHOE_LINE: Rgb = [70, 45, 35];
const INK: Rgb = [60, 40, 45];
const IRIS: Rgb = [70, 120, 190];
const LIP: Rgb = [185, 80, 85];

// ---- 人形の形 -----------------------------------------------------------------------------
interface Geo {
  /** 斜め（右を向く）。顔の部品は中心 fx（頭の中心より右）を基準に置く。 */
  quarter: boolean; fx: number;
  J: Record<string, Vec2>;
  side: boolean;
  chibi: boolean;
  u: number;
  hx: number; cyH: number; rx: number; ry: number;
  eyeW: number;
  armR: number; foreR: number; handR: number; thighR: number; shinR: number; neckR: number;
  shoulderHalf: number; waistHalf: number;
}

function geometry(t: RigTemplate): Geo {
  const J = t.joints;
  const side = t.view === 'side';
  const u = unitOf(J);
  const top = J.hairFront.y - 6;
  const bottom = J.head.y + 3;
  const ry = (bottom - top) / 2;
  const chibi = (bottom - top) / Math.max(1, J.root.y - top) > 0.28;
  const rx = ry * (chibi ? 1.0 : 0.82);
  const quarter = t.view === 'quarter';
  const hx = side ? J.eyeR.x - 0.45 * rx : J.head.x;
  const fx = quarter ? (J.eyeL.x + J.eyeR.x) / 2 : hx;
  const f = (std: number, ch: number): number => u * (chibi ? ch : std);
  const eyeW = side ? ry * 0.2 : Math.abs(J.eyeR.x - J.eyeL.x) * (chibi ? 0.27 : 0.3);
  const armR = f(0.062, 0.13);
  const shoulderHalf = side ? f(0.17, 0.2) : Math.abs(J.armUpperR.x - J.armUpperL.x) / 2 + armR * 0.9;
  return {
    J, side, quarter, fx, chibi, u, hx, cyH: (top + bottom) / 2, rx, ry, eyeW,
    armR, foreR: f(0.05, 0.11), handR: f(0.045, 0.1), thighR: f(0.095, 0.19), shinR: f(0.068, 0.15), neckR: f(0.075, 0.19),
    shoulderHalf, waistHalf: side ? f(0.15, 0.18) : shoulderHalf * (chibi ? 0.8 : 0.66),
  };
}

type SlotBuilder = (g: Geo, variant: number) => Shape[];

function darker(g: Geo, id: string): number { return (g.side && id.endsWith('L')) || (g.quarter && id.endsWith('R')) ? 0.8 : 1; }

function limbUpper(id: 'arm' | 'leg', lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const a = id === 'arm' ? g.J['armUpper' + lr] : g.J['legUpper' + lr];
    const b = id === 'arm' ? g.J['armLower' + lr] : g.J['legLower' + lr];
    const k = darker(g, lr);
    const fill = id === 'arm' ? SHIRT : PANTS; const line = id === 'arm' ? SHIRT_LINE : PANTS_LINE;
    const r1 = id === 'arm' ? g.armR : g.thighR; const r2 = id === 'arm' ? g.foreR * 1.1 : g.shinR * 1.1;
    return [capsule(a.x, a.y, b.x, b.y, r1, r2, dark(fill, k), dark(line, k))];
  };
}
function limbLower(id: 'arm' | 'leg', lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const a = id === 'arm' ? g.J['armLower' + lr] : g.J['legLower' + lr];
    const b = id === 'arm' ? g.J['hand' + lr] : g.J['foot' + lr];
    const k = darker(g, lr);
    const fill = id === 'arm' ? SKIN : PANTS; const line = id === 'arm' ? SKIN_LINE : PANTS_LINE;
    const r1 = id === 'arm' ? g.foreR * 1.1 : g.shinR * 1.1; const r2 = id === 'arm' ? g.handR * 0.9 : g.shinR * 0.8;
    return [capsule(a.x, a.y, b.x, b.y, r1, r2, dark(fill, k), dark(line, k))];
  };
}
function hand(lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const w = g.J['hand' + lr]; const e = g.J['armLower' + lr];
    const dx = w.x - e.x; const dy = w.y - e.y; const L = Math.hypot(dx, dy) || 1;
    const len = g.u * (g.chibi ? 0.3 : 0.22);
    const k = darker(g, lr);
    return [capsule(w.x, w.y, w.x + (dx / L) * len, w.y + (dy / L) * len, g.handR * 0.95, g.handR * 0.8, dark(SKIN, k), dark(SKIN_LINE, k))];
  };
}
function foot(lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const a = g.J['foot' + lr]; const ground = g.J.root.y;
    const k = darker(g, lr);
    const topY = a.y - (g.chibi ? 8 : 12);
    const cy = (topY + ground) / 2; const ry = (ground - topY) / 2;
    if (g.side) {
      const len = g.u * (g.chibi ? 0.55 : 0.33);
      return [ellipse(a.x + len * 0.3, cy, len * 0.6, ry, dark(SHOE, k), dark(SHOE_LINE, k))];
    }
    if (g.quarter) {
      // 斜め: つま先は右前。奥の足は、足首が高い分だけ地面も高く見せる
      const lift = lr === 'R' ? Math.max(0, g.J.footL.y - a.y) : 0;
      const w = g.shinR * (g.chibi ? 1.7 : 2.1);
      return [ellipse(a.x + w * 0.35, cy - lift / 2, w, Math.max(4, ry - lift / 2), dark(SHOE, k), dark(SHOE_LINE, k))];
    }
    return [ellipse(a.x + (lr === 'L' ? -2 : 2), cy, g.shinR * 1.4 + 2, ry, SHOE, SHOE_LINE)];
  };
}

const bodyShape = (alt: boolean): SlotBuilder => (g) => {
  const J = g.J;
  const yTop = Math.min(J.neck.y - (g.chibi ? 4 : 6), J.armUpperL.y - g.armR);
  const cx = J.chest.x + (g.side ? 3 : 0);
  return [trap(cx, yTop, J.hip.y + 6, g.shoulderHalf, g.waistHalf + 4, g.chibi ? 10 : 16, alt ? SHIRT2 : SHIRT, alt ? SHIRT2_LINE : SHIRT_LINE)];
};

const BUILDERS: Record<string, SlotBuilder> = {
  hairBack: (g) => {
    const J = g.J;
    if (g.side) {
      return [
        ellipse(g.hx - g.rx * 0.55, g.cyH - g.ry * 0.02, g.rx * 0.95, g.ry * 1.05, HAIR, HAIR_LINE),
        trap(g.hx - g.rx * 0.7, g.cyH, J.neck.y + (g.chibi ? 10 : 70), g.rx * 0.5, g.rx * 0.38, 12, HAIR, HAIR_LINE),
      ];
    }
    return [
      ellipse(g.hx, g.cyH - g.ry * 0.05, g.rx * 1.25, g.ry * 1.16, HAIR, HAIR_LINE),
      trap(g.hx, g.cyH, J.neck.y + (g.chibi ? 12 : 72), g.rx * 1.22, g.rx * 1.0, 14, HAIR, HAIR_LINE),
    ];
  },
  neck: (g) => [capsule(g.J.head.x, g.J.head.y - g.ry * 0.1, g.J.neck.x, g.J.neck.y + (g.chibi ? 6 : 14), g.neckR, g.neckR * 1.1, SKIN, SKIN_LINE)],
  hips: (g) => {
    const J = g.J;
    const yBot = J.legUpperL.y + (g.chibi ? 12 : 30);
    const half = g.side ? g.u * 0.2 : Math.abs(J.legUpperR.x - J.legUpperL.x) / 2 + g.thighR * 0.95;
    return [trap(J.hip.x + (g.side ? 3 : 0), J.hip.y - (g.chibi ? 24 : 40), yBot, g.waistHalf, half, g.chibi ? 8 : 12, PANTS, PANTS_LINE)];
  },
  head: (g) => [ellipse(g.hx, g.cyH, g.rx, g.ry, SKIN, SKIN_LINE)],
  face: (g) => {
    const J = g.J; const cy = J.eyeR.y + g.ry * 0.3;
    const pink: Rgb = [255, 160, 160];
    const rr = g.eyeW * 0.6;
    if (g.side) return [ellipse(J.eyeR.x - g.eyeW * 0.4, cy, rr, rr * 0.65, pink, null, 0.6)];
    if (g.quarter) return [ellipse(J.eyeL.x - g.eyeW * 0.2, cy, rr, rr * 0.65, pink, null, 0.6), ellipse(J.eyeR.x + g.eyeW * 0.1, cy, rr * 0.7, rr * 0.6, pink, null, 0.6)];
    return [ellipse(J.eyeL.x - g.eyeW * 0.2, cy, rr, rr * 0.65, pink, null, 0.6), ellipse(J.eyeR.x + g.eyeW * 0.2, cy, rr, rr * 0.65, pink, null, 0.6)];
  },
  mouth: (g, v) => {
    const m = g.J.mouth; const w = g.eyeW * (g.side ? 0.9 : 0.7);
    if (v === 1) {
      return [ellipse(m.x, m.y + w * 0.2, w * 0.7, w * 0.65, [150, 50, 60], INK), ellipse(m.x, m.y + w * 0.55, w * 0.38, w * 0.22, [235, 120, 130], null)];
    }
    return stroke([[m.x - w, m.y - 1], [m.x - w * 0.4, m.y + w * 0.3], [m.x + w * 0.4, m.y + w * 0.3], [m.x + w, m.y - 1]], 1.8, LIP);
  },
  hairFront: (g, v) => {
    const J = g.J;
    const short = v === 1;
    const yb = J.eyeR.y - g.ry * (short ? 0.52 : 0.3);
    const tip = yb + g.ry * (short ? 0.12 : 0.24);
    const cx = g.side ? g.hx - g.rx * 0.1 : g.hx;
    const part = g.quarter ? g.hx + (g.fx - g.hx) * 0.8 : g.hx; // 前髪の分け目
    const cap = clip(ellipse(cx, g.cyH - g.ry * 0.04, g.rx * 1.06, g.ry * 1.05, HAIR, HAIR_LINE), (_x, y) => y - yb);
    const out: Shape[] = [cap];
    const span = g.rx * 0.5;
    const xs = g.side ? [g.hx - span * 0.3, g.hx + span * 0.6, g.hx + span * 1.3] : g.quarter ? [part - span * 1.25, part - span * 0.1, part + span * 0.75] : [g.hx - span, g.hx, g.hx + span];
    const half = g.rx * 0.3;
    for (let i = 0; i < xs.length; i++) {
      const lean = g.side ? span * 0.15 : (i - 1) * span * 0.15;
      out.push(tri([xs[i] - half, yb - 3], [xs[i] + half, yb - 3], [xs[i] + lean, i === 1 ? tip : tip - g.ry * 0.05], HAIR, HAIR_LINE));
    }
    return out;
  },
};

function eyeBuilder(lr: 'L' | 'R'): SlotBuilder {
  return (g, v) => {
    const e = g.J['eye' + lr]; const w = g.eyeW * (g.side ? 0.8 : g.quarter ? (lr === 'R' ? 0.92 : 1.12) : 1);
    if (v === 1) {
      return stroke([[e.x - w, e.y - 1], [e.x - w * 0.5, e.y + w * 0.35], [e.x + w * 0.5, e.y + w * 0.35], [e.x + w, e.y - 1]], 2.2, INK);
    }
    const shift = g.side ? w * 0.3 : g.quarter ? w * 0.16 : 0;
    return [
      ellipse(e.x, e.y, w, w * 1.15, [255, 255, 255], INK),
      ellipse(e.x + shift, e.y + w * 0.1, w * 0.62, w * 0.75, IRIS, null),
      ellipse(e.x + shift, e.y + w * 0.1, w * 0.3, w * 0.4, INK, null),
      ellipse(e.x + shift - w * 0.2, e.y - w * 0.25, w * 0.15, w * 0.15, [255, 255, 255], null),
    ];
  };
}
function browBuilder(lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const b = g.J['brow' + lr]; const w = g.eyeW * 0.9;
    // 斜めの SD の奥（右）の眉は、短くして内側へ寄せる（顔の端まで描くと、前髪の右の端から横へはみ出して、短い太い線に見える）
    if (g.quarter && g.chibi && lr === 'R') return [capsule(b.x - w * 1.37, b.y - 1.6, b.x - w * 0.08, b.y + 0.4, 3, 3, HAIR_LINE, null)];
    const outer = g.side ? 0 : lr === 'L' ? 2 : 2;
    const l = g.side || lr === 'L' ? [b.x - w, b.y + outer] : [b.x - w, b.y - 1];
    const r = g.side || lr === 'L' ? [b.x + w, b.y - 1] : [b.x + w, b.y + outer];
    return [capsule(l[0], l[1], r[0], r[1], g.chibi ? 3 : 2.4, g.chibi ? 3 : 2.4, HAIR_LINE, null)];
  };
}
function hairSide(lr: 'L' | 'R'): SlotBuilder {
  return (g) => {
    const s = lr === 'L' ? -1 : 1;
    if (g.side) return [capsule(g.hx - g.rx * 0.35, g.cyH - g.ry * 0.25, g.hx - g.rx * 0.4, g.cyH + g.ry * 0.45, g.rx * 0.17, g.rx * 0.12, HAIR, HAIR_LINE)];
    // 斜めの SD は顔の部品が右へ寄るので、奥（右）の横髪を頭の外へ逃がして細くする（目にかぶせない）
    if (g.quarter && g.chibi && lr === 'R') {
      return [capsule(g.hx + g.rx * 1.1, g.cyH - g.ry * 0.2, g.hx + g.rx * 1.06, g.cyH + g.ry * 0.78, g.rx * 0.11, g.rx * 0.07, HAIR, HAIR_LINE)];
    }
    return [capsule(g.hx + s * g.rx * 0.98, g.cyH - g.ry * 0.2, g.hx + s * g.rx * 0.95, g.cyH + g.ry * 0.78, g.rx * 0.16, g.rx * 0.1, HAIR, HAIR_LINE)];
  };
}

for (const lr of ['L', 'R'] as const) {
  BUILDERS['armUpper' + lr] = limbUpper('arm', lr);
  BUILDERS['armLower' + lr] = limbLower('arm', lr);
  BUILDERS['hand' + lr] = hand(lr);
  BUILDERS['legUpper' + lr] = limbUpper('leg', lr);
  BUILDERS['legLower' + lr] = limbLower('leg', lr);
  BUILDERS['foot' + lr] = foot(lr);
  BUILDERS['eye' + lr] = eyeBuilder(lr);
  BUILDERS['brow' + lr] = browBuilder(lr);
  BUILDERS['hairSide' + lr] = hairSide(lr);
}
BUILDERS.body = bodyShape(false);

/** 横向きで入れない物（奥の目と眉と横髪）。 */
const SIDE_SKIP = new Set(['eyeL', 'browL', 'hairSideL']);
/** 変化のあるスロットのバリエーション名。 */
const VARIANT_NAMES: Record<string, string[]> = {
  eyeL: ['基本', '閉じ目'], eyeR: ['基本', '閉じ目'], mouth: ['基本', '開き'], hairFront: ['基本', 'ショート'], body: ['基本', '色違い'],
};

/** 人形が持つスロットの id。 */
export function mannequinSlots(t: RigTemplate): string[] {
  if (isAnimal(t)) { const have = new Set(animalArt(t).map((a) => a.slot)); return HUMANOID_SLOTS.filter((s) => have.has(s.id)).map((s) => s.id); }
  return HUMANOID_SLOTS.filter((s) => BUILDERS[s.id] && !(t.view === 'side' && SIDE_SKIP.has(s.id))).map((s) => s.id);
}

/** 動物の素体の人形。スロットの並び（絵の id の順）は標準のスロットの順。 */
function buildAnimal(t: RigTemplate, withVariants: boolean): RigCharacter {
  const art = new Map(animalArt(t).map((a) => [a.slot, a.variants] as const));
  const slots: Record<string, SlotContent> = {};
  let n = 1;
  for (const def of HUMANOID_SLOTS) {
    const list = art.get(def.id);
    if (!list) continue;
    const variants: Attachment[] = [];
    for (const v of withVariants ? list : list.slice(0, 1)) {
      const p = paint(v.shapes);
      if (p) variants.push({ id: `a${n++}`, name: v.name, image: p.image, x: p.x, y: p.y });
    }
    if (variants.length) slots[def.id] = { variants, active: 0 };
  }
  const skins: Skin[] = [];
  if (withVariants) {
    // どのスキンも同じスロットを選ぶ（着替えたときに前のスキンの物が残らない）
    const specs = animalSkins(t);
    const touched = [...new Set(specs.flatMap((s) => Object.keys(s.pick)))].filter((s) => slots[s]);
    specs.forEach((spec, i) => {
      const pick: Record<string, string | null> = {};
      for (const s of touched) {
        const want = spec.pick[s];
        pick[s] = want === null ? null : (slots[s].variants.find((v) => v.name === want) ?? slots[s].variants[0]).id;
      }
      skins.push({ id: `skin${i + 1}`, name: spec.name, pick });
    });
  }
  const joints: Record<string, Vec2> = {};
  for (const [k, v] of Object.entries(t.joints)) joints[k] = { x: v.x, y: v.y };
  return {
    version: 1, name: '人形', family: t.family, templateId: t.id, view: t.view, width: t.width, height: t.height,
    joints, slots, customSlots: [], z: {}, skins, loose: [], poseMatch: 1, nextId: n,
  };
}

export function buildMannequin(t: RigTemplate, opt?: { variants?: boolean }): RigCharacter {
  const withVariants = opt?.variants ?? true;
  if (isAnimal(t)) return buildAnimal(t, withVariants);
  const g = geometry(t);
  const slots: Record<string, SlotContent> = {};
  let n = 1;
  const ids: Record<string, string[]> = {};
  for (const slot of mannequinSlots(t)) {
    const names = withVariants && VARIANT_NAMES[slot] ? VARIANT_NAMES[slot] : ['基本'];
    const variants: Attachment[] = [];
    for (let v = 0; v < names.length; v++) {
      const shapes = slot === 'body' && v === 1 ? bodyShape(true)(g, 1) : BUILDERS[slot](g, v);
      const p = paint(shapes);
      if (!p) continue;
      variants.push({ id: `a${n++}`, name: names[v], image: p.image, x: p.x, y: p.y });
    }
    if (variants.length) { slots[slot] = { variants, active: 0 }; ids[slot] = variants.map((v) => v.id); }
  }
  const skins: Skin[] = [];
  if (withVariants) {
    const common: Record<string, string> = {};
    for (const s of Object.keys(VARIANT_NAMES)) if (ids[s]) common[s] = ids[s][0];
    const alt: Record<string, string> = { ...common };
    if (ids.body?.[1]) alt.body = ids.body[1];
    if (ids.hairFront?.[1]) alt.hairFront = ids.hairFront[1];
    skins.push({ id: 'skin1', name: '基本', pick: common }, { id: 'skin2', name: '色違い', pick: alt });
  }
  const joints: Record<string, Vec2> = {};
  for (const [k, v] of Object.entries(t.joints)) joints[k] = { x: v.x, y: v.y };
  return {
    version: 1, name: '人形', family: t.family, templateId: t.id, view: t.view, width: t.width, height: t.height,
    joints, slots, customSlots: [], z: {}, skins, loose: [], poseMatch: 1, nextId: n,
  };
}

/** 人形を 1 枚にした薄い絵（テンプレート PSD のガイド）。 */
export function guideImage(t: RigTemplate): RGBAImage {
  const c = buildMannequin(t, { variants: false });
  const img = renderFrame(solve(c, t, null).items, { x: 0, y: 0, w: t.width, h: t.height });
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.round(d[i] * 0.55 + 255 * 0.45);
    d[i + 1] = Math.round(d[i + 1] * 0.55 + 255 * 0.45);
    d[i + 2] = Math.round(d[i + 2] * 0.55 + 255 * 0.45);
  }
  return img;
}
