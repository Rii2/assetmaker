// ③ 動きと着せ替え（仕様 p9-ui-spec.md §6・口は src/rig/ui-types.ts）。
// 状態は ctx.store だけ。編集は character.ts の関数で新しい物を作り、store.commit で 1 手にする。
import './rig-motion.css';
import './rig-setup.css';
import { addSkin, applySkin, removeAttachment, removeSkin, renameSkin, renameVariant, setActive, updateSkin } from './character.ts';
import { RIG_MAX_SKINS, RigError } from './types.ts';
import type { AutoMotion, RigAnimation, RigCharacter } from './types.ts';
import type { RigSection, RigSectionCtx } from './ui-types.ts';
import { fieldEl, h, help, inlineInput, rangeEl, switchEl, thumbUrl } from './ui-motion-dom.ts';
import { closeMenu, showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import {
  addedLine, AUTO_ROWS, autoPercent, canAddSkin, isSameLook, motionStatus, nextSkinName, psdBaseName, skinIsCurrent, switchOn, totalVariants, variantRows, withAuto,
} from './ui-motion-model.ts';

const PSD_HELP = '同じ素体で描いた別の PSD から、同じ名前のパーツを替えの絵として足します。髪型だけ・表情だけの PSD でも使えます';

/** 名前を変えている札（入力欄を出す）。 */
interface Renaming { kind: 'skin' | 'var'; id: string; slot?: string }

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

  // ---- 1. 動き ----
  const animsBox = h('div', 'presets rm-anims');
  animsBox.setAttribute('role', 'radiogroup');
  animsBox.setAttribute('aria-label', '動き');
  let animSig = '';
  const renderAnims = (): void => {
    const anims = ctx.animations();
    const sig = anims.map((a) => a.id).join('|');
    const cur = store.view.animId;
    if (sig !== animSig) {
      animSig = sig;
      animsBox.replaceChildren(animBtn(null, 'なし'), ...anims.map((a) => animBtn(a.id, a.name)));
    }
    for (const b of animsBox.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-checked', String((b.dataset.anim || null) === cur));
    }
  };
  const animBtn = (id: string | null, name: string): HTMLButtonElement => {
    const b = h('button', undefined, name);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.anim = id ?? '';
    b.addEventListener('click', () => { store.setView(id ? { animId: id, playing: true } : { animId: null }); });
    return b;
  };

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
      row.addEventListener('click', () => { openSlot = isOpen ? null : r.slotId; renaming = null; renderVariants(); });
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
      if (v) fillRename(bar, v.name, 'バリエーションの名前', (n) => { const cur = store.character; if (cur) commit(renameVariant(cur, slotId, v.id, n), 'バリエーション名を変える'); }, () => renderVariants());
    }
    const add = h('button', 'btn btn-secondary btn-sm rm-add', '＋ 絵を足す');
    add.type = 'button';
    add.dataset.tip = 'PNG を足します。キャンバスと同じ大きさならその位置のまま、違えば今の絵の中心に合わせます';
    add.addEventListener('click', async () => {
      const f = await ctx.pickFile('.png');
      if (f) await ctx.addImageVariant(slotId, f);
    });
    panel.append(bar, add);
    return panel;
  };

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
  const autoHead = fieldEl('自動の動き', autoBox, '呼吸・まばたき・髪や裾の揺れを、動きに重ねます');
  const skinField = h('div', 'field');
  skinField.append(skinHead.head, skinList, skinBar, skinAdd);
  const varField = h('div', 'field');
  varField.append(varHead.head, varList);
  const psdRow = h('div', 'rm-psd');
  psdRow.append(psdBtn, help(PSD_HELP, 'バリエーションを足す'));
  body.append(motionHead.el, autoHead.el, skinField, varField, psdRow, psdNote);
  wrap.append(empty, body);

  const animName = (anims: RigAnimation[]): string | null => {
    const id = store.view.animId;
    return id ? (anims.find((a) => a.id === id)?.name ?? null) : null;
  };
  const renderAll = (what: 'character' | 'view' | 'template' | 'init'): void => {
    const c = store.character;
    body.hidden = !c;
    empty.hidden = !!c;
    if (!c) { ctx.setStatus(''); return; }
    if (what !== 'view') { renderSkins(); renderVariants(); }
    renderAnims();
    renderAuto();
    ctx.setStatus(motionStatus(animName(ctx.animations()), c.skins.length));
  };
  renderAll('init');
  const off = store.subscribe((what) => {
    if (what === 'view' && store.view.step !== 3 && openAnchor) closeMenu(); // 別の段を開いた = ③ を閉じた
    if (what === 'motions') return; // 〔仮〕SECT（スタジオ第 2 波）が自分の動きの一覧を描く
    renderAll(what);
  });

  return {
    dispose() {
      off();
      document.removeEventListener('pointerdown', onDown, true);
      details?.removeEventListener('toggle', onToggle);
      if (openAnchor) closeMenu();
      root.replaceChildren();
    },
  };
}
