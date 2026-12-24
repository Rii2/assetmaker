// 動きに敷く音を鳴らす（ステージが使う）。仕様は docs/assetmaker/pro-ui-spec.md §2.4・手本は src/scene/player.ts。
//
// 1 周（始め → 終わり）につき 1 つの AudioBufferSourceNode を、音の時計の上に先に並べる（0.5 秒先まで）。
// 次の周の頭は「前の周の頭 ＋ 長さ ÷ 速さ」で決まるので、画面のコマが遅れても、継ぎ目で途切れたり 2 重になったりしない。
// now() は「今、耳に届いている所」の動きの時刻（音の時計 − 出力の遅れ）。ステージはこれを動きの時刻にする。
import { KEY_SNAP } from './pose-types.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import type { RigGuide } from './ui-types.ts';

/** 鳴らし始めるまでの間（秒）。予約が過去にならないだけの余裕。 */
const LEAD = 0.03;
/** 先に並べておく長さ（秒）。 */
const AHEAD = 0.5;
/** 音の途中で切る所の、ならしの長さ（秒）。プツッという音を防ぐ。 */
const EDGE = 0.004;
/** 出力の遅れは、これより大きい値を信じない（秒）。 */
const LAG_MAX = 0.3;
/** 音の時計がこれだけ止まっていたら、鳴っていないとみなす（ミリ秒）。出力の機械が外れた時など。 */
const STALL_MS = 500;
/** 鳴らす許しを聞き直す間隔（ミリ秒）。 */
const ASK_MS = 300;
/** 何も鳴らさなくなってから、音の出口を休ませるまで（ミリ秒）。出口は、無音でも動いているだけで計算を使い続ける。 */
const IDLE_MS = 3000;

/** 1 周: 音の時計の at 秒に、動きの時刻 from が鳴り、to で終わる（繰り返さない時の to は無限）。 */
export interface Lap { readonly at: number; readonly from: number; readonly to: number }

/** 動きの [from, to) に掛かる音: 始めから delay 秒後（動きの秒）に、音の skip 秒目から dur 秒ぶん。掛からなければ null。 */
export function lapSound(from: number, to: number, offset: number, seconds: number): { delay: number; skip: number; dur: number } | null {
  const s = Math.max(from, offset);
  const e = Math.min(to, offset + seconds);
  return e - s > 1e-4 ? { delay: s - from, skip: s - offset, dur: e - s } : null;
}

/** 音の時計の clock 秒に当たる周（まだ始まっていなければ最初の周）と、動きの時刻。 */
export function lapTime(laps: readonly Lap[], clock: number, rate: number): { lap: Lap; t: number } | null {
  let lap = laps[0];
  if (!lap) return null;
  for (const l of laps) if (l.at <= clock) lap = l;
  return { lap, t: Math.min(lap.to, lap.from + Math.max(0, clock - lap.at) * rate) };
}

/** 同じ音か。置き場（guide-store.ts）は大きさやずらしだけを変えた時も pcm の入れ物を作り直すので、入れ物ではなく中の波形で見る。 */
export const samePcm = (a: RigGuide['pcm'], b: RigGuide['pcm']): boolean =>
  a === b || (a.length === b.length && a.channels.length === b.channels.length && a.channels.every((c, i) => c === b.channels[i]));

export interface GuidePlayer {
  /**
   * 動きの時刻 t から鳴らす（前に鳴らしていた物は止める）。loop があれば [from, to) を繰り返す（t が外なら from から）。鳴らせた時は true。
   * まだ鳴らせない時（利用者が何も押していない・音の出口が無い・消音）は false。音なしで進めて、次のコマでまた呼べばよい。
   */
  start(g: RigGuide, t: number, rate: number, loop?: { readonly from: number; readonly to: number } | null): boolean;
  stop(): void;
  /** 音の時計で見た動きの時刻（出力の遅れを引いた物）。鳴っていなければ null。毎コマ呼ぶ（次の周の予約もここで足す）。 */
  now(): number | null;
  /** 目盛りを引いている間、その 1 コマ（1/24 秒）だけ鳴らす。 */
  scrub(g: RigGuide, t: number): void;
  /** 鳴らしたまま、大きさだけ変える（0〜1）。 */
  volume(v: number): void;
  muted: boolean;
  dispose(): void;
}

/** 音の出口。利用者がまだ何も押していない間は作らない（作っても鳴らせず、ブラウザが注意を出す）。 */
function browserContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
  return new AudioContext({ sampleRate: AUDIO_RATE });
}

/** ms ミリ秒後に 1 回だけ f を呼ぶ。戻り値で取りやめる。 */
function browserLater(f: () => void, ms: number): () => void {
  const id = setTimeout(f, ms);
  return () => clearTimeout(id);
}

export function createGuidePlayer(make: () => AudioContext | null = browserContext, wall: () => number = () => performance.now(), later: (f: () => void, ms: number) => () => void = browserLater): GuidePlayer {
  let ac: AudioContext | null = null;
  let out: GainNode | null = null;
  /** 音の出口が作れない機械（もう試さない）。 */
  let broken = false;
  let askedAt = -Infinity;
  let muted = false;
  /** 音の変換は 1 回だけ（長い音を鳴らし直すたびに写さない）。 */
  let made: { pcm: RigGuide['pcm']; buffer: AudioBuffer } | null = null;
  const live = new Set<{ src: AudioBufferSourceNode; edge: GainNode }>();
  let song: { g: RigGuide; buffer: AudioBuffer; rate: number; loop: { from: number; to: number } | null } | null = null;
  let laps: Lap[] = [];
  let nextAt = 0;
  let heard: { lap: Lap; t: number } | null = null;
  // 音の時計が動いているかの見張り
  let seenAt = -1; let seenWall = 0; let stalledAt = -1;
  // 出口の居眠り: 休ませる予約の取りやめ・自分で休ませた（次に鳴らす時に起こす）・起こしている最中
  let stayUp: (() => void) | null = null;
  let asleep = false;
  let waking = false;

  /** しばらく何も鳴らさなければ、出口を休ませる（鳴らす・止めるたびに、予約し直す）。 */
  function sleepLater(): void {
    stayUp?.();
    stayUp = later(() => {
      stayUp = null;
      // 時計の止まった出口（機械が外れた）は休ませない: 計算を使っていない上に、起こすと、動き出すのをまた待つ事になる
      if (song || !ac || ac.state !== 'running' || ac.currentTime === stalledAt) return;
      asleep = true;
      void Promise.resolve(ac.suspend()).catch(() => undefined);
    }, IDLE_MS);
  }
  /**
   * 自分で休ませた出口を起こす。時計が動き出すまで 0.1 秒ほど掛かるので、動いていなくても先に並べてよい（now() は頼んだ時刻のまま待つ。音の頭は欠けない）。
   * 起きなければ、now() の見張り（STALL_MS）が諦めて、音の無い再生に戻る。
   */
  function wake(c: AudioContext): void {
    asleep = false;
    waking = true;
    const done = (): void => { waking = false; };
    void Promise.resolve(c.resume()).then(done, done);
  }

  /** 今すぐ鳴らせる出口。鳴らせなければ、許しを聞き直してから null。 */
  function context(): AudioContext | null {
    if (broken) return null;
    if (!ac) {
      try { ac = make(); } catch { broken = true; }
      if (!ac) return null;
      out = ac.createGain();
      out.connect(ac.destination);
    }
    sleepLater();
    if (asleep) wake(ac);
    if (waking) return ac;
    if (ac.state !== 'running') {
      const now = wall();
      if (now - askedAt >= ASK_MS) { askedAt = now; void Promise.resolve(ac.resume()).catch(() => undefined); }
      return null;
    }
    return ac.currentTime === stalledAt ? null : ac;
  }
  function bufferOf(c: AudioContext, pcm: RigGuide['pcm']): AudioBuffer | null {
    if (made && samePcm(made.pcm, pcm)) return made.buffer;
    if (!(pcm.length > 0) || pcm.channels.length === 0) return null;
    const buffer = c.createBuffer(pcm.channels.length, pcm.length, AUDIO_RATE);
    pcm.channels.forEach((ch, i) => buffer.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
    made = { pcm, buffer };
    return buffer;
  }
  /** 音の skip 秒目から dur 秒ぶんを、音の時計の when に並べる。過ぎていた分は頭を飛ばす（ずれを溜めない）。 */
  function piece(c: AudioContext, buffer: AudioBuffer, when: number, skip: number, dur: number, rate: number): void {
    const late = c.currentTime - when;
    if (late > 0) { when = c.currentTime; skip += late * rate; dur -= late * rate; }
    if (!(dur > 0.001) || !out) return;
    const src = c.createBufferSource();
    const edge = c.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    src.connect(edge);
    edge.connect(out);
    // 音の途中で切る所だけ、端をならす。音そのものの頭と終わりは触らない（ちょうど 1 周の音は、継ぎ目なくつながる）
    const len = dur / rate;
    const e = Math.min(EDGE, len / 4);
    if (skip > 1e-4) { edge.gain.setValueAtTime(0, when); edge.gain.linearRampToValueAtTime(1, when + e); }
    if (skip + dur < buffer.length / AUDIO_RATE - 1e-4) { edge.gain.setValueAtTime(1, when + len - e); edge.gain.linearRampToValueAtTime(0, when + len); }
    src.start(when, skip, dur);
    const node = { src, edge };
    live.add(node);
    src.onended = () => { live.delete(node); edge.disconnect(); };
  }
  /** 周を 1 つ並べる。 */
  function addLap(c: AudioContext, from: number, to: number): void {
    if (!song) return;
    laps.push({ at: nextAt, from, to });
    const s = lapSound(from, to, song.g.offset, song.g.pcm.length / AUDIO_RATE);
    if (s) piece(c, song.buffer, nextAt + s.delay / song.rate, s.skip, s.dur, song.rate);
    nextAt += (to - from) / song.rate;
  }
  function fill(c: AudioContext): void {
    if (!song?.loop) return;
    const { from, to } = song.loop;
    // 長い間呼ばれなかった時: 丸ごと過ぎた周は、並べずに飛ばす
    const len = (to - from) / song.rate;
    const gone = Math.floor((c.currentTime - nextAt) / len);
    if (gone > 0) nextAt += gone * len;
    while (nextAt < c.currentTime + AHEAD) addLap(c, from, to);
  }
  /** 鳴っている物と、並べた物を全部止める（鳴っている物は 4 ms で消す）。 */
  function silence(): void {
    if (song) sleepLater();
    song = null; laps = []; heard = null;
    if (!live.size) return;
    const at = ac?.currentTime ?? 0;
    for (const { src, edge } of live) {
      src.onended = () => edge.disconnect();
      try {
        const v = edge.gain.value;
        edge.gain.cancelScheduledValues(at);
        edge.gain.setValueAtTime(v, at);
        edge.gain.linearRampToValueAtTime(0, at + EDGE);
        src.stop(at + EDGE);
      } catch { /* もう終わっている */ }
    }
    live.clear();
  }
  const setVolume = (v: number): void => { if (out) out.gain.value = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1)); };

  return {
    get muted() { return muted; },
    set muted(v) { muted = v; if (v) silence(); },
    start(g, t, rate, loop = null) {
      silence();
      if (muted || !(rate > 0) || !Number.isFinite(t)) return false;
      const c = context();
      const buffer = c && bufferOf(c, g.pcm);
      if (!c || !buffer) return false;
      const span = loop && loop.to - loop.from > 0.005 ? { from: loop.from, to: loop.to } : null;
      setVolume(g.volume);
      song = { g, buffer, rate, loop: span };
      nextAt = c.currentTime + LEAD;
      addLap(c, span && (t < span.from || t >= span.to) ? span.from : t, span ? span.to : Infinity);
      fill(c);
      seenAt = -1;
      return true;
    },
    stop: silence,
    now() {
      if (!song || !ac) return null;
      if (ac.state !== 'running' && !waking) { silence(); return null; }
      const at = ac.currentTime;
      const w = wall();
      if (at !== seenAt) { seenAt = at; seenWall = w; stalledAt = -1; }
      else if (w - seenWall > STALL_MS) { stalledAt = at; waking = false; silence(); return null; }
      fill(ac);
      const here = lapTime(laps, at - Math.min(LAG_MAX, ac.outputLatency || ac.baseLatency || 0), song.rate);
      if (!here) return null;
      // 出力の遅れの値は途中で変わる。同じ周の中では、時刻を戻さない
      if (heard && heard.lap === here.lap && here.t < heard.t) here.t = heard.t;
      heard = here;
      while (laps[0] !== here.lap) laps.shift();
      return here.t;
    },
    scrub(g, t) {
      if (muted || song || !Number.isFinite(t)) return;
      const c = context();
      const buffer = c && bufferOf(c, g.pcm);
      if (!c || !buffer) return;
      silence();
      const s = lapSound(t, t + KEY_SNAP, g.offset, g.pcm.length / AUDIO_RATE);
      if (!s) return;
      setVolume(g.volume);
      piece(c, buffer, c.currentTime + s.delay, s.skip, s.dur, 1);
    },
    volume: setVolume,
    dispose() {
      silence();
      stayUp?.();
      stayUp = null;
      made = null;
      const c = ac;
      ac = null; out = null; broken = true;
      if (c && c.state !== 'closed') void Promise.resolve(c.close()).catch(() => undefined);
    },
  };
}
