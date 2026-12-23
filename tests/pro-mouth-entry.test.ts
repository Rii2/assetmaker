// Run with: node --experimental-strip-types --no-warnings tests/pro-mouth-entry.test.ts
// 声と文から口を作る入口 src/ai/mouth.ts（docs/assetmaker/pro-ui-spec.md §1.4）の試験: 4 つの道・落ち方・読みの失敗・中止・口の列の形。
// 声は tests/voice-synth.ts の合成音（本物の声もエンジンも使わない）。
import { HOW_TEXT, mouthForVoice, type MouthMade } from '../src/ai/mouth.ts';
import { BUILTIN_PROFILES, mouthFromPhones, mouthFromReading, mouthFromVoice } from '../src/voice/index.ts';
import { MOUTH_OPTIONS } from '../src/voice/types.ts';
import type { Phone, Reading, VowelProfile } from '../src/voice/types.ts';
import { say, SPEAKERS } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const closedOnly = [{ t: 0, tag: 'closed' }];

/** 口の列の形: 時刻は 0 から昇順・終わりは閉じ・閉じと n が一致。 */
function shaped(m: MouthMade): boolean {
  const k = m.mouth;
  return k.length > 0 && k[0].t === 0 && k[k.length - 1].tag === 'closed'
    && k.every((x, i) => (i === 0 || x.t > k[i - 1].t) && (x.shape === undefined || (x.shape === 'n') === (x.tag === 'closed')));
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
  check('ずれが 10% なら時刻を使う', near.how === 'phones' && same(near.mouth, mouthFromPhones(scaled(0.9), end, options)));
  const readingWithPause = mouthFromReading(timedPhones.map((x) => x.p), pcm, rate, options);
  for (const k of [0.8, 1.25, 2]) {
    const far = await mouthForVoice({ pcm, rate, phones: scaled(k), timed: true }, { options });
    check(`時刻が ${k} 倍（速さを変えた・差し替えた声）→ 並びだけで当てる`, far.how === 'reading' && same(far.mouth, readingWithPause) && shaped(far));
  }
  const broken = await mouthForVoice({ pcm, rate, phones: bare, timed: true }, { options });
  check('timed なのに時刻が全部 0 → 並びだけで当てる', broken.how === 'reading' && same(broken.mouth, byReading));
}

// ---- 読みの数が声に合わない --------------------------------------------------------------------
{
  const many: Reading = Array.from({ length: Math.ceil(duration * 25) + 1 }, (_, i) => 'aiueo'[i % 5]);
  const a = await mouthForVoice({ pcm, rate, text: '長い文' }, { options, read: async () => many });
  check('1 秒に 25 個を超える読み → sound', a.how === 'sound' && same(a.mouth, bySound), `${many.length} 個 / ${duration.toFixed(2)} 秒`);
  const b = await mouthForVoice({ pcm, rate, phones: many.map((p) => ({ p, t: 0, d: 0 })), text: '長い文' }, { options, read });
  check('多すぎる phones → sound', b.how === 'sound' && same(b.mouth, bySound));
  const long = say([['a', 3], ['pau', 0.6], ['i', 3]], SPEAKERS[0]);
  const c = await mouthForVoice({ pcm: long.pcm, rate: long.rate, text: 'あ' }, { options, read: async () => ['a', 'pau'] });
  check('声の在る所 1 秒に 1 個未満の読み → sound', c.how === 'sound' && same(c.mouth, mouthFromVoice(long.pcm, long.rate, options)));
  const quiet = new Float32Array(pcm.length + rate * 20); quiet.set(pcm);
  const d = await mouthForVoice({ pcm: quiet, rate, text: 'こんにちは' }, { options, read });
  check('長い無音が付いていても、少なすぎるとはみない（声の在る所で数える）', d.how === 'reading');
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
  }
  const hum = say([['N', 0.8]], SPEAKERS[0]);
  const m = await mouthForVoice({ pcm: hum.pcm, rate: hum.rate, phones: [{ p: 'N', t: 0, d: 0 }] }, { options });
  check('口の開かない読み（んー）→ 閉じの印 1 つ', same(m.mouth, closedOnly) && m.how === 'reading');
}

// ---- 設定・見本・入力を変えない ----------------------------------------------------------------
{
  const flat = await mouthForVoice({ pcm, rate, phones: timedPhones, timed: true }, { options: { ...options, shapes: false } });
  check('設定を渡す（母音の形を使わない）', flat.mouth.every((k) => k.shape === undefined) && shaped(flat));
  // 見本の母音を入れ替えた「自分の声の見本」は、選ばれれば形が変わる
  const base = BUILTIN_PROFILES[1];
  const mine: VowelProfile = { ...base, name: '自分', builtin: false, mean: [base.mean[1], base.mean[2], base.mean[3], base.mean[4], base.mean[0]] };
  const profiles = [mine, ...BUILTIN_PROFILES];
  const a = await mouthForVoice({ pcm, rate }, { options, profile: mine });
  check('profile は標準の見本の前に足す（sound）', same(a.mouth, mouthFromVoice(pcm, rate, options, profiles)));
  const b = await mouthForVoice({ pcm, rate, phones: bare }, { options, profile: mine });
  check('profile は標準の見本の前に足す（reading）', same(b.mouth, mouthFromReading(order, pcm, rate, options, profiles)));
  const c = await mouthForVoice({ pcm, rate }, { options, profile: null });
  check('profile が null なら標準の見本', same(c.mouth, bySound));
  const copy = pcm.slice(); const phonesCopy = JSON.stringify(timedPhones);
  await mouthForVoice({ pcm, rate, phones: timedPhones, timed: true }, { options });
  await mouthForVoice({ pcm, rate, phones: bare }, { options });
  check('渡した声と音素は書き換えない', JSON.stringify(timedPhones) === phonesCopy && pcm.every((v, i) => v === copy[i]));
  check('HOW_TEXT は仕様の文', same(HOW_TEXT, { phones: '声のエンジンの読みどおり', reading: '文の読みを、声の音に合わせました', sound: '声の音だけから作りました' }));
}

console.log(`\n${passes} PASS / ${failures} FAIL`);
if (failures) process.exit(1);
