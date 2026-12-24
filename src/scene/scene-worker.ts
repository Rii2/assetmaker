// 11 動画の worker: 書き出し・保存・開く。描画も混合もプレビューと同じ関数を使う。
import { browserPng } from '../rig/png-browser.ts';
import { webCodecsAv } from './export/encode.ts';
import { runSceneExport } from './export/run.ts';
import { packScene, unpackScene } from './package.ts';
import { ScenePainter } from './paint.ts';
import type { SceneReply, SceneRequest } from './protocol.ts';
import { SceneError } from './types.ts';
import type { SceneProject } from './types.ts';

const scope = self as unknown as { postMessage(m: SceneReply, transfer?: Transferable[]): void; addEventListener(t: 'message', cb: (e: MessageEvent<SceneRequest>) => void): void };
const running = new Map<number, AbortController>();

function canvas(w: number, h: number, alpha: boolean): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { alpha });
  if (!ctx) throw new SceneError('internal', '描く場所を用意できませんでした');
  return { canvas: c, ctx };
}
async function bitmaps(p: SceneProject, bad: string[]): Promise<Map<string, ImageBitmap>> {
  const out = new Map<string, ImageBitmap>();
  const used = new Set<string>();
  for (const c of p.cuts) { if (c.bg.kind === 'image' && c.bg.imageId) used.add(c.bg.imageId); for (const i of c.items) if (i.kind === 'image') used.add(i.imageId); }
  for (const a of p.images) if (used.has(a.id) && a.normalId) used.add(a.normalId);
  for (const a of p.images) if (used.has(a.id)) {
    try { out.set(a.id, await createImageBitmap(new Blob([a.bytes as BlobPart], { type: a.mime }))); } catch { bad.push(a.name); } // 読めない絵は画面と同じく描かない
  }
  return out;
}
/** 読んだ作品の大きなバッファ（コピーせずに渡す）。 */
function buffers(p: SceneProject): Transferable[] {
  const s = new Set<ArrayBuffer>();
  const add = (v: ArrayBufferView): void => { if (v.buffer instanceof ArrayBuffer && v.buffer.byteLength > 0) s.add(v.buffer); };
  for (const a of p.images) add(a.bytes);
  for (const a of p.sounds) add(a.bytes);
  for (const m of p.cast) { for (const sl of Object.values(m.character.slots)) for (const v of sl.variants) add(v.image.data); for (const v of m.character.loose) add(v.image.data); }
  return [...s];
}

async function handle(req: Exclude<SceneRequest, { type: 'cancel' }>, signal: AbortSignal): Promise<void> {
  const { id } = req;
  let last = -Infinity;
  const progress = (done: number, total: number, label: string): void => {
    const t = performance.now();
    if (done < total && t - last < 60) return;
    last = t;
    scope.postMessage({ id, type: 'progress', done, total, label });
  };
  if (req.type === 'pack') {
    let notes: string[] = [];
    const data = await packScene(req.project, browserPng, (d, t) => progress(d, t, '保存しています'), (n) => { notes = n; });
    if (signal.aborted) throw new SceneError('cancelled', '中止しました');
    scope.postMessage({ id, type: 'file', name: '', mime: 'application/octet-stream', data, notes }, [data.buffer as ArrayBuffer]);
    return;
  }
  if (req.type === 'unpack') {
    const r = await unpackScene(req.bytes, browserPng, (d, t) => progress(d, t, '開いています'));
    if (signal.aborted) throw new SceneError('cancelled', '中止しました');
    scope.postMessage({ id, type: 'project', project: r.project, notes: r.notes }, buffers(r.project));
    return;
  }
  const bad: string[] = [];
  const maps = req.job.kind === 'wav' || req.job.kind === 'srt' ? new Map<string, ImageBitmap>() : await bitmaps(req.project, bad);
  const pcm = new Map(req.pcm);
  const painter = new ScenePainter({
    createCanvas: (w, h) => { const c = canvas(w, h, true); return { ctx: c.ctx, source: c.canvas }; },
    image: (a) => maps.get(a.id) ?? null,
  });
  try {
    const r = await runSceneExport(req.project, req.job, {
      painter, pcm: (k) => pcm.get(k) ?? null, createCanvas: canvas, av: webCodecsAv,
      png: async (c) => new Uint8Array(await (await c.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()),
    }, { signal, onProgress: progress });
    if (bad.length) r.notes.push(`読めない絵 ${bad.length} 枚は入っていません（${bad.slice(0, 3).join('・')}）`);
    scope.postMessage({ id, type: 'file', ...r }, [r.data.buffer as ArrayBuffer]);
  } finally {
    painter.dispose();
    for (const b of maps.values()) b.close();
  }
}

scope.addEventListener('message', (e) => {
  const req = e.data;
  if (req.type === 'cancel') { running.get(req.target)?.abort(); return; }
  const ctl = new AbortController();
  running.set(req.id, ctl);
  handle(req, ctl.signal).catch((err: unknown) => {
    if (!(err instanceof SceneError)) console.error('[scene-worker]', err);
    scope.postMessage({ id: req.id, type: 'error', code: err instanceof SceneError ? err.code : 'internal', message: err instanceof Error ? err.message : String(err) });
  }).finally(() => running.delete(req.id));
});
