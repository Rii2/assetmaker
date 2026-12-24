// 10 アニメの画面の枠（契約 p9 §5.2・§6／画面の仕様 p9-ui-spec.md §1・§3）。
// 右の欄の枠（名前・元に戻す・4 段の見出し・進みの帯・失敗の 1 行）・worker とのやりとり・キャラクターの出し入れ（RigActions）を持つ。
// 中央（stage.ts）と 4 つの段（ui-*.ts）は store と ctx を通して話す。互いの関数は呼ばない。
import { setDeform } from './deform/plan.ts';
import type { RGBAImage } from '../core/types.ts';
import type { StageApi } from '../shell/stage.ts';
import type { Shell } from '../shell/workspaces.ts';
import './rig.css';
import { buildMannequin } from './mannequin.ts';
import { renameCharacter } from './character.ts';
import { createRigStore } from './store.ts';
import { BUILTIN_TEMPLATES } from './templates.ts';
import { animationsFor } from './presets/index.ts';
import { motionFits } from './family.ts';
import { browserPng } from './png-browser.ts';
import { createRequester } from './requester.ts';
import { createRigStage } from './stage.ts';
import { createIntake } from './intake.ts';
import { NO_INTAKE } from './intake-model.ts';
import type { IntakeRecord } from './intake-model.ts';
import { askReplace, askTemplate, noDrop } from './ui-intake.ts';
import { mountGraph } from './ui-graph.ts';
import { mountTimeline } from './ui-timeline.ts';
import { mountSetup } from './ui-setup.ts';
import { mountBones } from './ui-bones.ts';
import { mountMotion } from './ui-motion.ts';
import { mountExport } from './ui-export.ts';
import { createGuideStore } from './guide-store.ts';
import { createKeySelection } from './key-selection.ts';
import {
  CLOSE_MESSAGE, PREFS_KEY, REPLACE_MESSAGE, TOO_LARGE_FILE_TEXT, TO_LAYERS_MESSAGE, UNSUPPORTED_FILE_TEXT, addPngVariant, amcharFileName, baseName, clampName, cleanPrefs, errorCodeOf, errorText, fileKind, fitToCanvas, menuDisabled,
  historyKey, idleIdFor, readPrefs, redoTip, stepAfterLoad, tooLargeFile, tooLargeImage, undoTip,
} from './panel-model.ts';
import type { ErrorContext, ImportPrefs } from './panel-model.ts';
import { RIG_EXPORT_DEFAULT, RIG_MAX_VARIANTS, RIG_NAME_MAX, RigError } from './types.ts';
import type { MotionSound, RigAnimation, RigCharacter, RigSource } from './types.ts';
import { projectClient } from '../project/client.ts';
import { DRAFT_FAIL, DRAFT_FULL, DRAFT_GONE, renderDraftRows } from '../project/draft-rows.ts';
import type { DraftLook } from '../project/draft-rows.ts';
import { openDraftBox } from '../project/drafts.ts';
import type { DraftSlot } from '../project/drafts.ts';
import { createAutosaver } from '../project/autosaver.ts';
import type { PartWork } from '../project/session.ts';
import { outOfView } from '../shell/in-view.ts';
import { typingIn } from '../shell/typing.ts';
import type { RigSettled } from './types.ts';
import type { RigActions, RigCall, RigDebug, RigImportPrefs, RigLiveSource, RigOpenImage, RigProgressFn, RigRequestFn, RigSection, RigSectionCtx, RigSectionMount, RigStage } from './ui-types.ts';

export type { DistributiveOmit } from './ui-types.ts';

export interface RigHost {
  /** #rig-panel（右の欄）。 */
  root: HTMLElement;
  /** #rig-stage（中央）。表示・非表示は枠が受け持つ。 */
  stage: HTMLElement;
  shell: Shell;
  /** 08 にパーツが 1 つでもあるか。 */
  hasParts(): boolean;
  /** 08 のパーツを取り込みの元にして返す（無ければ null）。 */
  getPartsSource(): Promise<RigSource | null>;
  /** 開いている画像（絵を足す）と、PSD を 06 レイヤーで開く口。 */
  stageApi: Pick<StageApi, 'getWorkingImage' | 'onWorkingImageChange' | 'openPsdInLayers'>;
  /** 今のキャラクター（.amchar）を 09 一括へ渡す。from = 開いているキャラクターの印（直して送り直すと同じ・別の物を開くと変わる）。 */
  sendToBatch(file: File, from: string): void;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** キャラクター・段が変わった（下の「次にすること」を出し直す）。 */
  changed?(): void;
}
export interface RigPanel {
  setActive(on: boolean): void;
  /** 08 のパーツを取り込む（08 の「10 アニメで動かす」から）。 */
  importFromParts(): Promise<void>;
  /** PSD（.amchar）を開く。画面で開いたのと同じ（編集していれば確かめる・06 の「動きへ送る」から）。 */
  openFile(file: File): Promise<void>;
  isBusy(): boolean;
  /** 今のキャラクター（11 動画に出演させるときに写す。無ければ null）。showing = 見ている動きと、それに敷いた音（動きなしなら null）。 */
  getCurrent(): { character: RigCharacter; template: import('./types.ts').RigTemplate; motions: RigAnimation[]; showing: { motionId: string; guide: import('./ui-types.ts').RigGuide | null } | null } | null;
  /** 前回の続き（自動の控え）を開く。最初の画面の行から。 */
  resume(slot: DraftSlot): Promise<void>;
  /** 「書き出し」の段を開く（キャラがいなければ false）。 */
  openExport(): boolean;
  /** 「動きと着せ替え」の段を開いて、「顔の動き」の欄を見せる（キャラがいなければ false）。 */
  openFace(): boolean;
  /** 今のキャラクターを一括へ送る。 */
  sendToBatch(): Promise<void>;
  /** 「動きと着せ替え」より先まで進んでいるか（ポーズを付けている間は false）。 */
  moving(): boolean;
  /** 札に出す、小さい絵とどこまで進んだか。 */
  look(): Promise<DraftLook>;
  /** 作品ファイル（.amproj）に入れる・戻す口。 */
  readonly work: PartWork;
  /** タイムラインを外す（ステージは枠と一緒に残る）。 */
  dispose(): void;
  /** 通しの試験用（`?e2e=1` のときだけ RigDebug。それ以外は null）。 */
  readonly debug: unknown;
}

type Step = 1 | 2 | 3 | 4;
const STEPS: readonly Step[] = [1, 2, 3, 4];
const STEP_NAMES: Record<Step, string> = { 1: '素体', 2: 'パーツと骨', 3: '動きと着せ替え', 4: '書き出し' };
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const UNDO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-reset" /></svg>';
const NO_CHARACTER = 'キャラクターなし';
/** 色ごとに分かれた PSD を開いた時の知らせ。 */
const IN_COLORS_TEXT = '色ごとに分かれた PSD なので、骨には当てていません。頭・胴・腕などの部位ごとにレイヤーを分けてから、もう一度開いてください';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---- 枠 ---------------------------------------------------------------------------------------

interface BusyJob { text: string; ratio?: number; cancel?(): void }
interface SecParts { details: HTMLDetailsElement; summary: HTMLElement; status: HTMLElement; root: HTMLElement; err: HTMLElement; busy: HTMLElement; barFill: HTMLElement; busyText: HTMLElement; cancelBtn: HTMLButtonElement }

export function createRigPanel(host: RigHost): RigPanel {
  const store = createRigStore({ templates: BUILTIN_TEMPLATES, storage: localStorage, onStorage: (cb) => window.addEventListener('storage', (e) => { if (e.storageArea === localStorage) cb(e.key); }) });
  const png = browserPng;
  const requester = createRequester();
  const request = requester.request;
  /** 今の向きで使える動き: プリセット + 自分の動き（store.motions のその向きの物・後ろに並べる）。 */
  const animations = (): RigAnimation[] => {
    const { view: v, family: f } = store.character ?? store.template;
    return [...animationsFor(v, f), ...store.motions.filter((m) => motionFits(m, v, f))];
  };

  let active = false;
  let prefs: ImportPrefs = readPrefs(localStorage);
  /** 読み込んだとき・保存したときの character（これと違えば「編集している」）。 */
  let cleanRef: RigCharacter | null = null;
  /** 控えに残さなくてよい中身（.amchar にある・触っていないサンプル）。 */
  let clean: RigSettled | null = null;
  /** 前回の続きから開いた物（1 手も直していなくても、ファイルには無い）。 */
  let resumed = false;
  const jobs: Record<Step, BusyJob | null> = { 1: null, 2: null, 3: null, 4: null };

  // ---- DOM ----
  host.root.replaceChildren();
  host.root.classList.add('rig-root');
  const top = el('div', 'rig-top');
  const nameBtn = el('button', 'rig-name');
  nameBtn.type = 'button';
  const undoBtn = el('button', 'icon-btn rig-undo');
  undoBtn.type = 'button';
  undoBtn.innerHTML = UNDO_ICON;
  const redoBtn = el('button', 'icon-btn rig-redo');
  redoBtn.type = 'button';
  redoBtn.innerHTML = UNDO_ICON;
  const moreBtn = el('button', 'icon-btn rig-more', '…');
  moreBtn.type = 'button';
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('aria-label', 'キャラクターの操作');
  moreBtn.dataset.tip = 'キャラクターの操作';
  const menu = el('div', 'rig-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const menuItems = {
    save: el('button', 'rig-mi', '保存（.amchar）'),
    open: el('button', 'rig-mi', '開く…'),
    layers: el('button', 'rig-mi', 'レイヤーで開く'),
    art: el('button', 'rig-mi', '絵だけ差し替える…'),
    batch: el('button', 'rig-mi', '一括へ送る'),
    close: el('button', 'rig-mi', '閉じる'),
  };
  for (const b of Object.values(menuItems)) { b.type = 'button'; b.setAttribute('role', 'menuitem'); menu.append(b); }
  const topRight = el('div', 'rig-top-actions');
  topRight.append(undoBtn, redoBtn, moreBtn, menu);
  top.append(nameBtn, topRight);

  const stepsBox = el('div', 'rig-steps');
  const secs = {} as Record<Step, SecParts>;
  for (const n of STEPS) {
    const details = el('details', 'section rig-sec');
    details.dataset.step = String(n);
    const summary = el('summary', 'rig-sum');
    const num = el('span', 'rig-num', String(n));
    num.setAttribute('aria-hidden', 'true');
    const name = el('span', 'rig-sec-name', STEP_NAMES[n]);
    const status = el('span', 'rig-sec-status');
    summary.append(num, name, status);
    summary.insertAdjacentHTML('beforeend', CHEV);
    const body = el('div', 'section-body rig-sec-body');
    const root = el('div', 'rig-sec-root');
    const err = el('p', 'rig-err');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    const busy = el('div', 'rig-busy');
    busy.hidden = true;
    const bar = el('div', 'rig-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-label', `${STEP_NAMES[n]}の進み具合`);
    const barFill = el('i');
    bar.append(barFill);
    const busyText = el('span', 'rig-busy-text');
    busyText.setAttribute('aria-live', 'polite');
    const cancelBtn = el('button', 'btn btn-secondary btn-sm', '中止');
    cancelBtn.type = 'button';
    busy.append(bar, busyText, cancelBtn);
    body.append(root, err, busy);
    details.append(summary, body);
    stepsBox.append(details);
    secs[n] = { details, summary, status, root, err, busy, barFill, busyText, cancelBtn };
  }
  const draftBox = el('div');
  draftBox.hidden = true;
  host.root.append(top, draftBox, stepsBox);

  // ---- 下の表示（段ごとの帯・shell の札）----
  function setBusy(step: Step, job: BusyJob | null): void {
    jobs[step] = job;
    const s = secs[step];
    s.busy.hidden = job === null;
    s.details.toggleAttribute('aria-busy', job !== null);
    if (job) {
      s.busyText.textContent = job.text;
      const r = job.ratio === undefined ? null : Math.max(0, Math.min(1, job.ratio));
      s.barFill.style.width = r === null ? '' : `${Math.round(r * 100)}%`;
      s.barFill.classList.toggle('indeterminate', r === null);
      if (r === null) s.barFill.parentElement!.removeAttribute('aria-valuenow'); else s.barFill.parentElement!.setAttribute('aria-valuenow', String(Math.round(r * 100)));
      s.cancelBtn.hidden = !job.cancel;
      s.err.hidden = true;
    }
    const first = STEPS.map((k) => jobs[k]).find((j): j is BusyJob => j !== null);
    host.shell.setJob('rig', first ? { text: first.text, ...(first.ratio !== undefined ? { ratio: first.ratio } : {}) } : null);
  }
  for (const n of STEPS) secs[n].cancelBtn.addEventListener('click', () => jobs[n]?.cancel?.());

  function setStatus(step: Step, text: string): void {
    secs[step].status.textContent = text;
    secs[step].status.title = text;
  }
  /** 失敗の 1 行は段のいちばん下。長い段（札が 11 の ①・③）では、欄の見えている所の外に出る。 */
  function showErrorAt(step: Step, err: unknown, context?: ErrorContext): void {
    const s = secs[step];
    if (err === null || err === undefined) { s.err.hidden = true; s.err.textContent = ''; return; }
    const code = errorCodeOf(err);
    if (code === 'cancelled') { s.err.hidden = true; host.toast('中止しました'); return; }
    const msg = errorText(code, context, err instanceof RigError ? err.message : undefined);
    s.err.textContent = msg;
    s.err.hidden = false;
    if (!s.details.open) host.toast(msg, 'error');
    else if (outOfView(s.err, host.root)) host.toast(msg, 'error', 6000); // 何も起きていないように見えないよう、見える所でも言う
    if (code === 'internal' && err instanceof Error && !(err instanceof RigError)) console.error(err); // worker が返した失敗は画面に出している。想定外の例外だけ残す
  }
  const anyBusy = (): boolean => STEPS.some((k) => jobs[k] !== null);

  // ---- 確かめ・ファイル選び ----
  let dialogSeq = 0;
  function confirm(message: string, okText = 'OK', cancelText = 'やめる'): Promise<boolean> {
    return new Promise((resolve) => {
      const tid = `rig-confirm-t-${++dialogSeq}`;
      const d = document.createElement('dialog');
      d.className = 'dialog rig-confirm';
      d.setAttribute('aria-labelledby', tid);
      d.innerHTML = `<div class="dialog-head"><h2 id="${tid}">確認</h2></div><div class="dialog-body"><p></p></div><div class="dialog-foot"><button type="button" class="btn btn-ghost" data-v="no"></button><button type="button" class="btn btn-primary" data-v="yes"></button></div>`;
      d.querySelector('p')!.textContent = message;
      d.querySelector('[data-v="no"]')!.textContent = cancelText;
      d.querySelector('[data-v="yes"]')!.textContent = okText;
      let result = false;
      d.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-v]'); if (b) { result = b.dataset.v === 'yes'; d.close(); } });
      d.addEventListener('close', () => { d.remove(); resolve(result); });
      noDrop(d);
      document.body.append(d);
      d.showModal();
      d.querySelector<HTMLElement>('[data-v="no"]')?.focus();
    });
  }
  function pickFile(accept: string): Promise<File | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.hidden = true;
      let done = false;
      const finish = (f: File | null): void => { if (done) return; done = true; input.remove(); resolve(f); };
      input.addEventListener('change', () => finish(input.files?.[0] ?? null));
      input.addEventListener('cancel', () => finish(null));
      document.body.append(input);
      input.click();
    });
  }

  // ---- キャラクターの出し入れ ----
  const isDirty = (): boolean => store.character !== null && (store.canUndo || store.canRedo || resumed) && store.character !== cleanRef;
  const stepOfAction = (): Step => (store.character ? store.view.step : 1);
  /** キャラクターが居て編集していれば確かめる。進んでよければ true。 */
  async function confirmReplace(): Promise<boolean> {
    if (!store.character || !isDirty()) return true;
    return confirm(REPLACE_MESSAGE, '入れ替える', 'やめる');
  }
  let loads = 0;   // キャラクターを入れ替えた・閉じた回数（待っている間に別のキャラクターになったかを見る）
  let pngJobs = 0; // 読んでいる途中の「PNG を足す」の数
  /** rec = 取り込みの記録・filed = ファイルにある物・触っていないサンプル（控えに残さなくてよい）。 */
  function loadCharacter(c: RigCharacter, rec: IntakeRecord, filed = false): void {
    intake.begin(c, rec);
    loads++;
    for (const n of STEPS) showErrorAt(n, null);
    resumed = false;
    store.load(c);
    cleanRef = store.character;
    clean = filed ? store.settled : null;
    autosaver.touch();
    store.setView({ animId: idleIdFor(c.view, c.family), playing: true, selectedSlot: null, selectedBone: null, step: stepAfterLoad(c, rec.notes) });
  }
  /** 依頼 1 つを、進みの帯と中止つきで走らせる。失敗は段の 1 行にして null を返す。 */
  async function runJob<T>(step: Step, text: string, start: (onProgress: RigProgressFn) => RigCall<T>, context?: ErrorContext): Promise<T | null> {
    let call: RigCall<T> | null = null;
    let finished = false;
    const cancel = (): void => call?.cancel();
    setBusy(step, { text, cancel });
    try {
      call = start((done, total, label) => {
        if (finished) return;
        setBusy(step, { text: label || text, ...(total > 0 ? { ratio: done / total } : {}), cancel });
      });
      return await call.promise;
    } catch (e) {
      finished = true;
      setBusy(step, null);
      showErrorAt(step, e, context);
      return null;
    } finally {
      finished = true;
      setBusy(step, null);
    }
  }
  /** 取り込みの依頼。色ごとに分かれた PSD とみなして（assign-read.ts の flat）、どの骨にも当てなかった時は、その訳と次にする事を知らせに足す。 */
  const intakeRequest = ((req, p) => {
    const call = request(req, p);
    if (req.type !== 'build' || req.options.guess !== true || req.source.layers.some((l) => l.kind)) return call; // kind の在る絵は「パーツ」で分けた物（PSD ではない）
    return { cancel: () => call.cancel(), promise: call.promise.then(async (r) => {
      if (r.type !== 'character' || Object.keys(r.character.slots).length > 0) return r;
      const { name, width, height, loose } = r.character, layers = loose.map((a) => ({ name: a.name, path: [], image: a.image, x: a.x, y: a.y, hidden: false }));
      const read = await import('./assign-read.ts').catch(() => null); // ふだんは要らないので、この時だけ読む
      const flat = read?.readSource({ name, width, height, layers, scale: 1, skipped: 0 }, req.template, { custom: new Map(), occupied: new Set(), guess: true, shapes: false }).flat;
      if (!flat) return r;
      host.toast(IN_COLORS_TEXT, 'error', 8000); // 取り込むと次の段が開いて ① の知らせは見えないので、下にも 1 度（intake.ts の素体の知らせと同じ）
      return { ...r, notes: [IN_COLORS_TEXT, ...r.notes] };
    }) };
  }) as RigRequestFn;
  /** PSD・「パーツ」からの取り込み（素体を選ぶ・取り込み直す・絵だけ差し替える）。段より先に store を見る。 */
  const intake = createIntake({
    store, request: intakeRequest, animations, run: runJob, showError: showErrorAt, step: stepOfAction, busy: anyBusy, confirm, askTemplate,
    prefs: () => prefs, setPrefs: (patch) => ctxSetPrefs(patch), parts: () => host.getPartsSource(), load: loadCharacter, toast: (msg, kind, ms) => host.toast(msg, kind, ms),
  });
  /** say = 足した物の文の出し方（作品ファイルの中の物は、作品を開いた知らせにまとめる）。 */
  async function openAmchar(bytes: Uint8Array, say = (text: string): void => host.toast(text)): Promise<boolean> {
    const step = stepOfAction();
    const r = await runJob(step, '開いています', (p) => request<'unpacked'>({ type: 'unpack', bytes }, p), 'amchar');
    if (!r) return false;
    if (r.template && !store.templates.some((t) => t.id === r.template!.id)) store.addTemplate(r.template);
    if (r.sounds) await soundsRead(); // 今ある音が見えてから敷く
    // 自分の動きは、キャラクターを入れる前に足す（load は動きを残す・開いた直後の「元に戻す」で動きが消えないように）
    const had = new Set(store.motions.map((m) => m.id));
    const now = new Map<string, string>(); // 包みの中の id → 一覧での id
    const added = r.motions.length ? store.importMotions(r.motions, '動きを読み込む', (from, to) => now.set(from, to)) : 0;
    // 音は、足した動きに敷く。もう在る動きには、音がまだ無い時だけ（今の音を上書きしない）
    const laid = (r.sounds ?? []).flatMap((s) => { const motion = now.get(s.motion); return motion && !(had.has(motion) && guide.get(motion)) ? [{ ...s, motion }] : []; });
    guide.lay(laid);
    loadCharacter(r.character, NO_INTAKE, true);
    const voiced = laid.filter((s) => !had.has(s.motion)).length;
    if (added > 0) say(`自分の動きを ${added} 個足しました${voiced ? `（声・音つき ${voiced} 個）` : ''}`);
    else if (laid.length) say(`自分の動き ${laid.length} 個に、声・音を敷きました`);
    return true;
  }

  const actions: RigActions = {
    async openFile(file) {
      try {
        const kind = fileKind(file.name);
        if (kind !== 'psd' && kind !== 'amchar') { host.toast(UNSUPPORTED_FILE_TEXT); return; }
        if (tooLargeFile(kind, file.size)) { showErrorAt(stepOfAction(), new RigError('too_large', TOO_LARGE_FILE_TEXT), kind); return; }
        if (anyBusy()) { host.toast('処理中です'); return; }
        // キャラクターが居る所へ PSD: 描き直した絵かもしれないので、入れ替えるか、絵だけ差し替えるかを選ばせる（触っていないサンプルは、そのまま入れ替える）
        if (kind === 'psd' && store.character && !(intake.record.sample && !intake.record.edited)) {
          const how = await askReplace(isDirty());
          if (how === 'art') await intake.replaceArt(file);
          if (how !== 'new') return;
        } else if (!(await confirmReplace())) return;
        if (kind === 'psd') await intake.openPsd(file); else await openAmchar(new Uint8Array(await file.arrayBuffer()));
      } catch (e) { showErrorAt(stepOfAction(), e); }
    },
    async loadSample() {
      try {
        if (anyBusy()) { host.toast('処理中です'); return; }
        if (!(await confirmReplace())) return;
        loadCharacter(setDeform(buildMannequin(store.template), { enabled: true }), { ...NO_INTAKE, sample: true }, true);
      } catch (e) { showErrorAt(stepOfAction(), e); }
    },
    hasParts: () => host.hasParts(),
    async importFromParts() {
      try {
        if (anyBusy()) { host.toast('処理中です'); return; }
        if (!host.hasParts()) { host.toast('「パーツ」で分けた物がありません'); return; }
        if (!(await confirmReplace())) return;
        const src = await host.getPartsSource();
        if (!src || src.layers.length === 0) { host.toast('「パーツ」で分けた物がありません'); return; }
        await intake.openParts(src);
      } catch (e) { showErrorAt(stepOfAction(), e); }
    },
    workingImage: () => host.stageApi.getWorkingImage(),
    onWorkingImageChange: (cb) => host.stageApi.onWorkingImageChange(cb),
    async addImageVariant(slotId, src) {
      const step = stepOfAction();
      try {
        const c = store.character;
        if (!c) { host.toast('先に絵を入れます'); return; }
        const file = src instanceof File ? src : null;
        if (anyBusy() && (pngJobs === 0 || !file)) { host.toast('処理中です'); return; } // PNG を続けて落とすのはよい（開いている画像は、続けて押すと同じ絵が 2 枚入るので待つ）
        if (c.slots[slotId] && c.slots[slotId].variants.length >= RIG_MAX_VARIANTS) { host.toast(`1 つのスロットに足せるのは ${RIG_MAX_VARIANTS} 枚までです`, 'error'); return; }
        if (file && tooLargeFile('png', file.size)) { showErrorAt(step, new RigError('too_large', 'ファイルが大きすぎます')); return; }
        // 復号は worker で（4096 角で main thread が約 1.1 秒塞がっていた）。進みの帯と中止は runJob が出す。
        const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
        const at = loads;
        pngJobs++;
        let decoded: { image: RGBAImage } | null;
        try {
          if (bytes) decoded = await runJob(step, 'PNG を読んでいます', () => request<'image'>({ type: 'decode-png', bytes }), 'png');
          else {
            // 開いている画像は復号が要らない。大きさだけ違う同じ構図なら、位置が合うようにキャンバスの大きさにする。
            const { image } = src as RigOpenImage;
            const fit = fitToCanvas(c, image);
            decoded = fit ? await runJob(step, '大きさを合わせています', () => request<'image'>({ type: 'resize', image, ...fit }), 'png') : { image };
          }
        } finally { pngJobs--; }
        if (!decoded) return;
        const img: RGBAImage = decoded.image;
        if (tooLargeImage(img)) { showErrorAt(step, new RigError('too_large', '長辺が 4096 を超えています'), 'png'); return; }
        const now = store.character; // 待っている間の編集（続けて足した PNG など）を消さないよう、今の物に足す
        if (!now || at !== loads) { host.toast('途中でキャラクターが替わったので、反映しませんでした', 'error'); return; }
        const r = addPngVariant(now, slotId, baseName(src.name), img);
        if ('fail' in r) { if (r.fail === 'empty') showErrorAt(step, new RigError('empty', '透明'), 'png'); else host.toast('絵を足せませんでした', 'error'); return; }
        store.commit(r.character, '絵を足す');
        showErrorAt(step, null);
      } catch (e) { showErrorAt(step, e); }
    },
    pickFile,
    toast: (msg, kind, ms) => host.toast(msg, kind, ms),
  };

  // ---- 保存・閉じる ----
  /** 敷いた音を置き場から読み終わるまで待つ（途中で保存すると、音が抜ける）。置き場の返事が無い時は 5 秒で先へ進む（保存を止めない）。 */
  const soundsRead = (): Promise<void> => Promise.race([guide.ready, new Promise<void>((r) => setTimeout(r, 5000))]);
  /** .amchar に入れる、自分の動きに敷いた音。 */
  const motionSounds = (): MotionSound[] => guide.sounds(ownMotions().map((m) => m.id));
  async function saveCharacter(): Promise<void> {
    await soundsRead();
    const c = store.character;
    if (!c) return;
    if (anyBusy()) { host.toast('処理中です'); return; }
    const at = store.settled;
    const step = stepOfAction();
    const r = await runJob(step, '保存しています', (p) => request<'files'>({ type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'package' }, character: c, template: store.template, animations: [...store.motions], guides: motionSounds() }, p), 'save'); // 自分の動き（builtin でない物）は handler が .amchar に入れる
    if (!r || r.files.length === 0) return;
    const f = r.files[0];
    const name = /\.amchar$/i.test(f.name) ? f.name : amcharFileName(c.name);
    host.save(new Blob([f.data as BlobPart], { type: 'application/octet-stream' }), name);
    markFiled(c, at);
    sync();
    host.toast(`${name} を保存しました`);
    if (r.notes) host.toast(r.notes.join('。'), 'error'); // 入らなかった動きと音の数（注意の色）
  }
  /** c（履歴の at）はファイルに入った。 */
  function markFiled(c: RigCharacter, at: RigSettled): void {
    cleanRef = c; clean = at; resumed = false;
    autosaver.settle(at);
  }
  async function closeCharacter(): Promise<void> {
    if (!store.character) return;
    if (anyBusy()) { host.toast('処理中です'); return; }
    if (isDirty() && !(await confirm(CLOSE_MESSAGE, '閉じる', 'やめる'))) return;
    emptyOut();
  }
  function emptyOut(): void {
    for (const n of STEPS) showErrorAt(n, null);
    store.load(null);
    loads++;
    cleanRef = null;
    store.setView({ step: 1, animId: null, selectedSlot: null, selectedBone: null });
  }
  /** PSD に書き出して、そのまま 06 で開く（10 のキャラクターは残る）。画像を開いていれば、閉じてよいか確かめる（08 の「レイヤーとして開く」と同じ）。 */
  async function openInLayers(): Promise<void> {
    if (!store.character || anyBusy()) return;
    if (host.stageApi.getWorkingImage() && !(await confirm(TO_LAYERS_MESSAGE, '開く', 'やめる'))) return;
    const c = store.character;
    if (!c || anyBusy()) return;
    const r = await runJob(stepOfAction(), 'PSD を作っています', (p) => request<'files'>({ type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'psd' }, character: c, template: store.template, animations: [] }, p), 'export');
    const f = r?.files[0];
    if (!f) return;
    try { await host.stageApi.openPsdInLayers(f.data, f.name); }
    catch (e) { host.toast(e instanceof Error ? e.message : 'PSD をレイヤーとして開けませんでした', 'error', 6000); }
  }
  /** 今のキャラクター（自分の動きも）を .amchar にして、09 の「キャラクター」へ足す。 */
  async function sendToBatch(): Promise<void> {
    await soundsRead();
    const c = store.character;
    if (!c || anyBusy()) return;
    const from = String(loads);
    const r = await runJob(stepOfAction(), '一括へ送っています', (p) => request<'files'>({ type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'package' }, character: c, template: store.template, animations: [...store.motions], guides: motionSounds() }, p), 'save');
    if (!r?.files[0]) return;
    if (r.notes) host.toast(r.notes.join('。'), 'error', 6000);
    host.sendToBatch(new File([r.files[0].data as BlobPart], amcharFileName(c.name)), from);
  }
  async function openFromMenu(): Promise<void> {
    const f = await pickFile('.psd,.amchar');
    if (f) await actions.openFile(f);
  }
  /** 描き直した PSD を選んで、絵だけを差し替える。 */
  async function replaceArt(): Promise<void> {
    const f = await pickFile('.psd');
    if (f) await intake.replaceArt(f);
  }

  // ---- 作りかけの控え ----
  const ownMotions = (): RigAnimation[] => store.motions.filter((m) => m.builtin === false);
  /** 控えの札に出す物（段・動き・小さい絵）。中身の印ごとに 1 つ。 */
  let meta: { ref: RigSettled | null; of: Record<string, unknown> } = { ref: null, of: {} };
  async function look(): Promise<DraftLook> {
    const c = store.character;
    if (!c) return {};
    const anim = store.view.step >= 3 ? animations().find((a) => a.id === store.view.animId) : undefined;
    const { castPicture } = await import('../scene/cast-thumb.ts');
    return { stage: anim ? `「${anim.name}」の途中` : 'アニメの途中', thumb: castPicture({ character: c, template: store.template, motions: ownMotions() }, 112).toDataURL('image/png') };
  }
  const autosaver = createAutosaver({
    box: openDraftBox('assetmaker.rig'),
    delay: 3000,
    current: () => {
      const s = store.settled;
      if (!s.c || s === clean) return null;
      if (meta.ref !== s) meta = { ref: s, of: {} };
      return { ref: s, name: s.c.name, meta: Object.assign(meta.of, { step: store.view.step, animId: store.view.animId }) };
    },
    async pack(ref) {
      const { c } = ref as RigSettled;
      if (meta.ref === ref) { const m = meta.of; await look().then((l) => Object.assign(m, l), () => {}); } // 札の絵が作れなくても、控えは残す
      return c && ref === store.settled ? projectClient().packCharacter('rig', { character: c, template: store.template, motions: ownMotions() }) : null;
    },
    ready: () => !store.previewing && !anyBusy(),
    onFail: (full) => host.toast(full ? DRAFT_FULL : DRAFT_FAIL, 'error', 9000),
    onList: (list) => renderDraftRows(draftBox, list.map((info) => ({ info, open: () => { void resume(info.slot); }, discard: () => { void autosaver.discard(info.slot); } }))),
  });
  async function resume(slot: DraftSlot): Promise<void> {
    if (anyBusy()) { host.toast('処理中です'); return; }
    if (!(await confirmReplace())) return;
    const d = await autosaver.take(slot);
    if (!d) { host.toast(DRAFT_GONE, 'error', 6000); return; }
    if (!(await openAmchar(d.bytes))) { autosaver.giveUp(slot); return; }
    resumed = true; cleanRef = null; clean = null;
    autosaver.adopt(slot, store.settled);
    const m = (d.meta ?? {}) as { step?: unknown; animId?: unknown };
    store.setView({
      ...(m.step === 1 || m.step === 2 || m.step === 3 || m.step === 4 ? { step: m.step } : {}),
      ...(typeof m.animId === 'string' && animations().some((a) => a.id === m.animId) ? { animId: m.animId } : {}),
    });
    sync();
  }
  const work: PartWork = {
    dirty: isDirty,
    busy: anyBusy,
    async pack() {
      await soundsRead();
      const at = store.settled;
      if (!at.c) return null;
      const c = at.c;
      let notes: string[] = [];
      const bytes = await projectClient().packCharacter('rig', { character: c, template: store.template, motions: ownMotions(), sounds: motionSounds() }, (n) => { notes = n; });
      return { name: c.name, bytes, done: () => { markFiled(c, at); sync(); }, notes };
    },
    open: (bytes, said) => openAmchar(bytes, said),
    clear: () => { if (store.character) emptyOut(); },
  };

  // ---- 名前 ----
  function startRename(): void {
    const c = store.character;
    if (!c || !nameBtn.isConnected) return;
    const input = el('input', 'rig-name-in');
    input.type = 'text';
    input.maxLength = RIG_NAME_MAX;
    input.value = c.name;
    input.setAttribute('aria-label', 'キャラクターの名前');
    let done = false;
    const finish = (apply: boolean): void => {
      if (done) return;
      done = true;
      const v = clampName(input.value);
      input.replaceWith(nameBtn);
      const cur = store.character;
      if (apply && cur && v !== '' && v !== cur.name) store.commit(renameCharacter(cur, v), '名前を変える');
      nameBtn.focus();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    nameBtn.replaceWith(input);
    input.focus();
    input.select();
  }
  nameBtn.addEventListener('click', startRename);

  // ---- ... のメニュー ----
  function closeMenu(focusBack = false): void {
    if (menu.hidden) return;
    menu.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (focusBack) moreBtn.focus();
  }
  function openMenu(): void {
    const off = menuDisabled({ character: store.character !== null, busy: anyBusy() });
    for (const k of ['save', 'open', 'layers', 'art', 'batch', 'close'] as const) menuItems[k].disabled = off[k];
    menu.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    (menuItems.save.disabled ? menuItems.open : menuItems.save).focus();
  }
  moreBtn.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeMenu(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = Object.values(menuItems).filter((b) => !b.disabled);
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    e.preventDefault();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !topRight.contains(e.target as Node)) closeMenu(); });
  menu.addEventListener('focusout', (e) => { if (!menu.hidden && !topRight.contains(e.relatedTarget as Node | null) && e.relatedTarget !== null) closeMenu(); });
  menuItems.save.addEventListener('click', () => { closeMenu(true); void saveCharacter(); });
  menuItems.open.addEventListener('click', () => { closeMenu(); void openFromMenu(); });
  menuItems.layers.addEventListener('click', () => { closeMenu(true); void openInLayers(); });
  menuItems.art.addEventListener('click', () => { closeMenu(true); void replaceArt(); });
  menuItems.batch.addEventListener('click', () => { closeMenu(true); void sendToBatch(); });
  menuItems.close.addEventListener('click', () => { closeMenu(true); void closeCharacter(); });
  // 溜めた矢印の回転（600 ms 保留）は、戻す・やり直すの前に 1 手として積む
  undoBtn.addEventListener('click', () => { if (stage.dropDrag()) return; stage.flushPending(); store.undo(); });
  redoBtn.addEventListener('click', () => { if (stage.dropDrag()) return; stage.flushPending(); store.redo(); });

  // ---- 段の開け閉め ----
  for (const n of STEPS) {
    secs[n].summary.addEventListener('click', (e) => {
      e.preventDefault(); // details の開け閉めは store.view.step から決める（一度に開くのは 1 つ）
      if (secs[n].summary.getAttribute('aria-disabled') === 'true') return;
      store.setView({ step: n });
    });
  }

  // ---- store → 枠 ----
  function sync(): void {
    const c = store.character;
    nameBtn.textContent = c ? c.name : NO_CHARACTER;
    nameBtn.disabled = !c;
    nameBtn.classList.toggle('empty', !c);
    nameBtn.dataset.tip = c ? '名前を変える' : '';
    if (!c) nameBtn.removeAttribute('data-tip');
    undoBtn.disabled = !store.canUndo;
    redoBtn.disabled = !store.canRedo;
    const ut = undoTip(store.undoLabel);
    undoBtn.dataset.tip = ut;
    undoBtn.setAttribute('aria-label', ut);
    redoBtn.dataset.tip = redoTip();
    redoBtn.setAttribute('aria-label', redoTip());
    for (const n of STEPS) {
      const s = secs[n];
      const locked = n > 1 && !c;
      s.summary.setAttribute('aria-disabled', locked ? 'true' : 'false');
      if (locked) s.summary.dataset.tip = '先に絵を入れます'; else delete s.summary.dataset.tip;
      s.details.open = store.view.step === n && !locked;
      s.summary.setAttribute('aria-expanded', String(s.details.open));
    }
    host.shell.setBadge('rig', c ? '●' : null);
    if (!c && store.view.step !== 1) store.setView({ step: 1 });
    if (!c) closeMenu();
  }
  store.subscribe((what) => { sync(); host.changed?.(); if (what === 'character' || what === 'motions') autosaver.touch(); });
  void autosaver.init();

  // ---- 取り込みの設定 ----
  const ctxPrefs = (): RigImportPrefs => ({ ...prefs });
  const ctxSetPrefs = (patch: Partial<ImportPrefs>): void => {
    prefs = cleanPrefs({ ...prefs, ...patch });
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 保存できなくても動く */ }
  };

  // ---- 動きに敷く音・選んでいるキー ----
  // 開いた時に、もう無い動きの音は捨てる。ただし次の 2 つは捨てない（ほかの窓も開いている時に捨てないのは、guide-store.ts の中でする）:
  // 読み込みを待つ間に消した動き（元に戻せるように）・前回の控えが残っている時（動きの一覧を保存できていなくても、続きを開くと同じ動きが戻る）
  let born: ReadonlySet<string> | null = new Set(store.motions.map((m) => m.id));
  const guide = createGuideStore({
    exists: (id) => (born?.has(id) ?? false) || store.motions.some((m) => m.id === id),
    hold: autosaver.init().then(() => autosaver.drafts.length > 0, () => true),
    current: () => store.view.animId,
    onDrop: (ids) => {
      const names = store.motions.filter((m) => ids.includes(m.id)).map((m) => `「${m.name}」`);
      if (names.length) setTimeout(() => host.toast(`${names.slice(0, 3).join('')}${names.length > 3 ? `ほか ${names.length - 3} 個` : ''}の声を、いっぱいになったので消しました。要る声は WAV で保存してください`, 'error', 9000)); // 「音を敷きました」の後に出す
    },
    onFail: () => host.toast('動きに敷いた音をブラウザに保存できませんでした。画面を閉じると消えるので、WAV で保存してください', 'error', 9000),
  });
  void guide.ready.then(() => { born = null; });
  const keys = createKeySelection();
  // キーは今の動きの物。動きを替えた・スタジオを出た時は空にする（段より先に見る）
  let keysAt = { animId: store.view.animId, studio: store.view.studio };
  store.subscribe(() => {
    const { animId, studio } = store.view;
    const drop = animId !== keysAt.animId || (keysAt.studio && !studio);
    keysAt = { animId, studio };
    if (drop) keys.set([]);
  });

  // ---- 段 ----
  const mounts: Record<Step, RigSectionMount> = { 1: (ctx) => mountSetup(ctx, intake), 2: mountBones, 3: mountMotion, 4: mountExport };
  const sections: RigSection[] = [];
  // 段はステージより先にできるので、時刻・演じる元は後からつなぐ
  let stageTime = (): number => 0;
  let staged: RigStage | null = null;
  let liveSource: RigLiveSource | null = null;
  const timeSubs = new Set<(t: number) => void>();
  for (const n of STEPS) {
    const ctx: RigSectionCtx = {
      ...actions,
      root: secs[n].root,
      store,
      animations,
      // ④ の「キャラクター」も .amchar。上の保存と同じに、敷いた音を入れる
      request: ((req, p) => request(req.type === 'export' && req.job.kind === 'package' ? { ...req, guides: motionSounds() } : req, p)) as RigRequestFn,
      save: (blob, name) => host.save(blob, name),
      png,
      setBusy: (job) => setBusy(n, job),
      setStatus: (text) => setStatus(n, text),
      showError: (err, context) => showErrorAt(n, err, context),
      confirm,
      prefs: ctxPrefs,
      setPrefs: ctxSetPrefs,
      lastNotes: () => [...intake.record.notes],
      time: () => stageTime(),
      onTime: (cb) => { timeSubs.add(cb); return () => { timeSubs.delete(cb); }; },
      seek: (t) => staged?.seek(t),
      guide,
      keys,
      setLive: (source) => { liveSource = source; staged?.setLive(source); },
      mirrorTo: (canvas, bg) => staged?.mirrorTo(canvas, bg) ?? (() => {}),
    };
    sections.push(mounts[n](ctx));
  }

  // ---- ステージ ----
  const stage = createRigStage({ root: host.stage, store, animations, actions, guide });
  stageTime = () => stage.time();
  staged = stage;
  if (liveSource) stage.setLive(liveSource);
  stage.onTime((t) => { for (const cb of timeSubs) cb(t); });
  const timeline = mountTimeline({ root: stage.timelineHost, store, stage, animations, actions, save: (blob, name) => host.save(blob, name), guide, keys });

  // スタジオの間だけ、自分の動き（animId）が要る。③ を離れたとき・動きが消えたとき（元に戻す・消す）は終わる。
  const leaveStudioIfLost = (): void => {
    const v = store.view;
    if (!v.studio) return;
    if (v.step !== 3 || !store.character || !store.motions.some((m) => m.id === v.animId)) store.setView({ studio: false });
  };
  store.subscribe(() => leaveStudioIfLost());
  store.subscribe((what) => { if (what === 'character') intake.fitMotion(); });

  // 自分の動きをブラウザに保存できなかった（false → true に変わった時だけ・1 回）
  let saveFailedSeen = store.motionsSaveFailed;
  store.subscribe((what) => {
    if (what !== 'motions') return;
    const now = store.motionsSaveFailed;
    if (now && !saveFailedSeen) host.toast('自分の動きをブラウザに保存できませんでした。.ammotion か .amchar に書き出してください', 'error');
    saveFailedSeen = now;
  });

  // ---- ドロップ（右の欄。ステージは自分で受ける）・キー ----
  async function takeDropped(file: File): Promise<void> {
    const kind = fileKind(file.name);
    if (kind === 'png') {
      const slot = store.view.selectedSlot;
      if (slot && store.character) await actions.addImageVariant(slot, file);
      else host.toast('スロットを選んでから入れます');
      return;
    }
    await actions.openFile(file);
  }
  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  host.root.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); } });
  host.root.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const f = e.dataTransfer?.files?.[0];
    if (f) void takeDropped(f);
  });

  document.addEventListener('keydown', (e) => {
    if (!active || e.defaultPrevented) return; // ステージが先に受けた物は二重に効かせない
    const file = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey ? e.key.toLowerCase() : '';
    if (file === 's' || file === 'o') {
      e.preventDefault();
      if (e.repeat || document.querySelector('dialog[open]')) return;
      const at = document.activeElement;
      if (at instanceof HTMLInputElement || typingIn(at)) (at as HTMLElement).blur(); // 打ちかけの名前や数・動かしかけのつまみを決めてから
      stage.flushPending();
      if (anyBusy()) host.toast('処理中です');
      else if (file === 'o') void openFromMenu();
      else if (store.character) void saveCharacter();
      else host.toast('保存するキャラクターがいません');
      return;
    }
    if ((typingIn(e.target) && !(e.target instanceof HTMLSelectElement)) || document.querySelector('dialog[open]')) return; // 一覧は字を打つ所ではないので、選んだ直後も効く（動画と同じ）
    const h = historyKey(e);
    if (!h) return;
    e.preventDefault();
    if (stage.dropDrag()) return;
    stage.flushPending();
    if (h === 'undo') store.undo(); else store.redo();
  });

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void autosaver.flush(); });
  window.addEventListener('beforeunload', (e) => { if (isDirty() && !autosaver.covered()) e.preventDefault(); }); // 控えに入っていれば、続きから開けるので聞かない

  sync();

  const debug: RigDebug | null = new URLSearchParams(location.search).get('e2e') === '1'
    ? Object.assign({ store, stage, animations, request, actions, png }, { guide, keys, mountGraph })
    : null;

  return {
    setActive(on) {
      active = on;
      stage.setActive(on);
      if (!on) closeMenu();
    },
    importFromParts: () => actions.importFromParts(),
    openFile: (file) => actions.openFile(file),
    isBusy: anyBusy,
    getCurrent: () => (store.character ? { character: store.character, template: store.template, motions: store.motions.filter((m) => motionFits(m, store.character!.view, store.character!.family)), showing: animations().filter((a) => a.id === store.view.animId).map((a) => ({ motionId: a.id, guide: guide.get(a.id) }))[0] ?? null } : null),
    resume,
    openFace() {
      if (!store.character) return false;
      store.setView({ step: 3 });
      requestAnimationFrame(() => {
        const f = secs[3].root.querySelector<HTMLElement>('.rf-field');
        f?.scrollIntoView({ block: 'start' });
        f?.querySelector<HTMLElement>('.rf-chip')?.focus({ preventScroll: true });
      });
      return true;
    },
    openExport() { if (!store.character) return false; store.setView({ step: 4 }); return true; },
    sendToBatch,
    moving: () => store.character !== null && store.view.step >= 3 && !store.view.studio, // ポーズを付けている間は、絵を広く見せる
    look,
    work,
    dispose() { timeline.dispose(); autosaver.dispose(); guide.dispose(); },
    debug,
  };
}
