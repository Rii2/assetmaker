// Run with: node --experimental-strip-types --no-warnings tests/autosplit-client.test.ts
// 「AI で全部分ける」の通信と画面の文（src/see-through/client.ts）。fetch は偽物。
import { AiJobError } from '../src/ai/job-client.ts';
import { autosplitHealth, gpuPlan, parseYield, planText, runAutosplit, unavailableText, yieldSettled, yieldText, type GpuPlan } from '../src/see-through/client.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const BASE = 'http://127.0.0.1:5181';
const J = 'a'.repeat(32);
const json = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const psd = (tail: string): Uint8Array => new TextEncoder().encode(`8BPS....${tail}`);
type Step = Record<string, unknown>;
function server(jobs: Step[], o: { depth?: boolean; result?: () => Response } = {}): { fetch: typeof fetch; calls: string[]; params: string[] } {
  const calls: string[] = [], params: string[] = [];
  let n = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const u = String(input).slice(BASE.length), m = init?.method ?? 'GET';
    calls.push(`${m} ${u.replace(J, 'J')}`);
    if (init?.signal?.aborted) throw new DOMException('x', 'AbortError');
    if (m === 'POST') { params.push(String((init!.body as FormData).get('params'))); return json({ job_id: J, state: 'queued' }, 202); }
    if (m === 'DELETE') return json({ ok: true });
    if (u.includes('/result')) {
      if (o.result) return o.result();
      return new Response((u.includes('part=depth') ? psd('depth') : psd('layers')) as BodyInit, { headers: { 'x-assetmaker-info': JSON.stringify({ ms: 1234, parts: o.depth === false ? ['layers'] : ['layers', 'depth'] }) } });
    }
    return json({ job_id: J, ...jobs[Math.min(n++, jobs.length - 1)] });
  }) as typeof fetch;
  return { fetch: f, calls, params };
}
const PAUSED = { phase: 'paused', before_mb: 3100, after_mb: 10400, items: [{ app: 'Ollama', name: 'gemma', mb: 7600, state: 'paused' }] };
const OPT = { baseUrl: BASE, waitSeconds: 0, retryDelayMs: 1, timeoutSec: 10, quality: 'standard' as const };

{
  const s = server([{ state: 'queued', stage: 'queued', progress: 0 }, { state: 'running', stage: 'processing', progress: 0.4, text: '体を分けています 12/30', gpu: PAUSED }, { state: 'done', progress: 1 }]);
  const seen: string[] = [], gpu: string[] = [];
  const r = await runAutosplit(new Blob([]), { ...OPT, fetch: s.fetch, onProgress: (t, f) => seen.push(`${t}:${f}`), onGpu: (g) => gpu.push(yieldText(g) ?? '') });
  check('分けた PSD と奥行きの PSD を受け取る', new TextDecoder().decode(r.psd).endsWith('layers') && !!r.depth && new TextDecoder().decode(r.depth).endsWith('depth') && r.ms === 1234);
  check('仕上がり → 解像度と回数', s.params[0] === '{"resolution":1280,"steps":30,"free_gpu":true}', s.params[0]);
  check('サーバの一言をそのまま出す', seen.includes('体を分けています 12/30:0.4') && seen[0].startsWith('順番待ち'), seen.join(' / '));
  check('止めた物と、空きの前後が分かる', gpu[0] === '分けている間だけ、次を止めています（GPU の空き 3.1GB → 10.4GB）', gpu[0]);
}
{
  const s = server([{ state: 'done' }], { depth: false });
  const r = await runAutosplit(new Blob([]), { ...OPT, quality: 'light', fetch: s.fetch });
  check('奥行きが無くても受け取れる', r.depth === null && !s.calls.some((c) => c.includes('depth')) && s.params[0].includes('1024'));
}
const failOf = async (p: Promise<unknown>): Promise<AiJobError> => { try { await p; } catch (e) { return e as AiJobError; } throw new Error('失敗しなかった'); };
{
  const e = await failOf(runAutosplit(new Blob([]), { ...OPT, fetch: server([{ state: 'error', error: { code: 'gpu_busy', message: 'GPU の空きが足りないので始めませんでした（空き 3.1GB・必要 9.0GB）' } }]).fetch }));
  check('GPU 不足は、理由つきで「混んでいる」', e.code === 'busy' && e.message.includes('3.1GB'), `${e.code} ${e.message}`);
  const t = await failOf(runAutosplit(new Blob([]), { ...OPT, fetch: server([{ state: 'error', error: { code: 'timeout', message: '60 分以内に終わらず止めました' } }]).fetch }));
  check('時間切れの理由も出る', t.code === 'engine_failed' && t.message.includes('60 分'), t.message);
  const b = await failOf(runAutosplit(new Blob([]), { ...OPT, fetch: server([{ state: 'done' }], { result: () => new Response('<html>') }).fetch }));
  check('PSD でない結果は断る', b.code === 'engine_failed' && b.message.includes('PSD'));
}
{
  const ctl = new AbortController();
  const s = server([{ state: 'running', stage: 'processing', progress: 0.1 }]);
  const p = failOf(runAutosplit(new Blob([]), { ...OPT, fetch: s.fetch, signal: ctl.signal, onProgress: () => ctl.abort() }));
  check('中止するとサーバへも知らせる', (await p).code === 'cancelled' && s.calls.includes('DELETE /api/jobs/J'), s.calls.join(' '));
}
{
  const h = (o: unknown, st = 200): typeof fetch => (async () => json(o, st)) as unknown as typeof fetch;
  check('使えるか: 使える・入っていない・古いサーバ・届かない', (await autosplitHealth(BASE, h({ autosplit: { available: true, reason: null, need_mb: 9000, timeout: 3600 } }))).available
    && (await autosplitHealth(BASE, h({ autosplit: { available: false, reason: 'x' } }))).reason === 'x' && (await autosplitHealth(BASE, h({}))).reason === 'old_server' && (await autosplitHealth(BASE, h({}, 500))).reason === 'unreachable');
  check('外のアドレスには行かない', (await autosplitHealth('http://example.com', h({ autosplit: { available: true } }))).reason === 'unreachable' && (await gpuPlan('https://example.com', h({}))) === null);
  check('使えない理由の文', unavailableText('unreachable').includes('届きません') && unavailableText('See-through が入っていません').includes('See-through') && unavailableText(null).length > 0);
}
{
  const plan = (o: Partial<GpuPlan>): GpuPlan => ({ present: true, freeMb: 3000, needMb: 9000, freeGpu: true, oracleBusy: false, loaded: [], status: parseYield(null), ...o });
  const L = [{ app: 'Ollama', name: 'gemma', mb: 7600 }];
  check('足りていれば何も止めない', planText(plan({ freeMb: 10000, loaded: L })).stop.length === 0 && planText(plan({ freeMb: 10000 })).enough);
  check('足りなければ、止める物を先に見せる', planText(plan({ loaded: L })).stop.length === 1 && planText(plan({ loaded: L })).enough && planText(plan({ loaded: L })).text.includes('終わったら元に戻します'));
  check('止めても足りない見込みなら、そう言う', !planText(plan({ loaded: [{ ...L[0], mb: 1000 }] })).enough && planText(plan({ loaded: [{ ...L[0], mb: 1000 }] })).text.includes('ほかに'));
  check('止める物が無い・許していない・Oracle・GPU なし', [plan({}), plan({ loaded: L, freeGpu: false }), plan({ oracleBusy: true }), plan({ present: false })].every((p) => !planText(p).enough && planText(p).stop.length === 0));
  check('大きさの分からない物があれば、決めつけない', planText(plan({ loaded: [{ app: 'AivisSpeech', name: '声', mb: null }] })).enough);
}
{
  check('壊れた返事でも落ちない', parseYield('x').phase === 'idle' && parseYield({ phase: 'zzz', items: [1, null] }).items.length === 2 && yieldText(parseYield(null)) === null);
  check('見に行くのをやめる時', yieldSettled(parseYield({ phase: 'restored' })) && !yieldSettled(parseYield(PAUSED)) && yieldSettled(parseYield({ phase: 'restore_failed' })));
  check('戻った・戻せない の文', yieldText(parseYield({ ...PAUSED, phase: 'restored' }))!.includes('戻しました') && yieldText(parseYield({ ...PAUSED, phase: 'restore_failed' }))!.includes('自動で載ります'));
}
console.log(`\n${passes} 件成功・${failures} 件失敗`);
if (failures) process.exit(1);
