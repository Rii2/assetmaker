// タイムラインのキー。フォーカスがタイムラインの中か、ステージの中（と、ステージを押した後の body）にある時だけ受ける。
// 文字を打つ所・小窓・ダイアログの中では受けない。演じる欄など、先に受けて止めた物（defaultPrevented）には手を出さない。
import { typingIn } from './ui-timeline-ctx.ts';
import { cardOpen } from './ui-timeline-pop.ts';

export interface KeyActs {
  /** キーか関節を引いている・四角で選んでいる最中か（目盛りを引いている間は入らない。引きながら M で合図を打てる）。 */
  busy(): boolean;
  all(): void;
  copy(): void;
  cut(): void;
  /** 貼る物が無ければ false（画像の貼り付けなど、いつもの動きに任せる）。 */
  paste(mirror: boolean): boolean;
  duplicate(): void;
  /** 消す物が無ければ false。 */
  remove(): boolean;
  range(side: 'from' | 'to'): void;
  event(): void;
  graph(): void;
  zoom(dir: 1 | -1): void;
  /** 始め・終わりの時刻へ。 */
  jump(to: 'start' | 'end'): void;
  /** 前後のキーの時刻へ（←→）。 */
  step(dir: -1 | 1): void;
  /** 選んだキーを 1 コマずらす（Shift+←→）。選んでいなければ false。 */
  nudge(dir: -1 | 1): boolean;
  /** 引いている最中ならやめる・そうでなければ選びを外す。どちらも無ければ false。 */
  escape(): boolean;
}

/** 引いている最中は、受けた事にして何もしないキー（Ctrl と一緒の物・そのままの物）。途中の姿が、別の 1 手に混ざらないように。やめる = Esc・元に戻す = Ctrl+Z・拡大と再生範囲は効く。 */
const HELD_CTRL: ReadonlySet<string> = new Set(['a', 'c', 'x', 'v', 'd']);
const HELD: ReadonlySet<string> = new Set(['Delete', 'Backspace', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'm', 'g', 'Tab', 'Enter']); // Tab と Enter = 引いたまま、ほかのボタンや長さの欄へ移って決めない
/** 選んでいる字があるか（ページの字のコピーを奪わない）。 */
const textPicked = (): boolean => { const s = document.getSelection(); return !!s && !s.isCollapsed && s.toString().trim() !== ''; };

/**
 * ready = 受けてよい時か（スタジオで、動きを開いていて、見えている）。戻り値で外す。
 * 枠の「元に戻す」（document）より先に登録するので、こちらが受けた物は defaultPrevented で伝わる。
 */
export function bindKeys(tl: HTMLElement, act: KeyActs, ready: () => boolean): () => void {
  const root = tl.closest('.rg-root') ?? tl;
  /** 最後に押した所が、ステージの中か（body にフォーカスがある時に見る。まだ押していなければ true）。 */
  let near = true;
  const onDown = (e: PointerEvent): void => { near = root.contains(e.target as Node); };

  function run(e: KeyboardEvent, inside: boolean): boolean {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key, ctrl = e.ctrlKey || e.metaKey;
    if (!e.altKey && (ctrl ? HELD_CTRL : HELD).has(k) && act.busy()) return true;
    if (ctrl) {
      if (e.altKey || (e.shiftKey && k !== 'v')) return false;
      if (k === 'c') { if (textPicked()) return false; act.copy(); return true; }
      if (!'axvd'.includes(k)) return false;
      if (e.repeat) return true; // 押しっぱなしで、何度も貼らない
      if (k === 'v') return act.paste(e.shiftKey);
      (k === 'a' ? act.all : k === 'x' ? act.cut : act.duplicate)();
      return true;
    }
    if (e.altKey) return false;
    switch (k) {
      case 'Delete': case 'Backspace': return act.remove() || inside;
      case 'Escape': return act.escape();
      case 'Home': act.jump('start'); return true;
      case 'End': act.jump('end'); return true;
      case '+': case '=': act.zoom(1); return true;
      case '-': case '_': act.zoom(-1); return true;
      case 'ArrowLeft': case 'ArrowRight': {
        if (!inside) return false; // ステージの中では、選んだ骨を回すキー
        const dir = k === 'ArrowLeft' ? -1 : 1;
        if (!e.shiftKey || !act.nudge(dir)) act.step(dir);
        return true;
      }
      case 'i': case 'o': case 'm': case 'g': {
        if (!e.repeat) { if (k === 'm') act.event(); else if (k === 'g') act.graph(); else act.range(k === 'i' ? 'from' : 'to'); }
        return true;
      }
      default: return false;
    }
  }
  function onKey(e: KeyboardEvent): void {
    const t = e.target as Element | null;
    if (e.defaultPrevented || e.isComposing || typingIn(t) || !ready()) return;
    const inside = !!t && tl.contains(t), body = t === document.body || t === document.documentElement;
    if (!inside && !(body ? near : !!t && root.contains(t))) return;
    if (document.querySelector('dialog[open]') || cardOpen() || t?.closest('[role="dialog"], [role="menu"]')) return;
    if (run(e, inside)) { e.preventDefault(); if (inside) e.stopPropagation(); }
  }
  tl.addEventListener('keydown', onKey);
  const onDoc = (e: KeyboardEvent): void => { if (!tl.contains(e.target as Node)) onKey(e); };
  document.addEventListener('keydown', onDoc);
  document.addEventListener('pointerdown', onDown, true);
  return () => {
    tl.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onDoc);
    document.removeEventListener('pointerdown', onDown, true);
  };
}
