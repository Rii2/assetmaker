// 09 一括の画面の通し確認（Edge を CDP で動かす・Node 22 だけで動く。素材は sharp で作る）。
//
//   node scripts/e2e-batch.mjs --url http://127.0.0.1:5196/ --out-dir C:\tmp\e2e-batch [--steps a,b,c] [--ai-url http://127.0.0.1:5188] [--ai-off]
//
// 手順: a 画像なしで 09 を開く→空の案内→3 枚足す・重複・対応外・×→そのまま PNG に変換 / b プリセットと手順の操作（入れ切り・↑↓・設定の開閉）/
//       c 点検（SVG にはベクター化・AI なしの理由）/ d 背景（縁の色）→ 32 色 → SVG・PSD / e 壊れた画像が混じる / f 中止→残りを続ける・記録 /
//       g プリセットの保存・読み込み・書き出し・消す・今の設定から作る / h 画像を開いて、別の画面へ出て戻る（04 の結果が変わらない）/
//       i AI（--ai-url があるときだけ）/ j 見た目 / k レビューの直し（幅×ライト・ダーク・スクショ）
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { readPsd } from 'ag-psd';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5196/', out: join(tmpdir(), 'e2e-batch'), steps: null, aiUrl: null, aiOff: false };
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
mkdirSync(opt.out, { recursive: true });
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
/** AI サーバに繋ぐのは --ai-url があるときだけ。そうでなければ誰もいない所へ向ける（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const AI_URL = opt.aiUrl && !opt.aiOff ? opt.aiUrl : DEAD_AI;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 素材 -----------------------------------------------------------------------------------
const svgPic = (hue) => `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,62%)"/><stop offset="1" stop-color="hsl(${hue + 60},60%,32%)"/></linearGradient></defs>
  <rect width="480" height="360" fill="#f4efe6"/>
  <circle cx="240" cy="170" r="110" fill="url(#g)" stroke="#2a1a14" stroke-width="6"/>
  <circle cx="205" cy="150" r="14" fill="#1b2a52"/><circle cx="275" cy="150" r="14" fill="#1b2a52"/>
  <path d="M190 215 Q240 255 290 215" fill="none" stroke="#a02c3a" stroke-width="8" stroke-linecap="round"/>
  <rect x="36" y="262" width="120" height="70" fill="#d33a2f" stroke="#111" stroke-width="4"/></svg>`;
async function makeFixtures() {
  const f = (n) => join(FIX, n);
  for (const [n, hue] of [['a.png', 20], ['b.png', 140], ['c.png', 260]]) await sharp(Buffer.from(svgPic(hue))).png().toFile(f(n));
  await sharp(Buffer.from(svgPic(80))).jpeg().toFile(f('d.jpg'));
  for (let i = 1; i <= 6; i++) {
    const bw = 900, bh = 900, b = Buffer.alloc(bw * bh * 3);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const o = (y * bw + x) * 3; b[o] = (x * 255 / bw + i * 20) & 255; b[o + 1] = (y * 255 / bh) & 255; b[o + 2] = ((x + y) * 0.4 + i * 9) & 255; }
    await sharp(b, { raw: { width: bw, height: bh, channels: 3 } }).png().toFile(f(`big-${i}.png`));
  }
  writeFileSync(f('broken.png'), 'これは画像ではありません');
  writeFileSync(f('note.txt'), 'text');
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


const wrapProbe = (sel) => ev(`(() => {
  const OKA = /[\\s。、，．,.!?！？)）」』】〕・:：;；]/, OKB = /[\\s(（「『【〔・]/; const bad = []; let n = 0;
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const chars = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) { const rg = document.createRange(); for (let i = 0; i < t.data.length; i++) { rg.setStart(t, i); rg.setEnd(t, i + 1); const r = rg.getClientRects()[0]; if (r && r.width > 0) chars.push({ c: t.data[i], top: r.top, h: r.height }); } }
    if (chars.length < 2) continue; n++;
    for (let i = 1; i < chars.length; i++) { const a = chars[i - 1], b = chars[i]; if (b.top > a.top + a.h / 2 && !OKA.test(a.c) && !OKB.test(b.c) && !/[\\x21-\\x7e]/.test(a.c) && !/[\\x21-\\x7e]/.test(b.c)) bad.push((el.className || el.tagName) + ':' + chars.slice(Math.max(0, i - 5), i).map((x) => x.c).join('') + '|' + chars.slice(i, i + 5).map((x) => x.c).join('')); }
    const lastTop = chars[chars.length - 1].top; if (chars.filter((x) => Math.abs(x.top - lastTop) < 3).length === 1 && chars.some((x) => x.top < lastTop - 3)) bad.push((el.className || el.tagName) + ': 最終行が 1 文字'); }
  return { n, bad }; })()`);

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

// ---- 一括の道具 -----------------------------------------------------------------------------
const B = '#batch-stage', P = '#batch-panel';
const toastText = () => ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent.replace(/\\u00a0/g, ' ')`);
const rowCount = () => count(`${B} tbody tr`);
const rowStatuses = () => ev(`[...document.querySelectorAll('${B} tbody tr')].map((r) => r.dataset.status)`);
const rowNames = () => ev(`[...document.querySelectorAll('${B} tbody tr .c-name')].map((r) => r.title)`);
const goText = () => ev(`document.querySelector('${P} [data-bta="go"]').textContent`);
const goDisabled = () => ev(`document.querySelector('${P} [data-bta="go"]').disabled`);
const goTip = () => ev(`document.querySelector('${P} [data-bta="go"]').dataset.tip ?? ''`);
const summaryLine = () => ev(`document.querySelector('${B} [data-bt="sum"]').textContent.replace(/\\u00a0/g, ' ')`);
const finished = `!document.querySelector('${B} [data-bt="foot-done"]').hidden && document.querySelector('${B} [data-bt="foot-run"]').hidden`;
const running = `!document.querySelector('${B} [data-bt="foot-run"]').hidden`;
async function addFiles(...paths) {
  const n0 = await rowCount();
  await setFile(`${B} [data-bt="in-files"]`, ...paths);
  await sleep(300);
  return (await rowCount()) - n0;
}
async function gotoBatch() { await gotoWs('batch'); await sleep(300); }
const stepSwitch = (k) => `${P} .bt-step[data-kind="${k}"] .bt-sw input`;
const setStep = async (k, on) => { if ((await ev(`document.querySelector('${stepSwitch(k)}').checked`)) !== on) await click(stepSwitch(k)); };
const openStep = async (k) => { if ((await ev(`document.querySelector('${P} .bt-step[data-kind="${k}"] .bt-step-title').getAttribute('aria-expanded')`)) !== 'true') await click(`${P} .bt-step[data-kind="${k}"] .bt-step-title`); };
const pickSeg = (k, label, v) => click(`${P} .bt-step[data-kind="${k}"] [role="radiogroup"][aria-label="${label}"] button[data-bv="${v}"]`);
const stepOrder = () => ev(`[...document.querySelectorAll('${P} .bt-step')].map((e) => e.dataset.kind)`);
const outSwitch = (i) => `${P} .bt-out-sw:nth-child(${i + 1}) input`;
const setOut = async (i, on) => { if ((await ev(`document.querySelector('${outSwitch(i)}').checked`)) !== on) await click(outSwitch(i)); };
const setSuffix = (v) => ev(`(() => { const i = document.querySelector('${P} [data-bts="suffix"]'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return i.value; })()`);
async function pickPreset(label) {
  await click(`${P} [data-bta="preset-menu"]`);
  await waitFor(`!!document.querySelector('.bt-menu')`, 3000, 'メニュー');
  await ev(`(() => { const b = [...document.querySelectorAll('.bt-menu .cl-mi')].find((x) => x.textContent.startsWith(${JSON.stringify(label)})); if (!b) throw new Error('項目が無い: ' + ${JSON.stringify(label)}); b.click(); return true; })()`);
  await sleep(250);
}
async function moreMenu(label) {
  await click(`${P} [data-bta="preset-more"]`);
  await waitFor(`!!document.querySelector('.bt-menu')`, 3000, 'メニュー');
  await ev(`(() => { const b = [...document.querySelectorAll('.bt-menu .cl-mi')].find((x) => x.textContent.startsWith(${JSON.stringify(label)})); if (!b) throw new Error('項目が無い: ' + ${JSON.stringify(label)}); if (b.disabled) return false; b.click(); return true; })()`);
  await sleep(250);
}
const presetName = () => text(`${P} [data-bts="preset-name"]`);
const descLine = () => text(`${P} [data-bts="desc"]`);
/** 押して終わりまで待つ。保存していない ZIP の結果があるときの確かめには「最初から処理する」で答える。 */
const runAndWait = async (ms = 120000) => { await click(`${P} [data-bta="go"]`); if (await exists('dialog.bt-confirm[open]')) { await click('dialog.bt-confirm [data-v="yes"]'); await sleep(200); } await waitFor(finished, ms, '一括の終わり'); await sleep(200); };
async function saveZipFiles() {
  await ev(`window.__dl = null; true`);
  await click(`${B} [data-bta="zip"]`);
  const d = await downloaded();
  return { name: d.name, files: readZip(d.buf) };
}
const fresh = async () => { await open({}); await gotoBatch(); };
const hashVec = () => ev(`(async () => { const s = document.getElementById('img-vec').getAttribute('src'); if (!s) return 'none'; const t = await (await fetch(s)).text(); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return t.length + ':' + h; })()`);
const ALL_STEPS = ['restore', 'cutout', 'lineart', 'reduce', 'vectorize', 'optimize'];

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  const F = await makeFixtures();
  await connect();

  await step('a', '画像なしで 09 を開く→空の案内→3 枚足す・重複・対応外・×→そのまま PNG に変換（ZIP）', async () => {
    await open({});
    check('画像を開いていない（空の状態）', (await ev(`document.getElementById('app').dataset.state`)) === 'empty');
    await gotoBatch();
    check('画像なしで 09 が開く', (await ev(`document.getElementById('app').dataset.ws`)) === 'batch');
    check('空の案内「画像やフォルダをここへ落とす」', /画像やフォルダをここへ落とす/.test(await text(`${B} .bt-drop`)));
    check('「画像を選ぶ…」「フォルダを選ぶ…」と注記', (await text(`${B} .bt-pick`)).includes('画像を選ぶ…') && (await text(`${B} .bt-pick`)).includes('フォルダを選ぶ…') && /500 枚まで/.test(await text(`${B} .bt-limit`)));
    check('実行の鍵は「画像がありません」', (await goDisabled()) && (await goTip()) === '画像がありません', await goTip());
    await shot('a1-empty');
    const n = await addFiles(F('a.png'), F('b.png'), F('c.png'));
    check('3 枚足せる', n === 3 && (await rowCount()) === 3);
    check('見出しの「3 枚・…」', /^3 枚・/.test(await text(`${B} [data-bt="count"]`)), await text(`${B} [data-bt="count"]`));
    check('全部「待ち」', (await rowStatuses()).every((s) => s === 'waiting'));
    await shot('a2-added3');
    const n2 = await addFiles(F('a.png'), F('note.txt'));
    check('同じ画像は足さない・対応外は省く（toast）', n2 === 0 && /1 つは対応していない形式なので省きました/.test(await toastText()), await toastText());
    await click(`${B} tbody tr:nth-child(2) .bt-x`);
    check('× で 1 枚外れる', (await rowCount()) === 2 && !(await rowNames()).includes('b.png'));
    await addFiles(F('b.png'));
    check('外した物はまた足せる', (await rowCount()) === 3);
    for (const k of ALL_STEPS) await setStep(k, false);
    await setOut(0, true); await setOut(1, false); await setOut(2, false);
    await setSuffix('-out');
    check('末尾は -out・例は a-out.png', (await text(`${P} [data-bts="ex"]`)) === 'a-out.png');
    check('実行ボタン「3 枚を処理する」・押せる', (await goText()) === '3 枚を処理する' && !(await goDisabled()), (await goText()) + ' / ' + (await goTip()));
    await runAndWait();
    check('3 枚とも完了', (await rowStatuses()).every((s) => s === 'done'), (await rowStatuses()).join());
    check('下の帯の要約', /3/.test(await summaryLine()), await summaryLine());
    const z = await saveZipFiles();
    const names = z.files.map((x) => x.name).sort();
    check('ZIP は 3 ファイル・名前に末尾 -out', names.length === 3 && names.every((x) => /-out\.png$/.test(x)), names.join());
    check('中身は PNG', z.files.every((x) => x.data.subarray(1, 4).toString() === 'PNG'));
    check('ZIP の名前', /^batch-\d{8}-\d{4}\.zip$/.test(z.name), z.name);
    await shot('a3-finished');
  });

  await step('b', '4 つの組み込み・手順の入れ切り・↑↓・設定の開閉', async () => {
    await fresh();
    const names = [];
    for (const label of ['きれいにする', '背景を除く', '32 色にそろえる', '素材にする']) {
      if (!names.length) { await click(`${P} [data-bta="preset-menu"]`); await waitFor(`!!document.querySelector('.bt-menu')`, 3000); await shot('b1-preset-menu'); await press('Escape', 'Escape', 27); await sleep(150); }
      await pickPreset(label);
      names.push(`${await presetName()} | ${await descLine()}`);
    }
    check('4 つとも名前と一言が違う', new Set(names).size === 4, names.join(' // '));
    check('「素材にする」の一言に SVG・PSD が出る', /SVG/.test(names[3]) && /PSD/.test(names[3]), names[3]);
    await pickPreset('32 色にそろえる');
    const on = await ev(`[...document.querySelectorAll('${P} .bt-step')].map((e) => e.dataset.kind + ':' + (e.querySelector('.bt-sw input').checked ? 1 : 0)).join()`);
    check('「32 色にそろえる」は減色だけ入る', on === 'restore:0,cutout:0,lineart:0,reduce:1,vectorize:0,optimize:0', on);
    const body = `${P} .bt-step[data-kind="reduce"] .bt-step-body`;
    check('設定は閉じている', await ev(`document.querySelector('${body}').hidden`));
    await openStep('reduce');
    check('設定が開く', !(await ev(`document.querySelector('${body}').hidden`)));
    check('色数は 32', (await ev(`document.querySelector('${body} .bt-count-seg [aria-checked="true"]')?.dataset.bv`)) === '32');
    await shot('b2-step-open');
    await click(`${P} .bt-step[data-kind="reduce"] .bt-step-title`);
    check('設定が閉じる', await ev(`document.querySelector('${body}').hidden`));
    const o0 = await stepOrder();
    await click(`${P} .bt-step[data-kind="reduce"] .bt-ud button:first-child`);
    const o1 = await stepOrder();
    check('↑ で減色が 1 つ上がる', o1.indexOf('reduce') === o0.indexOf('reduce') - 1, o1.join());
    check('ベクター側は動かない・↑↓ も無い', o1.slice(-2).join() === 'vectorize,optimize' && (await count(`${P} .bt-step[data-kind="vectorize"] .bt-arrow`)) === 0);
    await click(`${P} .bt-step[data-kind="reduce"] .bt-ud button:last-child`);
    check('↓ で戻る', (await stepOrder()).join() === o0.join());
    check('先頭の ↑ は押せない', await ev(`document.querySelector('${P} .bt-step:first-child .bt-ud button:first-child').disabled`));
    check('組み込みのまま触らなければ「変更あり」は出ない', await ev(`document.querySelector('${P} [data-bts="dirty"]').hidden`));
    await setStep('lineart', true);
    check('手順を入れると「変更あり」', !(await ev(`document.querySelector('${P} [data-bts="dirty"]').hidden`)));
    await openStep('restore');
    await pickSeg('restore', '倍率', '4');
    check('倍率 4× が選ばれる', (await ev(`document.querySelector('${P} .bt-step[data-kind="restore"] [aria-label="倍率"] [aria-checked="true"]').dataset.bv`)) === '4');
    const scales = () => ev(`[...document.querySelectorAll('${P} .bt-step[data-kind="restore"] [aria-label="倍率"] button')].filter((b) => !b.disabled).map((b) => b.dataset.bv).join()`);
    await click(`${P} .bt-step[data-kind="restore"] .rs-modes button[data-bv="pixel"]`);
    check('ドット絵では倍率に 6・8 が出る', (await scales()) === '2,3,4,6,8', await scales());
    await click(`${P} .bt-step[data-kind="restore"] .rs-modes button[data-bv="illustration"]`);
    check('イラストでは 6・8 は選べない', (await scales()) === '2,3,4', await scales());
  });

  await step('c', '点検: SVG にはベクター化・AI なしの理由', async () => {
    await fresh();
    await addFiles(F('a.png'));
    await setOut(1, true);
    const issues = await text(`${P} [data-bts="issues"]`);
    check('SVG を出すのにベクター化が無いと誤り・「入れる」が出る', /ベクター/.test(issues) && (await count(`${P} .bt-fix`)) >= 1, issues);
    check('実行できない理由が出る', (await goDisabled()) && (await goTip()) === '手順に直す所があります', await goTip());
    await shot('c1-issue');
    await click(`${P} .bt-fix`);
    await sleep(250);
    check('「入れる」でベクター化が入り、誤りが消える', (await ev(`document.querySelector('${stepSwitch('vectorize')}').checked`)) && !(await goDisabled()), await text(`${P} [data-bts="issues"]`));
    await setStep('cutout', true);
    await openStep('cutout');
    await pickSeg('cutout', '方法', 'ai');
    await sleep(1200);
    if (AI_URL === DEAD_AI) check('AI の工程は、AI サーバが無いと理由が出る', (await goDisabled()) && /AI/.test(await goTip()), await goTip());
    await pickSeg('cutout', '方法', 'border');
    await sleep(250);
    check('縁の色にすれば AI なしで通る', !(await goDisabled()), await goTip());
    await openStep('vectorize');
    check('ベクター化の設定に「今のベクターの設定を写す」', /今のベクターの設定を写す/.test(await text(`${P} .bt-step[data-kind="vectorize"] .bt-step-body`)));
  });

  await step('d', '背景（縁の色）→ 32 色 → SVG・PSD を 2 枚に', async () => {
    await fresh();
    await addFiles(F('a.png'), F('b.png'));
    for (const k of ['restore', 'lineart', 'optimize']) await setStep(k, false);
    await setStep('cutout', true); await openStep('cutout'); await pickSeg('cutout', '方法', 'border');
    await setStep('reduce', true);
    await setStep('vectorize', true);
    await setOut(0, true); await setOut(1, true); await setOut(2, true);
    await setSuffix('-out');
    check('実行できる', !(await goDisabled()), await goTip());
    await runAndWait(180000);
    const st = await rowStatuses();
    check('2 枚とも完了', st.every((s) => s === 'done'), st.join() + ' / ' + (await ev(`document.querySelector('${B} [data-bt="log-list"]').textContent`)).slice(0, 300));
    const z = await saveZipFiles();
    const names = z.files.map((x) => x.name).sort();
    check('3 種類 × 2 枚 = 6 ファイル', names.length === 6, names.join());
    const svg = z.files.find((x) => x.name.endsWith('.svg'));
    const psd = z.files.find((x) => x.name.endsWith('.psd'));
    check('SVG は <svg で始まる', !!svg && /^\s*(<\?xml[^>]*>\s*)?<svg/.test(svg.data.toString('utf8', 0, 200)), svg?.data.toString('utf8', 0, 60));
    check('PSD は 8BPS で始まる', !!psd && psd.data.subarray(0, 4).toString() === '8BPS');
    const png = z.files.find((x) => x.name.endsWith('.png'));
    if (png) {
      writeFileSync(join(opt.out, 'd-sample.png'), png.data);
      const m = await sharp(png.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      // 境目をなめらかに（keepEdges）の中間色が少し増えるので、全体の 0.2% 以上を占める色だけを数える。
      const cnt = new Map();
      let total = 0;
      for (let i = 0; i < m.data.length; i += 4) if (m.data[i + 3] === 255) { const k = (m.data[i] << 16) | (m.data[i + 1] << 8) | m.data[i + 2]; cnt.set(k, (cnt.get(k) ?? 0) + 1); total++; }
      const main = [...cnt.values()].filter((v) => v / total >= 0.002).length;
      const top32 = [...cnt.values()].sort((a, b) => b - a).slice(0, 32).reduce((a, b) => a + b, 0) / total;
      check('PNG は 32 色にそろっている（主な色が 32 以下・上位 32 色で 95% 以上）', main <= 32 && top32 >= 0.95, `主な色 ${main} / 上位 32 色 ${(top32 * 100).toFixed(1)}%`);
    }
  });

  await step('e', '壊れた画像が混じる→その 1 枚だけ省く・ほかは完了', async () => {
    await fresh();
    await addFiles(F('a.png'), F('broken.png'), F('b.png'));
    for (const k of ALL_STEPS) await setStep(k, false);
    await setOut(0, true); await setOut(1, false); await setOut(2, false);
    await runAndWait();
    const st = await rowStatuses();
    check('壊れた 1 枚だけ「省いた」か「失敗」・ほかは完了', st.join() === 'done,skipped,done' || st.join() === 'done,failed,done', st.join());
    const detail = await ev(`document.querySelectorAll('${B} tbody tr')[1].querySelector('.bt-detail').textContent`);
    check('一言に理由が出る', detail.length > 3, detail);
    await shot('e1-mixed');
    check('ZIP は 2 ファイル', (await saveZipFiles()).files.length === 2);
  });

  await step('f', '中止→残りは「待ち」→「残りを続ける」・記録・記録を保存', async () => {
    await fresh();
    await addFiles(...[1, 2, 3, 4, 5, 6].map((i) => F(`big-${i}.png`)));
    await setStep('restore', false); await setStep('lineart', false); await setStep('optimize', false);
    await setStep('cutout', true); await openStep('cutout'); await pickSeg('cutout', '方法', 'border');
    await setStep('reduce', true); await setStep('vectorize', true);
    await setOut(0, true); await setOut(1, true); await setOut(2, false);
    await click(`${P} [data-bta="go"]`);
    await waitFor(running, 10000, '実行中');
    check('実行中は手順の欄が触れない（fieldset disabled）', await ev(`document.querySelector('${P} fieldset').disabled`));
    check('実行中は「中止」', (await goText()) === '中止');
    check('進み具合の棒が role=progressbar', await exists(`${B} [role="progressbar"]`));
    check('実行中は一覧の × が押せない', await ev(`[...document.querySelectorAll('${B} .bt-x')].every((b) => b.disabled)`));
    await waitFor(`[...document.querySelectorAll('${B} tbody tr')].some((r) => r.dataset.status === 'done')`, 90000, '1 枚目の完了');
    await shot('f1-running');
    await click(`${B} [data-bta="cancel"]`);
    await waitFor(finished, 60000, '中止の終わり');
    const st = await rowStatuses();
    check('中止後: 完了済みはそのまま・残りは待ちか中止', st.includes('done') && st.some((s) => s === 'waiting' || s === 'cancelled'), st.join());
    const resumeHidden = await ev(`document.querySelector('${B} [data-bta="resume"]').hidden`);
    const retryHidden = await ev(`document.querySelector('${B} [data-bta="retry"]').hidden`);
    check('「残りを続ける」か「失敗をやり直す」が出る', !resumeHidden || !retryHidden, `resume hidden=${resumeHidden} retry hidden=${retryHidden}`);
    check('記録に行がある', /行/.test(await text(`${B} [data-bt="log-n"]`)), await text(`${B} [data-bt="log-n"]`));
    await ev(`document.querySelector('${B} [data-bt="log"]').open = true; true`);
    await sleep(250);
    check('記録を開くと中身が出る', (await count(`${B} [data-bt="log-list"] li`)) > 0);
    await shot('f2-cancelled-log');
    await ev(`window.__dl = null; true`);
    await click(`${B} [data-bta="save-log"]`);
    const lg = await downloaded();
    check('「記録を保存」で txt が落ちる', /\.txt$/.test(lg.name) && lg.buf.length > 10, lg.name);
    if (!resumeHidden) await click(`${B} [data-bta="resume"]`);
    if (!resumeHidden) { await sleep(300); await waitFor(finished, 240000, '続きの終わり'); }
    let st2 = await rowStatuses();
    if (st2.some((s) => s === 'cancelled' || s === 'failed')) { await click(`${B} [data-bta="retry"]`); await sleep(300); await waitFor(finished, 240000, 'やり直しの終わり'); st2 = await rowStatuses(); }
    check('続きとやり直しで全部完了', st2.every((s) => s === 'done'), st2.join());
    const z = await saveZipFiles();
    check('出力が積み上がる（6 枚 × PNG・SVG = 12）', z.files.length === 12, String(z.files.length));
  });

  await step('g', 'プリセット: 保存→再読込→書き出し→消す→読み込み・名前を変える・今の設定から作る', async () => {
    await fresh();
    await setStep('reduce', true);
    await moreMenu('名前を付けて保存');
    await ev(`document.querySelector('${P} [data-bts="name-in"]').value = 'マイ手順'; true`);
    await click(`${P} [data-bta="name-ok"]`);
    await sleep(300);
    check('保存すると名前が出て「変更あり」は消える', (await presetName()) === 'マイ手順' && (await ev(`document.querySelector('${P} [data-bts="dirty"]').hidden`)), await presetName());
    await reload(); await gotoBatch();
    check('再読み込みしても選んだまま', (await presetName()) === 'マイ手順', await presetName());
    await setStep('lineart', true);
    await reload(); await gotoBatch();
    check('保存せず直した手順もそのまま戻る（変更あり）', (await ev(`document.querySelector('${stepSwitch('lineart')}').checked`)) && !(await ev(`document.querySelector('${P} [data-bts="dirty"]').hidden`)));
    await click(`${P} [data-bta="preset-menu"]`);
    const listed = await ev(`[...document.querySelectorAll('.bt-menu .cl-mi')].map((b) => b.textContent)`);
    check('メニューに組み込み 4 つと保存した物', listed.length === 5 && listed.includes('マイ手順'), listed.join());
    await press('Escape', 'Escape', 27); await sleep(150);
    await ev(`window.__dl = null; true`);
    await moreMenu('書き出す');
    const ex = await downloaded();
    const json = JSON.parse(ex.buf.toString('utf8'));
    check('書き出した JSON は assetmaker-workflow', json.format === 'assetmaker-workflow' && /\.json$/.test(ex.name), ex.name);
    await pickPreset('マイ手順');
    await moreMenu('消す');
    await sleep(250);
    await click(`${P} [data-bta="preset-menu"]`);
    const listed2 = await ev(`[...document.querySelectorAll('.bt-menu .cl-mi')].map((b) => b.textContent)`);
    check('消した後は「まだありません」', listed2.includes('まだありません') && !listed2.includes('マイ手順'), listed2.join());
    await press('Escape', 'Escape', 27); await sleep(150);
    const jp = join(opt.out, 'exported.json');
    writeFileSync(jp, ex.buf);
    await setFile(`${P} [data-bts="in-json"]`, jp);
    await sleep(600);
    check('読み込むと戻る', (await presetName()) === 'マイ手順', await presetName());
    await moreMenu('名前を変える');
    await ev(`document.querySelector('${P} [data-bts="name-in"]').value = 'べつの名前'; true`);
    await click(`${P} [data-bta="name-ok"]`);
    await sleep(300);
    check('名前を変えられる', (await presetName()) === 'べつの名前', await presetName());
    await pickPreset('素材にする');
    await click(`${P} [data-bta="preset-more"]`);
    const dis = await ev(`[...document.querySelectorAll('.bt-menu .cl-mi')].map((x) => x.textContent + ':' + x.disabled).join()`);
    await press('Escape', 'Escape', 27); await sleep(150);
    check('組み込みは名前を変えられず、消せない', /名前を変える:true/.test(dis) && /消す:true/.test(dis), dis);
    await click(`${P} [data-bta="from-settings"]`);
    await sleep(300);
    check('「今の設定から作る」で手順が作られる（toast）', /今の設定/.test(await toastText()), await toastText());
    check('名前が「今の設定」', (await presetName()) === '今の設定', await presetName());
  });

  await step('h', '画像を開いて、一括を走らせたまま別の画面へ出て戻る。04 の結果は変わらない', async () => {
    await open({});
    await setFile('#file-input', F('a.png'));
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込み');
    await waitFor(`document.getElementById('progress').hidden`, 60000, 'ベクター化');
    await gotoWs('vector');
    await sleep(500);
    const stats0 = await text('#stats');
    const hash0 = await hashVec();
    await gotoBatch();
    await addFiles(...[1, 2, 3].map((i) => F(`big-${i}.png`)));
    await setStep('restore', false); await setStep('lineart', false); await setStep('optimize', false);
    await setStep('cutout', true); await openStep('cutout'); await pickSeg('cutout', '方法', 'border');
    await setStep('reduce', true); await setStep('vectorize', true);
    await setOut(0, true); await setOut(1, true); await setOut(2, false);
    await click(`${P} [data-bta="go"]`);
    await waitFor(running, 10000, '実行中');
    await gotoWs('vector');
    await sleep(800);
    const badge = await ev(`document.querySelector('#ws-tabs [data-ws="batch"] .ws-dot').title`);
    check('離れている間もタブの印が出る（「n/3」）', /^\d\/3$/.test(badge), badge);
    await gotoWs('color');
    await gotoBatch();
    check('戻ると走り続けている（または終わっている）', await ev(`${running} || ${finished}`));
    await waitFor(finished, 240000, '終わり');
    check('3 枚とも完了', (await rowStatuses()).every((s) => s === 'done'), (await rowStatuses()).join());
    check('終わるとタブの印が消える', await ev(`document.querySelector('#ws-tabs [data-ws="batch"] .ws-dot').hidden`));
    await gotoWs('vector');
    await sleep(500);
    const stats1 = await text('#stats');
    const hash1 = await hashVec();
    check('04 ベクターの結果の数字が一括の前後で同じ', stats0 === stats1 && stats0.length > 0, `${stats0} → ${stats1}`);
    check('04 ベクターの SVG も同じ', hash0 === hash1 && hash0 !== 'none', `${hash0} → ${hash1}`);
  });

  await step('i', 'AI: 1 枚を「背景を除く」へ（--ai-url があるときだけ）', async () => {
    if (!opt.aiUrl || opt.aiOff) { console.log('    （--ai-url なし: 飛ばす）'); return; }
    await fresh();
    await addFiles(F('a.png'));
    await pickPreset('背景を除く');
    await sleep(1200);
    check('AI サーバがあるので実行できる', !(await goDisabled()), await goTip());
    await runAndWait(300000);
    const st = await rowStatuses();
    const detail = await ev(`document.querySelector('${B} tbody tr .bt-detail').textContent`);
    check('1 枚が完了、または理由つきで失敗（gpu_busy など。一括は続く）', st[0] === 'done' || st[0] === 'failed', `${st.join()} / ${detail}`);
    console.log(`      AI の結果: ${st.join()} / ${detail}`);
    if (st[0] === 'done') {
      const z = await saveZipFiles();
      const png = z.files.find((x) => x.name.endsWith('.png'));
      let transparent = 0;
      if (png) { const m = await sharp(png.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); for (let i = 3; i < m.data.length; i += 4) if (m.data[i] < 255) transparent++; }
      check('背景が透明になった画素がある', transparent > 1000, String(transparent));
    }
    // 復元（GPU を使う）も、小さい絵 1 枚を 1 回だけ。gpu_busy なら、その 1 枚が失敗するのが正しい。
    const small = process.env.E2E_SMALL_IMAGE;
    if (small) {
      await fresh();
      await addFiles(small);
      await pickPreset('きれいにする');
      await sleep(1200);
      await runAndWait(300000);
      const st2 = await rowStatuses();
      const d2 = await ev(`document.querySelector('${B} tbody tr .bt-detail').textContent`);
      check('復元 1 枚: 完了、または gpu_busy などの理由つき失敗（一括は止まらない）', st2[0] === 'done' || st2[0] === 'failed', `${st2.join()} / ${d2}`);
      console.log(`      復元の結果: ${st2.join()} / ${d2}`);
      if (st2[0] === 'done') {
        const z2 = await saveZipFiles();
        const m2 = await sharp(z2.files[0].data).metadata();
        const m0 = await sharp(small).metadata();
        check('復元の PNG は 2 倍の大きさ', m2.width === m0.width * 2 && m2.height === m0.height * 2, `${m0.width}x${m0.height} → ${m2.width}x${m2.height}`);
      }
    }
  });

  await step('j', '見た目: 幅 1440/1280/1000/760/375 × ライト・ダーク（横ずれなし・重なりなし・エラーなし）', async () => {
    const probe = () => ev(`(() => { const out = []; const ins = document.querySelector('.inspector-scroll'); if (ins && ins.getClientRects().length && ins.scrollWidth > ins.clientWidth) out.push('inspector ' + ins.scrollWidth + '/' + ins.clientWidth);
      const st = document.querySelector('#batch-stage'); if (st && st.scrollWidth > st.clientWidth) out.push('stage ' + st.scrollWidth + '/' + st.clientWidth);
      for (const e of document.querySelectorAll('#batch-stage .bt-scroll')) if (e.scrollWidth > e.clientWidth) out.push('table ' + e.scrollWidth + '/' + e.clientWidth);
      const se = document.scrollingElement; if (se.scrollWidth > se.clientWidth) out.push('page ' + se.scrollWidth + '/' + se.clientWidth);
      const a = document.querySelector('#batch-stage').getBoundingClientRect(), b = document.querySelector('#batch-panel').getBoundingClientRect();
      if (a.width && b.width && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push('overlap stage/panel');
      return out; })()`);
    for (const [w, h] of [[1440, 900], [1280, 800], [1000, 800], [760, 800], [375, 812]]) {
      for (const dark of [false, true]) {
        await open({});
        await setSize(w, h, dark);
        await gotoBatch();
        await sleep(300);
        const tag = `${w}-${dark ? 'dark' : 'light'}`;
        let p = await probe();
        if (w > 760) {
          const gap = await ev(`(() => { const d = document.querySelector('#batch-panel .bt-dock').getBoundingClientRect(), s = document.querySelector('.inspector-scroll').getBoundingClientRect(); return Math.round((s.bottom - d.bottom) * 10) / 10; })()`);
          check(`dock の下端がスクロール欄の下端と一致する ${w}-${dark ? 'dark' : 'light'}`, Math.abs(gap) <= 1, `差 ${gap}px`);
        }
        check(`空: 横ずれ・重なりなし ${tag}`, p.length === 0, p.join(' | '));
        if (w === 1440 || w === 375) await shot(`j-empty-${tag}`);
        await addFiles(F('a.png'), F('b.png'), F('c.png'), F('d.jpg'), F('broken.png'));
        await openStep('restore'); await openStep('reduce');
        await sleep(200);
        p = await probe();
        check(`5 枚＋設定を開く: 横ずれ・重なりなし ${tag}`, p.length === 0, p.join(' | '));
        if (w === 1440 || w === 375) await shot(`j-added-${tag}`);
        if (w === 1440 && !dark) {
          for (const k of ALL_STEPS) await openStep(k);
          await setStep('cutout', true); await setStep('reduce', true); await setStep('vectorize', true);
          await setOut(1, true); await setOut(2, true);
          await shot('j-steps-open-1440-light');
          await click(`${P} [data-bta="preset-menu"]`);
          await sleep(200);
          await shot('j-preset-menu-1440-light');
          await press('Escape', 'Escape', 27); await sleep(150);
        }
        for (const k of ALL_STEPS) await setStep(k, false);
        await setOut(0, true); await setOut(1, false); await setOut(2, false);
        await runAndWait();
        p = await probe();
        check(`終わり（完了と省いたの混在）: 横ずれ・重なりなし ${tag}`, p.length === 0, p.join(' | '));
        const wr = await wrapProbe(`${B} .bt-sum, ${B} .bt-drop p, ${P} .bt-desc, ${P} .bt-issue span, ${P} .bt-step-title small`);
        check(`日本語が語の途中で折れない ${tag}`, wr.bad.length === 0, wr.bad.join(' | '));
        if (w === 1440 || w === 375) await shot(`j-finished-${tag}`);
      }
    }
    await setSize(1280, 800);
  });


  const nbSplit = (sel) => ev(`(() => { const bad = []; for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) { const rg = document.createRange(); for (let i = 1; i < t.data.length - 1; i++) { if (t.data[i] !== '\\u00a0') continue; const top = (k) => { rg.setStart(t, k); rg.setEnd(t, k + 1); return rg.getClientRects()[0]?.top; }; const a = top(i - 1), b = top(i + 1); if (a !== undefined && b !== undefined && Math.abs(a - b) > 3) bad.push(t.data.slice(Math.max(0, i - 6), i + 6)); } } } return bad; })()`);
  const truncated = () => ev(`(() => { const out = []; for (const e of document.querySelectorAll('#batch-panel .bt-preset-name, #batch-panel .bt-step-title b, #batch-panel .bt-step-title small, #batch-panel .bt-ex, #batch-stage .bt-run-text, #batch-stage .bt-sum, #batch-stage .bt-count, #batch-panel .bt-issue span')) { if (e.getClientRects().length && e.scrollWidth > e.clientWidth + 1) out.push((e.className || e.tagName) + ':' + e.textContent.slice(0, 24) + ' ' + e.scrollWidth + '/' + e.clientWidth); } return out; })()`);
  const overlapBand = () => ev(`(() => { const r = (sel) => document.querySelector(sel)?.getBoundingClientRect(); const out = []; const els = [...document.querySelectorAll('#batch-stage .bt-run > *, #batch-stage .bt-done > *, #batch-stage .bt-done-actions > *')].filter((e) => e.getClientRects().length && !e.hidden); for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) { if (els[i].contains(els[j]) || els[j].contains(els[i])) continue; const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect(); if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(els[i].className + '×' + els[j].className); } return out; })()`);

  await step('k', 'レビューの直し: 二重開始・狭い幅の理由・PSD の背景・保存先の変更・省略記号・dock', async () => {
    // 1 二重開始: 遅い health（0.8 秒）で「処理する」を 2 回押す → Worker は 1 つ
    await open({});
    await ev(`window.__wk = 0; const W = window.Worker; window.Worker = class extends W { constructor(...a) { super(...a); window.__wk++; } }; const of = window.fetch; window.fetch = (u, ...r) => String(u).includes('/api/health') ? new Promise((res) => setTimeout(() => res(new Response(JSON.stringify({ ok: true, name: 'assetmaker-ai' }), { status: 200, headers: { 'content-type': 'application/json' } })), 800)) : of(u, ...r); true`);
    await gotoBatch();
    await addFiles(F('a.png'));
    for (const kk of ALL_STEPS) await setStep(kk, false);
    await setStep('cutout', true); await openStep('cutout'); await pickSeg('cutout', '方法', 'ai');
    await sleep(1300);
    await ev(`window.__wk = 0; true`);
    await click(`${P} [data-bta="go"]`);
    await sleep(100);
    await click(`${P} [data-bta="go"]`);
    await waitFor(finished, 60000, '二重開始の終わり');
    await sleep(300);
    await ev(`document.querySelector('${B} [data-bt="log"]').open = true; true`);
    await sleep(300);
    const nStart = await ev(`[...document.querySelectorAll('${B} [data-bt="log-list"] li')].filter((l) => /枚を処理します/.test(l.textContent)).length`);
    check('二重開始: 2 回押しても Worker は 1 つ', (await ev(`window.__wk`)) <= 1, `Worker ${await ev('window.__wk')}`);
    check('二重開始: 記録の「N 枚を処理します」は 1 回', nStart === 1, `開始 ${nStart}`);

    // 2 狭い幅で、省いた理由が読める
    for (const w of [760, 375]) {
      await open({});
      await setSize(w, 812);
      await gotoBatch();
      await addFiles(F('a.png'), F('broken.png'));
      for (const kk of ALL_STEPS) await setStep(kk, false);
      await setOut(0, true);
      await runAndWait();
      const sub = await ev(`(() => { const e = document.querySelectorAll('${B} tbody tr')[1].querySelector('.bt-sub'); const r = e.getBoundingClientRect(); return { t: e.textContent, w: r.width, h: r.height, l: r.left, rt: r.right, vw: document.documentElement.clientWidth, clipped: e.scrollHeight > e.clientHeight + 1 }; })()`);
      check(`${w}px: 省いた理由が名前の下に出る（読める・はみ出さない）`, sub.t.length > 3 && sub.w > 40 && sub.h > 8 && sub.rt <= sub.vw + 1 && sub.l >= 0, JSON.stringify(sub));
      await shot(`k-narrow-reason-${w}`);
      const ok = await ev(`(() => { const e = document.querySelectorAll('${B} tbody tr')[0].querySelector('.bt-sub'); return e.textContent === '' || getComputedStyle(e).display === 'none'; })()`);
      check(`${w}px: 完了の行には一言を出さない`, ok);
    }

    // 3 PSD の背景（透明のある絵）
    await sharp({ create: { width: 160, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><circle cx="80" cy="60" r="40" fill="#c33" stroke="#222" stroke-width="6"/></svg>'), top: 0, left: 0 }]).png().toFile(join(FIX, 'alpha.png'));
    const psdBg = async (stepsOn, file = 'alpha.png') => {
      await open({});
      await gotoBatch();
      await addFiles(file === 'alpha.png' ? F('alpha.png') : F(file));
      for (const kk of ALL_STEPS) await setStep(kk, false);
      for (const kk of stepsOn) await setStep(kk, true);
      if (stepsOn.includes('cutout')) { await openStep('cutout'); await pickSeg('cutout', '方法', 'border'); }
      await setStep('vectorize', true);
      await setOut(0, false); await setOut(1, false); await setOut(2, true);
      await runAndWait(120000);
      const z = await saveZipFiles();
      const psd = z.files.find((x) => x.name.endsWith('.psd'));
      if (!psd) return null;
      const doc = readPsd(psd.data, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
      const bg = (doc.children ?? []).find((c) => c.name === '背景');
      return bg ? { hidden: !!bg.hidden } : { missing: true };
    };
    const white = await psdBg([]);
    check('PSD の背景: 背景を除く・線画が無ければ白（見える）', !!white && white.hidden === false, JSON.stringify(white));
    const clear = await psdBg(['lineart']);
    check('PSD の背景: 線画を取り出すが入っていれば透明（隠れている）', !!clear && clear.hidden === true, JSON.stringify(clear));
        const clear2 = await psdBg(['cutout'], 'a.png');
    const clear3 = await psdBg(['cutout'], 'alpha.png');
    check('PSD の背景: 透明のある絵＋背景（縁の色）＋ベクター化が止まらず、背景は透明', !!clear3 && clear3.hidden === true, JSON.stringify(clear3));
    check('PSD の背景: 背景（縁の色）が入っていれば透明', !!clear2 && clear2.hidden === true, JSON.stringify(clear2));

    // 4 保存先を変えたら待ちに戻る
    await open({});
    await gotoBatch();
    await addFiles(F('a.png'), F('b.png'));
    for (const kk of ALL_STEPS) await setStep(kk, false);
    await setOut(0, true);
    await runAndWait();
    // 保存していない結果は、最初から処理・すべて外す・最後の 1 枚の × でも確かめてから捨てる
    for (const [what, sel] of [['最初から処理', `${P} [data-bta="go"]`], ['すべて外す', `${B} [data-bta="clear"]`]]) {
      await click(sel);
      await waitFor(`!!document.querySelector('dialog.bt-confirm[open]')`, 3000, '確認');
      const msg = await text('dialog.bt-confirm p');
      await click('dialog.bt-confirm [data-v="no"]');
      await sleep(300);
      check(`保存していない ZIP があるとき「${what}」で確かめる・「やめる」なら結果が残る`, /まだ保存していない結果があります/.test(msg) && (await rowStatuses()).join() === 'done,done', msg);
    }
    const destBtn = (v) => click(`${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="${v}"]`);
    if (await ev(`!document.querySelector('${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="folder"]').disabled`)) {
      await destBtn('folder');
      await waitFor(`!!document.querySelector('dialog.bt-confirm[open]')`, 3000, '確認');
      check('保存していない ZIP があると確認が出る', /まだ保存していない結果があります/.test(await text('dialog.bt-confirm p')));
      await click('dialog.bt-confirm [data-v="no"]');
      await sleep(300);
      check('「やめる」なら変わらない（ZIP のまま・結果も残る）', (await rowStatuses()).every((x) => x === 'done') && (await ev(`document.querySelector('${P} [role="radiogroup"][aria-label="保存先"] [aria-checked="true"]').dataset.bv`)) === 'zip');
      await destBtn('folder');
      await waitFor(`!!document.querySelector('dialog.bt-confirm[open]')`, 3000, '確認');
      await click('dialog.bt-confirm [data-v="yes"]');
      await sleep(400);
      check('「変える」なら全部「待ち」に戻る', (await rowStatuses()).every((x) => x === 'waiting'), (await rowStatuses()).join());
      check('下の帯にその文が出ている・toast は出ていない', /保存先を変えたので、最初から処理し直します/.test(await summaryLine()) && (await toastText()) === '', `sum=${await summaryLine()} toast=${await toastText()}`);
      await destBtn('zip');
      await sleep(300);
      check('結果が無ければ確認なしで切り替わる', !(await exists('dialog.bt-confirm[open]')));
      await runAndWait();
      await saveZipFiles();
      await destBtn('folder');
      await sleep(400);
      check('確認なしで戻ったときも、帯に文が出る', /保存先を変えたので/.test(await summaryLine()));
      await setSize(375, 812); await sleep(300);
      check('375px: 帯の文がボタンと重ならず読める', (await overlapBand()).length === 0 && (await ev(`(() => { const e = document.querySelector('${B} [data-bt="sum"]'); return e.scrollWidth <= e.clientWidth + 1; })()`)));
      await shot('k-destnote-375'); await setSize(1280, 800);
      check('ZIP を保存した後は確認なしで待ちに戻る', !(await exists('dialog.bt-confirm[open]')) && (await rowStatuses()).every((x) => x === 'waiting'), (await rowStatuses()).join());
    } else check('フォルダへの保存ができないブラウザ（この確認は飛ばす）', true);

    // 終わった直後（1000px）に toast が帯のボタンを隠さない・ほかの画面で終わったときは toast が出る
    await open({});
    await setSize(1000, 800);
    await gotoBatch();
    await addFiles(F('a.png'), F('broken.png'));
    for (const kk of ALL_STEPS) await setStep(kk, false);
    await setOut(0, true);
    await runAndWait();
    check('1000px 09 で終わった直後: toast が出ておらず、要約に終わりの文が出ている', (await toastText()) === '' && /枚中/.test(await summaryLine()), `toast=${await toastText()}`);
    await shot('k-finished-now-1000');
    check('要約は role=status', (await ev(`document.querySelector('${B} [data-bt="sum"]').getAttribute('role')`)) === 'status');
    await open({});
    await setSize(1280, 800);
    await setFile('#file-input', F('a.png'));
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込み');
    await gotoBatch();
    await addFiles(F('a.png'), F('b.png'), F('c.png'));
    for (const kk of ALL_STEPS) await setStep(kk, false);
    await setOut(0, true);
    await click(`${P} [data-bta="go"]`);
    await gotoWs('import');
    await waitFor(`/一括が終わりました/.test(document.getElementById('toast').textContent) && !document.getElementById('toast').hidden`, 60000, 'ほかの画面での終了 toast');
    check('ほかの画面を見ている間に終わったときは toast が出る', true, await toastText());

    // 7 ドット絵 8× の出力が巨大なら、開く前に「省いた」
    await sharp({ create: { width: 3000, height: 2500, channels: 3, background: '#336699' } }).png().toFile(join(FIX, 'wide.png'));
    await open({});
    await gotoBatch();
    await addFiles(F('wide.png'), F('a.png'));
    for (const kk of ALL_STEPS) await setStep(kk, false);
    await setStep('restore', true); await openStep('restore');
    await click(`${P} .bt-step[data-kind="restore"] .rs-modes button[data-bv="pixel"]`);
    await pickSeg('restore', '倍率', '8');
    await setOut(0, true);
    await runAndWait(120000);
    const st7 = await rowStatuses();
    const d7 = await ev(`document.querySelectorAll('${B} tbody tr')[0].querySelector('.bt-detail').textContent`);
    check('ドット絵 8× で出力が大きすぎる絵は「省いた」（拡大後が大きすぎます）・ほかは進む', st7[0] === 'skipped' && /拡大後が大きすぎます/.test(d7) && st7[1] === 'done', `${st7.join()} / ${d7}`);

    // 6 組み込みの名前が欄で切れない・省略記号で切れた文字・重なりが無い
    for (const w of [1280, 375]) {
      await open({});
      await setSize(w, 800);
      await gotoBatch();
      for (const label of ['きれいにする', '背景を除く', '32 色にそろえる', '素材にする']) {
        await pickPreset(label);
        const t = await truncated();
        check(`${w}px: 組み込み「${label}」で名前・一言・点検が省略記号で切れない`, t.length === 0, t.join(' | '));
      }
    }
    for (const w of [1280, 375]) {
      await open({});
      await setSize(w, 800);
      await gotoBatch();
      await addFiles(...[1, 2, 3, 4, 5, 6].map((i) => F(`big-${i}.png`)));
      for (const kk of ALL_STEPS) await setStep(kk, false);
      await setStep('cutout', true); await openStep('cutout'); await pickSeg('cutout', '方法', 'border');
      await setStep('reduce', true); await setStep('vectorize', true);
      await setOut(0, true); await setOut(1, true);
      await click(`${P} [data-bta="go"]`);
      await waitFor(running, 10000, '実行中');
      await waitFor(`[...document.querySelectorAll('${B} tbody tr')].some((r) => r.dataset.status === 'done')`, 90000, '1 枚目');
      const t1 = await truncated(), o1 = await overlapBand();
      check(`${w}px 実行中: 省略記号で切れた文字・重なりが無い`, t1.length === 0 && o1.length === 0, t1.concat(o1).join(' | '));
      if (w === 375) await shot('k-running-375');
      await click(`${B} [data-bta="cancel"]`);
      await waitFor(finished, 60000, '中止');
      const t2 = await truncated(), o2 = await overlapBand();
      check(`${w}px 中止後（完了・待ち混在）: 省略記号で切れた文字・重なりが無い`, t2.length === 0 && o2.length === 0, t2.concat(o2).join(' | '));
    }
    for (const w of [1280, 375]) {
      await open({});
      await setSize(w, 800);
      await gotoBatch();
      await addFiles(F('a.png'), F('broken.png'), F('b.png'));
      for (const kk of ALL_STEPS) await setStep(kk, false);
      await setOut(0, true);
      await runAndWait();
      const t = await truncated(), o = await overlapBand();
      check(`${w}px 09 で終わった直後: toast が出ておらず、要約に終わりの文が出ている`, (await toastText()) === '' && /枚中/.test(await summaryLine()), `toast=${await toastText()} sum=${await summaryLine()}`);
      if (w === 375) await shot('k-finished-now-375');
      if (w === 375) {
        await ev(`document.getElementById('toast').hidden = false; document.getElementById('toast').textContent = '一括が終わりました（2\\u00a0枚完了・省いた\\u00a01）'; true`);
        const sp = await nbSplit(`${B} .bt-sum, ${B} .bt-count, ${B} .bt-detail, ${B} .bt-sub, #toast`);
        check('375px 終わった後: 数字と単位が別の行に分かれていない', sp.length === 0, sp.join(' | '));
        await shot('k-finished-375');
      }
      if (w === 1280) for (const vw of [1440, 1000, 761]) {
        await setSize(vw, 800);
        await sleep(300);
        const cut = await ev(`[...document.querySelectorAll('${B} .bt-detail')].filter((e) => e.getClientRects().length && e.textContent && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 || e.closest('td').scrollHeight > e.closest('td').clientHeight + 1)).map((e) => e.textContent)`);
        check(`${vw}px: 一覧の一言が切れていない（省いた理由が全文読める）`, cut.length === 0, cut.join(' | '));
        await shot(`k-detail-${vw}`);
      }
      await setSize(w, 800);
      check(`${w}px 完了・省いた混在: 省略記号で切れた文字・重なりが無い`, t.length === 0 && o.length === 0, t.concat(o).join(' | '));
    }
    await setSize(1280, 800);
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバが無いことによる通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-batch 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
