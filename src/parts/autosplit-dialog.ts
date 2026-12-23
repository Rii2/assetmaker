// 08 パーツの「AI で全部分ける」（docs/assetmaker/autosplit-contract.md §8）。
//   始める前に、何が要るか・何を止めるかを見せる → 進み具合と中止 → 結果と、止めた物が戻ったかを見せる。
//   閉じても仕事は続く（ボタンに進み具合が出て、もう一度押すと開く）。
import { AiJobError } from '../ai/job-client.ts';
import { askAi, isLocalPage } from '../restore/client.ts';
import { RUN_LOCALLY } from '../ai-note.ts';
import { noteAi, toolName } from '../delivery/ai-log.ts';
import type { RGBAImage } from '../core/types.ts';
import { encodePng } from '../decode.ts';
import {
  autosplitHealth, gb, gpuPlan, itemStateText, planText, runAutosplit, unavailableText, yieldSettled, yieldText,
  type AutosplitHealth, type AutosplitResult, type GpuPlan, type GpuYieldStatus, type SplitQuality,
} from '../see-through/client.ts';

export interface AutosplitHost {
  baseUrl(): string;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 今開いている絵（無ければ null）。parts = 今あるパーツの数。 */
  image(): { image: RGBAImage; name: string; parts: number } | null;
  /** 結果をパーツにする。絵が替わっていて入れられなければ null。psd は渡した先の物になる。 */
  apply(image: RGBAImage, psd: ArrayBuffer): Promise<{ count: number; note: string } | null>;
  /** ボタンの文（null = ふだんの文に戻す）。 */
  onBusy(text: string | null): void;
  toRig?(): void;
  /** 「先に背景を消す」（切り抜きへ）。 */
  toCutout?(): void;
}
/** guide = 「パーツに分ける」へ進んだときに自分から開いた。AI を使わずに進む道も出す。 */
export interface AutosplitDialog { open(opener?: HTMLElement | null, guide?: boolean): void; dispose(): void }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
const PSD = 'image/vnd.adobe.photoshop';
const SETUP = 'ai-server\\tools\\setup-see-through.ps1';

type View =
  | { k: 'check' }
  | { k: 'missing'; reason: string | null }
  | { k: 'ready'; health: AutosplitHealth; plan: GpuPlan | null }
  | { k: 'run'; text: string; f: number }
  | { k: 'done'; msg: string; notes: string[]; applied: boolean }
  | { k: 'error'; msg: string };

/** 透明な所が 0.5% 未満 = 背景つき。 */
export function hasBackground(img: RGBAImage): boolean {
  const n = img.width * img.height, step = Math.max(1, Math.floor(n / 200_000));
  let clear = 0, seen = 0;
  for (let i = 0; i < n; i += step) { seen++; if (img.data[i * 4 + 3] < 8) clear++; }
  return clear < seen * 0.005;
}

export function createAutosplitDialog(host: AutosplitHost): AutosplitDialog {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog pt-dialog';
  dlg.id = 'parts-autosplit-dialog';
  dlg.setAttribute('aria-labelledby', 'parts-autosplit-title');
  dlg.innerHTML = `<div class="dialog-head pt-dhead"><h2 id="parts-autosplit-title">AI で全部分ける</h2><button type="button" class="icon-btn" data-r="x" aria-label="閉じる">${CLOSE_SVG}</button></div>
    <div class="dialog-body" data-r="body"></div><div class="dialog-foot" data-r="foot"></div>`;
  document.body.append(dlg);
  const $ = <T extends HTMLElement = HTMLElement>(k: string) => dlg.querySelector<T>(`[data-r="${k}"]`)!;
  let view: View = { k: 'check' };
  let quality: SplitQuality = 'standard';
  let gpu: GpuYieldStatus | null = null;
  let running: AbortController | null = null;
  /** 直前の結果（閉じたあとでも PSD を保存できるように 1 つだけ持つ）。 */
  let last: { result: AutosplitResult; name: string } | null = null;
  let opener: HTMLElement | null = null;
  let guide = false;
  let checkSeq = 0;
  let watch = 0;
  let disposed = false;

  function gpuBox(): string {
    const t = gpu ? yieldText(gpu) : null;
    if (!t || !gpu) return '';
    return `<div class="pt-as-box" data-r="gpu" aria-live="polite"><p>${esc(t)}</p><ul>${gpu.items.map((i) => `<li><span>${esc(i.app)}　${esc(i.name)}</span><span>${esc(itemStateText(i.state))}</span></li>`).join('')}</ul></div>`;
  }
  const btn = (r: string, text: string, cls: string, off = false) => `<button type="button" class="btn ${cls}" data-r="${r}"${off ? ' disabled' : ''}>${esc(text)}</button>`;

  const saves = (): string => (last ? `<div class="pt-as-save">${btn('save', 'レイヤー分けの PSD を保存', 'btn-secondary btn-sm')}${last.result.depth ? btn('save-depth', '奥行きの PSD を保存', 'btn-secondary btn-sm') : ''}</div>` : '');

  function render(): void {
    const body = $('body'), foot = $('foot');
    const v = view;
    const close = btn('close', '閉じる', 'btn-ghost');
    switch (v.k) {
      case 'check':
        body.innerHTML = '<p class="pt-as-text"><span class="spinner" aria-hidden="true"></span> 使えるか確かめています…</p>';
        foot.innerHTML = close;
        break;
      case 'missing': {
        const setup = !!v.reason && v.reason !== 'unreachable' && v.reason !== 'old_server';
        body.innerHTML = `<p class="pt-as-text is-warn" role="alert">${esc(unavailableText(v.reason))}</p>${!isLocalPage() && v.reason === 'unreachable' ? `<p class="pt-as-text"><a href="${RUN_LOCALLY}" target="_blank" rel="noopener">手元で動かす</a></p>` : ''}${setup ? `<div class="pt-as-box"><p>この PC に、パーツを分ける AI（See-through）を一度だけ入れます。PowerShell で <b>${esc(SETUP)}</b> を動かしてください</p></div>` : ''}${guide ? '<p class="pt-as-text">AI がなくても、絵の上をクリックしたり筆で塗ったりして、自分で分けられます</p>' : ''}${gpuBox()}`;
        foot.innerHTML = guide ? btn('again', 'もう一度確かめる', 'btn-secondary') + btn('close', '自分で選んで分ける', 'btn-primary') : close + btn('again', 'もう一度確かめる', 'btn-secondary');
        break;
      }
      case 'ready': {
        const im = host.image();
        const p = v.plan ? planText(v.plan) : null;
        body.innerHTML = `<p class="pt-as-text">髪・顔・目・腕・服などを自動で別々のパーツにして、隠れていた所も描き足します。時間がかかるので、閉じて待っても大丈夫です</p>
          ${im && im.parts > 0 ? `<p class="pt-as-text">今のパーツ ${im.parts} 個は置き換わります（元に戻せます）</p>` : ''}
          ${im && hasBackground(im.image) ? '<p class="pt-as-text is-warn">背景がついています。先に背景を消すと、きれいに分かれます</p>' : ''}
          <div class="field pt-as-field"><div class="label"><span class="label-text">仕上がり</span></div>
            <div class="seg" role="radiogroup" aria-label="仕上がり" data-r="quality">
              <button type="button" role="radio" data-v="standard" aria-checked="${quality === 'standard'}">標準</button>
              <button type="button" role="radio" data-v="light" aria-checked="${quality === 'light'}">軽い（細かい所は弱い）</button>
            </div></div>
          ${p ? `<div class="pt-as-box" data-r="plan"><p>${esc(p.text)}</p>${p.stop.length ? `<ul>${p.stop.map((i) => `<li><span>${esc(i.app)}　${esc(i.name)}</span><span>${i.mb !== null ? gb(i.mb) : ''}</span></li>`).join('')}</ul>` : ''}</div>` : ''}
          ${last ? `<p class="pt-as-text">前に分けた「${esc(last.name)}」の結果</p>${saves()}` : ''}`;
        foot.innerHTML = (guide ? btn('close', '自分で選んで分ける', 'btn-ghost') : close) + (im && host.toCutout && hasBackground(im.image) ? btn('cutout', '先に背景を消す', 'btn-secondary') : '') + (p && !p.enough ? btn('again', 'もう一度確かめる', 'btn-secondary') : '') + btn('go', '分ける', 'btn-primary', !im);
        break;
      }
      case 'run': {
        const pct = Math.round(v.f * 100);
        body.innerHTML = `<div class="pt-as-prog"><div class="pt-m-bar" role="progressbar" aria-label="分けています" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><p class="pt-x-ptext" data-r="ptext" aria-live="polite">${esc(v.text)}</p></div>${gpuBox()}`;
        foot.innerHTML = btn('stop', '中止', 'btn-ghost') + btn('close', '閉じて待つ', 'btn-secondary');
        break;
      }
      case 'done':
        body.innerHTML = `<p class="pt-as-text${v.applied ? '' : ' is-warn'}" data-r="msg">${esc(v.msg)}</p>${v.notes.map((n) => `<p class="pt-as-text">${esc(n)}</p>`).join('')}
          ${v.applied ? '<p class="pt-as-text">違う所は、ブラシや AI の選択で直せます</p>' : ''}
          ${saves()}${gpuBox()}`;
        foot.innerHTML = close + (v.applied && host.toRig ? btn('rig', 'アニメで動かす', 'btn-primary') : '');
        break;
      case 'error':
        body.innerHTML = `<p class="pt-as-text is-warn" role="alert" data-r="msg">${esc(v.msg)}</p>${gpuBox()}`;
        foot.innerHTML = close + btn('again', 'もう一度', 'btn-secondary');
        break;
    }
  }
  /** 進み具合だけ書き換える（押そうとしたボタンが作り直されないように）。 */
  function tick(): void {
    if (view.k !== 'run') { render(); return; }
    const bar = dlg.querySelector<HTMLElement>('.pt-m-bar'), text = dlg.querySelector<HTMLElement>('[data-r="ptext"]');
    if (!bar || !text) { render(); return; }
    const pct = Math.round(view.f * 100);
    bar.setAttribute('aria-valuenow', String(pct));
    bar.querySelector<HTMLElement>('i')!.style.width = `${pct}%`;
    if (text.textContent !== view.text) text.textContent = view.text;
    dlg.querySelector('[data-r="gpu"]')?.remove();
    $('body').insertAdjacentHTML('beforeend', gpuBox());
  }

  async function check(): Promise<void> {
    const my = ++checkSeq;
    view = { k: 'check' };
    render();
    askAi(); // この画面を開くのは AI の要る操作
    const health = await autosplitHealth(host.baseUrl());
    const plan = health.reason === 'unreachable' || health.reason === 'old_server' ? null : await gpuPlan(host.baseUrl());
    if (my !== checkSeq || running || disposed) return;
    if (plan) { gpu = yieldSettled(plan.status) ? null : plan.status; if (gpu) void watchGpu(); }
    view = health.available ? { k: 'ready', health, plan } : { k: 'missing', reason: health.reason };
    render();
    (dlg.querySelector<HTMLElement>('[data-r="go"]:not([disabled])') ?? $('close')).focus();
  }

  /** 終わった後も、止めた物が戻るまで様子を見る。 */
  async function watchGpu(): Promise<void> {
    const my = ++watch;
    for (let n = 0; n < 200; n++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (my !== watch || disposed || running) return;
      const p = await gpuPlan(host.baseUrl());
      if (my !== watch || disposed || running) return;
      if (!p) continue;
      gpu = p.status;
      if (view.k === 'done' || view.k === 'error' || view.k === 'missing') {
        dlg.querySelector('[data-r="gpu"]')?.remove();
        $('body').insertAdjacentHTML('beforeend', gpuBox());
      }
      if (yieldSettled(p.status)) {
        if (!dlg.open && p.status.phase === 'restored') host.toast('止めていた AI を元に戻しました');
        if (p.status.phase === 'restore_failed') host.toast(yieldText(p.status) ?? '', 'error');
        return;
      }
    }
  }

  async function start(health: AutosplitHealth): Promise<void> {
    const im = host.image();
    if (!im || running) return;
    const ctl = new AbortController();
    running = ctl;
    watch++;
    gpu = null;
    view = { k: 'run', text: '絵を送っています', f: 0 };
    render();
    host.onBusy('分けています…');
    try {
      const png = await encodePng(im.image);
      const result = await runAutosplit(png, {
        baseUrl: host.baseUrl(), signal: ctl.signal, quality, timeoutSec: health.timeoutSec,
        onProgress: (text, f) => {
          if (running !== ctl || view.k !== 'run') return;
          view = { k: 'run', text, f: f ?? view.f };
          host.onBusy(`分けています… ${Math.round(view.f * 100)}%`);
          tick();
        },
        onGpu: (s) => { if (running === ctl) { gpu = s; tick(); } },
      });
      if (view.k === 'run') { view = { k: 'run', text: 'パーツにしています', f: 1 }; tick(); }
      last = { result, name: im.name };
      const r = await host.apply(im.image, result.psd.slice(0));
      view = r
        ? { k: 'done', msg: r.note.split('。')[0] || `${r.count} 個のパーツに分けました`, notes: r.note.split('。').slice(1).filter(Boolean), applied: true }
        : { k: 'done', msg: '分けている間に絵が変わったので、パーツには入れませんでした。結果は PSD で保存できます', notes: [], applied: false };
      if (r) noteAi({ step: 'パーツ分けと、隠れた所の描き足し', tool: toolName('see-through'), model: '', scope: 'image' });
      if (!dlg.open) host.toast(r ? view.msg : '分け終わりましたが、絵が変わったので入れていません。「AI で全部分ける」から PSD を保存できます', r ? 'info' : 'error', 8000);
    } catch (e) {
      const stopped = e instanceof AiJobError && e.code === 'cancelled';
      view = { k: 'error', msg: stopped ? '中止しました' : e instanceof Error && e.message ? e.message : 'うまく分けられませんでした' };
      if (!dlg.open && !stopped) host.toast(view.msg, 'error', 8000);
    } finally {
      running = null;
      host.onBusy(null);
      if (!disposed) {
        render();
        void watchGpu();          // 中止・失敗のあとも、止めた物が戻ったかを見せる
      }
    }
  }

  dlg.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const q = t.closest<HTMLElement>('[data-r="quality"] button');
    if (q) { quality = q.dataset.v as SplitQuality; dlg.querySelectorAll<HTMLElement>('[data-r="quality"] button').forEach((b) => b.setAttribute('aria-checked', String(b === q))); return; }
    const r = t.closest<HTMLButtonElement>('button[data-r]')?.dataset.r;
    if (r === 'x' || r === 'close') dlg.close();
    else if (r === 'again') void check();
    else if (r === 'go' && view.k === 'ready') void start(view.health);
    else if (r === 'stop') running?.abort();
    else if (r === 'save' && last) host.save(new Blob([last.result.psd], { type: PSD }), `${last.name}-layers.psd`);
    else if (r === 'save-depth' && last?.result.depth) host.save(new Blob([last.result.depth], { type: PSD }), `${last.name}-depth.psd`);
    else if (r === 'cutout') { dlg.close(); host.toCutout?.(); }
    else if (r === 'rig') { dlg.close(); host.toRig?.(); }
  });
  dlg.addEventListener('close', () => opener?.focus());

  return {
    open(from, how = false) {
      opener = from ?? null;
      guide = how;
      if (!dlg.open) dlg.showModal();
      if (running) { render(); return; }
      if (view.k === 'done' && !view.applied) { render(); return; } // まだ保存していないかもしれない結果は、先に見せる
      void check();
    },
    dispose() { disposed = true; watch++; running?.abort(); dlg.remove(); },
  };
}
