// 絵を 1 枚（入らなければ数枚）のページに詰める（MaxRects・回転なし）。純粋な計算だけ。画素は触らない。
// 同じ入力なら必ず同じ結果（ゲームの差分を小さくするため）。

export interface AtlasRect { w: number; h: number }
export interface AtlasPlace { page: number; x: number; y: number }
export interface AtlasLayout { places: AtlasPlace[]; pages: { w: number; h: number }[] }

interface Free { x: number; y: number; w: number; h: number }

const contains = (a: Free, b: Free): boolean => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;

/** order の順に、幅 W・高さ H の 1 ページへ入るだけ入れる。入った物の位置（index → 位置）を返す。 */
function fill(rects: readonly AtlasRect[], order: readonly number[], W: number, H: number, pad: number): { at: Map<number, { x: number; y: number }>; w: number; h: number } {
  // 右と下の端の余白は要らないので、枠を pad だけ広げて、各絵を pad つきの大きさで置く
  let free: Free[] = [{ x: 0, y: 0, w: W + pad, h: H + pad }];
  const at = new Map<number, { x: number; y: number }>();
  let mw = 0, mh = 0;
  for (const i of order) {
    const w = rects[i].w + pad, h = rects[i].h + pad;
    let best: Free | null = null;
    let s1 = Infinity, s2 = Infinity;
    for (const f of free) {
      if (f.w < w || f.h < h) continue;
      // 下へ伸びない所を先に・次に左から（下の空きを大きく残して、ページの高さを切り詰める）
      const a = f.y + h, b = f.x;
      if (a < s1 || (a === s1 && b < s2)) { best = f; s1 = a; s2 = b; }
    }
    if (!best) continue;
    const u: Free = { x: best.x, y: best.y, w, h };
    at.set(i, { x: u.x, y: u.y });
    mw = Math.max(mw, u.x + rects[i].w);
    mh = Math.max(mh, u.y + rects[i].h);
    const next: Free[] = [];
    for (const f of free) {
      if (u.x >= f.x + f.w || u.x + u.w <= f.x || u.y >= f.y + f.h || u.y + u.h <= f.y) { next.push(f); continue; }
      if (u.x > f.x) next.push({ x: f.x, y: f.y, w: u.x - f.x, h: f.h });
      if (u.x + u.w < f.x + f.w) next.push({ x: u.x + u.w, y: f.y, w: f.x + f.w - u.x - u.w, h: f.h });
      if (u.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: u.y - f.y });
      if (u.y + u.h < f.y + f.h) next.push({ x: f.x, y: u.y + u.h, w: f.w, h: f.y + f.h - u.y - u.h });
    }
    free = next.filter((a, k) => !next.some((b, j) => j !== k && contains(b, a) && !(contains(a, b) && j > k)));
  }
  return { at, w: mw, h: mh };
}

/**
 * 全部の絵を置く。1 辺は maxSide まで・絵と絵の間は pad 画素。1 枚に入らなければページを増やす。
 * maxSide より大きい絵があれば null。
 */
export function packAtlas(rects: readonly AtlasRect[], maxSide: number, pad = 2): AtlasLayout | null {
  if (rects.some((r) => !(r.w >= 1) || !(r.h >= 1) || r.w > maxSide || r.h > maxSide)) return null;
  const places: AtlasPlace[] = rects.map(() => ({ page: 0, x: 0, y: 0 }));
  const pages: { w: number; h: number }[] = [];
  let rest = rects.map((_, i) => i).sort((a, b) => rects[b].h - rects[a].h || rects[b].w - rects[a].w || a - b);
  while (rest.length > 0) {
    const area = rest.reduce((n, i) => n + (rects[i].w + pad) * (rects[i].h + pad), 0);
    const widest = rest.reduce((n, i) => Math.max(n, rects[i].w), 0);
    let best: ReturnType<typeof fill> | null = null;
    let score = Infinity;
    if (area <= maxSide * maxSide) {
      // 正方形に近い幅を何通りか試して、全部入る中で一番小さい物
      for (const k of rest.length > 300 ? [1.05, 1.25] : [0.8, 0.9, 1, 1.1, 1.25, 1.45, 1.7]) {
        const w = Math.min(maxSide, Math.max(widest, Math.ceil(Math.sqrt(area) * k)));
        const r = fill(rects, rest, w, maxSide, pad);
        if (r.at.size !== rest.length) continue;
        const sc = r.w * r.h * (1 + 0.15 * Math.abs(Math.log2(r.w / r.h)));
        if (sc < score) { score = sc; best = r; }
      }
    }
    best ??= fill(rects, rest, maxSide, maxSide, pad);
    const page = pages.length;
    for (const [i, p] of best.at) places[i] = { page, x: p.x, y: p.y };
    pages.push({ w: best.w, h: best.h });
    const put = best.at;
    rest = rest.filter((i) => !put.has(i));
  }
  return { places, pages };
}
