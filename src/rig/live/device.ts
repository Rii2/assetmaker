// カメラとマイクに共通の、ブラウザだけの薄い所: 開く・失敗の文・機械の一覧・裏のタブでも遅れない待ち。契約は docs/assetmaker/pro-contract.md §4。
// ブラウザの物は引数で差し替えられる（試験は偽の物を渡す）。失敗の文は、画面にそのまま出せる「何が起きたか・次に何をすればよいか」。
import type { LiveDevice } from './types.ts';

export type LiveKind = 'camera' | 'mic';
/** unsupported = このページでは使えない・denied = 許しが無い・missing = 機械が無い・busy = ほかのアプリが使用中・lost = 途中で外れた・bad_file = 読めない動画。 */
export type LiveErrorCode = 'unsupported' | 'denied' | 'missing' | 'busy' | 'lost' | 'bad_file' | 'cancelled' | 'failed';
export class LiveError extends Error {
  readonly code: LiveErrorCode;
  constructor(code: LiveErrorCode, message: string) { super(message); this.code = code; this.name = 'LiveError'; }
}
export const cancelled = (): LiveError => new LiveError('cancelled', '中止しました');

const NAME: Readonly<Record<LiveKind, string>> = { camera: 'カメラ', mic: 'マイク' };
export const lostText = (kind: LiveKind): string => `${NAME[kind]}が外れました。つなぎ直して、もう一度「${NAME[kind]}」を押してください`;

/** getUserMedia などの失敗 → 画面に出す文。 */
export function mediaError(e: unknown, kind: LiveKind): LiveError {
  if (e instanceof LiveError) return e;
  const { name = '', message = '' } = (typeof e === 'object' && e !== null ? e : {}) as { name?: string; message?: string }; const it = NAME[kind];
  switch (name) {
    case 'NotAllowedError': case 'SecurityError': case 'PermissionDeniedError':
      return new LiveError('denied', /system/i.test(message)
        ? `Windows の設定で${it}が止められています。設定の「プライバシーとセキュリティ」→「${it}」で、ブラウザに許しを出してください`
        : `${it}を使う許しが出ていません。アドレスバーの左の印を押して「${it}」を「許可」にし、もう一度「${it}」を押してください`);
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError':
      return new LiveError('missing', `${it}が見つかりません。${it}をつないで、もう一度「${it}」を押してください`);
    case 'NotReadableError': case 'TrackStartError': case 'AbortError':
      return new LiveError('busy', `${it}を開けません。会議や配信など、ほかのアプリが${it}を使っていれば閉じて、もう一度「${it}」を押してください`);
    default: return new LiveError('failed', `${it}を開けませんでした。${it}をつなぎ直して、もう一度「${it}」を押してください${message ? `（${message.slice(0, 120)}）` : ''}`);
  }
}

type Media = Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;
/** このページの MediaDevices（http の別の PC から開いた時などは無い）。 */
export const pageMedia = (): Media | undefined => (typeof navigator === 'undefined' ? undefined : navigator.mediaDevices as Media | undefined);
export const stopTracks = (s: MediaStream): void => { for (const t of s.getTracks()) t.stop(); };

/** カメラかマイクを開く。前に選んだ機械が無くなっていれば、ほかの機械で開く。許しを待つ間に signal が切れたら、開いた機械をすぐ放して投げる。 */
export async function openStream(kind: LiveKind, wants: MediaTrackConstraints, deviceId: string | undefined, media: Pick<Media, 'getUserMedia'> | undefined, signal?: AbortSignal): Promise<MediaStream> {
  if (!media?.getUserMedia) throw new LiveError('unsupported', `このページでは${NAME[kind]}を使えません。ブラウザのアドレスを http://localhost から始まる物にして開き直してください`);
  if (signal?.aborted) throw cancelled();
  const ask = (id?: string): Promise<MediaStream> => {
    const c: MediaTrackConstraints = id ? { ...wants, deviceId: { exact: id } } : wants;
    return media.getUserMedia(kind === 'camera' ? { video: c, audio: false } : { audio: c, video: false });
  };
  let stream: MediaStream;
  try {
    stream = await ask(deviceId).catch((e: unknown) => {
      if (deviceId && mediaError(e, kind).code === 'missing' && !signal?.aborted) return ask();
      throw e;
    });
  } catch (e) { throw signal?.aborted ? cancelled() : mediaError(e, kind); }
  if (signal?.aborted) { stopTracks(stream); throw cancelled(); }
  return stream;
}

/** 選べる機械。名前が分からない（許しの前の）物は「カメラ 1」のように番号で呼ぶ。同じ機械の別名（「通信」）は除く。使えないページでは空。 */
export async function listDevices(kind: LiveKind, media: Pick<Media, 'enumerateDevices'> | undefined = pageMedia()): Promise<LiveDevice[]> {
  let all: readonly MediaDeviceInfo[] = [];
  try { all = await media?.enumerateDevices() ?? []; } catch { /* 一覧が取れなくても、開くことはできる */ }
  return all.filter((x) => x.kind === (kind === 'camera' ? 'videoinput' : 'audioinput') && x.deviceId !== 'communications')
    .map((x, i) => ({ id: x.deviceId, name: x.label.trim() || `${NAME[kind]} ${i + 1}` }));
}

export interface Waiter { wait(ms: number): Promise<void>; close(): void }
/**
 * 待ち。ページの setTimeout は、タブが隠れると 1 秒に 1 回まで遅くなる（配信ソフトの後ろに回った時に、顔が固まる）。
 * worker の中の物は遅くならないので、そこで数える。worker を作れない所では、普通の setTimeout。close で、待っている物は全部すぐ終わる。
 */
export function createWaiter(): Waiter {
  const waiting = new Map<number, () => void>(); let id = 0; let worker: Worker | null = null;
  const done = (k: number): void => { const go = waiting.get(k); waiting.delete(k); go?.(); };
  const url = URL.createObjectURL(new Blob(['onmessage = (e) => { setTimeout(() => postMessage(e.data[0]), e.data[1]); };'], { type: 'text/javascript' }));
  try {
    worker = new Worker(url);
    worker.onmessage = (e: MessageEvent<number>) => done(e.data);
    worker.onerror = () => { worker = null; for (const k of [...waiting.keys()]) done(k); };
  } catch { worker = null; }
  return {
    wait: (ms) => new Promise((resolve) => {
      const k = id++; waiting.set(k, resolve);
      if (worker) worker.postMessage([k, ms]); else setTimeout(() => done(k), ms);
    }),
    close() { worker?.terminate(); worker = null; URL.revokeObjectURL(url); for (const k of [...waiting.keys()]) done(k); },
  };
}
