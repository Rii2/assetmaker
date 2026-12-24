// レイヤーワークスペース（Phase 2）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。
//
//   node scripts/e2e-layers.mjs --url http://127.0.0.1:5192/ --ai-url http://127.0.0.1:5183 --out-dir C:\tmp\e2e [--steps a,b,c] [--ai-off]
//
// 通常は a〜s・z を流す（AI サーバが動いていること）。--ai-off は AI の無い preview（ASSETMAKER_AI=off）に対して、
// AI 以外が動き AI の札が選べないことを見る（--ai-url は誰もいない所へ向ける）。
// 素材: tests/fixtures/layers/painted.psd（640×640）と lea-layers.psd（1300×1300・26 枚）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeCanvas, readPsd } from 'ag-psd';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Node には canvas が無い。ag-psd は画素を ImageData で読むだけなので、中身の無い canvas を渡す（サムネイル・合成画像は読まない）。
const mkImage = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
initializeCanvas((w, h) => ({ width: w, height: h, getContext: () => ({ createImageData: mkImage, putImageData() {}, getImageData: (x, y, a, b) => mkImage(a, b), drawImage() {} }) }), mkImage);

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { aiUrl: '', url: 'http://127.0.0.1:5192/', out: join(tmpdir(), 'e2e-layers'), steps: null, aiOff: false,
  psd: join(ROOT, 'tests', 'fixtures', 'layers', 'painted.psd'), lea: join(ROOT, 'tests', 'fixtures', 'layers', 'lea-layers.psd'), png: join(ROOT, 'tests', 'fixtures', 'restore', 'full-w.png') };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') opt.aiOff = true;
  else if (a === '--ai-url') opt.aiUrl = next();
  else if (a === '--psd') opt.psd = next();
  else if (a === '--lea') opt.lea = next();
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
let consoleErrors = [];
let posts = 0;
const results = [];
let failed = 0;

async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}

/** /api/health の応答を書き換える差し替え（null なら素通し）。GPU が無い・デバイスが限られる場合の確認に使う。 */
let healthPatch = null;
async function fetchPaused(p) {
  try {
    if (!healthPatch) { await send('Fetch.continueRequest', { requestId: p.requestId }); return; }
    const r = await fetch(p.request.url);
    const j = await r.json();
    healthPatch(j);
    await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(JSON.stringify(j)).toString('base64') });
  } catch { try { await send('Fetch.continueRequest', { requestId: p.requestId }); } catch { /* ignore */ } }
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
    else if (m.method === 'Fetch.requestPaused') void fetchPaused(m.params);
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.method === 'POST' && /\/api\/restore/.test(m.params.request.url)) posts++;
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  // 新しい Worker の URL を数える（ベクター化が走ったかを見る）
  if (opt.aiUrl) await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!localStorage.getItem('assetmaker.aiUrl')) localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(opt.aiUrl)}); } catch {}` });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__workers = []; const W = window.Worker; window.Worker = function (u, o) { window.__workers.push(String(u)); return new W(u, o); }; window.Worker.prototype = W.prototype; window.__vz = 0; const pm = W.prototype.postMessage; window.__held = []; W.prototype.postMessage = function (m, ...r) { if (m && m.type === 'vectorize') { window.__vz++; if (window.__holdVz) { window.__held.push(() => { try { pm.call(this, m, ...r); } catch { /* 止められた worker */ } }); return; } } return pm.call(this, m, ...r); }; window.__releaseVz = () => { window.__holdVz = false; for (const f of window.__held.splice(0)) f(); };` });
}

async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
/** opt.url に query（{ e2e: '1' } など）を足した URL。 */
function pageUrl(query) {
  if (!query) return opt.url;
  const u = new URL(opt.url);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return u.href;
}
/** 試験用の口（?e2e=1）を付けて開く手順だけ { e2e: '1' } を入れる。 */
let e2eQuery = null;
async function open(initLs = {}, query = e2eQuery) {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: pageUrl(query) });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries(opt.aiUrl ? { 'assetmaker.aiUrl': opt.aiUrl, ...initLs } : initLs).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
  const l2 = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l2, sleep(20000)]);
  await sleep(600);
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expr, ms = 20000, what = expr) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await ev(expr)) return (Date.now() - t0) / 1000; } catch { /* 続ける */ }
    await sleep(150);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  if (!/error/.test(name)) { const h = await hshift(); check(`横ずれなし（設定欄・左欄）: ${name}`, h.length === 0, JSON.stringify(h)); }
  return p;
}
/** 設定欄（.inspector-scroll）と左欄のスクロール領域が、横に溢れず・ずれていないか。 */
const hshift = () => ev(`(() => { const out = []; const roots = ['.inspector-scroll', '#leftpane'];
  for (const sel of roots) { const r = document.querySelector(sel); if (!r || !r.getClientRects().length) continue;
    for (const e of [r, ...r.querySelectorAll('*')]) { const ox = getComputedStyle(e).overflowX; if (!['auto', 'scroll', 'hidden'].includes(ox) || !e.getClientRects().length || getComputedStyle(e).textOverflow === 'ellipsis') continue;
      if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ':' + e.scrollWidth + '/' + e.clientWidth + '@' + e.scrollLeft); } }
  return out; })()`);
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ${sel.replace(/'/g, '')}'); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const key = (code, alt = true) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: ${alt}, bubbles: true })); true`);
const wsNow = () => ev(`document.getElementById('app').dataset.ws`);
/** ワークスペースへ移る（番号に頼らず、タブの data-ws で選ぶ）。 */
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
const workers = () => ev(`window.__workers.filter((u) => /\\/worker-[\\w-]+\\.js/.test(u)).length`);


/** 日本語の説明文が語の途中で折り返していないか。折り返し位置の前後が 句読点・中黒・空白・括弧・英数字（英語の語と日本語の境）のどれでもなければ「途中」とみなす。最後の行が 1 文字だけの孤立も拾う。 */
const WRAP_SELECTORS = '.hint, .hint-line, .lead, .help-pop, .toast, .dialog-summary, .dialog-body p, .dialog-warn li, .lnote, .rs-empty, .rs-server-text, .rs-reason, .rs-pop, .features span, #dl-hint';
const wrapProbe = (sel = WRAP_SELECTORS) => ev(`(() => {
  const OKA = /[\\s。、，．,.!?！？)）」』】〕・:：;；]/, OKB = /[\\s(（「『【〔・]/;
  const bad = [];
  let n = 0;
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) {
    if (!el.getClientRects().length) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const chars = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const rg = document.createRange();
      for (let i = 0; i < t.data.length; i++) {
        rg.setStart(t, i); rg.setEnd(t, i + 1);
        const r = rg.getClientRects()[0];
        if (r && r.width > 0) chars.push({ c: t.data[i], top: r.top, h: r.height });
      }
    }
    if (chars.length < 2) continue;
    n++;
    const lines = [[chars[0]]];
    for (let i = 1; i < chars.length; i++) {
      const a = chars[i - 1], b = chars[i];
      if (b.top > a.top + a.h / 2) {
        lines.push([b]);
        if (!OKA.test(a.c) && !OKB.test(b.c) && !/[\\x21-\\x7e]/.test(a.c) && !/[\\x21-\\x7e]/.test(b.c)) bad.push({ el: (el.id ? '#' + el.id : '.' + el.className.split(' ')[0]), at: chars.slice(Math.max(0, i - 6), i).map((x) => x.c).join('') + '|' + chars.slice(i, i + 6).map((x) => x.c).join('') });
      } else lines[lines.length - 1].push(b);
    }
    const last = lines[lines.length - 1];
    if (lines.length > 1 && last.length <= 1) bad.push({ el: (el.id ? '#' + el.id : '.' + el.className.split(' ')[0]), at: '最終行が 1 文字: ' + last.map((x) => x.c).join('') });
  }
  return { n, bad };
})()`);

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
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- この画面の道具 -------------------------------------------------------------------------
const WRAP_ALL = `${WRAP_SELECTORS}, .lp-sel-sub, .lp-prev-note, .lp-prev-target, .lp-e-note, .ly-box, .ly-chain-text, .ly-warn, .ly-blend, .rs-empty, .rs-prog`;
const KEYS = { ArrowDown: [40, 'ArrowDown'], ArrowUp: [38, 'ArrowUp'], Escape: [27, 'Escape'], F2: [113, 'F2'], Delete: [46, 'Delete'], KeyA: [65, 'a'], KeyZ: [90, 'z'], Enter: [13, 'Enter'], Space: [32, ' '] };
async function press(code, { ctrl = false, shift = false } = {}) {
  const [vk, k] = KEYS[code];
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
}
/** 名前の行を押す。mods: 1 alt / 2 ctrl / 8 shift。 */
async function clickRow(name, mods = 0, clicks = 1) {
  const r = await ev(`(() => { const row = [...document.querySelectorAll('.ly-row')].find((r) => !r.hidden && r.querySelector('.ly-name')?.textContent === ${JSON.stringify(name)});
    if (!row) return null; row.scrollIntoView({ block: 'nearest' }); const q = row.querySelector('.ly-name').getBoundingClientRect(); return { x: q.left + Math.min(40, q.width / 2), y: q.top + q.height / 2 }; })()`);
  if (!r) throw new Error(`行が無い: ${name}`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, modifiers: mods });
  for (let i = 1; i <= clicks; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: i, modifiers: mods });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: i, modifiers: mods });
  }
  await sleep(120);
}
const focusList = () => ev(`document.querySelector('.ly-list').focus(); true`);
const selText = () => ev(`document.querySelector('.lp-sel-text').textContent`);
const selectedNames = () => ev(`[...document.querySelectorAll('.ly-row[aria-selected="true"]')].map((r) => r.querySelector('.ly-name').textContent)`);
const visibleNames = () => ev(`[...document.querySelectorAll('.ly-row')].filter((r) => !r.hidden).map((r) => r.querySelector('.ly-name').textContent)`);
const opClick = (id) => click(`#layers-panel [data-op="${id}"]`);
const setSeg = (key, v) => click(`.lp-block:not([hidden]) [data-k="${key}"][data-v="${v}"]`);
const cardShown = () => ev(`!document.querySelector('#layers-panel [data-r="card"]').hidden`);
const pvShown = () => ev(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`);
/** 画像要素（blob）の画素。points は [[x, y], …]。 */
const pixels = (id, points) => ev(`(async () => { const img = document.getElementById(${JSON.stringify(id)}); const bm = await createImageBitmap(await (await fetch(img.src)).blob());
  const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0);
  return { w: bm.width, h: bm.height, px: ${JSON.stringify(points)}.map(([px, py]) => [...x.getImageData(px, py, 1, 1).data]) }; })()`);
/** 画像要素の中身の指紋（変わったかを見る）。 */
const hash = (id) => ev(`(async () => { const img = document.getElementById(${JSON.stringify(id)}); if (!img.getAttribute('src')) return 'none'; const bm = await createImageBitmap(await (await fetch(img.src)).blob());
  const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data;
  let h = 0, a = 0; for (let i = 0; i < d.length; i++) { h = (h * 31 + d[i]) >>> 0; a += d[i]; } return bm.width + 'x' + bm.height + ':' + h + ':' + a; })()`);
/** 中央のプレビューが出るまで最大 ms 待つ（中央への反映は PNG 化を挟むので、札や文字が出た直後には間に合わないことがある）。出た・出ないと待った ms を返す。 */
async function pvWait(ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pvShown()) return { ok: true, ms: Date.now() - t0 }; await sleep(10); }
  return { ok: false, ms };
}
const vzCount = () => ev(`window.__vz`);
const vecSrc = () => ev(`document.getElementById('img-vec').getAttribute('src')`);

async function openFile(path, ws = 'vector', wait = 'vector') {
  await open({ 'assetmaker.ws': ws });
  await setFile('#file-input', path);
  await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden && document.querySelectorAll('.ly-row').length > 3`, 90000, 'PSD の読み込み');
  if (wait === 'vector') await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 90000, 'ベクター化の完了');
  await sleep(300);
}
async function toLayers() { await gotoWs('layers'); await sleep(300); }
/** 実行（適用）して結果の札が出るまで待つ。 */
async function applyNow(ms = 120000) {
  await waitFor(`!document.querySelector('#layers-panel [data-r="go"]').disabled`, 10000, '適用ボタンが押せる');
  await click('#layers-panel [data-r="go"]');
  await waitFor(`!document.querySelector('#layers-panel [data-r="card"]').hidden && document.querySelector('#layers-panel [data-r="go"]').textContent !== '中止'`, ms, '結果の札');
}
async function waitPreview(ms = 60000) {
  await waitFor(`!document.getElementById('view-mode').parentElement.hidden && !document.querySelector('#layers-panel [data-r="spin"]').offsetParent`, ms, 'プレビュー');
  await sleep(150);
}
async function captureDownloads() {
  await ev(`window.__dl = null; if (!window.__dlHook) { window.__dlHook = true; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return o.call(this); }; } true`);
}
const downloaded = async (ms = 60000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
const openSave = () => ev(`document.querySelector('#layers-panel [data-r="savebox"]').open = true; true`);
const rowBox = () => ev(`(() => { const t = document.querySelector('.ly-row[aria-selected="true"] .ly-box')?.textContent ?? ''; const m = /(\\d[\\d,]*)×(\\d[\\d,]*) ・ 位置 (-?\\d[\\d,]*), (-?\\d[\\d,]*)/.exec(t); return m ? m.slice(1).map((x) => Number(x.replace(/,/g, ''))) : null; })()`);

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  await connect();
  const normal = !opt.aiOff;
  let baseHash = '';

  await step('a', 'painted.psd を開く → 左欄にレイヤー → レイヤーへ → 合成画像だけ', async () => {
    await openFile(opt.psd);
    const n = await ev(`document.querySelectorAll('.ly-row').length`);
    check('左欄にレイヤーが出る（10 行）', n === 10, `${n} 行`);
    check('左欄が開いている', await ev(`!document.getElementById('leftpane').hidden`));
    await toLayers();
    check('レイヤーワークスペースにいる', (await wsNow()) === 'layers');
    check('表示の切替が隠れている', await ev(`document.getElementById('view-mode').parentElement.hidden`));
    check('比較の線・札が出ていない（合成画像だけ）', await ev(`document.getElementById('viewport').classList.contains('no-vector')`));
    const o = await ev(`({ src: !!document.getElementById('img-orig').getAttribute('src'), w: document.getElementById('img-orig').naturalWidth })`);
    check('合成画像（640 幅）が出ている', o.src && o.w === 640, JSON.stringify(o));
    check('レイヤーが選ばれていない・案内が出ている', /レイヤーを選ぶと加工できます/.test(await selText()));
    check('加工の札が 6 つ・どれも選ばれていない', (await ev(`document.querySelectorAll('[data-op]').length`)) === 6 && (await ev(`document.querySelectorAll('[data-op][aria-checked="true"]').length`)) === 0);
    check('状態欄: レイヤー 9 枚と 640×640', /レイヤー\s*9\s*枚/.test(await text('#stats')) && /640×640/.test(await text('#stats')), await text('#stats'));
    check('下端の実行は、加工を選ぶまで出ない', await ev(`document.querySelector('#layers-panel [data-r="dock"]').hidden`));
    await shot('a-layers-empty');
    baseHash = await hash('img-orig');
  });

  await step('b', '選択: クリック・Ctrl・Shift・すべて・解除・キー', async () => {
    await openFile(opt.psd, 'layers', null);
    await sleep(500);
    await clickRow('塗り');
    check('クリック: 1 枚を選択', (await selText()).startsWith('1 枚を選択') && (await selectedNames()).join() === '塗り', await selText());
    await clickRow('塗り');
    check('選ばれている 1 枚をもう一度押すと解除', (await selectedNames()).length === 0);
    await clickRow('光');
    await clickRow('ノイズ（JPEG 風）', 2);
    let sel = await selectedNames();
    check('Ctrl+クリック: 足す', sel.length === 2 && sel.includes('光') && sel.includes('ノイズ（JPEG 風）'), sel.join());
    await clickRow('ノイズ（JPEG 風）', 2);
    check('Ctrl+クリック: 外す', (await selectedNames()).join() === '光');
    await clickRow('塗り');
    await clickRow('半透明 60%', 8);
    const names = await visibleNames();
    const a = names.indexOf('塗り'), b = names.indexOf('半透明 60%');
    const want = names.slice(Math.min(a, b), Math.max(a, b) + 1);
    sel = await selectedNames();
    check('Shift+クリック: 起点から範囲', sel.length === want.length && want.every((n) => sel.includes(n)), `${sel.join()} / 期待 ${want.join()}`);
    await click('#layers-panel [data-act="all"]');
    check('「すべて」: 9 枚・加工できるのは 8 枚（空は加工できない）', /^9 枚を選択 ・ 加工できるのは 8 枚/.test(await selText()), await selText());
    await click('#layers-panel [data-act="none"]');
    check('「解除」', (await selectedNames()).length === 0 && /レイヤーを選ぶと/.test(await selText()));
    await focusList();
    await press('ArrowDown');
    check('↓: 1 枚選ばれる', (await selectedNames()).length === 1, (await selectedNames()).join());
    await press('ArrowDown', { shift: true });
    await press('ArrowDown', { shift: true });
    check('Shift+↓ ×2: 3 行', (await selectedNames()).length === 3, (await selectedNames()).join());
    await press('KeyA', { ctrl: true });
    check('Ctrl+A: すべて', /^9 枚を選択/.test(await selText()), await selText());
    await press('Escape');
    check('Esc: 解除', (await selectedNames()).length === 0);
    await clickRow('キャラ');
    check('グループを選ぶと中の 3 枚', /^3 枚を選択$/.test(await selText()), await selText());
    await clickRow('空');
    check('空だけ選ぶと「加工できるのは 0 枚」', /^1 枚を選択 ・ 加工できるのは 0 枚/.test(await selText()), await selText());
    check('空の行に札「空」', (await ev(`[...document.querySelectorAll('.ly-row')].find((r) => r.querySelector('.ly-name').textContent === '空').querySelector('.ly-kind')?.textContent`)) === '空');
    await shot('b-selection');
  });

  await step('c', '減色: プレビュー → 設定を変えると作り直す → 適用 → Ctrl+Z → やり直し', async () => {
    await openFile(opt.psd);
    await toLayers();
    baseHash = await hash('img-orig');
    await clickRow('ノイズ（JPEG 風）');
    await opClick('reduce');
    await waitPreview();
    check('プレビューが出る（比較・並べる・加工前・加工後の 4 つ）', (await pvShown()) && (await ev(`[...document.querySelectorAll('#view-mode button')].filter((b) => !b.hidden).map((b) => b.textContent.trim()).join('|')`)) === '比較|並べる|加工前|加工後'); // Phase 8: 並べる が 比較 の次に入った
    check('札「加工前」「加工後」', (await text('#tag-left')) === '加工前' && (await text('#tag-right')) === '加工後');
    const note1 = await text('#layers-panel [data-r="note-text"]');
    check('結果の一言（減色）が出る', /色/.test(note1 ?? ''), note1);
    check('プレビューは加工前と加工後で違う', (await hash('img-orig')) !== (await hash('img-vec')));
    const h1 = await hash('img-vec');
    await setSeg('colors', 4);
    await waitFor(`document.querySelector('#layers-panel [data-r="note-text"]').textContent !== ${JSON.stringify(note1)}`, 30000, '設定変更でプレビューの作り直し');
    await waitPreview();
    check('設定を変えるとプレビューが作り直される', (await hash('img-vec')) !== h1, await text('#layers-panel [data-r="note-text"]'));
    await shot('c-preview');
    await applyNow();
    const t = await text('#layers-panel [data-r="card-title"]');
    check('結果の札「1 枚に適用しました」', /^1 枚に適用しました$/.test(t), t);
    check('結果の札に「元に戻す」と内訳がある', await ev(`!!document.querySelector('#layers-panel [data-act="undo"]') && !!document.querySelector('.lp-detail summary')`));
    console.log('      card: ' + (await text('#layers-panel [data-r="card-title"]')) + ' / ' + (await text('#layers-panel [data-r="card-meta"]')) + ' / toast: ' + (await text('#toast')));
    check('加工済みの印が 1 つ', (await ev(`document.querySelectorAll('.ly-dot:not([hidden])').length`)) === 1);
    check('タブの印が出る', await ev(`!document.querySelector('#tab-layers .ws-dot').hidden`));
    check('状態欄に「加工 1 枚」', /加工\s*1\s*枚/.test(await text('#stats')), await text('#stats'));
    check('プレビューは適用で消える（合成画像だけに戻る）', await ev(`document.getElementById('view-mode').parentElement.hidden`));
    await sleep(1000);
    const applied = await hash('img-orig');
    check('合成画像が変わっている', applied !== baseHash, `${baseHash} → ${applied}`);
    await shot('c-applied');
    await press('KeyZ', { ctrl: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 15000, 'Ctrl+Z で印が消える');
    await sleep(1000);
    check('Ctrl+Z: タブの印が消える', await ev(`document.querySelector('#tab-layers .ws-dot').hidden`));
    check('Ctrl+Z: 画素が戻る', (await hash('img-orig')) === baseHash);
    check('Ctrl+Z: 結果の札が消える', !(await cardShown()));
    await press('KeyZ', { ctrl: true, shift: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 15000, 'やり直しで印が戻る');
    await sleep(1000);
    check('Ctrl+Shift+Z: 加工が戻る', (await hash('img-orig')) === applied);
    // 結果の札の「元に戻す」ボタンも、押したら中身が加工前に戻る（在るだけでは見ていなかった）
    check('「元に戻す」ボタンが押せる', await ev(`!document.querySelector('#layers-panel [data-act="undo"]').disabled`));
    await click('#layers-panel [data-act="undo"]');
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 15000, '「元に戻す」ボタンで印が消える');
    await sleep(1000);
    check('「元に戻す」ボタン: 画素が加工前に戻る', (await hash('img-orig')) === baseHash);
    await press('KeyZ', { ctrl: true, shift: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 15000, 'やり直しで印が戻る（ボタンのあと）');
    await sleep(1000);
    check('やり直しで加工後に戻る（ボタンのあと）', (await hash('img-orig')) === applied);
  });

  await step('d', '白地つきに「背景を除く」→ 単体で四隅が透明 → 適用', async () => {
    await openFile(opt.psd);
    await toLayers();
    await clickRow('白地つき');
    const box = await rowBox();
    await opClick('remove-bg');
    await click('#layers-panel [data-act="solo"]');
    await waitPreview();
    check('単体のプレビューが出る', await pvShown());
    const [w, h, l, t] = box ?? [0, 0, 0, 0];
    check('レイヤーの大きさと位置が詳細に出ている', w > 50 && h > 50, JSON.stringify(box));
    const pts = [[l, t], [l + w - 1, t], [l, t + h - 1], [l + w - 1, t + h - 1]];
    const before = await pixels('img-orig', pts);
    const after = await pixels('img-vec', pts);
    check('加工前は四隅が不透明（白地）', before.px.every((p) => p[3] === 255), JSON.stringify(before.px));
    check('加工後は四隅が透明', after.px.every((p) => p[3] < 8), JSON.stringify(after.px));
    check('結果の一言（背景 … を除きました）', /除きました/.test((await text('#layers-panel [data-r="note-text"]')) ?? ''), await text('#layers-panel [data-r="note-text"]'));
    await shot('d-removebg');
    await applyNow();
    check('適用できた', /1 枚に適用しました/.test(await text('#layers-panel [data-r="card-title"]')));
  });

  await step('e', '複数選択 + ノイズ除去 → 進捗 → 結果の札の枚数（空は省く）', async () => {
    await openFile(opt.psd);
    await toLayers();
    await click('#layers-panel [data-act="all"]');
    await opClick('denoise');
    await ev(`window.__prog = []; new MutationObserver(() => { const p = document.querySelector('#layers-panel [data-r="prog"]'); if (p && !p.closest('[hidden]') && p.textContent) window.__prog.push(p.textContent); }).observe(document.querySelector('#layers-panel [data-r="dock"]'), { subtree: true, childList: true, characterData: true, attributes: true }); true`);
    await applyNow();
    const seen = await ev(`window.__prog`);
    check('進捗「n / m」が出た', seen.some((s) => /\d+ \/ \d+/.test(s)), seen.slice(-3).join(' | '));
    const title = await text('#layers-panel [data-r="card-title"]');
    const meta = await text('#layers-panel [data-r="card-meta"]');
    check('結果の札: 8 枚に適用', /^8 枚に適用しました$/.test(title), title);
    check('結果の札: 空は「省いた 1 枚」', /省いた 1 枚/.test(meta ?? ''), meta);
    await ev(`document.querySelector('.lp-detail').open = true; true`);
    const entries = await ev(`document.querySelectorAll('.lp-entries li').length`);
    check('内訳が 9 行', entries === 9, String(entries));
    await shot('e-result');
  });

  await step('f', 'グループ「キャラ」を選んで適用 → 中の 3 枚に掛かる', async () => {
    await openFile(opt.psd);
    await toLayers();
    await clickRow('キャラ');
    await opClick('reduce');
    await waitPreview();
    await applyNow();
    check('結果の札: 3 枚に適用', /^3 枚に適用しました$/.test(await text('#layers-panel [data-r="card-title"]')), await text('#layers-panel [data-r="card-title"]'));
    const dots = await ev(`[...document.querySelectorAll('.ly-row')].filter((r) => !r.querySelector('.ly-dot').hidden).map((r) => r.querySelector('.ly-name').textContent)`);
    check('中の 3 枚（塗り・光・影）に印が付く', dots.length === 3 && ['塗り', '光', '影'].every((n) => dots.includes(n)), dots.join());
    await press('KeyZ', { ctrl: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 15000, '戻る');
    await opClick('redraw');
    await applyNow();
    const t = await text('#layers-panel [data-r="card-title"]');
    const m = await text('#layers-panel [data-r="card-meta"]');
    check('ベクターで描き直す: 塗りは適用・影と光は省かれる', /^1 枚に適用しました$/.test(t) && /省いた 2 枚/.test(m ?? ''), `${t} / ${m}`);
  });

  await step('g', '名前の変更 → PSD を保存 → ag-psd で読み戻す', async () => {
    await openFile(opt.psd);
    await toLayers();
    await captureDownloads();
    await clickRow('背景', 0, 2);
    await waitFor(`!!document.querySelector('.ly-rename')`, 5000, '名前の入力欄');
    check('入力欄は今の名前', await ev(`document.querySelector('.ly-rename').value === '背景'`));
    await ev(`document.querySelector('.ly-rename').select(); true`);
    await send('Input.insertText', { text: '空のグラデ' });
    await press('Enter');
    await waitFor(`[...document.querySelectorAll('.ly-name')].some((n) => n.textContent === '空のグラデ')`, 5000, '名前の確定');
    check('Enter で確定', true);
    await clickRow('影');
    await focusList();
    await press('F2');
    await waitFor(`!!document.querySelector('.ly-rename')`, 5000, 'F2 で入力欄');
    await send('Input.insertText', { text: 'やめる' });
    await press('Escape');
    await sleep(200);
    check('F2 → Esc で取り消し（名前はそのまま）', (await visibleNames()).includes('影') && !(await visibleNames()).includes('やめる'));
    await press('KeyZ', { ctrl: true });
    await sleep(600);
    check('Ctrl+Z で名前が戻る', (await visibleNames()).includes('背景'));
    await press('KeyZ', { ctrl: true, shift: true });
    await sleep(600);
    check('やり直しで名前が戻る', (await visibleNames()).includes('空のグラデ'));
    await clickRow('ノイズ（JPEG 風）');
    await opClick('reduce');
    await setSeg('colors', 4);
    await waitPreview();
    await applyNow();
    await openSave();
    await click('#layers-panel [data-act="save-psd"]');
    const d = await downloaded();
    check('ファイル名 <名前>-edited.psd', /-edited\.psd$/.test(d.name), d.name);
    writeFileSync(join(opt.out, d.name), d.buf);
    const out = readPsd(d.buf, { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
    const src = readPsd(readFileSync(opt.psd), { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
    const names = (ls) => ls.map((l) => l.name);
    check('名前（変更したもの）が入っている・順序は元のまま', names(out.children).join() === names(src.children).map((n) => (n === '背景' ? '空のグラデ' : n)).join(), names(out.children).join());
    const grp = out.children.find((l) => l.name === 'キャラ');
    check('グループ「キャラ」の中身 3 枚', grp?.children?.length === 3, names(grp?.children ?? []).join());
    const lay = (ls, n) => ls.find((l) => l.name === n);
    const so = lay(out.children, '半透明 60%'), ss = lay(src.children, '半透明 60%');
    check('位置・不透明度', so.left === ss.left && so.top === ss.top && Math.abs(so.opacity - ss.opacity) < 0.01, `${so.left},${so.top},${so.opacity}`);
    check('描画モード（影 = 乗算）・クリッピング（光）', lay(grp.children, '影').blendMode === 'multiply' && lay(grp.children, '光').clipping === true, `${lay(grp.children, '影').blendMode}`);
    const colors = (l) => { const s = new Set(); const d2 = l.imageData.data; for (let i = 0; i < d2.length; i += 4) if (d2[i + 3] > 200) s.add((d2[i] << 16) | (d2[i + 1] << 8) | d2[i + 2]); return s.size; };
    const no = lay(out.children, 'ノイズ（JPEG 風）'), ns = lay(src.children, 'ノイズ（JPEG 風）');
    check('加工後の画素が入っている（色数が半分未満に減っている・境目をなめらかに分の中間色は残る）', colors(no) < colors(ns) * 0.5, `${colors(ns)} → ${colors(no)}`);
  });

  await step('h', normal ? 'AI でくっきり: 1 枚で試す → 忠実度 → 適用' : 'AI なし: 札が選べず理由が出る・ほかの加工は動く', async () => {
    await openFile(opt.psd, 'layers', null);
    await sleep(800);
    await clickRow('ノイズ（JPEG 風）');
    if (normal) {
      await opClick('ai-clean');
      check('AI の札が選べる', !(await ev(`document.querySelector('#layers-panel [data-op="ai-clean"]').disabled`)));
      check('AI は自動ではプレビューしない', !(await pvShown()));
      await click('#layers-panel [data-r="try"]');
      await waitFor(`!document.querySelector('#layers-panel [data-r="fid"]').hidden`, 180000, '忠実度の札');
      const f = await text('#layers-panel [data-r="fid"]');
      check('忠実度の札（良好・注意）', /良好|注意/.test(f), f);
      const pw = await pvWait();
      console.log(`      [測定] 忠実度の札が出てから中央にプレビューが出るまで ${pw.ms} ms`);
      check('プレビュー（加工前・加工後）が出る（最大 10 秒待つ）', pw.ok, `${pw.ms} ms`);
      await shot('h-ai-preview');
      await applyNow(240000);
      check('適用できた・忠実度の行', /1 枚に適用/.test(await text('#layers-panel [data-r="card-title"]')) && /忠実度/.test((await text('#layers-panel [data-r="card-meta"]')) ?? ''), await text('#layers-panel [data-r="card-meta"]'));
    } else {
      const o = await ev(`(() => { const b = document.querySelector('#layers-panel [data-op="ai-clean"]'); return { disabled: b.disabled, tip: b.dataset.tip }; })()`);
      check('AI の札は選べず「AI サーバが必要です」', o.disabled && o.tip === 'AI サーバが必要です', JSON.stringify(o));
      await opClick('reduce');
      await waitPreview();
      await applyNow();
      check('ほかの加工（減色）は動く', /1 枚に適用/.test(await text('#layers-panel [data-r="card-title"]')));
      await shot('h-ai-off');
    }
  });

  await step('i', '実行中に「中止」→ 何も変わらない・toast', async () => {
    await openFile(opt.lea, 'vector', null);
    await toLayers();
    const h0 = await hash('img-orig');
    await click('#layers-panel [data-act="all"]');
    await opClick('redraw');
    await waitFor(`!document.querySelector('#layers-panel [data-r="go"]').disabled`, 10000);
    await click('#layers-panel [data-r="go"]');
    await waitFor(`document.querySelector('#layers-panel [data-r="go"]').textContent === '中止'`, 10000, '実行中');
    check('実行中は一覧と設定が触れない（inert）', await ev(`document.querySelector('.ly-list').inert && document.querySelector('#layers-panel [data-r="ctl"]').inert`));
    await shot('i-running');
    await click('#layers-panel [data-r="go"]');
    await waitFor(`document.querySelector('#layers-panel [data-r="go"]').textContent !== '中止'`, 60000, '中止の完了');
    await sleep(600);
    check('toast「中止しました」', /中止しました/.test((await text('#toast')) ?? ''), await text('#toast'));
    check('触れるように戻る', await ev(`!document.querySelector('.ly-list').inert && !document.querySelector('#layers-panel [data-r="ctl"]').inert`));
    check('加工済みの印が付いていない', (await ev(`document.querySelectorAll('.ly-dot:not([hidden])').length`)) === 0);
    check('合成画像は変わらない', (await hash('img-orig')) === h0);
    check('結果の札は出ない', !(await cardShown()));
  });

  await step('j', '詳細の「元の画素に戻す」', async () => {
    await openFile(opt.psd);
    await toLayers();
    const h0 = await hash('img-orig');
    await clickRow('半透明 60%');
    await opClick('reduce');
    await setSeg('colors', 2);
    await waitPreview();
    await applyNow();
    await sleep(600);
    const chain = await text('.ly-row[aria-selected="true"] .ly-chain-text');
    check('詳細に掛けた加工が出る', /減色 2 色/.test(chain ?? ''), chain);
    check('加工後は合成が変わる', (await hash('img-orig')) !== h0);
    await click('.ly-row[aria-selected="true"] [data-act="revert"]');
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 10000, '印が消える');
    await sleep(1000);
    check('元の画素に戻ると合成も戻る', (await hash('img-orig')) === h0);
    check('詳細の加工の行が消える', await ev(`document.querySelector('.ly-row[aria-selected="true"] .ly-chain').hidden`));
    await press('KeyZ', { ctrl: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 10000, 'Ctrl+Z で加工が戻る');
    check('Ctrl+Z で加工が戻る', true);
  });

  await step('k', 'SVG / PNG に書き出す', async () => {
    await openFile(opt.psd);
    await toLayers();
    await captureDownloads();
    await openSave();
    check('何も選んでいないと書き出せない・理由が出る', await ev(`document.querySelector('#layers-panel [data-r="exp-svg"]').disabled && document.querySelector('#layers-panel [data-r="exp-svg"]').dataset.tip === 'レイヤーを選ぶと使えます'`));
    await clickRow('半透明 60%');
    await clickRow('ノイズ（JPEG 風）', 2);
    await click('#layers-panel [data-r="exp-svg"]');
    const s = await downloaded();
    const txt = s.buf.toString('utf8');
    check('ファイル名 <名前>-layers.svg', /-layers\.svg$/.test(s.name), s.name);
    const g = (txt.match(/<g [^>]*data-name=/g) ?? []).length;
    check('<g data-name> が選んだ 2 枚ぶん', g === 2 && txt.includes('data-name="半透明 60%"'), `${g} 個`);
    await click('#layers-panel [data-r="exp-png"]');
    const p = await downloaded();
    check('PNG が落ちる', /-layers\.png$/.test(p.name) && p.buf.subarray(1, 4).toString() === 'PNG', p.name);
    await clickRow('塗り');
    await click('#layers-panel [data-r="exp-png"]');
    const q = await downloaded();
    check('1 枚だけ選ぶとファイル名にレイヤー名', /-塗り\.png$/.test(q.name), q.name);
    writeFileSync(join(opt.out, 'k-' + p.name), p.buf);
  });

  if (normal) {
    await step('l', 'PSD を高解像度化: ぼかしのあるレイヤーを AI で', async () => {
      await openFile(opt.psd);
      await toLayers();
      await click('#btn-psd-upscale');
      await waitFor(`document.getElementById('psd-dialog').open`, 5000);
      await waitFor(`!document.querySelector('#psd-up-enlarge [data-value="ai"]').disabled`, 10000, 'AI が選べる');
      check('行「ぼかしのあるレイヤー」が出る', await ev(`!document.getElementById('psd-blur-row').hidden`));
      await shot('l-dialog');
      await click('#psd-up-enlarge [data-value="ai"]');
      await click('#psd-run');
      await waitFor(`!document.getElementById('psd-step-result').hidden`, 420000, '高解像度化の完了');
      const ai = await ev(`document.querySelectorAll('#psd-report .method.ai').length`);
      check('報告に「AI」', ai > 0 && /AI \d+/.test(await text('#psd-summary')), `${ai} 枚 / ${await text('#psd-summary')}`);
      await shot('l-result');
      await ev(`document.getElementById('psd-dialog').close(); true`);
    });
  }

  await step('m', '幅 1280 / 1000 / 760 / 375px・ライト/ダーク: 横スクロールなし・重なりなし・折り返し', async () => {
    await openFile(opt.psd);
    await toLayers();
    await clickRow('白地つき');
    await opClick('remove-bg');
    await waitPreview();
    await click('#layers-panel [data-act="solo"]');
    await sleep(500);
    for (const [w, h, dark] of [[1280, 800, false], [1280, 800, true], [1000, 800, false], [760, 800, false], [375, 800, false], [375, 800, true]]) {
      await setSize(w, h, dark);
      await sleep(500);
      const o = await ev(`(() => {
        const de = document.documentElement; const ins = document.querySelector('.inspector-scroll'); const r = ins.getBoundingClientRect();
        const over = [...document.querySelectorAll('.lp-root *')].filter((e) => e.getClientRects().length && !e.closest('.help-pop') && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > r.right + 1).slice(0, 5).map((e) => e.className || e.tagName);
        const kids = [...document.querySelector('.lp-ctl').children].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
        const overlap = kids.some((k, i) => i > 0 && k.top < kids[i - 1].bottom - 1);
        return { sw: de.scrollWidth, iw: de.clientWidth, over, overlap, inner: ins.scrollWidth <= ins.clientWidth + 1 }; })()`);
      check(`@${w}px${dark ? ' dark' : ''}: 横スクロールなし・はみ出しなし・重なりなし`, o.sw <= o.iw && o.over.length === 0 && !o.overlap, JSON.stringify(o));
      const wp = await wrapProbe(WRAP_ALL);
      check(`@${w}px${dark ? ' dark' : ''}: 語の途中の折り返しなし`, wp.bad.length === 0, JSON.stringify(wp.bad));
      await shot(`m-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800);
    await sleep(300);
    const fit = await ev(`(() => { const ins = document.querySelector('.inspector-scroll'); const go = document.querySelector('#layers-panel [data-r="go"]').getBoundingClientRect(); const r = ins.getBoundingClientRect();
      return { scroll: ins.scrollHeight - ins.clientHeight, goBottom: go.bottom, insBottom: r.bottom }; })()`);
    check('1280×800: 実行のボタンがスクロールしなくても見える（下の「次にすること」と、組の段の分だけ欄は動く）', fit.scroll <= 100 && fit.goBottom <= fit.insBottom + 1, JSON.stringify(fit));
  });

  await step('n', '回帰: ベクターの目・不透明度・消去／出るとベクター化が 1 回／PSD でない画像', async () => {
    await openFile(opt.psd);
    let src = await vecSrc();
    await click('.ly-row:not([hidden]) .ly-eye');
    await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(src)}`, 60000, '目でベクターが作り直される');
    check('ベクターワークスペース: 目でその場でベクターが作り直される', true);
    await clickRow('半透明 60%');
    src = await vecSrc();
    await ev(`(() => { const r = document.querySelector('.ly-row[aria-selected="true"] input[type="range"]'); r.value = '20'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(src)}`, 60000, '不透明度でベクターが作り直される');
    check('不透明度でベクターが作り直される', true);
    src = await vecSrc();
    await click('.ly-row[aria-selected="true"] .ly-del');
    await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(src)}`, 60000, '消去でベクターが作り直される');
    check('消去でベクターが作り直される', true);
    await sleep(500);
    await toLayers();
    const v0 = await vzCount();
    await click('.ly-row:not([hidden]) .ly-eye');
    await sleep(2500);
    check('レイヤーワークスペースではベクター化を走らせない', (await vzCount()) === v0, `${v0} → ${await vzCount()}`);
    await gotoWs('vector');
    await waitFor(`window.__vz > ${v0}`, 30000, '出るとベクター化');
    await sleep(2500);
    check('出るときに 1 回だけ走る', (await vzCount()) === v0 + 1, `${v0} → ${await vzCount()}`);
    await setFile('#file-input', opt.png);
    await waitFor(`document.getElementById('layers').hidden`, 30000, 'PSD でない画像');
    await gotoWs('layers');
    check('PSD でないとパネルは 1 行になる', await ev(`!document.querySelector('#layers-panel [data-r="empty"]').closest('[hidden]') && document.querySelector('#layers-panel [data-r="body"]').hidden && document.getElementById('btn-psd-upscale').offsetParent !== null`));
    await shot('n-no-psd');
    await openFile(opt.psd, 'vector', null);
    await gotoWs('restore');
    await sleep(500);
    const hr = await hshift();
    check('復元ワークスペースの設定欄・左欄も横に溢れずずれていない', hr.length === 0, JSON.stringify(hr));
    await shot('n-restore-ws');
  });

  await step('v', '06 で目を切り替えてすぐ Ctrl+E: 切り替える前のベクターを書き出さない', async () => {
    await openFile(opt.psd);
    await captureDownloads();
    const save = async () => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 2 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 2 }); return downloaded(90000); };
    const before = await save();
    await toLayers();
    await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((r) => r.querySelector('.ly-name').textContent === '背景'); r.querySelector('.ly-eye').click(); return true; })()`); // いちばん上の行は「空」で、絵が変わらない
    await sleep(1500);
    const right = await save();
    await sleep(3000);
    const after = await save();
    check('保存した SVG は、目を切り替えた後の絵', /\.svg$/.test(before.name) && !right.buf.equals(before.buf) && right.buf.equals(after.buf), `${before.buf.length} → ${right.buf.length} / ${after.buf.length} バイト`);
  });

  await step('o', '開いてすぐレイヤーへ → ベクター化が終わっても比較にならない', async () => {
    await openFile(opt.psd, 'vector', null);
    await toLayers();
    await waitFor(`window.__vz >= 1`, 30000, 'ベクター化の開始');
    await waitFor(`document.getElementById('progress').hidden`, 90000, 'ベクター化の完了');
    await sleep(1500);
    await clickRow('塗り');
    await sleep(500);
    const st = await ev(`({ sw: document.getElementById('view-mode').parentElement.hidden, nov: document.getElementById('viewport').classList.contains('no-vector'), vec: document.getElementById('img-vec').getAttribute('src'), tl: getComputedStyle(document.getElementById('tag-left')).display, tr: getComputedStyle(document.getElementById('tag-right')).display, prog: getComputedStyle(document.getElementById('progress')).display })`);
    check('切替が隠れている・比較の札が出ていない・右半分に絵が出ていない', st.sw && (st.nov || (st.tl === 'none' && st.tr === 'none')) && !st.vec, JSON.stringify(st));
    check('ベクター化の進み具合を中央に出さない', st.prog === 'none', st.prog);
    await shot('o-after-vectorize');
    await gotoWs('vector');
    await sleep(600);
    check('ベクターに移ると結果が出る', !!(await vecSrc()));
  });

  await step('p', '各状態で横ずれなし・結果の札があっても保存欄が見える', async () => {
    await openFile(opt.psd);
    await toLayers();
    await clickRow('白地つき');
    for (const id of ['reduce', 'remove-bg', 'edges', 'denoise', 'redraw', ...(normal ? ['ai-clean'] : [])]) {
      const b = await ev(`!!document.querySelector('#layers-panel [data-op="${id}"]')`);
      if (!b) continue;
      await opClick(id);
      await sleep(500);
      const h = await hshift();
      check(`1 枚選択・${id}: 横ずれなし`, h.length === 0, JSON.stringify(h));
    }
    await click('#layers-panel [data-act="all"]');
    await sleep(300);
    check('複数選択: 横ずれなし', (await hshift()).length === 0);
    await opClick('reduce');
    await waitFor(`!document.querySelector('#layers-panel [data-r="go"]').disabled`, 10000);
    const nameW = () => ev(`[...document.querySelectorAll('.ly-row')].map((r) => r.querySelector('.ly-name').offsetWidth)`);
    const w0 = await nameW();
    await applyNow();
    check('印が付いても名前の欄の幅が変わらない（付く前と同じ px）', JSON.stringify(w0) === JSON.stringify(await nameW()), JSON.stringify([w0, await nameW()]));
    check('結果の札: 横ずれなし', (await hshift()).length === 0);
    // 結果の札を 1 行低く: 見出し行 + 概要行（内訳の開閉と同じ行）
    const ch = await ev(`(() => { const c = document.querySelector('#layers-panel [data-r="card"]'); const rows = [...c.children].filter((e) => e.getClientRects().length); const sm = c.querySelector('summary'); return { rows: rows.length, h: Math.round(c.getBoundingClientRect().height), sumH: Math.round(sm.getBoundingClientRect().height), sumText: sm.textContent.replace(/\\s+/g, ' ') }; })()`);
    check('結果の札は 2 行（見出し・概要+内訳）', ch.rows === 2 && ch.sumH < 26, JSON.stringify(ch));
    // 保存と書き出しを開く（クリック）→ 3 つのボタンが固定欄の上端より上に全部見える
    await ev(`document.querySelector('#layers-panel [data-r="savebox"]').open = false; true`);
    await sleep(200);
    await click('#layers-panel [data-r="savebox"] summary');
    await sleep(500);
    const vis = await ev(`(() => { const dock = document.querySelector('#layers-panel [data-r="dock"]').getBoundingClientRect(); const sc = document.querySelector('.inspector-scroll').getBoundingClientRect();
      return ['save-psd', 'exp-svg', 'exp-png'].map((k) => { const b = document.querySelector('#layers-panel [data-r="' + k + '"]').getBoundingClientRect(); return { k, ok: b.bottom <= dock.top + 0.5 && b.top >= sc.top - 0.5 }; }); })()`);
    check('保存と書き出しの 3 つのボタンが固定欄の上端より上に見える', vis.every((v) => v.ok), JSON.stringify(vis));
    check('保存欄を開いた状態: 横ずれなし', (await hshift()).length === 0);
    await shot('p-save-open');
    await shot('p-result-card');
    // 加工済みの印はサムネイルの右上の角に重なる（行の幅を使わない・札と重ならない）
    const dot = await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((r) => !r.querySelector('.ly-dot').hidden); const d = r.querySelector('.ly-dot').getBoundingClientRect(); const t = r.querySelector('.ly-thumb').getBoundingClientRect(); const n = r.querySelector('.ly-name'); const k = r.querySelector('.ly-kind')?.getBoundingClientRect();
      return { dx: Math.round(d.right - t.right), dy: Math.round(t.top - d.top), title: n.title === n.textContent && n.title.length > 0, label: r.querySelector('.ly-dot').getAttribute('aria-label'), kindOverlap: !!k && d.right > k.left && d.left < k.right }; })()`);
    check('印はサムネイルの右上の角（3px はみ出す）・読み上げ名あり・名前の title に全文', Math.abs(dot.dx - 3) <= 1 && Math.abs(dot.dy - 3) <= 1 && dot.title && dot.label === '加工済み' && !dot.kindOverlap, JSON.stringify(dot));
  });

  await step('z', '状態の見た目（何も選ばない・選んだだけ・加工を選ぶ・全部省かれた・ダーク）', async () => {
    await openFile(opt.psd);
    await toLayers();
    await setSize(1280, 800, false);
    await sleep(300);
    await shot('z1-none');
    await clickRow('ノイズ（JPEG 風）');
    await shot('z2-selected');
    await clickRow('白地つき');
    await opClick('remove-bg');
    await waitPreview();
    await shot('z3-remove-bg');
    await setSize(1280, 800, true);
    await sleep(400);
    await shot('z3-remove-bg-dark');
    await setSize(1280, 800, false);
    await clickRow('影');
    await opClick('redraw');
    await sleep(300);
    await applyNow().catch(() => {});
    check('全部省かれたとき「適用できるレイヤーがありませんでした」', /適用できるレイヤーがありませんでした/.test((await text('#layers-panel [data-r="card-title"]')) ?? ''), await text('#layers-panel [data-r="card-title"]'));
    await shot('z4-none-applied');
    await setSize(1280, 800, true);
    await sleep(400);
    await shot('z4-none-applied-dark');
    await setSize(1280, 800, false);
  });

  await step('q', '26 枚（lea-layers.psd）全部に加工 → 名前が切れていない行が 26 行中 26 行', async () => {
    await openFile(opt.lea, 'layers', null);
    await sleep(800);
    await click('#layers-panel [data-act="all"]');
    await opClick('reduce');
    await waitFor(`!document.querySelector('#layers-panel [data-r="go"]').disabled`, 10000);
    await applyNow(240000);
    await sleep(500);
    const r = await ev(`(() => { const rows = [...document.querySelectorAll('.ly-row')].filter((r) => !r.hidden); return { n: rows.length, ok: rows.filter((r) => { const n = r.querySelector('.ly-name'); return n.scrollWidth <= n.clientWidth; }).length, dots: rows.filter((r) => !r.querySelector('.ly-dot').hidden).length }; })()`);
    check('名前が切れていない行が 26 行中 26 行（幅 1280）', r.n === 26 && r.ok === 26, JSON.stringify(r));
    // 印の拡大画像（ライト・ダーク × 通常・選択中）
    await ev(`document.querySelector('.ly-list').scrollTop = 0; true`);
    await click('#layers-panel [data-act="none"]');
    await clickRow(await ev(`[...document.querySelectorAll('.ly-row')].filter((r) => !r.hidden)[3].querySelector('.ly-name').textContent`));
    for (const dark of [false, true]) {
      await setSize(1280, 800, dark);
      await sleep(400);
      const clip = await ev(`(() => { const l = document.querySelector('.ly-list').getBoundingClientRect(); return { x: l.left, y: l.top, width: l.width, height: 140, scale: 3 }; })()`);
      const rr = await send('Page.captureScreenshot', { format: 'png', clip });
      const p = join(opt.out, `q-dots-${dark ? 'dark' : 'light'}.png`);
      writeFileSync(p, Buffer.from(rr.data, 'base64'));
      console.log(`      [shot] ${p}`);
    }
    await setSize(1280, 800, false);
  });

  await step('r', '意地悪な操作: 実行中に別の PSD／返信が遅いときの目→名前／非表示のレイヤーのプレビュー／加工のあとの Ctrl+Z', async () => {
    const busyCls = () => ev(`({ cls: document.getElementById('layers').className, aria: document.querySelector('.ly-list').getAttribute('aria-busy'), inert: document.querySelector('.ly-list').inert })`);
    // 1) 適用の実行中に別の PSD を開く → 一覧が薄いまま・触れないままにならない
    await openFile(opt.lea);
    await toLayers();
    await click('#layers-panel [data-act="all"]');
    await opClick('reduce');
    await sleep(300);
    await click('#layers-panel [data-r="go"]');
    await waitFor(`document.querySelector('#layers-panel [data-r="go"]').textContent === '中止'`, 5000, '実行中');
    const b = await busyCls();
    check('実行中: 一覧に aria-busy・触れない', b.aria === 'true' && b.inert && /is-busy/.test(b.cls), JSON.stringify(b));
    check('実行中: 設定欄にも aria-busy', (await ev(`document.querySelector('#layers-panel [data-r="ctl"]').getAttribute('aria-busy')`)) === 'true');
    await setFile('#file-input', opt.psd);
    await waitFor(`document.getElementById('file-name').textContent.includes('painted')`, 60000, '開き直し');
    await sleep(1200);
    const a = await busyCls();
    check('別の PSD を開いたあと: is-busy・aria-busy・inert が残らない', !/is-busy/.test(a.cls) && a.aria === null && !a.inert, JSON.stringify(a));
    check('別の PSD を開いたあと: 実行ボタンが「中止」のまま残らない', (await text('#layers-panel [data-r="go"]')) !== '中止');

    // 2) 目を消したあと、返信が遅れている間に名前を変える → 中央の合成に目の変更が出る
    await open({ 'assetmaker.ws': 'layers' });
    await ev(`window.__delayN = 0; Object.defineProperty(Worker.prototype, 'onmessage', { configurable: true, set(fn) { this.addEventListener('message', (e) => { if (e.data && e.data.op === 'set' && window.__delayN > 0) { window.__delayN--; setTimeout(() => fn.call(this, e), 700); } else fn.call(this, e); }); }, get() { return null; } }); true`);
    await setFile('#file-input', opt.psd);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && document.querySelectorAll('.ly-row').length > 3`, 90000, 'PSD の読み込み');
    await sleep(1500);
    const h0 = await hash('img-orig');
    await ev(`window.__delayN = 1; true`);
    await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((r) => r.querySelector('.ly-name').textContent === '背景'); r.querySelector('.ly-eye').click(); return true; })()`);
    await sleep(250);
    await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((r) => r.querySelector('.ly-name').textContent === '光'); r.querySelector('.ly-name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); const i = document.querySelector('.ly-rename'); i.value = '光2'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await waitFor(`document.querySelector('.ly-list').textContent.includes('光2')`, 5000, '名前の反映');
    await sleep(3500);
    check('目→名前（返信が遅い）でも、中央の合成に目の変更が出る', (await hash('img-orig')) !== h0);

    // 3) 非表示のレイヤーのプレビューは単体で出す（合成画像には出ていないので、そのままでは変わって見えない）
    await openFile(opt.psd);
    await toLayers();
    await clickRow('ノイズ（JPEG 風）');
    await click('.ly-row.is-selected .ly-eye');
    await sleep(1500);
    await opClick('reduce');
    await waitPreview();
    check('非表示のレイヤー: 対象の行に「単体で表示」の注記', /非表示なので単体で表示/.test((await text('#layers-panel [data-r="target"]')) ?? ''), await text('#layers-panel [data-r="target"]'));
    check('非表示のレイヤー: 加工前と加工後が違って見える', (await hash('img-orig')) !== (await hash('img-vec')));
    await shot('r-hidden-preview');
    await click('.ly-row.is-selected .ly-eye'); // 表示へ戻す
    await waitFor(`!/非表示なので単体で表示/.test(document.querySelector('#layers-panel [data-r="target"]').textContent)`, 10000, '表示に戻すと注記が消える');

    // 4) 適用のあとの Ctrl+Z → 加工を選んだままなら、プレビューが戻る
    await waitPreview();
    await applyNow();
    check('適用でプレビューが消える', await ev(`document.getElementById('view-mode').parentElement.hidden`));
    await focusList();
    await press('KeyZ', { ctrl: true });
    await waitFor(`!document.getElementById('view-mode').parentElement.hidden`, 20000, 'Ctrl+Z でプレビューが戻る');
    check('Ctrl+Z のあと: 結果の札が消えてプレビューが戻る', !(await cardShown()) && (await pvWait()).ok);
  });

  await step('t', 'PSD を開いた直後（ベクター化を待たずに）適用 → 元に戻す → やり直す（ボタン・Ctrl+Z・結果が届いたあと）', async () => {
    await open({ 'assetmaker.ws': 'layers' });
    await ev(`window.__holdVz = true; true`); // ベクター化の結果が出ない状態を作る（出る前に操作する）
    await setFile('#file-input', opt.psd);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden && document.querySelectorAll('.ly-row').length > 3`, 90000, 'PSD の読み込み');
    await sleep(500);
    await captureDownloads();
    const alphaOf = async () => {
      await openSave();
      await click('#layers-panel [data-act="save-psd"]');
      const d = await downloaded();
      const psd = readPsd(d.buf, { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
      const l = psd.children.find((c) => c.name === '白地つき');
      let a0 = 0, n = 0;
      for (let i = 3; i < l.imageData.data.length; i += 4) { if (l.imageData.data[i] < 8) a0++; n++; }
      return +(a0 / n * 100).toFixed(1);
    };
    const noBase = () => ev(`document.getElementById('pal').hidden && !/図形/.test(document.getElementById('stats').textContent)`);
    check('前提: ベクター化の結果はまだ無い', await noBase());
    await toLayers();
    const a0 = await alphaOf();
    await clickRow('白地つき');
    await opClick('remove-bg');
    await waitPreview();
    await applyNow();
    const a1 = await alphaOf();
    check('適用で透明の割合が増える', a1 > a0 + 5, `${a0}% → ${a1}%`);
    check('前提: 適用してもベクター化の結果はまだ無い', await noBase());
    check('「元に戻す」ボタンが押せる（結果が無くても）', await ev(`!document.querySelector('#layers-panel [data-act="undo"]').disabled`));
    await click('#layers-panel [data-act="undo"]');
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 15000, '元に戻すで印が消える');
    await sleep(800);
    const a2 = await alphaOf();
    check('元に戻す: 加工前に戻る（保存した PSD の透明の割合）', a2 === a0, `${a0}% → ${a1}% → ${a2}%`);
    await press('KeyZ', { ctrl: true, shift: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 15000, 'やり直しで印が戻る');
    await sleep(800);
    const a3 = await alphaOf();
    check('やり直す（Ctrl+Shift+Z）: 加工後に戻る', a3 === a1, `${a3}% / ${a1}%`);
    await press('KeyZ', { ctrl: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 15000, 'Ctrl+Z で印が消える');
    await sleep(800);
    check('Ctrl+Z: 加工前に戻る', (await alphaOf()) === a0);
    await press('KeyZ', { ctrl: true, shift: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 15000, 'やり直し');
    await sleep(600);
    // ベクター化の結果が届いたあとも、積んだ履歴は残る（1 本のまま）
    await ev(`window.__releaseVz(); true`);
    await gotoWs('vector'); // レイヤーの画面ではベクター化の結果を出さない（結果の取り込みはベクターの画面で）
    await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 120000, 'ベクター化の結果');
    await sleep(800);
    await toLayers();
    check('結果が届いたあと: 「元に戻す」ボタンが押せる', await ev(`!document.querySelector('#layers-panel [data-act="undo"]').disabled`));
    await click('#layers-panel [data-act="undo"]');
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 0`, 20000, '結果のあとの元に戻す');
    await sleep(1500);
    check('結果が届いたあとでも、元に戻すで加工前に戻る', (await alphaOf()) === a0);
    await press('KeyZ', { ctrl: true, shift: true });
    await waitFor(`document.querySelectorAll('.ly-dot:not([hidden])').length === 1`, 20000, '結果のあとのやり直し');
    await sleep(1500);
    check('結果が届いたあとでも、やり直すで加工後に戻る', (await alphaOf()) === a1);
  });

  await step('u', '07 書き出し: 幅 1280 / 1000 / 760 / 375px × ライト・ダークで横ずれなし（形式ごと・切り抜きの有無）', async () => {
    await openFile(opt.psd);
    await gotoWs('export');
    await sleep(800);
    for (const fmt of ['svg', 'psd', 'upscaled', 'png']) {
      await click(`#dl-format [data-value="${fmt}"]`);
      await sleep(250);
      for (const [w, h, dark] of [[1280, 800, false], [1280, 800, true], [1000, 800, false], [760, 800, false], [375, 800, false], [375, 800, true]]) {
        await setSize(w, h, dark);
        await sleep(350);
        const hs = await hshift();
        check(`${fmt} @${w}px${dark ? ' dark' : ''}: 横ずれなし（設定欄）`, hs.length === 0, JSON.stringify(hs));
        if (fmt === 'psd' && w === 375) await ev(`document.querySelector('.export').scrollIntoView({ block: 'start' }); true`);
        if (fmt === 'psd' && w === 375) await shot(`u-export-${w}${dark ? '-dark' : ''}`);
      }
    }
    await setSize(1280, 800);
  });

  await step('s', '切り抜きの段 × PSD: 切り抜きを適用 → レイヤーへ移っても外れない → 目を切り替えると外れる（toast）→ 別の PSD でも残らない', async () => {
    e2eQuery = { e2e: '1' }; // 試験用の口（window.__am）を出す
    try {
      const mkCut = `(() => { const i = window.__am.getStageInput().image; const d = new Uint8ClampedArray(i.data); for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width / 2; x++) d[(y * i.width + x) * 4 + 3] = 0; return { image: { data: d, width: i.width, height: i.height }, label: '背景なし' }; })()`;
      const dot = () => ev(`!document.querySelector('#tab-cutout .ws-dot').hidden`);
      const rows = () => ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      await openFile(opt.psd, 'cutout', 'none');
      await sleep(800);
      check('PSD でも切り抜きの入力は合成画像（640×640）', await ev(`window.__am.getStageInput().image.width === 640`));
      await ev(`window.__am.applyCutout(${mkCut})`);
      await sleep(600);
      let r = await rows();
      check('適用: タブ 03 に印・履歴 2 行（元画像・背景なし）', (await dot()) && r.length === 2 && /^背景なし/.test(r[1]) && /true$/.test(r[1]), r.join(' / '));
      check('PSD の切り抜きワークスペースでもベクター化は走らない', (await workers()) === 0, `${await workers()}`);
      await shot('s-cutout-psd');
      await toLayers();
      check('レイヤーへ移っても切り抜きは外れない', await dot());
      await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((r) => r.querySelector('.ly-name').textContent === '背景'); r.querySelector('.ly-eye').click(); return true; })()`);
      await waitFor(`document.querySelector('#tab-cutout .ws-dot').hidden`, 30000, 'レイヤーの目で切り抜きが外れる');
      const t = await text('#toast');
      check('目を切り替えると切り抜きが外れて toast', /切り抜きを外しました/.test(t ?? ''), t);
      r = await rows();
      check('履歴は 1 行に戻る', r.length === 1 && /true$/.test(r[0]), r.join(' / '));
      // レイヤーの加工（レイヤーのパネルの比較表示 = showCompare('layers')）が今までどおり出る回帰は、手順 c・d・n・o が見ている
      // 切り抜きを付けたまま別の PSD を開く → 残らない
      await gotoWs('cutout');
      await ev(`window.__am.applyCutout(${mkCut})`);
      await sleep(500);
      check('（別の PSD の前）切り抜きが付いている', await dot());
      await setFile('#file-input', opt.lea);
      await waitFor(`document.getElementById('file-name').textContent.includes('lea-layers') || document.querySelectorAll('.ly-row').length > 20`, 90000, '別の PSD');
      await sleep(1500);
      r = await rows();
      check('別の PSD を開くと切り抜きは残らない', !(await dot()) && r.length === 1, r.join(' / '));
    } finally { e2eQuery = null; }
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !(opt.aiOff && /Failed to load resource|ERR_CONNECTION_REFUSED|127\.0\.0\.1:518\d/.test(e)));
  console.log(`コンソールのエラー: ${errs.length} 件${opt.aiOff ? `（AI サーバ未接続による通信失敗 ${consoleErrors.length - errs.length} 件は除く）` : ''}`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-layers 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
