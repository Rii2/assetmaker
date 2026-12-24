// タイムラインでキーを選ぶ・動かす・伸び縮み・消す・補間。直すのは key-ops.ts、ここは「引いている間は preview・離したら 1 手・Esc で元どおり」。
import { EASE_CHOICES } from './graph-model.ts';
import { deleteRefs, listRefs, moveRefs, refId, scaleRefs, setEaseRefs } from './key-ops.ts';
import { isEnd, isSmooth, isStart, openRows, rowId } from './key-rows.ts';
import { snapMotionTime } from './motion-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { AnyRef } from './pose-types.ts';
import { dragDt, pruneSelection, pxPerSec, selectMark } from './timeline-model.ts';
import type { Mark } from './timeline-model.ts';
import { isFixedMark, refsInBox, scaleFactor, selectionSpan, usedFactor } from './timeline-select.ts';
import type { Key, RigAnimation } from './types.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { h } from './ui-motion-dom.ts';
import { withOwn } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import type { TlPointer } from './ui-timeline-pointer.ts';
import type { TlRows } from './ui-timeline-rows.ts';
import type { TlWin } from './ui-timeline-view.ts';

const FIXED_MSG = '繰り返す動きの初めと終わりのキーは、時刻を動かせません（いつも同じ姿勢でつながります）';
/** キーで少しずつ動かした後、1 手にまとめるまでの間（ms）。 */
const NUDGE_REST = 500;
export interface TlEdit {
  /** 自分の preview を出している最中か（この知らせでは、行を作り直さない）。 */
  readonly emitting: boolean;
  /** キーを直している途中か（引いている・キーで少しずつ動かしている）。 */
  readonly active: boolean;
  /** キーを引いている・四角で選んでいる最中か。 */
  readonly holding: boolean;
  /** 印を選ぶ。add = 足す・外す。 */
  pick(m: Mark, add: boolean): void;
  /** この印（だけ）が選ばれているか。 */
  only(m: Mark): boolean;
  clear(): void;
  all(): void;
  /** 選んだキーを引いて動かす。anchor = つかんだ時刻・click = 動かさずに離した時。 */
  move(e: PointerEvent, anchor: number, click: () => void): void;
  /** 選びの帯の端を引く。反対の端を軸に伸び縮み。 */
  scale(e: PointerEvent, side: 'from' | 'to'): void;
  /** 空いた所から四角で選ぶ。押しただけなら、選びを外してその時刻へ。 */
  box(e: PointerEvent): void;
  /** キーで 1 コマずつ動かす・帯の端を動かす（続けて押した分は 1 手）。 */
  nudge(dir: -1 | 1): void;
  nudgeEnd(side: 'from' | 'to', dir: -1 | 1): void;
  /** キーで動かした分を、今すぐ 1 手にする。 */
  flush(): void;
  /** ほかの操作に中身を替えられた（元に戻すなど）。 */
  abort(): void;
  remove(): void;
  /** 補間の 5 種（名前は、数値の欄の札と同じ物）と「曲線…」。選びに、補間するキーが無ければ空。 */
  easeItems(): MenuItem[];
  dispose(): void;
}

/** 選びに合わせた手の名前（合図だけなら合図の言い方）。 */
const labelOf = (refs: readonly AnyRef[], key: string, event: string): string => (refs.length && refs.every((r) => r.kind === 'event') ? event : key);

export function createEdit(ctx: TlCtx, win: TlWin, pointer: TlPointer, rows: TlRows, o: { inner: HTMLElement; scroll: HTMLElement; curve(): void }): TlEdit {
  const { store, stage, keys, actions } = ctx;
  let emitting = false;
  const boxEl = h('div', 'tl-box');
  boxEl.hidden = true;
  o.inner.append(boxEl);

  /** 直している途中の控え。base = 直す土台（合図を触る時は、自動の合図を写した物）。 */
  interface Job { a0: RigAnimation; base: RigAnimation; refs0: readonly AnyRef[]; now: { anim: RigAnimation; refs: readonly AnyRef[] } | null; ids: ReadonlySet<string> }
  let job: Job | null = null;

  function begin(): Job | null {
    flush();
    const id = store.view.animId, a0 = store.settled.motions.find((m) => m.id === id), refs0 = keys.refs;
    if (!a0 || !refs0.length) return null;
    job = { a0, base: withOwn(ctx, a0, refs0), refs0, now: null, ids: new Set(refs0.map(refId)) };
    return job;
  }
  /** 途中の姿を出す（積まない）。to = 印の仮の時刻。 */
  function show(j: Job, r: { anim: RigAnimation; refs: readonly AnyRef[] }, to: (t: number) => number): void {
    j.now = r;
    emitting = true;
    rows.ghost({ ids: j.ids, to: (m) => (isFixedMark(j.a0, m) ? m.t : to(m.t)) }); // 選びを替える前に（印の色は、引き始めた時の選びのまま）
    try {
      store.previewMotion(r.anim === j.base ? j.a0 : r.anim);
      keys.set(r.refs);
    } finally { emitting = false; }
    rows.live(r.anim);
  }
  /** 元の姿に戻す（積まない）。 */
  function restore(j: Job): void {
    job = null;
    rows.ghost(null);
    if (store.previewing && store.settled.motions.includes(j.a0)) store.commitMotion(j.a0, '');
    keys.set(j.refs0);
  }
  function finish(j: Job, label: string): void {
    if (!j.now || j.now.anim === j.base) { restore(j); return; }
    job = null;
    rows.ghost(null);
    ctx.commit(j.now.anim, label, j.now.refs);
  }
  function drop(): void {
    const j = job, a = ctx.anim();
    job = null;
    rows.ghost(null);
    if (j && a) keys.set([...pruneSelection(a, new Map(j.refs0.map((r) => [refId(r), r]))).values()]);
  }
  const cancel = (outside: boolean): void => { if (outside) drop(); else if (job) restore(job); };

  // ---- 引いて動かす ----
  /** 動かせるキー（繰り返す動きの継ぎ目の 1 組は動かない）。 */
  const movable = (j: Job): AnyRef[] => j.refs0.filter((r) => !(j.a0.loop && isSmooth(r) && (isStart(r.t) || isEnd(r.t, j.a0.duration))));
  function warnFixed(j: Job): boolean {
    if (movable(j).length) return false;
    actions.toast(FIXED_MSG);
    return true;
  }
  function move(e: PointerEvent, anchor: number, click: () => void): void {
    const j = begin(), t0 = win.raw(e.clientX);
    const free = j ? movable(j).map((r) => r.t) : [], lo = Math.min(...free), hi = Math.max(...free);
    let told = false;
    pointer.start(e, {
      auto: (p, dt) => win.edge(p.x, dt),
      move(p) {
        if (!j) return;
        if (!free.length) { if (!told) { told = true; warnFixed(j); } return; }
        const d = j.a0.duration, w = win.lane();
        const dt = dragDt(anchor, (win.raw(p.x) - t0) * pxPerSec(d, w), d, w, lo, hi, p.alt ? (t) => t : (t) => snapMotionTime(j.a0, t));
        const r = moveRefs(j.base, j.refs0, dt);
        show(j, r, (t) => t + r.dt);
      },
      end(moved) {
        if (moved) { if (j) finish(j, labelOf(j.refs0, 'キーを動かす', '合図を動かす')); return; }
        job = null;
        click();
      },
      cancel,
    });
  }
  /** 帯の端を時刻 to へ持っていった姿。返す値 = 本当に動いた量（端で止まった時は、頼んだ量と違う）。 */
  function scaled(j: Job, side: 'from' | 'to', to: number): number {
    const s = selectionSpan(j.refs0)!, pivot = side === 'to' ? s.from : s.to, edge = s[side], want = scaleFactor(pivot, edge, to);
    const r = scaleRefs(j.base, j.refs0, pivot, want), f = usedFactor(j.refs0, r.refs, pivot, want);
    show(j, r, (t) => pivot + (t - pivot) * f);
    return pivot + (edge - pivot) * f - edge;
  }
  const SCALE_LABEL = 'キーの間を伸び縮みさせる';
  function scale(e: PointerEvent, side: 'from' | 'to'): void {
    const j = begin(), s = j && selectionSpan(j.refs0);
    if (!j || !s) { job = null; return; }
    const edge = s[side], t0 = win.raw(e.clientX);
    pointer.start(e, {
      cls: 'is-ew',
      auto: (p, dt) => win.edge(p.x, dt),
      move(p) {
        const t = edge + win.raw(p.x) - t0;
        scaled(j, side, p.alt ? t : snapMotionTime(j.a0, t));
      },
      end(moved) { if (moved) finish(j, SCALE_LABEL); else job = null; },
      cancel,
    });
  }

  // ---- キーで少しずつ ----
  let step: { j: Job; sum: number; label: string } | null = null;
  let rest = 0;
  function flush(): void {
    if (!step) return;
    const { j, label } = step;
    stopStep();
    finish(j, label);
  }
  function stopStep(): void {
    step = null;
    clearTimeout(rest);
    for (const t of ['keydown', 'pointerdown', 'blur'] as const) window.removeEventListener(t, onOther, true);
  }
  /** 続きでないキー・押した所・窓の切り替えの前に、1 手にしておく（元に戻すが、動かした分にちょうど効く）。 */
  function onOther(e: Event): void {
    if (e instanceof KeyboardEvent && (e.key === 'Shift' || (!e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')))) return;
    if (e instanceof KeyboardEvent && e.key === 'Escape') { const j = step?.j; stopStep(); if (j) restore(j); e.preventDefault(); e.stopPropagation(); return; }
    flush();
  }
  function stepBy(label: string, dir: -1 | 1, run: (j: Job, sum: number) => void): void {
    if (step && step.label !== label) flush();
    if (!step) {
      const j = begin();
      if (!j || warnFixed(j)) { job = null; return; }
      step = { j, sum: 0, label };
      for (const t of ['keydown', 'pointerdown', 'blur'] as const) window.addEventListener(t, onOther, true);
    }
    step.sum += dir * KEY_SNAP;
    run(step.j, step.sum);
    clearTimeout(rest);
    rest = window.setTimeout(flush, NUDGE_REST);
  }

  return {
    get emitting() { return emitting; },
    get active() { return job !== null; },
    get holding() { return pointer.busy && (job !== null || !boxEl.hidden); },
    pick(m, add) {
      const ids = selectMark(keys.ids, m, add), old = keys.refs.filter((r) => ids.has(refId(r))), have = new Set(old.map(refId));
      keys.set([...old, ...m.refs.filter((r) => ids.has(refId(r)) && !have.has(refId(r)))]);
    },
    only: (m) => keys.refs.length === m.refs.length && m.refs.every((r) => keys.ids.has(refId(r))),
    clear() { keys.set([]); },
    all() {
      const a = ctx.anim();
      if (!a) return;
      const seen = new Map<string, AnyRef>();
      const views = rows.views();
      for (const v of views) if (!v.auto) for (const m of v.marks) for (const r of m.refs) seen.set(refId(r), r);
      // グラフを出している間は、行が見えない。線の出ている骨（選んだ骨）のキーだけ・無ければ全部
      if (!views.some((v) => v.id === 'all')) { const b = store.view.selectedBone; for (const r of listRefs(a)) if (r.kind === 'bone' && (!b || r.bone === b)) seen.set(refId(r), r); }
      if (!seen.size) { actions.toast('まだキーがありません'); return; }
      keys.set([...seen.values()]);
      ctx.say(`${seen.size} 個のキーを選びました`);
    },
    move, scale,
    box(e) {
      const a = ctx.anim(), touch = e.pointerType === 'touch'; // 指で空いた所を引くのは、行を縦に送る動き（押しただけなら時刻へ）
      if (!a) return;
      const top = (): number => o.inner.getBoundingClientRect().top;
      const t0 = win.raw(e.clientX), y0 = e.clientY - top(), before = keys.refs, base = e.shiftKey ? before : [];
      pointer.start(e, {
        both: true,
        auto(p, dt) {
          if (touch) return false;
          const r = o.scroll.getBoundingClientRect(), over = p.y < r.top + 26 ? p.y - r.top - 26 : p.y > r.bottom - 8 ? p.y - r.bottom + 8 : 0, was = o.scroll.scrollTop;
          if (over) o.scroll.scrollTop += Math.max(-300, Math.min(300, over * 8)) * dt;
          return win.edge(p.x, dt) || o.scroll.scrollTop !== was;
        },
        move(p) {
          if (touch) return;
          const t1 = win.raw(p.x), y1 = p.y - top(), w = win.w, at = (t: number): number => Math.min(w, Math.max(0, win.x(t)));
          const xs = [at(t0), at(t1)].sort((x, y) => x - y), ys = [Math.max(0, Math.min(y0, y1)), Math.min(o.inner.offsetHeight, Math.max(y0, y1))];
          const lab = o.inner.clientWidth - w;
          boxEl.hidden = false;
          Object.assign(boxEl.style, { left: `${lab + xs[0]}px`, width: `${xs[1] - xs[0]}px`, top: `${ys[0]}px`, height: `${ys[1] - ys[0]}px` });
          const hit = refsInBox(rows.boxes(), { t0, t1, y0, y1 }, 4 / win.pps);
          for (const r of base) hit.set(refId(r), r);
          keys.set([...hit.values()]);
        },
        end(moved, p) {
          boxEl.hidden = true;
          if (moved) { if (keys.refs.length && !touch) ctx.say(`${keys.refs.length} 個のキーを選びました`); return; }
          if (e.shiftKey) return;
          keys.set([]);
          stage.seek(snapMotionTime(a, win.time(p.x)));
        },
        cancel() { boxEl.hidden = true; keys.set(before); },
      });
    },
    nudge(dir) {
      stepBy(labelOf(keys.refs, 'キーを動かす', '合図を動かす'), dir, (j, sum) => {
        const r = moveRefs(j.base, j.refs0, sum);
        if (step) step.sum = r.dt; // 端で止まったら、押した分をためない
        show(j, r, (t) => t + r.dt);
      });
    },
    nudgeEnd(side, dir) {
      stepBy(SCALE_LABEL, dir, (j, sum) => { const s = selectionSpan(j.refs0), did = s ? scaled(j, side, s[side] + sum) : 0; if (step) step.sum = did; });
    },
    flush,
    abort() {
      if (step) { stopStep(); drop(); return; }
      if (job) pointer.cancel(true);
    },
    remove() {
      const refs = keys.refs, a = ctx.anim();
      if (!a || !refs.length) return;
      ctx.commit(deleteRefs(withOwn(ctx, a, refs), refs), labelOf(refs, 'キーを消す', '合図を消す'), []);
    },
    easeItems() {
      const a = ctx.anim(), refs = keys.refs.filter((r) => isSmooth(r));
      if (!a || !refs.length) return [];
      const lists = openRows(a), found = new Set<string>();
      for (const r of refs) for (const k of (lists.get(rowId(r))?.keys ?? []) as readonly Key[]) if (Math.abs(k.t - r.t) < 1e-6) found.add(k.curve ? 'curve' : k.ease ?? 'inOut');
      const cur = found.size === 1 ? [...found][0] : null;
      return [
        ...EASE_CHOICES.map((x): MenuItem => ({ label: (cur === x.id ? '✓ ' : '') + x.label, run() { const now = ctx.anim(); if (now) ctx.commit(setEaseRefs(now, refs, x.id), 'キーの間の動き方を変える'); } })),
        { label: (cur === 'curve' ? '✓ ' : '') + '曲線…', run: o.curve },
      ];
    },
    dispose() { stopStep(); boxEl.remove(); },
  };
}
