// 画面の状態と履歴（DOM なし・Node で試験できる）。作品は書き換えないので、履歴は作品の並びを持つだけ。
import { isLight } from './lights.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import type { SceneProject } from './types.ts';

/** 選んでいる物。cutId は今のカット（いつも 1 つ選ばれている）。 */
export type Pick =
  /** 何も選んでいない。 */
  | { kind: 'none' }
  /** カットそのもの（タイムラインで押したとき。Delete で消せる）。 */
  | { kind: 'cut' }
  | { kind: 'item'; id: string }
  | { kind: 'motion'; itemId: string; id: string }
  | { kind: 'line'; id: string }
  | { kind: 'sound'; id: string }
  | { kind: 'music'; id: string }
  | { kind: 'shake'; id: string }
  | { kind: 'effect'; id: string }
  | { kind: 'light'; id: string }
  | { kind: 'key'; who: string | null; t: number }
  | { kind: 'camera' };

export interface SceneView {
  /** 全体の中のコマの番号。 */
  frame: number;
  playing: boolean;
  cutId: string;
  pick: Pick;
  /** 動かしたらキーを打つ。 */
  autoKey: boolean;
  /** 右の欄で開いている段。 */
  step: 1 | 2 | 3 | 4 | 5 | 6;
}
export type SceneEvent = 'project' | 'view' | 'load';

export interface SceneStore {
  readonly project: SceneProject;
  readonly view: SceneView;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  /** 保存していない変更がある。 */
  readonly dirty: boolean;
  /** 積まずに差し替えている途中（ドラッグ中）。 */
  readonly previewing: boolean;
  /** 作品ごと置き換える（新しく作る・開く）。履歴は空にする。saved = 開いたばかり（変更なし）。 */
  load(p: SceneProject, saved?: boolean): void;
  /**
   * 1 手積む。merge を渡すと、同じ merge の続き（1.2 秒以内。「job-」で始まる物は時間を問わない）は 1 手にまとめる（つまみを動かしている間・文字を打っている間）。
   * 作品が変わらなければ何もしない。
   */
  commit(next: SceneProject, label: string, merge?: string): void;
  preview(next: SceneProject): void;
  cancelPreview(): void;
  undo(): void;
  redo(): void;
  markSaved(): void;
  setView(patch: Partial<SceneView>): void;
  subscribe(cb: (what: SceneEvent) => void): () => void;
}

interface Entry { p: SceneProject; label: string; cutId: string }
const MERGE_MS = 1200;

export function createSceneStore(initial: SceneProject, o: { maxSteps?: number; now?: () => number } = {}): SceneStore {
  const maxSteps = o.maxSteps ?? 100;
  const now = o.now ?? (() => Date.now());
  let stack: Entry[] = [{ p: initial, label: '', cutId: initial.cuts[0].id }];
  let at = 0;
  let live: SceneProject | null = null;
  let saved: SceneProject | null = initial;
  let mergeKey: string | null = null;
  let mergeAt = 0;
  let view: SceneView = { frame: 0, playing: false, cutId: initial.cuts[0].id, pick: { kind: 'none' }, autoKey: false, step: 1 };
  const subs = new Set<(w: SceneEvent) => void>();
  const emit = (w: SceneEvent): void => { for (const cb of [...subs]) cb(w); };
  const cur = (): SceneProject => live ?? stack[at].p;

  /** 今のカットの中の何コマ目か（カットの並びや長さが変わっても、同じ所を見せ続けるため）。 */
  let local = 0;
  const mark = (): void => { const s = spanOfCut(layoutOf(cur()), view.cutId); local = s ? Math.max(0, view.frame - s.start) : 0; };
  /** 無くなった物を指していたら、カットを選んだ状態に戻す。再生位置は、今のカットの中の同じ所に置き直す。変わったら true。 */
  const settle = (): boolean => {
    const p = cur(); const l = layoutOf(p);
    let { cutId, pick, frame } = view;
    if (!p.cuts.some((c) => c.id === cutId)) {
      frame = Math.min(frame, l.frames - 1);
      cutId = l.spans.reduce((a, s) => (s.start <= frame ? s : a), l.spans[0]).cut.id;
      pick = { kind: 'none' };
    }
    const c = p.cuts.find((x) => x.id === cutId)!;
    const ok = ((): boolean => {
      switch (pick.kind) {
        case 'item': { const id = pick.id; return c.items.some((i) => i.id === id); }
        case 'motion': { const k = pick; return c.items.some((i) => i.id === k.itemId && i.kind === 'actor' && i.motions.some((m) => m.id === k.id)); }
        case 'line': { const id = pick.id; return c.lines.some((x) => x.id === id); }
        case 'sound': { const id = pick.id; return c.sounds.some((x) => x.id === id); }
        case 'music': { const id = pick.id; return p.music.some((x) => x.id === id); }
        case 'shake': { const id = pick.id; return c.shakes.some((x) => x.id === id); }
        case 'light': { const id = pick.id; return isLight(c, id); }
        case 'effect': { const id = pick.id; return c.effects.some((x) => x.id === id); }
        case 'key': { const k = pick; const ks = k.who === null ? c.camera : (c.items.find((i) => i.id === k.who) ?? c.lighting?.lights.find((l) => l.id === k.who))?.keys; return !!ks && ks.length > 1 && ks.some((x) => Math.abs(x.t - k.t) < 1e-4); }
        default: return true;
      }
    })();
    if (!ok) pick = pick.kind === 'motion' && c.items.some((i) => i.id === (pick as { itemId: string }).itemId) ? { kind: 'item', id: (pick as { itemId: string }).itemId } : { kind: 'none' };
    const s = spanOfCut(l, cutId)!;
    if (cutId === view.cutId) frame = s.start + Math.min(s.frames - 1, local);
    if (cutId === view.cutId && pick === view.pick && frame === view.frame) return false;
    const gone = cutId !== view.cutId;
    view = { ...view, cutId, pick, frame };
    if (gone) mark();
    return true;
  };
  const put = (): void => { const moved = settle(); emit('project'); if (moved) emit('view'); };
  const step = (to: number): void => {
    live = null; mergeKey = null;
    const from = at;
    at = to;
    // 直した所が見えるように、その手のカットへ移る
    const cutId = stack[Math.max(from, to)].cutId;
    const s = spanOfCut(layoutOf(cur()), cutId);
    if (s && cutId !== view.cutId) { view = { ...view, cutId, frame: s.start, pick: { kind: 'none' } }; mark(); }
    settle(); emit('project'); emit('view');
  };

  return {
    get project() { return cur(); },
    get view() { return view; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < stack.length - 1; },
    get undoLabel() { return at > 0 ? stack[at].label : null; },
    get dirty() { return stack[at].p !== saved; },
    get previewing() { return live !== null; },
    load(p, isSaved = true) {
      stack = [{ p, label: '', cutId: p.cuts[0].id }]; at = 0; live = null; mergeKey = null; saved = isSaved ? p : null;
      view = { ...view, frame: 0, playing: false, cutId: p.cuts[0].id, pick: { kind: 'none' } }; local = 0;
      emit('load'); emit('project'); emit('view');
    },
    commit(next, label, merge) {
      const had = live !== null;
      live = null;
      if (next === stack[at].p) { if (had) put(); return; }
      const t = now();
      if (merge && merge === mergeKey && (merge.startsWith('job-') || t - mergeAt < MERGE_MS) && at > 0 && at === stack.length - 1) stack[at] = { ...stack[at], p: next };
      else {
        stack = [...stack.slice(0, at + 1), { p: next, label, cutId: view.cutId }];
        if (stack.length > maxSteps + 1) stack = stack.slice(stack.length - maxSteps - 1);
        at = stack.length - 1;
      }
      mergeKey = merge ?? null; mergeAt = t;
      put();
    },
    preview(next) { live = next; put(); },
    cancelPreview() { if (live) { live = null; put(); } },
    undo() { if (live) { live = null; put(); return; } if (at > 0) step(at - 1); },
    redo() { if (!live && at < stack.length - 1) step(at + 1); },
    markSaved() { saved = stack[at].p; emit('project'); },
    setView(patch) {
      const before = view;
      const next = { ...view, ...patch };
      const l = layoutOf(cur());
      if (patch.cutId !== undefined && patch.cutId !== view.cutId) {
        const s = spanOfCut(l, patch.cutId);
        if (!s) return;
        if (patch.pick === undefined) next.pick = { kind: 'none' };
        if (patch.frame === undefined && (view.frame < s.start || view.frame >= s.start + s.frames)) next.frame = s.start;
      } else if (patch.frame !== undefined) {
        const f = Math.max(0, Math.min(l.frames - 1, Math.round(patch.frame)));
        next.frame = f;
        // 再生位置のカットが今のカット
        const s = l.spans.reduce((a, x) => (x.start <= f ? x : a), l.spans[0]);
        if (s.cut.id !== view.cutId && patch.cutId === undefined) { next.cutId = s.cut.id; if (patch.pick === undefined && view.pick.kind !== 'music') next.pick = { kind: 'none' }; }
      }
      if ((Object.keys(next) as (keyof SceneView)[]).every((k) => next[k] === before[k])) return;
      view = next; mark(); settle(); emit('view');
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
  };
}
