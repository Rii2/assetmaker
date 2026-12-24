// 名前付きプリセット・toast の「元に戻す」の通し確認（Edge を CDP で動かす・Node 22 だけで動く。素材は sharp で作る）。
//
//   node scripts/e2e-presets.mjs --url http://127.0.0.1:5195/ --out-dir C:\tmp\e2e-presets [--steps a,b,c] [--ai-off]
//
// AI サーバには繋がない（誰もいない所へ向ける）。--ai-off は他の通しと引数をそろえるためだけの印（いつも AI なしで流す）。
// 手順: a 04 ベクター（保存→変える→当てる→元に戻す・図形の数）/ b 04 のリセットと消す・元に戻す・再読み込み・書き出し／読み込み
//       c 02 復元 / d 03 切り抜き / e 吹き出しの操作（Esc・focus・Enter・7 行目からのスクロール・16 字・同じ名前）
//       f 壊れた保存値 / g 見た目（1440 と 375・ライト／ダーク・はみ出し） / h 状態行で行が動かない・最長の知らせ・固定パレットが無いとき
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5195/', out: join(tmpdir(), 'e2e-presets'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') { /* いつも AI なし */ }
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
mkdirSync(opt.out, { recursive: true });
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

const svgPic = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(20,70%,62%)"/><stop offset="1" stop-color="hsl(80,60%,32%)"/></linearGradient></defs>
  <rect width="480" height="360" fill="url(#g)"/>
  <circle cx="240" cy="170" r="110" fill="#e0a37c" stroke="#2a1a14" stroke-width="6"/>
  <circle cx="205" cy="150" r="14" fill="#1b2a52"/><circle cx="275" cy="150" r="14" fill="#1b2a52"/>
  <path d="M190 215 Q240 255 290 215" fill="none" stroke="#a02c3a" stroke-width="8" stroke-linecap="round"/>
  <rect x="36" y="262" width="120" height="70" fill="#d33a2f" stroke="#111" stroke-width="4"/>
  <rect x="330" y="40" width="110" height="60" fill="#f2d03b" stroke="#111" stroke-width="4"/>
  <circle cx="300" cy="130" r="3" fill="#ffffff"/><circle cx="60" cy="60" r="2" fill="#ffffff"/><circle cx="100" cy="90" r="2" fill="#000"/></svg>`;
const PIC = join(FIX, 'pic.png');
await sharp(Buffer.from(svgPic)).png().toFile(PIC);

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
let nChecks = 0;
let nSteps = 0;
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
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}` });
  // ベクター化の依頼を数える。ダウンロード（a.click）を拾う。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__vz = 0; const pm = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && m.type === 'vectorize') window.__vz++; return pm.call(this, m, ...r); };
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };` });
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
    await sleep(100);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function open(ls = {}, w = 1440, h = 900, dark = false) {
  await setSize(w, h, dark);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries({ 'assetmaker.aiUrl': DEAD_AI, ...ls }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
  await reload();
}
async function reload() {
  const l = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l, sleep(20000)]);
  await waitFor(`!!document.getElementById('btn-presets')`, 10000, 'アプリの起動');
  await sleep(300);
}
async function setFile(sel, ...paths) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: paths });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const exists = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
async function press(key, code, vk, t) {
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}
const pressEnter = () => press('Enter', 'Enter', 13, '\r');
const pressEsc = () => press('Escape', 'Escape', 27);
const pressTab = async (shift = false) => {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
};
const typeText = (t) => send('Input.insertText', { text: t });
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
const downloaded = async (ms = 15000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, text: Buffer.from(d.b64, 'base64').toString('utf8') }; };
const vz = () => ev(`window.__vz`);
const idle = `document.getElementById('progress').hidden`;
async function settle(fn, ms = 60000) {
  const n0 = await vz();
  await fn();
  await waitFor(`window.__vz > ${n0} && ${idle}`, ms, 'ベクター化の完了');
  await sleep(150);
}
async function loadImage(path) {
  const n0 = await vz();
  await setFile('#file-input', path);
  await waitFor(`window.__vz > ${n0} && ${idle} && document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込みとベクター化');
  await sleep(200);
}
const svgInfo = () => ev(`(async () => { const s = document.getElementById('img-vec').getAttribute('src'); if (!s) return { paths: -1, hash: 'none' }; const t = await (await fetch(s)).text(); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return { paths: (t.match(/<path/g) || []).length, hash: t.length + ':' + h }; })()`);
const toastText = () => ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
const toastHas = (re) => ev(`!document.getElementById('toast').hidden && ${re}.test(document.getElementById('toast').textContent)`);
const popOpen = () => exists('#preset-pop');
async function openPop() {
  if (!(await popOpen())) await click('#btn-presets');
  await waitFor(`!!document.getElementById('preset-pop')`, 3000, '吹き出し');
}
// 名前の入力中の Esc は入力を取りやめるだけなので、閉じるまで最大 3 回押す
async function closePop() {
  for (let i = 0; i < 3 && (await popOpen()); i++) { await pressEsc(); await sleep(120); }
  await waitFor(`!document.getElementById('preset-pop')`, 3000, '吹き出しを閉じる');
}
/** 吹き出しを開いて、名前を付けて保存する（保存して開いたまま）。 */
async function savePreset(name) {
  await openPop();
  if (await ev(`document.querySelector('#preset-pop .pr-form').hidden`)) await click('#preset-pop [data-pr="save"]');
  await waitFor(`!document.querySelector('#preset-pop .pr-form').hidden`, 3000, '名前の入力欄');
  await ev(`(() => { const i = document.querySelector('#preset-pop .pr-name'); i.focus(); i.value = ''; return true; })()`);
  await typeText(name);
  await pressEnter();
  await waitFor(`document.querySelector('#preset-pop .pr-form').hidden`, 3000, '保存の完了');
}
const rowNames = () => ev(`[...document.querySelectorAll('#preset-pop .pr-row .pr-row-name')].map((e) => e.textContent)`);
const rowSums = () => ev(`[...document.querySelectorAll('#preset-pop .pr-row .pr-row-sum')].map((e) => e.textContent)`);
const store = (k) => ev(`JSON.parse(localStorage.getItem('assetmaker.presets.${k}') || 'null')`);
async function applyRow(name) {
  await openPop();
  await ev(`(() => { const r = [...document.querySelectorAll('#preset-pop .pr-row')].find((x) => x.querySelector('.pr-row-name').textContent === ${JSON.stringify(name)}); if (!r) throw new Error('行が無い: ' + ${JSON.stringify(name)}); r.querySelector('.pr-apply').click(); return true; })()`);
}
const clickToastAction = () => ev(`(() => { const b = document.querySelector('#toast .toast-action'); if (!b) throw new Error('「元に戻す」が無い'); b.click(); return true; })()`);
const setRange = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(String(v))}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return i.value; })()`);
const checked = (sel) => ev(`document.querySelector(${JSON.stringify(sel)} + ' [aria-checked="true"]')?.dataset.value ?? null`);

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}
const pageOverflow = () => ev(`(() => { const se = document.scrollingElement; return se.scrollWidth - se.clientWidth; })()`);
const popBox = () => ev(`(() => { const p = document.getElementById('preset-pop'); if (!p) return null; const r = p.getBoundingClientRect(); const ins = document.querySelector('.inspector').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight, il: ins.left, ir: ins.right, sw: p.scrollWidth, cw: p.clientWidth }; })()`);
/** 吹き出しの中の字が切れていないか（行の名前・要約・ボタンの scrollWidth > clientWidth）。 */
const clipped = () => ev(`(() => { const bad = []; for (const e of document.querySelectorAll('#preset-pop .pr-row-name, #preset-pop .pr-row-sum, #preset-pop .btn, #preset-pop .pr-msg, #preset-pop .pr-empty')) { if (!e.getClientRects().length) continue; if (e.scrollWidth > e.clientWidth + 0.5) bad.push(e.className + ':' + e.textContent.slice(0, 12) + ' ' + e.scrollWidth + '/' + e.clientWidth); } return bad; })()`);
function check(name, ok, detail = '') {
  nChecks++;
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  nSteps++;
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}
async function loadAndGo(wsName) {
  await loadImage(PIC);
  await gotoWs(wsName);
}

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  await connect();
  let vA = null;
  let vB = null;

  await step('a', '04 ベクター: 保存 → 値を変える → 当てる（設定欄・図形の数が戻る）→ 元に戻す', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    check('画像を開く前は「プリセット」を出さない（読み込み画面）', !(await ev(`!!document.getElementById('btn-presets').getClientRects().length`)));
    await loadAndGo('vector');
    check('04 では「プリセット」が「リセット」の左に出る', await ev(`(() => { const a = document.getElementById('btn-presets').getBoundingClientRect(), b = document.getElementById('btn-reset').getBoundingClientRect(); return a.width > 0 && a.right <= b.left + 1 && Math.abs(a.top - b.top) < 2; })()`));
    await settle(() => click('#presets [data-value="illustration"]'));
    await setRange('#opt-speckle', 9);
    await settle(() => click('#opt-denoise'));
    vA = { ...(await svgInfo()), speckle: await ev(`document.getElementById('opt-speckle').value`), denoise: await ev(`document.getElementById('opt-denoise').checked`) };
    await savePreset('設定A');
    check('保存すると一覧に出る', (await rowNames()).join() === '設定A', (await rowNames()).join());
    check('保存の知らせが吹き出しの中に出る', /『設定A』を保存しました/.test(await text('#preset-pop .pr-msg')));
    const st = await store('vector');
    check('localStorage に { v:1, items:[{ id, name, value, savedAt }] } で残る・固定パレットの色は持たない', st?.v === 1 && st.items.length === 1 && st.items[0].name === '設定A' && typeof st.items[0].id === 'string' && typeof st.items[0].savedAt === 'number' && !('fixedPalette' in st.items[0].value.opts), JSON.stringify(st).slice(0, 200));
    await closePop();
    // 値を変える
    await settle(() => click('#presets [data-value="logo"]'));
    await setRange('#opt-speckle', 30);
    await settle(() => click('#opt-layering [data-value="cutouts"]'));
    vB = { ...(await svgInfo()), speckle: await ev(`document.getElementById('opt-speckle').value`) };
    check('変えると結果が変わる', vB.hash !== vA.hash, `${vA.paths}→${vB.paths}`);
    // 当てる
    await settle(() => applyRow('設定A'));
    const a = await svgInfo();
    check('当てると設定欄が戻る（ノイズ除去・ノイズ軽減・くり抜く→重ねる）', (await ev(`document.getElementById('opt-speckle').value`)) === vA.speckle && (await ev(`document.getElementById('opt-denoise').checked`)) === vA.denoise && (await checked('#opt-layering')) === 'stacked');
    check('当てると結果（図形の数・中身）が元の物に戻る', a.paths === vA.paths && a.hash === vA.hash, `${a.paths}/${vA.paths}`);
    check('当てたら吹き出しが閉じて「プリセット」へ focus が戻る', !(await popOpen()) && (await ev(`document.activeElement?.id`)) === 'btn-presets');
    check('知らせ「『設定A』を当てました」に「元に戻す」が付く（キーボードで届く）', (await toastHas(/『設定A』を当てました/)) && (await ev(`(() => { const b = document.querySelector('#toast .toast-action'); b.focus(); return document.activeElement === b && b.tagName === 'BUTTON' && b.textContent === '元に戻す'; })()`)));
    // 元に戻す（キーボードの Enter で）
    const n0 = await vz();
    await pressEnter();
    await waitFor(`window.__vz > ${n0} && ${idle}`, 60000, '元に戻すの再ベクター化');
    await sleep(150);
    const b2 = await svgInfo();
    check('「元に戻す」（Enter）で当てる前（B）の設定欄・結果に戻る', (await ev(`document.getElementById('opt-speckle').value`)) === vB.speckle && (await checked('#opt-layering')) === 'cutouts' && b2.hash === vB.hash && b2.paths === vB.paths, `${b2.paths}/${vB.paths}`);
    check('「元に戻す」を押すと知らせが閉じる', !(await toastText()));
    const sv = await ev(`JSON.parse(localStorage.getItem('vectorize.settings'))`);
    check('元に戻した設定は vectorize.settings にも保存される', sv.opts.speckle === Number(vB.speckle) && sv.opts.layering === 'cutouts');
  });

  await step('b', '04: リセットの「元に戻す」・消す→元に戻す・再読み込み・書き出し／読み込み・最適化の設定', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    await loadAndGo('vector');
    await settle(() => click('#presets [data-value="photo"]'));
    await setRange('#opt-speckle', 21);
    await ev(`(() => { const p = document.getElementById('vecopt-panel'); const sw = p.querySelector('input[type="checkbox"][role="switch"]'); if (!sw.checked) sw.click(); return true; })()`);
    await sleep(400);
    check('前提: 最適化が ON で保存されている', (await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt'))?.on`)) === true);
    // --- リセットの「元に戻す」
    const spBefore = await ev(`document.getElementById('opt-speckle').value`);
    await settle(() => click('#btn-reset'));
    check('リセット: 設定が初期値に戻り、知らせは今の文言のまま「設定を初期値に戻しました」＋「元に戻す」', (await toastText()).startsWith('設定を初期値に戻しました') && (await text('#toast .toast-action')) === '元に戻す' && (await ev(`document.getElementById('opt-speckle').value`)) === '1');
    check('リセット: 最適化の設定も既定（オフ）に戻る', (await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt')).on`)) === false);
    await settle(() => clickToastAction());
    check('「元に戻す」でリセット前の設定欄に戻る（ノイズ除去 21・組み込みの印は手で変えたので無し）', (await ev(`document.getElementById('opt-speckle').value`)) === spBefore && (await checked('#presets')) === null);
    check('「元に戻す」で最適化の設定（ON）も戻る', (await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt')).on`)) === true);
    check('「元に戻す」で結果の図形が戻る（図形あり）', (await svgInfo()).paths > 0);
    // --- 保存・消す・元に戻す
    await savePreset('一つ目');
    await savePreset('二つ目');
    await savePreset('三つ目');
    check('新しい物が上（三つ目・二つ目・一つ目）', (await rowNames()).join() === '三つ目,二つ目,一つ目', (await rowNames()).join());
    check('要約に「最適化」が出る', /最適化/.test((await rowSums())[0]), (await rowSums())[0]);
    await ev(`document.querySelectorAll('#preset-pop .pr-row')[1].querySelector('.pr-del').click()`);
    check('消す: 一覧から消え、知らせ「『二つ目』を消しました」＋「元に戻す」', (await rowNames()).join() === '三つ目,一つ目' && (await toastHas(/『二つ目』を消しました/)) && (await text('#toast .toast-action')) === '元に戻す');
    check('消すと localStorage からも消える', (await store('vector')).items.length === 2);
    await clickToastAction();
    check('「元に戻す」で元の位置（2 番目）へ戻る', (await rowNames()).join() === '三つ目,二つ目,一つ目' && (await store('vector')).items.length === 3, (await rowNames()).join());
    await closePop();
    // --- 再読み込みしても残る
    await reload();
    await loadAndGo('vector');
    await openPop();
    check('再読み込みしても残る（3 件・順も同じ）', (await rowNames()).join() === '三つ目,二つ目,一つ目', (await rowNames()).join());
    // --- 書き出し
    await click('#preset-pop [data-pr="export"]');
    const dl = await downloaded();
    const j = JSON.parse(dl.text);
    check('書き出し: ファイル名 assetmaker-presets-vector.json・{ v:1, place, items:3 }', dl.name === 'assetmaker-presets-vector.json' && j.v === 1 && j.items.length === 3 && j.place === 'assetmaker.presets.vector', dl.name);
    writeFileSync(join(FIX, 'vector-presets.json'), dl.text);
    for (let i = 0; i < 3; i++) await ev(`document.querySelector('#preset-pop .pr-row .pr-del').click()`);
    check('全部消すと「まだありません」・書き出すは押せない', (await rowNames()).length === 0 && !(await ev(`document.querySelector('#preset-pop .pr-empty').hidden`)) && (await ev(`document.querySelector('#preset-pop [data-pr="export"]').disabled`)));
    await setFile('#preset-pop [data-pr="file"]', join(FIX, 'vector-presets.json'));
    await waitFor(`document.querySelectorAll('#preset-pop .pr-row').length === 3`, 5000, '読み込み');
    check('読み込み: 3 件が戻り、「3 件を読み込みました」', (await rowNames()).join() === '三つ目,二つ目,一つ目' && /3 件を読み込みました/.test(await text('#preset-pop .pr-msg')), await text('#preset-pop .pr-msg'));
    await setFile('#preset-pop [data-pr="file"]', join(FIX, 'vector-presets.json'));
    await waitFor(`/0 件を読み込みました/.test(document.querySelector('#preset-pop .pr-msg').textContent)`, 5000, '同じファイルをもう一度');
    check('同じファイルをもう一度読んでも増えない（3 件のまま・「3 件は読み込めません」）', (await count('#preset-pop .pr-row')) === 3 && /3 件は読み込めません/.test(await text('#preset-pop .pr-msg')), await text('#preset-pop .pr-msg'));
    writeFileSync(join(FIX, 'broken.json'), '{oops');
    await setFile('#preset-pop [data-pr="file"]', join(FIX, 'broken.json'));
    await waitFor(`/読めませんでした/.test(document.querySelector('#preset-pop .pr-msg').textContent)`, 5000, '壊れたファイル');
    check('壊れた JSON は「プリセットのファイルとして読めませんでした」・一覧は変わらない', (await count('#preset-pop .pr-row')) === 3);
    await closePop();
    // --- 最適化 ON の保存を当てる（OFF にしてから）
    await ev(`(() => { const sw = document.getElementById('vecopt-panel').querySelector('input[type="checkbox"][role="switch"]'); if (sw.checked) sw.click(); return true; })()`);
    await sleep(400);
    check('前提: 最適化を OFF にした', (await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt')).on`)) === false);
    await settle(() => applyRow('一つ目'));
    check('最適化の ON も当てる設定に入っている', (await ev(`JSON.parse(localStorage.getItem('assetmaker.vecopt')).on`)) === true);
  });

  await step('c', '02 復元: 保存 → 変える → 当てる → 元に戻す・別の場所の JSON は読まない', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    await loadAndGo('restore');
    check('02 でも「プリセット」が出る（「リセット」は出ない）', (await ev(`!!document.getElementById('btn-presets').getClientRects().length`)) && !(await ev(`!!document.getElementById('btn-reset').getClientRects().length`)));
    await waitFor(`!!document.querySelector('.rs-modes [data-mode="anime"]') && !document.querySelector('.rs-modes [data-mode="anime"]').disabled`, 10000, '種類の選択');
    const mode = (m) => click(`.rs-modes [data-mode="${m}"]`);
    const cur = () => ev(`(() => ({ mode: document.querySelector('.rs-modes [aria-checked="true"]')?.dataset.mode, scale: document.querySelector('.rs-root [data-r="scale"] [aria-checked="true"]')?.dataset.scale, strength: document.getElementById('rs-strength')?.value, sharpen: document.getElementById('rs-sharpen')?.value, lock: document.querySelector('.rs-root [data-r="lock"]')?.checked }))()`);
    await mode('anime');
    // AI サーバが無い（ブラウザ内 AI）ので、選べない倍率がある。2× 以外で選べる最初の倍率を使う
    const sc = await ev(`(() => { const b = [...document.querySelectorAll('.rs-root [data-r="scale"] button')].find((x) => !x.hidden && !x.disabled && x.dataset.scale !== '2'); return b ? b.dataset.scale : null; })()`);
    check('前提: 2× のほかに選べる倍率がある', sc !== null, String(sc));
    await click(`.rs-root [data-r="scale"] [data-scale="${sc}"]`);
    await setRange('#rs-strength', 55);
    await setRange('#rs-sharpen', 20);
    const A = await cur();
    check('前提: アニメ・選んだ倍率・強さ 55・シャープ 20', A.mode === 'anime' && A.scale === sc && A.strength === '55' && A.sharpen === '20', JSON.stringify(A));
    await savePreset('アニメ強め');
    check('要約は「アニメ N× · 強さ 55%」', (await rowSums())[0].replace(/\u00a0/g, ' ') === `アニメ ${sc}× · 強さ 55%`, (await rowSums())[0]);
    await closePop();
    await mode('general');
    await click('.rs-root [data-r="scale"] [data-scale="2"]');
    await setRange('#rs-strength', 90);
    await ev(`(() => { const l = document.querySelector('.rs-root [data-r="lock"]'); l.click(); return true; })()`);
    const B = await cur();
    check('前提: 値を変えた（写真・一般・2×・強さ 90・色を固定 OFF）', B.mode === 'general' && B.scale === '2' && B.strength === '90' && B.lock === false, JSON.stringify(B));
    await applyRow('アニメ強め');
    const C = await cur();
    check('当てると 種類・倍率・強さ・シャープ・色を固定が保存した値に戻る', JSON.stringify(C) === JSON.stringify(A), JSON.stringify(C));
    check('当てても復元は走らない（結果の札が出ない）', !(await ev(`!!document.querySelector('.rs-card') && !document.querySelector('.rs-card').hidden`)));
    check('知らせに「元に戻す」', (await toastHas(/『アニメ強め』を当てました/)) && (await text('#toast .toast-action')) === '元に戻す');
    await clickToastAction();
    const D = await cur();
    check('「元に戻す」で当てる前（general・2×・強さ 90・固定 OFF）へ', JSON.stringify(D) === JSON.stringify(B), JSON.stringify(D));
    await openPop();
    await ev(`document.querySelector('#preset-pop .pr-del').click()`);
    check('消す: 知らせ「『アニメ強め』を消しました」＋「元に戻す」・空表示', (await toastHas(/『アニメ強め』を消しました/)) && (await rowNames()).length === 0);
    await clickToastAction();
    check('「元に戻す」で戻る', (await rowNames()).join() === 'アニメ強め');
    await click('#preset-pop [data-pr="export"]');
    const dl = await downloaded();
    check('書き出しのファイル名は assetmaker-presets-restore.json', dl.name === 'assetmaker-presets-restore.json' && JSON.parse(dl.text).place === 'assetmaker.presets.restore', dl.name);
    writeFileSync(join(FIX, 'restore-presets.json'), dl.text);
    await closePop();
    await gotoWs('vector');
    await openPop();
    const nBefore = await count('#preset-pop .pr-row');
    await setFile('#preset-pop [data-pr="file"]', join(FIX, 'restore-presets.json'));
    await waitFor(`/この場所のプリセットではありません/.test(document.querySelector('#preset-pop .pr-msg').textContent)`, 5000, '別の場所の JSON');
    check('復元の JSON を 04 で読むと「この場所のプリセットではありません」・読まない', (await count('#preset-pop .pr-row')) === nBefore);
    check('場所ごとに別の保存先（restore に 1 件・vector には入らない）', (await store('restore')).items.length === 1 && !((await store('vector'))?.items ?? []).some((x) => x.name === 'アニメ強め'));
    await closePop();
  });

  await step('d', '03 切り抜き: 保存 → 変える → 当てる（方法・範囲）→ 元に戻す・線画', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    await loadAndGo('cutout');
    await waitFor(`!!document.querySelector('#cutout-panel [data-m="border"]') && !document.querySelector('#cutout-panel [data-m="border"]').disabled`, 10000, '切り抜きの方法');
    const cur = () => ev(`(() => ({ method: document.querySelector('#cutout-panel [data-m][aria-checked="true"]')?.dataset.m, tol: document.getElementById('ct-b-tol')?.value, con: document.querySelector('#cutout-panel [data-k="b-con"]')?.checked, shift: document.getElementById('ct-r-shift')?.value, task: document.querySelector('#cutout-panel [data-seg="task"] [aria-checked="true"]')?.dataset.v }))()`);
    await click('#cutout-panel [data-m="border"]');
    await setRange('#ct-b-tol', 37);
    await ev(`(() => { const c = document.querySelector('#cutout-panel [data-k="b-con"]'); c.click(); return true; })()`);
    await setRange('#ct-r-shift', 2);
    const A = await cur();
    check('前提: 縁の色・範囲 37・つながった所 OFF・ずらし 2', A.method === 'border' && A.tol === '37' && A.con === false && A.shift === '2', JSON.stringify(A));
    await savePreset('縁の色37');
    check('要約は「縁の色 · 範囲 37」', (await rowSums())[0].replace(/\u00a0/g, ' ') === '縁の色 · 範囲 37', (await rowSums())[0]);
    await closePop();
    await click('#cutout-panel [data-m="pick"]');
    await setRange('#ct-p-tol', 5);
    await setRange('#ct-r-shift', -3);
    const B = await cur();
    await applyRow('縁の色37');
    await sleep(300);
    const C = await cur();
    check('当てると 方法・範囲・つながった所・ずらしが戻る', JSON.stringify(C) === JSON.stringify(A), JSON.stringify(C));
    check('設定は assetmaker.cutout にも保存される', (await ev(`JSON.parse(localStorage.getItem('assetmaker.cutout')).border.tolerance`)) === 37);
    await clickToastAction();
    await sleep(300);
    const D = await cur();
    check('「元に戻す」で当てる前（色を選ぶ・ずらし −3）へ', JSON.stringify(D) === JSON.stringify(B), JSON.stringify(D));
    // 線画の設定
    await click('#cutout-panel [data-seg="task"] [data-v="line"]');
    await sleep(300);
    await click('#cutout-panel [data-s="both"]');
    await setRange('#ct-l-thick', 2);
    await savePreset('線画 両方');
    check('線画の要約は「線画 · 両方」', (await rowSums())[0] === '線画 · 両方', (await rowSums())[0]);
    await closePop();
    await click('#cutout-panel [data-seg="task"] [data-v="bg"]');
    await sleep(300);
    await applyRow('線画 両方');
    await sleep(400);
    check('線画の保存を当てると「線画を取り出す」へ移り、線の設定（両方・太さ +2）が戻る', (await cur()).task === 'line' && (await ev(`document.querySelector('#cutout-panel [data-s="both"]').getAttribute('aria-checked')`)) === 'true' && (await ev(`document.getElementById('ct-l-thick').value`)) === '2');
    await clickToastAction();
    await sleep(300);
    check('「元に戻す」で「背景を除く」へ戻る', (await cur()).task === 'bg');
    check('筆・下地・ブラシは保存に入らない（task・method・border・pick・refine・line だけ）', await ev(`(() => { const v = JSON.parse(localStorage.getItem('assetmaker.presets.cutout')).items[0].value; return Object.keys(v).sort().join() === 'border,line,method,pick,refine,task'; })()`));
  });

  await step('e', '吹き出しの操作: Esc・focus・Enter・同じ名前の上書き・16 字・7 行目からのスクロール・外を押して閉じる', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    await loadAndGo('vector');
    await click('#btn-presets');
    await waitFor(`!!document.getElementById('preset-pop')`, 3000, '吹き出し');
    check('開くと「今の設定を保存…」に focus・aria-expanded=true', (await ev(`document.activeElement?.dataset.pr`)) === 'save' && (await ev(`document.getElementById('btn-presets').getAttribute('aria-expanded')`)) === 'true');
    check('空のときは「まだありません」・書き出すは押せない', (await text('#preset-pop .pr-empty')) === 'まだありません' && (await ev(`document.querySelector('#preset-pop [data-pr="export"]').disabled`)));
    await pressEsc();
    check('Esc で閉じ、「プリセット」へ focus が戻る・aria-expanded=false', !(await popOpen()) && (await ev(`document.activeElement?.id`)) === 'btn-presets' && (await ev(`document.getElementById('btn-presets').getAttribute('aria-expanded')`)) === 'false');
    await click('#btn-presets');
    await waitFor(`!!document.getElementById('preset-pop')`, 3000, '吹き出し');
    await click('#preset-pop [data-pr="save"]');
    check('「今の設定を保存…」→ 名前の入力欄に focus（16 字の制限は下の検査と手順 j）', (await ev(`document.activeElement?.className`)) === 'pr-name');
    await pressEsc();
    check('入力中の Esc は取りやめるだけ（吹き出しは開いたまま・入力欄は消える・保存ボタンに focus）', (await popOpen()) && (await ev(`document.querySelector('#preset-pop .pr-form').hidden`)) && (await ev(`document.activeElement?.dataset.pr`)) === 'save');
    await click('#preset-pop [data-pr="save"]');
    await pressEnter();
    check('名前が空のまま Enter は保存しない（「名前を入れてください」）', (await text('#preset-pop .pr-msg')) === '名前を入れてください' && (await rowNames()).length === 0);
    await typeText('あ'.repeat(30));
    check('名前は 16 字までしか入らない', (await ev(`document.activeElement.value.length`)) === 16);
    await ev(`document.activeElement.value = ''`);
    await typeText('ぜんかく十六文字のなまえですよ');
    await pressEnter();
    check('Enter で保存・保存後は「今の設定を保存…」に focus', (await rowNames()).join() === 'ぜんかく十六文字のなまえですよ' && (await ev(`document.activeElement?.dataset.pr`)) === 'save');
    const row0 = await ev(`(() => { const n = document.querySelector('#preset-pop .pr-row-name'); return { sw: n.scrollWidth, cw: n.clientWidth, len: [...n.textContent].length }; })()`);
    check('全角 15 字の名前が行に収まる（切れない）', row0.len === 15 && row0.sw <= row0.cw, JSON.stringify(row0));
    await ev(`(() => { document.querySelector('#preset-pop [data-pr="save"]').click(); const i = document.querySelector('#preset-pop .pr-name'); i.value = ''; return true; })()`);
    await typeText('ぜんかく十六文字のなまえですよ');
    await setRange('#opt-speckle', 33);
    await ev(`document.querySelector('#preset-pop .pr-name').focus(); true`);
    await pressEnter();
    check('同じ名前は上書き（件数は増えない）・「上書きしました」', (await rowNames()).length === 1 && /上書きしました/.test(await text('#preset-pop .pr-msg')), await text('#preset-pop .pr-msg'));
    check('上書きで中身が新しい設定になる', (await store('vector')).items[0].value.opts.speckle === 33);
    await ev(`(() => { document.querySelector('#preset-pop [data-pr="save"]').click(); const i = document.querySelector('#preset-pop .pr-name'); i.value = ''; return true; })()`);
    await typeText('てすと');
    await pressEnter();
    await ev(`(() => { document.querySelector('#preset-pop [data-pr="save"]').click(); const i = document.querySelector('#preset-pop .pr-name'); i.value = ''; return true; })()`);
    await typeText('  てすと ');
    await pressEnter();
    check('前後の空白だけ違う名前も同じ名前として上書き（2 件のまま）', (await rowNames()).length === 2 && /上書きしました/.test(await text('#preset-pop .pr-msg')), (await rowNames()).join());
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 500, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 500, button: 'left', clickCount: 1 });
    check('外を押すと閉じる', !(await popOpen()));
    // 7 行目からスクロール
    const items = Array.from({ length: 10 }, (_, i) => ({ id: `id${i}`, name: `プリセット${i + 1}`, savedAt: 1000 - i, value: { opts: { colors: i + 2 }, preset: 'illustration' } }));
    await ev(`localStorage.setItem('assetmaker.presets.vector', ${JSON.stringify(JSON.stringify({ v: 1, items }))}); true`);
    await reload();
    await loadAndGo('vector');
    await openPop();
    const sc = await ev(`(() => { const l = document.querySelector('#preset-pop .pr-list'); const rows = [...l.querySelectorAll('.pr-row')]; return { n: rows.length, ch: l.clientHeight, sh: l.scrollHeight, rowH: rows[0].getBoundingClientRect().height, ov: getComputedStyle(l).overflowY }; })()`);
    check('10 件: 一覧の高さは 6 行（216px）・行は 36px・その場でスクロール', sc.n === 10 && sc.ch === 216 && sc.rowH === 36 && sc.sh > sc.ch && ['auto', 'scroll'].includes(sc.ov), JSON.stringify(sc));
    const vis = await ev(`(() => { const l = document.querySelector('#preset-pop .pr-list'); const lb = l.getBoundingClientRect(); return [...l.querySelectorAll('.pr-row')].map((r) => { const b = r.getBoundingClientRect(); return b.top >= lb.top - 0.5 && b.bottom <= lb.bottom + 0.5; }); })()`);
    check('1〜6 行目は見えていて、7 行目からは隠れている', vis.slice(0, 6).every(Boolean) && vis.slice(6).every((v) => !v), JSON.stringify(vis));
    await ev(`document.querySelector('#preset-pop .pr-list').scrollTop = 9999; true`);
    check('スクロールすると 10 行目まで届く', await ev(`(() => { const l = document.querySelector('#preset-pop .pr-list'); const lb = l.getBoundingClientRect(); const b = [...l.querySelectorAll('.pr-row')].pop().getBoundingClientRect(); return b.bottom <= lb.bottom + 0.5 && b.top >= lb.top - 0.5; })()`));
    check('吹き出し全体の高さが画面に収まる', await ev(`(() => { const r = document.getElementById('preset-pop').getBoundingClientRect(); return r.bottom <= window.innerHeight && r.top >= 0; })()`));
    await ev(`document.querySelector('#preset-pop .pr-list').scrollTop = 0; document.querySelector('#preset-pop .pr-apply').focus(); true`);
    await press('ArrowDown', 'ArrowDown', 40);
    check('↓ で次の行へ', (await ev(`document.activeElement?.closest('.pr-row')?.dataset.id`)) === 'id1');
    await pressTab();
    // 一覧の Tab の止まる所は 1 つになった（「消す」は Delete キーとマウス）。Tab は「消す」を飛ばして「読み込む」へ進む
    check('Tab は「消す」を飛ばして「読み込む」へ', (await ev(`document.activeElement?.dataset.pr`)) === 'import');
    await ev(`document.querySelector('#preset-pop .pr-row[data-id="id1"] .pr-del').focus(); true`);
    check('「消す」に focus が来たら（hover しなくても）見える', (await ev(`getComputedStyle(document.activeElement).opacity`)) === '1');
    await ev(`document.querySelector('#preset-pop .pr-row[data-id="id1"] .pr-apply').focus(); true`);
    await pressEnter();
    await waitFor(`!document.getElementById('preset-pop')`, 3000, '当てて閉じる');
    check('行で Enter → 当てる（閉じて「元に戻す」付きの知らせ）', (await toastHas(/『プリセット2』を当てました/)) && (await text('#toast .toast-action')) === '元に戻す');
    await waitFor(`${idle}`, 30000, '当てたあとの再ベクター化');
    check('当てた色数（3）が 04 の設定に入る', (await ev(`JSON.parse(localStorage.getItem('vectorize.settings')).opts.colors`)) === 3);
    // 上限
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, name: `m${i}`, savedAt: 1, value: { opts: {}, preset: '' } }));
    await ev(`localStorage.setItem('assetmaker.presets.vector', ${JSON.stringify(JSON.stringify({ v: 1, items: many }))}); true`);
    await openPop();
    await ev(`document.querySelector('#preset-pop [data-pr="save"]').click(); true`);
    await typeText('あふれる');
    await pressEnter();
    check('31 件目は「30 件まで」で断る（古い物を消さない）', /30 件まで/.test(await text('#preset-pop .pr-msg')) && (await count('#preset-pop .pr-row')) === 30, await text('#preset-pop .pr-msg'));
    await closePop();
  });

  await step('f', '壊れた保存値でもアプリが止まらない', async () => {
    for (const bad of ['null', '5', '[1,2]', '"x"', '{oops', '{"v":1,"items":5}', '{"v":1,"items":[null,5,{"name":"x"}]}', '{"v":9,"items":[]}']) {
      const n0 = consoleErrors.length;
      await open({ 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': bad, 'assetmaker.presets.restore': bad, 'assetmaker.presets.cutout': bad });
      await loadAndGo('vector');
      await openPop();
      const errs = consoleErrors.slice(n0).filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184/.test(e));
      const empty = (await rowNames()).length === 0;
      await savePreset('復旧');
      check(`保存値 ${bad.slice(0, 22)} → 空として開く・エラーなし・保存し直せる`, empty && errs.length === 0 && (await rowNames()).join() === '復旧', errs.join(' | ').slice(0, 160));
      await closePop();
    }
    await open({ 'assetmaker.ws': 'vector', 'assetmaker.presets.restore': '5', 'assetmaker.presets.cutout': '[1]' });
    await loadAndGo('restore');
    await openPop();
    check('02 も壊れた保存値で空として開く', (await rowNames()).length === 0);
    await closePop();
    await gotoWs('cutout');
    await openPop();
    check('03 も壊れた保存値で空として開く', (await rowNames()).length === 0);
    await closePop();
    const odd = { v: 1, items: [{ id: 'z', name: '範囲外', savedAt: 1, value: { opts: { speckle: 9999, smoothness: -5, cornerAngle: 7, colors: 5000, upscale: 3 }, method: 'weird', preset: 'photo' } }] };
    await open({ 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': JSON.stringify(odd) });
    await loadAndGo('vector');
    await settle(() => applyRow('範囲外'));
    const so = await ev(`JSON.parse(localStorage.getItem('vectorize.settings'))`);
    check('範囲外の値を持つ保存を当てても丸められる（ノイズ除去 60・なめらかさ 0.2・角 90・色数 256・拡大 自動・方式 標準）', so.opts.speckle === 60 && so.opts.smoothness === 0.2 && so.opts.cornerAngle === 90 && so.opts.colors === 256 && so.opts.upscale === 0 && so.method === 'classic', JSON.stringify(so.opts));
  });

  await step('g', '見た目: 1440 と 375・ライト／ダーク・はみ出し・切れた字', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, name: i === 0 ? 'ぜんかく十六文字のなまえですよ' : `プリセット${i}`, savedAt: 100 - i, value: { opts: { colors: 24 }, preset: 'illustration', optimize: { on: i % 2 === 0 } } }));
    const LS = { 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': JSON.stringify({ v: 1, items: eight }), 'assetmaker.presets.restore': JSON.stringify({ v: 1, items: [{ id: 'r', name: 'アニメ強め', savedAt: 1, value: { params: { mode: 'general', scale: 4 }, finish: { strength: 1 } } }] }) };
    for (const [w, h, dark] of [[1440, 900, false], [1440, 900, true], [375, 812, false], [375, 812, true]]) {
      await open(LS, w, h, dark);
      await loadAndGo('vector');
      await openPop();
      await sleep(200);
      const tag = `g-${w}-${dark ? 'dark' : 'light'}`;
      await shot(`${tag}-vector`);
      const box = await popBox();
      check(`${tag}: 吹き出しは画面・設定欄の中（幅 264 以下）`, !!box && box.l >= 0 && box.r <= box.vw && box.l >= box.il - 0.5 && box.r <= box.ir + 0.5 && box.w <= 264.5 && box.t >= 0 && box.b <= box.vh && box.sw <= box.cw, JSON.stringify(box));
      check(`${tag}: 横スクロールなし（文書）`, (await pageOverflow()) <= 0, `${await pageOverflow()}`);
      const cl = await clipped();
      check(`${tag}: 切れた字・はみ出す字なし`, cl.length === 0, JSON.stringify(cl));
      const n16 = await ev(`(() => { const n = document.querySelector('#preset-pop .pr-row-name'); return [n.scrollWidth, n.clientWidth]; })()`);
      check(`${tag}: 全角 15 字の名前が行に収まる`, n16[0] <= n16[1], JSON.stringify(n16));
      const hs = await ev(`(() => { const r = document.querySelector('.inspector-scroll'); return r.scrollWidth - r.clientWidth; })()`);
      check(`${tag}: 設定欄に横ずれなし`, hs <= 0, `${hs}`);
      const head = await ev(`(() => { const h = document.querySelector('.inspector-head').getBoundingClientRect(); const a = document.getElementById('btn-presets').getBoundingClientRect(); const b = document.getElementById('btn-reset').getBoundingClientRect(); const t = document.getElementById('ws-title').getBoundingClientRect(); return { inside: a.left >= h.left && b.right <= h.right + 0.5, noOverlap: a.right <= b.left + 0.5 && t.right <= a.left + 0.5 }; })()`);
      check(`${tag}: 見出しの 3 つ（題・プリセット・リセット）が重ならない`, head.inside && head.noOverlap, JSON.stringify(head));
      await ev(`document.querySelector('#preset-pop [data-pr="save"]').click(); true`);
      await typeText('ぜんかく十六文字のなまえですよ');
      await shot(`${tag}-vector-form`);
      check(`${tag}: 入力欄を出しても吹き出しが画面に収まる`, await ev(`(() => { const r = document.getElementById('preset-pop').getBoundingClientRect(); return r.bottom <= window.innerHeight && r.right <= document.documentElement.clientWidth; })()`));
      await closePop();
      await settle(() => applyRow('プリセット1'));
      await shot(`${tag}-toast`);
      const tb = await ev(`(() => { const t = document.getElementById('toast').getBoundingClientRect(); const a = document.querySelector('#toast .toast-action').getBoundingClientRect(); const tx = document.querySelector('#toast .toast-text'); return { l: t.left, r: t.right, vw: document.documentElement.clientWidth, actionInside: a.left >= t.left && a.right <= t.right, textClip: tx.scrollWidth > tx.clientWidth + 0.5 }; })()`);
      check(`${tag}: 知らせ（元に戻す付き）は画面の中・ボタンは知らせの中・字が切れない`, tb.l >= 0 && tb.r <= tb.vw && tb.actionInside && !tb.textClip, JSON.stringify(tb));
      await gotoWs('restore');
      await openPop();
      await shot(`${tag}-restore`);
      const b2 = await popBox();
      check(`${tag}: 02 の吹き出しも画面・設定欄の中・字が切れない`, !!b2 && b2.l >= b2.il - 0.5 && b2.r <= b2.ir + 0.5 && b2.r <= b2.vw && (await clipped()).length === 0 && (await pageOverflow()) <= 0, JSON.stringify(b2));
      await closePop();
      await gotoWs('cutout');
      await openPop();
      const b3 = await popBox();
      check(`${tag}: 03 の吹き出しも画面の中`, !!b3 && b3.l >= 0 && b3.r <= b3.vw && (await pageOverflow()) <= 0);
      await closePop();
    }
    await setSize(1440, 900);
  });

  await step('h', '吹き出しの状態行で行が動かない・最長の知らせが浮き部品と重ならない・固定パレットが無いとき知らせに添える', async () => {
    const NAME16 = '一二三四五六七八九十一二三四五六';
    const mk = (id, name, extra = {}) => ({ id, name, savedAt: 100, value: { opts: { colors: 24 }, preset: 'illustration', optimize: { on: false }, ...extra } });
    const LS = { 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': JSON.stringify({ v: 1, items: [mk('p1', 'ふつう'), mk('p2', NAME16, { palette: '存在しないパレット' })] }) };
    for (const [w, h] of [[1440, 900], [375, 812]]) {
      await open(LS, w, h);
      await loadAndGo('vector');
      await openPop();
      await sleep(200);
      const tops = () => ev(`(() => { const t = (e) => e ? Math.round(e.getBoundingClientRect().top * 100) / 100 : null; const b = document.querySelector('#preset-pop [data-pr="save"]'); const pp = document.getElementById('preset-pop').getBoundingClientRect(); return { ph: Math.round(pp.height), pt: Math.round(pp.top), nrows: document.querySelectorAll('#preset-pop .pr-row').length, save: b.hidden ? null : t(b), row: t(document.querySelector('#preset-pop .pr-row')), msgHidden: document.querySelector('#preset-pop .pr-msg').classList.contains('is-empty'), md: getComputedStyle(document.querySelector('#preset-pop .pr-msg')).display + '/' + document.querySelector('#preset-pop .pr-msg').getBoundingClientRect().height, msg: document.querySelector('#preset-pop .pr-msg').textContent, vis: getComputedStyle(document.querySelector('#preset-pop .pr-msg')).visibility }; })()`);
      const T0 = await tops();
      await click('#preset-pop [data-pr="save"]');
      await waitFor(`!document.querySelector('#preset-pop .pr-form').hidden`, 3000, '名前の入力欄');
      await ev(`(() => { const i = document.querySelector('#preset-pop .pr-name'); i.focus(); i.value = ''; return true; })()`);
      await typeText('ふつう'); // 同じ名前は上書き（行の数が変わらない）
      await pressEnter();
      await waitFor(`document.querySelector('#preset-pop .pr-form').hidden`, 3000, '保存の完了');
      const T1 = await tops();
      await click('#preset-pop [data-pr="save"]');
      await pressEsc(); // 入力を取りやめる（状態行は消える）
      await waitFor(`document.querySelector('#preset-pop .pr-form').hidden`, 3000, '入力欄が閉じる');
      const T2 = await tops();
      check(`${w}: 状態行が出ている間（${T1.msg}）は本当に出ている`, !T1.msgHidden && /上書きしました/.test(T1.msg) && T1.vis === 'visible', JSON.stringify(T1));
      check(`${w}: 「今の設定を保存…」と 1 行目のプリセットの top が 出る前・出ている間・消えた後で同じ（差 0）`, T0.save === T1.save && T1.save === T2.save && T0.row === T1.row && T1.row === T2.row, `保存 ${T0.save}/${T1.save}/${T2.save}・行 ${T0.row}/${T1.row}/${T2.row}・${JSON.stringify([T0, T1, T2].map((x) => [x.ph, x.pt, x.nrows, x.md, x.vis]))}`);
      await shot(`h-bubble-${w}`);
      await closePop();
      // 最長の知らせ: 16 字の名前＋固定パレットが無い（実際の吹き出しから）
      await settle(() => applyRow(NAME16));
      await sleep(350);
      const note = await toastText();
      check(`${w}: 固定パレットが無いと知らせに添える（『名前』を当てました（固定パレットは無いため外しました））`, note.includes(`『${NAME16}』を当てました（固定パレットは無いため外しました）`), note);
      const g = await ev(`(() => { const R = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; }; const vis = (e) => e && e.getClientRects().length > 0; const t = R(document.getElementById('toast')); const o = {}; for (const [k, s] of [['float-bl', '.float-bl'], ['float-br', '.float-br'], ['view-mode', '#view-mode'], ['statusbar', '.statusbar'], ['progress', '#progress']]) { const e = document.querySelector(s); if (e && vis(e)) o[k] = R(e); } return { t, o, W: document.documentElement.clientWidth }; })()`);
      const hit = Object.entries(g.o).filter(([, r]) => Math.min(g.t.r, r.r) - Math.max(g.t.l, r.l) > 0.5 && Math.min(g.t.b, r.b) - Math.max(g.t.t, r.t) > 0.5).map(([k]) => k);
      check(`${w}: 本物の最長の知らせが浮き部品・表示の切替・下の帯と重ならない（交差 0）`, hit.length === 0 && g.t.l >= 0 && g.t.r <= g.W, `重なり [${hit}]・toast ${Math.round(g.t.l)}-${Math.round(g.t.r)}×${Math.round(g.t.t)}-${Math.round(g.t.b)}`);
      await shot(`h-toast-${w}`);
      // 固定パレットがあるものには添えない
      await settle(() => applyRow('ふつう'));
      check(`${w}: 固定パレットが無関係なプリセットには添えない`, !(await toastText()).includes('固定パレット'), await toastText());
    }
    await setSize(1440, 900);
  });

  await step('i', '色の編集が外れたことを、当てた知らせに添える（固定パレットの件と両方起きたら 1 つの知らせ）', async () => {
    const NAME16 = '一二三四五六七八九十一二三四五六';
    const mk = (id, name, colors, extra = {}) => ({ id, name, savedAt: 100, value: { opts: { colors }, preset: 'illustration', optimize: { on: false }, ...extra } });
    const LS = { 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': JSON.stringify({ v: 1, items: [mk('p3', NAME16, 6, { palette: '存在しないパレット' }), mk('p4', '色だけ', 5)] }) };
    for (const [w, h] of [[1440, 900], [1060, 800], [375, 812]]) {
      await open(LS, w, h);
      await loadAndGo('vector');
      const edit = async () => {
        await settle(() => ev(`document.querySelector('#pal .pal-sim-in').value = '0.2'; document.querySelector('#pal .pal-sim-in').dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pal [data-act="similar"]').click(); true`));
      };
      await edit();
      await settle(() => applyRow('色だけ'));
      await sleep(350);
      const t1 = await toastText();
      check(`${w}: 色の編集をしてから色数の違うプリセットを当てると、知らせに「色の編集は外れました」が付く`, /『色だけ』を当てました（色の編集は外れました）/.test(t1) && !/取り消しました/.test(t1), t1);
      await open(LS, w, h);
      await loadAndGo('vector');
      await edit();
      await settle(() => applyRow(NAME16));
      await sleep(350);
      const t2 = await toastText();
      check(`${w}: 両方起きたら 1 つの知らせ（固定パレットは無いため外しました・色の編集は外れました）`, t2.includes(`『${NAME16}』を当てました（固定パレットは無いため外しました・色の編集は外れました）`), t2);
      const g = await ev(`(() => { const R = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; }; const vis = (e) => e && e.getClientRects().length > 0; const t = R(document.getElementById('toast')); const o = {}; for (const [k, s] of [['float-bl', '.float-bl'], ['float-br', '.float-br'], ['view-mode', '#view-mode'], ['statusbar', '.statusbar'], ['progress', '#progress']]) { const e = document.querySelector(s); if (e && vis(e)) o[k] = R(e); } const tx = document.querySelector('#toast .toast-text'); return { t, o, W: document.documentElement.clientWidth, clip: tx.scrollWidth > tx.clientWidth + 1 }; })()`);
      const hit = Object.entries(g.o).filter(([, r]) => Math.min(g.t.r, r.r) - Math.max(g.t.l, r.l) > 0.5 && Math.min(g.t.b, r.b) - Math.max(g.t.t, r.t) > 0.5).map(([k]) => k);
      check(`${w}: その知らせは画面の中・切れず・浮き部品と重ならない`, hit.length === 0 && !g.clip && g.t.l >= 0 && g.t.r <= g.W, `重なり [${hit}]・toast ${Math.round(g.t.l)}-${Math.round(g.t.r)}`);
      await shot(`i-toast-${w}`);
    }
    await setSize(1440, 900);
  });

  await step('j', '吹き出しの一覧: Tab の止まる所は 1 つ・↑↓ で行を移る・Delete で消して元に戻す・名前は 16 文字（絵文字でも）', async () => {
    const mk = (id, name) => ({ id, name, savedAt: 100, value: { opts: { colors: 24 }, preset: 'illustration', optimize: { on: false } } });
    await open({ 'assetmaker.ws': 'vector', 'assetmaker.presets.vector': JSON.stringify({ v: 1, items: [mk('a', 'いち'), mk('b', 'に'), mk('c', 'さん')] }) });
    await loadAndGo('vector');
    await openPop();
    await sleep(200);
    const who = () => ev(`(() => { const a = document.activeElement; if (!a) return 'none'; if (a.classList.contains('pr-apply')) return 'apply:' + a.querySelector('.pr-row-name').textContent; if (a.dataset.pr) return a.dataset.pr; if (a.classList.contains('pr-del')) return 'del'; return a.id || a.tagName; })()`);
    const tabs = () => ev(`[...document.querySelectorAll('#preset-pop .pr-apply, #preset-pop .pr-del')].map((e) => e.className.split(' ')[0].slice(3) + ':' + e.tabIndex).join()`);
    check('開くと「今の設定を保存…」に focus', (await who()) === 'save');
    check('Tab の止まる所は「当てる」の先頭 1 つだけ（tabindex 0）・ほかの「当てる」と全部の「消す」は -1', (await tabs()) === 'apply:0,del:-1,apply:-1,del:-1,apply:-1,del:-1', await tabs());
    const seq = [];
    for (let i = 0; i < 3; i++) { await pressTab(); seq.push(await who()); }
    check('Tab: 保存 → 一覧（1 つ）→ 読み込む → 書き出す', seq.join() === 'apply:いち,import,export', seq.join());
    await pressTab(true); await pressTab(true);
    check('Shift+Tab で一覧の 1 つへ戻る', (await who()) === 'apply:いち');
    await press('ArrowDown', 'ArrowDown', 40);
    check('↓ で次の行へ・止まる所もその行へ移る', (await who()) === 'apply:に' && (await tabs()) === 'apply:-1,del:-1,apply:0,del:-1,apply:-1,del:-1', `${await who()} ${await tabs()}`);
    await press('ArrowUp', 'ArrowUp', 38);
    check('↑ で前の行へ戻る', (await who()) === 'apply:いち');
    await press('ArrowDown', 'ArrowDown', 40);
    await press('Delete', 'Delete', 46);
    await sleep(200);
    check('Delete でその行を消す（「に」が消えて 2 件・次の行へ focus）', (await rowNames()).join() === 'いち,さん' && (await who()) === 'apply:さん', `${(await rowNames()).join()} ${await who()}`);
    check('消すと知らせ「『に』を消しました」に「元に戻す」が付く', await toastHas(/『に』を消しました/) && (await exists('#toast .toast-action')));
    await clickToastAction();
    await sleep(200);
    check('「元に戻す」で「に」が戻る（3 件）', (await rowNames()).length === 3, (await rowNames()).join());
    check('消すボタンはマウスでは今までどおり押せる（見た目は同じ・表示される）', await ev(`(() => { const d = document.querySelector('#preset-pop .pr-del'); return d.getAttribute('aria-label').includes('を消す') && d.tabIndex === -1; })()`));
    // 名前の 16 文字（絵文字は UTF-16 で 2 つ分）
    await click('#preset-pop [data-pr="save"]');
    await ev(`(() => { const i = document.querySelector('#preset-pop .pr-name'); i.focus(); i.value = ''; return true; })()`);
    await typeText('😀'.repeat(20));
    const n = await ev(`[...document.querySelector('#preset-pop .pr-name').value].length`);
    check('絵文字 20 個を入れても 16 個で止まる（コードポイント数）', n === 16, String(n));
    // 日本語の変換中（未確定）は値を触らない・確定（compositionend）で 16 字に切る
    await ev(`(() => { const i = document.querySelector('#preset-pop .pr-name'); i.value = 'あ'.repeat(20); i.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true })); return true; })()`);
    check('変換中（isComposing の input）は 20 字のまま触らない', (await ev(`[...document.querySelector('#preset-pop .pr-name').value].length`)) === 20);
    await ev(`document.querySelector('#preset-pop .pr-name').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'あ' })); true`);
    check('変換の確定（compositionend）で 16 字になる', (await ev(`[...document.querySelector('#preset-pop .pr-name').value].length`)) === 16);
    await pressEnter();
    await waitFor(`document.querySelector('#preset-pop .pr-form').hidden`, 3000, '保存');
    check('保存した名前も 16 個（ライブラリと同じ数え方）', (await rowNames()).some((t) => [...t].length === 16));
    await closePop();
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184/.test(e));
  console.log(`手順 ${nSteps}・検査 ${nChecks}`);
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバが無いことによる通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-presets 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
