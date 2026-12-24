// 選んだ骨とキーの数値の欄（③ の先頭・スタジオの間だけ）。値は今の時刻の物で、直すと今の時刻にキーを打つ。
// 仕様 docs/assetmaker/pro-ui-spec.md §4.1。計算は graph-model.ts・下の半分（変わり方と曲線）は ui-ease.ts・数の部品は ui-num-field.ts。
import './rig-inspector.css';
import { sampleAnimation } from './anim.ts';
import { allSlots, boneDef, boneLabel, isFaceControl, slotKey, slotLabel } from './family.ts';
import { boneRefsAt, boneRow, fmtNum, innerOf, keyBone, propsOf, pulledBones, putValue, shownOf, swapChoices, VALUES, withUnit } from './graph-model.ts';
import type { SwapChoice, ValueKind } from './graph-model.ts';
import { deleteRefs } from './key-ops.ts';
import { EPS_T, indexAt, openRows, rowId } from './key-rows.ts';
import type { RowAt, Rows, ZKey } from './key-rows.ts';
import { sameWant, stateAt } from './key-split.ts';
import { limitsFor, widenLimits } from './limits.ts';
import { motionGesture } from './motion-gesture.ts';
import { keepStart, snapMotionTime } from './motion-edit.ts';
import type { AnyRef } from './pose-types.ts';
import { heldTime, setSwap, setZ, slotKeys, swapAt, Z_LIMIT } from './slot-keys.ts';
import { stepKeyTime } from './timeline-model.ts';
import { REST_BONE } from './types.ts';
import type { BonePose, BoneProp, RigAnimation, RigCharacter, SlotDef } from './types.ts';
import { CHEV } from './ui-a-kit.ts';
import { easeSection } from './ui-ease.ts';
import { h, help, segEl } from './ui-motion-dom.ts';
import { numField, slider } from './ui-num-field.ts';
import type { NumField, Slider, ValueEvents } from './ui-num-field.ts';
import type { RigInspectorMount } from './ui-types.ts';

const HELP = '数を入れるか、つまみを引くと、今の時刻にキーを打ちます。数の欄は、上下の矢印で 1・Shift で 10・Alt で 0.1 ずつ変わります。◆ は今の時刻のキーで、押すと打つ・消す。回すは + で右回り、横は + で右、縦は + で下です';
const ART_HELP = 'この骨に付いている絵を、今の時刻から替えます（次のキーまで続きます）。透明度は 100 % ではっきり見え、0 % で見えなくなります。描く順は、ほかのパーツより奥か手前かです';
const SEAM_TEXT = '繰り返す動きの頭と終わりは、つなぎ目のキーです。間のキーを全部消すと、一緒に消えます';
/** 数の欄とつまみで直せる物。 */
type Smooth = Exclude<ValueKind, 'z'>;

/** ◆。押した時に見えていた方（打ってある・いない）で決める: 打ちかけの数が、押した拍子に決まってキーになっても、それを消さない。 */
function keyDot(label: string, press: (was: boolean) => void): { el: HTMLButtonElement; set(on: boolean): void } {
  const el = h('button', 'ri-key');
  el.type = 'button';
  el.append(h('i'));
  el.setAttribute('aria-label', `${label}のキー`);
  let on = false, seen: boolean | null = null;
  el.addEventListener('pointerdown', () => { seen = on; });
  el.addEventListener('keydown', () => { seen = null; });
  el.addEventListener('click', () => { const was = seen ?? on; seen = null; press(was); });
  const set = (v: boolean): void => { on = v; el.setAttribute('aria-pressed', String(v)); el.dataset.tip = v ? 'ここのキーを消す' : 'ここにキーを打つ'; };
  set(false);
  return { el, set };
}

/** 開け閉めする欄。見出しの右に、閉じていても分かる短い値と、今の時刻にキーがある印。 */
function fold(title: string, helpText?: string): { el: HTMLDetailsElement; body: HTMLElement; summary: HTMLElement; set(value: string, key: boolean): void } {
  const el = h('details', 'section ri-fold');
  const summary = h('summary'), name = h('span', undefined, title), value = h('span', 'summary-value'), mark = h('i', 'ri-mark'), body = h('div', 'section-body');
  if (helpText) name.append(' ', help(helpText, title));
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', '今の時刻にキーあり');
  summary.append(name, value, mark);
  summary.insertAdjacentHTML('beforeend', CHEV);
  el.append(summary, body);
  return { el, body, summary, set(v, key) { value.textContent = v; mark.hidden = !key; } };
}

/** 1 行: 名前 ＋ 中身。 */
function row(label: string, ...parts: HTMLElement[]): HTMLElement {
  const el = h('div', 'ri-row');
  el.append(h('span', 'ri-lab', label), ...parts);
  return el;
}

export const mountInspector: RigInspectorMount = (ctx) => {
  const { store } = ctx;
  const g = motionGesture(store);
  const history = (k: 'undo' | 'redo'): void => { if (k === 'undo') store.undo(); else store.redo(); };
  /** いま欄に出している相手。打ちかけの数は、選びや時刻が変わっても、出した時の相手へ入れる。引いている途中は変えない。 */
  let on: { bone: string; t: number; anim: string; limits: readonly [number, number] | null; part: SlotDef | null } | null = null;
  /** 骨ごとに、最後に選んだパーツ。 */
  const partOf = new Map<string, string>();

  // ---- 値を直す ----
  const at = (kind: Smooth): RowAt | null => (!on ? null : kind !== 'alpha' ? boneRow(on.bone, kind) : on.part && { kind: 'alpha', slot: slotKey(on.part) });
  /** 画面の数 → 中の数（可動域・顔のつまみの範囲で止める）。 */
  const inner = (kind: Smooth, shown: number): number => {
    const v = innerOf(kind, shown), lim = kind === 'rot' ? on?.limits : kind !== 'alpha' && on && isFaceControl(on.bone) ? ([-1, 1] as const) : null;
    return lim ? Math.min(lim[1], Math.max(lim[0], v)) : v;
  };
  /** 再生を止めている途中。止まる拍子に、別の時刻の知らせが先に来ることがある（それで打ちかけの字を決めない）。 */
  let stopping = false;
  /** 触り始めたら再生を止める（どの時刻に打つのかが、動いていかないように）。 */
  const begin = (): void => {
    const a = g.motion();
    if (!a || !on) return;
    on.t = snapMotionTime(a, on.t);
    if (!store.view.playing) return;
    stopping = true;
    try { ctx.seek?.(on.t); } finally { stopping = false; }
  };
  const change = (kind: Smooth, shown: number, done: boolean): number => {
    const row = at(kind);
    if (!on || !row) return shown;
    const v = inner(kind, shown), { t } = on, make = (a: RigAnimation): RigAnimation => keepStart(a, putValue(a, row, t, v));
    if (!done) { g.preview(make); return shownOf(kind, v); }
    begin();
    g.commit('キーを打つ', make);
    if (kind === 'rot' && on.limits && v !== innerOf(kind, shown)) ctx.toast(`可動域の端（${withUnit('rot', v)}）で止めました`);
    draw();
    return shownOf(kind, v);
  };
  /** 1 手で直して、すぐ描く。t = 打つ時刻（再生中に押した時は、止めて格子に合わせた後の時刻。押した瞬間の値を、ずれた時刻に打たない）。 */
  const edit = (label: string, make: (a: RigAnimation, t: number) => RigAnimation): RigAnimation | null => {
    begin();
    const t = on?.t ?? 0, next = g.commit(label, (a) => make(a, t));
    draw();
    return next;
  };
  const erase = (refs: (a: RigAnimation, t: number) => AnyRef[]): void => {
    let at = 0;
    const next = edit('キーを消す', (a, t) => { at = t; return deleteRefs(a, refs(a, t)); });
    if (next && refs(next, at).length) ctx.toast(SEAM_TEXT); // 継ぎ目の値で打ち直された
  };
  const refOf = (row: RowAt, t: number): AnyRef | null => (row.kind === 'event' ? null : { ...row, t });
  /** 今の時刻に、その行のキーがあるか。 */
  const keyed = (rows: Rows, row: RowAt, t: number): boolean => indexAt(rows.get(rowId(row))?.keys ?? [], t) >= 0;

  // ---- 部品（骨の値）----
  const fields: Partial<Record<Smooth, NumField>> = {}, ranges: Partial<Record<Smooth, Slider>> = {}, dots: Partial<Record<Smooth, ReturnType<typeof keyDot>>> = {};
  const valueOf = (kind: Smooth, a: RigAnimation, t: number): number => {
    const p = sampleAnimation(a, t);
    return kind === 'alpha' ? (on?.part ? p.slots[slotKey(on.part)]?.alpha ?? 1 : 1) : (p.bones[on?.bone ?? ''] ?? REST_BONE)[kind];
  };
  const events = (kind: Smooth): ValueEvents => ({
    begin, history, cancel: () => { g.cancel(); draw(); },
    preview: (v: number) => change(kind, v, false), commit: (v: number) => { change(kind, v, true); },
  });
  /** 欄に出す字。入れられる範囲では切らない（読み込んだ動きには、幅 2000 % のように範囲の外の値も在る。今の時刻の値をそのまま出す）。 */
  const text = (kind: Smooth) => (v: number): string => fmtNum(v, ...VALUES[kind].digits);
  const field = (kind: Smooth): HTMLElement => {
    const s = VALUES[kind];
    const f = numField({ label: s.label, unit: s.unit, step: 1, format: text(kind), ...events(kind) });
    fields[kind] = f;
    f.el.dataset.kind = kind;
    return f.el;
  };
  const dot = (kind: Smooth): HTMLElement => {
    const d = keyDot(VALUES[kind].label, (was) => {
      const row = at(kind);
      if (!row) return;
      if (was) erase((a, t) => (keyed(openRows(a), row, t) ? [refOf(row, t)!] : []));
      else edit('キーを打つ', (a, t) => keepStart(a, putValue(a, row, t, valueOf(kind, a, t))));
    });
    dots[kind] = d;
    d.el.dataset.kind = kind;
    return d.el;
  };
  const range = (kind: Smooth): HTMLElement => {
    const s = slider({ label: `${VALUES[kind].label}のつまみ`, step: 1, text: (v) => text(kind)(v) + VALUES[kind].unit, ...events(kind) });
    ranges[kind] = s;
    s.el.dataset.kind = kind;
    return s.el;
  };

  // ---- 見出し ----
  const el = h('div', 'ri-root');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', '選んだ骨の数値');
  const none = h('p', 'rm-note', '骨を選ぶと、数で直せます');
  const head = h('div', 'ri-head'), name = h('b', 'ri-name');
  const step = (dir: -1 | 1, label: string, path: string): HTMLButtonElement => {
    const b = h('button', 'ra-ibtn');
    b.type = 'button';
    b.dataset.step = String(dir);
    b.setAttribute('aria-label', label);
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" /></svg>`;
    b.addEventListener('click', () => {
      const a = g.motion(), to = a && on ? stepKeyTime(timesOf(a, on.bone), on.t, dir) : undefined;
      if (to === undefined) ctx.toast(b.dataset.tip ?? ''); else ctx.seek?.(to);
    });
    return b;
  };
  const prev = step(-1, '前のキーへ', 'M15 6l-6 6 6 6'), next = step(1, '次のキーへ', 'M9 6l6 6-6 6');
  const boneDot = keyDot('この骨', (was) => {
    if (!on) return;
    const { bone } = on;
    if (was) erase((a, t) => boneRefsAt(a, bone, t));
    else edit('キーを打つ', (a, t) => { const p = sampleAnimation(a, t).bones[bone] ?? REST_BONE; return keepStart(a, keyBone(a, bone, t, (k) => p[k])); });
  });
  const steps = h('div', 'ri-steps');
  steps.append(prev, boneDot.el, next);
  head.append(h('span', 'ri-cap', '選んだ骨'), name, help(HELP, '数値の欄'), steps);

  // ---- 今の時刻（どの時刻の値を直すのか）----
  const when = h('div', 'ri-when'), whenText = h('span'), toPick = h('button', 'ri-to');
  toPick.type = 'button';
  toPick.addEventListener('click', () => { const t = pickedTime(); if (t !== null) ctx.seek?.(t); });
  when.append(whenText, toPick);
  /** 選んでいるキーが 1 つの時刻だけなら、その時刻。合図は数えない（直す値が無い。自動の合図は 1/24 秒の外に在り、そこへは移れないので、札が押しても消えない）。 */
  function pickedTime(): number | null {
    const refs = (ctx.keys?.refs ?? []).filter((r) => r.kind !== 'event');
    return refs.length && refs.every((r) => Math.abs(r.t - refs[0].t) <= EPS_T) ? refs[0].t : null;
  }

  // ---- 値の行 ----
  const rotRow = row('回す', field('rot'), dot('rot'), range('rot'));
  // 引くと、選んだ骨ではなく、根元の側の骨が動く関節（手・ひざ・頭 …）。付いた値がどこに在るのかを出し、押すとその骨へ移る
  const pulled = h('div', 'ri-pulled'), pulledList = h('span', 'ri-pulls');
  pulled.append(h('span', 'ri-pullcap', '引くと動く骨'), pulledList);
  let pulls: { bone: string; value: HTMLElement }[] = [], pulledOf = '';
  function drawPulled(bone: string, bones: Readonly<Record<string, BonePose>>): void {
    const sig = `${bone} ${store.template.id}`;
    if (sig !== pulledOf) {
      pulledOf = sig;
      pulls = pulledBones(bone).map((id) => ({ bone: id, value: h('b') }));
      pulledList.replaceChildren(...pulls.map(({ bone: id, value }) => {
        const b = h('button', 'ri-to', `${boneLabel(store.template, id)} `);
        b.type = 'button';
        b.dataset.bone = id;
        b.append(value);
        b.addEventListener('click', () => store.setView({ selectedBone: id }));
        return b;
      }));
    }
    pulled.hidden = pulls.length === 0;
    for (const { bone: id, value } of pulls) {
      const p = bones[id] ?? REST_BONE;
      value.textContent = id === 'root' ? `横 ${withUnit('tx', p.tx)}・縦 ${withUnit('ty', p.ty)}` : withUnit('rot', p.rot);
    }
  }
  const move = fold('ずらす・大きさ');
  const cells = Object.fromEntries((['tx', 'ty', 'sx', 'sy'] as const).map((k) => [k, row(VALUES[k].label, field(k), dot(k))])) as Record<Exclude<BoneProp, 'rot'>, HTMLElement>;
  move.body.classList.add('ri-grid');
  move.body.append(...Object.values(cells));

  // ---- 絵 ----
  const art = fold('絵（この骨のパーツ）', ART_HELP);
  const partSel = h('select', 'ri-sel'), swapSel = h('select', 'ri-sel');
  partSel.setAttribute('aria-label', '直すパーツ');
  swapSel.setAttribute('aria-label', '出す絵');
  const partRow = row('パーツ', partSel);
  let choices: SwapChoice[] = [], swapSig = '', partSig = '';
  partSel.addEventListener('change', () => { if (on) { flush(); partOf.set(on.bone, partSel.value); draw(); } });
  swapSel.addEventListener('change', () => {
    const pick = choices[Number(swapSel.value)];
    if (pick && on?.part) { const slot = slotKey(on.part); edit('絵を切り替える', (a, t) => setSwap(a, slot, t, pick.want)); }
  });
  const swapDot = keyDot('絵', (was) => {
    if (!on?.part) return;
    const slot = slotKey(on.part);
    if (was) { erase((a, t) => { const x = heldTime(a, t); return indexAt(slotKeys(a, 'swap', slot), x) < 0 ? [] : [{ kind: 'swap', slot, t: x }]; }); return; }
    const before = g.motion(), after = edit('絵を切り替える', (a, t) => setSwap(a, slot, t, swapAt(a, slot, t) ?? { tag: null }));
    if (after && after === before && indexAt(slotKeys(after, 'swap', slot), heldTime(after, on.t)) < 0) ctx.toast('ここは前のキーと同じ絵です。違う絵を選ぶと、ここから切り替わります');
  });
  let zNow = '0';
  const order = segEl('描く順', [{ v: '-1', t: '奥へ' }, { v: '0', t: 'そのまま' }, { v: '1', t: '手前へ' }], (v) => {
    if (!on?.part || v === zNow) return;
    const slot = slotKey(on.part);
    edit('描く順を変える', (a, t) => setZ(a, slot, t, Number(v) * Z_LIMIT));
  });
  order.el.classList.add('ri-order');
  const zDot = keyDot('描く順', (was) => {
    if (!on?.part) return;
    const slot = slotKey(on.part);
    if (was) erase((a, t) => { const x = heldTime(a, t); return indexAt(slotKeys(a, 'z', slot), x) < 0 ? [] : [{ kind: 'z', slot, t: x }]; });
    else edit('描く順を変える', (a, t) => setZ(a, slot, t, stateAt(slotKeys<ZKey>(a, 'z', slot), heldTime(a, t))?.z ?? 0));
  });
  art.body.append(partRow, row('絵', swapSel, swapDot.el), row('透明度', field('alpha'), range('alpha'), dot('alpha')), row('描く順', order.el, zDot.el));

  const values = h('div', 'ri-values');
  values.append(head, when, rotRow, pulled, move.el, art.el);
  const ease = easeSection(g, history);
  el.append(none, values, ease.el);

  // ---- 開け閉め: 使う人が開け閉めしたら、それに合わせる（root と腰は「ずらす」をよく使うので、初めから開く）----
  const wish = new Map<string, boolean>();
  const group = (bone: string): string => (bone === 'root' || bone === 'hip' ? 'move:base' : isFaceControl(bone) ? 'move:face' : 'move:limb');
  move.summary.addEventListener('click', () => { if (on) wish.set(group(on.bone), !move.el.open); });

  // ---- 出す物を集める ----
  /** この骨に付いている、絵のあるパーツ。頭は、顔の部品（目・口・髪 …）も含める（小さくて選びにくいので）。 */
  function partsOf(c: RigCharacter, bone: string): SlotDef[] {
    const has = allSlots(c).filter((d) => (c.slots[d.id]?.variants.length ?? 0) > 0), own = has.filter((d) => d.bone === bone);
    return bone === 'head' ? [...own, ...has.filter((d) => d.bone !== bone && boneDef(d.bone)?.parent === 'head')] : own;
  }
  function pickPart(parts: readonly SlotDef[], bone: string): SlotDef | null {
    const by = (id: string | null | undefined): SlotDef | undefined => parts.find((d) => d.id === id);
    return by(partOf.get(bone)) ?? by(store.view.selectedSlot) ?? by(bone) ?? parts[0] ?? null;
  }
  /** ◀ ▶ が止まる時刻: 骨の値のキーと、この骨に直に付いているパーツの絵のキー。 */
  function timesOf(a: RigAnimation, bone: string): number[] {
    const own = new Set(allSlots(store.character).filter((d) => d.bone === bone).map(slotKey)), out: number[] = [];
    for (const { at: r, keys } of openRows(a).values()) if (r.kind === 'bone' ? r.bone === bone : r.kind !== 'event' && own.has(r.slot)) for (const k of keys) out.push(k.t);
    return out;
  }

  // ---- 描く ----
  function drawBone(a: RigAnimation, c: RigCharacter, bone: string, t: number): void {
    const { bones } = sampleAnimation(a, t), p: BonePose = bones[bone] ?? REST_BONE, rows = openRows(a), props = propsOf(bone);
    const parts = partsOf(c, bone);
    if (!g.busy) {
      const lim = store.view.limitsOn ? widenLimits(limitsFor(store.template), sampleAnimation(a, t))[bone] ?? null : null;
      if (on && (on.bone !== bone || on.anim !== a.id)) for (const f of [...Object.values(fields), ...Object.values(ranges)]) f.drop();
      on = { bone, t, anim: a.id, limits: lim, part: pickPart(parts, bone) };
    }
    if (!on) return;
    name.textContent = boneLabel(store.template, bone);
    const times = timesOf(a, bone);
    for (const [b, dir, text] of [[prev, -1, '前'], [next, 1, '次']] as const) {
      const can = stepKeyTime(times, t, dir) !== undefined;
      b.setAttribute('aria-disabled', String(!can));
      b.dataset.tip = can ? `${text}のキーへ` : !times.length ? 'この骨には、まだキーがありません' : dir < 0 ? 'これより前にキーはありません' : 'これより後ろにキーはありません';
    }
    const picked = pickedTime();
    whenText.textContent = `${t.toFixed(2)} 秒の値`;
    toPick.hidden = picked === null || Math.abs(picked - t) <= EPS_T;
    if (picked !== null) toPick.textContent = `選んだキー（${picked.toFixed(2)} 秒）へ`;
    boneDot.set(props.some((k) => keyed(rows, boneRow(bone, k), t)));
    // 値
    const base = REST_BONE;
    const show = (kind: BoneProp): void => {
      const v = shownOf(kind, p[kind]), top = kind === 'rot' ? 180 : 100;
      fields[kind]?.set(v);
      dots[kind]?.set(keyed(rows, boneRow(bone, kind), t));
      const [lo, hi] = kind === 'rot' && on?.limits ? on.limits : [Math.min(-top, Math.floor(v)), Math.max(top, Math.ceil(v))];
      ranges[kind]?.set(v, lo, hi);
    };
    rotRow.hidden = !props.includes('rot');
    for (const k of ['tx', 'ty', 'sx', 'sy'] as const) cells[k].hidden = !props.includes(k);
    props.forEach(show);
    drawPulled(bone, bones);
    const moved = props.filter((k) => k !== 'rot' && Math.abs(p[k] - base[k]) > 5e-5);
    move.set(moved.length > 1 ? `${moved.length} 項目` : moved.length ? `${VALUES[moved[0]].label} ${withUnit(moved[0], p[moved[0]])}` : '', props.some((k) => k !== 'rot' && keyed(rows, boneRow(bone, k), t)));
    const want = wish.get(group(bone)) ?? group(bone) !== 'move:limb';
    if (move.el.open !== want) move.el.open = want;
    // 絵
    const part = on.part;
    art.el.hidden = !part;
    if (part) drawArt(a, c, parts, part, t, rows);
  }
  function drawArt(a: RigAnimation, c: RigCharacter, parts: readonly SlotDef[], part: SlotDef, t: number, rows: Rows): void {
    const slot = slotKey(part), held = heldTime(a, t), cur = swapAt(a, slot, t);
    const hasSwap = keyed(rows, { kind: 'swap', slot }, held), hasZ = keyed(rows, { kind: 'z', slot }, held), hasAlpha = keyed(rows, { kind: 'alpha', slot }, t);
    choices = swapChoices(part.id, c.slots[part.id], cur);
    const now = Math.max(0, cur ? choices.findIndex((x) => sameWant(x.want, cur)) : 0), short = choices[now].label;
    art.set(now === 0 ? '' : short.length > 8 ? `${short.slice(0, 7)}…` : short, hasSwap || hasZ || hasAlpha);
    if (!art.el.open) return;
    partRow.hidden = parts.length < 2;
    const names = parts.map((d) => `${d.id}\n${slotLabel(store.template, d)}`), sig = names.join('\n');
    if (sig !== partSig) { partSig = sig; partSel.replaceChildren(...names.map((x) => { const [id, label] = x.split('\n'); return new Option(label, id); })); }
    if (partSel.value !== part.id) partSel.value = part.id;
    const list = `${part.id}\n${choices.map((x) => `${x.by ?? ''}:${x.label}`).join('\n')}`;
    if (list !== swapSig) { swapSig = list; fillChoices(); }
    if (swapSel.value !== String(now)) swapSel.value = String(now);
    swapDot.set(hasSwap);
    const alpha = shownOf('alpha', sampleAnimation(a, t).slots[slot]?.alpha ?? 1);
    fields.alpha?.set(alpha);
    ranges.alpha?.set(alpha, 0, 100);
    dots.alpha?.set(hasAlpha);
    zNow = String(Math.sign(stateAt(slotKeys<ZKey>(a, 'z', slot), held)?.z ?? 0));
    order.set(zNow);
    zDot.set(hasZ);
  }
  /** 絵の選び方を並べる。口の形と絵の名前は、見出しで分ける。 */
  function fillChoices(): void {
    const groups = new Map<string, HTMLOptGroupElement>(), out: HTMLElement[] = [];
    choices.forEach((x, i) => {
      const opt = new Option(x.label, String(i));
      if (!x.by) { out.push(opt); return; }
      let box = groups.get(x.by);
      if (!box) { box = document.createElement('optgroup'); box.label = x.by === 'shape' ? '口の形' : '絵の名前'; groups.set(x.by, box); out.push(box); }
      box.append(opt);
    });
    swapSel.replaceChildren(...out);
  }

  let raf = 0, open = false;
  const later = (): void => { if (!raf) raf = requestAnimationFrame(draw); };
  /** スタジオに入った時、欄が設定欄の見えている所より上にあれば、そこまで送る（下の方のボタンから入ると、数で直せる事に気づけないので）。画面ごと送る狭い幅では動かさない（絵が見えなくなる）。 */
  function reveal(): void {
    const sc = el.closest<HTMLElement>('.inspector-scroll');
    if (!sc || sc.scrollHeight <= sc.clientHeight + 1) return;
    const up = el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12;
    if (up < 0) sc.scrollTop += up;
  }
  function draw(): void {
    cancelAnimationFrame(raf);
    raf = 0;
    const a = g.motion(), c = store.character, was = open;
    open = a !== null;
    el.hidden = !a;
    if (!a || !c) { on = null; return; }
    if (!g.busy && !el.checkVisibility()) return; // ③ が閉じている・隠れている。開けば store の知らせ・現れれば ResizeObserver が、また呼ぶ
    const t0 = ctx.time?.() ?? 0, t = store.view.playing ? t0 : snapMotionTime(a, t0), bone = store.view.selectedBone;
    none.hidden = bone !== null;
    values.hidden = bone === null;
    if (bone) drawBone(a, c, bone, t); else if (!g.busy) on = null;
    ease.draw(a, ctx.keys?.refs ?? [], bone, t);
    if (!was) reveal();
  }
  /** 打ちかけの数を、出している相手へ入れる（骨や時刻が変わる前に）。動きが替わったら捨てる。 */
  function flush(): void {
    const keep = on !== null && store.view.studio && store.view.animId === on.anim;
    for (const f of [...Object.values(fields), ...Object.values(ranges)]) if (keep) f.flush(); else f.drop();
    if (!keep) g.cancel();
  }
  const offs = [
    store.subscribe((what) => { if (what === 'view' && on && (store.view.selectedBone !== on.bone || store.view.animId !== on.anim || !store.view.studio)) flush(); later(); }),
    ctx.onTime?.((t) => { if (!open) return; if (on && !stopping && !g.busy && !store.view.playing && Math.abs(t - on.t) > EPS_T) flush(); later(); }), // スタジオの外（いつもの再生）では何もしない
    ctx.keys?.subscribe(later),
  ];
  art.el.addEventListener('toggle', later);
  const seen = new ResizeObserver(later);
  seen.observe(el);
  draw();

  return {
    el,
    dispose() {
      cancelAnimationFrame(raf);
      seen.disconnect();
      for (const off of offs) off?.();
      g.cancel();
      ease.dispose();
    },
  };
};
