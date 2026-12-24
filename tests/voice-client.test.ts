// Run with: node --experimental-strip-types --no-warnings tests/voice-client.test.ts
// 声の口の音素の並び（src/ai/voice-client.ts の phones・timed・readText）。fetch は偽物。
import { cleanPhones, PHONE_MAX, readText, synthVoice, VoiceError } from '../src/ai/voice-client.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const BASE = 'http://127.0.0.1:5189';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function fake(body: unknown, status = 200) {
  const calls: { url: string; body: string }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body ?? '') });
    return json(body, status);
  }) as typeof fetch;
  return { f, calls };
}
const failOf = async (p: Promise<unknown>): Promise<VoiceError> => { try { await p; } catch (e) { return e as VoiceError; } throw new Error('失敗しなかった'); };
const wav = btoa('RIFF\0\0\0\0WAVE');
const synth = (extra: object) => synthVoice({ text: 'こんにちは', speaker: 1, speed: 1 }, { baseUrl: BASE, fetch: fake({ duration: 1, mouth: [], wav, ...extra }).f });

{
  const r = await synth({ timed: true, phones: [{ p: 'k', t: 0.1, d: 0.05 }, { p: 'o', t: 0.15, d: 0.1 }, { p: 'N', t: 0.9, d: 0.5 }] });
  check('時刻のある音素', r.timed && r.phones.length === 3 && r.phones[1].t === 0.15 && Math.abs(r.phones[2].d - 0.1) < 1e-9);
  const z = await synth({ timed: false, phones: [{ p: 'k', t: 5, d: 1 }, { p: 'o', t: 0, d: 0 }] });
  check('時刻の無い音素は並びのまま 0', !z.timed && z.phones.map((p) => p.p).join() === 'k,o' && z.phones.every((p) => p.t === 0 && p.d === 0));
  const old = await synth({});
  check('古いサーバは [] と false', !old.timed && old.phones.length === 0);
  check('音素が無ければ timed は false', !(await synth({ timed: true, phones: 'x' })).timed);
}
{
  const dirty = [{ p: 'o', t: 0.2, d: 0.1 }, { p: '<x>', t: 0, d: 0 }, { p: 'a', t: -1, d: 0 }, { p: 'a', t: 0, d: Number.NaN },
    { p: 3, t: 0, d: 0 }, null, { p: 'cl', t: 0.1, d: 0.1 }, { p: 'pau', t: 9, d: 9 }];
  const c = cleanPhones(dirty, true, 1);
  check('壊れた物は落とす・時刻順・長さの中へ', c.map((p) => p.p).join() === 'cl,o,pau' && c[2].t === 1 && c[2].d === 0, JSON.stringify(c));
  check('数の上限', cleanPhones(Array.from({ length: PHONE_MAX + 10 }, () => ({ p: 'a' })), false).length === PHONE_MAX);
}
{
  const s = fake({ timed: false, phones: [{ p: 'k', t: 0, d: 0 }, { p: 'o', t: 0, d: 0 }, { p: '??' }] });
  const r = await readText('  こ ', { baseUrl: BASE, fetch: s.f });
  check('読み: 並びだけを返す・話者は省ける', r.join() === 'k,o' && s.calls[0].url === `${BASE}/api/voice/reading` && s.calls[0].body === '{"text":"こ"}');
  await readText('こ', { baseUrl: BASE, fetch: s.f, speaker: 0 });
  check('読み: 話者を渡す', s.calls[1].body === '{"text":"こ","speaker":0}');
  const n = fake({});
  check('読み: 空と長すぎは送らない', (await failOf(readText(' ', { fetch: n.f }))).code === 'bad_input'
    && (await failOf(readText('あ'.repeat(1001), { fetch: n.f }))).code === 'bad_input' && n.calls.length === 0);
  check('読み: 読めない返事', (await failOf(readText('a', { baseUrl: BASE, fetch: n.f }))).code === 'failed');
  const off = fake({ error: { code: 'engine_missing', message: '起動していません' } }, 503);
  check('読み: エンジンが無ければ voice_unavailable', (await failOf(readText('a', { baseUrl: BASE, fetch: off.f }))).code === 'voice_unavailable');
  const ac = new AbortController();
  ac.abort();
  const c = fake({ phones: [{ p: 'a' }] });
  check('読み: 先に中止してあれば送らない', (await failOf(readText('a', { baseUrl: BASE, fetch: c.f, signal: ac.signal }))).code === 'cancelled' && c.calls.length === 0);
  const d = fake({ phones: [] });
  await readText('a', { fetch: d.f });
  check('読み: 接続先を省くと既定の AI サーバ', d.calls[0].url === 'http://127.0.0.1:5181/api/voice/reading');
}

// ---- 200 文字を超える読み（塊に切って聞き、間を挟んでつなぐ） ----
/** 送った本文を残し、塊ごとに reply の音素を返す偽物。 */
function echo(reply: (n: number) => { p: string }[] = () => [{ p: 'a' }]) {
  const texts: string[] = [];
  const f = (async (_: RequestInfo | URL, init?: RequestInit) => {
    texts.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return json({ phones: reply(texts.length - 1) });
  }) as typeof fetch;
  return { f, texts };
}
const long = async (text: string, reply?: (n: number) => { p: string }[]) => {
  const s = echo(reply);
  const r = await readText(text, { baseUrl: BASE, fetch: s.f, speaker: 3 });
  return { r: r.join(), texts: s.texts, lens: s.texts.map((t) => t.length).join() };
};
const a = (n: number) => 'あ'.repeat(n);
{
  const x = await long(a(200));
  check('読み: 200 文字は 1 回・本文はそのまま', x.lens === '200' && x.r === 'a');
  const sym = await long('……！');
  check('読み: 短い文は記号だけでも今までどおり送る', sym.texts.join() === '……！');
  const y = await long(a(201));
  check('読み: 201 文字は 200 と 1・間を挟む', y.lens === '200,1' && y.r === 'a,pau,a', `${y.lens} ${y.r}`);
  const z = await long(a(399));
  check('読み: 399 文字', z.lens === '200,199' && z.texts.join('') === a(399), z.lens);
  const w = await long(a(400));
  check('読み: 切れ目の無い 400 文字は 200 ずつ', w.lens === '200,200' && w.r === 'a,pau,a', w.lens);
  check('読み: 上限の 1000 文字', (await long(a(1000))).lens === '200,200,200,200,200');
  const e = await long(`${a(50)}。${a(50)}！${a(50)}、${a(100)}`);
  check('読み: 文末は読点より先・いちばん後ろの文末で切る', e.lens === '102,151', e.lens);
  const q = await long(`${a(100)}！？」』）${a(150)}`);
  check('読み: 文末に続く閉じかっこの後ろで切る', q.texts[0] === `${a(100)}！？」』）` && q.texts[1] === a(150), q.lens);
  const edge = await long(`${a(100)}。${a(98)}。」${a(20)}`);
  check('読み: 閉じかっこが 200 に収まらない文末は使わない', edge.texts[0] === `${a(100)}。`, edge.lens);
  const nl = await long(`${a(120)}\n${a(150)}`);
  check('読み: 改行の直後で切る', nl.lens === '120,150', nl.lens);
  const c = await long(`${a(80)}、${a(60)} ${a(100)}`);
  check('読み: 文末が無ければ読点と空白の直後', c.lens === '141,100', c.lens);
  const sur = await long(`${a(199)}😀${a(20)}`);
  check('読み: サロゲートペアは割らない', sur.texts[0] === a(199) && sur.texts[1] === `😀${a(20)}`, sur.lens);
  const skip = await long(`${a(200)}${'！'.repeat(200)}`);
  check('読み: 記号だけになった塊は送らない', skip.lens === '200' && skip.r === 'a', `${skip.lens} ${skip.r}`);
  const p1 = await long(a(400), (n) => (n === 0 ? [{ p: 'a' }, { p: 'pau' }] : [{ p: 'i' }]));
  const p2 = await long(a(400), (n) => (n === 0 ? [{ p: 'a' }] : [{ p: 'pau' }, { p: 'i' }]));
  const p3 = await long(a(600), (n) => (n === 1 ? [] : [{ p: 'a' }]));
  check('読み: つなぎ目の間は二重にしない', p1.r === 'a,pau,i' && p2.r === 'a,pau,i' && p3.r === 'a,pau,a', `${p1.r} / ${p2.r} / ${p3.r}`);
}
{
  let n = 0;
  const f = (async () => (++n === 2 ? json({ error: { code: 'engine_missing', message: '起動していません' } }, 503) : json({ phones: [{ p: 'a' }] }))) as typeof fetch;
  check('読み: 2 つ目の塊で失敗したら全体が失敗・続きは送らない', (await failOf(readText(a(600), { baseUrl: BASE, fetch: f }))).code === 'voice_unavailable' && n === 2);
  const ac = new AbortController();
  let sent = 0;
  const g = (async () => { sent++; ac.abort(); return json({ phones: [{ p: 'a' }] }); }) as typeof fetch;
  check('読み: 塊の間の中止', (await failOf(readText(a(400), { baseUrl: BASE, fetch: g, signal: ac.signal }))).code === 'cancelled' && sent === 1);
}
{
  const s = fake({ duration: 1, mouth: [], wav });
  const say = (text: string) => synthVoice({ text, speaker: 1, speed: 1 }, { baseUrl: BASE, fetch: s.f });
  const r = await say(`${a(194)}${'😀'.repeat(6)}`).catch(() => null);
  check('声: 絵文字の入った 200 文字は送る（文字の数で数える）', r?.duration === 1 && s.calls.length === 1);
  check('声: 201 文字は送らない', (await failOf(say(a(201)))).code === 'bad_input'
    && (await failOf(say('😀'.repeat(201)))).code === 'bad_input' && s.calls.length === 1);
}

console.log(`\n${passes} PASS / ${failures} FAIL`);
if (failures) process.exit(1);
