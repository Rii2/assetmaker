// マイク → 今の口（ブラウザだけの薄い所。聞き分けは src/voice の createVowelStream）。契約は docs/assetmaker/pro-contract.md §4。
// 音は PC の外へ出さない。手元に残すのは、startRecord〜stopRecord と take の間だけ。止めたら、機械（track）と AudioContext を必ず放す。
import { AUDIO_RATE } from '../../scene/types.ts';
import { createVowelStream } from '../../voice/index.ts';
import type { VowelFrame, VowelProfile } from '../../voice/index.ts';
import { cancelled, LiveError, lostText, openStream, pageMedia, stopTracks } from './device.ts';
import { joinPcm, toAudioRate } from './pcm.ts';
import type { MicLive } from './types.ts';

export { listDevices } from './device.ts';

/** 音の 1 切れ（サンプル。48 kHz で 20 ms）と、AudioWorklet を使えない時の切れの大きさ（画面が忙しい時に抜けないように、大きめ）。 */
const CHUNK = 960; const CHUNK_OLD = 4096;
/** 録りの上限（秒。動きの 20 秒より少し長く）と、見本づくりで 1 回に集める上限。 */
const RECORD_MAX = 20.5; const TAKE_MAX = 30;

const WORKLET = 'assetmaker-mic';
/** 音の別の糸で動く。128 サンプルずつ来る音を CHUNK にまとめて渡す（音が来ない間も 0 で埋め、時間を飛ばさない）。 */
const WORKLET_CODE = `registerProcessor('${WORKLET}', class extends AudioWorkletProcessor {
  constructor() { super(); this.x = new Float32Array(${CHUNK}); this.n = 0; this.on = true; this.port.onmessage = () => { this.on = false; }; }
  process(inputs) {
    const a = inputs[0] && inputs[0][0]; const size = a ? a.length : 128;
    for (let i = 0; i < size; i++) {
      this.x[this.n++] = a ? a[i] : 0;
      if (this.n === ${CHUNK}) { this.port.postMessage(this.x, [this.x.buffer]); this.x = new Float32Array(${CHUNK}); this.n = 0; }
    }
    return this.on;
  }
});`;

/** ブラウザの物（試験では偽の物を渡す）。 */
export interface MicEnv {
  media: Pick<MediaDevices, 'getUserMedia'> | undefined;
  /** rate を省くと、機械の速さ。 */
  context(rate?: number): AudioContext;
  worklet(ctx: AudioContext, name: string, o: AudioWorkletNodeOptions): AudioWorkletNode;
}
const browser = (): MicEnv => ({
  media: pageMedia(),
  context: (rate) => new AudioContext(rate ? { sampleRate: rate, latencyHint: 'interactive' } : { latencyHint: 'interactive' }),
  worklet: (ctx, name, o) => new AudioWorkletNode(ctx, name, o),
});

/** 音を受け取る部品。AudioWorklet（別ファイルを読まず Blob から）→ だめなら ScriptProcessor。 */
async function tap(ctx: AudioContext, env: MicEnv, onChunk: (x: Float32Array) => void): Promise<{ node: AudioNode; close(): void }> {
  try {
    const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const node = env.worklet(ctx, WORKLET, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => onChunk(e.data);
    return { node, close() { node.port.onmessage = null; node.port.postMessage('stop'); node.disconnect(); } };
  } catch {
    const node = ctx.createScriptProcessor(CHUNK_OLD, 1, 1);
    node.onaudioprocess = (e) => onChunk(e.inputBuffer.getChannelData(0).slice()); // 渡される器は使い回されるので写す
    return { node, close() { node.onaudioprocess = null; node.disconnect(); } };
  }
}

interface Take { need: number; have: number; parts: Float32Array[]; done(x: Float32Array | null): void }

/**
 * マイクを開く。開けない時は LiveError を投げる（message は画面にそのまま出せる文）。onError は、開いた後に起きた事だけ（機械が外れた）。
 * signal（任意）が切れたら、許しを待っている間でも止める。
 */
export async function openMic(o: {
  deviceId?: string; profiles?: readonly VowelProfile[] | null; onFrame(f: VowelFrame, loudness: number): void; onError(text: string): void; signal?: AbortSignal;
}, env: MicEnv = browser()): Promise<MicLive> {
  // 声の大きさと音色で聞き分けるので、ブラウザの自動の音量や雑音消しは切る
  const stream = await openStream('mic', { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, o.deviceId, env.media, o.signal);
  const track = stream.getAudioTracks()[0];
  const vowels = createVowelStream(o.profiles?.length ? { profiles: o.profiles } : {});
  const takes = new Set<Take>(); let record: { parts: Float32Array[]; have: number } | null = null;
  let ctx: AudioContext | null = null; let input: { node: AudioNode; close(): void } | null = null; let source: AudioNode | null = null; let stopped = false;

  const lost = (): void => { if (!stopped) { stop(); o.onError(lostText('mic')); } };
  function stop(): void {
    if (stopped) return;
    stopped = true;
    track?.removeEventListener('ended', lost); o.signal?.removeEventListener('abort', stop);
    stopTracks(stream); // 赤い印はこれで消える。ほかの片付けでつまずいても、必ず先に放す
    try { source?.disconnect(); input?.close(); } catch { /* もう外れている */ }
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => { /* もう閉じている */ });
    for (const t of [...takes]) t.done(null);
  }
  function chunk(x: Float32Array): void {
    if (stopped || !ctx) return;
    const rate = ctx.sampleRate;
    if (record) { const x1 = x.subarray(0, Math.max(0, Math.ceil(RECORD_MAX * rate) - record.have)); if (x1.length) { record.parts.push(x1); record.have += x1.length; } }
    for (const t of [...takes]) { const x1 = x.subarray(0, t.need - t.have); t.parts.push(x1); t.have += x1.length; if (t.have >= t.need) t.done(joinPcm(t.parts)); }
    vowels.push(x, rate);
    o.onFrame(vowels.now, vowels.loudness);
  }
  /** 速さ rate の AudioContext に、マイクをつなぐ。 */
  async function connect(rate?: number): Promise<AudioContext> {
    const c = env.context(rate); ctx = c;
    source = c.createMediaStreamSource(stream);
    input = await tap(c, env, chunk);
    if (stopped) { input.close(); return c; }
    source.connect(input.node);
    // 出口につながない部品は動かないことがあるので、音量 0 で出口へ（自分の声は聞こえない）
    const mute = c.createGain(); mute.gain.value = 0; input.node.connect(mute); mute.connect(c.destination);
    if (c.state === 'suspended') void c.resume().catch(() => { /* 次に画面を押した時に動き出す */ });
    return c;
  }

  track?.addEventListener('ended', lost); o.signal?.addEventListener('abort', stop, { once: true });
  let live: AudioContext;
  try {
    try { live = await connect(AUDIO_RATE); } catch (e) {
      // 48 kHz を頼めないブラウザ: 機械の速さで受けて、録った音だけ後で直す
      const old = ctx as AudioContext | null; ctx = null;
      if (old && old.state !== 'closed') await old.close().catch(() => { /* 開きかけ */ });
      if (stopped) throw e;
      live = await connect();
    }
    if (stopped) throw cancelled();
  } catch (e) {
    stop();
    throw e instanceof LiveError ? e : o.signal?.aborted ? cancelled() : new LiveError('failed', 'マイクの音を受け取れませんでした。ページを開き直して、もう一度「マイク」を押してください');
  }

  return {
    deviceId: track?.getSettings().deviceId ?? o.deviceId ?? '',
    sampleRate: live.sampleRate,
    setProfiles(p) { vowels.setProfiles(p); },
    take: (seconds, signal) => new Promise((resolve, reject) => {
      if (stopped || signal?.aborted) { reject(cancelled()); return; }
      const need = Math.max(1, Math.round(Math.min(TAKE_MAX, seconds > 0 ? seconds : 0) * live.sampleRate));
      const quit = (): void => t.done(null);
      const t: Take = { need, have: 0, parts: [], done(x) { takes.delete(t); signal?.removeEventListener('abort', quit); if (x) resolve(x); else reject(cancelled()); } };
      takes.add(t); signal?.addEventListener('abort', quit, { once: true });
    }),
    startRecord() { if (!stopped) record = { parts: [], have: 0 }; },
    // 途中で外れた時も、そこまでの音は受け取れる
    stopRecord() { const r = record; record = null; return r ? toAudioRate(joinPcm(r.parts), live.sampleRate) : null; },
    stop,
  };
}
