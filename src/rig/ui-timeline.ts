// スタジオのタイムライン（キーの編集）。stage.timelineHost の中に入る。仕様 docs/assetmaker/pro-ui-spec.md §3・studio-contract.md §3。
// ここは骨組みと、描き直す順番と、部品のつなぎだけ。部品は ui-timeline-*.ts（上の行 top・横の見え方 view・目盛り ruler・行 rows と marks・
// 選ぶと直す edit・合図 events・口と絵 slots・音 sound・控え clip・ポーズ集 poses・右クリック menu・キー keys）、計算は timeline-*.ts（純粋）。
// どの直しも store.commitMotion の 1 手。引いている間は previewMotion。
import './rig-timeline.css';
import { createKeySelection } from './key-selection.ts';
import { refId } from './key-ops.ts';
import { isSmooth } from './key-rows.ts';
import { keyTimes, snapMotionTime } from './motion-edit.ts';
import { ZOOM_STEP } from './timeline-axis.ts';
import { COMPACT_W, CLOSED_H, fitHeight, LABEL_W, LABEL_W_NARROW, markSelected, OPEN_MAX_H, pruneSelection, ROW_H, sameKeyTimes, stepKeyTime, TRACK_PAD } from './timeline-model.ts';
import type { Mark } from './timeline-model.ts';
import type { AnyRef } from './pose-types.ts';
import type { RigAnimation } from './types.ts';
import { mountGraph } from './ui-graph.ts';
import { h } from './ui-motion-dom.ts';
import { createClip } from './ui-timeline-clip.ts';
import { leftAt } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import { createEdit } from './ui-timeline-edit.ts';
import { createEvents } from './ui-timeline-events.ts';
import type { EventRef } from './event-keys.ts';
import { bindKeys } from './ui-timeline-keys.ts';
import type { RowView } from './ui-timeline-marks.ts';
import { createMenu } from './ui-timeline-menu.ts';
import { createPointer } from './ui-timeline-pointer.ts';
import { closeCard } from './ui-timeline-pop.ts';
import { createPoses } from './ui-timeline-poses.ts';
import { createRows } from './ui-timeline-rows.ts';
import { createRuler } from './ui-timeline-ruler.ts';
import { createSlots } from './ui-timeline-slots.ts';
import type { SlotRef } from './ui-timeline-slots.ts';
import { createSound } from './ui-timeline-sound.ts';
import { createTop } from './ui-timeline-top.ts';
import { createWin } from './ui-timeline-view.ts';
import type { RigGraph, RigTimeline, RigTimelineFactory } from './ui-types.ts';

/** 覚える物: 高さ（利用者が引いて決めた時だけ）。 */
const SIZE_KEY = 'assetmaker.rig.tl';
function readHeight(): number | null {
  try { const v = (JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as { h?: unknown } | null)?.h; return typeof v === 'number' && Number.isFinite(v) ? v : null; } catch { return null; }
}
function saveHeight(v: number | null): void {
  try { if (v === null) localStorage.removeItem(SIZE_KEY); else localStorage.setItem(SIZE_KEY, JSON.stringify({ h: v })); } catch { /* 書けなければ、開いている間だけ */ }
}

export const mountTimeline: RigTimelineFactory = (deps): RigTimeline => {
  const { store, stage, actions } = deps, keys = deps.keys ?? createKeySelection(), guide = deps.guide ?? null;

  // ---- 骨組み ----
  const tl = h('div', 'tl');
  tl.tabIndex = 0;
  tl.setAttribute('role', 'group');
  tl.setAttribute('aria-label', 'タイムライン');
  const grip = h('div', 'tl-grip');
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'horizontal');
  grip.setAttribute('aria-label', 'タイムラインの高さ');
  grip.title = '引く = 高さを変える・ダブルクリック = 中身に合わせる';
  const scroll = h('div', 'tl-scroll'), inner = h('div', 'tl-inner');
  const rulerEl = h('div', 'tl-ruler'), rulerLab = h('div', 'tl-lab tl-ruler-lab'), easeBtn = h('button', 'tl-easebtn');
  easeBtn.type = 'button';
  easeBtn.hidden = true;
  easeBtn.setAttribute('aria-haspopup', 'menu');
  easeBtn.setAttribute('aria-label', '選んだキーの間の動き方');
  easeBtn.append(h('span', 'tl-ease-w', 'キーの間の'), '動き方 ▾'); // 狭い幅では、前半を畳む
  rulerLab.append(easeBtn);
  const axisEl = h('div', 'tl-track tl-ruler-track');
  axisEl.tabIndex = 0;
  axisEl.setAttribute('role', 'slider');
  axisEl.setAttribute('aria-label', '時刻');
  axisEl.setAttribute('aria-valuemin', '0');
  const graphEl = h('div', 'tl-graph');
  graphEl.hidden = true;
  const ph = h('div', 'tl-ph'), phLane = h('div', 'tl-lane'), phLine = h('i', 'tl-ph-line');
  phLane.append(phLine);
  ph.append(phLane);
  const live = h('div', 'rg-sr');
  live.setAttribute('aria-live', 'polite');

  // ---- 部品 ----
  const ctx: TlCtx = {
    store, stage, actions, keys, guide, el: tl,
    save: (blob, name) => deps.save(blob, name),
    view: () => store.character?.view ?? store.template.view,
    family: () => store.character?.family ?? store.template.family,
    anim() {
      const id = store.view.animId, m = id ? store.motions.find((x) => x.id === id) : undefined;
      return m && !m.builtin ? m : null;
    },
    loose() { const a = ctx.anim(); return a !== null && !store.settled.motions.includes(a); },
    now: (a) => snapMotionTime(a, stage.time()),
    own: (a) => events.own(a),
    commit(next, label, refs) {
      // 計算が、中身の同じ新しい物を返した時（つなぎ目のキーを続けて 2 回消すなど）は、今の物そのものを渡す。store は積まずに、見せていた途中の姿を解くだけ
      const now = store.settled.motions.find((m) => m.id === next.id);
      store.commitMotion(now && JSON.stringify(now) === JSON.stringify(next) ? now : next, label);
      if (refs) keys.set(refs);
      renderNow();
      if (!document.activeElement || document.activeElement === document.body) ctx.focus(); // 押したボタンが小窓ごと消えた時も、続けてキーで触れるように
    },
    focus() { tl.focus({ preventScroll: true }); },
    say(text) { live.textContent = text; },
  };
  let width = 0, curT = stage.time(), graphOn = false, graph: RigGraph | null = null;
  const compact = (): boolean => width <= COMPACT_W;
  const pointer = createPointer(tl);
  const win = createWin(ctx, pointer, { inner, scroll, axis: axisEl });
  const events = createEvents(ctx, () => schedule());
  const rows = createRows(ctx, win, {
    compact, graph: () => graphOn, events: (a) => events.list(a),
    on: {
      down: onRowDown,
      enter(v, m, add) { if (!add && edit.only(m) && valueLabel(v)) openValue(v, m); else edit.pick(m, add); },
      menu(v, m, e) { const a = ctx.anim(); if (a) menu.row(v, m, e, snapMotionTime(a, win.time(e.clientX))); },
      add(what, from) { if (what === 'mouth') slots.addMouth(from); else if (what === 'slot') slots.add(from); else addEvent(stage.time()); },
    },
  });
  const edit = createEdit(ctx, win, pointer, rows, { inner, scroll, curve: focusCurve });
  const ruler = createRuler(ctx, win, pointer, edit, { track: axisEl, menu: (e, t) => menu.ruler(e, t) });
  const sound = createSound(ctx, win, pointer);
  const slots = createSlots(ctx, (id) => rows.show(id));
  const clip = createClip(ctx, () => top.sync());
  const poses = createPoses(ctx);
  const menu = createMenu(ctx, edit, clip, ruler, { valueLabel, value: openValue, event: addEvent });
  const top = createTop(ctx, {
    copy: clip.copy, paste: () => clip.paste(false), mirror: clip.mirrorNow, graph: () => setGraph(!graphOn), poses: (from) => poses.open(from),
    sound: () => { void sound.lay(); }, event: () => addEvent(stage.time()), slot: (from) => slots.add(from),
    all: () => { edit.all(); ctx.focus(); }, clearRange: ruler.clearRange, zoom: (d) => win.zoom(d > 0 ? ZOOM_STEP : 1 / ZOOM_STEP), full: win.full,
  }, () => { const s = clip.state(); return { graph: graphOn, paste: s, hasRange: !!store.view.range, zoomed: win.zoomed, canZoomIn: win.canZoomIn, sound: guide !== null }; });

  rulerEl.append(rulerLab, axisEl, ruler.bands);
  inner.prepend(win.bar, rulerEl, sound.el, rows.evEl, rows.rowsEl, graphEl, ph);
  scroll.append(inner);
  tl.append(grip, top.el, top.pop, scroll, live); // … の小窓は、上の行のすぐ次（Tab の順）
  deps.root.replaceChildren(tl);
  easeBtn.addEventListener('click', () => menu.ease(easeBtn));

  // ---- 行の上で押した ----
  /** 印の中身を選ぶ窓を持つ行の、その項目の字。 */
  function valueLabel(v: RowView): string | null {
    if (v.kind === 'flags') return '合図の名前を変える…';
    if (v.id === 'mouth') return '口の形を選ぶ…';
    if (!v.id.startsWith('s:')) return null;
    return v.kind === 'blocks' ? '出す絵を選ぶ…' : v.id.endsWith('|alpha') ? '透明度を変える…' : '描く順を変える…';
  }
  function openValue(v: RowView, m: Mark): void {
    const el = rows.elOf(v, m), back = (): void => { rows.focusAt(v.id, m.t); if (!tl.contains(document.activeElement)) ctx.focus(); };
    const from = el === v.track ? menu.at(axisEl.getBoundingClientRect().left + win.x(m.t), el.getBoundingClientRect().bottom) : el; // 細かい印（canvas）には要素が無いので、その印の下に
    if (v.kind === 'flags') events.rename(m.refs[0] as EventRef, from, back); else slots.edit(m.refs[0] as SlotRef, from, back);
  }
  function onRowDown(v: RowView, m: Mark | null, e: PointerEvent): void {
    if (pointer.busy) return; // 引いている間の 2 本目の指
    edit.flush();
    ctx.focus();
    if (!m) { edit.box(e); return; }
    if (e.shiftKey) { e.preventDefault(); edit.pick(m, true); return; }
    const again = edit.only(m) && valueLabel(v) !== null;
    if (!markSelected(m, keys.ids)) edit.pick(m, false);
    // 動かさなければ、その印だけを選ぶ。もう選んであった物なら、中身を選ぶ窓
    edit.move(e, m.t, () => { if (again) openValue(v, m); else edit.pick(m, false); });
  }
  /** 時刻 t に合図を打って、旗のそばに名前の窓を出す（M のキーは、窓を出さない）。 */
  function addEvent(t: number, ask = true): void {
    events.add(t, ask ? () => { const v = rows.views().find((x) => x.kind === 'flags'), m = v?.marks.find((x) => markSelected(x, keys.ids)); return v && m ? rows.elOf(v, m) : tl; } : undefined);
  }
  /** 「曲線…」: ③ の数値の欄の、変わり方と曲線の所（ui-ease.ts の [data-focus="curve"]）へ。見える所まで送ってフォーカスを渡すと、欄が曲線の箱（無ければ変わり方の札）へ移す。 */
  function focusCurve(): void {
    const at = [...document.querySelectorAll<HTMLElement>('[data-focus="curve"]')].find((x) => x.offsetParent !== null);
    if (!at) { actions.toast('曲線は、右の ③ の「選んだ骨」の欄で直せます'); return; }
    at.scrollIntoView({ block: 'nearest' });
    at.focus({ preventScroll: true });
  }

  // ---- グラフ ----
  function setGraph(on: boolean): void {
    if (on === graphOn || (on && !ctx.anim())) return;
    graphOn = on;
    graphEl.hidden = !on;
    rows.rowsEl.hidden = on;
    tl.classList.toggle('is-graph', on);
    applyHeight();
    if (on && !graph) {
      graph = mountGraph({
        root: graphEl, store, keys, onAxis: win.onChange,
        axis: () => { const label = inner.clientWidth - win.w; return { x: (t) => label + win.x(t), t: (x) => Math.min(win.dur, Math.max(0, win.now.from + (x - label - TRACK_PAD) / win.pps)), from: win.now.from, to: win.now.to, label }; },
        snap: (t) => { const a = ctx.anim(); return a ? snapMotionTime(a, t) : t; },
        seek: (t) => stage.seek(t),
      });
    }
    graph?.setActive(on);
    renderNow();
  }

  // ---- 高さ ----
  let wantH = readHeight();
  const rootH = (): number => tl.closest('.rg-root')?.clientHeight ?? 0;
  function applyHeight(): void {
    const on = graphOn || (wantH !== null && !compact());
    tl.classList.toggle('is-sized', on);
    tl.style.height = on ? `${fitHeight((compact() ? null : wantH) ?? OPEN_MAX_H, rootH())}px` : '';
    grip.hidden = compact();
    grip.setAttribute('aria-valuemin', String(CLOSED_H));
    grip.setAttribute('aria-valuemax', String(fitHeight(1e6, rootH())));
    grip.setAttribute('aria-valuenow', String(tl.offsetHeight));
    liftToast();
  }
  /** 知らせ（#toast）を、タイムラインのボタンに重ねず、すぐ上に出す（見えていない間は、いつもの所）。 */
  function liftToast(): void {
    const at = document.documentElement.style, y = store.view.studio && tl.offsetParent !== null ? window.innerHeight - tl.getBoundingClientRect().top + 12 : 0;
    if (y > 0) at.setProperty('--tl-toast', `${Math.round(y)}px`); else at.removeProperty('--tl-toast');
  }
  const setHeight = (v: number | null): void => { wantH = v === null ? null : fitHeight(v, rootH()); applyHeight(); };
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pointer.busy) return;
    const before = wantH, h0 = tl.offsetHeight;
    pointer.start(e, { both: true, cls: 'is-ns', move(p) { setHeight(h0 + e.clientY - p.y); }, end(moved) { if (moved) saveHeight(wantH); grip.focus({ preventScroll: true }); }, cancel() { setHeight(before); } });
  });
  grip.addEventListener('dblclick', () => { setHeight(null); saveHeight(null); });
  grip.addEventListener('keydown', (e) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    setHeight(tl.offsetHeight + (e.key === 'ArrowUp' ? ROW_H : -ROW_H));
    saveHeight(wantH);
  });

  // ---- 描く ----
  /** 描き直しの途中か（この間に変わった横の見え方は、続けて描くので、別には描き直さない）。 */
  let painting = false, raf = 0, axisRaf = 0;
  function renderNow(): void {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    top.sync();
    if (!store.view.studio) return;
    painting = true;
    try {
      win.sync();
      ruler.axis();
      sound.render();
      rows.render();
      showPicked();
      setTime(curT);
    } finally { painting = false; }
    if (!grip.hidden) grip.setAttribute('aria-valuenow', String(tl.offsetHeight));
  }
  /** 作り直しは 1 コマに 1 回にまとめる（引いている間の知らせの嵐で、毎回作り直さない）。 */
  function schedule(): void { raf ||= requestAnimationFrame(() => { raf = 0; renderNow(); }); }
  function showPicked(): void {
    ruler.select();
    easeBtn.hidden = !keys.refs.some((r) => isSmooth(r));
  }
  function setTime(t: number): void {
    phLine.style.left = leftAt(t, ctx.anim()?.duration ?? 1);
    ruler.time(t);
    // 拡大している時: 再生中は、見えていた線が出たら送る（自分で送って見ている所は、引き戻さない）。止まっている時は、時刻を動かしたら見える所へ
    const { from, to } = win.now, playing = store.view.playing, seen = curT >= from - 1e-6 && curT <= to + 1e-6, moved = t !== curT;
    curT = t;
    if (win.zoomed && moved && !pointer.busy && (seen || !playing)) win.reveal(t, playing);
    if (!playing) rows.roving();
  }

  // ---- 知らせ ----
  let shownId = ctx.anim()?.id ?? '', shownStudio = store.view.studio, last: readonly RigAnimation[] = store.motions, sig = '';
  /** 動きの中身ごとの、最後の選び。元に戻す・やり直すと、積んだ時と同じ中身（同じオブジェクト）が戻って来る。 */
  const kept = new WeakMap<RigAnimation, readonly AnyRef[]>();
  let shown = ctx.anim();
  function keep(): void { if (shown && shown === ctx.anim() && !ctx.loose()) kept.set(shown, keys.refs); }
  /** 積んだ中身が替わった。キーは時刻で指すので、時刻の動いた 1 手を元に戻したら、選びもその時の物に戻す（同じ時刻に来た別のキーを指さないように）。refs = 替わる前の選び。 */
  function follow(refs: readonly AnyRef[]): void {
    const a = ctx.anim(), was = shown, back = a && a !== was && refs.length ? kept.get(a) : undefined;
    shown = a;
    if (back && was && !sameKeyTimes(was, a!, refs)) keys.set(back); else prune();
    keep();
  }
  /** もう無いキーの選びを外す（自動の合図は、写した物の中で探す）。 */
  function prune(): void {
    const a = ctx.anim(), refs = keys.refs;
    if (!a || !refs.length) return;
    const base = refs.some((r) => r.kind === 'event') ? events.own(a) : a, left = pruneSelection(base, new Map(refs.map((r) => [refId(r), r])));
    if (left.size !== refs.length) keys.set([...left.values()]);
  }
  const offStore = store.subscribe((what) => {
    const refs = keys.refs;
    if (what === 'motions') {
      if (store.motions === last) return;
      last = store.motions;
      if (edit.emitting) return; // 引いている間の、自分の preview
      if (edit.active) edit.abort(); // 引いている間に、元に戻すなどで中身を替えられた
    }
    const v = store.view, id = ctx.anim()?.id ?? '';
    const next = `${v.onion}|${v.limitsOn}|${v.finish}|${v.trail}|${v.range?.join() ?? ''}|${v.playing}`;
    if (what === 'view' && id === shownId && v.studio === shownStudio) {
      if (next === sig) return; // 骨の選び・速さなど、ここに出ていない物
      const playing = sig.split('|')[5];
      sig = next;
      top.sync();
      ruler.range();
      if (String(v.playing) !== playing) rows.roving();
      return;
    }
    sig = next;
    const moved = id !== shownId, left = v.studio !== shownStudio && !v.studio;
    if (v.studio && id && (moved || v.studio !== shownStudio)) bound.enter(); // 開いた直後から、どこも押さずにキーが効く
    shownId = id;
    if (v.studio !== shownStudio) {
      shownStudio = v.studio;
      if (graphOn) graph?.setActive(v.studio);
      if (left) closeCard();
    }
    // 引いている途中で、スタジオが終わった・別の動きが開いた: 途中の姿を、積まないまま残さない（開いた動きの時刻と再生範囲には、前の動きの値を入れない）
    if (moved || left) { pointer.cancel(moved && !edit.active); if (keys.refs.length) keys.set([]); }
    if (moved) { curT = stage.time(); shown = ctx.anim(); keep(); } else if (what === 'motions' && !ctx.loose()) follow(refs);
    if (v.studio && id) schedule(); else top.sync();
  });
  const offKeys = keys.subscribe(() => { keep(); showPicked(); rows.select(); top.sync(); });
  const offTime = stage.onTime(setTime);
  win.onChange(() => {
    if (painting) return;
    axisRaf ||= requestAnimationFrame(() => { axisRaf = 0; if (!ctx.anim() || !store.view.studio) return; ruler.axis(); rows.axis(); sound.paint(); top.sync(); });
  });

  // ---- 幅・明暗 ----
  let sizeRaf = 0, away = false;
  const onSize = (): void => {
    sizeRaf ||= requestAnimationFrame(() => {
      sizeRaf = 0;
      const w = tl.clientWidth;
      if (w === 0) { away = true; liftToast(); return; }
      if (away) { away = false; bound.enter(); } // 動画などへ行って戻った時も、開いた直後と同じ（押したのは作業の札なので、このままだとキーが効かない）
      if (w !== width) { width = w; layout(); renderNow(); } else { applyHeight(); win.sync(); } // 縦のスクロールの棒が出て、時間軸だけが狭くなった時も
    });
  };
  function layout(): void {
    tl.classList.toggle('is-compact', compact());
    tl.style.setProperty('--tl-lab', `${compact() ? LABEL_W_NARROW : LABEL_W}px`);
    top.place(width);
    applyHeight();
  }
  const ro = new ResizeObserver(onSize);
  ro.observe(tl);
  ro.observe(axisEl);
  const root = tl.closest('.rg-root');
  if (root) ro.observe(root);
  /** 波形と細かい印は canvas なので、明暗が変わったら描き直す。 */
  const repaint = (): void => { requestAnimationFrame(() => { if (store.view.studio && ctx.anim()) { sound.paint(); rows.axis(); } }); };
  const dark = matchMedia('(prefers-color-scheme: dark)'), theme = new MutationObserver(repaint);
  dark.addEventListener('change', repaint);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // ---- キー ----
  const bound = bindKeys(tl, {
    busy: () => edit.holding || (ctx.loose() && !edit.active), // 後ろは、ステージで関節を引いている間（キーで少しずつ動かしている間は、続けて受ける）
    picked: () => keys.refs.length > 0,
    all: edit.all, copy: clip.copy, cut: clip.cut, duplicate: clip.duplicate,
    paste(mirror) { if (!clip.state().has) return false; clip.paste(mirror); return true; },
    remove() { if (!keys.refs.length) return false; edit.remove(); return true; },
    range: (side) => ruler.setRange(side, ctx.now(ctx.anim()!)),
    event: () => addEvent(stage.time(), false),
    graph: () => setGraph(!graphOn),
    zoom: (d) => win.zoom(d > 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
    jump: (to) => stage.seek(to === 'start' ? 0 : ctx.anim()!.duration),
    step(dir) { const a = ctx.anim()!, t = stepKeyTime(keyTimes(a), stage.time(), dir); if (t !== undefined) stage.seek(snapMotionTime(a, t)); },
    nudge(dir) { if (!keys.refs.length) return false; edit.nudge(dir); return true; },
    open() {
      const v = rows.views().find((x) => (x.kind === 'flags' || x.id === 'mouth') && x.marks.some(edit.only)), m = v?.marks.find(edit.only);
      if (!v || !m || !v.el.getClientRects().length) return false; // グラフの間、口の行は見えていない
      openValue(v, m);
      return true;
    },
    escape() { if (pointer.cancel()) return true; if (!keys.refs.length) return false; edit.clear(); return true; },
  }, () => store.view.studio && ctx.anim() !== null && tl.offsetParent !== null);
  // 引いている最中の右クリックでは、小窓を出さない（途中の姿に効いてしまい、離した後も残る）。まだ動かしていなければ（指の長押し）、引くのをやめて小窓に譲る
  tl.addEventListener('contextmenu', (e) => {
    if (!pointer.busy) return;
    if (pointer.far) { e.preventDefault(); e.stopPropagation(); } else pointer.cancel();
  }, true);
  // Shift+F10 などで、印でなくタイムライン全体から開いた時: 選んでいるキーの小窓を、再生の線の所に
  tl.addEventListener('contextmenu', (e) => {
    if (e.target !== tl || !ctx.anim()) return;
    e.preventDefault();
    const r = axisEl.getBoundingClientRect();
    menu.picked({ x: Math.min(r.right, Math.max(r.left, r.left + win.x(curT))), y: r.bottom }, ctx.now(ctx.anim()!));
  });

  width = tl.clientWidth;
  layout();
  renderNow();

  return {
    dispose() {
      offStore(); offKeys(); offTime(); bound.off();
      pointer.cancel(true);
      edit.dispose(); events.dispose(); sound.dispose(); top.dispose(); graph?.dispose();
      closeCard();
      ro.disconnect(); theme.disconnect();
      dark.removeEventListener('change', repaint);
      for (const r of [raf, axisRaf, sizeRaf]) if (r) cancelAnimationFrame(r);
      document.documentElement.style.removeProperty('--tl-toast');
      deps.root.replaceChildren();
    },
  };
};
