// Run with: node --experimental-strip-types --no-warnings tests/delivery-rule.test.ts
// 納品の決まり・合否・直した写し。docs/assetmaker/delivery-contract.md §3〜§5。
import { isDefaultLayerName, pixelFacts, withoutSpecks } from '../src/delivery/facts.ts';
import type { Facts } from '../src/delivery/facts.ts';
import type { FileInfo } from '../src/delivery/file-info.ts';
import { fixImage, fixedName, recheck } from '../src/delivery/fix.ts';
import { judge, judgeList, toCsv } from '../src/delivery/judge.ts';
import type { FindingId } from '../src/delivery/judge.ts';
import { matchName, newRule, patternOf, ruleFrom, ruleFromFile, ruleFromSample, ruleSummary, ruleToFile, rulesFrom, suggestName } from '../src/delivery/rule.ts';
import type { DeliveryRule } from '../src/delivery/rule.ts';
import type { RGBAImage } from '../src/core/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (ok) passes++; else failures++; }

/** w×h の透明（bg を渡せばその色）の中に、x,y から bw×bh の四角。 */
function pic(w: number, h: number, x: number, y: number, bw: number, bh: number, bg?: number[], dots: [number, number][] = []): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const o = (j * w + i) * 4; if (i >= x && i < x + bw && j >= y && j < y + bh) data.set([200, 60, 40, 255], o); else if (bg) data.set([...bg, 255], o); }
  for (const [i, j] of dots) data.set([10, 10, 10, 255], (j * w + i) * 4);
  return { data, width: w, height: h };
}
const INFO: FileInfo = { format: 'png', width: 0, height: 0, bits: 8, mode: 'RGB', alpha: true, color: { kind: 'srgb', name: 'sRGB' }, dpi: null, animated: false };
const facts = (im: RGBAImage, name = 'CNP_0012.png', info: Partial<FileInfo> = {}, more: Partial<Facts> = {}): Facts => ({ name, bytes: 100_000, info: { ...INFO, width: im.width, height: im.height, ...info }, pix: pixelFacts(im), layers: null, ...more });
const rule = (p: Partial<DeliveryRule>): DeliveryRule => ({ ...newRule('a', '試し'), ...p });
const ids = (f: Facts, r: DeliveryRule): FindingId[] => judge(f, r).filter((x) => x.level === 'ng').map((x) => x.id);

// ---- 1. 画素 -----------------------------------------------------------------------------------
{
  const p = pixelFacts(pic(200, 100, 20, 10, 60, 50));
  check('余白: 透けた絵は中身の外接から', p.by === 'alpha' && JSON.stringify(p.margins) === '{"left":20,"right":120,"top":10,"bottom":40}', JSON.stringify(p.margins));
  const c = pixelFacts(pic(200, 100, 20, 10, 60, 50, [255, 255, 255]));
  check('余白: 四隅が同じ色なら、その色から', c.by === 'color' && c.margins?.left === 20 && c.clear === 0);
  const g = pic(50, 50, 10, 10, 20, 20, [255, 255, 255]); g.data.set([0, 0, 0, 255], 0);
  check('余白: 四隅が違えば測らない', pixelFacts(g).by === null);
  const s = pic(400, 300, 100, 80, 150, 120, undefined, [[5, 5], [390, 290], [391, 290]]); const q = pixelFacts(s);
  check('点: 離れた点を数え、余白には入れない', q.specks.count === 2 && q.specks.x === 5 && q.margins?.left === 100, JSON.stringify(q));
  const w = withoutSpecks(s); check('点を消すと、中身だけが残る', pixelFacts(w).specks.count === 0 && w.data[(80 * 400 + 100) * 4 + 3] === 255 && w.data[(5 * 400 + 5) * 4 + 3] === 0);
  const two = pic(300, 300, 20, 20, 100, 100); for (let j = 200; j < 212; j++) for (let i = 200; i < 212; i++) two.data.set([0, 0, 0, 255], (j * 300 + i) * 4);
  check('離れていても、小さな部品（12px 角）は点にしない', pixelFacts(two).specks.count === 0);
  check('空の絵', pixelFacts(pic(20, 20, 0, 0, 0, 0)).margins === null);
}

// ---- 2. 名前 -----------------------------------------------------------------------------------
{
  check('型: 桁', matchName('CNP_0012', 'CNP_{番号:4}').ok && !matchName('CNP_12', 'CNP_{番号:4}').ok && matchName('CNP_12', 'CNP_{番号}').number === 12);
  check('型: 英字・名前・*', matchName('mitama_smile', '{英字}_{名前}').ok && matchName('x', '*').ok && !matchName('みたま', '{英字}').ok);
  check('型: 記号はそのまま（正規表現にしない）', matchName('a.b(1)', 'a.b({番号})').ok && !matchName('axb(1)', 'a.b({番号})').ok);
  check('案: 桁・全角・空白・大文字小文字', suggestName('cnp 12', 'CNP_{番号:4}', false) === 'CNP_0012' && suggestName('ＣＮＰ＿００１２', 'CNP_{番号:4}', true) === 'CNP_0012', String(suggestName('cnp 12', 'CNP_{番号:4}', false)));
  check('案: 直せない名前は null', suggestName('みたま', 'CNP_{番号:4}', false) === null && suggestName('みたま', '', true) === null && suggestName('CNP_0012', 'CNP_{番号:4}', true) === null);
  check('見本の名前 → 型', patternOf('CNP_0012') === 'CNP_{番号:4}' && patternOf('rough') === '');
  const l = judgeList(['a/CNP_0001.png', 'CNP_0002.png', 'b/cnp_0001.PNG', 'CNP_0005.png'], rule({ pattern: 'CNP_{番号:4}' }));
  check('一覧: 同じ名前と番号の抜け', l.dup.get('b/cnp_0001.PNG') === 'a/CNP_0001.png' && l.gaps === '番号が抜けています: 3・4', JSON.stringify([...l.dup, l.gaps]));
}

// ---- 3. 合否 -----------------------------------------------------------------------------------
{
  const im = pic(200, 100, 20, 10, 60, 50);
  check('新しい決まりは、ほとんど何も言わない', ids(facts(im), newRule('x', 'x')).length === 0 && ruleSummary(newRule('x', 'x')) === 'まだ何も決めていません');
  check('大きさ: ちょうど・以下・以上・比', ids(facts(im), rule({ size: { mode: 'exact', w: 200, h: 100 } })).length === 0 && ids(facts(im), rule({ size: { mode: 'exact', w: 100, h: 100 } })).includes('size') && ids(facts(im), rule({ size: { mode: 'max', w: 150, h: 150 } })).includes('size') && ids(facts(im), rule({ size: { mode: 'min', w: 150, h: 150 } })).includes('size') && ids(facts(im), rule({ size: { mode: 'ratio', w: 2, h: 1 } })).length === 0);
  const M = { unit: 'px' as const, min: 15, max: null, center: false };
  check('余白: 足りない・%・広すぎ・真ん中', ids(facts(im), rule({ margin: M })).includes('margin') && ids(facts(im), rule({ margin: { ...M, min: 10, unit: '%' } })).length === 0 && ids(facts(im), rule({ margin: { ...M, min: null, max: 5 } })).includes('margin') && ids(facts(im), rule({ margin: { ...M, min: null, center: true } })).includes('center'));
  const cut = judge(facts(pic(200, 100, 0, 10, 60, 50)), rule({ margin: M }))[0];
  check('余白 0 は、切れているかもしれないと言い、自動では直さない', /切れているかも/.test(cut.text) && !cut.auto);
  check('透過', ids(facts(pic(20, 20, 5, 5, 5, 5, [255, 255, 255])), rule({ alpha: 'need' })).includes('alpha') && ids(facts(im), rule({ alpha: 'none' })).includes('alpha') && ids(facts(im), rule({ alpha: 'need' })).length === 0);
  check('形式・容量・色・解像度・細かさ', ids(facts(im, 'a.png', { color: { kind: 'other', name: 'Display P3' }, bits: 16, dpi: 72 }, { bytes: 3e6 }), rule({ formats: ['jpg'], maxMB: 2, dpi: 350, bits8: true })).join() === 'format,bytes,color,dpi,bits');
  check('sRGB の印が無い絵は合格', ids(facts(im, 'a.png', { color: { kind: 'none', name: null } }), rule({})).length === 0);
  const layers = [{ name: 'レイヤー 12', path: '', hidden: false, empty: false }, { name: '線画', path: '', hidden: true, empty: true }, { name: '線画', path: '', hidden: false, empty: false }];
  const psd = judge(facts(im, 'a.psd', { format: 'psd' }, { layers }), rule({ layers: { need: ['色', '線画'], defaultNames: true, empty: true, hidden: true, dup: true } }));
  check('PSD のレイヤー: 無い・初期名・空・非表示・同じ名前', psd.length === 5 && psd.every((x) => x.id === 'layers' && !x.auto) && /「色」/.test(psd[0].text), psd.map((x) => x.text).join(' | '));
  check('初期名の見分け', ['レイヤー 1', 'レイヤー1のコピー', 'Layer 3 copy 2', 'グループ 4', '', '背景のコピー'].every(isDefaultLayerName) && ['背景', '線画', 'レイヤー効果', 'layered hair', '髪 1'].every((n) => !isDefaultLayerName(n)));
  check('読めないファイル', ids({ name: 'x.png', bytes: 3, info: null, pix: null, layers: null, error: 'x' }, rule({})).join() === 'read');
}

// ---- 4. 直した写し -------------------------------------------------------------------------------
{
  const go = (im: RGBAImage, r: DeliveryRule, info: Partial<FileInfo> = {}, name = 'CNP_0012.png'): { im: RGBAImage; left: string } => { const f = facts(im, name, info); const x = fixImage(im, r); return { im: x, left: recheck(f, x, 1000, r).map((z) => z.text).join(' / ') }; };
  const M = { unit: 'px' as const, min: 40, max: null, center: true };
  const a = go(pic(1000, 1400, 100, 5, 700, 1300, undefined, [[3, 3]]), rule({ size: { mode: 'exact', w: 800, h: 800 }, margin: M }));
  check('大きさ + 余白 + 真ん中 + 点: 直したら合格', a.im.width === 800 && a.im.height === 800 && a.left === '', a.left);
  const b = go(pic(300, 300, 5, 50, 100, 100), rule({ margin: { ...M, min: 30 } }));
  check('余白だけの決まり: 絵は伸び縮みさせず、枠を合わせる', b.im.width === 160 && b.im.height === 160 && b.left === '', `${b.im.width}×${b.im.height} ${b.left}`);
  const p = go(pic(300, 200, 2, 30, 100, 120), rule({ margin: { unit: '%', min: 10, max: null, center: false } }));
  check('余白が % の決まり', p.left === '', `${p.im.width}×${p.im.height} ${p.left}`);
  const c = go(pic(300, 200, 40, 30, 100, 100), rule({ alpha: 'none', size: { mode: 'ratio', w: 1, h: 1 } }));
  check('比と白敷き', c.im.width === 300 && c.im.height === 300 && c.im.data[3] === 255 && c.im.data[0] === 255 && c.left === '', c.left);
  const d = go(pic(3000, 2000, 200, 200, 1000, 1000), rule({ size: { mode: 'max', w: 1500, h: 1500 }, formats: ['png'], dpi: 350 }), { format: 'jpg', color: { kind: 'other', name: 'Display P3' } }, 'x.jpg');
  check('縮める・形式・色・解像度', d.im.width === 1500 && d.im.height === 1000 && d.left === '', d.left);
  const ok = pic(200, 200, 50, 50, 100, 100); const same = fixImage(ok, rule({ size: { mode: 'exact', w: 200, h: 200 }, margin: { ...M, min: 20 } }));
  check('合っている絵は 1 画素も変えない', same === ok);
  const small = facts(pic(100, 100, 10, 10, 80, 80)); const big = rule({ size: { mode: 'exact', w: 1000, h: 1000 } });
  check('大きく伸ばす直しは、自動ではしない', judge(small, big).every((x) => !x.auto) && /ぼやけ/.test(judge(small, big)[0].how));
  check('直した名前', fixedName('dir/cnp 7.jpg', rule({ pattern: 'CNP_{番号:4}' })) === 'dir/CNP_0007.png');
}

// ---- 5. 覚える・渡す・見本 -----------------------------------------------------------------------
{
  const r = rule({ size: { mode: 'exact', w: 2000, h: 2000 }, pattern: 'CNP_{番号:4}', formats: ['png'], alpha: 'need', margin: { unit: 'px', min: 40, max: null, center: true } });
  check('保存して読むと同じ', JSON.stringify(rulesFrom(JSON.stringify([r]))) === JSON.stringify([r]) && JSON.stringify(ruleFromFile(ruleToFile(r), 'a')) === JSON.stringify(r));
  check('壊れた物は捨てる', rulesFrom('{').length === 0 && ruleFrom({ id: 'a' }) === null && ruleFromFile('{"rule":{}}', 'a') === null && ruleFrom({ id: 'a', name: 'x', size: { mode: 'exact', w: -1, h: 'x' }, margin: 3, formats: 'png' })?.size.mode === 'any');
  const s = ruleFromSample(facts(pic(2000, 2000, 100, 80, 1700, 1800), 'in/CNP_0012.png', { dpi: 350 }), 'n', '見本から');
  check('見本から: 大きさ・透過・名前・解像度・ゆるめの余白', s.size.w === 2000 && s.alpha === 'need' && s.pattern === 'CNP_{番号:4}' && s.dpi === 350 && s.margin.min === 40 && s.formats.join() === 'png', JSON.stringify(s));
  check('見本そのものは合格', ids(facts(pic(2000, 2000, 100, 80, 1700, 1800), 'in/CNP_0012.png', { dpi: 350 }), s).length === 0);
  const csv = toCsv([{ facts: facts(pic(20, 20, 5, 5, 5, 5), '=x,"y".png'), findings: judge(facts(pic(20, 20, 5, 5, 5, 5)), r) }], r);
  check('表: 引用と、式に化けない書き方', csv.startsWith('\ufeff') && csv.includes('"\'=x,""y"".png",直す,PNG,20,20'), csv.split('\r\n')[1]);
}

{ // 置き直しは、絵の大きさを変えない・番号の桁違いは、抜けに数えない
  const r: DeliveryRule = { ...newRule('c', 'c'), size: { mode: 'exact', w: 100, h: 100 }, margin: { unit: 'px', min: 5, max: null, center: true }, pattern: 'a_{番号:3}' };
  const off = pic(100, 100, 10, 20, 40, 40); const f = judge(facts(off, 'a_001.png'), r).find((x) => x.id === 'center');
  check('左右の寄りだけなら、自動で直せる', f?.auto === true, JSON.stringify(f));
  const p = pixelFacts(fixImage(off, r)); check('寄りの直しは、中身の大きさを変えない', p.margins?.left === 30 && p.margins.right === 30 && p.margins.top + p.margins.bottom === 60, JSON.stringify(p.margins));
  const half = pixelFacts(fixImage(pic(200, 200, 60, 60, 80, 80), r)); check('絵ごと縮めて余白も合うなら、収まりを変えない', half.margins !== null && Math.abs(half.margins.left - 30) <= 1 && Math.abs(half.margins.top - 30) <= 1, JSON.stringify(half.margins));
  const far = judge(facts(pic(100, 100, 45, 45, 10, 10), 'a_001.png'), { ...r, margin: { ...r.margin, max: 10 } }).find((x) => x.id === 'margin'); check('中身を大きく伸ばす直しは、自動ではしない', far?.auto === false, JSON.stringify(far));
  check('桁違いの名前も、番号は数える', judgeList(['a_001.png', 'a_2.png', 'a_003.png', 'a_005.png'], r).gaps === '番号が抜けています: 4', String(judgeList(['a_001.png', 'a_2.png', 'a_003.png', 'a_005.png'], r).gaps));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
