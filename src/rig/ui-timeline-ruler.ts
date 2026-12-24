// 目盛り（引いて時刻を動かす）と、その上に重ねる 2 つの帯:
//   選びの帯 = 2 つ以上の時刻を選んだ時に出る。真ん中を引く = 動かす・端を引く = 反対の端を軸に伸び縮み。
//   再生範囲 = I・O で決める。端を引く・× で消す。
// 帯は目盛り（role=slider）の中に入れず、同じ場所に重ねる（読み上げで、ボタンが目盛りに飲まれないように）。
import { snapMotionTime } from './motion-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import { rangeIn } from './stage-live.ts';
import { ticksIn } from './timeline-axis.ts';
import { rulerKeyTarget, timeToX } from './timeline-model.ts';
import { rangeDrag, rangeWith, selectionSpan } from './timeline-select.ts';
import type { Range, Side } from './timeline-select.ts';
import { h } from './ui-motion-dom.ts';
import { fmtSec, ICON, iconBtn, leftAt, widthAt } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import type { TlEdit } from './ui-timeline-edit.ts';
import type { TlPointer } from './ui-timeline-pointer.ts';
import type { TlWin } from './ui-timeline-view.ts';

export interface TlRuler {
  /** 目盛りに重ねる帯の入れ物（.tl-ruler の中へ入れる）。 */
  readonly bands: HTMLElement;
  /** 目盛りを作り直す（動き・横の見え方が変わった）。 */
  axis(): void;
  /** 選びの帯。 */
  select(): void;
  /** 再生範囲。 */
  range(): void;
  /** 今の時刻。 */
  time(t: number): void;
  /** 再生範囲の始め・終わりを時刻 t（吸着した物）に決める。 */
  setRange(side: Side, t: number): void;
  clearRange(): void;
}

const SIDES: readonly Side[] = ['from', 'to'];

/** 再生範囲の部品の幅と、いつもの置き場所（px。rig-timeline.css の .tl-range-h・.tl-range-x・.tl-span-h と同じ数）。 */
const END_W = 7, X_W = 14, X_GAP = 10, GRIP_W = 9, REACH = 5;
type Px = readonly [left: number, right: number];
export interface RangeParts {
  /** × の置き場所: 終わりの外側・始めの外側・中。 */
  readonly x: 'right' | 'left' | 'in';
  /** 始め・終わり・× を、いつもの所からずらす px。 */
  readonly shift: readonly [number, number, number];
  /** 印より外の、押せる所の広がり（左・右の px）。隣の部品にかぶせない。 */
  readonly reach: readonly [Px, Px, Px];
}
/**
 * 再生範囲の端と × の置き場所。[a, b] = 範囲の x・w = 時間軸の幅・span = 選びの帯の x（無ければ null）。
 * 範囲は選びの帯より手前なので、帯の端の取っ手と同じ所に来る時は、いちばん近い空いた所へずらして、両方つかめるようにする。帯が無ければ、いつもの所。
 */
export function rangeParts([a, b]: Px, w: number, span: Px | null): RangeParts {
  const x = b + 26 <= w ? 'right' : a >= 26 ? 'left' : 'in'; // × は終わりの外側。右に入らなければ、始めの外側・そこにも入らなければ中
  const homes: readonly Px[] = [[a - END_W, a], [b, b + END_W], x === 'right' ? [b + X_GAP, b + X_GAP + X_W] : x === 'left' ? [a - X_GAP - X_W, a - X_GAP] : [b - 6 - X_W, b - 6]];
  if (!span) return { x, shift: [0, 0, 0], reach: [[REACH, REACH], [REACH, REACH], [REACH, REACH]] };
  const taken: Px[] = [[span[0] - GRIP_W, span[0]], [span[1], span[1] + GRIP_W]];
  const put = homes.map(([l, r]): Px => {
    const n = r - l, inside = l >= 0 && r <= w;
    const free = [l, ...taken.flatMap((t) => [t[0] - n, t[1]])].filter((p) => (!inside || (p >= 0 && p + n <= w)) && taken.every((t) => p + n <= t[0] + 1e-6 || p >= t[1] - 1e-6));
    const at = free.length ? free.reduce((m, p) => (Math.abs(p - l) < Math.abs(m - l) - 1e-6 ? p : m)) : l;
    taken.push([at, at + n]);
    return [at, at + n];
  });
  const room = (me: Px): Px => {
    const near = taken.filter((t) => t[0] !== me[0] || t[1] !== me[1]);
    return [Math.min(REACH, ...near.map((t) => (t[1] <= me[0] + 1e-6 ? Math.max(0, me[0] - t[1]) : REACH))), Math.min(REACH, ...near.map((t) => (t[0] >= me[1] - 1e-6 ? Math.max(0, t[0] - me[1]) : REACH)))];
  };
  return { x, shift: [put[0][0] - homes[0][0], put[1][0] - homes[1][0], put[2][0] - homes[2][0]], reach: [room(put[0]), room(put[1]), room(put[2])] };
}

export function createRuler(ctx: TlCtx, win: TlWin, pointer: TlPointer, edit: TlEdit, o: { track: HTMLElement; menu(e: MouseEvent, t: number): void }): TlRuler {
  const { store, stage, keys, actions } = ctx;
  const ticks = h('div', 'tl-lane');
  o.track.append(ticks);

  // ---- 時刻 ----
  o.track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pointer.busy || !ctx.anim()) return;
    ctx.focus();
    const t0 = stage.time();
    let last = NaN;
    pointer.start(e, {
      now: true, cls: 'is-ew',
      auto: (p, dt) => win.edge(p.x, dt),
      move(p) {
        const a = ctx.anim(), t = a ? snapMotionTime(a, win.time(p.x)) : last;
        if (a && t !== last) { last = t; stage.seek(t); }
      },
      cancel(outside) { if (!outside) stage.seek(t0); },
    });
  });
  o.track.addEventListener('keydown', (e) => {
    const a = ctx.anim();
    if (!a || e.altKey || e.ctrlKey || e.metaKey) return;
    const to = rulerKeyTarget(e.key, stage.time(), a.duration);
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    stage.seek(snapMotionTime(a, to));
  });

  // ---- 帯の入れ物 ----
  const bands = h('div', 'tl-bands'), lane = h('div', 'tl-lane');
  bands.append(lane);
  const at = (e: MouseEvent): number => { const a = ctx.anim(); return a ? snapMotionTime(a, win.time(e.clientX)) : 0; };
  for (const el of [o.track, bands]) el.addEventListener('contextmenu', (e) => { if (!ctx.anim()) return; e.preventDefault(); o.menu(e, at(e)); });

  // ---- 選びの帯 ----
  const span = h('div', 'tl-span');
  span.hidden = true;
  span.setAttribute('role', 'group');
  span.setAttribute('aria-label', '選んだキーの帯');
  span.title = '引く = まとめて動かす・端を引く = 間を伸び縮みさせる（Alt で吸着なし）';
  span.addEventListener('pointerdown', (e) => {
    const s = selectionSpan(keys.refs);
    if (e.button !== 0 || pointer.busy || !s || e.target !== span) return;
    ctx.focus();
    edit.move(e, s.from, () => stage.seek(at(e)));
  });
  const grips = SIDES.map((side) => {
    const b = h('button', 'tl-span-h');
    b.type = 'button';
    b.dataset.side = side;
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || pointer.busy) return;
      e.stopPropagation();
      ctx.focus();
      edit.scale(e, side);
    });
    b.addEventListener('keydown', (e) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      edit.nudgeEnd(side, e.key === 'ArrowLeft' ? -1 : 1);
    });
    return b;
  });
  span.append(...grips);

  function select(): void {
    const a = ctx.anim(), s = a ? selectionSpan(keys.refs) : null;
    span.hidden = !s;
    place();
    if (!a || !s) return;
    span.style.left = leftAt(s.from, a.duration);
    span.style.width = widthAt(s.from, s.to, a.duration);
    SIDES.forEach((side, i) => grips[i].setAttribute('aria-label', `選んだキーの${side === 'from' ? '始まり' : '終わり'}・${fmtSec(s[side])} 秒。← → で、間を伸び縮みさせる`));
  }

  // ---- 再生範囲 ----
  const band = h('div', 'tl-range'), out = iconBtn('tl-range-x', ICON.close, '再生範囲を消す');
  band.hidden = true;
  band.setAttribute('role', 'group');
  band.setAttribute('aria-label', '再生範囲');
  const current = (): Range | null => { const a = ctx.anim(), r = a && rangeIn(store.view.range, a.duration); return r ? [r.from, r.to] : null; };
  const ends = SIDES.map((side, i) => {
    const b = h('button', 'tl-range-h');
    b.type = 'button';
    b.dataset.side = side;
    b.title = `引く = 再生範囲の${side === 'from' ? '始め' : '終わり'}を動かす`;
    b.addEventListener('pointerdown', (e) => {
      const a = ctx.anim(), r0 = current();
      if (e.button !== 0 || pointer.busy || !a || !r0) return;
      ctx.focus();
      const from = win.raw(e.clientX);
      pointer.start(e, {
        cls: 'is-ew',
        auto: (p, dt) => win.edge(p.x, dt),
        move(p) { const t = r0[i] + win.raw(p.x) - from; store.setView({ range: rangeDrag(r0, side, p.alt ? t : snapMotionTime(a, t), a.duration) }); },
        end(moved) { if (!moved) stage.seek(snapMotionTime(a, r0[i])); },
        cancel(outside) { if (!outside) store.setView({ range: r0 }); },
      });
    });
    b.addEventListener('keydown', (e) => {
      const a = ctx.anim(), r = current();
      if (!a || !r || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      store.setView({ range: rangeDrag(r, side, r[i] + (e.key === 'ArrowLeft' ? -KEY_SNAP : KEY_SNAP), a.duration) });
    });
    return b;
  });
  const clearRange = (): void => { store.setView({ range: null }); };
  out.addEventListener('click', () => { clearRange(); ctx.focus(); });
  band.append(...ends, out);
  lane.append(band, span);

  function range(): void {
    const a = ctx.anim(), r = current();
    band.hidden = !r;
    if (!a || !r) return;
    band.style.left = leftAt(r[0], a.duration);
    band.style.width = widthAt(r[0], r[1], a.duration);
    place();
    SIDES.forEach((side, i) => ends[i].setAttribute('aria-label', `再生範囲の${side === 'from' ? '始め' : '終わり'}・${fmtSec(r[i])} 秒。← → で動かす`));
  }

  /** 範囲の端と × を、選びの帯の取っ手と重ならない所へ。 */
  function place(): void {
    const r = current(), s = r && selectionSpan(keys.refs);
    if (!r) return;
    const p = rangeParts([win.x(r[0]), win.x(r[1])], win.w, s ? [win.x(s.from), win.x(s.to)] : null);
    band.dataset.x = p.x;
    [...ends, out].forEach((b, i) => {
      b.style.transform = p.shift[i] ? `translateX(${p.shift[i]}px)` : '';
      b.style.setProperty('--l', `${-p.reach[i][0]}px`);
      b.style.setProperty('--r', `${-p.reach[i][1]}px`);
    });
  }

  return {
    bands, select, range, clearRange,
    axis() {
      const a = ctx.anim();
      if (!a) { ticks.replaceChildren(); return; }
      o.track.setAttribute('aria-valuemax', String(a.duration));
      const wide = win.lane();
      ticks.replaceChildren(...ticksIn(win.now, a.duration, win.w, 0.5).flatMap((tk) => {
        const i = h('i', tk.major ? 'tl-tick major' : 'tl-tick');
        i.style.left = leftAt(tk.t, a.duration);
        if (tk.label === null) return [i];
        // 終わりの目盛りの字が右へはみ出すなら、線の左に出す（1 字 6 px）
        const n = h('span', timeToX(tk.t, a.duration, wide) + 3 + tk.label.length * 6 > wide ? 'tl-tick-n is-end' : 'tl-tick-n', tk.label);
        n.style.left = leftAt(tk.t, a.duration);
        return [i, n];
      }));
      range();
    },
    time(t) {
      o.track.setAttribute('aria-valuenow', fmtSec(t));
      o.track.setAttribute('aria-valuetext', `${fmtSec(t)} 秒`);
    },
    setRange(side, t) {
      const a = ctx.anim();
      if (!a) return;
      const r = rangeWith(current(), side, t, a.duration);
      if (!r && !current()) { actions.toast(side === 'from' ? 'ここを始めにすると、全体と同じです。始めにする時刻へ動かしてから I を押してください' : 'ここを終わりにすると、全体と同じです。終わりにする時刻へ動かしてから O を押してください'); return; }
      store.setView({ range: r });
      ctx.say(r ? `再生範囲 ${fmtSec(r[0])}〜${fmtSec(r[1])} 秒` : '再生範囲を消しました');
    },
  };
}
