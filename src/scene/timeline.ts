// 時刻の計算（カットの並び・コマの番号・切り替え）。DOM なし・Node で試験できる。
// 元はコマの番号（整数）。音も絵もここから決めるので、プレビューと書き出しがずれない。
import { SCENE_FPS } from './types.ts';
import type { Cut, Line, SceneProject, TransitionKind } from './types.ts';

export interface CutSpan { readonly cut: Cut; readonly index: number; /** 全体の中の最初のコマ。 */ readonly start: number; readonly frames: number }
export interface SceneLayout { readonly fps: number; readonly spans: readonly CutSpan[]; readonly frames: number; readonly seconds: number }

export const cleanFps = (v: number): number => (SCENE_FPS.includes(v) ? v : 30);
export const cutFrames = (cut: Pick<Cut, 'duration'>, fps: number): number => Math.max(1, Math.round(cut.duration * fps));

const cache = new WeakMap<readonly Cut[], Map<number, SceneLayout>>();
export function layoutOf(p: Pick<SceneProject, 'cuts' | 'fps'>): SceneLayout {
  let m = cache.get(p.cuts);
  if (!m) { m = new Map(); cache.set(p.cuts, m); }
  const hit = m.get(p.fps);
  if (hit) return hit;
  let at = 0;
  const spans = p.cuts.map((cut, index): CutSpan => {
    const frames = cutFrames(cut, p.fps);
    const s = { cut, index, start: at, frames };
    at += frames;
    return s;
  });
  const out: SceneLayout = { fps: p.fps, spans, frames: at, seconds: at / p.fps };
  m.set(p.fps, out);
  return out;
}

export function spanAt(l: SceneLayout, frame: number): CutSpan {
  const f = Math.max(0, Math.min(l.frames - 1, Math.floor(frame)));
  let lo = 0; let hi = l.spans.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (l.spans[mid].start <= f) lo = mid; else hi = mid - 1; }
  return l.spans[lo];
}

/** 秒 → コマ（0〜最後のコマ）。 */
export const frameOf = (l: SceneLayout, sec: number): number => Math.max(0, Math.min(l.frames - 1, Math.floor(sec * l.fps + 1e-6)));
export const spanOfCut = (l: SceneLayout, cutId: string): CutSpan | null => l.spans.find((s) => s.cut.id === cutId) ?? null;

/**
 * 前のカットからはみ出して、このカットの上でも鳴っている声のセリフ（出演者 castId の物・早い順）。始まりは、このカットの頭からの秒（負）。
 * 口の計算にだけ使う: 声はカットを越えて終わりまで鳴るので、口も付いていく。字幕は前のカットの終わりで消える。鳴らないセリフ（声が無い・短くしたカットの終わりより後ろに残っている）は入れない = mixPlan と同じ決まり。
 */
export function spillLines(p: Pick<SceneProject, 'cuts' | 'fps' | 'sounds'>, cutId: string, castId: string): Line[] {
  const l = layoutOf(p); const here = spanOfCut(l, cutId); const out: Line[] = [];
  if (!here) return out;
  for (let i = 0; i < here.index; i++) {
    const { cut, start } = l.spans[i]; const gap = (here.start - start) / p.fps;
    for (const x of cut.lines) {
      if (!x.soundId || x.start >= cut.duration || x.start + x.duration <= gap + 1e-6) continue;
      const who = cut.items.find((k) => k.id === x.actorId);
      if (who?.kind !== 'actor' || who.castId !== castId) continue;
      // 声がカットの中で終わっているなら、はみ出しているのは字幕の余りだけ
      if (x.start + (p.sounds.find((s) => s.id === x.soundId)?.duration ?? 0) > gap + 1e-6) out.push({ ...x, start: x.start - gap });
    }
  }
  return out;
}

/** 描く 1 層: どのカットの何コマ目か（前のカットは切り替えの間だけ長さを越えて動き続ける）。 */
export interface CutFrame { readonly index: number; readonly local: number }
export interface FramePlan {
  readonly main: CutFrame;
  /** 切り替えの途中。k = 進み（0 < k < 1）。from = null は何も無い所から（最初のカット）。 */
  readonly transition: { readonly kind: TransitionKind; readonly k: number; readonly from: CutFrame | null } | null;
  /** 終わりの暗転・白（0〜1）。 */
  readonly ending: { readonly kind: 'black' | 'white'; readonly k: number } | null;
}

export function transitionFrames(span: CutSpan, fps: number): number {
  const t = span.cut.transition;
  return t.kind === 'cut' || !(t.duration > 0) ? 0 : Math.min(span.frames, Math.max(1, Math.round(t.duration * fps)));
}

export function planFrame(p: SceneProject, frame: number): FramePlan {
  const l = layoutOf(p);
  const f = Math.max(0, Math.min(l.frames - 1, Math.floor(frame)));
  const s = spanAt(l, f);
  const local = f - s.start;
  const tf = transitionFrames(s, p.fps);
  const prev = s.index > 0 ? l.spans[s.index - 1] : null;
  const transition = local < tf
    ? { kind: s.cut.transition.kind, k: (local + 1) / (tf + 1), from: prev ? { index: prev.index, local: prev.frames + local } : null }
    : null;
  let ending: FramePlan['ending'] = null;
  if (p.ending.kind !== 'none' && p.ending.duration > 0) {
    const n = Math.min(l.frames, Math.max(1, Math.round(p.ending.duration * p.fps)));
    const k = (f - (l.frames - n) + 1) / n;
    if (k > 0) ending = { kind: p.ending.kind, k: Math.min(1, k) };
  }
  return { main: { index: s.index, local }, transition, ending };
}

/** 「1:05.3」（分:秒.1 桁）。 */
export function clockText(sec: number): string {
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`;
}
