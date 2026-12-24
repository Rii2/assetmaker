// 配信用の窓: 中身の無い小窓に canvas を 1 枚だけ置き、ステージの絵を写す（ctx.mirrorTo）。仕様は docs/assetmaker/pro-ui-spec.md §5.5。
// 閉じるのは、演じるのを止めた時・主の窓を閉じた時・小窓の側で閉じられた時（見つけて、ボタンを戻す）。
import { button, folder, note, row } from './ui-live-dom.ts';
import type { LiveHub } from './ui-live-dom.ts';
import { BACKS } from './ui-live-model.ts';
import type { LiveBack } from './ui-live-model.ts';
import { fieldEl, segEl } from './ui-motion-dom.ts';

const TITLE = 'アセットメーカー（配信用）';
const HELP = '配信ソフトの「ウィンドウキャプチャ」で、この窓を取り込みます。緑か青を選ぶと、配信ソフトの「クロマキー」で背景を抜けます。透明は、窓の取り込みでは黒く写ることがあります。この画面か小窓を、最小化するか、ほかの窓で全部隠すと、絵が止まることがあります';

export interface LiveWindow {
  readonly el: HTMLElement;
  /** 小窓の側で閉じられていないかを見る（1 コマごと）。 */
  paint(): void;
  close(): void;
}

/** opened = 窓を開いた時（同じキーを効かせる）。 */
export function mountWindow(hub: LiveHub, opened: (win: Window) => void): LiveWindow {
  const { el, body } = folder('配信用の窓'); const toggle = button('窓を開く'); const tell = note();
  const seg = segEl('配信用の窓の背景', BACKS.map((b) => ({ v: b.id, t: b.name })), (v) => { hub.save({ back: v as LiveBack }); seg.set(v); paste(); });
  seg.set(hub.prefs.back);
  body.append(fieldEl('背景', seg.el, HELP).el, row(toggle), tell.el);

  let win: Window | null = null; let canvas: HTMLCanvasElement | null = null; let off: (() => void) | null = null;

  /** 背景の色で写し直す。 */
  function paste(): void {
    if (!canvas) return;
    off?.(); off = hub.ctx.mirrorTo?.(canvas, BACKS.find((b) => b.id === hub.prefs.back)!.color) ?? null;
  }
  function gone(): void {
    if (!win) return;
    off?.(); off = null; canvas = null; win = null; toggle.textContent = '窓を開く';
  }
  function close(): void { const w = win; gone(); w?.close(); }
  function open(): void {
    let w: Window | null = null;
    try { w = window.open('', '', 'popup,width=720,height=720'); } catch { /* 下で断る */ }
    if (!w) { tell.say('窓を開けませんでした。|ブラウザの設定で、|ポップアップを許してください', true); return; }
    const doc = w.document; doc.title = TITLE; doc.documentElement.lang = 'ja';
    doc.body.style.cssText = 'margin:0;overflow:hidden';
    const c = doc.createElement('canvas'); c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block'; c.setAttribute('aria-label', '演じているキャラクター'); c.setAttribute('role', 'img');
    doc.body.append(c);
    win = w; canvas = c; toggle.textContent = '窓を閉じる'; tell.say(null); paste(); opened(w);
    w.addEventListener('pagehide', () => { if (win === w) close(); }); // 小窓を読み直した時（F5）も来る。中身は消えているので、白い窓を残さず閉じる
  }
  toggle.addEventListener('click', () => { if (win && !win.closed) close(); else { gone(); open(); } });
  return { el, close, paint() { if (win?.closed) gone(); } };
}
