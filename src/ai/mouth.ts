// 声と文から口を作る入口（docs/assetmaker/pro-ui-spec.md §1.4）。10 アニメも 11 動画も、必ずここを通る。
// 計算は src/voice/ の物を使い、ここは「どの道で作るか」を決めるだけ。DOM を使わない・自分では外へ送らない（読みは呼ぶ側の read に聞く）。
//
// 道は上から順に試す:
//   1. 時刻つきの音素 … 声の長さと合っていれば、そのまま当てる（phones）
//   2. 時刻の無い音素（時刻が声と合わない物もここ）… 並びだけを声の音に当てる（reading）
//   3. 文 → read で読みにして、2 と同じ（reading）
//   4. 声の音だけ（sound）
import { BUILTIN_PROFILES, cleanMouthOptions, mouthFromPhones, mouthFromReading, mouthFromVoice, speechSpans } from '../voice/index.ts';
import type { MouthKey, MouthOptions, Phone, Reading, VowelProfile } from '../voice/types.ts';

export interface MouthInput {
  pcm: Float32Array;
  rate: number;
  text?: string;
  phones?: readonly Phone[];
  timed?: boolean;
}
export interface MouthMade { mouth: MouthKey[]; how: 'phones' | 'reading' | 'sound' }
export interface MouthHow {
  options: MouthOptions;
  profile?: VowelProfile | null;
  read?(text: string): Promise<Reading>;
  signal?: AbortSignal;
}

/** どの道で作ったか。画面にそのまま出る文。 */
export const HOW_TEXT: Record<MouthMade['how'], string> = {
  phones: '声のエンジンの読みどおり',
  reading: '文の読みを、声の音に合わせました',
  sound: '声の音だけから作りました',
};

/** 時刻つきの音素の終わりが、声の長さからこの割合以上ずれていたら、時刻は使わない（速さを変えた・声を差し替えた）。 */
const DRIFT = 0.15;
/** 読みの音の数がこれを外れたら、文と声が合っていないとみる（間は数えない）。 */
const MOST_PER_SECOND = 25; // 声の長さ 1 秒あたり
const LEAST_PER_SECOND = 1; // 声の在る所 1 秒あたり

const isPhone = (p: unknown): p is string => typeof p === 'string' && p !== '';
/** 音が 1 つでもある（間だけの並びは、読みが無いのと同じ）。 */
const speaks = (reading: Reading): boolean => reading.some((p) => p !== 'pau');

/** しゃべっている所の長さの合計（秒）。 */
function voicedSeconds(pcm: Float32Array, rate: number): number {
  return speechSpans(pcm, rate, { gap: 0.02, pad: 0 }).reduce((s, x) => s + (x.to - x.from), 0);
}

/** 読みの音の数が、この声に見合っているか。 */
function fits(reading: Reading, duration: number, voiced: number): boolean {
  const n = reading.reduce((s, p) => s + (p === 'pau' ? 0 : 1), 0);
  return n <= MOST_PER_SECOND * duration && n >= LEAST_PER_SECOND * voiced;
}

/** 時刻が声の長さに合っているか。 */
function onTime(phones: readonly Phone[], duration: number): boolean {
  let end = 0;
  for (const x of phones) if (Number.isFinite(x.t + x.d)) end = Math.max(end, x.t + x.d);
  return Math.abs(end - duration) < DRIFT * duration;
}

/** 読みを聞く。失敗は空（次の道へ）。中止だけは投げる（read が中止を見ていなくても、すぐに返る）。 */
async function ask(read: NonNullable<MouthHow['read']>, text: string, signal: AbortSignal | undefined): Promise<Reading> {
  let off = (): void => {};
  try {
    const got = read(text);
    const stopped = new Promise<never>((_, reject) => {
      if (!signal) return;
      const stop = (): void => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      off = () => signal.removeEventListener('abort', stop);
      if (signal.aborted) stop();
    });
    const reading = await Promise.race([got, stopped]);
    return Array.isArray(reading) ? reading.filter(isPhone) : [];
  } catch {
    return [];
  } finally {
    off();
    signal?.throwIfAborted();
  }
}

/** 一度も開かない口は、閉じの印 1 つにする。 */
function made(mouth: MouthKey[], how: MouthMade['how']): MouthMade {
  return { mouth: mouth.some((k) => k.tag === 'open') ? mouth : [{ t: 0, tag: 'closed' }], how };
}

/** 声（と、分かれば音素や文）から口の印を作る。声が聞こえなければ、閉じの印 1 つ。中止（signal）の時だけ投げる。 */
export async function mouthForVoice(v: MouthInput, o: MouthHow): Promise<MouthMade> {
  o.signal?.throwIfAborted();
  const { pcm, rate } = v;
  const options = cleanMouthOptions(o.options);
  const duration = rate > 0 && Number.isFinite(rate) ? pcm.length / rate : 0;
  const voiced = voicedSeconds(pcm, rate);
  if (!(voiced > 0)) return made([], 'sound');
  const profiles = o.profile ? [o.profile, ...BUILTIN_PROFILES] : undefined;

  const phones = (v.phones ?? []).filter((x) => x && isPhone(x.p));
  let reading: Reading = phones.map((x) => x.p);
  if (speaks(reading)) {
    if (v.timed && onTime(phones, duration)) return made(mouthFromPhones(phones, duration, options), 'phones');
  } else {
    const text = v.text?.trim();
    reading = text && o.read ? await ask(o.read.bind(o), text, o.signal) : [];
  }
  if (speaks(reading) && fits(reading, duration, voiced)) {
    return made(mouthFromReading(reading, pcm, rate, options, profiles), 'reading');
  }
  return made(mouthFromVoice(pcm, rate, options, profiles), 'sound');
}
