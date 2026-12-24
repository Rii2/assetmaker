// タイムラインの部品: 目印の旗・衣装の ◆・口の塊・拍の線・再生範囲の帯。置くだけで、押した・引いたは ui-tl-gestures.ts。仕様は docs/assetmaker/pro-ui-spec.md §10。
import { I_X } from '../rig/ui-a-kit.ts';
import { h } from '../rig/ui-motion-dom.ts';
import { barTimes, beatTimes } from './markers.ts';
import type { TlBlock, TlPoint, TlRow } from './timeline-model.ts';
import type { Beat } from './types.ts';
import { mouthText } from './ui-tl-mouth.ts';

/** z = 1 秒の画素・x0〜x1 = トラックの中で見えている所（画素）。 */
export interface TlLook { z: number; x0: number; x1: number }
/** 線がこれより詰まる時は、間引く（拍 → 小節の頭だけ → 出さない）。 */
const LINE_GAP = 6;

/** 目印の旗か、衣装の ◆。字は、次の物までに入る分だけ（細い時は印だけ）。 */
export function pointEl(x: TlPoint, next: number | undefined, v: TlLook, on: boolean): HTMLButtonElement {
  const b = h('button', x.kind === 'marker' ? 'st-flag' : 'st-skin'); const room = next === undefined ? Infinity : (next - x.at) * v.z;
  b.type = 'button'; b.dataset.key = x.key; b.dataset.fk = `${x.kind}:${x.key}`; b.title = `${x.label}（2 回押すと、${x.kind === 'marker' ? '名前と時刻' : '時刻'}を直せます）`;
  b.style.left = `${x.at * v.z}px`;
  if (room < 200) { const w = Math.max(12, room - 2); b.style.maxWidth = `${w}px`; b.style.minWidth = `${Math.min(24, w)}px`; }
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', x.kind === 'marker' ? `${x.label}（目印） ${x.at.toFixed(2)} 秒` : `${x.label}に着替える ${x.t.toFixed(2)} 秒`);
  if (room > 34) b.append(h('span', 'st-ptext', x.label));
  return b;
}

/** 口の塊と、その始まりの境目（引ける物だけ）。見えていない所は作らない。 */
export function mouthEls(row: TlRow, v: TlLook, on: (b: TlBlock) => boolean, movable: (i: number) => boolean): HTMLElement[] {
  const out: HTMLElement[] = []; const edges: HTMLElement[] = [];
  row.blocks.forEach((b, n) => {
    const x = b.start * v.z; const w = (b.end - b.start) * v.z;
    if (x + w < v.x0 - 60 || x > v.x1 + 60) return;
    const e = h('button', `st-b st-k-mouth${b.shut ? ' shut' : ''}${on(b) ? ' on' : ''}`, mouthText(b.label, w));
    e.type = 'button'; e.dataset.key = b.key; e.dataset.fk = `mouth:${b.key}`; e.title = `${b.label}（2 回押すと、形を選べます）`;
    e.style.left = `${x}px`; e.style.width = `${Math.max(3, w - 1)}px`;
    e.setAttribute('aria-pressed', String(on(b))); e.setAttribute('aria-label', `口「${b.label}」 ${b.start.toFixed(2)} 秒から ${(b.end - b.start).toFixed(2)} 秒`);
    // 細くて押せない間は、Tab で止まらない（「口を直す」で広げてから使う）
    if (w < 10) e.tabIndex = -1;
    out.push(e);
    if (!movable(b.i!)) return;
    const prev = row.blocks[n - 1]; const half = Math.min(6, w / 3, prev ? ((prev.end - prev.start) * v.z) / 3 : Infinity);
    const g = h('i', 'st-medge'); g.dataset.i = String(b.i); g.style.left = `${x - half}px`; g.style.width = `${half * 2}px`;
    edges.push(g);
  });
  return [...out, ...edges];
}

/** 空の行に出す薄い 1 行。ほかの塊に重なる時・入らない時は出さない。 */
export function hintEl(row: TlRow, from: number, v: TlLook): HTMLElement | null {
  if (!row.hint) return null;
  const w = row.hint.length * 11 + 4; const x = Math.max(v.x0 + 6, Math.min(from * v.z + 6, v.x1 - w));
  if (v.x1 - v.x0 < w + 6 || row.blocks.some((b) => b.end * v.z > x && b.start * v.z < x + w) || row.points?.some((k) => k.at * v.z > x - 60 && k.at * v.z < x + w)) return null;
  const e = h('span', 'st-hint', row.hint);
  e.style.left = `${x}px`;
  return e;
}

/** 行の後ろ: 拍の線（小節の頭は少し濃く）と、再生範囲。 */
export function backEls(beat: Beat | undefined, range: readonly [number, number] | null, fps: number, seconds: number, v: TlLook): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (range) { const b = h('i', 'st-rband'); b.style.left = `${(range[0] / fps) * v.z}px`; b.style.width = `${((range[1] - range[0]) / fps) * v.z}px`; out.push(b); }
  if (!beat || (60 / beat.bpm) * beat.beats * v.z < LINE_GAP) return out;
  const from = v.x0 / v.z; const to = Math.min(seconds, v.x1 / v.z); const one = 60 / beat.bpm; const bars = barTimes(beat, from, to);
  for (const t of one * v.z >= LINE_GAP ? beatTimes(beat, from, to) : bars) {
    const e = h('i', bars.some((b) => Math.abs(b - t) < 1e-6) ? 'st-beat bar' : 'st-beat');
    e.style.left = `${t * v.z}px`;
    out.push(e);
  }
  return out;
}
/** 目盛りの上の、再生範囲の帯と ×。idle = 「このカットを繰り返す」が効いていて、今は使っていない。 */
export function rangeEls(range: readonly [number, number], fps: number, v: TlLook, idle: boolean, clear: () => void): HTMLElement[] {
  const a = (range[0] / fps) * v.z; const b = (range[1] / fps) * v.z;
  const band = h('div', `st-range${idle ? ' idle' : ''}`); band.style.left = `${a}px`; band.style.width = `${Math.max(2, b - a)}px`;
  const x = h('button', 'st-range-x'); x.type = 'button'; x.innerHTML = I_X; x.dataset.fk = 'range-x'; x.setAttribute('aria-label', '再生範囲を消す'); x.dataset.tip = '再生範囲を消す';
  // 帯の右の端（見えていなければ、見えている所の右の端）に置く。帯が細い時は、その外
  const end = Math.min(b, v.x1); x.style.left = `${end - a >= 44 ? end - 20 : b + 1}px`;
  x.addEventListener('click', clear);
  return [band, x];
}
