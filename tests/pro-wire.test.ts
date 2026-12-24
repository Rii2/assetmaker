// Run with: node --experimental-strip-types --no-warnings tests/pro-wire.test.ts
// プロ向けの強化の配線（docs/assetmaker/pro-ui-spec.md §1）: 音の置き場・キーの選び・口の設定・動画の選び。
// mouthForVoice（§1.4）の試験は、src/voice の後で src/ai/mouth.ts を作る担当が足す。
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createGuideStore, packGuide, unpackGuide, GUIDE_MAX_LENGTH, GUIDE_MAX_SAMPLES, GUIDE_MAX_SECONDS } from '../src/rig/guide-store.ts';
import type { GuideBackend, GuideChannel, StoredGuide } from '../src/rig/guide-store.ts';
import { anyRefId, createKeySelection } from '../src/rig/key-selection.ts';
import { onVoiceProfile, readMouthOptions, readVoiceProfile, saveMouthOptions, saveVoiceProfile } from '../src/rig/voice-prefs.ts';
import type { AnyRef } from '../src/rig/pose-types.ts';
import type { RigGuide } from '../src/rig/ui-types.ts';
import { MOUTH_OPTIONS } from '../src/voice/types.ts';
import type { VowelProfile } from '../src/voice/types.ts';
import * as E from '../src/scene/edit.ts';
import type { Pcm } from '../src/scene/mix.ts';
import { addMannequin } from '../src/scene/sample.ts';
import { createSceneStore } from '../src/scene/store.ts';
import type { Pick } from '../src/scene/store.ts';
import type { ActorItem, Cut, SceneProject } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const RATE = 48000;
const guide = (samples: number, o: Partial<RigGuide> = {}, channels = 1): RigGuide => ({
  name: '声',
  pcm: { channels: Array.from({ length: channels }, (_, c) => Float32Array.from({ length: samples }, (_, i) => Math.sin(i * 0.37 + c))), length: samples },
  offset: 0, volume: 1, ...o,
});
/** IndexedDB の代わり。broken = どれも失敗する（壊れている・一杯）。 */
function memory(initial: unknown[] = [], broken = false): GuideBackend & { map: Map<string, StoredGuide> } {
  const map = new Map<string, StoredGuide>((initial as StoredGuide[]).map((g) => [g.id, g]));
  const fail = () => Promise.reject(new Error('quota'));
  return {
    map,
    all: broken ? fail : async () => [...map.values()].map((g) => structuredClone(g)),
    put: broken ? fail : async (g) => { map.set(g.id, structuredClone(g)); },
    remove: broken ? fail : async (id) => { map.delete(id); },
  };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 書き込みの順番待ちが終わるまで。 */
const settled = () => wait(10);
/** 書いたばかりの物を、もう一度書き終えるまで（同じ音を続けて書く時は、300 ms の間をあける）。 */
const rewritten = () => wait(600);

// ---- 音の往復 ----
{
  const g = guide(4000, { offset: -1.5, volume: 0.6, text: 'こんにちは' }, 2);
  g.pcm.channels[0][0] = 1; g.pcm.channels[0][1] = -1; g.pcm.channels[0][2] = 0;
  const packed = packGuide('m1', g, 5);
  const back = unpackGuide(structuredClone(packed));
  let worst = 0;
  back?.guide.pcm.channels.forEach((c, k) => c.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - g.pcm.channels[k][i])); }));
  check('音は Int16 で持ち、Float32 に戻す', packed.channels[0] instanceof Int16Array && back?.guide.pcm.channels[0] instanceof Float32Array);
  check('往復の丸めの差は 1/32768 以下', worst <= 1 / 32768, worst.toExponential(2));
  check('往復で id・名前・時刻・ずれ・音量・文・長さ・本数が残る', back?.id === 'm1' && back.at === 5 && back.guide.name === '声' && back.guide.offset === -1.5 && back.guide.volume === 0.6 && back.guide.text === 'こんにちは' && back.guide.pcm.length === 4000 && back.guide.pcm.channels.length === 2);
}

// ---- 壊れた記録 ----
{
  const ok = packGuide('x', guide(10), 1);
  const bad: unknown[] = [null, 1, 'a', {}, { ...ok, id: '' }, { ...ok, id: 3 }, { ...ok, name: undefined }, { ...ok, rate: 44100 }, { ...ok, channels: [] }, { ...ok, channels: [[1, 2]] },
    { ...ok, channels: [new Int16Array(3), new Int16Array(4)] }, { ...ok, channels: [new Int16Array(3), new Int16Array(3), new Int16Array(3)] }, { ...ok, channels: [new Int16Array(0)] },
    { ...ok, offset: NaN }, { ...ok, volume: '1' }, { ...ok, at: undefined }];
  const wrong = bad.map((v, i) => (unpackGuide(v) === null ? -1 : i)).filter((i) => i >= 0);
  check('壊れた記録は null', wrong.length === 0, wrong.join());
}

// ---- ほかの窓が敷いた音（契約 §13.5）----
{
  const back = memory(); const ends: GuideChannel[] = []; let held: (() => void)[] | null = null;
  /** 送った窓には届かない合図（BroadcastChannel の代わり）。 */
  const line = (): GuideChannel => {
    const me: GuideChannel = { onmessage: null, close: () => {}, postMessage: (id) => { for (const c of ends) if (c !== me) { const go = (): void => c.onmessage?.({ data: id } as MessageEvent); if (held) held.push(go); else queueMicrotask(go); } } };
    ends.push(me); return me;
  };
  back.map.set('old', packGuide('old', guide(50), 1));
  const A = createGuideStore({ backend: back, channel: line() }), B = createGuideStore({ backend: back, channel: line() }); await Promise.all([A.ready, B.ready]);
  const seen: string[] = []; B.subscribe((id) => seen.push(id));
  A.set('m1', guide(100, { offset: 0.5, text: 'やあ' })); await settled();
  check('ほかの窓で敷いた音が、開き直さなくても載る（知らせも出る）', B.get('m1')?.offset === 0.5 && B.get('m1')?.text === 'やあ' && B.sounds(['m1'])[0]?.channels[0].length === 100 && seen.join() === 'm1', seen.join());
  const pcm = B.get('m1')!.pcm; A.set('m1', { ...A.get('m1')!, offset: 2 }); await rewritten();
  check('ずれだけを直した時は、同じ音のまま（波形を作り直さない）', B.get('m1')?.offset === 2 && B.get('m1')?.pcm === pcm);
  A.set('old', null); await settled(); check('ほかの窓で消した音は、こちらでも消える', B.get('old') === null && !back.map.has('old'));
  B.set('m1', { ...B.get('m1')!, offset: -1 }); A.set('m2', guide(10)); A.set('m1', guide(30, { offset: 9 })); await rewritten();
  check('この窓で触った音は替えない・ほかの音は載る', B.get('m1')?.offset === -1 && !!B.get('m2'), String(B.get('m1')?.offset));
  held = []; A.set('m3', guide(20, { offset: 1 })); await settled(); B.set('m3', guide(20, { offset: 5 })); for (const go of held) go(); held = null; await settled();
  check('合図を待つ間に、この窓で触った音も替えない', B.get('m3')?.offset === 5);
  back.map.set('m4', packGuide('m4', guide(5), 99)); back.map.set('m5', { ...packGuide('m5', guide(5), 99), rate: 1 as never }); await B.load(['m4', 'm5', 'nothing']);
  check('load: 頼んだ物を読む・壊れた記録や無い物は載せない', !!B.get('m4') && B.get('m5') === null && B.get('nothing') === null);
  const puts = back.map.size; await settled(); check('受けただけの音を、置き場へ書き直さない', back.map.size === puts && back.map.get('m4')?.at === 99);
  A.dispose(); B.dispose();
}

// ---- 上限（1 本の中身）----
{
  const long = packGuide('a', guide((GUIDE_MAX_SECONDS + 1) * RATE, { offset: -100, volume: 3 }, 3), 1);
  check('2 本まで・60 秒で切る', long.channels.length === 2 && long.channels[0].length === GUIDE_MAX_SECONDS * RATE);
  check('offset は -60〜20・volume は 0〜1', long.offset === -60 && long.volume === 1 && packGuide('a', guide(1, { offset: 50, volume: -1 }), 1).offset === 20 && packGuide('a', guide(1, { volume: -1 }), 1).volume === 0);
  const s = createGuideStore({ backend: null });
  s.set('a', guide(10, {}, 3));
  s.set('b', guide(0));
  check('set もすぐに上限を掛ける（音の無い物は持たない）', s.get('a')?.pcm.channels.length === 2 && s.get('b') === null);
  const pcm = s.get('a')!.pcm;
  s.set('a', { ...s.get('a')!, offset: 1, volume: 0.5 });
  check('ずれと音量だけを変えても pcm は同じ物（波形の作り置きをそのまま使える）', s.get('a')!.pcm === pcm && s.get('a')!.offset === 1);
}

// ---- 置き場の動き ----
{
  const back = memory();
  const s = createGuideStore({ backend: back });
  await s.ready;
  const seen: string[] = [];
  const off = s.subscribe((id) => seen.push(id));
  s.set('a', guide(100));
  check('set はすぐ画面に効く（同期）・知らせる', s.get('a')?.pcm.length === 100 && seen.join() === 'a');
  s.copy('a', 'b');
  s.copy('nothing', 'c');
  check('copy で音が写る（無い物からは何もしない）', s.get('b')?.pcm.length === 100 && s.get('c') === null && seen.join() === 'a,b');
  await settled();
  check('保存は後から', [...back.map.keys()].join() === 'a,b');
  s.set('a', null);
  await settled();
  check('set(null) で消える', s.get('a') === null && [...back.map.keys()].join() === 'b' && seen.join() === 'a,b,a');
  off();
  s.set('z', guide(1));
  check('外した聞き手には知らせない', seen.length === 3);

  await settled();
  const again = createGuideStore({ backend: back });
  await again.ready;
  check('開き直すと読める', again.get('b')?.pcm.length === 100 && again.get('z')?.pcm.length === 1);
}

// ---- 同じ動きへ続けて入れる（ずらす・音量を引く間は、毎コマ set が来る）----
{
  const back = memory();
  let puts = 0;
  const slow: GuideBackend = { ...back, put: async (g) => { puts++; await new Promise((r) => setTimeout(r, 20)); await back.put(g); } };
  const s = createGuideStore({ backend: slow });
  await s.ready;
  s.set('a', guide(10));
  await wait(5); // 1 回目を書いている途中
  for (let i = 1; i <= 60; i++) s.set('a', { ...s.get('a')!, offset: i / 10 });
  s.set('b', guide(3));
  await rewritten();
  check('書いている間に何度入れても、次に書くのは最後の 1 回だけ', puts === 3 && back.map.get('a')?.offset === 6 && back.map.get('b')?.channels[0].length === 3, `書いた回数 ${puts}（a の 1 回目・a の最後・b）`);
  s.set('a', null);
  s.set('a', guide(4));
  s.set('b', guide(5));
  s.set('b', null);
  await rewritten();
  check('消してすぐ入れる・入れてすぐ消す: 最後の状態が残る', back.map.get('a')?.channels[0].length === 4 && !back.map.has('b') && s.get('a')?.pcm.length === 4 && s.get('b') === null);

  // 書くのが速い置き場でも、引いている間に毎回は書かない（20 秒の音を 2 秒引くと、毎回書けば 250 MB になる）
  puts = 0;
  const quick: GuideBackend = { ...back, put: async (g) => { puts++; await back.put(g); } };
  const d = createGuideStore({ backend: quick });
  await d.ready;
  d.set('drag', guide(10));
  const t0 = performance.now();
  let n = 0;
  while (performance.now() - t0 < 700) { d.set('drag', { ...d.get('drag')!, offset: ++n / 100 }); await wait(8); }
  const during = puts;
  await rewritten();
  check('引いている間は間をあけて書く・終わったら最後の値を書く', n >= 10 && during >= 2 && during <= 4 && puts <= during + 1 && Math.abs(back.map.get('drag')!.offset - n / 100) < 1e-9, `set ${n} 回・引いている間に書いた回数 ${during}・全部で ${puts}`);
}

// ---- exists ----
{
  const back = memory([packGuide('keep', guide(5), 1), packGuide('gone', guide(5), 2), { id: 'broken', at: 3 }]);
  const s = createGuideStore({ backend: back, exists: (id) => id !== 'gone' });
  await s.ready;
  await settled();
  check('読み込みの時、もう無い動きの音を捨てる', s.get('keep') !== null && s.get('gone') === null && !back.map.has('gone'));
  check('読めない記録は使わない（消さない）', s.get('broken') === null && back.map.has('broken'));

  // 前回の控えが残っている: 続きを開くと、一覧に無い動きが同じ id で戻る
  const held = memory([packGuide('keep', guide(5), 1), packGuide('gone', guide(5), 2)]);
  const h = createGuideStore({ backend: held, exists: (id) => id === 'keep', hold: Promise.resolve(true) });
  await h.ready;
  await settled();
  check('hold の間は、もう無い動きの音も捨てない', h.get('gone')?.pcm.length === 5 && held.map.has('gone'));
  const free = createGuideStore({ backend: held, exists: (id) => id === 'keep', hold: Promise.resolve(false) });
  await free.ready;
  await settled();
  check('hold が外れたら捨てる', free.get('gone') === null && !held.map.has('gone') && held.map.has('keep'));
  const unsure = memory([packGuide('keep', guide(5), 1), packGuide('gone', guide(5), 2)]);
  const u = createGuideStore({ backend: unsure, exists: (id) => id === 'keep', hold: Promise.reject(new Error('調べられない')) });
  await u.ready;
  await settled();
  check('hold を調べられない時は捨てない・音は読める', u.get('keep') !== null && u.get('gone') !== null && unsure.map.size === 2);
}

// ---- 読み込んだ音は、使う時に戻す ----
{
  const s = createGuideStore({ backend: memory([packGuide('a', guide(100, { text: '文' }, 2), 1)]) });
  await s.ready;
  const Real = globalThis.Float32Array;
  let made = 0;
  globalThis.Float32Array = class extends Real { constructor(n: number) { super(n); made++; } } as unknown as Float32ArrayConstructor;
  const g = s.get('a');
  const before = made;
  const first = g?.pcm;
  const after = made;
  const again = s.get('a')?.pcm;
  globalThis.Float32Array = Real;
  check('有る無し・名前・ずれを見るだけでは、音を Float32 に戻さない', g !== null && g.name === '声' && g.text === '文' && before === 0 && after === 2, `見るだけ ${before} 本・使った時 ${after} 本`);
  check('戻すのは 1 回だけ', again === first && first?.length === 100 && made === 2);
}

// ---- 敷ける音の量（違う音の合計・pro-contract.md §13.2）----
{
  const FULL = GUIDE_MAX_SAMPLES / (GUIDE_MAX_LENGTH * 2); // 60 秒・2 本なら 40
  // 60 秒・2 本の、違う音。標本は同じ所を少しずつずらして見るだけ（40 本ぶんを本当に作ると 460 MB になる）
  const base = Int16Array.from({ length: GUIDE_MAX_LENGTH + 64 }, (_, i) => (i * 7919) % 30011);
  const ints = (i: number) => [base.subarray(i, i + GUIDE_MAX_LENGTH), base.subarray(i + 1, i + 1 + GUIDE_MAX_LENGTH)];
  const record = (id: string, i: number, at: number): StoredGuide => ({ id, name: id, rate: 48000, channels: ints(i), offset: 0, volume: 1, at });
  const f32 = new Float32Array(GUIDE_MAX_LENGTH);
  const long = (name = '声'): RigGuide => ({ name, pcm: { channels: [f32, f32], length: GUIDE_MAX_LENGTH }, offset: 0, volume: 1 });
  /** 写しを作らない置き場。 */
  const shelf = (list: StoredGuide[]) => { const map = new Map(list.map((g) => [g.id, g])); const b: GuideBackend = { all: async () => [...map.values()], put: async (g) => { map.set(g.id, g); }, remove: async (id) => { map.delete(id); } }; return { map, b }; };
  check('上限は 60 秒・2 本 × 40 の標本', GUIDE_MAX_SAMPLES === 230_400_000 && FULL === 40);

  const back = shelf(Array.from({ length: FULL + 3 }, (_, i) => record(`m${i}`, i, 1000 + i)));
  const lost: string[] = [];
  const s = createGuideStore({ backend: back.b, current: () => 'm0', onDrop: (ids) => lost.push(ids.join()) });
  await s.ready;
  await settled();
  check('読み込みで量を超えたら古い順に捨てる（開いている動きは残す）・消えた動きを知らせる', back.map.size === FULL && s.get('m0') !== null && s.get('m1') === null && s.get('m3') === null && s.get('m4') !== null && lost.join('/') === 'm1,m2,m3', lost.join('/'));
  s.set('new', long());
  await settled();
  check('足して超えたら、次に古い物を捨てて知らせる', back.map.size === FULL && s.get('new') !== null && s.get('m4') === null && s.get('m0') !== null && lost[1] === 'm4');

  // 数では決めない: 短い声なら 200 個でも・複製なら何個でも
  const many: string[] = [];
  const n = createGuideStore({ backend: null, onDrop: (ids) => many.push(...ids) });
  for (let i = 0; i < 200; i++) n.set(`s${i}`, { ...long(), pcm: { channels: [f32.subarray(0, 20 * RATE)], length: 20 * RATE } });
  check('20 秒の声を 200 個の動きに付けても、どれも残る', many.length === 0 && Array.from({ length: 200 }, (_, i) => n.get(`s${i}`)).every(Boolean));
  const c = createGuideStore({ backend: null, onDrop: (ids) => many.push(...ids) });
  c.set('c0', long());
  for (let i = 1; i < 200; i++) c.copy('c0', `c${i}`);
  c.set('c5', { ...c.get('c5')!, offset: 3 });
  check('複製（同じ音）は、何個在っても 1 つと数える・ずらしても同じ', many.length === 0 && Array.from({ length: 200 }, (_, i) => c.get(`c${i}`)).every(Boolean));
  // 複製は、置き場では別の記録。開き直しても 1 つにまとまり、量を超えない
  const twins = shelf(Array.from({ length: 60 }, (_, i) => ({ ...record(`t${i}`, 0, i + 1), channels: ints(0).map((x) => x.subarray(0)) })));
  const t0 = performance.now();
  const w = createGuideStore({ backend: twins.b, onDrop: (ids) => many.push(...ids) });
  await w.ready;
  const took = performance.now() - t0;
  await settled();
  check('開き直した後も、複製した音は 1 つと数える', many.length === 0 && twins.map.size === 60 && new Set(w.sounds(['t0', 't30', 't59']).map((x) => x.channels[0])).size === 1, `60 秒・2 本を 60 個くらべて ${took.toFixed(0)} ms`);

  // 消した動きの音は、元に戻せるように残してある。量を超えたら、今ある動きの音より先に、黙って捨てる
  const alive = new Set(Array.from({ length: FULL }, (_, i) => `m${i}`));
  const told: string[] = [];
  const t = createGuideStore({ backend: null, exists: (id) => alive.has(id), onDrop: (ids) => told.push(...ids) });
  for (const id of alive) t.set(id, long());
  t.copy('m9', 'm9b'); alive.add('m9b');
  alive.delete('m9'); alive.delete('m12');
  t.set('later', long()); // 動きの一覧に入るより先に、音を入れた
  check('量を超えたら、消した動きの音から黙って捨てる（今ある動きと、今入れた物は残す・複製が生きている音は捨てない）', t.get('m12') === null && t.get('m9') !== null && t.get('later') !== null && [...alive].every((id) => t.get(id) !== null) && told.length === 0, told.join());
  alive.add('later');
  t.set('m13', { ...t.get('m13')!, offset: 1 }); t.copy('m0', 'm0b'); alive.add('m0b'); // m0 の音は、たった今触った
  t.set('later2', long());
  check('それでも超えたら、最後に触ったのが古い音から。同じ音を敷いた動きは、まとめて知らせる', t.get('m1') === null && t.get('m0') !== null && t.get('m0b') !== null && told.join() === 'm1', told.join());
  // いっぺんに敷く（.amchar を開いた）: 入れた物どうしでは捨てず、知らせは 1 回
  told.length = 0; let calls = 0;
  const u = createGuideStore({ backend: null, onDrop: (ids) => { calls++; told.push(...ids); } });
  for (let i = 0; i < FULL - 1; i++) u.set(`o${i}`, long());
  u.lay([0, 1, 2].map((i) => ({ motion: `n${i}`, name: 'n', channels: ints(i), offset: 0, volume: 1 })));
  check('いっぺんに敷いて超えた時: 敷いた物は全部残り、古い物から捨てて 1 回で知らせる', calls === 1 && told.join() === 'o0,o1' && [0, 1, 2].every((i) => u.get(`n${i}`) !== null), told.join());
}

// ---- 読み込みの途中・置き場が壊れている ----
{
  const back = memory([packGuide('a', guide(5), 1), packGuide('b', guide(5), 2)]);
  const s = createGuideStore({ backend: back });
  s.set('a', guide(9));
  s.set('b', null);
  s.copy('a', 'c');
  await s.ready;
  await settled();
  check('読み込みの前に触った物は、古い保存で上書きしない', s.get('a')?.pcm.length === 9 && s.get('b') === null && s.get('c')?.pcm.length === 9);

  const broken = createGuideStore({ backend: memory([], true) });
  await broken.ready;
  broken.set('a', guide(7));
  await settled();
  check('置き場が壊れている・一杯でも画面では使える', broken.get('a')?.pcm.length === 7);

  // 保存できなかった知らせ（続けて失敗しても 1 回・保存できたら、また知らせる）
  const inner = memory();
  let full = true;
  let told = 0;
  const f = createGuideStore({ backend: { ...inner, put: (g) => (full ? Promise.reject(new Error('quota')) : inner.put(g)) }, onFail: () => { told++; } });
  await f.ready;
  f.set('a', guide(7)); f.set('b', guide(7));
  await settled();
  const once = told;
  full = false;
  f.set('c', guide(7));
  await settled();
  full = true;
  f.set('d', guide(7));
  await settled();
  check('保存できなかったら知らせる（続けては 1 回だけ・保存できた後の失敗はまた 1 回）', once === 1 && told === 2 && inner.map.size === 1 && f.get('a') !== null, `${once}・${told}`);
  let lost = 0;
  const no = createGuideStore({ backend: null, onFail: () => { lost++; } });
  await no.ready;
  no.set('a', null);
  await settled();
  const quiet = lost;
  no.set('a', guide(7));
  await settled();
  check('置き場が無い時も知らせる（消しただけでは知らせない）', quiet === 0 && lost === 1);

  // 一杯の間も、引いている間の毎コマは試さない（試すたびに、音をまるごと Int16 に直す）
  let tries = 0;
  const tight = createGuideStore({ backend: { ...memory(), put: () => { tries++; return Promise.reject(new Error('quota')); } } });
  await tight.ready;
  tight.set('a', guide(7));
  const t0 = performance.now();
  let n = 0;
  while (n < 10 || performance.now() - t0 < 200) { await wait(5); tight.set('a', { ...tight.get('a')!, offset: ++n / 100 }); }
  const most = 2 + Math.floor((performance.now() - t0) / 300);
  check('一杯の時も、引いている間は間をあけて試す', tries >= 1 && tries <= most, `set ${n} 回・試した回数 ${tries}（${most} 回まで）`);

  // 返事の来ない置き場（読み込みがいつまでも終わらない）
  const never = new Promise<never>(() => {});
  const stuck = createGuideStore({ backend: { all: () => never, put: () => never, remove: () => never } });
  stuck.set('a', guide(7));
  stuck.copy('a', 'b');
  check('置き場の返事が無くても、入れた音・写した音はすぐ使える', stuck.get('a')?.pcm.length === 7 && stuck.get('b')?.pcm.length === 7);
  const none = createGuideStore();
  await none.ready;
  none.set('a', guide(7));
  check('IndexedDB が無い環境でも使える', typeof indexedDB === 'undefined' && none.get('a')?.pcm.length === 7);
}

// ---- 画面が隠れる・閉じる時は、間を待たずに書く ----
{
  const page = () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const win = new EventTarget();
    return {
      page: { win, doc },
      pagehide: () => { win.dispatchEvent(new Event('pagehide')); },
      visibility: (v: 'hidden' | 'visible') => { doc.visibilityState = v; doc.dispatchEvent(new Event('visibilitychange')); },
    };
  };
  /** 書いた物を、呼ばれた順に覚える置き場。hold の間は、書き終わらない。 */
  const logged = () => {
    const back = memory();
    const log: string[] = [];
    let gate: Promise<void> = Promise.resolve();
    let open = (): void => {};
    const backend: GuideBackend = { ...back, put: async (g) => { log.push(`${g.id}:${g.offset}`); await gate; await back.put(g); } };
    return { backend, log, map: back.map, hold: () => { gate = new Promise<void>((r) => { open = r; }); }, release: () => open() };
  };
  /** 1 回書いた直後（次の書き込みは 300 ms 待つ）の置き場を作る。 */
  const primed = async (b: ReturnType<typeof logged>, p: ReturnType<typeof page>) => {
    const s = createGuideStore({ backend: b.backend, page: p.page });
    await s.ready;
    s.set('a', guide(10));
    await settled();
    return s;
  };
  const move = (s: Awaited<ReturnType<typeof primed>>, id: string, offset: number) => s.set(id, { ...s.get(id)!, offset });

  for (const how of ['visibilitychange', 'pagehide'] as const) {
    const b = logged(); const p = page(); const s = await primed(b, p);
    const hide = () => (how === 'pagehide' ? p.pagehide() : p.visibility('hidden'));
    move(s, 'a', 1);
    hide(); // 引いた直後（同じ流れの中）
    await settled();
    check(`引いた直後に隠れたら、最後の値が書かれる（${how}）`, b.map.get('a')?.offset === 1, b.log.join(' '));
    move(s, 'a', 2);
    await settled(); // 300 ms 待つタイマーに入っている
    hide();
    await settled();
    check(`待っている途中に隠れても、すぐ書く（${how}）`, b.map.get('a')?.offset === 2, b.log.join(' '));
    await rewritten();
    check(`外したタイマーが、後でもう 1 回書く事は無い（${how}）`, b.log.join() === 'a:0,a:1,a:2', b.log.join(' '));
  }
  {
    const b = logged(); const p = page(); const s = await primed(b, p);
    move(s, 'a', 1); move(s, 'a', 2);
    await settled();
    p.visibility('visible');
    await settled();
    const early = b.log.length;
    move(s, 'a', 3);
    await rewritten();
    check('隠れなければ、今と同じ回数しか書かない（表に戻る知らせでは急がない）', early === 1 && b.log.join() === 'a:0,a:3', `${early}・${b.log.join(' ')}`);
  }
  {
    const b = logged(); const p = page();
    const s = createGuideStore({ backend: b.backend, page: p.page });
    await s.ready;
    b.hold();
    s.set('a', guide(10));
    await settled(); // 書いている途中
    move(s, 'a', 4);
    p.visibility('hidden');
    await settled();
    const during = b.log.join();
    b.release();
    await settled();
    check('書いている途中に隠れたら、終わった後で最後の値をすぐ書く', during === 'a:0' && b.log.join() === 'a:0,a:4' && b.map.get('a')?.offset === 4, `${during} → ${b.log.join(' ')}`);
  }
  {
    const b = logged(); const p = page(); const s = await primed(b, p);
    s.set('b', guide(10));
    await settled();
    move(s, 'a', 1); move(s, 'b', 2);
    await settled();
    p.pagehide();
    await settled();
    check('2 本待っていても、頼んだ順に書く', b.log.join() === 'a:0,b:0,a:1,b:2', b.log.join(' '));
  }
  // 音の差し替えと消すのは、間をあけない。あけて待っている間に閉じると、知らせを受けてから書き始めても書き切れない（Edge で確かめた）
  for (const [when, drag] of [['書いた直後', false], ['引いて、間をあけて待っている途中', true]] as const) {
    const b = logged(); const p = page(); const s = await primed(b, p);
    if (drag) { move(s, 'a', 1); await settled(); }
    s.set('a', guide(20, { offset: 2 }));
    await settled();
    check(`音を差し替えたら、すぐ書く（${when}）`, b.map.get('a')?.channels[0].length === 20 && b.log.join() === 'a:0,a:2', b.log.join(' '));
    move(s, 'a', 3);
    await settled();
    const resting = b.log.length;
    s.set('a', null);
    await settled();
    const gone = !b.map.has('a');
    await rewritten();
    check(`差し替えた音を引く時は、また間をあける・消すのはすぐで、後から書き戻さない（${when}）`, resting === 2 && gone && b.log.length === 2 && !b.map.has('a'), `${resting}・${gone}・${b.log.join(' ')}`);
  }
  {
    const b = logged(); const p = page(); const s = await primed(b, p);
    move(s, 'a', 5);
    await settled();
    s.dispose();
    await settled();
    const atClose = b.log.join();
    s.set('a', guide(10, { offset: 9 }));
    p.pagehide(); p.visibility('hidden');
    await rewritten();
    check('片付ける時に待っていた値は書き、その後は何も起きない', atClose === 'a:0,a:5' && b.log.join() === atClose && b.map.get('a')?.offset === 5, b.log.join(' '));
  }
  {
    // 聞き手を外している事（片付けた後に、知らせを受けない）
    const p = page();
    const on = new Set<string>();
    for (const [name, target] of [['win', p.page.win], ['doc', p.page.doc]] as const) {
      const add = target.addEventListener.bind(target); const remove = target.removeEventListener.bind(target);
      target.addEventListener = (type: string, f: EventListenerOrEventListenerObject | null) => { on.add(`${name}:${type}`); add(type, f); };
      target.removeEventListener = (type: string, f: EventListenerOrEventListenerObject | null) => { on.delete(`${name}:${type}`); remove(type, f); };
    }
    const s = createGuideStore({ backend: null, page: p.page });
    const listening = [...on].sort().join();
    s.dispose();
    check('片付けると、窓の聞き手を外す', listening === 'doc:visibilitychange,win:pagehide' && on.size === 0, `${listening}・${on.size}`);
  }
}

// ---- 書き切る前に画面が終わる時（大きい音の読み直し）: ずれと音量は控えから戻る ----
{
  const storage = () => {
    const map = new Map<string, string>();
    return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  };
  /** 窓と置き場。dead を立てた後の書き込みは、終わらない（ページが終わった）。 */
  const room = () => {
    const back = memory();
    const notes = storage();
    const state = { dead: false };
    const backend: GuideBackend = { ...back, put: (g) => (state.dead ? new Promise<void>(() => {}) : back.put(g)) };
    const open = () => {
      const win = new EventTarget();
      const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
      return { store: createGuideStore({ backend, page: { win, doc, notes } }), leave: () => { win.dispatchEvent(new Event('pagehide')); } };
    };
    return { back, notes, state, open };
  };
  {
    const r = room(); const a = r.open();
    await a.store.ready;
    a.store.set('a', guide(10));
    await settled();
    r.state.dead = true;
    a.store.set('a', { ...a.store.get('a')!, offset: -2, volume: 0.25 });
    a.leave();
    await settled();
    const lost = r.back.map.get('a')?.offset;
    r.state.dead = false;
    const b = r.open();
    await b.store.ready;
    const g = b.store.get('a');
    await settled();
    check('書き切れなくても、開き直すと最後のずれと音量になり、置き場にも書き直す', lost === 0 && g?.offset === -2 && g.volume === 0.25 && g.pcm.length === 10 && r.back.map.get('a')?.offset === -2 && r.notes.map.size === 0, `${lost}→${g?.offset}・${r.back.map.get('a')?.offset}`);
  }
  {
    const r = room(); const a = r.open();
    await a.store.ready;
    a.store.set('a', guide(10));
    await rewritten(); // 間はもうあいている
    r.state.dead = true;
    a.store.set('a', { ...a.store.get('a')!, offset: 4 });
    await settled(); // 書き始めた。終わる前にページが終わる
    a.leave();
    const lost = r.back.map.get('a')?.offset;
    r.state.dead = false;
    const b = r.open();
    await b.store.ready;
    check('書いている途中に終わっても、開き直すと最後のずれになる', lost === 0 && b.store.get('a')?.offset === 4, `${lost}→${b.store.get('a')?.offset}`);
  }
  {
    const r = room(); const a = r.open();
    await a.store.ready;
    a.store.set('a', guide(10));
    await settled();
    a.store.set('a', guide(20, { offset: 3 })); // 音の差し替え（控えの物は別の音）
    r.state.dead = true;
    a.leave();
    check('音を差し替えた時は控えない（前の音に、新しいずれを当てない）', r.notes.map.size === 0);
  }
  {
    const r = room(); const a = r.open();
    await a.store.ready;
    a.store.set('a', guide(10));
    await settled();
    a.store.set('a', { ...a.store.get('a')!, offset: 1 });
    a.leave(); // 今度は書き切れる
    await settled();
    // 後から別の窓が書いた、新しい記録は、古い控えで戻さない
    r.back.map.set('a', packGuide('a', guide(10, { offset: 7 }), Date.now() + 60_000));
    const b = r.open();
    await b.store.ready;
    check('置き場の方が新しければ、控えは使わない', b.store.get('a')?.offset === 7 && r.notes.map.size === 0, `${b.store.get('a')?.offset}`);
  }
  {
    const r = room();
    r.notes.map.set('assetmaker.rig.guide.last', '{こわれた');
    r.back.map.set('a', packGuide('a', guide(10, { offset: 2 }), 1));
    const b = r.open();
    await b.store.ready;
    check('壊れた控えは無いのと同じ', b.store.get('a')?.offset === 2);
  }
  {
    const r = room();
    r.notes.map.set('assetmaker.rig.guide.last', JSON.stringify({ a: { since: 5, at: 9, offset: 3, volume: 1 } }));
    r.back.map.set('a', packGuide('a', guide(10, { offset: 2 }), 1)); // 控えた音（5 に書いた）より前の、別の音
    const b = r.open();
    await b.store.ready;
    check('置き場に在るのが控えた音より前の物なら、控えは当てない', b.store.get('a')?.offset === 2);
  }
}

// ---- 消した音を手放す（60 秒・2 本で 23 MB ある）----
{
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const s = createGuideStore({ backend: memory() });
  await s.ready;
  const lay = (id: string): WeakRef<Pcm> => { const g = guide(1000); s.set(id, g); return new WeakRef(g.pcm); };
  const cut = lay('a');
  const kept = lay('b');
  await settled();
  s.set('a', null);
  for (let i = 0; i < 2; i++) { await settled(); gc(); }
  check('消した音を手放す（残した音は持っている）', cut.deref() === undefined && kept.deref() !== undefined, `${cut.deref() === undefined}・${kept.deref() !== undefined}`);
}

// ---- 選んでいるキー ----
{
  const bone: AnyRef = { kind: 'bone', bone: 'armL', prop: 'rot', t: 0.5 };
  const swap: AnyRef = { kind: 'swap', slot: 'mouth', t: 1 / 3 };
  const ev: AnyRef = { kind: 'event', name: 'a|b%c', t: 2, n: 1 };
  check('anyRefId の形（契約 §3）', anyRefId(bone) === 'armL|rot|0.500000' && anyRefId(swap) === '@mouth|swap|0.333333' && anyRefId(ev) === '!a%7Cb%25c|2.000000|1', [bone, swap, ev].map(anyRefId).join(' '));
  const k = createKeySelection();
  let n = 0;
  const off = k.subscribe(() => n++);
  k.set([]);
  check('空のまま空にしても知らせない', n === 0);
  const src: AnyRef[] = [bone, swap];
  k.set(src);
  k.set([{ ...bone }, { ...swap }]);
  check('中身が同じなら知らせない', n === 1);
  k.set([swap, bone]);
  check('並びが違えば知らせる', n === 2);
  check('refs は毎回新しい配列・ids は毎回新しい Set', k.refs !== k.refs && k.ids !== k.ids && k.ids.has('@mouth|swap|0.333333'));
  src.push(ev);
  (k.refs as AnyRef[]).push(ev);
  (k.ids as Set<string>).clear();
  check('返した物や渡した配列を変えても中は変わらない', k.refs.length === 2 && k.ids.size === 2);
  off();
  k.set([]);
  check('外した聞き手には知らせない・空にできる', n === 2 && k.refs.length === 0);
}

// ---- 口の設定と声の見本 ----
{
  const data = new Map<string, string>();
  let full = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, v: string) => { if (full) throw new Error('quota'); data.set(key, v); },
      removeItem: (key: string) => { data.delete(key); },
    },
  });
  check('口の設定の既定', JSON.stringify(readMouthOptions()) === JSON.stringify(MOUTH_OPTIONS));
  const o = { fps: 12, hold: 3, lead: 0, lips: false, shapes: false };
  saveMouthOptions(o);
  check('口の設定の往復', JSON.stringify(readMouthOptions()) === JSON.stringify(o) && data.has('assetmaker.rig.mouthOptions'));
  data.set('assetmaker.rig.mouthOptions', '{"fps":999,"hold":"x","lead":-2,"lips":1}');
  check('壊れた設定は範囲と既定に直す', JSON.stringify(readMouthOptions()) === JSON.stringify({ fps: 60, hold: MOUTH_OPTIONS.hold, lead: 0, lips: true, shapes: true }));
  data.set('assetmaker.rig.mouthOptions', '{');
  check('読めない設定は既定', JSON.stringify(readMouthOptions()) === JSON.stringify(MOUTH_OPTIONS));

  const profile: VowelProfile = { version: 1, name: '自分', builtin: false, mean: Array.from({ length: 5 }, (_, i) => Array.from({ length: 12 }, (_, j) => i + j / 10)), spread: Array(12).fill(1), noise: 0.01 };
  let n = 0;
  const off = onVoiceProfile(() => n++);
  check('見本が無ければ null', readVoiceProfile() === null);
  saveVoiceProfile(profile);
  check('声の見本の往復と知らせ', JSON.stringify(readVoiceProfile()) === JSON.stringify(profile) && n === 1 && data.has('assetmaker.voice.profile'));
  data.set('assetmaker.voice.profile', JSON.stringify({ ...profile, mean: [[1]] }));
  check('形の違う見本は null', readVoiceProfile() === null);
  full = true;
  saveVoiceProfile(profile);
  saveMouthOptions(o);
  check('書けなくても、この画面の間は効く', readVoiceProfile()?.name === '自分' && readMouthOptions().fps === 12);
  full = false;
  saveVoiceProfile(null);
  check('null で消す', readVoiceProfile() === null && !data.has('assetmaker.voice.profile') && n === 3);
  off();
  saveVoiceProfile(null);
  check('外した聞き手には知らせない', n === 3);
}

// ---- 動画の選び（src/scene/store.ts）----
{
  const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
  let p = E.newProject({ fps: 24 });
  const cast = must(addMannequin(p));
  const cutId = cast.p.cuts[0].id;
  const actor = must(E.addActor(cast.p, cutId, cast.id));
  const line = must(E.addLine(actor.p, cutId, 0, { text: 'あ', actorId: actor.id }));
  const patchCut = (q: SceneProject, f: (c: Cut) => Cut): SceneProject => ({ ...q, cuts: q.cuts.map((c) => (c.id === cutId ? f(c) : c)) });
  const patchActor = (q: SceneProject, patch: Partial<ActorItem>): SceneProject => patchCut(q, (c) => ({ ...c, items: c.items.map((i) => (i.id === actor.id ? { ...i, ...patch } as ActorItem : i)) }));
  p = patchActor(line.p, { faces: [{ id: 'f1', name: '笑顔', start: 0, duration: null, face: {}, fade: 0 }], skinKeys: [{ t: 1, skinId: null }] });
  p = patchCut(p, (c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, mouth: [{ t: 0, tag: 'open' as const }, { t: 0.2, tag: 'closed' as const }] })) }));
  p = { ...p, markers: [{ id: 'mk1', t: 1, name: '' }] };

  const store = createSceneStore(p);
  check('再生範囲の既定は null', store.view.range === null);
  const picks: [string, Pick, (q: SceneProject) => SceneProject, Pick][] = [
    ['face', { kind: 'face', itemId: actor.id, id: 'f1' }, (q) => patchActor(q, { faces: [] }), { kind: 'item', id: actor.id }],
    ['skin', { kind: 'skin', itemId: actor.id, t: 1 }, (q) => patchActor(q, { skinKeys: [] }), { kind: 'item', id: actor.id }],
    ['mouth', { kind: 'mouth', lineId: line.id, i: 1 }, (q) => patchCut(q, (c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, mouth: l.mouth.slice(0, 1) })) })), { kind: 'line', id: line.id }],
    ['marker', { kind: 'marker', id: 'mk1' }, (q) => ({ ...q, markers: [] }), { kind: 'none' }],
  ];
  for (const [name, pick, remove, after] of picks) {
    store.setView({ pick });
    const kept = JSON.stringify(store.view.pick) === JSON.stringify(pick);
    store.commit(remove(store.project), '消す');
    const got = JSON.stringify(store.view.pick);
    check(`選び ${name}: 在る物は選べる・消えたら持ち主か無し`, kept && got === JSON.stringify(after), got);
    store.undo();
  }
  store.setView({ pick: { kind: 'mouth', lineId: line.id, i: 2 } });
  check('無い番号の口は選ばない', store.view.pick.kind === 'line');
  store.setView({ pick: { kind: 'face', itemId: 'nobody', id: 'f1' } });
  check('持ち主も無ければ何も選ばない', store.view.pick.kind === 'none');

  // 目印は全体の物なので、別のカットへ移っても選んだまま
  store.commit(must(E.addCut(store.project, null)).p, 'カットを足す');
  const total = store.project.cuts.reduce((a, c) => a + c.duration, 0) * 24;
  store.setView({ cutId, frame: 0 });
  store.setView({ pick: { kind: 'marker', id: 'mk1' } });
  store.setView({ frame: total - 1 });
  check('目印の選びはカットをまたいでも残る', store.view.cutId !== cutId && store.view.pick.kind === 'marker');

  store.setView({ range: [10, 20] });
  check('再生範囲を置ける', JSON.stringify(store.view.range) === '[10,20]');
  const last = Math.floor(total) - 5;
  store.setView({ range: [last, last + 3] });
  let views = 0;
  store.subscribe((w) => { if (w === 'view') views++; });
  store.commit({ ...store.project, cuts: store.project.cuts.slice(0, 1) }, 'カットを消す');
  check('範囲の頭が全体の外になったら null（知らせる）', store.view.range === null && views > 0);
  store.setView({ range: [100000, 100010] });
  check('外の範囲は置けない', store.view.range === null);
  store.setView({ range: [0, 5] });
  views = 0;
  store.setView({ range: [0, 5] });
  const quiet = views;
  store.setView({ range: [0, 6] });
  check('再生範囲: 中身が同じなら知らせない・違えば 1 回知らせる', quiet === 0 && views === 1);
  store.load(E.newProject({ fps: 24 }));
  check('作品を開き直すと範囲は消える', store.view.range === null);

  // 引いている途中（preview）だけ、範囲の頭が全体の外へ出る
  const two = must(E.addCut(E.newProject({ fps: 24 }), null)).p;
  const short: SceneProject = { ...two, cuts: two.cuts.map((c, i) => (i === 1 ? { ...c, duration: c.duration / 2 } : c)) };
  const end = two.cuts.reduce((a, c) => a + c.duration, 0) * 24;
  const range = [end - 10, end - 2] as const;
  const d = createSceneStore(two);
  const same = (): boolean => JSON.stringify(d.view.range) === JSON.stringify(range);
  d.setView({ range });
  d.preview(short);
  const hidden = d.view.range === null;
  d.preview(two);
  check('引いている途中に範囲の頭が外へ出たら null・引き戻すと元の範囲', hidden && same());
  d.preview(short);
  d.cancelPreview();
  check('引くのを取り消しても元の範囲', same());
  d.preview(short);
  d.setView({ range: null });
  d.cancelPreview();
  check('外へ出ている間に範囲を消したら、戻らない', d.view.range === null);
  d.setView({ range });
  d.preview(short);
  d.commit(short, 'カットを短くする');
  d.undo();
  check('短くして決めたら範囲は捨てる（元に戻しても戻らない）', d.view.range === null);

  // 範囲の途中で全体が終わる: 終わりを全体の終わりに詰める
  const shortEnd = short.cuts.reduce((a, c) => a + c.duration, 0) * 24;
  d.setView({ range: [shortEnd - 4, shortEnd + 8] });
  d.preview(short);
  const cut = JSON.stringify(d.view.range);
  d.cancelPreview();
  check('引いている途中は、範囲の終わりを全体の終わりまで詰める・取り消すと元の範囲', cut === JSON.stringify([shortEnd - 4, shortEnd]) && JSON.stringify(d.view.range) === JSON.stringify([shortEnd - 4, shortEnd + 8]), cut);
  d.commit(short, 'カットを短くする');
  check('短くして決めたら、範囲の終わりも詰める', JSON.stringify(d.view.range) === JSON.stringify([shortEnd - 4, shortEnd]));
  d.setView({ range: [0, 1e6] });
  check('全体より長い範囲は、全体の終わりまで', JSON.stringify(d.view.range) === JSON.stringify([0, shortEnd]));
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
