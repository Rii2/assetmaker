// 右クリック（Shift+F10）の小窓と、「キーの間の動き方 ▾」の中身。押した所（指の下）に出す。
import { markSelected } from './timeline-model.ts';
import type { Mark } from './timeline-model.ts';
import type { AnyRef } from './pose-types.ts';
import { showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { h } from './ui-motion-dom.ts';
import type { TlClip } from './ui-timeline-clip.ts';
import { secText } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import type { TlEdit } from './ui-timeline-edit.ts';
import type { RowView } from './ui-timeline-marks.ts';
import type { TlRuler } from './ui-timeline-ruler.ts';

export interface TlMenu {
  /** 行の右クリック。mark = 当たった印。 */
  row(v: RowView, mark: Mark | null, e: MouseEvent, t: number): void;
  /** 目盛りの右クリック（t = 指した時刻）。 */
  ruler(e: MouseEvent, t: number): void;
  /** 選んでいるキーの小窓を、再生の線の所に出す（タイムライン全体にフォーカスがある時の Shift+F10）。 */
  picked(at: { x: number; y: number }, t: number): void;
  /** 「キーの間の動き方 ▾」。 */
  ease(from: HTMLElement): void;
  /** 窓を出す所を、画面の (x, y) に置いた目に見えない要素（窓を閉じると、フォーカスはタイムラインへ）。 */
  at(x: number, y: number): HTMLElement;
}

export function createMenu(ctx: TlCtx, edit: TlEdit, clip: TlClip, ruler: TlRuler, o: {
  /** 印の中身（口の形・絵・合図の名前など）を選ぶ窓を持つ行か。持つなら、その項目の字。 */
  valueLabel(v: RowView): string | null;
  value(v: RowView, mark: Mark): void;
  event(t: number): void;
}): TlMenu {
  const { keys, store } = ctx;
  const anchor = h('span', 'tl-at');
  anchor.tabIndex = -1;
  anchor.setAttribute('aria-hidden', 'true');
  anchor.addEventListener('focus', () => ctx.focus());
  ctx.el.append(anchor);
  const at = (x: number, y: number): HTMLElement => { anchor.style.left = `${x}px`; anchor.style.top = `${y}px`; return anchor; };
  /** 右クリックは指の下・キーから開いた時は、その要素の下。 */
  function under(e: MouseEvent): HTMLElement {
    if ((e as PointerEvent).pointerType === 'mouse' || !(e.target instanceof HTMLElement)) return at(e.clientX, e.clientY);
    const r = e.target.getBoundingClientRect();
    return at(r.left, r.bottom);
  }

  const sep: MenuItem = { label: '', run() { /* 区切り */ }, sep: true };
  const eventsOnly = (refs: readonly AnyRef[]): boolean => refs.length > 0 && refs.every((r) => r.kind === 'event');
  const del = (): MenuItem => ({ label: eventsOnly(keys.refs) ? '合図を消す' : 'キーを消す', danger: true, run() { edit.remove(); ctx.focus(); } });
  /** 補間するキーを選んでいる時だけ、前に区切りを付けて返す。 */
  const eases = (): MenuItem[] => { const list = edit.easeItems(); return list.length ? [sep, ...list] : []; };
  /** キーを選んでいれば、そのキーの操作も並べる（空いた所を押した時も）。 */
  function common(t: number): MenuItem[] {
    const a = ctx.anim(), s = clip.state(), now = a ? secText(ctx.now(a)) : '0', picked = keys.refs.length > 0;
    return [
      { label: picked ? 'コピー' : '今の姿勢をコピー', run: clip.copy },
      { label: `貼り付け（${s.ok ? `${now} 秒へ` : s.has ? '向きか型が違う' : 'コピーがまだ'}）`, disabled: !s.ok, run() { clip.paste(false); } }, // 押せない時は、その理由
      { label: '左右を入れ替えて貼り付け', disabled: !s.ok, run() { clip.paste(true); } },
      ...(picked ? [...eases(), sep, del()] : []),
      sep,
      { label: 'ここに合図を打つ', run() { o.event(t); } },
    ];
  }

  return {
    at,
    row(v, mark, e, t) {
      if (mark && !markSelected(mark, keys.ids)) edit.pick(mark, false);
      const text = mark && edit.only(mark) ? o.valueLabel(v) : null;
      showMenu(under(e), [...(text && mark ? [{ label: text, run() { o.value(v, mark); } }, sep] : []), ...common(t)], keys.refs.length ? 'キーの操作' : 'タイムラインの操作');
    },
    picked(p, t) { showMenu(at(p.x, p.y), common(t), 'キーの操作'); },
    ruler(e, t) {
      showMenu(under(e), [
        { label: 'ここを再生範囲の始めに', run() { ruler.setRange('from', t); } },
        { label: 'ここを再生範囲の終わりに', run() { ruler.setRange('to', t); } },
        ...(store.view.range ? [{ label: '再生範囲を消す', run: ruler.clearRange }] : []),
        sep,
        { label: 'ここに合図を打つ', run() { o.event(t); } },
      ], '時刻の操作');
    },
    ease(from) { if (keys.refs.length) showMenu(from, [...edit.easeItems(), sep, del()], 'キーの間の動き方'); },
  };
}
