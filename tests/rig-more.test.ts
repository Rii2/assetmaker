// Run with: node --experimental-strip-types --no-warnings tests/rig-more.test.ts
// 残りの案（docs/assetmaker/more-contract.md）の試験: OpenToonz 向けの連番の名前・セリフの口パク（偽の fetch）・
// 既定の AI（Real-ESRGAN）。外の依存なしで動く。
import { cleanMouth, listSpeakers, synthVoice, VoiceError } from '../src/ai/voice-client.ts';
import { isPairWorkflow, listComfyWorkflows } from '../src/ai/comfy-client.ts';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { addVariant, applySkin, cleanName, emptyCharacter, removeAttachment } from '../src/rig/character.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { activeAttachment, variantTag, wornAlts } from '../src/rig/family.ts';
import { copyName, hueRecipes, makeColorSkins } from '../src/rig/recolor.ts';
import { paletteStale } from '../src/rig/ui-recolor-model.ts';
import type { RGB } from '../src/rig/recolor.ts';
import { solve } from '../src/rig/skeleton.ts';
import { runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { lipSyncMotion, lipSyncName, mouthReadiness, voiceFileName } from '../src/rig/lipsync.ts';
import { motionFromJson, motionToJson } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { bytesOf } from '../src/rig/export/video.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { PngCodec } from '../src/rig/types.ts';
import { buildJob, EXPORT_UI_DEFAULT } from '../src/rig/ui-export-model.ts';
import { exportKeyFrames, joinedCount, joinSegments, KEY_KINDS, MAX_OUT } from '../src/rig/ui-keys-model.ts';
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


// ---- 色違いのスキンと動きの印（口パク・まばたき）----
{
  const red = (): RGBAImage => solid(6, 6, [220, 40, 40, 255]);
  let c = emptyCharacter(T, '色', 100, 100);
  for (const [slot, names] of [['mouth', ['基本', '閉じ', '開き']], ['eyeL', ['基本', '閉じ目']]] as const) {
    for (const n of names) c = addVariant(c, slot, n, red(), 10, 10);
  }
  const sources: RGB[] = [[220, 40, 40]];
  const made = makeColorSkins(c, [{ name: '赤→緑', sources, targets: [[40, 200, 60]] }]);
  const mc = made.character;
  const skin = mc.skins[mc.skins.length - 1];
  check('色違い: 口は基本・閉じ・開きの 3 枚、目は基本・閉じ目の 2 枚が色違いで足される', made.skins === 1 && made.variants === 5
    && mc.slots.mouth.variants.length === 6 && mc.slots.eyeL.variants.length === 4, `variants ${made.variants}`);
  check('色違い: 印は同じ名前で付く（閉じ・開き）', mc.slots.mouth.variants.slice(3).map((v) => v.name).join() === '基本 赤→緑,閉じ 赤→緑,開き 赤→緑');
  check('色違い: スキンが写しの id を持つ（alts）', skin.alts?.mouth?.length === 2 && skin.alts?.eyeL?.length === 1);
  const worn = applySkin(mc, skin.id);
  const greenOf = (item: { attachment: { image: RGBAImage } } | undefined) => !!item && item.attachment.image.data[1] > 150 && item.attachment.image.data[0] < 100;
  const pick = (ch: typeof mc, slot: string, tag: 'closed' | 'open' | null) => solve(ch, T, { bones: {}, slots: { [slot]: { tag } } }).items.find((i) => i.slot === slot);
  for (const tag of [null, 'closed', 'open'] as const) {
    check(`色違い: スキンを着た口は印 ${tag ?? 'なし'} でも緑`, greenOf(pick(worn, 'mouth', tag)));
  }
  check('色違い: スキンを着た目の閉じも緑', greenOf(pick(worn, 'eyeL', 'closed')) && greenOf(pick(worn, 'eyeL', null)));
  check('色違い: スキンを着ていなければ印の口は元の赤のまま', !greenOf(pick(mc, 'mouth', 'closed')) && pick(mc, 'mouth', 'closed')?.attachment.name === '閉じ');
  // 保存・読み込みで alts が残る・古い形（alts なし）も読める
  const png: PngCodec = { async encode(img) { return Uint8Array.from([img.width, img.height]); }, async decode() { return solid(1, 1, [0, 0, 0, 255]); } };
  const back = await unpackCharacter(await packCharacter(mc, T, png), png);
  const bs = back.character.skins[back.character.skins.length - 1];
  check('色違い: .amchar に保存して読み直しても alts が残る', JSON.stringify(bs.alts) === JSON.stringify(skin.alts));
  const old = await unpackCharacter(await packCharacter({ ...mc, skins: mc.skins.map(({ alts: _a, ...rest }) => { void _a; return rest; }) }, T, png), png);
  check('色違い: alts の無い古い .amchar も読める', old.character.skins.every((k) => k.alts === undefined));
  // 絵を消すと alts からも消える
  const gone = removeAttachment(mc, skin.alts!.mouth[0]);
  check('色違い: 写しの絵を消すと alts からも外れる', gone.skins[gone.skins.length - 1].alts?.mouth?.length === 1 && !gone.slots.mouth.variants.some((v: { id: string }) => v.id === skin.alts!.mouth[0]));
  // 上限（24）を数えに入れる: 22 枚入っていると 基本 + 閉じ + 開き の写し（3 枚）が収まらないので、そのスロットは変えない
  let big = emptyCharacter(T, '多', 100, 100);
  for (const n of ['基本', '閉じ', '開き']) big = addVariant(big, 'mouth', n, red(), 0, 0);
  for (let i = 0; i < 19; i++) big = addVariant(big, 'mouth', `ほか${i}`, solid(2, 2, [0, 0, 0, 255]), 0, 0);   // 計 22 枚
  const bm = makeColorSkins(big, [{ name: '緑', sources, targets: [[40, 200, 60]] }]);
  check('色違い: 写しが上限に収まらなければそのスロットは変えない・知らせる', bm.character.slots.mouth.variants.length === 22 && bm.skins === 0 && bm.notes.some((n) => n.includes('24')), bm.notes.join());
  let fit = emptyCharacter(T, '収', 100, 100);
  for (const n of ['基本', '閉じ', '開き']) fit = addVariant(fit, 'mouth', n, red(), 0, 0);
  for (let i = 0; i < 18; i++) fit = addVariant(fit, 'mouth', `ほか${i}`, solid(2, 2, [0, 0, 0, 255]), 0, 0);   // 計 21 枚 + 3 = 24
  const fm = makeColorSkins(fit, [{ name: '緑', sources, targets: [[40, 200, 60]] }]);
  check('色違い: ちょうど 24 枚に収まる時は作る', fm.character.slots.mouth.variants.length === 24 && fm.skins === 1);
}

// ---- WebCodecs の description の写し（byteOffset・byteLength を見る）----
{
  const big = new Uint8Array([9, 9, 1, 2, 3, 9]);
  const view = new Uint8Array(big.buffer, 2, 3);
  check('bytesOf: ビューの範囲だけ写す（buffer 全体ではない）', Array.from(bytesOf(view)).join() === '1,2,3' && Array.from(bytesOf(new DataView(big.buffer, 3, 2))).join() === '2,3');
}

// ---- 色違いのスキン: 印の絵の選び方（まばたき・口パクで元の色に戻らない）----
{
  const RED: RGB = [220, 40, 40], GREEN: RGB = [40, 200, 60], BLUE: RGB = [40, 60, 210], INK: RGB = [20, 20, 20], SEPIA: RGB = [110, 70, 30];
  /** 上半分 a・下半分 b の絵。 */
  const two = (a: RGB, b: RGB): RGBAImage => { const im = solid(6, 6, [...a, 255]); for (let i = im.data.length / 2; i < im.data.length; i += 4) im.data.set(b, i); return im; };
  const make = (names: readonly string[], image: (n: string) => RGBAImage, slot = 'mouth') =>
    names.reduce((x, n) => addVariant(x, slot, n, image(n), 0, 0), emptyCharacter(T, '印', 100, 100));
  const tagged = (x: ReturnType<typeof make>, slot: string, tag: 'closed' | 'open' | null) =>
    activeAttachment(x.slots[slot], tag, wornAlts(x.skins, slot, x.slots[slot]))!;
  const rgb = (a: { image: RGBAImage }) => [...a.image.data.slice(0, 3)].join();
  const wear = (x: ReturnType<typeof make>) => applySkin(x, x.skins[x.skins.length - 1]?.id ?? '');
  const recipe = (name: string, from: RGB, to: RGB) => ({ name, sources: [from, INK], targets: [to, null] });

  // 出している目に変える色が無くても、閉じた目にあれば写す
  const eye = make(['基本', '閉じ目'], (n) => (n === '基本' ? solid(6, 6, [255, 255, 255, 255]) : solid(6, 6, [...RED, 255])), 'eyeL');
  const e1 = makeColorSkins(eye, [{ name: '緑', sources: [RED, [255, 255, 255]], targets: [GREEN, null] }]);
  const ew = wear(e1.character);
  check('色違い: 開いた目に変える色が無くても、閉じた目は色が替わる', e1.skins === 1 && rgb(tagged(ew, 'eyeL', 'closed')) === GREEN.join() && rgb(tagged(ew, 'eyeL', null)) === '255,255,255', rgb(tagged(ew, 'eyeL', 'closed')));

  // 「あ」は名前全体が「あ」の時だけ開き。写しでも開きのまま
  const aa = wear(makeColorSkins(make(['ん', '閉じ', 'あ'], () => solid(6, 6, [...RED, 255])), [recipe('緑', RED, GREEN)]).character);
  check('色違い: 名前が「あ」の口も、写しは開きのまま', rgb(tagged(aa, 'mouth', 'open')) === GREEN.join(), aa.slots.mouth.variants.map((v) => v.name).join());
  check('copyName: 印を変えない（色の名前に印の語があっても・40 字で切れても）', copyName('基本', '緑') === '基本 緑' && variantTag(copyName('あ', '緑')) === 'open'
    && variantTag(copyName('基本', 'あ')) === null && variantTag(copyName('基本', 'とじ色')) === null && variantTag(copyName('開き', '閉じ色')) === 'open' && variantTag(cleanName(copyName('あ'.repeat(1), 'x'.repeat(60)))) === 'open');

  // 色違いを着たまま、別の色を変えてもう 1 つ作る → 口パクの時も着ている色のまま
  const m0 = make(['基本', '閉じ', '開き'], () => two(RED, INK));
  const A = wear(makeColorSkins(m0, [recipe('緑', RED, GREEN)]).character);
  const B = wear(makeColorSkins(A, [{ name: '線', sources: [GREEN, INK], targets: [null, SEPIA] }]).character);
  check('色違い: 着たまま作った 2 つ目も、閉じ・開きで元の色に戻らない', (['closed', 'open'] as const).every((t) => rgb(tagged(B, 'mouth', t)) === GREEN.join()) && B.skins.length === 2, (['closed', 'open'] as const).map((t) => rgb(tagged(B, 'mouth', t))).join(' '));
  // 着ているスキンの写しがその色で変わらない時は、写しをそのまま使う
  const mix = make(['基本', '閉じ'], (n) => (n === '基本' ? two(RED, INK) : solid(6, 6, [...RED, 255])));
  const mA = wear(makeColorSkins(mix, [recipe('緑', RED, GREEN)]).character);
  const mB = wear(makeColorSkins(mA, [{ name: '線', sources: [GREEN, INK], targets: [null, SEPIA] }]).character);
  check('色違い: 変わらない写しは増やさず、着ているスキンの物を使う', rgb(tagged(mB, 'mouth', 'closed')) === GREEN.join() && mB.slots.mouth.variants.length === 5, `${rgb(tagged(mB, 'mouth', 'closed'))} ${mB.slots.mouth.variants.length}`);

  // 写しの写しで上限を埋めない
  const six = makeColorSkins(m0, hueRecipes([RED, GREEN, BLUE], [true, true, true], 6, '色'));
  check('色違い: 3 枚の口で 6 個作ると 3 + 3 × 6 枚（写しの写しを作らない）', six.skins === 6 && six.character.slots.mouth.variants.length === 21, `${six.skins} 個・${six.character.slots.mouth.variants.length} 枚`);
}

// ---- 主な色の欄: 別のキャラクターに替わったら古い ----
{
  const a = emptyCharacter(T, 'a', 10, 10), b = emptyCharacter(T, 'b', 10, 10);
  const st = (character: typeof a | null, canUndo: boolean, canRedo: boolean) => ({ character, canUndo, canRedo });
  check('paletteStale: 替わった・閉じた時だけ true（編集・元に戻すでは閉じない）', paletteStale(st(b, false, false), a) && paletteStale(st(null, false, false), a)
    && !paletteStale(st(a, false, false), a) && !paletteStale(st(b, true, false), a) && !paletteStale(st(b, false, true), a) && !paletteStale(st(b, false, false), null));
}

// ---- ComfyUI の中割り: つないだ後の数を先に出す ----
{
  const k = (): RGBAImage => solid(1, 1, [0, 0, 0, 255]);
  const same = [2, 3, 5].every((n) => [1, 4, 16].every((f) => [true, false].every((ends) =>
    joinedCount(n, f, ends) === joinSegments(Array.from({ length: n }, k), Array.from({ length: n - 1 }, () => Array.from({ length: f }, k)), ends).length)));
  check('joinedCount: joinSegments の実際の数と同じ（9 枚 × 16 コマは 121 で上限を超える）', same && joinedCount(9, 16, true) === 121 && 121 > MAX_OUT);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
