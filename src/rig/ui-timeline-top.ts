// タイムラインの上の行（名前・長さ・入切・コピーなど・終わる）と、入り切らない物の小窓 `…`。並べる数は timeline-model.ts の planTopRow。
import { isMouthRow, resizeUnderSound } from './compose.ts';
import { closeLoop, setDuration } from './motion-edit.ts';
import { MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import { placePop, planTopRow, pruneSelection, refId, TOP_H, TOP_ITEMS } from './timeline-model.ts';
import type { TopItemId } from './timeline-model.ts';
import { h } from './ui-motion-dom.ts';
import { press } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';

/** 上の行と `…` から呼ぶ事（中身は、それぞれの部品）。from = 小さな窓を出す所。 */
export interface TopActs {
  copy(): void;
  paste(): void;
  mirror(): void;
  graph(): void;
  poses(from: HTMLElement): void;
  sound(): void;
  event(from: HTMLElement): void;
  slot(from: HTMLElement): void;
  all(): void;
  clearRange(): void;
  zoom(factor: 1 | -1): void;
  full(): void;
}
/** ボタンの見た目を決める、今の様子。 */
export interface TopState {
  graph: boolean;
  /** 貼れない理由（貼れるなら空）と、控えの種類。 */
  paste: { ok: boolean; why: string; keys: boolean };
  hasRange: boolean;
  zoomed: boolean;
  canZoomIn: boolean;
  /** 音を敷けるか（音の置き場があるか）。 */
  sound: boolean;
}
export interface TlTop {
  /** 上の行と `…` の小窓。 */
  readonly el: HTMLElement;
  readonly pop: HTMLElement;
  /** 幅 width に合わせて並べ直す。 */
  place(width: number): void;
  sync(): void;
  dispose(): void;
}

const button = (cls: string, text: string, label: string, title = ''): HTMLButtonElement => {
  const b = h('button', `tl-ctl${cls ? ` ${cls}` : ''}`, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  if (title) b.title = title;
  return b;
};

export function createTop(ctx: TlCtx, act: TopActs, state: () => TopState): TlTop {
  const { store, actions } = ctx;
  const el = h('div', 'tl-top'), name = h('span', 'tl-name'), ctls = h('div', 'tl-ctls'), pop = h('div', 'tl-pop');
  const more = button('tl-more', '…', 'そのほかの操作'), done = button('tl-done', '終わる', 'スタジオを終わる');
  more.dataset.tip = 'そのほかの操作';
  more.setAttribute('aria-haspopup', 'true');
  more.setAttribute('aria-expanded', 'false');
  pop.hidden = true;
  el.append(name, ctls, more, done);

  // ---- 長さ ----
  const dur = h('label', 'tl-ctl tl-dur'), box = h('input', 'tl-num');
  box.type = 'number';
  box.min = String(MOTION_MIN_SECONDS); box.max = String(MOTION_MAX_SECONDS); box.step = '0.25';
  box.setAttribute('aria-label', '長さ（秒）');
  dur.append(box, h('span', '', '秒'));
  function commitDuration(): void {
    const a = ctx.anim();
    if (!a) return;
    const v = Number(box.value);
    if (!Number.isFinite(v) || box.value.trim() === '') { box.value = String(a.duration); return; }
    const d = Math.round(Math.min(MOTION_MAX_SECONDS, Math.max(MOTION_MIN_SECONDS, v)) * 100) / 100;
    box.value = String(d);
    if (Math.abs(d - a.duration) < 1e-6) return;
    const sound = !!ctx.guide?.get(a.id), resized = sound ? resizeUnderSound(a, d) : setDuration(a, d, 'scale'), next = resized.loop ? closeLoop(resized) : resized, k = d / a.duration;
    // キーは時刻で指すので、選びも同じ割合でずらす（そのままだと、元の時刻へ来た別のキーを指す）。音に合わせてある口のキーは動いていない
    const refs = ctx.keys.refs.map((r) => ({ ...r, t: Math.min(d, sound && isMouthRow(r, a.family) ? r.t : r.t * k) }));
    ctx.commit(next, '長さを変える', [...pruneSelection(next, new Map(refs.map((r) => [refId(r), r]))).values()]);
  }
  box.addEventListener('change', commitDuration);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitDuration(); box.blur(); ctx.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const a = ctx.anim(); if (a) box.value = String(a.duration); box.blur(); }
  });

  // ---- 並べる物（12 個）----
  const loop = button('tl-tog', '繰り返し', '繰り返す'), ground = button('tl-tog', '接地', '接地をそろえる');
  const finish = button('tl-tog', '仕上がり', '仕上がりで見る', '接地・息・揺れ・なめらかな変形を掛けて見る（F）。見ている間は、関節をつかめません');
  const graph = button('tl-tog', 'グラフ', '値の動きをグラフで見る', '選んだ骨の値の動きを、線で見て直す（G）');
  const onion = button('tl-tog', 'オニオン', '前後のキーの姿勢を重ねる'), limits = button('tl-tog', '可動域', '可動域で止める');
  const trail = button('tl-tog', '通り道', '選んだ骨の通り道を出す', '選んだ骨が通る道を、線で出す（T）');
  const mirror = button('', '左右の写し', '今の時刻の姿勢を左右に写す'), copy = button('', 'コピー', '今の時刻のポーズをコピー'), paste = button('', '貼り付け', 'コピーしたポーズを今の時刻に貼り付け');
  const poses = button('', 'ポーズ集 ▾', 'ポーズ集');
  poses.setAttribute('aria-haspopup', 'menu');
  const ctl: Record<TopItemId, HTMLElement> = { duration: dur, loop, ground, finish, graph, onion, copy, paste, poses, limits, trail, mirror };
  for (const it of TOP_ITEMS) ctl[it.id].style.setProperty('--tl-w', `${it.w}px`);

  loop.addEventListener('click', () => {
    const a = ctx.anim();
    if (!a) return;
    if (a.loop) ctx.commit({ ...a, loop: false }, '繰り返しを切る');
    else ctx.commit(closeLoop({ ...a, loop: true }), '繰り返しを入れる'); // 全部の骨のトラックの継ぎ目を 0 の値にそろえる
  });
  ground.addEventListener('click', () => {
    const a = ctx.anim();
    if (!a) return;
    if (a.ground === 'lock') { const { ground: _g, ...rest } = a; ctx.commit(rest, '接地をやめる'); } else ctx.commit({ ...a, ground: 'lock' }, '接地をそろえる');
  });
  finish.addEventListener('click', () => store.setView({ finish: !store.view.finish }));
  onion.addEventListener('click', () => store.setView({ onion: !store.view.onion }));
  limits.addEventListener('click', () => store.setView({ limitsOn: !store.view.limitsOn }));
  trail.addEventListener('click', () => {
    store.setView({ trail: !store.view.trail });
    if (store.view.trail && !store.view.selectedBone) actions.toast('絵の中の関節を押して骨を選ぶと、通り道が出ます');
  });
  graph.addEventListener('click', act.graph);
  copy.addEventListener('click', act.copy);
  paste.addEventListener('click', act.paste);
  mirror.addEventListener('click', act.mirror);
  poses.addEventListener('click', () => act.poses(pop.contains(poses) ? more : poses)); // 畳んでいる時は、小窓ごと消えるので `…` から出す
  done.addEventListener('click', () => store.setView({ studio: false }));

  // ---- `…` にいつも入る物（8 個）----
  const sep = h('i', 'tl-pop-sep');
  sep.setAttribute('role', 'separator');
  const extra = (text: string, run: () => void, title = ''): HTMLButtonElement => { const b = button('', text, '', title); b.addEventListener('click', run); return b; };
  const sound = extra('音を敷く…', act.sound, 'セリフや曲を、この動きに重ねて鳴らします');
  const event = extra('合図を打つ', () => act.event(more), '足音や当たりの時刻を、ゲーム用の書き出しに入れます（M）');
  const slot = extra('絵のキーを足す…', () => act.slot(more), '絵の差し替え・透明度・描く順を、今の時刻に打ちます');
  const all = extra('全部を選ぶ', act.all, '見えている行のキーを全部選びます（Ctrl+A）');
  const clear = extra('再生範囲を消す', act.clearRange);
  const zoomIn = extra('拡大', () => act.zoom(1)), zoomOut = extra('縮小', () => act.zoom(-1)), full = extra('全体を見る', act.full);
  /** 続けて押す物は、押しても小窓を閉じない。 */
  const stay: readonly Element[] = [zoomIn, zoomOut, full];

  // ---- 小窓 ----
  let open = false;
  /** 上の空き（ステージの上端まで）と下の空き（画面の下まで）を測って、広い方へ開く。入らなければ空きに合わせて中をスクロール。 */
  function placeNow(): void {
    pop.style.maxHeight = 'none';
    pop.classList.remove('tl-pop-down');
    const need = pop.offsetHeight, bounds = ctx.el.closest('.rg-root')?.getBoundingClientRect(), r = ctx.el.getBoundingClientRect();
    const top = Math.max(0, bounds?.top ?? 0), bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    const at = placePop(r.top - top - 8, bottom - (r.top + TOP_H + 4) - 4, need);
    pop.classList.toggle('tl-pop-down', at.dir === 'down');
    pop.style.maxHeight = `${at.maxH}px`;
  }
  /** 開いている間は、フォーカスがどこにあっても Esc で閉じる（一覧や窓が上に出ている時は、そちらが先）。 */
  const onEsc = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || document.querySelector('.ra-menu, dialog[open]') || document.activeElement === box) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false, true);
  };
  function setOpen(on: boolean, focusBack = false): void {
    if (on === open) return;
    open = on;
    pop.hidden = !on;
    more.setAttribute('aria-expanded', String(on));
    if (on) { document.addEventListener('keydown', onEsc, true); sync(); placeNow(); return; }
    document.removeEventListener('keydown', onEsc, true);
    if (focusBack) more.focus();
  }
  more.addEventListener('click', (e) => {
    setOpen(!open);
    if (open && e.detail === 0) pop.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')?.focus(); // キーで開いた時は、中の初めの物へ
  });
  pop.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('button');
    if (!b || stay.includes(b)) return;
    setOpen(false);
    if (document.activeElement === null || document.activeElement === document.body) ctx.focus(); // 押したボタンごと消えるので、フォーカスをタイムラインへ
  });
  const outside = (e: PointerEvent): void => { if (open && !pop.contains(e.target as Node) && !more.contains(e.target as Node)) setOpen(false); };
  document.addEventListener('pointerdown', outside, true);

  /** 幅に合わせて、並べる物は上の行・畳む物は `…` の小窓へ（同じ部品を移すだけ）。 */
  function place(width: number): void {
    const plan = planTopRow(width), inline: HTMLElement[] = [], folded: HTMLElement[] = [];
    for (const it of TOP_ITEMS) (plan.visible.includes(it.id) ? inline : folded).push(ctl[it.id]);
    ctls.replaceChildren(...inline);
    pop.replaceChildren(...folded, ...(folded.length ? [sep] : []), sound, event, slot, all, clear, zoomIn, zoomOut, full);
    pop.classList.toggle('is-wide', folded.length > 2); // 多い時は 2 列
    if (open) placeNow();
  }
  function sync(): void {
    const a = ctx.anim(), v = store.view, s = state(), none = !a;
    name.textContent = a?.name ?? '';
    name.title = a?.name ?? '';
    if (a && document.activeElement !== box) box.value = String(Math.round(a.duration * 100) / 100);
    press(loop, !!a?.loop); press(ground, a?.ground === 'lock'); press(finish, v.finish); press(graph, s.graph);
    press(onion, v.onion); press(limits, v.limitsOn); press(trail, v.trail);
    for (const b of [box, loop, ground, graph, copy, poses, event, slot, all, trail, finish]) b.disabled = none;
    const side = ctx.view() === 'side', picked = ctx.keys.refs.length > 0;
    mirror.disabled = none || side;
    mirror.title = side ? '横向きでは使えません' : '';
    copy.setAttribute('aria-label', picked ? '選んだキーをコピー' : '今の時刻のポーズをコピー');
    paste.disabled = none || !s.paste.ok;
    paste.title = s.paste.ok ? '' : s.paste.why;
    paste.setAttribute('aria-label', s.paste.keys ? 'コピーしたキーを今の時刻に貼り付け' : 'コピーしたポーズを今の時刻に貼り付け');
    sound.disabled = none || !s.sound;
    // 押せない物は、なぜ押せないかを title に
    const able = (b: HTMLButtonElement, on: boolean, how: string, why: string): void => { b.disabled = none || !on; b.title = on ? how : why; };
    able(clear, s.hasRange, '', '再生範囲は、まだ決めていません（I・O のキーで決めます）');
    able(zoomIn, s.canZoomIn, 'Ctrl を押しながらホイールでも拡大できます（＋）', 'これより大きくはできません');
    able(zoomOut, s.zoomed, 'Ctrl を押しながらホイールでも縮小できます（−）', 'もう全体が見えています');
    able(full, s.zoomed, '', 'もう全体が見えています');
    if (open && document.activeElement instanceof HTMLButtonElement && pop.contains(document.activeElement) && document.activeElement.disabled) more.focus(); // 押せなくなったボタンに、フォーカスを残さない
  }

  return { el, pop, place, sync, dispose() { setOpen(false); document.removeEventListener('pointerdown', outside, true); } };
}
