// ③ 自分の動きの一覧（札・`…` の項目・名前の入力・重ねる欄・ずらす欄）。docs/assetmaker/pro-ui-spec.md §6.2。
// 直す元は、いつも積んである動き（store.settled）。見ている間だけの見本（重ねる・ずらす）を、写したり書き出したりしない。
import { AUDIO_RATE } from '../scene/types.ts';
import { SOUND_ACCEPT } from '../scene/media.ts';
import { findContacts, pinContacts } from './contact.ts';
import { voiceFileName } from './lipsync.ts';
import { duplicateMotion, motionToJson } from './motion-edit.ts';
import type { RigAnimation, RigFamily, RigView } from './types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { mountCompose } from './ui-compose.ts';
import { fieldEl, h, inlineInput } from './ui-motion-dom.ts';
import { addedMotionText, ammotionFileName, canAddMotion, checkMotionName, MOTION_LIMIT_TEXT, OWN_EMPTY_TEXT, ownCountText, ownListSig, ownMotionsFor, shouldRebuildOwn } from './ui-motion-model.ts';
import { fitQuestion, fitToSound, keepHits, mirrorIn, mirrorName, ownMenu, PIN_NONE_TEXT, PIN_SAME_TEXT, pinnedText, readEvents } from './ui-own-model.ts';
import type { OwnAct } from './ui-own-model.ts';
import { mountShift } from './ui-shift.ts';
import { readSoundFile, wavBlob } from './ui-sound-file.ts';
import type { SoundFile } from './ui-sound-file.ts';
import { createSoundUndo } from './ui-sound-undo.ts';

const I_SOUND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></svg>';

export interface OwnListDeps {
  view(): RigView;
  family(): RigFamily;
  /** 札の `…` のメニュー（③ で 1 つだけ開く）。 */
  openMore(anchor: HTMLElement, items: MenuItem[], label: string): void;
  closeMore(): void;
  /** 見ながら決める欄（重ねる・ずらす）を開く前。 */
  trying(): void;
}
export interface OwnList {
  readonly el: HTMLElement;
  /** 札の並び（その場でスクロールする箱）。 */
  readonly grid: HTMLElement;
  /** 一覧を作り直す。 */
  render(): void;
  /** 動きが変わった後。一覧に出る物が変わった時だけ作り直す（中のキーが変わっただけなら、開いている `…` を閉じない）。 */
  refresh(): void;
  /** 選んでいる札の印だけを直す。 */
  mark(): void;
  /** 「別の動きを重ねる…」を開く。 */
  compose(id: string): void;
  /** id が、重ねる間だけの写しなら、元のプリセットの id。違えば null。 */
  presetOf(id: string | null): string | null;
  /** 見ている間だけの物（重ねる・ずらす）を、元へ戻して閉じる。 */
  leave(): void;
  dispose(): void;
}

export function mountOwnList(ctx: RigSectionCtx, d: OwnListDeps): OwnList {
  const { store, guide } = ctx;
  // 重ねる欄が閉じると下の欄が上がってくるので、できた札の見える所へ送る（スタジオの間は、一覧ごと畳んである）
  const compose = mountCompose(ctx, () => { requestAnimationFrame(() => { if (!store.view.studio) el.scrollIntoView({ block: 'nearest' }); }); });
  const shift = mountShift(ctx);
  const sounds = createSoundUndo(store, guide);
  const head = fieldEl('自分の動き', null, '自分で作った動きです。スタジオで直せます。プリセットは複製して直します');
  const count = h('span', 'rm-count rm-own-count');
  head.head.append(count);
  const grid = h('div', 'rm-own');
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', '自分の動き');
  const empty = h('p', 'rm-note rm-own-empty', OWN_EMPTY_TEXT);
  const bar = h('div', 'rm-bar rm-own-bar');
  bar.hidden = true;
  const el = h('div', 'field rm-own-field');
  el.append(head.head, grid, empty, bar, compose.el, shift.el);

  /** 名前を変えている動き。 */
  let renaming: string | null = null;
  let sig: string | null = null;
  /** 一覧に出す物（重ねる間だけの写しは出さない）。 */
  const shown = (): RigAnimation[] => store.motions.filter((m) => compose.presetOf(m.id) === null);
  /** 積んである動き。 */
  const kept = (id: string): RigAnimation | null => store.settled.motions.find((m) => m.id === id) ?? null;

  // ---- `…` の中身 ----
  /** 新しい動きとして足す（音も写す）。足せたら true。 */
  const add = (m: RigAnimation, label: string, from: string): boolean => {
    if (!canAddMotion(store.motions.length) || !store.addMotion(m, label)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return false; }
    guide?.copy(from, m.id);
    return true;
  };
  const pin = (m: RigAnimation): void => {
    const c = store.character;
    if (!c) return;
    const ranges = findContacts(c, store.template, m);
    if (!ranges.length) { ctx.toast(PIN_NONE_TEXT); return; }
    const next = pinContacts(c, store.template, m, ranges);
    store.setView({ animId: m.id, playing: true });
    if (next === m) { ctx.toast(PIN_SAME_TEXT); return; }
    store.commitMotion(next, '足がすべらないようにする');
    ctx.toast(pinnedText(ranges.length));
  };
  const laySound = async (id: string): Promise<void> => {
    const f = await ctx.pickFile(SOUND_ACCEPT);
    if (!f) return;
    let s: SoundFile;
    ctx.setBusy({ text: '音を読んでいます' });
    try { s = await readSoundFile(f); } catch (e) { ctx.toast(e instanceof Error ? e.message : String(e), 'error'); return; } finally { ctx.setBusy(null); }
    const fitted = (): RigAnimation | null => { const m = kept(id); return m && fitToSound(keepHits(m, readEvents(store)), s.pcm.length / AUDIO_RATE); };
    const now = kept(id), long = fitted(), sound = { name: s.name, pcm: s.pcm, offset: 0, volume: 1 };
    const fit = !!now && !!long && (await ctx.confirm(fitQuestion(now.duration, long.duration), '合わせる', 'そのまま'));
    const m = kept(id), next = fit ? fitted() : null; // 尋ねている間に変わった分も入れる
    if (!m) return;
    if (next) { store.commitMotion(next, '長さを音に合わせる'); sounds.swap(m, next, sound); } else guide?.set(id, sound); // 長さと音は、元に戻す 1 回で一緒に戻る
    store.setView({ animId: id, playing: true });
    ctx.toast(`「${m.name}」に音を敷きました`);
  };
  const openCompose = (id: string): void => { d.trying(); shift.leave(); compose.open(id); };
  const acts: Record<OwnAct, (m: RigAnimation) => void> = {
    edit: (m) => store.setView({ animId: m.id, studio: true }),
    rename: (m) => { renaming = m.id; render(); },
    copy: (m) => {
      const c = duplicateMotion(m);
      if (!add(c, '動きを複製', m.id)) return;
      store.setView({ animId: c.id, playing: true }); // 選ぶと、下に隠れた札も見える所へ送られる
      ctx.toast(addedMotionText(c.name));
    },
    export: (m) => {
      ctx.save(new Blob([motionToJson(m)], { type: 'application/json' }), ammotionFileName(m.name));
      if (guide?.get(m.id)) ctx.toast(`${ammotionFileName(m.name)} を保存しました。声・音は入りません。「…」の「音を WAV で保存」で残せます`, 'info', 7000);
    },
    mirror: (m) => {
      const c = duplicateMotion(mirrorIn(m, d.view()), { name: mirrorName(m.name) });
      if (!add(c, '左右を入れ替えた動きを作る', m.id)) return;
      store.setView({ animId: c.id, playing: true });
      ctx.toast(addedMotionText(c.name));
    },
    compose: (m) => openCompose(m.id),
    pin,
    shift: (m) => { d.trying(); compose.leave(); shift.open(m.id); },
    sound: (m) => { void laySound(m.id); },
    'sound-save': (m) => { const g = guide?.get(m.id); if (g) ctx.save(wavBlob(g.pcm), voiceFileName(g.text || g.name)); },
    'sound-off': async (m) => {
      if (await ctx.confirm(`「${m.name}」の音を外します。元に戻すでは戻りません`, '外す')) guide?.set(m.id, null);
    },
    remove: async (m) => {
      if (await ctx.confirm(`「${m.name}」を消します。元に戻すで戻せます`, '消す')) store.removeMotion(m.id, '動きを消す');
    },
  };
  const items = (id: string): MenuItem[] => {
    const m = kept(id);
    if (!m) return [];
    return ownMenu(m, !!guide?.get(id)).map((x) => (x
      ? { label: x.label, danger: x.danger, run: () => { const now = kept(id); if (now) acts[x.act](now); } }
      : { label: '', sep: true, run: () => {} }));
  };

  // ---- 札 ----
  /** 音の印（字の無い絵なので、名前の側に「音あり」を足す）。 */
  const markSound = (card: HTMLElement, m: RigAnimation): void => {
    const on = !!guide?.get(m.id);
    if (card.classList.contains('has-sound') === on) return;
    card.classList.toggle('has-sound', on);
    const main = card.querySelector<HTMLElement>('.rm-own-main');
    if (on) { card.querySelector('.rm-own-text')?.insertAdjacentHTML('afterbegin', `<span class="rm-own-sound">${I_SOUND}</span>`); main?.setAttribute('aria-label', `${m.name}（音あり）`); }
    else { card.querySelector('.rm-own-sound')?.remove(); main?.removeAttribute('aria-label'); }
  };
  const cardOf = (m: RigAnimation): HTMLElement => {
    const card = h('div', 'rm-own-card');
    const main = h('button', 'rm-own-main');
    main.type = 'button';
    main.title = m.name;
    main.dataset.motion = m.id;
    main.setAttribute('role', 'radio');
    const name = h('span', 'rm-own-text');
    m.name.split(/(?<=＋)|(?=（)/).forEach((t, i) => name.append(...(i ? [h('wbr'), t] : [t]))); // 「歩き＋手を振る」は「＋」の後で折る。「（コピー）」は「（」の前で折る（「）」の前で切らない）
    main.append(name);
    main.addEventListener('click', () => { store.setView({ animId: m.id, playing: true }); });
    const more = h('button', 'rm-own-more', '…');
    more.type = 'button';
    more.setAttribute('aria-label', `${m.name} の操作`);
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => d.openMore(more, items(m.id), `${m.name} の操作`));
    card.append(main, more);
    markSound(card, m);
    return card;
  };
  const listSig = (): string => ownListSig(shown(), d.view(), d.family());
  function render(): void {
    sig = listSig();
    const list = ownMotionsFor(shown(), d.view(), d.family());
    count.textContent = ownCountText(list.length);
    d.closeMore();
    const top = grid.scrollTop;
    grid.replaceChildren(...list.map(cardOf));
    grid.scrollTop = top;
    bar.replaceChildren();
    bar.hidden = true;
    empty.hidden = list.length > 0;
    grid.hidden = list.length === 0;
    const target = list.find((m) => m.id === renaming);
    if (!target) renaming = null;
    else {
      bar.hidden = false;
      bar.append(inlineInput(target.name, '動きの名前', (v) => {
        renaming = null;
        if (v !== null) {
          const name = checkMotionName(v);
          const now = kept(target.id);
          if (!name) ctx.toast('名前を入れます', 'error');
          else if (now && name !== now.name) store.commitMotion({ ...now, name }, '名前を変える');
        }
        render();
      }));
    }
    mark();
  }
  let marked: string | null = null;
  function mark(): void {
    const cur = store.view.animId;
    for (const b of grid.querySelectorAll<HTMLButtonElement>('.rm-own-main')) {
      const on = b.dataset.motion === cur;
      b.setAttribute('aria-checked', String(on));
      // 新しく選んだ札が、箱の外に隠れていたら見せる（作った動きが一覧の下に隠れて、何も起きていないように見える）
      if (!on || marked === cur || !b.parentElement) continue;
      const at = b.parentElement.offsetTop - grid.offsetTop, end = at + b.offsetHeight;
      if (at < grid.scrollTop) grid.scrollTop = at; else if (end > grid.scrollTop + grid.clientHeight) grid.scrollTop = end - grid.clientHeight;
    }
    marked = cur;
  }
  const offGuide = guide?.subscribe((id) => {
    const main = [...grid.querySelectorAll<HTMLElement>('.rm-own-main')].find((b) => b.dataset.motion === id);
    const m = store.motions.find((x) => x.id === id);
    if (main?.parentElement && m) markSound(main.parentElement, m);
  });

  return {
    el, grid, render, mark,
    refresh() { if (shouldRebuildOwn(sig, listSig())) render(); else mark(); },
    compose: openCompose,
    presetOf: (id) => compose.presetOf(id),
    leave() { compose.leave(); shift.leave(); },
    dispose() { offGuide?.(); sounds.dispose(); compose.dispose(); shift.dispose(); },
  };
}
