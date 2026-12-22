// 下塗りの中身: どの面にどの色を置くか。DOM なし。値は書き換えず、いつも新しい物を返す（元に戻すのは、前の値を持っておくだけ）。
// 色 1 つ（Paint）= PSD の 1 枚のレイヤー。同じ色で塗った面は同じ Paint になる。Paint 0 は「塗らない」。
import type { Labels, Region, Rgb, Segmentation } from './types.ts';

export interface Paint { id: number; rgb: Rgb; /** 空なら「面 3」のような番号の名前になる。 */ name: string; /** まだ人が触っていない（色分けのための仮の色）。 */ auto: boolean }
export interface FlatPlan {
  /** 面 i + 1 → Paint の id（0 = 塗らない）。 */
  readonly of: readonly number[];
  readonly paints: readonly Paint[];
}

const hue = (h: number, s: number, v: number): Rgb => { const f = (k: number): number => { const q = (k + h * 6) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(q, 4 - q, 1)))); }; return { r: f(5), g: f(3), b: f(1) }; };
const code = (c: Rgb): number => (c.r << 16) | (c.g << 8) | c.b;
/** 仮の色。となりどうしの番号で色みが離れ、線が見えるくらい明るい。 */
export const autoColor = (k: number): Rgb => hue((k * 0.61803398875 + 0.06) % 1, 0.24 + (k % 3) * 0.11, 0.98 - (Math.floor(k / 3) % 3) * 0.07);
export const toHex = (c: Rgb): string => `#${code(c).toString(16).padStart(6, '0')}`;
export function fromHex(s: string): Rgb | null { const m = /^#?([0-9a-f]{6})$/i.exec(s.trim()); if (!m) return null; const v = parseInt(m[1], 16); return { r: v >> 16, g: (v >> 8) & 255, b: v & 255 }; }

const nextId = (p: readonly Paint[]): number => p.reduce((m, x) => Math.max(m, x.id), 0) + 1;
/** まだ誰も使っていない仮の色。 */
function freshColor(used: Set<number>, from: number): Rgb { for (let k = from; ; k++) { const c = autoColor(k); if (!used.has(code(c))) { used.add(code(c)); return c; } if (k > from + 5000) return c; } }
/** どの面にも使われていない Paint を外す。 */
const tidy = (p: FlatPlan): FlatPlan => { const use = new Set(p.of); return { of: p.of, paints: p.paints.filter((x) => use.has(x.id)) }; };

/** 最初の色分け: 面ごとに別の色。四隅につながる面（背景）は塗らない。 */
export function firstPlan(regions: readonly Region[]): FlatPlan {
  const used = new Set<number>(); const paints: Paint[] = [];
  const of = regions.map((r, i) => { if (r.corner) return 0; paints.push({ id: i + 1, rgb: freshColor(used, i), name: '', auto: true }); return i + 1; });
  return { of, paints };
}

/** 面を Paint で塗る（0 = 塗らない）。 */
export function fill(p: FlatPlan, regions: Iterable<number>, paint: number): FlatPlan {
  const of = [...p.of]; let changed = false;
  for (const r of regions) if (r >= 1 && r <= of.length && of[r - 1] !== paint) { of[r - 1] = paint; changed = true; }
  if (!changed) return p;
  return tidy({ of, paints: p.paints.map((x) => (x.id === paint ? { ...x, auto: false } : x)) });
}
/** 塗っていない面に、新しい仮の色を付ける。 */
export function fillNew(p: FlatPlan, region: number): { plan: FlatPlan; paint: number } {
  const id = nextId(p.paints); const rgb = freshColor(new Set(p.paints.map((x) => code(x.rgb))), region - 1);
  const of = [...p.of]; of[region - 1] = id;
  return { plan: tidy({ of, paints: [...p.paints, { id, rgb, name: '', auto: true }] }), paint: id };
}
/** Paint の色を変える。もうある色と同じにしても、別の Paint のまま（まとめたいときは join）。 */
export const recolor = (p: FlatPlan, id: number, rgb: Rgb): FlatPlan => ({ of: p.of, paints: p.paints.map((x) => (x.id === id ? { ...x, rgb, auto: false } : x)) });
export const rename = (p: FlatPlan, id: number, name: string): FlatPlan => ({ of: p.of, paints: p.paints.map((x) => (x.id === id ? { ...x, name: name.trim().slice(0, 60), auto: false } : x)) });

/** 一覧と書き出しの並び: 名前の付いた色が先（付けた順のまま）、あとは塗った広さの順。 */
export interface PaintRow { paint: Paint; label: string; area: number; regions: number[] }
export function rows(p: FlatPlan, regions: readonly Region[]): PaintRow[] {
  const by = new Map<number, PaintRow>(p.paints.map((x) => [x.id, { paint: x, label: x.name, area: 0, regions: [] }]));
  p.of.forEach((id, i) => { const r = by.get(id); if (r) { r.area += regions[i].area; r.regions.push(i + 1); } });
  const out = [...by.values()].filter((r) => r.regions.length > 0).sort((a, b) => Number(a.paint.name === '') - Number(b.paint.name === '') || b.area - a.area || a.paint.id - b.paint.id);
  let k = 0; for (const r of out) if (!r.label) r.label = `面 ${++k}`;
  return out;
}

/**
 * 面分けをやり直した後へ、色を引き継ぐ。新しい面は、いちばん多く重なっていた前の面の色になる。
 * 人が触った色と「塗らない」はそのまま広げ、仮の色は、分かれた面のうちいちばん広い 1 つだけが継ぐ（分かれたことが見えるように）。
 */
export function carry(prev: { seg: Segmentation; plan: FlatPlan }, next: Segmentation): FlatPlan {
  const a: Labels = prev.seg.labels; const b = next.labels; const m = prev.seg.regions.length + 1;
  const hit = new Map<number, number>();
  for (let i = 0; i < b.length; i++) if (b[i] && a[i]) { const k = b[i] * m + a[i]; hit.set(k, (hit.get(k) ?? 0) + 1); }
  const best = new Int32Array(next.regions.length + 1); const len = new Float64Array(next.regions.length + 1);
  for (const [k, n] of hit) { const r = Math.floor(k / m); if (n > len[r]) { len[r] = n; best[r] = k % m; } }
  const paint = new Map(prev.plan.paints.map((x) => [x.id, x])); const used = new Set(prev.plan.paints.map((x) => code(x.rgb)));
  const added: Paint[] = []; const taken = new Set<number>(); let id = nextId(prev.plan.paints);
  // regions は広い順なので、先に来た方が仮の色を継ぐ
  const of = next.regions.map((r, i) => {
    const from = best[i + 1]; if (!from) { if (r.corner) return 0; }
    const was = from ? prev.plan.of[from - 1] : -1; const p = paint.get(was);
    if (was === 0 || (p && !p.auto)) return was;
    if (p && !taken.has(from)) { taken.add(from); return was; }
    added.push({ id, rgb: freshColor(used, i), name: '', auto: true }); return id++;
  });
  return tidy({ of, paints: [...prev.plan.paints, ...added] });
}
