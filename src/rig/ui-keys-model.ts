// 手描きのコマ（中割り）の純粋な部分（DOM を読まない。Node で試験する）。docs/assetmaker/top3-contract.md §3。
// キーのコマ（PNG 数枚）→ AI サーバの /api/interpolate で中割り（格子に並べた 1 枚が返る）→ 切り分け → GIF・APNG・連番・MP4・WebM。
import type { RGBAImage } from '../core/types.ts';
import { zipStore } from '../util/zip.ts';
import { assembleApng } from './export/apng.ts';
import { encodeGif } from './export/gif.ts';
import { safeName } from './export/names.ts';
import type { VideoFactory } from './export/video.ts';
import type { PngCodec, RigExportFile } from './types.ts';

export const KEYS_MIN = 2;
export const KEYS_MAX = 24;
export const KEY_MAX_SIDE = 2048;
/** あいだに作る枚数の選択肢（0 = 中割りなし・キーだけで動かす）。サーバは 1〜7。 */
export const BETWEEN_CHOICES: readonly number[] = [0, 1, 2, 3, 5, 7];
export const KEY_FPS_CHOICES: readonly number[] = [8, 12, 15, 24, 30];
export type KeyExportKind = 'gif' | 'apng' | 'frames' | 'toonz' | 'mp4' | 'webm';
export const KEY_KINDS: readonly { kind: KeyExportKind; name: string }[] = [
  { kind: 'gif', name: 'GIF' }, { kind: 'apng', name: 'APNG' }, { kind: 'frames', name: '連番 PNG' }, { kind: 'toonz', name: '連番（OpenToonz）' }, { kind: 'mp4', name: 'MP4' }, { kind: 'webm', name: 'WebM' },
];
export const MAX_OUT = 120;

/** ファイル名の自然な並び（key2 < key10）。 */
export function naturalSort<T extends { name: string }>(files: readonly T[]): T[] {
  const coll = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
  return [...files].sort((a, b) => coll.compare(a.name, b.name));
}

/** キーのコマを使えるか（使えなければ理由の文）。 */
export function checkKeys(imgs: readonly RGBAImage[]): string | null {
  if (imgs.length < KEYS_MIN) return `キーのコマを ${KEYS_MIN} 枚以上選んでください`;
  if (imgs.length > KEYS_MAX) return `キーのコマは ${KEYS_MAX} 枚までです`;
  const { width: w, height: h } = imgs[0];
  if (imgs.some((im) => im.width !== w || im.height !== h)) return 'キーのコマはどれも同じ大きさにしてください';
  if (Math.max(w, h) > KEY_MAX_SIDE) return `コマの長辺は ${KEY_MAX_SIDE} px までです（${w}×${h}）`;
  return null;
}

/** できるコマの数（キー n 枚・あいだに b 枚）。 */
export const outCount = (n: number, between: number): number => (n - 1) * (between + 1) + 1;

/** 格子に並べた 1 枚（コマ k は列 k % cols・行 floor(k / cols)）を、w × h のコマ n 枚に切る。 */
export function splitGrid(sheet: RGBAImage, n: number, w: number, h: number, cols: number): RGBAImage[] {
  const c = Math.max(1, Math.min(n, Math.floor(cols)));
  const rows = Math.ceil(n / c);
  if (sheet.width !== w * c || sheet.height !== h * rows) {
    throw new RangeError(`中割りの結果の大きさが想定と違います（${sheet.width}×${sheet.height}・期待 ${w * c}×${h * rows}）`);
  }
  const out: RGBAImage[] = [];
  for (let k = 0; k < n; k++) {
    const ox = (k % c) * w, oy = Math.floor(k / c) * h;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) data.set(sheet.data.subarray(((oy + y) * sheet.width + ox) * 4, ((oy + y) * sheet.width + ox + w) * 4), y * w * 4);
    out.push({ data, width: w, height: h });
  }
  return out;
}

/** 透明な所があるか（MP4 では背景色に重ねる・WebM は透明のまま試す）。 */
export const hasTransparency = (imgs: readonly RGBAImage[]): boolean => imgs.some((im) => {
  for (let i = 3; i < im.data.length; i += 4) if (im.data[i] < 255) return true;
  return false;
});

/** 書き出す。ファイルが複数（連番）なら ZIP 1 つにまとめる。notes = 知らせ（透明を塗った など）。 */
export async function exportKeyFrames(frames: readonly RGBAImage[], o: {
  kind: KeyExportKind; fps: number; loop: boolean; name: string; png: PngCodec; video?: VideoFactory; background?: [number, number, number];
}): Promise<{ files: RigExportFile[]; notes: string[] }> {
  if (frames.length === 0) throw new RangeError('コマがありません');
  const base = safeName(o.name || 'keys');
  const delayMs = 1000 / o.fps;
  const notes: string[] = [];
  if (o.kind === 'gif') return { files: [{ name: `${base}.gif`, data: encodeGif(frames, { delayMs, loop: o.loop }) }], notes };
  if (o.kind === 'apng') {
    const pngs: Uint8Array[] = [];
    for (const f of frames) pngs.push(await o.png.encode(f));
    return { files: [{ name: `${base}_apng.png`, data: assembleApng(pngs, { delayMs, loop: o.loop }) }], notes };
  }
  if (o.kind === 'frames' || o.kind === 'toonz') {
    // toonz: 名前.0001.png（OpenToonz・Tahoma2D が 1 つの連番として読む）
    const sep = o.kind === 'toonz' ? '.' : '_';
    const files: RigExportFile[] = [];
    let k = 0;
    for (const f of frames) files.push({ name: `${base}/${base}${sep}${String(++k).padStart(4, '0')}.png`, data: await o.png.encode(f) });
    return { files: [{ name: `${base}-frames.zip`, data: zipStore(files) }], notes };
  }
  if (!o.video) throw new Error('この環境では動画を作れません');
  const alpha = hasTransparency(frames);
  const sink = await o.video({ format: o.kind, fps: o.fps, width: frames[0].width, height: frames[0].height, alpha, background: o.background ?? [255, 255, 255] });
  try {
    for (const f of frames) await sink.add(f);
    const v = await sink.finish();
    notes.push(...v.notes);
    if (o.kind === 'mp4' && alpha) notes.push('MP4 は透明を使えないので、背景を白で塗りました');
    return { files: [{ name: `${base}.${o.kind}`, data: v.data }], notes };
  } catch (e) {
    sink.close();
    throw e;
  }
}

/** joinSegments がつないだ後のコマの数（キー keys 枚・1 組 perPair コマ）。 */
export const joinedCount = (keys: number, perPair: number, includesEnds: boolean): number =>
  (keys - 1) * perPair + (includesEnds ? -(keys - 2) : keys);

/**
 * ComfyUI の中割り（キー 2 枚ずつ）の結果をつなぐ（more-contract.md §4）。
 * includesEnds = 出力の最初と最後がキーそのもの: 2 組目からは最初の 1 枚（前の組の最後と同じキー）を落とす。
 * false = 出力はあいだだけ: キー・あいだ・キー…の順に挟む（大きさがキーと違えば挟めないので断る）。
 */
export function joinSegments(keys: readonly RGBAImage[], segs: readonly (readonly RGBAImage[])[], includesEnds: boolean): RGBAImage[] {
  if (segs.length !== keys.length - 1) throw new Error('組の数が合いません');
  const out: RGBAImage[] = [];
  if (includesEnds) {
    segs.forEach((s, i) => { out.push(...(i === 0 ? s : s.slice(1))); });
  } else {
    const w = keys[0].width, h = keys[0].height;
    if (segs.some((s) => s.some((f) => f.width !== w || f.height !== h))) {
      throw new Error('ComfyUI の出力の大きさがキーと違うので、キーを挟めません（ワークフローの includes_ends を true にするか、大きさをそろえてください）');
    }
    segs.forEach((s, i) => { out.push(keys[i], ...s); });
    out.push(keys[keys.length - 1]);
  }
  const w = out[0]?.width, h = out[0]?.height;
  if (out.some((f) => f.width !== w || f.height !== h)) throw new Error('ComfyUI の出力の大きさがそろっていません');
  return out;
}
