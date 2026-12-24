// 口の行と絵の行の、値を選ぶ小さな窓: 口の形・絵の差し替え・透明度・描く順。キーを打つのは slot-keys.ts。
// 選んでいる間は preview で絵に出し、決めた時に 1 手。
import { sampleAnimation } from './anim.ts';
import { allSlots, slotKey, slotLabel, slotPoseOf, slotsBackToFront, slotZ } from './family.ts';
import { deleteRefs, refId } from './key-ops.ts';
import { sameWant } from './key-split.ts';
import { keepStart, snapMotionTime } from './motion-edit.ts';
import type { AnyRef, SlotRowKind } from './pose-types.ts';
import { heldTime, setAlpha, setSwap, setZ, slotKeys, swapAt, swapLabel } from './slot-keys.ts';
import { SLOT_KIND_LABEL, zStep } from './timeline-lanes.ts';
import type { Depth } from './timeline-lanes.ts';
import { pruneSelection } from './timeline-model.ts';
import { MOUTH_SHAPES } from './types.ts';
import type { RigAnimation, SlotDef, SlotWant } from './types.ts';
import { showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { fieldEl, h, rangeEl, segEl } from './ui-motion-dom.ts';
import { slider } from './ui-num-field.ts';
import { secText } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import { openCard } from './ui-timeline-pop.ts';

export type SlotRef = Extract<AnyRef, { kind: SlotRowKind }>;
export interface TlSlots {
  /** 今の時刻に口の形を打つ（形を選ぶ窓）。 */
  addMouth(from: HTMLElement): void;
  /** パーツと種類を選んで、今の時刻に絵のキーを 1 つ打つ窓。 */
  add(from: HTMLElement): void;
  /** 選んであるキー r の値を選び直す窓（同じ行で選んでいる物ぜんぶに効く）。 */
  edit(r: SlotRef, from: HTMLElement, back: () => void): void;
}
interface Choice { label: string; want: SlotWant }
const SHAPES: readonly Choice[] = MOUTH_SHAPES.map((shape) => ({ label: swapLabel({ shape }), want: { shape } }));
const KINDS: readonly SlotRowKind[] = ['swap', 'alpha', 'z'];
/** 100% がどちらの端か迷わないように、両端に言葉を添える。 */
const pct = (v: number): string => `${Math.round(v * 100)}%${v <= 0 ? '（見えない）' : v >= 1 ? '（くっきり）' : ''}`;

/** show = 行を開いて見せる（足した物が、畳んだ中に入ったままにならないように）。 */
export function createSlots(ctx: TlCtx, show: (rowId: string) => void): TlSlots {
  const { store, actions, keys } = ctx;
  /** 絵のキーを足す窓の、前に選んだ物。 */
  let last: { slot: string; kind: SlotRowKind } = { slot: '', kind: 'swap' };

  const defOf = (slot: string): SlotDef | undefined => allSlots(store.character).find((d) => slotKey(d) === slot);
  const nameOf = (slot: string): string => { const d = defOf(slot); return d ? slotLabel(store.template, d) : slot.replace(/^@/, ''); };
  /** そのスロットに出せる絵（口は、形が先）。 */
  function choices(slot: string): Choice[] {
    const c = store.character, d = defOf(slot), names = [...new Set((c && d ? c.slots[d.id]?.variants ?? [] : []).map((v) => v.name).filter((n) => n !== ''))];
    const own = names.map((pick): Choice => ({ label: pick, want: { pick } }));
    return slot === 'mouth' ? [...SHAPES, ...own] : [...own, { label: '出さない', want: { pick: null } }, { label: 'そのまま（いつもの絵）', want: {} }];
  }
  /** 今の動きを直して 1 手。変わらなければ false。 */
  function apply(label: string, run: (a: RigAnimation) => RigAnimation, refs?: (a: RigAnimation) => readonly AnyRef[]): boolean {
    const a = ctx.anim(), next = a && run(a);
    if (!a || !next || next === a) return false;
    ctx.commit(next, label, refs?.(next) ?? [...pruneSelection(next, new Map(keys.refs.map((r) => [refId(r), r]))).values()]);
    return true;
  }
  const refAt = (kind: SlotRowKind, slot: string, t: number): SlotRef => ({ kind, slot, t });

  // ---- 描く順 ----
  /** 時刻 t の重なり（奥 → 手前）。 */
  function depths(a: RigAnimation, t: number): Depth[] {
    const c = store.character;
    if (!c) return [];
    const pose = sampleAnimation(a, t);
    return slotsBackToFront(c, store.template).filter((d) => (c.slots[d.id]?.variants.length ?? 0) > 0)
      .map((d, i) => ({ slot: slotKey(d), z: slotZ(c, store.template, d.id) + (slotPoseOf(pose, d)?.z ?? 0), i })).sort((x, y) => x.z - y.z || x.i - y.i);
  }
  const zAt = (a: RigAnimation, slot: string, t: number): number => { const d = defOf(slot); return (d && slotPoseOf(sampleAnimation(a, t), d)?.z) ?? 0; };
  const alphaAt = (a: RigAnimation, slot: string, t: number): number => { const d = defOf(slot); return (d && slotPoseOf(sampleAnimation(a, t), d)?.alpha) ?? 1; };
  /** 手前へ・奥へ のボタンと、今どこに居るかの字。step を押すたびに set（新しい足し分）を呼ぶ。 */
  function depthEl(get: () => { a: RigAnimation; t: number } | null, slot: string, set: (z: number) => void): { el: HTMLElement; sync(): void } {
    const box = h('div', 'tl-depth'), row = h('div', 'tl-card-btns'), where = h('p', 'tl-card-note');
    const btn = (text: string, run: () => void): HTMLButtonElement => { const b = h('button', 'btn btn-secondary btn-sm', text); b.type = 'button'; b.addEventListener('click', run); return b; };
    const go = (dir: 1 | -1) => (): void => { const at = get(); if (at) { const now = zAt(at.a, slot, at.t), s = zStep(depths(at.a, at.t), slot, now, dir); if (s.over !== null) set(s.z); } };
    const near = btn('手前へ', go(1)), far = btn('奥へ', go(-1)), home = btn('もとの順', () => set(0));
    row.append(near, far, home);
    where.setAttribute('aria-live', 'polite');
    box.append(row, where);
    return {
      el: box,
      sync() {
        const at = get();
        if (!at) return;
        const list = depths(at.a, at.t), i = list.findIndex((d) => d.slot === slot), z = zAt(at.a, slot, at.t);
        near.disabled = zStep(list, slot, z, 1).over === null;
        far.disabled = zStep(list, slot, z, -1).over === null;
        home.disabled = z === 0;
        where.textContent = i < 0 ? 'このパーツには、まだ絵がありません' : i === 0 ? 'いちばん奥' : `「${nameOf(list[i - 1].slot)}」のすぐ手前${i === list.length - 1 ? '（いちばん手前）' : ''}`;
      },
    };
  }

  // ---- 口 ----
  function addMouth(from: HTMLElement): void {
    const a = ctx.anim();
    if (!a) return;
    const cur = swapAt(a, 'mouth', heldTime(a, ctx.now(a)));
    showMenu(from, choices('mouth').map((c): MenuItem => ({
      label: (cur && sameWant(cur, c.want) ? '✓ ' : '') + c.label,
      run() {
        const now = ctx.anim();
        if (!now) return;
        const t = heldTime(now, ctx.now(now));
        if (!apply('口の形を打つ', (x) => setSwap(x, 'mouth', t, c.want), () => [refAt('swap', 'mouth', t)])) actions.toast(`この時刻は、もう「${c.label}」の口です`);
        ctx.focus();
      },
    })), `${secText(ctx.now(a))} 秒の口の形`);
  }

  // ---- 選んであるキーを直す ----
  /** 直したのが絵で分かるように、そのキーが効いている時刻へ（もう効いている所に止まっていれば、動かさない）。 */
  function look(a: RigAnimation, r: SlotRef): void {
    const now = ctx.now(a), past = now >= r.t - 1e-6;
    const there = r.kind === 'alpha' ? past && now <= r.t + 1e-6 : past && !slotKeys<{ t: number }>(a, r.kind, r.slot).some((k) => k.t > r.t + 1e-6 && k.t <= now + 1e-6);
    if (!there || store.view.playing) ctx.stage.seek(r.t);
  }
  function edit(r: SlotRef, from: HTMLElement, back: () => void): void {
    const a = ctx.anim();
    if (!a) return;
    look(a, r);
    const same = keys.refs.filter((x): x is SlotRef => x.kind === r.kind && x.slot === r.slot), list = same.length ? same : [r];
    const remove = (): void => { apply(r.slot === 'mouth' && r.kind === 'swap' ? '口の形を消す' : 'キーを消す', (x) => deleteRefs(x, list), () => []); };
    if (r.kind === 'swap') {
      const cur = swapAt(a, r.slot, r.t), mouth = r.slot === 'mouth';
      const items = choices(r.slot).map((c): MenuItem => ({
        label: (cur && sameWant(cur, c.want) ? '✓ ' : '') + c.label,
        run() { apply(mouth ? '口の形を変える' : '絵を差し替える', (x) => list.reduce((y, k) => setSwap(y, r.slot, k.t, c.want), x)); back(); },
      }));
      showMenu(from, [...items, { label: '', run() { /* 区切り */ }, sep: true }, { label: '消す', danger: true, run() { remove(); back(); } }], mouth ? '口の形' : `「${nameOf(r.slot)}」に出す絵`);
      return;
    }
    // 窓を開いたまま元に戻す・やり直すと、字とつまみも今の値に合わせる。キーが無くなったら閉じる
    const off = store.subscribe((what) => {
      const x = what === 'motions' && !store.previewing ? ctx.anim() : null;
      if (!x) return;
      if (slotKeys<{ t: number }>(x, r.kind, r.slot).some((k) => Math.abs(k.t - r.t) < 1e-6)) sync(x); else { card.close(false); ctx.focus(); }
    });
    const card = openCard(from, `「${nameOf(r.slot)}」の${SLOT_KIND_LABEL[r.kind]}`, back, () => { off(); settle(); });
    const settled = (): RigAnimation | undefined => store.settled.motions.find((m) => m.id === store.view.animId);
    const settle = (): void => { const s = store.previewing ? settled() : undefined; if (s) store.commitMotion(s, ''); };
    let sync: (x: RigAnimation) => void;
    if (r.kind === 'alpha') {
      const put = (x: RigAnimation, v: number): RigAnimation => list.reduce((y, k) => setAlpha(y, r.slot, k.t, v), x);
      const row = h('div', 'tl-card-row'), f = fieldEl('透明度', row), out = h('output');
      // つまみの中は %。引いている間・矢印を押している間は preview。離した時に、積んだ物から作り直して 1 手（押しっぱなしの 1 刻みずつを積むと、履歴が全部流れる）
      const range = slider({
        label: '透明度', step: 1, text: (v) => pct(v / 100),
        preview(v) { const s = settled(), to = Math.min(100, Math.max(0, v)); if (s) store.previewMotion(put(s, to / 100)); out.textContent = pct(to / 100); return to; },
        commit(v) { settle(); apply('透明度を変える', (x) => put(x, v / 100)); },
        cancel: settle,
        history: (k) => { if (k === 'undo') store.undo(); else store.redo(); },
      });
      sync = (x) => { const v = alphaAt(x, r.slot, r.t); range.set(v * 100, 0, 100); out.textContent = pct(v); };
      f.head.append(out);
      row.append(range.el);
      card.body.append(f.el);
    } else {
      const d = depthEl(() => { const x = ctx.anim(); return x && { a: x, t: r.t }; }, r.slot, (z) => { apply('描く順を変える', (x) => list.reduce((y, k) => setZ(y, r.slot, k.t, z), x)); });
      sync = () => d.sync();
      card.body.append(d.el);
    }
    sync(a);
    const del = h('button', 'btn btn-secondary btn-sm tl-danger', 'このキーを消す');
    del.type = 'button';
    del.addEventListener('click', () => { card.close(false); remove(); ctx.focus(); });
    card.body.append(del);
  }

  // ---- 絵のキーを足す ----
  function add(from: HTMLElement): void {
    const c = store.character, a0 = ctx.anim();
    if (!c || !a0) return;
    const defs = slotsBackToFront(c, store.template).filter((d) => (c.slots[d.id]?.variants.length ?? 0) > 0).reverse();
    if (!defs.length) { actions.toast('絵の入ったパーツがありません。② で絵を入れてから足してください'); return; }
    const t = snapMotionTime(a0, ctx.now(a0));
    const near = defs.find((d) => d.bone === store.view.selectedBone); // ステージで選んでいる骨があれば、その絵から
    if (near) last = { ...last, slot: slotKey(near) }; else if (!defs.some((d) => slotKey(d) === last.slot)) last = { ...last, slot: slotKey(defs[0]) };
    let { slot, kind } = last, want = 0, alpha = 0.5, z = 0;
    let mine = false;

    const settled = (): RigAnimation | null => store.settled.motions.find((m) => m.id === a0.id) ?? null;
    const made = (x: RigAnimation): RigAnimation => (kind === 'swap' ? setSwap(x, slot, t, choices(slot)[want]?.want ?? {}) : kind === 'alpha' ? keepStart(x, setAlpha(x, slot, t, alpha)) : setZ(x, slot, t, z)); // 透明度を途中で初めて打つ時は、直す前の値を 0 秒に残す
    /** 選んでいる物を、ステージの絵に出す（積まない）。 */
    const preview = (): void => { const s = settled(); if (s) { mine = true; try { store.previewMotion(made(s)); } finally { mine = false; } } };
    const drop = (): void => { const s = settled(); if (s && store.previewing) store.commitMotion(s, ''); };
    const off = store.subscribe((what) => { if (what === 'motions' && !mine && !store.previewing) card.close(false); }); // 元に戻すなど、ほかの操作に替えられた
    const card = openCard(from, '絵のキーを足す', ctx.focus, () => { off(); mine = true; drop(); mine = false; });

    const pick = h('select');
    pick.setAttribute('aria-label', 'パーツ');
    pick.append(...defs.map((d) => new Option(slotLabel(store.template, d), slotKey(d))));
    pick.value = slot;
    const seg = segEl('種類', KINDS.map((v) => ({ v, t: SLOT_KIND_LABEL[v] })), (v) => { kind = v as SlotRowKind; draw(); });
    const body = h('div', 'tl-card-value'), ok = h('button', 'btn btn-primary btn-sm', `${secText(t)} 秒に打つ`);
    ok.type = 'button';
    const depth = (): ReturnType<typeof depthEl> => {
      const d = depthEl(() => { const s = settled(); return s && { a: made(s), t }; }, slot, (v) => { z = v; preview(); d.sync(); });
      return d;
    };
    function draw(): void {
      const s = settled();
      if (!s) return;
      seg.set(kind);
      if (kind === 'swap') {
        const list = choices(slot), sel = h('select'), cur = swapAt(s, slot, t);
        want = Math.max(0, cur ? list.findIndex((x) => sameWant(cur, x.want)) : 0);
        sel.setAttribute('aria-label', '出す絵');
        sel.append(...list.map((x, i) => new Option(x.label, String(i))));
        sel.value = String(want);
        sel.addEventListener('change', () => { want = Number(sel.value); preview(); });
        body.replaceChildren(fieldEl('出す絵', sel).el);
      } else if (kind === 'alpha') {
        alpha = alphaAt(s, slot, t);
        const r = rangeEl('透明度', 0, 1, 0.01, pct, (v) => { alpha = v; preview(); });
        r.set(alpha);
        body.replaceChildren(r.el);
      } else {
        z = zAt(s, slot, t);
        const d = depth();
        d.sync();
        body.replaceChildren(d.el);
      }
      preview();
      card.place();
    }
    pick.addEventListener('change', () => { slot = pick.value; draw(); });
    ok.addEventListener('click', () => {
      last = { slot, kind };
      const at = kind === 'alpha' ? t : heldTime(a0, t), s = settled();
      const next = s && made(s);
      if (!s || !next) return;
      card.close(false);
      if (next === s) { actions.toast('この時刻は、もうその見た目です。値を変えてから打ってください'); ctx.focus(); return; }
      ctx.commit(next, slot === 'mouth' && kind === 'swap' ? '口の形を打つ' : '絵のキーを足す', [refAt(kind, slot, at)]);
      show(slot === 'mouth' && kind === 'swap' ? 'mouth' : `s:${slot}|${kind}`);
      ctx.focus();
    });
    card.body.append(fieldEl('パーツ', pick).el, seg.el, body, ok);
    draw();
  }

  return { addMouth, add, edit };
}
