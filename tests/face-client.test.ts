// Run with: node --experimental-strip-types --no-warnings tests/face-client.test.ts
// 顔を読む相手（src/ai/face-client.ts）。fetch は偽物。
import { cleanFaceRaw, createFaceLink, FACE_JPEG_MAX, FaceError } from '../src/ai/face-client.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const BASE = 'http://127.0.0.1:5189';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const err = (status: number, code: string, message = 'm') => json({ error: { code, message } }, status);
function link(script: (url: string, init?: RequestInit) => Response | Promise<Response>, timeoutMs?: number) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return script(String(input), init);
  }) as typeof fetch;
  return { link: createFaceLink({ baseUrl: () => `${BASE}/`, fetch: f, timeoutMs }), calls };
}
const failOf = async (p: Promise<unknown>): Promise<FaceError> => { try { await p; } catch (e) { return e as FaceError; } throw new Error('失敗しなかった'); };
const FACE = { shapes: { _neutral: 0, jawOpen: 0.5 }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -30, 0, 0, 0, 1], box: [0.3, 0.2, 0.4, 0.5] };
const PIC = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });

{
  const { link: l, calls } = link(() => json({ face: FACE, ms: 9 }));
  const r = await l.send(PIC);
  check('1 枚: JPEG をそのまま POST する', calls[0].url === `${BASE}/api/face/frame` && calls[0].init?.method === 'POST' && calls[0].init?.body === PIC
    && (calls[0].init?.headers as Record<string, string>)['Content-Type'] === 'image/jpeg');
  check('1 枚: 転送（307 など）には従わない（絵を別の所へ送り直さない）', calls[0].init?.redirect === 'error');
  check('1 枚: FaceRaw にする', r !== 'busy' && r !== null && r.shapes.jawOpen === 0.5 && r.matrix.length === 16 && r.box[3] === 0.5);
  const none = link(() => json({ face: null, ms: 3 }));
  check('顔なしは null', (await none.link.send(PIC)) === null);
  const busy = link(() => err(429, 'face_busy'));
  check('忙しい時は busy', (await busy.link.send(PIC)) === 'busy');
}
{
  const bad = [
    { ...FACE, matrix: FACE.matrix.slice(1) }, { ...FACE, matrix: [...FACE.matrix.slice(1), null] }, { ...FACE, box: [0, 0, 1] },
    { ...FACE, box: [9, 0, 1, 1] }, { ...FACE, box: [0, 0, -1, 1] }, { ...FACE, shapes: {} }, { ...FACE, shapes: { jawOpen: 'a' } },
    { ...FACE, shapes: [1] }, { ...FACE, shapes: { 'x y': 1 } }, 5, null,
  ];
  check('壊れた顔は受け取らない', bad.every((b) => cleanFaceRaw(b) === null), bad.map((b) => cleanFaceRaw(b) === null).join());
  check('表情の値は 0〜1 に収める', cleanFaceRaw({ ...FACE, shapes: { jawOpen: 3, eyeBlinkLeft: -1 } })?.shapes.jawOpen === 1
    && cleanFaceRaw({ ...FACE, shapes: { eyeBlinkLeft: -1 } })?.shapes.eyeBlinkLeft === 0);
  const e = await failOf(link(() => json({ face: { ...FACE, matrix: [] } })).link.send(PIC));
  const m = await failOf(link(() => json({})).link.send(PIC));
  const h = await failOf(link(() => new Response('<html>')).link.send(PIC));
  check('読めない返事は failed', e.code === 'failed' && m.code === 'failed' && h.code === 'failed', `${e.code} ${m.code} ${h.code}`);
  const odd: [number, string][] = [[500, 'Internal Server Error'], [503, '{"error":"x"}'], [503, '{"error":{"code":5,"message":{}}}'], [503, '3'],
    [429, '{"error":{"code":"queue_full"}}'], [200, ''], [200, '5'], [200, 'null'], [200, '{"face":false}'], [200, '{"face":{"shapes":{"a":1e999},"matrix":[],"box":[]}}']];
  const got: unknown[] = [];
  for (const [status, body] of odd) { const x = await failOf(link(() => new Response(body, { status })).link.send(PIC)); got.push(x instanceof FaceError ? x.code : x); }
  check('壊れた失敗の返事でも FaceError（failed）', got.every((c) => c === 'failed'), got.join());
  const cut = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"face":')); c.error(new Error('cut')); } }));
  check('返事の途中で切れたら ai_offline', (await failOf(link(cut).link.send(PIC))).code === 'ai_offline');
}
{
  const cases: [Response, string][] = [
    [err(503, 'face_unavailable', '設定がありません'), 'unavailable'], [err(400, 'bad_image'), 'bad_image'], [err(413, 'too_large'), 'bad_image'],
    [err(503, 'face_failed'), 'failed'], [err(409, 'face_stopped'), 'cancelled'], [err(404, 'not_found'), 'unavailable'], [err(403, 'forbidden_origin'), 'failed'],
  ];
  const got: string[] = [];
  for (const [res] of cases) got.push((await failOf(link(() => res).link.send(PIC))).code);
  check('サーバの失敗の code', got.join() === cases.map((c) => c[1]).join(), got.join());
  const u = await failOf(link(() => err(503, 'face_unavailable', '設定がありません')).link.send(PIC));
  check('理由の文はそのまま出す', u.message === '設定がありません' && u instanceof FaceError);
}
{
  const off = link(() => { throw new TypeError('failed to fetch'); });
  check('AI サーバが無ければ ai_offline', (await failOf(off.link.send(PIC))).code === 'ai_offline' && (await failOf(off.link.status())).code === 'ai_offline');
  let quiet = true;
  try { await off.link.stop(); } catch { quiet = false; }
  check('止める: サーバに届かない時は何もしない', quiet);
  try { await link(() => err(404, 'not_found')).link.stop(); } catch { quiet = false; }
  check('止める: 顔の口の無い古いサーバでも何もしない（閉じる所で落ちない）', quiet);
  check('止める: ほかの失敗は伝える', (await failOf(link(() => err(500, 'internal')).link.stop())).code === 'failed');
  const calls: string[] = [];
  const far = createFaceLink({ baseUrl: () => 'http://192.168.0.3:5181', fetch: (async (u: RequestInfo | URL) => { calls.push(String(u)); return json({}); }) as typeof fetch });
  check('自分の PC 以外にはつながない', (await failOf(far.send(PIC))).code === 'ai_offline' && calls.length === 0);
  const big = link(() => json({ face: null }));
  check('2MB を超える絵は送らない', (await failOf(big.link.send(new Blob([new Uint8Array(FACE_JPEG_MAX + 1)])))).code === 'bad_image' && big.calls.length === 0);
  const hang = (_u: string, init?: RequestInit) => new Promise<Response>((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))));
  const ac = new AbortController();
  const p = failOf(link(hang).link.send(PIC, ac.signal));
  ac.abort();
  const before = link(hang);
  check('中止は cancelled', (await p).code === 'cancelled' && (await failOf(before.link.send(PIC, ac.signal))).code === 'cancelled' && before.calls.length === 0);
  const t = await failOf(link(hang, 20).link.send(PIC));
  check('時間切れは failed', t.code === 'failed' && t.message.includes('時間切れ'), t.message);
}
{
  const { link: l } = link(() => json({ available: false, running: false, reason: '理由' }));
  const s = await l.status();
  check('状態', s.available === false && s.running === false && s.reason === '理由');
  check('状態: 形が違えば failed', (await failOf(link(() => json({ reason: 1 })).link.status())).code === 'failed');
  const st = link(() => json({ stopped: true }));
  await st.link.stop();
  check('止める: POST /api/face/stop', st.calls[0].url === `${BASE}/api/face/stop` && st.calls[0].init?.method === 'POST');
}

console.log(`\n${passes} PASS / ${failures} FAIL`);
if (failures) process.exit(1);
