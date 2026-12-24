// 目と口の差分を絵の AI（ComfyUI）で作る画面の通し確認（Edge を CDP で動かす）。docs/assetmaker/face-contract.md §9。
//
//   node scripts/e2e-rig-variant.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-rig-variant [--steps 1,2]
//
// 本物の ComfyUI は使わない。中に置いた偽の AI サーバ（mock）が、塗った所に線を引いた絵を返す。
// 手順: 1 使えない時の案内 ／ 2 閉じた目を作る → 塗った所の外は変わらない → まばたきに使う ／ 3 塗る・消す・口 ／ 4 失敗と中止 ／ 5 幅とダーク。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttp } from 'node:http';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-variant'), steps: null, aiUrl: null, aiOff: false };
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

// ---- 偽の AI サーバ --------------------------------------------------------------------------
/** state = 状態の返事・fail = 作るときに失敗する・slow = 終わらない。runs = 届いた依頼。 */
const mock = { state: 'not_running', fail: false, slow: false, runs: [], deleted: 0 };
const jobs = new Map();
async function draw(form) {
  const raw = async (k) => { const { data, info } = await sharp(Buffer.from(await form.get(k).arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height }; };
  const im = await raw('image'); const m = await raw('image2'); const out = Buffer.from(im.data);
  // 塗った所の行ごとに: まわりの肌の色で塗りつぶし、真ん中の高さに濃い線を引く。全体に少し色のずれを乗せる（本物も絵を通しただけで変わる）
  let y0 = im.h, y1 = 0; for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) if (m.data[(y * im.w + x) * 4] > 127) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const mid = Math.round(y0 + (y1 - y0) * 0.55);
  for (let y = 0; y < im.h; y++) { let skin = null; for (let x = 0; x < im.w; x++) { const i = (y * im.w + x) * 4; if (m.data[i] <= 127) { skin = [im.data[i], im.data[i + 1], im.data[i + 2]]; } else if (Math.abs(y - mid) < im.h * 0.012) out.set([60, 30, 40], i); else if (skin) out.set(skin, i); for (let k = 0; k < 3; k++) out[i + k] = Math.min(255, out[i + k] + 3); } }
  return { png: await sharp(out, { raw: { width: im.w, height: im.h, channels: 4 } }).png().toBuffer(), w: im.w, h: im.h };
}
const aiPort = await freePort();
const ai = createHttp(async (req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true', 'access-control-expose-headers': 'x-assetmaker-info' };
  const json = (o, status = 200) => { res.writeHead(status, { ...cors, 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  try {
    const path = new URL(req.url, 'http://x').pathname; const id = /^\/api\/jobs\/([0-9a-f]+)/.exec(path)?.[1];
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    if (path === '/api/comfy/face') { json({ state: mock.state, reason: null, checkpoints: mock.state === 'ready' ? ['base.safetensors', 'animeModel.safetensors'] : [], workflows: [] }); return; }
    if (path === '/api/comfy/run') {
      const buf = []; for await (const c of req) buf.push(c);
      const form = await new Response(Buffer.concat(buf), { headers: { 'content-type': req.headers['content-type'] } }).formData();
      mock.runs.push(JSON.parse(form.get('params')));
      const jid = String(mock.runs.length).padStart(8, '0'); jobs.set(jid, mock.slow ? 'slow' : mock.fail ? 'fail' : await draw(form));
      json({ job_id: jid }, 202); return;
    }
    if (id && req.method === 'DELETE') { mock.deleted++; json({ ok: true }); return; }
    if (id && path.endsWith('/result')) { const j = jobs.get(id); res.writeHead(200, { ...cors, 'content-type': 'image/png', 'x-assetmaker-info': JSON.stringify({ frames: 1, w: j.w, h: j.h, cols: 1 }) }); res.end(j.png); return; }
    if (id) { const j = jobs.get(id); if (j === 'slow') { setTimeout(() => json({ state: 'running', stage: 'run', progress: 0.3 }), 300); return; } json(j === 'fail' ? { state: 'error', error: { code: 'engine_failed', message: 'ComfyUI が途中で止まりました' } } : { state: 'done', progress: 1 }); return; }
    json({ error: { code: 'not_found' } }, 404);
  } catch (e) { console.error('偽サーバ:', e); json({ error: { code: 'internal', message: String(e) } }, 500); }
});
await new Promise((r) => ai.listen(aiPort, '127.0.0.1', r));
const AI_URL = `http://127.0.0.1:${aiPort}`;

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  ai.close(); ai.closeAllConnections?.();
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
const rigX = (expr) => ev(`(async () => { const d = window.__am.rig.debug; return (${expr}); })()`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ${sel} / ${t}'); e.click(); return true; })()`);
async function openStep(n) {
  await ev(`(() => { const d = document.querySelector('.rig-sec[data-step="${n}"]'); if (!d.open) d.querySelector('summary').click(); return true; })()`);
  await waitFor(`document.querySelector('.rig-sec[data-step="${n}"]').open`, 3000, `段 ${n} が開く`);
  await sleep(150);
}
async function intoRig() {
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, 'Alt+0');
  await waitFor(`!!window.__am?.rig?.debug`, 10000, '10 の読み込み'); // 画面が替わった後も、10 の部品はまだ読んでいる途中のことがある
  await sleep(300);
}
async function sample(template = 'front-standard') {
  await rigX(`(d.store.character && d.store.load(null), d.store.setTemplate(${JSON.stringify(template)}), 0)`);
  await rigX(`d.actions.loadSample()`);
  await waitFor(`!!window.__am.rig.debug.store.character`, 20000, 'サンプルが入る');
  await sleep(300);
}
const view = () => rigX(`JSON.parse(JSON.stringify(d.store.view))`);
/** canvas の画素の指紋（t 秒に置いてから）。ステージが絵を描かないなら null。 */
const canvasHash = (t) => ev(`(() => { const s = window.__am.rig.debug.stage; s.renderAt(${t}); const c = s.canvas; if (!c || !c.width) return null; const x = c.getContext('2d'); if (!x) return null; const d = x.getImageData(0, 0, c.width, c.height).data; let h = 2166136261, n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) n++; h = Math.imul(h ^ d[i] ^ (d[i + 1] << 8) ^ (d[i + 2] << 16) ^ (d[i + 3] << 24), 16777619); } return n > 1000 ? h : null; })()`);
async function main() {
  await connect();
  /** 語の途中で折り返している語（Intl.Segmenter の語が 2 行にまたがる）。 */
  const midWord = (sel) => ev(`(() => { const out = []; const seg = new Intl.Segmenter('ja', { granularity: 'word' }); for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { for (const w of seg.segment(n.data)) { if (!w.isWordLike) continue; const r = document.createRange(); const tops = new Set(); for (let i = w.index; i < w.index + w.segment.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const rr = r.getClientRects()[0]; if (rr) tops.add(Math.round(rr.top / 3)); } if (tops.size > 1) out.push(w.segment); } } } return out; })()`);
  const RV = '.rv-root';
  const openPanel = async () => { await openStep(3); await ev(`(() => { const d = document.querySelector('${RV}'); if (!d.open) d.querySelector('summary').click(); d.scrollIntoView({ block: 'start' }); return true; })()`); await sleep(250); };
  const slot = (id) => rigX(`(d.store.character.slots.${id}.variants.map((v) => v.name))`);
  /** ステージでなく、キャラクターの絵そのもの（書き出しと同じ道）を、枠の中の画素で比べる。塗った所（canvas の色の付いた所）の外で違う数を返す。 */
  const ready = () => waitFor(`!document.querySelector('${RV} .rv-work').hidden`, 8000, '使える画面');
  const make = async () => { await click(`${RV} [data-a="make"]`); await waitFor(`!document.querySelector('${RV} .rv-result').hidden`, 30000, 'できた差分'); await sleep(150); };

  await step('1', '使えない時の案内 → もう一度調べる', async () => {
    mock.state = 'not_running';
    await open(); await intoRig(); await sample('front-sd'); await openPanel();
    await waitFor(`!!document.querySelector('${RV} .rv-title')`, 8000, '案内');
    check('ComfyUI が動いていないと言い、入れ方を出す', /動いていません/.test(await text(`${RV} .rv-title`)) && (await count(`${RV} .rv-guide li`)) === 3);
    check('配布ページへのリンクは別のタブ', (await ev(`(() => { const a = document.querySelector('${RV} .rv-guide a'); return a.href + '|' + a.target + '|' + a.rel; })()`)) === 'https://comfy.org/download|_blank|noopener');
    check('作る欄は出ない', await ev(`document.querySelector('${RV} .rv-work').hidden`));
    await shot('1-guide');
    mock.state = 'no_model'; await click(`${RV} [data-a="again"]`);
    await waitFor(`/モデルがありません/.test(document.querySelector('${RV} .rv-title')?.textContent ?? '')`, 8000, 'モデルが無い案内');
    check('モデルが無い時は、置き場所を言う', /checkpoints/.test(await text(`${RV} .rv-guide ol`)));
    mock.state = 'ready'; await click(`${RV} [data-a="again"]`); await ready();
    check('動いていれば、そのまま作る欄になる・アニメ調のモデルを選んでおく', (await ev(`document.querySelector('${RV} select').value`)) === 'animeModel.safetensors');
  });

  await step('2', '閉じた目を作って使う', async () => {
    await ev(`document.querySelector('${RV} .rv-work').scrollIntoView({ block: 'start' }); true`); await sleep(150);
    await shot('2-paint');
    await make();
    const p = mock.runs.at(-1);
    check('依頼: 組み込みの手順・選んだモデル・閉じた目の文', p.workflow === 'assetmaker-face' && p.checkpoint === 'animeModel.safetensors' && /closed eyes/.test(p.prompt) && p.denoise > 0.5, JSON.stringify(p));
    await ev(`document.querySelector('${RV} .rv-result').scrollIntoView({ block: 'center' }); true`); await sleep(150);
    await shot('2-result');
    const names = await slot('eyeL');
    check('使うまでは、キャラクターを変えない', !names.includes('閉じ（AI）'));
    await click(`${RV} [data-a="use"]`); await sleep(200);
    check('両目に「閉じ（AI）」が入り、1 手になる', (await slot('eyeL')).includes('閉じ（AI）') && (await slot('eyeR')).includes('閉じ（AI）') && (await rigX('d.store.undoLabel')) === '閉じた目を足す', JSON.stringify(await slot('eyeL')));
    // 差分に替えた絵と元の絵を、書き出しと同じ計算で比べる
    const r = await ev(COMPARE);
    check('目のまわりだけが変わり、ほかの画素は同じ', r.inn > 300 && r.out === 0, JSON.stringify(r));
    await rigX(`(d.store.setView({ animId: null, playing: false, auto: { breath: 0, blink: 0, sway: 0 } }), 0)`);
    await clickText('.rf-chip', 'ふつう');
    const h0 = await canvasHash(0);
    await rigX(`(d.store.commit({ ...d.store.character, face: { lidL: 1, lidR: 1 } }, 'x'), 0)`);
    check('まぶたを閉じると、できた絵に替わる', (await canvasHash(0)) !== h0);
    await sleep(200); await shot('2-closed');
    await rigX('d.store.undo()'); await rigX('d.store.undo()');
    check('元に戻すと、差分が消える', !(await slot('eyeL')).includes('閉じ（AI）') && (await canvasHash(0)) === h0);
  });

  await step('3', '塗る・消す・口', async () => {
    await clickText(`${RV} .rf-chip`, '開いた口'); await sleep(200);
    const tint = () => ev(`(() => { const c = document.querySelector('${RV} .rv-paint'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > d[i] + 25 && d[i + 2] > d[i + 1] + 25) n++; return n; })()`);
    const drag = async (from, to) => {
      await ev(`document.querySelector('${RV} .rv-paint').scrollIntoView({ block: 'center' }); true`); await sleep(120);
      const r = await ev(`(() => { const b = document.querySelector('${RV} .rv-paint').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; })()`);
      const at = (v) => ({ x: r[0] + r[2] * v[0], y: r[1] + r[3] * v[1] });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at(from) });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at(from), button: 'left', buttons: 1, clickCount: 1 });
      for (const k of [0.25, 0.5, 0.75, 1]) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]), button: 'left', buttons: 1 }); await sleep(20); }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at(to), button: 'left', clickCount: 1 }); await sleep(80);
    };
    const n0 = await tint();
    await drag([0.1, 0.1], [0.5, 0.1]); const n1 = await tint();
    check('筆で塗れる', n1 > n0 + 1500, `${n0} → ${n1}`);
    await clickText(`${RV} .rv-tools button`, '消す'); await drag([0.1, 0.1], [0.5, 0.1]); const n2 = await tint();
    check('消せる', n2 < n1 - 1500, `${n1} → ${n2}`);
    await clickText(`${RV} .rv-tools button`, '塗りをはじめに戻す');
    check('はじめの塗りに戻せる', (await tint()) === n0);
    await clickText(`${RV} .rv-tools button`, '塗る');
    await make(); check('口の文で頼む', /open mouth/.test(mock.runs.at(-1).prompt));
    const s1 = mock.runs.at(-1).seed; await click(`${RV} [data-a="retry"]`);
    await waitFor(`!document.querySelector('${RV} .rv-result').hidden`, 30000, '別の案'); 
    check('別の案は、種が変わる', mock.runs.at(-1).seed !== s1);
    await click(`${RV} [data-a="use"]`); await sleep(150);
    check('口に「開き（AI）」が入る', (await slot('mouth')).includes('開き（AI）'), JSON.stringify(await slot('mouth')));
    check('足した知らせに、付いた名前が出る', (await text(`${RV} .rv-msg`)).startsWith('「開き（AI）」を足しました。'), await text(`${RV} .rv-msg`));
    await make(); await click(`${RV} [data-a="use"]`); await sleep(150);
    check('同じ名前が在って番号が付いた時は、番号の付いた名前で知らせる', (await slot('mouth')).includes('開き（AI） 2') && (await text(`${RV} .rv-msg`)).startsWith('「開き（AI） 2」を足しました。'), await text(`${RV} .rv-msg`));
  });

  await step('4', '失敗と中止', async () => {
    mock.fail = true; await click(`${RV} [data-a="make"]`);
    await waitFor(`/作れませんでした/.test(document.querySelector('${RV} .rv-msg').textContent)`, 15000, '失敗の文');
    check('失敗の理由を出し、もう一度押せる', /途中で止まりました/.test(await text(`${RV} .rv-msg`)) && !(await ev(`document.querySelector('${RV} [data-a="make"]').disabled`)));
    mock.fail = false; mock.slow = true; const d0 = mock.deleted; await click(`${RV} [data-a="make"]`); await sleep(900);
    await ev(`(() => { const b = [...document.querySelectorAll('.rig-sec[data-step="3"] button')].find((x) => x.textContent.trim() === '中止' && x.offsetParent); if (!b) throw new Error('中止が無い'); b.click(); return true; })()`);
    await waitFor(`!document.querySelector('${RV} [data-a="make"]').disabled`, 8000, '中止の後'); await sleep(200);
    check('中止すると、AI サーバの仕事も止める', mock.deleted > d0, `${mock.deleted}`);
    mock.slow = false;
  });

  await step('5', '幅とライト／ダーク: はみ出さない・文字が切れない', async () => {
    await clickText(`${RV} .rf-chip`, '閉じた目'); await make();
    for (const [w, dark, state] of [[1280, false, 'ready'], [1440, true, 'ready'], [827, false, 'ready'], [375, true, 'ready'], [375, false, 'not_running']]) {
      await setSize(w, 1400, dark); await sleep(400); await openPanel();
      if (state !== 'ready') { mock.state = state; await ev(`(() => { const d = document.querySelector('${RV}'); d.open = false; return true; })()`); await sleep(150); await openPanel(); await waitFor(`!!document.querySelector('${RV} .rv-title')`, 8000, '案内'); }
      const r = await ev(`(() => { const f = document.querySelector('${RV}'), fr = f.getBoundingClientRect(); const all = [...f.querySelectorAll('button, input, select, canvas, a')].filter((e) => e.offsetParent); return { n: all.length, out: all.filter((e) => { const b = e.getBoundingClientRect(); return b.right > fr.right + 1 || b.left < fr.left - 1; }).length, cut: [...f.querySelectorAll('.rf-chip, .btn, .seg button')].filter((b) => b.offsetParent && b.scrollWidth > b.clientWidth + 1).length, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; })()`);
      check(`${w}px${dark ? '・ダーク' : ''}・${state}: はみ出さない・切れない・横スクロールなし`, r.n > 2 && r.out === 0 && r.cut === 0 && r.page, JSON.stringify(r));
      const mid = await midWord(`${RV} .ra-note, ${RV} .rv-title, ${RV} .rv-guide li, ${RV} .rv-row`);
      check(`${w}px・${state}: 語の途中で折り返さない`, mid.length === 0, mid.join(','));
      await shot(`5-${w}${dark ? '-dark' : ''}${state === 'ready' ? '' : '-guide'}`);
    }
    await setSize(1280, 800, false); mock.state = 'ready';
  });

  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e));
  check('コンソールのエラーが無い', errs.length === 0, errs.slice(0, 3).join(' / '));
}

/** ページの中で、差分に替える前と後のコマを書き出し（連番の PNG）で作り、違う画素を数える。目のまわり（頭の絵の外接の中）の外で違えば out。 */
const COMPARE = `(async () => {
  const d = window.__am.rig.debug; const s = d.store; const c0 = s.character;
  const pick = (c) => ({ ...c, slots: { ...c.slots, ...Object.fromEntries(['eyeL', 'eyeR'].map((k) => [k, { ...c.slots[k], active: c.slots[k].variants.findIndex((v) => v.name === '閉じ（AI）') }])) } });
  const job = { kind: 'apng', animIds: ['idle'], skinIds: [], fps: 1, scale: 1, padding: 0, background: null, flipX: false, auto: { breath: 0, blink: 0, sway: 0 }, sheetLayout: 'per-anim', maxSheet: 4096 };
  const first = async (character) => { const f = (await d.request({ type: 'export', job, character, template: s.template, animations: d.animations() }).promise).files; const dec = new ImageDecoder({ data: f[0].data, type: 'image/png' }); const { image } = await dec.decode({ frameIndex: 0 }); const o = new OffscreenCanvas(image.displayWidth, image.displayHeight).getContext('2d'); o.drawImage(image, 0, 0); const r = o.getImageData(0, 0, image.displayWidth, image.displayHeight); image.close(); return r; };
  const a = await first(c0), b = await first(pick(c0));
  if (a.width !== b.width || a.height !== b.height) return { size: [a.width, a.height, b.width, b.height], inn: 0, out: 1 };
  const eyes = ['eyeL', 'eyeR'].map((k) => c0.slots[k].variants[c0.slots[k].active]);
  const w = Math.max(...eyes.map((e) => e.x + e.image.width)) - Math.min(...eyes.map((e) => e.x)), h = Math.max(...eyes.map((e) => e.image.height));
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, inn = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) { const x = (i / 4) % a.width, y = Math.floor(i / 4 / a.width); inn++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  // 変わった所の外接が、両目の 1.5 倍に収まる（塗りの広さ）
  return { inn, out: x1 - x0 + 1 <= w * 1.5 && y1 - y0 + 1 <= h * 1.6 ? 0 : 1, box: [x1 - x0 + 1, y1 - y0 + 1], eyes: [w, h] };
})()`;

try { await main(); } catch (e) { failed++; console.error('途中で止まりました:', e); } finally { await cleanup(); }
console.log('\n---- まとめ');
for (const r of results) console.log(`  ${r.ok ? 'OK' : 'NG'}  [${r.letter}] ${r.title}`);
console.log(failed ? `失敗 ${failed}` : 'すべて成功');
process.exit(failed ? 1 : 0);
