// スプライトシート: 並べ方・貼り付け・JSON。
import type { RGBAImage } from '../../core/types.ts';
import type { Vec2 } from '../types.ts';

/** 正方形に近い並び。枠（maxSide）に入らなければ null。 */
export function layoutSheet(count: number, cellW: number, cellH: number, maxSide: number): { cols: number; rows: number; w: number; h: number } | null {
  if (!(count >= 1) || !(cellW >= 1) || !(cellH >= 1) || !(maxSide >= 1)) return null;
  let best: { cols: number; rows: number; w: number; h: number } | null = null;
  let bestScore = Infinity;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const w = cols * cellW, h = rows * cellH;
    if (w > maxSide || h > maxSide) continue;
    const score = Math.abs(w - h) * 1e6 + w * h;
    if (score < bestScore) { bestScore = score; best = { cols, rows, w, h }; }
  }
  return best;
}

/** コマを cols 列で左上から右へ・下へ並べた 1 枚にする。 */
export function packSheet(frames: readonly RGBAImage[], cellW: number, cellH: number, cols: number): RGBAImage {
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const w = cols * cellW, h = rows * cellH;
  const data = new Uint8ClampedArray(w * h * 4);
  frames.forEach((f, i) => {
    if (f.width !== cellW || f.height !== cellH) throw new Error('シート: コマの大きさが揃っていません');
    const ox = (i % cols) * cellW, oy = Math.floor(i / cols) * cellH;
    for (let y = 0; y < cellH; y++) data.set(f.data.subarray(y * cellW * 4, (y + 1) * cellW * 4), ((oy + y) * w + ox) * 4);
  });
  return { data, width: w, height: h };
}

export interface SheetTag { name: string; from: number; to: number; loop: boolean }

/** シートの JSON（Aseprite 形式の frames 配列 + meta）。from / to は 0 始まりで両端を含む。 */
export function sheetJson(o: {
  image: string; w: number; h: number; cellW: number; cellH: number; cols: number; count: number; fps: number;
  tags: SheetTag[]; names: string[]; origin: Vec2; character: string; skin: string | null; scale: number;
}): string {
  const duration = Math.round(1000 / o.fps);
  const frames = [];
  for (let i = 0; i < o.count; i++) {
    frames.push({
      filename: o.names[i] ?? String(i),
      frame: { x: (i % o.cols) * o.cellW, y: Math.floor(i / o.cols) * o.cellH, w: o.cellW, h: o.cellH },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: o.cellW, h: o.cellH },
      sourceSize: { w: o.cellW, h: o.cellH },
      duration,
    });
  }
  const loops: Record<string, boolean> = {};
  for (const t of o.tags) loops[t.name] = t.loop;
  return JSON.stringify({
    frames,
    meta: {
      app: 'AssetMaker',
      image: o.image,
      format: 'RGBA8888',
      size: { w: o.w, h: o.h },
      scale: o.scale,
      frameTags: o.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: 'forward' })),
      assetmaker: { fps: o.fps, cell: { w: o.cellW, h: o.cellH }, origin: { x: o.origin.x, y: o.origin.y }, loops, character: o.character, skin: o.skin },
    },
  }, null, 2);
}
