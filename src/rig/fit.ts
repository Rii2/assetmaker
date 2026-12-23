// 関節合わせ: まず全体の大きさをテンプレートに合わせ（fitGlobal）、次にパーツごとに親のパーツとの接点から直す（fitJoints）。
// 契約: docs/assetmaker/p9-contract.md §3「fitJoints」。
import { allSlots, boneDef, boneOrder, completeJoints, isAnimal } from './family.ts';
import { alphaBox } from './layer-image.ts';
import type { Attachment, Rect, RigCharacter, RigTemplate, Vec2 } from './types.ts';

// ---- 全体 -------------------------------------------------------------------------------------

/** 動物の素体の大きさ合わせで数えない骨。しっぽの長さと向きは絵ごとに大きく違うため（buildCharacter も、しっぽの絵を外接から外す）。 */
export const TAIL_BONES: ReadonlySet<string> = new Set(['tail', 'tailMid', 'tailTip']);

/** テンプレートの人の外接 = 関節の外接を、頭の上・足の下・横へ少し広げた物。 */
export function templateBox(t: RigTemplate): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const animal = isAnimal(t);
  for (const [b, p] of Object.entries(t.joints)) {
    if (animal && TAIL_BONES.has(b)) continue;
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: t.width, h: t.height };
  const h = Math.max(1, y1 - y0);
  return { x: x0 - 0.06 * h, y: y0 - 0.10 * h, w: x1 - x0 + 0.12 * h, h: h * 1.14 };
}

/** テンプレートの人を bounds へ（縦横同じ倍率・足もとと中心を合わせる）。全部の骨の関節を返す。 */
export function fitGlobal(t: RigTemplate, bounds: Rect): Record<string, Vec2> {
  const e = templateBox(t);
  let s = Math.min(bounds.w / e.w, bounds.h / e.h);
  if (!Number.isFinite(s) || s <= 0) s = 1;
  const ecx = e.x + e.w / 2, eb = e.y + e.h;
  const bcx = bounds.x + bounds.w / 2, bb = bounds.y + bounds.h;
  const out: Record<string, Vec2> = {};
  for (const [b, p] of Object.entries(completeJoints(t.joints))) out[b] = { x: bcx + (p.x - ecx) * s, y: bb + (p.y - eb) * s };
  return out;
}

// ---- 絵の道具 -----------------------------------------------------------------------------------

/** 付ける骨の「本体」の絵（持ち物・飾りは除く）。出しているバリエーションだけ。 */
const SKIP_SLOTS = new Set(['itemL', 'itemR', 'bodyAcc', 'headAcc']);
function boneArt(c: RigCharacter, boneId: string): Attachment[] {
  const out: Attachment[] = [];
  for (const s of allSlots(c)) {
    if (s.bone !== boneId || SKIP_SLOTS.has(s.id)) continue;
    const content = c.slots[s.id];
    const a = content && content.active >= 0 ? content.variants[content.active] : undefined;
    if (a) out.push(a);
  }
  return out;
}

const rectOf = (a: Attachment): Rect => ({ x: a.x, y: a.y, w: a.image.width, h: a.image.height });
function unionRect(list: Rect[]): Rect | null {
  let r: Rect | null = null;
  for (const b of list) {
    if (!r) { r = b; continue; }
    const x0 = Math.min(r.x, b.x), y0 = Math.min(r.y, b.y);
    r = { x: x0, y: y0, w: Math.max(r.x + r.w, b.x + b.w) - x0, h: Math.max(r.y + r.h, b.y + b.h) - y0 };
  }
  return r;
}
/** 画素のある範囲（キャンバス座標）。 */
function artBox(list: Attachment[]): Rect | null {
  const boxes: Rect[] = [];
  for (const a of list) {
    const b = alphaBox(a.image);
    if (b) boxes.push({ x: a.x + b.x, y: a.y + b.y, w: b.w, h: b.h });
  }
  return unionRect(boxes);
}
function intersect(a: Rect, b: Rect): Rect | null {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** r の範囲を step 画素おきに見て、絵のある所を 1 にした格子。 */
function sampleMask(list: Attachment[], r: Rect, step: number, nx: number, ny: number): Uint8Array {
  const m = new Uint8Array(nx * ny);
  for (const a of list) {
    const ov = intersect(rectOf(a), r);
    if (!ov) continue;
    const i0 = Math.max(0, Math.ceil((ov.x - r.x) / step));
    const i1 = Math.min(nx - 1, Math.floor((ov.x + ov.w - 1 - r.x) / step));
    const j0 = Math.max(0, Math.ceil((ov.y - r.y) / step));
    const j1 = Math.min(ny - 1, Math.floor((ov.y + ov.h - 1 - r.y) / step));
    const d = a.image.data, w = a.image.width;
    for (let j = j0; j <= j1; j++) {
      const py = r.y + j * step - a.y;
      for (let i = i0; i <= i1; i++) {
        const px = r.x + i * step - a.x;
        if (d[(py * w + px) * 4 + 3] > 0) m[j * nx + i] = 1;
      }
    }
  }
  return m;
}

/** 格子の 1 を半径 rad だけ広げる（四角）。 */
function dilate(m: Uint8Array, nx: number, ny: number, rad: number): Uint8Array {
  const tmp = new Uint8Array(nx * ny);
  const out = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    let last = -1e9;
    const row = j * nx;
    // 左から: 直前の 1 の位置
    const near = new Int32Array(nx);
    for (let i = 0; i < nx; i++) { if (m[row + i]) last = i; near[i] = last; }
    let nxt = Infinity;
    for (let i = nx - 1; i >= 0; i--) {
      if (m[row + i]) nxt = i;
      if (i - near[i] <= rad || nxt - i <= rad) tmp[row + i] = 1;
    }
  }
  for (let i = 0; i < nx; i++) {
    let last = -1e9;
    const near = new Int32Array(ny);
    for (let j = 0; j < ny; j++) { if (tmp[j * nx + i]) last = j; near[j] = last; }
    let nxt = Infinity;
    for (let j = ny - 1; j >= 0; j--) {
      if (tmp[j * nx + i]) nxt = j;
      if (j - near[j] <= rad || nxt - j <= rad) out[j * nx + i] = 1;
    }
  }
  return out;
}

const TOUCH = 3;

/** A と P が重なる（TOUCH 画素まで広げて接する）所の重心。重ならなければ null。 */
function junction(a: Attachment[], p: Attachment[]): Vec2 | null {
  const ba = artBox(a), bp = artBox(p);
  if (!ba || !bp) return null;
  const grown: Rect = { x: bp.x - TOUCH, y: bp.y - TOUCH, w: bp.w + TOUCH * 2, h: bp.h + TOUCH * 2 };
  const r = intersect(ba, grown);
  if (!r) return null;
  const rr: Rect = { x: r.x - TOUCH, y: r.y - TOUCH, w: r.w + TOUCH * 2, h: r.h + TOUCH * 2 };
  const step = Math.max(1, Math.ceil(Math.sqrt((rr.w * rr.h) / 1_000_000)));
  const nx = Math.ceil(rr.w / step), ny = Math.ceil(rr.h / step);
  const ma = sampleMask(a, rr, step, nx, ny);
  const mp = dilate(sampleMask(p, rr, step, nx, ny), nx, ny, Math.max(1, Math.round(TOUCH / step)));
  let sx = 0, sy = 0, n = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (ma[j * nx + i] && mp[j * nx + i]) { sx += i; sy += j; n++; }
  }
  if (n === 0) return null;
  const half = (step - 1) / 2;
  return { x: rr.x + (sx / n) * step + half, y: rr.y + (sy / n) * step + half };
}

/** 絵の長い軸の両端のうち ref に近い方（far なら遠い方）。端から長さの 8% 内側。 */
function axisEnd(list: Attachment[], ref: Vec2, far = false, halfWidth = false): Vec2 | null {
  const box = artBox(list);
  if (!box) return null;
  const step = Math.max(1, Math.ceil(Math.sqrt((box.w * box.h) / 200_000)));
  const nx = Math.ceil(box.w / step), ny = Math.ceil(box.h / step);
  const m = sampleMask(list, box, step, nx, ny);
  let n = 0, mx = 0, my = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (m[j * nx + i]) { n++; mx += i; my += j; }
  if (n === 0) return null;
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (m[j * nx + i]) {
    const dx = i - mx, dy = j - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(ang), uy = Math.sin(ang);
  let lo = Infinity, hi = -Infinity;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (m[j * nx + i]) {
    const tt = (i - mx) * ux + (j - my) * uy;
    if (tt < lo) lo = tt;
    if (tt > hi) hi = tt;
  }
  const cx = box.x + mx * step + (step - 1) / 2, cy = box.y + my * step + (step - 1) / 2;
  const len = (hi - lo) * step;
  let insetA = len * 0.08, insetB = len * 0.08;
  if (halfWidth) {
    // 端での絵の幅（線に直角）の半分だけ内側
    const span = (hi - lo) * 0.1;
    let aLo = Infinity, aHi = -Infinity, bLo = Infinity, bHi = -Infinity;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (m[j * nx + i]) {
      const tt = (i - mx) * ux + (j - my) * uy;
      const pp = -(i - mx) * uy + (j - my) * ux;
      if (tt <= lo + span) { if (pp < aLo) aLo = pp; if (pp > aHi) aHi = pp; }
      if (tt >= hi - span) { if (pp < bLo) bLo = pp; if (pp > bHi) bHi = pp; }
    }
    insetA = ((aHi - aLo + 1) * step) / 2;
    insetB = ((bHi - bLo + 1) * step) / 2;
  }
  const a: Vec2 = { x: cx + ux * (lo * step + insetA), y: cy + uy * (lo * step + insetA) };
  const b: Vec2 = { x: cx + ux * (hi * step - insetB), y: cy + uy * (hi * step - insetB) };
  const aNear = Math.hypot(a.x - ref.x, a.y - ref.y) <= Math.hypot(b.x - ref.x, b.y - ref.y);
  return aNear !== far ? a : b;
}

// ---- パーツごと ---------------------------------------------------------------------------------

const LIMBS: readonly (readonly [string, string, string])[] = [
  ['armUpperL', 'armLowerL', 'handL'], ['armUpperR', 'armLowerR', 'handR'], ['legUpperL', 'legLowerL', 'footL'], ['legUpperR', 'legLowerR', 'footR'],
];
const CENTER_BONES = new Set(['eyeL', 'eyeR', 'browL', 'browR', 'mouth']);
const HAIR_BONES = new Set(['hairBack', 'hairSideL', 'hairSideR', 'hairFront']);

/**
 * 絵のある骨の関節を、絵の形から直す。引数は書き換えない。c.joints（fitGlobal の結果）が土台。
 * 絵の無い骨は、いちばん近い「合わせた」親の骨のずれを足す。
 */
export function fitJoints(c: RigCharacter, t: RigTemplate): Record<string, Vec2> {
  const g: Record<string, Vec2> = {};
  for (const b of boneOrder()) g[b.id] = { ...(c.joints[b.id] ?? t.joints[b.id] ?? { x: c.width / 2, y: c.height / 2 }) };
  const out: Record<string, Vec2> = {};
  for (const b of boneOrder()) out[b.id] = { ...g[b.id] };
  const fitted = new Set<string>();
  const art = new Map<string, Attachment[]>();
  for (const b of boneOrder()) art.set(b.id, boneArt(c, b.id));
  const has = (id: string): boolean => (art.get(id) ?? []).length > 0;
  const parentArt = (boneId: string): { list: Attachment[]; bone: string } | null => {
    let p = boneDef(boneId)?.parent ?? null;
    while (p) {
      const l = art.get(p) ?? [];
      if (l.length) return { list: l, bone: p };
      p = boneDef(p)?.parent ?? null;
    }
    return null;
  };
  const all = [...art.values()].flat();
  const center = (list: Attachment[]): Vec2 | null => { const b = artBox(list); return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : null; };
  const set = (id: string, p: Vec2): void => { out[id] = p; fitted.add(id); };
  const quad = t.family === 'quadruped';
  const upperLimb = new Map(LIMBS.map(([u, l, e]) => [u, [l, e] as const]));

  // 1. 絵のある骨（胸・髪・手足の付け根は後で決める）
  for (const b of boneOrder()) {
    const id = b.id;
    const mine = art.get(id) ?? [];
    if (mine.length === 0 || id === 'root' || id === 'chest' || HAIR_BONES.has(id) || upperLimb.has(id)) continue;
    // 四足の胴は横に長く、腰の絵の真ん中や首と胴の重なりは関節から離れる。脚の付け根と頭から決める（5 へ）
    if (quad && ((id === 'hip' && (has('legUpperL') || has('legUpperR'))) || (id === 'neck' && has('head')))) continue;
    const box = artBox(mine);
    if (!box) continue;
    if (id === 'jaw') {
      // ちょうつがい: 正面・斜めは絵の上の端の中央、横向き（右向き）は後ろの端
      set(id, t.view === 'side' ? { x: box.x + box.w * 0.08, y: box.y + box.h * 0.35 } : { x: box.x + box.w / 2, y: box.y + box.h * 0.12 });
      continue;
    }
    if (CENTER_BONES.has(id)) { set(id, { x: box.x + box.w / 2, y: box.y + box.h / 2 }); continue; }
    const par = parentArt(id);
    if (id === 'hip' && !par) { set(id, { x: box.x + box.w / 2, y: box.y + box.h / 2 }); continue; }
    const jn = par ? junction(mine, par.list) : null;
    if (jn) { set(id, jn); continue; }
    const pb = par ? artBox(par.list) : null;
    const ref = pb ? { x: pb.x + pb.w / 2, y: pb.y + pb.h / 2 } : (par ? out[par.bone] : out[b.parent ?? 'root']);
    const end = axisEnd(mine, ref);
    if (end) set(id, end);
  }

  // 2. 手足の付け根 = 上腕・太ももの絵の長い軸の両端のうち、先の絵から遠い方（端での幅の半分だけ内側）
  const bodyCenter = center(art.get('chest') ?? []) ?? center(art.get('hip') ?? []);
  for (const [up, [lo, end]] of upperLimb) {
    const upArt = art.get(up) ?? [];
    if (upArt.length === 0) continue;
    const tipArt = has(lo) ? art.get(lo)! : has(end) ? art.get(end)! : null;
    const tc = tipArt ? center(tipArt) : null;
    const p = tc ? axisEnd(upArt, tc, true, true) : axisEnd(upArt, bodyCenter ?? out[boneDef(up)?.parent ?? 'hip'], false, true);
    if (p) set(up, p);
  }

  // 3. 足もと = 両足（四足は 4 本の足先）の絵の下端の中央（無ければ全体の下端の中央）
  const feet = [...(art.get('footL') ?? []), ...(art.get('footR') ?? []), ...(quad ? [...(art.get('handL') ?? []), ...(art.get('handR') ?? [])] : [])];
  const fb = artBox(feet.length ? feet : all);
  if (fb) set('root', { x: fb.x + fb.w / 2, y: fb.y + fb.h });

  // 4. 腕・脚が 1 枚（前腕・すねの絵が無い）のとき、ひじ・ひざは「付け根 → 手首」の線の上にテンプレートと同じ割合で置く
  for (const [up, lo, end] of LIMBS) {
    const upArt = art.get(up) ?? [];
    if (upArt.length === 0 || has(lo)) continue;
    const sh = out[up];
    const tip = has(end) ? out[end] : axisEnd(upArt, sh, true);
    const ts = t.joints[up], te = t.joints[lo], tw = t.joints[end];
    if (!tip || !ts || !te || !tw) continue;
    const dx = tw.x - ts.x, dy = tw.y - ts.y;
    const len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.min(0.9, Math.max(0.1, ((te.x - ts.x) * dx + (te.y - ts.y) * dy) / len2)) : 0.5;
    set(lo, { x: sh.x + (tip.x - sh.x) * f, y: sh.y + (tip.y - sh.y) * f });
    if (!has(end)) set(end, tip);
  }

  // 親のずれを足す（いちばん近い「合わせた」親）
  const viaParent = (id: string): Vec2 => {
    let p = boneDef(id)?.parent ?? null;
    while (p && !fitted.has(p)) p = boneDef(p)?.parent ?? null;
    return p ? { x: g[id].x + (out[p].x - g[p].x), y: g[id].y + (out[p].y - g[p].y) } : g[id];
  };

  // 5. 腰: 絵が無ければ、合わせた太ももの付け根の平均に、fitGlobal での関係を足す
  if (!fitted.has('hip')) {
    const legs = ['legUpperL', 'legUpperR'].filter((b) => fitted.has(b));
    if (legs.length) {
      const mx = legs.reduce((n, b) => n + out[b].x, 0) / legs.length, my = legs.reduce((n, b) => n + out[b].y, 0) / legs.length;
      const gx = legs.reduce((n, b) => n + g[b].x, 0) / legs.length, gy = legs.reduce((n, b) => n + g[b].y, 0) / legs.length;
      set('hip', { x: g.hip.x + (mx - gx), y: g.hip.y + (my - gy) });
    } else set('hip', viaParent('hip'));
  }
  // 首: 絵が無ければ頭（合わせていれば）とのずれ
  if (!fitted.has('neck')) {
    if (fitted.has('head')) set('neck', { x: g.neck.x + (out.head.x - g.head.x), y: g.neck.y + (out.head.y - g.head.y) });
    else set('neck', viaParent('neck'));
  }
  // 6. 胸 = 合わせた腰 → 首の線の上に、テンプレートと同じ割合で置く
  {
    const th = t.joints.hip, tc = t.joints.chest, tn = t.joints.neck;
    const dx = tn.x - th.x, dy = tn.y - th.y;
    const len2 = dx * dx + dy * dy;
    if (quad && len2 > 0) {
      // 四足の胸は腰 → 首の線より下にある。線の向きと長さに合わせて、テンプレートの三角形を写す
      const ex = out.neck.x - out.hip.x, ey = out.neck.y - out.hip.y;
      const a = ((tc.x - th.x) * dx + (tc.y - th.y) * dy) / len2, b = ((tc.y - th.y) * dx - (tc.x - th.x) * dy) / len2;
      set('chest', { x: out.hip.x + ex * a - ey * b, y: out.hip.y + ey * a + ex * b });
    }
    const f = len2 > 0 ? Math.min(1, Math.max(0, Math.hypot(tc.x - th.x, tc.y - th.y) / Math.sqrt(len2))) : 0.5;
    if (!quad) set('chest', { x: out.hip.x + (out.neck.x - out.hip.x) * f, y: out.hip.y + (out.neck.y - out.hip.y) * f });
  }

  // 7. 残り（絵の無い骨・髪の骨）は親のずれを足す
  for (const b of boneOrder()) {
    if (fitted.has(b.id)) continue;
    out[b.id] = viaParent(b.id);
    if (HAIR_BONES.has(b.id) || has(b.id)) fitted.add(b.id);
  }
  return out;
}
