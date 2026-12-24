// 11 動画の画面の枠（契約 docs/assetmaker/scene-contract.md）。
// 右の欄の枠（名前・元に戻す・6 段の見出し・進みの帯）・保存と開く・ファイルの受け取り・近道キー・再生のつなぎ。
import type { Shell } from '../shell/workspaces.ts';
import '../rig/rig.css';
import '../rig/rig-setup.css';
import '../rig/rig-motion.css';
import './scene.css';
import { AMMOTION_MAX_BYTES, motionFromJson } from '../rig/motion-edit.ts';
import { unpackCharacter } from '../rig/package.ts';
import { browserPng } from '../rig/png-browser.ts';
import { RigError } from '../rig/types.ts';
import type { RigAnimation, RigCharacter, RigTemplate } from '../rig/types.ts';
import type { RigGuide } from '../rig/ui-types.ts';
import { SLOTS, clearDraft, loadDrafts, saveDraft } from './autosave.ts';
import type { Draft, DraftSlot } from './autosave.ts';
import { canRevoice, carryInto, hasSound, placedText, swappedText, syncSpoken, syncedText, usesMotion } from './carry.ts';
import type { Carry } from './carry.ts';
import { addCastMotion, knownCast, pickedCast, sameCast } from './cast-motion.ts';
import { castPicture } from './cast-thumb.ts';
import { DRAFT_FAIL, DRAFT_FULL } from '../project/draft-rows.ts';
import type { DraftLook } from '../project/draft-rows.ts';
import { isFull } from '../project/drafts.ts';
import type { WorkPart } from '../project/part.ts';
import { createSceneClient } from './client.ts';
import {
  addActor, addCast, addClip, addCut, addImage, addImageItem, addSound, camera, dropUnusedVoices, duplicateCut, newProject, place, removeClip, removeCut, removeItem, removeKey, removeLine, removeMotion, removeEffect, removeShake, replaceCastReport, setCut, splitCut,
} from './edit.ts';
import { exportRange } from './export/job.ts';
import type { SceneExportJob } from './export/job.ts';
import { removeFace, removeSkinKey } from './faces.ts';
import { safeName } from '../rig/export/names.ts';
import { createMedia, mediaKind, takeOrder } from './media.ts';
import type { Pcm } from './mix.ts';
import { createPlayer } from './player.ts';
import { removeMarker } from './markers.ts';
import { addMannequin, sampleProject } from './sample.ts';
import { createSceneStore } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { cutView } from './view.ts';
import { AUDIO_RATE, SceneError } from './types.ts';
import type { SceneProject } from './types.ts';
import { mountAssets } from './ui-assets.ts';
import { mountAudio } from './ui-audio.ts';
import { mountCut } from './ui-cut.ts';
import { mountExport } from './ui-export.ts';
import { h, pickedItem, pickedLight } from './ui-form.ts';
import type { SceneCtx, Section, Slot, Step } from './ui-form.ts';
import { mountItem } from './ui-item.ts';
import { setSoftLit } from '../light/gl-lit.ts';
import { setDeform } from '../rig/deform/plan.ts';
import { openReliefEditor, readImageFile } from '../light/editor.ts';
import { RELIEF_DEFAULT } from '../light/types.ts';
import { outOfView } from '../shell/in-view.ts';
import { typingIn } from '../shell/typing.ts';
import { lightPoint, placeLight, removeLight, setCastRelief, setImageRelief } from './lights.ts';
import { mountLight } from './ui-light.ts';
import { createSceneStage } from './ui-stage.ts';
import { mountSceneTimeline } from './ui-timeline.ts';
import { repick } from './ui-tl-acts.ts';
import { TOO_LONG, TOO_MANY_SOUNDS, slicePcm, wavOf } from './ui-voices-kit.ts';

export interface RigSnapshot {
  character: RigCharacter; template: RigTemplate; motions: RigAnimation[];
  /** 見ている動きと、それに敷いた音。動きなし・このキャラに使えない動きなら null。 */
  showing?: { motionId: string; guide: RigGuide | null } | null;
}
export interface SceneHost {
  root: HTMLElement;
  stage: HTMLElement;
  shell: Shell;
  /** 10 アニメの今のキャラクター（10 を開いていない・空なら null）。 */
  getRigCharacter(): RigSnapshot | null;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
export interface ScenePanel {
  setActive(on: boolean): void; isBusy(): boolean; dispose(): void; readonly debug: unknown;
  /** 前回の続き（自動の控え）を開く。最初の画面の行から。 */
  resume(slot: DraftSlot): Promise<void>;
  /** 「書き出し」「照明」の段を開く。 */
  openExport(): void;
  openLight(): void;
  /** アニメの今のキャラを、見ている動きと音ごと入れる（もう居れば、姿を入れ替えるか、新しいカットに置く）。 */
  takeFromRig(): void;
  /** 開いている作品（空なら null）。最初の画面の行に出す。 */
  current(): { name: string; thumb?: string } | null;
  /** この画面が今書いている控えの所（最初の画面の「続きから」に、開いている物を並べないため）。 */
  slot(): DraftSlot | null;
  /** 作品ファイル（.amproj）に入れる・戻す口。 */
  readonly work: WorkPart;
}

/** 上からの並び。番号（data-step）は作った順なので、画面に出す番号は並びの順で付ける。 */
const STEPS: readonly Step[] = [1, 2, 3, 6, 4, 5];
const NAMES: Record<Step, string> = { 1: '作品と素材', 2: 'カット', 3: 'キャラと絵', 6: '照明', 4: 'セリフと音', 5: '書き出し' };
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const UNDO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-reset" /></svg>';
const AUTOSAVE_MS = 6000;

export function createScenePanel(host: SceneHost): ScenePanel {
  const store = createSceneStore(newProject());
  const media = createMedia();
  const client = createSceneClient();
  const bank = (id: string): Pcm | null => { const a = store.project.sounds.find((s) => s.id === id); return a ? media.pcm(a) : null; };
  const player = createPlayer({
    project: () => store.project, bank,
    onFrame: (f) => store.setView({ frame: f }),
    onEnd: () => store.setView({ playing: false }),
  });
  let active = false;
  let busyStep: Step | null = null;
  /** まだ開くか捨てるか決めていない、前回の控え。 */
  let drafts: { slot: DraftSlot; draft: Draft }[] = [];
  let disposed = false;

  // ---- 枠 ----
  host.root.replaceChildren();
  host.root.classList.add('rig-root', 'se-root');
  const top = h('div', 'rig-top');
  const nameIn = h('input', 'rig-name se-name');
  nameIn.type = 'text'; nameIn.maxLength = 40; nameIn.setAttribute('aria-label', '作品の名前'); nameIn.autocomplete = 'off';
  const icon = (cls: string, run: () => void): HTMLButtonElement => { const b = h('button', `icon-btn ${cls}`); b.type = 'button'; b.innerHTML = UNDO_ICON; b.addEventListener('click', run); return b; };
  const undoB = icon('rig-undo', () => history(-1)); const redoB = icon('rig-redo', () => history(1));
  const more = h('button', 'icon-btn rig-more', '…');
  more.type = 'button'; more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-label', '作品の操作'); more.dataset.tip = '作品の操作';
  more.addEventListener('click', () => void import('../rig/ui-a-kit.ts').then((k) => k.showMenu(more, [
    { label: '作品を保存（Ctrl+S）', disabled: busyStep !== null, run: () => { void saveProject(); } },
    { label: '作品を開く…（Ctrl+O）', disabled: busyStep !== null, run: () => { void openPicker(); } },
    { sep: true, label: '', run: () => {} },
    { label: '新しい作品', disabled: busyStep !== null, run: () => { void replaceWith(() => newProject({ width: store.project.width, height: store.project.height, fps: store.project.fps })); } },
    { label: 'サンプルを開く', disabled: busyStep !== null, run: () => { void replaceWith(() => sampleProject(store.project)); } },
  ], '作品の操作')));
  const acts = h('div', 'rig-top-actions'); acts.append(undoB, redoB, more);
  top.append(nameIn, acts);
  const draftBox = h('div', 'se-draft'); draftBox.hidden = true;
  // 進みの帯は段の外に 1 つ（どの段を開いていても、中止できる）
  const busyBox = h('div', 'rig-busy se-busy'); busyBox.hidden = true;
  const bar = h('div', 'rig-bar'); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '進み具合'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
  const fill = h('i'); bar.append(fill);
  const busyText = h('span', 'rig-busy-text'); busyText.setAttribute('aria-live', 'polite');
  const cancelB = h('button', 'btn btn-secondary btn-sm', '中止'); cancelB.type = 'button'; cancelB.addEventListener('click', () => abort?.abort());
  busyBox.append(bar, busyText, cancelB);
  const steps = h('div', 'rig-steps');
  interface Sec { details: HTMLDetailsElement; status: HTMLElement; root: HTMLElement; err: HTMLElement }
  const secs = {} as Record<Step, Sec>;
  let abort: AbortController | null = null;
  for (const [i, n] of STEPS.entries()) {
    const details = h('details', 'section rig-sec'); details.dataset.step = String(n);
    const sum = h('summary', 'rig-sum');
    const num = h('span', 'rig-num', String(i + 1)); num.setAttribute('aria-hidden', 'true');
    const status = h('span', 'rig-sec-status');
    sum.append(num, h('span', 'rig-sec-name', NAMES[n]), status); sum.insertAdjacentHTML('beforeend', CHEV);
    const body = h('div', 'section-body rig-sec-body'); const root = h('div', 'rig-sec-root se-sec');
    const err = h('p', 'rig-err'); err.setAttribute('role', 'alert'); err.hidden = true;
    body.append(root, err); details.append(sum, body); steps.append(details);
    sum.addEventListener('click', (e) => { e.preventDefault(); store.setView({ step: n }); });
    secs[n] = { details, status, root, err };
  }
  host.root.append(top, busyBox, draftBox, steps);
  nameIn.addEventListener('input', () => { if (nameIn.value.trim()) store.commit({ ...store.project, name: nameIn.value.trim() }, '作品の名前', 'name'); });
  nameIn.addEventListener('blur', () => { nameIn.value = store.project.name; });
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameIn.blur(); });

  // ---- 仕事 1 つ ----
  function setBusy(job: { text: string; ratio?: number } | null): void {
    busyBox.hidden = job === null;
    if (job) {
      busyText.textContent = job.text;
      fill.classList.toggle('indeterminate', job.ratio === undefined);
      fill.style.width = job.ratio === undefined ? '' : `${Math.round(job.ratio * 100)}%`;
      if (job.ratio === undefined) bar.removeAttribute('aria-valuenow'); else bar.setAttribute('aria-valuenow', String(Math.round(job.ratio * 100)));
    }
    host.shell.setJob('scene', job);
  }
  async function run<T>(step: Step, text: string, f: Parameters<SceneCtx['run']>[2]): Promise<T | null> {
    if (busyStep !== null) { host.toast('処理中です'); return null; }
    busyStep = step;
    const ac = new AbortController(); abort = ac;
    let label = text; let failed = '';
    for (const n of STEPS) secs[n].err.hidden = true;
    setBusy({ text });
    renderPanel();
    try {
      return (await f((r, t) => { if (abort !== ac) return; label = t ?? label; setBusy({ text: label, ...(r !== undefined ? { ratio: Math.max(0, Math.min(1, r)) } : {}) }); }, ac.signal)) as T;
    } catch (e) {
      if ((e instanceof SceneError || e instanceof RigError) && e.code === 'cancelled') host.toast('中止しました');
      else {
        const msg = e instanceof SceneError || e instanceof RigError ? e.message : '途中で失敗しました';
        if (!(e instanceof SceneError) && !(e instanceof RigError)) console.error(e);
        secs[step].err.textContent = msg; secs[step].err.hidden = false;
        if (!secs[step].details.open || !active) host.toast(msg, 'error'); else failed = msg;
      }
      return null;
    } finally {
      busyStep = null; abort = null;
      setBusy(null);
      renderPanel();
      // 段は開いているのに、欄を送っていて文が見えていない時（描き直して、場所が決まってから見る）
      if (failed && outOfView(secs[step].err, host.root)) host.toast(failed, 'error', 6000);
    }
  }

  async function confirm(message: string, okText: string): Promise<boolean> { return (await ask(message, ['やめる', okText])) === 1; }
  /** 選んでもらう窓（最後の物がおすすめ）。選んだ番号。選ばずに閉じたら null。 */
  function ask(message: string, choices: readonly string[]): Promise<number | null> {
    return new Promise((resolve) => {
      const d = document.createElement('dialog'); d.className = 'dialog rig-confirm'; d.setAttribute('aria-label', '確認');
      const head = h('div', 'dialog-head'); head.append(h('h2', undefined, '確認'));
      const body = h('div', 'dialog-body'); body.append(h('p', undefined, message));
      const foot = h('div', 'dialog-foot');
      if (choices.length > 2) foot.style.flexWrap = 'wrap';
      let answer: number | null = null;
      const buttons = choices.map((text, i) => { const b = h('button', `btn ${i === choices.length - 1 ? 'btn-primary' : 'btn-ghost'}`, text); b.type = 'button'; b.addEventListener('click', () => { answer = i; d.close(); }); return b; });
      d.addEventListener('close', () => { d.remove(); resolve(answer); });
      foot.append(...buttons); d.append(head, body, foot); document.body.append(d); d.showModal(); buttons[0].focus();
    });
  }
  function pickFiles(accept: string, many: boolean): Promise<File[]> {
    return new Promise((resolve) => {
      const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = many; i.hidden = true;
      let done = false;
      const fin = (f: File[]): void => { if (done) return; done = true; i.remove(); resolve(f); };
      i.addEventListener('change', () => fin([...(i.files ?? [])])); i.addEventListener('cancel', () => fin([]));
      document.body.append(i); i.click();
    });
  }

  // ---- 作品ごと入れ替える ----
  const blank = (p: SceneProject): boolean => p.cast.length + p.images.length + p.sounds.length === 0 && p.cuts.length === 1 && p.cuts[0].items.length + p.cuts[0].lines.length === 0;
  async function okToReplace(): Promise<boolean> {
    return !store.dirty || blank(store.project) || confirm('今の作品を閉じますか。保存していない変更は消えます', '閉じる');
  }
  function load(p: SceneProject, saved: boolean): void {
    pause();
    store.load(p, saved);
    void media.ensure(store.project);
  }
  async function replaceWith(make: () => SceneProject): Promise<void> {
    if (busyStep !== null) { host.toast('処理中です'); return; }
    if (!(await okToReplace())) return;
    load(make(), true);
  }
  async function openBytes(bytes: Uint8Array, saved: boolean): Promise<boolean> {
    const r = await run<SceneProject>(1, '開いています', async (progress, signal) => {
      const copy = bytes.slice();
      const x = await client.request({ type: 'unpack', bytes: copy }, { signal, transfer: [copy.buffer], onProgress: (d, t, l) => progress(t ? d / t : undefined, l) });
      if (x.type !== 'project') throw new SceneError('internal', '開けませんでした');
      if (x.notes.length) host.toast(x.notes.slice(0, 3).join('。'), 'error', 7000);
      return x.project;
    });
    if (!r) return false;
    load(r, saved);
    return true;
  }
  async function openPicker(): Promise<void> { const [f] = await pickFiles('.amscene,.ammotion', false); if (f) await addFiles([f]); }
  async function saveProject(): Promise<void> {
    const p = store.project;
    const r = await run<Uint8Array>(5, '保存しています', async (progress, signal) => pack(p, signal, (d, t) => progress(t ? d / t : undefined)));
    if (!r) return;
    host.save(new Blob([r as BlobPart], { type: 'application/octet-stream' }), `${safeName(p.name)}.amscene`);
    filed(p);
    host.toast(`${safeName(p.name)}.amscene を保存しました`);
  }
  /** p はファイルに入った。続きを直していなければ、控えを消す。 */
  function filed(p: SceneProject): void {
    if (store.project !== p) return;
    store.markSaved(); clearTimeout(autoT); autoRef = p;
    const s0 = mySlot; if (s0) void clearDraft(s0).catch(() => {});
  }
  async function pack(p: SceneProject, signal?: AbortSignal, onProgress?: (d: number, t: number) => void): Promise<Uint8Array> {
    const r = await client.request({ type: 'pack', project: p }, { signal, onProgress });
    if (r.type !== 'file') throw new SceneError('internal', '保存できませんでした');
    return r.data;
  }

  // ---- 作りかけの控え ----
  let autoFailed = false;
  let autoT = 0; let autoRef: SceneProject | null = null; let mySlot: DraftSlot | null = null;
  function autosave(ms = AUTOSAVE_MS): void {
    clearTimeout(autoT);
    if (disposed) return;
    autoT = window.setTimeout(() => {
      const p = store.project;
      if (blank(p) || p === autoRef || !store.dirty) return;
      if (busyStep !== null || store.previewing || player.playing) { autosave(); return; }
      // 前回の控えが残っている間は、空いている所へ書く（全部ふさがっていたら、いちばん古い物の所）
      const slot = mySlot ??= SLOTS.find((x) => !drafts.some((d) => d.slot === x)) ?? drafts[drafts.length - 1].slot;
      pack(p).then((bytes) => saveDraft(slot, { name: p.name, at: Date.now(), bytes, meta: look(p) })).then(() => { autoRef = p; autoFailed = false; if (store.project === p && !store.dirty) void clearDraft(slot).catch(() => {}); /* 書いている間にファイルへ保存した */ }, (e) => { if (!autoFailed) { autoFailed = true; host.toast(isFull(e) ? DRAFT_FULL : DRAFT_FAIL, 'error', 9000); } });
    }, ms);
  }
  /** 「続きから」の札に出す、最初のカットの絵。 */
  function look(p: SceneProject): DraftLook {
    const c = stage.thumb(p.cuts[0].id, 112);
    return { stage: '動画の途中', ...(c ? { thumb: c.toDataURL('image/png') } : {}) };
  }
  function openDraft(slot: DraftSlot): Promise<void> {
    const d = drafts.find((x) => x.slot === slot)?.draft;
    if (!d) return Promise.resolve();
    return okToReplace().then((ok) => (ok ? openBytes(d.bytes, false) : false)).then((ok) => { if (ok) { mySlot = slot; drafts = drafts.filter((v) => v.slot !== slot); showDrafts(); } });
  }
  function showDrafts(): void {
    draftBox.hidden = drafts.length === 0;
    draftBox.replaceChildren(...drafts.map(({ slot, draft: d }) => {
      const at = new Date(d.at);
      const row = h('div', 'se-draft-row');
      const o = h('button', 'btn btn-secondary btn-sm', '開く'); const x = h('button', 'btn btn-ghost btn-sm', '捨てる'); o.type = x.type = 'button';
      const gone = (): void => { drafts = drafts.filter((v) => v.slot !== slot); showDrafts(); };
      o.addEventListener('click', () => { void openDraft(slot); });
      x.addEventListener('click', () => { gone(); void clearDraft(slot).catch(() => {}); });
      row.append(h('span', undefined, `前回の続き「${d.name}」（${at.getMonth() + 1}/${at.getDate()} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}）`), o, x);
      return row;
    }));
  }
  const draftsRead = loadDrafts().then((d) => { drafts = d.filter((x) => x.slot !== mySlot); showDrafts(); });

  // ---- 素材を入れる ----
  const now: SceneCtx['now'] = () => {
    const l = layoutOf(store.project); const s = spanOfCut(l, store.view.cutId) ?? l.spans[0];
    const frame = Math.max(0, Math.min(s.frames - 1, store.view.frame - s.start));
    return { cut: s.cut, t: frame / store.project.fps, frame };
  };
  async function settled(): Promise<void> { while (stage.dragging || timeline.dragging || store.previewing) await new Promise((res) => setTimeout(res, 80)); }
  async function addFiles(files: File[], how: { slot?: Slot } = {}): Promise<void> {
    if (!files.length) return;
    const kinds = files.map((f) => ({ f, k: mediaKind(f) }));
    const scene = kinds.find((x) => x.k === 'amscene');
    if (scene) {
      if (scene.f.size > 1500 * 1024 * 1024) { host.toast('ファイルが大きすぎます', 'error'); return; }
      if (await okToReplace()) await openBytes(new Uint8Array(await scene.f.arrayBuffer()), true);
      return;
    }
    const ok = takeOrder(kinds.filter((x) => x.k !== null));
    if (ok.length < kinds.length) host.toast('絵（PNG・JPEG・WebP）・音・.amchar・.ammotion・.amscene を入れられます', 'error');
    if (!ok.length) return;
    const cutId = store.view.cutId; const failed: string[] = []; let next = '';
    await run<void>(store.view.step, '読み込んでいます', async (progress, signal) => {
      for (const [i, { f, k }] of ok.entries()) {
        if (signal.aborted) throw new SceneError('cancelled', '中止しました');
        progress(i / ok.length, `読み込んでいます（${i + 1} / ${ok.length}）`);
        try {
          if (k === 'image') {
            const a = await media.readImage(f);
            await settled();
            const r = addImage(store.project, a);
            if (!r.id) { failed.push(f.name); continue; }
            let p = r.p;
            if (how.slot === 'bg') p = setCut(p, cutId, { bg: { kind: 'image', imageId: r.id } });
            const it = how.slot === 'place' ? addImageItem(p, cutId, r.id) : null;
            store.commit(it?.p ?? p, '絵を足す');
            if (it?.id) store.setView({ pick: { kind: 'item', id: it.id }, step: 3 });
          } else if (k === 'sound') {
            const a = await media.readSound(f);
            await settled();
            const r = addSound(store.project, a);
            if (!r.id) { failed.push(f.name); continue; }
            const c = how.slot === 'bgm' ? addClip(r.p, null, r.id, 0) : how.slot === 'se' || how.slot === 'place' ? addClip(r.p, cutId, r.id, now().t) : null;
            store.commit(c?.p ?? r.p, '音を足す');
            if (c?.id) store.setView({ pick: how.slot === 'bgm' ? { kind: 'music', id: c.id } : { kind: 'sound', id: c.id }, step: 4 });
          } else if (k === 'ammotion') {
            const a = motionFromJson(f.size > AMMOTION_MAX_BYTES ? '' : await f.text(), f.size);
            await settled();
            takeMotion(a);
          } else {
            const u = await unpackCharacter(new Uint8Array(await f.arrayBuffer()), browserPng);
            if (!u.template) { failed.push(f.name); continue; }
            await settled();
            putCast({ character: u.character, template: u.template, motions: u.motions });
          }
        } catch (e) {
          if (!(e instanceof SceneError || e instanceof RigError)) throw e;
          failed.push(e.message.includes(f.name) ? e.message : `${f.name}（${e.message}）`);
          if (k === 'ammotion' && !/ください$/.test(e.message)) next = '。「アニメ」で書き出した .ammotion を選んでください'; // 訳だけでは、次に何をするかが分からない物（知らない版など）
        }
      }
      await media.ensure(store.project);
    });
    if (failed.length) host.toast(`入れられなかった物: ${failed.slice(0, 3).join('・')}${next}`, 'error', 6000);
  }
  /** 出演者を足して、今のカットに置く。showing（アニメで見ている動きと音）があれば、それも。 */
  function putCast(m: { character: RigCharacter; template: RigTemplate; motions?: readonly RigAnimation[]; name?: string; showing?: RigSnapshot['showing'] }): void {
    const r = addCast(store.project, m);
    if (!r.id) { host.toast('キャラはこれ以上足せません', 'error'); return; }
    if (m.showing) { putShowing(r.p, store.view.cutId, r.id, m.showing, 'キャラを足す'); return; }
    const a = addActor(r.p, store.view.cutId, r.id);
    store.commit(a.p, 'キャラを足す');
    if (a.id) store.setView({ pick: { kind: 'item', id: a.id } });
  }
  /** 見ている動きと敷いた音を、作品に入れる形に（途中から始まる音は、頭を切る）。 */
  function carryOf({ motionId, guide: g }: NonNullable<RigSnapshot['showing']>): Carry {
    if (!g) return { motionId, sound: null };
    const pcm = g.offset < 0 ? slicePcm(g.pcm, -g.offset, g.pcm.length / AUDIO_RATE) : g.pcm;
    return { motionId, sound: pcm.length ? { name: g.name, bytes: wavOf(pcm), seconds: pcm.length / AUDIO_RATE, offset: Math.max(0, g.offset), volume: g.volume, text: g.text ?? '' } : null };
  }
  /** 作品 q のカットに、見ている動きと音ごと置いて、1 手にする。said = 一緒にした事の知らせ（姿の入れ替え）。 */
  function putShowing(q: SceneProject, cutId: string, castId: string, showing: NonNullable<RigSnapshot['showing']>, label: string, said = ''): void {
    const x = carryInto(q, cutId, castId, carryOf(showing)); const fresh = cutId !== store.view.cutId;
    if (!x.itemId) { host.toast('このカットには、これ以上置けません。ほかのカットを選んで、もう一度入れてください', 'error'); return; } // 動きも声も入らないので、何も変えない
    pause();
    store.commit(x.p, label);
    store.setView({ cutId, pick: { kind: 'item', id: x.itemId }, frame: spanOfCut(layoutOf(store.project), cutId)!.start });
    void media.ensure(store.project);
    const left = x.left === 'sound' ? TOO_MANY_SOUNDS : x.left === 'time' ? `長くて、カットに収まらない所があります（${TOO_LONG}）` : '';
    host.toast([said, placedText(q, x, cutId, fresh), left].filter(Boolean).join('。'), left ? 'error' : 'info', said || left ? 7000 : undefined);
  }
  /** 自分の動きを、選んでいるキャラ（居なければ、使える最初のキャラ）に足す。足せない時は、その訳の SceneError。 */
  function takeMotion(a: RigAnimation): void {
    const chosen = pickedCast(store.project, store.view.cutId, store.view.pick); const r = addCastMotion(store.project, a, chosen);
    if (!r.castId) throw new SceneError('unsupported', r.why);
    const who = r.p.cast.find((c) => c.id === r.castId)!.name;
    if (r.p === store.project) { host.toast(`「${a.name}」は、もう「${who}」の動きに入っています`); return; }
    store.commit(r.p, '動きを足す');
    // 足した動きの並ぶ所を開く（選んでいなくても、今のカットにいるキャラなら選んでおく）
    const it = chosen ? undefined : now().cut.items.find((i) => i.kind === 'actor' && i.castId === r.castId);
    if (chosen || it) store.setView({ ...(it ? { pick: { kind: 'item', id: it.id } } : {}), step: 3 });
    host.toast(`「${a.name}」を「${who}」に足しました。「キャラと絵」の「動き」から選べます`);
  }
  /**
   * アニメのキャラを、見ている動きと音ごと、今の動画に入れる。前に入れたキャラなら、新しい姿に入れ替える。
   * その時、見ているのがまだ動画で使っていない自分の動きか、敷いた音がまだ動画に無い（後から声を付けた・録り直した）自分の動きなら、新しいカットに置くか（前に入れたセリフが在れば、その声を入れ替えるか）を聞く。
   */
  async function takeFromRig(): Promise<void> {
    const r = rigOrToast();
    if (!r) return;
    const known = knownCast(store.project, r);
    if (known && !known.sure) {
      const answer = await ask(`前に入れた「${store.project.cast.find((c) => c.id === known.id)!.name}」を、今の姿に入れ替えますか`, ['新しい人として足す', '入れ替える']);
      if (answer === null) return;
      if (answer === 0) { putCast(r); return; }
    }
    const old = store.project.cast.find((c) => c.id === known?.id);
    if (!old) { putCast(r); return; }
    const own = r.motions.find((m) => m.id === r.showing?.motionId);
    if (!own || (usesMotion(store.project, old.id, own.id) && hasSound(store.project, old.id, carryOf(r.showing!).sound))) { swapCast(old.id, r); return; }
    const carry = carryOf(r.showing!); const answer = await ask(`「${own.name}」を、新しいカットにしますか`, [sameCast(old, r) ? 'やめる' : '姿だけ新しくする', '新しいカットにする', ...(canRevoice(store.project, old.id, carry) ? ['今のセリフの声を入れ替える'] : [])]);
    // 聞いている間に、裏の仕事（声を作るなど）が作品を直している事があるので、今の作品で考え直す
    const now = store.project.cast.find((c) => c.id === old.id); const same = !!now && sameCast(now, r);
    if (answer === null || !now) return;
    if (answer === 0) { if (!same) swapCast(now.id, r); return; }
    if (answer === 2) { swapCast(now.id, r, true); return; }
    const x = same ? null : replaceCastReport(store.project, now.id, r); const y = syncSpoken(store.project, x?.p ?? store.project, now.id, carry)!;
    const c = addCut(y.p, store.view.cutId);
    if (!c.id) { host.toast('カットを足せませんでした。カットの数か長さがいっぱいです', 'error'); return; }
    putShowing(c.p, c.id, now.id, r.showing!, 'カットを足す', syncedText(now.name, x ? swappedText(now.name, x) : '', y));
  }
  /**
   * 出演者を、アニメの今の姿に入れ替えて、前に入れたセリフの口・始まり・音量も、今の動きに合わせる（同じ 1 手）。使っていた動き・口の絵・衣装が無くなっていたら、その名前を言う。
   * revoice = セリフの声も、今の声に入れ替える。
   */
  function swapCast(id: string, r: RigSnapshot, revoice = false): void {
    const old = store.project.cast.find((c) => c.id === id);
    if (!old) return;
    const x = sameCast(old, r) ? null : replaceCastReport(store.project, id, r);
    const y = syncSpoken(store.project, x?.p ?? store.project, id, r.showing ? carryOf(r.showing) : null, revoice);
    if (!y) { host.toast(TOO_MANY_SOUNDS, 'error', 7000); return; }
    const said = syncedText(old.name, x ? swappedText(old.name, x) : '', y);
    if (!said) { host.toast(`動画の「${old.name}」は、もうアニメの今の姿です。変わっていません`); return; }
    if (y.voice) pause();
    store.commit(y.p, 'キャラを入れ替える');
    if (y.voice) void media.ensure(store.project);
    host.toast(said, 'info', (x && x.lost.length + x.faces.length + x.skins.length) || y.hand ? 7000 : undefined);
  }
  function rigOrToast(): RigSnapshot | null {
    const r = host.getRigCharacter();
    if (!r) host.toast('「アニメ」にキャラがいません。「アニメ」で絵を入れてから、もう一度押します', 'error', 5000);
    return r;
  }

  // ---- 小さな絵 ----
  const thumbs = new WeakMap<object, HTMLCanvasElement>();
  function castThumb(id: string): HTMLElement {
    const box = h('span', 'se-thumb'); const m = store.project.cast.find((c) => c.id === id);
    if (!m) return box;
    let c = thumbs.get(m.character);
    if (!c) {
      c = castPicture(m, 72);
      thumbs.set(m.character, c);
    }
    const v = document.createElement('canvas'); v.width = 72; v.height = 72; v.getContext('2d')!.drawImage(c, 0, 0);
    box.append(v);
    return box;
  }
  function imageThumb(id: string): HTMLElement {
    const box = h('span', 'se-thumb'); const a = store.project.images.find((x) => x.id === id); const b = a && media.image(a);
    if (b) { const c = document.createElement('canvas'); c.width = c.height = 72; const k = Math.min(72 / b.width, 72 / b.height); c.getContext('2d')!.drawImage(b, (72 - b.width * k) / 2, (72 - b.height * k) / 2, b.width * k, b.height * k); box.append(c); }
    return box;
  }

  // ---- 立体感の窓 ----
  async function editRelief(kind: 'cast' | 'image', id: string): Promise<void> {
    pause();
    if (kind === 'cast') {
      const m = store.project.cast.find((c) => c.id === id);
      if (m) openReliefEditor({ name: m.name, subject: { kind: 'character', character: m.character, template: m.template }, relief: m.relief ?? RELIEF_DEFAULT, toast: host.toast, save: host.save, apply: (r) => store.commit(setCastRelief(store.project, id, r), '立体感を変える') });
      return;
    }
    const a = store.project.images.find((x) => x.id === id);
    if (!a) return;
    try {
      const fileOf = (x: typeof a): File => new File([x.bytes as BlobPart], x.name, { type: x.mime });
      const map = store.project.images.find((x) => x.id === a.normalId);
      const [image, now] = await Promise.all([readImageFile(fileOf(a)), map ? readImageFile(fileOf(map)) : null]);
      openReliefEditor({
        name: a.name, subject: { kind: 'image', image }, relief: a.relief ?? RELIEF_DEFAULT, map: now, toast: host.toast, save: host.save,
        apply: (r, next) => {
          if (!next) { store.commit(setImageRelief(store.project, id, r, next === null ? null : a.normalId ?? null), '立体感を変える'); return; }
          void next.file.arrayBuffer().then((b) => {
            const q = addImage(store.project, { name: `${a.name} のノーマルマップ`, mime: next.file.type || 'image/png', bytes: new Uint8Array(b), width: next.image.width, height: next.image.height });
            if (!q.id) { host.toast('絵はこれ以上足せません', 'error'); return; }
            store.commit(setImageRelief(q.p, id, r, q.id), 'ノーマルマップを使う'); void media.ensure(store.project);
          });
        },
      });
    } catch (e) { console.error(e); host.toast('この絵を読めませんでした', 'error'); }
  }

  // ---- 再生 ----
  let ac: AudioContext | null = null; let one: AudioBufferSourceNode | null = null;
  function audition(id: string): void {
    pause();
    const was = one; one = null;
    if (was) { try { was.stop(); } catch { /* 済み */ } if ((was as unknown as { sid?: string }).sid === id) return; }
    const pcm = bank(id);
    if (!pcm) { host.toast('この音はまだ読み込み中か、読めませんでした'); return; }
    ac ??= new AudioContext(); void ac.resume();
    const b = ac.createBuffer(pcm.channels.length, pcm.length, AUDIO_RATE);
    pcm.channels.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    const s = ac.createBufferSource(); s.buffer = b; s.connect(ac.destination); (s as unknown as { sid: string }).sid = id;
    s.onended = () => { if (one === s) one = null; };
    s.start(); one = s;
  }
  function pause(): void { if (player.playing || store.view.playing) { player.stop(); store.setView({ playing: false }); } }
  function toggle(): void {
    if (store.view.playing) { pause(); return; }
    if (one) { try { one.stop(); } catch { /* 済み */ } one = null; }
    if (store.view.frame >= layoutOf(store.project).frames - 1 && !player.loop) store.setView({ frame: 0 });
    store.setView({ playing: true });
    void player.play(store.view.frame);
  }
  function seek(frame: number): void {
    const was = player.playing;
    store.setView({ frame });
    if (was) { stage.sync(); void player.play(store.view.frame); } // sync = 繰り返す範囲を、移った先のカットに合わせる
  }

  // ---- 書き出し ----
  async function doExport(job: SceneExportJob): Promise<void> {
    pause();
    const p = dropUnusedVoices(store.project);
    const r = await run<{ name: string }>(5, '準備しています', async (progress, signal) => {
      await media.ensure(p);
      const used = new Set<string>();
      if (job.sound || job.kind === 'wav') { for (const c of p.cuts) { for (const l of c.lines) if (l.soundId) used.add(l.soundId); for (const s of c.sounds) used.add(s.soundId); } for (const m of p.music) used.add(m.soundId); }
      const pcm: [string, Pcm][] = [];
      for (const a of p.sounds) if (used.has(a.id)) { const x = media.pcm(a); if (x) pcm.push([a.id, x]); }
      const missing = p.sounds.filter((a) => used.has(a.id) && !media.pcm(a));
      const range = exportRange(p, job);
      const x = await client.request({ type: 'export', project: p, job, pcm }, { signal, onProgress: (d, t, l) => progress(d > 0 && t > 0 ? d / t : undefined, d > 0 && range.to > range.from ? `${l}（${d} / ${t}）` : l) });
      if (x.type !== 'file') throw new SceneError('internal', '書き出せませんでした');
      host.save(new Blob([x.data as BlobPart], { type: x.mime }), x.name);
      const notes = [...x.notes, ...(missing.length ? [`読めない音 ${missing.length} 個は入っていません`] : [])];
      if (notes.length) host.toast(notes.join('。'), 'error', 9000);
      else host.toast(`${x.name} を書き出しました`);
      return { name: x.name };
    });
    void r;
  }

  // ---- 中央 ----
  const stage = createSceneStage({
    root: host.stage, store, media, player, seek, toggle,
    empty: { sample: () => { void replaceWith(() => sampleProject(store.project)); }, cast: () => { void takeFromRig(); }, open: () => { void openPicker(); } },
    zoom: (k) => timeline.zoomBy(k), zoomFit: () => timeline.fit(), thumbsReady: () => timeline.render(), loopChanged: () => timeline.render(),
  });
  const timeline = mountSceneTimeline({
    root: stage.timelineHost, store, seek, pcm: bank, thumb: (id, hgt) => stage.thumb(id, hgt),
    remove: removePicked, ranged: () => stage.useRange(), cutLoop: () => stage.cutLoop, say: (m, k) => host.toast(m, k),
  });

  const ctx: SceneCtx = {
    store, media, player, stage, toast: host.toast, confirm, pickFiles, seek, now, run,
    commit: (n, l, m) => store.commit(n, l, m),
    get busy() { return busyStep !== null; },
    addFiles,
    addRigCast: () => { void takeFromRig(); },
    replaceWithRig: (id) => { const r = rigOrToast(); if (r) swapCast(id, r); },
    addSampleCast: () => { const r = addMannequin(store.project); const m = r.p.cast.find((c) => c.id === r.id); if (m) putCast(m); },
    settled, split, castThumb, imageThumb, editRelief: (k, id) => void editRelief(k, id), export: doExport, audition, editMouth: (id) => { pause(); timeline.focusLine(id); }, saveProject,
  };
  const sections: Record<Step, Section> = {
    1: mountAssets(secs[1].root, ctx), 2: mountCut(secs[2].root, ctx), 3: mountItem(secs[3].root, ctx), 4: mountAudio(secs[4].root, ctx), 5: mountExport(secs[5].root, ctx), 6: mountLight(secs[6].root, ctx),
  };

  let raf = 0;
  function renderPanel(): void {
    const v = store.view;
    if (document.activeElement !== nameIn) nameIn.value = store.project.name;
    undoB.disabled = !store.canUndo; redoB.disabled = !store.canRedo;
    const ut = store.undoLabel ? `元に戻す: ${store.undoLabel}（Ctrl+Z）` : '元に戻す（Ctrl+Z）';
    undoB.dataset.tip = ut; undoB.setAttribute('aria-label', ut);
    redoB.dataset.tip = 'やり直す（Ctrl+Shift+Z）'; redoB.setAttribute('aria-label', 'やり直す（Ctrl+Shift+Z）');
    for (const n of STEPS) {
      const s = secs[n]; const on = v.step === n;
      s.details.open = on;
      s.status.textContent = sections[n].status();
      if (on) sections[n].render();
    }
    host.shell.setBadge('scene', blank(store.project) ? null : '●');
  }
  const later = (): void => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (active) { renderPanel(); timeline.render(); stage.sync(); } }); };
  let lastView = store.view;
  store.subscribe((what) => {
    if (what === 'view') {
      const a = lastView; const b = store.view; lastView = b;
      stage.draw();
      // 再生中は、線と時刻だけ動かす（右の欄は止まってから）
      if (b.playing && a.playing && a.cutId === b.cutId && a.pick === b.pick && a.step === b.step && a.range === b.range) { timeline.renderHead(); stage.sync(); return; }
      later();
      return;
    }
    if (what === 'project') { player.changed(); if (!store.previewing) autosave(); }
    stage.draw(); later();
  });
  media.onChange(later);

  // ---- キー・貼り付け・ドロップ ----
  function split(): void {
    const n = now(); const r = splitCut(store.project, n.cut.id, n.t);
    if (!r.id) { host.toast('カットの途中へ再生位置を動かしてから分けます'); return; }
    if (n.cut.lines.some((l) => l.start < n.t - 1e-6 && l.start + l.duration > n.t + 0.05)) host.toast('セリフの途中で分けました。字幕は前のカットの終わりで消えます');
    store.commit(r.p, 'カットを分ける');
    store.setView({ cutId: r.id, frame: spanOfCut(layoutOf(store.project), r.id)!.start });
  }
  function history(d: -1 | 1): void {
    if (stage.cancel() || timeline.cancel()) return; // 引いている途中なら、それをやめるだけ
    pause(); const was = { project: store.project, view: store.view }; if (d < 0) store.undo(); else store.redo(); repick(store, was); void media.ensure(store.project); }
  function removePicked(): void {
    if (stage.cancel() || timeline.cancel()) return; // 引いている途中なら、それをやめるだけ
    if (timeline.removeMulti()) return;
    const v = store.view; const p = store.project; const k = v.pick; const c = v.cutId;
    let n = p; let label = '消す';
    switch (k.kind) {
      case 'item': n = removeItem(p, c, k.id); label = '置いた物を消す'; break;
      case 'motion': n = removeMotion(p, c, k.itemId, k.id); label = '動きを消す'; break;
      case 'line': n = removeLine(p, c, k.id); label = 'セリフを消す'; break;
      case 'sound': n = removeClip(p, c, k.id); label = '効果音を消す'; break;
      case 'music': n = removeClip(p, null, k.id); label = 'BGM を消す'; break;
      case 'effect': n = removeEffect(p, c, k.id); label = '効果を消す'; break;
      case 'light': n = removeLight(p, c, k.id); label = '照明を消す'; break;
      case 'shake': n = removeShake(p, c, k.id); label = '揺れを消す'; break;
      case 'key': n = removeKey(p, c, k.who, k.t); label = 'キーを消す'; break;
      case 'face': n = removeFace(p, c, k.itemId, k.id); label = '表情を消す'; break;
      case 'skin': n = removeSkinKey(p, c, k.itemId, k.t); label = '着替えを消す'; break;
      case 'mouth': timeline.dropMouth(); return;
      case 'marker': n = removeMarker(p, k.id); label = '目印を消す'; break;
      case 'cut': n = removeCut(p, c); label = 'カットを消す'; if (n === p) host.toast('最後の 1 つは消せません'); break;
      default: return;
    }
    store.commit(n, label);
  }
  const isSelect = (t: EventTarget | null): boolean => t instanceof HTMLSelectElement;
  function onKey(e: KeyboardEvent): void {
    if (!active || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], .ra-menu')) return;
    const mod = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase();
    if (mod && !e.altKey) {
      if (key === 's' && !e.shiftKey) { e.preventDefault(); timeline.closePop(); void saveProject(); return; } // 小窓に書きかけの名前・数も、決めてから保存する
      if (key === 'o') { e.preventDefault(); void openPicker(); return; }
      if (typingIn(e.target) && !isSelect(e.target)) return;
      if (key === 'z') { e.preventDefault(); history(e.shiftKey ? 1 : -1); return; }
      if (key === 'y') { e.preventDefault(); history(1); return; }
      if (key === 'd') { e.preventDefault(); const r = duplicateCut(store.project, store.view.cutId); if (r.id) { store.commit(r.p, 'カットを複製'); store.setView({ cutId: r.id, pick: { kind: 'cut' } }); } return; }
      return;
    }
    if (typingIn(e.target) || e.altKey) return;
    const onRange = e.target instanceof HTMLInputElement && e.target.type === 'range';
    if (e.target instanceof HTMLInputElement && !onRange && (e.key === ' ' || e.key.startsWith('Arrow'))) return; // 切り替え・色は、その部品のキー
    const onButton = e.target instanceof Element && e.target.closest('button, summary') !== null && e.target.matches(':focus-visible'); // マウスで押した後の Space は再生に使う
    const inStage = document.activeElement?.classList.contains('sg-canvas') ?? false;
    const p = store.project; const f = store.view.frame;
    const go = (to: number): void => { e.preventDefault(); seek(Math.max(0, Math.min(layoutOf(p).frames - 1, to))); };
    switch (e.key) {
      case ' ': if (onButton) return; e.preventDefault(); toggle(); return;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        if (onRange) return;
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const k = e.shiftKey ? 20 : 2;
        if (inStage && stage.nudge(dx * k, dy * k)) { e.preventDefault(); return; }
        if (dx) go(f + dx * (e.shiftKey ? p.fps : 1));
        return;
      }
      case 'Home': if (!onRange) go(0); return;
      case 'End': if (!onRange) go(layoutOf(p).frames - 1); return;
      case ',': go(f - 1); return;
      case '.': go(f + 1); return;
      case '<': case '>': e.preventDefault(); timeline.jump(e.key === '<' ? -1 : 1); return;
      // 選んでいる目印の名前・口の形（ボタンや折りたたみの上では、その部品の Enter）
      case 'Enter': if (!(e.target instanceof Element && e.target.closest('button, summary, a, input')) && timeline.openPicked()) e.preventDefault(); return;
      case 'Delete': case 'Backspace': e.preventDefault(); if (!e.repeat) removePicked(); return; // 押しっぱなしで次々消さない
      case 'Escape':
        if (timeline.cancel() || stage.cancel() || timeline.closePop()) { e.preventDefault(); return; }
        if (stage.cameraMode) stage.setCameraMode(false); else store.setView({ pick: { kind: 'none' } });
        return;
      default:
    }
    if (key === 's') { if (!timeline.splitMouth()) split(); }
    else if (key === 'k') { const n = now(); const it = pickedItem(store); const lid = pickedLight(store); if (lid) store.commit(placeLight(p, n.cut.id, lid, n.t, {}, true), '照明のキー'); else store.commit(it ? place(p, n.cut.id, it.id, n.t, {}, true) : camera(p, n.cut.id, n.t, {}, true), it ? 'キーを打つ' : 'カメラのキー'); }
    else if (key === 'c') stage.setCameraMode(!stage.cameraMode);
    else if (key === 'm') { if (!e.repeat && !timeline.dragging && !stage.dragging) timeline.mark(); } // 引いている途中に打った物は、離した時に消えてしまう
    else if (key === 'i' || key === 'o') timeline.rangeEdge(key === 'i' ? 'in' : 'out');
    else return;
    e.preventDefault();
  }
  // 再生しながら直すと、直す時刻が動いていってしまう。右の欄を触ったら止める
  host.root.addEventListener('focusin', (e) => { if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || isSelect(e.target)) pause(); });
  host.root.addEventListener('pointerdown', (e) => { if (e.target instanceof HTMLInputElement) pause(); }, true);
  host.root.addEventListener('input', () => pause(), true);
  document.addEventListener('keydown', onKey);
  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const areas = [host.root, host.stage];
  for (const el of areas) {
    el.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); el.classList.add('se-over'); } });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('se-over'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('se-over');
      if (!hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      void addFiles([...(e.dataTransfer?.files ?? [])], el === host.stage ? { slot: 'place' } : {});
    });
  }
  function onPaste(e: ClipboardEvent): void {
    if (!active || typingIn(e.target) || document.querySelector('dialog[open]')) return; // 画面を覆う窓が開いている間は、後ろの作品に入れない（窓が受ける物は、窓の側が先に取る）
    const fs = [...(e.clipboardData?.files ?? [])];
    if (fs.length) { e.preventDefault(); void addFiles(fs, { slot: 'place' }); }
  }
  document.addEventListener('paste', onPaste);
  const onLeave = (e: BeforeUnloadEvent): void => { if (store.dirty && !blank(store.project) && autoRef !== store.project) e.preventDefault(); };
  window.addEventListener('beforeunload', onLeave);
  const onHide = (): void => { if (document.visibilityState === 'hidden' && store.dirty) autosave(0); };
  document.addEventListener('visibilitychange', onHide);

  renderPanel();
  return {
    setActive(on) {
      active = on;
      if (!on) { pause(); timeline.closePop(); if (one) { try { one.stop(); } catch { /* 済み */ } one = null; } }
      stage.setActive(on);
      if (on) { renderPanel(); timeline.render(); stage.sync(); }
    },
    isBusy: () => busyStep !== null,
    openExport() { store.setView({ step: 5 }); },
    openLight() { store.setView({ step: 6 }); },
    // 10 で見ている間だけの見本（重ねる・始まりをずらす）は、10 の欄が隠れた次のコマで外れる（rig/ui-trial.ts）。決めていない動きを入れないように、外れてから受け取る
    takeFromRig() { requestAnimationFrame(() => requestAnimationFrame(() => { void takeFromRig(); })); },
    current: () => (blank(store.project) ? null : { name: store.project.name, thumb: look(store.project).thumb }),
    slot: () => (blank(store.project) ? null : mySlot),
    resume: (slot) => draftsRead.then(() => openDraft(slot)),
    work: {
      dirty: () => store.dirty && !blank(store.project),
      busy: () => busyStep !== null,
      async pack() { const p = store.project; return blank(p) ? null : { name: p.name, bytes: await pack(p), done: () => filed(p) }; },
      open: (bytes) => openBytes(bytes, true),
      clear: () => load(newProject(), true),
    },
    dispose() {
      disposed = true; clearTimeout(autoT); player.dispose(); timeline.dispose(); stage.dispose(); client.dispose(); void ac?.close();
      document.removeEventListener('keydown', onKey); document.removeEventListener('paste', onPaste); window.removeEventListener('beforeunload', onLeave); document.removeEventListener('visibilitychange', onHide);
    },
    debug: new URLSearchParams(location.search).get('e2e') === '1' ? { store, media, player, stage, timeline, ctx, client, sampleProject, loadDrafts, setSoftLit, setDeform, lightPoint, cutView } : null,
  };
}
