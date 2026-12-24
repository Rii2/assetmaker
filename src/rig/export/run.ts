// 書き出しの実行（sheet・frames・gif・apng）。骨の計算と描画は ExportEngine として受け取る。
import type { RGBAImage } from '../../core/types.ts';
import { RigError } from '../types.ts';
import type {
  AutoMotion, DrawItem, FramePose, PngCodec, Rect, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigExportMeasure, RigExportSound,
  RigTemplate, SolvedPose,
} from '../types.ts';
import { assembleApng } from './apng.ts';
import { encodeGif } from './gif.ts';
import { layoutSheet, sheetJson } from './sheet.ts';
import type { SheetTag } from './sheet.ts';
import { motionLabels, safeName } from './names.ts';
import { godotTres, godotTscn, sheetCapacity } from './godot.ts';
import type { VideoFactory } from './video.ts';
import { readAhead } from '../anim.ts';
import { frameEvents } from './events.ts';
import { motionSound } from './sound.ts';
import { trimPacker } from './trim.ts';

/** 本物は ENGINE と IMPORT の関数。試験では偽物を渡す。 */
export interface ExportEngine {
  bake(c: RigCharacter, t: RigTemplate, a: RigAnimation, fps: number, m: AutoMotion): FramePose[];
  solve(c: RigCharacter, t: RigTemplate, pose: FramePose): SolvedPose;
  itemsBounds(items: readonly DrawItem[]): Rect | null;
  render(items: readonly DrawItem[], region: Rect, opt: { scale: number; flipX: boolean; background: [number, number, number] | null }): RGBAImage;
  applySkin(c: RigCharacter, skinId: string): RigCharacter;
}

const MAX_CELL = 4096;
/** 全部のコマの画素の合計。描いたコマは 1 枚ずつ行き先へ移して手放すので記憶ではなく時間の上限（動きを全部選んだ既定の書き出し = 40 種あまりが入る所）。 */
const MAX_PIXELS = 600_000_000;
/** GIF は 1 つの動きのコマを全部持ってから色を決めるので、動きごとの上限も見る。 */
const MAX_GIF_PIXELS = 100_000_000;
const SUPPORTED = ['sheet', 'frames', 'gif', 'apng', 'mp4', 'webm', 'godot'];
/** GIF の時間は 1/100 秒きざみ。50 コマ／秒より速くは並べられない。 */
const GIF_MAX_FPS = 50;
const fpsOf = (job: RigExportJob): number => (job.kind === 'gif' && job.fps > GIF_MAX_FPS ? GIF_MAX_FPS : job.fps);
/** 詰めたシートを作るか（シートだけ）。 */
const trims = (job: RigExportJob): boolean => job.kind === 'sheet' && job.trim === true;

interface Group { label: string; skinName: string | null; c: RigCharacter; anim: RigAnimation; solved: SolvedPose[] }
interface Plan { groups: Group[]; region: Rect | null; cellW: number; cellH: number; frames: number; skins: (string | null)[] }

const safe = safeName;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const cancelled = () => new RigError('cancelled', '書き出しを止めました');

function assertKind(job: RigExportJob): void {
  if (!SUPPORTED.includes(job.kind)) throw new RigError('unsupported', `この種類（${job.kind}）はここでは書き出せません`);
}

function plan(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine, signal?: AbortSignal): Plan {
  assertKind(job);
  const chosen: RigAnimation[] = [];
  for (const id of Array.from(new Set(job.animIds))) {
    const a = anims.find((x) => x.id === id);
    if (!a) throw new RigError('empty', `アニメーション「${id}」が見つかりません`);
    chosen.push(a);
  }
  if (chosen.length === 0) throw new RigError('empty', '書き出すアニメーションを選んでください');
  const labels = motionLabels(chosen);
  // Godot は今までどおり（契約 §13.7 が足すのは、画像・GIF・APNG・シート・動画）
  const read = new Map(chosen.map((a) => [a, job.kind === 'godot' ? a : readAhead(a, fpsOf(job))]));
  const skinSets: { id: string | null; name: string | null }[] = job.skinIds.length === 0
    ? [{ id: null, name: null }]
    : job.skinIds.map((id) => ({ id, name: c.skins.find((s) => s.id === id)?.name ?? id }));
  const groups: Group[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, frames = 0;
  for (const sk of skinSets) {
    const cs = sk.id === null ? c : e.applySkin(c, sk.id);
    for (const a of chosen) {
      if (signal?.aborted) throw cancelled();
      const solved: SolvedPose[] = [];
      for (const pose of e.bake(cs, t, read.get(a)!, fpsOf(job), job.auto)) {
        const s = e.solve(cs, t, pose);
        solved.push(s);
        const b = e.itemsBounds(s.items);
        if (b) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
      }
      frames += solved.length;
      groups.push({ label: labels.get(a.id) ?? safe(a.id), skinName: sk.name, c: cs, anim: a, solved });
    }
  }
  const region: Rect | null = x1 > x0 && y1 > y0 ? { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1) - Math.floor(x0), h: Math.ceil(y1) - Math.floor(y0) } : null;
  const pad = Math.max(0, Math.round(job.padding));
  return {
    groups, region, frames, skins: skinSets.map((s) => s.name),
    cellW: region ? Math.max(1, Math.round(region.w * job.scale)) + pad * 2 : 0, cellH: region ? Math.max(1, Math.round(region.h * job.scale)) + pad * 2 : 0,
  };
}

/** スキンごとの基の名前。大文字小文字だけ違う名前も重なり（Windows で展開すると上書きになる）として _2・_3… を付ける。 */
function baseNames(c: RigCharacter, skins: (string | null)[]): string[] {
  const used = new Set<string>();
  return skins.map((s) => {
    const b = safe(c.name) + (s === null ? '' : '_' + safe(s));
    let n = b, i = 2;
    while (used.has(n.toLowerCase())) n = `${b}_${i++}`;
    used.add(n.toLowerCase());
    return n;
  });
}

/** 動きごとのファイルの幹（`${base}_${label}`）。書き出し全体で重なったら（大文字小文字は同じ扱い）_2・_3… を付ける。シートの JSON が指す画像の名前もこれ。 */
function groupStems(groups: readonly { label: string }[], bases: readonly string[], per: number): string[] {
  const used = new Set<string>(bases.map((b) => b.toLowerCase()));
  return groups.map((g, gi) => {
    const b = `${bases[Math.floor(gi / per)]}_${g.label}`;
    let n = b, i = 2;
    while (used.has(n.toLowerCase())) n = `${b}_${i++}`;
    used.add(n.toLowerCase());
    return n;
  });
}

/**
 * Godot のシートの名前を配る。1 枚目は <基>.png・2 枚目からは <基>_2.png…。ほかのスキンの基（「赤」と「赤_2」など）や配った名前とは重ねない。
 * 見積もりと書き出しで同じ名前になるよう、どちらもスキンの順・シートの順に 1 回ずつ呼ぶ。
 */
function godotSheetNamer(bases: readonly string[]): (base: string, k: number) => string {
  const used = new Set<string>(bases.map((b) => b.toLowerCase()));
  return (base, k) => {
    if (k === 0) return `${base}.png`;
    let i = k + 1;
    while (used.has(`${base}_${i}`.toLowerCase())) i++;
    used.add(`${base}_${i}`.toLowerCase());
    return `${base}_${i}.png`;
  };
}

function measureOf(job: RigExportJob, p: Plan, c: RigCharacter): RigExportMeasure {
  const bases = baseNames(c, p.skins);
  const stems = groupStems(p.groups, bases, p.groups.length / p.skins.length);
  const sheets: { name: string; w: number; h: number }[] = [];
  let tooBig = p.cellW > MAX_CELL || p.cellH > MAX_CELL || p.frames * p.cellW * p.cellH > MAX_PIXELS
    || (job.kind === 'gif' && p.groups.some((g) => g.solved.length * p.cellW * p.cellH > MAX_GIF_PIXELS));
  let files = 0;
  const skinCount = p.skins.length;
  const per = p.groups.length / skinCount;
  const addSheet = (name: string, count: number) => {
    const l = layoutSheet(count, p.cellW, p.cellH, job.maxSheet);
    if (l) sheets.push({ name, w: l.w, h: l.h });
    // 詰めたシートは描くまで大きさが分からない。マス目で入らなくても、詰めれば入ることがある（入らなければ run が too_large）
    else if (trims(job)) sheets.push({ name, w: job.maxSheet, h: job.maxSheet });
    else { tooBig = true; sheets.push({ name, w: p.cellW * count, h: p.cellH }); }
  };
  if (job.kind === 'sheet') {
    p.skins.forEach((_, si) => {
      const gs = p.groups.slice(si * per, (si + 1) * per);
      if (job.sheetLayout === 'all-in-one') addSheet(`${bases[si]}.png`, gs.reduce((n, g) => n + g.solved.length, 0));
      else gs.forEach((g, k) => addSheet(`${stems[si * per + k]}.png`, g.solved.length));
    });
    files = sheets.length * 2;
  } else if (job.kind === 'godot') {
    // スキンごとに、全アニメーションのコマを順にシートへ（1 枚に入らなければ複数枚）+ .tres + .tscn
    const cap = sheetCapacity(p.cellW, p.cellH, job.maxSheet);
    const sheetName = godotSheetNamer(bases);
    p.skins.forEach((_, si) => {
      const total = p.groups.slice(si * per, (si + 1) * per).reduce((n, g) => n + g.solved.length, 0);
      if (cap < 1) { tooBig = true; sheets.push({ name: `${bases[si]}.png`, w: p.cellW, h: p.cellH }); return; }
      for (let k = 0, left = total; left > 0; k++) {
        const n = Math.min(cap, left); left -= n;
        const l = layoutSheet(n, p.cellW, p.cellH, job.maxSheet);
        const name = sheetName(bases[si], k);
        if (!l) { tooBig = true; sheets.push({ name, w: p.cellW * n, h: p.cellH }); } else sheets.push({ name, w: l.w, h: l.h });
      }
    });
    files = sheets.length + p.skins.length * 2;
  } else if (job.kind === 'frames') files = p.frames;
  else files = p.groups.length;
  return { frames: p.frames, cellW: p.cellW, cellH: p.cellH, sheets, files, tooBig };
}

/** 描かずに見積もる（itemsBounds の和 + 余白。runExport の結果と大きさ・ファイル数が一致する）。 */
export function measureExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine): RigExportMeasure {
  return measureOf(job, plan(job, c, t, anims, e), c);
}

/** 余白を足す（背景色があるときは余白もその色）。 */
function padCell(img: RGBAImage, pad: number, fill: [number, number, number] | null): RGBAImage {
  if (pad === 0) return img;
  const w = img.width + pad * 2, h = img.height + pad * 2;
  const data = new Uint8ClampedArray(w * h * 4);
  if (fill) for (let i = 0; i < data.length; i += 4) { data[i] = fill[0]; data[i + 1] = fill[1]; data[i + 2] = fill[2]; data[i + 3] = 255; }
  for (let y = 0; y < img.height; y++) data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), ((y + pad) * w + pad) * 4);
  return { data, width: w, height: h };
}

export async function runExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine, png: PngCodec,
  hooks?: { onProgress?(done: number, total: number, label: string): void; signal?: AbortSignal; video?: VideoFactory; onNote?(text: string): void; /** 動画に入れる音（pro-contract.md §9）。 */ sounds?: readonly RigExportSound[] }): Promise<RigExportFile[]> {
  const signal = hooks?.signal;
  if (signal?.aborted) throw cancelled();
  const p = plan(job, c, t, anims, e, signal);
  const m = measureOf(job, p, c);
  if (m.tooBig) throw new RigError('too_large', '大きすぎて書き出せません（コマの大きさ・枚数・シートの上限を見直してください）');
  if (!p.region) throw new RigError('empty', '描く物がありません');
  if ((job.kind === 'mp4' || job.kind === 'webm') && !hooks?.video) throw new RigError('unsupported', 'この環境では動画を作れません');
  const region = p.region;
  const pad = Math.max(0, Math.round(job.padding));
  const bg = job.background;
  const cellW = p.cellW, cellH = p.cellH;
  const W = cellW - pad * 2, H = cellH - pad * 2;
  const root = c.joints.root ?? { x: 0, y: 0 };
  const rootX = (root.x - region.x) * (W / region.w);
  const origin = { x: (job.flipX ? W - rootX : rootX) + pad, y: (root.y - region.y) * (H / region.h) + pad };

  // コマは 1 枚描くたびに行き先（シート・符号化器・PNG）へ移して、描いた元を持ち続けない。
  let done = 0;
  const drawCell = async (g: Group, s: SolvedPose): Promise<RGBAImage> => {
    if (signal?.aborted) throw cancelled();
    const img = e.render(s.items, region, { scale: job.scale, flipX: job.flipX, background: bg });
    if (img.width !== W || img.height !== H) throw new RigError('internal', '描いたコマの大きさが見積もりと違います');
    const cell = padCell(img, pad, bg);
    hooks?.onProgress?.(++done, p.frames, g.skinName ? `${g.skinName} / ${g.anim.name}` : g.anim.name);
    await tick();
    return cell;
  };

  const files: RigExportFile[] = [];
  const bases = baseNames(c, p.skins);
  const per = p.groups.length / p.skins.length;
  const stems = groupStems(p.groups, bases, per);
  const sheetName = godotSheetNamer(bases);
  const fps = fpsOf(job);
  if (fps !== job.fps) hooks?.onNote?.(`GIF は 1/100 秒きざみなので、${job.fps} コマではなく ${fps} コマで作りました`);
  const delayMs = 1000 / fps;
  for (let si = 0; si < p.skins.length; si++) {
    const base = bases[si];
    const skin = p.skins[si];
    const idxs = Array.from({ length: per }, (_, k) => si * per + k);
    if (job.kind === 'sheet') {
      const emit = async (name: string, ids: number[]) => {
        const names: string[] = [], tags: SheetTag[] = [];
        let count = 0;
        for (const gi of ids) {
          const g = p.groups[gi], id = g.label;
          tags.push({ name: g.label, from: count, to: count + g.solved.length - 1, loop: g.anim.loop });
          g.solved.forEach((_, k) => names.push(`${id}_${String(k + 1).padStart(4, '0')}`));
          count += g.solved.length;
        }
        const events = ids.flatMap((gi) => { const g = p.groups[gi]; return frameEvents(g.c, t, g.anim, g.solved.length, fps).map((x) => ({ anim: g.label, ...x })); });
        let sheet: RGBAImage, cols = 1, trimmed;
        if (trims(job)) {
          // 持つのは、切ったあとの違う絵だけ
          const packer = trimPacker(job.maxSheet);
          for (const gi of ids) for (const s of p.groups[gi].solved) packer.add(await drawCell(p.groups[gi], s));
          ({ sheet, frames: trimmed } = packer.finish());
        } else {
          const l = layoutSheet(count, cellW, cellH, job.maxSheet);
          if (!l) throw new RigError('too_large', 'シートが上限に入りません');
          // シート 1 枚 + コマ 1 枚だけが同時に載る
          sheet = { data: new Uint8ClampedArray(l.w * l.h * 4), width: l.w, height: l.h };
          cols = l.cols;
          let i = 0;
          for (const gi of ids) for (const s of p.groups[gi].solved) {
            const cell = await drawCell(p.groups[gi], s);
            const ox = (i % l.cols) * cellW, oy = Math.floor(i / l.cols) * cellH;
            for (let y = 0; y < cellH; y++) sheet.data.set(cell.data.subarray(y * cellW * 4, (y + 1) * cellW * 4), ((oy + y) * l.w + ox) * 4);
            i++;
          }
        }
        files.push({ name: `${name}.png`, data: await png.encode(sheet) });
        const json = sheetJson({ image: `${name.split('/').pop()}.png`, w: sheet.width, h: sheet.height, cellW, cellH, cols, count, fps, tags, names, origin, character: c.name, skin, scale: job.scale, trimmed, events });
        files.push({ name: `${name}.json`, data: new TextEncoder().encode(json) });
      };
      if (job.sheetLayout === 'all-in-one') await emit(base, idxs);
      else for (const gi of idxs) await emit(stems[gi], [gi]);
    } else if (job.kind === 'godot') {
      // 全アニメーションのコマを順に cap 枚ずつシートへ。シート 1 枚 + コマ 1 枚だけが同時に載る
      const cap = sheetCapacity(cellW, cellH, job.maxSheet);
      const total = idxs.reduce((n, gi) => n + p.groups[gi].solved.length, 0);
      const sheetNames: string[] = []; const cols: number[] = [];
      const queue: { g: Group; s: SolvedPose }[] = [];
      for (const gi of idxs) for (const s of p.groups[gi].solved) queue.push({ g: p.groups[gi], s });
      for (let k = 0, at = 0; at < total; k++) {
        const n = Math.min(cap, total - at);
        const l = layoutSheet(n, cellW, cellH, job.maxSheet);
        if (!l) throw new RigError('too_large', 'シートが上限に入りません');
        const sheet: RGBAImage = { data: new Uint8ClampedArray(l.w * l.h * 4), width: l.w, height: l.h };
        for (let i = 0; i < n; i++) {
          const q = queue[at + i];
          const cell = await drawCell(q.g, q.s);
          const ox = (i % l.cols) * cellW, oy = Math.floor(i / l.cols) * cellH;
          for (let y = 0; y < cellH; y++) sheet.data.set(cell.data.subarray(y * cellW * 4, (y + 1) * cellW * 4), ((oy + y) * l.w + ox) * 4);
        }
        const nm = sheetName(base, k);
        files.push({ name: nm, data: await png.encode(sheet) });
        sheetNames.push(nm); cols.push(l.cols);
        at += n;
      }
      const tres = godotTres({ sheets: sheetNames, cellW, cellH, cols, perSheet: cap, anims: idxs.map((gi) => ({ id: p.groups[gi].label, fps, loop: p.groups[gi].anim.loop, count: p.groups[gi].solved.length })) });
      files.push({ name: `${base}.tres`, data: new TextEncoder().encode(tres) });
      const events = idxs.map((gi) => { const g = p.groups[gi]; return { anim: g.label, events: frameEvents(g.c, t, g.anim, g.solved.length, fps) }; });
      const tscn = godotTscn({ name: base, tres: `${base}.tres`, first: p.groups[idxs[0]].label, cellW, cellH, origin, events });
      files.push({ name: `${base}.tscn`, data: new TextEncoder().encode(tscn) });
    } else {
      for (const gi of idxs) {
        const g = p.groups[gi], id = g.label;
        if (job.kind === 'frames') {
          let k = 0;
          // toonz: 名前.0001.png（OpenToonz・Tahoma2D は「名前..png」の 1 つの連番として読む）
          const sep = job.frameNames === 'toonz' ? '.' : '_';
          for (const s of g.solved) files.push({ name: `${base}/${id}/${id}${sep}${String(++k).padStart(4, '0')}.png`, data: await png.encode(await drawCell(g, s)) });
        } else if (job.kind === 'mp4' || job.kind === 'webm') {
          let sink;
          const audio = motionSound(hooks?.sounds, g.anim, g.solved.length, fps);
          try {
            sink = await hooks!.video!({ format: job.kind, fps, width: cellW, height: cellH, alpha: bg === null, background: bg ?? [255, 255, 255], ...(audio ? { audio } : {}) });
          } catch (e) {
            throw new RigError('unsupported', e instanceof Error ? e.message : '動画を作れません');
          }
          try {
            for (const s of g.solved) await sink.add(await drawCell(g, s));
            const v = await sink.finish();
            for (const n of v.notes) hooks?.onNote?.(n);
            if (job.kind === 'mp4' && bg === null) hooks?.onNote?.('MP4 は透明を使えないので、背景を白で塗りました');
            files.push({ name: `${stems[gi]}.${job.kind}`, data: v.data });
          } catch (e) {
            sink.close();
            if (e instanceof RigError) throw e;
            throw new RigError('internal', `動画を作れませんでした（${e instanceof Error ? e.message : String(e)}）`);
          }
        } else if (job.kind === 'gif') {
          const fr: RGBAImage[] = [];
          for (const s of g.solved) fr.push(await drawCell(g, s));
          files.push({ name: `${stems[gi]}.gif`, data: encodeGif(fr, { delayMs, loop: g.anim.loop }) });
        } else {
          const pngs: Uint8Array[] = [];
          for (const s of g.solved) pngs.push(await png.encode(await drawCell(g, s)));
          files.push({ name: `${stems[gi]}_apng.png`, data: assembleApng(pngs, { delayMs, loop: g.anim.loop }) });
        }
      }
    }
  }
  return files;
}
