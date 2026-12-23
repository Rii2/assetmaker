// 「自分の声を覚える」の進め方（画面の無い部分）: あ・い・う・え・お・静かに を 1 つずつ録り、声が小さければやり直し、見本を作って、
// 5 つを聞き分けられるかを確かめる。仕様は docs/assetmaker/pro-ui-spec.md §5.2。待つ・録る・見せるは、呼ぶ側（ui-live-voice.ts）が渡す。
import { BUILTIN_PROFILES, createVowelStream, makeProfile, speechSpans } from '../voice/index.ts';
import type { MouthShape, ProfileTakes, VowelProfile } from '../voice/index.ts';

export const LEARN = [
  { key: 'a', say: 'あ' }, { key: 'i', say: 'い' }, { key: 'u', say: 'う' }, { key: 'e', say: 'え' }, { key: 'o', say: 'お' }, { key: 'silence', say: '静かに' },
] as const;
const VOWELS = ['a', 'i', 'u', 'e', 'o'] as const;
/** 1 つごとの、前の間と、録る長さ（秒）。 */
export const LEARN_GAP = 1; export const LEARN_TAKE = 1.5;
/** 1 つを録り直す回数の上限と、1 つに要る声の長さ・「静かに」に入ってよい声の長さ（秒）。 */
const TRIES = 3; const NEED = 0.45; const HUSH = 0.3;

/** 自分の声の見本を先に、標準の見本も一緒に（ほかの人が話した時は、標準の方が合う）。null = 標準だけ。 */
export const profilesFor = (p: VowelProfile | null): VowelProfile[] | null => (p ? [p, ...BUILTIN_PROFILES] : null);

/** 声の入っている長さ（秒）。 */
export const voicedSeconds = (take: Float32Array, rate: number): number => speechSpans(take, rate, { gap: 0.02, pad: 0 }).reduce((s, x) => s + x.to - x.from, 0);

/**
 * その見本で、5 つの声をそれぞれ聞き分けられるか（あ・い・う・え・お の順）。マイクと同じ聞き方（20 ミリ秒ずつ・1 人の声を続けて聞く）で確かめる。
 * 1 つごとに、前に静けさをはさむ: 聞く側は、始めの静かな所で雑音の大きさを決める。録った声は「あーー」の途中から始まるので、そのまま聞かせると、声を雑音とみなしてしまう。
 */
export function vowelMarks(takes: ProfileTakes, rate: number, p: VowelProfile): boolean[] {
  const stream = createVowelStream({ profiles: profilesFor(p)! }); const size = Math.max(1, Math.round(rate / 50)); const hush = new Float32Array(Math.round(rate * 0.4));
  const listen = (x: Float32Array, hear?: (s: MouthShape) => void): void => { for (let i = 0; i < x.length; i += size) { stream.push(x.subarray(i, i + size), rate); hear?.(stream.now.shape); } };
  return VOWELS.map((v) => {
    let hit = 0; let all = 0; listen(hush); listen(takes[v], (s) => { if (s !== 'n') { all++; if (s === v) hit++; } });
    return all > 0 && hit / all >= 0.6;
  });
}

/** 今どこか。say = 言ってもらう物・ready = 間（次を見せて待つ）・take = 録っている間。again = 同じ物をもう一度の時の、理由。 */
export interface LearnStep { index: number; say: string; phase: 'ready' | 'take'; again: string | null }
export interface Learned { profile: VowelProfile; marks: boolean[] }

/** 6 つを順に録って、見本を作る。文字列 = 作れなかった理由と、次の手。中止は、take か wait が投げた物をそのまま投げる。 */
export async function learnVoice(d: { rate: number; take(seconds: number): Promise<Float32Array>; wait(seconds: number): Promise<void>; show(s: LearnStep): void }): Promise<Learned | string> {
  const got: Partial<Record<(typeof LEARN)[number]['key'], Float32Array>> = {};
  for (const [index, { key, say }] of LEARN.entries()) {
    let again: string | null = null;
    for (let n = 1; ; n++) {
      d.show({ index, say, phase: 'ready', again }); await d.wait(LEARN_GAP);
      d.show({ index, say, phase: 'take', again });
      const x = await d.take(LEARN_TAKE); const voice = voicedSeconds(x, d.rate);
      if (key === 'silence') {
        if (voice <= HUSH) { got.silence = x; break; }
        if (n === TRIES) break; // 静かにならない部屋。静けさの見本は無しで作る
        again = '声が入りました。|もう一度、静かに';
      } else {
        if (voice >= NEED) { got[key] = x; break; }
        if (n === TRIES) return `「${say}」の声が小さくて、|覚えられませんでした。|マイクに近づくか、|Windows の設定で|マイクの音量を上げて、|もう一度押してください`;
        again = '声が小さいようです。|もう少し大きく';
      }
    }
  }
  const { a, i, u, e, o, silence } = got; const takes: ProfileTakes = { a: a!, i: i!, u: u!, e: e!, o: o!, ...(silence ? { silence } : {}) };
  const profile = makeProfile(takes, d.rate, '自分の声');
  return typeof profile === 'string' ? profile : { profile, marks: vowelMarks(takes, d.rate, profile) };
}
