// 「収録した声をまとめて…」の窓（docs/assetmaker/pro-ui-spec.md §11.2）。割り当ての中身は ui-voices-model.ts、声と口は ui-voices-kit.ts。
// 「付ける」まで作品には触らない。付けたら 1 手。閉じた・中止した時は、1 つも変わらない。
import './scene-voices.css';
import { I_X, moreButton, showMenu } from '../rig/ui-a-kit.ts';
import { nextId, rangeEl, switchEl } from '../rig/ui-motion-dom.ts';
import { speechSpans, toMono } from '../voice/index.ts';
import type { SpeechSpan } from '../voice/types.ts';
import { SOUND_ACCEPT, mediaKind } from './media.ts';
import type { Pcm } from './mix.ts';
import { AUDIO_RATE, SceneError } from './types.ts';
import type { SceneProject, SoundAsset } from './types.ts';
import { h, sec } from './ui-form.ts';
import type { SceneCtx } from './ui-form.ts';
import { TOO_LONG, createListener, losesHand, makeMouth, painted, putVoice, slicePcm, soundTrouble, spills, wavOf } from './ui-voices-kit.ts';
import { NO_EDITS, bulkLines, bulkRows, dropPiece, edited, pickPiece, pieceKey, skipLine, sparePieces } from './ui-voices-model.ts';
import type { BulkEdits, BulkRow, BulkSource, Piece } from './ui-voices-model.ts';
import { matchRecordings } from './voices-bulk.ts';

/** 切る間の長さ（秒）。 */
const GAP = { min: 0.2, max: 1.5, step: 0.05, first: 0.35 };
/** これより長い録音は、つまみを止めてから切り直す（1 分の声で 0.1 秒ほど掛かる）。 */
const LONG = 60;
const WHY = { text: '文が合う', number: '番号が合う', order: '並びの順', hand: '自分で選んだ' } as const;

interface Loaded { file: File; name: string; asset: Omit<SoundAsset, 'id'>; pcm: Pcm }
interface RowView { el: HTMLElement; set(r: BulkRow): void }

/** 声の付いたセリフが、次のセリフに重なっている所の数。 */
const overlaps = (p: SceneProject): number => p.cuts.reduce((n, c) => { const l = [...c.lines].sort((a, b) => a.start - b.start); return n + l.filter((x, i) => x.soundId && i + 1 < l.length && x.start + x.duration > l[i + 1].start + 0.05).length; }, 0);
const clock = (t: number): string => (t < 60 ? t.toFixed(1) : `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`);

export function openBulkVoices(ctx: SceneCtx, engine: () => Promise<boolean>): void {
  const lines = bulkLines(ctx.store.project); const voiced = lines.filter((l) => l.voiced).length;
  const files: Loaded[] = []; let split = false; let splitAsked = false; let gap = GAP.first; let onlyMissing = false;
  const edits: Record<BulkSource['kind'], BulkEdits> = { files: NO_EDITS, split: NO_EDITS };
  let job: AbortController | null = null; let cuts = new Map<number, SpeechSpan[]>(); let mono: Float32Array | null = null; let wait = 0;
  const ears = createListener(() => render());

  // ---- 枠 ----
  const btn = (text: string, cls: string, run: () => void): HTMLButtonElement => { const b = h('button', `btn ${cls}`, text); b.type = 'button'; b.addEventListener('click', run); return b; };
  const d = h('dialog', 'dialog sv-bulk'); const title = h('h2', undefined, '収録した声をまとめて付ける'); title.id = nextId('sv-t'); d.setAttribute('aria-labelledby', title.id);
  const x = h('button', 'ra-ibtn sv-x'); x.type = 'button'; x.innerHTML = I_X; x.setAttribute('aria-label', '閉じる'); x.dataset.tip = '閉じる'; x.addEventListener('click', () => void leave());
  const head = h('div', 'dialog-head sv-bulk-head'); head.append(title, x);
  const input = h('input'); input.type = 'file'; input.multiple = true; input.accept = SOUND_ACCEPT; input.hidden = true;
  input.addEventListener('change', () => { const list = [...(input.files ?? [])]; input.value = ''; void addFiles(list); });
  const intro = h('p', 'sv-intro', '音のファイルを何本でも、または 1 本の長い録音を選びます。ここへ落としても入ります。ファイルの名前にセリフの文か番号があれば、合うセリフに当てます');
  const pick = btn('ファイルを選ぶ…', 'btn-primary btn-sm', () => input.click()); const clear = btn('全部外す', 'btn-ghost btn-sm', () => { ears.stop(); files.length = 0; edits.files = edits.split = NO_EDITS; splitAsked = false; fresh(); render(); });
  const count = h('span', 'se-sub'); const src = h('div', 'sv-src'); src.append(pick, clear, count);
  const only = switchEl('声の無いセリフだけ', (on) => { onlyMissing = on; render(); });
  const cutSw = switchEl('1 本を、間で切り分ける', (on) => { split = on; splitAsked = true; render(); });
  const gapR = rangeEl('切る間の長さ', GAP.min, GAP.max, GAP.step, (v) => sec(v), (v) => { gap = v; clearTimeout(wait); if (cuts.has(v) || files[0].asset.duration <= LONG) render(); else { made.textContent = '切り直しています'; wait = window.setTimeout(render, 150); } });
  const made = h('p', 'se-note'); made.setAttribute('role', 'status');
  const cutBox = h('div', 'sv-cut'); cutBox.append(gapR.el, made);
  const table = h('div', 'sv-table'); table.setAttribute('role', 'table'); table.setAttribute('aria-label', 'セリフと、付ける音');
  const top = h('div', 'sv-row sv-headrow'); top.setAttribute('role', 'row');
  for (const t of ['セリフ', '付ける音', '長さ', '']) { const c = h('span', undefined, t); c.setAttribute('role', 'columnheader'); if (!t) c.setAttribute('aria-label', '聞く・操作'); top.append(c); }
  const sum = h('p', 'se-note'); sum.setAttribute('role', 'status'); const back = btn('自動の割り当てに戻す', 'btn-ghost btn-sm', () => { edits[kind()] = NO_EDITS; render(); });
  const tail = h('div', 'sv-sum'); tail.append(sum, back);
  const err = h('p', 'rig-err'); err.setAttribute('role', 'alert'); err.hidden = true;
  const body = h('div', 'dialog-body sv-bulk-body'); body.append(intro, src, only.el, cutSw.el, cutBox, table, tail, err, input);
  const foot = h('div', 'dialog-foot'); const go = btn('付ける', 'btn-primary', () => void attach()); foot.append(btn('やめる', 'btn-ghost', () => void leave()), go);
  const busy = h('div', 'rig-busy sv-busy'); const bar = h('div', 'rig-bar'); const fill = h('i'); bar.append(fill); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '進み具合'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
  const busyText = h('span', 'rig-busy-text'); const stop = btn('中止', 'btn-secondary btn-sm', () => job?.abort()); busy.append(bar, busyText, stop);
  d.append(head, body, busy, foot);

  // ---- 割り当て ----
  const kind = (): BulkSource['kind'] => (split && files.length === 1 ? 'split' : 'files');
  /** 音が替わった: 切り分けの覚えを捨てる。 */
  function fresh(): void { cuts = new Map(); mono = null; }
  function spansNow(): SpeechSpan[] {
    let s = cuts.get(gap);
    if (!s) { mono ??= toMono(files[0].pcm.channels); s = speechSpans(mono, AUDIO_RATE, { gap }); cuts.set(gap, s); }
    return s;
  }
  const source = (): BulkSource => (kind() === 'split' ? { kind: 'split', spans: spansNow() } : { kind: 'files', files: files.map((f) => ({ name: f.file.name, duration: f.asset.duration })) }); // 名前は拡張子つきで渡す（「声.01」の 01 を拡張子と読まれないように）
  let rows: BulkRow[] = []; let spare: Piece[] = [];
  const nameOf = (p: Piece): string => (kind() === 'split' ? `${clock(p.from)}〜${clock(p.to)} 秒` : files[p.file].name);
  const pcmOf = (p: Piece): Pcm => (kind() === 'split' ? slicePcm(files[p.file].pcm, p.from, p.to) : files[p.file].pcm);
  const change = (next: BulkEdits): void => { edits[kind()] = next; render(); };

  const views = new Map<number, RowView>();
  function rowView(i: number): RowView {
    const l = lines[i]; const label = `${l.speaker ? `${l.speaker}「` : '「'}${[...l.text.replace(/\s+/g, ' ')].slice(0, 20).join('')}」`;
    const cell = (cls: string, ...els: HTMLElement[]): HTMLElement => { const c = h('span', cls); c.setAttribute('role', 'cell'); c.append(...els); return c; };
    const text = h('span', 'sv-text', l.text.replace(/\s+/g, ' ')); text.title = l.text;
    const s = h('select'); s.setAttribute('aria-label', `${label} に付ける音`); const why = h('span', 'sv-why');
    const len = cell('sv-len'); const play = h('button', 'se-play', '▶'); play.type = 'button'; play.setAttribute('aria-label', `${label} に付ける音を聞く`);
    const more = moreButton(`${label} の操作`); more.dataset.tip = 'ずれを直す'; let cur: BulkRow = { line: i, piece: null, why: null }; let choices = new Map<string, Piece>();
    const el = h('div', 'sv-row'); el.setAttribute('role', 'row'); el.append(cell('sv-line', h('span', 'sv-who', `カット ${l.cut}${l.speaker ? `・${l.speaker}` : ''}`), text), cell('sv-pick', s, why), len, cell('sv-acts', play, more));
    const opt = (v: string, t: string): HTMLOptionElement => { const o = h('option', undefined, t); o.value = v; return o; };
    // 選びの中身は、開く時に作る（セリフ × ファイルの数だけ並べると重い）。初めは今の物だけ
    const fillAll = (): void => {
      const group = (name: string, list: readonly Piece[]): HTMLElement[] => { if (!list.length) return []; const g = h('optgroup'); g.label = name; for (const q of list) { choices.set(pieceKey(q), q); g.append(opt(pieceKey(q), nameOf(q))); } return [g]; };
      const used = rows.flatMap((r) => (r.piece ? [r.piece] : [])).sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ja', { numeric: true }));
      choices = new Map(); s.replaceChildren(opt('', '付けない'), ...group('使っていない音', spare), ...group('セリフに当てた音（選ぶと入れ替わります）', used)); s.value = cur.piece ? pieceKey(cur.piece) : '';
    };
    s.addEventListener('focus', fillAll); s.addEventListener('pointerdown', fillAll);
    s.addEventListener('keydown', (e) => { if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey) { e.preventDefault(); try { s.showPicker(); } catch { /* 開けないブラウザ */ } } }); // 矢印で通り過ぎただけで入れ替わらないように、並びを開いて選ぶ
    s.addEventListener('change', () => { change(pickPiece(rows, edits[kind()], i, choices.get(s.value) ?? null)); fillAll(); });
    play.addEventListener('click', () => { if (cur.piece) ears.toggle(pieceKey(cur.piece), pcmOf(cur.piece)); });
    const shift = (next: BulkEdits): void => { change(next); if (more.hidden) s.focus(); }; // 「…」が消えたら、となりの選びへ
    more.addEventListener('click', () => {
      showMenu(more, [
        { label: 'このセリフは録っていない（下の音を 1 つずつ下へ）', disabled: cur.why !== 'order', run: () => shift(skipLine(edits[kind()], i)) },
        { label: 'この音は使わない（下の音を 1 つずつ上へ）', disabled: cur.why !== 'order', run: () => shift(dropPiece(rows, edits[kind()], i)) },
      ], `${label} の操作`);
      const m = document.querySelector<HTMLElement>('body > .ra-menu'); // 窓の後ろに隠れないように、窓の中へ移す
      if (m) { d.append(m); m.querySelector<HTMLElement>('.ra-mi:not(:disabled)')?.focus(); }
    });
    return {
      el,
      set(r) {
        cur = r; const key = r.piece ? pieceKey(r.piece) : '';
        if (document.activeElement !== s) s.replaceChildren(opt(key, r.piece ? nameOf(r.piece) : '付けない')); s.title = r.piece ? nameOf(r.piece) : '';
        why.textContent = [r.piece ? WHY[r.why ?? 'hand'] : '', r.piece && l.voiced ? '今の声と入れ替え' : ''].filter(Boolean).join('・'); why.classList.toggle('sv-order', r.why === 'order');
        el.classList.toggle('sv-none', !r.piece); len.textContent = r.piece ? sec(r.piece.to - r.piece.from) : '';
        play.disabled = !r.piece; const on = !!r.piece && ears.playing === key; play.textContent = on ? '■' : '▶'; play.setAttribute('aria-pressed', String(on)); play.dataset.tip = !r.piece ? '付ける音がありません' : on ? '止める' : '聞く';
        more.hidden = r.why !== 'order';
      },
    };
  }

  function render(): void {
    const have = files.length > 0; const is = kind(); const mixed = voiced > 0 && voiced < lines.length;
    rows = have ? bulkRows(lines, (i) => !(mixed && onlyMissing && lines[i].voiced), source(), edits[is]) : [];
    spare = have ? sparePieces(rows, source(), edits[is]) : [];
    intro.hidden = have; clear.hidden = !have; pick.textContent = have ? 'ファイルを足す…' : 'ファイルを選ぶ…'; pick.className = `btn btn-sm ${have ? 'btn-secondary' : 'btn-primary'}`;
    count.textContent = have ? `${files.length} 本・${sec(files.reduce((n, f) => n + f.asset.duration, 0))}` : '';
    only.el.hidden = !have || !mixed; only.set(onlyMissing); cutSw.el.hidden = files.length !== 1; cutSw.set(is === 'split'); cutBox.hidden = is !== 'split'; gapR.set(gap);
    if (is === 'split') made.textContent = `${spansNow().length} 個に分かれました（セリフは ${rows.length} 個）`;
    table.hidden = !have;
    if (have) {
      const els = [top, ...rows.map((r) => { let v = views.get(r.line); if (!v) { v = rowView(r.line); views.set(r.line, v); } v.set(r); return v.el; })];
      if (els.length !== table.children.length || els.some((e, i) => table.children[i] !== e)) table.replaceChildren(...els);
    }
    const n = rows.filter((r) => r.piece).length; const names = is === 'files' ? spare.slice(0, 3).map((q) => files[q.file].name).join('・') : '';
    tail.hidden = !have; sum.textContent = [`音の無いセリフ ${rows.length - n} 個`, `使っていない音 ${spare.length} 個${names ? `（${names}${spare.length > 3 ? ' ほか' : ''}）` : ''}`].join('・'); back.hidden = !edited(edits[is]);
    go.textContent = n ? `付ける（${n} 個）` : '付ける'; go.disabled = !n;
    body.inert = foot.hidden = job !== null; busy.hidden = job === null;
  }
  const progress = (i: number, all: number, text: string): void => { const v = Math.round((i / Math.max(1, all)) * 100); fill.style.width = `${v}%`; bar.setAttribute('aria-valuenow', String(v)); busyText.textContent = `${text}（${i + 1} / ${all}）`; };
  const fail = (text: string): void => { err.textContent = text; err.hidden = !text; };
  /** 進みと中止つきで 1 つ走らせる。中止なら false（表に戻る）。 */
  async function run(f: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
    if (job) return false;
    const ac = new AbortController(); job = ac; ears.stop(); fail(''); render(); stop.focus();
    let ok = false;
    try { await f(ac.signal); ok = true; } catch (e) { if (!ac.signal.aborted) { if (!(e instanceof SceneError)) console.error(e); fail(e instanceof SceneError ? e.message : '途中で失敗しました。もう一度、同じボタンを押してください'); } } finally { job = null; }
    if (d.open) { render(); (go.disabled ? pick : go).focus(); }
    return ok;
  }

  async function addFiles(list: readonly File[]): Promise<void> {
    const seen = (f: File): boolean => files.some((o) => o.file.name === f.name && o.file.size === f.size && o.file.lastModified === f.lastModified);
    const want = list.filter((f) => !seen(f)); const bad: string[] = []; const big: string[] = [];
    if (!want.length) { if (list.length) fail(list.length > 1 ? '選んだファイルは、もう全部入っています' : `「${list[0].name}」は、もう入っています`); return; }
    await run(async (signal) => {
      const got: Loaded[] = [];
      for (const [i, f] of want.entries()) {
        progress(i, want.length, '読んでいます'); await painted();
        if (signal.aborted) return;
        try {
          if (mediaKind(f) !== 'sound') throw new SceneError('bad_file', f.name);
          const asset = await ctx.media.readSound(f); const pcm = ctx.media.pcm({ ...asset, id: '' });
          if (pcm) got.push({ file: f, name: asset.name, asset, pcm });
        } catch (e) { if (!(e instanceof SceneError)) throw e; if (e.code === 'too_large') big.push(soundTrouble(e)); else bad.push(f.name); }
      }
      if (signal.aborted) return; // 中止: 1 本も足さない
      files.push(...got); fresh();
      // 1 本だけで、中に間があれば、切り分ける（名前がどれかのセリフの文なら、その 1 つの声）
      if (!splitAsked) split = files.length === 1 && lines.length > 1 && matchRecordings(lines, [{ name: files[0].file.name, duration: files[0].asset.duration }])[0]?.why !== 'text' && spansNow().length > 1;
    });
    if (bad.length) big.unshift(`音として読めなかった物: ${bad.slice(0, 3).join('・')}${bad.length > 3 ? ` ほか ${bad.length - 3} つ` : ''}。WAV・MP3・M4A・OGG・FLAC を選んでください`);
    if (big.length) fail(big.slice(0, 2).join('。'));
  }

  async function attach(): Promise<void> {
    const todo = rows.filter((r) => r.piece); let done = 0; let left = 0; let laps = 0; let over = 0; const mute: string[] = [];
    const hand = todo.filter((r) => losesHand(ctx.store.project, lines[r.line].cutId, lines[r.line].id, r.piece!.to - r.piece!.from)).length;
    if (hand && !(await ctx.confirm(`声の長さが違うので、手で直した口が ${hand} 個消えます。付けますか`, '付ける'))) return;
    const ok = await run(async (signal) => {
      progress(0, todo.length, '声に口を合わせています'); const read = await engine(); const ready: { row: BulkRow; silent: string; voice: Omit<SoundAsset, 'id' | 'name'> & { mouth: Awaited<ReturnType<typeof makeMouth>>['mouth'] } }[] = [];
      for (const [i, r] of todo.entries()) {
        progress(i, todo.length, '声に口を合わせています');
        const pcm = pcmOf(r.piece!); const { mouth, quiet } = await makeMouth(ctx.store.project, { pcm, text: lines[r.line].text }, { signal, engine: read });
        const { asset: a, file } = files[r.piece!.file];
        ready.push({ row: r, silent: !quiet ? '' : kind() === 'split' ? nameOf(r.piece!) : file.name, voice: kind() === 'split' ? { mime: 'audio/wav', bytes: wavOf(pcm), duration: pcm.length / AUDIO_RATE, mouth } : { mime: a.mime, bytes: a.bytes, duration: a.duration, mouth } });
      }
      if (signal.aborted) throw new SceneError('cancelled', '中止しました');
      let n = ctx.store.project; laps = -overlaps(n);
      for (const { row, voice, silent } of ready) {
        const l = lines[row.line]; const q = putVoice(n, l.cutId, l.id, voice);
        if (q === n) { left++; continue; }
        n = q; done++; if (silent) mute.push(silent); if (spills(n, l.cutId, l.id)) over++;
      }
      laps += overlaps(n); ctx.commit(n, '収録した声を付ける');
    });
    if (!ok) return;
    d.close();
    void ctx.media.ensure(ctx.store.project);
    const notes = [
      left ? `音の数がいっぱいで、${left} 個は付けられませんでした。使っていない音を消してから、もう一度付けてください` : '',
      mute.length ? `声の聞こえない音が ${mute.length} 個あり、その口は閉じたままです（${mute.slice(0, 2).join('・')}${mute.length > 2 ? ' ほか' : ''}）` : '',
      over ? `声が長くて、カットに収まらないセリフが ${over} 個あります（${TOO_LONG}）。音を短く分けてください` : '',
      laps > 0 ? `声が長くて、次のセリフに重なった所が ${laps} つあります。タイムラインでずらせます` : '',
    ].filter(Boolean);
    ctx.toast(`${done} 個のセリフに声を付けました。${notes.length ? notes.join('。') : '口も声に合わせました'}`, left ? 'error' : 'info', notes.length ? 8000 : undefined);
  }

  // ---- 窓 ----
  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
  for (const t of ['dragenter', 'dragover', 'dragleave', 'drop'] as const) d.addEventListener(t, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); e.stopPropagation(); // 窓の外（絵を開く所）へ渡さない
    d.classList.toggle('sv-over', !job && t !== 'drop' && !(t === 'dragleave' && !d.contains(e.relatedTarget as Node | null)));
    if (t === 'drop' && !job) void addFiles([...(e.dataTransfer?.files ?? [])]);
  });
  // 貼り付けた音も、この窓に入れる（後ろの作品へ、効果音として入ってしまわないように）。確かめの窓が上に出ている間は、下の表を変えない
  const paste = (e: ClipboardEvent): void => {
    const list = [...(e.clipboardData?.files ?? [])];
    if (list.length) { e.preventDefault(); e.stopPropagation(); if (!job && !document.querySelector('dialog.rig-confirm[open]')) void addFiles(list); }
  };
  document.addEventListener('paste', paste, true);
  /** 閉じる。付けている途中なら、まず止める。自分で選び直した割り当てがあれば、確かめる。 */
  async function leave(): Promise<void> { job?.abort(); if (!(edited(edits.files) || edited(edits.split)) || await ctx.confirm('自分で選び直した割り当ては消えます。閉じますか', '閉じる')) d.close(); }
  d.addEventListener('cancel', (e) => {
    if (e.target !== d) return;
    e.preventDefault();
    if (job) job.abort(); else void leave(); // 途中の Esc は、中止して表に戻る
  });
  d.addEventListener('close', () => { job?.abort(); document.removeEventListener('paste', paste, true); clearTimeout(wait); ears.close(); d.remove(); });
  document.body.append(d); render(); d.showModal(); pick.focus();
}
