// Run with: node --experimental-strip-types --no-warnings tests/scene-light.test.ts
// 11 動画の照明の試験: 編集（lights）・キー・切り分けと写し・見た目の写し・保存・タイムライン・選択・描画の道筋（契約 docs/assetmaker/light-contract.md）。
import type { PngCodec } from '../src/rig/types.ts';
import { MAX_LIGHTS, RELIEF_DEFAULT, RELIEF_FLAT } from '../src/light/types.ts';
import * as E from '../src/scene/edit.ts';
import { copyLook } from '../src/scene/layouts.ts';
import * as L from '../src/scene/lights.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { ScenePainter } from '../src/scene/paint.ts';
import type { Ctx2D, PaintEnv } from '../src/scene/paint.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { createSceneStore } from '../src/scene/store.ts';
import { buildRows, isPicked, pickOf, snapTargets, stepFor } from '../src/scene/timeline-model.ts';
import { SCENE_MAX_KEYS, SCENE_MAX_LIGHTS } from '../src/scene/types.ts';
import type { Cut, SceneProject } from '../src/scene/types.ts';
import { cutView } from '../src/scene/view.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
/** 悪い例の並びが空なら合格（例は 3 つまで見せる）。 */
const none = (name: string, bad: readonly string[]): void => check(name, bad.length === 0, bad.length ? `${bad.length} 件: ${bad.slice(0, 3).join(' ／ ')}` : '');
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
/** 中まで凍らせる（書き換えたら例外になる）。 */
function freeze<T>(v: T, seen = new Set<unknown>()): T {
  if (typeof v !== 'object' || v === null || ArrayBuffer.isView(v) || seen.has(v)) return v;
  seen.add(v);
  for (const x of Object.values(v)) freeze(x, seen);
  return Object.freeze(v);
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
/** 値の比べ（undefined の鍵は無いのと同じ・数は 1e-9 まで）。違う所の道を返す。 */
function diff(a: unknown, b: unknown, path = ''): string | null {
  if (Object.is(a, b) || (typeof a === 'number' && typeof b === 'number' && near(a, b))) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return `${path}: ${String(a)} → ${String(b)}`;
  const x = a as Record<string, unknown>; const y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = diff(x[k], y[k], `${path}.${k}`); if (d) return d; }
  return null;
}
/** 作品の中の id が全部違い、nextId より小さい番号か。 */
function idsOk(p: SceneProject): boolean {
  const ids = [...p.cast, ...p.images, ...p.sounds, ...p.music, ...p.cuts, ...p.cuts.flatMap((c) => [...c.items, ...c.items.flatMap((i) => (i.kind === 'actor' ? i.motions : [])), ...c.shakes, ...c.effects, ...(c.lighting?.lights ?? []), ...c.lines, ...c.sounds])].map((x) => x.id);
  return new Set(ids).size === ids.length && ids.every((i) => Number(/\d+$/.exec(i)![0]) < p.nextId);
}
// ---- 偽の canvas ----
interface Op { name: string; args: unknown[]; m: number[]; alpha: number }
class FakeCtx {
  ops: Op[] = [];
  /** 本物の canvas なら例外や無視になる値（NaN・負の半径・範囲の外の濃さ）。 */
  bad: string[] = [];
  m = [1, 0, 0, 1, 0, 0];
  private a = 1;
  private readonly stack: { m: number[]; a: number }[] = [];
  font = '10px x'; fillStyle: unknown = ''; strokeStyle: unknown = ''; lineCap = ''; lineJoin = ''; lineWidth = 1; textAlign = ''; textBaseline = ''; filter = 'none';
  imageSmoothingEnabled = true; imageSmoothingQuality = ''; globalCompositeOperation = '';
  get globalAlpha(): number { return this.a; }
  set globalAlpha(v: number) { if (!(v >= 0 && v <= 1)) this.bad.push(`globalAlpha ${v}`); else this.a = v; }
  get depth(): number { return this.stack.length; }
  private op(name: string, args: unknown[]): void {
    for (const x of args) if (typeof x === 'number' && !Number.isFinite(x)) this.bad.push(`${name}(${args.join()})`);
    this.ops.push({ name, args, m: [...this.m], alpha: this.a });
  }
  private mul(b: number[]): void { const a = this.m; this.m = [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]; if (this.m.some((v) => !Number.isFinite(v))) this.bad.push(`行列 ${b.join()}`); }
  save(): void { this.stack.push({ m: [...this.m], a: this.a }); }
  restore(): void { const s = this.stack.pop(); if (!s) this.bad.push('restore が多い'); else { this.m = s.m; this.a = s.a; } }
  setTransform(...v: number[]): void { this.m = v; if (v.some((x) => !Number.isFinite(x))) this.bad.push(`setTransform ${v.join()}`); }
  translate(x: number, y: number): void { this.mul([1, 0, 0, 1, x, y]); }
  scale(x: number, y: number): void { this.mul([x, 0, 0, y, 0, 0]); }
  rotate(t: number): void { this.mul([Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]); }
  beginPath(): void { this.op('beginPath', []); }
  closePath(): void { this.op('closePath', []); }
  moveTo(...v: number[]): void { this.op('moveTo', v); }
  lineTo(...v: number[]): void { this.op('lineTo', v); }
  quadraticCurveTo(...v: number[]): void { this.op('quad', v); }
  bezierCurveTo(...v: number[]): void { this.op('bezier', v); }
  rect(...v: number[]): void { this.op('rect', v); }
  roundRect(...v: number[]): void { this.op('roundRect', v); }
  arc(...v: number[]): void { if (v[2] < 0) this.bad.push(`半径 ${v[2]}`); this.op('arc', v); }
  ellipse(...v: number[]): void { if (v[2] < 0 || v[3] < 0) this.bad.push(`半径 ${v[2]},${v[3]}`); this.op('ellipse', v); }
  clip(): void { this.op('clip', []); }
  fill(rule = ''): void { this.op('fill', [rule, String(this.fillStyle)]); }
  stroke(): void { this.op('stroke', []); }
  fillRect(...v: number[]): void { this.op('fillRect', [...v, typeof this.fillStyle === 'string' ? this.fillStyle : 'グラデーション']); }
  clearRect(...v: number[]): void { this.op('clearRect', v); }
  fillText(s: string, x: number, y: number): void { this.op('fillText', [s, x, y]); }
  strokeText(s: string, x: number, y: number): void { this.op('strokeText', [s, x, y]); }
  lit = 0;
  /** 光を当てた絵は、画素から作った 1 枚を、画面の画素の位置へそのまま写す（パーツは必ず行列つき）。 */
  drawImage(s: unknown, ...v: number[]): void { if ((s as { put?: boolean }).put && v.length === 2 && this.m.join() === '1,0,0,1,0,0') this.lit++; this.op('drawImage', v); }
  measureText(s: string): { width: number } { const px = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10); return { width: [...s].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.55 : 1), 0) * px }; }
  private grad(name: string, v: number[]): { addColorStop(o: number, c: string): void } {
    this.op(name, v);
    return { addColorStop: (o, c) => { if (!(o >= 0 && o <= 1) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$|^rgba\(/i.test(c)) this.bad.push(`色の段 ${o} ${c}`); this.op('stop', [o, c]); } };
  }
  createRadialGradient(...v: number[]): unknown { return this.grad('radial', v); }
  createLinearGradient(...v: number[]): unknown { return this.grad('linear', v); }
}
/** 描いた命令が同じか。違えば最初の所を返す。 */
function sameOps(a: readonly Op[], b: readonly Op[], tol = 1e-5): string | null {
  if (a.length !== b.length) return `命令の数 ${a.length} と ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; const y = b[i];
    const ok = x.name === y.name && near(x.alpha, y.alpha, tol) && x.m.every((v, k) => near(v, y.m[k], tol)) && x.args.length === y.args.length && x.args.every((v, k) => (typeof v === 'number' && typeof y.args[k] === 'number' ? near(v, y.args[k] as number, tol) : v === y.args[k]));
    if (!ok) return `${i} 番目 ${x.name}(${x.args.map((v) => (typeof v === 'number' ? v.toFixed(2) : String(v))).join()}) 濃さ ${x.alpha.toFixed(3)} と ${y.name}(${y.args.map((v) => (typeof v === 'number' ? v.toFixed(2) : String(v))).join()}) 濃さ ${y.alpha.toFixed(3)}`;
  }
  return null;
}
// ---- WebGL の無い偽の OffscreenCanvas（同じ式の CPU の道を通る）----
class FakeCanvas { width: number; height: number; put = false; ctx = new FakeCtx(); constructor(w: number, h: number) { this.width = w; this.height = h; } transferToImageBitmap(): unknown { return this; } getContext(k: string): unknown { return k === '2d' ? Object.assign(this.ctx, { canvas: this, putImageData: () => { this.put = true; }, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(180), width: w, height: h }) }) : null; } }
Object.assign(globalThis, { OffscreenCanvas: FakeCanvas, ImageData: class { data: Uint8ClampedArray; constructor(d: Uint8ClampedArray) { this.data = d; } } });
const env: PaintEnv = { createCanvas: (w, h) => { const c = new FakeCanvas(w, h); return { ctx: c.getContext('2d') as Ctx2D, source: c as unknown as CanvasImageSource }; }, image: () => PIC };
const PIC = {} as CanvasImageSource;
function shot(p: SceneProject, index: number, local: number, w = 160, h = 90): FakeCtx { const c = new FakeCanvas(w, h); new ScenePainter(env).paintCut(c.getContext('2d') as Ctx2D, w, h, p, { index, local }); return c.ctx; }

const png: PngCodec = {
  async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
  async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
};
const BASE = freeze(sampleProject());
const A = BASE.cuts[0].id; const B = BASE.cuts[1].id;
const cut = (p: SceneProject, id = B): Cut => p.cuts.find((c) => c.id === id)!;
const lights = (p: SceneProject, id = B) => cut(p, id).lighting?.lights ?? [];
const at = (p: SceneProject, t: number, id = B) => { const c = cut(p, id); return L.frameLighting(c, t, cutView(c, t, p), p); };

// ---- 編集 ------------------------------------------------------------------------------------
{
  check('照明の無い作品には、何も書かれていない', BASE.cuts.every((c) => !('lighting' in c)) && at(BASE, 0) === null);
  const r = must(L.addLight(BASE, B, 'point')); check('足す: 照明が入り、id は g で始まる・ほかのカットは同じ物', r.id.startsWith('g') && lights(r.p).length === 1 && cut(r.p).lighting!.on && cut(r.p, A) === cut(BASE, A) && idsOk(r.p));
  const two = must(L.addLight(r.p, B, 'point')); check('足す: 同じ名前には番号', lights(two.p).map((l) => l.name).join() === '電球,電球 2');
  let p: SceneProject = BASE; for (let i = 0; i < SCENE_MAX_LIGHTS; i++) p = must(L.addLight(p, B, 'sun')).p; const over = L.addLight(p, B, 'sun'); check('足す: 8 つまで（計算できる数と同じ）', over.id === null && over.p === p && SCENE_MAX_LIGHTS === MAX_LIGHTS);
  check('足す: 無いカットは同じ物', L.addLight(BASE, 'zz', 'sun').p === BASE);
  const id = r.id; const s = L.setLight(r.p, B, id, { radius: 99, cone: 1, depth: -9, angle: -90, color: 'red', name: ' \n ', glow: 3, flicker: NaN }); const l = lights(s)[0];
  check('直す: 端に収める', l.radius === 4 && l.cone === 5 && l.depth === -0.5 && l.angle === 270 && l.color === '#ffffff' && l.name === '電球' && l.glow === 1 && l.flicker === 0, JSON.stringify(l));
  check('直す: 同じ値・無い光なら同じ物（空の 1 手を積まない）', L.setLight(r.p, B, id, { radius: lights(r.p)[0].radius }) === r.p && L.setLight(r.p, B, 'g999', { radius: 2 }) === r.p && L.setLighting(r.p, B, { level: cut(r.p).lighting!.level }) === r.p);
  check('全体: まだ無いカットにも作れる・端に収める', cut(L.setLighting(BASE, B, { level: 9 })).lighting!.level === 2);
  check('消す: 光だけ消える・全体の明るさは残る', lights(L.removeLight(r.p, B, id)).length === 0 && cut(L.removeLight(r.p, B, id)).lighting !== undefined && L.removeLight(r.p, B, 'zz') === r.p);
  const off = L.clearLighting(r.p, B); check('外す: 照明を使う前と同じ中身', diff({ ...off, nextId: 0 }, { ...BASE, nextId: 0 }) === null && !('lighting' in cut(off)) && L.clearLighting(BASE, B) === BASE);
}
{
  const bad: string[] = [];
  for (const k of L.LIGHTING_LOOKS) { const p = freeze(L.applyLook(BASE, B, k.id)); const g = cut(p).lighting!; if (!g.on || !g.lights.length || !idsOk(p)) bad.push(k.id); for (const l of g.lights) if (diff(l, L.limLight(l)) || l.keys.length !== 1) bad.push(`${k.id}: ${l.name}`); const f = at(p, 0.3)!; if (f.lights.length !== g.lights.length || ![...f.ambient, ...f.lights.flatMap((x) => [x.x, x.y, x.r, x.g, x.b, x.dx, x.dy])].every(Number.isFinite)) bad.push(`${k.id} の計算`); }
  none('ひと押し: 8 つとも、範囲の中の値で光が入る', bad);
  const p = L.applyLook(L.applyLook(BASE, B, 'neon'), B, 'day'); check('ひと押し: 前の照明と入れ替わる', lights(p).map((l) => l.name).join() === '日差し' && cut(p).lighting!.look === 'soft');
  check('ひと押し: 知らない型は同じ物', L.applyLook(BASE, B, 'zz') === BASE);
}

// ---- キー -------------------------------------------------------------------------------------
{
  const r = must(L.addLight(BASE, B, 'point')); const g = r.id; const one = L.placeLight(r.p, B, g, 1, { x: 0.7 }); check('置く: キー 1 つなら、その場所が動く', lights(one)[0].keys.length === 1 && lights(one)[0].keys[0].x === 0.7 && lights(one)[0].keys[0].t === 0);
  let p = L.placeLight(one, B, g, 1, {}, true); p = L.placeLight(p, B, g, 2, { x: 0.1, level: 2 }); const ks = lights(p)[0].keys; check('置く: キーが 2 つ以上なら、その時刻に打つ', ks.map((k) => k.t).join() === '0,1,2' && ks[2].x === 0.1);
  const mid = L.sampleLightKey(ks, 1.5); check('途中の時刻は、間の値', mid.x < 0.7 && mid.x > 0.1 && mid.level > ks[1].level && mid.level < 2);
  check('キーを動かす・緩急・消す（置いた物と同じ道具で）', lights(E.moveKey(p, B, g, 1, 1.5))[0].keys[1].t === 1.5 && lights(E.setKeyEase(p, B, g, 1, 'step'))[0].keys[1].ease === 'step' && lights(E.removeKey(p, B, g, 1))[0].keys.length === 2);
  const c = lights(E.clearKeys(p, B, g, 1.5))[0].keys; check('キーを全部外すと、今の見え方で 1 つになる', c.length === 1 && c[0].t === 0 && near(c[0].x, mid.x));
  check('置いた物のキーは変わらない', cut(E.removeKey(p, B, g, 1)).items === cut(p).items);
  let many = p; for (let i = 0; i < SCENE_MAX_KEYS + 5; i++) many = L.placeLight(many, B, g, i / 30, {}, true); check('キーの数の上限', lights(many)[0].keys.length === SCENE_MAX_KEYS);
}

// ---- 切り分け・写し ------------------------------------------------------------------------------
{
  let p = L.applyLook(BASE, B, 'fire'); const g = lights(p)[0].id; p = L.placeLight(p, B, g, 0, { x: 0.2 }, true); p = L.placeLight(p, B, g, 1.5, { x: 0.9, level: 0.5 }, true); p = E.setKeyEase(p, B, g, 0, 'linear'); freeze(p);
  const s = must(E.splitCut(p, B, 0.7)); const n = s.p.cuts.findIndex((c) => c.id === B); const [a, b] = [s.p.cuts[n], s.p.cuts[n + 1]]; const bad: string[] = [];
  const src = lights(p)[0];
  for (const t of [0, 0.3, 0.6, 0.7, 0.9, 1.4, 1.8]) { const l = (t < 0.7 - 1e-9 ? a : b).lighting!.lights[0]; const u = t < 0.7 - 1e-9 ? t : t - 0.7; const want = L.sampleLightKey(src.keys, t); const got = L.sampleLightKey(l.keys, u); if (!near(want.x, got.x, 1e-6) || !near(want.level, got.level, 1e-6)) bad.push(`${t}: ${want.x} ${got.x}`); if (!near(L.flickerAt(src, t), L.flickerAt(l, u), 1e-6)) bad.push(`${t} のゆらぎ`); }
  none('切り分け: 光の場所もゆらぎも、切れ目でとばない', bad); check('切り分け: id は全部違う', idsOk(s.p));
  const d = must(E.duplicateCut(p, B)).p; const c = d.cuts[n + 1]; check('カットの写し: 光の id だけ新しい', idsOk(d) && diff({ ...lights(p)[0], id: '' }, { ...c.lighting!.lights[0], id: '' }) === null);
  const all = copyLook(p, B, { lighting: true }); check('見た目を写す: ほかの全部のカットに入る・id は別', all.cuts.every((x) => x.lighting?.lights.length === 1) && idsOk(all) && copyLook(all, B, { lighting: true }) === all);
  const none1 = copyLook(all, B, { bg: true }); check('見た目を写す: 頼まなければ照明は変わらない', none1.cuts.every((x, i) => x.lighting === all.cuts[i].lighting));
  check('見た目を写す: 照明の無いカットからなら、ほかも外れる', copyLook(L.clearLighting(all, B), B, { lighting: true }).cuts.every((x) => !('lighting' in x)));
}
{
  const f = { flicker: 0.6, seed: 12, from: 0 }; const v = Array.from({ length: 200 }, (_, i) => L.flickerAt(f, i / 60)); let jump = 0; for (let i = 1; i < v.length; i++) jump = Math.max(jump, Math.abs(v[i] - v[i - 1]));
  check('ゆらぎ: 0.4〜1 の中・コマの間でとばない・時刻だけで決まる', v.every((x) => x >= 0.4 - 1e-9 && x <= 1) && jump < 0.35 && Math.max(...v) - Math.min(...v) > 0.2 && L.flickerAt(f, 1.234) === L.flickerAt(f, 1.234), jump.toFixed(3));
  check('ゆらぎ 0 はいつも 1', L.flickerAt({ flicker: 0, seed: 1 }, 3) === 1);
}
{
  const r = must(L.addLight(BASE, B, 'point', { depth: 0 }, { x: 0.5, y: 0.5 })); const c = cut(r.p); const q = { ...cutView(c, 0, r.p) }; const zoom = { ...q, cam: { ...q.cam, x: 0.5, y: 0.5, zoom: 2, rot: 0 } }; const a = L.frameLighting(c, 0, { ...zoom, cam: { ...zoom.cam, zoom: 1 } }, r.p)!.lights[0]; const b = L.frameLighting(c, 0, zoom, r.p)!.lights[0];
  check('カメラを寄せると、電球の届く広さも一緒に大きくなる', near(b.radius, a.radius * 2, 1e-6) && near(a.x, b.x, 1e-6), `${a.radius} ${b.radius}`);
  const sun = must(L.addLight(BASE, B, 'sun')); const cs = cut(sun.p); const s1 = L.frameLighting(cs, 0, { ...zoom, dx: 0, dy: 0, cam: { ...zoom.cam, zoom: 1 } }, sun.p)!.lights[0]; const s2 = L.frameLighting(cs, 0, zoom, sun.p)!.lights[0]; check('遠くの光は、カメラを寄せても向きが同じ', near(s1.dx, s2.dx) && near(s1.dy, s2.dy));
  check('消した光・明るさ 0 の光は計算しない', L.frameLighting(cut(L.setLight(r.p, B, r.id, { off: true })), 0, zoom, r.p)!.lights.length === 0 && L.frameLighting(cut(L.placeLight(r.p, B, r.id, 0, { level: 0 })), 0, zoom, r.p)!.lights.length === 0);
}

// ---- 立体感・絵 -----------------------------------------------------------------------------------
{
  const m = BASE.cast[0].id; const p = L.setCastRelief(BASE, m, { ...RELIEF_DEFAULT, strength: 9 }); check('キャラの立体感: 端に収めて入る・null で消える', p.cast[0].relief!.strength === 2 && !('relief' in L.setCastRelief(p, m, null).cast[0]) && L.setCastRelief(BASE, m, null) === BASE);
  const i = must(E.addImage(BASE, { name: '絵', mime: 'image/png', bytes: Uint8Array.from([1]), width: 40, height: 30 })); const n = must(E.addImage(i.p, { name: '法線', mime: 'image/png', bytes: Uint8Array.from([2]), width: 40, height: 30 })); const q = L.setImageRelief(n.p, i.id, RELIEF_FLAT, n.id);
  check('絵の立体感: 自分で作ったノーマルマップを指せる・自分や無い絵は指せない', q.images[0].normalId === n.id && L.setImageRelief(n.p, i.id, null, i.id).images[0].normalId === undefined && L.setImageRelief(n.p, i.id, null, 'zz').images[0].normalId === undefined);
  check('ノーマルマップの絵を消すと、指していた所も外れる', !('normalId' in E.removeImage(q, n.id).images[0]));
}

// ---- 保存 ---------------------------------------------------------------------------------------
{
  let p = L.applyLook(BASE, B, 'neon'); p = L.applyLook(p, A, 'fire'); const g = lights(p)[0].id; p = L.placeLight(p, B, g, 0.5, { x: 0.4 }, true); p = E.setKeyEase(p, B, g, 0.5, 'step'); p = must(E.splitCut(p, A, 0.6)).p; p = L.setCastRelief(p, p.cast[0].id, { ...RELIEF_DEFAULT, parts: { head: 0.5 } });
  const i = must(E.addImage(p, { name: '絵', mime: 'image/png', bytes: Uint8Array.from([1]), width: 40, height: 30 })); const n = must(E.addImage(i.p, { name: '法線', mime: 'image/png', bytes: Uint8Array.from([2]), width: 40, height: 30 })); p = L.setImageRelief(n.p, i.id, RELIEF_FLAT, n.id); p = E.setItem(p, B, cut(p).items[0].id, { unlit: true });
  const bytes = await packScene(p, png); const back = await unpackScene(bytes, png);
  check('保存: 開き直しても、照明・立体感・当てない印が同じ', diff(back.project.cuts, p.cuts) === null && diff(back.project.images.map((x) => [x.relief, x.normalId]), p.images.map((x) => [x.relief, x.normalId])) === null && diff(back.project.cast.map((x) => x.relief), p.cast.map((x) => x.relief)) === null, diff(back.project.cuts, p.cuts) ?? '');
  const files = await unzip(bytes, { maxTotal: 1e9, maxEntry: 1e9 }); type Doc = { cuts: Record<string, unknown>[]; images: Record<string, unknown>[] };
  const doc = (): Doc => JSON.parse(new TextDecoder().decode(files.find((f) => f.name === 'project.json')!.data)) as Doc; const open = async (d: Doc) => (await unpackScene(zipStore(files.map((f) => (f.name === 'project.json' ? { name: f.name, data: new TextEncoder().encode(JSON.stringify(d)) } : f))), png)).project;
  const old = doc(); for (const c of old.cuts) delete c.lighting; const q = await open(old); check('古いファイル: 照明の欄が無ければ、照明なしで開く', q.cuts.every((c) => !('lighting' in c)));
  const odd = doc(); odd.cuts[0].lighting = 'x'; odd.cuts[1].lighting = { on: 'yes', ambient: 'red', level: 1e9, look: 'zz', gloss: null, lights: [null, { kind: 'laser', id: 'g901' }, { kind: 'sun' }, { kind: 'point', id: 'g902', keys: 'x', radius: -3, seed: 'a' }, ...Array.from({ length: 20 }, (_, i) => ({ kind: 'sun', id: `g${910 + i}`, keys: [{ t: 'a', x: 1e9, level: -1 }] }))] }; odd.images[0].normalId = 'nai'; odd.images[0].relief = { strength: 'a' };
  const w = await open(odd); const lw = w.cuts[1].lighting!; check('こわれた値: 落ちずに直して開く', !('lighting' in w.cuts[0]) && lw.on && lw.ambient === '#ffffff' && lw.level === 2 && lw.look === 'soft' && lw.lights.length <= SCENE_MAX_LIGHTS && lw.lights.length > 0 && lw.lights.every((l) => diff(l, L.limLight(l)) === null && l.keys.every((k) => k.x <= 2 && k.level >= 0)) && idsOk(w) && w.images[0].normalId === undefined, JSON.stringify(lw).slice(0, 200));
  const plain = await packScene(BASE, png); check('照明を使わない作品のファイルに、新しい言葉が入らない', !/lighting|relief|normalId|unlit/.test(new TextDecoder().decode((await unzip(plain, { maxTotal: 1e9, maxEntry: 1e9 })).find((f) => f.name === 'project.json')!.data)));
}

// ---- タイムラインと選択 ------------------------------------------------------------------------------
{
  let p = L.applyLook(BASE, B, 'neon'); const [a, b] = lights(p); p = L.placeLight(p, B, a.id, 1, { x: 0.5 }, true); const rows = buildRows(p, B); const ls = rows.filter((r) => r.kind === 'lights');
  check('タイムライン: 光の数だけ行が出る・無い作品には出ない', ls.length === 2 && buildRows(BASE, B).every((r) => r.kind !== 'lights') && ls[0].blocks[0].id === a.id && ls[1].blocks[0].id === b.id);
  check('タイムライン: 2 つ以上のキーだけ ◆', ls[0].keys.length === 2 && ls[0].keys.every((k) => k.who === a.id) && ls[1].keys.length === 0);
  const pick = pickOf(ls[0].blocks[0]); check('選ぶ: 帯 → 光・照明の段が開く', JSON.stringify(pick) === JSON.stringify({ kind: 'light', id: a.id }) && isPicked(pick, ls[0].blocks[0]) && stepFor(pick) === 6 && stepFor({ kind: 'key', cutId: B, who: a.id, t: 0 } as never, p) === 6 && stepFor({ kind: 'key', cutId: B, who: null, t: 0 } as never, p) === 2);
  check('吸い付き: 光の帯は、吸い付く先を増やさない', snapTargets(ls.map((r) => ({ ...r, keys: [] })), -1, 'x').length === snapTargets([], -1, 'x').length);
  const st = createSceneStore(p); st.setView({ cutId: B }); st.setView({ pick }); check('選んだ光は残る', st.view.pick?.kind === 'light'); st.commit(L.removeLight(p, B, a.id), '消す'); check('光を消すと、選択も外れる', st.view.pick === null || st.view.pick.kind !== 'light'); st.undo(); check('元に戻すと、光も戻る', lights(st.project).length === 2);
}

// ---- 描画の道筋 --------------------------------------------------------------------------------------
{
  const litCount = (c: FakeCtx): number => c.lit;
  const a = shot(BASE, 1, 10); check('照明の無い作品: 今までの描き方だけ（光の計算を呼ばない）', litCount(a) === 0 && a.bad.length === 0, a.bad[0] ?? '');
  const off = shot(L.setLighting(L.applyLook(BASE, B, 'stage'), B, { on: false }), 1, 10); check('照明を切ったカット: 無いときと同じ命令', sameOps(a.ops, off.ops) === null, sameOps(a.ops, off.ops) ?? '');
  const p = L.applyLook(BASE, B, 'stage'); const other = shot(p, 0, 10); check('ほかのカットは変わらない', sameOps(shot(BASE, 0, 10).ops, other.ops) === null);
  const n = cut(p).items.length; const lit = shot(p, 1, 10); check('照明のあるカット: 背景と、置いた物の全部に光を当てる・重ねの保存と戻しが合う', litCount(lit) === 1 + n && lit.bad.length === 0 && lit.depth === 0, `${litCount(lit)} 回 / 置いた物 ${n} ${lit.bad[0] ?? ''}`);
  let q = p; for (const it of cut(p).items) q = E.setItem(q, B, it.id, { unlit: true }); check('「光を当てない」の印: 背景だけに当たる', litCount(shot(q, 1, 10)) === 1);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
