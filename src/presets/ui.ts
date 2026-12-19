// 設定欄の見出しの「プリセット」ボタンと吹き出し（契約 §3.3）。02 復元・03 切り抜き・04 ベクターで共通。
// 吹き出しは dialog ではなく、画面に固定した普通の要素（dialog の close は遅れて届くため）。
import { cleanPresetName, PRESET_NAME_MAX, type PresetEntry, type SettingsLibrary } from './library.ts';
import { PRESET_PLACE_LABEL, type PresetPlaceId } from './places.ts';
import './presets.css';

export interface PresetPlace<T> {
  id: PresetPlaceId;
  lib: SettingsLibrary<T>;
  /** 今の設定（保存用）。 */
  capture(): T;
  /** 設定を当てる。当てられない（実行中など）ときは false。 */
  apply(v: T): boolean;
  /** 直前の apply で言い足すこと（例: 固定パレットが無くて外した）。取ると空に戻る。無ければ null。 */
  takeNote?(): string | null;
  /** 「元に戻す」用に、当てる直前の状態を丸ごと取る／戻す（保存用の値より広くてよい）。 */
  snapshot(): unknown;
  restoreSnapshot(s: unknown): boolean;
  summarize(v: T): string;
}
export interface ToastAction { label: string; run(): void }
export interface PresetHost {
  button: HTMLButtonElement;
  /** 設定欄を見ている場所（02・03・04 以外は null）。 */
  current(): PresetPlaceId | null;
  places: { [K in PresetPlaceId]: PresetPlace<any> };
  toast(msg: string, kind?: 'info' | 'error', ms?: number, action?: ToastAction): void;
  save(blob: Blob, filename: string): void;
}
export interface PresetUI {
  /** 見ている場所が変わった・画像が変わった。吹き出しを閉じる／描き直す。 */
  sync(): void;
  close(focusBack?: boolean): void;
}

const UNDO_MS = 6000;
const MAX_IMPORT_BYTES = 2_000_000;

export function createPresetUI(host: PresetHost): PresetUI {
  const btn = host.button;
  let pop: HTMLElement | null = null;
  let place: PresetPlaceId | null = null;
  let cleanup: (() => void) | null = null;
  let listEl: HTMLElement | null = null;
  let formEl: HTMLFormElement | null = null;
  let saveBtn: HTMLButtonElement | null = null;
  let nameIn: HTMLInputElement | null = null;
  let fileIn: HTMLInputElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let exportBtn: HTMLButtonElement | null = null;
  let msgEl: HTMLElement | null = null;

  const cur = () => (place ? host.places[place] : null);

  function open(): void {
    const id = host.current();
    if (!id) return;
    close(false);
    place = id;
    const el = document.createElement('div');
    el.className = 'pr-pop';
    el.id = 'preset-pop';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', `${PRESET_PLACE_LABEL[id]}のプリセット`);
    el.innerHTML = `
      <div class="pr-top">
        <button type="button" class="btn btn-secondary btn-sm pr-save-btn" data-pr="save">今の設定を保存…</button>
        <form class="pr-form" hidden autocomplete="off">
          <input type="text" class="pr-name" placeholder="名前（${PRESET_NAME_MAX} 字まで）" aria-label="プリセットの名前" />
          <button type="submit" class="btn btn-primary btn-sm">保存</button>
        </form>
      </div>
      <ul class="pr-list" role="list" aria-label="保存したプリセット"></ul>
      <p class="pr-empty" hidden>まだありません</p>
      <div class="pr-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-pr="import">読み込む…</button>
        <button type="button" class="btn btn-ghost btn-sm" data-pr="export">書き出す</button>
        <input type="file" accept=".json,application/json" hidden data-pr="file" />
      </div>
      <p class="pr-msg is-empty" role="status"></p>`;
    document.body.append(el);
    pop = el;
    listEl = el.querySelector('.pr-list');
    formEl = el.querySelector('.pr-form');
    saveBtn = el.querySelector('[data-pr="save"]');
    nameIn = el.querySelector('.pr-name');
    // maxlength は UTF-16 の単位で数えるので絵文字が 8 個で止まる。ライブラリ（cleanPresetName）と同じコードポイントで PRESET_NAME_MAX 字に切る
    // 日本語の変換中（未確定）に value を書き換えると変換が壊れるので、変換中は触らず compositionend で切る
    const trimName = () => {
      const cps = [...nameIn!.value];
      if (cps.length > PRESET_NAME_MAX) nameIn!.value = cps.slice(0, PRESET_NAME_MAX).join('');
    };
    nameIn!.addEventListener('input', (e) => { if ((e as InputEvent).isComposing) return; trimName(); });
    nameIn!.addEventListener('compositionend', trimName);
    fileIn = el.querySelector('[data-pr="file"]');
    emptyEl = el.querySelector('.pr-empty');
    exportBtn = el.querySelector('[data-pr="export"]');
    msgEl = el.querySelector('.pr-msg');
    btn.setAttribute('aria-expanded', 'true');
    renderList();
    position();

    el.addEventListener('click', onClick);
    formEl!.addEventListener('submit', (e) => { e.preventDefault(); doSave(); });
    fileIn!.addEventListener('change', () => { void doImport(); });
    el.addEventListener('keydown', onPopKey);
    el.addEventListener('focusin', (e) => { const t = e.target as HTMLElement; if (t.classList.contains('pr-apply')) setRoving(t); });
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (el.contains(t) || btn.contains(t)) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation(); // 取り込み段で受ける（復元の Esc 中止など、ほかの Esc の持ち主へ渡さない）
      if (formEl && !formEl.hidden) { hideForm(); saveBtn!.focus(); return; } // 名前の入力中は、取りやめるだけ
      close(true);
    };
    const onResize = () => position();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    cleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
    saveBtn!.focus();
  }

  function close(focusBack = false): void {
    if (!pop) return;
    cleanup?.();
    cleanup = null;
    pop.remove();
    pop = listEl = formEl = saveBtn = nameIn = fileIn = emptyEl = exportBtn = msgEl = null;
    place = null;
    btn.setAttribute('aria-expanded', 'false');
    if (focusBack) btn.focus();
  }

  function position(): void {
    if (!pop) return;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const width = Math.min(264, vw - 16);
    const b = btn.getBoundingClientRect();
    const host2 = (btn.closest('.inspector') as HTMLElement | null)?.getBoundingClientRect();
    const lo = Math.max(8, host2 ? host2.left + 4 : 8);
    const hi = Math.min(vw - 8, host2 ? host2.right - 4 : vw - 8);
    const left = Math.max(lo, Math.min(hi - width, b.right - width));
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    // 下に収まらなければ、広いほう（上）へ開く。それでも足りなければ高さを詰めて、一覧の中でスクロールさせる
    pop.style.maxHeight = 'none';
    const natural = pop.offsetHeight;
    const below = vh - b.bottom - 12;
    const above = b.top - 12;
    if (natural <= below || below >= above) {
      pop.style.top = `${b.bottom + 4}px`;
      pop.style.maxHeight = `${Math.max(120, below)}px`;
    } else {
      const h = Math.min(natural, Math.max(120, above));
      pop.style.top = `${Math.max(8, b.top - 4 - h)}px`;
      pop.style.maxHeight = `${Math.max(120, above)}px`;
    }
  }

  function showMsg(text: string, warn = true): void {
    if (!msgEl) return;
    msgEl.textContent = text;
    msgEl.classList.toggle('is-warn', warn);
    msgEl.classList.toggle('is-empty', !text); // hidden 属性は display:none !important で場所ごと消えるので使わない
    position();
  }

  function renderList(keepFocusId?: string): void {
    const p = cur();
    if (!p || !listEl) return;
    const items = p.lib.list();
    listEl.replaceChildren(...items.map((e) => row(p, e)));
    setRoving(keepFocusId ? listEl.querySelector<HTMLElement>(`[data-id="${CSS.escape(keepFocusId)}"] .pr-apply`) : null);
    emptyEl!.hidden = items.length > 0;
    listEl.hidden = items.length === 0;
    exportBtn!.disabled = items.length === 0;
    position();
    if (keepFocusId) listEl.querySelector<HTMLElement>(`[data-id="${CSS.escape(keepFocusId)}"] .pr-apply`)?.focus();
  }

  /** 一覧の Tab の止まる所は 1 つ（今の行の「当てる」だけ tabindex=0）。「消す」はマウスと Delete キーで。 */
  function setRoving(target: HTMLElement | null): void {
    const all = [...(listEl?.querySelectorAll<HTMLElement>('.pr-apply') ?? [])];
    const on = target && all.includes(target) ? target : all[0];
    for (const a of all) a.tabIndex = a === on ? 0 : -1;
  }

  function row(p: PresetPlace<any>, e: PresetEntry<any>): HTMLElement {
    const li = document.createElement('li');
    li.className = 'pr-row';
    li.dataset.id = e.id;
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'pr-apply';
    a.dataset.act = 'apply';
    a.innerHTML = '<span class="pr-row-name"></span><span class="pr-row-sum"></span>';
    a.querySelector('.pr-row-name')!.textContent = e.name;
    a.querySelector('.pr-row-sum')!.textContent = p.summarize(e.value);
    a.setAttribute('aria-label', `『${e.name}』を当てる（${p.summarize(e.value)}）`);
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'pr-del';
    d.dataset.act = 'del';
    d.tabIndex = -1;
    d.setAttribute('aria-label', `『${e.name}』を消す`);
    d.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
    li.append(a, d);
    return li;
  }

  function showForm(): void {
    saveBtn!.hidden = true;
    formEl!.hidden = false;
    showMsg('');
    nameIn!.value = '';
    position();
    nameIn!.focus();
  }
  function hideForm(): void {
    if (!formEl) return;
    formEl.hidden = true;
    saveBtn!.hidden = false;
    nameIn!.value = '';
    position();
  }

  function doSave(): void {
    const p = cur();
    if (!p || !nameIn) return;
    const name = cleanPresetName(nameIn.value);
    if (!name) { showMsg('名前を入れてください'); nameIn.focus(); return; }
    try {
      const { entry, replaced } = p.lib.save(name, p.capture());
      hideForm();
      renderList();
      showMsg(replaced ? `『${entry.name}』を上書きしました` : `『${entry.name}』を保存しました`, false);
      saveBtn!.focus();
    } catch (err) {
      showMsg(err instanceof Error ? err.message : '保存できませんでした');
    }
  }

  function doApply(id: string): void {
    const p = cur();
    if (!p) return;
    const e = p.lib.list().find((x) => x.id === id);
    if (!e) { renderList(); return; }
    const prev = p.snapshot();
    if (!p.apply(e.value)) { showMsg('いまは当てられません（実行中です）'); return; }
    close(true);
    const note = p.takeNote?.() ?? null;
    host.toast(`『${e.name}』を当てました${note ? `（${note}）` : ''}`, 'info', UNDO_MS, {
      label: '元に戻す',
      run: () => { if (!p.restoreSnapshot(prev)) host.toast('いまは戻せません（実行中です）', 'error'); },
    });
  }

  function doDelete(id: string): void {
    const p = cur();
    if (!p) return;
    const rows = [...(listEl?.querySelectorAll<HTMLElement>('.pr-row') ?? [])];
    const i = rows.findIndex((r) => r.dataset.id === id);
    let gone;
    try { gone = p.lib.remove(id); } catch (err) { showMsg(err instanceof Error ? err.message : '消せませんでした'); return; }
    if (!gone) { renderList(); return; }
    const next = rows[i + 1] ?? rows[i - 1];
    renderList(next?.dataset.id);
    if (!next) saveBtn?.focus();
    host.toast(`『${gone.name}』を消しました`, 'info', UNDO_MS, {
      label: '元に戻す',
      run: () => {
        let ok = false;
        try { ok = p.lib.restore(gone); } catch { ok = false; }
        if (!ok) host.toast('元に戻せませんでした', 'error');
        else if (pop && place === p.id) renderList();
      },
    });
  }

  function doExport(): void {
    const p = cur();
    if (!p) return;
    host.save(new Blob([p.lib.exportJson()], { type: 'application/json' }), `assetmaker-presets-${p.id}.json`);
  }

  async function doImport(): Promise<void> {
    const p = cur();
    const f = fileIn?.files?.[0];
    if (fileIn) fileIn.value = '';
    if (!p || !f) return;
    if (f.size > MAX_IMPORT_BYTES) { showMsg('ファイルが大きすぎます'); return; }
    let text = '';
    try { text = await f.text(); } catch { showMsg('ファイルを読めませんでした'); return; }
    if (cur() !== p) return;
    let r;
    try { r = p.lib.importJson(text); } catch (err) { showMsg(err instanceof Error ? err.message : '読み込めませんでした'); return; }
    if (r.error === 'place') { showMsg('この場所のプリセットではありません'); return; }
    if (r.error) { showMsg('プリセットのファイルとして読めませんでした'); return; }
    renderList();
    showMsg(r.skipped ? `${r.added} 件を読み込みました（${r.skipped} 件は読み込めません）` : `${r.added} 件を読み込みました`, r.added === 0);
  }

  function onClick(e: Event): void {
    const t = e.target as HTMLElement;
    const pr = t.closest<HTMLElement>('[data-pr]');
    if (pr?.dataset.pr === 'save') { showForm(); return; }
    if (pr?.dataset.pr === 'import') { fileIn?.click(); return; }
    if (pr?.dataset.pr === 'export') { doExport(); return; }
    const b = t.closest<HTMLElement>('[data-act]');
    const li = b?.closest<HTMLElement>('.pr-row');
    if (!b || !li) return;
    if (b.dataset.act === 'apply') doApply(li.dataset.id!);
    else if (b.dataset.act === 'del') doDelete(li.dataset.id!);
  }

  // 一覧の中は ↑↓ で行を移る。Tab で出入りする（吹き出しの外へは Tab で出られる）。
  function onPopKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (e.key === 'Delete' && t.classList.contains('pr-apply')) { // 「消す」と同じ動き（元に戻す付き）
      e.preventDefault();
      const id = t.closest<HTMLElement>('.pr-row')?.dataset.id;
      if (id) doDelete(id);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!t.classList.contains('pr-apply')) return;
    const all = [...(listEl?.querySelectorAll<HTMLElement>('.pr-apply') ?? [])];
    const i = all.indexOf(t);
    const n = all[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (n) { e.preventDefault(); setRoving(n); n.focus(); n.scrollIntoView({ block: 'nearest' }); }
  }

  btn.addEventListener('click', () => { if (pop) close(true); else open(); });
  // ショートカットの一覧など、ほかの物が出るとき（フォーカスは呼んだ側が戻す）
  document.addEventListener('am:close-popups', () => close(false));

  return {
    sync() {
      if (!pop) return;
      if (host.current() !== place) close(false);
    },
    close,
  };
}
