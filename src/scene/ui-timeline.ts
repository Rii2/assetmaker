// タイムライン（中央の下）。行と塊は timeline-model.ts。引いている間は store.preview、離したら 1 手。
import { moveClipToCut, moveCut, moveKey, moveLineToCut, setClip, setCutDuration, setLine, setMotion, setEffect, setShake } from './edit.ts';
import { peaks } from './mix.ts';
import type { Pcm } from './mix.ts';
import type { Pick, SceneStore } from './store.ts';
import { layoutOf } from './timeline.ts';
import { buildRows, clampZoom, dropIndex, fitZoom, isPicked, localOf, pickOf, snapBlock, snapTargets, snapTo, stepFor, tickStep } from './timeline-model.ts';
import type { TlBlock, TlRow } from './timeline-model.ts';
import type { SceneProject } from './types.ts';
import { h } from '../rig/ui-motion-dom.ts';

export interface TimelineHost {
  root: HTMLElement;
  store: SceneStore;
  seek(frame: number): void;
  pcm(soundId: string): Pcm | null;
  /** カットの小さな絵（まだなら null。用意ができたら render が呼ばれる）。 */
  thumb(cutId: string, hgt: number): HTMLCanvasElement | null;
}
export interface SceneTimeline {
  readonly dragging: boolean;
  render(): void; renderHead(): void; zoomBy(k: number): void; fit(): void; cancel(): boolean;
  /** そのセリフの口の行を開いて、見える所まで送る（中身は口の行を作る担当が入れる）。 */
  focusLine(lineId: string): void;
  dispose(): void;
}

const LAB = 84;
const EDGE = 7;
const WAVE_H = 20;

interface Drag {
  pointer: number; mode: 'move' | 'resize' | 'key' | 'seek'; block?: TlBlock; key?: { cutId: string; who: string | null; t: number; at: number };
  x0: number; moved: boolean; z: number; view: { cutId: string; pick: Pick }; base: SceneProject; next: SceneProject | null; label: string; drop?: number;
}

/** その物の本当の始まり（カットの頭からの秒。BGM は全体の頭から）。 */
function realStart(p: SceneProject, b: TlBlock): number {
  if (b.kind === 'cut') return 0;
  if (b.kind === 'music') return p.music.find((x) => x.id === b.id)?.start ?? b.start;
  const c = p.cuts.find((x) => x.id === b.cutId);
  const list: readonly { id: string; start: number }[] = (b.kind === 'line' ? c?.lines : b.kind === 'sound' ? c?.sounds : b.kind === 'effect' ? c?.effects : c?.shakes) ?? [];
  return list.find((x) => x.id === b.id)?.start ?? 0;
}

export function mountSceneTimeline(host: TimelineHost): SceneTimeline {
  const { store } = host;
  const root = host.root;
  root.classList.add('st-tl');
  const scroll = h('div', 'st-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', 'タイムライン');
  const inner = h('div', 'st-inner');
  const ruler = h('div', 'st-row st-ruler');
  const rulerLab = h('div', 'st-lab');
  const rulerTrack = h('div', 'st-track st-rtrack');
  ruler.append(rulerLab, rulerTrack);
  const rowsBox = h('div', 'st-rows');
  const head = h('div', 'st-head');
  const dropMark = h('div', 'st-drop');
  dropMark.hidden = true;
  inner.append(ruler, rowsBox, head, dropMark);
  scroll.append(inner);
  root.append(scroll);

  let zoom = 0; // 1 秒の画素数（0 = 幅に合わせる）
  let rows: TlRow[] = [];
  let drag: Drag | null = null;
  let raf = 0;
  const waves = new WeakMap<Pcm, Float32Array>();

  const width = (): number => Math.max(80, scroll.clientWidth - LAB);
  // 引いている間は拡大率を固定する（長さが変わるたびに縮尺が変わると、指に付いてこない）
  const pps = (): number => (drag && drag.mode !== 'seek' ? drag.z : zoom > 0 ? zoom : fitZoom(width(), layoutOf(store.project).seconds));
  const timeAt = (clientX: number): number => (clientX - rulerTrack.getBoundingClientRect().left) / pps();

  function drawWave(c: HTMLCanvasElement, soundId: string, b: TlBlock, z: number): void {
    const pcm = host.pcm(soundId);
    if (!pcm) return;
    const w = Math.min(4000, Math.max(1, Math.round((b.end - b.start) * z)));
    c.width = w; c.height = WAVE_H;
    const g = c.getContext('2d');
    if (!g) return;
    let pk = waves.get(pcm);
    if (!pk) { pk = peaks(pcm, Math.min(6000, Math.max(50, Math.round((pcm.length / 48000) * 40)))); waves.set(pcm, pk); }
    const p = store.project;
    const clip = b.kind === 'music' ? p.music.find((x) => x.id === b.id) : p.cuts.find((x) => x.id === b.cutId)?.sounds.find((x) => x.id === b.id);
    const off = clip?.offset ?? 0; const len = pcm.length / 48000;
    g.fillStyle = getComputedStyle(root).color;
    for (let x = 0; x < w; x++) {
      let t = off + x / z;
      if (t >= len) { if (!clip?.loop) break; t = off + ((t - off) % Math.max(0.01, len - off)); }
      const v = pk[Math.min(pk.length - 1, Math.floor((t / len) * pk.length))];
      const y = Math.max(1, v * WAVE_H);
      g.fillRect(x, (WAVE_H - y) / 2, 1, y);
    }
  }

  function render(): void {
    const p = store.project; const v = store.view; const l = layoutOf(p); const z = pps();
    rows = buildRows(p, v.cutId, l);
    const W = Math.max(width(), Math.ceil(l.seconds * z) + 24);
    inner.style.width = `${LAB + W}px`;
    // 目盛り
    const step = tickStep(z);
    const ticks: HTMLElement[] = [];
    const from = Math.max(0, Math.floor(scroll.scrollLeft / z / step) - 1); const to = Math.ceil((scroll.scrollLeft + width()) / z / step) + 1;
    for (let i = from; i <= to; i++) {
      const t = i * step;
      const e = h('span', 'st-tick', step < 1 ? t.toFixed(1) : t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : String(Math.round(t)));
      e.style.left = `${t * z}px`;
      ticks.push(e);
    }
    rulerTrack.replaceChildren(...ticks);
    const out: HTMLElement[] = [];
    for (const [ri, r] of rows.entries()) {
      const row = h('div', `st-row st-${r.kind}`);
      row.dataset.row = String(ri);
      const lab = h('div', 'st-lab');
      if (r.itemId) {
        const b = h('button', 'st-labbtn', r.label);
        b.type = 'button'; b.dataset.item = r.itemId; b.title = r.label;
        b.setAttribute('aria-pressed', String((v.pick.kind === 'item' && v.pick.id === r.itemId) || (v.pick.kind === 'motion' && v.pick.itemId === r.itemId) || (v.pick.kind === 'key' && v.pick.who === r.itemId)));
        lab.append(b);
      } else if (r.kind === 'camera') {
        const b = h('button', 'st-labbtn', r.label);
        b.type = 'button'; b.dataset.camera = '1';
        b.setAttribute('aria-pressed', String(v.pick.kind === 'camera'));
        lab.append(b);
      } else lab.textContent = r.kind === 'item' ? '' : r.label;
      const track = h('div', 'st-track');
      for (const b of r.blocks) {
        const e = h('div', `st-b st-k-${b.kind}`);
        e.dataset.key = b.key;
        e.style.left = `${b.start * z}px`;
        e.style.width = `${Math.max(3, (b.end - b.start) * z - 1)}px`;
        e.title = b.label;
        if (b.kind === 'cut') {
          e.classList.toggle('on', b.id === v.cutId);
          const t = (b.end - b.start) * z > 34 && b.end * z > scroll.scrollLeft - 100 && b.start * z < scroll.scrollLeft + width() + 100 ? host.thumb(b.id, 34) : null;
          if (t) { t.className = 'st-thumb'; e.append(t); }
          const cut = p.cuts.find((c) => c.id === b.id)!;
          if (cut.transition.kind !== 'cut') { const m = h('i', 'st-trans'); m.style.width = `${Math.min(cut.transition.duration, cut.duration) * z}px`; e.append(m); }
        } else e.classList.toggle('on', isPicked(v.pick, b) || (b.kind === 'motion' && v.pick.kind === 'item' && v.pick.id === b.itemId));
        if (b.dim) e.classList.add('dim');
        if (b.soundId && (b.kind === 'sound' || b.kind === 'music')) { const c = h('canvas', 'st-wave'); drawWave(c, b.soundId, b, z); e.append(c); }
        if (b.kind === 'line' && b.soundId) e.classList.add('voiced');
        e.append(h('span', 'st-blab', b.label));
        if (b.resize) e.append(h('i', 'st-grip'));
        track.append(e);
      }
      for (const k of r.keys) {
        const e = h('button', 'st-key');
        e.type = 'button';
        e.style.left = `${k.at * z}px`;
        e.dataset.cut = k.cutId; e.dataset.who = k.who ?? ''; e.dataset.t = String(k.t);
        e.classList.toggle('on', v.pick.kind === 'key' && v.cutId === k.cutId && v.pick.who === k.who && Math.abs(v.pick.t - k.t) < 1e-4);
        if (k.step) e.dataset.ease = 'step';
        e.setAttribute('aria-label', `${k.who === null ? 'カメラ' : r.kind === 'lights' ? '照明' : r.label || '置いた物'}のキー ${k.t.toFixed(2)} 秒`);
        track.append(e);
      }
      row.append(lab, track);
      out.push(row);
    }
    const top = scroll.scrollTop;
    const act = document.activeElement instanceof HTMLElement && rowsBox.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
    rowsBox.replaceChildren(...out);
    scroll.scrollTop = top;
    // 作り直しても、同じ見出し・キーにフォーカスを残す
    if (act) [...rowsBox.querySelectorAll<HTMLElement>('.st-labbtn, .st-key')].find((x) => x.dataset.item === act.item && x.dataset.camera === act.camera && x.dataset.cut === act.cut && x.dataset.who === act.who && x.dataset.t === act.t)?.focus({ preventScroll: true });
    renderHead();
  }
  function renderHead(): void {
    const v = store.view; const z = pps(); const x = (v.frame / store.project.fps) * z;
    head.style.transform = `translateX(${LAB + x}px)`;
    if (v.playing && !drag) {
      const left = scroll.scrollLeft; const w = width();
      if (x < left || x > left + w - 30) scroll.scrollLeft = Math.max(0, x - 40);
    }
  }
  const later = (): void => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); };

  // ---- 引く ----
  const frameAt = (t: number): number => Math.max(0, Math.round(t * store.project.fps - 0.5 + 1e-6));

  function apply(e: PointerEvent): void {
    const d = drag!; const p = d.base; const z = pps(); const l = layoutOf(p);
    const dt = (e.clientX - d.x0) / z;
    const tol = e.altKey ? 0 : 7 / z;
    const ph = store.view.frame / p.fps;
    if (d.mode === 'key') {
      const k = d.key!; const s = l.spans.find((x) => x.cut.id === k.cutId)!;
      const at = snapTo(k.at + dt, snapTargets(rows0, ph, '', k.at), tol) - s.start / p.fps;
      d.next = moveKey(p, k.cutId, k.who, k.t, at); d.label = 'キーを動かす';
      store.preview(d.next);
      return;
    }
    const b = d.block!; const base = b.cutId ? l.spans.find((x) => x.cut.id === b.cutId)!.start / p.fps : 0;
    const targets = snapTargets(rows0, ph, b.key);
    if (d.mode === 'resize') {
      const end = snapTo(b.end + dt, targets, tol);
      // 分けたカットで続いている音・揺れは、見えている頭より前から始まっている
      const len = Math.max(0.05, end - (base + realStart(p, b)));
      switch (b.kind) {
        case 'cut': d.next = setCutDuration(p, b.id, len); d.label = 'カットの長さ'; break;
        case 'line': d.next = setLine(p, b.cutId!, b.id, { duration: len }); d.label = 'セリフの長さ'; break;
        case 'effect': {
          // 「カットの終わりまで」の物は、終わりまで戻したら元どおり「終わりまで」
          const cut = l.spans.find((x) => x.cut.id === b.cutId)!; const open = cut.cut.effects.find((x) => x.id === b.id)?.duration === null;
          d.next = setEffect(p, b.cutId!, b.id, { duration: open && end >= base + cut.cut.duration - 1e-6 ? null : len }); d.label = '効果の長さ'; break;
        }
        case 'shake': d.next = setShake(p, b.cutId!, b.id, { duration: len }); d.label = '揺れの長さ'; break;
        case 'sound': case 'music': d.next = setClip(p, b.kind === 'music' ? null : b.cutId, b.id, { duration: len }); d.label = '音の長さ'; break;
        default: return;
      }
      store.preview(d.next);
      return;
    }
    if (b.kind === 'cut') {
      const t = timeAt(e.clientX);
      d.drop = dropIndex(l, b.id, t);
      const rest = l.spans.filter((s) => s.cut.id !== b.id);
      const at = d.drop < rest.length ? rest[d.drop].start : l.frames;
      dropMark.hidden = false;
      dropMark.style.transform = `translateX(${LAB + (at / p.fps) * z}px)`;
      d.next = moveCut(p, b.id, d.drop); d.label = 'カットを並べ替える';
      return;
    }
    const start = Math.max(0, snapBlock(b.start + dt, b.end - b.start, targets, tol));
    switch (b.kind) {
      case 'motion': d.next = setMotion(p, b.cutId!, b.itemId!, b.id, { start: Math.max(0, start - base) }); d.label = '動きの時刻'; break;
      case 'effect': d.next = setEffect(p, b.cutId!, b.id, { start: Math.max(0, start - base) }); d.label = '効果の時刻'; break;
      case 'shake': d.next = setShake(p, b.cutId!, b.id, { start: Math.max(0, start - base) }); d.label = '揺れの時刻'; break;
      case 'music': d.next = setClip(p, null, b.id, { start }); d.label = 'BGM の時刻'; break;
      case 'line': case 'sound': {
        const to = localOf(l, start);
        const f = b.kind === 'line';
        d.next = to.cutId === b.cutId
          ? f ? setLine(p, b.cutId, b.id, { start: to.t }) : setClip(p, b.cutId, b.id, { start: to.t })
          : f ? moveLineToCut(p, b.cutId!, b.id, to.cutId, to.t) : moveClipToCut(p, b.cutId!, b.id, to.cutId, to.t);
        d.label = f ? 'セリフの時刻' : '効果音の時刻';
        break;
      }
      default: return;
    }
    store.preview(d.next);
  }
  let rows0: TlRow[] = [];

  function finish(ok: boolean): void {
    const d = drag;
    if (!d) return;
    drag = null;
    dropMark.hidden = true;
    root.classList.remove('is-dragging');
    try { scroll.releasePointerCapture(d.pointer); } catch { /* 済み */ }
    if (d.mode === 'seek') return;
    if (!ok || !d.moved || !d.next) {
      store.cancelPreview();
      if (!ok && d.moved && store.project.cuts.some((c) => c.id === d.view.cutId)) store.setView({ cutId: d.view.cutId, pick: d.view.pick });
      later(); return;
    }
    const next = d.next;
    // 引いた物が別のカットへ移ったら、そのカットを開く
    const b = d.block;
    store.commit(next, d.label);
    if (b && (b.kind === 'line' || b.kind === 'sound')) {
      const c = next.cuts.find((x) => (b.kind === 'line' ? x.lines : x.sounds).some((y) => y.id === b.id));
      if (c) store.setView({ cutId: c.id, pick: pickOf(b) });
    }
    if (d.key) {
      const k = d.key; const c = next.cuts.find((x) => x.id === k.cutId);
      const keysOf = (x: typeof c): readonly { t: number }[] | undefined => (k.who === null ? x?.camera : (x?.items.find((i) => i.id === k.who) ?? x?.lighting?.lights.find((l) => l.id === k.who))?.keys); const keys = keysOf(c);
      const old = new Set(keysOf(d.base.cuts.find((x) => x.id === k.cutId))?.map((x) => x.t));
      const moved = keys?.find((x) => !old.has(x.t));
      if (moved) store.setView({ pick: { kind: 'key', who: k.who, t: moved.t } });
    }
    later();
  }

  scroll.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    const el = e.target as HTMLElement;
    const lab = el.closest<HTMLElement>('.st-labbtn');
    if (lab) return;
    const track = el.closest<HTMLElement>('.st-track');
    if (!track) return;
    // 先に入力欄から離れる（書きかけの数を、前のカットの物として決めさせてから選び替える）
    scroll.focus({ preventScroll: true });
    const p = store.project; const view0 = { cutId: store.view.cutId, pick: store.view.pick };
    const start = (d: Omit<Drag, 'pointer' | 'x0' | 'moved' | 'base' | 'next' | 'label' | 'z' | 'view'>): void => {
      drag = { z: pps(), view: view0, pointer: e.pointerId, x0: e.clientX, moved: false, base: p, next: null, label: '', ...d };
      rows0 = rows;
      try { scroll.setPointerCapture(e.pointerId); } catch { /* 合成の操作では持てない */ }
    };
    if (track === rulerTrack) { start({ mode: 'seek' }); host.seek(frameAt(timeAt(e.clientX))); e.preventDefault(); return; }
    const row = rows[Number(track.parentElement!.dataset.row)];
    const keyEl = el.closest<HTMLElement>('.st-key');
    if (keyEl) {
      const k = { cutId: keyEl.dataset.cut!, who: keyEl.dataset.who || null, t: Number(keyEl.dataset.t) };
      const s = layoutOf(p).spans.find((x) => x.cut.id === k.cutId)!;
      const pick = { kind: 'key', who: k.who, t: k.t } as const;
      host.seek(s.start + Math.min(s.frames - 1, Math.round(k.t * p.fps)));
      store.setView({ cutId: k.cutId, pick, step: stepFor(pick, store.project) });
      start({ mode: 'key', key: { ...k, at: s.start / p.fps + k.t } });
      e.preventDefault();
      return;
    }
    const bEl = el.closest<HTMLElement>('.st-b');
    const b = bEl ? row?.blocks.find((x) => x.key === bEl.dataset.key) : undefined;
    if (!b) { start({ mode: 'seek' }); host.seek(frameAt(timeAt(e.clientX))); e.preventDefault(); return; }
    const pick = pickOf(b);
    const f = frameAt(timeAt(e.clientX));
    if (b.cutId) store.setView({ cutId: b.cutId, pick, step: stepFor(pick, store.project) }); else store.setView({ pick, step: stepFor(pick, store.project) });
    if (b.kind === 'cut' || b.kind === 'motion' || b.kind === 'item' || b.kind === 'light') host.seek(f);
    const r = bEl!.getBoundingClientRect();
    if (b.resize && r.right - e.clientX <= Math.min(EDGE, r.width / 3)) start({ mode: 'resize', block: b });
    else if (b.move) start({ mode: 'move', block: b });
    e.preventDefault();
  });
  scroll.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (drag.mode === 'seek') { host.seek(frameAt(timeAt(e.clientX))); return; }
    if (!drag.moved) { if (Math.abs(e.clientX - drag.x0) < 4) return; drag.moved = true; root.classList.add('is-dragging'); }
    apply(e);
  });
  scroll.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.pointer) finish(true); });
  scroll.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.pointer) finish(false); });
  scroll.addEventListener('lostpointercapture', (e) => { if (drag && e.pointerId === drag.pointer) finish(false); });
  rowsBox.addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest<HTMLElement>('.st-key');
    if (k && e.detail === 0) { // キーボードで押したとき
      const pick = { kind: 'key', who: k.dataset.who || null, t: Number(k.dataset.t) } as const;
      const s = layoutOf(store.project).spans.find((x) => x.cut.id === k.dataset.cut);
      if (s) { host.seek(s.start + Math.min(s.frames - 1, Math.round(pick.t * store.project.fps))); store.setView({ cutId: s.cut.id, pick, step: stepFor(pick, store.project) }); }
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>('.st-labbtn');
    if (!b) return;
    if (b.dataset.camera) store.setView({ pick: { kind: 'camera' }, step: 2 });
    else store.setView({ pick: { kind: 'item', id: b.dataset.item! }, step: 3 });
  });

  function zoomAt(k: number, clientX?: number): void {
    const z0 = pps(); const z1 = clampZoom(z0 * k);
    const vis = clientX === undefined ? (store.view.frame / store.project.fps) * z0 - scroll.scrollLeft : clientX - scroll.getBoundingClientRect().left - LAB;
    const x = Math.max(0, Math.min(width(), vis));
    const t = (scroll.scrollLeft + x) / z0;
    zoom = z1 <= fitZoom(width(), layoutOf(store.project).seconds) ? 0 : z1;
    render();
    scroll.scrollLeft = Math.max(0, t * pps() - x);
    render();
  }
  scroll.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX);
  }, { passive: false });
  let sx = 0;
  scroll.addEventListener('scroll', () => { if (scroll.scrollLeft !== sx) { sx = scroll.scrollLeft; later(); } });
  const ro = new ResizeObserver(() => later());
  ro.observe(scroll);

  return {
    get dragging() { return drag !== null && drag.mode !== 'seek'; },
    render, renderHead,
    zoomBy: (k) => zoomAt(k),
    fit() { zoom = 0; scroll.scrollLeft = 0; render(); },
    cancel() { if (!drag) return false; finish(false); return true; },
    focusLine() {},
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); },
  };
}
