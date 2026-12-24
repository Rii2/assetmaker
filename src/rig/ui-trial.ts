// 見ている間だけの動き（重ねる・始まりをずらす）。履歴に積まずに store.motions を差し替え、終わる時は必ず元へ戻す（docs/assetmaker/pro-ui-spec.md §6.3）。
import type { RigAnimation, RigStore, RigStoreEvent } from './types.ts';

/**
 * 終わった訳。cancel = 閉じる・Esc ／ done = 決めた ／ moved = ほかの動き・段・スタジオへ移った ／ gone = 動きかキャラクターが無くなった ／
 * leave = 保存・画面の切り替えなどの前（見本を、保存する物や送る物に混ぜない）。
 */
export type TrialEnd = 'cancel' | 'done' | 'moved' | 'gone' | 'leave';
export interface Trial {
  /** 見ている動き。無ければ null。 */
  readonly id: string | null;
  /** 元の動き。 */
  base(): RigAnimation | null;
  /** 見始める（呼ぶ側が先にその動きを選んでおく）。積んでいない動き（プリセットの写し）は、動きそのものを渡す。 */
  start(what: string | RigAnimation): void;
  /** make をやり直して、見本を差し替える。 */
  refresh(): void;
  stop(why: TrialEnd): void;
}

/** 押すと、よそへ行くか、動きを保存・複製・送る所。 */
const EXITS = '[role="menuitem"], .brand, .ws-groups, .ws-tabs, #file-chip, #btn-export-go';

/** el = 見ている間だけ出ている欄（見えなくなったら終わる）。make = 元から見本を作る（変わらなければ元をそのまま返す）。 */
export function createTrial(store: RigStore, o: { el: HTMLElement; make(base: RigAnimation): RigAnimation; ended(why: TrialEnd): void }): Trial {
  let id: string | null = null;
  let sample: RigAnimation | null = null;
  /** 積んでいない元（プリセットの写し）。null = 積んである動きを見ている。 */
  let loose: RigAnimation | null = null;
  /** 積んであるキャラクター（開き直しを見分ける）。 */
  let sheet = store.settled.c;
  let off: (() => void)[] = [];

  const base = (): RigAnimation | null => (id === null ? null : loose ?? store.settled.motions.find((m) => m.id === id) ?? null);
  const refresh = (): void => {
    const b = base();
    if (!b) return;
    sample = o.make(b);
    if (loose) store.tryMotion(sample);
    else if (sample === b) store.commitMotion(b, ''); // 変わらない時は、見本を外すだけ（同じ物なので積まない）
    else store.previewMotion(sample);
  };
  const stop = (why: TrialEnd): void => {
    if (id === null) return;
    const b = base(), own = loose === null;
    id = null;
    sample = null;
    loose = null;
    for (const f of off) f();
    off = [];
    if (b && own) store.commitMotion(b, ''); // 積んである物と同じ物を渡す = 積まずに、差し替えだけを解く
    o.ended(why);
    if (!own) store.tryMotion(null); // 写しは、呼ぶ側がほかの動きを選び直してから消す
  };

  const onStore = (what: RigStoreEvent): void => {
    if (id === null) return;
    if (what === 'view') {
      const v = store.view;
      if (v.animId !== id || v.step !== 3 || v.studio) stop('moved');
    } else if (what === 'character') {
      const c = store.settled.c;
      const reopened = c !== sheet && !store.canUndo && !store.canRedo; // 開き直すと履歴が空になる
      sheet = c;
      if (!c || reopened) stop('gone');
    } else if (what === 'motions' && store.motions.find((m) => m.id === id) !== sample) {
      // 元に戻す・別の編集で見本が外れた: 積んである物から作り直す
      if (base()) refresh(); else stop('gone');
    }
  };
  const onKeyFirst = (e: KeyboardEvent): void => {
    if (((e.ctrlKey || e.metaKey) && /^[so]$/i.test(e.key)) || (e.altKey && /^[0-9-]$/.test(e.key))) stop('leave');
  };
  const onEsc = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    stop('cancel');
  };
  const onClick = (e: MouseEvent): void => { if (e.target instanceof Element && e.target.closest(EXITS)) stop('leave'); };

  return {
    get id() { return id; },
    base, refresh, stop,
    start(what) {
      stop('leave');
      loose = typeof what === 'string' ? null : what;
      id = typeof what === 'string' ? what : what.id;
      sheet = store.settled.c;
      sample = base();
      const seen = new ResizeObserver(() => { if (o.el.clientWidth === 0) stop('leave'); }); // ほかの画面へ移った・③ を閉じた
      seen.observe(o.el);
      document.addEventListener('keydown', onKeyFirst, true);
      document.addEventListener('keydown', onEsc);
      document.addEventListener('click', onClick, true);
      off = [
        store.subscribe(onStore), () => seen.disconnect(),
        () => document.removeEventListener('keydown', onKeyFirst, true),
        () => document.removeEventListener('keydown', onEsc),
        () => document.removeEventListener('click', onClick, true),
      ];
      refresh();
    },
  };
}
