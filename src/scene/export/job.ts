// 書き出しの設定と、その中だけで決まる物（範囲・名前・字幕のファイル）。DOM なし。
import { safeName } from '../../rig/export/names.ts';
import { layoutOf, spanOfCut } from '../timeline.ts';
import type { SceneProject } from '../types.ts';

export type SceneExportKind = 'mp4' | 'webm' | 'frames' | 'wav' | 'srt' | 'still';
export type SceneQuality = 'high' | 'standard' | 'light';
export interface SceneExportJob {
  kind: SceneExportKind;
  /** 0.5 = 半分の大きさ。 */
  scale: number;
  quality: SceneQuality;
  subtitles: boolean;
  sound: boolean;
  /** 背景「なし」の所を透明にする（WebM・連番・静止画）。 */
  transparent: boolean;
  /** null = 全部。カットの id = そのカットだけ。 */
  cutId: string | null;
  /** still の時刻（コマ）。 */
  frame: number;
}
export const EXPORT_DEFAULT: SceneExportJob = { kind: 'mp4', scale: 1, quality: 'high', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 };
export const EXPORT_KINDS: readonly { id: SceneExportKind; name: string; note: string }[] = [
  { id: 'mp4', name: 'MP4', note: '音つきの動画。SNS・YouTube・編集ソフト用' },
  { id: 'webm', name: 'WebM', note: '音つきの動画。背景「なし」\u2060なら\u200b透明のまま\u200b重ねられる' }, // \u2060 = ここで折らない・\u200b = ここで折ってよい（無いと、狭い札で「重／ねられる」と切れる）
  { id: 'frames', name: '連番 PNG', note: '1\u00a0コマ 1\u00a0枚の PNG\u00a0と音の WAV（ZIP）。編集ソフト用' }, // \u00a0 = 折らない空白
  { id: 'wav', name: '音だけ', note: '声・効果音・BGM\u00a0を混ぜた WAV' },
  { id: 'srt', name: '字幕', note: '字幕の文と時刻（SRT）。YouTube\u00a0などに\u200b付けられる' },
  { id: 'still', name: '静止画', note: '今のコマの PNG。サムネイル用' },
];

export const MAX_FRAMES_ZIP = 3600;
/** 動画の大きさの上限（目安の大きさで断る）。 */
export const MAX_VIDEO_BYTES = 2_500_000_000;

/** 書き出すコマの範囲 [from, to)。 */
export function exportRange(p: SceneProject, job: Pick<SceneExportJob, 'cutId'>): { from: number; to: number } {
  const l = layoutOf(p);
  const s = job.cutId ? spanOfCut(l, job.cutId) : null;
  return s ? { from: s.start, to: s.start + s.frames } : { from: 0, to: l.frames };
}
const even = (n: number): number => { const r = Math.max(2, Math.round(n)); return r + (r % 2); };
export const exportSize = (p: SceneProject, scale: number): { w: number; h: number } => ({ w: even(p.width * scale), h: even(p.height * scale) });

/** 1 秒のビット数。 */
export function videoBits(w: number, h: number, fps: number, q: SceneQuality): number {
  const k = q === 'high' ? 0.2 : q === 'standard' ? 0.1 : 0.05;
  return Math.round(Math.min(60_000_000, Math.max(600_000, w * h * fps * k)));
}
export const AUDIO_BITS = 192_000;
/** ファイルの大きさの目安（バイト）。動画だけ。 */
export function guessBytes(p: SceneProject, job: SceneExportJob): number | null {
  const { from, to } = exportRange(p, job); const sec = (to - from) / p.fps;
  const { w, h } = exportSize(p, job.scale);
  if (job.kind === 'mp4' || job.kind === 'webm') return Math.round(((videoBits(w, h, p.fps, job.quality) + (job.sound ? AUDIO_BITS : 0)) * sec) / 8);
  if (job.kind === 'wav') return Math.round(sec * 48000 * 4) + 44;
  return null;
}

export function exportName(p: SceneProject, job: SceneExportJob): string {
  const cut = job.cutId ? p.cuts.find((c) => c.id === job.cutId) : null;
  const base = safeName(cut ? `${p.name}_${cut.name}` : p.name);
  switch (job.kind) {
    case 'frames': return `${base}_連番.zip`;
    case 'still': return `${base}_${String(job.frame + 1).padStart(4, '0')}.png`;
    default: return `${base}.${job.kind}`;
  }
}

const stamp = (sec: number): string => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p2 = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p2(Math.floor(ms / 3600000))}:${p2(Math.floor(ms / 60000) % 60)}:${p2(Math.floor(ms / 1000) % 60)},${p2(ms % 1000, 3)}`;
};
/** 字幕（SRT・BOM なし UTF-8）。範囲の頭を 0 秒にする。 */
export function buildSrt(p: SceneProject, range: { from: number; to: number }): string {
  const l = layoutOf(p); const t0 = range.from / p.fps; const t1 = range.to / p.fps;
  const rows: { a: number; b: number; text: string }[] = [];
  for (const s of l.spans) for (const ln of s.cut.lines) {
    const text = ln.text.split('\n').map((x) => x.trim()).filter(Boolean).join('\n');
    if (!ln.subtitle || !text) continue;
    const a = Math.max(t0, s.start / p.fps + ln.start);
    // 画面と同じ: カットの終わりか、次のカットへの切り替えの終わりまで
    const b = Math.min(t1, s.start / p.fps + ln.start + ln.duration, (s.start + s.frames) / p.fps);
    if (b > a + 1e-6) rows.push({ a: a - t0, b: b - t0, text: p.subtitle.showSpeaker && ln.speaker ? `${ln.speaker}\n${text}` : text });
  }
  rows.sort((x, y) => x.a - y.a);
  return rows.map((r, i) => `${i + 1}\n${stamp(r.a)} --> ${stamp(r.b)}\n${r.text}\n`).join('\n');
}
