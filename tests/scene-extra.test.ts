// Run with: node --experimental-strip-types --no-warnings tests/scene-extra.test.ts
// 11 動画の追加分の試験: 効果（effects）・吹き出し（bubble）・並びと登場と退場（layouts）・台本（script）・背景の層・それらの保存。canvas は偽物（呼ばれた命令を書きとめる）。
import type { PngCodec } from '../src/rig/types.ts';
import { BUBBLES, BUBBLE_DEFAULT, autoSpot, layoutBubble, paintBubble } from '../src/scene/bubble.ts';
import type { Area } from '../src/scene/bubble.ts';
import * as E from '../src/scene/edit.ts';
import { EFFECTS, effectInfo, effectLevel, paintEffect, rand } from '../src/scene/effects.ts';
import { ENTRANCES, EXITS, LAYOUTS, applyEntrance, applyExit, applyLayout, copyLook, spread } from '../src/scene/layouts.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { ScenePainter } from '../src/scene/paint.ts';
import type { Ctx2D, PaintEnv } from '../src/scene/paint.ts';
import { castMotions } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import { buildFromScript, parseScript, splitLong } from '../src/scene/script.ts';
import type { ScriptOptions } from '../src/scene/script.ts';
import { createSceneStore } from '../src/scene/store.ts';
import { letters } from '../src/scene/text.ts';
import { buildRows, isPicked, pickOf, stepFor } from '../src/scene/timeline-model.ts';
import { layoutOf } from '../src/scene/timeline.ts';
import { CUT_MAX, SCENE_FPS, SCENE_MAX_CUTS, SCENE_MAX_EFFECTS, SCENE_MAX_ITEMS, SCENE_MAX_KEYS, SCENE_MAX_LINES, SCENE_MAX_SECONDS, SCENE_TEXT_MAX } from '../src/scene/types.ts';
import type { ActorItem, Bubble, Cut, Effect, EffectKind, ImageItem, PlaceKey, SceneItem, SceneProject } from '../src/scene/types.ts';
import { samplePlace } from '../src/scene/view.ts';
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
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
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
  const ids = [...p.cast, ...p.images, ...p.sounds, ...p.music, ...p.cuts, ...p.cuts.flatMap((c) => [...c.items, ...c.items.flatMap((i) => (i.kind === 'actor' ? i.motions : [])), ...c.shakes, ...c.effects, ...c.lines, ...c.sounds])].map((x) => x.id);
  return new Set(ids).size === ids.length && ids.every((i) => Number(/\d+$/.exec(i)![0]) < p.nextId);
}
const secondsOf = (p: SceneProject): number => p.cuts.reduce((n, c) => n + c.duration, 0);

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
  drawImage(_s: unknown, ...v: number[]): void { this.op('drawImage', v); }
  measureText(s: string): { width: number } { const px = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10); return { width: [...s].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.55 : 1), 0) * px }; }
  private grad(name: string, v: number[]): { addColorStop(o: number, c: string): void } {
    this.op(name, v);
    return { addColorStop: (o, c) => { if (!(o >= 0 && o <= 1) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$|^rgba\(/i.test(c)) this.bad.push(`色の段 ${o} ${c}`); this.op('stop', [o, c]); } };
  }
  createRadialGradient(...v: number[]): unknown { return this.grad('radial', v); }
  createLinearGradient(...v: number[]): unknown { return this.grad('linear', v); }
}
const as = (c: FakeCtx): Ctx2D => c as unknown as Ctx2D;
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
let made = 0;
const env: PaintEnv = { createCanvas: () => { made++; return { ctx: as(new FakeCtx()), source: {} as CanvasImageSource }; }, image: () => ({}) as CanvasImageSource };
const VISIBLE = new Set(['fill', 'stroke', 'fillRect', 'drawImage', 'fillText']);
function shot(p: SceneProject, index: number, local: number, w = p.width, h = p.height): FakeCtx {
  const c = new FakeCtx(); new ScenePainter(env).paintCut(as(c), w, h, p, { index, local }); return c;
}
const drawn = (c: FakeCtx): number => c.ops.filter((o) => VISIBLE.has(o.name)).length;

// 出演者（正面・横向き）と絵を持つ作品
const BASE = ((): { p: SceneProject; front: string; side: string; img: string } => {
  let p = E.newProject(); const f = must(addMannequin(p, 'アキ')); p = f.p; const s = must(addMannequin(p, 'ハル', 'side')); p = s.p;
  const i = must(E.addImage(p, { name: '雲', mime: 'image/png', bytes: new Uint8Array(4), width: 400, height: 300 }));
  return freeze({ p: i.p, front: f.id, side: s.id, img: i.id });
})();
/** 大きさと fps と長さを決めた 1 カットの作品。 */
const room = (duration: number, o: { fps?: number; wide?: boolean } = {}): SceneProject => {
  const p = E.setProject(BASE.p, { fps: o.fps ?? 30, ...(o.wide ? { width: 1920, height: 1080 } : {}) });
  return E.setCutDuration(p, 'c1', duration);
};

// ---- 効果: 編集 ----
{
  const p = freeze(room(3)); const bad: string[] = [];
  let q = p;
  for (const e of EFFECTS) {
    const r = must(E.addEffect(q, 'c1', 1.234, e.id)); q = freeze(r.p); const x = E.cutOf(q, 'c1')!.effects.find((v) => v.id === r.id)!;
    if (x.kind !== e.id || x.layer !== e.layer || x.color !== e.color || x.duration !== e.duration || x.amount !== e.amount || x.start !== (e.duration === null ? 0 : 37 / 30)) bad.push(e.name);
  }
  none('効果: 11 種とも決めた既定で足せる（続く物はカットの頭から・短い物は今のコマから）', bad);
  check('効果: 足しても元の作品は変わらず、id は重ならず、時刻の順に並ぶ', p.cuts[0].effects.length === 0 && idsOk(q) && q.cuts[0].effects.every((e, i, a) => !i || a[i - 1].start <= e.start));
  check('効果: どの種類も情報が引ける・種類の id は重ならない', EFFECTS.every((e) => effectInfo(e.id) === e) && new Set(EFFECTS.map((e) => e.id)).size === 11);
  const id = q.cuts[0].effects[0].id; const cur = q.cuts[0].effects[0];
  check('効果: 変わらない直し・無い id・無いカットは同じ物を返す', E.setEffect(q, 'c1', id, {}) === q && E.setEffect(q, 'c1', id, { amount: cur.amount, start: cur.start, color: cur.color }) === q && E.setEffect(q, 'c1', 'zz', { amount: 0 }) === q && E.setEffect(q, 'zz', id, { amount: 0 }) === q
    && E.removeEffect(q, 'c1', 'zz') === q && E.removeEffect(q, 'zz', id) === q && E.addEffect(q, 'zz', 0, 'rain').p === q);
  const wild = E.setEffect(q, 'c1', id, { amount: NaN, speed: Infinity, angle: -1e9, x: NaN, y: 99, start: NaN, duration: -5 }); const w = wild.cuts[0].effects.find((e) => e.id === id)!;
  check('効果: 変な値でも範囲の中（NaN を残さない）', Object.values(w).every((v) => typeof v !== 'number' || Number.isFinite(v)) && w.amount >= 0 && w.amount <= 1 && w.speed >= 0 && w.speed <= 5 && w.angle >= -360 && w.angle <= 360 && w.y === 1.5 && w.start === 0 && w.duration === 0.05, JSON.stringify(w));
  const late = E.setEffect(q, 'c1', id, { start: 99 }).cuts[0].effects.at(-1)!;
  check('効果: 始まりはカットの最後のコマまで・動かしても時刻の順', late.id === id && near(late.start, 3 - 1 / 30));
  let full = p; for (let i = 0; i < SCENE_MAX_EFFECTS; i++) full = must(E.addEffect(full, 'c1', 0, 'snow')).p;
  const over = E.addEffect(full, 'c1', 0, 'snow'); check('効果: 上限を越えたら足さずに同じ物', over.p === full && over.id === null);
  check('効果: 消すと無くなり、ほかは同じ物のまま', ((): boolean => { const z = E.removeEffect(q, 'c1', id); return z.cuts[0].effects.length === 10 && z.cuts[0].effects.every((e) => q.cuts[0].effects.includes(e)); })());
  const dup = must(E.duplicateCut(q, 'c1')); check('効果: カットの写しでは id だけ新しい・並びの番号（seed）は同じ', idsOk(dup.p) && dup.p.cuts[1].effects.every((e, i) => e.id !== q.cuts[0].effects[i].id && diff({ ...e, id: '' }, { ...q.cuts[0].effects[i], id: '' }) === null));
}

// ---- 効果: 絵 ----
const fx = (kind: EffectKind, o: Partial<Effect> = {}): Effect => { const d = effectInfo(kind); return { id: 'f1', kind, start: 0, duration: d.duration, amount: d.amount, speed: 1, angle: d.angle ?? 0, x: 0.5, y: 0.4, color: d.color, seed: 5, layer: d.layer, ...o }; };
{
  const r = rng(3); const bad: string[] = []; let blank = '';
  for (const e of EFFECTS) for (const [W, H] of [[1080, 1920], [1920, 1080], [128, 3840], [3840, 128]]) for (const amount of [0, 0.02, 0.5, 1]) {
    // 上限の大きさは軽い組だけ
    if (e.id === 'tone' && Math.max(W, H) / Math.min(W, H) > 3 && amount !== 1) continue;
    const c = new FakeCtx(); const duration = r() < 0.5 ? null : 0.05 + r() * 2;
    const x = fx(e.id, { amount, duration, start: r() < 0.3 ? -r() * 50 : r(), speed: r() * 5, angle: r() * 720 - 360, x: r() * 2 - 0.5, y: r() * 2 - 0.5, seed: Math.floor(r() * 1e12) });
    for (const t of [x.start - 0.1, x.start, x.start + 0.02, x.start + (duration ?? 2) * 0.7, x.start + (duration ?? 2), 119.9]) paintEffect(as(c), W, H, x, t, 2 + r());
    if (c.bad.length) bad.push(`${e.name} ${W}×${H} 量 ${amount}: ${c.bad[0]}`);
    if (c.depth) bad.push(`${e.name}: save と restore の数が合わない`);
    if (amount === 0 && c.ops.length) bad.push(`${e.name}: 量 0 なのに描いている`);
  }
  none('効果: どの種類・枠・量・時刻でも、描けない値（NaN・負の半径・範囲の外の濃さ）を出さない', bad);
  for (const e of EFFECTS) { const c = new FakeCtx(); paintEffect(as(c), 1080, 1920, fx(e.id), 0.1, 3); if (!drawn(c)) blank += e.name; }
  check('効果: 既定のまま、どれも何かが描かれる', blank === '', blank);
  const twice = EFFECTS.filter((e) => { const [a, b] = [new FakeCtx(), new FakeCtx()]; paintEffect(as(b), 1080, 1920, fx(e.id), 2.9, 3); b.ops = []; for (const c of [a, b]) paintEffect(as(c), 1080, 1920, fx(e.id), 0.2, 3); return sameOps(a.ops, b.ops, 0) !== null; });
  check('効果: 時刻だけで決まる（先にどのコマを描いていても同じ）', twice.length === 0, twice.map((e) => e.name).join());
  let mean = 0; let ok = true; for (let i = 0; i < 20000; i++) { const v = rand(7, i); mean += v / 20000; if (!(v >= 0 && v < 1)) ok = false; }
  check('効果: 乱数は 0 以上 1 未満・片寄らない・番号が違えば違う', ok && near(mean, 0.5, 0.02) && rand(1, 2) !== rand(2, 1) && rand(1e12, 5) === rand(1e12, 5));
}
{
  const bad: string[] = [];
  for (const e of EFFECTS) {
    const a = fx(e.id, { start: 1, duration: 1 }); const lv = (t: number): number => effectLevel(a, t, 3);
    if (lv(0.99) !== 0 || lv(2) !== 0 || lv(2.5) !== 0 || !(lv(1.5) > 0)) bad.push(`${e.name}: 効いている間`);
    for (let t = 0; t < 3; t += 0.01) if (!(lv(t) >= 0 && lv(t) <= 1)) bad.push(`${e.name}: 強さ ${lv(t)}`);
    const n = fx(e.id, { start: 0, duration: null });
    if (e.id !== 'flash' && ![0, 1, 2.99].every((t) => effectLevel(n, t, 3) === 1)) bad.push(`${e.name}: カットの頭から終わりまで`);
  }
  none('効果: 決めた間だけ効き、強さは 0〜1・カットの頭からの物は初めのコマから出ている', bad);
  check('効果: 閃光は明るく始まり、弱まるだけ', ((): boolean => { let last = 2; for (let t = 0; t < 0.35; t += 0.01) { const v = effectLevel(fx('flash'), t, 3); if (v > last) return false; last = v; } return effectLevel(fx('flash'), 0, 3) === 1 && last < 0.1; })());
}
{
  // カットを短くした後: 前のカットは切り替えの間だけ終わりの先も描かれる。終わりより後ろに始まる物が出てはいけない（セリフと同じ）
  let p = room(3); p = must(E.addEffect(p, 'c1', 2, 'flash')).p; p = E.setEffect(p, 'c1', p.cuts[0].effects[0].id, { duration: null }); p = must(E.addEffect(p, 'c1', 2.1, 'focus')).p; p = E.setCutDuration(p, 'c1', 2);
  const seen: string[] = [];
  for (const f of [60, 61, 63, 70]) { const c = shot(p, 0, f); if (c.bad.length) seen.push(`${f} コマ目 ${c.bad[0]}`); if (drawn(c) > 1) seen.push(`${f} コマ目に効果`); }
  none('効果: カットの終わりより後ろに始まる物は、次のカットへの切り替えの間にも出ない（濃さも NaN にならない）', seen);
}
{
  const p = E.setEffect(must(E.addEffect(room(3), 'c1', 0, 'tone')).p, 'c1', 'zz', {}); const id = p.cuts[0].effects[0].id;
  const painter = new ScenePainter(env); const draw = (q: SceneProject, w = 540, h = 960): FakeCtx => { const c = new FakeCtx(); painter.paintCut(as(c), w, h, q, { index: 0, local: 9 }); return c; };
  made = 0; const c = draw(p); draw(p); draw(p); const once = made;
  check('トーン: 1 枚だけ作って使い回し、枠いっぱいに置く', once === 1 && c.ops.some((o) => o.name === 'drawImage' && o.args.join() === '0,0,1080,1920' && near(o.m[0], 0.5)));
  for (const patch of [{ color: '#ff0000' }, { amount: 0.9 }, { angle: 45 }]) draw(E.setEffect(p, 'c1', id, patch));
  draw(p, 270, 480); check('トーン: 色・濃さ・向き・大きさが変わったら作り直す', made === 5, String(made));
  for (let i = 0; i < 20; i++) draw(E.setEffect(p, 'c1', id, { amount: i / 20 + 0.01 })); check('トーン: つまみを動かし続けても描ける', !draw(p).bad.length);
}

// ---- 効果: 分けても続く ----
{
  const bad: string[] = [];
  for (const fps of SCENE_FPS) for (const e of EFFECTS) for (const duration of e.id === 'flash' ? [1.5] : [null, 1.5]) for (const at of [0.5, 1.25]) {
    let p = room(3, { fps, wide: fps === 24 }); p = must(E.addEffect(p, 'c1', 0, e.id, { start: 0, duration })).p; p = E.camera(p, 'c1', 0, { zoom: 1.3 }, true); p = E.camera(p, 'c1', 3, { x: 0.8, zoom: 2 }, true); p = E.setKeyEase(p, 'c1', null, 0, 'linear');
    p = must(E.addImageItem(p, 'c1', BASE.img)).p; p = freeze(must(E.addShake(p, 'c1', 0.1, { duration: 2 })).p);
    const s = must(E.splitCut(p, 'c1', at)); const n = layoutOf(s.p).spans[0].frames;
    if (!idsOk(s.p)) bad.push(`${e.name}: id`);
    for (const f of [0, 1, n - 1, n, n + 1, n + Math.round(fps / 3), 3 * fps - 1]) {
      const d = sameOps(shot(p, 0, f).ops, (f < n ? shot(s.p, 0, f) : shot(s.p, 1, f - n)).ops); if (d) bad.push(`${e.name} ${fps}fps ${at} 秒で分けて ${f} コマ目: ${d}`);
    }
  }
  none('分ける: どの効果も、分ける前と同じ絵が続く（11 種・4 つの fps・途中で終わる物も）', bad);
}
{
  const jump = (start: number, at: number, kind: EffectKind = 'rain'): string[] => {
    const p = E.setEffect(must(E.addEffect(room(3), 'c1', 0, kind)).p, 'c1', 'f7', {}); const q = E.setEffect(p, 'c1', p.cuts[0].effects[0].id, { start }); const s = must(E.splitCut(q, 'c1', at)).p; const n = layoutOf(s).spans[0].frames; const out: string[] = [];
    for (let i = 0; i < 8; i++) { const a = effectLevel(q.cuts[0].effects[0], (n + i) / 30, 3); const b = Math.max(0, ...s.cuts[1].effects.map((e) => effectLevel(e, i / 30, s.cuts[1].duration))); if (!near(a, b, 1e-6)) out.push(`${i} コマ目 ${a.toFixed(2)} が ${b.toFixed(2)}`); }
    return out;
  };
  none('分ける: なだらかに出てくる途中（出始めて 0.1 秒）で分けても、濃さが飛ばない', jump(1, 1.1));
  none('分ける: 効果の始まりちょうどで分けても、なだらかに出てくる', jump(1, 1));
}
{
  // 「カットの終わりまで」の閃光は、カットの長さで弱まり方が決まる
  let p = must(E.addEffect(room(3), 'c1', 0, 'flash')).p; p = E.setEffect(p, 'c1', p.cuts[0].effects[0].id, { duration: null }); const s = must(E.splitCut(p, 'c1', 1.5)).p;
  const bad = [0, 20, 44, 45, 80].filter((f) => sameOps(shot(p, 0, f).ops, (f < 45 ? shot(s, 0, f) : shot(s, 1, f - 45)).ops) !== null).map((f) => `${f} コマ目`);
  none('分ける: カットの終わりまで続く閃光も、分ける前と同じ弱まり方', bad);
}
{
  const p0 = must(E.addLayer(room(3), 'c1', BASE.img, 0.5)); const p = E.setScroll(p0.p, 'c1', p0.id, 0.37, -0.2); const s = must(E.splitCut(p, 'c1', 1)).p;
  const bad = [0, 29, 30, 31, 80].map((f) => ({ f, d: sameOps(shot(p, 0, f).ops, (f < 30 ? shot(s, 0, f) : shot(s, 1, f - 30)).ops) })).filter((x) => x.d).map((x) => `${x.f} コマ目 ${x.d}`);
  none('分ける: 流し続けている絵が、分けた所で頭に戻らない', bad);
  let q = p; for (const at of [0.3, 0.9]) q = must(E.splitCut(q, q.cuts.at(-1)!.id, at)).p;
  check('分ける: 続けて分けても流れの速さは同じ', q.cuts.every((c) => (c.items[0] as ImageItem).scroll?.x === 0.37));
}
{
  let p = room(3); p = must(E.addEffect(p, 'c1', 1, 'focus', { duration: 1 })).p; const at = (t: number): readonly [number[], number[]] => { const s = must(E.splitCut(p, 'c1', t)).p; return [s.cuts[0].effects.map((e) => e.start), s.cuts[1].effects.map((e) => e.start)]; };
  check('分ける: 始まりちょうどは後ろだけ・終わりちょうどは前だけ・途中は両方（後ろは負の時刻から）', diff(at(1), [[], [0]]) === null && diff(at(2), [[1], []]) === null && diff(at(1.5), [[1], [-0.5]]) === null, JSON.stringify([at(1), at(2), at(1.5)]));
}

// ---- 背景の層・流れる絵 ----
{
  const p = freeze(room(3)); const r = must(E.addLayer(p, 'c1', BASE.img, 0.5)); const it = r.p.cuts[0].items[0] as ImageItem;
  check('層: 枠を埋める大きさ・決めた奥行き・キー 1 つ', it.depth === 0.5 && it.keys.length === 1 && it.keys[0].size * p.height * (400 / 300) >= p.width && it.keys[0].size >= 1);
  check('層: 無い絵・無いカット・無い物・人は、同じ物を返す', ((): boolean => { const a = must(E.addActor(p, 'c1', BASE.front)); return E.addLayer(p, 'c1', 'zz', 0).p === p && E.addLayer(p, 'zz', BASE.img, 0).p === p && E.makeLayer(r.p, 'c1', 'zz') === r.p && E.makeLayer(a.p, 'c1', a.id) === a.p && E.setScroll(a.p, 'c1', a.id, 1, 0) === a.p && E.setScroll(r.p, 'c1', 'zz', 1, 0) === r.p; })());
  let q = p; for (let i = 0; i < SCENE_MAX_ITEMS; i++) q = must(E.addLayer(q, 'c1', BASE.img, 0)).p; check('層: 置ける数いっぱいなら足さない', E.addLayer(q, 'c1', BASE.img, 0).p === q);
  const moved = E.place(r.p, 'c1', r.id, 0, { alpha: 0.4, flip: true, rot: 20 }); const again = E.makeLayer(moved, 'c1', r.id).cuts[0].items[0]; check('層: 作り直しても、透け具合と左右の向きと奥行きは残る', again.keys[0].alpha === 0.4 && again.keys[0].flip && again.keys[0].rot === 0 && again.depth === 0.5);
  check('層: 細長い絵や 1 画素の絵でも大きさは範囲の中', [[1, 9999], [9999, 1], [1, 1]].every(([width, height]) => { const v = E.layerSize({ width: 1080, height: 1920 }, { width, height }); return v >= 0.02 && v <= 6; }));
  const s = E.setScroll(r.p, 'c1', r.id, 0.3, 0); const sc = (x: SceneProject): ImageItem['scroll'] => (x.cuts[0].items[0] as ImageItem).scroll;
  check('流れ: 付ける・同じ値は同じ物・0 で項目ごと無くなる・速すぎは止める', sc(s)?.x === 0.3 && E.setScroll(s, 'c1', r.id, 0.3, 0) === s && E.setScroll(r.p, 'c1', r.id, 0, 0) === r.p && !('scroll' in E.setScroll(s, 'c1', r.id, 0, 0).cuts[0].items[0]) && sc(E.setScroll(r.p, 'c1', r.id, 99, -99))?.x === 4 && sc(E.setScroll(r.p, 'c1', r.id, 99, -99))?.y === -4);

  /** 横 1 列（y の真ん中を通る絵）が枠の左端から右端まで、すき間なく覆うか。 */
  const covers = (x: SceneProject, f: number): boolean => {
    const boxes = shot(x, 0, f).ops.filter((o) => o.name === 'drawImage').map((o) => { const [ax, , aw] = o.args as number[]; const a = o.m[0] * ax + o.m[4]; const b = a + o.m[0] * aw; return [Math.min(a, b), Math.max(a, b)]; }).sort((a, b) => a[0] - b[0]);
    let at = 0; for (const [a, b] of boxes) { if (a > at + 1e-6) return false; at = Math.max(at, b); } return at >= x.width - 1e-6;
  };
  const bad: string[] = []; for (const v of [0.3, -0.3, 1.7, -4]) for (const flip of [false, true]) for (let f = 0; f < 90; f += 7) if (!covers(E.place(E.setScroll(r.p, 'c1', r.id, v, 0), 'c1', r.id, 0, { flip }), f)) bad.push(`速さ ${v}・${f} コマ目`);
  none('流れ: どのコマでも、枠の左端から右端まですき間が無い（左右どちら向き・反転でも）', bad);
  const big = E.setProject(BASE.p, { width: 3840, height: 1080 }); const dot = must(E.addImage(big, { name: '点', mime: 'image/png', bytes: new Uint8Array(4), width: 8, height: 8 })); const d = must(E.addImageItem(dot.p, 'c1', dot.id));
  check('流れ: 小さい絵（枠の 2 %）を流しても、枠の端まで並ぶ', covers(E.setScroll(d.p, 'c1', d.id, 0.1, 0), 5));
}

// ---- 吹き出し ----
const ST = E.SUBTITLE_DEFAULT;
const TEXTS = ['あ', 'はい。', 'え、ほんとに？！', 'きょうはとてもいい天気なので、みんなで散歩に行きましょう。', 'おい！\n待てって言ってるだろ！！', 'Hello, world 2026!', '👨‍👩‍👧‍👦と🇯🇵が「ッ」ー〜…', ' 　 ', '', '\n\n\n', 'あ'.repeat(120)];
{
  const bad: string[] = [];
  for (const text of TEXTS) for (const { id: kind } of BUBBLES) for (const vertical of [true, false]) for (const [W, H] of [[1080, 1920], [1920, 1080], [128, 128]]) {
    const b: Bubble = { kind, vertical, size: 1, at: null }; const c = new FakeCtx(); const l = layoutBubble(as(c), W, H, ST, b, text); const what = `「${text.slice(0, 8)}」${kind}${vertical ? '縦' : '横'} ${W}×${H}`;
    if (![l.px, l.w, l.h, l.textW, l.textH, l.advance].every((v) => Number.isFinite(v) && v > 0)) bad.push(`${what}: 大きさ ${JSON.stringify(l)}`);
    if (l.w > W * 0.86 + 1e-6 || l.h > H * 0.6 + 1e-6) bad.push(`${what}: 大きすぎ ${l.w.toFixed(0)}×${l.h.toFixed(0)}`);
    if (l.lines.join('').replace(/\s/g, '') !== text.replace(/\s/g, '')) bad.push(`${what}: 字が減った ${l.lines.join('|')}`);
    if (l.w < l.textW || l.h < l.textH) bad.push(`${what}: 字がはみ出す`);
    for (const target of [null, { x: W / 2, y: H / 2, r: 10 }, { x: W / 2 + 1e-9, y: H / 2, r: 0 }, { x: 0, y: H, r: W }, { x: W * 9, y: -H, r: 0 }]) for (const u of [-0.01, 0, 0.05, 3]) for (const typing of [false, true]) paintBubble(as(c), { ...ST, typing }, b, l, { x: W / 2, y: H / 2 }, target, u, 2);
    if (c.bad.length || c.depth) bad.push(`${what}: ${c.bad[0] ?? 'save と restore'}`);
  }
  none('吹き出し: どの文・形・向き・枠でも、字を全部入れて枠に収まり、描けない値を出さない', bad);
}
{
  const over: string[] = []; const long = 'きょうはとてもいい天気です。'.repeat(40).slice(0, SCENE_TEXT_MAX);
  for (const vertical of [true, false]) for (const size of [1, 2]) for (const [W, H] of [[1080, 1920], [1920, 1080]]) { const l = layoutBubble(as(new FakeCtx()), W, H, ST, { ...BUBBLE_DEFAULT, vertical, size }, long); if (l.w > W || l.h > H) over.push(`${vertical ? '縦書き' : '横書き'} ${size} 倍 ${W}×${H} で ${l.w.toFixed(0)}×${l.h.toFixed(0)}`); }
  none(`吹き出し: いちばん長い文（${SCENE_TEXT_MAX} 字）でも、枠の外へはみ出さない`, over);
}
{
  const count = (vertical: boolean, text: string, u: number): number => { const c = new FakeCtx(); const b = { ...BUBBLE_DEFAULT, vertical }; paintBubble(as(c), { ...ST, typing: true }, b, layoutBubble(as(c), 1080, 1920, ST, b, text), { x: 500, y: 500 }, null, u, 3); return c.ops.filter((o) => o.name === 'fillText').reduce((n, o) => n + letters(o.args[0] as string).length, 0); };
  const text = 'むかしむかし、あるところに。'; const ok = [true, false].every((v) => { let last = 0; for (let u = 0; u <= 3; u += 0.05) { const n = count(v, text, u); if (n < last || n < 1) return false; last = n; } return last === letters(text).length; });
  check('吹き出し: 1 文字ずつ出すと、減らずに増えて最後は全部出る（縦・横）', ok);
  const c = new FakeCtx(); const b = { ...BUBBLE_DEFAULT, vertical: true }; const l = layoutBubble(as(c), 1080, 1920, ST, b, 'あー。'); paintBubble(as(c), ST, b, l, { x: 540, y: 500 }, null, 1, 3);
  const g = c.ops.filter((o) => o.name === 'fillText'); check('縦書き: 上から下へ並び、「ー」は寝かせ、「。」は右上に寄せる', g.length === 3 && g[0].m[1] === 0 && near(Math.abs(g[1].m[1]), 1) && (g[2].args[1] as number) > (g[0].args[1] as number) + l.px * 0.4 && g[0].m[5] + (g[0].args[2] as number) < g[1].m[5]);
}
{
  const r = rng(11); const out: string[] = []; const face: Record<number, string[]> = { 1: [], 2: [], 3: [] }; const hit: string[] = []; let tried = 0;
  const cover = (x: number, y: number, l: { w: number; h: number }, f: Area): number => (Math.max(0, Math.min((l.w + f.w) / 2 - Math.abs(x - f.x), f.w, l.w)) * Math.max(0, Math.min((l.h + f.h) / 2 - Math.abs(y - f.y), f.h, l.h))) / Math.min(f.w * f.h, l.w * l.h);
  for (let i = 0; i < 2400; i++) {
    const [W, H] = i % 2 ? [1080, 1920] : [1920, 1080]; const S = Math.min(W, H); const n = (i % 3) + 1;
    const faces = Array.from({ length: n }, (_, z) => { const w = S * (0.18 + r() * 0.12); return { x: W * ((z + 0.3 + r() * 0.4) / n), y: H * (0.25 + r() * 0.3), w, h: w * 1.15, own: z === 0 }; });
    const l = { w: S * (0.15 + r() * 0.3), h: S * (0.15 + r() * 0.3) }; const taken: Area[] = i % 5 === 0 ? [{ x: W * r(), y: H * 0.15, w: S * 0.2, h: S * 0.2 }] : []; const f0 = faces[0];
    const at = autoSpot(W, H, l, i % 7 ? { mouth: { x: f0.x, y: f0.y + f0.h * 0.25 }, face: f0 } : null, faces, taken);
    if (!(at.x - l.w / 2 >= 0 && at.x + l.w / 2 <= W && at.y - l.h / 2 >= 0 && at.y + l.h / 2 <= H)) out.push(JSON.stringify(at));
    // 決まった格子の上に、だれにも重ならない所があるか
    let free = false;
    for (let a = 0; a <= 14 && !free; a++) for (let b = 0; b <= 20 && !free; b++) { const x = W * 0.03 + l.w / 2 + ((W * 0.94 - l.w) * a) / 14; const y = H * 0.04 + l.h / 2 + ((H * 0.78 - l.h) * b) / 20; if ([...faces, ...taken].every((f) => cover(x, y, l, f) === 0)) free = true; }
    if (!free) continue;
    tried++; const worst = Math.max(...faces.map((f) => cover(at.x, at.y, l, f)));
    if (worst > 0.2) face[n].push(`${W}×${H} で顔に ${(worst * 100).toFixed(0)} %`);
    if (taken.some((o) => cover(at.x, at.y, l, o) > 0.05)) hit.push(`${W}×${H}`);
  }
  none('自動の場所: いつも枠の中', out);
  none('自動の場所: 空いている所があれば、先に出ている吹き出しに重ならない', hit);
  none(`自動の場所: 空いている所があれば、顔の 2 割より多くは隠さない（1〜2 人・${tried} 通り）`, [...face[1], ...face[2]]);
  // 3 人が並ぶと、話し手から遠い所より、少し重なる近い所を選ぶことがある（まれなら良しとする）
  check('自動の場所: 3 人居ても、顔の 2 割より多く隠すのは 100 回に 1 回まで', face[3].length <= 8, `800 回のうち ${face[3].length} 回`);
  const big = autoSpot(1080, 1920, { w: 5000, h: 5000 }, null); check('自動の場所: 枠より大きくても NaN にならず中央', near(big.x, 540) && Number.isFinite(big.y));
}
{
  // 本物の人形で（顔・口の場所も）
  const bad: string[] = [];
  for (const wide of [false, true]) for (const n of [1, 2, 3]) for (const vertical of [true, false]) {
    let p = room(4, { wide }); const who: string[] = [];
    for (let i = 0; i < n; i++) { const a = must(E.addActor(p, 'c1', i % 2 ? BASE.side : BASE.front, { x: spread(n, p)[i], y: wide ? 0.93 : 0.8 })); p = a.p; who.push(a.id); }
    who.forEach((actorId, i) => { p = must(E.addLine(p, 'c1', i * 0.4, { text: 'ねえ、きのうの話なんだけど。', actorId, bubble: { ...BUBBLE_DEFAULT, vertical } })).p; });
    freeze(p); const painter = new ScenePainter(env); const cut = p.cuts[0]; const spots = cut.lines.map((l) => painter.bubbleOf(p, cut, l)!);
    spots.forEach((s, i) => {
      const what = `${wide ? '横' : '縦'}長 ${n} 人の ${i + 1} つ目${vertical ? '（縦書き）' : ''}`; const { w, h } = s.layout; const box = { ...s.at, w, h };
      if (s.at.x - w / 2 < 0 || s.at.x + w / 2 > p.width || s.at.y - h / 2 < 0 || s.at.y + h / 2 > p.height) bad.push(`${what}: 枠の外`);
      // 四角どうしの重なりで測る（だ円の四すみは空いているので、見た目の重なりはこれより小さい）
      for (const id of who) { const f = painter.headOf(p, cut, id, 30)!; const o = (Math.max(0, (w + f.face.w) / 2 - Math.abs(box.x - f.face.x)) * Math.max(0, (h + f.face.h) / 2 - Math.abs(box.y - f.face.y))) / (f.face.w * f.face.h); if (o > 0.25) bad.push(`${what}: 顔に ${(o * 100).toFixed(0)} %`); }
    });
    // どのコマから描き始めても同じ場所
    const other = new ScenePainter(env); other.headOf(p, cut, who[0], 100); const z = other.bubbleOf(p, cut, cut.lines.at(-1)!)!; if (diff(z.at, spots.at(-1)!.at)) bad.push(`${n} 人: 描く順で場所が変わる`);
    if (painter.bubbleOf(p, cut, cut.lines[0]) !== spots[0]) bad.push('覚えた物を使っていない');
  }
  none('自動の場所: 人形 1〜3 人が順に話しても、枠の中で顔をよけ、描く順に依らない', bad);
  let p = room(4); const a = must(E.addActor(p, 'c1', BASE.front, { x: 0.3, y: 0.8 })); p = a.p; const cut = (): Cut => p.cuts[0]; const painter = new ScenePainter(env); const h = painter.headOf(p, cut(), a.id, 0)!;
  check('顔の場所: 口は顔の下半分・顔は体の上', h.mouth.y > h.face.y - h.face.h * 0.1 && Math.abs(h.mouth.y - h.face.y) < h.face.h && near(h.face.x, 0.3 * 1080, 120) && h.face.y < 0.8 * 1920 - 0.55 * 1920 * 0.6);
  check('顔の場所: 居ない・隠した・透明な人・絵は null', painter.headOf(p, cut(), 'zz', 0) === null && painter.headOf(p, cut(), null, 0) === null && ((): boolean => { const q = E.setItem(p, 'c1', a.id, { hidden: true }); const z = E.place(p, 'c1', a.id, 0, { alpha: 0 }); const i = must(E.addLayer(p, 'c1', BASE.img, 0)); return painter.headOf(q, q.cuts[0], a.id, 0) === null && painter.headOf(z, z.cuts[0], a.id, 0) === null && painter.headOf(i.p, i.p.cuts[0], i.id, 0) === null; })());
  p = must(E.addLine(p, 'c1', 0, { text: 'やあ', bubble: { ...BUBBLE_DEFAULT, at: { x: 0.9, y: 0.1 } } })).p; const b = new ScenePainter(env).bubbleOf(p, cut(), cut().lines[0])!; check('手で置いた吹き出しは、その場所のまま', near(b.at.x, 972) && near(b.at.y, 192));
}
{
  let p = freeze(room(4)); const r = must(E.addLine(p, 'c1', 0, { text: 'やあ', bubble: { kind: 'shout', vertical: false, size: 99, at: { x: -5, y: NaN } } })); p = freeze(r.p); const line = (q: SceneProject): Bubble | null | undefined => q.cuts[0].lines[0].bubble;
  check('吹き出しの項目: 大きさと場所は範囲の中', line(p)!.size === 3 && line(p)!.at!.x === 0 && line(p)!.at!.y === 0);
  check('吹き出しの項目: ほかを直しても残る・null で外れる・付け直せる', diff(line(E.setLine(p, 'c1', r.id, { text: 'どうも', start: 1 })), line(p)) === null && !line(E.setLine(p, 'c1', r.id, { bubble: null })) && line(E.setLine(E.setLine(p, 'c1', r.id, { bubble: null }), 'c1', r.id, { bubble: BUBBLE_DEFAULT }))!.kind === 'round');
  check('吹き出しの項目: 頼まなければ付かない', !E.addLine(p, 'c1', 0, { text: 'x' }).p.cuts[0].lines.at(-1)!.bubble);
  const text = (q: SceneProject, o: { subtitles?: boolean } = {}): string => { const c = new FakeCtx(); new ScenePainter(env).paintCut(as(c), 1080, 1920, q, { index: 0, local: 5 }, o); return c.ops.filter((x) => x.name === 'fillText').map((x) => x.args[0]).join(''); };
  const sub = E.setLine(p, 'c1', r.id, { bubble: null });
  check('吹き出しは字幕の代わりに 1 回だけ出る・字幕なしの書き出しでも残る', text(p) === 'やあ' && text(sub) === 'やあ' && text(p, { subtitles: false }) === 'やあ' && text(sub, { subtitles: false }) === '' && text(E.setLine(p, 'c1', r.id, { subtitle: false })) === '');
}

// ---- 並び・登場・退場 ----
interface Spot2 { p: SceneProject; id: string; what: string }
/** 人（正面・横向き）と絵を、決めた長さのカットに 1 つだけ置いた物。 */
function subjects(duration: number, o: { fps?: number; wide?: boolean } = {}): Spot2[] {
  const p = room(duration, o); const a = must(E.addActor(p, 'c1', BASE.front, { x: 0.4, y: 0.85 })); const b = must(E.addActor(p, 'c1', BASE.side, { x: 0.65, y: 0.85 })); const c = must(E.addImageItem(p, 'c1', BASE.img));
  return [{ ...a, what: '正面' }, { p: E.place(b.p, 'c1', b.id, 0, { flip: true }), id: b.id, what: '横向き' }, { ...c, what: '絵' }].map((x) => freeze({ ...x, what: `${x.what} ${duration} 秒 ${o.fps ?? 30}fps${o.wide ? ' 横長' : ''}` }));
}
const itemOf = (p: SceneProject): SceneItem => p.cuts[0].items[0];
/** 動きの id は、付け直すと新しくなってもよい。 */
const bareItem = (p: SceneProject): unknown => { const it = itemOf(p); return it.kind === 'actor' ? { ...it, motions: it.motions.map((m) => ({ ...m, id: '' })) } : it; };
const keysOf = (p: SceneProject): readonly PlaceKey[] => itemOf(p).keys;
/** 見えない所に居るか（枠の外・透明・とても小さい）。 */
const gone = (p: SceneProject, t: number, size: number): boolean => { const k = samplePlace(keysOf(p), t); const half = ((k.size * p.height) / p.width) * 0.34; return k.alpha < 0.05 || k.x + half <= 0.001 || k.x - half >= 0.999 || k.y - k.size * 0.9 >= 1 || k.size <= Math.max(0.02, size * 0.1); };
{
  const bad: string[] = []; const drift: string[] = []; const both: string[] = [];
  for (const wide of [false, true]) for (const fps of SCENE_FPS) for (const dur of [0.2, 0.25, 1, 3, 8]) for (const s of subjects(dur, { fps, wide })) {
    const rest = keysOf(s.p)[0]; const long = s.p.cuts[0].duration;
    const fine = (q: SceneProject, name: string): void => {
      const ks = keysOf(q); const it = itemOf(q);
      if (ks.some((k, i) => k.t < 0 || k.t > long + 0.5 / fps || (i > 0 && k.t <= ks[i - 1].t))) bad.push(`${s.what} ${name}: 時刻 ${ks.map((k) => k.t.toFixed(3)).join()}`);
      if (ks.some((k) => Object.values(k).some((v) => typeof v === 'number' && !Number.isFinite(v)))) bad.push(`${s.what} ${name}: NaN`);
      if (ks.some((k) => !near(k.t * fps, Math.round(k.t * fps), 1e-6))) bad.push(`${s.what} ${name}: コマの境目でない`);
      if (it.kind === 'actor' && it.motions.some((m, i) => i > 0 && m.start <= it.motions[i - 1].start)) bad.push(`${s.what} ${name}: 動きの順`);
      if (!idsOk(q)) bad.push(`${s.what} ${name}: id`);
    };
    const settledAt = (q: SceneProject, t: number): string | null => { const k = samplePlace(keysOf(q), t); return near(k.x, rest.x, 1e-6) && near(k.y, rest.y, 1e-6) && near(k.size, rest.size, 1e-6) && k.alpha === 1 ? null : JSON.stringify(k); };
    for (const e of ENTRANCES) {
      const q = freeze(applyEntrance(s.p, 'c1', s.id, e.id)); fine(q, e.name);
      if (!gone(q, 0, rest.size)) bad.push(`${s.what} ${e.name}: 初めのコマで見えている`);
      const off = settledAt(q, long); if (off) bad.push(`${s.what} ${e.name}: 終わりに元の場所に居ない ${off}`);
      if (dur >= 1) { const z = applyEntrance(q, 'c1', s.id, e.id); const d = diff(bareItem(q), bareItem(z)); if (d) drift.push(`${s.what} ${e.name}: ${d}`); }
      for (const x of EXITS) { if (dur < 8) continue; const z = applyExit(q, 'c1', s.id, x.id); fine(z, `${e.name}→${x.name}`); if (!gone(z, 0, rest.size) || !gone(z, long, rest.size) || settledAt(z, long / 2)) both.push(`${s.what} ${e.name}→${x.name}`); }
    }
    for (const x of EXITS) {
      const q = freeze(applyExit(s.p, 'c1', s.id, x.id)); fine(q, x.name);
      if (!gone(q, long, rest.size)) bad.push(`${s.what} ${x.name}: 終わりのコマで見えている`);
      const off = settledAt(q, 0); if (off) bad.push(`${s.what} ${x.name}: 初めに元の場所に居ない ${off}`);
      const z = applyExit(q, 'c1', s.id, x.id); const d = diff(bareItem(q), bareItem(z)); if (d) drift.push(`${s.what} ${x.name}: ${d}`);
      for (const e of ENTRANCES) { if (dur < 8) continue; const y = applyEntrance(q, 'c1', s.id, e.id); fine(y, `${x.name}→${e.name}`); if (!gone(y, 0, rest.size) || !gone(y, long, rest.size) || settledAt(y, long / 2)) both.push(`${s.what} ${x.name}→${e.name}`); }
    }
  }
  none('登場・退場: キーは順に並びカットの中・コマの境目・見えない所から元の場所へ（元の場所から見えない所へ）', bad);
  none('登場・退場: 2 回押しても同じ（1 秒以上のカット）', drift);
  none('登場・退場: 長いカットなら両方付く（どちらが先でも）', both);
}
{
  const bad: string[] = [];
  for (const dur of [0.2, 0.3, 0.4, 0.5]) for (const s of subjects(dur)) { let q = s.p; for (let i = 0; i < 3; i++) q = applyEntrance(q, 'c1', s.id, 'pop'); const k = keysOf(q).at(-1)!; if (!near(k.size, keysOf(s.p)[0].size)) bad.push(`${s.what}: 大きさ ${keysOf(s.p)[0].size.toFixed(2)} が ${k.size.toFixed(3)}`); }
  none('登場: とても短いカットで「ポンと出る」を続けて押しても、小さくならない', bad);
}
{
  // いろいろ押した後でも、行き先は最初に置いた場所のまま
  const r = rng(21); const bad: string[] = [];
  for (const dur of [1, 1.5, 2, 3, 6]) for (const s of subjects(dur)) for (let n = 0; n < 25; n++) {
    let q = s.p; const log: string[] = [];
    for (let i = 0; i < 6; i++) { const on = r() < 0.5; const list = on ? ENTRANCES : EXITS; const e = list[Math.floor(r() * list.length)]; q = (on ? applyEntrance : applyExit)(q, 'c1', s.id, e.id); log.push(e.name); }
    const back = keysOf(applyEntrance(q, 'c1', s.id, 'fade')); const rest = keysOf(s.p)[0]; const k = back[1];
    if (!near(k.x, rest.x, 1e-6) || !near(k.y, rest.y, 1e-6) || !near(k.size, rest.size, 1e-6) || k.alpha !== 1) bad.push(`${s.what} ${log.join('→')}: x${k.x.toFixed(2)} y${k.y.toFixed(2)} 大きさ ${k.size.toFixed(3)}（元は x${rest.x} y${rest.y} ${rest.size.toFixed(3)}）`);
    if (!idsOk(q)) bad.push('id');
  }
  none('登場・退場: 続けていろいろ押しても、落ち着く場所と大きさが変わらない', bad);
}
{
  const walkId = castMotions(BASE.p.cast[0]).find((m) => m.name === '歩き')!.id; const on = (p: SceneProject, t: number): string | null => (itemOf(p) as ActorItem).motions.filter((m) => m.start <= t + 1e-6).at(-1)?.motionId ?? null;
  const [s] = subjects(8); const idle = on(s.p, 0); const e = applyEntrance(s.p, 'c1', s.id, 'walk-left'); const both = applyExit(e, 'c1', s.id, 'walk-right');
  check('登場・退場: 歩いて来て、着いたら待機・去る間はまた歩く（長いカット）', on(both, 0.5) === walkId && on(both, 4) === idle && on(both, 7.9) === walkId);
  // 新しいカットの長さ（3 秒）では、来る時間と去る時間が重なる
  const slide = (p: SceneProject): string[] => { const out: string[] = []; const ks = keysOf(p); for (let t = 0; t < p.cuts[0].duration - 0.05; t += 0.05) if (Math.abs(samplePlace(ks, t + 0.03).x - samplePlace(ks, t).x) > 1e-4 && on(p, t) !== walkId) out.push(`${t.toFixed(2)} 秒`); return out; };
  const [m] = subjects(3); const a = applyExit(applyEntrance(m.p, 'c1', m.id, 'walk-left'), 'c1', m.id, 'walk-right'); const b = applyEntrance(applyExit(m.p, 'c1', m.id, 'walk-right'), 'c1', m.id, 'walk-left');
  none('登場 → 退場: 3 秒のカットでも、横に動いている間はずっと歩いている（立ったまま滑らない）', slide(a));
  none('退場 → 登場: 3 秒のカットでも、横に動いている間はずっと歩いている', slide(b));
  const f = applyEntrance(applyEntrance(m.p, 'c1', m.id, 'walk-left'), 'c1', m.id, 'fade'); check('登場: 「左から来る」を「ふわっと出る」に替えたら、その場で足踏みしない', on(f, 0.3) !== walkId, `0.3 秒の動き ${on(f, 0.3)}`);
  const g = applyExit(applyExit(m.p, 'c1', m.id, 'walk-left'), 'c1', m.id, 'fade'); check('退場: 「左へ去る」を「ふわっと消える」に替えたら、その場で足踏みしない', on(g, 2) !== walkId, `2 秒の動き ${on(g, 2)}`);
  const side = subjects(3)[1]; const turned = applyExit(applyExit(E.place(side.p, 'c1', side.id, 0, { x: 0.3 }), 'c1', side.id, 'walk-right'), 'c1', side.id, 'fade'); const early = [0.5, 1, 1.5, 2, 2.3].filter((t) => !samplePlace(keysOf(turned), t).flip);
  check('退場: 替えた後に、前の退場の向きが途中に残らない（横向きの絵）', early.length === 0, early.map((t) => `${t} 秒で反対向き`).join());
  const away = applyEntrance(applyExit(E.place(side.p, 'c1', side.id, 0, { x: 0.3, flip: false }), 'c1', side.id, 'walk-left'), 'c1', side.id, 'walk-left'); check('退場 → 登場: 左へ去る間は、左を向いている（横向きの絵・3 秒）', samplePlace(keysOf(away), 2.9).flip);
}
{
  const [s] = subjects(3); const p = s.p;
  check('登場・退場・並び: 無いカット・無い物は同じ物を返す', applyEntrance(p, 'zz', s.id, 'pop') === p && applyEntrance(p, 'c1', 'zz', 'walk-left') === p && applyExit(p, 'zz', s.id, 'fade') === p && applyExit(p, 'c1', 'zz', 'walk-left') === p && LAYOUTS.every((l) => applyLayout(p, 'zz', l.id) === p));
  const empty = room(3); const pic = subjects(3)[2].p; const hid = E.setItem(p, 'c1', s.id, { hidden: true }); check('並び: 人が居ない・絵だけ・隠した人だけなら同じ物', LAYOUTS.every((l) => applyLayout(empty, 'c1', l.id) === empty && applyLayout(pic, 'c1', l.id) === pic && applyLayout(hid, 'c1', l.id) === hid));
  const many = E.editItem(p, 'c1', s.id, (it) => ({ ...it, keys: Array.from({ length: SCENE_MAX_KEYS }, (_, i) => ({ ...it.keys[0], t: i ? 1 + i / 120 : 0 })) }));
  const over = [...ENTRANCES.map((e) => applyEntrance(many, 'c1', s.id, e.id)), ...EXITS.map((e) => applyExit(many, 'c1', s.id, e.id))].map((q) => itemOf(q).keys.length).filter((n) => n > SCENE_MAX_KEYS);
  check(`登場・退場: キーの数の上限（${SCENE_MAX_KEYS}）を越えない`, over.length === 0, over.join());
}
{
  const bad: string[] = [];
  for (const wide of [false, true]) for (const n of [1, 2, 3, 4, 8, SCENE_MAX_ITEMS]) {
    let p = room(3, { wide }); const ids: string[] = []; for (let i = 0; i < n; i++) { const a = must(E.addActor(p, 'c1', i % 2 ? BASE.side : BASE.front)); p = a.p; ids.push(a.id); }
    p = E.camera(p, 'c1', 1, { zoom: 3 }, true); freeze(p);
    for (const l of LAYOUTS) {
      const q = freeze(applyLayout(p, 'c1', l.id, ids[n - 1])); const c = q.cuts[0]; const what = `${l.name} ${n} 人${wide ? ' 横長' : ''}`;
      if (c.items.map((i) => i.id).join() !== ids.join() || !idsOk(q)) bad.push(`${what}: 並びか id`);
      if (c.camera.length !== 1) bad.push(`${what}: カメラのキー ${c.camera.length}`);
      for (const it of c.items) { const k = it.keys[0]; if (it.keys.length !== 1 && l.id !== 'close') bad.push(`${what}: キー`); if (!(k.x >= 0 && k.x <= 1 && k.y > 0 && k.y <= 1.3 && k.size > 0)) bad.push(`${what}: 場所 ${JSON.stringify(k)}`); }
      if (n > 1 && l.id !== 'close' && new Set(c.items.map((i) => i.keys[0].x.toFixed(4))).size !== n) bad.push(`${what}: 同じ場所に重なる`);
      if (diff(applyLayout(q, 'c1', l.id, ids[n - 1]), q)) bad.push(`${what}: 2 回押すと変わる`);
    }
  }
  none('並び: 何人でも枠の中に重ならずに置き、カメラは 1 つ・2 回押しても同じ', bad);
  let two = room(3); for (const x of [0.2, 0.5]) two = must(E.addActor(two, 'c1', BASE.side, { x, y: 0.8 })).p; const t = applyLayout(two, 'c1', 'talk').cuts[0].items; check('並び: 向かい合わせでは、横向きの 2 人が内側を向く', !t[0].keys[0].flip && t[1].keys[0].flip && t[0].keys[0].x < t[1].keys[0].x);
  const [s] = subjects(3); const near0 = applyLayout(s.p, 'c1', 'close', s.id).cuts[0].camera[0]; check('並び: アップは、選んだ人に寄る', near0.zoom > 1.5 && near(near0.x, 0.4, 1e-6));
  const miss = ['walk-left', 'rise'].filter((e) => { const c = applyLayout(applyEntrance(s.p, 'c1', s.id, e), 'c1', 'close', s.id).cuts[0].camera[0]; return !near(c.x, near0.x, 0.05) || !near(c.y, near0.y, 0.05); });
  check('並び: 登場を付けた人のアップは、来る前の画面の外ではなく、居る場所に寄る', miss.length === 0, miss.join());
  check('横の位置: 0〜1 人は中央・増えても 0〜1 で左右対称', spread(0, two).join() === '0.5' && spread(1, two).join() === '0.5' && [2, 5, 24].every((n) => { const x = spread(n, two); return x.length === n && x.every((v, i) => v > 0 && v < 1 && near(v + x[n - 1 - i], 1) && (i === 0 || v > x[i - 1])); }));
}
{
  let p = room(3); for (let i = 0; i < 3; i++) p = must(E.addCut(p, null)).p; const src = p.cuts[1].id;
  p = E.setCut(p, src, { bg: { kind: 'color', color: '#123456' } }); p = must(E.addEffect(p, src, 0, 'rain')).p; p = must(E.addEffect(p, src, 1, 'flash')).p; p = freeze(must(E.addEffect(p, p.cuts[0].id, 0, 'snow')).p);
  const a = copyLook(p, src, { bg: true }); const b = copyLook(p, src, { effects: true });
  check('見た目を写す: 背景だけ・続く効果だけが全部のカットへ・元のカットは同じ物', a.cuts.every((c) => c.bg === p.cuts[1].bg) && a.cuts[1] === p.cuts[1] && a.cuts[0].effects === p.cuts[0].effects && b.cuts[1] === p.cuts[1] && b.cuts.every((c, i) => i === 1 || c.effects.map((e) => e.kind).join() === 'rain') && idsOk(b) && b.cuts[0].bg === p.cuts[0].bg);
  check('見た目を写す: 無いカット・何も頼まない・もう同じ背景なら同じ物', copyLook(p, 'zz', { bg: true, effects: true }) === p && copyLook(p, src, {}) === p && copyLook(a, src, { bg: true }) === a);
  check('見た目を写す: もう同じ効果なら同じ物（空の 1 手を積まない）', copyLook(b, src, { effects: true }) === b);
}

// ---- 台本: 読む ----
const lines = (s: string): string => parseScript(s).scenes.map((x) => `#${x.title}|${x.lines.map((l) => `${l.who}:${l.text}${l.tone === 'say' ? '' : `<${l.tone}>`}`).join('|')}`).join(' ');
{
  const cases: [string, string, string][] = [
    ['空', '', ''], ['空白と改行だけ', ' \n　\r\n\t\n', ''], ['かぎかっこ', 'アキ「やあ」', '#|アキ:やあ'], ['全角と半角のコロン', 'アキ：やあ\nハル: うん', '#|アキ:やあ|ハル:うん'],
    ['CRLF と CR', 'アキ「あ」\r\nハル「い」\rアキ「う」', '#|アキ:あ|ハル:い|アキ:う'], ['二重かぎ', 'アキ『やあ』', '#|アキ:やあ'], ['かっこの中のかっこ', 'アキ「彼は「はい」と言った」', '#|アキ:彼は「はい」と言った'], ['次の行に続く', 'アキ「あの\nさ」\nハル「うん」', '#|アキ:あの\nさ|ハル:うん'],
    ['場面の区切り', '# 朝\nアキ「あ」\n---\nアキ「い」\n【夜】\nアキ「う」\n○駅\nアキ「え」', '#朝|アキ:あ #|アキ:い #夜|アキ:う #駅|アキ:え'], ['全角のシャープ・話数', '＃　海\nアキ「あ」\n第２話 帰り道\nアキ「い」\nシーン3\nアキ「う」', '#海|アキ:あ #第２話 帰り道|アキ:い #シーン3|アキ:う'],
    ['声の調子', 'アキ「待て！！」\nアキ「（困ったな）」\nアキ（どうしよう）', '#|アキ:待て！！<shout>|アキ:困ったな<think>|アキ:どうしよう<think>'], ['ト書き', '（夕焼け）\nアキ（小声で）「ねえ」\nアキ（怒って）：なに', '#|アキ:ねえ|アキ:なに'],
    ['ナレーション', 'むかしむかし。\nナレーション：あるところに\nN「おわり」', '#|:むかしむかし。|:あるところに|:おわり'], ['地の文のかぎかっこ', '「行こう」と言った。', '#|:「行こう」と言った。'], ['名前だけ・中身が空', 'アキ「」\nアキ：\nハル「うん」', '#|:アキ：|ハル:うん'], ['区切りだけ', '---\n---\n\n---', ''], ['題だけ', '# 予告', '#予告|'], ['URL', 'https://example.com/a', '#|:https://example.com/a'],
  ];
  none('台本: 書き方の一覧どおりに読む', cases.filter(([, s, want]) => lines(s) !== want).map(([n, s]) => `${n}: ${lines(s).replace(/\n/g, '⏎')}`));
  const s = parseScript('アキ「あ」\nハル「い」\nアキ：う\n（ト書き）\nナレーション「え」'); check('台本: 同じ名前は 1 人・ナレーションは人に数えない・ト書きの数', s.people.join() === 'アキ,ハル' && s.notes === 1);
}
{
  check('台本: セリフの中の時刻（7:30）があっても、話し手が分かる', lines('アキ：7:30に駅ね') === '#|アキ:7:30に駅ね', lines('アキ：7:30に駅ね'));
  check('台本: 行の頭の時刻は、名前にしない', parseScript('12:30 駅前').people.length === 0);
  check('台本: かぎかっこのある題（# 第1話「出会い」）も題になる', lines('# 第1話「出会い」\nアキ「やあ」') === '#第1話「出会い」|アキ:やあ', lines('# 第1話「出会い」\nアキ「やあ」'));
  check('台本: # の無い「第1話「出会い」」も題（「第1話」という人にしない）', parseScript('第1話「出会い」\nアキ「やあ」').people.join() === 'アキ', parseScript('第1話「出会い」\nアキ「やあ」').people.join());
  check('台本: かっこの中のかっこが先に閉じて、次の行に続くセリフ', lines('アキ「彼は「はい」\nと言った」') === '#|アキ:彼は「はい」\nと言った', lines('アキ「彼は「はい」\nと言った」').replace(/\n/g, '⏎'));
  check('台本: 閉じ忘れても、次の人のセリフを飲み込まない', parseScript('アキ「はい\nハル「うん」').people.join() === 'アキ,ハル', lines('アキ「はい\nハル「うん」').replace(/\n/g, '⏎'));
  check('台本: 2 行にわたる地の文のかぎかっこも、字が消えない', lines('「行こう\nか」と言った。').includes('か'), lines('「行こう\nか」と言った。').replace(/\n/g, '⏎'));
}
{
  const slow: string[] = [];
  const N = 60000; const many: [string, string][] = [['セリフ', 'アキ「きょうはいい天気だね。」\n'.repeat(N / 16)], ['かぎかっこだけ', '「'.repeat(N)], ['閉じない行', '「あ\n'.repeat(N / 3)], ['かっこだけ', '（'.repeat(N)], ['閉じないかっこの後にかぎかっこ', `${'（'.repeat(N - 3)}「あ」`], ['記号だけ', `${'-'.repeat(N - 1)}x`], ['句点', 'あ。'.repeat(N / 2)], ['コロン', '：'.repeat(N)], ['切れ目なし', 'あ'.repeat(N)], ['空行', '\n'.repeat(N)]];
  for (const [n, s] of many) { const t = performance.now(); parseScript(s); const ms = performance.now() - t; if (ms > 2000) slow.push(`${n} ${ms.toFixed(0)}ms`); }
  none('台本: 60,000 字の変な文でも 2 秒かからない', slow);
  // 時間は PC の混み具合で変わるので、字の数を数えさせた量でも見る（文をつなぐたびに先頭から数え直すと、「句点」で 62,000 回・字の数の 37 倍になる）
  const seg = Intl.Segmenter.prototype; const real = seg.segment; const heavy: string[] = [];
  for (const [n, s] of many) { let calls = 0; let sum = 0; seg.segment = function (x: string) { calls++; sum += x.length; return real.call(this, x); }; try { parseScript(s); } finally { seg.segment = real; } if (calls > N / 20 || sum > N * 4) heavy.push(`${n} ${calls} 回・${(sum / N).toFixed(1)} 倍`); }
  none('台本: 60,000 字の変な文でも、字を数え直さない（3,000 回・字の数の 4 倍まで）', heavy);
  const t = performance.now(); parseScript(`あ${' '.repeat(N / 2)}い`); const ms = performance.now() - t; check('台本: 途中に空白が 30,000 個あっても 0.5 秒かからない（打つたびに読むため）', ms < 500, `${ms.toFixed(0)}ms`);
  const parts = splitLong('きょうは晴れ。あしたは雨！あさっては？'.repeat(10)); check('長いセリフ: 文の切れ目で 60 字までに分け、字は減らない', parts.every((x) => letters(x).length <= 60) && parts.length > 2 && parts.join('') === 'きょうは晴れ。あしたは雨！あさっては？'.repeat(10));
  check('長いセリフ: 短い文・空・閉じかっこで終わる文', splitLong('やあ')[0] === 'やあ' && splitLong('').length === 1 && splitLong(`${'あ'.repeat(40)}。」${'い'.repeat(40)}。`).join('|') === `${'あ'.repeat(40)}。」|${'い'.repeat(40)}。`);
}
{
  // 台本の読み方は、速さのための書き換えで変えない: でたらめな台本を読んだ結果の要約を、書き換える前の版（0a4d84e）の値と比べる
  const r = rng(20261224); const any = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)]; let h = 2166136261; let said = 0; let wide = 0;
  const who = ['アキ', 'ハル', '山田 太郎', 'Bob', 'ナレーション', '先生（小声）', '先生', '長すぎる名前の人は名前にならない人です', ''];
  const bits = ['きょうは', 'いい天気', 'あ', 'OK ', '𠮷', 'か\u3099', '。', '。', '！', '？！', '…', '、', '「', '」', '『', '』', '（', '）', '：', '7:30', '　', 'そして夕方になったので、みんなで駅まで歩いて行きました'];
  const say = (): string => any(['', any(['あ。', '𠮷。', 'か\u3099！', '。', 'うん。」']).repeat(1 + Math.floor(r() * 90)), Array.from({ length: 1 + Math.floor(r() * 24) }, () => any(bits)).join('')]);
  const row = (): string => { const n = any(who); const t = say(); return any(['', `# ${t}`, `【${t}】`, '---', `（${t}）`, `${n}「${t}」`, `${n}「${t}」${say()}`, `${n}『${t}』`, `${n}「${t}`, `${n}「${t}`, `${t}」`, `${n}：${t}`, `${n}（${t}）`, t]); };
  for (let k = 0; k < 400; k++) {
    const x = parseScript(Array.from({ length: 1 + Math.floor(r() * 14) }, row).join('\n'), r() < 0.3 ? ['先生'] : []); const cut = splitLong(say() + say(), any([60, 60, 17, 5])); for (const l of x.scenes.flatMap((y) => y.lines)) { said++; if (l.text.includes('\n')) wide++; }
    for (const c of JSON.stringify([x, cut])) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
  }
  const got = `${(h >>> 0).toString(16)}・セリフ ${said} 個・2 行以上 ${wide} 個`;
  check('台本: でたらめな台本 400 本を、前と 1 文字も違わずに読む', got === '21379e78・セリフ 2697 個・2 行以上 99 個', got);
}

// ---- 台本: 組み立て ----
const OPT: ScriptOptions = { unit: 'line', cast: { アキ: BASE.front, ハル: BASE.side }, look: 'bubble', vertical: true, shots: true, replace: false };
const textsOf = (cs: readonly Cut[]): string => cs.flatMap((c) => c.lines.map((l) => l.text)).join('');
/** 組み立てた物がきちんとしているか。 */
function builtBad(p: SceneProject): string[] {
  const out: string[] = [];
  if (!idsOk(p)) out.push('id'); if (p.cuts.length > SCENE_MAX_CUTS || secondsOf(p) > SCENE_MAX_SECONDS + 1e-6) out.push(`上限 ${p.cuts.length} 個 ${secondsOf(p).toFixed(1)} 秒`);
  for (const c of p.cuts) {
    if (!(c.duration > 0 && c.duration <= CUT_MAX) || c.lines.length > SCENE_MAX_LINES) out.push(`${c.name}: 長さ`);
    c.lines.forEach((l, i) => { if (l.start < 0 || l.start >= c.duration || (i > 0 && l.start < c.lines[i - 1].start)) out.push(`${c.name}: セリフの時刻`); if (l.actorId && !c.items.some((x) => x.id === l.actorId)) out.push(`${c.name}: 居ない話し手`); });
    c.camera.forEach((k, i) => { if (k.t < 0 || k.t > c.duration + 1e-6 || (i > 0 && k.t <= c.camera[i - 1].t) || ![k.x, k.y, k.zoom].every(Number.isFinite)) out.push(`${c.name}: カメラ`); });
  }
  return out;
}
{
  const text = '# 放課後\nアキ「ねえ、帰る？」\nハル「うん！！」\n夕方になった。\nタロウ「（だれも居ない）」\n---\nハル：待ってよ。\nアキ：おそいよ。\nハル：ごめん。'; const s = freeze(parseScript(text)); const bad: string[] = [];
  const base = freeze(must(E.addCut(E.setCut(BASE.p, 'c1', { bg: { kind: 'color', color: '#102030' } }), 'c1')).p);
  for (const fps of [12, 60]) for (const wide of [false, true]) for (const unit of ['scene', 'line'] as const) for (const look of ['subtitle', 'bubble'] as const) for (const shots of [true, false]) for (const replace of [true, false]) {
    const p = freeze(E.setProject(base, { fps, ...(wide ? { width: 1920, height: 1080 } : {}) })); const b = buildFromScript(p, s, { ...OPT, unit, look, shots, replace }, 'c1'); const what = `${unit} ${look} ${fps}fps${replace ? ' 作り直し' : ''}`; const fresh = replace ? b.p.cuts : b.p.cuts.slice(p.cuts.length);
    bad.push(...builtBad(b.p).map((x) => `${what}: ${x}`));
    if (b.dropped || b.made !== (unit === 'scene' ? 2 : 7) || fresh.length !== b.made || b.first !== fresh[0].id) bad.push(`${what}: 数 ${b.made}/${b.dropped}/${fresh.length}`);
    if (textsOf(fresh) !== s.scenes.flatMap((x) => x.lines.map((l) => l.text)).join('')) bad.push(`${what}: 文`);
    if (!replace && !p.cuts.every((c, i) => b.p.cuts[i] === c)) bad.push(`${what}: 前のカットが変わった`);
    if (fresh.some((c) => c.bg.color !== '#102030' || c.lines.some((l) => l.start + l.duration > c.duration + 1e-6))) bad.push(`${what}: 背景か、セリフが入りきらない`);
    const all = fresh.flatMap((c) => c.lines.map((l) => ({ l, who: c.items.find((i) => i.id === l.actorId) as ActorItem | undefined })));
    if (all.map((x) => x.who?.castId ?? x.l.speaker).join() !== [BASE.front, BASE.side, '', 'タロウ', BASE.side, BASE.front, BASE.side].join()) bad.push(`${what}: 話し手 ${all.map((x) => x.who?.castId ?? x.l.speaker).join()}`);
    if (all.some((x) => !!x.l.bubble !== (look === 'bubble')) || (look === 'bubble' && all.map((x) => x.l.bubble!.kind).join() !== 'round,shout,box,think,round,round,round')) bad.push(`${what}: 吹き出しの形`);
  }
  none('台本 → カット: 分け方・見せ方・fps・枠・作り直しのどの組でも、全部のセリフが正しい人で入る', bad);
  const e = buildFromScript(base, parseScript(''), { ...OPT, replace: true }, 'c1'); check('台本 → カット: 空の台本は、作り直しでも同じ作品のまま', e.p === base && e.made === 0 && e.first === null && e.dropped === 0);
  const u = buildFromScript(base, s, { ...OPT, cast: { アキ: 'zz', ハル: null } }, 'zz'); check('台本 → カット: 無い出演者・無いカットを渡しても、名前だけのセリフになる', u.dropped === 0 && u.p.cuts.slice(2).every((c) => c.items.length === 0) && u.p.cuts[2].lines[0].speaker === 'アキ' && builtBad(u.p).length === 0);
  const six = parseScript('ABCDEF'.split('').map((c) => `${c}「やあ」`).join('\n')); const cast = Object.fromEntries(six.people.map((x) => [x, BASE.front])); const crowd = buildFromScript(base, six, { ...OPT, cast }, 'c1').p.cuts.slice(2); check('台本 → カット: 6 人居ても画面には 4 人まで・話す人は必ず居る', crowd.length === 6 && crowd.every((c) => c.items.length === 4 && c.lines[0].actorId !== null));
  const odd = buildFromScript(base, parseScript('constructor「やあ」\ntoString「どうも」'), { ...OPT, cast: { constructor: BASE.front, toString: BASE.front } as unknown as ScriptOptions['cast'], skins: {} }, 'c1').p.cuts.slice(2).flatMap((c) => c.items.map((i) => (i as ActorItem).skinId)); check('台本 → カット: 名前が constructor でも、スキンに変な物が入らない', odd.length === 4 && odd.every((x) => x === null), odd.map((x) => typeof x).join());
}
{
  const say = (n: number, t = 'はい。'): string => Array.from({ length: n }, () => `アキ「${t}」`).join('\n');
  let full = BASE.p; while (full.cuts.length < SCENE_MAX_CUTS) full = must(E.addCut({ ...full, cuts: full.cuts.map((c) => (c.duration > 1 ? { ...c, duration: 1 } : c)) }, null)).p;
  const a = buildFromScript(full, parseScript(say(5)), OPT, 'c1'); check('上限: カットがいっぱいなら何も足さず、入らなかった数を返す', a.p === full && a.made === 0 && a.dropped === 5 && a.first === null);
  const b = buildFromScript(full, parseScript(say(5)), { ...OPT, replace: true }, 'c1'); check('上限: いっぱいでも、作り直しならできる', b.made === 5 && b.p.cuts.length === 5 && builtBad(b.p).length === 0);
  const c = buildFromScript(BASE.p, parseScript(say(SCENE_MAX_CUTS)), { ...OPT, replace: true }, 'c1'); check(`上限: 作り直しなら、ちょうど ${SCENE_MAX_CUTS} セリフを全部入れられる`, c.p.cuts.length === SCENE_MAX_CUTS && c.dropped === 0, `${c.made} 個・入らない ${c.dropped}`);
  const bad: string[] = []; const t = performance.now(); const huge = parseScript(say(6600));
  for (const unit of ['scene', 'line'] as const) for (const replace of [true, false]) { const r = buildFromScript(BASE.p, huge, { ...OPT, unit, replace }, 'c1'); bad.push(...builtBad(r.p)); const kept = (replace ? r.p.cuts : r.p.cuts.slice(1)).reduce((n, x) => n + x.lines.length, 0); if (kept + r.dropped !== 6600) bad.push(`${unit}: 数 ${kept} + ${r.dropped}`); }
  const ms = performance.now() - t; none('上限: 60,000 字の台本でも、上限の中で止まり、入らなかった数が合う', bad); check('上限: 60,000 字の台本を 4 通り組み立てて 6 秒かからない', ms < 6000, `${ms.toFixed(0)}ms`);
  // 長い場面（全体の長さにはまだ余裕がある）
  const talk = parseScript(`# 長い話\n${say(24, 'きのう駅前の喫茶店で偶然昔の友達に会って、三時間も話し込んでしまったんだよ。')}`); const l = buildFromScript(BASE.p, talk, { ...OPT, unit: 'scene', replace: true }, 'c1');
  check('場面ごと: 1 カットの長さ（120 秒）を越える場面は、続きのカットに分けて全部入れる', l.dropped === 0 && secondsOf(l.p) < SCENE_MAX_SECONDS, `${l.made} カット ${secondsOf(l.p).toFixed(0)} 秒・入らなかったセリフ ${l.dropped}`);
  const cutOff = l.p.cuts.flatMap((x) => x.lines.filter((y) => y.start + y.duration > x.duration + 1e-6).map((y) => `${x.name} ${y.start.toFixed(1)}〜${(y.start + y.duration).toFixed(1)} 秒（カットは ${x.duration} 秒）`)); none('場面ごと: 入れたセリフは、カットの終わりで切れない', cutOff);
  // 残り 4 秒
  let tight = BASE.p; for (const d of [120, 120, 120, 120, 116]) { const n = tight.cuts.length === 1 && tight.cuts[0].duration === 3 ? { p: tight, id: 'c1' } : must(E.addCut(tight, null)); tight = E.setCutDuration(n.p, n.id, d); }
  const z = buildFromScript(tight, parseScript(say(3, 'きのう駅前の喫茶店で偶然昔の友達に会って、三時間も話し込んでしまったんだよ。')), OPT, 'c1'); const short = z.p.cuts.slice(tight.cuts.length).flatMap((x) => x.lines.filter((y) => y.start + y.duration > x.duration + 1e-6)); check('上限: 全体の残りに入りきらないセリフは、途中で切らずに「入らなかった」と数える', builtBad(z.p).length === 0 && short.length === 0, `作った ${z.made}・入らない ${z.dropped}・途中で切れる ${short.length}`);
  const run = 'きょうはとてもよいてんき'.repeat(90); const r = buildFromScript(BASE.p, parseScript(`アキ「${run}」`), { ...OPT, replace: true }, 'c1'); const kept = textsOf(r.p.cuts); check('句読点の無い長いセリフ: 黙って字を捨てない（全部入れるか、入らなかったと数える）', kept === run || r.dropped > 0, `${run.length} 字のうち ${kept.length} 字だけ・入らない ${r.dropped}`);
}

{
  const t = (src: string, cast: string[] = []): string => parseScript(src, cast).scenes.flatMap((x) => x.lines.map((l) => `${l.who}:${l.tone}:${l.text}`)).join('|');
  check('台本: 名前（…）は、後ろの行で出る名前・出演者・カタカナの名前なら心の声', t('花子（ねむい）\n花子「おはよう」') === '花子:think:ねむい|花子:say:おはよう' && t('花子（ねむい）', ['花子']) === '花子:think:ねむい' && t('ミナ（ねむい…）') === 'ミナ:think:ねむい…' && t('夕方（17 時ごろ）') === ':say:夕方（17 時ごろ）');
}

// ---- タイムライン・履歴 ----
{
  let p = room(3); p = must(E.addCut(p, 'c1')).p; p = must(E.addEffect(p, 'c1', 0, 'rain')).p; p = must(E.addEffect(p, 'c1', 1, 'focus')).p; p = must(E.addEffect(p, 'c1', 2.8, 'flash')).p; p = must(E.splitCut(p, 'c1', 1.5)).p; freeze(p);
  const row = (q: SceneProject): { blocks: ReturnType<typeof buildRows>[number]['blocks'] } => ({ blocks: buildRows(q, 'c1').filter((r) => r.kind === 'effects').flatMap((r) => { if (r.blocks.some((b, i) => r.blocks.some((c, j) => i < j && b.start < c.end - 1e-6 && c.start < b.end - 1e-6))) none('効果の行: 同じ行の中で重ならない', [r.label]); return r.blocks; }) }); const l = layoutOf(p); const blocks = row(p).blocks;
  check('効果の行: 塊はそのカットの中・同じ行で重ならない・id は全部違う', blocks.length === 5 && blocks.every((b) => { const s = l.spans.find((x) => x.cut.id === b.cutId)!; return b.start >= s.start / 30 - 1e-9 && b.end <= (s.start + s.frames) / 30 + 1e-9 && b.end > b.start; }) && new Set(blocks.map((b) => b.key)).size === 5, blocks.map((b) => `${b.label} ${b.start.toFixed(2)}〜${b.end.toFixed(2)}`).join());
  const cut0 = E.setCutDuration(p, 'c1', 0.5); check('効果の行: 短くしたカットの外の効果は出さない', row(cut0).blocks.filter((b) => b.cutId === 'c1').length === 1);
  const b = blocks[0]; check('効果の塊を選ぶと、効果が選ばれ、右の欄は②', diff(pickOf(b), { kind: 'effect', id: b.id }) === null && isPicked(pickOf(b), b) && !isPicked({ kind: 'shake', id: b.id }, b) && stepFor(pickOf(b)) === 2);
  const s = createSceneStore(p); s.setView({ cutId: 'c1', pick: { kind: 'effect', id: b.id } }); const held = s.view.pick.kind === 'effect'; s.commit(E.removeEffect(p, 'c1', b.id), '消す'); const cleared = s.view.pick.kind === 'none'; s.undo(); check('効果を選んで消すと選択が外れ、戻すと効果も戻る', held && cleared && s.project === p);
  s.setView({ pick: { kind: 'effect', id: 'zz' } }); check('無い効果は選べない', s.view.pick.kind === 'none');
}

// ---- 保存 ----
const png: PngCodec = {
  async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
  async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
};
const reload = async (p: SceneProject): Promise<SceneProject> => (await unpackScene(await packScene(p, png), png)).project;
{
  let p = sampleProject(); const c2 = p.cuts[1].id; const who = p.cuts[1].items[0].id; for (const e of EFFECTS) p = must(E.addEffect(p, c2, 1, e.id, { color: '#12abef', angle: -30, speed: 0.4, seed: 987654321 })).p;
  const i = must(E.addImage(p, { name: '雲', mime: 'image/png', bytes: Uint8Array.from([1, 2, 3]), width: 640, height: 200 })); const l = must(E.addLayer(i.p, c2, i.id, 0.8)); p = E.setScroll(l.p, c2, l.id, -0.25, 0.1); const un = p.cuts[1].lines.map((x) => x.id);
  p = E.setLine(p, c2, un[0], { bubble: { kind: 'think', vertical: false, size: 1.7, at: { x: 0.25, y: 0.75 } } }); p = E.setLine(p, c2, un[1], { bubble: BUBBLE_DEFAULT }); p = applyExit(applyEntrance(p, c2, who, 'walk-left'), c2, who, 'fade'); p = must(E.splitCut(p, c2, 1.5)).p;
  p = buildFromScript(p, parseScript('# 続き\nアキ「やあ！！」\nハル（ふむ）\n---\nおわり。'), { ...OPT, unit: 'scene', cast: { アキ: p.cast[0].id, ハル: p.cast[1].id } }, c2).p; freeze(p);
  const q = await reload(p); const d = diff(p.cuts, q.cuts, 'cuts'); check('保存して開くと同じ（効果 11 種・吹き出し・流れる絵・登場と退場・分けたカット・台本のカット）', d === null && q.nextId === p.nextId, d ?? '');
  const bad: string[] = []; for (const f of [0, 20, 44]) { const x = shot({ ...p, cuts: p.cuts.map((c) => ({ ...c, items: c.items.filter((t) => t.kind === 'image') })) }, 1, f); const y = shot({ ...q, cuts: q.cuts.map((c) => ({ ...c, items: c.items.filter((t) => t.kind === 'image') })) }, 1, f); const e = sameOps(x.ops, y.ops); if (e) bad.push(e); if (x.bad.length) bad.push(x.bad[0]); } none('保存して開いた作品は、同じ絵になる', bad);

  // 横に長い絵を、画面の外から入れて・外へ出す
  const pano = must(E.addImage(BASE.p, { name: '横長', mime: 'image/png', bytes: Uint8Array.from([1]), width: 4000, height: 1000 })); const layer = must(E.addLayer(pano.p, 'c1', pano.id, 0)); const wrong: string[] = [];
  for (const [name, z] of [['左から来る', applyEntrance(layer.p, 'c1', layer.id, 'walk-left')], ['右へ去る', applyExit(layer.p, 'c1', layer.id, 'walk-right')], ['下から出る（大きい絵）', applyEntrance(E.place(layer.p, 'c1', layer.id, 0, { size: 3 }), 'c1', layer.id, 'rise')]] as const) { const e = diff(keysOf(z), keysOf(await reload(z)), 'keys'); if (e) wrong.push(`${name} ${e}`); }
  none('保存して開くと、大きな絵の登場と退場も同じ場所のまま', wrong);
}
{
  // 手で壊した project.json
  let p = must(E.addLayer(room(3), 'c1', BASE.img, 0)).p; p = must(E.addLine(p, 'c1', 0, { text: 'やあ' })).p; const files = await unzip(await packScene(p, png), { maxTotal: 1e9, maxEntry: 1e9 });
  const open = async (edit: (c: Record<string, unknown>) => void): Promise<Cut> => { const doc = JSON.parse(new TextDecoder().decode(files.find((f) => f.name === 'project.json')!.data)) as { cuts: Record<string, unknown>[] }; edit(doc.cuts[0]); return (await unpackScene(zipStore(files.map((f) => (f.name === 'project.json' ? { name: f.name, data: new TextEncoder().encode(JSON.stringify(doc)) } : f))), png)).project.cuts[0]; };
  const e = (o: object): object => ({ id: 'f900', kind: 'rain', start: 0, duration: null, amount: 0.5, speed: 1, angle: 100, x: 0.5, y: 0.4, color: '#ffffff', seed: 3, layer: 'front', ...o });
  const wild = await open((c) => { c.effects = [e({ id: 'f901', start: 'x', duration: -4, amount: 9, speed: '速い', angle: 1e9, x: null, y: {}, color: 'red', seed: -1.5, layer: 'middle' }), e({ id: 'f902', kind: '爆発' }), e({ id: 'f901' }), e({ id: '../a' }), null, 7, [], e({ id: 'f903', kind: 'constructor' }), e({ id: 'f904', start: 50 }), e({ id: 'f905', start: -3 })]; });
  const w = wild.effects.find((x) => x.id === 'f901')!; check('壊れた効果: 知らない種類・重なる id・変な物は捨て、値は範囲の中に直し、時刻の順にする', wild.effects.map((x) => x.id).join() === 'f905,f901,f904' && w.start === 0 && w.duration === 0.05 && w.amount === 1 && w.speed === 1 && w.angle === 360 && w.x === 0.5 && w.y === 0.4 && w.color === effectInfo('rain').color && w.seed === 0 && w.layer === 'front', JSON.stringify(wild.effects.map((x) => x.id)));
  check('壊れた効果: 数は上限まで・無い（前の版の）ファイルは空', (await open((c) => { c.effects = Array.from({ length: 99 }, (_, i) => e({ id: `f${i + 500}` })); })).effects.length === SCENE_MAX_EFFECTS && (await open((c) => { delete c.effects; })).effects.length === 0 && (await open((c) => { c.effects = 'x'; })).effects.length === 0);
  const bub = async (v: unknown): Promise<unknown> => (await open((c) => { (c.lines as Record<string, unknown>[])[0].bubble = v; })).lines[0].bubble ?? null;
  check('壊れた吹き出し: 範囲の中に直す・物でなければ吹き出しなし', diff(await bub({ kind: 'x', vertical: 'y', size: 1e9, at: { x: 5, y: 'a' } }), { kind: 'round', vertical: true, size: 3, at: { x: 1, y: 0.3 } }) === null && diff(await bub({}), BUBBLE_DEFAULT) === null && await bub('x') === null && await bub([]) === null && await bub(null) === null);
  const scr = async (v: unknown): Promise<unknown> => ((await open((c) => { (c.items as Record<string, unknown>[])[0].scroll = v; })).items[0] as ImageItem).scroll ?? null;
  check('壊れた流れ: 範囲の中に直す・0 や変な物は流さない', diff(await scr({ x: 99, y: 'a' }), { x: 4, y: 0 }) === null && await scr({ x: 0, y: 0 }) === null && await scr('x') === null && await scr({ x: null }) === null);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
