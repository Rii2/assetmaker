// 「文字だけ」の札。声は作らず、文の読みの長さで口だけを動かす（後から声を当てる時・字幕だけの動画など）。どこにも繋がない。
import { readSeconds } from '../scene/text.ts';
import { h, rangeEl } from './ui-motion-dom.ts';
import type { VoiceSource } from './ui-voice.ts';

export function mountVoiceText(): VoiceSource {
  const el = h('div', 'rm-voice-src');
  /** 自分で決めた長さ（null = 文に合わせて自動）。 */
  let own: number | null = null;
  let last = '';
  const len = rangeEl('長さ', 1, 20, 0.1, (v) => (own === null ? `自動・${v.toFixed(1)} 秒` : `${v.toFixed(1)} 秒`), (v) => { own = v; len.set(v); auto.hidden = false; });
  const auto = h('button', 'btn btn-ghost btn-sm re-mini', '自動に戻す');
  auto.type = 'button';
  auto.hidden = true;
  const paint = (): void => { len.set(own ?? readSeconds(last)); auto.hidden = own === null; };
  auto.addEventListener('click', () => { own = null; paint(); len.el.querySelector('input')?.focus(); });
  el.append(len.el, auto);
  paint();
  return {
    el, busyText: '口を作っています…',
    placeholder: () => 'セリフ（200 文字まで）',
    shown() { /* 用意は要らない */ },
    typed(text) { last = text; paint(); },
    reason: (text) => (text ? null : 'セリフを入れると作れます'),
    async take(text) { return { text, title: text, duration: own ?? readSeconds(text), pcm: null }; },
    dispose() { /* 持っている物は無い */ },
  };
}
