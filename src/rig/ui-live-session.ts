// 「演じる」欄を 1 回開いている間の物: 欄の並び・使う物の入切・録りの流れ（数える → 録る → まとめる → 渡す）。仕様は docs/assetmaker/pro-ui-spec.md §5。
// 閉じる・画面を替える・キャラクターを閉じる・ページを離れる のどれでも、片付けは dispose の 1 か所だけ（カメラ・マイク・読む係・窓・耳・待ち）。
import { cancelled } from './live/device.ts';
import { createLiveSource } from './live/source.ts';
import type { MicLive } from './live/types.ts';
import { mountCamera, faceLink } from './ui-live-cam.ts';
import { button, clock, inner, isCancel, line, lockable, note, pickRow, row, say, sleep, textOf } from './ui-live-dom.ts';
import type { LiveHub, LiveUse, Note } from './ui-live-dom.ts';
import { listenKeys } from './ui-live-keys.ts';
import { mountMic } from './ui-live-mic.ts';
import {
  countAt, COUNT_SECONDS, createHolds, destText, GRAINS, isOpen, LIVE_FPS, mouthText, NO_BASE, NOTHING_IN_VIDEO, NOTHING_TAKEN, overName, readPrefs, savePrefs, takeName, thinOf, timeText,
} from './ui-live-model.ts';
import type { Grain, MadeNote } from './ui-live-model.ts';
import { mountPad } from './ui-live-pad.ts';
import { finishTake, keepSound, layTake } from './ui-live-take.ts';
import type { Laid, Take } from './ui-live-take.ts';
import { mountTune } from './ui-live-tune.ts';
import { mountVideo, readVideo } from './ui-live-video.ts';
import type { Front, VideoParts } from './ui-live-video.ts';
import { mountWindow } from './ui-live-window.ts';
import { fieldEl, h, help, segEl } from './ui-motion-dom.ts';
import { canAddMotion, MOTION_LIMIT_TEXT } from './ui-motion-model.ts';
import type { RigAnimation } from './types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { readMouthOptions, readVoiceProfile } from './voice-prefs.ts';

export type UseId = 'camera' | 'mic' | 'hand';
type Dest = 'new' | 'over';
/** もう一度録る時に、同じ支度にするための物。 */
export interface Again { readonly uses: readonly UseId[]; readonly over: boolean; readonly dest: Dest; /** 先に、前の 1 回を片付ける（重ねた 1 手を戻す・元の動きを選び直す）。 */ before(): void }
/** 録れた物。note.seconds = できた動きの長さ。sound = 自分の動きに重ねて音を替えた時の、前と後（元に戻す時に、音も合わせるため）。 */
export interface Made { readonly id: string; readonly note: MadeNote; /** 重ねる時に起きた事（知らせの後ろに足す文。無ければ空）。 */ readonly more: string; readonly again: Again; readonly sound?: Laid }
export interface LiveSession { readonly el: HTMLElement; /** 録っている途中か、録った物をまとめている途中か（今閉じると、録った物が残らない）。 */ readonly unsaved: boolean; focus(): void; dispose(): void }

/** idle = 待っている・wait = 使う物の用意・count = 数えている・rec = 録っている・making = まとめている。 */
type Phase = 'idle' | 'wait' | 'count' | 'rec' | 'making';
interface Use { readonly id: UseId; readonly btn: HTMLButtonElement; readonly part: LiveUse; readonly tell: Note; on: boolean; ready: boolean; turn: number }

/** 録りの途中（用意・数え・録り・まとめ）の欄。無ければ null。 */
let taking: (() => boolean) | null = null;
/** 演じる欄が、録りの途中か。この間は、ほかの欄で物ができても、選びとスタジオを替えない。 */
export const isTaking = (): boolean => taking?.() ?? false;

/** 欄を開く。close = 閉じてほしい時に呼ぶ（made = 録れた物）。 */
export function openSession(ctx: RigSectionCtx, again: Again | null, close: (made?: Made) => void): LiveSession {
  const { store } = ctx; const life = new AbortController(); const { signal } = life;
  let prefs = readPrefs(); let character = store.character!;
  const rig = createLiveSource({ character: () => (character = store.character ?? character), template: () => store.template, options: () => prefs.options });
  const hub: LiveHub = { ctx, rig, signal, get prefs() { return prefs; }, save(p) { prefs = { ...prefs, ...p }; savePrefs(prefs); } };
  const link = faceLink(); const holds = createHolds();

  let phase: Phase = 'idle'; let packing = false; let quit: AbortController | null = null; let countFrom = 0; let ownMouth = false; let recMic: MicLive | null = null; let speedWas: number | null = null;
  let over = again?.over ?? false; let dest: Dest = again?.dest ?? 'new'; let wasHeld = 0;
  /** 録り始めた（作り始めた）時に選んでいた動き。録り終えるまで、これに重ねる（待つ間に選びが替わっても変えない）。undefined = 録っていない。 */
  let goal: string | null | undefined;
  const busyNow = (): boolean => phase !== 'idle'; taking = busyNow;
  const baseNow = (): RigAnimation | null => { const id = goal === undefined ? store.view.animId : goal; return id === null ? null : ctx.animations().find((a) => a.id === id) ?? null; };
  const names = (): string[] => store.motions.map((m) => m.name);

  // ---- 欄 ----
  const el = h('div', 'lv-panel'); el.setAttribute('role', 'region'); el.setAttribute('aria-label', '演じる');
  const closeBtn = button('閉じる', 'btn-ghost'); closeBtn.addEventListener('click', () => close());
  const head = h('div', 'lv-head'); head.append(h('h3', 'lv-title', '演じる'), closeBtn);

  const pad = mountPad(hub, holds);
  const lost = (id: UseId) => (text: string): void => { const u = uses.find((x) => x.id === id)!; u.on = u.ready = false; u.turn++; u.tell.say(text, true); if (phase === 'count' && !uses.some((x) => x.on)) drop(); else sync(); }; // 数えている間に、使う物が 1 つも無くなったら、録り始めない
  const mic = mountMic(hub, lost('mic'));
  const useOf = (id: UseId, name: string, part: LiveUse): Use => {
    const u: Use = { id, btn: button(name), part, tell: note(), on: false, ready: false, turn: 0 };
    u.btn.classList.add('lv-use'); u.btn.dataset.use = id; u.btn.addEventListener('click', () => { void turn(u, !u.on); });
    return u;
  };
  const uses: readonly Use[] = [useOf('camera', 'カメラ', mountCamera(hub, link, lost('camera'))), useOf('mic', 'マイク', mic), useOf('hand', '手で', pad)];
  const [camera, , hand] = uses;
  const useField = fieldEl('使う物', lockable(row(...uses.map((u) => u.btn))), 'いくつでも一緒に使えます。口は、マイク → 手 → カメラ の順に、声やキーのある物が動かします');
  const mouth = h('p', 'rm-note lv-mouth');

  const ground = segEl('体の動き', [{ v: 'rest', t: '止めたまま' }, { v: 'motion', t: '今の動きの上に' }], (v) => { over = v === 'motion'; dest = over ? 'over' : 'new'; sync(); });
  const groundField = fieldEl('体の動き', lockable(ground.el), '「今の動きの上に」を選ぶと、歩きなどを再生しながら、その上で演じられます');
  const noBase = line(NO_BASE); groundField.el.append(noBase);
  const place = segEl('録った物', [{ v: 'new', t: '新しい動きにする' }, { v: 'over', t: '今の動きに重ねる' }], (v) => { dest = v as Dest; sync(); });
  const placeText = h('p', 'rm-note'); const placeField = fieldEl('録った物', lockable(place.el)); placeField.el.append(placeText);
  const win = mountWindow(hub, (w) => listenKeys(w, keys));

  const recBtn = button('', 'btn-primary'); recBtn.classList.add('lv-rec'); recBtn.setAttribute('aria-keyshortcuts', 'R'); const recText = h('span'); recBtn.append(recText, h('kbd', undefined, 'R'));
  recBtn.addEventListener('click', record);
  const time = h('span', 'lv-time');
  const count = h('label', 'chk'); const countBox = h('input'); countBox.type = 'checkbox'; countBox.checked = prefs.count; count.append(countBox, '3 つ数えてから');
  countBox.addEventListener('change', () => hub.save({ count: countBox.checked }));
  const grain = h('select'); grain.append(...GRAINS.map((g) => { const o = h('option', undefined, g.name); o.value = g.id; return o; })); grain.value = prefs.grain;
  grain.addEventListener('change', () => hub.save({ grain: grain.value as Grain }));
  const grainRow = row(pickRow('細かさ', grain), help('録った物に打つキーの多さです。「細かい」は演じたとおりに、「粗い」は後で直しやすくなります', '細かさ'));
  const why = note(); const tell = note(); const spoken = h('span', 'rg-sr'); spoken.setAttribute('role', 'status');
  const dock = h('div', 'lv-dock'); dock.append(row(recBtn, time), lockable(row(count, grainRow)), why.el, tell.el, spoken);
  const video = mountVideo((file, front) => { void fromVideo(file, front); }, ctx);
  el.append(head, useField.el, ...uses.flatMap((u) => [u.tell.el, u.part.el]), mouth, groundField.el, mountTune(hub), win.el, dock, placeField.el, video.el);

  // ---- ステージに重ねる物（録っている間の赤い枠・数える字）----
  const cover = h('div', 'lv-cover'); cover.setAttribute('aria-hidden', 'true'); cover.hidden = true;
  const coverNum = h('b'); const coverTime = h('span'); cover.append(coverNum, coverTime);
  document.querySelector('#rig-stage .rg-view')?.append(cover);

  // ---- 状態を画面へ ----
  const busy = (): boolean => uses.some((u) => u.part.busy); const opening = (u: Use): boolean => u.on && (!u.ready || u.part.opening);
  const noRoom = (): boolean => (dest === 'new' || baseNow()?.builtin !== false) && !canAddMotion(store.motions.length);
  const LIMIT = `${MOTION_LIMIT_TEXT}。|「自分の動き」から、|要らない物を|消してください`;
  function whyNot(): string | null {
    if (!uses.some((u) => u.on)) return '「使う物」から、|1 つ選んでください';
    if (uses.some(opening)) return '用意ができると、|録れます'; // 1 つでも途中なら待つ（マイクを押したのに、黙って音の無い録りにしない）
    if (busy()) return '覚え終わると、|録れます';
    return noRoom() ? LIMIT : null;
  }
  const REC_TEXT: Readonly<Record<Phase, string>> = { idle: '録る', wait: 'やめる', count: 'やめる', rec: '止める', making: '録る' };
  const SPOKEN: Readonly<Record<Phase, string>> = { idle: '', wait: '用意しています', count: '3 つ数えてから録ります', rec: '録っています', making: 'まとめています' };
  function sync(): void {
    if (signal.aborted) return;
    const idle = phase === 'idle'; const base = baseNow(); if (idle && !base) { over = false; dest = 'new'; }
    el.dataset.state = phase; cover.dataset.state = phase; cover.hidden = phase !== 'count' && phase !== 'rec';
    for (const f of el.querySelectorAll<HTMLFieldSetElement>('.lv-lock')) f.disabled = !idle;
    for (const u of uses) { u.btn.setAttribute('aria-pressed', String(u.on)); u.btn.setAttribute('aria-busy', String(opening(u))); }
    for (const s of [ground, place]) s.el.querySelector<HTMLButtonElement>('button:last-child')!.disabled = !base;
    noBase.hidden = base !== null;
    ground.set(over ? 'motion' : 'rest'); place.set(dest); say(placeText, destText(dest === 'over', base));
    const reason = idle ? whyNot() : null; why.say(reason); recBtn.disabled = phase === 'making' || reason !== null; recText.textContent = REC_TEXT[phase];
    spoken.textContent = SPOKEN[phase]; if (idle) time.textContent = timeText(0); if (idle) video.sync();
  }
  /** ステージの 1 コマごと（ステージの仕事が終わった後に呼ばれる）。 */
  function tick(): void {
    if (signal.aborted) return;
    for (const u of uses) if (u.on) u.part.paint();
    win.paint(); say(mouth, mouthText(rig.mouthFrom, rig.mouth, prefs.options.parts.mouth, hand.on));
    const held = Number(busy()) + 2 * Number(uses.some(opening)); if (held !== wasHeld) { wasHeld = held; sync(); }
    if (phase === 'count') {
      const n = countAt(clock() - countFrom);
      if (n === 0) startTake(); else if (coverNum.textContent !== String(n)) { coverNum.textContent = String(n); time.textContent = `あと ${n}`; }
    }
    if (phase !== 'rec') return;
    if (rig.mouthFrom !== 'mic' && isOpen(rig.mouth)) ownMouth = true;
    const at = timeText(rig.seconds); time.textContent = at; coverTime.textContent = `${at.split(' ')[0]} 秒`; // 2 か所の時間を、同じ数に
    if (!rig.recording) void finish(); // 20 秒になった
  }

  // ---- 使う物の入切 ----
  async function turn(u: Use, on: boolean): Promise<void> {
    if (u.on === on) return;
    const mine = ++u.turn; u.on = on; u.ready = false; u.tell.say(null); tell.say(null);
    if (!on) { u.part.stop(); sync(); return; }
    sync();
    try { await u.part.start(); if (mine !== u.turn) return; u.ready = true; } catch (e) {
      if (mine !== u.turn) return;
      u.part.stop(); u.on = false; if (!isCancel(e)) u.tell.say(textOf(e), true);
    }
    sync();
  }

  // ---- 録る ----
  /** 下に敷いた動きを、ahead 秒の後にちょうど頭へ来る所から、普通の速さで回す（重ねる時に、時刻がそろう）。 */
  function lineUp(ahead: number): void {
    const len = over ? baseNow()?.duration ?? 0 : 0; if (!(len > 0)) return;
    speedWas ??= store.view.speed; ctx.seek?.((len - (ahead % len)) % len); store.setView({ speed: 1, playing: true });
  }
  function endOver(): void { if (speedWas !== null) { store.setView({ speed: speedWas }); speedWas = null; } }
  function record(): void {
    if (phase === 'rec') void finish(); else if (phase === 'count' || phase === 'wait') drop(); else if (phase === 'idle') begin();
  }
  function begin(): void {
    if (whyNot() !== null) { goal = undefined; sync(); return; }
    if (goal === undefined) goal = store.view.animId;
    tell.say(null); coverNum.textContent = ''; coverTime.textContent = ''; if (hand.ready) pad.el.scrollIntoView({ block: 'nearest' }); // 下の方の設定を見ていても、盤をすぐ使えるように
    if (!prefs.count) { startTake(); return; }
    phase = 'count'; countFrom = clock(); lineUp(COUNT_SECONDS); sync();
  }
  function startTake(): void {
    phase = 'rec'; ownMouth = false; coverNum.textContent = ''; recMic = mic.live; lineUp(0);
    rig.startRecord({ name: takeName(names()), fps: LIVE_FPS, thin: thinOf(prefs.grain) }); recMic?.startRecord();
    sync();
  }
  /** やめる（録った物は捨てる）。 */
  function drop(): void {
    quit?.abort(); quit = null; rig.stopRecord(); recMic?.stopRecord(); recMic = null; endOver();
    for (const x of el.querySelectorAll('.help-wrap.open')) x.classList.remove('open'); // マウスの下に来て隠してあった「?」を、やめた時に急に出さない（次の Esc が、その吹き出しに取られる）
    phase = 'idle'; goal = undefined; tell.say('やめました'); sync();
  }
  async function finish(): Promise<void> {
    if (phase !== 'rec') return;
    const seconds = rig.seconds; const motion = rig.stopRecord(readMouthOptions()); const voice = recMic?.stopRecord() ?? null; recMic = null; endOver(); packing = true;
    await make('まとめています…', NOTHING_TAKEN, async () => ({ motion, seconds, sound: voice?.length ? { channels: [voice], length: voice.length } : null, soundName: '録った声', ownMouth }));
  }
  async function fromVideo(file: File, front: Front): Promise<void> {
    if (phase !== 'idle') return;
    if (noRoom()) { tell.say(LIMIT, true); return; }
    goal = store.view.animId; void turn(camera, false); // 顔を読む係は、1 度に 1 つしか読めない
    await make('動画を読んでいます…', NOTHING_IN_VIDEO, (q) => {
      const reading = readVideo(file, front, { hub, link, name: takeName(names()), quit: q });
      el.closest('.rig-sec')?.querySelector('.rig-busy')?.scrollIntoView({ block: 'center' }); // 進みと「中止」は、押したボタンの下（③ の終わり）に出る
      return reading;
    });
  }
  /** 録った物（か、動画）を動きにして、渡す。nothing = 何も録れていなかった時の文。 */
  async function make(text: string, nothing: string, parts: (q: AbortController) => Promise<VideoParts>): Promise<void> {
    phase = 'making'; const q = quit = inner(signal); tell.say(text); sync();
    try {
      await sleep(0.05, q.signal); // 上の文を 1 度描いてから、重い計算へ
      const p = await parts(q);
      const take = await finishTake({
        ...p, name: takeName(names()), character, family: store.template.family, talk: prefs.options.parts.mouth, gain: prefs.options.gain.mouth, options: readMouthOptions(), profile: readVoiceProfile(), signal: q.signal,
      });
      if (q.signal.aborted) throw cancelled(); // 声の無い録りは、途中で中止を見る所を通らない
      const made = take && await deliver(take);
      if (signal.aborted) return;
      if (made) { close(made); return; }
      tell.say(nothing, true);
    } catch (e) { tell.say(isCancel(e) ? 'やめました' : textOf(e), !isCancel(e)); }
    quit = null; phase = 'idle'; packing = false; goal = undefined; sync(); tell.el.scrollIntoView({ block: 'nearest' });
  }
  /** 自分の動きに入れる（どれも 1 手）。何も変わらなければ null。 */
  async function deliver(take: Take): Promise<Made | null> {
    const { motion, guide } = take; const under = (): RigAnimation | null => (dest === 'over' ? baseNow() : null); let base = under(); let keep = false;
    if (base && !base.builtin) {
      if (!layTake(base, motion, base.name)) return null;
      keep = !!guide && !!ctx.guide?.get(base.id) && !await ctx.confirm(`「${base.name}」には、もう音が敷いてあります。今回録った音に入れ替えますか？`, '入れ替える', '今の音のまま');
      if (signal.aborted) return null;
      base = under(); // 聞いている間に、声の口が付いた・消えたかもしれない
    }
    const gone = dest === 'over' && !base; const picked = goal != null && !baseNow() ? store.view.animId : goal ?? null;
    const cut = (next: RigAnimation): string => (base?.loop && !next.loop ? '|繰り返しを|切りました' : '');
    const setup = { uses: uses.filter((u) => u.ready).map((u) => u.id), over: over && !gone, dest: gone ? 'new' as const : dest };
    if (base && !base.builtin) {
      const was = ctx.guide?.get(base.id) ?? null; const now = keep ? null : guide;
      const next = layTake(base, keep ? keepSound(base, take) : motion, base.name); if (!next) return null;
      store.commitMotion(next, '演じて重ねる'); if (now) ctx.guide?.set(base.id, now);
      return {
        id: base.id, note: { name: base.name, seconds: next.duration, sound: now !== null, over: base.name }, more: cut(next), ...(now ? { sound: { before: base, after: next, was, now } } : {}),
        again: { ...setup, before: () => { if (store.motions.some((m) => m === next)) store.undo(); } },
      };
    }
    const next = base ? layTake(base, motion, overName(base.name, names())) : motion; if (!next) return null;
    if (!store.addMotion(next, base ? '演じて重ねる' : '演じて動きを作る')) throw new Error(LIMIT);
    if (guide) ctx.guide?.set(next.id, guide);
    return { id: next.id, note: { name: next.name, seconds: next.duration, sound: guide !== null, ...(base ? { over: base.name } : {}) }, more: gone ? '|重ねる動きが|無くなったので、|新しい動きに|しました' : cut(next), again: { ...setup, before: () => store.setView({ animId: picked }) } };
  }

  // ---- キー・つなぐ・片付け ----
  function escape(): void {
    if (uses.some((u) => u.part.cancel())) return;
    if (phase === 'making') quit?.abort(); else if (phase === 'idle') close(); else drop();
  }
  const keys = { holds, signal, record, escape, pad: pad.key };
  listenKeys(window, keys);
  const offStore = store.subscribe((what) => { if (what !== 'character') sync(); });
  ctx.setLive?.({ pose(dt) { pad.step(dt); const p = rig.pose(dt); queueMicrotask(tick); return p; }, blink: () => rig.blink(), over: () => (over && store.view.animId !== null ? 'motion' : 'rest'), once: () => phase === 'rec' });
  sync();
  if (again) {
    const want = uses.filter((u) => again.uses.includes(u.id)); phase = 'wait'; goal = store.view.animId; sync();
    void Promise.all(want.map((u) => turn(u, true))).then(() => {
      if (signal.aborted || phase !== 'wait') return;
      phase = 'idle'; if (want.every((u) => u.ready)) begin(); else { goal = undefined; sync(); } // 前と同じ支度ができなければ、数え始めない（理由は、その物の下に出ている）
    });
  } else void turn(hand, true);

  return {
    el, get unsaved() { return phase === 'rec' || packing; },
    focus() { if (hand.on) pad.focus(); else recBtn.focus({ preventScroll: true }); },
    dispose() {
      if (signal.aborted) return;
      if (taking === busyNow) taking = null;
      life.abort(); // 耳・待ち・許しの待ちは、これで片付く
      const steps = [...uses.map((u) => () => u.part.stop()), win.close, () => ctx.setLive?.(null), offStore, endOver, () => cover.remove(), () => el.remove()];
      for (const f of steps) try { f(); } catch (e) { console.error('演じる欄の片付けでつまずきました', e); } // 1 つつまずいても、残りは必ず放す
    },
  };
}
