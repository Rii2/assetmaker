// マイクの音 → 今の口（実時間。docs/assetmaker/pro-contract.md §2.1 の createVowelStream）。
// 10 ms ごとに、直近 64 ms の音を見る。見本は直近 2 秒の声で選び直す。大きさの基準（雑音の床と声の上）は、鳴っている音から追いかける。
import { SILENT, isToned, noiseOf, sounding } from './analyze.ts';
import { HOP, RATE, WINDOW, analyseAt, createFrames, createResampler, createTreble, decibel, isRate, rmsOf, solid, type Resampler } from './dsp.ts';
import { BUILTIN_PROFILES, VOWELS, fitVoice, nearest, type Fit } from './profile.ts';
import type { VowelFrame, VowelProfile, VowelStream } from './types.ts';

const KEEP = 200; // 見本を選ぶのに使う枠（2 秒）
const AGAIN = 30; // 見本を選び直す間隔（枠）
const ENOUGH = 20; // 見本を選ぶのに要る、声のはっきりした枠
const LOUD = 0.02; // 声の上（大きさ）の下限。静かな部屋の雑音を、声の大きさまで持ち上げない（マイクの自動の音量は切ってあるので、声が 0.02 に届かない機械もある）
const STEADY = 100; // これだけの間（1 秒）大きさが 3% も揺れない音は、声帯のように震えていても声ではない（うなり・笛。analyze.ts の gateOf と同じ目安）
const START = 30; // 始めの 0.3 秒は、雑音の床を決めるのに使う
const DROP = -18; // こもった音とみなす、高い所の落ち込み（dB）。後の音がまだ分からないので、録音の時（analyze.ts）より厳しく

/** 声が溜まるまでの見本: 自分の声の見本があればそれ、無ければ真ん中の高さの標準。 */
function starter(list: readonly VowelProfile[]): Fit {
  const p = list.find((x) => !x.builtin) ?? list[Math.min(1, list.length - 1)];
  return { profile: p, mean: Float64Array.from(p.mean.flat()), cost: 0 };
}

export function createVowelStream(o: { profiles?: readonly VowelProfile[] } = {}): VowelStream {
  let profiles = o.profiles?.length ? o.profiles : BUILTIN_PROFILES;
  let rate = 0; let resampler: Resampler | null = null;
  const sound = new Float32Array(WINDOW); const wait = new Float32Array(HOP); let waiting = 0; // sound = 直近 64 ms
  const ring = createFrames(KEEP); const clear = new Uint8Array(KEEP); let count = 0;
  let fitted = -AGAIN; let floor = 0; let peak = 0; let on = false; let size = 0; let fit = starter(profiles);
  const recent = [-1, -1, -1, -1, -1]; const votes = new Float64Array(5);
  let treble = createTreble(); const top = new Float32Array(2 * HOP); // 直近 20 ms の、高い所だけの音
  const high = new Float64Array(8); let shut = 0; // high = 直近 0.08 秒の、高い所の強さ（dB）・shut = こもった音が続いている枠の数
  let now: VowelFrame = { shape: 'n', level: 0 };

  function restart(): void {
    sound.fill(0); waiting = 0; ring.rms.fill(0); clear.fill(0); treble = createTreble(); top.fill(0); high.fill(-100); shut = 0; count = 0; fitted = -AGAIN; floor = 0; peak = LOUD; on = false; size = 0; recent.fill(-1); now = { shape: 'n', level: 0 };
    resampler = null; rate = 0; fit = starter(profiles);
  }

  /** 枠 k までの 1 秒、大きさがほとんど揺れていないか。 */
  function steady(k: number): boolean {
    let least = Infinity; let most = 0;
    for (let i = 0; i < STEADY; i++) { const v = ring.rms[(k + KEEP - i) % KEEP]; least = Math.min(least, v); most = Math.max(most, v); }
    return most < least * 1.03;
  }

  /** 雑音の床と声の上（すぐ上がり、ゆっくり下がる）を追いかけて、声の有無と開き具合を決める。 */
  function gate(k: number): void {
    ring.rms[k] = size;
    if (count < START) floor += (Math.min(0.02, size) - floor) / Math.min(count + 1, 10);
    else if (size < floor) floor += (size - floor) * 0.2;
    // 床は「直近 2 秒でいちばん静かな所」へ上がる。長く伸ばした声を雑音と間違えないように、声帯がはっきり震えている間は上げない
    else if (!(on && ring.tone[(k + KEEP - 1) % KEEP] > 0.6)) floor = Math.max(floor, floor + (ring.rms.reduce((a, b) => Math.min(a, b)) - floor) * 0.02);
    else if (steady(k)) floor = size; // うなりの途中では、口を開けたままにしない
    peak = Math.max(LOUD, size, peak * 0.9993);
    const bar = Math.max(3 * floor, 0.08 * peak, Math.min(SILENT, 0.1 * peak), Math.min(3 * noiseOf(profiles), 0.25 * peak)); // 決め方は録音の時（analyze.ts の gateOf）と同じ。見本の静けさは下限にだけ使う
    on = count >= 3 && size > (on ? bar * 0.7 : bar);
    if (!on) { recent.fill(-1); now = { shape: 'n', level: 0 }; return; }
    const top = Math.log10(peak) - 0.1; const low = Math.min(Math.log10(bar * 0.8), top - 0.5);
    const want = Math.max(0.15, Math.min(1, (Math.log10(size) - low) / (top - low)));
    const from = now.shape === 'n' ? 0.3 : now.level;
    now = { shape: now.shape, level: from + (want - from) * (want > from ? 0.6 : 0.35) };
  }

  function step(): void {
    sound.copyWithin(0, HOP); sound.set(wait, WINDOW - HOP); top.copyWithin(0, HOP); top.set(treble(wait), HOP);
    size = rmsOf(sound, WINDOW - RATE / 40, WINDOW); // 直近 25 ms
    const k = count % KEEP; const before = now.shape; gate(k);
    clear[k] = 0; let above = -100;
    if (on) {
      analyseAt(sound, 0, ring, k); clear[k] = isToned(ring.tone[k]) ? 1 : 0;
      if (count - fitted >= AGAIN) { const use: number[] = []; clear.forEach((v, i) => { if (v) use.push(i); }); if (use.length >= ENOUGH) { fit = fitVoice(ring, use, profiles); fitted = count; } }
      const heard = sounding(ring, k); const last = VOWELS.indexOf(before as 'a');
      if (heard || last >= 0) {
        recent.shift(); recent.push(heard ? nearest(ring, k, fit) : last); // 息の音の間は、今の形のまま小さく
        votes.fill(0); for (const v of recent) if (v >= 0) votes[v]++;
        votes[recent[4]] += 0.5;
        now = { shape: VOWELS[votes.indexOf(Math.max(...votes))], level: heard ? now.level : Math.min(now.level, 0.4) };
      } else now = { shape: 'n', level: 0 }; // まだ母音が聞こえていない息の音や雑音では、開けない
      // こもった音（ま・な・ば行・ん）: 直前の音より、高い所だけが大きく落ちた時は閉じる。閉じている間は、比べる相手（落ちる前の音）を取っておく
      above = decibel(rmsOf(top, 0, top.length));
      shut = ring.tone[k] > 0.5 && ring.low[k] > 0.75 && above - Math.max(...high) < DROP ? shut + 1 : 0;
      if (shut >= 2) now = { shape: 'n', level: 0 };
    } else shut = 0;
    if (shut === 0 || shut > 40) { high.copyWithin(0, 1); high[high.length - 1] = above; }
    count++;
  }

  restart();
  return {
    push(samples, hz) {
      if (!isRate(hz) || !samples.length) return;
      if (hz !== rate || !resampler) { rate = hz; resampler = createResampler(hz); }
      const x = resampler.push(solid(samples));
      for (let i = 0; i < x.length;) {
        const n = Math.min(HOP - waiting, x.length - i); wait.set(x.subarray(i, i + n), waiting); waiting += n; i += n;
        if (waiting === HOP) { waiting = 0; step(); }
      }
    },
    get now() { return { ...now }; },
    get loudness() { return Math.min(1, size); },
    setProfiles(p) { profiles = p?.length ? p : BUILTIN_PROFILES; fit = starter(profiles); },
    reset: restart,
  };
}
