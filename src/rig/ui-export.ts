// ④ 書き出し（仕様 p9-ui-spec.md §7・口は src/rig/ui-types.ts）。
// 設定は画面の中だけで持ち、RigExportJob に直して worker へ渡す（見積もり = measure・書き出し = export）。
import './rig-motion.css';
import { RIG_FPS_CHOICES } from './types.ts';
import type { RigExportMeasure } from './types.ts';
import type { RigCall, RigSection, RigSectionCtx } from './ui-types.ts';
import { fieldEl, h, rangeEl, segEl, switchEl } from './ui-motion-dom.ts';
import { ownMotionSig } from './ui-motion-model.ts';
import {
  buildJob, defaultAnimIds, eventsNote, EXPORT_UI_DEFAULT, exportReason, gifFpsNote, jobSig, KIND_META, kindMeta, measureChunks, mimeOf, SCALE_CHOICES, scaleText, savedText,
  soundIds, soundNote, soundsFor, syncAnimIds, TOO_BIG_TEXT, isGameUi, usesAnims, usesFps, usesSound,
} from './ui-export-model.ts';
import type { ExportUi, SkinMode, UiKind } from './ui-export-model.ts';
import { aimSwitches } from './ui-switch.ts';
import type { RigReply } from './types.ts';

type FilesReply = Extract<RigReply, { type: 'files' }>;
type MeasureReply = Extract<RigReply, { type: 'measure' }>;
const MEASURE_DELAY = 300;

export function mountExport(ctx: RigSectionCtx): RigSection {
  const store = ctx.store;
  const root = ctx.root;
  root.replaceChildren();
  const wrap = h('div', 'rm-root re-root');
  root.append(wrap);
  const ui: ExportUi = { ...EXPORT_UI_DEFAULT, animIds: [], skinPick: [] };
  let running = false;
  let measure: RigExportMeasure | null = null;
  let measureState: 'none' | 'wait' | 'ok' | 'fail' = 'none';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let mcall: RigCall<MeasureReply> | null = null;
  let lastSig = '';
  let lastKind: UiKind | null = null;
  let lastChar: unknown = null;
  let lastTemplate: unknown = null;
  let alive = true;

  // ---- 1. 種類 ----
  const kinds = h('div', 'presets rs-modes re-kinds');
  kinds.setAttribute('role', 'radiogroup');
  kinds.setAttribute('aria-label', '種類');
  for (const k of KIND_META) {
    const b = h('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.dataset.kind = k.kind;
    b.append(h('span', 'rs-mode-name', k.name));
    b.addEventListener('click', () => { ui.kind = k.kind; changed(); });
    kinds.append(b);
  }
  const desc = h('p', 're-desc');

  // ---- 2. 設定（シート・連番・GIF・APNG）----
  const animBody = h('div', 're-set');

  const animList = h('div', 're-list re-list-anim');
  const animAll = h('button', 'btn btn-ghost btn-sm re-mini', '全部');
  const animNow = h('button', 'btn btn-ghost btn-sm re-mini', '今の物だけ');
  animAll.type = 'button'; animNow.type = 'button';
  animAll.addEventListener('click', () => { ui.animTouched = true; ui.animIds = ctx.animations().map((a) => a.id); changed(); });
  animNow.addEventListener('click', () => { ui.animTouched = false; ui.animIds = defaultAnimIds(store.view.animId, ctx.animations()); changed(); });
  const animField = fieldEl('アニメーション', animList);
  const allSw = switchEl('替えの絵を全部入れる', (on) => { ui.allVariants = on; changed(); }, 'ゲームの中で着せ替えられるように、全部のバリエーションとスキンを入れます。切ると、下で選んだ見た目だけを入れます');
  const animBtns = h('span', 're-head-btns');
  animBtns.append(animAll, animNow);
  animField.head.append(animBtns);
  const eventsLine = h('p', 'rm-note re-events');
  animField.el.append(eventsLine);

  const skinSeg = segEl('スキン', [{ v: 'current', t: '今の見た目' }, { v: 'pick', t: '選ぶ' }, { v: 'all', t: '全部' }], (v) => { ui.skinMode = v as SkinMode; changed(); });
  const skinList = h('div', 're-list re-list-skin');
  const skinBox = h('div', 're-skinbox');
  skinBox.append(skinSeg.el, skinList);
  const skinField = fieldEl('スキン', skinBox);

  const fpsSeg = segEl('コマ数', RIG_FPS_CHOICES.map((n) => ({ v: String(n), t: String(n) })), (v) => { ui.fps = Number(v); changed(); });
  const fpsField = fieldEl('コマ数', fpsSeg.el);
  fpsField.head.append(h('span', 're-unit', 'コマ／秒'));
  const fpsLine = h('p', 'rm-note re-fps-note');
  fpsField.el.append(fpsLine);
  const scaleSeg = segEl('大きさ', SCALE_CHOICES.map((s) => ({ v: String(s), t: scaleText(s) })), (v) => { ui.scale = Number(v); changed(); });
  const scaleField = fieldEl('大きさ', scaleSeg.el);

  // 動きに敷いた音（動画だけ）
  const soundSw = switchEl('音を入れる', (on) => { ui.sound = on; changed(); });
  const soundLine = h('p', 'rm-note');
  const soundBox = h('div', 're-sound');
  soundBox.append(soundSw.el, soundLine);

  const details = h('details', 'section rm-details');
  const dSum = h('summary');
  dSum.append(h('span', undefined, '細かい設定'));
  dSum.insertAdjacentHTML('beforeend', '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>');
  const dBody = h('div', 'section-body re-dbody');
  details.append(dSum, dBody);
  const padRange = rangeEl('余白', 0, 16, 1, (v) => `${v} px`, (v) => { ui.padding = v; changed(); });
  const trimSw = switchEl('余白を詰める（ゲーム用）', (on) => { ui.trim = on; changed(); }, 'コマごとに透明な縁を切って詰めます。JSON に元の位置が入ります');
  const bgSeg = segEl('背景', [{ v: 'clear', t: '透明' }, { v: 'color', t: '色' }], (v) => { ui.bgMode = v as 'clear' | 'color'; changed(); });
  const bgColor = h('input', 're-color');
  bgColor.type = 'color';
  bgColor.setAttribute('aria-label', '背景の色');
  bgColor.addEventListener('input', () => { ui.bgColor = bgColor.value; ui.bgMode = 'color'; changed(); });
  const bgRow = h('div', 're-bgrow');
  bgRow.append(bgSeg.el, bgColor);
  const bgField = fieldEl('背景', bgRow);
  const flipSw = switchEl('左右を反転', (on) => { ui.flipX = on; changed(); });
  const autoSw = switchEl('自動の動きを入れる', (on) => { ui.autoOn = on; changed(); }, '③ で決めた強さのまま入れます。切ると、呼吸・まばたき・揺れを入れません');
  const layoutSeg = segEl('並べ方', [{ v: 'per-anim', t: 'アニメーションごと' }, { v: 'all-in-one', t: '全部を 1 枚' }], (v) => { ui.sheetLayout = v as 'per-anim' | 'all-in-one'; changed(); });
  const layoutField = fieldEl('並べ方', layoutSeg.el);
  const namesSeg = segEl('名前の型', [{ v: 'plain', t: '名前_0001' }, { v: 'toonz', t: 'OpenToonz（名前.0001）' }], (v) => { ui.frameNames = v as 'plain' | 'toonz'; changed(); });
  const namesField = fieldEl('名前の型', namesSeg.el, 'OpenToonz・Tahoma2D は「名前.0001.png」の並びを 1 つの連番として読み込みます');
  dBody.append(padRange.el, trimSw.el, bgField.el, flipSw.el, autoSw.el, layoutField.el, namesField.el);

  const measureLine = h('p', 're-measure');
  measureLine.setAttribute('aria-live', 'polite');
  /** 直前の書き出しの注意（音を入れられなかった・背景を塗った・入らなかった動きの数 など）。次に何か変えるまで残す。画面の下の知らせに出すと、1 つしか出ないので「保存しました」を消し、失敗したように見える。 */
  const notesBox = h('div', 're-notes');
  notesBox.setAttribute('role', 'status');
  const showNotes = (notes: readonly string[]): void => { notesBox.replaceChildren(...notes.map((n) => h('p', 'rm-note', n))); notesBox.hidden = notes.length === 0; };
  animBody.append(animField.el, allSw.el, skinField.el, fpsField.el, scaleField.el, soundBox, details, measureLine);
  aimSwitches(animBody);

  // ---- 3. 下端 ----
  const dock = h('div', 'rs-dock re-dock');
  const go = h('button', 'btn btn-primary btn-block rs-go', '書き出す');
  go.type = 'button';
  dock.append(notesBox, go); // 押したボタンのすぐ上（設定の続きに置くと、下に隠れて見えない）
  showNotes([]);

  const empty = h('p', 'rm-note rm-empty', '絵を入れると使えます');
  const body = h('div', 'rm-body');
  body.append(fieldEl('種類', kinds).el, desc, animBody);
  wrap.append(empty, body, dock);

  // ---- 状態 → 画面 ----
  const guideOf = (id: string) => ctx.guide?.get(id) ?? null;
  const line = (el: HTMLElement, text: string): void => { el.textContent = text; el.hidden = !text; };
  const currentJob = () => {
    const c = store.character;
    return buildJob(ui, (c?.skins ?? []).map((s) => s.id), store.view.auto, ctx.animations());
  };

  function renderLists(): void {
    const c = store.character;
    const anims = ctx.animations();
    // アニメーション
    const sig = anims.map((a) => a.id).join('|');
    if (animList.dataset.sig !== sig) {
      animList.dataset.sig = sig;
      shownAnims = '';
      animList.replaceChildren(...anims.map((a) => checkRow(a.id, a.name, (on) => {
        ui.animTouched = true;
        const set = new Set(ui.animIds);
        if (on) set.add(a.id); else set.delete(a.id);
        ui.animIds = anims.filter((x) => set.has(x.id)).map((x) => x.id);
        changed();
      })));
    }
    // スキン
    const skins = c?.skins ?? [];
    skinField.el.hidden = skins.length === 0 || (isGameUi(ui.kind) && ui.allVariants);
    const ssig = skins.map((s) => `${s.id}:${s.name}`).join('|');
    if (skinList.dataset.sig !== ssig) {
      skinList.dataset.sig = ssig;
      skinList.replaceChildren(...skins.map((s) => checkRow(s.id, s.name, (on) => {
        const set = new Set(ui.skinPick);
        if (on) set.add(s.id); else set.delete(s.id);
        ui.skinPick = skins.filter((x) => set.has(x.id)).map((x) => x.id);
        changed();
      })));
    }
    for (const i of animList.querySelectorAll<HTMLInputElement>('input')) i.checked = ui.animIds.includes(i.dataset.id ?? '');
    for (const i of skinList.querySelectorAll<HTMLInputElement>('input')) i.checked = ui.skinPick.includes(i.dataset.id ?? '');
    skinList.hidden = ui.skinMode !== 'pick';
  }

  /** 直前に見せた「選ばれている動き」。 */
  let shownAnims = '';
  /** 選ばれている動きを、一覧の見えている所へ出す（自分の動きは一覧の終わりに在るので、何が書き出されるのか分からない）。自分で選んでいる間は動かさない。 */
  function showPicked(): void {
    const key = ui.animIds.join('|');
    if (store.view.step !== 4 || ui.animTouched || key === shownAnims) return;
    requestAnimationFrame(() => { // 段が開くのを待つ
      const row = animList.querySelector('input:checked')?.closest('label');
      if (!alive || !row || !animList.clientHeight) return;
      shownAnims = key;
      const a = animList.getBoundingClientRect(), b = row.getBoundingClientRect();
      if (b.top < a.top || b.bottom > a.bottom) animList.scrollTop += (b.top + b.bottom - a.top - a.bottom) / 2;
    });
  }

  function paintMeasure(reason: string | null): void {
    measureLine.dataset.state = measureState;
    measureLine.classList.toggle('re-warn', !!reason && (measure?.tooBig ?? false));
    measureLine.replaceChildren();
    if (reason && reason !== TOO_BIG_TEXT) { measureLine.textContent = reason; measureLine.classList.add('re-warn'); return; }
    if (measure?.tooBig) { measureLine.textContent = TOO_BIG_TEXT; measureLine.classList.add('re-warn'); return; }
    measureLine.classList.remove('re-warn');
    if (measureState === 'fail') { measureLine.textContent = '見積もれませんでした'; return; }
    if (!measure) { measureLine.textContent = measureState === 'wait' ? '見積もっています…' : ''; return; }
    measureChunks(measure, ui.kind === 'sheet' && ui.trim).forEach((t, i) => {
      if (i) measureLine.append('・');
      measureLine.append(h('span', 're-chunk', t));
    });
  }

  function paint(): void {
    const c = store.character;
    body.hidden = !c;
    dock.hidden = !c;
    empty.hidden = !!c;
    ctx.setStatus(c ? kindMeta(ui.kind).status : '');
    if (!c) return;
    const anims = ctx.animations();
    ui.animIds = ui.animTouched ? syncAnimIds(ui.animIds, anims) : defaultAnimIds(store.view.animId, anims);
    const anim = usesAnims(ui.kind);
    for (const b of kinds.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-checked', String(b.dataset.kind === ui.kind));
    desc.textContent = kindMeta(ui.kind).desc;
    animBody.hidden = !anim;
    const game = isGameUi(ui.kind), fps = usesFps(ui.kind);
    layoutField.el.hidden = ui.kind !== 'sheet';
    allSw.el.hidden = !game;
    allSw.set(ui.allVariants);
    fpsField.el.hidden = !fps;
    padRange.el.hidden = !fps;
    bgField.el.hidden = game;
    flipSw.el.hidden = game;
    namesField.el.hidden = ui.kind !== 'frames';
    skinSeg.set(ui.skinMode);
    fpsSeg.set(String(ui.fps));
    scaleSeg.set(String(ui.scale));
    padRange.set(ui.padding);
    bgSeg.set(ui.bgMode);
    bgColor.value = ui.bgColor;
    flipSw.set(ui.flipX);
    autoSw.set(ui.autoOn);
    layoutSeg.set(ui.sheetLayout);
    namesSeg.set(ui.frameNames);
    trimSw.el.hidden = ui.kind !== 'sheet';
    trimSw.set(ui.trim);
    renderLists();
    showPicked();
    const job = currentJob();
    const withSound = soundIds(job.animIds, guideOf).length;
    soundBox.hidden = !usesSound(ui.kind) || withSound === 0;
    soundSw.set(ui.sound);
    line(soundLine, ui.sound ? soundNote(job.animIds.length, withSound) : '');
    line(fpsLine, gifFpsNote(ui));
    line(eventsLine, eventsNote(ui.kind, job.animIds, anims));
    const reason = exportReason(ui, job, c.skins.length, measure);
    paintMeasure(anim ? reason : null);
    go.disabled = !!reason || running;
    go.textContent = running ? '書き出し中…' : '書き出す';
    if (reason && !running) go.dataset.tip = reason; else delete go.dataset.tip;
  }

  /** 設定やキャラクターが変わった → 見積もりを 300 ms 後に取り直す。 */
  function refresh(force = false): void {
    paint();
    const c = store.character;
    if (!c || !usesAnims(ui.kind)) { cancelMeasure(); measure = null; measureState = 'none'; lastSig = ''; paintMeasure(null); return; }
    const sig = `${jobSig(currentJob())}#${ownMotionSig(ctx.animations())}`;
    if (!force && sig === lastSig && c === lastChar && store.template === lastTemplate) return;
    lastSig = sig; lastChar = c; lastTemplate = store.template;
    if (lastKind !== ui.kind) measure = null; // 種類が変わったら、前の種類の数字は出さない
    lastKind = ui.kind;
    cancelMeasure();
    const job = currentJob();
    if (job.animIds.length === 0) { measure = null; measureState = 'none'; paint(); return; }
    measureState = 'wait';
    paintMeasure(null);
    timer = setTimeout(() => { timer = null; void runMeasure(); }, MEASURE_DELAY);
  }
  function cancelMeasure(): void {
    if (timer) { clearTimeout(timer); timer = null; }
    if (mcall) { const m = mcall; mcall = null; m.cancel(); m.promise.catch(() => { /* 中止 */ }); }
  }
  async function runMeasure(): Promise<void> {
    const c = store.character;
    if (!c || !alive) return;
    const job = currentJob();
    const call = ctx.request<'measure'>({ type: 'measure', job, character: c, template: store.template, animations: ctx.animations() });
    mcall = call;
    try {
      const r = await call.promise;
      if (mcall !== call || !alive) return;
      measure = r.measure;
      measureState = 'ok';
    } catch {
      if (mcall !== call || !alive) return;
      measure = null;
      measureState = 'fail';
    }
    mcall = null;
    paint();
  }
  function changed(): void { showNotes([]); refresh(); }

  // ---- 書き出す ----
  async function run(): Promise<void> {
    const c = store.character;
    if (!c || running) return;
    const job = currentJob();
    if (exportReason(ui, job, c.skins.length, measure)) return;
    running = true;
    showNotes([]);
    ctx.showError(null);
    paint();
    let call: RigCall<FilesReply> | null = null;
    const show = (text: string, ratio?: number): void => ctx.setBusy({ text, ratio, cancel: () => call?.cancel() });
    show('書き出しています', 0);
    try {
      const sounds = soundsFor(job, ui.sound, guideOf);
      call = ctx.request<'files'>({ type: 'export', job, character: c, template: store.template, animations: ctx.animations(), ...(sounds.length ? { sounds } : {}) },
        (d, t, label) => show(label || '書き出しています', t > 0 ? d / t : undefined));
      const { files, notes = [] } = await call.promise;
      for (const f of files) ctx.save(new Blob([f.data as BlobPart], { type: mimeOf(f.name) }), f.name);
      showNotes(notes);
      if (files.length) ctx.toast(savedText(files[0].name));
    } catch (e) {
      ctx.showError(e, 'export');
    } finally {
      running = false;
      ctx.setBusy(null);
      if (alive) paint();
    }
  }
  go.addEventListener('click', () => { void run(); });

  refresh(true);
  const off = store.subscribe((what) => { if (what === 'view') { if (!store.character) return; } refresh(); });
  const offGuide = ctx.guide?.subscribe(() => { if (usesSound(ui.kind)) paint(); });

  return {
    dispose() {
      alive = false;
      off();
      offGuide?.();
      cancelMeasure();
      root.replaceChildren();
    },
  };
}

function checkRow(id: string, label: string, change: (on: boolean) => void): HTMLElement {
  const l = h('label', 're-check');
  const i = h('input');
  i.type = 'checkbox';
  i.dataset.id = id;
  i.addEventListener('change', () => change(i.checked));
  const t = h('span', 're-check-text', label);
  t.title = label;
  l.append(i, t);
  return l;
}

export type { UiKind };
