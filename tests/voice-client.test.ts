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
    && (await failOf(readText('あ'.repeat(201), { fetch: n.f }))).code === 'bad_input' && n.calls.length === 0);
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

console.log(`\n${passes} PASS / ${failures} FAIL`);
if (failures) process.exit(1);
