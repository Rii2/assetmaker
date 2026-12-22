// 09 一括の画面の、DOM に依らない部分と、フォルダへ書く保存先（偽のフォルダで）の試験。
import { COLLECT_MAX_FILES, createFolderSink, filesFromList } from '../src/batch/fs.ts';
import type { DirHandleLike, FileHandleLike } from '../src/batch/fs.ts';
import {
  addItems, addToastText, nb, defaultPrefs, deriveSummary, etaText, exampleOutName, fileNameOf, finishedCount, finishToastText, hasUnsavedZip, listHeadText, OPEN_LABEL, openTargets, openTitle, parsePrefs, progressLine,
  rowView, runButtonText, runDisabledReason, sanitizeSuffixInput, serializePrefs, tabBadgeText, workflowSig, zipFileName,
} from '../src/batch/ui-model.ts';
import type { PickedFile } from '../src/batch/ui-model.ts';
import { BatchError } from '../src/batch/types.ts';
import type { ItemState } from '../src/batch/types.ts';
import { shouldRun } from '../src/batch/runner.ts';
import { cleanPath, outputPath } from '../src/batch/files.ts';
import { needsAi, normalizeWorkflow, validateWorkflow, BUILTIN_WORKFLOWS } from '../src/batch/workflow.ts';

let fails = 0;
const check = (name: string, ok: boolean, extra = ''): void => {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${extra}`}`);
};

// ---- 一覧に足す ----
const pf = (path: string, bytes = 10): PickedFile => ({ path, name: path.split('/').pop() as string, bytes, read: async () => new Uint8Array(bytes) });
let seq = 0;
const nid = () => `i${++seq}`;
{
  const r = addItems([], [pf('a.png'), pf('b.JPG'), pf('c.txt'), pf('d.webp'), pf('e.psd')], nid);
  check('対応する拡張子だけ足す', r.items.length === 4 && r.unsupported === 1);
  const r2 = addItems(r.items, [pf('a.png'), pf('a.png', 11), pf('sub/a.png')], nid);
  check('同じ相対パスと大きさは足さない・違えば足す', r2.duplicate === 1 && r2.added.length === 2);
  const many = Array.from({ length: 510 }, (_, i) => pf(`f${i}.png`, i + 1));
  const r3 = addItems([], many, nid);
  check('500 枚で止まる', r3.items.length === 500 && r3.over === 10);
  check('元の配列は書き換えない', r2.items !== r.items && r.items.length === 4);
  check('toast の文', addToastText({ unsupported: 3, duplicate: 0, over: 0 }) === '3 つは対応していない形式なので省きました');
  check('言うことが無ければ null', addToastText({ unsupported: 0, duplicate: 0, over: 0 }) === null);
  check('見出し', listHeadText(1234, 2048, (n) => `${n / 1024} KB`) === '1,234 枚・2 KB');
}

// ---- 行・進み具合 ----
const st = (status: ItemState['status'], over: Partial<ItemState> = {}): ItemState => ({ id: 'x', status, step: null, message: '', outputs: [], ms: 0, ...over });
{
  const v = rowView(st('running', { step: 'restore' }), { step: 'restore', fraction: 0.4 });
  check('処理中は工程名と割合', v.running === '復元 40%' && v.percent === 40);
  const w = rowView(undefined, null);
  check('状態が無ければ待ち', w.status === 'waiting' && w.percent === null && w.detail === '');
  const f = rowView(st('failed', { message: 'AI サーバに繋がりません' }), null);
  check('失敗は理由を出す', f.detail === 'AI サーバに繋がりません');
  check('残り時間は 1 枚終わるまで出ない', etaText(5000, 0, 10) === '');
  check('残り 秒', etaText(10_000, 1, 4) === '残り 約 30 秒');
  check('残り 分', etaText(60_000, 1, 3) === '残り 約 2 分');
  check('終わったら出ない', etaText(60_000, 3, 3) === '');
  check('進み行', progressLine(3, 12, 'a.png', '復元 40%') === '3 / 12　a.png　復元 40%');
  check('タブの印', tabBadgeText(2, 3) === '2/3');
  check('終わった数', finishedCount([st('done'), st('failed'), st('waiting'), st('running'), undefined, st('cancelled')]) === 3);
  const sum = deriveSummary([st('done', { outputs: [{ path: 'a.png', bytes: 5 }] }), st('failed'), st('waiting'), undefined], 1000);
  check('合計', sum.total === 4 && sum.done === 1 && sum.failed === 1 && sum.waiting === 2 && sum.files === 1 && sum.bytes === 5);
  check('終わりの toast', finishToastText({ ...sum, done: 10, failed: 1, skipped: 0 }).includes('10 枚完了') && finishToastText({ ...sum, done: 10, failed: 1, skipped: 0 }).includes('失敗 1'));
}

// ---- 末尾の文字・ボタン ----
{
  check('使えない文字は入らない', sanitizeSuffixInput('-o/u\\t:*?"<>|') === '-out');
  check('40 字まで', sanitizeSuffixInput('a'.repeat(60)).length === 40);
  check('例', exampleOutName('-out') === 'a-out.png');
  const wf = BUILTIN_WORKFLOWS[0];
  const wfNoOut = { ...wf, outputs: { ...wf.outputs, png: false, svg: false, psd: false } };
  check('ボタンの文', runButtonText(12) === '12 枚を処理する' && runButtonText(0) === '処理する');
  check('画像が無い理由', runDisabledReason({ items: 0, wf, ai: true, dest: 'zip', folderChosen: false }) === '画像がありません');
  check('保存先の理由', runDisabledReason({ items: 1, wf, ai: true, dest: 'folder', folderChosen: false }) === '保存先を選びます');
  check('直す所の理由', runDisabledReason({ items: 1, wf: wfNoOut, ai: true, dest: 'zip', folderChosen: false }) === '手順に直す所があります');
  const okWf = BUILTIN_WORKFLOWS.find((w) => w.outputs.png && !w.steps.some((s) => s.enabled && (s.kind === 'restore' || (s.kind === 'cutout' && s.method === 'ai'))));
  check('通る手順（組み込みの「32 色にそろえる」）が見つかる', okWf?.name === '32 色にそろえる', okWf?.name);
  check('通る手順は理由なし', okWf !== undefined && runDisabledReason({ items: 1, wf: okWf, ai: true, dest: 'zip', folderChosen: false }) === null);
  check('ZIP 名', /^batch-\d{8}-\d{4}\.zip$/.test(zipFileName(new Date(2026, 11, 19, 7, 5))), zipFileName(new Date(2026, 11, 19, 7, 5)));
}

// ---- 覚える設定 ----
{
  const d = defaultPrefs();
  check('既定の末尾は -out', d.workflow.outputs.suffix === '-out' && d.dest === 'zip');
  const back = parsePrefs(serializePrefs({ ...d, dest: 'folder', presetId: 'builtin:1' }));
  check('往復', back.dest === 'folder' && back.presetId === 'builtin:1' && workflowSig(back.workflow) === workflowSig(d.workflow));
  check('壊れた中身は既定', parsePrefs('{oops').dest === 'zip' && parsePrefs(null).workflow.outputs.suffix === '-out');
  check('名前は印に入らない', workflowSig({ ...d.workflow, name: 'x' }) === workflowSig(d.workflow));
}

// ---- 数字と単位は改行しない ----
{
  const t = nb('3 枚中 2 枚が完了・省いた 1（6 ファイル・3.4 MB・1 分 15 秒）');
  check('数字に接する空白は NBSP・それ以外の空白は残らない', t === '3\u00a0枚中\u00a02\u00a0枚が完了・省いた\u00a01（6\u00a0ファイル・3.4\u00a0MB・1\u00a0分\u00a015\u00a0秒）' && !/ /.test(t), t);
  check('数字の無い空白はそのまま', nb('a b') === 'a b');
}

// ---- AI の要不要（実行役の動きと点検を合わせる） ----
{
  const mk = (restore: Record<string, unknown>, cutout: Record<string, unknown>) => {
    const w = structuredClone(BUILTIN_WORKFLOWS[2]);
    w.steps = w.steps.map((x) => (x.kind === 'restore' ? { ...x, ...restore } : x.kind === 'cutout' ? { ...x, ...cutout } : x.kind === 'reduce' ? { ...x, enabled: false } : x)) as typeof w.steps;
    return normalizeWorkflow(w);
  };
  const pixel = mk({ enabled: true, mode: 'pixel', scale: 4 }, {});
  check('ドット絵の復元だけなら AI は要らない（点検に needs_ai が出ない）', !needsAi(pixel) && !validateWorkflow(pixel, { ai: false }).some((i) => i.code === 'needs_ai'));
  check('ドット絵 1 工程は AI なしで実行できる', runDisabledReason({ items: 1, wf: pixel, ai: false, dest: 'zip', folderChosen: false }) === null);
  const illust = mk({ enabled: true, mode: 'illustration', scale: 2 }, {});
  check('イラストの復元は AI が要る', needsAi(illust) && validateWorkflow(illust, { ai: false }).some((i) => i.code === 'needs_ai'));
  const border = mk({ enabled: false }, { enabled: true, method: 'border' });
  check('背景の「縁の色」は AI が要らない', !needsAi(border) && runDisabledReason({ items: 1, wf: border, ai: false, dest: 'zip', folderChosen: false }) === null);
  const ai = mk({ enabled: false }, { enabled: true, method: 'ai' });
  check('背景の AI は AI が要る・理由は「AI サーバが要ります」', needsAi(ai) && runDisabledReason({ items: 1, wf: ai, ai: false, dest: 'zip', folderChosen: false }) === 'AI サーバが要ります');
}

// ---- Windows で使えない名前 ----
{
  check('予約名は頭に _（拡張子つきも・大文字小文字を問わない）', cleanPath('CON.png') === '_CON.png' && cleanPath('nul') === '_nul' && cleanPath('a/Com1.txt') === 'a/_Com1.txt' && cleanPath('LPT9.x.png') === '_LPT9.x.png', [cleanPath('CON.png'), cleanPath('nul'), cleanPath('a/Com1.txt')].join());
  check('予約名に見えても違う名前はそのまま', cleanPath('console.png') === 'console.png' && cleanPath('com10.png') === 'com10.png');
  check('末尾の「.」と空白は落とす', cleanPath('a. ') === 'a' && cleanPath('x/y.. /z.png') === 'x/y/z.png', cleanPath('x/y.. /z.png'));
  check('落とすと空なら _', cleanPath('...') === '_' && cleanPath('a/ /b') === 'a/_/b', cleanPath('a/ /b'));
  const long = `${'あ'.repeat(300)}.png`;
  const c = cleanPath(long);
  check('1 つの名前は 200 文字まで・拡張子は残す', c.length === 200 && c.endsWith('.png'), String(c.length));
  check('フォルダ名も 200 文字まで', cleanPath(`${'d'.repeat(250)}/a.png`).split('/')[0].length === 200);
  check('出力名にも効く', outputPath('CON.png', '-out', 'png') === '_CON-out.png', outputPath('CON.png', '-out', 'png'));
}

// ---- 偽のフォルダ ----
class NotFound extends Error { override name = 'NotFoundError'; }
class Mismatch extends Error { override name = 'TypeMismatchError'; }
interface FakeDir extends DirHandleLike { files: Map<string, Uint8Array>; dirs: Map<string, FakeDir> }
function fakeDir(name: string, o: { failWrite?: boolean } = {}): FakeDir {
  const files = new Map<string, Uint8Array>();
  const dirs = new Map<string, FakeDir>();
  return {
    name, files, dirs,
    async getDirectoryHandle(n, opts) {
      let d = dirs.get(n);
      if (!d) { if (!opts?.create) throw new NotFound(n); d = fakeDir(n, o); dirs.set(n, d); }
      return d;
    },
    async getFileHandle(n, opts): Promise<FileHandleLike> {
      if (dirs.has(n)) throw new Mismatch(n);
      if (!files.has(n)) { if (!opts?.create) throw new NotFound(n); files.set(n, new Uint8Array(0)); }
      return {
        async getFile() { const d = files.get(n)!; return { size: d.length, arrayBuffer: async () => d.slice().buffer as ArrayBuffer }; },
        async createWritable() {
          let buf: Uint8Array = new Uint8Array(0);
          return {
            async write(d: Uint8Array) { if (o.failWrite) throw new Error('disk full'); buf = d; },
            async close() { files.set(n, buf); },
          };
        },
      };
    },
  };
}
{
  const root = fakeDir('out');
  root.files.set('a-out.png', new Uint8Array([9, 9, 9]));
  const sink = createFolderSink(root);
  const p1 = await sink.write('a-out.png', new Uint8Array([1]));
  const p2 = await sink.write('a-out.png', new Uint8Array([2]));
  check('前からある物は上書きしない', root.files.get('a-out.png')!.length === 3 && p1 === 'a-out (2).png', p1);
  check('今回の同名も別名', p2 === 'a-out (3).png' && root.files.get('a-out (3).png')![0] === 2, p2);
  const p3 = await sink.write('set/sub/b.svg', new Uint8Array([7, 7]));
  check('下のフォルダを作って書く', p3 === 'set/sub/b.svg' && root.dirs.get('set')!.dirs.get('sub')!.files.get('b.svg')!.length === 2);
  check('数と大きさ', sink.count === 3 && sink.bytes === 4 && sink.folderName === 'out', `${sink.count} ${sink.bytes}`);
  root.dirs.get('set')!.dirs.get('sub')!.files.set('c.png', new Uint8Array([1]));
  const p4 = await createFolderSink(root).write('set/sub/c.png', new Uint8Array([2]));
  check('別の保存先でも下のフォルダの既存を守る', p4 === 'set/sub/c (2).png' && root.dirs.get('set')!.dirs.get('sub')!.files.get('c.png')![0] === 1, p4);
  const dirTaken = fakeDir('r2');
  await dirTaken.getDirectoryHandle('x.png', { create: true });
  const p5 = await createFolderSink(dirTaken).write('x.png', new Uint8Array([1]));
  check('同じ名前のフォルダがあれば避ける', p5 === 'x (2).png', p5);
  const bad = createFolderSink(fakeDir('bad', { failWrite: true }));
  let code = '';
  try { await bad.write('z.png', new Uint8Array([1])); } catch (e) { code = e instanceof BatchError ? e.code : 'other'; }
  check('書けなければ write_failed', code === 'write_failed', code);

  // 書けずに残った 0 バイトの名前は、やり直しで使う（「(2)」にしない）
  const once = { failWrite: true };
  const r3 = fakeDir('retry', once);
  const s3 = createFolderSink(r3);
  await s3.write('d/a.png', new Uint8Array([1])).catch(() => {});
  const left = r3.dirs.get('d')!.files.get('a.png')?.length;
  once.failWrite = false;
  const again = await s3.write('d/a.png', new Uint8Array([5, 6]));
  check('書けなかった名前にやり直しで書く・空のファイルを残さない', left === 0 && again === 'd/a.png' && r3.dirs.get('d')!.files.size === 1 && r3.dirs.get('d')!.files.get('a.png')!.length === 2 && s3.count === 1, `${again}`);
  check('書けた後の同名は今までどおり別名', (await s3.write('d/a.png', new Uint8Array([7]))) === 'd/a (2).png');
  once.failWrite = true;
  await s3.write('b.png', new Uint8Array([1])).catch(() => {});
  once.failWrite = false;
  r3.files.set('b.png', new Uint8Array([9, 9, 9]));
  check('その間にほかで中身が入った物は触らない', (await s3.write('b.png', new Uint8Array([1]))) === 'b (2).png' && r3.files.get('b.png')!.length === 3);
}

// ---- 結果を読み直して、ほかの画面で開く ----
{
  const root = fakeDir('out');
  const sink = createFolderSink(root);
  const p = await sink.write('set/a-out.png', new Uint8Array([1, 2, 3]));
  const p2 = await sink.write('set/a-out.png', new Uint8Array([4]));
  check('read: 書いた物を実際の path で読む（下のフォルダ・(2) も）', [...await sink.read!(p)].join() === '1,2,3' && [...await sink.read!(p2)].join() === '4' && p2 === 'set/a-out (2).png');
  const why = async (path: string): Promise<string> => { try { await sink.read!(path); return ''; } catch (e) { return e instanceof BatchError ? `${e.code}:${e.message}` : String(e); } };
  root.dirs.get('set')!.files.delete('a-out.png');
  check('read: ファイルが消されていたら read_failed', (await why(p)).startsWith('read_failed:ファイルが見つかりません'), await why(p));
  root.dirs.delete('set');
  check('read: フォルダごと消されていても read_failed・作り直さない', (await why(p2)).startsWith('read_failed:ファイルが見つかりません') && !root.dirs.has('set'), await why(p2));

  const out = (...paths: string[]) => paths.map((path) => ({ path, bytes: 1 }));
  const t = (s: ItemState | undefined) => openTargets(s).map((x) => `${x.kind}:${x.path}`).join();
  check('openTargets: 完了した行の PNG と PSD（SVG は無し）', t(st('done', { outputs: out('d/a.png', 'd/a.svg', 'd/a.PSD') })) === 'image:d/a.png,layers:d/a.PSD');
  check('openTargets: 完了でない・出力なし・SVG だけは無し', ['failed', 'running', 'waiting', 'cancelled', 'skipped'].every((k) => t(st(k as ItemState['status'], { outputs: out('a.png') })) === '') && t(undefined) === '' && t(st('done')) === '' && t(st('done', { outputs: out('a.svg') })) === '');
  check('openTargets: 同じ種類が 2 つなら後の物', t(st('done', { outputs: out('a.png', 'a (2).png') })) === 'image:a (2).png');
  check('ボタンの文字・説明・開くファイルの名前', OPEN_LABEL.image === '開く' && OPEN_LABEL.layers === 'レイヤーで開く' && openTitle({ kind: 'layers', path: 'd/a.psd' }) === 'd/a.psd をレイヤーとして開く' && fileNameOf('d/e/a.png') === 'a.png' && fileNameOf('a.png') === 'a.png');
}

// ---- フォルダに画像以外がたくさんある・上限 ----
{
  const f = (name: string) => ({ name, size: 1 }) as unknown as File;
  const many = [...Array.from({ length: COLLECT_MAX_FILES + 10 }, (_, i) => f(`${i}.clip`)), ...Array.from({ length: 10 }, (_, i) => f(`p${i}.png`))];
  const got = filesFromList(many);
  const r = addItems([], got, (() => { let n = 0; return () => `x${n++}`; })());
  check('対応していない物が 5,000 を超えても、後ろの画像が入る', r.added.length === 10 && !got.truncated, `${r.added.length}`);
  const over = filesFromList(Array.from({ length: COLLECT_MAX_FILES + 1 }, (_, i) => f(`${i}.png`)));
  check('画像が上限を超えたら止めて印を付ける・ちょうどなら付けない', over.length === COLLECT_MAX_FILES && over.truncated === true && !filesFromList(Array.from({ length: COLLECT_MAX_FILES }, (_, i) => f(`${i}.png`))).truncated);
  check('止めた時は知らせる', /途中まで/.test(addToastText({ unsupported: 0, duplicate: 0, over: 0, truncated: true }) ?? ''));
}

// ---- 保存していない ZIP・残り時間 ----
{
  check('hasUnsavedZip: ZIP に物があって未保存のときだけ', hasUnsavedZip({ sinkDest: 'zip', count: 1, saved: false }) && !hasUnsavedZip({ sinkDest: 'zip', count: 1, saved: true }) && !hasUnsavedZip({ sinkDest: 'zip', count: 0, saved: false }) && !hasUnsavedZip({ sinkDest: 'folder', count: 3, saved: false }));
  const st = (status: string) => ({ status }) as ItemState;
  const rows = [...Array.from({ length: 90 }, () => st('done')), st('failed'), ...Array.from({ length: 9 }, () => st('waiting'))];
  const todo = rows.filter((s) => shouldRun('waiting', s)).length;
  check('shouldRun: 続きは待ちだけ・やり直しは失敗と中止だけ', todo === 9 && rows.filter((s) => shouldRun('failed', s)).length === 1 && shouldRun('waiting', undefined) && shouldRun('all', rows[0]));
  check('残り時間: この回の 1 枚目が終わるまで出さない・この回の分だけで数える', etaText(60_000, 0, todo) === '' && etaText(60_000, 1, todo) === '残り 約 8 分', etaText(60_000, 1, todo));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
if (fails) process.exit(1);
