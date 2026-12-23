// タイムラインの計算（DOM なし）。時刻は全体の秒。
import { effectInfo } from './effects.ts';
import { isLight, lightKindName } from './lights.ts';
import { snapMarks } from './markers.ts';
import { castMotions } from './pose-track.ts';
import { layoutOf } from './timeline.ts';
import type { SceneLayout } from './timeline.ts';
import type { CastMember, SceneProject } from './types.ts';
import type { Pick } from './store.ts';

export type RowKind = 'cuts' | 'camera' | 'lights' | 'effects' | 'item' | 'lines' | 'sounds' | 'music';
export interface TlBlock {
  /** 同じ行の中で決まる鍵。 */
  key: string;
  kind: 'cut' | 'shake' | 'light' | 'effect' | 'item' | 'motion' | 'line' | 'sound' | 'music';
  cutId: string | null;
  id: string;
  /** motion のとき、その持ち主。 */
  itemId?: string;
  start: number;
  end: number;
  label: string;
  /** 右端を引いて長さを変えられる。 */
  resize: boolean;
  move: boolean;
  soundId?: string | null;
  dim?: boolean;
}
export interface TlKey { cutId: string; who: string | null; t: number; at: number; step: boolean }
/** marks = 行の物ではない、吸い付く時刻（目印と拍）。カットの行だけが、在る時だけ持つ。 */
export interface TlRow { kind: RowKind; index: number; label: string; itemId?: string; blocks: TlBlock[]; keys: TlKey[]; marks?: number[] }

const motionNames = new WeakMap<CastMember, Map<string, string>>();
export function motionName(m: CastMember | undefined, id: string | null): string {
  if (!id) return '立つ';
  if (!m) return '動き';
  let map = motionNames.get(m);
  if (!map) { map = new Map(castMotions(m).map((a) => [a.id, a.name])); motionNames.set(m, map); }
  return map.get(id) ?? '（無い動き）';
}

/** 画面に出す行。キャラと絵の行は「各カットの n 番目に置いた物」をそろえて並べる（見出しは今のカットの名前）。 */
export function buildRows(p: SceneProject, cutId: string, layout: SceneLayout = layoutOf(p)): TlRow[] {
  const cuts: TlRow = { kind: 'cuts', index: 0, label: 'カット', blocks: [], keys: [] };
  const cam: TlRow = { kind: 'camera', index: 0, label: 'カメラ', blocks: [], keys: [] };
  /** 照明は、使っているときだけ「各カットの n 番目の照明」の行を出す。 */
  const lights: TlRow[] = Array.from({ length: Math.max(0, ...p.cuts.map((c) => c.lighting?.lights.length ?? 0)) }, (_, i) => ({ kind: 'lights' as const, index: i, label: i ? '' : '照明', blocks: [], keys: [] }));
  /** 重なる効果は 4 行まで分けて並べる（どれも押せるように）。 */
  const effects: TlRow[] = [];
  const lines: TlRow = { kind: 'lines', index: 0, label: 'セリフ', blocks: [], keys: [] };
  const sounds: TlRow = { kind: 'sounds', index: 0, label: '効果音', blocks: [], keys: [] };
  const music: TlRow = { kind: 'music', index: 0, label: 'BGM', blocks: [], keys: [] };
  const deep = Math.max(1, ...p.cuts.map((c) => c.items.length));
  const items: TlRow[] = Array.from({ length: deep }, (_, i) => ({ kind: 'item' as const, index: i, label: '', blocks: [], keys: [] }));
  const member = new Map(p.cast.map((m) => [m.id, m]));
  const soundOf = new Map(p.sounds.map((s) => [s.id, s]));
  for (const s of layout.spans) {
    const c = s.cut; const a = s.start / p.fps; const b = (s.start + s.frames) / p.fps;
    cuts.blocks.push({ key: c.id, kind: 'cut', cutId: c.id, id: c.id, start: a, end: b, label: c.name, resize: true, move: true });
    if (c.camera.length > 1) for (const k of c.camera) if (k.t <= c.duration + 1e-6) cam.keys.push({ cutId: c.id, who: null, t: k.t, at: a + k.t, step: k.ease === 'step' });
    for (const k of c.shakes) if (k.start < c.duration) cam.blocks.push({ key: k.id, kind: 'shake', cutId: c.id, id: k.id, start: a + Math.max(0, k.start), end: Math.min(b, a + k.start + k.duration), label: '揺れ', resize: true, move: true });
    c.lighting?.lights.forEach((l, i) => {
      lights[i].blocks.push({ key: l.id, kind: 'light', cutId: c.id, id: l.id, start: a, end: b, label: l.name || lightKindName(l.kind), resize: false, move: false, dim: l.off || !c.lighting!.on });
      if (l.keys.length > 1) for (const k of l.keys) if (k.t <= c.duration + 1e-6) lights[i].keys.push({ cutId: c.id, who: l.id, t: k.t, at: a + k.t, step: k.ease === 'step' });
    });
    const fx = c.effects.filter((e) => e.start < c.duration).map((e) => ({ e, from: Math.max(0, e.start), to: Math.min(c.duration, e.duration === null ? c.duration : e.start + e.duration) })); const until: number[] = [];
    for (const { e, from, to } of fx) {
      if (!(to > from)) continue;
      const free = until.findIndex((u) => u <= from + 1e-6); const n = free >= 0 ? free : Math.min(3, until.length);
      until[n] = Math.max(until[n] ?? 0, to);
      while (effects.length <= n) effects.push({ kind: 'effects', index: effects.length, label: effects.length ? '' : '効果', blocks: [], keys: [] });
      effects[n].blocks.push({ key: e.id, kind: 'effect', cutId: c.id, id: e.id, start: a + from, end: Math.min(b, a + to), label: effectInfo(e.kind).name, resize: true, move: true });
    }
    c.items.forEach((it, i) => {
      const row = items[i];
      if (c.id === cutId) { row.label = it.name; row.itemId = it.id; }
      if (it.kind === 'image') row.blocks.push({ key: it.id, kind: 'item', cutId: c.id, id: it.id, start: a, end: b, label: it.name, resize: false, move: false, dim: it.hidden });
      else {
        const m = member.get(it.castId);
        it.motions.forEach((mo, k) => {
          const st = Math.max(0, mo.start); const en = it.motions[k + 1]?.start ?? c.duration;
          if (st >= c.duration || en <= 0) return;
          row.blocks.push({ key: mo.id, kind: 'motion', cutId: c.id, id: mo.id, itemId: it.id, start: a + st, end: Math.min(b, a + en), label: motionName(m, mo.motionId), resize: false, move: st > 0, dim: it.hidden });
        });
        if (!it.motions.length) row.blocks.push({ key: it.id, kind: 'item', cutId: c.id, id: it.id, start: a, end: b, label: it.name, resize: false, move: false, dim: it.hidden });
      }
      if (it.keys.length > 1) for (const k of it.keys) if (k.t <= c.duration + 1e-6) row.keys.push({ cutId: c.id, who: it.id, t: k.t, at: a + k.t, step: k.ease === 'step' });
    });
    for (const l of c.lines) if (l.start < c.duration) lines.blocks.push({ key: l.id, kind: 'line', cutId: c.id, id: l.id, start: a + l.start, end: Math.min(b, a + l.start + l.duration), label: `${l.speaker ? `${l.speaker}: ` : ''}${l.text.replace(/\s+/g, ' ') || '（文なし）'}`, resize: !l.soundId, move: true, soundId: l.soundId });
    for (const x of c.sounds) {
      if (x.start >= c.duration) continue;
      const snd = soundOf.get(x.soundId);
      const len = x.duration ?? (x.loop ? c.duration - x.start : Math.max(0.05, (snd?.duration ?? 0) - x.offset));
      sounds.blocks.push({ key: x.id, kind: 'sound', cutId: c.id, id: x.id, start: a + Math.max(0, x.start), end: Math.min(layout.seconds, a + x.start + len), label: snd?.name ?? '音', resize: true, move: true, soundId: x.soundId });
    }
  }
  for (const x of p.music) {
    if (x.start >= layout.seconds) continue;
    const snd = soundOf.get(x.soundId);
    const len = x.duration ?? (x.loop ? layout.seconds - x.start : Math.max(0.05, (snd?.duration ?? 0) - x.offset));
    music.blocks.push({ key: x.id, kind: 'music', cutId: null, id: x.id, start: x.start, end: Math.min(layout.seconds, x.start + len), label: snd?.name ?? 'BGM', resize: true, move: true, soundId: x.soundId });
  }
  const marks = snapMarks(p, layout.seconds);
  if (marks.length) cuts.marks = marks;
  return [cuts, cam, ...lights, ...effects, ...items, lines, sounds, music];
}

/** 目盛りの間（秒）。1 目盛りが 56 px 以上になる、きりのいい間。 */
export function tickStep(pxPerSec: number): number {
  for (const s of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]) if (s * pxPerSec >= 56) return s;
  return 300;
}
export const ZOOM_MIN = 2;
export const ZOOM_MAX = 600;
export const clampZoom = (z: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
/** 全体が幅に収まる拡大率。 */
export const fitZoom = (width: number, seconds: number): number => clampZoom((Math.max(50, width) - 24) / Math.max(0.5, seconds));

/** 引いたときに吸い付く時刻（カットの境目・再生位置・ほかの物の端・目印と拍）。except は自分・own は自分の今の時刻（そこへ戻ってしまわないように外す）。 */
export function snapTargets(rows: readonly TlRow[], playhead: number, except: string, own?: number): number[] {
  const out = new Set<number>([0, playhead]);
  for (const r of rows) {
    for (const b of r.blocks) if (b.key !== except && b.kind !== 'item' && b.kind !== 'light') { out.add(b.start); out.add(b.end); }
    for (const k of r.keys) out.add(k.at);
    for (const t of r.marks ?? []) out.add(t);
  }
  return [...out].filter((x) => own === undefined || Math.abs(x - own) > 1e-4).sort((a, b) => a - b);
}
/** 近い目印に吸い付ける。 */
export function snapTo(t: number, targets: readonly number[], tol: number): number {
  let best = t; let d = tol;
  for (const x of targets) { const e = Math.abs(x - t); if (e < d) { d = e; best = x; } }
  return best;
}
/** 長さ len の物の頭か尻のどちらかを吸い付ける。返すのは頭の時刻。 */
export function snapBlock(start: number, len: number, targets: readonly number[], tol: number): number {
  let best = start; let d = tol;
  for (const x of targets) { const e = Math.abs(x - start); if (e < d) { d = e; best = x; } }
  for (const x of targets) { const e = Math.abs(x - start - len); if (e < d - 1e-9) { d = e; best = x - len; } }
  return best;
}
/** カットを引いて置く先（自分を除いた並びの何番目か）。 */
export function dropIndex(layout: SceneLayout, id: string, t: number): number {
  let n = 0;
  for (const s of layout.spans) {
    if (s.cut.id === id) continue;
    if (t > (s.start + s.frames / 2) / layout.fps) n++;
  }
  return n;
}
/** 全体の時刻 → カットとその中の時刻。 */
export function localOf(layout: SceneLayout, t: number): { cutId: string; t: number } {
  const last = layout.spans[layout.spans.length - 1];
  const s = layout.spans.find((x) => t < (x.start + x.frames) / layout.fps - 1e-9) ?? last;
  return { cutId: s.cut.id, t: Math.max(0, t - s.start / layout.fps) };
}

/** 選んでいる物がこの塊か。 */
export function isPicked(pick: Pick, b: Pick2): boolean {
  switch (b.kind) {
    case 'motion': return pick.kind === 'motion' && pick.id === b.id;
    case 'item': return pick.kind === 'item' && pick.id === b.id;
    case 'line': case 'sound': case 'music': case 'shake': case 'effect': case 'light': return pick.kind === b.kind && (pick as { id: string }).id === b.id;
    default: return false;
  }
}
type Pick2 = { kind: TlBlock['kind']; id: string };
/** 塊を選んだときの pick。 */
export function pickOf(b: TlBlock): Pick {
  switch (b.kind) {
    case 'cut': return { kind: 'cut' };
    case 'motion': return { kind: 'motion', itemId: b.itemId!, id: b.id };
    case 'item': return { kind: 'item', id: b.id };
    default: return { kind: b.kind, id: b.id };
  }
}
/** pick → 右の欄の段。 */
export function stepFor(pick: Pick, p?: SceneProject): 1 | 2 | 3 | 4 | 5 | 6 {
  switch (pick.kind) {
    case 'item': case 'motion': return 3;
    case 'line': case 'sound': case 'music': return 4;
    case 'light': return 6;
    case 'key': return pick.who === null ? 2 : p?.cuts.some((c) => isLight(c, pick.who)) ? 6 : 3;
    default: return 2;
  }
}
