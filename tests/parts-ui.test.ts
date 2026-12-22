// Run with: node --experimental-strip-types --no-warnings tests/parts-ui.test.ts
// 08 パーツの画面（src/parts/ui-model.ts）の、DOM に頼らない部分の試験。
import {
  STORAGE_KEY, UI_DEFAULT, aiStateFromHealth, aiTip, candidateOverlay, candidateText, chipAction, effectiveTool, exportSummary, grayFromRgba, hexRgb,
  installErrorText, isCandidate, loadSettings, mbText, msText, normalizeSettings, opOf, partPngName, progressLine, purposeText, pushLassoPoint,
  installStageText, polyArea, restText, safeFileName, sameBytes, saveSettings, shareText, stem, stepBrush, stepChoice, summaryLine, uniqueName, zipName,
} from '../src/parts/ui-model.ts';
import { PARTS_MAX, type PartInfo } from '../src/parts/types.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const mk = (id: string, name: string, kind: PartInfo['kind'], o: Partial<PartInfo> = {}): PartInfo => ({
  id, name, kind, color: '#e5484d', visible: true, bbox: { x: 0, y: 0, width: 4, height: 4 }, area: 16, share: 0.12, ...o,
});
const empty = (id: string, name: string, kind: PartInfo['kind']) => mk(id, name, kind, { bbox: null, area: 0, share: 0 });

// ---- 設定 ----
{
  const d = normalizeSettings(null);
  check('既定: 選び方は未選択・色の面 12・つながる ON・線も含める ON', d.tool === null && d.region.tolerance === 12 && d.region.contiguous && d.region.includeLines);
  check('既定: ブラシ 24・80・表示は色分け 45%', d.brush.size === 24 && d.brush.hardness === 80 && d.view === 'tint' && d.opacity === 0.45);
  check('既定: 書き出しは PNG・PSD・JSON・CSV・余白を詰める・表示中だけ', d.export.png && d.export.psd && d.export.json && d.export.csv && !d.export.svg && d.export.trim && !d.export.exclusive && d.export.onlyVisible);
  const bad = normalizeSettings({ tool: 'zzz', region: { tolerance: 999, contiguous: 'x' }, brush: { size: 0, hardness: -3 }, view: 'q', opacity: 9, export: { png: 'yes', svg: true } });
  check('範囲外は丸め・知らない値は既定', bad.tool === null && bad.region.tolerance === 100 && bad.region.contiguous === true && bad.brush.size === 1 && bad.brush.hardness === 0 && bad.view === 'tint' && bad.opacity === 0.8);
  check('書き出し: 真偽以外は既定・true は読む', bad.export.png === true && bad.export.svg === true);
  check('文字列・配列でも落ちない', eq(normalizeSettings('x'), UI_DEFAULT) && eq(normalizeSettings([1]), UI_DEFAULT) && normalizeSettings({ brush: { size: NaN } }).brush.size === 24);
  const mem: Record<string, string> = {};
  const st = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  const s = normalizeSettings({ tool: 'brush', opacity: 0.6, export: { svg: true } });
  saveSettings(st, s);
  check('保存のキーは assetmaker.parts', STORAGE_KEY === 'assetmaker.parts' && STORAGE_KEY in mem);
  check('保存して読むと同じ', eq(loadSettings(st), s));
  mem[STORAGE_KEY] = '{こわれた';
  check('壊れた JSON は既定', eq(loadSettings(st), UI_DEFAULT));
  check('storage が無くても既定', eq(loadSettings(null), UI_DEFAULT));
}

// ---- 文言 ----
{
  check('割合: 12%・空は —・1% 未満は <1%', shareText({ area: 10, share: 0.123 }) === '12%' && shareText({ area: 0, share: 0 }) === '—' && shareText({ area: 3, share: 0.004 }) === '<1%');
  check('残り: 12% を出す・0.5% 未満は出さない', restText(0.12) === '残り 12%' && restText(0.004) === null && restText(0.005) === '残り <1%' && restText(0) === null);
  check('MB・秒', mbText(184_115_050) === '184 MB' && msText(100) === '0.1 秒' && msText(-5) === '0.0 秒');
  check('狭く・広く: 端では null（押せない）・1 つしか無いなら常に null',
    stepChoice(1, 3, -1) === 0 && stepChoice(1, 3, 1) === 2 && stepChoice(0, 3, -1) === null && stepChoice(2, 3, 1) === null
    && stepChoice(0, 1, 1) === null && stepChoice(0, 1, -1) === null && stepChoice(0, 0, 1) === null && stepChoice(0.5, 3, 1) === null);
  check('点の文言', candidateText(2, false, 100) === '点 2・0.1 秒' && candidateText(0, true, null) === '箱' && candidateText(1, true, 2300) === '点 1・箱・2.3 秒');
  check('進み具合は全角の空き', progressLine(3, 5, '髪') === '3 / 5　髪' && progressLine(1, 2, '') === '1 / 2');
  check('用途', purposeText('segment') === 'クリックで選ぶ' && purposeText('x') === 'x');
  check('取り込みの失敗: サーバの文を優先・無ければ code', installErrorText('disk_full', '空きが足りません') === '空きが足りません' && installErrorText('checksum_mismatch', '') === 'ファイルが壊れています（照合が合いません）' && installErrorText('install_busy', 'x') === '少し待ってからもう一度試してください' && installErrorText('???', '').length > 0);
  check('ファイル名', stem('a/b/bear.png') === 'bear' && stem('x') === 'x' && zipName('bear.png') === 'bear-parts.zip' && partPngName('bear.png', 'a/b') === 'bear-a_b.png' && safeFileName('') === 'part');
}

// ---- 候補・札 ----
{
  check('候補の判定', isCandidate({ name: '候補 3', kind: 'custom' }) && !isCandidate({ name: '候補 3', kind: 'hair' }) && !isCandidate({ name: '候補', kind: 'custom' }));
  const parts = [mk('p1', '候補 1', 'custom'), mk('p2', '目', 'eye'), empty('p3', '髪', 'hair')];
  const a = chipAction(parts, 'p1', 'hair');
  check('候補を選んで札: 名前と種類が変わる（足さない）', a.type === 'rename' && a.id === 'p1' && a.kind === 'hair' && a.name === '髪 2', JSON.stringify(a));
  const b = chipAction(parts, 'p2', 'hair');
  check('同じ種類の空のパーツがあれば足さずに選ぶ', b.type === 'select' && b.id === 'p3', JSON.stringify(b));
  const c = chipAction(parts, 'p2', 'mouth');
  check('無ければ足す（名前は種類の名前）', c.type === 'add' && c.name === '口' && c.kind === 'mouth', JSON.stringify(c));
  const d = chipAction(parts, 'p2', 'custom', '飾り');
  check('自由な名前: 足す', d.type === 'add' && d.name === '飾り' && d.kind === 'custom');
  const e = chipAction(parts, 'p1', 'custom', '飾り');
  check('自由な名前でも候補なら名前を変える', e.type === 'rename' && e.name === '飾り' && e.kind === 'custom');
  const many = Array.from({ length: PARTS_MAX }, (_, i) => mk(`q${i}`, `P${i}`, 'custom'));
  check('32 個で足せない', chipAction(many, 'q0', 'eye').type === 'full' && chipAction(many, null, 'custom', 'x').type === 'full');
  check('32 個でも空の同じ種類は選べる', chipAction([...many.slice(1), empty('z', '目', 'eye')], 'q1', 'eye').type === 'select');
  check('名前の重複は「目 2」「目 3」', uniqueName([mk('a', '目', 'eye'), mk('b', '目 2', 'eye')], '目') === '目 3' && uniqueName([mk('a', '目', 'eye')], '目', 'a') === '目' && uniqueName([], '  ') === '' && uniqueName([], 'あ'.repeat(50)).length === 40);
}

// ---- AI の状態・選び方 ----
{
  const h = (seg: unknown) => ({ ok: true, segment: seg });
  check('health: 使える', aiStateFromHealth(h({ available: true })) === 'ok');
  check('health: モデルが無い', aiStateFromHealth(h({ available: false, reason: 'model_missing' })) === 'nomodel');
  check('health: 別の理由・segment が無い古いサーバ・届かない', aiStateFromHealth(h({ available: false, reason: 'onnxruntime_missing' })) === 'down' && aiStateFromHealth({ ok: true }) === 'down' && aiStateFromHealth(null) === 'down');
  check('札の理由', aiTip('ok') === null && aiTip('down') === 'AI サーバが要ります' && aiTip('nomodel') === 'AI のモデルが要ります');
  check('既定: AI が使えれば AI・無ければ色の面', effectiveTool(null, 'ok') === 'ai' && effectiveTool(null, 'down') === 'region' && effectiveTool(null, 'nomodel') === 'region');
  check('選んだ物を尊重・AI が使えなければ退く', effectiveTool('brush', 'down') === 'brush' && effectiveTool('lasso', 'ok') === 'lasso' && effectiveTool('ai', 'down') === 'region' && effectiveTool('ai', 'ok') === 'ai');
  check('Alt の間は引く', opOf('add', true) === 'subtract' && opOf('add', false) === 'add' && opOf('subtract', true) === 'subtract');
  check('[ ] は 4 ずつ・1〜200', stepBrush(24, 1) === 28 && stepBrush(24, -1) === 20 && stepBrush(2, -1) === 1 && stepBrush(199, 1) === 200);
}

// ---- 書き出し ----
{
  const parts = [mk('a', '髪', 'hair'), mk('b', '目', 'eye', { visible: false }), empty('c', '口', 'mouth')];
  const o = { ...UI_DEFAULT.export };
  const s1 = exportSummary(parts, o);
  check('既定: 表示中のうち中身のある 1 パーツ・PNG 1 + PSD + JSON + CSV = 4', s1.parts === 1 && s1.files === 4 && s1.canExport && summaryLine(s1) === '1 パーツ・4 ファイル', JSON.stringify(s1));
  const s2 = exportSummary(parts, { ...o, onlyVisible: false, svg: true });
  check('表示中だけを外して SVG: 2 パーツ → PNG 2 + SVG 2 + 3 = 7', s2.parts === 2 && s2.files === 7, JSON.stringify(s2));
  const s3 = exportSummary(parts, { ...o, png: false, psd: false, json: false, csv: false });
  check('出す物が 0 なら選べない', !s3.canExport && s3.files === 0);
  const s4 = exportSummary([empty('c', '口', 'mouth')], o);
  check('パーツが 0 なら選べない', !s4.canExport && s4.parts === 0 && s4.files === 0);
  check('重なりを抜く ON は「最大」・OFF は断定', summaryLine(exportSummary(parts, { ...o, exclusive: true })) === '1 パーツ・最大 4 ファイル' && summaryLine(exportSummary(parts, { ...o, exclusive: false })) === '1 パーツ・4 ファイル');
  check('1 ファイルだけの形（PNG のみ・1 パーツ）', exportSummary(parts, { ...o, psd: false, json: false, csv: false }).files === 1);
}

// ---- 画素 ----
{
  const rgba = new Uint8ClampedArray([10, 0, 0, 255, 200, 1, 2, 255]);
  check('グレーの取り出し', eq([...grayFromRgba(rgba, 2)], [10, 200]));
  check('同じ画素の判定', sameBytes(new Uint8ClampedArray([1, 2]), new Uint8ClampedArray([1, 2])) && !sameBytes(new Uint8ClampedArray([1, 2]), new Uint8ClampedArray([1, 3])) && !sameBytes(new Uint8ClampedArray([1]), new Uint8ClampedArray([1, 2])));
  check('色', eq(hexRgb('#e5484d'), [229, 72, 77]) && eq(hexRgb('zz'), [128, 128, 128]));
  const w = 12, h = 12;
  const m = new Uint8Array(w * h);
  for (let y = 3; y < 9; y++) for (let x = 3; x < 9; x++) m[y * w + x] = 255;
  const img = candidateOverlay(m, w, h, [1, 2, 3], 0.5, 1);
  const at = (x: number, y: number) => img.data[(y * w + x) * 4 + 3];
  check('候補の重ね絵: 外は透明・中は 50%・縁は濃い', img.width === w && at(0, 0) === 0 && at(5, 5) === 128 && at(3, 5) === 242 && at(4, 4) === 128, `${at(0, 0)} ${at(5, 5)} ${at(3, 5)}`);
  const big = candidateOverlay(new Uint8Array(4000 * 2000), 4000, 2000, [0, 0, 0], 0.5, 2, 1_000_000);
  check('大きい絵は縮めて作る', big.width * big.height <= 1_000_000 && Math.abs(big.width / big.height - 2) < 0.05, `${big.width}×${big.height}`);
  const pts: number[] = [];
  pushLassoPoint(pts, 0, 0, 2); pushLassoPoint(pts, 1, 0, 2); pushLassoPoint(pts, 5, 0, 2);
  check('囲む: 近い点は入れない', eq(pts, [0, 0, 5, 0]));
}

{
  check('囲みの面積: 一直線は 0・正方形は 100', polyArea([0, 0, 10, 0, 20, 0]) === 0 && polyArea([0, 0, 10, 0, 10, 10, 0, 10]) === 100 && polyArea([1, 1, 2, 2]) === 0);
}

{
  const N = '\u00a0';
  check('取得中: 割合と MB', installStageText('downloading', 0.42, 184_000_000) === `取得中 42%（77${N}/${N}184${N}MB）`, installStageText('downloading', 0.42, 184_000_000));
  check('割合が無ければ「取得中…」', installStageText('downloading', undefined, 184_000_000) === '取得中…');
  check('大きさが分からなければ割合だけ', installStageText('downloading', 0.5, 0) === '取得中 50%');
  check('照合・保存は「確かめています」', installStageText('saving', 1, 1) === '確かめています' && installStageText('verifying', 1, 1) === '確かめています');
  check('知らない stage は日本語の既定', installStageText('weird_stage', 0.3, 1) === '入れています…' && installStageText('loading', 0, 1) === '入れています…');
  check('どの出力も英字の語だけにならない', ['downloading', 'loading', 'processing', 'saving', 'done', 'queued', 'running', 'x'].every((k) => !/^[A-Za-z_ ]+$/.test(installStageText(k, 0.5, 1_000_000))));
}

// ---- 点・箱の依頼の返事を待っている間は「狭く／広く」（と [ ]）を効かせない（古い choices を基準にした choice が新しい依頼に付くと 422） ----
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/parts/panel.ts', import.meta.url), 'utf8');
  check('依頼の返事待ちの印（predPending）を predictNow の始めに立て、最新の依頼の finally で解く', /predPending = true;\s*renderAi\(\);/.test(src) && /if \(my === predSeq\) \{ predPending = false; renderAi\(\); \}/.test(src));
  check('待っている間は stepSize が何もせず、ボタンは disabled', /c\.choices <= 1 \|\| predPending\) return/.test(src) && /ai-narrow'\)\.disabled = predPending \|\|/.test(src) && /ai-wide'\)\.disabled = predPending \|\|/.test(src));
  check('候補を捨てたとき（dropCandidate）も待ちを解く', /predSeq\+\+;\s*predPending = false;/.test(src));
}

// ---- 10 アニメへ渡す口（契約 p9 §5.3。パネルは DOM が要るので、書きぶりを読んで確かめる。実動作は scripts/e2e-parts.mjs の u）----
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/parts/panel.ts', import.meta.url), 'utf8');
  check('PartsPanel に getRigSource(): Promise<RigSource | null>・PartsHost に sendToRig?()', /getRigSource\(\): Promise<RigSource \| null>;/.test(src) && /sendToRig\?\(\): void;/.test(src));
  check('「10 アニメで動かす」: 副のボタン・data-tip「パーツに骨を入れて動かします」・パーツ 0 個では disabled・押すと host.sendToRig', /class="btn btn-secondary btn-sm btn-block" data-act="to-rig" data-tip="パーツに骨を入れて動かします" disabled>10 アニメで動かす</.test(src) && /act\('to-rig'\)\.disabled = !filled/.test(src) && /case 'to-rig': host\.sendToRig\?\.\(\)/.test(src));
  check('getRigSource: 書き出しと同じ切り方（trim・exclusive。AI で全部分けた物があれば、隠れた所も渡す）・hidden は非表示のパーツ・name は拡張子なし・scale 1・skipped 0・種類を渡す', /type: 'cut', partId: p\.id, trim: true, exclusive: !full /.test(src) && /const full = infos\.some\(\(p\) => p\.full\);/.test(src) && /hidden: !p\.visible, kind: p\.kind/.test(src) && /name: stem\(cur\.name\)[^}]*scale: 1, skipped: 0/.test(src));
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
