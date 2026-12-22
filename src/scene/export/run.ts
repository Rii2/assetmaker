// 書き出しの本体。絵は ScenePainter.paintFrame、音は mixRange（どちらもプレビューと同じ物）。
// 符号化・PNG・canvas は受け取る（試験では偽物を渡せる）。
import { zipStore } from '../../util/zip.ts';
import { encodeWav, hasSound, mixPlan, mixRange } from '../mix.ts';
import type { PcmBank } from '../mix.ts';
import type { ScenePainter, Ctx2D } from '../paint.ts';
import { AUDIO_RATE, SceneError } from '../types.ts';
import type { SceneProject } from '../types.ts';
import type { AvFactory, AvSink } from './encode.ts';
import { MAX_FRAMES_ZIP, MAX_VIDEO_BYTES, buildSrt, exportName, exportRange, exportSize, guessBytes, videoBits } from './job.ts';
import type { SceneExportJob } from './job.ts';

export interface ExportCanvas { readonly canvas: OffscreenCanvas; readonly ctx: Ctx2D }
export interface SceneExportDeps {
  painter: ScenePainter;
  pcm: PcmBank;
  createCanvas(w: number, h: number, alpha: boolean): ExportCanvas;
  av: AvFactory;
  png(c: ExportCanvas): Promise<Uint8Array>;
}
export interface SceneExportHooks { onProgress?(done: number, total: number, label: string): void; signal?: AbortSignal }
export interface SceneExportResult { name: string; mime: string; data: Uint8Array; notes: string[] }

const cancelled = (): SceneError => new SceneError('cancelled', '中止しました');
/** 知らせ（中止）を受け取れるように 1 回手放す。setTimeout は続けて使うと 4 ms ずつ待たされるので使わない。 */
const tick = (): Promise<void> => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
const CHUNK = AUDIO_RATE / 2;
const MIME: Record<SceneExportJob['kind'], string> = { mp4: 'video/mp4', webm: 'video/webm', frames: 'application/zip', wav: 'audio/wav', srt: 'application/x-subrip', still: 'image/png' };

export async function runSceneExport(p: SceneProject, job: SceneExportJob, d: SceneExportDeps, hooks: SceneExportHooks = {}): Promise<SceneExportResult> {
  const { signal, onProgress } = hooks;
  const guard = (): void => { if (signal?.aborted) throw cancelled(); };
  guard();
  const { from, to } = exportRange(p, job);
  const total = to - from;
  const name = exportName(p, job); const mime = MIME[job.kind];
  const notes: string[] = [];
  const { w, h } = exportSize(p, job.scale);
  const plan = mixPlan(p);
  const a0 = Math.round((from * AUDIO_RATE) / p.fps); const a1 = Math.round((to * AUDIO_RATE) / p.fps);
  const sound = async (each: (l: Float32Array<ArrayBuffer>, r: Float32Array<ArrayBuffer>) => Promise<void> | void): Promise<void> => {
    for (let at = a0; at < a1; at += CHUNK) {
      guard();
      const [l, r] = mixRange(plan, d.pcm, at, Math.min(CHUNK, a1 - at));
      await each(l, r);
      onProgress?.(0, total, '音を混ぜています');
      await tick();
    }
  };
  const wav = async (): Promise<Uint8Array> => { const parts: [Float32Array, Float32Array][] = []; await sound((l, r) => { parts.push([l, r]); }); return encodeWav(parts); };
  const audible = hasSound(plan, d.pcm);

  if (job.kind === 'srt') {
    const text = buildSrt(p, { from, to });
    if (!text) throw new SceneError('empty', '字幕を出すセリフがありません');
    return { name, mime, data: new TextEncoder().encode(text), notes };
  }
  if (job.kind === 'wav') {
    if (!audible) throw new SceneError('empty', '鳴る音がありません');
    return { name, mime, data: await wav(), notes };
  }
  // 透明にできるのは、背景が「なし」のカットだけ（黒で塗らない）
  const transparent = job.transparent && job.kind !== 'mp4';
  const opt = { subtitles: job.subtitles, transparent };
  const c = d.createCanvas(w, h, transparent);
  if (job.kind === 'still') {
    d.painter.paintFrame(c.ctx, w, h, p, job.frame, opt);
    return { name, mime, data: await d.png(c), notes };
  }
  if (job.kind === 'frames') {
    if (total > MAX_FRAMES_ZIP) throw new SceneError('too_large', `連番は ${MAX_FRAMES_ZIP.toLocaleString('en-US')} コマまでです。カットごとに書き出してください`);
    const files: { name: string; data: Uint8Array }[] = [];
    let bytes = 0;
    for (let i = 0; i < total; i++) {
      guard();
      d.painter.paintFrame(c.ctx, w, h, p, from + i, opt);
      const data = await d.png(c);
      bytes += data.length;
      if (bytes > 1_800_000_000) throw new SceneError('too_large', '連番が大きくなりすぎました。大きさを下げるか、カットごとに書き出してください');
      files.push({ name: `frames/${String(i + 1).padStart(5, '0')}.png`, data });
      onProgress?.(i + 1, total, '描いています');
      await tick();
    }
    if (job.sound && audible) files.push({ name: 'sound.wav', data: await wav() });
    return { name, mime, data: zipStore(files), notes };
  }
  const guess = guessBytes(p, job) ?? 0;
  if (guess > MAX_VIDEO_BYTES) throw new SceneError('too_large', `大きすぎます（およそ ${(guess / 1e9).toFixed(1)} GB）。大きさか画質を下げるか、カットごとに書き出してください`);
  let sink: AvSink;
  try {
    sink = await d.av({ format: job.kind, width: w, height: h, fps: p.fps, bits: videoBits(w, h, p.fps, job.quality), alpha: transparent, audio: job.sound && audible });
  } catch (e) {
    if (e instanceof SceneError) throw e;
    throw new SceneError('unsupported', e instanceof Error ? e.message : '動画を作れません');
  }
  try {
    if (job.sound && audible) { await sound((l, r) => sink.addAudio(l, r)); await sink.endAudio(); }
    for (let i = 0; i < total; i++) {
      guard();
      d.painter.paintFrame(c.ctx, w, h, p, from + i, opt);
      await sink.addFrame(c.canvas);
      if (i % 300 === 299) d.painter.release(p, from + i);
      onProgress?.(i + 1, total, '動画を作っています');
      // worker が中止を受け取れるように、ときどき手放す
      if (i % 4 === 3) await tick();
    }
    guard();
    const r = await sink.finish();
    guard();
    return { name, mime, data: r.data, notes: [...notes, ...r.notes] };
  } catch (e) {
    sink.close();
    if (e instanceof SceneError) throw e;
    throw new SceneError('internal', `動画を作れませんでした（${e instanceof Error ? e.message : String(e)}）`);
  }
}
