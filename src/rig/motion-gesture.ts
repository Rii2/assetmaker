// 動きを「引いている間は見せるだけ・離したら元に戻す 1 回分」で直す小さな道具。数値の欄（ui-inspector.ts）とグラフ（ui-graph.ts）が使う。
// DOM を触らない。見せるのは store.previewMotion・決めるのは store.commitMotion（何も変わっていなければ積まない）。
import type { RigAnimation, RigStore } from './types.ts';

/** 直し始めた時の動き → 直した動き。途中で何度呼ばれても、いつも直し始めた時の動きから計算する。 */
export type MotionMake = (base: RigAnimation) => RigAnimation;
export interface MotionGesture {
  /** スタジオで直している自分の動き（無ければ null）。 */
  motion(): RigAnimation | null;
  /** 直している途中か。 */
  readonly busy: boolean;
  /** 途中の姿を見せる（積まない）。 */
  preview(make: MotionMake): RigAnimation | null;
  /** 決める（1 手）。make を省けば、最後に見せた姿のまま。決まった動きを返す。 */
  commit(label: string, make?: MotionMake): RigAnimation | null;
  /** やめて、直し始める前へ戻す。 */
  cancel(): void;
}

export function motionGesture(store: RigStore): MotionGesture {
  let base: RigAnimation | null = null;
  let last: RigAnimation | null = null;
  const motion = (): RigAnimation | null => {
    const { studio, animId } = store.view;
    return studio && store.character ? store.motions.find((m) => m.id === animId && !m.builtin) ?? null : null;
  };
  const clear = (): void => { base = null; last = null; };
  /** 見せている姿を、直し始めた時の動きへ戻す。もう別の姿に替わっていれば（元に戻す など）、触らない。 */
  const cancel = (): void => {
    const from = base, mine = last !== null && store.motions.includes(last);
    clear();
    if (from && mine) store.commitMotion(from, '');
  };
  /** 直し始め。途中で動きが替わっていたら（元に戻す・別の動きを選ぶ）、今の動きから始め直す。 */
  const start = (): RigAnimation | null => {
    if (base && motion() !== last) cancel();
    if (!base) { base = motion(); last = base; }
    return base;
  };
  return {
    motion,
    get busy() { return base !== null; },
    preview(make) {
      const from = start();
      if (!from) { clear(); return null; }
      last = make(from);
      store.previewMotion(last);
      return last;
    },
    commit(label, make) {
      const from = start(), next = from && (make ? make(from) : last);
      clear();
      // 直し始めた時の物そのものなら、store は積まずに preview を解くだけ。計算が中身の同じ新しい物を返した時（つなぎ目のキーを、続けて 2 回消そうとした）も、そのものとして渡す
      if (next) store.commitMotion(JSON.stringify(next) === JSON.stringify(from) ? from! : next, label);
      return next;
    },
    cancel,
  };
}
