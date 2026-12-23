// ① の「手描きのコマから動かす（中割り）」（docs/assetmaker/top3-contract.md §3）。キャラクターが無くても使える。
// キーのコマ（PNG）を選ぶ → AI サーバ（RIFE）で中割り → 見て確かめる → GIF・APNG・連番・MP4・WebM で書き出す。
import { AiJobError, featureReasonText, featureStatus, runAiJob } from '../ai/job-client.ts';
import { isPairWorkflow, listComfyWorkflows } from '../ai/comfy-client.ts';
import type { ComfyWorkflow } from '../ai/comfy-client.ts';
import { canvasCodec } from '../layers/ai.ts';
import { noteAi, toolName } from '../delivery/ai-log.ts';
import { aiBaseUrl, askAi } from '../restore/client.ts';
import type { RGBAImage } from '../core/types.ts';
import { webCodecsVideo } from './export/video.ts';
import { mimeOf } from './ui-export-model.ts';
import {
  BETWEEN_CHOICES, KEY_FPS_CHOICES, KEY_KINDS, MAX_OUT, checkKeys, exportKeyFrames, joinSegments, joinedCount, naturalSort, outCount, splitGrid,
} from './ui-keys-model.ts';
import type { KeyExportKind } from './ui-keys-model.ts';
import { CHEV, esc, helpSpan, mountHelps } from './ui-a-kit.ts';
import type { RigSectionCtx } from './ui-types.ts';

export interface KeysPanel { el: HTMLElement; dispose(): void }

const KEYS_HELP = '手で描いたキーのコマ（同じ大きさの PNG）を選ぶと、あいだのコマを AI（RIFE）が作ります。中割りを「なし」にすれば、キーだけで書き出せます';

export function mountKeys(ctx: RigSectionCtx): KeysPanel {
  const el = document.createElement('details');
  el.className = 'ra-details ra-keys';
  el.innerHTML = `
    <summary><span>手描きのコマから動かす（中割り）</span>${CHEV}</summary>
    <div class="ra-details-body">
      <p class="ra-note">キーのコマを選んで、あいだを AI で埋めます${helpSpan(KEYS_HELP, '手描きのコマ')}</p>
      <div class="ra-saverow">
        <button type="button" class="btn btn-secondary btn-sm" data-a="pick">キーのコマを選ぶ…</button>
        <span class="ra-note" data-r="info"></span>
      </div>
      <div class="ra-keys-strip" data-r="thumbs" aria-label="キーのコマ"></div>
      <label class="ra-keys-row" data-r="methodrow" hidden>作り方
        <select class="ra-input" data-r="method"><option value="rife">RIFE（この PC）</option></select>
      </label>
      <label class="ra-keys-row" data-r="betweenrow">あいだに作る数
        <select class="ra-input" data-r="between">${BETWEEN_CHOICES.map((n) => `<option value="${n}">${n === 0 ? 'なし（キーだけ）' : `${n} 枚`}</option>`).join('')}</select>
      </label>
      <div class="ra-saverow">
        <button type="button" class="btn btn-primary btn-sm" data-a="make">中割りを作る</button>
        <span class="ra-note" data-r="count"></span>
      </div>
      <canvas class="ra-keys-preview" data-r="preview" width="1" height="1" hidden aria-label="できたコマの再生"></canvas>
      <div class="ra-keys-row" data-r="outrow" hidden>
        <label>コマ／秒 <select class="ra-input" data-r="fps">${KEY_FPS_CHOICES.map((n) => `<option value="${n}"${n === 12 ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label><input type="checkbox" data-r="loop" checked /> 繰り返す</label>
        <select class="ra-input" data-r="kind" aria-label="書き出す種類">${KEY_KINDS.map((k) => `<option value="${k.kind}">${esc(k.name)}</option>`).join('')}</select>
        <button type="button" class="btn btn-secondary btn-sm" data-a="save">書き出す</button>
      </div>
      <p class="ra-note" data-r="msg" hidden></p>
    </div>`;
  mountHelps(el, 'rak');
  const q = <T extends HTMLElement>(s: string): T => el.querySelector<T>(s)!;
  const info = q('[data-r="info"]');
  const thumbs = q('[data-r="thumbs"]');
  const between = q<HTMLSelectElement>('[data-r="between"]');
  const methodRow = q('[data-r="methodrow"]');
  const methodEl = q<HTMLSelectElement>('[data-r="method"]');
  const betweenRow = q('[data-r="betweenrow"]');
  const countEl = q('[data-r="count"]');
  const preview = q<HTMLCanvasElement>('[data-r="preview"]');
  const outRow = q('[data-r="outrow"]');
  const fpsEl = q<HTMLSelectElement>('[data-r="fps"]');
  const loopEl = q<HTMLInputElement>('[data-r="loop"]');
  const kindEl = q<HTMLSelectElement>('[data-r="kind"]');
  const msgEl = q('[data-r="msg"]');
  const pickBtn = q<HTMLButtonElement>('[data-a="pick"]');
  const makeBtn = q<HTMLButtonElement>('[data-a="make"]');
  const saveBtn = q<HTMLButtonElement>('[data-a="save"]');

  let keys: RGBAImage[] = [];
  let keyName = 'keys';
  let frames: RGBAImage[] = [];
  let busy = false;
  let alive = true;
  let timer = 0;
  let ctl: AbortController | null = null;
  let comfyFlows: ComfyWorkflow[] = [];
  let comfyLoaded = false;
  const comfyPick = (): ComfyWorkflow | null => comfyFlows.find((w) => `comfy:${w.id}` === methodEl.value) ?? null;

  const say = (t: string): void => { msgEl.textContent = t; msgEl.hidden = !t; };
  function paint(): void {
    const n = keys.length;
    const b = Number(between.value) || 0;
    const reason = n ? checkKeys(keys) : null;
    info.textContent = n ? `${n} 枚・${keys[0].width}×${keys[0].height} px` : 'まだ選んでいません';
    const wf = comfyPick();
    betweenRow.hidden = !!wf;
    const total = n >= 2 && !wf ? outCount(n, b) : 0;
    countEl.textContent = reason ?? (wf && n >= 2 ? `ComfyUI で ${n - 1} 組を作ります（コマの数はワークフロー次第）` : total ? `できるコマ ${total} 枚` : '');
    makeBtn.disabled = busy || n < 2 || !!reason || total > MAX_OUT;
    methodEl.disabled = busy;
    if (total > MAX_OUT) countEl.textContent = `できるコマが ${MAX_OUT} 枚を超えます（${total} 枚）。あいだの数を減らしてください`;
    pickBtn.disabled = busy;
    saveBtn.disabled = busy || frames.length === 0;
    outRow.hidden = frames.length === 0;
  }

  function thumb(img: RGBAImage): HTMLCanvasElement {
    const s = 48 / Math.max(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * s));
    c.height = Math.max(1, Math.round(img.height * s));
    const src = document.createElement('canvas');
    src.width = img.width; src.height = img.height;
    src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  function play(): void {
    window.clearInterval(timer);
    if (frames.length === 0) { preview.hidden = true; return; }
    const { width: w, height: h } = frames[0];
    const s = Math.min(1, 240 / Math.max(w, h));
    preview.width = Math.max(1, Math.round(w * s));
    preview.height = Math.max(1, Math.round(h * s));
    preview.hidden = false;
    const g = preview.getContext('2d')!;
    const cells = frames.map((f) => {
      const c = document.createElement('canvas');
      c.width = f.width; c.height = f.height;
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
      return c;
    });
    let k = 0;
    const draw = (): void => {
      g.clearRect(0, 0, preview.width, preview.height);
      g.drawImage(cells[k], 0, 0, preview.width, preview.height);
      k = (k + 1) % cells.length;
    };
    draw();
    timer = window.setInterval(draw, 1000 / (Number(fpsEl.value) || 12));
  }

  async function pick(): Promise<void> {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.png,image/png';
    input.multiple = true;
    const files = await new Promise<File[]>((res) => {
      input.addEventListener('change', () => res([...(input.files ?? [])]), { once: true });
      input.addEventListener('cancel', () => res([]), { once: true });
      input.click();
    });
    if (!files.length || !alive) return;
    busy = true; paint(); say('');
    try {
      const sorted = naturalSort(files);
      const imgs: RGBAImage[] = [];
      for (const f of sorted) {
        if (f.size > 64 * 1024 * 1024) throw new Error(`${f.name} が大きすぎます（64MB まで）`);
        imgs.push(await ctx.png.decode(new Uint8Array(await f.arrayBuffer())));
      }
      keys = imgs;
      keyName = sorted[0].name.replace(/\.[^.]+$/, '').replace(/[_-]?\d+$/, '') || 'keys';
      frames = [];
      play();
      thumbs.replaceChildren(...keys.map(thumb));
      const reason = checkKeys(keys);
      if (reason) say(reason);
    } catch (e) {
      say(e instanceof Error ? e.message : 'コマを読めませんでした');
    } finally {
      busy = false;
      if (alive) paint();
    }
  }

  async function loadComfy(): Promise<void> {
    if (comfyLoaded) return;
    comfyLoaded = true;
    const r = await listComfyWorkflows({ baseUrl: aiBaseUrl() });
    if (!alive) return;
    comfyFlows = r.available ? r.workflows.filter(isPairWorkflow) : [];
    for (const w of comfyFlows) {
      const o = document.createElement('option');
      o.value = `comfy:${w.id}`;
      o.textContent = `ComfyUI: ${w.name}`;
      if (w.note) o.title = w.note;
      methodEl.append(o);
    }
    methodRow.hidden = comfyFlows.length === 0;     // 置いたワークフローが無ければ今までどおり（RIFE だけ）
    paint();
  }

  async function makeComfy(wf: ComfyWorkflow): Promise<void> {
    busy = true; paint();
    ctl = new AbortController();
    const signal = ctl.signal;
    const base = aiBaseUrl();
    const pairs = keys.length - 1;
    try {
      const segs: RGBAImage[][] = [];
      for (let i = 0; i < pairs; i++) {
        const text = `ComfyUI で中割りを作っています（${i + 1} / ${pairs} 組）`;
        ctx.setBusy({ text, ratio: i / pairs, cancel: () => ctl?.abort() });
        const form = new FormData();
        form.append('image', new Blob([await ctx.png.encode(keys[i]) as BlobPart], { type: 'image/png' }), `key-${i}.png`);
        form.append('image2', new Blob([await ctx.png.encode(keys[i + 1]) as BlobPart], { type: 'image/png' }), `key-${i + 1}.png`);
        form.append('params', JSON.stringify({ workflow: wf.id, seed: i }));
        const r = await runAiJob('/api/comfy/run', form, {
          baseUrl: base, signal, timeoutMs: 30 * 60_000,
          onProgress: (t, f) => ctx.setBusy({ text: `${text}・${t}`, ratio: (i + (f ?? 0)) / pairs, cancel: () => ctl?.abort() }),
        });
        const n = Number(r.info.frames), w = Number(r.info.w), h = Number(r.info.h), cols = Number(r.info.cols);
        if (!(n > 0 && w > 0 && h > 0 && cols > 0)) throw new Error('ComfyUI の結果の情報が読めません');
        // 最初の組のコマ数で、全部つないだ数が分かる。上限を超えるなら、残りの組を GPU で回す前に止める
        const total = joinedCount(keys.length, n, wf.includesEnds);
        if (i === 0 && total > MAX_OUT) throw new Error(`できるコマが ${MAX_OUT} 枚を超えます（1 組 ${n} コマ × ${pairs} 組で ${total} 枚）。キーを減らしてください`);
        segs.push(splitGrid(await canvasCodec.decode(r.blob), n, w, h, cols));
      }
      const all = joinSegments(keys, segs, wf.includesEnds);
      if (all.length > MAX_OUT) throw new Error(`できたコマが ${MAX_OUT} 枚を超えました（${all.length} 枚）`);
      frames = all;
      noteAi({ step: '中割り', tool: toolName('comfyui'), model: wf.name, scope: 'rig' });
      play();
      const sz = frames[0].width !== keys[0].width || frames[0].height !== keys[0].height ? `（大きさは ComfyUI の出力の ${frames[0].width}×${frames[0].height} px）` : '';
      say(`${frames.length} コマできました${sz}`);
    } catch (e) {
      if (e instanceof AiJobError && e.code === 'cancelled') ctx.toast('中止しました');
      else say(`ComfyUI で作れませんでした（${e instanceof Error ? e.message : String(e)}）`);
    } finally {
      ctl = null;
      ctx.setBusy(null);
      busy = false;
      if (alive) paint();
    }
  }

  async function make(): Promise<void> {
    if (busy || checkKeys(keys)) return;
    say('');
    const wf = comfyPick();
    if (wf) { await makeComfy(wf); return; }
    const b = Number(between.value) || 0;
    if (b === 0) { frames = keys.slice(); play(); paint(); say(`${frames.length} コマ（中割りなし）`); return; }
    const base = aiBaseUrl();
    busy = true; paint();      // await の前に立てる（状態を調べている間の二重押しで 2 本走らせない・キーを選び直させない）
    askAi(); // 押して始めた操作。公開ページでは案内が出る
    const st = await featureStatus(base, 'interpolate'); // 投げない（届かない時も available: false）
    if (!st.available) say(featureReasonText('interpolate', st.reason));
    if (!st.available || !alive) { busy = false; if (alive) paint(); return; }
    ctl = new AbortController();
    const signal = ctl.signal;
    ctx.setBusy({ text: '中割りを作っています', cancel: () => ctl?.abort() });
    try {
      const form = new FormData();
      for (let i = 0; i < keys.length; i++) {
        const bytes = await ctx.png.encode(keys[i]);
        form.append('frames', new Blob([bytes as BlobPart], { type: 'image/png' }), `key-${i}.png`);
      }
      form.append('params', JSON.stringify({ between: b, device: 'auto' }));
      const r = await runAiJob('/api/interpolate', form, {
        baseUrl: base, signal,
        onProgress: (t, f) => ctx.setBusy({ text: `中割りを作っています（${t}）`, ratio: f, cancel: () => ctl?.abort() }),
      });
      const n = Number(r.info.frames), w = Number(r.info.w), h = Number(r.info.h), cols = Number(r.info.cols);
      if (!(n > 0 && w > 0 && h > 0 && cols > 0)) throw new Error('中割りの結果の情報が読めません');
      const sheet = await canvasCodec.decode(r.blob);   // 大きい格子でも読める（ブラウザの画像の読み込み）
      frames = splitGrid(sheet, n, w, h, cols);
      noteAi({ step: '中割り', tool: toolName('rife'), model: typeof r.info.model === 'string' ? r.info.model : '', scope: 'rig' });
      play();
      say(`${frames.length} コマできました${r.info.device === 'cpu' ? '（GPU が空いていなかったので CPU で作りました）' : ''}`);
    } catch (e) {
      if (e instanceof AiJobError && e.code === 'cancelled') ctx.toast('中止しました');
      else say(`中割りを作れませんでした（${e instanceof Error ? e.message : String(e)}）`);
    } finally {
      ctl = null;
      ctx.setBusy(null);
      busy = false;
      if (alive) paint();
    }
  }

  async function save(): Promise<void> {
    if (busy || frames.length === 0) return;
    busy = true; paint();
    ctx.setBusy({ text: '書き出しています' });
    try {
      const r = await exportKeyFrames(frames, {
        kind: kindEl.value as KeyExportKind, fps: Number(fpsEl.value) || 12, loop: loopEl.checked, name: keyName, png: ctx.png, video: webCodecsVideo,
      });
      for (const f of r.files) ctx.save(new Blob([f.data as BlobPart], { type: mimeOf(f.name) }), f.name);
      if (r.files[0]) ctx.toast(`${r.files[0].name} を保存しました`);
      for (const n of r.notes) ctx.toast(n);
    } catch (e) {
      say(`書き出せませんでした（${e instanceof Error ? e.message : String(e)}）`);
    } finally {
      ctx.setBusy(null);
      busy = false;
      if (alive) paint();
    }
  }

  pickBtn.addEventListener('click', () => { void pick(); });
  makeBtn.addEventListener('click', () => { void make(); });
  saveBtn.addEventListener('click', () => { void save(); });
  between.addEventListener('change', paint);
  methodEl.addEventListener('change', paint);
  el.addEventListener('toggle', () => { if (el.open) void loadComfy(); });
  fpsEl.addEventListener('change', play);
  between.value = '3';
  paint();

  return {
    el,
    dispose() {
      alive = false;
      window.clearInterval(timer);
      ctl?.abort();
      el.remove();
    },
  };
}
