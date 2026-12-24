// 入口の通し確認（最初の画面・4 つの組・次にすること・書き出し）。Edge を CDP で動かす・Node だけで動く。契約 docs/assetmaker/entrance-contract.md。
//
//   node scripts/e2e-entrance.mjs --url http://127.0.0.1:5199/ --out-dir C:\\tmp\\e2e-entrance [--steps 1,2,3]
//
// AI サーバは使わない。/api/health だけ返す偽サーバを中に立てる（See-through が入っていない PC と同じ返事）。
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
const partsState = `(async () => { const { image: im } = window.__am.stageApi.getWorkingImage(); const m = (x, y, w, h) => ({ x, y, width: w, height: h, data: new Uint8Array(w * h).fill(255) }); const u = im.width / 100; const b = (x, y, w, h) => m(Math.round(x * u), Math.round(y * u), Math.round(w * u), Math.round(h * u)); return window.__am.parts.loadState({ width: im.width, height: im.height, nextId: 3, parts: [{ id: 'p1', name: '頭', kind: 'head', color: '#e5484d', visible: true, mask: b(20, 8, 60, 44) }, { id: 'p2', name: '胴体', kind: 'body', color: '#30a46c', visible: true, mask: b(28, 53, 44, 40) }] }, 'p1'); })()`;
const drafts = (n) => ev(`(async () => { const db = await new Promise((r) => { const q = indexedDB.open('assetmaker.${n}'); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); if (!db || !db.objectStoreNames.length) { db?.close(); return 0; } const k = await new Promise((r) => { const q = db.transaction(db.objectStoreNames[0]).objectStore(db.objectStoreNames[0]).getAllKeys(); q.onsuccess = () => r(q.result.length); }); db.close(); return k; })()`);
const clean = () => ev(`["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); true`);
const S = 'window.__am.scene.debug';

async function run() {
  await connect();

  await step('1', '最初の画面: 目的の札・ほかの入口・自動のパーツ分けの準備（1440・1000・760・375、ライトとダーク）', async () => {
    await open({}); await clean();
    check('見出しは「何をしますか？」・開いた直後はいつもここ', (await text('#hero-title')) === '何をしますか？' && (await wsNow()) === 'import');
    await waitFor(`!document.getElementById('home-split').hidden`, 10000, '準備の知らせ');
    check('See-through が入っていないことが、札の下で分かる', /自動パーツ分けは、一度だけ準備が要ります/.test(await text('#home-split')), await text('#home-split'));
    check('下塗り・照明・ノーマルマップ・作品を開く入口がある', (await ev(`[...document.querySelectorAll('.home-links button')].map((b) => b.textContent).join()`)) === '保存した作品を開く,線画に下塗りする,立体感とノーマルマップを作る,動画に光を当てる,サンプルで試す');
    for (const [w, h, dark] of [[1440, 900, false], [1000, 800, true], [760, 900, false], [375, 812, false], [375, 812, true]]) {
      await setSize(w, h, dark); await sleep(300);
      const o = await over('#hero'); check(`${w}px${dark ? ' ダーク' : ''}: はみ出し・切れなし`, o.length === 0, o.join(' / '));
      await shot(`1-home-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800);
    await click('#btn-split-setup');
    await waitFor(`document.querySelector('#parts-autosplit-dialog')?.open && /setup-see-through/.test(document.querySelector('#parts-autosplit-dialog').innerText)`, 15000, '入れ方の窓');
    check('「くわしく」で入れ方が出る（最初の画面のまま）', (await wsNow()) === 'import');
    await click('#parts-autosplit-dialog [data-r="x"]');
  });

  await step('2', '絵をきれいにする → 背景を消す → パーツに分ける → アニメで動かす → 動画に入れる（下の帯だけで進む）', async () => {
    await open({}); await clean();
    await goal('restore');
    check('絵が無いときは、画面を変えずに絵を選んでもらう', (await wsNow()) === 'import');
    await pick(BEAR);
    check('選んだ目的の画面から始まる', (await wsNow()) === 'restore');
    check('まだ何も終わっていないので、帯は出ない', (await main()) === null);
    await sleep(1500);
    check('開いただけでは、ベクター化もほかの処理も走らない', (await ev(`window.__vz`)) === 0);
    await click('[data-mode="pixel"]'); await sleep(200);
    await click('#restore-panel [data-r="go"]');
    await waitNext('背景を消す', 60000);
    check('復元が終わると「復元ができました」', /復元ができました/.test(await text('#next')));
    const wide = await ev(`window.__am.stageApi.getWorkingImage().image.width`);
    for (const [w, h] of [[1280, 800], [760, 900], [375, 812]]) {
      await setSize(w, h); await sleep(400);
      const o = await over('#next');
      const box = await ev(`(() => { const r = document.getElementById('next').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; })()`);
      check(`${w}px: 帯が画面の中に見え、文が切れない`, o.length === 0 && box.top > 0 && box.bottom <= box.h + 1, `${o.join(' / ')} ${JSON.stringify(box)}`);
      await shot(`2-next-${w}`);
    }
    await click('#next [data-next="more"]'); await sleep(150);
    const menu = await ev(`[...document.querySelectorAll('.next-menu button')].map((b) => b.textContent).join()`);
    check('「ほかの行き先」に、残りの行き先が並ぶ', menu === 'パーツに分ける,色を変える,ベクターにする,立体感とノーマルマップ', menu);
    check('375px でもメニューが画面の中', await ev(`(() => { const r = document.querySelector('.next-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; })()`));
    await press('Escape', 'Escape', 27); await sleep(100);
    check('Esc で閉じて、ボタンへ戻る', await ev(`document.querySelector('.next-menu').hidden && document.activeElement?.dataset.next === 'more'`));
    await setSize(1280, 800); await sleep(200);
    await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'cutout'`, 15000, '切り抜きへ');
    check('復元の結果を使って進む（押し忘れても大きい絵のまま）', (await ev(`window.__am.stageApi.getWorkingImage().image.width`)) > wide, `${wide} → ${await ev(`window.__am.stageApi.getWorkingImage().image.width`)}`);
    await waitNext('パーツに分ける', 60000);
    await sleep(400); await shot('2-cutout');
    await click('#next [data-next="main"]');
    await waitFor(`document.querySelector('#parts-autosplit-dialog')?.open && /setup-see-through/.test(document.querySelector('#parts-autosplit-dialog').innerText)`, 30000, '自動で分ける窓');
    check('切り抜きも使って進む（背景が透明）', await ev(`(() => { const { image: im } = window.__am.stageApi.getWorkingImage(); return im.data[3] === 0; })()`));
    check('AI が入っていなければ、入れ方と、自分で分ける道が出る', (await text('#parts-autosplit-dialog [data-r="close"]')) === '自分で選んで分ける' && /AI がなくても/.test(await text('#parts-autosplit-dialog')));
    await shot('2-split-missing');
    await setSize(375, 812); await sleep(300); await shot('2-split-missing-375'); await setSize(1280, 800);
    await click('#parts-autosplit-dialog [data-r="close"]');
    check('パーツが無い間は、帯は出ない', (await main()) === null);
    check('パーツを入れる', await ev(partsState));
    await waitNext('アニメで動かす');
    await shot('2-parts');
    await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am.rig?.debug?.store.character`, 60000, 'アニメにキャラが入る');
    await ev(`window.__am.rig.debug.store.setView({ step: 3 }); true`);
    await waitNext('動画に入れる');
    await sleep(600); await shot('2-rig');
    await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'scene' && ${S}?.store.project.cast.length === 1`, 30000, '動画に出演する');
    check('動画の画面では、帯は出ない', (await main()) === null);
    await gotoWs('rig'); await waitNext('動画に入れる'); await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'scene'`, 8000, '動画'); await sleep(500);
    check('同じキャラを、2 人に増やさない', (await ev(`${S}.store.project.cast.length`)) === 1);
    await sleep(400); await shot('2-scene');
  });

  await step('3', '最初の画面へ戻る: 開いている物が並び、そこから戻れる・札は今の絵で始まる・まとめて保存', async () => {
    await click('#file-chip');
    await waitFor(`document.getElementById('app').dataset.ws === 'import' && document.querySelectorAll('#home-now-rows .home-row').length === 3`, 15000, '開いている物');
    check('絵・アニメ・動画の 3 つに、絵が付く', (await count('#home-now-rows img')) === 3, await ev(`document.getElementById('home-now-rows').innerText`));
    check('最後の札は「別の絵を開く」になる', (await text('.home-card[data-goal="open"] b')) === '別の絵を開く');
    for (const [w, h, dark] of [[1280, 900, false], [375, 812, false]]) { await setSize(w, h, dark); await sleep(300); const o = await over('#hero'); check(`${w}px: はみ出し・切れなし`, o.length === 0, o.join(' / ')); await shot(`3-home-open-${w}`); }
    await setSize(1280, 800);
    await ev(`window.__dl = null; true`);
    await click('#btn-work-save');
    const d = await downloaded(120000); check('まとめて 1 つのファイルに保存できる', /\.amproj$/.test(d.name), d.name);
    await ev(`document.querySelectorAll('#home-now-rows button')[0].click(); true`);
    check('「戻る」で、その絵の最後の画面へ', (await wsNow()) === 'parts');
    await gotoWs('import'); await goal('cutout');
    check('絵が開いていれば、札はその絵で始まる', (await wsNow()) === 'cutout');
  });

  await step('4', '書き出し: どの画面でも、今の画面の物が出る', async () => {
    const go = () => click('#btn-export-go');
    await gotoWs('restore'); await sleep(500); await ev(`window.__dl = null; true`); await go();
    const a = await downloaded(60000); check('復元: 復元した PNG が落ち、知らせから「ほかの形式で…」へ進める', /-restore-.*\.png$/.test(a.name) && /ほかの形式で/.test(await toastText()), `${a.name} / ${await toastText()}`);
    await gotoWs('cutout'); await sleep(1500); await go();
    const b = await downloaded(60000); check('切り抜き: 切り抜いた PNG が落ちる', /\.png$/.test(b.name), b.name);
    await click('#toast .toast-action'); await waitFor(`document.getElementById('app').dataset.ws === 'export'`, 15000, 'ほかの形式');
    check('ほかの形式の画面では、右上の「書き出し」が今いる所の印になる', (await ev(`document.getElementById('btn-export-go').getAttribute('aria-current')`)) === 'page');
    await gotoWs('color'); await go(); check('色: 書き出しの画面が開く', (await wsNow()) === 'export');
    await gotoWs('parts'); await sleep(600); await go(); await waitFor(`document.getElementById('parts-export-dialog').open`, 5000, 'パーツの書き出し');
    check('パーツ: 書き出しの窓が開く', true); await ev(`document.getElementById('parts-export-dialog').close(); true`);
    await gotoWs('rig'); await go(); await sleep(200); check('アニメ: 「書き出し」の段が開く', (await ev(`window.__am.rig.debug.store.view.step`)) === 4);
    await gotoWs('scene'); await press('e', 'KeyE', 69, { ctrl: true }); await sleep(200); check('動画: Ctrl+E でも「書き出し」の段が開く', (await ev(`${S}.store.view.step`)) === 5);
    await gotoWs('batch'); await sleep(1500); await go(); check('一括: 結果がまだ無いことを言う', /結果がまだありません/.test(await toastText()), await toastText());
  });

  await step('5', '組: 組を選ぶと最後に見た画面・絵が無ければ絵を選んでから・中身のある組に印', async () => {
    const group = (g) => click(`#ws-groups [data-group="${g}"]`);
    await gotoWs('color'); await group('split'); await group('polish');
    check('組へ戻ると、最後に見た画面', (await wsNow()) === 'color');
    check('ほかの組に中身があれば、組の名前に印', await ev(`!document.querySelector('[data-group="split"] .ws-dot').hidden && !document.querySelector('[data-group="move"] .ws-dot').hidden`));
    await shot('5-tabs-1280');
    await setSize(375, 812); await sleep(300); const o = await over('.topbar'); const o2 = await over('#subbar'); check('375px: 組と画面の名前が切れない', o.length + o2.length === 0, [...o, ...o2].join(' / ')); await shot('5-tabs-375'); await setSize(1280, 800);
    await open({}); await clean();
    await gotoWs('rig'); await group('polish');
    check('絵が無いまま「整える」を押すと、画面はそのまま', (await wsNow()) === 'rig');
    await pick(BEAR); check('絵を選ぶと、押した組の画面で始まる', (await wsNow()) === 'restore', await wsNow());
  });

  await step('6', 'PSD: 「キャラを動かす」はそのままアニメへ・「ただ絵を開く」はレイヤーへ', async () => {
    await open({}); await clean();
    await goal('rig'); await setFile('#file-input', LEA);
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am.rig?.debug?.store.character`, 60000, 'PSD からキャラ');
    check('PSD がキャラになる（絵としては開かない）', (await ev(`document.getElementById('app').dataset.state`)) === 'empty');
    await open({}); await clean();
    await goal('open'); await pick(LEA); await waitFor(`document.getElementById('app').dataset.ws === 'layers'`, 10000, 'レイヤー');
    await waitNext('アニメで動かす'); await shot('6-layers');
    await open({}); await clean();
    await goal('open'); await pick(BEAR);
    check('決めずに開いた絵は、復元から（何も始めない）', (await wsNow()) === 'restore' && (await ev(`window.__vz`)) === 0);
  });

  await step('7', 'キャラを動かす: 1 枚の絵なら、パーツ分けと自動で分ける窓まで進む', async () => {
    await open({}); await clean();
    await goal('rig'); await pick(BEAR);
    await waitFor(`document.getElementById('app').dataset.ws === 'parts' && document.querySelector('#parts-autosplit-dialog')?.open`, 20000, '自動で分ける窓');
    await waitFor(`/setup-see-through/.test(document.querySelector('#parts-autosplit-dialog').innerText)`, 15000, '入れ方');
    check('分けるのは、押すまで始まらない', !(await exists('#parts-autosplit-dialog .pt-m-bar')));
    await click('#parts-autosplit-dialog [data-r="close"]');
    check('閉じると、自分で分けられる', await ev(`!document.querySelector('#parts-panel .pt-body').hidden`));
  });

  await step('8', '続きから: 絵つきの札・どこまで進んだか・開くと元の画面', async () => {
    await open({}); await clean(); await reload();
    await goal('cutout'); await pick(BEAR); await waitNext('パーツに分ける', 60000);
    await click('#cutout-panel [data-r="use"]'); await sleep(800);
    const t0 = Date.now(); while ((await drafts('work')) === 0 && Date.now() - t0 < 30000) await sleep(400);
    await sleep(1500); await reload();
    await waitFor(`document.querySelectorAll('#hero-drafts .pj-draft').length === 1`, 15000, '続きから');
    check('小さい絵と「切り抜きまで」が出る', (await count('#hero-drafts img')) === 1 && /切り抜きまで/.test(await text('#hero-drafts')), await text('#hero-drafts'));
    for (const [w, h] of [[1280, 900], [375, 812]]) { await setSize(w, h); await sleep(300); const o = await over('#hero'); check(`${w}px: はみ出し・切れなし`, o.length === 0, o.join(' / ')); await shot(`8-drafts-${w}`); }
    await setSize(1280, 800);
    await ev(`document.querySelector('#hero-drafts .pj-draft button').click(); true`);
    await waitFor(`document.getElementById('app').dataset.ws === 'cutout' && document.getElementById('app').dataset.state === 'loaded'`, 30000, '続きが開く');
    check('切り抜きの画面で続きが開く', true);
  });

  await step('9', 'ほかの入口: 立体感とノーマルマップ・動画の照明・落とす・貼り付け', async () => {
    await open({}); await clean();
    await click('#btn-hero-light'); await pick(BEAR);
    await waitFor(`!!document.querySelector('.lt-dialog[open]')`, 15000, '立体感の窓'); await sleep(500); await shot('9-light');
    check('絵を選ぶと、立体感の窓まで進む', true);
    await open({}); await clean();
    await click('#btn-hero-scene-light');
    await waitFor(`document.getElementById('app').dataset.ws === 'scene' && ${S}?.store.view.step === 6`, 15000, '照明の段');
    check('動画の「照明」の段が開く', true);
    await open({}); await clean();
    const drop = await ev(`(async () => { const c = document.createElement('canvas'); c.width = c.height = 64; c.getContext('2d').fillRect(8, 8, 40, 40); const b = await new Promise((r) => c.toBlob(r)); const dt = new DataTransfer(); dt.items.add(new File([b], 'drop.png', { type: 'image/png' })); const go = (t) => document.body.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true })); go('dragenter'); const s = document.getElementById('drop-text').textContent; go('drop'); return s; })()`);
    check('引いてくると「絵を開く」', drop === '絵を開く', drop);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 15000, '落とした絵');
    await sleep(400);
    check('落とした絵は、復元から', (await wsNow()) === 'restore');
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
