// 動物の素体の人形（獣人 = 正面・斜め・横向き／四足 = 横向き）。形は全部 template.joints だけから決まる。
// 特定の動物やキャラクターには似せない、耳としっぽを着せ替えられる汎用の人形。形の道具は mannequin-shapes.ts。
import { unitOf } from './family.ts';
import { blob, capsule, dark, ellipse, inside, polygon, stroke, trap, tube, union } from './mannequin-shapes.ts';
import type { Rgb, Shape } from './mannequin-shapes.ts';
import type { RigTemplate, Vec2 } from './types.ts';

type P = readonly [number, number];
type LR = 'L' | 'R';

const FUR: Rgb = [226, 176, 128];
const LIGHT: Rgb = [252, 238, 220];
const LINE: Rgb = [112, 74, 52];
const INNER: Rgb = [238, 172, 162];
const NOSE: Rgb = [70, 48, 50];
const INK: Rgb = [60, 40, 45];
const IRIS: Rgb = [196, 140, 50];
const WHITE: Rgb = [255, 255, 255];
const MOUTH_IN: Rgb = [150, 50, 60];
const TONGUE: Rgb = [236, 128, 134];
const SHIRT: Rgb = [90, 140, 215];
const SHIRT_LINE: Rgb = [40, 70, 130];
const PANTS: Rgb = [85, 95, 150];
const PANTS_LINE: Rgb = [45, 50, 95];
const SUIT: Rgb = [66, 68, 84];
const SUIT_LINE: Rgb = [28, 29, 40];
const TIE: Rgb = [176, 52, 60];

/** スロット 1 つぶんの絵（バリエーションの名前と形）。先頭が基本。 */
export interface SlotArt { slot: string; variants: { name: string; shapes: Shape[] }[] }
/** スキン: スロット → バリエーションの名前（null = 出さない）。書いていないスロットは基本。 */
export interface SkinSpec { name: string; pick: Record<string, string | null> }

interface G {
  J: Record<string, Vec2>;
  view: 'front' | 'quarter' | 'side';
  chibi: boolean;
  u: number;
  /** 頭（耳を除く）の中心と半径。 */
  cx: number; cy: number; rx: number; ry: number;
}

const ovalOf = (cx: number, cy: number, rx: number, ry: number, squash = 0.9): P[] => {
  // 少し四角い楕円（ほおの張った頭）
  const k = 0.72 / squash * 0.98;
  return [[cx, cy - ry], [cx + rx * k, cy - ry * 0.72], [cx + rx, cy], [cx + rx * k, cy + ry * 0.74], [cx, cy + ry], [cx - rx * k, cy + ry * 0.74], [cx - rx, cy], [cx - rx * k, cy - ry * 0.72]];
};
/** 奥の腕・脚は少し暗く。横向きと四足は L、斜めは R が奥。 */
const shade = (g: G, lr: LR): number => (g.view === 'side' ? (lr === 'L' ? 0.82 : 1) : g.view === 'quarter' ? (lr === 'R' ? 0.86 : 1) : 1);
const tint = (c: Rgb, k: number): Rgb => (k === 1 ? c : dark(c, k));

function headGeo(t: RigTemplate): G {
  const J = t.joints;
  const top = J.hairFront.y;
  const chibi = (J.head.y + 6 - top) / Math.max(1, J.root.y - top) > 0.34;
  const bottom = J.head.y + (chibi ? 12 : 6);
  const ry = (bottom - top) / 2;
  const rx = ry * (t.view === 'front' ? 1.12 : 1.06);
  return { J, view: t.view, chibi, u: unitOf(J), cx: t.view === 'front' ? J.head.x : J.hairFront.x, cy: (top + bottom) / 2, rx, ry };
}

// ---- 顔 -------------------------------------------------------------------------------------

/** 目（人の人形と同じ作り・少し縦長）。w = 半幅。 */
function eye(e: Vec2, w: number, look: number, closed: boolean, narrow = 1): Shape[] {
  if (closed) return stroke([[e.x - w * narrow, e.y - 1], [e.x - w * 0.5 * narrow, e.y + w * 0.4], [e.x + w * 0.5 * narrow, e.y + w * 0.4], [e.x + w * narrow, e.y - 1]], Math.max(1.8, w * 0.16), INK);
  const x = e.x + look * w;
  return [
    ellipse(e.x, e.y, w * narrow, w * 1.12, WHITE, INK),
    ellipse(x, e.y + w * 0.08, w * 0.62 * narrow, w * 0.78, IRIS, null),
    ellipse(x, e.y + w * 0.08, w * 0.3 * narrow, w * 0.46, INK, null),
    ellipse(x - w * 0.2, e.y - w * 0.28, w * 0.17, w * 0.17, WHITE, null),
  ];
}
function brow(b: Vec2, w: number, lr: LR, flat: boolean): Shape[] {
  const o = flat ? 0 : Math.max(1.2, w * 0.09);
  const y0 = lr === 'L' ? b.y - o : b.y + o * 0.6; const y1 = lr === 'L' ? b.y + o * 0.6 : b.y - o; // 外を上げ・内を下げて、落ち着いた顔に
  return [capsule(b.x - w, y0, b.x + w, y1, Math.max(2.4, w * 0.2), Math.max(2.4, w * 0.2), LINE, null)];
}

/** 耳。base = 耳の関節・dir = 外へ傾く角度（度・正 = 画面の右）・s = 大きさ・inner = 内側を見せる向き（0 = 正面）。 */
function ear(kind: 'とがり耳' | '丸耳' | '長耳', base: Vec2, dir: number, s: number, k: number, squeeze = 1): Shape[] {
  const a = (dir * Math.PI) / 180;
  const at = (x: number, y: number): P => {
    const X = x * s * squeeze; const Y = y * s;
    return [base.x + X * Math.cos(a) - Y * Math.sin(a), base.y + X * Math.sin(a) + Y * Math.cos(a)];
  };
  const fur = tint(FUR, k); const line = tint(LINE, k); const inn = tint(INNER, k);
  const sh = (pts: P[]): P[] => pts.map((p) => at(p[0], p[1]));
  if (kind === 'とがり耳') {
    return [
      blob(sh([[-0.5, 0.34], [-0.44, -0.3], [-0.14, -0.98], [0, -1.12], [0.14, -0.98], [0.44, -0.3], [0.5, 0.34], [0, 0.42]]), fur, line),
      blob(sh([[-0.26, 0.2], [-0.23, -0.26], [-0.05, -0.76], [0.05, -0.76], [0.23, -0.26], [0.26, 0.2]]), inn, null),
    ];
  }
  if (kind === '丸耳') {
    return [
      blob(sh([[-0.42, 0.3], [-0.58, -0.22], [-0.36, -0.64], [0, -0.78], [0.36, -0.64], [0.58, -0.22], [0.42, 0.3], [0, 0.4]]), fur, line),
      blob(sh([[-0.24, 0.12], [-0.33, -0.2], [-0.2, -0.45], [0, -0.52], [0.2, -0.45], [0.33, -0.2], [0.24, 0.12]]), inn, null),
    ];
  }
  return [
    blob(sh([[-0.3, 0.34], [-0.36, -0.5], [-0.32, -1.5], [0, -1.95], [0.32, -1.5], [0.36, -0.5], [0.3, 0.34], [0, 0.42]]), fur, line),
    blob(sh([[-0.14, 0.05], [-0.18, -0.5], [-0.15, -1.35], [0, -1.6], [0.15, -1.35], [0.18, -0.5], [0.14, 0.05]]), inn, null),
  ];
}
const EAR_KINDS = ['とがり耳', '丸耳', '長耳'] as const;

/** しっぽ。3 本の関節（付け根・中・先）と、先の先の点から、3 枚に分けて描く。rs = 付け根・中・先・先端の半径。 */
function tailArt(g: G, end: P, rs: readonly [number, number, number, number], ball: P): SlotArt[] {
  const { J } = g;
  const a = J.tail; const b = J.tailMid; const c = J.tailTip;
  const e = { x: end[0], y: end[1] };
  // 4 点（付け根・中・先・先端）を通るなめらかな線。i 番目の区間の u（0〜1）の点
  const pts = [a, b, c, e];
  const on = (i: number, u: number): P => {
    const p0 = pts[Math.max(0, i - 1)]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[Math.min(3, i + 2)];
    const h = (q0: number, q1: number, q2: number, q3: number): number => 0.5 * (2 * q1 + (q2 - q0) * u + (2 * q0 - 5 * q1 + 4 * q2 - q3) * u * u + (3 * q1 - q0 - 3 * q2 + q3) * u ** 3);
    return [h(p0.x, p1.x, p2.x, p3.x), h(p0.y, p1.y, p2.y, p3.y)];
  };
  const thin = rs.map((r) => r * 0.42) as unknown as readonly [number, number, number, number];
  // 節ごとの形は、隣の節の関節まで丸く重ねる（曲げても隙間が開かない）
  const seg = (r: readonly [number, number, number, number], light: boolean): [Shape[], Shape[], Shape[]] => {
    const N = 7;
    const part = (i: number): Shape => tube(Array.from({ length: N + 1 }, (_, k): [number, number, number] => {
      const u = k / N; const p = on(i, u);
      // 太さはなめらかに。先の節は丸くふくらんでからしぼむ
      const w = i === 2 ? r[2] + (r[3] - r[2]) * u ** 2.2 : r[i] + (r[i + 1] - r[i]) * u * u * (3 - 2 * u);
      return [p[0], p[1], w];
    }), FUR, LINE);
    const tipShape = part(2);
    const dx = e.x - c.x; const dy = e.y - c.y; const L = Math.hypot(dx, dy) || 1;
    return [
      [part(0)],
      [part(1)],
      light ? [tipShape, inside(tipShape, polygon([[e.x + dx / L * 90 - dy / L * 90, e.y + dy / L * 90 + dx / L * 90], [e.x + dx / L * 90 + dy / L * 90, e.y + dy / L * 90 - dx / L * 90],
        [c.x + dx * 0.45 + dy / L * 90, c.y + dy * 0.45 - dx / L * 90], [c.x + dx * 0.62, c.y + dy * 0.62], [c.x + dx * 0.45 - dy / L * 90, c.y + dy * 0.45 + dx / L * 90]], LIGHT, null))] : [tipShape],
    ];
  };
  const fluffy = seg(rs, true); const slim = seg(thin, false);
  const br = rs[1] * (g.chibi ? 1.0 : 1.15);
  return [
    { slot: 'tail', variants: [{ name: 'ふさふさ', shapes: fluffy[0] }, { name: '細い', shapes: slim[0] }, { name: '丸い', shapes: [ellipse(ball[0], ball[1], br, br * 0.95, LIGHT, LINE)] }] },
    { slot: 'tailMid', variants: [{ name: 'ふさふさ', shapes: fluffy[1] }, { name: '細い', shapes: slim[1] }] },
    { slot: 'tailTip', variants: [{ name: 'ふさふさ', shapes: fluffy[2] }, { name: '細い', shapes: slim[2] }] },
  ];
}

// ---- 獣人の体 ---------------------------------------------------------------------------------

/** 付け根 a → 先 b の太さの変わる手足 1 本。 */
const limb = (a: Vec2, b: Vec2, r1: number, r2: number, fill: Rgb, line: Rgb, k: number): Shape => capsule(a.x, a.y, b.x, b.y, r1, r2, tint(fill, k), tint(line, k));

function beastLimbs(g: G): SlotArt[] {
  const { J, u, chibi } = g;
  const f = (std: number, ch: number): number => u * (chibi ? ch : std);
  const armR = f(0.088, 0.14); const foreR = f(0.075, 0.12); const wristR = f(0.062, 0.1);
  const thighR = f(0.13, 0.2); const kneeR = f(0.1, 0.165); const ankleR = f(0.078, 0.14);
  const out: SlotArt[] = [];
  for (const lr of ['L', 'R'] as const) {
    const k = shade(g, lr);
    const s = lr === 'L' ? -1 : 1;
    const au = J['armUpper' + lr]; const al = J['armLower' + lr]; const h = J['hand' + lr];
    const lu = J['legUpper' + lr]; const ll = J['legLower' + lr]; const ft = J['foot' + lr];
    out.push({ slot: 'armUpper' + lr, variants: [
      { name: '基本', shapes: [limb(au, al, armR, foreR * 1.06, SHIRT, SHIRT_LINE, k)] },
      { name: 'スーツ', shapes: [limb(au, al, armR * 1.08, foreR * 1.16, SUIT, SUIT_LINE, k)] },
    ] });
    // 前腕: 基本は毛の腕・スーツは袖 + 白いカフス
    const dx = h.x - al.x; const dy = h.y - al.y; const L = Math.hypot(dx, dy) || 1; const ux = dx / L; const uy = dy / L;
    const sleeve = limb(al, { x: h.x - ux * wristR * 1.2, y: h.y - uy * wristR * 1.2 }, foreR * 1.16, wristR * 1.2, SUIT, SUIT_LINE, k);
    out.push({ slot: 'armLower' + lr, variants: [
      { name: '基本', shapes: [limb(al, h, foreR * 1.06, wristR, FUR, LINE, k)] },
      { name: 'スーツ', shapes: [limb({ x: h.x - ux * wristR, y: h.y - uy * wristR }, h, wristR * 1.12, wristR * 1.06, WHITE, SUIT_LINE, k), sleeve] },
    ] });
    // 手: 丸い手のひら + 親指 + 指の線
    const hl = f(0.155, 0.17); const hr = wristR * (chibi ? 1.18 : 1.3);
    const px = h.x + ux * hl; const py = h.y + uy * hl;
    const inward = g.view === 'side' ? 1 : -s;
    const nx = -uy; const ny = ux; // 腕に直角
    const side = Math.sign(nx * inward) || 1;
    const palm = union([capsule(h.x, h.y, px, py, wristR * 0.98, hr, tint(FUR, k), tint(LINE, k)),
      capsule(h.x + ux * hl * 0.45, h.y + uy * hl * 0.45, h.x + ux * hl * 0.85 + nx * side * hr * 1.15, h.y + uy * hl * 0.85 + ny * side * hr * 1.15, hr * 0.42, hr * 0.36, tint(FUR, k), tint(LINE, k))]);
    const lines: Shape[] = [];
    for (const q of [-0.3, 0.32]) lines.push(capsule(px + nx * hr * q + ux * hr * 0.38, py + ny * hr * q + uy * hr * 0.38, px + nx * hr * q * 1.15 + ux * hr * 0.86, py + ny * hr * q * 1.15 + uy * hr * 0.86, 1.1, 1.1, tint(LINE, k), null));
    out.push({ slot: 'hand' + lr, variants: [{ name: '基本', shapes: [palm, ...lines.map((l) => inside(palm, l, 0))] }] });

    out.push({ slot: 'legUpper' + lr, variants: [
      { name: '基本', shapes: [limb(lu, ll, thighR, kneeR, PANTS, PANTS_LINE, k)] },
      { name: 'スーツ', shapes: [limb(lu, ll, thighR, kneeR, SUIT, SUIT_LINE, k)] },
    ] });
    out.push({ slot: 'legLower' + lr, variants: [
      { name: '基本', shapes: [limb(ll, ft, kneeR, ankleR, PANTS, PANTS_LINE, k)] },
      { name: 'スーツ', shapes: [limb(ll, ft, kneeR, ankleR * 1.05, SUIT, SUIT_LINE, k)] },
    ] });
    // 足: 大きめの足先 + 指の線
    const ground = J.root.y - (g.view === 'quarter' && lr === 'R' ? (ft.y < J['footL'].y ? J['footL'].y - ft.y : 0) : 0);
    const top = ft.y - ankleR * 0.55; const cy = (top + ground) / 2; const ry = (ground - top) / 2;
    const toe = (x: number, y0: number, y1: number): Shape => capsule(x, y0, x, y1, 1.1, 1.1, tint(LINE, k), null);
    if (g.view === 'front') {
      const w = ankleR * 1.5; const cx = ft.x + s * ankleR * 0.12;
      const paw = blob([[cx - w * 0.62, top + ry * 0.5], [cx, top], [cx + w * 0.62, top + ry * 0.5], [cx + w * 1.02, cy + ry * 0.45], [cx + w * 0.78, ground - 1], [cx, ground], [cx - w * 0.78, ground - 1], [cx - w * 1.02, cy + ry * 0.45]], tint(FUR, k), tint(LINE, k));
      out.push({ slot: 'foot' + lr, variants: [{ name: '基本', shapes: [paw, toe(cx - w * 0.34, ground - ry * 0.75, ground - 3), toe(cx + w * 0.34, ground - ry * 0.75, ground - 3)] }] });
    } else {
      const w = (g.view === 'side' ? f(0.33, 0.4) : f(0.25, 0.32));
      const x0 = ft.x - ankleR * 1.05;
      const paw = blob([[x0, top + ry * 0.7], [ft.x - ankleR * 0.2, top], [ft.x + ankleR * 0.95, top + ry * 0.55], [x0 + w * 0.86, cy - ry * 0.02], [x0 + w * 1.08, cy + ry * 0.55], [x0 + w * 0.98, ground - 1], [x0 + w * 0.5, ground], [x0 + w * 0.05, ground - 1]], tint(FUR, k), tint(LINE, k));
      out.push({ slot: 'foot' + lr, variants: [{ name: '基本', shapes: [paw, toe(x0 + w * 0.86, cy + ry * 0.2, ground - 3), toe(x0 + w * 0.68, cy + ry * 0.3, ground - 3)] }] });
    }
  }
  return out;
}

function beastBody(g: G): SlotArt[] {
  const { J, u, chibi, view } = g;
  const f = (std: number, ch: number): number => u * (chibi ? ch : std);
  const armR = f(0.088, 0.14); const thighR = f(0.13, 0.2);
  const cxTop = view === 'side' ? J.neck.x : (J.armUpperL.x + J.armUpperR.x) / 2;
  const half = view === 'side' ? f(0.21, 0.27) : Math.abs(J.armUpperR.x - J.armUpperL.x) / 2 + armR * 0.75;
  const waist = view === 'side' ? f(0.2, 0.27) : half * (chibi ? 0.92 : 0.8);
  const yTop = J.armUpperL.y - armR * 1.02; const yBot = J.hip.y + f(0.05, 0.06);
  const cxBot = J.hip.x;
  const yMid = (yTop + yBot) / 2;
  const torso = (fill: Rgb, line: Rgb): Shape => (view === 'side'
    ? blob([[cxTop - half * 0.55, yTop], [cxTop + half * 0.5, yTop + 2], [cxTop + half * 1.02, yTop + (yBot - yTop) * 0.3], [cxBot + waist * 1.0, yMid + (yBot - yTop) * 0.2], [cxBot + waist * 0.86, yBot], [cxBot - waist * 0.86, yBot], [cxBot - waist * 0.92, yMid], [cxTop - half * 0.95, yTop + (yBot - yTop) * 0.2]], fill, line)
    : blob([[cxTop - half * 0.62, yTop], [cxTop + half * 0.62, yTop], [cxTop + half * 0.99, yTop + (yBot - yTop) * 0.16], [(cxTop + cxBot) / 2 + half * 0.93, yMid], [cxBot + waist, yBot - 4], [cxBot + waist * 0.7, yBot], [cxBot - waist * 0.7, yBot], [cxBot - waist, yBot - 4], [(cxTop + cxBot) / 2 - half * 0.93, yMid], [cxTop - half * 0.99, yTop + (yBot - yTop) * 0.16]], fill, line));
  const shirt = torso(SHIRT, SHIRT_LINE); const jacket = torso(SUIT, SUIT_LINE);
  // スーツ: 胸の開き（白いシャツ）・ネクタイ・えりとボタンの線。中心は向きで右へ寄せる
  const c = view === 'side' ? cxTop + half * 0.62 : view === 'quarter' ? cxTop + half * 0.3 : cxTop;
  const vw = half * (view === 'side' ? 0.34 : view === 'quarter' ? 0.36 : 0.42);
  const vy = yTop + (yBot - yTop) * 0.52; const tw = Math.max(4, u * 0.032);
  const vee = inside(jacket, polygon([[c - vw, yTop - 2], [c + vw, yTop - 2], [c, vy]], WHITE, null));
  const tie = inside(jacket, polygon([[c - tw * 0.8, yTop + 4], [c + tw * 0.8, yTop + 4], [c + tw * 0.6, yTop + tw * 2.2], [c + tw * 1.25, vy - tw * 2], [c, vy - 2], [c - tw * 1.25, vy - tw * 2], [c - tw * 0.6, yTop + tw * 2.2]], TIE, null));
  const lapel = [stroke([[c - vw, yTop], [c, vy], [c, yBot - 6]], 1.2, SUIT_LINE), stroke([[c + vw, yTop], [c, vy]], 1.2, SUIT_LINE)].flat().map((l) => inside(jacket, l, 1));
  const buttons = [0.35, 0.68].map((q) => inside(jacket, ellipse(c + tw * 0.9, vy + (yBot - vy) * q, 2.6, 2.6, [212, 190, 120], null)));
  // 首: 胸の毛が少し出る
  const neckR = f(0.12, 0.2);
  const out: SlotArt[] = [
    { slot: 'neck', variants: [{ name: '基本', shapes: [capsule(J.head.x, J.head.y - g.ry * 0.15, J.neck.x, J.neck.y + f(0.05, 0.05), neckR, neckR * 1.1, FUR, LINE)] }] },
    { slot: 'body', variants: [{ name: '基本', shapes: [shirt] }, { name: 'スーツ', shapes: [jacket, vee, tie, ...lapel, ...buttons] }] },
  ];
  const hyT = J.hip.y - f(0.08, 0.08); const hyB = J.legUpperL.y + thighR * 0.72;
  const hw = view === 'side' ? thighR * 1.16 : Math.abs(J.legUpperR.x - J.legUpperL.x) / 2 + thighR * 0.98;
  const hcx = view === 'side' ? J.hip.x : (J.legUpperL.x + J.legUpperR.x) / 2;
  out.push({ slot: 'hips', variants: [
    { name: '基本', shapes: [trap(hcx, hyT, hyB, waist * 0.94, hw, f(0.06, 0.07), PANTS, PANTS_LINE)] },
    { name: 'スーツ', shapes: [trap(hcx, hyT, hyB, waist * 0.94, hw, f(0.06, 0.07), SUIT, SUIT_LINE)] },
  ] });
  return out;
}

function beastHead(g: G): SlotArt[] {
  const { J, cx, cy, rx, ry, view } = g;
  const out: SlotArt[] = [];
  const add = (slot: string, ...variants: SlotArt['variants']): void => { out.push({ slot, variants }); };
  const base = (shapes: Shape[]): { name: string; shapes: Shape[] } => ({ name: '基本', shapes });
  const m = J.mouth;
  const es = ry * (g.chibi ? 0.72 : 0.76); // 耳の大きさ
  if (view === 'front') {
    const skull = blob([[cx, cy - ry], [cx + rx * 0.66, cy - ry * 0.74], [cx + rx * 0.98, cy - ry * 0.05], [cx + rx * 1.06, cy + ry * 0.38], [cx + rx * 0.58, cy + ry * 0.86], [cx, cy + ry], [cx - rx * 0.58, cy + ry * 0.86], [cx - rx * 1.06, cy + ry * 0.38], [cx - rx * 0.98, cy - ry * 0.05], [cx - rx * 0.66, cy - ry * 0.74]], FUR, LINE);
    add('head', base([skull]));
    // 顔の模様: ほおと眉間の明るい毛
    const cheek = (s: number): Shape => inside(skull, blob([[cx + s * rx * 0.2, cy + ry * 0.3], [cx + s * rx * 0.62, cy + ry * 0.12], [cx + s * rx * 1.02, cy + ry * 0.4], [cx + s * rx * 0.66, cy + ry * 0.96], [cx - s * rx * 0.12, cy + ry * 1.1], [cx - s * rx * 0.1, cy + ry * 0.5]], LIGHT, null));
    add('face', base([cheek(-1), cheek(1)]));
    const ew = Math.abs(J.eyeR.x - J.eyeL.x) * (g.chibi ? 0.23 : 0.22);
    for (const lr of ['L', 'R'] as const) {
      add('eye' + lr, base(eye(J['eye' + lr], ew, 0, false)), { name: '閉じ目', shapes: eye(J['eye' + lr], ew, 0, true) });
      add('brow' + lr, base(brow(J['brow' + lr], ew * 0.72, lr, false)));
      const s = lr === 'L' ? -1 : 1;
      add('animalEar' + lr, ...EAR_KINDS.map((k) => ({ name: k, shapes: ear(k, J['ear' + lr], s * (k === '長耳' ? 10 : k === '丸耳' ? 26 : 16), es, 1) })));
    }
    // マズル: 左右のふくらみ + 下あご（口を開くと下がる）
    const mw = rx * 0.4; const top = J.eyeL.y + (m.y - J.eyeL.y) * 0.34;
    const mz = blob([[cx - mw * 0.42, top + 2], [cx, top - 2], [cx + mw * 0.42, top + 2], [cx + mw * 0.98, m.y - mw * 0.24], [cx + mw * 0.86, m.y + mw * 0.24], [cx + mw * 0.36, m.y + mw * 0.34], [cx, m.y + mw * 0.16], [cx - mw * 0.36, m.y + mw * 0.34], [cx - mw * 0.86, m.y + mw * 0.24], [cx - mw * 0.98, m.y - mw * 0.24]], LIGHT, LINE);
    add('muzzle', base([mz]));
    const jawS = blob([[cx - mw * 0.62, m.y - mw * 0.1], [cx + mw * 0.62, m.y - mw * 0.1], [cx + mw * 0.56, m.y + mw * 0.42], [cx, m.y + mw * 0.68], [cx - mw * 0.56, m.y + mw * 0.42]], LIGHT, LINE);
    add('jaw', base([jawS]));
    const nw = mw * 0.32; const ny = top + mw * 0.24;
    add('nose', base([blob([[cx - nw, ny - nw * 0.5], [cx, ny - nw * 0.72], [cx + nw, ny - nw * 0.5], [cx + nw * 0.62, ny + nw * 0.36], [cx, ny + nw * 0.74], [cx - nw * 0.62, ny + nw * 0.36]], NOSE, null), ellipse(cx - nw * 0.34, ny - nw * 0.3, nw * 0.2, nw * 0.14, [150, 124, 126], null)]));
    const line = [...stroke([[cx, ny + nw * 0.6], [cx, m.y + mw * 0.1]], 1.5, LINE), ...stroke([[cx - mw * 0.56, m.y + mw * 0.06], [cx - mw * 0.3, m.y + mw * 0.27], [cx, m.y + mw * 0.1], [cx + mw * 0.3, m.y + mw * 0.27], [cx + mw * 0.56, m.y + mw * 0.06]], 1.7, LINE)];
    add('mouth', base(line), { name: '開き', shapes: [
      blob([[cx - mw * 0.46, m.y + mw * 0.18], [cx, m.y + mw * 0.1], [cx + mw * 0.46, m.y + mw * 0.18], [cx + mw * 0.36, m.y + mw * 0.58], [cx, m.y + mw * 0.76], [cx - mw * 0.36, m.y + mw * 0.58]], MOUTH_IN, INK),
      ellipse(cx, m.y + mw * 0.56, mw * 0.22, mw * 0.14, TONGUE, null), ...line] });
    return out;
  }

  // 斜め・横向き: 顔は右を向く。鼻先は nx。
  const q = view === 'quarter';
  const skull = blob(ovalOf(cx, cy, rx, ry), FUR, LINE);
  add('head', base([skull]));
  const nx = q ? m.x + rx * 0.3 : m.x + rx * 0.51; // 鼻の先（横向きの口の関節は、口の線の真ん中）
  const bridge = J.eyeR.y + (m.y - J.eyeR.y) * (q ? 0.36 : 0.32);
  const back = q ? m.x - rx * 0.46 : cx + rx * 0.42; // マズルの付け根
  const faceR = cx + rx;
  add('face', base([inside(skull, blob(q
    ? [[cx - rx * 0.42, cy + ry * 0.26], [cx + rx * 0.02, cy + ry * 0.2], [m.x, cy + ry * 0.1], [faceR, cy + ry * 0.4], [cx + rx * 0.4, cy + ry * 1.05], [cx - rx * 0.36, cy + ry * 0.96]]
    : [[cx + rx * 0.02, cy + ry * 0.38], [cx + rx * 0.4, cy + ry * 0.12], [faceR + 4, cy + ry * 0.08], [faceR, cy + ry * 0.8], [cx + rx * 0.3, cy + ry * 1.05], [cx - rx * 0.1, cy + ry * 0.92]], LIGHT, null))]));
  const mz = q
    ? blob([[back + rx * 0.16, bridge], [m.x + rx * 0.02, bridge - ry * 0.05], [nx - rx * 0.04, bridge + ry * 0.05], [nx + rx * 0.05, bridge + ry * 0.22], [nx - rx * 0.02, m.y + ry * 0.04], [m.x + rx * 0.06, m.y + ry * 0.1], [m.x - rx * 0.12, m.y + ry * 0.12], [back, m.y + ry * 0.02], [back - rx * 0.03, m.y - ry * 0.2]], LIGHT, LINE)
    : blob([[back, bridge - ry * 0.04], [(back + nx) / 2, bridge + ry * 0.04], [nx - rx * 0.06, bridge + ry * 0.1], [nx + rx * 0.02, bridge + ry * 0.24], [nx - rx * 0.05, m.y + ry * 0.02], [(back + nx) / 2, m.y + ry * 0.07], [back, m.y + ry * 0.1], [back - rx * 0.12, m.y - ry * 0.14]], LIGHT, LINE);
  add('muzzle', base([mz]));
  const jw = J.jaw;
  if (q) {
    add('jaw', base([blob([[back + rx * 0.06, m.y - ry * 0.02], [m.x + rx * 0.16, m.y - ry * 0.02], [nx - rx * 0.12, m.y + ry * 0.06], [m.x + rx * 0.1, m.y + ry * 0.26], [m.x - rx * 0.14, m.y + ry * 0.28], [back + rx * 0.04, m.y + ry * 0.14]], LIGHT, LINE)]));
  } else {
    add('jaw', base([
      blob([[jw.x - rx * 0.1, jw.y - ry * 0.12], [(jw.x + nx) / 2, m.y - ry * 0.06], [nx - rx * 0.14, m.y], [nx - rx * 0.12, m.y + ry * 0.12], [(jw.x + nx) / 2, m.y + ry * 0.24], [jw.x, jw.y + ry * 0.2], [jw.x - rx * 0.14, jw.y + ry * 0.06]], LIGHT, LINE),
      blob([[jw.x + (nx - jw.x) * 0.3, m.y - ry * 0.02], [(jw.x + nx) / 2, m.y - ry * 0.04], [nx - rx * 0.2, m.y + ry * 0.01], [nx - rx * 0.22, m.y + ry * 0.05], [(jw.x + nx) / 2, m.y + ry * 0.08], [jw.x + (nx - jw.x) * 0.3, m.y + ry * 0.05]], MOUTH_IN, null)]));
  }
  const nw = rx * (q ? 0.12 : 0.11);
  add('nose', base([blob([[nx - nw * 1.2, bridge + ry * 0.03], [nx - nw * 0.1, bridge], [nx + nw * 0.7, bridge + ry * 0.1], [nx + nw * 0.4, bridge + ry * 0.22], [nx - nw * 0.6, bridge + ry * 0.2]], NOSE, null), ellipse(nx - nw * 0.3, bridge + ry * 0.07, nw * 0.24, nw * 0.16, [150, 124, 126], null)]));
  if (q) {
    const line = [...stroke([[nx - rx * 0.04, bridge + ry * 0.2], [m.x + rx * 0.14, m.y + ry * 0.0]], 1.5, LINE), ...stroke([[m.x - rx * 0.26, m.y - ry * 0.04], [m.x - rx * 0.06, m.y + ry * 0.09], [m.x + rx * 0.14, m.y + ry * 0.01], [m.x + rx * 0.24, m.y + ry * 0.04]], 1.7, LINE)];
    add('mouth', base(line), { name: '開き', shapes: [
      blob([[m.x - rx * 0.2, m.y + ry * 0.04], [m.x + rx * 0.08, m.y + ry * 0.05], [m.x + rx * 0.22, m.y + ry * 0.05], [m.x + rx * 0.14, m.y + ry * 0.24], [m.x - rx * 0.02, m.y + ry * 0.31], [m.x - rx * 0.16, m.y + ry * 0.22]], MOUTH_IN, INK),
      ellipse(m.x, m.y + ry * 0.23, rx * 0.09, ry * 0.05, TONGUE, null), ...line] });
  } else {
    const line = stroke([[nx - rx * 0.05, m.y - ry * 0.02], [(jw.x + nx) / 2 + rx * 0.02, m.y + ry * 0.05], [jw.x + rx * 0.02, m.y - ry * 0.01], [jw.x - rx * 0.04, m.y - ry * 0.08]], 1.7, LINE);
    // 開き: 下あごの骨（回す）と一緒に使う。あごが動かなくても開いて見える分だけ描く
    add('mouth', base(line), { name: '開き', shapes: [
      blob([[jw.x + rx * 0.0, m.y - ry * 0.02], [(jw.x + nx) / 2, m.y + ry * 0.05], [nx - rx * 0.1, m.y + ry * 0.03], [nx - rx * 0.18, m.y + ry * 0.16], [(jw.x + nx) / 2, m.y + ry * 0.18], [jw.x + rx * 0.04, m.y + ry * 0.06]], MOUTH_IN, INK),
      ellipse((jw.x + nx) / 2 + rx * 0.02, m.y + ry * 0.14, rx * 0.12, ry * 0.035, TONGUE, null)] });
  }
  const ew = q ? Math.abs(J.eyeR.x - J.eyeL.x) * (g.chibi ? 0.25 : 0.24) : ry * (g.chibi ? 0.2 : 0.18);
  if (q) add('eyeL', base(eye(J.eyeL, ew, 0.16, false)), { name: '閉じ目', shapes: eye(J.eyeL, ew, 0.16, true) });
  const nr = q ? 0.78 : 0.86;
  add('eyeR', base(eye(J.eyeR, ew, 0.2, false, nr)), { name: '閉じ目', shapes: eye(J.eyeR, ew, 0.2, true, nr) });
  if (q) add('browL', base(brow(J.browL, ew * 0.72, 'L', false)));
  add('browR', base(brow(J.browR, ew * 0.62, 'R', true)));
  for (const lr of ['L', 'R'] as const) {
    const lean = q ? (lr === 'L' ? -14 : 12) : -8;
    const sq = q ? (lr === 'L' ? 0.95 : 0.74) : 0.8;
    add('animalEar' + lr, ...EAR_KINDS.map((kd) => ({ name: kd, shapes: ear(kd, J['ear' + lr], lean + (kd === '丸耳' && q ? Math.sign(lean) * 6 : kd === '長耳' && !q ? -8 : 0), es, shade(g, lr), sq) })));
  }
  return out;
}

function beastTail(g: G): SlotArt[] {
  const { J, u, chibi } = g;
  const r = u * (chibi ? 0.17 : 0.115);
  const a = J.tailMid; const b = J.tailTip;
  const dx = b.x - a.x; const dy = b.y - a.y;
  // 先は、中 → 先の向きから少し上へ曲げた所まで
  const L = Math.hypot(dx, dy) * 0.9; const side = Math.sign(b.x - J.tail.x) || 1;
  const ang = Math.atan2(dy, dx) - side * 0.75;
  const end: P = [b.x + Math.cos(ang) * L, b.y + Math.sin(ang) * L];
  return tailArt(g, end, [r * 0.72, r * 1.12, r * 1.2, r * 0.42], [J.tail.x + side * r * (g.view === 'front' ? 1.9 : 0.6), J.tail.y + r * 0.2]);
}

// ---- 四足 -------------------------------------------------------------------------------------

function quadGeo(t: RigTemplate): G {
  const J = t.joints;
  const u = unitOf(J);
  const chibi = Math.abs(J.head.y - J.hairFront.y) / u > 0.62;
  const ry = Math.abs(J.jaw.y - J.hairFront.y) * 0.62;
  return { J, view: 'side', chibi, u, cx: J.hairFront.x + ry * 0.1, cy: J.hairFront.y + ry * 0.98, rx: ry * 1.12, ry };
}

function quadArt(t: RigTemplate): SlotArt[] {
  const g = quadGeo(t);
  const { J, u, chibi, cx, cy, rx, ry } = g;
  const out: SlotArt[] = [];
  const base = (shapes: Shape[]): { name: string; shapes: Shape[] } => ({ name: '基本', shapes });
  const add = (slot: string, ...variants: SlotArt['variants']): void => { out.push({ slot, variants }); };
  const f = (std: number, ch: number): number => u * (chibi ? ch : std);
  const ground = J.root.y;

  // 胴: 前半身（胸の骨）と、腰（腰の骨）。腰のくびれで重なる
  const wx = J.neck.x; const hx = J.hip.x; const len = wx - hx;
  const topY = Math.min(J.neck.y, J.hip.y) - f(0.1, 0.1); const belly = J.chest.y + f(0.27, 0.36);
  const brisket = Math.max(belly, J.armUpperR.y + f(0.14, 0.12));
  add('body', base([blob([[hx + len * 0.2, topY + f(0.05, 0.05)], [hx + len * 0.6, topY + f(0.0, 0.01)], [wx - len * 0.04, topY - f(0.01, 0.0)], [wx + len * 0.13, J.neck.y + f(0.12, 0.14)], [wx + len * 0.12, brisket - f(0.1, 0.12)], [wx - len * 0.12, brisket], [hx + len * 0.5, belly - f(0.02, 0.0)], [hx + len * 0.24, belly - f(0.08, 0.04)], [hx + len * 0.1, J.chest.y]], FUR, LINE)]));
  add('hips', base([blob([[hx + len * 0.42, topY + f(0.02, 0.03)], [hx + len * 0.05, topY + f(0.03, 0.02)], [hx - len * 0.17, J.hip.y - f(0.02, 0.02)], [hx - len * 0.22, J.hip.y + f(0.12, 0.14)], [hx - len * 0.05, J.legUpperR.y + f(0.16, 0.16)], [hx + len * 0.28, belly - f(0.05, 0.0)], [hx + len * 0.48, J.chest.y + f(0.08, 0.1)]], FUR, LINE)]));
  // 胸の明るい毛は首に入れる
  const nr = f(0.215, 0.29);
  const nk = tube([[J.neck.x - nr * 0.25, J.neck.y + nr * 0.62, nr * 1.12], [(J.neck.x + J.head.x) / 2, (J.neck.y + J.head.y) / 2 + nr * 0.1, nr * 0.95], [J.head.x - rx * 0.1, J.head.y - ry * 0.1, nr * 0.82]], FUR, LINE);
  const throat = blob([[J.neck.x + nr * 0.5, J.neck.y + nr * 1.7], [J.neck.x + nr * 0.3, J.neck.y + nr * 0.6], [(J.neck.x + J.head.x) / 2 + nr * 0.4, (J.neck.y + J.head.y) / 2 + nr * 0.3], [J.head.x + rx * 0.3, J.head.y - ry * 0.1], [J.head.x + rx * 0.9, J.head.y + ry * 0.6], [J.neck.x + nr * 1.7, J.neck.y + nr * 1.3]], LIGHT, null);
  add('neck', base([nk, inside(nk, throat)]));

  for (const lr of ['L', 'R'] as const) {
    const k = shade(g, lr);
    const F = tint(FUR, k); const N = tint(LINE, k); const W: Rgb = k === 1 ? LIGHT : [226, 202, 174];
    const s = J['armUpper' + lr]; const e = J['armLower' + lr]; const w = J['hand' + lr];
    const h = J['legUpper' + lr]; const n = J['legLower' + lr]; const a = J['foot' + lr];
    const gy = ground - (lr === 'L' ? f(0.03, 0.03) : 0);
    add('armUpper' + lr, base([capsule(s.x, s.y, e.x, e.y, f(0.12, 0.13), f(0.078, 0.1), F, N)]));
    add('armLower' + lr, base([capsule(e.x, e.y, w.x, w.y, f(0.078, 0.1), f(0.05, 0.085), F, N)]));
    add('legUpper' + lr, base([blob([[h.x - f(0.15, 0.15), h.y - f(0.03, 0.0)], [h.x + f(0.02, 0.02), h.y - f(0.15, 0.13)], [h.x + f(0.17, 0.16), h.y - f(0.0, 0.0)], [n.x + f(0.085, 0.1), n.y - f(0.02, 0.0)], [n.x + f(0.03, 0.04), n.y + f(0.08, 0.1)], [n.x - f(0.08, 0.1), n.y + f(0.04, 0.05)]], F, N)]));
    add('legLower' + lr, base([capsule(n.x, n.y, a.x, a.y, f(0.082, 0.105), f(0.047, 0.08), F, N)]));
    // 足先: 手首（かかと）から地面まで + 前へ出る指
    const paw = (from: Vec2, r: number, toeX: number): Shape[] => {
      const pr = f(0.052, 0.075);
      const p = union([capsule(from.x, from.y, toeX, gy - pr, r, pr * 0.95, F, N), capsule(toeX, gy - pr, toeX + f(0.075, 0.07), gy - pr, pr, pr, F, N)]);
      const sock = inside(p, polygon([[toeX - 80, gy - pr * 2.6], [toeX + 120, gy - pr * 2.6], [toeX + 120, gy + 10], [toeX - 80, gy + 10]], W, null));
      const tl = [0.35, 0.95].map((q) => inside(p, capsule(toeX + f(0.075, 0.07) * q, gy - pr * 0.9, toeX + f(0.075, 0.07) * q + 1, gy - 2, 1, 1, N, null), 0));
      return [p, sock, ...tl];
    };
    add('hand' + lr, base(paw(w, f(0.05, 0.085), w.x + f(0.02, 0.01))));
    add('foot' + lr, base(paw(a, f(0.047, 0.08), a.x + f(0.055, 0.03))));
  }

  // 頭
  const skull = blob(ovalOf(cx, cy, rx, ry, 0.92), FUR, LINE);
  const m = J.mouth; const jw = J.jaw;
  const nx = m.x + rx * 0.45; const bridge = J.eyeR.y + (m.y - J.eyeR.y) * 0.36; const back = cx + rx * 0.35;
  add('head', base([skull]));
  add('face', base([inside(skull, blob([[cx - rx * 0.05, cy + ry * 0.42], [cx + rx * 0.4, cy + ry * 0.16], [cx + rx + 4, cy + ry * 0.05], [cx + rx, cy + ry * 0.85], [cx + rx * 0.3, cy + ry * 1.05], [cx - rx * 0.2, cy + ry * 0.95]], LIGHT, null))]));
  add('muzzle', base([blob([[back, bridge - ry * 0.12], [(back + nx) / 2, bridge + ry * 0.0], [nx - rx * 0.08, bridge + ry * 0.08], [nx + rx * 0.02, bridge + ry * 0.24], [nx - rx * 0.05, m.y + ry * 0.02], [(back + nx) / 2, m.y + ry * 0.08], [back, m.y + ry * 0.12], [back - rx * 0.14, m.y - ry * 0.16]], LIGHT, LINE)]));
  add('jaw', base([
    blob([[jw.x - rx * 0.1, jw.y - ry * 0.12], [(jw.x + nx) / 2, m.y - ry * 0.06], [nx - rx * 0.16, m.y], [nx - rx * 0.14, m.y + ry * 0.13], [(jw.x + nx) / 2, m.y + ry * 0.26], [jw.x, jw.y + ry * 0.24], [jw.x - rx * 0.14, jw.y + ry * 0.06]], LIGHT, LINE),
    blob([[jw.x + (nx - jw.x) * 0.3, m.y - ry * 0.02], [(jw.x + nx) / 2, m.y - ry * 0.04], [nx - rx * 0.22, m.y + ry * 0.02], [nx - rx * 0.24, m.y + ry * 0.07], [(jw.x + nx) / 2, m.y + ry * 0.1], [jw.x + (nx - jw.x) * 0.3, m.y + ry * 0.05]], MOUTH_IN, null)]));
  const nw = rx * 0.13;
  add('nose', base([blob([[nx - nw * 1.2, bridge + ry * 0.02], [nx - nw * 0.1, bridge], [nx + nw * 0.7, bridge + ry * 0.1], [nx + nw * 0.4, bridge + ry * 0.24], [nx - nw * 0.6, bridge + ry * 0.21]], NOSE, null), ellipse(nx - nw * 0.3, bridge + ry * 0.07, nw * 0.24, nw * 0.16, [150, 124, 126], null)]));
  const line = stroke([[nx - rx * 0.06, m.y - ry * 0.02], [(jw.x + nx) / 2 + rx * 0.02, m.y + ry * 0.06], [jw.x + rx * 0.02, m.y - ry * 0.01], [jw.x - rx * 0.04, m.y - ry * 0.08]], 1.7, LINE);
  add('mouth', base(line), { name: '開き', shapes: [
    blob([[jw.x, m.y - ry * 0.02], [(jw.x + nx) / 2, m.y + ry * 0.05], [nx - rx * 0.12, m.y + ry * 0.03], [nx - rx * 0.2, m.y + ry * 0.17], [(jw.x + nx) / 2, m.y + ry * 0.19], [jw.x + rx * 0.04, m.y + ry * 0.06]], MOUTH_IN, INK),
    ellipse((jw.x + nx) / 2 + rx * 0.02, m.y + ry * 0.15, rx * 0.13, ry * 0.035, TONGUE, null)] });
  const ew = ry * (chibi ? 0.2 : 0.17);
  add('eyeR', base(eye(J.eyeR, ew, 0.2, false, 0.86)), { name: '閉じ目', shapes: eye(J.eyeR, ew, 0.2, true, 0.86) });
  add('browR', base(brow(J.browR, ew * 0.62, 'R', true)));
  for (const lr of ['L', 'R'] as const) {
    add('animalEar' + lr, ...EAR_KINDS.map((kd) => ({ name: kd, shapes: ear(kd, J['ear' + lr], kd === '長耳' ? -24 : -14, ry * 0.78, shade(g, lr), 0.84) })));
  }
  const b = J.tailTip; const dx = b.x - J.tailMid.x; const dy = b.y - J.tailMid.y;
  const tr = f(0.1, 0.15);
  out.push(...tailArt(g, [b.x + dx * 0.95, b.y + dy * 0.95 - u * 0.05], [tr * 0.68, tr * 1.08, tr * 1.12, tr * 0.34], [J.tail.x - tr * 0.5, J.tail.y]));
  return out;
}

/** 動物の素体の絵。並びは描く順ではない（重なりはスロットの z が決める）。 */
export function animalArt(t: RigTemplate): SlotArt[] {
  if (t.family === 'quadruped') return quadArt(t);
  const g = headGeo(t);
  return [...beastTail(g), ...beastBody(g), ...beastLimbs(g), ...beastHead(g)];
}

/** 見本のスキン。耳としっぽを替えて、同じ体で違う動物に見せる。 */
export function animalSkins(t: RigTemplate): SkinSpec[] {
  const ears = (k: string): Record<string, string> => ({ animalEarL: k, animalEarR: k });
  const slim = { tail: '細い', tailMid: '細い', tailTip: '細い' };
  const ball = { tail: '丸い', tailMid: null, tailTip: null };
  const list: SkinSpec[] = [
    { name: '基本', pick: {} },
    { name: '丸耳・細いしっぽ', pick: { ...ears('丸耳'), ...slim } },
    { name: '長耳・丸いしっぽ', pick: { ...ears('長耳'), ...ball } },
  ];
  if (t.family === 'humanoid') {
    const suit = Object.fromEntries(['body', 'hips', 'armUpperL', 'armUpperR', 'armLowerL', 'armLowerR', 'legUpperL', 'legUpperR', 'legLowerL', 'legLowerR'].map((s) => [s, 'スーツ']));
    list.push({ name: 'スーツ', pick: suit });
  }
  return list;
}
