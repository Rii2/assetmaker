// 下塗りの窓: 線画を面に分け、面を押して色を決め、線画と色ごとのレイヤーの PSD にする。最初の画面・切り抜きの線画・書き出しから開く。
import './flat.css';
import type { RGBAImage } from '../core/types.ts';
import { safeName } from '../rig/export/names.ts';
import { fieldEl, h, rangeEl, segEl, switchEl } from '../rig/ui-motion-dom.ts';
import { createFlatClient } from './client.ts';
import { carry, fill, fillNew, firstPlan, fromHex, recolor, rename, rows, toHex } from './model.ts';
import type { FlatPlan, PaintRow } from './model.ts';
import { FLAT_DEFAULT, GAP_MAX, SMALL_MAX, autoGap, autoSmall } from './types.ts';
import type { Fence, FlatOptions, LineKind, Segmentation } from './types.ts';

export interface FlatEditorInput {
  name: string;
  image: RGBAImage;
  /** 窓を閉じた後の知らせ（開いている間は、窓の中に出す）。 */
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** PSD をレイヤーの画面で開く。 */
  openLayers(bytes: Uint8Array, name: string): Promise<void>;
}
type Tool = 'pick' | 'fill' | 'none' | 'fence';
interface State { seg: Segmentation; plan: FlatPlan; opts: FlatOptions; fences: readonly Fence[] }
const UNDO_MAX = 60;
/** 元に戻すために持っておく面分けの数（1 つが絵の画素 × 2 バイトある）。 */
const SEG_KEEP = 5;
const TIP: Record<Tool, string> = {
  pick: '面を押すと、その色を選びます。右の欄で色と名前を変えられます',
  fill: '面を押すか、なぞると、選んでいる色で塗ります',
  none: '押した面を、塗らない所（透明）にします',
  fence: '色を分けたい所に線を引きます。この線は書き出しません',
};
const KIND_NOTE: Record<LineKind, string> = { white: '', clear: '', picture: '色の付いた絵なので、線だけを取り出して使っています。' };

/** 同じ絵で開き直したら続きから。アセメを閉じると消える。 */
let last: { image: RGBAImage; state: State; undo: State[]; redo: State[]; paper: boolean } | null = null;

export function openFlatEditor(o: FlatEditorInput): void {
  const { width: W, height: H } = o.image; const client = createFlatClient();
  let cur: State | null = null; let undo: State[] = []; let redo: State[] = []; let mark = '';
  let tool: Tool = 'pick'; let sel = 0; let paper = false; let kind: LineKind = 'white'; let busy = true; let closed = false;
  let want: FlatOptions = { ...FLAT_DEFAULT }; let list: PaintRow[] = [];
  let z = 0; let whole = true; let ox = 0; let oy = 0; let raf = 0; let timer = 0; let turn = 0; let stroke: number[] | null = null;
  if (last && last.image === o.image) { ({ undo, redo, paper } = last); want = { ...last.state.opts }; }

  // ---- 部品 ----
  const btn = (cls: string, text: string, f: () => void, tip = ''): HTMLButtonElement => { const b = h('button', `btn ${cls}`, text); b.type = 'button'; if (tip) b.title = tip; b.addEventListener('click', f); return b; };
  const d = h('dialog', 'dialog fl-dialog'); d.setAttribute('aria-label', `下塗り: ${o.name}`);
  const head = h('div', 'dialog-head'); head.append(h('h2', undefined, `下塗り: ${o.name}`));
  const body = h('div', 'dialog-body fl-body'); const left = h('div', 'fl-left'); const right = h('div', 'fl-right');
  const toolSeg = segEl('道具', [{ v: 'pick', t: '選ぶ' }, { v: 'fill', t: '塗る' }, { v: 'none', t: '塗らない' }, { v: 'fence', t: '区切る' }], (v) => setTool(v as Tool));
  const undoBtn = btn('btn-ghost btn-sm', '戻す', () => step(undo, redo), 'Ctrl+Z'); const redoBtn = btn('btn-ghost btn-sm', 'やり直す', () => step(redo, undo), 'Ctrl+Y');
  const fitBtn = btn('btn-ghost btn-sm', '全体', () => { z = 0; redraw(); }, '0'); const outBtn = btn('btn-ghost btn-sm', '−', () => zoomAt(0.8)); const inBtn = btn('btn-ghost btn-sm', '＋', () => zoomAt(1.25));
  outBtn.setAttribute('aria-label', '小さく見る'); inBtn.setAttribute('aria-label', '大きく見る');
  const tools = h('div', 'fl-tools'); const zoomRow = h('div', 'fl-zoom'); zoomRow.append(undoBtn, redoBtn, outBtn, inBtn, fitBtn); tools.append(toolSeg.el, zoomRow);
  const view = h('div', 'fl-view'); const canvas = h('canvas', 'fl-canvas'); canvas.tabIndex = 0; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '下塗りの見本。面を押して色を選びます');
  const wait = h('div', 'fl-wait'); const waitText = h('span'); const spin = h('span', 'spinner'); spin.setAttribute('aria-hidden', 'true'); wait.append(spin, waitText); wait.setAttribute('role', 'status'); const said = h('div', 'fl-say'); said.setAttribute('role', 'status'); said.hidden = true; view.append(canvas, wait, said);
  let saidTimer = 0;
  /** 知らせ。画面の知らせ（トースト）は窓の後ろに隠れるので、絵の下の端に出す。 */
  function tell(text: string, kind: 'info' | 'error' = 'info'): void { if (closed) { o.toast(text, kind); return; } said.textContent = text; said.classList.toggle('error', kind === 'error'); said.hidden = false; clearTimeout(saidTimer); saidTimer = window.setTimeout(() => { said.hidden = true; }, kind === 'error' ? 9000 : 4000); }
  const tip = h('p', 'fl-tip'); left.append(tools, view, tip);

  const px = (auto: boolean) => (v: number): string => `${v} px${auto ? '（自動）' : ''}`;
  let gapAuto = true; let smallAuto = true;
  const gapR = rangeEl('すき間', 0, GAP_MAX, 1, (v) => px(gapAuto)(v), (v) => { gapAuto = false; want = { ...want, gap: v }; later(); });
  const smallR = rangeEl('まとめる大きさ', 0, SMALL_MAX, 1, (v) => px(smallAuto)(v), (v) => { smallAuto = false; want = { ...want, small: v }; later(); });
  const inkR = rangeEl('線の濃さ', 5, 90, 1, (v) => `${v}%`, (v) => { want = { ...want, ink: v / 100 }; later(); });
  gapR.el.title = '線がこの幅まで途切れていても、色を通しません。漏れるときは大きく、分かれすぎるときは小さく'; smallR.el.title = 'これより小さい面を、隣の面に入れます'; inkR.el.title = 'これより薄い線は、面の境目にしません。薄い線が無視されるときは小さく';
  const split = h('details', 'fl-split'); const sum = h('summary', undefined, '分け方を直す'); const autoBtn = btn('btn-ghost btn-sm', '自動に戻す', () => { want = { ...FLAT_DEFAULT }; later(0); }); split.append(sum, gapR.el, smallR.el, inkR.el, autoBtn);

  const colorIn = h('input', 'fl-color'); colorIn.type = 'color'; colorIn.setAttribute('aria-label', '選んだ面の色');
  const hexIn = h('input', 'fl-hex'); hexIn.setAttribute('aria-label', '色の番号'); hexIn.maxLength = 7; hexIn.spellcheck = false;
  const nameIn = h('input', 'fl-name'); nameIn.placeholder = '名前（例: 髪）'; nameIn.maxLength = 60; nameIn.setAttribute('aria-label', 'レイヤーの名前');
  const pickRow = h('div', 'fl-pick'); pickRow.append(colorIn, hexIn, nameIn); const pickField = fieldEl('選んだ色', pickRow); const none = h('p', 'fl-note');
  const listBox = h('div', 'fl-list'); listBox.setAttribute('role', 'listbox'); listBox.setAttribute('aria-label', '色の一覧（1 つが PSD の 1 枚）');
  const listField = fieldEl('色の一覧', listBox); const newBtn = btn('btn-ghost btn-sm', '新しい色', () => { sel = 0; setTool('fill'); }, '次に押した面に、新しい色を付けます'); listField.head.append(newBtn);
  const paperSw = switchEl('白い紙を敷く', (on) => { paper = on; }); right.append(pickField.el, none, listField.el, split, paperSw.el);
  const foot = h('div', 'dialog-foot'); const closeBtn = btn('btn-ghost', '閉じる', () => d.close()); const layersBtn = btn('btn-secondary', 'レイヤーで開く', () => void out(true)); const saveBtn = btn('btn-primary', 'PSD で保存', () => void out(false)); foot.append(closeBtn, layersBtn, saveBtn);
  body.append(left, right); d.append(head, body, foot);

  // ---- 絵 ----
  const flatC = new OffscreenCanvas(Math.max(1, W), Math.max(1, H)); const lineC = new OffscreenCanvas(Math.max(1, W), Math.max(1, H));
  const flatG = flatC.getContext('2d')!; const pix = new Uint32Array(W * H); const pixImage = new ImageData(new Uint8ClampedArray(pix.buffer), W, H);
  let shown: { seg: Segmentation; lut: Uint32Array } | null = null; let edge: { key: string; c: OffscreenCanvas } | null = null;
  const lutOf = (p: FlatPlan): Uint32Array => { const t = new Uint32Array(p.of.length + 1); const m = new Map(p.paints.map((x) => [x.id, x.rgb])); p.of.forEach((id, i) => { const c = m.get(id); if (c) t[i + 1] = ((255 << 24) | (c.b << 16) | (c.g << 8) | c.r) >>> 0; }); return t; };
  /** 色の変わった面だけ、画素を書き直す。 */
  function syncPixels(): void {
    if (!cur) return; const { seg, plan } = cur; const lut = lutOf(plan); const L = seg.labels;
    if (shown?.seg !== seg) { for (let i = 0; i < L.length; i++) pix[i] = lut[L[i]]; flatG.putImageData(pixImage, 0, 0); } else {
      for (let r = 1; r < lut.length; r++) {
        if (lut[r] === shown.lut[r]) continue; const b = seg.regions[r - 1];
        for (let y = b.y0; y < b.y1; y++) for (let i = y * W + b.x0, e = y * W + b.x1; i < e; i++) if (L[i] === r) pix[i] = lut[r];
        flatG.putImageData(pixImage, 0, 0, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      }
    }
    shown = { seg, lut }; edge = null;
  }
  const paperFill = ((): CanvasPattern => { const c = new OffscreenCanvas(20, 20); const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, 20, 20); g.fillStyle = '#eceef2'; g.fillRect(0, 0, 10, 10); g.fillRect(10, 10, 10, 10); return flatG.createPattern(c, 'repeat')!; })();
  function fit(): void { const w = view.clientWidth; const hh = view.clientHeight; z = Math.min(w / W, hh / H) * 0.97; ox = (w - W * z) / 2; oy = (hh - H * z) / 2; whole = true; }
  /** 選んでいる色の面の縁（今の見え方の細かさで）。 */
  function edgeCanvas(bw: number, bh: number, k: number, X: number, Y: number): OffscreenCanvas | null {
    if (!cur || !sel) return null; const key = [sel, bw, bh, k, X, Y].join(); if (edge?.key === key) return edge.c;
    const { labels } = cur.seg; const on = new Uint8Array(cur.plan.of.length + 1); cur.plan.of.forEach((id, i) => { if (id === sel) on[i + 1] = 1; });
    const m = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) { const v = Math.floor((y + 0.5 - Y) / k); if (v < 0 || v >= H) continue; for (let x = 0; x < bw; x++) { const u = Math.floor((x + 0.5 - X) / k); if (u >= 0 && u < W) m[y * bw + x] = on[labels[v * W + u]]; } }
    const img = new ImageData(bw, bh); const p = new Uint32Array(img.data.buffer); const ink = 0xffff634f; // #4f63ff
    for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) { const i = y * bw + x; if (m[i] && !(m[i - 1] && m[i + 1] && m[i - bw] && m[i + bw])) { p[i] = ink; p[i + 1] = ink; p[i + bw] = ink; p[i - 1] = ink; p[i - bw] = ink; } }
    const c = new OffscreenCanvas(bw, bh); c.getContext('2d')!.putImageData(img, 0, 0); edge = { key, c }; return c;
  }
  function paint(): void {
    raf = 0; if (!d.isConnected) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1); const bw = Math.max(1, Math.round(view.clientWidth * dpr)); const bh = Math.max(1, Math.round(view.clientHeight * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    if (z === 0) fit();
    canvas.dataset.view = `${z} ${ox} ${oy}`; // 画面の通しが、絵の画素から押す所を出すのに使う
    const g = canvas.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, bw, bh);
    const k = z * dpr; const X = ox * dpr; const Y = oy * dpr; g.setTransform(k, 0, 0, k, X, Y); g.imageSmoothingEnabled = k < 3; g.imageSmoothingQuality = 'high';
    // 塗っていない所は、白い紙と見分けられるように薄い市松
    paperFill.setTransform(new DOMMatrix([1 / k, 0, 0, 1 / k, 0, 0])); g.fillStyle = paperFill; g.fillRect(0, 0, W, H); g.drawImage(flatC, 0, 0); g.drawImage(lineC, 0, 0);
    const e = edgeCanvas(bw, bh, k, X, Y); if (e) { g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(e, 0, 0); g.setTransform(k, 0, 0, k, X, Y); }
    if (tool === 'fence') { g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#ff3b6b'; for (const f of [...(cur?.fences ?? []), ...(stroke ? [{ points: stroke, radius: fenceRadius() }] : [])]) { g.lineWidth = Math.max(f.radius * 2, 2.5 / k); g.beginPath(); g.moveTo(f.points[0], f.points[1]); for (let i = 2; i < f.points.length; i += 2) g.lineTo(f.points[i], f.points[i + 1]); if (f.points.length === 2) g.lineTo(f.points[0] + 0.01, f.points[1]); g.stroke(); } }
  }
  const redraw = (): void => { if (!raf) raf = requestAnimationFrame(paint); };
  function zoomAt(f: number, x = view.clientWidth / 2, y = view.clientHeight / 2): void { const n = Math.min(40, Math.max(0.02, z * f)); ox = x - ((x - ox) * n) / z; oy = y - ((y - oy) * n) / z; z = n; whole = false; redraw(); }

  // ---- 中身を変える ----
  /** key が同じ間（色を引いて選んでいる間など）は、元に戻すとき 1 回分にまとめる。 */
  function commit(next: State, key = ''): void {
    if (!cur || (next.plan === cur.plan && next.seg === cur.seg)) return;
    if (!key || key !== mark) { undo.push(cur); if (undo.length > UNDO_MAX) undo.shift(); trim(undo); }
    mark = key; redo = []; cur = next; after();
  }
  function trim(a: State[]): void { const seen = new Set<Segmentation>(); for (let i = a.length - 1; i >= 0; i--) { seen.add(a[i].seg); if (seen.size > SEG_KEEP) { a.splice(0, i + 1); return; } } }
  function step(from: State[], to: State[]): void { if (busy || !cur) return; const s = from.pop(); if (!s) return; clearTimeout(timer); timer = 0; turn++; to.push(cur); cur = s; mark = ''; want = { ...s.opts }; after(); }
  function after(): void { if (sel && !cur!.plan.paints.some((p) => p.id === sel)) sel = 0; syncPixels(); sync(); }
  const setPlan = (plan: FlatPlan, key = ''): void => { if (cur) commit({ ...cur, plan }, key); };

  /** 分け方を変えた後の計算（つまみを引いている間は待つ）。 */
  function later(ms = 350): void { clearTimeout(timer); timer = window.setTimeout(() => { timer = 0; void resplit(cur?.fences ?? []); }, ms); sync(); }
  async function resplit(fences: readonly Fence[]): Promise<void> {
    const my = ++turn; const opts = { ...want }; const from = cur; setBusy('面を分けています…');
    try {
      const { seg } = await client.ask({ type: 'segment', options: opts, fences: [...fences] });
      if (my !== turn || closed) return;
      if (from && cur) commit({ seg, opts, fences, plan: carry({ seg: cur.seg, plan: cur.plan }, seg) }); else { cur = { seg, opts, fences, plan: firstPlan(seg.regions) }; after(); }
      if (seg.regions.length === 0 || cur!.plan.paints.length === 0) tell('塗れる面が見つかりませんでした。線画を開いているか確かめてください');
    } catch (e) { if (!closed) { console.error(e); tell(`面を分けられませんでした。${e instanceof Error ? e.message : ''}`, 'error'); } } finally { if (my === turn && !closed) setBusy(''); }
  }
  function setBusy(text: string): void { busy = text !== ''; wait.hidden = !busy; if (text) waitText.textContent = text; sync(); }
  function setTool(t: Tool): void { tool = t; sync(); }

  // ---- 画面に出す ----
  let listKey = '';
  function sync(): void {
    toolSeg.set(tool); tip.textContent = KIND_NOTE[kind] + (tool === 'fill' && !sel ? '押した面に、新しい色を付けます' : TIP[tool]); canvas.dataset.tool = tool;
    undoBtn.disabled = busy || !undo.length; redoBtn.disabled = busy || !redo.length; paperSw.set(paper);
    gapAuto = want.gap === 'auto'; smallAuto = want.small === 'auto';
    gapR.set(want.gap === 'auto' ? autoGap(W, H) : want.gap); smallR.set(want.small === 'auto' ? (cur?.opts.small === 'auto' ? cur.seg.resolved.small : autoSmall(W, H)) : want.small); inkR.set(Math.round(want.ink * 100));
    const has = cur !== null && cur.plan.paints.length > 0; saveBtn.disabled = layersBtn.disabled = busy || !has;
    const p = cur?.plan.paints.find((x) => x.id === sel); pickField.el.hidden = !p; none.hidden = !!p; none.textContent = has ? '面か、下の一覧を押すと色を変えられます' : '';
    if (p) { const x = toHex(p.rgb); colorIn.value = x; if (document.activeElement !== hexIn) hexIn.value = x; if (document.activeElement !== nameIn) nameIn.value = p.name; }
    if (cur) {
      list = rows(cur.plan, cur.seg.regions); listField.text.textContent = `色の一覧（${list.length}）`;
      const key = list.map((r) => `${r.paint.id}${toHex(r.paint.rgb)}${r.label}:${r.regions.length}`).join('|') + `/${sel}`;
      if (key !== listKey) { listKey = key; drawList(); }
    }
    redraw();
  }
  function drawList(): void {
    const top = listBox.scrollTop;
    listBox.replaceChildren(...list.map((r) => {
      const b = h('button', 'fl-row'); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(r.paint.id === sel)); b.dataset.paint = String(r.paint.id);
      const s = h('span', 'fl-chip'); s.style.background = toHex(r.paint.rgb); b.append(s, h('span', 'fl-label', r.label), h('small', undefined, r.regions.length > 1 ? `${r.regions.length} 面` : '')); return b;
    }));
    listBox.scrollTop = top; const on = listBox.querySelector<HTMLElement>('[aria-selected="true"]');
    if (on) { const a = on.offsetTop - listBox.offsetTop; if (a < listBox.scrollTop) listBox.scrollTop = a; else if (a + on.offsetHeight > listBox.scrollTop + listBox.clientHeight) listBox.scrollTop = a + on.offsetHeight - listBox.clientHeight; }
  }
  listBox.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-paint]'); if (!b) return; sel = Number(b.dataset.paint); if (tool === 'none') tool = 'pick'; sync(); listBox.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(); });
  colorIn.addEventListener('input', () => { const c = fromHex(colorIn.value); if (c && cur && sel) setPlan(recolor(cur.plan, sel, c), `color${sel}`); }); colorIn.addEventListener('change', () => { mark = ''; });
  hexIn.addEventListener('change', () => { const c = fromHex(hexIn.value); if (c && cur && sel) setPlan(recolor(cur.plan, sel, c)); hexIn.blur(); sync(); });
  nameIn.addEventListener('change', () => { if (cur && sel) setPlan(rename(cur.plan, sel, nameIn.value)); });
  for (const i of [hexIn, nameIn]) i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); i.blur(); } });

  // ---- 押す・なぞる・動かす ----
  const at = (e: PointerEvent): [number, number] => { const b = canvas.getBoundingClientRect(); return [(e.clientX - b.left - ox) / z, (e.clientY - b.top - oy) / z]; };
  const faceAt = (x: number, y: number): number => (cur && x >= 0 && y >= 0 && x < W && y < H ? cur.seg.labels[Math.floor(y) * W + Math.floor(x)] : 0);
  const fenceRadius = (): number => Math.max(1, Math.max(W, H) / 2000);
  let drag: { id: number; pan: boolean; x: number; y: number; key: string } | null = null; let space = false; let dragNo = 0;
  function dab(x: number, y: number, key: string): void {
    const r = faceAt(x, y); if (!r || !cur) return; const now = cur.plan.of[r - 1];
    if (tool === 'none') setPlan(fill(cur.plan, [r], 0), key);
    else if (sel) setPlan(fill(cur.plan, [r], sel), key);
    else { let plan = cur.plan; if (now === 0) ({ plan, paint: sel } = fillNew(plan, r)); else { const q = fillNew(plan, r); plan = q.plan; sel = q.paint; } setPlan(plan, key); }
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (drag || e.button > 1) return; const [x, y] = at(e); const pan = e.button === 1 || space;
    e.preventDefault(); canvas.focus({ preventScroll: true }); canvas.setPointerCapture(e.pointerId); drag = { id: e.pointerId, pan, x: e.clientX, y: e.clientY, key: `drag${++dragNo}` };
    if (pan || busy || !cur) return;
    if (tool === 'pick') { const r = faceAt(x, y); sel = r ? cur.plan.of[r - 1] : 0; if (r && !sel) tell('ここは塗っていません。「塗る」で押すと色が付きます'); sync(); } else if (tool === 'fence') { stroke = [x, y]; redraw(); } else dab(x, y, drag.key);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.pan) { ox += e.clientX - drag.x; oy += e.clientY - drag.y; whole = false; drag.x = e.clientX; drag.y = e.clientY; redraw(); return; }
    if (busy || !cur) return; const [x, y] = at(e);
    if (stroke) { const n = stroke.length; if (Math.hypot(x - stroke[n - 2], y - stroke[n - 1]) * z >= 2) { stroke.push(x, y); redraw(); } } else if (tool === 'fill' || tool === 'none') {
      // 速く動かしても、間の面を飛ばさない
      const b = canvas.getBoundingClientRect(); const x0 = (drag.x - b.left - ox) / z; const y0 = (drag.y - b.top - oy) / z; const n = Math.max(1, Math.ceil((Math.hypot(x - x0, y - y0) * z) / 4)); let was = 0;
      for (let i = 1; i <= n; i++) { const u = x0 + ((x - x0) * i) / n; const v = y0 + ((y - y0) * i) / n; const r = faceAt(u, v); if (r && r !== was) dab(u, v, drag.key); was = r; }
      drag.x = e.clientX; drag.y = e.clientY;
    }
  });
  const up = (e: PointerEvent, ok: boolean): void => { if (!drag || e.pointerId !== drag.id) return; drag = null; mark = ''; const s = stroke; stroke = null; if (s && cur && ok) void resplit([...cur.fences, { points: s, radius: fenceRadius() }]); redraw(); };
  canvas.addEventListener('pointerup', (e) => up(e, true)); canvas.addEventListener('pointercancel', (e) => up(e, false));
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const b = canvas.getBoundingClientRect(); zoomAt(Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.0022), e.clientX - b.left, e.clientY - b.top); }, { passive: false });
  d.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase(); const typing = e.target instanceof HTMLInputElement && e.target.type !== 'range' && e.target.type !== 'checkbox';
    if (typing) return;
    if (mod && k === 'z') step(e.shiftKey ? redo : undo, e.shiftKey ? undo : redo); else if (mod && k === 'y') step(redo, undo); else if (mod && k === 's') { if (!saveBtn.disabled) void out(false); } else if (mod || e.altKey) return;
    else if (e.key === ' ' && e.target === canvas) { space = true; canvas.dataset.pan = '1'; } else if (k === 'v') setTool('pick'); else if (k === 'b') setTool('fill'); else if (k === 'e') setTool('none'); else if (k === 'k') setTool('fence'); else if (k === '0') { z = 0; redraw(); } else return;
    e.preventDefault(); e.stopPropagation();
  });
  const freeSpace = (): void => { space = false; delete canvas.dataset.pan; }; d.addEventListener('keyup', (e) => { if (e.key === ' ') freeSpace(); }); canvas.addEventListener('blur', freeSpace);

  // ---- 書き出す ----
  async function out(toLayers: boolean): Promise<void> {
    if (busy || !cur) return; const s = cur; setBusy('PSD を作っています…'); const file = `${safeName(o.name)}_下塗り.psd`;
    try {
      const { bytes } = await client.ask({ type: 'psd', labels: s.seg.labels, regions: s.seg.regions, plan: s.plan, rows: rows(s.plan, s.seg.regions), paper });
      if (closed) return;
      if (toLayers) { d.close(); await o.openLayers(bytes, file); } else o.save(new Blob([bytes as BlobPart], { type: 'image/vnd.adobe.photoshop' }), file);
    } catch (e) { console.error(e); tell(`PSD を作れませんでした。${e instanceof Error ? e.message : ''}`, 'error'); } finally { if (!closed) setBusy(''); }
  }

  const ro = new ResizeObserver(() => { if (whole) z = 0; redraw(); }); ro.observe(view);
  d.addEventListener('close', () => { closed = true; clearTimeout(timer); clearTimeout(saidTimer); cancelAnimationFrame(raf); ro.disconnect(); client.close(); if (cur) last = { image: o.image, state: cur, undo, redo, paper }; d.remove(); });
  document.body.append(d); d.showModal(); setBusy('線を読み取っています…'); canvas.focus({ preventScroll: true });
  void client.ask({ type: 'open', image: o.image }).then(async (r) => {
    if (closed) return; kind = r.kind; lineC.getContext('2d')!.putImageData(new ImageData(r.line.data as Uint8ClampedArray<ArrayBuffer>, W, H), 0, 0);
    if (last && last.image === o.image) { cur = last.state; after(); setBusy(''); } else await resplit([]);
  }).catch((e: unknown) => { if (closed) return; console.error(e); setBusy(''); tell(`線画を読めませんでした。${e instanceof Error ? e.message : ''}`, 'error'); });
}
