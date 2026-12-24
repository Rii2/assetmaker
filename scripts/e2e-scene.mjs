// 11 動画の通し確認（Edge を CDP で動かす・Node だけで動く）。契約 docs/assetmaker/scene-contract.md。
//
//   node scripts/e2e-scene.mjs --url http://127.0.0.1:5199/ --out-dir C:\\tmp\\e2e-scene [--steps 1,2,3]
//
// 書き出した動画は同じブラウザで開き直して、長さ・絵の色・音の始まりの時刻を測る。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-scene'), steps: null, aiUrl: null, aiOff: false };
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
const S = 'window.__am.scene.debug';
const sx = (expr) => ev(`(async () => { const d = ${S}; const st = d.store; const p = st.project; return (${expr}); })()`);
const altKey = (code, key) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(key)}, altKey: true, bubbles: true })); true`);
const box = (sel, i = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function dragMouse(x0, y0, x1, y1, n = 6) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= n; i++) { await mouse('mouseMoved', x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n); await sleep(20); }
  await mouse('mouseReleased', x1, y1);
  await sleep(150);
}
const idle = () => waitFor(`!window.__am.scene.isBusy()`, 180000, '仕事が終わる');
const openStep = async (n) => { await ev(`${S}.store.setView({ step: ${n} }); true`); await sleep(150); };
const clickText = (scope, t) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => x.textContent.trim() === ${JSON.stringify(t)}); if (!b) throw new Error('ボタンが無い: ' + ${JSON.stringify(t)}); if (b.disabled) throw new Error('押せない: ' + ${JSON.stringify(t)}); b.click(); return true; })()`);
/** 1 秒ごとの「ピッ」（始まりが急な 1 kHz・0.1 秒）。48 kHz・2 本。 */
function beepWav(sec) {
  const n = Math.round(sec * 48000); const b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(192000, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const u = i % 48000; const v = u < 4800 && i >= 48000 ? Math.round(Math.cos((u / 48) * Math.PI * 2) * 12000) : 0; b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4); }
  return b;
}
/** 書き出した動画を同じブラウザで開いて測る: 長さ・大きさ・音（始まりの時刻）・指定の時刻の絵の平均の色。 */
async function probe(d, times) {
  await ev(`window.__probe = null; true`);
  const url = d.buf.toString('base64');
  // 大きい文字列を分けて渡す
  await ev(`window.__b64 = []; true`);
  for (let i = 0; i < url.length; i += 4_000_000) await ev(`window.__b64.push(${JSON.stringify(url.slice(i, i + 4_000_000))}); true`);
  return ev(`(async () => {
    const bin = atob(window.__b64.join('')); window.__b64 = null; const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const mime = ${JSON.stringify(/\.webm$/.test(d.name) ? 'video/webm' : 'video/mp4')};
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = URL.createObjectURL(new Blob([u8], { type: mime }));
    const ok = await new Promise((r) => { v.onloadeddata = () => r(true); v.onerror = () => r(false); setTimeout(() => r(false), 15000); });
    const out = { ok, err: v.error?.message ?? '', duration: v.duration, w: v.videoWidth, h: v.videoHeight, colors: [], audio: null };
    if (!ok) return out;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const g = c.getContext('2d', { willReadFrequently: true });
    for (const t of ${JSON.stringify(times)}) {
      await new Promise((r) => { v.onseeked = r; v.currentTime = t; setTimeout(r, 5000); });
      g.clearRect(0, 0, c.width, c.height); g.drawImage(v, 0, 0, c.width, c.height); const px = g.getImageData(0, 0, c.width, c.height).data; const m = [0, 0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 4; k++) m[k] += px[i + k]; out.colors.push(m.map((x) => Math.round(x / (px.length / 4))));
    }
    try {
      const a = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(u8.slice().buffer); const x = a.getChannelData(0); const on = []; let quiet = 1e9;
      for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]) > 0.1) { if (quiet > 9600) on.push(i / 48000); quiet = 0; } else quiet++; }
      out.audio = { sec: a.duration, on };
    } catch (e) { out.audio = { error: String(e) }; }
    return out;
  })()`);
}
/** プレビューと同じ描き方で描いた、その時刻の平均の色（全部の画素の平均。小さく縮めて測ると、網点や細い線の拾い方で変わる）。 */
const previewColor = (frame) => ev(`(() => { const d = ${S}; const p = d.store.project; const c = document.createElement('canvas'); c.width = p.width / 2; c.height = p.height / 2; d.stage.painter.paintFrame(c.getContext('2d'), c.width, c.height, p, ${frame}, {}); const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const m = [0, 0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 4; k++) m[k] += px[i + k]; return m.map((x) => Math.round(x / (px.length / 4))); })()`);
const closeColor = (a, b, tol = 12) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

// ---- 本体 ----------------------------------------------------------------------------------
try {
  await connect();
  await open({});

  await step('1', '画像なしで Alt+- → 11 が開く・空の案内', async () => {
    await altKey('Minus', '-');
    await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 10000, '11 が開く');
    await sleep(400);
    const b = await ev(`(() => { const v = (e) => e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; return { stage: v(document.getElementById('scene-stage')), rig: v(document.getElementById('rig-stage')), empty: v(document.querySelector('.sg-empty')), panel: v(document.querySelector('#scene-panel .rig-steps')), steps: document.querySelectorAll('#scene-panel .rig-sec').length, title: document.getElementById('ws-title').textContent, over: document.documentElement.scrollWidth <= innerWidth }; })()`);
    check('中央と右の欄が出る・6 段・見出し「動画」・横にはみ出さない', b.stage && !b.rig && b.empty && b.panel && b.steps === 6 && b.title === '動画' && b.over, JSON.stringify(b));
    await shot('1-empty');
  });

  await step('2', 'サンプルを入れる → 3 カット・絵が出る・タイムライン・元に戻す', async () => {
    await clickText('.sg-empty', 'サンプルで試す');
    await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル');
    await sleep(600);
    const p = await sx(`({ cuts: p.cuts.map((c) => [c.name, c.duration, c.items.length, c.lines.length]), cast: p.cast.length })`);
    check('3 カット・2 人', p.cast === 2 && p.cuts.length === 3, JSON.stringify(p));
    const t = await ev(`({ cuts: document.querySelectorAll('.st-k-cut').length, lines: document.querySelectorAll('.st-k-line').length, motions: document.querySelectorAll('.st-k-motion').length, keys: document.querySelectorAll('.st-key').length })`);
    check('タイムラインにカット 3・セリフ 4・動き・カメラのキーが並ぶ', t.cuts === 3 && t.lines === 4 && t.motions >= 5 && t.keys >= 2, JSON.stringify(t));
    await sx(`(st.setView({ frame: 120 }), 1)`);
    await sleep(500);
    const px = await ev(`(() => { const c = document.querySelector('.sg-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const s = new Set(); for (let i = 0; i < d.length; i += 4 * 97) s.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return { w: c.width, h: c.height, colors: s.size }; })()`);
    check('画面に絵が出ている', px.colors > 50, JSON.stringify(px));
    await shot('2-sample');
  });

  await step('3', '画面で人を引く・角で大きさ・元に戻す・1 手ずつ', async () => {
    await sx(`(st.setView({ cutId: p.cuts[1].id, frame: 130, pick: { kind: 'item', id: p.cuts[1].items[0].id } }), 1)`);
    await sleep(300);
    const at = () => sx(`({ ...p.cuts[1].items[0].keys[0] })`);
    const c = await box('.sg-canvas');
    const k0 = await at();
    const px = c.x + c.w * k0.x; const py = c.y + c.h * (k0.y - k0.size * 0.45);
    await dragMouse(px, py, px + c.w * 0.1, py);
    const k1 = await at();
    check('引いた分だけ動く（カメラの寄りの分だけ小さくなる）', k1.x - k0.x > 0.06 && k1.x - k0.x < 0.105 && Math.abs(k1.y - k0.y) < 0.01, JSON.stringify({ k0, k1 }));
    await pressUndo(); await sleep(200);
    const k2 = await at();
    check('Ctrl+Z の 1 回で元の場所', k2.x === k0.x && k2.y === k0.y, JSON.stringify(k2));
  });

  await step('4', 'タイムライン: カットの右端で長さ・ブロックを引く・目盛りで移動・複製・分ける・消す', async () => {
    const d0 = await sx(`p.cuts[0].duration`);
    const g = await box('.st-k-cut');
    await dragMouse(g.x + g.w - 3, g.cy, g.x + g.w + 20, g.cy);
    const d1 = await sx(`p.cuts[0].duration`);
    check('カットの右端を引くと長くなる', d1 > d0 + 0.05, `${d0} → ${d1}`);
    const names = await sx(`p.cuts.map((c) => c.name).join()`);
    const a = await box('.st-k-cut', 0); const z = await box('.st-k-cut', 2);
    await dragMouse(a.x + 12, a.cy, z.cx + z.w * 0.3, a.cy, 10);
    const names2 = await sx(`p.cuts.map((c) => c.name).join()`);
    check('カットを引くと並びが変わる', names2 !== names && names2.split(',')[2] === names.split(',')[0], `${names} → ${names2}`);
    const fc = await sx(`(() => { const v = st.view; let f = 0; for (const c of p.cuts) { const n = Math.round(c.duration * p.fps); if (c.id === v.cutId) return v.frame >= f && v.frame < f + n; f += n; } return false; })()`);
    check('並べ替えの後も、再生位置は今のカットの中', fc);
    await pressUndo(); await pressUndo(); await sleep(200);
    check('2 回戻すと元どおり', (await sx(`p.cuts.map((c) => c.name).join() + p.cuts[0].duration`)) === names + d0);
    const r = await box('.st-rtrack');
    await mouseClick(r.x + 100, r.cy); await sleep(150);
    check('目盛りを押すとそこへ移る', (await sx(`st.view.frame`)) > 0);
    await openStep(2);
    await clickText('[data-step="2"]', '複製'); await sleep(200);
    check('複製で 4 カット', (await sx(`p.cuts.length`)) === 4);
    await press('Delete', 'Delete', 46); await sleep(200);
    check('Delete で今のカットが消える', (await sx(`p.cuts.length`)) === 3);
  });

  await step('5', '音を足す・BGM と効果音・再生して時刻が進む', async () => {
    writeFileSync(join(FIX, 'beep.wav'), beepWav(4));
    await openStep(1);
    await ev(`(async () => { const r = await fetch('data:audio/wav;base64,${beepWav(4).toString('base64')}'); const f = new File([await r.blob()], 'beep.wav', { type: 'audio/wav' }); ${S}.store.setView({ frame: 0 }); await ${S}.ctx.addFiles([f], { slot: 'se' }); return true; })()`);
    await idle();
    const s = await sx(`({ n: p.sounds.length, se: p.cuts[0].sounds.length, start: p.cuts[0].sounds[0]?.start, dur: p.sounds[0]?.duration })`);
    check('効果音が 0 秒に入る・長さ 4 秒', s.n === 1 && s.se === 1 && s.start === 0 && Math.abs(s.dur - 4) < 0.01, JSON.stringify(s));
    check('波形の絵が出る', (await count('.st-k-sound .st-wave')) === 1);
    await ev(`document.activeElement?.blur?.(); true`);
    await press(' ', 'Space', 32, { text: ' ' });
    await sleep(1500);
    const f1 = await sx(`({ f: st.view.frame, on: st.view.playing })`);
    check('Space で再生が進む', f1.on && f1.f > 10, JSON.stringify(f1));
    await press(' ', 'Space', 32, { text: ' ' });
    await sleep(200);
    const f2 = await sx(`st.view.frame`); await sleep(300);
    check('もう一度で止まる', !(await sx(`st.view.playing`)) && (await sx(`st.view.frame`)) === f2);
    // マウスで押した部品の直後の Space は再生（その部品は押し直さない）。Tab で来た時は、その部品の物
    const tapAt = async (expr) => { const r = await ev(`(() => { const e = ${expr}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); await mouseClick(r.x, r.y); await sleep(150); };
    const space = async () => { await press(' ', 'Space', 32, { text: ' ' }); await sleep(250); };
    const playing = () => sx(`st.view.playing`);
    const LOOP = `document.querySelector('[aria-label="今のカットを繰り返す"]')`;
    const loop = () => ev(`${LOOP}.getAttribute('aria-pressed')`);
    await tapAt(LOOP);
    const l0 = await loop();
    await space();
    const m1 = [await playing(), await loop()];
    await space();
    check('ボタンをマウスで押した後の Space: 再生と停止だけ（ボタンは押し直されない）', m1[0] === true && m1[1] === l0 && !(await playing()) && (await loop()) === l0, JSON.stringify([l0, m1, await playing(), await loop()]));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await press('Tab', 'Tab', 9);
    const onLoop = await ev(`document.activeElement === ${LOOP}`);
    await space();
    check('Tab で来たボタンの Space は、そのボタンの物（再生しない。繰り返しも元へ戻る）', onLoop && (await loop()) !== l0 && !(await playing()), JSON.stringify([onLoop, l0, await loop(), await playing()]));
    // マウスで押したボタンから離れて、同じボタンへ Tab で戻る
    const CAM = `document.querySelector('.sg-bar [aria-label^="カメラを動かす"]')`;
    const cam = () => ev(`${S}.stage.cameraMode`);
    await tapAt(CAM);
    const g0 = await cam();
    await tapAt(`document.querySelector('.sg-bar .sg-time')`);
    const off = await ev(`document.activeElement !== ${CAM}`);
    await press('Tab', 'Tab', 9);
    const onCam = await ev(`document.activeElement === ${CAM}`);
    await space();
    check('マウスで押した後に空いた所を押し、Tab で同じボタンへ戻った時の Space も、そのボタンの物', g0 === true && off && onCam && (await cam()) === false && !(await playing()), JSON.stringify([g0, off, onCam, await cam(), await playing()]));
    if (await playing()) await space();
    if (await cam()) await tapAt(CAM);
    const SUM = `[...document.querySelectorAll('#scene-panel summary')].find((x) => x.getClientRects().length)`;
    await tapAt(SUM);
    const o0 = await ev(`${SUM}.parentElement.open`);
    await space();
    check('折りたたみをマウスで押した後の Space も再生（開き閉じは変わらない）', (await playing()) && (await ev(`${SUM}.parentElement.open`)) === o0, JSON.stringify([o0, await playing()]));
    await space();
    await tapAt(SUM); // 開き閉じを元へ
    await openStep(1);
    const CHK = `[...document.querySelectorAll('#scene-panel input[type="checkbox"]')].find((x) => x.getClientRects().length && !x.disabled)`;
    const has = await ev(`!!${CHK}`);
    if (has) await tapAt(CHK);
    const c0 = has && (await ev(`${CHK}.checked`));
    await space();
    check('切り替えをマウスで押した後の Space も再生（切り替えは変わらない）', has && (await playing()) && (await ev(`${CHK}.checked`)) === c0, JSON.stringify([has, c0, await playing()]));
    await space();
    if (has) await tapAt(CHK); // 切り替えを元へ
    await openStep(1);
    // 欄が作り直されてフォーカスを戻した後も、マウスで来たまま（次のカットへ入った時・元に戻した時）
    await openStep(2);
    const DUP = `[...document.querySelectorAll('[data-step="2"] button')].find((x) => x.textContent.trim() === '複製')`;
    const cuts = () => sx(`p.cuts.length`);
    const onDup = () => ev(`document.activeElement === ${DUP}`);
    const n0 = await cuts();
    await tapAt(DUP);
    const u0 = [await onDup(), await cuts()];
    await pressUndo(); await sleep(250);
    const u1 = [await onDup(), await cuts()];
    await space();
    const u2 = [await playing(), await cuts()];
    await space();
    check('マウスで「複製」→ Ctrl+Z → Space: 再生と停止だけ（複製は押し直されない）', u0[0] && u0[1] === n0 + 1 && u1[0] && u1[1] === n0 && u2[0] && u2[1] === n0 && !(await playing()) && (await cuts()) === n0, JSON.stringify([n0, u0, u1, u2, await playing(), await cuts()]));
    if (await playing()) await space();
    while ((await cuts()) > n0) { await pressUndo(); await sleep(200); }
    await tapAt(DUP);
    const at0 = await sx(`(() => { const i = p.cuts.findIndex((c) => c.id === st.view.cutId); const f = p.cuts.slice(0, i + 1).reduce((n, c) => n + Math.round(c.duration * p.fps), 0); if (i < 0 || i === p.cuts.length - 1) throw new Error('次のカットが無い'); st.setView({ frame: f - 8 }); return st.view.cutId; })()`);
    await space();
    await waitFor(`${S}.store.view.cutId !== ${JSON.stringify(at0)}`, 5000, '次のカットへ入る');
    await sleep(200);
    const q0 = [await onDup(), await playing(), await cuts()];
    await space();
    check('再生が次のカットへ入って欄が作り直された後の Space: 止めるだけ', q0[0] && q0[1] && q0[2] === n0 + 1 && !(await playing()) && (await cuts()) === n0 + 1, JSON.stringify([q0, await playing(), await cuts()]));
    if (await playing()) await space();
    while ((await cuts()) > n0) { await pressUndo(); await sleep(200); }
    await openStep(1);
  });

  await step('6', '書き出し MP4: 長さ・大きさ・音のずれ・プレビューと同じ絵', async () => {
    const total = await sx(`p.cuts.reduce((n, c) => n + Math.round(c.duration * p.fps), 0) / p.fps`);
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'mp4', scale: 0.5, quality: 'high', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 }); true`);
    const d = await downloaded(240000); await idle();
    writeFileSync(join(opt.out, 'sample.mp4'), d.buf);
    console.log(`      ${d.name} ${d.buf.length} バイト  知らせ: ${await text('#toast')}`);
    const r = await probe(d, [1, 4]);
    console.log('      ' + JSON.stringify(r));
    check('開ける・540×960・長さが合う', r.ok && r.w === 540 && r.h === 960 && Math.abs(r.duration - total) < 0.1, JSON.stringify({ total, ...r }));
    for (const [i, t] of [1, 4].entries()) { const c = await previewColor(t * 30); check(`${t} 秒の絵の色がプレビューと同じ`, closeColor(r.colors[i], c), `${r.colors[i]} / ${c}`); }
    const on = r.audio?.on ?? [];
    const elst = d.buf.lastIndexOf('elst');
    console.log(`      音の頭の余り（入れ物に書いた値）: ${elst > 0 ? d.buf.readInt32BE(elst + 16) : '無し'}`);
    check('音が入っていて、「ピッ」が 1 秒ちょうどに鳴る（ずれ 15 ms まで）', on.length >= 1 && Math.abs(on[0] - 1) < 0.015, JSON.stringify(r.audio));
  });

  await step('7', '書き出し WebM（透明）・音だけ・字幕・静止画・連番', async () => {
    const id = await sx(`p.cuts[0].id`);
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'webm', scale: 0.25, quality: 'standard', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 }); true`);
    const w = await downloaded(240000); await idle();
    const r = await probe(w, [1]);
    console.log('      ' + JSON.stringify(r));
    check('WebM が開ける・音が 1 秒に鳴る', r.ok && r.w === 270 && Math.abs((r.audio?.on?.[0] ?? 0) - 1) < 0.015, JSON.stringify(r));
    for (const [kind, ok] of [['wav', (b) => b.toString('latin1', 0, 4) === 'RIFF'], ['srt', (b) => /00:00:00,\d{3} --> /.test(b.toString('utf8'))], ['still', (b) => b[0] === 0x89 && b[1] === 0x50], ['frames', (b) => b.toString('latin1', 0, 2) === 'PK']]) {
      await ev(`window.__dl = null; ${S}.ctx.export({ kind: '${kind}', scale: 0.25, quality: 'standard', subtitles: true, sound: true, transparent: false, cutId: ${JSON.stringify(id)}, frame: 60 }); true`);
      const x = await downloaded(120000); await idle();
      check(`${kind}: ${x.name}`, ok(x.buf), `${x.buf.length} バイト`);
    }
  });

  await step('8', '保存（Ctrl+S）→ 新しい作品 → 開く → 同じ中身', async () => {
    // 鍵の順は開き直すと変わるので、並べ替えてから比べる
    const whole = () => sx(`JSON.stringify({ c: p.cuts, m: p.music, s: p.subtitle, n: p.cast.map((x) => x.name) }, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))`);
    const before = await whole();
    await ev(`window.__dl = null; true`);
    await press('s', 'KeyS', 83, { ctrl: true });
    const d = await downloaded(120000); await idle();
    check('.amscene が保存される・保存済みになる', /\.amscene$/.test(d.name) && d.buf.length > 10000 && !(await sx(`st.dirty`)), `${d.name} ${d.buf.length}`);
    const path = join(opt.out, 'saved.amscene'); writeFileSync(path, d.buf);
    await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(d.buf.toString('base64'))}), (c) => c.charCodeAt(0)); await ${S}.ctx.addFiles([new File([b], 'saved.amscene')]); return true; })()`);
    await idle(); await sleep(500);
    const after = await whole();
    check('開き直しても中身が同じ', before === after, before === after ? '' : (() => { let i = 0; while (before[i] === after[i]) i++; return `${before.slice(Math.max(0, i - 60), i + 60)} → ${after.slice(Math.max(0, i - 60), i + 60)}`; })());
    await sleep(400);
    await shot('8-reopened');
  });

  await step('9', '中止: 書き出しの途中で止まり、もう一度書き出せる', async () => {
    await openStep(5);
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'mp4', scale: 1, quality: 'high', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 }); true`);
    await waitFor(`window.__am.scene.isBusy()`, 5000, '始まる');
    await sleep(700);
    await clickText('#scene-panel .rig-busy', '中止');
    await idle();
    await sleep(300);
    check('中止するとファイルは出ない', (await ev(`window.__dl`)) === null);
    await ev(`${S}.ctx.export({ kind: 'still', scale: 0.5, quality: 'high', subtitles: true, sound: true, transparent: false, cutId: null, frame: 10 }); true`);
    const d = await downloaded(60000); await idle();
    check('そのあと書き出せる', /\.png$/.test(d.name));
  });

  await step('11', '効果と吹き出し: ボタンで足す・画面で引く・消す・戻す・書き出しがプレビューと同じ', async () => {
    await setSize(1440, 900, false);
    await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'none' }, step: 2 }), 1)`); await sleep(300);
    await ev(`${S}.ctx.seek(110); true`); await sleep(200);
    const hash = () => ev(`(() => { const c = document.querySelector('.sg-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 41) h = (h * 31 + d[i]) | 0; return h; })()`);
    const h0 = await hash();
    for (const n of ['集中線', '雨', 'トーン', '周りを暗く']) { await clickText('#scene-panel', `＋ ${n}`); await sleep(150); }
    const e = await sx(`p.cuts[1].effects.map((x) => x.kind).sort().join()`);
    check('4 つの効果が入る・絵が変わる', e === 'focus,rain,tone,vignette' && (await hash()) !== h0, e);
    check('タイムラインに「効果」の行と塊が出る', (await ev(`document.querySelectorAll('.st-k-effect').length`)) === 4);
    // 「終わりまで」の雨は残し、集中線だけ消す
    await sx(`(st.setView({ pick: { kind: 'effect', id: p.cuts[1].effects.find((x) => x.kind === 'focus').id } }), 1)`); await sleep(100);
    await ev(`document.querySelector('.sg-canvas').focus(); true`); await press('Delete', 'Delete', 46); await sleep(150);
    check('Delete で選んだ効果だけ消える', (await sx(`p.cuts[1].effects.length`)) === 3);
    await pressUndo(); await sleep(150);
    check('Ctrl+Z で戻る', (await sx(`p.cuts[1].effects.length`)) === 4);
    // 吹き出し
    await sx(`(st.setView({ pick: { kind: 'line', id: p.cuts[1].lines[0].id }, step: 4 }), 1)`); await sleep(200);
    await clickText('#scene-panel [data-step="4"]', '吹き出し'); await sleep(200);
    check('セリフが吹き出しになる', await sx(`p.cuts[1].lines[0].bubble?.kind === 'round' && p.cuts[1].lines[0].bubble.at === null`));
    const start = await sx(`p.cuts.slice(0, 1).reduce((n, c) => n + Math.round(c.duration * p.fps), 0) + Math.round((p.cuts[1].lines[0].start + 0.5) * p.fps)`);
    await ev(`${S}.ctx.seek(${start}); true`); await sleep(300);
    const at = await sx(`(() => { const c = p.cuts[1]; const b = d.stage.painter.bubbleOf(p, c, c.lines[0]); return { x: b.at.x / p.width, y: b.at.y / p.height, w: b.layout.w / p.width, h: b.layout.h / p.height }; })()`);
    check('吹き出しは枠の中', at.x - at.w / 2 > -0.01 && at.x + at.w / 2 < 1.01 && at.y - at.h / 2 > -0.01 && at.y + at.h / 2 < 1.01, JSON.stringify(at));
    await shot('11-effects');
    const cv = await box('.sg-canvas');
    await dragMouse(cv.x + cv.w * at.x, cv.y + cv.h * at.y, cv.x + cv.w * 0.5, cv.y + cv.h * 0.75);
    const at2 = await sx(`p.cuts[1].lines[0].bubble.at`);
    check('画面で引くと吹き出しが動く', at2 && Math.abs(at2.x - 0.5) < 0.05 && Math.abs(at2.y - 0.75) < 0.05, JSON.stringify(at2));
    const n = await sx(`p.cuts[1].items.length`);
    await clickText('#scene-panel', '場所を自動に戻す'); await sleep(100);
    check('場所を自動に戻せる・人は増えも減りもしない', (await sx(`p.cuts[1].lines[0].bubble.at`)) === null && (await sx(`p.cuts[1].items.length`)) === n);
    const ms = await ev(`(() => { const d = ${S}; const p = d.store.project; const c = document.createElement('canvas'); c.width = p.width; c.height = p.height; const g = c.getContext('2d', { willReadFrequently: false }); const t = performance.now(); for (let i = 0; i < 40; i++) d.stage.painter.paintFrame(g, c.width, c.height, p, ${start} + i, {}); g.getImageData(0, 0, 1, 1); return (performance.now() - t) / 40; })()`);
    console.log(`      1080×1920 の 1 コマ: ${ms.toFixed(1)} ms（効果 4・吹き出しつき）`);
    // 効果と吹き出しの入ったカットを書き出して、プレビューと比べる
    const id = await sx(`p.cuts[1].id`); const first = await sx(`Math.round(p.cuts[0].duration * p.fps)`);
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'mp4', scale: 0.5, quality: 'high', subtitles: true, sound: false, transparent: false, cutId: ${JSON.stringify(id)}, frame: 0 }); true`);
    const d = await downloaded(240000); await idle();
    const r = await probe(d, [1.5, 3]);
    for (const [i, t] of [1.5, 3].entries()) { const c = await previewColor(first + t * 30); check(`効果つきの書き出し: ${t} 秒の絵の色がプレビューと同じ`, r.ok && closeColor(r.colors[i], c), `${r.colors[i]} / ${c}`); }
  });

  await step('12', '台本からカットを作る・もう一度戻す', async () => {
    const before = await sx(`p.cuts.length`); const cast = await sx(`p.cast.map((m) => m.name).join()`);
    await openStep(1);
    await ev(`(() => { const s = [...document.querySelectorAll('#scene-panel summary')].find((x) => x.textContent.includes('台本から')); s.parentElement.open = true; const t = document.querySelector('#scene-panel textarea[aria-label="台本"]'); t.focus(); t.value = ${JSON.stringify('# 朝の道\nアキ「おはよう！」\nハル「おはよう。いい天気だね」\nミナ（ねむい…）\n---\nその日の夕方。\nアキ：また明日ね！！')}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(500);
    const who = await ev(`[...document.querySelectorAll('.se-castrow')].map((r) => r.textContent.slice(0, 2) + ':' + r.querySelector('select').selectedOptions[0].textContent)`);
    check('配役が出る（同じ名前のキャラは自動で選ばれる）', who.length === 3 && who[0] === 'アキ:アキ' && who[1] === 'ハル:ハル' && /人形/.test(who[2]), JSON.stringify(who));
    check('打った文が残っている', await ev(`document.querySelector('#scene-panel textarea[aria-label="台本"]').value.startsWith('# 朝の道')`));
    await shot('12-script');
    await clickText('#scene-panel', 'カットを作る'); await sleep(500);
    const r = await sx(`({ n: p.cuts.length, names: p.cuts.map((c) => c.name).slice(${before}), cast: p.cast.map((m) => m.name).join(), text: p.cuts.slice(${before}).flatMap((c) => c.lines.map((l) => l.text)), cut: st.view.cutId === p.cuts[${before}].id })`);
    check('セリフの数だけカットが後ろに足される・足りない人は人形になる', r.n === before + 5 && r.text.join('|') === 'おはよう！|おはよう。いい天気だね|ねむい…|その日の夕方。|また明日ね！！' && r.cast === `${cast},ミナ` && r.cut, JSON.stringify(r));
    await shot('12-made');
    await ev(`document.querySelector('.sg-canvas').focus(); true`); await pressUndo(); await sleep(200);
    check('Ctrl+Z の 1 回で元どおり', (await sx(`p.cuts.length`)) === before && (await sx(`p.cast.map((m) => m.name).join()`)) === cast);
  });

  await step('10', 'カットを大量に・右の欄 6 段・4 つの幅・明暗で崩れない', async () => {
    for (const [w, dark] of [[1440, false], [1280, true], [1000, false], [760, false], [375, true]]) {
      await setSize(w, w <= 760 ? 900 : 800, dark);
      await sleep(400);
      for (const n of [1, 2, 3, 6, 4, 5]) {
        if (n === 2) await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'effect', id: p.cuts[1].effects.find((x) => x.kind === 'rain').id } }), 1)`);
        if (n === 3) await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'motion', itemId: p.cuts[1].items[0].id, id: p.cuts[1].items[0].motions[0].id } }), 1)`);
        if (n === 4) await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'line', id: p.cuts[1].lines[0].id } }), 1)`);
        await openStep(n);
        const o = await ev(`(() => { const root = document.getElementById('scene-panel'); const r = root.getBoundingClientRect(); const bad = [...root.querySelectorAll('*')].filter((e) => { const q = e.getBoundingClientRect(); return q.width > 0 && !e.closest('.help-pop, [role=tooltip], .se-motions') && (q.right > r.right + 1.5 || q.left < r.left - 9); }).map((e) => (e.className || e.tagName) + '「' + e.textContent.slice(0, 12) + '」').slice(0, 5); const cut = [...root.querySelectorAll('.btn, .seg button')].filter((b) => b.getClientRects().length && !b.closest('.se-chips')).filter((b) => { const s = b.querySelector('.se-ell') ?? (b.dataset.tip ? null : b); return s && s.scrollWidth > s.clientWidth + 1; }).map((b) => b.textContent).slice(0, 5); return { page: document.documentElement.scrollWidth <= innerWidth, bad, cut }; })()`);
        check(`@${w}${dark ? ' 暗' : ''} ${n} 段目: はみ出さない・ボタンの字が切れない`, o.page && o.bad.length === 0 && o.cut.length === 0, JSON.stringify(o));
        await shot(`10-${w}-${n}`);
      }
      const v = await box('.sg-canvas');
      check(`@${w} 絵が見える大きさ`, v && v.w > 60 && v.h > 60, JSON.stringify(v));
    }
    await setSize(1280, 800, false);
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
} finally {
  await cleanup();
}
console.log(failed ? `\n${failed} 件の失敗` : '\nすべて合格');
process.exit(failed ? 1 : 0);
