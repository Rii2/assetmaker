// タイムラインで押した・引いた先: 目印・衣装・表情・口・まとめて・四角で選ぶ・再生範囲。引いた先の計算は ui-tl-drag.ts。
// 前からの物（カット・動き・セリフ・音・キーを 1 つだけ引く・時刻を送る）は ui-timeline.ts。
import { h } from '../rig/ui-motion-dom.ts';
import type { Pick, SceneStore } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { buildRows, isPicked, isPointPicked, pickOf, pickOfPoint, snapHit, snapTargets, snapTo, stepFor } from './timeline-model.ts';
import type { TlBlock, TlPoint, TlRow } from './timeline-model.ts';
import type { SceneProject } from './types.ts';
import { dragFace, dragGroup, dragMouthEdge, dragPoint, resizeFace } from './ui-tl-drag.ts';
import type { Dragged } from './ui-tl-drag.ts';
import { pickOfRef, rangeOf, rectRefs, refOf, refOfPick, refStart, removeRefs, sameGroup, sameRef, toggleRef } from './ui-tl-model.ts';
import type { TlRef } from './ui-tl-model.ts';

export interface GestureHost {
  store: SceneStore;
  /** 四角を出す所と、行の入れ物。 */
  inner: HTMLElement; rowsBox: HTMLElement;
  rows(): readonly TlRow[];
  /** 1 秒の画素。 */
  z(): number;
  timeAt(clientX: number): number;
  /** 時刻 → その時刻を含むコマ。 */
  frameAt(t: number): number;
  seek(frame: number): void;
  /** 付いた相手の縦線（null = 消す）。 */
  guide(t: number | null): void;
  /** 再生範囲を選んだ（「このカットを繰り返す」より、こちらが効く）。 */
  ranged(): void;
  /** もう一度押した: 名前・形・時刻を直す小窓を開く。 */
  open(): void;
  redraw(): void;
  say(msg: string): void;
}
/** 押してから離すまで。 */
export interface Gesture {
  /** 作品を差し替えながら引く（その間は、縮尺と行の並びを変えない）。 */
  readonly edits: boolean;
  /** 上下に引いても始まる（四角）。 */
  readonly free?: boolean;
  move(e: PointerEvent): void;
  /** 離した。moved = 引いた。 */
  drop(moved: boolean): void;
  /** 引いている途中でやめた。 */
  undo(): void;
}
export interface Gestures {
  /** 押した物に合う動き。null = 前からの物。 */
  press(e: PointerEvent, el: HTMLElement, row: TlRow | undefined, onRuler: boolean): Gesture | null;
  /** キーボードで押した（旗・◆・表情・口）。 */
  key(key: string, row: TlRow | undefined, shift: boolean): void;
  /** 複数選び（2 つ以上の時だけ。1 つなら store の選び）。 */
  many(): readonly TlRef[];
  /** 集まりに入っている物（`種類:id`。四角を引いている間は、いま掛かっている物）。 */
  marked(): ReadonlySet<string>;
  clear(): void;
}
const NOTHING: Gesture = { edits: false, move() {}, drop() {}, undo() {} };
/** 旗の、四角に掛かる幅と、塊の右の端で長さを引ける幅（画素）。 */
const FLAG = 14;
const EDGE = 7;

export function createGestures(host: GestureHost): Gestures {
  const { store } = host;
  /** 複数選びと、それを選んだ時の store の選び（ほかの所で選び替わったら、集まりは解ける）。 */
  let list: readonly TlRef[] = []; let at: Pick | null = null;
  let caught: readonly TlRef[] | null = null; // 引いている四角に、いま掛かっている物
  const many = (): readonly TlRef[] => {
    if (list.length && store.view.pick !== at) list = [];
    if (list.some((r) => refStart(store.project, r) === null)) list = list.filter((r) => refStart(store.project, r) !== null);
    if (list.length < 2) list = [];
    return list;
  };
  /** 足し引きの元: 集まりか、いま選んでいる 1 つ。 */
  const held = (pick: Pick, cutId: string): readonly TlRef[] => { const m = many(); const one = m.length ? null : refOfPick(pick, cutId); return one ? [one] : m; };
  /** refs を選ぶ（store には lead を渡す。1 つなら右の欄の段も合わせる）。 */
  function choose(refs: readonly TlRef[], lead: TlRef | undefined): void {
    if (!lead) { list = []; store.setView({ pick: { kind: 'none' } }); host.redraw(); return; }
    const pick = pickOfRef(lead);
    store.setView({ cutId: lead.cutId ?? store.view.cutId, pick, ...(refs.length === 1 ? { step: stepFor(pick, store.project) } : {}) });
    list = refs.length > 1 ? refs : []; at = store.view.pick; host.redraw();
  }
  const pickAt = (pick: Pick, cutId: string | null): void => { list = []; store.setView({ cutId: cutId ?? store.view.cutId, pick, step: stepFor(pick, store.project) }); host.redraw(); };
  /** 旗・◆ を選んで、その時刻へ移る（カットの終わりちょうどの ◆ なら、そのカットの最後のコマへ。次のカットの頭ではない）。 */
  function pickPoint(x: TlPoint): void {
    const l = layoutOf(store.project); const s = x.cutId === null ? null : spanOfCut(l, x.cutId);
    host.seek(Math.min((s ? s.start + s.frames : l.frames) - 1, Math.round(x.at * store.project.fps))); pickAt(pickOfPoint(x), x.cutId);
  }
  /** 口の塊を選んで、押した所（その塊の中のコマ）へ移る = 中央の絵が、その口になる。 */
  function pickMouth(b: TlBlock, t: number): void {
    const fps = store.project.fps; const lo = Math.ceil(b.start * fps - 1e-6); const hi = Math.ceil(b.end * fps - 1e-6) - 1;
    pickAt(pickOf(b), b.cutId); host.seek(Math.max(lo, Math.min(Math.max(lo, hi), host.frameAt(t))));
  }

  // ---- 引く物 ----
  interface From { e: PointerEvent; z: number; base: SceneProject; view: { cutId: string; pick: Pick; frame: number } }
  const from = (e: PointerEvent): From => { const v = store.view; return { e, z: host.z(), base: store.project, view: { cutId: v.cutId, pick: v.pick, frame: v.frame } }; };
  const tol = (e: PointerEvent, z: number): number => (e.altKey ? 0 : 7 / z);
  const now = (): number => store.view.frame / store.project.fps;
  /** 作品を差し替えながら引く。calc = 引いた秒 → 引いた先（null か stuck = 置けない所。前の所のまま待つ）。 */
  function editing(f: From, calc: (dt: number, tol: number) => Dragged | null, o: { idle?(): void; after?(): void } = {}): Gesture {
    let last: Dragged | null = null;
    return {
      edits: true,
      move(e) {
        const r = calc((e.clientX - f.e.clientX) / f.z, tol(e, f.z));
        if (!r || r.stuck) { host.guide(null); return; }
        last = r; store.preview(r.next); host.guide(r.next === f.base ? null : r.snap);
        if (r.pick) store.setView({ pick: r.pick });
        if (r.frame !== undefined) host.seek(r.frame);
      },
      drop(moved) {
        if (!moved) { o.idle?.(); return; }
        if (!last) { store.cancelPreview(); return; }
        store.commit(last.next, last.label);
        if (last.pick) store.setView({ pick: last.pick });
        o.after?.();
      },
      undo() { store.cancelPreview(); store.setView({ cutId: f.view.cutId, pick: f.view.pick, frame: f.view.frame }); },
    };
  }
  /** 目印は拍・カットの端と同じ並び（marks）に入っているので、引く物を除いて行を作り直す。 */
  const without = (refs: readonly TlRef[]): readonly TlRow[] => (refs[0]?.kind === 'marker' ? buildRows(removeRefs(store.project, refs), store.view.cutId, layoutOf(store.project), store.view.pick) : host.rows());

  function group(f: From, grab: TlRef, x: { start: number; end: number }, keep: boolean): Gesture {
    const all = many(); const mates = all.filter((r) => sameGroup(r, grab)); const rows = without(mates); const keys = new Set(mates.map((r) => r.id)); const ph = now();
    return editing(f, (dt, tl) => dragGroup(f.base, mates, { kind: grab.kind, ...x }, dt, snapTargets(rows, ph, keys, grab.kind === 'marker' ? x.start : undefined), tl), {
      idle: () => { if (!keep) choose([grab], grab); }, // 引かずに離したら、押した 1 つだけにする
      after: () => { if (mates.length < all.length) host.say('一緒に動かせるのは、同じカットの、同じ種類の物だけです'); },
    });
  }
  function point(f: From, x: TlPoint): Gesture {
    const again = isPointPicked(f.view.pick, x); const ref = refOf(x);
    pickPoint(x);
    const rows = without(ref ? [ref] : []); const ph = now();
    return editing(f, (dt, tl) => dragPoint(f.base, x, dt, snapTargets(rows, ph, x.key, x.at), tl), { idle: () => { if (again) host.open(); } });
  }
  function face(f: From, b: TlBlock, grip: boolean): Gesture {
    const t = host.timeAt(f.e.clientX); const rows = host.rows();
    pickAt(pickOf(b), b.cutId); if (!grip) host.seek(host.frameAt(t));
    const targets = snapTargets(rows, now(), b.key);
    return editing(f, (dt, tl) => (grip ? resizeFace : dragFace)(f.base, b, dt, targets, tl));
  }
  /** 口: 境目なら境目を動かし、塊の中なら時刻を送る。引かなければ、押した塊を選ぶ（もう選んでいたら、形を選ぶ）。 */
  function mouth(f: From, row: TlRow, b: TlBlock, edge: number | null): Gesture {
    const again = isPicked(f.view.pick, b); const t = host.timeAt(f.e.clientX);
    pickMouth(b, t);
    const idle = (): void => { if (again) host.open(); };
    if (edge !== null) return editing(f, (dt) => dragMouthEdge(f.base, b.cutId!, b.id, edge, dt), { idle });
    const lo = Math.ceil(row.blocks[0].start * store.project.fps - 1e-6); const hi = Math.ceil(row.blocks[row.blocks.length - 1].end * store.project.fps - 1e-6) - 1;
    return { edits: false, move(e) { host.seek(Math.max(lo, Math.min(hi, host.frameAt(host.timeAt(e.clientX))))); }, drop(moved) { if (!moved) idle(); }, undo() { host.seek(f.view.frame); } };
  }
  function range(f: From): Gesture {
    const fps = store.project.fps; const frames = layoutOf(store.project).frames; const targets = snapTargets(host.rows(), now(), ''); const old = store.view.range;
    const edge = (e: PointerEvent): number => snapTo(host.timeAt(e.clientX), targets, tol(e, f.z)); const a = edge(f.e);
    return {
      edits: false,
      move(e) { const b = edge(e); store.setView({ range: rangeOf(Math.round(a * fps), Math.round(b * fps), frames) }); host.guide(snapHit(targets, b)); },
      // 「このカットを繰り返す」より範囲が効くのは、離して決まった時（途中でやめたら、繰り返す先は前のまま）
      drop(moved) { if (moved) host.ranged(); else host.seek(host.frameAt(host.timeAt(f.e.clientX))); },
      undo() { store.setView({ range: old }); },
    };
  }
  /** 四角で選ぶ。前の選びとは入れ替わる（足すのは Shift＋押す）。 */
  function rect(f: From): Gesture {
    const box = h('div', 'st-rect'); const o0 = host.inner.getBoundingClientRect(); const x0 = f.e.clientX - o0.left; const y0 = f.e.clientY - o0.top; const t0 = host.timeAt(f.e.clientX);
    let hits: readonly TlRef[] = [];
    return {
      edits: false, free: true,
      move(e) {
        const o = host.inner.getBoundingClientRect(); const x = e.clientX - o.left; const y = e.clientY - o.top;
        if (!box.isConnected) host.inner.append(box);
        Object.assign(box.style, { left: `${Math.min(x0, x)}px`, top: `${Math.min(y0, y)}px`, width: `${Math.abs(x - x0)}px`, height: `${Math.abs(y - y0)}px` });
        // 上に付いている目盛りと目印の後ろに隠れた行は、掛かっても選ばない
        const kids = [...host.rowsBox.children].map((c) => c.getBoundingClientRect()); const flags = host.rows()[0]?.kind === 'marks'; const pin = flags ? kids[0].bottom : host.inner.firstElementChild!.getBoundingClientRect().bottom;
        const bounds = kids.map((r, i) => ({ top: (flags && i === 0 ? r.top : Math.max(r.top, pin)) - o.top, bottom: r.bottom - o.top }));
        hits = rectRefs(host.rows(), bounds, t0, host.timeAt(e.clientX), y0, y, FLAG / f.z);
        caught = hits; host.redraw();
      },
      drop(moved) {
        box.remove(); caught = null;
        if (moved) choose(hits, hits.find((r) => r.cutId === null || r.cutId === store.view.cutId) ?? hits[0]);
      },
      undo() { box.remove(); caught = null; host.redraw(); },
    };
  }

  const keyOf = (el: HTMLElement): string | undefined => el.closest<HTMLElement>('[data-key]')?.dataset.key;
  return {
    press(e, el, row, onRuler) {
      if (onRuler) return e.shiftKey ? range(from(e)) : null;
      const f = from(e); const key = keyOf(el); const edge = el.closest<HTMLElement>('.st-medge');
      const x = row?.points?.find((k) => k.key === key); const b = row?.blocks.find((k) => k.key === key); const ref = refOf(x ?? b);
      if (e.shiftKey && !x && !b && !edge && !el.closest('.st-key')) return rect(f);
      if (ref) {
        const place = x ? { start: x.at, end: x.at } : { start: b!.start, end: b!.end };
        if (e.shiftKey) {
          const cur = held(f.view.pick, f.view.cutId);
          const next = toggleRef(cur, ref); const added = next.length > cur.length;
          if (added && next.length === 1) list = []; // 1 つ目は、ふつうに押したのと同じ
          else { choose(next, added ? ref : next[next.length - 1]); return added ? group(f, ref, place, true) : NOTHING; }
        } else if (many().some((r) => sameRef(r, ref))) return group(f, ref, place, false);
      }
      list = []; host.redraw();
      if (x) return point(f, x);
      if (edge && row) { const i = Number(edge.dataset.i); const r = edge.getBoundingClientRect(); const right = e.clientX >= r.left + r.width / 2; const own = row.blocks.find((k) => k.i === (right ? i : i - 1)) ?? row.blocks.find((k) => k.i === i)!; return mouth(f, row, own, i); }
      if (b?.kind === 'mouth') return mouth(f, row!, b, null);
      if (b?.kind === 'face') { const r = el.closest('.st-b')!.getBoundingClientRect(); return face(f, b, r.right - e.clientX <= Math.min(EDGE, r.width / 3)); }
      return null;
    },
    key(key, row, shift) {
      const x = row?.points?.find((k) => k.key === key); const b = row?.blocks.find((k) => k.key === key); const ref = refOf(x ?? b);
      if (shift && ref) { const cur = held(store.view.pick, store.view.cutId); const next = toggleRef(cur, ref); choose(next, next.length > cur.length ? ref : next[next.length - 1]); return; }
      if (x) { if (isPointPicked(store.view.pick, x)) host.open(); else pickPoint(x); }
      else if (b?.kind === 'mouth') { if (isPicked(store.view.pick, b)) host.open(); else pickMouth(b, b.start); }
      else if (b) { pickAt(pickOf(b), b.cutId); host.seek(Math.ceil(b.start * store.project.fps - 1e-6)); }
    },
    many, clear() { list = []; },
    marked: () => new Set((caught ?? many()).map((r) => `${r.kind}:${r.id}`)),
  };
}
