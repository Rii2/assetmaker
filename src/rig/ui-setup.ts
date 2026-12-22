// ① 素体（契約 p9 §6・仕様 p9-ui-spec.md §4）。素体を選ぶ → 絵を入れる → 取り込みの設定。取り込み・確かめ・段の移動は枠がやる。
import { emptyCharacter } from './character.ts';
import { guideImage } from './mannequin.ts';
import { parseTemplate, serializeTemplate } from './package.ts';
import { RIG_EXPORT_DEFAULT } from './types.ts';
import type { BuildOptions, RigTemplate } from './types.ts';
import { CHEV, closeMenu, esc, helpSpan, mountHelps, moreButton, showMenu, thumbEl } from './ui-a-kit.ts';
import {
  LOCK_TEXT, builtinTemplates, cardName, notesLine, setupStatus, templateJsonName, templateKind, templatePsdName, userTemplates,
} from './ui-setup-model.ts';
import type { RigSection, RigSectionCtx } from './ui-types.ts';
import { mountKeys } from './ui-keys.ts';
import './rig-setup.css';

const JOINT_CHOICES: readonly { v: BuildOptions['joints']; label: string }[] = [
  { v: 'auto', label: '自動' }, { v: 'template', label: '素体どおり' }, { v: 'fit', label: '絵に合わせる' },
];

export function mountSetup(ctx: RigSectionCtx): RigSection {
  const { store, root } = ctx;
  root.replaceChildren();
  const el = document.createElement('div');
  el.className = 'ra-root';
  el.innerHTML = `
    <div class="field">
      <div class="label"><span class="label-text">素体${helpSpan('同じ素体に合わせた絵は、同じアニメーションで動きます', '素体')}</span></div>
      <div class="presets ra-cards" role="radiogroup" aria-label="素体" data-r="cards"></div>
      <div class="ra-users" data-r="users" hidden></div>
      <div class="ra-userbar"><button type="button" class="btn btn-ghost btn-sm" data-a="load-template">素体を読み込む…</button></div>
      <p class="ra-note" data-r="lock" hidden>${esc(LOCK_TEXT)}</p>
    </div>
    <div class="ra-imports">
      <button type="button" class="btn btn-primary" data-a="psd" data-tip="レイヤーの名前でパーツを割り当てます">PSD を開く…</button>
      <button type="button" class="btn btn-secondary" data-a="parts">08 のパーツから</button>
      <button type="button" class="btn btn-secondary" data-a="sample">サンプルで試す</button>
      <button type="button" class="btn btn-secondary" data-a="amchar">保存した物を開く…</button>
    </div>
    <details class="ra-details" data-r="prefs">
      <summary><span>取り込みの設定</span>${CHEV}</summary>
      <div class="ra-details-body">
        <label class="switch"><span class="switch-text"><span class="label-text">ひじ・ひざで分ける${helpSpan('腕や脚が 1 枚のとき、曲がるように 2 枚に分けます', 'ひじ・ひざで分ける')}</span></span><input type="checkbox" role="switch" data-p="splitLimbs" /><span class="track" aria-hidden="true"></span></label>
        <label class="switch"><span class="switch-text"><span class="label-text">隠れた所を埋める${helpSpan('08 のパーツは、重なっていた所が抜けています。動かしたときに穴が見えないよう、周りの色で埋めます。PSD には使いません', '隠れた所を埋める')}</span></span><input type="checkbox" role="switch" data-p="fillHidden" /><span class="track" aria-hidden="true"></span></label>
        <div class="field ra-joints">
          <div class="label"><span class="label-text">関節${helpSpan('自動: 素体の PSD に描いた絵なら素体どおり、それ以外は絵の形から合わせます', '関節')}</span></div>
          <div class="seg" role="radiogroup" aria-label="関節の決め方">${JOINT_CHOICES.map((j) => `<button type="button" role="radio" data-j="${j.v}" aria-checked="false">${j.label}</button>`).join('')}</div>
        </div>
      </div>
    </details>
    <div class="ra-sep"></div>
    <div class="ra-psdrow">
      <button type="button" class="btn btn-secondary btn-sm" data-a="template-psd">素体の PSD を書き出す</button>
      ${helpSpan('名前の付いた空のレイヤーと、ガイドの人形が入った PSD です。ここに描いて開くと、そのまま動きます', '素体の PSD')}
    </div>
    <div class="ra-after" data-r="after" hidden>
      <p class="ra-note" data-r="notes"></p>
      <button type="button" class="btn btn-secondary btn-sm" data-a="fix-loose" hidden>割り当てを直す</button>
    </div>`;
  root.append(el);
  mountHelps(el, 'ras');
  // 手描きのコマ（中割り）: キャラクターが無くても使える（docs/assetmaker/top3-contract.md §3）
  const keysPanel = mountKeys(ctx);
  el.append(keysPanel.el);

  const q = <T extends HTMLElement>(sel: string): T => el.querySelector<T>(sel)!;
  const cardsEl = q('[data-r="cards"]');
  const usersEl = q('[data-r="users"]');
  const lockEl = q('[data-r="lock"]');
  const afterEl = q('[data-r="after"]');
  const notesEl = q('[data-r="notes"]');
  const fixBtn = q<HTMLButtonElement>('[data-a="fix-loose"]');
  const partsBtn = q<HTMLButtonElement>('[data-a="parts"]');
  const psdBtn = q<HTMLButtonElement>('[data-a="template-psd"]');
  let alive = true;
  let busy = false;
  let notes = '';

  // ---- 素体の札 ----------------------------------------------------------------------------
  const thumbTimers: number[] = [];
  const fillCardThumb = (t: RigTemplate, slot: HTMLElement): void => {
    thumbTimers.push(window.setTimeout(() => {
      if (!alive) return;
      try { slot.replaceChildren(thumbEl(guideImage(t), 44, 'ra-card-img')); } catch { /* 絵が作れなくても札は使える */ }
    }, 0));
  };
  let cardIds = '';
  function renderCards(): void {
    const list = builtinTemplates(store.templates);
    const key = list.map((t) => t.id).join(',');
    if (key !== cardIds) {
      cardIds = key;
      cardsEl.replaceChildren();
      let kind = '';
      for (const t of list) {
        if (templateKind(t) !== kind) {
          kind = templateKind(t);
          const h = document.createElement('span');
          h.className = 'ra-card-h'; h.textContent = kind;
          cardsEl.append(h);
        }
        const b = document.createElement('button');
        b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.t = t.id;
        b.innerHTML = `<span class="ra-card-slot"></span><span class="ra-card-name">${esc(cardName(t))}</span>`;
        cardsEl.append(b);
        fillCardThumb(t, b.querySelector<HTMLElement>('.ra-card-slot')!);
      }
    }
    const locked = !!store.character;
    for (const b of cardsEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-checked', String(b.dataset.t === store.template.id));
      b.disabled = locked;
    }
  }

  // ---- 自分の素体 --------------------------------------------------------------------------
  let usersKey = '';
  function renderUsers(): void {
    const list = userTemplates(store.templates);
    const locked = !!store.character;
    const key = `${list.map((t) => `${t.id}:${t.name}`).join(',')}|${store.template.id}|${locked}`;
    usersEl.hidden = list.length === 0;
    if (key === usersKey) return;
    usersKey = key;
    usersEl.replaceChildren();
    for (const t of list) {
      const row = document.createElement('div');
      row.className = 'ra-urow';
      row.dataset.t = t.id;
      row.setAttribute('role', 'radio');
      row.setAttribute('aria-checked', String(t.id === store.template.id));
      if (locked) row.setAttribute('aria-disabled', 'true'); else row.tabIndex = 0;
      const name = document.createElement('span');
      name.className = 'ra-uname'; name.textContent = t.name; name.title = t.name;
      const more = moreButton(`${t.name}のメニュー`);
      more.dataset.a = 'user-menu';
      row.append(name, more);
      usersEl.append(row);
    }
  }
  usersEl.addEventListener('click', (e) => {
    const target = e.target as Element;
    const row = target.closest<HTMLElement>('.ra-urow');
    if (!row) return;
    const t = store.templates.find((x) => x.id === row.dataset.t);
    if (!t) return;
    if (target.closest('[data-a="user-menu"]')) {
      showMenu(target.closest<HTMLElement>('button')!, [
        { label: 'JSON で書き出す', run: () => ctx.save(new Blob([serializeTemplate(t)], { type: 'application/json' }), templateJsonName(t)) },
        { label: '消す', danger: true, run: () => { void (async () => { if (await ctx.confirm(`素体「${t.name}」を消しますか`, '消す')) store.removeTemplate(t.id); })(); } },
      ], `${t.name}のメニュー`);
      return;
    }
    if (!store.character) store.setTemplate(t.id);
  });
  usersEl.addEventListener('keydown', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.ra-urow');
    if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (!store.character) store.setTemplate(row.dataset.t!); }
  });
  cardsEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-t]');
    if (b && !b.disabled && !store.character) store.setTemplate(b.dataset.t!);
  });

  // ---- 設定 --------------------------------------------------------------------------------
  function renderPrefs(): void {
    const p = ctx.prefs();
    for (const i of el.querySelectorAll<HTMLInputElement>('input[data-p]')) i.checked = !!p[i.dataset.p as 'splitLimbs' | 'fillHidden'];
    for (const b of el.querySelectorAll<HTMLButtonElement>('button[data-j]')) b.setAttribute('aria-checked', String(b.dataset.j === p.joints));
  }
  el.addEventListener('change', (e) => {
    const i = e.target as HTMLInputElement;
    if (i.dataset.p === 'splitLimbs' || i.dataset.p === 'fillHidden') { ctx.setPrefs({ [i.dataset.p]: i.checked }); renderPrefs(); }
  });

  // ---- 取り込みの後の 1 行 -----------------------------------------------------------------
  function renderAfter(): void {
    const c = store.character;
    const loose = c ? c.loose.length : 0;
    afterEl.hidden = !c || (!notes && loose === 0);
    notesEl.textContent = notes;
    notesEl.hidden = !notes;
    fixBtn.hidden = loose === 0;
  }

  function refreshParts(): void {
    const has = ctx.hasParts();
    partsBtn.disabled = !has;
    if (has) delete partsBtn.dataset.tip; else partsBtn.dataset.tip = '08 でパーツを分けると使えます';
  }

  function update(): void {
    renderCards();
    renderUsers();
    lockEl.hidden = !store.character;
    refreshParts();
    psdBtn.disabled = busy;
    renderPrefs();
    renderAfter();
    ctx.setStatus(setupStatus(store.template));
  }

  // ---- 操作 --------------------------------------------------------------------------------
  const pickAnd = async (accept: string): Promise<void> => {
    ctx.showError(null);
    const f = await ctx.pickFile(accept);
    if (f) await ctx.openFile(f);
  };
  async function exportTemplatePsd(): Promise<void> {
    const t = store.template;
    ctx.showError(null);
    busy = true; update();
    try {
      const call = ctx.request<'files'>({
        type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'template-psd' },
        character: emptyCharacter(t, t.name, t.width, t.height), template: t, animations: [],
      });
      ctx.setBusy({ text: '素体の PSD を作っています', cancel: () => call.cancel() });
      const r = await call.promise;
      for (const f of r.files) ctx.save(new Blob([f.data as unknown as BlobPart], { type: 'image/vnd.adobe.photoshop' }), f.name || templatePsdName(t));
    } catch (err) { ctx.showError(err, 'export'); }
    finally { ctx.setBusy(null); busy = false; if (alive) update(); }
  }
  async function loadTemplateFile(): Promise<void> {
    ctx.showError(null);
    const f = await ctx.pickFile('.json');
    if (!f) return;
    try {
      const t = parseTemplate(await f.text());
      store.addTemplate(t);
      if (!store.templates.some((x) => x.id === t.id)) { ctx.toast('この素体は足せません', 'error'); return; }
      if (!store.character) store.setTemplate(t.id);
      ctx.toast(`素体「${t.name}」を足しました`);
    } catch (err) { ctx.showError(err, 'template'); }
  }
  el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-a]');
    if (!b || b.disabled) return;
    switch (b.dataset.a) {
      case 'psd': void pickAnd('.psd'); break;
      case 'amchar': void pickAnd('.amchar'); break;
      case 'sample': ctx.showError(null); void ctx.loadSample(); break;
      case 'parts': if (ctx.hasParts()) { ctx.showError(null); void ctx.importFromParts(); } break;
      case 'load-template': void loadTemplateFile(); break;
      case 'template-psd': void exportTemplatePsd(); break;
      case 'fix-loose': store.setView({ step: 2 }); break;
      default: break;
    }
  });
  el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-j]');
    if (b) { ctx.setPrefs({ joints: b.dataset.j as BuildOptions['joints'] }); renderPrefs(); }
  });
  // 10 を開き直したとき・08 から戻ったときに、08 のパーツの有無を見直す。
  root.addEventListener('pointerenter', refreshParts);
  root.addEventListener('focusin', refreshParts);
  const onVis = (): void => { if (document.visibilityState === 'visible') refreshParts(); };
  document.addEventListener('visibilitychange', onVis);

  const off = store.subscribe((what) => {
    if (what === 'character') {
      const c = store.character;
      if (!c) notes = '';
      else if (!store.canUndo) notes = notesLine(ctx.lastNotes());
    }
    if (what === 'view') return;
    update();
  });
  update();

  return {
    dispose() {
      alive = false;
      keysPanel.dispose();
      off();
      for (const id of thumbTimers) clearTimeout(id);
      document.removeEventListener('visibilitychange', onVis);
      root.removeEventListener('pointerenter', refreshParts);
      root.removeEventListener('focusin', refreshParts);
      closeMenu();
      el.remove();
    },
  };
}
