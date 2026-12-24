// 「撮った動画から作る…」: 動画の顔を 24 枚/秒で読み、カメラで演じた時と同じ道で動きにする。音が入っていれば、口はその音から。仕様は docs/assetmaker/pro-ui-spec.md §5.6。
import { decodeSound, MAX_SOUND_BYTES } from '../scene/media.ts';
import type { Pcm } from '../scene/mix.ts';
import { checkFace, faceFail } from './ui-live-cam.ts';
import { readVideoFaces } from './live/camera.ts';
import { cancelled } from './live/device.ts';
import type { FaceLink } from './live/types.ts';
import { button, folder, line, lockable, row } from './ui-live-dom.ts';
import type { LiveHub } from './ui-live-dom.ts';
import { FACE_PRIVACY, lastCalib, LIVE_FPS, readCalibs, thinOf } from './ui-live-model.ts';
import { frontOf, padSound, recordFaces, soundDelay } from './ui-live-take.ts';
import type { TakeParts } from './ui-live-take.ts';
import { fieldEl, segEl } from './ui-motion-dom.ts';
import { readMouthOptions } from './voice-prefs.ts';

export type Front = 'first' | 'kept';
export type VideoParts = Pick<TakeParts, 'motion' | 'seconds' | 'sound' | 'soundName' | 'ownMouth'>;
const ACCEPT = 'video/*,.mp4,.m4v,.mov,.webm';
const FRONT_HELP = '顔の向きは、「正面」からの差で決まります。動画の初めに正面を向いているなら「初めの 1 秒」、カメラの欄で「正面を覚える」を済ませていて、同じ置き方で撮ったなら「覚えた正面」を選びます';

export function mountVideo(run: (file: File, front: Front) => void, ctx: LiveHub['ctx']): { readonly el: HTMLElement; sync(): void } {
  const { el, body } = folder('撮った動画から作る…'); const pick = button('動画を選ぶ…'); let front: Front = 'first';
  const seg = segEl('正面の決め方', [{ v: 'first', t: '初めの 1 秒' }, { v: 'kept', t: '覚えた正面' }], (v) => { front = v as Front; seg.set(v); });
  const kept = seg.el.querySelector<HTMLButtonElement>('[data-v="kept"]')!; const why = line('「覚えた正面」は、|カメラで「正面を覚える」を|済ませると選べます');
  pick.addEventListener('click', () => { void ctx.pickFile(ACCEPT).then((f) => { if (f) run(f, front); }); });
  body.append(lockable(fieldEl('正面の決め方', seg.el, FRONT_HELP).el, why, row(pick)), line('20 秒まで。|顔が大きく写った動画が|向いています'), line(FACE_PRIVACY));
  const sync = (): void => { kept.disabled = lastCalib(readCalibs()) === null; why.hidden = !kept.disabled; if (kept.disabled) front = 'first'; seg.set(front); };
  sync();
  return { el, sync };
}

/** 動画を読んで、録った物と同じ形にする。進みは、③ の下の帯（中止つき）に出す。失敗は、画面にそのまま出せる文を投げる。 */
export async function readVideo(file: File, front: Front, d: { hub: LiveHub; link: FaceLink; name: string; quit: AbortController }): Promise<VideoParts> {
  const { ctx, prefs } = d.hub; const { signal } = d.quit; const cancel = (): void => d.quit.abort();
  const show = (text: string, ratio?: number): void => ctx.setBusy({ text, ratio, cancel });
  try {
    show('動画を開いています'); await checkFace(d.link);
    const frames = await readVideoFaces(file, d.link, { fps: LIVE_FPS, signal, onProgress: (p) => show(`顔を読んでいます ${Math.round(p * 100)}%`, p) }).catch((e: unknown) => { throw faceFail(e); });
    show('音を読んでいます');
    let sound: Pcm | null = null; // 音の無い動画・読めない音は、動きだけにする
    if (file.size <= MAX_SOUND_BYTES) { try { const bytes = new Uint8Array(await file.arrayBuffer()); sound = padSound(await decodeSound(bytes), soundDelay(bytes)); } catch { /* 音なし */ } }
    if (signal.aborted) throw cancelled();
    const calib = front === 'kept' ? lastCalib(readCalibs()) : frontOf(frames);
    if (!calib && frames.some((f) => f.raw)) ctx.toast('初めの 1 秒に正面の顔が見つからないので、カメラの方を正面とみなしました', 'info', 6000);
    const motion = recordFaces(frames, {
      character: d.hub.ctx.store.character!, template: ctx.store.template, options: prefs.options, calib, record: { name: d.name, fps: LIVE_FPS, thin: thinOf(prefs.grain) }, mouth: readMouthOptions(),
    });
    return { motion, seconds: frames.length / LIVE_FPS, sound, soundName: file.name.replace(/\.[^.]+$/, '') || '動画の音', ownMouth: true };
  } finally { ctx.setBusy(null); void d.link.stop().catch(() => { /* 係は自分で終わる */ }); }
}
