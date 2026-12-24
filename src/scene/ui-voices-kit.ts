// セリフの声と口の、画面側の共通の所（④ の欄・マイクの欄・まとめて付ける窓が使う）。計算は src/ai/mouth.ts と src/voice。
import { HOW_TEXT, mouthForVoice } from '../ai/mouth.ts';
import type { MouthMade } from '../ai/mouth.ts';
import { readText } from '../ai/voice-client.ts';
import { readVoiceProfile } from '../rig/voice-prefs.ts';
import { MOUTH_OPTIONS, mouthFromText, speechSpans, toMono } from '../voice/index.ts';
import type { MouthOptions, Phone } from '../voice/types.ts';
import { cutOf, removeSound, setCutDuration, setLineVoice } from './edit.ts';
import { encodeWav } from './mix.ts';
import type { Pcm } from './mix.ts';
import { AUDIO_RATE, CUT_MAX, SCENE_MAX_SECONDS, SceneError } from './types.ts';
import type { Line, MouthKey, SceneProject, SoundAsset } from './types.ts';

export const lineOf = (p: SceneProject, cutId: string, id: string): Line | undefined => cutOf(p, cutId)?.lines.find((l) => l.id === id);
export const mouthOptionsOf = (p: SceneProject): MouthOptions => p.lips ?? MOUTH_OPTIONS;

// ---- 口 --------------------------------------------------------------------------------------

/** 画面を 1 回描かせてから続ける（この後の計算は、長い声だと 1〜2 秒、画面を止める）。裏のタブでも止まらない。 */
export const painted = (): Promise<void> => new Promise((done) => { requestAnimationFrame(() => setTimeout(done)); setTimeout(done, 120); });

/** その口を、どうやって作ったか（この画面を開いている間だけ覚える。元に戻しても合う）。 */
const HOW = new WeakMap<readonly MouthKey[], MouthMade['how']>();

/**
 * 声 → 口。文があれば読みに合わせる（engine = 読みを聞ける声のエンジンがいる）。中止は SceneError の cancelled。quiet = 声が聞こえなかった（口は閉じたまま）。
 * セリフは CUT_MAX 秒までなので、その先の音は聞かない（10 分の録音だと、画面が 5 秒止まる）。
 */
export async function makeMouth(p: SceneProject, v: { pcm: Pcm; text: string; phones?: readonly Phone[]; timed?: boolean }, o: { signal: AbortSignal; engine: boolean }): Promise<MouthMade & { quiet: boolean }> {
  await painted();
  const { signal } = o; const pcm = toMono((v.pcm.length > CUT_MAX * AUDIO_RATE ? slicePcm(v.pcm, 0, CUT_MAX) : v.pcm).channels);
  try {
    const r = await mouthForVoice({ pcm, rate: AUDIO_RATE, text: v.text, phones: v.phones, timed: v.timed },
      { options: mouthOptionsOf(p), profile: readVoiceProfile(), signal, ...(o.engine ? { read: (t: string) => readText(t, { signal }) } : {}) });
    HOW.set(r.mouth, r.how);
    return { ...r, quiet: !r.mouth.some((k) => k.tag === 'open') && !speechSpans(pcm, AUDIO_RATE).length };
  } catch (e) {
    if (signal.aborted) throw new SceneError('cancelled', '中止しました');
    throw e;
  }
}
/** 声の無いセリフの口（文の長さに合わせる）。 */
export const mouthOfText = (p: SceneProject, l: Line): MouthKey[] => mouthFromText(l.text, l.duration, mouthOptionsOf(p));
/** 作品に入れた口（整えると別の並びになる）にも、作り方を覚える。 */
export function rememberHow(l: Line | undefined, how: MouthMade['how']): void { if (l && !l.mouthByHand) HOW.set(l.mouth, how); }
/** 口の作り方の 1 行。 */
export function howText(p: SceneProject, l: Line): string {
  if (l.mouthByHand) return '手で直した口です';
  if (!l.soundId) return '声がまだ無いので、文の長さに合わせた口です';
  const how = HOW.get(l.mouth);
  if (how) return HOW_TEXT[how];
  return mouthOptionsOf(p).shapes && l.mouth.some((k) => k.tag === 'open' && !k.shape) ? '開きと閉じだけの口です。作り直すと、あいうえおの形が付きます' : '前に作った口です';
}

// ---- 声 --------------------------------------------------------------------------------------

/** 声がカットの終わりをはみ出すなら、カットを伸ばす。 */
export function growCut(q: SceneProject, cutId: string, id: string): SceneProject {
  const c = cutOf(q, cutId); const l = lineOf(q, cutId, id);
  if (!c || !l) return q;
  const end = l.start + l.duration;
  return end > c.duration ? setCutDuration(q, cutId, Math.ceil((end + 0.2) * q.fps) / q.fps) : q;
}
/**
 * 声をセリフに付けて、要ればカットを伸ばす。音がいっぱいで付けられなければ p のまま。
 * 入れ替えた前の録音は、ほかで使っていなければ外す（残すと、録り直すたびに同じ名前の音が溜まる。元に戻せば戻る）。
 */
export function putVoice(p: SceneProject, cutId: string, id: string, v: Parameters<typeof setLineVoice>[3]): SceneProject {
  const old = lineOf(p, cutId, id)?.soundId; const q = setLineVoice(p, cutId, id, v);
  if (q === p) return p;
  const used = !old || q.music.some((m) => m.soundId === old) || q.cuts.some((c) => [...c.lines, ...c.sounds].some((x) => x.soundId === old));
  return growCut(used ? q : removeSound(q, old), cutId, id);
}
/** この長さ（秒）の声を付けると、手で直した口が消えるか（残すかどうかの決まりは setLineVoice の物）。 */
export const losesHand = (p: SceneProject, cutId: string, id: string, seconds: number): boolean =>
  lineOf(p, cutId, id)?.mouthByHand === true && lineOf(setLineVoice(p, cutId, id, { mime: 'audio/wav', bytes: new Uint8Array(0), duration: seconds, mouth: [] }), cutId, id)?.mouthByHand !== true;
/** 声がカットの終わりに収まっていない（カットは、もう伸ばせない長さ）。はみ出した分は、次のカットの上でも鳴る。 */
export const spills = (p: SceneProject, cutId: string, id: string): boolean => {
  const c = cutOf(p, cutId); const l = lineOf(p, cutId, id); const s = l?.soundId ? p.sounds.find((x) => x.id === l.soundId) : null;
  return !!c && !!l && !!s && l.start + s.duration > c.duration + 0.05;
};
/** 声を付けた後の、重なりの知らせ（n = 付ける前より増えた分。増えていなければ空）。 */
export const lapsText = (n: number): string => (n > 0 ? `声が長くて、次のセリフに重なった所が ${n} か所あります。タイムラインでずらせます` : '');
export const TOO_LONG = `1 つのカットは ${CUT_MAX} 秒・全部で ${SCENE_MAX_SECONDS / 60} 分まで`;
/** 読めなかった音のファイルの訳と、次に何をするか。 */
export const soundTrouble = (e: SceneError): string => `${e.message}。${e.code === 'too_large' ? '短く分けてから、もう一度選んでください' : 'WAV・MP3・M4A・OGG・FLAC を選んでください'}`;
export const TOO_MANY_SOUNDS = '音はこれ以上入りません。「作品と素材」の「音」で、使っていない音を消してください';

/** from〜to 秒を切り出す。 */
export const slicePcm = (x: Pcm, from: number, to: number): Pcm => {
  const a = Math.max(0, Math.round(from * AUDIO_RATE)); const b = Math.min(x.length, Math.round(to * AUDIO_RATE));
  return { channels: x.channels.map((c) => c.slice(a, b)), length: Math.max(0, b - a) };
};
/** 1 本の声を WAV に（1 本だけの音は、左右に同じ物を入れる）。 */
export const wavOf = (x: Pcm): Uint8Array => encodeWav([[x.channels[0], x.channels[1] ?? x.channels[0]]]);
/** WAV のファイルか（種類の名前は当てにならないので、頭の印を見る）。 */
export const isWav = (s: Pick<SoundAsset, 'bytes'>): boolean => { const t = (i: number): string => String.fromCharCode(...s.bytes.subarray(i, i + 4)); return t(0) === 'RIFF' && t(8) === 'WAVE'; };
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob); const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 作品に入れる前の音を聞く。1 つだけ鳴り、同じ物をもう一度押すと止まる。 */
export interface Listener { toggle(key: string, x: Pcm): void; stop(): void; close(): void; readonly playing: string | null }
export function createListener(changed: () => void): Listener {
  let ac: AudioContext | null = null; let node: AudioBufferSourceNode | null = null; let playing: string | null = null;
  const stop = (): void => {
    const was = node; node = null;
    if (was) { was.onended = null; try { was.stop(); } catch { /* 鳴り終わっている */ } }
    if (playing !== null) { playing = null; changed(); }
  };
  return {
    get playing() { return playing; },
    toggle(key, x) {
      const same = playing === key; stop();
      if (same || !x.length) return;
      ac ??= new AudioContext(); void ac.resume();
      const b = ac.createBuffer(x.channels.length, x.length, AUDIO_RATE);
      x.channels.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
      const s = ac.createBufferSource(); s.buffer = b; s.connect(ac.destination); s.onended = stop;
      s.start(); node = s; playing = key; changed();
    },
    stop,
    close() { stop(); void ac?.close().catch(() => { /* もう閉じている */ }); ac = null; },
  };
}
