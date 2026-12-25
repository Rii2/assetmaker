import { aiFactorFor, aiUpscale } from '../ai-upscale.ts';
import type { RGBAImage } from '../core/types.ts';
import { encodePng } from '../decode.ts';
import { makeHelp } from '../help.ts';
import { CUGAN_BUTTON, GPU_SHORTFALL_REASON, cuganCpuParams, cuganCpuProblem, gpuShortfallBeforeRun, isGpuOnlyMode } from '../ai/gpu-guard.ts';
import { AiError, aiDownText, askAi, isLocalPage, health as fetchHealth, restore as callRestore, type AiHealth, type JobStatus, type ServerParams } from './client.ts';
import { actionView, finishChanged, pickWhileDown, scaleLimitProblem } from './panel-state.ts';
import './restore.css';
import type { RawImage, WorkerReply, WorkerRequest } from './restore-worker.ts';
import {
  DEFAULT_FINISH, DEFAULT_RESTORE_MODE, MAX_BROWSER_OUTPUT_PX, MAX_INPUT_PX, MAX_OUTPUT_PX,
  type Denoise, type Device, type FidelityReport, type FinishParams, type RestoreMode, type RestoreParams, type RestoreResult,
} from './types.ts';

// 復元パネル（ui-spec §6）。契約 §3.1。

export interface RestoreHost {
  root: HTMLElement;
  statusChip: HTMLElement | null;
  getOriginal(): { image: RGBAImage; name: string } | null;
  /** result = その絵の結果（適用中の物と同じかを履歴が見る）。 */
  showPreview(p: { url: string; width: number; height: number; scale: number; heatmapUrl: string | null; label: string; result: RestoreResult } | null): void;
  apply(result: RestoreResult | null): void;
  progress(text: string | null, fraction?: number): void;
  /** 結果が出た・使った・外した（下の「次にすること」を出し直す）。 */
  changed?(): void;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
export interface RestoreUI {
  originalChanged(): void;
  /** 今の設定の写し（読むだけ。一括の「今の設定から作る」用）。 */
  settings(): { params: RestoreParams; finish: FinishParams };
  /** 設定を外から当てる（名前付きプリセット・元に戻す）。手で同じ値にしたのと同じ（実行はしない・結果が在れば仕上げだけ掛け直す）。実行中は当てずに false。 */
  apply(v: { params: RestoreParams; finish: FinishParams }): boolean;
  setActive(active: boolean): void;
  applied(): RestoreResult | null;
  /** 左欄「履歴」から。on=true で適用（パネルの「この結果を使う」と同じ）、false で元に戻す。変わらなければ false。 */
  setApplied(on: boolean): boolean;
  /** 作品ファイル・控えから戻した結果を、適用中の結果として出す（host.apply は呼ばない）。AI の途中の値は無いので、仕上げのつまみは掛け直せない。 */
  adopt(result: RestoreResult): Promise<void>;
  /** 次の画面へ持っていける結果があるか（「元に戻す」を押した結果は除く）。 */
  ready(): boolean;
  /** 「保存」と同じ。結果が無ければ false。 */
  saveNow(): boolean;
  dispose(): void;
}

const MODES: { id: RestoreMode; name: string; sub: string }[] = [
  { id: 'illustration', name: 'イラスト', sub: '塗りと線を保つ' },
  { id: 'anime', name: 'アニメ', sub: 'セル塗りをくっきり' },
  { id: 'general', name: '写真・一般', sub: '質感を残す' },
  { id: 'pixel', name: 'ドット絵', sub: 'AI なし・整数倍' },
];
const SCALES = [2, 3, 4, 6, 8];
const PIXEL_SCALES = [2, 3, 4, 6, 8];
const DENOISE: { id: Denoise; name: string }[] = [
  { id: 'conservative', name: '控えめ' },
  { id: 'none', name: 'なし' },
  { id: 'denoise1', name: '弱' },
  { id: 'denoise2', name: '中' },
  { id: 'denoise3', name: '強' },
];
const DEVICES: { id: Device; name: string }[] = [
  { id: 'auto', name: '自動' },
  { id: 'gpu', name: 'GPU' },
  { id: 'cpu', name: 'CPU' },
  { id: 'browser', name: 'ブラウザ内' },
];
/** 送る前のノイズ軽減（bilateral の sigmaRange）。 */
const PREFILTER: Partial<Record<Denoise, number>> = { denoise1: 18, denoise2: 24, denoise3: 34 };
const HEALTH_INTERVAL_MS = 10_000;
const FINISH_DEBOUNCE_MS = 60;
const DETAILS_KEY = 'assetmaker.restore.details';
const SERVER_TIP_LOCAL = 'ai-server で uv sync を実行してから、アセットメーカーを起動し直してください';
const FIDELITY_TIP = '復元後を元の大きさに縮めて、元画像と比べています';
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';

type DeviceInfo = RestoreResult['info']['device'];
interface Current {
  /** 仕上げの掛け直しができるか（AI の元が worker に残っている）。ドット絵は不可。 */
  refinable: boolean;
  res: RestoreResult;
  png: Blob;
  url: string;
  heatUrl: string | null;
}

/** 履歴・ビューアの札に出す短い名前（例「復元 2×・イラスト」「ドット絵 4×」）。 */
export const restoreLabel = (p: RestoreParams): string =>
  p.mode === 'pixel' ? `ドット絵 ${p.scale}×` : `復元 ${p.scale}×・${MODES.find((m) => m.id === p.mode)?.name ?? ''}`;

const aiKey = (p: RestoreParams) => `${p.mode}|${p.scale}|${p.denoise}|${p.device}|${p.model ?? ''}`;
const num = (v: number, d = 1) => v.toFixed(d);

export function createRestoreUI(host: RestoreHost): RestoreUI {
  const root = host.root;
  root.innerHTML = `
  <div class="rs-root">
    <p class="rs-empty" data-r="empty">画像を開くと復元できます</p>
    <div class="rs-body" data-r="body" hidden>
      <div class="rs-server" data-r="server" hidden>
        <span class="rs-server-text">AI サーバに接続できません</span>
        <span data-r="help-server"></span>
        <button type="button" class="btn btn-secondary btn-sm" data-act="reconnect">再接続</button>
      </div>
      <div class="presets rs-modes" role="radiogroup" aria-label="種類" data-r="modes">
        ${MODES.map((m) => `<button type="button" role="radio" aria-checked="false" data-mode="${m.id}"><span class="rs-mode-name">${m.name}</span><span class="rs-mode-sub">${m.sub}</span></button>`).join('')}
      </div>
      <div class="field">
        <div class="label"><span>倍率</span><output class="rs-size" data-r="size"></output></div>
        <div class="seg" role="radiogroup" aria-label="倍率" data-r="scale">
          ${SCALES.map((s) => `<button type="button" role="radio" aria-checked="false" data-scale="${s}">${s}×</button>`).join('')}
        </div>
      </div>
      <div class="field" data-r="denoise-field">
        <div class="label"><span>ノイズ除去</span></div>
        <div class="seg" role="radiogroup" aria-label="ノイズ除去" data-r="denoise">
          ${DENOISE.map((d) => `<button type="button" role="radio" aria-checked="false" data-denoise="${d.id}">${d.name}</button>`).join('')}
        </div>
      </div>
      <div class="rs-finish" data-r="finish">
        <div class="field">
          <label class="label" for="rs-strength"><span>強さ</span><output data-r="strength-out">70%</output></label>
          <input type="range" id="rs-strength" min="0" max="100" step="1" value="70" />
        </div>
        <div class="field">
          <label class="label" for="rs-sharpen"><span>シャープ</span><output data-r="sharpen-out">0%</output></label>
          <input type="range" id="rs-sharpen" min="0" max="100" step="1" value="0" />
        </div>
        <label class="switch">
          <span class="switch-text">色を固定<small>色と形は元画像に合わせる</small></span>
          <input type="checkbox" role="switch" data-r="lock" checked />
          <span class="track" aria-hidden="true"></span>
        </label>
      </div>
      <details class="section rs-details" data-r="details">
        <summary><span>詳細</span>${CHEV}</summary>
        <div class="section-body">
          <div class="field">
            <div class="label"><span>実行先</span></div>
            <div class="seg" role="radiogroup" aria-label="実行先" data-r="device">
              ${DEVICES.map((d) => `<button type="button" role="radio" aria-checked="false" data-device="${d.id}">${d.name}</button>`).join('')}
            </div>
          </div>
          <div class="field" data-r="model-field">
            <label class="label" for="rs-model"><span>モデル</span></label>
            <select id="rs-model" data-r="model"></select>
          </div>
        </div>
      </details>
      <div class="rs-dock" data-r="dock">
        <div class="rs-run-prog" data-r="progwrap" hidden>
          <div class="rs-bar"><i data-r="bar-fill"></i></div>
          <p class="rs-prog" data-r="prog"></p>
        </div>
        <div class="rs-card" data-r="card" hidden>
          <div class="rs-card-head">
            <span class="rs-card-title">忠実度</span>
            <span class="rs-verdict" data-r="verdict"></span>
            <span class="rs-card-badge" data-r="applied-badge" hidden>適用中</span>
            <span class="rs-q-end" data-r="help-fid"></span>
          </div>
          <dl class="rs-rows">
            <div><dt>色のずれ</dt><dd data-r="row-color"></dd></div>
            <div><dt>輪郭</dt><dd data-r="row-edge"></dd></div>
            <div><dt>透明部分</dt><dd data-r="row-alpha"></dd></div>
          </dl>
          <p class="rs-reason" data-r="reasons" hidden></p>
          <p class="rs-meta" data-r="meta"></p>
          <div class="rs-actions">
            <button type="button" class="btn btn-sm" data-r="use" data-act="use">この結果を使う</button>
            <button type="button" class="btn btn-secondary btn-sm" data-r="revert" data-act="revert">元画像に戻す</button>
            <button type="button" class="btn btn-secondary btn-sm" data-act="save">PNG で保存</button>
          </div>
        </div>
        <div class="rs-gpu" data-r="gpu" hidden>
          <p class="rs-reason" data-r="gpu-text"></p>
          <button type="button" class="btn btn-secondary btn-sm" data-r="cugan" data-act="cugan">${CUGAN_BUTTON}</button>
        </div>
        <button type="button" class="btn btn-primary btn-block rs-go" data-r="go" data-act="go">復元する</button>
      </div>
    </div>
  </div>`;

  const $ = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`[data-r="${k}"]`)!;
  if (!isLocalPage()) { // 枠が狭いので、意味の切れ目で折る
    const t = root.querySelector<HTMLElement>('.rs-server-text')!;
    t.style.whiteSpace = 'normal';
    t.innerHTML = ['AI の機能は、', '手元で動かすと', '使えます'].map((w) => `<span style="display:inline-block">${w}</span>`).join('');
  }
  $('help-server').replaceWith(makeHelp(aiDownText(SERVER_TIP_LOCAL), 'AI サーバの説明', 'rs-help-server'));
  $('help-fid').replaceWith(makeHelp(FIDELITY_TIP, '忠実度の説明', 'rs-help-fid'));
  const el = {
    empty: $('empty'), body: $('body'), server: $('server'), modes: $('modes'), size: $('size'), scale: $('scale'),
    denoiseField: $('denoise-field'), denoise: $('denoise'), finish: $('finish'), strength: root.querySelector<HTMLInputElement>('#rs-strength')!,
    sharpen: root.querySelector<HTMLInputElement>('#rs-sharpen')!, strengthOut: $('strength-out'), sharpenOut: $('sharpen-out'),
    lock: $<HTMLInputElement>('lock'), details: $<HTMLDetailsElement>('details'), device: $('device'), modelField: $('model-field'),
    model: $<HTMLSelectElement>('model'), progWrap: $('progwrap'), barFill: $('bar-fill'), prog: $('prog'), go: $<HTMLButtonElement>('go'),
    card: $('card'), badge: $('applied-badge'), verdict: $('verdict'), rowColor: $('row-color'), rowEdge: $('row-edge'),
    rowAlpha: $('row-alpha'), reasons: $('reasons'), gpu: $('gpu'), gpuText: $('gpu-text'), cugan: $<HTMLButtonElement>('cugan'), meta: $('meta'), use: $<HTMLButtonElement>('use'), revert: $<HTMLButtonElement>('revert'),
  };
  const modeBtns = [...el.modes.querySelectorAll<HTMLButtonElement>('button')];
  const scaleBtns = [...el.scale.querySelectorAll<HTMLButtonElement>('button')];
  const denoiseBtns = [...el.denoise.querySelectorAll<HTMLButtonElement>('button')];
  const deviceBtns = [...el.device.querySelectorAll<HTMLButtonElement>('button')];
  const saveBtn = root.querySelector<HTMLButtonElement>('[data-act="save"]')!;

  try { el.details.open = localStorage.getItem(DETAILS_KEY) === '1'; } catch { /* 無視 */ }
  el.details.addEventListener('toggle', () => {
    try { localStorage.setItem(DETAILS_KEY, el.details.open ? '1' : '0'); } catch { /* 無視 */ }
  });

  // ---- 状態 -----------------------------------------------------------------------------------
  let params: RestoreParams = { mode: DEFAULT_RESTORE_MODE, scale: 2, denoise: 'none', device: 'auto', model: null };
  const fin: FinishParams = { ...DEFAULT_FINISH };
  let hl: AiHealth | null = null; // 最後に取れた health（null = 未接続）
  let healthChecked = false;
  let gpuFailed = false; // 直前の実行が GPU の使用中・空き不足で失敗した（Real-ESRGAN）
  let wanted: RestoreParams | null = null; // サーバが落ちて実行先を「ブラウザ内」に寄せている間だけ、利用者が選んだ設定を持つ（戻ったら返す）
  let active = false;
  let disposed = false;
  let serial = 0; // 実行・元画像の世代。これ以外の返信は捨てる
  let running: AbortController | null = null;
  let runInfo = { text: '', fraction: 0 };
  let current: Current | null = null;
  let applied: RestoreResult | null = null;
  let browserBusy = false; // ブラウザ内 AI は中止できない。走り終わるまで再実行を止める
  let healthBusy = false;
  let healthTimer = 0;
  let finishTimer = 0;
  let finishBusy = false;
  let finishDirty = false;

  // ---- worker ---------------------------------------------------------------------------------
  let worker: Worker | null = null;
  let reqId = 0;
  const waiting = new Map<number, { res: (r: WorkerReply) => void; rej: (e: Error) => void }>();
  function getWorker(): Worker {
    if (worker) return worker;
    const w = new Worker(new URL('./restore-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerReply>) => {
      const m = e.data;
      const p = waiting.get(m.id);
      if (!p) return;
      waiting.delete(m.id);
      if (m.type === 'error') {
        const err = new Error(m.message) as Error & { code?: string };
        err.code = m.code;
        p.rej(err);
      } else p.res(m);
    };
    w.onerror = (e) => {
      for (const p of waiting.values()) p.rej(new Error(e.message || 'ワーカーのエラー'));
      waiting.clear();
    };
    worker = w;
    return w;
  }
  function rpc<T extends WorkerReply['type']>(req: DistributiveOmit<WorkerRequest, 'id'>, transfer: Transferable[] = []): Promise<Extract<WorkerReply, { type: T }>> {
    const id = ++reqId;
    return new Promise((res, rej) => {
      waiting.set(id, { res: res as (r: WorkerReply) => void, rej });
      getWorker().postMessage({ ...req, id }, transfer);
    });
  }
  type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
  /** 返信を待たない送信（commit / discard）。 */
  const post = (req: DistributiveOmit<WorkerRequest, 'id'>) => { if (worker) worker.postMessage({ ...req, id: ++reqId }); };
  const rawOf = (img: RGBAImage): RawImage => ({ data: img.data.slice().buffer as ArrayBuffer, width: img.width, height: img.height });

  // ---- 派生値 ---------------------------------------------------------------------------------
  const orig = () => host.getOriginal();
  const serverUp = () => hl !== null;
  const isAiMode = () => params.mode !== 'pixel';
  const maxOut = () => (hl ? Math.min(MAX_OUTPUT_PX, hl.limits.max_output_px) : MAX_OUTPUT_PX);

  function scaleList(): number[] {
    if (params.mode === 'pixel') return PIXEL_SCALES;
    if (params.device === 'browser') return [2, 4];
    const m = hl?.modes[params.mode];
    return m ? m.scales : [2, 3, 4];
  }
  /** この倍率での内部倍率（health の native_scale。モデルを選んでいればそのモデルの値）。 */
  function nativeFor(scale: number): number | null {
    const m = hl?.modes[params.mode];
    if (!m) return null;
    const table = (params.model ? m.native_scale_by_model?.[params.model] : undefined) ?? m.native_scale;
    return table?.[String(scale)] ?? null;
  }
  /** 倍率を選べるか。選べないとき理由を返す。 */
  function scaleProblem(s: number): string | null {
    const o = orig();
    if (!scaleList().includes(s)) return params.mode === 'pixel' ? null : 'この組み合わせでは使えません';
    if (!o) return null;
    const { width: w, height: h } = o.image;
    const serverMode = params.mode !== 'pixel' && params.device !== 'browser';
    const lim = scaleLimitProblem({
      w, h, scale: s, maxOut: maxOut(),
      maxEngine: serverMode ? (hl?.limits.max_engine_px ?? null) : null,
      native: serverMode ? nativeFor(s) : null,
    });
    if (lim) return lim;
    if (params.device === 'browser' && params.mode !== 'pixel' && w * h * s * s > MAX_BROWSER_OUTPUT_PX) return 'ブラウザ内は出力 800 万画素まで';
    return null;
  }
  const usesLocalDenoise = () => params.mode === 'anime' || params.mode === 'general' || (params.mode === 'illustration' && params.device === 'browser');
  function denoiseAllowed(d: Denoise): boolean {
    if (usesLocalDenoise()) return d === 'none' || d === 'denoise1' || d === 'denoise3';
    const m = hl?.modes[params.mode];
    if (!m) return d === 'conservative' || d === 'none';
    return (m.denoise[String(params.scale)] ?? []).includes(d);
  }
  function deviceAllowed(d: Device): boolean {
    if (params.mode === 'pixel') return false;
    if (d === 'browser') return true;
    if (!hl) return false;
    if (d === 'auto') return !!hl.modes[params.mode]?.available;
    const m = hl.modes[params.mode];
    return !!m && m.available && m.devices.includes(d);
  }
  function modeAllowed(m: RestoreMode): boolean {
    if (m === 'pixel') return true;
    if (hl) return !!hl.modes[m]?.available || params.device === 'browser';
    return !healthChecked || params.device === 'browser';
  }

  /** 設定を今の条件（health・画像の大きさ）に合わせて直す。 */
  function normalize(): void {
    if (healthChecked && !hl && isAiMode() && params.device !== 'browser') {
      wanted ??= { ...params }; // 寄せると倍率・ノイズ除去・モデルも変わる（下）ので、丸ごと控える。確認が一瞬失敗しただけでも通る道
      params.device = 'browser';
    } else if (hl && wanted) {
      params = wanted;
      wanted = null;
    }
    if (isAiMode() && !deviceAllowed(params.device)) params.device = deviceAllowed('auto') ? 'auto' : 'browser';
    if (scaleProblem(params.scale) !== null) {
      const ok = scaleList().filter((s) => scaleProblem(s) === null);
      const below = ok.filter((s) => s <= params.scale);
      params.scale = below.length ? below[below.length - 1] : (ok[0] ?? params.scale);
    }
    if (isAiMode() && !denoiseAllowed(params.denoise)) {
      params.denoise = usesLocalDenoise() ? 'none' : denoiseAllowed('conservative') ? 'conservative' : 'none';
    }
    const models = hl?.modes[params.mode]?.models ?? [];
    if (params.model && !models.includes(params.model)) params.model = null;
  }

  /** 選べない理由（選べるなら null）。選べないボタンの data-tip に出す。 */
  const NEED_SERVER = 'AI サーバが必要です';
  function modeProblem(m: RestoreMode): string | null {
    if (modeAllowed(m)) return null;
    return hl ? 'このサーバでは使えません' : NEED_SERVER;
  }
  function denoiseProblem(d: Denoise): string | null {
    if (denoiseAllowed(d)) return null;
    if (!usesLocalDenoise() && !hl) return NEED_SERVER;
    return 'この倍率では使えません';
  }
  function deviceProblem(d: Device): string | null {
    if (deviceAllowed(d)) return null;
    if (!hl) return NEED_SERVER;
    const m = hl.modes[params.mode];
    if (!m || !m.available) return 'このモードは使えません';
    return d === 'cpu' ? 'この AI は GPU でしか動きません' : 'GPU が見つかりません';
  }
  function setTip(b: HTMLElement, why: string | null): void {
    if (why) b.dataset.tip = why; else delete b.dataset.tip;
  }

  // ---- 描画 -----------------------------------------------------------------------------------

  function render(): void { draw(); host.changed?.(); }
  function draw(): void {
    if (disposed) return;
    const o = orig();
    el.empty.hidden = !!o;
    el.body.hidden = !o;
    renderChip();
    if (!o) return;
    normalize();
    const busy = !!running;
    el.server.hidden = !(healthChecked && !hl);

    modeBtns.forEach((b) => {
      const m = b.dataset.mode as RestoreMode;
      b.setAttribute('aria-checked', String(m === params.mode));
      b.disabled = busy || !modeAllowed(m);
      setTip(b, busy ? null : modeProblem(m));
    });
    // 倍率
    const pix = params.mode === 'pixel';
    scaleBtns.forEach((b) => {
      const s = Number(b.dataset.scale);
      const show = pix ? PIXEL_SCALES.includes(s) : s <= 4;
      b.hidden = !show;
      b.setAttribute('aria-checked', String(s === params.scale));
      const why = show ? scaleProblem(s) : null;
      b.disabled = busy || (show && why !== null);
      setTip(b, why);
    });
    el.size.textContent = `${o.image.width}×${o.image.height} → ${o.image.width * params.scale}×${o.image.height * params.scale}`;
    // ノイズ除去・仕上げ
    el.denoiseField.hidden = pix;
    const local = usesLocalDenoise();
    denoiseBtns.forEach((b) => {
      const d = b.dataset.denoise as Denoise;
      const visible = local ? d === 'none' || d === 'denoise1' || d === 'denoise3' : true;
      b.hidden = !visible;
      b.setAttribute('aria-checked', String(d === params.denoise));
      b.disabled = busy || !denoiseAllowed(d);
      setTip(b, busy ? null : denoiseProblem(d));
    });
    el.finish.hidden = pix;
    el.strength.disabled = el.sharpen.disabled = el.lock.disabled = false;
    el.strength.value = String(Math.round(fin.strength * 100));
    el.sharpen.value = String(Math.round(fin.sharpen * 100));
    el.strength.style.setProperty('--fill', `${el.strength.value}%`);
    el.sharpen.style.setProperty('--fill', `${el.sharpen.value}%`);
    el.strengthOut.textContent = `${el.strength.value}%`;
    el.sharpenOut.textContent = `${el.sharpen.value}%`;
    el.lock.checked = fin.colorLock;
    // 詳細
    el.details.hidden = pix;
    deviceBtns.forEach((b) => {
      const d = b.dataset.device as Device;
      b.setAttribute('aria-checked', String(d === params.device));
      b.disabled = busy || !deviceAllowed(d);
      setTip(b, busy ? null : deviceProblem(d));
    });
    const models = hl?.modes[params.mode]?.models ?? [];
    el.modelField.hidden = params.device === 'browser' || models.length === 0;
    const want = ['', ...models].join('|');
    if (el.model.dataset.opts !== want + params.mode) {
      el.model.dataset.opts = want + params.mode;
      // サーバから来た文字列は DOM で作る（innerHTML に入れない）
      el.model.replaceChildren(...['', ...models].map((m) => {
        const op = document.createElement('option');
        op.value = m;
        op.textContent = m || '既定';
        return op;
      }));
    }
    el.model.value = params.model ?? '';
    el.model.disabled = busy;
    // 実行
    const stale = !!current && aiKey(current.res.params) !== aiKey(params);
    const noScale = scaleProblem(params.scale) !== null;
    const v = actionView({
      hasCurrent: !!current, appliedAny: !!applied, appliedIsCurrent: !!current && applied === current.res,
      stale, busy, uncancelable: browserBusy,
      cannotRun: noScale || (isAiMode() && params.device !== 'browser' && !serverUp()),
    });
    el.go.hidden = false;
    el.go.textContent = v.go.label;
    el.go.className = `btn ${v.go.primary ? 'btn-primary' : 'btn-secondary'} btn-block rs-go`;
    el.go.disabled = v.go.disabled;
    if (browserBusy && !busy) el.go.dataset.tip = 'ブラウザ内の処理が終わるまでお待ちください'; else delete el.go.dataset.tip;
    // GPU が使えない（Oracle 使用中・空き不足）時の案内。押す前の health からも、直前の失敗からも出す
    const gpuNote = !busy && isAiMode() && isGpuOnlyMode(params.mode) && (gpuFailed || gpuShortfallBeforeRun(hl, params));
    el.gpu.hidden = !gpuNote;
    if (gpuNote) {
      el.gpuText.textContent = GPU_SHORTFALL_REASON;
      const alt = cuganCpuParams(hl, params);
      const why = alt && cuganCpuProblem(hl, alt, o.image.width, o.image.height);
      el.cugan.disabled = !alt || !!why || browserBusy;
      setTip(el.cugan, why ? why : alt ? '設定は変えず、この 1 回だけ Real-CUGAN（イラスト）を CPU で動かします' : 'Real-CUGAN が使えません（AI サーバの状態を確認してください）');
    }
    el.progWrap.hidden = !busy;
    if (busy) {
      el.prog.textContent = runInfo.text;
      el.barFill.style.width = `${Math.round(runInfo.fraction * 100)}%`;
    }
    renderCard(stale, v);
  }

  function renderCard(stale: boolean, v: ReturnType<typeof actionView>): void {
    const c = current;
    el.card.hidden = !c;
    if (!c) return;
    const r = c.res.report;
    el.badge.hidden = !v.badge;
    el.verdict.textContent = r.verdict === 'ok' ? '良好' : '注意';
    el.verdict.className = `rs-verdict rs-${r.verdict}`;
    el.rowColor.textContent = `平均 ${num(r.deltaEMean)} ・ 最大域 ${num(r.deltaEP99)}`;
    el.rowEdge.textContent = `欠け ${num(r.edgeMissing * 100)}% ・ 描き足し ${num(r.edgeNew * 100)}%`;
    el.rowAlpha.textContent = r.alphaDiff < 0.0005 ? '一致' : `差 ${num(r.alphaDiff * 100)}%`;
    const reasons = r.verdict === 'warn' ? r.reasons.slice(0, 2) : [];
    el.reasons.hidden = reasons.length === 0;
    el.reasons.textContent = reasons[0] ?? '';
    el.reasons.title = reasons.join(' / ');
    const i = c.res.info, im = c.res.image;
    const dev = i.device === 'gpu' ? 'GPU' : i.device === 'cpu' ? 'CPU' : i.device === 'browser' ? 'ブラウザ内' : 'AI なし';
    el.meta.textContent = `${im.width}×${im.height} ・ ${dev} ・ ${num(i.seconds)} 秒${stale ? ' ・ 設定が変わりました' : ''}`;
    el.use.hidden = !v.use.show;
    el.use.className = `btn btn-sm ${v.use.primary ? 'btn-primary' : 'btn-secondary'}`;
    el.revert.hidden = !v.revert.show;
    saveBtn.className = 'btn btn-secondary btn-sm';
  }

  function renderChip(): void {
    const chip = host.statusChip;
    if (!chip) return;
    chip.hidden = false;
    chip.classList.add('rs-chip');
    let dot = 'rs-dot-off', text = 'AI: 未接続';
    if (hl) {
      const gpuOk = hl.gpu.present && !hl.gpu.lane.busy && hl.gpu.free_mb >= 350 && Object.values(hl.engines).some((e) => e.available && e.gpu);
      const cpuOk = Object.values(hl.engines).some((e) => e.available && e.cpu);
      if (gpuOk) { dot = 'rs-dot-ok'; text = 'AI: GPU'; }
      else if (cpuOk) { dot = 'rs-dot-warn'; text = 'AI: CPU'; }
      else { dot = 'rs-dot-off'; text = 'AI: 使えません'; }
    } else if (!healthChecked) text = 'AI: 未確認';
    chip.innerHTML = `<span class="rs-dot ${dot}" aria-hidden="true"></span><span>${text}</span>`;
    chip.setAttribute('aria-haspopup', 'dialog');
  }

  // ---- 状態欄の吹き出し -----------------------------------------------------------------------
  let pop: HTMLElement | null = null;
  function closePop(): void {
    pop?.remove();
    pop = null;
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onPopKey, true);
  }
  function onDocDown(e: Event): void {
    const t = e.target as Node;
    if (pop && !pop.contains(t) && !host.statusChip?.contains(t)) closePop();
  }
  function onPopKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { closePop(); e.preventDefault(); } // 吹き出しを閉じるだけ。実行の中止には回さない
  }
  function openPop(): void {
    const chip = host.statusChip;
    if (!chip) return;
    closePop();
    const p = document.createElement('div');
    p.className = 'rs-pop';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'AI の状態');
    const rows: [string, string][] = [];
    if (hl) {
      for (const [k, e] of Object.entries(hl.engines)) {
        rows.push([k === 'realcugan' ? 'Real-CUGAN' : k === 'realesrgan' ? 'Real-ESRGAN' : k, e.available ? '使えます' : (e.reason ?? '使えません')]);
      }
      rows.push(['GPU', hl.gpu.present ? `${hl.gpu.name ?? '不明'} ・ 空き ${hl.gpu.free_mb.toLocaleString('ja-JP')}MB` : 'なし']);
      const lane = hl.gpu.lane;
      rows.push(['Oracle の GPU', !lane.reachable ? '不明' : lane.busy ? '使用中' : '空き']);
      rows.push(['サーバ', `v${hl.version}`]);
    } else rows.push(['状態', '未接続']);
    p.innerHTML = `<dl>${rows.map(() => `<div><dt></dt><dd></dd></div>`).join('')}</dl><button type="button" class="btn btn-secondary btn-sm">再接続</button>`;
    p.querySelectorAll('dl > div').forEach((d, i) => {
      d.querySelector('dt')!.textContent = rows[i][0];
      d.querySelector('dd')!.textContent = rows[i][1];
    });
    p.querySelector('button')!.addEventListener('click', () => { askAi(); void checkHealth(true).then(openPop); });
    document.body.append(p);
    const r = chip.getBoundingClientRect();
    p.style.left = `${Math.max(8, Math.min(window.innerWidth - 268, r.right - 260))}px`;
    p.style.bottom = `${Math.max(8, window.innerHeight - r.top + 8)}px`;
    pop = p;
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onPopKey, true);
  }
  // 開いた時に確かめ直す（復元以外のワークスペースでは定期的な確認はしない）。
  const onChip = () => {
    if (pop) { closePop(); return; }
    openPop();
    askAi();
    void checkHealth(true).then(() => { if (pop && !disposed) openPop(); });
  };
  host.statusChip?.addEventListener('click', onChip);

  // ---- health ---------------------------------------------------------------------------------
  async function checkHealth(force = false): Promise<void> {
    if (disposed || healthBusy || (running && !force)) return;
    healthBusy = true;
    try {
      hl = await fetchHealth();
    } catch {
      hl = null;
    } finally {
      healthBusy = false;
      healthChecked = true;
    }
    render();
  }
  function startPolling(): void {
    stopPolling();
    void checkHealth();
    healthTimer = window.setInterval(() => {
      if (!document.hidden) void checkHealth();
    }, HEALTH_INTERVAL_MS);
  }
  function stopPolling(): void {
    clearInterval(healthTimer);
    healthTimer = 0;
  }

  // ---- 結果 -----------------------------------------------------------------------------------
  function revoke(c: Current | null): void {
    if (!c) return;
    URL.revokeObjectURL(c.url);
    if (c.heatUrl) URL.revokeObjectURL(c.heatUrl);
  }
  type Finished = Extract<WorkerReply, { type: 'finished' }>;
  function setResult(f: Finished, p: RestoreParams, info: RestoreResult['info'], finish: FinishParams): void {
    const o = orig();
    if (!o || disposed) return; // 片付けたあとで返事が来ても URL を作らない
    const image: RGBAImage = { data: new Uint8ClampedArray(f.image.data), width: f.image.width, height: f.image.height };
    const heatmap: RGBAImage = { data: new Uint8ClampedArray(f.heatmap.data), width: f.heatmap.width, height: f.heatmap.height };
    const res: RestoreResult = { image, params: { ...p }, finish: { ...finish }, report: f.report as FidelityReport, heatmap, info };
    const next: Current = {
      refinable: p.mode !== 'pixel', res, png: f.previewPng, url: URL.createObjectURL(f.previewPng), heatUrl: f.heatmapPng ? URL.createObjectURL(f.heatmapPng) : null,
    };
    const prev = current;
    current = next;
    host.showPreview({ url: next.url, width: image.width, height: image.height, scale: image.width / o.image.width, heatmapUrl: next.heatUrl, label: restoreLabel(p), result: res });
    revoke(prev);
    render();
  }

  function clearResult(): void {
    revoke(current);
    current = null;
    if (applied) applied = null;
    host.showPreview(null);
  }

  // ---- 実行 -----------------------------------------------------------------------------------
  function setProgress(text: string, fraction: number): void {
    runInfo = { text, fraction };
    host.progress(text, fraction);
    if (running) {
      el.prog.textContent = text;
      el.barFill.style.width = `${Math.round(fraction * 100)}%`;
    }
  }
  function devLabel(d: string | null | undefined): string {
    return d === 'gpu' ? 'GPU' : d === 'cpu' ? 'CPU' : '';
  }
  function describe(e: unknown): { code: string; message: string } {
    if (e instanceof AiError) return { code: e.code, message: e.message };
    const code = (e as { code?: string })?.code ?? 'error';
    return { code, message: e instanceof Error ? e.message : String(e) };
  }

  /** override = 「Real-CUGAN（CPU）で復元する」の 1 回分（設定の params は変えない）。 */
  async function run(override?: RestoreParams): Promise<void> {
    const o = orig();
    if (!o || running || browserBusy || disposed) return;
    const p: RestoreParams = override ? { ...override } : { ...params };
    gpuFailed = false;
    if ((override ? cuganCpuProblem(hl, p, o.image.width, o.image.height) : scaleProblem(p.scale)) !== null) return;
    const my = ++serial;
    const ac = new AbortController();
    running = ac;
    const t0 = performance.now();
    setProgress(p.mode === 'pixel' ? '拡大中' : '準備中', 0);
    render();
    const alive = () => my === serial && !ac.signal.aborted && !disposed;
    const snap: FinishParams = { ...fin }; // この実行に使う仕上げ（途中で動かされたら、終わってから掛け直す）
    try {
      let info: RestoreResult['info'];
      let f: Finished;
      let kind: 'pending' | 'pixel' = 'pending';
      if (p.mode === 'pixel') {
        kind = 'pixel';
        f = await rpc<'finished'>({ type: 'pixel', original: rawOf(o.image), scale: p.scale });
        info = { engine: 'nearest', model: '最近傍', device: 'none', tile: 0, seconds: (performance.now() - t0) / 1000 };
      } else {
        const browser = p.device === 'browser';
        if (!browser && o.image.width * o.image.height > (hl?.limits.max_input_px ?? MAX_INPUT_PX)) {
          throw new AiError('too_large', '入力が大きすぎます。ブラウザ内を選ぶか、画像を縮めてください');
        }
        const sigma = (p.mode !== 'illustration' || browser) ? (PREFILTER[p.denoise] ?? 0) : 0;
        // prepare 以降は worker の「実行中の準備（pending）」に積む。成功して受け取るまで、前の結果（worker の中身も）は変えない。
        const prep = await rpc<'prepared'>({ type: 'prepare', original: rawOf(o.image), scale: p.scale, prefilterSigma: sigma, wantRaw: browser });
        if (!alive()) return;
        let engine = 'browser', model = 'ESRGAN-slim', device: DeviceInfo = 'browser', tile = 0;
        if (browser) {
          const factor = aiFactorFor(o.image.width, o.image.height, p.scale);
          if (!factor || factor !== p.scale) throw new AiError('too_large', 'ブラウザ内で処理できる大きさを超えています');
          browserBusy = true;
          render();
          let out: RGBAImage;
          try {
            out = await aiUpscale({ data: new Uint8ClampedArray(prep.input!.data), width: prep.input!.width, height: prep.input!.height }, factor, (x) => {
              if (alive()) setProgress(`AI 処理中 ${Math.round(x * 100)}%（ブラウザ内）`, x);
            });
          } finally {
            browserBusy = false;
            if (!disposed) render();
          }
          if (!alive()) return; // 中止・片付けの discard は abort() が送っている（ここで送ると、すぐ始めた次の実行の準備を消す）
          await rpc<'aiSet'>({ type: 'setAiRaw', image: { data: out.data.buffer as ArrayBuffer, width: out.width, height: out.height } }, [out.data.buffer]);
        } else {
          const sp: ServerParams = {
            mode: p.mode as ServerParams['mode'], scale: p.scale, denoise: p.mode === 'illustration' ? p.denoise : 'none',
            device: p.device as ServerParams['device'], tile: 0, model: p.model,
          };
          const r = await callRestore(prep.png, sp, {
            signal: ac.signal,
            onProgress: (j: JobStatus) => {
              if (!alive()) return;
              const d = devLabel(j.device);
              if (j.state === 'queued') setProgress('順番待ち', 0);
              else setProgress(`AI 処理中 ${Math.round(j.progress * 100)}%${d ? `（${d}）` : ''}`, j.progress);
            },
          });
          if (!alive()) return; // 中止・片付けの discard は abort() が送っている（ここで送ると、すぐ始めた次の実行の準備を消す）
          engine = r.job.engine ?? '';
          model = r.job.model ?? '';
          device = r.job.device ?? 'gpu';
          tile = r.job.tile;
          await rpc<'aiSet'>({ type: 'setAiPng', png: r.png });
        }
        if (!alive()) return; // 中止・片付けの discard は abort() が送っている（ここで送ると、すぐ始めた次の実行の準備を消す）
        setProgress('仕上げ中', 1);
        f = await rpc<'finished'>({ type: 'finish', finish: { ...snap }, target: 'pending' });
        info = { engine, model, device, tile, seconds: (performance.now() - t0) / 1000 };
      }
      if (!alive()) return; // 中止・片付けの discard は abort() が送っている（ここで送ると、すぐ始めた次の実行の準備を消す）
      // 受け取る。worker の確定と画面の更新は同じ tick で行う（間に中止が入らない）
      post({ type: 'commit', kind });
      setResult(f, p, info, snap);
    } catch (e) {
      if (my !== serial) return; // 中止・片付け済み（abort() が discard を送っている）
      if (p.mode !== 'pixel') post({ type: 'discard' }); // 失敗: 前の結果はそのまま残す（worker の中身も）
      const { code, message } = describe(e);
      if (code === 'canceled') return;
      if (code === 'gpu_busy') {
        gpuFailed = isGpuOnlyMode(p.mode); // 理由と「Real-CUGAN（CPU）で復元する」を出す
        host.toast(isGpuOnlyMode(p.mode) ? `${GPU_SHORTFALL_REASON}。「${CUGAN_BUTTON}」で続けられます` : `復元に失敗しました: ${message}`, 'error', 8000);
      } else {
        if (code === 'unreachable') {
          hl = null;
          healthChecked = true;
        }
        host.toast(code === 'too_large' ? message : `復元に失敗しました: ${message}`, 'error', 7000);
      }
    } finally {
      if (my === serial) {
        running = null;
        host.progress(null);
        render();
        if (finishStale()) scheduleFinish(); // 失敗したときも、実行中に動かした分を前の結果に掛ける
      }
    }
  }
  /** 見えている結果の仕上げが、今のつまみと合っていないか（実行中に動かした分は scheduleFinish が見送っている）。 */
  const finishStale = () => !disposed && !!current?.refinable && finishChanged(current.res.finish, fin);

  function abort(): void {
    if (!running) return;
    running.abort();
    running = null;
    serial++;
    post({ type: 'discard' }); // 実行中の準備だけ捨てる。前の結果は残る
    host.progress(null);
    render();
    if (finishStale()) scheduleFinish();
  }

  // ---- 仕上げの掛け直し -----------------------------------------------------------------------
  function scheduleFinish(): void {
    if (!current || running || !current.refinable) return;
    clearTimeout(finishTimer);
    finishTimer = window.setTimeout(() => {
      finishDirty = true;
      void pump();
    }, FINISH_DEBOUNCE_MS);
  }
  async function pump(): Promise<void> {
    if (finishBusy) return;
    finishBusy = true;
    try {
      while (finishDirty && current?.refinable && !running && !disposed) {
        finishDirty = false;
        const my = serial;
        const base = current.res;
        const snap: FinishParams = { ...fin };
        try {
          const f = await rpc<'finished'>({ type: 'finish', finish: snap });
          if (my !== serial || running) break;
          setResult(f, base.params, base.info, snap);
        } catch (e) {
          host.toast(`仕上げに失敗しました: ${describe(e).message}`, 'error', 6000);
          break;
        }
      }
    } finally {
      finishBusy = false;
    }
  }

  // ---- 適用 -----------------------------------------------------------------------------------
  function save(): void {
    if (!current) return;
    const name = (orig()?.name ?? 'image').replace(/\.[^.]+$/, '');
    host.save(current.png, `${name}-restore-${current.res.params.scale}x.png`);
  }
  /** 「元に戻す」を押した結果。次の画面へは勝手に持っていかない。 */
  let declined: RestoreResult | null = null;
  function doApply(): boolean {
    if (!current || applied === current.res) return false;
    applied = current.res;
    declined = null;
    host.apply(current.res);
    render();
    return true;
  }
  function doRevert(): boolean {
    if (!applied) return false;
    declined = applied;
    applied = null;
    host.apply(null);
    render();
    return true;
  }

  // ---- 操作 -----------------------------------------------------------------------------------
  const onSeg = (btns: HTMLButtonElement[], key: string, fn: (v: string) => void) => (e: Event) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b || b.disabled || !btns.includes(b)) return;
    fn(b.dataset[key]!);
  };
  el.modes.addEventListener('click', onSeg(modeBtns, 'mode', (v) => {
    params.mode = v as RestoreMode;
    gpuFailed = false;
    params.model = null;
    if (params.mode === 'illustration') params.denoise = 'conservative';
    else if (params.mode !== 'pixel') params.denoise = 'none';
    if (params.mode === 'pixel' && !PIXEL_SCALES.includes(params.scale)) params.scale = 4;
    if (wanted) wanted = pickWhileDown(wanted, params, 'mode');
    render();
  }));
  el.scale.addEventListener('click', onSeg(scaleBtns, 'scale', (v) => { params.scale = Number(v); if (wanted) wanted = pickWhileDown(wanted, params, 'scale'); render(); }));
  el.denoise.addEventListener('click', onSeg(denoiseBtns, 'denoise', (v) => { params.denoise = v as Denoise; if (wanted) wanted = pickWhileDown(wanted, params, 'denoise'); render(); }));
  el.device.addEventListener('click', onSeg(deviceBtns, 'device', (v) => {
    params.device = v as Device;
    gpuFailed = false;
    wanted = null; // 自分で選んだので、戻っても変えない
    if (params.device === 'browser' && params.mode === 'illustration' && !usesLocalDenoise()) params.denoise = 'none';
    render();
  }));
  el.model.addEventListener('change', () => { params.model = el.model.value || null; render(); });
  el.strength.addEventListener('input', () => { fin.strength = Number(el.strength.value) / 100; render(); scheduleFinish(); });
  el.sharpen.addEventListener('input', () => { fin.sharpen = Number(el.sharpen.value) / 100; render(); scheduleFinish(); });
  el.lock.addEventListener('change', () => { fin.colorLock = el.lock.checked; render(); scheduleFinish(); });

  root.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'go': if (running) abort(); else void run(); break;
      case 'cugan': { const alt = cuganCpuParams(hl, params); if (alt && !running) void run(alt); break; }
      case 'reconnect': askAi(); void checkHealth(true); break;
      case 'use': doApply(); break;
      case 'revert': doRevert(); break;
      case 'save': save(); break;
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const t = e.target as HTMLElement;
    if (t.closest('button, summary, select, a')) return;
    if (!running && !el.go.disabled && !el.body.hidden) { e.preventDefault(); void run(); }
  });
  // Esc は、実行中で、吹き出し・ダイアログ・「?」が開いておらず、ほかの処理が使っていないときだけ中止にする。
  const otherEscOwner = () => !!pop || !!document.querySelector('dialog[open], .about-pop:not([hidden]), .help-wrap.open');
  const onDocKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !running || !active || e.defaultPrevented || otherEscOwner()) return;
    e.preventDefault();
    abort();
  };
  document.addEventListener('keydown', onDocKey);

  render();
  void checkHealth(); // 作られた時に 1 回だけ。下の状態欄のチップはどのワークスペースでも出す

  return {
    settings: () => ({ params: { ...params }, finish: { ...fin } }),
    apply(v) {
      if (running || disposed) return false;
      const finishWas = { ...fin };
      params = { ...v.params };
      Object.assign(fin, v.finish);
      wanted = null;
      render();
      if (finishChanged(finishWas, fin)) scheduleFinish();
      return true;
    },
    originalChanged() {
      abort();
      serial++;
      clearTimeout(finishTimer);
      finishDirty = false;
      clearResult();
      if (worker) void rpc<'dropped'>({ type: 'drop' }).catch(() => {});
      render();
    },
    setActive(on) {
      active = on;
      if (on) startPolling(); else { stopPolling(); closePop(); }
    },
    applied: () => applied,
    ready: () => !!orig() && current !== null && current.res !== declined,
    saveNow() { if (!current) return false; save(); return true; },
    setApplied(on) {
      return on ? doApply() : doRevert();
    },
    async adopt(res) {
      const my = serial;
      const [png, heat] = await Promise.all([encodePng(res.image), encodePng(res.heatmap)]);
      const o = orig();
      if (disposed || my !== serial || !o) return;
      const prev = current;
      current = { refinable: false, res, png, url: URL.createObjectURL(png), heatUrl: URL.createObjectURL(heat) };
      applied = res;
      host.showPreview({ url: current.url, width: res.image.width, height: res.image.height, scale: res.image.width / o.image.width, heatmapUrl: current.heatUrl, label: restoreLabel(res.params), result: res });
      revoke(prev);
      render();
    },
    dispose() {
      disposed = true;
      serial++; // 走っている実行・仕上げの返事は捨てる（片付けたあとにプレビューや URL を出さない）
      running?.abort();
      running = null;
      stopPolling();
      closePop();
      clearTimeout(finishTimer);
      revoke(current);
      current = null;
      applied = null;
      worker?.terminate();
      worker = null;
      waiting.clear();
      document.removeEventListener('keydown', onDocKey);
      host.statusChip?.removeEventListener('click', onChip);
      host.showPreview(null);
      host.progress(null);
    },
  };
}
