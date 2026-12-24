// タイムラインの横の見え方: 拡大・送り（ホイール・見えている範囲の帯・キー）と、画面の x ⇔ 時刻。計算は timeline-axis.ts。
// 行の中身は .tl-lane（動き全体ぶんの帯）に置き、CSS の値 2 つ（--tl-o・--tl-z）だけで拡大と送りをする。
import { barDrag, barHit, barSpan, clampWin, edgeSpeed, fullWin, isFull, laneOffset, laneVars, laneWidth, minSpan, panWin, revealWin, winPps, winX, zoomWin } from './timeline-axis.ts';
import type { TimeWin } from './timeline-axis.ts';
import { TRACK_PAD } from './timeline-model.ts';
import { h } from './ui-motion-dom.ts';
import { fmtSec } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import type { TlPointer } from './ui-timeline-pointer.ts';

export interface TlWin {
  /** 見えている時刻。 */
  readonly now: TimeWin;
  /** 時間軸の幅（px）。 */
  readonly w: number;
  readonly dur: number;
  readonly zoomed: boolean;
  /** これ以上拡大できるか。 */
  readonly canZoomIn: boolean;
  /** 1 秒の px。 */
  readonly pps: number;
  /** 帯の幅（timeline-model.ts の計算に、時間軸の幅の代わりに渡す）。 */
  lane(): number;
  /** 画面の x → 帯の中の x。 */
  laneX(clientX: number): number;
  /** 画面の x → 時刻（動きの外も、そのまま数える）。 */
  raw(clientX: number): number;
  /** 画面の x → 0〜長さの時刻（吸着しない）。 */
  time(clientX: number): number;
  /** 時刻 → 時間軸の左端からの x。 */
  x(t: number): number;
  set(win: TimeWin): boolean;
  /** 拡大・縮小。at = 画面の同じ所に残す時刻（省略 = 見えていれば今の時刻・無ければ真ん中）。 */
  zoom(factor: number, at?: number): void;
  full(): void;
  /** 時刻 t が見える所へ送る。follow = 再生に付いていく。 */
  reveal(t: number, follow?: boolean): void;
  /** 引いている指が端にあれば送る。送ったら true。 */
  edge(clientX: number, dt: number): boolean;
  /** 動き・幅が変わったかを見直す。 */
  sync(): void;
  onChange(cb: () => void): () => void;
}

/** ホイールの 1 回の量（px）。行・ページ単位で来る物も直す。 */
const wheelPx = (v: number, mode: number): number => v * (mode === 1 ? 16 : mode === 2 ? 400 : 1);

export function createWin(ctx: TlCtx, pointer: TlPointer, o: { inner: HTMLElement; scroll: HTMLElement; axis: HTMLElement }): TlWin & { readonly bar: HTMLElement } {
  let win: TimeWin = fullWin(1), w = 0, dur = 1, id = '';
  const subs = new Set<() => void>();

  const bar = h('div', 'tl-bar');
  const track = h('div', 'tl-track tl-bar-track');
  const thumb = h('div', 'tl-bar-thumb');
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'scrollbar');
  thumb.setAttribute('aria-orientation', 'horizontal');
  thumb.setAttribute('aria-label', '見えている範囲');
  thumb.setAttribute('aria-valuemin', '0');
  thumb.setAttribute('aria-valuemax', '100');
  thumb.title = '端を引く = 拡大・真ん中を引く = 送る・ダブルクリック = 全体';
  thumb.append(h('i', 'tl-bar-h'), h('i', 'tl-bar-h'));
  track.append(thumb);
  bar.append(h('div', 'tl-lab tl-bar-lab'), track);

  const left = (): number => o.axis.getBoundingClientRect().left;
  const raw = (x: number): number => win.from + (x - left() - TRACK_PAD) / winPps(win, w);

  function paint(): void {
    const v = laneVars(win, dur), s = barSpan(win, dur, w);
    o.inner.style.setProperty('--tl-o', String(v.o));
    o.inner.style.setProperty('--tl-z', String(v.z));
    ctx.el.classList.toggle('is-zoomed', !isFull(win, dur));
    thumb.style.left = `${s.x0}px`;
    thumb.style.width = `${s.x1 - s.x0}px`;
    const rest = dur - (win.to - win.from);
    thumb.setAttribute('aria-valuenow', String(rest > 1e-6 ? Math.round((win.from / rest) * 100) : 0));
    thumb.setAttribute('aria-valuetext', `${fmtSec(win.from)}〜${fmtSec(win.to)} 秒`);
  }
  function set(next: TimeWin): boolean {
    const n = clampWin(next, dur, w);
    if (Math.abs(n.from - win.from) < 1e-9 && Math.abs(n.to - win.to) < 1e-9) return false;
    win = n;
    paint();
    for (const cb of [...subs]) cb();
    return true;
  }
  function sync(): void {
    const a = ctx.anim(), nw = o.axis.clientWidth, nd = a?.duration ?? 1, nid = a?.id ?? '';
    if (nw === 0 || (nw === w && nd === dur && nid === id)) return;
    const wasFull = nid !== id || isFull(win, dur); // 動きを替えたら全体から
    w = nw; dur = nd; id = nid;
    win = wasFull ? fullWin(dur) : clampWin(win, dur, w);
    paint();
    for (const cb of [...subs]) cb();
  }
  const zoom = (factor: number, at?: number): void => {
    const t = ctx.stage.time();
    set(zoomWin(win, at ?? (t >= win.from && t <= win.to ? t : (win.from + win.to) / 2), factor, dur, w));
  };

  // ---- 見えている範囲の帯 ----
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pointer.busy || !ctx.anim()) return;
    const x = e.clientX - left(), hit = barHit(x, win, dur, w);
    if (hit === 'out') { const t = ((x - TRACK_PAD) / Math.max(1, w - TRACK_PAD * 2)) * dur; set(panWin(win, t - (win.from + win.to) / 2, dur, w)); } // つまみの外 = そこを真ん中に
    const from = win, x0 = e.clientX;
    thumb.focus({ preventScroll: true });
    pointer.start(e, { move: (p) => { set(barDrag(hit === 'out' ? 'body' : hit, from, p.x - x0, dur, w)); }, cancel: () => { set(from); }, cls: hit === 'from' || hit === 'to' ? 'is-ew' : undefined });
  });
  track.addEventListener('pointermove', (e) => {
    if (pointer.busy) return;
    const hit = barHit(e.clientX - left(), win, dur, w);
    track.dataset.at = hit === 'from' || hit === 'to' ? 'end' : hit;
  });
  track.addEventListener('dblclick', () => { set(fullWin(dur)); });
  thumb.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const span = win.to - win.from;
    const by = e.key === 'ArrowLeft' ? -span / 10 : e.key === 'ArrowRight' ? span / 10 : e.key === 'Home' ? -dur : e.key === 'End' ? dur : null;
    if (by === null) return;
    e.preventDefault();
    e.stopPropagation();
    set(panWin(win, by, dur, w));
  });

  // ---- ホイール: Ctrl = 指した時刻を中心に拡大・Shift と横 = 送る・縦はそのまま（行のスクロール）----
  o.scroll.addEventListener('wheel', (e) => {
    if (!ctx.anim()) return;
    const dx = wheelPx(e.deltaX, e.deltaMode), dy = wheelPx(e.deltaY, e.deltaMode);
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault(); // ページの拡大を止める
      const d = Math.max(-200, Math.min(200, dy || dx));
      set(zoomWin(win, Math.min(dur, Math.max(0, raw(e.clientX))), Math.exp(-d * (Math.abs(d) < 40 ? 0.01 : 0.0022)), dur, w)); // 小さい刻みは、触る板のつまむ動き
      return;
    }
    const side = e.shiftKey ? dx || dy : Math.abs(dx) > Math.abs(dy) ? dx : 0;
    if (!side || isFull(win, dur)) return;
    e.preventDefault();
    set(panWin(win, side / winPps(win, w), dur, w));
  }, { passive: false });

  return {
    bar,
    get now() { return win; },
    get w() { return w; },
    get dur() { return dur; },
    get zoomed() { return !isFull(win, dur); },
    get canZoomIn() { return win.to - win.from > minSpan(dur, w) + 1e-6; },
    get pps() { return winPps(win, w); },
    lane: () => laneWidth(win, dur, w),
    laneX: (x) => x - left() + laneOffset(win, w),
    raw,
    time: (x) => Math.min(dur, Math.max(0, raw(x))),
    x: (t) => winX(t, win, w),
    set,
    zoom,
    full: () => { set(fullWin(dur)); },
    reveal: (t, follow) => { set(revealWin(win, t, dur, w, follow)); },
    edge(x, dt) {
      const v = isFull(win, dur) ? 0 : edgeSpeed(x - left(), w);
      return v !== 0 && set(panWin(win, v * (win.to - win.from) * dt, dur, w));
    },
    sync,
    onChange(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
  };
}
