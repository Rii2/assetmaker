// 「別の動きを重ねる…」の欄（docs/assetmaker/pro-ui-spec.md §6.3）。開いている間は、重ねた結果がステージでそのまま動く。閉じれば元のまま（積まない）。
import { composeMotion } from './compose.ts';
import { duplicateMotion, simplifyMotion } from './motion-edit.ts';
import { COMPOSE_DEFAULT, COMPOSE_MASKS } from './pose-types.ts';
import type { ComposeMask, ComposeOptions } from './pose-types.ts';
import type { RigAnimation } from './types.ts';
import type { RigGuide, RigSectionCtx } from './ui-types.ts';
import { h, nextId, rangeEl, segEl, switchEl } from './ui-motion-dom.ts';
import { addedMotionText, canAddMotion, MOTION_LIMIT_TEXT, presetGroups } from './ui-motion-model.ts';
import { composeKeeping, composeName, composeSameText, fitCompose, lapsText, maskFor, readEvents, voiceStart } from './ui-own-model.ts';
import { createSoundUndo } from './ui-sound-undo.ts';
import { createTrial } from './ui-trial.ts';

const LABEL = '動きを重ねる';

export interface ComposePanel {
  readonly el: HTMLElement;
  /** 自分の動きかプリセットの id。プリセットの上に重ねる時は、見ている間だけの写しを足す（閉じると消える）。 */
  open(baseId: string): void;
  /** id が、見ている間だけの写しなら、元のプリセットの id。違えば null。 */
  presetOf(id: string | null): string | null;
  /** 開いていれば、元へ戻して閉じる。 */
  leave(): void;
  dispose(): void;
}

/** made = 重ね終わった（欄はもう閉じている）。 */
export function mountCompose(ctx: RigSectionCtx, made?: () => void): ComposePanel {
  const { store } = ctx;
  const el = h('div', 'rm-form rm-compose');
  el.hidden = true;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', '別の動きを重ねる');

  const button = (cls: string, text: string): HTMLButtonElement => { const b = h('button', `btn ${cls} btn-sm`, text); b.type = 'button'; return b; };
  const title = h('div', 'rm-form-title');
  const close = button('btn-ghost', '閉じる');
  const head = h('div', 'rm-form-head');
  head.append(title, close);
  /** 左に名前・右に選ぶ物の 1 行。 */
  const row = (label: string, body: HTMLElement): HTMLElement => {
    const r = h('div', 'rm-form-row');
    const l = h('label', 'rm-form-label', label);
    if (body instanceof HTMLSelectElement) { body.id = nextId('rm-c'); l.htmlFor = body.id; }
    r.append(l, body);
    return r;
  };
  const overSel = h('select');
  const maskSel = h('select');
  for (const m of COMPOSE_MASKS) { const o = h('option', undefined, m.name); o.value = m.id; maskSel.append(o); }
  const modeSeg = segEl('やり方', [{ v: 'replace', t: '置き換える' }, { v: 'add', t: '足す' }], (v) => { opts.mode = v === 'add' ? 'add' : 'replace'; modeSeg.set(opts.mode); later(); });
  const knobs = h('div', 'rm-form-knobs');
  const repeatSw = switchEl('終わりまで繰り返す', (on) => { opts.repeat = on; later(); });
  const note = h('p', 'rm-note');
  note.setAttribute('role', 'status');
  const makeNew = button('btn-primary', '新しい動きにする');
  const fixThis = button('btn-secondary', 'この動きを直す');
  const bar = h('div', 'rm-bar');
  bar.append(makeNew, fixThis);
  el.append(head, row('重ねる動き', overSel), row('体のどこに', maskSel), row('やり方', modeSeg.el), knobs, repeatSw.el, note, bar);

  const opts: ComposeOptions = { ...COMPOSE_DEFAULT };
  /** 「体のどこに」を自分で選んだ（重ねる動きを替えても、合わせ直さない）。 */
  let masked = false;
  /** 重ねる元の名前（プリセットの写しでは、プリセットの名前）。 */
  let baseName = '';
  /** プリセットの写し。motions = 足した直後の自分の動きの一覧（この後に何も積まれていなければ、元に戻すで消せる）。 */
  let copy: { id: string; preset: string; motions: readonly RigAnimation[] | null } | null = null;
  let studio = false;
  let raf = 0;
  let listSig = '';

  // ---- 重ねる動きの一覧 ----
  const overs = (): RigAnimation[] => {
    const id = trial.id;
    const own = store.settled.motions;
    return ctx.animations().filter((a) => a.id !== id && a.id !== copy?.id && (a.builtin || own.some((m) => m.id === a.id)));
  };
  const overOf = (id: string): RigAnimation | null => ctx.animations().find((a) => a.builtin && a.id === id) ?? store.settled.motions.find((m) => m.id === id) ?? null;
  const fillOvers = (): void => {
    const list = overs();
    const sig = list.map((a) => `${a.id}\u0001${a.name}`).join('\u0002');
    if (sig === listSig) return;
    listSig = sig;
    const keep = overSel.value;
    const group = (label: string, items: readonly RigAnimation[]): HTMLElement[] => {
      if (!items.length) return [];
      const g = h('optgroup');
      g.label = label;
      g.append(...items.map((a) => { const o = h('option', undefined, a.name); o.value = a.id; return o; }));
      return [g];
    };
    overSel.replaceChildren(...group('自分の動き', list.filter((a) => !a.builtin)), ...presetGroups(list.filter((a) => a.builtin)).flatMap((g) => group(g.title, g.items)));
    const has = (id: string): boolean => list.some((a) => a.id === id);
    // 初めは「手を振る」（歩きながら手を振る、が一番よく使う形）
    overSel.value = has(keep) ? keep : has('wave') ? 'wave' : list[0]?.id ?? '';
  };
  /** 重ねる動きが替わった: 繰り返すかと、体のどこに（自分で選んでいなければ）を、その動きに合わせる。 */
  const adopt = (): void => {
    const over = overOf(overSel.value);
    if (!over) return;
    opts.repeat = over.loop;
    repeatSw.set(opts.repeat);
    if (!masked) { opts.mask = maskFor(over); maskSel.value = opts.mask; }
  };

  // ---- 重ねる ----
  let same = false;
  const make = (b: RigAnimation): RigAnimation => {
    const over = overOf(overSel.value);
    let out = b, laps = 1;
    if (over) {
      const f = fitCompose(b, over, opts);
      const next = composeMotion(f.base, f.over, opts);
      if (next !== f.base) { out = next; laps = f.laps; }
    }
    same = out === b;
    note.textContent = same ? composeSameText(opts.amount) : laps > 1 ? lapsText(baseName, laps, out.duration) : '';
    note.hidden = !note.textContent;
    for (const x of [makeNew, fixThis]) x.disabled = same;
    return same || !copy || !over ? out : { ...out, name: composeName(baseName, over.name) };
  };
  /** 決める時の動き。形は見本と同じで、2 つの動きの合図を失わない（骨を何度も解くので、つまみを引く間はしない）。 */
  const kept = (b: RigAnimation, over: RigAnimation): RigAnimation => composeKeeping(b, over, opts, readEvents(store));
  const sounds = createSoundUndo(store, ctx.guide);
  /** 重ねた口の声（できた動きに敷く）。元の動きに音が在れば、そちらを残すので null。 */
  const voiceOf = (b: RigAnimation, over: RigAnimation): RigGuide | null => {
    const g = ctx.guide?.get(b.id) ? null : ctx.guide?.get(over.id), at = g ? voiceStart(b, over, opts) : null;
    return g && at !== null ? { ...g, offset: g.offset + at } : null;
  };
  const trial = createTrial(store, { el, make, ended });
  const later = (): void => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; trial.refresh(); }); };

  function ended(why: string): void {
    cancelAnimationFrame(raf);
    raf = 0;
    const inside = el.contains(document.activeElement);
    el.hidden = true;
    offStore?.();
    offStore = null;
    const c = copy;
    copy = null;
    if (c) {
      if (store.view.animId === c.id) store.setView({ animId: c.preset });
      if (store.settled.motions.some((m) => m.id === c.id)) {
        if (store.settled.motions === c.motions && store.undoLabel === LABEL) store.undo();
        else queueMicrotask(() => store.removeMotion(c.id, '動きを重ねるのをやめる'));
      }
    }
    if (why === 'cancel' && studio) store.setView({ studio: true });
    if (why === 'cancel' && inside && opener?.isConnected) opener.focus();
  }
  let offStore: (() => void) | null = null;
  let opener: HTMLElement | null = null;

  function open(baseId: string): void {
    trial.stop('leave');
    const src = store.settled.motions.find((m) => m.id === baseId) ?? ctx.animations().find((a) => a.id === baseId);
    if (!src || !store.character) return;
    if (src.builtin && !canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    studio = store.view.studio && store.view.animId === src.id;
    baseName = src.name;
    let id = src.id;
    if (src.builtin) {
      const c = simplifyMotion(duplicateMotion(src));
      copy = { id: c.id, preset: src.id, motions: null };
      if (!store.addMotion(c, LABEL)) { copy = null; ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
      copy.motions = store.settled.motions;
      id = c.id;
    }
    title.textContent = `「${baseName}」に重ねる`;
    title.title = baseName;
    fixThis.hidden = src.builtin; // プリセットは直せない（新しい動きになる）
    opts.start = 0;
    const start = rangeEl('始まり', 0, Math.max(0.05, Math.floor(src.duration * 20 - 1e-6) / 20), 0.05, (v) => `${v.toFixed(2)} 秒`, (v) => { opts.start = v; later(); });
    const amount = rangeEl('効き', 0, 100, 5, (v) => `${v}%`, (v) => { opts.amount = v / 100; later(); });
    const fade = rangeEl('なじませ', 0, 1, 0.05, (v) => `${v.toFixed(2)} 秒`, (v) => { opts.fade = v; later(); });
    start.set(opts.start); amount.set(Math.round(opts.amount * 100)); fade.set(opts.fade);
    knobs.replaceChildren(start.el, amount.el, fade.el);
    modeSeg.set(opts.mode);
    fillOvers();
    adopt();
    el.hidden = false;
    store.setView({ animId: id, playing: true, studio: false });
    offStore = store.subscribe((what) => { if (what === 'motions') fillOvers(); });
    trial.start(id);
    el.scrollIntoView({ block: 'nearest' });
    overSel.focus({ preventScroll: true });
  }

  overSel.addEventListener('change', () => { adopt(); later(); });
  maskSel.addEventListener('change', () => { masked = true; opts.mask = maskSel.value as ComposeMask; later(); });
  close.addEventListener('click', () => trial.stop('cancel'));
  makeNew.addEventListener('click', () => {
    const b = trial.base(), over = overOf(overSel.value);
    if (!b || !over) return;
    if (make(b) === b) return;
    if (!copy && !canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    const m = duplicateMotion(kept(b, over), { name: composeName(baseName, over.name) }), voice = voiceOf(b, over);
    trial.stop('done');
    if (!store.addMotion(m, LABEL)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    if (voice) ctx.guide?.set(m.id, voice); else ctx.guide?.copy(b.id, m.id);
    store.setView({ animId: m.id, playing: true, studio: false });
    ctx.toast(addedMotionText(m.name));
    made?.();
  });
  fixThis.addEventListener('click', () => {
    const b = trial.base(), over = overOf(overSel.value);
    if (!b || !over || copy) return;
    if (make(b) === b) return;
    const next = kept(b, over), voice = voiceOf(b, over);
    trial.stop('done');
    store.commitMotion(next, LABEL);
    if (voice) sounds.swap(b, next, voice);
    if (studio) store.setView({ studio: true });
    ctx.toast(`「${b.name}」に「${over.name}」を重ねました`);
    made?.();
  });

  return {
    el, open,
    presetOf: (id) => (copy && copy.id === id ? copy.preset : null),
    leave() { trial.stop('leave'); },
    dispose() { trial.stop('leave'); cancelAnimationFrame(raf); offStore?.(); sounds.dispose(); },
  };
}
