// ③ の「顔の動き」の欄。状態は store だけ。動かしている間は見せるだけ（preview）・離したら 1 手。docs/assetmaker/face-contract.md §6。
import './rig-face.css';
import { FACE_PRESETS, presetOf, presetPatch, setFace } from './params.ts';
import type { FaceState } from './params.ts';
import { FACE_HELP, FACE_ZERO, MODE_TEXT, browText, dirText, keyFace, lidText, padKey, padLeft, padValue, shownFace, tiltText } from './ui-face-model.ts';
import { faceSupport } from './warp.ts';
import { fieldEl, h, nextId, rangeEl, switchEl } from '../ui-motion-dom.ts';
import { newMotion } from '../motion-edit.ts';
import { canAddMotion, MOTION_LIMIT_TEXT } from '../ui-motion-model.ts';
import type { RigAnimation, RigCharacter } from '../types.ts';
import type { RigSectionCtx } from '../ui-types.ts';

export function mountFace(ctx: RigSectionCtx): { el: HTMLElement; render(): void; dispose(): void } {
  const { store } = ctx;
  /** スタジオで直している動き（居なければ、いつもの顔を直す）。 */
  const motion = (): RigAnimation | null => (store.view.studio ? store.motions.find((m) => m.id === store.view.animId && !m.builtin) ?? null : null);
  const now = (): number => ctx.time?.() ?? 0;

  let live: { from: RigCharacter | RigAnimation; to: RigCharacter | RigAnimation; label: string; time: number } | null = null;
  /** 値を変える。done = 離した（1 手にする）。 */
  const put = (patch: Partial<FaceState>, label: string, done: boolean): void => {
    const c = store.character;
    if (!c) return;
    const m = motion();
    const time = live?.time ?? now();
    const cur = m ?? c;
    const next = m ? keyFace(c, store.template, live ? (live.from as RigAnimation) : m, time, { ...pending, ...patch }) : setFace(c, patch);
    if (!live) { if (m && store.view.playing) store.setView({ playing: false }); live = { from: cur, to: next, label, time }; }
    live.to = next;
    pending = { ...pending, ...patch };
    if (done) end();
    else if (m) store.previewMotion(next as RigAnimation); else store.preview(next as RigCharacter);
  };
  let pending: Partial<FaceState> = {};
  const end = (): void => {
    const l = live;
    live = null; pending = {};
    if (!l) return;
    const m = motion();
    if (m && 'tracks' in l.to) { if (l.to !== l.from) store.commitMotion(l.to, l.label); } else if (!m && !('tracks' in l.to)) {
      // 元の値へ戻したら、何も無かったことにする
      const same = JSON.stringify(l.to.face) === JSON.stringify((l.from as RigCharacter).face);
      if (l.to !== l.from) store.commit(same ? l.from as RigCharacter : l.to, l.label);
    }
  };

  // ---- 向きと視線の盤 ----
  const pad = (label: string, kx: 'turnX' | 'gazeX', ky: 'turnY' | 'gazeY'): { el: HTMLElement; set(x: number, y: number): void; why(text: string | null): void } => {
    const wrap = h('div', 'rf-padwrap');
    const head = h('div', 'rf-padhead');
    const name = h('span', 'rf-padname', label); name.id = nextId('rf-p');
    const out = h('output', 'rf-padout');
    head.append(name, out);
    const el = h('div', 'rf-pad');
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-labelledby', name.id);
    el.setAttribute('aria-valuemin', '-100'); el.setAttribute('aria-valuemax', '100');
    el.dataset.pad = kx;
    const dot = h('i', 'rf-dot');
    el.append(h('i', 'rf-cross'), dot);
    const note = h('p', 'rm-note rf-why');
    wrap.append(head, el, note);
    let x = 0; let y = 0; let grab: number | null = null; let off = false;
    const at = (e: PointerEvent): void => {
      const r = el.getBoundingClientRect(); const v = padValue(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      put({ [kx]: v.x, [ky]: v.y }, label, false);
    };
    el.addEventListener('pointerdown', (e) => { if (off || e.button !== 0 || grab !== null) return; grab = e.pointerId; el.setPointerCapture(e.pointerId); el.focus({ preventScroll: true }); e.preventDefault(); at(e); });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === grab) at(e); });
    const up = (e: PointerEvent): void => { if (e.pointerId !== grab) return; grab = null; end(); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('dblclick', () => { if (!off) put({ [kx]: 0, [ky]: 0 }, label, true); });
    el.addEventListener('keydown', (e) => {
      const v = off || e.ctrlKey || e.metaKey || e.altKey ? null : padKey(e.key, x, y, e.shiftKey);
      if (!v) return;
      e.preventDefault(); e.stopPropagation(); // ステージの近道キーに取られない
      put({ [kx]: v.x, [ky]: v.y }, label, true);
    });
    return {
      el: wrap,
      set(nx, ny) {
        x = nx; y = ny;
        dot.style.left = padLeft(x); dot.style.top = padLeft(y);
        out.textContent = dirText(x, y);
        el.setAttribute('aria-valuenow', String(Math.round(x * 100)));
        el.setAttribute('aria-valuetext', dirText(x, y));
      },
      why(text) { off = text !== null; el.setAttribute('aria-disabled', String(off)); wrap.classList.toggle('is-off', off); note.textContent = text ?? ''; note.hidden = !off; },
    };
  };
  const knob = (label: string, fmt: (v: number) => string, patch: (v: number) => Partial<FaceState>): ReturnType<typeof rangeEl> => {
    const r = rangeEl(label, -1, 1, 0.05, fmt, (v) => put(patch(v), label, false));
    r.el.addEventListener('change', () => end());
    return r;
  };

  const box = h('div', 'rf-root');
  const mode = h('p', 'rm-note rf-mode');
  const chips = h('div', 'rf-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', '表情の見本');
  for (const p of FACE_PRESETS) {
    const b = h('button', 'rf-chip', p.name);
    b.type = 'button';
    b.dataset.face = p.id;
    b.addEventListener('click', () => put(presetPatch(p), `表情: ${p.name}`, true));
    chips.append(b);
  }
  const turn = pad('顔の向き', 'turnX', 'turnY');
  const gaze = pad('視線', 'gazeX', 'gazeY');
  const pads = h('div', 'rf-pads');
  pads.append(turn.el, gaze.el);
  let apart = false;
  const sw = switchEl('左右を別々にする', (on) => { apart = on; render(); });
  const lidBoth = knob('まぶた', lidText, (v) => ({ lidL: v, lidR: v }));
  const lidL = knob('まぶた（左）', lidText, (v) => ({ lidL: v }));
  const lidR = knob('まぶた（右）', lidText, (v) => ({ lidR: v }));
  const browBoth = knob('まゆの高さ', browText, (v) => ({ browL: v, browR: v }));
  const browL = knob('まゆの高さ（左）', browText, (v) => ({ browL: v }));
  const browR = knob('まゆの高さ（右）', browText, (v) => ({ browR: v }));
  const tilt = knob('まゆの傾き', tiltText, (v) => ({ browTilt: v }));
  const lidWhy = h('p', 'rm-note'); const browWhy = h('p', 'rm-note');
  const knobs = h('div', 'rf-knobs');
  knobs.append(lidBoth.el, lidL.el, lidR.el, lidWhy, browBoth.el, browL.el, browR.el, tilt.el, browWhy, sw.el);
  const bar = h('div', 'rm-bar rf-bar');
  const reset = h('button', 'btn btn-secondary btn-sm', '描いたままに戻す');
  reset.type = 'button';
  reset.addEventListener('click', () => put(FACE_ZERO, '顔を描いたままに戻す', true));
  const make = h('button', 'btn btn-secondary btn-sm rf-make', '顔の動きを作る');
  make.type = 'button';
  make.addEventListener('click', () => {
    const c = store.character;
    if (!c) return;
    const m = newMotion(c.view, { name: '顔の動き', duration: 2, loop: true, family: c.family });
    if (!canAddMotion(store.motions.length) || !store.addMotion(m, '顔の動きを作る')) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    store.setView({ animId: m.id, studio: true, playing: false });
    ctx.toast('時刻を動かして、顔を決めるとキーになります');
  });
  bar.append(reset, make);
  box.append(mode, chips, pads, knobs, bar);
  const field = fieldEl('顔の動き', box, FACE_HELP);
  field.el.classList.add('rf-field');

  function render(): void {
    const c = store.character;
    if (!c) return;
    const m = motion();
    const f = shownFace(c, store.template, m, now());
    mode.textContent = m ? MODE_TEXT.studio : MODE_TEXT.still;
    const id = presetOf(f);
    for (const b of chips.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.face === id));
    turn.set(f.turnX, f.turnY); gaze.set(f.gazeX, f.gazeY);
    const s = faceSupport(c);
    turn.why(s.turn); gaze.why(s.gaze);
    const split = apart || Math.abs(f.lidL - f.lidR) > 1e-3 || Math.abs(f.browL - f.browR) > 1e-3;
    sw.set(split);
    sw.input.disabled = split && !apart; // 値が左右で違う間は、まとめられない
    for (const [k, both, one] of [[s.lid, lidBoth, [lidL, lidR]], [s.brow, browBoth, [browL, browR]]] as const) {
      both.el.hidden = split || k !== null;
      for (const o of one) o.el.hidden = !split || k !== null;
    }
    tilt.el.hidden = s.brow !== null;
    sw.el.hidden = s.lid !== null && s.brow !== null;
    lidWhy.textContent = ''; lidWhy.hidden = true; // 目が無いことは、視線の盤が言う
    browWhy.textContent = s.brow ?? ''; browWhy.hidden = s.brow === null;
    lidBoth.set(f.lidL); lidL.set(f.lidL); lidR.set(f.lidR);
    browBoth.set(f.browL); browL.set(f.browL); browR.set(f.browR); tilt.set(f.browTilt);
    make.hidden = m !== null;
  }
  // スタジオの間は、時刻が動いたら値も動く
  const off = ctx.onTime?.(() => { if (!live && motion()) render(); });
  render();
  return { el: field.el, render, dispose() { off?.(); field.el.remove(); } };
}
