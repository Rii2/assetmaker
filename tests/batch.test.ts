// Phase 7（一括処理の本体）の試験。node --experimental-strip-types --no-warnings tests/batch.test.ts
import v8 from 'node:v8';
import vm from 'node:vm';
import type { RGBAImage, VectorImage } from '../src/core/types.ts';
import { DEFAULT_OPTIONS } from '../src/core/types.ts';
import { OPTIMIZE_PRESETS } from '../src/vecopt/types.ts';
import { BATCH_ZIP_MAX_BYTES, BatchError, WORKFLOWS_MAX, WorkflowParseError } from '../src/batch/types.ts';
import type {
  BatchEvent, BatchItem, BatchSink, BatchStep, CurrentSettings, ItemState, Workflow, StepExecutors, StepKind,
} from '../src/batch/types.ts';
import {
  BUILTIN_WORKFLOWS, STEP_DEFAULTS, describeWorkflow, emptyWorkflow, moveStep, needsAi, normalizeWorkflow, outputSig, parseWorkflow, serializeWorkflow,
  validateWorkflow, workflowFromSettings,
} from '../src/batch/workflow.ts';
import { createWorkflowLibrary } from '../src/batch/library.ts';
import { forgetOutputs, runBatch } from '../src/batch/runner.ts';
import { formatLogLine, logToText } from '../src/batch/log.ts';
import { createZipSink } from '../src/batch/sink.ts';
import { INPUT_EXTENSIONS, isSupportedName, outputPath, summaryText, uniquePath } from '../src/batch/files.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- 部品 -------------------------------------------------------------------------------------
const img = (): RGBAImage => ({ data: new Uint8ClampedArray(16), width: 2, height: 2 });
const vimg = (): VectorImage => ({ width: 2, height: 2, shapes: [], palette: [], scale: 1, stats: { regions: 0, nodes: 0, ms: 0 } });
const item = (path: string, bytes = 10): BatchItem => ({ id: path, name: path.slice(path.lastIndexOf('/') + 1), path, bytes, read: async () => new Uint8Array(bytes) });
const abortError = () => new BatchError('cancelled', '中止しました');

/** wf: 指定した手順だけ enabled にした手順。 */
function wfOf(kinds: StepKind[], outputs: Partial<Workflow['outputs']> = {}, mut?: (w: Workflow) => void): Workflow {
  const w = emptyWorkflow('試験');
  w.steps = w.steps.map((s) => ({ ...s, enabled: kinds.includes(s.kind) }) as BatchStep);
  w.outputs = { ...w.outputs, ...outputs };
  mut?.(w);
  return w;
}

interface FakeOpts {
  /** path -> { at: 失敗させる呼び出し名, err } */
  fail?: Record<string, { at: string; err: Error }>;
  delayMs?: number;
  onCall?: (name: string, path: string) => void | Promise<void>;
}
function fakeExec(calls: string[], o: FakeOpts = {}): StepExecutors {
  let current = '';
  const hit = async (name: string) => {
    calls.push(`${name}:${current}`);
    await o.onCall?.(name, current);
    if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
    const f = o.fail?.[current];
    if (f && f.at === name) throw f.err;
  };
  return {
    async decode(_b, name) { current = name; await hit('decode'); return img(); },
    async restore(i) { await hit('restore'); return i; },
    async cutout(i) { await hit('cutout'); return i; },
    async lineart(i) { await hit('lineart'); return i; },
    async reduce(i) { await hit('reduce'); return i; },
    async vectorize() { await hit('vectorize'); return vimg(); },
    async optimize(v) { await hit('optimize'); return v; },
    async encodePng() { await hit('png'); return new Uint8Array([1, 2, 3]); },
    toSvg(_v, precision) { calls.push(`svg:${current}:${precision}`); return new Uint8Array([4, 5]); },
    async toPsd() { await hit('psd'); return new Uint8Array([6]); },
  };
}
/** 同じ path が来たら「名前 (2)」にする、ただの偽の保存先。 */
function fakeSink(): BatchSink & { paths: string[] } {
  const used = new Set<string>();
  let bytes = 0;
  const paths: string[] = [];
  return {
    paths,
    async write(path, data) { const p = uniquePath(used, path); paths.push(p); bytes += data.length; return p; },
    get bytes() { return bytes; },
  };
}
const opts = (events: BatchEvent[] = [], extra: Partial<Parameters<typeof runBatch>[4]> = {}) => ({
  signal: new AbortController().signal, onEvent: (e: BatchEvent) => { events.push(e); }, now: () => 1_700_000_000_000, ...extra,
});

// ---- workflow ---------------------------------------------------------------------------------
function testWorkflow() {
  const e = emptyWorkflow();
  check('emptyWorkflow: 6 つの手順が全部 disabled・出力は PNG だけ', e.steps.length === 6 && e.steps.every((s) => !s.enabled) && same(e.outputs, { png: true, svg: false, psd: false, suffix: '' }));
  check('emptyWorkflow: 順は 画像の手順 → vectorize → optimize', e.steps.map((s) => s.kind).join() === 'restore,cutout,lineart,reduce,vectorize,optimize');
  check('STEP_DEFAULTS: 既定値', STEP_DEFAULTS.restore.mode === 'anime' && STEP_DEFAULTS.restore.denoise === 'none' && STEP_DEFAULTS.restore.scale === 2 && STEP_DEFAULTS.cutout.tolerance === 12 && STEP_DEFAULTS.reduce.colors === 32
    && same(STEP_DEFAULTS.vectorize.options, DEFAULT_OPTIONS) && same(STEP_DEFAULTS.optimize.options, OPTIMIZE_PRESETS.standard));

  // normalize: 重複・順・範囲
  const messy = {
    ...emptyWorkflow('  ' + 'あ'.repeat(80) + '  '),
    steps: [
      { ...STEP_DEFAULTS.reduce, colors: 999, enabled: true },
      { ...STEP_DEFAULTS.reduce, colors: 8, enabled: true }, // 2 つ目は捨てる
      { kind: 'bogus', enabled: true } as unknown as BatchStep,
      { ...STEP_DEFAULTS.optimize, options: { ...STEP_DEFAULTS.optimize.options, simplify: 5, precision: 9, cornerAngle: 10, minArea: -4 }, enabled: true },
      { ...STEP_DEFAULTS.restore, scale: 9, mode: 'illustration', device: 'browser' as 'auto', finish: { strength: 3, colorLock: true, sharpen: -1 }, enabled: true },
      { ...STEP_DEFAULTS.vectorize, options: { ...DEFAULT_OPTIONS, colors: 1, paletteEdits: { merges: [], removes: [], recolors: [] }, evil: 1 } as never, enabled: true },
    ] as BatchStep[],
    outputs: { png: true, svg: true, psd: false, suffix: 'a/b:c' },
  } satisfies Workflow;
  const n = normalizeWorkflow(messy);
  check('normalize: 各 kind 1 つ・知らない kind は捨てる・足りない kind を足す', n.steps.length === 6 && new Set(n.steps.map((s) => s.kind)).size === 6);
  check('normalize: 画像の手順は与えた並びを保ち、足りない物は後ろ・vectorize → optimize が最後',
    n.steps.map((s) => s.kind).join() === 'reduce,restore,cutout,lineart,vectorize,optimize', n.steps.map((s) => s.kind).join());
  const red = n.steps[0] as Extract<BatchStep, { kind: 'reduce' }>;
  check('normalize: 減色の色数 999 → 256（重複は最初の 1 つ）', red.colors === 256 && red.enabled);
  const rs = n.steps[1] as Extract<BatchStep, { kind: 'restore' }>;
  check('normalize: 復元 scale 9 → 4・device browser → auto・仕上げは 0..1', rs.scale === 4 && rs.device === 'auto' && rs.finish.strength === 1 && rs.finish.sharpen === 0);
  const op = n.steps[5] as Extract<BatchStep, { kind: 'optimize' }>;
  const dn = (mode: string, scale: number, denoise: string) => (normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.restore, mode, scale, denoise, enabled: true }] as BatchStep[] }).steps[0] as { denoise: string }).denoise;
  check('normalize: イラストの 3×・4× に無いノイズ除去（弱・中）は控えめに・ある物はそのまま',
    dn('illustration', 4, 'denoise1') === 'conservative' && dn('illustration', 3, 'denoise2') === 'conservative' && dn('illustration', 2, 'denoise1') === 'denoise1' && dn('illustration', 4, 'denoise3') === 'denoise3' && dn('anime', 4, 'denoise1') === 'denoise1');
  check('normalize: 最適化の範囲（simplify 1・precision 3・角 90・minArea 0）', op.options.simplify === 1 && op.options.precision === 3 && op.options.cornerAngle === 90 && op.options.minArea === 0);
  const vz = n.steps[4] as Extract<BatchStep, { kind: 'vectorize' }>;
  check('normalize: VectorizeOptions は鍵を絞り paletteEdits を捨てる・colors 1 → 0（自動）',
    !('paletteEdits' in vz.options) && !('evil' in vz.options) && vz.options.colors === 0 && Object.keys(vz.options).sort().join() === Object.keys(DEFAULT_OPTIONS).sort().join());
  check('normalize: 名前は 60 字・出力の suffix は禁止文字を _ に', n.name.length === 60 && n.outputs.suffix === 'a_b_c');
  check('normalize: 入力を書き換えない', (messy.steps[0] as { colors: number }).colors === 999 && messy.steps.length === 6);
  check('normalize: 2 回かけても同じ（冪等）', same(normalizeWorkflow(n), n));
  const px = normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.restore, mode: 'pixel', scale: 8, enabled: true }] as BatchStep[] });
  check('normalize: pixel の倍率は 2..8（8 のまま・1 は 2）', (px.steps[0] as { scale: number }).scale === 8 &&
    (normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.restore, mode: 'pixel', scale: 1 }] as BatchStep[] }).steps[0] as { scale: number }).scale === 2);
  const cut = normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.cutout, tolerance: 500, refine: { shift: 99, feather: -3, defringe: true }, enabled: true }] as BatchStep[] }).steps[0] as Extract<BatchStep, { kind: 'cutout' }>;
  check('normalize: 背景の範囲 0..100・縁 -5..5・ぼかし 0..5', cut.tolerance === 100 && cut.refine.shift === 5 && cut.refine.feather === 0);
  const rd = normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.reduce, palette: ['#FFF', 'zzz'], enabled: true }] as BatchStep[] }).steps[0] as Extract<BatchStep, { kind: 'reduce' }>;
  check('normalize: 壊れたパレットは null', rd.palette === null);
  const rd2 = normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.reduce, palette: ['#FFF', '#000000'], enabled: true }] as BatchStep[] }).steps[0] as Extract<BatchStep, { kind: 'reduce' }>;
  check('normalize: パレットは #rrggbb（小文字）にそろう', same(rd2.palette, ['#ffffff', '#000000']));

  // moveStep
  const w = normalizeWorkflow(wfOf(['restore', 'cutout', 'reduce']));
  const m1 = moveStep(w, 'restore', 1);
  check('moveStep: 画像の手順どうしで入れ替える', m1.steps.map((s) => s.kind).join() === 'cutout,restore,lineart,reduce,vectorize,optimize' && w.steps[0].kind === 'restore');
  check('moveStep: 端では何もしない（同じ物）', moveStep(w, 'restore', -1) === w && moveStep(w, 'reduce', 1) === w);
  check('moveStep: 戻せる', same(moveStep(m1, 'restore', -1), w));

  // describe
  check('describe: 例', describeWorkflow(wfOf(['restore', 'cutout', 'reduce'], { png: false, svg: true, psd: true })) === '復元 2× → 背景を除く → 32 色 → SVG・PSD', describeWorkflow(wfOf(['restore', 'cutout', 'reduce'], { png: false, svg: true, psd: true })));
  check('describe: 手順なし・PNG だけ', describeWorkflow(emptyWorkflow()) === 'PNG に変換');
  check('describe: 出力なし', describeWorkflow(wfOf([], { png: false })) === '出力なし' && describeWorkflow(wfOf(['reduce'], { png: false })) === '32 色（出力なし）');
  check('describe: ベクター化・最適化は手順に出さず出力で表す', describeWorkflow(wfOf(['vectorize', 'optimize'], { svg: true })) === 'PNG・SVG に変換' && describeWorkflow(wfOf(['lineart'])) === '線画 → PNG');

  // builtin
  check('BUILTIN: 4 つ・名前', BUILTIN_WORKFLOWS.map((b) => b.name).join('|') === 'きれいにする|背景を除く|32 色にそろえる|素材にする');
  check('BUILTIN: 全部 normalize 済みで、エラーなし（AI あり）', BUILTIN_WORKFLOWS.every((b) => same(normalizeWorkflow(b), b) && !validateWorkflow(b, { ai: true }).some((i) => i.level === 'error')));
  const mat = BUILTIN_WORKFLOWS[3];
  check('BUILTIN: 素材にする = 復元 4× → 背景 → 減色 32 → ベクター化 → 最適化 → PNG・SVG・PSD',
    mat.steps.filter((s) => s.enabled).map((s) => s.kind).join() === 'restore,cutout,reduce,vectorize,optimize' && (mat.steps[0] as { scale: number }).scale === 4 && mat.outputs.png && mat.outputs.svg && mat.outputs.psd);

  // validate: 全 code
  const codes = (w: Workflow, ai = true) => validateWorkflow(w, { ai }).map((i) => i.code).join();
  check('validate: no_output', codes(wfOf(['reduce'], { png: false })).includes('no_output'));
  check('validate: svg_needs_vectorize', codes(wfOf([], { svg: true })).includes('svg_needs_vectorize'));
  check('validate: psd_needs_vectorize', codes(wfOf([], { psd: true })).includes('psd_needs_vectorize'));
  check('validate: optimize_needs_vectorize', codes(wfOf(['optimize'])).includes('optimize_needs_vectorize'));
  const ai = validateWorkflow(wfOf(['restore']), { ai: false });
  check('validate: needs_ai（復元・AI なし）は error', ai.some((i) => i.code === 'needs_ai' && i.level === 'error'));
  check('validate: needs_ai（背景 ai）・border なら要らない・AI があれば出ない',
    codes(wfOf(['cutout']), false).includes('needs_ai') && !codes(wfOf(['cutout'], {}, (x) => { (x.steps[1] as { method: string }).method = 'border'; }), false).includes('needs_ai') && !codes(wfOf(['restore']), true).includes('needs_ai'));
  check('validate: scale_too_large（warn）・pixel なら出ない', validateWorkflow(wfOf(['restore'], {}, (x) => { (x.steps[0] as { scale: number }).scale = 6; }), { ai: true }).some((i) => i.code === 'scale_too_large' && i.level === 'warn')
    && !codes(wfOf(['restore'], {}, (x) => { Object.assign(x.steps[0], { scale: 6, mode: 'pixel' }); })).includes('scale_too_large'));
  check('validate: nothing_to_do（warn）', validateWorkflow(emptyWorkflow(), { ai: true }).some((i) => i.code === 'nothing_to_do' && i.level === 'warn'));
  const ordered = normalizeWorkflow(wfOf(['restore', 'reduce']));
  check('validate: order（減色 → 復元）は出ず、入れ替えると出る', !codes(ordered).includes('order') && codes(moveStep(moveStep(moveStep(ordered, 'reduce', -1), 'reduce', -1), 'reduce', -1)).includes('order'));
  const lineFirst = normalizeWorkflow(wfOf(['cutout', 'lineart']));
  check('validate: order（線画 → 背景）', !codes(lineFirst).includes('order') && codes(moveStep(lineFirst, 'lineart', -1)).includes('order'));
  check('validate: 正しい手順は指摘なし', validateWorkflow(BUILTIN_WORKFLOWS[3], { ai: true }).length === 0);
  check('needsAi', needsAi(wfOf(['restore'])) && needsAi(wfOf(['cutout'])) && !needsAi(wfOf(['reduce', 'lineart'])) && !needsAi(emptyWorkflow()));

  // workflowFromSettings
  const base = emptyWorkflow().steps;
  void base;
  const cs: CurrentSettings = {
    restore: { step: { mode: 'anime', scale: 3, denoise: 'none', device: 'cpu', finish: { strength: 0.5, colorLock: false, sharpen: 0.2 } }, applied: true },
    cutout: { step: { method: 'border', tolerance: 20, contiguous: false, refine: { shift: 1, feather: 2, defringe: false } }, applied: false },
    lineart: null,
    reduce: { colors: 16, quantizer: 'wu', protect: { skin: true }, palette: ['#112233', '#445566', '#778899'], keepEdges: false },
    vectorize: { ...DEFAULT_OPTIONS, colors: 24, paletteEdits: { merges: [], removes: [], recolors: [] } },
    optimize: { options: { ...OPTIMIZE_PRESETS.strong }, enabled: false },
  };
  const fs = workflowFromSettings(cs, '今の設定');
  const on = fs.steps.filter((s) => s.enabled).map((s) => s.kind).join();
  check('fromSettings: 使った手順だけ enabled（復元・減色(パレット)・ベクター化）', on === 'restore,reduce,vectorize', on);
  check('fromSettings: 設定の値を写す（復元 anime 3×・cutout は disabled のまま border）', (fs.steps[0] as { mode: string; scale: number }).mode === 'anime' && (fs.steps[0] as { scale: number }).scale === 3 && (fs.steps[1] as { method: string }).method === 'border');
  check('fromSettings: 出力は PNG・SVG・名前・paletteEdits 無し', fs.name === '今の設定' && same(fs.outputs, { png: true, svg: true, psd: false, suffix: '' }) && !('paletteEdits' in (fs.steps[4] as { options: object }).options));
  check('fromSettings: 最適化は入り切りのとおり・設定は残す', !fs.steps[5].enabled && (fs.steps[5] as { options: { simplify: number } }).options.simplify === OPTIMIZE_PRESETS.strong.simplify);
  const fs2 = workflowFromSettings({ ...cs, reduce: { ...cs.reduce, palette: null }, optimize: { ...cs.optimize, enabled: true } }, 'x');
  check('fromSettings: パレット無しなら減色は disabled・最適化 enabled', !fs2.steps[3].enabled && fs2.steps[5].enabled);
  check('fromSettings: 何も使っていなければベクター化だけ', workflowFromSettings({ ...cs, restore: null, cutout: null, reduce: { ...cs.reduce, palette: null }, optimize: { ...cs.optimize } }, 'y').steps.filter((s) => s.enabled).map((s) => s.kind).join() === 'vectorize');

  // serialize / parse
  const ser = serializeWorkflow(fs);
  const text = new TextDecoder().decode(ser);
  check('serialize: JSON・インデント 2', text.startsWith('{\n  "format": "assetmaker-workflow"'));
  check('serialize → parse の往復', same(parseWorkflow(ser), normalizeWorkflow(fs)));
  check('serialize → parse: 組み込み全部', BUILTIN_WORKFLOWS.every((b) => same(parseWorkflow(serializeWorkflow(b)), b)));
  const expectErr = (name: string, bytes: Uint8Array, re: RegExp) => {
    try { parseWorkflow(bytes); check(name, false, '例外が出なかった'); } catch (e) { check(name, e instanceof WorkflowParseError && re.test((e as Error).message), (e as Error).message); }
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  expectErr('parse: 壊れた JSON', enc('{oops'), /JSON/);
  expectErr('parse: 違う形式', enc('{"format":"palette"}'), /手順のファイルではありません/);
  expectErr('parse: 違う版', enc('{"format":"assetmaker-workflow","version":2,"steps":[]}'), /version 2/);
  expectErr('parse: steps が無い', enc('{"format":"assetmaker-workflow","version":1}'), /steps/);
  expectErr('parse: 配列', enc('[1,2]'), /手順のファイルではありません/);
  const odd = parseWorkflow(enc('﻿' + JSON.stringify({
    format: 'assetmaker-workflow', version: 1, name: 5, junk: 1,
    steps: [{ kind: 'restore', enabled: true, scale: 99, hack: 'x' }, { kind: 'nope', enabled: true }, { kind: 'reduce', colors: 0, enabled: true }],
    outputs: { svg: true, suffix: 7 },
  })));
  check('parse: BOM を許す・知らない鍵と kind は捨てる・範囲に収める', (odd.steps[0] as { scale: number }).scale === 4 && !('hack' in odd.steps[0]) && (odd.steps[1] as { colors: number }).colors === 2 && odd.steps.length === 6 && odd.name === '新しい手順' && odd.outputs.suffix === '');
  check('parse: 欠けた outputs は既定（png true）', odd.outputs.png === true && odd.outputs.svg === true);
}

// ---- library ----------------------------------------------------------------------------------
function memStorage(): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
}
function testLibrary() {
  const st = memStorage();
  const lib = createWorkflowLibrary(st);
  check('library: 最初は空', lib.list().length === 0);
  const a = lib.save(emptyWorkflow('A'));
  const b = lib.save(emptyWorkflow('B'));
  check('library: 新しい順', lib.list().map((x) => x.workflow.name).join() === 'B,A');
  const a2 = lib.save(emptyWorkflow('A'));
  check('library: 同じ名前は「A 2」', a2.workflow.name === 'A 2' && lib.save(emptyWorkflow('A')).workflow.name === 'A 3');
  lib.rename(b.id, 'A');
  check('library: 改名の重複も「A 4」', lib.get(b.id)?.workflow.name === 'A 4', lib.get(b.id)?.workflow.name);
  lib.rename(a.id, 'A'); // 自分自身の名前は変えない
  check('library: 自分と同じ名前への改名は変わらない', lib.get(a.id)?.workflow.name === 'A');
  lib.remove(a.id);
  check('library: remove・get', lib.get(a.id) === null && lib.get(b.id) !== null);
  lib.remove('nope');
  const st2 = memStorage();
  const lib2 = createWorkflowLibrary(st2);
  for (let i = 0; i < WORKFLOWS_MAX; i++) lib2.save(emptyWorkflow(`P${i}`));
  let msg = '';
  try { lib2.save(emptyWorkflow('over')); } catch (e) { msg = (e as Error).message; }
  check('library: 上限を超える保存は断る（古い物を消さない）', msg === 'プリセットは 30 件までです' && lib2.list().length === WORKFLOWS_MAX && lib2.list().some((x) => x.workflow.name === 'P0'), msg);
  const bad = memStorage();
  bad.map.set('assetmaker.workflows', '{not json');
  check('library: 壊れた保存は空', createWorkflowLibrary(bad).list().length === 0);
  bad.map.set('assetmaker.workflows', JSON.stringify([{ id: 'x', createdAt: 1, workflow: { format: 'other' } }, 5, { id: 'y', createdAt: 2, workflow: { ...emptyWorkflow('ok'), steps: 'zzz' } }, { id: 'y', createdAt: 3, workflow: emptyWorkflow('dup') }]));
  const l3 = createWorkflowLibrary(bad).list();
  check('library: 壊れた行は飛ばし、同じ id は先の 1 件・中身は normalize', l3.length === 1 && l3[0].id === 'y' && l3[0].workflow.steps.length === 6);
  const full: Pick<Storage, 'getItem' | 'setItem'> = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  let m2 = '';
  try { createWorkflowLibrary(full).save(emptyWorkflow('q')); } catch (e) { m2 = (e as Error).message; }
  check('library: 容量の失敗は Error', /保存できませんでした/.test(m2));
  const keyed = memStorage();
  createWorkflowLibrary(keyed, 'other.key').save(emptyWorkflow('k'));
  check('library: key を変えられる', keyed.map.has('other.key') && !keyed.map.has('assetmaker.workflows'));
}

// ---- files・log・sink -------------------------------------------------------------------------
function testFilesLogSink() {
  check('INPUT_EXTENSIONS', INPUT_EXTENSIONS.join() === 'png,jpg,jpeg,webp,psd');
  check('isSupportedName', isSupportedName('a.PNG') && isSupportedName('x/y.Jpeg') && isSupportedName('a.b.webp') && isSupportedName('z.psd') && !isSupportedName('a.gif') && !isSupportedName('png') && !isSupportedName('.png') && !isSupportedName('a.png.txt'));
  check('outputPath: 拡張子を除き suffix と拡張子', outputPath('a.png', '-out', 'svg') === 'a-out.svg' && outputPath('sub/dir/b.c.jpeg', '', 'png') === 'sub/dir/b.c.png');
  check('outputPath: 拡張子が無い・フォルダにドット・\\ と ..', outputPath('v1.2/readme', '', 'png') === 'v1.2/readme.png' && outputPath('sub\\a.png', '', 'png') === 'sub/a.png' && outputPath('../../a.png', '', 'png') === 'a.png');
  const used = new Set<string>();
  const u = [uniquePath(used, 'a.png'), uniquePath(used, 'a.png'), uniquePath(used, 'A.PNG'), uniquePath(used, 'd/a.png'), uniquePath(used, 'noext'), uniquePath(used, 'noext')];
  check('uniquePath: (2)(3)・大文字小文字は同じ・フォルダは別・拡張子なし', u.join('|') === 'a.png|a (2).png|A (3).PNG|d/a.png|noext|noext (2)', u.join('|'));
  const s = summaryText({ total: 12, done: 10, failed: 1, skipped: 1, cancelled: 0, waiting: 0, files: 34, bytes: 128 * 1024 * 1024, ms: 134_000 });
  check('summaryText: 例', s === '12 枚中 10 枚が完了・失敗 1・省いた 1（34 ファイル・128 MB・2 分 14 秒）', s);
  check('summaryText: 0 の項目は出さない・中止と待ち', summaryText({ total: 3, done: 3, failed: 0, skipped: 0, cancelled: 0, waiting: 0, files: 3, bytes: 1500, ms: 3200 }) === '3 枚中 3 枚が完了（3 ファイル・1.5 KB・3.2 秒）'
    && summaryText({ total: 5, done: 1, failed: 0, skipped: 0, cancelled: 1, waiting: 3, files: 1, bytes: 10, ms: 100 }) === '5 枚中 1 枚が完了・中止 1・待ち 3（1 ファイル・10 B・0.1 秒）');
  const at = new Date(2026, 11, 18, 12, 3, 44).getTime();
  check('formatLogLine', formatLogLine({ at, level: 'info', item: 'a.png', text: '復元 2× 3.2 秒' }) === '12:03:44 a.png 復元 2× 3.2 秒' && formatLogLine({ at, level: 'info', item: null, text: '開始' }) === '12:03:44 開始');
  const t = logToText([{ at, level: 'info', item: null, text: 'あ' }, { at, level: 'warn', item: 'b', text: 'い' }]);
  check('logToText: BOM・CRLF・UTF-8', t[0] === 0xef && t[1] === 0xbb && t[2] === 0xbf && new TextDecoder().decode(t.subarray(3)) === '12:03:44 あ\r\n12:03:44 b い\r\n');
  check('logToText: 空', logToText([]).length === 3);
}
async function testSink() {
  const z = createZipSink(100);
  const p1 = await z.write('a.png', new Uint8Array(40));
  const p2 = await z.write('a.png', new Uint8Array(40));
  check('zipSink: 同じ path は (2)・bytes・count', p1 === 'a.png' && p2 === 'a (2).png' && z.bytes === 80 && z.count === 2);
  let code = '';
  try { await z.write('b.png', new Uint8Array(21)); } catch (e) { code = (e as BatchError).code; }
  check('zipSink: 上限を超える write は zip_full（書かない）', code === 'zip_full' && z.count === 2 && z.bytes === 80);
  check('zipSink: read は write が返した path の中身・無い path は read_failed', (await z.read!('a (2).png')).length === 40 && (await z.read!('nai.png').then(() => '', (e) => (e as BatchError).code)) === 'read_failed');
  await z.write('c.png', new Uint8Array(20)); // ちょうど上限は通る
  const out = z.finish();
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  check('zipSink: finish は ZIP（件数 3）', dv.getUint32(out.length - 22, true) === 0x06054b50 && dv.getUint16(out.length - 22 + 10, true) === 3);
  check('zipSink: 既定の上限は BATCH_ZIP_MAX_BYTES', createZipSink().bytes === 0 && BATCH_ZIP_MAX_BYTES > 0);
}

// ---- runner -----------------------------------------------------------------------------------
async function testRunner() {
  // 順番どおり・切った手順は呼ばれない
  {
    const calls: string[] = [];
    const sink = fakeSink();
    const wf = normalizeWorkflow(wfOf(['restore', 'cutout', 'reduce', 'vectorize', 'optimize'], { png: true, svg: true, psd: true, suffix: '-out' }));
    const r = await runBatch([item('a.png')], wf, fakeExec(calls), sink, opts());
    const expect = 'decode:a.png,restore:a.png,cutout:a.png,reduce:a.png,png:a.png,vectorize:a.png,optimize:a.png,svg:a.png:2,psd:a.png';
    check('runner: 手順は決めた順に呼ばれる（lineart は切っているので呼ばれない）', calls.join() === expect, calls.join());
    check('runner: 出力の名前は <stem><suffix>.<ext>', sink.paths.join() === 'a-out.png,a-out.svg,a-out.psd', sink.paths.join());
    const st = r.states[0];
    check('runner: done・outputs に実際の path と bytes', st.status === 'done' && st.outputs.length === 3 && st.outputs[0].path === 'a-out.png' && st.outputs[0].bytes === 3 && /3 ファイル/.test(st.message), st.message);
    check('runner: summary', r.summary.total === 1 && r.summary.done === 1 && r.summary.files === 3 && r.summary.bytes === 3 + 2 + 1 && r.summary.waiting === 0);
  }
  // 並べ替えた順で呼ばれる
  {
    const calls: string[] = [];
    const wf = moveStep(normalizeWorkflow(wfOf(['restore', 'cutout'])), 'restore', 1);
    await runBatch([item('a.png')], wf, fakeExec(calls), fakeSink(), opts());
    check('runner: 入れ替えた順に呼ぶ（背景 → 復元）', calls.join() === 'decode:a.png,cutout:a.png,restore:a.png,png:a.png', calls.join());
  }
  // 手順なし・PNG だけ／PNG 無し
  {
    const calls: string[] = [];
    await runBatch([item('a.png')], emptyWorkflow(), fakeExec(calls), fakeSink(), opts());
    check('runner: 手順なしは decode → PNG だけ', calls.join() === 'decode:a.png,png:a.png');
    const calls2: string[] = [];
    await runBatch([item('a.png')], wfOf(['vectorize'], { png: false, svg: true }), fakeExec(calls2), fakeSink(), opts());
    check('runner: PNG なしなら encodePng を呼ばない・最適化が無ければ precision は undefined', calls2.join() === 'decode:a.png,vectorize:a.png,svg:a.png:undefined', calls2.join());
  }
  // 出力なし・SVG にベクター化なしは実行を拒む
  {
    let n = 0;
    for (const w of [wfOf([], { png: false }), wfOf([], { svg: true })]) {
      try { await runBatch([item('a.png')], w, fakeExec([]), fakeSink(), opts()); } catch { n++; }
    }
    check('runner: 出力なし・svg にベクター化なしは例外（画面が先に止める誤り）', n === 2);
  }
  // 名前: 重複とフォルダ
  {
    const sink = fakeSink();
    await runBatch([item('a.png'), item('a.jpg'), item('sub/a.png'), item('sub/A.webp')], emptyWorkflow(), fakeExec([]), sink, opts());
    check('runner: 重複は (2)(3)・フォルダは保つ', sink.paths.join() === 'a.png,a (2).png,sub/a.png,sub/A (2).png', sink.paths.join());
  }
  // 1 枚の失敗で止まらない
  {
    const calls: string[] = [];
    const exec = fakeExec(calls, { fail: { 'b.png': { at: 'restore', err: new BatchError('engine_failed', '変換に失敗') }, 'c.png': { at: 'png', err: new Error('boom') } } });
    const r = await runBatch(['a.png', 'b.png', 'c.png', 'd.png'].map((p) => item(p)), wfOf(['restore']), exec, fakeSink(), opts());
    const s = r.states;
    check('runner: 1 枚の失敗で止まらない（done・failed・failed・done）', s.map((x) => x.status).join() === 'done,failed,failed,done', s.map((x) => x.status).join());
    check('runner: BatchError の code と message を残す・ほかの例外は internal', s[1].code === 'engine_failed' && s[1].message === '変換に失敗' && s[2].code === 'internal' && s[2].message === 'boom');
    check('runner: 失敗した 1 枚の手順は残り（PNG）を飛ばす', !calls.includes('png:b.png') && s[1].step === 'restore');
    check('runner: summary の失敗の数', r.summary.done === 2 && r.summary.failed === 2);
  }
  // 途中まで書けた物は outputs に残る
  {
    const exec = fakeExec([], { fail: { 'a.png': { at: 'psd', err: new BatchError('engine_failed', 'psd だめ') } } });
    const r = await runBatch([item('a.png')], wfOf(['vectorize'], { png: true, svg: true, psd: true }), exec, fakeSink(), opts());
    check('runner: 失敗でも書けた PNG・SVG は outputs に残る', r.states[0].status === 'failed' && r.states[0].outputs.map((o) => o.path).join() === 'a.png,a.svg' && r.summary.files === 2);
  }
  // 書き込みの失敗
  {
    const badSink: BatchSink = { bytes: 0, write: async () => { throw new Error('disk full'); } };
    const r = await runBatch([item('a.png')], emptyWorkflow(), fakeExec([]), badSink, opts());
    check('runner: sink の例外は write_failed', r.states[0].status === 'failed' && r.states[0].code === 'write_failed' && /disk full/.test(r.states[0].message));
  }
  // 省く（too_large / unreadable）・読めない
  {
    const calls: string[] = [];
    const exec = fakeExec(calls, { fail: { 'big.png': { at: 'decode', err: new BatchError('too_large', '2,500 万画素で大きすぎます') }, 'bad.png': { at: 'decode', err: new BatchError('unreadable', '画像として読めません') } } });
    const r = await runBatch([item('big.png'), item('bad.png'), item('ok.png')], emptyWorkflow(), exec, fakeSink(), opts());
    check('runner: decode の too_large・unreadable は skipped（理由を message に）', r.states.map((s) => s.status).join() === 'skipped,skipped,done' && r.states[0].message === '2,500 万画素で大きすぎます' && r.summary.skipped === 2 && r.summary.failed === 0);
    const unread: BatchItem = { ...item('x.png'), read: async () => { throw new Error('EACCES'); } };
    const r2 = await runBatch([unread], emptyWorkflow(), fakeExec([]), fakeSink(), opts());
    check('runner: read の失敗は failed（unreadable）', r2.states[0].status === 'failed' && r2.states[0].code === 'unreadable');
  }
  // ai_unavailable が 2 枚続くと止まる
  {
    const mk = (p: string) => [p, { at: 'restore', err: new BatchError('ai_unavailable', 'AI サーバに届きません') }] as const;
    const fail = Object.fromEntries([mk('b.png'), mk('c.png'), mk('d.png')]);
    const events: BatchEvent[] = [];
    const calls: string[] = [];
    const r = await runBatch(['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map((p) => item(p)), wfOf(['restore']), fakeExec(calls, { fail }), fakeSink(), opts(events));
    check('runner: ai_unavailable が 2 枚続いたら止める（残りは waiting のまま）', r.states.map((s) => s.status).join() === 'done,failed,failed,waiting,waiting', r.states.map((s) => s.status).join());
    check('runner: 止めた残りは処理しない・summary.waiting', !calls.some((c) => c.endsWith('d.png')) && r.summary.waiting === 2 && r.summary.failed === 2);
    const lg = events.filter((e): e is Extract<BatchEvent, { type: 'log' }> => e.type === 'log').map((e) => e.line.text);
    check('runner: 記録に「AI サーバに届かないので止めました」', lg.includes('AI サーバに届かないので止めました'));
    // 間に成功が挟まれば止まらない（ai_unavailable は連続した時だけ）
    const fail2 = { 'a.png': mk('a.png')[1], 'c.png': mk('c.png')[1], 'f.png': mk('f.png')[1] };
    const r2 = await runBatch(['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png'].map((p) => item(p)), wfOf(['restore']), fakeExec([], { fail: fail2 }), fakeSink(), opts());
    check('runner: 成功が間にあれば ai_unavailable では止まらない', r2.states.map((s) => s.status).join() === 'failed,done,failed,done,done,failed,done' && r2.summary.waiting === 0, r2.states.map((s) => s.status).join());
    // gpu_busy は 1 枚で止める（残りは failed にせず waiting のまま・記録に理由）
    const ev3: BatchEvent[] = [];
    const calls3: string[] = [];
    const gb = { 'c.png': { at: 'restore', err: new BatchError('gpu_busy', 'GPU が使用中') } };
    const r3 = await runBatch(['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map((p) => item(p)), wfOf(['restore']), fakeExec(calls3, { fail: gb }), fakeSink(), opts(ev3));
    check('runner: gpu_busy は 1 枚で止める（残りは waiting）', r3.states.map((s) => s.status).join() === 'done,done,failed,waiting,waiting' && r3.states[2].code === 'gpu_busy', r3.states.map((s) => s.status).join());
    check('runner: gpu_busy で止めた残りは処理しない・failed は 1 枚だけ', !calls3.some((c) => c.endsWith('d.png') || c.endsWith('e.png')) && r3.summary.failed === 1 && r3.summary.waiting === 2);
    const lg3 = ev3.filter((e): e is Extract<BatchEvent, { type: 'log' }> => e.type === 'log').map((e) => e.line.text);
    check('runner: 記録に「GPU が使えないので止めました」', lg3.some((t) => t.includes('GPU が使えないので止めました')));
  }
  // zip_full で止まる
  {
    const z = createZipSink(4); // PNG 3 バイト 1 つで残り 1
    const r = await runBatch([item('a.png'), item('b.png'), item('c.png')], emptyWorkflow(), fakeExec([]), z, opts());
    check('runner: ZIP が満杯なら失敗（zip_full）して止める', r.states.map((s) => s.status).join() === 'done,failed,waiting' && r.states[1].code === 'zip_full');
  }
  // 中止（実行役が BatchError を投げる）
  {
    const ac = new AbortController();
    const exec = fakeExec([], { onCall: (name, p) => { if (p === 'b.png' && name === 'restore') ac.abort(); } });
    const wrapped: StepExecutors = { ...exec, restore: async (i, s, c) => { await exec.restore(i, s, c); if (c.signal.aborted) throw abortError(); return i; } };
    const r = await runBatch(['a.png', 'b.png', 'c.png', 'd.png'].map((p) => item(p)), wfOf(['restore']), wrapped, fakeSink(), { ...opts(), signal: ac.signal });
    check('中止: 途中の 1 枚が cancelled・残りは waiting・例外にしない', r.states.map((s) => s.status).join() === 'done,cancelled,waiting,waiting', r.states.map((s) => s.status).join());
    check('中止: summary.cancelled・waiting', r.summary.cancelled === 1 && r.summary.waiting === 2 && r.summary.done === 1);
  }
  // 中止（実行役は気づかず、runner が手順の合間に見る）
  {
    const ac = new AbortController();
    const calls: string[] = [];
    const exec = fakeExec(calls, { onCall: (name, p) => { if (p === 'a.png' && name === 'restore') ac.abort(); } });
    const r = await runBatch([item('a.png'), item('b.png')], wfOf(['restore', 'cutout', 'reduce']), exec, fakeSink(), { ...opts(), signal: ac.signal });
    check('中止: 手順の合間に runner が signal を見て止まる（次の手順は呼ばれない）', r.states[0].status === 'cancelled' && !calls.includes('cutout:a.png') && !calls.includes('png:a.png') && r.states[1].status === 'waiting', calls.join());
    const ac2 = new AbortController();
    const exec2 = fakeExec([], {});
    const r2 = await runBatch([item('a.png'), item('b.png')], wfOf(['restore']), { ...exec2, restore: async () => { ac2.abort(); throw new Error('network aborted'); } }, fakeSink(), { ...opts(), signal: ac2.signal });
    check('中止: aborted 中の一般の例外は cancelled', r2.states[0].status === 'cancelled' && r2.states[1].status === 'waiting');
    const ac3 = new AbortController();
    ac3.abort();
    const calls3: string[] = [];
    const r3 = await runBatch([item('a.png'), item('b.png')], emptyWorkflow(), fakeExec(calls3), fakeSink(), { ...opts(), signal: ac3.signal });
    check('中止: 最初から中止なら何も呼ばず全部 waiting', calls3.length === 0 && r3.summary.waiting === 2 && r3.summary.cancelled === 0);
  }
  // やり直し
  {
    const fail = { 'b.png': { at: 'restore', err: new BatchError('engine_failed', 'x') }, 'd.png': { at: 'restore', err: new BatchError('ai_unavailable', 'y') }, 'e.png': { at: 'restore', err: new BatchError('ai_unavailable', 'y') } };
    const items = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png'].map((p) => item(p));
    const wf = wfOf(['restore']);
    const sink = fakeSink();
    const r1 = await runBatch(items, wf, fakeExec([], { fail }), sink, opts());
    check('やり直し前: done,failed,done,failed,failed,waiting', r1.states.map((s) => s.status).join() === 'done,failed,done,failed,failed,waiting', r1.states.map((s) => s.status).join());
    const calls: string[] = [];
    const r2 = await runBatch(items, wf, fakeExec(calls), sink, { ...opts(), previous: r1.states, which: 'failed' });
    check('やり直し(failed): 失敗だけ走る・触らない行はそのまま返す', calls.filter((c) => c.startsWith('decode')).map((c) => c.slice(7)).join() === 'b.png,d.png,e.png' && r2.states[0] === r1.states[0] && r2.states[2] === r1.states[2] && r2.states[5] === r1.states[5], calls.join());
    check('やり直し(failed): 結果', r2.states.map((s) => s.status).join() === 'done,done,done,done,done,waiting');
    const calls3: string[] = [];
    const r3 = await runBatch(items, wf, fakeExec(calls3), sink, { ...opts(), previous: r2.states, which: 'waiting' });
    check('やり直し(waiting): まだの物だけ', calls3.filter((c) => c.startsWith('decode')).map((c) => c.slice(7)).join() === 'f.png' && r3.states.every((s) => s.status === 'done') && r3.summary.done === 6);
    // 中止も failed 側で拾う
    const prevC = r1.states.map((s, i) => (i === 0 ? { ...s, status: 'cancelled' as const } : s));
    const calls4: string[] = [];
    await runBatch(items, wf, fakeExec(calls4), sink, { ...opts(), previous: prevC, which: 'failed' });
    check('やり直し(failed): 中止した行も走る', calls4.filter((c) => c.startsWith('decode')).length === 4);
    const calls5: string[] = [];
    await runBatch(items, wf, fakeExec(calls5), sink, { ...opts(), previous: r3.states });
    check('やり直し(all, 既定): 全部やり直す', calls5.filter((c) => c.startsWith('decode')).length === 6);
  }
  // イベントの順・記録
  {
    const events: BatchEvent[] = [];
    let t = 1_700_000_000_000;
    const o = { ...opts(events), now: () => (t += 500) };
    await runBatch([item('a.png'), item('b.png')], wfOf(['restore'], { png: true }), fakeExec([]), fakeSink(), o);
    const types = events.map((e) => e.type);
    check('イベント: 先頭 start・最後 end', types[0] === 'start' && types[types.length - 1] === 'end' && (events[0] as { total: number }).total === 2);
    const idx = (e: BatchEvent) => (e.type === 'item' || e.type === 'step' ? e.index : -1);
    const firstA = events.findIndex((e) => e.type === 'item' && e.index === 0 && e.state.status === 'running');
    const doneA = events.findIndex((e) => e.type === 'item' && e.index === 0 && e.state.status === 'done');
    const firstB = events.findIndex((e) => e.type === 'item' && e.index === 1 && e.state.status === 'running');
    check('イベント: 1 枚ごとに item(running) → step・log → item(done)、次の 1 枚はその後', firstA > 0 && doneA > firstA && firstB > doneA);
    const between = events.slice(firstA, doneA);
    check('イベント: 間に step（decode・restore・write）が入る', ['decode', 'restore', 'write'].every((k) => between.some((e) => e.type === 'step' && e.step === k)) && between.every((e) => idx(e) <= 0));
    const steps = between.filter((e): e is Extract<BatchEvent, { type: 'step' }> => e.type === 'step' && e.step === 'restore');
    check('イベント: step は fraction 0 から 1', steps[0].fraction === 0 && steps[steps.length - 1].fraction === 1);
    const lines = events.filter((e): e is Extract<BatchEvent, { type: 'log' }> => e.type === 'log').map((e) => e.line);
    check('記録: どの 1 枚の・何を・何秒', lines.some((l) => l.item === 'a.png' && l.text === '復元 2× 0.5 秒'), lines.map((l) => `${l.item}|${l.text}`).join(' / '));
    check('記録: 全体の行は item null・level', lines.some((l) => l.item === null && l.level === 'info') && lines.every((l) => l.at > 1_700_000_000_000));
    const end = events[events.length - 1] as Extract<BatchEvent, { type: 'end' }>;
    check('イベント: end の summary は戻り値と同じ・ms は now の差', end.summary.done === 2 && end.summary.ms > 0);
  }
  // onProgress → step イベント・ctx.log → 記録
  {
    const events: BatchEvent[] = [];
    const exec = fakeExec([]);
    const wrapped: StepExecutors = { ...exec, reduce: async (i, _s, c) => { c.onProgress(0.5, '半分'); c.onProgress(7); c.log('メモ'); return i; } };
    await runBatch([item('a.png')], wfOf(['reduce']), wrapped, fakeSink(), opts(events));
    const sp = events.filter((e): e is Extract<BatchEvent, { type: 'step' }> => e.type === 'step' && e.step === 'reduce');
    check('ctx.onProgress は step イベントになる（0..1 に収める）', sp.some((e) => e.fraction === 0.5 && e.text === '半分') && sp.some((e) => e.fraction === 1));
    check('ctx.log は記録になる', events.some((e) => e.type === 'log' && e.line.text === 'メモ' && e.line.item === 'a.png'));
  }
  // onEvent が投げても止まらない
  {
    const r = await runBatch([item('a.png')], emptyWorkflow(), fakeExec([]), fakeSink(), { ...opts(), onEvent: () => { throw new Error('ui'); } });
    check('runner: onEvent の例外で実行を止めない', r.states[0].status === 'done');
  }
  // 枚の間でイベントループに返す
  {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    await runBatch(Array.from({ length: 20 }, (_, i) => item(`i${i}.png`)), emptyWorkflow(), fakeExec([]), fakeSink(), opts());
    clearInterval(timer);
    check('runner: 枚の間でイベントループに返す（タイマーが回る）', ticks > 0, `ticks=${ticks}`);
  }
  // 絵を持ち続けない
  {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const refs: WeakRef<RGBAImage>[] = [];
    const exec = fakeExec([]);
    const mk = (): RGBAImage => { const i: RGBAImage = { data: new Uint8ClampedArray(1_000_000), width: 500, height: 500 }; refs.push(new WeakRef(i)); return i; };
    const wrapped: StepExecutors = {
      ...exec,
      decode: async () => mk(),
      restore: async () => mk(), // 新しい絵を返す（入力は手放されるはず）
      reduce: async () => mk(),
    };
    const states: ItemState[] = [];
    const r = await runBatch(Array.from({ length: 30 }, (_, i) => item(`m${i}.png`)), wfOf(['restore', 'reduce'], { png: true }), wrapped, fakeSink(), opts([], { }));
    states.push(...r.states);
    await new Promise((res) => setTimeout(res, 10));
    gc();
    await new Promise((res) => setTimeout(res, 10));
    gc();
    const alive = refs.filter((w) => w.deref() !== undefined).length;
    check('runner: 終わった 1 枚の絵を持ち続けない（90 枚の絵のうち生き残り 0）', refs.length === 90 && alive === 0 && states.length === 30, `alive=${alive}/${refs.length}`);
  }
  // 500 枚
  {
    const exec = fakeExec([]);
    const items = Array.from({ length: 500 }, (_, i) => item(`f${i % 7}/n${i}.png`));
    let peak = 0;
    const wrapped: StepExecutors = { ...exec, decode: async () => { peak = Math.max(peak, process.memoryUsage().arrayBuffers); return { data: new Uint8ClampedArray(2_000_000), width: 700, height: 700 }; } };
    const r = await runBatch(items, wfOf(['reduce']), wrapped, fakeSink(), opts());
    check('runner: 500 枚を流せる・全部 done', r.summary.total === 500 && r.summary.done === 500 && r.summary.files === 500);
    check('runner: 500 枚（各 2 MB）でも ArrayBuffer が 300 MB を超えない', peak < 300 * 1024 * 1024, `peak=${Math.round(peak / 1e6)} MB`);
  }
}

// ---- レビュー後の追加 ---------------------------------------------------------------------------
const reduceOf = (w: Workflow) => w.steps.find((s) => s.kind === 'reduce') as Extract<BatchStep, { kind: 'reduce' }>;
function testReview() {
  // 4: palette
  const pal = (p: unknown) => reduceOf(normalizeWorkflow({ ...emptyWorkflow(), steps: [{ ...STEP_DEFAULTS.reduce, palette: p, enabled: true }] as unknown as BatchStep[] })).palette;
  check('palette: 不正な色だけ捨てて残りを使う', same(pal(['#fff', 'zzz', '#000000', 5, null]), ['#ffffff', '#000000']));
  check('palette: 残りが 2 色未満なら null', pal(['#fff', 'zzz']) === null && pal(['bad', 'worse']) === null && pal([]) === null);
  check('palette: 257 色は null', pal(Array.from({ length: 257 }, () => '#123456')) === null);
  // 敵意のある入力
  const P = (s: string) => { try { return parseWorkflow(new TextEncoder().encode(s)); } catch (e) { return e; } };
  const proto = P('{"format":"assetmaker-workflow","version":1,"__proto__":{"x":1},"steps":[{"kind":"reduce","__proto__":{"enabled":true},"colors":9,"palette":["#fff","#000"]}],"outputs":{"__proto__":{"png":false}}}') as Workflow;
  check('parse: __proto__ で汚れない（enabled・outputs・Object.prototype）', proto.format === 'assetmaker-workflow' && !reduceOf(proto).enabled && proto.outputs.png === true && ({} as Record<string, unknown>).x === undefined && ({} as Record<string, unknown>).enabled === undefined);
  const nul = P('{"format":"assetmaker-workflow","version":1,"steps":[null,1,"x",[],{"kind":"restore","scale":1e999,"enabled":true},{"kind":"reduce","colors":1e999}],"outputs":null,"name":null}') as Workflow;
  check('parse: null・数・文字・配列の要素は捨てる・1e999（Infinity）は既定・outputs null は既定', nul.steps.length === 6 && (nul.steps[0] as { scale: number }).scale === 2 && reduceOf(nul).colors === 32 && nul.outputs.png && nul.name === '新しい手順', String((nul as Workflow).steps?.[0]?.kind));
  const big = P('{"format":"assetmaker-workflow","version":1,"steps":[' + Array(100000).fill('{}').join(',') + ']}') as Workflow;
  check('parse: 巨大な steps の配列でも 6 つに収まる', big.steps.length === 6);
  const bigPal = P('{"format":"assetmaker-workflow","version":1,"steps":[{"kind":"reduce","palette":[' + Array(50000).fill('"#fff"').join(',') + ']}]}') as Workflow;
  check('parse: 巨大なパレットは null', reduceOf(bigPal).palette === null);
  check('parse: 深い入れ子・1 MB 超でも WorkflowParseError', P('['.repeat(200000) + ']'.repeat(200000)) instanceof WorkflowParseError && P('{"a":"' + 'x'.repeat(1_100_000) + '"}') instanceof WorkflowParseError);
  // vectorize の検証
  const vo = (o: unknown) => (normalizeWorkflow({ ...emptyWorkflow(), steps: [{ kind: 'vectorize', enabled: true, options: o }] as unknown as BatchStep[] }).steps.find((s) => s.kind === 'vectorize') as Extract<BatchStep, { kind: 'vectorize' }>).options;
  const ok = vo({ lineArt: { maxLightness: 0.2, maxWidth: 3 }, quantizer: 'wu', protect: { skin: true, outline: 'yes' }, fixedPalette: [{ r: 1, g: 2, b: 3 }, { r: 4, g: 5, b: 6 }] });
  check('vectorize: lineArt・quantizer・protect・fixedPalette を検証して残す', same(ok.lineArt, { maxLightness: 0.2, maxWidth: 3 }) && ok.quantizer === 'wu' && same(ok.protect, { skin: true }) && ok.fixedPalette?.length === 2);
  const badO = vo({ lineArt: { maxLightness: 'zzz', maxWidth: -1 }, quantizer: 'bogus', protect: { outline: 'true' }, fixedPalette: [{ r: 1.5, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }], layering: '__proto__', colors: -3, speckle: 1e9 });
  check('vectorize: 不正な値は既定か範囲の端・鍵を作らない', same(badO.lineArt, { maxLightness: 'auto', maxWidth: 1 }) && !('quantizer' in badO) && !('protect' in badO) && !('fixedPalette' in badO) && badO.layering === 'stacked' && badO.colors === 0 && badO.speckle === 100);
  check('vectorize: kmeans・空の protect・無い lineArt は鍵を作らない', (() => { const o = vo({ quantizer: 'kmeans', protect: {} }); return !('quantizer' in o) && !('protect' in o) && !('lineArt' in o); })());
  // 3: 名前
  check('outputPath: ドライブ名と禁止文字・制御文字は _', outputPath('C:/x/y.png', '-o', 'png') === 'C_/x/y-o.png' && outputPath('a:b*c?"d<e>f|g.png', '', 'png') === 'a_b_c__d_e_f_g.png' && outputPath('a\u0000b\u001f.png', '', 'png') === 'a_b_.png');
  check('outputPath: 日本語・空白・括弧はそのまま・外へ出ない', outputPath('写真 (1)/あ い.png', '', 'svg') === '写真 (1)/あ い.svg' && outputPath('../../x.png', '', 'png') === 'x.png' && outputPath('/etc/x.png', '', 'png') === 'etc/x.png');
  check('outputPath: suffix に混ざった禁止文字も _', outputPath('a.png', '-a:b', 'png') === 'a-a_b.png');
  const used = new Set<string>();
  const names = ['png', 'svg'].flatMap((e) => ['x.png', 'x.jpg', 'X.webp'].map((p) => uniquePath(used, outputPath(p, '', e))));
  check('outputPath: x.png と x.jpg と X.webp は拡張子ごとに (2)(3) がそろう', same(names, ['x.png', 'x (2).png', 'X (3).png', 'x.svg', 'x (2).svg', 'X (3).svg']), names.join('|'));
}

/** やり直しと書き込み中の中止（偽の保存先が中身も持つ）。 */
async function testRetryAndWrite() {
  const exts = (ps: string[]) => ps.map((p) => p.slice(p.lastIndexOf('.') + 1)).sort().join();
  // 1: PNG は書けたが SVG で失敗 → やり直し
  {
    let failSvg = true;
    const base = fakeExec([]);
    const exec: StepExecutors = { ...base, toSvg: (v, p) => { if (failSvg) throw new BatchError('engine_failed', 'svg だめ'); return base.toSvg(v, p); } };
    const sink = createZipSink();
    const items = [item('a.png'), item('b.png')];
    const wf = wfOf(['vectorize'], { png: true, svg: true, psd: true });
    const r1 = await runBatch(items, wf, exec, sink, opts());
    check('やり直し前: 両方 failed・PNG だけ書けている', r1.states.every((s) => s.status === 'failed' && s.outputs.map((o) => o.path).join() === s.outputs[0].path && s.outputs.length === 1) && sink.count === 2);
    failSvg = false;
    const r2 = await runBatch(items, wf, exec, sink, { ...opts(), previous: r1.states, which: 'failed' });
    const a = r2.states[0];
    check('やり直し: 前の回の PNG を引き継ぎ、足りない SVG・PSD だけ書く（二重なし）', a.status === 'done' && a.outputs.map((o) => o.path).join() === 'a.png,a.svg,a.psd', a.outputs.map((o) => o.path).join());
    const zip = sink.finish();
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const entries = dv.getUint16(zip.length - 22 + 10, true);
    const all = r2.states.flatMap((s) => s.outputs);
    check('やり直し: ZIP の中身・outputs・summary.files が一致（孤児なし）', entries === 6 && all.length === 6 && r2.summary.files === 6 && sink.count === 6 && exts(all.map((o) => o.path)) === 'png,png,psd,psd,svg,svg', `zip=${entries} outputs=${all.length} files=${r2.summary.files}`);
    check('やり直し: summary.bytes は引き継いだ分も含めて全行の outputs から数える', r2.summary.bytes === all.reduce((n, o) => n + o.bytes, 0) && r2.summary.bytes === sink.bytes);
    const r3 = await runBatch(items, wf, exec, sink, { ...opts(), previous: r2.states, which: 'failed' });
    check('やり直し: 何も走らない回は書かず行もそのまま', sink.count === 6 && r3.states[0] === r2.states[0]);
  }
  // 手順を変えてからのやり直し: 前の設定で書けた分を引き継がない（1 枚の中で設定が混ざらない）
  {
    let failSvg = true;
    const base = fakeExec([]);
    const exec: StepExecutors = { ...base, toSvg: (v, p) => { if (failSvg) throw new BatchError('engine_failed', 'svg だめ'); return base.toSvg(v, p); } };
    const sink = createZipSink();
    const wf = wfOf(['reduce', 'vectorize'], { png: true, svg: true });
    const wf2 = { ...wf, steps: wf.steps.map((s) => (s.kind === 'reduce' ? { ...s, colors: 8 } : s)) };
    check('outputSig: 色数・末尾の文字で変わる・名前と切ってある手順では変わらない', outputSig(wf) !== outputSig(wf2) && outputSig(wf) !== outputSig({ ...wf, outputs: { ...wf.outputs, suffix: '-x' } })
      && outputSig(wf) === outputSig({ ...wf, name: '別', steps: wf.steps.map((s) => (s.kind === 'restore' ? { ...s, scale: 4 } : s)) }));
    const r1 = await runBatch([item('a.png'), item('b.png')], wf, exec, sink, opts());
    failSvg = false;
    const kept: ItemState = { ...r1.states[1], status: 'done' };
    const prev = forgetOutputs([r1.states[0], kept], 'failed');
    check('forgetOutputs: やり直す行だけ忘れる', r1.states[0].outputs.length === 1 && prev[0].outputs.length === 0 && prev[1] === kept);
    const r2 = await runBatch([item('a.png'), item('b.png')], wf2, exec, sink, { ...opts(), previous: prev, which: 'failed' });
    check('手順を変えたやり直し: PNG も書き直す（別名）', r2.states[0].outputs.map((o) => o.path).join() === 'a (2).png,a.svg', r2.states[0].outputs.map((o) => o.path).join());
  }
  // 中止された行でも同じ
  {
    const ac = new AbortController();
    const base = fakeExec([]);
    const exec: StepExecutors = { ...base, vectorize: async (i, s, c) => { if (!ac.signal.aborted) { ac.abort(); throw abortError(); } return base.vectorize(i, s, c); } };
    const sink = createZipSink();
    const wf = wfOf(['vectorize'], { png: true, svg: true });
    const r1 = await runBatch([item('a.png'), item('b.png')], wf, exec, sink, { ...opts(), signal: ac.signal });
    check('中止の行: PNG は書けている', r1.states[0].status === 'cancelled' && r1.states[0].outputs.length === 1 && r1.states[1].status === 'waiting');
    const r2 = await runBatch([item('a.png'), item('b.png')], wf, exec, sink, { ...opts(), previous: r1.states, which: 'failed' });
    check('中止の行のやり直し: 引き継いで SVG だけ足す・b は触らない', r2.states[0].status === 'done' && r2.states[0].outputs.map((o) => o.path).join() === 'a.png,a.svg' && r2.states[1].status === 'waiting' && sink.count === 2 && r2.summary.files === 2);
    const r3 = await runBatch([item('a.png'), item('b.png')], wf, exec, sink, { ...opts(), previous: r2.states, which: 'waiting' });
    check('waiting のやり直し後: 合計 4 ファイル', r3.states.every((s) => s.status === 'done') && sink.count === 4 && r3.summary.files === 4);
  }
  // 2: 書き込み中の中止
  {
    const ac = new AbortController();
    const sink: BatchSink = { bytes: 0, write: async () => { ac.abort(); throw new Error('stream closed'); } };
    const r = await runBatch([item('a.png'), item('b.png')], emptyWorkflow(), fakeExec([]), sink, { ...opts(), signal: ac.signal });
    check('書き込み中の中止は cancelled（write_failed にしない）・残りは waiting', r.states[0].status === 'cancelled' && r.states[0].code === undefined && r.states[1].status === 'waiting' && r.summary.cancelled === 1);
    const sink2: BatchSink = { bytes: 0, write: async () => { throw new Error('disk'); } };
    const r2 = await runBatch([item('a.png')], emptyWorkflow(), fakeExec([]), sink2, opts());
    check('中止でなければ write_failed のまま', r2.states[0].code === 'write_failed');
  }
  // ZIP のちょうど上限・1 バイト超え
  {
    const z = createZipSink(10);
    await z.write('a', new Uint8Array(10));
    check('zipSink: ちょうど上限は通る', z.bytes === 10 && z.count === 1);
    let code = '';
    try { await z.write('b', new Uint8Array(1)); } catch (e) { code = (e as BatchError).code; }
    check('zipSink: 1 バイト超えは zip_full で何も足さない', code === 'zip_full' && z.bytes === 10 && z.count === 1);
    const z2 = createZipSink(10);
    let c2 = '';
    try { await z2.write('a', new Uint8Array(11)); } catch (e) { c2 = (e as BatchError).code; }
    check('zipSink: 1 つで上限超えは最初から zip_full', c2 === 'zip_full' && z2.count === 0);
    const z3 = createZipSink(10);
    await z3.write('a', new Uint8Array(0));
    await z3.write('b', new Uint8Array(10));
    check('zipSink: 空のファイルも通る', z3.count === 2 && z3.bytes === 10);
  }
}

testWorkflow();
testLibrary();
testFilesLogSink();
await testSink();
await testRunner();
await testRetryAndWrite();
testReview();

if (failures > 0) { console.log(`\n${failures} 件失敗`); process.exit(1); }
console.log('\nすべて通りました');
