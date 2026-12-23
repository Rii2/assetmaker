/// <reference lib="webworker" />
// 一括専用の worker（編集の画面の worker・結果・設定には触れない。一括が終わったら executors.ts が閉じる）。計算は worker-ops.ts。ここは、ブラウザの絵の読み書きだけ。
import { decodeFile, encodePng } from '../decode.ts';
import { renderCanvas } from '../export/render.ts';
import { canvasCodec } from '../layers/ai.ts';
import { createBatchOps } from './worker-ops.ts';
import type { BatchWorkerRequest } from './worker-ops.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const run = createBatchOps({
  decodeFile: (bytes, name) => decodeFile(new File([bytes as BlobPart], name), () => {}),
  encodePng: (img) => encodePng(img),
  decodePng: (png) => canvasCodec.decode(png),
  render: renderCanvas,
}, (r, transfer) => scope.postMessage(r, transfer));
scope.onmessage = (e: MessageEvent<BatchWorkerRequest>) => { void run(e.data); };
