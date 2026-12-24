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
  /** 再生範囲の頭・終わりを時刻 t（吸着した物）に決める。 */
  setRange(side: Side, t: number): void;
  clearRange(): void;
}

const SIDES: readonly Side[] = ['from', 'to'];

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
    b.title = `引く = 再生範囲の${side === 'from' ? '頭' : '終わり'}を動かす`;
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
    // × は終わりの外側。右に入らなければ、頭の外側・そこにも入らなければ中
    band.dataset.x = win.x(r[1]) + 26 <= win.w ? 'right' : win.x(r[0]) >= 26 ? 'left' : 'in';
    SIDES.forEach((side, i) => ends[i].setAttribute('aria-label', `再生範囲の${side === 'from' ? '頭' : '終わり'}・${fmtSec(r[i])} 秒。← → で動かす`));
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
      if (!r && !current()) { actions.toast(side === 'from' ? 'ここを頭にすると、全体と同じです。頭にする時刻へ動かしてから I を押してください' : 'ここを終わりにすると、全体と同じです。終わりにする時刻へ動かしてから O を押してください'); return; }
      store.setView({ range: r });
      ctx.say(r ? `再生範囲 ${fmtSec(r[0])}〜${fmtSec(r[1])} 秒` : '再生範囲を消しました');
    },
  };
}
