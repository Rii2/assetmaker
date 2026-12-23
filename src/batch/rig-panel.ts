// 09 一括の「キャラクター」（.amchar・PSD をまとめて、ゲーム用などに書き出す）。形は「画像」（panel.ts）に合わせる。
import { makeHelp } from '../help.ts';
import type { Shell } from '../shell/workspaces.ts';
import { BUILTIN_TEMPLATES } from '../rig/templates.ts';
import { psdOptions, readPrefs } from '../rig/panel-model.ts';
import { RIG_FPS_CHOICES } from '../rig/types.ts';
import { usesFps } from '../rig/ui-export-model.ts';
import type { UiKind } from '../rig/ui-export-model.ts';
import { canWriteFolder, filesFromDataTransfer, filesFromList, pickReadFolder, pickWriteFolder } from './fs.ts';
import type { DirHandleLike, PickedList } from './fs.ts';
import { cleanPath, formatBytes, uniquePath } from './files.ts';
import { formatLogLine, logToText } from './log.ts';
import { confirmDialog, field, segment, toggle } from './panel.ts';
import { createRigPort } from './rig-port.ts';
import { runRigBatch } from './rig-runner.ts';
import type { RigStop } from './rig-runner.ts';
import { createUnitFolder, createUnitZip } from './rig-sink.ts';
import type { UnitSink } from './rig-sink.ts';
import {
  addCharacters, addedText, batchBuild, kindName, MOTION_NAMES, parseRigSettings, planUnits, RIG_BATCH_KINDS, RIG_BATCH_MAX, RIG_BATCH_PREFS_KEY, RIG_UNIT_TITLE, rigDisabledReason, rigSummaryText, summarizeUnits, summaryCsv, unitSettings, waitingUnit,
} from './rig-model.ts';
import type { RigBatchSettings, RigUnit, RigUnitState } from './rig-model.ts';
import type { BatchItem, LogLine } from './types.ts';
import { etaText, hasUnsavedZip, nb, tabBadgeText, zipFileName } from './ui-model.ts';
import type { DestKind } from './ui-model.ts';
import './rig-batch.css';

export interface RigBatchHost {
  root: HTMLElement;
  stage: HTMLElement;
  shell: Shell;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
  /** 走り終わった（中止・失敗も）。 */
  onIdle?(): void;
}
/** 10 から送られたキャラクター。from = 10 で開いているキャラクターの印（同じ印なら、直して送り直した物）。 */
export interface SentCharacter { file: File; from: string }
export interface RigBatchPanel {
  setActive(on: boolean): void;
  isRunning(): boolean;
  /** 「ZIP で保存」と同じ。まだ出ていなければ false。 */
  exportNow(): boolean;
  /** 10 から送られたキャラクターを足す。送り直した物は入れ替え、名前が同じ別の物は「名前 (2)」にする。 */
  add(list: readonly SentCharacter[]): void;
}

const LOG_KEEP = 2000, LOG_SHOW = 300;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';

export function createRigBatchPanel(host: RigBatchHost): RigBatchPanel {
  const { root, stage } = host;
  const load = (): string | null => { try { return localStorage.getItem(RIG_BATCH_PREFS_KEY); } catch { return null; } };
  let settings: RigBatchSettings = parseRigSettings(load(), BUILTIN_TEMPLATES);
  let dest: DestKind = canWriteFolder() ? 'folder' : 'zip';
  let folder: DirHandleLike | null = null;
  let items: BatchItem[] = [];
  let units: RigUnit[] = [];
  let states = new Map<string, RigUnitState>();
  const live = new Map<string, { ratio: number; text: string }>();
  let logs: LogLine[] = [];
  let sink: (UnitSink & { finish?: ReturnType<typeof createUnitZip>['finish'] }) | null = null;
  let zipSaved = false;
  let ran = false;
  let runMs = 0;
  /** 走らせたときの設定（変えたら「残りを続ける」は出さない）。 */
  let ranSig = '';
  let stopped: RigStop = null;
  let running: { ac: AbortController; at: number; todo: number; finished: number; cancelling: boolean } | null = null;
  let starting = false;
  let active = false;
  let seq = 0;

  const toast = (m: string, kind: 'info' | 'error' = 'info', ms?: number): void => host.toast(nb(m), kind, ms);
  /** PSD の取り込みの設定は 10 の ① と同じ物を使う。その時の値を設定に写す（途中で 10 を触っても混ざらない・済みの印にも入る）。 */
  const withBuild = (): RigBatchSettings => ({ ...settings, build: batchBuild(psdOptions(readPrefs(localStorage))) });
  const sent = new Map<string, string>(); // 一覧の id → 10 の印
  const sigOf = (s: RigBatchSettings = withBuild()): string => s.kinds.map((k) => unitSettings(s, k, true)).join('\n') + dest + (folder?.name ?? '');

  // ---- 中央 ----
  stage.innerHTML = `
  <div class="bt-root rb-root" data-rb="root">
    <div class="bt-empty" data-rb="empty">
      <div class="bt-drop" data-rb="drop" role="group" aria-label="キャラクターを落とす場所">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-upload" /></svg>
        <p>キャラクターをここへ落とす</p>
      </div>
      <div class="bt-pick">
        <button type="button" class="btn btn-secondary" data-rba="files">ファイルを選ぶ…</button>
        <button type="button" class="btn btn-secondary" data-rba="folder-in">フォルダを選ぶ…</button>
      </div>
      <p class="bt-limit">.amchar・PSD・${RIG_BATCH_MAX} 体まで</p>
    </div>
    <div class="bt-main" data-rb="main" hidden>
      <div class="bt-head">
        <span class="bt-count" data-rb="count" aria-live="polite"></span>
        <span class="bt-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-rba="files">ファイルを足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-rba="folder-in">フォルダを足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-rba="clear">すべて外す</button>
        </span>
      </div>
      <div class="bt-scroll">
        <table class="bt-table rb-table">
          <caption class="bt-sr">一括にかけるキャラクター</caption>
          <colgroup><col class="k-name"><col class="k-size"><col class="rk-kinds"><col class="k-x"></colgroup>
          <thead><tr><th scope="col">名前</th><th scope="col" class="c-size">大きさ</th><th scope="col">種類ごとの状態</th><th scope="col"><span class="bt-sr">外す</span></th></tr></thead>
          <tbody data-rb="rows"></tbody>
        </table>
      </div>
      <details class="bt-log" data-rb="log">
        <summary><span>記録</span><span class="bt-log-n" data-rb="log-n"></span>${CHEV}</summary>
        <ol class="bt-log-list" data-rb="log-list" tabindex="0" aria-label="記録（新しい順）"></ol>
      </details>
      <div class="bt-foot" data-rb="foot" hidden>
        <div class="bt-run" data-rb="foot-run" hidden>
          <div class="bt-gbar" role="progressbar" aria-label="一括の進み具合" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-rb="gbar"><i></i></div>
          <span class="bt-run-text" data-rb="run-text"></span>
          <span class="bt-eta" data-rb="eta"></span>
          <button type="button" class="btn btn-secondary btn-sm" data-rba="cancel">中止</button>
        </div>
        <div class="bt-done" data-rb="foot-done" hidden>
          <span class="bt-sum" data-rb="sum" role="status" aria-live="polite"></span>
          <span class="bt-done-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-rba="rest" hidden>残りを続ける</button>
            <button type="button" class="btn btn-primary btn-sm" data-rba="zip" hidden>ZIP で保存</button>
            <button type="button" class="btn btn-ghost btn-sm" data-rba="csv">まとめを保存（CSV）</button>
            <button type="button" class="btn btn-ghost btn-sm" data-rba="save-log">記録を保存</button>
          </span>
        </div>
      </div>
    </div>
    <div class="bt-over" data-rb="over" hidden><div>ここへ落とす</div></div>
    <input type="file" hidden multiple accept=".amchar,.psd" data-rb="in-files" />
    <input type="file" hidden webkitdirectory data-rb="in-dir" />
  </div>`;
  const q = <T extends HTMLElement = HTMLElement>(k: string): T => stage.querySelector<T>(`[data-rb="${k}"]`)!;
  const act = (k: string): HTMLButtonElement => stage.querySelector<HTMLButtonElement>(`[data-rba="${k}"]`)!;
  const S = {
    root: q('root'), empty: q('empty'), drop: q('drop'), main: q('main'), count: q('count'), rows: q('rows'), log: q<HTMLDetailsElement>('log'), logN: q('log-n'), logList: q('log-list'),
    foot: q('foot'), footRun: q('foot-run'), footDone: q('foot-done'), gbar: q('gbar'), runText: q('run-text'), eta: q('eta'), sum: q('sum'), over: q('over'),
    inFiles: q<HTMLInputElement>('in-files'), inDir: q<HTMLInputElement>('in-dir'), rest: act('rest'), zip: act('zip'), cancel: act('cancel'),
  };

  // ---- 右 ----
  root.innerHTML = `
  <div class="bt-side rb-side">
    <fieldset class="bt-lock" data-rbs="lock">
      <section class="bt-sec" aria-label="書き出す種類"><div class="bt-sec-title" data-rbs="t-kinds">書き出す種類</div><div class="rb-checks" data-rbs="kinds"></div></section>
      <section class="bt-sec" aria-label="動き">
        <div class="bt-sec-title rb-head"><span>動き</span><span class="rb-mini"><button type="button" class="btn btn-ghost btn-sm" data-rba="m-all">全部</button><button type="button" class="btn btn-ghost btn-sm" data-rba="m-none">なし</button></span></div>
        <div class="rb-chips" data-rbs="motions" role="group" aria-label="入れる動き"></div>
        <div data-rbs="own"></div>
      </section>
      <section class="bt-sec" aria-label="見た目" data-rbs="look"></section>
      <section class="bt-sec" aria-label="保存先" data-rbs="dest"></section>
    </fieldset>
    <div class="rs-dock bt-dock"><button type="button" class="btn btn-primary btn-block rs-go" data-rba="go" data-rbs="go"></button></div>
  </div>`;
  const r = <T extends HTMLElement = HTMLElement>(k: string): T => root.querySelector<T>(`[data-rbs="${k}"]`)!;
  const R = { lock: r<HTMLFieldSetElement>('lock'), go: r<HTMLButtonElement>('go') };
  r('t-kinds').append(makeHelp('キャラクター 1 体につき、選んだ種類の数だけ書き出します。スキンと動きは、それぞれの中に全部入ります', '書き出す種類の説明', 'rb-h-kinds'));

  function edit(p: Partial<RigBatchSettings>): void {
    if (running) return;
    settings = { ...settings, ...p };
    try { localStorage.setItem(RIG_BATCH_PREFS_KEY, JSON.stringify(settings)); } catch { /* 覚えないだけ */ }
    replan();
    sync();
  }
  const kindBoxes = RIG_BATCH_KINDS.map((k) => {
    const t = toggle(kindName(k), (on) => edit({ kinds: RIG_BATCH_KINDS.filter((x) => (x === k ? on : settings.kinds.includes(x))) }));
    t.el.dataset.kind = k;
    r('kinds').append(t.el);
    return { k, t };
  });
  const chips = MOTION_NAMES.map((n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rb-chip';
    b.textContent = n;
    b.addEventListener('click', () => {
      const cur = new Set(settings.motions ?? MOTION_NAMES);
      if (cur.has(n)) cur.delete(n); else cur.add(n);
      edit({ motions: cur.size === MOTION_NAMES.length ? null : MOTION_NAMES.filter((x) => cur.has(x)) });
    });
    r('motions').append(b);
    return { n, b };
  });
  const own = toggle('自分の動きも入れる', (on) => edit({ ownMotions: on }));
  r('own').append(own.el);
  const skins = segment('スキン', [{ v: 'all', t: '全部' }, { v: 'current', t: '今の見た目だけ' }], (v) => edit({ skins: v as RigBatchSettings['skins'] }));
  const scale = segment('大きさ', [0.25, 0.5, 1, 2].map((n) => ({ v: String(n), t: `${n * 100}%` })), (v) => edit({ scale: Number(v) }));
  const fps = segment('コマ数', RIG_FPS_CHOICES.map((n) => ({ v: String(n), t: String(n) })), (v) => edit({ fps: Number(v) }));
  const fpsField = field('コマ数（1 秒）', fps.el);
  const auto = toggle('自動の動き（呼吸・まばたき・揺れ）', (on) => edit({ auto: on }));
  const tplSel = document.createElement('select');
  tplSel.className = 'rb-select';
  tplSel.setAttribute('aria-label', 'PSD の素体');
  for (const t of BUILTIN_TEMPLATES) tplSel.append(new Option(t.name, t.id));
  tplSel.addEventListener('change', () => edit({ templateId: tplSel.value }));
  const tplField = field('PSD の素体', tplSel, 'PSD は、選んだ素体で組んでから書き出します。関節などの取り込みの設定は「アニメ」の ① と同じです。.amchar は保存したときの素体のままです');
  r('look').append(field('スキン', skins.el), field('大きさ', scale.el), fpsField, auto.el, tplField);
  const destSeg = segment('保存先', [{ v: 'folder', t: 'フォルダ' }, { v: 'zip', t: 'ZIP' }], (v) => { if (v !== dest) void changeDest(() => { dest = v as DestKind; }); });
  const folderRow = document.createElement('div');
  folderRow.className = 'bt-folder';
  folderRow.innerHTML = '<button type="button" class="btn btn-secondary btn-sm" data-rba="pick-folder">保存先を選ぶ…</button><span class="bt-folder-name"></span>';
  const folderName = folderRow.querySelector<HTMLElement>('.bt-folder-name')!;
  const destField = field('保存先', destSeg.el, 'フォルダに保存すると、途中で閉じても、次に同じフォルダを選べば済んだ分を飛ばして続きから書き出します。前からあるファイルは上書きしません。ZIP は 500 MB までです');
  destField.append(folderRow);
  r('dest').append(destField);

  // ---- 状態 ----
  /** 一覧か種類が変わったら、仕事を組み直す（種類を外して戻しても、済んだ状態は残す）。 */
  function replan(): void { units = planUnits(items, settings); }
  /** 一覧から外す。まだ保存していない ZIP に入っている分も外す（まとめの表と食い違わないように）。 */
  function drop(ids: ReadonlySet<string>): void {
    items = items.filter((it) => !ids.has(it.id));
    for (const [id, s] of states) if (ids.has(id.slice(0, id.indexOf('/')))) { if (s.status === 'done') sink?.drop?.(s.dir); states.delete(id); }
    for (const id of ids) sent.delete(id);
  }
  async function okToDiscard(message: string, ok: string): Promise<boolean> {
    if (!hasUnsavedZip({ sinkDest: sink?.kind ?? null, count: sink?.count ?? 0, saved: zipSaved })) return true;
    return (await confirmDialog(message, ok, 'やめる')) && !running;
  }
  function forget(): void { states = new Map(); live.clear(); sink = null; ran = false; runMs = 0; stopped = null; }
  async function changeDest(apply: () => void): Promise<void> {
    if (running || !(await okToDiscard('まだ保存していない結果があります。保存先を変えると、結果は消えます', '変える'))) { sync(); return; }
    apply();
    forget();
    sync();
  }
  function addSent(list: readonly SentCharacter[]): void {
    if (running) return;
    const words: string[] = [];
    for (const { file, from } of list) {
      const old = [...sent].find(([, f]) => f === from)?.[0];
      if (old) drop(new Set([old]));
      const used = new Set(items.map((i) => i.path.toLowerCase()));
      const path = uniquePath(used, cleanPath(file.name));
      const id = `c${++seq}`;
      items = addCharacters(items, [{ path, name: path, bytes: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) }], () => id).items;
      if (!items.some((i) => i.id === id)) { words.push(`${RIG_BATCH_MAX} 体を超えるので、${path} は足しませんでした`); continue; }
      sent.set(id, from);
      words.push(old ? `${path} を入れ替えました` : `${path} を足しました`);
    }
    replan();
    if (words.length) toast(words.join('。'));
    sync();
  }
  function addPicked(files: PickedList): void {
    if (running || files.length === 0) return;
    const a = addCharacters(items, files, () => `c${++seq}`);
    items = a.items;
    replan();
    const t = addedText({ ...a, truncated: files.truncated });
    if (t) toast(t, a.added ? 'info' : 'error', 4500);
    sync();
  }

  // ---- 表示 ----
  const rowOf = (it: BatchItem): HTMLTableRowElement => {
    const tr = document.createElement('tr');
    tr.className = 'bt-row rb-row';
    tr.dataset.id = it.id;
    tr.innerHTML = `<td class="c-name" title="${esc(it.path)}"><span class="bt-name"><bdi>${esc(it.path)}</bdi></span></td><td class="c-size">${esc(formatBytes(it.bytes))}</td><td class="rc-kinds"><div class="rb-units"></div><div class="rb-note"></div></td><td class="c-x"><button type="button" class="bt-x" aria-label="${esc(it.path)} を外す" title="外す">×</button></td>`;
    return tr;
  };
  const rows = new Map<string, HTMLTableRowElement>();
  function paintRows(): void {
    const keep = new Set(items.map((i) => i.id));
    for (const [id, tr] of rows) if (!keep.has(id)) { tr.remove(); rows.delete(id); }
    for (const it of items) if (!rows.has(it.id)) { const tr = rowOf(it); rows.set(it.id, tr); S.rows.append(tr); }
    const by = new Map<string, RigUnit[]>();
    for (const u of units) by.set(u.item.id, [...(by.get(u.item.id) ?? []), u]);
    for (const it of items) paintRow(it.id, by.get(it.id) ?? []);
  }
  function paintRow(id: string, list: readonly RigUnit[]): void {
    const tr = rows.get(id);
    if (!tr) return;
    const chipsHtml = list.map((u) => {
      const s = states.get(u.id) ?? waitingUnit(u);
      const lv = live.get(u.id);
      const text = s.status === 'running' ? `${Math.round((lv?.ratio ?? 0) * 100)}%` : RIG_UNIT_TITLE[s.status];
      const tip = s.message || (s.status === 'done' ? `${s.files} ファイル・${formatBytes(s.bytes)}` : s.status === 'running' ? lv?.text ?? '' : '');
      return `<span class="bt-badge rb-unit bt-st-${s.status === 'kept' ? 'done' : s.status}" data-kind="${u.kind}" data-status="${s.status}" title="${esc(tip)}">${esc(kindName(u.kind))}<b>${esc(text)}</b></span>`;
    }).join('');
    const box = tr.querySelector<HTMLElement>('.rb-units')!;
    if (box.dataset.sig !== chipsHtml) { box.dataset.sig = chipsHtml; box.innerHTML = chipsHtml; }
    // 失敗と気づきは、理由を文で出す（同じ理由は 1 回だけ）
    const bad = list.map((u) => states.get(u.id)).filter((s): s is RigUnitState => !!s && s.status === 'failed').map((s) => s.message);
    const info = list.map((u) => states.get(u.id)).filter((s): s is RigUnitState => !!s && s.status === 'done' && s.message !== '').map((s) => s.message);
    const note = tr.querySelector<HTMLElement>('.rb-note')!;
    note.textContent = nb([...new Set(bad.length ? bad : info)].join('。'));
    note.classList.toggle('is-bad', bad.length > 0);
    tr.querySelector<HTMLButtonElement>('.bt-x')!.disabled = running !== null;
  }
  const finished = (): number => units.filter((u) => { const s = states.get(u.id)?.status; return s !== undefined && s !== 'waiting' && s !== 'running'; }).length;
  function syncFoot(): void {
    S.foot.hidden = !running && !ran;
    S.footRun.hidden = !running;
    S.footDone.hidden = running !== null || !ran;
    if (running) {
      const cur = units.find((u) => states.get(u.id)?.status === 'running');
      const lv = cur ? live.get(cur.id) : undefined;
      const f = units.length ? Math.min(1, (finished() + (lv?.ratio ?? 0) * 0.95) / units.length) : 0;
      S.gbar.setAttribute('aria-valuenow', String(Math.round(f * 100)));
      (S.gbar.firstElementChild as HTMLElement).style.width = `${(f * 100).toFixed(1)}%`;
      S.runText.textContent = nb(running.cancelling ? '中止しています…' : `${Math.min(units.length, finished() + 1)} / ${units.length}・${cur ? `${cur.item.name}・${kindName(cur.kind)}` : ''}${lv?.text ? `・${lv.text}` : ''}`);
      S.eta.textContent = nb(etaText(Date.now() - running.at, running.finished, running.todo));
      S.cancel.disabled = running.cancelling;
      return;
    }
    if (!ran) return;
    const sum = summarizeUnits(units, states, runMs);
    S.sum.textContent = nb(`${stopped === 'zip' ? 'ZIP がいっぱいです。保存先をフォルダにしてください。' : stopped === 'write' ? '保存先に書き込めません。' : ''}${rigSummaryText(sum)}`);
    S.rest.hidden = !(sum.failed + sum.cancelled + sum.waiting > 0 && stopped !== 'zip' && ranSig === sigOf());
    S.zip.hidden = !(sink?.finish && sink.count > 0);
  }
  function renderLog(): void {
    S.logN.textContent = logs.length ? `${logs.length.toLocaleString('en-US')} 行` : '';
    if (!S.log.open) return;
    S.logList.replaceChildren(...logs.slice(-LOG_SHOW).reverse().map((l) => {
      const li = document.createElement('li');
      li.textContent = nb(formatLogLine(l));
      if (l.level !== 'info') li.className = 'is-warn';
      return li;
    }));
  }
  S.log.addEventListener('toggle', renderLog);

  function sync(): void {
    S.empty.hidden = items.length > 0;
    S.main.hidden = items.length === 0;
    S.count.textContent = nb(`${items.length} 体・${formatBytes(items.reduce((n, i) => n + i.bytes, 0))}`);
    for (const b of stage.querySelectorAll<HTMLButtonElement>('.bt-head [data-rba], .bt-empty [data-rba]')) b.disabled = running !== null;
    paintRows();
    syncFoot();
    for (const { k, t } of kindBoxes) t.set(settings.kinds.includes(k));
    for (const { n, b } of chips) b.setAttribute('aria-pressed', String(settings.motions === null || settings.motions.includes(n)));
    own.set(settings.ownMotions);
    skins.set(settings.skins);
    scale.set(String(settings.scale));
    fps.set(String(settings.fps));
    fpsField.hidden = !settings.kinds.some((k: UiKind) => usesFps(k));
    auto.set(settings.auto);
    tplSel.value = settings.templateId;
    tplField.hidden = !items.some((i) => /\.psd$/i.test(i.name));
    destSeg.set(dest);
    const fb = destSeg.el.querySelector<HTMLButtonElement>('[data-bv="folder"]')!;
    fb.disabled = !canWriteFolder();
    if (fb.disabled) fb.dataset.tip = 'このブラウザではフォルダへ保存できません'; else delete fb.dataset.tip;
    folderRow.hidden = dest !== 'folder';
    folderName.textContent = folder ? folder.name : '未選択';
    folderName.title = folder?.name ?? '';
    R.lock.disabled = running !== null;
    const why = running ? null : rigDisabledReason({ items: items.length, settings, dest, folderChosen: folder !== null });
    R.go.textContent = running ? (running.cancelling ? '中止しています…' : '中止') : units.length ? `${units.length} 件を書き出す` : '書き出す';
    R.go.disabled = running ? running.cancelling : why !== null;
    R.go.classList.toggle('btn-primary', !running);
    R.go.classList.toggle('btn-secondary', running !== null);
    if (why) R.go.dataset.tip = why; else delete R.go.dataset.tip;
    host.root.toggleAttribute('data-running', running !== null);
  }
  let frame = 0;
  const dirty = new Set<string>();
  let logDirty = false;
  function flush(): void {
    frame = 0;
    for (const id of dirty) paintRow(id, units.filter((u) => u.item.id === id));
    dirty.clear();
    syncFoot();
    if (logDirty) { logDirty = false; renderLog(); }
    if (running) badge();
  }
  const schedule = (): void => { if (!frame) frame = requestAnimationFrame(flush); };
  const badge = (): void => {
    const t = tabBadgeText(finished(), units.length);
    host.shell.setBadge('batch', t);
    host.shell.setJob('batch', { text: `一括\u00A0${t}` });
  };

  // ---- 実行 ----
  /** フォルダへ書く権限（切れていれば頼む）。 */
  async function writable(): Promise<boolean> {
    if (dest !== 'folder' || !folder) return true;
    const h = folder as unknown as { queryPermission?(o: { mode: string }): Promise<string>; requestPermission?(o: { mode: string }): Promise<string> };
    try {
      if (!h.queryPermission) return true;
      let p = await h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && h.requestPermission) p = await h.requestPermission({ mode: 'readwrite' });
      return p === 'granted';
    } catch { return false; }
  }
  async function start(which: 'all' | 'rest'): Promise<void> {
    if (running || starting) return;
    starting = true;
    try {
      const why = rigDisabledReason({ items: items.length, settings, dest, folderChosen: folder !== null });
      if (why) { toast(why, 'error', 4000); return; }
      if (which === 'all' && !(await okToDiscard('まだ保存していない結果があります。最初から書き出すと、結果は消えます', '最初から書き出す'))) return;
      if (!(await writable())) { toast('保存先のフォルダを選び直してください', 'error', 6000); return; }
      if (rigDisabledReason({ items: items.length, settings, dest, folderChosen: folder !== null })) return; // 許可を待つ間に一覧が変わった
      await run(which);
    } finally { starting = false; host.onIdle?.(); }
  }
  async function run(which: 'all' | 'rest'): Promise<void> {
    // フォルダは毎回作り直す（続きは印で分かる。前の回のフォルダの口を持ち続けると、消されたときに書けないままになる）
    if (dest === 'folder' && folder) sink = createUnitFolder(folder);
    else if (which === 'all' || !sink) sink = createUnitZip();
    const kept = (id: string): boolean => { const s = states.get(id)?.status; return s === 'done' || s === 'kept'; };
    if (which === 'all') { states = new Map(); logs = []; runMs = 0; }
    else for (const u of units) if (!kept(u.id)) states.delete(u.id); // やり直す分は待ちに戻す（進みを数え直す）
    const use = withBuild();
    zipSaved = false;
    ran = true;
    stopped = null;
    ranSig = sigOf(use);
    live.clear();
    const list = units;
    const ac = new AbortController();
    running = { ac, at: Date.now(), todo: list.filter((u) => !kept(u.id)).length, finished: 0, cancelling: false };
    sync();
    badge();
    const port = createRigPort();
    const t0 = Date.now();
    try {
      const res = await runRigBatch(list, use, port, sink, {
        signal: ac.signal, which, previous: states,
        onState(u, s) {
          states.set(u.id, s);
          if (s.status === 'running') live.set(u.id, { ratio: 0, text: '' });
          else { live.delete(u.id); if (running) running.finished++; }
          dirty.add(u.item.id);
          schedule();
        },
        onProgress(u, ratio, text) { live.set(u.id, { ratio, text }); dirty.add(u.item.id); schedule(); },
        onLog(l) { logs.push(l); if (logs.length > LOG_KEEP) logs.splice(0, logs.length - LOG_KEEP); logDirty = true; schedule(); },
      });
      states = new Map([...states, ...res.states]);
      stopped = res.stopped;
    } catch (e) {
      toast(`一括を始められませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 7000);
    } finally { port.dispose(); }
    runMs += Date.now() - t0;
    running = null;
    live.clear();
    host.shell.setBadge('batch', null);
    host.shell.setJob('batch', null);
    sync();
    renderLog();
    const sum = summarizeUnits(units, states, runMs);
    if (!active) toast(`一括が終わりました。${rigSummaryText(sum)}`, sum.failed > 0 && sum.done === 0 ? 'error' : 'info', 6000);
  }
  function cancel(): void {
    if (!running || running.cancelling) return;
    running.cancelling = true;
    running.ac.abort();
    sync();
  }

  // ---- 操作 ----
  async function pickIn(): Promise<void> {
    try {
      const p = await pickReadFolder();
      if (p === undefined) { S.inDir.click(); return; }
      if (p) addPicked(p);
    } catch (e) { toast(`フォルダを読めませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000); }
  }
  async function pickOut(): Promise<void> {
    try {
      const h = await pickWriteFolder();
      if (h) await changeDest(() => { folder = h; });
    } catch (e) { toast(`保存先を選べませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000); }
  }
  function saveZip(): void {
    if (!sink?.finish) return;
    try {
      const bytes = sink.finish([{ name: 'まとめ.csv', data: summaryCsv(units, states) }]);
      host.save(new Blob([bytes as BlobPart], { type: 'application/zip' }), zipFileName().replace(/^batch/, 'characters'));
      zipSaved = true;
    } catch (e) { toast(`ZIP を作れませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error', 6000); }
  }
  async function removeItem(id: string): Promise<void> {
    if (running) return;
    if (items.length === 1 && !(await okToDiscard('まだ保存していない結果があります。最後の 1 体を外すと、結果も消えます', '外す'))) return;
    drop(new Set([id]));
    if (items.length === 0) forget();
    replan();
    sync();
  }
  async function clearAll(): Promise<void> {
    if (running || !(await okToDiscard('まだ保存していない結果があります。すべて外すと、結果も消えます', 'すべて外す'))) return;
    items = [];
    sent.clear();
    forget();
    replan();
    sync();
  }
  const onClick = (e: Event): void => {
    const t = e.target as Element;
    const x = t.closest<HTMLButtonElement>('.bt-x');
    if (x) { const id = x.closest('tr')?.dataset.id; if (id) void removeItem(id); return; }
    const a = t.closest<HTMLButtonElement>('[data-rba]');
    if (!a || a.disabled) return;
    switch (a.dataset.rba) {
      case 'files': S.inFiles.click(); break;
      case 'folder-in': void pickIn(); break;
      case 'clear': void clearAll(); break;
      case 'cancel': cancel(); break;
      case 'rest': void start('rest'); break;
      case 'zip': saveZip(); break;
      case 'csv': host.save(new Blob([summaryCsv(units, states) as BlobPart], { type: 'text/csv;charset=utf-8' }), 'characters.csv'); break;
      case 'save-log': host.save(new Blob([logToText(logs) as BlobPart], { type: 'text/plain;charset=utf-8' }), 'batch-log.txt'); break;
      case 'm-all': edit({ motions: null }); break;
      case 'm-none': edit({ motions: [] }); break;
      case 'pick-folder': void pickOut(); break;
      case 'go': if (running) cancel(); else void start('all'); break;
    }
  };
  stage.addEventListener('click', onClick);
  root.addEventListener('click', onClick);
  for (const i of [S.inFiles, S.inDir]) i.addEventListener('change', () => { if (i.files?.length) addPicked(filesFromList(i.files)); i.value = ''; });

  // 落とす（ほかの画面の「画像を開く」へ渡さない）
  let depth = 0;
  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const over = (on: boolean): void => { S.root.classList.toggle('is-over', on); S.drop.classList.toggle('over', on); S.over.hidden = !on || items.length === 0; };
  const eat = (e: DragEvent): boolean => { if (!hasFiles(e)) return false; e.preventDefault(); e.stopPropagation(); return true; };
  S.root.addEventListener('dragenter', (e) => { if (eat(e) && !running) { depth++; over(true); } });
  S.root.addEventListener('dragover', (e) => { if (eat(e) && e.dataTransfer) e.dataTransfer.dropEffect = running ? 'none' : 'copy'; });
  S.root.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; e.stopPropagation(); depth = Math.max(0, depth - 1); if (depth === 0) over(false); });
  S.root.addEventListener('drop', (e) => {
    if (!eat(e)) return;
    depth = 0;
    over(false);
    if (running || !e.dataTransfer) return;
    filesFromDataTransfer(e.dataTransfer).then(addPicked, (err) => toast(`読めませんでした: ${err instanceof Error ? err.message : String(err)}`, 'error', 6000));
  });
  window.addEventListener('beforeunload', (e) => { if (running) { e.preventDefault(); e.returnValue = ''; } });

  sync();
  return {
    setActive(on) { active = on; if (on) sync(); },
    exportNow() { if (S.zip.hidden) return false; saveZip(); return true; },
    isRunning: () => running !== null || starting,
    add: addSent,
  };
}
