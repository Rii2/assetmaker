// 合図（足音・当たりなど）: 自動の合図の見積もり・打つ・名前を選ぶ。キーの操作は event-keys.ts・自動の合図は書き出しと同じ export/web.ts の motionEvents。
import { addEvent, cleanEventName, EVENT_CHOICES, EVENT_MAX, ownEvents, removeEvents, renameEvent } from './event-keys.ts';
import type { EventRef } from './event-keys.ts';
import { motionEvents } from './export/web.ts';
import { openRows, refOf } from './key-rows.ts';
import type { EventKey } from './key-rows.ts';
import { heldTime } from './slot-keys.ts';
import { eventLabel } from './timeline-lanes.ts';
import type { RigAnimation, RigCharacter, RigTemplate } from './types.ts';
import { showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { h } from './ui-motion-dom.ts';
import { secText } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import { openCard } from './ui-timeline-pop.ts';

export interface TlEvents {
  /** 見せる合図。自分の物が無ければ自動の物（auto）。まだ見積もっていなければ、後で onReady を呼ぶ。 */
  list(a: RigAnimation): { list: readonly EventKey[]; auto: boolean };
  /** 自動の合図を写した動き（あれば、そのまま）。 */
  own(a: RigAnimation): RigAnimation;
  /** 時刻 t に合図を打って、選ぶ。ask = 打った後に、名前を選ぶ窓を出す所。 */
  add(t: number, ask?: () => HTMLElement): void;
  /** 名前を選ぶ窓を出す（消すのもここ）。back = 閉じた後のフォーカスの戻り先。 */
  rename(ref: EventRef, anchor: HTMLElement, back: () => void): void;
  dispose(): void;
}
/** 自動の合図は、骨を 1 秒 60 回解いて求める（20 秒の動きで数十 ms）。直すたびではなく、手が止まってから。 */
const WAIT_MS = 160;

export function createEvents(ctx: TlCtx, onReady: () => void): TlEvents {
  const { store, actions } = ctx;
  const done = new WeakMap<RigAnimation, { c: RigCharacter; t: RigTemplate; list: EventKey[] }>();
  let last: { id: string; list: EventKey[] } | null = null;
  let wait = 0;
  /** 最後に使った名前（M で打つ物）。 */
  let name = 'effect';

  function auto(a: RigAnimation): EventKey[] | null {
    const c = store.character, hit = done.get(a);
    if (!c) return [];
    return hit && hit.c === c && hit.t === store.template ? hit.list : null;
  }
  function count(a: RigAnimation): EventKey[] {
    const had = auto(a), c = store.character;
    if (had || !c) return had ?? [];
    let list: EventKey[] = [];
    try { list = motionEvents(c, store.template, a); } catch { /* 見積もれない動きは、合図なしで見せる */ }
    done.set(a, { c, t: store.template, list });
    return list;
  }
  function list(a: RigAnimation): { list: readonly EventKey[]; auto: boolean } {
    if (a.events) { const r = openRows(a).get('!'); return { list: (r?.keys ?? []) as readonly EventKey[], auto: false }; }
    const now = auto(a);
    if (now) { last = { id: a.id, list: now }; return { list: now, auto: true }; }
    clearTimeout(wait);
    wait = window.setTimeout(() => {
      const cur = ctx.anim();
      if (!cur || cur.events || !store.view.studio) return;
      if (store.previewing) { list(cur); return; } // まだ引いている。もう少し待つ
      const was = last?.id === cur.id ? last.list : [], got = count(cur);
      if (was.length || got.length) onReady();
    }, WAIT_MS);
    // 求め終わるまでは、前の物を出しておく（ちらつかせない）
    return { list: last?.id === a.id ? last.list.filter((e) => e.t <= a.duration) : [], auto: true };
  }
  const own = (a: RigAnimation): RigAnimation => (a.events ? a : ownEvents(a, count(a)));

  /** a の中の、時刻 t・名前 n の合図の指し方。 */
  function refFor(a: RigAnimation, t: number, n: string): EventRef | null {
    const all = (openRows(a).get('!')?.keys ?? []) as readonly EventKey[], e = all.find((x) => x.name === n && Math.abs(x.t - t) < 1e-6);
    return e ? refOf({ kind: 'event' }, e, all) as EventRef : null;
  }

  function add(at: number, ask?: () => HTMLElement): void {
    const a = ctx.anim();
    if (!a) return;
    const base = own(a), t = heldTime(a, at);
    let use = name;
    // 同じ所に同じ名前があれば、まだ無い名前で打つ（続けて打てる）
    if (refFor(base, t, use)) use = EVENT_CHOICES.map((c) => c.name).find((n) => !refFor(base, t, n)) ?? use;
    const next = addEvent(base, t, use), ref = refFor(next, t, use);
    if (next === base || !ref) { actions.toast((base.events?.length ?? 0) >= EVENT_MAX ? `合図は 1 つの動きに ${EVENT_MAX} 個までです` : 'この時刻には、もう全部の種類の合図があります', 'error'); return; }
    ctx.commit(next, '合図を打つ', [ref]);
    ctx.say(`合図「${eventLabel(use)}」を ${secText(t)} 秒に打ちました`);
    if (ask) rename(ref, ask(), ctx.focus);
  }
  /** 今の動きの合図を直して 1 手。keep = 選び直す名前。 */
  function change(ref: EventRef, label: string, run: (a: RigAnimation) => RigAnimation, keep?: string): void {
    const a = ctx.anim();
    if (!a) return;
    const base = own(a), next = run(base), now = keep ? refFor(next, ref.t, keep) : null;
    if (next !== base) ctx.commit(next, label, now ? [now] : []);
  }
  function rename(ref: EventRef, anchor: HTMLElement, back: () => void): void {
    const to = (raw: string): void => {
      const n = cleanEventName(raw);
      if (!n) return;
      name = n;
      change(ref, '合図の名前を変える', (a) => renameEvent(a, ref, n), n);
    };
    const known = EVENT_CHOICES.some((c) => c.name === ref.name);
    const items: MenuItem[] = EVENT_CHOICES.map((c) => ({ label: (c.name === ref.name ? '✓ ' : '') + c.label, run() { to(c.name); back(); } }));
    items.push(
      { label: known ? '名前を書く…' : `✓ ${ref.name}（書き直す…）`, run() { write(known ? '' : ref.name, anchor, back, to); } },
      { label: '', run() { /* 区切り */ }, sep: true },
      { label: '合図を消す', danger: true, run() { change(ref, '合図を消す', (a) => removeEvents(a, [ref])); back(); } },
    );
    showMenu(anchor, items, '合図の名前');
  }
  /** 名前を自分で書く窓。 */
  function write(value: string, anchor: HTMLElement, back: () => void, to: (n: string) => void): void {
    const card = openCard(anchor, '合図の名前', back), row = h('div', 'tl-card-row');
    const box = h('input', 'rg-input'), ok = h('button', 'btn btn-primary btn-sm', '決める');
    box.type = 'text'; box.maxLength = 40; box.value = value; box.autocomplete = 'off';
    box.placeholder = 'ドアの音';
    box.setAttribute('aria-label', '合図の名前（40 字まで）');
    ok.type = 'button';
    const go = (): void => { if (!cleanEventName(box.value)) { box.focus(); return; } const v = box.value; card.close(); to(v); };
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
    ok.addEventListener('click', go);
    row.append(box, ok);
    card.body.append(row, h('p', 'tl-card-note', 'ゲームには、この名前のまま渡ります'));
  }

  return { list, own, add, rename, dispose() { clearTimeout(wait); } };
}
