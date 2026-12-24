// ③ 動きと着せ替え（仕様 p9-ui-spec.md §6・口は src/rig/ui-types.ts）。
// 状態は ctx.store だけ。編集は character.ts の関数で新しい物を作り、store.commit で 1 手にする。
import './rig-motion.css';
import './rig-setup.css';
import { addSkin, applySkin, removeAttachment, removeSkin, renameSkin, renameVariant, setActive, updateSkin } from './character.ts';
import { duplicateMotion, motionFromJson, newMotion, simplifyMotion } from './motion-edit.ts';
import { RIG_MAX_SKINS, RigError } from './types.ts';
import type { AutoMotion, RigAnimation, RigCharacter, RigFamily, RigView } from './types.ts';
import type { RigSection, RigSectionCtx } from './ui-types.ts';
import { fieldEl, h, help, inlineInput, rangeEl, segEl, switchEl, thumbUrl } from './ui-motion-dom.ts';
import { CHEV, closeMenu, showMenu } from './ui-a-kit.ts';
import { mountDeform } from './ui-deform.ts';
import { mountFace } from './face/ui-face.ts';
import { mountVariantAi } from './face/ui-variant.ts';
import { foldField } from './ui-fold.ts';
import { mountRecolor } from './ui-recolor.ts';
import { mountInspector } from './ui-inspector.ts';
import { mountLive } from './ui-live.ts';
import { mountOwnList } from './ui-own-list.ts';
import { mountRenameNote } from './ui-rename-note.ts';
import { mountVoice } from './ui-voice.ts';
import type { MenuItem } from './ui-a-kit.ts';
import {
  addedLine, addedMotionText, AUTO_ROWS, autoPercent, canAddMotion, canAddSkin, canDuplicatePreset, checkNewMotion, durationLabel,
  importedCountText, duplicateMotionText, isSameLook, motionFileTooBig, motionReadError, MOTION_LIMIT_TEXT, MOTION_TOO_BIG_ERROR, nextSkinName, NEW_MOTION_DEFAULT, NEW_MOTION_DURATIONS, presetGroups,
  psdBaseName, skinIsCurrent, stepStatus, switchOn, totalVariants, variantRows, withAuto,
} from './ui-motion-model.ts';
import { openImageReason } from './ui-motion-model.ts';

const PSD_HELP = '同じ素体で描いた別の PSD から、同じ名前のパーツを替えの絵として足します。髪型だけ・表情だけの PSD でも使えます';

/** 名前を変えている札（入力欄を出す）。 */
interface Renaming { kind: 'skin' | 'var'; id: string; slot?: string }
/** 読み込む .ammotion の大きさの上限。 */

export function mountMotion(ctx: RigSectionCtx): RigSection {
  const store = ctx.store;
  const root = ctx.root;
  root.replaceChildren();
  const wrap = h('div', 'rm-root');
  root.append(wrap);

  let openSlot: string | null = null;
  let renaming: Renaming | null = null;
  /** いま開いている `…` のメニューの持ち主（これが居る間だけ、描き直しで閉じる）。 */
  let openAnchor: HTMLElement | null = null;
  let downOnOpen = false;
  let note = '';
  let busy = false;
  const memory: Record<keyof AutoMotion, number> = { breath: 1, blink: 1, sway: 1 };

  const commit = (next: RigCharacter, label: string): void => {
    const c = store.character;
    if (!c || next === c) return;
    store.commit(next, label);
  };

  /** 札の `…` のメニュー（② の行の `…` と同じ浮いた箱）。Esc・外クリック・別の `…` で閉じ、Esc ではフォーカスを `…` に戻す。 */
  const openMore = (anchor: HTMLElement, items: MenuItem[], label: string): void => {
    if (downOnOpen) { downOnOpen = false; return; } // 開いている `…` をもう一度押した = 閉じるだけ
    anchor.setAttribute('aria-expanded', 'true');
    openAnchor = anchor;
    showMenu(anchor, items, label);
    const box = document.querySelector('.ra-menu');
    const mo = new MutationObserver(() => {
      if (box && box.isConnected) return;
      mo.disconnect();
      anchor.setAttribute('aria-expanded', 'false');
      if (openAnchor === anchor) openAnchor = null;
    });
    mo.observe(document.body, { childList: true });
  };
  const onDown = (e: PointerEvent): void => { downOnOpen = !!openAnchor && e.target instanceof Node && openAnchor.contains(e.target); };
  document.addEventListener('pointerdown', onDown, true);
  const details = root.closest('details');
  const onToggle = (): void => { if (details && !details.open && openAnchor) closeMenu(); };
  details?.addEventListener('toggle', onToggle);

  // ---- 1. 動き（プリセット）----
  const animsBox = h('div', 'presets rm-anims');
  animsBox.setAttribute('role', 'radiogroup');
  animsBox.setAttribute('aria-label', '動き');
  let animSig = '';
  const presetList = (): RigAnimation[] => ctx.animations().filter((a) => a.builtin);
  const currentView = (): RigView => store.character?.view ?? store.template.view;
  const currentFamily = (): RigFamily => store.character?.family ?? store.template.family;
  const own = mountOwnList(ctx, { view: currentView, family: currentFamily, openMore, closeMore: () => { if (openAnchor) closeMenu(); }, trying: () => live.close() });
  /** いま選んでいる動き（プリセットか自分の動き）。プリセットに重ねている間は、そのプリセット。 */
  const findAnim = (id: string | null): RigAnimation | null => {
    const at = own.presetOf(id) ?? id;
    if (!at) return null;
    return ctx.animations().find((a) => a.id === at) ?? store.motions.find((m) => m.id === at) ?? null;
  };
  const dupBtn = h('button', 'btn btn-secondary btn-sm rm-dup', 'この動きを複製して直す');
  dupBtn.type = 'button';
  const stackBtn = h('button', 'btn btn-secondary btn-sm rm-stack', '動きを重ねる…');
  stackBtn.type = 'button';
  stackBtn.addEventListener('click', () => { const sel = findAnim(store.view.animId); if (sel) own.compose(sel.id); });
  const presetBar = h('div', 'rm-bar rm-preset-bar');
  presetBar.append(dupBtn, stackBtn);
  dupBtn.addEventListener('click', () => {
    own.leave();
    const sel = findAnim(store.view.animId);
    if (!sel || !canDuplicatePreset(sel)) return;
    if (!canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    const copy = simplifyMotion(duplicateMotion(sel));
    if (!store.addMotion(copy, '動きを複製')) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    store.setView({ animId: copy.id, studio: true });
  });
  const renderAnims = (): void => {
    const anims = presetList();
    const sig = anims.map((a) => a.id).join('|');
    const sel = findAnim(store.view.animId), cur = sel?.id ?? null;
    if (sig !== animSig) {
      animSig = sig;
      // 数が多いので、分け方の見出しをはさむ（1 つの分け方しか無ければ見出しは出さない）
      const groups = presetGroups(anims);
      animsBox.replaceChildren(animBtn(null, 'なし'), ...groups.flatMap((g) => [
        ...(groups.length > 1 ? [h('div', 'rm-anim-h', g.title)] : []), ...g.items.map((a) => animBtn(a.id, a.name)),
      ]));
    }
    for (const b of animsBox.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-checked', String((b.dataset.anim || null) === cur));
    }
    dupBtn.hidden = presetBar.hidden = !canDuplicatePreset(sel);
  };
  const animBtn = (id: string | null, name: string): HTMLButtonElement => {
    const b = h('button', undefined, name);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.anim = id ?? '';
    b.addEventListener('click', () => { store.setView(id ? { animId: id, playing: true, studio: false } : { animId: null, studio: false }); });
    return b;
  };

  // ---- 1b. 作る ----
  const ownNote = h('p', 'rm-note rm-own-note');
  ownNote.setAttribute('role', 'status');
  ownNote.hidden = true;
  const say = (text: string): void => { ownNote.textContent = text; ownNote.hidden = !text; };

  const newBtn = h('button', 'btn btn-secondary btn-sm', '新しい動き…');
  newBtn.type = 'button';
  const actBtn = h('button', 'btn btn-secondary btn-sm', '演じて作る…');
  actBtn.type = 'button';
  const loadBtn = h('button', 'btn btn-secondary btn-sm', '動きを読み込む…');
  loadBtn.type = 'button';
  const voice = mountVoice(ctx, {
    view: currentView, family: currentFamily,
    current() { const a = findAnim(store.view.animId); return a && !a.builtin ? store.settled.motions.find((m) => m.id === a.id) ?? null : a; },
    leave: () => own.leave(),
    opened: () => { closeForm(false); live.close(); },
  });
  const makeGrid = h('div', 'rm-make-grid');
  makeGrid.append(newBtn, actBtn, voice.openBtn, loadBtn);
  const ownBtns = h('div', 'rm-make rm-own-btns');
  ownBtns.append(makeGrid);

  // 新しい動きの入力の組
  const newForm = h('div', 'rm-newform');
  newForm.hidden = true;
  newForm.setAttribute('role', 'group');
  newForm.setAttribute('aria-label', '新しい動き');
  const nameIn = h('input', 'rg-input');
  nameIn.type = 'text';
  nameIn.maxLength = 40;
  nameIn.autocomplete = 'off';
  nameIn.setAttribute('aria-label', '動きの名前');
  let formSeconds: number = NEW_MOTION_DEFAULT.duration;
  const durSeg = segEl('長さ', NEW_MOTION_DURATIONS.map((d) => ({ v: String(d), t: durationLabel(d) })), (v) => { formSeconds = Number(v); durSeg.set(v); });
  const loopSw = switchEl('繰り返し', () => { /* 作るときに読む */ });
  const formNote = h('p', 'rm-note rm-own-note');
  formNote.setAttribute('role', 'alert');
  formNote.hidden = true;
  const makeBtn = h('button', 'btn btn-primary btn-sm', '作る');
  makeBtn.type = 'button';
  const cancelBtn = h('button', 'btn btn-secondary btn-sm', 'やめる');
  cancelBtn.type = 'button';
  const formBtns = h('div', 'rm-bar');
  formBtns.append(makeBtn, cancelBtn);
  const nameField = fieldEl('名前', nameIn);
  const durField = fieldEl('長さ', durSeg.el);
  newForm.append(nameField.el, durField.el, loopSw.el, formNote, formBtns);
  const openForm = (): void => {
    voice.close();
    live.close();
    nameIn.value = NEW_MOTION_DEFAULT.name;
    formSeconds = NEW_MOTION_DEFAULT.duration;
    durSeg.set(String(formSeconds));
    loopSw.set(NEW_MOTION_DEFAULT.loop);
    formNote.hidden = true;
    newForm.hidden = false;
    newBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => { nameIn.focus(); nameIn.select(); });
  };
  const closeForm = (refocus: boolean): void => {
    newForm.hidden = true;
    newBtn.setAttribute('aria-expanded', 'false');
    if (refocus) newBtn.focus();
  };
  newBtn.setAttribute('aria-expanded', 'false');
  newBtn.addEventListener('click', () => { if (newForm.hidden) openForm(); else closeForm(true); });
  cancelBtn.addEventListener('click', () => closeForm(true));
  const makeMotion = (): void => {
    const chk = checkNewMotion({ name: nameIn.value, duration: formSeconds, loop: loopSw.input.checked });
    if (!chk.ok) { formNote.textContent = chk.reason; formNote.hidden = false; nameIn.focus(); return; }
    if (!canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    const m = newMotion(currentView(), { name: chk.name, duration: chk.duration, loop: chk.loop, family: currentFamily() });
    if (!store.addMotion(m, '新しい動き')) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    closeForm(false);
    store.setView({ animId: m.id, studio: true });
  };
  makeBtn.addEventListener('click', makeMotion);
  newForm.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeForm(true); }
    else if (e.key === 'Enter' && e.target === nameIn) { e.preventDefault(); makeMotion(); }
  });

  const loadMotion = async (): Promise<void> => {
    say('');
    const file = await ctx.pickFile('.ammotion,.json');
    if (!file) return;
    try {
      if (motionFileTooBig(file.size)) { say(MOTION_TOO_BIG_ERROR); ctx.toast(MOTION_TOO_BIG_ERROR, 'error'); return; } // 読まずに断る（上限 1MB）
      const m = motionFromJson(await file.text(), file.size);
      if (!canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
      const n = store.importMotions([m], '動きを読み込む');
      if (n === 1) ctx.toast(addedMotionText(m.name));
      else if (n > 1) ctx.toast(importedCountText(n));
      else ctx.toast(duplicateMotionText(m.name));
    } catch (e) {
      const text = motionReadError(file.name, e);
      say(text);
      ctx.toast(text, 'error');
    }
  };
  loadBtn.addEventListener('click', () => { void loadMotion(); });

  // ---- 2. 自動の動き ----
  const autoBox = h('div', 'rm-auto');
  const switches = new Map<keyof AutoMotion, ReturnType<typeof switchEl>>();
  const ranges = new Map<keyof AutoMotion, ReturnType<typeof rangeEl>>();
  const strength = h('details', 'section rs-details rm-details');
  const sSum = h('summary');
  sSum.append(h('span', undefined, '強さ'));
  sSum.insertAdjacentHTML('beforeend', '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>');
  const sBody = h('div', 'section-body');
  strength.append(sSum, sBody);
  for (const row of AUTO_ROWS) {
    const sw = switchEl(row.label, (on) => {
      const v = on ? switchOn(memory[row.key]) : 0;
      store.setView({ auto: withAuto(store.view.auto, row.key, v) });
    });
    switches.set(row.key, sw);
    autoBox.append(sw.el);
    const r = rangeEl(row.label, 0, 200, 5, (v) => autoPercent(v / 100), (v) => {
      if (v > 0) memory[row.key] = v / 100;
      store.setView({ auto: withAuto(store.view.auto, row.key, v / 100) });
    });
    ranges.set(row.key, r);
    sBody.append(r.el);
  }
  autoBox.append(strength);
  const renderAuto = (): void => {
    const a = store.view.auto;
    for (const row of AUTO_ROWS) {
      if (a[row.key] > 0) memory[row.key] = a[row.key];
      switches.get(row.key)?.set(a[row.key] > 0);
      ranges.get(row.key)?.set(Math.round(a[row.key] * 100));
    }
  };

  // ---- 3. スキン ----
  const skinCount = h('span', 'rm-count');
  const skinList = h('div', 'rm-chips');
  const skinBar = h('div', 'rm-bar');
  const skinAdd = h('button', 'btn btn-secondary btn-sm rm-add', '＋ 今の見た目を保存');
  skinAdd.type = 'button';
  skinAdd.addEventListener('click', () => {
    const c = store.character;
    if (!c || !canAddSkin(c)) return;
    commit(addSkin(c, nextSkinName(c.skins)), 'スキンを保存');
  });
  const renderSkins = (): void => {
    const c = store.character;
    if (!c) return;
    skinCount.textContent = String(c.skins.length);
    skinList.replaceChildren();
    skinBar.replaceChildren();
    skinBar.hidden = true;
    if (openAnchor) closeMenu();
    if (renaming?.kind === 'skin' && !c.skins.some((s) => s.id === renaming?.id)) renaming = null;
    for (const s of c.skins) {
      const chip = h('div', 'rm-chip');
      const main = h('button', 'rm-chip-main');
      main.append(h('span', 'rm-chip-text', s.name));
      main.type = 'button';
      main.title = s.name;
      main.setAttribute('aria-pressed', String(skinIsCurrent(c, s)));
      main.addEventListener('click', () => { const cur = store.character; if (cur) commit(applySkin(cur, s.id), `スキン: ${s.name}`); });
      const more = h('button', 'rm-chip-more', '…');
      more.type = 'button';
      more.setAttribute('aria-label', `${s.name} の操作`);
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', () => {
        const cur = store.character;
        if (!cur) return;
        openMore(more, [
          { label: '名前を変える', run: () => { renaming = { kind: 'skin', id: s.id }; renderSkins(); } },
          { label: '今の見た目で上書き', disabled: isSameLook(cur, s), run: () => { const c2 = store.character; if (c2) commit(updateSkin(c2, s.id), `スキンを上書き: ${s.name}`); } },
          { label: '消す', danger: true, run: () => { const c2 = store.character; if (c2) commit(removeSkin(c2, s.id), 'スキンを消す'); } },
        ], `${s.name} の操作`);
      });
      chip.append(main, more);
      skinList.append(chip);
    }
    skinAdd.disabled = !canAddSkin(c);
    if (c.skins.length >= RIG_MAX_SKINS) skinAdd.dataset.tip = `スキンは ${RIG_MAX_SKINS} 個までです`;
    else delete skinAdd.dataset.tip;
    if (renaming?.kind === 'skin') {
      const sk = c.skins.find((x) => x.id === renaming?.id);
      if (sk) fillRename(skinBar, sk.name, 'スキンの名前', (name) => { const cur = store.character; if (cur) commit(renameSkin(cur, sk.id, name), 'スキン名を変える'); }, () => renderSkins());
    }
  };

  /** 名前を変える入力欄（Enter で決める・Esc でやめる）。 */
  const fillRename = (bar: HTMLElement, name: string, label: string, apply: (n: string) => void, redraw: () => void): void => {
    bar.hidden = false;
    bar.append(inlineInput(name, label, (v) => { const r = renaming; renaming = null; if (v !== null && r) apply(v); redraw(); }));
  };

  // ---- 4. バリエーション ----
  const varCount = h('span', 'rm-count');
  const varList = h('div', 'rm-vlist');
  const renameNote = mountRenameNote(ctx);
  const renderVariants = (): void => {
    const c = store.character;
    if (!c) return;
    const rows = variantRows(c, store.template);
    varCount.textContent = String(rows.length);
    varList.replaceChildren();
    if (openSlot && !rows.some((r) => r.slotId === openSlot)) openSlot = null;
    if (openAnchor) closeMenu();
    if (renaming?.kind === 'var' && (renaming.slot !== openSlot || !c.slots[renaming.slot ?? '']?.variants.some((v) => v.id === renaming?.id))) renaming = null;
    if (rows.length === 0) { varList.append(h('p', 'rm-note', '絵のあるパーツがありません')); varList.classList.add('rm-vlist-empty'); return; }
    varList.classList.remove('rm-vlist-empty');
    for (const r of rows) {
      const isOpen = r.slotId === openSlot;
      const row = h('button', 'rm-vrow');
      row.type = 'button';
      row.setAttribute('aria-expanded', String(isOpen));
      row.append(h('span', 'rm-vname', r.label), h('span', 'rm-vnum', String(r.count)), h('span', 'rm-vcur', r.activeName));
      row.addEventListener('click', () => { openSlot = isOpen ? null : r.slotId; renaming = null; renameNote.clear(); renderVariants(); });
      varList.append(row);
      if (isOpen) varList.append(variantPanel(c, r.slotId));
    }
  };
  const variantPanel = (c: RigCharacter, slotId: string): HTMLElement => {
    const content = c.slots[slotId];
    const panel = h('div', 'rm-vpanel');
    const grid = h('div', 'rm-thumbs');
    const none = h('button', 'rm-thumb rm-thumb-none');
    none.type = 'button';
    none.setAttribute('aria-pressed', String(content.active === -1));
    none.append(h('span', 'rm-thumb-img', '—'), h('span', 'rm-thumb-name', 'なし'));
    none.addEventListener('click', () => { const cur = store.character; if (cur) commit(setActive(cur, slotId, -1), 'バリエーション: なし'); });
    grid.append(none);
    content.variants.forEach((v, i) => {
      const w = h('div', 'rm-thumbwrap');
      const b = h('button', 'rm-thumb');
      b.type = 'button';
      b.title = v.name;
      b.setAttribute('aria-pressed', String(content.active === i));
      const img = h('span', 'rm-thumb-img');
      const url = thumbUrl(v);
      if (url) img.style.backgroundImage = `url(${url})`;
      b.append(img, h('span', 'rm-thumb-name', v.name));
      b.addEventListener('click', () => { const cur = store.character; if (cur) commit(setActive(cur, slotId, i), `バリエーション: ${v.name}`); });
      const more = h('button', 'rm-thumb-more', '…');
      more.type = 'button';
      more.setAttribute('aria-label', `${v.name} の操作`);
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', () => openMore(more, [
        { label: '名前を変える', run: () => { renaming = { kind: 'var', id: v.id, slot: slotId }; renderVariants(); } },
        { label: '消す', danger: true, run: () => { const cur = store.character; if (cur) commit(removeAttachment(cur, v.id), 'バリエーションを消す'); } },
      ], `${v.name} の操作`));
      w.append(b, more);
      grid.append(w);
    });
    panel.append(grid);
    const bar = h('div', 'rm-bar');
    bar.hidden = true;
    if (renaming?.kind === 'var' && renaming.slot === slotId) {
      const v = content.variants.find((x) => x.id === renaming?.id);
      if (v) fillRename(bar, v.name, 'バリエーションの名前', (n) => {
        const cur = store.character;
        if (cur) { commit(renameVariant(cur, slotId, v.id, n), 'バリエーション名を変える'); renameNote.show(cur); }
      }, () => renderVariants());
    }
    const add = h('button', 'btn btn-secondary btn-sm rm-add', '＋ 絵を足す');
    add.type = 'button';
    add.dataset.tip = 'PNG を足します。キャンバスと同じ大きさならその位置のまま、違えば今の絵の中心に合わせます';
    add.addEventListener('click', async () => {
      const f = await ctx.pickFile('.png');
      if (f) await ctx.addImageVariant(slotId, f);
    });
    const open = h('button', 'btn btn-secondary btn-sm rm-add', '開いている画像を足す');
    open.type = 'button';
    open.dataset.act = 'add-open';
    open.addEventListener('click', () => { const w = ctx.workingImage(); if (w) void ctx.addImageVariant(slotId, w); });
    openBtn = open;
    syncOpenBtn();
    const adds = h('div', 'rm-adds');
    adds.append(add, open);
    panel.append(bar, renameNote.el, adds);
    return panel;
  };
  /** 画像を開いた・閉じたで変わるのはこのボタンだけ（一覧は作り直さない。開いている `…` や入力中の名前を消さない）。 */
  let openBtn: HTMLButtonElement | null = null;
  const syncOpenBtn = (): void => {
    if (!openBtn) return;
    const why = openImageReason(ctx.workingImage() !== null);
    openBtn.disabled = why !== null;
    openBtn.dataset.tip = why ?? '大きさを合わせて足します';
  };
  const offWorking = ctx.onWorkingImageChange(syncOpenBtn);

  // ---- 5. PSD から足す ----
  const psdBtn = h('button', 'btn btn-secondary btn-sm', 'バリエーションを足す（PSD）…');
  psdBtn.type = 'button';
  const psdNote = h('p', 'rm-note');
  psdNote.setAttribute('aria-live', 'polite');
  const addPsd = async (): Promise<void> => {
    if (busy) return;
    const file = await ctx.pickFile('.psd');
    const c0 = store.character;
    if (!file || !c0) return;
    busy = true;
    psdBtn.disabled = true;
    ctx.showError(null);
    psdNote.textContent = '';
    let stop: (() => void) | null = null;
    let stopped = false;
    const cancel = (): void => { stopped = true; stop?.(); };
    const show = (text: string, ratio?: number): void => ctx.setBusy({ text, ratio, cancel });
    show('PSD を読んでいます');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const c1 = ctx.request<'source'>({ type: 'psd', bytes, name: file.name }, (d, t) => show('PSD を読んでいます', t > 0 ? d / t : undefined));
      stop = c1.cancel;
      const { source } = await c1.promise;
      if (stopped) throw new RigError('cancelled', 'cancelled');
      const base = store.character ?? c0;
      const before = totalVariants(base);
      show('バリエーションを足しています');
      const c2 = ctx.request<'character'>({ type: 'add-variants', character: base, template: store.template, source, label: psdBaseName(file.name) },
        (d, t) => show('バリエーションを足しています', t > 0 ? d / t : undefined));
      stop = c2.cancel;
      const reply = await c2.promise;
      if (store.character !== base) { ctx.toast('途中で変わったので、反映しませんでした', 'error'); return; }
      store.commit(reply.character, 'バリエーションを足す');
      note = addedLine(reply.notes, totalVariants(reply.character) - before);
      psdNote.textContent = note;
    } catch (e) {
      ctx.showError(e);
    } finally {
      busy = false;
      psdBtn.disabled = false;
      ctx.setBusy(null);
    }
  };
  psdBtn.addEventListener('click', () => { void addPsd(); });

  // ---- 組み立て ----
  const empty = h('p', 'rm-note rm-empty', '絵を入れると使えます');
  const body = h('div', 'rm-body');
  const skinHead = fieldEl('スキン', null, '着せ替えの組です。押すと、その組の絵に替わります');
  skinHead.head.append(skinCount);
  const varHead = fieldEl('バリエーション', null, 'パーツごとの替えの絵です。行を押すと開きます');
  varHead.head.append(varCount);
  const motionHead = fieldEl('動き', animsBox);
  motionHead.el.append(presetBar);
  const makeField = fieldEl('作る', ownBtns).el;
  makeField.classList.add('rm-make-field');
  makeField.append(newForm, voice.el, ownNote);
  const autoHead = fieldEl('自動の動き', autoBox, '呼吸・まばたき・髪や裾の揺れを、動きに重ねます');
  const face = mountFace(ctx);
  const variantAi = mountVariantAi(ctx);
  const deform = mountDeform(ctx);
  const skinField = h('div', 'field');
  const recolor = mountRecolor(ctx);
  skinField.append(skinHead.head, skinList, skinBar, skinAdd, recolor.el);
  const varField = h('div', 'field');
  varField.append(varHead.head, varList);
  const psdRow = h('div', 'rm-psd');
  psdRow.append(psdBtn, help(PSD_HELP, 'バリエーションを足す'));
  // 畳める欄（開け閉めは覚える）
  const folds = h('div', 'rm-folds');
  folds.append(foldField('auto', autoHead.el), foldField('deform', deform.el), foldField('skin', skinField), foldField('var', varField));
  // 演じる欄と、選んだ骨とキーの数値の欄。出し入れは、それぞれの中でする
  const live = mountLive(ctx);
  const inspector = mountInspector(ctx);
  actBtn.setAttribute('aria-expanded', 'false');
  // 演じる欄が開いている間、ステージは演じる方の姿になる。ほかの欄（新しい動き・声・重ねる・ずらす）とは、一度に 1 つだけ開く
  actBtn.addEventListener('click', () => {
    if (live.opened) { live.el.scrollIntoView({ block: 'start' }); return; }
    own.leave();
    voice.close();
    closeForm(false);
    live.open();
  });
  body.append(inspector.el, makeField, motionHead.el, own.el, face.el, variantAi.el, folds, psdRow, psdNote);
  wrap.append(empty, live.el, body);

  // スタジオの間と、演じる欄が開いている間は、「顔の動き」のほかを 1 つに畳む
  const others = h('details', 'ra-details rm-others');
  const othersHead = h('summary');
  othersHead.append(h('span', undefined, 'ほかの設定'));
  othersHead.insertAdjacentHTML('beforeend', CHEV);
  const othersBody = h('div', 'rm-others-body');
  others.append(othersHead, othersBody);
  const above = [motionHead.el, own.el], below = [variantAi.el, folds, psdRow, psdNote];
  /** その場でスクロールする一覧の位置（付け替えると頭へ戻るので、覚えて戻す）。 */
  const tops = new Map<HTMLElement, number>([[animsBox, 0], [own.grid, 0], [varList, 0]]);
  const keepTops = (): void => { for (const x of tops.keys()) if (x.clientHeight > 0) tops.set(x, x.scrollTop); };
  const putTops = (): void => { for (const [x, top] of tops) if (x.clientHeight > 0) x.scrollTop = top; };
  others.addEventListener('toggle', () => { if (others.open) putTops(); });
  const fold = (): void => {
    const on = store.view.studio || live.opened;
    if (on === others.isConnected) return;
    const at = document.activeElement;
    const inside = at instanceof HTMLElement && [...above, ...below, others].some((x) => x.contains(at)) ? at : null;
    const seen = !!inside?.matches(':focus-visible');
    keepTops();
    if (on) {
      others.open = false;
      othersBody.append(...above, ...below);
      face.el.after(others);
      if (seen) othersHead.focus({ preventScroll: true });
    } else {
      face.el.before(...above);
      face.el.after(...below);
      others.remove();
      putTops();
      if (seen && inside?.isConnected) { inside.focus({ preventScroll: true }); inside.scrollIntoView({ block: 'nearest' }); }
    }
  };
  const offLive = live.onToggle((open) => { actBtn.setAttribute('aria-expanded', String(open)); fold(); });

  const animName = (): string | null => findAnim(store.view.animId)?.name ?? null;
  const renderAll = (what: 'character' | 'view' | 'template' | 'motions' | 'init'): void => {
    const c = store.character;
    body.hidden = !c;
    empty.hidden = !!c;
    fold();
    if (!c) { voice.render(); ctx.setStatus(''); return; }
    if (what === 'character' || what === 'template' || what === 'init') { renderSkins(); renderVariants(); recolor.render(); own.render(); } else if (what === 'motions') own.refresh(); else own.mark();
    voice.render();
    renderAnims();
    renderAuto();
    face.render();
    variantAi.render();
    deform.render();
    ctx.setStatus(stepStatus(store.view.studio, animName(), c.skins.length));
  };
  renderAll('init');
  const off = store.subscribe((what) => {
    if (what === 'view' && store.view.step !== 3 && openAnchor) closeMenu(); // 別の段を開いた = ③ を閉じた
    renderAll(what);
  });

  return {
    dispose() {
      off();
      offWorking();
      document.removeEventListener('pointerdown', onDown, true);
      details?.removeEventListener('toggle', onToggle);
      if (openAnchor) closeMenu();
      face.dispose();
      variantAi.dispose();
      deform.dispose();
      recolor.dispose();
      renameNote.dispose();
      voice.dispose();
      own.dispose();
      offLive();
      live.dispose();
      inspector.dispose();
      root.replaceChildren();
    },
  };
}
