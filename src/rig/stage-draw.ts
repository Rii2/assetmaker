// ステージの描画（Canvas 2D）。DOM の入力は触らない。仕様は p9-ui-spec.md §2.1・§2.3。
import { drawMeshItems, releaseMeshTextures } from './deform/gl-draw.ts';
import type { DrawItem } from './types.ts';
import { applyMat, mul } from './math.ts';
import { boneDef, boneLabel } from './family.ts';
import { HANDLE_R, JOINT_R, JOINT_R_SELECTED, ONION_ALPHA, smoothAt, toScreen } from './stage-model.ts';
import type { ViewXform } from './stage-model.ts';
import type { TrailPoint } from './stage-trail.ts';
import type { RGBAImage } from '../core/types.ts';
import type { Attachment, Mat, RigCharacter, RigFamily, RigStageBg, RigView, SolvedPose, Vec2 } from './types.ts';

/** Attachment.id ごとの ImageBitmap（同じ id でも絵が差し替わっていれば作り直す）。 */
export class BitmapCache {
  private map = new Map<string, { src: RGBAImage; bmp: ImageBitmap }>();

  /** 同期で作る（OffscreenCanvas → transferToImageBitmap）ので、描いた直後の読み出しでも欠けない。 */
  get(att: Attachment): ImageBitmap | null {
    const hit = this.map.get(att.id);
    if (hit && hit.src === att.image) return hit.bmp;
    if (hit) { hit.bmp.close(); this.map.delete(att.id); }
    const { width, height, data } = att.image;
    if (!(width > 0) || !(height > 0)) return null;
    const oc = new OffscreenCanvas(width, height);
    const cx = oc.getContext('2d');
    if (!cx) return null;
    cx.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    const bmp = oc.transferToImageBitmap();
    this.map.set(att.id, { src: att.image, bmp });
    return bmp;
  }

  /** キャラクターが変わったとき、もう使わない絵を閉じる。 */
  prune(c: RigCharacter | null): void {
    const live = new Map<string, RGBAImage>();
    if (c) for (const content of Object.values(c.slots)) for (const v of content.variants) live.set(v.id, v.image);
    for (const [id, e] of [...this.map]) {
      if (live.get(id) !== e.src) { e.bmp.close(); this.map.delete(id); }
    }
  }

  get size(): number { return this.map.size; }
  clear(): void { for (const e of this.map.values()) e.bmp.close(); this.map.clear(); releaseMeshTextures(); }
}

let checkerCache: { dpr: number; pattern: CanvasPattern } | null = null;
function checkerPattern(ctx: CanvasRenderingContext2D, dpr: number): CanvasPattern | null {
  if (checkerCache && checkerCache.dpr === dpr) return checkerCache.pattern;
  const s = Math.max(1, Math.round(8 * dpr));
  const c = document.createElement('canvas');
  c.width = s * 2; c.height = s * 2;
  const g = c.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, s * 2, s * 2);
  g.fillStyle = '#e7e9ee'; g.fillRect(0, 0, s, s); g.fillRect(s, s, s, s);
  const pattern = ctx.createPattern(c, 'repeat');
  if (!pattern) return null;
  checkerCache = { dpr, pattern };
  return pattern;
}

const BG_FILL: Record<Exclude<RigStageBg, 'checker'>, string> = { dark: '#111214', light: '#ffffff', green: '#00b140' };

export interface PaintArgs {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  /** キャンバスの大きさ（CSS 画素）。 */
  cssW: number;
  cssH: number;
  xf: ViewXform;
  /** キャラクターのキャンバス（絵の座標）の大きさ。null = 何も描かない。 */
  canvasW: number;
  canvasH: number;
  bg: RigStageBg;
  solved: SolvedPose | null;
  cache: BitmapCache;
  accent: string;
  /** 骨の線の色（--border-strong）。 */
  line: string;
  bones: null | {
    ids: ReadonlySet<string>;
    /** 動かした後の関節の位置（絵の座標）。 */
    pos: Readonly<Record<string, Vec2>>;
    selected: string | null;
    hover: string | null;
    view: RigView;
    family?: RigFamily;
    rootY: number | null;
  };
  selectedBox: { x: number; y: number; w: number; h: number } | null;
  /** オニオン（前後のキーの姿勢）。今の絵の後ろに ONION_ALPHA で描く。 */
  onion?: readonly SolvedPose[];
  /** スタジオの印（ピン・可動域の弧・回す取っ手）。bones があるときだけ描く。 */
  studio?: StudioMarks | null;
  /** 通り道（選んだ骨の関節がたどる道）と、今の関節の位置（絵の座標）。骨の下に描く。 */
  trail?: { points: readonly TrailPoint[]; now: Vec2 | null } | null;
}

export interface StudioMarks {
  /** ピンの関節（絵の座標）。 */
  pins: readonly Vec2[];
  /** 可動域の端に当たった関節（絵の座標）と、骨の向き（画面の角度・ラジアン）・端（lo = 反時計側・hi = 時計側）。 */
  arcs: readonly { at: Vec2; dir: number; edge: 'lo' | 'hi' }[];
  /** 回す取っ手（画面の座標）。from = 関節・to = 取っ手の丸。 */
  handle: { from: Vec2; to: Vec2 } | null;
  /** ピンと弧の色（--warn）。 */
  warn: string;
}

/** 1 コマ描く。 */
export function paint(a: PaintArgs): void {
  const { ctx, dpr, xf } = a;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (!(a.canvasW > 0) || !(a.canvasH > 0)) return;

  // 下地（キャラクターのキャンバスの範囲だけ）
  // 画素に合わせて丸める（縁の半透明の画素が、描画の経路（GPU／CPU）で 1 だけずれないように）
  const rx = Math.round(xf.ox * dpr); const ry = Math.round(xf.oy * dpr);
  const rw = Math.round((xf.ox + a.canvasW * xf.zoom) * dpr) - rx; const rh = Math.round((xf.oy + a.canvasH * xf.zoom) * dpr) - ry;
  ctx.save();
  if (a.bg === 'checker') {
    const p = checkerPattern(ctx, dpr);
    ctx.fillStyle = p ?? '#ffffff';
    ctx.translate(rx, ry);
    ctx.fillRect(0, 0, rw, rh);
  } else {
    ctx.fillStyle = BG_FILL[a.bg];
    ctx.fillRect(rx, ry, rw, rh);
  }
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
  ctx.restore();

  // オニオン → 絵（それぞれ奥 → 手前）
  for (const o of a.onion ?? []) drawSolved(a, o, ONION_ALPHA);
  if (a.solved) drawSolved(a, a.solved, 1);

  // ここから先は画面の画素で描く
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (a.selectedBox) {
    const p0 = toScreen(xf, a.selectedBox.x, a.selectedBox.y);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = a.accent;
    ctx.strokeRect(p0.x, p0.y, a.selectedBox.w * xf.zoom, a.selectedBox.h * xf.zoom);
    ctx.restore();
  }

  if (a.trail?.points.length) paintTrail(a, a.trail);
  if (a.bones) paintBones(a, a.bones);
}

function drawSolved(a: PaintArgs, solved: SolvedPose, alphaMul: number): void {
  const { ctx, dpr, xf } = a;
  drawItems(ctx, solved.items, [xf.zoom * dpr, 0, 0, xf.zoom * dpr, xf.ox * dpr, xf.oy * dpr], a.cache, { alpha: alphaMul, smooth: smoothAt(xf.zoom) });
}

/**
 * 絵を奥 → 手前に描く。v = キャラクターのキャンバス座標 → 描く先の画素（反転・傾きを含んでよい）。
 * ステージと 11 動画（worker の OffscreenCanvas）の両方がここを通る。DOM は触らない。globalAlpha は 1 に戻す。
 */
export function drawItems(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, items: readonly DrawItem[], v: Mat, cache: BitmapCache,
  opt: { alpha?: number; smooth?: boolean } = {}): void {
  ctx.imageSmoothingEnabled = opt.smooth ?? true;
  ctx.imageSmoothingQuality = 'high';
  // なめらかな変形の網があるコマは、全部まとめて網の描画へ（奥と手前の順を守る）
  if (items.some((it) => it.mesh)) { drawMeshItems(ctx, items, v, { alpha: opt.alpha ?? 1, smooth: opt.smooth ?? true }); return; }
  for (const it of items) {
    const bmp = cache.get(it.attachment);
    if (!bmp) continue;
    const m = mul(v, it.m);
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.globalAlpha = it.alpha * (opt.alpha ?? 1);
    ctx.drawImage(bmp, it.attachment.x, it.attachment.y);
  }
  ctx.globalAlpha = 1;
}

/** 通り道: 線（白い縁つき。明るい下地でも暗い下地でも見える）→ 1 コマごとの小さい点 → キーのある所の大きい点（中は白）→ 今の時刻（塗った点）。 */
function paintTrail(a: PaintArgs, tr: NonNullable<PaintArgs['trail']>): void {
  const { ctx, xf } = a;
  const pts = tr.points.map((p) => ({ s: toScreen(xf, p.x, p.y), key: p.key }));
  const dot = (p: Vec2, r: number, fill: string, w = 0, line = ''): void => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (w > 0) { ctx.lineWidth = w; ctx.strokeStyle = line; ctx.stroke(); }
  };
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const [w, col] of [[4, 'rgba(255,255,255,0.85)'], [1.5, a.accent]] as const) {
    ctx.beginPath();
    pts.forEach((p, i) => { if (i) ctx.lineTo(p.s.x, p.s.y); else ctx.moveTo(p.s.x, p.s.y); });
    ctx.lineWidth = w;
    ctx.strokeStyle = col;
    ctx.stroke();
  }
  for (const p of pts) if (!p.key) dot(p.s, 2.25, a.accent);
  for (const p of pts) if (p.key) dot(p.s, 5, '#ffffff', 2, a.accent);
  if (tr.now) dot(toScreen(xf, tr.now.x, tr.now.y), 4.5, a.accent, 1.5, '#ffffff');
  ctx.restore();
}

function paintStudio(a: PaintArgs, m: StudioMarks): void {
  const { ctx, xf } = a;
  ctx.save();
  // 可動域の弧: 骨の向きの少し横に短い弧（注意の色・白い縁つき）
  for (const arc of m.arcs) {
    const s = toScreen(xf, arc.at.x, arc.at.y);
    const mid = arc.dir + (arc.edge === 'hi' ? 0.45 : -0.45);
    for (const [w, col] of [[6, '#ffffff'], [4, m.warn]] as const) {
      ctx.beginPath();
      ctx.arc(s.x, s.y, 20, mid - 0.45, mid + 0.45);
      ctx.lineWidth = w;
      ctx.lineCap = 'round';
      ctx.strokeStyle = col;
      ctx.stroke();
    }
  }
  // ピン: 関節の丸の右上に小さな塗りの四角（白い縁と暗い縁で、明るい下地でも暗い下地でも見える）
  for (const p of m.pins) {
    const s = toScreen(xf, p.x, p.y);
    const x = s.x + 6; const y = s.y - 6;
    ctx.fillStyle = m.warn;
    ctx.fillRect(x - 4, y - 4, 8, 8);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(x - 4, y - 4, 8, 8);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeRect(x - 5.25, y - 5.25, 10.5, 10.5);
  }
  // 回す取っ手
  if (m.handle) {
    const { from, to } = m.handle;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = a.accent;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(to.x, to.y, HANDLE_R, 0, Math.PI * 2);
    ctx.fillStyle = a.accent;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  ctx.restore();
}

function paintBones(a: PaintArgs, b: NonNullable<PaintArgs['bones']>): void {
  const { ctx, xf } = a;
  if (b.rootY !== null) {
    const y = Math.round(toScreen(xf, 0, b.rootY).y) + 0.5;
    ctx.save();
    ctx.strokeStyle = a.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xf.ox), y);
    ctx.lineTo(Math.round(xf.ox + a.canvasW * xf.zoom), y);
    ctx.stroke();
    ctx.restore();
  }
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = a.accent;
  ctx.lineWidth = 2;
  for (const id of b.ids) {
    const aim = boneDef(id)?.aim;
    const p = b.pos[id];
    const q = aim ? b.pos[aim] : undefined;
    if (!aim || !p || !q || !b.ids.has(aim)) continue;
    const s = toScreen(xf, p.x, p.y);
    const e = toScreen(xf, q.x, q.y);
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(e.x, e.y); ctx.stroke();
  }
  for (const id of b.ids) {
    const p = b.pos[id];
    if (!p) continue;
    const s = toScreen(xf, p.x, p.y);
    const sel = id === b.selected;
    ctx.beginPath();
    ctx.arc(s.x, s.y, sel ? JOINT_R_SELECTED : JOINT_R, 0, Math.PI * 2);
    ctx.fillStyle = sel ? a.accent : '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = sel ? '#ffffff' : a.accent;
    ctx.stroke();
  }
  ctx.restore();
  if (a.studio) paintStudio(a, a.studio);

  const hot = b.hover ?? null;
  if (hot && b.pos[hot]) {
    const def = boneDef(hot);
    if (def) {
      const text = boneLabel({ family: b.family ?? 'humanoid', view: b.view }, hot);
      const s = toScreen(xf, b.pos[hot].x, b.pos[hot].y);
      ctx.save();
      ctx.font = '600 11px system-ui, "Yu Gothic UI", "Meiryo", sans-serif';
      const w = Math.ceil(ctx.measureText(text).width) + 12;
      const h = 20;
      let x = s.x + 12;
      if (x + w > a.cssW - 4) x = s.x - 12 - w;
      let y = s.y - h - 8;
      if (y < 4) y = s.y + 12;
      ctx.fillStyle = 'rgba(17,18,22,0.88)';
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 6, y + h / 2 + 0.5);
      ctx.restore();
    }
  }
}

/** 骨ごとの行列 → 関節の動かした後の位置（絵の座標）。 */
export function jointPositions(c: RigCharacter, tplJoints: Readonly<Record<string, Vec2>>, bones: Readonly<Record<string, Mat>>, ids: Iterable<string>): Record<string, Vec2> {
  const out: Record<string, Vec2> = {};
  for (const id of ids) {
    const j = c.joints[id] ?? tplJoints[id];
    if (!j) continue;
    const m = bones[id];
    out[id] = m ? applyMat(m, j) : j;
  }
  return out;
}
