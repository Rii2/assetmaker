// 「マイク」: 許しを求めて開き、声から今の口を rig へ渡す。計器と今の口の字・自分の声を覚える（ui-live-voice.ts）。仕様は docs/assetmaker/pro-ui-spec.md §5.2。
import { cancelled } from './live/device.ts';
import { openMic } from './live/mic.ts';
import type { MicLive } from './live/types.ts';
import { box, clock, devicePicker, inner, isCancel, line, lockable, note, row, textOf } from './ui-live-dom.ts';
import type { LiveHub, LiveUse } from './ui-live-dom.ts';
import { profilesFor } from './ui-live-learn.ts';
import { isOpen, KANA, meterOf, SOUND_PRIVACY } from './ui-live-model.ts';
import { mountVoiceLearn } from './ui-live-voice.ts';
import { h } from './ui-motion-dom.ts';
import { onVoiceProfile, readVoiceProfile } from './voice-prefs.ts';

export interface MicUse extends LiveUse {
  /** 開いているマイク（録りに使う）。 */
  readonly live: MicLive | null;
}

/** 計器が下がる速さ（1 秒あたり）と、音が無いとみなす大きさ・知らせるまでの秒。 */
const FALL = 1.6; const QUIET = 0.0004; const QUIET_SECONDS = 3;
const NO_SOUND = '音が|入っていません。|マイクの消音（ミュート）を|切るか、|ほかのマイクを|選んでください';

export function mountMic(hub: LiveHub, lost: (text: string) => void): MicUse {
  const el = box('マイク'); el.hidden = true;
  const meter = h('div', 'lv-meter'); const fill = h('i'); meter.append(fill);
  meter.setAttribute('role', 'meter'); meter.setAttribute('aria-label', 'マイクの大きさ'); meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100');
  const letter = h('span', 'lv-kana'); letter.setAttribute('aria-hidden', 'true');
  const tell = note(); const learn = mountVoiceLearn(hub, () => mic);
  const picker = devicePicker('mic', 'マイク', (id) => { hub.save({ mic: id }); void switchTo(); });
  el.append(lockable(picker.el), row(meter, letter), tell.el, lockable(learn.el), line(SOUND_PRIVACY));

  let quit: AbortController | null = null; let mic: MicLive | null = null; let offProfile: (() => void) | null = null;
  let loud = 0; let shown = 0; let paintedAt = 0; let heardAt = 0; let kana = '';

  async function connect(): Promise<void> {
    const ac = quit = inner(hub.signal); learn.show(false); tell.say('マイクを|開いています…|聞かれたら、|「許可」を押してください');
    const opened = await openMic({
      deviceId: hub.prefs.mic || undefined, profiles: profilesFor(readVoiceProfile()), signal: ac.signal,
      onFrame(f, loudness) {
        if (ac !== quit) return;
        hub.rig.setMouth(f); loud = Math.max(loud, loudness); kana = isOpen(f) ? KANA[f.shape] : '';
        if (loudness > QUIET) heardAt = clock();
      },
      onError(text) { if (ac === quit) { stop(); lost(text); } },
    });
    if (ac.signal.aborted) { opened.stop(); throw cancelled(); }
    mic = opened; heardAt = paintedAt = clock(); shown = loud = 0; tell.say(null); picker.show(opened.deviceId);
    if (opened.deviceId) hub.save({ mic: opened.deviceId }); learn.show(true);
  }
  function disconnect(): void {
    learn.cancel(); quit?.abort(); quit = null;
    mic?.stop(); mic = null; picker.hide(); hub.rig.setMouth(null);
  }
  function stop(): void { disconnect(); offProfile?.(); offProfile = null; el.hidden = true; }
  async function switchTo(): Promise<void> {
    disconnect();
    try { await connect(); } catch (e) { if (!isCancel(e)) { stop(); lost(textOf(e)); } }
  }

  return {
    el, stop, cancel: () => learn.cancel(),
    get live() { return mic; }, get busy() { return learn.busy; }, get opening() { return quit !== null && !mic; },
    async start() {
      el.hidden = false; await connect();
      offProfile = onVoiceProfile(() => { mic?.setProfiles(profilesFor(readVoiceProfile())); learn.show(true); }); // ほかの欄（口の動かし方）で戻した時も
    },
    paint() {
      if (!mic) return;
      const now = clock(); shown = Math.max(meterOf(loud), shown - FALL * (now - paintedAt)); paintedAt = now; loud = 0;
      fill.style.transform = `scaleX(${shown.toFixed(3)})`; meter.setAttribute('aria-valuenow', String(Math.round(shown * 100)));
      const text = kana ? `「${kana}」` : ''; if (letter.textContent !== text) letter.textContent = text;
      tell.say(now - heardAt > QUIET_SECONDS ? NO_SOUND : null, true);
      learn.paint();
    },
  };
}
