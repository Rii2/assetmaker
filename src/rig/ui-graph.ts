// グラフ: 選んだ骨の値を、時刻と値の線で出して直す（タイムラインの「グラフ」の間、行の所と入れ替わりで出る）。仕様 docs/assetmaker/pro-ui-spec.md §4.2。
// ここは、何を出すかと、引く・押す・キーの操作。描くのは ui-graph-draw.ts・計算は graph-model.ts・見せて決めるのは motion-gesture.ts（引いている間は見せるだけ・離したら 1 手）。
// 横はタイムラインの軸（deps.axis）。今の時刻の線は、タイムラインが上に重ねる（ここは時刻を知らない）。
import { sampleAnimation } from './anim.ts';
import { isFaceControl } from './family.ts';
import { axisOf, bendRefs, bendTo, dragKeys, fitAxis, hitPoint, moveHandle, pointsIn, propsOf, reach, snap45, VALUES, withUnit } from './graph-model.ts';
import type { GraphPoint, ValueAxis } from './graph-model.ts';
import { deleteRefs, refExists, refId } from './key-ops.ts';
import { EPS_T } from './key-rows.ts';
import { limitsFor, widenLimits } from './limits.ts';
import { motionGesture } from './motion-gesture.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { AnyRef } from './pose-types.ts';
import type { BoneProp, Key, RigAnimation } from './types.ts';
import { graphView } from './ui-graph-draw.ts';
import type { GraphKnob, GraphLine } from './ui-graph-draw.ts';
import { arrowStep } from './ui-num-field.ts';
import type { RigGraphFactory, RigTimeAxis } from './ui-types.ts';

/** 点・取っ手をつかめる広さ（画素）。点のすぐ上は点・その外は取っ手・もう少し外は点。指で触る時は 2 倍。 */
const NEAR = 5, KNOB = 9, FAR = 9;
const NO_TIME = 'つなぎ目のキーなので、時刻は動きません', NO_DELETE = 'つなぎ目のキーは、間のキーを全部消すと消えます';

/** 線を出す種類（顔のつまみは、ずらすだけなので別に覚える）と、目盛りを出す種類（最後に触った物）。画面を閉じるまで覚える。 */
const shown = { bone: new Set<BoneProp>(['rot']), face: new Set<BoneProp>(['tx', 'ty']) };
let main: BoneProp = 'rot';

interface Pull { id: number; x0: number; y0: number; x: number; y: number; shift: boolean; moved: boolean; before: readonly AnyRef[] }
/** 一緒に動く、この骨のキー（refs）と、そのままの物（others）。lo・hi = 値を動かす物の下と上・see = そのうち見えている物の下と上・lim = 動かせる範囲。 */
interface Group { refs: readonly AnyRef[]; others: readonly AnyRef[]; kind: BoneProp; lo: number; hi: number; see: readonly [number, number]; lim: readonly [number, number] }
/** 点を引く（t = つかんだ点の今の時刻）。 */
interface PointPull extends Pull { what: 'point'; pt: GraphPoint; had: boolean; group: Group; t: number }
interface KnobPull extends Pull { what: 'knob'; knob: GraphKnob; ref: AnyRef }
interface RectPull extends Pull { what: 'rect' }

export const mountGraph: RigGraphFactory = ({ root, store, keys, axis, onAxis, snap, seek }) => {
  const g = motionGesture(store);
  /** 押したのに、まだキーが無くて線が出ない種類。 */
  let asked: BoneProp | null = null;
  const view = graphView((kind) => {
    const set = shownFor();
    asked = null;
    if (!set.delete(kind)) { set.add(kind); main = kind; asked = kind; }
    draw();
  });
  const { el, svg } = view;
  root.append(el);

  // ---- 何を出すか ----
  let active = false, raf = 0, X: RigTimeAxis = { x: (t) => t, t: (x) => x, from: 0, to: 0, label: 0 }; // 描くたびに取り直す
  let lines: GraphLine[] = [], points: GraphPoint[] = [], knobs: GraphKnob[] = [];
  /** 引いている間・矢印の途中の、縦の幅（動かすたびに縮尺が変わらないように、止めておく）。base = 始めた時の幅・frozen = 描く幅（base を、動かしている物が入るだけ広げた物）。 */
  let base = new Map<BoneProp, ValueAxis>(), frozen = base;
  /** なぜ動かないか、などの知らせ。次に触ると消える。 */
  let hint = '';
  const later = (): void => { if (active && !raf) raf = requestAnimationFrame(draw); };
  const bone = (): string | null => store.view.selectedBone;
  const shownFor = (): Set<BoneProp> => { const b = bone(); return b !== null && isFaceControl(b) ? shown.face : shown.bone; };
  const refAt = (kind: BoneProp, t: number): AnyRef => ({ kind: 'bone', bone: bone()!, prop: kind, t });
  const baseOf = (kind: BoneProp): ValueAxis => base.get(kind) ?? fitAxis(kind, []);
  const freeze = (): void => { base = new Map(lines.map((l) => [l.kind, l.ax])); frozen = new Map(base); };

  function draw(): void {
    cancelAnimationFrame(raf);
    raf = 0;
    if (!active || !view.open) return;
    X = axis();
    const a = g.motion(), b = bone(), props = b ? propsOf(b) : [], on = props.filter((k) => shownFor().has(k));
    const own = (kind: BoneProp): readonly Key[] => a?.tracks.find((tr) => tr.bone === b && tr.prop === kind)?.keys ?? [];
    const live = on.filter((k) => own(k).length > 0), lead = live.length ? live : on;
    if (lead.length && !lead.includes(main)) main = lead[lead.length - 1];
    lines = [...on].sort((p, q) => Number(p === main) - Number(q === main)).map((kind) => ({ kind, keys: own(kind), ax: frozen.get(kind) ?? fitAxis(kind, own(kind), X.from, X.to) }));
    ({ points, knobs } = view.paint({ bone: b, axis: X, lines, ids: keys.ids, props, on, main }));
    view.say(!b ? '骨を選ぶと、線で直せます' : live.length ? '' : !on.length ? `左の「${VALUES[props[0]].label}」${props.length > 1 ? 'など' : ''}を押すと、線が出ます`
      : `この骨の「${on.map((k) => VALUES[k].label).join('・')}」には、まだキーがありません。数を入れるか、◆ を押すと打てます`, readText());
  }
  /** 右上の小さい字: 知らせ・押したのに線の出ない種類のわけ → つかんだ点・選んだ点の時刻と値 → 選んだ数。 */
  function readText(): string {
    if (hint) return hint;
    if (asked && lines.some((l) => l.keys.length) && lines.some((l) => l.kind === asked && !l.keys.length)) return `「${VALUES[asked].label}」には、まだキーがありません`;
    const mine = split(keys.refs).mine, n = mine.length, p = pull;
    const one = p?.what === 'point' ? points.find((q) => q.kind === p.pt.kind && Math.abs(q.t - p.t) <= EPS_T) : n === 1 ? points.find((q) => q.id === refId(mine[0])) : undefined;
    if (one) {
      const lim = one.kind === 'rot' ? (p?.what === 'point' ? p.group : nudge?.group)?.lim ?? limitOf('rot', [one.t]) : null; // 引いている間は、引き始めた時の範囲のまま
      return `${one.t.toFixed(2)} 秒・${VALUES[one.kind].label} ${withUnit(one.kind, one.v)}${lim && (one.v <= lim[0] || one.v >= lim[1]) ? '（可動域の端）' : ''}${n > 1 ? `・${n} 個` : ''}`;
    }
    return n ? `${n} 個を選んでいます` : '';
  }

  // ---- 直す相手 ----
  /** 可動域（顔のつまみは -100〜100 %）。数値の欄と同じ物 = 時刻 ts のキーの姿勢で広げた物（いくつもあれば、全部が入る広さ）。無ければ null。 */
  function limitOf(kind: BoneProp, ts: readonly number[]): readonly [number, number] | null {
    const b = bone(), a = g.motion();
    if (!b || !a) return null;
    if (isFaceControl(b)) return [-1, 1];
    const lims = limitsFor(store.template), own = kind === 'rot' && store.view.limitsOn ? lims[b] : undefined;
    return !own ? null : ts.map((t) => widenLimits(lims, sampleAnimation(a, t))[b]).reduce((p, q) => [Math.min(p[0], q[0]), Math.max(p[1], q[1])], own);
  }
  /** 選んでいるキーを、この骨の物と、ほかの物に分ける。 */
  function split(refs: readonly AnyRef[]): { mine: AnyRef[]; others: AnyRef[] } {
    const b = bone(), own = (r: AnyRef): boolean => r.kind === 'bone' && r.bone === b;
    return { mine: refs.filter(own), others: refs.filter((r) => !own(r)) };
  }
  function groupOf(kind: BoneProp): Group {
    const { mine, others } = split(keys.refs), ids = new Set(mine.map(refId));
    const own = (lines.find((l) => l.kind === kind)?.keys ?? []).filter((k) => ids.has(refId(refAt(kind, k.t)))), vs = own.map((k) => k.v);
    // 拡大していて見えていない物は、縦の幅に入れない（引き始めた途端に、その値まで幅が広がって、つかんだ点が指の所から飛ばないように）
    const seen = points.filter((q) => q.kind === kind && ids.has(q.id)).map((q) => q.v);
    // 可動域が無い物も、入れられる数の端（幅と高さは 1 %）で止める。値だけが止まって、縦の幅が下へ広がり続けないように。今のキーが外なら、そこまでは許す
    const { min, max, scale } = VALUES[kind], lim = limitOf(kind, own.map((k) => k.t)) ?? [min / scale, max / scale];
    return { refs: mine, others, kind, lo: Math.min(...vs), hi: Math.max(...vs), see: [Math.min(...seen), Math.max(...seen)], lim: [Math.min(lim[0], ...vs), Math.max(lim[1], ...vs)] };
  }
  /** 引いている物が dv だけ動いた姿が入るように、縦の幅を決める（端で止まる分は除く）。 */
  const follow = ({ kind, lim, see }: Group, dv: number): void => widen(kind, Math.max(lim[0], see[0] + dv), Math.min(lim[1], see[1] + dv));
  /** 描く縦の幅を、始めた時の幅から、lo〜hi が入る所まで広げた物にする（戻れば、始めた時の幅に戻る）。 */
  function widen(kind: BoneProp, lo: number, hi: number): void {
    const ax = baseOf(kind);
    frozen.set(kind, lo >= ax.lo && hi <= ax.hi ? ax : axisOf(kind, Math.min(ax.lo, lo), Math.max(ax.hi, hi), hi > ax.hi ? 'hi' : 'lo'));
  }
  /** 指が縦に dy 画素動いた分の値。lo〜hi = つかんだ時の、引いている物の下と上。 */
  const pulled = (kind: BoneProp, lo: number, hi: number, dy: number): number => { const ax = baseOf(kind); return reach(ax, lo, hi, -dy * view.perPx(ax)); };
  /** 範囲の中に収めた、値の足し分。 */
  const within = ({ lim, lo, hi }: Group, dv: number): number => Math.min(lim[1] - lo, Math.max(lim[0] - hi, dv));
  const seamAt = (a: RigAnimation | null, t: number): boolean => !!a?.loop && (t <= EPS_T || t >= a.duration - EPS_T);
  /** group を dt 秒・dv だけ動かした姿を見せて、選びも付いて行かせる。本当に動いた秒を返す。 */
  function shift(group: Group, dt: number, dv: number, t: number): number {
    let out = group.refs, moved = 0;
    g.preview((a) => { const r = dragKeys(a, group.refs, group.kind, dt, dv, group.lim); out = r.refs; moved = r.dt; return r.anim; });
    keys.set([...group.others, ...out]);
    hint = dt !== 0 && moved === 0 && seamAt(g.motion(), t) ? NO_TIME : '';
    return moved;
  }

  // ---- 引く ----
  let pull: PointPull | KnobPull | RectPull | null = null;
  let moveRaf = 0;
  const local = (e: PointerEvent): { x: number; y: number } => { const r = svg.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  function hit(px: number, py: number, wide: number): GraphPoint | GraphKnob | null {
    const near = hitPoint(points, px, py, NEAR * wide, keys.ids);
    if (near) return near;
    let knob: GraphKnob | null = null, least = KNOB * wide;
    for (const k of knobs) { const d = Math.hypot(k.x - px, k.y - py); if (d <= least) { least = d; knob = k; } }
    return knob ?? hitPoint(points, px, py, FAR * wide, keys.ids);
  }

  svg.addEventListener('pointerdown', (e) => {
    const p = local(e);
    if (e.button !== 0 || pull || !g.motion() || !bone() || p.x < X.label) return;
    e.preventDefault();
    svg.focus({ preventScroll: true });
    settle();
    hint = '';
    asked = null;
    draw();
    const before = keys.refs, at = { id: e.pointerId, x0: p.x, y0: p.y, x: p.x, y: p.y, shift: e.shiftKey, moved: false, before };
    const on = hit(p.x, p.y, e.pointerType === 'touch' ? 2 : 1);
    freeze();
    if (!on) pull = { ...at, what: 'rect' };
    else if ('which' in on) {
      main = on.kind;
      pull = { ...at, what: 'knob', knob: on, ref: refAt(on.kind, on.k0.t) };
    } else {
      main = on.kind;
      const had = keys.ids.has(on.id);
      if (!had) keys.set(e.shiftKey ? [...before, on.ref] : [on.ref]);
      pull = { ...at, what: 'point', pt: on, had, group: groupOf(on.kind), t: on.t };
      if (!e.shiftKey) seek(on.t); // その時刻の姿を見ながら直せるように
    }
    svg.setPointerCapture(e.pointerId);
    window.addEventListener('keydown', onEsc, true);
    later();
  });
  svg.addEventListener('pointermove', (e) => {
    const p = local(e);
    if (!pull) { svg.style.cursor = p.x >= X.label && hit(p.x, p.y, 1) ? 'grab' : ''; return; }
    if (e.pointerId !== pull.id) return;
    Object.assign(pull, { x: p.x, y: p.y, shift: e.shiftKey });
    if (!moveRaf) moveRaf = requestAnimationFrame(move);
  });
  function move(): void {
    cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    const p = pull;
    if (!p) return;
    const dx = p.x - p.x0, dy = p.y - p.y0;
    if (!p.moved && Math.hypot(dx, dy) < 3) return;
    p.moved = true;
    if (p.what === 'rect') {
      view.rect(p.x0, p.y0, p.x, p.y);
      const inside = pointsIn(points, p.x0, p.y0, p.x, p.y), ids = new Set(p.before.map(refId));
      keys.set(p.shift ? [...p.before, ...inside.filter((q) => !ids.has(q.id)).map((q) => q.ref)] : inside.map((q) => q.ref));
    } else if (p.what === 'point') movePoint(p, dx, dy); else moveKnob(p, dx, dy);
    later();
  }
  /** 指の所 raw（秒）で立つ時刻。つかんだ時の時刻 t の方が近ければ t（組み込みの動きを複製した物には、1/24 秒の外のキーが多い。引いている間の動きには、もう t のキーが無いので、snap だけでは元の時刻へ戻れない）。 */
  const stand = (raw: number, t: number): number => { const to = snap(raw); return Math.abs(raw - t) <= Math.abs(raw - to) ? t : to; };
  function movePoint(p: PointPull, dx: number, dy: number): void {
    const { kind, t } = p.pt, wide = Math.abs(dx) >= Math.abs(dy);
    const dt = p.shift && !wide ? 0 : stand(X.t(X.x(t) + dx), t) - t;
    const dv = p.shift && wide ? 0 : within(p.group, pulled(kind, ...p.group.see, dy));
    follow(p.group, dv);
    const now = t + shift(p.group, dt, dv, t);
    if (now !== p.t) { p.t = now; seek(now); }
  }
  function moveKnob(p: KnobPull, dx: number, dy: number): void {
    const { kind, k0, k1, c, which, t, v } = p.knob, j = which === 1 ? 0 : 2;
    let next = bendTo(k0, k1, c, which, X.t(X.x(t) + dx), v + pulled(kind, v, v, dy));
    if (p.shift) next = moveHandle(c, which, ...snap45(j / 2, j / 2, next[j], next[j + 1]));
    const at = k0.v + (k1.v - k0.v) * next[j + 1];
    widen(kind, at, at);
    g.preview((a) => bendRefs(a, [p.ref], next));
  }
  /** 引くのを終える。drop = やめて元へ戻す。 */
  function release(drop: boolean): void {
    const p = pull;
    if (!p) return;
    if (!drop && moveRaf) move();
    cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    pull = null;
    window.removeEventListener('keydown', onEsc, true);
    if (svg.hasPointerCapture(p.id)) svg.releasePointerCapture(p.id);
    view.noRect();
    frozen.clear();
    if (drop) {
      hint = '';
      g.cancel();
      keys.set(p.before);
      if (p.what === 'point' && p.t !== p.pt.t) seek(p.pt.t);
    } else if (p.moved) {
      if (p.what !== 'rect') g.commit(p.what === 'point' ? 'キーを動かす' : 'キーの間の動き方を変える');
    } else if (p.what === 'point') {
      if (p.had) keys.set(p.shift ? p.before.filter((r) => refId(r) !== p.pt.id) : [p.pt.ref]);
    } else if (p.what === 'rect') {
      if (!p.shift) keys.set([]);
      seek(snap(X.t(p.x)));
    }
    later();
  }
  const onEsc = (e: KeyboardEvent): void => { if (e.key === 'Escape' && pull) { e.preventDefault(); e.stopPropagation(); release(true); } };
  svg.addEventListener('pointerup', (e) => { if (pull && e.pointerId === pull.id) { Object.assign(pull, local(e)); if (!moveRaf && pull.moved) move(); release(false); } });
  const lost = (e: PointerEvent): void => { if (pull && e.pointerId === pull.id) release(true); };
  svg.addEventListener('pointercancel', lost);
  svg.addEventListener('lostpointercapture', lost);

  // ---- キー（引く操作と同じ事ができる）----
  /** 矢印の途中（離したら 1 手）。t0 = 相手の時刻。 */
  let nudge: { group: Group; before: readonly AnyRef[]; dt: number; dv: number; t0: number } | null = null;
  function settle(): void { if (nudge) { nudge = null; frozen.clear(); g.commit('キーを動かす'); later(); } }
  function push(frames: number, value: number): void {
    if (!nudge) {
      const group = groupOf(main), own = points.find((q) => q.kind === main && keys.ids.has(q.id)), first = group.refs[0];
      if (!first || (value && !Number.isFinite(group.lo))) { hint = first ? `「${VALUES[main].label}」の点を選ぶと、上下の矢印で動かせます` : '点を選ぶと、矢印キーで動かせます'; return; }
      nudge = { group, before: keys.refs, dt: 0, dv: 0, t0: own?.t ?? first.t };
      freeze();
    }
    const n = nudge;
    if (frames) n.dt = snap(n.t0 + n.dt + frames * KEY_SNAP) - n.t0;
    if (value) { n.dv = within(n.group, n.dv + value); follow(n.group, n.dv); }
    n.dt = shift(n.group, n.dt, n.dv, n.t0);
    if (frames) seek(n.t0 + n.dt);
  }
  /** 前・次の点を選んで、その時刻へ。何も選んでいなければ端から。 */
  function hop(dir: -1 | 1): void {
    const own = (lines.find((l) => l.kind === main)?.keys ?? []).map((k) => refAt(main, k.t)), ids = keys.ids;
    const at = own.flatMap((r, i) => (ids.has(refId(r)) ? [i] : []));
    const to = own[at.length ? (dir < 0 ? at[0] - 1 : at[at.length - 1] + 1) : dir < 0 ? own.length - 1 : 0];
    if (to) { keys.set([to]); seek(to.t); }
  }
  /** 見えている種類の、キーの全部。 */
  const all = (): AnyRef[] => lines.flatMap((l) => l.keys.map((k) => refAt(l.kind, k.t)));
  function erase(): boolean {
    const ids = keys.ids, gone = all().filter((r) => ids.has(refId(r)));
    if (!gone.length) return false;
    const next = g.commit('キーを消す', (a) => deleteRefs(a, gone));
    keys.set(split(keys.refs).others);
    if (next && gone.some((r) => refExists(next, r))) hint = NO_DELETE; // 継ぎ目の値で打ち直された
    return true;
  }
  svg.addEventListener('keydown', (e) => {
    if (pull || !bone() || !g.motion() || e.key === 'Shift' || e.key === 'Alt') return;
    hint = '';
    asked = null;
    const side = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, by = arrowStep(e, 1 / VALUES[main].scale), mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (nudge) { const { before, t0, dt } = nudge; nudge = null; frozen.clear(); g.cancel(); keys.set(before); if (dt) seek(t0); } else if (keys.refs.length) keys.set([]); else return;
    } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') { settle(); keys.set(all()); } else if (mod) { settle(); return; }
    else if (e.key === 'Delete' || e.key === 'Backspace') { settle(); if (!erase()) return; }
    else if (side && !e.altKey) { if (e.shiftKey) push(side, 0); else { settle(); hop(side); } } else if (by) push(0, by);
    else return;
    e.preventDefault();
    e.stopPropagation();
    later();
  });
  svg.addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow')) settle(); });
  svg.addEventListener('blur', settle);

  // ---- 知らせ ----
  let last = { bone: bone(), anim: store.view.animId };
  const offs = [
    store.subscribe((what) => {
      if (what === 'view' && (last.bone !== bone() || last.anim !== store.view.animId)) {
        last = { bone: bone(), anim: store.view.animId };
        asked = null;
        hint = '';
        release(true);
        settle();
      }
      later();
    }),
    keys.subscribe(later), onAxis(later),
  ];
  const size = new ResizeObserver(([e]) => { view.resize(e.contentRect.width, e.contentRect.height); later(); });
  size.observe(el);
  return {
    setActive(on) {
      if (on === active) return;
      if (!on) { release(true); settle(); }
      active = on;
      if (on) { view.resize(el.clientWidth, el.clientHeight); draw(); }
    },
    dispose() {
      release(true);
      settle();
      active = false;
      cancelAnimationFrame(raf);
      size.disconnect();
      for (const off of offs) off();
      el.remove();
    },
  };
};
