// ひと押しの組み方: 並び（カットの人の置き方とカメラ）・登場と退場（置いた物のキーと動き）・見た目の写し。DOM なし。
import { camera, clamp, cutOf, editCut, editItem, idleOf, putMotion, snapSec } from './edit.ts';
import { castMotions } from './pose-track.ts';
import type { ActorItem, CameraKey, Cut, MotionClip, PlaceKey, SceneItem, SceneProject } from './types.ts';
import { isActor, parallax, samplePlace } from './view.ts';

const wide = (p: SceneProject): boolean => p.width > p.height;
const FEET = (p: SceneProject): number => (wide(p) ? 0.93 : 0.8);
const TALL = (p: SceneProject): number => (wide(p) ? 0.82 : 0.55);
const still = (o: Partial<CameraKey> = {}): readonly CameraKey[] => [{ t: 0, x: 0.5, y: 0.5, zoom: 1, rot: 0, ...o }];

/** 人のキーを 1 つにして置き直す。横向きの絵（右を向く）は、face を渡すとそちらを向く。 */
function stand(p: SceneProject, it: ActorItem, x: number, o: { y?: number; size?: number; face?: 1 | -1 } = {}): ActorItem {
  const side = p.cast.find((m) => m.id === it.castId)?.character.view === 'side';
  const k: PlaceKey = { t: 0, x, y: o.y ?? FEET(p), size: o.size ?? TALL(p), rot: 0, alpha: 1, flip: side && o.face ? o.face < 0 : it.keys[0].flip };
  return { ...it, keys: [k] };
}
/** n 人を横に並べる位置。 */
export function spread(n: number, p: Pick<SceneProject, 'width' | 'height'>): number[] {
  if (n <= 1) return [0.5];
  const w = p.width > p.height ? Math.min(0.7, 0.24 * n) : Math.min(0.72, 0.3 * n);
  return Array.from({ length: n }, (_, i) => 0.5 - w / 2 + (w * i) / (n - 1));
}

export interface LayoutInfo { id: string; name: string; tip: string }
export const LAYOUTS: readonly LayoutInfo[] = [
  { id: 'line', name: '横に並べる', tip: '全員を同じ大きさで並べて、カメラを正面に戻します' },
  { id: 'talk', name: '向かい合わせ', tip: '左右に分けて置きます。横向きの絵は向かい合います' },
  { id: 'far', name: '引き', tip: '小さめに置いて、周りを見せます' },
  { id: 'close', name: 'アップ', tip: '選んでいる人（いなければ 1 人目）の顔に寄ります' },
  { id: 'depth', name: '手前と奥', tip: '1 人目を手前に大きく、残りを奥に小さく置きます' },
];
/** 並びを当てる。人が居ない・隠れているだけなら同じ物を返す。 */
export function applyLayout(p: SceneProject, cutId: string, id: string, itemId: string | null = null): SceneProject {
  const c = cutOf(p, cutId);
  const who = c?.items.filter((i): i is ActorItem => isActor(i) && !i.hidden) ?? [];
  if (!c || !who.length) return p;
  if (id === 'close') {
    const it = who.find((i) => i.id === itemId) ?? who[0]; const pl = samplePlace(it.keys, 0); const k = parallax(it.depth);
    return camera(editCut(p, cutId, (x) => ({ ...x, camera: still() })), cutId, 0, { x: 0.5 + (pl.x - 0.5) / k, y: 0.5 + (pl.y - pl.size * 0.78 - 0.5) / k, zoom: 2.1 });
  }
  const xs = spread(who.length, p);
  const at = (i: number): ActorItem => {
    const it = who[i]; const face: 1 | -1 = xs[i] < 0.5 - 1e-6 || who.length === 1 ? 1 : -1;
    switch (id) {
      case 'talk': return stand(p, it, who.length === 1 ? 0.5 : who.length === 2 ? (wide(p) ? [0.32, 0.68] : [0.27, 0.73])[i] : xs[i], { face });
      case 'far': return stand(p, it, 0.5 + (xs[i] - 0.5) * 0.75, { size: TALL(p) * 0.62, y: wide(p) ? 0.86 : 0.76, face });
      case 'depth': return { ...stand(p, it, i === 0 ? 0.3 : 0.5 + 0.42 * (i / Math.max(1, who.length - 1)) ** 0.7, i === 0 ? { size: TALL(p) * 1.35, y: wide(p) ? 1.2 : 0.97, face: 1 } : { size: TALL(p) * 0.72, y: wide(p) ? 0.88 : 0.76, face: -1 }), depth: i === 0 ? 0 : 0.25 };
      default: return stand(p, it, xs[i], { face });
    }
  };
  const next = new Map(who.map((it, i) => [it.id, at(i)]));
  return editCut(p, cutId, (x) => ({ ...x, camera: still(), items: x.items.map((it) => next.get(it.id) ?? it) }));
}

export const ENTRANCES: readonly LayoutInfo[] = [
  { id: 'walk-left', name: '左から来る', tip: '画面の外から歩いて（絵は滑って）今の場所まで来ます' },
  { id: 'walk-right', name: '右から来る', tip: '画面の外から歩いて（絵は滑って）今の場所まで来ます' },
  { id: 'pop', name: 'ポンと出る', tip: '小さい所から、はずんで出ます' },
  { id: 'fade', name: 'ふわっと出る', tip: '透明から出ます' },
  { id: 'rise', name: '下から出る', tip: '画面の下から上がってきます' },
];
export const EXITS: readonly LayoutInfo[] = [
  { id: 'walk-left', name: '左へ去る', tip: 'カットの終わりに、画面の外へ出ます' },
  { id: 'walk-right', name: '右へ去る', tip: 'カットの終わりに、画面の外へ出ます' },
  { id: 'fade', name: 'ふわっと消える', tip: 'カットの終わりに、透明になります' },
];

/** 物の幅の半分（枠の幅の比。人は背の 0.35 倍）と、画面の外の x。 */
function outside(p: SceneProject, it: SceneItem, size: number, left: boolean): number {
  const img = isActor(it) ? null : p.images.find((a) => a.id === it.imageId);
  const half = ((size * p.height) / p.width) * (img ? img.width / Math.max(1, img.height) / 2 : 0.35);
  return left ? -half - 0.02 : 1 + half + 0.02;
}
const walkOf = (p: SceneProject, it: ActorItem): string | null => { const m = p.cast.find((x) => x.id === it.castId); return m ? castMotions(m).find((a) => a.name === '歩き')?.id ?? null : null; };
const isSide = (p: SceneProject, it: SceneItem): boolean => isActor(it) && p.cast.find((m) => m.id === it.castId)?.character.view === 'side';
const motionAt = (ms: readonly MotionClip[], t: number): MotionClip | null => { let r: MotionClip | null = null; for (const m of ms) if (m.start <= t + 1e-6) r = m; return r; };

/** 登場: カットの頭から今の場所まで。前に付けた登場のキーは置き換える。 */
export function applyEntrance(p: SceneProject, cutId: string, itemId: string, id: string): SceneProject {
  const c = cutOf(p, cutId); const it = c?.items.find((i) => i.id === itemId);
  if (!c || !it) return p;
  const rest = settled(it, c);
  const walk = id.startsWith('walk'); const left = id === 'walk-left';
  const from = walk ? outside(p, it, rest.size, left) : rest.x;
  const d = snapSec(clamp(walk ? Math.abs(rest.x - from) / 0.42 : id === 'fade' ? 0.6 : 0.35, 0.2, Math.max(0.2, c.duration * 0.7)), p.fps);
  const base: PlaceKey = { ...rest, t: d };
  const keys: PlaceKey[] = ((): PlaceKey[] => {
    switch (id) {
      case 'pop': return [{ ...rest, t: 0, size: Math.max(0.02, rest.size * 0.05), ease: 'out' }, { ...rest, t: snapSec(d * 0.62, p.fps), size: rest.size * 1.12, ease: 'inOut' }, base];
      case 'fade': return [{ ...rest, t: 0, alpha: 0, ease: 'linear' }, base];
      case 'rise': return [{ ...rest, t: 0, y: 1 + rest.size + 0.05, ease: 'out' }, base];
      default: return [{ ...rest, t: 0, x: from, flip: isSide(p, it) ? !left : rest.flip, ease: isActor(it) ? 'linear' : 'out' }, base];
    }
  })();
  let q = editItem(p, cutId, itemId, (x) => ({ ...x, keys: [...keys, ...x.keys.filter((k) => k.t > d + 1e-4 && x.keys.length > 1)].sort((a, b) => a.t - b.t) }));
  if (walk && isActor(it)) {
    const w = walkOf(p, it); const after = motionAt(it.motions, d); const m = p.cast.find((x) => x.id === it.castId)!;
    if (w) { q = putMotion(q, cutId, itemId, 0, w).p; if (d < c.duration - 1 / p.fps) q = putMotion(q, cutId, itemId, d, after && after.motionId !== w ? after.motionId : idleOf(m)).p; }
  }
  return q;
}
/** 退場: 今の場所から、カットの終わりまでに居なくなる。 */
export function applyExit(p: SceneProject, cutId: string, itemId: string, id: string): SceneProject {
  const c = cutOf(p, cutId); const it = c?.items.find((i) => i.id === itemId);
  if (!c || !it) return p;
  const walk = id.startsWith('walk'); const left = id === 'walk-left';
  const rest = settled(it, c);
  const to = walk ? outside(p, it, rest.size, left) : rest.x;
  const d = clamp(walk ? Math.abs(rest.x - to) / 0.42 : 0.6, 0.2, Math.max(0.2, c.duration * 0.7));
  const s = snapSec(Math.max(0, c.duration - d), p.fps); const end = snapSec(c.duration, p.fps);
  const go: PlaceKey = { ...rest, t: s, ease: walk && isActor(it) ? 'linear' : 'in', flip: walk && isSide(p, it) ? left : rest.flip };
  let q = editItem(p, cutId, itemId, (x) => {
    const before = x.keys.length > 1 ? x.keys.filter((k) => k.t < s - 1e-4) : [];
    const head = before.length ? before : s > 0 ? [{ ...rest, t: 0 }] : [];
    return { ...x, keys: [...head, go, { ...rest, t: end, x: to, alpha: id === 'fade' ? 0 : rest.alpha, flip: go.flip }] };
  });
  if (walk && isActor(it)) { const w = walkOf(p, it); if (w) q = putMotion(q, cutId, itemId, s, w).p; }
  return q;
}
/** 落ち着いている場所: 画面の中で、いちばん濃くて長く居る所（付け直しても、行き先がずれない）。 */
function settled(it: SceneItem, c: Cut): Omit<PlaceKey, 't' | 'ease'> {
  const ks = it.keys; let best = 0; let long = -1;
  if (ks.length > 1) ks.forEach((k, i) => {
    if (k.t > c.duration + 1e-6) return;
    const next = ks[i + 1]; const same = !next || (Math.abs(next.x - k.x) < 1e-4 && Math.abs(next.y - k.y) < 1e-4);
    const stay = (same ? Math.min(c.duration, next?.t ?? c.duration) - k.t : 0) + (k.x >= 0 && k.x <= 1 && k.alpha > 0 && k.y - k.alpha <= 1.4 ? 0.01 : -1);
    if (stay > long + 1e-9) { long = stay; best = i; }
  });
  const { t: _t, ease: _e, ...rest } = ks[best];
  return rest;
}

/** 今のカットの見た目を、ほかの全部のカットにも。 */
export function copyLook(p: SceneProject, cutId: string, what: { bg?: boolean; effects?: boolean }): SceneProject {
  const c = cutOf(p, cutId);
  if (!c) return p;
  let n = p.nextId; let changed = false;
  const cuts = p.cuts.map((x) => {
    if (x.id === cutId) return x;
    let y = x;
    if (what.bg && x.bg !== c.bg) y = { ...y, bg: c.bg };
    if (what.effects) y = { ...y, effects: c.effects.filter((e) => e.duration === null).map((e) => ({ ...e, id: `f${n++}`, start: 0 })) };
    if (y !== x) changed = true;
    return y;
  });
  return changed ? { ...p, cuts, nextId: n } : p;
}
