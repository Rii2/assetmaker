/// <reference lib="webworker" />
import { vectorize } from './core/pipeline.ts';
import type { VectorImage, VectorizeOptions } from './core/types.ts';
import { buildLayeredPsd, psdVectorizeOptions, upscalePsd, type LineArtOptions, type PsdLayerInfo, type UpscaleReportEntry } from './export/psd.ts';
import { renderCanvas } from './export/render.ts';

export interface VectorizeJob {
  type: 'vectorize';
  id: number;
  data: ArrayBuffer;
  width: number;
  height: number;
  srcW: number;
  srcH: number;
  opts: VectorizeOptions;
}

/** 設定を psdVectorizeOptions() で包んでベクター化し、レイヤー付き PSD を作る。 */
export interface PsdExportJob {
  type: 'psd-export';
  id: number;
  data: ArrayBuffer;
  width: number;
  height: number;
  srcW: number;
  srcH: number;
  opts: VectorizeOptions;
  lineArt: LineArtOptions;
  scale: number;
  background: 'white' | 'transparent';
}

/** 既存 PSD を高解像度化する。 */
export interface PsdUpscaleJob {
  type: 'psd-upscale';
  id: number;
  data: ArrayBuffer;
  scale: number;
}

export type JobRequest = VectorizeJob | PsdExportJob | PsdUpscaleJob;

export type JobMessage =
  | { id: number; type: 'progress'; stage: string; fraction: number }
  | { id: number; type: 'done'; vector: VectorImage; working: { data: ArrayBuffer; width: number; height: number } }
  | {
      id: number;
      type: 'psd-export-done';
      bytes: ArrayBuffer;
      layers: PsdLayerInfo[];
      scale: number;
      width: number;
      height: number;
      lineArt?: { maxLightness: number; maxWidth: number };
      baseColor?: { r: number; g: number; b: number };
    }
  | { id: number; type: 'psd-upscale-done'; bytes: ArrayBuffer; report: UpscaleReportEntry[]; warnings: string[]; scale: number }
  | { id: number; type: 'error'; message: string };

const post = (m: JobMessage, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

/** Uint8Array → 転送できる ArrayBuffer（ビューが全体でなければ切り出す）。 */
function toTransferable(u: Uint8Array): ArrayBuffer {
  const b = u.buffer as ArrayBuffer;
  return u.byteOffset === 0 && u.byteLength === b.byteLength ? b : b.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

function runVectorize(job: VectorizeJob) {
  const { id, data, width, height, srcW, srcH, opts } = job;
  const { vector, working } = vectorize(
    { data: new Uint8ClampedArray(data), width, height },
    srcW,
    srcH,
    opts,
    (stage, fraction) => post({ id, type: 'progress', stage, fraction }),
  );
  const wbuf = working.data.buffer as ArrayBuffer;
  post(
    { id, type: 'done', vector, working: { data: wbuf, width: working.width, height: working.height } },
    [wbuf, ...vector.shapes.map((s) => s.path.buffer as ArrayBuffer)],
  );
}

async function runPsdExport(job: PsdExportJob) {
  const { id } = job;
  const { vector } = vectorize(
    { data: new Uint8ClampedArray(job.data), width: job.width, height: job.height },
    job.srcW,
    job.srcH,
    psdVectorizeOptions(job.opts, job.lineArt),
    // ベクター化が全体の 8 割、残りが PSD の組み立て。
    (stage, fraction) => post({ id, type: 'progress', stage, fraction: fraction * 0.8 }),
  );
  post({ id, type: 'progress', stage: 'Building PSD layers', fraction: 0.85 });
  const r = await buildLayeredPsd(vector, { scale: job.scale, background: job.background, render: renderCanvas });
  const bytes = toTransferable(r.bytes);
  post(
    {
      id,
      type: 'psd-export-done',
      bytes,
      layers: r.layers,
      scale: r.scale,
      width: r.width,
      height: r.height,
      lineArt: vector.lineArt,
      baseColor: r.baseColor,
    },
    [bytes],
  );
}

async function runPsdUpscale(job: PsdUpscaleJob) {
  const { id } = job;
  post({ id, type: 'progress', stage: 'Upscaling PSD', fraction: 0.1 });
  const r = await upscalePsd(job.data, {
    scale: job.scale,
    render: renderCanvas,
    vectorize: (input, srcW, srcH, opts) => vectorize(input, srcW, srcH, opts),
  });
  const bytes = toTransferable(r.bytes);
  post({ id, type: 'psd-upscale-done', bytes, report: r.report, warnings: r.warnings, scale: r.scale }, [bytes]);
}

self.onmessage = async (e: MessageEvent<JobRequest>) => {
  const job = e.data;
  try {
    switch (job.type) {
      case 'vectorize': runVectorize(job); break;
      case 'psd-export': await runPsdExport(job); break;
      case 'psd-upscale': await runPsdUpscale(job); break;
    }
  } catch (err) {
    post({ id: job.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
