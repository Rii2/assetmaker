// Run with: node --experimental-strip-types --no-warnings tests/voice-live.test.ts
// マイクの音から今の口を聞く所（createVowelStream）と、自分の声の見本を作る所（makeProfile・profileFromUnknown）の試験（docs/assetmaker/pro-contract.md §2.1）。
// 声は tests/voice-synth.ts が計算で作る。マイクは使わない（波形を少しずつ渡して、マイクのまねをする）。
import { BUILTIN_PROFILES, alignReading, createVowelStream, makeProfile, mouthFromVoice, profileFromUnknown } from '../src/voice/index.ts';
import type { ProfileTakes, VowelProfile, VowelStream } from '../src/voice/types.ts';
import { SPEAKERS, STRANGERS, V5, rng, say, speak, type Said, type Speaker } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const HZ = 48000;
interface Heard { t: number; shape: string; level: number }
/** 波形を block サンプルずつ渡して、そのたびの口を並べる。 */
function listen(x: Float32Array, rate = HZ, block = 128, s: VowelStream = createVowelStream()): Heard[] {
  const out: Heard[] = [];
  for (let i = 0; i < x.length; i += block) { s.push(x.subarray(i, i + block), rate); out.push({ t: (i + block) / rate, shape: s.now.shape, level: s.now.level }); }
  return out;
}
const at = (h: readonly Heard[], t: number): Heard => h[Math.max(0, Math.min(h.length - 1, Math.floor(t / (h[1].t - h[0].t)) - 1))];
const middle = (v: readonly number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1];
const noise = (seconds: number, size: number, seed = 3): Float32Array => { const r = rng(seed); return Float32Array.from({ length: seconds * HZ }, () => (r() * 2 - 1) * size * Math.sqrt(3)); };
const join = (...list: Float32Array[]): Float32Array => { const out = new Float32Array(list.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of list) { out.set(x, i); i += x.length; } return out; };
const LAG = 0.035; // 今の口は、直近 64 ms の音から決めるので、少し遅れて付いてくる（秒）
/** 母音の真ん中 6 割で、形が合っている割合。 */
function score(y: Said, s: VowelStream = createVowelStream()): number {
  const h = listen(y.pcm, y.rate, 128, s); let hit = 0; let all = 0;
  for (const p of y.phones) if (/^[aiueo]$/.test(p.p)) for (let t = p.t + p.d * 0.2; t <= p.t + p.d * 0.8; t += 0.01) { all++; if (at(h, t + LAG).shape === p.p) hit++; }
  return hit / all;
}
const chatter = (seed: number, count: number): [string, number][] => { const r = rng(seed); return Array.from({ length: count }, () => [V5[Math.floor(r() * 5)], 0.18 + r() * 0.1]); };

// ---- 今の口 ----------------------------------------------------------------------------------------

{
  const s = createVowelStream(); check('始めは閉じている・大きさは 0', same(s.now, { shape: 'n', level: 0 }) && s.loudness === 0);
  const got = SPEAKERS.map((who) => [0, 1, 2].reduce((sum, seed) => sum + score(say(chatter(seed + 5, 12), who, { rate: HZ, seed, lead: 0.4 })) / 3, 0));
  check('マイクのまね: 母音の正解率 90% 以上（男・女・高い声・見本は聞きながら選ぶ）', got.every((x) => x >= 0.9), got.map((x, i) => `${SPEAKERS[i].name} ${(x * 100).toFixed(1)}%`).join('・'));
  const soft = SPEAKERS.map((who) => score(say(chatter(7, 12), who, { rate: HZ, seed: 2, lead: 0.4, gain: 0.05 }))); check('小さい声（最大 0.05）でも 90% 以上', soft.every((x) => x >= 0.9), soft.map((x) => `${(x * 100).toFixed(0)}%`).join('・'));
  // 話し声では、弱い母音は大きい母音の半分より小さい。小さく録れるマイク（自動の音量は切ってある）で、そこだけ閉じたままにならない
  const weak = SPEAKERS.map((who) => { const y = say(chatter(7, 12), who, { rate: HZ, seed: 2, lead: 0.4, gain: 0.03 }); const x = y.pcm.slice(); y.phones.forEach((p, i) => { if (i % 3 === 1) for (let k = Math.round(p.t * HZ); k < (p.t + p.d) * HZ; k++) x[k] *= 0.4; }); const h = listen(x); let open = 0; let all = 0; for (const p of y.phones) for (let t = p.t + p.d * 0.3; t <= p.t + p.d * 0.8; t += 0.01) { all++; if (at(h, t + LAG).shape !== 'n') open++; } return open / all; });
  check('小さく録れるマイク（最大 0.03）で、弱い母音（0.4 倍の大きさ）でも開く: 85% 以上', weak.every((x) => x >= 0.85), weak.map((x) => `${(x * 100).toFixed(0)}%`).join('・'));
  // 表も作り方も違う声（標準の見本を作った表と別）。声の癖に寄るまでの 2 秒ほどは低いので、2 回目に話した所で測る
  const other = STRANGERS.map((who) => [0, 1].reduce((sum, seed) => { const y = speak(chatter(seed + 60, 12), who, { rate: HZ, seed }); const s = createVowelStream(); listen(y.pcm, HZ, 480, s); return sum + score(y, s) / 2; }, 0));
  check('標準の見本と別の表・別の作り方の声（5 人）: しゃべり続ければ、合わせて 80% 以上', other.reduce((a, b) => a + b, 0) / 5 >= 0.8, other.map((x, i) => `${STRANGERS[i].name} ${(x * 100).toFixed(0)}%`).join('・'));
}
{
  const open: number[] = []; const turn: number[] = []; const shut: number[] = [];
  for (const who of SPEAKERS) for (let seed = 0; seed < 5; seed++) {
    const r = rng(seed + 30); const a = V5[Math.floor(r() * 5)]; let b: (typeof V5)[number] = a; while (b === a) b = V5[Math.floor(r() * 5)];
    const y = say([[a, 0.3], [b, 0.3], ['pau', 0.4], [b, 0.3], [a, 0.3]], who, { rate: HZ, seed, lead: 0.5 }); const h = listen(y.pcm, HZ, 48); const [p, q, , u, v] = y.phones;
    const first = (t: number, ok: (x: Heard) => boolean): number => { const f = h.find((x) => x.t >= t && ok(x)); return f ? (f.t - t) * 1000 : Infinity; };
    open.push(first(p.t, (x) => x.shape !== 'n'), first(u.t, (x) => x.shape !== 'n')); turn.push(first(q.t, (x) => x.shape === b), first(v.t, (x) => x.shape === a)); shut.push(first(q.t + q.d, (x) => x.shape === 'n'), first(v.t + v.d, (x) => x.shape === 'n'));
  }
  const text = (v: readonly number[]): string => `真ん中 ${middle(v).toFixed(0)}・最大 ${Math.max(...v).toFixed(0)} ms`;
  check('遅れ: 声が出てから 60 ms 以内に開き、止んでから 80 ms 以内に閉じる', Math.max(...open) <= 60 && Math.max(...shut) <= 80, `開く ${text(open)}／閉じる ${text(shut)}`);
  check('遅れ: 母音が変わってから 120 ms 以内に、形が変わる', Math.max(...turn) <= 120, text(turn));
}
{
  const hum = Float32Array.from({ length: 3 * HZ }, (_, i) => 0.02 * (Math.sin((2 * Math.PI * 50 * i) / HZ) + 0.5 * Math.sin((2 * Math.PI * 100 * i) / HZ)));
  const cases: Record<string, Float32Array> = { 無音: new Float32Array(2 * HZ), 小さい雑音: noise(3, 0.002), 雑音: noise(3, 0.01), 大きい雑音: noise(3, 0.05), うなり: hum, '静かな所の後の雑音（扇風機をつけた）': join(new Float32Array(HZ), noise(3, 0.01, 9)) };
  const bad = Object.entries(cases).filter(([, x]) => listen(x).some((h) => h.shape !== 'n')).map(([n]) => n); check('声の無い音では、一度も口を開けない（6 種）', !bad.length, bad.join('・'));
  // 途中から鳴り出したうなり・笛（大きさが揺れない）は、1 秒ほどで声ではないとわかる。その上の声は聞こえる
  const drone = (hz: number, size: number): Float32Array => Float32Array.from({ length: 6 * HZ }, (_, i) => size * Math.sin((2 * Math.PI * hz * i) / HZ)); const word = say([['a', 0.4], ['pau', 0.4], ['o', 0.4]], SPEAKERS[1], { rate: HZ, lead: 0 }); const stuck: string[] = [];
  for (const [name, hz, size] of [['うなり', 100, 0.014], ['笛', 1000, 0.05]] as const) { const x = join(new Float32Array(HZ), drone(hz, size)); const plain = listen(x); word.pcm.forEach((v, i) => { x[4 * HZ + i] += v * 1.5; }); const both = listen(x); const [a, p, b] = word.phones.map((q) => at(both, 4 + q.t + q.d * 0.6 + LAG).shape); if (plain.some((h) => h.t > 2.3 && h.shape !== 'n') || p !== 'n' || a !== 'a' || b === 'n') stuck.push(`${name}: ${plain.filter((h) => h.shape !== 'n').at(-1)?.t.toFixed(2)} 秒まで・声 ${a}${p}${b}`); }
  check('途中から鳴り出したうなりや笛で、開きっぱなしにならない（その上の声では開く）', !stuck.length, stuck.join(' ／ '));
  const long = say([['a', 5]], SPEAKERS[1], { rate: HZ, lead: 0.4 }); const h = listen(long.pcm).filter((x) => x.t > 0.5 && x.t < 5.3); check('5 秒伸ばした「あ」の間、開いたまま形も変わらない', h.every((x) => x.shape === 'a'), `${h.filter((x) => x.shape !== 'a').length} / ${h.length}`);
  const y = say([['a', 0.25], ['m', 0.09], ['a', 0.25], ['m', 0.09], ['o', 0.25]], SPEAKERS[1], { rate: HZ, lead: 0.4 }); const m = listen(y.pcm); const closed = y.phones.filter((p) => p.p === 'm').map((p) => m.some((x) => x.t > p.t && x.t < p.t + p.d + 0.05 && x.shape === 'n'));
  check('こもった音（ま行）で閉じる', closed.every(Boolean), closed.join(' '));
  const loud = say([['a', 0.5], ['pau', 0.3], ['a', 0.5]], SPEAKERS[1], { rate: HZ, lead: 0.4 }); const x = loud.pcm.slice(); for (let i = Math.round((loud.phones[2].t - 0.05) * HZ); i < x.length; i++) x[i] *= 0.15;
  const l = listen(x); const big = at(l, loud.phones[0].t + 0.35).level; const small = at(l, loud.phones[2].t + 0.35).level; check('開き具合は 0〜1 で、声の大きさに付いていく', big > 0.8 && small < big - 0.25 && small >= 0.15 && l.every((q) => q.level >= 0 && q.level <= 1), `${big.toFixed(2)} → ${small.toFixed(2)}`);
}
{
  const y = say([['k', 0.06], ['a', 0.2], ['i', 0.2], ['m', 0.08], ['o', 0.2], ['pau', 0.3], ['e', 0.2]], SPEAKERS[1], { rate: HZ, lead: 0.4 }); const copy = y.pcm.slice();
  const a = createVowelStream(); const b = createVowelStream(); const r = rng(2); let i = 0; let wrong = 0; let n = 0;
  while (i < y.pcm.length) { const e = Math.min(y.pcm.length, i + 1 + Math.floor(r() * 3000)); a.push(y.pcm.subarray(i, e), HZ); for (let q = i; q < e; q += 128) b.push(y.pcm.subarray(q, Math.min(e, q + 128)), HZ); i = e; n++; if (!same(a.now, b.now) || a.loudness !== b.loudness) wrong++; }
  check('何サンプルずつ渡しても同じ・渡した音を書き換えない', wrong === 0 && y.pcm.every((v, k) => v === copy[k]), `${n} 回`);
  const s = createVowelStream(); listen(y.pcm.subarray(0, Math.round(0.6 * HZ)), HZ, 128, s); const now = s.now; const shape = now.shape; now.shape = 'n'; now.level = 9;
  check('now は写し（書き換えても中は変わらない）・声のある所では開いて、大きさも出る', shape === 'a' && s.now.shape === 'a' && s.now.level <= 1 && s.loudness > 0.01 && s.loudness <= 1, `${shape} ${s.loudness.toFixed(3)}`);
  s.reset(); check('reset で、閉じた口と大きさ 0 へ戻る・続けて使える', same(s.now, { shape: 'n', level: 0 }) && s.loudness === 0 && score(y, s) > 0.8);
  const w = createVowelStream(); w.push(new Float32Array(0), HZ); for (const bad of [0, -1, NaN, Infinity, 1e9]) w.push(y.pcm.subarray(0, 4000), bad); check('空・使えない速さは、何も起きない', same(w.now, { shape: 'n', level: 0 }) && w.loudness === 0);
  const x = y.pcm.slice(); for (let k = 0; k < x.length; k += 997) x[k] = k % 2 ? NaN : Infinity; const h = listen(x); check('数でない値が混ざっても、口も大きさも壊れない', h.every((q) => Number.isFinite(q.level) && /^[aiueon]$/.test(q.shape)) && h.some((q) => q.shape !== 'n'));
  const c = createVowelStream(); listen(y.pcm, HZ, 128, c); const other = say(chatter(3, 6), SPEAKERS[1], { rate: 16000, lead: 0.4 }); check('途中で速さが変わっても続く（マイクを替えた）', score(other, c) > 0.8, `${(score(other, c) * 100).toFixed(0)}%`);
  const long = say(chatter(1, 60), SPEAKERS[1], { rate: HZ, lead: 0.4 }); const from = performance.now(); listen(long.pcm); const spent = performance.now() - from;
  check('声より速く処理できる', spent < long.duration * 1000, `声 1 秒あたり ${(spent / long.duration).toFixed(1)} ms`);
}

// ---- 自分の声の見本 --------------------------------------------------------------------------------

const QUIET = noise(1, 0.001, 5);
/** 「あ・い・う・え・お」を 1 つずつ伸ばした声。seed が同じなら、同じ人（山の位置の癖が同じ）。 */
function takesOf(who: Speaker, o: { drift?: number; seed?: number; seconds?: number } = {}): ProfileTakes {
  const one = (v: string): Float32Array => say([[v, o.seconds ?? 1]], who, { rate: HZ, seed: o.seed ?? 4, drift: o.drift ?? 0.05, noise: 0.002 }).pcm;
  return { a: one('a'), i: one('i'), u: one('u'), e: one('e'), o: one('o'), silence: QUIET };
}
const made = (v: VowelProfile | string): VowelProfile => { if (typeof v === 'string') throw new Error(v); return v; };
{
  // 静かな時の大きさは、声の側と同じ「8 kHz まで」で数える。48 kHz の白い雑音 0.001 のうち、入るのは 1/3（0.001 × √(8/24)）
  const still = 0.001 * Math.sqrt(8000 / (HZ / 2));
  const takes = takesOf(SPEAKERS[1]); const before = takes.a.slice(); const p = makeProfile(takes, HZ, '  わたしの声\n '); const ok = typeof p !== 'string';
  check('伸ばした声 5 つと静かな所 → 自分の声の見本', ok && p.version === 1 && !p.builtin && p.name === 'わたしの声' && p.mean.length === 5 && p.mean.every((m) => m.length === 12 && m.every(Number.isFinite)) && p.spread.length === 12 && p.spread.every((s) => s > 0) && Math.abs(p.noise - still) < still * 0.15, ok ? `静かな時の大きさ ${p.noise}` : String(p));
  check('渡した声を書き換えない', takes.a.every((v, i) => v === before[i]));
  check('作った見本は、保存した物を読む検査をそのまま通る', same(profileFromUnknown(JSON.parse(JSON.stringify(p))), p));
  const names = ['', '   ', 'あ'.repeat(60), 'a\u0000b'].map((n) => made(makeProfile(takes, HZ, n)).name); check('名前: 空なら「自分の声」・40 字まで・制御の字は落とす', same(names, ['自分の声', '自分の声', 'あ'.repeat(40), 'ab']), names.map((n) => n.length).join(' '));
  const { silence: _none, ...bare } = takes; check('静かな所が無くても作れる（その場で決める = 0）', made(makeProfile(bare, HZ, 'x')).noise === 0);
}
{
  // 母音の作り方が標準から外れた声。標準の見本では聞き違える母音が、自分の見本を足すと直る
  const odd: readonly Speaker[] = [
    { name: '唇を丸める「う」', f0: 130, scale: 1, gap: 1000, vowels: { a: [720, 1200, 2500, 3500], i: [290, 2200, 2950, 3550], u: [320, 850, 2300, 3400], e: [430, 1950, 2550, 3500], o: [520, 850, 2400, 3400] } },
    { name: '前寄りの「あ」', f0: 210, scale: 1, gap: 1150, vowels: { a: [820, 1850, 2900, 4100], i: [340, 2700, 3300, 4200], u: [380, 1400, 2700, 4000], e: [560, 2350, 3000, 4150], o: [520, 1050, 2850, 4000] } },
    { name: '口をあまり動かさない', f0: 110, scale: 1, gap: 1000, vowels: { a: [560, 1350, 2500, 3500], i: [350, 1850, 2600, 3500], u: [380, 1500, 2400, 3450], e: [440, 1700, 2500, 3500], o: [450, 1200, 2450, 3450] } },
    { name: '低い声', f0: 90, scale: 0.86, gap: 1000, vowels: SPEAKERS[0].vowels },
  ];
  const row = odd.map((who) => {
    const own = made(makeProfile(takesOf(who, { seed: 2, drift: 0.03 }), HZ, 'x')); const y = say(chatter(42, 16), who, { rate: HZ, seed: 2, drift: 0.03, lead: 0.3 });
    const hit = (profiles?: readonly VowelProfile[]): number => { const keys = mouthFromVoice(y.pcm, HZ, { fps: 60, hold: 1, lead: 0 }, profiles); let ok = 0; let all = 0; for (const p of y.phones) for (let t = p.t + p.d * 0.2; t <= p.t + p.d * 0.8; t += 0.01) { let i = 0; while (i + 1 < keys.length && keys[i + 1].t <= t + 1e-6) i++; all++; if (keys[i].shape === p.p) ok++; } return ok / all; };
    return { name: who.name, plain: hit(), mine: hit([own, ...BUILTIN_PROFILES]) };
  });
  check('癖の強い声 4 人: 標準の見本では聞き違える母音が、自分の見本を足すと直る（97% 以上）', row.every((x) => x.mine >= 0.97) && row.filter((x) => x.mine > x.plain + 0.05).length >= 3, row.map((x) => `${x.name} ${(x.plain * 100).toFixed(0)}→${(x.mine * 100).toFixed(0)}%`).join('・'));
  const who = SPEAKERS[0]; const own = made(makeProfile(takesOf(who), HZ, 'x')); const y = say(chatter(4, 12), who, { rate: HZ, seed: 4, drift: 0.05, lead: 0.4 }); const s = createVowelStream({ profiles: [own, ...BUILTIN_PROFILES] });
  check('自分の見本を、マイクの聞き取りにも使える', score(y, s) >= 0.9); s.setProfiles(null); s.reset(); check('見本を外せば、標準に戻る', score(y, s) >= 0.9); s.setProfiles([own]); s.reset(); check('後から見本を渡せる・空の並びは標準とみなす', score(y, s) >= 0.9 && (s.setProfiles([]), s.reset(), score(y, s) >= 0.9));
  const list = [['k', 0.06], ['a', 0.15], ['m', 0.07], ['i', 0.15], ['o', 0.15]] as const; const t = say(list, who, { rate: HZ, seed: 4, drift: 0.05 }); const got = alignReading(list.map((x) => x[0]), t.pcm, HZ, [own, ...BUILTIN_PROFILES]);
  check('自分の見本を、読みの割り当てにも使える', got.every((p, i) => Math.abs(p.t - t.phones[i].t) < 0.04), got.map((p, i) => `${p.p}${((p.t - t.phones[i].t) * 1000).toFixed(0)}`).join(' '));
}
{
  // 較正した時と話す時で、まわりの静けさが違う（うるさい所で較正した・後から換気扇をつけた）。床は今の音から決めるので、見本の静けさに引きずられない
  const own = made(makeProfile(takesOf(SPEAKERS[1]), HZ, 'x')); const bad: string[] = [];
  for (const still of [0, 0.0002, 0.005, 0.02]) for (const air of [0.0004, 0.06, 0.12]) {
    const y = say([['a', 0.3], ['pau', 0.5], ['i', 0.3], ['pau', 0.5], ['o', 0.3]], SPEAKERS[1], { rate: HZ, seed: 4, noise: air, lead: 0.4 }); const profiles = [{ ...own, noise: still }, ...BUILTIN_PROFILES];
    const keys = mouthFromVoice(y.pcm, HZ, { fps: 60, hold: 1, lead: 0 }, profiles); const h = listen(y.pcm, HZ, 128, createVowelStream({ profiles }));
    for (const p of y.phones) { const t = p.t + p.d / 2; const want = p.p === 'pau' ? 'n' : p.p; const got = [[...keys].reverse().find((k) => k.t <= t)?.shape, at(h, t + LAG).shape]; if (got.some((x) => x !== want)) bad.push(`見本 ${still}・まわり ${air}・${want}: ${got.join('/')}`); }
  }
  check('見本を録った時と、まわりの静けさが違っても、間で閉じて母音で開く（録音とマイク・12 通り）', !bad.length, bad.join(' ／ '));
}
{
  const takes = takesOf(SPEAKERS[1]); const why = (o: Partial<Record<keyof ProfileTakes, unknown>>, rate = HZ): string => { const p = makeProfile({ ...takes, ...o } as ProfileTakes, rate, 'x'); return typeof p === 'string' ? p : '（作れてしまった）'; };
  const silent = why({ u: new Float32Array(HZ) }); check('声が入っていない: どの母音かと、次の手を言う', silent.includes('「う」') && silent.includes('録り直して'), silent);
  check('雑音だけ・短すぎる・渡していない物も、その母音を言う', why({ e: noise(1, 0.02) }).includes('「え」') && why({ i: takes.i.slice(0.4 * HZ, 0.55 * HZ) }).includes('「い」') && why({ a: undefined }).includes('「あ」') && why({ o: [1, 2, 3] }).includes('「お」'));
  const twin = why({ o: say([['a', 1]], SPEAKERS[1], { rate: HZ, seed: 4, drift: 0.05, noise: 0.002 }).pcm }); check('2 つの母音がほとんど同じ声: どの 2 つかを言う', twin.includes('「あ」') && twin.includes('「お」') && twin.includes('録り直して'), twin);
  check('使えない速さ: 理由を言う', [0, NaN, 1000, 1e9].every((r) => why({}, r).includes('サンプリング周波数')), why({}, 0));
}
{
  const good = BUILTIN_PROFILES[0]; const j = (o: object): unknown => ({ ...JSON.parse(JSON.stringify(good)), ...o }); const row = good.mean[0];
  const bad = [null, undefined, 5, 'x', [], {}, j({ version: 2 }), j({ mean: good.mean.slice(1) }), j({ mean: [...good.mean.slice(1), row.slice(1)] }), j({ mean: [...good.mean.slice(1), [...row.slice(1), '1']] }), j({ mean: [...good.mean.slice(1), [...row.slice(1), 1e6]] }), j({ mean: [...good.mean.slice(1), [...row.slice(1), null]] }), j({ mean: 'x' }), j({ spread: good.spread.slice(1) }), j({ spread: [...good.spread.slice(1), 0] }), j({ spread: [...good.spread.slice(1), -1] }), j({ spread: [...good.spread.slice(1), NaN] }), j({ spread: undefined })];
  const passed = bad.map((v, i) => [i, profileFromUnknown(v)] as const).filter(([, v]) => v !== null).map(([i]) => i); check(`壊れた見本 ${bad.length} 種は読まない`, !passed.length, passed.join(' '));
  check('静かな時の大きさがおかしければ 0・名前が無ければ「自分の声」', [-1, 2, NaN, '0.1', undefined].every((noise) => profileFromUnknown(j({ noise }))?.noise === 0) && profileFromUnknown(j({ name: 7 }))?.name === '自分の声' && profileFromUnknown(j({ builtin: 'yes' }))?.builtin === false);
  const read = profileFromUnknown(j({ evil: 'x' })); check('余計な項目は持ち込まない・元の列とは別の写し', !!read && same(Object.keys(read), ['version', 'name', 'builtin', 'mean', 'spread', 'noise']) && read.mean[0] !== good.mean[0]);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
