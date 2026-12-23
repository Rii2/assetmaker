// ④ セリフと音: セリフ（声・口パク・字幕）・効果音・BGM・字幕の見た目。
import { listSpeakers, synthVoice, VOICE_TEXT_MAX, VoiceError } from '../ai/voice-client.ts';
import type { VoiceSpeaker } from '../ai/voice-client.ts';
import { noteAi } from '../delivery/ai-log.ts';
import { aiBaseUrl } from '../restore/client.ts';
import { MOUTH_READINESS_TEXT, mouthReadiness } from '../rig/lipsync.ts';
import { addClip, addLine, nextLineTime, removeClip, removeLine, setCastVoice, setClip, setLine, setLineVoice, setProject, cutOf, setCutDuration } from './edit.ts';
import { BUBBLES, BUBBLE_DEFAULT } from './bubble.ts';
import { mouthFromPcm } from './lips.ts';
import { SOUND_ACCEPT } from './media.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { SCENE_TEXT_MAX, SceneError } from './types.ts';
import type { ActorItem, Bubble, BubbleKind, CastMember, Line, LinePosition, SceneProject, SoundClip, SubtitleStyle, VoiceChoice } from './types.ts';
import { Form, h, pct, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';

const LAST = 'assetmaker.scene.narrator';

/** 声が無いか、文を直した後のセリフ。 */
export function needsVoice(p: SceneProject, l: Line): boolean {
  if (!l.text.trim()) return false;
  const s = l.soundId ? p.sounds.find((x) => x.id === l.soundId) : null;
  return !s || (!!s.voice && s.voice.text !== l.text);
}

export function mountAudio(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  const parts = [h('div', 'se-sec'), h('div', 'se-sec'), h('div', 'se-sec')];
  root.append(...parts);
  // 3 つに分ける: セリフの一覧・選んでいるセリフ・音と字幕（一覧の文を打っている間、選択や声の知らせで作り直さない）
  const list = new Form(parts[0]); const detail = new Form(parts[1]); const f = new Form(parts[2]);
  const p = () => store.project;
  const cut = () => ctx.now().cut;
  let speakers: VoiceSpeaker[] = [];
  let voiceNote = '';
  let asked = false;
  let narrator: VoiceChoice | undefined;
  try { const v = JSON.parse(localStorage.getItem(LAST) ?? 'null') as VoiceChoice | null; if (v && Number.isInteger(v.speaker)) narrator = { speaker: v.speaker, speed: Number(v.speed) || 1 }; } catch { /* 使えない環境 */ }

  const memberOf = (l: Line, cutId = cut().id): CastMember | undefined => {
    const it = cutOf(p(), cutId)?.items.find((i): i is ActorItem => i.id === l.actorId && i.kind === 'actor');
    return it ? p().cast.find((m) => m.id === it.castId) : undefined;
  };
  const voiceOf = (l: Line, cutId?: string): VoiceChoice | undefined => memberOf(l, cutId)?.voice ?? narrator ?? (speakers[0] ? { speaker: speakers[0].styles[0].id, speed: 1 } : undefined);

  async function loadSpeakers(): Promise<boolean> {
    asked = true;
    voiceNote = '声のエンジンを探しています';
    self.render();
    try {
      speakers = await listSpeakers({ baseUrl: aiBaseUrl(), timeoutMs: 15_000 });
      voiceNote = speakers.length ? '' : '声のエンジンに話者がいません';
    } catch (e) {
      speakers = [];
      voiceNote = e instanceof VoiceError && e.code === 'voice_unavailable' ? `${e.message}。AivisSpeech か VOICEVOX を起動してください` : e instanceof Error ? e.message : String(e);
    }
    self.render();
    return speakers.length > 0;
  }

  /** セリフ（カットの id とセリフの id）の声を順に作る。 */
  let jobN = 0;
  async function makeVoices(todo: { cutId: string; id: string }[]): Promise<void> {
    if (!todo.length) { ctx.toast('新しく作る声はありません'); return; }
    if (!speakers.length && !(await loadSpeakers())) { ctx.toast(voiceNote || '声のエンジンが見つかりません', 'error'); return; }
    const long = todo.filter((x) => [...(cutOf(p(), x.cutId)?.lines.find((l) => l.id === x.id)?.text ?? '')].length > VOICE_TEXT_MAX);
    let done = 0; const job = ++jobN;
    await ctx.run(4, '声を作っています', async (progress, signal) => {
      for (const x of todo) {
        if (signal.aborted) throw new SceneError('cancelled', '中止しました');
        const l = cutOf(p(), x.cutId)?.lines.find((y) => y.id === x.id); // 待っている間に消えた・直した物は、今の文で
        const v = l ? voiceOf(l, x.cutId) : undefined;
        if (!l || !v || !l.text.trim() || long.includes(x)) continue;
        progress(done / todo.length, `声を作っています（${done + 1} / ${todo.length}）`);
        let r;
        try { r = await synthVoice({ text: l.text, speaker: v.speaker, speed: v.speed }, { baseUrl: aiBaseUrl(), signal }); } catch (e) {
          if (e instanceof VoiceError) throw new SceneError(e.code === 'cancelled' ? 'cancelled' : 'unsupported', e.message);
          throw e;
        }
        await ctx.settled();
        const q = p();
        if (!cutOf(q, x.cutId)?.lines.some((y) => y.id === x.id)) continue;
        const bytes = new Uint8Array(await r.wav.arrayBuffer());
        let n = setLineVoice(q, x.cutId, x.id, { mime: 'audio/wav', bytes, duration: r.duration, voice: { text: l.text, speaker: v.speaker, speed: v.speed }, mouth: r.mouth });
        n = grow(n, x.cutId, x.id);
        store.commit(n, '声を作る', todo.length > 1 ? `job-voices-${job}` : undefined);
        done++;
        const who = speakers.find((s) => s.styles.some((t) => t.id === v.speaker));
        noteAi({ step: 'セリフの声', tool: 'VOICEVOX 互換の声のエンジン（AivisSpeech など）', model: who ? `${who.name}（${who.styles.find((t) => t.id === v.speaker)!.name}）` : '', scope: 'scene' });
      }
      await ctx.media.ensure(p());
    });
    if (long.length) ctx.toast(`${VOICE_TEXT_MAX} 文字より長いセリフ ${long.length} 個は、声を作れませんでした。分けてください`, 'error');
    else if (done > 0) ctx.toast(`声を ${done} 個作りました`);
  }
  /** 声がカットの終わりをはみ出すなら、カットを伸ばす。 */
  function grow(q: SceneProject, cutId: string, id: string): SceneProject {
    const c = cutOf(q, cutId)!; const l = c.lines.find((x) => x.id === id);
    if (!l) return q;
    const end = l.start + l.duration;
    return end > c.duration ? setCutDuration(q, cutId, Math.ceil((end + 0.2) * q.fps) / q.fps) : q;
  }
  async function fileVoice(l: Line): Promise<void> {
    const [file] = await ctx.pickFiles(SOUND_ACCEPT, false);
    if (!file) return;
    const id = cut().id;
    await ctx.run(4, '声を読んでいます', async () => {
      const a = await ctx.media.readSound(file);
      const pcm = ctx.media.pcm({ ...a, id: '' });
      await ctx.settled();
      const n = setLineVoice(p(), id, l.id, { mime: a.mime, bytes: a.bytes, duration: a.duration, mouth: pcm ? mouthFromPcm(pcm) : [] });
      ctx.commit(grow(n, id, l.id), '声を付ける');
    });
  }
  const newLine = (actorId: string | null): void => {
    const c = cut(); const t = Math.min(nextLineTime(c), Math.max(0, c.duration - 0.1));
    // 前のセリフが吹き出しなら、続きも吹き出しに
    const near = c.lines.at(-1) ?? p().cuts.flatMap((x) => x.lines).at(-1);
    const r = addLine(p(), c.id, c.lines.length ? t : ctx.now().t, { actorId, bubble: near?.bubble ? { ...near.bubble, kind: actorId ? 'round' : 'box', at: null } : null });
    if (!r.id) { ctx.toast('これ以上はセリフを足せません', 'error'); return; }
    let q = r.p; const l = cutOf(q, c.id)!.lines.find((x) => x.id === r.id)!;
    // 前のセリフの後ろに入りきらないときは、カットを伸ばす
    if (c.lines.length) q = setLine(setCutDuration(q, c.id, Math.max(c.duration, nextLineTime(c) + l.duration + 0.2)), c.id, r.id, { start: nextLineTime(c) });
    ctx.commit(q, 'セリフを足す');
    store.setView({ pick: { kind: 'line', id: r.id }, frame: spanOfCut(layoutOf(p()), c.id)!.start + Math.round((cutOf(p(), c.id)!.lines.find((x) => x.id === r.id)!.start) * p().fps) });
    self.render();
    list.root.querySelector<HTMLElement>(`[data-fid="line-${r.id}"]`)?.focus();
  };
  const pickLine = (l: Line): void => {
    const s = spanOfCut(layoutOf(p()), cut().id)!;
    store.setView({ pick: { kind: 'line', id: l.id }, frame: s.start + Math.min(s.frames - 1, Math.round(l.start * p().fps)) });
  };

  function clipForm(cutId: string | null, clip: SoundClip): void {
    const get = (): SoundClip => (cutId === null ? p().music : cutOf(p(), cutId)?.sounds ?? []).find((x) => x.id === clip.id) ?? clip;
    const set = (patch: Partial<Omit<SoundClip, 'id'>>, m: string): void => ctx.commit(setClip(p(), cutId, clip.id, patch), '音を変える', `clip-${clip.id}-${m}`);
    f.range('音量', { min: 0, max: 2, step: 0.01, fmt: pct, get: () => get().volume, set: (x) => set({ volume: x }, 'v') });
    f.range('だんだん大きく', { min: 0, max: 5, step: 0.05, fmt: sec, get: () => get().fadeIn, set: (x) => set({ fadeIn: x }, 'i') });
    f.range('だんだん小さく', { min: 0, max: 5, step: 0.05, fmt: sec, get: () => get().fadeOut, set: (x) => set({ fadeOut: x }, 'o') });
    f.toggle('繰り返す', () => get().loop, (x) => set({ loop: x }, 'l'));
    f.row(f.number('頭を飛ばす', () => get().offset, (x) => set({ offset: x }, 'f'), { min: 0, max: 600, step: 0.1, unit: '秒' }), f.button('長さを元に戻す', () => set({ duration: null }, 'd'), { disabled: () => get().duration === null }));
    f.row(f.button('この音を消す', () => ctx.commit(removeClip(p(), cutId, clip.id), '音を消す')));
  }

  const self: Section = {
    status() { const c = cut(); const n = c.lines.length; const miss = c.lines.filter((l) => needsVoice(p(), l)).length; return `セリフ ${n}${n && miss ? `・声なし ${miss}` : ''}${p().music.length ? '・BGM' : ''}`; },
    render() {
      const q = p(); const c = cut(); const pick = store.view.pick;
      const actors = c.items.filter((i): i is ActorItem => i.kind === 'actor');
      const line = pick.kind === 'line' ? c.lines.find((l) => l.id === pick.id) : undefined;
      const se = pick.kind === 'sound' ? c.sounds.find((x) => x.id === pick.id) : undefined;
      const bgm = pick.kind === 'music' ? q.music.find((x) => x.id === pick.id) : undefined;
      const files = q.sounds.filter((s) => !s.voice);
      list.build(JSON.stringify([c.id, c.lines.map((l) => l.id), actors.map((a) => [a.id, a.name])]), () => {
        list.title('セリフ', '話すキャラを選ぶと、口が声に合わせて動きます。声が無いセリフも、読む長さに合わせて口が動きます');
        for (const l of c.lines) {
          const get = () => cut().lines.find((x) => x.id === l.id) ?? l;
          const card = list.add(h('div', 'se-line'));
          const who = h('select', 'ra-input'); who.setAttribute('aria-label', '話す人');
          for (const o of [{ id: '', name: 'ナレーション' }, ...actors]) { const e = h('option', undefined, o.name); e.value = o.id; who.append(e); }
          who.addEventListener('change', () => ctx.commit(setLine(p(), cut().id, l.id, { actorId: who.value || null }), '話す人'));
          const when = h('button', 'se-when'); when.type = 'button'; when.dataset.tip = 'このセリフへ移る'; when.addEventListener('click', () => pickLine(get()));
          const text = h('textarea', 'ra-input se-text'); text.rows = 2; text.maxLength = SCENE_TEXT_MAX; text.placeholder = 'セリフ'; text.setAttribute('aria-label', 'セリフ'); text.dataset.fid = `line-${l.id}`;
          text.addEventListener('focus', () => { if (store.view.pick.kind !== 'line' || store.view.pick.id !== l.id) pickLine(get()); });
          text.addEventListener('input', () => ctx.commit(setLine(p(), cut().id, l.id, { text: text.value }), 'セリフを直す', `line-${l.id}`));
          const make = list.button('声を作る', () => { void makeVoices([{ cutId: cut().id, id: l.id }]); });
          const play = list.button('▶', () => { const s = get().soundId; if (s) ctx.audition(s); }, { cls: 'btn-ghost' });
          play.setAttribute('aria-label', '声を聞く');
          const head = h('div', 'se-row'); head.append(who, when);
          const foot = h('div', 'se-row'); foot.append(make, play, list.more('セリフの操作', () => [
            { label: '録音した声を付ける…', run: () => { void fileVoice(get()); } },
            { label: '声を外す', disabled: !get().soundId, run: () => ctx.commit(setLine(p(), cut().id, l.id, { soundId: null }), '声を外す') },
            { sep: true, label: '', run: () => {} },
            { label: 'セリフを消す', danger: true, run: () => ctx.commit(removeLine(p(), cut().id, l.id), 'セリフを消す') },
          ]));
          card.append(head, text, foot);
          list.on(() => {
            const n = get(); const pk = store.view.pick;
            card.classList.toggle('on', pk.kind === 'line' && pk.id === l.id);
            who.value = n.actorId ?? ''; when.textContent = `${n.start.toFixed(1)}〜${(n.start + n.duration).toFixed(1)} 秒`;
            if (document.activeElement !== text) text.value = n.text;
            const need = needsVoice(p(), n);
            make.textContent = n.soundId ? (need ? '声を作り直す' : '声あり') : '声を作る';
            make.disabled = !n.text.trim() || (!need && !!n.soundId) || ctx.busy;
            play.disabled = !n.soundId;
          });
        }
        const addRow = list.add(h('div', 'se-chips'));
        for (const a of actors) addRow.append(list.button(`＋ ${a.name} のセリフ`, () => newLine(a.id)));
        addRow.append(list.button(actors.length ? '＋ ナレーション' : '＋ セリフ・見出し', () => newLine(null)));

        const all = (one: boolean): { cutId: string; id: string }[] => p().cuts.filter((x) => !one || x.id === cut().id).flatMap((x) => x.lines.filter((l) => needsVoice(p(), l)).map((l) => ({ cutId: x.id, id: l.id })));
        list.row(list.button('全部のカットの声を作る', () => { void makeVoices(all(false)); }, { disabled: () => ctx.busy || !all(false).length, tip: '声が無い・文を直したセリフだけ作ります' }));

      });
      detail.build(JSON.stringify([c.id, line?.id, line && memberOf(line)?.id, line?.subtitle, !!line?.bubble, speakers.length, voiceNote, asked]), () => {
        if (line) {
          const get = () => cut().lines.find((x) => x.id === line.id) ?? line;
          const set = (patch: Partial<Omit<Line, 'id'>>, label: string, m?: string): void => ctx.commit(setLine(p(), cut().id, line.id, patch), label, m && `ln-${line.id}-${m}`);
          const m = memberOf(line);
          if (m) { const r = mouthReadiness(m.character); if (r !== 'ok') detail.note(MOUTH_READINESS_TEXT[r]); }
          detail.title('選んでいるセリフ');
          if (!asked || !speakers.length) detail.row(detail.button(asked ? '声のエンジンをもう一度探す' : '声のエンジンを探す', () => { void loadSpeakers(); }));
          if (voiceNote) detail.note(voiceNote);
          if (speakers.length) {
            const opts = speakers.flatMap((s) => s.styles.map((st) => ({ id: String(st.id), name: `${s.name}（${st.name}）` })));
            const setVoice = (patch: Partial<VoiceChoice>): void => {
              const cur = voiceOf(get()) ?? { speaker: Number(opts[0].id), speed: 1 }; const nv = { ...cur, ...patch }; const mm = memberOf(get());
              if (mm) ctx.commit(setCastVoice(p(), mm.id, nv), '声を選ぶ', `voice-${mm.id}`);
              else { narrator = nv; try { localStorage.setItem(LAST, JSON.stringify(nv)); } catch { /* 使えない環境 */ } self.render(); }
            };
            detail.select(m ? `${m.name} の声` : 'ナレーションの声', opts, () => String(voiceOf(get())?.speaker ?? ''), (x) => setVoice({ speaker: Number(x) }), 'キャラごとに覚えます。選んだ後に「声を作り直す」で変わります');
            detail.range('話す速さ', { min: 0.5, max: 2, step: 0.05, fmt: (x) => `${x.toFixed(2)} 倍`, get: () => voiceOf(get())?.speed ?? 1, set: (x) => setVoice({ speed: x }) });
            detail.row(detail.button('この声で作り直す', () => { void makeVoices([{ cutId: cut().id, id: line.id }]); }, { disabled: () => ctx.busy || !get().text.trim() }));
          }
          detail.range('声の大きさ', { min: 0, max: 2, step: 0.01, fmt: pct, get: () => get().volume, set: (x) => set({ volume: x }, '声の大きさ', 'v') });
          detail.row(detail.number('始まり', () => get().start, (x) => set({ start: x }, 'セリフの時刻'), { min: 0, max: 120, step: 0.1, unit: '秒' }), detail.number('長さ', () => get().duration, (x) => set({ duration: x }, 'セリフの長さ'), { min: 0.1, max: 120, step: 0.1, unit: '秒' }));
          const how = (l: Line): string => (!l.subtitle ? 'none' : l.bubble ? 'bubble' : 'sub');
          detail.seg('文字の出し方', [{ id: 'sub', name: '字幕' }, { id: 'bubble', name: '吹き出し' }, { id: 'none', name: '出さない' }], () => how(get()),
            (x) => set(x === 'none' ? { subtitle: false } : { subtitle: true, bubble: x === 'bubble' ? get().bubble ?? { ...BUBBLE_DEFAULT, kind: get().actorId ? 'round' : 'box' } : null }, '文字の出し方'));
          if (line.bubble && line.subtitle) {
            const b = (): Bubble => get().bubble ?? BUBBLE_DEFAULT;
            const setB = (patch: Partial<Bubble>, m?: string): void => set({ bubble: { ...b(), ...patch } }, '吹き出し', m);
            detail.seg('形', BUBBLES, () => b().kind, (x) => setB({ kind: x as BubbleKind }));
            detail.seg('組み方', [{ id: 'v', name: '縦書き' }, { id: 'h', name: '横書き' }], () => (b().vertical ? 'v' : 'h'), (x) => setB({ vertical: x === 'v' }));
            detail.range('字の大きさ', { min: 0.4, max: 3, step: 0.05, fmt: pct, get: () => b().size, set: (x) => setB({ size: x }, 'bs') });
            detail.row(detail.button('場所を自動に戻す', () => setB({ at: null }), { disabled: () => b().at === null, tip: '顔をよけて、話す人の近くに置きます' }),
              detail.button('全部のセリフをこの形に', () => { let q = p(); for (const c2 of q.cuts) for (const l of c2.lines) if (l.subtitle && l.position !== 'center' && l.id !== line.id) q = setLine(q, c2.id, l.id, { bubble: { ...b(), kind: l.actorId ? b().kind : 'box', at: null } }); ctx.commit(q, '吹き出しをそろえる'); }, { cls: 'btn-ghost', tip: '見出し（中央の字幕）は変えません' }));
            detail.note('画面の上で引いて動かせます');
          } else if (line.subtitle) {
            detail.seg('字幕の場所', [{ id: 'bottom', name: '下' }, { id: 'center', name: '中央' }, { id: 'top', name: '上' }], () => get().position, (x) => set({ position: x as LinePosition }, '字幕の場所'), '中央は見出しに使えます');
            if (p().cuts.some((x) => x.lines.some((l) => l.bubble))) detail.row(detail.button('全部のセリフを字幕に', () => { let q = p(); for (const c2 of q.cuts) for (const l of c2.lines) if (l.bubble) q = setLine(q, c2.id, l.id, { bubble: null }); ctx.commit(q, '字幕にそろえる'); }, { cls: 'btn-ghost' }));
          }
          detail.text('字幕に出す名前', () => get().speaker, (x) => set({ speaker: x }, '名前', 'n'), { placeholder: 'なし' });
        }
      });
      f.build(JSON.stringify([c.id, se?.id, bgm?.id, files.map((s) => [s.id, s.name]), q.music.map((s) => s.id)]), () => {
        f.title('効果音');
        const soundChips = f.add(h('div', 'se-chips'));
        for (const s of files) soundChips.append(f.button(`＋ ${s.name}`, () => { const r = addClip(p(), cut().id, s.id, ctx.now().t); if (r.id) { ctx.commit(r.p, '効果音を置く'); store.setView({ pick: { kind: 'sound', id: r.id } }); } }, { tip: '今の時刻に置く' }));
        soundChips.append(f.button('＋ ファイルから', () => { void ctx.pickFiles(SOUND_ACCEPT, true).then((x) => ctx.addFiles(x, { slot: 'se' })); }));
        if (se) { f.note(`選んでいる効果音: ${p().sounds.find((s) => s.id === se.soundId)?.name ?? ''}`); clipForm(c.id, se); }

        f.title('BGM');
        const bgmChips = f.add(h('div', 'se-chips'));
        for (const x of q.music) { const b = f.button(p().sounds.find((s) => s.id === x.soundId)?.name ?? 'BGM', () => store.setView({ pick: { kind: 'music', id: x.id } })); b.setAttribute('aria-pressed', String(x.id === bgm?.id)); bgmChips.append(b); }
        bgmChips.append(f.button('＋ ファイルから', () => { void ctx.pickFiles(SOUND_ACCEPT, false).then((x) => ctx.addFiles(x, { slot: 'bgm' })); }));
        if (bgm) clipForm(null, bgm);
        f.range('セリフの間に下げる', { min: 0, max: 1, step: 0.05, fmt: (x) => (x > 0 ? pct(x) : 'なし'), get: () => p().ducking, set: (x) => ctx.commit(setProject(p(), { ducking: x }), 'BGM を下げる量', 'duck') });

        f.fold('字幕の見た目（全部のカット）', () => {
          const sub = (patch: Partial<SubtitleStyle>, m?: string): void => ctx.commit(setProject(p(), { subtitle: { ...p().subtitle, ...patch } }), '字幕の見た目', m && `sub-${m}`);
          f.seg('形', [{ id: 'outline', name: '縁取り' }, { id: 'box', name: '帯' }, { id: 'plain', name: '文字だけ' }], () => p().subtitle.look, (x) => sub({ look: x as SubtitleStyle['look'] }));
          f.seg('字体', [{ id: 'gothic', name: 'ゴシック' }, { id: 'maru', name: '丸ゴシック' }, { id: 'mincho', name: '明朝' }], () => p().subtitle.font, (x) => sub({ font: x as SubtitleStyle['font'] }), 'この PC に入っている字体で描きます');
          f.range('字の大きさ', { min: 0.02, max: 0.15, step: 0.001, fmt: (x) => `${(x * 100).toFixed(1)}`, get: () => p().subtitle.size, set: (x) => sub({ size: x }, 's') });
          f.row(f.color('文字', () => p().subtitle.color, (x) => sub({ color: x }, 'c')), f.color('縁・帯', () => p().subtitle.edge, (x) => sub({ edge: x }, 'e')));
          f.toggle('話す人の名前を出す', () => p().subtitle.showSpeaker, (x) => sub({ showSpeaker: x }));
          f.toggle('1 文字ずつ出す', () => p().subtitle.typing, (x) => sub({ typing: x }));
        });
      });
    },
  };
  return self;
}
