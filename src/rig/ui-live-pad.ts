// 「手で」: 道具も許しも要らない盤。乗せて動かす = 顔の向き・押している間 = 目を閉じる・下のボタンかキー = 口とかしげ。仕様は docs/assetmaker/pro-ui-spec.md §5.2。
import { manualParams } from './live/manual.ts';
import { box, line } from './ui-live-dom.ts';
import type { LiveHub, LiveUse } from './ui-live-dom.ts';
import type { Hold, Holds } from './ui-live-model.ts';
import { h } from './ui-motion-dom.ts';

export interface PadUse extends LiveUse {
  /** 演じる値を 1 コマ進めて rig へ渡す（ステージの pose の前に呼ぶ）。 */
  step(dt: number): void;
  key(e: KeyboardEvent, down: boolean): boolean;
  focus(): void;
}

const HOLDS: readonly { id: Hold; key: string; text: string; label: string }[] = [
  { id: 'a', key: 'A', text: 'あ', label: '口を「あ」にする' }, { id: 'i', key: 'I', text: 'い', label: '口を「い」にする' }, { id: 'u', key: 'U', text: 'う', label: '口を「う」にする' },
  { id: 'e', key: 'E', text: 'え', label: '口を「え」にする' }, { id: 'o', key: 'O', text: 'お', label: '口を「お」にする' },
  { id: 'q', key: 'Q', text: '左へ', label: '首を左へかしげる' }, { id: 'blink', key: '', text: '目を閉じる', label: '目を閉じる' }, { id: 'w', key: 'W', text: '右へ', label: '首を右へかしげる' },
];
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** 矢印を押している間に、向きが動く速さ（1 秒あたり。1 = 真ん中から端まで）。短く押せば、小さく動く。 */
const SPEED = 3.5;
const unit = (v: number): number => Math.min(1, Math.max(-1, v));
const toward = (from: number, to: number, step: number): number => from + Math.min(step, Math.max(-step, to - from));

export function mountPad(hub: LiveHub, holds: Holds): PadUse {
  const el = box('手で'); el.classList.add('lv-hand');
  const pad = h('div', 'lv-pad'); pad.tabIndex = 0; pad.setAttribute('role', 'application');
  pad.setAttribute('aria-label', '顔の向きの盤。矢印キーで向き、スペースを押している間は目を閉じます');
  const dot = h('i', 'lv-dot'); dot.setAttribute('aria-hidden', 'true');
  const finger = matchMedia('(hover: none)').matches;
  const hint = line(finger ? 'ここを|なぞる' : 'ここで|マウスを|動かす', 'lv-pad-hint'); hint.setAttribute('aria-hidden', 'true');
  pad.append(hint, dot);
  const guide = line(finger ? 'なぞった方を|向きます' : '動かした方を|向きます。|押している間は、|目を閉じます', 'lv-pad-text');
  const top = h('div', 'lv-pad-row'); top.append(pad, guide);

  const buttons = new Map<Hold, HTMLButtonElement>(); const rows = [h('div', 'lv-keys'), h('div', 'lv-keys lv-keys-3')];
  for (const { id, key, text, label } of HOLDS) {
    const b = h('button', 'btn btn-secondary btn-sm lv-key'); b.type = 'button'; b.dataset.hold = id; b.setAttribute('aria-label', `${label}（押している間）`); b.setAttribute('aria-pressed', 'false');
    if (key) b.append(h('kbd', undefined, key));
    b.append(text); buttons.set(id, b); rows[key && !'QW'.includes(key) ? 0 : 1].append(b);
    const by = `button-${id}`; const off = (): void => holds.release(by);
    b.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; b.setPointerCapture(e.pointerId); holds.press(by, id); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'] as const) b.addEventListener(type, off);
    b.addEventListener('contextmenu', (e) => e.preventDefault()); // 指で長く押した時のメニュー
  }
  el.append(top, ...rows);

  let on = false; let spot = { x: 0, y: 0 }; let stick = { x: 0, y: 0 }; const arrows = new Set<string>(); let used = false;
  const place = (e: PointerEvent): void => {
    const r = pad.getBoundingClientRect(); if (!r.width || !r.height) return;
    spot = { x: unit(((e.clientX - r.left) / r.width) * 2 - 1), y: unit(((e.clientY - r.top) / r.height) * 2 - 1) }; used = true;
  };
  const rest = (): void => { spot = { x: 0, y: 0 }; };
  pad.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pad.setPointerCapture(e.pointerId); pad.focus({ preventScroll: true }); place(e);
    if (e.pointerType !== 'touch') holds.press('pad', 'blink'); // 指は、触れないと動かせない。目はボタンで閉じる
  });
  pad.addEventListener('pointermove', place);
  const up = (e: PointerEvent): void => { holds.release('pad'); if (e.pointerType === 'touch') rest(); };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
  pad.addEventListener('pointerleave', () => { holds.release('pad'); rest(); });
  pad.addEventListener('blur', () => arrows.clear());
  pad.addEventListener('contextmenu', (e) => e.preventDefault());

  const aim = (): { x: number; y: number } => ({ x: unit(spot.x + stick.x), y: unit(spot.y + stick.y) });
  const stop = (): void => { on = false; el.hidden = true; arrows.clear(); rest(); stick = { x: 0, y: 0 }; hub.rig.setManual(null); };
  return {
    el, busy: false, opening: false, cancel: () => false, stop,
    async start() { on = true; used = false; el.hidden = false; },
    step(dt) {
      if (!on) return;
      let x = 0; let y = 0; for (const k of arrows) { x += ARROWS[k][0]; y += ARROWS[k][1]; }
      stick = { x: toward(stick.x, unit(x), SPEED * dt), y: toward(stick.y, unit(y), SPEED * dt) };
      hub.rig.setManual(manualParams({ ...aim(), blink: holds.has('blink'), mouth: holds.mouth, tilt: holds.tilt }));
    },
    paint() {
      if (!on) return;
      const { x, y } = aim(); dot.style.left = `${50 + x * 50}%`; dot.style.top = `${50 + y * 50}%`;
      pad.classList.toggle('lv-shut', holds.has('blink')); hint.hidden = used || arrows.size > 0;
      for (const [id, b] of buttons) { const v = String(holds.has(id)); if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v); }
    },
    key(e, down) {
      const t = document.activeElement; const press = e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter';
      if (!on) return false;
      if (!down) { arrows.delete(e.code); return false; }
      if (t === pad && e.code in ARROWS) { arrows.add(e.code); return true; }
      const id = t === pad && e.code === 'Space' ? 'blink' : press && t instanceof HTMLElement && el.contains(t) ? t.dataset.hold as Hold | undefined : undefined;
      if (!id) return false;
      if (!e.repeat) holds.press(e.code, id);
      return true;
    },
    focus() { pad.focus({ preventScroll: true }); },
  };
}
