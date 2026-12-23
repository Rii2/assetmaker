// 09 一括の「納品の検品」。絵を入れると調べ、決まりに合わない物だけを、理由と直し方つきで並べる。元のファイルは変えない（直した写しを別に保存する）。
// 決まりの数は、ここでは決めつけない。最初は「見本の 1 枚から作る」か、空から始めて、画面で保存する。
import '../batch/rig-batch.css';
import './delivery.css';
import { makeHelp } from '../help.ts';
import { filesFromDataTransfer, filesFromList, pickReadFolder } from '../batch/fs.ts';
import type { PickedList } from '../batch/fs.ts';
import { formatBytes } from '../batch/files.ts';
import { confirmDialog, segment, toggle } from '../batch/panel.ts';
import type { BatchHost, BatchPanel } from '../batch/panel.ts';
import { createZipSink } from '../batch/sink.ts';
import { BATCH_MAX_ITEMS, BatchError } from '../batch/types.ts';
import type { BatchItem } from '../batch/types.ts';
import { addItems, addToastText, etaText, nb, tabBadgeText, zipFileName } from '../batch/ui-model.ts';
import { addRule, changeRule, checkView, doneText, dropRule, emptyRule, factLine, freeName, headText, loadBook, outName, RULES_KEY, saveBook } from './check-model.ts';
import type { CheckRow, CheckView } from './check-model.ts';
import { createDeliveryClient } from './client.ts';
import type { Facts } from './facts.ts';
import { toCsv } from './judge.ts';
import { FORMAT_NAME, matchName, RULE_FORMATS, RULE_MAX, ruleFromFile, ruleFromSample, ruleToFile } from './rule.ts';
import type { DeliveryRule } from './rule.ts';

type Host = Pick<BatchHost, 'root' | 'stage' | 'shell' | 'toast' | 'save' | 'openAiNote' | 'onIdle'>;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const IMAGES = '.png,.jpg,.jpeg,.webp,.psd';

export function createCheckPanel(host: Host): BatchPanel {
  const { root, stage } = host;
  const client = createDeliveryClient();
  let book = loadBook(localStorage);
  let items: BatchItem[] = [];
  const facts = new Map<string, Facts>();
  const thumbs = new Map<string, string>();
  let view: CheckView | null = null;
  let showAll = false;
  let withPassed = false;
  let busy: { kind: 'look' | 'fix'; at: number; done: number; total: number; name: string; stop: boolean } | null = null;
  let last = '';
  let active = false;
  let seq = 0;
  const toast = (m: string, kind: 'info' | 'error' = 'info', ms?: number): void => host.toast(nb(m), kind, ms);
  const rule = (): DeliveryRule | null => book.rules.find((r) => r.id === book.current) ?? null;
  const newId = (): string => `r${Date.now().toString(36)}-${++seq}`;
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  // ---- 中央 ----
  stage.innerHTML = `
  <div class="bt-root dv-root" data-dv="root">
    <div class="bt-empty" data-dv="empty">
      <div class="bt-drop" data-dv="drop" role="group" aria-label="納品する絵を落とす場所">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-upload" /></svg>
        <p>納品する絵をここへ落とす</p>
      </div>
      <div class="bt-pick">
        <button type="button" class="btn btn-secondary" data-dva="files">ファイルを選ぶ…</button>
        <button type="button" class="btn btn-secondary" data-dva="folder">フォルダを選ぶ…</button>
      </div>
      <p class="bt-limit">PNG・JPG・WebP・PSD・${BATCH_MAX_ITEMS} 枚まで。元のファイルは変えません</p>
    </div>
    <div class="bt-main" data-dv="main" hidden>
      <div class="bt-head">
        <span class="bt-count" data-dv="count"></span>
        <span class="bt-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-dva="files">絵を足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-dva="folder">フォルダを足す…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-dva="clear">すべて外す</button>
        </span>
      </div>
      <div class="dv-bar"><span class="dv-verdict" data-dv="verdict" role="status" aria-live="polite"></span><span data-dv="all"></span><span class="dv-gap" data-dv="gap" hidden></span></div>
      <div class="bt-scroll"><ul class="dv-list" data-dv="rows" aria-label="調べた絵"></ul><p class="dv-note" data-dv="note" hidden></p></div>
      <div class="bt-foot">
        <div class="bt-run" data-dv="run" hidden>
          <div class="bt-gbar" role="progressbar" aria-label="進み具合" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-dv="gbar"><i></i></div>
          <span class="bt-run-text" data-dv="run-text"></span><span class="bt-eta" data-dv="eta"></span>
          <button type="button" class="btn btn-secondary btn-sm" data-dva="stop">中止</button>
        </div>
        <div class="bt-done" data-dv="done">
          <span class="bt-sum" data-dv="sum" role="status" aria-live="polite"></span>
          <span class="bt-done-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-dva="again" hidden>残りを調べる</button>
            <button type="button" class="btn btn-ghost btn-sm" data-dva="csv">結果を保存（CSV）</button>
          </span>
        </div>
      </div>
    </div>
    <div class="bt-over" data-dv="over" hidden><div>ここへ落とす</div></div>
    <input type="file" hidden multiple accept="${IMAGES}" data-dv="in-files" />
    <input type="file" hidden webkitdirectory data-dv="in-dir" />
    <input type="file" hidden accept="${IMAGES}" data-dv="in-sample" />
    <input type="file" hidden accept=".json,application/json" data-dv="in-rule" />
  </div>`;
  const q = <T extends HTMLElement = HTMLElement>(k: string): T => stage.querySelector<T>(`[data-dv="${k}"]`)!;
  const S = { root: q('root'), over: q('over'), drop: q('drop'), rows: q('rows'), note: q('note'), files: q<HTMLInputElement>('in-files'), dir: q<HTMLInputElement>('in-dir'), sample: q<HTMLInputElement>('in-sample'), rule: q<HTMLInputElement>('in-rule') };
  const all = toggle('合格した絵も見せる', (on) => { showAll = on; paintRows(); });
  q('all').append(all.el);

  // ---- 右 ----
  root.innerHTML = `
  <div class="bt-side rb-side dv-side">
    <fieldset class="bt-lock" data-dvs="lock">
      <section class="bt-sec dv-first" data-dvs="first">
        <p class="dv-hint">納品の決まりを 1 つ作ると、絵の合否が出ます。決まりはこのパソコンのブラウザに残ります。</p>
        <button type="button" class="btn btn-primary" data-dva="r-sample">前に通った絵 1 枚から作る…</button>
        <button type="button" class="btn btn-secondary" data-dva="r-new">何も決めずに作る</button>
        <button type="button" class="btn btn-ghost" data-dva="r-load">決まりのファイルを読み込む…</button>
      </section>
      <div data-dvs="form">
        <section class="bt-sec" aria-label="納品の決まり"><div class="bt-sec-title">納品の決まり</div>
          <div class="dv-line"><select class="rb-select" data-dvs="pick" aria-label="使う決まり"></select><button type="button" class="btn btn-secondary btn-sm" data-dva="r-del">消す</button></div>
          <div class="dv-line"><input type="text" class="is-wide" data-dvs="name" maxlength="36" aria-label="決まりの名前" /></div>
          <div class="dv-line"><button type="button" class="btn btn-ghost btn-sm" data-dva="r-sample">見本の絵から作る…</button><button type="button" class="btn btn-ghost btn-sm" data-dva="r-new">新しく作る</button><button type="button" class="btn btn-ghost btn-sm" data-dva="r-copy">写しを作る</button><button type="button" class="btn btn-ghost btn-sm" data-dva="r-save">ファイルに書き出す</button><button type="button" class="btn btn-ghost btn-sm" data-dva="r-load">読み込む…</button></div>
        </section>
        <section class="bt-sec" aria-label="形式"><div class="bt-sec-title" data-dvs="t-format">形式</div><div class="rb-chips" data-dvs="formats" role="group" aria-label="受け取ってもらえる形式"></div></section>
        <section class="bt-sec" aria-label="大きさ"><div class="bt-sec-title">大きさ</div>
          <select class="rb-select" data-dvs="size-mode" aria-label="大きさの見方"><option value="any">見ない</option><option value="exact">この大きさちょうど</option><option value="max">この大きさまで</option><option value="min">この大きさ以上</option><option value="ratio">縦横の比だけ</option></select>
          <div class="dv-line" data-dvs="size-line"><label>横 <input type="number" min="1" max="60000" step="1" data-dvs="size-w" /></label><label>縦 <input type="number" min="1" max="60000" step="1" data-dvs="size-h" /></label></div>
        </section>
        <section class="bt-sec" aria-label="余白"><div class="bt-sec-title" data-dvs="t-margin">余白</div>
          <div class="dv-line"><label>最低 <input type="number" min="0" step="1" data-dvs="m-min" placeholder="見ない" /></label><label>最大 <input type="number" min="0" step="1" data-dvs="m-max" placeholder="見ない" /></label></div>
          <div class="dv-line" data-dvs="m-unit"></div>
        </section>
        <section class="bt-sec" aria-label="背景と点" data-dvs="alpha"><div class="bt-sec-title">背景</div></section>
        <section class="bt-sec" aria-label="ファイルの名前" data-dvs="names"><div class="bt-sec-title" data-dvs="t-name">ファイルの名前</div><input type="text" class="is-wide" data-dvs="pattern" maxlength="120" aria-label="名前の型（拡張子なし）" placeholder="例: sakuya_{番号:3}" /><p class="dv-hint" data-dvs="pattern-hint"></p></section>
        <section class="bt-sec" aria-label="容量と色" data-dvs="color"><div class="bt-sec-title">容量と色</div>
          <div class="dv-line"><label>1 枚 <input type="number" min="0.01" step="0.1" data-dvs="mb" placeholder="見ない" /> MB まで</label></div>
          <div class="dv-line"><label>解像度 <input type="number" min="1" step="1" data-dvs="dpi" placeholder="見ない" /> dpi</label></div>
        </section>
        <section class="bt-sec" aria-label="PSD のレイヤー" data-dvs="layers"><div class="bt-sec-title" data-dvs="t-layers">PSD のレイヤー</div><textarea data-dvs="need" aria-label="必ず要るレイヤーの名前（1 行に 1 つ）" placeholder="必ず要るレイヤーの名前（1 行に 1 つ）"></textarea></section>
      </div>
      <section class="bt-sec" aria-label="AI の申告"><div class="bt-sec-title">AI の申告</div><button type="button" class="btn btn-secondary btn-sm" data-dva="ai">AI を使った記録…</button><p class="dv-hint">今開いている作品で使った AI を、納品先へ渡す 1 枚にします</p></section>
    </fieldset>
    <div class="rs-dock bt-dock"><div data-dvs="with"></div><button type="button" class="btn btn-primary btn-block rs-go" data-dva="fix" data-dvs="go"></button></div>
  </div>`;
  const r = <T extends HTMLElement = HTMLElement>(k: string): T => root.querySelector<T>(`[data-dvs="${k}"]`)!;
  const help = (k: string, text: string, label: string): void => { r(k).append(' ', makeHelp(text, label, `dv-h-${k}`)); };
  help('t-format', '選んだ形式のどれかなら合格です。1 つも選ばなければ、形式は見ません', '形式の説明');
  help('t-margin', '絵の端から中身までの広さです。最低 = 4 辺ともこれより広い。最大 = いちばん狭い所がこれより広くない（絵が小さすぎない）。% は、短い辺に対する割合です', '余白の説明');
  help('t-name', '拡張子を除いた名前の型です。{番号:4} は 4 桁の番号、{番号} は何桁でもよい番号、{英字} は英字、{名前} は何でもよい言葉、* は無くてもよい言葉です。番号を使うと、抜けている番号も分かります', '名前の型の説明');
  help('t-layers', 'PSD だけで見ます。レイヤーの直しは、描いたソフトでしてください', 'レイヤーの説明');

  /** 決まりを変えて、覚えて、すぐ見直す（調べ直しはしない）。 */
  function keepBook(next: typeof book): void {
    book = next;
    if (!saveBook(localStorage, book)) toast('決まりを覚えられませんでした。「ファイルに書き出す」で残してください', 'error', 6000);
    sync();
  }
  const edit = (p: Partial<DeliveryRule>): void => { const x = rule(); if (x && !busy) keepBook(changeRule(book, x.id, p)); };
  const chips = RULE_FORMATS.map((f) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'rb-chip'; b.textContent = FORMAT_NAME[f]; b.dataset.format = f;
    b.addEventListener('click', () => { const x = rule(); if (x) edit({ formats: x.formats.includes(f) ? x.formats.filter((y) => y !== f) : [...x.formats, f] }); });
    r('formats').append(b);
    return { f, b };
  });
  const num = (k: string): HTMLInputElement => r<HTMLInputElement>(k);
  /** 空なら null。読めない数は、前の値に戻す。 */
  const onNum = (k: string, put: (v: number | null) => void): void => num(k).addEventListener('change', () => { const t = num(k).value.trim(); const v = Number(t); if (t !== '' && !(Number.isFinite(v) && v >= 0)) { sync(); return; } put(t === '' ? null : v); });
  r<HTMLSelectElement>('size-mode').addEventListener('change', () => {
    const x = rule(); if (!x) return;
    const mode = r<HTMLSelectElement>('size-mode').value as DeliveryRule['size']['mode'];
    // 数が空のうちは、一覧の最初の絵の大きさを仮に入れる（決まりの数は、この後ユーザーが直す）
    const first = [...facts.values()].find((f) => f.info)?.info; const w = x.size.w || first?.width || 1000; const h = x.size.h || first?.height || 1000;
    edit({ size: { mode, w, h } });
  });
  onNum('size-w', (v) => { const x = rule(); if (x) edit({ size: { ...x.size, w: v ?? x.size.w } }); });
  onNum('size-h', (v) => { const x = rule(); if (x) edit({ size: { ...x.size, h: v ?? x.size.h } }); });
  onNum('m-min', (v) => { const x = rule(); if (x) edit({ margin: { ...x.margin, min: v } }); });
  onNum('m-max', (v) => { const x = rule(); if (x) edit({ margin: { ...x.margin, max: v } }); });
  onNum('mb', (v) => edit({ maxMB: v || null }));
  onNum('dpi', (v) => edit({ dpi: v || null }));
  const unit = segment('余白の数え方', [{ v: 'px', t: 'px' }, { v: '%', t: '%' }], (v) => { const x = rule(); if (x) edit({ margin: { ...x.margin, unit: v as 'px' | '%' } }); });
  r('m-unit').append(unit.el);
  const center = toggle('左右の真ん中にある', (on) => { const x = rule(); if (x) edit({ margin: { ...x.margin, center: on } }); });
  r('m-unit').after(center.el);
  const alpha = segment('背景の決まり', [{ v: 'any', t: '見ない' }, { v: 'need', t: '透ける' }, { v: 'none', t: '透けない' }], (v) => edit({ alpha: v as DeliveryRule['alpha'] }));
  const specks = toggle('はぐれた小さな点を見つける', (on) => edit({ specks: on }));
  r('alpha').append(alpha.el, specks.el);
  r<HTMLInputElement>('pattern').addEventListener('change', () => edit({ pattern: r<HTMLInputElement>('pattern').value }));
  const ascii = toggle('半角の英数字と - _ だけ', (on) => edit({ asciiName: on }));
  r('names').append(ascii.el);
  const srgb = toggle('色の設定は sRGB', (on) => edit({ srgb: on }));
  const bits = toggle('8bit だけ', (on) => edit({ bits8: on }));
  r('color').append(srgb.el, bits.el);
  r<HTMLTextAreaElement>('need').addEventListener('change', () => { const x = rule(); if (x) edit({ layers: { ...x.layers, need: r<HTMLTextAreaElement>('need').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) } }); });
  const layerToggles = ([['defaultNames', '「レイヤー 1」のままの名前を見つける'], ['empty', '空のレイヤーを見つける'], ['hidden', '非表示のレイヤーを見つける'], ['dup', '同じ名前のレイヤーを見つける']] as const).map(([k, t]) => {
    const g = toggle(t, (on) => { const x = rule(); if (x) edit({ layers: { ...x.layers, [k]: on } }); });
    r('layers').append(g.el);
    return { k, g };
  });
  r<HTMLSelectElement>('pick').addEventListener('change', () => keepBook({ ...book, current: r<HTMLSelectElement>('pick').value }));
  r<HTMLInputElement>('name').addEventListener('change', () => { const x = rule(); if (x) edit({ name: freeName(book.rules, r<HTMLInputElement>('name').value || x.name, x.id) }); });
  const passed = toggle('合格した絵も ZIP に入れる', (on) => { withPassed = on; });
  r('with').append(passed.el);

  // ---- 表示 ----
  function rowHtml(row: CheckRow | null, it: BatchItem): string {
    const f = facts.get(it.id); const url = thumbs.get(it.id);
    const badge = !f ? '<span class="bt-badge bt-st-running">調べています</span>' : !row ? '' : row.bad ? '<span class="bt-badge bt-st-failed">直す</span>' : '<span class="bt-badge bt-st-done">合格</span>';
    const finds = (row?.findings ?? []).map((x) => `<li class="${x.level === 'warn' ? 'is-soft' : ''}" data-find="${x.id}">${esc(nb(x.text))}<small>${x.auto ? '<b>自動で直せます。</b>' : ''}${esc(nb(x.how))}</small></li>`).join('');
    return `${url ? `<img class="dv-thumb" src="${url}" alt="" />` : '<span class="dv-thumb"></span>'}<div><div class="dv-name"><b title="${esc(it.path)}">${esc(it.path)}</b>${badge}</div><div class="dv-fact">${f ? esc(factLine(f)) : esc(formatBytes(it.bytes))}</div>${finds ? `<ul class="dv-finds">${finds}</ul>` : ''}</div><button type="button" class="bt-x" aria-label="${esc(it.path)} を外す" title="外す">×</button>`;
  }
  const drawn = new Map<string, { el: HTMLLIElement; sig: string }>();
  function paintRows(): void {
    const rows = new Map(view?.rows.map((x) => [x.id, x]) ?? []);
    const shown = items.filter((it) => !facts.has(it.id) || !view || showAll || rows.get(it.id)?.bad);
    const keep = new Set(shown.map((i) => i.id));
    for (const [id, d] of drawn) if (!keep.has(id)) { d.el.remove(); drawn.delete(id); }
    let at: ChildNode | null = S.rows.firstChild;
    for (const it of shown) {
      const html = rowHtml(rows.get(it.id) ?? null, it); let d = drawn.get(it.id);
      if (!d) { const el = document.createElement('li'); el.className = 'dv-row'; el.dataset.id = it.id; d = { el, sig: '' }; drawn.set(it.id, d); }
      if (d.sig !== html) { d.sig = html; d.el.innerHTML = html; }
      d.el.dataset.state = !facts.has(it.id) ? 'wait' : rows.get(it.id)?.bad ? 'bad' : view ? 'pass' : 'none';
      if (at === d.el) at = at.nextSibling; else S.rows.insertBefore(d.el, at);
    }
    const hidden = view ? view.pass : 0;
    S.note.hidden = !(view && !showAll && !busy && hidden > 0 && shown.length === 0);
    if (!S.note.hidden) S.note.textContent = nb(view!.gaps ? '1 枚ずつの決まりには、すべて合っています。上の番号の抜けだけ確かめてください' : `${hidden} 枚とも、「${rule()?.name ?? ''}」の決まりに合っています`);
  }
  function sync(): void {
    const x = rule(); const known = items.filter((i) => facts.has(i.id)).map((i) => ({ id: i.id, facts: facts.get(i.id)! }));
    view = x ? checkView(known, x) : null; const waiting = items.length - known.length;
    q('empty').hidden = items.length > 0; q('main').hidden = items.length === 0;
    q('count').textContent = nb(`${items.length} 枚・${formatBytes(items.reduce((n, i) => n + i.bytes, 0))}`);
    const v = q('verdict');
    v.textContent = nb(view ? headText(view, waiting) : waiting ? `調べています（残り ${waiting} 枚）` : '決まりを作ると、合否が出ます');
    v.classList.toggle('is-ok', !!view && !waiting && view.bad === 0); v.classList.toggle('is-bad', !!view && !waiting && view.bad > 0);
    q('gap').hidden = !view?.gaps || waiting > 0; q('gap').textContent = nb(view?.gaps ?? '');
    all.set(showAll); q('all').hidden = !view || view.pass === 0;
    paintRows();
    syncRun();
    // 右
    r('first').hidden = x !== null; r('form').hidden = x === null;
    r<HTMLFieldSetElement>('lock').disabled = busy !== null;
    if (x) {
      const pick = r<HTMLSelectElement>('pick'); pick.replaceChildren(...book.rules.map((y) => new Option(y.name, y.id))); pick.value = x.id;
      const put = (k: string, t: string): void => { const el = r<HTMLInputElement>(k); if (el.value !== t) el.value = t; };
      const n = (k: string, a: number | null): void => put(k, a === null || a === 0 && k.startsWith('size') ? '' : String(a));
      put('name', x.name); for (const { f, b } of chips) b.setAttribute('aria-pressed', String(x.formats.includes(f)));
      r<HTMLSelectElement>('size-mode').value = x.size.mode; r('size-line').hidden = x.size.mode === 'any'; n('size-w', x.size.w); n('size-h', x.size.h);
      n('m-min', x.margin.min); n('m-max', x.margin.max); unit.set(x.margin.unit); center.set(x.margin.center);
      alpha.set(x.alpha); specks.set(x.specks); put('pattern', x.pattern); ascii.set(x.asciiName); n('mb', x.maxMB); n('dpi', x.dpi); srgb.set(x.srgb); bits.set(x.bits8);
      put('need', x.layers.need.join('\n')); for (const { k, g } of layerToggles) g.set(x.layers[k]);
      const names = known.map((k) => k.facts.name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')); const ok = names.filter((m) => matchName(m, x.pattern).ok).length; const hint = r('pattern-hint');
      hint.textContent = nb(!x.pattern ? '空のままなら、名前の型は見ません' : names.length ? `入れた ${names.length} 枚のうち ${ok} 枚が、この型に合います` : `${x.pattern.replace(/\{番号:(\d+)\}/g, (_, d) => '1'.padStart(Math.min(12, Number(d)), '0')).replaceAll('{番号}', '1').replaceAll('{英字}', 'A').replaceAll('{名前}', 'name').replaceAll('*', '')} のような名前です`);
      hint.classList.toggle('is-bad', !!x.pattern && names.length > 0 && ok === 0);
    }
    const go = r<HTMLButtonElement>('go'); const can = !busy && !!view && view.fix > 0 && waiting === 0;
    go.textContent = nb(can ? `直した写しを ZIP で保存（${view!.fix} 枚）` : '直した写しを ZIP で保存');
    go.disabled = !can;
    if (can) delete go.dataset.tip; else go.dataset.tip = busy ? '終わってから使えます' : !x ? '先に決まりを作ってください' : !items.length ? '絵を入れてください' : waiting ? '先に、残りを調べてください' : '自動で直せる所はありません';
    r('with').hidden = !can || view!.pass === 0;
    for (const b of stage.querySelectorAll<HTMLButtonElement>('.bt-head [data-dva], .bt-empty [data-dva]')) b.disabled = busy !== null;
  }
  function syncRun(): void {
    q('run').hidden = !busy; q('done').hidden = busy !== null;
    host.root.toggleAttribute('data-running', busy !== null);
    if (busy) {
      const k = busy.total ? busy.done / busy.total : 0;
      q('gbar').setAttribute('aria-valuenow', String(Math.round(k * 100))); (q('gbar').firstElementChild as HTMLElement).style.width = `${(k * 100).toFixed(1)}%`;
      q('run-text').textContent = nb(busy.stop ? '中止しています…' : `${busy.kind === 'look' ? '調べています' : '直しています'} ${Math.min(busy.total, busy.done + 1)} / ${busy.total}・${busy.name}`);
      q('eta').textContent = nb(etaText(Date.now() - busy.at, busy.done, busy.total));
      const t = tabBadgeText(busy.done, busy.total); host.shell.setBadge('batch', t); host.shell.setJob('batch', { text: `検品\u00A0${t}` });
      return;
    }
    q('sum').textContent = nb(last);
    stage.querySelector<HTMLElement>('[data-dva="again"]')!.hidden = !items.some((i) => !facts.has(i.id));
    stage.querySelector<HTMLButtonElement>('[data-dva="csv"]')!.disabled = !view || view.rows.length === 0;
  }
  let frame = 0;
  const soon = (): void => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; sync(); }); };
  function begin(kind: 'look' | 'fix', total: number): NonNullable<typeof busy> { last = ''; busy = { kind, at: Date.now(), done: 0, total, name: '', stop: false }; sync(); return busy; }
  function end(): void { busy = null; host.shell.setBadge('batch', null); host.shell.setJob('batch', null); sync(); host.onIdle?.(); }

  // ---- 調べる ----
  function forget(id: string): void { facts.delete(id); const u = thumbs.get(id); if (u) URL.revokeObjectURL(u); thumbs.delete(id); }
  async function look(): Promise<void> {
    const todo = items.filter((i) => !facts.has(i.id));
    if (busy || todo.length === 0) return;
    const b = begin('look', todo.length);
    for (const it of todo) {
      if (b.stop) break;
      b.name = it.name; syncRun();
      try {
        const res = await client.inspect(it.path, await it.read());
        facts.set(it.id, res.facts);
        if (res.thumb) thumbs.set(it.id, URL.createObjectURL(res.thumb));
      } catch (e) { if (b.stop) break; facts.set(it.id, { name: it.path, bytes: it.bytes, info: null, pix: null, layers: null, error: `調べられませんでした: ${why(e)}` }); }
      b.done++;
      soon();
    }
    end();
    if (!active && !b.stop && view) toast(`検品が終わりました。${headText(view, 0)}`);
  }
  function add(files: PickedList): void {
    if (busy || files.length === 0) return;
    const a = addItems(items, files, () => `d${++seq}`);
    items = a.items; last = '';
    const t = addToastText({ ...a, truncated: files.truncated });
    if (t) toast(t, a.added.length ? 'info' : 'error', 4500);
    sync();
    void look();
  }

  // ---- 直した写し ----
  async function fixAll(): Promise<void> {
    const x = rule(); if (busy || !x || !view) return;
    const list = view.rows.filter((v) => v.fix || (withPassed && !v.bad)); const byId = new Map(items.map((i) => [i.id, i]));
    if (!list.some((v) => v.fix)) return;
    const b = begin('fix', list.length); let sink = createZipSink(); let made = 0, clean = 0, copied = 0, failed = 0, parts = 0; const left: string[] = [];
    const zipName = (): string => zipFileName().replace(/^batch/, 'delivery').replace(/(\.zip)$/, parts > 1 ? `-${parts}$1` : '$1');
    const flush = (): void => { if (!sink.count) return; parts++; host.save(new Blob([sink.finish() as BlobPart], { type: 'application/zip' }), zipName()); };
    const write = async (path: string, data: Uint8Array): Promise<void> => {
      try { await sink.write(path, data); } catch (e) {
        if (!(e instanceof BatchError && e.code === 'zip_full') || !sink.count) throw e;
        flush(); sink = createZipSink(); await sink.write(path, data); // いっぱいになったら、次の ZIP に分ける
      }
    };
    for (const row of list) {
      if (b.stop) break;
      const it = byId.get(row.id); if (!it) continue;
      b.name = it.name; syncRun();
      try {
        const bytes = await it.read();
        if (row.fix) {
          const res = await client.fix(it.path, bytes, x);
          await write(outName(row, x), res.png); made++;
          if (res.left.length) left.push(`${outName(row, x)}\t${res.left.map((f) => f.text).join(' / ')}`); else clean++;
        } else { await write(outName(row, x), bytes); copied++; }
      } catch (e) { if (b.stop) break; failed++; left.push(`${it.path}\t作れませんでした: ${why(e)}`); }
      b.done++;
    }
    if (!b.stop && sink.count) {
      if (left.length) await sink.write('手で直す所.txt', new TextEncoder().encode(`\ufeff${left.join('\r\n')}\r\n`)).catch(() => {});
      flush();
    }
    last = b.stop ? '中止しました。保存していません' : made ? doneText(made, clean, failed, copied) : `直した写しを作れませんでした${failed ? `（${failed} 枚）` : ''}`;
    end();
    if (!active) toast(last, made ? 'info' : 'error', 6000);
  }

  // ---- 決まり ----
  function put(x: DeliveryRule | null): void {
    if (!x) { toast('この決まりは読み込めませんでした', 'error'); return; }
    const next = addRule(book, x);
    if (!next) { toast(`決まりは ${RULE_MAX} 個までです。使わない物を消してください`, 'error', 5000); return; }
    keepBook(next);
  }
  async function fromSample(file: File): Promise<void> {
    if (busy) return;
    const b = begin('look', 1); b.name = file.name; syncRun();
    try {
      const { facts: f } = await client.inspect(file.name, new Uint8Array(await file.arrayBuffer()));
      busy = null;
      if (!f.info) { toast(`見本を開けませんでした。${f.error ?? ''}`, 'error', 5000); return; }
      put(ruleFromSample(f, newId(), file.name.replace(/\.[^.]+$/, '')));
      toast('見本から決まりを作りました。数は、もらった決まりに合わせて直してください', 'info', 6000);
    } catch (e) { toast(`見本を読めませんでした: ${why(e)}`, 'error', 5000); } finally { end(); }
  }
  async function delRule(): Promise<void> {
    const x = rule(); if (!x || busy) return;
    if (await confirmDialog(`決まり「${x.name}」を消します。元に戻せません`, '消す', 'やめる')) keepBook(dropRule(book, x.id));
  }
  const exportCsv = (): boolean => {
    const x = rule(); if (!x || !view || view.rows.length === 0) return false;
    host.save(new Blob([toCsv(view.rows, x)], { type: 'text/csv;charset=utf-8' }), 'delivery-check.csv');
    return true;
  };

  // ---- 操作 ----
  const onClick = (e: Event): void => {
    const t = e.target as Element; const cross = t.closest<HTMLButtonElement>('.bt-x');
    if (cross) { const id = cross.closest<HTMLElement>('.dv-row')?.dataset.id; if (id && !busy) { items = items.filter((i) => i.id !== id); forget(id); sync(); } return; }
    const a = t.closest<HTMLButtonElement>('[data-dva]'); if (!a || a.disabled) return;
    switch (a.dataset.dva) {
      case 'files': S.files.click(); break;
      case 'folder': pickReadFolder().then((p) => { if (p === undefined) S.dir.click(); else if (p) add(p); }, (err) => toast(`フォルダを読めませんでした: ${why(err)}`, 'error', 6000)); break;
      case 'clear': for (const i of items) forget(i.id); items = []; last = ''; sync(); break;
      case 'stop': if (busy) { busy.stop = true; client.stop(); syncRun(); } break;
      case 'again': void look(); break;
      case 'csv': exportCsv(); break;
      case 'ai': host.openAiNote?.(); break;
      case 'fix': void fixAll(); break;
      case 'r-new': put(emptyRule(newId())); break;
      case 'r-copy': { const x = rule(); if (x) put({ ...x, id: newId() }); break; }
      case 'r-del': void delRule(); break;
      case 'r-sample': S.sample.click(); break;
      case 'r-load': S.rule.click(); break;
      case 'r-save': { const x = rule(); if (x) host.save(new Blob([ruleToFile(x)], { type: 'application/json' }), `${x.name.replace(/[\\/:*?"<>|]/g, '_')}.json`); break; }
    }
  };
  stage.addEventListener('click', onClick);
  root.addEventListener('click', onClick);
  for (const i of [S.files, S.dir]) i.addEventListener('change', () => { if (i.files?.length) add(filesFromList(i.files)); i.value = ''; });
  S.sample.addEventListener('change', () => { const f = S.sample.files?.[0]; S.sample.value = ''; if (f) void fromSample(f); });
  S.rule.addEventListener('change', () => { const f = S.rule.files?.[0]; S.rule.value = ''; if (f && !busy) f.text().then((t) => put(ruleFromFile(t, newId())), (err) => toast(why(err), 'error')); });
  // ほかの窓で決まりを変えたら合わせる
  window.addEventListener('storage', (e) => { if (e.key === RULES_KEY && !busy) { const cur = book.current; book = loadBook(localStorage); if (book.rules.some((x) => x.id === cur)) book.current = cur; sync(); } });

  let depth = 0;
  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const over = (on: boolean): void => { S.root.classList.toggle('is-over', on); S.drop.classList.toggle('over', on); S.over.hidden = !on || items.length === 0; };
  const eat = (e: DragEvent): boolean => { if (!hasFiles(e)) return false; e.preventDefault(); e.stopPropagation(); return true; };
  S.root.addEventListener('dragenter', (e) => { if (eat(e) && !busy) { depth++; over(true); } });
  S.root.addEventListener('dragover', (e) => { if (eat(e) && e.dataTransfer) e.dataTransfer.dropEffect = busy ? 'none' : 'copy'; });
  S.root.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; e.stopPropagation(); depth = Math.max(0, depth - 1); if (depth === 0) over(false); });
  S.root.addEventListener('drop', (e) => {
    if (!eat(e)) return;
    depth = 0; over(false);
    if (busy || !e.dataTransfer) return;
    filesFromDataTransfer(e.dataTransfer).then(add, (err) => toast(`読めませんでした: ${why(err)}`, 'error', 6000));
  });

  sync();
  return {
    setActive(on) { active = on; if (on) sync(); },
    exportNow() { const go = r<HTMLButtonElement>('go'); if (!go.disabled) { void fixAll(); return true; } return exportCsv(); },
    isRunning: () => busy !== null,
  };
}
