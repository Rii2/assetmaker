// スタジオのタイムラインの通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/studio-contract.md §3。
//
//   node scripts/e2e-rig-timeline.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e-rig-timeline [--steps A,B] --ai-off
//
// 準備: loadSample() → store.addMotion(空の動き) → setView({ step: 3, animId, studio: true })。
// timelineHost の出し入れはステージの仕事。まだ出さないステージのときは、この通しが hidden を外して続ける（その旨を出す）。
// 保存されるファイルは a[download] のクリックを横取りして中身を確かめる（.amchar は ZIP）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-timeline'), steps: null, aiUrl: null, aiOff: false };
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
/** AI サーバに繋ぐのは --ai-url があるときだけ。そうでなければ誰もいない所へ向ける（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const AI_URL = opt.aiUrl && !opt.aiOff ? opt.aiUrl : DEAD_AI;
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
  await ev(`${keepLs ? '' : 'localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n));'} ${Object.entries({ 'assetmaker.aiUrl': AI_URL, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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


// ---- この通しの道具 ------------------------------------------------------------------------
const ID = 'user-e2e00001';
const rigX = (expr) => ev(`(async () => { const d = window.__am.rig.debug; return (${expr}); })()`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
async function intoRig() {
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, 'Alt+0');
  await waitFor(`!!window.__am?.rig?.debug`, 10000, '10 の読み込み'); // 画面が替わった後も、10 の部品はまだ読んでいる途中のことがある
  await sleep(300);
}
const view = () => rigX(`JSON.parse(JSON.stringify(d.store.view))`);
const mot = () => rigX(`JSON.parse(JSON.stringify(d.store.motions.find((m) => m.id === ${JSON.stringify(ID)}) ?? null))`);
const keyTimesOf = (m) => [...new Set((m?.tracks ?? []).flatMap((t) => t.keys.map((k) => Math.round(k.t * 1e6) / 1e6)))].sort((a, b) => a - b);
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const rect = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const keyBtns = (row) => ev(`[...document.querySelectorAll('.tl-row[data-row=${JSON.stringify(row)}] .tl-key')].map((b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: Number(b.dataset.t), on: b.classList.contains('on'), label: b.getAttribute('aria-label') }; })`);
async function mouse(type, x, y, extra = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }); }
async function clickAt(x, y, extra = {}) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, extra); await mouse('mouseReleased', x, y, extra); await sleep(120); }
async function dragMouse(x0, y0, x1, y1) {
  await mouse('mouseMoved', x0, y0);
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= 6; i++) await mouse('mouseMoved', x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * i) / 6);
  await mouse('mouseReleased', x1, y1);
  await sleep(150);
}
const rulerX = async (t) => { const r = await rect('.tl-ruler-track'); const m = await mot(); return { x: r.x + 10 + (t / m.duration) * (r.w - 20), y: r.y + r.h / 2 }; };
const stageTime = () => rigX(`d.stage.time()`);
/** 上の行の部品を text で探して押す（畳まれていれば … を開く）。 */
async function ctlClick(label) {
  const where = await ev(`(() => { const e = [...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(label)}); if (!e) return null; return e.closest('.tl-pop') ? 'pop' : 'top'; })()`);
  if (!where) throw new Error('部品が無い: ' + label);
  if (where === 'pop' && await ev(`document.querySelector('.tl-pop').hidden`)) await click('.tl-more');
  await ev(`[...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(label)}).click(); true`);
  await sleep(120);
}
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ${sel} / ${t}'); e.click(); return true; })()`);
async function applyPose(name) { await ctlClick('ポーズ集 ▾'); await clickText('.ra-menu .ra-mi', name); await sleep(150); }
const rotAt = (m, bone, t) => { const tr = m.tracks.find((x) => x.bone === bone && x.prop === 'rot'); const k = tr?.keys.find((q) => near(q.t, t, 1e-4)); return k ? k.v : null; };
async function prepare() {
  await rigX(`(d.store.character && d.store.load(null), d.store.setTemplate('front-standard'), 0)`);
  await rigX(`d.actions.loadSample()`);
  await waitFor(`!!window.__am.rig.debug.store.character`, 20000, 'サンプルが入る');
  await rigX(`(d.store.motions.filter((m) => m.id === ${JSON.stringify(ID)}).forEach((m) => d.store.removeMotion(m.id, '')), 0)`);
  await rigX(`d.store.addMotion({ version: 1, id: ${JSON.stringify(ID)}, name: '試し', family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: [], builtin: false }, '')`);
  await rigX(`d.store.setView({ step: 3, animId: ${JSON.stringify(ID)}, studio: true })`);
  await sleep(300);
  // 出し入れはステージの仕事。出さないステージならここで外す
  const hidden = await ev(`document.querySelector('.rg-timeline-host')?.hidden ?? null`);
  if (hidden) { console.log('    注: ステージが timelineHost を出していない（STAGE 未反映）。hidden を外して続けます'); await ev(`document.querySelector('.rg-timeline-host').hidden = false; true`); }
  await waitFor(`document.querySelector('.tl-ruler-track')?.getBoundingClientRect().width > 100`, 8000, 'タイムラインが見える');
  await rigX(`d.stage.seek(0)`);
  await sleep(150);
}
const collapseAll = () => ev(`(() => { document.querySelectorAll('.tl-row.tl-group .tl-exp[aria-expanded="true"]').forEach((b) => b.click()); const x = document.querySelector('.tl-row.tl-all .tl-exp'); if (x && x.getAttribute('aria-expanded') === 'true') x.click(); return true; })()`);

async function main() {
  await connect();
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__nextFile = null; const ic = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file' && window.__nextFile) { const f = window.__nextFile; window.__nextFile = null; const bin = atob(f.b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([u], f.name, { type: f.type })); this.files = dt.files; setTimeout(() => this.dispatchEvent(new Event('change')), 0); return; } return ic.call(this); };` });
  await open();
  await intoRig();
  await prepare();

  // 高さの値は、どれも前より 10 大きい: 上の行と目盛りの間に「見えている範囲の帯」（10px）が入った（pro-ui-spec.md §3.1）。行・目盛り・上の行の高さは前と同じ
  await step('A', '見える・畳んだ高さ約 82px・全部の 1 行・開くと 250px 以下', async () => {
    const r = await rect('.tl');
    check('タイムラインが見える', !!r && r.w > 200, JSON.stringify(r));
    check('畳んだ高さは約 82px（上 32・範囲の帯 10・目盛り 16・全部の行 24）', !!r && r.h >= 80 && r.h <= 84, `h=${r?.h}`);
    check('行は「全部」の 1 行', (await count('.tl-row')) === 1 && (await text('.tl-row .tl-lab-text')) === '全部');
    check('上の行の高さ 32・範囲の帯 10・目盛り 16・行 24', (await rect('.tl-top')).h === 32 && (await rect('.tl-bar')).h === 10 && (await rect('.tl-ruler')).h === 16 && (await rect('.tl-row')).h === 24);
    check('動きの名前が出る', (await text('.tl-name')) === '試し');
    check('長さの入力が 1', (await ev(`document.querySelector('.tl-num').value`)) === '1', await ev(`document.querySelector('.tl-num').value`));
    await shot('A-closed');
    await ev(`document.querySelector('.tl-row.tl-all .tl-exp').click(); true`);
    await sleep(200);
    const o = await rect('.tl');
    check('開く → 区分 7 行 + 全部 = 8 行', (await count('.tl-row')) === 8, String(await count('.tl-row')));
    check('開いた高さは 250px 以下', o.h <= 250 && o.h >= 240, `h=${o.h}`);
    const names = await ev(`[...document.querySelectorAll('.tl-row .tl-lab-text')].map((e) => e.textContent).join()`);
    check('区分の名前と順', names === '全部,体,頭,左腕,右腕,左脚,右脚,揺れ物', names);
    await ev(`document.querySelectorAll('.tl-row.tl-group .tl-exp').forEach((b) => b.click()); true`);
    await sleep(200);
    const rows = await count('.tl-row');
    const o2 = await rect('.tl');
    const sc = await ev(`(() => { const s = document.querySelector('.tl-scroll'); return { sh: s.scrollHeight, ch: s.clientHeight }; })()`);
    check(`全部の区分を開く（${rows} 行）でも全体は 250px 以下・行の所がスクロール`, o2.h <= 250 && sc.sh > sc.ch, JSON.stringify({ h: o2.h, ...sc }));
    const bn = await ev(`[...document.querySelectorAll('.tl-row.tl-bone .tl-lab-text')].map((e) => e.textContent).join()`);
    check('骨の名前は labelFor の画面名', /上腕（左）/.test(bn) && /足もと/.test(bn), bn);
    await shot('A-open-all');
    await collapseAll();
    await sleep(150);
    check('畳み直すと 82px', Math.abs((await rect('.tl')).h - 82) <= 2);
  });

  await step('B', 'ポーズ集 → 印が出る・目盛りで時刻が動く', async () => {
    await applyPose('両手を上げる');
    let m = await mot();
    check('動きにキーが入った（トラックあり・時刻 0）', m.tracks.length >= 4 && keyTimesOf(m).join() === '0', JSON.stringify(keyTimesOf(m)));
    const ks = await keyBtns('all');
    check('「全部」の行に印が 1 つ', ks.length === 1, JSON.stringify(ks));
    check('印の aria-label は「全部・0.00 秒のキー」', ks[0]?.label === '全部・0.00 秒のキー', ks[0]?.label);
    const p = await rulerX(0.5);
    await clickAt(p.x, p.y);
    const t = await stageTime();
    check('目盛りを押す → 時刻が 0.5 付近で 1/24 に吸着', near(t, 0.5, 0.05) && Math.abs(t * 24 - Math.round(t * 24)) < 1e-6, String(t));
    const ph = await ev(`(() => { const l = document.querySelector('.tl-ph-line').getBoundingClientRect(); const r = document.querySelector('.tl-ruler-track').getBoundingClientRect(); return (l.left + 1 - r.left - 10) / (r.width - 20); })()`);
    check('再生位置の縦線が時刻の所に動く', near(ph, t, 0.02), String(ph));
    await applyPose('構える');
    m = await mot();
    check('0.5 秒にもキー（時刻 0 と 0.5）', keyTimesOf(m).length === 2 && near(keyTimesOf(m)[1], t, 1e-4), JSON.stringify(keyTimesOf(m)));
    const a = await rulerX(0.2), b = await rulerX(0.8);
    await dragMouse(a.x, a.y, b.x, b.y);
    const t2 = await stageTime();
    check('目盛りをドラッグ → 終点の時刻（0.8 付近・吸着）', near(t2, 0.8, 0.05), String(t2));
    await shot('B-keys');
  });

  await step('C', '印のドラッグ（吸着）・補間・選び・Delete', async () => {
    let ks = await keyBtns('all');
    check('印は 2 つ', ks.length === 2, String(ks.length));
    const r = await rect('.tl-row[data-row="all"] .tl-track');
    const k = ks[1];
    await dragMouse(k.x, k.y, k.x + 0.27 * (r.w - 20), k.y); // 0.5 → 約 0.77 → 吸着で 0.75
    let m = await mot();
    const ts = keyTimesOf(m);
    check('印をドラッグ → キーの時刻が動く（0 と 0.75）', ts.length === 2 && near(ts[1], 18 / 24, 1e-4), JSON.stringify(ts));
    ks = await keyBtns('all');
    check('動かした後も選ばれたまま', ks[1].on === true);
    check('離して 1 手（元に戻す = キーを動かす）', (await rigX(`d.store.undoLabel`)) === 'キーを動かす', String(await rigX(`d.store.undoLabel`)));
    await ev(`document.querySelector('.tl-easebtn').click(); true`);
    await sleep(150);
    // 「曲線…」（③ の曲線の欄へ）が増えた（pro-ui-spec.md §3.4）。名前は、数値の欄の札と同じ物（§4.1）
    check('補間のメニューは 5 種 + 曲線… + キーを消す', (await ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].map((e) => e.textContent).join()`)).replace('✓ ', '') === 'なめらか,一定,だんだん速く,だんだん遅く,止めて切り替え,曲線…,キーを消す');
    await clickText('.ra-menu .ra-mi', 'だんだん速く');
    await sleep(150);
    m = await mot();
    const eases = m.tracks.flatMap((t) => t.keys.filter((q) => near(q.t, 18 / 24, 1e-4)).map((q) => q.ease));
    check('選んだ印のキー全部が ease = in', eases.length > 3 && eases.every((e) => e === 'in'), JSON.stringify(eases.slice(0, 4)));
    ks = await keyBtns('all');
    await mouse('mouseMoved', ks[0].x, ks[0].y);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ks[0].x, y: ks[0].y, button: 'right', buttons: 2, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ks[0].x, y: ks[0].y, button: 'right', buttons: 0, clickCount: 1 });
    await sleep(200);
    check('右クリックで補間のメニュー', (await count('.ra-menu')) === 1);
    await clickText('.ra-menu .ra-mi', '止めて切り替え');
    await sleep(150);
    m = await mot();
    check('0 秒のキーが step に', m.tracks.flatMap((t) => t.keys.filter((q) => near(q.t, 0)).map((q) => q.ease)).every((e) => e === 'step'));
    ks = await keyBtns('all');
    await clickAt(ks[1].x, ks[1].y, { modifiers: 8 });
    ks = await keyBtns('all');
    check('Shift で足す → 2 つ選ばれる', ks.every((q) => q.on), JSON.stringify(ks.map((q) => q.on)));
    const tr = await rect('.tl-row[data-row="all"] .tl-track');
    await clickAt(tr.x + tr.w * 0.45, tr.y + 12);
    ks = await keyBtns('all');
    check('空いた所のクリックで選びを外す', ks.every((q) => !q.on) && (await ev(`document.querySelector('.tl-easebtn').hidden`)));
    await clickAt(ks[1].x, ks[1].y);
    await press('Delete', 'Delete', 46);
    await sleep(200);
    m = await mot();
    check('Delete で選んだ印のキーが消える（残るのは 0 だけ）', keyTimesOf(m).join() === '0', JSON.stringify(keyTimesOf(m)));
    await shot('C-after-delete');
  });

  await step('D', '長さ 2 秒・繰り返し・接地・オニオン・可動域', async () => {
    await rigX(`d.stage.seek(0.5)`);
    await applyPose('指さす');
    const m1 = await mot();
    check('0 と 0.5 にキー', keyTimesOf(m1).length === 2, JSON.stringify(keyTimesOf(m1)));
    if (await ev(`!!document.querySelector('.tl-pop .tl-dur')`)) await click('.tl-more');
    await ev(`(() => { const i = document.querySelector('.tl-num'); i.focus(); i.select(); return true; })()`);
    await send('Input.insertText', { text: '2' });
    await pressEnter();
    await sleep(250);
    const m2 = await mot();
    check('長さ 2 秒（キーの時刻も 2 倍の 0 と 1）', m2.duration === 2 && near(keyTimesOf(m2)[1], 1, 1e-4), JSON.stringify({ d: m2.duration, k: keyTimesOf(m2) }));
    check('長さの変更も 1 手', (await rigX(`d.store.undoLabel`)) === '長さを変える');
    await ctlClick('繰り返し');
    const m3 = await mot();
    const tr = m3.tracks.find((x) => x.bone === 'armUpperL' && x.prop === 'rot');
    const a = tr && [tr.keys[0].v, tr.keys[tr.keys.length - 1].v, tr.keys[tr.keys.length - 1].t];
    check('繰り返しを入れる → loop・0 と長さの値がそろう', m3.loop === true && a && near(a[0], a[1]) && near(a[2], 2), JSON.stringify(a));
    check('繰り返しの切り替えが押された表示', await ev(`[...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.trim() === '繰り返し').getAttribute('aria-pressed') === 'true'`));
    await ctlClick('繰り返し');
    check('もう一度で切れる', (await mot()).loop === false);
    await ctlClick('接地');
    check('接地 → ground: lock', (await mot()).ground === 'lock');
    await ctlClick('接地');
    check('もう一度で外れる（ground が無い）', (await mot()).ground === undefined);
    const v0 = await view();
    await ctlClick('オニオン');
    await ctlClick('可動域');
    const v1 = await view();
    check('オニオン・可動域は view に出る', v1.onion === !v0.onion && v1.limitsOn === !v0.limitsOn, JSON.stringify({ onion: v1.onion, lim: v1.limitsOn }));
    await ctlClick('オニオン');
    await ctlClick('可動域');
    const v2 = await view();
    check('戻せる', v2.onion === v0.onion && v2.limitsOn === v0.limitsOn);
  });

  await step('E', '左右の写し・コピー／貼り付け・ポーズ集の当て方', async () => {
    const m0 = await mot();
    const t = keyTimes2(m0)[1]; // 「指さす」を打った時刻
    await rigX(`d.stage.seek(${t})`);
    await sleep(100);
    const aL = rotAt(m0, 'armUpperL', t), aR = rotAt(m0, 'armUpperR', t);
    await ctlClick('左右の写し');
    const m1 = await mot();
    const aL1 = rotAt(m1, 'armUpperL', t), aR1 = rotAt(m1, 'armUpperR', t);
    check(`左右の写し: 左腕 ${aL} → 右腕が ${-aL}（符号が逆）`, aL !== null && near(aR1 ?? 0, -aL, 1e-3), JSON.stringify({ aL, aR, aL1, aR1 }));
    check('左右の写し: 左腕には右腕の符号が逆の値', near(aL1 ?? 0, -(aR ?? 0), 1e-3), JSON.stringify({ aL1, aR }));
    check('左右の写しは 1 手', (await rigX(`d.store.undoLabel`)) === '左右を写す');
    await ctlClick('コピー');
    await rigX(`d.stage.seek(2)`);
    await sleep(100);
    await ctlClick('貼り付け');
    const m2 = await mot();
    check('貼り付け → 時刻 2 にキー・右腕の値が同じ', keyTimes2(m2).some((x) => near(x, 2, 1e-4)) && near(rotAt(m2, 'armUpperR', 2) ?? 0, aR1 ?? 0, 1e-3), JSON.stringify({ k: keyTimes2(m2), r: rotAt(m2, 'armUpperR', 2) }));
    check('貼り付けも 1 手', (await rigX(`d.store.undoLabel`)) === 'ポーズを貼り付ける');
    await rigX(`d.stage.seek(1.5)`);
    await sleep(100);
    await applyPose('立つ');
    const m3 = await mot();
    check('「立つ」を 1.5 秒に当てる → 今キーのある骨が 0 でキー', near(rotAt(m3, 'armUpperL', 1.5) ?? 99, 0, 1e-3) && near(rotAt(m3, 'armUpperR', 1.5) ?? 99, 0, 1e-3), JSON.stringify({ l: rotAt(m3, 'armUpperL', 1.5) }));
    check('ポーズを当てるも 1 手', (await rigX(`d.store.undoLabel`)) === 'ポーズを当てる');
    check('正面では左右の写しが押せる', await ev(`![...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.trim() === '左右の写し').disabled`));
  });

  await step('F', 'キーボード ←→ で前後のキーへ・骨の行・Delete', async () => {
    await rigX(`d.stage.seek(0)`);
    await ev(`document.querySelector('.tl').focus(); true`);
    await press('ArrowRight', 'ArrowRight', 39);
    await sleep(120);
    const t1 = await stageTime();
    const m = await mot();
    check('→ で次のキーの時刻へ', near(t1, keyTimes2(m)[1], 1e-3), `${t1} / ${JSON.stringify(keyTimes2(m))}`);
    await press('ArrowLeft', 'ArrowLeft', 37);
    await sleep(120);
    check('← で前のキー（0）へ', near(await stageTime(), 0, 1e-3));
    await press('ArrowLeft', 'ArrowLeft', 37);
    check('先頭で ← は動かない', near(await stageTime(), 0, 1e-3));
    await ev(`document.querySelector('.tl-row.tl-all .tl-exp').click(); true`);
    await sleep(100);
    await ev(`[...document.querySelectorAll('.tl-row.tl-group')].find((r) => r.querySelector('.tl-lab-text').textContent === '左腕').querySelector('.tl-exp').click(); true`);
    await sleep(150);
    const lab = await ev(`[...document.querySelectorAll('.tl-row[data-row="b:armUpperL"] .tl-key')].map((b) => b.getAttribute('aria-label')).join('|')`);
    check('骨の行の印は「上腕（左）・0.00 秒のキー」', /^上腕（左）・0\.00 秒のキー/.test(lab), lab);
    const kb = (await keyBtns('b:armUpperL'))[0];
    await clickAt(kb.x, kb.y);
    check('骨の行の印を選ぶと、全部の行の印は「一部」なので選び表示にならない', !(await keyBtns('all'))[0].on && (await keyBtns('b:armUpperL'))[0].on);
    await press('Delete', 'Delete', 46);
    await sleep(200);
    const m2 = await mot();
    check('Delete → その骨のキーだけ消える（上腕・左の 0 秒）', rotAt(m2, 'armUpperL', 0) === null && rotAt(m2, 'armUpperR', 0) !== null, JSON.stringify({ l: rotAt(m2, 'armUpperL', 0) }));
    await shot('F-bone-rows');
    await collapseAll();
  });

  await step('G', '終わる・元に戻す・動きが消えたらスタジオを抜ける', async () => {
    await ctlClick('終わる');
    check('「終わる」→ studio: false', (await view()).studio === false);
    await rigX(`d.store.setView({ studio: true })`);
    await sleep(150);
    check('スタジオへ戻るとタイムラインが描き直される', (await count('.tl-row')) >= 1 && (await text('.tl-name')) === '試し');
    const before = JSON.stringify((await mot()).tracks);
    await pressUndo();
    await sleep(200);
    check('Ctrl+Z → 動きの中身が 1 手戻る', JSON.stringify((await mot()).tracks) !== before);
    const n = await rigX(`(() => { let i = 0; while (d.store.canUndo && i < 200) { d.store.undo(); i++; } return i; })()`);
    await sleep(200);
    check(`全部元に戻す（${n} 手）→ 動きが無くなり studio: false`, (await mot()) === null && (await view()).studio === false, JSON.stringify(await view()));
  });

  await step('H', '枠の配線: animations()・.amchar の保存 → 開く', async () => {
    await prepare();
    await applyPose('両手を上げる');
    await rigX(`d.stage.seek(0.5)`);
    await applyPose('構える');
    const names = await rigX(`d.animations().map((a) => a.id)`);
    check('debug.animations() に自分の動きが入る（プリセットの後ろ）', names.includes(ID) && names[names.length - 1] === ID && names.length >= 15, JSON.stringify(names.slice(-3)));
    await ev(`window.__dl = null; true`);
    await click('.rig-more');
    await click('.rig-menu .rig-mi:first-child');
    const f = await downloaded(60000);
    check('.amchar が保存される', /\.amchar$/.test(f.name) && f.buf.length > 1000, `${f.name} ${f.buf.length}`);
    const files = unzip(f.buf);
    check('ZIP に motions.json がある', files.some((x) => x.name === 'motions.json'), files.map((x) => x.name).join());
    const mj = files.find((x) => x.name === 'motions.json');
    check('motions.json に「試し」', !!mj?.data && mj.data.toString('utf8').includes('試し'));
    await rigX(`(d.store.removeMotion(${JSON.stringify(ID)}, ''), 0)`);
    await sleep(200);
    check('消すと studio が抜ける・animations() から消える', (await view()).studio === false && !(await rigX(`d.animations().some((a) => a.id === ${JSON.stringify(ID)})`)));
    await nextFile(f.name, f.buf);
    await click('.rig-more');
    await click('.rig-menu .rig-mi:nth-child(2)');
    await waitFor(`window.__am.rig.debug.store.motions.some((m) => m.name === '試し')`, 20000, '開く → 動きが戻る');
    check('開く → 自分の動きが戻る', true);
    check('animations() にも戻る', await rigX(`d.animations().some((a) => a.name === '試し' && !a.builtin)`));
    const m = await rigX(`JSON.parse(JSON.stringify(d.store.motions.find((x) => x.name === '試し')))`);
    check('キーも戻っている（0 と 0.5）', keyTimes2(m).length === 2, JSON.stringify(keyTimes2(m)));
  });

  await step('I', '幅 1440／1000／375 × ライト／ダーク: 重なり・横はみ出し 0', async () => {
    await prepare();
    await applyPose('両手を上げる');
    await rigX(`d.stage.seek(0.5)`);
    await applyPose('構える');
    for (const [w, h] of [[1440, 900], [1000, 800], [375, 760]]) {
      for (const dark of [false, true]) {
        await setSize(w, h, dark);
        await sleep(500);
        await collapseAll();
        if (w > 420) { await ev(`document.querySelector('.tl-row.tl-all .tl-exp').click(); document.querySelectorAll('.tl-row.tl-group .tl-exp').forEach((b) => b.click()); true`); await sleep(250); }
        const info = await ev(`(() => {
          const tl = document.querySelector('.tl');
          const r = tl.getBoundingClientRect();
          const top = [...document.querySelectorAll('.tl-top > *')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0);
          const bx = top.map((e) => e.getBoundingClientRect());
          let overlap = 0;
          for (let i = 0; i < bx.length; i++) for (let j = i + 1; j < bx.length; j++) { const a = bx[i], b = bx[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap++; }
          const outTop = bx.filter((b) => b.left < r.left - 0.5 || b.right > r.right + 0.5).length;
          const clipped = [...document.querySelectorAll('.tl-lab-text')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
          const clippedCtl = [...document.querySelectorAll('.tl-top .tl-ctl, .tl-pop .tl-ctl')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
          const keysOut = [...document.querySelectorAll('.tl-key')].filter((k) => { const b = k.getBoundingClientRect(); const t = k.parentElement.getBoundingClientRect(); return b.left < t.left - 1 || b.right > t.right + 1; }).length;
          return { w: r.width, h: r.height, overlap, outTop, clipped, clippedCtl, keysOut, docOver: document.documentElement.scrollWidth - window.innerWidth, tlOver: tl.scrollWidth - tl.clientWidth, inline: document.querySelectorAll('.tl-ctls > *').length, folded: document.querySelectorAll('.tl-pop .tl-ctl').length, rows: document.querySelectorAll('.tl-row').length, exp: document.querySelectorAll('.tl-exp').length, more: !document.querySelector('.tl-more').hidden };
        })()`);
        const tag = `${w}-${dark ? 'dark' : 'light'}`;
        console.log(`      ${tag}: ${JSON.stringify(info)}`);
        check(`${tag}: 上の行の部品が重ならない・はみ出さない`, info.overlap === 0 && info.outTop === 0, JSON.stringify(info));
        check(`${tag}: 横はみ出し 0（ページ・タイムライン）`, info.docOver <= 0 && info.tlOver <= 0, `${info.docOver}/${info.tlOver}`);
        check(`${tag}: 見出し・ボタンの字が切れない`, info.clipped.length === 0 && info.clippedCtl.length === 0, JSON.stringify([info.clipped, info.clippedCtl]));
        check(`${tag}: 印が時間軸の外に出ない`, info.keysOut === 0);
        // 9 → 20: 上の行の物が 12（仕上がり・グラフ・通り道 が増えた）と、いつも … に入る物が 8（音を敷く… から 全体を見る まで。pro-ui-spec.md §3.1）
        if (w === 375) check('375: 全部の 1 行だけ・区分を開けない・部品は全部 … の中', info.rows === 1 && info.exp === 0 && info.inline === 0 && info.more && info.folded === 20, JSON.stringify(info));
        await shot(`I-${tag}`);
        if (info.more) {
          await click('.tl-more');
          await sleep(150);
          const pr = await rect('.tl-pop');
          check(`${tag}: … の小窓が画面の中`, pr.x >= 0 && pr.y >= 0 && pr.x + pr.w <= w + 0.5, JSON.stringify(pr));
          await shot(`I-${tag}-pop`);
          await click('.tl-more');
        }
      }
    }
    await setSize(1280, 800, false);
    await sleep(300);
  });

  await step('K', '修正: 格子の外のキーへ ←→・印を Tab/Enter/Delete・目盛りの ←→・375×667 の … の小窓・ドラッグ中の Ctrl+Z', async () => {
    const ID2 = 'user-e2e00002';
    await prepare();
    await rigX(`(() => { const w = d.animations().find((a) => a.id === 'walk'); if (!w) throw new Error('walk が無い'); const c = JSON.parse(JSON.stringify(w)); Object.assign(c, { id: ${JSON.stringify(ID2)}, name: '歩き（コピー）', builtin: false, baseId: 'walk' }); d.store.addMotion(c, ''); d.store.setView({ animId: ${JSON.stringify(ID2)}, studio: true }); return 0; })()`);
    await sleep(300);
    await waitFor(`document.querySelector('.tl-ruler-track')?.getBoundingClientRect().width > 100`, 8000, 'タイムラインが見える');
    const m2 = await rigX(`JSON.parse(JSON.stringify(d.store.motions.find((m) => m.id === ${JSON.stringify(ID2)})))`);
    const kt = keyTimesOf(m2);
    const offGrid = kt.filter((t) => Math.abs(t * 24 - Math.round(t * 24)) > 1e-3);
    console.log(`      歩き（コピー）のキー: ${JSON.stringify(kt)}（格子の外 ${offGrid.length}）`);
    check('歩きを複製した動きには格子の外のキーがある', offGrid.length > 0, JSON.stringify(kt));
    // ←→ で全部のキーに止まる
    await rigX(`d.stage.seek(0)`);
    await ev(`document.querySelector('.tl').focus(); true`);
    const fwd = [0];
    for (let i = 0; i < kt.length + 2; i++) {
      await press('ArrowRight', 'ArrowRight', 39);
      await sleep(80);
      const t = await stageTime();
      if (near(t, fwd[fwd.length - 1], 1e-4)) break;
      fwd.push(t);
    }
    check('→ で全部のキー（格子の外も）に順に止まる', fwd.length === kt.length && fwd.every((t, i) => near(t, kt[i], 2e-4)), JSON.stringify({ fwd, kt }));
    const back = [fwd[fwd.length - 1]];
    for (let i = 0; i < kt.length + 2; i++) {
      await press('ArrowLeft', 'ArrowLeft', 37);
      await sleep(80);
      const t = await stageTime();
      if (near(t, back[back.length - 1], 1e-4)) break;
      back.push(t);
    }
    check('← で全部のキーを逆に止まる（0.1125 → 0.125 で前へ進めなくならない）', back.length === kt.length && back.every((t, i) => near(t, kt[kt.length - 1 - i], 2e-4)), JSON.stringify({ back }));

    // 印: roving tabindex・Tab で入る・Enter で選ぶ・Delete で消す
    check('行ごとに Tab で入る印は 1 つ（tabindex=0）', (await ev(`document.querySelectorAll('.tl-row[data-row="all"] .tl-key[tabindex="0"]').length`)) === 1 && (await ev(`document.querySelectorAll('.tl-row[data-row="all"] .tl-key[tabindex="-1"]').length`)) === kt.length - 1);
    const sl = await ev(`(() => { const r = document.querySelector('.tl-ruler-track'); return { role: r.getAttribute('role'), tab: r.tabIndex, min: r.getAttribute('aria-valuemin'), max: r.getAttribute('aria-valuemax'), now: r.getAttribute('aria-valuenow'), text: r.getAttribute('aria-valuetext') }; })()`);
    check('目盛りは slider・tabindex=0・valuemin/max/now/valuetext', sl.role === 'slider' && sl.tab === 0 && sl.min === '0' && Number(sl.max) > 0 && sl.now !== null && /^\d+\.\d\d 秒$/.test(sl.text ?? ''), JSON.stringify(sl));
    await rigX(`d.stage.seek(0)`);
    await ev(`document.querySelector('.tl-ruler-track').focus(); true`);
    let onKey = false;
    for (let i = 0; i < 6 && !onKey; i++) { await press('Tab', 'Tab', 9); onKey = await ev(`document.activeElement?.classList.contains('tl-key') ?? false`); }
    check('目盛りから Tab で印に入れる', onKey);
    const first = await ev(`Number(document.activeElement.dataset.t)`);
    check('Tab で入った印は今の時刻（0）に一番近い印', near(first, 0, 1e-3), String(first));
    await press('ArrowRight', 'ArrowRight', 39);
    await sleep(120);
    const second = await ev(`({ t: Number(document.activeElement.dataset.t), onKey: document.activeElement.classList.contains('tl-key') })`);
    check('印で → は同じ行の次の印へフォーカスし、時刻もそこへ動く', second.onKey && second.t > first && near(await stageTime(), kt[1], 2e-4), JSON.stringify({ second, st: await stageTime() }));
    await pressEnter();
    await sleep(120);
    check('Enter で選ぶ（aria-pressed）', await ev(`document.activeElement.getAttribute('aria-pressed') === 'true'`));
    await press('Delete', 'Delete', 46);
    await sleep(250);
    const after = keyTimesOf(await rigX(`JSON.parse(JSON.stringify(d.store.motions.find((m) => m.id === ${JSON.stringify(ID2)})))`));
    check('Delete で選んだ印のキーが消える', !after.some((t) => near(t, second.t, 2e-3)) && after.length < kt.length, JSON.stringify({ after, deleted: second.t }));
    await shot('K-keyboard');

    // 目盛りの ←→ Home End
    await rigX(`d.stage.seek(0.5)`);
    await ev(`document.querySelector('.tl-ruler-track').focus(); true`);
    const t0 = await stageTime();
    await press('ArrowRight', 'ArrowRight', 39);
    await sleep(100);
    const t1 = await stageTime();
    check('目盛りで → は 1 コマ（1/24 秒）進む', near(t1 - t0, 1 / 24, 0.012) && t1 > t0 + 0.02, `${t0} → ${t1}`);
    check('aria-valuetext が時刻に追従する', (await ev(`document.querySelector('.tl-ruler-track').getAttribute('aria-valuetext')`)) === `${t1.toFixed(2)} 秒`, await ev(`document.querySelector('.tl-ruler-track').getAttribute('aria-valuetext')`));
    await press('ArrowLeft', 'ArrowLeft', 37);
    await sleep(100);
    check('目盛りで ← は 1 コマ戻る', near(await stageTime(), t0, 0.012), String(await stageTime()));
    await press('End', 'End', 35);
    await sleep(100);
    const dur = (await rigX(`d.store.motions.find((m) => m.id === ${JSON.stringify(ID2)}).duration`));
    check('End で長さ・Home で 0', near(await stageTime(), dur, 1e-3) && (await (async () => { await press('Home', 'Home', 36); await sleep(100); return near(await stageTime(), 0, 1e-3); })()));

    // 375×667 の … の小窓
    await setSize(375, 667, false);
    await sleep(600);
    check('375×667 でも … が出る', await ev(`!document.querySelector('.tl-more').hidden`));
    await click('.tl-more');
    await sleep(250);
    const pr = await rect('.tl-pop');
    check('375×667: 小窓が画面の中（上が切れない）', pr.y >= 0 && pr.y + pr.h <= 667.5 && pr.x >= 0 && pr.x + pr.w <= 375.5, JSON.stringify(pr));
    const parts = await ev(`[...document.querySelectorAll('.tl-pop .tl-ctl')].map((_, i) => i)`); // 間の区切りの線は数えない
    let allOk = true;
    const bad = [];
    for (const i of parts) {
      const r = await ev(`(() => { const e = document.querySelectorAll('.tl-pop .tl-ctl')[${i}]; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); const p = document.querySelector('.tl-pop').getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { label: e.textContent.trim() || e.className, inPop: b.top >= p.top - 1 && b.bottom <= p.bottom + 1, inView: b.top >= 0 && b.bottom <= window.innerHeight, hit: !!hit && e.contains(hit) }; })()`);
      if (!(r.inPop && r.inView && r.hit)) { allOk = false; bad.push(r); }
    }
    check(`375×667: 小窓の 20 の部品が全部見えて押せる（必要ならその場スクロール。9 → 20 の理由は I と同じ）`, allOk && parts.length === 20, JSON.stringify(bad));
    await shot('K-375x667-pop');
    await ev(`document.querySelector('.tl-pop .tl-dur').scrollIntoView({ block: 'nearest' }); true`);
    const dr = await rect('.tl-pop .tl-dur');
    await clickAt(dr.x + dr.w / 2, dr.y + dr.h / 2);
    check('375×667: 「長さ」が押せる（入力にフォーカス）', await ev(`document.activeElement?.classList.contains('tl-num') ?? false`));
    await press('Escape', 'Escape', 27);
    await sleep(120);
    await setSize(1280, 800, false);
    await sleep(500);

    // ドラッグ中の Ctrl+Z
    await rigX(`d.store.setView({ animId: ${JSON.stringify(ID)}, studio: true })`);
    await sleep(200);
    await rigX(`d.stage.seek(0)`);
    await applyPose('両手を上げる');
    await rigX(`d.stage.seek(0.5)`);
    await applyPose('構える');
    await ctlClick('接地');
    const labelBefore = await rigX(`d.store.undoLabel`);
    const keysBefore = keyTimesOf(await mot());
    let ks = await keyBtns('all');
    const tw = await rect('.tl-row[data-row="all"] .tl-track');
    const k = ks[1];
    await mouse('mouseMoved', k.x, k.y);
    await mouse('mousePressed', k.x, k.y);
    for (let i = 1; i <= 5; i++) await mouse('mouseMoved', k.x + i * 12, k.y);
    await press('z', 'KeyZ', 90, { ctrl: true });
    await sleep(250);
    const labelUndone = await rigX(`d.store.undoLabel`);
    check('ドラッグ中の Ctrl+Z が効く（接地が戻る）', labelUndone !== labelBefore && (await mot()).ground === undefined, `${labelBefore} → ${labelUndone}`);
    const pos = await ev(`(() => { const tr = document.querySelector('.tl-row[data-row="all"] .tl-track').getBoundingClientRect(); return [...document.querySelectorAll('.tl-row[data-row="all"] .tl-key')].map((b) => { const r = b.getBoundingClientRect(); return { cx: r.left + r.width / 2 - tr.left, w: tr.width, tf: b.style.transform }; }); })()`);
    check('Ctrl+Z の後、印が端へ飛ばない（時間軸の中・ずれていない）', pos.length === 2 && pos.every((p) => p.cx > 0 && p.cx < p.w && p.tf === '') && near(pos[1].cx, ks[1].x - tw.x, 2), JSON.stringify(pos) + ' / ' + (ks[1].x - tw.x));
    await mouse('mouseMoved', k.x + 80, k.y);
    await mouse('mouseReleased', k.x + 80, k.y);
    await sleep(200);
    const keysAfter = keyTimesOf(await mot());
    check('取り消されたドラッグは離しても 1 手を積まない', JSON.stringify(keysAfter) === JSON.stringify(keysBefore) && (await rigX(`d.store.undoLabel`)) !== 'キーを動かす', JSON.stringify({ keysBefore, keysAfter, l: await rigX(`d.store.undoLabel`) }));
  });

  await step('L', 'ドラッグ中の Esc・2 本目の指', async () => {
    const before = JSON.stringify(await mot());
    // 引いている間は previewMotion で、ステージの絵も一緒に動く（pro-ui-spec.md §0）。だから store.motions は仮の姿。「まだ直していない」は、積んだ側（settled）で見る
    const settled = async () => JSON.stringify(await rigX(`JSON.parse(JSON.stringify(d.store.settled.motions.find((m) => m.id === ${JSON.stringify(ID)}) ?? null))`));
    const label0 = await rigX(`d.store.undoLabel`);
    let ks = await keyBtns('all');
    let k = ks[1];
    await mouse('mouseMoved', k.x, k.y);
    await mouse('mousePressed', k.x, k.y);
    for (let i = 1; i <= 4; i++) await mouse('mouseMoved', k.x - i * 15, k.y);
    await press('Escape', 'Escape', 27);
    await mouse('mouseReleased', k.x - 60, k.y);
    await sleep(150);
    check('ドラッグ中の Esc: 動かさずにやめる・1 手を積まない', JSON.stringify(await mot()) === before && (await rigX(`d.store.undoLabel`)) === label0);
    ks = await keyBtns('all');
    k = ks[1];
    await mouse('mouseMoved', k.x, k.y);
    await mouse('mousePressed', k.x, k.y);
    for (let i = 1; i <= 4; i++) await mouse('mouseMoved', k.x - i * 15, k.y);
    const ghost0 = await ev(`[...document.querySelectorAll('.tl-row[data-row="all"] .tl-key')][1].style.transform`);
    await ev(`(() => { for (const type of ['pointermove', 'pointerup']) window.dispatchEvent(new PointerEvent(type, { pointerId: 77, pointerType: 'touch', clientX: 5, clientY: 5, bubbles: true })); return true; })()`);
    const ghost1 = await ev(`[...document.querySelectorAll('.tl-row[data-row="all"] .tl-key')][1].style.transform`);
    check('引いている間の 2 本目の指は無視（印は動かない・離しても確定しない）', ghost0 !== '' && ghost1 === ghost0 && (await settled()) === before && (await rigX(`d.store.undoLabel`)) === label0, JSON.stringify({ ghost0, ghost1 }));
    await mouse('mouseReleased', k.x - 60, k.y);
    await sleep(150);
    check('最初の指を離すと 1 手', (await settled()) !== before && (await rigX(`d.store.undoLabel`)) === 'キーを動かす');
  });

  await step('J', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

const keyTimes2 = keyTimesOf;
/** 保存で渡った ZIP（無圧縮）を開く。 */
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('ZIP ではありません');
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8');
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28);
    out.push({ name, method, data: method === 0 ? buf.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize) : null });
    p += 46 + nl + xl + cl;
  }
  return out;
}
const nextFile = (name, buf, type = 'application/octet-stream') => ev(`window.__nextFile = { name: ${JSON.stringify(name)}, type: ${JSON.stringify(type)}, b64: ${JSON.stringify(Buffer.from(buf).toString('base64'))} }; true`);

try { await main(); } catch (e) { console.error('e2e-rig-timeline 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
