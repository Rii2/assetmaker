// 05 色の画面（DOM に依存しない部分）の試験。node --experimental-strip-types --no-warnings tests/color-ui.test.ts
import {
  appliedLabel, batchOutName, batchSkipReason, batchZipName, colorFingerprint, colorOptsOf, compareColors, compareWinner,
  COUNT_SEG, currentColors, defaultPaletteName, downscaleTo, fileSafe, hexOf, isBatchImage, normalizeColorSettings,
  parseColorsInput, protectCount, protectSummary, rgbOfHex, sanitizeColors, sanitizeFixedPalette, sanitizeProtect,
  sanitizeQuantizer, segValueFor, uniqueHexes, readImageSize, openLimited, batchStateOf, BATCH_DECODE_TIMEOUT_MS, BATCH_DECODE_TIMEOUT_REASON, otherInputText, PALETTE_LIMIT, paletteLimitReached,
} from '../src/color/ui-model.ts';
import sharp from 'sharp';
import { reduceImage } from '../src/color/reduce.ts';
import { zipStore } from '../src/util/zip.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- 色数 ------------------------------------------------------------------------------------
check('色数の seg は 自動(0)・4〜256 の 8 つ', eq(COUNT_SEG, [0, 4, 8, 16, 32, 64, 128, 256]));
check('sanitizeColors: 0・2..256 の整数だけ。それ以外は 0（自動）', eq([0, 1, 2, 24, 256, 257, 300, -5, NaN, Infinity, 12.4].map(sanitizeColors), [0, 0, 2, 24, 256, 256, 256, 0, 0, 0, 12]) && sanitizeColors('8') === 0 && sanitizeColors(undefined) === 0);
check('parseColorsInput: 数・全角の数・範囲外は 2..256 にそろえる', eq(['24', ' 24 ', '２４', '1', '0', '999', '256', '2'].map(parseColorsInput), [24, 24, 24, 2, 2, 256, 256, 2]));
check('parseColorsInput: 空・数でない・小数・負は null（無視）', ['', '  ', 'abc', '1.5', '-3', '12a', '1e2'].every((s) => parseColorsInput(s) === null));
check('segValueFor: seg にある数はその数、無い数（24 など）は null', segValueFor(0) === 0 && segValueFor(16) === 16 && segValueFor(256) === 256 && segValueFor(24) === null && segValueFor(2) === null && segValueFor(3) === null);

// ---- 方式・保護・パレットの正規化 --------------------------------------------------------------
check('sanitizeQuantizer: 知らない方式・型違いは kmeans', eq(['kmeans', 'median-cut', 'octree', 'wu', 'nope', 3, undefined, null].map(sanitizeQuantizer), ['kmeans', 'median-cut', 'octree', 'wu', 'kmeans', 'kmeans', 'kmeans', 'kmeans']));
check('sanitizeProtect: 知っている鍵の true だけ残す', eq(sanitizeProtect({ outline: true, skin: false, shadow: 'yes', bogus: true, alpha: true }), { outline: true, alpha: true }) && eq(sanitizeProtect(null), {}) && eq(sanitizeProtect('x'), {}) && eq(sanitizeProtect([true]), {}));
check('protectCount・protectSummary: なし / n つ', protectCount(undefined) === 0 && protectCount({}) === 0 && protectCount({ outline: true, gradient: true, skin: false }) === 2 && protectSummary({}) === 'なし' && protectSummary(undefined) === 'なし' && protectSummary({ outline: true, skin: true }) === '2 つ' && protectSummary({ outline: true, skin: true, shadow: true, highlight: true, alpha: true, gradient: true }) === '6 つ');
const pal12 = Array.from({ length: 12 }, (_, i) => ({ r: i * 20, g: 255 - i * 20, b: i }));
check('sanitizeFixedPalette: 2..256 色の整数の RGB だけ', sanitizeFixedPalette(pal12)?.length === 12 && sanitizeFixedPalette([{ r: 1, g: 2, b: 3 }]) === undefined && sanitizeFixedPalette([]) === undefined && sanitizeFixedPalette('x') === undefined
  && sanitizeFixedPalette([{ r: 1, g: 2, b: 3 }, { r: 1, g: 2, b: 256 }]) === undefined && sanitizeFixedPalette([{ r: 1, g: 2, b: 3 }, { r: 1.5, g: 2, b: 3 }]) === undefined && sanitizeFixedPalette([{ r: 1, g: 2, b: 3 }, 5]) === undefined
  && sanitizeFixedPalette(Array.from({ length: 257 }, () => ({ r: 0, g: 0, b: 0 }))) === undefined && sanitizeFixedPalette(Array.from({ length: 256 }, () => ({ r: 0, g: 0, b: 0 })))?.length === 256);

// 古い保存設定（quantizer などが無い）・壊れた保存設定
const old = normalizeColorSettings({ colors: 12 });
check('古い保存設定: 色数だけ・方式 kmeans・保護なし・パレットなし', eq(old, { colors: 12, quantizer: 'kmeans', protect: {} }), JSON.stringify(old));
const broken = normalizeColorSettings({ colors: 'many', quantizer: 'zzz', protect: { outline: 1 }, fixedPalette: [1, 2, 3] }, 'x');
check('壊れた保存設定: すべて既定に戻る（paletteName だけあっても fixedPalette が無ければ捨てる）', eq(broken, { colors: 0, quantizer: 'kmeans', protect: {} }), JSON.stringify(broken));
const withPal = normalizeColorSettings({ colors: 8, quantizer: 'wu', protect: { skin: true }, fixedPalette: pal12 }, '  夕方  ');
check('正しい設定はそのまま（名前は前後の空白を落とす）', withPal.colors === 8 && withPal.quantizer === 'wu' && eq(withPal.protect, { skin: true }) && withPal.fixedPalette?.length === 12 && withPal.paletteName === '夕方');
check('名前が無い・空のときは「パレット」', normalizeColorSettings({ fixedPalette: pal12 }).paletteName === 'パレット' && normalizeColorSettings({ fixedPalette: pal12 }, '  ').paletteName === 'パレット' && normalizeColorSettings({ fixedPalette: pal12 }, 5).paletteName === 'パレット');
check('名前は 60 字まで', normalizeColorSettings({ fixedPalette: pal12 }, 'あ'.repeat(100)).paletteName?.length === 60);

// opts へ書き戻す値: 既定は undefined（鍵を作らない）
const dflt = colorOptsOf({ colors: 0, quantizer: 'kmeans', protect: {} });
check('colorOptsOf: 既定（kmeans・保護なし・パレットなし）は quantizer・protect・fixedPalette が undefined', dflt.colors === 0 && dflt.quantizer === undefined && dflt.protect === undefined && dflt.fixedPalette === undefined);
const nd = colorOptsOf({ colors: 16, quantizer: 'octree', protect: { outline: true }, fixedPalette: pal12 });
check('colorOptsOf: 既定でない値はそのまま（コピーを返す）', nd.quantizer === 'octree' && eq(nd.protect, { outline: true }) && nd.fixedPalette?.length === 12 && nd.fixedPalette !== pal12);
check('colorOptsOf: 1 色のパレットは当てない', colorOptsOf({ colors: 0, quantizer: 'kmeans', protect: {}, fixedPalette: [{ r: 1, g: 2, b: 3 }] }).fixedPalette === undefined);

// 色の編集の指紋: 新しい設定を入れ忘れると古い結果が残る（main.ts の paletteFingerprint が使う）
const fpBase = colorFingerprint({});
check('指紋: 既定は固定の文字列（kmeans を明示しても同じ）', fpBase === colorFingerprint({ quantizer: 'kmeans', protect: {}, fixedPalette: undefined }) && fpBase === colorFingerprint({ protect: { outline: false } }));
const fps = [fpBase, colorFingerprint({ quantizer: 'wu' }), colorFingerprint({ quantizer: 'octree' }), colorFingerprint({ protect: { outline: true } }), colorFingerprint({ protect: { outline: true, skin: true } }), colorFingerprint({ protect: { skin: true } }), colorFingerprint({ fixedPalette: pal12 }), colorFingerprint({ fixedPalette: pal12.slice(0, 11) }), colorFingerprint({ fixedPalette: pal12.map((c, i) => (i === 0 ? { ...c, r: c.r + 1 } : c)) })];
check('指紋: 方式・保護・パレットのどれが変わっても別の値', new Set(fps).size === fps.length, `${new Set(fps).size} / ${fps.length}`);
check('指紋: 保護の鍵の並び順に依らない', colorFingerprint({ protect: { skin: true, outline: true } }) === colorFingerprint({ protect: { outline: true, skin: true } }));

// ---- 色の変換・今の色 -------------------------------------------------------------------------
check('hexOf・rgbOfHex の往復・3 桁・大文字・だめな値', hexOf({ r: 63, g: 60, b: 57 }) === '#3f3c39' && eq(rgbOfHex('#3F3C39'), { r: 63, g: 60, b: 57 }) && eq(rgbOfHex('f0a'), { r: 255, g: 0, b: 170 }) && rgbOfHex('zz') === null && rgbOfHex('#12') === null && hexOf({ r: 300, g: -4, b: 0.6 }) === '#ff0001');
const cur = currentColors([{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 255 }]);
check('currentColors: 多い順を保ち、同じ色は 1 つ', eq(cur, ['#ff0000', '#00ff00', '#0000ff']));
const cur2 = currentColors([{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }], [[{ r: 255, g: 0, b: 0 }, { r: 1, g: 2, b: 3 }]]);
check('currentColors: 色の編集で変えた色（再ベクター化前）を反映する', eq(cur2, ['#010203', '#00ff00']));
const cur3 = currentColors([{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }], [[{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }]]);
check('currentColors: 変えた先が他と同じ色になったら 1 つにまとめる', eq(cur3, ['#00ff00']));
check('currentColors: 空は空・256 色で切る', eq(currentColors([]), []) && currentColors(Array.from({ length: 300 }, (_, i) => ({ r: i % 256, g: Math.floor(i / 256), b: 7 }))).length === 256);

// 消去・結合の直後（まだ再ベクター化されていない結果）でも、無くなった色を「今の色」に入れない
const R = { r: 255, g: 0, b: 0 }, G = { r: 0, g: 255, b: 0 }, B = { r: 0, g: 0, b: 255 }, Y = { r: 255, g: 255, b: 0 };
check('currentColors: 消した色（removes）は入れない', eq(currentColors([R, G, B], undefined, undefined, [G]), ['#ff0000', '#0000ff']));
check('currentColors: 結合（merges: 元 → 先）で元の色は先に寄る（先が既に在れば 1 つ）', eq(currentColors([R, G, B], undefined, [[G, R]]), ['#ff0000', '#0000ff']));
check('currentColors: 結合の連鎖（G→R→B）も先まで追う', eq(currentColors([R, G, B, Y], undefined, [[G, R], [R, B]]), ['#0000ff', '#ffff00']));
check('currentColors: 結合先を消したら、寄せた色も消える', eq(currentColors([R, G, B], undefined, [[G, R]], [R]), ['#0000ff']));
check('currentColors: 結合したあとに色を変えた（recolors）なら、先の変えた色で 1 つ', eq(currentColors([R, G, B], [[R, Y]], [[G, R]]), ['#ffff00', '#0000ff']));
check('currentColors: 結合の輪（A→B→A）でも止まる', currentColors([R, G], undefined, [[R, G], [G, R]]).length <= 2);
check('uniqueHexes: 重複を除き、順は保つ（大文字・3 桁は同じ色）', eq(uniqueHexes(['#FF0000', '#00ff00', '#ff0000', '#f00']), ['#ff0000', '#00ff00']) && eq(uniqueHexes(['#111111', '#111111', '#111111']), ['#111111']) && eq(uniqueHexes([]), []));
check('otherInputText: seg にある数・自動は空、ほかの数はその数', otherInputText(0) === '' && otherInputText(16) === '' && otherInputText(256) === '' && otherInputText(2) === '2' && otherInputText(24) === '24' && otherInputText(255) === '255');
check('保存は 50 件まで（50 件で満杯）', PALETTE_LIMIT === 50 && !paletteLimitReached(49) && paletteLimitReached(50) && paletteLimitReached(51));

// ---- 文言・名前 -------------------------------------------------------------------------------
check('appliedLabel', appliedLabel('夕方', 12) === 'パレット『夕方』を適用中（12 色）');
check('defaultPaletteName: 画像の名前（拡張子なし）・空なら「パレット」', defaultPaletteName('col-a.png') === 'col-a' && defaultPaletteName('a.b.jpeg') === 'a.b' && defaultPaletteName('noext') === 'noext' && defaultPaletteName('') === 'パレット' && defaultPaletteName(undefined) === 'パレット' && defaultPaletteName('.png') === 'パレット' && defaultPaletteName('あ'.repeat(80) + '.png').length === 60);
check('fileSafe: 使えない文字を _ に・末尾の空白とドットを落とす・空は既定', fileSafe('a/b:c*d?.png') === 'a_b_c_d_.png' && fileSafe('x. ') === 'x' && fileSafe('') === 'palette' && fileSafe('///') === '___' && fileSafe('', 'image') === 'image');
check('batchOutName: <元の名前>.png（拡張子を .png に）', batchOutName('photo.JPG') === 'photo.png' && batchOutName('a.b.webp') === 'a.b.png' && batchOutName('x.png') === 'x.png' && batchOutName('noext') === 'noext.png' && batchOutName('dir/sub\\file.jpeg') === 'file.png' && batchOutName('a:b.png') === 'a_b.png' && batchOutName('.png') === 'image.png');
check('batchZipName: <パレットの名前>-reduced.zip', batchZipName('夕方') === '夕方-reduced.zip' && batchZipName('a/b') === 'a_b-reduced.zip' && batchZipName('') === 'palette-reduced.zip');
// 同名の元ファイル（別のフォルダ・拡張子違い）は ZIP 側で「名前 (2)」になる
const zipped = zipStore(['a.png', 'a.png', 'a.png'].map((n) => ({ name: n, data: new Uint8Array([1]) })));
const names: string[] = [];
{
  const e = zipped.length - 22;
  const dv = new DataView(zipped.buffer, zipped.byteOffset, zipped.byteLength);
  let off = dv.getUint32(e + 16, true);
  for (let i = 0; i < dv.getUint16(e + 10, true); i++) {
    const nl = dv.getUint16(off + 28, true), xl = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true);
    names.push(new TextDecoder().decode(zipped.subarray(off + 46, off + 46 + nl)));
    off += 46 + nl + xl + cl;
  }
}
check('同じ名前が並んでも ZIP の中は重ならない', new Set(names).size === 3 && names[0] === 'a.png', names.join(' / '));

// ---- 一括の入口 -------------------------------------------------------------------------------
check('batchSkipReason: 2,400 万画素まで通る・超えると理由・大きさ不明も省く', batchSkipReason(6000, 4000) === null && batchSkipReason(6000, 4001) !== null && /大きすぎます/.test(batchSkipReason(6000, 4200) ?? '') && batchSkipReason(0, 100) !== null && batchSkipReason(NaN, 5) !== null && batchSkipReason(1, 1) === null);
check('isBatchImage: PNG・JPEG・WebP だけ（MIME か拡張子）', isBatchImage('a.png', '') && isBatchImage('a.JPG', '') && isBatchImage('a.jpeg', 'image/jpeg') && isBatchImage('a.webp', '') && isBatchImage('noext', 'image/png') && !isBatchImage('a.gif', 'image/gif') && !isBatchImage('a.psd', '') && !isBatchImage('a.svg', 'image/svg+xml') && !isBatchImage('a.txt', 'text/plain'));

// ---- 4 つを比べる -----------------------------------------------------------------------------
check('compareWinner: 差がいちばん小さい方式（同点は並びの早い方・空は null）', compareWinner([{ quantizer: 'kmeans', result: { error: 1.2 } }, { quantizer: 'median-cut', result: { error: 0.9 } }, { quantizer: 'octree', result: { error: 0.9 } }, { quantizer: 'wu', result: { error: 2 } }]) === 'median-cut' && compareWinner([]) === null);
check('compareColors: 自動(0) は今の結果の色数・無ければ 16・2..256 にそろえる', compareColors(0, 14) === 14 && compareColors(0, 0) === 16 && compareColors(24, 14) === 24 && compareColors(0, 1) === 2 && compareColors(0, 999) === 256);

// 縮小
function solid(w: number, h: number, c: [number, number, number, number]) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = c[3]; }
  return { data: d, width: w, height: h };
}
const small = solid(100, 80, [1, 2, 3, 255]);
check('downscaleTo: 小さければそのまま（同じ物）', downscaleTo(small, 512) === small);
const big = solid(2000, 1000, [10, 20, 30, 255]);
const ds = downscaleTo(big, 512);
check('downscaleTo: 長辺 512・縦横比を保ち、色は同じ', ds.width === 512 && ds.height === 256 && ds.data.length === 512 * 256 * 4 && ds.data[0] === 10 && ds.data[1] === 20 && ds.data[2] === 30 && ds.data[3] === 255);
// 半分が赤・半分が透明 → 透明側は色を引きずらない
const half = (() => { const w = 1000, h = 4, d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (x < 500) { d[o] = 255; d[o + 3] = 255; } else { d[o + 2] = 255; d[o + 3] = 0; } } return { data: d, width: w, height: h }; })();
const dh = downscaleTo(half, 100);
check('downscaleTo: 透明な所の色を、不透明な所へ混ぜない', dh.data[0] === 255 && dh.data[1] === 0 && dh.data[2] === 0 && dh.data[3] === 255 && dh.data[(dh.width - 1) * 4 + 3] === 0);
// 縮めた絵を reduceImage（worker が呼ぶのと同じ）に通すと、方式ごとの結果と差が出る
const grad = (() => { const w = 600, h = 300, d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; d[o] = (x * 255) / w; d[o + 1] = (y * 255) / h; d[o + 2] = ((x + y) * 255) / (w + h); d[o + 3] = 255; } return { data: d, width: w, height: h }; })();
const gs = downscaleTo(grad, 128);
const errs = (['kmeans', 'median-cut', 'octree', 'wu'] as const).map((q) => reduceImage(gs, { colors: 8, quantizer: q }).error);
check('縮めた絵を 4 方式で減色できる（差は有限で正・4 つとも同じではない）', errs.every((e) => Number.isFinite(e) && e > 0) && new Set(errs.map((e) => e.toFixed(4))).size >= 2, errs.map((e) => e.toFixed(2)).join(' / '));

// ---- 画像ヘッダから寸法 -----------------------------------------------------------------------
{
  const W = 123, H = 45;
  const raw = Buffer.alloc(W * H * 4);
  for (let i = 0; i < raw.length; i += 4) { raw[i] = (i / 4) % 256; raw[i + 1] = 90; raw[i + 2] = 200; raw[i + 3] = 255; }
  const mk = () => sharp(raw, { raw: { width: W, height: H, channels: 4 } });
  const dim = (b: Uint8Array) => { const r = readImageSize(b); return r ? `${r.width}x${r.height}` : null; };
  const want = `${W}x${H}`;
  check('寸法: PNG（IHDR）', dim(await mk().png().toBuffer()) === want);
  check('寸法: JPEG ベースライン', dim(await mk().removeAlpha().jpeg().toBuffer()) === want);
  check('寸法: JPEG プログレッシブ（SOF2）', dim(await mk().removeAlpha().jpeg({ progressive: true }).toBuffer()) === want);
  const exifJpg = await mk().removeAlpha().jpeg().withExif({ IFD0: { Copyright: 'x'.repeat(30000), Artist: 'y'.repeat(20000) } }).toBuffer();
  check('寸法: EXIF が長い JPEG（SOF が 50KB より後ろ）は先頭 64KB では null・1MB まで広げれば読める', exifJpg.length > 50000 && dim(exifJpg.subarray(0, 4096)) === null && dim(exifJpg) === want, `${exifJpg.length} B`);
  check('寸法: WebP 非可逆（VP8）', dim(await mk().removeAlpha().webp({ lossless: false }).toBuffer()) === want);
  check('寸法: WebP 可逆（VP8L）', dim(await mk().webp({ lossless: true }).toBuffer()) === want);
  const rawA = Buffer.from(raw); for (let i = 3; i < rawA.length; i += 4) rawA[i] = (i >> 2) % 200 + 30;
  const x = await sharp(rawA, { raw: { width: W, height: H, channels: 4 } }).webp({ lossless: false }).toBuffer();
  check('寸法: WebP 拡張（VP8X。アルファつき非可逆）', Buffer.from(x.subarray(12, 16)).toString() === 'VP8X' && dim(x) === want, Buffer.from(x.subarray(12, 16)).toString());
  // 手で組んだ JPEG: SOF の前に寸法の無いマーカー（DHT C4・JPG C8・DAC CC・APP0・COM）が並ぶ。取り違えない
  const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const sof = (m: number, w: number, h: number) => seg(m, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
  const hand = (...parts: number[][]) => new Uint8Array([0xff, 0xd8, ...parts.flat()]);
  check('寸法: DHT・JPG・DAC・APP・COM を SOF と取り違えない', dim(hand(seg(0xe0, [1, 2, 3]), seg(0xfe, [65, 66]), seg(0xc4, [0, 1, 2, 3, 4]), seg(0xc8, [9, 9, 9, 9, 9, 9, 9, 9, 9]), seg(0xcc, [1, 2]), sof(0xc0, 7000, 3500))) === '7000x3500');
  for (const m of [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]) check(`寸法: SOF 0x${m.toString(16)} を読む`, dim(hand(sof(m, 5000, 6000))) === '5000x6000');
  check('寸法: 詰め物の 0xFF が挟まっても読める', dim(new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, ...sof(0xc0, 11, 22).slice(1)])) === '11x22');
  check('寸法: SOF より先に SOS が来たら null（画像データへ入り込まない）', dim(hand(seg(0xda, [1, 2, 3, 4]), sof(0xc0, 9, 9))) === null);
  const png = await mk().png().toBuffer();
  const bad: [string, Uint8Array][] = [['空', new Uint8Array(0)], ['1 バイト', new Uint8Array([0xff])], ['ごみ', new Uint8Array(200).fill(7)], ['テキスト', new TextEncoder().encode('これは画像ではありません')],
    ['PNG の先頭 20 バイトで切れ', png.subarray(0, 20)], ['PNG で IHDR でない', Uint8Array.from(png, (v, i) => (i === 13 ? 0x58 : v))], ['JPEG の SOF の途中で切れ', hand(sof(0xc0, 100, 100)).subarray(0, 10)], ['JPEG が SOI だけ', new Uint8Array([0xff, 0xd8])],
    ['WebP の先頭 20 バイトで切れ', x.subarray(0, 20)], ['RIFF だが WEBP でない', Uint8Array.from(x, (v, i) => (i === 8 ? 0x58 : v))], ['JPEG のマーカーがずれた', new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0x56, 0x78, 0x9a])]];
  for (const [name, bytes] of bad) check(`寸法: ${name} は null`, readImageSize(bytes) === null);
  check('寸法: 幅 0 は null', dim(hand(sof(0xc0, 0, 10))) === null);
}

// ---- 一括のデコード打ち切り（時間は引数。実際は 30 秒・ここでは短く） --------------------------------------
{
  check('既定の打ち切りは 30 秒', BATCH_DECODE_TIMEOUT_MS === 30000);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const closed: string[] = [];
  const close = (b: string) => { closed.push(b); };
  const hang = (ms: number, v: string) => () => sleep(ms).then(() => v);
  const t0 = Date.now();
  const hung = await openLimited(hang(400, 'late'), 40, close);
  const dt = Date.now() - t0;
  check('固まったデコードは短い時間で打ち切られる（待たされない）', dt >= 30 && dt < 300 && !hung.bitmap && hung.fail === true && hung.reason === BATCH_DECODE_TIMEOUT_REASON, `${dt}ms ${JSON.stringify(hung)}`);
  check('打ち切った時点では、まだ何も閉じていない', closed.length === 0);
  await sleep(500);
  check('後から届いた物は閉じる（メモリを残さない）', eq(closed, ['late']), JSON.stringify(closed));
  const fast = await openLimited(hang(5, 'ok'), 200, close);
  check('間に合えばそのまま返る・閉じない', fast.bitmap === 'ok' && !fast.fail && !fast.reason && closed.length === 1);
  const broken = await openLimited(() => Promise.reject(new Error('decode')), 200, close);
  check('開けなかった（壊れている）ときは失敗ではなく「省く」', !broken.bitmap && !broken.fail && /読み込めません/.test(broken.reason ?? ''), JSON.stringify(broken));
  const instantBad = await openLimited(() => Promise.reject(new Error('timeout')), 200, close);
  check('打ち切りの判定は時間に限る（decode が「timeout」という文言で落ちても失敗にはしない＝省く）', !instantBad.fail && !!instantBad.reason);
  // 一覧の流れ: 2 枚目が固まっても 1 枚目は完了・2 枚目は「失敗」・3 枚目へ進む
  const files = [{ n: 'a', ms: 5 }, { n: 'b', ms: 5000 }, { n: 'c', ms: 5 }, { n: 'd', ms: -1 }];
  const states: string[] = [];
  const t1 = Date.now();
  for (const f of files) {
    const r = await openLimited(() => (f.ms < 0 ? Promise.reject(new Error('bad')) : sleep(f.ms).then(() => f.n)), 50, () => {});
    states.push(`${f.n}:${batchStateOf({ image: r.bitmap, fail: r.fail })}`);
  }
  check('一覧: 固まった 1 枚だけ「失敗」・前後は処理され、全体も待たされない', eq(states, ['a:ok', 'b:fail', 'c:ok', 'd:skip']) && Date.now() - t1 < 1500, `${states.join()} ${Date.now() - t1}ms`);
  check('batchStateOf: 画があれば ok・無くて fail なら fail・それ以外は skip', batchStateOf({ image: {} }) === 'ok' && batchStateOf({ fail: true }) === 'fail' && batchStateOf({}) === 'skip' && batchStateOf({ image: {}, fail: true }) === 'ok');
}

if (failures > 0) { console.log(`\n${failures} 件失敗`); process.exit(1); }
console.log('\nすべて通りました');
