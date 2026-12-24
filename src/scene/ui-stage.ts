// 中央の画面: 絵（書き出しと同じ paintFrame）・置いた物を引く操作・再生の帯・タイムラインの置き場。
import { applyMat, invert } from '../rig/math.ts';
import type { Vec2 } from '../rig/types.ts';
import { h } from '../rig/ui-motion-dom.ts';
import { camera, cutOf, place, setEffect, setLine } from './edit.ts';
import { effectInfo } from './effects.ts';
import { lightPoint, placeLight, sampleLightKey } from './lights.ts';
import { pickedLight } from './ui-form.ts';
import type { SceneMedia } from './media.ts';
import { ScenePainter } from './paint.ts';
import type { ScenePlayer } from './player.ts';
import type { SceneStore } from './store.ts';
import { clockText, layoutOf, spanOfCut } from './timeline.ts';
import type { Effect, Line, PlaceKey, SceneItem, SceneLight, SceneProject } from './types.ts';
import { cutView, drawOrder, sampleCamera, samplePlace, viewMat } from './view.ts';

const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13M16 5.5v13"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 6v12M18 6l-8 6 8 6z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 6v12M6 6l8 6-8 6z"/></svg>',
  loop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/></svg>',
  sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></svg>',
  mute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4zM17 9.5l5 5M22 9.5l-5 5"/></svg>',
  cam: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h12v10H3zM15 11l6-3v8l-6-3z"/></svg>',
  key: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l8 8-8 8-8-8z"/></svg>',
};

export interface StageHost {
  root: HTMLElement;
  store: SceneStore;
  media: SceneMedia;
  player: ScenePlayer;
  seek(frame: number): void;
  toggle(): void;
  empty: { sample(): void; cast(): void; open(): void };
  zoom(k: number): void;
  zoomFit(): void;
  /** 描き残したカットの小さな絵を、もう一度求めてほしい。 */
  thumbsReady(): void;
  /** 「このカットを繰り返す」を切り替えた（再生範囲の出し方が変わる）。 */
  loopChanged(): void;
}
export interface SceneStage {
  readonly timelineHost: HTMLElement;
  readonly painter: ScenePainter;
  readonly dragging: boolean;
  /** カメラを動かすモード。 */
  readonly cameraMode: boolean;
  /** 「このカットを繰り返す」。再生範囲とは、後から選んだ方が効く。 */
  readonly cutLoop: boolean;
  /** 再生範囲を選んだ: 「このカットを繰り返す」をやめて、範囲を繰り返す。 */
  useRange(): void;
  setCameraMode(on: boolean): void;
  draw(): void;
  sync(): void;
  nudge(dx: number, dy: number): boolean;
  thumb(cutId: string, hgt: number): HTMLCanvasElement | null;
  cancel(): boolean;
  setActive(on: boolean): void;
  dispose(): void;
}

type Mode = 'move' | 'scale' | 'rotate' | 'camera' | 'bubble' | 'effect' | 'light';
interface Drag { cutId: string; pointer: number; mode: Mode; x: number; y: number; base: SceneProject; next: SceneProject | null; itemId: string | null; at: { x: number; y: number; size: number; rot: number; zoom: number }; center: Vec2; label: string; other: string | undefined }

export function createSceneStage(host: StageHost): SceneStage {
  const { store, media, player } = host;
  const root = host.root;
  root.classList.add('sg-root');
  const view = h('div', 'sg-view');
  const canvas = h('canvas', 'sg-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  const over = h('canvas', 'sg-over');
  over.setAttribute('aria-hidden', 'true');
  const info = h('div', 'sg-info');
  const camNote = h('div', 'sg-camnote', 'カメラを動かしています');
  camNote.hidden = true;
  const empty = h('div', 'sg-empty');
  const emptyBtns = h('div', 'sg-empty-btns');
  const mk = (t: string, cls: string, run: () => void): HTMLButtonElement => { const b = h('button', `btn btn-sm ${cls}`, t); b.type = 'button'; b.addEventListener('click', run); emptyBtns.append(b); return b; };
  mk('サンプルで試す', 'btn-primary', () => host.empty.sample());
  mk('アニメのキャラを入れる', 'btn-secondary', () => host.empty.cast());
  mk('作品を開く', 'btn-secondary', () => host.empty.open());
  empty.append(h('p', 'sg-empty-title', 'カットに絵やキャラを置く'), emptyBtns);
  view.append(canvas, over, info, camNote, empty);

  const bar = h('div', 'sg-bar');
  const btn = (cls: string, icon: string, tip: string, run: () => void): HTMLButtonElement => {
    const b = h('button', `sg-btn ${cls}`);
    b.type = 'button'; b.innerHTML = icon; b.dataset.tip = tip; b.setAttribute('aria-label', tip);
    b.addEventListener('click', run);
    return b;
  };
  const cutStep = (d: number): void => {
    const l = layoutOf(store.project); const i = l.spans.findIndex((s) => s.cut.id === store.view.cutId); const s = l.spans[i];
    const to = d < 0 && store.view.frame > s.start + 2 ? s : l.spans[Math.max(0, Math.min(l.spans.length - 1, i + d))];
    host.seek(to.start);
  };
  const prevB = btn('', ICON.prev, '前のカット', () => cutStep(-1));
  const playB = btn('sg-play', ICON.play, '再生（Space）', () => host.toggle());
  const nextB = btn('', ICON.next, '次のカット', () => cutStep(1));
  const loopB = btn('sg-opt', ICON.loop, '今のカットを繰り返す', () => { loopOn = !loopOn; sync(); host.loopChanged(); });
  const muteB = btn('sg-opt', ICON.sound, '音を消す', () => { player.muted = !player.muted; sync(); });
  const time = h('span', 'sg-time');
  const keyB = btn('', ICON.key, '動かしたらキーを打つ', () => store.setView({ autoKey: !store.view.autoKey }));
  const camB = btn('', ICON.cam, 'カメラを動かす（C）', () => setCameraMode(!cameraMode));
  const zoomBox = h('span', 'sg-zoom');
  const zb = (t: string, tip: string, run: () => void): void => { const b = h('button', 'sg-btn sg-txt', t); b.type = 'button'; b.dataset.tip = tip; b.setAttribute('aria-label', tip); b.addEventListener('click', run); zoomBox.append(b); };
  zb('−', 'タイムラインを縮める', () => host.zoom(1 / 1.5));
  zb('＋', 'タイムラインを広げる', () => host.zoom(1.5));
  zb('全体', '全体を幅に合わせる', () => host.zoomFit());
  bar.append(prevB, playB, nextB, loopB, muteB, time, h('span', 'sg-gap'), camB, keyB, zoomBox);
  const timelineHost = h('div', 'sg-timeline');
  root.append(view, bar, timelineHost);

  const mkCanvas = (w: number, hh: number): { ctx: CanvasRenderingContext2D; source: HTMLCanvasElement } => { const c = document.createElement('canvas'); c.width = w; c.height = hh; return { ctx: c.getContext('2d')!, source: c }; };
  const painter = new ScenePainter({ createCanvas: mkCanvas, image: (a) => media.image(a) });
  const thumbPainter = new ScenePainter({ createCanvas: mkCanvas, image: (a) => media.image(a) });
  const ctx = canvas.getContext('2d')!;
  const octx = over.getContext('2d')!;

  let active = false;
  let cameraMode = false;
  let loopOn = false;
  let drag: Drag | null = null;
  let raf = 0;
  /** 画面の 1 px = 枠の何画素か（CSS px）。 */
  let k = 1;

  const local = (): { cutId: string; t: number; frame: number; start: number } => {
    const l = layoutOf(store.project); const s = spanOfCut(l, store.view.cutId) ?? l.spans[0];
    const f = Math.max(0, Math.min(s.frames - 1, store.view.frame - s.start));
    return { cutId: s.cut.id, t: f / store.project.fps, frame: f, start: s.start };
  };
  const pickedId = (): string | null => { const v = store.view.pick; return v.kind === 'item' ? v.id : v.kind === 'motion' || v.kind === 'face' || v.kind === 'skin' ? v.itemId : v.kind === 'key' ? v.who : null; };

  function resize(): void {
    const p = store.project;
    const W = Math.max(10, view.clientWidth - 24); const H = Math.max(10, view.clientHeight - 24);
    const s = Math.min(W / p.width, H / p.height);
    const cw = Math.max(1, Math.floor(p.width * s)); const ch = Math.max(1, Math.floor(p.height * s));
    k = p.width / cw;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.min(p.width, Math.round(cw * dpr)); const bh = Math.round((bw * p.height) / p.width);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    canvas.style.width = `${cw}px`; canvas.style.height = `${ch}px`;
    const x = Math.round((view.clientWidth - cw) / 2); const y = Math.round((view.clientHeight - ch) / 2);
    canvas.style.left = `${x}px`; canvas.style.top = `${y}px`;
    const ow = Math.round(view.clientWidth * dpr); const oh = Math.round(view.clientHeight * dpr);
    if (over.width !== ow || over.height !== oh) { over.width = ow; over.height = oh; }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ox = x; oy = y;
  }
  let ox = 0; let oy = 0;
  const near = (a: Vec2, b: Vec2, r = 11): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= r;
  const toView = (q: Vec2): Vec2 => ({ x: ox + q.x / k, y: oy + q.y / k });

  interface Box { pts: Vec2[]; center: Vec2; rot: Vec2 }
  function boxOf(it: SceneItem): Box | null {
    const p = store.project; const lo = local(); const cut = cutOf(p, lo.cutId)!;
    const c = painter.itemCorners(p, cut, it, lo.frame);
    if (!c) return null;
    const pts = c.map(toView);
    const center = { x: (pts[0].x + pts[2].x) / 2, y: (pts[0].y + pts[2].y) / 2 };
    const top = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const len = Math.hypot(top.x - center.x, top.y - center.y) || 1;
    return { pts, center, rot: { x: top.x + ((top.x - center.x) / len) * 22, y: top.y + ((top.y - center.y) / len) * 22 } };
  }
  // ---- 吹き出し・効果の中心 ----
  /** 今出ている吹き出し（手前から）。at・w・h は枠の画素。 */
  function bubbles(): { l: Line; x: number; y: number; w: number; h: number }[] {
    const p = store.project; const lo = local(); const cut = cutOf(p, lo.cutId)!; const out: { l: Line; x: number; y: number; w: number; h: number }[] = [];
    for (const l of cut.lines) { if (!l.bubble || !ScenePainter.showing(l, cut, lo.t)) continue; const b = painter.bubbleOf(p, cut, l); if (b) out.unshift({ l, ...b.at, w: b.layout.w, h: b.layout.h }); }
    return out;
  }
  const bubbleAt = (q: Vec2): ReturnType<typeof bubbles>[number] | undefined => bubbles().find((b) => { const c = toView(b); return Math.abs(q.x - c.x) < b.w / k / 2 && Math.abs(q.y - c.y) < b.h / k / 2; });
  /** 選んでいる効果のうち、中心を持つ物。 */
  const pickedFx = (): Effect | null => { const v = store.view.pick; const e = v.kind === 'effect' ? cutOf(store.project, store.view.cutId)?.effects.find((x) => x.id === v.id) : undefined; return e && effectInfo(e.kind).has.includes('center') ? e : null; };
  const fxPoint = (e: Effect): Vec2 => toView({ x: e.x * store.project.width, y: e.y * store.project.height });
  /** 動かせる照明の印（「照明」の段を開いている間か、照明を選んでいる間だけ出す）。手前 = 選んでいる物。 */
  function lamps(): { l: SceneLight; at: Vec2; on: boolean }[] {
    const sel = pickedLight(store); const p = store.project; const lo = local(); const cut = cutOf(p, lo.cutId)!;
    if (!cut.lighting?.on || (store.view.step !== 6 && !sel)) return [];
    const v = cutView(cut, lo.t, p);
    return cut.lighting.lights.map((l) => ({ l, at: clampIn(toView(lightPoint(l, lo.t, v, p))), on: l.id === sel })).sort((a, b) => Number(b.on) - Number(a.on));
  }
  /** 枠の外にある光も掴めるよう、印は見えている所の端で止める。 */
  const clampIn = (q: Vec2): Vec2 => ({ x: Math.min(view.clientWidth - 14, Math.max(14, q.x)), y: Math.min(view.clientHeight - 14, Math.max(14, q.y)) });
  const lampAt = (q: Vec2): ReturnType<typeof lamps>[number] | undefined => lamps().find((x) => near(q, x.at, 15));
  function drawLamps(accent: string): void {
    const p = store.project; const lo = local(); const cut = cutOf(p, lo.cutId)!;
    for (const { l, at, on } of lamps().reverse()) {
      octx.save(); octx.globalAlpha = l.off ? 0.45 : 1; octx.lineWidth = on ? 2.5 : 1.5;
      if (on && l.keys.length > 1) {
        octx.strokeStyle = accent; octx.setLineDash([4, 4]); octx.beginPath();
        for (let i = 0; i <= 48; i++) { const k = sampleLightKey(l.keys, (cut.duration * i) / 48); const w = { x: k.x * p.width, y: k.y * p.height }; const q = toView(l.kind === 'sun' ? w : applyMat(viewMat(cutView(cut, lo.t, p), l.depth, p), w)); if (i) octx.lineTo(q.x, q.y); else octx.moveTo(q.x, q.y); }
        octx.stroke(); octx.setLineDash([]);
      }
      if (on && l.kind !== 'sun') {
        // 届く広さ・スポットの向き
        const m = viewMat(cutView(cut, lo.t, p), l.depth, p); const z = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])); const r = (l.radius * p.height * z) / k; const c = toView(lightPoint(l, lo.t, cutView(cut, lo.t, p), p));
        octx.strokeStyle = accent; octx.setLineDash([3, 5]); octx.lineWidth = 1; octx.beginPath();
        if (l.kind === 'spot') { const a = ((l.angle + cutView(cut, lo.t, p).rot) * Math.PI) / 180; const h2 = (l.cone * Math.PI) / 360; octx.moveTo(c.x, c.y); octx.arc(c.x, c.y, r, a - h2, a + h2); octx.closePath(); } else octx.arc(c.x, c.y, r, 0, Math.PI * 2);
        octx.stroke(); octx.setLineDash([]);
      }
      const R = on ? 10 : 8;
      octx.lineWidth = on ? 2.5 : 1.5; octx.strokeStyle = on ? accent : '#111318'; octx.fillStyle = l.color;
      octx.beginPath();
      if (l.kind === 'sun') octx.rect(at.x - R * 0.85, at.y - R * 0.85, R * 1.7, R * 1.7); else octx.arc(at.x, at.y, R, 0, Math.PI * 2);
      octx.fill(); octx.stroke();
      octx.strokeStyle = '#ffffff'; octx.lineWidth = 1; octx.beginPath();
      if (l.kind === 'sun') octx.rect(at.x - R * 0.85 - 2.5, at.y - R * 0.85 - 2.5, R * 1.7 + 5, R * 1.7 + 5); else octx.arc(at.x, at.y, R + 2.5, 0, Math.PI * 2);
      octx.stroke(); octx.restore();
    }
  }
  /** 選んでいる吹き出し（出ていれば）。口を選んでいる時は、そのセリフの物。 */
  const pickedBubble = (): ReturnType<typeof bubbles>[number] | undefined => { const v = store.view.pick; const id = v.kind === 'line' ? v.id : v.kind === 'mouth' ? v.lineId : null; return id === null ? undefined : bubbles().find((b) => b.l.id === id); };
  function overlay(): void {
    octx.clearRect(0, 0, view.clientWidth, view.clientHeight);
    if (player.playing) return;
    const css = getComputedStyle(root);
    const accent = css.getPropertyValue('--accent').trim() || css.color;
    if (cameraMode) {
      octx.strokeStyle = accent; octx.lineWidth = 2;
      octx.strokeRect(ox + 1, oy + 1, store.project.width / k - 2, store.project.height / k - 2);
      octx.lineWidth = 1; octx.beginPath();
      const w = store.project.width / k; const hh = store.project.height / k;
      for (const u of [1 / 3, 2 / 3]) { octx.moveTo(ox + w * u, oy); octx.lineTo(ox + w * u, oy + hh); octx.moveTo(ox, oy + hh * u); octx.lineTo(ox + w, oy + hh * u); }
      octx.globalAlpha = 0.5; octx.stroke(); octx.globalAlpha = 1;
      return;
    }
    drawLamps(accent);
    octx.strokeStyle = accent; octx.lineWidth = 1.5;
    const bb = pickedBubble();
    if (bb) { const c = toView(bb); octx.setLineDash([5, 4]); octx.strokeRect(c.x - bb.w / k / 2 - 4, c.y - bb.h / k / 2 - 4, bb.w / k + 8, bb.h / k + 8); octx.setLineDash([]); return; }
    const fx = pickedFx();
    if (fx) { const c = fxPoint(fx); octx.beginPath(); octx.arc(c.x, c.y, 8, 0, Math.PI * 2); octx.moveTo(c.x - 14, c.y); octx.lineTo(c.x + 14, c.y); octx.moveTo(c.x, c.y - 14); octx.lineTo(c.x, c.y + 14); octx.stroke(); return; }
    const id = pickedId();
    const it = id ? cutOf(store.project, store.view.cutId)?.items.find((x) => x.id === id) : null;
    const b = it ? boxOf(it) : null;
    if (!it || !b) return;
    octx.strokeStyle = accent; octx.fillStyle = css.getPropertyValue('--surface').trim() || '#fff'; octx.lineWidth = 1.5;
    octx.beginPath();
    b.pts.forEach((q, i) => (i ? octx.lineTo(q.x, q.y) : octx.moveTo(q.x, q.y)));
    octx.closePath(); octx.stroke();
    octx.beginPath(); octx.moveTo((b.pts[0].x + b.pts[1].x) / 2, (b.pts[0].y + b.pts[1].y) / 2); octx.lineTo(b.rot.x, b.rot.y); octx.stroke();
    for (const q of b.pts) { octx.beginPath(); octx.rect(q.x - 4.5, q.y - 4.5, 9, 9); octx.fill(); octx.stroke(); }
    octx.beginPath(); octx.arc(b.rot.x, b.rot.y, 5, 0, Math.PI * 2); octx.fill(); octx.stroke();
    // 動く道すじ
    if (it.keys.length > 1) {
      const p = store.project; const cut = cutOf(p, store.view.cutId)!;
      octx.beginPath(); octx.setLineDash([4, 4]);
      const n = 48;
      for (let i = 0; i <= n; i++) {
        const t = (cut.duration * i) / n; const pl = samplePlace(it.keys, t);
        const q = toView(applyMat(viewMat(cutView(cut, local().t, p), it.depth, p), { x: pl.x * p.width, y: pl.y * p.height }));
        if (i) octx.lineTo(q.x, q.y); else octx.moveTo(q.x, q.y);
      }
      octx.stroke(); octx.setLineDash([]);
    }
  }

  function paint(): void {
    if (!active || view.clientWidth < 20 || view.clientHeight < 20) return;
    resize();
    painter.paintFrame(ctx, canvas.width, canvas.height, store.project, store.view.frame, { transparent: true });
    overlay();
  }
  function draw(): void { cancelAnimationFrame(raf); raf = requestAnimationFrame(paint); }

  /** ボタンの絵。同じ絵なら作り直さない（再生中はコマごとに呼ばれる。押している間に的が消えると、click が来ない = 止められない）。 */
  const icons = new Map<HTMLElement, string>();
  const setIcon = (b: HTMLElement, icon: string): void => { if (icons.get(b) !== icon) { icons.set(b, icon); b.innerHTML = icon; } };
  function sync(): void {
    const p = store.project; const v = store.view; const l = layoutOf(p);
    const s = spanOfCut(l, v.cutId) ?? l.spans[0];
    player.loop = loopOn ? { from: s.start, to: s.start + s.frames } : v.range ? { from: v.range[0], to: v.range[1] } : null;
    info.textContent = `${p.width}×${p.height}・${p.fps} fps・カット ${s.index + 1} / ${p.cuts.length}`;
    time.textContent = `${clockText(v.frame / p.fps)} / ${clockText(l.seconds)}`;
    canvas.setAttribute('aria-label', `プレビュー: ${s.cut.name}`);
    setIcon(playB, v.playing ? ICON.pause : ICON.play);
    const pt = v.playing ? '止める（Space）' : '再生（Space）';
    playB.dataset.tip = pt; playB.setAttribute('aria-label', pt);
    loopB.setAttribute('aria-pressed', String(loopOn));
    setIcon(muteB, player.muted ? ICON.mute : ICON.sound);
    const mt = player.muted ? '音を出す' : '音を消す';
    muteB.dataset.tip = mt; muteB.setAttribute('aria-label', mt);
    keyB.setAttribute('aria-pressed', String(v.autoKey));
    camB.setAttribute('aria-pressed', String(cameraMode));
    camNote.hidden = !cameraMode || v.playing;
    empty.hidden = p.cast.length + p.images.length > 0 || p.cuts.some((c) => c.items.length > 0 || c.lines.length > 0);
    root.classList.toggle('is-camera', cameraMode);
  }
  function setCameraMode(on: boolean): void {
    if (cameraMode === on) return;
    cameraMode = on;
    if (on) store.setView({ pick: { kind: 'camera' }, step: 2 });
    sync(); draw();
  }

  // ---- 引く ----
  const inside = (pts: readonly Vec2[], q: Vec2): boolean => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (pts[i].y > q.y !== pts[j].y > q.y && q.x < ((pts[j].x - pts[i].x) * (q.y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) c = !c;
    return c;
  };
  const pos = (e: MouseEvent): Vec2 => { const r = view.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  /** q にある物（手前から）。 */
  function hits(q: Vec2): SceneItem[] {
    const cut = cutOf(store.project, store.view.cutId)!;
    const list = drawOrder(cut.items).filter((i) => !i.hidden).reverse();
    return list.filter((i) => { const b = boxOf(i); return !!b && inside(b.pts, q); });
  }
  const area = (e: Event): boolean => e.target === canvas || e.target === over || e.target === view;

  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !area(e)) return;
    canvas.focus({ preventScroll: true });
    if (store.view.playing) { host.toggle(); return; }
    const q = pos(e); const p = store.project; const lo = local(); const cut = cutOf(p, lo.cutId)!;
    const begin = (mode: Mode, it: SceneItem | null, center: Vec2, other?: string): void => {
      const pl = it ? samplePlace(it.keys, lo.t) : null; const cam = sampleCamera(cut.camera, lo.t);
      drag = { cutId: lo.cutId, pointer: e.pointerId, mode, x: q.x, y: q.y, base: p, next: null, itemId: it?.id ?? null, at: pl ? { x: pl.x, y: pl.y, size: pl.size, rot: pl.rot, zoom: 1 } : { x: cam.x, y: cam.y, size: 1, rot: cam.rot, zoom: cam.zoom }, center, label: '', other };
      try { view.setPointerCapture(e.pointerId); } catch { /* 合成の操作では持てない */ }
      e.preventDefault();
    };
    if (cameraMode) { begin('camera', null, q); return; }
    const lamp = lampAt(q);
    if (lamp) {
      if (!lamp.on || store.view.step !== 6) store.setView({ pick: { kind: 'light', id: lamp.l.id }, step: 6 });
      const s = sampleLightKey(lamp.l.keys, lo.t); begin('light', null, q); drag = { ...drag!, itemId: lamp.l.id, at: { x: s.x, y: s.y, size: 1, rot: 0, zoom: 1 } };
      return;
    }
    const fx = pickedFx();
    if (fx && near(q, fxPoint(fx), 16)) { begin('effect', null, q); drag = { ...drag!, itemId: fx.id, at: { x: fx.x, y: fx.y, size: 1, rot: 0, zoom: 1 } }; return; }
    const bub = bubbleAt(q);
    if (bub) {
      if (store.view.pick.kind !== 'line' || store.view.pick.id !== bub.l.id) store.setView({ pick: { kind: 'line', id: bub.l.id }, step: 4 });
      begin('bubble', null, q); drag = { ...drag!, itemId: bub.l.id, at: { x: bub.x / p.width, y: bub.y / p.height, size: 1, rot: 0, zoom: 1 } };
      return;
    }
    const cur = cut.items.find((i) => i.id === pickedId());
    const b = cur ? boxOf(cur) : null;
    if (cur && b) {
      const foot = anchorOf(cur, lo.t);
      if (near(q, b.rot)) { begin('rotate', cur, foot); return; }
      if (b.pts.some((c) => near(q, c))) { begin('scale', cur, foot); return; }
    }
    // 今選んでいる物はそのまま掴める。引かずに離したら、その下（いちばん奥なら手前）の物を選ぶ
    const at = hits(q); const i = at.findIndex((x) => x.id === cur?.id); const it = at[Math.max(0, i)];
    if (!it) { store.setView({ pick: { kind: 'none' } }); return; }
    if (pickedId() !== it.id) store.setView({ pick: { kind: 'item', id: it.id }, step: 3 });
    begin('move', it, q, i >= 0 && at.length > 1 ? at[(i + 1) % at.length].id : undefined);
  });
  /** 置き場所の点（足もと・絵の中心）の、画面の位置。 */
  function anchorOf(it: SceneItem, t: number): Vec2 {
    const p = store.project; const cut = cutOf(p, store.view.cutId)!; const pl = samplePlace(it.keys, t);
    return toView(applyMat(viewMat(cutView(cut, t, p), it.depth, p), { x: pl.x * p.width, y: pl.y * p.height }));
  }
  view.addEventListener('pointermove', (e) => {
    const q = pos(e);
    if (!drag || e.pointerId !== drag.pointer) {
      if (cameraMode || store.view.playing || !area(e)) { view.style.cursor = ''; return; }
      const cur = cutOf(store.project, store.view.cutId)?.items.find((i) => i.id === pickedId());
      const b = cur ? boxOf(cur) : null;
      view.style.cursor = lampAt(q) ? 'move' : b && near(q, b.rot) ? 'grab' : b && b.pts.some((c) => near(q, c)) ? 'nwse-resize' : bubbleAt(q) || (pickedFx() && near(q, fxPoint(pickedFx()!), 16)) || hits(q).length ? 'move' : '';
      return;
    }
    const d = drag; const p = d.base; const lo = local(); const cut = cutOf(p, d.cutId)!;
    if (lo.cutId !== d.cutId) return; // 引いている途中でほかのカットへ移った

    const dx = q.x - d.x; const dy = q.y - d.y;
    if (!d.next && Math.hypot(dx, dy) < 3) return;
    const auto = store.view.autoKey;
    if (d.mode === 'light') {
      const l = cut.lighting?.lights.find((x) => x.id === d.itemId);
      if (!l) return;
      let mx = (dx * k) / p.width; let my = (dy * k) / p.height;
      if (l.kind !== 'sun') { const inv = invert(viewMat(cutView(cut, lo.t, p), l.depth, p)); const o = applyMat(inv, { x: 0, y: 0 }); const w = applyMat(inv, { x: dx * k, y: dy * k }); mx = (w.x - o.x) / p.width; my = (w.y - o.y) / p.height; }
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) my = 0; else mx = 0; }
      d.next = placeLight(p, lo.cutId, l.id, lo.t, { x: d.at.x + mx, y: d.at.y + my }, auto); d.label = '照明を動かす';
    } else if (d.mode === 'effect' || d.mode === 'bubble') {
      const x = d.at.x + (dx * k) / p.width; const y = d.at.y + (dy * k) / p.height;
      if (d.mode === 'effect') { d.next = setEffect(p, lo.cutId, d.itemId!, { x, y }); d.label = '効果の中心'; } else {
        const l = cut.lines.find((z) => z.id === d.itemId)!;
        d.next = setLine(p, lo.cutId, l.id, { bubble: { ...l.bubble!, at: { x, y } } }); d.label = '吹き出しの場所';
      }
    } else if (d.mode === 'camera') {
      const rot = (sampleCamera(cut.camera, lo.t).rot * Math.PI) / 180; const co = Math.cos(rot); const si = Math.sin(rot);
      const wx = (dx * co - dy * si) * k; const wy = (dx * si + dy * co) * k;
      d.next = camera(p, lo.cutId, lo.t, { x: d.at.x - wx / p.width / d.at.zoom, y: d.at.y - wy / p.height / d.at.zoom }, auto); d.label = 'カメラを動かす';
    } else {
      const it = cut.items.find((i) => i.id === d.itemId)!;
      let patch: Partial<Omit<PlaceKey, 't'>>;
      if (d.mode === 'move') {
        const inv = invert(viewMat(cutView(cut, lo.t, p), it.depth, p));
        const o = applyMat(inv, { x: 0, y: 0 }); const w = applyMat(inv, { x: dx * k, y: dy * k });
        let mx = (w.x - o.x) / p.width; let my = (w.y - o.y) / p.height;
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) my = 0; else mx = 0; }
        patch = { x: d.at.x + mx, y: d.at.y + my }; d.label = '置き場所';
      } else if (d.mode === 'scale') {
        const a = Math.max(6, Math.hypot(d.x - d.center.x, d.y - d.center.y)); const b2 = Math.hypot(q.x - d.center.x, q.y - d.center.y);
        patch = { size: (d.at.size * b2) / a }; d.label = '大きさ';
      } else {
        const a = Math.atan2(d.y - d.center.y, d.x - d.center.x); const b2 = Math.atan2(q.y - d.center.y, q.x - d.center.x);
        let r = d.at.rot + ((((b2 - a) * 180) / Math.PI + 540) % 360) - 180;
        if (e.shiftKey) r = Math.round(r / 15) * 15; else if (Math.abs(r) < 2) r = 0;
        patch = { rot: r }; d.label = '傾き';
      }
      d.next = place(p, lo.cutId, it.id, lo.t, patch, auto);
    }
    store.preview(d.next);
  });
  function finish(ok: boolean): void {
    const d = drag;
    if (!d) return;
    drag = null;
    try { view.releasePointerCapture(d.pointer); } catch { /* 済み */ }
    if (ok && d.next) store.commit(d.next, d.label);
    else { store.cancelPreview(); if (ok && d.other) store.setView({ pick: { kind: 'item', id: d.other }, step: 3 }); }
  }
  view.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.pointer) finish(true); });
  view.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.pointer) finish(false); });
  view.addEventListener('lostpointercapture', (e) => { if (drag && e.pointerId === drag.pointer) finish(false); });
  view.addEventListener('wheel', (e) => {
    if (e.ctrlKey || store.view.playing || drag || !area(e)) return;
    const id = pickedId(); const lo = local(); const cut = cutOf(store.project, lo.cutId)!;
    const f = Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.001);
    if (cameraMode) {
      e.preventDefault();
      store.commit(camera(store.project, lo.cutId, lo.t, { zoom: sampleCamera(cut.camera, lo.t).zoom * f }, store.view.autoKey), 'カメラの寄り', `wheel-cam-${lo.cutId}`);
      return;
    }
    const lid = pickedLight(store); const lamp = lid ? cut.lighting!.lights.find((l) => l.id === lid)! : null;
    if (lamp) { e.preventDefault(); store.commit(placeLight(store.project, lo.cutId, lamp.id, lo.t, { level: Math.max(0.02, sampleLightKey(lamp.keys, lo.t).level) * f }, store.view.autoKey), '照明の明るさ', `wheel-${lamp.id}`); return; }
    const bb = pickedBubble();
    if (bb) { e.preventDefault(); store.commit(setLine(store.project, lo.cutId, bb.l.id, { bubble: { ...bb.l.bubble!, size: bb.l.bubble!.size * f } }), '吹き出し', `wheel-${bb.l.id}`); return; }
    const it = cut.items.find((i) => i.id === id);
    if (!it) return;
    e.preventDefault();
    store.commit(place(store.project, lo.cutId, it.id, lo.t, { size: samplePlace(it.keys, lo.t).size * f }, store.view.autoKey), '大きさ', `wheel-${it.id}`);
  }, { passive: false });

  // ---- カットの小さな絵 ----
  const thumbs = new Map<string, { cut: unknown; cast: unknown; images: unknown; sub: unknown; w: number; h: number; ver: number; c: HTMLCanvasElement }>();
  let mediaVer = 0; let spent = 0; let spentAt = 0; let rest = 0;
  media.onChange(() => { mediaVer++; draw(); });
  function thumb(cutId: string, hgt: number): HTMLCanvasElement | null {
    const p = store.project; const cut = cutOf(p, cutId);
    if (!cut) return null;
    const w = Math.max(1, Math.round((hgt * p.width) / p.height));
    const old = thumbs.get(cutId);
    if (old && ((old.cut === cut && old.cast === p.cast && old.images === p.images && old.sub === p.subtitle && old.w === w && old.h === hgt && old.ver === mediaVer) || store.previewing || player.playing)) return old.c;
    // たくさんのカットを一度に描いて画面を止めない: 1 回に 30 ms まで。残りは次のコマで
    if (performance.now() - spentAt > 80) { spent = 0; spentAt = performance.now(); }
    if (spent > 30) { if (!rest) rest = window.setTimeout(() => { rest = 0; spent = 0; host.thumbsReady(); }, 30); return old?.c ?? null; }
    const t0 = performance.now();
    const dpr = 2;
    const c = old?.c ?? document.createElement('canvas');
    c.width = w * dpr; c.height = hgt * dpr;
    c.style.width = `${w}px`; c.style.height = `${hgt}px`;
    const s = spanOfCut(layoutOf(p), cutId)!;
    thumbPainter.paintCut(c.getContext('2d')!, c.width, c.height, p, { index: s.index, local: Math.floor(s.frames / 3) }, { subtitles: false });
    spent += performance.now() - t0;
    thumbs.set(cutId, { cut, cast: p.cast, images: p.images, sub: p.subtitle, w, h: hgt, ver: mediaVer, c });
    if (thumbs.size > p.cuts.length + 20) for (const id of [...thumbs.keys()]) if (!p.cuts.some((x) => x.id === id)) thumbs.delete(id);
    return c;
  }

  const ro = new ResizeObserver(() => draw());
  ro.observe(view);
  let pruneT = 0;
  store.subscribe((what) => { if (what === 'project' && !store.previewing) { clearTimeout(pruneT); pruneT = window.setTimeout(() => { painter.prune(store.project); thumbPainter.prune(store.project); }, 1500); } });

  return {
    timelineHost, painter,
    get dragging() { return drag !== null; },
    get cameraMode() { return cameraMode; },
    get cutLoop() { return loopOn; },
    useRange() { loopOn = false; sync(); },
    setCameraMode, draw, sync, thumb,
    nudge(dx, dy) {
      const lo = local(); const p = store.project; const auto = store.view.autoKey;
      if (cameraMode) {
        const c = sampleCamera(cutOf(p, lo.cutId)!.camera, lo.t);
        store.commit(camera(p, lo.cutId, lo.t, { x: c.x + dx / p.width, y: c.y + dy / p.height }, auto), 'カメラを動かす', 'nudge-cam');
        return true;
      }
      const lid = pickedLight(store); const lamp = lid ? cutOf(p, lo.cutId)!.lighting!.lights.find((l) => l.id === lid)! : null;
      if (lamp) { const s = sampleLightKey(lamp.keys, lo.t); store.commit(placeLight(p, lo.cutId, lamp.id, lo.t, { x: s.x + dx / p.width, y: s.y + dy / p.height }, auto), '照明を動かす', `nudge-${lamp.id}`); return true; }
      const bb = pickedBubble(); const fx = pickedFx();
      if (bb) { store.commit(setLine(p, lo.cutId, bb.l.id, { bubble: { ...bb.l.bubble!, at: { x: (bb.x + dx) / p.width, y: (bb.y + dy) / p.height } } }), '吹き出しの場所', `nudge-${bb.l.id}`); return true; }
      if (fx) { store.commit(setEffect(p, lo.cutId, fx.id, { x: fx.x + dx / p.width, y: fx.y + dy / p.height }), '効果の中心', `nudge-${fx.id}`); return true; }
      const it = cutOf(p, lo.cutId)?.items.find((i) => i.id === pickedId());
      if (!it) return false;
      const pl = samplePlace(it.keys, lo.t);
      store.commit(place(p, lo.cutId, it.id, lo.t, { x: pl.x + dx / p.width, y: pl.y + dy / p.height }, auto), '置き場所', `nudge-${it.id}`);
      return true;
    },
    cancel() { if (!drag) return false; finish(false); return true; },
    setActive(on) { active = on; if (on) { sync(); draw(); } },
    dispose() { cancelAnimationFrame(raf); clearTimeout(pruneT); clearTimeout(rest); ro.disconnect(); painter.dispose(); thumbPainter.dispose(); },
  };
}
