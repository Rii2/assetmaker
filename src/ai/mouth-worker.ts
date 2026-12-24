// 口の重い計算（声の区間・声から口・読みから口）。働き手（Worker）の中でも、画面の側（短い声・Worker が使えない時）でも、同じ compute を通る。
// やりとりの相手は mouth-runner.ts。声は働き手に 1 回だけ届き、drop が来るまで持つ。
import { mouthFromReading, mouthFromVoice, speechSpans } from '../voice/index.ts';
import type { MouthKey, MouthOptions, Reading, SpeechSpan, VowelProfile } from '../voice/types.ts';

export type MouthJob =
  | { op: 'spans'; o: { gap: number; pad: number } }
  | { op: 'voice'; options: MouthOptions; profiles?: readonly VowelProfile[] }
  | { op: 'reading'; reading: Reading; options: MouthOptions; profiles?: readonly VowelProfile[] };
export type MouthResult<J extends MouthJob> = J extends { op: 'spans' } ? SpeechSpan[] : MouthKey[];
export type MouthRequest =
  | { type: 'run'; id: number; voice: number; pcm?: Float32Array; rate: number; job: MouthJob }
  | { type: 'drop'; voice: number };
export type MouthReply = { id: number; result: SpeechSpan[] | MouthKey[] } | { id: number; error: string };

export function compute<J extends MouthJob>(job: J, pcm: Float32Array, rate: number): MouthResult<J> {
  const j: MouthJob = job;
  const out = j.op === 'spans' ? speechSpans(pcm, rate, j.o)
    : j.op === 'voice' ? mouthFromVoice(pcm, rate, j.options, j.profiles)
      : mouthFromReading(j.reading, pcm, rate, j.options, j.profiles);
  return out as MouthResult<J>;
}

/** 働き手の中身。届いた依頼を順に計算して post で返す。 */
export function serve(post: (reply: MouthReply) => void): (m: MouthRequest) => void {
  const voices = new Map<number, Float32Array>();
  return (m) => {
    if (m.type === 'drop') { voices.delete(m.voice); return; }
    try {
      if (m.pcm) voices.set(m.voice, m.pcm);
      const pcm = voices.get(m.voice);
      if (!pcm) throw new Error('声がありません');
      post({ id: m.id, result: compute(m.job, pcm, m.rate) });
    } catch (e) {
      post({ id: m.id, error: e instanceof Error ? e.message : String(e) });
    }
  };
}

// 画面の側もこのファイルを読み込むので、働き手の中に居る時だけ受け付ける
const scope = globalThis as { WorkerGlobalScope?: new () => object };
if (scope.WorkerGlobalScope && globalThis instanceof scope.WorkerGlobalScope) {
  const self_ = globalThis as unknown as DedicatedWorkerGlobalScope;
  const on = serve((r) => self_.postMessage(r));
  self_.onmessage = (e: MessageEvent<MouthRequest>) => on(e.data);
}
