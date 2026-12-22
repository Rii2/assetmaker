// スタジオのタイムライン（キーの編集）。stage.timelineHost の中に入る。仕様 docs/assetmaker/studio-contract.md §3。
// 計算は timeline-model.ts（純粋）。ここは DOM と store をつなぐだけ。どの操作も store.commitMotion の 1 手。
import './rig-timeline.css';
import { sampleAnimation } from './anim.ts';
import { boneLabel, motionFits } from './family.ts';
import { applyPoseAt, clampMoveDt, closeLoop, deleteKeys, keyTimes, moveKeys, setDuration, setEase, setKeysAt, snapMotionTime } from './motion-edit.ts';
import { MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import type { KeyRef } from './pose-types.ts';
import { mirrorPose } from './pose-edit.ts';
import { poseDiffBones } from './ui-motion-model.ts';
import { POSE_LIBRARY } from './presets/poses.ts';
import { showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import {
  COMPACT_W, LABEL_W, LABEL_W_NARROW, TOP_ITEMS, TRACK_PAD,
  adjacentMarkIndex, buildMarks, buildRows, dragDt, hitMark, markSelected, movedRef, placePop, planTopRow, pruneSelection, pxPerSec, refId,
  rovingIndex, rulerKeyTarget, selectMark, stepKeyTime, ticks, xToTime,
} from './timeline-model.ts';
import type { Mark, Row, TopItemId } from './timeline-model.ts';
import type { Ease, FramePose, RigAnimation, RigFamily, RigView } from './types.ts';
import type { RigTimeline, RigTimelineFactory } from './ui-types.ts';

const SVG_CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>';
const EASES: readonly { id: Ease; label: string }[] = [
  { id: 'inOut', label: 'なめらか' }, { id: 'linear', label: '等速' }, { id: 'in', label: 'ゆっくり始まる' }, { id: 'out', label: 'ゆっくり終わる' }, { id: 'step', label: '切り替え' },
];
const DRAG_START_PX = 3;
const TOP_ROW_H = 32;
const SAVE_PROPS = ['rot', 'tx', 'ty', 'sx', 'sy'] as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const leftAt = (t: number, dur: number): string => `calc(${TRACK_PAD}px + (100% - ${TRACK_PAD * 2}px) * ${dur > 0 ? Math.min(1, Math.max(0, t / dur)) : 0})`;
const fmtSec = (t: number): string => t.toFixed(2);
const typingIn = (t: EventTarget | null): boolean => t instanceof Element && t.closest('input, select, textarea, [contenteditable]') !== null;

export const mountTimeline: RigTimelineFactory = (deps): RigTimeline => {
  const { store, stage, actions } = deps;
  const host = deps.root;

  // ---- 状態 ----
  let sel = new Map<string, KeyRef>();
  let openAll = false;
  const openGroups = new Set<string>();
  let clip: { view: RigView; family: RigFamily; pose: FramePose } | null = null;
  let curT = 0;
  let width = 0;
  let rows: Row[] = [];
  const rowMarks = new Map<string, Mark[]>();
  const markEls = new Map<Mark, HTMLButtonElement>();
  /** w = ドラッグを始めた時の時間軸の幅（行が作り直されても変えない）。 */
  let drag: { pointerId: number; startX: number; mark: Mark; trackEl: HTMLElement; row: Row; moved: boolean; dt: number; minT: number; maxT: number; w: number } | null = null;
  let sig = '';
  let popOpen = false;

  const view = (): RigView => store.character?.view ?? store.template.view;
  const family = (): RigFamily => store.character?.family ?? store.template.family;
  const anim = (): RigAnimation | null => {
    const id = store.view.animId;
    if (!id) return null;
    const m = store.motions.find((x) => x.id === id);
    return m && !m.builtin ? m : null;
  };
  const commit = (next: RigAnimation, label: string): void => store.commitMotion(next, label);
  const nowT = (a: RigAnimation): number => snapMotionTime(a, stage.time());

  // ---- DOM ----
  const tl = el('div', 'tl');
  tl.tabIndex = 0;
  tl.setAttribute('role', 'group');
  tl.setAttribute('aria-label', 'タイムライン');

  const top = el('div', 'tl-top');
  const nameEl = el('span', 'tl-name');
  const ctls = el('div', 'tl-ctls');
  const moreBtn = el('button', 'tl-ctl tl-more', '…');
  moreBtn.type = 'button';
  moreBtn.setAttribute('aria-haspopup', 'true');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('aria-label', 'そのほかの操作');
  const doneBtn = el('button', 'tl-ctl tl-done', '終わる');
  doneBtn.type = 'button';
  doneBtn.setAttribute('aria-label', 'スタジオを終わる');
  const pop = el('div', 'tl-pop');
  pop.hidden = true;
  top.append(nameEl, ctls, moreBtn, doneBtn);

  const scroll = el('div', 'tl-scroll');
  const inner = el('div', 'tl-inner');
  const ruler = el('div', 'tl-ruler');
  const rulerLab = el('div', 'tl-lab tl-ruler-lab');
  const easeBtn = el('button', 'tl-easebtn', '補間 ▾');
  easeBtn.type = 'button';
  easeBtn.hidden = true;
  easeBtn.setAttribute('aria-haspopup', 'menu');
  easeBtn.setAttribute('aria-label', '選んだキーの補間');
  rulerLab.append(easeBtn);
  const rulerTrack = el('div', 'tl-track tl-ruler-track');
  rulerTrack.setAttribute('role', 'slider');
  rulerTrack.setAttribute('aria-label', '時刻');
  rulerTrack.setAttribute('aria-valuemin', '0');
  rulerTrack.tabIndex = 0;
  ruler.append(rulerLab, rulerTrack);
  const rowsEl = el('div', 'tl-rows');
  const ph = el('div', 'tl-ph');
  const phLine = el('i', 'tl-ph-line');
  ph.append(phLine);
  inner.append(ruler, rowsEl, ph);
  scroll.append(inner);
  tl.append(top, scroll, pop);
  host.replaceChildren(tl);

  // ---- 上の行の部品 ----
  const ctl: Record<TopItemId, HTMLElement> = {} as Record<TopItemId, HTMLElement>;
  const btn = (cls: string, text: string, label?: string): HTMLButtonElement => {
    const b = el('button', `tl-ctl ${cls}`, text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    return b;
  };
  const durWrap = el('label', 'tl-ctl tl-dur');
  const durIn = el('input', 'tl-num');
  durIn.type = 'number';
  durIn.min = String(MOTION_MIN_SECONDS);
  durIn.max = String(MOTION_MAX_SECONDS);
  durIn.step = '0.25';
  durIn.setAttribute('aria-label', '長さ（秒）');
  durWrap.append(durIn, el('span', '', '秒'));
  ctl.duration = durWrap;
  const loopBtn = btn('tl-tog', '繰り返し', '繰り返す');
  const groundBtn = btn('tl-tog', '接地', '接地をそろえる');
  const onionBtn = btn('tl-tog', 'オニオン', '前後のキーの姿勢を重ねる');
  const limitsBtn = btn('tl-tog', '可動域', '可動域で止める');
  const mirrorBtn = btn('', '左右の写し', '今の時刻の姿勢を左右に写す');
  const copyBtn = btn('', 'コピー', '今の時刻のポーズをコピー');
  const pasteBtn = btn('', '貼り付け', 'コピーしたポーズを今の時刻に貼り付け');
  const posesBtn = btn('', 'ポーズ集 ▾', 'ポーズ集');
  posesBtn.setAttribute('aria-haspopup', 'menu');
  ctl.loop = loopBtn; ctl.ground = groundBtn; ctl.onion = onionBtn; ctl.limits = limitsBtn;
  ctl.mirror = mirrorBtn; ctl.copy = copyBtn; ctl.paste = pasteBtn; ctl.poses = posesBtn;
  for (const it of TOP_ITEMS) ctl[it.id].style.setProperty('--tl-w', `${it.w}px`);

  /** 幅に合わせて、並べる物は上の行・畳む物は `…` の小窓へ（同じ部品を移すだけ）。 */
  function placeControls(): void {
    const plan = planTopRow(width);
    const inline: HTMLElement[] = [];
    const folded: HTMLElement[] = [];
    for (const it of TOP_ITEMS) (plan.visible.includes(it.id) ? inline : folded).push(ctl[it.id]);
    ctls.replaceChildren(...inline);
    pop.replaceChildren(...folded);
    moreBtn.hidden = folded.length === 0;
    if (folded.length === 0) closePop();
    tl.classList.toggle('is-compact', plan.compact || width <= COMPACT_W);
    tl.style.setProperty('--tl-lab', `${width <= COMPACT_W ? LABEL_W_NARROW : LABEL_W}px`);
  }
  /** 上の空き（ステージの上端まで）と下の空き（画面の下まで）を測って、広い方へ開く。入らなければ空きに合わせて中をスクロール。 */
  function placePopNow(): void {
    pop.style.maxHeight = 'none';
    pop.classList.remove('tl-pop-down');
    const need = pop.offsetHeight;
    const bounds = (tl.closest('.rg-root') as HTMLElement | null)?.getBoundingClientRect();
    const tlr = tl.getBoundingClientRect();
    const topB = Math.max(0, bounds?.top ?? 0);
    const botB = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    const place = placePop(tlr.top - topB - 8, botB - (tlr.top + TOP_ROW_H + 4) - 4, need);
    pop.classList.toggle('tl-pop-down', place.dir === 'down');
    pop.style.maxHeight = `${place.maxH}px`;
  }
  function openPop(): void { popOpen = true; pop.hidden = false; moreBtn.setAttribute('aria-expanded', 'true'); placePopNow(); }
  function closePop(focusBack = false): void {
    if (!popOpen) return;
    popOpen = false;
    pop.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (focusBack) moreBtn.focus();
  }
  moreBtn.addEventListener('click', () => (popOpen ? closePop() : openPop()));
  pop.addEventListener('click', (e) => { if ((e.target as Element).closest('button')) closePop(); });
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(true); } });
  const onDocDown = (e: PointerEvent): void => { if (popOpen && !pop.contains(e.target as Node) && !moreBtn.contains(e.target as Node)) closePop(); };
  document.addEventListener('pointerdown', onDocDown, true);

  // ---- 操作（どれも 1 手）----
  function commitDuration(): void {
    const a = anim();
    if (!a) return;
    const v = Number(durIn.value);
    if (!Number.isFinite(v) || durIn.value.trim() === '') { durIn.value = String(a.duration); return; }
    const d = Math.round(Math.min(MOTION_MAX_SECONDS, Math.max(MOTION_MIN_SECONDS, v)) * 100) / 100;
    durIn.value = String(d);
    if (Math.abs(d - a.duration) < 1e-6) return;
    const resized = setDuration(a, d, 'scale');
    commit(resized.loop ? closeLoop(resized) : resized, '長さを変える');
  }
  durIn.addEventListener('change', commitDuration);
  durIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitDuration(); durIn.blur(); tl.focus({ preventScroll: true }); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const a = anim(); if (a) durIn.value = String(a.duration); durIn.blur(); }
  });
  loopBtn.addEventListener('click', () => {
    const a = anim();
    if (!a) return;
    if (a.loop) { commit({ ...a, loop: false }, '繰り返しを切る'); return; }
    commit(closeLoop({ ...a, loop: true }), '繰り返しを入れる'); // 全部の骨のトラックの継ぎ目を 0 の値にそろえる
  });
  groundBtn.addEventListener('click', () => {
    const a = anim();
    if (!a) return;
    if (a.ground === 'lock') { const { ground: _g, ...rest } = a; commit(rest, '接地をやめる'); } else commit({ ...a, ground: 'lock' }, '接地をそろえる');
  });
  onionBtn.addEventListener('click', () => store.setView({ onion: !store.view.onion }));
  limitsBtn.addEventListener('click', () => store.setView({ limitsOn: !store.view.limitsOn }));
  doneBtn.addEventListener('click', () => store.setView({ studio: false }));

  /** pose の中で、今の時刻の姿勢と違う骨にキーを打つ。 */
  function keyChanged(a: RigAnimation, t: number, from: FramePose, to: FramePose, label: string): void {
    const bones = poseDiffBones(from, to);
    if (bones.length === 0) { actions.toast('変わる骨がありません'); return; }
    commit(setKeysAt(a, t, to, bones, { props: SAVE_PROPS }), label); // hip などの tx・ty・sx・sy も写す
  }
  mirrorBtn.addEventListener('click', () => {
    const a = anim();
    if (!a || view() !== 'front') return;
    const t = nowT(a);
    const p = sampleAnimation(a, t);
    const m = mirrorPose(p, 'front');
    if (poseDiffBones(p, m).length === 0) { actions.toast('左右で同じ姿勢です'); return; }
    keyChanged(a, t, p, m, '左右を写す');
  });
  copyBtn.addEventListener('click', () => {
    const a = anim();
    if (!a) return;
    const p = sampleAnimation(a, nowT(a));
    clip = { view: view(), family: family(), pose: { bones: Object.fromEntries(Object.entries(p.bones).map(([k, v]) => [k, { ...v }])), slots: {} } };
    actions.toast('ポーズをコピーしました');
    syncTop();
  });
  pasteBtn.addEventListener('click', () => {
    const a = anim();
    if (!a || !clip || clip.view !== view() || clip.family !== family()) return;
    const t = nowT(a);
    keyChanged(a, t, sampleAnimation(a, t), clip.pose, 'ポーズを貼り付ける');
  });
  posesBtn.addEventListener('click', () => {
    const a = anim();
    if (!a) return;
    const v = view();
    const items: MenuItem[] = POSE_LIBRARY.filter((p) => motionFits({ family: p.family ?? 'humanoid', views: p.views, builtin: true }, v, family())).map((p) => ({
      label: p.name,
      run() {
        const cur = anim();
        if (!cur) return;
        const next = applyPoseAt(cur, nowT(cur), p.pose);
        if (!next) { actions.toast('キーを打つ骨がありません'); return; }
        commit(next, 'ポーズを当てる');
      },
    }));
    showMenu(posesBtn, items, 'ポーズ集');
  });

  // ---- キーの操作 ----
  const selRefs = (): KeyRef[] => [...sel.values()];
  function setSel(next: Map<string, KeyRef>): void {
    sel = next;
    for (const [m, b] of markEls) {
      const on = markSelected(m, new Set(sel.keys()));
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    easeBtn.hidden = sel.size === 0;
    updateRoving();
  }
  /** キーの印の roving tabindex: 行ごとに、選んでいる印か（無ければ今の時刻に一番近い印）だけ Tab で入れる。 */
  function updateRoving(): void {
    const ids = new Set(sel.keys());
    for (const row of rows) {
      const marks = rowMarks.get(row.id) ?? [];
      const idx = rovingIndex(marks, ids, curT);
      marks.forEach((m, i) => { const b = markEls.get(m); if (b && b.tabIndex !== (i === idx ? 0 : -1)) b.tabIndex = i === idx ? 0 : -1; });
    }
  }
  function applySelect(mark: Mark, add: boolean): void {
    const ids = selectMark(new Set(sel.keys()), mark, add);
    const next = new Map<string, KeyRef>();
    for (const [id, r] of sel) if (ids.has(id)) next.set(id, r);
    for (const r of mark.refs) if (ids.has(refId(r))) next.set(refId(r), r);
    setSel(next);
  }
  function deleteSelected(): void {
    const a = anim();
    if (!a || sel.size === 0) return;
    commit(deleteKeys(a, selRefs()), 'キーを消す');
    setSel(new Map());
  }
  function easeItems(refs: KeyRef[]): MenuItem[] {
    const a = anim();
    let cur: string | null = null;
    if (a) {
      const set = new Set(refs.map(refId));
      const eases = new Set<string>();
      for (const tr of a.tracks) for (const k of tr.keys) if (set.has(`${tr.bone}|${tr.prop}|${k.t.toFixed(6)}`)) eases.add(k.ease ?? 'inOut');
      cur = eases.size === 1 ? [...eases][0] : null;
    }
    const items: MenuItem[] = EASES.map((e) => ({
      label: (cur === e.id ? '✓ ' : '') + e.label,
      run() { const x = anim(); if (x) commit(setEase(x, refs, e.id), '補間を変える'); },
    }));
    items.push({ label: '', run() { /* 区切り */ }, sep: true }, { label: 'キーを消す', run: deleteSelected, danger: true });
    return items;
  }
  easeBtn.addEventListener('click', () => { if (sel.size) showMenu(easeBtn, easeItems(selRefs()), '補間'); });

  // ---- ドラッグ（印・時刻）----
  function onTrackDown(row: Row, trackEl: HTMLElement, e: PointerEvent): void {
    if (e.button !== 0 || drag) return; // 引いている間の 2 本目の指は無視
    const a = anim();
    if (!a) return;
    const rect = trackEl.getBoundingClientRect();
    const mark = hitMark(rowMarks.get(row.id) ?? [], e.clientX - rect.left, a.duration, rect.width);
    if (!mark) {
      if (!e.shiftKey && sel.size) setSel(new Map());
      tl.focus({ preventScroll: true });
      return;
    }
    e.preventDefault();
    tl.focus({ preventScroll: true });
    if (e.shiftKey) { applySelect(mark, true); return; }
    if (!markSelected(mark, new Set(sel.keys()))) applySelect(mark, false);
    const refs = selRefs();
    drag = {
      pointerId: e.pointerId, startX: e.clientX, mark, trackEl, row, moved: false, dt: 0, w: rect.width,
      minT: Math.min(...refs.map((r) => r.t)), maxT: Math.max(...refs.map((r) => r.t)),
    };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragCancel);
  }
  function ghost(dt: number): void {
    const a = anim();
    const pps = a ? pxPerSec(a.duration, drag ? drag.w : 1) : 1;
    const ids = new Set(sel.keys());
    for (const [m, b] of markEls) b.style.transform = dt !== 0 && markSelected(m, ids) ? `translateX(${dt * pps}px)` : '';
  }
  function onDragMove(e: PointerEvent): void {
    const d = drag;
    const a = anim();
    if (!d || !a || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < DRAG_START_PX) return;
    d.moved = true;
    d.dt = clampMoveDt(a, selRefs(), dragDt(d.mark.t, dx, a.duration, d.w, d.minT, d.maxT, (t) => snapMotionTime(a, t)));
    tl.classList.add('is-dragging');
    ghost(d.dt);
  }
  function endDrag(): void {
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragCancel);
    tl.classList.remove('is-dragging');
    ghost(0);
    drag = null;
  }
  function onDragEnd(e: PointerEvent): void {
    const d = drag;
    if (d && e.pointerId !== d.pointerId) return;
    const a = anim();
    endDrag();
    if (!d || !a) return;
    if (!d.moved) { applySelect(d.mark, false); return; } // 動かさなければ、その印だけを選ぶ
    if (Math.abs(d.dt) < 1e-9) return;
    const refs = selRefs();
    commit(moveKeys(a, refs, d.dt), 'キーを動かす');
    const moved = anim();
    if (moved) {
      const next = new Map<string, KeyRef>();
      for (const r of refs) { const n = movedRef(r, d.dt, a.duration, (t) => snapMotionTime(moved, t)); next.set(refId(n), n); }
      setSel(pruneSelection(moved, next));
      renderRows(); // 選びを引き継いで描き直す
    }
  }
  function onDragCancel(e: PointerEvent): void { if (e.pointerId === drag?.pointerId) endDrag(); }

  function seekFrom(e: { clientX: number }): void {
    const a = anim();
    if (!a) return;
    const rect = rulerTrack.getBoundingClientRect();
    stage.seek(snapMotionTime(a, xToTime(e.clientX - rect.left, a.duration, rect.width)));
  }
  let seeking: number | null = null; // 時刻を引いている指（pointerId）
  rulerTrack.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || seeking !== null) return;
    e.preventDefault();
    tl.focus({ preventScroll: true });
    seeking = e.pointerId;
    seekFrom(e);
  });
  rulerTrack.addEventListener('keydown', (e) => {
    const a = anim();
    if (!a || e.altKey || e.ctrlKey || e.metaKey) return;
    const to = rulerKeyTarget(e.key, stage.time(), a.duration);
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    stage.seek(snapMotionTime(a, to));
  });
  window.addEventListener('pointermove', onSeekMove);
  window.addEventListener('pointerup', onSeekEnd);
  window.addEventListener('pointercancel', onSeekEnd);
  function onSeekMove(e: PointerEvent): void { if (e.pointerId === seeking) seekFrom(e); }
  function onSeekEnd(e: PointerEvent): void { if (e.pointerId === seeking) seeking = null; }

  // ---- 描く ----
  function setTimeMark(t: number): void {
    curT = t;
    const a = anim();
    phLine.style.left = leftAt(t, a?.duration ?? 1);
    rulerTrack.setAttribute('aria-valuenow', fmtSec(t));
    rulerTrack.setAttribute('aria-valuetext', `${fmtSec(t)} 秒`);
    updateRoving();
  }
  function renderRuler(a: RigAnimation): void {
    rulerTrack.setAttribute('aria-valuemax', String(a.duration));
    const trackW = Math.max(40, width - (width <= COMPACT_W ? LABEL_W_NARROW : LABEL_W));
    const frag = document.createDocumentFragment();
    for (const tk of ticks(a.duration, trackW)) {
      const i = el('i', tk.major ? 'tl-tick major' : 'tl-tick');
      i.style.left = leftAt(tk.t, a.duration);
      frag.append(i);
      if (tk.label !== null) {
        const n = el('span', 'tl-tick-n', tk.label);
        n.style.left = leftAt(tk.t, a.duration);
        frag.append(n);
      }
    }
    rulerTrack.replaceChildren(frag);
  }
  function renderRows(): void {
    const a = anim();
    if (!a) { rowsEl.replaceChildren(); return; }
    const had = tl.contains(document.activeElement) && document.activeElement !== tl;
    const v = view();
    const compact = width <= COMPACT_W;
    rows = buildRows({ view: v, openAll, openGroups, compact, family: family(), boneName: (b) => boneLabel({ view: v, family: family() }, b) });
    rowMarks.clear();
    markEls.clear();
    const frag = document.createDocumentFragment();
    const ids = new Set(sel.keys());
    for (const row of rows) {
      const r = el('div', `tl-row tl-${row.kind}`);
      r.dataset.row = row.id;
      const lab = el('div', 'tl-lab');
      lab.style.paddingLeft = `${4 + row.depth * 8}px`;
      if (row.expandable) {
        const x = el('button', 'tl-exp');
        x.type = 'button';
        x.innerHTML = SVG_CHEV;
        x.setAttribute('aria-expanded', String(row.expanded));
        x.setAttribute('aria-label', `${row.label}を${row.expanded ? '閉じる' : '開く'}`);
        x.classList.toggle('open', row.expanded);
        x.addEventListener('click', () => {
          if (row.kind === 'all') openAll = !openAll;
          else if (openGroups.has(row.id.slice(2))) openGroups.delete(row.id.slice(2));
          else openGroups.add(row.id.slice(2));
          renderRows();
          const again = rowsEl.querySelector<HTMLElement>(`[data-row="${CSS.escape(row.id)}"] .tl-exp`);
          again?.focus();
        });
        lab.append(x);
      } else if (row.kind === 'bone') lab.classList.add('tl-lab-bone');
      lab.append(el('span', 'tl-lab-text', row.label));
      lab.title = row.label;
      const track = el('div', 'tl-track');
      const marks = buildMarks(a, row.bones);
      rowMarks.set(row.id, marks);
      for (const m of marks) {
        const b = el('button', 'tl-key');
        b.type = 'button';
        b.tabIndex = -1;
        b.dataset.t = m.t.toFixed(4);
        b.dataset.ease = m.ease;
        b.style.left = leftAt(m.t, a.duration);
        b.setAttribute('aria-label', `${row.label}・${fmtSec(m.t)} 秒のキー`);
        const on = markSelected(m, ids);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
        b.append(el('i'));
        // キーボードの Enter・Space（click の detail が 0）だけここで選ぶ。マウスは track の pointerdown が受ける
        b.addEventListener('click', (e) => { if (e.detail === 0) applySelect(m, e.shiftKey); });
        b.addEventListener('keydown', (e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const cur = anim();
          if (!cur) return;
          e.preventDefault();
          e.stopPropagation();
          const marksNow = rowMarks.get(row.id) ?? [];
          const at = marksNow.indexOf(m);
          if (at < 0) return;
          const target = marksNow[adjacentMarkIndex(marksNow.length, at, e.key === 'ArrowLeft' ? -1 : 1)];
          markEls.get(target)?.focus({ preventScroll: true });
          stage.seek(snapMotionTime(cur, target.t));
        });
        markEls.set(m, b);
        track.append(b);
      }
      track.addEventListener('pointerdown', (e) => onTrackDown(row, track, e));
      track.addEventListener('contextmenu', (e) => {
        const cur = anim();
        if (!cur) return;
        const rect = track.getBoundingClientRect();
        const mark = hitMark(marks, e.clientX - rect.left, cur.duration, rect.width);
        if (!mark) return;
        e.preventDefault();
        if (!markSelected(mark, new Set(sel.keys()))) applySelect(mark, false);
        const anchor = markEls.get(mark);
        if (anchor) showMenu(anchor, easeItems(selRefs()), '補間');
      });
      r.append(lab, track);
      frag.append(r);
    }
    rowsEl.replaceChildren(frag);
    updateRoving();
    easeBtn.hidden = sel.size === 0;
    if (had && !tl.contains(document.activeElement)) tl.focus({ preventScroll: true });
  }
  function syncTop(): void {
    const a = anim();
    const v = store.view;
    nameEl.textContent = a?.name ?? '';
    nameEl.title = a?.name ?? '';
    if (a && document.activeElement !== durIn) durIn.value = String(Math.round(a.duration * 100) / 100);
    const press = (b: HTMLElement, on: boolean): void => { b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); };
    press(loopBtn, !!a?.loop);
    press(groundBtn, a?.ground === 'lock');
    press(onionBtn, v.onion);
    press(limitsBtn, v.limitsOn);
    const none = !a;
    for (const it of TOP_ITEMS) { const c = ctl[it.id]; const inputs = c instanceof HTMLButtonElement ? [c] : [...c.querySelectorAll('input')]; for (const i of inputs) (i as HTMLButtonElement | HTMLInputElement).disabled = none; }
    onionBtn.disabled = false;
    limitsBtn.disabled = false;
    const side = view() === 'side';
    mirrorBtn.disabled = none || side;
    mirrorBtn.title = side ? '横向きでは使えません' : '';
    pasteBtn.disabled = none || !clip || clip.view !== view() || clip.family !== family();
  }
  function renderAll(): void {
    const a = anim();
    syncTop();
    if (!a) { rowsEl.replaceChildren(); rulerTrack.replaceChildren(); return; }
    renderRuler(a);
    renderRows();
    setTimeMark(curT);
  }

  // ---- store・時刻・幅 ----
  const refresh = (): void => {
    const a = anim();
    const v = store.view;
    const next = `${a?.id ?? ''}|${v.studio}|${v.onion}|${v.limitsOn}`;
    const idChanged = !sig.startsWith(`${a?.id ?? ''}|`);
    sig = next;
    if (idChanged) setSel(new Map());
    else if (a) setSel(pruneSelection(a, sel));
    if (!v.studio || !a) { syncTop(); return; }
    if (drag) endDrag(); // ドラッグ中に行が作り直される = 印を元に戻して取り消す（積まない）
    syncTop();
    scheduleRender();
  };
  /** 作り直しは 1 コマに 1 回にまとめる（引いている間の 'motions' の嵐で毎回作り直さない）。 */
  let renderRaf = 0;
  function scheduleRender(): void {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      if (store.view.studio && anim()) renderAll();
    });
  }
  let lastMotions: readonly RigAnimation[] = store.motions;
  const off = store.subscribe((what) => {
    if (what === 'view') {
      const a = anim();
      const v = store.view;
      if (`${a?.id ?? ''}|${v.studio}|${v.onion}|${v.limitsOn}` === sig) return; // 再生・選びなど、このタイムラインに関係ない変更
    } else if (what === 'motions') {
      if (store.motions === lastMotions) return;
      lastMotions = store.motions;
    }
    refresh();
  });
  const offTime = stage.onTime((t) => setTimeMark(t));

  let raf = 0;
  const ro = new ResizeObserver(() => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const w = tl.clientWidth;
      if (w === width || w === 0) return;
      width = w;
      placeControls();
      if (popOpen) placePopNow();
      renderAll();
    });
  });
  ro.observe(tl);
  width = tl.clientWidth;
  placeControls();

  // ---- キーボード（フォーカスがタイムラインの中にあるとき）----
  tl.addEventListener('keydown', (e) => {
    if (typingIn(e.target) || e.defaultPrevented) return;
    const a = anim();
    if (!a) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const target = stepKeyTime(keyTimes(a), stage.time(), e.key === 'ArrowLeft' ? -1 : 1);
      e.preventDefault();
      e.stopPropagation();
      if (target !== undefined) stage.seek(snapMotionTime(a, target));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      deleteSelected();
    } else if (e.key === 'Escape' && (drag || sel.size)) {
      e.preventDefault();
      e.stopPropagation();
      if (drag) endDrag(); else setSel(new Map()); // 引いている間は、引くのをやめるだけ（選びは残す）
    }
  });

  curT = stage.time();
  sig = `${anim()?.id ?? ''}|${store.view.studio}|${store.view.onion}|${store.view.limitsOn}`;
  if (store.view.studio) renderAll(); else syncTop();

  return {
    dispose() {
      off();
      offTime();
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      if (renderRaf) cancelAnimationFrame(renderRaf);
      document.removeEventListener('pointerdown', onDocDown, true);
      window.removeEventListener('pointermove', onSeekMove);
      window.removeEventListener('pointerup', onSeekEnd);
      window.removeEventListener('pointercancel', onSeekEnd);
      endDrag();
      host.replaceChildren();
    },
  };
};
