// ② カット: 長さ・背景・入り方・カメラ・揺れ。
import {
  CAMERA_MOVES, addCut, addEffect, addShake, applyCameraMove, camera, clearKeys, duplicateCut, fitCut, removeCut, removeEffect, removeKey, removeShake, setCut, setCutDuration, setEffect, setKeyEase, setShake,
} from './edit.ts';
import { EFFECTS, effectInfo } from './effects.ts';
import { LAYOUTS, applyLayout, copyLook } from './layouts.ts';
import { IMAGE_ACCEPT } from './media.ts';
import { spanOfCut, layoutOf } from './timeline.ts';
import { CUT_MAX, CUT_MIN, TRANSITIONS } from './types.ts';
import type { Background, Ease, Effect, TransitionKind } from './types.ts';
import { EASE_OPTIONS, Form, deg, h, pct, pickedItem, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';
import { sampleCamera } from './view.ts';

export function mountCut(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  const f = new Form(root);
  const p = () => store.project;
  const cut = () => ctx.now().cut;
  const open = (r: { p: typeof store.project; id: string | null }, label: string): void => {
    if (!r.id) { ctx.toast('これ以上は増やせません', 'error'); return; }
    ctx.commit(r.p, label);
    store.setView({ cutId: r.id, pick: { kind: 'cut' }, frame: spanOfCut(layoutOf(p()), r.id)!.start });
  };
  const bg = (patch: Partial<Background>, merge?: string): void => ctx.commit(setCut(p(), cut().id, { bg: patch }), '背景を変える', merge && `bg-${cut().id}-${merge}`);
  const cam = (): ReturnType<typeof sampleCamera> => { const n = ctx.now(); return sampleCamera(n.cut.camera, n.t); };
  const setCam = (patch: Parameters<typeof camera>[3], m: string): void => { const n = ctx.now(); ctx.commit(camera(p(), n.cut.id, n.t, patch, store.view.autoKey), 'カメラを変える', `cam-${n.cut.id}-${m}-${n.cut.camera.length > 1 || store.view.autoKey ? n.frame : 0}`); };
  /** 選んでいる人（いなければ最初の人）の顔の場所。効果の中心にする。 */
  const faceNow = (): { x: number; y: number } | null => {
    const n = ctx.now(); const pk = pickedItem(store); const it = pk?.kind === 'actor' ? pk : n.cut.items.find((i) => i.kind === 'actor' && !i.hidden);
    const v = it ? ctx.stage.painter.headOf(p(), n.cut, it.id, Math.round(n.t * p().fps)) : null;
    return v && { x: v.face.x / p().width, y: v.face.y / p().height };
  };

  return {
    status: () => `${cut().name}・${sec(cut().duration)}`,
    render() {
      const c = cut(); const v = store.view; const pick = v.pick;
      const shake = pick.kind === 'shake' ? c.shakes.find((s) => s.id === pick.id) : undefined;
      const fx = pick.kind === 'effect' ? c.effects.find((s) => s.id === pick.id) : undefined;
      const actors = c.items.some((i) => i.kind === 'actor' && !i.hidden);
      const key = pick.kind === 'key' && pick.who === null ? pick : null;
      f.build(JSON.stringify([c.id, c.bg.kind, c.bg.fit, c.transition.kind === 'cut', shake?.id, key?.t, fx?.id, actors, c.effects.map((e) => [e.id, e.kind]), p().images.map((a) => [a.id, a.name])]), () => {
        f.row(f.button('＋ カット', () => open(addCut(p(), cut().id), 'カットを足す'), { cls: 'btn-primary' }), f.button('複製', () => open(duplicateCut(p(), cut().id), 'カットを複製')),
          f.button('ここで分ける', () => ctx.split()),
          f.button('消す', () => ctx.commit(removeCut(p(), cut().id), 'カットを消す'), { disabled: () => p().cuts.length <= 1 }));
        f.text('カットの名前', () => cut().name, (x) => ctx.commit(setCut(p(), cut().id, { name: x }), '名前を変える', `cutname-${cut().id}`));
        f.row(f.number('長さ', () => cut().duration, (x) => ctx.commit(setCutDuration(p(), cut().id, x), 'カットの長さ'), { min: CUT_MIN, max: CUT_MAX, step: 0.1, unit: '秒' }),
          f.button('セリフと音に合わせる', () => { const n = fitCut(p(), cut().id); if (n === p()) ctx.toast('合わせる音やセリフがありません'); else ctx.commit(n, 'カットの長さ'); }));

        f.title('背景');
        f.seg('背景', [{ id: 'color', name: '単色' }, { id: 'gradient', name: 'グラデ' }, { id: 'image', name: '絵' }, { id: 'none', name: 'なし' }], () => cut().bg.kind, (x) => {
          if (x === 'image' && !cut().bg.imageId) {
            const first = p().images[0];
            if (first) bg({ kind: 'image', imageId: first.id });
            else { void ctx.pickFiles(IMAGE_ACCEPT, false).then((fs) => ctx.addFiles(fs, { slot: 'bg' })); this.render(); }
            return;
          }
          bg({ kind: x as Background['kind'] });
        }, '「なし」は、WebM・連番 PNG に書き出すと透明になります。MP4 では黒になります');
        if (c.bg.kind === 'color' || (c.bg.kind === 'image' && c.bg.fit === 'contain')) f.row(f.color('色', () => cut().bg.color, (x) => bg({ color: x }, 'c1')));
        if (c.bg.kind === 'gradient') f.row(f.color('上', () => cut().bg.color, (x) => bg({ color: x }, 'c1')), f.color('下', () => cut().bg.color2, (x) => bg({ color2: x }, 'c2')));
        if (c.bg.kind === 'image') {
          f.select('絵', p().images.map((a) => ({ id: a.id, name: a.name })), () => cut().bg.imageId ?? '', (x) => bg({ imageId: x }));
          f.row(f.button('＋ 絵を足す', () => { void ctx.pickFiles(IMAGE_ACCEPT, false).then((fs) => ctx.addFiles(fs, { slot: 'bg' })); }));
          f.seg('合わせ方', [{ id: 'cover', name: '枠を埋める' }, { id: 'contain', name: '全体を見せる' }], () => cut().bg.fit, (x) => bg({ fit: x as Background['fit'] }));
          f.fold('背景の位置とぼかし', () => {
            f.range('拡大', { min: 0.5, max: 3, step: 0.01, fmt: pct, get: () => cut().bg.scale, set: (x) => bg({ scale: x }, 's') });
            f.range('横の位置', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => cut().bg.x, set: (x) => bg({ x }, 'x') });
            f.range('縦の位置', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => cut().bg.y, set: (x) => bg({ y: x }, 'y') });
            f.range('奥行き', { min: 0, max: 1, step: 0.05, fmt: pct, get: () => cut().bg.depth, set: (x) => bg({ depth: x }, 'd'), help: 'カメラが動いたとき、奥の物ほどゆっくり動きます' });
            f.range('ぼかし', { min: 0, max: 0.05, step: 0.001, fmt: (x) => (x > 0 ? (x * 1000).toFixed(0) : 'なし'), get: () => cut().bg.blur, set: (x) => bg({ blur: x }, 'b') });
          });
        }

        f.row(f.button('この背景を全部のカットに', () => ctx.commit(copyLook(p(), cut().id, { bg: true }), '背景を写す'), { cls: 'btn-ghost', disabled: () => p().cuts.length < 2 }));

        if (actors) {
          f.title('並び', '人の置き方とカメラを、まとめて置き直します。場所のキーは消えます');
          const box = f.add(h('div', 'se-chips'));
          for (const l of LAYOUTS) box.append(f.button(l.name, () => ctx.commit(applyLayout(p(), cut().id, l.id, pickedItem(store)?.id ?? null), `並び: ${l.name}`), { hint: l.tip }));
        }

        f.title('入り方');
        f.select('前のカットからの切り替え', TRANSITIONS, () => cut().transition.kind, (x) => ctx.commit(setCut(p(), cut().id, { transition: { kind: x as TransitionKind } }), '切り替え'), 'このカットの頭にかかります。その間も前のカットは動き続けます。全体の長さは変わりません');
        if (c.transition.kind !== 'cut') f.range('切り替えの長さ', { min: 0.1, max: 3, step: 0.05, fmt: sec, get: () => cut().transition.duration, set: (x) => ctx.commit(setCut(p(), cut().id, { transition: { duration: x } }), '切り替え', `tr-${cut().id}`) });

        f.title('カメラ', '画面の「カメラを動かす」（C）を入れて、引いても動かせます');
        const moves = f.add(h('div', 'se-chips'));
        for (const m of CAMERA_MOVES) { const b = f.button(m.name, () => { ctx.commit(applyCameraMove(p(), cut().id, m.id), `カメラ: ${m.name}`); }); moves.append(b); }
        f.range('寄り', { min: 0.3, max: 6, step: 0.01, fmt: pct, get: () => cam().zoom, set: (x) => setCam({ zoom: x }, 'z') });
        f.range('横', { min: -0.5, max: 1.5, step: 0.005, fmt: pct, get: () => cam().x, set: (x) => setCam({ x }, 'x') });
        f.range('縦', { min: -0.5, max: 1.5, step: 0.005, fmt: pct, get: () => cam().y, set: (x) => setCam({ y: x }, 'y') });
        f.range('傾き', { min: -45, max: 45, step: 0.5, fmt: deg, get: () => cam().rot, set: (x) => setCam({ rot: x }, 'r') });
        f.row(f.button('◆ 今の時刻にキー', () => { const n = ctx.now(); ctx.commit(camera(p(), n.cut.id, n.t, {}, true), 'カメラのキー'); }),
          f.button('キーを全部消す', () => { const n = ctx.now(); ctx.commit(clearKeys(p(), n.cut.id, null, n.t), 'カメラのキーを消す'); }, { show: () => cut().camera.length > 1 }));
        if (key) {
          f.select('このキーから次まで', EASE_OPTIONS, () => cut().camera.find((k) => Math.abs(k.t - key.t) < 1e-4)?.ease ?? 'inOut', (x) => ctx.commit(setKeyEase(p(), cut().id, null, key.t, x as Ease), 'キーの間の動き方'));
          f.row(f.button('このキーを消す', () => ctx.commit(removeKey(p(), cut().id, null, key.t), 'キーを消す')));
        }
        f.row(f.button('＋ 揺れ', () => { const n = ctx.now(); const r = addShake(p(), n.cut.id, n.t); if (r.id) { ctx.commit(r.p, '揺れを足す'); store.setView({ pick: { kind: 'shake', id: r.id } }); } }, { tip: '今の時刻から画面を揺らす' }));
        if (shake) {
          const s = () => cut().shakes.find((x) => x.id === shake.id) ?? shake;
          const set = (patch: Parameters<typeof setShake>[3], m: string): void => ctx.commit(setShake(p(), cut().id, shake.id, patch), '揺れを変える', `shake-${shake.id}-${m}`);
          f.range('揺れの強さ', { min: 0.002, max: 0.1, step: 0.002, fmt: (x) => String(Math.round(x * 1000)), get: () => s().amp, set: (x) => set({ amp: x }, 'a') });
          f.range('揺れの細かさ', { min: 2, max: 30, step: 1, fmt: String, get: () => s().freq, set: (x) => set({ freq: x }, 'f') });
          f.range('揺れの長さ', { min: 0.05, max: 5, step: 0.05, fmt: sec, get: () => s().duration, set: (x) => set({ duration: x }, 'd') });
          f.row(f.button('揺れを消す', () => ctx.commit(removeShake(p(), cut().id, shake.id), '揺れを消す')));
        }

        f.title('効果', '画面に重ねる線や天気です。雨や雪はカットの間ずっと、集中線や閃光は今の時刻から出ます。タイムラインで長さを変えられます');
        for (const g of ['漫画', '天気', '光'] as const) {
          const box = f.add(h('div', 'se-chips')); box.append(h('span', 'se-chiplab', g));
          for (const e of EFFECTS.filter((x) => x.group === g)) box.append(f.button(`＋ ${e.name}`, () => {
            const n = ctx.now(); const at = e.has.includes('center') ? faceNow() : null;
            const r = addEffect(p(), n.cut.id, n.t, e.id, at ?? {});
            if (!r.id) { ctx.toast('これ以上は効果を足せません', 'error'); return; }
            ctx.commit(r.p, `効果: ${e.name}`); store.setView({ pick: { kind: 'effect', id: r.id } });
          }));
        }
        if (c.effects.length) {
          const box = f.add(h('div', 'se-chips')); box.append(h('span', 'se-chiplab', '入れた物'));
          for (const e of c.effects) { const b = f.button(effectInfo(e.kind).name, () => store.setView({ pick: store.view.pick.kind === 'effect' && store.view.pick.id === e.id ? { kind: 'none' } : { kind: 'effect', id: e.id } })); b.setAttribute('aria-pressed', String(e.id === fx?.id)); box.append(b); }
        }
        if (fx) {
          const info = effectInfo(fx.kind);
          const s = () => cut().effects.find((x) => x.id === fx.id) ?? fx;
          const set = (patch: Partial<Omit<Effect, 'id'>>, m: string): void => ctx.commit(setEffect(p(), cut().id, fx.id, patch), '効果を変える', `fx-${fx.id}-${m}`);
          f.range(fx.kind === 'bars' ? '帯の太さ' : fx.kind === 'flash' || fx.kind === 'vignette' ? '濃さ' : '量', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => s().amount, set: (x) => set({ amount: x }, 'a') });
          if (info.has.includes('speed')) f.range('速さ', { min: 0, max: 3, step: 0.05, fmt: (x) => (x > 0 ? `${x.toFixed(2)} 倍` : '止める'), get: () => s().speed, set: (x) => set({ speed: x }, 's') });
          if (info.has.includes('angle')) f.range('向き', { min: 0, max: 355, step: 5, fmt: deg, get: () => (s().angle + 720) % 360, set: (x) => set({ angle: x }, 'r') });
          if (info.has.includes('center')) { f.range('中心の横', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => s().x, set: (x) => set({ x }, 'x') }); f.range('中心の縦', { min: 0, max: 1, step: 0.01, fmt: pct, get: () => s().y, set: (x) => set({ y: x }, 'y') }); }
          f.seg('重なり', [{ id: 'back', name: '人の後ろ' }, { id: 'front', name: '人の前' }], () => s().layer, (x) => set({ layer: x as Effect['layer'] }, 'l'));
          f.toggle('カットの終わりまで', () => s().duration === null, (x) => set({ duration: x ? null : Math.max(0.2, Math.min(info.duration ?? 2, cut().duration - s().start)) }, 'e'));
          f.row(f.color('色', () => s().color, (x) => set({ color: x }, 'c')), f.number('始まり', () => Math.max(0, s().start), (x) => set({ start: x }, 't'), { min: 0, max: CUT_MAX, step: 0.1, unit: '秒' }));
          f.row(f.button('効果を消す', () => ctx.commit(removeEffect(p(), cut().id, fx.id), '効果を消す')),
            f.button('続く効果を全部のカットに', () => ctx.commit(copyLook(p(), cut().id, { effects: true }), '効果を写す'), { cls: 'btn-ghost', disabled: () => p().cuts.length < 2 || !cut().effects.some((e) => e.duration === null), hint: '「カットの終わりまで」の効果だけを、ほかのカットの効果と入れ替えます' }));
        }
      });
    },
  };
}
