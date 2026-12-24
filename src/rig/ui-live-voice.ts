// 「自分の声を覚える…」: 大きな字を順に見せて録り、見本を作って覚える。進め方は ui-live-learn.ts、ここは見せ方だけ。仕様は docs/assetmaker/pro-ui-spec.md §5.2。
import type { MicLive } from './live/types.ts';
import { button, clock, inner, isCancel, note, row, say, sleep, textOf } from './ui-live-dom.ts';
import type { LiveHub } from './ui-live-dom.ts';
import { LEARN, LEARN_GAP, LEARN_TAKE, learnVoice } from './ui-live-learn.ts';
import type { LearnStep } from './ui-live-learn.ts';
import { h } from './ui-motion-dom.ts';
import { readVoiceProfile, saveVoiceProfile } from './voice-prefs.ts';

export interface VoiceLearn {
  readonly el: HTMLElement;
  readonly busy: boolean;
  cancel(): boolean;
  /** ボタンの並びを今の見本に合わせる。ready = マイクが開いている。 */
  show(ready: boolean): void;
  paint(): void;
}

export function mountVoiceLearn(hub: LiveHub, mic: () => MicLive | null): VoiceLearn {
  const start = button('自分の声を覚える…'); const reset = button('標準に戻す', 'btn-ghost'); const tell = note();
  const card = h('div', 'lv-learn'); card.hidden = true; card.setAttribute('role', 'group'); card.setAttribute('aria-label', '自分の声を覚える');
  const steps = h('div', 'lv-steps'); const dots = LEARN.map(() => h('i')); steps.append(...dots); steps.setAttribute('aria-hidden', 'true');
  const big = h('p', 'lv-letter'); big.setAttribute('aria-live', 'assertive');
  const how = h('p', 'rm-note'); const bar = h('div', 'lv-meter'); const fill = h('i'); bar.append(fill); bar.setAttribute('aria-hidden', 'true');
  const quitBtn = button('やめる'); card.append(steps, big, how, bar, quitBtn);
  const marks = h('p', 'lv-marks'); marks.hidden = true; marks.setAttribute('role', 'img');
  const el = h('div', 'lv-voice'); el.append(row(start, reset), card, tell.el, marks);

  let quit: AbortController | null = null; let step: LearnStep | null = null; let since = 0; let ready = false;

  function show(on: boolean): void {
    ready = on; const mine = readVoiceProfile() !== null; const run = quit !== null;
    start.hidden = run; start.disabled = !ready; start.textContent = mine ? '声を覚え直す…' : '自分の声を覚える…'; reset.hidden = run || !mine; card.hidden = !run;
    if (!mine) marks.hidden = true;
  }
  function showStep(s: LearnStep): void {
    step = s; since = clock(); const take = s.phase === 'take'; const hush = LEARN[s.index].key === 'silence';
    big.textContent = s.say; card.classList.toggle('lv-now', take); big.classList.toggle('lv-small', hush);
    say(how, take ? (hush ? 'そのまま、|声を出さずに' : 'そのまま、|のばして') : s.again ?? (hush ? '次は、|声を出さずに|待ちます' : '字の色が付いたら、|のばして|言ってください'));
    dots.forEach((d, i) => { d.className = i < s.index ? 'lv-done' : i === s.index ? 'lv-here' : ''; });
  }
  async function run(): Promise<void> {
    const live = mic(); if (!live || quit) return;
    const ac = quit = inner(hub.signal); tell.say(null); marks.hidden = true; show(ready); card.scrollIntoView({ block: 'nearest' }); quitBtn.focus({ preventScroll: true });
    try {
      const got = await learnVoice({ rate: live.sampleRate, take: (s) => live.take(s, ac.signal), wait: (s) => sleep(s, ac.signal), show: showStep });
      if (typeof got === 'string') { tell.say(got, true); return; }
      quit = null; saveVoiceProfile(got.profile);
      const weak = got.marks.some((ok) => !ok);
      tell.say(weak ? 'あなたの声に合わせました。|× の字は、|聞き分けにくい声でした。|口を大きく開けて、|覚え直してみてください' : 'あなたの声に|合わせました');
      marks.replaceChildren(...got.marks.map((ok, i) => h('span', ok ? 'lv-good' : 'lv-poor', `${LEARN[i].say}${ok ? '○' : '×'}`)));
      marks.setAttribute('aria-label', `聞き分けられた字: ${LEARN.filter((_, i) => got.marks[i]).map((x) => x.say).join('・') || 'なし'}`); marks.hidden = false;
    } catch (e) { if (!isCancel(e)) tell.say(textOf(e), true); } finally {
      quit = null; step = null; show(ready); if (!hub.signal.aborted && ready) start.focus({ preventScroll: true });
    }
  }
  start.addEventListener('click', () => { void run(); });
  quitBtn.addEventListener('click', () => quit?.abort());
  reset.addEventListener('click', () => { saveVoiceProfile(null); tell.say('標準に|戻しました'); show(ready); start.focus({ preventScroll: true }); });

  return {
    el, show,
    get busy() { return quit !== null; },
    cancel() { if (!quit) return false; quit.abort(); return true; },
    paint() {
      if (!step) return;
      const p = Math.min(1, (clock() - since) / (step.phase === 'take' ? LEARN_TAKE : LEARN_GAP));
      fill.style.transform = `scaleX(${(step.phase === 'take' ? p : 0).toFixed(3)})`;
    },
  };
}
