// カットの照明: 既定と型（ひと押しの照明）・編集・時刻 → 計算できる形。DOM なし。描き方は src/light/。
import { sampleKeys } from '../rig/anim.ts';
import { applyMat } from '../rig/math.ts';
import type { Key } from '../rig/types.ts';
import type { FrameLight, FrameLighting, Relief } from '../light/types.ts';
import { cleanRelief } from '../light/types.ts';
import { clamp, cleanText, cutOf, editCut, snapSec } from './edit.ts';
import type { Added } from './edit.ts';
import { rand } from './effects.ts';
import { SCENE_MAX_KEYS, SCENE_MAX_LIGHTS } from './types.ts';
import type { Cut, Ease, LightKey, LightKind, Lighting, SceneLight, SceneProject } from './types.ts';
import { viewMat } from './view.ts';
import type { CutView, Frame } from './view.ts';

export const LIGHT_KINDS: readonly { id: LightKind; name: string; tip: string }[] = [
  { id: 'point', name: '電球', tip: '置いた所からまわりへ広がる光。近いほど明るくなります' },
  { id: 'sun', name: '遠くの光', tip: '太陽や月のように、どこにも同じ向きで当たる光。中央から離すほど横から当たります' },
  { id: 'spot', name: 'スポット', tip: '舞台の照明のように、決めた向きへ円すいに広がる光' },
];
export const lightKindName = (k: LightKind): string => LIGHT_KINDS.find((x) => x.id === k)!.name;

export const LIGHTING_DEFAULT: Lighting = { on: true, ambient: '#ffffff', level: 0.55, look: 'soft', gloss: 0.1, lights: [] };
const LIGHT: Omit<SceneLight, 'id' | 'name' | 'kind' | 'keys'> = { color: '#ffffff', depth: -0.25, radius: 1, angle: 90, cone: 50, flicker: 0, glow: 0, off: false, seed: 1 };
/** 種類ごとの、足したときの形。 */
const FIRST: Record<LightKind, { o: Partial<SceneLight>; key: Omit<LightKey, 't'> }> = {
  point: { o: { color: '#fff1dc', depth: -0.25, radius: 0.9 }, key: { x: 0.25, y: 0.3, level: 0.9 } },
  sun: { o: { color: '#fff6e6', depth: -0.45 }, key: { x: 0.15, y: 0.15, level: 0.7 } },
  spot: { o: { color: '#fff4da', depth: -0.2, radius: 1.5, angle: 90, cone: 46 }, key: { x: 0.5, y: -0.05, level: 1.1 } },
};

// ---- ひと押しの照明 --------------------------------------------------------------------------

type Seed = { kind: LightKind; name: string; o?: Partial<SceneLight>; key: Partial<Omit<LightKey, 't'>> };
export interface LightingLook { id: string; name: string; tip: string; base: Partial<Omit<Lighting, 'lights' | 'on'>>; lights: readonly Seed[] }
export const LIGHTING_LOOKS: readonly LightingLook[] = [
  { id: 'day', name: '昼', tip: '斜め上からの、やわらかい日差し', base: { ambient: '#f3f6ff', level: 0.68 }, lights: [{ kind: 'sun', name: '日差し', o: { color: '#fff5e0' }, key: { x: 0.1, y: 0.05, level: 0.55 } }] },
  { id: 'dusk', name: '夕方', tip: '横からのオレンジの光と、紫の影', base: { ambient: '#a99ad6', level: 0.6 }, lights: [{ kind: 'sun', name: '夕日', o: { color: '#ff9a4d', depth: -0.2 }, key: { x: 0.95, y: 0.35, level: 0.95 } }, { kind: 'sun', name: '夕日の縁', o: { color: '#ffc27a', depth: 0.3 }, key: { x: 1.0, y: 0.25, level: 0.5 } }] },
  { id: 'night', name: '月夜', tip: '青く暗い夜。月の光が輪郭に出ます', base: { ambient: '#6f86c9', level: 0.42 }, lights: [{ kind: 'sun', name: '月', o: { color: '#cfe0ff', depth: 0.3 }, key: { x: 0.2, y: 0.05, level: 0.8 } }, { kind: 'sun', name: '月明かり', o: { color: '#8fb0ff', depth: -0.4 }, key: { x: 0.25, y: 0.1, level: 0.3 } }] },
  { id: 'back', name: '逆光', tip: '後ろからの光で、輪郭が光ります', base: { ambient: '#cdd2e6', level: 0.5 }, lights: [{ kind: 'point', name: '後ろの光', o: { color: '#fff3d6', depth: 0.22, radius: 1.3, glow: 0.35 }, key: { x: 0.5, y: 0.3, level: 1.2 } }] },
  { id: 'stage', name: '舞台', tip: '暗い中に、上からのスポットライト', base: { ambient: '#7a7fa8', level: 0.32 }, lights: [{ kind: 'spot', name: 'スポット', o: { color: '#fff2d2', depth: -0.32, radius: 1.7, cone: 44, glow: 0.25 }, key: { x: 0.5, y: -0.08, level: 1.35 } }] },
  { id: 'neon', name: 'ネオン', tip: '左右から、桃色と水色の光', base: { ambient: '#7a6fae', level: 0.45 }, lights: [
    { kind: 'point', name: '桃色', o: { color: '#ff3d9a', depth: -0.12, radius: 1.1, flicker: 0.12 }, key: { x: 0, y: 0.45, level: 0.85 } }, { kind: 'point', name: '水色', o: { color: '#28d8ff', depth: -0.12, radius: 1.1 }, key: { x: 1, y: 0.4, level: 0.8 } },
    { kind: 'sun', name: '桃色の縁', o: { color: '#ff3d9a', depth: 0.12 }, key: { x: 0, y: 0.35, level: 1.1 } }, { kind: 'sun', name: '水色の縁', o: { color: '#28d8ff', depth: 0.12 }, key: { x: 1, y: 0.35, level: 1.1 } }] },
  { id: 'fire', name: 'たき火', tip: '下からの、ゆれる暖かい光', base: { ambient: '#5a5f8c', level: 0.38 }, lights: [{ kind: 'point', name: 'たき火', o: { color: '#ff8a3a', depth: -0.15, radius: 1, flicker: 0.45, glow: 0.3 }, key: { x: 0.5, y: 0.95, level: 1.3 } }] },
  { id: 'toon', name: 'アニメ塗り', tip: '影の境目がはっきりした、セル画のような陰', base: { ambient: '#b3a8dc', level: 0.72, look: 'toon', gloss: 0 }, lights: [{ kind: 'sun', name: '日差し', o: { color: '#fff6e8', depth: -0.3 }, key: { x: 0.12, y: 0.05, level: 0.36 } }] },
];

// ---- 編集 ----------------------------------------------------------------------------------

const EPS = 1e-4;
const color = (v: string | undefined, d: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
export const limLightKey = (k: LightKey): LightKey => ({ ...k, x: clamp(k.x, -1, 2), y: clamp(k.y, -1, 2), level: clamp(k.level, 0, 4) });
export const limLight = (l: SceneLight): SceneLight => ({
  ...l, name: cleanText(l.name).replace(/\n/g, ' ').trim() || lightKindName(l.kind), color: color(l.color, '#ffffff'), depth: clamp(l.depth, -0.5, 1), radius: clamp(l.radius, 0.05, 4), angle: ((l.angle % 360) + 360) % 360, cone: clamp(l.cone, 5, 170),
  flicker: clamp(l.flicker, 0, 1), glow: clamp(l.glow, 0, 1),
});
const limLighting = (l: Lighting): Lighting => ({ ...l, ambient: color(l.ambient, '#ffffff'), level: clamp(l.level, 0, 2), gloss: clamp(l.gloss, 0, 1) });
const same = <T extends object>(a: T, b: T): T => ((Object.keys(b) as (keyof T)[]).every((k) => Object.is(a[k], b[k])) ? a : b);

/** 照明の全体（明るさ・陰の付き方など）を直す。まだ無いカットには作る。 */
export function setLighting(p: SceneProject, cutId: string, patch: Partial<Omit<Lighting, 'lights'>>): SceneProject {
  return editCut(p, cutId, (c) => { const cur = c.lighting ?? LIGHTING_DEFAULT; const n = same(cur, limLighting({ ...cur, ...patch })); return n === c.lighting ? c : { ...c, lighting: n }; });
}
/** 照明を外す（照明を使う前の見え方に戻る）。 */
export const clearLighting = (p: SceneProject, cutId: string): SceneProject => editCut(p, cutId, (c) => { if (!c.lighting) return c; const { lighting: _l, ...rest } = c; return rest; });

const take = (p: SceneProject): { id: string; p: SceneProject } => ({ id: `g${p.nextId}`, p: { ...p, nextId: p.nextId + 1 } });
export function addLight(p: SceneProject, cutId: string, kind: LightKind, o: Partial<Omit<SceneLight, 'id' | 'kind' | 'keys'>> = {}, at: Partial<Omit<LightKey, 't'>> = {}): Added {
  const c = cutOf(p, cutId); const have = c?.lighting?.lights ?? [];
  if (!c || have.length >= SCENE_MAX_LIGHTS) return { p, id: null };
  const a = take(p); const f = FIRST[kind]; let name = o.name ?? lightKindName(kind); const base = name;
  for (let n = 2; have.some((l) => l.name === name); n++) name = `${base} ${n}`;
  const l = limLight({ ...LIGHT, ...f.o, ...o, seed: p.nextId, id: a.id, kind, name, keys: [limLightKey({ ...f.key, ...at, t: 0 })] });
  return { p: editCut(a.p, cutId, (x) => { const cur = x.lighting ?? LIGHTING_DEFAULT; return { ...x, lighting: { ...cur, on: true, lights: [...cur.lights, l] } }; }), id: a.id };
}
/** ひと押しの照明（今ある光は入れ替わる）。 */
export function applyLook(p: SceneProject, cutId: string, id: string): SceneProject {
  const look = LIGHTING_LOOKS.find((x) => x.id === id);
  if (!look || !cutOf(p, cutId)) return p;
  let q = editCut(p, cutId, (c) => ({ ...c, lighting: { ...LIGHTING_DEFAULT, ...look.base, lights: [] } }));
  for (const s of look.lights) q = addLight(q, cutId, s.kind, { name: s.name, ...s.o }, s.key).p;
  return q;
}
export function editLight(p: SceneProject, cutId: string, id: string, f: (l: SceneLight) => SceneLight): SceneProject {
  return editCut(p, cutId, (c) => {
    if (!c.lighting) return c;
    let changed = false; const lights = c.lighting.lights.map((l) => { if (l.id !== id) return l; const n = f(l); if (n !== l) changed = true; return n; });
    return changed ? { ...c, lighting: { ...c.lighting, lights } } : c;
  });
}
export const setLight = (p: SceneProject, cutId: string, id: string, patch: Partial<Omit<SceneLight, 'id' | 'keys'>>): SceneProject => editLight(p, cutId, id, (l) => same(l, limLight({ ...l, ...patch })));
export const removeLight = (p: SceneProject, cutId: string, id: string): SceneProject => editCut(p, cutId, (c) => (c.lighting?.lights.some((l) => l.id === id) ? { ...c, lighting: { ...c.lighting, lights: c.lighting.lights.filter((l) => l.id !== id) } } : c));
/** 光の場所と明るさ（キーが 1 つで key = false なら、そのキーを直す。それ以外は時刻 t のキー）。 */
export function placeLight(p: SceneProject, cutId: string, id: string, t: number, patch: Partial<Omit<LightKey, 't'>>, key = false): SceneProject {
  const at = snapSec(Math.max(0, t), p.fps);
  return editLight(p, cutId, id, (l) => {
    if (l.keys.length === 1 && !key) return { ...l, keys: [limLightKey({ ...l.keys[0], ...patch })] };
    const i = l.keys.findIndex((k) => Math.abs(k.t - at) < EPS); const k = limLightKey({ ...(i >= 0 ? l.keys[i] : sampleLightKey(l.keys, at)), t: at, ...patch });
    if (i >= 0) return { ...l, keys: l.keys.map((x, n) => (n === i ? k : x)) };
    return l.keys.length >= SCENE_MAX_KEYS ? l : { ...l, keys: [...l.keys, k].sort((a, b) => a.t - b.t) };
  });
}
export const isLight = (c: Cut | null | undefined, id: string | null): boolean => id !== null && !!c?.lighting?.lights.some((l) => l.id === id);

/** 立体感の設定（null = 既定に戻す）。 */
export function setCastRelief(p: SceneProject, id: string, r: Relief | null): SceneProject {
  const m = p.cast.find((c) => c.id === id);
  if (!m || (!m.relief && !r)) return p;
  const { relief: _r, ...rest } = m; const v = r && cleanRelief(r);
  return { ...p, cast: p.cast.map((c) => (c === m ? { ...rest, ...(v ? { relief: v } : {}) } : c)) };
}
export function setImageRelief(p: SceneProject, id: string, r: Relief | null, normalId: string | null = null): SceneProject {
  const a = p.images.find((x) => x.id === id);
  if (!a) return p;
  const { relief: _r, normalId: _n, ...rest } = a; const v = r && cleanRelief(r); const nid = normalId && normalId !== id && p.images.some((x) => x.id === normalId) ? normalId : null;
  return { ...p, images: p.images.map((x) => (x === a ? { ...rest, ...(v ? { relief: v } : {}), ...(nid ? { normalId: nid } : {}) } : x)) };
}

// ---- 時刻 → 光 ------------------------------------------------------------------------------

const tracks = new WeakMap<object, Record<'x' | 'y' | 'level', Key[]>>();
export function sampleLightKey(keys: readonly LightKey[], t: number): { x: number; y: number; level: number; ease?: Ease } {
  if (keys.length === 1) { const k = keys[0]; return { x: k.x, y: k.y, level: k.level }; }
  let m = tracks.get(keys);
  if (!m) { const of = (q: 'x' | 'y' | 'level'): Key[] => keys.map((k) => ({ t: k.t, v: k[q], ease: k.ease })); m = { x: of('x'), y: of('y'), level: of('level') }; tracks.set(keys, m); }
  return { x: sampleKeys(m.x, t), y: sampleKeys(m.y, t), level: Math.max(0, sampleKeys(m.level, t)) };
}
/** ゆらぎの倍率（時刻だけで決まる）。 */
export function flickerAt(l: Pick<SceneLight, 'flicker' | 'seed' | 'from'>, t: number): number {
  if (!(l.flicker > 0)) return 1;
  const n = (f: number, s: number): number => { const u = (t + (l.from ?? 0) + 5) * f; const i = Math.floor(u); const w = u - i; const k = w * w * (3 - 2 * w); return rand(l.seed * 7 + s, i) * (1 - k) + rand(l.seed * 7 + s, i + 1) * k; };
  return 1 - l.flicker * (0.6 * n(9, 1) + 0.4 * n(23, 2));
}
const hex = (c: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number];

/** 画面での光の場所（枠の画素）。遠くの光は、枠の中央から見た方角の印として、カメラに関わらず同じ所に出す。 */
export function lightPoint(l: SceneLight, t: number, v: CutView, f: Frame): { x: number; y: number } {
  const k = sampleLightKey(l.keys, t); const q = { x: k.x * f.width, y: k.y * f.height };
  return l.kind === 'sun' ? q : applyMat(viewMat(v, l.depth, f), q);
}
/** このコマで計算する照明。照明の無い（切ってある）カットは null。 */
export function frameLighting(cut: Cut, t: number, v: CutView, f: Frame): FrameLighting | null {
  const g = cut.lighting;
  if (!g || !g.on) return null;
  const lights: FrameLight[] = []; const H = f.height; const roll = (v.rot * Math.PI) / 180; const co = Math.cos(roll); const si = Math.sin(roll);
  for (const l of g.lights) {
    const k = sampleLightKey(l.keys, t); const level = k.level * flickerAt(l, t);
    if (l.off || !(level > 0)) continue;
    const [r, gg, b] = hex(l.color); const q = lightPoint(l, t, v, f); const m = viewMat(v, l.depth, f); const zoom = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const ang = (l.angle * Math.PI) / 180 + roll; const dx = ((k.x - 0.5) * f.width) / H; const dy = k.y - 0.5; const half = ((l.cone / 2) * Math.PI) / 180;
    lights.push({
      kind: l.kind, x: q.x / H, y: q.y / H, depth: l.depth, radius: Math.max(0.01, l.radius * zoom), r: r * level, g: gg * level, b: b * level,
      dx: l.kind === 'sun' ? dx * co - dy * si : Math.cos(ang), dy: l.kind === 'sun' ? dx * si + dy * co : Math.sin(ang), cosOut: Math.cos(half), cosIn: Math.cos(half * 0.6),
    });
  }
  const [ar, ag, ab] = hex(g.ambient);
  return { ambient: [ar * g.level, ag * g.level, ab * g.level], lights, look: g.look, gloss: g.gloss };
}
