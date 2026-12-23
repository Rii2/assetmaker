// Run with: node --experimental-strip-types --no-warnings tests/live-media.test.ts
// 演じる（契約 docs/assetmaker/pro-contract.md §4）の、ブラウザだけの薄い所（mic.ts・camera.ts・device.ts）。偽のカメラ・マイク・video・canvas・時計を渡して確かめる。
// 本物のカメラとマイクには触らない。AudioWorklet の中身は、渡された Blob から読んだそのままのコードを、ここで動かす。
import { resolveObjectURL } from 'node:buffer';
import { listDevices, openMic } from '../src/rig/live/mic.ts';
import type { MicEnv } from '../src/rig/live/mic.ts';
import { listDevices as listCameras, openCamera, readVideoFaces } from '../src/rig/live/camera.ts';
import type { CameraEnv } from '../src/rig/live/camera.ts';
import { createWaiter, LiveError, mediaError } from '../src/rig/live/device.ts';
import type { Waiter } from '../src/rig/live/device.ts';
import { toAudioRate } from '../src/rig/live/pcm.ts';
import { FaceError } from '../src/ai/face-client.ts';
import type { FaceLink, FaceRaw } from '../src/rig/live/types.ts';
import { say, SPEAKERS } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const settle = (): Promise<void> => new Promise((r) => { setImmediate(r); }); // たまっている約束を全部片付ける
/** 投げた物（投げなければ null）。 */
const caught = async (p: Promise<unknown>): Promise<LiveError | null> => { try { await p; return null; } catch (e) { return e as LiveError; } };

// ---- 偽の機械 -----------------------------------------------------------------------------------
class FakeTrack extends EventTarget {
  stopped = 0; readonly id: string;
  constructor(id: string) { super(); this.id = id; }
  stop(): void { this.stopped++; }
  getSettings(): MediaTrackSettings { return { deviceId: this.id }; }
}
interface FakeMedia { asked: MediaTrackConstraints[]; tracks: FakeTrack[]; media: Pick<MediaDevices, 'getUserMedia'> }
function fakeMedia(o: { fail?: (c: MediaTrackConstraints) => string | null; wait?: Promise<void> } = {}): FakeMedia {
  const asked: MediaTrackConstraints[] = []; const tracks: FakeTrack[] = [];
  return { asked, tracks, media: { async getUserMedia(all) {
    const c = (all?.video || all?.audio) as MediaTrackConstraints; asked.push(c); await o.wait;
    const why = o.fail?.(c); if (why) throw new DOMException('x', why);
    const t = new FakeTrack((c.deviceId as ConstrainDOMStringParameters | undefined)?.exact as string ?? '既定の機械'); tracks.push(t);
    return { getTracks: () => [t], getAudioTracks: () => [t], getVideoTracks: () => [t] } as unknown as MediaStream;
  } } };
}
const face = (n = 0): FaceRaw => ({ shapes: { jawOpen: n }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -40, 0, 0, 0, 1], box: [0.3, 0.3, 0.3, 0.4] });

// ---- マイク ------------------------------------------------------------------------------------
interface Port { onmessage: ((e: { data: unknown }) => void) | null; postMessage(data: unknown, transfer?: ArrayBuffer[]): void }
interface Processor { port: Port; process(inputs: Float32Array[][]): boolean }
/** 偽の AudioContext。worklet: false = AudioWorklet を使えない・script: false = ScriptProcessor も使えない。 */
class FakeContext {
  state = 'running'; closed = 0; joined = 0; alive = true; readonly sampleRate: number;
  private readonly how: { worklet: boolean; script: boolean }; private readonly kinds = new Map<string, new () => Processor>(); private processor: Processor | null = null; private inner: Port | null = null;
  private script: { onaudioprocess: ((e: unknown) => void) | null } | null = null; private rest = new Float32Array(0);
  readonly destination = {};
  constructor(rate: number, how: { worklet: boolean; script: boolean }) { this.sampleRate = rate; this.how = how; }
  private node<T extends object>(more: T): T & { connect(): void; disconnect(): void } { return { connect: () => { this.joined++; }, disconnect: () => { this.joined--; }, ...more }; }
  readonly audioWorklet = { addModule: async (url: string): Promise<void> => {
    if (!this.how.worklet) throw new Error('AudioWorklet が無い');
    const code = await resolveObjectURL(url)!.text(); const pair = (): Port => this.inner!;
    class Base { port: Port = pair(); }
    new Function('AudioWorkletProcessor', 'registerProcessor', code)(Base, (name: string, kind: new () => Processor) => this.kinds.set(name, kind));
  } };
  worklet(name: string): AudioWorkletNode {
    const outer: Port = { onmessage: null, postMessage: (data) => { this.inner!.onmessage?.({ data }); } };
    this.inner = { onmessage: null, postMessage: (data, transfer) => { outer.onmessage?.({ data: structuredClone(data, { transfer }) }); } };
    this.processor = new (this.kinds.get(name)!)();
    return this.node({ port: outer }) as unknown as AudioWorkletNode;
  }
  createMediaStreamSource(): object { return this.node({}); }
  createGain(): object { return this.node({ gain: { value: 1 } }); }
  createScriptProcessor(): object { if (!this.how.script) throw new Error('ScriptProcessor が無い'); return this.script = this.node({ onaudioprocess: null as ((e: unknown) => void) | null }); }
  async close(): Promise<void> { this.closed++; this.state = 'closed'; }
  async resume(): Promise<void> { this.state = 'running'; }
  /** マイクに音が入る。null = その長さだけ、音が来ない（機械が黙っている）。 */
  feed(x: Float32Array | null, silent = 0): void {
    if (this.script) {
      const all = new Float32Array(this.rest.length + (x?.length ?? silent)); all.set(this.rest); if (x) all.set(x, this.rest.length); const box = new Float32Array(1024); let i = 0; // 本物と同じで、器を使い回す
      for (; i + 1024 <= all.length; i += 1024) { box.set(all.subarray(i, i + 1024)); this.script.onaudioprocess?.({ inputBuffer: { getChannelData: () => box } }); box.fill(9); }
      this.rest = all.slice(i); return;
    }
    if (!this.processor) return;
    for (let i = 0; i < (x?.length ?? silent); i += 128) this.alive = this.processor.process(x ? [[x.slice(i, i + 128)]] : [[]]);
  }
}
function micBed(o: { worklet?: boolean; script?: boolean; rates?: (rate: number | undefined) => number; fail?: (c: MediaTrackConstraints) => string | null; wait?: Promise<void> } = {}) {
  const m = fakeMedia(o); const contexts: FakeContext[] = []; const asked: (number | undefined)[] = []; const frames: { shape: string; level: number; loud: number }[] = []; const errors: string[] = [];
  const env: MicEnv = {
    media: m.media, worklet: (ctx, name) => (ctx as unknown as FakeContext).worklet(name),
    context(rate) { asked.push(rate); const c = new FakeContext(o.rates ? o.rates(rate) : rate ?? 48000, { worklet: o.worklet ?? true, script: o.script ?? true }); contexts.push(c); return c as unknown as AudioContext; },
  };
  const on = { onFrame: (f: { shape: string; level: number }, loud: number): void => { frames.push({ ...f, loud }); }, onError: (t: string): void => { errors.push(t); } };
  return { ...m, contexts, rates: asked, frames, errors, env, on };
}
/** 1 サンプルごとに 1 ずつ増える音（抜け・重なりが分かる）。 */
const ramp = (from: number, n: number): Float32Array => Float32Array.from({ length: n }, (_, i) => (from + i) / 2 ** 23);
const steady = (x: Float32Array): boolean => x.every((v, i) => i === 0 || Math.round((v - x[i - 1]) * 2 ** 23) === 1);

for (const worklet of [true, false]) {
  const how = worklet ? 'AudioWorklet' : 'ScriptProcessor に落とした時'; const b = micBed({ worklet }); const mic = await openMic(b.on, b.env); const [ctx] = b.contexts;
  check(`マイク（${how}）: 48 kHz で開き、ブラウザの音の加工を切る`, mic.sampleRate === 48000 && b.rates.join() === '48000' && b.asked[0].echoCancellation === false && b.asked[0].noiseSuppression === false && b.asked[0].autoGainControl === false && mic.deviceId === '既定の機械');
  let n = 0; const go = (samples: number): void => { ctx.feed(ramp(n, samples)); n += samples; };
  go(5000); check(`マイク（${how}）: 録り始める前は、録った音が無い`, mic.stopRecord() === null);
  const from = n; mic.startRecord(); const taken = mic.take(0.25); for (const size of [128, 4096, 1000 * 128, 128, 512]) go(size);
  const pcm = mic.stopRecord()!; const short = await taken;
  check(`マイク（${how}）: 録った音に、抜けも重なりも無い（頭は、押した時から 1 切れ以内）`, steady(pcm) && near(pcm[0] * 2 ** 23, from, 1024) && n - from - pcm.length < 2048, `${pcm.length} / ${n - from}`);
  check(`マイク（${how}）: take は、頼んだ長さちょうど`, short.length === 12000 && steady(short), `${short.length}`);
  const late = mic.take(1); mic.stop(); mic.stop(); const why = await caught(late); const count = b.frames.length; go(9600);
  check(`マイク（${how}）: 止めると、機械を放し（track.stop）・閉じ（close）・待っている take は中止・もう何も来ない`, b.tracks[0].stopped === 1 && ctx.closed === 1 && ctx.joined <= 1 && why?.code === 'cancelled' && b.frames.length === count && b.errors.length === 0 && (await caught(mic.take(1)))?.code === 'cancelled' && (!worklet || !ctx.alive), JSON.stringify([b.tracks[0].stopped, ctx.closed, ctx.joined, why?.code, ctx.alive]));
}
{
  const b = micBed(); const mic = await openMic(b.on, b.env); const [ctx] = b.contexts; mic.startRecord(); ctx.feed(ramp(0, 9600)); ctx.feed(null, 9600); ctx.feed(ramp(0, 9600)); const x = mic.stopRecord()!;
  check('マイク: 音が来ない間も、時間は飛ばない（0 で埋める）', x.length === 28800 && x.subarray(9600, 19200).every((v) => v === 0) && x[19201] > 0);
  mic.startRecord(); for (let i = 0; i < 25; i++) ctx.feed(new Float32Array(48000)); const long = mic.stopRecord()!;
  check('マイク: 録るのは 20 秒と少しまで', long.length === 20.5 * 48000, `${long.length / 48000}`);
  const voice = say([['a', 0.35], ['i', 0.35], ['u', 0.35], ['e', 0.35], ['o', 0.35]], SPEAKERS[1], { rate: 48000, lead: 0.2 }); b.frames.length = 0; ctx.feed(voice.pcm);
  const heard = new Set(b.frames.map((f) => f.shape)); const loud = Math.max(...b.frames.map((f) => f.loud));
  check('マイク: 声の母音と大きさを、1 秒に 50 回渡す', heard.size >= 5 && loud > 0.02 && near(b.frames.length / voice.duration, 50, 2) && b.frames[0].shape === 'n', `${[...heard].join('')} ${loud} ${b.frames.length}`);
  mic.setProfiles(null); mic.startRecord(); ctx.feed(ramp(0, 9600)); b.tracks[0].dispatchEvent(new Event('ended')); b.tracks[0].dispatchEvent(new Event('ended'));
  check('マイク: 途中で外れたら、知らせて（1 回）放す。そこまでの音は受け取れる', b.errors.length === 1 && /マイクが外れました.*もう一度/.test(b.errors[0]) && b.tracks[0].stopped === 1 && ctx.closed === 1 && mic.stopRecord()?.length === 9600, JSON.stringify(b.errors));
}
{
  const b = micBed({ rates: (r) => { if (r) throw new DOMException('x', 'NotSupportedError'); return 44100; } }); const mic = await openMic(b.on, b.env); const [ctx] = b.contexts;
  const wave = (k: number, rate: number): number => 0.5 * Math.sin((2 * Math.PI * 440 * k) / rate); mic.startRecord(); ctx.feed(Float32Array.from({ length: 44160 }, (_, i) => wave(i, 44100))); const x = mic.stopRecord()!;
  const worst = Math.max(...Array.from(x.subarray(0, 47900), (v, k) => Math.abs(v - wave(k, 48000))));
  check('マイク: 48 kHz を頼めないブラウザでは、機械の速さで受けて、録った音を 48 kHz に直す', mic.sampleRate === 44100 && b.rates.join() === '48000,' && near(x.length, 48065, 2) && worst < 1e-3, `${x.length} ${worst}`); mic.stop();
  const same = new Float32Array(10); check('48 kHz の音は、そのまま返す', toAudioRate(same, 48000) === same && toAudioRate(new Float32Array(0), 44100).length === 0);
  const none = micBed({ worklet: false, script: false }); const why = await caught(openMic(none.on, none.env));
  check('マイク: 音を受け取れない時は、文を返し、機械を放す', why?.code === 'failed' && why.message.includes('もう一度') && none.tracks[0].stopped === 1 && none.contexts.every((c) => c.closed === 1), JSON.stringify([why?.code, none.tracks[0].stopped, none.contexts.map((c) => c.closed)]));
}

// ---- 開けない時・選べる機械 -------------------------------------------------------------------------
{
  const names = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'なぞ']; const rows = await Promise.all(names.map(async (n) => { const b = micBed({ fail: () => n }); return caught(openMic(b.on, b.env)); }));
  check('開けない時: 許しが無い・機械が無い・ほかのアプリが使用中・そのほか（どれも、次にする事を書く）', rows.map((e) => e?.code).join() === 'denied,missing,busy,failed' && rows.every((e) => e instanceof LiveError && /もう一度「マイク」を押してください/.test(e.message)) && rows[0]!.message.includes('許可') && new Set(rows.map((e) => e!.message)).size === 4, JSON.stringify(rows.map((e) => e?.message)));
  check('開けない時: Windows の設定で止められている時は、その場所を書く', mediaError(new DOMException('Permission denied by system', 'NotAllowedError'), 'camera').message.includes('Windows の設定'));
  const b = micBed(); const none = await caught(openMic(b.on, { ...b.env, media: undefined })); check('開けない時: このページで使えない（別の PC から http で開いた）', none?.code === 'unsupported' && none.message.includes('localhost'), none?.message);
  const gone = micBed({ fail: (c) => (c.deviceId ? 'OverconstrainedError' : null) }); const mic = await openMic({ ...gone.on, deviceId: '前の機械' }, gone.env);
  check('前に選んだ機械が無ければ、ほかの機械で開く', gone.asked.length === 2 && !gone.asked[1].deviceId && mic.deviceId === '既定の機械'); mic.stop();
  const picked = micBed(); (await openMic({ ...picked.on, deviceId: 'm2' }, picked.env)).stop(); check('選んだ機械で開く', (picked.asked[0].deviceId as { exact: string }).exact === 'm2');

  let allow = (): void => { /* 下で入る */ }; const slow = micBed({ wait: new Promise<void>((r) => { allow = r; }) }); const quit = new AbortController(); const opening = caught(openMic({ ...slow.on, signal: quit.signal }, slow.env)); quit.abort(); allow();
  check('許しを待つ間に閉じたら、後で開いた機械もすぐ放す', (await opening)?.code === 'cancelled' && slow.tracks[0].stopped === 1 && slow.contexts.length === 0);
  const later = new AbortController(); const live = micBed(); await openMic({ ...live.on, signal: later.signal }, live.env); later.abort(); check('開いた後の中止でも放す', live.tracks[0].stopped === 1 && live.contexts[0].closed === 1 && live.errors.length === 0);

  const device = (kind: string, deviceId: string, label: string): MediaDeviceInfo => ({ kind, deviceId, label, groupId: '' }) as MediaDeviceInfo;
  const media = { enumerateDevices: async () => [device('videoinput', 'c1', '内蔵カメラ'), device('audioinput', 'default', '既定 - マイク'), device('audioinput', 'communications', '通信 - マイク'), device('audioinput', 'm1', ''), device('audiooutput', 's1', 'スピーカー'), device('videoinput', 'c2', '')] };
  check('機械の一覧: 種類ごと・名前が無ければ番号・同じ機械の別名（通信）は出さない', JSON.stringify(await listDevices('mic', media)) === '[{"id":"default","name":"既定 - マイク"},{"id":"m1","name":"マイク 2"}]' && JSON.stringify(await listCameras('camera', media)) === '[{"id":"c1","name":"内蔵カメラ"},{"id":"c2","name":"カメラ 2"}]', JSON.stringify([await listDevices('mic', media), await listDevices('camera', media)]));
  check('機械の一覧: 使えないページ・失敗した時は空', (await listDevices('mic', undefined)).length === 0 && (await listDevices('mic', { enumerateDevices: async () => { throw new Error('x'); } })).length === 0);
  const w = createWaiter(); const t0 = performance.now(); await w.wait(30); const waited = performance.now() - t0; const hung = w.wait(60_000); w.close(); await hung; check('待ち: 頼んだ長さだけ待つ。閉じると、待っている物はすぐ終わる', waited >= 25 && performance.now() - t0 < 5000, `${waited}`);
}

// ---- カメラ ------------------------------------------------------------------------------------
/** 試験が進める時計。wait は、時計がそこまで進んだ時に終わる。 */
class Clock {
  now = 50; closed = 0; private list: { at: number; go(): void }[] = [];
  wait(ms: number): Promise<void> { return new Promise((go) => { this.list.push({ at: this.now + ms / 1000, go }); }); }
  waiter(): Waiter { return { wait: (ms) => this.wait(ms), close: () => { this.closed++; const l = this.list; this.list = []; for (const x of l) x.go(); } }; }
  async run(seconds: number): Promise<void> {
    const end = this.now + seconds;
    for (;;) { await settle(); this.list.sort((a, b) => a.at - b.at); const x = this.list[0]; if (!x || x.at > end) break; this.list.shift(); this.now = Math.max(this.now, x.at); x.go(); }
    this.now = end;
  }
}
interface Drawn { at: number; t: number; w: number; h: number }
type Answer = FaceRaw | null | 'busy' | Error;
interface CamOptions { fps?: number; size?: [number, number]; cost?: number; ready?: (at: number) => boolean; answer?: (n: number) => Answer; onFace?: () => void; fail?: (c: MediaTrackConstraints) => string | null }
async function camBed(o: CamOptions = {}) {
  const m = fakeMedia(o); const clock = new Clock(); const drawn: Drawn[] = []; const sent: number[] = []; const faces: { raw: FaceRaw | null; at: number }[] = []; const errors: string[] = []; const jpegs: string[] = []; let now = 0; let most = 0; let aborted = 0; const [vw, vh] = o.size ?? [640, 480];
  // 本物のカメラと同じで、currentTime は絵が替わらなくても進み続け、届いた絵の数だけが絵といっしょに増える（Edge で確かめた。fps 0 = どちらも分からないブラウザ）
  let held = 0; const picture = (): number => (video.paused ? held : Math.floor(clock.now * (o.fps ?? 60) + 1e-6)); // 一時停止の間は、絵が替わらない
  const video = { videoWidth: vw, videoHeight: vh, played: 0, muted: false, playsInline: false, srcObject: null as unknown, get readyState() { return o.ready?.(clock.now) ?? true ? 4 : 0; }, get currentTime() { return o.fps === 0 ? 1 : clock.now; }, getVideoPlaybackQuality: () => ({ totalVideoFrames: picture() }), paused: false, pause() { held = picture(); this.paused = true; }, async play() { this.played++; this.paused = false; } };
  const canvas = { width: 300, height: 150, getContext: () => ({ drawImage: (_v: unknown, _x: number, _y: number, w: number, h: number) => { drawn.push({ at: clock.now, t: picture(), w, h }); } }), toDataURL: (type: string, q: number) => { jpegs.push(`${type} ${q}`); return `data:${type};base64,${btoa('jpeg')}`; } };
  const link: FaceLink = { status: async () => ({ available: true, running: true, reason: '' }), stop: async () => { /* 持ち主が呼ぶ */ }, async send(jpeg, signal) {
    sent.push(clock.now); most = Math.max(most, ++now); const n = sent.length; if (jpeg.type !== 'image/jpeg' || jpeg.size !== 4) throw new Error('絵がおかしい');
    let reading = true; const cut = new Promise<void>((_, no) => { signal?.addEventListener('abort', () => { if (reading) { aborted++; no(new FaceError('cancelled', '中止しました')); } }); });
    try { await Promise.race([clock.wait(1000 * (o.cost ?? 0.005)), cut]); } finally { now--; reading = false; }
    const a = o.answer?.(n) ?? null; if (a instanceof Error) throw a; return a;
  } };
  const env: CameraEnv = { media: m.media, video: () => video as unknown as HTMLVideoElement, canvas: () => canvas as unknown as HTMLCanvasElement, waiter: () => clock.waiter(), now: () => clock.now };
  const cam = await openCamera({ link, onFace: (raw, at) => { faces.push({ raw, at }); o.onFace?.(); }, onError: (t) => { errors.push(t); } }, env);
  return { ...m, cam, clock, video, drawn, sent, faces, errors, jpegs, link, env, get most() { return most; }, get aborted() { return aborted; } };
}
/** どこかの 1 秒に、いくつあるかの最大。 */
const densest = (t: readonly number[]): number => Math.max(0, ...t.map((a) => t.filter((b) => b >= a && b < a + 1).length));
{
  const b = await camBed({ answer: (n) => (n % 5 === 0 ? null : n % 7 === 0 ? 'busy' : face(n / 1000)) }); await b.clock.run(4);
  check('カメラ: 1 秒に 30 枚を超えない（速い PC でも。遅すぎもしない）', densest(b.sent) <= 30 && b.sent.length >= 108, `${densest(b.sent)} ${b.sent.length}`);
  const kept = b.sent.map((_, i) => i + 1).filter((n) => n % 5 === 0 || n % 7 !== 0); // 最後の 1 枚は、まだ返事を待っているかもしれない
  check('カメラ: 「読んでいる途中」（busy）の 1 枚は捨て、顔が無い時は null を渡す', (b.faces.length === kept.length || b.faces.length === kept.length - 1) && b.faces.every((f, i) => (f.raw === null ? kept[i] % 5 === 0 : f.raw.shapes.jawOpen === kept[i] / 1000)), `${b.faces.length} ${kept.length}`);
  check('カメラ: 値といっしょに、写した時刻を渡す', b.faces.every((f) => b.drawn.some((d) => d.at === f.at)) && b.faces.every((f, i) => i === 0 || f.at > b.faces[i - 1].at));
  const seen = b.faces.filter((f) => f.raw && f.at > b.clock.now - 1).length; check('カメラ: rate = 直近 1 秒に顔を読めた枚数', near(b.cam.rate, seen, 1) && b.cam.rate > 15, `${b.cam.rate} ${seen}`);
  check('カメラ: 映像は音なしで流し、480×360 の JPEG（質 0.8）にして送る', b.video.muted && b.video.playsInline && b.video.played === 1 && b.drawn.every((d) => d.w === 480 && d.h === 360) && b.jpegs.every((j) => j === 'image/jpeg 0.8') && b.cam.video === (b.video as unknown) && b.cam.deviceId === '既定の機械');
  const count = b.sent.length; b.cam.stop(); b.cam.stop(); await b.clock.run(3);
  check('カメラ: 止めると、機械を放し（track.stop）・送りかけは中止・もう送らない', b.tracks[0].stopped === 1 && b.sent.length === count && b.video.srcObject === null && b.clock.closed === 1 && b.cam.rate === 0 && b.errors.length === 0, JSON.stringify([b.tracks[0].stopped, b.sent.length, count]));
}
{
  const sizes = await Promise.all(([[1280, 720], [480, 640], [320, 240]] as [number, number][]).map(async (size) => { const b = await camBed({ size }); await b.clock.run(0.1); b.cam.stop(); return `${b.drawn[0].w}x${b.drawn[0].h}`; }));
  check('カメラ: 縦横の比は変えない・小さい絵は大きくしない', sizes.join() === '480x270,360x480,320x240', sizes.join());
  const slow = await camBed({ cost: 0.1, answer: () => face() }); await slow.clock.run(3.05); slow.cam.stop(); await settle();
  check('カメラ: 読むのが遅い PC でも、送るのは 1 枚ずつ（止めた時の送りかけは中止）', slow.most === 1 && near(slow.sent.length, 30, 2) && slow.aborted === 1, `${slow.most} ${slow.sent.length} ${slow.aborted}`);
  const dim = await camBed({ fps: 15, answer: () => face() }); await dim.clock.run(3); dim.cam.stop();
  check('カメラ: 同じ絵は送り直さない（1 秒に 15 枚しか写さないカメラ）', new Set(dim.drawn.map((d) => d.t)).size === dim.drawn.length && near(dim.sent.length, 45, 2), `${dim.sent.length}`);
  const off = await camBed({ answer: () => face() }); await off.clock.run(1); off.video.pause(); await off.clock.run(0.2); const from = off.drawn.length; await off.clock.run(1); off.cam.stop(); const after = off.drawn.slice(from);
  check('カメラ: 映像の枠が画面から外れて、ブラウザが一時停止しても、また流して読み続ける', off.video.played === 2 && after.length > 25 && new Set(after.map((d) => d.t)).size === after.length, `${off.video.played} 回・${after.length} 枚・違う絵 ${new Set(after.map((d) => d.t)).size}`);
  const still = await camBed({ fps: 0, answer: () => face() }); await still.clock.run(3); still.cam.stop(); check('カメラ: 絵の時刻が分からないブラウザでも、1 秒に 9 枚くらいは送る', still.sent.length >= 24 && still.sent.length <= 32, `${still.sent.length}`);
}
{
  const off = new FaceError('ai_offline', 'AI サーバに接続できません（ai-server を起こしてください）'); const b = await camBed({ answer: (n) => (n <= 4 ? off : n === 5 ? new FaceError('failed', '別の文') : n === 9 ? off : face()) }); await b.clock.run(7);
  const atFirst = b.sent.slice(0, 5).map((t, i) => (i ? t - b.sent[i - 1] : 0)); check('カメラ: 顔を読む係に届かない時は、間を空けてやり直す（1・2・3 秒）。同じ文は 1 回だけ', b.errors[0] === off.message && b.errors.length === 1 && near(atFirst[1], 1, 0.05) && near(atFirst[2], 2, 0.05) && near(atFirst[3], 3, 0.05), JSON.stringify([b.errors, atFirst]));
  await b.clock.run(8); check('カメラ: 文が変わった時と、直った後にまた起きた時は、知らせる。直れば顔が来る', b.errors.join('|') === [off.message, '別の文', off.message].join('|') && b.faces.length > 20 && b.tracks[0].stopped === 0, b.errors.join('|')); b.cam.stop();
  const hush = await camBed({ answer: (n) => (n < 3 ? new FaceError('cancelled', '中止しました') : face()) }); await hush.clock.run(4); check('カメラ: 読む係が止められただけなら、黙って待つ', hush.errors.length === 0 && hush.faces.length > 5); hush.cam.stop();
  const lost = await camBed({ answer: () => face() }); await lost.clock.run(0.5); lost.tracks[0].dispatchEvent(new Event('ended')); lost.tracks[0].dispatchEvent(new Event('ended'));
  check('カメラ: 途中で抜けたら、知らせて（1 回）放す', lost.errors.length === 1 && /カメラが外れました.*もう一度「カメラ」/.test(lost.errors[0]) && lost.tracks[0].stopped === 1, JSON.stringify(lost.errors));
  const dark = await camBed({ ready: (at) => at > 60, answer: () => face() }); await dark.clock.run(9); const told = [...dark.errors]; await dark.clock.run(3); check('カメラ: 映像が来ない時は、8 秒で知らせる。来れば動き出す', told.length === 1 && told[0].includes('カメラの映像が来ません') && dark.faces.length > 20 && dark.errors.length === 1, JSON.stringify(told)); dark.cam.stop();
  const bug = await camBed({ answer: () => face(), onFace: () => { throw new Error('画面の側の失敗'); } }); await bug.clock.run(1); check('カメラ: 思わぬ失敗でも、カメラの印を点けたままにしない', bug.tracks[0].stopped === 1 && bug.errors.length === 1 && bug.sent.length === 1, JSON.stringify(bug.errors));
  const no = await caught(camBed({ fail: () => 'NotAllowedError' })); check('カメラ: 許しが出ない時の文', no?.code === 'denied' && no.message.includes('「カメラ」を「許可」'), no?.message);
}

// ---- 撮った動画 ---------------------------------------------------------------------------------
class FakeVideo extends EventTarget {
  videoWidth = 1280; videoHeight = 720; readyState = 0; seeking = false; duration = NaN; muted = false; playsInline = false; preload = ''; loads = 0; asked: number[] = [];
  private readonly length: number; private readonly o: { endless?: boolean; broken?: boolean; hang?: number }; private url = ''; private at = 0;
  constructor(length: number, o: { endless?: boolean; broken?: boolean; hang?: number } = {}) { super(); this.length = length; this.o = o; }
  get src(): string { return this.url; }
  set src(v: string) { this.url = v; setImmediate(() => { if (this.o.broken) { this.dispatchEvent(new Event('error')); return; } this.readyState = 4; this.duration = this.o.endless ? Infinity : this.length; this.dispatchEvent(new Event('loadeddata')); }); }
  get currentTime(): number { return this.at; }
  set currentTime(t: number) { this.asked.push(t); this.seeking = true; if (this.o.hang === this.asked.length) return; setImmediate(() => { this.at = Math.min(t, this.length); if (t > this.length) this.duration = this.length; this.seeking = false; this.dispatchEvent(new Event('seeked')); }); }
  removeAttribute(): void { this.url = ''; } load(): void { this.loads++; }
}
function filmBed(video: FakeVideo, answer: (n: number, t: number) => Answer = () => face()) {
  const drawn: number[] = []; const progress: number[] = []; const quit = new AbortController(); let n = 0; const clock = { now: 0, closed: 0 };
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => { drawn.push(video.currentTime); } }), toDataURL: () => `data:image/jpeg;base64,${btoa('x')}` };
  const link: FaceLink = { status: async () => ({ available: true, running: true, reason: '' }), stop: async () => { /* 使わない */ }, async send() { const a = answer(++n, video.currentTime); if (a instanceof Error) throw a; return a; } };
  const env: CameraEnv = { media: undefined, video: () => video as unknown as HTMLVideoElement, canvas: () => canvas as unknown as HTMLCanvasElement, now: () => clock.now, waiter: () => ({ wait: async (ms) => { clock.now += ms / 1000; await settle(); }, close: () => { clock.closed++; } }) };
  let url = ''; const real = URL.createObjectURL; const read = (fps: number): Promise<{ t: number; raw: FaceRaw | null }[]> => { URL.createObjectURL = (b) => (url = real(b)); try { return readVideoFaces(new Blob(['動画']), link, { fps, onProgress: (p) => { progress.push(p); }, signal: quit.signal }, env); } finally { URL.createObjectURL = real; } };
  return { read, drawn, progress, quit, tidy: () => clock.closed > 0 && video.src === '' && video.loads === 1 && url !== '' && resolveObjectURL(url) === undefined, get sent() { return n; } };
}
{
  const v = new FakeVideo(2); const f = filmBed(v, (n) => (n === 3 ? null : n === 7 || n === 8 ? 'busy' : face(n / 100))); const out = await f.read(24);
  check('動画: 頭から 1/24 秒ずつ、順に 1 枚ずつ読む（2 秒 = 48 枚）', out.length === 48 && out.every((x, k) => near(x.t, k / 24, 1e-9)) && f.drawn.length === 48 && f.drawn.every((t, k) => t >= k / 24 && t < k / 24 + 0.004), `${out.length}`);
  check('動画: 顔の無いコマは null・「読んでいる途中」は、同じ絵を出し直す', out[2].raw === null && out.filter((x) => x.raw === null).length === 1 && f.sent === 50);
  check('動画: 進みは 0 → 1 に増え、終わったら片付ける（URL も戻す）', f.progress.length === 48 && f.progress.every((p, i) => i === 0 || p > f.progress[i - 1]) && f.progress[47] === 1 && f.tidy() && v.muted);
  const long = await filmBed(new FakeVideo(25)).read(2); check('動画: 読むのは 20 秒まで', long.length === 40 && long[39].t === 19.5, `${long.length}`);
  const endless = filmBed(new FakeVideo(1.5, { endless: true })); const e = await endless.read(10); check('動画: 長さの書かれていない WebM も、終わりまで読む', e.length === 15 && endless.drawn[0] < 0.01, `${e.length} ${endless.drawn[0]}`);
}
{
  const f = filmBed(new FakeVideo(2), (n) => { if (n === 5) f.quit.abort(); return face(); }); const why = await caught(f.read(24)); check('動画: 途中で中止すると、そこで止まり、必ず片付ける', why?.code === 'cancelled' && f.sent === 5 && f.tidy(), `${why?.code} ${f.sent}`);
  const waiting = filmBed(new FakeVideo(2), () => { setImmediate(() => waiting.quit.abort()); return 'busy'; }); check('動画: 手が空くのを待っている間も、中止できる', (await caught(waiting.read(24)))?.code === 'cancelled' && waiting.tidy());
  const early = filmBed(new FakeVideo(2)); early.quit.abort(); check('動画: 初めから中止なら、何もしない', (await caught(early.read(24)))?.code === 'cancelled' && early.sent === 0);
  const broken = filmBed(new FakeVideo(2, { broken: true })); const bad = await caught(broken.read(24)); check('動画: 読めないファイルは、次にする事の文', bad?.code === 'bad_file' && bad.message.includes('MP4 か WebM') && broken.tidy(), bad?.message);
  const sound = new FakeVideo(2); sound.videoWidth = 0; const deaf = filmBed(sound); check('動画: 映像の無いファイル（音だけ）', (await caught(deaf.read(24)))?.message.includes('映像がありません') === true && deaf.tidy());
  const busy = filmBed(new FakeVideo(2), () => 'busy'); const stuck = await caught(busy.read(24)); check('動画: いつまでも手が空かない時は、15 秒であきらめる', stuck?.code === 'busy' && stuck.message.includes('カメラを止めて') && busy.tidy(), stuck?.message);
  const down = filmBed(new FakeVideo(2), (n) => (n === 4 ? new FaceError('ai_offline', 'つながりません') : face())); const lost = await caught(down.read(24)); check('動画: 顔を読む係の失敗は、その文のまま投げ、片付ける', lost?.message === 'つながりません' && down.tidy());
  const real = globalThis.setTimeout; const hang = filmBed(new FakeVideo(2, { hang: 3 })); globalThis.setTimeout = ((go: () => void, ms = 0) => real(go, ms / 500)) as typeof setTimeout; // 10 秒の時間切れを、待たずに確かめる
  const over = await caught(hang.read(24)); globalThis.setTimeout = real; check('動画: コマ送りが返って来ない時は、時間切れで片付ける', over?.code === 'bad_file' && over.message.includes('途中で止まりました') && hang.tidy(), over?.message);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : 'FAILED'}  ${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
