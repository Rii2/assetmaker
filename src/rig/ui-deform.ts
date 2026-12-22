// ③ の「なめらかな変形」の欄。状態は store だけ。つまみは動かしている間 preview・離したら 1 手にする。
import './rig-deform.css';
import { DEFORM_DEFAULT, deformOn, setDeform, setSlotDeform } from './deform/plan.ts';
import { partRows } from './ui-bones-model.ts';
import { DEFORM_HELP, deformRow, knobToStiff, MODE_OPTS, stiffText, stiffToKnob } from './ui-deform-model.ts';
import { fieldEl, h, rangeEl, segEl, switchEl } from './ui-motion-dom.ts';
import type { DeformMode, RigCharacter } from './types.ts';
import type { RigSectionCtx } from './ui-types.ts';

const pct = (v: number): string => `${Math.round(v * 100)}%`;

export function mountDeform(ctx: RigSectionCtx): { el: HTMLElement; render(): void; dispose(): void } {
  const { store } = ctx;
  const edit = (f: (c: RigCharacter) => RigCharacter, label: string): void => {
    const c = store.character;
    if (!c) return;
    const next = f(c);
    if (next !== c) store.commit(next, label);
  };
  /** 動かしている間は見せるだけ・離したら 1 手。 */
  const knob = (label: string, min: number, max: number, step: number, fmt: (v: number) => string, f: (c: RigCharacter, v: number) => RigCharacter, undo: string): ReturnType<typeof rangeEl> => {
    let live: RigCharacter | null = null; let from: RigCharacter | null = null; let shown = NaN; let last = NaN;
    const r = rangeEl(label, min, max, step, fmt, (v) => { const c = store.character; if (!c) return; if (!live) from = c; last = v; live = f(c, v); store.preview(live); });
    r.el.addEventListener('change', () => {
      const l = live; live = null;
      if (!l || store.character !== l) return;
      if (from && Math.abs(last - shown) < step / 2) store.commit(from, undo); else store.commit(l, undo); // 元の値へ戻したら、何も無かったことにする
    });
    return { el: r.el, set(v) { if (!live) shown = v; r.set(v); } };
  };
  const slot = (patch: Parameters<typeof setSlotDeform>[2]) => (c: RigCharacter): RigCharacter => (store.view.selectedSlot ? setSlotDeform(c, store.view.selectedSlot, patch) : c);

  const box = h('div', 'rd-root');
  const on = switchEl('なめらかに曲げる', (v) => edit((c) => setDeform(c, { enabled: v }), v ? 'なめらかに曲げる' : '硬いパーツで動かす'));
  const body = h('div', 'rd-body');
  const wind = knob('風', 0, 2, 0.05, pct, (c, v) => setDeform(c, { wind: v }), '風の強さ');
  const pick = h('select', 'ra-sel rd-pick');
  pick.setAttribute('aria-label', '調整するパーツ');
  pick.addEventListener('change', () => store.setView({ selectedSlot: pick.value || null }));
  const pickField = fieldEl('パーツごとの調整', pick, 'ステージでパーツを押しても選べます');
  const panel = h('div', 'rd-panel');
  const mode = segEl('動き方', MODE_OPTS.map((o) => ({ ...o })), (v) => edit(slot({ mode: v === 'auto' ? undefined : v as DeformMode }), '動き方を変える'));
  const note = h('p', 'rm-note');
  const width = knob('曲がる幅', 0.25, 3, 0.05, pct, (c, v) => slot({ width: v })(c), '曲がる幅');
  const amp = knob('揺れの大きさ', 0, 3, 0.05, pct, (c, v) => slot({ amp: v })(c), '揺れの大きさ');
  const stiff = knob('かたさ', -100, 100, 5, stiffText, (c, v) => slot({ stiff: knobToStiff(v) })(c), '揺れのかたさ');
  const pin = knob('根もとの動かない長さ', 0, 0.9, 0.01, pct, (c, v) => slot({ pin: v })(c), '動かない長さ');
  const reset = h('button', 'btn btn-secondary btn-sm', 'このパーツを自動に戻す');
  reset.type = 'button';
  reset.addEventListener('click', () => edit(slot({ mode: undefined, width: undefined, pin: undefined, amp: undefined, stiff: undefined }), 'パーツの曲げ方を自動に戻す'));
  panel.append(mode.el, note, width.el, amp.el, stiff.el, pin.el, reset);
  body.append(wind.el, pickField.el, panel);
  box.append(on.el, body);
  const field = fieldEl('なめらかな変形', box, DEFORM_HELP);
  field.el.classList.add('rd-field');

  let sig = '';
  const render = (): void => {
    const c = store.character;
    if (!c) return;
    const enabled = deformOn(c);
    on.set(enabled);
    body.hidden = !enabled;
    if (!enabled) return;
    wind.set(c.deform?.wind ?? DEFORM_DEFAULT.wind);
    const rows = partRows(c, store.template);
    const s = rows.map((r) => `${r.slotId}:${r.label}`).join('|');
    if (s !== sig) {
      sig = s;
      const none = h('option', undefined, 'パーツを選ぶ');
      none.value = '';
      pick.replaceChildren(none, ...rows.map((r) => { const o = h('option', undefined, r.label); o.value = r.slotId; return o; }));
    }
    const row = deformRow(c, store.template, store.view.selectedSlot);
    pick.value = row?.slotId ?? '';
    panel.hidden = !row;
    if (!row) return;
    mode.set(row.choice);
    note.textContent = row.note;
    note.hidden = !row.note;
    width.el.hidden = row.knobs !== 'bend';
    for (const k of [amp, stiff, pin]) k.el.hidden = row.knobs !== 'soft';
    width.set(row.width); amp.set(row.amp); stiff.set(stiffToKnob(row.stiff)); pin.set(row.pin);
    reset.hidden = !row.custom;
  };
  render();
  return { el: field.el, render, dispose() { field.el.remove(); } };
}
