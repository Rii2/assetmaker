// ③ 自分の動きの「セリフから口パクを作る」（docs/assetmaker/more-contract.md §3）。
// セリフ → AI サーバ（この PC の AivisSpeech / VOICEVOX へ中継）→ 声と口の時刻 → 口のバリエーションを切り替える自分の動き。
// 声（WAV）は別に保存できる。動画にはまだ音を入れない（書き出しの音はこれから）。
import { listSpeakers, synthVoice, VOICE_TEXT_MAX, VoiceError } from '../ai/voice-client.ts';
import type { VoiceResult, VoiceSpeaker } from '../ai/voice-client.ts';
import { noteAi } from '../delivery/ai-log.ts';
import { aiBaseUrl } from '../restore/client.ts';
import { lipSyncMotion, lipSyncName, MOUTH_READINESS_TEXT, mouthReadiness, voiceFileName } from './lipsync.ts';
import type { RigFamily, RigView } from './types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { h } from './ui-motion-dom.ts';
import { canAddMotion, MOTION_LIMIT_TEXT } from './ui-motion-model.ts';

export interface VoicePanel { el: HTMLElement; render(): void; dispose(): void }

const SPEEDS: readonly [number, string][] = [[0.8, 'ゆっくり'], [1.0, 'ふつう'], [1.2, '速め']];
const LAST_STYLE_KEY = 'assetmaker.voiceStyle';

export function mountVoice(ctx: RigSectionCtx, currentView: () => RigView, currentFamily: () => RigFamily = () => 'humanoid'): VoicePanel {
  const store = ctx.store;
  const el = h('div', 'rm-voice');
  const open = h('button', 'btn btn-secondary btn-sm rm-voice-open', '＋ セリフから口パクを作る…');
  open.type = 'button';
  open.setAttribute('aria-expanded', 'false');
  const box = h('div', 'rm-voice-box');
  box.hidden = true;
  const note = h('p', 'rm-note');
  const warn = h('p', 'rm-note rm-voice-warn');
  warn.hidden = true;
  const textIn = h('textarea', 'ra-input rm-voice-text');
  textIn.maxLength = VOICE_TEXT_MAX;
  textIn.rows = 2;
  textIn.placeholder = 'セリフ（200 文字まで・20 秒まで）';
  textIn.setAttribute('aria-label', 'セリフ');
  const voiceSel = h('select', 'ra-input rm-voice-style');
  voiceSel.setAttribute('aria-label', '声');
  const speedSel = h('select', 'ra-input rm-voice-speed');
  speedSel.setAttribute('aria-label', '話す速さ');
  for (const [v, label] of SPEEDS) { const o = h('option'); o.value = String(v); o.textContent = label; speedSel.append(o); }
  speedSel.value = '1';
  const make = h('button', 'btn btn-primary btn-sm', '声と口パクを作る');
  make.type = 'button';
  const retry = h('button', 'btn btn-ghost btn-sm', '声をもう一度読む');
  retry.type = 'button';
  retry.hidden = true;
  const close = h('button', 'btn btn-ghost btn-sm', '閉じる');
  close.type = 'button';
  const result = h('div', 'rm-voice-result');
  result.hidden = true;
  const audio = h('audio', 'rm-voice-audio');
  audio.controls = true;
  const saveWav = h('button', 'btn btn-secondary btn-sm', '声を WAV で保存');
  saveWav.type = 'button';
  const resultNote = h('p', 'rm-note', '動画（MP4・WebM）にはまだ音が入りません。WAV を別に保存して、編集ソフトで頭をそろえて重ねてください');
  result.append(audio, saveWav, resultNote);
  const row1 = h('div', 'ra-saverow');
  row1.append(voiceSel, speedSel);
  const row2 = h('div', 'ra-saverow');
  row2.append(make, retry, close);
  box.append(note, warn, textIn, row1, row2, result);
  el.append(open, box);

  let speakers: VoiceSpeaker[] = [];
  let busy = false;
  let alive = true;
  let last: { result: VoiceResult; text: string } | null = null;
  let audioUrl: string | null = null;
  let abort: AbortController | null = null;

  function paint(): void {
    const c = store.character;
    open.disabled = !c;
    make.disabled = busy || !speakers.length || !textIn.value.trim();
    voiceSel.disabled = busy || !speakers.length;
    speedSel.disabled = busy;
    retry.disabled = busy;
    const ready = mouthReadiness(c);
    warn.hidden = ready === 'ok';
    if (ready !== 'ok') warn.textContent = MOUTH_READINESS_TEXT[ready];
  }

  function fillSpeakers(): void {
    voiceSel.replaceChildren();
    let remembered: string | null = null;
    try { remembered = globalThis.localStorage?.getItem(LAST_STYLE_KEY) ?? null; } catch { /* 使えない環境 */ }
    for (const sp of speakers) {
      const g = h('optgroup');
      g.label = sp.name;
      for (const st of sp.styles) {
        const o = h('option');
        o.value = String(st.id);
        o.textContent = `${sp.name}（${st.name}）`;
        g.append(o);
      }
      voiceSel.append(g);
    }
    if (remembered && [...voiceSel.options].some((o) => o.value === remembered)) voiceSel.value = remembered;
  }

  function errorText(e: unknown): string {
    if (e instanceof VoiceError) {
      if (e.code === 'voice_unavailable') return `${e.message}。AivisSpeech（または VOICEVOX）を起動してから「声をもう一度読む」を押してください`;
      return e.message;
    }
    return e instanceof Error ? e.message : String(e);
  }

  async function loadSpeakers(): Promise<void> {
    busy = true; paint();
    retry.hidden = true;
    note.textContent = '声のエンジンを探しています…';
    abort?.abort();
    abort = new AbortController();
    try {
      speakers = await listSpeakers({ baseUrl: aiBaseUrl(), signal: abort.signal, timeoutMs: 15_000 });
      if (!alive) return;
      fillSpeakers();
      note.textContent = speakers.length
        ? 'セリフを読ませて、その長さの「自分の動き」を作ります。口のパーツの「開き」と「閉じ」を声に合わせて切り替えます'
        : '声のエンジンに話者がいません';
      retry.hidden = speakers.length > 0;
    } catch (e) {
      if (!alive || (e instanceof VoiceError && e.code === 'cancelled')) return;
      speakers = [];
      voiceSel.replaceChildren();
      note.textContent = errorText(e);
      retry.hidden = false;
    } finally {
      busy = false;
      if (alive) paint();
    }
  }

  function showResult(r: VoiceResult, text: string): void {
    last = { result: r, text };
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(r.wav);
    audio.src = audioUrl;
    result.hidden = false;
  }

  async function build(): Promise<void> {
    const c = store.character;
    const text = textIn.value.trim();
    const speaker = Number(voiceSel.value);
    if (!c || busy || !text || !Number.isInteger(speaker)) return;
    if (!canAddMotion(store.motions.length)) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
    busy = true; paint();
    ctx.showError(null);
    abort?.abort();
    abort = new AbortController();
    const ac = abort;
    try {
      ctx.setBusy({ text: '声を作っています', cancel: () => ac.abort() });
      const r = await synthVoice({ text, speaker, speed: Number(speedSel.value) || 1 }, { baseUrl: aiBaseUrl(), signal: ac.signal });
      if (!alive) return;
      try { globalThis.localStorage?.setItem(LAST_STYLE_KEY, String(speaker)); } catch { /* 使えない環境 */ }
      const m = lipSyncMotion(currentView(), { family: currentFamily(), name: lipSyncName(text), duration: r.duration, mouth: r.mouth });
      if (!store.addMotion(m, 'セリフの口パク')) { ctx.toast(MOTION_LIMIT_TEXT, 'error'); return; }
      noteAi({ step: 'セリフの声', tool: 'VOICEVOX 互換の声のエンジン（AivisSpeech など）', model: voiceSel.selectedOptions[0]?.textContent ?? '', scope: 'rig' });
      store.setView({ animId: m.id, studio: true });
      showResult(r, text);
      ctx.toast(`「${m.name}」を作りました（${r.duration.toFixed(1)} 秒）`);
    } catch (e) {
      if (e instanceof VoiceError && e.code === 'cancelled') return;
      ctx.toast(errorText(e), 'error');
      if (e instanceof VoiceError && e.code === 'voice_unavailable') { note.textContent = errorText(e); retry.hidden = false; }
    } finally {
      ctx.setBusy(null);
      busy = false;
      if (alive) paint();
    }
  }

  open.addEventListener('click', () => {
    box.hidden = !box.hidden;
    open.setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) { if (!speakers.length) void loadSpeakers(); else paint(); textIn.focus(); }
  });
  close.addEventListener('click', () => { box.hidden = true; open.setAttribute('aria-expanded', 'false'); open.focus(); });
  textIn.addEventListener('input', paint);
  textIn.addEventListener('keydown', (e) => e.stopPropagation()); // ③ の近道キーに取られない
  make.addEventListener('click', () => { void build(); });
  retry.addEventListener('click', () => { void loadSpeakers(); });
  saveWav.addEventListener('click', () => { if (last) ctx.save(last.result.wav, voiceFileName(last.text)); });
  paint();

  return {
    el,
    render() {
      if (!store.character) box.hidden = true;
      paint();
    },
    dispose() {
      alive = false;
      abort?.abort();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      el.remove();
    },
  };
}
