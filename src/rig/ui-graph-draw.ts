// グラフの見た目: 種類の切り替え・目盛り・線・点・取っ手・四角（SVG）。渡された物を描いて、つかめる物の場所（点と取っ手）を返すだけ。
// 何を出すか・引く操作は ui-graph.ts、計算は graph-model.ts、色と線の種類は rig-inspector.css の gr-。
import './rig-inspector.css';
import { svgEl } from './curve-box.ts';
import { GRAPH_KINDS, handlesOf, linePath, VALUES, yOf } from './graph-model.ts';
import type { GraphPoint, ValueAxis } from './graph-model.ts';
import { refId } from './key-ops.ts';
import type { AnyRef } from './pose-types.ts';
import type { BoneProp, EaseCurve, Key } from './types.ts';
import { h, nextId } from './ui-motion-dom.ts';
import type { RigTimeAxis } from './ui-types.ts';

/** 線の上下の余白（点と目盛りの字の分）。 */
const PAD = 10;
/** 曲線のキーがこの数までなら、取っ手を全部出す（多い時は、選んでいる物だけ）。 */
const KNOBS_MAX = 12;

export interface GraphLine { readonly kind: BoneProp; readonly keys: readonly Key[]; readonly ax: ValueAxis }
/** 取っ手 1 つ。k0 → k1 の間の曲線 c の which 側・今の場所（時刻 t・値 v・画素 x と y）。 */
export interface GraphKnob { readonly x: number; readonly y: number; readonly kind: BoneProp; readonly which: 1 | 2; readonly k0: Key; readonly k1: Key; readonly c: EaseCurve; readonly t: number; readonly v: number }
export interface GraphScene {
  readonly bone: string | null;
  readonly axis: RigTimeAxis;
  /** 奥から手前の順。 */
  readonly lines: readonly GraphLine[];
  /** 選んでいるキー（refId）。 */
  readonly ids: ReadonlySet<string>;
  /** この骨で使う種類・線を出している種類・目盛りを出す種類。 */
  readonly props: readonly BoneProp[];
  readonly on: readonly BoneProp[];
  readonly main: BoneProp;
}
export interface GraphView {
  readonly el: HTMLElement;
  readonly svg: SVGSVGElement;
  /** 大きさ（画素）が変わった。描くたびに測り直すと、そのたびに画面の並べ直しが起きて重い。 */
  resize(w: number, h: number): void;
  /** 大きさがある（見えている）か。 */
  readonly open: boolean;
  paint(s: GraphScene): { points: GraphPoint[]; knobs: GraphKnob[] };
  /** 縦 1 画素ぶんの値。 */
  perPx(ax: ValueAxis): number;
  /** 囲んでいる四角（null で消す）。 */
  rect(x0: number, y0: number, x1: number, y1: number): void;
  noRect(): void;
  /** 真ん中の 1 行（線が無い時）・右上の小さい字（選んだ点の数・知らせ）。空なら隠す。 */
  say(note: string, read: string): void;
}

export function graphView(onTab: (kind: BoneProp) => void): GraphView {
  const el = h('div', 'gr'), clip = nextId('gr-clip');
  const svg = svgEl('svg', 'gr-svg', { tabindex: 0, role: 'group', 'aria-label': '値のグラフ。左右の矢印で前と次のキー・上下の矢印で値・Shift と左右の矢印で時刻' });
  const defs = svgEl('defs', ''), clipDef = svgEl('clipPath', '', { id: clip }), clipBox = svgEl('rect', '');
  clipDef.append(clipBox);
  defs.append(clipDef);
  const ticks = svgEl('g', 'gr-ticks'), plot = svgEl('g', '', { 'clip-path': `url(#${clip})` });
  const groups = Object.fromEntries(GRAPH_KINDS.map((kind) => {
    const box = svgEl('g', 'gr-k', { 'data-kind': kind }), line = svgEl('path', 'gr-line'), off = svgEl('path', 'gr-pts'), on = svgEl('path', 'gr-pts is-on');
    box.append(line, off, on);
    return [kind, { box, line, off, on }];
  })) as Record<BoneProp, { box: SVGGElement; line: SVGPathElement; off: SVGPathElement; on: SVGPathElement }>;
  const knobBox = svgEl('g', 'gr-knobs'), arms = svgEl('path', 'gr-arm'), tips = svgEl('path', 'gr-tip'), frame = svgEl('rect', 'gr-rect');
  knobBox.append(arms, tips);
  svg.append(defs, ticks, plot);

  const side = h('div', 'gr-side');
  side.setAttribute('role', 'group');
  side.setAttribute('aria-label', '線を出す物');
  const tabs = GRAPH_KINDS.map((kind) => {
    const b = h('button', 'gr-tab'), mark = svgEl('svg', 'gr-mark', { viewBox: '0 0 14 8', 'aria-hidden': 'true' });
    b.type = 'button';
    b.dataset.kind = kind;
    mark.append(svgEl('path', 'gr-line', { d: 'M0 4H14' }));
    b.append(mark, h('span', undefined, VALUES[kind].label));
    b.addEventListener('click', () => onTab(kind));
    return b;
  });
  side.append(...tabs);
  const noteEl = h('p', 'gr-note'), readEl = h('p', 'gr-read');
  readEl.setAttribute('role', 'status');
  el.append(svg, side, noteEl, readEl);

  let W = 0, H = 0;
  const y = (ax: ValueAxis, v: number): number => PAD + yOf(ax, v, H - PAD * 2);
  const box = (r: SVGRectElement, x: number, top: number, w: number, tall: number): void => { for (const [k, v] of Object.entries({ x, y: top, width: w, height: tall })) r.setAttribute(k, String(v)); };
  const put = (e: HTMLElement, text: string): void => { if (e.textContent !== text) e.textContent = text; e.hidden = !text; };
  const diamond = (px: number, py: number): string => `M${(px - 5).toFixed(1)} ${py.toFixed(1)}l5 -5 5 5 -5 5z`;

  function paintTicks(ax: ValueAxis | undefined, left: number): void {
    const out: SVGElement[] = [];
    for (const t of ax?.ticks ?? []) {
      const at = Math.round(y(ax!, t.v)) + 0.5, text = svgEl('text', '', { x: left - 5, y: at });
      text.textContent = t.label;
      out.push(svgEl('path', t.rest ? 'gr-tick is-rest' : 'gr-tick', { d: `M${left} ${at}H${W}` }), text);
    }
    ticks.replaceChildren(...out);
  }
  return {
    el, svg,
    resize(w, tall) { W = w; H = tall; },
    get open() { return W > 0 && H > 0; },
    perPx: (ax) => (ax.hi - ax.lo) / Math.max(1, H - PAD * 2),
    rect(x0, y0, x1, y1) { box(frame, Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)); frame.classList.add('is-on'); },
    noRect() { frame.classList.remove('is-on'); },
    say(note, read) { put(noteEl, note); put(readEl, read); },
    paint({ bone, axis: X, lines, ids, props, on: lit, main }) {
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      box(clipBox, X.label, 0, Math.max(0, W - X.label), H);
      el.style.setProperty('--gr-lab', `${X.label}px`);
      tabs.forEach((t, i) => {
        const kind = GRAPH_KINDS[i], yes = lit.includes(kind);
        t.hidden = bone !== null && !props.includes(kind);
        t.setAttribute('aria-pressed', String(yes));
        t.classList.toggle('is-main', yes && kind === main);
      });
      paintTicks(lines.find((l) => l.kind === main)?.ax, X.label);

      const points: GraphPoint[] = [], knobs: GraphKnob[] = [], drawn: SVGGElement[] = [];
      let arm = '', tip = '';
      for (const { kind, keys, ax } of lines) {
        if (!keys.length) continue;
        const to = groups[kind], few = keys.filter((k) => k.curve).length <= KNOBS_MAX;
        let off = '', on = '';
        keys.forEach((k, i) => {
          const ref: AnyRef = { kind: 'bone', bone: bone ?? '', prop: kind, t: k.t }, id = refId(ref), px = X.x(k.t), py = y(ax, k.v), picked = ids.has(id);
          if (px >= X.label - 6 && px <= W + 6) {
            points.push({ id, ref, kind, t: k.t, v: k.v, x: px, y: py });
            if (picked) on += diamond(px, py); else off += diamond(px, py);
          }
          const next = keys[i + 1], hs = next && (picked || (k.curve && few)) ? handlesOf(k, next) : null;
          hs?.at.forEach((q, j) => {
            const x = X.x(q.t), at = y(ax, q.v), from = j ? next : k;
            knobs.push({ x, y: at, kind, which: j ? 2 : 1, k0: k, k1: next, c: hs.c, t: q.t, v: q.v });
            arm += `M${X.x(from.t).toFixed(1)} ${y(ax, from.v).toFixed(1)}L${x.toFixed(1)} ${at.toFixed(1)}`;
            tip += `M${(x - 4).toFixed(1)} ${at.toFixed(1)}a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z`;
          });
        });
        to.line.setAttribute('d', linePath(keys, (t) => X.x(t), (v) => y(ax, v), X.from, X.to));
        to.off.setAttribute('d', off);
        to.on.setAttribute('d', on);
        drawn.push(to.box);
      }
      arms.setAttribute('d', arm);
      tips.setAttribute('d', tip);
      plot.replaceChildren(...drawn, knobBox, frame);
      return { points, knobs };
    },
  };
}
