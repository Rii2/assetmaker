// 曲線の箱: 2 つの取っ手を引いて、変わり方の形を決める部品（見本・数・コピーと貼り付け・その曲線で動く点つき）。
// 10 アニメの store を知らない: 今の曲線（set）と、変わった時の知らせ（preview・commit・cancel）だけなので、11 シーンでも同じ物が使える。
// 計算は graph-model.ts・見た目は rig-inspector.css の cb-。仕様 docs/assetmaker/pro-ui-spec.md §4.1。
import './rig-inspector.css';
import { cleanCurve, CURVE_PRESETS, sameCurve } from './curve.ts';
import { curveSpan, fmtNum, moveHandle, snap45 } from './graph-model.ts';
import { h } from './ui-motion-dom.ts';
import { numField } from './ui-num-field.ts';
import type { EaseCurve } from './types.ts';

export interface CurveBoxOptions {
  /** 引いている間・矢印を押している間（まだ決まっていない）。1 コマに 1 回まで。 */
  preview(c: EaseCurve): void;
  /** 決まった（離した・見本を押した・数を入れた・貼り付けた）= 元に戻す 1 回分。 */
  commit(c: EaseCurve): void;
  /** 途中でやめた・元の形へ戻した。preview の前に戻す。 */
  cancel(): void;
  /** 数の欄の中の Ctrl+Z・Ctrl+Y。 */
  history?(k: 'undo' | 'redo'): void;
}
export interface CurveBox {
  readonly el: HTMLElement;
  /** 触っている途中か（取っ手を押さえている・矢印や数の途中）。この間は、曲線を掛ける相手を替えない。 */
  readonly busy: boolean;
  /** 今の曲線を出す（引いている間は無視する）。 */
  set(c: EaseCurve): void;
  /** 1 つ目の取っ手へフォーカスを移す。 */
  focus(): void;
  dispose(): void;
}

const NS = 'http://www.w3.org/2000/svg';
export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, cls: string, at: Readonly<Record<string, string | number>> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  if (cls) e.setAttribute('class', cls);
  for (const [k, v] of Object.entries(at)) e.setAttribute(k, String(v));
  return e;
}

// ---- 箱の寸法（画素）。ふだんは 0〜1 が正方形に見える「近い」見え方・取っ手が上下へ出る時だけ、-1〜2 が入る「遠い」見え方にする ----
const W = 140, H = 180, PAD = 6, UNIT = W - PAD * 2;
interface Zoom { readonly unit: number; readonly zero: number }
const NEAR: Zoom = { unit: UNIT, zero: (H + UNIT) / 2 };
const FAR: Zoom = { unit: (H - PAD * 2) / 3, zero: H - PAD - (H - PAD * 2) / 3 };
const ROOM = (H - PAD * 2 - UNIT) / 2 / UNIT;
const zoomFor = (c: EaseCurve): Zoom => (Math.min(c[1], c[3]) < -ROOM || Math.max(c[1], c[3]) > 1 + ROOM ? FAR : NEAR);
/** 値 v の所をつかんで、指が上へ up 画素動いた時の値。近い見え方でつかめば、その端までは指に付き、外へ出た分は遠い見え方の画素で進む。指の場所だけで決まる（引いて戻せば、元の値に戻る）。 */
function lift(v: number, up: number, from: Zoom): number {
  const y = v + up / from.unit, end = from === FAR ? y : Math.min(1 + ROOM, Math.max(-ROOM, y));
  return end + ((y - end) * NEAR.unit) / FAR.unit;
}
const X = (x: number): number => PAD + x * UNIT;
const Y = (y: number, z: Zoom): number => z.zero - y * z.unit;
/** 取っ手をつかめる広さ（中心からの画素）。 */
const GRAB = 24;
const KNOB_NAMES = ['出る側の取っ手', '着く側の取っ手'] as const;
const round2 = (v: number): number => Math.round(v * 100) / 100;
/** 引いた先の値（0.01 ごと）。つかんだ時の値 was のすぐそばでは、was のまま（「なめらか」などの 1/3 を 0.33 に丸めない。元の所へ戻せば、元の形に戻る）。 */
const pulled = (v: number, was: number): number => (Math.abs(v - was) < 0.005 ? was : round2(v));
/** 曲線の数は 2 桁（細かく入れた時は 3 桁）。1/3 と 2/3（「なめらか」などの形）は 0.33・0.67 と出す。 */
const fmtUnit = (v: number): string => fmtNum(v, 2, [1 / 3, 2 / 3].some((x) => Math.abs(v - x) < 0.0006) ? 2 : 3);

/** 控えた曲線（画面を閉じるまで。どの箱どうしでも貼り付けられる）。 */
let clip: EaseCurve | null = null;
const clipSubs = new Set<() => void>();

export function curveBox(o: CurveBoxOptions): CurveBox {
  let cur: EaseCurve = [0.333, 0, 0.667, 1];
  /** 引き始める前の曲線（引いていなければ null）。 */
  let before: EaseCurve | null = null;
  let zoom = NEAR;
  let raf = 0;

  // ---- 組み立て ----
  const el = h('div', 'cb');
  const svg = svgEl('svg', 'cb-svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '曲線（横が時間・縦が変わる量）' });
  const frame = svgEl('rect', 'cb-frame', { x: X(0), width: UNIT });
  const line = svgEl('path', 'cb-line');
  const arms = [svgEl('path', 'cb-arm'), svgEl('path', 'cb-arm')];
  const knobs = [1, 2].map((n) => {
    const g = svgEl('g', 'cb-knob', { 'data-h': n, tabindex: 0, role: 'slider', 'aria-label': KNOB_NAMES[n - 1], 'aria-valuemin': 0, 'aria-valuemax': 1 });
    g.append(svgEl('circle', 'cb-grab', { r: 12 }), svgEl('circle', 'cb-dot', { r: 5.5 }));
    return g;
  });
  svg.append(frame, ...arms, line, ...knobs);
  const run = h('div', 'cb-run');
  run.setAttribute('aria-hidden', 'true');
  const ball = h('i');
  run.append(ball);
  const box = h('div', 'cb-box');
  box.append(svg, run);

  const pres = CURVE_PRESETS.map((p) => {
    const b = h('button', 'cb-pre', p.name);
    b.type = 'button';
    b.dataset.preset = p.id;
    b.addEventListener('click', () => settle(p.curve));
    return b;
  });
  const side = h('div', 'cb-side');
  side.setAttribute('role', 'group');
  side.setAttribute('aria-label', '曲線の見本');
  side.append(...pres);

  const nums = h('div', 'cb-nums');
  const put = (i: number, v: number): EaseCurve => { const n = [...cur]; n[i] = v; return cleanCurve(n) ?? cur; };
  const fields = ['x1', 'y1', 'x2', 'y2'].map((name, i) => numField({
    label: `${KNOB_NAMES[i >> 1]}の${i % 2 ? '縦' : '横'}`, prefix: name, step: 0.01, format: fmtUnit,
    preview: (v) => { const c = put(i, v); live(c); return c[i]; },
    commit: (v) => settle(put(i, v)),
    cancel: undo,
    history: o.history,
  }));
  nums.append(...fields.map((f) => f.el));

  const copyBtn = h('button', 'btn btn-secondary btn-sm', 'この曲線をコピー');
  copyBtn.type = 'button';
  const pasteBtn = h('button', 'btn btn-secondary btn-sm', '貼り付け');
  pasteBtn.type = 'button';
  let copied = 0;
  copyBtn.addEventListener('click', () => {
    clip = cur;
    for (const f of clipSubs) f();
    copyBtn.textContent = 'コピーしました';
    window.clearTimeout(copied);
    copied = window.setTimeout(() => { copyBtn.textContent = 'この曲線をコピー'; }, 1200);
  });
  let empty = 0;
  pasteBtn.addEventListener('click', () => {
    if (clip) { settle(clip); return; }
    pasteBtn.textContent = '先にコピーします'; // 押せない見た目でも、わけを出す（触って使う画面では、吹き出しが出ないので）
    window.clearTimeout(empty);
    empty = window.setTimeout(() => { pasteBtn.textContent = '貼り付け'; }, 1600);
  });
  const syncClip = (): void => {
    pasteBtn.setAttribute('aria-disabled', String(!clip));
    pasteBtn.dataset.tip = clip ? 'コピーした曲線を当てます' : '先に「この曲線をコピー」を押します';
  };
  clipSubs.add(syncClip);
  syncClip();
  const copyRow = h('div', 'cb-copy');
  copyRow.append(copyBtn, pasteBtn);
  el.append(box, side, nums, copyRow);

  // ---- 描く ----
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let ride: Animation | null = null;
  let rode = '';
  /** 動く点が、画面に見えている間だけ動かす（隠れている・下へ送った時に、毎コマの塗り直しを起こさない）。 */
  let seen = false;
  const watch = new IntersectionObserver((list) => {
    seen = list[list.length - 1].isIntersecting;
    if (seen) ride?.play(); else ride?.pause();
  });
  watch.observe(run);
  /** その曲線で行って、同じ曲線で帰る点。ため・行き過ぎの分も（帰りは反対の端へ出る）、帯の中に収める。 */
  function paintRide(): void {
    const key = `${cur.join()}|${calm.matches}`;
    if (key === rode) return;
    rode = key;
    const [min, max] = curveSpan(cur), lo = Math.min(min, 1 - max), hi = Math.max(max, 1 - min), unit = (W - 10) / (hi - lo);
    const at = (x: number): string => `translateX(${((x - lo) * unit).toFixed(2)}px)`;
    ball.style.transform = at(1);
    if (calm.matches) { ride?.cancel(); ride = null; return; }
    const easing = `cubic-bezier(${cur.join(', ')})`;
    const frames: Keyframe[] = [
      { transform: at(0), easing }, { transform: at(1), offset: 0.4, easing: 'linear' }, { transform: at(1), offset: 0.5, easing }, { transform: at(0), offset: 0.9, easing: 'linear' }, { transform: at(0) },
    ];
    if (ride?.effect instanceof KeyframeEffect) ride.effect.setKeyframes(frames); // 引いている間も、頭へ戻らず動き続ける
    else ride = ball.animate(frames, { duration: 2400, iterations: Infinity });
    if (!seen) ride.pause();
  }
  function draw(): void {
    if (!drag) zoom = zoomFor(cur);
    const y = (v: number): number => Y(v, zoom);
    const p = [X(cur[0]), y(cur[1]), X(cur[2]), y(cur[3])].map((n) => Math.round(n * 100) / 100);
    frame.setAttribute('y', String(y(1)));
    frame.setAttribute('height', String(zoom.unit));
    line.setAttribute('d', `M${X(0)} ${y(0)}C${p.join(' ')} ${X(1)} ${y(1)}`);
    arms[0].setAttribute('d', `M${X(0)} ${y(0)}L${p[0]} ${p[1]}`);
    arms[1].setAttribute('d', `M${X(1)} ${y(1)}L${p[2]} ${p[3]}`);
    knobs.forEach((k, i) => {
      k.setAttribute('transform', `translate(${p[i * 2]} ${p[i * 2 + 1]})`);
      k.setAttribute('aria-valuenow', String(cur[i * 2]));
      k.setAttribute('aria-valuetext', `横 ${fmtUnit(cur[i * 2])}・縦 ${fmtUnit(cur[i * 2 + 1])}`);
    });
    fields.forEach((f, i) => f.set(cur[i]));
    pres.forEach((b, i) => b.setAttribute('aria-pressed', String(sameCurve(cur, CURVE_PRESETS[i].curve))));
    paintRide();
  }

  // ---- 変える ----
  function live(c: EaseCurve): void {
    before ??= cur;
    cur = c;
    draw();
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (before) o.preview(cur); });
  }
  function settle(c: EaseCurve): void {
    const was = before;
    before = null;
    cancelAnimationFrame(raf);
    raf = 0;
    cur = c;
    draw();
    if (was && sameCurve(cleanCurve(was), c)) o.cancel(); else o.commit(c);
  }
  function undo(): void {
    if (before) cur = before;
    before = null;
    cancelAnimationFrame(raf);
    raf = 0;
    draw();
    o.cancel();
  }

  // ---- 引く ----
  /** x・y = つかんだ所での値、px・py = その時の指の場所（画素）、from = その時の見え方。 */
  let drag: { id: number; n: 1 | 2; x: number; y: number; px: number; py: number; from: Zoom; moved: boolean } | null = null;
  const onEsc = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    undo();
  };
  function endDrag(): void {
    if (!drag) return;
    const { id } = drag;
    drag = null;
    el.classList.remove('is-drag');
    window.removeEventListener('keydown', onEsc, true);
    if (svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
  }
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W, py = ((e.clientY - r.top) / r.height) * H;
    const far = [0, 1].map((i) => Math.hypot(X(cur[i * 2]) - px, Y(cur[i * 2 + 1], zoom) - py));
    const i = far[1] < far[0] ? 1 : 0;
    if (far[i] > GRAB) return;
    e.preventDefault();
    knobs[i].focus({ preventScroll: true });
    drag = { id: e.pointerId, n: i ? 2 : 1, x: cur[i * 2], y: cur[i * 2 + 1], px: e.clientX, py: e.clientY, from: zoom, moved: false };
    svg.setPointerCapture(e.pointerId);
    el.classList.add('is-drag');
    window.addEventListener('keydown', onEsc, true);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const k = svg.getBoundingClientRect().width / W || 1;
    if (!drag.moved && Math.hypot(e.clientX - drag.px, e.clientY - drag.py) < 2) return;
    drag.moved = true;
    const x = drag.x + (e.clientX - drag.px) / k / UNIT, y = lift(drag.y, (drag.py - e.clientY) / k, drag.from);
    const [ax, ay] = drag.n === 1 ? [0, 0] : [1, 1], [nx, ny] = e.shiftKey ? snap45(ax, ay, x, y).map(round2) : [pulled(x, drag.x), pulled(y, drag.y)];
    const next = moveHandle(cur, drag.n, nx, ny);
    if (zoomFor(next) === FAR) zoom = FAR; // 離すまでは、近い見え方へ戻さない（端の前後でちらつかせない）
    if (!sameCurve(next, cur)) live(next);
  });
  svg.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    endDrag();
    if (before) settle(cur);
  });
  const lost = (e: PointerEvent): void => { if (drag && e.pointerId === drag.id) { endDrag(); if (before) undo(); } };
  svg.addEventListener('pointercancel', lost);
  svg.addEventListener('lostpointercapture', lost);

  // ---- キー（矢印 0.01・Shift で 0.1）----
  const STEP: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  knobs.forEach((k, i) => {
    k.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && before && !drag) { e.preventDefault(); e.stopPropagation(); undo(); return; }
      const s = STEP[e.key];
      if (!s || e.ctrlKey || e.metaKey || e.altKey || drag) return;
      e.preventDefault();
      e.stopPropagation();
      const by = e.shiftKey ? 0.1 : 0.01, to = (j: 0 | 1): number => (s[j] ? round2(cur[i * 2 + j] + s[j] * by) : cur[i * 2 + j]); // 押した向きだけを変える
      live(moveHandle(cur, i ? 2 : 1, to(0), to(1)));
    });
    const end = (): void => { if (before && !drag) settle(cur); };
    k.addEventListener('keyup', (e) => { if (STEP[e.key]) end(); });
    k.addEventListener('blur', end);
  });

  calm.addEventListener('change', paintRide);
  draw();
  return {
    el,
    get busy() { return drag !== null || before !== null || fields.some((f) => f.busy); },
    set(c) { if (before || sameCurve(c, cur)) return; cur = c; draw(); },
    focus() { knobs[0].focus(); },
    dispose() {
      endDrag();
      cancelAnimationFrame(raf);
      window.clearTimeout(copied);
      window.clearTimeout(empty);
      watch.disconnect();
      ride?.cancel();
      calm.removeEventListener('change', paintRide);
      clipSubs.delete(syncClip);
    },
  };
}
