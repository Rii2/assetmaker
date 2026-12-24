// Run with: node --experimental-strip-types --no-warnings tests/pro-suggest.test.ts
// 絵に合う素体を選ぶ（rankTemplates・chooseTemplate）と、worker の build の pick（docs/assetmaker/pro-contract.md §6.9）。
// 絵は全部この場で作る: 組み込みの素体の人形を、大きさ・位置・線の太さ・体つきを崩して PSD の元（RigSource）にする。人形に頼らず、頭身と向きから描く人（person）でも見る。
import { createHash } from 'node:crypto';
import type { RGBAImage } from '../src/core/types.ts';
import { buildCharacter } from '../src/rig/assign.ts';
import { slotDef, slotLabel, slotsBackToFront } from '../src/rig/family.ts';
import { createRigHandler } from '../src/rig/handler.ts';
import { trimImage } from '../src/rig/layer-image.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { blob, capsule, ellipse, trap, tri } from '../src/rig/mannequin-shapes.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import { chooseTemplate, rankTemplates } from '../src/rig/suggest.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { hiddenNote } from '../src/rig/panel-model.ts';
import type { BuildOptions, RigReply, RigRequest, RigSource, RigSourceLayer, RigTemplate, TemplateRank, Vec2 } from '../src/rig/types.ts';
import { box, draw, figure, psd, raw, round, source, type Art } from './psd-import-figure.ts';
import { seeThroughFigure } from './see-through-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const T = BUILTIN_TEMPLATES, of = (id: string): RigTemplate => T.find((t) => t.id === id)!;
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const RED = [204, 58, 60] as const, BLUE = [40, 60, 168] as const, SKIN = [255, 226, 204] as const;
const scoreOf = (r: readonly TemplateRank[], id: string): number => r.find((e) => e.id === id)?.score ?? NaN;
const show = (r: readonly TemplateRank[], n = 3): string => r.slice(0, n).map((e) => `${e.id} ${e.score.toFixed(2)}`).join(' / ');

// ---- 人形を崩して、絵にする ----------------------------------------------------------------------

interface Warp {
  /** 大きさ・位置（大きさを変えた後の画素）・画面の大きさ。 */
  k?: number; dx?: number; dy?: number; W?: number; H?: number;
  /** 線を太らせる画素（負 = 細らせる）。 */
  line?: number;
  /** false = 名前の無い絵（「レイヤー 3」）。 */
  named?: boolean;
  /** 骨 → [付け根のまわりに回す角度, 伸ばす倍率]。先の骨も一緒に動く。head は頭の物ぜんぶ。 */
  bend?: Readonly<Record<string, readonly [number, number]>>;
  omit?: RegExp;
  /** 奥・手前に足す絵（素体の座標で描く）。 */
  back?: readonly [string, Art][]; front?: readonly [string, Art][];
}
const HEAD = /^(head|eye|brow|mouth|nose|hair|muzzle|jaw|animalEar)/;
const PARENT: Readonly<Record<string, string>> = Object.fromEntries(['L', 'R'].flatMap((s) => [['armLower' + s, 'armUpper' + s], ['hand' + s, 'armLower' + s], ['legLower' + s, 'legUpper' + s], ['foot' + s, 'legLower' + s]]));
/** 素体の座標の点を写す式。 */
type Move = (p: Vec2) => Vec2;
const turn = (c: Vec2, deg: number, s: number): Move => { const a = (deg * Math.PI) / 180, x = Math.cos(a) * s, y = Math.sin(a) * s; return (p) => ({ x: c.x + (p.x - c.x) * x - (p.y - c.y) * y, y: c.y + (p.x - c.x) * y + (p.y - c.y) * x }); };
function moveOf(t: RigTemplate, slot: string, bend: NonNullable<Warp['bend']>): Move {
  const id = HEAD.test(slot) ? 'head' : slot, own = bend[id], up = PARENT[id];
  const self: Move = own ? turn(t.joints[id], own[0], own[1]) : (p) => p, parent: Move = up ? moveOf(t, up, bend) : (p) => p;
  return (p) => parent(self(p));
}
/** 絵を写す（近い点を拾う）。move は回す・伸ばす・動かすだけなので、3 点から逆に解く。 */
function warpArt(a: Art, move: Move): Art {
  const o = move({ x: 0, y: 0 }), ex = move({ x: 1, y: 0 }), ey = move({ x: 0, y: 1 }), m = [ex.x - o.x, ex.y - o.y, ey.x - o.x, ey.y - o.y], det = m[0] * m[3] - m[1] * m[2];
  const { width: w, height: h, data } = a.image, at = [[a.x, a.y], [a.x + w, a.y], [a.x, a.y + h], [a.x + w, a.y + h]].map(([x, y]) => move({ x, y }));
  const x0 = Math.floor(Math.min(...at.map((p) => p.x))), y0 = Math.floor(Math.min(...at.map((p) => p.y))), W = Math.ceil(Math.max(...at.map((p) => p.x))) - x0, H = Math.ceil(Math.max(...at.map((p) => p.y))) - y0;
  const out = new Uint8ClampedArray(W * H * 4), from = new Uint32Array(data.buffer, data.byteOffset, w * h), to = new Uint32Array(out.buffer);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const px = x0 + i + 0.5 - o.x, py = y0 + j + 0.5 - o.y, sx = Math.floor((m[3] * px - m[2] * py) / det - a.x), sy = Math.floor((m[0] * py - m[1] * px) / det - a.y);
    if (sx >= 0 && sy >= 0 && sx < w && sy < h) to[j * W + i] = from[sy * w + sx];
  }
  return { image: { data: out, width: W, height: H }, x: x0, y: y0 };
}
/** 形を n 画素だけ太らせる（負 = 細らせる）。太った所は濃い線の色。 */
function thicken(a: Art, n: number): Art {
  const p = Math.max(0, n), w = a.image.width + p * 2, h = a.image.height + p * 2, data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < a.image.height; j++) data.set(a.image.data.subarray(j * a.image.width * 4, (j + 1) * a.image.width * 4), ((j + p) * w + p) * 4);
  let on = Uint8Array.from({ length: w * h }, (_, i) => (data[i * 4 + 3] >= 128 ? 1 : 0));
  const want = n > 0 ? 1 : 0; // 隣にこの印があれば、同じ印になる
  for (let r = Math.abs(n); r > 0; r--) { const was = on; on = was.map((v, i) => { const x = i % w; return v === want || (x > 0 ? was[i - 1] : 0) === want || (x < w - 1 ? was[i + 1] : 0) === want || (i >= w ? was[i - w] : 0) === want || (i < w * (h - 1) ? was[i + w] : 0) === want ? want : v; }); }
  for (let i = 0; i < on.length; i++) if (!on[i]) data[i * 4 + 3] = 0; else if (data[i * 4 + 3] < 128) data.set([40, 24, 20, 255], i * 4);
  return { image: { data, width: w, height: h }, x: a.x - p, y: a.y - p };
}
const dolls = new Map<string, readonly { id: string; name: string; art: Art }[]>();
/** 素体の人形の、上（手前）からの絵。 */
function dollArt(t: RigTemplate): readonly { id: string; name: string; art: Art }[] {
  const key = t.id + t.width, old = dolls.get(key);
  if (old) return old;
  const c = buildMannequin(t, { variants: false }), list = slotsBackToFront(c, t).flatMap((s) => { const v = c.slots[s.id]?.variants[0]; return v ? [{ id: s.id, name: slotLabel(t, slotDef(null, s.id)!), art: { image: v.image, x: v.x, y: v.y } }] : []; }).reverse();
  dolls.set(key, list);
  return list;
}
const partBox = (t: RigTemplate, id: string): { x: number; y: number; w: number; h: number } => { const { art } = dollArt(t).find((p) => p.id === id)!; return { x: art.x, y: art.y, w: art.image.width, h: art.image.height }; };
/** 素体の人形を崩した絵。parts を渡すと、人形の代わりにその絵を使う。 */
function doll(t: RigTemplate, o: Warp = {}, parts = dollArt(t)): RigSource {
  const { k = 1, dx = 0, dy = 0 } = o, place: Move = (p) => ({ x: p.x * k + dx, y: p.y * k + dy });
  const put = (name: string, art: Art, move: Move): RigSourceLayer => { const a = warpArt(art, (p) => place(move(p))), b = o.line ? thicken(a, o.line) : a, c = trimImage(b.image, b.x, b.y) ?? b; return raw(name, c); };
  const layers = [...(o.front ?? []).map(([name, art]) => put(name, art, (p) => p)), ...parts.filter((p) => !o.omit?.test(p.id)).map((p) => put(p.name, p.art, moveOf(t, p.id, o.bend ?? {}))), ...(o.back ?? []).map(([name, art]) => put(name, art, (p) => p))];
  if (o.named === false) layers.forEach((l, i) => { l.name = `レイヤー ${i + 1}`; });
  return source(o.W ?? Math.round(t.width * k), o.H ?? Math.round(t.height * k), layers);
}
/** 髪と服の大きな塊。 */
const hairLump = (t: RigTemplate): [string, Art] => { const h = partBox(t, 'head'); return ['後ろ髪', draw(ellipse(h.x + h.w * 0.35, h.y + h.h * 1.1, h.w * 1.1, h.h * 1.2, RED, null))]; };
const skirtLump = (t: RigTemplate): [string, Art] => { const h = partBox(t, 'hips'), wide = Math.max(partBox(t, 'head').w, h.w) * 0.95; return ['スカート', draw(trap(h.x + h.w / 2, h.y, h.y + (t.joints.root.y - t.joints.hip.y) * 0.5, h.w * 0.6, wide, 6, RED, null))]; };

// ---- 人形に頼らない、人の絵 ----------------------------------------------------------------------

interface Look {
  /** 腕を体から離す角度・手足の太さ・顔をかしげる角度。 */
  arm?: number; thick?: number; tilt?: number;
  skirt?: boolean; ears?: boolean; named?: boolean;
  /** 動物の目印（マズル・しっぽ・猫耳）。 */
  beast?: boolean;
}
/**
 * 頭身 N・体の向き yaw（度。正 = 右・負 = 左）の人。寸法は頭身から決めて、体の点（x = 右・y = 下・z = 手前）を回して写す。
 * 点を付ける側は素体の人形と比べるので、人形を崩した絵だけで試すと、素体と少し違う体つきの絵で取り違えても気づけない。
 */
function person(N: number, yaw = 0, { arm = 8, thick = 1, tilt = 0, skirt, ears, named = true, beast }: Look = {}): RigSource {
  const h = 1000 / N, B = 1000 - h, sd = Math.min(1, Math.max(0, (5.5 - N) / 3)), mix = (a: number, b: number): number => a + (b - a) * sd; // sd: 0 = ふつうの体つき → 1 = SD の体つき
  const rad = (v: number): number => (v * Math.PI) / 180, c = Math.cos(rad(yaw)), s = Math.sin(rad(yaw)), r = h / 2;
  type P = [number, number];
  const at = (x: number, y: number, z = 0): P => [450 + x * c + z * s, 40 + y], wide = (x: number, z: number): number => Math.hypot(x * c, z * s);
  // 頭の上の点（首の付け根のまわりに、かしげる）。turn = 顔の球の上の点
  const on = (x: number, y: number): P => { const [ox, oy] = [450 + 0.04 * h * s, 40 + h], a = rad(tilt), dx = x, dy = y - h; return [ox + dx * Math.cos(a) - dy * Math.sin(a), oy + dx * Math.sin(a) + dy * Math.cos(a)]; };
  const turn = (x: number, y: number): P => on(x * c + Math.sqrt((r * 0.86) ** 2 - x * x) * s, y);
  const ring = (pts: readonly P[], w: number, ry: number, cy: number): P[] => pts.map(([x, y]) => on(x * w, cy + y * ry));
  const w = r * mix(0.8, 0.98), sh = h + mix(0.075, 0.11) * B, hip = h + mix(0.44, 0.47) * B, knee = h + 0.71 * B, ankle = h + mix(0.955, 0.92) * B;
  const sw = mix(0.1, 0.18) * B, hw = mix(0.05, 0.085) * B, up = 0.19 * B, lo = 0.17 * B, hd = 0.09 * B, rA = mix(0.025, 0.042) * B * thick, rT = mix(0.045, 0.068) * B * thick, rS = mix(0.031, 0.055) * B * thick;
  const HAIR = [60, 50, 80] as const, TOP = [80, 120, 90] as const, LEG = [70, 60, 60] as const, INK = [30, 20, 30] as const;
  const layers: [string, Art][] = [], add = (name: string, ...shapes: Parameters<typeof draw>): void => { layers.push([name, draw(...shapes)]); };
  const side = Math.abs(yaw) >= 70, near = yaw > 0 ? 1 : -1, who = (m: number): string => (side ? (m === near ? '手前の' : '奥の') : m < 0 ? '左' : '右');
  const limb = (a: P, b: P, r1: number, r2: number, col: readonly [number, number, number]): Parameters<typeof draw>[0] => capsule(...a, ...b, r1, r2, col, INK);
  const drawArm = (m: number): void => {
    const a = rad(arm), p = (d: number, z: number): P => at(m * (sw + Math.sin(a) * d), sh + Math.cos(a) * d, z), pts = [p(0, 0), p(up, 0), p(up + lo, lo * 0.12), p(up + lo + hd, lo * 0.16)];
    add(who(m) + '手', limb(pts[2], pts[3], rA * 0.8, rA * 0.7, SKIN)); add(who(m) + '前腕', limb(pts[1], pts[2], rA * 0.9, rA * 0.7, TOP)); add(who(m) + '上腕', limb(pts[0], pts[1], rA * 1.1, rA * 0.9, TOP));
  };
  add('前髪', blob(ring([[-1.08, 0.1], [-1.12, -0.5], [-0.7, -1.1], [0, -1.22], [0.7, -1.1], [1.12, -0.5], [1.08, 0.1], [0.5, -0.05], [0, 0.1], [-0.5, -0.05]], w, r, r), HAIR, INK));
  for (const m of [-1, 1]) if (!side || m === near) { const [x, y] = turn(m * 0.4 * r, h * mix(0.56, 0.62)); add(who(m) + '目', ellipse(x, y, r * 0.18 * Math.max(0.35, Math.cos(rad(yaw) + m * 0.35)), r * 0.22, BLUE, INK)); }
  { const [x, y] = turn(0, h * mix(0.8, 0.84)); add('口', ellipse(x, y, r * 0.14, r * 0.05, RED, null)); if (beast) add('マズル', ellipse(x, y - r * 0.08, r * 0.4, r * 0.3, [235, 215, 200], INK)); }
  if (ears) for (const m of [-1, 1]) add(who(m) + '耳', ellipse(...on(m * w, r * 1.1), w * 0.14, r * 0.2, SKIN, INK));
  if (beast) for (const m of [-1, 1]) add(who(m) + '猫耳', tri(on(m * w * 0.35, r * 0.2), on(m * w * 0.75, -r * 0.5), on(m * w, r * 0.45), HAIR, INK));
  add('頭', blob(ring([[0, -1], [0.62, -0.86], [0.98, -0.3], [0.95, 0.22], [0.62, 0.72], [0.12, 1], [-0.12, 1], [-0.62, 0.72], [-0.95, 0.22], [-0.98, -0.3], [-0.62, -0.86]], w, r, r), SKIN, INK));
  add('首', limb(at(0, h * 0.95), at(0, sh), rA, rA * 1.2, SKIN));
  drawArm(yaw < 20 ? -1 : -near); if (yaw < 20) drawArm(1);
  if (skirt) add('スカート', trap(at(0, 0)[0], 40 + hip - 0.06 * B, 40 + hip + 0.17 * B, sw * 0.75, sw * 1.5, 4, RED, INK));
  add('胴体', trap(at(0, 0)[0], 40 + sh - rA, 40 + hip - 0.03 * B, wide(sw, sw * 0.6), wide(hw + rT * 0.8, hw + rT * 0.5), rA, TOP, INK));
  add('腰', trap(at(0, 0)[0], 40 + hip - 0.085 * B, 40 + hip + 0.055 * B, wide(sw * 0.74, sw * 0.5), wide(hw + rT, hw + rT * 0.7), rA, LEG, INK));
  for (const m of [-1, 1]) { const f = 40 + 1000 - rS * 0.75, a = at(m * hw * 1.2, 0, -rS * 0.4)[0], b = at(m * hw * 1.4, 0, rS * 2.6)[0]; add(who(m) + '足先', limb([a, f], [b, f + rS * 0.4], rS * 0.8, rS * 0.7, INK)); add(who(m) + 'すね', limb(at(m * hw * 1.1, knee), at(m * hw * 1.2, ankle), rS * 1.1, rS * 0.75, LEG)); add(who(m) + '太もも', limb(at(m * hw, hip), at(m * hw * 1.1, knee), rT, rS * 1.05, LEG)); }
  if (yaw >= 20) drawArm(near);
  if (beast) add('しっぽ', capsule(...at(0, hip, -0.1 * B), ...at(-0.2 * B, hip + 0.02 * B, -0.2 * B), rA, rA * 0.7, HAIR, INK));
  add('後ろ髪', blob(ring([[-1.15, 0.2], [-1.2, -0.5], [-0.75, -1.15], [0, -1.25], [0.75, -1.15], [1.2, -0.5], [1.15, 0.2], [1.2, 1.3], [0, 1.5], [-1.2, 1.3]], w, r, r), HAIR, INK));
  return source(900, 1080, layers.map(([name, art], i) => raw(named ? name : `レイヤー ${i + 1}`, art)));
}

/** 全部の素体の絵を並べて、自分の素体が 1 位かを見る。 */
function firstPlace(name: string, make: (t: RigTemplate, i: number) => Warp, list: readonly RigTemplate[] = T): void {
  const miss: string[] = [];
  let least = 9, low = 9, near = '';
  list.forEach((t, i) => {
    const r = rankTemplates(doll(t, make(t, i)), T, GUESS), me = scoreOf(r, t.id), other = r.find((e) => e.id !== t.id)!;
    if (r[0].id !== t.id || !(me > other.score)) miss.push(`${t.id}: ${show(r)}`);
    if (me - other.score < least) { least = me - other.score; near = `${t.id} と ${other.id}`; }
    low = Math.min(low, me);
  });
  check(`${name}（${list.length} 種）`, miss.length === 0 && low >= 0.3 && least >= 0.05, miss.length ? miss.join(' ｜ ') : `いちばん低い点 ${low.toFixed(2)}・2 位との差の最小 ${least.toFixed(2)}（${near}）`);
}
const HUMANS = T.filter((t) => t.family === 'humanoid');

console.log('--- 人形を、大きさ・位置・線の太さを変えて絵にする ---');
{
  const SIZES = [1, 0.5, 1.7, 0.8, 2.2, 1.3], LINES = [0, 3, -1, 2];
  const vary = (named: boolean, from: number) => (t: RigTemplate, i: number): Warp => { const k = SIZES[(i + from) % SIZES.length]; return { k, dx: 40 * ((i + from) % 4) - 25, dy: 30 * ((i + from) % 3), W: Math.round(t.width * k) + 260, H: Math.round(t.height * k) + 90, line: LINES[(i + from) % LINES.length], named }; };
  firstPlace('名前つき: 元の素体が 1 位', vary(true, 0));
  firstPlace('名前つき: 別の大きさ・太さでも', vary(true, 3));
  firstPlace('名前なし: 元の素体が 1 位', vary(false, 0), HUMANS);
  // 左右を、キャラクターから見た向きで付けた名前（画面の右が左手）
  const flip = (name: string): string => name.replace(/左|右/g, (s) => (s === '左' ? '右' : '左'));
  for (const id of ['front-sd', 'quarter-standard']) {
    const t = of(id), r = rankTemplates(doll(t, { k: 1.2 }, dollArt(t).map((p) => ({ ...p, name: flip(p.name) }))), T, GUESS);
    check(`${t.name}: 左右を逆の向きで付けた名前でも 1 位`, r[0].id === id && r[0].score >= 0.85, show(r));
  }
  const side = rankTemplates(doll(of('side-standard'), { k: 1.2, line: 2, named: false }), T, GUESS);
  check('名前の無い横向きの絵でも、目と口がそろって読めた顔で向きを見る（口を左目に取り違えた読みで、点が下がらない）', side[0].id === 'side-standard' && side[0].score >= 0.8, show(side));
  const t = of('quarter-sd'), corner = rankTemplates(doll(t, { k: 0.5, dx: 3600, dy: 3700, W: 4096, H: 4096, named: false }), T, GUESS);
  check('広い画面の隅の小さな絵でも 1 位', corner[0].id === t.id && corner[0].score >= 0.6, show(corner));
  // ドット絵の大きさ（高さ 32 画素）。1 つのスロットが数画素しか無くても、点は 0〜1 に収まり、順は変わらない
  const dots = HUMANS.map((u) => { const r = rankTemplates(doll(u, { k: 32 / u.height }), T, GUESS); return { id: u.id, r, ok: r[0].id === u.id && r.every((e) => e.score >= 0 && e.score <= 1) }; });
  check('ドット絵の大きさ（高さ 32 画素）でも 1 位（9 種）', dots.every((e) => e.ok), dots.filter((e) => !e.ok).map((e) => `${e.id}: ${show(e.r)}`).join(' ｜ ') || `いちばん低い点 ${Math.min(...dots.map((e) => e.r[0].score)).toFixed(2)}`);
}

console.log('--- 体つきを崩した絵 ---');
{
  const elbows = { armLowerL: [20, 1], armLowerR: [-20, 1] } as const, big = { head: [0, 1.15] } as const;
  firstPlace('頭 1.15 倍', () => ({ k: 1.3, bend: big }));
  firstPlace('腰にスカートの塊', (t) => ({ k: 1.3, front: [skirtLump(t)] }));
  firstPlace('腕を 20 度曲げる', () => ({ k: 1.3, bend: elbows }));
  firstPlace('後ろ髪の大きな塊', (t) => ({ k: 1.3, back: [hairLump(t)] }));
  firstPlace('目と口が無い', () => ({ k: 1.3, omit: /^(eye|mouth)/ }));
  firstPlace('片腕が無い', () => ({ k: 1.3, omit: /^(armUpper|armLower|hand)R$/ }));
  firstPlace('名前なし: 頭 1.15 倍 ＋ 後ろ髪の塊 ＋ スカートの塊 ＋ 腕を 20 度', (t) => ({ k: 1.3, named: false, bend: { ...big, ...elbows }, back: [hairLump(t)], front: [skirtLump(t)] }), HUMANS);
  firstPlace('名前なし: 目と口と片腕が無い', () => ({ k: 1.3, named: false, omit: /^(eye|mouth)|^(armUpper|armLower|hand)L$/ }), HUMANS);
}

console.log('--- 人形に頼らない、人の絵 ---');
{
  const FRONT = ['front-standard', 'front-sd'], suits = (N: number): string[] => (N <= 3 ? ['front-sd'] : N < 4.5 ? FRONT : ['front-standard']);
  /** from のどれを使っている時でも、選ぶ物が ok のどれかになるか。 */
  const settles = (name: string, from: readonly string[], list: readonly (readonly [at: string, art: RigSource, ok: readonly string[]])[]): void => {
    const miss = list.flatMap(([at, art, ok]) => { const r = rankTemplates(art, T, GUESS); return from.flatMap((now) => { const got = chooseTemplate(r, now); return ok.includes(got) ? [] : [`${at}: ${now} → ${got}（${show(r)}）`]; }); });
    check(`${name}（${list.length} 枚）`, miss.length === 0, miss.join(' ｜ '));
  };
  const TALL = [2.3, 2.6, 3, 3.5, 4, 4.5, 5, 6, 7], both = [true, false], tag = (named: boolean): string => (named ? '' : '・名前なし');
  settles('正面の人は、正面の素体のうち頭身の合う方（斜め・獣人には替わらない）', FRONT, TALL.map((N) => [`${N} 頭身`, person(N), suits(N)]));
  settles('名前が 1 つも無くても、正面のまま', FRONT, TALL.map((N) => [`${N} 頭身`, person(N, 0, { named: false }), suits(N)]));
  const looks: [string, Look][] = [['腕を 45 度', { arm: 45 }], ['手足が太い', { thick: 1.4 }], ['顔をかしげる', { tilt: 12 }], ['スカートと人の耳', { skirt: true, ears: true }]];
  settles('正面の人の、腕の角度・太さ・顔のかしげ・服が違っても', FRONT, [2.6, 4.5, 6.5].flatMap((N) => looks.map(([k, o]) => [`${N} 頭身・${k}`, person(N, 0, o), suits(N)] as const)));
  settles('右ななめを向いた SD は、斜めの SD', ['front-standard', 'quarter-sd'], [25, 35].flatMap((yaw) => both.map((named) => [`${yaw} 度${tag(named)}`, person(2.6, yaw, { named }), ['quarter-sd']] as const)));
  settles('右ななめを向いた 6.5 頭身は、斜めの標準', ['front-standard', 'quarter-standard'], [25, 35].flatMap((yaw) => both.map((named) => [`${yaw} 度${tag(named)}`, person(6.5, yaw, { named }), ['quarter-standard']] as const)));
  settles('右を向いた人は、横向き', ['front-standard', 'side-standard'], [3, 5, 6.5].flatMap((N) => both.map((named) => [`${N} 頭身${tag(named)}`, person(N, 90, { named }), ['side-standard']] as const)));
  settles('左を向いた人は、右を向く素体（斜め・横）に替えない', FRONT, [2.6, 4.5, 6.5].flatMap((N) => [-35, -90].map((yaw) => [`${N} 頭身・${yaw} 度`, person(N, yaw), FRONT] as const)));
  // 名前の無い絵は、どの絵が目かも形から当てるので、向きを読み違えることがある。読み違えて替わった絵を、そのまま並べる
  const blind = (list: readonly (readonly [N: number, yaw: number, o?: Look])[], ok: readonly string[]) => list.map(([N, yaw, o]) => [`${N} 頭身・${yaw} 度${o ? ' ' + JSON.stringify(o) : ''}`, person(N, yaw, { ...o, named: false }), ok] as const);
  const left: [number, number, Look?][] = [[2.4, -25], [3, -35, { arm: 45 }], [3.5, -35], [4, -35], [4, -35, { tilt: 12 }], [5, -35, { arm: 45 }], [6.5, -35, { arm: 45 }], [2.4, -50, { arm: 30 }], [3.3, -50], [7, -50, { tilt: -10 }]];
  for (const now of FRONT) settles(`名前が無くても、左ななめを向いた人を、右を向く素体に替えない（今が${of(now).name}）`, [now], blind(left.filter(([N]) => suits(N).includes(now)), FRONT));
  settles('名前が無くても、右ななめを向いた 4 頭身は、斜めのまま（両腕を目に取り違えた読みを、正面の顔とみなさない）', ['quarter-sd', 'quarter-standard'], blind([[4, 20], [4, 20, { thick: 1.4 }], [3.8, 35, { tilt: -10 }]], ['quarter-sd', 'quarter-standard']));
  settles('マズル・しっぽ・動物の耳のある子は、獣人', ['front-standard', 'beast-front'], [3.6, 4.3, 5].map((N) => [`${N} 頭身`, person(N, 0, { beast: true }), ['beast-front']]));
}

console.log('--- 点に効く物: 手足の左右の位置・目の位置・頭と体の比 ---');
{
  const front = of('front-standard'), quarter = of('quarter-standard'), side = of('side-standard'), sd = of('front-sd');
  /** a の絵の、parts の所だけを b の絵に替えた時に、点の差（b − a）がどれだけ b の側へ動くか。 */
  const pull = (a: RigTemplate, b: RigTemplate, parts: RegExp): number => {
    const gap = (list: ReturnType<typeof dollArt>): number => { const r = rankTemplates(doll(a, {}, list), [a, b], GUESS); return scoreOf(r, b.id) - scoreOf(r, a.id); };
    return gap([...dollArt(a).filter((p) => !parts.test(p.id)), ...dollArt(b).filter((p) => parts.test(p.id))]) - gap(dollArt(a));
  };
  const limbs = [pull(front, quarter, /^(arm|hand|leg|foot)/), pull(quarter, side, /^(arm|hand|leg|foot)/)], eyes = [pull(front, quarter, /^eye/), pull(quarter, side, /^eye/)];
  check('手足の左右の位置を隣の向きにすると、その向きの素体の側へ大きく動く（正面 → 斜め・斜め → 横）', limbs.every((v) => v >= 0.3), limbs.map((v) => v.toFixed(2)).join('・'));
  check('目の位置だけを隣の向きにしても、その側へ動く', eyes.every((v) => v >= 0.05), eyes.map((v) => v.toFixed(2)).join('・'));
  const heads = [1, 1.3, 1.7, 2.2].map((s) => { const r = rankTemplates(doll(front, { bend: { head: [0, s] }, W: 1000, H: 1300, dx: 200, dy: 200 }), [front, sd], GUESS); return scoreOf(r, sd.id) - scoreOf(r, front.id); });
  check('頭が大きくなるほど、SD の側へ動く', heads.every((v, i) => i === 0 || v > heads[i - 1]) && heads[3] - heads[0] >= 0.3, heads.map((v) => v.toFixed(2)).join(' → '));
}

console.log('--- 比べる相手（四足・自分の素体）---');
{
  const ids = (...names: string[]): string => { const r = rankTemplates(source(400, 400, names.map((n, i) => raw(n, box(20 + (i % 6) * 60, 20 + Math.floor(i / 6) * 90, 40, 60, RED)))), T, GUESS), quad = r.filter((e) => of(e.id).family === 'quadruped').length; return `人型 ${r.length - quad}・四足 ${quad}`; };
  const cases: [string, string[], string][] = [
    ['人の名前だけ', ['頭', '胴体', '左腕', '右腕', '左脚', '右脚'], '人型 9・四足 0'],
    ['しっぽの在る人（3 つに分けてあっても、四足の名前は 1 つ）', ['頭', '胴体', 'しっぽ', 'しっぽの中', 'しっぽの先'], '人型 9・四足 0'],
    ['手前と奥・前腕は、前足ではない', ['頭', 'しっぽ', '腕（手前）', '前腕（奥）', 'forearm_L', '手（手前）'], '人型 9・四足 0'],
    ['前足と後ろ足 = 四足だけ', ['頭', '体', '前足（左）', '前足（右）', '後ろ足（左）', '後ろ足（右）'], '人型 0・四足 2'],
    ['英語の名前・グループの名前', ['head', 'body', 'front_leg_L', 'tail'], '人型 0・四足 2'],
    ['四足の名前と人の腕の両方 = 全部', ['頭', '体', '前足', 'しっぽ', '上腕（左）'], '人型 9・四足 2'],
    ['しっぽとマズルだけでは、獣人かもしれないので人型も残す', ['頭', '体', 'しっぽ', 'マズル'], '人型 9・四足 2'],
    ['読み飛ばす名前（# 始まり）は数えない', ['頭', '体', '#前足', '#後ろ足'], '人型 9・四足 0'],
    ['人の脚を「前足・後ろ足」と付けても、腕の名前が在れば人型も残す', ['頭', '体', '前の腕', '後ろの腕', '前足', '後ろ足'], '人型 9・四足 2'],
    ['英語でも同じ', ['head', 'body', 'front arm', 'back arm', 'front leg', 'back leg'], '人型 9・四足 2'],
    ['つなげて書いた英語でも同じ', ['Head', 'Body', 'FrontArm', 'BackArm', 'FrontLeg', 'BackLeg'], '人型 9・四足 2'],
    ['「前手・後ろ手」でも同じ', ['頭', '体', '前手', '後ろ手', '前足', '後ろ足'], '人型 9・四足 2'],
    ['「手前」の手は、人の手ではない', ['頭', '体', '手前の前足', '奥の前足', '手前の後ろ足', '奥の後ろ足'], '人型 0・四足 2'],
  ];
  for (const [name, names, want] of cases) { const got = ids(...names); check(name, got === want, got); }

  // 自分で読み込んだ素体: 脚の長い体つき。大きさは、組み込みの 4 倍（取り込んだ絵から作った素体）と 0.3 倍
  const base = of('front-standard'), long = (id: string, k: number): RigTemplate => ({ ...base, id, name: '脚の長い子', builtin: false, width: base.width * k, height: 1150 * k, joints: Object.fromEntries(Object.entries(base.joints).map(([b, p]) => [b, { x: p.x * k, y: (p.y <= 500 ? p.y : 500 + (p.y - 500) * 1.6) * k }])) });
  const mine = long('user-1', 1), art = doll(mine, { k: 0.9 });
  for (const k of [1, 4, 0.3]) { const t = long('user-1', k), r = rankTemplates(art, [...T, t], GUESS); check(`自分の素体も、ふつうに比べる（素体の大きさ ${k} 倍）`, r[0].id === 'user-1' && r[0].score - r[1].score >= 0.05 && r.length === 10, show(r)); }
  const twin = { ...base, id: 'user-2' }, same = [rankTemplates(doll(base), [twin, base], GUESS), rankTemplates(doll(base), [base, twin], GUESS)];
  check('同じ点なら、渡した並びの順', same[0][0].score === same[0][1].score && same[0][0].id === 'user-2' && same[1][0].id === base.id);
  // 値がおかしな素体でも、ほかの素体は比べられる
  const odd = [{ ...base, id: 'dot', joints: Object.fromEntries(Object.keys(base.joints).map((b) => [b, { x: 5, y: 5 }])) }, { ...base, id: 'far', joints: { ...base.joints, handL: { x: 1e12, y: -1e12 } } }, { ...base, id: 'nan', joints: { ...base.joints, hip: { x: NaN, y: 0 } } }];
  const r = rankTemplates(doll(base), [...odd, base], GUESS);
  check('関節がおかしな素体は低い点になるだけ', r[0].id === base.id && r.length === 4 && r.every((e) => e.score >= 0 && e.score <= 1), show(r, 4));
}

console.log('--- 替えるか、今のままか ---');
{
  const pick = (now: string, ...list: [string, number][]): string => chooseTemplate(list.map(([id, score]) => ({ id, score })), now);
  check('はっきり合う物に替える', pick('b', ['a', 0.6], ['b', 0.4]) === 'a');
  check('0.3 に満たなければ、今のまま（ちょうど 0.3 は替える）', pick('b', ['a', 0.2999], ['b', 0]) === 'b' && pick('b', ['a', 0.3], ['b', 0]) === 'a');
  check('差が 0.05 に満たなければ、今のまま（ちょうど 0.05 は替える。引き算の端数でゆれない）', pick('b', ['a', 0.6499], ['b', 0.6]) === 'b' && pick('b', ['a', 0.35], ['b', 0.3]) === 'a' && pick('b', ['a', 0.65], ['b', 0.6]) === 'a');
  check('同じ点なら、並びの早い方', pick('c', ['a', 0.6], ['b', 0.6], ['c', 0.1]) === 'a' && pick('c', ['b', 0.6], ['a', 0.6]) === 'b');
  check('並びが点の順でなくても、いちばん高い物', pick('c', ['c', 0.1], ['a', 0.5], ['b', 0.7]) === 'b');
  check('今の素体がいちばんなら、そのまま・比べていない今の素体は 0 点とみなす', pick('a', ['a', 0.9], ['b', 0.8]) === 'a' && pick('x', ['a', 0.4]) === 'a' && pick('x', ['a', 0.2]) === 'x');
  check('一覧が空なら、今のまま', chooseTemplate([], 'z') === 'z');
}

console.log('--- 名前の乱れた PSD・See-through の PSD ---');
const fig = figure(), messy = sourceFromPsd(psd(fig.width, fig.height, fig.layers), '子');
{
  const r = rankTemplates(messy, T, GUESS), names = rankTemplates(messy, T, { ...GUESS, guess: false });
  check('名前の無い絵の多い、斜めの SD', r[0].id === 'quarter-sd' && chooseTemplate(r, 'front-standard') === 'quarter-sd' && r[0].score - r[1].score >= 0.2, show(r));
  check('形から当てない設定では、名前で分かる絵だけで比べる（点は下がるが、順は同じ）', names[0].id === 'quarter-sd' && names[0].score < r[0].score - 0.1, show(names));
  const blind = rankTemplates({ ...messy, layers: messy.layers.filter((l) => !l.hidden).map((l, i) => ({ ...l, name: `レイヤー ${i + 1}`, path: [] })) }, T, GUESS);
  check('名前が 1 つも無くても（刀と額当ても混ざったまま）', blind[0].id === 'quarter-sd' && blind[0].score - blind[1].score >= 0.2, show(blind));
  for (const id of ['front-sd', 'quarter-standard', 'side-standard', 'beast-sd']) { const s = rankTemplates(seeThroughFigure(id, 1.5).source, T, GUESS); check(`See-through の PSD: ${of(id).name}`, s[0].id === id && s[0].score - s[1].score >= 0.05, show(s)); }
}

console.log('--- 落ちない・書き換えない ---');
const sha = (d: Uint8ClampedArray | string): string => createHash('sha1').update(d).digest('hex').slice(0, 16);
/** 絵は画素の要約に・数は 100 万分の 1 までに丸めた文字列（項目の並びも含む）。 */
const facts = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x?.data instanceof Uint8ClampedArray ? `${x.width}x${x.height}:${sha(x.data)}` : x));
{
  const t = of('front-sd'), names = dollArt(t).map((p) => p.name), none: RGBAImage = { data: new Uint8ClampedArray(0), width: 0, height: 0 };
  const cases: [string, RigSource, boolean][] = [
    ['絵が 1 枚も無い', source(512, 512, []), false],
    ['大きさ 0 の画面と絵', source(0, 0, [raw('頭', { image: none, x: 0, y: 0 })]), false],
    ['1 枚だけ（名前つき）', source(512, 512, [raw('頭', round(256, 150, 90, 90))]), false],
    ['1 枚だけ（名前なし・全身）', source(512, 512, [raw('レイヤー 1', round(256, 256, 90, 230))]), false],
    ['全部非表示', source(512, 512, doll(t).layers.map((l) => ({ ...l, hidden: true }))), false],
    ['透明な絵ばかり', source(512, 512, names.map((n, i) => raw(n, { image: { data: new Uint8ClampedArray(400), width: 10, height: 10 }, x: i * 9, y: 5 }))), false],
    ['名前だけ合って、形がまるで違う（同じ四角が斜めに並ぶだけ）', source(900, 900, names.map((n, i) => raw(n, box(10 + i * 30, 10 + i * 30, 30, 9, RED)))), false],
    ['名前だけ合って、全部が同じ場所の同じ形', source(512, 512, names.map((n) => raw(n, box(200, 200, 50, 50, RED)))), false],
    ['画面の外まではみ出した絵', source(512, 512, doll(t, { dx: -400, dy: -300 }).layers), true],
    ['はるか遠くの絵・位置が数でない絵も混ざる', source(t.width, t.height, [raw('レイヤー 97', { ...box(0, 0, 50, 50, RED), x: 1e6, y: 2e6 }), raw('左手', { ...box(0, 0, 40, 40, RED), x: -3e6 }), raw('レイヤー 98', { ...box(0, 0, 40, 40, RED), x: NaN }), ...doll(t).layers]), true],
    ['画面よりずっと大きい絵も混ざる', source(t.width, t.height, [raw('レイヤー 99', box(-1500, -1500, 4096, 4096, RED)), ...doll(t).layers]), true],
  ];
  for (const [name, s, clear] of cases) {
    let said = '', ok = false;
    try { const r = rankTemplates(s, T, GUESS); ok = r.length === 9 && r.every((e, i) => e.score >= 0 && e.score <= 1 && (i === 0 || e.score <= r[i - 1].score)) && (chooseTemplate(r, 'side-standard') !== 'side-standard') === clear; said = show(r, 2); } catch (e) { said = String(e); }
    check(`${name}: 落ちない・${clear ? 'はっきり分かる' : '今の素体のまま'}`, ok, said);
  }
  check('比べる素体が無ければ、空の一覧', rankTemplates(messy, [], GUESS).length === 0);
  const s = doll(t, { named: false, k: 1.4 }), before = facts([s, T, GUESS]), a = rankTemplates(s, T, GUESS), b = rankTemplates(s, T, GUESS);
  check('渡した絵・素体・設定を書き換えない・同じ絵なら同じ点', facts([s, T, GUESS]) === before && facts(a) === facts(b));
}

console.log('--- worker の build ---');
async function ask(req: RigRequest, more: { onPost?: (r: RigReply, cancel: () => void) => void; progressMs?: number } = {}): Promise<{ log: RigReply[]; moved: number[] }> {
  const log: RigReply[] = [], moved: number[] = [];
  const h = createRigHandler({ png: { encode: async () => new Uint8Array(0), decode: async () => { throw new Error('使わない'); } }, progressMs: more.progressMs ?? 0, post: (r, t) => { log.push(r); moved.push(t?.length ?? 0); more.onPost?.(r, () => void h.handle({ id: req.id + 1, type: 'cancel', target: req.id })); } });
  await h.handle(req);
  return { log, moved };
}
{
  // pick を渡さない build の返事（進み・キャラクター・知らせ・渡す絵の数・項目の並び）を固定する。
  // 値は、素体えらびを足す前の受け口（コミット 705a0ab の src/rig/handler.ts）に、同じ依頼を送って出した物。
  // 取り込みの決まり（assign.ts・guess.ts・templates.ts など）をわざと変えて値が変わる時は、psd-import.test.ts の LEGACY と同じように、変わるのが正しい理由を書いて直す。
  const boxes = source(512, 512, [
    raw('前髪', box(172, 52, 168, 60, RED)), raw('目（左）', box(198, 148, 36, 40, BLUE)), raw('目（右）', box(278, 148, 36, 40, BLUE)), raw('口', box(244, 198, 26, 14, RED)), raw('口/開き', box(240, 196, 34, 20, RED), { hidden: true }),
    raw('頭', box(170, 58, 172, 184, SKIN)), raw('左腕', box(176, 262, 34, 120, BLUE)), raw('右腕', box(302, 262, 34, 120, BLUE)), raw('胴体', box(208, 250, 96, 104, RED)), raw('腰', box(212, 330, 88, 40, BLUE)),
    raw('左脚', box(214, 336, 38, 150, SKIN)), raw('右脚', box(260, 336, 38, 150, SKIN)), raw('レイヤー 9', box(20, 30, 40, 50, RED)), raw('#メモ', box(400, 300, 99, 99, RED)),
  ]);
  const OLD: BuildOptions = { splitLimbs: true, fillHidden: false, joints: 'auto' };
  const fixed: [string, string, Extract<RigRequest, { type: 'build' }>][] = [
    ['名前つき', '0d85da2fdbfbf25e', { id: 7, type: 'build', source: boxes, template: of('front-sd'), options: OLD }],
    ['名前の乱れた絵', '6a6a0a6f0e043c95', { id: 7, type: 'build', source: messy, template: of('quarter-sd'), options: GUESS }],
    ['合わない素体のまま', 'efc6291664dc8926', { id: 7, type: 'build', source: messy, template: of('front-standard'), options: GUESS }],
    ['絵が無い', 'b6c769e07736b247', { id: 7, type: 'build', source: source(512, 512, [raw('#メモ', box(4, 4, 9, 9, RED))]), template: of('front-sd'), options: OLD }],
  ];
  // 残ったのが隠してあった絵だけの時は、知らせの終わりに 1 行足す（pro-contract §6.10）。その 1 行を外せば、昔の返事とバイトまで同じ
  const HIDDEN = hiddenNote(1), told = (r: RigReply | undefined): string | undefined => (r?.type === 'character' ? r.notes.at(-1) : undefined);
  const bare = (r: RigReply): RigReply => (r.type === 'character' && r.notes.at(-1) === HIDDEN ? { ...r, notes: r.notes.slice(0, -1) } : r);
  for (const [name, want, req] of fixed) { const r = await ask(req), got = sha(facts([r.log.map(bare), r.moved])); check(`pick の無い build は、返事が昔とバイトまで同じ: ${name}`, got === want && (told(r.log.at(-1)) === HIDDEN) === (req.source === messy), `${got} ${told(r.log.at(-1))}`); }

  const front = of('front-standard'), q = of('quarter-sd'), templates = [...T], plain = buildCharacter(messy, q, GUESS), asIs = buildCharacter(messy, front, GUESS);
  const auto = await ask({ id: 20, type: 'build', source: messy, template: front, options: GUESS, pick: { templates, mode: 'auto' } }), got = auto.log.at(-1)!;
  check('auto: いちばん合う素体で組む・知らせの先頭で伝える', got.type === 'character' && got.character.templateId === 'quarter-sd' && facts(got.character) === facts(plain.character) && facts(got.notes) === facts(['素体は、絵の形から「斜めの SD」にしました', ...plain.notes, HIDDEN]), got.type === 'character' ? got.notes[0] : got.type);
  check('auto: 点の一覧が付く（点の高い順・rankTemplates と同じ）', got.type === 'character' && facts(got.ranks) === facts(rankTemplates(messy, T, GUESS)) && got.ranks![0].id === 'quarter-sd', got.type === 'character' ? show(got.ranks ?? []) : '');
  const steps = auto.log.flatMap((r) => (r.type === 'progress' ? [r] : [])), labels = steps.map((p) => p.label), search = labels.filter((l) => l === '合う素体を探しています').length;
  check('進み: 「合う素体を探しています」が素体ごとに出て、組む前に「パーツを組んでいます」へ戻る（割合は戻らない）', search === 9 && labels[0] === 'パーツを組んでいます' && labels.at(-2) === 'パーツを組んでいます' && labels.at(-1) === '完了' && steps.every((p, i) => i === 0 || p.done / p.total >= steps[i - 1].done / steps[i - 1].total), `${search} 回・${steps.map((p) => `${p.done}/${p.total}`).join(' ')}`);
  const slow = (await ask({ id: 21, type: 'build', source: messy, template: front, options: GUESS, pick: { templates, mode: 'auto' } }, { progressMs: 1e9 })).log;
  check('進みを間引いても、組む間の文は「パーツを組んでいます」', slow.filter((r) => r.type === 'progress').map((r) => r.label).join() === 'パーツを組んでいます,パーツを組んでいます,完了');

  const hint = (await ask({ id: 22, type: 'build', source: messy, template: front, options: GUESS, pick: { templates, mode: 'hint' } })).log.at(-1)!;
  check('hint: 組み立ても知らせも今の素体のまま・点だけ付く', hint.type === 'character' && facts([hint.character, hint.notes]) === facts([asIs.character, [...asIs.notes, HIDDEN]]) && hint.ranks?.[0].id === 'quarter-sd' && chooseTemplate(hint.ranks, front.id) === 'quarter-sd');
  const stay = (await ask({ id: 23, type: 'build', source: messy, template: q, options: GUESS, pick: { templates, mode: 'auto' } })).log.at(-1)!;
  check('auto でも、今の素体がいちばん合えば、知らせを足さない', stay.type === 'character' && facts([stay.character, stay.notes]) === facts([plain.character, [...plain.notes, HIDDEN]]) && stay.ranks?.length === 9);
  const vague = (await ask({ id: 24, type: 'build', source: boxes, template: of('beast-side'), options: GUESS, pick: { templates: [of('quad-sd')], mode: 'auto' } })).log.at(-1)!;
  check('今の素体が一覧に無くても、比べてから決める（比べる相手が無ければ、今のまま）', vague.type === 'character' && vague.character.templateId === 'beast-side' && vague.ranks?.map((r) => r.id).join() === 'beast-side', vague.type === 'character' ? show(vague.ranks ?? []) : vague.type);
  const broken = (await ask({ id: 25, type: 'build', source: messy, template: q, options: GUESS, pick: {} as never })).log.at(-1)!;
  check('中身の無い pick でも、今の素体で組める', broken.type === 'character' && facts(broken.character) === facts(plain.character));
  const blank = (await ask({ id: 26, type: 'build', source: source(512, 512, []), template: q, options: GUESS, pick: { templates, mode: 'auto' } })).log;
  check('絵が無い時は、探さずに empty', blank.at(-1)!.type === 'error' && (blank.at(-1) as { code: string }).code === 'empty' && !blank.some((r) => r.type === 'progress' && r.label.includes('探して')));

  let seen = 0;
  const stop = (await ask({ id: 30, type: 'build', source: messy, template: front, options: GUESS, pick: { templates, mode: 'auto' } }, { onPost: (r, cancel) => { if (r.type === 'progress' && r.label === '合う素体を探しています' && ++seen === 3) setTimeout(cancel, 0); } })).log, last = stop.at(-1)!;
  check('中止は、素体を 1 つ比べるごとに効く', last.type === 'error' && last.code === 'cancelled' && seen <= 4 && !stop.some((r) => r.type === 'character'), `${seen} 種まで・${last.type === 'error' ? last.code : last.type}`);
}

console.log('--- 速さ ---');
{
  // 4,988×5,044・33 枚（半分は名前なし）。しっぽとマズルと人の腕の名前が在るので、四足も入れて 11 種ぜんぶと比べる
  const t = of('quarter-sd'), W = 4988, H = 5044, k = H / t.height, big = doll(t, { k, W, H });
  big.layers.forEach((l, i) => { if (i % 2) l.name = `レイヤー ${i + 1}`; });
  big.layers.unshift(raw('しっぽ', round(900, 3900, 300, 90)), raw('マズル', round(2900, 2300, 120, 80)));
  while (big.layers.length < 33) big.layers.unshift(raw(`レイヤー ${100 + big.layers.length}`, round(400 + big.layers.length * 120, 4700, 50, 40)));
  let ms = Infinity, r: TemplateRank[] = [];
  for (let i = 0; i < 5; i++) { const t0 = performance.now(); r = rankTemplates(big, T, GUESS); ms = Math.min(ms, performance.now() - t0); } // ほかの仕事に邪魔されても落ちないように、5 回のうち一番速い物で見る
  const px = big.layers.reduce((n, l) => n + l.image.width * l.image.height, 0) / 1e6;
  check('33 枚・4,988×5,044 の絵を、11 種ぜんぶと比べて 1.5 秒以内', ms <= 1500 && r.length === 11 && r[0].id === t.id && big.layers.length === 33, `${ms.toFixed(0)} ms・${px.toFixed(0)} 百万画素・${show(r)}`);
}

console.log(`\n合計: ${passes} PASS / ${failures} FAIL`);
if (failures > 0) process.exit(1);
