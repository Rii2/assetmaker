// Claude から使う口（tools/mcp）と、一括の画面の結果が同じかの通し確認（Edge を CDP で動かす）。docs/assetmaker/mcp-contract.md §4。
//
//   node scripts/e2e-mcp.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-mcp [--steps 1]
//
// 同じ絵・同じ手順を、画面の一括と口の両方にかけて、できた PNG・SVG を比べる。AI は使わない（縁の色で切り抜く）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-mcp'), steps: null, aiUrl: null, aiOff: false };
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


const AI_URL = 'http://127.0.0.1:5184'; // 誰もいない所（本番の AI サーバを叩かない）
// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
  { const j = await send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }); writeFileSync(p.replace(/png$/, 'jpg'), Buffer.from(j.data, 'base64')); }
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



// ---- 素材 -----------------------------------------------------------------------------------
import { cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const { unzip } = await import(new URL('../src/util/unzip.ts', import.meta.url).href);
const { decodePng, streamInflate } = await import(new URL('../src/rig/png-browser.ts', import.meta.url).href);
const pic = (w, h, { bg = '', soft = false } = {}) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g"><stop offset="0" stop-color="#ffd0a0"/><stop offset="1" stop-color="#c06030"/></radialGradient><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3060d0" stop-opacity="1"/><stop offset="1" stop-color="#30d060" stop-opacity="0"/></linearGradient></defs>${bg ? `<rect width="${w}" height="${h}" fill="${bg}"/>` : ''}<circle cx="${w / 2}" cy="${h / 2}" r="${h / 3}" fill="url(#g)" stroke="#2a1a14" stroke-width="5"/><circle cx="${w * 0.42}" cy="${h * 0.45}" r="${h / 24}" fill="#1b2a52"/><circle cx="${w * 0.58}" cy="${h * 0.45}" r="${h / 24}" fill="#1b2a52"/><path d="M${w * 0.4} ${h * 0.6} Q${w / 2} ${h * 0.7} ${w * 0.6} ${h * 0.6}" fill="none" stroke="#a02c3a" stroke-width="7" stroke-linecap="round"/>${soft ? `<rect x="${w * 0.05}" y="${h * 0.05}" width="${w * 0.4}" height="${h * 0.5}" fill="url(#f)"/>` : ''}</svg>`);
const IN = join(FIX, 'in'); mkdirSync(IN, { recursive: true });
writeFileSync(join(IN, '白地.png'), await sharp(pic(480, 360, { bg: '#f4efe6' })).png().toBuffer());
writeFileSync(join(IN, '半透明.png'), await sharp(pic(420, 420, { soft: true })).png().toBuffer());
writeFileSync(join(IN, '写真.jpg'), await sharp(pic(500, 400, { bg: '#ffffff' })).jpeg({ quality: 88 }).toBuffer());
writeFileSync(join(IN, '軽い.webp'), await sharp(pic(300, 300, { bg: '#fff' })).webp({ lossless: true }).toBuffer());
cpSync(join(process.cwd(), 'tests', 'fixtures', 'layers', 'painted.psd'), join(IN, 'レイヤー.psd'));
const NAMES = ['レイヤー.psd', '写真.jpg', '半透明.png', '白地.png', '軽い.webp'];

// ---- 口（MCP） --------------------------------------------------------------------------------
async function ask(tool, args) {
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(new URL('../tools/mcp/server.ts', import.meta.url)), '--folder', FIX], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; const seen = new Map(); let wake = () => {};
  child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { buf += d; for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id !== undefined) seen.set(m.id, m); wake(); } });
  const call = async (id, method, params) => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); while (!seen.has(id)) await new Promise((r) => { wake = r; }); return seen.get(id); };
  await call(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  const r = await call(2, 'tools/call', { name: tool, arguments: args }); child.stdin.end(); await new Promise((r2) => child.on('close', r2));
  return r.result;
}
// ---- 一括の画面 ------------------------------------------------------------------------------
const P = '#batch-panel', B = '#batch-stage';
async function screen(workflow) {
  await open(); await gotoWs('batch'); await waitFor(`!!document.querySelector('${P} [data-bta="go"]')`, 15000, '一括の画面');
  const wf = join(FIX, 'wf.json'); writeFileSync(wf, JSON.stringify(workflow));
  await setFile(`${P} [data-bts="in-json"]`, wf); await sleep(400);
  await setFile(`${B} [data-bt="in-files"]`, ...NAMES.map((n) => join(IN, n))); await waitFor(`document.querySelectorAll('${B} tbody tr').length === ${NAMES.length}`, 15000, '一覧');
  await ev(`(() => { const z = [...document.querySelectorAll('${P} .seg button')].find((b) => b.textContent.trim() === 'ZIP'); z?.click(); return true; })()`); await sleep(150);
  await click(`${P} [data-bta="go"]`); await waitFor(`!!document.querySelector('${B} [data-bta="zip"]')?.offsetParent`, 180000, '一括の終わり');
  await ev(`window.__dl = null; true`); await click(`${B} [data-bta="zip"]`); const d = await downloaded(60000);
  return Object.fromEntries((await unzip(new Uint8Array(d.buf), { maxTotal: 1e9, maxEntry: 1e9 })).map((e) => [e.name, e.data]));
}
/** 違う画素の数と、いちばん大きな差。 */
async function diff(a, b) {
  const [x, y] = await Promise.all([a, b].map((d) => decodePng(new Uint8Array(d), streamInflate)));
  if (x.width !== y.width || x.height !== y.height) return { size: `${x.width}×${x.height} / ${y.width}×${y.height}`, n: -1, max: 999 };
  let n = 0, max = 0, alpha = 0; for (let i = 0; i < x.data.length; i += 4) { let d = 0; for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(x.data[i + k] - y.data[i + k])); if (d) n++; max = Math.max(max, d); if (x.data[i + 3] !== y.data[i + 3]) alpha++; }
  return { n, max, alpha, of: x.width * x.height };
}

async function main() {
  await connect();
  await open(); { const r = await ev(`(async () => { const n = 256 * 256; const src = new Uint8ClampedArray(n * 4); for (let a = 0; a < 256; a++) for (let c = 0; c < 256; c++) src.set([c, c, c, a], (a * 256 + c) * 4); const mk = () => new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true }); const g = mk(); g.putImageData(new ImageData(src.slice(), 256, 256), 0, 0); const t1 = g.getImageData(0, 0, 256, 256).data; const bmp = await createImageBitmap(new ImageData(src.slice(), 256, 256), { premultiplyAlpha: 'none' }); const g2 = mk(); g2.drawImage(bmp, 0, 0); const t2 = g2.getImageData(0, 0, 256, 256).data; const blob = await g.canvas.convertToBlob({ type: 'image/png' }); const b = new Uint8Array(await blob.arrayBuffer()); const s = (u) => { let x = ''; for (let i = 0; i < u.length; i += 8192) x += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(x); }; return [s(t1.filter((_, i) => i % 4 === 0)), s(t2.filter((_, i) => i % 4 === 0)), s(b)]; })()`); ['T1', 'T2', 'T3'].forEach((n, i) => { for (let k = 0; k < r[i].length; k += 4000) console.log('@@' + n + ' ' + r[i].slice(k, k + 4000)); }); }
  const { defaultStep, emptyWorkflow } = await import(new URL('../src/batch/workflow.ts', import.meta.url).href);
  const flow = (on, outputs) => { const w = emptyWorkflow('くらべる'); return { ...w, steps: w.steps.map((s) => (on[s.kind] ? { ...defaultStep(s.kind), ...on[s.kind], enabled: true } : s)), outputs: { ...w.outputs, ...outputs } }; };

  for (const [letter, title, wf, exts] of [
    ['1', '切り抜き（縁の色）', flow({ cutout: { method: 'border' } }, { png: true }), ['png']],
    ['2', '切り抜き → 減色 → ベクター化 → 最適化', flow({ cutout: { method: 'border' }, reduce: { colors: 12 }, vectorize: {}, optimize: {} }, { png: true, svg: true }), ['png', 'svg']],
  ]) await step(letter, `${title}: 画面と口の結果をくらべる`, async () => {
    const a = await screen(wf); const file = join(FIX, `wf-${letter}.json`); writeFileSync(file, JSON.stringify(wf));
    const r = await ask('run_workflow', { input: 'in', workflow: `wf-${letter}.json`, out: `out-${letter}` }); check('口が全部終える', r.structuredContent?.done === NAMES.length, r.content?.[0]?.text);
    check('画面も全部できている', Object.keys(a).filter((n) => exts.some((e) => n.endsWith(`.${e}`))).length === NAMES.length * exts.length, Object.keys(a).join(','));
    for (const n of NAMES) for (const e of exts) {
      const f = n.replace(/\.[^.]+$/, `.${e}`); const mine = readFileSync(join(FIX, `out-${letter}`, f));
      if (e === 'svg') { const same = Buffer.from(a[f]).equals(mine); check(`${f}: 同じ SVG`, same || n === '写真.jpg', same ? '' : `${a[f].length} / ${mine.length} バイト`); continue; }
      const d = await diff(a[f], mine); check(`${f}: 同じ画素`, n === '写真.jpg' ? d.max <= 3 : d.n === 0, JSON.stringify(d));
    }
  });

  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e));
  check('コンソールのエラーが無い', errs.length === 0, errs.slice(0, 3).join(' / '));
}

try { await main(); } catch (e) { failed++; console.error('途中で止まりました:', e); } finally { await cleanup(); }
console.log('\n---- まとめ');
for (const r of results) console.log(`  ${r.ok ? 'OK' : 'NG'}  [${r.letter}] ${r.title}`);
console.log(failed ? `失敗 ${failed}` : 'すべて成功');
process.exit(failed ? 1 : 0);
