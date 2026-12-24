// ③ の「目と口の差分を AI で作る」。絵の AI（ComfyUI）に、塗った所だけを描き直してもらい、できた絵をバリエーションに足す。
// 計算は variant.ts、文は ui-variant-model.ts。ここは画面と通信だけ。docs/assetmaker/face-contract.md §9。
import './rig-face.css';
import { AiJobError, runAiJob } from '../../ai/job-client.ts';
import { FACE_WORKFLOW, faceAiStatus } from '../../ai/comfy-client.ts';
import type { FaceAiStatus } from '../../ai/comfy-client.ts';
import type { RGBAImage } from '../../core/types.ts';
import { canvasCodec } from '../../layers/ai.ts';
import { noteAi, toolName } from '../../delivery/ai-log.ts';
import { aiBaseUrl } from '../../restore/client.ts';
import { setActive } from '../character.ts';
import { renderFrame } from '../raster.ts';
import { solve } from '../skeleton.ts';
import type { RigCharacter } from '../types.ts';
import { CHEV } from '../ui-a-kit.ts';
import { splitGrid } from '../ui-keys-model.ts';
import { h, help, nextId, rangeEl, segEl } from '../ui-motion-dom.ts';
import type { RigSectionCtx } from '../ui-types.ts';
import { COMFY_DOWNLOAD, VARIANT_HELP, addedNames, guideOf, joinPrompt, pickModel, seedOf, strengthText } from './ui-variant-model.ts';
import { MASK_SIZE, VARIANT_KINDS, addParts, aiSize, cutVariant, defaultMask, kindOf, maskEmpty, maskImage, paintMask, planImage, planVariant } from './variant.ts';
import type { CutPart, VariantKind, VariantPlan } from './variant.ts';

const LS_MODEL = 'assetmaker.rig.faceModel';
const PREVIEW = 288;
const readLs = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const writeLs = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* 覚えられなくても使える */ } };
const put = (cv: HTMLCanvasElement, im: RGBAImage): void => {
  cv.width = im.width; cv.height = im.height;
  cv.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(im.data), im.width, im.height), 0, 0);
};

export function mountVariantAi(ctx: RigSectionCtx): { el: HTMLElement; render(): void; dispose(): void } {
  const { store } = ctx;
  const el = h('details', 'ra-details rv-root');
  const sum = h('summary');
  sum.append(h('span', undefined, '目と口の差分を AI で作る'));
  sum.insertAdjacentHTML('beforeend', CHEV);
  const body = h('div', 'ra-details-body');
  el.append(sum, body);

  let status: FaceAiStatus | null = null;
  let kind: VariantKind = 'eyesClosed';
  let plan: VariantPlan | null = null;
  let why: string | null = null;          // 作れない理由（パーツが無いなど）
  let mask: Uint8Array = new Uint8Array(MASK_SIZE * MASK_SIZE);
  let sources: unknown[] = [];
  let made: { parts: CutPart[]; plan: VariantPlan } | null = null;
  let busy = false; let alive = true; let ctl: AbortController | null = null;
  let strength = kindOf(kind).strength;
  let add = true; let brush = 22;

  // ---- 案内（使えない時）----
  const lead = h('p', 'ra-note', '塗った所だけを、絵の AI に描き直してもらいます');
  lead.append(' ', help(VARIANT_HELP, '目と口の差分'));
  const guide = h('div', 'rv-guide'); guide.setAttribute('role', 'status');
  const again = (): HTMLButtonElement => { const b = h('button', 'btn btn-secondary btn-sm', 'もう一度調べる'); b.type = 'button'; b.dataset.a = 'again'; b.addEventListener('click', () => void look()); return b; };

  // ---- 作る ----
  const work = h('div', 'rv-work');
  const kinds = h('div', 'rf-chips'); kinds.setAttribute('role', 'group'); kinds.setAttribute('aria-label', '作る差分');
  for (const k of VARIANT_KINDS) {
    const b = h('button', 'rf-chip', k.label); b.type = 'button'; b.dataset.kind = k.id;
    b.addEventListener('click', () => { if (busy || kind === k.id) return; kind = k.id; strength = k.strength; made = null; say(''); replan(true); paint(); });
    kinds.append(b);
  }
  const whyEl = h('p', 'ra-note');
  const cv = h('canvas', 'rv-paint'); cv.width = MASK_SIZE; cv.height = MASK_SIZE;
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', '描き直す所。色の付いた所だけが変わります');
  const tool = segEl('筆', [{ v: 'add', t: '塗る' }, { v: 'erase', t: '消す' }], (v) => { add = v === 'add'; tool.set(v); });
  tool.set('add');
  const size = rangeEl('筆の太さ', 6, 60, 2, (v) => `${v}`, (v) => { brush = v; }); size.set(brush);
  const reset = h('button', 'btn btn-ghost btn-sm', '塗りをはじめに戻す'); reset.type = 'button';
  reset.addEventListener('click', () => { if (plan) { mask = defaultMask(plan); drawMask(); paint(); } });
  const tools = h('div', 'rv-tools'); tools.append(tool.el, reset);
  const canvasNote = h('p', 'ra-note', '色の付いた所だけが変わります。まつ毛や口が入りきらないときは、塗り足してください');

  const model = h('select', 'ra-sel'); model.id = nextId('rv-m');
  model.addEventListener('change', () => { writeLs(LS_MODEL, model.value); paint(); });
  const modelRow = h('label', 'rv-row', '絵のモデル'); modelRow.append(model);
  const licence = h('p', 'ra-note', '仕事の絵に使うときは、商用で使えるモデルかを、配布元で確かめてください');
  const force = rangeEl('描き直しの強さ', 0.3, 1, 0.05, strengthText, (v) => { strength = v; });
  const words = h('input', 'ra-input'); words.type = 'text'; words.maxLength = 300; words.placeholder = '例: thick eyelashes, red eyes';
  const wordsField = h('label', 'rv-row', '足す言葉（英語・なくてもよい）'); wordsField.append(words);
  const make = h('button', 'btn btn-primary btn-sm', '差分を作る'); make.type = 'button'; make.dataset.a = 'make';
  make.addEventListener('click', () => void run());
  const msg = h('p', 'ra-note rv-msg'); msg.setAttribute('role', 'status');
  const say = (t: string): void => { msg.textContent = t; msg.hidden = !t; };

  /** できた差分を作ったモデル（申告の記録に書く）。 */
  let madeWith = '';
  const result = h('div', 'rv-result');
  const before = h('canvas'); const after = h('canvas');
  before.setAttribute('role', 'img'); before.setAttribute('aria-label', '今の顔');
  after.setAttribute('role', 'img'); after.setAttribute('aria-label', 'できた差分を当てた顔');
  const fig = (c: HTMLCanvasElement, t: string): HTMLElement => { const f = h('figure'); f.append(c, h('figcaption', undefined, t)); return f; };
  const pair = h('div', 'rv-pair'); pair.append(fig(before, '今'), fig(after, 'できた差分'));
  const use = h('button', 'btn btn-primary btn-sm', 'この差分を使う'); use.type = 'button'; use.dataset.a = 'use';
  const retry = h('button', 'btn btn-secondary btn-sm', '別の案を作る'); retry.type = 'button'; retry.dataset.a = 'retry';
  retry.addEventListener('click', () => void run());
  use.addEventListener('click', () => {
    const c = store.character;
    if (!c || !made || busy) return;
    const k = made.plan.kind; const { parts } = made; const next = addParts(c, made.plan, parts);
    if (next === c) { ctx.toast('バリエーションの数がいっぱいで入りません。使っていない物を消してください', 'error'); return; }
    noteAi({ step: `目と口の差分（${k.label}）`, tool: toolName('comfyui'), model: madeWith, scope: 'rig' });
    made = null;
    store.commit(next, `${k.label}を足す`);
    say(`${addedNames(next, parts)}を足しました。${k.id === 'eyesClosed' ? 'まばたきと、まぶたを閉じた時に使います' : k.id === 'mouthOpen' || k.id === 'mouthClosed' ? '口パクが使います' : '下の「バリエーション」で選ぶと出ます'}`);
    paint();
  });
  const useRow = h('div', 'ra-saverow'); useRow.append(use, retry);
  result.append(pair, useRow);
  work.append(kinds, whyEl, cv, canvasNote, tools, size.el, modelRow, licence, force.el, wordsField, make, result, msg);
  body.append(lead, guide, work);

  // ---- 絵 ----
  let base: ImageData | null = null;
  function drawMask(): void {
    const g = cv.getContext('2d');
    if (!g || !base) return;
    const d = new Uint8ClampedArray(base.data);
    for (let i = 0; i < mask.length; i++) if (mask[i]) { const o = i * 4; d[o] = d[o] * 0.55 + 79 * 0.45; d[o + 1] = d[o + 1] * 0.55 + 70 * 0.45; d[o + 2] = d[o + 2] * 0.55 + 229 * 0.45; }
    g.putImageData(new ImageData(d, MASK_SIZE, MASK_SIZE), 0, 0);
  }
  /** 下ごしらえの元になる絵。1 つでも替わったら、やり直す。 */
  const SOURCES = ['eyeL', 'eyeR', 'mouth', 'head', 'face', 'nose', 'muzzle', 'jaw', 'browL', 'browR'];
  const sourcesOf = (c: RigCharacter): unknown[] => [kind, store.template, ...SOURCES.map((s) => { const x = c.slots[s]; return x && x.active >= 0 ? x.variants[x.active] : null; })];
  /** 今の絵で下ごしらえし直す。同じ絵のままなら塗りを残す。 */
  function replan(force_ = false): void {
    const c = store.character;
    if (!c) { plan = null; sources = []; return; }
    const now = sourcesOf(c);
    if (!force_ && now.length === sources.length && now.every((x, i) => x === sources[i])) return;
    const p = planVariant(c, store.template, kind);
    sources = now; made = null;
    if (typeof p === 'string') { plan = null; why = p; return; }
    plan = p; why = null; mask = defaultMask(p);
    const im = planImage(p, MASK_SIZE);
    base = new ImageData(new Uint8ClampedArray(im.data), im.width, im.height);
    drawMask();
  }
  function showResult(): void {
    const c = store.character;
    if (!made || !c) return;
    const p = made.plan; const scale = PREVIEW / p.region.w; const { face: _f, ...still } = c;
    const shot = (x: RigCharacter): RGBAImage => renderFrame(solve(x, store.template, null).items, p.region, { scale, background: [255, 255, 255] });
    let next: RigCharacter = addParts(still, p, made.parts);
    for (const part of made.parts) next = setActive(next, part.slot, next.slots[part.slot].variants.findIndex((v) => v.image === part.image));
    put(before, shot(still)); put(after, shot(next));
  }

  // ---- 筆 ----
  let grab: number | null = null; let last: [number, number] | null = null;
  const at = (e: PointerEvent): [number, number] => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * MASK_SIZE, ((e.clientY - r.top) / r.height) * MASK_SIZE]; };
  const stroke = (e: PointerEvent): void => {
    const p = at(e); const from = last ?? p; const n = Math.max(1, Math.ceil(Math.hypot(p[0] - from[0], p[1] - from[1]) / Math.max(1, brush / 3)));
    for (let i = 1; i <= n; i++) paintMask(mask, from[0] + ((p[0] - from[0]) * i) / n, from[1] + ((p[1] - from[1]) * i) / n, brush / 2, add);
    last = p; drawMask();
  };
  cv.addEventListener('pointerdown', (e) => { if (!plan || busy || e.button !== 0 || grab !== null) return; grab = e.pointerId; cv.setPointerCapture(e.pointerId); e.preventDefault(); last = null; stroke(e); });
  cv.addEventListener('pointermove', (e) => { if (e.pointerId === grab) stroke(e); });
  const up = (e: PointerEvent): void => { if (e.pointerId !== grab) return; grab = null; last = null; paint(); };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);

  // ---- 状態 ----
  function paint(): void {
    for (const b of kinds.querySelectorAll<HTMLButtonElement>('button')) { b.setAttribute('aria-pressed', String(b.dataset.kind === kind)); b.disabled = busy; }
    const ready = status?.state === 'ready';
    const g = status ? guideOf(status) : null;
    guide.hidden = ready;
    guide.replaceChildren();
    if (!status) guide.append(h('p', 'ra-note', 'ComfyUI を調べています…'));
    else if (g) {
      guide.dataset.state = status.state;
      const ol = h('ol');
      for (const s of g.steps) ol.append(h('li', undefined, s));
      guide.append(h('p', 'rv-title', g.title), ol);
      if (g.note) guide.append(h('p', 'ra-note', g.note));
      const row = h('div', 'ra-saverow'); row.append(again());
      if (g.link) { const a = h('a', 'btn btn-ghost btn-sm', 'ComfyUI の配布ページ'); a.href = COMFY_DOWNLOAD; a.target = '_blank'; a.rel = 'noopener'; row.append(a); }
      guide.append(row);
    }
    work.hidden = !ready;
    if (!ready) return;
    whyEl.textContent = why ?? ''; whyEl.hidden = !why;
    for (const x of [cv, canvasNote, tools, size.el, modelRow, licence, force.el, wordsField, make]) x.hidden = !plan;
    force.set(strength);
    model.disabled = busy; words.disabled = busy; reset.disabled = busy;
    make.disabled = busy || !plan || maskEmpty(mask);
    make.hidden = !plan || !!made;
    result.hidden = !made;
    use.disabled = busy; retry.disabled = busy || maskEmpty(mask);
  }
  function fillModels(s: FaceAiStatus): void {
    const own = s.workflows.map((w) => ({ v: `wf:${w.id}`, t: `自分の手順: ${w.name}` })); const cps = s.checkpoints.map((c) => ({ v: c, t: c.replace(/\.(safetensors|ckpt|sft)$/i, '') }));
    const keep = model.value || readLs(LS_MODEL);
    model.replaceChildren(...[...own, ...cps].map((o) => { const x = h('option', undefined, o.t); x.value = o.v; return x; }));
    const pick = own.some((o) => o.v === keep) ? keep : pickModel(s.checkpoints, keep) ?? own[0]?.v ?? null;
    if (pick) model.value = pick;
  }
  let asked = 0;
  async function look(): Promise<void> {
    const n = ++asked; status = null; paint();
    const s = await faceAiStatus({ baseUrl: aiBaseUrl(), signal: AbortSignal.timeout(15_000) });
    if (!alive || n !== asked) return;
    status = s; fillModels(s); replan(); paint();
  }

  async function run(): Promise<void> {
    const p = plan;
    if (!p || busy || maskEmpty(mask)) return;
    busy = true; made = null; say(''); paint();
    const paintAt = mask.slice(); const own = model.value.startsWith('wf:') ? model.value.slice(3) : null;
    ctl = new AbortController(); const { signal } = ctl;
    const text = `${p.kind.label}を作っています`;
    ctx.setBusy({ text, cancel: () => ctl?.abort() });
    try {
      const side = aiSize(own ?? model.value); const form = new FormData();
      const png = async (im: RGBAImage): Promise<Blob> => new Blob([await ctx.png.encode(im) as BlobPart], { type: 'image/png' });
      form.append('image', await png(planImage(p, side)), 'face.png');
      form.append('image2', await png(maskImage(paintAt, side)), 'mask.png');
      form.append('params', JSON.stringify({
        workflow: own ?? FACE_WORKFLOW, prompt: joinPrompt(p.kind.prompt, words.value), negative: p.kind.negative, seed: seedOf(), denoise: strength,
        ...(own ? {} : { checkpoint: model.value }),
      }));
      const r = await runAiJob('/api/comfy/run', form, { baseUrl: aiBaseUrl(), signal, timeoutMs: 20 * 60_000, onProgress: (t, f) => ctx.setBusy({ text: `${text}・${t}`, ratio: f, cancel: () => ctl?.abort() }) });
      const n = Number(r.info.frames), w = Number(r.info.w), hh = Number(r.info.h), cols = Number(r.info.cols);
      if (!(n > 0 && w > 0 && hh > 0 && cols > 0)) throw new Error('ComfyUI の結果の情報が読めません');
      if (Math.abs(w - hh) > 2) throw new Error('ComfyUI の結果が正方形ではありません。手順の出力の大きさを、入れた絵に合わせてください');
      const parts = cutVariant(p, splitGrid(await canvasCodec.decode(r.blob), n, w, hh, cols)[0], paintAt);
      if (!alive) return;
      if (plan !== p) { say('作っている間に絵が変わったので、もう一度作ってください'); return; }
      if (parts.length < p.old.length) say(parts.length ? '片方の目しか描かれませんでした。「別の案を作る」を試してください' : '');
      if (!parts.length) { say('塗った所に何も描かれませんでした。強さを上げるか、もう一度作ってください'); return; }
      made = { parts, plan: p }; madeWith = own ?? model.value;
      showResult();
    } catch (e) {
      if (!alive) return;
      if (e instanceof AiJobError && e.code === 'cancelled') ctx.toast('中止しました');
      else {
        say(`作れませんでした（${e instanceof Error ? e.message : String(e)}）`);
        if (e instanceof AiJobError && e.code === 'ai_unavailable') void look();
      }
    } finally {
      ctl = null; busy = false; ctx.setBusy(null);
      if (alive) paint();
    }
  }

  el.addEventListener('toggle', () => { if (el.open && !busy) void look(); });
  return {
    el,
    render() { if (!el.open || !store.character) return; const was = plan; replan(); if (was !== plan) paint(); },
    dispose() { alive = false; ctl?.abort(); el.remove(); },
  };
}
