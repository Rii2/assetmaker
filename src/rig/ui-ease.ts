// 数値の欄の下の半分「このキーから次まで」: 変わり方の札 5 つと、曲線の箱（ui-inspector.ts が置く）。仕様 docs/assetmaker/pro-ui-spec.md §4.1。
// 相手は、選んでいるキーの全部。選んでいなければ、選んだ骨の、今の時刻までの最後のキー（決まりは graph-model.ts の easeTargets）。
import './rig-inspector.css';
import { curveBox } from './curve-box.ts';
import { bendRefs, EASE_CHOICES, easeStateOf, easeTargets } from './graph-model.ts';
import { setEaseRefs } from './key-ops.ts';
import type { MotionGesture } from './motion-gesture.ts';
import type { AnyRef } from './pose-types.ts';
import type { Ease, RigAnimation } from './types.ts';
import { fieldEl, h, segEl } from './ui-motion-dom.ts';

const HELP = 'キーから次のキーまでの、動き方です。キーを選んでいる間は、選んだ物の全部に掛かります。選んでいなければ、今の時刻の手前のキーです。形は、丸い取っ手を引いて決めます（Shift で 45 度・矢印キーで 0.01 ずつ）';
const EASE_LABEL = 'キーの間の動き方を変える';

export interface EaseSection {
  readonly el: HTMLElement;
  /** 骨 bone（無ければ選んだキーだけ）の、時刻 t の分を出す。出す物が無ければ隠れる。 */
  draw(a: RigAnimation, picked: readonly AnyRef[], bone: string | null, t: number): void;
  dispose(): void;
}

export function easeSection(g: MotionGesture, history: (k: 'undo' | 'redo') => void): EaseSection {
  /** 今の相手。曲線を触っている間（取っ手をつかんだ・数を打ち始めた時から）は、触り始めた時の相手のまま（再生しながら直せるように）。 */
  let refs: readonly AnyRef[] = [];
  let held: readonly AnyRef[] | null = null;

  const field = fieldEl('このキーから次まで', null, HELP);
  const el = field.el;
  el.classList.add('ri-ease');
  el.dataset.focus = 'curve';
  el.dataset.rigCurve = ''; // タイムラインの「曲線…」（右クリックと「補間 ▾」）が探す目印
  el.tabIndex = -1;
  const state = h('output');
  field.head.append(state);
  const note = h('p', 'rm-note');
  const seg = segEl('キーの間の動き方', EASE_CHOICES.map((e) => ({ v: e.id, t: e.label })), (v) => {
    const to = refs;
    g.commit(EASE_LABEL, (a) => setEaseRefs(a, to, v as Ease));
  });
  seg.el.classList.add('ri-eases');
  const box = curveBox({
    preview(c) { held ??= refs; const to = held; g.preview((a) => bendRefs(a, to, c)); },
    commit(c) { const to = held ?? refs; held = null; g.commit(EASE_LABEL, (a) => bendRefs(a, to, c)); },
    cancel() { held = null; g.cancel(); },
    history,
  });
  el.append(seg.el, box.el, note);
  // 外から（タイムラインの「曲線…」）この欄へフォーカスが来たら、いちばん使う物へ渡す。マウスで来ると :focus-visible の印が出ず、何も起きていないように見えるので、フォーカスが動くまで欄を囲っておく
  el.addEventListener('focus', () => {
    if (!box.el.hidden) box.focus(); else seg.el.querySelector<HTMLElement>('button')?.focus();
    el.classList.add('is-here');
  });
  el.addEventListener('focusout', () => el.classList.remove('is-here'));

  return {
    el,
    draw(a, picked, bone, t) {
      const to = easeTargets(a, picked, bone, t);
      el.hidden = !bone && !to.picked;
      if (el.hidden) return;
      if (!held && !box.busy) refs = to.refs;
      const now = easeStateOf(a, refs), some = now !== null;
      field.text.textContent = some ? `このキーから次まで（${refs.length} 個）` : 'このキーから次まで';
      state.textContent = now && !now.ease ? now.label : '';
      seg.el.hidden = !some;
      seg.set(now?.ease ?? '');
      box.el.hidden = !now?.shape;
      if (now?.shape) box.set(now.shape);
      note.hidden = some;
      if (!some) {
        note.textContent = to.picked ? '絵と合図のキーには、キーの間の動き方はありません'
          : a.tracks.some((tr) => tr.bone === bone && tr.keys.length > 1) ? '今の時刻より前に、この骨のキーがありません' : 'キーを 2 つ打つと、間の動き方を選べます';
      }
    },
    dispose: () => box.dispose(),
  };
}
