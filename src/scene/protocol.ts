// 11 動画の worker とのやりとり。
import type { Pcm } from './mix.ts';
import type { SceneErrorCode, SceneProject } from './types.ts';
import type { SceneExportJob } from './export/job.ts';

export type SceneRequest =
  | { id: number; type: 'export'; project: SceneProject; job: SceneExportJob; pcm: [string, Pcm][] }
  | { id: number; type: 'pack'; project: SceneProject }
  | { id: number; type: 'unpack'; bytes: Uint8Array }
  | { id: number; type: 'cancel'; target: number };
export type SceneReply =
  | { id: number; type: 'progress'; done: number; total: number; label: string }
  | { id: number; type: 'file'; name: string; mime: string; data: Uint8Array; notes: string[] }
  | { id: number; type: 'project'; project: SceneProject; notes: string[] }
  | { id: number; type: 'error'; code: SceneErrorCode; message: string };
