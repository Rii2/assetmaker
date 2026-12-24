// 1 コマを描く。プレビュー（画面の canvas）と書き出し（worker の OffscreenCanvas）が同じこの関数を通る。
// DOM は触らない（canvas を作る関数は受け取る）。キャラクターは rig の solve と drawItems で描く。
import { mul, applyMat, invert, translate } from '../rig/math.ts';
import { BitmapCache, drawItems } from '../rig/stage-draw.ts';
import { itemsBounds } from '../rig/raster.ts';
import { drawLit, releaseLit } from '../light/gl-lit.ts';
import type { ScreenPiece } from '../light/gl-lit.ts';
import { FLAT_NORMAL, HEIGHT_MAX_SIDE, fitSide, imageNormal } from '../light/height.ts';
import { partNormal } from '../light/parts.ts';
import type { LitSpace } from '../light/shade.ts';
import { RELIEF_DEFAULT, RELIEF_FLAT, reliefKey } from '../light/types.ts';
import type { FrameLighting, NormalMap } from '../light/types.ts';
import type { DrawItem } from '../rig/types.ts';
import type { Mat, Vec2 } from '../rig/types.ts';
import { autoSpot, layoutBubble, paintBubble } from './bubble.ts';
import type { Area, BubbleLayout, Head, Spot } from './bubble.ts';
import { effectLevel, paintEffect } from './effects.ts';
import { frameLighting, flickerAt, lightPoint, sampleLightKey } from './lights.ts';
import { PoseTrack } from './pose-track.ts';
import { FONT_STACK, FONT_WEIGHT, letters, typedCount, wrapText } from './text.ts';
import { layoutOf, planFrame, spillLines } from './timeline.ts';
import type { CutFrame } from './timeline.ts';
import type { ActorItem, CastMember, Cut, Effect, ImageAsset, ImageItem, Line, SceneItem, SceneLight, SceneProject, SubtitleStyle } from './types.ts';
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
  /** 字幕を描く（既定 true）。吹き出しは絵の一部なので、いつも描く。 */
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
  private readonly bubbles = new Map<string, { cut: Cut; cast: SceneProject['cast']; st: SubtitleStyle; w: number; h: number; fps: number; layout: BubbleLayout; at: Spot }>();
  private measure: Ctx2D | null = null;
  /** 網点は点が多いので、1 枚にして使い回す。 */
  private readonly tones = new Map<string, CanvasImageSource>();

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
    for (const [k, b] of [...this.bubbles]) if (b.cast !== p.cast || !p.cuts.includes(b.cut)) this.bubbles.delete(k);
  }
  /** frame より前に終わったカットの覚え書きを捨てる（頭から順に書き出すとき）。 */
  release(p: SceneProject, frame: number): void {
    for (const s of layoutOf(p).spans) if (s.start + s.frames + p.fps * 6 < frame) for (const it of s.cut.items) this.tracks.delete(`${s.cut.id}/${it.id}`);
  }
  dispose(): void { for (const c of this.bitmaps.values()) c.clear(); this.bitmaps.clear(); this.tracks.clear(); this.scratches.length = 0; this.wraps.clear(); this.bubbles.clear(); this.tones.clear(); releaseLit(); }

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
    const light = frameLighting(cut, t, v, p);
    const lit: Lit | null = light && { light, space: { ox: dev[4], oy: dev[5], kx: 1 / (dev[0] * p.height), ky: 1 / (dev[3] * p.height) } };
    if (lit) this.paintLitBackground(ctx, w, h, p, cut, v, dev, opt, lit); else this.paintBackground(ctx, w, h, p, cut, v, dev, opt);
    this.paintEffects(ctx, p, cut, t, dev, 'back');
    const glows = lit ? (cut.lighting?.lights ?? []).filter((l) => l.glow > 0 && !l.off && l.kind !== 'sun').sort((a, b) => b.depth - a.depth) : [];
    for (const it of drawOrder(cut.items)) {
      // 光の玉は、その奥行きの所に重ねる（人の後ろの光は、人に隠れる）
      while (glows.length && glows[0].depth >= it.depth) paintGlow(ctx, p, glows.shift()!, t, v, dev);
      if (!it.hidden) this.paintItem(ctx, w, h, p, cut, it, at.local, v, dev, it.unlit ? null : lit);
    }
    for (const l of glows) paintGlow(ctx, p, l, t, v, dev);
    this.paintEffects(ctx, p, cut, t, dev, 'front');
    if (opt.subtitles !== false) this.paintLines(ctx, p, cut, t, dev);
    this.paintBubbles(ctx, p, cut, at.local, dev);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
  }

  private paintEffects(ctx: Ctx2D, p: SceneProject, cut: Cut, t: number, dev: Mat, layer: 'back' | 'front'): void {
    for (const e of cut.effects) {
      if (e.layer !== layer || e.start >= cut.duration - 1e-9) continue;
      px(ctx, dev);
      ctx.globalAlpha = 1;
      if (e.kind === 'tone') this.paintTone(ctx, p, cut, e, t, dev);
      else paintEffect(ctx, p.width, p.height, e, t, cut.duration);
    }
  }

  private paintTone(ctx: Ctx2D, p: SceneProject, cut: Cut, e: Effect, t: number, dev: Mat): void {
    const k = effectLevel(e, t, cut.duration);
    if (k <= 0) return;
    const w = Math.round(p.width * dev[0]); const h = Math.round(p.height * dev[3]); const key = [e.color, e.amount, e.angle, w, h].join();
    let img = this.tones.get(key);
    if (!img) {
      const c = this.env.createCanvas(w, h);
      c.ctx.setTransform(dev[0], 0, 0, dev[3], 0, 0);
      paintEffect(c.ctx, p.width, p.height, { ...e, start: 0, duration: null }, 0, 1);
      if (this.tones.size >= 12) this.tones.delete(this.tones.keys().next().value!);
      img = c.source;
    }
    this.tones.delete(key); this.tones.set(key, img); // 使った順に並べて、古い物から捨てる
    ctx.globalAlpha = k;
    ctx.drawImage(img, 0, 0, p.width, p.height);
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

  /** 照明のあるカットの背景: いつもの背景を 1 枚に描いてから、板として光を当てる。凹凸のある絵なら、その上に絵だけをもう一度、凹凸つきで重ねる。 */
  private paintLitBackground(ctx: Ctx2D, w: number, h: number, p: SceneProject, cut: Cut, v: CutView, dev: Mat, opt: PaintOptions, lit: Lit): void {
    const bg = cut.bg;
    if (bg.kind === 'none') { this.paintBackground(ctx, w, h, p, cut, v, dev, opt); return; }
    const s = this.scratch(2, w, h);
    this.paintBackground(s.ctx, w, h, p, cut, v, dev, opt);
    const o = { ...lit, depth: bg.depth, backdrop: true }; const whole = { image: { data: NO_DATA, width: w, height: h }, normal: FLAT_NORMAL, x: 0, y: 0, m: IDENTITY, alpha: 1, source: { canvas: s.ctx.canvas, live: true } };
    drawLit(ctx, [whole], IDENTITY, o);
    const a = bg.kind === 'image' && !(bg.blur > 0) ? p.images.find((x) => x.id === bg.imageId) : undefined; const ph = a && this.photo(p, a);
    if (a && ph && ph.normal !== FLAT_NORMAL) drawLit(ctx, [this.photoPiece(a, ph)], mul(dev, backgroundMat(bg, a.width, a.height, v, p)), o);
  }

  /** 絵の写しとノーマルマップ（同じ絵と設定なら覚えた物）。まだ読めていなければ null。 */
  private photo(p: SceneProject, a: ImageAsset): Photo | null {
    const src = this.env.image(a);
    if (!src) return null;
    const map = a.normalId ? p.images.find((x) => x.id === a.normalId) : undefined; const mapSrc = map && this.env.image(map);
    const key = map && mapSrc ? `map|${map.id}` : a.relief ? reliefKey(a.relief) : 'auto';
    const old = photos.get(src);
    if (old?.key === key) return old;
    const canvas = old?.canvas ?? this.copyOf(src, a.width, a.height);
    if (!canvas) return null;
    let normal: NormalMap = FLAT_NORMAL;
    if (map && mapSrc) normal = this.pixelsOf(mapSrc, map.width, map.height, 2048) ?? FLAT_NORMAL;
    else {
      const small = a.relief && !(a.relief.strength > 0) ? null : this.pixelsOf(src, a.width, a.height, HEIGHT_MAX_SIDE);
      if (small) normal = imageNormal(small, a.relief ?? (seeThrough(small.data) ? RELIEF_DEFAULT : RELIEF_FLAT));
    }
    const ph: Photo = { key, canvas, normal };
    photos.set(src, ph);
    return ph;
  }
  private copyOf(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement | OffscreenCanvas | null {
    const c = this.env.createCanvas(w, h).ctx;
    c.drawImage(src, 0, 0, w, h);
    return c.canvas ?? null;
  }
  private pixelsOf(src: CanvasImageSource, w: number, h: number, max: number): NormalMap | null {
    const q = fitSide(w, h, max); const c = this.env.createCanvas(q.w, q.h).ctx;
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.drawImage(src, 0, 0, q.w, q.h);
    const d = typeof c.getImageData === 'function' ? c.getImageData(0, 0, q.w, q.h) : null;
    return d ? { data: d.data, width: q.w, height: q.h } : null;
  }
  private photoPiece(a: ImageAsset, ph: Photo, tile?: ScreenPiece['tile']): ScreenPiece {
    return { image: { data: NO_DATA, width: a.width, height: a.height }, normal: ph.normal, x: 0, y: 0, m: IDENTITY, alpha: 1, source: { canvas: ph.canvas, live: false }, ...(tile ? { tile } : {}) };
  }
  /** キャラを、パーツごとのノーマルマップつきで描く。 */
  private litActor(ctx: Ctx2D, items: readonly DrawItem[], member: CastMember, m: Mat, depth: number, lit: Lit, alpha: number): void {
    const r = member.relief ?? RELIEF_DEFAULT;
    drawLit(ctx, items.map((d): ScreenPiece => ({ image: d.attachment.image, normal: partNormal(member.character, d.slot, d.attachment, r), x: d.attachment.x, y: d.attachment.y, m: d.m, alpha: d.alpha, ...(d.mesh ? { mesh: d.mesh } : {}) })), m, { ...lit, depth }, alpha);
  }

  trackOf(p: SceneProject, cut: Cut, it: ActorItem, member: CastMember): PoseTrack {
    const key = `${cut.id}/${it.id}`;
    const own = cut.lines.filter((l) => l.actorId === it.id && l.start < cut.duration);
    // 前のカットからはみ出している声は、同じ出演者の 1 人目が話す
    const spill = cut.items.find((i) => isActor(i) && i.castId === it.castId)?.id === it.id ? spillLines(p, cut.id, it.castId) : [];
    const inp = { member, item: it, lines: spill.length ? [...spill, ...own] : own, fps: p.fps };
    let tr = this.tracks.get(key);
    if (!tr || !tr.matches(inp)) { tr = new PoseTrack(inp, tr); this.tracks.set(key, tr); }
    return tr;
  }

  private paintItem(ctx: Ctx2D, w: number, h: number, p: SceneProject, cut: Cut, it: SceneItem, local: number, v: CutView, dev: Mat, lit: Lit | null): void {
    const pl = samplePlace(it.keys, local / p.fps);
    if (pl.alpha <= 0) return;
    const view = mul(dev, viewMat(v, it.depth, p));
    if (!isActor(it)) {
      const a = p.images.find((x) => x.id === it.imageId);
      const src = a ? this.env.image(a) : null;
      if (!a || !src) return;
      const m = mul(view, imageMat(a.width, a.height, pl, p));
      const ph = lit && this.photo(p, a);
      if (lit && ph) { drawLit(ctx, [this.photoPiece(a, ph, it.scroll && tileOf(a.width, a.height, m, w, h, it.scroll, local / p.fps))], m, { ...lit, depth: it.depth }, pl.alpha); return; }
      px(ctx, m);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalAlpha = pl.alpha;
      if (it.scroll && pl.alpha < 1) {
        // 半透明: つなぎ目の重なりが濃くならないように、1 枚に並べてから薄くする
        const s = this.scratch(1, w, h);
        px(s.ctx, m); s.ctx.imageSmoothingEnabled = true; s.ctx.imageSmoothingQuality = 'high';
        tiled(s.ctx, src, a.width, a.height, m, w, h, it.scroll, local / p.fps);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(s.source, 0, 0);
      } else if (it.scroll) tiled(ctx, src, a.width, a.height, m, w, h, it.scroll, local / p.fps);
      else ctx.drawImage(src, 0, 0, a.width, a.height);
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
    if (lit) { this.litActor(ctx, solved.items, member, m, it.depth, lit, pl.alpha); return; }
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

  /** 口と顔（髪も含む）の場所（枠の画素）。居ない・見えない人は null。 */
  headOf(p: SceneProject, cut: Cut, itemId: string | null, local: number): Head | null {
    const it = cut.items.find((i) => i.id === itemId);
    if (!it || !isActor(it) || it.hidden) return null;
    const member = p.cast.find((c) => c.id === it.castId);
    const pl = samplePlace(it.keys, local / p.fps);
    if (!member || pl.alpha <= 0) return null;
    const track = this.trackOf(p, cut, it, member);
    const solved = track.solve(local);
    const m = mul(viewMat(cutView(cut, local / p.fps, p), it.depth, p), actorMat(track.character, pl, p));
    const face = itemsBounds(solved.items.filter((d) => /^(head|hair|ear)/.test(d.slot))) ?? itemsBounds(solved.items);
    if (!face) return null;
    const j = track.character.joints.mouth; const bone = solved.bones.mouth;
    const mouth = applyMat(m, j && bone ? applyMat(bone, j) : { x: face.x + face.w / 2, y: face.y + face.h * 0.7 });
    const cs = [[face.x, face.y], [face.x + face.w, face.y], [face.x, face.y + face.h], [face.x + face.w, face.y + face.h]].map(([x, y]) => applyMat(m, { x, y }));
    const x0 = Math.min(...cs.map((c) => c.x)); const x1 = Math.max(...cs.map((c) => c.x)); const y0 = Math.min(...cs.map((c) => c.y)); const y1 = Math.max(...cs.map((c) => c.y));
    return { mouth, face: { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 } };
  }

  /** 吹き出しの組み方と中心（枠の画素）。自動の場所は、話している間の顔をよけて決めて、出ている間は動かさない。 */
  bubbleOf(p: SceneProject, cut: Cut, l: Line): { layout: BubbleLayout; at: Spot } | null {
    const b = l.bubble;
    if (!b || !l.subtitle || l.text.trim() === '') return null;
    const key = `${cut.id}/${l.id}`; const old = this.bubbles.get(key);
    if (old && old.cut === cut && old.cast === p.cast && old.st === p.subtitle && old.w === p.width && old.h === p.height && old.fps === p.fps) return old;
    this.measure ??= this.env.createCanvas(4, 4).ctx;
    const layout = layoutBubble(this.measure, p.width, p.height, p.subtitle, b, l.text);
    const n = cut.lines.indexOf(l);
    // 話している間の頭・中ほど・終わりの顔をよける（カメラや人が動いても重ならないように）
    const a = Math.round(l.start * p.fps); const z = Math.max(a, Math.round(Math.min(cut.duration, l.start + l.duration) * p.fps) - 1); const when = [...new Set([a, Math.round((a + z) / 2), z])];
    // 先に出ている吹き出しをよける
    const taken: Area[] = b.at ? [] : cut.lines.slice(0, Math.max(0, n)).filter((o) => o.start + o.duration > l.start + 1e-6).map((o) => this.bubbleOf(p, cut, o)).filter((o) => o !== null).map((o) => ({ ...o.at, w: o.layout.w, h: o.layout.h }));
    const at = b.at ? { x: b.at.x * p.width, y: b.at.y * p.height } : autoSpot(p.width, p.height, layout, this.headOf(p, cut, l.actorId, when[when.length >> 1]), when.flatMap((f) => cut.items.map((i) => { const h = this.headOf(p, cut, i.id, f); return h && { ...h.face, own: i.id === l.actorId }; })).filter((f) => f !== null), taken);
    const v = { cut, cast: p.cast, st: p.subtitle, w: p.width, h: p.height, fps: p.fps, layout, at };
    this.bubbles.set(key, v);
    return v;
  }
  /** 今出ているセリフか。 */
  static showing(l: Line, cut: Cut, t: number): boolean { return l.subtitle && l.start < cut.duration && l.text.trim() !== '' && t >= l.start - 1e-9 && t < l.start + l.duration - 1e-9; }

  private paintBubbles(ctx: Ctx2D, p: SceneProject, cut: Cut, local: number, dev: Mat): void {
    const t = local / p.fps;
    for (const l of cut.lines) {
      if (!l.bubble || !ScenePainter.showing(l, cut, t)) continue;
      const b = this.bubbleOf(p, cut, l);
      if (!b) continue;
      px(ctx, dev);
      const who = this.headOf(p, cut, l.actorId, local);
      paintBubble(ctx, p.subtitle, l.bubble, b.layout, b.at, who && { ...who.mouth, r: Math.min(who.face.w, who.face.h) * 0.42 }, t - l.start, l.duration);
    }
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
    const on = cut.lines.filter((l) => !l.bubble && ScenePainter.showing(l, cut, t));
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

interface Lit { light: FrameLighting; space: LitSpace }
/** 復号した絵 → 照明で使う写しとノーマルマップ（画面と一覧の小さな絵で分け合う）。 */
const photos = new WeakMap<CanvasImageSource, Photo>();
interface Photo { key: string; canvas: HTMLCanvasElement | OffscreenCanvas; normal: NormalMap }
const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
const NO_DATA = new Uint8ClampedArray(0);
/** 透ける所のある絵か（1% 以上）。 */
function seeThrough(d: Uint8ClampedArray): boolean { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 128) n++; return n > d.length / 400; }
/** 光の玉（にじみ）。 */
function paintGlow(ctx: Ctx2D, p: SceneProject, l: SceneLight, t: number, v: CutView, dev: Mat): void {
  const k = Math.min(1, sampleLightKey(l.keys, t).level * flickerAt(l, t) * l.glow);
  if (k <= 0) return;
  const c = applyMat(dev, lightPoint(l, t, v, p)); const vm = viewMat(v, l.depth, p); const r = Math.max(1, l.radius * 0.55 * p.height * Math.sqrt(Math.abs(vm[0] * vm[3] - vm[1] * vm[2])) * dev[3]);
  const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(l.color.slice(i, i + 2), 16));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
  for (const [at, a] of [[0, 1], [0.06, 0.8], [0.2, 0.36], [0.5, 0.1], [1, 0]] as const) g.addColorStop(at, `rgba(${cr},${cg},${cb},${a * k})`);
  ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = g; ctx.fillRect(c.x - r, c.y - r, r * 2, r * 2); ctx.restore();
}
/** 流れる絵を 1 枚で描くための範囲（絵の幅・高さを 1 とした数）。 */
function tileOf(iw: number, ih: number, m: Mat, w: number, h: number, scroll: NonNullable<ImageItem['scroll']>, t: number): NonNullable<ScreenPiece['tile']> | undefined {
  if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-9) return undefined;
  const sec = t + (scroll.from ?? 0); const inv = invert(m); const c = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => applyMat(inv, { x, y })); const xs = c.map((q) => q.x / iw); const ys = c.map((q) => q.y / ih);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), wrapX: scroll.x !== 0, wrapY: scroll.y !== 0, dx: scroll.x * sec - Math.floor(scroll.x * sec), dy: scroll.y * sec - Math.floor(scroll.y * sec) };
}

/** 流れる絵: 枠を埋めるだけ並べて描く。t = カットの中の秒。m = 絵の画素 → 描く画素。 */
function tiled(ctx: Ctx2D, src: CanvasImageSource, iw: number, ih: number, m: Mat, w: number, h: number, scroll: NonNullable<ImageItem['scroll']>, t: number): void {
  const sec = t + (scroll.from ?? 0); const ox = scroll.x * sec; const oy = scroll.y * sec; const alongX = scroll.x !== 0; const alongY = scroll.y !== 0;
  if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-9) return;
  const inv = invert(m); const c = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => applyMat(inv, { x, y }));
  const range = (v: number[], size: number, o: number, on: boolean): [number, number, number] => {
    if (!on) return [0, 0, 0];
    const f = (o - Math.floor(o)) * size;
    const a = Math.floor((Math.min(...v) - f) / size);
    return [a, Math.min(a + (alongX && alongY ? 120 : 400), Math.floor((Math.max(...v) - f) / size)), f];
  };
  const [x0, x1, fx] = range(c.map((q) => q.x), iw, ox, alongX); const [y0, y1, fy] = range(c.map((q) => q.y), ih, oy, alongY);
  // つなぎ目に細い線が出ないように、描く画素で 1 つぶんだけ重ねる
  const e = 1 / Math.max(1e-6, Math.hypot(m[0], m[1]));
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) ctx.drawImage(src, i * iw + fx, j * ih + fy, iw + (i < x1 ? e : 0), ih + (j < y1 ? e : 0));
}

/** 全体の長さ（秒）。 */
export const sceneSeconds = (p: SceneProject): number => layoutOf(p).seconds;
