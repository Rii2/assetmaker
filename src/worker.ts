/// <reference lib="webworker" />
import { vectorize } from './core/pipeline.ts';
import { optimizeVector } from './core/optimize.ts';
import { CMD_C, CMD_L, CMD_M, type VectorImage, type VectorizeOptions } from './core/types.ts';
import { buildLayeredPsd, psdVectorizeOptions, upscalePsd, type LineArtOptions, type PsdLayerInfo, type UpscaleReportEntry } from './export/psd.ts';
import { renderCanvas } from './export/render.ts';
import { buildReport, diffVectors, measure } from './vecopt/report.ts';
import type { OptimizeDiff, OptimizeOptions, OptimizeReport } from './vecopt/types.ts';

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

/** ベクターの最適化（vector は main から複製して届く。ベクター化はやり直さない）。 */
export interface OptimizeJob {
  type: 'optimize';
  id: number;
  vector: VectorImage;
  opts: OptimizeOptions;
  gapFiller: boolean;
}

export type JobRequest = VectorizeJob | PsdExportJob | PsdUpscaleJob | OptimizeJob;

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
  | { id: number; type: 'optimize-done'; vector: VectorImage; report: OptimizeReport; diff: OptimizeDiff | null }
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

/** 座標を precision 桁に丸めた写し（書き出しで実際に出る形で前後を比べるため）。コマンドの符号はそのまま。 */
function roundedShapes(v: VectorImage, precision: number): VectorImage['shapes'] {
  const q = 10 ** precision;
  return v.shapes.map((s) => {
    const p = s.path.slice();
    for (let i = 0; i < p.length; ) {
      const c = p[i];
      const n = c === CMD_C ? 6 : c === CMD_M || c === CMD_L ? 2 : 0;
      for (let k = 1; k <= n; k++) p[i + k] = Math.round(p[i + k] * q) / q;
      i += n + 1;
    }
    return { ...s, path: p };
  });
}

async function runOptimize(job: OptimizeJob) {
  const { id, vector: before, opts, gapFiller } = job;
  const t0 = performance.now();
  const { vector, removed } = optimizeVector(before, opts);
  const ms = performance.now() - t0;
  // 札のサイズは、書き出しと同じ設定で測る。「前」は最適化しないとき（OFF）の書き出し = 桁の指定なし。
  const report = buildReport(before, vector, removed, { gapFiller, precision: opts.precision }, ms);
  if (opts.precision !== 2) report.before = measure(before, { gapFiller });
  let diff: OptimizeDiff | null = null;
  try {
    // 形の差は、書き出しで出る座標（桁を落とした後）で比べる。
    const shown = opts.precision >= 2 ? vector : { ...vector, shapes: roundedShapes(vector, opts.precision) };
    diff = await diffVectors(before, shown, renderCanvas);
  } catch {
    diff = null; // OffscreenCanvas が使えない等。数字の札だけ出す。
  }
  post({ id, type: 'optimize-done', vector, report, diff }, [...new Set(vector.shapes.map((s) => s.path.buffer as ArrayBuffer))]);
}

self.onmessage = async (e: MessageEvent<JobRequest>) => {
  const job = e.data;
  try {
    switch (job.type) {
      case 'vectorize': runVectorize(job); break;
      case 'psd-export': await runPsdExport(job); break;
      case 'psd-upscale': await runPsdUpscale(job); break;
      case 'optimize': await runOptimize(job); break;
    }
  } catch (err) {
    post({ id: job.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
