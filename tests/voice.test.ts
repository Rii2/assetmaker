// Run with: node --experimental-strip-types --no-warnings tests/voice.test.ts
// 声の分析（docs/assetmaker/pro-contract.md §2.1）の試験: 標準の見本の正解率・声の有無・開き具合・台本の無い声の口・しゃべっている所・速さ・音の下ごしらえ。
// 声は tests/voice-synth.ts が計算で作る（男・女・高い声）。本物の声での数字は、ここでは見ない（録音は repo に入れない）。
import { BUILTIN_PROFILES, mouthFromVoice, profileFromUnknown, speechSpans, toMono } from '../src/voice/index.ts';
import { RATE, createResampler, decibel, loudness, resample, rmsOf } from '../src/voice/dsp.ts';
import type { MouthKey, MouthOptions } from '../src/voice/types.ts';
import { SPEAKERS, STRANGERS, V5, rng, say, speak } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const pct = (a: number, b: number): string => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
/** 時刻 t の口。 */
const at = (keys: readonly MouthKey[], t: number): MouthKey => { let i = 0; while (i + 1 < keys.length && keys[i + 1].t <= t + 1e-6) i++; return keys[i]; };
const shapes = (keys: readonly MouthKey[]): string => keys.map((k) => k.shape).join('');
const FINE: Partial<MouthOptions> = { fps: 60, hold: 1, lead: 0 }; // 間引きの影響をほとんど受けない、細かいコマ
function shuffled(r: () => number): string[] { const a: string[] = [...V5]; for (let i = 4; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---- 標準の見本 ------------------------------------------------------------------------------------

check('標準の見本は 3 本（男・女・高い声）・5 母音 × 12・ばらつきは正の数', BUILTIN_PROFILES.length === 3 && same(BUILTIN_PROFILES.map((p) => p.name), ['男の声', '女の声', '高い声']) && BUILTIN_PROFILES.every((p) => p.builtin && p.version === 1 && p.noise === 0 && p.mean.length === 5 && p.mean.every((m) => m.length === 12 && m.every(Number.isFinite)) && p.spread.length === 12 && p.spread.every((s) => s > 0)));
check('標準の見本は、保存した物を読む検査をそのまま通る', BUILTIN_PROFILES.every((p) => same(profileFromUnknown(JSON.parse(JSON.stringify(p))), p)));
for (const drift of [0.04, 0.08]) {
  const cells: string[] = []; let low = 1; let hit = 0; let all = 0;
  for (const who of SPEAKERS) {
    const n = new Map<string, [number, number]>(V5.map((v) => [v, [0, 0]]));
    for (let s = 0; s < 6; s++) {
      const r = rng(900 + s); const y = say(shuffled(r).map((v) => [v, 0.18 + r() * 0.12] as const), who, { seed: 50 + s, drift }); const keys = mouthFromVoice(y.pcm, y.rate, FINE);
      for (const p of y.phones) for (let t = p.t + p.d * 0.2; t <= p.t + p.d * 0.8; t += 0.01) { const c = n.get(p.p)!; c[1]++; if (at(keys, t).shape === p.p) c[0]++; }
    }
    for (const [a, b] of n.values()) { low = Math.min(low, a / b); hit += a; all += b; }
    cells.push(`${who.name} ${[...n].map(([v, [a, b]]) => v + pct(a, b)).join(' ')}`);
  }
  check(`標準の見本の正解率（男・女・高い声 × 5 母音・山の位置の個人差 ±${drift * 100}%）: どの組も 90% 以上`, low >= 0.9, `合わせて ${pct(hit, all)}｜${cells.join('｜')}`);
}
// 上の声は、標準の見本と同じ表から作っている。表も作り方も違う声でも、下がり方が知れている事を固定する（下限は、作った時の値 98%・87% より少し下）
for (const [air, name, total, each] of [[0, '静か', 0.92, 0.85], [0.1, '雑音との差 20 dB', 0.8, 0.7]] as const) {
  const row = STRANGERS.map((who) => {
    let hit = 0; let all = 0;
    for (let s = 0; s < 4; s++) { const r = rng(s + 60); const y = speak(Array.from({ length: 14 }, () => [V5[Math.floor(r() * 5)], 0.14 + r() * 0.1] as const), who, { seed: s + 5, air }); const keys = mouthFromVoice(y.pcm, y.rate, FINE); for (const p of y.phones) for (let t = p.t + p.d * 0.25; t <= p.t + p.d * 0.85; t += 0.01) { all++; if (at(keys, t).shape === p.p) hit++; } }
    return hit / all;
  });
  const mean = row.reduce((s, x) => s + x, 0) / row.length; check(`標準の見本と別の表・別の作り方の声（5 人・${name}）: 合わせて ${total * 100}% 以上・どの人も ${each * 100}% 以上`, mean >= total && row.every((x) => x >= each), `合わせて ${(mean * 100).toFixed(0)}%｜${row.map((x, i) => `${STRANGERS[i].name} ${(x * 100).toFixed(0)}%`).join('・')}`);
}
{
  const bad: string[] = [];
  for (const who of SPEAKERS) for (const v of V5) { const y = say([[v, 0.6]], who, { seed: 70 }); const got = at(mouthFromVoice(y.pcm, y.rate, FINE), 0.45).shape; if (got !== v) bad.push(`${who.name}の ${v} → ${got}`); }
  check('1 つの母音だけの短い声でも当てる（比べる相手が無い時）', !bad.length, bad.join(' ／ '));
  const wrong: string[] = [];
  const twice = (x: Float32Array): Float32Array => Float32Array.from({ length: x.length * 2 }, (_, i) => (i & 1 ? ((x[i >> 1] ?? 0) + (x[(i >> 1) + 1] ?? 0)) / 2 : x[i >> 1]));
  for (const rate of [16000, 22050, 44100, 48000, 96000]) { // 試験の声は 48 kHz までしか正しく作れないので、96 kHz は 2 倍に引き延ばす
    const made = Math.min(48000, rate); const y = say(V5.map((v) => [v, 0.25] as const), SPEAKERS[1], { rate: made, seed: 3 }); const got = shapes(mouthFromVoice(rate > made ? twice(y.pcm) : y.pcm, rate)); if (got !== 'naiueon') wrong.push(`${rate}: ${got}`);
  }
  check('録音の速さが違っても同じ: 「あいうえお」→ 閉じ・a・i・u・e・o・閉じ（標準の設定）', !wrong.length, wrong.join(' ／ '));
}

// ---- 声の有無と開き具合 ----------------------------------------------------------------------------

const HZ = 48000;
const noise = (seconds: number, size: number, seed = 3): Float32Array => { const r = rng(seed); return Float32Array.from({ length: seconds * HZ }, () => (r() * 2 - 1) * size * Math.sqrt(3)); };
/** 高い所を削った雑音（部屋の低い音・換気扇）。 */
const rumble = (hz: number, size: number): Float32Array => { const x = noise(3, 0.1); const k = 1 - Math.exp((-2 * Math.PI * hz) / HZ); let a = 0; let b = 0; const y = x.map((v) => { a += (v - a) * k; b += (a - b) * k; return b; }); const g = size / rmsOf(y, 0, y.length); return y.map((v) => v * g); };
const hum = (parts: readonly number[], size: number): Float32Array => { const y = Float32Array.from({ length: 3 * HZ }, (_, i) => parts.reduce((s, g, n) => s + g * Math.sin((2 * Math.PI * 50 * (n + 1) * i) / HZ), 0)); const g = size / rmsOf(y, 0, y.length); return y.map((v) => v * g); };
{
  const air = noise(3, 0.006);
  const quiet: Record<string, Float32Array> = {
    無音: new Float32Array(2 * HZ), 直流: new Float32Array(2 * HZ).fill(0.3), 小さい雑音: noise(3, 0.002), 雑音: noise(3, 0.01), 大きい雑音: noise(3, 0.1), 部屋の低い音: rumble(300, 0.01), 換気扇: rumble(1000, 0.02),
    'うなり 50 Hz': hum([1], 0.01), 'うなり 100 Hz': hum([0, 1, 0, 0.5, 0, 0.3], 0.01), 'うなりと倍音': hum([1, 0.6, 0.4, 0.2], 0.01), 'うなりと雑音': hum([1, 0.6, 0.4, 0.2], 0.008).map((v, i) => v + air[i]),
  };
  const bad = Object.entries(quiet).filter(([, x]) => { const k = mouthFromVoice(x, HZ); return k.length !== 1 || k[0].tag !== 'closed' || speechSpans(x, HZ).length > 0; }).map(([n]) => n);
  check('声の入っていない録音では、口は閉じたまま・しゃべっている所も無い（無音・雑音・うなり 11 種）', !bad.length, bad.join('・'));
}
{
  const bad: string[] = [];
  for (const who of SPEAKERS) for (const v of V5) {
    const solid = say([[v, 1.6]], who, { rate: HZ }).pcm.slice(0.4 * HZ, 1.5 * HZ); const keys = mouthFromVoice(solid, HZ);
    if (keys[0].shape !== v || keys.filter((k) => k.tag === 'closed').length !== 1 || speechSpans(solid, HZ).length !== 1) bad.push(`${who.name} ${v}: ${shapes(keys)}`);
  }
  check('静かな所が 1 つも無い、伸ばしただけの声も、声とわかる（3 人 × 5 母音）', !bad.length, bad.join(' ／ '));
  const list = [['o', 0.15], ['N', 0.1], ['n', 0.05], ['i', 0.14], ['ch', 0.09], ['i', 0.12], ['w', 0.06], ['a', 0.2]] as const;
  const soft = say(list, SPEAKERS[1], { gain: 0.02, noise: 0.0002 }); const loud = say(list, SPEAKERS[1], { gain: 0.95, noise: 0.0002 });
  const strip = (k: readonly MouthKey[]): string => shapes(k).replace(/[^a-z]/g, '');
  check('小さい声（最大 0.02）でも、大きい声と同じ口になる', strip(mouthFromVoice(soft.pcm, soft.rate)) === strip(mouthFromVoice(loud.pcm, loud.rate)) && shapes(mouthFromVoice(soft.pcm, soft.rate)).length > 4, shapes(mouthFromVoice(soft.pcm, soft.rate)));
  const words = [['a', 0.3], ['pau', 0.5], ['i', 0.3], ['pau', 0.5], ['o', 0.3]] as const; const k = mouthFromVoice(say(words, SPEAKERS[0], { rate: HZ, noise: 0.02 }).pcm, HZ);
  check('雑音の中の声: 間では閉じて、声の所だけ開く', shapes(k) === 'naninon', shapes(k));
  // 間の雑音が声の 1/6〜1/3 もある録音（差 16〜11 dB）。床の 3 倍では声まで消え、最大の 1/4 まで下げただけでは、間でも口が動き続ける
  const wrong: string[] = [];
  for (const who of SPEAKERS) for (const size of [0.2, 0.3]) { const y = say(words, who, { rate: HZ, noise: size }); const q = mouthFromVoice(y.pcm, HZ); if (q.length !== 7 || y.phones.some((p) => (at(q, p.t + p.d / 2).tag === 'closed') !== (p.p === 'pau')) || speechSpans(y.pcm, HZ, { pad: 0 }).length !== 3) wrong.push(`${who.name} ${size}: ${shapes(q)}`); }
  check('雑音の大きい録音（声との差 16〜11 dB）でも、間では閉じて、言葉ごとに開く（3 人 × 2 段）', !wrong.length, wrong.join(' ／ '));
}
{
  // 静かな長い録音に、短い声が 1 つだけ。声が全体の 1% より短いと、「99% の点」には静けさしか出てこない
  const lonely = (seconds: number, d: number, air: number): Float32Array => { const r = rng(5); const x = Float32Array.from({ length: seconds * 24000 }, () => (r() * 2 - 1) * air); say([['a', d]], SPEAKERS[1], { lead: 0.05, noise: 0 }).pcm.forEach((v, i) => { x[seconds * 12000 + i] += v; }); return x; };
  const missed: string[] = [];
  for (const [seconds, d] of [[20, 0.3], [40, 0.3], [60, 0.3], [120, 1]] as const) for (const air of [0, 0.003]) { const x = lonely(seconds, d, air); const k = mouthFromVoice(x, 24000); const s = speechSpans(x, 24000, { pad: 0 }); const mid = seconds / 2 + 0.05; if (!/^na+n$/.test(shapes(k)) || Math.abs(k[1].t - mid) > 0.1 || s.length !== 1 || Math.abs(s[0].from - mid) > 0.05 || Math.abs(s[0].to - mid - d) > 0.08) missed.push(`${seconds} 秒の中の ${d} 秒: ${shapes(k)}・${s.length} 区間`); }
  check('静かな長い録音（20〜120 秒）の中の、短い声 1 つも拾う', !missed.length, missed.join(' ／ '));
  const r = rng(4); const x = Float32Array.from({ length: 60 * 24000 }, () => (r() * 2 - 1) * 0.0005); for (const t of [7, 21, 22, 40, 55]) for (let i = 0; i < 600; i++) x[t * 24000 + i] += (r() * 2 - 1) * 0.4 * Math.exp(-i / 100);
  check('カチッという音が 5 回だけの長い録音では、口は閉じたまま・区間も無い', shapes(mouthFromVoice(x, 24000)) === 'n' && !speechSpans(x, 24000).length);
}
{
  // 同じ「あ」を、大きい・小さい・大きい の順に言う
  const v = say([['a', 0.4], ['pau', 0.2], ['a', 0.4], ['pau', 0.2], ['a', 0.4]], SPEAKERS[1], { rate: HZ }); const x = v.pcm.slice(); const [a, , b, , c] = v.phones;
  for (let i = Math.round((b.t - 0.05) * HZ); i < (b.t + b.d + 0.05) * HZ; i++) x[i] *= 0.2;
  const keys = mouthFromVoice(x, HZ, FINE); const level = (p: { t: number; d: number }): number => at(keys, p.t + p.d / 2).level ?? 0;
  check('声が小さい所は、口も小さい（形は同じ）', level(b) < level(a) - 0.25 && level(b) >= 0.15 && level(a) > 0.75 && level(c) > 0.6 && at(keys, b.t + b.d / 2).shape === 'a', [a, b, c].map((p) => level(p)).join(' '));
}
{
  const bad: string[] = [];
  for (const who of SPEAKERS) {
    const y = say([['a', 0.16], ['m', 0.08], ['a', 0.16], ['b', 0.07], ['e', 0.16], ['m', 0.08], ['o', 0.16]], who); const keys = mouthFromVoice(y.pcm, y.rate, { lead: 0 }); const open = mouthFromVoice(y.pcm, y.rate, { lead: 0, lips: false });
    for (const p of y.phones) if (/[mb]/.test(p.p)) { let shut = false; for (let t = p.t; t < p.t + p.d; t += 0.01) if (at(keys, t).tag === 'closed') shut = true; if (!shut) bad.push(`${who.name} ${p.p}`); }
    for (const p of y.phones) if (p.p === 'm' && at(open, p.t + p.d / 2).tag === 'closed') bad.push(`${who.name}: 切っても閉じる`); // 「ば」の前は音そのものが途切れるので、切っても閉じることがある
  }
  check('台本が無くても、こもった音（ま・ば行）で閉じる・切れば閉じない', !bad.length, bad.join(' ／ '));
  const y = say(V5.flatMap((v) => [['k', 0.06], [v, 0.14]] as const), SPEAKERS[1]); const keys = mouthFromVoice(y.pcm, y.rate, { shapes: false });
  check('開け閉めだけにもできる（形も開き具合も付かない）', keys.length > 3 && keys.every((k) => same(Object.keys(k), ['t', 'tag'])) && keys[keys.length - 1].tag === 'closed', `${keys.length} 個`);
}

// ---- しゃべっている所 ------------------------------------------------------------------------------

{
  const words = [['a', 0.4], ['pau', 0.2], ['i', 0.4], ['pau', 0.8], ['u', 0.5], ['pau', 0.5], ['e', 0.3], ['pau', 1.2], ['o', 0.6]] as const;
  const y = say(words, SPEAKERS[1], { rate: HZ, lead: 0.5 }); const [a, , i, , u, , e, , o] = y.phones; const D = y.duration;
  const near = (got: readonly { from: number; to: number }[], want: readonly (readonly [number, number])[], tol = 0.03): boolean => got.length === want.length && got.every((s, k) => Math.abs(s.from - want[k][0]) <= tol && Math.abs(s.to - want[k][1]) <= tol);
  const text = (s: readonly { from: number; to: number }[]): string => s.map((x) => `${x.from.toFixed(2)}〜${x.to.toFixed(2)}`).join(' ');
  const till = (p: { t: number; d: number }): number => p.t + p.d; const std = speechSpans(y.pcm, HZ);
  check('0.35 秒より長い静けさで切り、前後に 0.08 秒を足す', near(std, [[a.t - 0.08, till(i) + 0.08], [u.t - 0.08, till(u) + 0.08], [e.t - 0.08, till(e) + 0.08], [o.t - 0.08, till(o) + 0.08]]), text(std));
  const tight = speechSpans(y.pcm, HZ, { gap: 0.1, pad: 0 }); check('gap・pad を変えられる', near(tight, [a, i, u, e, o].map((p) => [p.t, till(p)] as const)), text(tight));
  const wide = speechSpans(y.pcm, HZ, { gap: 0.1, pad: 5 }); check('足した分が、となりの区間や声の外へ掛からない', wide.length === 5 && wide[0].from === 0 && Math.abs(wide[4].to - D) < 1e-9 && wide.every((s, k) => s.to > s.from && (k === 0 || s.from >= wide[k - 1].to - 1e-9)), text(wide));
  const three = speechSpans(y.pcm, HZ, { most: 3, pad: 0 }); check('数の上限: 間の短い所からつなぐ', near(three, [[a.t, till(i)], [u.t, till(e)], [o.t, till(o)]]), text(three));
  check('数の上限 1 なら、全部で 1 つ', near(speechSpans(y.pcm, HZ, { most: 1, pad: 0 }), [[a.t, till(o)]]));
  const tick = new Float32Array(3 * HZ); for (let k = 0; k < 200; k++) tick[HZ + k] = 0.5 * Math.sin(k / 3); const v = say([['a', 0.4]], SPEAKERS[1], { rate: HZ, lead: 0 }).pcm; tick.set(v, 2 * HZ);
  const only = speechSpans(tick, HZ, { pad: 0 }); check('カチッという短い雑音は、しゃべっている所に数えない', only.length === 1 && Math.abs(only[0].from - 2) < 0.03, text(only));
  // 「さ」の息は 8 kHz より上が強いので、そこまで入れて聞かないと、始まりが 0.13 秒遅れる
  const hiss = SPEAKERS.map((who) => { const s = say([['s', 0.14], ['o', 0.3]], who, { rate: HZ, lead: 0.4 }); return speechSpans(s.pcm, HZ, { pad: 0 })[0].from - s.phones[0].t; });
  check('さ行で始まる声の、頭の息を切り落とさない', hiss.every((d) => Math.abs(d) <= 0.04), hiss.map((d) => `${(d * 1000).toFixed(0)} ms`).join('・'));
  check('空・使えない速さ・おかしな設定でも落ちない', !speechSpans(new Float32Array(0), HZ).length && !speechSpans(v, 0).length && !speechSpans(v, NaN).length && speechSpans(y.pcm, HZ, { gap: NaN, pad: -1, most: NaN }).length === 4);
}

// ---- 壊れた音・長い音 ------------------------------------------------------------------------------

{
  const y = say([['a', 0.3], ['i', 0.3]], SPEAKERS[1], { rate: HZ }); const x = y.pcm.slice(); x[100] = NaN; x[9000] = Infinity; x[9001] = -Infinity; const copy = x.slice();
  const keys = mouthFromVoice(x, HZ); check('数でない値が混ざっていても、口は作れる・渡した音を書き換えない', shapes(keys).includes('a') && shapes(keys).includes('i') && x.every((v, i) => Object.is(v, copy[i])), shapes(keys));
  const shut = (k: readonly MouthKey[]): boolean => k.length === 1 && k[0].tag === 'closed' && k[0].t === 0;
  check('空の音・使えない速さ（0・負・NaN・無限・高すぎる）: 閉じた印 1 つ', shut(mouthFromVoice(new Float32Array(0), HZ)) && [0, -1, NaN, Infinity, 1e9, 3].every((r) => shut(mouthFromVoice(y.pcm, r))));
  check('1 サンプルだけ・1 枠より短い音でも落ちない', shut(mouthFromVoice(new Float32Array(1), HZ)) && mouthFromVoice(y.pcm.slice(9600, 9900), HZ).length >= 1);
  const clip = say([['a', 0.3], ['i', 0.3], ['u', 0.3]], SPEAKERS[0], { rate: HZ }).pcm.map((v) => Math.max(-0.12, Math.min(0.12, v * 2))); check('割れた音（頭打ち）でも、母音の順は同じ', shapes(mouthFromVoice(clip, HZ)) === 'naiun', shapes(mouthFromVoice(clip, HZ)));
  const own = BUILTIN_PROFILES[2]; check('見本を渡せる（1 本だけなら、必ずそれで聞く）', shapes(mouthFromVoice(say(V5.map((v) => [v, 0.25] as const), SPEAKERS[2]).pcm, 24000, {}, [own])) === 'naiueon');
}
{
  const r = rng(9); const list: [string, number][] = []; let sum = 0;
  while (sum < 60) { const a = 0.05 + r() * 0.03; const b = 0.07 + r() * 0.08; list.push([['k', 's', 't', 'n', 'm', 'r', 'h', 'b'][Math.floor(r() * 8)], a], [V5[Math.floor(r() * 5)], b]); sum += a + b; if (r() < 0.06) { list.push(['pau', 0.3]); sum += 0.3; } }
  const y = say(list, SPEAKERS[1], { rate: HZ }); const from = performance.now(); const keys = mouthFromVoice(y.pcm, HZ); const ms = performance.now() - from;
  check('60 秒の声の mouthFromVoice は 3 秒以内', y.duration >= 60 && ms <= 3000, `${ms.toFixed(0)} ms・${keys.length} 個`);
}

// ---- 音の下ごしらえ --------------------------------------------------------------------------------

{
  const a = Float32Array.from([1, 0.5, -1]); const b = Float32Array.from([0, 0.5, 1, 0.5]);
  check('toMono: 平均・短い方は無音とみなす', same([...toMono([a, b])], [0.5, 0.5, 0, 0.25]) && same([...a], [1, 0.5, -1]));
  check('toMono: 1 本ならそのまま・0 本なら空', toMono([a]) === a && toMono([]).length === 0);
  const sine = (hz: number, rate: number, seconds = 0.5): Float32Array => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
  const gain = (hz: number, rate: number): number => { const y = resample(sine(hz, rate), rate); return 20 * Math.log10(rmsOf(y, 1600, y.length - 1600) / Math.SQRT1_2 + 1e-9); };
  const pass = [44100, 48000, 96000, 8000].flatMap((rate) => [200, 1000, 3000].map((hz) => gain(hz, rate))); const stop = [44100, 48000, 96000].flatMap((rate) => [9000, 12000, 15000, 20000].map((hz) => gain(hz, rate)));
  check('16 kHz への変換: 声の所（3 kHz まで）は変えない', pass.every((d) => Math.abs(d) < 0.1), `ずれ ${Math.max(...pass.map(Math.abs)).toFixed(3)} dB`);
  check('16 kHz への変換: 8 kHz より上は落とす（折り返して声に混ざらない）', stop.every((d) => d < -45), `いちばん残る所 ${Math.max(...stop).toFixed(1)} dB`);
  // 録音の速さのまま測ると、雑音は 48 kHz で 5 dB・96 kHz で 8 dB 大きく出て、しゃべっている所や、見本の「静かな時の大きさ」がずれる
  const gaps = [22050, 44100, 48000, 96000].map((rate) => { const r = rng(6); const y = Float32Array.from({ length: rate }, () => (r() * 2 - 1) * 0.1); const a = loudness(y, rate); const b = loudness(resample(y, rate)); let d = 0; for (let k = 5; k < 95; k++) d += (decibel(a[k]) - decibel(b[k])) / 90; return d; });
  check('大きさは、どの速さの録音でも 8 kHz までの音で測る（16 kHz にした時との差 0.5 dB 以内）', gaps.every((d) => Math.abs(d) < 0.5), gaps.map((d) => d.toFixed(2)).join('・'));
  const x = noise(0.3, 0.2); const whole = resample(x, HZ); const r = createResampler(HZ); const parts: number[] = []; const cut = rng(8);
  for (let i = 0; i < x.length;) { const n = 1 + Math.floor(cut() * 700); parts.push(...r.push(x.subarray(i, i + n))); i += n; } parts.push(...r.end());
  check('16 kHz への変換: 少しずつ渡しても、まとめて渡した時と同じ', parts.length === whole.length && parts.every((v, i) => Math.abs(v - whole[i]) < 1e-6) && Math.abs(whole.length - (x.length * RATE) / HZ) <= 1, `${whole.length} サンプル`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
