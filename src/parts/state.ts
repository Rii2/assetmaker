// パーツの状態の操作（Phase 6・契約 §3.2）。どの関数も新しい PartsState を返す（変えていないパーツは共有）。DOM なし。
import { applyStrokes } from '../cutout/mask.ts';
import type { BrushStroke, Mask } from '../cutout/types.ts';
import { cropMask, combine, EMPTY_MASK, isEmptyMask, maskArea, tighten } from './mask.ts';
import {
  PART_COLORS, PART_KIND_META, PARTS_MAX, PartsError,
  type Part, type PartInfo, type PartKind, type PartLayer, type PartMask, type PartsSnapshot, type PartsState, type SelectOp,
} from './types.ts';

export const NAME_MAX = 40;

export function createState(width: number, height: number): PartsState {
  return { width, height, parts: [], nextId: 1 };
}

/** 前後の空白を除き、NAME_MAX 字で切る。空なら null。 */
export function cleanName(name: string | undefined): string | null {
  if (typeof name !== 'string') return null;
  const t = Array.from(name.trim()).slice(0, NAME_MAX).join('').trim();
  return t === '' ? null : t;
}

function uniqueName(parts: readonly Part[], base: string): string {
  const used = new Set(parts.map((p) => p.name));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const cand = `${base} ${n}`;
    if (!used.has(cand)) return cand;
  }
}

export function addPart(s: PartsState, init: { name?: string; kind: PartKind; mask?: PartMask; layer?: PartLayer }): { state: PartsState; id: string } {
  if (s.parts.length >= PARTS_MAX) throw new PartsError('too_many', `パーツは ${PARTS_MAX} 個までです`);
  const kind = Object.hasOwn(PART_KIND_META, init.kind) ? init.kind : 'custom';
  const name = uniqueName(s.parts, cleanName(init.name) ?? PART_KIND_META[kind].title);
  const id = `p${s.nextId}`;
  const part: Part = {
    id, name, kind,
    color: PART_COLORS[(s.nextId - 1) % PART_COLORS.length],
    visible: true,
    mask: init.mask ?? EMPTY_MASK,
    ...(init.layer ? { layer: init.layer } : {}),
  };
  return { state: { ...s, parts: [part, ...s.parts], nextId: s.nextId + 1 }, id };
}

const indexOf = (s: PartsState, id: string): number => s.parts.findIndex((p) => p.id === id);

function replacePart(s: PartsState, i: number, p: Part): PartsState {
  const parts = s.parts.slice();
  parts[i] = p;
  return { ...s, parts };
}

export function removePart(s: PartsState, id: string): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  return { ...s, parts: s.parts.filter((_, k) => k !== i) };
}

export function updatePart(s: PartsState, id: string, patch: { name?: string; kind?: PartKind; visible?: boolean }): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  const p = s.parts[i];
  const name = patch.name === undefined ? p.name : (cleanName(patch.name) ?? p.name);
  const kind = patch.kind !== undefined && Object.hasOwn(PART_KIND_META, patch.kind) ? patch.kind : p.kind;
  const visible = patch.visible ?? p.visible;
  if (name === p.name && kind === p.kind && visible === p.visible) return s;
  return replacePart(s, i, { ...p, name, kind, visible });
}

export function movePart(s: PartsState, id: string, toIndex: number): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  const to = Math.max(0, Math.min(s.parts.length - 1, Math.trunc(Number.isFinite(toIndex) ? toIndex : i)));
  if (to === i) return s;
  const parts = s.parts.slice();
  const [p] = parts.splice(i, 1);
  parts.splice(to, 0, p);
  return { ...s, parts };
}

export function applySelection(s: PartsState, id: string, sel: PartMask, op: SelectOp): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  const p = s.parts[i];
  const mask = combine(p.mask, sel, op);
  if (mask === p.mask) return s;
  if (op === 'replace' && p.layer) { const { layer: _gone, ...plain } = p; void _gone; return replacePart(s, i, { ...plain, mask }); } // 選び直した所は、前の絵とは別の物
  return replacePart(s, i, { ...p, mask });
}

/** ブラシ 1 筆。restore = 足す（alpha > 0 の所まで）・erase = 消す。筆のまわりの窓だけで計算する。 */
export function brushPart(s: PartsState, id: string, stroke: BrushStroke, alpha: Uint8Array): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  const p = s.parts[i];
  const { width: W, height: H } = s;
  const pts = stroke.points.filter((v) => Number.isFinite(v));
  if (pts.length < 2 || W <= 0 || H <= 0) return s;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let k = 0; k + 1 < pts.length; k += 2) {
    if (pts[k] < minX) minX = pts[k];
    if (pts[k] > maxX) maxX = pts[k];
    if (pts[k + 1] < minY) minY = pts[k + 1];
    if (pts[k + 1] > maxY) maxY = pts[k + 1];
  }
  const pad = Math.max(1, Math.min(200, stroke.radius)) + 3;
  const wx0 = Math.max(0, Math.floor(minX - pad)), wy0 = Math.max(0, Math.floor(minY - pad));
  const wx1 = Math.min(W, Math.ceil(maxX + pad)), wy1 = Math.min(H, Math.ceil(maxY + pad));
  if (wx1 <= wx0 || wy1 <= wy0) return s;
  const ww = wx1 - wx0, wh = wy1 - wy0;
  const erase = stroke.mode === 'erase';
  if (erase && isEmptyMask(p.mask)) return s;

  const win = expandWindow(p.mask, wx0, wy0, ww, wh);
  const limit: Mask = { data: new Uint8Array(ww * wh), width: ww, height: wh };
  if (!erase) {
    for (let y = 0; y < wh; y++) {
      const ao = (wy0 + y) * W + wx0;
      for (let x = 0; x < ww; x++) if (alpha[ao + x] > 0) limit.data[y * ww + x] = 255;
    }
  }
  const local: BrushStroke = { ...stroke, points: pts.map((v, k) => (k % 2 === 0 ? v - wx0 : v - wy0)) };
  const res = applyStrokes({ data: win, width: ww, height: wh }, [local], erase ? undefined : limit);

  // 窓の外は元のまま。窓の中を差し替える。
  let rx0 = wx0, ry0 = wy0, rx1 = wx1, ry1 = wy1;
  if (!isEmptyMask(p.mask)) {
    rx0 = Math.min(rx0, p.mask.x); ry0 = Math.min(ry0, p.mask.y);
    rx1 = Math.max(rx1, p.mask.x + p.mask.width); ry1 = Math.max(ry1, p.mask.y + p.mask.height);
  }
  const rw = rx1 - rx0, rh = ry1 - ry0;
  const out = new Uint8Array(rw * rh);
  if (!isEmptyMask(p.mask)) {
    for (let y = 0; y < p.mask.height; y++) out.set(p.mask.data.subarray(y * p.mask.width, (y + 1) * p.mask.width), (p.mask.y - ry0 + y) * rw + (p.mask.x - rx0));
  }
  for (let y = 0; y < wh; y++) out.set(res.data.subarray(y * ww, (y + 1) * ww), (wy0 - ry0 + y) * rw + (wx0 - rx0));
  const mask = tighten(out, rx0, ry0, rw, rh);
  return replacePart(s, i, { ...p, mask });
}

/** pm のうち、窓（x0, y0, w, h）に入る分を、窓の大きさの配列へ。 */
function expandWindow(pm: PartMask, x0: number, y0: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  if (isEmptyMask(pm)) return out;
  const ix0 = Math.max(x0, pm.x), iy0 = Math.max(y0, pm.y);
  const ix1 = Math.min(x0 + w, pm.x + pm.width), iy1 = Math.min(y0 + h, pm.y + pm.height);
  if (ix1 <= ix0 || iy1 <= iy0) return out;
  for (let y = iy0; y < iy1; y++) {
    const so = (y - pm.y) * pm.width + (ix0 - pm.x);
    out.set(pm.data.subarray(so, so + (ix1 - ix0)), (y - y0) * w + (ix0 - x0));
  }
  return out;
}

/** 手前にある、表示中のパーツと重なる所を、このパーツから抜く（非表示のパーツは「無い物」）。 */
export function subtractAbove(s: PartsState, id: string): PartsState {
  const i = indexOf(s, id);
  if (i < 0) return s;
  const p = s.parts[i];
  let mask = p.mask;
  for (let k = 0; k < i; k++) if (s.parts[k].visible) mask = combine(mask, s.parts[k].mask, 'subtract');
  if (mask === p.mask) return s;
  return replacePart(s, i, { ...p, mask });
}

/** どのパーツ（≥ 128）にも入っていない、被写体（alpha > 0）の画素の印（1 = 被写体で、まだどこにも入っていない）。 */
function restFlags(s: PartsState, alpha: Uint8Array): Uint8Array {
  const { width: W, height: H } = s;
  const flags = new Uint8Array(W * H);
  const n = Math.min(flags.length, alpha.length);
  for (let i = 0; i < n; i++) if (alpha[i] > 0) flags[i] = 1;
  for (const p of s.parts) {
    const m = p.mask;
    if (isEmptyMask(m)) continue;
    for (let r = 0; r < m.height; r++) {
      const y = m.y + r;
      if (y < 0 || y >= H) continue;
      for (let c = 0; c < m.width; c++) {
        const x = m.x + c;
        if (x < 0 || x >= W) continue;
        if (m.data[r * m.width + c] >= 128) flags[y * W + x] = 0;
      }
    }
  }
  return flags;
}

export function restMask(s: PartsState, alpha: Uint8Array): PartMask {
  if (s.width <= 0 || s.height <= 0) return EMPTY_MASK;
  const flags = restFlags(s, alpha);
  for (let i = 0; i < flags.length; i++) if (flags[i]) flags[i] = 255;
  return cropMask({ data: flags, width: s.width, height: s.height });
}

function restCount(s: PartsState, alpha: Uint8Array, subject: number): number {
  if (s.parts.every((p) => isEmptyMask(p.mask))) return subject;
  const f = restFlags(s, alpha);
  let n = 0;
  for (let i = 0; i < f.length; i++) n += f[i];
  return n;
}

export function subjectCount(alpha: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 0) n++;
  return n;
}

export function partInfo(p: Part, alpha: Uint8Array, width: number, subject: number): PartInfo {
  const empty = isEmptyMask(p.mask);
  const area = empty ? 0 : maskArea(p.mask, alpha, width);
  return {
    id: p.id, name: p.name, kind: p.kind, color: p.color, visible: p.visible,
    bbox: empty ? null : { x: p.mask.x, y: p.mask.y, width: p.mask.width, height: p.mask.height },
    area,
    share: subject > 0 ? area / subject : 0,
    ...(p.layer ? { full: true } : {}),
  };
}

export function snapshot(s: PartsState, alpha: Uint8Array, h: { canUndo: boolean; canRedo: boolean }, note?: string): PartsSnapshot {
  const subject = subjectCount(alpha);
  const snap: PartsSnapshot = {
    parts: s.parts.map((p) => partInfo(p, alpha, s.width, subject)),
    rest: subject > 0 ? restCount(s, alpha, subject) / subject : 0,
    canUndo: h.canUndo,
    canRedo: h.canRedo,
  };
  if (note) snap.note = note;
  return snap;
}
