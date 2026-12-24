// 目印と拍。どちらも全体の時刻（秒）で、カットを足しても消しても長さを変えても動かない。DOM なし・Node で試験できる。契約は docs/assetmaker/pro-contract.md §7.4。
import { clamp, cleanName, snapSec, take } from './edit.ts';
import type { Added } from './edit.ts';
import { layoutOf } from './timeline.ts';
import { CUT_MAX, SCENE_MAX_MARKERS, SCENE_MAX_SECONDS } from './types.ts';
import type { Beat, Marker, SceneProject } from './types.ts';

export const BEAT_DEFAULT: Beat = { bpm: 120, offset: 0, beats: 4 };
export const BPM_MIN = 30;
export const BPM_MAX = 300;
const EPS = 1e-4;

/** 差し替える（空なら項目ごと外す）。 */
function put(p: SceneProject, markers: readonly Marker[]): SceneProject {
  const { markers: _m, ...rest } = p;
  return markers.length ? { ...rest, markers: [...markers].sort((a, b) => a.t - b.t) } : rest;
}
/** 目印を打てる時刻（コマの頭・作品の頭から終わりまで）。 */
const inWork = (p: SceneProject, t: number): number => snapSec(clamp(t, 0, layoutOf(p).seconds), p.fps);
const markerAt = (p: SceneProject, t: number): Marker | undefined => p.markers?.find((m) => Math.abs(m.t - t) < EPS);

/** t に目印を打つ。もうあれば、その id を返して作品はそのまま（続けて名前を付けられる）。 */
export function addMarker(p: SceneProject, t: number, name = ''): Added {
  const at = inWork(p, t); const old = markerAt(p, at); const have = p.markers ?? [];
  if (old) return { p, id: old.id };
  if (have.length >= SCENE_MAX_MARKERS) return { p, id: null };
  let n = have.length + 1;
  while (have.some((m) => m.name === `目印 ${n}`)) n++;
  const a = take(p, 'p');
  return { p: put(a.p, [...have, { id: a.id, t: at, name: cleanName(name, `目印 ${n}`) }]), id: a.id };
}
/** 目印を動かす。別の目印のある時刻へは動かさない。 */
export function moveMarker(p: SceneProject, id: string, t: number): SceneProject {
  const m = p.markers?.find((x) => x.id === id); const at = inWork(p, t);
  return !m || markerAt(p, at) ? p : put(p, p.markers!.map((x) => (x === m ? { ...m, t: at } : x)));
}
export function renameMarker(p: SceneProject, id: string, name: string): SceneProject {
  const m = p.markers?.find((x) => x.id === id); const next = m ? cleanName(name, m.name) : '';
  return !m || next === m.name ? p : put(p, p.markers!.map((x) => (x === m ? { ...m, name: next } : x)));
}
export const removeMarker = (p: SceneProject, id: string): SceneProject => (p.markers?.some((m) => m.id === id) ? put(p, p.markers.filter((m) => m.id !== id)) : p);

/** 拍を範囲の中へ。速さが読めなければ null（保存した物を読む時も通る）。 */
export function cleanBeat(v: unknown): Beat | null {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, lo: number, hi: number, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : d);
  if (typeof o.bpm !== 'number' || !Number.isFinite(o.bpm)) return null;
  return { bpm: Math.round(num(o.bpm, BPM_MIN, BPM_MAX, BEAT_DEFAULT.bpm) * 100) / 100, offset: num(o.offset, 0, SCENE_MAX_SECONDS, BEAT_DEFAULT.offset), beats: Math.round(num(o.beats, 1, 16, BEAT_DEFAULT.beats)) };
}
/** 拍を決める・直す（言わなかった項目は今の値。無ければ標準）。null で消す。 */
export function setBeat(p: SceneProject, patch: Partial<Beat> | null): SceneProject {
  const { beat, ...rest } = p;
  if (patch === null) return beat ? rest : p;
  const next = cleanBeat({ ...(beat ?? BEAT_DEFAULT), ...patch });
  return !next || (beat && beat.bpm === next.bpm && beat.offset === next.offset && beat.beats === next.beats) ? p : { ...rest, beat: next };
}
/** 1 小節の長さ（秒）。 */
export const barSeconds = (b: Beat): number => (60 / b.bpm) * b.beats;
/** t を小節の頭（1 拍目）にする。最初の拍は作品の 1 小節目に置く（t より前にも、同じ拍が並ぶ）。 */
export function setBeatHere(p: SceneProject, t: number): SceneProject {
  const at = clamp(t, 0, SCENE_MAX_SECONDS); const bar = barSeconds(p.beat ?? BEAT_DEFAULT);
  return setBeat(p, { offset: Math.max(0, at - Math.floor(at / bar + 1e-6) * bar) });
}

/** 間 step 秒で並ぶ時刻のうち、from〜to（両端を含む）。足していかないので、長い作品でもずれない。 */
function series(offset: number, step: number, from: number, to: number): number[] {
  const out: number[] = []; const end = Math.min(to, SCENE_MAX_SECONDS) + 1e-9;
  if (!(step > 0)) return out; // 速さや拍子が 0 以下の拍（cleanBeat を通していない物）では、終わらなくなる
  for (let n = Math.max(0, Math.ceil((from - offset) / step - 1e-9)); offset + n * step <= end; n++) out.push(offset + n * step);
  return out;
}
/** from〜to（全体の秒・両端を含む）の拍の時刻。最初の拍（offset）より前には無い。 */
export const beatTimes = (b: Beat, from: number, to: number): number[] => series(b.offset, 60 / b.bpm, from, to);
/** そのうち、小節の頭（1 拍目）だけ。 */
export const barTimes = (b: Beat, from: number, to: number): number[] => series(b.offset, barSeconds(b), from, to);

/** タイムラインで吸い付く時刻（目印と拍）。最後のカットを伸ばす時のために、拍は作品の終わりの先まで。どちらも無ければ空。 */
export function snapMarks(p: SceneProject, seconds: number): number[] {
  return [...(p.markers ?? []).map((m) => m.t), ...(p.beat ? beatTimes(p.beat, 0, seconds + CUT_MAX) : [])];
}
