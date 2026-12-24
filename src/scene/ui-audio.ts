// ④ セリフと音: セリフ（声・口パク・字幕）・効果音・BGM・字幕の見た目。声と口の共通の所は ui-voices-kit.ts。
import './scene-voices.css';
import { listSpeakers, synthVoice, VOICE_TEXT_MAX, VoiceError } from '../ai/voice-client.ts';
import type { VoiceSpeaker } from '../ai/voice-client.ts';
import { noteAi } from '../delivery/ai-log.ts';
import { aiAllowed, aiBaseUrl } from '../restore/client.ts';
import { MOUTH_READINESS_TEXT, mouthReadiness, voiceFileName } from '../rig/lipsync.ts';
import { say } from '../rig/ui-live-dom.ts';
import { nextId } from '../rig/ui-motion-dom.ts';
import { mountMouthOptions } from '../rig/ui-mouth-options.ts';
import { addClip, addLine, nextLineTime, overlaps, pushLines, removeClip, removeLine, setCastVoice, setClip, setLine, setLineMouth, setProject, cutOf, setCutDuration } from './edit.ts';
import { BUBBLES, BUBBLE_DEFAULT } from './bubble.ts';
import { SOUND_ACCEPT } from './media.ts';
import type { Pick } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { SCENE_TEXT_MAX, SceneError } from './types.ts';
import type { ActorItem, Bubble, BubbleKind, CastMember, Line, LinePosition, SceneProject, SoundAsset, SoundClip, SubtitleStyle, VoiceChoice } from './types.ts';
import { Form, h, pct, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';
import { TOO_LONG, TOO_MANY_SOUNDS, howText, isWav, lapsText, lineOf, losesHand, makeMouth, mouthOfText, mouthOptionsOf, putVoice, rememberHow, saveFile, soundTrouble, spills, wavOf } from './ui-voices-kit.ts';
import { openMicBox } from './ui-voices-mic.ts';
import type { MicBox } from './ui-voices-mic.ts';
import { openBulkVoices } from './ui-voices.ts';

const LAST = 'assetmaker.scene.narrator';

/** 声が無いか、文を直した後のセリフ。 */
export function needsVoice(p: SceneProject, l: Line): boolean {
  if (!l.text.trim()) return false;
  const s = l.soundId ? p.sounds.find((x) => x.id === l.soundId) : null;
  return !s || (!!s.voice && s.voice.text !== l.text);
}

/** 選んでいるセリフ（口の印を選んでいる時も、その持ち主）。 */
const pickedLine = (k: Pick): string | null => (k.kind === 'line' ? k.id : k.kind === 'mouth' ? k.lineId : null);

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
  /** 声を決める人: 話す人。このカットに居なければ、控えた人（口は動かないが、声はその人のまま）。 */
  const speakerOf = (l: Line, cutId?: string): CastMember | undefined => memberOf(l, cutId) ?? (l.away ? p().cast.find((m) => m.id === l.away) : undefined);
  const voiceOf = (l: Line, cutId?: string): VoiceChoice | undefined => speakerOf(l, cutId)?.voice ?? narrator ?? (speakers[0] ? { speaker: speakers[0].styles[0].id, speed: 1 } : undefined);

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
  /** 文の読みを聞ける声のエンジンがいるか。まだ探していなければ、短く 1 回だけ探す（録音の口も、文の読みに合わせるため）。 */
  let peeked = false;
  async function hasEngine(): Promise<boolean> {
    if (!asked && !peeked && aiAllowed()) { // 公開ページでは、AI の要る操作を押すまで見に行かない
      peeked = true;
      try { speakers = await listSpeakers({ baseUrl: aiBaseUrl(), timeoutMs: 3000 }); asked = speakers.length > 0; } catch { /* いなければ、声の音だけから作る */ }
    }
    return speakers.length > 0;
  }

  /** セリフ（カットの id とセリフの id）の声を順に作る。 */
  let jobN = 0;
  async function makeVoices(todo: { cutId: string; id: string }[]): Promise<void> {
    if (!todo.length) { ctx.toast('新しく作る声はありません'); return; }
    if (!speakers.length && !(await loadSpeakers())) { ctx.toast(voiceNote || '声のエンジンが見つかりません', 'error'); return; }
    const long = todo.filter((x) => [...(cutOf(p(), x.cutId)?.lines.find((l) => l.id === x.id)?.text ?? '')].length > VOICE_TEXT_MAX);
    const hand = new Set(todo.filter((x) => { const l = lineOf(p(), x.cutId, x.id); return l?.mouthByHand && l.text.trim() && !long.includes(x); }).map((x) => x.id));
    if (hand.size && !(await ctx.confirm(`手で直した口${todo.length > 1 ? `が ${hand.size} 個あります。` : 'は、'}声の長さが変わると消えます。声を作りますか`, '声を作る'))) return;
    let done = 0; let left = 0; let laps = 0; let why = ''; const job = ++jobN;
    await ctx.run(4, '声を作っています', async (progress, signal) => {
      try { for (const x of todo) {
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
        const a = await ctx.media.readSound(new File([r.wav], '作った声.wav', { type: 'audio/wav' })); const pcm = ctx.media.pcm({ ...a, id: '' })!;
        progress(done / todo.length, `口を合わせています（${done + 1} / ${todo.length}）`);
        const { mouth } = await makeMouth(p(), { pcm, text: l.text, phones: r.phones, timed: r.timed }, { signal, engine: true });
        await ctx.settled();
        const q = p();
        if (!lineOf(q, x.cutId, x.id)) continue;
        if (!hand.has(x.id) && losesHand(q, x.cutId, x.id, r.duration)) { left++; continue; } // 作っている間に手で直した口は、消さない
        const n = putVoice(q, x.cutId, x.id, { mime: 'audio/wav', bytes: a.bytes, duration: r.duration, voice: { text: l.text, speaker: v.speaker, speed: v.speed }, mouth });
        if (n === q) throw new SceneError('too_large', TOO_MANY_SOUNDS);
        store.commit(n, '声を作る', todo.length > 1 ? `job-voices-${job}` : undefined);
        done++; laps += overlaps(n) - overlaps(q);
        const who = speakers.find((s) => s.styles.some((t) => t.id === v.speaker));
        noteAi({ step: 'セリフの声', tool: 'VOICEVOX 互換の声のエンジン（AivisSpeech など）', model: who ? `${who.name}（${who.styles.find((t) => t.id === v.speaker)!.name}）` : '', scope: 'scene' });
      } } catch (e) {
        if (!(e instanceof SceneError && e.code === 'cancelled')) why = e instanceof SceneError ? e.message : '途中で失敗しました';
        throw e;
      }
      await ctx.media.ensure(p());
    });
    const lapped = laps > 0 ? `。${lapsText(laps)}` : '';
    if (why && done > 0) ctx.toast(`声を ${done} 個作りました。残りは作れませんでした: ${why}${lapped}`, 'error', 8000); // 失敗の訳（段の中と、出ていれば知らせ）を、作れた数で消さない
    else if (why) return;
    else if (long.length) ctx.toast(`${VOICE_TEXT_MAX} 文字より長いセリフ ${long.length} 個は、声を作れませんでした。分けてください${lapped}`, 'error', lapped ? 8000 : undefined);
    else if (done + left > 0) ctx.toast(`声を ${done} 個作りました${left ? `。途中で口を手で直した ${left} 個には、付けていません` : ''}${lapped}`, 'info', lapped ? 8000 : undefined);
  }
  /** 今のカットの、声の重なったセリフから後ろを、後ろへずらす。 */
  function push(): void {
    const at = [...cut().lines].sort((a, b) => a.start - b.start); const r = pushLines(p(), cut().id); const long = cutOf(r.p, cut().id)!.duration > cut().duration;
    const rest = r.left ? `カットをこれ以上伸ばせないので（${TOO_LONG}）、${r.left} か所は重なったままです。後ろのセリフを、別のカットへ移してください` : '';
    ctx.commit(r.p, 'セリフを後ろへずらす');
    ctx.toast([r.moved ? `セリフを ${r.moved} 個、後ろへずらしました${long ? '。カットも伸ばしました' : ''}` : '', rest].filter(Boolean).join('。'), rest ? 'error' : 'info', rest ? 8000 : undefined);
    if (!r.left) cards.get(at[at.length - r.moved]?.id)?.querySelector<HTMLElement>('.se-when')?.focus({ preventScroll: true }); // 押したボタンが消えるので、ずらした初めのセリフへ
  }
  /** 録った音・録音のファイルを、セリフの声にする。口は、セリフの文を渡して作る。said = 付いた時の知らせ。 */
  const attach = (cutId: string, id: string, file: File, label: string, said = ''): Promise<boolean | null> => ctx.run(4, '声を読んでいます', async (progress, signal) => {
    const a = await ctx.media.readSound(file).catch((e: unknown) => { throw e instanceof SceneError ? new SceneError(e.code, soundTrouble(e)) : e; }); const pcm = ctx.media.pcm({ ...a, id: '' })!;
    progress(undefined, '声に口を合わせています');
    const { mouth, quiet } = await makeMouth(p(), { pcm, text: lineOf(p(), cutId, id)?.text ?? '' }, { signal, engine: await hasEngine() });
    await ctx.settled();
    if (losesHand(p(), cutId, id, a.duration) && !(await ctx.confirm('声の長さが違うので、手で直した口は消えます。この声を付けますか', '付ける'))) return false;
    const q = p();
    if (!lineOf(q, cutId, id)) return false;
    const n = putVoice(q, cutId, id, { mime: a.mime, bytes: a.bytes, duration: a.duration, mouth });
    if (n === q) throw new SceneError('too_large', TOO_MANY_SOUNDS);
    ctx.commit(n, label);
    const notes = [quiet ? '声が聞こえなかったので、口は閉じたままです。▶ で音を確かめてください' : '', spills(n, cutId, id) ? `声が長くて、カットに収まりません（${TOO_LONG}）。短く分けて付け直してください` : '', lapsText(overlaps(n) - overlaps(q))].filter(Boolean);
    if (said || notes.length) ctx.toast(notes.join('。') || said, 'info', notes.length ? 8000 : undefined);
    return true;
  });
  async function fileVoice(l: Line): Promise<void> {
    const id = cut().id; const [file] = await ctx.pickFiles(SOUND_ACCEPT, false);
    if (file) await attach(id, l.id, file, '声を付ける');
  }
  const soundOf = (l: Line): SoundAsset | undefined => (l.soundId ? p().sounds.find((s) => s.id === l.soundId) : undefined);
  async function saveVoice(l: Line): Promise<void> {
    const s = soundOf(l);
    if (!s) return;
    let bytes: Uint8Array | null = isWav(s) ? s.bytes : null;
    if (!bytes) { await ctx.media.ensure(p()); const x = ctx.media.pcm(s); bytes = x && wavOf(x); }
    if (bytes) saveFile(new Blob([bytes as BlobPart], { type: 'audio/wav' }), voiceFileName(l.text)); else ctx.toast('この声を読めませんでした。声を付け直してください', 'error');
  }
  /** 口を、今の作り方で作り直す。何個でも 1 手。 */
  async function remakeMouths(todo: { cutId: string; id: string }[]): Promise<void> {
    const first = new Map(todo.map((x) => [x.id, lineOf(p(), x.cutId, x.id)])); // 始めた時のセリフ
    const r = await ctx.run(4, '口を作っています', async (progress, signal) => {
      await ctx.media.ensure(p());
      const engine = todo.some((x) => lineOf(p(), x.cutId, x.id)?.soundId) && await hasEngine();
      const made: { cutId: string; id: string; mouth: Line['mouth']; how: Parameters<typeof rememberHow>[1] | null }[] = [];
      for (const [i, x] of todo.entries()) {
        const l = lineOf(p(), x.cutId, x.id); const s = l && soundOf(l);
        if (!l) continue;
        progress(i / todo.length, todo.length > 1 ? `口を作っています（${i + 1} / ${todo.length}）` : undefined);
        const pcm = s && ctx.media.pcm(s);
        if (s && !pcm) throw new SceneError('bad_file', `「${[...l.text].slice(0, 12).join('')}」の声を読めませんでした。声を付け直してください`);
        made.push({ ...x, ...(pcm ? await makeMouth(p(), { pcm, text: l.text }, { signal, engine }) : { mouth: mouthOfText(p(), l), how: null }) });
      }
      await ctx.settled();
      // 作っている間に口を手で直した・声を替えたセリフは、そのまま残す
      let q = p(); const put = made.filter((x) => { const l = lineOf(q, x.cutId, x.id); const was = first.get(x.id); return !!l && l.mouth === was?.mouth && l.soundId === was.soundId && l.mouthByHand === was.mouthByHand; });
      for (const x of put) q = setLineMouth(q, x.cutId, x.id, x.mouth, false);
      ctx.commit(q, '口を作り直す');
      for (const x of put) if (x.how) rememberHow(lineOf(p(), x.cutId, x.id), x.how);
      return { n: put.length, left: made.length - put.length };
    });
    self.render();
    if (r && r.n + r.left) ctx.toast(`${r.n > 1 ? `${r.n} 個のセリフの口を作り直しました` : r.n ? '口を作り直しました' : '口は作り直していません'}${r.left ? `。途中で直した ${r.left} 個は、そのまま残しました` : ''}`);
  }
  async function remake(l: Line): Promise<void> {
    const cutId = cut().id;
    if (l.mouthByHand && !(await ctx.confirm('手で直した口は消えます。口を作り直しますか', '作り直す'))) return;
    await remakeMouths([{ cutId, id: l.id }]);
  }

  // ---- マイクで録る欄（1 つだけ開く） ----
  let mic: MicBox | null = null; const cards = new Map<string, HTMLElement>();
  async function openMic(l: Line): Promise<void> {
    if (mic?.lineId === l.id) { mic.focus(); return; }
    const cutId = cut().id; pickLine(l); mic?.check(); // 録っている途中なら、そこまでの声を残して止まる
    if (mic?.pending && !(await ctx.confirm('ほかのセリフで録った声を、まだ使っていません。捨てて、こちらを録りますか', '捨てて録る'))) return;
    mic?.close(); ctx.player.stop(); store.setView({ playing: false }); // 鳴っている動画の音が、録音に入らないように
    mic = openMicBox(l.id, {
      exists: () => !!lineOf(p(), cutId, l.id), picked: () => store.view.cutId === cutId && pickedLine(store.view.pick) === l.id,
      use: async (x) => await attach(cutId, l.id, new File([wavOf(x) as BlobPart], 'マイク.wav', { type: 'audio/wav' }), '録った声を付ける', '録った声を付けました。▶ で聞けます') === true,
      closed: () => { mic = null; },
    });
    cards.get(l.id)?.append(mic.el); mic.focus();
  }
  store.subscribe((what) => { if (what === 'load') mic?.close(); });

  // ---- 口の動かし方（作品の設定） ----
  const lips = mountMouthOptions(() => mouthOptionsOf(p()), (o) => ctx.commit(setProject(p(), { lips: o }), '口の動かし方', 'lips'));
  // 「?」の付いた切り替えは、名前やつまみを押すと「?」の方が反応する（label の相手が、先に在るボタンになる）。相手を決めておく
  for (const s of lips.el.querySelectorAll<HTMLLabelElement>('label.switch')) { const i = s.querySelector('input')!; i.id ||= nextId('sv-sw'); s.htmlFor = i.id; }
  const byAuto = (): { cutId: string; id: string }[] => p().cuts.flatMap((c) => c.lines.filter((l) => l.actorId && !l.mouthByHand).map((l) => ({ cutId: c.id, id: l.id })));
  const lipsAll = h('button', 'btn btn-secondary btn-sm', '全部のセリフの口を作り直す'); lipsAll.type = 'button'; lipsAll.addEventListener('click', () => void remakeMouths(byAuto()));
  lips.el.querySelector('.section-body')!.append(h('p', 'se-note', '変えた後に作り直すと、今ある口にも効きます。手で直した口は残します'), lipsAll);

  /** 声の無いセリフの文・長さを直した後の口を、作品の「口の動かし方」で作る（edit.ts は、いつも標準の作り方で作る）。何も変わっていなければ触らない。手で直した口が消えたら、そう知らせる。 */
  const tuned = (q: SceneProject, cutId: string, id: string): SceneProject => {
    const l = lineOf(q, cutId, id);
    if (l && !l.mouthByHand && lineOf(p(), cutId, id)?.mouthByHand) ctx.toast('長さが変わったので、手で直した口は、文に合わせた口に替わりました。元に戻すと戻ります', 'info', 6000);
    return q === p() || !q.lips || !l || l.soundId || l.mouthByHand ? q : setLineMouth(q, cutId, id, mouthOfText(q, l), false);
  };
  const newLine = (actorId: string | null): void => {
    const c = cut(); const t = Math.min(nextLineTime(c), Math.max(0, c.duration - 0.1));
    // 前のセリフが吹き出しなら、続きも吹き出しに
    const near = c.lines.at(-1) ?? p().cuts.flatMap((x) => x.lines).at(-1);
    const r = addLine(p(), c.id, c.lines.length ? t : ctx.now().t, { actorId, bubble: near?.bubble ? { ...near.bubble, kind: actorId ? 'round' : 'box', at: null } : null });
    if (!r.id) { ctx.toast('これ以上はセリフを足せません', 'error'); return; }
    let q = r.p; const l = cutOf(q, c.id)!.lines.find((x) => x.id === r.id)!;
    // 前のセリフの後ろに入りきらないときは、カットを伸ばす
    if (c.lines.length) q = setLine(setCutDuration(q, c.id, Math.max(c.duration, nextLineTime(c) + l.duration + 0.2)), c.id, r.id, { start: nextLineTime(c) });
    ctx.commit(tuned(q, c.id, r.id), 'セリフを足す');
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
      const line = c.lines.find((l) => l.id === pickedLine(pick));
      const se = pick.kind === 'sound' ? c.sounds.find((x) => x.id === pick.id) : undefined;
      const bgm = pick.kind === 'music' ? q.music.find((x) => x.id === pick.id) : undefined;
      const said = new Set(q.cuts.flatMap((x) => x.lines.map((l) => l.soundId)));
      const files = q.sounds.filter((s) => !s.voice && !said.has(s.id)); // セリフに付けた録音は、効果音の札に並べない
      list.build(JSON.stringify([c.id, c.lines.map((l) => l.id), actors.map((a) => [a.id, a.name])]), () => {
        list.title('セリフ', '話すキャラを選ぶと、口が声に合わせて動きます。声が無いセリフも、読む長さに合わせて口が動きます');
        cards.clear();
        for (const l of c.lines) {
          const get = () => cut().lines.find((x) => x.id === l.id) ?? l;
          const card = list.add(h('div', 'se-line'));
          const who = h('select', 'ra-input'); who.setAttribute('aria-label', '話す人');
          for (const o of [{ id: '', name: 'ナレーション' }, ...actors]) { const e = h('option', undefined, o.name); e.value = o.id; who.append(e); }
          const lost = h('option'); lost.value = 'away'; // 外れたセリフの間だけ、控えた人を出す（ナレーションを選べば、控えが消えてナレーションの声になる）
          who.addEventListener('change', () => ctx.commit(setLine(p(), cut().id, l.id, { actorId: who.value || null }), '話す人'));
          const when = h('button', 'se-when'); when.type = 'button'; when.dataset.tip = 'このセリフへ移る'; when.addEventListener('click', () => pickLine(get()));
          const text = h('textarea', 'ra-input se-text'); text.rows = 2; text.maxLength = SCENE_TEXT_MAX; text.placeholder = 'セリフ'; text.setAttribute('aria-label', 'セリフ'); text.dataset.fid = `line-${l.id}`;
          text.addEventListener('focus', () => { if (pickedLine(store.view.pick) !== l.id) pickLine(get()); });
          text.addEventListener('input', () => ctx.commit(tuned(setLine(p(), cut().id, l.id, { text: text.value }), cut().id, l.id), 'セリフを直す', `line-${l.id}`));
          const make = list.button('声を作る', () => { void makeVoices([{ cutId: cut().id, id: l.id }]); });
          const play = list.button('▶', () => { const s = get().soundId; if (s) ctx.audition(s); }, { cls: 'btn-ghost' });
          play.setAttribute('aria-label', '声を聞く');
          const head = h('div', 'se-row'); head.append(who, when);
          const foot = h('div', 'se-row'); foot.append(make, play, list.more('セリフの操作', () => [
            { label: '録音した声を付ける…', disabled: ctx.busy, run: () => { void fileVoice(get()); } },
            { label: 'マイクで録る…', disabled: ctx.busy, run: () => { void openMic(get()); } },
            { label: '声を WAV で保存', disabled: !get().soundId, run: () => { void saveVoice(get()); } },
            { label: '声を外す', disabled: !get().soundId, run: () => ctx.commit(tuned(setLine(p(), cut().id, l.id, { soundId: null }), cut().id, l.id), '声を外す') },
            { sep: true, label: '', run: () => {} },
            { label: '口を作り直す', disabled: ctx.busy || !get().actorId, run: () => { void remake(get()); } },
            { sep: true, label: '', run: () => {} },
            { label: 'セリフを消す', danger: true, run: () => ctx.commit(removeLine(p(), cut().id, l.id), 'セリフを消す') },
          ]));
          card.append(head, text, foot); cards.set(l.id, card);
          if (mic?.lineId === l.id) card.append(mic.el);
          list.on(() => {
            const n = get();
            card.classList.toggle('on', pickedLine(store.view.pick) === l.id);
            const gone = n.actorId ? undefined : speakerOf(n); if (gone) { lost.textContent = `${gone.name}（このカットに居ない）`; if (!lost.parentElement) who.append(lost); } else lost.remove();
            who.value = gone ? lost.value : n.actorId ?? ''; when.textContent = `${n.start.toFixed(1)}〜${(n.start + n.duration).toFixed(1)} 秒`;
            if (document.activeElement !== text) text.value = n.text;
            const need = needsVoice(p(), n);
            make.textContent = n.soundId ? (need ? '声を作り直す' : '声あり') : '声を作る';
            make.disabled = !n.text.trim() || (!need && !!n.soundId) || ctx.busy;
            play.disabled = !n.soundId;
          });
        }
        const lapNote = h('p', 'se-note sv-lapnote'); const lapRow = list.row(lapNote, list.button('後ろへずらす', push, { disabled: () => ctx.busy, hint: '重なったセリフから後ろを、順に後ろへずらします。カットが足りなければ伸ばします' }));
        list.on(() => { const n = overlaps(p(), cut().id); lapRow.hidden = !n; say(lapNote, `声の重なり |${n} か所`); });
        const addRow = list.add(h('div', 'se-chips'));
        for (const a of actors) addRow.append(list.button(`＋ ${a.name} のセリフ`, () => newLine(a.id)));
        addRow.append(list.button(actors.length ? '＋ ナレーション' : '＋ セリフ・見出し', () => newLine(null)));

        const all = (one: boolean): { cutId: string; id: string }[] => p().cuts.filter((x) => !one || x.id === cut().id).flatMap((x) => x.lines.filter((l) => needsVoice(p(), l)).map((l) => ({ cutId: x.id, id: l.id })));
        list.row(list.button('全部のカットの声を作る', () => { void makeVoices(all(false)); }, { disabled: () => ctx.busy || !all(false).length, tip: '声が無い・文を直したセリフだけ作ります' }),
          list.button('録音した声をまとめて…', () => { store.setView({ playing: false }); ctx.player.stop(); openBulkVoices(ctx, hasEngine); }, { disabled: () => ctx.busy || !p().cuts.some((x) => x.lines.some((l) => l.text.trim())), hint: '録音したファイルを何本でも、または 1 本の長い録音を、合うセリフにまとめて付けます' }));
      });
      mic?.check();
      detail.build(JSON.stringify([c.id, line?.id, line && [memberOf(line)?.id, speakerOf(line)?.id, speakerOf(line)?.name], line?.subtitle, !!line?.bubble, speakers.length, voiceNote, asked]), () => {
        if (line) {
          const get = () => cut().lines.find((x) => x.id === line.id) ?? line;
          const set = (patch: Partial<Omit<Line, 'id'>>, label: string, m?: string): void => { const q = setLine(p(), cut().id, line.id, patch); ctx.commit(patch.duration === undefined ? q : tuned(q, cut().id, line.id), label, m && `ln-${line.id}-${m}`); };
          const m = memberOf(line);
          if (m) { const r = mouthReadiness(m.character); if (r !== 'ok') detail.note(MOUTH_READINESS_TEXT[r]); }
          detail.title('選んでいるセリフ');
          if (!asked || !speakers.length) detail.row(detail.button(asked ? '声のエンジンをもう一度探す' : '声のエンジンを探す', () => { void loadSpeakers(); }));
          if (voiceNote) detail.note(voiceNote);
          if (speakers.length) {
            const opts = speakers.flatMap((s) => s.styles.map((st) => ({ id: String(st.id), name: `${s.name}（${st.name}）` })));
            const setVoice = (patch: Partial<VoiceChoice>): void => {
              const cur = voiceOf(get()) ?? { speaker: Number(opts[0].id), speed: 1 }; const nv = { ...cur, ...patch }; const mm = speakerOf(get());
              if (mm) ctx.commit(setCastVoice(p(), mm.id, nv), '声を選ぶ', `voice-${mm.id}`);
              else { narrator = nv; try { localStorage.setItem(LAST, JSON.stringify(nv)); } catch { /* 使えない環境 */ } self.render(); }
            };
            const by = speakerOf(line); detail.select(by ? `${by.name} の声` : 'ナレーションの声', opts, () => String(voiceOf(get())?.speaker ?? ''), (x) => setVoice({ speaker: Number(x) }), 'キャラごとに覚えます。選んだ後に「声を作り直す」で変わります');
            detail.range('話す速さ', { min: 0.5, max: 2, step: 0.05, fmt: (x) => `${x.toFixed(2)} 倍`, get: () => voiceOf(get())?.speed ?? 1, set: (x) => setVoice({ speed: x }) });
            detail.row(detail.button('この声で作り直す', () => { void makeVoices([{ cutId: cut().id, id: line.id }]); }, { disabled: () => ctx.busy || !get().text.trim() }));
          }
          detail.range('声の大きさ', { min: 0, max: 2, step: 0.01, fmt: pct, get: () => get().volume, set: (x) => set({ volume: x }, '声の大きさ', 'v') });
          detail.row(detail.number('始まり', () => get().start, (x) => set({ start: x }, 'セリフの時刻'), { min: 0, max: 120, step: 0.1, unit: '秒' }), detail.number('長さ', () => get().duration, (x) => set({ duration: x }, 'セリフの長さ'), { min: 0.1, max: 120, step: 0.1, unit: '秒' }));
          if (m) {
            detail.title('口', '声と文から自動で作ります。「口を直す」を押すと、下のタイムラインに、このセリフの口の並びが出ます');
            const say = detail.note(''); detail.on(() => { say.textContent = howText(p(), get()); });
            detail.row(detail.button('口を直す', () => ctx.editMouth(line.id)), detail.button('口を作り直す', () => { void remake(get()); }, { disabled: () => ctx.busy }));
            detail.add(lips.el); detail.on(() => { lips.render(); lipsAll.disabled = ctx.busy || !byAuto().length; });
          }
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
