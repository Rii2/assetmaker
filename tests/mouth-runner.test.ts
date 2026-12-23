// Run with: node --experimental-strip-types --no-warnings tests/mouth-runner.test.ts
// 口の重い計算を働き手へ出す所 src/ai/mouth-runner.ts・mouth-worker.ts の試験: 同期と同じ結果・声は 1 回だけ送る・中止・休み・失敗の受け止め・声が続く時。
// Node には Worker が無いので、中身（serve）を本物と同じに動かす偽の働き手を使う（依頼も返事も structuredClone で渡し、後で届く）。
import { mouthForVoice, type MouthInput } from '../src/ai/mouth.ts';
import { createMouthRunner } from '../src/ai/mouth-runner.ts';
import { compute, serve, type MouthJob, type MouthRequest } from '../src/ai/mouth-worker.ts';
import { MOUTH_OPTIONS } from '../src/voice/types.ts';
import type { Reading } from '../src/voice/types.ts';
import { say, speak, SPEAKERS, STRANGERS, type Said } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const options = { ...MOUTH_OPTIONS };

type Mode = 'ok' | 'error' | 'messageerror' | 'reply-error' | 'post-throws' | 'silent';
let mode: Mode = 'ok';
const made: Fake[] = [];
class Fake {
  dead = false;
  posts: MouthRequest[] = [];
  private on = new Map<string, ((e: unknown) => void)[]>();
  private run = serve((r) => { const data = structuredClone(r); setImmediate(() => this.emit('message', { data })); });
  constructor() { made.push(this); }
  addEventListener(type: string, fn: (e: unknown) => void): void { this.on.set(type, [...(this.on.get(type) ?? []), fn]); }
  emit(type: string, e: object): void { if (!this.dead) for (const fn of this.on.get(type) ?? []) fn({ preventDefault() {}, ...e }); }
  postMessage(m: MouthRequest, transfer: ArrayBuffer[] = []): void {
    if (mode === 'post-throws') throw new Error('送れない');
    const got = structuredClone(m, { transfer });
    this.posts.push(got);
    const how = mode;
    setImmediate(() => {
      if (this.dead || how === 'silent') return;
      if (how === 'error' || how === 'messageerror') this.emit(how, {});
      else if (how === 'reply-error' && got.type === 'run') this.emit('message', { data: { id: got.id, error: '壊れた' } });
      else this.run(got);
    });
  }
  terminate(): void { this.dead = true; }
}
const fake = (): Worker => new Fake() as unknown as Worker;
const runs = (w: Fake) => w.posts.filter((m) => m.type === 'run');
const voicesSent = (w: Fake): number => runs(w).filter((m) => m.type === 'run' && m.pcm).length;

/** 同じ声をつなげて seconds 秒以上にする。 */
function long(one: Said, seconds: number): { pcm: Float32Array; rate: number; reading: Reading; phones: Said['phones'] } {
  const n = Math.ceil(seconds / one.duration); const pcm = new Float32Array(one.pcm.length * n); const d = one.pcm.length / one.rate;
  for (let i = 0; i < n; i++) pcm.set(one.pcm, one.pcm.length * i);
  const phones = Array.from({ length: n }, (_, i) => one.phones.map((x) => ({ p: x.p, t: x.t + d * i, d: x.d }))).flat();
  return { pcm, rate: one.rate, reading: phones.map((x) => x.p), phones };
}
const words: [string, number][] = [['k', 0.06], ['o', 0.16], ['N', 0.1], ['n', 0.05], ['i', 0.16], ['ch', 0.08], ['i', 0.14], ['w', 0.05], ['a', 0.2], ['pau', 0.3]];
const voices = [
  long(say(words, SPEAKERS[0]), 3), long(say(words, SPEAKERS[1], { rate: 48000 }), 5), long(say(words, SPEAKERS[2], { seed: 3, noise: 0.01 }), 8),
  long(speak([['a', 0.3], ['i', 0.2], ['pau', 0.2], ['u', 0.25], ['e', 0.2], ['o', 0.3]], STRANGERS[3], { air: 0.05 }), 4),
];
const inputs = (v: (typeof voices)[number]): [MouthInput, Reading][] => {
  const base = { pcm: v.pcm, rate: v.rate };
  return [
    [{ ...base, phones: v.phones, timed: true }, []], [{ ...base, phones: v.reading.map((p) => ({ p, t: 0, d: 0 })) }, []],
    [{ ...base, text: 'x' }, v.reading], [base, []],
  ];
};
const everything = async (): Promise<unknown[]> => {
  const out: unknown[] = [];
  for (const v of voices) for (const [input, reading] of inputs(v)) out.push(await mouthForVoice(input, { options, read: async () => reading }));
  return out;
};

// ---- 同期と同じ口 -------------------------------------------------------------------------------
check('素材: Node には Worker が無い', typeof Worker === 'undefined');
const local = await everything();
check('Worker が無い環境では、今の場所で作る', local.length === voices.length * 4 && made.length === 0);
(globalThis as unknown as { Worker: unknown }).Worker = Fake;
{
  const remote = await everything();
  const used = made.filter((w) => !w.dead);
  const differ = remote.map((m, i) => (same(m, local[i]) ? -1 : i)).filter((i) => i >= 0);
  check('働き手で作っても、口の印が 1 つも違わない（4 つの声 × phones・reading・文・sound）', differ.length === 0, `違う番号 ${JSON.stringify(differ)}`);
  check('働き手は 1 つを使い回す', made.length === 1 && used.length === 1 && runs(made[0]).length > voices.length * 4);
  check('声は 1 回の呼び出しにつき 1 回だけ送る', voicesSent(made[0]) === voices.length * 4, `${voicesSent(made[0])} 回 / 依頼 ${runs(made[0]).length} 件`);
  check('呼ぶ側の声の配列は手放させない', voices.every((v) => v.pcm.length > 0 && v.pcm.some((x) => x !== 0)));
  check('使い終わった声は働き手からも捨てる', made[0].posts.filter((m) => m.type === 'drop').length === voices.length * 4);
  const before = runs(made[0]).length;
  const short = say([['a', 0.3]], SPEAKERS[0]);
  await mouthForVoice({ pcm: short.pcm, rate: short.rate }, { options });
  check('2 秒より短い声は働き手へ出さない', short.duration < 2 && runs(made[0]).length === before);
  const together = await Promise.all(voices.map((v) => mouthForVoice({ pcm: v.pcm, rate: v.rate }, { options })));
  check('同時に頼んでも、結果が入れ替わらない', together.every((m, i) => same(m, local[i * 4 + 3])) && !same(together[0], together[1]));
  const got: object[] = []; const on = serve((r) => got.push(r)); const { pcm, rate } = voices[0]; const job: MouthJob = { op: 'spans', o: { gap: 0.02, pad: 0 } };
  on({ type: 'run', id: 1, voice: 9, pcm, rate, job }); on({ type: 'run', id: 2, voice: 9, rate, job }); on({ type: 'drop', voice: 9 }); on({ type: 'run', id: 3, voice: 9, rate, job });
  check('働き手の中: 声は drop まで持ち、その後は持たない', got.map((r) => ('result' in r ? '作れた' : '声が無い')).join() === '作れた,作れた,声が無い');
}

// ---- 中止 ---------------------------------------------------------------------------------------
const spans: MouthJob = { op: 'spans', o: { gap: 0.02, pad: 0 } };
const sound: MouthJob = { op: 'voice', options };
const [a, b] = voices;
const wantA = compute(sound, a.pcm, a.rate); const wantB = compute(sound, b.pcm, b.rate);
const outcome = (p: Promise<unknown>): Promise<unknown> => p.then((v) => ({ ok: v }), (e: unknown) => ({ ng: e }));
{
  made.length = 0; mode = 'silent';
  const runner = createMouthRunner({ make: fake });
  const c = new AbortController(); const why = new Error('やめた');
  const s = runner.open(a.pcm, a.rate, c.signal);
  const p = outcome(s.run(sound));
  c.abort(why);
  check('計算の途中の中止 → すぐに働き手を終えて signal.reason を投げる', made[0].dead && (await p as { ng: unknown }).ng === why);
  s.close();
  mode = 'ok';
  const s2 = runner.open(b.pcm, b.rate);
  check('次の依頼で作り直す', same(await s2.run(sound), wantB) && made.length === 2 && !made[1].dead);
  s2.close();

  // 待っている方の中止は、働き手を止めない。作っている方の中止は、待っている方を次の働き手で作る
  const c1 = new AbortController(); const s3 = runner.open(a.pcm, a.rate); const s4 = runner.open(b.pcm, b.rate, c1.signal);
  const first = outcome(s3.run(sound)); const second = outcome(s4.run(sound));
  c1.abort();
  check('順番待ちの中止は、作っている方の働き手を止めない', !made[1].dead && ((await second) as { ng: Error }).ng.name === 'AbortError' && same(((await first) as { ok: unknown }).ok, wantA) && made.length === 2);
  s3.close(); s4.close();
  const c2 = new AbortController(); const s5 = runner.open(a.pcm, a.rate, c2.signal); const s6 = runner.open(b.pcm, b.rate);
  const third = outcome(s5.run(sound)); const fourth = outcome(s6.run(sound));
  const busy = made[made.length - 1]; const count = made.length;
  c2.abort();
  check('作っている方を中止しても、待っている方は作れる', ((await third) as { ng: Error }).ng.name === 'AbortError' && same(((await fourth) as { ok: unknown }).ok, wantB) && busy.dead && made.length === count + 1 && voicesSent(made[count]) === 1);
  s5.close(); s6.close();
  const c3 = new AbortController(); const s7 = runner.open(a.pcm, a.rate, c3.signal);
  await s7.run(spans); c3.abort();
  const after = outcome(s7.run(sound));
  s7.close();
  check('計算の合間の中止でも、働き手を終える', made[made.length - 1].dead && ((await after) as { ng: Error }).ng.name === 'AbortError');
  const s10 = runner.open(b.pcm, b.rate); let making = true; const sixth = s10.run(sound).then(() => { making = false; });
  const s11 = runner.open(a.pcm, a.rate, c3.signal); const refused = await outcome(s11.run(sound)) as { ng?: Error };
  check('もう中止された印で頼んだ物は、作っている方を待たずに返る', refused.ng?.name === 'AbortError' && making);
  await sixth; s10.close(); s11.close();

  // 送り直さないと、今の場所で作る事になる（口は同じなので、見えない所で画面がまた止まる）
  const c6 = new AbortController(); const s8 = runner.open(a.pcm, a.rate); await s8.run(spans);
  const s9 = runner.open(b.pcm, b.rate, c6.signal); const fifth = outcome(s9.run(sound)); c6.abort(); await fifth; s9.close();
  const again = await s8.run(sound); s8.close(); const last = made[made.length - 1];
  check('中止で働き手が替わっても、開いたままの声は新しい働き手へ送り直して作る', same(again, wantA) && !last.dead && voicesSent(last) === 1);

  // まとめて頼んだ物の中止: 残りも同じ印で中止されているので、次の 1 つのために働き手を起こし直さない
  made.length = 0; const batch = createMouthRunner({ make: fake });
  const c5 = new AbortController(); const many = Array.from({ length: 5 }, () => batch.open(a.pcm, a.rate, c5.signal));
  const all = many.map((m) => outcome(m.run(sound)));
  c5.abort();
  const ends = await Promise.all(all) as { ng?: Error }[]; many.forEach((m) => m.close());
  check('まとめて頼んだ物を一度に中止しても、働き手を起こし直さない', ends.every((r) => r.ng?.name === 'AbortError') && made.length === 1 && made[0].dead, `働き手 ${made.length} 人`);

  made.length = 0;
  const c4 = new AbortController();
  const reading = await outcome(mouthForVoice({ pcm: a.pcm, rate: a.rate, text: 'x' }, { options, signal: c4.signal, read: () => { c4.abort(); return new Promise<Reading>(() => {}); } }));
  check('読みを待つ間の中止 → 投げる', (reading as { ng: Error }).ng.name === 'AbortError');
}

// ---- 30 秒使わなければ終える（試験は短くする） --------------------------------------------------
{
  made.length = 0;
  const runner = createMouthRunner({ make: fake, idleMs: 30 });
  const s = runner.open(a.pcm, a.rate);
  await s.run(spans);
  await sleep(60);
  check('同じ声の続きがある間は終えない', !made[0].dead);
  await s.run(sound);
  check('同じ声の続きでは送り直さない', voicesSent(made[0]) === 1 && runs(made[0]).length === 2);
  s.close();
  check('終わった直後は残す', !made[0].dead);
  await sleep(80);
  check('使わないまま過ぎたら終える', made[0].dead);
  const s2 = runner.open(b.pcm, b.rate);
  check('終えた後も作れる', same(await s2.run(sound), wantB) && made.length === 2);
  s2.close();
}

// ---- 失敗は見せない -----------------------------------------------------------------------------
for (const [name, how] of [['途中で落ちた', 'error'], ['返事を受け取れない', 'messageerror'], ['中で計算に失敗', 'reply-error'], ['送れない', 'post-throws']] as const) {
  made.length = 0; mode = how;
  const runner = createMouthRunner({ make: fake });
  const s = runner.open(a.pcm, a.rate); const s2 = runner.open(b.pcm, b.rate);
  const got = await Promise.all([outcome(s.run(sound)), outcome(s2.run(sound))]);
  check(`働き手が${name} → 今の場所で作って返す`, same(got, [{ ok: wantA }, { ok: wantB }]) && made.every((w) => w.dead));
  s.close(); s2.close();
}
{
  const runner = createMouthRunner({ make: () => { throw new Error('起こせない'); } });
  const s = runner.open(a.pcm, a.rate);
  check('働き手を起こせない → 今の場所で作って返す', same(await s.run(sound), wantA));
  s.close();
  mode = 'error';
  const whole = await mouthForVoice({ pcm: a.pcm, rate: a.rate }, { options });
  check('入口から呼んでも、失敗は見えず同じ口', same(whole, local[3]));
  mode = 'ok';
}

// ---- 声が続く時（まとめて付ける）----------------------------------------------------------------
{
  /** 声を 8 本続けて作る間に、画面の側へ番が回った数（1 つの声の中では回らない）。 */
  const turns = async (v: { pcm: Float32Array; rate: number }): Promise<number> => {
    let n = 0; let on = true; const next = (): void => { if (on) { n++; setImmediate(next); } }; setImmediate(next);
    for (let i = 0; i < 8; i++) await mouthForVoice({ pcm: v.pcm, rate: v.rate }, { options });
    on = false; return n;
  };
  const short = await turns(say([['a', 0.3], ['i', 0.3]], SPEAKERS[0]));
  mode = 'post-throws'; const alone = await turns(a); mode = 'ok';
  check('今の場所で作る声が続いても、1 本ごとに画面へ番を渡す（signal が無くても）', short >= 7 && alone >= 7, `短い声 8 本で ${short} 回・働き手が使えない時の 8 本で ${alone} 回`);
}

console.log(`\n${passes} PASS / ${failures} FAIL`);
process.exit(failures ? 1 : 0); // 入口の働き手を休ませる時計（30 秒）を待たない
