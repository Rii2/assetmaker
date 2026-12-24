// 「カメラ」: 顔を読む係（この PC の中の AI サーバ）を確かめてから、許しを求めて開き、顔の値を rig へ渡す。正面を覚えるのもここ。
// 仕様は docs/assetmaker/pro-ui-spec.md §5.2。映像は、縮めた 1 枚ずつを 127.0.0.1 へ渡すだけで、どこにも残さない。
import { createFaceLink, FaceError } from '../ai/face-client.ts';
import { openCamera } from './live/camera.ts';
import { cancelled } from './live/device.ts';
import { calibrate, faceToLive } from './live/map.ts';
import type { CameraLive, FaceCalib, FaceLink, FaceRaw } from './live/types.ts';
import { box, button, clock, devicePicker, inner, isCancel, line, lockable, note, say, sleep, textOf } from './ui-live-dom.ts';
import type { LiveHub, LiveUse } from './ui-live-dom.ts';
import { FACE_PRIVACY, faceSetupText, faceText, FRONT_FIRST, frontMore, frontText, readCalibs, saveCalibs, withCalib } from './ui-live-model.ts';
import { h } from './ui-motion-dom.ts';

/** 顔を読む相手。係を止める知らせだけは、ページを離れる時にも届くようにする（keepalive）。 */
export const faceLink = (): FaceLink => createFaceLink({ fetch: (to, init) => fetch(to, String(to).endsWith('/stop') ? { ...init, keepalive: true } : init) });
/** 読む係の失敗 → 画面に出す文（設定のしかたの在りかを添える）。 */
export const faceFail = (e: unknown): unknown => (e instanceof FaceError && e.code !== 'cancelled' ? new Error(faceSetupText(e.code, e.message)) : e);
/** 顔を読む係が使えるか確かめる。使えなければ、理由の文を投げる。 */
export async function checkFace(link: FaceLink): Promise<void> {
  const s = await link.status().catch((e: unknown) => { throw faceFail(e); });
  if (!s.available) throw new Error(faceSetupText('unavailable', s.reason || '顔を読む係を、この PC ではまだ使えません'));
}

/** lost = 開いた後に、外れて止まった時（文は画面にそのまま出せる）。 */
export function mountCamera(hub: LiveHub, link: FaceLink, lost: (text: string) => void): LiveUse {
  const el = box('カメラ'); el.hidden = true;
  const screen = h('div', 'lv-screen'); const num = h('span', 'lv-num'); num.hidden = true; screen.append(num);
  const state = h('p', 'rm-note lv-state'); const front = button('正面を覚える'); const tell = note(); const fence = lockable(front);
  const side = h('div', 'lv-side'); side.append(state, fence);
  const top = h('div', 'lv-pad-row'); top.append(screen, side);
  const picker = devicePicker('camera', 'カメラ', (id) => { hub.save({ camera: id }); void switchTo(); });
  el.append(top, tell.el, lockable(picker.el), line(FACE_PRIVACY));

  let quit: AbortController | null = null; let cam: CameraLive | null = null; let calib: FaceCalib | null = null; let asked = false;
  let heardAt: number | null = null; let goneAt: number | null = null; let met = false; let trouble = ''; let rate = 0; let ratedAt = 0; // heardAt = 最後の返事・goneAt = 顔の無い返事が続き始めた時（どちらも、届いた時刻）・trouble = 読む係に届かない理由（届いていれば空）
  let learning: AbortController | null = null; let faces: FaceRaw[] | null = null;

  /** 顔の無い返事が続いた長さ（見えているか、返事がまだなら null）。 */
  const gone = (): number | null => (heardAt === null || goneAt === null ? null : heardAt - goneAt);

  function onFace(raw: FaceRaw | null, at: number): void {
    heardAt = clock();
    if (trouble) { trouble = ''; if (!learning) tell.say(calib ? null : FRONT_FIRST); }
    if (raw) { met = true; goneAt = null; faces?.push(raw); } else goneAt ??= heardAt;
    hub.rig.setFace(raw && faceToLive(raw, calib, hub.prefs.options), at);
  }
  /** カメラだけを開く（読む係は、もう確かめてある）。 */
  async function connect(): Promise<void> {
    const ac = quit = inner(hub.signal);
    front.disabled = true; heardAt = goneAt = null; met = false; trouble = ''; rate = 0; ratedAt = clock(); tell.say(null); say(state, 'カメラを|開いています…|聞かれたら|「許可」を|押してください');
    const opened = await openCamera({
      deviceId: hub.prefs.camera || undefined, link, signal: ac.signal, onFace,
      onError(text) {
        if (ac !== quit) return;
        if (cam && !cam.video.srcObject) { stop(); lost(text); return; } // 機械が外れた（自分で止まっている）
        trouble = text; tell.say(text, true); // 読む係に届かない。カメラは開いたまま、自分でつなぎ直す
      },
    });
    if (ac.signal.aborted) { opened.stop(); throw cancelled(); }
    cam = opened; screen.prepend(opened.video); picker.show(opened.deviceId);
    if (opened.deviceId) hub.save({ camera: opened.deviceId });
    calib = readCalibs()[opened.deviceId] ?? null; if (!calib) tell.say(FRONT_FIRST); front.disabled = false;
  }
  function disconnect(): void {
    learning?.abort(); quit?.abort(); quit = null;
    cam?.stop(); cam?.video.remove(); cam = null; picker.hide(); hub.rig.setFace(null, clock());
  }
  function stop(): void {
    disconnect(); el.hidden = true;
    if (asked) { asked = false; void link.stop().catch(() => { /* 60 秒使われなければ、係は自分で終わる */ }); }
  }
  async function switchTo(): Promise<void> {
    disconnect();
    try { await connect(); } catch (e) { if (!isCancel(e)) { stop(); lost(textOf(e)); } }
  }

  async function learn(): Promise<void> {
    if (learning) { learning.abort(); return; }
    if (!cam || !quit) return;
    const ac = learning = inner(quit.signal); const id = cam.deviceId;
    front.textContent = 'やめる'; tell.say('正面を向いて、|力を抜いてください'); num.hidden = false;
    try {
      for (const n of ['3', '2', '1']) { num.textContent = n; await sleep(1, ac.signal); }
      num.textContent = '・'; faces = []; const from = clock();
      for (let s = 0; frontMore({ seconds: s, faces: faces.length, gone: gone() }); s = clock() - from) {
        tell.say(frontText(s, faces.length)); await sleep(0.1, ac.signal);
        if (trouble) { tell.say(trouble, true); return; } // 待っても、顔は来ない
      }
      const c = calibrate(faces);
      if (typeof c === 'string') tell.say(c, true); else { calib = c; saveCalibs(withCalib(readCalibs(), id, c)); tell.say('正面を|覚えました'); }
    } catch (e) { tell.say(isCancel(e) ? (calib ? null : FRONT_FIRST) : textOf(e), !isCancel(e)); } finally {
      learning = null; faces = null; num.hidden = true; front.textContent = '正面を覚える';
    }
  }
  front.addEventListener('click', () => { void learn(); });

  return {
    el, stop,
    async start() {
      el.hidden = false; front.disabled = true; say(state, 'AI サーバを|確かめています…');
      const ac = quit = inner(hub.signal);
      await checkFace(link);
      if (ac.signal.aborted) throw cancelled();
      asked = true; await connect();
    },
    get busy() { return learning !== null; }, get opening() { return quit !== null && !cam; },
    cancel() { if (!learning) return false; learning.abort(); return true; },
    paint() {
      if (!cam) return;
      const now = clock(); if (now - ratedAt >= 0.5) { ratedAt = now; rate = cam.rate; } // 毎コマ書き換えると、字がちらつく
      say(state, trouble ? '顔を|読めていません' : faceText({ heard: heardAt === null ? null : now - heardAt, gone: gone(), met, rate }));
    },
  };
}
