// タイムラインの部品（ui-timeline-*.ts）が共通で使う物: 部品に渡す物の形と、小さな DOM の道具。計算は timeline-*.ts。
import { TRACK_PAD } from './timeline-model.ts';
import type { Mark } from './timeline-model.ts';
import type { AnyRef } from './pose-types.ts';
import type { Ease, RigAnimation, RigFamily, RigStore, RigView } from './types.ts';
import { h } from './ui-motion-dom.ts';
import type { RigActions, RigGuideStore, RigKeySelection, RigStage } from './ui-types.ts';

export const EASES: readonly { id: Ease; label: string }[] = [
  { id: 'inOut', label: 'なめらか' }, { id: 'linear', label: '等速' }, { id: 'in', label: 'ゆっくり始まる' }, { id: 'out', label: 'ゆっくり終わる' }, { id: 'step', label: '切り替え' },
];

/** 部品に渡す物。組み立てるのは ui-timeline.ts。 */
export interface TlCtx {
  readonly store: RigStore;
  readonly stage: RigStage;
  readonly actions: RigActions;
  /** 選んでいるキー（数値の欄・グラフと共通）。 */
  readonly keys: RigKeySelection;
  readonly guide: RigGuideStore | null;
  save(blob: Blob, filename: string): void;
  /** いちばん外の要素（.tl）。操作の後の、フォーカスの戻り先。 */
  readonly el: HTMLElement;
  view(): RigView;
  family(): RigFamily;
  /** 直している動き（引いている間は、引いた後の中身）。自分の動きを開いていなければ null。 */
  anim(): RigAnimation | null;
  /** 見えている中身が、まだ積んでいない仮の姿か。store.previewing は、引くのをやめて元の中身に戻した後も true のままの事があるので、中身で見る。 */
  loose(): boolean;
  /** 今の時刻（吸着した物）。キーを打つ・貼る所。 */
  now(a: RigAnimation): number;
  /** 合図を直す前に必ず通す: 自分の合図がまだ無い動きなら、見えている自動の合図を写した物（1 つ直しただけで、ほかの自動の合図が消えないように）。 */
  own(a: RigAnimation): RigAnimation;
  /** 1 手積んで、すぐ描き直す。refs を渡せば、選びも替える。 */
  commit(next: RigAnimation, label: string, refs?: readonly AnyRef[]): void;
  focus(): void;
  /** 読み上げだけの知らせ。 */
  say(text: string): void;
}
/** refs に合図があれば、直す前に自分の合図へ写す。 */
export const withOwn = (ctx: TlCtx, a: RigAnimation, refs: readonly AnyRef[]): RigAnimation => (refs.some((r) => r.kind === 'event') ? ctx.own(a) : a);

/** 引いている間の、印の仮の置き場所（ids = 引き始めた時に選んでいた物）。 */
export interface Ghost { readonly ids: ReadonlySet<string>; to(m: Mark): number }

// ---- DOM の小さな道具 -------------------------------------------------------------------------------
const frac = (t: number, dur: number): number => (dur > 0 ? Math.min(1, Math.max(0, t / dur)) : 0);
/** 帯の中の、時刻 t の左の位置。 */
export const leftAt = (t: number, dur: number): string => `calc(${TRACK_PAD}px + (100% - ${TRACK_PAD * 2}px) * ${frac(t, dur)})`;
/** 帯の中の、from から to までの幅。 */
export const widthAt = (from: number, to: number, dur: number): string => `calc((100% - ${TRACK_PAD * 2}px) * ${Math.max(0, frac(to, dur) - frac(from, dur))})`;
export const fmtSec = (t: number): string => t.toFixed(2);
/** 画面の文に出す秒（2 桁まで・後ろの 0 は出さない）。 */
export const secText = (t: number): string => String(Math.round(t * 100) / 100);

const svg = (body: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
export const ICON = {
  chev: svg('<path d="M9 6l6 6-6 6" />'),
  plus: svg('<path d="M12 5v14M5 12h14" />'),
  more: svg('<circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" />'),
  close: svg('<path d="M6 6l12 12M18 6 6 18" />'),
  flag: svg('<path d="M5 21V4h13l-3.5 4.5L18 13H5" />'),
} as const;
/** 絵だけの小さなボタン（見出しの ＋・… など）。 */
export function iconBtn(cls: string, icon: string, label: string): HTMLButtonElement {
  const b = h('button', cls);
  b.type = 'button';
  b.innerHTML = icon;
  b.setAttribute('aria-label', label);
  b.title = label;
  return b;
}
export function press(b: HTMLElement, on: boolean): void { b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); }
/** 文字を打つ所か（キーを取らない）。つまみ（再生の帯の時刻）は字を打たないので、数えない。 */
export const typingIn = (t: EventTarget | null): boolean => t instanceof Element && t.closest('input:not([type="range"]), select, textarea, [contenteditable]') !== null;
