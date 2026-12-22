// 再生。音は書き出しと同じ mixRange を 0.2 秒ずつ予約し、絵はその音の時計に合わせる（音が使えないときは普通の時計）。
import { mixPlan, mixRange } from './mix.ts';
import type { MixPlan, PcmBank } from './mix.ts';
import { layoutOf } from './timeline.ts';
import { AUDIO_RATE } from './types.ts';
import type { SceneProject } from './types.ts';

const CHUNK = AUDIO_RATE / 5;
/** 先に予約しておく長さ（秒）。 */
const AHEAD = 0.5;

export interface PlayerHost { project(): SceneProject; bank: PcmBank; onFrame(frame: number): void; onEnd(): void }
export interface ScenePlayer {
  readonly playing: boolean;
  /** 範囲（コマ）を繰り返す。null = 最後で止まる。 */
  loop: { from: number; to: number } | null;
  muted: boolean;
  play(from: number): Promise<void>;
  stop(): void;
  /** 作品が変わった（まだ予約していない所から新しい中身で鳴る）。 */
  changed(): void;
  dispose(): void;
}

export function createPlayer(h: PlayerHost): ScenePlayer {
  let ac: AudioContext | null = null;
  let gain: GainNode | null = null;
  let playing = false;
  let session = 0;
  let plan: MixPlan | null = null;
  /** この時計の時刻に、サンプル base が鳴る。 */
  let t0 = 0; let base = 0;
  let next = 0; let nextAt = 0;
  let clock: () => number = () => 0;
  let audible = false;
  let raf = 0; let timer = 0;
  let live: AudioBufferSourceNode[] = [];
  let muted = false;
  let loop: ScenePlayer['loop'] = null;
  let last = -1;
  /** 折り返した所（時計の時刻 → サンプル）。 */
  let marks: { at: number; sample: number }[] = [];

  const perf = (): number => performance.now() / 1000;
  const range = (): { a: number; b: number } => {
    const p = h.project(); const total = layoutOf(p).frames;
    const s = (f: number): number => Math.round((f * AUDIO_RATE) / p.fps);
    return loop ? { a: s(Math.max(0, Math.min(loop.from, total - 1))), b: s(Math.max(1, Math.min(loop.to, total))) } : { a: 0, b: s(total) };
  };

  function schedule(): void {
    if (!playing) return;
    const now = clock();
    plan ??= mixPlan(h.project());
    const { a, b } = range();
    while (nextAt < now + AHEAD) {
      if (next >= b || next < a && loop) {
        if (!loop) break;
        next = a; marks.push({ at: nextAt, sample: a });
      }
      const n = Math.min(CHUNK, b - next);
      if (n <= 0) break;
      if (audible && ac && gain) {
        const [l, r] = mixRange(plan, h.bank, next, n);
        const buf = ac.createBuffer(2, n, AUDIO_RATE);
        buf.copyToChannel(l, 0); buf.copyToChannel(r, 1);
        const src = ac.createBufferSource();
        src.buffer = buf; src.connect(gain);
        // 遅れたら、その分だけ頭を飛ばす（ずれを溜めない）
        const late = Math.max(0, now - nextAt);
        if (late * AUDIO_RATE < n) src.start(Math.max(now, nextAt), late);
        live.push(src);
        src.onended = () => { live = live.filter((x) => x !== src); };
      }
      next += n; nextAt += n / AUDIO_RATE;
    }
  }
  function tick(): void {
    if (!playing) return;
    const p = h.project();
    // 出力の遅れの分だけ、絵を待たせる
    const now = clock() - (audible && ac ? Math.min(0.3, ac.outputLatency || ac.baseLatency || 0) : 0);
    while (marks.length > 1 && marks[1].at <= now) marks.shift();
    const m = marks[0];
    const sample = m.sample + Math.max(0, now - m.at) * AUDIO_RATE;
    const total = layoutOf(p).frames;
    const f = Math.floor((sample * p.fps) / AUDIO_RATE + 1e-6);
    if (!loop && f >= total) { stop(); h.onFrame(total - 1); h.onEnd(); return; }
    const k = Math.min(total - 1, f);
    if (k !== last) { last = k; h.onFrame(k); }
    raf = requestAnimationFrame(tick);
  }
  function stop(): void {
    session++;
    playing = false;
    cancelAnimationFrame(raf); clearInterval(timer);
    for (const s of live) { s.onended = null; try { s.stop(); } catch { /* 済み */ } }
    live = [];
  }

  return {
    get playing() { return playing; },
    get loop() { return loop; },
    set loop(v) { loop = v; },
    get muted() { return muted; },
    set muted(v) { muted = v; if (gain) gain.gain.value = v ? 0 : 1; },
    async play(from) {
      stop();
      const my = session;
      playing = true;
      if (!ac && typeof AudioContext !== 'undefined') {
        try { ac = new AudioContext({ sampleRate: AUDIO_RATE }); gain = ac.createGain(); gain.gain.value = muted ? 0 : 1; gain.connect(ac.destination); } catch { ac = null; }
      }
      audible = false;
      if (ac) {
        try { await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 400))]); } catch { /* 下で見る */ }
        audible = ac.state === 'running';
      }
      if (my !== session) return;
      const c = ac;
      clock = audible && c ? () => c.currentTime : perf;
      const p = h.project();
      const total = layoutOf(p).frames;
      const f0 = loop ? (from >= loop.from && from < loop.to ? from : loop.from) : from >= total - 1 ? 0 : from;
      base = Math.round((f0 * AUDIO_RATE) / p.fps);
      t0 = clock() + 0.06;
      next = base; nextAt = t0; marks = [{ at: t0, sample: base }]; last = -1; plan = null;
      schedule();
      timer = window.setInterval(schedule, 100);
      raf = requestAnimationFrame(tick);
    },
    stop,
    changed() { plan = null; },
    dispose() { stop(); void ac?.close(); ac = null; },
  };
}
