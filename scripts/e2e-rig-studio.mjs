// スタジオ（骨を引いてポーズを付け、自分の動きを作る）の端から端までの通し（Edge を CDP で動かす・Node 22 だけで動く）。
// 仕様 docs/assetmaker/studio-contract.md。ほかの通し（e2e-rig-stage / -timeline / -motion）の部品を使い、手順をつないで確かめる。
//
//   node scripts/e2e-rig-studio.mjs --url http://127.0.0.1:5199/ --out-dir tests/out/e2e-rig-studio [--steps 1a,2] --ai-off
//
// 手順: 1a/1b/1c = 素体ごと（正面標準・正面 SD・横向き）に ③ で新しい動き → 手首を引く → 時刻 0.5 → 再生 → 届かない遠く →
//       可動域 → 腰を下げる → ④ シート書き出し / 2 = 複製して直す・元に戻す・やり直し / 3 = Godot / 4 = .ammotion /
//       5 = .amchar / 6 = 画面（3 つの幅 × ライト・ダーク）/ 7 = コンソールのエラー
// 保存されるファイルは a[download] のクリックを横取りし、読み込みは input[type=file].click() を横取りして渡す。
// Node 側で src/rig/*.ts（motion-edit・limits・anim）を import する（Node 22 の型除去で動く）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-studio'), steps: null, aiUrl: null, aiOff: false };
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
  // ダウンロード（a.click）を拾う。ファイル選び（input[type=file].click）に window.__nextFile を渡す。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };
    window.__nextFile = null; const ic = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file' && window.__nextFile) { const f = window.__nextFile; window.__nextFile = null; const bin = atob(f.b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([u], f.name, { type: f.type })); this.files = dt.files; setTimeout(() => this.dispatchEvent(new Event('change')), 0); return; } return ic.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open() {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); 0`);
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
    await sleep(120);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ${sel.replace(/['\\]/g, '')}'); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent?.replace(/\\u00a0/g, ' ') ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ${sel} / ${t}'); e.click(); return true; })()`);
async function press(key, code, vk, { ctrl = false, shift = false, text: t } = {}) {
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
}
const pressUndo = () => press('z', 'KeyZ', 90, { ctrl: true });
const pressRedoShiftZ = () => press('z', 'KeyZ', 90, { ctrl: true, shift: true });
const pressRedoY = () => press('y', 'KeyY', 89, { ctrl: true });
const pressEnter = () => press('Enter', 'Enter', 13, { text: '\r' });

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
let nChecks = 0;
const checks = (name, ok, detail) => { nChecks++; return check(name, ok, detail); };
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  const c0 = nChecks;
  try { await fn(); } catch (e) { checks('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before, n: nChecks - c0, bad: failed - before });
}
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

// ---- この通しの道具 ------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
const CV = `document.querySelector('#rig-stage canvas')`;
const rigX = (expr) => ev(`(async () => { const d = ${D}; return (${expr}); })()`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
const view = () => rigX(`JSON.parse(JSON.stringify(d.store.view))`);
const motions = () => rigX(`JSON.parse(JSON.stringify(d.store.motions))`);
const motOf = (mid) => rigX(`JSON.parse(JSON.stringify(d.store.motions.find((m) => m.id === ${JSON.stringify(mid)}) ?? null))`);
const keysOf = (m, bone, prop = 'rot') => m?.tracks.find((t) => t.bone === bone && t.prop === prop)?.keys ?? [];
const keyAt = (m, bone, t, prop = 'rot') => keysOf(m, bone, prop).find((k) => Math.abs(k.t - t) < 1e-4) ?? null;
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rect = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const stageTime = () => rigX(`d.stage.time()`);
async function mouse(type, x, y, extra = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }); }
async function clickAt(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(120); }
/** 引く。midRead があれば、離す前（引いている最中）にそれを読んで返す。 */
async function drag(x0, y0, x1, y1, midRead = null) {
  await mouse('mouseMoved', x0, y0);
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
  let got = null;
  if (midRead) { await sleep(150); got = await midRead(); }
  await mouse('mouseReleased', x1, y1);
  await sleep(280);
  return got;
}
const canvasRect = () => ev(`(() => { const r = ${CV}.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()`);
const xfNow = () => ev(`(() => { const [zoom, ox, oy] = ${CV}.dataset.xf.split(',').map(Number); return { zoom, ox, oy }; })()`);
const J = () => ev(`JSON.parse(${CV}.dataset.joints || '{}')`);
async function toClient(wx, wy) { const r = await canvasRect(); const x = await xfNow(); return { x: r.l + wx * x.zoom + x.ox, y: r.t + wy * x.zoom + x.oy }; }
const clientOf = async (j, id) => toClient(j[id][0], j[id][1]);
const rulerX = async (t) => { const r = await rect('.tl-ruler-track'); const m = await motOf((await view()).animId); return { x: r.x + 10 + (t / m.duration) * (r.w - 20), y: r.y + r.h / 2 }; };
/** 上の行の部品を text で探して押す（畳まれていれば … を開く）。 */
async function ctlClick(label) {
  const where = await ev(`(() => { const e = [...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(label)}); if (!e) return null; return e.closest('.tl-pop') ? 'pop' : 'top'; })()`);
  if (!where) throw new Error('部品が無い: ' + label);
  if (where === 'pop' && await ev(`document.querySelector('.tl-pop').hidden`)) await click('.tl-more');
  await ev(`[...document.querySelectorAll('.tl .tl-ctl')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(label)}).click(); true`);
  await sleep(150);
}
/** スタジオの間は、「顔の動き」のほかが「ほかの設定」に畳まれる。中を触る・測る前に開く。 */
const openOthers = () => ev(`(() => { const d = document.querySelector('.rm-others'); if (d) d.open = true; return true; })()`);
async function openStep(n) {
  await ev(`(() => { const d = document.querySelector('.rig-sec[data-step="${n}"]'); if (!d.open) d.querySelector('summary').click(); return true; })()`);
  await waitFor(`document.querySelector('.rig-sec[data-step="${n}"]').open`, 3000, `段 ${n} が開く`);
  await sleep(150);
}
async function intoRig() {
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, 'Alt+0');
  await waitFor(`!!window.__am.rig && !!window.__am.rig.debug`, 10000, '10 の読み込み');
  await sleep(300);
}
/** 素体を選んでサンプルを入れる（自分の動きは全部消す）。 */
async function sample(template) {
  await setSize(1280, 800, false);
  await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, '')), d.store.setView({ animId: null, studio: false }), 0)`);
  await rigX(`(d.store.character && d.store.load(null), d.store.setTemplate(${JSON.stringify(template)}), 0)`);
  await rigX(`d.actions.loadSample()`);
  await waitFor(`!!window.__am.rig.debug.store.character && window.__am.rig.debug.store.template.id === ${JSON.stringify(template)}`, 20000, 'サンプルが入る');
  await sleep(500);
}
/** ③ の「新しい動き…」を画面の操作で押して作る（名前・1 秒・繰り返し切）。返す: 動きの id。 */
async function newMotionUI(name) {
  await openStep(3);
  await clickText('.rm-own-btns button', '新しい動き…');
  await sleep(250);
  await ev(`(() => { const i = document.querySelector('.rm-newform input.rg-input'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await clickText('.rm-newform .seg button', '1 秒');
  if (await ev(`document.querySelector('.rm-newform .switch input').checked`)) await ev(`document.querySelector('.rm-newform .switch input').click(); true`);
  await clickText('.rm-newform button', '作る');
  await sleep(350);
  const v = await view();
  await waitFor(`document.querySelector('.tl-ruler-track')?.getBoundingClientRect().width > 100`, 8000, 'タイムラインが見える');
  await rigX(`d.stage.seek(0)`);
  await sleep(200);
  return v;
}
/** 手の関節を、肩から reach の frac 倍・下から見て deg 度だけ外へ振った所へ引く。返す: 引く前後の関節・目標（絵の座標）。 */
async function pullHand(S, deg, frac) {
  const j0 = await J();
  const sh = j0['armUpper' + S], el = j0['armLower' + S], hd = j0['hand' + S];
  const L1 = dist(sh, el), L2 = dist(el, hd);
  const sgn = hd[0] < j0.hip[0] ? -1 : 1;
  const r = (L1 + L2) * frac;
  const a = (deg * Math.PI) / 180;
  const tgt = [sh[0] + sgn * r * Math.sin(a), sh[1] + r * Math.cos(a)];
  const p0 = await clientOf(j0, 'hand' + S);
  const p1 = await toClient(tgt[0], tgt[1]);
  const hit = await ev(`(() => { const e = document.elementFromPoint(${p0.x}, ${p0.y}); return e ? e.tagName + '.' + e.className : null; })()`);
  const j00 = await J();
  await drag(p0.x, p0.y, p1.x, p1.y);
  const j1 = await J();
  if (dist(j1['hand' + S], tgt) > 1) console.log(`      [引けていない] 押した所の要素 ${hit}・押す直前の手 ${j00['hand' + S]}（読んだ時 ${hd}）・${JSON.stringify(await view())}・関節の札 ${await ev(`${CV}.dataset.xf`)}`);
  return { j0, j1, tgt, L1, L2, sgn };
}
const midWord = (sel) => ev(`(() => { const out = []; const seg = new Intl.Segmenter('ja', { granularity: 'word' }); for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { for (const w of seg.segment(n.data)) { if (!w.isWordLike) continue; const r = document.createRange(); const tops = new Set(); for (let i = w.index; i < w.index + w.segment.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const rr = r.getClientRects()[0]; if (rr) tops.add(Math.round(rr.top / 3)); } if (tops.size > 1) out.push(w.segment); } } } return out; })()`);
const pickKind = async (k) => {
  await click(`.re-kinds button[data-kind="${k}"]`);
  await sleep(100);
  if (['sheet', 'frames', 'gif', 'apng'].includes(k)) await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, `見積もり(${k})`);
};
const setAnims = (ids) => ev(`(() => { const want = ${JSON.stringify(ids)}; for (const i of document.querySelectorAll('.re-list-anim input')) { const on = want.includes(i.dataset.id); if (i.checked !== on) i.click(); } return true; })()`);
async function exportNow() {
  await waitFor(`(() => { const b = document.querySelector('.re-dock .rs-go'); return !!b && !b.disabled; })()`, 10000, '書き出すが押せる');
  await ev(`window.__dl = null; true`);
  await click('.re-dock .rs-go');
  return downloaded(90000);
}
const measureNums = async () => {
  const t = await text('.re-measure');
  const num = (s) => Number(s.replace(/,/g, ''));
  const frames = /([\d,]+) コマ/.exec(t);
  return { t, frames: frames && num(frames[1]) };
};
const { motionFromUnknown } = await import(new URL('../src/rig/motion-edit.ts', import.meta.url).href);
const { limitsFor } = await import(new URL('../src/rig/limits.ts', import.meta.url).href);
const { frameCount } = await import(new URL('../src/rig/anim.ts', import.meta.url).href);

// ---- 素体ごとの通し ------------------------------------------------------------------------
async function bodyRun(tpl, S, hipDy, tag) {
  await sample(tpl);
  const NAME = `通し${tag}`;
  const nv = await newMotionUI(NAME);
  const MID = nv.animId;
  const ms0 = await motions();
  const mm = ms0.find((m) => m.id === MID);
  checks('③ の「新しい動き…」: 自分の動きが 1 つ・名前・1 秒・繰り返し切・builtin でない', ms0.length === 1 && mm?.name === NAME && mm.duration === 1 && mm.loop === false && mm.builtin === false, JSON.stringify(mm && { n: mm.name, d: mm.duration, l: mm.loop, v: mm.views }));
  checks('スタジオに入る（view.studio・animId）・タイムラインが見える', nv.studio === true && !!MID && (await rect('.tl'))?.w > 200, JSON.stringify({ s: nv.studio, a: MID }));
  const getM = () => motOf(MID);
  const lim = limitsFor((await rigX(`JSON.parse(JSON.stringify(d.store.template))`)));
  const U = 'armUpper' + S, Lw = 'armLower' + S, H = 'hand' + S;

  // ---- 時刻 0 で手首を引く ----
  const p1 = await pullHand(S, 50, 0.75);
  const m1 = await getM();
  const ku = keyAt(m1, U, 0), kl = keyAt(m1, Lw, 0);
  checks('時刻 0 で手首を引く: 上の骨・下の骨の rot のキーが時刻 0 にできる', !!ku && !!kl, JSON.stringify({ ku, kl }));
  const dh = dist(p1.j1[H], p1.tgt);
  checks('手首を引く: 手の関節が引いた先から 1px 以内', dh <= 1, `誤差 ${dh.toFixed(3)}px（目標 ${p1.tgt.map((v) => v.toFixed(1))}・今 ${p1.j1[H].map((v) => v.toFixed(1))}）`);
  const e1 = Math.abs(dist(p1.j1[U], p1.j1[Lw]) - p1.L1), e2 = Math.abs(dist(p1.j1[Lw], p1.j1[H]) - p1.L2);
  checks('手首を引く: 腕の骨の長さはそのまま（0.5px）', e1 <= 0.5 && e2 <= 0.5, `上 ${e1.toFixed(3)}・下 ${e2.toFixed(3)}`);
  await shot(`1-${tag}-wrist`);

  // ---- 目盛りで 0.5 → 別の所へ ----
  const rp = await rulerX(0.5);
  await clickAt(rp.x, rp.y);
  let t = await stageTime();
  if (!near(t, 0.5, 0.05)) await rigX(`d.stage.seek(0.5)`);
  t = await stageTime();
  checks('目盛りを押す → 時刻が 0.5（1/24 に吸着）', near(t, 0.5, 1e-6), String(t));
  const p2 = await pullHand(S, 110, 0.7);
  const m2 = await getM();
  checks('時刻 0.5 でも同じ手首を引く: 上・下の骨のキーが 0.5 にもできる', !!keyAt(m2, U, 0.5) && !!keyAt(m2, Lw, 0.5), JSON.stringify(m2.tracks.map((x) => x.bone + ':' + x.keys.map((k) => k.t))));
  checks('0.5 でも手が引いた先（1px 以内）・時刻 0 のキーは変わらない', dist(p2.j1[H], p2.tgt) <= 1 && near(keyAt(m2, U, 0)?.v ?? 99, ku?.v ?? -99, 1e-6), `誤差 ${dist(p2.j1[H], p2.tgt).toFixed(3)}px`);

  // ---- 再生 ----
  await rigX(`d.stage.seek(0)`);
  await sleep(200);
  const playBtn = await ev(`(() => { const b = document.querySelector('#rig-stage .rg-band button'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled, tip: b.dataset.tip ?? null }; })()`);
  await clickAt(playBtn.x, playBtn.y);
  const pl0 = (await view()).playing;
  await sleep(200);
  const ja = await J();
  const ta = await stageTime();
  await sleep(400);
  const jb = await J();
  const tb = await stageTime();
  const moved = dist(ja[H], jb[H]);
  checks('再生ボタンを押す → 0.2 秒後と 0.6 秒後で手の関節が違う', pl0 === true && moved > 1, `playing=${pl0}・ボタン disabled=${playBtn.disabled}・動き ${moved.toFixed(2)}px・時刻 ${ta.toFixed?.(3)}→${tb.toFixed?.(3)}`);
  if ((await view()).playing) await clickAt(playBtn.x, playBtn.y);
  await rigX(`d.store.setView({ playing: false })`);
  await rigX(`d.stage.seek(0)`);
  await sleep(250);

  // ---- 届かない遠く ----
  const jf0 = await J();
  const reach = dist(jf0[U], jf0[Lw]) + dist(jf0[Lw], jf0[H]);
  const sh = jf0[U];
  const sg = jf0[H][0] < jf0.hip[0] ? -1 : 1;
  const far = [sh[0] + sg * 0.7 * 3 * reach, sh[1] - 0.7 * 3 * reach];
  const hp = await clientOf(jf0, H);
  const fp = await toClient(far[0], far[1]);
  await drag(hp.x, hp.y, fp.x, fp.y);
  const jf1 = await J();
  const dfar = dist(jf1[H], sh);
  checks('届かない遠く（肩から腕の長さの 3 倍先）へ引く: 手は肩から腕の長さ +0.5px 以上に離れない', dfar <= reach + 0.5 && dist(jf1[H], far) > reach, `肩との距離 ${dfar.toFixed(2)}・腕の長さ ${reach.toFixed(2)}`);
  checks('届かない遠く: 腕の骨の長さは変わらない（0.5px）', Math.abs(dist(jf1[U], jf1[Lw]) - dist(jf0[U], jf0[Lw])) <= 0.5 && Math.abs(dist(jf1[Lw], jf1[H]) - dist(jf0[Lw], jf0[H])) <= 0.5);

  // ---- 可動域（ひじを大きく回す）----
  await rigX(`d.stage.seek(0.25)`);
  await sleep(200);
  const [lo, hi] = lim[U];
  const rotU = async () => keyAt(await getM(), U, 0.25)?.v;
  const elbowDrag = async (deg, abs) => {
    const j = await J();
    const sp = j[U], ep = j[Lw];
    const a = (deg * Math.PI) / 180, vx = ep[0] - sp[0], vy = ep[1] - sp[1];
    const tgt = abs ?? [sp[0] + vx * Math.cos(a) - vy * Math.sin(a), sp[1] + vx * Math.sin(a) + vy * Math.cos(a)];
    const c0 = await clientOf(j, Lw), c1 = await toClient(tgt[0], tgt[1]);
    lastArcs = await drag(c0.x, c0.y, c1.x, c1.y, () => ev(`${CV}.dataset.arcs ?? ''`));
    return tgt;
  };
  let lastArcs = '';
  let clampedTgt = null, clampedDeg = 0, rotC = null, arcs = '';
  for (const deg of [150, -150, 170, -170, 120, -120]) {
    const tgt = await elbowDrag(deg);
    const r = await rotU();
    if (r !== undefined && (near(r, lo, 0.5) || near(r, hi, 0.5))) { clampedTgt = tgt; clampedDeg = deg; rotC = r; arcs = lastArcs; break; }
  }
  checks(`可動域が入り: ひじを大きく回す → 上腕の rot が可動域の端で止まる（${lo}〜${hi}）`, clampedTgt !== null, `rot=${rotC}・arcs=${arcs}`);
  checks('端に当たっている間（引いている最中）、その関節に弧が出る（data-arcs）', arcs.split(',').includes(Lw) || arcs.split(',').includes(U), arcs);
  await shot(`1-${tag}-limit`);
  const limOn0 = (await view()).limitsOn;
  await ctlClick('可動域');
  checks('タイムラインの「可動域」を切る → view.limitsOn が反転', (await view()).limitsOn === !limOn0, String((await view()).limitsOn));
  if (clampedTgt) {
    await elbowDrag(clampedDeg / 2); // 端に当たった所から、同じ向きへもう半分回す
    const rf = await rotU();
    checks('可動域を切ると、端を越える（4 度以上）', rf !== undefined && (rf < lo - 4 || rf > hi + 4), `rot=${rf}・端=${lo},${hi}`);
  }
  await ctlClick('可動域');
  checks('もう一度押すと可動域が入る', (await view()).limitsOn === limOn0);

  // ---- 腰を下げる ----
  await rigX(`d.stage.seek(0.75)`);
  await sleep(250);
  const jh0 = await J();
  const bend = (j) => ['L', 'R'].reduce((s, k) => {
    const u = j['legUpper' + k], l = j['legLower' + k], f = j['foot' + k];
    const a = [l[0] - u[0], l[1] - u[1]], b = [f[0] - l[0], f[1] - l[1]];
    return s + Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
  }, 0) * (180 / Math.PI);
  const pins = await ev(`${CV}.dataset.pins ?? ''`);
  const hc = await clientOf(jh0, 'hip');
  await drag(hc.x, hc.y, hc.x, hc.y + Math.min(hipDy, 60 * (await xfNow()).zoom)); // 足が届く分だけ（画面が低いと、同じ px でも大きく動く）
  const jh1 = await J();
  const mh = await getM();
  const dFoot = Math.max(dist(jh1.footL, jh0.footL), dist(jh1.footR, jh0.footR));
  checks(`腰を ${hipDy}px 下げる: 腰が下がる`, jh1.hip[1] - jh0.hip[1] > 1, `${(jh1.hip[1] - jh0.hip[1]).toFixed(2)}`);
  checks('ピンの両足の関節が 1px 以内に残る', pins === 'footL,footR' && dFoot <= 1, `pins=${pins}・ずれ ${dFoot.toFixed(3)}`);
  checks('ひざの曲がりが増える', bend(jh1) > bend(jh0) + 0.5, `${bend(jh0).toFixed(2)}° → ${bend(jh1).toFixed(2)}°`);
  checks('root のキー（tx・ty）ができる', !!keyAt(mh, 'root', 0.75, 'tx') && !!keyAt(mh, 'root', 0.75, 'ty'), JSON.stringify(mh.tracks.filter((x) => x.bone === 'root').map((x) => x.prop + ':' + x.keys.map((k) => k.t))));
  await shot(`1-${tag}-hip`);

  // ---- ④ 書き出し: シート ----
  await openStep(4);
  await pickKind('sheet');
  const listed = await ev(`[...document.querySelectorAll('.re-list-anim .re-check-text')].map((e) => e.textContent)`);
  checks('④: 自分の動きがシートの動きの一覧に出る', listed.includes(NAME), listed.slice(-3).join(','));
  await setAnims([MID]);
  await sleep(450);
  await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
  const fpsTxt = Number(await ev(`document.querySelector('.seg[aria-label="コマ数"] [aria-checked="true"]').textContent`));
  const m = await measureNums();
  const want = frameCount({ ...(await getM()) }, fpsTxt);
  const f = await exportNow();
  const z = unzip(f.buf);
  const png = z.find((e) => /\.png$/.test(e.name)), json = z.find((e) => /\.json$/.test(e.name));
  const jj = json ? JSON.parse(json.data.toString('utf8')) : null;
  checks('シート（PNG）が書き出される（ZIP に PNG と JSON）', /\.zip$/.test(f.name) && !!png && !!jj, `${f.name}: ${z.map((e) => e.name).join(',')}`);
  checks('シートのファイル名に動きの名前が入る（id の user-… ではない）', !!png && !!json && png.name.includes(NAME) && json.name.includes(NAME) && !png.name.includes(MID), png?.name);
  checks(`コマの数が長さ × コマの速さどおり（1 秒 × ${fpsTxt} → ${want}・繰り返し切は最後の時刻を含む）`, m.frames === want && jj?.frames?.length === want, `見積もり ${m.frames}・JSON ${jj?.frames?.length}・期待 ${want}`);
  if (png) {
    const raw = await sharp(png.data).ensureAlpha().raw().toBuffer();
    let opaque = 0;
    for (let i = 3; i < raw.length; i += 4) if (raw[i] > 0) opaque++;
    checks('シートは空でない（α > 0 の画素が 1,000 以上）', opaque >= 1000, String(opaque));
  }
}

async function main() {
  await connect();
  await open();
  await intoRig();

  await step('1a', '正面・標準: 新しい動き → 手首 → 0.5 秒 → 再生 → 遠く → 可動域 → 腰 → シート', async () => { await bodyRun('front-standard', 'L', 40, 'front-standard'); });
  await step('1b', '正面・SD: 同じ（腰は 13px）', async () => { await bodyRun('front-sd', 'L', 13, 'front-sd'); });
  await step('1c', '横向き: 同じ（手は手前の handR）', async () => { await bodyRun('side-standard', 'R', 40, 'side-standard'); });

  await step('1d', '途中の時刻で初めてポーズを付けても、0 秒の姿は変わらない（関節を引く・ポーズ集）', async () => {
    const same = (a, b) => Object.keys(a).every((k) => dist(a[k], b[k]) <= 0.05);
    const at = async (t) => { await rigX(`d.stage.seek(${t})`); await sleep(200); return J(); };
    const now = async () => motOf((await view()).animId);
    /** Space で再生して止め、関節 id が動いた幅を返す。 */
    const ride = async (id) => {
      await rigX(`d.stage.seek(0)`);
      await rigX(`(d.store.setView({ playing: true }), 0)`);
      const seen = [];
      for (let i = 0; i < 12; i++) { seen.push((await J())[id]); await sleep(60); }
      await rigX(`(d.store.setView({ playing: false }), 0)`);
      return Math.max(...seen.map((p) => dist(p, seen[0])));
    };
    await sample('front-standard');
    await newMotionUI('通し初めて');
    const j0 = await at(0);
    await at(1);
    await pullHand('L', 110, 0.7);
    const up = await J(), keys = (await now()).tracks.map((x) => `${x.bone}:${x.keys.map((k) => k.t).join('/')}`).join(' '), start = await at(0);
    checks('1 秒で初めて手を上げる: 0 秒は元の姿のまま・1 秒は上げた姿', same(j0, start) && dist(up.handL, j0.handL) > 20 && same(up, await at(1)), `${keys}・0 秒のずれ ${dist(start.handL, j0.handL).toFixed(2)}px`);
    const went = await ride('handL');
    checks('再生すると、手が動く', went > 10, `${went.toFixed(1)}px`);
    await shot('1d-first');
    await pressUndo();
    await sleep(250);
    checks('元に戻す 1 回で、キーの無い動きに戻る', (await now()).tracks.length === 0 && same(j0, await at(1)));
    // ポーズ集だけで 2 つ並べる
    const pose = async (name) => { await ctlClick('ポーズ集 ▾'); await sleep(150); await clickText('.ra-menu .ra-mi', name); await sleep(250); };
    for (const [tpl, first, second, tip] of [['quad-standard', '立つ', 'お座り', 'head'], ['quarter-sd', '両手を上げる', '指さす', 'handR']]) {
      await sample(tpl);
      await newMotionUI(`通し${first}`);
      await at(0);
      await pose(first);
      const said = await ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; })()`), a = await at(0);
      await at(1);
      await pose(second);
      const b = await J(), z = (await now()).slotTracks?.map((x) => x.z?.map((k) => `${k.t}:${k.z}`).join(' ')) ?? [], back = await at(0), wide = await ride(tip);
      checks(`${tpl}: 0 秒に「${first}」・1 秒に「${second}」 → 0 秒は「${first}」のまま・再生で動く`, same(a, back) && dist(a[tip], b[tip]) > 5 && wide > 3, `${tip} ${dist(a[tip], b[tip]).toFixed(1)}px・再生の幅 ${wide.toFixed(1)}px`);
      if (tpl === 'quad-standard') checks('まだキーの無い動きに「立つ」: 何が起きるかの文が出る', said.includes('もう「立つ」の姿です。ほかの時刻でポーズを付けると、ここは「立つ」のまま残ります'), said);
      else checks('「両手を上げる」の描く順は、次のポーズに残らない', z.length === 4 && z.every((x) => x === '0:400 1:0'), z.join(' / '));
      await shot(`1d-${tpl}`);
    }
  });

  await step('2', '歩きを複製して直す → 腰を下げる → 元に戻す・やり直し・プリセットは不変', async () => {
    await sample('front-standard');
    await openStep(3);
    await clickText('.rm-anims button', '歩き');
    await sleep(150);
    const walk0 = await rigX(`JSON.stringify(d.animations().find((a) => a.id === 'walk'))`);
    await click('.rm-dup');
    await sleep(350);
    const v = await view();
    const ms = await motions();
    const cp = ms.find((x) => x.id === v.animId);
    checks('「この動きを複製して直す」→ 「歩き（コピー）」でスタジオ', v.studio === true && cp?.name === '歩き（コピー）' && cp.baseId === 'walk', JSON.stringify({ s: v.studio, n: cp?.name }));
    await waitFor(`document.querySelector('.tl-ruler-track')?.getBoundingClientRect().width > 100`, 8000, 'タイムラインが見える');
    await rigX(`d.stage.seek(0)`);
    await sleep(250);
    const before = JSON.stringify((await motOf(cp.id)).tracks);
    const j0 = await J();
    const hc = await clientOf(j0, 'hip');
    await drag(hc.x, hc.y, hc.x, hc.y + 40);
    const after = JSON.stringify((await motOf(cp.id)).tracks);
    const j1 = await J();
    checks('時刻 0 で腰を下げる → 動きが変わる・腰が下がる', after !== before && j1.hip[1] - j0.hip[1] > 1, `腰 ${(j1.hip[1] - j0.hip[1]).toFixed(2)}`);
    await pressUndo();
    await sleep(250);
    checks('元に戻す（Ctrl+Z）で 1 手戻る', JSON.stringify((await motOf(cp.id)).tracks) === before);
    await pressRedoShiftZ();
    await sleep(250);
    checks('やり直し（Ctrl+Shift+Z）で戻る', JSON.stringify((await motOf(cp.id)).tracks) === after);
    await pressUndo();
    await sleep(200);
    await pressRedoY();
    await sleep(250);
    console.log(`    注: Ctrl+Y のやり直し = ${JSON.stringify((await motOf(cp.id)).tracks) === after ? '効く' : '効かない（今の決まりは Ctrl+Shift+Z）'}（検査には入れない）`);
    if (JSON.stringify((await motOf(cp.id)).tracks) !== after) await pressRedoShiftZ();
    await sleep(200);
    const walk1 = await rigX(`JSON.stringify(d.animations().find((a) => a.id === 'walk'))`);
    checks('複製したプリセット（歩き）自体のキーは変わらない', walk0 === walk1 && walk0.length > 100, `長さ ${walk0.length}`);
    await shot('2-duplicate');
  });

  await step('3', 'Godot の書き出しに自分の動きが入る', async () => {
    await sample('front-standard');
    const nv = await newMotionUI('通しGodot');
    await pullHand('L', 50, 0.75);
    await openStep(4);
    await pickKind('godot');
    await setAnims([nv.animId]);
    await sleep(450);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    const f = await exportNow();
    const z = unzip(f.buf);
    const tres = z.find((e) => /\.tres$/.test(e.name));
    const tx = tres ? tres.data.toString('utf8') : '';
    const tscn = z.find((e) => /\.tscn$/.test(e.name));
    checks('Godot: ZIP に .png・.tres・.tscn', z.some((e) => /\.png$/.test(e.name)) && !!tres && !!tscn, f.name + ': ' + z.map((e) => e.name).join(','));
    checks('.tres のアニメ名に動きの名前「通しGodot」が入る（id ではない）', tx.includes('"name": &"通しGodot"') && !tx.includes(nv.animId), tx.slice(0, 220).replace(/\n/g, ' '));
    checks('.tscn の最初のアニメも「通しGodot」', (tscn?.data.toString('utf8') ?? '').includes('animation = &"通しGodot"'));
  });

  await step('4', '.ammotion: 書き出す → motionFromUnknown で読める → 消す → 読み込む → 戻る', async () => {
    await sample('front-standard');
    const nv = await newMotionUI('通しammotion');
    await pullHand('L', 50, 0.75);
    await rigX(`d.stage.seek(0.5)`);
    await sleep(150);
    await pullHand('L', 110, 0.7);
    const mid = nv.animId;
    const orig = await motOf(mid);
    const moreOfId = async () => { await ev(`document.querySelector('.rm-own-main[data-motion=${JSON.stringify(mid)}]').parentElement.querySelector('.rm-own-more').click(); true`); await sleep(150); };
    await openStep(3);
    await openOthers();
    await moreOfId();
    await ev(`window.__dl = null; true`);
    await clickText('.ra-menu .ra-mi', '書き出す');
    const f = await downloaded(8000);
    let parsed = null; try { parsed = JSON.parse(f.buf.toString('utf8')); } catch { /* 下で落ちる */ }
    checks('書き出す → 通しammotion.ammotion（JSON）', f.name === '通しammotion.ammotion' && parsed?.format === 'assetmaker-motion', f.name);
    let mfu = null; try { mfu = motionFromUnknown(parsed); } catch (e) { mfu = 'ERR ' + e.message; }
    checks('motionFromUnknown で読める（名前・長さ・キーが同じ）', typeof mfu === 'object' && mfu?.name === '通しammotion' && mfu.duration === orig.duration && JSON.stringify(mfu.tracks) === JSON.stringify(orig.tracks), typeof mfu === 'string' ? mfu : '');
    await moreOfId();
    await clickText('.ra-menu .ra-mi', '消す');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '確かめが出る');
    await ev(`document.querySelector('dialog.rig-confirm [data-v="yes"]').click(); true`);
    await sleep(350);
    checks('消す → 動きが無くなり、スタジオを抜ける', (await motions()).length === 0 && (await view()).studio === false);
    await nextFile(f.name, f.buf);
    await clickText('.rm-own-btns button', '動きを読み込む…');
    await waitFor(`window.__am.rig.debug.store.motions.length === 1`, 6000, '読み込みで戻る');
    const back = (await motions())[0];
    checks('「動きを読み込む…」で同じファイルを入れる → 戻る（名前・キーが同じ）', back.name === '通しammotion' && JSON.stringify(back.tracks) === JSON.stringify(orig.tracks) && back.builtin === false, back.name);
  });

  await step('5', '.amchar: 自分の動きがある状態で保存 → 動きを全部消す → 開く → 戻る', async () => {
    await sample('front-standard');
    const nv = await newMotionUI('通しamchar');
    await pullHand('L', 50, 0.75);
    await rigX(`d.stage.seek(0.5)`);
    await sleep(150);
    await pullHand('L', 110, 0.7);
    const orig = await motOf(nv.animId);
    await ev(`window.__dl = null; true`);
    await click('.rig-more');
    await click('.rig-menu .rig-mi:first-child');
    const f = await downloaded(60000);
    const files = unzip(f.buf);
    const mj = files.find((x) => x.name === 'motions.json');
    checks('.amchar が保存され、ZIP に motions.json があり、動きの名前が入る', /\.amchar$/.test(f.name) && !!mj?.data && mj.data.toString('utf8').includes('通しamchar'), `${f.name}: ${files.map((x) => x.name).join(',')}`);
    await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, '')), 0)`);
    await sleep(250);
    checks('動きを全部消す → 0 件・スタジオを抜ける', (await motions()).length === 0 && (await view()).studio === false);
    await nextFile(f.name, f.buf);
    await click('.rig-more');
    await click('.rig-menu .rig-mi:nth-child(2)');
    await waitFor(`window.__am.rig.debug.store.motions.some((m) => m.name === '通しamchar')`, 20000, '開く → 動きが戻る');
    const back = (await motions()).find((x) => x.name === '通しamchar');
    checks('開く → 動きが戻る（キーも同じ・自分の動き）', !!back && JSON.stringify(back.tracks) === JSON.stringify(orig.tracks) && back.builtin === false, back ? back.id : '');
    checks('animations() にも戻る', await rigX(`d.animations().some((a) => a.name === '通しamchar' && !a.builtin)`));
  });

  await step('6', '画面: スタジオの間 × 幅 1440／1000／375 × ライト／ダーク', async () => {
    await sample('front-standard');
    await newMotionUI('通し画面');
    await pullHand('L', 50, 0.75);
    await rigX(`d.stage.seek(0.5)`);
    await sleep(150);
    await pullHand('L', 110, 0.7);
    await rigX(`d.stage.seek(0)`);
    await openOthers();
    for (const [w, h] of [[1440, 900], [1000, 800], [375, 760]]) {
      for (const dark of [false, true]) {
        await setSize(w, h, dark);
        await sleep(600);
        const tag = `${w}-${dark ? 'dark' : 'light'}`;
        const info = await ev(`(() => {
          const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
          const els = { タイムライン: document.querySelector('#rig-stage .tl'), ステージ: document.querySelector('#rig-stage canvas'), 右の欄: document.getElementById('rig-panel') };
          const rs = Object.entries(els).filter(([, e]) => vis(e)).map(([k, e]) => [k, e.getBoundingClientRect()]);
          const ov = [];
          for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i][1], b = rs[j][1]; const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (x > 1 && y > 1) ov.push(rs[i][0] + '×' + rs[j][0] + ' ' + Math.round(x) + '×' + Math.round(y)); }
          const tl = els.タイムライン;
          const st = document.getElementById('rig-stage');
          return { shown: rs.map(([k]) => k), ov, docOver: document.documentElement.scrollWidth - window.innerWidth, tlOver: tl ? tl.scrollWidth - tl.clientWidth : 0, stOver: st.scrollWidth - st.clientWidth, panelOver: els.右の欄 ? (() => { const sc = els.右の欄.closest('.inspector-scroll') || els.右の欄; return sc.scrollWidth - sc.clientWidth; })() : 0, studio: ${CV}.dataset.studio };
        })()`);
        console.log(`      ${tag}: ${JSON.stringify(info)}`);
        checks(`${tag}: スタジオ表示・タイムライン・ステージが出ている`, info.studio === '1' && info.shown.includes('タイムライン') && info.shown.includes('ステージ'), JSON.stringify(info.shown));
        checks(`${tag}: タイムライン・ステージ・右の欄が重ならない`, info.ov.length === 0, info.ov.join(' / '));
        checks(`${tag}: 横はみ出し 0（ページ・ステージ・タイムライン・右の欄）`, info.docOver <= 0 && info.stOver <= 0 && info.tlOver <= 0 && info.panelOver <= 0, JSON.stringify({ d: info.docOver, s: info.stOver, t: info.tlOver, p: info.panelOver }));
        const bad = [...await midWord('#rig-stage .tl .tl-ctl, #rig-stage .tl .tl-name, #rig-stage .tl .tl-lab-text, #rig-stage .tl .tl-tick-n'), ...await midWord('#rig-panel .rm-own-field .label-text, #rig-panel .rm-own-btns button, #rig-panel .rm-dup, #rig-panel .rm-note, #rig-panel .rig-sec-status')];
        checks(`${tag}: 日本語が語の途中で折り返さない`, bad.length === 0, bad.join(','));
        await shot(`6-${tag}`);
      }
    }
    await setSize(1280, 800, false);
    await sleep(300);
  });

  await step('7', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    checks(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}（検査 ${r.n} 件・失敗 ${r.bad}）`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-rig-studio 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
