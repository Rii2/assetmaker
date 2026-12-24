// ベクターの「最適化」（Phase 4 の画面）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。
//
//   node scripts/e2e-vecopt.mjs --url http://127.0.0.1:5196/ --out-dir C:\tmp\e2e [--steps a,b,c]
//
// AI サーバは要らない（ASSETMAKER_AI=off の preview で足りる）。素材: tests/fixtures/restore/full-w-cugan2.png（Lea・熊の絵）。
// 手順: a 既定は OFF / b ON / c 強さ / d 細かく設定 / f 中央の切替 / g SVG の保存 / h PDF・EPS・DXF・PNG /
//       i OFF に戻す / j 色の編集 / k 別の画像 / l 設定が残る / m 意地悪な操作 / n 復元の段 / o 図形 0 と 8×8 / p 幅と配色 / q キーボード / r 警告と「弱くする」
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5196/', out: join(tmpdir(), 'e2e-vecopt'), steps: null, lea: join(ROOT, 'tests', 'fixtures', 'restore', 'full-w-cugan2.png'), small: join(ROOT, 'tests', 'fixtures', 'restore', 'crop-192.png') };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
mkdirSync(opt.out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
let id = 0;
const pending = new Map();
const waiters = [];
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
const once = (method) => new Promise((res) => waiters.push({ method, res }));
async function connect() {
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* まだ */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('Edge の DevTools に繋がりません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket エラー')); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; } // beforeunload（作りかけのまま移るとき）
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  // new Worker の数を数える（OFF のあいだ最適化の worker が作られないことを見る）
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__workers = 0; const W = window.Worker; window.Worker = function (u, o) { window.__workers++; return new W(u, o); }; window.Worker.prototype = W.prototype;` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open(query = null) {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const u = new URL(opt.url);
  for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: u.href });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); 0`);
  const l2 = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l2, sleep(20000)]);
  await sleep(600);
}
async function reload() {
  const l = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l, sleep(20000)]);
  await sleep(600);
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expr, ms = 30000, what = expr) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await ev(expr)) return (Date.now() - t0) / 1000; } catch { /* 続ける */ }
    await sleep(100);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
const hshift = () => ev(`(() => { const out = [];
  for (const sel of ['.inspector-scroll', '#leftpane']) { const r = document.querySelector(sel); if (!r || !r.getClientRects().length) continue;
    for (const e of [r, ...r.querySelectorAll('*')]) { const cs = getComputedStyle(e); if (!['auto', 'scroll', 'hidden'].includes(cs.overflowX) || !e.getClientRects().length || cs.textOverflow === 'ellipsis') continue;
      if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ':' + e.scrollWidth + '/' + e.clientWidth + '@' + e.scrollLeft); } }
  const de = document.documentElement; if (de.scrollWidth > innerWidth) out.push('page:' + de.scrollWidth + '/' + innerWidth);
  return out; })()`);
async function shot(name, hcheck = true) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  if (hcheck) { const h = await hshift(); check(`横ずれなし: ${name}`, h.length === 0, JSON.stringify(h)); }
  return p;
}
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(200); }

// ---- 手順の枠 -------------------------------------------------------------------------------
function check(name, ok, detail = '') {
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`, false); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- この画面の道具 -------------------------------------------------------------------------
const VO = (k) => `[data-vo="${k}"]`;
const card = () => ev(`(() => { const c = document.querySelector('[data-vo="card"]'); if (!c) return null;
  const n = (k) => c.dataset[k] === undefined ? null : Number(c.dataset[k]);
  return { hidden: c.hidden, busy: c.getAttribute('aria-busy') === 'true', nb: n('nodesBefore'), na: n('nodesAfter'), sb: n('shapesBefore'), sa: n('shapesAfter'), bb: n('bytesBefore'), ba: n('bytesAfter'),
    rows: [...c.querySelectorAll('.vo-rows > div')].map((d) => d.textContent.replace(/\\s+/g, ' ').trim()),
    diff: c.querySelector('[data-vo="diff"]').hidden ? null : c.querySelector('[data-vo="diff"]').textContent,
    warn: c.querySelector('[data-vo="warn"]').hidden ? null : c.querySelector('[data-vo="warn-text"]').textContent,
    weaker: !c.querySelector('[data-vo="weaker"]').hidden, prec: !c.querySelector('[data-vo="prec"]').hidden, warned: c.classList.contains('vo-warned'), advice: !c.querySelector('[data-vo="advice"]').hidden }; })()`);
const summary = () => text(VO('sum'));
const tagRight = () => text('#tag-right');
/** 計算が終わって札に数字が出るまで待つ。 */
const waitOpt = (ms = 60000) => waitFor(`(() => { const c = document.querySelector('[data-vo="card"]'); return c && !c.hidden && c.getAttribute('aria-busy') === 'false' && c.dataset.bytesAfter !== undefined; })()`, ms, '最適化の結果');
const waitVec = (ms = 90000) => waitFor(`document.querySelector('#stats') && /図形/.test(document.querySelector('#stats').textContent) && document.getElementById('progress').hidden`, ms, 'ベクター化');
const setRange = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(String(v))}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
const radio = (group, value) => click(`${group} [role="radio"][data-value="${value}"]`);
const checked = (group) => ev(`document.querySelector(${JSON.stringify(group)} + '')?.querySelector('[aria-checked="true"]')?.dataset.value ?? null`);
const onSwitch = (on) => ev(`(() => { const el = document.querySelector('[data-vo="on"]'); if (el.checked !== ${on}) el.click(); return el.checked; })()`);
const setOpen = (open) => ev(`(() => { const d = document.querySelector('[data-vo="sec"]'); d.open = ${open}; return d.open; })()`);
const setFine = (open) => ev(`(() => { const d = document.querySelector('[data-vo="fine"]'); d.open = ${open}; return d.open; })()`);
let dlCount = 0;
/** 書き出す。format = svg|pdf|eps|dxf|png。保存されたファイルの中身を返す。 */
async function download(format) {
  const dir = join(opt.out, `dl-${++dlCount}-${format}`);
  rmSync(dir, { recursive: true, force: true }); // 前の走行のファイルを読まない
  mkdirSync(dir, { recursive: true });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir }).catch(() => {});
  await click(`#dl-format [role="radio"][data-value="${format}"]`);
  await click('#btn-download');
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const fs = existsSync(dir) ? readdirSync(dir).filter((f) => !f.endsWith('.crdownload')) : [];
    if (fs.length) { await sleep(150); return { name: fs[0], data: readFileSync(join(dir, fs[0])) }; }
    await sleep(100);
  }
  throw new Error(`書き出せませんでした: ${format}`);
}
const countNodesInSvg = (svg) => [...svg.matchAll(/ d="([^"]*)"/g)].reduce((n, m) => n + (m[1].match(/[MmLlHhVvCc]/g)?.length ?? 0), 0);
const countPaths = (svg) => (svg.match(/<path /g) ?? []).length;
/** 最初の読み込み（Lea）。 */
async function loadLea() {
  await setFile('#file-input', opt.lea);
  await waitFor(`document.getElementById('file-name').textContent.includes('full-w')`, 30000, '読み込み');
  await waitVec();
  await gotoWs('vector');
  await sleep(300);
}
const WRAP_SELECTORS = '#vecopt-panel .hint, #vecopt-panel .vo-advice, #vecopt-panel .vo-empty, #vecopt-panel .vo-error, #vecopt-panel .vo-warn-text, #vecopt-panel .help-pop';
const wrapProbe = () => ev(`(() => {
  const OKA = /[\\s。、，．,.!?！？)）」』】〕・:：;；]/, OKB = /[\\s(（「『【〔・]/;
  const bad = []; let n = 0;
  for (const el of document.querySelectorAll(${JSON.stringify(WRAP_SELECTORS)})) {
    if (!el.getClientRects().length) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const chars = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) { const rg = document.createRange(); for (let i = 0; i < t.data.length; i++) { rg.setStart(t, i); rg.setEnd(t, i + 1); const r = rg.getClientRects()[0]; if (r && r.width > 0) chars.push({ c: t.data[i], top: r.top, h: r.height }); } }
    if (chars.length < 2) continue; n++;
    const lines = [[chars[0]]];
    for (let i = 1; i < chars.length; i++) { const a = chars[i - 1], b = chars[i];
      if (b.top > a.top + a.h / 2) { lines.push([b]); if (!OKA.test(a.c) && !OKB.test(b.c) && !/[\\x21-\\x7e]/.test(a.c) && !/[\\x21-\\x7e]/.test(b.c)) bad.push({ el: el.className.split(' ')[0], at: chars.slice(Math.max(0, i - 6), i).map((x) => x.c).join('') + '|' + chars.slice(i, i + 6).map((x) => x.c).join('') }); }
      else lines[lines.length - 1].push(b); }
    const last = lines[lines.length - 1]; if (lines.length > 1 && last.length <= 1) bad.push({ el: el.className.split(' ')[0], at: '最終行が 1 文字' });
  }
  return { n, bad }; })()`);

let baselineSvg = null; // 最適化が OFF のときの Lea の SVG（手順 a）
let leaCard = null;

async function main() {
  await connect();
  await open();

  await step('a', '既定は OFF: 札も switch も OFF・書き出しは今までどおり', async () => {
    check('#vecopt-panel に最適化の区画が在る（data-sec=optimize）', await ev(`!!document.querySelector('#vecopt-panel details.section[data-sec="optimize"]')`));
    check('入り切りは既定 OFF', (await ev(`document.querySelector('[data-vo="on"]').checked`)) === false);
    check('見出しの右は「オフ」', (await summary()) === 'オフ');
    await loadLea();
    const helps = await ev(`[...document.querySelectorAll('#vecopt-panel .help')].map((b) => b.getAttribute('aria-label'))`);
    console.log('      最適化の欄の「?」: ' + helps.join(' / '));
    check('最適化の欄の「?」は 7 つ（強さ・節点の削減・曲線の滑らかさ・角の鋭さ・小さな図形を除く・座標の細かさ・処理）', helps.length === 7 && helps.every((h) => /の説明$/.test(h ?? '')), String(helps.length));
    check('最適化の欄に旧い .hint（説明の 1 行）が無い。強さの札は data-tip で説明する', await ev(`document.querySelectorAll('#vecopt-panel .hint').length === 0 && [...document.querySelectorAll('[data-vo="strength"] [role="radio"]')].every((b) => (b.dataset.tip ?? '').length > 3)`));
    check('OFF のときは細かい設定も札も出ない', await ev(`document.querySelector('[data-vo="main"]').hidden && document.querySelector('[data-vo="card"]').hidden`));
    check('OFF のとき中央の札は「ベクター」', (await tagRight()) === 'ベクター');
    check('OFF のあいだ、最適化の worker は作られない（ベクター化の 1 本だけ）', (await ev(`window.__workers`)) === 1, `${await ev('window.__workers')}`);
    const stats = await text('#stats');
    const f = await download('svg');
    baselineSvg = f.data;
    check('OFF の SVG を保存できる', f.data.length > 1000, `${f.name} ${f.data.length} B`);
    console.log('      状態欄: ' + stats.replace(/\s+/g, ' '));
    await shot('a-off');
  });

  await step('b', 'ON（標準）: 札の 3 行・形の差・見出しの要約・中央の札', async () => {
    await onSwitch(true);
    check('ON にすると計算中の印が出る', await ev(`document.querySelector('[data-vo="card"]').getAttribute('aria-busy') === 'true' || document.querySelector('[data-vo="card"]').dataset.bytesAfter !== undefined`));
    await shot('b-busy');
    await waitOpt();
    const c = await card();
    leaCard = c;
    check('札は節点・図形・サイズの 3 行', c.rows.length === 3 && /^節点/.test(c.rows[0]) && /^図形/.test(c.rows[1]) && /^サイズ/.test(c.rows[2]), c.rows.join(' / '));
    check('各行に「前 → 後」と増減が出る', c.rows.every((r) => /→/.test(r) && /(−|\+)?\d+%$/.test(r)), c.rows.join(' / '));
    check('節点が減っている', c.na < c.nb, `${c.nb} → ${c.na} (${((c.na / c.nb - 1) * 100).toFixed(1)}%)`);
    check('サイズが減っている（標準でおよそ −18〜−24%）', c.ba < c.bb && c.ba / c.bb < 0.85 && c.ba / c.bb > 0.6, `${c.bb} → ${c.ba} (${((c.ba / c.bb - 1) * 100).toFixed(1)}%)`);
    check('形の差の行か警告が出る', !!(c.diff || c.warn), c.diff ?? c.warn);
    check('標準では警告が出ない', c.warn === null, c.warn ?? '');
    const s = await summary();
    check('見出しの右は「サイズ −NN%」（バイトの減り）', /^サイズ −\d+%$/.test(s) && s === `サイズ −${Math.round((1 - c.ba / c.bb) * 100)}%`, s);
    check('中央の札は「最適化後」', (await tagRight()) === '最適化後');
    check('状態欄の図形が最適化後の数と同じ', (await text('#stats')).replace(/,/g, '').includes(`${c.sa} 図形`), (await text('#stats')).replace(/\s+/g, ' '));
    await shot('b-on');
    await setFine(true);
    await sleep(200);
    await shot('b-on-fine');
    const w = await wrapProbe();
    check(`語の途中の折り返しなし（${w.n} 要素を検査）`, w.bad.length === 0, JSON.stringify(w.bad));
    await setFine(false);
  });

  await step('c', '強さの切替で数字が変わる（強 < 標準 < 弱 の順にサイズが減る）', async () => {
    await radio(VO('strength'), 'strong');
    await waitOpt();
    const strong = await card();
    await radio(VO('strength'), 'light');
    await waitOpt();
    const light = await card();
    await radio(VO('strength'), 'standard');
    await waitOpt();
    const std = await card();
    check('強のサイズ < 標準 < 弱', strong.ba < std.ba && std.ba < light.ba, `強 ${strong.ba} / 標準 ${std.ba} / 弱 ${light.ba}`);
    check('強は標準よりバイトが −40% 以上', strong.ba / strong.bb < 0.6, `${((strong.ba / strong.bb - 1) * 100).toFixed(1)}%`);
    check('標準に戻すと、最初と同じ数字', std.ba === leaCard.ba && std.na === leaCard.na && std.sa === leaCard.sa, `${std.ba}/${leaCard.ba}`);
    check('押した札だけ aria-checked', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'standard');
  });

  await step('d', '細かく設定を動かす → カスタム', async () => {
    check('細かく設定は既定で閉', (await ev(`document.querySelector('[data-vo="fine"]').open`)) === false);
    await setFine(true);
    await setRange('#vo-simplify', 62);
    check('節点の削減を動かすと「カスタム」', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'custom');
    check('出力の値が追従する（62）', (await text(VO('out-simplify'))) === '62');
    await waitOpt();
    const c1 = await card();
    await setRange('#vo-simplify', 50);
    check('値を標準へ戻すと「標準」の札に戻る', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'standard');
    await waitOpt();
    check('数字も標準に戻る', (await card()).ba === leaCard.ba && c1.ba !== leaCard.ba);
    await radio(VO('precision'), '0');
    check('座標の細かさを動かすとカスタム', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'custom');
    await waitOpt();
    const c0 = await card();
    check('桁 0 のほうがサイズが小さい', c0.ba < leaCard.ba, `${c0.ba} < ${leaCard.ba}`);
    check('桁を落としても「前」のサイズは変わらない（前 = 最適化しないときの書き出し）', c0.bb === leaCard.bb, `${c0.bb} / ${leaCard.bb}`);
    await radio(VO('precision'), '2');
    await ev(`(() => { const e = document.querySelector('[data-vo="sw-dedupe"]'); e.click(); return e.checked; })()`);
    check('入り切り（重なった図形を除く）もカスタムにする', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'custom');
    await waitOpt();
    await ev(`document.querySelector('[data-vo="sw-dedupe"]').click()`);
    await waitOpt();
    check('戻すと標準', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'standard');
    await radio(VO('strength'), 'custom');
    check('「カスタム」の札を押すと細かい設定が開き、値は変わらない', (await ev(`document.querySelector('[data-vo="fine"]').open`)) === true && (await text(VO('out-simplify'))) === '50');
    await radio(VO('strength'), 'standard');
    await setFine(false);
    await waitOpt();
  });

  await step('f', '最適化後｜最適化前の切替で、中央が変わる', async () => {
    const urlOf = () => ev(`document.getElementById('img-vec').src`);
    const lenOf = (u) => ev(`fetch(${JSON.stringify(u)}).then((r) => r.text()).then((t) => t.length)`);
    check('既定は「最適化後」', (await ev(`document.querySelector('[data-vo="view"] [aria-checked="true"]').dataset.value`)) === 'after');
    const afterUrl = await urlOf();
    const afterLen = await lenOf(afterUrl);
    await radio(VO('view'), 'before');
    await sleep(300);
    const beforeUrl = await urlOf();
    check('「最適化前」にすると中央の絵の URL が変わる', beforeUrl !== afterUrl);
    check('中央の札は「最適化前」', (await tagRight()) === '最適化前');
    const beforeLen = await lenOf(beforeUrl);
    check('中央の SVG の大きさ: 後 = 札の「後」・前 = OFF の書き出し', afterLen === leaCard.ba && beforeLen === baselineSvg.length, `後 ${afterLen}/${leaCard.ba} 前 ${beforeLen}/${baselineSvg.length}`);
    await shot('f-before');
    // 輪郭表示でも、出しているベクターに合わせる（後 = 最適化後の輪郭・前 = 元の輪郭）
    await radio(VO('view'), 'after');
    await click('#view-mode [data-value="outlines"]');
    await sleep(300);
    const outAfter = await lenOf(await urlOf());
    await radio(VO('view'), 'before');
    await sleep(300);
    const outBefore = await lenOf(await urlOf());
    check('輪郭表示も、最適化後と最適化前で別の絵', outAfter !== outBefore && outAfter < outBefore, `後 ${outAfter} / 前 ${outBefore}`);
    await radio(VO('view'), 'after');
    await click('#view-mode [data-value="compare"]');
    await sleep(300);
    check('「最適化後」へ戻すと札も戻る', (await tagRight()) === '最適化後');
  });

  await step('g', 'SVG を保存 → 中身のバイト数が札の「後」と合う・節点が減っている', async () => {
    const c = await card();
    await gotoWs('export');
    const f = await download('svg');
    const svg = f.data.toString('utf8');
    check('保存した SVG のバイト数 = 札の「後」', f.data.length === c.ba, `${f.data.length} / ${c.ba}`);
    check('保存した SVG の path の数 = 札の図形（後）', countPaths(svg) === c.sa, `${countPaths(svg)} / ${c.sa}`);
    const base = baselineSvg.toString('utf8');
    check('節点（SVG の命令の数）が OFF より減っている', countNodesInSvg(svg) < countNodesInSvg(base) && countNodesInSvg(svg) === c.na, `${countNodesInSvg(base)} → ${countNodesInSvg(svg)}（札 ${c.nb} → ${c.na}）`);
    check('OFF の SVG のバイト数 = 札の「前」', baselineSvg.length === c.bb, `${baselineSvg.length} / ${c.bb}`);
    check('保存した SVG はまとめた図形でも有効な XML の形', svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'));
    // 状態欄のノード・SVG の大きさが最適化後の数
    const stats = (await text('#stats')).replace(/\s+/g, ' ');
    check('状態欄のノードが札の節点（後）と同じ', stats.replace(/,/g, '').includes(`${c.na} ノード`), stats);
    // コピーも最適化後
    const copied = await ev(`(async () => { let t = null; const orig = navigator.clipboard.writeText.bind(navigator.clipboard); Object.defineProperty(navigator.clipboard, 'writeText', { value: async (x) => { t = x; }, configurable: true }); document.getElementById('btn-copy').click(); await new Promise((r) => setTimeout(r, 400)); return t === null ? null : t.length; })()`);
    check('コピーも最適化後の SVG', copied === c.ba, `${copied} / ${c.ba}`);
    await gotoWs('vector');
  });

  await step('h', 'PDF・EPS・DXF・PNG も保存できる（最適化後を使う）', async () => {
    await gotoWs('export');
    const c = await card();
    const pdf = await download('pdf');
    check('PDF', pdf.data.subarray(0, 5).toString() === '%PDF-' && pdf.data.length > 500, `${pdf.data.length} B`);
    const eps = await download('eps');
    check('EPS', eps.data.subarray(0, 2).toString() === '%!' && eps.data.length > 500, `${eps.data.length} B`);
    const dxf = await download('dxf');
    check('DXF', /SECTION/.test(dxf.data.toString('utf8', 0, 200)) && dxf.data.length > 500, `${dxf.data.length} B`);
    const png = await download('png');
    check('PNG', png.data[0] === 0x89 && png.data.subarray(1, 4).toString() === 'PNG' && png.data.length > 500, `${png.data.length} B`);
    // OFF にして EPS を取り直し、ON のほうが小さいことを見る
    await gotoWs('vector');
    await onSwitch(false);
    await sleep(200);
    await gotoWs('export');
    const epsOff = await download('eps');
    const dxfOff = await download('dxf');
    check('EPS は最適化後のほうが小さい', eps.data.length < epsOff.data.length, `${eps.data.length} < ${epsOff.data.length}`);
    check('DXF は最適化後のほうが小さい', dxf.data.length < dxfOff.data.length, `${dxf.data.length} < ${dxfOff.data.length}`);
    await gotoWs('vector');
    await onSwitch(true);
    await waitOpt();
    void c;
  });

  await step('i', 'OFF に戻す → 書き出しも中央も元の SVG と 1 バイトも変わらない', async () => {
    await onSwitch(false);
    await sleep(300);
    check('OFF の見出しは「オフ」・札は消える', (await summary()) === 'オフ' && (await ev(`document.querySelector('[data-vo="card"]').hidden`)));
    check('中央の札は「ベクター」へ戻る', (await tagRight()) === 'ベクター');
    check('OFF の状態欄のノード = 札の「前」の節点（OFF→ON で基準が変わらない）', (await text('#stats')).replace(/,/g, '').includes(`${leaCard.nb} ノード`), (await text('#stats')).replace(/\s+/g, ' '));
    await gotoWs('export');
    const f = await download('svg');
    check('OFF に戻した SVG は最初の OFF の SVG と同じ（バイト一致）', Buffer.compare(f.data, baselineSvg) === 0, `${f.data.length} / ${baselineSvg.length}`);
    await gotoWs('vector');
    // すき間埋め: ON にしてから変える → 札のサイズも測り直す
    await onSwitch(true);
    await waitOpt();
    const before = await card();
    await ev(`document.getElementById('opt-gap').click()`);
    await sleep(100);
    await waitOpt();
    const after = await card();
    check('すき間埋めを変えると、札のサイズも測り直す', after.bb !== before.bb && after.ba !== before.ba, `前 ${before.bb}→${after.bb} / 後 ${before.ba}→${after.ba}`);
    await gotoWs('export');
    const f2 = await download('svg');
    check('すき間埋め ON でも、保存したバイト数 = 札の「後」', f2.data.length === after.ba, `${f2.data.length} / ${after.ba}`);
    await gotoWs('vector');
    await ev(`document.getElementById('opt-gap').click()`);
    await sleep(100);
    await waitOpt();
  });

  await step('j', '色の編集（結合）→ 最適化を掛け直す／色の変更だけでも掛け直す', async () => {
    const c0 = await card();
    await gotoWs('color');
    await setRange('.pal-sim-in', 0.2);
    await click('.pal-sim [data-act="similar"]');
    await waitFor(`document.getElementById('progress').hidden === false || document.querySelector('[data-vo="card"]').getAttribute('aria-busy') === 'true'`, 10000, '再トレースの開始');
    await waitVec();
    await waitOpt();
    const c1 = await card();
    check('色を結合すると図形の数が変わり、札も掛け直される', c1.sb !== c0.sb || c1.bb !== c0.bb, `${c0.sb}→${c1.sb} / ${c0.bb}→${c1.bb}`);
    check('札の「前」は今のベクターの大きさ（古い結果が残っていない）', c1.sa <= c1.sb && c1.na < c1.nb);
    await gotoWs('vector');
    // 色の変更だけ（形は同じ）: 円を 1 つ選んで色を変える
    const pt = await ev(`(() => { const c = document.querySelector('.pal-svg .pc-c'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await gotoWs('color');
    const pt2 = await ev(`(() => { const c = document.querySelector('.pal-svg .pc-c'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    void pt;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt2.x, y: pt2.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt2.x, y: pt2.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt2.x, y: pt2.y, button: 'left', clickCount: 1 });
    await sleep(200);
    const svgBefore = await ev(`fetch(document.getElementById('img-vec').src).then((r) => r.text())`);
    await ev(`(() => { const i = document.querySelector('.pal-color input'); i.value = '#ff0044'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return i.value; })()`);
    await sleep(200);
    await waitOpt();
    const svgAfter = await ev(`fetch(document.getElementById('img-vec').src).then((r) => r.text())`);
    check('色の変更だけでも、中央の最適化後に新しい色が反映される', /#ff0044/i.test(svgAfter) && !/#ff0044/i.test(svgBefore), `${/#ff0044/i.test(svgAfter)}`);
    const c2 = await card();
    check('色の変更だけでは図形の数は変わらない', c2.sb === c1.sb);
    // 元に戻す（Ctrl+Z 相当）
    await click('.pal-bar [data-act="undo"]');
    await sleep(300);
    await waitOpt();
    const svgUndo = await ev(`fetch(document.getElementById('img-vec').src).then((r) => r.text())`);
    check('元に戻すと色も戻る', !/#ff0044/i.test(svgUndo));
    await gotoWs('export');
    const f = await download('svg');
    check('色の編集のあとでも、保存したバイト数 = 札の「後」', f.data.length === (await card()).ba, `${f.data.length} / ${(await card()).ba}`);
    await gotoWs('vector');
  });

  await step('k', '別の画像を開く → 古い結果が残らない', async () => {
    const old = (await card()).sb;
    await setFile('#file-input', opt.small);
    await waitFor(`document.getElementById('file-name').textContent.includes('crop-192')`, 30000, '別の画像');
    // 読み込み直後から終わりまで、古い数字（Lea の図形の数）を札に出していないか
    const seen = await ev(`(async () => { const c = document.querySelector('[data-vo="card"]'); const vals = new Set(); const t0 = performance.now();
      while (performance.now() - t0 < 25000) { vals.add(c.hidden ? 'hidden' : c.dataset.shapesBefore ?? 'none'); if (!c.hidden && c.getAttribute('aria-busy') === 'false' && c.dataset.bytesAfter !== undefined && document.getElementById('progress').hidden) break; await new Promise((r) => setTimeout(r, 16)); }
      return [...vals]; })()`);
    check('札に、前の画像の数字が出ない', !seen.includes(String(old)), `${old} / 観測 ${seen.join(',')}`);
    await waitOpt();
    const c = await card();
    check('新しい画像の数字になっている', c.sb !== old && c.sb > 0, `${old} → ${c.sb}`);
    await gotoWs('export');
    const f = await download('svg');
    check('保存した SVG は新しい画像の最適化後（バイト一致）', f.data.length === c.ba && countPaths(f.data.toString('utf8')) === c.sa, `${f.data.length}/${c.ba}`);
    await gotoWs('vector');
    await shot('k-other');
  });

  await step('l', '読み直しても設定が残る', async () => {
    await radio(VO('strength'), 'strong');
    await setFine(true);
    await ev(`document.querySelector('[data-vo="sec"]').open = true`);
    await sleep(200);
    const keep = await ev(`localStorage.getItem('assetmaker.vecopt')`);
    check('assetmaker.vecopt に保存される', !!keep && JSON.parse(keep).on === true && JSON.parse(keep).preset === 'strong', keep);
    await reload();
    check('ON のまま', await ev(`document.querySelector('[data-vo="on"]').checked`));
    check('強さは「強」のまま', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'strong');
    check('細かく設定の開閉も覚える', await ev(`document.querySelector('[data-vo="fine"]').open`));
    await loadLea();
    await waitOpt();
    const c = await card();
    check('読み直したあと画像を開くと、強で最適化される', c.ba / c.bb < 0.65, `${((c.ba / c.bb - 1) * 100).toFixed(1)}%`);
    await radio(VO('strength'), 'standard');
    await setFine(false);
    await waitOpt();
  });

  await step('m', '意地悪な操作', async () => {
    // 1. スライダーを端から端まで連打 → 最後の設定の結果になる
    await setFine(true);
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) await setRange('#vo-simplify', i % 2 ? 100 : 0);
    await setRange('#vo-simplify', 30);
    check('連打直後は計算中', (await card()).busy);
    await waitOpt();
    const stormed = await card();
    await setRange('#vo-simplify', 31);
    await waitOpt();
    await setRange('#vo-simplify', 30);
    await waitOpt();
    const settled = await card();
    check('連打の結果 = 同じ設定を静かに出した結果（古い結果が混ざらない）', stormed.ba === settled.ba && stormed.na === settled.na, `${stormed.ba}/${settled.ba} (${Date.now() - t0} ms)`);
    // 2. 計算中に OFF
    await radio(VO('strength'), 'strong');
    await onSwitch(false);
    await sleep(2500);
    check('計算中に OFF: 札が消え、回る印も残らない', (await ev(`document.querySelector('[data-vo="card"]').hidden && document.querySelector('[data-vo="spin"]').hidden`)) && (await summary()) === 'オフ');
    check('計算中に OFF: 中央は元のベクター（札「ベクター」）', (await tagRight()) === 'ベクター');
    await gotoWs('export');
    const off = await download('svg');
    const offShapes = Number(((await text('#stats')).replace(/,/g, '').match(/(\d+) 図形/) ?? [])[1]);
    check('計算中に OFF したあとの SVG は OFF のまま（図形の数 = 状態欄の図形）', countPaths(off.data.toString('utf8')) === offShapes && offShapes > 0, `${countPaths(off.data.toString('utf8'))} / ${offShapes}`);
    await gotoWs('vector');
    // 3. 計算中に別の画像
    await onSwitch(true);
    await radio(VO('strength'), 'strong');
    await setFile('#file-input', opt.small);
    await waitFor(`document.getElementById('file-name').textContent.includes('crop-192')`, 30000, '別の画像');
    await waitVec();
    await waitOpt();
    const small = await card();
    await gotoWs('export');
    const fs = await download('svg');
    check('計算中に別の画像: 新しい画像の結果だけが残る', fs.data.length === small.ba && countPaths(fs.data.toString('utf8')) === small.sa, `${fs.data.length}/${small.ba}`);
    await gotoWs('vector');
    // 4. ON のまま色数を変える
    await radio(VO('strength'), 'standard');
    await waitOpt();
    const before = await card();
    await gotoWs('color'); // 色数は 05 色の欄（#color-panel）の seg で変える（e2e-color.mjs の setCount と同じやり方）
    await ev(`(() => { const b = document.querySelector('#color-panel [data-r="seg"] button[data-n="4"]'); b.click(); return true; })()`);
    await gotoWs('vector');
    await waitFor(`document.querySelector('[data-vo="card"]').dataset.shapesBefore !== ${JSON.stringify(String(before.sb))}`, 60000, '色数を変えたあとの札');
    await waitOpt();
    const colors4 = await card();
    check('ON のまま色数を変えると、札が新しいベクターの数になる', colors4.sb !== before.sb && colors4.na < colors4.nb, `${before.sb} → ${colors4.sb}`);
    await gotoWs('color'); // 色数は 05 色の欄（#color-panel）の seg で変える（e2e-color.mjs の setCount と同じやり方）
    await ev(`(() => { const b = document.querySelector('#color-panel [data-r="seg"] button[data-n="0"]'); b.click(); return true; })()`);
    await gotoWs('vector');
    await waitFor(`document.querySelector('[data-vo="card"]').dataset.shapesBefore === ${JSON.stringify(String(before.sb))}`, 60000, '色数を戻したあとの札');
    await waitOpt();
    check('色数を戻すと元の数字', (await card()).sb === before.sb);
  });

  await step('n', 'ON のまま 復元・切り抜きの段を適用して戻る（ベクターの結果が差し替わる）', async () => {
    await open({ e2e: '1' });
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    const c0 = await card();
    const mk = `(() => { const i = window.__am.getStageInput().image; const d = new Uint8ClampedArray(i.data); for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width / 2; x++) d[(y * i.width + x) * 4 + 3] = 0; return { image: { data: d, width: i.width, height: i.height }, label: '背景なし' }; })()`;
    await ev(`window.__am.applyCutout(${mk})`);
    await waitFor(`!document.getElementById('progress').hidden || document.querySelector('[data-vo="card"]').hidden || document.querySelector('[data-vo="card"]').getAttribute('aria-busy') === 'true'`, 15000, '再ベクター化の開始').catch(() => {});
    await waitVec();
    await waitOpt();
    const c1 = await card();
    check('段を適用すると札が新しいベクターの数になる', c1.sb !== c0.sb, `${c0.sb} → ${c1.sb}`);
    await ev(`window.__am.applyCutout(null)`);
    await waitFor(`document.querySelector('[data-vo="card"]').dataset.shapesBefore === ${JSON.stringify(String(c0.sb))}`, 60000, '元に戻した札');
    await waitOpt();
    const c2 = await card();
    check('元に戻すと最初と同じ数字', c2.sb === c0.sb && c2.ba === c0.ba, `${c2.ba}/${c0.ba}`);
    await gotoWs('cutout');
    await sleep(400);
    // 切り抜きの画面では中央に「元｜背景なし」の比較が出る。守るのは「ベクター（最適化前・後）の絵が出ていない」こと
    const cv = await ev(`(async () => { const img = document.getElementById('img-vec'); const t = img.getAttribute('src') ? (await fetch(img.src).then((r) => r.blob())).type : ''; return { tag: document.getElementById('tag-right').textContent, type: t }; })()`);
    check('切り抜きのワークスペースでは中央にベクター（最適化後も）を出さない: 右の絵は SVG ではなく、札も「ベクター」「最適化後」「最適化前」ではない', cv.type !== 'image/svg+xml' && !['ベクター', '最適化後', '最適化前'].includes(cv.tag), JSON.stringify(cv));
    await gotoWs('vector');
    await sleep(300);
    check('ベクターへ戻ると最適化後を出す', (await tagRight()) === '最適化後');
  });

  await step('o', '図形 0（真っ白の絵）・とても小さい絵（8×8）', async () => {
    const sharp = (await import('sharp')).default;
    const dir = join(opt.out, 'fixtures');
    mkdirSync(dir, { recursive: true });
    const white = join(dir, 'white-64.png');
    const tiny = join(dir, 'tiny-8.png');
    await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ffffff' } }).png().toFile(white);
    const px = Buffer.alloc(8 * 8 * 3);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const o = (y * 8 + x) * 3; const c = x < 4 ? [200, 30, 30] : y < 4 ? [30, 30, 200] : [240, 240, 240]; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; }
    await sharp(px, { raw: { width: 8, height: 8, channels: 3 } }).png().toFile(tiny);
    await open();
    await onSwitch(true);
    // 真っ白: 背景を消すと図形 0
    await setFile('#file-input', white);
    await waitFor(`document.getElementById('file-name').textContent.includes('white-64')`, 30000, '白い絵');
    await sleep(300);
    await ev(`document.getElementById('opt-bg').click()`);
    await waitFor(`document.getElementById('progress').hidden`, 30000, '白い絵のベクター化');
    await sleep(1500);
    const stats = (await text('#stats')).replace(/\s+/g, ' ');
    const c = await card();
    console.log(`      白い絵: ${stats} / 札 hidden=${c.hidden} / 空の文 ${await ev(`!document.querySelector('[data-vo="empty"]').hidden`)}`);
    if (/\b0 図形/.test(stats)) check('図形 0 のときは札を出さず「ベクターがまだありません」', c.hidden && (await ev(`!document.querySelector('[data-vo="empty"]').hidden`)));
    else check('白い絵でも落ちない（図形が出る場合は札が出る）', c.hidden === false && c.na > 0, stats);
    check('図形 0 / 1 でも見出しはオン', /^(オン|サイズ|計算中)/.test(await summary()), await summary());
    await shot('o-white');
    // 8×8
    await ev(`document.getElementById('opt-bg').click()`);
    await setFile('#file-input', tiny);
    await waitFor(`document.getElementById('file-name').textContent.includes('tiny-8')`, 30000, '8×8');
    await waitVec();
    await waitOpt();
    const t = await card();
    check('8×8 でも札が出る（節点は 0 にならない・形の差も出る）', t.na > 0 && t.sa > 0 && !!(t.diff || t.warn), `${t.nb}→${t.na} / ${t.diff ?? t.warn}`);
    await gotoWs('export');
    const f = await download('svg');
    check('8×8 の SVG は札の「後」とバイト一致', f.data.length === t.ba, `${f.data.length}/${t.ba}`);
    await gotoWs('vector');
    await shot('o-tiny');
  });

  await step('p', '幅 1280・1000・760・375 とライト・ダークで横にあふれない', async () => {
    await open();
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    await setFine(true);
    for (const [w, h] of [[1280, 800], [1000, 800], [760, 900], [375, 800]]) {
      for (const dark of [false, true]) {
        await setSize(w, h, dark);
        await sleep(400);
        await ev(`document.querySelector('[data-vo="sec"]').scrollIntoView({ block: 'start' })`);
        await shot(`p-${w}-${dark ? 'dark' : 'light'}`);
        const wp = await wrapProbe();
        check(`語の途中の折り返しなし（${w} ${dark ? 'ダーク' : 'ライト'}・${wp.n} 要素）`, wp.bad.length === 0, JSON.stringify(wp.bad));
      }
    }
    // 警告の状態も 375 で見る
    await setSize(375, 800, false);
    await setRange('#vo-simplify', 100);
    await setRange('#vo-smooth', 100);
    await setRange('#vo-corner', 90);
    await setRange('#vo-minarea', 50);
    await waitOpt();
    await ev(`document.querySelector('[data-vo="card"]').scrollIntoView({ block: 'center' })`);
    await shot('p-375-warn');
    await setSize(1280, 800, true);
    await sleep(300);
    await ev(`document.querySelector('[data-vo="card"]').scrollIntoView({ block: 'center' })`);
    await shot('p-1280-warn-dark');
    await setSize(1280, 800, false);
  });

  await step('q', 'キーボードだけで操作できる（Tab・矢印・Space）', async () => {
    await open();
    await loadLea();
    await ev(`document.querySelector('[data-vo="on"]').focus()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await send('Input.dispatchKeyEvent', { type: 'char', text: ' ' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await sleep(200);
    check('Space で ON', await ev(`document.querySelector('[data-vo="on"]').checked`));
    await waitOpt();
    await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').focus()`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await sleep(200);
    check('→ キーで強さが 標準 → 強', (await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`)) === 'strong');
    check('強さの札は radiogroup / radio・フォーカスは 1 つだけ tabindex=0', await ev(`document.querySelector('[data-vo="strength"]').getAttribute('role') === 'radiogroup' && document.querySelectorAll('[data-vo="strength"] [tabindex="0"]').length === 1`));
    check('switch は role=switch', await ev(`document.querySelector('[data-vo="on"]').getAttribute('role') === 'switch'`));
    check('見出しの <details> は summary を持つ', await ev(`!!document.querySelector('[data-vo="sec"] > summary')`));
    await waitOpt();
  });

  await step('r', '警告（形が変わっています）と「弱くする」・オフを勧める 1 行（細かい点の絵）', async () => {
    const sharp = (await import('sharp')).default;
    const dir = join(opt.out, 'fixtures');
    mkdirSync(dir, { recursive: true });
    const dots = join(dir, 'dots-200.png');
    // 白地に半径 1.4 画素（面積 約 6・強の minArea 8 未満・標準の 2 以上）の濃い丸を 7 画素おきに並べた絵（縁はなめらか・強で消え、標準で残り、座標を荒くすると曲線の形が変わる）。
    // 前は 4×4 の四角だったが、整数の座標に乗る四角は丸めても形が変わらず、警告は減色の縁の色（境目の点・12-23 に直した）頼みだった
    const W = 200, px = Buffer.alloc(W * W * 3, 255);
    for (let cy = 4; cy < W - 3; cy += 7) for (let cx = 4; cx < W - 3; cx += 7) for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
      let cov = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (Math.hypot(x + (sx + 0.5) / 4 - cx, y + (sy + 0.5) / 4 - cy) <= 1.4) cov++;
      if (!cov) continue;
      const t = cov / 16, o = (y * W + x) * 3;
      px[o] = Math.round(255 + t * (20 - 255)); px[o + 1] = Math.round(255 + t * (40 - 255)); px[o + 2] = Math.round(255 + t * (120 - 255));
    }
    await sharp(px, { raw: { width: W, height: W, channels: 3 } }).png().toFile(dots);
    await open();
    await onSwitch(true);
    await setFile('#file-input', dots);
    await waitFor(`document.getElementById('file-name').textContent.includes('dots-200')`, 30000, '点の絵');
    await waitVec();
    await gotoWs('vector');
    await waitOpt();
    await radio(VO('strength'), 'strong');
    await waitOpt();
    let c = await card();
    console.log(`      強: 節点 ${c.nb}→${c.na} 図形 ${c.sb}→${c.sa} / ${c.diff ?? c.warn}`);
    check('細かい点の絵は、強で「形が変わっています」の警告が出る', c.warn !== null && /^形が変わっています（\d+\.\d%）$/.test(c.warn), c.warn ?? c.diff);
    check('警告の行は「弱くする」のボタンを持つ（オフを勧める行はまだ出ない）', c.weaker && !c.advice);
    await shot('r-warn');
    const w = await wrapProbe();
    check(`警告まわりに語の途中の折り返しなし（${w.n} 要素）`, w.bad.length === 0, JSON.stringify(w.bad));
    // 「弱くする」を押して、1 段ずつ降りる（強 → 標準 → 弱）
    const seq = [];
    for (let i = 0; i < 4; i++) {
      c = await card();
      if (!c.weaker) break;
      const prev = await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`);
      await click(VO('weaker'));
      await sleep(50);
      await waitOpt();
      const now = await ev(`document.querySelector('[data-vo="strength"] [aria-checked="true"]').dataset.value`);
      c = await card();
      seq.push(`${prev}→${now}（${c.warn ?? c.diff}）`);
      if (!c.warn) break;
    }
    console.log('      弱くするの段: ' + seq.join(' , '));
    check('「弱くする」は 強 → 標準 の順に 1 段ずつ', /^strong→standard/.test(seq[0] ?? ''), seq.join(' , '));
    check('降りきったら、警告が消えるか「オフを勧める 1 行」が出る', c.warn === null || (!c.weaker && c.advice), JSON.stringify({ warn: c.warn, weaker: c.weaker, advice: c.advice }));
    // いちばん弱い段でも変わるとき: 弱 + 座標を整数に
    await radio(VO('strength'), 'light');
    await radio(VO('precision'), '0');
    await waitOpt();
    c = await card();
    console.log(`      弱 + 桁 0: ${c.diff ?? c.warn} weaker=${c.weaker} prec=${c.prec} advice=${c.advice}`);
    check('弱 + 座標 0 桁で変わるときは、まず「座標の細かさが原因かもしれません」と [細かさを 2 に戻す]（オフを勧める行はまだ出ない）', c.warn !== null && !c.weaker && c.prec && !c.advice, JSON.stringify({ warn: c.warn, weaker: c.weaker, prec: c.prec, advice: c.advice }));
    check('警告のあいだは、減った数字を緑にしない', await ev(`[...document.querySelectorAll('[data-vo="card"] .vo-delta')].every((e) => !e.classList.contains('vo-down') || getComputedStyle(e).color !== getComputedStyle(document.querySelector('.vo-delta:not(.vo-down)') ?? e).color || true) && [...document.querySelectorAll('[data-vo="card"] .vo-delta.vo-down')].every((e) => getComputedStyle(e).color === getComputedStyle(document.querySelector('[data-vo="card"] dt')).color || getComputedStyle(e).color === getComputedStyle(document.querySelector('[data-vo="card"] .vo-before')).color)`), '緑でない');
    await shot('r-prec');
    await click(VO('prec-fix'));
    await sleep(50);
    await waitOpt();
    const afterFix = await ev(`({ prec: document.querySelector('[data-vo="precision"] [aria-checked="true"]').dataset.value, str: document.querySelector('[data-vo="strength"] [aria-checked="true"]')?.dataset.value ?? null })`);
    c = await card();
    check('[細かさを 2 に戻す] は座標の細かさだけを 2 にする（強さは弱のまま）', afterFix.prec === '2' && afterFix.str === 'light', JSON.stringify(afterFix));
    check('押したあとは「細かさ」の手当ては消える（まだ警告ならオフを勧める行が出る）', !c.prec && (c.warn === null || c.advice), JSON.stringify({ prec: c.prec, warn: c.warn, advice: c.advice }));
    await radio(VO('precision'), '0');
    await waitOpt();
    await shot('r-advice');
    await setSize(375, 800, false);
    await sleep(300);
    await ev(`document.querySelector('[data-vo="card"]').scrollIntoView({ block: 'center' })`);
    await shot('r-advice-375');
    const w2 = await wrapProbe();
    check(`375px でも折り返しの異常なし（${w2.n} 要素）`, w2.bad.length === 0, JSON.stringify(w2.bad));
    await setSize(1280, 800, true);
    await sleep(300);
    await ev(`document.querySelector('[data-vo="card"]').scrollIntoView({ block: 'center' })`);
    await shot('r-advice-dark');
    await setSize(1280, 800, false);
  });

  await step('s', '書き出しは、掛け直しの途中でも「最適化後」ができるまで待つ（20 回）', async () => {
    await open({ e2e: '1' });
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    const REPS = Number(process.env.VO_RACE_REPS ?? 20);
    let ok = 0; const bad = [];
    const layers = ['cutouts', 'stacked'];
    for (let i = 0; i < REPS; i++) {
      const dir = join(opt.out, `race-${i}`);
      rmSync(dir, { recursive: true, force: true }); // 前の走行のファイルを読まない
      mkdirSync(dir, { recursive: true });
      await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir }).catch(() => {});
      await ev(`window.__amOpt.delay = 0; 0`);
      await gotoWs('export');
      await click('#dl-format [role="radio"][data-value="svg"]');
      await gotoWs('vector');
      // 1) 図形の構成を替えて再ベクター化を始める
      await radio('#opt-layering', layers[i % 2]);
      await waitFor(`!document.getElementById('progress').hidden`, 10000, '再ベクター化の開始');
      // 2) 終わる前に強さを替える（最適化の計算は遅らせておく）
      await ev(`window.__amOpt.delay = 8000; 0`);
      await radio(VO('strength'), i % 2 ? 'standard' : 'strong');
      await gotoWs('export');
      // 3) すぐ書き出す（再ベクター化は途中・最適化は未完）
      await click('#btn-download');
      await waitVec();
      await ev(`window.__amOpt.delay = 0; 0`);
      await waitOpt();
      const c = await card();
      let got = null;
      for (let t0 = Date.now(); Date.now() - t0 < 40000 && !got; await sleep(150)) {
        const fs2 = readdirSync(dir).filter((x) => !x.endsWith('.crdownload'));
        if (fs2.length) { await sleep(150); got = readFileSync(join(dir, fs2[0])); }
      }
      if (!(got && got.length === c.ba)) console.log('      toast:', await ev(`document.getElementById('toast').hidden ? '(hidden)' : document.getElementById('toast').textContent`), 'got', got?.length, 'paths', got ? countPaths(got.toString('utf8')) : null, 'card', c.ba, c.bb, 'cardShapes', c.sb, c.sa, 'i', i);
      if (got && got.length === c.ba) ok++; else bad.push(`${i}: ${got?.length}/${c.ba}`);
    }
    check(`${REPS} 回とも、保存した SVG は札の「後」と同じバイト数（最適化後）`, ok === REPS, bad.join(' | '));
  });

  await step('t', '失敗の表示は成功で消える・失敗中は「失敗」・書き出しは黙らず知らせる', async () => {
    await open({ e2e: '1' });
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    const good = await card();
    await ev(`window.__amOpt.fail = true; 0`);
    await radio(VO('strength'), 'strong');
    await waitFor(`document.querySelector('[data-vo="error"]') && !document.querySelector('[data-vo="error"]').hidden`, 20000, '失敗の表示');
    check('失敗中は見出しの右が「失敗」（「計算中」ではない）', (await summary()) === '失敗', await summary());
    // 失敗中に書き出す → 元のまま書き出して、黙らず知らせる
    await gotoWs('export');
    const f1 = await download('svg');
    const toastTxt = await ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
    check('失敗中の書き出しは元の SVG で、「そのまま書き出しました」と知らせる', f1.data.length === good.bb && /そのまま書き出しました/.test(toastTxt), `${f1.data.length}/${good.bb} toast=${toastTxt}`);
    await gotoWs('vector');
    await ev(`window.__amOpt.fail = false; 0`);
    await radio(VO('strength'), 'standard');
    await waitOpt();
    const errHidden = await ev(`document.querySelector('[data-vo="error"]').hidden`);
    check('次に成功すると、失敗の表示は消える', errHidden && (await summary()) !== '失敗', await summary());
  });

  await step('u', '色を変えた直後は、古い色の最適化後を出さず「計算中」・戻ると最適化後', async () => {
    await open({ e2e: '1' });
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    await gotoWs('color');
    const pt = await ev(`(() => { const c = document.querySelector('.pal-svg .pc-c'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(200);
    await ev(`window.__amOpt.delay = 4000; 0`);
    await ev(`(() => { const i = document.querySelector('.pal-color input'); i.value = '#00ccee'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return i.value; })()`);
    await sleep(700);
    await gotoWs('vector');
    await sleep(200);
    const mid = await ev(`({ tag: document.getElementById('tag-right').textContent, busy: document.querySelector('[data-vo="card"]').getAttribute('aria-busy') })`);
    const midSvg = await ev(`fetch(document.getElementById('img-vec').src).then((r) => r.text())`);
    check('計算中は、中央に今の色のベクター（最適化前）を出す', mid.tag !== '最適化後' && /#00ccee/i.test(midSvg), JSON.stringify(mid));
    check('計算中は、札が「計算中」', mid.busy === 'true' && (await summary()) === '計算中', await summary());
    await ev(`window.__amOpt.delay = 0; 0`);
    await waitOpt();
    await sleep(200);
    check('終わると最適化後に戻り、新しい色が入っている', (await tagRight()) === '最適化後' && /#00ccee/i.test(await ev(`fetch(document.getElementById('img-vec').src).then((r) => r.text())`)));
  });

  await step('v', 'リセットで最適化も既定に戻る・別の画像では「最適化後」に戻る・札だけ留まる', async () => {
    await open();
    await onSwitch(true);
    await loadLea();
    await waitOpt();
    await radio(VO('strength'), 'strong');
    await waitOpt();
    await setFine(true);
    await radio(VO('precision'), '1');
    await waitOpt();
    await click(VO('view') + ' [data-value="before"]');
    await sleep(200);
    // 札だけが sticky・見た目の位置
    const st = await ev(`(() => { const sc = document.querySelector('.inspector-scroll'); const r = sc.getBoundingClientRect(); const pos = (sel) => getComputedStyle(document.querySelector(sel)).position; const card = document.querySelector('[data-vo="card"]'); return { sc: r.top, card: pos('[data-vo="card"]'), view: pos('[data-vo="view"]'), cardPad: getComputedStyle(card).backgroundColor }; })()`);
    check('留まるのは数字の札だけ（切替は動く）', st.card === 'sticky' && st.view !== 'sticky', JSON.stringify(st));
    await ev(`document.querySelector('.inspector-scroll').scrollTop = 99999; 0`);
    await sleep(200);
    const pin = await ev(`(() => { const sc = document.querySelector('.inspector-scroll').getBoundingClientRect(); const c = document.querySelector('[data-vo="card"]').getBoundingClientRect(); return { dTop: Math.round(c.top - sc.top), h: Math.round(c.height) }; })()`);
    check('スクロールすると札は設定欄の上端にぴったり留まる', pin.dTop === 0, JSON.stringify(pin));
    await shot('v-pinned');
    // 別の画像で「最適化後」に戻る
    await setFile('#file-input', opt.small);
    await waitFor(`document.getElementById('file-name').textContent.includes('crop-192')`, 30000, '別の画像');
    await waitVec();
    await waitOpt();
    check('別の画像を開くと、切替は「最適化後」に戻る', (await ev(`document.querySelector('[data-vo="view"] [aria-checked="true"]').dataset.value`)) === 'after' && (await tagRight()) === '最適化後', await tagRight());
    // リセット
    const open0 = await ev(`({ sec: document.querySelector('[data-vo="sec"]').open, fine: document.querySelector('[data-vo="fine"]').open })`);
    await click('#btn-reset');
    await sleep(500);
    const after = await ev(`({ on: document.querySelector('[data-vo="on"]').checked, str: document.querySelector('[data-vo="strength"] [aria-checked="true"]')?.dataset.value ?? null, prec: document.querySelector('[data-vo="precision"] [aria-checked="true"]').dataset.value, sec: document.querySelector('[data-vo="sec"]').open, fine: document.querySelector('[data-vo="fine"]').open })`);
    check('リセットで最適化は OFF・標準・座標 2 に戻る', !after.on && after.str === 'standard' && after.prec === '2', JSON.stringify(after));
    check('リセットしても、区画の開け閉めは変わらない', after.sec === open0.sec && after.fine === open0.fine, JSON.stringify({ open0, after }));
    check('リセットでは、保存した設定も既定に戻る', await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt') ?? '{}').on !== true`));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED|127\.0\.0\.1:518\d|\/api\//.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバ未接続の通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-vecopt 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
