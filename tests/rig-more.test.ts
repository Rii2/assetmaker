// Run with: node --experimental-strip-types --no-warnings tests/rig-more.test.ts
// 残りの案（docs/assetmaker/more-contract.md）の試験: OpenToonz 向けの連番の名前・セリフの口パク（偽の fetch）・
// 既定の AI（Real-ESRGAN）。外の依存なしで動く。
import { cleanMouth, listSpeakers, synthVoice, VoiceError } from '../src/ai/voice-client.ts';
import { isPairWorkflow, listComfyWorkflows } from '../src/ai/comfy-client.ts';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { addVariant, emptyCharacter } from '../src/rig/character.ts';
import { runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { lipSyncMotion, lipSyncName, mouthReadiness, voiceFileName } from '../src/rig/lipsync.ts';
import { motionFromJson, motionToJson } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { PngCodec } from '../src/rig/types.ts';
import { buildJob, EXPORT_UI_DEFAULT } from '../src/rig/ui-export-model.ts';
import { exportKeyFrames, joinSegments, KEY_KINDS } from '../src/rig/ui-keys-model.ts';
import { DEFAULT_RESTORE_MODE } from '../src/restore/types.ts';
import type { RGBAImage } from '../src/core/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const T = BUILTIN_TEMPLATES[0];
function solid(w: number, h: number, rgba: [number, number, number, number]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { data, width: w, height: h };
}
const fakePng: PngCodec = {
  async encode(img) { return Uint8Array.from([img.width, img.height]); },
  async decode() { return solid(1, 1, [0, 0, 0, 255]); },
};
const ascii = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

// ---- 既定の AI ----
check('既定の復元は Real-ESRGAN（anime）', DEFAULT_RESTORE_MODE === 'anime');

// ---- 連番の名前（OpenToonz）----
{
  const engine: ExportEngine = {
    bake: () => [{ bones: {}, slots: {} }, { bones: {}, slots: {} }],
    solve: () => ({ bones: {}, items: [] }),
    itemsBounds: () => ({ x: 0, y: 0, w: 4, h: 4 }),
    render: (_i, r) => solid(r.w, r.h, [1, 2, 3, 255]),
    applySkin: (c) => c,
  };
  const c = emptyCharacter(T, 'たま', 10, 10);
  const anim = { version: 1 as const, id: 'idle', name: '待機', family: 'humanoid' as const, views: ['front' as const], duration: 0.25, loop: true, tracks: [], builtin: true };
  const job = { ...RIG_EXPORT_DEFAULT, kind: 'frames' as const, animIds: ['idle'], padding: 0 };
  const plain = await runExport(job, c, T, [anim], engine, fakePng);
  const toonz = await runExport({ ...job, frameNames: 'toonz' }, c, T, [anim], engine, fakePng);
  check('連番（ふつう）: 名前_0001.png', plain.length > 0 && plain.every((f) => /\/idle\/idle_\d{4}\.png$/.test(f.name)), plain.map((f) => f.name).join());
  check('連番（OpenToonz）: 名前.0001.png', toonz.length === plain.length && toonz.every((f) => /\/idle\/idle\.\d{4}\.png$/.test(f.name)), toonz.map((f) => f.name).join());
  const ui = { ...EXPORT_UI_DEFAULT, kind: 'frames' as const, frameNames: 'toonz' as const, animIds: ['idle'] };
  check('画面 → job: 連番のときだけ名前の型を渡す', buildJob(ui, [], { breath: 0, blink: 0, sway: 0 }, [anim]).frameNames === 'toonz'
    && buildJob({ ...ui, kind: 'gif' }, [], { breath: 0, blink: 0, sway: 0 }, [anim]).frameNames === 'plain');
  const fr = [solid(2, 2, [255, 0, 0, 255]), solid(2, 2, [0, 255, 0, 255])];
  const zip = await exportKeyFrames(fr, { kind: 'toonz', fps: 12, loop: true, name: 'run', png: fakePng });
  const z = ascii(zip.files[0].data);
  check('手描きのコマ: OpenToonz の連番は ZIP の中が run.0001.png', zip.files[0].name === 'run-frames.zip' && z.includes('run/run.0001.png') && z.includes('run/run.0002.png') && !z.includes('run_0001'));
  check('手描きのコマ: 書き出しの選び先に OpenToonz がある', KEY_KINDS.some((k) => k.kind === 'toonz'));
}

// ---- セリフの口パク: 動き ----
{
  const mouth = [{ t: 0, tag: 'closed' as const }, { t: 0.15, tag: 'open' as const }, { t: 0.25, tag: 'closed' as const }, { t: 0.57, tag: 'open' as const }];
  const m = lipSyncMotion('front', { name: 'セリフ: こんにちは', duration: 1.08, mouth });
  const tags = m.slotTracks?.[0].tags ?? [];
  check('口パクの動き: 長さ・繰り返さない・口のトラック 1 本', m.duration === 1.08 && !m.loop && m.slotTracks?.length === 1 && m.slotTracks[0].slot === 'mouth');
  check('口パクの動き: 終わりは閉じる', tags.length === 5 && tags[4].t === 1.08 && tags[4].tag === 'closed');
  check('口パクの動き: 時刻で開き・閉じ', sampleAnimation(m, 0.2).slots.mouth?.tag === 'open' && sampleAnimation(m, 0.3).slots.mouth?.tag === 'closed' && sampleAnimation(m, 0.05).slots.mouth?.tag === 'closed');
  check('口パクの動き: 検査に通る', validateAnimation(m).length === 0, validateAnimation(m).join(' / '));
  const back = motionFromJson(motionToJson(m));
  check('口パクの動き: 保存して読み直しても同じ印', JSON.stringify(back.slotTracks) === JSON.stringify(m.slotTracks));
  const long = lipSyncMotion('front', { name: 'x', duration: 31, mouth: [{ t: 25, tag: 'open' }] });
  check('口パクの動き: 20 秒で切る・外の印は落とす', long.duration === 20 && (long.slotTracks?.[0].tags ?? []).every((g) => g.t <= 20));
  check('名前: 先頭 12 文字', lipSyncName('  おはようございます、今日もいい天気ですね ') === 'セリフ: おはようございます、今日…' && lipSyncName('やあ') === 'セリフ: やあ');
  check('WAV の名前: 使えない文字は _', voiceFileName('a/b:c?') === 'a_b_c_.wav' && voiceFileName('  ') === 'セリフ.wav');
}

// ---- セリフの口パク: 口のパーツの準備 ----
{
  let c = emptyCharacter(T, '口', 50, 50);
  check('口の準備: 口が無い', mouthReadiness(c) === 'no-mouth' && mouthReadiness(null) === 'no-mouth');
  const img = solid(2, 2, [0, 0, 0, 255]);
  c = addVariant(c, 'mouth', '基本', img, 0, 0);
  check('口の準備: 開きが無い', mouthReadiness(c) === 'no-open');
  c = addVariant(c, 'mouth', '口_開き', img, 0, 0);
  check('口の準備: 基本と開き = ok（基本が閉じの代わり）', mouthReadiness(c) === 'ok');
}

// ---- セリフの口パク: AI サーバの口（偽の fetch）----
function fakeFetch(script: (url: string, init?: RequestInit) => Response | Promise<Response>): { f: typeof fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return script(url, init);
  }) as typeof fetch;
  return { f, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
{
  const { f } = fakeFetch(() => json({ speakers: [{ name: 'まお', styles: [{ id: 888753760, name: 'ノーマル' }, { id: 'x', name: '壊れ' }] }, { name: '空', styles: [] }] }));
  const sp = await listSpeakers({ baseUrl: 'http://127.0.0.1:5181', fetch: f });
  check('話者: 型のある物だけ・壊れた型は落とす', sp.length === 1 && sp[0].styles.length === 1 && sp[0].styles[0].id === 888753760);

  const wavB64 = btoa('RIFF\0\0\0\0WAVE');
  const { f: f2, calls } = fakeFetch(() => json({ duration: 1.08, mouth: [{ t: 0.15, tag: 'open' }, { t: 0.25, tag: 'closed' }, { t: 9, tag: 'open' }], wav: wavB64 }));
  const r = await synthVoice({ text: ' こんにちは ', speaker: 3, speed: 5 }, { baseUrl: 'http://127.0.0.1:5181/', fetch: f2 });
  const sent = JSON.parse(String(calls[0].init?.body)) as { text: string; speaker: number; speed: number };
  check('声: 本体は JSON・文は前後を詰める・速さは範囲に収める', calls[0].url === 'http://127.0.0.1:5181/api/voice' && sent.text === 'こんにちは' && sent.speaker === 3 && sent.speed === 2);
  check('声: WAV と口の印（長さの外は落とす・最初は 0 秒）', r.wav.type === 'audio/wav' && r.wav.size === 12 && r.mouth.length === 3 && r.mouth[0].t === 0 && r.mouth[1].tag === 'open');

  const { f: f3 } = fakeFetch(() => json({ error: { code: 'engine_missing', message: '声のエンジン（AivisSpeech か VOICEVOX）が起動していません' } }, 503));
  let code = '';
  try { await listSpeakers({ baseUrl: 'http://127.0.0.1:5181', fetch: f3 }); } catch (e) { code = (e as VoiceError).code; }
  check('声: エンジンが無ければ voice_unavailable', code === 'voice_unavailable');
  const { f: f4 } = fakeFetch(() => { throw new TypeError('failed to fetch'); });
  try { await listSpeakers({ baseUrl: 'http://127.0.0.1:5181', fetch: f4 }); } catch (e) { code = (e as VoiceError).code; }
  check('声: AI サーバが無ければ ai_unavailable', code === 'ai_unavailable');
  const { f: f5, calls: c5 } = fakeFetch(() => json({}));
  try { await listSpeakers({ baseUrl: 'http://192.168.0.3:5181', fetch: f5 }); } catch (e) { code = (e as VoiceError).code; }
  check('声: 自分の PC 以外にはつながない', code === 'ai_unavailable' && c5.length === 0);
  try { await synthVoice({ text: '   ', speaker: 1, speed: 1 }, { baseUrl: 'http://127.0.0.1:5181', fetch: f5 }); } catch (e) { code = (e as VoiceError).code; }
  check('声: 空のセリフは送らない', code === 'bad_input' && c5.length === 0);
  const { f: f6 } = fakeFetch(() => new Response('not found', { status: 404 }));
  try { await listSpeakers({ baseUrl: 'http://127.0.0.1:5181', fetch: f6 }); } catch (e) { code = (e as VoiceError).code; }
  check('声: 古い AI サーバ（口が無い）は ai_unavailable', code === 'ai_unavailable');
}
{
  const m = cleanMouth([{ t: 0.3, tag: 'open' }, { t: 0.1, tag: 'open' }, { t: 0.2, tag: 'closed' }, { t: 'x', tag: 'open' }, { t: 0.4, tag: 'wide' }], 1);
  check('口の印の整理: 並べ替え・続けて同じは 1 つ・壊れた物は落とす', JSON.stringify(m) === JSON.stringify([{ t: 0, tag: 'closed' }, { t: 0.1, tag: 'open' }, { t: 0.2, tag: 'closed' }, { t: 0.3, tag: 'open' }]));
}

// ---- ComfyUI への橋渡し ----
{
  const k = (v: number, w = 2) => solid(w, 2, [v, 0, 0, 255]);
  const keys = [k(0), k(100), k(200)];
  const ends = joinSegments(keys, [[k(0), k(50), k(100)], [k(100), k(150), k(200)]], true);
  check('つなぐ（出力に端が入る）: 重なるキーは 1 枚', ends.map((f) => f.data[0]).join() === '0,50,100,150,200');
  const mid = joinSegments(keys, [[k(50)], [k(150)]], false);
  check('つなぐ（出力はあいだだけ）: キーを挟む', mid.map((f) => f.data[0]).join() === '0,50,100,150,200');
  let threw = '';
  try { joinSegments(keys, [[k(50, 4)], [k(150, 4)]], false); } catch (e) { threw = (e as Error).message; }
  check('つなぐ: 大きさが違えばキーを挟まず断る', threw.includes('includes_ends'));
  const big = joinSegments(keys, [[k(0, 4), k(50, 4)], [k(100, 4), k(150, 4)]], true);
  check('つなぐ（端あり）: 出力の大きさのまま', big.length === 3 && big[0].width === 4);

  const { f } = fakeFetch(() => json({ available: true, reason: null, workflows: [
    { id: 'toon', name: 'ToonCrafter', note: 'n', inputs: ['image', 'image2', 'seed', 'zzz'], includes_ends: false },
    { id: 'relight', name: 'IC-Light', inputs: ['image', 'prompt'] },
    { id: '../bad', name: 'x', inputs: ['image'] },
  ] }));
  const r = await listComfyWorkflows({ baseUrl: 'http://127.0.0.1:5181', fetch: f });
  check('ComfyUI の一覧: 形の悪い id は落とす・知らない入力も落とす', r.available && r.workflows.length === 2 && r.workflows[0].inputs.join() === 'image,image2,seed' && r.workflows[0].includesEnds === false && r.workflows[1].includesEnds === true);
  check('ComfyUI の一覧: 中割りに使えるのは絵 2 枚の物だけ', r.workflows.filter(isPairWorkflow).map((w) => w.id).join() === 'toon');
  const { f: down } = fakeFetch(() => { throw new TypeError('x'); });
  const r2 = await listComfyWorkflows({ baseUrl: 'http://127.0.0.1:5181', fetch: down });
  const { f: old } = fakeFetch(() => new Response('', { status: 404 }));
  const r3 = await listComfyWorkflows({ baseUrl: 'http://127.0.0.1:5181', fetch: old });
  const { f: far, calls } = fakeFetch(() => json({}));
  const r4 = await listComfyWorkflows({ baseUrl: 'http://10.0.0.2:5181', fetch: far });
  check('ComfyUI の一覧: AI サーバが無い・古い・外は投げずに使えない扱い', !r2.available && !r3.available && r3.reason!.includes('古い') && !r4.available && calls.length === 0);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
