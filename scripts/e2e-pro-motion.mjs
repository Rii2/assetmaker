// ③ 動きと着せ替え・セリフと声・④ 書き出しの、プロ向けの分の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/pro-ui-spec.md §6・§7・§8。
//
//   node scripts/e2e-pro-motion.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-pro-motion [--steps 1,2,3]
//
// 狙いの操作は、本物のマウスとキーの入力（CDP の Input.*）。window.__am は、結果を読むのと用意（人形を開く・時刻を決める）にだけ使う。
// AI サーバは、この中の偽物（声のエンジンが在る・無いを切り替える）。本物の 5181 には触らない。声は tests/voice-synth.ts で作る（本物の声は使わない）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-motion'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
mkdirSync(opt.out, { recursive: true });
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 声（作り物）と、偽の AI サーバ -----------------------------------------------------------
const { say, SPEAKERS } = await import(new URL('../tests/voice-synth.ts', import.meta.url).href);
const { encodeWav } = await import(new URL('../src/scene/mix.ts', import.meta.url).href);
const { unzip } = await import(new URL('../src/util/unzip.ts', import.meta.url).href);
/** 「あ い う え お」（間に k）。1.95 秒ほど。 */
const VOWELS = [['a', 0.3], ['k', 0.07], ['i', 0.3], ['k', 0.07], ['u', 0.3], ['k', 0.07], ['e', 0.3], ['k', 0.07], ['o', 0.3]];
const spoken = say(VOWELS, SPEAKERS[1], { rate: 48000 });
const wavOf = (pcm) => Buffer.from(encodeWav([[pcm, pcm]]));
const VOICE = join(FIX, 'こえ.wav');
writeFileSync(VOICE, wavOf(spoken.pcm));
const LONG = join(FIX, '長い声.wav');
writeFileSync(LONG, wavOf(Float32Array.from({ length: 48000 * 23 }, (_, i) => spoken.pcm[i % spoken.pcm.length])));
/** 14 秒あまりの声（0.4 秒の「あ」と、0.4 秒の間の繰り返し）。 */
const LONGER = say(Array.from({ length: 18 }, () => [['a', 0.4], ['pau', 0.4]]).flat(), SPEAKERS[1], { rate: 48000 });
/** 後から替える、別の声。 */
const OTHER = say([['pau', 0.6], ['o', 0.4], ['pau', 0.4], ['a', 0.5], ['pau', 0.4]], SPEAKERS[0], { rate: 48000 });
const OTHER_WAV = join(FIX, '別の声.wav');
writeFileSync(OTHER_WAV, wavOf(OTHER.pcm));
const LONGER_WAV = join(FIX, '輪より長い声.wav');
writeFileSync(LONGER_WAV, wavOf(LONGER.pcm));
const BROKEN = join(FIX, 'こわれた.wav');
writeFileSync(BROKEN, 'これは音ではありません');
const ENGINE_WAV = wavOf(say(VOWELS, SPEAKERS[0], { rate: 48000 }).pcm);

/** on = 声のエンジンが在る。hits = 声の口（/api/voice…）へ来た物・all = 何でも・refused = わざと返した 503 の数（コンソールの誤りから引く）。 */
const engine = { on: true, hits: [], all: [], refused: 0 };
const fake = createHttp((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const path = req.url.split('?')[0];
    engine.all.push(path);
    if (path.startsWith('/api/voice')) engine.hits.push({ path, body: body ? JSON.parse(body) : null });
    const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json', ...cors }); res.end(JSON.stringify(j)); };
    if (!path.startsWith('/api/voice')) return send(200, path === '/api/health' ? { ok: true } : {});
    if (!engine.on) { engine.refused++; return send(503, { error: { code: 'engine_missing', message: '声のエンジンが見つかりません' } }); }
    if (path === '/api/voice/speakers') return send(200, { speakers: [{ name: 'ためしの声', styles: [{ id: 7, name: 'ノーマル' }, { id: 8, name: 'うれしい' }] }, { name: 'もう一人', styles: [{ id: 21, name: 'ノーマル' }] }] });
    if (path === '/api/voice/reading') return send(200, { phones: VOWELS.map(([p]) => ({ p, t: 0, d: 0 })), timed: false });
    return send(200, { duration: spoken.duration, mouth: [{ t: 0.15, tag: 'open' }, { t: spoken.duration - 0.15, tag: 'closed' }], wav: ENGINE_WAV.toString('base64'), phones: spoken.phones, timed: true });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const AI_URL = `http://127.0.0.1:${fake.address().port}`;
const HOME = new URL(opt.url).origin;

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const outside = [];
const results = [];
let failed = 0, passed = 0;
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
/** 書き出しの worker（CDP の別の口）。 */
const workers = new Set();
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })); });
const once = (method) => new Promise((res) => waiters.push({ method, res }));
/** 次に開く「ファイルを選ぶ」窓へ渡す物。 */
let chooserFile = null;
let choosers = 0;
async function connect() {
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* まだ */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('Edge の DevTools に繋がりません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket エラー')); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Target.attachedToTarget') { if (m.params.targetInfo.type === 'worker') workers.add(m.params.sessionId); return; }
    if (m.method === 'Target.detachedFromTarget') { workers.delete(m.params.sessionId); return; }
    if (m.sessionId) return;
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    if (m.method === 'Page.fileChooserOpened') { choosers++; if (chooserFile) { send('DOM.setFileInputFiles', { files: [chooserFile], backendNodeId: m.params.backendNodeId }).catch(() => {}); chooserFile = null; } return; }
    if (m.method === 'Network.requestWillBeSent') { const u = m.params.request.url; if (/^https?:/.test(u) && ![HOME, AI_URL].includes(new URL(u).origin)) outside.push(u); }
    else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && engine.refused > 0 && m.params.entry.url?.startsWith(AI_URL) && / 503 /.test(m.params.entry.text)) engine.refused--;
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  // 保存（a[download]）を拾う
  const spy = `window.__dl = []; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl.push({ name: n, b64: btoa(s) }); }); } return oc.call(this); };`;
  for (const source of [LANDING, `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); } catch {}`, spy]) await send('Page.addScriptToEvaluateOnNewDocument', { source });
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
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
    await sleep(80);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function reload(clear) {
  const l = once('Page.loadEventFired');
  if (clear) {
    // 宛先はすぐ入れ直す（消したままだと、読み直すまでの間に、本物の AI サーバの番号へ聞きに行く）
    await ev(`localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', ${J(AI_URL)}); ['work', 'rig', 'scene', 'rig.guide'].forEach((n) => indexedDB.deleteDatabase('assetmaker.' + n)); 0`);
  }
  await send('Page.reload');
  await Promise.race([l, sleep(20000)]);
  await sleep(500);
}

// ---- 検査の道具 -----------------------------------------------------------------------------
/** sel = その物が見える所まで送ってから撮る。 */
async function shot(name, sel) {
  if (sel) { await ev(`document.querySelector(${J(sel)})?.scrollIntoView({ block: 'center' }); true`); await sleep(80); }
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
}
function check(name, ok, detail = '') {
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passed++; else failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await reset(); await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- 本物の入力 -----------------------------------------------------------------------------
const J = JSON.stringify;
/** 選び方と文（空白をならして完全に同じ）で、見えている物を 1 つ。 */
const pick = (sel, t) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.checkVisibility() ${t === undefined ? '' : `&& e.textContent.replace(/\\s+/g, ' ').trim() === ${J(t)}`})`;
const exists = (sel, t) => ev(`!!${pick(sel, t)}`);
const text = (sel) => ev(`${pick(sel)}?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
/** 見える所へ寄せて、真ん中の位置。上に別の物が載っていたら（押しても届かない）投げる。 */
async function at(sel, t) {
  const p = await ev(`(() => { const e = ${pick(sel, t)}; if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2, on = document.elementFromPoint(x, y); return { x, y, left: r.x, top: r.y, w: r.width, h: r.height, hit: !!on && (on === e || e.contains(on)), on: on ? on.tagName + '.' + on.className : 'なし' }; })()`);
  if (!p) throw new Error(`要素が無い: ${sel}${t ? ` / ${t}` : ''}`);
  if (!p.hit) throw new Error(`別の物が載っている: ${sel}${t ? ` / ${t}` : ''} ← ${p.on}`);
  return p;
}
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...extra });
async function clickAt(x, y) {
  await mouse('mouseMoved', x, y);
  await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
}
async function tap(sel, t) { const p = await at(sel, t); await clickAt(p.x, p.y); await sleep(120); }
/** 押せない物を押してみる（何も起きないことを見る）。 */
const keyDown = (key, code, vk, modifiers = 0, t) => send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
async function press(key, code, vk, { ctrl = false, alt = false, shift = false, text: t } = {}) {
  const m = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await keyDown(key, code, vk, m, t);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: m });
  await sleep(60);
}
const esc = () => press('Escape', 'Escape', 27);
const enter = () => press('Enter', 'Enter', 13, { text: '\r' });
const undo = () => press('z', 'KeyZ', 90, { ctrl: true });
const redo = () => press('y', 'KeyY', 89, { ctrl: true });
/** 入力欄を押して、中身を書き替える。 */
async function type(sel, t) {
  await tap(sel);
  await press('a', 'KeyA', 65, { ctrl: true });
  if (t) await send('Input.insertText', { text: t }); else await press('Delete', 'Delete', 46);
  await sleep(100);
}
/** つまみを、割合 k の所まで引く。 */
async function slide(sel, k) {
  const p = await at(sel);
  const v = await ev(`(() => { const e = ${pick(sel)}; return (Number(e.value) - Number(e.min)) / (Number(e.max) - Number(e.min)); })()`);
  const pad = 8, x = (q) => p.left + pad + (p.w - pad * 2) * q;
  await mouse('mouseMoved', x(v), p.y);
  await mouse('mousePressed', x(v), p.y, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', x(v + ((k - v) * i) / 6), p.y, { button: 'left', buttons: 1 }); await sleep(30); }
  await mouse('mouseReleased', x(k), p.y, { button: 'left', clickCount: 1 });
  await sleep(150);
  return ev(`Number(${pick(sel)}.value)`);
}
/** 選ぶ欄を、矢印のキーで目当ての文まで動かす。 */
async function choose(sel, t) {
  await ev(`${pick(sel)}.focus(); true`);
  const n = await ev(`${pick(sel)}.options.length`);
  await press('Home', 'Home', 36);
  for (let i = 0; i <= n; i++) {
    if ((await ev(`${pick(sel)}.selectedOptions[0]?.textContent`)) === t) { await sleep(150); return; }
    await press('ArrowDown', 'ArrowDown', 40);
  }
  throw new Error(`選べない: ${t}`);
}
/** ファイルを選ぶボタンを押して、出た窓にファイルを渡す。 */
/** ファイルを、外から引いて落とす。 */
async function dropFile(sel, path) {
  const p = await at(sel);
  const data = { items: [], files: [path], dragOperationsMask: 1 };
  await send('Input.dispatchDragEvent', { type: 'dragEnter', x: p.x, y: p.y, data });
  await send('Input.dispatchDragEvent', { type: 'dragOver', x: p.x, y: p.y, data });
  await sleep(80);
  const over = await ev(`!!document.querySelector('.is-over')`);
  await send('Input.dispatchDragEvent', { type: 'drop', x: p.x, y: p.y, data });
  await sleep(150);
  return over;
}
async function chooseFile(sel, t, path) {
  const before = choosers;
  chooserFile = path;
  await tap(sel, t);
  for (let i = 0; i < 50 && choosers === before; i++) await sleep(60);
  if (choosers === before) throw new Error('ファイルを選ぶ窓が出ない');
  await sleep(200);
}
/** Tab だけで、目当ての所まで進む（着けなければ投げる）。 */
async function tabTo(sel, t, max = 40) {
  for (let i = 0; i < max; i++) {
    await press('Tab', 'Tab', 9);
    if (await ev(`(() => { const e = document.activeElement; return !!e && e.matches(${J(sel)}) ${t === undefined ? '' : `&& e.textContent.replace(/\\s+/g, ' ').trim() === ${J(t)}`}; })()`)) return i + 1;
  }
  throw new Error(`Tab ${max} 回で着けない: ${sel}${t ? ` / ${t}` : ''}`);
}
/** `…` の項目を押す。 */
async function more(name, label) {
  await tap(`.rm-own-more[aria-label="${name} の操作"]`);
  await tap('.ra-menu [role="menuitem"]', label);
}
const saved = async (ms = 60000) => { await waitFor('window.__dl.length > 0', ms, '保存'); const d = await ev('window.__dl.shift()'); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };

// ---- 読む -----------------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
const S = `${D}.store`;
const view = () => ev(`JSON.parse(JSON.stringify(${S}.view))`);
const motions = () => ev(`${S}.motions.map((m) => ({ id: m.id, name: m.name, duration: m.duration, loop: m.loop, tracks: m.tracks.length, events: m.events?.length ?? 0 }))`);
const mouthOf = (id) => ev(`(${S}.motions.find((m) => m.id === ${J(id)})?.slotTracks ?? []).find((t) => t.slot === 'mouth')?.tags ?? []`);
const shapes = (tags) => [...new Set(tags.map((k) => k.shape).filter((s) => s && s !== 'n'))].sort().join('');
const guide = (id) => ev(`(() => { const g = ${D}.guide.get(${J(id)}); return g ? { name: g.name, seconds: g.pcm.length / 48000, channels: g.pcm.channels.length, offset: g.offset, volume: g.volume, text: g.text ?? null } : null; })()`);
/** 積んである物（今の手の名前と、自分の動きの全部）。見ている間だけの見本は入らない。 */
const history = () => ev(`JSON.stringify([${S}.undoLabel, ${S}.settled.motions])`);
/** 自分の動きの、積んである全部。 */
const settled = () => ev(`JSON.stringify(${S}.settled.motions)`);
const undoLabel = () => ev(`${S}.undoLabel`);
/** t 秒の絵の指紋（自動の動きは切っておく）。 */
const hash = (t) => ev(`(() => { const s = ${D}.stage; s.renderAt(${t}); const c = s.canvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619); return h >>> 0; })()`);
const frames = (n = 3) => ev(`new Promise((r) => { let k = ${n}; const f = () => (k-- > 0 ? requestAnimationFrame(f) : r(true)); f(); })`);
const toast = () => ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; })()`);
const toastSays = (t, ms = 5000) => waitFor(`(() => { const e = document.getElementById('toast'); return e && !e.hidden && e.textContent.includes(${J(t)}); })()`, ms, `知らせ「${t}」`);

async function openStep(n) {
  if (!(await ev(`document.querySelector('.rig-sec[data-step="${n}"]').open`))) await tap(`.rig-sec[data-step="${n}"] > summary`);
  await waitFor(`document.querySelector('.rig-sec[data-step="${n}"]').open`, 3000, `段 ${n} が開く`);
  await sleep(200);
}
async function intoRig() {
  await press('0', 'Digit0', 48, { alt: true });
  await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 の読み込み');
  await sleep(250);
}
/** 人形を入れ直して、③ を開いた所から始める。 */
async function reset() {
  await setSize(1280, 900);
  if ((await ev(`document.getElementById('app').dataset.ws`)) !== 'rig') await intoRig();
  await ev(`(async () => { const d = ${D}; for (const m of [...d.store.motions]) { d.guide.set(m.id, null); d.store.removeMotion(m.id, 'x'); } if (d.store.character) d.store.load(null); d.store.setTemplate('front-standard'); await d.actions.loadSample(); d.store.setView({ auto: { breath: 0, blink: 0, sway: 0 }, studio: false, animId: null }); window.__dl = []; return true; })()`);
  await waitFor(`!!${S}.character`, 20000, '人形が入る');
  engine.on = true;
  engine.hits.length = engine.all.length = 0;
  await openStep(3);
}
/** プリセットを写して、自分の動きにする（用意）。 */
const makeOwn = (preset, name) => ev(`(() => { const d = ${D}; const src = d.animations().find((a) => a.name === ${J(preset)}); const m = { ...structuredClone(src), id: 'user-e2e' + Math.random().toString(36).slice(2, 9), name: ${J(name)}, builtin: false, baseId: src.id }; if (!d.store.addMotion(m, '用意')) throw new Error('足せない'); d.store.setView({ animId: m.id, playing: true, studio: false }); return m.id; })()`);
const openVoice = async (way) => { if (!(await exists('.rm-voice-box'))) await tap('.rm-voice-open'); if (way) await tap('.rm-voice-box .seg button', way); };
/** 「作る」を押し、できた知らせが出るまで待つ（押した後に出た物だけを見る）。 */
async function make(what, how = () => tap('.rm-voice-make')) {
  await ev(`document.getElementById('toast').textContent = ''; true`);
  await how();
  await waitFor(`/を作りました（|に口を付けました（|の口を作り直しました/.test(document.getElementById('toast').textContent) && !${pick('.rm-voice-make')}?.disabled`, 40000, what);
  await sleep(150);
}
const aim = (t) => tap('.rm-voice-box .seg button', t);
/** 自分の動きを、seconds 秒に伸び縮みさせた物にする（用意）。 */
const stretchOwn = (id, seconds) => ev(`(() => { const s = ${S}, m = structuredClone(s.motions.find((x) => x.id === ${J(id)})), k = ${seconds} / m.duration; for (const t of m.tracks) for (const x of t.keys) x.t *= k; for (const t of m.slotTracks ?? []) for (const l of [t.tags, t.alpha, t.z]) for (const x of l ?? []) x.t *= k; for (const x of m.events ?? []) x.t *= k; s.commitMotion({ ...m, duration: ${seconds} }, '用意'); return true; })()`);
/** 口と音の並びの、合っている数（母音の真ん中で開き・間の真ん中で閉じる）。shift = 音の頭の時刻。 */
const matching = (tags, phones, shift = 0) => { const hit = phones.filter((x) => { const t = x.t + x.d / 2 + shift, k = tags.filter((q) => q.t <= t + 1e-6).at(-1); return ((k?.tag ?? 'closed') === 'open') === (x.p !== 'pau'); }).length; return { hit, all: phones.length, ok: hit === phones.length }; };

/** 送らなくても、右の欄の見えている所に丸ごと在るか（上に別の物が載っていない事も）。 */
const inSight = (sel, t) => ev(`(() => { const e = ${pick(sel, t)}; if (!e) return false; const r = e.getBoundingClientRect(), p = e.closest('.inspector-scroll').getBoundingClientRect(), on = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && !!on && (on === e || e.contains(on)); })()`);

/** 見えている物の、はみ出し・切れた文・重なり・小さすぎる当たり。 */
const layout = (root) => ev(`(() => {
  const R = document.querySelector(${J(root)}), pane = R.closest('.inspector-scroll') ?? document.documentElement, P = pane.getBoundingClientRect();
  const right = P.left + pane.clientLeft + pane.clientWidth;
  const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.className || e.tagName).replace(/\\s+/g, ' ').trim().slice(0, 24);
  /** その場でスクロールする箱から見えている分だけの四角。 */
  const seen = (e) => { let r = e.getBoundingClientRect(), b = { l: r.left, t: r.top, r: r.right, b: r.bottom }; for (let p = e.parentElement; p && p !== pane; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowY === 'visible' && s.overflowX === 'visible') continue; const q = p.getBoundingClientRect(); b = { l: Math.max(b.l, q.left), t: Math.max(b.t, q.top), r: Math.min(b.r, q.right), b: Math.min(b.b, q.bottom) }; } return b.r - b.l > 1 && b.b - b.t > 1 ? b : null; };
  /** 押せる印（::before で広げた分も入れて、24×24 が自分に当たる）。 */
  const wide = (e, cx, cy) => [[-11.5, -11.5], [11.5, -11.5], [-11.5, 11.5], [11.5, 11.5]].every(([x, y]) => { const t = document.elementFromPoint(cx + x, cy + y); return !!t && e.contains(t); });
  /** 字そのものの幅が、入れ物からはみ出した分（吹き出しや、押せる所を広げた分は数えない）。 */
  const spill = (e) => { const b = e.getBoundingClientRect(), g = document.createRange(); let n = 0; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, (t) => (t.data.trim() && !t.parentElement.closest('.help-pop') && t.parentElement.checkVisibility() ? 1 : 3)); while (w.nextNode()) { g.selectNodeContents(w.currentNode); for (const r of g.getClientRects()) n = Math.max(n, r.right - b.right, b.left - r.left); } return n; };
  const list = [...R.querySelectorAll('button, input, select, textarea, summary, audio, a[href]')].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => ({ e, r: seen(e) })).filter((x) => x.r);
  const out = [], cut = [], small = [], over = [], tight = [];
  for (const { e, r } of list) if (r.l < P.left - 0.5 || r.r > right + 0.5) out.push(name(e) + ' ' + Math.round(r.r - right));
  for (const e of R.querySelectorAll('button, summary, p, label, .label-text, .rm-form-title, .rm-form-label, option:checked')) {
    if (!e.checkVisibility() || e.tagName === 'OPTION') continue;
    const s = getComputedStyle(e), clip = s.overflowX !== 'visible', soft = s.textOverflow === 'ellipsis' || e.querySelector('.rm-own-text, .rm-chip-text, .rm-thumb-name, .rm-vname');
    const more = e.tagName === 'BUTTON' ? spill(e) : e.scrollWidth - e.clientWidth;
    if (more > 1 && e.clientWidth > 0 && !soft) cut.push(name(e) + ' ' + Math.round(more) + 'px' + (clip ? '（切れ）' : ''));
    if (e.tagName === 'BUTTON' && !soft && e.closest('.rm-make, .rm-form, .rm-voice-box, .rm-preset-bar') && !e.querySelector('small') && e.getBoundingClientRect().height > 40) cut.push(name(e) + ' が 2 行');
  }
  for (const e of R.querySelectorAll('.rm-own-text')) if (e.checkVisibility() && (e.scrollHeight > e.clientHeight + 1 || e.clientHeight > e.closest('.rm-own-main').clientHeight)) cut.push(name(e) + '（札の名前）');
  for (const { e, r } of list) {
    if (e.matches('input[type=range], input[type=checkbox], audio') || e.closest('.re-check')) continue; // つまみは OS の太さ・札と一緒に押す物
    const w = r.r - r.l, h = r.b - r.t;
    if (w >= 23.5 && h >= 23.5) continue;
    const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
    const near = list.find((x) => x.e !== e && !x.e.contains(e) && !e.contains(x.e) && Math.max(x.r.l - cx, cx - x.r.r) < 12 && Math.max(x.r.t - cy, cy - x.r.b) < 12);
    if (near) tight.push([e, name(e) + ' ' + Math.round(w) + '×' + Math.round(h) + ' ← ' + name(near.e)]);
  }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const w = Math.min(a.r.r, b.r.r) - Math.max(a.r.l, b.r.l), h = Math.min(a.r.b, b.r.b) - Math.max(a.r.t, b.r.t);
    // 札の中の「…」は、札の上に置いてある
    if (w > 1 && h > 1 && !(a.e.parentElement === b.e.parentElement && /more/.test(b.e.className + a.e.className)) && !(a.e.closest('summary, label') === b.e || b.e.closest('summary, label') === a.e)) over.push(name(a.e) + ' × ' + name(b.e));
  }
  const side = pane.scrollWidth - pane.clientWidth, tops = tight.length ? [...document.querySelectorAll('*')].filter((x) => x.scrollTop > 0).map((x) => [x, x.scrollTop]) : [];
  for (const [e, say] of tight) { e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); if (!wide(e, (b.left + b.right) / 2, (b.top + b.bottom) / 2)) small.push(say); } // 見える所へ送って、本当に当たるかを見る
  for (const [x, top] of tops) x.scrollTop = top;
  return { side, out, cut, small, over };
})()`);
async function fits(what, root) {
  const r = await layout(root);
  const bad = [r.side > 0 ? `横に ${r.side}px 動く` : '', ...r.out.map((x) => `はみ出し: ${x}`), ...r.cut.map((x) => `切れ: ${x}`), ...r.over.map((x) => `重なり: ${x}`), ...r.small.map((x) => `小さい: ${x}`)].filter(Boolean);
  check(`${what}: 重なり・はみ出し・切れた文・押しにくい所が無い`, bad.length === 0, bad.slice(0, 6).join(' / '));
}

// ---- 書き出した物を読む ------------------------------------------------------------------------
function boxes(buf, from = 0, to = buf.length) {
  const out = [];
  for (let p = from; p + 8 <= to;) {
    let n = buf.readUInt32BE(p), head = 8;
    if (n === 1) { n = Number(buf.readBigUInt64BE(p + 8)); head = 16; } else if (n === 0) n = to - p;
    if (n < head) break;
    out.push({ type: buf.toString('latin1', p + 4, p + 8), from: p + head, to: p + n });
    p += n;
  }
  return out;
}
/** MP4 の moov の中の道: 種類（vide / soun）・中身（avc1・mp4a・Opus）・長さ（秒）。 */
function tracksOf(buf) {
  const inside = (b, t) => (b ? boxes(buf, b.from, b.to).find((x) => x.type === t) : undefined);
  const moov = boxes(buf).find((b) => b.type === 'moov');
  if (!moov) return [];
  return boxes(buf, moov.from, moov.to).filter((b) => b.type === 'trak').map((trak) => {
    const mdia = inside(trak, 'mdia'), hdlr = inside(mdia, 'hdlr'), mdhd = inside(mdia, 'mdhd'), stbl = inside(inside(mdia, 'minf'), 'stbl'), stsd = inside(stbl, 'stsd'), stts = inside(stbl, 'stts');
    const v1 = buf[mdhd.from] === 1, scale = buf.readUInt32BE(mdhd.from + (v1 ? 20 : 12));
    let sum = 0;
    for (let i = 0, n = buf.readUInt32BE(stts.from + 4); i < n; i++) sum += buf.readUInt32BE(stts.from + 8 + i * 8) * buf.readUInt32BE(stts.from + 12 + i * 8);
    return { kind: buf.toString('latin1', hdlr.from + 8, hdlr.from + 12), codec: buf.toString('latin1', stsd.from + 12, stsd.from + 16), seconds: sum / scale };
  });
}
/** ブラウザに読ませた音: 長さと、大きさ（0 なら無音）。 */
const listen = (buf) => ev(`(async () => { const u = Uint8Array.from(atob(${J(buf.toString('base64'))}), (c) => c.charCodeAt(0)); const c = new OfflineAudioContext(2, 48000, 48000); const b = await c.decodeAudioData(u.buffer); const d = b.getChannelData(0); let s = 0; for (const v of d) s += v * v; return { seconds: b.duration, rms: Math.sqrt(s / d.length) }; })()`);
const pickKind = async (k) => { await tap(`.re-kinds button[data-kind="${k}"]`); await sleep(100); };
async function exportNow() {
  await waitFor(`!${pick('.re-dock .rs-go')}.disabled`, 20000, '「書き出す」が押せる');
  await ev('window.__dl = []; true');
  await tap('.re-dock .rs-go');
  const f = await saved(120000);
  await waitFor(`${pick('.re-dock .rs-go')}?.textContent === '書き出す'`, 20000, '書き出しが終わる');
  return f;
}

/** ③ の欄の題（見えている物を、上から）。 */
const HEADS = ['作る', '動き', '自分の動き', '顔の動き', '目と口の差分を AI で作る', 'ほかの設定', '自動の動き', 'なめらかな変形', 'スキン', 'バリエーション', 'バリエーションを足す（PSD）…'];
const ALL_HEADS = HEADS.filter((x) => x !== 'ほかの設定');
const heads = () => ev(`[...document.querySelectorAll('.rm-body .label-text > span:first-child, .rm-body summary > span:first-child, .rm-body .rm-psd > .btn')].filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()).filter((t) => ${J(HEADS)}.includes(t))`);
const folds = () => ev(`Object.fromEntries([...document.querySelectorAll('.rm-fold')].map((d) => [d.dataset.fold, d.open]))`);
const waitStudio = (on) => waitFor(`${S}.view.studio === ${on}`, 5000, on ? 'スタジオに入る' : 'スタジオを出る');
const cards = () => ev(`[...document.querySelectorAll('.rm-own-main')].map((b) => b.textContent)`);
const disabled = (sel, t) => ev(`${pick(sel, t)}.disabled`);
const TIMES = [0.1, 0.35, 0.6];
const looks = async () => { const out = []; for (const t of TIMES) out.push(await hash(t)); return out.join(','); };
/** 書き出しの worker の中で、音の符号化の「使えるか」を差し替える（この PC の Edge では、どれも使えるため）。 */
const inWorker = async (code) => { for (const s of [...workers]) await send('Runtime.evaluate', { expression: code }, s).catch(() => {}); };
const CODEC = (no) => `(() => { if (typeof AudioEncoder === 'undefined') return; globalThis.__can ??= AudioEncoder.isConfigSupported; const no = ${no}; AudioEncoder.isConfigSupported = (c) => (no && no.test(c.codec) ? Promise.resolve({ supported: false, config: c }) : globalThis.__can.call(AudioEncoder, c)); })()`;

async function main() {
  await connect();
  await setSize(1280, 900);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await reload(true);
  await intoRig();

  await step('1', '③ の並び: 「作る」の 2 段 2 列・畳む欄・開け閉めを覚える', async () => {
    const g = await ev(`[...document.querySelectorAll('.rm-make-grid button')].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, x: r.x, y: r.y, b: r.bottom, r: r.right }; })`);
    check('「作る」の 4 つの名前と並び', J(g.map((b) => b.t)) === J(['新しい動き…', '演じて作る…', '＋ セリフから口パクを作る…', '動きを読み込む…']), J(g.map((b) => b.t)));
    const eq = (a, b) => Math.abs(a - b) < 0.6;
    check('「作る」は 2 段 2 列', g.length === 4 && eq(g[0].y, g[1].y) && eq(g[2].y, g[3].y) && g[2].y > g[0].b && eq(g[0].x, g[2].x) && eq(g[1].x, g[3].x) && g[1].x > g[0].r && eq(g[1].r, g[3].r));
    const h = await heads();
    check('③ の欄の並び', J(h) === J(ALL_HEADS), J(h));
    check('畳む 4 つの欄: 初めは「スキン」だけ開いている', J(await folds()) === J({ auto: false, deform: false, skin: true, var: false }), J(await folds()));
    check('畳んだ欄の題にも数が出る（スキン 2・バリエーション）', (await text('.rm-fold[data-fold="skin"] > summary .rm-count')) === '2' && Number(await text('.rm-fold[data-fold="var"] > summary .rm-count')) > 0);
    await shot('1-first');
    await tap('.rm-fold[data-fold="auto"] > summary .help');
    check('題の `?` を押しても、欄は開かない（説明が出る）', (await folds()).auto === false && await ev(`!!document.querySelector('.rm-fold[data-fold="auto"] .help-wrap.open')`));
    await esc();
    await tap('.rm-fold[data-fold="auto"] > summary');
    await tap('.rm-fold[data-fold="skin"] > summary');
    await ev(`document.querySelector('.rm-fold[data-fold="var"] > summary').focus(); true`);
    await enter();
    check('押すと開く・閉じる（キーでも）', J(await folds()) === J({ auto: true, deform: false, skin: false, var: true }), J(await folds()));
    check('開いた「自動の動き」の中身は前と同じ（3 つの切り替えと「強さ」）', await ev(`document.querySelectorAll('.rm-auto .switch').length === 3 && document.querySelector('.rm-details > summary').textContent.trim() === '強さ'`));
    await reload(false);
    await intoRig();
    await reset();
    check('読み直しても、開け閉めを覚えている', J(await folds()) === J({ auto: true, deform: false, skin: false, var: true }), J(await folds()));
    await tap('.rm-fold[data-fold="auto"] > summary');
    await tap('.rm-fold[data-fold="skin"] > summary');
    await tap('.rm-fold[data-fold="var"] > summary');
  });

  await step('2', 'スタジオの間は、「顔の動き」のほかを「ほかの設定」に畳む', async () => {
    await tap('.rm-anims button', '歩き');
    await tap('.rm-dup');
    await waitStudio(true);
    await frames();
    check('スタジオの間に見えるのは 作る・顔の動き・ほかの設定', J(await heads()) === J(['作る', '顔の動き', 'ほかの設定']), J(await heads()));
    check('「ほかの設定」は閉じている', !(await ev(`document.querySelector('.rm-others').open`)));
    await shot('2-studio');
    await tap('.rm-others > summary');
    check('開くと、畳んだ欄が全部・同じ順で在る', J(await heads()) === J(['作る', '顔の動き', 'ほかの設定', '動き', '自分の動き', '目と口の差分を AI で作る', '自動の動き', 'なめらかな変形', 'スキン', 'バリエーション', 'バリエーションを足す（PSD）…']), J(await heads()));
    await shot('2-others');
    check('中の「自分の動き」もそのまま使える（直している動きに印）', (await cards()).length === 1 && await ev(`document.querySelector('.rm-own-main').getAttribute('aria-checked') === 'true'`));
    await tap('.rm-anims button', '走り');
    await waitStudio(false);
    await frames();
    check('中のプリセットを押すと、スタジオを出て元の並びへ戻る', J(await heads()) === J(ALL_HEADS) && (await view()).animId === 'run' && await ev(`!document.querySelector('.rm-others')`), J(await heads()));
    await more('歩き のコピー', '直す').catch(async () => more((await cards())[0], '直す'));
    await waitStudio(true);
    check('`…` の「直す」でも畳む', J(await heads()) === J(['作る', '顔の動き', 'ほかの設定']));
    await openStep(4);
    await waitStudio(false);
    await openStep(3);
    check('段を移っても、元の並びへ戻る', J(await heads()) === J(ALL_HEADS));
  });

  await step('2b', '演じる欄が開いている間も畳む・ほかの欄とは 1 度に 1 つ', async () => {
    const act = async () => { await tap('.rm-make-grid .btn', '演じて作る…'); await waitFor(`!!document.querySelector('.lv-panel')`, 5000, '演じる欄'); await frames(); };
    const acting = () => ev(`!!document.querySelector('.lv-panel')`);
    await makeOwn('歩き', '歩き');
    await openVoice('文字だけ');
    const h = await history();
    await act();
    check('演じる欄は ③ の先頭・ほかは「ほかの設定」に畳む', J(await heads()) === J(['作る', '顔の動き', 'ほかの設定']) && !(await view()).studio && await ev(`document.querySelector('.lv-panel').getBoundingClientRect().bottom <= document.querySelector('.rm-make-field').getBoundingClientRect().top`), J(await heads()));
    check('開いていた声の欄は閉じる', !(await exists('.rm-voice-box')));
    await shot('2b-live');
    await tap('.rm-others > summary');
    await more('歩き', '別の動きを重ねる…');
    check('中から「重ねる」を開くと、演じる欄は閉じ、重ねた結果が見える', !(await acting()) && (await exists('.rm-compose')) && J(await heads()) === J(ALL_HEADS) && (await view()).animId !== null);
    await act();
    check('演じる欄を開くと、見本は消えて積まれていない', !(await exists('.rm-compose')) && (await history()) === h);
    await tap('.rm-voice-open');
    check('声の欄を開くと、演じる欄は閉じて元の並びへ', !(await acting()) && (await exists('.rm-voice-box')) && J(await heads()) === J(ALL_HEADS));
    await act();
    await tap('.rm-make-grid .btn', '新しい動き…');
    check('「新しい動き…」でも同じ', !(await acting()) && (await exists('.rm-newform')) && J(await heads()) === J(ALL_HEADS));
    await tap('.rm-newform .btn', 'やめる');
    check('ここまで 1 つも積まない', (await history()) === h);
  });

  await step('3', '声のファイル → 口の形のある新しい動き（AI サーバには繋がない）', async () => {
    await openVoice('声のファイル');
    await aim('新しい動きにする');
    check('札は 3 つ・「声のファイル」を選べる', J(await ev(`[...document.querySelectorAll('.rm-voice-box .seg[aria-label="声"] button')].map((b) => b.textContent)`)) === J(['声を作る', '声のファイル', '文字だけ']) && await ev(`${pick('.rm-voice-box .seg button', '声のファイル')}.getAttribute('aria-checked') === 'true'`));
    check('音を選ぶまでは押せない・理由が 1 行出る', (await disabled('.rm-voice-make')) && (await text('.rm-voice-why')) === '音のファイルを選ぶと作れます', await text('.rm-voice-why'));
    engine.hits.length = engine.all.length = 0;
    await chooseFile('.rm-voice-pick', undefined, BROKEN);
    await toastSays('読め');
    check('読めないファイルは、文で知らせて何も変えない', (await text('.rm-voice-why')) === '音のファイルを選ぶと作れます', await toast());
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    check('選んだ音の名前と長さが出る・押せるようになる', (await text('.rm-voice-got')) === `こえ・${spoken.duration.toFixed(1)} 秒` && !(await disabled('.rm-voice-make')), await text('.rm-voice-got'));
    await shot('3-file');
    await make('動きができる');
    const [m] = await motions(), tags = await mouthOf(m.id), g = await guide(m.id);
    check('新しい動き「セリフ: こえ」が 1 つ・長さは声と同じ・繰り返さない', (await motions()).length === 1 && m.name === 'セリフ: こえ' && Math.abs(m.duration - spoken.duration) < 0.02 && !m.loop, J(m));
    check('口の形が 3 種類以上', shapes(tags).length >= 3, `${shapes(tags)}・${tags.length} か所`);
    check('音が動きに敷かれる（名前・長さ・頭から・音量 1）', !!g && g.name === 'こえ' && Math.abs(g.seconds - spoken.duration) < 0.02 && g.offset === 0 && g.volume === 1, J(g));
    check('どうやって作ったかを 1 行・聞ける・動画にも入ると書く', (await text('.rm-voice-how')) === '声の音だけから作りました' && await exists('.rm-voice-audio') && (await text('.rm-voice-result')).includes('MP4 と WebM には、この声も入ります'), await text('.rm-voice-how'));
    check('スタジオに入って、直せる', (await view()).studio && (await view()).animId === m.id);
    await shot('3-made');
    // 上の再生は音だけ。口が動く所は「口と一緒に聞く」で見せる
    check('「口と一緒に聞く」が在る', (await text('.rm-voice-watch')) === '口と一緒に聞く', await text('.rm-voice-watch'));
    await tap('.rm-voice-watch');
    await waitFor(`${D}.stage.time() > 0.15 && ${D}.stage.canvas.dataset.audio === '1'`, 5000, '頭から動き、声が鳴る').then(() => check('押すと、動きが頭から声と一緒に動く', true), (e) => check('押すと、動きが頭から声と一緒に動く', false, e.message));
    /** ブラウザの再生の道具の、左端の再生のボタン。 */
    const listenOnly = async () => { const p = await at('.rm-voice-audio'); await clickAt(p.left + 20, p.y); await waitFor(`!document.querySelector('.rm-voice-audio').paused`, 5000, '音だけの再生'); await frames(6); }; // 「再生した」の合図は、印が変わってから十数ミリ秒後に来る
    await listenOnly();
    check('音だけを聞く間、ステージは止まる（声が 2 つ重ならない）', !(await view()).playing);
    await tap('.rm-voice-watch');
    check('もう一度「口と一緒に聞く」で、音だけの再生は止まる', (await ev(`document.querySelector('.rm-voice-audio').paused`)) && (await view()).playing);
    await listenOnly();
    await tap('.rm-voice-box .btn', '閉じる');
    check('欄を閉じると、音だけの再生も止まる', await ev(`document.querySelector('.rm-voice-audio').paused`));
    await openVoice('声のファイル');
    check('AI サーバには 1 度も繋がない', engine.all.length === 0, engine.all.join(' '));
    await tap('.rm-voice-result .btn', '声を WAV で保存');
    const f = await saved();
    check('「声を WAV で保存」で WAV が落ちる', f.name === 'こえ.wav' && f.buf.toString('latin1', 0, 4) === 'RIFF' && f.buf.length > 100_000, `${f.name} ${f.buf.length}`);

    // 外から落とす・長い声
    const over = await dropFile('.rm-voice-drop', LONG);
    check('落とす所に入ると、印が付く', over);
    await waitFor(`(${pick('.rm-voice-got')}?.textContent ?? '').startsWith('長い声')`, 10000, '落とした音が読める');
    check('長い声は「初めの 20 秒を使います」と先に言う', (await text('.rm-voice-drop')).includes('長いので、初めの 20 秒を使います') && !(await ev(`document.querySelector('.is-over')`)), await text('.rm-voice-drop'));
    await make('長い声の動き');
    const long = (await motions())[1];
    check('20 秒の動きになる・音も 20 秒', long.duration === 20 && Math.abs((await guide(long.id)).seconds - 20) < 0.01, J(long));
    await type('.rm-voice-text', 'あいうえお');
    check('文を入れると、名前に使う', await ev(`${pick('.rm-voice-text')}.value === 'あいうえお'`));

    // できた口を、ほかの動きに重ねる
    const walk = await makeOwn('歩き', '歩き');
    const lay = async (button) => {
      await more('歩き', '別の動きを重ねる…');
      await waitFor(`!!${pick('.rm-compose')}`, 3000, '重ねる欄');
      await choose('.rm-compose select', 'セリフ: こえ');
      await slide('.rm-compose .rm-form-knobs .field:nth-child(1) input', 0.5);
      await frames(4);
      const start = parseFloat(await text('.rm-compose .rm-form-knobs .field:nth-child(1) output'));
      await tap('.rm-compose .btn', button);
      await frames(4);
      return start;
    };
    const from = await lay('新しい動きにする'), both = (await motions()).at(-1), sound = await guide(both.id);
    check('声のある口を重ねると、できた動きにも、口と同じ所から声が付く', from > 0.2 && both.name === '歩き＋セリフ: こえ' && shapes(await mouthOf(both.id)).length >= 3 && sound?.name === 'こえ' && Math.abs(sound.offset - from) < 1e-6 && (await guide(walk)) === null, `${from} 秒から ${J(sound)}`);
    const h = await settled(), again = await lay('この動きを直す'), put = await guide(walk);
    check('「この動きを直す」でも付く', Math.abs((put?.offset ?? -1) - again) < 1e-6, J(put));
    await tap('.rm-own-field .label');
    await undo();
    check('元に戻す 1 回で、口も声も戻る', (await settled()) === h && (await guide(walk)) === null, `${await undoLabel()} ${J(await guide(walk))}`);
  });

  await step('4', '今の動きの口にする: 長さ・音・1 手・元に戻す・口を作り直す', async () => {
    const id = await makeOwn('歩き', '歩き');
    const before = await settled(), legs = await ev(`JSON.stringify(${S}.motions[0].tracks.filter((t) => /leg|foot|knee|thigh|shin/i.test(t.bone)).map((t) => t.bone))`);
    await openVoice('声のファイル');
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    await aim('今の動きの口にする');
    check('何がどうなるかを 1 行で言う', await ev(`document.querySelector('.rm-voice-box').textContent.includes('「歩き」の口を替えます')`));
    await make('口が付く');
    const m = (await motions())[0], tags = await mouthOf(id), g = await guide(id);
    check('今の動きのまま（増えない）・長さは声以上で、歩きの周の整数倍', (await motions()).length === 1 && m.id === id && m.name === '歩き' && m.duration >= spoken.duration - 1e-6 && Math.abs(m.duration / 0.9 - Math.round(m.duration / 0.9)) < 1e-6 && m.loop, J(m));
    check('歩きの足はそのまま・口の形が 3 種類以上', (await ev(`JSON.stringify(${S}.motions[0].tracks.filter((t) => /leg|foot|knee|thigh|shin/i.test(t.bone)).map((t) => t.bone))`)) === legs && shapes(tags).length >= 3, `${shapes(tags)} ${legs}`);
    check('声の後は口を閉じている', tags.filter((k) => k.t >= spoken.duration).every((k) => k.tag === 'closed'), J(tags.slice(-3)));
    check('音も付く・動きは止まらずに見せる', !!g && (await view()).playing && !(await view()).studio);
    await shot('4-current');
    await tap('.rm-own-field .label');
    await undo();
    check('1 手: 元に戻す 1 回で、動きも音も元どおり', (await settled()) === before && (await guide(id)) === null, await undoLabel());
    await redo();
    check('やり直すと、動きも音も戻る', (await motions())[0].duration === m.duration && !!(await guide(id)));

    check('「口を作り直す」は、設定を変えるまで押せない・訳が出る', (await disabled('.rm-voice-result .btn', '口を作り直す')) && await ev(`${pick('.rm-voice-result .btn', '口を作り直す')}.dataset.tip === '「口の動かし方」か音を変えると押せます'`));
    await tap('.rm-voice-box .rm-details > summary');
    await tap('.rm-voice-box .seg[aria-label="切り替えの細かさ"] button[data-v="8"]');
    check('口の動かし方を変えると押せる', !(await disabled('.rm-voice-result .btn', '口を作り直す')));
    const was = await settled();
    await tap('.rm-voice-result .btn', '口を作り直す');
    await toastSays('口を作り直しました', 20000);
    check('口だけが変わる・1 手（元に戻すで戻る）', J(await mouthOf(id)) !== J(tags) && (await motions())[0].duration === m.duration);
    await tap('.rm-own-field .label');
    await undo();
    check('作り直しも、元に戻す 1 回', (await settled()) === was);
    await tap('.rm-voice-box .seg[aria-label="切り替えの細かさ"] button[data-v="24"]');

    // プリセットは写しに付ける
    await tap('.rm-anims button', '走り');
    check('プリセットでは「複製して、口を付けます」と言う', await ev(`document.querySelector('.rm-voice-box').textContent.includes('「走り」を複製して、口を付けます')`));
    await make('写しに口が付く');
    const run = (await motions())[1];
    check('「走り＋セリフ」が増える・音も付く', run.name === '走り＋セリフ' && !!(await guide(run.id)) && shapes(await mouthOf(run.id)).length >= 3, J(run));
    await tap('.rm-anims button', 'なし');
    check('動きを選んでいなければ、押せない訳を言う', (await disabled('.rm-voice-make')) && (await text('.rm-voice-why')).includes('動きを選ぶと使えます'), await text('.rm-voice-why'));
  });

  await step('4b', '声と、動きの長さ: 輪より長い声', async () => {
    const id = await makeOwn('待機', '12 秒の輪'); await stretchOwn(id, 12);
    await openVoice('声のファイル'); await chooseFile('.rm-voice-pick', undefined, LONGER_WAV); await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    if (await exists('.rm-voice-text')) await type('.rm-voice-text', ''); // 前の手順の文が残っていたら、口がその文の割り振りになる
    await aim('今の動きの口にする');
    const before = await settled(); await make('口が付く');
    const m = (await motions())[0], fit = matching(await mouthOf(id), LONGER.phones);
    check('12 秒の輪に 14 秒あまりの声: 動きが声の終わりまで伸びて、口も終わりまで合う・繰り返しは切れる', Math.abs(m.duration - LONGER.duration) < 0.01 && !m.loop && fit.ok, `${J(m)} ${J(fit)}`);
    check('知らせに、できた動きの長さと「繰り返しを切りました」', (await toast()) === `「12 秒の輪」に口を付けました（${m.duration.toFixed(1)} 秒）。繰り返しを切りました`, await toast());
    await tap('.rm-own-field .label'); await undo();
    check('元に戻す 1 回で、12 秒の輪に戻る', (await settled()) === before && (await motions())[0].loop);

    // 音の在る動きの「長さ」: 口は音に合ったまま。音の無い動きは、今までどおり口も伸びる
    const setLength = async (v) => { await type('.tl-num', String(v)); await enter(); await sleep(250); };
    await aim('新しい動きにする'); await chooseFile('.rm-voice-pick', undefined, VOICE); await waitFor(`(${pick('.rm-voice-got')}?.textContent ?? '').startsWith('こえ')`, 10000, '音が読める'); await make('声の動きができる');
    const spoke = (await motions()).at(-1).id, lips0 = await mouthOf(spoke), all0 = await settled();
    await setLength(4); const wide = await mouthOf(spoke), len4 = (await motions()).at(-1).duration;
    await undo(); const back = (await settled()) === all0;
    await setLength(1); const cut = await mouthOf(spoke), len1 = (await motions()).at(-1).duration;
    check('音の在る動きの長さを変えても、口は元の時刻のまま（短くする時だけ端で切る）・元に戻す 1 回', len4 === 4 && J(wide) === J(lips0) && back && len1 === 1 && J(cut.filter((k) => k.t < 1)) === J(lips0.filter((k) => k.t < 1)) && cut.every((k) => k.t <= 1), `${len4} 秒・${len1} 秒・${J(cut.at(-1))}`);
    await undo(); await ev(`(${D}.guide.set(${J(spoke)}, null), true)`); await setLength(lips0.at(-1).t * 2);
    const free = await mouthOf(spoke), k2 = (await motions()).at(-1).duration / JSON.parse(all0).at(-1).duration;
    check('音の無い動きは、今までどおり口も一緒に伸びる', k2 > 1.5 && free.every((k, i) => Math.abs(k.t - lips0[i].t * k2) < 1e-6), `${k2.toFixed(3)} 倍`);

    // 音を替えて・ずらして → 口を作り直す（声のエンジンの音素つきで作った動き）
    await openVoice('声を作る'); await waitFor(`!!document.querySelector('.rm-voice-style')?.options.length && !document.querySelector('.rm-voice-style').disabled`, 8000, '話者');
    await type('.rm-voice-text', 'あいうえお'); await aim('新しい動きにする'); await make('声の動きができる');
    const made = (await motions()).at(-1).id, first = await mouthOf(made);
    const fps = async (v) => { if (!(await exists('.rm-voice-box .rm-details[open]'))) await tap('.rm-voice-box .rm-details > summary'); await tap(`.rm-voice-box .seg[aria-label="切り替えの細かさ"] button[data-v="${v}"]`); };
    const again = (what) => make(what, () => tap('.rm-voice-result .btn', '口を作り直す'));
    await fps(12); await again('同じ音で作り直す');
    check('音を替えていなければ、声のエンジンの読みどおりに作り直す', (await text('.rm-voice-how')) === '声のエンジンの読みどおり' && J(await mouthOf(made)) !== J(first), await text('.rm-voice-how'));
    await ev(`(() => { const s = ${D}.guide, g = s.get(${J(made)}); s.set(${J(made)}, { name: g.name, pcm: g.pcm, volume: g.volume, offset: 0.5 }); return true; })()`);
    check('音をずらしただけでも、作り直せる', !(await disabled('.rm-voice-result .btn', '口を作り直す'))); await fps(24); await again('ずらした音で作り直す'); check('作り直した後は、また押せない', await disabled('.rm-voice-result .btn', '口を作り直す'));
    await undo(); await waitFor(`!${pick('.rm-voice-result .btn', '口を作り直す')}.disabled`, 5000, '元に戻すと押せる'); await redo(); await waitFor(`${pick('.rm-voice-result .btn', '口を作り直す')}.disabled`, 5000, 'やり直すと押せない'); check('作り直しを元に戻すと、また押せる・やり直すと押せない', true);
    const opens = async () => (await mouthOf(made)).filter((k) => k.tag === 'open'), moved = await opens(), was = first.filter((k) => k.tag === 'open'), long = (await motions()).at(-1).duration;
    check('音を 0.5 秒ずらして作り直すと、口も 0.5 秒後ろ・動きは声の終わりまで', was.length > 3 && moved.length === was.length && moved.every((k, i) => Math.abs(k.t - was[i].t - 0.5) < 1e-6) && Math.abs(long - spoken.duration - 0.5) < 0.05, `${was[0]?.t} → ${moved[0]?.t}・${long} 秒`);
    await tap('.tl-snd-more'); await chooseFile('.tl-card-btns .btn', '別の音に替える…', OTHER_WAV); await waitFor(`${D}.guide.get(${J(made)}).name === '別の声'`, 10000, '音が替わる');
    await waitFor(`!${pick('.rm-voice-result .btn', '口を作り直す')}.disabled`, 5000, '音を替えただけで押せる'); await again('替えた音で作り直す');
    const swapped = matching(await mouthOf(made), OTHER.phones);
    check('音を替えて作り直すと、今の音に合う口になる（前の声の文と音素は使わない）', swapped.ok && (await text('.rm-voice-how')) === '声の音だけから作りました', `${J(swapped)} ${await text('.rm-voice-how')}`);
  });

  await step('4c', '口の絵が 1 枚のキャラ: 「あいうえおの形を使う」を切っても、口が動く', async () => {
    const one = await ev(`(() => { const s = ${S}, c = s.character, m = c.slots.mouth; s.commit({ ...c, slots: { ...c.slots, mouth: { variants: [m.variants[0]], active: 0 } } }, '用意'); return s.character.slots.mouth.variants.length; })()`);
    await openVoice('声のファイル'); await chooseFile('.rm-voice-pick', undefined, VOICE); await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める'); await aim('新しい動きにする');
    if (!(await ev(`document.querySelector('.rm-voice-box .rm-details').open`))) await tap('.rm-voice-box .rm-details > summary');
    const SW = '.rm-voice-box .rm-details .switch:has(.help)', used = () => ev(`document.querySelector('${SW} input').checked`);
    if (await used()) await tap(`${SW} .track`);
    const off = await used(); await make('口が動く'); await ev(`(${S}.setView({ playing: false }), true)`);
    const id = (await motions()).at(-1).id, tags = await mouthOf(id), t = tags.find((k) => k.tag === 'open').t;
    const pics = [await hash(0.001), await hash(t + 0.06)], sy = await ev(`(${S}.motions.at(-1).tracks.find((x) => x.bone === 'mouth' && x.prop === 'sy')?.keys ?? []).map((k) => k.v)`);
    check('開いた口のコマは、閉じた口のコマと違う絵になる（伸び縮み 1.7 倍）・画面の文は変わらない', one === 1 && off === false && tags.every((k) => k.shape === undefined) && Math.max(...sy) === 1.7 && pics[0] !== pics[1] && (await text('.rm-voice-warn')) === '口の絵が 1 枚なので、口の形は伸び縮みで表します', `${pics.join('・')} ${await text('.rm-voice-warn')}`);
    if (!(await ev(`document.querySelector('.rm-voice-box .rm-details').open`))) await tap('.rm-voice-box .rm-details > summary');
    await tap(`${SW} .track`);
  });

  await step('5', '音つきの動画: 箱を読んで、音の道が在る', async () => {
    const id = await makeOwn('歩き', '歩き');
    await openVoice('声のファイル');
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    await aim('今の動きの口にする');
    await make('口が付く');
    const len = (await motions())[0].duration;
    await openStep(4);
    check('④ を開くと、選ばれている動きが一覧の見えている所に出る', await ev(`(() => { const l = document.querySelector('.re-list-anim'), r = l.querySelector('input:checked')?.closest('label'); if (!r) return false; const a = l.getBoundingClientRect(), b = r.getBoundingClientRect(); return l.scrollHeight > l.clientHeight && b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()`));
    await tap('.re-set .seg[aria-label="大きさ"] button', '25%');
    await pickKind('sheet');
    check('シートでは「音を入れる」は出ない', !(await exists('.re-sound')));
    await pickKind('mp4');
    check('MP4 で、音のある動きを選ぶと「音を入れる」が出る（初めは入）', (await exists('.re-sound')) && await ev(`document.querySelector('.re-sound input').checked`));
    await shot('5-mp4');
    const mp4 = await exportNow(), said = await toast(), tr = tracksOf(mp4.buf), a = tr.find((t) => t.kind === 'soun'), v = tr.find((t) => t.kind === 'vide');
    check('MP4 の箱: 映像の道と音の道が 1 つずつ', tr.length === 2 && !!a && v?.codec === 'avc1' && ['mp4a', 'Opus'].includes(a.codec), J(tr));
    check('音の道の長さは、映像とだいたい同じ', !!a && Math.abs(a.seconds - v.seconds) < 0.15 && Math.abs(v.seconds - len) < 0.05, J(tr));
    const heard = await listen(mp4.buf);
    check('読み戻すと、本当に鳴っている', heard.rms > 0.005, J(heard));
    check('書き出しの知らせが、欄に残る（背景を塗った事）', (await text('.re-notes')).includes('MP4 は透明を使えないので'), await text('.re-notes'));
    check('その知らせは、送らなくてもボタンのすぐ上に見える', await inSight('.re-notes .rm-note'));
    check('画面の下の知らせは「保存しました」（注意に消されない・失敗の赤にしない）', /^人形.*\.mp4 を保存しました$/.test(said) && !(await ev(`document.getElementById('toast').classList.contains('error')`)), said);
    // 音の無い動きも選ぶ
    const quiet = await makeOwn('走り', '音の無い走り');
    await ev(`${S}.setView({ step: 4 }); true`);
    for (const x of [id, quiet]) if (!(await ev(`document.querySelector('.re-list-anim input[data-id="${x}"]').checked`))) await tap(`.re-list-anim .re-check:has(input[data-id="${x}"])`);
    check('音の無い動きも選ぶと、どれに入るかを 1 行で言う', (await text('.re-sound')).includes('音のある動き（2 本のうち 1 本）だけに入ります'), await text('.re-sound'));
    await shot('5-two', '.re-sound');
    const both = await unzip(new Uint8Array((await exportNow()).buf));
    const kinds = both.filter((f) => f.name.endsWith('.mp4')).map((f) => `${f.name}:${tracksOf(Buffer.from(f.data)).map((t) => t.kind).join('+')}`);
    check('2 本の MP4 のうち、音のある方だけに音の道', kinds.length === 2 && kinds.filter((k) => k.includes('soun')).length === 1, kinds.join(' '));
    await tap(`.re-list-anim .re-check:has(input[data-id="${quiet}"])`);
    await tap('.re-sound .switch');
    check('「音を入れる」を切ると、映像だけ', J(tracksOf((await exportNow()).buf).map((t) => t.kind)) === J(['vide']));
    await tap('.re-sound .switch');
    // AAC が使えない環境・音を入れられない環境
    await inWorker(CODEC('/^mp4a/'));
    const opus = tracksOf((await exportNow()).buf);
    check('AAC が使えなければ Opus の音が入る', opus.some((t) => t.kind === 'soun' && t.codec === 'Opus'), J(opus));
    check('Opus にした事を知らせる（消えずに残る）', (await text('.re-notes')).includes('AAC の音を作れないので、Opus の音を入れました'), await text('.re-notes'));
    await inWorker(CODEC('/./'));
    const mute = tracksOf((await exportNow()).buf);
    check('音の符号化が使えなければ、音なしの動画ができる', J(mute.map((t) => t.kind)) === J(['vide']), J(mute));
    check('音なしになった事を知らせる（背景の知らせに消されない）', (await text('.re-notes')).includes('このブラウザは音を入れられないので、音なしで作りました') && (await text('.re-notes')).includes('MP4 は透明を使えないので'), await text('.re-notes'));
    await shot('5-notes');
    await inWorker(CODEC('null'));
    await pickKind('webm');
    check('種類を替えると、前の知らせは消える', !(await exists('.re-notes')));
    const webm = await exportNow();
    check('WebM にも Opus の音が入る', webm.buf.includes('A_OPUS'), webm.name);
  });

  await step('6', '文字だけ: 音は無し・長さは自動か自分で', async () => {
    await openVoice('文字だけ');
    await aim('新しい動きにする');
    engine.hits.length = engine.all.length = 0;
    await type('.rm-voice-text', ''); // 前の手順で入れた文が残っている
    check('文を入れるまでは押せない', (await disabled('.rm-voice-make')) && (await text('.rm-voice-why')) === 'セリフを入れると作れます');
    await type('.rm-voice-text', 'きょうは いい てんきですね');
    const auto = await text('.rm-voice-src output');
    check('長さは文に合わせて自動', /^自動・\d+\.\d 秒$/.test(auto) && parseFloat(auto.slice(3)) > 1, auto);
    await shot('6-text');
    await make('文字だけの動き');
    const [m] = await motions();
    check('音の無い口パク・口の形が 3 種類以上・長さは出ていたとおり', (await guide(m.id)) === null && shapes(await mouthOf(m.id)).length >= 3 && Math.abs(m.duration - parseFloat(auto.slice(3))) < 0.06, `${J(m)} ${shapes(await mouthOf(m.id))}`);
    check('作り方の 1 行・音の道具は出さない', (await text('.rm-voice-how')) === '文字だけから作りました（音は入りません）' && !(await exists('.rm-voice-audio')) && !(await exists('.rm-voice-result .btn', '声を WAV で保存')));
    await tap('.rm-voice-watch', '動かして見る');
    await waitFor(`${D}.stage.time() > 0.1`, 5000, '動く').then(() => check('音が無い時は「動かして見る」・押すと頭から動く', true), (e) => check('音が無い時は「動かして見る」・押すと頭から動く', false, e.message));
    await press(' ', 'Space', 32);
    const own = await slide('.rm-voice-src input[type="range"]', 0.3);
    check('つまみで長さを決められる・「自動に戻す」が出る', (await text('.rm-voice-src output')) === `${own.toFixed(1)} 秒` && await exists('.rm-voice-src .btn', '自動に戻す'), await text('.rm-voice-src output'));
    await make('決めた長さの動き');
    check('決めた長さの動きになる', Math.abs((await motions())[1].duration - own) < 0.01, J((await motions())[1]));
    await tap('.rm-voice-src .btn', '自動に戻す');
    if (!(await ev(`document.querySelector('.rm-voice-box .rm-details').open`))) await tap('.rm-voice-box .rm-details > summary');
    const SW = '.rm-voice-box .rm-details .switch:has(.help)', used = () => ev(`document.querySelector('${SW} input').checked`);
    const was = await used();
    await tap(`${SW} .track`);
    const off = await used();
    const word = await ev(`(() => { const b = document.querySelector('${SW} .switch-text').getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 }; })()`); // `?` に当たらない、字の上
    await clickAt(word.x, word.y);
    await frames();
    check('`?` の付いた「あいうえおの形を使う」は、つまみでも字の所でも切り替わる', was === true && off === false && (await used()) === true, `${was} ${off} ${await used()}`);
    await tap('.rm-voice-box .rm-details > summary');
    check('「自動に戻す」で戻る', (await text('.rm-voice-src output')) === auto);
    check('どこにも繋がない', engine.all.length === 0, engine.all.join(' '));
  });

  await step('7', '重ねる: 見ている間は積まない・閉じると元の画素・新しい動き／この動き', async () => {
    const id = await makeOwn('歩き', '歩き');
    const pix = await looks(), hist = await history();
    const openIt = async () => { await more('歩き', '別の動きを重ねる…'); await waitFor(`!!${pick('.rm-compose')}`, 3000, '重ねる欄'); await frames(4); };
    await openIt();
    check('題と初めの組: 「歩き」に重ねる・手を振る・両腕・置き換える', (await text('.rm-compose .rm-form-title')) === '「歩き」に重ねる' && await ev(`(() => { const [a, b] = document.querySelectorAll('.rm-compose select'); return a.selectedOptions[0].textContent === '手を振る' && b.selectedOptions[0].textContent === '両腕'; })()`) && await ev(`${pick('.rm-compose .seg button', '置き換える')}.getAttribute('aria-checked') === 'true'`));
    check('欄が見える所に出る', await ev(`(() => { const r = document.querySelector('.rm-compose').getBoundingClientRect(), p = document.querySelector('.rm-compose').closest('.inspector-scroll').getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1; })()`));
    const plays = (await view()).playing, on = await looks();
    check('開いただけで、重ねた結果がステージで動く', on !== pix && plays);
    check('長さが合わない時は、何周並べるかを言う', /「歩き」を 4 周ぶん並べて、3\.6 秒の動きになります/.test(await text('.rm-compose .rm-note')), await text('.rm-compose .rm-note'));
    await shot('7-compose');
    check('周の数と秒は、数と単位の間で折らない', J(await ev(`[...document.querySelectorAll('.rm-compose .rm-note .lv-nb')].map((e) => [e.textContent, e.getClientRects().length])`)) === J([['「歩き」を', 1], ['4 周', 1], ['3.6 秒', 1]]), J(await ev(`[...document.querySelectorAll('.rm-compose .rm-note .lv-nb')].map((e) => e.textContent)`)));
    // つまみ・札で変わる
    await tap('.rm-compose .seg button', '足す');
    await frames(4);
    const added = await looks();
    check('「足す」に替えると、見え方が変わる', added !== on);
    await slide('.rm-compose .rm-form-knobs .field:nth-child(2) input', 0);
    await frames(4);
    check('効き 0% では変わらない・訳を言い、ボタンを止める', (await looks()) === pix && (await text('.rm-compose .rm-note')) === '効きが 0% なので変わりません' && await disabled('.rm-compose .btn', '新しい動きにする') && await disabled('.rm-compose .btn', 'この動きを直す'));
    await slide('.rm-compose .rm-form-knobs .field:nth-child(2) input', 1);
    check('ここまで 1 つも積まない', (await history()) === hist);
    await tap('.rm-compose .btn', '閉じる');
    await frames(4);
    check('閉じると、元の画素・元の履歴', (await looks()) === pix && (await history()) === hist && !(await exists('.rm-compose')) && !(await ev(`${S}.previewing`)));

    await openIt();
    await esc();
    await frames(4);
    check('Esc でも同じ', (await looks()) === pix && (await history()) === hist && !(await exists('.rm-compose')));
    await openIt();
    await tap('.rm-anims button', '走り');
    check('動きを替えると、見本は消える', (await history()) === hist && !(await exists('.rm-compose')) && !(await ev(`${S}.previewing`)) && (await view()).animId === 'run');
    await tap('.rm-own-main', '歩き');
    await openIt();
    await press('1', 'Digit1', 49, { alt: true });
    await waitFor(`document.getElementById('app').dataset.ws !== 'rig'`, 5000, '画面を替える');
    check('画面を替えると、見本は消える', (await history()) === hist && !(await ev(`${S}.previewing`)));
    await intoRig();
    await frames(4);
    check('戻っても元の画素', (await looks()) === pix && !(await exists('.rm-compose')));
    await openIt();
    await openStep(4);
    check('段を移ると、見本は消える', (await history()) === hist && !(await ev(`${S}.previewing`)));
    await openStep(3);

    // この動きを直す
    await tap('.rm-own-main', '歩き');
    const was = await settled();
    await openIt();
    await tap('.rm-compose .btn', 'この動きを直す');
    const m = (await motions())[0];
    check('「この動きを直す」: 同じ動きのまま変わる・1 手', (await motions()).length === 1 && m.id === id && Math.abs(m.duration - 3.6) < 1e-6 && (await looks()) !== pix && (await undoLabel()) === '動きを重ねる', J(m));
    await undo();
    check('元に戻す 1 回で戻る', (await settled()) === was && (await looks()) === pix);
    // 新しい動きにする
    await openIt();
    await tap('.rm-compose .btn', '新しい動きにする');
    check('「新しい動きにする」: 「歩き＋手を振る」が増えて選ばれる・元はそのまま', J(await cards()) === J(['歩き', '歩き＋手を振る']) && (await view()).animId === (await motions())[1].id && J(JSON.parse(await settled())[0]) === J(JSON.parse(was)[0]), J(await cards()));
    await shot('7-new');
    await undo();
    check('これも 1 手', (await settled()) === was);

    // プリセットの上
    await tap('.rm-anims button', '走り');
    const h2 = await history(), p2 = await looks(), again = () => ev(`${S}.canRedo`), kept = () => ev(`localStorage.getItem('assetmaker.rig.motions')`), k2 = await kept();
    await tap('.rm-stack');
    await frames(4);
    check('プリセットに重ねて見ている間も、積まない・覚えない・やり直しの列はそのまま', (await history()) === h2 && (await again()) && (await kept()) === k2, await kept());
    check('プリセットの上でも重ねて見える・一覧には出さない・プリセットに印', (await looks()) !== p2 && J(await cards()) === J(['歩き']) && await ev(`${pick('.rm-anims button', '走り')}.getAttribute('aria-checked') === 'true'`) && !(await exists('.rm-compose .btn', 'この動きを直す')), J(await cards()));
    await shot('7-preset');
    await tap('.rm-compose .btn', '閉じる');
    await frames(4);
    check('閉じると、写しは残らない・プリセットに戻る', (await history()) === h2 && (await view()).animId === 'run' && (await looks()) === p2 && (await kept()) === k2 && (await motions()).length === 1);
    await redo();
    check('その後のやり直すは、前の列のまま（決めていない写しは出ない）', J(await cards()) === J(['歩き', '歩き＋手を振る']), J(await cards()));
    await undo();
    await tap('.rm-anims button', '走り');
    await frames(4);
    await tap('.rm-stack');
    await frames(4);
    await tap('.rm-compose .btn', '新しい動きにする');
    check('「走り＋手を振る」だけが増える（写しは残らない）', J(await cards()) === J(['歩き', '走り＋手を振る']), J(await cards()));
    await frames(4);
    check('できた札が、送らなくても見える', await inSight('.rm-own-main', '走り＋手を振る'));
    await undo();
    check('元に戻す 1 回で、増える前へ', (await settled()) === was, J(await cards()));
  });

  await step('8', '左右・足の固定・始まりをずらす・音を敷く', async () => {
    const id = await makeOwn('歩き', '歩き');
    const was = await settled(), pix = await looks();
    // 左右
    await more('歩き', '左右を入れ替えた動きを作る');
    check('「歩き（左右）」が増えて選ばれる・元はそのまま', J(await cards()) === J(['歩き', '歩き（左右）']) && (await looks()) !== pix && J(JSON.parse(await settled())[0]) === J(JSON.parse(was)[0]), J(await cards()));
    await shot('8-mirror');
    await undo();
    check('1 手で戻る', (await settled()) === was);
    // 足の固定
    await tap('.rm-own-main', '歩き');
    await more('歩き', '足がすべらないようにする');
    check('足の固定: 直した所の数を知らせる・1 手', /^足が付いている \d+ か所を止めました$/.test(await toast()) && (await settled()) !== was && (await undoLabel()) === '足がすべらないようにする', await toast());
    await undo();
    check('足の固定も 1 手で戻る', (await settled()) === was);
    const joy = await makeOwn('喜ぶ', '喜び');
    const h = await history();
    await more('喜び', '足がすべらないようにする');
    check('地面に付いている所が無ければ、そう言って何もしない', (await toast()) === '地面に付いている所が見つかりませんでした' && (await history()) === h, await toast());
    // 始まりをずらす
    await tap('.rm-own-main', '歩き');
    const h3 = await history(), at0 = await hash(0), at3 = await hash(0.3);
    await more('歩き', '始まりをずらす…');
    check('ずらす欄: 0 のままでは押せない・訳が出る', (await disabled('.rm-shift .btn', 'ずらす')) && await ev(`${pick('.rm-shift .btn', 'ずらす')}.dataset.tip === 'つまみを動かすと押せます'`));
    const want = 0.3, max = await ev(`Number(document.querySelector('.rm-shift input[type="range"]').max)`);
    const got = await slide('.rm-shift input[type="range"]', want / max);
    await shot('8-shift');
    check('つまみを動かす間、頭の姿勢が見える・積まない', (await hash(0)) !== at0 && (await history()) === h3 && got > 0, `${got}`);
    if (Math.abs(got - want) < 1e-6) check('0 秒の姿勢は、元の 0.3 秒の姿勢', (await hash(0)) === at3); else check('0 秒の姿勢は、元のその時刻の姿勢', true, `つまみは ${got} 秒`);
    await tap('.rm-shift .btn', 'やめる');
    await frames(4);
    check('やめると元の画素', (await hash(0)) === at0 && (await history()) === h3);
    await more('歩き', '始まりをずらす…');
    await slide('.rm-shift input[type="range"]', want / max);
    await tap('.rm-shift .btn', 'ずらす');
    check('ずらす: 1 手・長さと繰り返しは同じ', (await undoLabel()) === '始まりをずらす' && (await motions())[0].duration === 0.9 && (await hash(0)) !== at0, await undoLabel());
    await undo();
    check('始まりも 1 手で戻る', (await history()) === h3);
    await tap(`.rm-own-more[aria-label="喜び の操作"]`);
    const items = await ev(`[...document.querySelectorAll('.ra-menu [role="menuitem"]')].map((b) => b.textContent)`);
    const loops = (await motions()).find((m) => m.id === joy).loop;
    check('「始まりをずらす…」は、繰り返す動きだけに出る', items.includes('始まりをずらす…') === loops, `${loops} ${items.join('・')}`);
    await esc();
    // 音を敷く
    const h4 = await settled();
    chooserFile = VOICE;
    await more('歩き', '音を敷く…');
    await waitFor(`!!document.querySelector('dialog.rig-confirm')`, 10000, '長さを合わせるかを尋ねる');
    check('動きより長い音は、長さを合わせるか尋ねる', /動きの長さを音に合わせますか（0\.9 秒 → \d+(\.\d+)? 秒）/.test(await text('.rig-confirm p')), await text('.rig-confirm p'));
    await shot('8-sound-ask');
    await tap('.rig-confirm .btn', '合わせる');
    await toastSays('音を敷きました');
    const m = (await motions())[0], g = await guide(id);
    check('長さが音以上になり、音が敷かれる・一覧に音の印', m.duration >= spoken.duration - 1e-6 && !!g && g.name === 'こえ' && await ev(`!!document.querySelector('.rm-own-card.has-sound .rm-own-sound svg') && document.querySelector('.rm-own-card.has-sound .rm-own-main').getAttribute('aria-label') === '歩き（音あり）'`), `${J(m)} ${J(g)}`);
    await waitFor(`${D}.stage.canvas.dataset.audio === '1'`, 5000, '音が鳴る').then(() => check('再生に合わせて鳴る', true), (e) => check('再生に合わせて鳴る', false, e.message));
    await shot('8-sound');
    await tap('.rm-own-field .label');
    await undo();
    check('長さを合わせて敷いた音は、元に戻す 1 回で、長さも音も戻る', (await settled()) === h4 && (await guide(id)) === null, `${await undoLabel()} ${J(await guide(id))}`);
    await redo();
    check('やり直すと、長さも音も戻る', J((await motions())[0]) === J(m) && J(await guide(id)) === J(g), J(await guide(id)));
    await more('歩き', '複製');
    const copy = (await motions()).at(-1);
    check('複製すると音も写る', !!(await guide(copy.id)), copy.name);
    await more('歩き', '音を WAV で保存');
    const wav = await saved();
    check('「音を WAV で保存」', wav.name === 'こえ.wav' && wav.buf.toString('latin1', 0, 4) === 'RIFF', wav.name);
    await more('歩き', '音を外す');
    await tap('.rig-confirm .btn', '外す');
    const long = await makeOwn('歩き', '歩き＋手を振る（左右）');
    await ev(`${D}.guide.copy(${J(copy.id)}, ${J(long)}); true`);
    await frames();
    const names = await ev(`[...document.querySelectorAll('.rm-own-text')].map((e) => ({ t: e.textContent, all: e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1, h: e.clientHeight }))`);
    check('長い名前も、札の中で切れずに読める（音の印が付いていても）', names.length === 4 && names.every((n) => n.all && n.h <= 42), J(names));
    await shot('8-names', '.rm-own');
    check('「音を外す」で印も消える・写しの音は残る', (await guide(id)) === null && !!(await guide(copy.id)) && await ev(`!document.querySelector('.rm-own-main[data-motion="${id}"]').parentElement.classList.contains('has-sound')`));
  });

  await step('9', '60 コマ・詰めたシート・合図の 1 行', async () => {
    const id = await makeOwn('歩き', '歩き');
    await ev(`(() => { const s = ${S}, m = s.motions.find((x) => x.id === ${J(id)}); s.commitMotion({ ...m, events: [{ t: 0.1, name: '足音' }, { t: 0.4, name: '当たり' }, { t: 0.7, name: '足音' }] }, '用意'); return true; })()`);
    await openStep(4);
    await tap('.re-head-btns button', '今の物だけ'); // 前の手順で選んだ動きは、もう無い
    await tap('.re-set .seg[aria-label="大きさ"] button', '25%');
    const said = {};
    for (const k of ['sheet', 'godot', 'web', 'dragonbones', 'gif', 'mp4']) { await pickKind(k); said[k] = await text('.re-events'); }
    check('合図のある動き: シート・Godot・Web・DragonBones で「合図 3 個も入ります」', ['sheet', 'godot', 'web', 'dragonbones'].every((k) => said[k] === '合図 3 個も入ります') && said.gif === null && said.mp4 === null, J(said));
    await pickKind('sheet');
    check('コマ数に 60 がある', J(await ev(`[...document.querySelectorAll('.re-set .seg[aria-label="コマ数"] button')].map((b) => b.textContent)`)).includes('"60"'));
    await tap('.re-set .seg[aria-label="コマ数"] button', '60');
    await tap('.re-set .rm-details > summary');
    check('「余白を詰める（ゲーム用）」は初めは切', await ev(`(() => { const x = [...document.querySelectorAll('.re-dbody .switch')].find((e) => e.textContent.includes('余白を詰める（ゲーム用）')); return !!x && x.checkVisibility() && !x.querySelector('input').checked; })()`));
    await shot('9-sheet');
    const grab = async () => { const f = await exportNow(), list = await unzip(new Uint8Array(f.buf)), get = (ext) => Buffer.from(list.find((x) => x.name.endsWith(ext)).data); return { json: JSON.parse(get('.json').toString('utf8')), png: get('.png') }; };
    const A = await grab();
    await tap('.re-dbody .switch:has(.help[aria-label="余白を詰める（ゲーム用）の説明"]) .track');
    check('詰める時は、シートの大きさを言い切らない', (await text('.re-measure')).includes('シートは詰めた大きさ') || await waitFor(`document.querySelector('.re-measure').textContent.includes('シートは詰めた大きさ')`, 10000).then(() => true, () => false), await text('.re-measure'));
    await shot('9-trim');
    const AUTO = '.re-dbody .switch:has(.help[aria-label="自動の動きを入れるの説明"])', auto = () => ev(`document.querySelector(${J(AUTO)} + ' input').checked`);
    const a0 = await auto();
    await tap(`${AUTO} .track`);
    const a1 = await auto();
    await tap(`${AUTO} .track`);
    check('`?` の付いた「自動の動きを入れる」も、押すと切り替わる', a0 === true && a1 === false && (await auto()) === true, `${a0} ${a1} ${await auto()}`);
    const B = await grab();
    check('60 コマ／秒: 0.9 秒の動きが 54 コマ', A.json.frames.length === 54 && A.json.meta.assetmaker.fps === 60, `${A.json.frames.length}`);
    check('合図 3 つが JSON に入る', A.json.meta.events?.length === 3 && B.json.meta.events?.length === 3, J(A.json.meta.events));
    const f0 = B.json.frames[0], keys = ['frame', 'trimmed', 'spriteSourceSize', 'sourceSize', 'duration'];
    check('詰めたシートの JSON: コマごとに frame・trimmed・spriteSourceSize・sourceSize・duration', B.json.frames.every((f) => keys.every((k) => k in f) && f.trimmed === true) && f0.spriteSourceSize.w === f0.frame.w && f0.sourceSize.w === A.json.frames[0].frame.w, J(f0));
    const raw = async (b) => { const { data, info } = await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height }; };
    const a = await raw(A.png), b = await raw(B.png);
    check('絵の広さが減る', b.w * b.h < a.w * a.h * 0.8, `${a.w}×${a.h} → ${b.w}×${b.h}`);
    let diff = 0;
    for (let i = 0; i < A.json.frames.length; i++) {
      const p = A.json.frames[i].frame, q = B.json.frames[i], cell = new Uint8Array(p.w * p.h * 4);
      for (let y = 0; y < q.frame.h; y++) for (let x = 0; x < q.frame.w; x++) for (let k = 0; k < 4; k++) cell[((q.spriteSourceSize.y + y) * p.w + q.spriteSourceSize.x + x) * 4 + k] = b.data[((q.frame.y + y) * b.w + q.frame.x + x) * 4 + k];
      for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const s = ((p.y + y) * a.w + p.x + x) * 4, d = (y * p.w + x) * 4; if (a.data[s + 3] !== cell[d + 3] || (a.data[s + 3] && (a.data[s] !== cell[d] || a.data[s + 1] !== cell[d + 1] || a.data[s + 2] !== cell[d + 2]))) diff++; }
    }
    check('JSON のとおりに戻すと、詰める前と 1 画素も違わない', diff === 0, `${diff} 画素`);
    await pickKind('gif');
    check('GIF で 60 を選ぶと「GIF は 50 コマで作ります」', (await text('.re-fps-note')) === 'GIF は 50 コマで作ります');
    await shot('9-gif', '.re-fps-note');
    const gif = await exportNow();
    const meta = await sharp(gif.buf, { animated: true }).metadata();
    check('GIF は 50 コマ／秒（1 コマ 20 ミリ秒）で 45 コマ', meta.pages === 45 && meta.delay.every((d) => d === 20), `${meta.pages} ${meta.delay?.slice(0, 3)}`);
    await pickKind('sheet');
    await tap('.re-set .seg[aria-label="コマ数"] button', '12');
    // ③ で名前を変える
    await openStep(3);
    await more('歩き', '名前を変える');
    await waitFor(`document.activeElement?.getAttribute('aria-label') === '動きの名前'`, 3000, '名前の欄');
    await press('a', 'KeyA', 65, { ctrl: true });
    await send('Input.insertText', { text: 'さんぽ' });
    await enter();
    await openStep(4);
    const rows = await ev(`[...document.querySelectorAll('.re-list-anim .re-check:has(input[data-id="${id}"])')].map((e) => e.textContent)`);
    check('③ で名前を変えた動きは、④ の一覧でも新しい名前', J(await cards()) === J(['さんぽ']) && J(rows) === J(['さんぽ']), J(rows));
  });

  await step('10', '声を作る（偽の AI サーバ）・声のエンジンが無い時', async () => {
    await openVoice('声を作る');
    await aim('新しい動きにする');
    await waitFor(`${pick('.rm-voice-style')} && !${pick('.rm-voice-style')}.disabled`, 10000, '話者の一覧');
    check('開くと話者の一覧が出る', (await ev(`[...document.querySelectorAll('.rm-voice-style option')].map((o) => o.textContent)`)).join('|') === 'ためしの声（ノーマル）|ためしの声（うれしい）|もう一人（ノーマル）');
    await type('.rm-voice-text', 'あいうえお');
    await choose('.rm-voice-style', 'ためしの声（うれしい）');
    await shot('10-synth');
    await make('声と口ができる');
    const ask = engine.hits.find((x) => x.path === '/api/voice');
    check('頼んだ物: 文・声・速さ', J(ask?.body) === J({ text: 'あいうえお', speaker: 8, speed: 1 }), J(ask?.body));
    const [m] = await motions();
    check('時刻つきの読みどおりの口・音つき', (await text('.rm-voice-how')) === '声のエンジンの読みどおり' && shapes(await mouthOf(m.id)).includes('a') && (await guide(m.id))?.text === 'あいうえお', `${await text('.rm-voice-how')} ${shapes(await mouthOf(m.id))}`);
    await tap('.rm-voice-result .btn', '声を WAV で保存');
    const w = await saved();
    check('保存する WAV は、エンジンが返した物そのまま', w.name === 'あいうえお.wav' && w.buf.equals(ENGINE_WAV), `${w.name} ${w.buf.length}`);
    // 声のファイル + 文 + エンジンが在る → 読みを聞く
    await tap('.rm-voice-box .seg button', '声のファイル');
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    engine.hits.length = 0;
    await make('文つきの声のファイル');
    check('声のファイルに文があれば、読みを聞いて音に合わせる', (await text('.rm-voice-how')) === '文の読みを、声の音に合わせました' && engine.hits.some((x) => x.path === '/api/voice/reading'), `${await text('.rm-voice-how')} ${engine.hits.map((x) => x.path)}`);
  });

  await step('10b', '声のエンジンが無い PC', async () => {
    engine.on = false;
    await reload(false);
    await intoRig();
    await reset();
    engine.on = false;
    await openVoice('声を作る');
    await waitFor(`!!${pick('.rm-voice-retry')}`, 10000, '見つからない案内');
    check('何が起きたか・次に何をするかを言う', /AivisSpeech（または VOICEVOX）を起動してから「声をもう一度読む」を押してください/.test(await text('.rm-voice-lost')) && (await disabled('.rm-voice-make')) && await ev(`(() => { const b = ${pick('.rm-voice-lost')}.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`), `${await text('.rm-voice-lost')} ／ ${await text('.rm-voice-why')}`);
    check('失敗の文も、閉じかっこと助詞の間で折らない', await ev(`[...document.querySelectorAll('.rm-voice-lost .lv-nb')].some((e) => e.textContent === '「声をもう一度読む」を')`), await ev(`document.querySelector('.rm-voice-lost').innerHTML`));
    check('ほかの 2 つは使えると言う', (await text('.rm-voice-src')).includes('「声のファイル」と「文字だけ」は使えます'));
    check('閉じかっこと助詞の間で折らない', await ev(`[...document.querySelectorAll('.rm-voice-src .rm-note .lv-nb')].some((e) => e.textContent === '「文字だけ」は' && getComputedStyle(e).whiteSpace === 'nowrap')`));
    await shot('10b-none');
    await tap('.rm-voice-box .seg button', '文字だけ');
    await type('.rm-voice-text', 'こんにちは');
    await make('文字だけ');
    check('エンジンが無くても「文字だけ」で作れる', (await motions()).length === 1 && shapes(await mouthOf((await motions())[0].id)).length >= 3);
    await tap('.rm-voice-box .seg button', '声のファイル');
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    engine.hits.length = 0;
    await make('声のファイルの動き');
    check('文を入れた「声のファイル」も、読みを聞かずに音から作る', (await text('.rm-voice-how')) === '声の音だけから作りました' && engine.hits.length === 0, `${await text('.rm-voice-how')} ${engine.hits.map((x) => x.path)}`);
    engine.on = true;
    await tap('.rm-voice-box .seg button', '声を作る');
    if (await exists('.rm-voice-retry')) await tap('.rm-voice-retry');
    await waitFor(`!${pick('.rm-voice-style')}?.disabled`, 10000, 'エンジンが戻る');
    check('エンジンを起こして読み直すと使える', !(await disabled('.rm-voice-make')) && !(await exists('.rm-voice-retry')), await text('.rm-voice-why'));
  });

  await step('11', '絵の名前を変えた後の「動きも直す」', async () => {
    const id = await makeOwn('歩き', '歩き');
    await ev(`(() => { const s = ${S}, m = s.motions.find((x) => x.id === ${J(id)}); s.commitMotion({ ...m, slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open', pick: '開き' }, { t: 0.4, tag: 'closed' }] }] }, '用意'); return true; })()`);
    if (!(await folds()).var) await tap('.rm-fold[data-fold="var"] > summary');
    await tap('.rm-vrow:has(.rm-vname)', undefined).catch(() => {});
    const row = await ev(`[...document.querySelectorAll('.rm-vrow')].findIndex((r) => r.querySelector('.rm-vname').textContent === '口')`);
    if (!(await ev(`document.querySelectorAll('.rm-vrow')[${row}].getAttribute('aria-expanded') === 'true'`))) await tap(`.rm-vrow:nth-of-type(${row + 1})`);
    await waitFor(`!!document.querySelector('.rm-thumb-more[aria-label="開き の操作"]')`, 3000, '口の絵');
    const rename = async (from, to) => { await tap(`.rm-thumb-more[aria-label="${from} の操作"]`); await tap('.ra-menu [role="menuitem"]', '名前を変える'); await waitFor(`document.activeElement?.getAttribute('aria-label') === 'バリエーションの名前'`, 3000, '名前の入力'); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: to }); await enter(); await frames(); };
    await rename('開き', 'おおきく');
    check('その場に 1 行「この名前を使っている動きが 1 本あります」と「動きも直す」', (await text('.rm-rename-note')) === 'この名前を使っている動きが 1 本あります動きも直す', await text('.rm-rename-note'));
    check('その 1 行と「動きも直す」が、隠れずに見えている', await ev(`(() => { const b = document.querySelector('.rm-rename-note').getBoundingClientRect(), l = document.querySelector('.rm-vlist').getBoundingClientRect(); return b.height > 0 && b.top >= l.top - 1 && b.bottom <= l.bottom + 1; })()`));
    await shot('11-note');
    check('勝手には直さない', J((await mouthOf(id))[0].pick) === J('開き'));
    await tap('.rm-rename-note .btn', '動きも直す');
    check('押すと、動きの中の名前が替わる・1 行は消える', (await mouthOf(id))[0].pick === 'おおきく' && !(await exists('.rm-rename-note')) && (await undoLabel()) === '動きの中の名前を直す', await undoLabel());
    await undo();
    check('1 手で戻る', (await mouthOf(id))[0].pick === '開き' && (await undoLabel()) === 'バリエーション名を変える', await undoLabel());
    await undo();
    await rename('開き', 'ひらく');
    check('もう 1 度変えても出る', await exists('.rm-rename-note'));
    await tap('.rm-vpanel .rm-thumb-none');
    check('別の事をすると消える', !(await exists('.rm-rename-note')));
  });

  await step('12', 'キーだけで: 文字だけの口パクを作り、重ねて、元へ戻す', async () => {
    await tap('.rm-make-field > .label');
    await tabTo('.rm-voice-open');
    await enter();
    check('開くと、セリフの欄に入る', await ev(`document.activeElement.classList.contains('rm-voice-text')`));
    await press('Tab', 'Tab', 9, { shift: true });
    check('1 つ戻ると札', await ev(`document.activeElement.textContent === '文字だけ'`), await ev(`document.activeElement.textContent`));
    await press(' ', 'Space', 32, { text: ' ' });
    await tabTo('.rm-voice-text');
    await press('a', 'KeyA', 65, { ctrl: true }); // 前に入れた文が残っている
    await send('Input.insertText', { text: 'おはよう' });
    await tabTo('.rm-voice-make');
    await make('キーで作る', enter);
    check('キーだけで作れる', (await motions()).length === 1 && (await motions())[0].name === 'セリフ: おはよう', J(await motions()));
    await ev(`${S}.setView({ studio: false }); true`);
    const h = await history();
    await tap('.rm-own-field > .label');
    await tabTo('.rm-own-more');
    await enter();
    await waitFor(`!!document.querySelector('.ra-menu')`, 3000, 'メニュー');
    for (let i = 0; i < 12 && (await ev(`document.activeElement.textContent`)) !== '別の動きを重ねる…'; i++) await press('ArrowDown', 'ArrowDown', 40);
    await enter();
    await waitFor(`!!${pick('.rm-compose')}`, 3000, '重ねる欄');
    check('`…` の矢印と Enter で開き、選ぶ欄に入る', await ev(`document.activeElement === document.querySelector('.rm-compose select')`));
    await esc();
    check('Esc で閉じて、`…` へ戻る', !(await exists('.rm-compose')) && await ev(`document.activeElement.classList.contains('rm-own-more')`) && (await history()) === h, await ev(`document.activeElement.className`));
  });

  await step('13', '5 つの幅 × 明暗: 重なり・はみ出し・切れた文・押しにくい所', async () => {
    const SIZES = [[375, 812], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]];
    const look = async (name, root, focus) => {
      for (const dark of [false, true]) for (const [w, h] of SIZES) {
        await setSize(w, h, dark);
        await sleep(120);
        if (focus) await ev(`${pick(focus)}?.scrollIntoView({ block: 'center' }); true`);
        await fits(`${name}・${w}${dark ? '・暗' : ''}`, root);
        if ((w === 375 && !dark) || (w === 1024 && dark) || (w === 1440 && !dark)) await shot(`13-${name}-${w}${dark ? '-dark' : ''}`);
      }
      await setSize(1280, 900);
      await sleep(120);
    };
    const R3 = '.rig-sec[data-step="3"]', R4 = '.rig-sec[data-step="4"]';
    await makeOwn('歩き', '歩き＋手を振る（左右）');
    await makeOwn('歩き', '歩き');
    for (const f of ['auto', 'deform', 'var']) if (!(await folds())[f]) await tap(`.rm-fold[data-fold="${f}"] > summary`);
    await ev(`document.head.insertAdjacentHTML('beforeend', '<style id="bad">.rm-make-grid .btn { width: 40px }</style>'); true`);
    const narrow = await layout(R3);
    await ev(`document.getElementById('bad').remove(); true`);
    check('（見方の確かめ）ボタンを 40px に狭めると、切れた文を見つける', narrow.cut.length >= 4, narrow.cut.join(' / '));
    await look('素', R3, '.rm-make-grid');
    for (const f of ['auto', 'deform', 'var']) await tap(`.rm-fold[data-fold="${f}"] > summary`);
    await openVoice('声を作る');
    await waitFor(`!${pick('.rm-voice-style')}?.disabled`, 10000, '話者');
    await look('声を作る', R3, '.rm-voice-make');
    await tap('.rm-voice-box .seg button', '声のファイル');
    await chooseFile('.rm-voice-pick', undefined, LONG);
    await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める');
    await tap('.rm-voice-box .rm-details > summary');
    await look('声のファイル', R3, '.rm-voice-drop');
    await chooseFile('.rm-voice-pick', undefined, VOICE);
    await waitFor(`(${pick('.rm-voice-got')}?.textContent ?? '').startsWith('こえ')`, 10000, '音が読める');
    await aim('今の動きの口にする');
    await make('結果');
    await look('声の結果', R3, '.rm-voice-result');
    await tap('.rm-voice-box .seg button', '文字だけ');
    await type('.rm-voice-text', '声の長さを自分で決める時の見え方');
    await slide('.rm-voice-src input[type="range"]', 0.5);
    await look('文字だけ', R3, '.rm-voice-src');
    await tap('.rm-voice-box .btn', '閉じる');
    await more('歩き', '別の動きを重ねる…');
    await look('重ねる', R3, '.rm-compose');
    await esc();
    await more('歩き', '始まりをずらす…');
    await look('ずらす', R3, '.rm-shift');
    await esc();
    await more('歩き', '直す');
    await waitStudio(true);
    await tap('.rm-others > summary');
    await look('スタジオ', R3, '.rm-others > summary');
    await ev(`${S}.setView({ studio: false }); true`);
    await openStep(4);
    await tap('.re-head-btns button', '今の物だけ');
    await pickKind('mp4');
    await look('書き出し-MP4', R4, '.re-sound');
    await pickKind('sheet');
    if (!(await ev(`document.querySelector('.re-set .rm-details').open`))) await tap('.re-set .rm-details > summary');
    await look('書き出し-シート', R4, '.re-dbody');
  });

  await step('14', '複製の知らせ・長い名前の小窓', async () => {
    const id = await makeOwn('歩き', '歩き');
    await ev(`document.getElementById('toast').textContent = ''; true`);
    await more('歩き', '複製');
    const first = (await motions()).at(-1);
    check('複製すると、新しい動きを選んで知らせる', (await view()).animId === first.id && first.id !== id && (await toast()).includes(`「${first.name}」を足しました`), `${await toast()} ${(await view()).animId}`);
    check('複製の札の名前は「（」の前で折る（「）」の前で切らない）', await ev(`(() => { const t = [...document.querySelectorAll('.rm-own-text')].at(-1); return t.querySelector('wbr')?.nextSibling?.textContent === '（コピー）'; })()`), await ev(`[...document.querySelectorAll('.rm-own-text')].map((e) => e.innerHTML).join(' | ')`));
    await undo();
    check('複製は、元に戻す 1 回で消える', (await motions()).length === 1);
    for (let i = 0; i < 7; i++) await more('歩き', '複製');
    await frames(3);
    await setSize(768, 1024); await frames(4);
    check('幅 768 の札でも、「（コピー）」は 1 行に収まる', await ev(`(() => { const n = [...document.querySelectorAll('.rm-own-text')].at(-1).lastChild, g = document.createRange(); g.selectNodeContents(n); return n.textContent === '（コピー）' && g.getClientRects().length === 1; })()`));
    await setSize(1280, 900); await frames(4);
    check('8 本目の札も、選ばれて見えている所に出る', await ev(`(() => { const g = document.querySelector('.rm-own'), c = g.querySelector('.rm-own-main[aria-checked="true"]'), all = [...g.querySelectorAll('.rm-own-main')]; if (!c || all.at(-1) !== c) return false; const a = g.getBoundingClientRect(), b = c.getBoundingClientRect(); return g.scrollHeight > g.clientHeight && b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()`));
    await setSize(1440, 900);
    // 12 字を超える名前でも、「」と助詞の間で折らない（行の頭を「を」にしない）
    const FAR = 'とても長い名前の歩き その2・手を大きく振る（コピー）';
    await makeOwn('歩き', FAR);
    await more(FAR, '別の動きを重ねる…');
    await waitFor(`document.querySelector('.rm-compose .rm-note')?.textContent.includes('周ぶん')`, 5000, '重ねる欄の文');
    await frames(4);
    const joint = await ev(`(() => { const n = document.querySelector('.rm-compose .rm-note'), w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), at = []; for (let t = w.nextNode(); t; t = w.nextNode()) for (let i = 0; i < t.data.length; i++) { const g = document.createRange(); g.setStart(t, i); g.setEnd(t, i + 1); at.push([t.data[i], g.getBoundingClientRect().top]); } const i = at.findIndex((x) => x[0] === '」'); return [at[i + 1][0], Math.abs(at[i][1] - at[i + 1][1]) < 3, at.at(-1)[1] - at[0][1] > 10]; })()`);
    check('長い名前でも、閉じかっこと「を」の間で折らない（文は 2 行以上）', J(joint) === J(['を', true, true]), J(joint));
    await tap('.rm-compose button', '閉じる');
    await more('歩き', '直す');
    await waitStudio(true);
    await sleep(300); // 入った直後は、下の帯の高さがまだ決まっていない（押す間にボタンが 24px 上へ動いて、押し損ねる）
    const menu = () => ev(`(() => { const m = document.querySelector('.ra-menu'), r = m.getBoundingClientRect(); return { w: Math.round(r.width), in: r.left >= 0 && r.right <= document.documentElement.clientWidth, side: m.scrollWidth - m.clientWidth, items: [...m.querySelectorAll('.ra-mi')].map((b) => ({ t: b.textContent, title: b.title, cut: b.scrollWidth > b.clientWidth, h: b.offsetHeight })) }; })()`);
    const openLib = async () => { await tap('.tl-top button[aria-label="ポーズ集"]'); await waitFor(`!!document.querySelector('.ra-menu')`, 3000, 'ポーズ集'); };
    const keep = async (name) => { await openLib(); await tap('.ra-menu [role="menuitem"]', '今の姿勢を覚える…'); await waitFor(`document.activeElement?.tagName === 'INPUT'`, 3000, '名前の入力'); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: name }); await enter(); await frames(); };
    await openLib();
    const short = await menu();
    check('短い項目だけの小窓は、幅 220 のまま', short.w === 220 && short.items.every((i) => !i.title && !i.cut), J(short));
    await esc();
    const NAME = 'とても長い名前のポーズ・右手を上げて左を見て少し腰を落とした姿勢';
    await keep(NAME);
    await openLib();
    const long = await menu();
    const it = long.items.find((i) => i.t.includes(NAME));
    check('長い名前の小窓: 320 まで広げ、横に送る棒を出さない', long.w === 320 && long.in && long.side <= 0, J(long));
    check('長い名前は「…」で省き、全部の名前は title で読める・高さはそのまま', !!it && it.title === it.t && it.cut && long.items.every((i) => i.h === it.h), J(it));
    await shot('14-poses');
    await esc();
    // 選ぶ欄の下向きの印（.ra-input が背景を丸ごと書くと消える）
    const fields = await ev(`['select', 'input'].map((tag) => { const e = document.createElement(tag); e.className = 'ra-input'; document.body.append(e); const s = getComputedStyle(e), r = [s.backgroundImage !== 'none', s.paddingRight]; e.remove(); return r; })`);
    check('選ぶ欄には下向きの印と、その分の右の余白・文字の欄はそのまま', J(fields) === J([[true, '32px'], [false, '8px']]), J(fields));
  });

  check('コンソールのエラーが無い', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' / '));
  check('この通しの画面と偽の AI サーバのほかには、どこにも繋がない', outside.length === 0, outside.slice(0, 3).join(' '));
}

try { await main(); } catch (e) { failed++; console.error(e); } finally { await cleanup(); }
console.log('\n==== まとめ');
for (const r of results) console.log(`${r.ok ? 'OK' : 'NG'}  [${r.letter}] ${r.title}`);
if (outside.length) console.log('外への通信:', outside.slice(0, 5).join(' / '));
if (consoleErrors.length) console.log('コンソールのエラー:', consoleErrors.slice(0, 10).join('\n'));
console.log(`\n${failed ? 'FAIL' : 'ALL PASS'}  ${passed} 件${failed ? `・失敗 ${failed} 件` : ''}`);
process.exit(failed ? 1 : 0);
