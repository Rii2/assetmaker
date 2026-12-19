// 書き出しの実行（sheet・frames・gif・apng）。骨の計算と描画は ExportEngine として受け取る。
import type { RGBAImage } from '../../core/types.ts';
import { RigError } from '../types.ts';
import type {
  AutoMotion, DrawItem, FramePose, PngCodec, Rect, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigExportMeasure,
  RigTemplate, SolvedPose,
} from '../types.ts';
import { assembleApng } from './apng.ts';
import { encodeGif } from './gif.ts';
import { layoutSheet, packSheet, sheetJson } from './sheet.ts';
import type { SheetTag } from './sheet.ts';

/** 本物は ENGINE と IMPORT の関数。試験では偽物を渡す。 */
export interface ExportEngine {
  bake(c: RigCharacter, t: RigTemplate, a: RigAnimation, fps: number, m: AutoMotion): FramePose[];
  solve(c: RigCharacter, t: RigTemplate, pose: FramePose): SolvedPose;
  itemsBounds(items: readonly DrawItem[]): Rect | null;
  render(items: readonly DrawItem[], region: Rect, opt: { scale: number; flipX: boolean; background: [number, number, number] | null }): RGBAImage;
  applySkin(c: RigCharacter, skinId: string): RigCharacter;
}

const MAX_CELL = 4096;
const MAX_PIXELS = 100_000_000;
const SUPPORTED = ['sheet', 'frames', 'gif', 'apng'];

interface Group { skinName: string | null; c: RigCharacter; anim: RigAnimation; solved: SolvedPose[] }
interface Plan { groups: Group[]; region: Rect | null; cellW: number; cellH: number; frames: number; skins: (string | null)[] }

const safe = (s: string) => (s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+$/, '_') || '_');
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const cancelled = () => new RigError('cancelled', '書き出しを止めました');

function assertKind(job: RigExportJob): void {
  if (!SUPPORTED.includes(job.kind)) throw new RigError('unsupported', `この種類（${job.kind}）はここでは書き出せません`);
}

function plan(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine, signal?: AbortSignal): Plan {
  assertKind(job);
  const chosen: RigAnimation[] = [];
  for (const id of job.animIds) {
    const a = anims.find((x) => x.id === id);
    if (!a) throw new RigError('empty', `アニメーション「${id}」が見つかりません`);
    chosen.push(a);
  }
  if (chosen.length === 0) throw new RigError('empty', '書き出すアニメーションを選んでください');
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
      for (const pose of e.bake(cs, t, a, job.fps, job.auto)) {
        const s = e.solve(cs, t, pose);
        solved.push(s);
        const b = e.itemsBounds(s.items);
        if (b) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
      }
      frames += solved.length;
      groups.push({ skinName: sk.name, c: cs, anim: a, solved });
    }
  }
  const region: Rect | null = x1 > x0 && y1 > y0 ? { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1) - Math.floor(x0), h: Math.ceil(y1) - Math.floor(y0) } : null;
  const pad = Math.max(0, Math.round(job.padding));
  return {
    groups, region, frames, skins: skinSets.map((s) => s.name),
    cellW: region ? Math.ceil(region.w * job.scale) + pad * 2 : 0, cellH: region ? Math.ceil(region.h * job.scale) + pad * 2 : 0,
  };
}

function baseNames(c: RigCharacter, skins: (string | null)[]): string[] {
  const used = new Set<string>();
  return skins.map((s) => {
    const b = safe(c.name) + (s === null ? '' : '_' + safe(s));
    let n = b, i = 2;
    while (used.has(n)) n = `${b}_${i++}`;
    used.add(n);
    return n;
  });
}

function measureOf(job: RigExportJob, p: Plan, c: RigCharacter): RigExportMeasure {
  const bases = baseNames(c, p.skins);
  const sheets: { name: string; w: number; h: number }[] = [];
  let tooBig = p.cellW > MAX_CELL || p.cellH > MAX_CELL || p.frames * p.cellW * p.cellH > MAX_PIXELS;
  let files = 0;
  const skinCount = p.skins.length;
  const per = p.groups.length / skinCount;
  const addSheet = (name: string, count: number) => {
    const l = layoutSheet(count, p.cellW, p.cellH, job.maxSheet);
    if (!l) { tooBig = true; sheets.push({ name, w: p.cellW * count, h: p.cellH }); } else sheets.push({ name, w: l.w, h: l.h });
  };
  if (job.kind === 'sheet') {
    p.skins.forEach((_, si) => {
      const gs = p.groups.slice(si * per, (si + 1) * per);
      if (job.sheetLayout === 'all-in-one') addSheet(`${bases[si]}.png`, gs.reduce((n, g) => n + g.solved.length, 0));
      else for (const g of gs) addSheet(`${bases[si]}_${safe(g.anim.id)}.png`, g.solved.length);
    });
    files = sheets.length * 2;
  } else if (job.kind === 'frames') files = p.frames;
  else files = p.groups.length;
  return { frames: p.frames, cellW: p.cellW, cellH: p.cellH, sheets, files, tooBig };
}

/** 描かずに見積もる（itemsBounds の和だけ。詰める前なので実際より少し大きいことがある）。 */
export function measureExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine): RigExportMeasure {
  return measureOf(job, plan(job, c, t, anims, e), c);
}

/** 切り出して余白を足す。fill = null なら透明。 */
function cropPad(img: RGBAImage, bx: number, by: number, bw: number, bh: number, pad: number, fill: [number, number, number] | null): RGBAImage {
  const w = bw + pad * 2, h = bh + pad * 2;
  const data = new Uint8ClampedArray(w * h * 4);
  if (fill) for (let i = 0; i < data.length; i += 4) { data[i] = fill[0]; data[i + 1] = fill[1]; data[i + 2] = fill[2]; data[i + 3] = 255; }
  for (let y = 0; y < bh; y++) data.set(img.data.subarray(((by + y) * img.width + bx) * 4, ((by + y) * img.width + bx + bw) * 4), ((y + pad) * w + pad) * 4);
  return { data, width: w, height: h };
}

export async function runExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine, png: PngCodec,
  hooks?: { onProgress?(done: number, total: number, label: string): void; signal?: AbortSignal }): Promise<RigExportFile[]> {
  const signal = hooks?.signal;
  if (signal?.aborted) throw cancelled();
  const p = plan(job, c, t, anims, e, signal);
  const m = measureOf(job, p, c);
  if (m.tooBig) throw new RigError('too_large', '大きすぎて書き出せません（コマの大きさ・枚数・シートの上限を見直してください）');
  if (!p.region) throw new RigError('empty', '描く物がありません');
  const region = p.region;
  const pad = Math.max(0, Math.round(job.padding));
  const bg = job.background;

  // 1) 全コマを描く。
  const rendered: RGBAImage[][] = [];
  let done = 0;
  for (const g of p.groups) {
    const list: RGBAImage[] = [];
    for (const s of g.solved) {
      if (signal?.aborted) throw cancelled();
      list.push(e.render(s.items, region, { scale: job.scale, flipX: job.flipX, background: bg }));
      hooks?.onProgress?.(++done, p.frames, g.skinName ? `${g.skinName} / ${g.anim.name}` : g.anim.name);
      await tick();
    }
    rendered.push(list);
  }
  if (signal?.aborted) throw cancelled();
  const rw = rendered[0][0].width, rh = rendered[0][0].height;
  for (const l of rendered) for (const f of l) if (f.width !== rw || f.height !== rh) throw new RigError('internal', '描いたコマの大きさが揃っていません');

  // 2) 実際の α の和まで詰める（背景色があるときは詰めない）。
  let bx = 0, by = 0, bw = rw, bh = rh;
  if (!bg) {
    let x0 = rw, y0 = rh, x1 = -1, y1 = -1;
    for (const l of rendered) for (const f of l) {
      const d = f.data;
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        if (d[(y * rw + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    }
    if (x1 < 0) throw new RigError('empty', '描く物がありません');
    bx = x0; by = y0; bw = x1 - x0 + 1; bh = y1 - y0 + 1;
  }
  const cells = rendered.map((l) => l.map((f) => cropPad(f, bx, by, bw, bh, pad, bg)));
  const cellW = bw + pad * 2, cellH = bh + pad * 2;
  const root = c.joints.root ?? { x: 0, y: 0 };
  const rootX = (root.x - region.x) * job.scale;
  const origin = { x: (job.flipX ? rw - rootX : rootX) - bx + pad, y: (root.y - region.y) * job.scale - by + pad };

  // 3) 種類ごとに組む。
  const files: RigExportFile[] = [];
  const bases = baseNames(c, p.skins);
  const per = p.groups.length / p.skins.length;
  const fps = job.fps;
  const delayMs = 1000 / fps;
  for (let si = 0; si < p.skins.length; si++) {
    const base = bases[si];
    const skin = p.skins[si];
    const idxs = Array.from({ length: per }, (_, k) => si * per + k);
    if (job.kind === 'sheet') {
      const emit = async (name: string, ids: number[]) => {
        const frames: RGBAImage[] = [], names: string[] = [], tags: SheetTag[] = [];
        for (const gi of ids) {
          const g = p.groups[gi], id = safe(g.anim.id);
          tags.push({ name: g.anim.id, from: frames.length, to: frames.length + cells[gi].length - 1, loop: g.anim.loop });
          cells[gi].forEach((f, k) => { names.push(`${id}_${String(k + 1).padStart(4, '0')}`); frames.push(f); });
        }
        const l = layoutSheet(frames.length, cellW, cellH, job.maxSheet);
        if (!l) throw new RigError('too_large', 'シートが上限に入りません');
        const img = packSheet(frames, cellW, cellH, l.cols);
        files.push({ name: `${name}.png`, data: await png.encode(img) });
        const json = sheetJson({ image: `${name.split('/').pop()}.png`, w: l.w, h: l.h, cellW, cellH, cols: l.cols, count: frames.length, fps, tags, names, origin, character: c.name, skin, scale: job.scale });
        files.push({ name: `${name}.json`, data: new TextEncoder().encode(json) });
      };
      if (job.sheetLayout === 'all-in-one') await emit(base, idxs);
      else for (const gi of idxs) await emit(`${base}_${safe(p.groups[gi].anim.id)}`, [gi]);
    } else {
      for (const gi of idxs) {
        const g = p.groups[gi], id = safe(g.anim.id), fr = cells[gi];
        if (signal?.aborted) throw cancelled();
        if (job.kind === 'frames') {
          for (let k = 0; k < fr.length; k++) files.push({ name: `${base}/${id}/${id}_${String(k + 1).padStart(4, '0')}.png`, data: await png.encode(fr[k]) });
        } else if (job.kind === 'gif') {
          files.push({ name: `${base}_${id}.gif`, data: encodeGif(fr, { delayMs, loop: g.anim.loop }) });
        } else {
          const pngs: Uint8Array[] = [];
          for (const f of fr) pngs.push(await png.encode(f));
          files.push({ name: `${base}_${id}_apng.png`, data: assembleApng(pngs, { delayMs, loop: g.anim.loop }) });
        }
      }
    }
  }
  return files;
}
