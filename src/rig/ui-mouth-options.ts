// 畳んだ欄「口の動かし方」（10 アニメと 11 動画で同じ物を使う）。仕様 docs/assetmaker/pro-ui-spec.md §1.3。
import { fieldEl, h, segEl, switchEl } from './ui-motion-dom.ts';
import type { MouthOptions } from '../voice/types.ts';

/** 欄の幅は 230〜300 px で、「8 コマ（アニメ風）」は 1 行に入らない。（ ）の中は 2 行目に小さく出す（文は 1 続きのまま）。 */
function stackNotes(seg: HTMLElement): void {
  for (const b of seg.querySelectorAll('button')) {
    b.style.cssText = 'flex-direction: column; gap: 0; min-width: 0; padding: 4px 2px; line-height: 1.3';
    const [main, note] = (b.textContent ?? '').split(/(?=（)/);
    if (!note) continue;
    const small = h('small', undefined, note);
    small.style.cssText = 'font-size: 11px; font-weight: 500';
    b.replaceChildren(h('span', undefined, main), small);
  }
}

export function mountMouthOptions(get: () => MouthOptions, set: (o: MouthOptions) => void): { el: HTMLElement; render(): void } {
  const el = h('details', 'section rm-details');
  const body = h('div', 'section-body');
  const summary = h('summary');
  summary.append(h('span', undefined, '口の動かし方'));
  summary.insertAdjacentHTML('beforeend', '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>');
  el.append(summary, body);

  const patch = (p: Partial<MouthOptions>): void => { set({ ...get(), ...p }); render(); };
  const seg = (label: string, key: 'fps' | 'hold' | 'lead', opts: [number, string][]) => {
    const s = segEl(label, opts.map(([v, t]) => ({ v: String(v), t })), (v) => patch({ [key]: Number(v) }));
    stackNotes(s.el);
    body.append(fieldEl(label, s.el).el);
    return s;
  };
  const fps = seg('切り替えの細かさ', 'fps', [[8, '8 コマ（アニメ風）'], [12, '12 コマ'], [24, '24 コマ（標準）']]);
  const hold = seg('1 つの口を保つ', 'hold', [[1, '1 コマ'], [2, '2 コマ（標準）'], [3, '3 コマ']]);
  const lead = seg('音より先に動かす', 'lead', [[0, 'なし'], [1, '1 コマ（標準）'], [2, '2 コマ']]);
  const lips = switchEl('ま・ば・ぱ で口を閉じる', (on) => patch({ lips: on }));
  const shapes = switchEl('あいうえおの形を使う', (on) => patch({ shapes: on }), '切ると、開きと閉じだけになります。');
  for (const s of [lips, shapes]) s.el.style.margin = '0'; // 間は section-body の gap だけにする
  body.append(lips.el, shapes.el);

  function render(): void {
    const o = get();
    fps.set(String(o.fps)); hold.set(String(o.hold)); lead.set(String(o.lead));
    lips.set(o.lips); shapes.set(o.shapes);
  }
  render();
  return { el, render };
}
