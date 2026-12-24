// ③「作る」の「セリフから口パクを作る」（docs/assetmaker/pro-ui-spec.md §7）。入口は 3 つ（声を作る・声のファイル・文字だけ）。
// どの入口も声と文を 1 組（VoiceTake）返すだけで、口を作って動きにするのはここ。「口を作り直す」も同じ道を通る。
import { HOW_TEXT, mouthForVoice } from '../ai/mouth.ts';
import { VOICE_TEXT_MAX } from '../ai/voice-client.ts';
import { noteAi } from '../delivery/ai-log.ts';
import type { Pcm } from '../scene/mix.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import { mouthFromText, toMono } from '../voice/index.ts';
import type { MouthKey, Phone } from '../voice/types.ts';
import { lipSyncMotion, lipSyncName, voiceFileName } from './lipsync.ts';
import { duplicateMotion, simplifyMotion } from './motion-edit.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import type { RigAnimation, RigFamily, RigView, RigViewState } from './types.ts';
import type { RigGuide, RigSectionCtx } from './ui-types.ts';
import { isTaking } from './ui-live-session.ts';
import { fieldEl, h, segEl } from './ui-motion-dom.ts';
import { canAddMotion, MOTION_LIMIT_TEXT } from './ui-motion-model.ts';
import { mountMouthOptions } from './ui-mouth-options.ts';
import { composeName, keepHits, readEvents } from './ui-own-model.ts';
import { wavBlob } from './ui-sound-file.ts';
import { createSoundUndo } from './ui-sound-undo.ts';
import { mountVoiceFile } from './ui-voice-file.ts';
import { aimText, cutPcm, lengthText, LOOP_CUT_TEXT, mouthGapText, NO_AIM_TEXT, putMouth, samePcm, shiftMouth, SOUND_IN_VIDEO, soundName, TEXT_HOW, VOICE_AIMS, VOICE_WAYS, watchText } from './ui-voice-model.ts';
import type { VoiceAim, VoiceWay } from './ui-voice-model.ts';
import { mountVoiceSynth, voiceErrorText } from './ui-voice-synth.ts';
import { mountVoiceText } from './ui-voice-text.ts';
import { onVoiceProfile, readMouthOptions, readVoiceProfile, saveMouthOptions } from './voice-prefs.ts';

const VOICE_HELP = '声に合わせて口を動かす動きを作ります。「声を作る」はこの PC の声のエンジン（AivisSpeech・VOICEVOX）にセリフを読ませます。「声のファイル」は録った声を使います。「文字だけ」は音を付けず、文の長さだけ口を動かします';

/** 入口が用意した、声と文。 */
export interface VoiceTake {
  readonly text: string;
  /** 動きと音の名前の元（文。無ければファイルの名前）。 */
  readonly title: string;
  readonly duration: number;
  /** null = 音は無し（文字だけ）。 */
  readonly pcm: Pcm | null;
  /** 声のエンジンが返した WAV（あれば、保存する時にそのまま使う）。 */
  readonly wav?: Blob;
  readonly phones?: readonly Phone[];
  readonly timed?: boolean;
  /** 作った声の名前（AI の記録に残す）。 */
  readonly made?: string;
}
/** 入口 1 つ分の欄。 */
export interface VoiceSource {
  readonly el: HTMLElement;
  /** 作っている間の、進みの帯の文。 */
  readonly busyText: string;
  placeholder(): string;
  /** 札が選ばれた。 */
  shown(): void;
  /** セリフの文が変わった。 */
  typed(text: string): void;
  /** まだ作れない理由。作れるなら null。 */
  reason(text: string): string | null;
  take(text: string, signal: AbortSignal): Promise<VoiceTake>;
  dispose(): void;
}
export interface VoiceDeps {
  view(): RigView;
  family(): RigFamily;
  /** 今選んでいる動き（積んである物。プリセットか自分の動き）。 */
  current(): RigAnimation | null;
  /** 見ている間だけの物（重ねる・ずらす）を片付ける。 */
  leave(): void;
  /** この欄が開いた（ほかの入力の組を閉じる）。 */
  opened(): void;
}
export interface VoicePanel { readonly openBtn: HTMLButtonElement; readonly el: HTMLElement; close(): void; render(): void; dispose(): void }

const GONE_TEXT = '作った動きが、もうありません';

/** 画面を 1 度描かせる（口の計算は、終わるまで画面を止める）。隠れたタブでは描かないので、待ち切る。 */
const painted = (): Promise<void> => new Promise((r) => { const t = setTimeout(r, 150); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); });

export function mountVoice(ctx: RigSectionCtx, d: VoiceDeps): VoicePanel {
  const { store, guide } = ctx;
  const button = (cls: string, text: string): HTMLButtonElement => { const b = h('button', `btn ${cls} btn-sm`, text); b.type = 'button'; return b; };
  const openBtn = button('btn-secondary', '＋ セリフから口パクを作る…');
  openBtn.classList.add('rm-voice-open');
  openBtn.setAttribute('aria-expanded', 'false');
  const box = h('div', 'rm-voice-box');
  box.hidden = true;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'セリフから口パクを作る');

  let way: VoiceWay = 'synth';
  let aim: VoiceAim = 'new';
  let built = false;
  /** 作っている間の文（作っていなければ空）。段の下の進みの帯はこの欄から遠いので、ボタンの下にも出す。 */
  let busy = '';
  let alive = true;
  let abort: AbortController | null = null;

  // ---- 3 つの入口 ----
  const changed = (): void => { if (built) paint(); };
  const synth = mountVoiceSynth(changed);
  const sources: Record<VoiceWay, VoiceSource> = { synth, file: mountVoiceFile(ctx, box, changed, () => synth.ready), text: mountVoiceText() };
  const waySeg = segEl('声', VOICE_WAYS.map((w) => ({ ...w })), (v) => { setWay(v as VoiceWay); });
  const textIn = h('textarea', 'ra-input rm-voice-text');
  textIn.maxLength = VOICE_TEXT_MAX;
  textIn.rows = 2;
  textIn.setAttribute('aria-label', 'セリフ');
  const slot = h('div', 'rm-voice-slot');
  function setWay(next: VoiceWay): void {
    way = next;
    waySeg.set(way);
    // 声のファイルは、先に音を選んでから文を足す
    slot.replaceChildren(...(way === 'file' ? [sources[way].el, textIn] : [textIn, sources[way].el]));
    sources[way].typed(textIn.value.trim());
    sources[way].shown();
    paint();
  }

  // ---- 共通の物 ----
  const mouthOpts = mountMouthOptions(readMouthOptions, (o) => { saveMouthOptions(o); paint(); });
  const aimSeg = segEl('行き先', VOICE_AIMS.map((a) => ({ ...a })), (v) => { aim = v as VoiceAim; paint(); });
  const aimNote = h('p', 'rm-note');
  const gapNote = h('p', 'rm-note rm-voice-warn');
  const make = button('btn-primary', '作る');
  make.classList.add('rm-voice-make');
  const close = button('btn-ghost', '閉じる');
  const why = h('p', 'rm-note rm-voice-why');
  why.setAttribute('role', 'status');
  const row = h('div', 'ra-saverow');
  row.append(make, close);

  // ---- 結果 ----
  const result = h('div', 'rm-voice-result');
  const how = h('p', 'rm-note rm-voice-how');
  const audio = h('audio', 'rm-voice-audio');
  audio.controls = true;
  const watch = button('btn-secondary', watchText(true)); // 上の再生は音だけで、口は動かない
  watch.classList.add('rm-voice-watch');
  const saveWav = button('btn-secondary', '声を WAV で保存');
  const remake = button('btn-secondary', '口を作り直す');
  const inVideo = h('p', 'rm-note', SOUND_IN_VIDEO);
  const resultRow = h('div', 'ra-saverow');
  resultRow.append(watch, saveWav, remake);
  result.append(how, audio, resultRow, inVideo);
  /** 直前に作った物。sig = 作った時の、口の動かし方。 */
  /** 口をどう作ったか。laid = その時に、動きに敷いてあった音。 */
  interface Made { how: string; sig: string; laid: RigGuide | null }
  /** 最後に作った物。past = 作り直す前の動きと、その口の作り方（新しい順。元に戻した時に使う）。 */
  let last: Made & { take: VoiceTake; id: string; past: (Made & { was: RigAnimation })[] } | null = null;
  /** 今の動きに入っている口の作り方。作り直しを元に戻していれば、前の物。 */
  const madeNow = (l: NonNullable<typeof last>): Made => { const m = store.settled.motions.find((x) => x.id === l.id); return l.past.find((p) => p.was === m) ?? l; };
  let audioUrl: string | null = null;
  let profiles = 0;
  const sig = (): string => JSON.stringify([readMouthOptions(), profiles]);
  const sounds = createSoundUndo(store, guide);
  /** 口を作った後に、敷いた音を替えた・ずらしたか。中身の比べは重いので、同じ音なら前の答えを使う。 */
  let compared: { a: Pcm; b: Pcm; same: boolean } | null = null;
  function moved(): boolean {
    const g = last && guide?.get(last.id), was = last && madeNow(last).laid;
    if (!g) return false;
    if (!was || g.offset !== was.offset) return true;
    if (compared?.a !== was.pcm || compared.b !== g.pcm) compared = { a: was.pcm, b: g.pcm, same: samePcm(was.pcm, g.pcm) };
    return !compared.same;
  }

  const say = (el: HTMLElement, text: string): void => { if (el.textContent !== text) el.textContent = text; el.hidden = !text; };
  function paint(): void {
    openBtn.disabled = !store.character;
    if (box.hidden) return;
    const src = sources[way], cur = aim === 'current' ? d.current() : null;
    const no = src.reason(textIn.value.trim()) ?? (aim === 'current' && !cur ? NO_AIM_TEXT : null);
    textIn.placeholder = src.placeholder();
    aimSeg.set(aim);
    say(aimNote, cur ? aimText(cur, way !== 'text' && !!guide?.get(cur.id)) : '');
    say(gapNote, mouthGapText(store.character, readMouthOptions().shapes));
    make.disabled = !!busy || no !== null;
    say(why, busy ? `${busy}…` : no ?? '');
    close.textContent = busy ? '中止' : '閉じる';
    result.hidden = !last;
    if (!last) return;
    const made = madeNow(last);
    say(how, made.how);
    if (store.view.playing && !audio.paused) audio.pause(); // 声が 2 つ重なって鳴らないように（逆は下の 'play'）
    audio.hidden = saveWav.hidden = inVideo.hidden = !last.take.pcm;
    const gone = !store.settled.motions.some((m) => m.id === last?.id);
    watch.textContent = watchText(!!last.take.pcm);
    watch.disabled = !!busy || gone;
    if (gone) watch.dataset.tip = GONE_TEXT; else delete watch.dataset.tip;
    const stop = gone ? GONE_TEXT : sig() === made.sig && !moved() ? '「口の動かし方」か音を変えると押せます' : null;
    remake.disabled = !!busy || stop !== null;
    if (stop) remake.dataset.tip = stop; else delete remake.dataset.tip;
  }

  // ---- 作る ----
  async function mouthOf(t: VoiceTake, signal: AbortSignal): Promise<{ mouth: MouthKey[]; how: string }> {
    const options = readMouthOptions();
    if (!t.pcm) return { mouth: mouthFromText(t.text, t.duration, options), how: TEXT_HOW };
    const read = synth.ready ? (x: string) => synth.read(x, signal) : undefined; // 声のエンジンが無ければ、読みは聞かない
    const r = await mouthForVoice({ pcm: toMono(t.pcm.channels), rate: AUDIO_RATE, text: t.text, phones: t.phones, timed: t.timed }, { options, profile: readVoiceProfile(), signal, read });
    return { mouth: r.mouth, how: HOW_TEXT[r.how] };
  }
  const lipOf = (t: VoiceTake, mouth: MouthKey[], family: RigFamily): RigAnimation =>
    lipSyncMotion(d.view(), { family, name: lipSyncName(t.title), duration: t.duration, mouth, character: store.character });
  /** 新しい動きとして足し、音を敷く。 */
  function addNew(m: RigAnimation, label: string, t: VoiceTake): boolean {
    if (!store.addMotion(m, label)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return false; }
    if (t.pcm) guide?.set(m.id, soundOf(t, t.pcm));
    return true;
  }
  const soundOf = (t: VoiceTake, pcm: Pcm) => ({ name: soundName(t.title), pcm, offset: 0, volume: 1, ...(t.text ? { text: t.text } : {}) });
  /** できた動きを見せる。演じる欄で録っている間は、選びもスタジオも替えない（知らせだけ）。 */
  const show = (p: Partial<RigViewState>): void => { if (!isTaking()) store.setView(p); };
  /** 動きにして、その id を返す。だめなら null（知らせは済み）。 */
  function put(t: VoiceTake, mouth: MouthKey[], cur: RigAnimation | null): string | null {
    if (!cur) {
      const m = lipOf(t, mouth, d.family());
      if (!addNew(m, 'セリフの口パク', t)) return null;
      show({ animId: m.id, studio: true });
      ctx.toast(`「${m.name}」を作りました${lengthText(null, m, t.duration)}`);
      return m.id;
    }
    const lip = lipOf(t, mouth, cur.family);
    if (cur.builtin) {
      const m = putMouth(keepHits(simplifyMotion(duplicateMotion(cur, { name: composeName(cur.name, 'セリフ') })), readEvents(store)), lip);
      if (!addNew(m, '今の動きの口にする', t)) return null;
      show({ animId: m.id, playing: true });
      ctx.toast(`「${m.name}」を作りました${lengthText(cur, m, t.duration)}`);
      return m.id;
    }
    const base = store.settled.motions.find((m) => m.id === cur.id);
    if (!base) { ctx.toast('作っている間に動きが無くなったので、付けませんでした', 'error'); return null; }
    const next = putMouth(keepHits(base, readEvents(store)), lip);
    store.commitMotion(next, '今の動きの口にする');
    if (t.pcm) sounds.swap(base, next, soundOf(t, t.pcm));
    show({ animId: base.id, playing: true });
    ctx.toast(`「${base.name}」に口を付けました${lengthText(base, next, t.duration)}`);
    return base.id;
  }

  /** 進みの帯を出して 1 つの仕事をする。中止は黙って終わり、失敗は知らせる。 */
  async function work(text: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (busy) return;
    const ac = abort = new AbortController();
    busy = text;
    ctx.showError(null);
    ctx.setBusy({ text, cancel: () => ac.abort() });
    paint();
    try { await run(ac.signal); } catch (e) {
      if (!ac.signal.aborted) ctx.toast(voiceErrorText(e), 'error');
    } finally {
      ctx.setBusy(null);
      busy = '';
      if (alive) paint();
    }
  }
  function build(): void {
    const src = sources[way], text = textIn.value.trim(), cur = aim === 'current' ? d.current() : null;
    if (!store.character || src.reason(text) !== null || (aim === 'current' && !cur)) return;
    if ((!cur || cur.builtin) && !canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    void work(src.busyText, async (signal) => {
      const take = await src.take(text, signal);
      await painted();
      signal.throwIfAborted();
      const made = sig();
      const r = await mouthOf(take, signal);
      if (!alive || !store.character) return;
      d.leave();
      const id = put(take, r.mouth, cur);
      if (take.made !== undefined) noteAi({ step: 'セリフの声', tool: 'VOICEVOX 互換の声のエンジン（AivisSpeech など）', model: take.made, scope: 'rig' });
      if (!id) return;
      last = { take, id, how: r.how, sig: made, laid: guide?.get(id) ?? null, past: [] };
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = take.pcm ? URL.createObjectURL(take.wav ?? wavBlob(take.pcm)) : null;
      if (audioUrl) audio.src = audioUrl; else audio.removeAttribute('src');
    });
  }
  /** 口を作り直す元の声: 今その動きに敷いてある音と、その頭の時刻。作った時の声と違う音なら、文と音素は使わない。音が無ければ、作った時の物。 */
  function soundNow(l: { take: VoiceTake; id: string }): { take: VoiceTake; from: number } {
    const g = guide?.get(l.id);
    if (!g) return { take: l.take, from: 0 };
    if (l.take.pcm && samePcm(l.take.pcm, g.pcm)) return { take: l.take, from: g.offset };
    const pcm = cutPcm(g.pcm, MOTION_MAX_SECONDS - Math.min(0, g.offset)); // 動きに入る所まで
    return { take: { text: '', title: g.name, duration: pcm.length / AUDIO_RATE, pcm }, from: g.offset };
  }
  function rebuild(): void {
    const l = last;
    if (!l) return;
    void work('口を作っています', async (signal) => {
      await painted();
      signal.throwIfAborted();
      const made = sig();
      const laid = guide?.get(l.id) ?? null, { take, from } = soundNow(l);
      const r = await mouthOf(take, signal);
      if (!alive) return;
      d.leave();
      const base = store.settled.motions.find((m) => m.id === l.id);
      if (!base) return;
      const { how: h0, sig: s0, laid: l0 } = madeNow(l), next = putMouth(base, lipOf({ ...take, duration: from + take.duration }, shiftMouth(r.mouth, from), base.family));
      store.commitMotion(next, '口を作り直す');
      show({ animId: base.id });
      last = { ...l, how: r.how, sig: made, laid, past: [{ was: base, how: h0, sig: s0, laid: l0 }, ...l.past.filter((p) => p.was !== base)].slice(0, 20) };
      ctx.toast(`「${base.name}」の口を作り直しました${base.loop && !next.loop ? `。${LOOP_CUT_TEXT}` : ''}`);
    });
  }

  // ---- 開け閉め ----
  function setOpen(on: boolean): void {
    box.hidden = !on;
    openBtn.setAttribute('aria-expanded', String(on));
    if (!on) { audio.pause(); return; }
    d.opened();
    if (!built) { // 開くまで、中身は置かない（使わない人の画面を重くしない）
      built = true;
      box.append(fieldEl('声', waySeg.el, VOICE_HELP).el, slot, gapNote, mouthOpts.el, fieldEl('行き先', aimSeg.el).el, aimNote, row, why, result);
    }
    mouthOpts.render(); // 11 動画で変えた分
    setWay(way);
    (way === 'file' ? box.querySelector<HTMLElement>('.rm-voice-pick') : textIn)?.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'nearest' });
  }
  openBtn.addEventListener('click', () => setOpen(box.hidden));
  close.addEventListener('click', () => { if (busy) { abort?.abort(); return; } setOpen(false); openBtn.focus(); });
  textIn.addEventListener('input', () => { sources[way].typed(textIn.value.trim()); paint(); });
  textIn.addEventListener('keydown', (e) => e.stopPropagation()); // ③ の近道キーに取られない
  make.addEventListener('click', build);
  remake.addEventListener('click', rebuild);
  watch.addEventListener('click', () => {
    if (!last) return;
    d.leave();
    store.setView({ animId: last.id });
    ctx.seek?.(0);
    store.setView({ playing: true });
    document.getElementById('rig-stage')?.scrollIntoView({ block: 'nearest' }); // 1 列の幅では、絵が画面の外に在る
  });
  audio.addEventListener('play', () => { if (store.view.playing) store.setView({ playing: false }); });
  saveWav.addEventListener('click', () => { if (last?.take.pcm) ctx.save(last.take.wav ?? wavBlob(last.take.pcm), voiceFileName(last.take.title)); });
  const offGuide = guide?.subscribe((id) => { if (id === last?.id) changed(); });
  const offProfile = onVoiceProfile(() => { profiles++; changed(); });
  paint();

  return {
    openBtn, el: box,
    close() { if (!box.hidden) setOpen(false); },
    render() {
      if (!store.character && !box.hidden) setOpen(false);
      paint();
    },
    dispose() {
      alive = false;
      abort?.abort();
      for (const s of Object.values(sources)) s.dispose();
      sounds.dispose();
      offProfile();
      offGuide?.();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    },
  };
}
