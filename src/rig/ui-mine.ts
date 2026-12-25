// ① 素体の「この PC のキャラクター」: この PC のフォルダ（vite-my-characters.ts が配る）の .amchar を、1 回押して開く。
// 開く道は「保存した物を開く…」と同じ（File を作って ctx.openFile へ）。取れない・0 件の時は、欄ごと出さない。
import { RigError } from './types.ts';
import { builtinTemplates, isLocalPage } from './ui-setup-model.ts';
import { templateThumb } from './ui-intake.ts';
import { h, nextId } from './ui-motion-dom.ts';
import type { RigSectionCtx } from './ui-types.ts';

interface Item { name: string; file: string; size: number; mtime: number; thumb: string | null }

export function mountMine(ctx: RigSectionCtx): { el: HTMLElement; dispose(): void } {
  const el = h('div', 'field ra-mine');
  el.hidden = true;
  const label = h('div', 'label'), title = h('span', 'label-text', 'この PC のキャラクター');
  title.id = nextId('ra-mine-t');
  label.append(title);
  const list = h('div', 'presets ra-cards ra-mine-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-labelledby', title.id);
  el.append(label, list);

  const local = isLocalPage(location.hostname);
  const url = (file: string): string => new URL(`./my-characters/${encodeURIComponent(file)}`, document.baseURI).href;
  let alive = true;
  let shown = '[]';
  let asked = 0;   // 後から取りに行った返事だけを使う
  let opening = false;

  /** サムネイルが無い時の人型の印（素体の札と同じ作り）。 */
  function figure(slot: HTMLElement): void {
    setTimeout(() => {
      const t = builtinTemplates(ctx.store.templates)[0];
      if (alive && t) try { slot.replaceChildren(templateThumb(t)); } catch { /* 絵が作れなくても札は使える */ }
    }, 0);
  }
  function card(item: Item): HTMLButtonElement {
    const b = h('button');
    b.type = 'button';
    b.title = item.name;
    b.setAttribute('aria-label', `${item.name}を開く`);
    const slot = h('span', 'ra-card-slot');
    if (item.thumb) {
      const box = h('span', 'ra-card-img'), img = h('img');
      img.alt = ''; img.draggable = false; img.loading = 'lazy';
      img.addEventListener('error', () => figure(slot));
      img.src = `${url(item.thumb)}?v=${item.mtime}`;
      box.append(img); slot.append(box);
    } else figure(slot);
    b.append(slot, h('span', 'ra-card-name', item.name));
    b.addEventListener('click', () => void openItem(item, b));
    return b;
  }

  async function refresh(): Promise<void> {
    if (!local) return;
    const n = ++asked;
    let items: Item[] = [];
    try {
      const res = await fetch(new URL('./my-characters/index.json', document.baseURI), { cache: 'no-store' });
      const body = res.ok ? await res.json() as { items?: unknown } : null;
      if (Array.isArray(body?.items)) items = body.items as Item[];
    } catch { /* 口が無い・止まっている: 欄を出さない */ }
    if (!alive || n !== asked) return;
    const key = JSON.stringify(items);
    if (key === shown) return; // 中身が同じなら作り直さない（フォーカスとスクロールを保つ）
    shown = key;
    el.hidden = items.length === 0;
    list.replaceChildren(...items.map(card));
  }

  async function openItem(item: Item, b: HTMLButtonElement): Promise<void> {
    if (opening) return; // 読み込み中の連打は 1 回
    opening = true;
    b.setAttribute('aria-busy', 'true');
    ctx.showError(null);
    try {
      const data = await fetch(url(item.file), { cache: 'no-store' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
      if (!alive) return;
      if (data) await ctx.openFile(new File([data], item.file, { lastModified: item.mtime }));
      else { ctx.showError(new RigError('bad_file', item.file), 'amchar'); await refresh(); } // 消した・名前を変えた物は、一覧から外れる
    } finally {
      opening = false;
      b.removeAttribute('aria-busy');
    }
  }

  // ① が見えるようになった時（段を開き直す・この画面に戻る・窓に戻る）に取り直す。定期的には見ない
  const seen = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) void refresh(); });
  const back = (): void => { if (document.visibilityState === 'visible' && ctx.root.checkVisibility()) void refresh(); };
  if (local) {
    seen.observe(ctx.root);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    void refresh();
  }

  return {
    el,
    dispose() {
      alive = false;
      seen.disconnect();
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
      el.remove();
    },
  };
}
