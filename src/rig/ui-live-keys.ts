// 「演じる」欄のキー（仕様 docs/assetmaker/pro-ui-spec.md §5.4）: A I U E O = 口・Q W = かしげ・R = 録る／止める・Esc = やめる／閉じる。
// 欄が開いている間だけ。スタジオなどの同じ字のキーより先に、窓の捕まえる段で受けて止める（ほかは document で受けている）。
import { isEscape, isHoldKey, letterOf } from './ui-live-model.ts';
import type { Holds } from './ui-live-model.ts';

export interface KeyDeps {
  holds: Holds;
  /** 欄を閉じたら切れる。 */
  signal: AbortSignal;
  record(): void;
  escape(): void;
  /** 盤と、押している間だけ効くボタンに居る時の、矢印・Space・Enter。受けたら true。 */
  pad(e: KeyboardEvent, down: boolean): boolean;
}

/** 字を打つ所。選ぶ箱（select）は入れない: 細かさや機械を選んだすぐ後の R や A が、黙って箱に吸われないように（箱を開いている間は、ブラウザが字を渡してこない）。 */
const TYPING = 'input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"]), textarea, [contenteditable="true"], [contenteditable=""]';
/** 開いている間、Esc を先に渡す物（「?」の吹き出し・メニュー・確かめの窓・このアプリについて）。 */
const POPUPS = '.help-wrap.open .help-pop, [role="menu"]:not([hidden]), dialog[open], #about-pop:not([hidden])';
const popup = (doc: Document): boolean => [...doc.querySelectorAll(POPUPS)].some((x) => x.getClientRects().length > 0); // ほかの作業画面に隠れている物は数えない

/** win（主の窓か、配信用の窓）のキーを受ける。 */
export function listenKeys(win: Window, d: KeyDeps): void {
  const mine = new Set<string>(); // 受けたキー（離した時も、ほかへ渡さない）
  const on = <K extends 'keydown' | 'keyup' | 'blur'>(type: K, run: (e: WindowEventMap[K]) => void): void => win.addEventListener(type, run, { capture: true, signal: d.signal });
  const at = (e: KeyboardEvent): Element | null => { const t = e.target as Partial<Element> | null; return typeof t?.closest === 'function' ? t as Element : null; }; // 別の窓の要素は、この窓の Element ではない
  const take = (e: KeyboardEvent): void => { mine.add(e.code); e.preventDefault(); e.stopImmediatePropagation(); };

  on('keydown', (e) => {
    const target = at(e); const doc = win.document;
    if (target?.closest(TYPING)) return;
    if (isEscape(e)) {
      if (popup(doc)) return;
      take(e); if (!e.repeat) d.escape();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || doc.querySelector('dialog[open]') || target?.closest('[role="menu"]')) return;
    if (d.pad(e, true)) { take(e); return; }
    const k = letterOf(e);
    if (isHoldKey(k)) { take(e); if (!e.repeat) d.holds.press(e.code, k); } else if (k === 'r') { take(e); if (!e.repeat) d.record(); }
  });
  on('keyup', (e) => {
    d.holds.release(e.code); d.pad(e, false);
    if (mine.delete(e.code)) { e.preventDefault(); e.stopImmediatePropagation(); }
  });
  // 窓を離れると、離した知らせが来ない
  on('blur', (e) => { if (e.target === win) { d.holds.clear(); mine.clear(); } });
}
