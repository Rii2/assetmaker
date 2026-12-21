// ③ スキンの「色違いを作る」（docs/assetmaker/top3-contract.md §2）。主な色を出し、行き先の色を選んで、色違いのスキンを作る。
// 色の計算は worker（palette・recolor）。ここは画面だけ。作った物は 1 手として積む（元に戻せる）。
import { RIG_MAX_SKINS } from './types.ts';
import type { RigReply } from './types.ts';
import type { PaletteColor, RGB } from './recolor.ts';
import { hueRecipes } from './recolor.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { h } from './ui-motion-dom.ts';

type PaletteReply = Extract<RigReply, { type: 'palette' }>;
type CharacterReply = Extract<RigReply, { type: 'character' }>;

export const toHex = (c: RGB): string => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
export function fromHex(s: string): RGB | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
/** 色違いの名前の既定（今あるスキンと重ならない「色違い N」）。 */
export function nextColorName(names: readonly string[]): string {
  const used = new Set(names);
  for (let i = 1; ; i++) if (!used.has(`色違い ${i}`)) return `色違い ${i}`;
}

export interface RecolorPanel { el: HTMLElement; render(): void; dispose(): void }

export function mountRecolor(ctx: RigSectionCtx): RecolorPanel {
  const store = ctx.store;
  const el = h('div', 'rm-recolor');
  const open = h('button', 'btn btn-secondary btn-sm rm-add', '＋ 色違いを作る…');
  open.type = 'button';
  const box = h('div', 'rm-recolor-box');
  box.hidden = true;
  const note = h('p', 'rm-note');
  const list = h('div', 'rm-recolor-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '主な色と行き先');
  const nameIn = h('input', 'ra-input');
  nameIn.type = 'text';
  nameIn.maxLength = 40;
  nameIn.setAttribute('aria-label', '色違いの名前');
  const make = h('button', 'btn btn-primary btn-sm', 'この色で作る');
  make.type = 'button';
  const hueN = h('select', 'ra-input rm-recolor-n');
  hueN.setAttribute('aria-label', '色相を回して作る数');
  for (const n of [1, 2, 3, 4, 6]) { const o = h('option'); o.value = String(n); o.textContent = `${n} 個`; hueN.append(o); }
  hueN.value = '3';
  const hue = h('button', 'btn btn-secondary btn-sm', '色相を回して作る');
  hue.type = 'button';
  const close = h('button', 'btn btn-ghost btn-sm', '閉じる');
  close.type = 'button';
  const row1 = h('div', 'ra-saverow');
  row1.append(nameIn, make);
  const row2 = h('div', 'ra-saverow');
  row2.append(hueN, hue, close);
  box.append(note, list, row1, row2);
  el.append(open, box);

  let colors: PaletteColor[] = [];
  let targets: (RGB | null)[] = [];
  let busy = false;
  let alive = true;

  function paint(): void {
    const c = store.character;
    const full = !c || c.skins.length >= RIG_MAX_SKINS;
    open.disabled = !c || busy || full;
    if (full && c) open.dataset.tip = `スキンは ${RIG_MAX_SKINS} 個までです`; else delete open.dataset.tip;
    const picked = targets.some(Boolean);
    make.disabled = busy || !picked;
    hue.disabled = busy || !picked;
    hueN.disabled = busy;
  }

  function renderList(): void {
    list.replaceChildren();
    colors.forEach((pc, i) => {
      const row = h('label', 'rm-recolor-row');
      const tick = h('input');
      tick.type = 'checkbox';
      tick.checked = !!targets[i];
      tick.setAttribute('aria-label', `${toHex(pc.rgb)} を変える`);
      const from = h('span', 'rm-swatch');
      from.style.background = toHex(pc.rgb);
      from.title = `${toHex(pc.rgb)}（${Math.round(pc.share * 100)}%）`;
      const arrow = h('span', 'rm-arrow', '→');
      const to = h('input', 're-color');
      to.type = 'color';
      to.value = toHex(targets[i] ?? pc.rgb);
      to.setAttribute('aria-label', `${toHex(pc.rgb)} の行き先の色`);
      const share = h('span', 'rm-share', `${Math.round(pc.share * 100)}%`);
      tick.addEventListener('change', () => { targets[i] = tick.checked ? (fromHex(to.value) ?? pc.rgb) : null; paint(); });
      to.addEventListener('input', () => { targets[i] = fromHex(to.value); tick.checked = true; paint(); });
      row.append(tick, from, arrow, to, share);
      list.append(row);
    });
  }

  async function loadPalette(): Promise<void> {
    const c = store.character;
    if (!c) return;
    busy = true; paint();
    note.textContent = '主な色を調べています…';
    try {
      const r = await ctx.request<'palette'>({ type: 'palette', character: c, max: 8 }).promise as PaletteReply;
      if (!alive) return;
      colors = r.colors;
      targets = colors.map(() => null);
      note.textContent = colors.length
        ? '変える色にチェックを入れ、行き先の色を選びます。陰影はそのまま残ります'
        : '色が見つかりませんでした';
      nameIn.value = nextColorName(c.skins.map((s) => s.name));
      renderList();
    } catch (e) {
      ctx.showError(e);
    } finally {
      busy = false;
      if (alive) paint();
    }
  }

  async function build(kind: 'pick' | 'hue'): Promise<void> {
    const c = store.character;
    if (!c || busy || colors.length === 0) return;
    const sources = colors.map((p) => p.rgb);
    const name = nameIn.value.trim() || nextColorName(c.skins.map((s) => s.name));
    const recipes = kind === 'pick'
      ? [{ name, sources, targets: targets.slice() }]
      : hueRecipes(sources, targets.map(Boolean), Number(hueN.value) || 3, name);
    busy = true; paint();
    ctx.showError(null);
    let call: ReturnType<typeof ctx.request<'character'>> | null = null;
    try {
      ctx.setBusy({ text: '色違いを作っています', cancel: () => call?.cancel() });
      call = ctx.request<'character'>({ type: 'recolor', character: c, recipes });
      const r = await call.promise as CharacterReply;
      if (store.character !== c) { ctx.toast('途中で変わったので、反映しませんでした', 'error'); return; }
      store.commit(r.character, '色違いを作る');
      if (r.notes[0]) ctx.toast(r.notes[0]);
      for (const n of r.notes.slice(1)) ctx.toast(n, 'error');
      const after = store.character;
      if (after) nameIn.value = nextColorName(after.skins.map((s) => s.name));
    } catch (e) {
      ctx.showError(e);
    } finally {
      ctx.setBusy(null);
      busy = false;
      if (alive) paint();
    }
  }

  open.addEventListener('click', () => {
    box.hidden = !box.hidden;
    open.setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) void loadPalette();
  });
  close.addEventListener('click', () => { box.hidden = true; open.setAttribute('aria-expanded', 'false'); open.focus(); });
  make.addEventListener('click', () => { void build('pick'); });
  hue.addEventListener('click', () => { void build('hue'); });
  open.setAttribute('aria-expanded', 'false');
  paint();

  return {
    el,
    render() {
      // キャラクターが替わったら、主な色は古くなるので閉じる
      if (!store.character) { box.hidden = true; colors = []; targets = []; }
      paint();
    },
    dispose() { alive = false; el.remove(); },
  };
}
