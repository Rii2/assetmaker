// ① 作品と素材: 枠の大きさ・出演者・絵・音。
import { inlineInput } from '../rig/ui-motion-dom.ts';
import {
  addActor, addClip, addImageItem, castUses, removeCast, removeImage, removeSound, renameCast, setCut, setProject,
} from './edit.ts';
import { IMAGE_ACCEPT, SOUND_ACCEPT } from './media.ts';
import { FRAME_MAX, FRAME_MIN, FRAME_SIZES, SCENE_FPS } from './types.ts';
import type { Ending } from './types.ts';
import { Form, h, objId, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';

export function mountAssets(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  const f = new Form(root);
  let renaming: string | null = null; let freeOpen = false;
  const p = () => store.project;

  const drop = async (what: string, uses: number, run: () => void): Promise<void> => {
    if (uses > 0 && !(await ctx.confirm(`「${what}」は使われています。消すとカットからも無くなります`, '消す'))) return;
    run();
  };
  const imageUses = (id: string): number => p().cuts.filter((c) => c.bg.imageId === id || c.items.some((i) => i.kind === 'image' && i.imageId === id)).length;
  const soundUses = (id: string): number => p().music.filter((m) => m.soundId === id).length + p().cuts.filter((c) => c.sounds.some((s) => s.soundId === id) || c.lines.some((l) => l.soundId === id)).length;
  const place = (r: { p: typeof store.project; id: string | null }, label: string, step: 3 | 4, kind: 'item' | 'sound' | 'music'): void => {
    if (!r.id) { ctx.toast('これ以上は置けません', 'error'); return; }
    ctx.commit(r.p, label);
    store.setView({ pick: { kind, id: r.id }, step });
  };

  return {
    status: () => `${p().width}×${p().height}・キャラ ${p().cast.length}`,
    render() {
      const q = p();
      const free = freeOpen || !FRAME_SIZES.some((s) => s.w === q.width && s.h === q.height);
      const shown = q.sounds.filter((s) => !s.voice);
      const key = JSON.stringify([free, renaming, q.cast.map((c) => [c.id, c.name, objId(c.character)]), q.images.map((a) => [a.id, a.name, !!ctx.media.image(a)]), shown.map((a) => [a.id, a.name]), ctx.media.broken]);
      f.build(key, () => {
        f.select('大きさ', [...FRAME_SIZES.map((s) => ({ id: s.id, name: `${s.name}（${s.w}×${s.h}）` })), { id: 'free', name: '自由' }],
          () => (freeOpen ? 'free' : FRAME_SIZES.find((s) => s.w === p().width && s.h === p().height)?.id ?? 'free'),
          (v) => { const s = FRAME_SIZES.find((x) => x.id === v); freeOpen = !s; if (s) ctx.commit(setProject(p(), { width: s.w, height: s.h }), '大きさを変える'); this.render(); },
          '置いた物の場所と大きさは、枠に対する割合で覚えています。後から縦横を変えても、だいたい同じ所に出ます');
        if (free) f.row(
          f.number('幅', () => p().width, (v) => ctx.commit(setProject(p(), { width: v }), '大きさを変える'), { min: FRAME_MIN, max: FRAME_MAX, step: 2, digits: 0 }),
          f.number('高さ', () => p().height, (v) => ctx.commit(setProject(p(), { height: v }), '大きさを変える'), { min: FRAME_MIN, max: FRAME_MAX, step: 2, digits: 0 }),
        );
        f.seg('1 秒のコマ数', SCENE_FPS.map((n) => ({ id: String(n), name: String(n) })), () => String(p().fps), (v) => ctx.commit(setProject(p(), { fps: Number(v) }), 'コマ数を変える'), '12 は手描きアニメ風、30 は普通の動画、60 はなめらか');
        f.seg('終わり方', [{ id: 'none', name: 'そのまま' }, { id: 'black', name: '暗く' }, { id: 'white', name: '白く' }], () => p().ending.kind, (v) => ctx.commit(setProject(p(), { ending: { ...p().ending, kind: v as Ending['kind'] } }), '終わり方'));

        f.title('キャラ', '10 アニメのキャラの写しです。10 で直した後は「10 の今のキャラに入れ替える」で新しくできます');
        for (const m of q.cast) {
          const row = h('div', 'se-asset');
          if (renaming === m.id) {
            row.append(ctx.castThumb(m.id), inlineInput(m.name, 'キャラの名前', (v) => { renaming = null; if (v !== null) ctx.commit(renameCast(p(), m.id, v), '名前を変える'); this.render(); }));
          } else row.append(ctx.castThumb(m.id), h('span', 'se-asset-name', m.name),
            f.button('置く', () => place(addActor(p(), store.view.cutId, m.id), 'キャラを置く', 3, 'item'), { tip: '今のカットに置く' }),
            f.more(`${m.name} の操作`, () => [
              { label: '名前を変える', run: () => { renaming = m.id; this.render(); } },
              { label: '10 の今のキャラに入れ替える', run: () => ctx.replaceWithRig(m.id) },
              { sep: true, label: '', run: () => {} },
              { label: '消す', danger: true, run: () => { void drop(m.name, castUses(p(), m.id), () => ctx.commit(removeCast(p(), m.id), 'キャラを消す')); } },
            ]));
          f.add(row);
        }
        f.row(f.button('＋ 10 アニメから', () => ctx.addRigCast()), f.button('＋ .amchar', () => { void ctx.pickFiles('.amchar', true).then((x) => ctx.addFiles(x)); }), f.button('＋ サンプル', () => ctx.addSampleCast()));

        f.title('絵', '背景・小物・ロゴなど。PNG（透明も）・JPEG・WebP');
        for (const a of q.images) {
          const row = h('div', 'se-asset');
          row.append(ctx.imageThumb(a.id), h('span', 'se-asset-name', a.name),
            f.button('置く', () => place(addImageItem(p(), store.view.cutId, a.id), '絵を置く', 3, 'item'), { tip: '今のカットに置く' }),
            f.more(`${a.name} の操作`, () => [
              { label: '今のカットの背景にする', run: () => { ctx.commit(setCut(p(), store.view.cutId, { bg: { kind: 'image', imageId: a.id } }), '背景を変える'); } },
              { label: 'すべてのカットの背景にする', run: () => { let z = p(); for (const c of z.cuts) z = setCut(z, c.id, { bg: { kind: 'image', imageId: a.id } }); ctx.commit(z, '背景を変える'); } },
              { sep: true, label: '', run: () => {} },
              { label: '消す', danger: true, run: () => { void drop(a.name, imageUses(a.id), () => ctx.commit(removeImage(p(), a.id), '絵を消す')); } },
            ]));
          f.add(row);
        }
        f.row(f.button('＋ 絵を足す', () => { void ctx.pickFiles(IMAGE_ACCEPT, true).then((x) => ctx.addFiles(x)); }));

        f.title('音', 'BGM・効果音・録音した声。WAV・MP3・M4A・OGG・FLAC');
        for (const a of shown) {
          const row = h('div', 'se-asset');
          const play = h('button', 'se-play', '▶'); play.type = 'button'; play.setAttribute('aria-label', `${a.name} を聞く`);
          play.addEventListener('click', () => ctx.audition(a.id));
          row.append(play, h('span', 'se-asset-name', a.name), h('span', 'se-sub', sec(a.duration)),
            f.button('置く', () => place(addClip(p(), store.view.cutId, a.id, ctx.now().t), '効果音を置く', 4, 'sound'), { tip: '今の時刻に効果音として置く' }),
            f.more(`${a.name} の操作`, () => [
              { label: 'BGM にする（頭から）', run: () => place(addClip(p(), null, a.id, 0), 'BGM を置く', 4, 'music') },
              { label: 'BGM にする（今の時刻から）', run: () => place(addClip(p(), null, a.id, store.view.frame / p().fps), 'BGM を置く', 4, 'music') },
              { sep: true, label: '', run: () => {} },
              { label: '消す', danger: true, run: () => { void drop(a.name, soundUses(a.id), () => ctx.commit(removeSound(p(), a.id), '音を消す')); } },
            ]));
          f.add(row);
        }
        f.row(f.button('＋ 音を足す', () => { void ctx.pickFiles(SOUND_ACCEPT, true).then((x) => ctx.addFiles(x)); }));
        if (ctx.media.broken.length) f.note(`読めなかった素材: ${ctx.media.broken.join('・')}`);
      });
    },
  };
}
