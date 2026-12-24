// ① 作品と素材: 枠の大きさ・出演者・絵・音。
import './scene-voices.css';
import { AMMOTION_MAX_BYTES, motionFromJson } from '../rig/motion-edit.ts';
import { RigError } from '../rig/types.ts';
import { say } from '../rig/ui-live-dom.ts';
import { inlineInput } from '../rig/ui-motion-dom.ts';
import { addCastMotion } from './cast-motion.ts';
import {
  addActor, addClip, addLayer, addImageItem, castUses, removeCast, removeImage, removeSound, renameCast, setCut, setProject,
} from './edit.ts';
import { IMAGE_ACCEPT, SOUND_ACCEPT } from './media.ts';
import { addMannequin } from './sample.ts';
import { buildFromScript, parseScript } from './script.ts';
import type { Script } from './script.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { FRAME_MAX, FRAME_MIN, FRAME_SIZES, SCENE_FPS, SceneError } from './types.ts';
import type { Ending } from './types.ts';
import { Form, h, objId, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';

export function mountAssets(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  // 台本の欄は別にする（文を打っている間に、絵の読み込みなどで作り直さないため）
  const parts = [h('div', 'se-sec'), h('div', 'se-sec'), h('div', 'se-sec')]; root.append(...parts);
  const size = new Form(parts[0]); const sf = new Form(parts[1]); const f = new Form(parts[2]);
  let renaming: string | null = null; let freeOpen = false;
  const p = () => store.project;

  const drop = async (what: string, uses: number, run: () => void): Promise<void> => {
    if (uses > 0 && !(await ctx.confirm(`「${what}」は使われています。消すとカットからも無くなります`, '消す'))) return;
    run();
  };
  const imageUses = (id: string): number => p().cuts.filter((c) => c.bg.imageId === id || c.items.some((i) => i.kind === 'image' && i.imageId === id)).length + p().images.filter((a) => a.normalId === id).length;
  const soundUses = (id: string): number => p().music.filter((m) => m.soundId === id).length + p().cuts.filter((c) => c.sounds.some((s) => s.soundId === id) || c.lines.some((l) => l.soundId === id)).length;
  const place = (r: { p: typeof store.project; id: string | null }, label: string, step: 3 | 4, kind: 'item' | 'sound' | 'music'): void => {
    if (!r.id) { ctx.toast('これ以上は置けません', 'error'); return; }
    ctx.commit(r.p, label);
    store.setView({ pick: { kind, id: r.id }, step });
  };

  /** 「アニメ」から書き出した自分の動きを、この出演者に足す（読めない・合わない物は飛ばして、訳を言う）。 */
  async function addMotions(castId: string): Promise<void> {
    const files = await ctx.pickFiles('.ammotion', true);
    if (!files.length) return;
    const name = (): string => p().cast.find((m) => m.id === castId)?.name ?? ''; const added: string[] = []; const had: string[] = []; const failed = new Set<string>();
    await ctx.run(1, '動きを読んでいます', async () => {
      for (const file of files) {
        try {
          const a = motionFromJson(file.size > AMMOTION_MAX_BYTES ? '' : await file.text(), file.size);
          await ctx.settled();
          const r = addCastMotion(p(), a, castId);
          if (!r.castId) failed.add(r.why); else if (r.p === p()) had.push(a.name); else { ctx.commit(r.p, '動きを足す', `job-motions-${castId}-${objId(files)}`); added.push(a.name); }
        } catch (e) { if (!(e instanceof RigError)) throw e; failed.add(`「${file.name}」を読めませんでした。${e.message}${/ください$/.test(e.message) ? '' : '。「アニメ」で書き出した .ammotion を選んでください'}`); } // 訳が、次にする事まで言っていれば足さない
      }
      if (failed.size) throw new SceneError('bad_file', `${[...failed].slice(0, 2).join('。')}${failed.size > 2 ? `（ほか ${failed.size - 2} 個）` : ''}`);
    });
    const list = (x: readonly string[]): string => `${x.slice(0, 3).map((n) => `「${n}」`).join('')}${x.length > 3 ? ` ほか ${x.length - 3} 個` : ''}`;
    if (added.length) ctx.toast(`${list(added)}を「${name()}」に足しました。「キャラと絵」の「動き」から選べます`);
    else if (had.length) ctx.toast(`${list(had)}は、もう「${name()}」の動きに入っています`);
  }

  // ---- 台本 ----
  const script: { text: string; read: Script; cast: Record<string, string>; unit: 'scene' | 'line'; look: 'subtitle' | 'bubble'; vertical: boolean; shots: boolean; replace: boolean } = { text: '', read: parseScript(''), cast: Object.create(null) as Record<string, string>, unit: 'line', look: 'subtitle', vertical: true, shots: true, replace: false };
  store.subscribe((what) => { if (what === 'load') script.cast = Object.create(null) as Record<string, string>; }); // 出演者の番号は作品ごとの物
  /** 名前 → 出演者。選んでいなければ、同じ名前の人 → まだ使っていない人 → 新しい人形（6 人まで）。 */
  function rolesOf(people: readonly string[]): Record<string, string> {
    const out = Object.create(null) as Record<string, string>; const cast = p().cast; const used = new Set<string>();
    const put = (w: string, id: string): void => { out[w] = id; used.add(id); };
    for (const w of people) { const v = script.cast[w]; const same = cast.find((m) => m.name === w); if (v !== undefined && (v === '' || v === 'new' || cast.some((m) => m.id === v))) put(w, v); else if (same) put(w, same.id); }
    let made = 0;
    for (const w of people) if (out[w] === undefined) { const m = cast.find((x) => !used.has(x.id)); if (m) put(w, m.id); else out[w] = made++ < 6 ? 'new' : ''; }
    return out;
  }
  function build(): void {
    const s = parseScript(script.text, p().cast.map((m) => m.name)); const roles = rolesOf(s.people);
    let q = p(); const cast = Object.create(null) as Record<string, string | null>; const skins = Object.create(null) as Record<string, string | null>; const made: [string, string][] = []; let n = 0;
    for (const w of s.people) {
      if (roles[w] !== 'new') { cast[w] = roles[w] || null; continue; }
      const r = addMannequin(q, w); q = r.p; cast[w] = r.id; if (r.id) made.push([w, r.id]);
      // 同じ人形が並ばないように、1 人おきに色違いにする
      const look = r.id ? q.cast.find((m) => m.id === r.id)!.character.skins : [];
      if (n++ % 2 && look.length) skins[w] = look[look.length - 1].id;
    }
    const b = buildFromScript(q, s, { unit: script.unit, cast, skins, look: script.look, vertical: script.vertical, shots: script.shots, replace: script.replace }, store.view.cutId);
    if (!b.first) { ctx.toast('カットを足せませんでした。カットの数か長さがいっぱいです', 'error'); return; }
    ctx.commit(b.p, '台本からカットを作る');
    for (const [w, id] of made) script.cast[w] = id; // もう一度作るときは、同じ人形を使う
    store.setView({ cutId: b.first, pick: { kind: 'cut' }, frame: spanOfCut(layoutOf(p()), b.first)!.start });
    ctx.toast(b.dropped ? `カットを ${b.made} 個作りました。長さがいっぱいで、セリフ ${b.dropped} 個は入りませんでした` : `カットを ${b.made} 個作りました`, b.dropped ? 'error' : 'info');
  }

  return {
    status: () => `${p().width}×${p().height}・キャラ ${p().cast.length}`,
    render() {
      const q = p();
      const free = freeOpen || !FRAME_SIZES.some((s) => s.w === q.width && s.h === q.height);
      const shown = q.sounds.filter((s) => !s.voice);
      size.build(String(free), () => {
        size.select('大きさ', [...FRAME_SIZES.map((s) => ({ id: s.id, name: `${s.name}（${s.w}×${s.h}）` })), { id: 'free', name: '自由' }],
          () => (freeOpen ? 'free' : FRAME_SIZES.find((s) => s.w === p().width && s.h === p().height)?.id ?? 'free'),
          (v) => { const s = FRAME_SIZES.find((x) => x.id === v); freeOpen = !s; if (s) ctx.commit(setProject(p(), { width: s.w, height: s.h }), '大きさを変える'); this.render(); },
          '置いた物の場所と大きさは、枠に対する割合で覚えています。後から縦横を変えても、だいたい同じ所に出ます');
        if (free) size.row(
          size.number('幅', () => p().width, (v) => ctx.commit(setProject(p(), { width: v }), '大きさを変える'), { min: FRAME_MIN, max: FRAME_MAX, step: 2, digits: 0 }),
          size.number('高さ', () => p().height, (v) => ctx.commit(setProject(p(), { height: v }), '大きさを変える'), { min: FRAME_MIN, max: FRAME_MAX, step: 2, digits: 0 }),
        );
        size.seg('1 秒のコマ数', SCENE_FPS.map((n) => ({ id: String(n), name: String(n) })), () => String(p().fps), (v) => ctx.commit(setProject(p(), { fps: Number(v) }), 'コマ数を変える'), '12 は手描きアニメ風、30 は普通の動画、60\u00a0はなめらか');
        size.seg('終わり方', [{ id: 'none', name: 'そのまま' }, { id: 'black', name: '暗く' }, { id: 'white', name: '白く' }], () => p().ending.kind, (v) => ctx.commit(setProject(p(), { ending: { ...p().ending, kind: v as Ending['kind'] } }), '終わり方'));
      });
      sf.build('script', () => {
        sf.fold('台本からカットを作る', () => {
          say(sf.note(''), '名前「セリフ」か 名前：セリフ を 1 行ずつ。|# 題 か --- で場面を分けます');
          const box = sf.add(h('textarea', 'ra-input se-script')); box.rows = 7; box.dataset.fid = 'script'; box.setAttribute('aria-label', '台本'); box.maxLength = 60_000; box.value = script.text;
          box.placeholder = '# 放課後の教室\nアキ「ねえ、もう帰る？」\nハル「うん。いっしょに行こう」\n（夕焼け）\n---\nハル：待ってよ！！';
          const who = sf.add(h('div', 'se-cast')); let shownFor = '';
          let wait = 0;
          box.addEventListener('input', () => { script.text = box.value; clearTimeout(wait); wait = window.setTimeout(() => { script.read = parseScript(script.text, p().cast.map((m) => m.name)); this.render(); }, 200); });
          // 文を打っている間に欄ごと作り直さない（変換中の字が消えるため）。変わるのは配役だけ
          sf.on(() => {
            const people = script.read.people; const key2 = JSON.stringify([people, p().cast.map((m) => [m.id, m.name])]);
            if (key2 !== shownFor) {
              shownFor = key2;
              who.replaceChildren(...people.map((w) => {
                const row = h('label', 'se-castrow'); const s = h('select', 'ra-input'); s.setAttribute('aria-label', `${w} を演じるキャラ`); s.dataset.who = w;
                for (const o of [...p().cast.map((m) => ({ id: m.id, name: m.name })), { id: 'new', name: '＋ 人形を足す' }, { id: '', name: '画面に出さない' }]) { const e = h('option', undefined, o.name); e.value = o.id; s.append(e); }
                s.addEventListener('change', () => { script.cast[w] = s.value; });
                row.append(h('span', 'se-ell', w), s);
                return row;
              }));
            }
            const roles = rolesOf(people);
            for (const s of who.querySelectorAll('select')) s.value = roles[s.dataset.who!] ?? '';
          });
          sf.seg('カットの分け方', [{ id: 'line', name: 'セリフごと' }, { id: 'scene', name: '場面ごと' }], () => script.unit, (x) => { script.unit = x as 'line' | 'scene'; this.render(); });
          sf.seg('文字の出し方', [{ id: 'subtitle', name: '字幕' }, { id: 'bubble', name: '吹き出し' }], () => script.look, (x) => { script.look = x as typeof script.look; this.render(); });
          const tate = sf.toggle('縦書きにする', () => script.vertical, (x) => { script.vertical = x; this.render(); }); sf.on(() => { tate.hidden = script.look !== 'bubble'; });
          sf.toggle('話す人に寄ったり引いたりする', () => script.shots, (x) => { script.shots = x; this.render(); });
          sf.toggle('今あるカットを全部消して作り直す', () => script.replace, (x) => { script.replace = x; this.render(); }, '入れないと、いちばん後ろに足します。どちらも Ctrl+Z で戻せます');
          const tally = sf.note('');
          sf.on(() => { const r = script.read; const n = r.scenes.reduce((a, x) => a + x.lines.length, 0); tally.textContent = n ? `場面 ${r.scenes.length}・セリフ ${n}${r.notes ? `・使わないト書き ${r.notes}` : ''}` : 'まだセリフがありません'; });
          sf.row(sf.button('カットを作る', () => build(), { cls: 'btn-primary', disabled: () => !script.read.scenes.some((x) => x.lines.length) }));
        });
      });
      const key = JSON.stringify([renaming, q.cast.map((c) => [c.id, c.name, objId(c.character)]), q.images.map((a) => [a.id, a.name, !!ctx.media.image(a)]), shown.map((a) => [a.id, a.name]), ctx.media.broken]);
      f.build(key, () => {
        f.title('キャラ', '「アニメ」のキャラの写しです。直した後は「アニメの今のキャラに入れ替える」\u2060で新しくできます');
        for (const m of q.cast) {
          const row = h('div', 'se-asset');
          if (renaming === m.id) {
            row.append(ctx.castThumb(m.id), inlineInput(m.name, 'キャラの名前', (v) => { renaming = null; if (v !== null) ctx.commit(renameCast(p(), m.id, v), '名前を変える'); this.render(); }));
          } else row.append(ctx.castThumb(m.id), h('span', 'se-asset-name', m.name),
            f.button('置く', () => place(addActor(p(), store.view.cutId, m.id), 'キャラを置く', 3, 'item'), { tip: '今のカットに置く' }),
            f.more(`${m.name} の操作`, () => [
              { label: '名前を変える', run: () => { renaming = m.id; this.render(); } },
              { label: 'アニメの今のキャラに入れ替える', run: () => ctx.replaceWithRig(m.id) },
              { label: '動きを足す…（.ammotion）', disabled: ctx.busy, run: () => { void addMotions(m.id); } },
              { label: '立体感とノーマルマップ…', run: () => ctx.editRelief('cast', m.id) },
              { sep: true, label: '', run: () => {} },
              { label: '消す', danger: true, run: () => { void drop(m.name, castUses(p(), m.id), () => ctx.commit(removeCast(p(), m.id), 'キャラを消す')); } },
            ]));
          f.add(row);
        }
        f.row(f.button('＋ アニメから', () => ctx.addRigCast()), f.button('＋ .amchar', () => { void ctx.pickFiles('.amchar', true).then((x) => ctx.addFiles(x)); }), f.button('＋ サンプル', () => ctx.addSampleCast()));

        f.title('絵', '背景・小物・ロゴなど。PNG（透明も）・JPEG・WebP');
        for (const a of q.images) {
          const row = h('div', 'se-asset');
          row.append(ctx.imageThumb(a.id), h('span', 'se-asset-name', a.name),
            f.button('置く', () => place(addImageItem(p(), store.view.cutId, a.id), '絵を置く', 3, 'item'), { tip: '今のカットに置く' }),
            f.more(`${a.name} の操作`, () => [
              { label: '今のカットの背景にする', run: () => { ctx.commit(setCut(p(), store.view.cutId, { bg: { kind: 'image', imageId: a.id } }), '背景を変える'); } },
              { label: '背景の層として重ねる（奥）', run: () => place(addLayer(p(), store.view.cutId, a.id, 0.4), '層を重ねる', 3, 'item') },
              { label: '手前の層として重ねる', run: () => place(addLayer(p(), store.view.cutId, a.id, -0.3), '層を重ねる', 3, 'item') },
              { label: '立体感とノーマルマップ…', run: () => ctx.editRelief('image', a.id) },
              { label: 'すべてのカットの背景にする', run: () => { let z = p(); for (const c of z.cuts) z = setCut(z, c.id, { bg: { kind: 'image', imageId: a.id } }); ctx.commit(z, '背景を変える'); } },
              { sep: true, label: '', run: () => {} },
              { label: '消す', danger: true, run: () => { void drop(a.name, imageUses(a.id), () => ctx.commit(removeImage(p(), a.id), '絵を消す')); } },
            ]));
          f.add(row);
        }
        f.row(f.button('＋ 絵を足す', () => { void ctx.pickFiles(IMAGE_ACCEPT, true).then((x) => ctx.addFiles(x)); }));

        f.title('音', 'BGM・効果音・録音した声。WAV・MP3・M4A・OGG・FLAC');
        const sounds = shown.length ? f.add(h('div', `sv-sounds${shown.length > 8 ? ' sv-long' : ''}`)) : null; // 収録の声をまとめて付けると何十本にもなるので、8 本を超えたらその場で送る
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
          sounds!.append(row);
        }
        f.row(f.button('＋ 音を足す', () => { void ctx.pickFiles(SOUND_ACCEPT, true).then((x) => ctx.addFiles(x)); }));
        if (ctx.media.broken.length) f.note(`読めなかった素材: ${ctx.media.broken.join('・')}`);
      });
    },
  };
}
