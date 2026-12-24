// 数を直す小さな部品: 数を打つ欄（numField）と、横に引くつまみ（slider）。store を知らない（値と知らせだけ）。
// 欄は、全角の数字と単位を受ける・上下の矢印で増やす・Enter か、ほかを押すと決まる・Esc で元へ戻る。Enter と Esc では欄を離れるので、
// 続けて Space（再生）や , .（コマ送り）が効く（タイムラインの長さの欄と同じ）。
// 数値の欄（ui-inspector.ts）と、曲線の箱（curve-box.ts）が使う。見た目は rig-inspector.css の nf-。
import './rig-inspector.css';
import { parseNum } from './graph-model.ts';
import { historyKey } from './panel-model.ts';
import { h } from './ui-motion-dom.ts';

/** 値の知らせ。引いている間・矢印を押している間は preview、離したら commit（= 元に戻す 1 回分）、やめたら cancel。 */
export interface ValueEvents {
  /** 触り始めた（字を打ち始めた・矢印を押した・引き始めた）。 */
  begin?(): void;
  /** 実際に入った値（範囲や可動域で止めた後）を返す。 */
  preview(v: number): number;
  commit(v: number): void;
  cancel(): void;
  /** 打ちかけの字が無い時の Ctrl+Z・Ctrl+Y（欄の中では、枠の「元に戻す」が効かないので）。 */
  history?(k: 'undo' | 'redo'): void;
}
export interface NumFieldOptions extends ValueEvents {
  /** 読み上げの名前。 */
  label: string;
  /** 欄の中の左の字（x1 など）と、右の字（° ・ %）。 */
  prefix?: string;
  unit?: string;
  format(v: number): string;
  /** 上下の矢印 1 回分（Shift で 10 倍・Alt で 0.1 倍）。 */
  step: number;
}
interface Pending {
  /** 打ちかけの字・矢印の途中を、今すぐ決める（ほかの骨・ほかの時刻へ移る前に）。 */
  flush(): void;
  /** 打ちかけの字・矢印の途中を捨てる。 */
  drop(): void;
}
export interface NumField extends Pending {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  /** 打ちかけ・矢印の途中か。 */
  readonly busy: boolean;
  /** 今の値を出す。打ちかけの字は消さない。 */
  set(v: number): void;
}

/** 矢印キー 1 回で足す量（矢印でなければ 0）。sideways = 左右の矢印も受ける。 */
export const arrowStep = (e: KeyboardEvent, step: number, sideways = false): number => {
  const dir = e.key === 'ArrowUp' || (sideways && e.key === 'ArrowRight') ? 1 : e.key === 'ArrowDown' || (sideways && e.key === 'ArrowLeft') ? -1 : 0;
  return dir * step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
};
/** 0.1 を足し続けた時の端数を落とす。 */
const tidyNum = (v: number): number => Math.round(v * 1e4) / 1e4 || 0;

export function numField(o: NumFieldOptions): NumField {
  const el = h('label', 'nf');
  const input = h('input', 'nf-in');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', o.label);
  const side = (cls: string, text: string): HTMLElement => { const s = h('span', cls, text); s.setAttribute('aria-hidden', 'true'); return s; };
  if (o.prefix) el.append(side('nf-pre', o.prefix));
  el.append(input);
  if (o.unit) el.append(side('nf-unit', o.unit));

  let now = 0;
  /** 欄に出した字。input.value がこれと違えば、打ちかけ。 */
  let shown = '';
  /** 矢印の途中（from = 押し始めた時の値）。 */
  let nudge: { from: number; v: number } | null = null;
  let typing = false;
  /** 入ってきた直後・矢印やほかの所で値が替わった直後。次に押した時は、押した所ではなく全部を選ぶ（続けて打っても、前の数の途中に混ざらない）。 */
  let fresh = false;
  const pickAll = (): void => { input.select(); fresh = true; };
  const back = (): void => { input.value = shown; typing = false; };
  const show = (v: number): void => { now = v; shown = o.format(v); back(); };
  const endNudge = (): void => {
    if (!nudge) return;
    const { from, v } = nudge;
    nudge = null;
    if (v === from) o.cancel(); else o.commit(v);
  };
  /** 途中の物を決める。出ている数と同じ数（-20.0 の所に -20 も）を打った時は、Enter なら今の値で決める（動かさずにキーを打てる）・ほかを押しただけなら何もしない（打ち直して戻しただけかもしれない）。 */
  const settle = (enter = false): void => {
    if (nudge) { endNudge(); return; }
    const typed = typing || input.value !== shown ? parseNum(input.value) : null, v = typed === null || typed !== parseNum(shown) ? typed : enter ? now : null;
    back(); // 空・文字は元へ。数なら、決まった後の値が set で来る
    if (v !== null) o.commit(v);
  };

  input.addEventListener('input', () => { if (!typing) { typing = true; o.begin?.(); } });
  input.addEventListener('keydown', (e) => {
    fresh = false;
    if (e.isComposing || e.keyCode === 229) return; // 変換を決める Enter
    const hist = historyKey(e);
    if (hist) {
      e.preventDefault();
      e.stopPropagation();
      endNudge();
      if (input.value !== shown) back(); else o.history?.(hist);
      pickAll();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter') { e.preventDefault(); settle(true); input.blur(); return; }
    if (e.key === 'Escape') {
      if (!nudge && input.value === shown) return;
      e.preventDefault();
      e.stopPropagation();
      if (nudge) { show(nudge.from); nudge = null; o.cancel(); } else back();
      input.blur();
      return;
    }
    const by = arrowStep(e, o.step);
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    if (!nudge) { o.begin?.(); nudge = { from: now, v: now }; }
    nudge.v = o.preview(tidyNum((parseNum(input.value) ?? now) + by));
    show(nudge.v);
    pickAll();
  });
  input.addEventListener('keyup', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') endNudge(); });
  input.addEventListener('blur', () => settle());
  // 押したら全部を選ぶ（そのまま打てば入れ替わる）。もう 1 度押すと、押した所にカーソルが立つ・一部をなぞって選んだ時は、そのまま
  input.addEventListener('focus', pickAll);
  input.addEventListener('mouseup', (e) => {
    if (!fresh) return;
    fresh = false;
    e.preventDefault();
    if (input.selectionStart === input.selectionEnd) input.select();
  });
  return {
    el, input,
    get busy() { return typing || nudge !== null; },
    set(v) {
      const busy = input.value !== shown && !nudge;
      now = v;
      shown = o.format(v);
      if (busy || input.value === shown) return;
      input.value = shown;
      if (document.activeElement === input) pickAll();
    },
    flush: () => settle(),
    drop() { nudge = null; back(); },
  };
}

export interface SliderOptions extends ValueEvents {
  label: string;
  /** 引いた時の値の刻みと、矢印 1 回分（Shift で 10 倍・Alt で 0.1 倍）。 */
  step: number;
  /** 読み上げの値（単位つき）。 */
  text(v: number): string;
}
export interface Slider extends Pending {
  readonly el: HTMLInputElement;
  set(v: number, lo: number, hi: number): void;
}
/** 横に引くつまみ。共通の input[type=range] の見た目のまま、Esc で戻る・矢印の 1 押しずつではなく離した時に 1 手、にした物。 */
export function slider(o: SliderOptions): Slider {
  const el = h('input', 'nf-range');
  el.type = 'range';
  el.step = 'any';
  el.setAttribute('aria-label', o.label);
  let now = 0, lo = 0, hi = 1, raf = 0;
  /** 動かしている途中（from = 触る前の値・want = 指の所の値・v = 実際に入った値）。 */
  let move: { from: number; want: number; v: number } | null = null;
  /** 指で押さえている間。やめた（Esc）後は、離すまで動かさない。 */
  let held = false, dead = false;
  const paint = (v: number): void => {
    el.value = String(v);
    el.style.setProperty('--fill', `${hi > lo ? Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100)) : 0}%`);
    el.setAttribute('aria-valuetext', o.text(v));
  };
  /** 次のコマの予定を取りやめる。 */
  const skip = (): void => { cancelAnimationFrame(raf); raf = 0; };
  const tell = (): void => {
    skip();
    if (!move) return;
    move.v = o.preview(move.want);
    paint(move.v);
  };
  /** 引いている間は、1 コマに 1 回へまとめて見せる（soon）。 */
  const go = (v: number, soon: boolean): void => {
    if (!move) { o.begin?.(); move = { from: now, want: now, v: now }; }
    move.want = v;
    if (!soon) tell(); else if (!raf) raf = requestAnimationFrame(tell);
  };
  const end = (): void => {
    dead = false;
    if (raf) tell();
    if (!move) return;
    const { from, v } = move;
    move = null;
    now = v;
    if (v === from) o.cancel(); else o.commit(v);
  };
  const stop = (): void => {
    skip();
    if (!move) return;
    now = move.from;
    move = null;
    dead = held;
    paint(now);
    o.cancel();
  };
  el.addEventListener('pointerdown', () => { held = true; });
  // 離した時の change は pointerup の後に来る（元の値へ戻して離すと来ない）ので、1 拍おいてまとめて閉じる
  const release = (): void => { held = false; window.setTimeout(end, 0); };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('input', () => {
    if (dead) { paint(now); return; }
    go(Math.min(hi, Math.max(lo, tidyNum(Math.round(Number(el.value) / o.step) * o.step))), true);
  });
  el.addEventListener('change', () => { if (!held) end(); });
  el.addEventListener('blur', () => { held = false; end(); });
  el.addEventListener('keydown', (e) => {
    const hist = historyKey(e);
    if (hist) { e.preventDefault(); e.stopPropagation(); if (!held) { end(); o.history?.(hist); } return; }
    if (e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') { if (!move) return; e.preventDefault(); e.stopPropagation(); stop(); return; }
    const by = arrowStep(e, o.step, true);
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    if (!held) go(tidyNum((move?.v ?? now) + by), false);
  });
  el.addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow') && !held) end(); });
  return {
    el,
    set(v, min, max) {
      if (move || held) return;
      now = v;
      if (min !== lo || max !== hi) { lo = min; hi = max; el.min = String(lo); el.max = String(hi); }
      paint(v);
    },
    flush: end,
    drop() { skip(); move = null; paint(now); },
  };
}
