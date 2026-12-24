// カメラの映像・撮った動画 → 顔（ブラウザだけの薄い所。顔を読むのは FaceLink の先の AI サーバ）。契約は docs/assetmaker/pro-contract.md §4。
// 映像は、縮めた JPEG を 1 枚ずつ FaceLink（この PC の中だけ）へ渡すだけで、残さない。止めたら、機械（track）を必ず放す。
import { cancelled, createWaiter, LiveError, lostText, openStream, pageMedia, stopTracks } from './device.ts';
import type { Waiter } from './device.ts';
import { MOTION_MAX_SECONDS } from '../pose-types.ts';
import type { CameraLive, FaceLink, FaceRaw } from './types.ts';

export { listDevices } from './device.ts';

/** 送る絵の長い辺（画素。480×360 くらい）と JPEG の質。 */
const LONG = 480; const QUALITY = 0.8;
/** 次の 1 枚までの間（秒）と、遅れた時に詰めてよい分。合わせて、どの 1 秒にも 30 枚を超えない。 */
const FRAME = 0.034; const CATCH_UP = 0.005;
/** 同じ絵のままの時に、送り直さずに待つ長さ（秒。暗い所のカメラは 1 秒に 15 枚くらいしか写さない）。 */
const SAME = 0.1;
/** 開いたのに映像が来ない時に、知らせるまで（秒）。 */
const NO_PICTURE = 8;

/** ブラウザの物（試験では偽の物を渡す）。 */
export interface CameraEnv {
  media: Pick<MediaDevices, 'getUserMedia'> | undefined;
  video(): HTMLVideoElement;
  canvas(): HTMLCanvasElement;
  waiter(): Waiter;
  /** 秒。createLiveSource の時計（performance.now() / 1000）と同じ物。 */
  now(): number;
}
const browser = (): CameraEnv => ({
  media: pageMedia(), video: () => document.createElement('video'), canvas: () => document.createElement('canvas'), waiter: createWaiter, now: () => performance.now() / 1000,
});

/** video の今の絵を、縮めた JPEG にする（まだ絵が無ければ null）。canvas の toBlob は、画面が忙しいと手が空くまで後回しにされるので、その場で終わる toDataURL を使う。 */
function createShooter(video: HTMLVideoElement, canvas: HTMLCanvasElement): () => Blob | null {
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  return () => {
    const { videoWidth: w, videoHeight: h } = video;
    if (!g || !w || !h || video.readyState < 2) return null;
    const k = Math.min(1, LONG / Math.max(w, h)); const cw = Math.max(1, Math.round(w * k)); const ch = Math.max(1, Math.round(h * k));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    g.drawImage(video, 0, 0, cw, ch);
    const text = atob(canvas.toDataURL('image/jpeg', QUALITY).split(',')[1] ?? ''); const bytes = new Uint8Array(text.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes.length ? new Blob([bytes], { type: 'image/jpeg' }) : null;
  };
}

// ---- カメラ ------------------------------------------------------------------------------------

/**
 * カメラを開き、顔を読んで onFace へ渡し続ける（at = その絵を写した時刻・秒）。開けない時は LiveError を投げる（message は画面にそのまま出せる文）。
 * onError は、開いた後に起きた事: 外れた（この時は自分で止まる）・顔を読む係に届かない（間を空けて自分でやり直す。直れば、また onFace が来る）。
 * signal（任意）が切れたら、許しを待っている間でも止める。stop しても FaceLink は止めない（読む係を終わらせるのは持ち主）。
 */
export async function openCamera(o: {
  deviceId?: string; link: FaceLink; onFace(raw: FaceRaw | null, at: number): void; onError(text: string): void; signal?: AbortSignal;
}, env: CameraEnv = browser()): Promise<CameraLive> {
  const stream = await openStream('camera', { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }, o.deviceId, env.media, o.signal);
  const track = stream.getVideoTracks()[0]; const quit = new AbortController();
  const faces: number[] = []; // 顔を読めた時刻（直近 1 秒）
  let video: HTMLVideoElement | null = null; let waiter: Waiter | null = null; let stopped = false;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    track?.removeEventListener('ended', lost); o.signal?.removeEventListener('abort', stop);
    stopTracks(stream); // カメラの印はこれで消える。ほかの片付けでつまずいても、必ず先に放す
    quit.abort(); waiter?.close();
    if (video) video.srcObject = null;
  }
  const fail = (text: string): void => { if (!stopped) { stop(); o.onError(text); } };
  const lost = (): void => fail(lostText('camera'));

  async function run(shown: HTMLVideoElement, shoot: () => Blob | null, clock: Waiter): Promise<void> {
    // 絵が替わると変わる数。カメラの currentTime は絵が替わらなくても進み続けるので、届いた絵の数で見る（数えないブラウザでは currentTime）
    const pictureNow = (): number => shown.getVideoPlaybackQuality?.().totalVideoFrames || shown.currentTime;
    const began = env.now(); let next = began; let picture = -1; let sent = -Infinity; let told = ''; let fails = 0;
    const tell = (text: string): void => { if (text !== told) { told = text; o.onError(text); } }; // 同じ文は、直るまで 1 回だけ
    while (!stopped) {
      const at = env.now();
      if (at < next) { await clock.wait((next - at) * 1000); continue; }
      if (shown.paused) void shown.play().catch(() => { /* 止めた直後 */ }); // 映像の枠を画面から外すと、ブラウザが一時停止して、顔が固まる
      const now = pictureNow();
      if (now === picture && at - sent < SAME) { await clock.wait(5); continue; }
      picture = now;
      const jpeg = shoot();
      if (!jpeg) {
        if (at - began > NO_PICTURE) tell('カメラの映像が来ません。カメラのふたを開け、ほかのアプリが使っていれば閉じて、もう一度「カメラ」を押してください');
        picture = -1; await clock.wait(50);
        continue;
      }
      sent = at; next = Math.max(next + FRAME, at + FRAME - CATCH_UP);
      let raw: FaceRaw | null | 'busy';
      try { raw = await o.link.send(jpeg, quit.signal); } catch (e) {
        if (stopped) return;
        const { code, message } = e as { code?: unknown; message?: unknown };
        if (code !== 'cancelled') tell(typeof message === 'string' && message ? message : '顔を読めませんでした。AI サーバを起こし直してください'); // cancelled = 読む係が止められた
        await clock.wait(Math.min(++fails, 3) * 1000);
        continue;
      }
      if (stopped) return;
      if (raw === 'busy') continue; // 前の 1 枚を読んでいる途中。この 1 枚は捨てる
      fails = 0; told = '';
      if (raw) faces.push(at);
      while (faces.length && faces[0] <= at - 1) faces.shift();
      o.onFace(raw, at);
    }
  }

  track?.addEventListener('ended', lost); o.signal?.addEventListener('abort', stop, { once: true });
  try {
    video = env.video(); waiter = env.waiter();
    video.muted = true; video.playsInline = true; video.srcObject = stream; // autoplay は付けない（枠を畳むと、ブラウザが止めることがある）
    void video.play().catch(() => { /* 止めた直後 */ });
    void run(video, createShooter(video, env.canvas()), waiter).catch(() => fail('カメラの映像を読めなくなりました。もう一度「カメラ」を押してください'));
    return {
      video, deviceId: track?.getSettings().deviceId ?? o.deviceId ?? '', stop,
      get rate() { const from = env.now() - 1; return stopped ? 0 : faces.filter((x) => x > from).length; },
    };
  } catch (e) { stop(); throw e; }
}

// ---- 撮った動画 --------------------------------------------------------------------------------

/** 読み込み・1 コマ送り・読む係の手が空くのを待つ上限（ミリ秒）。 */
const LOAD_MS = 20_000; const SEEK_MS = 10_000; const BUSY_MS = 15_000;
const UNREADABLE = 'この動画を読めませんでした。MP4 か WebM の動画を選んでください';
const STUCK = '動画の読み込みが途中で止まりました。もう一度試すか、短く切った動画を選んでください';

/** video の出来事 name を 1 つ待つ（待ち始めてから start を呼ぶ）。失敗・時間切れ・中止では投げる。どれで終わっても、耳を外す。 */
function happen(video: HTMLVideoElement, name: string, ms: number, signal: AbortSignal, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = (e?: LiveError): void => {
      clearTimeout(timer); video.removeEventListener(name, ok); video.removeEventListener('error', bad); signal.removeEventListener('abort', quit);
      if (e) reject(e); else resolve();
    };
    const ok = (): void => end(); const bad = (): void => end(new LiveError('bad_file', UNREADABLE)); const quit = (): void => end(cancelled());
    const timer = setTimeout(() => end(new LiveError('bad_file', STUCK)), ms);
    video.addEventListener(name, ok); video.addEventListener('error', bad); signal.addEventListener('abort', quit);
    if (signal.aborted) quit(); else start();
  });
}

/**
 * 動画の頭から fps の間隔で 1 枚ずつ顔を読む（20 秒まで）。raw = null は、顔が写っていないコマ。
 * 読めない動画・途中で止まった時・中止は LiveError、顔を読む係の失敗は FaceError を投げる（どちらも message は画面にそのまま出せる文）。どれで終わっても片付ける。
 */
export async function readVideoFaces(file: Blob, link: FaceLink, o: { fps: number; onProgress(p: number): void; signal: AbortSignal }, env: CameraEnv = browser()): Promise<{ t: number; raw: FaceRaw | null }[]> {
  const { signal } = o; const fps = Number.isFinite(o.fps) ? Math.min(60, Math.max(1, o.fps)) : 24;
  if (signal.aborted) throw cancelled();
  const url = URL.createObjectURL(file); const video = env.video(); const waiter = env.waiter();
  const quit = (): void => waiter.close(); signal.addEventListener('abort', quit, { once: true });
  try {
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    await happen(video, 'loadeddata', LOAD_MS, signal, () => { video.src = url; });
    if (!video.videoWidth) throw new LiveError('bad_file', 'この動画には映像がありません。映像の入った動画を選んでください');
    let length = video.duration;
    if (length === Infinity) {
      // 録画した WebM には、長さの書かれていない物がある。うんと先へ送ると、終わりの時刻で止まる
      await happen(video, 'seeked', SEEK_MS, signal, () => { video.currentTime = 1e6; });
      length = Number.isFinite(video.duration) ? video.duration : video.currentTime;
    }
    if (!(length > 0)) throw new LiveError('bad_file', UNREADABLE);
    const shoot = createShooter(video, env.canvas()); const out: { t: number; raw: FaceRaw | null }[] = [];
    const n = Math.max(1, Math.ceil(Math.min(length, MOTION_MAX_SECONDS) * fps - 1e-3));
    for (let k = 0; k < n; k++) {
      const t = k / fps; const to = Math.min(t + 0.001, length); // 1 ミリ秒だけ中へ（動画の側の時刻の丸めで、1 つ前のコマが出ないように）
      if (video.seeking || Math.abs(video.currentTime - to) > 5e-4) await happen(video, 'seeked', SEEK_MS, signal, () => { video.currentTime = to; });
      const jpeg = shoot();
      if (!jpeg) throw new LiveError('bad_file', UNREADABLE);
      let raw = await link.send(jpeg, signal); const since = env.now();
      while (raw === 'busy') {
        if (signal.aborted) break;
        if (env.now() - since > BUSY_MS / 1000) throw new LiveError('busy', '顔を読む係の手が空きません。カメラを止めて、もう一度試してください');
        await waiter.wait(30);
        raw = await link.send(jpeg, signal);
      }
      if (signal.aborted || raw === 'busy') throw cancelled();
      out.push({ t, raw }); o.onProgress((k + 1) / n);
    }
    return out;
  } catch (e) {
    throw signal.aborted ? cancelled() : e;
  } finally {
    signal.removeEventListener('abort', quit); waiter.close();
    video.removeAttribute('src'); video.load(); // 読みかけの動画を手放す
    URL.revokeObjectURL(url);
  }
}
