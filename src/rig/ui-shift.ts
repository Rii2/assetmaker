// 「始まりをずらす…」の欄（docs/assetmaker/pro-ui-spec.md §6.2）。つまみを動かす間は、動きの頭（0 秒）の姿勢を見せる。決めるまで積まない。
import { shiftMotion } from './key-ops.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { h, rangeEl } from './ui-motion-dom.ts';
import { createTrial } from './ui-trial.ts';

export interface ShiftPanel { readonly el: HTMLElement; open(id: string): void; /** 開いていれば、元へ戻して閉じる。 */ leave(): void; dispose(): void }

export function mountShift(ctx: RigSectionCtx): ShiftPanel {
  const { store } = ctx;
  const el = h('div', 'rm-form rm-shift');
  el.hidden = true;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', '始まりをずらす');
  const title = h('div', 'rm-form-title');
  const knobs = h('div', 'rm-form-knobs');
  const note = h('p', 'rm-note');
  const ok = h('button', 'btn btn-primary btn-sm', 'ずらす');
  ok.type = 'button';
  const no = h('button', 'btn btn-secondary btn-sm', 'やめる');
  no.type = 'button';
  const bar = h('div', 'rm-bar');
  bar.append(ok, no);
  el.append(title, knobs, note, bar);

  /** 元の動きの何秒の所から始めるか。 */
  let from = 0;
  let raf = 0;
  let studio = false;
  let opener: HTMLElement | null = null;
  const trial = createTrial(store, {
    el,
    make: (b) => (from > 0 ? shiftMotion(b, -from) : b),
    ended(why) {
      cancelAnimationFrame(raf);
      raf = 0;
      const inside = el.contains(document.activeElement);
      el.hidden = true;
      if (why === 'cancel' && studio) store.setView({ studio: true });
      if (why === 'cancel' && inside && opener?.isConnected) opener.focus();
    },
  });
  const paint = (): void => {
    ok.disabled = from <= 0;
    if (from <= 0) ok.dataset.tip = 'つまみを動かすと押せます'; else delete ok.dataset.tip;
  };
  const input = (v: number): void => {
    from = v;
    paint();
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; ctx.seek?.(0); trial.refresh(); });
  };

  ok.addEventListener('click', () => {
    const b = trial.base();
    if (!b || from <= 0) return;
    const next = shiftMotion(b, -from);
    trial.stop('done');
    store.commitMotion(next, '始まりをずらす');
    store.setView(studio ? { studio: true } : { playing: true });
    ctx.toast(`「${b.name}」の始まりを ${from.toFixed(2)} 秒ずらしました`);
  });
  no.addEventListener('click', () => trial.stop('cancel'));

  return {
    el,
    open(id) {
      const m = store.settled.motions.find((x) => x.id === id);
      if (!m) return;
      trial.stop('leave');
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      from = 0;
      studio = store.view.studio && store.view.animId === id;
      title.textContent = `「${m.name}」の始まりをずらす`;
      const max = Math.max(KEY_SNAP, Math.floor((m.duration - 1e-6) / KEY_SNAP) * KEY_SNAP); // 長さちょうどは 0 秒と同じ
      const r = rangeEl('始まり', 0, max, KEY_SNAP, (v) => `${v.toFixed(2)} 秒`, input);
      r.set(0);
      knobs.replaceChildren(r.el);
      note.textContent = ctx.guide?.get(id) ? 'この時刻の姿勢から始まります。敷いた音は動きません' : 'この時刻の姿勢から始まります';
      paint();
      el.hidden = false;
      store.setView({ animId: id, studio: false });
      ctx.seek?.(0);
      trial.start(id);
      el.scrollIntoView({ block: 'nearest' });
      r.el.querySelector('input')?.focus({ preventScroll: true });
    },
    leave() { trial.stop('leave'); },
    dispose() { trial.stop('leave'); cancelAnimationFrame(raf); },
  };
}
