// 動きを直すのと一緒に敷いた音を替えた時、元に戻す・やり直すで、音も一緒に戻す。
// 音の置き場は履歴に入らない。そのままだと、元に戻した動きに新しい声が残り、前の音は失われる。
import type { RigAnimation, RigStore } from './types.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

const KEEP = 20;
/** on = 今は、替えた後の側に居る。 */
interface Swap { id: string; before: RigAnimation; after: RigAnimation; was: RigGuide | null; now: RigGuide | null; on: boolean }
/** 置き場は、同じ音でも入れ直すたびに新しい物にする。音そのもの（pcm）で見分ける。 */
const same = (a: RigGuide | null, b: RigGuide | null): boolean => (a?.pcm ?? null) === (b?.pcm ?? null);

export interface SoundUndo {
  /** 動き before → after を 1 手で積んだ直後に呼ぶ。音を sound に替え、その 1 手と組にする。 */
  swap(before: RigAnimation, after: RigAnimation, sound: RigGuide): void;
  dispose(): void;
}
export function createSoundUndo(store: RigStore, guide: RigGuideStore | undefined): SoundUndo {
  const swaps: Swap[] = [];
  const off = store.subscribe((what) => {
    if (what !== 'motions' || !guide) return;
    for (const s of [...swaps]) {
      if (store.settled.motions.find((x) => x.id === s.id) !== (s.on ? s.before : s.after)) continue; // この 1 手をまたいだ時だけ替える
      const g = guide.get(s.id);
      if (!same(g, s.on ? s.now : s.was)) { swaps.splice(swaps.indexOf(s), 1); continue; } // 後で外した・敷き直した音には、もう触らない
      if (s.on) s.now = g; else s.was = g; // 位置や音量を直していれば、その分も覚えてから替える
      s.on = !s.on;
      guide.set(s.id, s.on ? s.now : s.was);
    }
  });
  return {
    swap(before, after, sound) {
      if (!guide) return;
      const was = guide.get(after.id);
      guide.set(after.id, sound);
      swaps.push({ id: after.id, before, after, was, now: guide.get(after.id), on: true });
      if (swaps.length > KEEP) swaps.shift();
    },
    dispose: off,
  };
}
