// 中央の絵の上の道具: ブラシ（消す・戻す）と「色を選ぶ」。viewer.setTool の口を使う。
// 跡と輪のカーソルは、中央の上に重ねた canvas（画面の座標）に描く。位置と太さは viewer.imageToClient / viewer.scale に合わせる。
import type { Viewer, ViewerTool } from '../viewer.ts';
import { isPickClick, makeStroke, pushPoint, stepBrushSize, type BrushMode } from './state.ts';
import type { BrushStroke } from './types.ts';

export interface BrushHost {
  viewer: Viewer;
  viewport: HTMLElement;
  /** 今の太さ（直径・元画像の画素）・硬さ（0..100）・モード。 */
  settings(): { mode: BrushMode; size: number; hardness: number };
  /** 1 筆を塗り終えた（離した）。 */
  onStroke(s: BrushStroke): void;
  /** キー X / [ ] で設定が変わった。 */
  onKey(k: { mode?: BrushMode; size?: number }): void;
}

export interface Brush {
  /** viewer に付ける道具（付け外しは panel の syncTool）。 */
  tool: ViewerTool;
  /** キー（X・[・]・Esc）を受ける／受けない。ブラシを開いている間だけ true。 */
  setKeys(on: boolean): void;
  /** 反映を待っている筆の跡を、先頭から n 筆ぶん消す。 */
  settle(n: number): void;
  /** 跡とカーソルを全部消す。 */
  clear(): void;
  /** 輪・跡を今の表示に合わせて描き直す。 */
  redraw(): void;
  dispose(): void;
}

const TRACE = { erase: 'rgba(217, 45, 32, 0.35)', restore: 'rgba(18, 128, 92, 0.35)' } as const;

export function createBrush(host: BrushHost): Brush {
  const { viewer, viewport } = host;
  const canvas = document.createElement('canvas');
  canvas.className = 'ct-overlay';
  canvas.setAttribute('aria-hidden', 'true');
  viewport.append(canvas);
  const ctx = canvas.getContext('2d')!;
  /** 反映待ちの筆（離したあと、結果に載るまで跡を残す）。 */
  let pending: BrushStroke[] = [];
  let current: { stroke: BrushStroke; points: number[]; cancelled: boolean } | null = null;
  let hover: { x: number; y: number } | null = null;

  function fit(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, viewport.clientWidth), h = Math.max(1, viewport.clientHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** 筆を描き始めた面（並べる表示で、跡を描いた面に出す）。 */
  const strokePane = new WeakMap<BrushStroke, 0 | 1>();
  function path(points: number[], r: number, pane: 0 | 1 = 1): void {
    const vr = viewport.getBoundingClientRect();
    const to = (x: number, y: number) => { const p = viewer.imageToClient(x, y, pane); return { x: p.x - vr.left, y: p.y - vr.top }; };
    ctx.lineWidth = Math.max(1, r * 2 * viewer.scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const a = to(points[0], points[1]);
    ctx.moveTo(a.x, a.y);
    if (points.length === 2) ctx.lineTo(a.x + 0.01, a.y);
    for (let i = 2; i < points.length; i += 2) { const p = to(points[i], points[i + 1]); ctx.lineTo(p.x, p.y); }
    ctx.stroke();
  }

  function redraw(): void {
    fit();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const all = current ? [...pending, current.stroke] : pending;
    // 跡: 硬さに関わらず、半径いっぱいの薄い帯（結果が出るまでの目印）
    for (const s of all) {
      ctx.strokeStyle = TRACE[s.mode];
      path(s.points, s.radius, strokePane.get(s) ?? 1);
    }
    if (hover) {
      const set = host.settings();
      const vr = viewport.getBoundingClientRect();
      const c = viewer.imageToClient(hover.x, hover.y, viewer.pointerPane); // ポインタのある面に輪を出す（並べる表示）
      const rad = Math.max(1, (set.size / 2) * viewer.scale);
      const css = getComputedStyle(viewport).getPropertyValue('--accent').trim() || '#5046e5';
      ctx.lineWidth = 1;
      ctx.strokeStyle = css;
      ctx.beginPath();
      ctx.arc(c.x - vr.left, c.y - vr.top, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath();
      ctx.arc(c.x - vr.left, c.y - vr.top, rad + 1, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const tool: ViewerTool = {
    cursor: 'none',
    hover(pt) {
      hover = pt;
      redraw();
    },
    down(pt) {
      const s = host.settings();
      const st = makeStroke(s.mode, s.size, s.hardness, [pt.x, pt.y]);
      strokePane.set(st, viewer.pointerPane);
      current = { stroke: st, points: st.points, cancelled: false };
      hover = pt;
      redraw();
    },
    move(pt) {
      if (!current) return;
      const s = host.settings();
      pushPoint(current.points, pt.x, pt.y, Math.max(0.5, (s.size / 2) * 0.12));
      hover = pt;
      redraw();
    },
    up(pt) {
      const c = current;
      current = null;
      if (!c) return;
      if (c.cancelled) { redraw(); return; }
      pushPoint(c.points, pt.x, pt.y, 0.25);
      pending.push(c.stroke);
      host.onStroke(c.stroke);
      redraw();
    },
    cancel() {
      // 2 本目の指（ピンチ）・pointercancel: 描きかけの筆は確定せずに捨てる
      current = null;
      redraw();
    },
  };

  const typing = (t: EventTarget | null) => t instanceof Element && t.closest('input, select, textarea, [contenteditable]') !== null;
  function onKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && current) {
      current.cancelled = true;
      current = null; // 離したときは何もしない。viewer 側の筆は up で捨てる
      redraw();
      e.preventDefault();
      return;
    }
    if (typing(e.target)) return;
    const set = host.settings();
    if (e.key === 'x' || e.key === 'X') { host.onKey({ mode: set.mode === 'erase' ? 'restore' : 'erase' }); e.preventDefault(); }
    else if (e.key === '[') { host.onKey({ size: stepBrushSize(set.size, -1) }); e.preventDefault(); }
    else if (e.key === ']') { host.onKey({ size: stepBrushSize(set.size, 1) }); e.preventDefault(); }
  }
  let keysOn = false;
  const onWheel = () => { if (hover) requestAnimationFrame(redraw); };
  const ro = new ResizeObserver(() => redraw());
  ro.observe(viewport);
  viewport.addEventListener('wheel', onWheel, { passive: true });
  viewport.addEventListener('pointerleave', () => { if (!current) { hover = null; redraw(); } });

  return {
    tool,
    setKeys(on) {
      if (on === keysOn) return;
      keysOn = on;
      if (on) window.addEventListener('keydown', onKey, true);
      else { window.removeEventListener('keydown', onKey, true); if (current) current.cancelled = true; current = null; hover = null; redraw(); }
    },
    settle(n) {
      pending = pending.slice(n);
      redraw();
    },
    clear() {
      pending = [];
      current = null;
      hover = null;
      redraw();
    },
    redraw,
    dispose() {
      window.removeEventListener('keydown', onKey, true);
      ro.disconnect();
      viewport.removeEventListener('wheel', onWheel);
      canvas.remove();
    },
  };
}

/** 「色を選ぶ」の道具: クリックした画素を渡す（ほぼ動かないクリックだけ・ドラッグは無視）。 */
export function createPickTool(onPick: (pt: { x: number; y: number }) => void): ViewerTool {
  let start: { x: number; y: number } | null = null;
  return {
    cursor: 'crosshair',
    down(_pt, ev) { start = { x: ev.clientX, y: ev.clientY }; },
    up(pt, ev) {
      const s = start;
      start = null;
      if (!s) return;
      if (!isPickClick(s, { x: ev.clientX, y: ev.clientY })) return; // 押した所から動いたらドラッグ。拾わない
      onPick(pt);
    },
    cancel() { start = null; },
  };
}
