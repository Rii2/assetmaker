// 立体感の窓: 絵かキャラからノーマルマップを作り、光を当てて確かめ、つまみで直し、画像として書き出す。11 動画と 07 書き出しから開く。
import './light.css';
import type { RGBAImage } from '../core/types.ts';
import { safeName } from '../rig/export/names.ts';
import { browserPng } from '../rig/png-browser.ts';
import type { RigCharacter, RigTemplate } from '../rig/types.ts';
import { h, rangeEl, segEl, fieldEl } from '../rig/ui-motion-dom.ts';
import { drawLit } from './gl-lit.ts';
import type { ScreenPiece } from './gl-lit.ts';
import { exportCharacterNormals, exportImageNormal, shownParts, wholeFigure } from './export.ts';
import type { GreenAxis } from './export.ts';
import { HEIGHT_MAX_SIDE, imageNormal } from './height.ts';
import { flipGreen, partNormal } from './parts.ts';
import { RELIEF_DEFAULT, RELIEF_LOOKS, cleanRelief } from './types.ts';
import type { FrameLighting, NormalMap, Relief } from './types.ts';

export type ReliefSubject = { kind: 'image'; image: RGBAImage } | { kind: 'character'; character: RigCharacter; template: RigTemplate };
export interface ReliefEditorInput {
  name: string;
  subject: ReliefSubject;
  relief: Relief;
  /** 今使っている、ほかで作ったノーマルマップ。 */
  map?: RGBAImage | null;
  /** 「この立体感を使う」の動き（無ければ、書き出しだけの窓になる）。map: undefined = 変えない・null = 外す。 */
  apply?(r: Relief, map?: { image: RGBAImage; file: File } | null): void;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
type Mode = 'lit' | 'normal' | 'plain';
const QUICK = 420;

export async function readImageFile(f: File): Promise<RGBAImage> {
  const b = await createImageBitmap(f, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = new OffscreenCanvas(b.width, b.height); const g = c.getContext('2d')!; g.drawImage(b, 0, 0); b.close();
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: c.width, height: c.height };
}

export function openReliefEditor(o: ReliefEditorInput): void {
  let r = o.relief; let mode: Mode = 'lit'; let behind = false; let green: GreenAxis = 'gl'; let part = ''; let busy = false;
  let map: RGBAImage | null = o.map ?? null; let mapFile: File | null = null; let mapTouched = false;
  let lamp = { x: 0.22, y: 0.2 }; let quick = false; let settle = 0; let raf = 0;
  const parts = o.subject.kind === 'character' ? shownParts(o.subject.character, o.subject.template) : [];

  const d = h('dialog', 'dialog lt-dialog'); d.setAttribute('aria-label', `立体感とノーマルマップ: ${o.name}`);
  const head = h('div', 'dialog-head'); head.append(h('h2', undefined, `立体感とノーマルマップ: ${o.name}`));
  const body = h('div', 'dialog-body lt-body'); const left = h('div', 'lt-left'); const right = h('div', 'lt-right');
  const canvas = h('canvas', 'lt-canvas'); canvas.tabIndex = 0; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '立体感の見本。矢印キーで光を動かせます');
  const tip = h('p', 'lt-tip', '絵の上でポインターを動かすと、光が付いてきます');
  const modeSeg = segEl('見せ方', [{ v: 'lit', t: '光を当てる' }, { v: 'normal', t: 'ノーマルマップ' }, { v: 'plain', t: 'もとの絵' }], (v) => { mode = v as Mode; sync(); });
  const sideSeg = segEl('光の向き', [{ v: 'front', t: '前から' }, { v: 'back', t: '後ろから' }], (v) => { behind = v === 'back'; sync(); });
  const view = h('div', 'lt-view'); view.append(canvas);
  const tools = h('div', 'lt-tools'); tools.append(modeSeg.el, sideSeg.el);
  left.append(tools, view, tip);

  const looks = h('div', 'lt-chips'); looks.setAttribute('role', 'group'); looks.setAttribute('aria-label', '型');
  const lookBtns = RELIEF_LOOKS.map((l) => { const b = h('button', 'btn btn-secondary btn-sm', l.name); b.type = 'button'; b.title = l.tip; b.addEventListener('click', () => change({ ...l.relief, ...(r.parts ? { parts: r.parts } : {}) }, true)); looks.append(b); return { l, b }; });
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  const SLIDERS: readonly [keyof Omit<Relief, 'parts'>, string, number, string][] = [
    ['strength', '立体の強さ', 2, '0% で平らになります'], ['width', '丸みの幅', 1, '小さいと縁だけ、大きいと全体がふくらみます'], ['lines', '線で分ける', 1, '線で囲まれた所ごとにふくらませます'],
    ['detail', '細かい凹凸', 1, '塗りの濃淡から、毛並みやしわを起こします'], ['smooth', 'なめらかさ', 1, '大きいほど、陰の境目がやわらかくなります'],
  ];
  const sliders = SLIDERS.map(([k, name, max, t]) => { const e = rangeEl(name, 0, max, 0.01, pct, (v) => change({ ...r, [k]: v })); e.el.title = t; return { k, e }; });
  const maker = h('div', 'lt-maker'); maker.append(fieldEl('型', looks).el, ...sliders.map((s) => s.e.el));
  // パーツごとの強さ
  let partRange: ReturnType<typeof rangeEl> | null = null;
  if (parts.length) {
    const sel = h('select', 'ra-input'); sel.setAttribute('aria-label', 'パーツ'); part = parts[parts.length - 1].slot;
    for (const p of [...parts].reverse()) { const e = h('option', undefined, p.name); e.value = p.slot; sel.append(e); }
    sel.addEventListener('change', () => { part = sel.value; sync(); });
    partRange = rangeEl('このパーツの強さ', 0, 2, 0.05, pct, (v) => { const ps = { ...r.parts, [part]: v }; if (v === 1) delete ps[part]; change(cleanRelief({ ...r, parts: ps })!); });
    maker.append(fieldEl('パーツごとの強さ', sel).el, partRange.el);
  }
  // ほかで作ったノーマルマップ
  const mapNote = h('p', 'lt-note'); const mapRow = h('div', 'lt-row');
  const pick = h('button', 'btn btn-secondary btn-sm', 'ほかで作ったノーマルマップを使う…'); pick.type = 'button'; const drop = h('button', 'btn btn-ghost btn-sm', '使うのをやめる'); drop.type = 'button';
  const input = h('input'); input.type = 'file'; input.accept = 'image/png,image/jpeg,image/webp'; input.hidden = true;
  pick.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { const f = input.files?.[0]; input.value = ''; if (f) void readImageFile(f).then((m) => { map = m; mapFile = f; mapTouched = true; sync(); }, () => o.toast('この画像を読めませんでした', 'error')); });
  drop.addEventListener('click', () => { map = null; mapFile = null; mapTouched = true; sync(); });
  if (o.apply && o.subject.kind === 'image') { mapRow.append(pick, drop, input); }

  const axisSeg = segEl('緑の向き', [{ v: 'gl', t: 'Blender・Unity・Godot' }, { v: 'dx', t: 'Unreal' }], (v) => { green = v as GreenAxis; sync(); });
  const outBtn = h('button', 'btn btn-secondary btn-sm', o.subject.kind === 'image' ? 'ノーマルマップ（PNG）' : 'ノーマルマップ（全身とパーツの ZIP）'); outBtn.type = 'button';
  const litBtn = h('button', 'btn btn-secondary btn-sm', '光を当てた絵（PNG）'); litBtn.type = 'button';
  const outRow = h('div', 'lt-row'); outRow.append(outBtn, litBtn);
  const status = h('p', 'lt-note'); status.setAttribute('aria-live', 'polite');
  right.append(maker, mapNote, mapRow, h('h3', 'lt-h', '書き出す'), fieldEl('緑の向き', axisSeg.el, '使うソフトで、緑の上下の決まりが違います。凹凸が逆に見えたら、もう一方にしてください').el, outRow, status);
  body.append(left, right);
  const foot = h('div', 'dialog-foot');
  const reset = h('button', 'btn btn-ghost', '標準に戻す'); const close = h('button', 'btn btn-ghost', o.apply ? 'やめる' : '閉じる'); reset.type = close.type = 'button';
  reset.addEventListener('click', () => change(RELIEF_DEFAULT, true)); close.addEventListener('click', () => d.close());
  foot.append(reset, close);
  if (o.apply) { const ok = h('button', 'btn btn-primary', 'この立体感を使う'); ok.type = 'button'; ok.addEventListener('click', () => { o.apply!(r, !mapTouched ? undefined : map && mapFile ? { image: map, file: mapFile } : null); d.close(); }); foot.append(ok); }
  d.append(head, body, foot);

  // ---- 描く ----
  const size = o.subject.kind === 'image' ? { w: o.subject.image.width, h: o.subject.image.height } : { w: o.subject.character.width, h: o.subject.character.height };
  let small: RGBAImage | null = null;
  /** つまみを引いている間は、小さくした絵で計算する。 */
  function smallImage(img: RGBAImage): RGBAImage {
    if (small) return small;
    const k = Math.min(1, QUICK / Math.max(img.width, img.height)); const w = Math.max(1, Math.round(img.width * k)); const hh = Math.max(1, Math.round(img.height * k));
    const a = new OffscreenCanvas(img.width, img.height); a.getContext('2d')!.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
    const b = new OffscreenCanvas(w, hh); const g = b.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(a, 0, 0, w, hh);
    return (small = { data: g.getImageData(0, 0, w, hh).data, width: w, height: hh });
  }
  let made: { key: string; n: NormalMap } | null = null;
  function pieces(): ScreenPiece[] {
    const s = o.subject;
    if (s.kind === 'character') return parts.map((p): ScreenPiece => ({ image: p.att.image, normal: partNormal(s.character, p.slot, p.att, r, quick ? QUICK : undefined), x: p.att.x, y: p.att.y, m: [1, 0, 0, 1, 0, 0], alpha: 1 }));
    const key = `${JSON.stringify(r)}|${quick}`;
    if (!map && made?.key !== key) made = { key, n: quick ? imageNormal(smallImage(s.image), r) : imageNormal(s.image, r, HEIGHT_MAX_SIDE) };
    return [{ image: s.image, normal: map ?? made!.n, x: 0, y: 0, m: [1, 0, 0, 1, 0, 0], alpha: 1 }];
  }
  const light = (): FrameLighting => ({ ambient: mode === 'plain' ? [1, 1, 1] : [0.4, 0.4, 0.46], look: 'soft', gloss: 0.12, lights: mode === 'plain' ? [] : [{ kind: 'point', x: (lamp.x * size.w) / size.h, y: lamp.y, depth: behind ? 0.22 : -0.28, radius: 1.6 * Math.max(1, size.w / size.h), r: 0.82, g: 0.78, b: 0.72, dx: 0, dy: 0, cosOut: 0, cosIn: 1 }] });
  function draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, k: number): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    drawLit(ctx, pieces(), [k, 0, 0, k, 0, 0], { light: light(), space: { ox: 0, oy: 0, kx: 1 / (k * size.h), ky: 1 / (k * size.h) }, depth: 0 });
  }
  function drawNormal(ctx: CanvasRenderingContext2D): void {
    const s = o.subject; let n: NormalMap = s.kind === 'image' ? pieces()[0].normal : wholeFigure(s.character, s.template, r, quick ? QUICK : undefined).normal;
    if (green === 'dx' && !map) n = flipGreen(n);
    const c = new OffscreenCanvas(n.width, n.height); c.getContext('2d')!.putImageData(new ImageData(n.data as Uint8ClampedArray<ArrayBuffer>, n.width, n.height), 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(c, 0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  function paint(): void {
    raf = 0;
    if (!d.isConnected) return;
    const s = Math.min(Math.max(10, view.clientWidth) / size.w, Math.max(10, view.clientHeight) / size.h); const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(size.w * s)); const hh = Math.max(1, Math.round(size.h * s)); const bw = Math.max(1, Math.min(2000, Math.round(w * dpr))); const bh = Math.max(1, Math.round((bw * size.h) / size.w));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    canvas.style.width = `${w}px`; canvas.style.height = `${hh}px`;
    const ctx = canvas.getContext('2d')!;
    if (mode === 'normal') drawNormal(ctx); else draw(ctx, bw / size.w);
  }
  const redraw = (): void => { if (!raf) raf = requestAnimationFrame(paint); };
  function change(next: Relief, now = false): void {
    r = next; quick = !now; clearTimeout(settle);
    if (!now) settle = window.setTimeout(() => { quick = false; redraw(); }, 260);
    sync();
  }
  function sync(): void {
    modeSeg.set(mode); sideSeg.set(behind ? 'back' : 'front'); axisSeg.set(green); sideSeg.el.hidden = mode !== 'lit'; tip.hidden = mode !== 'lit';
    for (const s of sliders) s.e.set(r[s.k]);
    partRange?.set(r.parts?.[part] ?? 1);
    for (const { l, b } of lookBtns) b.setAttribute('aria-pressed', String(sliders.every((s) => Math.abs(r[s.k] - l.relief[s.k]) < 1e-6)));
    maker.hidden = map !== null; mapNote.hidden = map === null; mapNote.textContent = map ? 'ほかで作ったノーマルマップを使っています（緑は上が明るい物）' : ''; drop.hidden = map === null;
    outBtn.disabled = busy || map !== null; litBtn.disabled = busy;
    redraw();
  }

  // ---- 光を動かす ----
  canvas.addEventListener('pointermove', (e) => { const b = canvas.getBoundingClientRect(); lamp = { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }; if (mode === 'lit') redraw(); });
  canvas.addEventListener('keydown', (e) => { const v = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]; if (!v) return; e.preventDefault(); lamp = { x: Math.min(1.2, Math.max(-0.2, lamp.x + v[0] * 0.05)), y: Math.min(1.2, Math.max(-0.2, lamp.y + v[1] * 0.05)) }; redraw(); });

  // ---- 書き出す ----
  async function job(text: string, f: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true; status.textContent = text; sync();
    await new Promise((res) => setTimeout(res, 30)); // 先に「作っています」を出す
    try { await f(); status.textContent = ''; } catch (e) { console.error(e); status.textContent = '書き出せませんでした'; } finally { busy = false; sync(); }
  }
  outBtn.addEventListener('click', () => void job('ノーマルマップを作っています', async () => {
    const s = o.subject; const base = safeName(o.name);
    if (s.kind === 'image') { const n = exportImageNormal(s.image, r, green); o.save(new Blob([(await browserPng.encode(n)) as BlobPart], { type: 'image/png' }), `${base}_normal.png`); return; }
    const z = await exportCharacterNormals(s.character, s.template, r, green, browserPng, (a, b) => { status.textContent = `ノーマルマップを作っています（${a} / ${b}）`; });
    o.save(new Blob([z as BlobPart], { type: 'application/zip' }), `${base}_normal.zip`);
  }));
  litBtn.addEventListener('click', () => void job('絵を作っています', async () => {
    const c = new OffscreenCanvas(size.w, size.h); quick = false; draw(c.getContext('2d')!, 1);
    o.save(await c.convertToBlob({ type: 'image/png' }), `${safeName(o.name)}_lit.png`);
  }));

  const ro = new ResizeObserver(redraw); ro.observe(view);
  d.addEventListener('close', () => { clearTimeout(settle); cancelAnimationFrame(raf); ro.disconnect(); d.remove(); });
  document.body.append(d); d.showModal(); sync(); canvas.focus({ preventScroll: true });
}
