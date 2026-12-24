// Run with: node --experimental-strip-types --no-warnings tests/rig-sounds.test.ts
// 動きに敷いた音を .amchar に入れる・戻す（docs/assetmaker/pro-contract.md §13.1）: WAV の読み書き・包み・worker の口・一覧へ付け直す所・置き場との受け渡し。
import { createProjectClient } from '../src/project/client.ts';
import type { WorkerLike } from '../src/project/client.ts';
import { createProjectHandler } from '../src/project/handler.ts';
import { createGuideStore } from '../src/rig/guide-store.ts';
import type { GuideBackend, StoredGuide } from '../src/rig/guide-store.ts';
import { createRigHandler } from '../src/rig/handler.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { SOUNDS_MAX, int16FromWav, packCharacter, unpackCharacter, wavFromInt16 } from '../src/rig/package.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_EXPORT_DEFAULT, RIG_MAX_MOTIONS } from '../src/rig/types.ts';
import type { MotionSound, PngCodec, RigAnimation, RigReply, RigRequest } from '../src/rig/types.ts';
import { encodeWav } from '../src/scene/mix.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
// 偽の PNG: 大きさ 8 バイト + 画素をそのまま（音の試験なので、絵の圧縮に時間を掛けない）
const png: PngCodec = {
  async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
  async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
};
const RATE = 48000;
let seed = 3;
/** でたらめな音（両端の値も入れる）。 */
const noise = (n: number): Int16Array => { const o = new Int16Array(n); for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1103515245) + 12345) | 0; o[i] = seed >> 16; } o[0] = 32767; if (n > 1) o[1] = -32768; return o; };
const same = (a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): boolean => !!a && !!b && a.length === b.length && Array.prototype.every.call(a, (v: number, i: number) => v === b[i]);
const T = BUILTIN_TEMPLATES[0];
const C = buildMannequin(T);
const mot = (name: string, id: string): RigAnimation => newMotion('front', { name, duration: 1, loop: false, id: `user-${id}` });
const A = mot('あ', 'snd00001'), B = mot('い', 'snd00002'), D = mot('う', 'snd00003');
const sound = (motion: string, channels: Int16Array[], o: Partial<MotionSound> = {}): MotionSound => ({ motion, name: '声', channels, offset: 0, volume: 1, ...o });
const jsonOf = async (bytes: Uint8Array, name: string): Promise<unknown> => { const [e] = await unzip(bytes, { filter: (n) => n === name }); return e ? JSON.parse(new TextDecoder().decode(e.data)) : null; };

console.log('--- WAV ---');
{
  const mono = [noise(999)], stereo = [noise(1000), noise(1000)];
  check('Int16 → WAV → Int16 で 1 標本も変わらない（1 本・2 本）', same(int16FromWav(wavFromInt16(mono))![0], mono[0]) && stereo.every((c, k) => same(int16FromWav(wavFromInt16(stereo))![k], c)));
  // 「音を WAV で保存」と同じ形（2 本の時は 1 バイトも違わない）
  const f = stereo.map((c) => Float32Array.from(c, (v) => Math.max(-1, v / 32767)));
  const mine = stereo.map((c) => Int16Array.from(c, (v) => Math.max(-32767, v)));
  check('2 本の WAV は、mix.ts の encodeWav と同じバイト', same(wavFromInt16(mine), encodeWav([[f[0], f[1]]])));
  const wav = wavFromInt16(mono);
  const edit = (at: number, v: number): Uint8Array => { const b = wav.slice(); new DataView(b.buffer).setUint16(at, v, true); return b; };
  const bad: [string, Uint8Array][] = [['空', new Uint8Array(0)], ['WAV でない', new Uint8Array(100)], ['途中で切れている', wav.slice(0, 500)], ['頭だけ', wav.slice(0, 44)], ['Float', edit(20, 3)], ['3 本', edit(22, 3)], ['44.1 kHz', edit(24, 44100)], ['8 bit', edit(34, 8)], ['音が 0', wavFromInt16([new Int16Array(0)])]];
  const read = bad.filter(([, b]) => int16FromWav(b) !== null).map(([n]) => n);
  check('形の違う WAV は null', read.length === 0, read.join());
  // ほかの道具で書き直した WAV（data の前に別の塊が在る）
  const listed = new Uint8Array(wav.length + 12); listed.set(wav.subarray(0, 36)); listed.set([0x4c, 0x49, 0x53, 0x54, 3, 0, 0, 0, 1, 2, 3, 0], 36); listed.set(wav.subarray(36), 48);
  check('data の前に別の塊が在っても読む', same(int16FromWav(listed)?.[0], mono[0]));
  check('60 秒で切る', int16FromWav(wavFromInt16([new Int16Array(60 * RATE + 5)]))![0].length === 60 * RATE);
}

console.log('--- 包み ---');
{
  const voice = [noise(3000)], bgm = [noise(2000), noise(2000)];
  const sounds = [sound(A.id, voice, { name: 'こんにちは', offset: -0.25, volume: 0.8, text: 'こんにちは、元気？' }), sound(B.id, voice, { name: 'こんにちは', offset: 1.5, volume: 0.3 }), sound(D.id, bgm, { name: '曲' })];
  const bytes = await packCharacter(C, T, png, [A, B, D], undefined, sounds);
  const names = (await unzip(bytes)).map((f) => f.name);
  check('sounds.json と sounds/<番号>.wav が入る・同じ音は WAV を 1 つだけ', names.filter((n) => n.startsWith('sounds')).join() === 'sounds.json,sounds/1.wav,sounds/2.wav', names.filter((n) => n.startsWith('sounds')).join());
  check('sounds.json の形', JSON.stringify(await jsonOf(bytes, 'sounds.json')) === JSON.stringify([
    { motion: A.id, file: 'sounds/1.wav', name: 'こんにちは', offset: -0.25, volume: 0.8, text: 'こんにちは、元気？' }, { motion: B.id, file: 'sounds/1.wav', name: 'こんにちは', offset: 1.5, volume: 0.3 }, { motion: D.id, file: 'sounds/2.wav', name: '曲', offset: 0, volume: 1 }]));
  const r = await unpackCharacter(bytes, png);
  check('開くと、音が 1 標本も変わらず、名前・ずれ・音量・文も同じ', r.sounds.length === 3 && r.sounds.every((s, i) => { const w = sounds[i]; return s.motion === w.motion && s.name === w.name && s.offset === w.offset && s.volume === w.volume && s.text === w.text && s.channels.length === w.channels.length && s.channels.every((c, k) => same(c, w.channels[k])); }));
  check('同じ音を敷いた動きどうしは、同じ配列を指す', r.sounds[0].channels[0] === r.sounds[1].channels[0] && r.sounds[0].channels[0] !== r.sounds[2].channels[0]);

  const plain = await packCharacter(C, T, png, [A, B]);
  check('音が無ければ、中身は 1 バイトも変わらない（音の項目を書かない）', same(plain, await packCharacter(C, T, png, [A, B], undefined, [])) && !(await unzip(plain)).some((f) => f.name.startsWith('sounds')) && (await unpackCharacter(plain, png)).sounds.length === 0);
  check('入らない動きの音だけなら、それも書かない（よその id・組み込みの動き）', same(plain, await packCharacter(C, T, png, [A, B], undefined, [sound('walk', voice), sound(D.id, voice), sound(A.id, [])])));
  check('音の項目は後ろに足すだけ（前の版が読む所は同じ）', names.slice(0, 3).join() === 'character.json,template.json,motions.json' && names.at(-1) === 'sounds/2.wav');

  // 壊れた・変な包み
  const files = await unzip(bytes);
  const enc = new TextEncoder();
  const swap = (o: Record<string, Uint8Array | null>): Uint8Array => zipStore(files.flatMap((f) => (f.name in o ? (o[f.name] ? [{ name: f.name, data: o[f.name]! }] : []) : [f])));
  const open = async (b: Uint8Array): Promise<string> => { const x = await unpackCharacter(b, png); return x.character.name === C.name && x.motions.length === 3 ? x.sounds.map((s) => s.name).join() : '×'; };
  check('1 本の WAV が壊れていても、ほかの音・動き・キャラクターは開く', await open(swap({ 'sounds/1.wav': new Uint8Array(50) })) === '曲' && await open(swap({ 'sounds/1.wav': null })) === '曲');
  const at = (() => { const key = enc.encode('sounds/1.wavRIFF'); for (let i = 0; i < bytes.length; i++) if (key.every((v, k) => bytes[i + k] === v)) return i + key.length + 100; return -1; })();
  const crc = bytes.slice(); crc[at] ^= 1;
  check('CRC の合わない音は、その音だけを落とす', await open(crc) === '曲');
  check('大きすぎる音は、その音だけを落とす', await open(swap({ 'sounds/1.wav': new Uint8Array(12 * 1024 * 1024) })) === '曲');
  check('sounds.json が壊れている・無い・配列でない時は、音だけが無い', await open(swap({ 'sounds.json': enc.encode('{{') })) === '' && await open(swap({ 'sounds.json': null })) === '' && await open(swap({ 'sounds.json': enc.encode('{"a":1}') })) === '');
  const list = (x: unknown[]): Uint8Array => swap({ 'sounds.json': enc.encode(JSON.stringify(x)) });
  const one = { motion: D.id, file: 'sounds/2.wav', name: '曲', offset: 0, volume: 1 };
  check('知らない動き・ほかの項目を指す物・形の違う物は捨てる', await open(list([null, 3, { ...one, motion: 'user-zzzz' }, { ...one, file: 'character.json' }, { ...one, file: '../sounds/2.wav' }, { ...one, name: 3 }, { ...one, offset: 'a' }, { ...one, volume: null }])) === '');
  check('同じ動きの音は 1 つだけ', await open(list([one, { ...one, name: '2 つ目' }])) === '曲');
  const far = (await unpackCharacter(list([{ ...one, offset: -999, volume: 7 }, { ...one, motion: A.id, offset: 999, volume: -1 }]), png)).sounds;
  check('ずれ・音量は範囲に収める（-60〜20・0〜1）', far[0].offset === -60 && far[0].volume === 1 && far[1].offset === 20 && far[1].volume === 0);
}

console.log('--- 大きさの上限 ---');
{
  // 60 秒・2 本 = 11 MB。中身は同じ所を少しずつずらして見るだけ（標本を作るのに時間を掛けない）
  const N = 60 * RATE, base = noise(N + 64), most = Math.floor(SOUNDS_MAX / (N * 4 + 44));
  const own = Array.from({ length: most + 3 }, (_, i) => mot(`長い${i}`, `big${String(i).padStart(5, '0')}`));
  const sounds = own.map((m, i) => (i === most + 2 ? sound(m.id, [noise(100)], { name: '短い' }) : sound(m.id, [base.subarray(i, i + N), base.subarray(i + 32, i + 32 + N)])));
  let told = '';
  const bytes = await packCharacter(C, T, png, own, (m, s) => { told = `${m}/${s}`; }, sounds);
  const r = await unpackCharacter(bytes, png);
  check('音の合計 256 MB を超える分は入れず、数を返す・後ろの小さい音は入る・保存した物は全部開ける', told === '0/2' && r.sounds.length === most + 1 && r.sounds.at(-1)!.name === '短い' && r.motions.length === own.length && bytes.length < 480 * 1024 * 1024, `${told}・${r.sounds.length} 本・${(bytes.length / 1048576).toFixed(0)} MB`);
}

console.log('--- worker の口 ---');
{
  const out: { r: RigReply; transfer: Transferable[] }[] = [];
  const h = createRigHandler({ png, post: (r, transfer) => { if (r.type !== 'progress') out.push({ r, transfer: transfer ?? [] }); } });
  let id = 0;
  type Body = RigRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
  const call = async (b: Body) => { await h.handle({ ...b, id: ++id } as RigRequest); return out.at(-1)!; };
  const ch = [noise(500)];
  const pack = async (guides?: MotionSound[]) => (await call({ type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'package' }, character: C, template: T, animations: [A, B], ...(guides ? { guides } : {}) })).r;
  const p = await pack([sound(A.id, ch), sound(B.id, ch)]);
  const u = await call({ type: 'unpack', bytes: p.type === 'files' ? p.files[0].data : new Uint8Array(0) });
  const got = u.r.type === 'unpacked' ? u.r.sounds : undefined;
  check('書き出し（package）の guides が入り、unpack の sounds に返る', got?.length === 2 && same(got[0].channels[0], ch[0]) && p.type === 'files' && p.notes === undefined);
  check('音のバッファは、コピーせずに渡す', !!got && u.transfer.includes(got[0].channels[0].buffer as ArrayBuffer) && new Set(u.transfer).size === u.transfer.length);
  const q = await pack();
  const w = await call({ type: 'unpack', bytes: q.type === 'files' ? q.files[0].data : new Uint8Array(0) });
  check('音が無い包みの返事には、sounds が無い（前と同じ形）', w.r.type === 'unpacked' && !('sounds' in w.r));

  // 作品ファイル（.amproj）の worker
  const client = createProjectClient(() => {
    const wk: WorkerLike = { onmessage: null, onerror: null, terminate() {}, postMessage(m) { const c = structuredClone(m); queueMicrotask(() => { void ph.handle(c); }); } };
    const ph = createProjectHandler({ png, zlib: { deflate: async (b) => b, inflate: async (b) => b }, post: (r) => wk.onmessage?.({ data: structuredClone(r) }) });
    return wk;
  });
  const stereo = [noise(400), noise(400)];
  let notes: string[] | null = null;
  const via = await client.packCharacter('rig', { character: C, template: T, motions: [A, B, D], sounds: [sound(A.id, ch, { offset: 2 }), sound(B.id, ch), sound(D.id, stereo)] }, (n) => { notes = n; });
  check('.amproj の道でも、中身は同じバイト（同じ音は WAV を 1 つ）', same(via, await packCharacter(C, T, png, [A, B, D], undefined, [sound(A.id, ch, { offset: 2 }), sound(B.id, ch), sound(D.id, stereo)])) && notes === null);
  const big = { ...A, name: 'x'.repeat(24 * 1024 * 1024 + 10) };
  await client.packCharacter('rig', { character: C, template: T, motions: [big, B] }, (n) => { notes = n; });
  check('入らなかった物は、.amchar と同じ文で知らせる', String(notes) === '自分の動きのうち 1 個は大きすぎて入りませんでした', String(notes));
}

console.log('--- 一覧へ足す時の id ---');
{
  const store = createRigStore({ templates: [...BUILTIN_TEMPLATES] } as Parameters<typeof createRigStore>[0]);
  store.addMotion(A, '足す');
  store.addMotion({ ...B, name: '変えた' }, '足す');
  const map = new Map<string, string>();
  let inList = true;
  const twin = { ...A, id: 'user-snd00009' };
  const n = store.importMotions([A, B, D, twin], '開く', (from, to) => { map.set(from, to); inList &&= store.motions.some((m) => m.id === to); });
  check('onId: 足した物は新しい id・同じ中身で飛ばした物は今ある id', n === 2 && map.get(A.id) === A.id && map.get(D.id) === D.id && map.get(twin.id) === A.id && map.get(B.id) !== B.id && store.motions.find((m) => m.id === map.get(B.id))?.name === B.name, JSON.stringify([...map]));
  check('onId は、一覧に入ってから呼ぶ', inList);
  const again: string[] = [];
  check('足す物が無くても、今ある id を知らせる', store.importMotions([A, D], '開く', (_, to) => again.push(to)) === 0 && again.join() === `${A.id},${D.id}`);
  for (let i = 0; store.motions.length < RIG_MAX_MOTIONS; i++) store.addMotion(mot(`詰め${i}`, `fil${String(i).padStart(5, '0')}`), '足す');
  const full: string[] = [];
  store.importMotions([mot('入らない', 'snd00077'), A], '開く', (from) => full.push(from));
  check('一覧がいっぱいで入らなかった物は知らせない・もう在る物は知らせる', full.join() === A.id && store.motions.length === RIG_MAX_MOTIONS);
}

console.log('--- 置き場との受け渡し ---');
{
  const map = new Map<string, StoredGuide>();
  const backend: GuideBackend = { all: async () => [...map.values()].map((g) => structuredClone(g)), put: async (g) => { map.set(g.id, structuredClone(g)); }, remove: async (id) => { map.delete(id); } };
  const s = createGuideStore({ backend });
  await s.ready;
  const Real = globalThis.Float32Array;
  let made = 0;
  globalThis.Float32Array = class extends Real { constructor(n: number) { super(n); made++; } } as unknown as Float32ArrayConstructor;
  const ch = [noise(5000)];
  const seen: string[] = [];
  s.subscribe((id) => seen.push(id));
  s.lay([sound('a', ch, { offset: -1.5, volume: 0.4, text: '文' }), sound('b', ch)]);
  s.copy('a', 'c');
  await new Promise((r) => setTimeout(r, 30));
  const out = s.sounds(['a', 'none', 'b', 'c']);
  globalThis.Float32Array = Real;
  check('敷く・写す・書く・取り出すで、音を Float32 に戻さない', made === 0 && map.size === 3 && seen.join() === 'a,b,c', `${made}`);
  check('取り出した物は、敷いた物と同じ（音の無い動きは飛ばす・同じ音は同じ配列）', out.map((x) => x.motion).join() === 'a,b,c' && out.every((x) => x.channels[0] === ch[0]) && out[0].offset === -1.5 && out[0].volume === 0.4 && out[0].text === '文' && !('text' in out[1]));
  check('置き場にも、同じ標本で残る', same(map.get('a')!.channels[0], ch[0]));
  // 使って（Float32 に戻して）から取り出しても、同じ標本
  const back = createGuideStore({ backend });
  await back.ready;
  void back.get('b')!.pcm;
  const again = back.sounds(['a', 'b', 'c']);
  const kept = Int16Array.from(ch[0], (v) => Math.max(-32767, v)); // 画面で作る音に -32768 は無い
  check('開き直した後も、同じ音は 1 つにまとまる・鳴らした後に取り出しても標本は同じ', again.every((x) => x.channels[0] === again[0].channels[0]) && same(again[0].channels[0], kept) && back.get('a')!.pcm === back.get('c')!.pcm);
}

console.log(failures ? `\n${failures} 件失敗（${passes} 件成功）` : `\nすべて成功（${passes} 件）`);
process.exit(failures ? 1 : 0);
