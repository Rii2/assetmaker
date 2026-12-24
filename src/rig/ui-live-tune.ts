// 「動かす所と強さ」: 所ごとの入切と 0〜200%・鏡のように・なめらかさ。変えたら、その場で効いて、次に開いた時も残る。仕様は docs/assetmaker/pro-ui-spec.md §5.1。
import { LIVE_OPTIONS, LIVE_PARTS } from './live/types.ts';
import type { LiveOptions } from './live/types.ts';
import { button, folder, lockable, row } from './ui-live-dom.ts';
import type { LiveHub } from './ui-live-dom.ts';
import { h, rangeEl, switchEl } from './ui-motion-dom.ts';
import { autoPercent } from './ui-motion-model.ts';

export function mountTune(hub: LiveHub): HTMLElement {
  const { el, body } = folder('動かす所と強さ');
  const change = (p: Partial<LiveOptions>): void => { hub.save({ options: { ...hub.prefs.options, ...p } }); show(); };
  const rows = LIVE_PARTS.map(({ id, name }) => {
    const r = h('div', 'lv-part'); r.dataset.part = id;
    const l = h('label', 'chk'); const on = h('input'); on.type = 'checkbox'; l.append(on, name);
    const range = h('input'); range.type = 'range'; range.min = '0'; range.max = '2'; range.step = '0.05'; range.setAttribute('aria-label', `${name}の強さ`);
    const out = h('output'); r.append(l, range, out);
    on.addEventListener('change', () => change({ parts: { ...hub.prefs.options.parts, [id]: on.checked } }));
    range.addEventListener('input', () => change({ gain: { ...hub.prefs.options.gain, [id]: Number(range.value) } }));
    return {
      r, show(o: LiveOptions) {
        on.checked = o.parts[id]; range.disabled = !o.parts[id]; range.value = String(o.gain[id]);
        out.textContent = autoPercent(o.gain[id]); range.style.setProperty('--fill', `${o.gain[id] * 50}%`); range.setAttribute('aria-valuetext', out.textContent);
      },
    };
  });
  const mirror = switchEl('鏡のように動かす', (v) => change({ mirror: v }), '入れると、右を向いた時に画面の右を向きます。切ると、向かい合った人のように反対を向きます（カメラの時だけ）');
  const smooth = rangeEl('なめらかさ', 0, 1, 0.05, autoPercent, (v) => change({ smooth: v }));
  const reset = button('はじめの設定に戻す', 'btn-ghost'); reset.addEventListener('click', () => change(LIVE_OPTIONS));
  function show(): void {
    const o = hub.prefs.options; for (const x of rows) x.show(o);
    mirror.set(o.mirror); smooth.set(o.smooth);
  }
  show();
  body.append(lockable(...rows.map((x) => x.r), mirror.el, smooth.el, row(reset)));
  return el;
}
