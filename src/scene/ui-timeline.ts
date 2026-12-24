// タイムライン（中央の下）。行と塊は timeline-model.ts。引いている間は store.preview、離したら 1 手。
// 目印・表情・衣装・口・まとめて・再生範囲を押した・引いた先は ui-tl-gestures.ts、部品は ui-tl-rows.ts、小窓は ui-tl-pop.ts。
import { moveClipToCut, moveCut, moveKey, moveLineToCut, setClip, setCutDuration, setLine, setMotion, setEffect, setShake } from './edit.ts';
import { setBeat } from './markers.ts';
import { peaks } from './mix.ts';
import type { Pcm } from './mix.ts';
import type { Pick, SceneStore } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { FOCUS_ZOOM_MAX, ZOOM_MAX, buildRows, clampZoom, dropIndex, fitZoom, isPicked, isPointPicked, localOf, pickOf, snapBlock, snapHit, snapTargets, snapTo, stepFor, tickStep } from './timeline-model.ts';
import type { TlBlock, TlRow } from './timeline-model.ts';
import type { Cut, SceneProject } from './types.ts';
import { dropPickedMouth, markHere, rangeHere, removeMany, splitPickedMouth } from './ui-tl-acts.ts';
import { createGestures } from './ui-tl-gestures.ts';
import type { Gesture } from './ui-tl-gestures.ts';
import { idleLabels, stopFrame } from './ui-tl-model.ts';
import { canMoveEdge } from './ui-tl-mouth.ts';
import { beatPop, closePop, markerPop, mouthMenu, popName, skinMenu } from './ui-tl-pop.ts';
import { backEls, hintEl, mouthEls, pointEl, rangeEls } from './ui-tl-rows.ts';
import type { TlLook } from './ui-tl-rows.ts';
import { moreButton, showMenu } from '../rig/ui-a-kit.ts';
import { h } from '../rig/ui-motion-dom.ts';

export interface TimelineHost {
  root: HTMLElement;
  store: SceneStore;
  seek(frame: number): void;
  pcm(soundId: string): Pcm | null;
  /** カットの小さな絵（まだなら null。用意ができたら render が呼ばれる）。 */
  thumb(cutId: string, hgt: number): HTMLCanvasElement | null;
  /** 選んでいる物を消す（Delete と同じ。着替えのメニューの「消す」から）。 */
  remove(): void;
  /** 再生範囲を選んだ（「このカットを繰り返す」とは、後から選んだ方が効く）。 */
  ranged(): void;
  /** 「このカットを繰り返す」が効いている間は、再生範囲を薄く出す。 */
  cutLoop(): boolean;
  say(msg: string, kind?: 'info' | 'error'): void;
}
export interface SceneTimeline {
  readonly dragging: boolean;
  render(): void; renderHead(): void; zoomBy(k: number): void; fit(): void; cancel(): boolean;
  /** そのセリフを選び、長さが幅いっぱいになるまで広げて、口の行を見せる（右の欄の「口を直す」）。 */
  focusLine(lineId: string): void;
  /** 今の時刻に目印を打つ。もう在って選んでいれば、名前の小窓を開く（M）。 */
  mark(): void;
  /** 今のコマを、再生範囲の始め・終わりにする（I・O）。 */
  rangeEdge(edge: 'in' | 'out'): void;
  /** 前・次の、目印かカットの頭へ（<・>）。 */
  jump(dir: -1 | 1): void;
  /** 口を選んでいれば、今の時刻で分けて true（S）。選んでいなければ false。 */
  splitMouth(): boolean;
  /** 選んでいる口を消す（前の形が延びる）。 */
  dropMouth(): void;
  /** 2 つ以上選んでいれば、まとめて消して true（1 手）。 */
  removeMulti(): boolean;
  /** 選んでいる目印・着替え・口の小窓を開く（Enter）。無ければ false。 */
  openPicked(): boolean;
  /** 開いている小窓を閉じる。無ければ false。 */
  closePop(): boolean;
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
  const beatB = h('button', 'st-beatchip');
  beatB.type = 'button'; beatB.dataset.tip = '拍を直す'; beatB.hidden = true; beatB.setAttribute('aria-haspopup', 'dialog'); beatB.setAttribute('aria-expanded', 'false');
  beatB.addEventListener('click', () => { if (popName() === '拍') closePop(); else openBeat(); });
  const moreB = moreButton('目印・再生範囲・拍');
  moreB.classList.add('st-more'); moreB.dataset.tip = '目印・再生範囲・拍';
  moreB.addEventListener('click', () => showMenu(moreB, [
    { label: '目印を打つ（M）', run: mark },
    { label: '', sep: true, run() {} },
    { label: 'ここを再生範囲の始めに（I）', run: () => rangeEdge('in') },
    { label: 'ここを再生範囲の終わりに（O）', run: () => rangeEdge('out') },
    { label: '再生範囲を消す', disabled: !store.view.range, run: () => store.setView({ range: null }) },
    { label: '', sep: true, run() {} },
    { label: store.project.beat ? '拍を直す…' : '拍の線を出す…', run: openBeat },
    { label: '全体を幅に合わせる', disabled: zoom === 0, run: fit },
  ], '目印・再生範囲・拍'));
  rulerLab.append(beatB, moreB);
  ruler.append(rulerLab, rulerTrack);
  /** 行の後ろの線（拍・再生範囲）。 */
  const back = h('div', 'st-back');
  const rowsBox = h('div', 'st-rows');
  const head = h('div', 'st-head');
  const dropMark = h('div', 'st-drop');
  dropMark.hidden = true;
  /** 引いている物が付いた相手の線。 */
  const snapMark = h('div', 'st-snap');
  snapMark.hidden = true;
  inner.append(ruler, back, rowsBox, head, dropMark, snapMark);
  scroll.append(inner);
  root.append(scroll);

  let zoom = 0; // 1 秒の画素数（0 = 幅に合わせる）
  let rows: TlRow[] = [];
  let drag: Drag | null = null;
  /** 目印・表情・口などを押している間（ui-tl-gestures.ts）。 */
  let live: { it: Gesture; pointer: number; x0: number; y0: number; z: number; moved: boolean } | null = null;
  /** 行の増減を決める選び。押している間は替えない（押した物が、指の下から動かないように）。 */
  let shown: Pick = store.view.pick;
  /** 最後に押した行。上の行が増えても減っても、画面の同じ高さに置いておく。 */
  let held: string | null = null;
  const rowKey = (r: TlRow): string => `${r.kind}:${r.index}`;
  const hold = (r: TlRow): void => { held = r.kind === 'marks' ? null : rowKey(r); }; // 目印の行は、いつも上に付いている
  let raf = 0;
  const waves = new WeakMap<Pcm, Float32Array>();

  const width = (): number => Math.max(80, scroll.clientWidth - LAB);
  // 引いている間は拡大率を固定する（長さが変わるたびに縮尺が変わると、指に付いてこない）
  const pps = (): number => (drag && drag.mode !== 'seek' ? drag.z : live?.it.edits ? live.z : zoom > 0 ? zoom : fitZoom(width(), layoutOf(store.project).seconds));
  const timeAt = (clientX: number): number => (clientX - rulerTrack.getBoundingClientRect().left) / pps();

  /** 波形。見えている所だけを描く（長い曲を大きく広げても、絵がずれない・重くならない）。 */
  function drawWave(c: HTMLCanvasElement, soundId: string, b: TlBlock, z: number): void {
    const pcm = host.pcm(soundId); const x0 = b.start * z;
    const left = Math.max(0, Math.floor(scroll.scrollLeft - 200 - x0)); const w = Math.min(Math.round((b.end - b.start) * z), Math.ceil(scroll.scrollLeft + width() + 200 - x0)) - left;
    if (!pcm || w < 1) return;
    c.width = w; c.height = WAVE_H;
    c.style.left = `${left}px`; c.style.width = `${w}px`;
    const g = c.getContext('2d');
    if (!g) return;
    let pk = waves.get(pcm);
    if (!pk) { pk = peaks(pcm, Math.min(6000, Math.max(50, Math.round((pcm.length / 48000) * 40)))); waves.set(pcm, pk); }
    const p = store.project;
    const clip = b.kind === 'music' ? p.music.find((x) => x.id === b.id) : p.cuts.find((x) => x.id === b.cutId)?.sounds.find((x) => x.id === b.id);
    const off = clip?.offset ?? 0; const len = pcm.length / 48000;
    g.fillStyle = getComputedStyle(root).color;
    for (let x = 0; x < w; x++) {
      let t = off + (left + x) / z;
      if (t >= len) { if (!clip?.loop) break; t = off + ((t - off) % Math.max(0.01, len - off)); }
      const v = pk[Math.min(pk.length - 1, Math.floor((t / len) * pk.length))];
      const y = Math.max(1, v * WAVE_H);
      g.fillRect(x, (WAVE_H - y) / 2, 1, y);
    }
  }

  function render(): void {
    const p = store.project; const v = store.view; const l = layoutOf(p); const z = pps();
    if (!drag && !live) shown = v.pick;
    const was = rows;
    rows = buildRows(p, v.cutId, l, shown);
    const W = Math.max(width(), Math.ceil(l.seconds * z) + 24);
    inner.style.width = `${LAB + W}px`;
    const look: TlLook = { z, x0: scroll.scrollLeft, x1: scroll.scrollLeft + width() }; const marked = gestures.marked();
    const act = document.activeElement instanceof HTMLElement && inner.contains(document.activeElement) ? document.activeElement.dataset.fk : undefined;
    // 目盛り（再生範囲の × に重なる字は出さない）
    const range = v.range ? rangeEls(v.range, p.fps, look, host.cutLoop(), () => { store.setView({ range: null }); scroll.focus({ preventScroll: true }); }) : null;
    const cross = range ? parseFloat(range[1].style.left) : NaN;
    const step = tickStep(z);
    const ticks: HTMLElement[] = [];
    const from = Math.max(0, Math.floor(scroll.scrollLeft / z / step) - 1); const to = Math.ceil((scroll.scrollLeft + width()) / z / step) + 1;
    for (let i = from; i <= to; i++) {
      const t = i * step; const text = step < 1 ? t.toFixed(1) : t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : String(Math.round(t));
      const under = t * z < cross + 16 && t * z + 4 + text.length * 7 > cross; // cross が無ければ、いつも false
      const e = h('span', 'st-tick', under ? '' : text);
      e.style.left = `${t * z}px`;
      ticks.push(e);
    }
    rulerTrack.replaceChildren(...(range ?? []), ...ticks);
    back.replaceChildren(...backEls(p.beat, v.range, p.fps, l.seconds, look));
    back.classList.toggle('idle', host.cutLoop());
    beatB.hidden = !p.beat;
    if (p.beat) { const t = `拍 ${Math.round(p.beat.bpm * 10) / 10}`; beatB.textContent = t; beatB.setAttribute('aria-label', `${t} を直す`); }
    const out: HTMLElement[] = []; const idle = idleLabels(p, v.cutId);
    for (const [ri, r] of rows.entries()) {
      const row = h('div', `st-row st-${r.kind}`);
      row.dataset.row = String(ri);
      const lab = h('div', 'st-lab');
      if (r.itemId) {
        const b = h('button', 'st-labbtn', r.label);
        b.type = 'button'; b.dataset.item = r.itemId; b.dataset.fk = `lab:${r.itemId}`; b.title = r.label;
        b.setAttribute('aria-pressed', String((v.pick.kind === 'item' && v.pick.id === r.itemId) || ((v.pick.kind === 'motion' || v.pick.kind === 'face' || v.pick.kind === 'skin') && v.pick.itemId === r.itemId) || (v.pick.kind === 'key' && v.pick.who === r.itemId)));
        lab.append(b);
      } else if (r.kind === 'camera') {
        const b = h('button', 'st-labbtn', r.label);
        b.type = 'button'; b.dataset.camera = '1'; b.dataset.fk = 'lab:camera';
        b.setAttribute('aria-pressed', String(v.pick.kind === 'camera'));
        lab.append(b);
      } else { lab.textContent = r.kind === 'item' ? idle[r.index] ?? '' : r.label; if (r.kind === 'item') lab.title = lab.textContent; }
      const track = h('div', 'st-track');
      if (r.kind === 'mouth') { const keys = p.cuts.find((c) => c.id === v.cutId)?.lines.find((x) => x.id === r.blocks[0]?.id)?.mouth ?? []; track.append(...mouthEls(r, look, (b) => isPicked(v.pick, b), (i) => canMoveEdge(keys, i))); }
      const hint = hintEl(r, (spanOfCut(l, v.cutId)?.start ?? 0) / p.fps, look);
      if (hint) track.append(hint);
      r.points?.forEach((x, i) => track.append(pointEl(x, r.points![i + 1]?.at, look, isPointPicked(v.pick, x) || marked.has(`${x.kind}:${x.id}`))));
      if (r.kind !== 'mouth') for (const b of r.blocks) {
        const e = h(b.kind === 'face' ? 'button' : 'div', `st-b st-k-${b.kind}`);
        if (e instanceof HTMLButtonElement) { e.type = 'button'; e.dataset.fk = `face:${b.key}`; e.setAttribute('aria-pressed', String(isPicked(v.pick, b) || marked.has(`face:${b.id}`))); e.setAttribute('aria-label', `表情「${b.label}」 ${b.start.toFixed(2)} 秒から ${(b.end - b.start).toFixed(2)} 秒`); }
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
        } else e.classList.toggle('on', isPicked(v.pick, b) || marked.has(`${b.kind}:${b.id}`) || (b.kind === 'motion' && v.pick.kind === 'item' && v.pick.id === b.itemId));
        if (b.dim) e.classList.add('dim');
        if (b.soundId && (b.kind === 'sound' || b.kind === 'music')) { const c = h('canvas', 'st-wave'); drawWave(c, b.soundId, b, z); e.append(c); }
        if (b.kind === 'line' && b.soundId) e.classList.add('voiced');
        if (b.kind !== 'face' || (b.end - b.start) * z >= 28) e.append(h('span', 'st-blab', b.label)); // 細い表情は、字が右の端のつまみに重なるので出さない
        if (b.resize) e.append(h('i', 'st-grip'));
        track.append(e);
      }
      for (const k of r.keys) {
        const e = h('button', 'st-key');
        e.type = 'button';
        e.style.left = `${k.at * z}px`;
        e.dataset.cut = k.cutId; e.dataset.who = k.who ?? ''; e.dataset.t = String(k.t); e.dataset.fk = `key:${k.cutId}:${k.who ?? ''}:${k.t}`;
        e.classList.toggle('on', v.pick.kind === 'key' && v.cutId === k.cutId && v.pick.who === k.who && Math.abs(v.pick.t - k.t) < 1e-4);
        if (k.step) e.dataset.ease = 'step';
        e.setAttribute('aria-label', `${k.who === null ? 'カメラ' : r.kind === 'lights' ? '照明' : r.label || '置いた物'}のキー ${k.t.toFixed(2)} 秒`);
        track.append(e);
      }
      row.append(lab, track);
      out.push(row);
    }
    const heldTop = (list: readonly TlRow[]): number | undefined => (rowsBox.children[list.findIndex((x) => rowKey(x) === held)] as HTMLElement | undefined)?.offsetTop;
    const top = scroll.scrollTop; const y0 = rows.length === was.length ? undefined : heldTop(was);
    rowsBox.replaceChildren(...out);
    const y1 = y0 === undefined ? undefined : heldTop(rows);
    scroll.scrollTop = y0 === undefined || y1 === undefined ? top : top + y1 - y0;
    // 作り直しても、同じ見出し・キー・旗・口にフォーカスを残す（消えた時は、選んでいる口か、タイムラインに）
    if (act !== undefined && !inner.contains(document.activeElement)) (byFk(act) ?? rowsBox.querySelector<HTMLElement>('.st-k-mouth.on') ?? scroll).focus({ preventScroll: true });
    renderHead();
  }
  const byFk = (fk: string): HTMLElement | undefined => [...inner.querySelectorAll<HTMLElement>('[data-fk]')].find((x) => x.dataset.fk === fk);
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
  /** 付いた相手に縦線を出す（null = 消す）。 */
  function guide(t: number | null): void { snapMark.hidden = t === null; if (t !== null) snapMark.style.transform = `translateX(${LAB + t * pps()}px)`; }
  const gestures = createGestures({
    store, inner, rowsBox, rows: () => rows, z: pps, timeAt, frameAt, seek: host.seek, guide, ranged: host.ranged, open: () => { openPicked(); }, redraw: later, say: host.say,
  });

  function apply(e: PointerEvent): void {
    const d = drag!; const p = d.base; const z = pps(); const l = layoutOf(p);
    const dt = (e.clientX - d.x0) / z;
    const tol = e.altKey ? 0 : 7 / z;
    const ph = store.view.frame / p.fps;
    if (d.mode === 'key') {
      const k = d.key!; const s = l.spans.find((x) => x.cut.id === k.cutId)!;
      const targets = snapTargets(rows0, ph, '', k.at); const to = snapTo(k.at + dt, targets, tol); const at = to - s.start / p.fps;
      guide(snapHit(targets, to));
      d.next = moveKey(p, k.cutId, k.who, k.t, at); d.label = 'キーを動かす';
      store.preview(d.next);
      return;
    }
    const b = d.block!; const base = b.cutId ? l.spans.find((x) => x.cut.id === b.cutId)!.start / p.fps : 0;
    const targets = snapTargets(rows0, ph, b.key);
    if (d.mode === 'resize') {
      const end = snapTo(b.end + dt, targets, tol);
      guide(snapHit(targets, end));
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
    guide(snapHit(targets, start, start + b.end - b.start));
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

  const release = (pointer: number): void => { dropMark.hidden = true; guide(null); root.classList.remove('is-dragging'); try { scroll.releasePointerCapture(pointer); } catch { /* 済み */ } };
  /** 目印・表情・口などを離した（ok = false はやめた）。 */
  function endLive(ok: boolean): void {
    const g = live;
    if (!g) return;
    live = null;
    release(g.pointer);
    if (ok) g.it.drop(g.moved); else if (g.moved) g.it.undo();
    later();
  }
  function finish(ok: boolean): void {
    const d = drag;
    if (!d) return;
    drag = null;
    release(d.pointer);
    if (d.mode === 'seek') { later(); return; }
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
      // 話す人の居ないカットへ移した: 口が動かなくなる訳と、戻し方を言う
      const away = c?.lines.find((x) => x.id === b.id)?.away; const was = d.base.cuts.find((x) => x.id === b.cutId)?.lines.find((x) => x.id === b.id);
      const name = away && !was?.away && next.cast.find((m) => m.id === away)?.name;
      if (name) host.say(`このカットに「${name}」が居ないので、口は動きません。「${name}」を置くと、また話します`);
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
    if (e.button !== 0 || drag || live) return;
    const el = e.target as HTMLElement;
    const lab = el.closest<HTMLElement>('.st-labbtn, .st-range-x');
    if (lab) return;
    const track = el.closest<HTMLElement>('.st-track');
    if (!track && !(e.shiftKey && el === inner)) return; // 四角は、行の下の空いた所からも始められる
    // 先に入力欄から離れる（書きかけの数を、前のカットの物として決めさせてから選び替える）
    scroll.focus({ preventScroll: true });
    const p = store.project; const view0 = { cutId: store.view.cutId, pick: store.view.pick };
    const start = (d: Omit<Drag, 'pointer' | 'x0' | 'moved' | 'base' | 'next' | 'label' | 'z' | 'view'>): void => {
      drag = { z: pps(), view: view0, pointer: e.pointerId, x0: e.clientX, moved: false, base: p, next: null, label: '', ...d };
      rows0 = rows;
      try { scroll.setPointerCapture(e.pointerId); } catch { /* 合成の操作では持てない */ }
    };
    const row = !track || track === rulerTrack ? undefined : rows[Number(track.parentElement!.dataset.row)];
    if (row) hold(row);
    const z = pps(); const it = gestures.press(e, el, row, track === rulerTrack);
    if (it) {
      live = { it, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, z, moved: false };
      try { scroll.setPointerCapture(e.pointerId); } catch { /* 合成の操作では持てない */ }
      e.preventDefault();
      return;
    }
    if (track === rulerTrack) { start({ mode: 'seek' }); host.seek(frameAt(timeAt(e.clientX))); e.preventDefault(); return; }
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
    if (live && e.pointerId === live.pointer) {
      if (!live.moved) { const dx = Math.abs(e.clientX - live.x0); if ((live.it.free ? Math.hypot(dx, e.clientY - live.y0) : dx) < 4) return; live.moved = true; if (live.it.edits) root.classList.add('is-dragging'); }
      live.it.move(e);
      return;
    }
    if (!drag || e.pointerId !== drag.pointer) return;
    if (drag.mode === 'seek') { host.seek(frameAt(timeAt(e.clientX))); return; }
    if (!drag.moved) { if (Math.abs(e.clientX - drag.x0) < 4) return; drag.moved = true; root.classList.add('is-dragging'); }
    apply(e);
  });
  const end = (e: PointerEvent, ok: boolean): void => { if (live && e.pointerId === live.pointer) endLive(ok); if (drag && e.pointerId === drag.pointer) finish(ok); };
  scroll.addEventListener('pointerup', (e) => end(e, true));
  scroll.addEventListener('pointercancel', (e) => end(e, false));
  scroll.addEventListener('lostpointercapture', (e) => end(e, false));
  rowsBox.addEventListener('click', (e) => {
    const on = (e.target as HTMLElement).closest<HTMLElement>('.st-row'); if (on) hold(rows[Number(on.dataset.row)]);
    const x = (e.target as HTMLElement).closest<HTMLElement>('.st-flag, .st-skin, .st-k-face, .st-k-mouth');
    if (x) { if (e.detail === 0) gestures.key(x.dataset.key!, rows[Number(x.closest<HTMLElement>('.st-row')!.dataset.row)], e.shiftKey); return; }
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
    // 口の行を開いている間（と、「口を直す」で広げた後）は、もっと広げられる
    const z0 = pps(); const z1 = clampZoom(z0 * k, z0 > ZOOM_MAX || rows.some((r) => r.kind === 'mouth') ? FOCUS_ZOOM_MAX : ZOOM_MAX);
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

  function fit(): void { zoom = 0; scroll.scrollLeft = 0; render(); }

  /** 時刻 t が見える所まで横へ送る（見えていれば動かさない）。 */
  function reveal(t: number): void {
    const x = t * pps(); const left = scroll.scrollLeft;
    if (x >= left && x <= left + width() - 30) return;
    scroll.scrollLeft = Math.max(0, x - width() / 3);
    render();
  }
  /** 行を、上に付いている目盛りと目印の下・画面の下の端より上へ。上のもう 1 行（口なら、そのセリフ）も見せる。 */
  function showRow(row: HTMLElement): void {
    const y = row.offsetTop; const pinned = ruler.offsetHeight + (rowsBox.querySelector<HTMLElement>('.st-marks')?.offsetHeight ?? 0);
    scroll.scrollTop = Math.min(y - row.offsetHeight - pinned, Math.max(scroll.scrollTop, y + row.offsetHeight + 4 - scroll.clientHeight));
  }
  function focusLine(lineId: string): void {
    const p = store.project; const has = (c: Cut): boolean => c.lines.some((x) => x.id === lineId);
    const cut = p.cuts.find((c) => c.id === store.view.cutId && has(c)) ?? p.cuts.find(has); const line = cut?.lines.find((x) => x.id === lineId);
    if (!cut || !line) return;
    endLive(false); finish(false);
    store.setView({ cutId: cut.id, pick: { kind: 'line', id: lineId }, step: 4 });
    if (!cut.items.some((i) => i.id === line.actorId)) { host.say('話す人を決めると、口を直せます'); return; }
    const from = spanOfCut(layoutOf(p), cut.id)!.start / p.fps + line.start; const len = Math.max(1 / p.fps, Math.min(line.duration, cut.duration - line.start));
    zoom = clampZoom((width() - 8) / len, FOCUS_ZOOM_MAX);
    // 今の時刻がセリフの外なら、セリフの頭へ（中央の絵も、そのセリフになる）
    const a = Math.ceil(from * p.fps - 1e-6); const f = store.view.frame;
    if (f < a || f >= (from + len) * p.fps - 1e-6) host.seek(a);
    render();
    scroll.scrollLeft = Math.max(0, from * zoom - 4);
    const row = rowsBox.querySelector<HTMLElement>('.st-mouth');
    if (row) showRow(row);
    render();
    // キーでも続けられるように、今の時刻の口へ
    const now = store.view.frame / p.fps + 1e-6; const b = rows.find((r) => r.kind === 'mouth')?.blocks.find((x) => x.end > now);
    ((b && byFk(`mouth:${b.key}`)) ?? scroll).focus({ preventScroll: true });
  }

  function mark(): void { if (markHere(store, host.say) === 'again' && !store.view.playing) openPicked(); }
  function rangeEdge(edge: 'in' | 'out'): void { rangeHere(store, edge); host.ranged(); }
  function openBeat(): void {
    if (!store.project.beat) store.commit(setBeat(store.project, {}), '拍の線を出す');
    render();
    // 札の下に入らない時は、再生の帯の上に出す（曲を流しながら叩けるように、再生ボタンを隠さない）
    const r = beatB.getBoundingClientRect(); const top = root.previousElementSibling?.getBoundingClientRect().top ?? r.top;
    beatPop(store, new DOMRect(r.left, top, r.width, r.bottom - top), () => (beatB.hidden ? moreB : beatB).focus({ preventScroll: true }), beatB);
  }
  /** 選んでいる目印・着替え・口の小窓を、その物の所に出す。 */
  function openPicked(): boolean {
    const k = store.view.pick;
    if (k.kind !== 'marker' && k.kind !== 'skin' && k.kind !== 'mouth') return false;
    render();
    const x = rows.flatMap((r): { at: number }[] => [...(r.points ?? []).filter((q) => isPointPicked(k, q)), ...r.blocks.filter((b) => b.kind === 'mouth' && isPicked(k, b)).map((b) => ({ at: b.start }))])[0];
    if (!x) return false;
    reveal(x.at);
    const el = k.kind === 'marker' ? byFk(`marker:${k.id}`) : rowsBox.querySelector<HTMLElement>(k.kind === 'skin' ? '.st-skin.on' : '.st-k-mouth.on');
    if (!el) return false;
    const keyed = el === document.activeElement;
    if (k.kind === 'marker') markerPop(store, k.id, el.getBoundingClientRect(), () => ((keyed ? byFk(`marker:${k.id}`) : undefined) ?? scroll).focus({ preventScroll: true }));
    else if (k.kind === 'skin') skinMenu(store, el, host.remove); else mouthMenu(store, el, host.say);
    return true;
  }

  return {
    get dragging() { return (drag !== null && drag.mode !== 'seek') || live?.it.edits === true; },
    render, renderHead,
    zoomBy: (k) => zoomAt(k),
    fit,
    cancel() { if (live) { endLive(false); return true; } if (!drag) return false; finish(false); return true; },
    focusLine, mark, rangeEdge, openPicked,
    jump(dir) { const f = stopFrame(store.project, store.view.frame, dir); host.seek(f); reveal(f / store.project.fps); },
    splitMouth: () => splitPickedMouth(store, host.say),
    dropMouth: () => dropPickedMouth(store, host.say),
    removeMulti() { const m = gestures.many(); if (!m.length) return false; removeMany(store, m); gestures.clear(); return true; },
    closePop: () => closePop(),
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); closePop(false); },
  };
}
