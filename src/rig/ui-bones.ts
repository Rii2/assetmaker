// ② パーツと骨（契約 p9 §6・仕様 p9-ui-spec.md §5）。未割り当ての入れ先・パーツの一覧・関節の数値・素体として保存。関節のドラッグはステージ側。
import {
  addCustomSlot, assignLoose, moveSlot, removeAttachment, setJoint, setPoseMatch, shiftZ, unassign,
} from './character.ts';
import { boneDef, boneLabel, boneOrder, slotDef } from './family.ts';
import { templateFromCharacter } from './package.ts';
import { aiFillCharacter } from './ai-fill.ts';
import { AiJobError, featureReasonText, featureStatus, runAiJob } from '../ai/job-client.ts';
import { noteAi, toolName } from '../delivery/ai-log.ts';
import { aiBaseUrl, askAi } from '../restore/client.ts';
import { createModelsDialog, type ModelsDialog } from '../parts/models-dialog.ts';
import type { RGBAImage } from '../core/types.ts';
import type { RigCharacter } from './types.ts';
import { CHEV, I_X, closeMenu, esc, helpSpan, moreButton, mountHelps, showMenu, thumbEl } from './ui-a-kit.ts';
import {
  GROUP_CHAR, LIST_ROWS, LOOSE_ROWS, ROW_H, bonesStatus, canSplit, defaultTemplateName, partRows, percentToPose, poseToPercent,
  roundJoint, splitPairReason, targetGroups, uniqueSlotName,
} from './ui-bones-model.ts';
import { notesLine } from './ui-setup-model.ts';
import type { RigSection, RigSectionCtx } from './ui-types.ts';
import './rig-setup.css';

type Op = 'fit' | 'split' | 'fill';
const OPS: Record<Op, { label: string; busy: string; done: string }> = {
  fit: { label: '関節を合わせ直す', busy: '関節を合わせ直しています', done: '関節を合わせ直しました' },
  split: { label: 'ひじ・ひざで分ける', busy: 'ひじ・ひざで分けています', done: '分けました' },
  fill: { label: '隠れた所を埋める', busy: '隠れた所を埋めています', done: '埋めました' },
};

const SPLIT_PAIR = '左右に分ける';

export function mountBones(ctx: RigSectionCtx): RigSection {
  const { store, root } = ctx;
  root.replaceChildren();
  const el = document.createElement('div');
  el.className = 'ra-root ra-bones';
  el.innerHTML = `
    <p class="ra-note" data-r="empty" hidden>先に絵を入れます</p>
    <div class="ra-body" data-r="body">
      <div class="ra-tools">
        <button type="button" class="btn btn-secondary btn-sm" data-op="fit" data-tip="絵の形から関節を置き直します">${OPS.fit.label}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-op="split" data-tip="腕や脚が 1 枚の物を、関節で 2 枚に分けます">${OPS.split.label}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-op="fill" data-tip="重なりで抜けた所を、周りの色で埋めます">${OPS.fill.label}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-a="ai-fill" data-tip="重なりで抜けた所を、AI（LaMa）で絵柄に合わせて描き足します。AI サーバが要ります">AI で描き足す</button>
      </div>
      <p class="ra-note" data-r="msg" hidden></p>
      <div class="ra-block" data-r="loose-block" hidden>
        <div class="ra-subhead"><span>未割り当て</span><span class="ra-count" data-r="loose-count"></span></div>
        <div class="ra-list" data-r="loose" style="max-height:${LOOSE_ROWS * ROW_H + 2}px"></div>
      </div>
      <div class="ra-block">
        <div class="ra-subhead"><span>パーツ</span><span class="ra-count" data-r="parts-count"></span></div>
        <div class="ra-list" data-r="parts" role="listbox" aria-label="パーツの一覧" style="max-height:${LIST_ROWS * ROW_H + 2}px"></div>
      </div>
      <p class="ra-note">関節（回る中心）の位置を直します。絵は動きません。Shift で先も一緒に。ポーズは ③ のスタジオで</p>
      <div class="ra-joint" data-r="joint" hidden>
        <span class="ra-jname" data-r="jname"></span>
        <label class="ra-jfield">x<input type="number" step="1" inputmode="numeric" data-j="x" aria-label="関節の x" /></label>
        <label class="ra-jfield">y<input type="number" step="1" inputmode="numeric" data-j="y" aria-label="関節の y" /></label>
      </div>
      <div class="field ra-pose">
        <div class="label"><span class="label-text">姿勢を素体に寄せる${helpSpan('描いた姿勢が素体と違っても、動きの向きがそろいます。0% にすると描いた姿勢のまま動きます', '姿勢を素体に寄せる')}</span><output data-r="pose-out"></output></div>
        <input type="range" min="0" max="100" step="1" data-r="pose" aria-label="姿勢を素体に寄せる" />
      </div>
      <details class="ra-details" data-r="save-t">
        <summary><span>この関節を素体として保存</span>${CHEV}</summary>
        <div class="ra-details-body">
          <div class="ra-saverow">
            <input type="text" class="ra-input" maxlength="40" data-r="tname" aria-label="素体の名前" />
            <button type="button" class="btn btn-secondary btn-sm" data-a="save-t">保存</button>
          </div>
          <p class="ra-note" data-r="saved" hidden>素体に足しました</p>
        </div>
      </details>
    </div>`;
  root.append(el);
  mountHelps(el, 'rab');

  const q = <T extends HTMLElement>(sel: string): T => el.querySelector<T>(sel)!;
  const bodyEl = q('[data-r="body"]');
  const emptyEl = q('[data-r="empty"]');
  const msgEl = q('[data-r="msg"]');
  const looseBlock = q('[data-r="loose-block"]');
  const looseEl = q('[data-r="loose"]');
  const partsEl = q('[data-r="parts"]');
  const jointEl = q('[data-r="joint"]');
  const poseEl = q<HTMLInputElement>('[data-r="pose"]');
  const poseOut = q('[data-r="pose-out"]');
  const tnameEl = q<HTMLInputElement>('[data-r="tname"]');
  const savedEl = q('[data-r="saved"]');
  const opBtns = [...el.querySelectorAll<HTMLButtonElement>('button[data-op]')];
  const aiFillBtn = q<HTMLButtonElement>('[data-a="ai-fill"]');
  let modelsDlg: ModelsDialog | null = null;

  let busy = false;
  let msg = '';
  let customFor: string | null = null; // 「自由なパーツ…」の入力を開いている未割り当ての絵の id
  let customDraft = { name: '自由なパーツ', bone: 'head' };
  let loadedName = '';

  const commit = (next: RigCharacter, label: string): boolean => {
    const c = store.character;
    if (!c || next === c) return false;
    store.commit(next, label);
    return true;
  };

  // ---- ツール行 ----------------------------------------------------------------------------
  async function runOp(op: Op): Promise<void> {
    const c = store.character;
    if (!c || busy) return;
    ctx.showError(null);
    busy = true; renderTools();
    const spec = OPS[op];
    let call: ReturnType<typeof ctx.request<'character'>> | null = null;
    const cancel = (): void => call?.cancel();
    try {
      call = ctx.request<'character'>({ type: op, character: c, template: store.template },
        (done, total, label) => ctx.setBusy({ text: label || spec.busy, ratio: total > 0 ? done / total : undefined, cancel }));
      ctx.setBusy({ text: spec.busy, cancel });
      const r = await call.promise;
      if (store.character !== c) { ctx.toast('途中で変わったので、反映しませんでした', 'error'); return; }
      store.commit(r.character, spec.label);
      msg = notesLine(r.notes) || spec.done;
    } catch (err) { ctx.showError(err); }
    finally { ctx.setBusy(null); busy = false; renderTools(); renderMsg(); }
  }
  // ---- 左右 1 組で描いた 1 枚を、左と右のスロットに分ける（docs/assetmaker/pro-ui-spec.md §9）------
  async function runSplitPair(slotId: string): Promise<void> {
    const c = store.character, pair = c && slotDef(c, slotId)?.pair;
    if (!c || !pair || busy) return;
    ctx.showError(null);
    busy = true; renderTools();
    try {
      const call = ctx.request<'character'>({ type: 'split-pair', character: c, template: store.template, slotId });
      ctx.setBusy({ text: '左右に分けています', cancel: () => call.cancel() });
      const r = await call.promise, text = notesLine(r.notes);
      if (store.character !== c) { ctx.toast('途中で変わったので、反映しませんでした', 'error'); return; }
      if (r.character.slots[pair]?.variants.length) { store.commit(r.character, SPLIT_PAIR); msg = text; }
      else ctx.toast(text, 'error', 6000); // 分けられない絵: 返ってきた文が理由
    } catch (err) { ctx.showError(err); }
    finally { ctx.setBusy(null); busy = false; renderTools(); renderMsg(); }
  }
  // ---- AI で描き足す（docs/assetmaker/top3-contract.md §1）----------------------------------
  async function runAiFill(): Promise<void> {
    const c = store.character;
    if (!c || busy) return;
    ctx.showError(null);
    const base = aiBaseUrl();
    busy = true; renderTools();      // await の前に立てる（状態を調べている間の二重押しで、2 本走らせない）
    let st: Awaited<ReturnType<typeof featureStatus>>;
    try {
      askAi(); // 押して始めた操作。公開ページでは案内が出る
      st = await featureStatus(base, 'inpaint');
      if (!st.available) {
        if (st.reason === 'model_missing') {
          const ok = await ctx.confirm('AI の描き足しには LaMa のモデル（約 207MB・Hugging Face から）が要ります。モデルの一覧を開きますか？', '開く');
          if (ok) {
            modelsDlg ??= createModelsDialog({ baseUrl: aiBaseUrl, toast: ctx.toast, onInstalled: () => ctx.toast('入れました。もう一度「AI で描き足す」を押してください') });
            modelsDlg.open(aiFillBtn);
          }
        } else ctx.toast(featureReasonText('inpaint', st.reason), 'error');
        busy = false; renderTools();
        return;
      }
    } catch (err) {
      busy = false; renderTools();
      ctx.showError(err);
      return;
    }
    const ctl = new AbortController();
    const cancel = (): void => ctl.abort();
    let planCall: ReturnType<typeof ctx.request<'fill-plan'>> | null = null;
    try {
      ctx.setBusy({ text: '隠れた所を探しています', cancel: () => { planCall?.cancel(); cancel(); } });
      planCall = ctx.request<'fill-plan'>({ type: 'fill-plan', character: c, template: store.template });
      const plan = await planCall.promise;
      if (plan.items.length === 0) { msg = '埋める所がありませんでした'; return; }
      let usedModel = '';
      const call = async (image: Uint8Array, mask: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> => {
        const form = new FormData();
        form.append('image', new Blob([image as BlobPart], { type: 'image/png' }), 'image.png');
        form.append('mask', new Blob([mask as BlobPart], { type: 'image/png' }), 'mask.png');
        const r = await runAiJob('/api/inpaint', form, { baseUrl: base, signal });
        if (typeof r.info.model === 'string') usedModel = r.info.model;
        return new Uint8Array(await r.blob.arrayBuffer());
      };
      const r = await aiFillCharacter(plan.character, plan.items, ctx.png, call, {
        signal: ctl.signal,
        onProgress: (d, t) => ctx.setBusy({ text: `AI で描き足しています（${d} / ${t} 枚）`, ratio: t > 0 ? d / t : undefined, cancel }),
      });
      if (ctl.signal.aborted) { ctx.toast('中止しました'); return; }
      if (store.character !== c) { ctx.toast('途中で変わったので、反映しませんでした', 'error'); return; }
      store.commit(r.character, 'AI で描き足す');
      if (r.painted > 0) noteAi({ step: '隠れた所の描き足し', tool: toolName('lama'), model: usedModel, scope: 'rig' });
      msg = r.painted > 0 ? `${r.painted} 枚を AI で描き足しました` : '描き足せる所がありませんでした';
    } catch (err) {
      if (err instanceof AiJobError) {
        if (err.code === 'cancelled') ctx.toast('中止しました');
        else { msg = `AI で描き足せませんでした（${err.message}）`; ctx.toast(msg, 'error'); }
      } else ctx.showError(err);
    } finally { ctx.setBusy(null); busy = false; renderTools(); renderMsg(); }
  }
  aiFillBtn.addEventListener('click', () => { void runAiFill(); });

  function renderTools(): void {
    const c = store.character;
    aiFillBtn.disabled = !c || busy;
    for (const b of opBtns) {
      const op = b.dataset.op as Op;
      b.disabled = !c || busy || (op === 'split' && !!c && !canSplit(c));
    }
    const split = opBtns.find((b) => b.dataset.op === 'split')!;
    if (store.character && !canSplit(store.character)) split.dataset.tip = '分けられる腕や脚がありません';
    else split.dataset.tip = '腕や脚が 1 枚の物を、関節で 2 枚に分けます';
  }
  function renderMsg(): void {
    msgEl.textContent = msg;
    msgEl.hidden = !msg;
  }

  // ---- 未割り当て --------------------------------------------------------------------------
  let looseSig = '';
  function renderLoose(c: RigCharacter): void {
    looseBlock.hidden = c.loose.length === 0;
    q('[data-r="loose-count"]').textContent = c.loose.length ? `${c.loose.length}` : '';
    const groups = targetGroups(c, store.template);
    const sig = `${c.loose.map((a) => a.id + a.name).join(',')}|${groups.map((g) => g.slots.map((s) => s.id + s.label).join(',')).join(';')}|${customFor}|${store.template.id}`;
    if (sig === looseSig) return;
    looseSig = sig;
    looseEl.replaceChildren();
    if (customFor && !c.loose.some((a) => a.id === customFor)) customFor = null;
    for (const a of c.loose) {
      const wrap = document.createElement('div');
      wrap.className = 'ra-lwrap';
      wrap.dataset.id = a.id;
      const row = document.createElement('div');
      row.className = 'ra-row ra-lrow';
      const name = document.createElement('span');
      name.className = 'ra-name'; name.textContent = a.name; name.title = a.name;
      const sel = document.createElement('select');
      sel.className = 'ra-sel'; sel.setAttribute('aria-label', `${a.name}の入れ先`);
      const opts = [`<option value="">入れ先を選ぶ</option>`];
      for (const g of groups) opts.push(`<optgroup label="${esc(g.title)}">${g.slots.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('')}</optgroup>`);
      opts.push('<option value="__custom">自由なパーツ…</option>');
      sel.innerHTML = opts.join('');
      if (customFor === a.id) sel.value = '__custom';
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'ra-ibtn'; del.dataset.a = 'loose-del'; del.setAttribute('aria-label', `${a.name}を消す`);
      del.innerHTML = I_X;
      row.append(thumbEl(a.image, 28), name, sel, del);
      wrap.append(row);
      if (customFor === a.id) wrap.append(customForm(c));
      looseEl.append(wrap);
    }
  }
  function customForm(c: RigCharacter): HTMLElement {
    const f = document.createElement('div');
    f.className = 'ra-custom';
    f.innerHTML = `<input type="text" class="ra-input" maxlength="40" data-c="name" aria-label="自由なパーツの名前" value="${esc(customDraft.name)}" />
      <select class="ra-sel ra-sel-bone" data-c="bone" aria-label="付ける骨">${boneOrder().map((b) => `<option value="${esc(b.id)}"${b.id === customDraft.bone ? ' selected' : ''}>${esc(boneLabel(c, b.id))}</option>`).join('')}</select>
      <button type="button" class="btn btn-secondary btn-sm" data-a="custom-add">足す</button>`;
    return f;
  }
  looseEl.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    const wrap = t.closest<HTMLElement>('.ra-lwrap');
    const c = store.character;
    if (!wrap || !c) return;
    const id = wrap.dataset.id!;
    if (t instanceof HTMLSelectElement && t.classList.contains('ra-sel') && !t.dataset.c) {
      if (t.value === '__custom') { customFor = id; customDraft = { name: uniqueSlotName(c, store.template, customDraft.name), bone: customDraft.bone }; looseSig = ''; renderLoose(c); wrap.isConnected && looseEl.querySelector<HTMLInputElement>(`[data-id="${id}"] [data-c="name"]`)?.focus(); return; }
      if (!t.value) { if (customFor === id) { customFor = null; looseSig = ''; renderLoose(c); } return; }
      const next = assignLoose(c, id, t.value);
      if (!commit(next, '割り当てる')) { ctx.toast('そのスロットには入れられません', 'error'); t.value = ''; return; }
      store.setView({ selectedSlot: t.value });
    } else if (t instanceof HTMLSelectElement && t.dataset.c === 'bone') customDraft.bone = t.value;
    else if (t instanceof HTMLInputElement && t.dataset.c === 'name') customDraft.name = t.value;
  });
  looseEl.addEventListener('input', (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.dataset.c === 'name') customDraft.name = t.value;
  });
  looseEl.addEventListener('click', (e) => {
    const t = e.target as Element;
    const wrap = t.closest<HTMLElement>('.ra-lwrap');
    const c = store.character;
    if (!wrap || !c) return;
    const id = wrap.dataset.id!;
    if (t.closest('[data-a="loose-del"]')) { commit(removeAttachment(c, id), 'パーツを消す'); return; }
    if (t.closest('[data-a="custom-add"]')) addCustom(id);
  });
  looseEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target as HTMLElement).dataset.c === 'name') { e.preventDefault(); addCustom((e.target as HTMLElement).closest<HTMLElement>('.ra-lwrap')!.dataset.id!); }
  });
  function addCustom(attId: string): void {
    const c = store.character;
    if (!c) return;
    const name = uniqueSlotName(c, store.template, customDraft.name);
    const r = addCustomSlot(c, name, customDraft.bone);
    if (!r.slotId) { ctx.toast('パーツの数が上限です', 'error'); return; }
    const next = assignLoose(r.character, attId, r.slotId);
    customFor = null;
    if (commit(next, '自由なパーツを足す')) store.setView({ selectedSlot: r.slotId });
  }

  // ---- パーツの一覧 ------------------------------------------------------------------------
  let partsSig = '';
  let partsImgs: readonly RGBAImage[] = []; // 「隠れた所を埋める」は絵の id を変えずに中身を替えるので、画像そのものも見る
  function renderParts(c: RigCharacter, force = false): void {
    const rows = partRows(c, store.template);
    q('[data-r="parts-count"]').textContent = rows.length ? `${rows.length}` : '';
    const sel = store.view.selectedSlot;
    const sig = rows.map((r) => `${r.slotId}:${r.label}:${r.variants}:${r.attachment.id}`).join(',');
    const imgs = rows.map((r) => r.attachment.image);
    if (sig === partsSig && !force && imgs.length === partsImgs.length && imgs.every((im, i) => im === partsImgs[i])) { markSelected(sel, false); return; }
    partsSig = sig;
    partsImgs = imgs;
    partsEl.replaceChildren();
    if (rows.length === 0) {
      const p = document.createElement('p');
      p.className = 'ra-empty'; p.textContent = '絵のあるパーツがありません';
      partsEl.append(p);
      return;
    }
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'ra-row ra-prow';
      row.dataset.slot = r.slotId;
      row.setAttribute('role', 'option');
      row.tabIndex = 0;
      const g = document.createElement('span');
      g.className = 'ra-g'; g.textContent = r.group; g.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'ra-name'; name.textContent = r.label; name.title = r.label;
      row.append(g, thumbEl(r.attachment.image, 28), name);
      if (r.guessed) {
        row.classList.add('is-guessed');
        const by = document.createElement('span');
        by.className = 'ra-by'; by.textContent = '（形から）'; by.title = '名前の無いレイヤーを、形から近い骨に付けました';
        row.append(by);
      }
      if (r.variants >= 2) {
        const n = document.createElement('span');
        n.className = 'ra-badge'; n.textContent = String(r.variants); n.title = `バリエーション ${r.variants}`;
        row.append(n);
      }
      const more = moreButton(`${r.label}のメニュー`);
      more.dataset.a = 'row-menu';
      row.append(more);
      partsEl.append(row);
    }
    markSelected(sel, false);
  }
  function markSelected(slot: string | null, scroll: boolean): void {
    for (const r of partsEl.querySelectorAll<HTMLElement>('.ra-prow')) r.setAttribute('aria-selected', String(r.dataset.slot === slot));
    if (!scroll || !slot) return;
    const row = partsEl.querySelector<HTMLElement>(`.ra-prow[data-slot="${CSS.escape(slot)}"]`);
    if (!row) return;
    // 窓の外にいる時だけ、完全に入る位置まで動かす（位置は画面上の矩形の差で出す）
    const rr = row.getBoundingClientRect(), lr = partsEl.getBoundingClientRect();
    const top = rr.top - lr.top - partsEl.clientTop, bottom = rr.bottom - lr.top - partsEl.clientTop;
    if (top < 0) partsEl.scrollTop += top;
    else if (bottom > partsEl.clientHeight) partsEl.scrollTop += bottom - partsEl.clientHeight;
  }
  function openRowMenu(slotId: string, anchor: HTMLElement): void {
    const c = store.character;
    if (!c) return;
    const t = store.template;
    const content = c.slots[slotId];
    if (!content) return;
    const ids = content.variants.map((v) => v.id);
    const label = partRows(c, t).find((r) => r.slotId === slotId)?.label ?? slotId;
    const whole = busy ? '処理中です' : splitPairReason(c, t, slotId);
    const items = [
      { label: '手前へ', disabled: shiftZ(c, t, slotId, 'front') === c, run: () => commit(shiftZ(c, t, slotId, 'front'), '手前へ') },
      { label: '奥へ', disabled: shiftZ(c, t, slotId, 'back') === c, run: () => commit(shiftZ(c, t, slotId, 'back'), '奥へ') },
      { label: '別のスロットへ…', run: () => openMoveMenu(slotId, anchor) },
      { label: SPLIT_PAIR, disabled: whole !== null, run: () => { void runSplitPair(slotId); } },
      { label: '未割り当てへ戻す', run: () => commit(ids.reduce((x, id) => unassign(x, slotId, id), c), '未割り当てへ戻す') },
      { label: '消す', danger: true, run: () => {
        if (commit(ids.reduce((x, id) => removeAttachment(x, id), c), 'パーツを消す') && store.view.selectedSlot === slotId) store.setView({ selectedSlot: null });
      } },
    ];
    showMenu(anchor, items, `${label}のメニュー`);
    if (whole) for (const b of document.querySelectorAll<HTMLElement>('.ra-menu .ra-mi')) if (b.textContent === SPLIT_PAIR) b.title = whole;
  }
  function openMoveMenu(from: string, anchor: HTMLElement): void {
    const c = store.character;
    if (!c) return;
    const items: Parameters<typeof showMenu>[1] = [];
    targetGroups(c, store.template).forEach((g, gi) => {
      if (gi > 0) items.push({ label: '', sep: true, run: () => {} });
      for (const s of g.slots) {
        items.push({ label: `${GROUP_CHAR[g.group]}　${s.label}`, disabled: s.id === from, run: () => {
          const cur = store.character;
          if (!cur) return;
          if (commit(moveSlot(cur, from, s.id), 'スロットを移す')) store.setView({ selectedSlot: s.id });
          else ctx.toast('そのスロットには移せません', 'error');
        } });
      }
    });
    // メニューは開いたまま作り直すとフォーカスが飛ぶので、次の描画で開く。
    requestAnimationFrame(() => { if (anchor.isConnected) showMenu(anchor, items, '移し先'); });
  }
  partsEl.addEventListener('click', (e) => {
    const t = e.target as Element;
    const row = t.closest<HTMLElement>('.ra-prow');
    if (!row) return;
    const slot = row.dataset.slot!;
    if (t.closest('[data-a="row-menu"]')) { store.setView({ selectedSlot: slot }); openRowMenu(slot, t.closest<HTMLElement>('button')!); return; }
    store.setView({ selectedSlot: slot });
  });
  partsEl.addEventListener('keydown', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.ra-prow');
    if (!row || e.target !== row) return;
    const rows = [...partsEl.querySelectorAll<HTMLElement>('.ra-prow')];
    const at = rows.indexOf(row);
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); store.setView({ selectedSlot: row.dataset.slot! }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
      if (n) { n.focus(); store.setView({ selectedSlot: n.dataset.slot! }); }
    } else if (e.key === 'F10' && e.shiftKey) { e.preventDefault(); openRowMenu(row.dataset.slot!, row.querySelector<HTMLElement>('[data-a="row-menu"]')!); }
  });

  // ---- 関節の数値 --------------------------------------------------------------------------
  const jx = q<HTMLInputElement>('[data-j="x"]');
  const jy = q<HTMLInputElement>('[data-j="y"]');
  function renderJoint(c: RigCharacter): void {
    const b = store.view.selectedBone;
    const def = b ? boneDef(b) : null;
    const p = b ? c.joints[b] : undefined;
    jointEl.hidden = !def || !p;
    if (!def || !p) return;
    q('[data-r="jname"]').textContent = boneLabel(c, def.id);
    if (document.activeElement !== jx) jx.value = String(Math.round(p.x));
    if (document.activeElement !== jy) jy.value = String(Math.round(p.y));
    jx.max = String(c.width); jy.max = String(c.height); jx.min = '0'; jy.min = '0';
  }
  const onJoint = (): void => {
    const c = store.character;
    const b = store.view.selectedBone;
    if (!c || !b) return;
    const x = roundJoint(jx.value, c.width), y = roundJoint(jy.value, c.height);
    if (x === null || y === null) { renderJoint(c); return; }
    commit(setJoint(c, b, { x, y }), '関節を動かす');
    renderJoint(store.character ?? c);
  };
  jx.addEventListener('change', onJoint);
  jy.addEventListener('change', onJoint);

  // ---- 姿勢を寄せる ------------------------------------------------------------------------
  function renderPose(c: RigCharacter): void {
    const pct = poseToPercent(c.poseMatch);
    poseEl.value = String(pct);
    poseEl.style.setProperty('--fill', `${pct}%`);
    poseOut.textContent = `${pct}%`;
  }
  // ドラッグ中は preview（積まない）。離したら、触る前の物を土台に 1 手として積む。
  let poseBase: RigCharacter | null = null;
  poseEl.addEventListener('input', () => {
    poseBase ??= store.character;
    const pct = Number(poseEl.value);
    poseEl.style.setProperty('--fill', `${pct}%`);
    poseOut.textContent = `${pct}%`;
    if (poseBase) store.preview(setPoseMatch(poseBase, percentToPose(pct)));
  });
  poseEl.addEventListener('change', () => {
    const base = poseBase ?? store.character;
    poseBase = null;
    if (!base) return;
    const next = setPoseMatch(base, percentToPose(Number(poseEl.value)));
    if (next === base) store.preview(base); else store.commit(next, '姿勢を素体に寄せる');
    const now = store.character;
    if (now) renderPose(now);
  });

  // ---- 素体として保存 ----------------------------------------------------------------------
  el.addEventListener('click', (e) => {
    const t = e.target as Element;
    const op = t.closest<HTMLButtonElement>('button[data-op]');
    if (op && !op.disabled) { void runOp(op.dataset.op as Op); return; }
    if (t.closest('[data-a="save-t"]')) {
      const c = store.character;
      if (!c) return;
      const tpl = templateFromCharacter(c, tnameEl.value || defaultTemplateName(c), store.template);
      store.addTemplate(tpl);
      savedEl.hidden = false;
    }
  });
  tnameEl.addEventListener('input', () => { savedEl.hidden = true; });
  tnameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); q<HTMLButtonElement>('[data-a="save-t"]').click(); } });

  // ---- 全体 --------------------------------------------------------------------------------
  let lastChar: RigCharacter | null | undefined;
  function render(what: 'character' | 'view' | 'template' | 'init'): void {
    const c = store.character;
    emptyEl.hidden = !!c;
    bodyEl.hidden = !c;
    if (!c) { ctx.setStatus(''); lastChar = c; return; }
    if (what === 'view') {
      markSelected(store.view.selectedSlot, true);
      renderJoint(c);
      return;
    }
    if (c.name !== loadedName) { loadedName = c.name; tnameEl.value = defaultTemplateName(c); savedEl.hidden = true; }
    if (lastChar === null || lastChar === undefined) msg = '';
    renderTools(); renderMsg();
    renderLoose(c);
    renderParts(c, what === 'template');
    renderJoint(c);
    renderPose(c);
    markSelected(store.view.selectedSlot, what === 'init' ? false : false);
    ctx.setStatus(bonesStatus(c));
    lastChar = c;
  }
  const off = store.subscribe((what) => {
    if (what === 'character' && !store.canUndo && store.character !== lastChar) { msg = ''; customFor = null; looseSig = ''; partsSig = ''; }
    if (what === 'motions') return; // 自分の動きは ② に関係しない
    render(what);
  });
  render('init');

  return {
    dispose() {
      off();
      closeMenu();
      modelsDlg?.dispose();
      el.remove();
    },
  };
}
