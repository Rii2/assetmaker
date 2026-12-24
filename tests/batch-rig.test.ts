// 09 一括の「キャラクター」: 計画・動きの選び方・保存先（フォルダと ZIP）・実行・途中からの続き・まとめ。
// 書き出しの中身は本物（runGame・runExport・.amchar）、保存先のフォルダは記憶の中の偽物で確かめる。
import { decodePng, encodePng, streamDeflate, streamInflate } from '../src/rig/png-browser.ts';
import { readFileSync } from 'node:fs';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { animationsFor, PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { runGame } from '../src/rig/export/game.ts';
import { runExport } from '../src/rig/export/run.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { solve } from '../src/rig/skeleton.ts';
import { applySkin } from '../src/rig/character.ts';
import { motionFits } from '../src/rig/family.ts';
import type { MotionSound, PngCodec, RigAnimation, RigReply, RigRequest, RigTemplate } from '../src/rig/types.ts';
import type { DirHandleLike, FileHandleLike } from '../src/batch/fs.ts';
import type { BatchItem, LogLine } from '../src/batch/types.ts';
import { BatchError } from '../src/batch/types.ts';
import {
  addCharacters, MOTION_NAMES, parseRigSettings, pickMotions, planUnits, RIG_BATCH_DEFAULT, RIG_BATCH_KINDS, rigDisabledReason, rigSummaryText, summarizeUnits, summaryCsv, unitJob, unitSettings,
} from '../src/batch/rig-model.ts';
import type { RigBatchSettings, RigUnitState } from '../src/batch/rig-model.ts';
import { createUnitFolder, createUnitZip, MARK_NAME } from '../src/batch/rig-sink.ts';
import { runRigBatch } from '../src/batch/rig-runner.ts';
import type { RigPort } from '../src/batch/rig-runner.ts';
import { createRigPort, templateOf } from '../src/batch/rig-port.ts';
import { createRigHandler } from '../src/rig/handler.ts';
import { buildTemplatePsd } from '../src/rig/psd-out.ts';
import { errorText } from '../src/rig/panel-model.ts';
import { unzip } from '../src/util/unzip.ts';

let passes = 0, fails = 0;
const check = (name: string, ok: boolean, detail = ''): void => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---- 偽のフォルダ -------------------------------------------------------------------------------
class DomErr extends Error { constructor(name: string) { super(name); this.name = name; } }
interface MemDir extends DirHandleLike { files: Map<string, Uint8Array>; dirs: Map<string, MemDir>; list(prefix?: string): string[] }
/** failAt = この数だけ書いたら、その後は書けなくする。 */
function memDir(name: string, ctl: { left: number } = { left: Infinity }): MemDir {
  const files = new Map<string, Uint8Array>(), dirs = new Map<string, MemDir>();
  const d: MemDir = {
    name, files, dirs,
    list: (p = '') => [...[...files.keys()].map((f) => p + f), ...[...dirs].flatMap(([n, x]) => x.list(`${p}${n}/`))].sort(),
    async getDirectoryHandle(n, o) {
      if (files.has(n)) throw new DomErr('TypeMismatchError');
      if (!dirs.has(n)) { if (!o?.create) throw new DomErr('NotFoundError'); dirs.set(n, memDir(n, ctl)); }
      return dirs.get(n)!;
    },
    async getFileHandle(n, o): Promise<FileHandleLike> {
      if (dirs.has(n)) throw new DomErr('TypeMismatchError');
      if (!files.has(n)) { if (!o?.create) throw new DomErr('NotFoundError'); files.set(n, new Uint8Array(0)); }
      return {
        name: n,
        getFile: async () => { const b = files.get(n)!; return { size: b.length, arrayBuffer: async () => b.slice().buffer as ArrayBuffer }; },
        createWritable: async () => { let buf = new Uint8Array(0); return { write: async (x) => { if (ctl.left-- <= 0) throw new Error('空きがありません'); buf = x.slice(); }, close: async () => { files.set(n, buf); } }; },
      };
    },
  };
  return d;
}

// ---- 本物の書き出しを、worker なしで ------------------------------------------------------------
const png: PngCodec = { encode: (i) => encodePng(i, streamDeflate), decode: (b) => decodePng(b, streamInflate) };
const rd = (f: string): string => readFileSync(new URL(`../src/rig/web/${f}`, import.meta.url), 'utf8');
const GAME = { player: rd('amrig-player.js'), partsPlayer: rd('amparts-player.js'), demo: rd('demo.html') };
const seen = { open: 0, export: 0 };
const port = (hook?: (n: number) => void): RigPort => ({
  async open(bytes, name) {
    seen.open++;
    if (/broken/.test(name)) throw new BatchError('bad_file', 'この .amchar は開けませんでした');
    const u = await unpackCharacter(bytes, png);
    return { character: u.character, template: templateOf(u.character, u.template), motions: u.motions, notes: [] };
  },
  async export(job, o, anims, signal, onProgress) {
    hook?.(++seen.export);
    if (signal.aborted) throw new BatchError('cancelled', '中止しました');
    onProgress(0.5, '描いています');
    const c = o.character, t = o.template;
    if (job.kind === 'package') return { files: [{ name: `${c.name}.amchar`, data: await packCharacter(c, t, png, anims) }], notes: [] };
    if (job.kind === 'web' || job.kind === 'dragonbones' || job.kind === 'parts') return { files: await runGame(job, c, t, anims, png, GAME), notes: [] };
    return { files: await runExport(job, c, t, anims, { bake: bakeFrames, solve, itemsBounds, render: renderFrame, applySkin }, png, {}), notes: [] };
  },
});

const front = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!, side = BUILTIN_TEMPLATES.find((t) => t.id === 'side-standard')!;
const own: RigAnimation = { ...PRESET_ANIMATIONS.find((a) => a.id === 'nod')!, id: 'own-1', name: 'はい', builtin: false };
const amA = await packCharacter({ ...buildMannequin(front), name: 'あかり' }, front, png, [own]);
const amB = await packCharacter({ ...buildMannequin(side), name: 'ゆい' }, side, png, []);
const item = (id: string, path: string, data: Uint8Array): BatchItem => ({ id, name: path.split('/').pop()!, path, bytes: data.length, read: async () => data.slice() });
const A = item('c1', 'chars/akari.amchar', amA), B = item('c2', 'chars/yui.v2.amchar', amB), X = item('c3', 'broken.amchar', new Uint8Array([1, 2, 3]));
/** どの向きにも無い動きの名前（プリセットが増えても、試験が変わらないように）。 */
const NOWHERE = 'どこにも無い動き';
const S = (p: Partial<RigBatchSettings> = {}): RigBatchSettings => ({ ...RIG_BATCH_DEFAULT, kinds: ['web', 'parts'], motions: ['待機', '歩き', '手を振る', NOWHERE], scale: 0.25, fps: 8, ...p });

// ---- 1. 計画と設定 ------------------------------------------------------------------------------
{
  const u = planUnits([A, B, X], S());
  check('計画: キャラクター × 種類・キャラクターごとに続く・名前の「.」はフォルダでは _', eq(u.map((x) => x.dir), ['chars/akari/web', 'chars/akari/parts', 'chars/yui_v2/web', 'chars/yui_v2/parts', 'broken/web', 'broken/parts']));
  check('計画: 同じ名前の .amchar と PSD はフォルダを分ける', eq(planUnits([A, item('c9', 'chars/akari.psd', amA)], S({ kinds: ['web'] })).map((x) => x.dir), ['chars/akari/web', 'chars/akari (2)/web']));
  const add = addCharacters([A], [{ path: 'chars/akari.amchar', name: 'akari.amchar', bytes: amA.length, read: A.read }, { path: 'x.png', name: 'x.png', bytes: 1, read: A.read }, { path: 'p.PSD', name: 'p.PSD', bytes: 2, read: A.read }], () => 'n');
  check('一覧: 同じ物とほかの形式は足さない', add.added === 1 && add.duplicate === 1 && add.unsupported === 1 && add.items.length === 2);
  check('設定: 壊れた記録でも既定・知らない値は落とす', eq(parseRigSettings('{', BUILTIN_TEMPLATES), { ...RIG_BATCH_DEFAULT }) && eq(parseRigSettings('{"kinds":["parts","zzz"],"scale":9,"motions":["歩き","?"],"skins":"current"}', BUILTIN_TEMPLATES), { ...RIG_BATCH_DEFAULT, kinds: ['parts'], motions: ['歩き'], skins: 'current' }));
  check('設定: 保存して読み直しても同じ', eq(parseRigSettings(JSON.stringify(S()), BUILTIN_TEMPLATES), S({ motions: ['待機', '歩き', '手を振る'] })));
  const m = pickMotions(S({ motions: ['待機', '歩き', NOWHERE] }), { view: 'side' }, side, [own]);
  check('動き: 向きが違っても同じ名前・無い名前は知らせる・違う向きの自分の動きは入れない', eq(m.anims.map((a) => a.id), ['side-idle', 'side-walk']) && eq(m.missing, [NOWHERE]));
  check('動き: 全部 = その向きの全部 + 自分の動き', pickMotions(S({ motions: null }), { view: 'front' }, front, [own]).anims.length === PRESET_ANIMATIONS.filter((a) => a.views.includes('front')).length + 1 && MOTION_NAMES.length === new Set(MOTION_NAMES).size);
  // 初めの一覧は、画面（10・11）と同じ物。斜めだけ、手を見せる動きが斜めの形になる。ほかの向きは、プリセットそのまま（数・並び・中身）
  const all = (t: RigTemplate): RigAnimation[] => pickMotions(S({ motions: null }), { view: t.view }, t, []).anims, quarters = BUILTIN_TEMPLATES.filter((t) => t.view === 'quarter');
  check('動き: 斜めの一覧は画面と同じ（「手を振る」も斜めの形）・名前の一覧は変わらない', quarters.length === 3 && quarters.every((t) => { const a = all(t), b = animationsFor(t.view, t.family); return a.length === b.length && a.every((x, i) => x === b[i]) && a.find((x) => x.name === '手を振る') !== PRESET_ANIMATIONS.find((x) => x.name === '手を振る'); }) && eq(MOTION_NAMES, [...new Set(PRESET_ANIMATIONS.map((a) => a.name))]));
  check('動き: 正面・横・四足・獣人の一覧は、プリセットのまま', BUILTIN_TEMPLATES.filter((t) => t.view !== 'quarter').every((t) => { const a = all(t), b = PRESET_ANIMATIONS.filter((x) => motionFits(x, t.view, t.family)); return a.length === b.length && a.length > 20 && a.every((x, i) => x === b[i]); }));
  check('動き: 一覧を渡せば、渡した物のまま', eq(pickMotions(S({ motions: null }), { view: 'quarter' }, quarters[0], [], PRESET_ANIMATIONS).anims, PRESET_ANIMATIONS.filter((x) => motionFits(x, 'quarter', quarters[0].family))));
  const c = { skins: [{ id: 's1' }, { id: 's2' }] } as never;
  check('依頼: ゲーム向けは allVariants・シートはスキンを全部・今の見た目だけなら空', unitJob(S(), 'web', c, []).allVariants === true && eq(unitJob(S(), 'sheet', c, []).skinIds, ['s1', 's2']) && eq(unitJob(S({ skins: 'current' }), 'sheet', c, []).skinIds, []) && unitJob(S({ skins: 'current' }), 'web', c, []).allVariants === false);
  check('印: コマ数は、コマ数を使う種類だけに効く・素体と取り込みの設定は PSD だけに効く', unitSettings(S(), 'web', false) === unitSettings(S({ fps: 30, templateId: 'side-standard' }), 'web', false) && unitSettings(S(), 'parts', false) !== unitSettings(S({ fps: 30 }), 'parts', false) && unitSettings(S(), 'web', true) !== unitSettings(S({ templateId: 'side-standard' }), 'web', true) && unitSettings(S(), 'web', true) !== unitSettings(S({ build: { splitLimbs: false, fillHidden: false, joints: 'fit' } }), 'web', true));
  const why = (p: Partial<RigBatchSettings>, o: object = {}) => rigDisabledReason({ items: 1, settings: S(p), dest: 'zip', folderChosen: false, ...o });
  check('押せない理由', why({}) === null && why({ kinds: [] }) !== null && why({ motions: [], ownMotions: false }) !== null && why({ motions: [], ownMotions: false, kinds: ['package'] }) === null && why({}, { dest: 'folder' }) !== null && why({}, { items: 0 }) !== null);
}

// ---- 2. 実行（フォルダ）---------------------------------------------------------------------------
const logs: LogLine[] = [];
const run = async (items: BatchItem[], s: RigBatchSettings, root: MemDir | null, o: { which?: 'all' | 'rest'; previous?: Map<string, RigUnitState>; hook?: (n: number, ac: AbortController) => void; zip?: ReturnType<typeof createUnitZip> } = {}) => {
  const units = planUnits(items, s), ac = new AbortController();
  const events: string[] = [];
  seen.open = 0; seen.export = 0; logs.length = 0;
  const r = await runRigBatch(units, s, port((n) => o.hook?.(n, ac)), root ? createUnitFolder(root) : o.zip!, {
    signal: ac.signal, which: o.which ?? 'all', previous: o.previous, onState: (u, st) => events.push(`${u.dir}:${st.status}`), onProgress: () => {}, onLog: (l) => logs.push(l),
  });
  return { units, events, ...r, sum: summarizeUnits(units, r.states, 1000) };
};
{
  const root = memDir('out');
  const r = await run([A, X, B], S(), root);
  check('実行: 壊れた 1 体があっても、ほかは最後まで', r.sum.done === 4 && r.sum.failed === 2 && r.stopped === null, rigSummaryText(r.sum));
  check('実行: 開くのは 1 体に 1 回・壊れた物は 2 種類目で開き直さない', seen.open === 3 && seen.export === 4);
  const files = root.list();
  check('実行: キャラクター／種類のフォルダに、印は最後の 1 つ', files.includes('chars/akari/web/あかり.amrig.json') && files.includes('chars/akari/web/demo.html') && files.includes(`chars/yui_v2/parts/${MARK_NAME}`) && !files.some((f) => f.startsWith('broken')), `${files.length} ファイル`);
  const doc = JSON.parse(new TextDecoder().decode(root.dirs.get('chars')!.dirs.get('akari')!.dirs.get('web')!.files.get('あかり.amrig.json')!)) as { motions: { name: string }[]; pages: { image: string }[]; skins: unknown[] };
  check('実行: 選んだ動き + 自分の動き・絵の名前は隣のファイル', eq(doc.motions.map((m) => m.name), ['待機', '歩き', '手を振る', 'はい']) && doc.pages.every((p) => files.includes(`chars/akari/web/${p.image}`)) && doc.skins.length === 2);
  check('実行: 向きに無い動きは一言で知らせる', /「どこにも無い動き」は、この向きには無い/.test(r.states.get('c2/web')!.message) && logs.some((l) => l.level === 'warn'));
  const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(summaryCsv(r.units, r.states));
  check('まとめ: BOM・見出し・1 件 1 行', csv.startsWith('\ufeffキャラクター,') && csv.trim().split('\r\n').length === 7 && /broken\.amchar,Web ゲーム,失敗,.*開けませんでした/.test(csv));

  // もう一度: 同じ中身なら飛ばす
  const again = await run([A, X, B], S(), root);
  check('続き: 済んだ物は開きもせずに飛ばす', again.sum.kept === 4 && again.sum.failed === 2 && seen.export === 0 && seen.open === 1 && eq(root.list(), files), rigSummaryText(again.sum));
  check('続き: 前回済みの数も残る', again.states.get('c1/web')!.motions === 4 && again.states.get('c1/web')!.files === r.states.get('c1/web')!.files);
  // 設定を変える: 効く種類だけ書き出し直し、前の物は残す
  const fps = await run([A], S({ fps: 12 }), root);
  check('続き: 変えた設定が効く種類だけ、別のフォルダに書き出す（上書きしない）', fps.states.get('c1/web')!.status === 'kept' && fps.states.get('c1/parts')!.dir === 'chars/akari/parts (2)' && files.every((f) => root.list().includes(f)));
  const both = await run([A], S(), root);
  check('続き: 前の設定に戻せば、前のフォルダを見つける', both.sum.kept === 2 && both.states.get('c1/parts')!.dir === 'chars/akari/parts');
  // 1 つ消えていたら、書き出し直す
  root.dirs.get('chars')!.dirs.get('akari')!.dirs.get('web')!.files.delete('あかり.png');
  const lost = await run([A], S(), root);
  check('続き: ファイルが欠けていたら済みと言わない', lost.states.get('c1/web')!.status === 'done' && lost.states.get('c1/web')!.dir === 'chars/akari/web (2)');
}
{
  // 中止 → 続ける
  const root = memDir('out');
  const r = await run([A, B], S(), root, { hook: (n, ac) => { if (n === 2) ac.abort(); } });
  check('中止: 済んだ物は残り・途中の物は書かない・残りは待ち', r.stopped === 'cancel' && r.sum.done === 1 && r.sum.cancelled === 1 && r.sum.waiting === 2 && !root.list().some((f) => /parts/.test(f)));
  const c = await run([A, B], S(), root, { which: 'rest', previous: r.states });
  check('続ける: 残りだけ・全部そろう', c.sum.done === 4 && seen.export === 3 && c.sum.waiting === 0);
}
{
  // 保存先がいっぱい → 続けて失敗したら止める。半端なフォルダは済みと扱わない
  const ctl = { left: 3 }, root = memDir('out', ctl);
  const r = await run([A, B], S(), root);
  check('書けない: 2 件続けて書けなければ止める', r.stopped === 'write' && r.sum.failed === 2 && r.sum.waiting === 2 && /空きがありません/.test(r.states.get('c1/web')!.message));
  ctl.left = Infinity;
  const c = await run([A, B], S(), root, { which: 'rest', previous: r.states });
  check('書けない: 直ってから続けると、半端なフォルダを避けて全部書く', c.sum.done === 4 && c.states.get('c1/web')!.dir === 'chars/akari/web (2)');
}

{
  // 許可が切れた: 続けて書けない扱いで止め、理由は日本語
  const root = memDir('out');
  const get = root.getDirectoryHandle.bind(root);
  let calls = 0;
  root.getDirectoryHandle = async (n, o) => { if (++calls > 14) throw new DomErr('NotAllowedError'); return get(n, o); };
  const r = await run([A, B], S({ kinds: ['web', 'dragonbones', 'package', 'gif'] }), root);
  const bad = [...r.states.values()].filter((s) => s.status === 'failed');
  check('許可が切れたら: 2 件で止まり、わけと次にやることを言う', r.stopped === 'write' && bad.length === 2 && bad.every((s) => /許可がありません。保存先を選び直してください/.test(s.message)), bad[0]?.message);
}
{
  // 途中で消されたフォルダ: 新しい口で続ければ、作り直して全部そろう
  const root = memDir('out');
  const r = await run([A, B], S(), root, { hook: (n, ac) => { if (n === 3) ac.abort(); } });
  root.dirs.delete('chars');
  const c = await run([A, B], S(), root, { which: 'rest', previous: r.states });
  check('消されたフォルダ: 続けると作り直す', c.sum.done === 4 && c.stopped === null && root.list().some((f) => f.startsWith('chars/yui_v2/parts/')));
}
{
  // 名前の末尾が「.」でも、フォルダに書けて JSON の名前と食い違わない
  const amD = await packCharacter({ ...buildMannequin(front), name: '山田 Jr.' }, front, png, []);
  const root = memDir('out');
  const r = await run([item('d', 'yamada.amchar', amD)], S({ kinds: ['parts', 'web'] }), root);
  const d = root.dirs.get('yamada')?.dirs.get('parts');
  const pj = [...(d?.files.keys() ?? [])].find((n) => /\.parts\.json$/.test(n));
  const doc = pj ? JSON.parse(new TextDecoder().decode(d!.files.get(pj)!)) as { slots: { variants: { image: string }[] }[] } : null;
  const all = new Set(d?.list() ?? []);
  check('名前の末尾が「.」のキャラクターも書ける・JSON の中の名前 = ファイル', r.sum.done === 2 && !!doc && doc.slots.every((s) => s.variants.every((v) => all.has(v.image))), pj);
}

{
  // 斜めのキャラクター: 一括で書き出した「手を振る」は、10 の ④（画面の一覧の動きをそのまま書き出す）と 1 バイトも違わない
  const quarter = BUILTIN_TEMPLATES.find((t) => t.id === 'quarter-sd')!, amQ = await packCharacter({ ...buildMannequin(quarter), name: 'ななめ' }, quarter, png, []);
  const root = memDir('out'), s = S({ kinds: ['web', 'dragonbones', 'parts'], motions: ['手を振る', '肩をすくめる'] }), r = await run([item('q1', 'naname.amchar', amQ)], s, root);
  const who = await unpackCharacter(amQ, png), t = templateOf(who.character, who.template), anims = animationsFor(t.view, t.family).filter((a) => s.motions!.includes(a.name)), wrong: string[] = [];
  let files = 0;
  for (const kind of s.kinds as ('web' | 'dragonbones' | 'parts')[]) for (const f of await runGame(unitJob(s, kind, who.character, anims), who.character, t, anims, png, GAME)) {
    const at = `naname/${kind}/${f.name}`.split('/'), got = at.slice(0, -1).reduce<MemDir | undefined>((d, n) => d?.dirs.get(n), root)?.files.get(at[at.length - 1]);
    files++; if (!got || !Buffer.from(got).equals(Buffer.from(f.data))) wrong.push(at.join('/'));
  }
  check('斜め: 一括の「手を振る」「肩をすくめる」は、画面から書き出した物と同じ（Web・DragonBones・パーツ別）', r.sum.done === 3 && anims.length === 2 && files > 10 && wrong.length === 0, wrong.length ? `違う ${wrong.join(', ')}` : `${files} ファイル`);
}

// ---- 本物の口（rig-port）: worker の代わりに、同じ中身をその場で動かす ---------------------------
{
  /** 本物の worker と同じに、渡した物は写しになる。 */
  const fakeWorker = (): Worker => {
    const subs = new Set<(e: { data: RigReply }) => void>();
    const h = createRigHandler({ png, gameFiles: GAME, post: (r) => { const data = structuredClone(r); for (const cb of subs) cb({ data }); } });
    return { postMessage: (m: RigRequest) => { void h.handle(structuredClone(m)); }, addEventListener: (t: string, cb: never) => { if (t === 'message') subs.add(cb); }, terminate: () => {} } as unknown as Worker;
  };
  const real = createRigPort(fakeWorker);
  const go = async (it: BatchItem, s: RigBatchSettings): Promise<{ root: MemDir; states: Map<string, RigUnitState> }> => {
    const root = memDir('out');
    const r = await runRigBatch(planUnits([it], s), s, real, createUnitFolder(root), { signal: new AbortController().signal, which: 'all', onState: () => {}, onProgress: () => {}, onLog: () => {} });
    return { root, states: r.states };
  };
  const written = (root: MemDir, dir: string): Uint8Array => root.dirs.get(dir)!.dirs.get('amchar')!.files.get('あかり.amchar')!;
  const mine: RigAnimation = { ...own, id: 'user-0000abcd' }; // user- で始まらない id は、開くたびに付け直される
  const voice: MotionSound = { motion: mine.id, name: 'こんにちは', channels: [Int16Array.from({ length: 4800 }, (_, i) => Math.round(9000 * Math.sin(i / 7)))], offset: 0.25, volume: 0.6, text: 'こんにちは' };
  const chara = { ...buildMannequin(front), name: 'あかり' };
  const loud = await packCharacter(chara, front, png, [mine], undefined, [voice]), quiet = await packCharacter(chara, front, png, [mine]);
  const { root } = await go(item('v', 'voice.amchar', loud), S({ kinds: ['web', 'package'] }));
  const got = (await unpackCharacter(written(root, 'voice'), png)).sounds;
  check('.amchar を開いて書き直しても、動きに敷いた声が残る（ずれ・音量・文も）', got.length === 1 && got[0].motion === mine.id && got[0].offset === 0.25 && got[0].volume === 0.6 && got[0].text === 'こんにちは' && eq([...got[0].channels[0]], [...voice.channels[0]]), `${got.length} 本`);
  const plain = await go(item('p', 'plain.amchar', quiet), S({ kinds: ['package'] }));
  const re = await unpackCharacter(quiet, png), want = await packCharacter(re.character, templateOf(re.character, re.template), png, re.motions);
  check('音の無い .amchar の結果は、今までと 1 バイトも違わない', Buffer.from(written(plain.root, 'plain')).equals(Buffer.from(want)));
  const blank = await go(item('b', 'blank.psd', buildTemplatePsd(chara, front)), S({ kinds: ['web'] })), wrong = await go(item('w', 'wrong.psd', new Uint8Array([1, 2, 3])), S({ kinds: ['web'] }));
  const said = (r: { states: Map<string, RigUnitState> }): string => [...r.states.values()][0].message;
  check('描いていない素体の PSD は、どこに描けばよいかを言う・読めない PSD の文は今までどおり', said(blank) === errorText('empty', 'psd-build') && said(wrong) === errorText('bad_file', 'psd'), `${said(blank)} ／ ${said(wrong)}`);
  real.dispose();
}

// ---- 3. ZIP -------------------------------------------------------------------------------------
{
  const zip = createUnitZip();
  const r = await run([A], S({ kinds: ['web', 'package', 'gif'] }), null, { zip });
  const bytes = zip.finish([{ name: 'まとめ.csv', data: summaryCsv(r.units, r.states) }]);
  const got = await unzip(bytes);
  const names = got.map((f) => f.name);
  check('ZIP: フォルダのまま入る・まとめの表つき・印は入れない', r.sum.done === 3 && names.includes('chars/akari/web/demo.html') && names.includes('chars/akari/amchar/あかり.amchar') && names.includes('まとめ.csv') && names.filter((n) => /\.gif$/.test(n)).length === 8 && !names.some((n) => n.includes(MARK_NAME)), `${names.length} ファイル`);
  zip.drop!('chars/akari/web');
  const after = (await unzip(zip.finish())).map((f) => f.name);
  check('ZIP: 外したキャラクターの分は入れない・ほかは残る', !after.some((n) => n.startsWith('chars/akari/web/')) && after.some((n) => /\.amchar$/.test(n)) && zip.bytes > 0);
  const small = createUnitZip(300_000);
  const f = await run([A], S({ kinds: ['web', 'dragonbones', 'parts'] }), null, { zip: small });
  check('ZIP: 入り切らない 1 件は 1 つも書かずに止める・待ちのまま', f.stopped === 'zip' && f.sum.waiting > 0 && f.sum.failed === 0 && small.bytes === f.sum.bytes, `${f.sum.done} 件・${small.bytes} バイト`);
}
{
  const s = new Map<string, RigUnitState>();
  const u = planUnits([item('q', '=cmd.amchar', amA)], S({ kinds: [...RIG_BATCH_KINDS] }));
  check('まとめ: 表計算ソフトが式と読む名前は頭に「\'」', /\r\n'=cmd\.amchar,/.test(new TextDecoder().decode(summaryCsv(u, s))) && u.length === RIG_BATCH_KINDS.length);
}

console.log(`\n${passes} 件 PASS・${fails} 件 FAIL`);
if (fails > 0) process.exit(1);
