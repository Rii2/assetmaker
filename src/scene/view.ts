// カメラと置き場所の計算（行列だけ。DOM なし）。
// 画面 = T(中央 + 揺れ) · R(-傾き) · S(寄り) · T(-(中央 + カメラの動き × 効き)) · 世界。世界 = 枠の画素の座標。
import { sampleKeys } from '../rig/anim.ts';
import { mul, rotate, scale, translate } from '../rig/math.ts';
import type { Key, Mat, RigCharacter } from '../rig/types.ts';
import type { ActorItem, Background, CameraKey, Cut, Ease, PlaceKey, SceneItem, Shake } from './types.ts';

export interface Frame { readonly width: number; readonly height: number }
export interface CameraState { x: number; y: number; zoom: number; rot: number }
export interface Place { x: number; y: number; size: number; rot: number; alpha: number; flip: boolean }

type NumKey<T> = { [K in keyof T]: T[K] extends number ? K : never }[keyof T];
const tracks = new WeakMap<object, Map<string, Key[]>>();
/** キーの並びの 1 項目を rig の Key の並びにする（並びごとに 1 回だけ作る）。 */
function track<T extends { t: number; ease?: Ease }>(keys: readonly T[], prop: NumKey<T>): Key[] {
  let m = tracks.get(keys);
  if (!m) { m = new Map(); tracks.set(keys, m); }
  let out = m.get(prop as string);
  if (!out) {
    out = keys.map((k) => ({ t: k.t, v: k[prop] as unknown as number, ease: k.ease }));
    m.set(prop as string, out);
  }
  return out;
}

export function sampleCamera(keys: readonly CameraKey[], t: number): CameraState {
  if (keys.length === 1) { const k = keys[0]; return { x: k.x, y: k.y, zoom: k.zoom, rot: k.rot }; }
  return { x: sampleKeys(track(keys, 'x'), t), y: sampleKeys(track(keys, 'y'), t), zoom: sampleKeys(track(keys, 'zoom'), t), rot: sampleKeys(track(keys, 'rot'), t) };
}

export function samplePlace(keys: readonly PlaceKey[], t: number): Place {
  let flip = keys[0].flip;
  for (const k of keys) if (k.t <= t + 1e-9) flip = k.flip; else break;
  if (keys.length === 1) { const k = keys[0]; return { x: k.x, y: k.y, size: k.size, rot: k.rot, alpha: k.alpha, flip }; }
  return {
    x: sampleKeys(track(keys, 'x'), t), y: sampleKeys(track(keys, 'y'), t), size: sampleKeys(track(keys, 'size'), t),
    rot: sampleKeys(track(keys, 'rot'), t), alpha: Math.min(1, Math.max(0, sampleKeys(track(keys, 'alpha'), t))), flip,
  };
}

/** 種から決まる -1..1（同じ番号なら必ず同じ）。 */
function hash(n: number, seed: number): number {
  let x = Math.imul((n | 0) ^ Math.imul(seed | 0, 0x9e3779b1), 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return ((x >>> 0) / 0xffffffff) * 2 - 1;
}
/** なめらかな乱数（1 秒に freq 回）。 */
function noise(t: number, freq: number, seed: number): number {
  const u = t * freq; const i = Math.floor(u); const f = u - i;
  const s = f * f * (3 - 2 * f);
  return hash(i, seed) * (1 - s) + hash(i + 1, seed) * s;
}

/** 揺れのずれ（枠の高さの比）と傾き（度）。 */
export function sampleShake(shakes: readonly Shake[], t: number): { dx: number; dy: number; rot: number } {
  let dx = 0; let dy = 0; let rot = 0;
  for (const s of shakes) {
    const u = t - s.start;
    if (u < 0 || u >= s.duration || !(s.duration > 0)) continue;
    const e = s.amp * (1 - u / s.duration);
    dx += e * noise(u, s.freq, 11); dy += e * noise(u, s.freq, 23); rot += e * 20 * noise(u, s.freq, 37);
  }
  return { dx, dy, rot };
}

/** 奥行き → カメラの効き（0 = 1・奥ほど小さい・手前は 1 より大きい）。 */
export const parallax = (depth: number): number => Math.max(0.05, 1 - 0.9 * Math.max(-0.5, Math.min(1, depth)));
const zoomFor = (zoom: number, p: number): number => Math.max(0.05, 1 + (zoom - 1) * p);

export interface CutView { cam: CameraState; dx: number; dy: number; rot: number }
export function cutView(cut: Cut, t: number, f: Frame): CutView {
  const cam = sampleCamera(cut.camera, t);
  const s = sampleShake(cut.shakes, t);
  return { cam, dx: s.dx * f.height, dy: s.dy * f.height, rot: -(cam.rot + s.rot) };
}

/** 世界（枠の画素）→ 画面（枠の画素）。 */
export function viewMat(v: CutView, depth: number, f: Frame): Mat {
  const p = parallax(depth);
  const z = zoomFor(v.cam.zoom, p);
  const cx = f.width / 2 + (v.cam.x - 0.5) * f.width * p;
  const cy = f.height / 2 + (v.cam.y - 0.5) * f.height * p;
  return mul(translate(f.width / 2 + v.dx, f.height / 2 + v.dy), mul(rotate(v.rot), mul(scale(z, z), translate(-cx, -cy))));
}

/** キャラクターのキャンバス → 世界。足もと（root の関節）が置き場所に来る。 */
export function actorMat(c: RigCharacter, pl: Place, f: Frame): Mat {
  const s = (pl.size * f.height) / Math.max(1, c.height);
  const r = c.joints.root ?? { x: c.width / 2, y: c.height };
  return mul(translate(pl.x * f.width, pl.y * f.height), mul(rotate(pl.rot), mul(scale(pl.flip ? -s : s, s), translate(-r.x, -r.y))));
}
/** 絵（左上が原点）→ 世界。絵の中心が置き場所に来る。 */
export function imageMat(iw: number, ih: number, pl: Place, f: Frame): Mat {
  const s = (pl.size * f.height) / Math.max(1, ih);
  return mul(translate(pl.x * f.width, pl.y * f.height), mul(rotate(pl.rot), mul(scale(pl.flip ? -s : s, s), translate(-iw / 2, -ih / 2))));
}

/**
 * 背景の絵 → 画面。cover はカメラがどう動いても枠の外が見えない（足りなければ拡大し、はみ出しは止める）。
 * margin = 縁のぼけで透ける分（画素）。
 */
export function backgroundMat(bg: Background, iw: number, ih: number, v: CutView, f: Frame, margin = 0): Mat {
  const W = f.width; const H = f.height;
  const p = parallax(bg.depth);
  const z = zoomFor(v.cam.zoom, p);
  const th = (v.rot * Math.PI) / 180;
  const c = Math.abs(Math.cos(th)); const s = Math.abs(Math.sin(th));
  // 傾けた枠を包む長方形（背景の軸で見た枠の大きさ）
  const bw = W * c + H * s + margin * 2; const bh = W * s + H * c + margin * 2;
  const fitK = bg.fit === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  let k = fitK * bg.scale * z;
  if (bg.fit === 'cover') k = Math.max(k, bw / iw, bh / ih);
  // 絵の中心（枠の中央が原点・傾ける前の軸）
  const roomX = Math.max(0, iw * fitK * bg.scale - W); const roomY = Math.max(0, ih * fitK * bg.scale - H);
  let x = (roomX * (0.5 - bg.x) - (v.cam.x - 0.5) * W * p) * z;
  let y = (roomY * (0.5 - bg.y) - (v.cam.y - 0.5) * H * p) * z;
  // 揺れも背景の軸へ直して足す（この後の丸めで端が出ない所に止まる）
  const co = Math.cos(-th); const si = Math.sin(-th);
  x += v.dx * co - v.dy * si; y += v.dx * si + v.dy * co;
  if (bg.fit === 'cover') {
    const mx = Math.max(0, (iw * k - bw) / 2); const my = Math.max(0, (ih * k - bh) / 2);
    x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y));
  }
  return mul(translate(W / 2, H / 2), mul(rotate(v.rot), mul(translate(x, y), mul(scale(k, k), translate(-iw / 2, -ih / 2)))));
}

/** 奥 → 手前（奥行きの大きい順。同じなら足した順）。 */
export function drawOrder(items: readonly SceneItem[]): SceneItem[] {
  return items.map((it, i) => ({ it, i })).sort((a, b) => b.it.depth - a.it.depth || a.i - b.i).map((e) => e.it);
}
export const isActor = (it: SceneItem): it is ActorItem => it.kind === 'actor';
