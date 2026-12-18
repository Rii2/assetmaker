// パーツの履歴（Phase 6・契約 §3.5）。状態を丸ごと積む（マスクは共有されるので、増えるのは変わったパーツの分だけ）。
import type { PartsState } from './types.ts';

export interface PartsHistory {
  readonly state: PartsState;
  push(s: PartsState): void;
  undo(): PartsState | null;
  redo(): PartsState | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  clear(s: PartsState): void;
}

/** 重複を除いた PartMask.data の合計バイト。 */
function uniqueBytes(states: readonly PartsState[]): number {
  const seen = new Set<Uint8Array>();
  let n = 0;
  for (const st of states) for (const p of st.parts) {
    const d = p.mask.data;
    if (d.byteLength === 0 || seen.has(d)) continue;
    seen.add(d);
    n += d.byteLength;
  }
  return n;
}

/** maxSteps = 戻せる段数（既定 50）・maxBytes = 重複を除いたマスクの合計（既定 256 MB）。今の段と 1 つ前は必ず残す。 */
export function createHistory(initial: PartsState, o: { maxSteps?: number; maxBytes?: number } = {}): PartsHistory {
  const maxSteps = Math.max(1, Math.floor(o.maxSteps ?? 50));
  const maxBytes = o.maxBytes ?? 256 * 1024 * 1024;
  let stack: PartsState[] = [initial];
  let at = 0;

  const trim = () => {
    while (at > 0 && (stack.length - 1 > maxSteps || (at > 1 && uniqueBytes(stack) > maxBytes))) {
      stack.shift();
      at--;
    }
  };

  return {
    get state() { return stack[at]; },
    push(s) {
      if (s === stack[at]) return;
      stack = stack.slice(0, at + 1);
      stack.push(s);
      at = stack.length - 1;
      trim();
    },
    undo() {
      if (at <= 0) return null;
      at--;
      return stack[at];
    },
    redo() {
      if (at >= stack.length - 1) return null;
      at++;
      return stack[at];
    },
    get canUndo() { return at > 0; },
    get canRedo() { return at < stack.length - 1; },
    clear(s) {
      stack = [s];
      at = 0;
    },
  };
}
