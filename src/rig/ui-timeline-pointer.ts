// タイムラインで「引く」時の共通の道具: 押してから離すまで（しきい・1 コマに 1 回・端へ来たら送る・やめる）。
// 同時に引ける物は 1 つ。引いている間の 2 本目の指は見ない。何を直すかは、呼ぶ側（ui-timeline-edit.ts・-view.ts・-ruler.ts・-sound.ts）。
const DRAG_START_PX = 3;

export interface DragPoint { readonly x: number; readonly y: number; readonly alt: boolean; readonly shift: boolean }
export interface DragSpec {
  /** 引いた（しきいを越えてから。1 コマに 1 回まで・離した時の最後の位置でも必ず呼ぶ）。 */
  move(p: DragPoint): void;
  /** 離した。moved = 引いたか（false = 押しただけ）。 */
  end?(moved: boolean, p: DragPoint): void;
  /** やめた。outside = 元に戻すなど、ほかの操作に中身を替えられた（自分で元へ戻さない）。 */
  cancel?(outside: boolean): void;
  /** 引いている間、毎コマ呼ぶ（端で送る）。送ったら true（続けて move を呼ぶ）。 */
  auto?(p: DragPoint, dt: number): boolean;
  /** 押した所から、もう引いている事にする（時刻の線・取っ手）。 */
  now?: boolean;
  /** 縦に動いただけでも引いた事にする（四角の選び・高さ）。 */
  both?: boolean;
  /** 引いている間、.tl に付けるクラス。 */
  cls?: string;
}
export interface TlPointer {
  readonly busy: boolean;
  /** 押してから、しきいより動いたか（now の物も、動くまでは false）。 */
  readonly far: boolean;
  start(e: PointerEvent, spec: DragSpec): void;
  /** やめる。引いていなければ何もしない（false）。 */
  cancel(outside?: boolean): boolean;
}

const pointOf = (e: PointerEvent): DragPoint => ({ x: e.clientX, y: e.clientY, alt: e.altKey, shift: e.shiftKey });

export function createPointer(tl: HTMLElement): TlPointer {
  let cur: { id: number; spec: DragSpec; first: DragPoint; last: DragPoint; moved: boolean; far: boolean; dirty: boolean; raf: number; at: number } | null = null;

  function tick(now: number): void {
    const c = cur;
    if (!c) return;
    c.raf = 0;
    const dt = Math.min(0.05, Math.max(0, (now - c.at) / 1000));
    c.at = now;
    if (c.moved && c.spec.auto?.(c.last, dt)) c.dirty = true;
    if (c.dirty) { c.dirty = false; c.spec.move(c.last); }
    if (cur === c && c.moved && c.spec.auto) c.raf = requestAnimationFrame(tick);
  }
  function onMove(e: PointerEvent): void {
    const c = cur;
    if (!c || e.pointerId !== c.id) return;
    if (e.buttons === 0) { cancel(); return; } // 離した知らせが来なかった（ほかの窓の上で離したなど）。押していない指に付いて来ないように、やめる
    c.last = pointOf(e);
    const dx = Math.abs(c.last.x - c.first.x), dy = Math.abs(c.last.y - c.first.y);
    c.far ||= Math.max(dx, dy) >= DRAG_START_PX;
    if (!c.moved) {
      if (Math.max(dx, c.spec.both ? dy : 0) < DRAG_START_PX) return;
      begin(c);
    }
    // そのコマの 1 回目はすぐ・同じコマの続きは、次のコマで 1 回だけ
    if (c.raf && c.dirty) return;
    if (c.raf) { c.dirty = true; return; }
    c.spec.move(c.last);
    if (cur === c) { c.at = performance.now(); c.raf = requestAnimationFrame(tick); }
  }
  function begin(c: NonNullable<typeof cur>): void {
    c.moved = true;
    tl.classList.add('is-dragging', ...(c.spec.cls ? [c.spec.cls] : []));
  }
  function finish(): NonNullable<typeof cur> | null {
    const c = cur;
    cur = null;
    if (!c) return null;
    if (c.raf) cancelAnimationFrame(c.raf);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onStop);
    tl.classList.remove('is-dragging', ...(c.spec.cls ? [c.spec.cls] : []));
    return c;
  }
  function onUp(e: PointerEvent): void {
    const c = cur;
    if (!c || e.pointerId !== c.id) return;
    const p = pointOf(e);
    if (c.moved && (c.dirty || p.x !== c.last.x || p.y !== c.last.y)) { c.last = p; c.dirty = false; c.spec.move(p); }
    if (cur !== c) return; // move の中で、ほかの操作に取られた
    finish();
    c.spec.end?.(c.moved, p);
  }
  function onStop(e: PointerEvent): void { if (e.pointerId === cur?.id) cancel(); }
  function cancel(outside = false): boolean {
    const c = finish();
    c?.spec.cancel?.(outside);
    return c !== null;
  }

  return {
    get busy() { return cur !== null; },
    get far() { return cur?.far ?? false; },
    start(e, spec) {
      if (cur) return;
      e.preventDefault(); // 字の選び・フォーカスの移りを止める
      const p = pointOf(e);
      cur = { id: e.pointerId, spec, first: p, last: p, moved: false, far: false, dirty: false, raf: 0, at: performance.now() };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onStop);
      if (spec.now) { begin(cur); spec.move(p); }
    },
    cancel,
  };
}
