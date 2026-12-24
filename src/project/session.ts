// 作品（01〜08 の絵とパーツ + 10 アニメ + 11 動画）の保存・開く・自動の控え。画面との受け渡しは host（src/main.ts の [P12]）が持つ。
// 自動の控えは、01〜08 はここ・10 と 11 はそれぞれの画面が、自分の分だけを書く。
import type { Shell, WorkspaceId } from '../shell/workspaces.ts';
import { WORKSPACE_IDS } from '../shell/workspaces.ts';
import { createAutosaver } from './autosaver.ts';
import type { ProjectClient } from './client.ts';
import { askDialog } from './dialog.ts';
import { DRAFT_FAIL, DRAFT_FULL, DRAFT_GONE, renderDraftCards } from './draft-rows.ts';
import type { DraftLook, DraftRow } from './draft-rows.ts';
import { openDraftBox } from './drafts.ts';
import type { DraftInfo, DraftSlot } from './drafts.ts';
import type { WorkPart } from './part.ts';
import { WORK_MAX, WorkError } from './work.ts';
import type { Work } from './work.ts';

/** 10 アニメ・11 動画の口に、作品の側でまとめて言う知らせを足した物。 */
export interface PartWork extends WorkPart {
  /** notes = 大きすぎて入らなかった物の知らせ（「保存しました」の後に、まとめて言う）。 */
  pack(): Promise<{ name: string; bytes: Uint8Array; done(): void; notes?: readonly string[] } | null>;
  /** said = 開いて足した物の文を受ける（渡した時は、画面の側では出さない）。 */
  open(bytes: Uint8Array, said?: (text: string) => void): Promise<boolean>;
}
interface PartScreen { resume(slot: DraftSlot): Promise<void>; readonly work: PartWork; }
export interface SessionHost {
  shell: Shell;
  client: ProjectClient;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 01〜08 の今の中身。画像を開いていなければ source が null。途中で変わったら null。 */
  capture(): Promise<Work | null>;
  /** 01〜08 に、消えると困る編集があるか（画像を開いただけなら false）。 */
  worth(): boolean;
  /** 01〜08 で開いている絵の名前（拡張子なし）。 */
  name(): string;
  /** 加工の実行中など、今は控えを書かない方がよい。 */
  busy(): boolean;
  /** 01〜08 を置き換える（source が null なら画像を閉じる）。戻らなかった物の文を返す。 */
  apply(w: Work): Promise<string[]>;
  /** 置き換えが終わった（待たせていたベクター化を始める）。 */
  loaded(): void;
  rig(): PartScreen | null;
  loadRig(): Promise<PartScreen | null>;
  scene(): PartScreen | null;
  loadScene(): Promise<PartScreen | null>;
  /** 控えの札に出す、小さい絵とどこまで進んだか（控えを書くときに 1 回だけ呼ぶ）。 */
  look(w: Work): DraftLook;
  /** 「続きから」の札の置き場所（最初の画面）。 */
  rows: HTMLElement;
}
export interface Session {
  /** 01〜08 の中身が変わった。 */
  touch(): void;
  /** 01〜08 で別の画像を開く直前。今の控えは「前回の続き」に残す。 */
  leave(): void;
  save(): Promise<void>;
  openFile(file: File): Promise<void>;
  /** 作品ファイルを読み込んでいる最中（画面はまだ動かさない）。 */
  readonly loading: boolean;
  /** 10・11 の控えの一覧を読み直す（最初の画面に戻ったとき）。 */
  refresh(): void;
  readonly debug: unknown;
}

/** 開いた後に見せる画面。最初の画面で保存した絵は、復元から始める。 */
const screenOf = (w: Work): WorkspaceId => {
  const s = (WORKSPACE_IDS as readonly string[]).includes(w.screen) ? (w.screen as WorkspaceId) : 'import';
  return s === 'import' && w.source ? 'restore' : s;
};
const stem = (s: string): string => s.replace(/\.[^.]+$/, '');
export function workFileName(name: string): string {
  const s = Array.from(name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()).slice(0, 60).join('').replace(/[. ]+$/, '');
  return `${s || '作品'}.amproj`;
}

export function createSession(h: SessionHost): Session {
  let rev: object = {};
  /** ファイルにある中身の印。 */
  let filed: object | null = null;
  /** 開いた・保存した作品ファイルの名前。 */
  let title = '';
  let loading = false;
  let working = false;
  /** 控えから開いたまま、まだファイルに保存していない（直した PSD は開き直すと「直していない PSD」に見えるので、別に覚える）。 */
  let resumed = false;
  const unsaved = (): boolean => (h.worth() || resumed) && rev !== filed;

  // ---- 控え（01〜08） ----
  let others: DraftRow[] = [];
  let look: { ref: object; meta: DraftLook } = { ref: rev, meta: {} };
  const saver = createAutosaver({
    box: openDraftBox('assetmaker.work'),
    delay: 4000,
    current: () => {
      if (!unsaved()) return null;
      if (look.ref !== rev) look = { ref: rev, meta: {} };
      return { ref: rev, name: h.name(), meta: look.meta };
    },
    async pack(ref) {
      const w = await h.capture();
      if (w?.source && look.ref === ref) Object.assign(look.meta, h.look(w)); // 札の絵は、書くときに 1 回だけ作る
      return w?.source && ref === rev ? h.client.packWork('work', w) : null;
    },
    ready: () => !loading && !working && !h.busy(),
    onFail: (full) => h.toast(full ? DRAFT_FULL : DRAFT_FAIL, 'error', 9000),
    onList: () => renderRows(),
  });
  function renderRows(): void {
    const mine: DraftRow[] = saver.drafts.map((info) => ({ info, open: () => { void resume(info.slot); }, discard: () => { void saver.discard(info.slot); } }));
    renderDraftCards(h.rows, [...mine, ...others].sort((a, b) => b.info.at - a.info.at));
  }
  async function readOthers(): Promise<void> {
    const row = (where: string, screen: WorkspaceId, load: () => Promise<PartScreen | null>) => (info: DraftInfo): DraftRow => ({ info, where, open: () => { h.shell.set(screen); void load().then((p) => p?.resume(info.slot)); } });
    const [rig, scene] = await Promise.all([openDraftBox('assetmaker.rig').list(), openDraftBox('assetmaker.scene').list()]);
    others = [...rig.map(row('アニメ', 'rig', h.loadRig)), ...scene.map(row('動画', 'scene', h.loadScene))];
    renderRows();
  }
  async function resume(slot: DraftSlot): Promise<void> {
    if (working) { h.toast('処理中です'); return; }
    if (unsaved() && !(await askDialog('今の絵を閉じて、前回の続きを開きますか。保存していない変更は消えます', '開く'))) return;
    const d = await saver.take(slot);
    if (!d) { h.toast(DRAFT_GONE, 'error', 6000); return; }
    await busyWith('前回の続きを開いています', async (progress) => {
      const { work, notes } = await h.client.unpackWork(d.bytes, progress).catch((e: unknown) => { saver.giveUp(slot); throw e; });
      const lost = await load(work);
      title = ''; filed = null; resumed = work.source !== null;
      saver.adopt(slot, rev);
      const to = screenOf(work);
      if (work.source && to !== 'rig' && to !== 'scene') h.shell.set(to);
      h.loaded();
      say('前回の続きを開きました', [...notes, ...lost]);
    });
  }

  // ---- 保存と開く ----
  function say(text: string, notes: readonly string[]): void {
    if (notes.length) h.toast(`${text}。${notes.slice(0, 3).join('。')}`, 'error', 8000); else h.toast(text);
  }
  async function busyWith(text: string, f: (progress: (done: number, total: number) => void) => Promise<void>): Promise<void> {
    if (working) { h.toast('処理中です'); return; }
    working = true;
    h.shell.setJob('import', { text });
    try { await f((d, t) => h.shell.setJob('import', { text, ratio: t ? d / t : undefined })); } catch (e) {
      if (!(e instanceof WorkError)) console.error(e);
      h.toast(e instanceof Error && e.message ? e.message : '途中で失敗しました', 'error', 8000);
    } finally { working = false; h.shell.setJob('import', null); }
  }
  async function load(work: Work): Promise<string[]> {
    loading = true;
    try { return await h.apply(work); } finally {
      loading = false;
      rev = {};
    }
  }
  async function save(): Promise<void> {
    await busyWith('作品を保存', async (progress) => {
      const at = rev;
      const w = await h.capture();
      if (!w) throw new WorkError('internal', '保存している間に絵が変わりました。もう一度保存してください');
      const rig = await h.rig()?.work.pack(); const scene = await h.scene()?.work.pack();
      if (!w.source && !rig && !scene) { h.toast('保存する物がありません'); return; }
      const name = title || (w.source ? stem(w.source.name) : '') || rig?.name || scene?.name || '作品';
      const bytes = await h.client.packWork('work', { ...w, name, rig: rig?.bytes ?? null, scene: scene?.bytes ?? null }, progress);
      const file = workFileName(name);
      h.save(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), file);
      if (at === rev) { filed = at; resumed = false; saver.settle(at); }
      rig?.done(); scene?.done();
      const inside = [w.source && '絵', w.parts && 'パーツ', rig && 'アニメ', scene && '動画'].filter(Boolean).join('・');
      h.toast(`${file} を保存しました（${inside}）`, 'info', 5000);
      const left = [...new Set([...(rig?.notes ?? []), ...(scene?.notes ?? [])])];
      if (left.length) setTimeout(() => h.toast(left.join('。'), 'error', 6000)); // 「保存しました」の次に出す
    });
  }
  async function openFile(file: File): Promise<void> {
    if (working) { h.toast('処理中です'); return; }
    if (h.rig()?.work.busy() || h.scene()?.work.busy()) { h.toast('書き出しが終わるか、中止してから開いてください', 'error', 6000); return; } // 片方だけが替わらないように、何も替えない
    if (file.size > WORK_MAX) { h.toast('ファイルが大きすぎます', 'error'); return; }
    if ((unsaved() || h.rig()?.work.dirty() || h.scene()?.work.dirty()) && !(await askDialog('今の作業を閉じて、作品を開きますか。保存していない変更は消えます', '開く'))) return;
    await busyWith('作品を開いています', async (progress) => {
      const { work, notes } = await h.client.unpackWork(new Uint8Array(await file.arrayBuffer()), progress); // 読めなければ、今の作業はそのまま
      const lost = await load(work);
      title = stem(file.name); filed = rev; resumed = false;
      saver.settle();
      let said = '';
      const put = async (label: string, bytes: Uint8Array | null, now: PartScreen | null, get: () => Promise<PartScreen | null>): Promise<void> => {
        if (!bytes) { now?.work.clear(); return; }
        const p = await get();
        if (!p || !(await p.work.open(bytes, (text) => { said = text; }))) lost.push(`${label} を開けませんでした`);
      };
      await put('アニメ', work.rig, h.rig(), h.loadRig);
      await put('動画', work.scene, h.scene(), h.loadScene);
      const to = screenOf(work);
      h.shell.set(work.source || to === 'rig' || to === 'scene' ? to : work.rig ? 'rig' : 'scene');
      h.loaded();
      const text = `${file.name} を開きました${said && `。${said}`}`;
      if (said && !notes.length && !lost.length) h.toast(text, 'info', 5000); else say(text, [...notes, ...lost]);
    });
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void saver.flush(); });
  window.addEventListener('beforeunload', (e) => { if (unsaved() && !saver.covered()) e.preventDefault(); }); // 控えに入っていれば、続きから開けるので聞かない
  void saver.init();
  void readOthers();

  return {
    touch() { rev = {}; if (!loading) { saver.touch(); } },
    leave() { if (loading) return; title = ''; filed = null; resumed = false; saver.leave(); },
    save, openFile,
    get loading() { return loading; },
    refresh() { void readOthers(); },
    debug: { saver, get unsaved() { return unsaved(); }, get title() { return title; } },
  };
}
