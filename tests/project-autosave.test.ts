// Run with: node --experimental-strip-types --no-warnings tests/project-autosave.test.ts
// 作りかけの控えの段取り（src/project/autosaver.ts）と、置き場（drafts.ts の判定）の試験。時計と置き場は偽物。
import { createAutosaver } from '../src/project/autosaver.ts';
import type { AutosaverHost } from '../src/project/autosaver.ts';
import { SLOTS, isFull } from '../src/project/drafts.ts';
import type { Draft, DraftBox, DraftInfo, DraftSlot } from '../src/project/drafts.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function world(o: { pre?: Partial<Record<DraftSlot, string>>; taken?: DraftSlot[] } = {}) {
  const data = new Map<DraftSlot, Draft>();
  let t = 1000;
  for (const [s, name] of Object.entries(o.pre ?? {})) data.set(s as DraftSlot, { name: name!, at: t++, bytes: new Uint8Array([1]) });
  const elsewhere = new Set<DraftSlot>(o.taken ?? []);
  const held = new Set<DraftSlot>();
  let fail: unknown = null;
  let gate: Promise<void> | null = null;
  const box: DraftBox = {
    async save(slot, d) { await gate; if (fail) throw fail; data.set(slot, d); },
    async clear(slot) { data.delete(slot); },
    async list() { return [...data].filter(([s]) => !elsewhere.has(s)).map(([slot, d]): DraftInfo => ({ slot, name: d.name, at: d.at, size: d.bytes.length })).sort((a, b) => b.at - a.at); },
    async read(slot) { return data.get(slot) ?? null; },
    async claim(slot) { if (elsewhere.has(slot)) return false; held.add(slot); return true; },
    release(slot) { held.delete(slot); },
  };
  const timers = new Map<number, { at: number; f: () => void }>();
  let tid = 0;
  const st = { cur: null as { ref: object; name: string } | null, ready: true, packs: 0, cost: 0, fails: [] as boolean[], list: [] as readonly DraftInfo[], packed: true };
  const host: AutosaverHost = {
    box, delay: 100,
    current: () => st.cur,
    async pack() { st.packs++; t += st.cost; return st.packed ? new Uint8Array([st.packs]) : null; },
    ready: () => st.ready,
    onFail: (full) => st.fails.push(full),
    onList: (l) => { st.list = l; },
    now: () => t,
    setTimer: (f, ms) => { timers.set(++tid, { at: t + ms, f }); return tid; },
    clearTimer: (id) => { timers.delete(id); },
  };
  const saver = createAutosaver(host);
  const pass = async (ms: number): Promise<void> => {
    const end = t + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].f(); await settle();
    }
    t = Math.max(t, end); await settle();
  };
  return { saver, st, data, box, held, elsewhere, pass, edit(name = 'A') { st.cur = { ref: {}, name }; saver.touch(); }, setFail(e: unknown) { fail = e; }, hold() { let open!: () => void; gate = new Promise<void>((r) => { open = r; }); return () => { gate = null; open(); }; } };
}

{
  const w = world(); await w.saver.init();
  w.edit(); await w.pass(50);
  check('変えてすぐは書かない', w.data.size === 0 && !w.saver.covered());
  w.edit(); await w.pass(60);
  check('続けて変えている間は待つ', w.data.size === 0);
  await w.pass(50);
  check('手が止まったら 1 回だけ書く', w.data.size === 1 && w.st.packs === 1 && w.saver.covered());
  await w.pass(100_000);
  check('変わらなければ書き直さない', w.st.packs === 1);
  w.saver.touch(); await w.pass(1000);
  check('中身が同じなら、知らせが来ても書かない', w.st.packs === 1);
  w.edit(); await w.pass(200);
  check('次の変更は同じ所へ上書き', w.data.size === 1 && w.st.packs === 2);
}
{
  const w = world(); await w.saver.init(); w.st.cost = 500;
  w.edit(); await w.pass(100); w.edit(); await w.pass(1000);
  check('重い作品は、書くのにかかった時間の 10 倍あける', w.st.packs === 1);
  await w.pass(5000);
  check('あけた後は書く', w.st.packs === 2);
}
{
  const w = world({ pre: { a: '前の作品' } }); await w.saver.init();
  check('前回の控えが一覧に出る', w.saver.drafts.length === 1 && w.saver.drafts[0].name === '前の作品');
  w.edit('新しい'); await w.pass(200);
  check('前回の控えには上書きしない', w.data.get('a')!.name === '前の作品' && [...w.data.values()].some((d) => d.name === '新しい') && w.saver.drafts.length === 1);
  const d = await w.saver.take('a'); const ref = {};
  w.st.cur = { ref, name: '前の作品' }; w.saver.adopt('a', ref); await settle();
  check('続きを開くと、それまでの自分の控えは片付き、開いた所を使い続ける', d !== null && w.data.size === 1 && w.data.has('a') && w.saver.drafts.length === 0 && w.saver.covered());
  w.edit('前の作品'); await w.pass(200);
  check('続きの編集は開いた控えへ', w.data.size === 1 && w.data.get('a')!.bytes[0] === 2);
}
{
  const w = world({ pre: { a: '古い', b: '中', c: '新しい' } }); await w.saver.init();
  w.edit('今'); await w.pass(200);
  check('3 つともふさがっていたら、いちばん古い物に書く', w.data.get('a')!.name === '今' && w.saver.drafts.map((x) => x.slot).join() === 'c,b' && w.st.list.length === 2);
}
{
  const w = world({ taken: ['a', 'b'] }); await w.saver.init();
  w.edit(); await w.pass(200);
  check('別のタブが使っている所は避ける', w.data.has('c') && w.data.size === 1);
  const x = world({ taken: [...SLOTS] }); await x.saver.init(); x.edit(); await x.pass(200);
  check('全部ほかのタブなら書かない（落ちない）', x.data.size === 0 && x.st.fails.length === 0);
}
{
  const w = world(); await w.saver.init(); w.edit(); await w.pass(200);
  w.saver.settle(w.st.cur!.ref); w.st.cur = null; await settle();
  check('ファイルに保存したら控えは消える', w.data.size === 0 && w.held.size === 0);
  w.edit(); await w.pass(200); const old = w.st.cur!.ref; w.edit(); w.saver.settle(old); await settle();
  check('保存している間に直した分の控えは残す', w.data.size === 1);
  w.st.cur = null; w.saver.touch(); await settle();
  check('元に戻して変更が無くなったら控えも消す', w.data.size === 0);
}
{
  const w = world(); await w.saver.init(); w.edit('1 枚目'); await w.pass(200);
  w.saver.leave(); await settle();
  check('別の絵を開くと、今の控えは「前回の続き」に回る', w.saver.drafts.length === 1 && w.saver.drafts[0].name === '1 枚目' && w.held.size === 0);
  w.edit('2 枚目'); await w.pass(200);
  check('次の絵は別の所へ', w.data.size === 2);
  await w.saver.discard(w.saver.drafts[0].slot);
  check('捨てる', w.data.size === 1 && [...w.data.values()][0].name === '2 枚目' && w.saver.drafts.length === 0);
}
{ // 書いている途中に起きること
  const w = world(); await w.saver.init(); w.edit(); const open = w.hold(); await w.pass(150);
  w.saver.settle(w.st.cur!.ref); w.st.cur = null; open(); await settle();
  check('書いている途中で保存した: 控えは残らない', w.data.size === 0 && w.held.size === 0);
  const x = world(); await x.saver.init(); x.edit('途中'); const open2 = x.hold(); await x.pass(150);
  x.saver.leave(); x.st.cur = null; open2(); await settle();
  check('書いている途中で別の絵へ移った: 「前回の続き」に残る', x.data.size === 1 && x.saver.drafts.length === 1 && x.saver.drafts[0].name === '途中');
  const y = world(); await y.saver.init(); y.edit('古'); const open3 = y.hold(); await y.pass(150);
  y.edit('新'); open3(); await y.pass(5000);
  check('書いている途中で直した: 後で書き直す', y.st.packs === 2 && y.saver.covered() && [...y.data.values()][0].name === '新');
}
{
  const w = world(); await w.saver.init(); w.setFail(Object.assign(new Error('x'), { name: 'QuotaExceededError' }));
  w.edit(); await w.pass(200); w.edit(); await w.pass(200);
  check('置き場所が足りない: 1 回だけ知らせる', w.st.fails.length === 1 && w.st.fails[0] === true && !w.saver.covered());
  w.setFail(null); await w.pass(61_000);
  check('空いたら、変更が無くても書き直す', w.data.size === 1 && w.saver.covered());
  w.setFail(new Error('io')); w.edit(); await w.pass(200);
  check('また書けなくなったら、もう一度知らせる（足りないのとは別の文）', w.st.fails.length === 2 && w.st.fails[1] === false);
  check('控えの中身は前のまま', w.data.size === 1);
}
{
  const w = world(); await w.saver.init(); w.st.ready = false; w.edit(); await w.pass(1000);
  check('引いている途中は書かない', w.data.size === 0);
  w.st.ready = true; await w.pass(200);
  check('離したら書く', w.data.size === 1);
  w.edit(); await w.saver.flush();
  check('画面が隠れたらすぐ書く', w.st.packs === 2 && w.saver.covered());
  w.st.packed = false; w.edit(); await w.pass(150); w.st.packed = true; await w.pass(200);
  check('包む途中で中身が変わったら、後で包み直す', w.saver.covered());
  w.saver.dispose(); w.edit(); await w.pass(1000);
  check('片付けた後は書かない', !w.saver.covered());
}
{
  const w = world({ pre: { a: 'x' } });
  void w.saver.init(); w.edit(); const p = w.saver.flush(); await settle();
  check('一覧を読む前でも、前回の控えに上書きしない', w.data.get('a')!.name === 'x'); await p;
  w.elsewhere.add('b');
  check('別のタブの控えは開けない', (await w.saver.take('b')) === null && (await w.saver.take('c')) === null);
}
{ // いくつも窓を開いている時（画面を開いた後に、ほかの窓の控えが出たり消えたりする）
  const w = world({ taken: ['a'] }); await w.saver.init();
  w.data.set('a', { name: '閉じた窓', at: 5, bytes: new Uint8Array([9]) }); w.elsewhere.delete('a'); // 開いた後に、ほかの窓が控えを残して閉じた
  w.edit('この窓'); await w.pass(200);
  check('書く所を決める前に読み直す: 後から閉じた窓の控えに上書きしない', w.data.get('a')!.name === '閉じた窓' && w.data.get('b')?.name === 'この窓', [...w.data].map(([s, d]) => `${s}:${d.name}`).join());
  check('読み直した一覧は、画面にも出る', w.st.list.length === 1 && w.st.list[0].name === '閉じた窓');
  w.data.set('c', { name: '3 つ目', at: 1, bytes: new Uint8Array([9]) }); w.edit('この窓 2'); await w.pass(200);
  check('自分の控えは、今の所へ書き続ける', w.data.get('b')!.name === 'この窓 2' && w.data.size === 3);
  const x = world({ taken: ['a'], pre: { a: '使っている窓' } }); await x.saver.init();
  const claim = x.box.claim; x.box.claim = async (s) => { if (s === 'a') x.elsewhere.delete('a'); return claim(s); }; // 一覧を読んだ後、取る直前に閉じた
  x.edit('この窓'); await x.pass(200);
  check('読み直した直後に閉じた窓の控えにも、上書きしない', x.data.get('a')!.name === '使っている窓' && x.data.get('b')?.name === 'この窓' && !x.held.has('a'), [...x.data].map(([s, d]) => `${s}:${d.name}`).join());
  const y = world({ pre: { a: '古い', b: '中' }, taken: ['c'] }); y.data.set('c', { name: '使用中', at: 1, bytes: new Uint8Array([9]) }); await y.saver.init();
  y.edit('今'); await y.pass(200);
  check('3 つとも在る時だけ、いちばん古い所を使う（使っている窓の所は取らない）', y.data.get('a')!.name === '今' && y.data.get('b')!.name === '中' && y.data.get('c')!.name === '使用中');
}
{ // 別の作品へ移った後の知らせ（移った先は、まだ変更が無い）
  const w = world(); await w.saver.init(); w.edit('前の作品'); await w.pass(200);
  w.saver.leave(); w.st.cur = null; w.saver.touch(); await w.pass(200);
  check('手放した後に「変わった」と来ても、前の作品の控えは残る', w.data.size === 1 && w.saver.drafts.length === 1);
  const x = world(); await x.saver.init(); x.edit('途中'); const open = x.hold(); await x.pass(150);
  x.saver.leave(); x.st.cur = null; x.saver.touch(); open(); await settle();
  check('書いている途中で移り、移った先に変更が無くても、前の作品の控えは残る', x.data.size === 1 && x.saver.drafts[0]?.name === '途中' && x.held.size === 0);
  x.edit('次'); await x.pass(200); const open2 = x.hold(); x.edit('次 2'); await x.pass(150); x.st.cur = null; x.saver.touch(); open2(); await settle();
  check('その後で、書いている途中に変更が無くなった時は、控えを消す', [...x.data.values()].map((d) => d.name).join() === '途中', [...x.data.values()].map((d) => d.name).join());
}
{ // 前回の控えを読んだが、開けなかった
  const w = world({ pre: { a: '前回' } }); await w.saver.init(); w.edit('今'); await w.pass(200); await w.saver.take('a');
  w.saver.giveUp('a'); w.saver.giveUp('b');
  check('開けなかった控えは手放し、残す・自分の控えは手放さない', [...w.held].join() === 'b' && w.data.get('a')?.name === '前回' && w.saver.drafts.length === 1);
}
{ // 書いている途中で、前回の控えを開いた（動画は、今の控えを残してから開いた所へ移る）
  const w = world({ pre: { b: '前回' } }); await w.saver.init(); w.edit('今'); await w.pass(200); w.edit('今 2'); const open = w.hold(); await w.pass(5000);
  await w.saver.take('b'); w.saver.leave(); w.st.cur = { ref: {}, name: '前回' }; w.saver.adopt('b', w.st.cur.ref); open(); await settle();
  check('書いている途中で前回の控えを開いても、残した控えは消えない', w.data.get('a')?.name === '今 2' && w.data.get('b')?.name === '前回' && [...w.held].join() === 'b' && w.saver.drafts.map((d) => d.slot).join() === 'a', [...w.data].map(([s, d]) => `${s}:${d.name}`).join());
}
check('isFull', isFull({ name: 'QuotaExceededError' }) && !isFull(new Error('x')) && !isFull(null));

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
