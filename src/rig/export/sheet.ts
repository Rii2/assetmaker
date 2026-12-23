// スプライトシート: 並べ方・貼り付け・JSON。
import type { RGBAImage } from '../../core/types.ts';
import type { Vec2 } from '../types.ts';
import type { TrimFrame } from './trim.ts';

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

/** シートの JSON（Aseprite 形式の frames 配列 + meta）。meta.scale は Aseprite と同じ意味で常に "1"（書き出しの倍率は meta.assetmaker.scale）。from / to は 0 始まりで両端を含む。 */
export function sheetJson(o: {
  image: string; w: number; h: number; cellW: number; cellH: number; cols: number; count: number; fps: number;
  tags: SheetTag[]; names: string[]; origin: Vec2; character: string; skin: string | null; scale: number;
  /** 詰めたシート: コマごとのシートの中の場所と、切る前のコマの中の場所。省略 = マス目のまま。 */
  trimmed?: readonly TrimFrame[];
  /** 合図（あるときだけ meta.events に入れる）。frame は anim（frameTags の名前）の中の番号。 */
  events?: readonly { anim: string; t: number; frame: number; name: string }[];
}): string {
  // 1 コマの時間（ミリ秒・整数）。丸めた誤差を次のコマへ送る（アニメーションごとに 0 から数える）
  const local = new Array<number>(o.count);
  for (let i = 0; i < o.count; i++) local[i] = i;
  for (const t of o.tags) for (let i = Math.max(0, t.from); i <= t.to && i < o.count; i++) local[i] = i - t.from;
  const per = 1000 / o.fps;
  const frames = [];
  for (let i = 0; i < o.count; i++) {
    const cut = o.trimmed?.[i];
    frames.push({
      filename: o.names[i] ?? String(i),
      frame: cut ? { ...cut.frame } : { x: (i % o.cols) * o.cellW, y: Math.floor(i / o.cols) * o.cellH, w: o.cellW, h: o.cellH },
      rotated: false,
      trimmed: !!cut,
      spriteSourceSize: cut ? { ...cut.source } : { x: 0, y: 0, w: o.cellW, h: o.cellH },
      sourceSize: { w: o.cellW, h: o.cellH },
      duration: Math.floor((local[i] + 1) * per + 1e-9) - Math.floor(local[i] * per + 1e-9),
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
      scale: '1',
      frameTags: o.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: 'forward' })),
      ...(o.events?.length ? { events: o.events } : {}),
      assetmaker: { fps: o.fps, cell: { w: o.cellW, h: o.cellH }, origin: { x: o.origin.x, y: o.origin.y }, loops, character: o.character, skin: o.skin, scale: o.scale },
    },
  }, null, 2);
}
