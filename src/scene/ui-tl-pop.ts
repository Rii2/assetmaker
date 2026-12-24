// タイムラインの小窓: 目印（名前と時刻）・拍（速さ・ずれ・1 小節の拍）と、口・着替えのメニュー。見た目は「…」のメニュー（ui-a-kit.ts）とそろえる。仕様は docs/assetmaker/pro-ui-spec.md §10。
import { I_X, showMenu } from '../rig/ui-a-kit.ts';
import { swapLabel } from '../rig/slot-keys.ts';
import { MOUTH_SHAPES } from '../rig/types.ts';
import { BEAT_DEFAULT, BPM_MAX, BPM_MIN, moveMarker, removeMarker, renameMarker, setBeat, setBeatHere } from './markers.ts';
import type { SceneStore } from './store.ts';
import { layoutOf } from './timeline.ts';
import { SCENE_MAX_SECONDS, SCENE_NAME_MAX } from './types.ts';
import type { Beat } from './types.ts';
import { Form, h } from './ui-form.ts';
import { dropPickedMouth, moveSkinHere, pickedMouth, shapeMouth, sizeMouth, splitPickedMouth, startMouthHere } from './ui-tl-acts.ts';
import type { Say } from './ui-tl-acts.ts';
import { TAPS, addTap, tapBpm } from './ui-tl-model.ts';
import { canMoveEdge, isSmall } from './ui-tl-mouth.ts';

interface Body {
  /** 作品が変わった時に、値を入れ直す。false = 直す相手が無くなった（閉じる）。 */
  refresh(): boolean;
  /** 閉じる前に、書きかけの物を決める（Esc では呼ばない）。 */
  done?(): void;
}
let open: { name: string; close(ok: boolean): void } | null = null;
export const popName = (): string | null => open?.name ?? null;
/** 小窓を閉じる。開いていなければ false。 */
export function closePop(ok = true): boolean { if (!open) return false; open.close(ok); return true; }

/**
 * at の近くに小窓を開く。外を押す・名前の欄で Enter = 決めて閉じる、Esc = やめて閉じる（数は、Enter か離れた時に決まる）。
 * back = 閉じた後にフォーカスを戻す・keep = 押しても閉じない所（曲を流しながら直せるように）・opener = 開いたボタン。
 */
function showPop(store: SceneStore, at: DOMRect, name: string, back: () => void, make: (el: HTMLElement) => Body, keep = '', opener?: HTMLElement): void {
  closePop();
  const el = h('div', 'st-pop');
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', name);
  const body = make(el);
  document.body.append(el);
  const place = (): void => {
    const vw = document.documentElement.clientWidth; const vh = document.documentElement.clientHeight; const w = el.offsetWidth; const hh = el.offsetHeight;
    el.style.left = `${Math.max(8, Math.min(at.left, vw - w - 8))}px`;
    el.style.top = `${at.bottom + 4 + hh <= vh - 8 ? at.bottom + 4 : Math.max(8, at.top - 4 - hh)}px`;
  };
  const outside = (e: PointerEvent): void => { const t = e.target as Element; if (!el.contains(t) && !(keep && t.closest?.(keep))) me.close(true); };
  const off = store.subscribe(() => { if (!body.refresh()) me.close(false); });
  const me = {
    name,
    close(ok: boolean): void {
      if (open !== me) return;
      const inside = el.contains(document.activeElement);
      // 書きかけの数は、離れた時に決まる（やめる時は、先に open を外して受け取らない）
      if (ok) { if (inside) (document.activeElement as HTMLElement).blur(); body.done?.(); }
      open = null; off(); opener?.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', place);
      el.remove();
      if (inside) back();
    },
  };
  el.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey) return;
    e.stopPropagation(); // 小窓の中では、画面の近道キーを効かせない
    if (e.key === 'Escape') { e.preventDefault(); me.close(false); return; }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text') { e.preventDefault(); me.close(true); return; }
    if (e.key !== 'Tab') return;
    const all = [...el.querySelectorAll<HTMLElement>('button:not(:disabled), input')]; const to = e.shiftKey ? all[all.length - 1] : all[0];
    if (document.activeElement === (e.shiftKey ? all[0] : all[all.length - 1])) { e.preventDefault(); to?.focus(); }
  });
  open = me; opener?.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', place);
  place();
}
function headEl(text: string, close: () => void): HTMLElement {
  const r = h('div', 'st-pop-head'); const x = h('button', 'ra-ibtn st-x');
  x.type = 'button'; x.innerHTML = I_X; x.setAttribute('aria-label', '閉じる'); x.addEventListener('click', close);
  r.append(h('strong', undefined, text), x);
  return r;
}

/** 目印の名前と時刻。 */
export function markerPop(store: SceneStore, id: string, at: DOMRect, back: () => void): void {
  const cur = (): { t: number; name: string } | undefined => store.project.markers?.find((m) => m.id === id);
  let name: HTMLInputElement;
  showPop(store, at, '目印', back, (el) => {
    const f = new Form(el); let note: HTMLElement;
    f.build('marker', (q) => {
      q.add(headEl('目印', () => closePop()));
      name = q.add(h('input', 'ra-input')); name.type = 'text'; name.maxLength = SCENE_NAME_MAX; name.autocomplete = 'off'; name.value = cur()!.name; name.setAttribute('aria-label', '目印の名前');
      q.row(
        q.number('時刻', () => cur()?.t ?? 0, (v) => {
          if (!open) return;
          const p = store.project; const n = moveMarker(p, id, v);
          note.textContent = n === p && Math.abs(v - (cur()?.t ?? v)) > 0.5 / p.fps ? 'その時刻には、別の目印があります' : '';
          store.commit(n, '目印を動かす');
        }, { min: 0, max: Math.round(layoutOf(store.project).seconds * 100) / 100, step: 0.1, unit: '秒' }),
        q.button('消す', () => { closePop(false); store.commit(removeMarker(store.project, id), '目印を消す'); }),
      );
      note = q.note(''); note.setAttribute('role', 'status');
    });
    return { refresh() { if (!cur()) return false; f.build('marker', () => {}); return true; }, done() { store.commit(renameMarker(store.project, id, name.value), '目印の名前'); } };
  });
  name!.focus(); name!.select();
}

let tapRun = 0;
/** 拍の速さ・ずれ・拍子。曲を流しながら叩けるように、再生の帯と目盛りを押しても閉じない。chip = 「拍 120」の札。 */
export function beatPop(store: SceneStore, at: DOMRect, back: () => void, chip: HTMLElement): void {
  const b = (): Beat => store.project.beat ?? BEAT_DEFAULT;
  const set = (patch: Partial<Beat>, label: string): void => { if (open) store.commit(setBeat(store.project, patch), label); };
  let taps: number[] = []; let tapB: HTMLButtonElement;
  showPop(store, at, '拍', back, (el) => {
    const f = new Form(el); let note: HTMLElement;
    const tap = (now: number): void => {
      taps = addTap(taps, now);
      if (taps.length === 1) tapRun++;
      const bpm = tapBpm(taps);
      // 叩き続けている間は 1 手にまとめる
      if (bpm !== null) store.commit(setBeat(store.project, { bpm }), '拍の速さ', `job-tap-${tapRun}`);
      note.textContent = bpm === null ? `あと ${TAPS - taps.length} 回` : `速さは ${bpm}。続けて押すと、平均が落ち着きます`;
    };
    f.build('beat', (q) => {
      q.add(headEl('拍', () => closePop()));
      tapB = q.button('叩いて決める', () => {}, { cls: 'btn-secondary st-tap' });
      tapB.addEventListener('pointerdown', (e) => { if (e.button === 0) tap(e.timeStamp); });
      tapB.addEventListener('click', (e) => { if (e.detail === 0) tap(e.timeStamp); }); // キーで押した時
      q.row(q.number('速さ', () => b().bpm, (v) => set({ bpm: v }, '拍の速さ'), { min: BPM_MIN, max: BPM_MAX, step: 1, unit: 'BPM' }), tapB);
      note = q.note('曲に合わせて 4 回以上押すと、速さが決まります'); note.setAttribute('role', 'status');
      q.row(q.number('1 小節の拍', () => b().beats, (v) => set({ beats: v }, '1 小節の拍'), { min: 1, max: 16, step: 1, digits: 0 }));
      q.row(q.number('ずれ', () => b().offset, (v) => set({ offset: v }, '拍のずれ'), { min: 0, max: SCENE_MAX_SECONDS, step: 0.01, unit: '秒' }), q.button('ここを 1 拍目に', () => store.commit(setBeatHere(store.project, store.view.frame / store.project.fps), '1 拍目を決める'), { hint: '今の再生位置を、小節の頭にします' }));
      q.row(q.button('拍を消す', () => { closePop(false); store.commit(setBeat(store.project, null), '拍を消す'); }));
    });
    return { refresh() { if (!store.project.beat) return false; f.build('beat', () => {}); return true; } };
  }, '.sg-bar, .st-ruler', chip);
  tapB!.focus();
}

/** 選んでいる口の形・大きさ・分ける・消す。 */
export function mouthMenu(store: SceneStore, anchor: HTMLElement, say: Say): void {
  const m = pickedMouth(store); const k = m?.line.mouth[m.i];
  if (!m || !k) return;
  const now = k.shape ?? (k.tag === 'closed' ? 'n' : null);
  showMenu(anchor, [
    ...MOUTH_SHAPES.map((s) => { const name = swapLabel({ tag: s === 'n' ? 'closed' : 'open', shape: s }); return { label: s === now ? `${name}（今の形）` : name, disabled: s === now, run: () => shapeMouth(store, s) }; }),
    { label: '', sep: true, run() {} },
    { label: isSmall(k) ? 'ふつうに開く' : '小さく開く', disabled: k.tag === 'closed' || !k.shape, run: () => sizeMouth(store, !isSmall(k)) },
    { label: 'ここから始める', disabled: !canMoveEdge(m.line.mouth, m.i), run: () => startMouthHere(store, say) },
    { label: 'ここで分ける（S）', run: () => { splitPickedMouth(store, say); } },
    { label: '', sep: true, run() {} },
    { label: '消す', disabled: m.line.mouth.length < 2, run: () => dropPickedMouth(store, say) },
  ], '口の形');
}
/** 選んでいる着替えの時刻。remove は Delete と同じ物（panel.ts）。 */
export function skinMenu(store: SceneStore, anchor: HTMLElement, remove: () => void): void {
  showMenu(anchor, [{ label: '今の時刻へ動かす', run: () => moveSkinHere(store) }, { label: '消す', run: remove }], '着替え');
}
