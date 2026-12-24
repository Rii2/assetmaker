// 「演じる」欄の入口（③ の先頭。「演じて作る…」が open を呼ぶ）: 開け閉めと、録り終えた後の再生・知らせ。中身は ui-live-session.ts。
// 仕様は docs/assetmaker/pro-ui-spec.md §5・口は src/rig/ui-types.ts の RigLivePanel。閉じたら、カメラ・マイク・読む係を必ず放す。
import './rig-live.css';
import { button, line } from './ui-live-dom.ts';
import { madeText } from './ui-live-model.ts';
import { openSession } from './ui-live-session.ts';
import type { Again, LiveSession, Made } from './ui-live-session.ts';
import { followSound } from './ui-live-take.ts';
import { I_X } from './ui-a-kit.ts';
import { h } from './ui-motion-dom.ts';
import type { RigLiveMount } from './ui-types.ts';

const LOST = '録っている途中で画面を移ったので、録った物は残っていません';
/** 音を合わせておく回数（元に戻せる手の数と同じ）。 */
const SOUNDS = 50;

export const mountLive: RigLiveMount = (ctx) => {
  const { store } = ctx; const el = h('div', 'lv'); el.hidden = true;
  const subs = new Set<(open: boolean) => void>(); const emit = (open: boolean): void => { for (const cb of [...subs]) cb(open); };
  let session: LiveSession | null = null; let from: Element | null = null; let shape = '';
  /** 知らせを出している間の、消す条件（その動きを選んでいて、何も変えていない間だけ出す）。 */
  let noted: { id: string; settled: unknown } | null = null; const offSounds: (() => void)[] = [];
  const app = document.getElementById('app');
  const shapeNow = (): string => { const c = store.character; return c ? `${c.view}|${c.family}|${store.template.id}` : ''; };

  function clearNote(): void { if (noted) { noted = null; el.replaceChildren(); el.hidden = true; } }
  function showNote(made: Made): void {
    const box = h('div', 'lv-made'); const again = button('もう一度録る'); const x = h('button', 'icon-btn lv-x'); x.type = 'button'; x.setAttribute('aria-label', 'この知らせを閉じる'); x.dataset.tip = '閉じる'; x.innerHTML = I_X;
    const said = made.more ? `${madeText(made.note)}。${made.more}` : madeText(made.note); box.tabIndex = -1; box.setAttribute('role', 'group'); box.setAttribute('aria-label', said.replaceAll('|', ''));
    again.addEventListener('click', () => { const { again: a } = made; clearNote(); a.before(); open(a); });
    x.addEventListener('click', clearNote);
    box.append(line(said), x, again); el.replaceChildren(box); el.hidden = false; noted = { id: made.id, settled: store.settled };
    box.scrollIntoView({ block: 'nearest' }); box.focus({ preventScroll: true }); // ボタンに置くと、Space（再生・停止）で録り直してしまう
  }

  function open(again: Again | null = null): void {
    if (session || !shapeNow()) return;
    clearNote(); if (!again) from = document.activeElement; shape = shapeNow(); // 録り直しの時は、初めに開いたボタンのまま（知らせのボタンは、もう無い）
    const s = session = openSession(ctx, again, (made) => { if (session === s) close(made); });
    el.replaceChildren(s.el); el.hidden = false; emit(true);
    el.scrollIntoView({ block: 'start' }); s.focus();
  }
  function close(made?: Made): void {
    const s = session; if (!s) return;
    session = null; s.dispose(); el.replaceChildren(); el.hidden = true; emit(false);
    if (!made) { if (from instanceof HTMLElement && from.isConnected) { from.focus({ preventScroll: true }); from.scrollIntoView({ block: 'nearest' }); } return; }
    if (made.sound && ctx.guide) { offSounds.push(followSound(store, ctx.guide, made.sound)); if (offSounds.length > SOUNDS) offSounds.shift()!(); } // 続けて重ねたら、その数だけ戻れるように、前の回の分も残す
    store.setView({ animId: made.id }); ctx.seek?.(0); store.setView({ playing: true }); showNote(made); // 録った物を、頭から見せる
  }

  /** ほかの所へ移ったので閉じる。録っている途中なら、録った物が残らない事を知らせる。 */
  function away(): void { const lost = session?.unsaved; close(); if (lost) ctx.toast(LOST, 'info', 6000); }

  let studio = store.view.studio;
  const offStore = store.subscribe(() => {
    const { step, animId } = store.view, entered = store.view.studio && !studio; studio = store.view.studio;
    if (session && (step !== 3 || shapeNow() !== shape || entered)) away(); // 別の段を開いた・キャラクターを閉じた・替えた・動きを直し始めた（演じている間は、関節をつかめない）
    if (noted && (step !== 3 || animId !== noted.id || store.settled !== noted.settled || !store.character)) clearNote();
  });
  const watch = new MutationObserver(() => { if (app?.dataset.ws !== 'rig') away(); });
  if (app) watch.observe(app, { attributes: true, attributeFilter: ['data-ws'] });
  const leave = (): void => close(); window.addEventListener('pagehide', leave);

  return {
    el, get opened() { return session !== null; }, open: () => open(), close: away,
    onToggle(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() { close(); clearNote(); for (const off of offSounds.splice(0)) off(); offStore(); watch.disconnect(); window.removeEventListener('pagehide', leave); subs.clear(); },
  };
};
