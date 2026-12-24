// 「声を作る」の札。セリフ → AI サーバ（この PC の AivisSpeech / VOICEVOX へ中継）→ 声（WAV）と、読みの音素。
import { listSpeakers, readText, synthVoice, VoiceError } from '../ai/voice-client.ts';
import type { VoiceSpeaker } from '../ai/voice-client.ts';
import { aiBaseUrl } from '../restore/client.ts';
import { decodeSound } from '../scene/media.ts';
import type { Reading } from '../voice/types.ts';
import { nb } from './ui-live-dom.ts';
import { h } from './ui-motion-dom.ts';
import type { VoiceSource } from './ui-voice.ts';

const SPEEDS: readonly [number, string][] = [[0.8, 'ゆっくり'], [1.0, 'ふつう'], [1.2, '速め']];
const LAST_STYLE_KEY = 'assetmaker.voiceStyle';

export interface SynthSource extends VoiceSource {
  /** 声のエンジンが在ると分かっている（話者の一覧が読めた）。 */
  readonly ready: boolean;
  /** 文の読み（エンジンに聞く）。ready の時だけ使う。 */
  read(text: string, signal: AbortSignal): Promise<Reading>;
}

/** 失敗の文（声のエンジンが居ない時は、次に何をするかまで）。 */
export function voiceErrorText(e: unknown): string {
  if (e instanceof VoiceError && e.code === 'voice_unavailable') return `${e.message}。AivisSpeech（または VOICEVOX）を起動してから「声をもう一度読む」を押してください`;
  return e instanceof Error ? e.message : String(e);
}

/** changed = 押せる・押せないや、エンジンの有無が変わった知らせ。 */
export function mountVoiceSynth(changed: () => void): SynthSource {
  const el = h('div', 'rm-voice-src');
  const voiceSel = h('select', 'rm-voice-style');
  voiceSel.setAttribute('aria-label', '声');
  const speedSel = h('select', 'rm-voice-speed');
  speedSel.setAttribute('aria-label', '話す速さ');
  for (const [v, label] of SPEEDS) { const o = h('option', undefined, label); o.value = String(v); speedSel.append(o); }
  speedSel.value = '1';
  const row = h('div', 'ra-saverow');
  row.append(voiceSel, speedSel);
  /** 声を読めなかった訳と、次にする事（「作る」の下では遠いので、選ぶ欄のすぐ下に出す）。 */
  const what = h('p', 'rm-note rm-voice-warn rm-voice-lost');
  what.setAttribute('role', 'status');
  what.hidden = true;
  const other = h('p', 'rm-note');
  other.append(...nb('声のエンジンが無くても、「声のファイル」と「文字だけ」は使えます')); // 「」と助詞の間では折らない
  other.hidden = true;
  const retry = h('button', 'btn btn-secondary btn-sm rm-voice-retry', '声をもう一度読む');
  retry.type = 'button';
  retry.hidden = true;
  el.append(row, what, retry, other);

  let speakers: VoiceSpeaker[] = [];
  let state: 'unknown' | 'loading' | 'ready' | 'failed' = 'unknown';
  let problem = '';
  let alive = true;
  let abort: AbortController | null = null;

  const paint = (): void => {
    voiceSel.disabled = state !== 'ready';
    retry.hidden = other.hidden = what.hidden = state !== 'failed';
    if (state === 'failed') what.replaceChildren(...nb(problem)); // 「ai-server を」の間で折らない
    changed();
  };
  function fill(): void {
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_STYLE_KEY); } catch { /* 使えない環境 */ }
    voiceSel.replaceChildren(...speakers.map((sp) => {
      const g = h('optgroup');
      g.label = sp.name;
      g.append(...sp.styles.map((st) => { const o = h('option', undefined, `${sp.name}（${st.name}）`); o.value = String(st.id); return o; }));
      return g;
    }));
    if (last && [...voiceSel.options].some((o) => o.value === last)) voiceSel.value = last;
  }
  async function load(): Promise<void> {
    abort?.abort();
    const ac = abort = new AbortController();
    state = 'loading';
    paint();
    try {
      speakers = await listSpeakers({ baseUrl: aiBaseUrl(), signal: ac.signal, timeoutMs: 15_000 });
      if (!alive || ac.signal.aborted) return;
      fill();
      state = speakers.length ? 'ready' : 'failed';
      problem = speakers.length ? '' : '声のエンジンに話者がいません。話者を入れてから「声をもう一度読む」を押してください';
    } catch (e) {
      if (!alive || ac.signal.aborted) return;
      state = 'failed';
      problem = voiceErrorText(e);
    }
    paint();
  }
  retry.addEventListener('click', () => { void load(); });
  paint();

  return {
    el, busyText: '声を作っています',
    get ready() { return state === 'ready'; },
    placeholder: () => 'セリフ（200 文字まで・20 秒まで）',
    shown() { if (state === 'unknown' || state === 'failed') void load(); },
    typed() { /* 文の長さで変わる物は無い */ },
    reason: (text) => (state === 'ready' ? (text ? null : 'セリフを入れると作れます') : state === 'failed' ? '声を選べるようになると作れます' : '声のエンジンを探しています…'),
    read: (text, signal) => readText(text, { baseUrl: aiBaseUrl(), signal }),
    async take(text, signal) {
      const speaker = Number(voiceSel.value);
      const voice = voiceSel.selectedOptions[0]?.textContent ?? '';
      try {
        const r = await synthVoice({ text, speaker, speed: Number(speedSel.value) || 1 }, { baseUrl: aiBaseUrl(), signal });
        try { localStorage.setItem(LAST_STYLE_KEY, String(speaker)); } catch { /* 使えない環境 */ }
        const pcm = await decodeSound(new Uint8Array(await r.wav.arrayBuffer()));
        return { text, title: text, duration: r.duration, pcm, wav: r.wav, phones: r.phones, timed: r.timed, made: voice };
      } catch (e) {
        if (e instanceof VoiceError && (e.code === 'voice_unavailable' || e.code === 'ai_unavailable')) { state = 'failed'; problem = voiceErrorText(e); paint(); }
        throw e;
      }
    },
    dispose() { alive = false; abort?.abort(); },
  };
}
