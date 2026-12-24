// 色と納品の検品の通し確認（Edge を CDP で動かす）。docs/assetmaker/delivery-contract.md。
//
//   node scripts/e2e-delivery.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-delivery [--steps 1,2]
//
// 手順: 1 Display P3 の PSD を開く → 画面は sRGB・保存すると元の数のまま ／ 2 決まりを見本から作る ／ 3 合わない絵だけが理由つきで並ぶ ／
//       4 決まりを変えるとすぐ変わる・覚える ／ 5 直した写しの ZIP と CSV ／ 6 PSD のレイヤー ／ 7 AI を使った記録 ／ 8 幅とダーク。AI は使わない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-delivery'), steps: null, aiUrl: null, aiOff: false };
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


// ---- 素材 -----------------------------------------------------------------------------------
await import(new URL('../src/export/psd.ts', import.meta.url).href); // ag-psd の canvas の代わり
const { writePsdUint8Array, readPsd } = await import('ag-psd');
const { P3 } = await import(new URL('../tests/icc-build.ts', import.meta.url).href);
const { readFileInfo } = await import(new URL('../src/delivery/file-info.ts', import.meta.url).href);
const { inflateSync } = await import('node:zlib');
const { unzip } = await import(new URL('../src/util/unzip.ts', import.meta.url).href);
const infoOf = (buf) => readFileInfo(new Uint8Array(buf), async (b) => new Uint8Array(inflateSync(b)));
/** 透けた地に、丸いキャラらしい絵。cx, cy = 真ん中・r = 半径。dot = はぐれた点。 */
const pic = (w, h, cx, cy, r, { bg = '', dot = '' } = {}) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${bg ? `<rect width="${w}" height="${h}" fill="${bg}"/>` : ''}<circle cx="${cx}" cy="${cy}" r="${r}" fill="#e8b48a" stroke="#3a2018" stroke-width="${Math.max(2, r / 20)}"/><circle cx="${cx - r / 3}" cy="${cy - r / 8}" r="${r / 9}" fill="#223"/><circle cx="${cx + r / 3}" cy="${cy - r / 8}" r="${r / 9}" fill="#223"/><path d="M${cx - r / 4} ${cy + r / 3} Q${cx} ${cy + r / 1.8} ${cx + r / 4} ${cy + r / 3}" fill="none" stroke="#a03040" stroke-width="${r / 14}"/>${dot}</svg>`);
const put = (n, b) => { const p = join(FIX, n); writeFileSync(p, b); return p; };
const png = (n, svg, dpi = 72) => sharp(svg).withMetadata({ density: dpi }).png().toBuffer().then((b) => put(n, b));
const flat = (w, h, c) => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i += 4) data.set(c, i); return { data, width: w, height: h }; };
const P3_RED = [234, 51, 35, 255]; // Display P3 の数。sRGB では、だいたい 255, 0, 0
const F = {
  sample: await png('mihon_001.png', pic(600, 600, 300, 300, 220), 300),
  ok1: await png('chara_001.png', pic(600, 600, 300, 300, 200), 300),
  ok2: await png('chara_002.png', pic(600, 600, 300, 310, 210), 300),
  big: await png('chara_003.png', pic(1200, 1200, 600, 600, 400), 300),
  off: await png('chara_005.png', pic(600, 600, 235, 300, 195, { dot: '<rect x="560" y="560" width="3" height="3" fill="#000"/>' }), 300),
  bg: await png('chara_006.png', pic(600, 600, 300, 300, 200, { bg: '#ffffff' }), 300),
  small: await png('chara_7.png', pic(300, 300, 150, 150, 110), 300),
  jpg: put('chara_008.jpg', await sharp(pic(600, 600, 300, 300, 200, { bg: '#fff' })).jpeg().toBuffer()),
  broken: put('chara_009.png', Buffer.from('これは画像ではありません')),
  p3: put('p3.psd', Buffer.from(writePsdUint8Array({ width: 64, height: 64, imageData: flat(64, 64, P3_RED), imageResources: { iccProfile: P3(), resolutionInfo: { horizontalResolution: 350, horizontalResolutionUnit: 'PPI', widthUnit: 'Centimeters', verticalResolution: 350, verticalResolutionUnit: 'PPI', heightUnit: 'Centimeters' } }, children: [{ name: '赤', left: 0, top: 0, imageData: flat(64, 64, P3_RED) }, { name: 'レイヤー 2', left: 10, top: 10, imageData: flat(8, 8, [10, 200, 90, 255]) }] }))),
};

// ---- この通しの道具 ------------------------------------------------------------------------
const midWord = (sel) => ev(`(() => { const out = []; const seg = new Intl.Segmenter('ja', { granularity: 'word' }); for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { for (const w of seg.segment(n.data)) { if (!w.isWordLike || /^[\\x00-\\x7f]+$/.test(w.segment)) continue; const r = document.createRange(); const tops = new Set(); for (let i = w.index; i < w.index + w.segment.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const rr = r.getClientRects()[0]; if (rr) tops.add(Math.round(rr.top / 3)); } if (tops.size > 1) out.push(w.segment); } } } return out; })()`);
const DV = '.dv-root';
const rows = () => ev(`[...document.querySelectorAll('${DV} .dv-row')].map((e) => ({ name: e.querySelector('.dv-name b').textContent, state: e.dataset.state, finds: [...e.querySelectorAll('.dv-finds li')].map((l) => l.dataset.find), text: e.querySelector('.dv-finds')?.textContent.replace(/\u00a0/g, ' ') ?? '' }))`);
const verdict = () => text(`${DV} [data-dv="verdict"]`);
const idle = (ms = 60000) => waitFor(`document.querySelector('${DV} [data-dv="run"]').hidden && !document.querySelector('${DV} .dv-row[data-state="wait"]')`, ms, '検品の終わり');
const setIn = (k, v) => ev(`(() => { const e = document.querySelector('.dv-side [data-dvs="${k}"]'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const act = (k) => ev(`(() => { const e = [...document.querySelectorAll('[data-dva="${k}"]')].find((x) => x.offsetParent && !x.disabled); if (!e) throw new Error('押せない: ${k}'); e.click(); return true; })()`);
async function toDelivery() {
  await gotoWs('batch');
  await waitFor(`!!document.querySelector('#batch-panel .bt-mode [data-bv="delivery"]')`, 15000, '一括の画面');
  await click('#batch-panel .bt-mode [data-bv="delivery"]');
  await waitFor(`!!document.querySelector('${DV}') && !document.querySelector('${DV}').closest('.bt-spane').hidden`, 15000, '納品の検品');
  await sleep(150);
}

async function main() {
  await connect();

  await step('1', 'Display P3 の PSD: 画面は sRGB で見せ、保存すると元の数のまま', async () => {
    await open({ 'assetmaker.ws': 'layers' });
    await setFile('#file-input', F.p3);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && document.querySelectorAll('.ly-row').length === 2`, 60000, 'PSD の読み込み');
    await waitFor(`!document.querySelector('.ly-color').hidden`, 5000, '色の設定の文');
    check('色の設定を言う', /Display P3/.test(await text('.ly-color')) && /そのまま|のまま/.test(await text('.ly-color')), await text('.ly-color'));
    const px = await ev(`(async () => { const im = window.__am.getStageInput().image; const i = (40 * im.width + 40) * 4; return [...im.data.slice(i, i + 4)]; })()`);
    check('画面の絵は sRGB の赤（255, 0, 0 の近く）', px[0] > 250 && px[1] < 12 && px[2] < 12, JSON.stringify(px));
    await shot('1-p3');
    await ev(`document.querySelector('#layers-panel [data-r="savebox"]').open = true; window.__dl = null; true`);
    await click('#layers-panel [data-act="save-psd"]');
    const d = await downloaded(); const back = readPsd(new Uint8Array(d.buf), { useImageData: true }); const px2 = [...back.children[0].imageData.data.slice(0, 4)];
    check('PSD の画素が元の数のまま', JSON.stringify(px2) === JSON.stringify(P3_RED), JSON.stringify(px2));
    const i = await infoOf(d.buf); check('PSD に Display P3 と 350dpi が残る', /P3/.test(i.color.name ?? '') && Math.round(i.dpi) === 350, JSON.stringify(i));
  });

  await step('2', '納品の決まりを、前に通った絵から作る', async () => {
    await open(); await toDelivery();
    check('最初は決まりが無く、作り方を出す', await ev(`!!document.querySelector('.dv-side [data-dvs="first"]').offsetParent && !document.querySelector('.dv-side [data-dvs="form"]').offsetParent`));
    await shot('2-first');
    await setFile(`${DV} [data-dv="in-sample"]`, F.sample);
    await waitFor(`!!document.querySelector('.dv-side [data-dvs="form"]').offsetParent`, 20000, '決まりの欄');
    const v = await ev(`Object.fromEntries(['name', 'size-mode', 'size-w', 'size-h', 'm-min', 'pattern', 'dpi'].map((k) => [k, document.querySelector('.dv-side [data-dvs="' + k + '"]').value]))`);
    check('見本の大きさ・余白・名前の型・dpi が入る', v['size-w'] === '600' && v['size-h'] === '600' && v['size-mode'] === 'exact' && Number(v['m-min']) > 20 && Number(v['m-min']) < 60 && v.pattern === 'mihon_{番号:3}' && v.dpi === '300', JSON.stringify(v));
    await setIn('name', 'CNP の納品'); await setIn('pattern', 'chara_{番号:3}'); await setIn('m-min', '30');
    await click('.dv-side [aria-label="余白"] .switch input'); // 左右の真ん中
    check('名前を付けられる', (await text('.dv-side [data-dvs="pick"]')) === 'CNP の納品');
  });

  await step('2b', '最初の画面の「納品前に絵を検品する」から開ける', async () => {
    await gotoWs('import'); await shot('2b-home'); await click('#btn-hero-check'); await waitFor(`!document.querySelector('${DV}').closest('.bt-spane').hidden && document.getElementById('app').dataset.ws === 'batch'`, 5000, '検品の画面');
    check('検品の画面が出る', (await count('#batch-panel .bt-mode [data-bv="delivery"][aria-checked="true"]')) === 1);
  });

  await step('3', '合わない絵だけが、理由つきで並ぶ', async () => {
    await setFile(`${DV} [data-dv="in-files"]`, F.ok1, F.ok2, F.big, F.off, F.bg, F.small, F.jpg, F.broken);
    await idle(); await sleep(200);
    const r = await rows(); const by = Object.fromEntries(r.map((x) => [x.name, x]));
    check('合格の 2 枚は並べない', r.length === 6 && !by['chara_001.png'] && !by['chara_002.png'], r.map((x) => x.name).join(','));
    check('見出しの数', (await verdict()) === '直す 6 枚・合格 2 枚', await verdict());
    check('大きさ', by['chara_003.png'].finds.join() === 'size', JSON.stringify(by['chara_003.png']));
    check('寄りとはぐれた点', by['chara_005.png'].finds.includes('center') && by['chara_005.png'].finds.includes('specks') && /真ん中に置き直します/.test(by['chara_005.png'].text), JSON.stringify(by['chara_005.png']));
    check('背景が透けていない', by['chara_006.png'].finds.includes('alpha') && /切り抜き/.test(by['chara_006.png'].text), JSON.stringify(by['chara_006.png']));
    check('小さい絵は「復元」へ・名前の桁', by['chara_7.png'].finds.includes('size') && /復元/.test(by['chara_7.png'].text) && /chara_007/.test(by['chara_7.png'].text), JSON.stringify(by['chara_7.png']));
    check('形式', by['chara_008.jpg'].finds.includes('format'), JSON.stringify(by['chara_008.jpg']));
    check('壊れたファイル', by['chara_009.png'].finds.join() === 'read', JSON.stringify(by['chara_009.png']));
    check('番号の抜けは 004 だけ（桁違いの 7 は、ある物とする）', /: 4$/.test(await text(`${DV} [data-dv="gap"]`)), await text(`${DV} [data-dv="gap"]`));
    check('見出しの絵が出る', (await count(`${DV} img.dv-thumb`)) >= 5);
    await shot('3-list');
    await click(`${DV} [data-dv="all"] input`); await sleep(100); check('合格した絵も見せられる', (await rows()).length === 8); await click(`${DV} [data-dv="all"] input`);
  });

  await step('4', '決まりを変えると、すぐ見直す・閉じても覚えている', async () => {
    await ev(`(() => { const e = document.querySelector('.dv-side [data-dvs="size-mode"]'); e.value = 'max'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await setIn('size-w', '1200'); await setIn('size-h', '1200'); await sleep(100);
    const a = (await rows()).map((x) => x.name); check('大きい絵が合格になる', !a.includes('chara_003.png'), a.join(','));
    await setIn('size-w', '600'); await setIn('size-h', '600'); await sleep(100);
    await reload(); await toDelivery();
    const v = await ev(`['name', 'size-mode', 'size-w', 'pattern'].map((k) => document.querySelector('.dv-side [data-dvs="' + k + '"]').value)`);
    check('開き直しても決まりが残る', v.join() === 'CNP の納品,max,600,chara_{番号:3}', v.join());
    await ev(`window.__dl = null; true`); await act('r-save'); const f = await downloaded(); check('決まりをファイルに書き出せる', f.name === 'CNP の納品.json' && JSON.parse(f.buf.toString('utf8')).assetmaker === 'delivery-rule', f.name);
    const p = put('rule.json', f.buf); await setFile(`${DV} [data-dv="in-rule"]`, p); await waitFor(`document.querySelectorAll('.dv-side [data-dvs="pick"] option').length === 2`, 5000, '読み込み');
    check('読み込んだ決まりは別の名前で足す', (await ev(`document.querySelector('.dv-side [data-dvs="name"]').value`)) === 'CNP の納品 2');
    await act('r-del'); await waitFor(`!!document.querySelector('.bt-confirm')`, 3000, '確かめ'); await click('.bt-confirm [data-v="yes"]'); await sleep(150);
    check('消すと元の決まりに戻る', (await count('.dv-side [data-dvs="pick"] option')) === 1);
  });

  await step('5', '直した写しを ZIP で保存・結果の CSV', async () => {
    await setIn('size-w', '600'); await ev(`(() => { const e = document.querySelector('.dv-side [data-dvs="size-mode"]'); e.value = 'exact'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await setFile(`${DV} [data-dv="in-files"]`, F.ok1, F.big, F.off, F.broken); await idle(); await sleep(150);
    await ev(`window.__dl = null; true`); await act('csv'); const c = (await downloaded()).buf.toString('utf8');
    check('CSV: 1 枚 1 行・理由つき', c.split('\r\n').filter((l) => /^chara_/.test(l)).length === 4 && /1200/.test(c) && /CNP の納品/.test(c), c.slice(0, 200));
    check('ボタンに枚数が出る', /（2 枚）/.test(await text('.dv-side [data-dvs="go"]')), await text('.dv-side [data-dvs="go"]'));
    await act('fix'); const z = await downloaded(60000); await waitFor(`document.querySelector('${DV} [data-dv="run"]').hidden`, 5000, '終わり');
    const files = Object.fromEntries((await unzip(new Uint8Array(z.buf), { maxTotal: 1e9, maxEntry: 1e9 })).map((e) => [e.name, e.data])); const names = Object.keys(files);
    check('直せる 2 枚だけが入る', names.join() === 'chara_003.png,chara_005.png', names.join());
    const i = await infoOf(files['chara_003.png']); check('大きさ・sRGB・dpi を書いた PNG', i.width === 600 && i.height === 600 && i.color.kind === 'srgb' && Math.round(i.dpi) === 300, JSON.stringify(i));
    check('終わりの文', /直した写し 2 枚を保存しました/.test(await text(`${DV} [data-dv="sum"]`)), await text(`${DV} [data-dv="sum"]`));
    // 直した写しを、もう一度検品にかける
    const p1 = put('fixed_003.png', files['chara_003.png']), p2 = put('fixed_005.png', files['chara_005.png']);
    await act('clear'); await setIn('pattern', 'fixed_{番号:3}'); await setFile(`${DV} [data-dv="in-files"]`, p1, p2); await idle(); await sleep(150);
    check('直した写しは、すべて合格', (await verdict()) === '2 枚すべて合格です', `${await verdict()} ${JSON.stringify(await rows())}`);
    await shot('5-pass');
  });

  await step('6', 'PSD のレイヤー', async () => {
    await act('clear'); await act('r-new'); await sleep(100); await setIn('need', '赤\n髪');
    await setFile(`${DV} [data-dv="in-files"]`, F.p3); await idle(); await sleep(150);
    const r = await rows(); check('足りないレイヤー・仮の名前・sRGB でないことを言う', r.length === 1 && /「髪」/.test(r[0].text) && /「レイヤー 2」/.test(r[0].text) && /Display P3/.test(r[0].text), JSON.stringify(r));
    check('PSD は自動では直さない', await ev(`document.querySelector('.dv-side [data-dvs="go"]').disabled`));
  });

  await step('7', 'AI を使った記録: 書き足して、1 枚にする', async () => {
    await act('ai'); await waitFor(`!!document.querySelector('.dv-ai')?.open`, 8000, '窓');
    check('何も使っていなければ、まだありません', /まだありません/.test(await text('.dv-ai [data-v="uses"]')));
    await ev(`(() => { const s = (k, v) => { const e = document.querySelector('.dv-ai [data-v="' + k + '"]'); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }; s('step', '背景のラフ'); s('tool', 'ためしの AI'); document.querySelector('.dv-ai [data-v="add"]').requestSubmit(); s('work', 'サクヤ'); s('author', 'Rii2'); s('client', '納品先'); s('memo', '線と塗りは手描きです'); return true; })()`);
    check('書き足した物が並ぶ', /背景のラフ/.test(await text('.dv-ai [data-v="uses"]')));
    await shot('7-ai');
    await ev(`window.__dl = null; true`); await click('.dv-ai [data-v="save"]'); const h = await downloaded(); const t = h.buf.toString('utf8');
    check('1 枚の HTML', h.name === 'サクヤ-AI.html' && ['サクヤ', 'Rii2', '納品先', '背景のラフ', 'ためしの AI', '線と塗りは手描きです'].every((x) => t.includes(x)), h.name);
    await click('.dv-ai [data-v="close"]'); await sleep(100); await act('ai'); await waitFor(`!!document.querySelector('.dv-ai')?.open`, 5000, '窓');
    check('閉じても残る', (await ev(`document.querySelector('.dv-ai [data-v="memo"]').value`)) === '線と塗りは手描きです'); await click('.dv-ai [data-v="close"]');
  });

  await step('8', '幅とライト／ダーク: はみ出さない・切れない・語の途中で折り返さない', async () => {
    await act('clear'); await ev(`(() => { const e = document.querySelector('.dv-side [data-dvs="pick"]'); e.value = e.options[0].value; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await setIn('pattern', 'chara_{番号:3}');
    await setFile(`${DV} [data-dv="in-files"]`, F.ok1, F.big, F.off, F.bg, F.small, F.jpg); await idle();
    for (const [w, dark] of [[1280, false], [1440, true], [827, false], [375, true]]) {
      await setSize(w, w < 500 ? 1500 : 900, dark); await sleep(400);
      const r = await ev(`(() => { const out = []; const cut = []; for (const root of [document.querySelector('${DV}'), document.querySelector('.dv-side')]) { if (!root.offsetParent) continue; const f = root.getBoundingClientRect(); for (const e of root.querySelectorAll('button, input:not([type=checkbox]):not([hidden]), select, textarea, .dv-row')) { if (!e.offsetParent) continue; const b = e.getBoundingClientRect(); if (b.right > f.right + 1 || b.left < f.left - 1) out.push(e.textContent.slice(0, 20) || e.dataset.dvs); if (e.matches('.btn, .seg button, .rb-chip') && e.scrollWidth > e.clientWidth + 1) cut.push(e.textContent.trim()); } } return { out, cut, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; })()`);
      check(`${w}px${dark ? '・ダーク' : ''}: はみ出さない・切れない・横スクロールなし`, r.out.length === 0 && r.cut.length === 0 && r.page, JSON.stringify(r));
      const mid = await midWord('.dv-finds li, .dv-hint, .dv-note, .dv-gap'); check(`${w}px: 語の途中で折り返さない`, mid.length === 0, mid.join(','));
      await shot(`8-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800, false);
    // 窓は狭い幅でも収まる
    await setSize(375, 900, true); await act('ai'); await sleep(300); const d = await ev(`(() => { const b = document.querySelector('.dv-ai').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; })()`); check('375px: AI の記録の窓が収まる', d); await shot('8-375-ai'); await click('.dv-ai [data-v="close"]'); await setSize(1280, 800, false);
  });

  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e));
  check('コンソールのエラーが無い', errs.length === 0, errs.slice(0, 3).join(' / '));
}

try { await main(); } catch (e) { failed++; console.error('途中で止まりました:', e); } finally { await cleanup(); }
console.log('\n---- まとめ');
for (const r of results) console.log(`  ${r.ok ? 'OK' : 'NG'}  [${r.letter}] ${r.title}`);
console.log(failed ? `失敗 ${failed}` : 'すべて成功');
process.exit(failed ? 1 : 0);
