// タイムラインの 1 行の印（◆・口と絵の塊・合図の旗）の要素を、見えている所の前後 1 画面ぶんだけ作る。
// 1 行に見えている印が DENSE_MIN を超えたら、要素を作らず canvas に描く（選ぶ・引くは、同じ当たりの計算で効く）。
import { blockText, flagTexts, isBlock, isFlag } from './timeline-lanes.ts';
import type { Tone } from './timeline-lanes.ts';
import { markPart, markSelected } from './timeline-model.ts';
import type { Mark } from './timeline-model.ts';
import type { RigAnimation } from './types.ts';
import { h } from './ui-motion-dom.ts';
import { fmtSec, ICON, leftAt, widthAt } from './ui-timeline-ctx.ts';
import type { Ghost } from './ui-timeline-ctx.ts';
import type { TlWin } from './ui-timeline-view.ts';

export const DENSE_MIN = 300;
export type ViewKind = 'keys' | 'blocks' | 'flags';

export interface RowView {
  readonly id: string;
  readonly kind: ViewKind;
  label: string;
  readonly el: HTMLElement;
  readonly track: HTMLElement;
  readonly lane: HTMLElement;
  marks: readonly Mark[];
  /** 要素のある印は marks[first] から els の数だけ。 */
  first: number;
  els: HTMLButtonElement[];
  /** 要素を作った時刻の範囲。 */
  from: number;
  to: number;
  /** 印の並びの中身（同じなら要素を使い回す）。 */
  sig: string;
  /** 字を合わせた時の拡大率（変わったら合わせ直す）。 */
  pps: number;
  dense: HTMLCanvasElement | null;
  /** 自動の合図（薄く出す）。 */
  auto: boolean;
}

export function makeView(id: string, kind: ViewKind, cls: string): RowView {
  const el = h('div', cls), track = h('div', 'tl-track'), lane = h('div', 'tl-lane');
  track.append(lane);
  return { id, kind, label: '', el, track, lane, marks: [], first: 0, els: [], from: 0, to: 0, sig: '', pps: 0, dense: null, auto: false };
}

const sigOf = (v: RowView, dur: number): string => `${dur}|${v.auto}|${v.label}|${v.marks.map((m) => (isBlock(m) ? `${m.t}~${m.end}~${m.label}` : isFlag(m) ? `${m.t}~${m.name}` : `${m.t}~${m.ease}`)).join()}`;

/** t 以上の最初の印の番号。 */
function lower(marks: readonly Mark[], t: number): number {
  let lo = 0, hi = marks.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (marks[m].t < t) lo = m + 1; else hi = m; }
  return lo;
}

function makeEl(v: RowView, m: Mark, i: number, a: RigAnimation): HTMLButtonElement {
  const b = h('button', isBlock(m) ? 'tl-block' : isFlag(m) ? 'tl-flag' : 'tl-key');
  b.type = 'button';
  b.tabIndex = -1;
  b.dataset.t = m.t.toFixed(4);
  if (isBlock(m)) {
    b.append(h('span', 'tl-block-n'));
    placeBlock(b, m, a);
  } else if (isFlag(m)) {
    b.dataset.name = m.name;
    b.classList.toggle('is-auto', v.auto);
    b.style.left = leftAt(m.t, a.duration);
    let twins = 0; // 同じ時刻の合図は、少しずらして重ねる（下の物も押せるように）
    for (let j = i - 1; j >= 0 && Math.abs(v.marks[j].t - m.t) < 1e-4; j--) twins++;
    if (twins) b.style.marginLeft = `${twins * 8 - 2}px`;
    b.innerHTML = ICON.flag;
    b.append(h('span', 'tl-flag-n', m.label));
    b.setAttribute('aria-label', `合図「${m.label}」・${fmtSec(m.t)} 秒${v.auto ? '（自動）' : ''}`);
    b.title = v.auto ? `${m.label}（自動で付く合図。動かすか名前を変えると、自分の合図になります）` : m.label;
  } else {
    b.dataset.ease = m.ease;
    b.style.left = leftAt(m.t, a.duration);
    b.setAttribute('aria-label', `${v.label}・${fmtSec(m.t)} 秒のキー`);
    b.append(h('i'));
  }
  return b;
}
function placeBlock(b: HTMLButtonElement, m: Mark, a: RigAnimation): void {
  if (!isBlock(m)) return;
  b.dataset.t = m.t.toFixed(4);
  b.dataset.tone = m.tone;
  b.style.left = leftAt(m.t, a.duration);
  b.style.width = widthAt(m.t, m.end, a.duration);
  b.setAttribute('aria-label', `${fmtSec(m.t)} 秒から「${m.label}」`);
  b.title = `${m.label}（${fmtSec(m.t)}〜${fmtSec(m.end)} 秒）`;
}

/** 塊と旗の字を、今の拡大率で入る分だけにする。 */
function fitText(v: RowView, win: TlWin): void {
  if (v.kind === 'keys' || v.pps === win.pps) return;
  v.pps = win.pps;
  const shown = v.marks.slice(v.first, v.first + v.els.length);
  const flags = v.kind === 'flags' ? flagTexts(shown.map((m) => ({ label: isFlag(m) ? m.label : '' })), shown.map((m) => win.x(m.t)), win.x(win.dur)) : null;
  shown.forEach((m, k) => {
    const s = v.els[k].lastElementChild as HTMLElement;
    if (isBlock(m)) { const t = blockText(m.label, (m.end - m.t) * win.pps); if (s.textContent !== t) s.textContent = t; }
    else if (flags) s.hidden = !flags[k];
  });
}

/** 印の要素（か canvas）を今の中身に合わせる。wire = 作った要素に手を付ける（番号は v.marks の中）。 */
export function paintMarks(v: RowView, a: RigAnimation, win: TlWin, ids: ReadonlySet<string>, ghost: Ghost | null, wire: (b: HTMLButtonElement, i: number) => void): void {
  const { from, to } = win.now, span = to - from;
  const seen = lower(v.marks, to + 1e-9) - lower(v.marks, from - 1e-9);
  if (v.kind !== 'flags' && seen > DENSE_MIN) { paintDense(v, win, ids, ghost, seen); return; }
  if (v.dense) { v.dense.remove(); v.dense = null; v.sig = ''; v.track.removeAttribute('role'); v.track.removeAttribute('aria-label'); }
  const sig = sigOf(v, a.duration);
  // 作った範囲の中を見ているうちは、そのまま（広く作りすぎた時は、縮めて作り直す）
  if (sig !== v.sig || from < v.from - 1e-9 || to > v.to + 1e-9 || v.to - v.from > span * 4.5) {
    v.sig = sig;
    v.from = Math.max(0, from - span);
    v.to = Math.min(a.duration, to + span);
    // 塊は、左の外から続いている物も要る
    v.first = Math.max(0, lower(v.marks, v.from - 1e-9) - (v.kind === 'blocks' ? 1 : 0));
    const end = lower(v.marks, v.to + 1e-9);
    v.els = v.marks.slice(v.first, end).map((m, k) => { const b = makeEl(v, m, v.first + k, a); wire(b, v.first + k); return b; });
    v.lane.replaceChildren(...v.els);
    v.pps = 0;
  }
  fitText(v, win);
  paintSelected(v, ids);
  paintGhost(v, win, ghost);
}

/** 引いている間の塊の行: 数が同じなら、要素はそのままで場所と字だけ直す。 */
export function moveBlocks(v: RowView, marks: readonly Mark[], a: RigAnimation, win: TlWin, ids: ReadonlySet<string>, wire: (b: HTMLButtonElement, i: number) => void): void {
  const same = marks.length === v.marks.length;
  v.marks = marks;
  if (!same || v.dense) { paintMarks(v, a, win, ids, null, wire); return; }
  v.sig = sigOf(v, a.duration);
  v.els.forEach((b, k) => placeBlock(b, marks[v.first + k], a));
  v.pps = 0;
  fitText(v, win);
  paintSelected(v, ids);
}

export function paintSelected(v: RowView, ids: ReadonlySet<string>): void {
  v.els.forEach((b, k) => {
    const m = v.marks[v.first + k], on = markSelected(m, ids), part = !on && markPart(m, ids), is = part ? 'mixed' : String(on);
    if (b.getAttribute('aria-pressed') !== is) { b.classList.toggle('on', on); b.classList.toggle('part', part); b.setAttribute('aria-pressed', is); }
  });
}
export function paintGhost(v: RowView, win: TlWin, ghost: Ghost | null): void {
  if (v.kind === 'blocks') return; // 塊は moveBlocks で本当の場所へ動く
  v.els.forEach((b, k) => {
    const m = v.marks[v.first + k];
    const dx = ghost && markSelected(m, ghost.ids) ? (ghost.to(m) - m.t) * win.pps : 0;
    const tf = dx !== 0 ? `translateX(${dx}px)` : '';
    if (b.style.transform !== tf) b.style.transform = tf;
  });
}

/** 細かい印を、見えている所だけ canvas に描く。 */
function paintDense(v: RowView, win: TlWin, ids: ReadonlySet<string>, ghost: Ghost | null, seen: number): void {
  if (!v.dense) {
    v.dense = h('canvas', 'tl-dense');
    v.lane.replaceChildren();
    v.els = []; v.first = 0; v.sig = '';
    v.track.append(v.dense);
    v.track.setAttribute('role', 'img');
  }
  v.track.setAttribute('aria-label', `${v.label}・キー ${seen} 個。拡大すると 1 つずつ選べます`);
  const c = v.dense, w = Math.round(win.w), H = v.track.clientHeight || 23, k = Math.min(2, window.devicePixelRatio || 1);
  if (c.width !== Math.round(w * k) || c.height !== Math.round(H * k)) { c.width = Math.round(w * k); c.height = Math.round(H * k); c.style.width = `${w}px`; c.style.height = `${H}px`; }
  const g = c.getContext('2d');
  if (!g) return;
  const st = getComputedStyle(c), line = st.color, fill = st.borderTopColor, on = st.outlineColor;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, w, H);
  if (v.kind === 'blocks') { denseBlocks(g, v, win, ids, w, H, on); return; }
  g.lineWidth = 1.25;
  const r = 4, y = H / 2;
  for (const pass of [false, true]) { // 選んだ物を上に
    for (const m of v.marks) {
      const sel = markSelected(m, ghost ? ghost.ids : ids);
      if (sel !== pass) continue;
      const x = win.x(sel && ghost ? ghost.to(m) : m.t);
      if (x < -r || x > w + r) continue;
      const part = !sel && markPart(m, ghost ? ghost.ids : ids);
      g.fillStyle = sel ? on : fill;
      g.strokeStyle = sel || part ? on : line;
      g.beginPath();
      g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y);
      g.closePath();
      g.fill();
      g.stroke();
      if (part) { g.fillStyle = on; g.beginPath(); g.moveTo(x, y - r); g.lineTo(x, y + r); g.lineTo(x - r, y); g.fill(); }
    }
  }
}
/** 細かい塊（字は入らない細さ）: 地の色と左の縁。選んだ物は上に重ねて、選びの色の枠と地の色だけ。色は、見えない見本を 1 つ置いて CSS から読む。 */
function denseBlocks(g: CanvasRenderingContext2D, v: RowView, win: TlWin, ids: ReadonlySet<string>, w: number, H: number, on: string): void {
  const probe = h('i', 'tl-block'), tones = new Map<Tone, { fill: string; line: string }>();
  probe.hidden = true;
  v.lane.append(probe);
  const seen = v.marks.filter(isBlock).map((m) => ({ m, x: win.x(m.t), wide: Math.max(1, win.x(m.end) - win.x(m.t)) })).filter((b) => b.x + b.wide >= 0 && b.x <= w);
  for (const { m } of seen) if (!tones.has(m.tone)) { probe.dataset.tone = m.tone; const s = getComputedStyle(probe); tones.set(m.tone, { fill: s.backgroundColor, line: s.borderLeftColor }); }
  probe.remove();
  const box = (color: string, x: number, wide: number, top = 2): void => { g.fillStyle = color; g.fillRect(x, top, wide, H - top * 2); };
  const picked = seen.filter((b) => markSelected(b.m, ids));
  for (const { m, x, wide } of seen) { const t = tones.get(m.tone)!; box(t.fill, x, wide); box(t.line, x, Math.min(2, wide)); }
  for (const { x, wide } of picked) box(on, x - 2, wide + 4, 0);
  for (const { m, x, wide } of picked) box(tones.get(m.tone)!.fill, x, wide);
}
