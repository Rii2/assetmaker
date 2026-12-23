// 「声のファイル」の札。録った声や、ほかの道具で作った声を使う。AI サーバにも声のエンジンにも繋がない。
import { AUDIO_RATE } from '../scene/types.ts';
import { SOUND_ACCEPT } from '../scene/media.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import type { RigSectionCtx } from './ui-types.ts';
import { h } from './ui-motion-dom.ts';
import { readSoundFile } from './ui-sound-file.ts';
import type { SoundFile } from './ui-sound-file.ts';
import type { VoiceSource } from './ui-voice.ts';
import { cutPcm, LONG_VOICE_TEXT } from './ui-voice-model.ts';

/** zone = 落とせる所（声の欄の全体。この札を開いている間だけ受ける）。useful = 文を入れると口の形が正確になるか（声のエンジンが在ると分かっている時）。 */
export function mountVoiceFile(ctx: RigSectionCtx, zone: HTMLElement, changed: () => void, useful: () => boolean): VoiceSource {
  const el = h('div', 'rm-voice-src rm-voice-drop');
  const pick = h('button', 'btn btn-secondary btn-sm rm-voice-pick', '音のファイルを選ぶ…');
  pick.type = 'button';
  const got = h('span', 'rm-voice-got');
  const hint = h('span', 'rm-note');
  el.append(pick, got, hint);

  let file: SoundFile | null = null;
  let state: 'none' | 'loading' | 'ready' = 'none';
  let seq = 0;
  const paint = (): void => {
    const sec = file ? file.pcm.length / AUDIO_RATE : 0;
    pick.textContent = file ? '選び直す…' : '音のファイルを選ぶ…';
    got.textContent = file ? `${file.name}・${sec.toFixed(1)} 秒` : '';
    got.title = file?.name ?? '';
    got.hidden = !file;
    hint.textContent = file ? (sec > MOTION_MAX_SECONDS ? LONG_VOICE_TEXT : '') : 'ここへ落としても入ります';
    hint.hidden = !hint.textContent;
    changed();
  };
  async function load(f: File): Promise<void> {
    const my = ++seq;
    state = 'loading';
    paint();
    try {
      const s = await readSoundFile(f);
      if (my !== seq) return;
      file = s;
    } catch (e) {
      if (my !== seq) return;
      ctx.toast(e instanceof Error ? e.message : String(e), 'error');
    }
    state = file ? 'ready' : 'none';
    paint();
  }
  pick.addEventListener('click', () => { void ctx.pickFile(SOUND_ACCEPT).then((f) => { if (f) void load(f); }); });
  // 枠（キャラクターを開く所）へは渡さない
  const over = (on: boolean) => (e: DragEvent): void => {
    if (!el.isConnected || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    if (on || !(e.relatedTarget instanceof Node && zone.contains(e.relatedTarget))) el.classList.toggle('is-over', on);
  };
  zone.addEventListener('dragenter', over(true));
  zone.addEventListener('dragover', over(true));
  zone.addEventListener('dragleave', over(false));
  zone.addEventListener('drop', (e) => {
    over(false)(e);
    const f = el.isConnected ? e.dataTransfer?.files[0] : null;
    if (f) void load(f);
  });
  paint();

  return {
    el, busyText: '口を作っています…',
    placeholder: () => (useful() ? '任意。文があると、口の形が正確になります' : '任意。入れた文は、動きの名前になります'),
    shown() { /* 用意は要らない */ },
    typed() { /* 文の長さで変わる物は無い */ },
    reason: () => (state === 'loading' ? '音を読んでいます…' : state === 'none' ? '音のファイルを選ぶと作れます' : null),
    async take(text) {
      const pcm = cutPcm(file!.pcm, MOTION_MAX_SECONDS);
      return { text, title: text || file!.name, duration: pcm.length / AUDIO_RATE, pcm };
    },
    dispose() { seq++; },
  };
}
