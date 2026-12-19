// Run with: node --experimental-strip-types --no-warnings tests/cutout-ui.test.ts
// 切り抜きの画面（src/cutout/state.ts）の、DOM に頼らない部分の試験。
import {
  DEFAULT_SETTINGS, STORAGE_KEY, addStroke, aiNote, autoWidthText, baseName, clearStrokes, coverageText, cutoutFileName, effectiveMethod,
  errorText, hexToRgb, isNothingLeft, isPickClick, remainNote, replaceLabel, keptRatio, keyOptionsFor, leaveAuto, lineOptionsFor, loadSettings, makeStroke, normalizeHex, normalizeSettings,
  pushPoint, reachFor, rgbToHex, saveSettings, stepBrushSize, strokeCountText, undoStroke, MAX_STROKES,
} from '../src/cutout/state.ts';
import { CutoutError, CUTOUT_METHOD_META, type BrushStroke } from '../src/cutout/types.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- 設定の正規化 -----------------------------------------------------------------------------
{
  const d = normalizeSettings(null);
  check('null → 既定', eq(d, DEFAULT_SETTINGS));
  check('既定: 範囲 12・縁の色はつながった所だけ ON・色を選ぶは OFF', d.border.tolerance === 12 && d.border.contiguous && d.pick.tolerance === 12 && !d.pick.contiguous);
  check('既定: 仕上げ 縁 0・ぼかし 1・にじみ ON', d.refine.shift === 0 && d.refine.feather === 1 && d.refine.defringe);
  check('既定: ブラシ 太さ 24・硬さ 80', d.brush.size === 24 && d.brush.hardness === 80);
  check('既定: 線画は中の線・自動 2 つ・元の色・透明・輪郭 3', d.line.source === 'inner' && d.line.lightAuto && d.line.widthAuto && d.line.colorMode === 'original' && d.line.background === 'transparent' && d.line.outlineWidth === 3);
  const bad = normalizeSettings({
    task: 'x', method: 'zzz', border: { tolerance: 999, contiguous: 'yes' }, pick: { tolerance: -4 },
    refine: { shift: 99, feather: 2.26, defringe: 0 }, brush: { mode: 'restore', size: 0, hardness: 1000 },
    line: { source: 'nope', lightness: 500, width: 0, thickness: 9, closeGaps: -1, colorMode: 'custom', customColor: 'red', background: 'white', outlineWidth: 99 },
  });
  check('範囲外は丸める', bad.border.tolerance === 100 && bad.pick.tolerance === 0 && bad.refine.shift === 5 && bad.brush.size === 1 && bad.brush.hardness === 100);
  check('知らない値は既定', bad.task === 'bg' && bad.method === null && bad.border.contiguous === true && bad.line.source === 'inner' && bad.refine.defringe === true);
  check('ぼかしは 0.5 刻み', bad.refine.feather === 2.5);
  check('線画の範囲', bad.line.lightness === 100 && bad.line.width === 1 && bad.line.thickness === 3 && bad.line.closeGaps === 0 && bad.line.outlineWidth === 12);
  check('だめな色は既定の黒', bad.line.customColor === '#000000' && bad.line.colorMode === 'custom' && bad.line.background === 'white');
  check('文字列・配列・NaN でも落ちない', eq(normalizeSettings('x'), DEFAULT_SETTINGS) && eq(normalizeSettings([1, 2]), DEFAULT_SETTINGS) && normalizeSettings({ border: { tolerance: NaN } }).border.tolerance === 12);
}
{
  const mem: Record<string, string> = {};
  const st = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  const s = normalizeSettings({ task: 'line', line: { source: 'both', thickness: -2 } });
  saveSettings(st, s);
  check('保存のキーは assetmaker.cutout', STORAGE_KEY === 'assetmaker.cutout' && STORAGE_KEY in mem);
  check('保存して読むと同じ', eq(loadSettings(st), s));
  mem[STORAGE_KEY] = '{こわれた';
  check('下地: 既定は 背景を除く=未選択(null)・線画=白', DEFAULT_SETTINGS.backdrop.bg === null && DEFAULT_SETTINGS.backdrop.line === 'light');
  const bd = normalizeSettings({ backdrop: { bg: 'dark', line: 'checker' } }).backdrop;
  check('下地: 保存した値を読む', bd.bg === 'dark' && bd.line === 'checker');
  const bad2 = normalizeSettings({ backdrop: { bg: 'red', line: 5 } }).backdrop;
  check('下地: 知らない値は既定へ（線画は白）', bad2.bg === null && bad2.line === 'light');
  check('壊れた JSON は既定', eq(loadSettings(st), DEFAULT_SETTINGS));
  check('storage が無くても落ちない', eq(loadSettings(null), DEFAULT_SETTINGS));
  saveSettings(null, s);
  saveSettings({ setItem() { throw new Error('quota'); } }, s);
  check('保存の失敗で落ちない', true);
}

// ---- 方法・色で抜く設定 -----------------------------------------------------------------------
{
  check('既定の方法: AI が使えれば AI', effectiveMethod(null, true) === 'ai');
  check('既定の方法: AI が無ければ縁の色', effectiveMethod(null, false) === 'border');
  check('選んだ AI が使えなくなったら縁の色', effectiveMethod('ai', false) === 'border');
  check('選んだ方法はそのまま', effectiveMethod('pick', true) === 'pick' && effectiveMethod('pick', false) === 'pick' && effectiveMethod('border', true) === 'border');
  const s = normalizeSettings({ border: { tolerance: 30, contiguous: false }, pick: { tolerance: 8, contiguous: true } });
  check('縁の色の KeyOptions', eq(keyOptionsFor(s, 'border', []), { colors: 'border', tolerance: 30, contiguous: false }));
  check('色を選ぶ: 0 色は null（結果を出さない）', keyOptionsFor(s, 'pick', []) === null);
  const four = [1, 2, 3, 4, 5].map((i) => ({ r: i, g: 0, b: 0 }));
  const k = keyOptionsFor(s, 'pick', four)!;
  check('色を選ぶ: 最大 4 色・設定は色を選ぶ側', Array.isArray(k.colors) && k.colors.length === 4 && k.tolerance === 8 && k.contiguous === true);
  check('AI は KeyOptions を作らない', keyOptionsFor(s, 'ai', four) === null);
  check('reach: 広げたときだけ shift + 2', reachFor(0) === 2 && reachFor(-3) === 2 && reachFor(1) === 3 && reachFor(5) === 7);
}

// ---- 線画の設定・自動 -------------------------------------------------------------------------
{
  const l0 = DEFAULT_SETTINGS.line;
  const o = lineOptionsFor(l0);
  check('自動のとき maxLightness・maxWidth は auto', o.maxLightness === 'auto' && o.maxWidth === 'auto' && o.color === 'original');
  const l1 = leaveAuto(l0, 'light', { maxLightness: 0.3278, maxWidth: 14.6 });
  check('明るさの自動を切ると、決まった値からスライダーを始める', !l1.lightAuto && l1.lightness === 33 && l1.widthAuto);
  const l2 = leaveAuto(l1, 'width', { maxLightness: 0.3278, maxWidth: 14.6 });
  check('太さの自動を切ると、決まった値（四捨五入）から始める', !l2.widthAuto && l2.width === 15);
  const o2 = lineOptionsFor(l2);
  check('自動を切ると数値で渡す（動かしていなければ決まっていた正確な値）', o2.maxLightness === 0.3278 && o2.maxWidth === 14.6);
  {
    const r = { maxLightness: 0.2349, maxWidth: 26.4 };
    const lx = leaveAuto(leaveAuto(l0, 'light', r), 'width', r);
    const o = lineOptionsFor(lx);
    check('自動を切っただけなら、計算には決まっていた正確な値を使う（丸めない）', o.maxLightness === 0.2349 && o.maxWidth === 26.4);
    const moved = lineOptionsFor({ ...lx, lightness: 30, width: 9 });
    check('スライダーを動かしたら、動かした値を使う', moved.maxLightness === 0.3 && moved.maxWidth === 9);
  }
  check('決まった値が無いときは今の値のまま', leaveAuto(l0, 'light', null).lightness === l0.lightness);
  check('太さが範囲外でも丸める', leaveAuto(l0, 'width', { maxLightness: 0.3, maxWidth: 99 }).width === 40 && leaveAuto(l0, 'width', { maxLightness: 0.3, maxWidth: 0.2 }).width === 1);
  check('黒・色…の色', eq(lineOptionsFor({ ...l0, colorMode: 'black' }).color, { r: 0, g: 0, b: 0 }) && eq(lineOptionsFor({ ...l0, colorMode: 'custom', customColor: '#336699' }).color, { r: 51, g: 102, b: 153 }));
  check('背景・輪郭・調整・途切れ', (() => { const x = lineOptionsFor({ ...l0, background: 'white', outlineWidth: 5, thickness: -1, closeGaps: 4, source: 'both' }); return x.background === 'white' && x.outlineWidth === 5 && x.thickness === -1 && x.closeGaps === 4 && x.source === 'both'; })());
  check('自動の幅の文言', autoWidthText(14.62) === '14.6 px' && autoWidthText(8) === '8 px');
  check('線の割合の文言', coverageText(0.0842) === '線 8.4%' && coverageText(0) === '線 0.0%');
}

// ---- 色 -------------------------------------------------------------------------------------
{
  check('HEX の正規化', normalizeHex('#ABC') === '#aabbcc' && normalizeHex('336699') === '#336699' && normalizeHex(' #3366AA ') === '#3366aa');
  check('だめな HEX は null', normalizeHex('') === null && normalizeHex('#12') === null && normalizeHex('#gggggg') === null && normalizeHex('#1234567') === null);
  check('HEX ⇄ RGB', rgbToHex(hexToRgb('#0a1b2c')) === '#0a1b2c' && rgbToHex({ r: 300, g: -4, b: 7.6 }) === '#ff0008');
}

// ---- 筆の一覧 -------------------------------------------------------------------------------
{
  const mk = (n: number, mode: 'erase' | 'restore' = 'erase'): BrushStroke => makeStroke(mode, 24, 80, [n, n, n + 1, n + 1]);
  let list: BrushStroke[] = [];
  const a = mk(1), b = mk(2, 'restore'), c = mk(3);
  const l1 = addStroke(list, a);
  check('足しても元の一覧は変わらない', list.length === 0 && l1.length === 1);
  list = addStroke(addStroke(l1, b), c);
  check('3 筆', list.length === 3 && strokeCountText(list.length) === '3 筆');
  const u = undoStroke(list);
  check('1 筆戻す（元は変えない）', u.length === 2 && u[1] === b && list.length === 3);
  check('空で戻しても落ちない', undoStroke([]).length === 0);
  check('すべて消す', clearStrokes().length === 0);
  check('点の無い筆は足さない', addStroke(list, makeStroke('erase', 10, 50, [])).length === 3);
  let many: BrushStroke[] = [];
  for (let i = 0; i < MAX_STROKES + 25; i++) many = addStroke(many, mk(i));
  check('筆は上限まで（古い方から捨てる）', many.length === MAX_STROKES && many[0].points[0] === 25);
  const s = makeStroke('restore', 40, 80, [1, 2]);
  check('直径 → 半径・硬さ 0..1', s.radius === 20 && s.hardness === 0.8 && s.mode === 'restore');
  check('半径は 0.5〜200', makeStroke('erase', 0, 0, [0, 0]).radius === 0.5 && makeStroke('erase', 9999, 500, [0, 0]).radius === 200 && makeStroke('erase', 9999, 500, [0, 0]).hardness === 1);
  check('[ ] で ±4・1..200', stepBrushSize(24, 1) === 28 && stepBrushSize(24, -1) === 20 && stepBrushSize(2, -1) === 1 && stepBrushSize(199, 1) === 200);
  const pts: number[] = [];
  const len = () => pts.length;
  check('最初の点は足す', pushPoint(pts, 0, 0, 2) && len() === 2);
  check('近い点は捨てる・離れたら足す', !pushPoint(pts, 1, 0, 2) && len() === 2 && pushPoint(pts, 5, 0, 2) && len() === 4);
}

// ---- 名前・一言・誤り -------------------------------------------------------------------------
{
  check('保存名: <名前>-cutout.png / -lineart.svg / .psd', cutoutFileName('lea.png', 'cutout', 'png') === 'lea-cutout.png' && cutoutFileName('lea.final.jpg', 'lineart', 'svg') === 'lea.final-lineart.svg' && cutoutFileName('x.psd', 'lineart', 'psd') === 'x-lineart.psd');
  check('名前が空・禁則文字', baseName('') === 'image' && baseName('.png') === 'image' && baseName('a/b:c?.png') === 'a_b_c_');
  check('AI の一言', aiNote(0.424, 2140) === 'AI で切り抜きました（残り 42%）・2.1 秒' && aiNote(1, 0) === 'AI で切り抜きました（残り 100%）・0.0 秒');
  check('CutoutError の code ごとの 1 行', errorText(new CutoutError('cancelled', 'x')) === '中止しました'
    && errorText(new CutoutError('ai_unavailable', 'x')) === 'AI サーバが必要です'
    && /大きすぎ/.test(errorText(new CutoutError('too_large', 'x')))
    && /失敗/.test(errorText(new CutoutError('engine_failed', 'boom'))) && /boom/.test(errorText(new CutoutError('engine_failed', 'boom'))));
  check('知らない code・普通の Error', errorText(new CutoutError('weird', 'こまった')) === 'こまった' && errorText(new Error('e')) === 'e' && errorText('x') === '切り抜きに失敗しました');
  const before = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 10]);
  const after = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0]);
  check('残った割合（透明に近い元は数えない）', Math.abs(keptRatio(before, after) - 2 / 3) < 1e-9 && keptRatio(new Uint8ClampedArray(4), new Uint8ClampedArray(4)) === 0);
}

// ---- レビュー指摘の純関数 ---------------------------------------------------------------------
{
  check('色を選ぶ: 4px 以内はクリック・超えたらドラッグ', isPickClick({ x: 10, y: 10 }, { x: 13, y: 12 }) && !isPickClick({ x: 10, y: 10 }, { x: 15, y: 10 }) && !isPickClick({ x: 0, y: 0 }, { x: 3, y: 3 }));
  check('残り 0% の判定（0.5% 未満）', isNothingLeft(0) && isNothingLeft(0.004) && !isNothingLeft(0.005) && !isNothingLeft(0.3));
  check('縁の色の一言も「残り NN%」にそろえる', remainNote('背景 #ffffff を除きました（67%）', 0.331) === '背景 #ffffff を除きました（残り 33%）' && remainNote('選んだ色 #fff を除きました（68%）', 0.004) === '選んだ色 #fff を除きました（残り 0%）');
  check('別の種類を使っているときの主ボタン', replaceLabel('bg') === '背景なしに置き換える' && replaceLabel('line') === '線画に置き換える');
}

// ---- 下の帯の仕事の札（host.setJob）: 開始で {text:'切り抜き'}・終わりの出口（finally・入力が変わった・dispose）で null。main.ts は文字の監視をしない ----
{
  const { readFileSync } = await import('node:fs');
  const panelSrc = readFileSync(new URL('../src/cutout/panel.ts', import.meta.url), 'utf8');
  const mainSrc = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  check('CutoutHost に setJob?（{text, ratio?} か null）がある', /setJob\?: \(j: \{ text: string; ratio\?: number \} \| null\) => void/.test(panelSrc));
  check('AI の開始で {text:\'切り抜き\'}', /host\.setJob\?\.\(\{ text: '切り抜き' \}\)/.test(panelSrc));
  check('null を呼ぶ出口が 3 つ（runAi の finally・入力が変わった・dispose）', (panelSrc.match(/host\.setJob\?\.\(null\)/g) ?? []).length === 3);
  check('main.ts は setJob を渡し、ボタンの文字を MutationObserver で見ない', /setJob: \(j\) => shell\.setJob\('cutout', j\)/.test(mainSrc) && !/data-act="ai-run"/.test(mainSrc));
  const stageSrc = readFileSync(new URL('../src/shell/stage.ts', import.meta.url), 'utf8');
  check('StageResult に detail?（履歴の 2 行目）があり、履歴の行が使う', /detail\?: string/.test(stageSrc) && /appliedCutout\.detail \?\? ''/.test(mainSrc));
  check('切り抜きは方法の名前（画面の語）を detail に渡す', /detail: S\.task === 'bg' \? CUTOUT_METHOD_META\[method\]\.title : '線画を取り出す'/.test(panelSrc) && Object.values(CUTOUT_METHOD_META).every((m) => [...m.title].length <= 24));
}

console.log(failed ? `\n${failed} 件 FAIL` : '\n全部 PASS');
process.exit(failed ? 1 : 0);
