// Run with: node --experimental-strip-types --no-warnings tests/line-fill.test.ts
// 線画の自動下塗りの計算の試験（契約 docs/assetmaker/flat-contract.md）。PSD は line-fill-psd.test.ts。
import type { RGBAImage } from '../src/core/types.ts';
import { extractLineArt } from '../src/cutout/lineart.ts';
import { LINEART_DEFAULT } from '../src/cutout/types.ts';
import { readLines } from '../src/flat/line.ts';
import { autoColor, carry, fill, fillNew, firstPlan, fromHex, recolor, rename, rows, toHex } from '../src/flat/model.ts';
import { segment } from '../src/flat/segment.ts';
import { FLAT_DEFAULT, MAX_REGIONS, autoGap } from '../src/flat/types.ts';
import type { Segmentation } from '../src/flat/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (ok) passes++; else failures++; }

type P = readonly [number, number];
/** 白い紙に、縁のなめらかな線を引く。 */
class Paper {
  readonly img: RGBAImage; readonly w: number; readonly h: number;
  constructor(w: number, h: number) { this.w = w; this.h = h; this.img = { data: new Uint8ClampedArray(w * h * 4).fill(255), width: w, height: h }; }
  line(pts: readonly P[], r: number, c: readonly [number, number, number] = [0, 0, 0]): this {
    const { w, h } = this; const d = this.img.data;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay] = pts[k]; const [bx, by] = pts[k + 1]; const dx = bx - ax; const dy = by - ay; const l2 = dx * dx + dy * dy || 1;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r - 1)); y <= Math.min(h - 1, Math.max(ay, by) + r + 1); y++) for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)); x <= Math.min(w - 1, Math.max(ax, bx) + r + 1); x++) {
        const t = Math.min(1, Math.max(0, ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / l2)); const a = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(x + 0.5 - ax - dx * t, y + 0.5 - ay - dy * t)));
        for (let j = 0; j < 3; j++) d[(y * w + x) * 4 + j] = Math.min(d[(y * w + x) * 4 + j], Math.round(255 * (1 - a) + c[j] * a));
      }
    }
    return this;
  }
  box(x0: number, y0: number, x1: number, y1: number, r = 1.5): this { return this.line([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], r); }
}
const cut = (p: Paper, o: Partial<typeof FLAT_DEFAULT> = {}, fences: Parameters<typeof segment>[2] = []): Segmentation => segment(readLines(p.img), { ...FLAT_DEFAULT, ...o }, fences);
const at = (s: Segmentation, x: number, y: number): number => s.labels[y * s.width + x];
/** 右の辺に gap 画素のすき間がある箱。 */
const open = (gap: number): Paper => new Paper(400, 300).line([[250, 150 - gap / 2 - 1.5], [250, 60], [80, 60], [80, 240], [250, 240], [250, 150 + gap / 2 + 1.5]], 1.5);

// ---- 漏れない ------------------------------------------------------------------------------
{
  for (const g of [2, 5, 9, 12]) { const s = cut(open(g), { gap: 12 }); check(`すき間 ${g} px: 12 px の設定で漏れない`, at(s, 150, 150) !== at(s, 350, 150) && s.regions.length === 2, `面 ${s.regions.length}`); }
  const wide = cut(open(24), { gap: 12 }); check('すき間 24 px は、12 px の設定ではつながる', at(wide, 150, 150) === at(wide, 350, 150));
  check('設定を 30 px にすると分かれる', (() => { const s = cut(open(24), { gap: 30 }); return at(s, 150, 150) !== at(s, 350, 150); })());
  check('すき間 0 px は、つながっていれば 1 つ', cut(open(3), { gap: 0 }).regions.length === 1);
  const s = cut(open(8), { gap: 12 }); let bad = 0; for (let y = 64; y < 236; y++) for (let x = 84; x < 246; x++) if (at(s, x, y) !== at(s, 150, 150)) bad++; for (let y = 0; y < 300; y++) for (let x = 256; x < 400; x++) if (at(s, x, y) !== at(s, 350, 150)) bad++;
  check('分かれ目は、すき間の所', bad === 0, `${bad} 画素`);
  // ずれた 2 本の線の端: 分かれ目は端から端へのまっすぐな線（どちらの色も、相手の線の内側へ入り込まない）
  const sk = cut(new Paper(400, 400).line([[150, 193], [170, 60], [330, 60], [330, 340], [130, 340], [142, 203]], 2), { gap: 16 }); const inside = at(sk, 250, 200); let slip = 0;
  for (let y = 196; y <= 200; y++) { const edge = 149.5 - ((y - 193) / 10) * 8; for (let x = 100; x < 250; x++) if (Math.abs(x + 0.5 - edge) > 3 && (at(sk, x, y) === inside) !== (x > edge)) slip++; } for (let y = 206; y < 330; y++) { const e2 = 142 - ((y - 203) / 137) * 12; for (let x = Math.ceil(e2) + 1; x < 320; x++) if (at(sk, x, y) !== inside) slip++; }
  check('ずれた線の端どうしは、まっすぐに分かれる', slip === 0 && at(sk, 100, 200) !== inside, `${slip} 画素`);
  check('背景は四隅につながる面だけ', s.regions.map((r) => r.corner).join() === (at(s, 1, 1) === 1 ? 'true,false' : 'false,true'));
}
// ---- 細くなる所・でこぼこで割らない ----------------------------------------------------------
{
  const w = cut(new Paper(500, 300).line([[60, 60], [460, 150], [60, 240], [60, 60]], 1.5), { gap: 20 });
  check('とがった角の先まで 1 つの面', w.regions.length === 2 && at(w, 420, 150) === at(w, 100, 150), `面 ${w.regions.length}`);
  const strand: P[] = []; for (let i = 0; i <= 40; i++) strand.push([60 + i * 9, 150 - 9 + Math.sin(i * 1.3) * 1.2]); const low = strand.map(([x], i): P => [x, 159 + Math.cos(i * 1.7) * 1.2]);
  const h = cut(new Paper(500, 300).line([...strand, ...low.reverse(), strand[0]], 1.2), { gap: 24, small: 4 });
  check('すき間の設定より細い、でこぼこの帯も 1 つの面', h.regions.length === 2, `面 ${h.regions.length}`);
}
// ---- 線の下・小さい面 -------------------------------------------------------------------------
{
  const s = cut(new Paper(300, 200).box(60, 50, 240, 150, 4).line([[150, 50], [150, 150]], 4)); check('線の下まで、どこかの面の色が入る', s.labels.every((v) => v > 0) && s.regions.length === 3);
  check('線のまん中で分かれる', Math.abs([...Array(20).keys()].findIndex((i) => at(s, 140 + i, 100) === at(s, 200, 100)) - 10) <= 1);
  check('面の範囲と広さが合う', s.regions.every((r, i) => { let n = 0; let ok = true; for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) if (at(s, x, y) === i + 1) { n++; if (x < r.x0 || x >= r.x1 || y < r.y0 || y >= r.y1) ok = false; } return ok && n === r.area && at(s, r.cx, r.cy) === i + 1; }));
  const d = new Paper(300, 200).box(60, 50, 240, 150).box(100, 90, 107, 97, 1); check('点ほどの面は消えて、まわりの色になる', cut(d, { small: 8 }).regions.length === 2 && cut(d, { small: 0 }).regions.length === 3);
  const grid = new Paper(900, 900); for (let i = 1; i < 40; i++) grid.line([[i * 22, 0], [i * 22, 899]], 1).line([[0, i * 22], [899, i * 22]], 1); const m = cut(grid, { small: 3 });
  check(`面が多すぎるときは ${MAX_REGIONS} まで減らす`, m.regions.length <= MAX_REGIONS && m.regions.length > MAX_REGIONS * 0.9 && m.resolved.small > 3, `面 ${m.regions.length}・まとめる大きさ ${m.resolved.small}`);
  const none = segment(readLines(new Paper(50, 40).img), FLAT_DEFAULT); check('真っ白な紙でも落ちない', none.regions.length === 1 && none.regions[0].corner);
  const black = new Paper(50, 40); black.img.data.fill(0); for (let i = 3; i < black.img.data.length; i += 4) black.img.data[i] = 255; check('真っ黒でも落ちない', segment(readLines(black.img), FLAT_DEFAULT).regions.length === 0);
  check('1 画素の絵でも落ちない', cut(new Paper(1, 1)).labels.length === 1);
}
// ---- 線は変えない -----------------------------------------------------------------------------
{
  const over = (l: RGBAImage, b: RGBAImage): number => { let m = 0; for (let i = 0; i < l.data.length; i += 4) for (let k = 0; k < 3; k++) { const a = l.data[i + 3] / 255; m = Math.max(m, Math.abs(l.data[i + k] * a + 255 * (1 - a) - b.data[i + k])); } return m; };
  const p = new Paper(300, 200).box(40, 40, 200, 160, 2.3).line([[60, 60], [180, 140]], 1.7, [200, 40, 60]).line([[60, 140], [180, 60]], 1.1, [90, 160, 230]); const s = readLines(p.img);
  check('白い紙: 線画を白の上に置くと、元の絵と同じ（黒・赤・水色・縁のなめらかさ）', s.kind === 'white' && over(s.line, p.img) <= 1.01, `差 ${over(s.line, p.img).toFixed(2)}`);
  const before = new Uint8ClampedArray(p.img.data); readLines(p.img); check('入力を書き換えない', before.every((v, i) => v === p.img.data[i]));
  const c = readLines(s.line); check('透明な地の線画は、1 画素も変えない', c.kind === 'clear' && c.line.data.every((v, i) => v === s.line.data[i]));
  const a = segment(s, FLAT_DEFAULT); const b = segment(c, FLAT_DEFAULT); check('白い紙でも透明な地でも、同じ面分け', a.labels.every((v, i) => v === b.labels[i]));
  const w: RGBAImage = { ...s.line, data: s.line.data.map((v, i) => (i % 4 === 3 ? v : 255)) as Uint8ClampedArray }; check('白い線だけの絵も読める', segment(readLines(w), FLAT_DEFAULT).regions.length === a.regions.length && a.regions.length > 1, `面 ${a.regions.length}`);
  const g = new Paper(300, 200).box(40, 40, 200, 160, 2.3); for (let i = 0; i < g.img.data.length; i++) if (i % 4 !== 3) g.img.data[i] = Math.round(g.img.data[i] * 0.86) + ((i * 7919) % 5) - 2; const gs = readLines(g.img); let dirt = 0; for (let y = 80; y < 120; y++) for (let x = 80; x < 150; x++) if (gs.line.data[(y * 300 + x) * 4 + 3]) dirt++;
  check('灰色の紙: 紙の色とむらは線にならない', gs.kind === 'white' && dirt === 0 && segment(gs, FLAT_DEFAULT).regions.length === 2, `汚れ ${dirt}`);
  const beta = new Paper(400, 300).box(60, 50, 340, 250, 2); for (let y = 100; y < 200; y++) for (let x = 100; x < 200; x++) beta.img.data.set([0, 0, 0, 255], (y * 400 + x) * 4); check('黒ベタのある線画は、線画のまま', readLines(beta.img).kind === 'white');
  const pic = new Paper(400, 300); for (let y = 50; y < 250; y++) for (let x = 60; x < 340; x++) pic.img.data.set(x < 200 ? [210, 90, 70, 255] : [80, 130, 200, 255], (y * 400 + x) * 4); pic.box(60, 50, 340, 250, 2).line([[200, 50], [200, 250]], 2); const ps = readLines(pic.img); const pg = segment(ps, FLAT_DEFAULT);
  check('色の付いた絵は、線だけを取り出して分ける', ps.kind === 'picture' && at(pg, 120, 150) !== at(pg, 280, 150) && at(pg, 120, 150) !== at(pg, 5, 5) && ps.line.data[(150 * 400 + 120) * 4 + 3] === 0, `${ps.kind}・面 ${pg.regions.length}`);
}
// ---- 切り抜きの「線画を取り出す」から来た線画 ----------------------------------------------------
{
  // 縮小や JPEG を通った黒い線（0 のまわりに 1〜18 のむら）。まっ黒な所が混ざっていても、線が抜け落ちない
  const p = new Paper(600, 400).box(60, 60, 540, 340, 2.5).line([[300, 60], [300, 340]], 2.5); for (let i = 0; i < p.img.data.length; i += 4) if (p.img.data[i] === 0 && (i / 4) % 600 > 200) for (let k = 0; k < 3; k++) p.img.data[i + k] = (i * 31) % 19;
  const e = extractLineArt(p.img, LINEART_DEFAULT); let kept = 0; let all = 0; for (let i = 0; i < p.img.data.length; i += 4) if (p.img.data[i] < 20) { all++; if (e.image.data[i + 3] > 128) kept++; }
  const s = segment(readLines(e.image), FLAT_DEFAULT); check('取り出した線画に抜けが無く、同じ面に分かれる', kept > all * 0.99 && s.regions.length === 3, `${kept} / ${all}・面 ${s.regions.length}`);
}
// ---- 区切る ------------------------------------------------------------------------------------
{
  const p = new Paper(300, 200).box(40, 40, 260, 160); const a = cut(p); const f = [{ points: [150, 30, 150, 170], radius: 1 }]; const b = cut(p, {}, f);
  check('区切りの線で 2 つに分かれる・線画には入らない', a.regions.length === 2 && b.regions.length >= 3 && at(b, 80, 100) !== at(b, 220, 100));
  const plan = rename(recolor(firstPlan(a.regions), firstPlan(a.regions).of.find((x) => x)!, { r: 1, g: 2, b: 3 }), firstPlan(a.regions).of.find((x) => x)!, '服'); const c = carry({ seg: a, plan }, b);
  check('分け直しても、決めた色と名前は両側に残る', c.of[at(b, 80, 100) - 1] === c.of[at(b, 220, 100) - 1] && c.paints.length === 1 && c.paints[0].name === '服' && c.of[at(b, 2, 2) - 1] === 0);
  const d = carry({ seg: a, plan: firstPlan(a.regions) }, b); const x = d.of[at(b, 80, 100) - 1]; const y = d.of[at(b, 220, 100) - 1]; check('仮の色の面は、分かれたら別の色になる', x !== y && x > 0 && y > 0 && toHex(d.paints.find((q) => q.id === x)!.rgb) !== toHex(d.paints.find((q) => q.id === y)!.rgb));
  check('戻すと、色が 1 つに戻る', carry({ seg: b, plan: c }, a).paints.length === 1);
}
// ---- 色の表 ------------------------------------------------------------------------------------
{
  const s = cut(new Paper(400, 200).box(40, 40, 360, 160).line([[150, 40], [150, 160]], 1.5).line([[260, 40], [260, 160]], 1.5)); const p = firstPlan(s.regions); const [a, b, c] = [80, 200, 300].map((x) => at(s, x, 100));
  check('最初は、面ごとに別の色・背景は塗らない', p.paints.length === 3 && new Set(p.paints.map((x) => toHex(x.rgb))).size === 3 && p.of[at(s, 2, 2) - 1] === 0);
  const q = fill(p, [b], p.of[a - 1]); check('同じ色で塗ると 1 つにまとまる・使わない色は消える', q.paints.length === 2 && rows(q, s.regions)[0].regions.length === 2 && p.paints.length === 3);
  check('何も変わらなければ同じ物を返す（元に戻すが増えない）', fill(q, [b], p.of[a - 1]) === q);
  const n = fill(q, [c], 0); check('塗らない', n.of[c - 1] === 0 && n.paints.length === 1); const m = fillNew(n, c); check('塗っていない面に新しい色', m.plan.paints.length === 2 && m.plan.of[c - 1] === m.paint);
  const r = rows(rename(p, p.of[c - 1], '  しっぽ '), s.regions); check('名前を付けた色が先・ほかは番号', r[0].label === 'しっぽ' && r[1].label === '面 1' && r[2].label === '面 2');
  check('色の番号の行き来', toHex(fromHex('#0A1b2C')!) === '#0a1b2c' && fromHex('12') === null && fromHex('#zzzzzz') === null);
  const many = new Set(Array.from({ length: MAX_REGIONS }, (_, i) => toHex(autoColor(i)))); check('仮の色はほとんど重ならない', many.size > MAX_REGIONS * 0.9, `${many.size}`);
}
// ---- 速さ --------------------------------------------------------------------------------------
{
  const big = new Paper(3000, 2400); for (let i = 0; i < 12; i++) big.box(100 + i * 230, 100 + i * 60, 300 + i * 230, 1500 + i * 60, 4); const t = Date.now(); const s = cut(big); const ms = Date.now() - t;
  check('720 万画素で 12 秒以内', ms < 12000 && s.resolved.gap === autoGap(3000, 2400), `${ms} ms・面 ${s.regions.length}`);
}
console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
