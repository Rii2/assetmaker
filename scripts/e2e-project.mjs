// なくならない保存の通し確認（Edge を CDP で動かす）: 作りかけの控え・画面ごとの Ctrl+S・作品ファイル（.amproj）。
// 契約 docs/assetmaker/project-contract.md。
//
//   node scripts/e2e-project.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-project [--steps a,b]
//
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-project'), steps: null, aiUrl: null, aiOff: false };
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
/** 同じブラウザの、もう 1 つの窓（置き場と錠を分け合う）。close = 利用者が × を押したのと同じ閉じ方。 */
async function otherWindow(ws0) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true, width: 1280, height: 800 });
  const w = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
  await new Promise((res, rej) => { w.onopen = res; w.onerror = () => rej(new Error('WebSocket エラー')); });
  let n = 0; const wait = new Map(); const dialogs = [];
  const call = (method, params = {}) => new Promise((res, rej) => { wait.set(++n, { res, rej }); w.send(JSON.stringify({ id: n, method, params })); });
  w.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { const p = wait.get(m.id); wait.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.type); call('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception（もう 1 つの窓）: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  };
  for (const d of ['Page', 'Runtime']) await call(`${d}.enable`);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await call('Page.navigate', { url: opt.url });
  const run = async (expr) => { const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (expr, ms = 20000, what = expr) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await run(expr)) return; } catch { /* 続ける */ } await sleep(120); } throw new Error(`タイムアウト（もう 1 つの窓）: ${what}`); };
  await until(`document.readyState === 'complete' && !!window.__am`);
  const [code, key] = ws0 === 'rig' ? ['Digit0', '0'] : ['Minus', '-'];
  await run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${key}', altKey: true, bubbles: true })); true`);
  await until(`!!window.__am.${ws0}`, 20000, `${ws0} が開く`); await sleep(400);
  return { ev: run, until, dialogs, async close() { await call('Page.close').catch(() => {}); for (let i = 0; i < 60; i++) { if (!(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).some((x) => x.id === targetId)) break; await sleep(100); } try { w.close(); } catch { /* 済み */ } await sleep(300); } };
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
const rigX = (expr) => ev(`(async () => { const d = window.__am.rig.debug; return (${expr}); })()`);
const altKey = (code, key) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(key)}, altKey: true, bubbles: true })); true`);
const S = 'window.__am.scene.debug';
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length && x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel + ' / ' + t)}); e.click(); return true; })()`);
async function into(ws, code, key) {
  await altKey(code, key);
  await waitFor(`document.getElementById('app').dataset.ws === '${ws}' && !!window.__am.${ws}`, 15000, `${ws} が開く`);
  await sleep(400);
}
const intoRig = () => into('rig', 'Digit0', '0');
const intoScene = () => into('scene', 'Minus', '-');
async function sample(template = 'front-sd') {
  await rigX(`(d.store.character && d.store.load(null), d.store.setTemplate(${JSON.stringify(template)}), 0)`);
  await rigX(`d.actions.loadSample()`);
  await waitFor(`!!window.__am.rig.debug.store.character`, 20000, 'サンプルが入る');
  await sleep(300);
}
/** 控えの置き場の札（中身は読まない）。 */
const drafts = (db) => ev(`new Promise((res) => { const r = indexedDB.open('assetmaker.${db}', 1); r.onupgradeneeded = () => r.result.createObjectStore('draft'); r.onerror = () => res([]); r.onsuccess = () => { const out = []; const q = r.result.transaction('draft').objectStore('draft').openCursor(); q.onsuccess = () => { const c = q.result; if (!c) { r.result.close(); res(out); return; } if (String(c.key).endsWith(':info')) out.push({ slot: String(c.key)[0], name: c.value.name, at: c.value.at, size: c.value.size }); c.continue(); }; }; })`);
const waitDraft = async (db, n = 1) => { const t0 = Date.now(); while (Date.now() - t0 < 30000) { const d = await drafts(db); if (d.length === n) return d; await sleep(250); } throw new Error(`控えが ${n} 個にならない（${db}・今 ${(await drafts(db)).length}）`); };
/** ページに計算の道具を置く: 絵の指紋・キャラクターの指紋・作品の指紋。 */
const TOOLS = `(() => {
  const fnv = (a) => { let h = 2166136261; for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619); return (h >>> 0).toString(16) + ':' + a.length; };
  const norm = (v) => JSON.stringify(v, (k, x) => { if (ArrayBuffer.isView(x)) return fnv(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)); if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))); return x; });
  window.__t = {
    img: () => { const w = window.__am.stageApi.getWorkingImage(); return w ? w.image.width + 'x' + w.image.height + ' ' + fnv(w.image.data) : null; },
    rig: () => { const s = window.__am.rig.debug.store; return fnv(new TextEncoder().encode(norm({ slots: s.character.slots, joints: s.character.joints, skins: s.character.skins, name: s.character.name, motions: s.motions.filter((m) => m.builtin === false) }))); },
    parts: async () => { const r = await window.__am.parts?.saveState(); return r ? norm(r.state.parts) + r.activeId : null; },
    scene: () => { const p = window.__am.scene.debug.store.project; return fnv(new TextEncoder().encode(norm({ c: p.cuts, m: p.music, s: p.subtitle, n: p.cast.map((x) => x.name) }))); },
  }; return true; })()`;
const t = async (name) => { await ev(TOOLS); return ev(`window.__t.${name}()`); };
const row = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' .pj-draft')].filter((e) => e.getClientRects().length).map((e) => e.querySelector('span').textContent)`);
const over = () => ev(`(() => { const out = []; if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push('page'); for (const e of document.querySelectorAll('.pj-drafts, .pj-drafts *, .pj-work, .pj-work *, .pj-note')) if (e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push(e.className + ':' + e.scrollWidth + '/' + e.clientWidth); return out; })()`);
const save = async (ms = 60000) => { await ev(`window.__dl = null; true`); await press('s', 'KeyS', 83, { ctrl: true }); return downloaded(ms); };
const toastText = () => ev(`document.getElementById('toast')?.textContent ?? ''`);
/** 名前を変えて、骨を 1 つ動かす（2 手）。 */
const editRig = (name) => rigX(`(() => { const s = d.store; s.commit({ ...s.character, name: ${JSON.stringify(name)} }, '名前'); const j = s.character.joints; const k = 'armLowerL'; s.commit({ ...s.character, joints: { ...j, [k]: { x: j[k].x + 7, y: j[k].y + 3 } } }, '骨'); s.setView({ step: 2 }); return 0; })()`);

async function main() {
  await connect();
  let amchar = null;

  await step('a', '10 アニメ: 骨合わせの途中で閉じて開き直す → 続きから', async () => {
    await open({});
    await intoRig();
    await sample();
    await editRig('くまの子');
    const before = await t('rig');
    await waitDraft('rig');
    check('控えが 1 つできる', (await drafts('rig'))[0].name === 'くまの子');
    await mouseClick(640, 20); // 画面を触った後でも（触っていないと、ブラウザは確認を出さない）
    let asked = false; const w = once('Page.javascriptDialogOpening').then(() => { asked = true; });
    await reload(); void w;
    check('控えに入っていれば、閉じるときに聞かれない', !asked);
    await intoRig();
    await waitFor(`document.querySelectorAll('#rig-panel .pj-draft').length === 1`, 8000, '「前回の続き」');
    check('「前回の続き」に名前が出る', /前回の続き「くまの子」/.test((await row('#rig-panel'))[0]), (await row('#rig-panel'))[0]);
    for (const [wd, dark] of [[1280, false], [375, true]]) { await setSize(wd, 860, dark); await sleep(300); const o = await over(); check(`${wd}px: はみ出し・切れなし`, o.length === 0, o.join()); await shot(`a-row-${wd}`); }
    await setSize(1280, 800);
    await clickText('#rig-panel .pj-draft button', '開く');
    await waitFor(`window.__am.rig.debug.store.character?.name === 'くまの子'`, 15000, '続きが開く');
    await sleep(400);
    check('絵・骨・名前が同じ', (await t('rig')) === before);
    check('いた段（骨）に戻る・行は消える', (await rigX(`d.store.view.step`)) === 2 && (await row('#rig-panel')).length === 0);
    await rigX(`(d.store.commit({ ...d.store.character, name: 'くまの子 2' }, '名前'), 0)`);
    await sleep(6000);
    const d = await drafts('rig');
    check('続きの編集は同じ控えに書く', d.length === 1 && d[0].name === 'くまの子 2', JSON.stringify(d));
  });

  await step('b', '10 アニメ: Ctrl+S で .amchar・Ctrl+O で開く', async () => {
    const before = await t('rig');
    amchar = await save();
    check('.amchar が保存される（SVG ではない）', /\.amchar$/.test(amchar.name) && amchar.buf.length > 5000 && amchar.buf.readUInt32LE(0) === 0x04034b50, amchar.name);
    await waitDraft('rig', 0);
    check('ファイルに保存したら、控えは消える', true);
    await ev(`(() => { window.__picked = null; const c = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { window.__picked = this.accept; return; } return c.call(this); }; return true; })()`);
    await press('o', 'KeyO', 79, { ctrl: true });
    await sleep(400);
    check('Ctrl+O は .amchar と PSD を選ぶ', /\.amchar/.test(await ev(`window.__picked ?? ''`)), await ev(`window.__picked`));
    await reload(); await intoRig(); await sleep(800);
    check('開き直しても「前回の続き」は出ない', (await row('#rig-panel')).length === 0);
    await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(amchar.buf.toString('base64'))}), (c) => c.charCodeAt(0)); await window.__am.rig.openFile(new File([b], 'x.amchar')); return true; })()`);
    check('保存した .amchar を開くと同じ', (await t('rig')) === before);
  });

  await step('c', '置き場所が足りないとき: 1 回だけ知らせる・ほかは動く', async () => {
    await open({});
    await intoRig();
    await sample();
    await ev(`(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('いっぱい', 'QuotaExceededError'); }; return true; })()`);
    await editRig('入らない子');
    await waitFor(`/控えを残せません/.test(document.getElementById('toast')?.textContent ?? '')`, 15000, '知らせ');
    check('PC の空きと、代わりの方法（Ctrl+S）を知らせる', /Ctrl\+S/.test(await toastText()), await toastText());
    await shot('c-full');
    await ev(`IDBObjectStore.prototype.put = window.__put; true`);
    check('そのままファイルに保存できる', /\.amchar$/.test((await save()).name));
  });

  let project = null, want = null;
  await step('d', '作品ファイル: 絵・切り抜き・パーツ・アニメ・動画を Ctrl+S で 1 つに → 別の状態で開く → 同じ', async () => {
    await open({});
    await click('#btn-sample');
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプル');
    await sleep(800);
    // 半分透けた画素のある切り抜き
    await ev(`(async () => { const w = window.__am.stageApi.getWorkingImage(); const d = new Uint8ClampedArray(w.image.data); for (let i = 3; i < d.length; i += 4) d[i] = (i >> 2) % 7 === 0 ? 0 : (i >> 2) % 7 < 3 ? 90 + ((i >> 5) % 90) : 255; await window.__am.applyCutout({ image: { data: d, width: w.image.width, height: w.image.height }, label: '切り抜き' }); return true; })()`);
    await gotoWs('parts');
    await waitFor(`!!window.__am.parts`, 15000, '08');
    await sleep(800);
    check('パーツが入る', await ev(`(async () => { const { image: im } = window.__am.stageApi.getWorkingImage(); const m = (x, y, w, h) => ({ x, y, width: w, height: h, data: Uint8Array.from({ length: w * h }, (_, i) => (i * 37) % 5 ? 255 : (i % 200)) }); return window.__am.parts.loadState({ width: im.width, height: im.height, nextId: 3, parts: [{ id: 'p1', name: '前髪', kind: 'hair', color: '#e5484d', visible: true, mask: m(10, 12, 60, 40) }, { id: 'p2', name: '体', kind: 'body', color: '#30a46c', visible: false, mask: m(30, 60, 50, 70) }] }, 'p2'); })()`));
    await intoRig();
    await sample();
    await editRig('作品の子');
    await rigX(`(d.store.addMotion({ version: 1, id: 'user-00000001', name: '自分の動き', family: 'humanoid', views: ['front'], duration: 1.5, loop: true, builtin: false, tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.5, v: 33.25 }, { t: 1.5, v: 0 }] }] }, '足す'), 0)`);
    // 動きに声を敷く（pro-contract.md §13.1）
    const VOICE = `(() => { const g = d.guide.get('user-00000001'); return g && [g.name, g.offset, g.volume, g.text, g.pcm.length, g.pcm.channels[0].reduce((h, v) => (Math.imul(h, 31) + Math.round(v * 32767)) | 0, 7)].join(); })()`;
    await rigX(`(d.guide.set('user-00000001', { name: 'やあ', pcm: { channels: [Float32Array.from({ length: 24000 }, (_, i) => Math.round(Math.sin(i / 20) * 16000) / 32767)], length: 24000 }, offset: 0.5, volume: 0.7, text: 'やあ' }), 0)`);
    const voice = await rigX(VOICE);
    await intoScene();
    await clickText('.sg-empty button', 'サンプルで試す');
    await waitFor(`${S}.store.project.cuts.length === 3`, 15000, '動画のサンプル');
    await sleep(800);
    await gotoWs('import');
    await waitFor(`document.querySelector('#btn-work-save').getClientRects().length > 0`, 5000, '最初の画面のボタン');
    await shot('d-import');
    await gotoWs('parts');
    want = { img: await t('img'), rig: await t('rig'), parts: await t('parts'), scene: await t('scene'), motions: await rigX(`d.store.motions.filter((m) => m.builtin === false).length`) };
    project = await save(120000);
    check('.amproj が保存される', /\.amproj$/.test(project.name), `${project.name} ${project.buf.length}`);
    check('自分の動きが入っている', want.motions === 1, String(want.motions));
    await sleep(500);
    check('入った物を知らせる', /絵・パーツ・アニメ・動画/.test(await toastText()), await toastText());
    await sleep(5000);
    check('保存したら、3 つの控えは消える', (await drafts('work')).length + (await drafts('rig')).length + (await drafts('scene')).length === 0, JSON.stringify([await drafts('work'), await drafts('rig'), await drafts('scene')]));
    const path = join(opt.out, 'saved.amproj'); writeFileSync(path, project.buf);
    await open({});
    await setFile('#work-input', path);
    await waitFor(`document.getElementById('app').dataset.ws === 'parts' && !!window.__am.scene && !!window.__am.rig && /を開きました/.test(document.getElementById('toast')?.textContent ?? '')`, 60000, '作品が開く');
    await sleep(800);
    const got = { img: await t('img'), rig: await t('rig'), parts: await t('parts'), scene: await t('scene'), motions: await rigX(`d.store.motions.filter((m) => m.builtin === false).length`) };
    check('絵の画素が同じ（透けた所も）', got.img === want.img, `${want.img} → ${got.img}`);
    check('パーツの範囲と名前が同じ', got.parts === want.parts && got.parts !== null);
    check('キャラクターの絵・骨・動きが同じ', got.rig === want.rig && got.motions === 1, `${want.rig} → ${got.rig}`);
    check('動きに敷いた声が同じ（標本・ずれ・音量・文）', voice !== null && (await rigX(VOICE)) === voice, voice);
    check('動画が同じ', got.scene === want.scene, `${want.scene} → ${got.scene}`);
    check('保存した画面（08）に戻る・PSD ではない知らせは出ない', !/ありました|できませんでした/.test(await toastText()), await toastText());
    await shot('d-reopened');
  });

  await step('e', '07 書き出しは Ctrl+E・元の絵に戻しても作品から戻る', async () => {
    await gotoWs('vector');
    await waitFor(`document.getElementById('progress').hidden`, 90000, 'ベクター化');
    await sleep(800);
    await ev(`window.__dl = null; true`);
    await press('e', 'KeyE', 69, { ctrl: true });
    const d = await downloaded(90000);
    check('Ctrl+E で書き出す', /\.(svg|png)$/.test(d.name), d.name);
    await ev(`(async () => { await window.__am.applyCutout(null); return true; })()`);
    check('切り抜きを外すと、元の絵に戻る', (await t('img')) !== want.img);
    const again = await save(120000);
    check('同じ名前で保存し直す', again.name === 'saved.amproj', again.name);
  });

  await step('f', '01〜08 の控え: 閉じて開き直す → 最初の画面から続きへ', async () => {
    await open({});
    await click('#btn-sample');
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプル');
    await sleep(5500);
    check('開いただけの絵は、控えに残さない', (await drafts('work')).length === 0);
    await ev(`(async () => { const w = window.__am.stageApi.getWorkingImage(); const d = new Uint8ClampedArray(w.image.data); for (let i = 3; i < 4000; i += 4) d[i] = 77; await window.__am.applyCutout({ image: { data: d, width: w.image.width, height: w.image.height }, label: '切り抜き' }); return true; })()`);
    const before = await t('img');
    await waitDraft('work');
    await reload();
    await waitFor(`document.querySelectorAll('#hero-drafts .pj-draft').length === 1`, 8000, '最初の画面の「前回の続き」');
    for (const [wd, dark] of [[1280, false], [1000, true], [375, false]]) { await setSize(wd, 860, dark); await sleep(300); const o = await over(); check(`最初の画面 ${wd}px: はみ出し・切れなし`, o.length === 0, o.join()); await shot(`f-hero-${wd}`); }
    await setSize(1280, 800);
    await clickText('#hero-drafts .pj-draft button', '開く');
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !window.__am.work.loading && /続きを開きました/.test(document.getElementById('toast')?.textContent ?? '')`, 30000, '続きが開く');
    check('絵の画素が同じ', (await t('img')) === before);
    // 別の絵を開いても、前の分は残る
    const png = join(opt.out, 'other.png');
    writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGM4oaHxHx9mGBkKAOdkhcFs8Kk4AAAAAElFTkSuQmCC', 'base64'));
    await setFile('#file-input', png);
    await sleep(2500);
    await gotoWs('import');
    check('別の絵を開いても、前の絵の控えは最初の画面に残る', (await row('#hero-drafts')).length === 1, (await row('#hero-drafts')).join());
    await clickText('#hero-drafts .pj-draft button', '捨てる');
    await waitDraft('work', 0);
    check('捨てると消える', (await row('#hero-drafts')).length === 0);
  });

  await step('h', 'PSD: 06 で直して閉じる → 続きから開くと直した後の絵・もう一度閉じても残る', async () => {
    await open({});
    await setFile('#file-input', join(process.cwd(), 'tests', 'fixtures', 'layers', 'lea-layers.psd'));
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, 'PSD');
    await sleep(800);
    await gotoWs('layers');
    const first = await t('img');
    await sleep(5000);
    check('開いただけの PSD は、控えに残さない', (await drafts('work')).length === 0);
    await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((x) => x.querySelector('.ly-name').textContent === '背景') ?? document.querySelector('.ly-row'); r.querySelector('.ly-eye').click(); return true; })()`);
    const d = await waitDraft('work');
    await sleep(1500);
    const edited = await t('img');
    check('絵が変わった', edited !== first);
    await reload();
    await waitFor(`document.querySelectorAll('#hero-drafts .pj-draft').length === 1`, 8000, '「前回の続き」');
    await clickText('#hero-drafts .pj-draft button', '開く');
    await waitFor(`document.getElementById('app').dataset.ws === 'layers' && !window.__am.work.loading && /続きを開きました/.test(document.getElementById('toast')?.textContent ?? '')`, 60000, '続きが開く');
    check('直した後の絵・レイヤーも残る', (await t('img')) === edited && (await count('.ly-row')) > 1, `${edited} → ${await t('img')}`);
    await sleep(6000);
    check('何もしなくても控えは消えない', (await drafts('work')).length === 1, JSON.stringify([d, await drafts('work')]));
  });

  await step('g', '壊れた作品ファイル: 理由を出して、今の作業はそのまま', async () => {
    const path = join(opt.out, 'broken.amproj'); writeFileSync(path, project ? project.buf.subarray(0, project.buf.length >> 1) : Buffer.from('x'));
    const before = await t('img');
    await setFile('#work-input', path);
    await waitFor(`!!document.querySelector('dialog.pj-confirm[open]')`, 5000, '保存していない作品があるので確かめる');
    await click('dialog.pj-confirm [data-v="yes"]');
    await waitFor(`/壊れています|切れている/.test(document.getElementById('toast')?.textContent ?? '')`, 15000, '知らせ');
    check('今の絵は変わらない', before !== null && (await t('img')) === before, await toastText());
  });

  // ---- いくつも窓を開く（契約 pro-contract.md §13.4・§13.5） ----
  const nameScene = (name) => `(() => { const s = ${S}.store; if (s.project.cuts.length !== 3) s.load(${S}.sampleProject(s.project), true); s.commit({ ...s.project, name: ${JSON.stringify(name)} }, '作品の名前'); return true; })()`;
  const nameRig = (name) => `(async () => { const d = window.__am.rig.debug; if (!d.store.character) await d.actions.loadSample(); d.store.commit({ ...d.store.character, name: ${JSON.stringify(name)} }, '名前'); return true; })()`;
  const slots = async (db) => (await drafts(db)).map((d) => `${d.slot}:${d.name}`).join();
  const menu = async (label) => { await click('#scene-panel .rig-more'); await waitFor(`!!document.querySelector('.ra-menu')`, 5000, 'メニュー'); await clickText('.ra-menu button', label); await sleep(300); };
  await step('i', '動画を 2 つの窓で作る: 控えを消し合わない・片方を保存しても、もう片方は残る', async () => {
    await open({}); await intoScene();
    const B = await otherWindow('scene');
    await B.ev(nameScene('B の作品')); await waitDraft('scene'); await ev(nameScene('A の作品'));
    await waitDraft('scene', 2);
    check('2 つの作品の控えが、別の所に在る', (await slots('scene')) === 'a:B の作品,b:A の作品', await slots('scene'));
    await gotoWs('import'); await sleep(500);
    check('開いている窓の控えは、「続きから」に並べない', (await row('#hero-drafts')).length === 0, (await row('#hero-drafts')).join());
    await intoScene(); await save(); await waitDraft('scene');
    check('片方を保存しても、もう片方の控えは残る', (await slots('scene')) === 'a:B の作品', await slots('scene'));
    await B.close(); check('控えに入っていれば、閉じる時に聞かれない', B.dialogs.length === 0);
    await reload(); await waitFor(`document.querySelectorAll('#hero-drafts .pj-draft').length === 1`, 8000, '「続きから」の札');
    check('閉じた窓の作品が、絵つきの札に出る', await ev(`(() => { const e = document.querySelector('#hero-drafts .pj-draft'); return e.textContent.includes('B の作品') && (e.querySelector('img')?.naturalWidth ?? 0) > 0; })()`)); await shot('i-cards');
    await clickText('#hero-drafts .pj-draft button', '開く');
    await waitFor(`window.__am.scene?.debug.store.project.name === 'B の作品'`, 20000, '続きが開く');
    await ev(nameScene('B の作品 2')); await sleep(8000);
    check('続きの編集は同じ控えに書く', (await slots('scene')) === 'a:B の作品 2', await slots('scene'));
  });
  await step('j', '動画: 「新しい作品」の後でも、最初の画面の札から前の作品を開ける・次の作品は別の所へ', async () => {
    await open({}); await intoScene(); await ev(nameScene('わたしの動画')); await waitDraft('scene');
    await menu('新しい作品');
    check('今の作品を閉じてよいか聞く', await exists('dialog.rig-confirm[open]')); await clickText('dialog.rig-confirm button', '閉じる'); await sleep(400);
    check('動画の欄の「前回の続き」に出る', (await ev(`document.querySelector('.se-draft').textContent`)).includes('わたしの動画'));
    await gotoWs('import'); await waitFor(`document.querySelectorAll('#hero-drafts .pj-draft').length === 1`, 8000, '札');
    await clickText('#hero-drafts .pj-draft button', '開く');
    await waitFor(`${S}.store.project.name === 'わたしの動画' && ${S}.store.project.cuts.length === 3`, 15000, '札から開く');
    check('開くと「前回の続き」から消える', await ev(`document.querySelector('.se-draft').hidden`));
    await menu('新しい作品'); await clickText('dialog.rig-confirm button', '閉じる'); await sleep(400);
    await ev(nameScene('つぎの動画')); await waitDraft('scene', 2);
    check('次の作品は別の所へ書き、前の作品も残る', (await slots('scene')) === 'a:わたしの動画,b:つぎの動画', await slots('scene'));
    await gotoWs('import'); await sleep(500);
    await ev(`new Promise((res) => { const r = indexedDB.open('assetmaker.scene'); r.onsuccess = () => { const s = r.result.transaction('draft', 'readwrite').objectStore('draft'); const g = s.get('a'); g.onsuccess = () => { s.put({ ...g.result, bytes: new Uint8Array(20) }, 'a'); }; s.transaction.oncomplete = () => { r.result.close(); res(true); }; }; })`);
    await clickText('#hero-drafts .pj-draft button', '開く'); await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 5000, '確かめ'); await clickText('dialog.rig-confirm button', '閉じる');
    await waitFor(`!${S}.ctx.busy && [...document.querySelectorAll('#scene-panel .rig-err')].some((e) => !e.hidden && e.textContent)`, 8000, '読めない知らせ');
    await gotoWs('import'); await sleep(500);
    check('開けなかった控えの札は、最初の画面に残る', (await ev(`document.querySelectorAll('#hero-drafts .pj-draft').length`)) === 1 && (await ev(`${S}.store.project.name`)) === 'つぎの動画');
    await ev(`new Promise((res) => { const r = indexedDB.open('assetmaker.scene'); r.onsuccess = () => { const x = r.result.transaction('draft', 'readwrite'); x.objectStore('draft').delete('a'); x.objectStore('draft').delete('a:info'); x.oncomplete = () => { r.result.close(); res(true); }; }; })`);
    await clickText('#hero-drafts .pj-draft button', '開く'); if (await exists('dialog.rig-confirm[open]')) await clickText('dialog.rig-confirm button', '閉じる');
    await waitFor(`/開けませんでした/.test(document.getElementById('toast')?.textContent ?? '')`, 8000, 'もう無い控えの知らせ');
    check('もう無い控えは、知らせて、今の作品はそのまま', (await ev(`${S}.store.project.name`)) === 'つぎの動画', await toastText());
  });
  await step('k', 'アニメを 2 つの窓で: 閉じた窓の控えは上書きされない・自分の動きを消し合わない', async () => {
    await open({});
    const A = await otherWindow('rig'); await A.ev(nameRig('A の子')); await waitDraft('rig');
    await intoRig(); check('使っている窓の控えは出ない', (await row('#rig-panel')).length === 0);
    const add = (id, name) => `(() => { const s = window.__am.rig.debug.store; s.addMotion({ version: 1, id: '${id}', name: '${name}', family: 'humanoid', views: ['front'], duration: 1, loop: true, builtin: false, tracks: [] }, '足す'); return true; })()`;
    const kept = () => ev(`JSON.parse(localStorage.getItem('assetmaker.rig.motions') ?? '[]').map((m) => m.name).join()`);
    const own = `window.__am.rig.debug.store.motions.map((m) => m.name).join()`;
    await A.ev(add('user-0000000a', 'A の歩き')); await waitFor(`${own} === 'A の歩き'`, 5000, '合図が届く');
    check('ほかの窓の動きは、1 手にも、この窓の控えにもならない', !(await rigX(`d.store.canUndo`)));
    await ev(add('user-0000000b', 'B の走り')); await A.until(`${own} === 'A の歩き,B の走り'`, 5000, '合図が届く');
    check('2 つの窓で作った動きが、両方残る', (await kept()) === 'A の歩き,B の走り', await kept());
    await rigX(`(d.store.undo(), 0)`); check('元に戻しても、ほかの窓の動きは残る', (await kept()) === 'A の歩き', await kept()); await rigX(`(d.store.redo(), 0)`);
    await sleep(5000); await A.close(); // 直した分（動き）も控えに入ってから閉じる
    await ev(nameRig('B の子')); await waitDraft('rig', 2);
    check('後から作り始めた窓は、空いている所へ書く', (await slots('rig')) === 'a:A の子,b:B の子', await slots('rig'));
    check('閉じた窓の作品が「前回の続き」に出る', (await row('#rig-panel')).join().includes('A の子'), (await row('#rig-panel')).join());
  });
  await step('l', '動画の書き出し中に .amproj を開く: 何も替えずに知らせる → 中止すれば開ける', async () => {
    await open({}); await intoRig(); await ev(nameRig('開きたい子')); await intoScene(); await ev(nameScene('開きたい動画')); await gotoWs('import');
    const path = join(opt.out, 'both.amproj'); writeFileSync(path, (await save(120000)).buf); await sleep(500);
    await ev(nameRig('今の子')); await ev(nameScene('今の動画'));
    await ev(`(${S}.ctx.export({ kind: 'mp4', scale: 1, quality: 'high', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 }), true)`);
    await waitFor(`window.__am.scene.isBusy()`, 5000, '書き出しが始まる');
    const now = () => ev(`window.__am.rig.debug.store.character?.name + '/' + ${S}.store.project.name`);
    await setFile('#work-input', path);
    await waitFor(`/書き出しが終わるか、中止してから開いてください/.test(document.getElementById('toast')?.textContent ?? '')`, 8000, '知らせ');
    check('アニメも動画も、今のまま', (await now()) === '今の子/今の動画' && !(await exists('dialog.pj-confirm[open]')), await now());
    await ev(`(document.querySelector('.se-busy button').click(), true)`); await waitFor(`!window.__am.scene.isBusy()`, 30000, '中止');
    await setFile('#work-input', path); await waitFor(`!!document.querySelector('dialog.pj-confirm[open]')`, 5000, '確かめ'); await click('dialog.pj-confirm [data-v="yes"]');
    await waitFor(`window.__am.rig.debug.store.character?.name === '開きたい子' && ${S}.store.project.name === '開きたい動画'`, 30000, '両方が開く');
    check('中止した後は、両方が開く', true);
  });

  await step('m', '自分の動きが多すぎて入りきらない動画: 保存した後に、入らなかった数を言う（.amscene も .amproj も・控えでは言わない）', async () => {
    await open({}); await intoScene(); await ev(nameScene('多い動画'));
    await ev(`(() => { const box = document.getElementById('toast'); window.__told = []; new MutationObserver(() => { const t = box.textContent + (box.classList.contains('error') ? '！' : ''); if (t && window.__told.at(-1) !== t) window.__told.push(t); }).observe(box, { childList: true, characterData: true, subtree: true });
      const s = ${S}.store, p = s.project, own = Array.from({ length: 6 }, (_, i) => ({ version: 1, id: 'user-many000' + i, name: 'x'.repeat(5 * 1024 * 1024), family: 'humanoid', views: [p.cast[0].character.view], duration: 1, loop: false, builtin: false, tracks: [] }));
      s.commit({ ...p, cast: p.cast.map((m, i) => (i ? m : { ...m, motions: own })) }, '動きを足す'); return true; })()`);
    await waitDraft('scene'); await sleep(500);
    const lost = '自分の動きのうち 2 個は大きすぎて入りませんでした！', told = () => ev(`window.__told.splice(0)`);
    check('控えでは言わない', !(await told()).some((t) => t.includes('大きすぎて')));
    const a = await save(60000); await sleep(400); const one = await told();
    check('.amscene: 保存した後に、注意の色で言う', /\.amscene$/.test(a.name) && one.at(-1) === lost, JSON.stringify(one));
    await gotoWs('import'); await told(); const b = await save(60000); await sleep(400); const two = await told();
    check('.amproj: 中の動画の分も、保存した後に言う', /\.amproj$/.test(b.name) && two.at(-1) === lost, JSON.stringify(two));
  });

  await step('z', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });
  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-project 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
