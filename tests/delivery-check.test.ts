// 検品の画面の計算（一覧の合否・覚える決まり）・ファイルを開いて調べる所・AI を使った記録。docs/assetmaker/delivery-contract.md §3・§4・§6。
import { inflateSync, deflateSync } from 'node:zlib';
import { writePsdUint8Array } from 'ag-psd';
import type { RGBAImage } from '../src/core/types.ts';
import '../src/export/psd.ts';
import { addRule, changeRule, checkView, CURRENT_KEY, doneText, dropRule, factLine, freeName, headText, loadBook, outName, RULES_KEY, saveBook } from '../src/delivery/check-model.ts';
import { addUse, EMPTY_NOTE, noteEmpty, noteFrom, sheetHtml, sheetOf, sheetText } from '../src/delivery/ai-log.ts';
import { inspect, INSPECT_MAX_PIXELS } from '../src/delivery/inspect.ts';
import type { InspectIo } from '../src/delivery/inspect.ts';
import { newRule } from '../src/delivery/rule.ts';
import type { Facts } from '../src/delivery/facts.ts';
import { EMPTY_WORK, packWork, unpackWork } from '../src/project/work.ts';

let failed = 0;
const ok = (name: string, cond: boolean, info: unknown = ''): void => { if (!cond) failed++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : `  ${JSON.stringify(info)}`}`); };
const box = (w: number, h: number, x0: number, y0: number, x1: number, y1: number): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([200, 60, 40, 255], (y * w + x) * 4); return { data, width: w, height: h }; };

// ---- 決まりの箱 ----
const mem = (): Storage => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } } as unknown as Storage; };
{
  const s = mem(); let b = loadBook(s);
  ok('最初は決まりが無い（数は決めつけない）', b.rules.length === 0 && b.current === null);
  b = addRule(b, newRule('a', 'CNP'))!; b = addRule(b, newRule('b', 'CNP'))!;
  ok('同じ名前は番号で分ける・足した物を使う', b.rules.map((r) => r.name).join() === 'CNP,CNP 2' && b.current === 'b', b);
  b = changeRule(b, 'a', { size: { mode: 'exact', w: 2000, h: 2000 }, maxMB: 5 });
  saveBook(s, b); const again = loadBook(s);
  ok('覚えて、読み直せる', JSON.stringify(again) === JSON.stringify(b), again);
  s.setItem(CURRENT_KEY, 'zzz'); ok('無い決まりを指していたら、最初の物', loadBook(s).current === 'a');
  s.setItem(RULES_KEY, '{broken'); ok('壊れていても開ける', loadBook(s).rules.length === 0);
  const d = dropRule(b, 'b'); ok('消すと、隣の決まりになる', d.current === 'a' && d.rules.length === 1);
  ok('名前が空なら仮の名前', freeName([], '  ') === '新しい決まり');
  const full = { rules: Array.from({ length: 50 }, (_, i) => newRule(`r${i}`, `n${i}`)), current: 'r0' }; ok('50 個まで', addRule(full, newRule('x', 'x')) === null);
}

// ---- 一覧の合否 ----
const fact = (name: string, w: number, over: Partial<Facts> = {}): Facts => ({ name, bytes: 1000, layers: null, info: { format: 'png', width: w, height: w, bits: 8, mode: 'RGB', alpha: true, color: { kind: 'none', name: null }, dpi: null, animated: false }, pix: { width: w, height: w, margins: { left: 5, right: 5, top: 5, bottom: 5 }, by: 'alpha', clear: 0.5, specks: { count: 0, x: 0, y: 0 } }, ...over });
{
  const r = { ...newRule('r', 'R'), size: { mode: 'exact' as const, w: 100, h: 100 }, pattern: 'a_{番号:2}' };
  const v = checkView([{ id: '1', facts: fact('x/a_01.png', 100) }, { id: '2', facts: fact('x/a_02.png', 200) }, { id: '3', facts: fact('y/a_01.png', 100) }, { id: '4', facts: fact('x/a_05.png', 60) }], r);
  ok('合格・直す・自動で直せる数', v.pass === 1 && v.bad === 3 && v.fix === 1, v);
  ok('同じ名前を見つける（フォルダが違っても）', v.rows[2].findings.some((f) => f.id === 'dup' && f.text.includes('x/a_01.png')));
  ok('番号の抜け', v.gaps === '番号が抜けています: 3・4', v.gaps);
  ok('足りない大きさは、自動では伸ばさない', v.rows[3].bad && !v.rows[3].fix);
  ok('見出し', headText(v, 0) === '直す 3 枚・合格 1 枚' && headText(checkView([{ id: '1', facts: fact('a_01.png', 100) }], r), 0) === '1 枚すべて合格です' && headText(v, 2).includes('残り 2 枚'));
  ok('写しの名前は PNG・フォルダは保つ', outName(v.rows[1], r) === 'x/a_02.png');
  ok('名前の下の 1 行', factLine(fact('a.png', 100)) === 'PNG・100×100・0.00MB', factLine(fact('a.png', 100)));
  ok('終わりの文', doneText(3, 2, 1, 4) === '直した写し 3 枚を保存しました。うち 1 枚は、手で直す所が残っています。合格した 4 枚はそのまま入れました。1 枚は作れませんでした');
}

// ---- 開いて調べる ----
const io = (im: RGBAImage | null): InspectIo => ({ inflate: async (b) => new Uint8Array(inflateSync(b)), decode: async () => { if (!im) throw new Error('x'); return im; } });
const pngHead = (w: number, h: number): Uint8Array => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]); const v = new DataView(b.buffer); v.setUint32(16, w); v.setUint32(20, h); b.set([8, 6, 0, 0, 0], 24); return b; };
{
  const a = await inspect('a.png', pngHead(40, 40), io(box(40, 40, 10, 10, 30, 30)));
  ok('PNG: 大きさと余白', a.facts.info?.width === 40 && a.facts.pix?.margins?.left === 10 && a.image !== null, a.facts);
  const rot = await inspect('a.jpg', pngHead(40, 20), io(box(20, 40, 2, 2, 18, 38)));
  ok('回転の印がある写真は、見えている向きの大きさ', rot.facts.info?.width === 20 && rot.facts.info.height === 40);
  const bad = await inspect('b.png', new TextEncoder().encode('これは画像ではありません'), io(null));
  ok('画像でない物は理由つき', bad.facts.info === null && !!bad.facts.error && bad.image === null, bad.facts);
  const cut = await inspect('c.png', pngHead(40, 40), io(null));
  ok('中身の壊れた PNG も「開けません」', cut.facts.info === null && cut.facts.error === '開けません。ファイルが壊れています', cut.facts);
  const big = await inspect('d.png', pngHead(20000, 20000), io(null));
  ok('大きすぎる絵は、大きさだけ見る', big.facts.info?.width === 20000 && big.facts.pix === null && 20000 * 20000 > INSPECT_MAX_PIXELS && !!big.facts.error);
  ok('空のファイル', (await inspect('e.png', new Uint8Array(0), io(null))).facts.error === '空のファイルです');
}
{
  const im = (d: RGBAImage) => d as unknown as ImageData;
  const psd = writePsdUint8Array({ width: 40, height: 40, imageData: im(box(40, 40, 10, 10, 30, 30)), children: [
    { name: 'レイヤー 1', left: 0, top: 0, imageData: im(box(40, 40, 10, 10, 30, 30)) },
    { name: '表情', hidden: true, children: [{ name: '目', left: 0, top: 0, imageData: im(box(40, 40, 12, 12, 14, 14)) }] },
    { name: '空き', left: 0, top: 0, imageData: im(box(4, 4, 0, 0, 0, 0)) },
  ] });
  const r = await inspect('a.psd', psd, io(null)); const L = r.facts.layers ?? [];
  ok('PSD: レイヤーの名前・階層・非表示・空', L.map((l) => `${l.path}/${l.name}:${l.hidden ? 'h' : ''}${l.empty ? 'e' : ''}`).join(' ') === '/空き:e /表情:h 表情/目:h /レイヤー 1:', L);
  ok('PSD: 見えている絵の余白', r.facts.pix?.margins?.left === 10 && r.facts.info?.format === 'psd', r.facts);
  const v = checkView([{ id: '1', facts: r.facts }], { ...newRule('r', 'R'), layers: { need: ['髪'], defaultNames: true, empty: true, hidden: true, dup: false } });
  ok('PSD: 足りない・名前が仮・空・非表示を全部言う（自動では直さない）', v.rows[0].findings.filter((f) => f.id === 'layers').length === 4 && !v.rows[0].fix, v.rows[0].findings);
}

// ---- AI を使った記録 ----
{
  const t = new Date(2026, 11, 23, 10); let n = addUse(EMPTY_NOTE, { step: '中割り', tool: 'RIFE', model: 'rife-v4.6', scope: 'rig', at: t });
  n = addUse(n, { step: '中割り', tool: 'RIFE', model: 'rife-v4.6', scope: 'rig', at: t });
  n = addUse(n, { step: '拡大', tool: 'ESRGAN-slim', model: '', scope: 'image', at: t, once: true }); n = addUse(n, { step: '拡大', tool: 'ESRGAN-slim', model: '', scope: 'image', at: t, once: true });
  ok('同じ工程は 1 行・回数だけ増える', n.uses.length === 2 && n.uses[0].count === 2 && n.uses[1].count === 1, n.uses);
  ok('形をそろえて読み直せる', JSON.stringify(noteFrom(JSON.parse(JSON.stringify(n)))) === JSON.stringify(n));
  ok('おかしな物は捨てる', noteFrom({ uses: [{ step: 1 }, null, { step: 'a', tool: 'b', scope: 'x' }] }).uses.length === 0 && noteEmpty(noteFrom(null)));
  const s = sheetOf({ ...n, author: 'R', client: '<b>社', memo: '線は手描き', uses: [...n.uses, { ...n.uses[0], step: '外した物', on: false }] }, 'sakuya', t);
  ok('1 枚: 見出しと行', s.head.map((h) => h[1]).join() === 'sakuya,R,<b>社,2026年12月23日' && s.rows.length === 2 && s.rows[0].tool === 'RIFE / rife-v4.6' && s.rows[0].when === '2026年12月23日・2 回', s);
  const html = sheetHtml(s); ok('HTML: 字をそのまま安全に出す・外の物を読まない', html.includes('&lt;b&gt;社') && !/https?:|<script|src=/.test(html) && html.includes('線は手描き') && !html.includes('外した物'));
  ok('文: 1 行ずつ', sheetText(s).includes('・中割り: RIFE / rife-v4.6、この PC、2026年12月23日・2 回'), sheetText(s));
  const none = sheetOf(EMPTY_NOTE, 'a', t); ok('使っていなければ、記録に無いと書く（使っていないとは言い切らない）', none.none === 'アセットメーカーの記録には、AI を使った工程はありません。' && none.foot === '');
  const png = { encode: async (i: RGBAImage) => new Uint8Array(i.data), decode: async (b: Uint8Array) => ({ data: new Uint8ClampedArray(b), width: 2, height: 2 }) };
  const z = { deflate: async (b: Uint8Array) => new Uint8Array(deflateSync(b)), inflate: async (b: Uint8Array) => new Uint8Array(inflateSync(b)) };
  const w = { ...EMPTY_WORK, name: 'a', source: { name: 'a.png', via: 'PNG', image: box(2, 2, 0, 0, 2, 2) } };
  const back = await unpackWork(await packWork({ ...w, ai: n }, png, z), png, z); ok('作品ファイルに残る', JSON.stringify(back.work.ai) === JSON.stringify(n), back.work.ai);
  const plain = await unpackWork(await packWork({ ...w, ai: EMPTY_NOTE }, png, z), png, z); ok('使っていなければ、前と同じ形のファイル', plain.work.ai === undefined);
}
console.log(failed ? `${failed} 件が失敗` : 'すべて成功');
process.exit(failed ? 1 : 0);
