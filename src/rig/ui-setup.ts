// ① 素体（契約 p9 §6・仕様 p9-ui-spec.md §4・pro-ui-spec.md §9）。素体を選ぶ → 絵を入れる → 取り込みの設定。取り込み・確かめ・段の移動は枠と intake.ts がやる。
import { emptyCharacter } from './character.ts';
import type { Intake } from './intake.ts';
import { noteRows, templateNotice } from './intake-model.ts';
import { parseTemplate, serializeTemplate } from './package.ts';
import { RIG_EXPORT_DEFAULT } from './types.ts';
import type { BuildOptions, RigTemplate } from './types.ts';
import { CHEV, closeMenu, esc, helpSpan, mountHelps, moreButton, showMenu } from './ui-a-kit.ts';
import { templateThumb, unbroken } from './ui-intake.ts';
import { h, segEl } from './ui-motion-dom.ts';
import {
  AUTO_HINT, CARD_COLS, LOCK_TEXT, builtinTemplates, cardName, setupStatus, templateJsonName, templateKind, templatePsdName, userTemplates,
} from './ui-setup-model.ts';
import type { RigSection, RigSectionCtx } from './ui-types.ts';
import { mountKeys } from './ui-keys.ts';
import { mountMine } from './ui-mine.ts';
import './rig-setup.css';

const JOINT_CHOICES: readonly { v: BuildOptions['joints']; label: string }[] = [
  { v: 'auto', label: '自動' }, { v: 'template', label: '素体どおり' }, { v: 'fit', label: '絵に合わせる' },
];
const RETAKE = 'ほかの素体で取り込み直す…';
// 切り替えの label は for で結ぶ。中に「?」のボタンが先に在ると、for が無い label は「?」に結び付いて、押しても替わらない。

export function mountSetup(ctx: RigSectionCtx, intake: Intake): RigSection {
  const { store, root } = ctx;
  root.replaceChildren();
  const el = document.createElement('div');
  el.className = 'ra-root';
  el.innerHTML = `
    <div class="field">
      <div class="label"><span class="label-text">素体${helpSpan('同じ素体に合わせた絵は、同じアニメーションで動きます', '素体')}</span></div>
      <div data-r="how"></div>
      <div class="presets ra-cards" role="radiogroup" aria-label="素体" data-r="cards"></div>
      <div class="ra-users" data-r="users" hidden></div>
      <div class="ra-userbar"><button type="button" class="btn btn-ghost btn-sm" data-a="load-template">素体を読み込む…</button></div>
      <p class="ra-note" data-r="lock" hidden>${esc(LOCK_TEXT)}</p>
      <div class="ra-way" data-r="lock-way" hidden><p class="ra-note">閉じずに替えるなら</p><button type="button" class="btn btn-secondary btn-sm" data-a="retake">${RETAKE}</button></div>
    </div>
    <div class="ra-imports">
      <button type="button" class="btn btn-primary" data-a="psd" data-tip="レイヤーの名前でパーツを割り当てます">PSD を開く…</button>
      <button type="button" class="btn btn-secondary" data-a="parts">分けたパーツから</button>
      <button type="button" class="btn btn-secondary" data-a="sample">サンプルで試す</button>
      <button type="button" class="btn btn-secondary" data-a="amchar">保存した物を開く…</button>
    </div>
    <details class="ra-details" data-r="prefs">
      <summary><span>取り込みの設定</span>${CHEV}</summary>
      <div class="ra-details-body">
        <label class="switch" for="ras-split"><span class="switch-text"><span class="label-text">ひじ・ひざで分ける${helpSpan('腕や脚が 1 枚のとき、曲がるように 2 枚に分けます', 'ひじ・ひざで分ける')}</span></span><input type="checkbox" role="switch" id="ras-split" data-p="splitLimbs" /><span class="track" aria-hidden="true"></span></label>
        <label class="switch" for="ras-fill"><span class="switch-text"><span class="label-text">隠れた所を埋める${helpSpan('「パーツ」で分けた物は、重なっていた所が抜けています。動かしたときに穴が見えないよう、周りの色で埋めます。PSD には使いません', '隠れた所を埋める')}</span></span><input type="checkbox" role="switch" id="ras-fill" data-p="fillHidden" /><span class="track" aria-hidden="true"></span></label>
        <div class="field ra-joints">
          <div class="label"><span class="label-text">関節${helpSpan('自動: 素体の PSD に描いた絵なら素体どおり、それ以外は絵の形から合わせます', '関節')}</span></div>
          <div class="seg" role="radiogroup" aria-label="関節の決め方">${JOINT_CHOICES.map((j) => `<button type="button" role="radio" data-j="${j.v}" aria-checked="false">${j.label}</button>`).join('')}</div>
        </div>
        <label class="switch" for="ras-guess"><span class="switch-text"><span class="label-text">名前の無いレイヤーを、形から当てる${helpSpan('「レイヤー 12」「選択部分から」のような名前の絵を、形と場所から手足や髪に割り当てます。どこにも合わない絵は、近い骨に付けた自分のパーツにします。切ると、未割り当てに入ります', '名前の無いレイヤーを、形から当てる')}</span></span><input type="checkbox" role="switch" id="ras-guess" data-g="guess" /><span class="track" aria-hidden="true"></span></label>
        <div class="field ra-joints" data-r="order">
          <div class="label"><span class="label-text">重なりの順${helpSpan('自動: 素体の順で重ねると、描いた絵と見た目が変わる時だけ、PSD の順にします。素体の順: いつも同じ順で重ねます。PSD のまま: 描いた順で重ねます', '重なりの順')}</span></div>
        </div>
      </div>
    </details>
    <div class="ra-sep"></div>
    <div class="field ra-joints" data-r="psd-size">
      <div class="label"><span class="label-text">素体の PSD の大きさ${helpSpan('描くキャンバスの、長い辺の画素数です。大きいほど細かく描けます。どの大きさで描いても、同じように動きます', '素体の PSD の大きさ')}</span></div>
    </div>
    <div class="ra-psdrow">
      <button type="button" class="btn btn-secondary btn-sm" data-a="template-psd">素体の PSD を書き出す</button>
      ${helpSpan('名前の付いた空のレイヤーと、ガイドの人形が入った PSD です。ここに描いて開くと、そのまま動きます', '素体の PSD')}
    </div>
    <div class="ra-after" data-r="after" hidden>
      <div class="ra-way" data-r="about" hidden><p class="ra-note"></p><button type="button" class="btn btn-secondary btn-sm" data-a="retake">${RETAKE}</button></div>
      <div class="ra-notes" data-r="notes"></div>
      <button type="button" class="btn btn-secondary btn-sm" data-a="fix-loose" hidden>割り当てを直す</button>
    </div>`;
  root.append(el);
  mountHelps(el, 'ras');
  // 手描きのコマ（中割り）: キャラクターが無くても使える（docs/assetmaker/top3-contract.md §3）
  const keysPanel = mountKeys(ctx);
  el.append(keysPanel.el);
  // この PC のフォルダに置いた .amchar（vite dev / preview で開いている時だけ）
  const mine = mountMine(ctx);
  el.querySelector('.ra-imports')!.before(mine.el);

  const q = <T extends HTMLElement>(sel: string): T => el.querySelector<T>(sel)!;
  const cardsEl = q('[data-r="cards"]');
  const usersEl = q('[data-r="users"]');
  const lockEl = q('[data-r="lock"]');
  const wayEl = q('[data-r="lock-way"]');
  const aboutEl = q('[data-r="about"]');
  const afterEl = q('[data-r="after"]');
  const notesEl = q('[data-r="notes"]');
  const fixBtn = q<HTMLButtonElement>('[data-a="fix-loose"]');
  const partsBtn = q<HTMLButtonElement>('[data-a="parts"]');
  const psdBtn = q<HTMLButtonElement>('[data-a="template-psd"]');
  let alive = true;
  let busy = false;

  // ---- 素体の選び方 ------------------------------------------------------------------------
  const howSeg = segEl('素体の選び方', [{ v: 'auto', t: '絵に合わせて選ぶ' }, { v: 'own', t: '自分で選ぶ' }], (v) => { intake.setAuto(v === 'auto'); update(); });
  q('[data-r="how"]').replaceWith(howSeg.el);
  /** 自分で素体を選んだ（札・自分の素体・読み込んだ素体）。次に開く絵で、勝手に替わらないようにする。 */
  function choose(id: string): void {
    if (store.character) return;
    intake.setAuto(false);
    store.setTemplate(id);
    update();
  }

  // ---- 素体の札 ----------------------------------------------------------------------------
  const thumbTimers: number[] = [];
  const fillCardThumb = (t: RigTemplate, slot: HTMLElement): void => {
    thumbTimers.push(window.setTimeout(() => {
      if (!alive) return;
      try { slot.replaceChildren(templateThumb(t)); } catch { /* 絵が作れなくても札は使える */ }
    }, 0));
  };
  let cardIds = '';
  const hintEl = h('p', 'ra-note ra-card-note', AUTO_HINT);
  /** 絵に合わせて選ぶ間の 1 行を、選んでいる札のある段のすぐ下に置く（自分の素体を選んでいる時は、その一覧の下）。 */
  function placeHint(): void {
    if (store.character || !intake.auto) { hintEl.remove(); return; }
    const on = cardsEl.querySelector<HTMLElement>('button[aria-checked="true"]');
    if (!on) { usersEl.after(hintEl); return; }
    hintEl.remove();
    const cells = [...cardsEl.children], row: Element[] = [];
    let head = cells.indexOf(on);
    while (cells[head - 1]?.matches('button')) head--;
    for (let i = head + Math.floor((cells.indexOf(on) - head) / CARD_COLS) * CARD_COLS; row.length < CARD_COLS && cells[i]?.matches('button'); i++) row.push(cells[i]);
    row[row.length - 1].after(hintEl);
  }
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
      b.title = locked ? LOCK_TEXT : '';
    }
    howSeg.set(intake.auto ? 'auto' : 'own');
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
      if (locked) { row.setAttribute('aria-disabled', 'true'); row.title = LOCK_TEXT; } else row.tabIndex = 0;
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
    choose(t.id);
  });
  usersEl.addEventListener('keydown', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.ra-urow');
    if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(row.dataset.t!); }
  });
  cardsEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-t]');
    if (b && !b.disabled) choose(b.dataset.t!);
  });

  // ---- 設定 --------------------------------------------------------------------------------
  const orderSeg = segEl('重なりの順', [{ v: 'auto', t: '自動' }, { v: 'template', t: '素体の順' }, { v: 'psd', t: 'PSD のまま' }], (v) => { ctx.setPrefs({ order: v as BuildOptions['order'] }); renderPrefs(); });
  q('[data-r="order"]').append(orderSeg.el);
  const guessEl = q<HTMLInputElement>('input[data-g="guess"]');
  function renderPrefs(): void {
    const p = ctx.prefs();
    guessEl.checked = p.guess === true;
    orderSeg.set(p.order ?? 'template');
    q('[data-a="psd"]').dataset.tip = p.guess ? 'レイヤーの名前と形から、パーツを割り当てます' : 'レイヤーの名前でパーツを割り当てます';
    for (const i of el.querySelectorAll<HTMLInputElement>('input[data-p]')) i.checked = !!p[i.dataset.p as 'splitLimbs' | 'fillHidden'];
    for (const b of el.querySelectorAll<HTMLButtonElement>('button[data-j]')) b.setAttribute('aria-checked', String(b.dataset.j === p.joints));
  }
  el.addEventListener('change', (e) => {
    const i = e.target as HTMLInputElement;
    if (i.dataset.p === 'splitLimbs' || i.dataset.p === 'fillHidden') { ctx.setPrefs({ [i.dataset.p]: i.checked }); renderPrefs(); }
    else if (i === guessEl) { ctx.setPrefs({ guess: i.checked }); renderPrefs(); }
  });

  // ---- 取り込みの後の知らせ ----------------------------------------------------------------
  let notesKey = '';
  function renderAfter(): void {
    const c = store.character, { src, notes } = intake.record;
    const loose = c ? c.loose.length : 0;
    const about = c && templateNotice(intake.record, c.templateId, store.templates);
    const { rows, title } = noteRows(c ? notes : []);
    wayEl.hidden = !c || !src;
    afterEl.hidden = !about && rows.length === 0 && loose === 0;
    aboutEl.hidden = !about;
    aboutEl.querySelector('p')!.textContent = unbroken(about || '');
    aboutEl.querySelector('button')!.hidden = !src;
    notesEl.hidden = rows.length === 0;
    fixBtn.hidden = loose === 0;
    const key = rows.join('\n');
    if (key === notesKey) return; // 開いた記録を、ほかの操作で閉じない
    notesKey = key;
    const line = (s: string): string => s.replace(/\d /g, unbroken); // 数と単位の間（「2 か所」）では折り返さない
    if (title === null) { notesEl.replaceChildren(...rows.map((s) => h('p', 'ra-note', line(s)))); return; }
    const more = h('details', 'ra-details'), sum = h('summary'), list = h('ul', 'ra-notelist');
    sum.append(h('span', undefined, title));
    sum.insertAdjacentHTML('beforeend', CHEV);
    list.tabIndex = 0; // 長い記録をキーでも送れるように
    list.setAttribute('aria-label', '取り込みの記録');
    list.append(...rows.map((s) => h('li', undefined, line(s))));
    more.append(sum, list);
    notesEl.replaceChildren(more);
  }

  function refreshParts(): void {
    const has = ctx.hasParts();
    partsBtn.disabled = !has;
    if (has) delete partsBtn.dataset.tip; else partsBtn.dataset.tip = '「パーツ」で分けると使えます';
  }

  function update(): void {
    renderCards();
    renderUsers();
    placeHint();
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
  /** 書き出す素体の PSD の長辺（0 = 素体の大きさのまま）。 */
  let psdSide = 2048;
  const sizeSeg = segEl('素体の PSD の大きさ', [{ v: '0', t: '素体のまま' }, { v: '2048', t: '2,048' }, { v: '4096', t: '4,096' }], (v) => { psdSide = Number(v); sizeSeg.set(v); });
  sizeSeg.set(String(psdSide));
  q('[data-r="psd-size"]').append(sizeSeg.el);
  async function exportTemplatePsd(): Promise<void> {
    const t = store.template;
    ctx.showError(null);
    busy = true; update();
    try {
      const call = ctx.request<'files'>({
        type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'template-psd', ...(psdSide > 0 ? { psdSide } : {}) },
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
      choose(t.id);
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
      case 'retake': void intake.retake(); break;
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

  const off = store.subscribe((what) => { if (what !== 'view') update(); });
  update();

  return {
    dispose() {
      alive = false;
      keysPanel.dispose();
      mine.dispose();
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
