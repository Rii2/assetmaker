// 1 コマを描く。プレビュー（画面の canvas）と書き出し（worker の OffscreenCanvas）が同じこの関数を通る。
// DOM は触らない（canvas を作る関数は受け取る）。キャラクターは rig の solve と drawItems で描く。
import { mul, applyMat, translate } from '../rig/math.ts';
import { BitmapCache, drawItems } from '../rig/stage-draw.ts';
import { itemsBounds } from '../rig/raster.ts';
import type { Mat, Vec2 } from '../rig/types.ts';
import { PoseTrack } from './pose-track.ts';
import { FONT_STACK, FONT_WEIGHT, letters, typedCount, wrapText } from './text.ts';
import { layoutOf, planFrame } from './timeline.ts';
import type { CutFrame } from './timeline.ts';
import type { ActorItem, CastMember, Cut, ImageAsset, Line, SceneItem, SceneProject, SubtitleStyle } from './types.ts';
import { actorMat, backgroundMat, cutView, drawOrder, imageMat, isActor, samplePlace, viewMat } from './view.ts';
import type { CutView } from './view.ts';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface PaintEnv {
  /** 重ね合わせの下書き用（同じ大きさなら使い回す）。 */
  createCanvas(w: number, h: number): { ctx: Ctx2D; source: CanvasImageSource };
  /** 復号した絵。まだなら null（描かない）。 */
  image(a: ImageAsset): CanvasImageSource | null;
}
export interface PaintOptions {
  /** 字幕を描く（既定 true）。 */
  subtitles?: boolean;
  /** 背景が「なし」の所を透明のままにする（既定 = 黒で塗る）。 */
  transparent?: boolean;
}

const px = (ctx: Ctx2D, m: Mat): void => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

export class ScenePainter {
  private readonly env: PaintEnv;
  private readonly bitmaps = new Map<string, BitmapCache>();
  private readonly tracks = new Map<string, PoseTrack>();
  private readonly scratches: ({ w: number; h: number; ctx: Ctx2D; source: CanvasImageSource } | null)[] = [];
  private readonly wraps = new Map<string, string[]>();

  constructor(env: PaintEnv) { this.env = env; }

  /** もう使わない物を捨てる（出演者やカットが減ったとき）。 */
  prune(p: SceneProject): void {
    for (const [id, c] of [...this.bitmaps]) {
      const m = p.cast.find((x) => x.id === id);
      if (m) c.prune(m.character); else { c.clear(); this.bitmaps.delete(id); }
    }
    const live = new Set<string>();
    for (const cut of p.cuts) for (const it of cut.items) if (isActor(it)) live.add(`${cut.id}/${it.id}`);
    for (const k of [...this.tracks.keys()]) if (!live.has(k)) this.tracks.delete(k);
    if (this.wraps.size > 500) this.wraps.clear();
  }
  /** frame より前に終わったカットの覚え書きを捨てる（頭から順に書き出すとき）。 */
  release(p: SceneProject, frame: number): void {
    for (const s of layoutOf(p).spans) if (s.start + s.frames + p.fps * 6 < frame) for (const it of s.cut.items) this.tracks.delete(`${s.cut.id}/${it.id}`);
  }
  dispose(): void { for (const c of this.bitmaps.values()) c.clear(); this.bitmaps.clear(); this.tracks.clear(); this.scratches.length = 0; this.wraps.clear(); }

  /** 切り替え・終わりの暗転も含めた、全体の frame 番目のコマ。 */
  paintFrame(ctx: Ctx2D, w: number, h: number, p: SceneProject, frame: number, opt: PaintOptions = {}): void {
    const plan = planFrame(p, frame);
    const dev: Mat = [w / p.width, 0, 0, h / p.height, 0, 0];
    const one = (c: Ctx2D, at: CutFrame, shift?: Mat): void => this.paintCutAt(c, w, h, p, at, shift ? mul(shift, dev) : dev, opt);
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const tr = plan.transition;
    if (!tr) one(ctx, plan.main);
    else {
      const from = (c: Ctx2D, shift?: Mat): void => { if (tr.from) one(c, tr.from, shift); else if (!opt.transparent) fill(c, w, h, '#000000'); };
      const e = tr.k * tr.k * (3 - 2 * tr.k);
      switch (tr.kind) {
        case 'cut': one(ctx, plan.main); break;
        case 'black': case 'white': {
          if (tr.k < 0.5) from(ctx); else one(ctx, plan.main);
          fill(ctx, w, h, tr.kind === 'black' ? '#000000' : '#ffffff', 1 - Math.abs(2 * tr.k - 1));
          break;
        }
        case 'fade': {
          from(ctx);
          const s = this.scratch(0, w, h);
          one(s.ctx, plan.main);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          if (opt.transparent) {
            // 透けている所があるので、前の絵も 1 - k に薄めてから足す（背景がある所は、ふつうの重ね方と同じ色になる）
            ctx.globalCompositeOperation = 'destination-in';
            fill(ctx, w, h, '#000000', 1 - tr.k);
            ctx.globalCompositeOperation = 'lighter';
          }
          ctx.globalAlpha = tr.k;
          ctx.drawImage(s.source, 0, 0);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
          break;
        }
        case 'slide-left': case 'slide-right': {
          const d = Math.round(w * e); const sg = tr.kind === 'slide-left' ? -1 : 1;
          clipped(ctx, (c) => c.rect(sg < 0 ? 0 : d, 0, w - d, h), () => from(ctx, translate(sg * d, 0)));
          clipped(ctx, (c) => c.rect(sg < 0 ? w - d : 0, 0, d, h), () => one(ctx, plan.main, translate(-sg * (w - d), 0)));
          break;
        }
        default: {
          from(ctx);
          clipped(ctx, (c) => {
            if (tr.kind === 'iris') { c.arc(w / 2, h / 2, Math.hypot(w, h) / 2 * e, 0, Math.PI * 2); return; }
            const dx = Math.round(w * e); const dy = Math.round(h * e);
            if (tr.kind === 'wipe-left') c.rect(w - dx, 0, dx, h);
            else if (tr.kind === 'wipe-right') c.rect(0, 0, dx, h);
            else if (tr.kind === 'wipe-up') c.rect(0, h - dy, w, dy);
            else c.rect(0, 0, w, dy);
          }, () => { if (opt.transparent) ctx.clearRect(0, 0, w, h); one(ctx, plan.main); }); // 透けないときは消さずに塗り重ねる（境目に暗い線を出さない）
        }
      }
    }
    if (plan.ending) fill(ctx, w, h, plan.ending.kind === 'black' ? '#000000' : '#ffffff', plan.ending.k);
  }

  /** 1 つのカットだけ（切り替えなし。一覧の小さな絵にも使う）。 */
  paintCut(ctx: Ctx2D, w: number, h: number, p: SceneProject, at: CutFrame, opt: PaintOptions = {}): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.paintCutAt(ctx, w, h, p, at, [w / p.width, 0, 0, h / p.height, 0, 0], opt);
  }

  private paintCutAt(ctx: Ctx2D, w: number, h: number, p: SceneProject, at: CutFrame, dev: Mat, opt: PaintOptions): void {
    const cut = p.cuts[at.index];
    const t = at.local / p.fps;
    const v = cutView(cut, t, p);
    this.paintBackground(ctx, w, h, p, cut, v, dev, opt);
    for (const it of drawOrder(cut.items)) if (!it.hidden) this.paintItem(ctx, w, h, p, cut, it, at.local, v, dev);
    if (opt.subtitles !== false) this.paintLines(ctx, p, cut, t, dev);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
  }

  private paintBackground(ctx: Ctx2D, w: number, h: number, p: SceneProject, cut: Cut, v: CutView, dev: Mat, opt: PaintOptions): void {
    const bg = cut.bg;
    px(ctx, dev);
    ctx.globalAlpha = 1;
    if (bg.kind === 'none') { if (!opt.transparent) { ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, p.width, p.height); } return; }
    if (bg.kind === 'gradient') {
      const g = ctx.createLinearGradient(0, 0, 0, p.height);
      g.addColorStop(0, bg.color); g.addColorStop(1, bg.color2);
      ctx.fillStyle = g;
    } else ctx.fillStyle = bg.color;
    ctx.fillRect(0, 0, p.width, p.height);
    if (bg.kind !== 'image') return;
    const a = p.images.find((x) => x.id === bg.imageId);
    const src = a ? this.env.image(a) : null;
    if (!a || !src) return;
    const blur = Math.max(0, bg.blur) * p.height;
    px(ctx, mul(dev, backgroundMat(bg, a.width, a.height, v, p, blur * 3)));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (blur > 0) ctx.filter = `blur(${(blur * h) / p.height}px)`;
    ctx.drawImage(src, 0, 0, a.width, a.height);
    if (blur > 0) ctx.filter = 'none';
    void w;
  }

  trackOf(p: SceneProject, cut: Cut, it: ActorItem, member: CastMember): PoseTrack {
    const key = `${cut.id}/${it.id}`;
    const inp = { member, item: it, lines: cut.lines.filter((l) => l.actorId === it.id && l.start < cut.duration), fps: p.fps };
    let tr = this.tracks.get(key);
    if (!tr || !tr.matches(inp)) { tr = new PoseTrack(inp, tr); this.tracks.set(key, tr); }
    return tr;
  }

  private paintItem(ctx: Ctx2D, w: number, h: number, p: SceneProject, cut: Cut, it: SceneItem, local: number, v: CutView, dev: Mat): void {
    const pl = samplePlace(it.keys, local / p.fps);
    if (pl.alpha <= 0) return;
    const view = mul(dev, viewMat(v, it.depth, p));
    if (!isActor(it)) {
      const a = p.images.find((x) => x.id === it.imageId);
      const src = a ? this.env.image(a) : null;
      if (!a || !src) return;
      px(ctx, mul(view, imageMat(a.width, a.height, pl, p)));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalAlpha = pl.alpha;
      ctx.drawImage(src, 0, 0, a.width, a.height);
      ctx.globalAlpha = 1;
      return;
    }
    const member = p.cast.find((m) => m.id === it.castId);
    if (!member) return;
    const track = this.trackOf(p, cut, it, member);
    const solved = track.solve(local);
    const m = mul(view, actorMat(track.character, pl, p));
    let cache = this.bitmaps.get(member.id);
    if (!cache) { cache = new BitmapCache(); this.bitmaps.set(member.id, cache); }
    if (it.shadow > 0) {
      px(ctx, mul(view, translate(pl.x * p.width, pl.y * p.height)));
      const r = pl.size * p.height * 0.17;
      ctx.scale(1, 0.2);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      const k = it.shadow * pl.alpha;
      g.addColorStop(0, `rgba(0,0,0,${k})`); g.addColorStop(0.55, `rgba(0,0,0,${k * 0.6})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-r, -r, r * 2, r * 2);
    }
    if (pl.alpha >= 1) { drawItems(ctx, solved.items, m, cache); return; }
    // 半透明: 1 体を 1 枚にしてから重ねる（パーツの重なりが透けて見えない）
    const s = this.scratch(1, w, h);
    drawItems(s.ctx, solved.items, m, cache);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = pl.alpha;
    ctx.drawImage(s.source, 0, 0);
    ctx.globalAlpha = 1;
  }

  /** 選んだ物の枠（枠の画素の座標・4 隅）。描けない物は null。 */
  itemCorners(p: SceneProject, cut: Cut, it: SceneItem, local: number): Vec2[] | null {
    const v = cutView(cut, local / p.fps, p);
    const pl = samplePlace(it.keys, local / p.fps);
    const view = viewMat(v, it.depth, p);
    if (!isActor(it)) {
      const a = p.images.find((x) => x.id === it.imageId);
      if (!a) return null;
      const m = mul(view, imageMat(a.width, a.height, pl, p));
      return [[0, 0], [a.width, 0], [a.width, a.height], [0, a.height]].map(([x, y]) => applyMat(m, { x, y }));
    }
    const member = p.cast.find((c) => c.id === it.castId);
    if (!member) return null;
    const track = this.trackOf(p, cut, it, member);
    const b = itemsBounds(track.solve(local).items);
    if (!b) return null;
    const m = mul(view, actorMat(track.character, pl, p));
    return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => applyMat(m, { x, y }));
  }

  private scratch(i: number, w: number, h: number): { ctx: Ctx2D; source: CanvasImageSource } {
    let s = this.scratches[i] ?? null;
    if (!s || s.w !== w || s.h !== h) { s = { w, h, ...this.env.createCanvas(w, h) }; this.scratches[i] = s; }
    s.ctx.setTransform(1, 0, 0, 1, 0, 0);
    s.ctx.globalAlpha = 1;
    s.ctx.clearRect(0, 0, w, h);
    return s;
  }

  // ---- 字幕 ----------------------------------------------------------------------------------

  private paintLines(ctx: Ctx2D, p: SceneProject, cut: Cut, t: number, dev: Mat): void {
    const on = cut.lines.filter((l) => l.subtitle && l.start < cut.duration && l.text.trim() !== '' && t >= l.start - 1e-9 && t < l.start + l.duration - 1e-9);
    if (!on.length) return;
    const st = p.subtitle;
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    for (const pos of ['bottom', 'top', 'center'] as const) {
      const list = on.filter((l) => l.position === pos).map((l) => ({ l, b: this.block(ctx, p, st, l) }));
      if (!list.length) continue;
      const portrait = p.height > p.width;
      const gap = list[0].b.px * 0.5;
      const total = list.reduce((n, e) => n + e.b.h, 0) + gap * (list.length - 1);
      // 縦は、スマホの操作の部品が重なる下 1/8 ほどを空ける
      let y = pos === 'bottom' ? p.height * (portrait ? 0.86 : 0.94) - total : pos === 'top' ? p.height * (portrait ? 0.1 : 0.06) : (p.height - total) / 2;
      for (const e of list) { this.paintBlock(ctx, p, st, e.l, e.b, y, t - e.l.start, dev); y += e.b.h + gap; }
    }
  }

  private font(st: SubtitleStyle, size: number): string { return `${FONT_WEIGHT[st.font]} ${size}px ${FONT_STACK[st.font]}`; }

  private block(ctx: Ctx2D, p: SceneProject, st: SubtitleStyle, l: Line): { lines: string[]; px: number; lh: number; h: number; name: string; nameH: number } {
    let size = Math.round(st.size * Math.min(p.width, p.height) * (l.position === 'center' ? 1.6 : 1) * 10) / 10;
    const max = p.width * 0.88;
    const wrap = (z: number): string[] => {
      const key = `${st.font}|${z}|${max}|${l.text}`;
      let v = this.wraps.get(key);
      if (!v) {
        ctx.font = this.font(st, z);
        v = wrapText(l.text, max, (s) => ctx.measureText(s).width);
        this.wraps.set(key, v);
      }
      return v;
    };
    let lines = wrap(size);
    // 長い文は、枠の 7 割に収まるまで字を小さくする
    for (let i = 0; i < 12 && lines.length * size * 1.36 > p.height * 0.7; i++) { size = Math.round(size * 0.88 * 10) / 10; lines = wrap(size); }
    const lh = size * 1.36;
    const name = st.showSpeaker && l.speaker.trim() ? l.speaker.trim() : '';
    const nameH = name ? size * 0.95 : 0;
    return { lines, px: size, lh, h: lines.length * lh + nameH, name, nameH };
  }

  private paintBlock(ctx: Ctx2D, p: SceneProject, st: SubtitleStyle, l: Line, b: ReturnType<ScenePainter['block']>, y: number, u: number, dev: Mat): void {
    px(ctx, dev);
    const cx = p.width / 2;
    ctx.font = this.font(st, b.px);
    const widths = b.lines.map((s) => ctx.measureText(s).width);
    const wide = Math.max(1, ...widths);
    const top = y + b.nameH;
    if (st.look === 'box') {
      const padX = b.px * 0.55; const padY = b.px * 0.22;
      ctx.fillStyle = st.edge;
      ctx.globalAlpha = 0.74;
      ctx.beginPath();
      ctx.roundRect(cx - wide / 2 - padX, top - padY, wide + padX * 2, b.lines.length * b.lh + padY * 2, b.px * 0.28);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    let left = st.typing ? typedCount(b.lines.reduce((n, s) => n + letters(s).length, 0), l.duration, u) : Infinity;
    const draw = (s: string, x: number, yy: number, size: number, outline: boolean): void => {
      if (outline) { ctx.lineWidth = size * 0.2; ctx.strokeStyle = st.edge; ctx.strokeText(s, x, yy); }
      ctx.fillStyle = st.color;
      ctx.fillText(s, x, yy);
    };
    b.lines.forEach((s, i) => {
      if (left <= 0) return;
      const cs = letters(s);
      const shown = left >= cs.length ? s : cs.slice(0, left).join('');
      left -= cs.length;
      draw(shown, cx - widths[i] / 2, top + b.lh * (i + 0.5), b.px, st.look === 'outline');
    });
    if (b.name) {
      const ns = b.px * 0.66;
      ctx.font = this.font(st, ns);
      const nw = ctx.measureText(b.name).width;
      const x = st.look === 'box' ? cx - wide / 2 - b.px * 0.4 : cx - nw / 2;
      draw(b.name, Math.max(p.width * 0.03, Math.min(x, p.width * 0.97 - nw)), y + b.nameH * 0.36, ns, true);
    }
  }
}

function fill(ctx: Ctx2D, w: number, h: number, color: string, alpha = 1): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;
}
function clipped(ctx: Ctx2D, path: (c: Ctx2D) => void, draw: () => void): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.beginPath();
  path(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

/** 全体の長さ（秒）。 */
export const sceneSeconds = (p: SceneProject): number => layoutOf(p).seconds;
