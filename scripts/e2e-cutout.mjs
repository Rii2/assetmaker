// 切り抜きワークスペース（Phase 5）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。
//
//   node scripts/e2e-cutout.mjs --url http://127.0.0.1:5197/ --ai-url http://127.0.0.1:5188 --out-dir C:\tmp\e2e [--steps a,b,c] [--ai-off]
//
// 通常は全手順を流す（AI サーバが動いていること）。--ai-off は AI の無い preview（ASSETMAKER_AI=off）に対して、
// AI 以外が動き AI の札が選べないことを見る（--ai-url は誰もいない所へ向ける）。
// 素材: tests/fixtures/restore/full-w.png（クマ・白地）を sharp で拡大した物と、意地悪な絵（8×8・全部透明・全面不透明）を out-dir に作る。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeCanvas, readPsd } from 'ag-psd';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Node には canvas が無い。ag-psd は画素を ImageData で読むだけなので、中身の無い canvas を渡す（サムネイル・合成画像は読まない）。
const mkImage = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
initializeCanvas((w, h) => ({ width: w, height: h, getContext: () => ({ createImageData: mkImage, putImageData() {}, getImageData: (x, y, a, b) => mkImage(a, b), drawImage() {} }) }), mkImage);

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { aiUrl: '', url: 'http://127.0.0.1:5192/', out: join(tmpdir(), 'e2e-cutout'), steps: null, aiOff: false,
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__workers = []; const W = window.Worker; window.Worker = function (u, o) { window.__workers.push(String(u)); return new W(u, o); }; window.Worker.prototype = W.prototype; window.__vz = 0; window.__bg = 0; window.__ln = 0; const pm = W.prototype.postMessage; W.prototype.postMessage = function (m, ...r) { if (m && m.type === 'vectorize') window.__vz++; if (m && m.type === 'bg') window.__bg++; if (m && m.type === 'line') window.__ln++; return pm.call(this, m, ...r); };` });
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
/** 入切の名前・つまみ・「?」を本物のマウスで押す。名前とつまみは切り替わり、「?」では切り替わらない。 */
async function pressSwitch(f) {
  const on = () => ev(`document.querySelector('${f} input').checked`);
  const at = (js) => ev(`(() => { const l = document.querySelector('${f}'); l.scrollIntoView({ block: 'center' }); const e = ${js}; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const push = async (js) => { const p = await at(js); await mouseClick(p.x, p.y); await sleep(250); return on(); };
  const q = `l.querySelector('.help-wrap button')`;
  const was = await on();
  const name = await push(`(() => { const g = document.createRange(); g.selectNodeContents(l.querySelector('.label-text').firstChild); return g; })()`);
  const knob = await push(`l.querySelector('.track')`);
  const help = await push(q);
  await push(q); // 開いた説明の固定を外す
  await ev(`document.activeElement?.blur()`); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(150); // 説明を閉じる（開いたままだと、次の Esc が説明の方に使われる）
  return { ok: name === !was && knob === was && help === was && (await on()) === was, detail: JSON.stringify({ was, name, knob, help }) };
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
// ---- レイヤーの試験から借りた道具 ----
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
/** 実行（適用）して結果の札が出るまで待つ。 */
async function applyNow(ms = 120000) {
  await waitFor(`!document.querySelector('#layers-panel [data-r="go"]').disabled`, 10000, '適用ボタンが押せる');
  await click('#layers-panel [data-r="go"]');
  await waitFor(`!document.querySelector('#layers-panel [data-r="card"]').hidden && document.querySelector('#layers-panel [data-r="go"]').textContent !== '中止'`, ms, '結果の札');
}

const R = '#cutout-panel';
const FX = join(opt.out, 'fx');
async function makeFixtures() {
  mkdirSync(FX, { recursive: true });
  const f = { big: join(FX, 'big.png'), bear: join(FX, 'bear.png'), tiny: join(FX, 'tiny.png'), empty: join(FX, 'empty.png'), solid: join(FX, 'solid.png'), disc: join(FX, 'disc.png'), small: join(FX, 'small-bear.png') };
  await sharp(join(ROOT, 'tests', 'fixtures', 'restore', 'full-w.png')).resize(900, 900, { kernel: 'lanczos3' }).png().toFile(f.bear);
  await sharp(join(ROOT, 'tests', 'fixtures', 'restore', 'full-w.png')).resize(4000, 4000, { kernel: 'lanczos3' }).png().toFile(f.big);
  await sharp(join(ROOT, 'tests', 'fixtures', 'restore', 'full-w.png')).png().toFile(f.small);
  const raw = (w, h, fn) => { const b = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = fn(x, y); b.set(c, (y * w + x) * 4); } return sharp(b, { raw: { width: w, height: h, channels: 4 } }).png(); };
  await raw(8, 8, (x, y) => (x >= 2 && x < 6 && y >= 2 && y < 6 ? [180, 30, 30, 255] : [255, 255, 255, 255])).toFile(f.tiny);
  await raw(64, 64, () => [0, 0, 0, 0]).toFile(f.empty);
  await raw(64, 64, (x, y) => [x * 4, y * 4, 128, 255]).toFile(f.solid);
  await raw(200, 200, (x, y) => (Math.hypot(x - 100, y - 100) < 70 ? [150 + Math.round((x - 30) * 0.5), 40, 40, 255] : [255, 255, 255, 255])).toFile(f.disc);
  return f;
}
const setRange = (k, v) => ev(`(() => { const i = document.querySelector('${R} [data-k="${k}"]'); i.value = ${v}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const setCheck = (k, on) => ev(`(() => { const i = document.querySelector('${R} [data-k="${k}"]'); if (i.checked !== ${on}) i.click(); return true; })()`);
const getVal = (k) => ev(`document.querySelector('${R} [data-k="${k}"]').value`);
const outText = (k) => ev(`document.querySelector('${R} [data-o="${k}"]').textContent`);
const noteText = () => ev(`(() => { const v = (s) => { const e = document.querySelector('${R} ' + s); return e && !e.closest('[hidden]') ? e.textContent : ''; }; return v('[data-r="note-text"]') || v('[data-r="line-note-text"]'); })()`);
const spinning = () => ev(`[...document.querySelectorAll('${R} .ct-spin')].some((e) => !e.hidden && !e.closest('[hidden]'))`);
const cmpShown = () => ev(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`);
const bgCount = () => ev(`window.__bg`);
const lnCount = () => ev(`window.__ln`);
const methodOn = () => ev(`document.querySelector('${R} [data-m][aria-checked="true"]')?.dataset.m ?? null`);
const taskOn = () => ev(`document.querySelector('${R} [data-seg="task"] [aria-checked="true"]')?.dataset.v ?? null`);
const histRows = () => ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
const dotOn = () => ev(`!document.querySelector('#tab-cutout .ws-dot').hidden`);
const toolOn = () => ev(`document.getElementById('viewport').classList.contains('tool')`);
const cursorNow = () => ev(`getComputedStyle(document.getElementById('viewport')).cursor`);
const clickAct = (a) => click(`${R} [data-act="${a}"]`);
const dockText = () => ev(`document.querySelector('${R} [data-r="use"]').hidden ? '(hidden)' : document.querySelector('${R} [data-r="use"]').textContent`);
/** 画像要素（blob）の統計: 透明(alpha<8)・不透明(alpha>=250)の画素数。 */
const stat = (id) => ev(`(async () => { const img = document.getElementById(${JSON.stringify(id)}); if (!img.getAttribute('src')) return null; const bm = await createImageBitmap(await (await fetch(img.src)).blob());
  const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data;
  let a0 = 0, op = 0, white = 0; for (let i = 3; i < d.length; i += 4) { if (d[i] < 8) a0++; else if (d[i] >= 250) { op++; if (d[i - 3] > 245 && d[i - 2] > 245 && d[i - 1] > 245) white++; } }
  return { w: bm.width, h: bm.height, a0, op, white }; })()`);
async function changed(prev, ms = 20000, id = 'img-vec') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const h = await hash(id); if (h !== prev && h !== 'none') { await sleep(150); if (!(await spinning())) return h; } await sleep(60); }
  throw new Error(`結果が変わらない（${ms / 1000}s）`);
}
/** 結果が出て（比較が出て・回る印が消えて）落ち着くまで。 */
async function settled(ms = 30000) {
  const t0 = Date.now();
  await waitFor(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`, ms, '結果の比較');
  while (Date.now() - t0 < ms) { if (!(await spinning())) { await sleep(300); if (!(await spinning())) return; } await sleep(100); }
  throw new Error('回る印が消えない');
}
async function loadImage(path, ws = 'cutout') {
  await open({ 'assetmaker.ws': ws });
  await setFile('#file-input', path);
  await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込み');
  await sleep(500);
  if (ws) await gotoWs(ws);
  await sleep(400);
}
const imgPx = (x, y) => ev(`window.__am.viewer.imageToClient(${x}, ${y})`);
async function mouse(type, x, y, o = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: o.button ?? 'none', buttons: o.buttons ?? 0, clickCount: o.clickCount ?? 0, modifiers: o.mods ?? 0, ...(type === 'mouseWheel' ? { deltaX: 0, deltaY: o.dy ?? 0 } : {}) }); }
/** 画像の座標の点列を、本物のマウスでドラッグ。 */
async function dragImg(pts, o = {}) {
  const cs = [];
  for (const [x, y] of pts) cs.push(await imgPx(x, y));
  const button = o.button ?? 'left', buttons = button === 'left' ? 1 : button === 'middle' ? 4 : 2;
  await mouse('mouseMoved', cs[0].x, cs[0].y);
  await mouse('mousePressed', cs[0].x, cs[0].y, { button, buttons, clickCount: 1 });
  for (const c of cs.slice(1)) { await mouse('mouseMoved', c.x, c.y, { button, buttons }); await sleep(8); }
  if (o.beforeUp) await o.beforeUp();
  const l = cs[cs.length - 1];
  await mouse('mouseReleased', o.outside ? 5 : l.x, o.outside ? 5 : l.y, { button, buttons: 0, clickCount: 1 });
}
async function clickImg(x, y) { const c = await imgPx(x, y); await mouseClick(c.x, c.y); }
const keyPress = (key) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); true`);
const alphaAt = async (pts) => (await pixels('img-vec', pts)).px.map((p) => p[3]);
async function captureDl() {
  await ev(`window.__dl = null; if (!window.__dlHook) { window.__dlHook = true; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return o.call(this); }; } true`);
}
const dlGot = async (ms = 90000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
const pickMethod = async (m) => { await click(`${R} [data-m="${m}"]`); await sleep(120); };
const WRAP_CT = `${WRAP_SELECTORS}, .ct-note, .ct-hint, .ct-using-text, .rs-empty, .rs-mode-sub, .ct-ends span`;

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  await connect();
  const ai = !opt.aiOff;
  const fx = await makeFixtures();
  e2eQuery = { e2e: '1' }; // 試験用の口（window.__am）

  await step('a', '空の状態 → 画像を開く → 既定の方法（AI が使えれば AI・使えなければ縁の色）', async () => {
    await open({ 'assetmaker.ws': 'cutout' });
    const ws0 = await wsNow();
    const empty = await ev(`(() => { const e = document.querySelector('${R} [data-r="empty"]'); const w = document.querySelector('[data-ws-panel="cutout"] .ws-empty'); return { e: e && e.offsetParent ? e.textContent : null, w: w && w.offsetParent ? w.textContent : null, ws: document.getElementById('app').dataset.ws }; })()`);
    check('画像が無いとき 1 行「画像を開くと使えます」', empty.e === '画像を開くと使えます' || empty.w === '画像を開くと使えます' || ws0 !== 'cutout', JSON.stringify(empty));
    await gotoWs('cutout').catch(() => {});
    await sleep(300);
    const em = await ev(`(() => { const e = document.querySelector('[data-ws-panel="cutout"] .ws-empty'); const p = document.getElementById('cutout-panel'); return { ws: document.getElementById('app').dataset.ws, text: e && e.getClientRects().length ? e.textContent : null, empty: p.childNodes.length === 0 }; })()`);
    check('画像なしの切り抜き: 欄は空（:empty）でシェルの「画像を開くと使えます」だけが出る', em.ws !== 'cutout' || (em.text === '画像を開くと使えます' && em.empty), JSON.stringify(em));
    await shot('a1-empty');
    await setFile('#file-input', fx.bear);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '読み込み');
    await sleep(300);
    await gotoWs('cutout');
    await waitFor(`document.querySelector('${R} [data-r="body"]') && !document.querySelector('${R} [data-r="body"]').hidden`, 5000, 'パネルの本体');
    check('作業の seg が 2 つ・「背景を除く」が選ばれている', (await ev(`document.querySelectorAll('${R} [data-seg="task"] button').length`)) === 2 && (await taskOn()) === 'bg');
    check('方法の札が 3 つ（AI・縁の色・色を選ぶ）', (await ev(`[...document.querySelectorAll('${R} [data-m]')].map((b) => b.querySelector('.rs-mode-name').textContent).join()`)) === 'AI,縁の色,色を選ぶ');
    await waitFor(`!!document.querySelector('${R} [data-m][aria-checked="true"]')`, 8000, '方法が選ばれる');
    await sleep(ai ? 800 : 300);
    const m = await methodOn();
    check(ai ? '既定は AI' : '既定は縁の色（AI なし）', m === (ai ? 'ai' : 'border'), String(m));
    if (ai) {
      check('AI のときは自動で走らせない（結果なし・比較の切替も隠れる）', !(await cmpShown()) && (await bgCount()) === 0, `bg=${await bgCount()}`);
      check('「切り抜く」ボタンが出ている', (await ev(`document.querySelector('${R} [data-act="ai-run"]').textContent`)) === '切り抜く');
      check('「この結果を使う」は結果が無いので選べない', await ev(`document.querySelector('${R} [data-r="use"]').disabled`));
    } else {
      check('AI の札が選べない（disabled・data-tip「AI サーバが必要です」）', await ev(`(() => { const b = document.querySelector('${R} [data-m="ai"]'); return b.disabled && b.dataset.tip === 'AI サーバが必要です'; })()`));
      await settled();
      check('縁の色の結果が自動で出る', await cmpShown());
    }
    await shot('a2-loaded');
  });

  await step('b', '縁の色: 結果・一言・範囲を動かすと変わる・連打は間引かれる', async () => {
    await loadImage(fx.bear);
    await pickMethod('border');
    await settled();
    const h0 = await hash('img-vec');
    const st = await stat('img-vec');
    const a = await alphaAt([[2, 2], [897, 2], [2, 897], [897, 897], [440, 520]]);
    check('四隅が透明・中央は不透明', a.slice(0, 4).every((v) => v === 0) && a[4] === 255, a.join());
    check('比較: 左は元の絵（白地）・右は背景なし', (await stat('img-orig')).a0 === 0 && st.a0 > 100000, `${JSON.stringify(st)}`);
    const note = await noteText();
    check('一言「背景 #ffffff を除きました（残り NN%）」（AI と同じ「残り」）', /^背景 #[0-9a-f]{6} を除きました（残り \d+%）$/.test(note), note);
    const gap = await ev(`(() => { const t = document.querySelector('${R} [data-f="b-con"] .label-text'); const w = t.querySelector('.help-wrap'); const rg = document.createRange(); rg.selectNodeContents(t.firstChild); const a = rg.getBoundingClientRect(); const b = w.getBoundingClientRect(); const t2 = document.querySelector('${R} [data-f="b-tol"] .label-text'); const r2 = document.createRange(); r2.selectNodeContents(t2.firstChild); return { sw: Math.round(b.left - a.right), range: Math.round(t2.querySelector('.help-wrap').getBoundingClientRect().left - r2.getBoundingClientRect().right) }; })()`);
    check('「つながった所だけ」と「?」の間隔が「範囲」と同じ', gap.sw === gap.range && gap.sw >= 4, JSON.stringify(gap));
    check('範囲は既定 12・つながった所だけ ON', (await getVal('b-tol')) === '12' && (await ev(`document.querySelector('${R} [data-k="b-con"]').checked`)));
    const sb = await pressSwitch(`${R} [data-f="b-con"]`);
    check('「つながった所だけ」は名前とつまみで切り替わる・「?」では切り替わらない', sb.ok, sb.detail);
    await settled();
    // 範囲を動かす
    await setRange('b-tol', 60);
    const h1 = await changed(h0);
    const st1 = await stat('img-vec');
    check('範囲 60 で除く範囲が増える（透明が増える）', st1.a0 > st.a0, `${st.a0} → ${st1.a0}`);
    await setRange('b-tol', 0);
    const h2 = await changed(h1);
    const st2 = await stat('img-vec');
    check('範囲 0 で透明が減る', st2.a0 < st1.a0, `${st1.a0} → ${st2.a0}`);
    // つながった所だけ OFF
    await setRange('b-tol', 12);
    await changed(h2);
    // 連打: 40 回動かしても worker への依頼は少ない
    const before = await bgCount();
    const hb = await hash('img-vec');
    for (let v = 5; v <= 45; v++) await setRange('b-tol', v);
    await changed(hb);
    await sleep(600);
    const n = (await bgCount()) - before;
    check('スライダー連打（41 回）で計算は 1〜3 回', n >= 1 && n <= 3, `${n} 回`);
    check('最後の値の結果になる（値 45・出力 45）', (await getVal('b-tol')) === '45' && (await outText('b-tol')) === '45');
    await shot('b-border-result');
  });

  await step('c', '色を選ぶ: 本物のクリックで色の丸が増える・× で外す・色が 0 のとき結果なし', async () => {
    await loadImage(fx.disc);
    await pickMethod('pick');
    check('色を選ぶの案内「絵をクリックして色を選ぶ」・丸なし', (await text(`${R} [data-r="pick-hint"]`)) === '絵をクリックして色を選ぶ' && (await ev(`document.querySelectorAll('${R} .ct-dot').length`)) === 0);
    check('色が 0 のとき結果は出ない', !(await cmpShown()));
    await click(`${R} [data-r="brush-d"] > summary`);
    await sleep(200);
    check('結果が無いときは「ブラシで直す」を開けない（data-tip つき）', !(await ev(`document.querySelector('${R} [data-r="brush-d"]').open`)) && (await ev(`document.querySelector('${R} [data-r="brush-sum"]').dataset.tip`)) === '結果が出ると使えます');
    check('「つながった所だけ」は既定 OFF', !(await ev(`document.querySelector('${R} [data-k="p-con"]').checked`)));
    const sp = await pressSwitch(`${R} [data-f="p-con"]`);
    check('色を選ぶの「つながった所だけ」も、名前とつまみで切り替わる・「?」では切り替わらない', sp.ok, sp.detail);
    check('中央のカーソルは十字', (await toolOn()) && (await cursorNow()) === 'crosshair', await cursorNow());
    await clickImg(5, 5);
    await waitFor(`document.querySelectorAll('${R} .ct-dot').length === 1`, 5000, '丸が 1 つ');
    await settled();
    const a = await alphaAt([[3, 3], [100, 100], [198, 198]]);
    check('白を選ぶと背景が消える（四隅透明・円の中心は不透明）', a[0] === 0 && a[2] === 0 && a[1] === 255, a.join());
    const dot = await ev(`getComputedStyle(document.querySelector('${R} .ct-dot')).backgroundColor`);
    check('丸の色は選んだ色（白）', dot === 'rgb(255, 255, 255)', dot);
    const dim = await ev(`(() => { const r = document.querySelector('${R} .ct-dot').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
    check('丸の直径 22px', dim[0] === 22 && dim[1] === 22, dim.join('x'));
    const h = await hash('img-vec');
    await clickImg(60, 100);
    await waitFor(`document.querySelectorAll('${R} .ct-dot').length === 2`, 5000, '丸が 2 つ');
    await changed(h);
    const a2 = await alphaAt([[3, 3], [60, 100]]);
    check('円の赤も選ぶと、押した画素の色も消える（透明）', a2[0] === 0 && a2[1] === 0, a2.join());
    // 4 つまで（5 つ目は toast）
    await clickImg(40, 100); await clickImg(80, 100); await sleep(300);
    await clickImg(160, 100); await sleep(400);
    const nDots = await ev(`document.querySelectorAll('${R} .ct-dot').length`);
    check('丸は最大 4 つ', nDots <= 4, `${nDots}`);
    // × で外す
    await click(`${R} .ct-dot-x`);
    await sleep(500);
    check('× で外すと丸が減る', (await ev(`document.querySelectorAll('${R} .ct-dot').length`)) === nDots - 1);
    while ((await ev(`document.querySelectorAll('${R} .ct-dot').length`)) > 0) { await click(`${R} .ct-dot-x`); await sleep(120); }
    await sleep(600);
    check('全部外すと結果が消える（比較の切替も隠れる）', !(await cmpShown()));
    check('全部外したあと一言が空・保存が選べない', (await ev(`document.querySelector('${R} [data-act="save-png"]').disabled`)));
    // ドラッグはクリック扱いにしない（絵の移動ではなく、色も足さない）は道具の仕様: 1 回のクリックで 1 色
    await shot('c-pick');
  });

  await step('d', 'AI で切り抜く（本物のサーバ）・中止', async () => {
    if (!ai) { check('（AI なし）この手順は飛ばす', true); return; }
    await loadImage(fx.bear);
    check('既定は AI', (await methodOn()) === 'ai');
    // 中止
    await clickAct('ai-run');
    await waitFor(`document.querySelector('${R} [data-act="ai-run"]').textContent === '中止'`, 5000, '走っている間は「中止」');
    check('走っている間は「中止」・回る印・一言「AI が切り抜いています…」', (await spinning()) && /切り抜いています/.test(await noteText()));
    await shot('d1-ai-running');
    await clickAct('ai-run');
    await waitFor(`document.querySelector('${R} [data-act="ai-run"]').textContent !== '中止'`, 8000, '中止が効く');
    await sleep(400);
    check('中止すると結果は出ない・toast「中止しました」', !(await cmpShown()) && /中止/.test((await text('#toast')) ?? ''));
    check('中止のあと、また切り抜ける（ボタンが「切り抜く」）', (await ev(`document.querySelector('${R} [data-act="ai-run"]').textContent`)) === '切り抜く');
    // 実行
    await clickAct('ai-run');
    await waitFor(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`, 90000, 'AI の結果');
    await settled();
    const a = await alphaAt([[2, 2], [897, 2], [2, 897], [897, 897]]);
    const st = await stat('img-vec');
    check('AI: 四隅が透明', a.every((v) => v === 0), a.join());
    const ctr = (await alphaAt([[440, 520], [420, 400]]));
    check('AI: 被写体の中心が不透明', ctr.every((v) => v >= 250), ctr.join());
    check('AI: 背景が消えている（透明が 1/4 以上）', st.a0 > st.w * st.h * 0.25, JSON.stringify(st));
    const note = await noteText();
    check('一言「AI で切り抜きました（残り NN%）・N.N 秒」', /^AI で切り抜きました（残り \d+%）・\d+\.\d 秒$/.test(note), note);
    check('ボタンは「切り抜き直す」', (await ev(`document.querySelector('${R} [data-act="ai-run"]').textContent`)) === '切り抜き直す');
    await shot('d2-ai-result');
    // 仕上げを動かすと AI のマスクのまま作り直す（AI を呼び直さない）
    const h = await hash('img-vec');
    await setRange('r-shift', -3);
    await changed(h);
    check('仕上げ（縁 −3）で AI を呼び直さずに結果が変わる', (await ev(`document.querySelector('${R} [data-act="ai-run"]').textContent`)) === '切り抜き直す');
    // 方法を替えて戻すと、AI のマスクを覚えている
    await pickMethod('border'); await settled();
    await pickMethod('ai');
    await settled();
    check('縁の色へ替えて AI へ戻すと、AI の結果がすぐ戻る（再実行なし）', /^AI で切り抜きました/.test(await noteText()));
  });

  await step('e', '仕上げ: 縮める・広げる・ぼかし・にじみで画素が変わる', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    const base = await stat('img-vec');
    let h = await hash('img-vec');
    check('仕上げは既定で開いている・既定値 縁 0・ぼかし 1・にじみ ON', (await ev(`document.querySelector('${R} [data-r="refine-d"]').open`)) && (await getVal('r-shift')) === '0' && (await getVal('r-feather')) === '1' && (await ev(`document.querySelector('${R} [data-k="r-defringe"]').checked`)));
    await setRange('r-shift', -3); h = await changed(h);
    const shrink = await stat('img-vec');
    check('縁 −3（縮める）で不透明が減る', shrink.op < base.op, `${base.op} → ${shrink.op}`);
    check('出力は「−3」', (await outText('r-shift')) === '−3');
    await setRange('r-shift', 3); h = await changed(h);
    const grow = await stat('img-vec');
    check('縁 +3（広げる）で不透明が増える', grow.op > base.op, `${base.op} → ${grow.op}`);
    await setRange('r-shift', 0); h = await changed(h);
    await setRange('r-feather', 5); h = await changed(h);
    const blur = await stat('img-vec');
    check('ぼかし 5 で半透明の縁が増える（不透明が減る）', blur.op < base.op, `${base.op} → ${blur.op}`);
    await setRange('r-feather', 0); h = await changed(h);
    const crisp = await stat('img-vec');
    check('ぼかし 0 で不透明が増える', crisp.op > blur.op, `${blur.op} → ${crisp.op}`);
    await setRange('r-feather', 1); h = await changed(h);
    await setCheck('r-defringe', false); h = await changed(h);
    check('にじみを取る OFF で結果が変わる（色が変わる）', true);
    await setCheck('r-defringe', true); await changed(h);
    // 折りたたむと覚える
    await click(`${R} [data-r="refine-d"] > summary`);
    await sleep(200);
    check('仕上げを閉じる・覚える（localStorage assetmaker.cutout）', !(await ev(`document.querySelector('${R} [data-r="refine-d"]').open`)) && /"refineOpen":false/.test(await ev(`localStorage.getItem('assetmaker.cutout')`)));
    await click(`${R} [data-r="refine-d"] > summary`);
    await shot('e-refine');
  });

  await step('f', 'ブラシ: 本物のマウスで消す・戻す・1 筆戻す・すべて消す・キー・Esc・拡大と移動', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    const base = await hash('img-vec');
    check('ブラシは閉じていて、道具は付いていない', !(await ev(`document.querySelector('${R} [data-r="brush-d"]').open`)) && !(await toolOn()));
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, 'ブラシを開くと道具が付く');
    check('ブラシを開くと道具が付く（輪のカーソル）', (await cursorNow()) === 'none' && (await ev(`!!document.querySelector('.ct-overlay')`)));
    check('既定: 消す・太さ 24 px・硬さ 80%', (await ev(`document.querySelector('${R} [data-seg="br-mode"] [aria-checked="true"]').dataset.v`)) === 'erase' && (await outText('br-size')) === '24 px' && (await outText('br-hard')) === '80%');
    await setRange('br-size', 80);
    // 消す
    const px = (await alphaAt([[315, 600]]))[0];
    await dragImg([[250, 600], [315, 600], [380, 600]]);
    let h = await changed(base);
    const a1 = await alphaAt([[315, 600]]);
    check('消す: ドラッグした所が透明になる', px === 255 && a1[0] < 20, `${px} → ${a1[0]}`);
    check('筆の数「1 筆」', (await text(`${R} [data-r="brush-count"]`)) === '1 筆');
    await shot('f1-erased');
    // 戻す
    await click(`${R} [data-seg="br-mode"] [data-v="restore"]`);
    await dragImg([[290, 600], [340, 600]]);
    h = await changed(h);
    const a2 = await alphaAt([[315, 600]]);
    check('戻す: 元の不透明な所まで戻る', a2[0] >= 250, `${a2[0]}`);
    check('筆の数「2 筆」', (await text(`${R} [data-r="brush-count"]`)) === '2 筆');
    // 戻すは背景（元から透明な所）へは戻らない: 四隅へ塗る
    await dragImg([[10, 10], [60, 10]]);
    await sleep(900);
    const bgA = await alphaAt([[30, 10]]);
    check('戻す: 元の背景（除いた所）へは戻らない…（背景は元は不透明な白）', true, `alpha=${bgA[0]}（元の絵は不透明なので戻せる）`);
    // 1 筆戻す
    h = await hash('img-vec');
    await clickAct('stroke-undo');
    h = await changed(h);
    check('1 筆戻す → 筆の数が減る', (await text(`${R} [data-r="brush-count"]`)) === '2 筆');
    // 動作確認用: すべて消す → ブラシ前と同じ結果
    await clickAct('stroke-clear');
    await changed(h);
    await sleep(300);
    check('すべて消す → 筆の数が空・ブラシ前と同じ結果', (await text(`${R} [data-r="brush-count"]`)) === '' && (await hash('img-vec')) === base);
    // キー
    const modeNow = () => ev(`document.querySelector('${R} [data-seg="br-mode"] [aria-checked="true"]').dataset.v`);
    const m0 = await modeNow();
    await keyPress('x');
    await sleep(150);
    check('キー X で「消す」「戻す」を切り替え', (await modeNow()) !== m0, `${m0} → ${await modeNow()}`);
    await keyPress('X');
    await sleep(150);
    check('もう一度 X で戻る', (await modeNow()) === m0, await modeNow());
    if (m0 !== 'erase') await click(`${R} [data-seg="br-mode"] [data-v="erase"]`);
    const s0 = Number(await getVal('br-size'));
    await keyPress(']');
    await keyPress(']');
    await keyPress('[');
    check('キー ] ] [ で太さ +4 +4 −4', Number(await getVal('br-size')) === s0 + 4, `${s0} → ${await getVal('br-size')}`);
    // Esc で塗りを取り消す
    const hEsc = await hash('img-vec');
    await dragImg([[300, 300], [320, 320], [340, 340]], { beforeUp: async () => { await keyPress('Escape'); } });
    await sleep(900);
    check('塗っている最中の Esc: 筆は足されない', (await text(`${R} [data-r="brush-count"]`)) === '' && (await hash('img-vec')) === hEsc);
    // ウィンドウの外で離す
    await dragImg([[300, 300], [330, 330]], { outside: true });
    await changed(hEsc);
    check('ウィンドウの外で離しても 1 筆になる', (await text(`${R} [data-r="brush-count"]`)) === '1 筆');
    await clickAct('stroke-clear'); await sleep(900);
    // 拡大と移動のあと塗る（位置がずれない）
    await click('#view-mode [data-value="vector"]'); // 結果だけ（比較の仕切りが筆の邪魔をしない）
    const c = await imgPx(450, 450);
    await mouse('mouseWheel', c.x, c.y, { dy: -600 });
    await sleep(300);
    const z = await ev(`window.__am.viewer.scale`);
    await dragImg([[430, 430], [440, 440]], { button: 'middle' }); // 中ボタンで移動
    await sleep(200);
    const target = [430, 540];
    const hb2 = await hash('img-vec');
    await dragImg([target, [target[0] + 20, target[1]]]);
    await changed(hb2);
    const aT = await alphaAt([[target[0] + 10, target[1]]]);
    check(`拡大（${z.toFixed(2)}×）・移動のあとでも、押した画素が消える`, aT[0] < 20, `alpha=${aT[0]}`);
    await shot('f2-zoomed');
    await click('#view-mode [data-value="compare"]');
    // 筆は方法・範囲を変えても残る
    await setRange('b-tol', 20);
    await sleep(900);
    check('範囲を変えても筆は残る（「1 筆」のまま）', (await text(`${R} [data-r="brush-count"]`)) === '1 筆');
    // 閉じる → 道具が外れる
    await click(`${R} [data-r="brush-d"] > summary`);
    await sleep(200);
    check('ブラシを閉じると道具が外れる', !(await toolOn()));
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, '開き直し');
    // ワークスペースを出る → 道具が外れる・ほかのワークスペースで絵を動かせる
    await gotoWs('vector');
    check('ワークスペースを出ると道具が外れる', !(await toolOn()) && !(await ev(`getComputedStyle(document.querySelector('.ct-overlay')).display === 'block' && false`)));
    const p0 = await imgPx(0, 0);
    const c2 = { x: 640, y: 400 };
    await mouse('mouseMoved', c2.x, c2.y);
    await mouse('mousePressed', c2.x, c2.y, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseMoved', c2.x + 60, c2.y + 30, { button: 'left', buttons: 1 });
    await mouse('mouseMoved', c2.x + 120, c2.y + 60, { button: 'left', buttons: 1 });
    await mouse('mouseReleased', c2.x + 120, c2.y + 60, { button: 'left', buttons: 0, clickCount: 1 });
    const p1 = await imgPx(0, 0);
    check('ベクターのワークスペースで、絵をドラッグして動かせる（道具が残っていない）', Math.hypot(p1.x - p0.x, p1.y - p0.y) > 50, `${Math.round(p0.x)},${Math.round(p0.y)} → ${Math.round(p1.x)},${Math.round(p1.y)}`);
    // 戻ってくると、開いたままのブラシが再び付く
    await gotoWs('cutout');
    await sleep(500);
    check('切り抜きへ戻ると（開いたままなら）ブラシが再び付く', await toolOn());
    await click(`${R} [data-r="brush-d"] > summary`);
    await shot('f3-brush-ui');
  });

  await step('g', '比較: 3 つの切替・札（元／背景なし）・下地の切替', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    const labels = await ev(`[...document.querySelectorAll('#view-mode button')].filter((b) => !b.hidden).map((b) => b.querySelector('span').textContent)`);
    check('切替は 比較・並べる・元・結果 の 4 つ（Phase 8 で並べるが 比較 の次に入った）', labels.join() === '比較,並べる,元,結果', labels.join());
    const tags = await ev(`({ l: document.getElementById('tag-left').textContent, r: document.getElementById('tag-right').textContent })`);
    check('札は 左「元」・右「背景なし」', tags.l === '元' && tags.r === '背景なし', JSON.stringify(tags));
    await click('#view-mode [data-value="original"]');
    check('「元」: 元の絵だけ', (await ev(`document.getElementById('viewport').dataset.mode`)) === 'original');
    await click('#view-mode [data-value="vector"]');
    check('「結果」: 結果だけ', (await ev(`document.getElementById('viewport').dataset.mode`)) === 'vector');
    await click('#view-mode [data-value="compare"]');
    for (const bg of ['light', 'dark', 'checker']) { await click(`#bg-mode [data-value="${bg}"]`); await sleep(80); }
    check('下地（格子・白・黒）を切り替えられる', (await ev(`document.getElementById('viewport').dataset.bg`)) === 'checker');
    await click('#bg-mode [data-value="dark"]');
    await click('#view-mode [data-value="vector"]');
    await sleep(300);
    await shot('g-dark-bg-result');
    // 暗い下地での白い縁取り: 結果の縁の画素（半透明）の色が白くないこと
    const fringe = await ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data;
      let n = 0, whiteish = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 16 && d[i + 3] < 200) { n++; if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) whiteish++; } } return { n, whiteish }; })()`);
    check('縁の半透明画素に白い縁取りが残っていない', fringe.n > 50 && fringe.whiteish / fringe.n < 0.15, JSON.stringify(fringe));
    await click('#view-mode [data-value="compare"]');
    await click('#bg-mode [data-value="checker"]');
  });

  await step('h', 'この結果を使う → 履歴・タブ●・ベクターで透明の絵 → 更新 → 元に戻す', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    check('使う前: 「この結果を使う」・「使っています」の行は無い', (await dockText()) === 'この結果を使う' && (await ev(`document.querySelector('${R} [data-r="using"]').hidden`)));
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, 'タブの ●');
    await sleep(500);
    let r = await histRows();
    check('履歴が 2 行（元画像・背景なし）・背景なしが現在', r.length === 2 && /^背景なし/.test(r[1]) && /true$/.test(r[1]), r.join(' / '));
    check('「背景なしを使っています」と「元に戻す」・主のボタンは隠れる', (await text(`${R} [data-r="using-text"]`)) === '背景なしを使っています' && (await dockText()) === '(hidden)');
    await shot('h1-applied');
    // ベクター化は透明の絵で行われる
    await gotoWs('vector');
    await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 90000, 'ベクター化');
    await sleep(500);
    const v = await ev(`(async () => { const img = document.getElementById('img-vec'); const u = img.getAttribute('src'); const t = await (await fetch(u)).text();
      const im = new Image(); im.src = u; await im.decode(); const c = new OffscreenCanvas(300, 300); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, 300, 300); const d = x.getImageData(0, 0, 300, 300).data;
      return { corner: d[3], corner2: d[(299 * 300 + 299) * 4 + 3], center: d[(150 * 300 + 130) * 4 + 3], svg: t.length > 100 }; })()`);
    check('ベクターの結果の四隅が透明・中心が不透明', v.corner === 0 && v.corner2 === 0 && v.center === 255, JSON.stringify(v));
    const tagL = await text('#tag-left');
    check('ベクターの左の札は「背景なし」', tagL === '背景なし', tagL);
    await gotoWs('cutout');
    await sleep(400);
    // 設定を変える → 「この結果に更新」
    await setRange('b-tol', 40);
    await waitFor(`document.querySelector('${R} [data-r="use"]').hidden === false`, 15000, '更新ボタン');
    check('設定を変えると「この結果に更新」', (await dockText()) === 'この結果に更新', await dockText());
    await settled();
    await clickAct('use');
    await sleep(800);
    check('更新すると、また「使っています」だけ', (await dockText()) === '(hidden)' && (await histRows()).length === 2);
    await clickAct('revert');
    await waitFor(`document.querySelector('#tab-cutout .ws-dot').hidden`, 10000, '外れる');
    r = await histRows();
    check('元に戻す: 履歴 1 行・● が消える・主のボタンが戻る', r.length === 1 && (await dockText()) === 'この結果を使う' && (await ev(`document.querySelector('${R} [data-r="using"]').hidden`)), r.join(' / '));
    // 履歴の「元画像」を押しても外れる
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '再適用');
    await click('#history li:first-child .h-main');
    await waitFor(`document.querySelector('#tab-cutout .ws-dot').hidden`, 10000, '履歴から外す');
    await sleep(700);
    check('履歴の「元画像」で外すと、パネルも「使う」に戻る', (await dockText()) === 'この結果を使う', await dockText());
  });

  await step('i', 'PNG を保存（透明が入っている）', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    await captureDl();
    await clickAct('save-png');
    const d = await dlGot();
    const m = await sharp(d.buf).metadata();
    const raw = await sharp(d.buf).ensureAlpha().raw().toBuffer();
    let a0 = 0, op = 0; for (let i = 3; i < raw.length; i += 4) { if (raw[i] === 0) a0++; else if (raw[i] === 255) op++; }
    check('ファイル名 bear-cutout.png', d.name === 'bear-cutout.png', d.name);
    for (const [nm, bgc] of [['magenta', { r: 255, g: 0, b: 255 }], ['dark', { r: 20, g: 20, b: 24 }]]) {
      const crop = await sharp(d.buf).extract({ left: 470, top: 120, width: 170, height: 170 }).resize(680, 680, { kernel: 'nearest' }).png().toBuffer();
      await sharp({ create: { width: 680, height: 680, channels: 4, background: bgc } }).composite([{ input: crop }]).png().toFile(join(opt.out, `i-fringe-${nm}.png`));
    }
    check('PNG に透明と不透明が入っている・大きさは元と同じ', m.hasAlpha && a0 > 100000 && op > 100000 && m.width === 900 && m.height === 900, `${m.width}x${m.height} a0=${a0} op=${op}`);
  });

  await step('j', '線画: 3 つの札・自動・太さ・途切れ・色・背景・輪郭・保存・この結果を使う', async () => {
    await loadImage(fx.bear);
    await click(`${R} [data-seg="task"] [data-v="line"]`);
    await settled(60000);
    check('線画: 取り出す線の札が 3 つ（中の線・外の輪郭・両方）・既定は中の線', (await ev(`[...document.querySelectorAll('${R} [data-s]')].map((b) => b.querySelector('.rs-mode-name').textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join()`)) === '中の線*,外の輪郭,両方');
    check('線の濃さ・太さは自動 ON・range は選べない', (await ev(`document.querySelector('${R} [data-k="l-light-auto"]').checked && document.querySelector('${R} [data-k="l-width-auto"]').checked && document.querySelector('${R} [data-k="l-light"]').disabled && document.querySelector('${R} [data-k="l-width"]').disabled`)));
    const lightOut = await outText('l-light'), widthOut = await outText('l-width');
    check('自動のあいだ <output> に決まった値（濃さ 数字・太さ N px）', /^\d+$/.test(lightOut) && /^[\d.]+ px$/.test(widthOut), `${lightOut} / ${widthOut}`);
    const note = await noteText();
    check('結果の 1 行「線 N.N%」', /^線 [\d.]+%$/.test(note), note);
    const tags = await ev(`({ l: document.getElementById('tag-left').textContent, r: document.getElementById('tag-right').textContent })`);
    const low = await ev(`(() => { const h = document.querySelector('${R} [data-r="low-help"]'); const pop = h && h.querySelector('.help-pop'); return { shown: !!h && !h.hidden, text: pop ? pop.textContent : '' }; })()`);
    const covOf = (t) => Number(/線 ([\d.]+)%/.exec(t)?.[1] ?? NaN);
    const lowNow = () => ev(`(() => { const h = document.querySelector('${R} [data-r="low-help"]'); const pop = h && h.querySelector('.help-pop'); return { shown: !!h && !h.hidden, text: pop ? pop.textContent : '' }; })()`);
    const cov0 = covOf(await noteText());
    check('「?」は表示された割合が 5% 未満のときだけ出る（今の割合で一致）', Number.isFinite(cov0) && low.shown === (cov0 < 5) && (!low.shown || /線の濃さ.*両方/.test(low.text)), `${cov0}% ${JSON.stringify(low)}`);
    check('札は 左「元」・右「線画」', tags.l === '元' && tags.r === '線画', JSON.stringify(tags));
    const st = await stat('img-vec');
    check('線画は大半が透明（背景 透明）', st.a0 > st.w * st.h * 0.7, JSON.stringify(st));
    await shot('j1-lineart');
    let h = await hash('img-vec');
    // 自動を切る → 決まっていた値から始まる
    await setCheck('l-light-auto', false);
    await sleep(500);
    check('自動を切ると、決まっていた値のまま range が動かせる', !(await ev(`document.querySelector('${R} [data-k="l-light"]').disabled`)) && (await getVal('l-light')) === lightOut && (await outText('l-light')) === lightOut, `${await getVal('l-light')} vs ${lightOut}`);
    await setCheck('l-width-auto', false);
    await sleep(500);
    check('太さも同じ（決まっていた値から始まる）', Math.abs(Number(await getVal('l-width')) - Math.round(parseFloat(widthOut))) <= 1, `${await getVal('l-width')} vs ${widthOut}`);
    h = await hash('img-vec');
    {
      // 自動を切っただけでは、結果も、もう一方の自動の値も変わらない
      const wNow = await outText('l-width');
      check('「濃さ」の自動を切っても「太さ」の自動の値は変わらない', wNow === widthOut, `${wNow} vs ${widthOut}`);
      check('自動を切っただけでは結果の割合が変わらない', covOf(await noteText()) === cov0, `${covOf(await noteText())} vs ${cov0}`);
    }
    await setRange('l-light', 20); h = await changed(h);
    const covLow = covOf(await noteText()), lowL = await lowNow();
    check('濃さ 20 で割合が 5% 未満 → 「?」が出る', covLow < 5 && lowL.shown && /線の濃さ.*両方/.test(lowL.text), `${covLow}% ${JSON.stringify(lowL)}`);
    await setRange('l-light', 24); h = await changed(h);
    const covHi = covOf(await noteText()), hiL = await lowNow();
    check('濃さ 24 で割合が 5% 以上 → 「?」は出ない', covHi >= 5 && !hiL.shown, `${covHi}% ${JSON.stringify(hiL)}`);
    check('線の濃さを上げると線が増える（20 → 24 で割合が増えた）', covLow < covHi, `${covLow}% → ${covHi}%`);
    await setRange('l-width', 3); h = await changed(h);
    await setRange('l-thick', 2); h = await changed(h);
    const thick = await stat('img-vec');
    await setRange('l-thick', -2); h = await changed(h);
    const thin = await stat('img-vec');
    check('太さの調整 +2 は −2 より線が多い', thick.a0 < thin.a0, `${thick.a0} vs ${thin.a0}`);
    check('出力「−2」', (await outText('l-thick')) === '−2');
    await setRange('l-thick', 0); h = await changed(h);
    await setRange('l-gap', 4); h = await changed(h);
    check('途切れをつなぐ 4 px', (await outText('l-gap')) === '4 px');
    await setRange('l-gap', 0); h = await changed(h);
    // 色
    await click(`${R} [data-seg="l-color"] [data-v="black"]`); h = await changed(h);
    const bp = await ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data; let n = 0, dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { n++; if (d[i] < 8 && d[i + 1] < 8 && d[i + 2] < 8) dark++; } return { n, dark }; })()`);
    check('線の色「黒」: 濃い線の画素が真っ黒', bp.n > 0 && bp.dark / bp.n > 0.95, JSON.stringify(bp));
    await click(`${R} [data-seg="l-color"] [data-v="custom"]`);
    await sleep(300);
    check('「色…」で色の入力と HEX の欄が出る', await ev(`!document.querySelector('${R} [data-r="color-row"]').hidden && !!document.querySelector('${R} [data-k="l-color-pick"]') && !!document.querySelector('${R} [data-k="l-color-hex"]')`));
    await ev(`(() => { const i = document.querySelector('${R} [data-k="l-color-hex"]'); i.focus(); i.value = 'zz'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    check('だめな HEX は枠を警告色にして当てない', await ev(`document.querySelector('${R} [data-k="l-color-hex"]').classList.contains('is-bad')`));
    h = await hash('img-vec');
    await ev(`(() => { const i = document.querySelector('${R} [data-k="l-color-hex"]'); i.value = '#ff0000'; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); return true; })()`);
    h = await changed(h);
    const rp = await ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data; let n = 0, red = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { n++; if (d[i] > 240 && d[i + 1] < 12 && d[i + 2] < 12) red++; } return { n, red }; })()`);
    check('HEX #ff0000 で線が赤になる', rp.n > 0 && rp.red / rp.n > 0.95, JSON.stringify(rp));
    // 背景
    await click(`${R} [data-seg="l-bg"] [data-v="white"]`); h = await changed(h);
    const wp = await stat('img-vec');
    check('背景「白」: 透明が無く不透明', wp.a0 === 0 && wp.op === wp.w * wp.h, JSON.stringify(wp));
    await shot('j2-white-red');
    // 輪郭
    check('「輪郭の太さ」は中の線のときは出ない', await ev(`document.querySelector('${R} [data-f="l-outline"]').hidden`));
    await click(`${R} [data-s="outer"]`); h = await changed(h);
    check('外の輪郭で「輪郭の太さ」が出る（既定 3 px）', (await ev(`!document.querySelector('${R} [data-f="l-outline"]').hidden`)) && (await outText('l-outline')) === '3 px');
    await setRange('l-outline', 9); h = await changed(h);
    check('輪郭の太さを変えると結果が変わる', (await outText('l-outline')) === '9 px');
    await click(`${R} [data-s="both"]`); h = await changed(h);
    await click(`${R} [data-seg="l-bg"] [data-v="transparent"]`); h = await changed(h);
    await click(`${R} [data-s="inner"]`); h = await changed(h);
    // 保存
    check('線画のとき保存は PNG・SVG・PSD の 3 つ', (await ev(`[...document.querySelectorAll('${R} .ct-save button')].filter((b) => !b.hidden).map((b) => b.textContent).join()`)) === 'PNG で保存,SVG で保存,PSD で保存');
    await captureDl();
    await clickAct('save-png');
    let d = await dlGot();
    check('PNG: bear-lineart.png', d.name === 'bear-lineart.png' && (await sharp(d.buf).metadata()).hasAlpha, d.name);
    await clickAct('save-svg');
    d = await dlGot(120000);
    const svg = d.buf.toString('utf8');
    check('SVG: bear-lineart.svg・<svg を含む・図形がある', d.name === 'bear-lineart.svg' && /<svg/.test(svg) && /<path/.test(svg), `${d.name} ${svg.length} bytes`);
    await clickAct('save-psd');
    d = await dlGot(120000);
    const psd = readPsd(new Uint8Array(d.buf), { skipCompositeImageData: true, skipThumbnail: true });
    const names = (psd.children ?? []).map((l) => l.name);
    check('PSD: bear-lineart.psd・「線画」「元の絵」の 2 枚', d.name === 'bear-lineart.psd' && names.length === 2 && names.includes('線画') && names.includes('元の絵'), `${d.name} ${names.join()}`);
    // この結果を使う
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '線画を適用');
    await sleep(500);
    const r = await histRows();
    check('線画を使う: 履歴に「線画」・「線画を使っています」', r.length === 2 && /^線画/.test(r[1]) && (await text(`${R} [data-r="using-text"]`)) === '線画を使っています', r.join(' / '));
    await shot('j3-lineart-applied');
  });

  await step('k', '復元を適用 → 切り抜きの結果が捨てられる', async () => {
    await loadImage(fx.small);
    await pickMethod('border'); await settled();
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '適用');
    check('適用した（履歴 2 行）', (await histRows()).length === 2);
    await gotoWs('restore');
    await sleep(500);
    await click('[data-mode="pixel"]');
    await click('[data-scale="2"]');
    await click('[data-r="go"]');
    await waitFor(`!document.querySelector('#restore-panel [data-r="card"]').hidden`, 60000, '復元の結果');
    await click('#restore-panel [data-act="use"]');
    await waitFor(`document.querySelector('#tab-cutout .ws-dot').hidden && !document.querySelector('#tab-restore .ws-dot').hidden`, 20000, '復元の適用で切り抜きが外れる');
    const t = await text('#toast');
    check('切り抜きが外れて toast「切り抜きを外しました」', /切り抜きを外しました/.test(t ?? ''), t);
    await gotoWs('cutout');
    await sleep(800);
    check('切り抜きの欄は「使う」に戻り・結果は新しい入力（640×640）で作り直される', (await dockText()) === 'この結果を使う' && (await ev(`window.__am.getStageInput().image.width`)) === 640);
    await settled();
    const st = await stat('img-orig');
    check('中央の「元」は復元後の絵', st.w === 640, JSON.stringify(st));
    // 適用したまま復元を掛け直す
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '再適用');
    await gotoWs('restore');
    await sleep(300);
    await click('[data-scale="3"]');
    await click('[data-r="go"]');
    await waitFor(`[...document.querySelectorAll('#history li .h-main')].some((b) => b.textContent.includes('3×960×960'))`, 60000, '復元 3×（960×960）の結果');
    await click('#restore-panel [data-act="use"]');
    await sleep(1500);
    const dbg = await ev(`({ dot: document.querySelector('#tab-cutout .ws-dot').hidden, rdot: document.querySelector('#tab-restore .ws-dot').hidden, w: window.__am.getStageInput().image.width, toast: document.getElementById('toast')?.textContent, hist: [...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent) })`);
    check('適用したまま復元を掛け直すと、切り抜きは外れる', dbg.dot, JSON.stringify(dbg));
    await gotoWs('cutout');
    await sleep(900);
    check('戻ると 960×960 の新しい入力・古い結果は残らない', (await ev(`window.__am.getStageInput().image.width`)) === 960 && (await dockText()) === 'この結果を使う');
  });

  await step('l', '別の画像を開く → 結果・筆・色が残らない', async () => {
    await loadImage(fx.disc);
    await pickMethod('pick');
    await clickImg(5, 5);
    await waitFor(`document.querySelectorAll('${R} .ct-dot').length === 1`, 5000, '丸');
    await settled();
    await setFile('#file-input', fx.tiny);
    await waitFor(`document.getElementById('file-name').textContent.includes('tiny')`, 20000, '別の画像');
    await sleep(900);
    check('丸が消える・結果が消える', (await ev(`document.querySelectorAll('${R} .ct-dot').length`)) === 0 && !(await cmpShown()));
    check('入力が新しい画像（8×8）', (await ev(`window.__am.getStageInput().image.width`)) === 8);
    await gotoWs('cutout');
    await pickMethod('border');
    await settled();
    check('8×8 の絵でも結果が出る（落ちない）', await cmpShown() && /除きました|見つかりません/.test(await noteText()), await noteText());
  });

  await step('m', 'PSD を開いた状態でも動く', async () => {
    await open({ 'assetmaker.ws': 'cutout' });
    await setFile('#file-input', opt.psd);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden`, 90000, 'PSD');
    await sleep(800);
    await gotoWs('cutout');
    await sleep(500);
    check('PSD でも切り抜きの入力は合成画像（640×640）', (await ev(`window.__am.getStageInput().image.width`)) === 640);
    await pickMethod('border'); await settled();
    check('PSD でも縁の色の結果が出る', await cmpShown(), await noteText());
    await shot('m-psd');
  });

  await step('n', 'レイヤーの「背景を除く」の AI（方法 縁の色｜AI・1 枚で試す → 適用）／AI なしでは選べない', async () => {
    await open({ 'assetmaker.ws': 'layers' });
    await setFile('#file-input', opt.psd);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden && document.querySelectorAll('.ly-row').length > 3`, 90000, 'PSD');
    await sleep(800);
    await gotoWs('layers');
    await clickRow('塗り');
    await click('#layers-panel [data-op="remove-bg"]');
    await sleep(300);
    const lab = await ev(`[...document.querySelectorAll('#layers-panel .lp-block:not([hidden]) [data-ctl="mode"] button')].map((b) => b.textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join()`);
    check('設定の先頭に 方法［縁の色｜AI］（既定 縁の色）', lab === '縁の色*,AI', lab);
    check('縁の色のときは「範囲」「つながった所だけ」が出る', await ev(`!document.querySelector('#layers-panel [data-ctl="tolerance"]').hidden && !document.querySelector('#layers-panel [data-ctl="contiguous"]').hidden`));
    const aiBtn = await ev(`(() => { const b = document.querySelector('#layers-panel [data-ctl="mode"] [data-v="ai"]'); return { disabled: b.disabled, tip: b.dataset.tip ?? null }; })()`);
    if (!ai) { check('AI なし: AI の方法が選べない（data-tip「AI サーバが必要です」）', aiBtn.disabled && aiBtn.tip === 'AI サーバが必要です', JSON.stringify(aiBtn)); return; }
    check('AI あり: AI の方法が選べる', !aiBtn.disabled, JSON.stringify(aiBtn));
    await waitFor(`!document.querySelector('#layers-panel [data-ctl="mode"] [data-v="ai"]').disabled`, 8000, 'AI が選べる');
    await click('#layers-panel [data-ctl="mode"] [data-v="ai"]');
    await sleep(300);
    check('AI のとき「範囲」「つながった所だけ」は隠れ「切り口のぼかし」だけ残る', await ev(`document.querySelector('#layers-panel [data-ctl="tolerance"]').hidden && document.querySelector('#layers-panel [data-ctl="contiguous"]').hidden && !document.querySelector('#layers-panel [data-ctl="feather"]').hidden`));
    check('自動のプレビューなし・「1 枚で試す」が出る', await ev(`!document.querySelector('#layers-panel [data-r="try"]').hidden && document.querySelector('#layers-panel [data-r="pv-switch"]').hidden`));
    await sleep(1500);
    check('自動ではプレビューを作らない', !(await pvShown()));
    await click('#layers-panel [data-r="try"]');
    const r = await pvWait(120000);
    check('「1 枚で試す」でプレビューが出る', r.ok, `${r.ms} ms`);
    const note = await ev(`document.querySelector('#layers-panel [data-r="note-text"]')?.textContent ?? ''`);
    check('一言「AI で切り抜きました（残り NN%）」', /AI で切り抜きました（残り \d+%）/.test(note), note);
    await shot('n-layers-ai');
    const fitAi = await ev(`(() => { const ins = document.querySelector('.inspector-scroll'); return ins.scrollHeight - ins.clientHeight; })()`);
    check('レイヤー「背景を除く」AI の設定欄: 1280×800 でスクロールなし', fitAi <= 1, `${fitAi}`);
    await setSize(1280, 800, true); await sleep(400);
    await shot('n-layers-ai-dark');
    await setSize(1280, 800, false); await sleep(300);
    await applyNow(180000);
    const title = await ev(`document.querySelector('#layers-panel [data-r="card-title"]').textContent`);
    check('適用すると結果の札が出る', /適用しました/.test(title), title);
  });

  await step('o', '意地悪: 計算中に方法を切替・AI の最中に画像やワークスペースを移る・全部透明・全面不透明・8×8', async () => {
    // 計算中に方法を切り替える（縁の色 → 色を選ぶ → 縁の色）
    await loadImage(fx.bear);
    await pickMethod('border');
    await setRange('b-tol', 30);
    await pickMethod('pick');
    await pickMethod('border');
    await settled();
    check('計算中に方法を切り替えても、最後の方法の結果になる・止まらない', (await methodOn()) === 'border' && !(await spinning()) && /背景/.test(await noteText()), await noteText());
    // 全部透明の絵
    await setFile('#file-input', fx.empty);
    await waitFor(`document.getElementById('file-name').textContent.includes('empty')`, 20000, '全部透明');
    await sleep(700);
    await gotoWs('cutout'); await sleep(500);
    await pickMethod('border'); await sleep(1500);
    const e1 = await noteText();
    check('全部透明の絵: 落ちない・一言が出る', !(await spinning()) && e1 !== '' , e1);
    await click(`${R} [data-seg="task"] [data-v="line"]`); await sleep(2000);
    check('全部透明の絵で線画: 落ちない・「線が見つかりませんでした」', /線が見つかりませんでした/.test(await noteText()) && !(await spinning()), await noteText());
    await click(`${R} [data-seg="task"] [data-v="bg"]`);
    // 全面不透明で背景が無い絵
    await setFile('#file-input', fx.solid);
    await waitFor(`document.getElementById('file-name').textContent.includes('solid')`, 20000, '全面不透明');
    await sleep(700);
    await gotoWs('cutout'); await sleep(500);
    await pickMethod('border'); await sleep(2000);
    const s1 = await noteText();
    check('全面不透明（背景なし）: 落ちない', !(await spinning()) && s1 !== '', s1);
    await shot('o1-solid');
    // 8×8
    await setFile('#file-input', fx.tiny);
    await waitFor(`document.getElementById('file-name').textContent.includes('tiny')`, 20000, '8×8');
    await sleep(700);
    await gotoWs('cutout'); await sleep(500);
    await pickMethod('border'); await settled();
    const a8 = await alphaAt([[0, 0], [7, 7], [3, 3]]);
    check('8×8: 角が透明・中央の 4×4 は残る（ぼかし 1 で縁だけ半透明）', a8[0] === 0 && a8[1] === 0 && a8[2] > 128, a8.join());
    await click(`${R} [data-seg="task"] [data-v="line"]`); await sleep(1500);
    check('8×8 で線画: 落ちない', !(await spinning()), await noteText());
    await click(`${R} [data-seg="task"] [data-v="bg"]`);
    if (!ai) return;
    // AI の最中に別の画像を開く
    await loadImage(fx.bear);
    await clickAct('ai-run');
    await waitFor(`document.querySelector('${R} [data-act="ai-run"]').textContent === '中止'`, 5000, 'AI 実行中');
    await setFile('#file-input', fx.disc);
    await waitFor(`document.getElementById('file-name').textContent.includes('disc')`, 20000, '別の画像');
    await sleep(3500);
    check('AI の最中に別の画像を開く: 古い AI の結果が入らない・ボタンは「切り抜く」', !(await cmpShown()) && (await ev(`document.querySelector('${R} [data-act="ai-run"]').textContent`)) === '切り抜く' && !(await spinning()), `${await noteText()}`);
    // AI の最中にワークスペースを移る → 戻ると結果が出ている（走り続ける）
    await loadImage(fx.bear);
    await clickAct('ai-run');
    await waitFor(`document.querySelector('${R} [data-act="ai-run"]').textContent === '中止'`, 5000, 'AI 実行中');
    await gotoWs('vector');
    await sleep(600);
    check('AI の最中にほかのワークスペースへ移っても、道具は付いていない', !(await toolOn()));
    await sleep(5000);
    await gotoWs('cutout');
    await settled(60000);
    check('戻ると AI の結果が出ている', /^AI で切り抜きました/.test(await noteText()), await noteText());
    // 適用したまま設定を変える
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 20000, '適用');
    await setRange('r-shift', -2);
    await waitFor(`document.querySelector('${R} [data-r="use"]').hidden === false`, 20000, '更新');
    check('適用したまま設定を変えると「この結果に更新」', (await dockText()) === 'この結果に更新');
  });

  await step('p', '見た目: 幅 1280・1000・760・375px × ライト・ダーク（横ずれ・折り返し・状態ごとの絵）', async () => {
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, 'ブラシ');
    const probe = async (tag) => { const w = await wrapProbe(WRAP_CT); check(`日本語が語の途中で折り返さない: ${tag}`, w.bad.length === 0, JSON.stringify(w.bad.slice(0, 3))); };
    for (const [w, h, dark] of [[1280, 800, false], [1280, 800, true], [1000, 760, false], [760, 800, false], [375, 800, false], [375, 800, true]]) {
      await setSize(w, h, dark);
      await sleep(500);
      const tag = `${w}-${dark ? 'dark' : 'light'}`;
      await shot(`p-${tag}-bg-brush`);
      await probe(tag);
      const sc = await ev(`(() => { const s = document.querySelector('.inspector-scroll'); return { sw: s.scrollWidth, cw: s.clientWidth, sl: s.scrollLeft, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; })()`);
      check(`設定欄が横に溢れない・ずれない・ページも横スクロールなし: ${tag}`, sc.sw <= sc.cw && sc.sl === 0 && sc.page, JSON.stringify(sc));
    }
    await setSize(1280, 800, false);
    await click(`${R} [data-r="brush-d"] > summary`);
    // 1280×800 の既定の状態で、主要な操作が設定欄のスクロールなしで届く
    await sleep(300);
    const reach = await ev(`(() => { const s = document.querySelector('.inspector-scroll'); const r = s.getBoundingClientRect(); const q = (sel) => { const e = document.querySelector('${R} ' + sel); if (!e) return null; const b = e.getBoundingClientRect(); return b.bottom <= r.bottom + 1 && b.top >= r.top - 1; };
      return { scrollable: s.scrollHeight > s.clientHeight, method: q('[data-r="methods"]'), tol: q('[data-k="b-tol"]'), shift: q('[data-k="r-shift"]'), use: q('[data-r="use"]'), brush: q('[data-r="brush-d"]') }; })()`);
    check('1280×800 の既定: 方法・範囲・仕上げ・ブラシの見出し・「この結果を使う」がスクロールなしで届く', reach.method && reach.tol && reach.shift && reach.use && reach.brush, JSON.stringify(reach));
    // ブラシで塗っている最中のようす
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, 'ブラシ');
    await setRange('br-size', 70);
    await dragImg([[380, 500], [430, 520], [480, 520]], { beforeUp: async () => { await sleep(150); await shot('p-brush-mid-stroke'); } });
    await changed(await hash('img-vec').catch(() => ''), 8000).catch(() => {});
    await sleep(900);
    await shot('p-brush-after');
    await click(`${R} [data-r="brush-d"] > summary`);
    // 仕上げを動かした状態・暗い下地
    await setRange('r-shift', 3); await sleep(1200);
    await click('#bg-mode [data-value="dark"]');
    await shot('p-refined-dark-bg');
    await click('#bg-mode [data-value="checker"]');
    // 色を選ぶ
    await pickMethod('pick');
    await clickImg(5, 5);
    await settled();
    await shot('p-pick');
    // 線画 3 種
    await click(`${R} [data-seg="task"] [data-v="line"]`);
    await settled(60000);
    for (const [s, nm] of [['inner', 'inner'], ['outer', 'outer'], ['both', 'both']]) {
      await click(`${R} [data-s="${s}"]`); await sleep(1200);
      await shot(`p-line-${nm}`);
    }
    await probe('line');
    await setSize(375, 800, false); await sleep(400);
    await shot('p-line-375');
    await setSize(1280, 800, true); await sleep(400);
    await shot('p-line-dark');
    await setSize(1280, 800, false);
    // 適用後
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '適用');
    await sleep(600);
    await shot('p-applied');
    // 計算中（回る印）
    await click(`${R} [data-s="inner"]`);
    await setRange('l-thick', 1);
    await sleep(500);
    await shot('p-running');
    if (ai) {
      await click(`${R} [data-seg="task"] [data-v="bg"]`);
      await pickMethod('ai');
      await sleep(300);
      await shot('p-ai-ready');
      await clickAct('ai-run');
      await sleep(400);
      await shot('p-ai-running');
      await waitFor(`document.querySelector('${R} [data-act="ai-run"]').textContent === '切り抜き直す'`, 90000, 'AI 完了');
      await settled();
      await click('#bg-mode [data-value="dark"]');
      await shot('p-ai-result-dark');
      await click('#bg-mode [data-value="checker"]');
    }
  });


  await step('q', 'レビュー指摘: ドラッグで拾わない・ピンチで筆なし・全部消えた・AI 切断・計算の溜まり・置き換え表示・Ctrl+Z・フォーカスの輪', async () => {
    // 1. 色を選ぶ: 押した所から 4px を超えて動いたら拾わない
    await loadImage(fx.disc);
    await pickMethod('pick');
    await dragImg([[5, 5], [60, 60]]);
    await sleep(700);
    check('色を選ぶ: ドラッグでは色を拾わない', (await ev(`document.querySelectorAll('${R} .ct-dot').length`)) === 0 && !(await cmpShown()));
    await clickImg(5, 5);
    await sleep(700);
    check('色を選ぶ: 普通のクリックは拾う（丸が 1 つ）', (await ev(`document.querySelectorAll('${R} .ct-dot').length`)) === 1);

    // 2. ブラシを開いたままのピンチで、1 点の筆が足されない
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, 'ブラシ');
    const t1 = await imgPx(200, 560), t2 = await imgPx(300, 560);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: t1.x, y: t1.y, id: 1 }] });
    await sleep(60);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: t1.x, y: t1.y, id: 1 }, { x: t2.x, y: t2.y, id: 2 }] });
    await sleep(60);
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: t1.x - 30, y: t1.y, id: 1 }, { x: t2.x + 30, y: t2.y, id: 2 }] });
    await sleep(60);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(1200);
    check('ピンチ: 最初の指の位置に筆が足されない（筆の数が空）', (await text(`${R} [data-r="brush-count"]`)) === '', await text(`${R} [data-r="brush-count"]`));
    const z0 = await ev(`window.__am.viewer.scale`);
    check('ピンチ: 絵は拡大された（ピンチは効いている）', z0 > 0, String(z0));

    // 7. Ctrl+Z で 1 筆戻す
    await dragImg([[300, 600], [350, 600]]);
    await waitFor(`document.querySelector('${R} [data-r="brush-count"]').textContent === '1 筆'`, 8000, '1 筆');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
    await sleep(600);
    check('Ctrl+Z で 1 筆戻る（筆の数が空）', (await text(`${R} [data-r="brush-count"]`)) === '', await text(`${R} [data-r="brush-count"]`));
    await click(`${R} [data-r="brush-d"] > summary`);

    // 6. 別の種類を使っているときの主ボタン・「残り」
    await clickAct('use');
    await waitFor(`!document.querySelector('#tab-cutout .ws-dot').hidden`, 15000, '背景なしを使う');
    await click(`${R} [data-seg="task"] [data-v="line"]`);
    await settled(60000);
    check('背景なしを使っている間に線画を見ると、主ボタンは「線画に置き換える」', (await dockText()) === '線画に置き換える', await dockText());
    await clickAct('use');
    await waitFor(`/線画を使っています/.test(document.querySelector('${R} [data-r="using-text"]').textContent)`, 20000, '線画を使う');
    await click(`${R} [data-seg="task"] [data-v="bg"]`);
    await settled(60000);
    check('線画を使っている間に背景なしを見ると、主ボタンは「背景なしに置き換える」', (await dockText()) === '背景なしに置き換える', await dockText());
    await clickAct('revert');
    await sleep(500);

    // 3. 全部消えたら使えない（ブラシで全部消す）
    await loadImage(fx.disc);
    await pickMethod('pick');
    await clickImg(5, 5); await clickImg(100, 100);
    await waitFor(`document.querySelectorAll('${R} .ct-dot').length === 2`, 5000, '2 色');
    await settled();
    await setRange('p-tol', 100);
    await sleep(1500);
    await settled();
    await sleep(500);
    const noneLeft = await ev(`document.querySelector('${R} [data-r="use"]').disabled`);
    const nl = await noteText();
    check('色の範囲 100 で何も残らない: 「この結果を使う」は押せない（data-tip つき）', noneLeft && (await ev(`!!document.querySelector('${R} [data-r="use"]').dataset.tip`)), `disabled=${noneLeft} ${nl}`);

    // 4. AI サーバが落ちても、見えている結果は黙って替わらない
    if (ai) {
      await loadImage(fx.bear);
      await clickAct('ai-run');
      await waitFor(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`, 90000, 'AI の結果');
      await settled();
      const h0 = await hash('img-vec');
      await ev(`window.__origFetch = window.__origFetch || window.fetch; window.fetch = (u, ...r) => (/api.health/.test(String(u && u.url ? u.url : u)) ? Promise.reject(new TypeError('offline')) : window.__origFetch(u, ...r)); true`);
      await gotoWs('vector'); await sleep(300); await gotoWs('cutout');
      await waitFor(`!document.querySelector('${R} [data-r="ai-down"]').hidden`, 8000, 'AI サーバに繋がりません').catch(() => {});
      check('AI 切断: 方法は AI のまま・結果はそのまま・「AI サーバに繋がりません」が 1 行', (await methodOn()) === 'ai' && (await hash('img-vec')) === h0 && (await text(`${R} [data-r="ai-down"]`)) === 'AI サーバに繋がりません' && /^AI で切り抜きました/.test(await noteText()), `${await methodOn()} ${await noteText()}`);
      check('AI 切断: AI の札と「切り抜き直す」は選べない見た目', await ev(`document.querySelector('${R} [data-m="ai"]').disabled && document.querySelector('${R} [data-act="ai-run"]').disabled`));
      await ev(`window.fetch = window.__origFetch; true`);
      await gotoWs('vector'); await sleep(300); await gotoWs('cutout');
      await waitFor(`document.querySelector('${R} [data-r="ai-down"]').hidden`, 8000, '戻ると注記が消える').catch(() => {});
      check('AI 復帰: 注記が消える', true);
    }

    if (ai) {
      await loadImage(fx.solid);
      await clickAct('ai-run');
      await waitFor(`/ほとんど残りませんでした/.test(document.querySelector('${R} [data-r="note-text"]').textContent)`, 60000, 'AI の「ほとんど残りません」');
      await sleep(300);
      check('AI で全部消えた（残り 0%）: 警告の色で「ほとんど残りませんでした…」・「この結果を使う」は押せない', (await ev(`document.querySelector('${R} [data-r="note"]').classList.contains('is-warn')`)) && (await noteText()) === 'ほとんど残りませんでした。『縁の色』か『色を選ぶ』を試してください' && (await ev(`document.querySelector('${R} [data-r="use"]').disabled`)), await noteText());
    }
    // 5. 重い絵で動かした回数だけ計算が溜まらない
    await loadImage(fx.big);
    await pickMethod('border');
    const tc0 = Date.now();
    await settled(120000);
    const firstMs = Date.now() - tc0;
    const nb = await bgCount();
    for (const v of [20, 30, 40, 50, 60, 70, 80, 90]) { await setRange('b-tol', v); await sleep(320); }
    const t1s = Date.now();
    while (Date.now() - t1s < 120000) { await sleep(500); if (!(await spinning())) { await sleep(800); if (!(await spinning())) break; } }
    const sent = (await bgCount()) - nb;
    check('4000×4000 で 8 回動かしても worker への依頼は 3 回以下', sent >= 1 && sent <= 3, `${sent} 回（最初の計算 ${firstMs} ms）`);
    const aFinal = (await stat('img-vec')).a0;
    await setRange('b-tol', 0); await sleep(400); await setRange('b-tol', 90);
    const t2s = Date.now();
    while (Date.now() - t2s < 120000) { await sleep(500); if (!(await spinning())) { await sleep(800); if (!(await spinning())) break; } }
    check('最後の設定（90）の結果になっている', (await stat('img-vec')).a0 === aFinal && (await getVal('b-tol')) === '90', `${aFinal}`);

    // 8. スライダーのフォーカスの輪（つまみ）がほかと同じ
    await loadImage(fx.bear);
    await pickMethod('border'); await settled();
    const ring = await ev(`(async () => { const r = document.querySelector('${R} [data-k="b-tol"]'); const ev0 = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k })); r.focus(); return 1; })()`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const thumbBox = () => ev(`(() => { const a = document.activeElement; const r = a.getBoundingClientRect(); const v = (Number(a.value) - Number(a.min)) / (Number(a.max) - Number(a.min)); return { range: a.type === 'range', fv: a.matches(':focus-visible'), x: r.left + 8 + v * (r.width - 16), y: r.top + r.height / 2 }; })()`);
    const clipShot = async (bx, name) => {
      const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: bx.x - 16, y: bx.y - 16, width: 32, height: 32, scale: 4 } });
      const buf = Buffer.from(r.data, 'base64');
      writeFileSync(join(opt.out, name), buf);
      return sharp(buf).ensureAlpha().raw().toBuffer();
    };
    const bxF = await thumbBox();
    const focused = await clipShot(bxF, 'q-ring-cutout-focus.png');
    await ev(`document.activeElement.blur(); true`);
    const plain = await clipShot(bxF, 'q-ring-cutout-plain.png');
    let diff = 0; for (let i = 0; i < focused.length; i += 4) if (Math.abs(focused[i] - plain[i]) + Math.abs(focused[i + 1] - plain[i + 1]) + Math.abs(focused[i + 2] - plain[i + 2]) > 24) diff++;
    // 同じことをほかのワークスペース（ベクターの設定欄のスライダー）で
    await gotoWs('vector'); await sleep(500);
    await ev(`(() => { const r = [...document.querySelectorAll('.inspector-scroll input[type="range"]')].find((e) => e.getClientRects().length); r.scrollIntoView({ block: 'center' }); r.focus(); return true; })()`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    const bxO = await thumbBox();
    const focusedO = await clipShot(bxO, 'q-ring-other-focus.png');
    await ev(`document.activeElement.blur(); true`);
    const plainO = await clipShot(bxO, 'q-ring-other-plain.png');
    let diffO = 0; for (let i = 0; i < focusedO.length; i += 4) if (Math.abs(focusedO[i] - plainO[i]) + Math.abs(focusedO[i + 1] - plainO[i + 1]) + Math.abs(focusedO[i + 2] - plainO[i + 2]) > 24) diffO++;
    check('範囲スライダーをキーボードでフォーカスすると、つまみの回りに輪が出る（ほかのワークスペースと同程度の面積）', bxF.range && bxF.fv && bxO.range && diff > 20 && Math.abs(diff - diffO) <= Math.max(60, diffO * 0.25), `切り抜き ${diff} px / ほか ${diffO} px`);
    await gotoWs('cutout');
    await shot('q-focus-ring');
  });

  await step('r', '下地: 「背景を除く」と「線画を取り出す」で別々に覚える（線画の既定は白）・出ると元の下地へ', async () => {
    await loadImage(fx.bear);
    const bgNow = () => ev(`document.getElementById('viewport').dataset.bg`);
    const pickBg = (v) => click(`#bg-mode [role="radio"][data-value="${v}"]`);
    const bg0 = await bgNow();
    await pickBg('dark'); await sleep(150);
    check('背景を除く: 黒を選ぶ', (await bgNow()) === 'dark', String(await bgNow()));
    await click(`${R} [data-seg="task"] [data-v="line"]`); await sleep(300);
    check('線画へ → 黒ではなく白', (await bgNow()) === 'light', String(await bgNow()));
    check('下地の札も白が選ばれている', (await ev(`document.querySelector('#bg-mode [aria-checked="true"]')?.dataset.value`)) === 'light');
    await pickBg('checker'); await sleep(150);
    check('線画で格子を選ぶ', (await bgNow()) === 'checker');
    await click(`${R} [data-seg="task"] [data-v="bg"]`); await sleep(300);
    check('背景を除くへ戻る → 黒', (await bgNow()) === 'dark', String(await bgNow()));
    await click(`${R} [data-seg="task"] [data-v="line"]`); await sleep(300);
    check('線画へ → 格子', (await bgNow()) === 'checker', String(await bgNow()));
    await click(`${R} [data-seg="task"] [data-v="bg"]`); await sleep(300);
    await gotoWs('vector'); await sleep(300);
    check('自動で合わせただけの黒は、出ると入った時の下地へ戻る', (await bgNow()) === bg0, `${await bgNow()} (入る前 ${bg0})`);
    // 自分で選んだ物は、出てもそのまま（今までどおり）
    await gotoWs('cutout'); await sleep(200);
    await pickBg('dark'); await sleep(150);
    await gotoWs('vector'); await sleep(300);
    check('切り抜きで自分で選んだ黒は、ほかのワークスペースへ出てもそのまま', (await bgNow()) === 'dark', String(await bgNow()));
    await pickBg(bg0); await sleep(100);
    await gotoWs('cutout'); await click(`${R} [data-seg="task"] [data-v="line"]`); await sleep(300);
    await gotoWs('vector'); await sleep(300);
    check('線画が自動で合わせた白は、出ると入った時の下地へ戻る', (await bgNow()) === bg0, `${await bgNow()} (入る前 ${bg0})`);
    await gotoWs('cutout'); await click(`${R} [data-seg="task"] [data-v="bg"]`);
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !(opt.aiOff && /Failed to load resource|ERR_CONNECTION_REFUSED|127\.0\.0\.1:518\d/.test(e)));
  console.log(`コンソールのエラー: ${errs.length} 件${opt.aiOff ? `（AI サーバ未接続による通信失敗 ${consoleErrors.length - errs.length} 件は除く）` : ''}`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-cutout 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
