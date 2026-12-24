// PSD と「パーツ」からの取り込みの流れ: 読む → 素体を選んで組む → 入れる。取り込み直し・絵だけの差し替えも（仕様 docs/assetmaker/pro-ui-spec.md §9）。
// 枠（panel.ts）が 1 つ作り、自分の「開く」と ① の札（ui-setup.ts）につなぐ。計算は worker・画面を触らない判断は intake-model.ts・窓は ui-intake.ts（渡してもらう）。
// 画面を触らないので、Node で流れごと試験する（tests/pro-intake.test.ts）。
import { setDeform } from './deform/plan.ts';
import { ART_NONE, NO_INTAKE, artIsSource, artLeft, partsMark, templateNotice } from './intake-model.ts';
import type { IntakeRecord, IntakeSource } from './intake-model.ts';
import { PAPER_FIT, PAPER_MOVED, PAPER_OFF, TOO_LARGE_FILE_TEXT, UNSUPPORTED_ART_TEXT, baseName, buildOptions, fileKind, idleIdFor, psdOptions, tooLargeFile } from './panel-model.ts';
import type { ErrorContext, ImportPrefs } from './panel-model.ts';
import { RigError } from './types.ts';
import type { BuildOptions, RigCharacter, RigSource, RigStore, RigTemplate, RigViewState, TemplatePick } from './types.ts';
import type { askTemplate } from './ui-intake.ts';
import type { RigActions, RigCall, RigProgressFn, RigRequestFn, RigSectionCtx } from './ui-types.ts';

type Step = RigViewState['step'];
const MOVED = '途中で変わったので、反映しませんでした';

export interface IntakeDeps extends Pick<RigActions, 'toast'>, Pick<RigSectionCtx, 'confirm' | 'animations'> {
  store: RigStore;
  request: RigRequestFn;
  /** 依頼 1 つを、段の進みの帯と「中止」つきで走らせる。失敗は段の 1 行にして null。 */
  run<T>(step: Step, text: string, start: (onProgress: RigProgressFn) => RigCall<T>, context?: ErrorContext): Promise<T | null>;
  showError(step: Step, err: unknown, context?: ErrorContext): void;
  /** 進みと失敗を出す段。 */
  step(): Step;
  busy(): boolean;
  prefs(): ImportPrefs;
  setPrefs(patch: Partial<ImportPrefs>): void;
  /** 今「パーツ」で分けてある物（無ければ null）。 */
  parts(): Promise<RigSource | null>;
  /** 素体を選び直す窓。 */
  askTemplate: typeof askTemplate;
  /** キャラクターを入れ替えて、次の段を開く（履歴は空になる）。 */
  load(c: RigCharacter, rec: IntakeRecord): void;
}

export interface Intake {
  /** 今のキャラクターの、直前の取り込みの記録。 */
  readonly record: IntakeRecord;
  /** 素体を、絵に合わせて選ぶか（覚える）。 */
  readonly auto: boolean;
  setAuto(on: boolean): void;
  /** これから store へ入れるキャラクターに、記録を付ける（load・commit の前に呼ぶ）。 */
  begin(c: RigCharacter, rec: IntakeRecord): void;
  openPsd(file: File): Promise<void>;
  openParts(source: RigSource): Promise<void>;
  /** 描き直した PSD で、絵だけを差し替える（1 手）。 */
  replaceArt(file: File): Promise<void>;
  /** 素体を選び直して、同じ元から組み立て直す（1 手）。元が無ければ何もしない。 */
  retake(): Promise<void>;
  /** 向きか骨格の違うキャラクターになった時（取り込み直しと、その取り消し）、今の動きが使えなければ「待機」にする。段とステージより後に呼ぶ。 */
  fitMotion(): void;
}

export function createIntake(deps: IntakeDeps): Intake {
  const { store } = deps;
  const records = new WeakMap<RigCharacter, IntakeRecord>();
  let cur: IntakeRecord = NO_INTAKE;
  const begin = (c: RigCharacter, rec: IntakeRecord): void => { records.set(c, rec); };
  // 履歴の 1 手ごとに記録を持つ（元に戻すと、その時の知らせと元に戻る）。記録の無いキャラクターは、前の物を手で直した物
  store.subscribe((what) => {
    if (what !== 'character') return;
    const c = store.character, known = c && records.get(c);
    cur = !c ? NO_INTAKE : known ?? (store.canUndo || store.canRedo || store.previewing ? { ...cur, edited: true } : NO_INTAKE);
    if (c && !known) begin(c, cur);
  });

  async function readPsd(file: File, step: Step): Promise<RigSource | null> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await deps.run(step, 'PSD を読んでいます', (p) => deps.request<'source'>({ type: 'psd', bytes, name: baseName(file.name) }, p), 'psd');
    return r?.source ?? null;
  }
  const build = (step: Step, source: RigSource, src: IntakeSource, template: RigTemplate, pick?: TemplatePick) =>
    deps.run(step, 'キャラクターを作っています', (p) => deps.request<'character'>({ type: 'build', source, template, options: optionsFor(src), ...(pick ? { pick } : {}) }, p), src.kind === 'psd' ? 'psd-build' : undefined);
  const optionsFor = (src: IntakeSource): BuildOptions => (src.kind === 'psd' ? psdOptions : buildOptions)(deps.prefs());

  async function take(source: RigSource, src: IntakeSource, step: Step): Promise<void> {
    const asked = store.template, mode = deps.prefs().autoTemplate ? 'auto' : 'hint';
    const r = await build(step, source, src, asked, { templates: [...store.templates], mode });
    if (!r) return;
    const rec: IntakeRecord = { ...NO_INTAKE, src, notes: r.notes, ranks: r.ranks ?? [], mode, asked: asked.id };
    deps.load(setDeform(r.character, { enabled: true }), rec);
    // 取り込むと次の段が開いて ① は見えないので、素体の知らせは 1 度だけ下にも出す
    const text = templateNotice(rec, r.character.templateId, store.templates);
    if (text) deps.toast(mode === 'auto' ? text : `${text}。「素体」の段から取り込み直せます`, 'info', 5000);
  }

  /** 取り込みの元を、もう一度読む。読めなければ、段の 1 行に理由と次にすることを出して null。 */
  async function again(src: IntakeSource, step: Step): Promise<RigSource | null> {
    const gone = (text: string): null => { deps.showError(step, new RigError('bad_file', text), 'template'); return null; };
    if (src.kind === 'psd') {
      try { return await readPsd(src.file, step); } // 開いた後に動かした・上書きしたファイルは、もう読めない
      catch { return gone(`「${src.file.name}」を読めませんでした。ファイルが動いたか、書き換わっています。「PSD を開く…」から開き直してください`); }
    }
    const source = await deps.parts();
    if (!source || source.layers.length === 0) return gone('「パーツ」で分けた物が、もうありません。もう一度分けてから「分けたパーツから」で取り込んでください');
    return partsMark(source) === src.of ? source : gone('「パーツ」の絵が、取り込んだ時と替わっています。今の絵で作るには「分けたパーツから」を押してください');
  }

  return {
    get record() { return cur; },
    get auto() { return deps.prefs().autoTemplate; },
    setAuto(on) { deps.setPrefs({ autoTemplate: on }); },
    begin,

    async openPsd(file) {
      const step = deps.step(), source = await readPsd(file, step);
      if (source) await take(source, { kind: 'psd', file }, step);
    },
    openParts: (source) => take(source, { kind: 'parts', of: partsMark(source) }, deps.step()),

    async replaceArt(file) {
      const step = deps.step();
      try {
        if (fileKind(file.name) !== 'psd') { deps.toast(UNSUPPORTED_ART_TEXT); return; }
        if (tooLargeFile('psd', file.size)) { deps.showError(step, new RigError('too_large', TOO_LARGE_FILE_TEXT), 'psd'); return; }
        if (deps.busy()) { deps.toast('処理中です'); return; }
        deps.showError(step, null);
        const source = await readPsd(file, step), c = store.character;
        if (!source || !c) return;
        const r = await deps.run(step, '絵を差し替えています', (p) => deps.request<'character'>({ type: 'replace-art', source, character: c, template: store.template }, p));
        if (!r) return;
        if (store.character !== c) { deps.toast(MOVED, 'error'); return; }
        const [head, ...rest] = r.notes;
        if (head === ART_NONE) { deps.toast(`${head}。取り込んだ時と同じレイヤーの名前の PSD を選んでください`, 'error', 7000); return; }
        const same = artIsSource(cur.src, file, r.notes);
        begin(r.character, { ...cur, src: same ? { kind: 'psd', file } : cur.src, notes: r.notes, mode: null, edited: cur.edited || !same || artLeft(r.notes), sample: false });
        store.commit(r.character, '絵を差し替える');
        // 紙の大きさが違う時は、絵がずれているかもしれないので、枚数より先に言う
        const paper = rest.find((n) => n === PAPER_FIT || n === PAPER_MOVED || n === PAPER_OFF), said = paper ? `${paper}。${head}` : head, more = rest.length > (paper ? 1 : 0);
        const line = more ? `${said}。ほかの知らせは「素体」の段にあります` : said;
        // 長い知らせは 375 で 4〜5 行になる。「1 / 枚」「「素体」 / の段」と折れないようにする
        deps.toast(paper ? line.replace(/(\d) /g, '$1\u00a0').replace('」の', '」\u2060の') : line, 'info', paper ? 9000 : more ? 6000 : undefined);
      } catch (e) { deps.showError(step, e); }
    },

    async retake() {
      const c = store.character, { src, ranks, edited } = cur, step = deps.step();
      if (!c || !src) return;
      try {
        if (deps.busy()) { deps.toast('処理中です'); return; }
        const id = await deps.askTemplate({ ranks, templates: store.templates, now: store.template.id }), t = store.templates.find((x) => x.id === id);
        if (!t || (edited && !(await deps.confirm(`「${t.name}」で取り込み直しますか。直した所は消えます（元に戻せます）`, '取り込み直す')))) return;
        deps.showError(step, null);
        const source = await again(src, step);
        const r = source && await build(step, source, src, t);
        if (!r) return;
        if (store.character !== c) { deps.toast(MOVED, 'error'); return; }
        const next = setDeform(r.character, { enabled: true });
        begin(next, { ...NO_INTAKE, src, notes: r.notes, ranks, asked: t.id });
        store.commit(next, 'ほかの素体で取り込み直す');
        store.setView({ selectedSlot: null, selectedBone: null });
        deps.toast(`素体を「${t.name}」にして、取り込み直しました`);
      } catch (e) { deps.showError(step, e); }
    },

    fitMotion() {
      const c = store.character, { animId } = store.view;
      if (!c || animId === null || (!store.canUndo && !store.canRedo) || deps.animations().some((a) => a.id === animId)) return;
      store.setView({ animId: idleIdFor(c.view, c.family) });
    },
  };
}
