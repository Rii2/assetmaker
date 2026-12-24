// PSD の取り込みで出す窓 2 つ（キャラクターが居る時の 3 択・ほかの素体を選ぶ）と、素体の小さな絵。流れは intake.ts・並べ方は intake-model.ts。
// 仕様: docs/assetmaker/pro-ui-spec.md §9。
import { templateChoices } from './intake-model.ts';
import type { TemplateChoice } from './intake-model.ts';
import { guideImage } from './mannequin.ts';
import { REPLACE_CLEAN_MESSAGE, REPLACE_MESSAGE } from './panel-model.ts';
import type { RigTemplate, TemplateRank } from './types.ts';
import { CHEV, thumbEl } from './ui-a-kit.ts';
import { h, nextId } from './ui-motion-dom.ts';
import { cardName } from './ui-setup-model.ts';
import './rig-setup.css';

// ---- 素体の小さな絵 --------------------------------------------------------------------------------

/** 札に入れる人形の絵の高さ（① の札と、選ぶ窓の札で同じ）。 */
const CARD_THUMB = 44;
const thumbs = new WeakMap<RigTemplate, HTMLElement>();
/** 素体の人形の小さな絵。作るのは素体ごとに 1 回だけ（人形を描くのは重いので）。 */
export function templateThumb(t: RigTemplate): HTMLElement {
  let e = thumbs.get(t);
  if (!e) { e = thumbEl(guideImage(t), CARD_THUMB, 'ra-card-img'); thumbs.set(t, e); }
  return e.cloneNode(true) as HTMLElement;
}
/** 空白（「斜めの SD」「2 か所」）では折り返さない文。 */
export const unbroken = (s: string): string => s.replace(/ /g, '\u00a0');

// ---- 窓 --------------------------------------------------------------------------------------------

/** 窓が開いている間に落とした物を、後ろの画面（絵を開く所）へ渡さない。窓に答えるまで、何も開かない。 */
export function noDrop(d: HTMLDialogElement): void {
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop'] as const) d.addEventListener(type, (e) => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; });
}
/** 窓を開いて、押したボタンの data-v を待つ。Esc は null。 */
function ask(o: { cls: string; title: string; body: readonly HTMLElement[]; foot: readonly HTMLElement[]; focus(d: HTMLElement): HTMLElement | null }): Promise<string | null> {
  return new Promise((resolve) => {
    const d = h('dialog', `dialog ${o.cls}`), title = h('h2', undefined, o.title);
    title.id = nextId('ra-ask-t');
    d.setAttribute('aria-labelledby', title.id);
    const head = h('div', 'dialog-head'), body = h('div', 'dialog-body'), foot = h('div', 'dialog-foot');
    head.append(title); body.append(...o.body); foot.append(...o.foot);
    d.append(head, body, foot);
    let got: string | null = null;
    d.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLButtonElement>('button[data-v]'); if (b && !b.disabled) { got = b.dataset.v!; d.close(); } });
    d.addEventListener('close', () => { d.remove(); resolve(got); });
    noDrop(d);
    document.body.append(d);
    d.showModal();
    o.focus(d)?.focus();
  });
}
function button(cls: string, text: string, v: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button'; b.dataset.v = v;
  return b;
}

/** キャラクターが居る時に PSD を開いた: 新しく取り込む（new）・絵だけ差し替える（art）・やめる（null）。dirty = 保存していない変更がある。 */
export async function askReplace(dirty: boolean): Promise<'new' | 'art' | null> {
  const v = await ask({
    cls: 'rig-confirm ra-ask', title: '確認',
    body: [h('p', undefined, dirty ? REPLACE_MESSAGE : REPLACE_CLEAN_MESSAGE), h('p', 'ra-ask-note', '「絵だけ差し替える」なら、関節・スキン・動きは今のまま残ります')],
    foot: [button('btn btn-ghost', 'やめる', 'no'), button('btn btn-secondary', '新しく取り込む', 'yes'), button('btn btn-primary', '絵だけ差し替える', 'art')],
    focus: (d) => d.querySelector<HTMLElement>('[data-v="art"]'),
  });
  return v === 'yes' ? 'new' : v === 'art' ? 'art' : null;
}

/** 取り込み直す素体を選ぶ。選んだ素体の id（やめたら null）。now = 今の素体。 */
export async function askTemplate(o: { ranks: readonly TemplateRank[]; templates: readonly RigTemplate[]; now: string }): Promise<string | null> {
  const { top, rest } = templateChoices(o.ranks, o.templates, o.now);
  let open = true;
  const grid = (list: readonly TemplateChoice[]): { el: HTMLElement; fill(): void } => {
    const el = h('div', 'presets ra-cards'), slots: [HTMLElement, RigTemplate][] = [];
    for (const c of list) {
      const b = button('', '', c.template.id), slot = h('span', 'ra-card-slot'), name = h('span', 'ra-card-name'), marks = h('span', 'ra-marks');
      cardName(c.template).split(/(?<=・)/).forEach((s, i) => name.append(...(i > 0 ? [h('wbr')] : []), unbroken(s)));
      b.disabled = c.now;
      if (c.best) marks.append(h('span', 'ra-mark is-best', 'いちばん合う'));
      if (c.now) marks.append(h('span', 'ra-mark', '今の素体'));
      b.append(slot, name, ...(marks.childElementCount > 0 ? [marks] : []));
      slots.push([slot, c.template]);
      el.append(b);
    }
    return { el, fill() { for (const [slot, t] of slots.splice(0)) window.setTimeout(() => { if (!open) return; try { slot.replaceChildren(templateThumb(t)); } catch { /* 絵が作れなくても札は使える */ } }, 0); } };
  };
  const first = grid(top), others = grid(rest), more = h('details', 'ra-details'), sum = h('summary');
  sum.append(h('span', undefined, `ほかの素体（${rest.length}）`));
  sum.insertAdjacentHTML('beforeend', CHEV);
  const box = h('div', 'ra-details-body');
  box.append(others.el);
  more.append(sum, box);
  more.addEventListener('toggle', () => { if (more.open) others.fill(); });
  first.fill();
  const v = await ask({
    cls: 'ra-pick', title: 'ほかの素体で取り込み直す',
    body: [h('p', 'ra-note', '同じ絵を、選んだ素体で組み立て直します。元に戻せます'), first.el, ...(rest.length > 0 ? [more] : [])],
    foot: [button('btn btn-ghost', 'やめる', '')],
    focus: (d) => d.querySelector<HTMLElement>('.ra-cards button:not(:disabled)'),
  });
  open = false;
  return v || null;
}
