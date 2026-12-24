// 05 色（Phase 3）の画面の通し確認（Edge を CDP で動かす・Node 22 だけで動く。素材は sharp で作る）。
//
//   node scripts/e2e-color.mjs --url http://127.0.0.1:5195/ --out-dir C:\tmp\e2e-color [--steps a,b,c]
//
// 手順: a 既定 / b 色数 / c 方式 / d 4 つを比べる / e 保護 / f 保存 / g 6 件・名前の変更 / h 書き出し→読み込み /
//       i 当てる・外す / j 一括 / k HEX の欄 / l 256 色 / m 見た目の点検（幅×ライト・ダーク）/ n 意地悪な操作 / o 一括のダイアログの見た目 /
//       p 独立レビューの指摘（縁の既定・ほかの数の確定・名前の変更・消去直後の保存・51 件目・同じ色だけ・壊れた保存値）
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5195/', out: join(tmpdir(), 'e2e-color'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
mkdirSync(opt.out, { recursive: true });
const FIX = join(opt.out, 'fixtures');
/** AI サーバには繋がない（本番 5181 を叩かない）。誰もいない所へ向ける。 */
const DEAD_AI = 'http://127.0.0.1:5184';
mkdirSync(FIX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 素材 -----------------------------------------------------------------------------------
const svgPic = (hue) => `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,62%)"/><stop offset="1" stop-color="hsl(${hue + 60},60%,32%)"/></linearGradient>
  <radialGradient id="r"><stop offset="0" stop-color="#fff2e4"/><stop offset="1" stop-color="#e0a37c"/></radialGradient></defs>
  <rect width="480" height="360" fill="url(#g)"/>
  <circle cx="240" cy="170" r="110" fill="url(#r)" stroke="#2a1a14" stroke-width="6"/>
  <circle cx="205" cy="150" r="14" fill="#1b2a52"/><circle cx="275" cy="150" r="14" fill="#1b2a52"/>
  <path d="M190 215 Q240 255 290 215" fill="none" stroke="#a02c3a" stroke-width="8" stroke-linecap="round"/>
  <rect x="36" y="262" width="120" height="70" fill="#d33a2f" stroke="#111" stroke-width="4"/>
  <rect x="330" y="40" width="110" height="60" fill="#f2d03b" stroke="#111" stroke-width="4"/>
  <circle cx="300" cy="130" r="9" fill="#ffffff" opacity=".9"/></svg>`;
async function makeFixtures() {
  const f = (n) => join(FIX, n);
  for (const [n, hue] of [['col-a.png', 20], ['col-b.png', 140], ['col-c.png', 260]]) await sharp(Buffer.from(svgPic(hue))).png().toFile(f(n));
  // たくさんの色（256 色の確認用）
  const w = 640, h = 480, raw = Buffer.alloc(w * h * 3);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, n = (rnd() - 0.5) * 14;
    raw[o] = Math.max(0, Math.min(255, 128 + 110 * Math.sin(x / 41 + y / 97) + n));
    raw[o + 1] = Math.max(0, Math.min(255, 128 + 110 * Math.sin(x / 67 - y / 53 + 2) + n));
    raw[o + 2] = Math.max(0, Math.min(255, 128 + 110 * Math.cos(x / 83 + y / 29) + n));
  }
  await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toFile(f('rich.png'));
  for (let i = 1; i <= 8; i++) {
    const bw = 1600, bh = 1600, b = Buffer.alloc(bw * bh * 3);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const o = (y * bw + x) * 3; b[o] = (x * 255 / bw + i * 20) & 255; b[o + 1] = (y * 255 / bh) & 255; b[o + 2] = ((x + y) * 0.4 + i * 9) & 255; }
    await sharp(b, { raw: { width: bw, height: bh, channels: 3 } }).png().toFile(f(`big-${i}.png`));
  }
  await sharp({ create: { width: 6000, height: 4200, channels: 3, background: '#336699' } }).png().toFile(f('huge.png'));
  writeFileSync(f('broken.png'), 'これは画像ではありません');
  writeFileSync(f('evening.hex'), ['#1d1b3a', '#3a2c5c', '#6b3f7a', '#a64f84', '#d9607a', '#f08a6b', '#f7b267', '#fbd987', '#2f4a6b', '#4f7ba3', '#8fb7d4', '#f4efe6'].join('\n'));
  writeFileSync(f('zero.hex'), '\n\n');
  writeFileSync(f('one.hex'), '#112233\n');
  writeFileSync(f('broken.json'), '{oops');
  writeFileSync(f('same.hex'), ['#336699', '#336699', '#336699', '#369'].join('\n'));
  writeFileSync(f('utf16.hex'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('#ff0000\r\n#00ff00\r\n#0000ff\r\n', 'utf16le')]));
  writeFileSync(f('notpal.hex'), 'これは色ではありません\nzzzzzz');
  return (n) => f(n);
}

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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}` });
  // ベクター化の依頼を数え、最後に渡した opts を残す。ダウンロード（a.click）を拾う。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__vz = 0; window.__lastOpts = null; const pm = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && m.type === 'vectorize') { window.__vz++; window.__lastOpts = JSON.stringify(m.opts); } return pm.call(this, m, ...r); };
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open(initLs = {}) {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries({ 'assetmaker.aiUrl': DEAD_AI, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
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
const hshift = () => ev(`(() => { const out = []; const r = document.querySelector('.inspector-scroll'); if (!r || !r.getClientRects().length) return out;
  for (const e of [r, ...r.querySelectorAll('*')]) { const cs = getComputedStyle(e); if (!['auto', 'scroll', 'hidden'].includes(cs.overflowX) || !e.getClientRects().length || cs.textOverflow === 'ellipsis') continue;
    if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ':' + e.scrollWidth + '/' + e.clientWidth + '@' + e.scrollLeft); }
  const se = document.scrollingElement; if (se.scrollWidth > se.clientWidth) out.push('page:' + se.scrollWidth + '/' + se.clientWidth);
  return out; })()`);
/** #color-panel と色の編集の中身が、設定欄の左右の外にはみ出していないか。 */
const outOfBounds = () => ev(`(() => { const box = document.querySelector('.inspector-scroll').getBoundingClientRect(); const bad = [];
  for (const e of document.querySelectorAll('#color-panel *, #pal *')) { if (!e.getClientRects().length || e.closest('.help-pop')) continue; const r = e.getBoundingClientRect(); if (r.width === 0) continue;
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5) bad.push((e.className?.baseVal ?? e.className ?? e.tagName) + ':' + Math.round(r.left) + '-' + Math.round(r.right) + ' / ' + Math.round(box.left) + '-' + Math.round(box.right)); }
  return bad.slice(0, 8); })()`);
const wrapProbe = (sel) => ev(`(() => {
  const OKA = /[\\s。、，．,.!?！？)）」』】〕・:：;；]/, OKB = /[\\s(（「『【〔・]/; const bad = []; let n = 0;
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const chars = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) { const rg = document.createRange(); for (let i = 0; i < t.data.length; i++) { rg.setStart(t, i); rg.setEnd(t, i + 1); const r = rg.getClientRects()[0]; if (r && r.width > 0) chars.push({ c: t.data[i], top: r.top, h: r.height }); } }
    if (chars.length < 2) continue; n++;
    for (let i = 1; i < chars.length; i++) { const a = chars[i - 1], b = chars[i]; if (b.top > a.top + a.h / 2 && !OKA.test(a.c) && !OKB.test(b.c) && !/[\\x21-\\x7e]/.test(a.c) && !/[\\x21-\\x7e]/.test(b.c)) bad.push((el.className || el.tagName) + ':' + chars.slice(Math.max(0, i - 5), i).map((x) => x.c).join('') + '|' + chars.slice(i, i + 5).map((x) => x.c).join('')); }
    const lastTop = chars[chars.length - 1].top; if (chars.filter((x) => Math.abs(x.top - lastTop) < 3).length === 1 && chars.some((x) => x.top < lastTop - 3)) bad.push((el.className || el.tagName) + ': 最終行が 1 文字'); }
  return { n, bad }; })()`);
const WRAP_SEL = '.cl-c-sub, .cl-c-name, .cl-note, .cl-empty, .cb-why, .cb-sum, .cb-empty, .cb-drop-text, .cb-pal-line, .hint, .pal-hint, .pal-more, .toast';
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}
async function shotChecked(name) {
  await shot(name);
  const h = await hshift();
  check(`横ずれなし: ${name}`, h.length === 0, JSON.stringify(h));
  const o = await outOfBounds();
  check(`設定欄の外へはみ出さない: ${name}`, o.length === 0, JSON.stringify(o));
}
const vz = () => ev(`window.__vz`);
const idle = `document.getElementById('progress').hidden`;
/** fn を実行 → ベクター化が 1 回走って終わるまで待つ。 */
async function settle(fn, ms = 60000) {
  const n0 = await vz();
  await fn();
  await waitFor(`window.__vz > ${n0} && ${idle}`, ms, 'ベクター化の完了');
  await sleep(150);
}
const lastOpts = async () => JSON.parse(await ev(`window.__lastOpts`));
const vecHash = () => ev(`(async () => { const s = document.getElementById('img-vec').getAttribute('src'); if (!s) return 'none'; const t = await (await fetch(s)).text(); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return t.length + ':' + h; })()`);
const savedSettings = () => ev(`JSON.parse(localStorage.getItem('vectorize.settings') || 'null')`);
const savedPalettes = () => ev(`JSON.parse(localStorage.getItem('assetmaker.palettes') || '[]')`);
const resultColors = () => ev(`parseInt(document.getElementById('sum-colors').textContent, 10)`);
const circleFills = () => ev(`[...document.querySelectorAll('#pal .pc-c')].map((c) => c.getAttribute('fill'))`);
const segState = () => ev(`[...document.querySelectorAll('#color-panel [data-r="seg"] button')].map((b) => (b.getAttribute('aria-checked') === 'true' ? '1' : '0') + (b.disabled ? 'd' : '')).join(' ')`);
const checkedSeg = () => ev(`document.querySelector('#color-panel [data-r="seg"] button[aria-checked="true"]')?.dataset.n ?? null`);
const toastText = () => ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
const openSec = (k) => ev(`(() => { const d = document.querySelector('details[data-sec="${k}"]'); d.open = true; return true; })()`);
const closeSec = (k) => ev(`(() => { const d = document.querySelector('details[data-sec="${k}"]'); d.open = false; return true; })()`);
const setOther = (v) => ev(`(() => { const i = document.getElementById('cl-other-in'); i.value = ${JSON.stringify(String(v))}; i.dispatchEvent(new Event('change', { bubbles: true })); return i.value; })()`);
const setCount = (n) => ev(`(() => { const b = document.querySelector('#color-panel [data-r="seg"] button[data-n="${n}"]'); if (b) { b.click(); return true; } const i = document.getElementById('cl-other-in'); i.value = '${n}'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const downloaded = async (ms = 30000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
async function loadImage(path, { wait = true } = {}) {
  const n0 = await vz();
  await setFile('#file-input', path);
  if (wait) await waitFor(`window.__vz > ${n0} && ${idle} && document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込みとベクター化');
  await sleep(200);
}
const uniqueColors = async (buf) => {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const set = new Set();
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0) set.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  return { n: set.size, w: info.width, h: info.height };
};
function readZip(buf) {
  const e = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(e + 10);
  let off = buf.readUInt32LE(e + 16);
  const files = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP の中央ディレクトリが壊れています');
    const csize = buf.readUInt32LE(off + 20), nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32), lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    const ln = buf.readUInt16LE(lho + 26), le = buf.readUInt16LE(lho + 28);
    files.push({ name, data: buf.subarray(lho + 30 + ln + le, lho + 30 + ln + le + csize) });
    off += 46 + nlen + elen + clen;
  }
  return files;
}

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

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  const F = await makeFixtures();
  await connect();
  let h0 = '';
  const lib0 = () => savedPalettes();

  await step('a', '既定: 方式 K-Means・保護なし・パレットなし。ベクター化の依頼に新しい鍵が無い。古い保存設定でも壊れない', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    const segs = await ev(`[...document.querySelectorAll('#color-panel [data-r="seg"] button')].map((b) => b.textContent)`);
    check('色数の seg は 8 つ（自動・4〜256）', segs.join(',') === '自動,4,8,16,32,64,128,256', segs.join(','));
    check('既定は「自動」が選ばれている', (await checkedSeg()) === '0');
    check('方式の見出しの右は K-Means・保護は なし・パレットは 0 件', (await text('[data-r="sum-q"]')) === 'K-Means' && (await text('[data-r="sum-p"]')) === 'なし' && (await text('[data-r="sum-pal"]')) === '0 件');
    check('適用中の札は出ていない', await ev(`document.querySelector('[data-r="applied"]').hidden`));
    const o = await lastOpts();
    check('ベクター化の依頼に quantizer・protect・fixedPalette が無い（今までと同じ）', !('quantizer' in o) && !('protect' in o) && !('fixedPalette' in o), Object.keys(o).join(','));
    check('色の編集の見出し「色の編集」と色数の表示', (await text('details[data-sec="color"] > summary > span')) === '色の編集' && /色$/.test(await text('#sum-colors')), await text('#sum-colors'));
    const reach = await ev(`(() => { const sc = document.querySelector('.inspector-scroll'); const b = sc.getBoundingClientRect(); const need = ['[data-r="seg"]', 'details[data-sec="quantizer"] > summary', 'details[data-sec="protect"] > summary', 'details[data-sec="palettes"] > summary'];
      return need.map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.bottom <= b.bottom + 0.5 && r.top >= b.top - 0.5; }); })()`);
    check('1280×800 の既定で、色数・方式・保護・パレットの見出しがスクロールなしで見える', reach.every(Boolean), JSON.stringify(reach));
    await shotChecked('a-default-light');
    h0 = await vecHash();
    await settle(() => setCount(8));
    await settle(() => setCount(0));
    const st = await savedSettings();
    check('設定を動かして保存させても、新しい鍵は作られない', st && !('quantizer' in st.opts) && !('protect' in st.opts) && !('fixedPalette' in st.opts) && !('paletteName' in st), JSON.stringify(st?.opts));
    check('色数を戻すと元の結果に戻る', (await vecHash()) === h0);
    // 古い保存設定（quantizer などが無い・色数 12・壊れた保護）
    await open({ 'assetmaker.ws': 'color', 'vectorize.settings': JSON.stringify({ opts: { colors: 12, speckle: 2, protect: { skin: 'yes', bogus: true }, quantizer: 'nope', fixedPalette: [1, 2] }, method: 'classic', preset: '' }) });
    await loadImage(F('col-a.png'));
    check('古い／壊れた保存設定でも開ける（色数 12 を「ほかの数」に出す）', (await ev(`document.getElementById('cl-other-in').value`)) === '12' && (await checkedSeg()) === null);
    const o2 = await lastOpts();
    check('壊れた方式・保護・パレットは捨てられる', !('quantizer' in o2) && !('protect' in o2) && !('fixedPalette' in o2), JSON.stringify(o2));
  });

  await step('b', '色数: seg・ほかの数・プリセット後の表示・128 以上の注意', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    let o = await lastOpts();
    check('16 を押す → 依頼の colors が 16・seg は 16', o.colors === 16 && (await checkedSeg()) === '16', `colors=${o.colors}`);
    check('結果の色数が 16 以下', (await resultColors()) <= 16, `${await resultColors()}`);
    await settle(() => setOther(24));
    o = await lastOpts();
    check('「ほかの数」24 → 依頼 24・seg はどれも選ばれず欄に 24', o.colors === 24 && (await checkedSeg()) === null && (await ev(`document.getElementById('cl-other-in').value`)) === '24');
    await setOther(1);
    await sleep(300);
    check('1 は 2 にそろえる', (await ev(`document.getElementById('cl-other-in').value`)) === '2' && (await ev(`JSON.parse(localStorage.getItem('vectorize.settings')).opts.colors`)) === 2);
    await setOther(999);
    await sleep(200);
    check('999 は 256 にそろえる', (await ev(`JSON.parse(localStorage.getItem('vectorize.settings')).opts.colors`)) === 256);
    await settle(() => setCount(8));
    await setOther('');
    await sleep(200);
    check('空の入力は無視して今の値に戻す', (await checkedSeg()) === '8' && (await ev(`document.getElementById('cl-other-in').value`)) === '');
    await settle(() => click('#presets [data-value="illustration"]'));
    check('プリセット「イラスト」（24 色）→ seg はどれも選ばれず欄に 24', (await checkedSeg()) === null && (await ev(`document.getElementById('cl-other-in').value`)) === '24', `${await checkedSeg()} / ${await ev(`document.getElementById('cl-other-in').value`)}`);
    await settle(() => click('#presets [data-value="photo"]'));
    check('プリセット「写真」（32 色）→ seg の 32 が選ばれ欄は空', (await checkedSeg()) === '32' && (await ev(`document.getElementById('cl-other-in').value`)) === '');
    await settle(() => click('#presets [data-value="auto"]'));
    check('プリセット「自動」→ 自動', (await checkedSeg()) === '0');
    await settle(() => setCount(128));
    check('128 色を選ぶと、円は上位 64 色だけの 1 行が出る', await ev(`!document.querySelector('[data-r="note"]').hidden`) && /上位 64 色/.test(await text('[data-r="note"]')));
    await settle(() => setCount(64));
    check('64 色ではその行は出ない', await ev(`document.querySelector('[data-r="note"]').hidden`));
    // プリセットは方式・保護を変えない
    await openSec('quantizer');
    await click('[data-q="wu"]');
    await sleep(100);
    await settle(() => click('#presets [data-value="logo"]'));
    check('プリセットを押しても方式（Wu）は残る', (await text('[data-r="sum-q"]')) === 'Wu' && (await lastOpts()).quantizer === 'wu');
    // 設定の「初期値に戻す」で全部戻る
    await settle(() => click('#btn-reset'));
    const st = await savedSettings();
    check('「初期値に戻す」で方式も既定（鍵が消える）', (await text('[data-r="sum-q"]')) === 'K-Means' && !('quantizer' in st.opts), JSON.stringify(st.opts));
  });

  await step('c', '方式の切替で結果が変わる', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(12));
    await openSec('quantizer');
    const hs = {};
    for (const q of ['kmeans', 'median-cut', 'octree', 'wu']) {
      await settle(() => click(`[data-q="${q}"]`));
      hs[q] = await vecHash();
      const o = await lastOpts();
      check(`${q}: 選ばれている・依頼の鍵が正しい・見出しの右が変わる`, (await ev(`document.querySelector('[data-q="${q}"]').getAttribute('aria-checked')`)) === 'true' && (q === 'kmeans' ? !('quantizer' in o) : o.quantizer === q), `quantizer=${o.quantizer}`);
    }
    check('4 つの方式で、結果は少なくとも 3 通りに分かれる', new Set(Object.values(hs)).size >= 3, JSON.stringify(hs));
    check('方式の札は排他（1 つだけ選ばれる）', (await count('[data-r="quantizers"] [aria-checked="true"]')) === 1);
    await shotChecked('c-quantizer-open');
  });

  await step('d', '4 つを比べる', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    await openSec('quantizer');
    await click('#color-panel [data-act="compare"]');
    await waitFor(`document.querySelectorAll('.cl-c-img').length === 4`, 40000, '4 枚の絵');
    const diffs = await ev(`[...document.querySelectorAll('[data-q]')].map((c) => ({ q: c.dataset.q, d: parseFloat(c.querySelector('.cl-c-diff b')?.textContent), min: !!c.querySelector('.cl-min'), w: c.querySelector('img').naturalWidth }))`);
    check('4 つの札に絵と「元との差」の数字', diffs.length === 4 && diffs.every((x) => Number.isFinite(x.d) && x.w > 0), JSON.stringify(diffs));
    const best = diffs.reduce((a, b) => (b.d < a.d ? b : a));
    check('「最小」の札は 1 つだけで、いちばん差が小さい方式', diffs.filter((x) => x.min).length === 1 && diffs.find((x) => x.min).q === best.q, `最小=${best.q}`);
    check('絵の高さは 72px・幅いっぱい', await ev(`(() => { const i = document.querySelector('.cl-c-img'); const r = i.getBoundingClientRect(); const p = i.parentElement.closest('button').getBoundingClientRect(); return Math.round(r.height) === 72 && r.width > p.width - 24; })()`));
    check('比べている印は消えている・ボタンは押せる', await ev(`document.querySelector('[data-r="cmp-spin"]').hidden && !document.querySelector('#color-panel [data-act="compare"]').disabled`));
    await shotChecked('d-compare-light');
    const cur = await ev(`document.querySelector('[data-r="quantizers"] [aria-checked="true"]').dataset.q`);
    const other = diffs.find((x) => x.q !== cur).q;
    await settle(() => click(`[data-q="${other}"] .cl-c-img`));
    check('絵を押すとその方式に切り替わる', (await ev(`document.querySelector('[data-q="${other}"]').getAttribute('aria-checked')`)) === 'true' && ((await lastOpts()).quantizer ?? 'kmeans') === other);
    check('方式を切り替えても比べた結果は残る', (await count('.cl-c-img')) === 4);
    await setCount(8);
    await sleep(200);
    check('色数を変えると比べた結果は消える', (await count('.cl-c-img')) === 0);
    await click('#color-panel [data-act="compare"]');
    await waitFor(`document.querySelectorAll('.cl-c-img').length === 4`, 40000, '再び 4 枚');
    await click('[data-p="outline"]');
    await sleep(200);
    check('保護を変えても消える', (await count('.cl-c-img')) === 0);
    await click('#color-panel [data-act="compare"]');
    await waitFor(`document.querySelectorAll('.cl-c-img').length === 4`, 40000, '再び 4 枚（保護つき）');
    await loadImage(F('col-b.png'));
    await sleep(300);
    check('別の画像を開くと消える', (await count('.cl-c-img')) === 0);
    await click('[data-p="outline"]');
    await sleep(300);
  });

  await step('e', '色の保護: 入り切り・依頼の鍵・戻すと同じ結果', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    const before = await vecHash();
    await openSec('protect');
    await settle(() => click('[data-p="outline"]'));
    await settle(() => click('[data-p="skin"]'));
    const o = await lastOpts();
    check('輪郭・肌を入れる → 依頼の protect と見出し「2 つ」', o.protect?.outline === true && o.protect?.skin === true && (await text('[data-r="sum-p"]')) === '2 つ', JSON.stringify(o.protect));
    check('aria-pressed が合っている', (await ev(`document.querySelector('[data-p="outline"]').getAttribute('aria-pressed')`)) === 'true' && (await ev(`document.querySelector('[data-p="shadow"]').getAttribute('aria-pressed')`)) === 'false');
    const during = await vecHash();
    await shotChecked('e-protect-open');
    await settle(() => click('[data-p="outline"]'));
    await settle(() => click('[data-p="skin"]'));
    const o2 = await lastOpts();
    check('両方切ると protect の鍵が消え「なし」', !('protect' in o2) && (await text('[data-r="sum-p"]')) === 'なし', JSON.stringify(o2.protect));
    check('切ると元と同じ結果に戻る（保護で結果は変わっていた: ' + (during !== before ? '変わった' : '同じ') + '）', (await vecHash()) === before);
  });

  await step('f', '今の色を保存 → 一覧に出る → 読み込み直しても残る・同じ名前は「名前 2」', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    await openSec('palettes');
    check('まだありません の 1 行', (await text('[data-r="pempty"]')) === 'まだありません');
    check('結果が出ているので「今の色を保存」は押せる', await ev(`!document.querySelector('#color-panel [data-act="save"]').disabled`), await ev(`document.querySelector('#color-panel [data-act="save"]').dataset.tip + ' / ' + document.getElementById('sum-colors').textContent`));
    await click('#color-panel [data-act="save"]');
    check('保存の欄が開き、名前の既定は画像の名前', (await ev(`document.querySelector('[data-r="save-name"]').value`)) === 'col-a', await ev(`document.querySelector('[data-r="save-form"]').hidden + ' / ' + document.querySelector('[data-r="save-name"]').value + ' / ' + document.getElementById('toast').textContent`));
    await pressEnter();
    await sleep(300);
    let rows = await ev(`[...document.querySelectorAll('.cl-prow')].map((r) => r.querySelector('.cl-pname').textContent + '|' + r.querySelector('.cl-pn').textContent)`);
    const n = await resultColors();
    check('Enter で保存され、一覧に「col-a・N 色」', rows.length === 1 && rows[0] === `col-a|${n} 色`, JSON.stringify(rows));
    check('保存の欄は閉じる・toast', (await ev(`document.querySelector('[data-r="save-form"]').hidden`)) && /保存しました/.test(await toastText()), await toastText());
    check('見出しの右は 1 件', (await text('[data-r="sum-pal"]')) === '1 件');
    await reload();
    await gotoWs('color').catch(() => {});
    check('読み込み直しても一覧に残る', (await text('[data-r="sum-pal"]')) === '1 件' && (await count('.cl-prow')) === 1);
    await loadImage(F('col-a.png'));
    await openSec('palettes');
    for (const want of ['col-a 2', 'col-a 3']) {
      await click('#color-panel [data-act="save"]');
      await pressEnter();
      await sleep(250);
      const names = await ev(`[...document.querySelectorAll('.cl-pname')].map((x) => x.textContent)`);
      check(`同じ名前で保存 → ${want}（新しい順）`, names[0] === want, names.join(' / '));
    }
    const lib = await lib0();
    check('保存先の件数は 3', lib.length === 3 && lib.every((p) => p.colors.every((c) => /^#[0-9a-f]{6}$/.test(c))));
  });

  await step('g', '保存したパレット 6 件: 5 行まで見せて内側でスクロール・名前の変更・消す', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(12));
    await openSec('palettes');
    for (const nm of ['夕方', 'ネオン', 'モノクロ風', '森', 'とても長い名前のパレットがここに入ります', '6 件目']) {
      await click('#color-panel [data-act="save"]');
      await ev(`(() => { const i = document.querySelector('[data-r="save-name"]'); i.value = ${JSON.stringify(nm)}; return true; })()`);
      await pressEnter();
      await sleep(200);
    }
    check('6 行ある', (await count('.cl-prow')) === 6);
    const m = await ev(`(() => { const l = document.querySelector('.cl-plist'); const r = document.querySelector('.cl-prow').getBoundingClientRect(); return { h: Math.round(r.height), ch: l.clientHeight, sh: l.scrollHeight, ox: getComputedStyle(l).overflowY }; })()`);
    check('1 行は 36px・5 行ぶん（約 184px）で止まり内側でスクロール', m.h === 36 && m.ch >= 178 && m.ch <= 186 && m.sh > m.ch && m.ox === 'auto', JSON.stringify(m));
    check('色の帯は先頭 12 色・幅 96px・高さ 14px', await ev(`(() => { const b = document.querySelector('.cl-prow .cl-band'); const r = b.getBoundingClientRect(); return b.children.length <= 12 && Math.round(r.width) === 96 && Math.round(r.height) === 14; })()`));
    await shotChecked('g-six-light');
    // 名前の変更（… メニューの「名前を変える」）
    await ev(`document.querySelector('.cl-prow .cl-more').click()`);
    await ev(`[...document.querySelectorAll('.cl-mi')].find((b) => b.textContent === '名前を変える').click()`);
    check('「名前を変える」で名前の欄になる', await exists('.cl-prow .cl-rename'));
    await ev(`(() => { const i = document.querySelector('.cl-rename'); i.value = '改名ずみ'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await sleep(200);
    check('Enter で名前が変わる', (await lib0()).some((p) => p.name === '改名ずみ') && (await text('.cl-prow .cl-pname')) === '改名ずみ');
    // 消す
    await ev(`document.querySelector('.cl-prow .cl-more').click()`);
    check('… でメニュー（当てる・名前を変える・書き出す 4 形式・消す）', (await count('.cl-menu .cl-mi')) === 7, `${await count('.cl-menu .cl-mi')}`);
    await shot('g-menu');
    await ev(`[...document.querySelectorAll('.cl-mi')].find((b) => b.textContent === '消す').click()`);
    await sleep(200);
    check('消すと 5 件になり、メニューは閉じる', (await count('.cl-prow')) === 5 && !(await exists('.cl-menu')) && (await text('[data-r="sum-pal"]')) === '5 件');
  });

  await step('h', '書き出し 4 形式 → 読み込む → 同じ色', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(12));
    await openSec('palettes');
    await click('#color-panel [data-act="save"]');
    await ev(`document.querySelector('[data-r="save-name"]').value = 'rt'`);
    await pressEnter();
    await sleep(250);
    const orig = (await lib0())[0];
    for (const [label, ext] of [['JSON', 'json'], ['GIMP', 'gpl'], ['Adobe', 'ase'], ['HEX', 'hex']]) {
      await ev(`window.__dl = null; [...document.querySelectorAll('.cl-prow')].find((r) => r.querySelector('.cl-pname').textContent === 'rt').querySelector('.cl-more').click()`);
      await ev(`[...document.querySelectorAll('.cl-mi')].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`);
      const d = await downloaded();
      check(`${label}: ファイル名 rt.${ext}`, d.name === `rt.${ext}`, d.name);
      const p = join(opt.out, `export-${d.name}`);
      writeFileSync(p, d.buf);
      await setFile('[data-r="file"]', p);
      await waitFor(`/読み込んで当てました/.test(document.getElementById('toast').textContent)`, 8000, `${label} の読み込み`);
      const s = await savedSettings();
      const got = s.opts.fixedPalette.map((c) => '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join(''));
      check(`${label}: 読み込むと同じ ${orig.colors.length} 色が同じ並びで当たる`, JSON.stringify(got) === JSON.stringify(orig.colors), `${got.length} 色`);
      await click('#color-panel [data-act="unapply"]');
      await sleep(200);
    }
    check('読み込んだ 4 つは一覧に足される（rt・rt 2〜5）', (await count('.cl-prow')) === 5);
    // 外部の素材（12 色の .hex）
    await setFile('[data-r="file"]', F('evening.hex'));
    await waitFor(`/『evening』/.test(document.querySelector('[data-r="applied-text"]')?.textContent ?? '')`, 8000, 'evening.hex'); // 前の読み込みの toast と取り違えない
    check('evening.hex は「evening」の名前で当たる', /パレット『evening』を適用中（12 色）/.test(await text('[data-r="applied-text"]')), await text('[data-r="applied-text"]'));
    await click('#color-panel [data-act="unapply"]');
  });

  await step('i', 'パレットを当てる → 札・色数などが選べない → 外すと元の結果 → 別の画像でも残る', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    await openSec('palettes');
    await click('#color-panel [data-act="save"]');
    await ev(`document.querySelector('[data-r="save-name"]').value = '夕方'`);
    await pressEnter();
    await sleep(200);
    await setFile('[data-r="file"]', F('evening.hex'));
    await waitFor(`/読み込んで当てました/.test(document.getElementById('toast').textContent)`, 8000);
    await click('#color-panel [data-act="unapply"]');
    await sleep(500);
    const base = await vecHash();
    const baseOpts = JSON.stringify(await savedSettings().then((s) => s.opts));
    const evening = (await lib0()).find((p) => p.name === 'evening');
    await openSec('quantizer'); await openSec('protect');
    await settle(() => ev(`[...document.querySelectorAll('.cl-prow')].find((r) => r.querySelector('.cl-pname').textContent === 'evening').querySelector('.cl-prow-main').click()`));
    check('いちばん上に札「パレット『evening』を適用中（12 色）」', (await text('[data-r="applied-text"]')) === 'パレット『evening』を適用中（12 色）', await text('[data-r="applied-text"]'));
    check('色数の seg・欄・方式・保護・4 つを比べる が全部選べない', await ev(`[...document.querySelectorAll('#color-panel [data-r="seg"] button, #cl-other-in, [data-r="quantizers"] button, [data-r="protects"] button, [data-act="compare"]')].every((b) => b.disabled)`));
    check('理由（data-tip）が出る', (await ev(`document.querySelector('[data-r="count"]').dataset.tip`)) === 'パレットを当てている間は使えません');
    check('seg はどれも選ばれていない（当てている間は色数を示さない）', (await checkedSeg()) === null);
    const o = await lastOpts();
    check('依頼に fixedPalette（12 色）', o.fixedPalette?.length === 12 && JSON.stringify(o.fixedPalette[0]) === JSON.stringify({ r: 0x1d, g: 0x1b, b: 0x3a }), JSON.stringify(o.fixedPalette?.[0]));
    const fills = new Set(await circleFills());
    const pal = new Set(evening.colors);
    check('結果の色はすべてそのパレットの中', fills.size > 0 && [...fills].every((c) => pal.has(c)), `${fills.size} 色`);
    check('色の編集の見出しは N 色（N ≤ 12）', (await resultColors()) <= 12 && (await resultColors()) >= 2);
    await shotChecked('i-applied-light');
    // 色の編集は当てたパレットの上でも効く
    const circles0 = await count('#pal .pc-c');
    await settle(() => ev(`document.querySelector('#pal .pal-sim-in').value = '0.2'; document.querySelector('#pal .pal-sim-in').dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pal [data-act="similar"]').click()`));
    check('色の編集（近い色をまとめる）も効く', (await count('#pal .pc-c')) < circles0, `${circles0} → ${await count('#pal .pc-c')}`);
    await pressUndo();
    await sleep(500);
    // 別の画像でも残る
    await loadImage(F('col-b.png'));
    check('別の画像を開いても、当てているパレットは残る', !(await ev(`document.querySelector('[data-r="applied"]').hidden`)) && (await lastOpts()).fixedPalette?.length === 12);
    const fills2 = new Set(await circleFills());
    check('新しい画像の結果もパレットの色だけ', fills2.size > 0 && [...fills2].every((c) => pal.has(c)));
    await reload();
    await loadImage(F('col-a.png'));
    check('読み込み直しても当てたまま（保存された設定）', !(await ev(`document.querySelector('[data-r="applied"]').hidden`)));
    await loadImage(F('col-a.png'));
    await settle(() => click('#color-panel [data-act="unapply"]'));
    check('× で外す → 札が消え、色数などがまた選べる', (await ev(`document.querySelector('[data-r="applied"]').hidden`)) && (await ev(`[...document.querySelectorAll('#color-panel [data-r="seg"] button')].every((b) => !b.disabled)`)));
    check('色数は元の 16・保存した設定から fixedPalette・paletteName が消える', (await checkedSeg()) === '16' && JSON.stringify((await savedSettings()).opts) === baseOpts && !('paletteName' in (await savedSettings())));
    check('外すと元の設定の結果に戻る', (await vecHash()) === base);
  });

  await step('j', '一括で当てる: 3 枚 → ZIP・1 枚 → PNG・省く・中止・閉じる', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    await openSec('palettes');
    const nColors = await resultColors();
    await click('#color-panel [data-act="batch"]');
    await waitFor(`document.getElementById('color-batch-dialog').open`, 3000, 'ダイアログ');
    check('ダイアログ: 「N 色を使います（今の結果の色）」と色の帯', new RegExp(`^${nColors} 色を使います`).test(await text('[data-b="pal-line"]')) && (await count('[data-b="pal-band"] i')) === nColors, await text('[data-b="pal-line"]'));
    check('画像が無いあいだは実行ボタンが押せない', await ev(`document.querySelector('[data-b="run"]').disabled`));
    await shot('j-dialog-empty');
    await setFile('[data-b="files"]', F('col-a.png'), F('col-b.png'), F('col-c.png'));
    await sleep(200);
    check('3 枚が並び、ボタンは「3 枚に当てる」', (await count('[data-b="list"] li')) === 3 && (await text('[data-b="run"]')) === '3 枚に当てる');
    await shot('j-dialog-3');
    await click('[data-b="run"]');
    await waitFor(`/3 枚に当てました/.test(document.querySelector('[data-b="sum"]').textContent)`, 60000, '一括の完了');
    check('3 枚とも済み・ボタンは「ZIP で保存」', (await count('[data-state="done"]')) === 3 && (await text('[data-b="save"]')) === 'ZIP で保存');
    await shot('j-dialog-done');
    await click('[data-b="save"]');
    const z = await downloaded();
    const files = readZip(z.buf);
    check('ZIP の名前は …-reduced.zip・中は 3 枚の PNG（<元の名前>.png）', /-reduced\.zip$/.test(z.name) && files.map((f) => f.name).sort().join(',') === 'col-a.png,col-b.png,col-c.png', `${z.name}: ${files.map((f) => f.name)}`);
    const u0 = await uniqueColors(files[0].data);
    check('PNG は元と同じ大きさ（480×360）', u0.w === 480 && u0.h === 360, `${u0.w}×${u0.h}`);
    const uAll = await Promise.all(files.map((f) => uniqueColors(f.data)));
    check('既定（縁をなめらか OFF）の一括は、色の種類がパレットの色数以内（3 枚とも）', uAll.every((u) => u.n <= nColors && u.n >= 2), `${uAll.map((u) => u.n)} / ${nColors}`);
    check('「縁をなめらかに」は既定で OFF', (await ev(`document.querySelector('[data-b="smooth"]').checked`)) === false);
    // 縁をなめらかに OFF（既定）→ パレットの色だけ
    await ev(`document.querySelector('[data-b="close"]').click()`);
    await waitFor(`!document.getElementById('color-batch-dialog').open`, 3000);
    check('閉じたあとにもう一度開くと空', await (async () => { await click('#color-panel [data-act="batch"]'); await sleep(200); return (await count('[data-b="list"] li')) === 0; })());
    await setFile('[data-b="files"]', F('col-b.png'));
    await sleep(150);
    check('1 枚なら「1 枚に当てる」', (await text('[data-b="run"]')) === '1 枚に当てる');
    await click('[data-b="run"]');
    await waitFor(`/1 枚に当てました/.test(document.querySelector('[data-b="sum"]').textContent)`, 60000);
    check('1 枚だけなら「PNG で保存」', (await text('[data-b="save"]')) === 'PNG で保存');
    await click('[data-b="save"]');
    const one = await downloaded();
    const u1 = await uniqueColors(one.buf);
    check('1 枚の保存は PNG そのまま（col-b.png）で、色は使う色の数以内（縁をなめらかに OFF）', one.name === 'col-b.png' && u1.n <= nColors && u1.n >= 2, `${one.name}: ${u1.n} 色 / ${nColors}`);
    // 省く・失敗。閉じてすぐ開き直す（'close' は遅れて届く。新しい回を壊さない）
    await ev(`(() => { document.querySelector('[data-b="close"]').click(); document.querySelector('#color-panel [data-act="batch"]').click(); return true; })()`);
    await sleep(300);
    check('閉じてすぐ開き直しても、遅れて届く close で閉じられない', await ev(`document.getElementById('color-batch-dialog').open`));
    await setFile('[data-b="files"]', F('huge.png'), F('broken.png'), F('col-c.png'));
    await waitFor(`(() => { const b = document.querySelector('[data-b="run"]'); return !b.disabled && b.textContent === '3 枚に当てる'; })()`, 10000, '3 枚の登録'); // 固定の待ちだと、登録が画面に出る前に押してしまうことがある
    // 大きすぎる絵はデコードせずに（ヘッダの寸法で）省く: createImageBitmap を包んで、huge.png で呼ばれないことと、省くまでの時間を見る
    await ev(`window.__cib = []; if (!window.__cibHook) { window.__cibHook = true; const o = window.createImageBitmap; window.createImageBitmap = function (src, ...a) { window.__cib.push(src && src.name ? src.name : String(src)); return o.call(this, src, ...a); }; } true`);
    await click('[data-b="run"]');
    const tSkip0 = Date.now();
    await waitFor(`document.querySelector('[data-b="list"] li').dataset.state === 'skip'`, 90000, 'huge.png が省かれる');
    const tSkip = Date.now() - tSkip0;
    await waitFor(`!document.querySelector('[data-b="sum"]').hidden && /に当てました/.test(document.querySelector('[data-b="sum"]').textContent)`, 90000, '省く・失敗の回');
    const cib = await ev(`window.__cib`);
    check('huge.png は実行から 2 秒以内に省かれる', tSkip <= 2000, `${tSkip} ms`);
    check('huge.png はデコードされない（createImageBitmap が huge.png で呼ばれていない）。broken.png・col-c.png は呼ばれる', !cib.includes('huge.png') && cib.includes('broken.png') && cib.includes('col-c.png'), JSON.stringify(cib));
    const rows = await ev(`[...document.querySelectorAll('[data-b="list"] li')].map((li) => li.querySelector('.lname').textContent + '|' + li.dataset.state + '|' + (li.querySelector('.cb-why')?.textContent ?? ''))`);
    check('2,400 万画素超は省く（理由つき）', /^huge\.png\|skip\|大きすぎます/.test(rows[0]), rows[0]);
    check('読めない画像は省く（理由つき）', /^broken\.png\|skip\|読み込めません/.test(rows[1]), rows[1]);
    check('のこりは当たる・まとめの 1 行', /^col-c\.png\|done/.test(rows[2]) && /1 枚に当てました（2 枚は省きました）/.test(await text('[data-b="sum"]')), await text('[data-b="sum"]'));
    await shot('j-dialog-skip');
    await ev(`document.querySelector('[data-b="close"]').click()`);
    // 中止
    await click('#color-panel [data-act="batch"]');
    await setFile('[data-b="files"]', ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => F(`big-${i}.png`)));
    await sleep(150);
    check('8 枚が並び、5 行を超えたら一覧の中でスクロール', (await count('[data-b="list"] li')) === 8 && (await ev(`(() => { const l = document.querySelector('[data-b="list"]'); return l.scrollHeight > l.clientHeight && l.clientHeight < 200; })()`)));
    await ev(`window.__ticks = 0; window.__tk = setInterval(() => window.__ticks++, 50); true`);
    await click('[data-b="run"]');
    await waitFor(`document.querySelectorAll('[data-b="list"] li[data-state="done"]').length >= 1`, 60000, '1 枚目');
    const t0 = await ev(`window.__ticks`);
    await sleep(1000);
    const t1 = await ev(`window.__ticks`);
    check('計算中も画面は固まらない（1 秒に 50ms の刻みが 12 回以上）', t1 - t0 >= 12, `${t1 - t0} 回`);
    check('進み具合「n / 8　name.png」と「中止」', /^\d+ \/ 8　big-\d\.png$/.test(await text('[data-b="prog-text"]')) && (await text('[data-b="close"]')) === '中止', await text('[data-b="prog-text"]'));
    await shot('j-dialog-running');
    await click('[data-b="close"]');
    await sleep(300);
    const st = await ev(`[...document.querySelectorAll('[data-b="list"] li')].map((li) => li.dataset.state)`);
    check('中止: 終わった分は済み・のこりは「中止」', st.includes('done') && st.includes('cancel') && !st.includes('run'), st.join(','));
    check('中止のあとも保存できる（済みの分）', (await text('[data-b="save"]')).length > 0 && !(await ev(`document.querySelector('[data-b="save"]').hidden`)) && /中止しました/.test(await text('[data-b="sum"]')));
    await ev(`clearInterval(window.__tk); document.querySelector('[data-b="close"]').click()`);
    // 途中で閉じる
    await click('#color-panel [data-act="batch"]');
    await setFile('[data-b="files"]', ...[1, 2, 3, 4].map((i) => F(`big-${i}.png`)));
    await click('[data-b="run"]');
    await waitFor(`document.querySelector('[data-b="list"] li[data-state="run"]')`, 20000, '処理中');
    await ev(`document.getElementById('color-batch-dialog').close()`);
    await sleep(1500);
    await click('#color-panel [data-act="batch"]');
    check('実行中にダイアログを閉じる → 止まり、開き直すと空', (await count('[data-b="list"] li')) === 0 && !(await ev(`document.querySelector('[data-b="prog"]').offsetParent`)), '');
    await ev(`document.getElementById('color-batch-dialog').close()`);
    // 51 枚
    await click('#color-panel [data-act="batch"]');
    const many = Array.from({ length: 52 }, () => F('col-a.png'));
    await setFile('[data-b="files"]', ...many.slice(0, 1));
    await ev(`(() => { const dt = new DataTransfer(); for (let i = 0; i < 55; i++) dt.items.add(new File([new Uint8Array([1])], 'f' + i + '.png', { type: 'image/png' })); const inp = document.querySelector('[data-b="files"]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(300);
    check('50 枚が上限（それ以上は入れず toast）', (await count('[data-b="list"] li')) === 50 && /50 枚まで/.test(await toastText()), `${await count('[data-b="list"] li')} / ${await toastText()}`);
    await ev(`document.getElementById('color-batch-dialog').close()`);
  });

  await step('k', 'HEX の欄・コピー・Ctrl+Z', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    const pickFirstCircle = async () => {
      const p = await ev(`(() => { const c = document.querySelector('#pal .pc-c'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await mouseClick(p.x, p.y);
      await sleep(200);
    };
    await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; document.querySelector('#pal').scrollIntoView({ block: 'center' })`);
    await pickFirstCircle();
    check('円を選ぶと HEX の欄が出て、今の色が入る', (await ev(`!document.querySelector('.pal-hex-in').hidden`)) && /^#[0-9a-f]{6}$/.test(await ev(`document.querySelector('.pal-hex-in').value`)) && (await ev(`document.querySelector('.pal-hex-in').value`)) === (await text('.pal-hex')));
    const selFill = () => ev(`document.querySelector('#pal .pc-c.sel')?.getAttribute('fill')`);
    const orig = await selFill();
    const typeHex = async (v) => { await ev(`(() => { const i = document.querySelector('.pal-hex-in'); i.focus(); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(200); };
    await typeHex('#ff0000');
    check('#ff0000 → 色が変わる', (await selFill()) === '#ff0000', await selFill());
    await typeHex('zz');
    check('だめな値は枠が警告色で、当てない', (await ev(`document.querySelector('.pal-hex-in').classList.contains('invalid')`)) && (await selFill()) === '#ff0000');
    check('警告の枠は --warn の色', await ev(`(() => { const p = document.createElement('span'); p.style.color = 'var(--warn)'; document.body.append(p); const w = getComputedStyle(p).color; p.remove(); return getComputedStyle(document.querySelector('.pal-hex-in')).borderTopColor === w; })()`));
    await typeHex('#12');
    check('桁が足りない値も当てない', (await ev(`document.querySelector('.pal-hex-in').classList.contains('invalid')`)) && (await selFill()) === '#ff0000');
    await ev(`document.querySelector('.pal-hex-in').blur()`);
    await sleep(200);
    check('欄を離れると今の色に戻り、警告も消える', (await ev(`document.querySelector('.pal-hex-in').value`)) === '#ff0000' && !(await ev(`document.querySelector('.pal-hex-in').classList.contains('invalid')`)));
    await typeHex('3F3C39');
    check('# なし・大文字でも当たる（#3f3c39）', (await selFill()) === '#3f3c39', await selFill());
    await typeHex('f0a');
    check('3 桁は 6 桁に直す（#ff00aa）', (await selFill()) === '#ff00aa', await selFill());
    await ev(`document.querySelector('.pal-hex-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true`);
    await sleep(300);
    // 履歴: 確定のあと Ctrl+Z で 1 つ前（#3f3c39 は途中なので、確定は 1 件。元の色に戻る）
    await ev(`document.activeElement.blur?.(); true`);
    await pressUndo();
    await sleep(300);
    check('Ctrl+Z で確定前の色に戻る', (await selFill()) === orig, `${await selFill()} / 元 ${orig}`);
    // コピー
    await ev(`document.getElementById('toast').hidden = true`);
    await click('.pal-hex');
    await sleep(300);
    check('HEX を押すと toast「… をコピーしました」', new RegExp(`${orig} をコピーしました`).test(await toastText()), await toastText());
    await shot('k-hex');
  });

  await step('l', '256 色: 一覧が出る・円は 64 色まで', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('rich.png'));
    await gotoWs('color');
    const t0 = Date.now();
    await settle(() => setCount(256), 180000);
    const sec = (Date.now() - t0) / 1000;
    const n = await resultColors();
    console.log(`      256 色のベクター化: ${sec.toFixed(1)} 秒・結果 ${n} 色`);
    check('結果が 64 色を超える（円の上限を確かめられる）', n > 64, `${n} 色`);
    check('円は 64 色まで・「ほか n 色」の 1 行', (await count('#pal .pc')) <= 64 && (await ev(`!document.querySelector('.pal-more').hidden`)) && new RegExp(`ほか ${n - 64} 色`).test(await text('.pal-more')), `${await count('#pal .pc')} 円 / ${await text('.pal-more')}`);
    await ev(`document.querySelector('#pal [data-tab="list"]').click()`);
    const t1 = Date.now();
    await waitFor(`document.querySelectorAll('#pal .pal-dot').length >= ${n}`, 10000, '一覧');
    check(`一覧には全部の色が出る（${n} 個・${Date.now() - t1}ms）`, (await count('#pal .pal-dot')) >= n);
    // 一覧で選べる・つまり引っかからない（クリックして選択の表示が出るまで）
    const t2 = Date.now();
    await ev(`document.querySelectorAll('#pal .pal-dot')[200]?.click()`);
    await waitFor(`!document.querySelector('.pal-ops').hidden`, 3000, '選択');
    check('256 色の一覧でも押してすぐ選べる', Date.now() - t2 < 1500, `${Date.now() - t2}ms`);
    await ev(`document.querySelector('#pal').scrollIntoView()`);
    await shotChecked('l-256-list');
    await ev(`document.querySelector('#pal [data-tab="circle"]').click()`);
    await sleep(400);
    check('円のタブに戻しても 64 以内', (await count('#pal .pc')) <= 64);
    await shotChecked('l-256-circle');
  });

  await step('m', '見た目の点検: 幅 1280/1000/760/375 × ライト/ダーク（比べた後・6 件・適用中）', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(16));
    await openSec('quantizer'); await openSec('protect'); await openSec('palettes');
    for (const nm of ['夕方', 'ネオン', 'モノクロ風', '森', 'とても長い名前のパレットがここに入ります', '6 件目']) {
      await click('#color-panel [data-act="save"]');
      await ev(`document.querySelector('[data-r="save-name"]').value = ${JSON.stringify(nm)}`);
      await pressEnter();
      await sleep(150);
    }
    await click('#color-panel [data-act="compare"]');
    await waitFor(`document.querySelectorAll('.cl-c-img').length === 4`, 40000, '比べる');
    await click('[data-p="outline"]'); await click('[data-p="skin"]');
    await settle(async () => {});
    await sleep(400);
    // 保護を変えたので比べた結果は消える。もう一度比べる
    await click('#color-panel [data-act="compare"]');
    await waitFor(`document.querySelectorAll('.cl-c-img').length === 4`, 40000, '比べる 2');
    for (const [w, dark] of [[1280, false], [1280, true], [1000, false], [1000, true], [760, false], [760, true], [375, false], [375, true]]) {
      await setSize(w, w === 375 ? 812 : 800, dark);
      await sleep(400);
      await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; true`);
      const tag = `${w}-${dark ? 'dark' : 'light'}`;
      const h = await hshift();
      const o = await outOfBounds();
      const wp = await wrapProbe(WRAP_SEL);
      check(`${tag}: 横ずれ・はみ出し・語の途中の折り返しなし（比べた後）`, h.length === 0 && o.length === 0 && wp.bad.length === 0, JSON.stringify({ h, o, wp: wp.bad }));
      if (w === 1280 || w === 375) {
        await ev(`document.querySelector('details[data-sec="quantizer"]').scrollIntoView({ block: 'start' }); true`);
        await shot(`m-compare-${tag}`);
      }
    }
    // 適用中
    await setSize(1280, 800, false);
    await settle(() => ev(`[...document.querySelectorAll('.cl-prow')].find((r) => r.querySelector('.cl-pname').textContent.startsWith('とても長い')).querySelector('.cl-prow-main').click()`));
    for (const [w, dark] of [[1280, false], [1280, true], [1000, false], [760, false], [375, false], [375, true]]) {
      await setSize(w, w === 375 ? 812 : 800, dark);
      await sleep(400);
      await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; document.scrollingElement.scrollTop = 0; true`);
      const tag = `${w}-${dark ? 'dark' : 'light'}`;
      const h = await hshift();
      const o = await outOfBounds();
      const wp = await wrapProbe(WRAP_SEL);
      check(`${tag}: 適用中も横ずれ・はみ出し・語の途中の折り返しなし`, h.length === 0 && o.length === 0 && wp.bad.length === 0, JSON.stringify({ h, o, wp: wp.bad }));
      if (w === 1280 || w === 375) await shot(`m-applied-${tag}`);
    }
    // 色の編集の欄（選んだ色の操作・HEX の欄）
    await settle(() => click('#color-panel [data-act="unapply"]'));
    await setSize(1280, 800, false);
    await ev(`document.querySelector('details[data-sec="quantizer"]').open = false; document.querySelector('details[data-sec="protect"]').open = false; document.querySelector('details[data-sec="palettes"]').open = false; true`);
    await sleep(200);
    const p = await ev(`(() => { const c = document.querySelector('#pal .pc-c'); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await sleep(200);
    const p2 = await ev(`(() => { const r = document.querySelector('#pal .pc-c').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouseClick(p2.x, p2.y);
    await sleep(250);
    await shotChecked('m-pal-ops-1280-light');
    await setSize(1280, 800, true);
    await sleep(300);
    await shotChecked('m-pal-ops-1280-dark');
    await setSize(375, 812, false);
    await sleep(300);
    await shotChecked('m-pal-ops-375-light');
    await setSize(1280, 800, false);
  });

  await step('n', '意地悪な操作', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    // 1) 色数を連打
    const n0 = await vz();
    await ev(`(async () => { for (const n of [8, 16, 32, 64, 8, 16, 4, 32, 8, 16]) { document.querySelector('#color-panel [data-r="seg"] button[data-n="' + n + '"]').click(); await new Promise((r) => setTimeout(r, 30)); } return true; })()`);
    await waitFor(`window.__vz > ${n0} && ${idle}`, 60000, '連打のあと');
    await sleep(400);
    check('連打: 最後に押した 16 が反映され、結果もその数以下', (await checkedSeg()) === '16' && ((await lastOpts()).colors === 16) && (await resultColors()) <= 16, `${await checkedSeg()} / ${(await lastOpts()).colors} / ${await resultColors()}`);
    check('連打のあと、進捗は出たままにならない', await ev(idle));
    // 2) 比べている最中に画像を開く
    await openSec('quantizer');
    await ev(`window.__t = 0; true`);
    await click('#color-panel [data-act="compare"]');
    check('比べ始めると回る印が出る・ボタンは押せない', (await ev(`!document.querySelector('[data-r="cmp-spin"]').hidden`)) && (await ev(`document.querySelector('#color-panel [data-act="compare"]').disabled`)));
    await loadImage(F('col-c.png'));
    await sleep(2500);
    check('比べている最中に別の画像を開く → 古い結果は出ず、印は消え、ボタンはまた押せる', (await count('.cl-c-img')) === 0 && (await ev(`document.querySelector('[data-r="cmp-spin"]').hidden && !document.querySelector('#color-panel [data-act="compare"]').disabled`)));
    // 比べている最中に色数を変える
    await click('#color-panel [data-act="compare"]');
    await setCount(8);
    await sleep(2500);
    check('比べている最中に色数を変える → 古い結果は出ない', (await count('.cl-c-img')) === 0 && (await ev(`!document.querySelector('#color-panel [data-act="compare"]').disabled`)));
    // 3) 壊れたファイル・0 色・1 色
    await openSec('palettes');
    const before = (await lib0()).length;
    for (const [f, re] of [['broken.json', /./], ['zero.hex', /色が 1 つも見つかりませんでした/], ['one.hex', /1 色だけ/], ['notpal.hex', /./]]) {
      await ev(`document.getElementById('toast').hidden = true`);
      await setFile('[data-r="file"]', F(f));
      await waitFor(`!document.getElementById('toast').hidden`, 5000, `${f} の toast`);
      const t = await toastText();
      check(`${f}: 読めないときは toast（エラー表示）で、一覧は増えない・当たらない`, re.test(t) && (await ev(`document.getElementById('toast').classList.contains('error')`)) && (await lib0()).length === before && (await ev(`document.querySelector('[data-r="applied"]').hidden`)), t);
    }
    // 4) 保存の欄を開いたまま画像を替える・Esc でやめる
    await click('#color-panel [data-act="save"]');
    await ev(`document.querySelector('[data-r="save-name"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    check('保存の欄は Esc でやめられる', await ev(`document.querySelector('[data-r="save-form"]').hidden`));
    // 5) 当てたまま画像を開く・色の編集と設定の変更を交互に・Ctrl+Z
    await settle(() => setCount(16));
    const circles = () => count('#pal .pc-c');
    const base = await circles();
    await settle(() => ev(`document.querySelector('#pal .pal-sim-in').value = '0.2'; document.querySelector('#pal .pal-sim-in').dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pal [data-act="similar"]').click(); true`));
    const edited = await circles();
    check('近い色をまとめる → 円が減る', edited < base, `${base} → ${edited}`);
    await pressUndo();
    await waitFor(`${idle}`, 30000);
    await sleep(800);
    check('Ctrl+Z で元の円の数に戻る', (await circles()) === base, `${await circles()} / ${base}`);
    await settle(() => ev(`document.querySelector('#pal [data-act="similar"]').click(); true`));
    const n1 = await vz();
    await ev(`document.getElementById('toast').hidden = true`);
    await setCount(32);
    await waitFor(`/色の編集を取り消しました/.test(document.getElementById('toast').textContent) && !document.getElementById('toast').hidden`, 5000, '取り消しの toast');
    await waitFor(`window.__vz > ${n1} && ${idle}`, 60000);
    check('取り消しのあと「元に戻す」は押せない', await ev(`document.querySelector('#pal [data-act="undo"]').disabled`));
    await pressUndo();
    await sleep(500);
    check('その状態の Ctrl+Z は何も壊さない（色数はそのまま 32）', (await checkedSeg()) === '32' && (await ev(idle)));
    const n2 = await vz();
    await ev(`document.querySelector('#pal [data-act="similar"]').click(); true`);
    await waitFor(`window.__vz > ${n2} && ${idle}`, 60000);
    const c2 = await circles();
    await settle(() => click('[data-p="outline"]'));
    await pressUndo();
    await sleep(500);
    check('保護を変えたあとの Ctrl+Z も落ちない（円が表示されている）', (await circles()) > 0 && c2 > 0);
    await settle(() => click('[data-p="outline"]'));
    // 同じ名前を続けて 2 回保存（f で確認済みの名前付けを、素早く）
    await click('#color-panel [data-act="save"]'); await pressEnter(); await sleep(100);
    await click('#color-panel [data-act="save"]'); await pressEnter(); await sleep(250);
    const names = await ev(`[...document.querySelectorAll('.cl-pname')].map((x) => x.textContent)`);
    check('素早く 2 回保存しても名前は重ならない', new Set(names).size === names.length && names.length === before + 2, names.join(' / '));
  });

  await step('o', '一括のダイアログの見た目: 幅 1280/760/375 × ライト/ダーク（空・並べた後・結果）', async () => {
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    await openSec('palettes');
    for (const [w, hgt, dark] of [[1280, 800, false], [1280, 800, true], [760, 800, false], [375, 812, false], [375, 812, true]]) {
      const tag = `${w}-${dark ? 'dark' : 'light'}`;
      await setSize(w, hgt, dark);
      await sleep(300);
      await ev(`document.getElementById('color-batch-dialog').open && document.getElementById('color-batch-dialog').close(); true`);
      await click('#color-panel [data-act="batch"]');
      await waitFor(`document.getElementById('color-batch-dialog').open`, 3000);
      const fit = () => ev(`(() => { const d = document.getElementById('color-batch-dialog'); const r = d.getBoundingClientRect(); const b = d.querySelector('.dialog-body'); return { inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, bodyX: b.scrollWidth > b.clientWidth, r: [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom)] }; })()`);
      let f = await fit();
      let wp = await wrapProbe('.cb-why, .cb-sum, .cb-drop-text, .cb-pal-line, .cb-empty');
      check(`${tag}: 空のダイアログが画面に収まり、横にあふれず、折り返しも自然`, f.inView && !f.bodyX && wp.bad.length === 0, JSON.stringify({ f, bad: wp.bad }));
      await setFile('[data-b="files"]', F('huge.png'), F('broken.png'), F('col-a.png'), F('col-b.png'), F('col-c.png'), F('big-1.png'));
      await sleep(200);
      f = await fit();
      check(`${tag}: 6 枚並べても収まる`, f.inView && !f.bodyX, JSON.stringify(f));
      await click('#color-batch-dialog [data-b="run"]');
      await waitFor(`!document.querySelector('[data-b="sum"]').hidden`, 90000, '一括の完了');
      f = await fit();
      wp = await wrapProbe('.cb-why, .cb-sum, .cb-drop-text, .cb-pal-line, .cb-empty');
      check(`${tag}: 結果の後も収まり、省いた理由の折り返しも自然`, f.inView && !f.bodyX && wp.bad.length === 0, JSON.stringify({ f, bad: wp.bad }));
      if (w !== 760) await shot(`o-dialog-${tag}`);
    }
    await ev(`document.getElementById('color-batch-dialog').close(); true`);
  });

  await step('p', '独立レビューの指摘: 縁の既定・ほかの数・名前の変更・消去直後の保存・51 件目・同じ色だけ・UTF-16・壊れた保存値', async () => {
    // --- 1 一括の「縁をなめらかに」: ON のときだけ中間の色が入り、行に注記が出る
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    await openSec('palettes');
    const nCol = await resultColors();
    await click('#color-panel [data-act="batch"]');
    await waitFor(`document.getElementById('color-batch-dialog').open`, 3000, 'ダイアログ');
    check('「縁をなめらかに」は既定 OFF・欄の ? がある', (await ev(`document.querySelector('[data-b="smooth"]').checked`)) === false && (await exists('#color-batch-dialog .help-wrap .help')));
    check('? の説明に「縁にだけ、混ざった中間の色が入ります。パレットの色だけにはなりません」', /縁にだけ、混ざった中間の色が入ります。パレットの色だけにはなりません/.test(await ev(`document.querySelector('#color-batch-dialog .help-pop').textContent`)));
    await ev(`document.querySelector('[data-b="smooth"]').click()`);
    await setFile('[data-b="files"]', F('col-a.png'));
    await sleep(150);
    await click('[data-b="run"]');
    await waitFor(`/1 枚に当てました/.test(document.querySelector('[data-b="sum"]').textContent)`, 60000, 'ON の一括');
    check('ON の結果の行に「縁に中間の色あり」', (await text('[data-b="list"] li .cb-info')) === '縁に中間の色あり');
    await click('[data-b="save"]');
    const on = await downloaded();
    const uOn = await uniqueColors(on.buf);
    check('ON だと色の種類はパレットより多い（注記が本当）', uOn.n > nCol, `${uOn.n} / ${nCol}`);
    await shot('p-batch-on');
    await ev(`document.querySelector('[data-b="close"]').click()`);

    // --- 2 「ほかの数」の確定
    const other = (v, how) => ev(`(() => { const i = document.getElementById('cl-other-in'); i.focus(); i.value = ${JSON.stringify(v)}; ${how === 'enter' ? "i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))" : "i.dispatchEvent(new Event('change', { bubbles: true }))"}; return true; })()`);
    const otherState = () => ev(`({ v: document.getElementById('cl-other-in').value, on: document.querySelector('[data-r="seg"] [aria-checked="true"], [data-r="seg"] [aria-pressed="true"], [data-r="seg"] .on')?.dataset.n ?? null, c: JSON.parse(localStorage.getItem('vectorize.settings') || '{}').opts?.colors })`);
    await settle(() => other('24', 'enter'));
    check('24 → 欄は 24 のまま', (await otherState()).v === '24');
    await settle(() => other('257', 'enter'));
    let st = await otherState();
    check('257（Enter）→ 256 に直り、欄は空（256 は seg の側）', st.v === '' && st.c === 256, JSON.stringify(st));
    await settle(() => other('0', 'change'));
    st = await otherState();
    check('0（change）→ 2 に直り、欄は 2', st.v === '2' && st.c === 2, JSON.stringify(st));
    await settle(() => other('16', 'enter'));
    st = await otherState();
    check('16（seg にある数）→ 欄は空', st.v === '' && st.c === 16, JSON.stringify(st));
    for (const bad of ['-3', '3.7', '1e2', 'abc']) {
      await other('24', 'enter'); await sleep(400);
      await other(bad, 'enter');
      await sleep(300);
      st = await otherState();
      check(`読めない入力「${bad}」→ 確定で今の値（24）へ戻る`, st.v === '24' && st.c === 24, JSON.stringify(st));
    }
    await ev(`(() => { const i = document.getElementById('cl-other-in'); i.focus(); i.value = '1'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(300);
    check('入力の途中（input）では書き換えない', (await ev(`document.getElementById('cl-other-in').value`)) === '1');
    await ev(`document.getElementById('cl-other-in').blur()`);

    // --- 3 名前の変更（当てていない行でも・… メニューからも）
    await settle(() => setCount(12));
    for (const nm of ['一', '二', '三']) {
      await click('#color-panel [data-act="save"]');
      await ev(`document.querySelector('[data-r="save-name"]').value = ${JSON.stringify(nm)}`);
      await pressEnter();
      await sleep(200);
    }
    check('3 件（新しい順: 三・二・一）で、どれも当てていない', (await text('.cl-prow .cl-pname')) === '三' && (await count('.cl-prow.on')) === 0);
    check('ダブルクリックでは名前の欄にならない（効かない動作は残さない）・名前の title に「ダブルクリック」と書かない', await ev(`(() => { const t = document.querySelectorAll('.cl-prow .cl-pname')[1]; t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return !document.querySelector('.cl-rename') && !/ダブルクリック/.test(t.title); })()`));
    await ev(`[...document.querySelectorAll('.cl-prow')][1].querySelector('.cl-more').click()`);
    await ev(`[...document.querySelectorAll('.cl-mi')].find((b) => b.textContent === '名前を変える').click()`);
    await sleep(150);
    check('当てていない行（二）でも、メニューの「名前を変える」で欄になり、フォーカスが入る', (await exists('.cl-prow .cl-rename')) && (await ev(`document.activeElement.classList.contains('cl-rename')`)));
    await ev(`(() => { const i = document.querySelector('.cl-rename'); i.value = '二改'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await sleep(200);
    check('Enter で名前が変わる（二改）', (await lib0()).some((x) => x.name === '二改'));
    await ev(`[...document.querySelectorAll('.cl-prow')][2].querySelector('.cl-more').click()`);
    check('… メニューに「名前を変える」がある', await ev(`[...document.querySelectorAll('.cl-mi')].some((b) => b.textContent === '名前を変える')`));
    await ev(`[...document.querySelectorAll('.cl-mi')].find((b) => b.textContent === '名前を変える').click()`);
    await sleep(150);
    check('メニューから名前の欄になり、フォーカスが入っている', (await exists('.cl-prow .cl-rename')) && (await ev(`document.activeElement.classList.contains('cl-rename')`)));
    await ev(`(() => { const i = document.querySelector('.cl-rename'); i.value = '一改'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await sleep(200);
    check('一改に変わる', (await lib0()).some((x) => x.name === '一改'));

    // --- 4 消去の直後に保存しても、消した色が入らない
    await settle(() => setCount(8));
    await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; document.querySelector('#pal').scrollIntoView({ block: 'center' })`);
    const pt = await ev(`(() => { const c = document.querySelector('#pal .pc-c'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouseClick(pt.x, pt.y);
    await sleep(250);
    const gone = await text('.pal-hex');
    const before = await resultColors();
    const saved = await ev(`(async () => { document.querySelector('#pal [data-act="remove"]').click(); document.querySelector('#color-panel [data-act="save"]').click(); const i = document.querySelector('[data-r="save-name"]'); i.value = '消去後'; document.querySelector('[data-r="save-form"]').requestSubmit(); await new Promise((r) => setTimeout(r, 100)); return JSON.parse(localStorage.getItem('assetmaker.palettes') || '[]').find((p) => p.name === '消去後') ?? null; })()`);
    check('消去の直後（再ベクター化の前）に保存しても、消した色は入らず、色数は 1 つ減る', !!saved && !saved.colors.includes(gone) && saved.colors.length === before - 1, `${gone} / ${saved?.colors.length} / ${before}`);

    // --- 5 51 件目は保存しない（黙って消さない）
    const fifty = Array.from({ length: 50 }, (_, i) => ({ id: 'id' + i, name: 'p' + i, colors: ['#000000', '#' + (i + 1).toString(16).padStart(6, '0')], createdAt: i + 1 }));
    await open({ 'assetmaker.ws': 'color', 'assetmaker.palettes': JSON.stringify(fifty) });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    await openSec('palettes');
    await click('#color-panel [data-act="save"]');
    await sleep(200);
    check('50 件のとき保存は断り、「保存は 50 件までです。使わない物を消してください」と知らせる（欄は開かない）', /保存は 50 件までです。使わない物を消してください/.test(await toastText()) && (await ev(`document.querySelector('[data-r="save-form"]').hidden`)), await toastText());
    await setFile('#color-panel [data-r="file"]', F('evening.hex'));
    await sleep(400);
    const l50 = await lib0();
    check('ファイルの読み込みでも同じ（50 件のまま・いちばん古い p0 が残る・当たらない）', l50.length === 50 && l50.some((x) => x.id === 'id0') && /保存は 50 件までです/.test(await toastText()) && !(await ev(`!!JSON.parse(localStorage.getItem('vectorize.settings') || '{}').opts?.fixedPalette`)), `${l50.length}: ${await toastText()}`);

    // --- 7 同じ色だけのパレット / UTF-16
    await open({ 'assetmaker.ws': 'color' });
    await loadImage(F('col-a.png'));
    await gotoWs('color');
    await settle(() => setCount(8));
    await openSec('palettes');
    await setFile('#color-panel [data-r="file"]', F('same.hex'));
    await sleep(400);
    check('同じ色だけ（4 行が 1 色）は「色が 1 色だけ」で断る・保存しない', /色が 1 色だけです（2 色以上が必要です）/.test(await toastText()) && (await lib0()).length === 0, await toastText());
    await setFile('#color-panel [data-r="file"]', F('utf16.hex'));
    await waitFor(`/読み込んで当てました（3 色）/.test(document.getElementById('toast').textContent)`, 8000, 'UTF-16 の読み込み');
    check('UTF-16（BOM つき）の .hex が読めて 3 色', (await lib0())[0]?.colors.join() === '#ff0000,#00ff00,#0000ff');

    // --- 8 壊れた保存値（assetmaker.sections）
    for (const bad of ['null', '5', '[1,2]', '"x"', '{oops']) {
      const n0 = consoleErrors.length;
      await open({ 'assetmaker.ws': 'color', 'assetmaker.sections': bad });
      await sleep(500);
      const errs = consoleErrors.slice(n0).filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184/.test(e));
      check(`assetmaker.sections = ${bad} でもアプリが動く（エラーなし・色のパネルが出る・開閉を保存できる）`, errs.length === 0 && (await exists('#color-panel details[data-sec="quantizer"]')) && (await ev(`(() => { const d = document.querySelector('details[data-sec="quantizer"]'); d.open = !d.open; return true; })()`)) && (await sleep(150), await ev(`typeof JSON.parse(localStorage.getItem('assetmaker.sections')) === 'object'`)), errs.join(' | ').slice(0, 200));
    }
    await open({ 'assetmaker.ws': 'color', 'assetmaker.left': 'null' });
    check('assetmaker.left = null でもアプリが動く', (await exists('#color-panel details[data-sec="quantizer"]')));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバが無いことによる通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-color 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
