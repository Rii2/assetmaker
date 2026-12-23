// 一括の計算のスレッド。中身は画面の一括と同じ（src/batch/worker-ops.ts）。
import { parentPort } from 'node:worker_threads';
import { createBatchOps } from '../../src/batch/worker-ops.ts';
import type { BatchWorkerRequest } from '../../src/batch/worker-ops.ts';
import { nodeCodec } from './codec.ts';

const port = parentPort!;
const run = createBatchOps(nodeCodec, (r, transfer) => port.postMessage(r, transfer as unknown as Parameters<typeof port.postMessage>[1]));
port.on('message', (m: BatchWorkerRequest) => { void run(m); });
