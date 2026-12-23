// アセメの道具（切り抜き・復元・減色・ベクター化・手順・キャラの書き出し・検品・絵を見る）。計算は、画面の一括・検品と同じ物を呼ぶ。docs/assetmaker/mcp-contract.md §3。
import { dirname, join, relative } from 'node:path';
import { createExecutors } from '../../src/batch/executors.ts';
import { formatBytes, isSupportedName, summaryText } from '../../src/batch/files.ts';
import { createFolderSink } from '../../src/batch/fs.ts';
import { isCharacterFile, MOTION_NAMES, planUnits, RIG_BATCH_DEFAULT, RIG_BATCH_KINDS, RIG_BATCH_MAX, rigSummaryText, summarizeUnits } from '../../src/batch/rig-model.ts';
import { createRigPort } from '../../src/batch/rig-port.ts';
import { runRigBatch } from '../../src/batch/rig-runner.ts';
import { createUnitFolder } from '../../src/batch/rig-sink.ts';
import { runBatch } from '../../src/batch/runner.ts';
import { BATCH_MAX_ITEMS } from '../../src/batch/types.ts';
import type { BatchItem, BatchOutputs, BatchStep, Workflow } from '../../src/batch/types.ts';
import type { PickedFile } from '../../src/batch/ui-model.ts';
import { BUILTIN_WORKFLOWS, defaultStep, describeWorkflow, emptyWorkflow, normalizeWorkflow, parseWorkflow, validateWorkflow } from '../../src/batch/workflow.ts';
import type { RGBAImage } from '../../src/core/types.ts';
import { checkView, headText, outName } from '../../src/delivery/check-model.ts';
import type { Facts } from '../../src/delivery/facts.ts';
import { readFileInfo, tagPng } from '../../src/delivery/file-info.ts';
import { fixImage, recheck } from '../../src/delivery/fix.ts';
import { inspect } from '../../src/delivery/inspect.ts';
import { ruleFromFile, ruleFromSample, ruleSummary, ruleToFile } from '../../src/delivery/rule.ts';
import type { DeliveryRule } from '../../src/delivery/rule.ts';
import { streamInflate } from '../../src/rig/png-browser.ts';
import { isLocalAiUrl } from '../../src/restore/client.ts';
import { BUILTIN_TEMPLATES } from '../../src/rig/templates.ts';
import type { UiKind } from '../../src/rig/ui-export-model.ts';
import { readPixels, smallPng, throughCanvas, writePng } from './codec.ts';
import { FolderError, OUT_NAME } from './folders.ts';
import type { Folders } from './folders.ts';
import type { Tool, ToolContext, ToolResult } from './rpc.ts';
import { batchThread, rigThread } from './threads.ts';

type Args = Record<string, unknown>;
const bad = (m: string): Error => new Error(m);
const text = (t: string, more?: Record<string, unknown>, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(more ? { structuredContent: more } : {}), ...(isError ? { isError } : {}) });
const LINES = 40;
const short = (lines: string[]): string[] => (lines.length > LINES ? [...lines.slice(0, LINES), `ほか ${lines.length - LINES} 件`] : lines);
const num = (a: Args, k: string, lo: number, hi: number, d: number): number => {
  const v = a[k]; if (v === undefined || v === null) return d;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw bad(`${k} は ${lo} から ${hi} までの数です`);
  return v;
};
const pick = <T extends string>(a: Args, k: string, list: readonly T[], d: T): T => { const v = a[k]; if (v === undefined || v === null) return d; if (!list.includes(v as T)) throw bad(`${k} は ${list.join('・')} のどれかです`); return v as T; };
const flag = (a: Args, k: string, d = false): boolean => { const v = a[k]; if (v === undefined || v === null) return d; if (typeof v !== 'boolean') throw bad(`${k} は true か false です`); return v; };
const str = (a: Args, k: string): string | null => { const v = a[k]; if (v === undefined || v === null) return null; if (typeof v !== 'string') throw bad(`${k} は文字です`); return v; };
const strings = (a: Args, k: string): string[] | null => { const v = a[k]; if (v === undefined || v === null) return null; const l = Array.isArray(v) ? v : [v]; if (!l.length || !l.every((x) => typeof x === 'string')) throw bad(`${k} は文字か、文字の並びです`); return l as string[]; };

const INPUT = { description: 'フォルダ 1 つか、ファイルの並び。決めたフォルダの中の場所（相対でも可）', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] };
const OUT = { type: 'string', description: `書き出すフォルダ。書かなければ、入力のフォルダの中の「${OUT_NAME}」。前からあるファイルは上書きせず、「名前 (2)」にする` };
const schema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function createTools(o: { folders: Folders; aiUrl: string }): Tool[] {
  const { folders } = o;
  if (!isLocalAiUrl(o.aiUrl)) throw bad('AI サーバの場所は http://127.0.0.1:番号 の形だけです');
  const rel = (p: string): string => { for (const r of folders.roots) { const x = relative(r, p); if (!x.startsWith('..')) return x || '.'; } return p; };

  /** 入力を集める。base = 書き出し先を決めるフォルダ。 */
  async function gather(a: Args, ok: (n: string) => boolean, max: number, what: string): Promise<{ files: PickedFile[]; base: string; note: string }> {
    const list = strings(a, 'input'); if (!list) throw bad('input に、フォルダかファイルを書いてください');
    const files: PickedFile[] = []; let base = ''; let note = '';
    for (const p of list) {
      const real = await folders.place(p);
      const f = await folders.file(p).catch((e) => (e instanceof FolderError ? null : Promise.reject(e)));
      if (f) { if (!ok(f.name)) throw bad(`${what}ではありません: ${p}`); files.push(f); base ||= dirname(real); continue; }
      const got = await folders.list(p, ok, max).catch((e: NodeJS.ErrnoException) => { throw e instanceof FolderError ? e : bad(`見つかりません: ${p}`); });
      files.push(...got.files); base ||= real; if (got.more) note = `多いので、${max} 件までにしました。`;
    }
    if (files.length > max) { files.length = max; note = `多いので、${max} 件までにしました。`; }
    if (!files.length) throw bad(`${what}が見つかりません`);
    return { files, base, note };
  }
  const items = (files: readonly PickedFile[]): BatchItem[] => files.map((f, i) => ({ id: `m${i}`, name: f.name, path: f.path, bytes: f.bytes, read: f.read }));
  const outOf = async (a: Args, base: string): Promise<string> => { const v = str(a, 'out'); return v ? folders.place(v) : join(base, OUT_NAME); };

  /** 一括の画面の「実行」と同じ。 */
  async function runFlow(a: Args, wf: Workflow, ctx: ToolContext): Promise<ToolResult> {
    const w = normalizeWorkflow(wf); const issue = validateWorkflow(w, { ai: true }).find((i) => i.level === 'error'); if (issue) throw bad(issue.message);
    const { files, base, note } = await gather(a, isSupportedName, BATCH_MAX_ITEMS, '絵（PNG・JPG・WebP・PSD）'); const out = await outOf(a, base);
    const rs = w.steps.find((s) => s.kind === 'restore' && s.enabled); const clear = w.steps.some((s) => s.enabled && (s.kind === 'cutout' || s.kind === 'lineart'));
    const exec = createExecutors({ aiUrl: o.aiUrl, restoreScale: rs?.kind === 'restore' ? rs.scale : 1, psdBackground: clear ? 'transparent' : 'white', makeWorker: batchThread });
    try {
      const sink = createFolderSink(await folders.writable(out)); let at = 0;
      const { states, summary } = await runBatch(items(files), w, exec, sink, {
        signal: ctx.signal,
        onEvent(e) { if (e.type === 'item') at = e.index; if (e.type === 'step') ctx.progress(at + e.fraction * 0.9, files.length, `${at + 1} / ${files.length}・${files[at].name}${e.text ? `・${e.text}` : ''}`); if (e.type === 'item' && e.state.status !== 'running') ctx.progress(at + 1, files.length, files[at].name); },
      });
      const lines = states.map((s, i) => (s.status === 'done' ? `${files[i].path} → ${s.outputs.map((x) => x.path).join('・')}` : `${files[i].path}: ${s.status === 'waiting' ? 'まだです' : s.message || '失敗'}`));
      const ai = states.some((s) => s.code === 'ai_unavailable') ? '\nAI サーバに届きません。アセメを起動しておくと、AI サーバも動きます' : '';
      return text([`${summaryText(summary)}。${note}`, `書き出し先: ${rel(out)}`, `手順: ${describeWorkflow(w)}`, ...short(lines)].join('\n') + ai,
        { done: summary.done, total: summary.total, out, files: states.map((s, i) => ({ input: files[i].path, status: s.status, outputs: s.outputs.map((x) => x.path), ...(s.status === 'done' ? {} : { message: s.message }) })) }, summary.done === 0);
    } finally { exec.dispose(); }
  }
  const flow = (name: string, steps: BatchStep[], outputs: Partial<BatchOutputs>): Workflow => { const e = emptyWorkflow(name); return { ...e, steps: e.steps.map((s) => steps.find((x) => x.kind === s.kind) ?? { ...s, enabled: false }), outputs: { ...e.outputs, png: false, svg: false, psd: false, ...outputs } }; };
  const step = (kind: BatchStep['kind'], p: Record<string, unknown>): BatchStep => ({ ...defaultStep(kind), ...p, enabled: true }) as BatchStep;

  const io = { inflate: streamInflate, decode: async (b: Uint8Array): Promise<RGBAImage> => throughCanvas(await readPixels(b)) };
  const look = async (f: PickedFile): Promise<{ facts: Facts; image: RGBAImage | null }> => inspect(f.path, await f.read(), io);

  async function ruleOf(a: Args): Promise<DeliveryRule> {
    const file = str(a, 'rule'); const sample = str(a, 'sample');
    if (!file === !sample) throw bad('rule（決まりのファイル）か sample（前に通った絵）の、どちらか 1 つを書いてください');
    if (file) { const f = await folders.file(file); const r = ruleFromFile(new TextDecoder().decode(await f.read()), 'rule'); if (!r) throw bad(`納品の決まりのファイルではありません: ${file}（検品の画面の「ファイルに書き出す」で作った物を使います）`); return r; }
    const f = await folders.file(sample!); const { facts } = await look(f); if (!facts.info) throw bad(`見本を開けません: ${facts.error ?? ''}`);
    return ruleFromSample(facts, 'sample', f.name.replace(/\.[^.]+$/, ''));
  }

  return [
    {
      name: 'look_folder', title: 'フォルダの中を見る', annotations: READS,
      description: '決めたフォルダの中の絵とキャラクター（.amchar・PSD）を、大きさつきで並べる。絵そのものは Claude に渡らない。',
      inputSchema: schema({ folder: { type: 'string', description: '見るフォルダ。書かなければ、決めたフォルダ' } }, []),
      async run(a) {
        const at = await folders.place(str(a, 'folder') ?? '.');
        const { files, more } = await folders.list(at, (n) => isSupportedName(n) || isCharacterFile(n), BATCH_MAX_ITEMS).catch(() => { throw bad('フォルダを見られません'); });
        const rows = await Promise.all(files.slice(0, 200).map(async (f) => { const i = f.bytes < 200_000_000 && isSupportedName(f.name) ? await readFileInfo(await f.read(), streamInflate).catch(() => null) : null; return { path: f.path, bytes: f.bytes, ...(i ? { width: i.width, height: i.height } : {}) }; }));
        return text([`${rel(at)}: ${files.length}${more ? ' 件より多く' : ' 件'}あります`, `使えるフォルダ: ${folders.roots.join('、')}`, ...rows.map((r) => `${r.path}（${'width' in r ? `${r.width}×${r.height}・` : ''}${formatBytes(r.bytes)}）`)].join('\n'), { folder: at, files: rows, more });
      },
    },
    {
      name: 'cut_out', title: '背景を消す（切り抜き）', annotations: WRITES,
      description: '絵の背景を透明にした PNG を作る。元の絵は変えない。method は ai（この PC の AI サーバが要る・一括の「背景を除く」と同じ）か border（縁の色で消す・AI なし・背景が 1 色の絵向け）。',
      inputSchema: schema({ input: INPUT, method: { type: 'string', enum: ['ai', 'border'], description: '既定は ai' }, tolerance: { type: 'number', minimum: 0, maximum: 100, description: 'border のとき、似た色をどこまで消すか' }, out: OUT }, ['input']),
      run: (a, ctx) => { const d = defaultStep('cutout'); return runFlow(a, flow('背景を除く', [step('cutout', { method: pick(a, 'method', ['ai', 'border'] as const, 'ai'), tolerance: num(a, 'tolerance', 0, 100, d.kind === 'cutout' ? d.tolerance : 12) })], { png: true }), ctx); },
    },
    {
      name: 'restore', title: '復元（拡大・くっきり）', annotations: WRITES,
      description: '小さい絵・ぼけた絵を AI で大きく、くっきりさせた PNG を作る。元の絵は変えない。この PC の AI サーバが要る（mode が pixel ならいらない）。',
      inputSchema: schema({ input: INPUT, scale: { type: 'integer', minimum: 2, maximum: 8, description: '倍率。既定 2。pixel のほかは 4 まで' }, mode: { type: 'string', enum: ['anime', 'illustration', 'general', 'pixel'], description: '既定 anime' }, out: OUT }, ['input']),
      run: (a, ctx) => { const mode = pick(a, 'mode', ['anime', 'illustration', 'general', 'pixel'] as const, 'anime'); return runFlow(a, flow('きれいにする', [step('restore', { mode, scale: Math.round(num(a, 'scale', 2, mode === 'pixel' ? 8 : 4, 2)) })], { png: true }), ctx); },
    },
    {
      name: 'reduce_colors', title: '減色', annotations: WRITES,
      description: '色の数をそろえた PNG を作る。colors で数を決めるか、palette で使う色を決める。元の絵は変えない。',
      inputSchema: schema({ input: INPUT, colors: { type: 'integer', minimum: 2, maximum: 256, description: '既定 32' }, palette: { type: 'array', items: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, minItems: 2, maxItems: 256, description: '使う色（#rrggbb）' }, out: OUT }, ['input']),
      run: (a, ctx) => runFlow(a, flow('色をそろえる', [step('reduce', { colors: Math.round(num(a, 'colors', 2, 256, 32)), palette: strings(a, 'palette') })], { png: true }), ctx),
    },
    {
      name: 'vectorize', title: 'ベクター化', annotations: WRITES,
      description: '絵を SVG にする。psd を true にすると、線画・色ごとに分けた PSD も作る。元の絵は変えない。',
      inputSchema: schema({ input: INPUT, colors: { type: 'integer', minimum: 0, maximum: 256, description: '色の数。0 は自動（既定）' }, optimize: { type: 'boolean', description: 'SVG を軽くする。既定 true' }, psd: { type: 'boolean' }, out: OUT }, ['input']),
      run: (a, ctx) => { const v = defaultStep('vectorize'); if (v.kind !== 'vectorize') throw bad('internal'); return runFlow(a, flow('ベクター化', [step('vectorize', { options: { ...v.options, colors: Math.round(num(a, 'colors', 0, 256, v.options.colors)) } }), ...(flag(a, 'optimize', true) ? [step('optimize', {})] : [])], { svg: true, psd: flag(a, 'psd') }), ctx); },
    },
    {
      name: 'run_workflow', title: '一括の手順をかける', annotations: WRITES,
      description: `一括の画面と同じ手順をかける。workflow は、初めからある手順の名前（${BUILTIN_WORKFLOWS.map((w) => w.name).join('・')}）か、一括の画面で書き出した手順のファイル（.json）の場所。`,
      inputSchema: schema({ input: INPUT, workflow: { type: 'string' }, out: OUT }, ['input', 'workflow']),
      async run(a, ctx) {
        const name = str(a, 'workflow') ?? ''; const own = BUILTIN_WORKFLOWS.find((w) => w.name === name);
        return runFlow(a, own ?? parseWorkflow(await (await folders.file(name)).read()), ctx);
      },
    },
    {
      name: 'export_characters', title: 'キャラクターの書き出し', annotations: WRITES,
      description: `キャラクター（.amchar か、パーツ分けした PSD）を、動きつきで書き出す。kinds: web（ゲーム・Web 用）・dragonbones・parts・sheet・godot・gif・package（.amchar）。動画は画面で作る。同じ中身で前に書き出した物は飛ばす。`,
      inputSchema: schema({ input: INPUT, kinds: { type: 'array', items: { type: 'string', enum: RIG_BATCH_KINDS }, minItems: 1, description: '既定 web' }, motions: { type: 'array', items: { type: 'string', enum: MOTION_NAMES }, minItems: 1, description: '入れる動き。書かなければ全部' }, scale: { type: 'number', enum: [0.25, 0.5, 1, 2] }, fps: { type: 'integer', enum: [8, 12, 15, 24, 30] }, template: { type: 'string', enum: BUILTIN_TEMPLATES.map((t) => t.id), description: `PSD を組むときの素体。${BUILTIN_TEMPLATES.map((t) => `${t.id} = ${t.name}`).join('・')}。既定 front-sd` }, out: OUT }, ['input']),
      async run(a, ctx) {
        const { files, base, note } = await gather(a, isCharacterFile, RIG_BATCH_MAX, 'キャラクター（.amchar・PSD）'); const out = await outOf(a, base);
        const kinds = (strings(a, 'kinds') ?? ['web']) as UiKind[]; for (const k of kinds) if (!RIG_BATCH_KINDS.includes(k)) throw bad(`kinds は ${RIG_BATCH_KINDS.join('・')} のどれかです`);
        const motions = strings(a, 'motions'); for (const m of motions ?? []) if (!MOTION_NAMES.includes(m)) throw bad(`その動きはありません: ${m}（${MOTION_NAMES.join('・')}）`);
        const scale = num(a, 'scale', 0.25, 2, 1); const fps = num(a, 'fps', 8, 30, RIG_BATCH_DEFAULT.fps); if (![0.25, 0.5, 1, 2].includes(scale) || ![8, 12, 15, 24, 30].includes(fps)) throw bad('scale は 0.25・0.5・1・2、fps は 8・12・15・24・30 のどれかです');
        const settings = { ...RIG_BATCH_DEFAULT, kinds: RIG_BATCH_KINDS.filter((k) => kinds.includes(k)), motions, scale, fps, templateId: pick(a, 'template', BUILTIN_TEMPLATES.map((t) => t.id), RIG_BATCH_DEFAULT.templateId) };
        const units = planUnits(items(files), settings); const port = createRigPort(rigThread); const t0 = Date.now(); const index = new Map(units.map((u, i) => [u.id, i]));
        try {
          const { states } = await runRigBatch(units, settings, port, createUnitFolder(await folders.writable(out)), {
            signal: ctx.signal, which: 'all', onState() {}, onLog() {}, onProgress: (u, ratio, t) => ctx.progress(index.get(u.id)! + ratio * 0.9, units.length, `${u.dir}・${t}`),
          });
          const sum = summarizeUnits(units, states, Date.now() - t0);
          return text([`${rigSummaryText(sum)}。${note}`, `書き出し先: ${rel(out)}`, ...short(units.map((u) => { const s = states.get(u.id); return s?.status === 'done' ? `${s.dir}（${s.files} ファイル）${s.message ? `: ${s.message}` : ''}` : s?.status === 'kept' ? `${s.dir}: 前と同じなので飛ばしました` : `${u.dir}: ${s?.message || 'まだです'}`; }))].join('\n'),
            { done: sum.done, kept: sum.kept, total: sum.total, out, units: units.map((u) => { const s = states.get(u.id); return { unit: u.dir, status: s?.status ?? 'waiting', dir: s?.dir ?? '', message: s?.message ?? '' }; }) }, sum.done + sum.kept === 0);
        } finally { port.dispose(); }
      },
    },
    {
      name: 'check_delivery', title: '納品の検品', annotations: WRITES,
      description: '絵を納品の決まり（大きさ・余白・透過・名前・容量・色・PSD のレイヤー）と照らし、合わない絵だけを、理由と直し方つきで返す。決まりは、検品の画面で書き出したファイル（rule）か、前に通った絵 1 枚（sample）。fix を true にすると、自動で直せる絵の写しを別のフォルダに作る。save_rule を書くと、使った決まりをファイルにして残す。元の絵は変えない。',
      inputSchema: schema({ input: INPUT, rule: { type: 'string', description: '納品の決まりのファイル（.json）' }, sample: { type: 'string', description: '前に通った絵。大きさ・余白・名前の型などを、これに合わせる' }, fix: { type: 'boolean' }, save_rule: { type: 'string', description: '決まりを書き出す場所（.json）' }, out: OUT }, ['input']),
      async run(a, ctx) {
        const r = await ruleOf(a); const { files, base, note } = await gather(a, isSupportedName, BATCH_MAX_ITEMS, '絵（PNG・JPG・WebP・PSD）'); const fix = flag(a, 'fix');
        const facts: { id: string; facts: Facts }[] = []; const total = files.length * (fix ? 2 : 1);
        for (const [i, f] of files.entries()) { if (ctx.signal.aborted) throw bad('中止しました'); facts.push({ id: String(i), facts: (await look(f)).facts }); ctx.progress(i + 1, total, `${i + 1} / ${files.length}・${f.name}`); }
        const v = checkView(facts, r); const wrong = v.rows.filter((x) => x.bad); const lines: string[] = [];
        for (const x of wrong) lines.push(`${x.facts.name}: ${x.findings.filter((f) => f.level === 'ng').map((f) => `${f.text} → ${f.auto ? '自動で直せます。' : ''}${f.how}`).join(' / ')}`);
        const made: { path: string; left: string[] }[] = []; let out = '';
        if (fix && v.fix) {
          out = await outOf(a, base); const sink = createFolderSink(await folders.writable(out));
          for (const x of wrong.filter((y) => y.fix)) {
            if (ctx.signal.aborted) throw bad('中止しました');
            const { image, facts: f } = await look(files[Number(x.id)]); if (!image) continue;
            const done = fixImage(image, r); const png = tagPng(await writePng(done), r.dpi ?? f.info?.dpi ?? null);
            made.push({ path: await sink.write(outName(x, r), png), left: recheck(f, done, png.length, r).map((y) => y.text) }); ctx.progress(files.length + made.length, total, x.facts.name);
          }
        }
        let saved = '';
        const want = str(a, 'save_rule');
        if (want) { if (!/\.json$/i.test(want)) throw bad('save_rule は .json の名前にしてください'); const p = await folders.place(want); const sink = createFolderSink(await folders.writable(dirname(p))); saved = join(dirname(p), await sink.write(p.slice(dirname(p).length + 1), new TextEncoder().encode(ruleToFile(r)))); }
        const left = made.filter((m) => m.left.length);
        return text([`${headText(v, 0)}。${note}`, `決まり: ${r.name}（${ruleSummary(r)}）`, ...(v.gaps ? [v.gaps] : []), ...short(lines), ...(made.length ? [`直した写し ${made.length} 枚: ${rel(out)}`, ...short(left.map((m) => `${m.path}: まだ残っています。${m.left.join(' / ')}`))] : fix && !v.fix ? ['自動で直せる絵はありません'] : []), ...(saved ? [`決まりを残しました: ${rel(saved)}`] : [])].join('\n'),
          { pass: v.pass, bad: v.bad, fixable: v.fix, gaps: v.gaps, items: wrong.map((x) => ({ file: x.facts.name, findings: x.findings })), ...(made.length ? { out, made } : {}), ...(saved ? { rule: saved } : {}) });
      },
    },
    {
      name: 'view_image', title: '絵を Claude に見せる', annotations: { ...READS, openWorldHint: true },
      description: '絵 1 枚を小さくして、Claude に見せる。この道具を使ったときだけ、その絵が Claude に渡る（ほかの道具は、文字と数だけを返す）。仕上がりを目で確かめたいときに使う。',
      inputSchema: schema({ path: { type: 'string', description: '絵の場所' }, size: { type: 'integer', minimum: 64, maximum: 1568, description: '長い辺の大きさ。既定 768' } }, ['path']),
      async run(a) {
        const p = str(a, 'path'); if (!p) throw bad('path に、絵の場所を書いてください'); const f = await folders.file(p); if (!isSupportedName(f.name)) throw bad('PNG・JPG・WebP・PSD だけを見せられます');
        const { facts, image } = await look(f); if (!image || !facts.info) throw bad(`開けません: ${facts.error ?? ''}`);
        const png = await smallPng(image, Math.round(num(a, 'size', 64, 1568, 768)));
        return { content: [{ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' }, { type: 'text', text: `${f.name}（${facts.info.width}×${facts.info.height}）` }] };
      },
    },
  ];
}
