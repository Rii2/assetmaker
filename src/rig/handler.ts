// 10 アニメの worker の本体（契約 p9 §6）。DOM にも worker にも依らない（Node で試験できる）。
// RigRequest を全部さばいて RigReply を返す。前の結果は持たない（running は仕事の間だけ）。
import { resize } from '../core/resample.ts';
import { zipStore } from '../util/zip.ts';
import { applySkin, setJoints } from './character.ts';
import { fillHidden, planFill } from './fill.ts';
import { characterPalette, makeColorSkins } from './recolor.ts';
import { fitJoints } from './fit.ts';
import { addVariants, buildCharacter, isIgnoredName } from './assign.ts';
import { droppedNotes, packCharacter, unpackCharacter } from './package.ts';
import { hiddenNote } from './panel-model.ts';
import { splitPair } from './pair-split.ts';
import { buildRigPsd, buildTemplatePsd } from './psd-out.ts';
import { psdSteps } from './psd-read.ts';
import { replaceArt } from './replace-art.ts';
import { bakeFrames } from './auto.ts';
import { itemsBounds, renderFrame } from './raster.ts';
import { solve } from './skeleton.ts';
import { limitSource } from './source.ts';
import { splitLimbs } from './split.ts';
import { pickTemplate } from './suggest.ts';
import { measureExport, runExport } from './export/run.ts';
import type { ExportEngine } from './export/run.ts';
import type { VideoFactory } from './export/video.ts';
import { isGameKind, measureGame, runGame } from './export/game.ts';
import type { GameFiles } from './export/game.ts';
import { RIG_FPS_CHOICES, RIG_MAX_SIDE, RigError } from './types.ts';
import type {
  PngCodec, RigCharacter, RigExportFile, RigExportJob, RigExportMeasure, RigReply, RigRequest, RigSource,
} from './types.ts';

export interface RigHandlerDeps {
  png: PngCodec;
  /** 返事を送る。transfer = 渡してよい ArrayBuffer（worker では postMessage の第 2 引数）。 */
  post(reply: RigReply, transfer?: Transferable[]): void;
  /** 進みの間隔の下限（ms）。既定 50（= 1 秒に 20 回まで）。 */
  progressMs?: number;
  now?(): number;
  /** 動画（mp4・webm）の作り手。無ければ動画は unsupported。 */
  video?: VideoFactory;
  /** ゲーム向けの書き出しに添える再生プログラム。無ければ web・dragonbones・parts は unsupported。 */
  gameFiles?: GameFiles;
}

export interface RigHandler {
  /** 1 件さばく。返す Promise は返事を送り終えたら解ける（cancel は即座に返る）。reject しない。 */
  handle(req: RigRequest): Promise<void>;
}

const ENGINE: ExportEngine = { bake: bakeFrames, solve, itemsBounds, render: renderFrame, applySkin };
const RUN_KINDS = ['sheet', 'frames', 'gif', 'apng', 'mp4', 'webm', 'godot'];
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
/** 長い読み込みの間に、中止の知らせを受けるために手放す間隔（ms）。 */
const REST_MS = 30;
const safe = (s: string) => (s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+$/, '_') || '_');
/** 組み立ての知らせ。残ったのが隠してあった絵だけなら、そう言う（③ で開く。panel-model.ts の stepAfterLoad）。 */
const builtNotes = (r: ReturnType<typeof buildCharacter>): string[] => (r.hidden > 0 ? [...r.notes, hiddenNote(r.hidden)] : r.notes);
const cancelledErr = () => new RigError('cancelled', '中止しました');

/** 返事に含まれる大きな ArrayBuffer（重複なし）。 */
function addBuf(set: Set<ArrayBuffer>, a: ArrayBufferView): void {
  if (a.buffer instanceof ArrayBuffer && a.buffer.byteLength > 0) set.add(a.buffer);
}
function buffersOfCharacter(c: RigCharacter, set: Set<ArrayBuffer>): void {
  for (const s of Object.values(c.slots)) for (const v of s.variants) addBuf(set, v.image.data);
  for (const v of c.loose) addBuf(set, v.image.data);
}
function buffersOfSource(s: RigSource, set: Set<ArrayBuffer>): void {
  for (const l of s.layers) addBuf(set, l.image.data);
}

const num = (v: unknown, lo: number, hi: number, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

/** 書き出しの設定を正す（measure・export の入口）。 */
export function sanitizeJob(job: RigExportJob, c: RigCharacter, anims: readonly { id: string }[]): RigExportJob {
  const uniq = (ids: unknown, ok: (id: string) => boolean): string[] => {
    const out: string[] = [];
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && ok(id) && !out.includes(id)) out.push(id);
    return out;
  };
  const animIds = uniq(job.animIds, (id) => anims.some((a) => a.id === id));
  const skinIds = uniq(job.skinIds, (id) => c.skins.some((s) => s.id === id));
  if ((RUN_KINDS.includes(job.kind) || isGameKind(job.kind)) && animIds.length === 0) throw new RigError('empty', '書き出すアニメーションを選んでください');
  const bg = job.background;
  const background: [number, number, number] | null = Array.isArray(bg) && bg.length === 3 && bg.every((v) => typeof v === 'number' && Number.isFinite(v))
    ? [Math.round(num(bg[0], 0, 255, 0)), Math.round(num(bg[1], 0, 255, 0)), Math.round(num(bg[2], 0, 255, 0))] : null;
  const a = (job.auto ?? {}) as Partial<RigExportJob['auto']>;
  const { trim, psdSide, ...rest } = job;
  return {
    ...rest, animIds, skinIds, background,
    fps: RIG_FPS_CHOICES.includes(job.fps) ? job.fps : 12,
    scale: num(job.scale, 0.25, 2, 1),
    padding: Math.round(num(job.padding, 0, 16, 2)),
    maxSheet: Math.round(num(job.maxSheet, 256, 4096, 4096)),
    flipX: job.flipX === true,
    sheetLayout: job.sheetLayout === 'all-in-one' ? 'all-in-one' : 'per-anim',
    frameNames: job.frameNames === 'toonz' ? 'toonz' : 'plain',
    allVariants: job.allVariants === true,
    auto: { breath: num(a.breath, 0, 2, 1), blink: num(a.blink, 0, 2, 1), sway: num(a.sway, 0, 2, 1) },
    // 省ける項目は、効く値の時だけ残す（無い時は、今までと同じ物を返す）
    ...(trim === true ? { trim } : {}),
    ...(typeof psdSide === 'number' && Number.isFinite(psdSide) ? { psdSide: Math.round(num(psdSide, 512, RIG_MAX_SIDE, 512)) } : {}),
  };
}

export function createRigHandler(deps: RigHandlerDeps): RigHandler {
  const progressMs = deps.progressMs ?? 50;
  const now = deps.now ?? (() => performance.now());
  const running = new Map<number, AbortController>();

  const send = (r: RigReply): void => {
    const set = new Set<ArrayBuffer>();
    if (r.type === 'files') for (const f of r.files) addBuf(set, f.data);
    else if (r.type === 'character' || r.type === 'unpacked' || r.type === 'fill-plan') buffersOfCharacter(r.character, set);
    if (r.type === 'unpacked') for (const s of r.sounds ?? []) for (const c of s.channels) addBuf(set, c);
    else if (r.type === 'source') buffersOfSource(r.source, set);
    else if (r.type === 'image') addBuf(set, r.image.data);
    deps.post(r, [...set]);
  };

  const toError = (id: number, e: unknown, fallbackBad = false): RigReply => {
    if (e instanceof RigError) return { id, type: 'error', code: e.code, message: e.message };
    console.error('[rig-worker]', e);
    if (fallbackBad) return { id, type: 'error', code: 'bad_file', message: 'ファイルが壊れているか、読めない形式です' };
    return { id, type: 'error', code: 'internal', message: '内部のエラーで処理できませんでした' };
  };

  async function exportFiles(job: RigExportJob, req: Extract<RigRequest, { type: 'export' }>, sig: AbortSignal,
    progress: (d: number, t: number, l: string) => void, onDropped?: (motions: number, sounds: number) => void, onNote?: (text: string) => void): Promise<RigExportFile[]> {
    const { character: c, template: t } = req;
    const base = safe(c.name);
    const game = isGameKind(job.kind);
    if (game || RUN_KINDS.includes(job.kind)) {
      if (game && !deps.gameFiles) throw new RigError('unsupported', 'この環境ではゲーム向けに書き出せません');
      const files = game ? await runGame(job, c, t, req.animations, deps.png, deps.gameFiles!, { onProgress: progress, signal: sig, onNote })
        : await runExport(job, c, t, req.animations, ENGINE, deps.png, { onProgress: progress, signal: sig, video: deps.video, onNote, sounds: req.sounds });
      return files.length >= 2 && !req.loose ? [{ name: `${base}-${job.kind}.zip`, data: zipStore(files) }] : files;
    }
    progress(0, 1, '書き出し中');
    if (job.kind === 'package') return [{ name: `${base}.amchar`, data: await packCharacter(c, t, deps.png, req.animations.filter((a) => a.builtin === false), onDropped, req.guides) }];
    if (job.kind === 'psd') return [{ name: `${base}.psd`, data: buildRigPsd(c, t) }];
    if (job.kind === 'template-psd') return [{ name: `${safe(t.name)}-素体.psd`, data: buildTemplatePsd(c, t, job.psdSide) }];
    throw new RigError('unsupported', `この種類（${job.kind}）は書き出せません`);
  }

  /** PSD を 1 枚ずつ読む。間で手放すので、大きな PSD でも途中で止められる。 */
  async function readLayers(bytes: Uint8Array, name: string, progress: (d: number, t: number, l: string) => void, guard: () => void): Promise<RigSource> {
    try {
      const steps = psdSteps(bytes, name);
      for (let rested = now(); ;) {
        const r = steps.next();
        if (r.done) return limitSource(r.value);
        progress(r.value.done, r.value.total, `絵を読んでいます ${r.value.done} / ${r.value.total}`);
        if (now() - rested < REST_MS) continue;
        await tick(); guard();
        rested = now();
      }
    } catch (e) {
      // 形の壊れた PSD は psdSteps が bad_file にしている。ここまで来る RangeError は、配列を確保できなかった時
      if (e instanceof RangeError) throw new RigError('too_large', 'メモリが足りず、PSD を読めませんでした。PSD を小さくしてから開いてください');
      throw e;
    }
  }

  async function run(req: Exclude<RigRequest, { type: 'cancel' }>, sig: AbortSignal): Promise<void> {
    const id = req.id;
    let last = -Infinity;
    const progress = (done: number, total: number, label: string): void => {
      const t = now();
      if (done < total && t - last < progressMs) return;
      last = t;
      deps.post({ id, type: 'progress', done, total, label });
    };
    const guard = (): void => { if (sig.aborted) throw cancelledErr(); };
    // 短い仕事は途中で止められない。1 度手放して、先に届いた cancel を受けてから始める。
    await tick();
    guard();

    switch (req.type) {
      case 'psd': {
        progress(0, 1, 'PSD を読んでいます');
        const source = await readLayers(req.bytes, req.name, progress, guard);
        guard();
        return send({ id, type: 'source', source });
      }
      case 'build': {
        progress(0, 2, 'パーツを組んでいます');
        const src = limitSource(req.source);
        if (!src.layers.some((l) => !isIgnoredName(l.name) && !l.path.some(isIgnoredName))) throw new RigError('empty', '取り込める絵のレイヤーがありません（空の素体のままかもしれません）');
        await tick(); guard();
        if (req.pick) {
          // 絵に合う素体を選んでから組む（pro-contract.md §6.9）。素体を 1 つ比べるたびに手放して、中止を見る
          const p = await pickTemplate(src, req.template, req.pick, req.options, async (done, total) => { progress(done, total + 1, '合う素体を探しています'); await tick(); guard(); });
          deps.post({ id, type: 'progress', done: p.ranks.length, total: p.ranks.length + 1, label: 'パーツを組んでいます' }); // 組む間の文が「探しています」のまま残らないように、間引かずに出す
          await tick(); guard();
          const made = buildCharacter(src, p.template, req.options);
          guard();
          progress(2, 2, '完了');
          return send({ id, type: 'character', character: made.character, notes: [...p.notes, ...builtNotes(made)], ranks: p.ranks });
        }
        const r = buildCharacter(src, req.template, req.options);
        guard();
        progress(2, 2, '完了');
        return send({ id, type: 'character', character: r.character, notes: builtNotes(r) });
      }
      case 'add-variants': {
        progress(0, 1, 'バリエーションを足しています');
        const r = addVariants(req.character, req.template, req.source, req.label);
        guard();
        const head = r.added > 0 ? `${r.added} 枚を足しました` : '同じ名前のパーツがありませんでした';
        progress(1, 1, '完了');
        return send({ id, type: 'character', character: r.character, notes: [head, ...r.notes.filter((n) => !n.includes('バリエーションに足しました'))] });
      }
      case 'replace-art': {
        progress(0, 1, '絵を差し替えています');
        const r = replaceArt(req.character, req.template, limitSource(req.source));
        guard();
        progress(1, 1, '完了');
        const head = r.replaced === 0 ? (r.added > 0 ? `${r.added} 枚を足しました` : '差し替えられる絵がありませんでした')
          : r.added > 0 ? `${r.replaced} 枚を差し替え、${r.added} 枚を足しました` : `${r.replaced} 枚を差し替えました`;
        return send({ id, type: 'character', character: r.character, notes: [head, ...r.notes] });
      }
      case 'split-pair': {
        const r = splitPair(req.character, req.template, req.slotId);
        guard();
        // 分けられない時は、理由だけを返す（絵は変えない。画面は pairProblem で先に押せなくしておく）
        if (typeof r === 'string') return send({ id, type: 'character', character: req.character, notes: [r] });
        return send({ id, type: 'character', character: r.character, notes: [`${r.count} 枚を左右に分けました`] });
      }
      case 'fit': {
        const character = setJoints(req.character, fitJoints(req.character, req.template));
        guard();
        return send({ id, type: 'character', character, notes: ['関節を絵に合わせました'] });
      }
      case 'split': {
        const r = splitLimbs(req.character, req.template);
        guard();
        return send({ id, type: 'character', character: r.character, notes: [r.count > 0 ? `${r.count} か所で分けました` : '分けられる所がありませんでした'] });
      }
      case 'fill': {
        progress(0, 1, '隠れた所を埋めています');
        const r = fillHidden(req.character, req.template);
        guard();
        progress(1, 1, '完了');
        return send({ id, type: 'character', character: r.character, notes: [r.filled > 0 ? `${r.filled} 枚を埋めました` : '埋める所がありませんでした'] });
      }
      case 'fill-plan': {
        progress(0, 1, '隠れた所を探しています');
        const r = planFill(req.character, req.template);
        guard();
        progress(1, 1, '完了');
        return send({ id, type: 'fill-plan', character: r.character, items: r.items });
      }
      case 'palette': {
        const colors = characterPalette(req.character, typeof req.max === 'number' ? req.max : 8);
        guard();
        return send({ id, type: 'palette', colors });
      }
      case 'recolor': {
        progress(0, 1, '色違いを作っています');
        const recipes = Array.isArray(req.recipes) ? req.recipes.slice(0, 8) : [];
        if (recipes.length === 0) throw new RigError('empty', '変える色を選んでください');
        const r = makeColorSkins(req.character, recipes);
        guard();
        progress(1, 1, '完了');
        const head = r.skins > 0 ? `色違いのスキンを ${r.skins} 個作りました` : '色違いのスキンは作れませんでした';
        return send({ id, type: 'character', character: r.character, notes: [head, ...r.notes] });
      }
      case 'measure': {
        let measure: RigExportMeasure;
        if (RUN_KINDS.includes(req.job.kind)) measure = measureExport(sanitizeJob(req.job, req.character, req.animations), req.character, req.template, req.animations, ENGINE);
        else if (isGameKind(req.job.kind)) measure = measureGame(sanitizeJob(req.job, req.character, req.animations), req.character, req.template, req.animations);
        else measure = { frames: 0, cellW: 0, cellH: 0, sheets: [], files: 1, tooBig: false };
        guard();
        return send({ id, type: 'measure', measure });
      }
      case 'export': {
        let dropped: string[] = [];
        const extra: string[] = [];
        const files = await exportFiles(sanitizeJob(req.job, req.character, req.animations), req, sig, progress, (n, sounds) => { dropped = droppedNotes(n, sounds); },
          (t) => { if (!extra.includes(t)) extra.push(t); });
        guard();
        const notes = [...dropped, ...extra];
        return send(notes.length > 0 ? { id, type: 'files', files, notes } : { id, type: 'files', files });
      }
      case 'decode-png': {
        progress(0, 1, 'PNG を読んでいます');
        try {
          const image = await deps.png.decode(req.bytes);
          guard();
          return send({ id, type: 'image', image });
        } catch (e) {
          if (e instanceof RigError) throw e;
          console.error('[rig-worker]', e);
          throw new RigError('bad_file', 'PNG として読めませんでした');
        }
      }
      case 'resize': {
        progress(0, 1, '大きさを合わせています');
        const side = (v: number): number => Math.round(num(v, 1, RIG_MAX_SIDE, 1));
        const image = resize(req.image, side(req.width), side(req.height));
        guard();
        return send({ id, type: 'image', image });
      }
      case 'unpack': {
        progress(0, 1, '開いています');
        try {
          const r = await unpackCharacter(req.bytes, deps.png);
          guard();
          return send({ id, type: 'unpacked', character: r.character, template: r.template, motions: r.motions, ...(r.sounds.length ? { sounds: r.sounds } : {}) });
        } catch (e) {
          if (e instanceof RigError) throw e;
          console.error('[rig-worker]', e);
          throw new RigError('bad_file', 'キャラクターのファイルとして読めませんでした');
        }
      }
    }
  }

  return {
    async handle(req: RigRequest): Promise<void> {
      if (req.type === 'cancel') { running.get(req.target)?.abort(); return; }
      const ctl = new AbortController();
      running.set(req.id, ctl);
      try {
        await run(req, ctl.signal);
      } catch (e) {
        try { send(toError(req.id, e)); } catch (e2) { console.error('[rig-worker]', e2); }
      } finally {
        running.delete(req.id);
      }
    },
  };
}
