// Run with: node --experimental-strip-types --no-warnings tests/voice-align.test.ts
// 読みの割り当て（docs/assetmaker/pro-contract.md §2.1 の alignReading）と、台本のある声の口（mouthFromReading）の試験。
// 声は tests/voice-synth.ts が計算で作る。作った時の時刻が分かっているので、当てた時刻のずれを直接測れる。
import { alignReading, mouthFromReading } from '../src/voice/index.ts';
import type { MouthKey, Phone } from '../src/voice/types.ts';
import { SPEAKERS, V5, rng, say, type Said, type Speaker } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const names = (list: readonly (readonly [string, number])[]): string[] => list.map((x) => x[0]);
const shapes = (keys: readonly MouthKey[]): string => keys.map((k) => k.shape).join('');
const at = (keys: readonly MouthKey[], t: number): MouthKey => { let i = 0; while (i + 1 < keys.length && keys[i + 1].t <= t + 1e-6) i++; return keys[i]; };
const isVowel = (p: string): boolean => /^[aiueo]$/i.test(p);
/** 数・順が読みと同じ・時刻は昇順で重ならず・声の長さの中。だめな所を返す。 */
function broken(phones: readonly Phone[], reading: readonly string[], duration: number): string | null {
  if (!same(phones.map((x) => x.p), reading)) return '数か順が違う';
  for (const [i, x] of phones.entries()) {
    if (!(x.t >= -1e-9 && x.d >= 0 && x.t + x.d <= duration + 1e-9)) return `${i} 番目 ${x.p} が声の長さの外`;
    if (i && x.t < phones[i - 1].t + phones[i - 1].d - 1e-9) return `${i} 番目 ${x.p} が前の音と重なる`;
  }
  return null;
}
/** 声の長さ（秒）。作る時の長さは、サンプルの数に丸める前の値なので使わない。 */
const seconds = (y: Said): number => y.pcm.length / y.rate;
const middle = (v: readonly number[], q = 0.5): number => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))];
/** 音の始まりのずれ（ミリ秒）。頭の音の始まりも入れる。 */
const errors = (y: Said, got: readonly Phone[]): number[] => got.map((x, i) => Math.abs(x.t - y.phones[i].t) * 1000);
const ms = (v: readonly number[]): string => `真ん中 ${middle(v).toFixed(1)} ms・9 割 ${middle(v, 0.9).toFixed(1)} ms（${v.length} か所）`;

// ---- 境目のずれ ------------------------------------------------------------------------------------

{
  const all: number[] = []; const each: string[] = [];
  for (const who of SPEAKERS) {
    const own: number[] = [];
    for (let s = 0; s < 8; s++) { const r = rng(s + 40); const list = [...V5].sort(() => r() - 0.5).map((v) => [v, 0.1 + r() * 0.15] as const); const y = say(list, who, { seed: s + 10 }); own.push(...errors(y, alignReading(names(list), y.pcm, y.rate))); }
    all.push(...own); each.push(`${who.name} ${middle(own).toFixed(1)}`);
  }
  check('5 母音の並び: 境目の誤差の真ん中の値が 30 ms 以下', middle(all) <= 30 && middle(all, 0.9) <= 45, `${ms(all)}・${each.join('・')}`);
}
const CONSONANTS = ['k', 's', 't', 'n', 'm', 'r', 'h', 'b', 'sh', 'w', 'g', 'ch', 'p', 'y'];
/** 子音と母音を交互に並べた、でたらめな言葉。 */
function babble(seed: number, count: number, speed = 1): [string, number][] {
  const r = rng(seed); const out: [string, number][] = [];
  for (let i = 0; i < count; i++) out.push([CONSONANTS[Math.floor(r() * CONSONANTS.length)], (0.05 + r() * 0.05) * speed], [V5[Math.floor(r() * 5)], (0.08 + r() * 0.08) * speed]);
  return out;
}
{
  const all: number[] = []; const each: string[] = [];
  for (const speed of [0.7, 1, 1.6]) { const own: number[] = []; for (const who of SPEAKERS) for (let s = 0; s < 5; s++) { const list = babble(s + 300, 9, speed); const y = say(list, who, { seed: s + 20 }); own.push(...errors(y, alignReading(names(list), y.pcm, y.rate))); } all.push(...own); each.push(`速さ ${(1 / speed).toFixed(1)} 倍 ${middle(own).toFixed(1)}`); }
  check('子音の入った言葉（早口・ふつう・ゆっくり）: 真ん中の値が 30 ms 以下', middle(all) <= 30 && middle(all, 0.9) <= 45, `${ms(all)}・${each.join('・')}`);
}
{
  const bad: string[] = []; let n = 0; let longest = 0;
  for (const who of SPEAKERS) for (let s = 0; s < 8; s++) {
    const list = babble(s + 500, 9, [0.6, 1, 1.6, 2.4][s % 4]); const y = say(list, who, { seed: s + 60 }); const got = alignReading(names(list), y.pcm, y.rate); const why = broken(got, names(list), seconds(y)); if (why) bad.push(why);
    for (const x of got) { n++; if (isVowel(x.p) ? x.d < 0.0399 : x.d < 0.0199 || x.d > 0.1501) bad.push(`${who.name} ${x.p} ${(x.d * 1000).toFixed(0)} ms`); if (!isVowel(x.p)) longest = Math.max(longest, x.d); }
  }
  check('音の長さ: 母音は 40 ms 以上・子音は 20〜150 ms（ゆっくり 2.4 倍に伸ばした声でも）', !bad.length, bad.length ? bad.slice(0, 5).join(' ／ ') : `${n} 個・いちばん長い子音 ${(longest * 1000).toFixed(0)} ms`);
}

// ---- 静けさと間 ------------------------------------------------------------------------------------

{
  const list = [['a', 0.2], ['k', 0.07], ['i', 0.2]] as const; const y = say(list, SPEAKERS[1], { lead: 0.8 }); const got = alignReading(names(list), y.pcm, y.rate);
  check('頭と終わりの長い静けさは飛ばす', Math.abs(got[0].t - 0.8) < 0.03 && Math.abs(got[2].t + got[2].d - (y.duration - 0.8)) < 0.04, got.map((x) => `${x.p}@${x.t.toFixed(2)}`).join(' '));
  const pause = [['a', 0.2], ['pau', 0.4], ['o', 0.2], ['pau', 0.25], ['e', 0.2]] as const; const p = say(pause, SPEAKERS[0]); const g = alignReading(names(pause), p.pcm, p.rate);
  check('間（pau）は、声の無い所に当たる', g.every((x, i) => Math.abs(x.t - p.phones[i].t) < 0.035), g.map((x) => `${x.p}@${x.t.toFixed(2)}+${x.d.toFixed(2)}`).join(' '));
  const none = alignReading(['a', 'o', 'e'], p.pcm, p.rate);
  check('読みに間が書いていなくても、静けさの所を音で埋めない（すき間が空く）', Math.abs(none[1].t - p.phones[2].t) < 0.04 && none[0].t + none[0].d < p.phones[1].t + 0.1 && Math.abs(none[2].t - p.phones[4].t) < 0.04, none.map((x) => `${x.p}@${x.t.toFixed(2)}+${x.d.toFixed(2)}`).join(' '));
  const written = alignReading(['a', 'pau', 'o'], say([['a', 0.2], ['o', 0.2]], SPEAKERS[1]).pcm, 24000); // 間が書いてあるのに、続けて読んだ声
  check('書いてある間を詰めて読んだ声では、間がほとんど消える', written[1].d <= 0.05 && written[0].d > 0.12 && written[2].d > 0.12, written.map((x) => `${x.p} ${(x.d * 1000).toFixed(0)}`).join(' '));
  const small = [['k', 0.06], ['a', 0.12], ['cl', 0.12], ['t', 0.05], ['a', 0.12], ['N', 0.12]] as const; const q = say(small, SPEAKERS[1]); const h = alignReading(names(small), q.pcm, q.rate);
  check('っ と ん も当たる（かったん）', errors(q, h).every((e) => e < 45), h.map((x, i) => `${x.p}${(errors(q, h)[i]).toFixed(0)}`).join(' '));
}

{
  // 読みに書いていない長い間。後ろの言葉の頭の音が、間の手前へ引き寄せられない（2 秒を超える間・25 秒を超える間・ほとんど静かな録音）。書いてある間も同じ
  const head = [['k', 0.07], ['o', 0.14], ['n', 0.05], ['i', 0.14], ['ch', 0.09], ['i', 0.14], ['w', 0.06], ['a', 0.2]] as const; const HZ = 24000; const bad: string[] = []; const loose: string[] = [];
  for (const [q, tail] of ([[['a', 0.16], ['n', 0.05], ['o', 0.2]], [['k', 0.07], ['a', 0.14], ['s', 0.09], ['a', 0.2]], [['h', 0.07], ['a', 0.14], ['i', 0.2]]] as const).entries()) for (const gap of [0.5, 2.5, 6, 30, 60]) {
    if (gap > 6 && q) continue; // 長い物は 1 つで足りる
    const who = SPEAKERS[q]; const a = say(head, who, { noise: 0 }); const b = say(tail, who, { noise: 0 }); const from = a.pcm.length + gap * HZ; const r = rng(2); const x = Float32Array.from({ length: from + b.pcm.length }, () => (r() * 2 - 1) * 0.0005);
    a.pcm.forEach((v, i) => { x[i] += v; }); b.pcm.forEach((v, i) => { x[from + i] += v; }); const truth = [...a.phones, ...b.phones.map((p) => ({ ...p, t: p.t + from / HZ }))];
    const plain = [...names(head), ...names(tail)]; const written = [...names(head), 'pau', ...names(tail)];
    for (const reading of [plain, written]) { const got = alignReading(reading, x, HZ).filter((p) => p.p !== 'pau'); const worst = Math.max(...got.map((p, i) => Math.abs(p.t - truth[i].t) * 1000)); if (worst > 45) bad.push(`${gap} 秒${reading === written ? '（書いてある）' : ''} ${worst.toFixed(0)} ms`); }
    const keys = mouthFromReading(plain, x, HZ); const quiet = a.duration + 0.1; if (keys.some((k) => k.tag === 'open' && k.t > quiet && k.t < from / HZ - 0.1) || at(keys, quiet).tag !== 'closed') loose.push(`${gap} 秒`);
  }
  check('読みに書いていない長い間（0.5〜60 秒）をはさんでも、どの音も 45 ms 以内に当たる', !bad.length, bad.join('・')); check('その長い間は、口が閉じたまま', !loose.length, loose.join('・'));
}
{
  // 歌や叫びの、とても長く伸ばした母音 1 つ。契約は母音の最短だけを決めている（上限は無い）ので、伸ばしている間は開いたまま・次の言葉の頭もずれない
  const bad: string[] = [];
  for (const d of [6, 12, 20]) for (const list of [[['k', 0.07], ['a', d]], [['k', 0.07], ['a', d], ['s', 0.09], ['a', 0.2]]] as [string, number][][]) {
    const y = say(list, SPEAKERS[1], { noise: 0.0005 }); const got = alignReading(names(list), y.pcm, y.rate); const worst = Math.max(...got.map((p, i) => Math.abs(p.t - y.phones[i].t) * 1000));
    const keys = mouthFromReading(names(list), y.pcm, y.rate); const v = y.phones[1]; if (worst > 45 || keys.some((k) => k.tag !== 'open' && k.t > v.t + 0.15 && k.t < v.t + v.d - 0.15)) bad.push(`${d} 秒・${list.length} 音 ${worst.toFixed(0)} ms`);
  }
  check('とても長く伸ばした母音（6〜20 秒）でも、途中で閉じない・次の音も 45 ms 以内', !bad.length, bad.join(' ／ '));
}

// ---- 声と合わない読み・壊れた物 ---------------------------------------------------------------------

{
  const r = rng(77); const all = [...CONSONANTS, ...V5, ...V5, ...V5, 'N', 'cl', 'pau', 'U', 'I', 'my', 'ky', 'ts', 'j', 'xx']; const bad: string[] = [];
  const voices = Array.from({ length: 12 }, (_, s) => say(babble(s + 700, 2 + (s % 6)), SPEAKERS[s % 3], { seed: s, rate: 16000 }));
  for (let q = 0; q < 200; q++) { const y = voices[q % voices.length]; const reading = Array.from({ length: Math.floor(r() * 40) }, () => all[Math.floor(r() * all.length)]); const why = broken(alignReading(reading, y.pcm, y.rate), reading, seconds(y)); if (why) bad.push(`${q}: ${why}`); }
  check('声と合わないでたらめな読み 200 本でも、数・順・昇順・長さの中が崩れない', !bad.length, bad.slice(0, 3).join(' ／ '));
  const y = say([['k', 0.06], ['a', 0.15], ['i', 0.15]], SPEAKERS[1]); const many = Array.from({ length: 300 }, (_, i) => (i % 2 ? 'a' : 'k'));
  check('声より長すぎる読みでも、声の長さに収まる', broken(alignReading(many, y.pcm, y.rate), many, seconds(y)) === null);
  const short = y.pcm.slice(4000, 4500); check('とても短い声（0.02 秒）でも落ちない', broken(alignReading(['k', 'a'], short, y.rate), ['k', 'a'], short.length / y.rate) === null);
  const still = alignReading(['k', 'a', 'i'], new Float32Array(24000), 24000); check('声が聞こえない音では、長さの割合で並べる（口は閉じたまま）', broken(still, ['k', 'a', 'i'], 1) === null && still[2].t + still[2].d > 0.99 && shapes(mouthFromReading(['k', 'a', 'i'], new Float32Array(24000), 24000)) === 'n');
  check('読みか声が空・使えない速さ: 空', [alignReading([], y.pcm, y.rate), alignReading(['a'], new Float32Array(0), 24000), alignReading(['a'], y.pcm, 0), alignReading(['a'], y.pcm, NaN)].every((p) => p.length === 0) && shapes(mouthFromReading(['a'], y.pcm, 0)) === 'n');
  const reading = Object.freeze(['k', 'a', '', 5, 'i']) as unknown as string[]; const x = y.pcm.slice(); x[500] = NaN; const copy = x.slice(); const got = alignReading(reading, x, y.rate);
  check('空の音素・文字でない物は飛ばす・渡した物を書き換えない', same(got.map((p) => p.p), ['k', 'a', 'i']) && x.every((v, i) => Object.is(v, copy[i])) && got.every((p) => Number.isFinite(p.t) && Number.isFinite(p.d)));
  const odd = ['constructor', 'a', 'toString', 'i', '__proto__', 'hasOwnProperty']; check('表に無い名前（どの物にも元から付いている constructor なども）で落ちない', broken(alignReading(odd, y.pcm, y.rate), odd, seconds(y)) === null && broken(alignReading(odd, new Float32Array(9600), 24000), odd, 0.4) === null && mouthFromReading(odd, y.pcm, y.rate).length > 1);
  check('同じ声と読みなら、いつも同じ答え', same(alignReading(['k', 'a', 'i'], y.pcm, y.rate), alignReading(['k', 'a', 'i'], y.pcm, y.rate)));
}

// ---- 台本のある声の口 -------------------------------------------------------------------------------

{
  const hello = [['k', 0.06], ['o', 0.12], ['N', 0.1], ['n', 0.05], ['i', 0.12], ['ch', 0.09], ['i', 0.12], ['w', 0.06], ['a', 0.2]] as const; const bad: string[] = []; const seen = new Set<string>();
  for (const who of SPEAKERS) {
    const y = say(hello, who); const keys = mouthFromReading(names(hello), y.pcm, y.rate); const say4 = ['o', 'i', 'i', 'a']; const vowels = y.phones.filter((x) => isVowel(x.p)).map((x) => at(keys, x.t + x.d * 0.6 - 1 / 24).shape!); seen.add(shapes(keys));
    if (!same(vowels, say4) || at(keys, y.phones[2].t + 0.05 - 1 / 24).shape !== 'n' || keys[keys.length - 1].tag !== 'closed') bad.push(`${who.name} ${shapes(keys)}`);
  }
  check('「こんにちは」は お → ん で閉じる → い → い → あ → 閉じ（3 人とも）', !bad.length, bad.length ? bad.join(' ／ ') : [...seen].join(' ／ '));
}
{
  const lips = (who: Speaker, o: { hold?: number; fps?: number; lips?: boolean }): number => {
    const list = [['m', 0.06], ['a', 0.13], ['b', 0.06], ['a', 0.13], ['m', 0.06], ['o', 0.13], ['p', 0.07], ['i', 0.13], ['m', 0.06], ['e', 0.15]] as const; const y = say(list, who); const keys = mouthFromReading(names(list), y.pcm, y.rate, { lead: 0, ...o });
    return y.phones.filter((p) => { if (!/[mbp]/.test(p.p)) return false; for (let t = p.t; t < p.t + p.d; t += 0.005) if (at(keys, t).tag === 'closed') return true; return false; }).length;
  };
  const got = SPEAKERS.flatMap((who) => [{}, { hold: 1 }, { fps: 12, hold: 1 }, { fps: 30 }, { fps: 60, hold: 3 }].map((o) => lips(who, o)));
  check('「ま・ば・も・ぴ・め」の前で、必ず閉じる（3 人 × 5 通りの設定）', got.every((n) => n === 5), got.join(' '));
  check('「ま行で閉じる」を切ると、頭のほかは閉じない', SPEAKERS.every((who) => lips(who, { lips: false }) <= 1));
}
{
  const list = [['a', 0.25], ['pau', 0.2], ['a', 0.25], ['pau', 0.2], ['a', 0.25]] as const; const y = say(list, SPEAKERS[1], { rate: 48000 }); const x = y.pcm.slice(); const b = y.phones[2];
  for (let i = Math.round((b.t - 0.05) * 48000); i < (b.t + b.d + 0.05) * 48000; i++) x[i] *= 0.18;
  const keys = mouthFromReading(names(list), x, 48000, { fps: 60, hold: 1, lead: 0 }); const level = [0, 2, 4].map((i) => at(keys, y.phones[i].t + y.phones[i].d / 2).level!);
  check('開き具合は、その母音の実際の大きさ（小さい声の所は 0.6 まで小さく）', level[0] > 0.9 && level[2] > 0.9 && level[1] < 0.85 && level[1] >= 0.6 && shapes(keys) === 'nananan', level.join(' '));
  const early = mouthFromReading(names(list), x, 48000, { fps: 24, hold: 2, lead: 2 }); const plain = mouthFromReading(names(list), x, 48000, { fps: 24, hold: 2, lead: 0 });
  check('設定が効く: 2 コマ先に動かす', early.slice(1, -1).every((k, i) => Math.abs(plain[i + 1].t - k.t - 2 / 24) < 1e-9), `${early[1].t.toFixed(3)} / ${plain[1].t.toFixed(3)}`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
