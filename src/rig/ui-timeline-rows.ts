// タイムラインの行（合図・口・全部・区分・骨・絵）: 見出し・開け閉め・印を押した所・フォーカス。印の要素は ui-timeline-marks.ts。
// 並びと印の中身が同じ行は、要素を使い回す（関節を引いている間も、変わった行だけが作り直される）。
import { allSlots, boneLabel, slotKey, slotLabel, slotsBackToFront } from './family.ts';
import type { EventKey } from './key-rows.ts';
import { snapMotionTime } from './motion-edit.ts';
import { slotKeys } from './slot-keys.ts';
import { blockAt, eventFlags, isBlock, rowMarks, slotRowsOf } from './timeline-lanes.ts';
import { adjacentMarkIndex, buildRows, hitMark, markSelected, rovingIndex, SLOTS_GROUP } from './timeline-model.ts';
import type { Mark, Row } from './timeline-model.ts';
import type { BoxRow } from './timeline-select.ts';
import type { RigAnimation } from './types.ts';
import { h, help } from './ui-motion-dom.ts';
import { ICON, iconBtn } from './ui-timeline-ctx.ts';
import type { Ghost, TlCtx } from './ui-timeline-ctx.ts';
import { makeView, moveBlocks, paintGhost, paintMarks, paintSelected } from './ui-timeline-marks.ts';
import type { RowView } from './ui-timeline-marks.ts';
import type { TlWin } from './ui-timeline-view.ts';

/** 行の上で起きた事の受け取り手（ui-timeline.ts がつなぐ）。 */
export interface RowsOn {
  /** 押した。mark = 当たった印・edge = 塊の左の端。 */
  down(v: RowView, mark: Mark | null, e: PointerEvent): void;
  /** Enter・Space で押した。 */
  enter(v: RowView, mark: Mark, add: boolean): void;
  /** 右クリック。 */
  menu(v: RowView, mark: Mark | null, e: MouseEvent): void;
  /** 見出しの ＋。 */
  add(what: 'event' | 'mouth' | 'slot', from: HTMLElement): void;
}
export interface TlRows {
  /** 行を入れる要素（グラフと入れ替わる）と、合図の行。 */
  readonly rowsEl: HTMLElement;
  readonly evEl: HTMLElement;
  render(): void;
  /** 横の見え方が変わった。 */
  axis(): void;
  /** 選びが変わった。 */
  select(): void;
  /** Tab で入る印を選び直す（行に 1 つ）。 */
  roving(): void;
  /** 引いている間の仮の場所（null = 終わり）。 */
  ghost(g: Ghost | null): void;
  /** 引いている間の、塊の行の中身。 */
  live(a: RigAnimation): void;
  /** 見えている行（上から）。 */
  views(): readonly RowView[];
  /** 見えている行の上下（.tl-inner の上からの px）と印。 */
  boxes(): BoxRow[];
  /** 印の要素（無ければ、その行）。 */
  elOf(v: RowView, m: Mark): HTMLElement;
  /** 行を開いて、見える所へ（絵のキーを足した後など）。 */
  show(rowId: string): void;
  /** 印へフォーカスする（見えている所に無ければ作ってから）。 */
  focusAt(rowId: string, t: number): void;
}

export function createRows(ctx: TlCtx, win: TlWin, o: { compact(): boolean; graph(): boolean; events(a: RigAnimation): { list: readonly EventKey[]; auto: boolean }; on: RowsOn }): TlRows {
  const { store, stage, keys } = ctx;
  const rowsEl = h('div', 'tl-rows');
  let openAll = false;
  const openGroups = new Set<string>();
  let list: { v: RowView; row: Row }[] = [];
  const pool = new Map<string, { v: RowView; head: string }>();
  let ghost: Ghost | null = null;
  /** まだ 1 つもキーが無い動きの「全部」の行に出す、次にすること。 */
  const empty = h('span', 'tl-empty', '関節を引くと、今の時刻にキーが付きます');

  // ---- 合図の行（いつも 1 つ作っておき、合図のある時だけ見せる）----
  const ev = makeView('events', 'flags', 'tl-line tl-evrow');
  ev.el.hidden = true;
  ev.label = '合図';
  {
    const lab = h('div', 'tl-lab');
    const add = iconBtn('tl-add', ICON.plus, '今の時刻に合図を打つ');
    add.addEventListener('click', () => o.on.add('event', add));
    lab.append(h('span', 'tl-lab-text', '合図'), help('ゲーム用の書き出しと、シートの\u00a0JSON\u00a0に入ります。薄い旗は、足の着く所などに自動で付く合図です。動かすか名前を変えると、自分の合図になります。', '合図'), add);
    ev.el.append(lab, ev.track);
  }
  listen(ev);

  /** その行の印の、選ばれている印の集まり（引いている間は、引き始めた時の物）。 */
  const idsOf = (v: RowView): ReadonlySet<string> => (ghost && v.kind !== 'blocks' ? ghost.ids : keys.ids);
  /** 骨の行の印を選んだら、その骨も選ぶ（ステージの印と右の欄が付いてくる）。選びに足す・外す時は、今の骨のまま。 */
  const pickBone = (v: RowView, mark: Mark | null, add: boolean): void => { if (mark && !add && v.id.startsWith('b:')) store.setView({ selectedBone: v.id.slice(2) }); };
  const wire = (v: RowView) => (b: HTMLButtonElement, i: number): void => {
    // キーボードの Enter・Space（click の detail が 0）だけここで受ける。マウスは track の pointerdown が受ける
    b.addEventListener('click', (e) => { if (e.detail !== 0) return; const m = v.marks[i]; o.on.enter(v, m, e.shiftKey); pickBone(v, m, e.shiftKey); });
    b.addEventListener('keydown', (e) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = ctx.anim();
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const j = adjacentMarkIndex(v.marks.length, i, e.key === 'ArrowLeft' ? -1 : 1);
      focusMark(v, j, snapMotionTime(a, v.marks[j].t));
    });
  };
  function focusMark(v: RowView, i: number, t: number): void {
    const m = v.marks[i];
    if (!m) return;
    stage.seek(t);
    if (!v.els[i - v.first]) { win.reveal(m.t); axis(); }
    v.els[i - v.first]?.focus({ preventScroll: true });
  }
  const paint = (v: RowView, a: RigAnimation): void => paintMarks(v, a, win, idsOf(v), ghost, wire(v));

  // ---- 押す ----
  function markAt(v: RowView, e: MouseEvent): Mark | null {
    if (v.kind === 'flags') {
      const at = v.els.indexOf((e.target as Element).closest<HTMLButtonElement>('.tl-flag')!);
      return at < 0 ? null : v.marks[v.first + at];
    }
    const x = win.laneX(e.clientX);
    return v.kind === 'blocks' ? blockAt(v.marks.filter(isBlock), x, win.dur, win.lane())?.block ?? null : hitMark(v.marks, x, win.dur, win.lane());
  }
  function listen(v: RowView): void {
    v.track.addEventListener('pointerdown', (e) => { if (e.button !== 0 || !ctx.anim()) return; const m = markAt(v, e); o.on.down(v, m, e); pickBone(v, m, e.shiftKey); });
    v.track.addEventListener('contextmenu', (e) => { if (!ctx.anim()) return; e.preventDefault(); o.on.menu(v, markAt(v, e), e); });
    if (v.kind === 'blocks') v.track.addEventListener('pointermove', (e) => {
      const hit = blockAt(v.marks.filter(isBlock), win.laneX(e.clientX), win.dur, win.lane());
      v.track.classList.toggle('at-edge', !!hit?.edge);
    });
  }

  // ---- 行を作る ----
  function headOf(row: Row): HTMLElement {
    const lab = h('div', 'tl-lab');
    lab.style.paddingLeft = `${4 + row.depth * 8}px`;
    if (row.expandable) {
      const x = h('button', 'tl-exp');
      x.type = 'button';
      x.innerHTML = ICON.chev;
      x.setAttribute('aria-expanded', String(row.expanded));
      x.setAttribute('aria-label', `${row.label}を${row.expanded ? '閉じる' : '開く'}`);
      x.classList.toggle('open', row.expanded);
      x.addEventListener('click', () => {
        const g = row.id.slice(2);
        if (row.kind === 'all') openAll = !openAll; else if (!openGroups.delete(g)) openGroups.add(g);
        render();
        rowsEl.querySelector<HTMLElement>(`[data-row="${CSS.escape(row.id)}"] .tl-exp`)?.focus();
      });
      lab.append(x);
    } else if (row.kind === 'bone' || row.kind === 'slot') lab.classList.add('tl-lab-bone');
    if (row.kind === 'bone') { lab.style.cursor = 'pointer'; lab.addEventListener('click', () => store.setView({ selectedBone: row.bones[0] })); }
    const text = h('span', 'tl-lab-text', row.label);
    if (row.sub) { const two = h('span', 'tl-lab-2'); two.append(text, h('span', 'tl-lab-sub', row.sub)); lab.append(two); } else lab.append(text);
    lab.title = row.sub ? `${row.label}・${row.sub}` : row.label;
    const what = row.kind === 'mouth' ? 'mouth' : row.id === `g:${SLOTS_GROUP}` ? 'slot' : null;
    if (what) {
      const add = iconBtn('tl-add', ICON.plus, what === 'mouth' ? '今の時刻に口の形を打つ' : '今の時刻に絵のキーを足す');
      add.addEventListener('click', () => o.on.add(what, add));
      lab.append(add);
    }
    return lab;
  }
  function viewFor(row: Row): RowView {
    const head = `${row.label}|${row.sub ?? ''}|${row.expandable}|${row.expanded}`, label = row.sub ? `${row.label}・${row.sub}` : row.label, hit = pool.get(row.id);
    if (hit && hit.head === head) return hit.v;
    if (hit) { hit.v.el.querySelector('.tl-lab')!.replaceWith(headOf(row)); hit.v.label = label; hit.head = head; return hit.v; }
    const v = makeView(row.id, row.slot?.kind === 'swap' ? 'blocks' : 'keys', `tl-row tl-${row.kind}`);
    v.el.dataset.row = row.id;
    v.label = label;
    v.el.append(headOf(row), v.track);
    listen(v);
    pool.set(row.id, { v, head });
    return v;
  }
  /** 絵の行の並び（手前の物が上）と、画面の名前。 */
  function slotNames(): { order: string[]; name(slot: string): string } {
    const c = store.character, t = store.template;
    const names = new Map(allSlots(c).map((d) => [slotKey(d), slotLabel(t, d)]));
    return { order: (c ? slotsBackToFront(c, t) : allSlots(null)).map(slotKey).reverse(), name: (s) => names.get(s) ?? s.replace(/^@/, '') };
  }

  /** フォーカスの居る印（作り直した後に、同じ所へ戻す）。 */
  function focused(): { id: string; t: number } | null {
    const at = document.activeElement;
    if (!(at instanceof HTMLButtonElement)) return null;
    for (const v of views()) { const k = v.els.indexOf(at); if (k >= 0) return { id: v.id, t: v.marks[v.first + k].t }; }
    return null;
  }
  function refocus(was: { id: string; t: number }): void {
    const v = views().find((x) => x.id === was.id);
    if (!v) return;
    let best = -1;
    v.els.forEach((_, k) => { const m = v.marks[v.first + k]; if (Math.abs(m.t - was.t) < 1e-4 || (best < 0 && markSelected(m, keys.ids))) best = k; });
    v.els[best]?.focus({ preventScroll: true });
  }

  function render(): void {
    const a = ctx.anim();
    if (!a) { rowsEl.replaceChildren(); list = []; ev.el.hidden = true; return; }
    const inside = ctx.el.contains(document.activeElement) && document.activeElement !== ctx.el, was = focused();
    const compact = o.compact();
    const events = compact ? { list: [], auto: false } : o.events(a);
    ev.el.hidden = events.list.length === 0;
    ev.marks = eventFlags(events.list);
    ev.auto = events.auto;
    if (!ev.el.hidden) paint(ev, a);
    if (!o.graph()) {
      const v = ctx.view(), f = ctx.family(), n = slotNames();
      const rows = buildRows({
        view: v, family: f, openAll, openGroups, compact, boneName: (b) => boneLabel({ view: v, family: f }, b),
        mouth: slotKeys(a, 'swap', 'mouth').length > 0, slots: slotRowsOf(a, n.order, n.name),
      });
      list = rows.map((row) => ({ row, v: viewFor(row) }));
      const els = new Set<Element>(list.map((x) => x.v.el));
      for (const e of [...rowsEl.children]) if (!els.has(e)) e.remove();
      let ref = rowsEl.firstElementChild;
      for (const { v: x } of list) { if (x.el === ref) ref = ref.nextElementSibling; else rowsEl.insertBefore(x.el, ref); }
      for (const { v: x, row } of list) { x.marks = rowMarks(a, row); paint(x, a); }
      const all = list.find((x) => x.row.kind === 'all');
      if (all && list.every((x) => x.v.marks.length === 0)) all.v.track.append(empty); else empty.remove();
    }
    roving();
    if (inside && !ctx.el.contains(document.activeElement)) { if (was) refocus(was); if (!ctx.el.contains(document.activeElement)) ctx.focus(); }
  }
  const views = (): RowView[] => [...(ev.el.hidden ? [] : [ev]), ...(o.graph() ? [] : list.map((x) => x.v))];

  function axis(): void {
    const a = ctx.anim();
    if (!a) return;
    const was = focused();
    for (const v of views()) paint(v, a);
    roving();
    if (was && !ctx.el.contains(document.activeElement)) { refocus(was); if (!ctx.el.contains(document.activeElement)) ctx.focus(); }
  }
  function roving(): void {
    const t = stage.time(), ids = keys.ids;
    for (const v of views()) {
      const at = rovingIndex(v.marks.slice(v.first, v.first + v.els.length), ids, t);
      v.els.forEach((b, k) => { const n = k === at ? 0 : -1; if (b.tabIndex !== n) b.tabIndex = n; });
    }
  }

  return {
    rowsEl, evEl: ev.el, render, axis, roving, views,
    select() {
      if (ghost) return; // 引いている間は、印の仮の場所のまま（離した時に作り直す）
      const a = ctx.anim();
      for (const v of views()) { if (v.dense && a) paint(v, a); else paintSelected(v, keys.ids); }
      roving();
    },
    ghost(g) {
      ghost = g;
      const a = ctx.anim();
      if (a) for (const v of views()) { if (v.dense) paint(v, a); else paintGhost(v, win, g); }
    },
    live(a) { for (const { v, row } of list) if (v.kind === 'blocks' && !o.graph()) moveBlocks(v, rowMarks(a, row), a, win, keys.ids, wire(v)); },
    boxes: () => views().map((v) => ({ top: v.el.offsetTop, bottom: v.el.offsetTop + v.el.offsetHeight, marks: v.auto ? [] : v.marks })),
    elOf: (v, m) => v.els[v.marks.indexOf(m) - v.first] ?? v.track,
    show(id) {
      if (id.startsWith('s:')) { openAll = true; openGroups.add(SLOTS_GROUP); }
      render();
      views().find((v) => v.id === id)?.el.scrollIntoView({ block: 'nearest' });
    },
    focusAt(id, t) {
      const v = views().find((x) => x.id === id), i = v ? v.marks.findIndex((m) => Math.abs(m.t - t) < 1e-4) : -1;
      if (v && i >= 0) v.els[i - v.first]?.focus({ preventScroll: true });
    },
  };
}
