// ④ 照明: ひと押しの照明・周りの明るさ・光の一覧と、選んでいる光・立体感。
import { clearKeys, removeKey, setItem, setKeyEase } from './edit.ts';
import { copyLook } from './layouts.ts';
import { LIGHT_KINDS, LIGHTING_DEFAULT, LIGHTING_LOOKS, addLight, applyLook, clearLighting, lightKindName, placeLight, removeLight, sampleLightKey, setLight, setLighting } from './lights.ts';
import type { Ease, LightKey, Lighting, SceneLight } from './types.ts';
import { EASE_OPTIONS, Form, deg, h, pct, pickedLight } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';

const depthText = (x: number): string => (x < 0 ? `手前 ${pct(-x)}` : x > 0 ? `奥 ${pct(x)}` : '人と同じ');

export function mountLight(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  const parts = [h('div', 'se-sec'), h('div', 'se-sec'), h('div', 'se-sec')]; root.append(...parts);
  const top = new Form(parts[0]); const f = new Form(parts[1]); const end = new Form(parts[2]);
  const p = () => store.project;
  const cut = () => ctx.now().cut;
  const lit = (): Lighting => cut().lighting ?? LIGHTING_DEFAULT;
  const all = (patch: Partial<Omit<Lighting, 'lights'>>, merge?: string): void => ctx.commit(setLighting(p(), cut().id, patch), '照明を変える', merge && `lt-${cut().id}-${merge}`);

  return {
    status() { const l = cut().lighting; return !l ? 'なし' : !l.on ? '切っています' : l.lights.length ? `${l.lights.length} 個` : '周りの明るさだけ'; },
    render() {
      const c = cut(); const g = c.lighting; const id = pickedLight(store); const cur = g?.lights.find((l) => l.id === id); const v = store.view.pick; const key = v.kind === 'key' && cur ? v : null;
      top.build(JSON.stringify([c.id, !!g, g?.lights.map((l) => [l.id, l.name, l.kind]), id]), () => {
        const box = top.add(h('div', 'se-chips'));
        for (const l of LIGHTING_LOOKS) box.append(top.button(l.name, () => { ctx.commit(applyLook(p(), cut().id, l.id), `照明: ${l.name}`); store.setView({ pick: { kind: 'none' } }); }, { hint: `${l.tip}（今ある光は入れ替わります）` }));
        if (!g) top.note('押すと、このカットに光が当たります。絵の輪郭と線から立体感を作るので、準備は要りません');
        else {
          top.toggle('照明を使う', () => lit().on, (x) => all({ on: x }));
          top.range('周りの明るさ', { min: 0, max: 1.5, step: 0.01, fmt: pct, get: () => lit().level, set: (x) => all({ level: x }, 'lv'), help: '光の当たらない所の明るさ。下げるほど、置いた光が目立ちます' });
          top.row(top.color('周りの色', () => lit().ambient, (x) => all({ ambient: x }, 'am')));
          top.seg('陰の付き方', [{ id: 'soft', name: 'なめらか' }, { id: 'toon', name: 'アニメ塗り' }], () => lit().look, (x) => all({ look: x as Lighting['look'] }));
          top.range('つや', { min: 0, max: 1, step: 0.01, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => lit().gloss, set: (x) => all({ gloss: x }, 'gl') });
        }
        top.title('光', '画面の丸い印を引いて動かせます。四角い印は「遠くの光」で、印のある方角から当たります');
        if (g?.lights.length) {
          const list = top.add(h('div', 'se-list')); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '光');
          for (const l of g.lights) {
            const row = h('div', 'se-item'); const now = (): SceneLight => lit().lights.find((x) => x.id === l.id) ?? l;
            const sw = h('i', 'se-lamp'); top.on(() => { sw.style.background = now().color; });
            const sel = h('button', 'se-item-name', l.name); sel.type = 'button'; sel.setAttribute('role', 'option'); sel.setAttribute('aria-selected', String(l.id === id));
            sel.addEventListener('click', () => store.setView({ pick: { kind: 'light', id: l.id } }));
            const eye = h('button', 'se-eye'); eye.type = 'button';
            eye.addEventListener('click', () => ctx.commit(setLight(p(), cut().id, l.id, { off: !now().off }), '光を点ける・消す'));
            top.on(() => { eye.textContent = now().off ? '消灯中' : '点灯'; eye.setAttribute('aria-pressed', String(now().off)); });
            row.append(sw, sel, eye, top.more(`${l.name} の操作`, () => [{ label: '消す', danger: true, run: () => ctx.commit(removeLight(p(), cut().id, l.id), '光を消す') }]));
            list.append(row);
          }
        }
        const adds = top.add(h('div', 'se-chips'));
        for (const k of LIGHT_KINDS) adds.append(top.button(`＋ ${k.name}`, () => {
          const r = addLight(p(), cut().id, k.id);
          if (!r.id) { ctx.toast('光は 8 個までです', 'error'); return; }
          ctx.commit(r.p, `光を足す: ${k.name}`); store.setView({ pick: { kind: 'light', id: r.id } });
        }, { hint: k.tip }));
      });

      f.build(JSON.stringify([c.id, id, cur?.kind, key?.t]), () => {
        if (!cur) return;
        const s = (): SceneLight => lit().lights.find((l) => l.id === cur.id) ?? cur;
        const at = () => sampleLightKey(s().keys, ctx.now().t);
        const set = (patch: Partial<Omit<SceneLight, 'id' | 'keys'>>, m?: string): void => ctx.commit(setLight(p(), cut().id, cur.id, patch), '光を変える', m && `li-${cur.id}-${m}`);
        const move = (patch: Partial<Omit<LightKey, 't'>>, m: string): void => { const n = ctx.now(); ctx.commit(placeLight(p(), n.cut.id, cur.id, n.t, patch, store.view.autoKey), '光を動かす', `lp-${cur.id}-${m}-${s().keys.length > 1 || store.view.autoKey ? n.frame : 0}`); };
        f.title(`${lightKindName(cur.kind)}の設定`);
        f.text('名前', () => s().name, (x) => set({ name: x }, 'n'));
        f.range('明るさ', { min: 0, max: 3, step: 0.01, fmt: pct, get: () => at().level, set: (x) => move({ level: x }, 'l') });
        f.row(f.color('光の色', () => s().color, (x) => set({ color: x }, 'c')));
        f.seg('当てる側', [{ id: 'front', name: '前から' }, { id: 'back', name: '後ろから' }], () => (s().depth > 0 ? 'back' : 'front'), (x) => set({ depth: x === 'back' ? 0.25 : -0.25 }), '後ろからの光は、輪郭だけが光ります');
        f.range('奥行き', { min: -0.5, max: 1, step: 0.01, fmt: depthText, get: () => s().depth, set: (x) => set({ depth: x }, 'd'), help: '置いた物の奥行きと同じ目盛りです。物より手前なら前から、奥なら後ろから当たります' });
        if (cur.kind !== 'sun') f.range('届く広さ', { min: 0.05, max: 3, step: 0.01, fmt: pct, get: () => s().radius, set: (x) => set({ radius: x }, 'r') });
        if (cur.kind === 'spot') { f.range('向き', { min: 0, max: 359, step: 1, fmt: deg, get: () => s().angle, set: (x) => set({ angle: x }, 'a'), help: '90° で真下を照らします' }); f.range('広がり', { min: 5, max: 170, step: 1, fmt: deg, get: () => s().cone, set: (x) => set({ cone: x }, 'w') }); }
        f.range('横', { min: -1, max: 2, step: 0.005, fmt: pct, get: () => at().x, set: (x) => move({ x }, 'x') });
        f.range('縦', { min: -1, max: 2, step: 0.005, fmt: pct, get: () => at().y, set: (x) => move({ y: x }, 'y') });
        f.range('ゆらぎ', { min: 0, max: 1, step: 0.01, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => s().flicker, set: (x) => set({ flicker: x }, 'f'), help: 'ろうそくやネオンのように、明るさがゆれます' });
        if (cur.kind !== 'sun') f.range('光の玉', { min: 0, max: 1, step: 0.01, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => s().glow, set: (x) => set({ glow: x }, 'g'), help: '光っている所そのものを、画面に見せます' });
        f.row(f.button('◆ 今の時刻にキー', () => { const n = ctx.now(); ctx.commit(placeLight(p(), n.cut.id, cur.id, n.t, {}, true), '照明のキー'); }, { tip: '2 か所にキーを打つと、光が動きます' }),
          f.button('キーを全部消す', () => { const n = ctx.now(); ctx.commit(clearKeys(p(), n.cut.id, cur.id, n.t), 'キーを消す'); }, { show: () => s().keys.length > 1 }));
        if (key) {
          f.select('このキーから次まで', EASE_OPTIONS, () => s().keys.find((k) => Math.abs(k.t - key.t) < 1e-4)?.ease ?? 'inOut', (x) => ctx.commit(setKeyEase(p(), cut().id, cur.id, key.t, x as Ease), 'キーの間の動き方'));
          f.row(f.button('このキーを消す', () => ctx.commit(removeKey(p(), cut().id, cur.id, key.t), 'キーを消す')));
        }
      });

      const bgId = c.bg.kind === 'image' ? c.bg.imageId : null;
      end.build(JSON.stringify([c.id, !!g, c.items.map((i) => [i.id, i.name]), bgId, p().cuts.length > 1]), () => {
        if (!g) return;
        end.title('立体感', '絵の輪郭と線から、自動で作ります。気になる物だけ直せます。直した立体感は、どのカットでも同じになります');
        const seen = new Set<string>();
        for (const it of c.items) {
          const src = it.kind === 'actor' ? it.castId : it.imageId; const row = h('div', 'se-asset');
          const now = () => cut().items.find((i) => i.id === it.id) ?? it;
          const on = end.button('光を受ける', () => ctx.commit(setItem(p(), cut().id, it.id, { unlit: !(now().unlit === true) }), '光を受ける・受けない'), { hint: '光る看板や、画面に貼る文字では外します' }); end.on(() => on.setAttribute('aria-pressed', String(now().unlit !== true)));
          row.append(it.kind === 'actor' ? ctx.castThumb(src) : ctx.imageThumb(src), h('span', 'se-asset-name', it.name), on);
          if (!seen.has(src)) { seen.add(src); row.append(end.button('直す…', () => ctx.editRelief(it.kind === 'actor' ? 'cast' : 'image', src))); }
          end.add(row);
        }
        if (bgId) { const row = h('div', 'se-asset'); row.append(ctx.imageThumb(bgId), h('span', 'se-asset-name', '背景の絵'), end.button('直す…', () => ctx.editRelief('image', bgId), { hint: '背景の絵は、はじめは平らです' })); end.add(row); }
        end.row(end.button('この照明を全部のカットに', () => ctx.commit(copyLook(p(), cut().id, { lighting: true }), '照明を写す'), { cls: 'btn-ghost', disabled: () => p().cuts.length < 2 }),
          end.button('照明を外す', () => { ctx.commit(clearLighting(p(), cut().id), '照明を外す'); store.setView({ pick: { kind: 'none' } }); }, { cls: 'btn-ghost' }));
      });
    },
  };
}
