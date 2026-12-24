// 声と文から口を作る入口（docs/assetmaker/pro-ui-spec.md §1.4）。10 アニメも 11 動画も、必ずここを通る。
// 計算は src/voice/ の物を使い、ここは「どの道で作るか」を決めるだけ。DOM を使わない・自分では外へ送らない（読みは呼ぶ側の read に聞く）。
// 重い計算は mouth-runner.ts を通す（長い声は働き手で。画面を止めない）。
//
// 道は上から順に試す:
//   1. 時刻つきの音素 … 声の長さと合っていれば、そのまま当てる（phones）
//   2. 時刻の無い音素（時刻が声と合わない物もここ）… 並びだけを声の音に当てる（reading）
//   3. 文 → read で読みにして、2 と同じ（reading）
//   4. 声の音だけ（sound）
// 2 と 3 は、音の数が声と合わなければ次の道へ落ちる。
import { BUILTIN_PROFILES, cleanMouthOptions, mouthFromPhones, thinMouth } from '../voice/index.ts';
import type { MouthKey, MouthOptions, Phone, Reading, VowelProfile } from '../voice/types.ts';
import { createMouthRunner, type MouthSession } from './mouth-runner.ts';

const runner = createMouthRunner();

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

/** 時刻つきの音素の終わりが、声の終わりからこの秒数以上ずれていたら、時刻は使わない（速さを変えた・声を差し替えた）。割合で見ると、長い声で口が何コマもずれる。 */
const DRIFT = 0.15;
/** 読みの音の数がこれを外れたら、声と合っていないとみる（間は数えない）。 */
const MOST_IN_TEXT = 25; // 話している所 1 秒あたり（人の早口まで）
const MOST_IN_PHONES = 50; // 同じ。声と一緒に返った音素は、速さ 2 倍なら 30 個を超えても合っている
const LEAST_PER_SECOND = 1; // 声の在る所 1 秒あたり
const EDGE = 0.2; // 話している所に足す秒（頭の「っ」や終わりの息の音は、声の在る所に数えられない）

const isPhone = (p: unknown): p is string => typeof p === 'string' && p !== '';
/** 音が 1 つでもある（間だけの並びは、読みが無いのと同じ）。 */
const speaks = (reading: Reading): boolean => reading.some((p) => p !== 'pau');

/** 声の在る所の長さの合計（voiced）と、話し始めから話し終わりまで（talk）。秒。録音の前後の静けさは、どちらにも入らない。 */
interface Heard { voiced: number; talk: number }
async function hear(work: MouthSession): Promise<Heard> {
  const spans = await work.run({ op: 'spans', o: { gap: 0.02, pad: 0 } });
  return { voiced: spans.reduce((s, x) => s + (x.to - x.from), 0), talk: spans.length ? spans[spans.length - 1].to - spans[0].from : 0 };
}

/** 読みの音の数が、この声に見合っているか（音が 1 つも無い読みは見合わない）。most = 1 秒あたりの上限。 */
function fits(reading: Reading, heard: Heard, most: number): boolean {
  const n = reading.reduce((s, p) => s + (p === 'pau' ? 0 : 1), 0);
  return n <= most * (heard.talk + EDGE) && n >= LEAST_PER_SECOND * heard.voiced;
}

/** 時刻が声の長さに合っているか（時刻が全部 0 の物は合っていない）。 */
function onTime(phones: readonly Phone[], duration: number): boolean {
  let end = 0;
  for (const x of phones) if (Number.isFinite(x.t + x.d)) end = Math.max(end, x.t + x.d);
  return end > 0 && Math.abs(end - duration) < DRIFT;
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

/** 知らせ（中止）を受け取れるように手放す（src/scene/export/run.ts の tick と同じ。setTimeout は隠れたタブで長く待たされるので使わない）。 */
const tick = (): Promise<void> => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

async function make(v: MouthInput, o: MouthHow, work: MouthSession): Promise<MouthMade> {
  const { pcm, rate } = v;
  const options = cleanMouthOptions(o.options);
  const duration = rate > 0 && Number.isFinite(rate) ? pcm.length / rate : 0;
  const heard = await hear(work);
  if (!(heard.voiced > 0)) return { mouth: thinMouth([], duration, options), how: 'sound' };
  const profiles = o.profile ? [o.profile, ...BUILTIN_PROFILES] : undefined;

  const phones = (v.phones ?? []).filter((x) => x && isPhone(x.p));
  let reading: Reading = phones.map((x) => x.p);
  if (speaks(reading) && v.timed && onTime(phones, duration)) return { mouth: mouthFromPhones(phones, duration, options), how: 'phones' };
  if (!fits(reading, heard, MOST_IN_PHONES)) {
    const text = v.text?.trim();
    reading = text && o.read ? await ask(o.read.bind(o), text, o.signal) : [];
    if (!fits(reading, heard, MOST_IN_TEXT)) return { mouth: await work.run({ op: 'voice', options, profiles }), how: 'sound' };
  }
  return { mouth: await work.run({ op: 'reading', reading, options, profiles }), how: 'reading' };
}

/**
 * 声（と、分かれば音素や文）から口の印を作る。声が聞こえなければ、閉じの印 1 つ。中止（signal）の時だけ投げる。
 * 長い声の計算は働き手でするので、中止はすぐに返る。今の場所で計算した時（短い声・Worker が使えない）は、計算の間は知らせが届かないので、
 * 作り終えた所で手放して受け取る（中止した口を返さない）。
 */
export async function mouthForVoice(v: MouthInput, o: MouthHow): Promise<MouthMade> {
  await tick(); // 今の場所で作る声が続く時（まとめて付ける）も、1 本ごとに手放して、画面を止めたままにしない
  o.signal?.throwIfAborted();
  const work = runner.open(v.pcm, v.rate, o.signal);
  try {
    const made = await make(v, o, work);
    // 2 回: 1 回だけでは、計算の間に届いていた知らせより、こちらの番が先に来ることがある
    if (o.signal) { await tick(); await tick(); o.signal.throwIfAborted(); }
    return made;
  } finally {
    work.close();
  }
}
