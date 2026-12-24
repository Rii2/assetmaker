// Run with: node --experimental-strip-types --no-warnings tests/pro-mouth-entry.test.ts
// 声と文から口を作る入口 src/ai/mouth.ts（docs/assetmaker/pro-ui-spec.md §1.4）の試験: 4 つの道・落ち方・読みの失敗・中止・口の列の形。
// 声は tests/voice-synth.ts の合成音（本物の声もエンジンも使わない）。
import { HOW_TEXT, mouthForVoice, type MouthMade } from '../src/ai/mouth.ts';
import { BUILTIN_PROFILES, makeProfile, mouthFromPhones, mouthFromReading, mouthFromVoice } from '../src/voice/index.ts';
import { MOUTH_OPTIONS } from '../src/voice/types.ts';
import type { Phone, Reading } from '../src/voice/types.ts';
import { say, SPEAKERS, type Speaker } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
// 閉じの印にも形（n）と大きさ（0）が付く: 契約 §2.1 の「印は必ず shape === 'n' ⇔ tag === 'closed'」。付けないのは shapes: false の時だけ（はじめは、いつも付いていなかった）
const closedOnly = [{ t: 0, tag: 'closed', shape: 'n', level: 0 }];

/** 口の列の形: 時刻は 0 から昇順で声の中・終わりは閉じ・形を使うなら全部に形が付いて「n ⇔ 閉じ」、使わないなら形も大きさも付かない。 */
function shaped(m: MouthMade, shapes = true, seconds = Infinity): boolean {
  const k = m.mouth;
  return k.length > 0 && k[0].t === 0 && k[k.length - 1].tag === 'closed'
    && k.every((x, i) => (i === 0 || (x.t > k[i - 1].t && x.t <= seconds))
      && (shapes ? x.level !== undefined && x.shape !== undefined && (x.shape === 'n') === (x.tag === 'closed') : x.level === undefined && x.shape === undefined));
}

const said = say([['k', 0.06], ['o', 0.16], ['N', 0.1], ['n', 0.05], ['i', 0.16], ['ch', 0.08], ['i', 0.14], ['w', 0.05], ['a', 0.2]], SPEAKERS[1]);
const { pcm, rate, duration } = said;
/** エンジンの返す形（頭と終わりの無音も pau で数える）。 */
const timedPhones: Phone[] = (() => {
  const last = said.phones[said.phones.length - 1];
  return [{ p: 'pau', t: 0, d: said.phones[0].t }, ...said.phones, { p: 'pau', t: last.t + last.d, d: duration - last.t - last.d }];
})();
const order: Reading = said.phones.map((x) => x.p);
const bare: Phone[] = order.map((p) => ({ p, t: 0, d: 0 }));
const options = { ...MOUTH_OPTIONS };
const byPhones = mouthFromPhones(timedPhones, duration, options);
const byReading = mouthFromReading(order, pcm, rate, options);
const bySound = mouthFromVoice(pcm, rate, options);

/** 同じ声を n 回つなげた長い声（1 回 1.3 秒）。 */
function longVoice(n: number): { pcm: Float32Array; phones: Phone[]; duration: number } {
  const all = new Float32Array(pcm.length * n); const one = pcm.length / rate;
  for (let i = 0; i < n; i++) all.set(pcm, pcm.length * i);
  return { pcm: all, phones: Array.from({ length: n }, (_, i) => timedPhones.map((x) => ({ p: x.p, t: x.t + one * i, d: x.d }))).flat(), duration: all.length / rate };
}

let asked: string[] = [];
const read = async (text: string): Promise<Reading> => { asked.push(text); return order; };
check('素材: 3 つの道の結果が違う（見分けが付く）', !same(byPhones, byReading) && !same(byReading, bySound) && !same(byPhones, bySound));

// ---- 4 つの道 ----------------------------------------------------------------------------------
{
  asked = [];
  const a = await mouthForVoice({ pcm, rate, phones: timedPhones, timed: true, text: 'こんにちは' }, { options, read });
  check('時刻つきの phones → そのまま（phones）・read は呼ばない', a.how === 'phones' && same(a.mouth, byPhones) && asked.length === 0 && shaped(a));
  const b = await mouthForVoice({ pcm, rate, phones: bare, timed: false, text: 'こんにちは' }, { options, read });
  check('時刻の無い phones → 声に当てる（reading）・read は呼ばない', b.how === 'reading' && same(b.mouth, byReading) && asked.length === 0 && shaped(b));
  const c = await mouthForVoice({ pcm, rate, text: '  こんにちは ' }, { options, read });
  check('文 → read の読みを声に当てる（reading）・前後の空白は落とす', c.how === 'reading' && same(c.mouth, byReading) && same(asked, ['こんにちは']) && shaped(c));
  const d = await mouthForVoice({ pcm, rate }, { options });
  check('声だけ（sound）', d.how === 'sound' && same(d.mouth, bySound) && shaped(d));
  const e = await mouthForVoice({ pcm, rate, text: 'こんにちは' }, { options });
  check('文があっても read が無ければ sound', e.how === 'sound' && same(e.mouth, bySound));
  asked = [];
  const f = await mouthForVoice({ pcm, rate, text: '   ', phones: [] }, { options, read });
  check('空の文・空の phones → sound・read は呼ばない', f.how === 'sound' && asked.length === 0);
  const g = await mouthForVoice({ pcm, rate, phones: [{ p: 'pau', t: 0, d: duration }], timed: true, text: 'こんにちは' }, { options, read });
  check('間だけの phones は読みが無いのと同じ → 文から読む', g.how === 'reading' && same(g.mouth, byReading) && asked.length === 1);
}

// ---- 時刻が声の長さと合わない ------------------------------------------------------------------
{
  const end = duration; // timedPhones の終わり = 声の長さ
  const scaled = (k: number): Phone[] => timedPhones.map((x) => ({ p: x.p, t: x.t * k, d: x.d * k }));
  const near = await mouthForVoice({ pcm, rate, phones: scaled(0.9), timed: true }, { options });
  check('ずれが 0.15 秒より小さければ時刻を使う', near.how === 'phones' && same(near.mouth, mouthFromPhones(scaled(0.9), end, options)), `${(duration * 0.1).toFixed(2)} 秒`);
  const readingWithPause = mouthFromReading(timedPhones.map((x) => x.p), pcm, rate, options);
  for (const k of [0.8, 1.25, 2]) {
    const far = await mouthForVoice({ pcm, rate, phones: scaled(k), timed: true }, { options });
    check(`時刻が ${k} 倍（速さを変えた・差し替えた声）→ 並びだけで当てる`, far.how === 'reading' && same(far.mouth, readingWithPause) && shaped(far));
  }
  const broken = await mouthForVoice({ pcm, rate, phones: bare, timed: true }, { options });
  check('timed なのに時刻が全部 0 → 並びだけで当てる', broken.how === 'reading' && same(broken.mouth, byReading));
  // ずれは割合でなく秒で見る: 長い声の 5% は、口が 12 コマずれる
  const ten = longVoice(8);
  const slow = await mouthForVoice({ pcm: ten.pcm, rate, phones: ten.phones.map((x) => ({ p: x.p, t: x.t * 0.95, d: x.d * 0.95 })), timed: true }, { options });
  check('長い声は 5% のずれでも時刻を使わない', slow.how === 'reading' && shaped(slow), `${ten.duration.toFixed(1)} 秒の声で ${(ten.duration * 0.05).toFixed(2)} 秒`);
  // 逆に短い声は、終わりの静けさが pau で入っていないだけで割合が大きくなる（時刻は合っている）
  const ah = say([['a', 0.15]], SPEAKERS[0], { lead: 0.1 });
  const open = await mouthForVoice({ pcm: ah.pcm, rate, phones: ah.phones, timed: true }, { options });
  check('短い声の終わりに pau が無くても、時刻を使う', open.how === 'phones' && same(open.mouth, mouthFromPhones(ah.phones, ah.duration, options)));
  const tiny = say([['a', 0.1]], SPEAKERS[1], { lead: 0 });
  const zero = await mouthForVoice({ pcm: tiny.pcm, rate, phones: [{ p: 'a', t: 0, d: 0 }], timed: true }, { options });
  check('0.1 秒の声でも、時刻が全部 0 なら使わない', zero.how === 'reading' && zero.mouth.some((k) => k.tag === 'open'));
}

// ---- 読みの数が声に合わない --------------------------------------------------------------------
{
  const many: Reading = Array.from({ length: Math.ceil(duration * 25) + 1 }, (_, i) => 'aiueo'[i % 5]);
  const a = await mouthForVoice({ pcm, rate, text: '長い文' }, { options, read: async () => many });
  check('1 秒に 25 個を超える読み → sound', a.how === 'sound' && same(a.mouth, bySound), `${many.length} 個 / ${duration.toFixed(2)} 秒`);
  // 声と一緒に返った音素は、文の読みより多くても合っている（速さ 2 倍なら 1 秒に 30 個を超える）。はじめは 25 個で切って、文も試さずに sound へ落としていた（契約の順は phones → text → 声）
  const fast = (c: number, v: number) => say(Array.from({ length: 60 }, (_, i): [string, number] => (i % 2 ? ['aiueo'[(i >> 1) % 5], v] : ['ksntm'[(i >> 1) % 5], c])), SPEAKERS[1], { lead: 0.05 });
  const double = fast(0.02, 0.042); const sixty = double.phones.map((x) => x.p);
  const f = await mouthForVoice({ pcm: double.pcm, rate, phones: sixty.map((p) => ({ p, t: 0, d: 0 })) }, { options });
  check('速さ 2 倍の声の phones → 並びを当てる', f.how === 'reading' && same(f.mouth, mouthFromReading(sixty, double.pcm, rate, options)), `${sixty.length} 個 / ${double.duration.toFixed(2)} 秒`);
  const brisk = fast(0.03, 0.062);
  const f2 = await mouthForVoice({ pcm: brisk.pcm, rate, text: '早口' }, { options, read: async () => sixty });
  check('早口の声（1 秒に 21 個）の文 → 読みを当てる', f2.how === 'reading' && same(f2.mouth, mouthFromReading(sixty, brisk.pcm, rate, options)), `${sixty.length} 個 / ${brisk.duration.toFixed(2)} 秒`);
  const flood: Phone[] = Array.from({ length: Math.ceil(duration * 50) + 1 }, (_, i) => ({ p: 'aiueo'[i % 5], t: 0, d: 0 }));
  asked = [];
  const b = await mouthForVoice({ pcm, rate, phones: flood, text: 'こんにちは' }, { options, read });
  check('phones が 1 秒に 50 個を超える → 文の読みを当てる', b.how === 'reading' && same(b.mouth, byReading) && same(asked, ['こんにちは']), `${flood.length} 個 / ${duration.toFixed(2)} 秒`);
  const b2 = await mouthForVoice({ pcm, rate, phones: flood }, { options, read });
  check('phones が多すぎて文も無い → sound', b2.how === 'sound' && same(b2.mouth, bySound));
  const long = say([['a', 3], ['pau', 0.6], ['i', 3]], SPEAKERS[0]);
  const c = await mouthForVoice({ pcm: long.pcm, rate: long.rate, text: 'あ' }, { options, read: async () => ['a', 'pau'] });
  check('声の在る所 1 秒に 1 個未満の読み → sound', c.how === 'sound' && same(c.mouth, mouthFromVoice(long.pcm, long.rate, options)));
  const quiet = new Float32Array(pcm.length + rate * 20); quiet.set(pcm);
  const d = await mouthForVoice({ pcm: quiet, rate, text: 'こんにちは' }, { options, read });
  check('長い無音が付いていても、少なすぎるとはみない（声の在る所で数える）', d.how === 'reading');
  const yes = say([['h', 0.06], ['a', 0.12], ['i', 0.12]], SPEAKERS[0], { lead: 1 });
  const other: Reading = Array.from({ length: 30 }, (_, i) => 'kasitunemo'[i % 10]);
  const e = await mouthForVoice({ pcm: yes.pcm, rate, text: '別の長い文' }, { options, read: async () => other });
  check('前後に静けさのある短い声でも、多すぎる読みは sound（話している所で数える）', e.how === 'sound', `${other.length} 個 / 全部で ${yes.duration.toFixed(2)} 秒・話しているのは 0.3 秒`);
  const e2 = await mouthForVoice({ pcm: yes.pcm, rate, text: 'はい' }, { options, read: async () => ['h', 'a', 'i'] });
  check('同じ声に合う読みなら reading', e2.how === 'reading');
  // 終わりの「っ」は音が無いので、話している所（0.1 秒）の長さだけで数えると、合う読みまで多すぎる事になる
  const ku = say([['k', 0.05], ['u', 0.06], ['cl', 0.1]], SPEAKERS[1], { lead: 0.1 });
  const g = await mouthForVoice({ pcm: ku.pcm, rate, text: 'くっ' }, { options, read: async () => ['k', 'u', 'cl'] });
  check('とても短いひと言（くっ）でも、合う読みは使う', g.how === 'reading');
}

// ---- read の失敗と中止 -------------------------------------------------------------------------
{
  const bad: [string, (t: string) => Promise<Reading>][] = [
    ['投げる', async () => { throw new Error('つながらない'); }],
    ['すぐ投げる', () => { throw new Error('つながらない'); }],
    ['空を返す', async () => []],
    ['配列でない物を返す', async () => null as unknown as Reading],
    ['中身が壊れている', async () => [1, null, ''] as unknown as Reading],
  ];
  for (const [name, fn] of bad) {
    const m = await mouthForVoice({ pcm, rate, text: 'こんにちは' }, { options, read: fn });
    check(`read が${name} → 投げずに sound`, m.how === 'sound' && same(m.mouth, bySound));
  }
  for (const text of ['Hello, world!', '2026年12月23日', '～♪（笑）', '龘靐齉']) {
    const m = await mouthForVoice({ pcm, rate, text }, { options, read: async () => { throw new Error('読めない'); } });
    check(`英語・数字・読めない字の文でも落ちない: ${text}`, m.how === 'sound' && shaped(m));
  }

  const stopped = async (p: Promise<unknown>): Promise<string> => p.then(() => '返った', (e: unknown) => (e as Error).name);
  const before = new AbortController(); before.abort();
  check('始める前に中止 → 投げる', (await stopped(mouthForVoice({ pcm, rate }, { options, signal: before.signal }))) === 'AbortError');
  const during = new AbortController();
  const p = stopped(mouthForVoice({ pcm, rate, text: 'x' }, { options, signal: during.signal, read: () => { during.abort(); return Promise.reject(new Error('中止しました')); } }));
  check('read の中で中止 → 投げる', (await p) === 'AbortError');
  const hung = new AbortController();
  const q = stopped(mouthForVoice({ pcm, rate, text: 'x' }, { options, signal: hung.signal, read: () => new Promise<Reading>(() => {}) }));
  setTimeout(() => hung.abort(), 10);
  check('返らない read でも、中止ですぐ投げる', (await q) === 'AbortError');
  const late = new AbortController();
  const r = stopped(mouthForVoice({ pcm, rate, text: 'x' }, { options, signal: late.signal, read: async () => { late.abort(); return order; } }));
  check('read は成功でも、中止されていれば投げる', (await r) === 'AbortError');

  // 計算は途中で手放さないので、その間に押された中止は、作り終えてから届く。それでも中止した口は返さない
  const ways: [string, Partial<Parameters<typeof mouthForVoice>[0]>][] = [['phones', { phones: timedPhones, timed: true }], ['reading', { phones: bare }], ['文の reading', { text: 'x' }], ['sound', {}]];
  const press = (c: AbortController): void => { setTimeout(() => c.abort(), 1); const until = performance.now() + 3; while (performance.now() < until); }; // 時計はもう過ぎている。知らせは、手放すまで届かない
  for (const [name, v] of ways) {
    const c = new AbortController(); let early = true;
    const how = { get options() { press(c); early = c.signal.aborted; return options; }, read, signal: c.signal }; // 設定を読む時 = 計算に入る所で押す（呼ぶ前に押すと、作り始める前に手放した所で届く）
    check(`計算の間に中止 → 投げる（${name}）`, (await stopped(mouthForVoice({ pcm, rate, ...v }, how))) === 'AbortError' && !early);
    const go = await mouthForVoice({ pcm, rate, ...v }, { options, read, signal: new AbortController().signal });
    check(`中止しなければ、signal があっても同じ口（${name}）`, same(go, await mouthForVoice({ pcm, rate, ...v }, { options, read })));
  }
  // 時計の番の中で計算すると、手放した番の方が、押された知らせより先に来る（1 回手放すだけでは足りない）
  const soon = new AbortController();
  const arrive = (): Promise<Reading> => new Promise((r) => setTimeout(() => { press(soon); r(order); }, 1));
  check('読みが届いてからの計算の間に中止 → 投げる', (await stopped(mouthForVoice({ pcm, rate, text: 'x' }, { options, read: arrive, signal: soon.signal }))) === 'AbortError');
}

// ---- 声が無い・壊れた入力 ----------------------------------------------------------------------
{
  const cases: [string, Float32Array, number][] = [
    ['無音', new Float32Array(24000), 24000], ['長さ 0', new Float32Array(0), 24000], ['速さ 0', pcm, 0], ['速さ NaN', pcm, NaN],
    ['全部 NaN', new Float32Array(24000).fill(NaN), 24000],
  ];
  for (const [name, x, r] of cases) {
    asked = [];
    const m = await mouthForVoice({ pcm: x, rate: r, phones: timedPhones, timed: true, text: 'こんにちは' }, { options, read });
    check(`${name} → 閉じの印 1 つ`, same(m.mouth, closedOnly) && m.how === 'sound' && asked.length === 0, JSON.stringify(m.mouth).slice(0, 80));
    const flat = await mouthForVoice({ pcm: x, rate: r }, { options: { ...options, shapes: false } });
    check(`${name}・母音の形を使わない → 形の付かない閉じの印 1 つ`, same(flat.mouth, [{ t: 0, tag: 'closed' }]));
  }
  const hum = say([['N', 0.8]], SPEAKERS[0]);
  const m = await mouthForVoice({ pcm: hum.pcm, rate: hum.rate, phones: [{ p: 'N', t: 0, d: 0 }] }, { options });
  check('口の開かない読み（んー）→ 閉じの印 1 つ', same(m.mouth, closedOnly) && m.how === 'reading');
}

// ---- 設定・見本・入力を変えない ----------------------------------------------------------------
{
  const flat = await mouthForVoice({ pcm, rate, phones: timedPhones, timed: true }, { options: { ...options, shapes: false } });
  check('設定を渡す（母音の形を使わない）', shaped(flat, false));
  for (const [how, v] of [['reading', { phones: bare }], ['sound', {}]] as const) {
    const m = await mouthForVoice({ pcm, rate, ...v }, { options: { ...options, shapes: false } });
    check(`設定を渡す（${how}）`, m.how === how && shaped(m, false));
  }
  // 標準の見本から遠い低い声の人の「自分の声の見本」。見本の有り無しで口が変わる声でないと、渡し忘れても通る（はじめの見本は選ばれず、無い時と同じ口だった）
  const low: Speaker = { ...SPEAKERS[0], name: '低い声', f0: 95, scale: 0.85 }; const how = { seed: 7, drift: 0.08 };
  const take = (p: string): Float32Array => say([[p, 1]], low, how).pcm;
  const mine = makeProfile({ a: take('a'), i: take('i'), u: take('u'), e: take('e'), o: take('o') }, rate, '自分');
  if (typeof mine === 'string') throw new Error(mine);
  const own = say(said.phones.map((x): [string, number] => [x.p, x.d]), low, how).pcm;
  const profiles = [mine, ...BUILTIN_PROFILES];
  const a = await mouthForVoice({ pcm: own, rate }, { options, profile: mine });
  check('profile は標準の見本の前に足す（sound）', same(a.mouth, mouthFromVoice(own, rate, options, profiles)) && !same(a.mouth, mouthFromVoice(own, rate, options)));
  const b = await mouthForVoice({ pcm: own, rate, phones: bare }, { options, profile: mine });
  check('profile は標準の見本の前に足す（reading）', same(b.mouth, mouthFromReading(order, own, rate, options, profiles)) && !same(b.mouth, mouthFromReading(order, own, rate, options)));
  const c = await mouthForVoice({ pcm, rate }, { options, profile: null });
  check('profile が null なら標準の見本', same(c.mouth, bySound));
  const copy = pcm.slice(); const phonesCopy = JSON.stringify(timedPhones);
  await mouthForVoice({ pcm, rate, phones: timedPhones, timed: true }, { options });
  await mouthForVoice({ pcm, rate, phones: bare }, { options });
  check('渡した声と音素は書き換えない', JSON.stringify(timedPhones) === phonesCopy && pcm.every((v, i) => v === copy[i]));
  check('HOW_TEXT は仕様の文', same(HOW_TEXT, { phones: '声のエンジンの読みどおり', reading: '文の読みを、声の音に合わせました', sound: '声の音だけから作りました' }));
}

// ---- とても短い声・長い声・いつも同じ結果 --------------------------------------------------------
{
  type Voice = { pcm: Float32Array; phones: Phone[]; duration: number };
  const four = async (v: Voice): Promise<MouthMade[]> => {
    const list = v.phones.map((x) => x.p); const base = { pcm: v.pcm, rate };
    return [
      await mouthForVoice({ ...base, phones: v.phones, timed: true }, { options }),
      await mouthForVoice({ ...base, phones: list.map((p) => ({ p, t: 0, d: 0 })) }, { options }),
      await mouthForVoice({ ...base, text: 'x' }, { options, read: async () => list }),
      await mouthForVoice(base, { options }),
    ];
  };
  const hows = ['phones', 'reading', 'reading', 'sound'];
  const short = say([['a', 0.1]], SPEAKERS[1], { lead: 0 });
  const s = await four(short);
  check('0.1 秒の声でも、4 つの道とも口が開いて閉じる', same(s.map((m) => m.how), hows) && s.every((m) => shaped(m, true, short.duration) && m.mouth.some((k) => k.tag === 'open')), JSON.stringify(s.map((m) => m.mouth.length)));
  const blink = say([['a', 0.03]], SPEAKERS[1], { lead: 0 });
  check('0.03 秒の声でも落ちない（口は閉じたまま）', (await four(blink)).every((m) => same(m.mouth, closedOnly)));

  const minute = longVoice(47);
  const from = performance.now(); const l = await four(minute); const ms = performance.now() - from;
  check('60 秒の声も、4 つの道とも作れる', minute.duration > 60 && same(l.map((m) => m.how), hows) && l.every((m) => shaped(m, true, minute.duration)), `${minute.duration.toFixed(1)} 秒・${minute.phones.length} 音・4 つで ${ms.toFixed(0)} ms・印 ${JSON.stringify(l.map((m) => m.mouth.length))}`);
  const at = (m: MouthMade, t: number): string => { let tag = 'closed'; for (const k of m.mouth) { if (k.t > t) break; tag = k.tag; } return tag; };
  let hit = 0; let all = 0; for (let t = minute.duration - 5; t < minute.duration; t += 1 / 48) { all++; if (at(l[0], t) === at(l[1], t)) hit++; }
  check('60 秒の声の終わりの 5 秒でも、並びを当てた口は時刻どおりの口とずれていない', hit >= all * 0.85, `開閉の一致 ${((hit / all) * 100).toFixed(0)}%`);

  const first = JSON.stringify(await four({ pcm, phones: timedPhones, duration }));
  await four(short);
  const again = await Promise.all([four({ pcm, phones: timedPhones, duration }), four(short), four({ pcm, phones: timedPhones, duration })]);
  check('同じ入力なら、ほかの声の後でも同時に呼んでも同じ結果', JSON.stringify(again[0]) === first && JSON.stringify(again[2]) === first && same(again[1], s));
}

console.log(`\n${passes} PASS / ${failures} FAIL`);
if (failures) process.exit(1);
