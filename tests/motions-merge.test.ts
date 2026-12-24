// Run with: node --experimental-strip-types --no-warnings tests/motions-merge.test.ts
// 自分の動きの一覧を、いくつも開いた窓どうしで消し合わない事（src/rig/store.ts。契約 pro-contract.md §13.5）。
// 差を当てる計算（純粋関数）と、同じ置き場を使う 2 つの store で確かめる。
import { createRigStore, diffMotions, parseMotions, patchMotions } from '../src/rig/store.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { RIG_MAX_MOTIONS } from '../src/rig/types.ts';
import type { RigAnimation, RigStore, RigTemplate } from '../src/rig/types.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const KEY = 'assetmaker.rig.motions';
const id = (n: number): string => `user-${String(n).padStart(8, '0')}`;
const mot = (n: number, name = `m${n}`): RigAnimation => newMotion('front', { name, duration: 1, loop: false, id: id(n) });
const named = (m: RigAnimation, name: string): RigAnimation => ({ ...m, name });
const names = (l: readonly RigAnimation[]): string => l.map((m) => m.name).join();
const T0 = BUILTIN_TEMPLATES[0];

console.log('--- 差を当てる計算 ---');
{
  const [a, b, c, d] = [mot(1, 'a'), mot(2, 'b'), mot(3, 'c'), mot(4, 'd')];
  const now = [named(a, 'a2'), c, d]; // a を直した・b を消した・d を足した
  const x = diffMotions([a, b, c], now);
  check('足した・直した・消した', x.add.map((v) => v.m.id).join() === d.id && x.add[0].after === c.id && [...x.put.keys()].join() === a.id && [...x.drop].join() === b.id);
  check('当てると同じ一覧になる', names(patchMotions([a, b, c], x)) === 'a2,c,d');
  check('中身が同じなら違いは無い（別に読んだ物でも）', (() => { const e = diffMotions([a, b], JSON.parse(JSON.stringify([a, b])) as RigAnimation[]); return e.add.length + e.put.size + e.drop.size === 0; })());
  const own = [a, b, c, mot(9, 'こちら')];
  check('こちらで足した物は残り、同じ並びの所に入る', names(patchMotions(own, x)) === 'a2,c,d,こちら', names(patchMotions(own, x)));
  check('keep: 両方で直した物は、こちらの直しを残す（消された物も）', names(patchMotions([named(a, 'こちらの a'), named(b, 'こちらの b'), c], x, new Set([a.id, b.id]))) === 'こちらの a,こちらの b,c,d');
  check('こちらで消した物は、直されていても戻らない', names(patchMotions([b, c], x)) === 'c,d');
  const list = [c]; check('変わらなければ同じ配列', patchMotions(list, diffMotions([a], [a])) === list && patchMotions(list, { ...x, add: [] }) === list);
  check('前に並んでいた物が無ければ最後・先頭に足した物は先頭', names(patchMotions([a], diffMotions([c], [c, d]))) === 'a,d' && names(patchMotions([a], diffMotions([a], [d, a]))) === 'd,a');
}
{
  const [a, b] = [mot(1, 'a'), mot(2, 'b')];
  check('読む: 一覧でない物・壊れた文・無い時は null', parseMotions(null) === null && parseMotions('{{{') === null && parseMotions('{"a":1}') === null && parseMotions('') === null);
  const r = parseMotions(JSON.stringify([a, { id: 'user-zz' }, b]))!;
  check('読む: 壊れた動きは飛ばし、飛ばした事が分かる', names(r.list) === 'a,b' && !r.whole && parseMotions(JSON.stringify([a, b]))!.whole && parseMotions('[]')!.whole);
}

/** 同じブラウザの窓。書くと、ほかの窓にだけ合図が届く（hold = 合図をためる。release で届く）。 */
function browser(quota = Infinity) {
  const m = new Map<string, string>(); const wins: ((key: string | null) => void)[] = [];
  const w = { quota, hold: false, writes: 0, queue: [] as (() => void)[], m, wins,
    win() {
      const me = wins.length; wins.push(() => {});
      return createRigStore({
        templates: [T0], onStorage: (cb) => { wins[me] = cb; },
        storage: { getItem: (k) => m.get(k) ?? null, setItem(k, v) { if (v.length > w.quota) throw new Error('QuotaExceededError'); const same = m.get(k) === v; m.set(k, v); if (k === KEY) w.writes++; if (!same) wins.forEach((f, i) => { if (i !== me) { if (w.hold) w.queue.push(() => f(k)); else f(k); } }); } },
      });
    },
    release() { w.hold = false; for (const f of w.queue.splice(0)) f(); },
    saved: (): string => names(JSON.parse(m.get(KEY) ?? '[]') as RigAnimation[]) };
  return w;
}

console.log('--- 2 つの窓 ---');
{
  const b = browser(); const A = b.win(); const B = b.win(); const ev: string[] = []; A.subscribe((e) => ev.push(e));
  A.addMotion(mot(1, 'A の歩き'), '足す'); B.addMotion(mot(2, 'B の走り'), '足す');
  check('それぞれで作った動きが、置き場にも両方の一覧にも在る', b.saved() === 'A の歩き,B の走り' && names(A.motions) === b.saved() && names(B.motions) === b.saved(), b.saved());
  check('ほかの窓の分では 1 手を積まない・合図は出す', (() => { const n = ev.filter((e) => e === 'motions').length; A.undo(); return n === 2 && !A.canUndo; })());
  check('元に戻しても、ほかの窓の動きは消えない', names(A.motions) === 'B の走り' && b.saved() === 'B の走り' && names(B.motions) === 'B の走り', b.saved());
  A.redo(); check('やり直すと戻る', names(B.motions) === names(A.motions) && A.motions.length === 2);
  B.undo(); B.undo(); check('もう一方で元に戻しても同じ', b.saved() === 'A の歩き' && names(B.motions) === 'A の歩き', b.saved());
}
{
  const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); A.addMotion(mot(2, 'y'), '足す'); const B = b.win();
  A.commitMotion(named(A.motions[0], 'x A'), '直す'); B.commitMotion(named(B.motions[1], 'y B'), '直す');
  check('違う動きを直した: どちらの直しも残る', b.saved() === 'x A,y B' && names(A.motions) === 'x A,y B');
  B.commitMotion(named(B.motions[0], 'x B'), '直す'); check('同じ動きを直した: 後に書いた方', b.saved() === 'x B,y B' && names(A.motions) === 'x B,y B');
  A.removeMotion(id(2), '消す'); check('消した動きは、もう一方からも消える', b.saved() === 'x B' && names(B.motions) === 'x B');
  while (B.canUndo) B.undo();
  check('もう一方が元に戻しても、消した動きは戻らず、ほかの窓の直しも戻らない', !b.saved().includes('y') && b.saved() === names(B.motions), b.saved());
  A.undo(); check('消した窓で元に戻すと、両方に戻る', b.saved().includes('y') && names(B.motions) === b.saved(), b.saved());
}
{ // 合図が届く前に、両方が書く
  const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); A.addMotion(mot(2, 'y'), '足す'); const B = b.win(); b.hold = true;
  A.commitMotion(named(A.motions[0], 'x A'), '直す'); A.addMotion(mot(3, 'A 新'), '足す');
  B.commitMotion(named(B.motions[0], 'x B'), '直す');
  check('合図の前に書いても、書く前に読み直すので、ほかの窓の足した物は残る（同じ動きは後に書いた方）', b.saved() === 'x B,y,A 新' && names(B.motions) === 'x B,y,A 新', b.saved());
  b.release(); check('合図が届いた後は、両方が同じ', names(A.motions) === b.saved() && names(B.motions) === b.saved(), names(A.motions));
}
{ // 引いている途中
  const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); const B = b.win();
  B.previewMotion(named(B.motions[0], '途中')); A.addMotion(mot(2, 'A 新'), '足す');
  check('引いている途中は当てない', names(B.motions) === '途中');
  B.commitMotion(B.motions[0], '直す'); check('離すと、両方が残る', b.saved() === '途中,A 新' && names(B.motions) === '途中,A 新', b.saved());
  B.previewMotion(named(B.motions[0], '途中 2')); A.addMotion(mot(3, 'A 新 2'), '足す'); B.commitMotion(B.settled.motions[0], 'やめる');
  check('引くのをやめた時も、その後で当てる', names(B.motions) === '途中,A 新,A 新 2' && names(A.motions) === b.saved(), names(B.motions));
  const c = buildMannequin(T0); B.load(c); B.preview({ ...c, name: '引く' }); A.removeMotion(id(3), '消す'); const held = B.motions.length; B.commit({ ...c, name: '引いた' }, '骨');
  check('キャラクターを引いている時も同じ', held === 3 && B.motions.length === 2 && B.character?.name === '引いた');
}
{ // 控えの印
  const b = browser(); const A = b.win(); const B = b.win(); B.load(buildMannequin(T0)); const at = B.settled; A.addMotion(mot(1, 'x'), '足す');
  check('ほかの窓の分では、控えの印（settled）は変わらない = この窓で直した事にしない', B.settled === at && names(B.settled.motions) === 'x' && !B.canUndo);
  const n = b.writes; B.commit({ ...B.character!, name: '名前' }, '名前'); B.undo();
  check('受けただけの動きを、書き直さない', b.writes === n);
}
{ // いっぱい
  const b = browser(); b.m.set(KEY, JSON.stringify(Array.from({ length: RIG_MAX_MOTIONS - 1 }, (_, i) => mot(i + 1)))); const A = b.win(); const B = b.win(); b.hold = true;
  A.addMotion(mot(900, 'A の 200 個目'), '足す'); const before = b.m.get(KEY); B.addMotion(mot(901, 'B の 200 個目'), '足す');
  check('いっぱい: ほかの窓の動きを捨てず、書けなかった事にする', b.m.get(KEY) === before && B.motionsSaveFailed && B.motions.some((m) => m.id === id(901)) && B.motions.some((m) => m.id === id(900)));
  B.removeMotion(id(5), '消す'); check('1 つ消して入る数になれば、両方が入る', !B.motionsSaveFailed && (JSON.parse(b.m.get(KEY)!) as RigAnimation[]).length === RIG_MAX_MOTIONS && b.saved().includes('A の 200 個目') && b.saved().includes('B の 200 個目'));
  b.release(); check('もう一方も同じになる', A.motions.length === RIG_MAX_MOTIONS && names(A.motions) === b.saved());
}
{ // 書けなかった後に、ほかの窓が書く
  const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); const B = b.win(); b.quota = 1;
  B.commitMotion(named(B.motions[0], 'B の直し'), '直す'); b.quota = Infinity; A.commitMotion(named(A.motions[0], 'A の直し'), '直す'); A.addMotion(mot(2, 'A 新'), '足す');
  check('まだ書けていない直しは、ほかの窓が書いても消えない', B.motionsSaveFailed && names(B.motions) === 'B の直し,A 新', names(B.motions));
  B.addMotion(mot(3, 'B 新'), '足す'); check('次に書けた時に、合わせて書く', !B.motionsSaveFailed && b.saved() === 'B の直し,A 新,B 新', b.saved());
}
{ // 壊れた中身
  for (const [what, bad] of [['消された', null], ['壊れた文', '{{{'], ['一覧でない', '{"a":1}']] as const) {
    const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); if (bad === null) b.m.delete(KEY); else b.m.set(KEY, bad); b.wins[0](KEY);
    const held = names(A.motions); A.addMotion(mot(2, 'y'), '足す');
    check(`置き場が${what}: この窓の動きは消えず、次に全部を書く`, held === 'x' && b.saved() === 'x,y', b.saved());
  }
  const b = browser(); const A = b.win(); A.addMotion(mot(1, 'x'), '足す'); A.addMotion(mot(2, 'y'), '足す');
  b.m.set(KEY, JSON.stringify([mot(1, 'x'), { id: id(2) }, mot(3, 'z')])); b.wins[0](KEY);
  check('読めない動きが混ざっていたら、無い物を「消した」と取らない', names(A.motions) === 'x,z,y' || names(A.motions) === 'x,y,z', names(A.motions));
  b.wins[0]('assetmaker.rig.view'); b.wins[0](null); check('ほかの名前の合図では何もしない', A.motions.length === 3);
}
{ // 1 つの窓だけ: 書くバイトは、今の一覧をそのまま書いた物
  const b = browser(); const A = b.win(); let ok = true; const same = (): void => { if (b.m.get(KEY) !== JSON.stringify(A.motions)) ok = false; };
  A.load(buildMannequin(T0)); const none = !b.m.has(KEY);
  A.addMotion(mot(1, 'a'), ''); same(); A.addMotion(mot(2, 'b'), ''); same(); A.addMotion(mot(3, 'c'), ''); same(); A.removeMotion(id(2), ''); same(); A.undo(); same(); A.commitMotion(named(A.motions[0], 'a2'), ''); same(); A.undo(); same(); A.redo(); same(); A.importMotions([mot(7, 'i')], ''); same();
  const n = b.writes; A.commit({ ...A.character!, name: '名' }, '');
  check('1 つの窓だけの時は、今の一覧をそのまま書く・動きが変わらない手では書かない', none && ok && n === b.writes && n === 9, `${n} 回`);
}

console.log('--- 自分の素体の一覧（同じ決まり） ---');
{
  const TK = 'assetmaker.rig.templates'; const tpl = (n: number, name = `素体${n}`): RigTemplate => ({ ...T0, id: `user-tpl${n}`, name, builtin: false });
  const listOf = (s: RigStore): string => s.templates.filter((t) => !t.builtin).map((t) => t.name).join(); const saved = (b: ReturnType<typeof browser>): string => (JSON.parse(b.m.get(TK) ?? '[]') as RigTemplate[]).map((t) => t.name).join();
  {
    const b = browser(); const A = b.win(); const B = b.win(); const ev: string[] = []; A.subscribe((e) => ev.push(e));
    A.addTemplate(tpl(1, 'A')); B.addTemplate(tpl(2, 'B'));
    check('2 つの窓で 1 つずつ足した素体が、置き場にも両方の一覧にも在る', saved(b) === 'A,B' && listOf(A) === 'A,B' && listOf(B) === 'A,B', `${saved(b)}・${listOf(A)}・${listOf(B)}`);
    check('受けた時に template の合図を出す・開き直しても両方在る', ev.join() === 'template,template' && listOf(b.win()) === 'A,B', ev.join());
    B.addTemplate(tpl(1, 'A を直した')); check('同じ id を直した物も、もう一方に届く', listOf(A) === 'A を直した,B' && saved(b) === listOf(A), listOf(A));
  }
  { // 合図が届く前に、両方が書く
    const b = browser(); const A = b.win(); A.addTemplate(tpl(1)); A.addTemplate(tpl(2)); const B = b.win(); b.hold = true;
    A.addTemplate(tpl(3)); B.removeTemplate('user-tpl1');
    check('合図の前に書いても、書く前に読み直す（足した物は残り、消した物は戻らない）', saved(b) === '素体2,素体3' && listOf(B) === '素体2,素体3', saved(b));
    b.release(); check('合図が届いた後は、両方が同じ', listOf(A) === '素体2,素体3', listOf(A));
  }
  { // 使っている素体を、ほかの窓が消す
    const b = browser(); const A = b.win(); A.addTemplate(tpl(1)); const B = b.win(); const mine = B.templates.find((t) => t.id === 'user-tpl1')!; B.load(buildMannequin(mine)); const at = B.settled;
    A.removeTemplate('user-tpl1');
    check('使っている素体がほかの窓で消えても、開いているキャラはそのまま（一覧からは消える）', listOf(B) === '' && B.template === mine && B.settled === at && !B.canUndo, `${listOf(B)}・${B.template.id}`);
    B.addTemplate(tpl(2)); check('その後に書いても、消した素体は戻らない', saved(b) === '素体2' && listOf(A) === '素体2' && B.template === mine, saved(b));
  }
  { // 引いている途中・壊れた中身
    const b = browser(); const A = b.win(); const B = b.win(); const c = buildMannequin(T0); B.load(c); B.preview({ ...c, name: '引く' }); A.addTemplate(tpl(1)); const held = listOf(B); B.commit({ ...c, name: '引いた' }, '骨');
    check('引いている途中は、離してから当てる', held === '' && listOf(B) === '素体1' && B.character?.name === '引いた');
    b.m.set(TK, JSON.stringify([{ id: 'user-tpl1' }, tpl(2)])); b.wins[0](TK); check('読めない素体が混ざっていたら、無い物を「消した」と取らない', listOf(A).split(',').sort().join() === '素体1,素体2', listOf(A));
    b.m.set(TK, '{{{'); b.wins[0](TK); A.addTemplate(tpl(3)); check('壊れた中身: この窓の素体は消えず、次に全部を書く', saved(b) === listOf(A) && listOf(A).split(',').length === 3, saved(b));
  }
}

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
