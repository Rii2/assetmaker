// 最初の画面: 目的を選ぶ札・いま開いている物・「続きから」。何をするかは main.ts が受ける（ここは出すだけ）。

export type Goal = 'restore' | 'cutout' | 'rig' | 'scene' | 'batch' | 'open';

/** いま開いている物の 1 行。 */
export interface HomeItem { name: string; meta: string; /** 小さい絵（無ければ印）。 */ thumb?: string; open(): void }

export interface Home {
  /** いま開いている物を出し直す。絵が開いていれば、札はその絵で始まる（最後の札だけ「別の絵を開く」になる）。 */
  show(items: readonly HomeItem[], hasImage: boolean): void;
}

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-person" /></svg>';

/** 小さい絵の枠。src が無ければ印を出す。 */
export function thumbBox(src: string | undefined): HTMLElement {
  const box = document.createElement('span');
  box.className = 'home-thumb';
  if (src) {
    const img = document.createElement('img');
    img.alt = ''; img.draggable = false; img.src = src;
    box.append(img);
  } else box.innerHTML = ICON;
  return box;
}

export function rowText(name: string, meta: string): HTMLElement {
  const t = document.createElement('div');
  t.className = 'home-row-text';
  const b = document.createElement('b'); b.textContent = name; b.title = name;
  const s = document.createElement('small'); s.textContent = meta;
  t.append(b, s);
  return t;
}

export function createHome(o: { onGoal(goal: Goal): void }): Home {
  const $ = (id: string) => document.getElementById(id)!;
  $('home-cards').addEventListener('click', (e) => {
    const card = (e.target as Element).closest<HTMLElement>('[data-goal]');
    if (card) o.onGoal(card.dataset.goal as Goal);
  });
  const open = document.querySelector<HTMLElement>('#home-cards [data-goal="open"]')!;
  const [openTitle, openSub] = [open.querySelector('b')!, open.querySelector('small')!];
  const first = { title: openTitle.textContent!, sub: openSub.textContent! };
  return {
    show(items, hasImage) {
      openTitle.textContent = hasImage ? '別の絵を開く' : first.title;
      openSub.textContent = hasImage ? '今の絵は閉じます' : first.sub;
      $('home-now').hidden = items.length === 0;
      $('home-now-rows').replaceChildren(...items.map((it) => {
        const row = document.createElement('div');
        row.className = 'home-row';
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-primary btn-sm'; b.textContent = '戻る';
        b.setAttribute('aria-label', `${it.name}の作業に戻る`);
        b.addEventListener('click', () => it.open());
        row.append(thumbBox(it.thumb), rowText(it.name, it.meta), b);
        return row;
      }));
    },
  };
}
