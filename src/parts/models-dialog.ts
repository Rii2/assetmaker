// AI のモデルのダイアログ（仕様 p67-ui-spec.md §1.6）。一覧は GET /api/models・入れるのは POST /api/models/{id}/install（サーバが決まった URL から取る）。
import { installModel, listModels, type ModelEntry } from './client.ts';
import { installErrorText, installStageText, mbText, purposeText } from './ui-model.ts';

export interface ModelsDialogHost {
  /** 今の AI サーバの接続先。 */
  baseUrl(): string;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  /** 取り込みが終わった（health を読み直して AI の札を選べるようにする）。 */
  onInstalled(): void;
}
export interface ModelsDialog {
  open(opener?: HTMLElement | null): void;
  close(): void;
  readonly element: HTMLDialogElement;
  dispose(): void;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

interface Installing { id: string; ctl: AbortController; text: string; fraction: number | null }

export function createModelsDialog(host: ModelsDialogHost): ModelsDialog {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog pt-dialog pt-models-dialog';
  dlg.id = 'parts-models-dialog';
  dlg.setAttribute('aria-labelledby', 'parts-models-title');
  dlg.innerHTML = `
    <div class="dialog-head pt-dhead"><h2 id="parts-models-title">AI のモデル</h2><button type="button" class="icon-btn" data-r="x" aria-label="閉じる">${CLOSE_SVG}</button></div>
    <div class="dialog-body">
      <ul class="pt-models" data-r="list" aria-label="モデルの一覧" aria-live="polite"></ul>
      <p class="pt-models-note">Hugging Face から取ります。インターネットにつながっている必要があります</p>
    </div>
    <div class="dialog-foot"><button type="button" class="btn btn-ghost" data-r="close">閉じる</button></div>`;
  document.body.append(dlg);
  const $ = <T extends HTMLElement = HTMLElement>(k: string) => dlg.querySelector<T>(`[data-r="${k}"]`)!;
  const list = $('list');

  let models: ModelEntry[] | null = null;
  let loadError = '';
  let loading = false;
  let installing: Installing | null = null;
  const errors = new Map<string, string>();
  let opener: HTMLElement | null = null;
  let loadSeq = 0;

  function row(m: ModelEntry): string {
    const ins = installing?.id === m.id ? installing : null;
    const err = errors.get(m.id);
    const sub = [purposeText(m.purpose), mbText(m.bytes), m.license].filter(Boolean).join('・');
    let act: string;
    if (ins) {
      const pct = ins.fraction === null ? 0 : Math.round(ins.fraction * 100);
      act = `<div class="pt-m-prog"><div class="pt-m-bar" role="progressbar" aria-label="${esc(m.title)}を入れています" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><span class="pt-m-ptext">${esc(ins.text || '準備中…')}</span></div>
        <button type="button" class="btn btn-ghost btn-sm" data-act="cancel">中止</button>`;
    } else if (m.installed) {
      act = '<span class="pt-m-have">入っています</span>';
    } else {
      act = `<button type="button" class="btn btn-secondary btn-sm" data-act="install" data-id="${esc(m.id)}"${installing ? ' disabled' : ''}>入れる</button>`;
    }
    return `<li class="pt-model" data-id="${esc(m.id)}">
      <div class="pt-m-row">
        <div class="pt-m-text"><span class="pt-m-title"><b>${esc(m.title)}</b>${m.active ? '<span class="badge">使用中</span>' : ''}</span><span class="pt-m-sub">${esc(sub)}</span></div>
        <div class="pt-m-act">${act}</div>
      </div>
      ${err ? `<p class="pt-m-err" role="alert">${esc(err)}</p>` : ''}
    </li>`;
  }

  function render(): void {
    if (loading && !models) { list.innerHTML = '<li class="pt-m-msg"><span class="spinner" aria-hidden="true"></span>読み込み中…</li>'; return; }
    if (loadError) { list.innerHTML = `<li class="pt-m-msg is-warn">${esc(loadError)}</li>`; return; }
    if (!models || models.length === 0) { list.innerHTML = '<li class="pt-m-msg">入れられるモデルはありません</li>'; return; }
    list.innerHTML = models.map(row).join('');
  }

  async function load(): Promise<void> {
    const my = ++loadSeq;
    loading = true;
    loadError = '';
    render();
    try {
      const l = await listModels({ baseUrl: host.baseUrl() });
      if (my !== loadSeq) return;
      models = l;
    } catch (e) {
      if (my !== loadSeq) return;
      loadError = e instanceof Error && e.message ? e.message : 'AI サーバに届きません';
      models = null;
    } finally {
      if (my === loadSeq) { loading = false; render(); }
    }
  }

  async function install(id: string): Promise<void> {
    if (installing) return;
    const ctl = new AbortController();
    const ins: Installing = { id, ctl, text: '', fraction: null };
    installing = ins;
    errors.delete(id);
    render();
    try {
      await installModel(id, {
        baseUrl: host.baseUrl(), signal: ctl.signal,
        onProgress: (stage, fraction) => {
          if (fraction !== undefined) ins.fraction = fraction;
          const text = installStageText(stage, ins.fraction, models?.find((x) => x.id === id)?.bytes ?? 0);
          ins.text = text;
          const li = list.querySelector<HTMLElement>(`.pt-model[data-id="${CSS.escape(id)}"]`);
          const bar = li?.querySelector<HTMLElement>('.pt-m-bar');
          if (!li || !bar) return;
          const pct = ins.fraction === null ? 0 : Math.round(ins.fraction * 100);
          bar.setAttribute('aria-valuenow', String(pct));
          bar.querySelector<HTMLElement>('i')!.style.width = `${pct}%`;
          li.querySelector<HTMLElement>('.pt-m-ptext')!.textContent = text || '準備中…';
        },
      });
      installing = null;
      host.toast('AI のモデルを入れました');
      await load();
      host.onInstalled();
    } catch (e) {
      installing = null;
      const code = (e as { code?: string }).code ?? '';
      if (code !== 'cancelled') errors.set(id, installErrorText(code, e instanceof Error ? e.message : ''));
      render();
      void load().catch(() => {});
    }
  }

  list.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-act]');
    if (!b || b.disabled) return;
    if (b.dataset.act === 'install' && b.dataset.id) void install(b.dataset.id);
    else if (b.dataset.act === 'cancel') installing?.ctl.abort();
  });

  const close = () => { if (dlg.open) dlg.close(); };
  $('x').addEventListener('click', close);
  $('close').addEventListener('click', close);
  dlg.addEventListener('close', () => { const o = opener; opener = null; if (o && o.isConnected) o.focus(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });

  return {
    element: dlg,
    open(o) {
      opener = o ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      if (!dlg.open) dlg.showModal();
      void load();
    },
    close,
    dispose() { loadSeq++; installing?.ctl.abort(); dlg.remove(); },
  };
}
