/// <reference lib="webworker" />
// 下塗りの重い計算（線の取り出し・面分け・PSD）。線画はここが持つ。返事は要求と同じ番号で返る。
import type { RGBAImage } from '../core/types.ts';
import { readLines } from './line.ts';
import type { FlatPlan, PaintRow } from './model.ts';
import { flatPsd } from './psd.ts';
import { segment } from './segment.ts';
import type { Fence, FlatOptions, Labels, LineKind, LineSheet, Region, Segmentation } from './types.ts';

export type FlatRequest =
  | { type: 'open'; id: number; image: RGBAImage }
  | { type: 'segment'; id: number; options: FlatOptions; fences: Fence[] }
  | { type: 'psd'; id: number; labels: Labels; regions: readonly Region[]; plan: FlatPlan; rows: readonly PaintRow[]; paper: boolean };
export type FlatReply =
  | { type: 'open'; id: number; line: RGBAImage; kind: LineKind }
  | { type: 'segment'; id: number; seg: Segmentation }
  | { type: 'psd'; id: number; bytes: Uint8Array }
  | { type: 'error'; id: number; message: string };

const post = (m: FlatReply, transfer: Transferable[] = []): void => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);
let sheet: LineSheet | null = null;

function handle(m: FlatRequest): void {
  if (m.type === 'open') { sheet = readLines(m.image); post({ type: 'open', id: m.id, line: sheet.line, kind: sheet.kind }); return; } // 線画はここでも使うので、写しを渡す
  if (!sheet) throw new Error('線画がありません');
  if (m.type === 'segment') { const seg = segment(sheet, m.options, m.fences); post({ type: 'segment', id: m.id, seg }, [seg.labels.buffer as ArrayBuffer]); return; }
  const bytes = flatPsd({ ...m, width: sheet.line.width, height: sheet.line.height, line: sheet.line });
  post({ type: 'psd', id: m.id, bytes }, [bytes.buffer as ArrayBuffer]);
}
self.onmessage = (e: MessageEvent<FlatRequest>) => {
  try { handle(e.data); } catch (err) { post({ type: 'error', id: e.data.id, message: err instanceof Error ? err.message : String(err) }); }
};
