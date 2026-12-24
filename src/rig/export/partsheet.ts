// パーツ別のシート（実行時に重ねるアバター用）。形式は docs/assetmaker/game-contract.md §4。
// スロットごとに、同じ並びのコマを 1 枚の PNG にする。替えの絵（髪型・服）はファイルを差し替えるだけで、位置も動きもそろう。
// どのスロットも「同じ姿勢」から描く（体の動き・揺れ・接地は最初の見た目で 1 回だけ計算する）ので、重ねてもずれない。
import type { RGBAImage } from '../../core/types.ts';
import { applySkin, setActive } from '../character.ts';
import { slotPoseOf } from '../family.ts';
import { readAhead } from '../anim.ts';
import { bakeFrames } from '../auto.ts';
import { itemsBounds, renderFrame } from '../raster.ts';
import { solve } from '../skeleton.ts';
import { RigError } from '../types.ts';
import type { DrawItem, FramePose, RigAnimation, RigCharacter, RigExportJob, RigTemplate, Rect } from '../types.ts';
import { frameEvents } from './events.ts';
import { blit, tagOf, uniqueName, wearLook } from './look.ts';
import type { Look } from './look.ts';
import { motionLabels, safeName } from './names.ts';
import { layoutSheet } from './sheet.ts';

export const PARTS_FORMAT = 'assetmaker-parts';
export const PARTS_VERSION = 1;

export interface PartsDoc {
  format: typeof PARTS_FORMAT;
  version: typeof PARTS_VERSION;
  name: string;
  fps: number;
  /** 絵の縮尺（書き出しの画素 ÷ キャンバスの画素）。 */
  scale: number;
  frames: number;
  motions: { id: string; name: string; from: number; to: number; loop: boolean; events?: { frame: number; name: string }[] }[];
  /** 奥 → 手前の順。 */
  slots: {
    id: string; name: string;
    /** 1 コマの大きさと、足もとから見た左上の位置（画素）。 */
    w: number; h: number; x: number; y: number;
    cols: number;
    variants: { name: string; image: string }[];
    /** 最初に出す variants の番号（-1 = 出さない）。 */
    use: number;
  }[];
  skins: { id: string; name: string; pick: Record<string, number> }[];
  /** 重なり順が slots の並びと違うコマの範囲（from〜to・slots の番号の並び）。 */
  order: { from: number; to: number; slots: number[] }[];
}

interface Sheet { slot: number; variant: number; name: string; region: Rect; items: (DrawItem | null)[]; cols: number; rows: number; w: number; h: number }
export interface PartsPlan { doc: PartsDoc; sheets: Sheet[]; scale: number; pad: number }

/** 描かずに、コマの並びと大きさを決める。dir = 絵を入れるフォルダの名前。 */
export function planParts(o: { job: RigExportJob; character: RigCharacter; template: RigTemplate; anims: readonly RigAnimation[]; look: Look; dir: string }): PartsPlan {
  const { job, template: t, anims, look, dir } = o;
  const c = wearLook(o.character, look);
  const s = job.scale, pad = Math.max(1, Math.round(job.padding));
  const labels = motionLabels(anims);
  const poses: FramePose[] = [];
  const motions: PartsDoc['motions'] = [];
  for (const a of anims) {
    const list = bakeFrames(c, t, readAhead(a, job.fps), job.fps, job.auto);
    const events = frameEvents(c, t, a, list.length, job.fps).map((e) => ({ frame: e.frame, name: e.name }));
    motions.push({ id: labels.get(a.id) ?? a.id, name: a.name, from: poses.length, to: poses.length + list.length - 1, loop: a.loop, ...(events.length ? { events } : {}) });
    poses.push(...list);
  }
  const root = c.joints.root ?? t.joints.root ?? { x: 0, y: 0 };
  const used = new Set<string>();
  const sheets: Sheet[] = [];
  const slots: PartsDoc['slots'] = [];
  /** スロット → 絵の id → variants の番号（スキンの組を直すのに使う）。 */
  const numberOf: Map<string, number>[] = [];
  const worn = look.skins.length ? look.skins.map((k) => applySkin(o.character, k.id)) : [o.character];
  look.slots.forEach((x, si) => {
    const content = c.slots[x.def.id];
    // 閉じ目・開いた口や、口の形・名前で指す絵は、動きの中で勝手に替わるので、選ぶ絵の一覧には出さない（スキンが選んでいる物と、全部の絵を入れる時の印の無い物は出す）
    const picked = new Set([x.use, ...look.skins.map((k) => k.pick[x.def.id])]);
    const now = new Set(worn.map((w) => { const q = w.slots[x.def.id]; return q && q.active >= 0 ? q.variants[q.active]?.id : undefined; }));
    const list = x.images.filter((v) => picked.has(v.id) || (tagOf(v) === null && (job.allVariants === true || now.has(v.id))));
    const rows = (list.length ? list : x.images).map((v) => {
      const cv = setActive(c, x.def.id, content.variants.findIndex((q) => q.id === v.id));
      return { v, items: poses.map((p) => solve(cv, t, p).items.find((it) => it.slot === x.def.id) ?? null) };
    });
    const b = itemsBounds(rows.flatMap((r) => r.items.filter((it): it is DrawItem => it !== null)));
    if (!b) return;
    // 書き出しの画素の格子にそろえる（どのスロットも同じ格子なので、重ねたときに半画素ずれない）
    const x0 = Math.floor((b.x - root.x) * s) - pad, y0 = Math.floor((b.y - root.y) * s) - pad;
    const w = Math.ceil((b.x + b.w - root.x) * s) + pad - x0, h = Math.ceil((b.y + b.h - root.y) * s) + pad - y0;
    const l = layoutSheet(poses.length, w, h, job.maxSheet);
    if (!l) throw new RigError('too_large', `「${x.label}」のシートが上限に入りません。大きさかコマ数を下げてください`);
    const map = new Map<string, number>();
    const variants = rows.map((r, vi) => {
      const name = `${dir}/${uniqueName(used, safeName(`${x.def.id}_${r.v.name}`))}.png`;
      map.set(r.v.id, vi);
      sheets.push({ slot: si, variant: vi, name, region: { x: root.x + x0 / s, y: root.y + y0 / s, w: w / s, h: h / s }, items: r.items, cols: l.cols, rows: l.rows, w, h });
      return { name: r.v.name, image: name };
    });
    numberOf.push(map);
    slots.push({ id: x.def.id, name: x.label, w, h, x: x0, y: y0, cols: l.cols, variants, use: x.use === null ? -1 : map.get(x.use) ?? -1 });
  });
  if (slots.length === 0 || poses.length === 0) throw new RigError('empty', '描く物がありません');

  const at = new Map(slots.map((x, i) => [x.id, i]));
  const drawn = slots.map((x) => look.slots.find((q) => q.def.id === x.id)!);
  const order: PartsDoc['order'] = [];
  poses.forEach((p, f) => {
    const idx = drawn.map((x, i) => ({ i, z: x.z + (slotPoseOf(p, x.def)?.z ?? 0) })).sort((a, b) => a.z - b.z || a.i - b.i).map((e) => e.i);
    if (idx.every((v, i) => v === i)) return;
    const last = order[order.length - 1];
    if (last && last.to === f - 1 && last.slots.every((v, i) => v === idx[i])) last.to = f;
    else order.push({ from: f, to: f, slots: idx });
  });
  const skins = look.skins.map((k) => {
    const pick: Record<string, number> = {};
    for (const [slot, id] of Object.entries(k.pick)) {
      const i = at.get(slot);
      if (i === undefined) continue;
      if (id === null) pick[slot] = -1;
      else if (numberOf[i].has(id)) pick[slot] = numberOf[i].get(id)!;
    }
    return { id: k.id, name: k.name, pick };
  });
  return {
    scale: s, pad, sheets,
    doc: { format: PARTS_FORMAT, version: PARTS_VERSION, name: c.name, fps: job.fps, scale: s, frames: poses.length, motions, slots, skins, order },
  };
}

/** シート 1 枚を描く。tick はコマごとに呼ぶ（中止と進み）。 */
export async function drawPartSheet(p: PartsPlan, sh: Sheet, tick: () => Promise<void>): Promise<RGBAImage> {
  const out: RGBAImage = { data: new Uint8ClampedArray(sh.w * sh.cols * sh.h * sh.rows * 4), width: sh.w * sh.cols, height: sh.h * sh.rows };
  for (let f = 0; f < sh.items.length; f++) {
    const it = sh.items[f];
    if (it) {
      const img = renderFrame([it], sh.region, { scale: p.scale });
      if (img.width !== sh.w || img.height !== sh.h) throw new RigError('internal', '描いたコマの大きさが見積もりと違います');
      blit(out, img, (f % sh.cols) * sh.w, Math.floor(f / sh.cols) * sh.h);
    }
    await tick();
  }
  return out;
}

export function partsJson(d: PartsDoc): string {
  const list = (v: readonly unknown[]): string => (v.length ? `[\n  ${v.map((x) => JSON.stringify(x)).join(',\n  ')}\n ]` : '[]');
  const one = Object.entries(d).map(([k, v]) => `${JSON.stringify(k)}: ${Array.isArray(v) ? list(v) : JSON.stringify(v)}`);
  return `{\n ${one.join(',\n ')}\n}\n`;
}
