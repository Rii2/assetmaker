// ③ キャラと絵: 置いた物の一覧・場所・動き・見た目。表情と衣装は ui-faces.ts。
import { addActor, addImageItem, cameraToItem, clearKeys, leftText, place, putMotion, removeItem, removeKey, removeMotion, makeLayer, setItem, setKeyEase, setMotion, setScroll, shiftItem } from './edit.ts';
import { ENTRANCES, EXITS, applyEntrance, applyExit } from './layouts.ts';
import type { LayoutInfo } from './layouts.ts';
import { castMotions } from './pose-track.ts';
import { motionName } from './timeline-model.ts';
import type { ActorItem, Ease, ImageItem, PlaceKey, SceneItem } from './types.ts';
import { createLook } from './ui-faces.ts';
import { EASE_OPTIONS, Form, deg, h, pct, pickedItem, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';
import { drawOrder, samplePlace } from './view.ts';

export function mountItem(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  // 一覧と、選んでいる物の欄を分ける（奥行きのつまみを引いている間に並びが変わっても、つまみを作り直さない）
  const parts = [h('div', 'se-sec'), h('div', 'se-sec')]; root.append(...parts);
  const top = new Form(parts[0]); const f = new Form(parts[1]);
  const p = () => store.project;
  const cut = () => ctx.now().cut;
  const look = createLook(ctx);
  /** 選んでいる物（表情の段・着替えを選んでいる時も、その持ち主）。 */
  const picked = (): SceneItem | null => { const k = store.view.pick; return k.kind === 'face' || k.kind === 'skin' ? cut().items.find((i) => i.id === k.itemId) ?? null : pickedItem(store); };
  const add = (r: { p: typeof store.project; id: string | null }, label: string): void => {
    if (!r.id) { ctx.toast('これ以上は置けません', 'error'); return; }
    ctx.commit(r.p, label);
    store.setView({ pick: { kind: 'item', id: r.id } });
  };
  const drop = (id: string): void => { const left = leftText(p(), cut().id, id); ctx.commit(removeItem(p(), cut().id, id), '置いた物を消す'); if (left) ctx.toast(left); };

  return {
    status() { const n = cut().items.length; const it = picked(); return it ? it.name : n ? `${n} 個` : 'なし'; },
    render() {
      look.settle();
      const c = cut(); const it = picked(); const v = store.view.pick;
      const member = it?.kind === 'actor' ? p().cast.find((m) => m.id === it.castId) : undefined;
      const motion = v.kind === 'motion' && it?.kind === 'actor' ? it.motions.find((m) => m.id === v.id) : undefined;
      const key = v.kind === 'key' && v.who !== null ? v : null;
      const order = drawOrder(c.items).reverse();
      top.build(JSON.stringify([c.id, order.map((i) => [i.id, i.name]), it?.id, p().cast.map((m) => [m.id, m.name]), p().images.map((a) => [a.id, a.name])]), () => {
        // 足す
        const chips = top.add(h('div', 'se-chips'));
        for (const m of p().cast) chips.append(top.button(`＋ ${m.name}`, () => add(addActor(p(), cut().id, m.id), 'キャラを置く')));
        for (const a of p().images) chips.append(top.button(`＋ ${a.name}`, () => add(addImageItem(p(), cut().id, a.id), '絵を置く')));
        if (!p().cast.length && !p().images.length) top.note('① でキャラか絵を足すと、ここからカットに置けます');
        // 一覧（上 = 手前）
        if (order.length) {
          const list = top.add(h('div', 'se-list'));
          list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '置いた物（上が手前）');
          for (const x of order) {
            const row = h('div', 'se-item');
            const sel = h('button', 'se-item-name', x.name); sel.type = 'button'; sel.setAttribute('role', 'option'); sel.setAttribute('aria-selected', String(x.id === it?.id));
            sel.addEventListener('click', () => store.setView({ pick: { kind: 'item', id: x.id } }));
            const cur = () => cut().items.find((i) => i.id === x.id) ?? x;
            const eye = h('button', 'se-eye'); eye.type = 'button';
            eye.addEventListener('click', () => ctx.commit(setItem(p(), cut().id, x.id, { hidden: !cur().hidden }), '見せる・隠す'));
            top.on(() => { eye.textContent = cur().hidden ? '隠す中' : '見せる'; eye.setAttribute('aria-pressed', String(cur().hidden)); });
            row.append(sel, eye, top.more(`${x.name} の操作`, () => [
              { label: '1 つ手前へ', run: () => ctx.commit(shiftItem(p(), cut().id, x.id, 1), '重なりの順') },
              { label: '1 つ奥へ', run: () => ctx.commit(shiftItem(p(), cut().id, x.id, -1), '重なりの順') },
              { label: '消す', danger: true, run: () => drop(x.id) },
            ]));
            list.append(row);
          }
        }
      });
      f.build(JSON.stringify([c.id, it?.id, motion?.id, key?.t, member?.id, member ? castMotions(member).map((m) => [m.id, m.name]) : 0, member ? member.character.skins.map((s) => [s.id, s.name]) : 0, look.key(it)]), () => {
        if (!it) return;

        const now = () => cut().items.find((i) => i.id === it.id) ?? it;
        const pl = () => samplePlace(now().keys, ctx.now().t);
        const set = (patch: Partial<Omit<PlaceKey, 't'>>, m: string): void => { const n = ctx.now(); ctx.commit(place(p(), n.cut.id, it.id, n.t, patch, store.view.autoKey), '置き場所', `pl-${it.id}-${m}-${now().keys.length > 1 || store.view.autoKey ? n.frame : 0}`); };
        if (it.kind === 'actor' && member) {
          const act = () => now() as ActorItem;
          f.title('動き', '押すと、今の時刻からその動きになります。次の動きまで続きます');
          const box = f.add(h('div', 'se-chips se-motions'));
          const at = (): string | null => { const t = ctx.now().t; let r: string | null = null; for (const m of act().motions) if (m.start <= t + 1e-6) r = m.motionId; return r; };
          for (const m of [{ id: '', name: '立つ' }, ...castMotions(member)]) {
            const b = f.button(m.name, () => {
              const id = m.id || null;
              if (motion && act().motions.some((x) => x.id === motion.id)) { ctx.commit(setMotion(p(), cut().id, it.id, motion.id, { motionId: id }), `動き: ${m.name}`); return; }
              const r = putMotion(p(), cut().id, it.id, ctx.now().t, id);
              if (r.id) ctx.commit(r.p, `動き: ${m.name}`); else ctx.toast('これ以上は動きを足せません', 'error');
            });
            f.on(() => { const cur = motion ? act().motions.find((x) => x.id === motion.id)?.motionId ?? null : at(); b.setAttribute('aria-pressed', String((m.id || null) === cur)); });
            box.append(b);
          }
          if (motion) {
            const mo = () => act().motions.find((x) => x.id === motion.id) ?? motion;
            f.note(`選んでいる動き: ${motionName(member, motion.motionId)}。上から選ぶと入れ替わります`);
            f.range('速さ', { min: 0.1, max: 3, step: 0.05, fmt: (x) => `${x.toFixed(2)} 倍`, get: () => mo().speed, set: (x) => ctx.commit(setMotion(p(), cut().id, it.id, motion.id, { speed: x }), '動きの速さ', `mo-${motion.id}-s`) });
            f.range('前の動きとのつなぎ', { min: 0, max: 1, step: 0.05, fmt: sec, get: () => mo().blend, set: (x) => ctx.commit(setMotion(p(), cut().id, it.id, motion.id, { blend: x }), 'つなぎ', `mo-${motion.id}-b`) });
            f.row(f.button('この動きを消す', () => ctx.commit(removeMotion(p(), cut().id, it.id, motion.id), '動きを消す')));
          }
          look.build(f, act(), member);
        }

        f.title('場所', '画面の上で引いても動かせます。角で大きさ、上の丸で傾き');
        f.range('大きさ', { min: 0.02, max: 3, step: 0.005, fmt: pct, get: () => pl().size, set: (x) => set({ size: x }, 's') });
        f.range('横', { min: -0.5, max: 1.5, step: 0.005, fmt: pct, get: () => pl().x, set: (x) => set({ x }, 'x') });
        f.range('縦', { min: -0.5, max: 1.5, step: 0.005, fmt: pct, get: () => pl().y, set: (x) => set({ y: x }, 'y') });
        f.range('傾き', { min: -180, max: 180, step: 1, fmt: deg, get: () => pl().rot, set: (x) => set({ rot: x }, 'r') });
        f.range('濃さ', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => pl().alpha, set: (x) => set({ alpha: x }, 'a') });
        f.toggle('左右を反転', () => pl().flip, (x) => set({ flip: x }, 'f'));
        f.row(f.button('◆ 今の時刻にキー', () => { const n = ctx.now(); ctx.commit(place(p(), n.cut.id, it.id, n.t, {}, true), 'キーを打つ'); }, { tip: '2 か所にキーを打つと、その間を動きます' }),
          f.button('キーを全部消す', () => { const n = ctx.now(); ctx.commit(clearKeys(p(), n.cut.id, it.id, n.t), 'キーを消す'); }, { show: () => now().keys.length > 1 }),
          f.button('カメラをここへ寄せる', () => { const n = ctx.now(); ctx.commit(cameraToItem(p(), n.cut.id, it.id, n.t, 1.8, store.view.autoKey), 'カメラを寄せる'); }));
        const hop = (title: string, list: readonly LayoutInfo[], run: typeof applyEntrance): void => {
          const box = f.add(h('div', 'se-chips')); box.append(h('span', 'se-chiplab', title));
          for (const e of list) box.append(f.button(e.name, () => ctx.commit(run(p(), cut().id, it.id, e.id), e.name), { hint: e.tip }));
        };
        hop('登場', ENTRANCES, applyEntrance); hop('退場', EXITS, applyExit);
        if (it.kind === 'image') {
          const img = () => now() as ImageItem;
          f.title('層と流れ', '枠いっぱいの絵を奥行き違いで重ねると、カメラが動いたとき立体に見えます。雲や街並みは流し続けられます');
          f.row(f.button('枠いっぱいの層にする', () => ctx.commit(makeLayer(p(), cut().id, it.id, now().depth || 0.4), '層にする')));
          f.seg('層の深さ', [{ id: '0.8', name: '遠く' }, { id: '0.4', name: '中ほど' }, { id: '0', name: '人と同じ' }, { id: '-0.3', name: '手前' }], () => String([0.8, 0.4, 0, -0.3].reduce((a, b) => (Math.abs(b - now().depth) < Math.abs(a - now().depth) ? b : a))), (x) => ctx.commit(setItem(p(), cut().id, it.id, { depth: Number(x) }), '奥行き'));
          const flow = (x: number): string => (x ? `${x > 0 ? '＋' : '−'}${pct(Math.abs(x))}` : '止める');
          f.range('横に流す', { min: -1, max: 1, step: 0.01, fmt: flow, get: () => img().scroll?.x ?? 0, set: (x) => ctx.commit(setScroll(p(), cut().id, it.id, x, img().scroll?.y ?? 0), '絵を流す', `sc-${it.id}-x`), help: '1 秒に絵の幅の何 % 動くか。同じ絵をつなげて、すき間なく流します' });
          f.range('縦に流す', { min: -1, max: 1, step: 0.01, fmt: flow, get: () => img().scroll?.y ?? 0, set: (x) => ctx.commit(setScroll(p(), cut().id, it.id, img().scroll?.x ?? 0, x), '絵を流す', `sc-${it.id}-y`) });
        }
        if (key) {
          f.select('このキーから次まで', EASE_OPTIONS, () => now().keys.find((k) => Math.abs(k.t - key.t) < 1e-4)?.ease ?? 'inOut', (x) => ctx.commit(setKeyEase(p(), cut().id, it.id, key.t, x as Ease), 'キーの間の動き方'));
          f.row(f.button('このキーを消す', () => ctx.commit(removeKey(p(), cut().id, it.id, key.t), 'キーを消す')));
        }
        f.fold('奥行き・影・自動の動き', () => {
          f.range('奥行き', { min: -0.5, max: 1, step: 0.05, fmt: (x) => (x < 0 ? `手前 ${pct(-x)}` : x > 0 ? `奥 ${pct(x)}` : '標準'), get: () => now().depth, set: (x) => ctx.commit(setItem(p(), cut().id, it.id, { depth: x }), '奥行き', `dp-${it.id}`), help: '重なりの順と、カメラが動いたときのずれ方が変わります' });
          if (it.kind !== 'actor') return;
          const act = () => now() as ActorItem;
          f.range('足もとの影', { min: 0, max: 1, step: 0.05, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => act().shadow, set: (x) => ctx.commit(setItem(p(), cut().id, it.id, { shadow: x }), '影', `sh-${it.id}`) });
          for (const [k, name] of [['breath', '呼吸'], ['blink', 'まばたき'], ['sway', '揺れもの']] as const) f.range(name, { min: 0, max: 2, step: 0.05, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => act().auto[k], set: (x) => ctx.commit(setItem(p(), cut().id, it.id, { auto: { ...act().auto, [k]: x } }), name, `au-${it.id}-${k}`) });
        });
        f.row(f.button('カットから消す', () => drop(it.id)));
      });
    },
  };
}
