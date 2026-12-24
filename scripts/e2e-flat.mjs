// 線画の下塗りの通し確認。Edge を CDP で動かす・Node だけで動く。契約 docs/assetmaker/flat-contract.md。
//
//   node scripts/e2e-flat.mjs --url http://127.0.0.1:5199/ --out-dir C:\\tmp\\e2e-flat [--steps 1,2,3]
//
// 見本の線画は tests/fixtures/flat/fox-line.png（このリポジトリのために描いた物。線の途切れをわざと入れてある）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-light'), steps: null, aiUrl: null, aiOff: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-url') opt.aiUrl = next();
  else if (a === '--ai-off') opt.aiOff = true;
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
mkdirSync(opt.out, { recursive: true });
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// 偽の AI サーバ: 何も使えないが、返事はする（See-through はまだ入れていない）
const fake = createHttp((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Private-Network': 'true' });
  res.end(req.url.startsWith('/api/health') ? JSON.stringify({ ok: true, autosplit: { available: false, reason: 'See-through が入っていません', need_mb: 9000, timeout: 3600 } }) : '{}');
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const AI_URL = `http://127.0.0.1:${fake.address().port}`;

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  fake.close();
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
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.setInterceptFileChooserDialog', { enabled: true }); // 札を押すと出る「ファイルを選ぶ」窓は出さない（中身は setFile で渡す）
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); } catch {}` });
  // ベクター化の依頼を数え、最後に渡した opts を残す。ダウンロード（a.click）を拾う。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__vz = 0; window.__lastOpts = null; const pm = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && m.type === 'vectorize') { window.__vz++; window.__lastOpts = JSON.stringify(m.opts); } return pm.call(this, m, ...r); };
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open(initLs = {}, { keepLs = false } = {}) {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`${keepLs ? '' : 'localStorage.clear();'} ${Object.entries({ 'assetmaker.aiUrl': AI_URL, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
async function waitFor(expr, ms = 20000, what = expr) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await ev(expr)) return (Date.now() - t0) / 1000; } catch { /* 続ける */ }
    await sleep(120);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function setFile(sel, ...paths) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: paths });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ${sel.replace(/['\\]/g, '')}'); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent?.replace(/\\u00a0/g, ' ') ?? null`);
const exists = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function press(key, code, vk, { ctrl = false, text: t } = {}) {
  const modifiers = ctrl ? 2 : 0;
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
}
const pressEnter = () => press('Enter', 'Enter', 13, { text: '\r' });
const pressUndo = () => press('z', 'KeyZ', 90, { ctrl: true });

// ---- 検査の道具 -----------------------------------------------------------------------------
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}
const downloaded = async (ms = 30000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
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

// ---- 入口の道具 -----------------------------------------------------------------------------
const BEAR = join(process.cwd(), 'tests', 'fixtures', 'parts', 'bear.png');
const LEA = join(process.cwd(), 'tests', 'fixtures', 'layers', 'lea-layers.psd');
const wsNow = () => ev(`document.getElementById('app').dataset.ws`);
const seen = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const goal = (g) => click(`.home-card[data-goal="${g}"]`);
const main = () => ev(`document.getElementById('next').hidden ? null : document.querySelector('#next [data-next="main"]').textContent`);
const waitNext = (label, ms = 30000) => waitFor(`!document.getElementById('next').hidden && document.querySelector('#next [data-next="main"]').textContent === ${JSON.stringify(label)}`, ms, `次にすること「${label}」`);
const toastText = () => ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent.replace(/\u00a0/g, ' ') : ''; })()`);
async function pick(path, what = '読み込み') { await setFile('#file-input', path); await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, what); await sleep(500); }
/** はみ出し・切れ（見えている物だけ）。 */
const over = (root) => ev(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth) out.push('ページが横に動く'); const r = document.querySelector(${JSON.stringify(root)}); for (const e of r.querySelectorAll('b, small, button, span, p, h1, h2')) { const q = e.getBoundingClientRect(); if (!q.width || e.closest('[hidden]')) continue; if (q.right > innerWidth + 1 || q.left < -1) out.push('外: ' + e.textContent.trim().slice(0, 16)); if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).textOverflow !== 'ellipsis' && getComputedStyle(e).display !== 'inline') out.push('切れ: ' + e.textContent.trim().slice(0, 16)); } return out; })()`);

const FOX = join(import.meta.dirname, '..', 'tests', 'fixtures', 'flat', 'fox-line.png');
const D = '.fl-dialog';
const ready = (ms = 60000) => waitFor(`!!document.querySelector('${D}[open]') && document.querySelector('${D} .fl-wait').hidden && document.querySelectorAll('${D} .fl-row').length > 0`, ms, '面分けが終わる');
const inDialog = (label) => ev(`(() => { const b = [...document.querySelectorAll('${D} button')].find((x) => x.textContent === ${JSON.stringify(label)}); if (!b) throw new Error('ボタンが無い: ' + ${JSON.stringify(label)}); b.click(); return true; })()`);
/** 絵の画素 → 画面の場所。 */
const where = (x, y) => ev(`(() => { const c = document.querySelector('.fl-canvas'); const [z, a, b] = c.dataset.view.split(' ').map(Number); const r = c.getBoundingClientRect(); return [r.left + a + ${x} * z, r.top + b + ${y} * z]; })()`);
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function tap(x, y) { await sleep(60); const [a, b] = await where(x, y); await mouseClick(a, b); await sleep(120); }
async function drag(pts, extra = {}) {
  const at = []; for (const [x, y] of pts) at.push(await where(x, y));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0][0], y: at[0][1] }); await mouse('mousePressed', ...at[0], extra);
  for (let i = 1; i < at.length; i++) for (let k = 1; k <= 6; k++) { await mouse('mouseMoved', at[i - 1][0] + ((at[i][0] - at[i - 1][0]) * k) / 6, at[i - 1][1] + ((at[i][1] - at[i - 1][1]) * k) / 6, extra); await sleep(15); }
  await mouse('mouseReleased', ...at.at(-1), extra); await sleep(150);
}
/** 画面に出ている絵の色（絵の画素の場所で）。 */
const color = (x, y) => ev(`(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const c = document.querySelector('.fl-canvas'); const [z, a, b] = c.dataset.view.split(' ').map(Number); const k = c.width / c.clientWidth; return [...c.getContext('2d').getImageData(Math.round((a + ${x} * z) * k), Math.round((b + ${y} * z) * k), 1, 1).data].slice(0, 3); })()`);
/** 塗っていない所（薄い市松）。 */
const bare = (c) => Math.min(...c) >= 230 && Math.max(...c) - Math.min(...c) <= 8;
const near = (c, w, t = 3) => c.every((v, i) => Math.abs(v - w[i]) <= t);
const same = async (a, b) => near(await color(...a), await color(...b));
const setColor = (hex) => ev(`(() => { const i = document.querySelector('${D} .fl-color'); i.value = '${hex}'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const setName = (t) => ev(`(() => { const i = document.querySelector('${D} .fl-name'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const setRange = (label, v) => ev(`(() => { const f = [...document.querySelectorAll('${D} .fl-split .field')].find((e) => e.textContent.startsWith(${JSON.stringify(label)})); const i = f.querySelector('input'); i.value = '${v}'; i.dispatchEvent(new Event('input', { bubbles: true })); return f.textContent; })()`);
const list = () => ev(`[...document.querySelectorAll('${D} .fl-row')].map((r) => r.querySelector('.fl-label').textContent)`);
// 見本の絵の中の場所
const FUR = [560, 380]; const FACE = [700, 610]; const EAR_L = [505, 300]; const EAR_R = [895, 300]; const SCARF = [700, 938]; const COAT_L = [540, 1160]; const COAT_R = [860, 1160]; const TAIL = [1200, 1250]; const TIP = [1170, 1060]; const OUT = [60, 60];

async function run() {
  await connect();

  await step('1', '最初の画面から線画を開くと、面に分かれる・途切れから漏れない', async () => {
    await open({});
    await click('#btn-hero-flat'); await pick(FOX); await ready();
    await sleep(300); await shot('1-open');
    const n = (await list()).length; check('面の数は 20〜60', n >= 20 && n <= 60, String(n));
    check('背景は塗らない・頭と背景は別', bare(await color(30, 30)) && !(await same(FUR, OUT)));
    check('頭・顔・えりまき・上着の左右は別の色', !(await same(FUR, FACE)) && !(await same(FACE, SCARF)) && !(await same(SCARF, COAT_L)) && !(await same(COAT_L, COAT_R)));
  });

  await step('2', '面を選んで色と名前を変える・同じ色で塗る・塗らない・元に戻す', async () => {
    await tap(...OUT); check('塗っていない所を選ぶと、窓の中に知らせが出る', await ev(`!document.querySelector('.fl-say').hidden && /塗っていません/.test(document.querySelector('.fl-say').textContent)`));
    await tap(...FUR); await setColor('#e8893a'); await setName('毛');
    check('選んだ面の色が変わる', near(await color(...FUR), [232, 137, 58]), String(await color(...FUR)));
    check('一覧の先頭に名前', (await list())[0] === '毛');
    await inDialog('塗る'); await tap(...EAR_L); await tap(...EAR_R);
    check('ほかの面を同じ色で塗る', near(await color(...EAR_L), [232, 137, 58]) && near(await color(...EAR_R), [232, 137, 58]));
    await press('z', 'KeyZ', 90, { ctrl: true }); await sleep(150);
    check('Ctrl+Z で 1 つ戻る・Ctrl+Y でやり直す', !near(await color(...EAR_R), [232, 137, 58]) && near(await color(...EAR_L), [232, 137, 58]));
    await press('y', 'KeyY', 89, { ctrl: true }); await sleep(150); check('やり直し', near(await color(...EAR_R), [232, 137, 58]));
    await inDialog('選ぶ'); await tap(...COAT_L); await setColor('#2f4a7a'); await setName('上着'); await inDialog('塗る'); await drag([[600, 1180], [860, 1180]]);
    check('なぞって塗る・1 回で戻せる', near(await color(...COAT_R), [47, 74, 122])); await press('z', 'KeyZ', 90, { ctrl: true }); await sleep(150); check('なぞった分が 1 回で戻る', !near(await color(...COAT_R), [47, 74, 122])); await press('y', 'KeyY', 89, { ctrl: true }); await sleep(150);
    await inDialog('塗らない'); await tap(...SCARF); check('塗らない', bare(await color(...SCARF)), String(await color(...SCARF))); await press('z', 'KeyZ', 90, { ctrl: true }); await sleep(150);
    await inDialog('選ぶ'); await tap(...SCARF); await setColor('#c8323c'); await tap(...FACE); await setColor('#fff3e0');
    await shot('2-colors');
  });

  await step('3', '大きく開いた所は「区切る」で分ける・決めた色は残る・分け方のつまみ', async () => {
    check('しっぽは背景とつながっている（開いた所が大きい）', bare(await color(...TAIL)), String(await color(...TAIL)));
    await inDialog('区切る'); await drag([[1088, 1330], [1064, 1354]]); await sleep(200); await ready(); await drag([[968, 1426], [950, 1398]]); await sleep(200); await ready();
    await shot('3-fence');
    await inDialog('選ぶ');
    if (bare(await color(...TAIL))) { await inDialog('新しい色'); await tap(...TAIL); }
    check('区切ると、しっぽだけに色が付く', !bare(await color(...TAIL)) && bare(await color(...OUT)), String(await color(...TAIL)));
    check('決めた色は残る', near(await color(...FUR), [232, 137, 58]) && near(await color(...COAT_R), [47, 74, 122]));
    await inDialog('選ぶ'); await tap(...FUR); await inDialog('塗る'); await tap(...TAIL); await sleep(100);
    const before = (await list()).length; await setRange('すき間', 0); await sleep(600); await ready(); const less = (await list()).length;
    check('すき間を 0 にすると、つながって面が減る', less < before, `${before} → ${less}`);
    await inDialog('戻す'); await sleep(200); check('分け方も元に戻せる', (await list()).length === before);
  });

  await step('4', 'PSD: 線画と、色ごとのレイヤー', async () => {
    await ev(`window.__dl = null; true`); await inDialog('PSD で保存'); await waitFor(`window.__dl !== null`, 60000, 'PSD');
    const d = await ev(`({ name: window.__dl.name, n: window.__dl.b64.length, head: atob(window.__dl.b64.slice(0, 8)).slice(0, 4) })`); check('fox-line_下塗り.psd', d.name === 'fox-line_下塗り.psd' && d.head === '8BPS' && d.n > 50000, JSON.stringify(d));
    await waitFor(`document.querySelector('${D} .fl-wait').hidden`, 10000, '終わる');
  });

  await step('5', '窓の見た目: 1280・760・375、ダーク', async () => {
    for (const [w, hh, dark] of [[1440, 900, false], [1280, 800, true], [760, 900, false], [375, 812, false]]) {
      await setSize(w, hh, dark); await sleep(400); const o = await over(D); check(`${w}px${dark ? ' ダーク' : ''}: はみ出し・切れなし`, o.length === 0, o.join(' / ')); await shot(`5-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800); await sleep(300);
  });

  await step('6', '閉じて開き直すと続きから・レイヤーで開く', async () => {
    const before = await list(); await inDialog('閉じる'); await sleep(200); check('閉じる', !(await seen(D)));
    await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'Digit7', key: '7', bubbles: true, cancelable: true })); true`); await waitFor(`document.getElementById('app').dataset.ws === 'export'`, 5000, '書き出し');
    await click('#btn-flat'); await ready(); check('続きから', (await list()).join() === before.join() && near(await color(...FUR), [232, 137, 58]));
    await inDialog('レイヤーで開く'); await waitFor(`document.getElementById('app').dataset.ws === 'layers' && /線画/.test(document.getElementById('layers').textContent)`, 60000, 'レイヤーの画面'); await sleep(800);
    const t = await text('#layers'); check('レイヤーに 線画・下塗り・毛・上着', ['線画', '下塗り', '毛', '上着'].every((x) => t.includes(x)), t.slice(0, 200)); await shot('6-layers');
  });

  await step('7', '切り抜きで線画を取り出すと、次にすることが「下塗りする」', async () => {
    await open({}); await goal('cutout'); await pick(FOX);
    await ev(`[...document.querySelectorAll('[data-ws-panel="cutout"] button')].find((b) => b.textContent === '線画を取り出す').click(); true`); await waitNext('下塗りする', 60000); await shot('7-next');
    await click('#next [data-next="main"]'); await ready(); check('取り出した線画のまま、面に分かれる', (await list()).length >= 20 && !(await same(FUR, OUT)), String((await list()).length));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
}

try {
  await run();
} finally {
  await cleanup();
}
console.log(failed ? `\n${failed} 件の失敗` : '\nすべて合格');
process.exit(failed ? 1 : 0);
