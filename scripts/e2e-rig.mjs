// 10 アニメの枠（src/rig/panel.ts）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。
//
//   node scripts/e2e-rig.mjs --url http://127.0.0.1:5194/ --out-dir tests/out/e2e-rig [--steps 1,2,c,d,8,9,11] [--stub-stage] [--stub-worker] [--mock-ai]
//
// 手順: 1 画像なしで Alt+0（空の案内・②〜④ が選べない）／ 2 「サンプルで試す」を素体 3 種で（絵・左上の文・タブの印）／
//       c 枠: 名前・元に戻す・やり直す・… のメニュー・確かめ・段の開け閉め・進みの帯と中止／ d 取り込みの失敗・PNG を足す／
//       8 分けたパーツから（色の面でパーツを 3 つ → 「アニメで動かす」）／ 9 保存（.amchar）→ 閉じる → 開く／
//       11 5 つの幅 × ライト・ダーク／ 12 コンソールのエラー 0（最後に必ず）
// --stub-stage = ステージが仮の間、絵・左上の文・空の案内の検査を飛ばす（SKIP と出す）。--stub-worker = worker が仮の間、worker が要る検査を飛ばす。
// --mock-ai は受け付けるだけ（この通しは AI サーバに繋がない。08 のパーツは色の面で作る）。
// URL には ?e2e=1 を自動で足す（window.__am.rig.debug を使う）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANDING, navTo } from './nav.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5194/', out: join(ROOT, 'tests', 'out', 'e2e-rig'), steps: null, stubStage: false, stubWorker: false, bear: join(ROOT, 'tests', 'fixtures', 'parts', 'bear.png') };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--stub-stage') opt.stubStage = true;
  else if (a === '--stub-worker') opt.stubWorker = true;
  else if (a === '--mock-ai') { /* 受け付けるだけ */ }
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
opt.out = resolve(opt.out);
if (!existsSync(opt.bear)) throw new Error(`素材が無い: ${opt.bear}`);
mkdirSync(opt.out, { recursive: true });
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0, checks = 0, skipped = 0;
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
let chooserFile = null;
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
    if (m.method === 'Page.fileChooserOpened' && chooserFile) { send('DOM.setFileInputFiles', { files: [chooserFile], backendNodeId: m.params.backendNodeId }).catch(() => {}); chooserFile = null; return; }
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; } // beforeunload（画像を開いたまま移るとき）
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}` });
  // ダウンロード（a.click）を拾う・worker への依頼を記録する・window.__hold の間は 'psd' の依頼を worker へ渡さない（進みの帯と中止を見るため）
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };
    window.__hold = false; window.__posted = []; const pm = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && typeof m.type === 'string') { window.__posted.push({ type: m.type, id: m.id, options: m.options, template: m.template && m.template.id, target: m.target }); if (window.__hold && m.type === 'psd') return; } return pm.call(this, m, ...r); };` });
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
  await waitFor(`location.href.startsWith(${JSON.stringify(new URL(opt.url).origin)}) && document.readyState === 'complete'`, 20000, '目的のページ');
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries({ 'assetmaker.aiUrl': DEAD_AI, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
    await sleep(100);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  if (!q.nodeId) throw new Error(`要素が無い: ${sel}`);
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const exists = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent?.replace(/\\u00a0/g, ' ') ?? null`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
async function key(k, code, vk, { ctrl = false, shift = false } = {}) {
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
}
const pressUndo = () => key('z', 'KeyZ', 90, { ctrl: true });
const pressRedo = () => key('Z', 'KeyZ', 90, { ctrl: true, shift: true });
const pressRedoY = () => key('y', 'KeyY', 89, { ctrl: true });
const pressEnter = () => send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }).then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }));
const pressEsc = () => key('Escape', 'Escape', 27);

// ---- 検査の道具 -----------------------------------------------------------------------------
const hshift = () => ev(`(() => { const out = []; for (const sel of ['.inspector-scroll', '#leftpane']) { const r = document.querySelector(sel); if (!r || !r.getClientRects().length) continue;
  for (const e of [r, ...r.querySelectorAll('*')]) { const cs = getComputedStyle(e); if (!['auto', 'scroll', 'hidden'].includes(cs.overflowX) || !e.getClientRects().length || cs.textOverflow === 'ellipsis') continue;
    if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ':' + e.scrollWidth + '/' + e.clientWidth); } } return out; })()`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}
function check(name, ok, detail = '') {
  checks++;
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
  return ok;
}
/** ステージが本物のときだけ見る検査（--stub-stage の間は SKIP）。 */
function stageCheck(name, ok, detail = '') {
  if (opt.stubStage) { skipped++; console.log(`    SKIP  ${name}（ステージが仮）`); return true; }
  return check(name, ok, detail);
}
/** worker が本物のときだけ見る検査。 */
function workerCheck(name, ok, detail = '') {
  if (opt.stubWorker) { skipped++; console.log(`    SKIP  ${name}（worker が仮）`); return true; }
  return check(name, ok, detail);
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- この通しの道具 ------------------------------------------------------------------------
const D = `window.__am.rig.debug`;
const toastText = () => ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; })()`);
const chr = (expr) => ev(`(() => { const c = ${D}.store.character; return c ? (${expr}) : null; })()`);
const view = () => ev(`${D}.store.view`);
async function openRig() { await open({}); await altKey('Digit0'); await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am.rig`, 10000, '10 が開く'); await sleep(300); }
async function loadSample(tpl) {
  if (tpl) await ev(`${D}.store.setTemplate(${JSON.stringify(tpl)}); true`);
  await ev(`${D}.actions.loadSample().then(() => true)`);
  await waitFor(`!!${D}.store.character`, 5000, 'サンプルが入る');
  await sleep(300);
}
const stageAlpha = () => ev(`(() => { const c = ${D}.stage.canvas; if (!c || !c.width || !c.height) return 0; const t = document.createElement('canvas'); t.width = c.width; t.height = c.height; const g = t.getContext('2d'); g.drawImage(c, 0, 0); const d = g.getImageData(0, 0, t.width, t.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; })()`);
const mkPng = (w, h, rects, name) => ev(`(async () => { const c = new OffscreenCanvas(${w}, ${h}); const g = c.getContext('2d'); g.fillStyle = '#e03030'; for (const r of ${JSON.stringify(rects)}) g.fillRect(...r); const b = await c.convertToBlob({ type: 'image/png' }); window.__f = new File([b], ${JSON.stringify(name)}, { type: 'image/png' }); return true; })()`);
const posted = (type) => ev(`window.__posted.filter((m) => m.type === ${JSON.stringify(type)})`);
/** worker が仮か（仮は何でも「準備中」と返す）。 */
const workerIsStub = () => ev(`${D}.request({ type: 'unpack', bytes: new Uint8Array(4) }).promise.then(() => false, (e) => /準備中/.test(e.message))`);

// ================================================================================================
async function main() {
  await connect();

  // ---- 1 ----
  await step('1', '画像なしで Alt+0 → 10 が開く・空の案内・②〜④ が選べない', async () => {
    await openRig();
    check('Alt+0 で 10 が開く・window.__am.rig.debug がある（?e2e=1）', (await ev(`document.getElementById('app').dataset.ws`)) === 'rig' && (await ev(`!!${D}.store && !!${D}.stage && typeof ${D}.actions.loadSample === 'function' && typeof ${D}.request === 'function'`)));
    check('いちばん上の行: 名前は「キャラクターなし」・押せない・元に戻す／やり直す／… が並ぶ', (await text('.rig-name')) === 'キャラクターなし' && (await ev(`document.querySelector('.rig-name').disabled`)) && (await exists('.rig-undo')) && (await exists('.rig-redo')) && (await exists('.rig-more')));
    check('元に戻す・やり直すは選べない', (await ev(`document.querySelector('.rig-undo').disabled && document.querySelector('.rig-redo').disabled`)));
    const secs = await ev(`[...document.querySelectorAll('#rig-panel .rig-sec')].map((d) => ({ n: d.dataset.step, name: d.querySelector('.rig-sec-name').textContent, num: d.querySelector('.rig-num').textContent, open: d.open, dis: d.querySelector('summary').getAttribute('aria-disabled'), tip: d.querySelector('summary').dataset.tip ?? null }))`);
    check('4 段: 番号 1〜4・名前（素体／パーツと骨／動きと着せ替え／書き出し）', secs.length === 4 && secs.map((s) => s.num).join() === '1,2,3,4' && secs.map((s) => s.name).join() === '素体,パーツと骨,動きと着せ替え,書き出し', JSON.stringify(secs));
    check('① だけ開いている・②〜④ は aria-disabled=true で data-tip「先に絵を入れます」', secs[0].open && !secs[1].open && !secs[2].open && !secs[3].open && secs[0].dis === 'false' && secs.slice(1).every((s) => s.dis === 'true' && s.tip === '先に絵を入れます'), JSON.stringify(secs));
    await click('#rig-panel .rig-sec[data-step="3"] > summary');
    await sleep(200);
    check('選べない見出しを押しても開かない（step は 1 のまま）', (await view()).step === 1 && (await ev(`!document.querySelector('#rig-panel .rig-sec[data-step="3"]').open`)));
    check('タブの印は出ていない', await ev(`document.querySelector('#tab-rig .ws-dot').hidden`));
    check('isBusy() は false', (await ev(`window.__am.rig.isBusy()`)) === false);
    await click('.rig-more');
    check('… を押すとメニュー: 保存・レイヤーで開く・絵だけ差し替える…・一括へ送る・閉じるは選べず、開く… は選べる', (await ev(`(() => { const m = document.querySelector('.rig-menu'); const b = [...m.querySelectorAll('button')]; return !m.hidden && b.map((x) => x.textContent + ':' + (x.disabled ? 'off' : 'on')).join(' '); })()`)) === '保存（.amchar）:off 開く…:on レイヤーで開く:off 絵だけ差し替える…:off 一括へ送る:off 閉じる:off');
    await pressEsc();
    await sleep(150);
    check('Esc でメニューが閉じる', await ev(`document.querySelector('.rig-menu').hidden`));
    check('ステージの空の案内（見出し・「サンプルで試す」・「PSD を開く…」）', await (async () => {
      const t = await ev(`document.getElementById('rig-stage').innerText`);
      return /絵に骨を入れて動かす/.test(t) && /サンプルで試す/.test(t) && /PSD を開く/.test(t);
    })().then((ok) => (opt.stubStage ? true : ok)));
    await shot('1-empty-1280');
  });

  // ---- 2 ----
  await step('2', '「サンプルで試す」を素体 3 種で → 絵・左上の文・タブの印', async () => {
    await openRig();
    const kinds = [['front-standard', 'front', 'idle', '正面の標準'], ['front-sd', 'front', 'idle', '正面の SD'], ['side-standard', 'side', 'side-idle', '横向き']];
    for (const [tpl, v, anim, label] of kinds) {
      await ev(`${D}.store.load(null); true`);
      await sleep(150);
      await loadSample(tpl);
      const info = await chr(`({ tpl: c.templateId, view: c.view, slots: Object.keys(c.slots).length, loose: c.loose.length, joints: Object.keys(c.joints).length, name: c.name })`);
      const tjoints = await ev(`Object.keys(${D}.store.template.joints).length`);
      check(`${label}: キャラクターができる（templateId・向き・スロット > 0・未割り当て 0・関節が素体と同数）`, info.tpl === tpl && info.view === v && info.slots > 0 && info.loose === 0 && info.joints === tjoints, JSON.stringify(info));
      const vw = await view();
      check(`${label}: animId = ${anim}・② ではなく ③ が開く（未割り当て無し）`, vw.animId === anim && vw.step === 3 && (await ev(`document.querySelector('#rig-panel .rig-sec[data-step="3"]').open && document.querySelectorAll('#rig-panel .rig-sec[open]').length === 1`)), JSON.stringify({ a: vw.animId, s: vw.step }));
      check(`${label}: 名前の欄にキャラクター名・タブに ●・② 〜 ④ が選べる`, (await text('.rig-name')) === info.name && (await ev(`!document.querySelector('#tab-rig .ws-dot').hidden`)) && (await ev(`[...document.querySelectorAll('#rig-panel .rig-sec > summary')].every((s) => s.getAttribute('aria-disabled') === 'false')`)));
      await sleep(500);
      const a = await stageAlpha();
      stageCheck(`${label}: canvas に絵がある（α > 0 の画素が 1,000 以上）`, a >= 1000, `${a} 画素`);
      const st = await ev(`document.getElementById('rig-stage').innerText`);
      stageCheck(`${label}: 左上の文に「パーツ N」と「スキン N」`, /パーツ \d+/.test(st) && /スキン \d+/.test(st), st.replace(/\s+/g, ' ').slice(0, 80));
      await shot(`2-sample-${tpl}`);
    }
    await ev(`${D}.store.load(null); true`);
    await sleep(200);
    check('キャラクターを外すと ② 〜 ④ は選べなくなり、① が開いてタブの印が消える', (await view()).step === 1 && (await ev(`document.querySelector('.rig-name').textContent === 'キャラクターなし' && document.querySelector('#tab-rig .ws-dot').hidden && [...document.querySelectorAll('#rig-panel .rig-sec > summary')].slice(1).every((s) => s.getAttribute('aria-disabled') === 'true')`)));
  });

  // ---- c 枠 ----
  await step('c', '枠: 名前・元に戻す／やり直す・メニュー・確かめ・段の開け閉め・進みの帯と中止', async () => {
    await openRig();
    await loadSample('front-standard');
    const name0 = await chr('c.name');
    // 段の開け閉め（一度に 1 つ）
    for (const n of [2, 4, 3, 1]) {
      await click(`#rig-panel .rig-sec[data-step="${n}"] > summary`);
      await sleep(120);
      check(`見出し ${n} を押す → step = ${n}・開いているのは 1 つだけ`, (await view()).step === n && (await ev(`[...document.querySelectorAll('#rig-panel .rig-sec[open]')].map((d) => d.dataset.step).join()`)) === String(n));
    }
    // 見出しの矢印: 閉 = -90°・開 = 回さない の 2 通りだけ（ボタンでも store.setView でも）
    const chevs = () => ev(`[...document.querySelectorAll('#rig-panel .rig-sec')].map((d) => { const t = getComputedStyle(d.querySelector('summary .chev')).transform; const m = t === 'none' ? null : t.match(/-?[\\d.e-]+/g).map(Number); return { open: d.open, t, ok: d.open ? t === 'none' : !!m && Math.abs(m[0]) < 1e-6 && Math.abs(m[1] + 1) < 1e-6 && Math.abs(m[2] - 1) < 1e-6 && Math.abs(m[3]) < 1e-6 }; })`);
    for (const how of ['ボタン', 'store.setView']) {
      for (const n of [1, 2, 3, 4, 2]) {
        if (how === 'ボタン') await click(`#rig-panel .rig-sec[data-step="${n}"] > summary`); else await ev(`${D}.store.setView({ step: ${n} }); true`);
        await sleep(60);
        const cs = await chevs();
        check(`矢印（${how}で ${n} を開いた直後）: 4 段とも 閉 = -90°・開 = 回さない の 2 通りのどちらか`, cs.every((x) => x.ok) && cs.filter((x) => x.open).length === 1, JSON.stringify(cs.map((x) => x.t)));
      }
    }
    await click(`#rig-panel .rig-sec[data-step="1"] > summary`);
    // 名前
    await click('.rig-name');
    await waitFor(`!!document.querySelector('.rig-name-in')`, 3000, '名前の入力欄');
    check('名前を押すと入力欄（40 字まで・今の名前が入っている・フォーカス）', (await ev(`(() => { const i = document.querySelector('.rig-name-in'); return i.maxLength === 40 && i.value === ${JSON.stringify(name0)} && document.activeElement === i; })()`)));
    await send('Input.insertText', { text: 'あ' });
    await pressEsc();
    await sleep(150);
    check('Esc で取りやめ（名前はそのまま・やり直しの履歴も増えない）', (await chr('c.name')) === name0 && (await ev(`!${D}.store.canUndo`)) && (await exists('.rig-name')) && !(await exists('.rig-name-in')));
    await click('.rig-name');
    await ev(`document.querySelector('.rig-name-in').select(); true`);
    await send('Input.insertText', { text: 'テストの子' });
    await pressEnter();
    await sleep(200);
    check('Enter で名前が変わる（store・欄・commit「名前を変える」）', (await chr('c.name')) === 'テストの子' && (await text('.rig-name')) === 'テストの子' && (await ev(`${D}.store.undoLabel`)) === '名前を変える');
    check('元に戻す: 選べる・data-tip「元に戻す: 名前を変える（Ctrl+Z）」・やり直すは選べない', (await ev(`(() => { const u = document.querySelector('.rig-undo'), r = document.querySelector('.rig-redo'); return !u.disabled && r.disabled && u.dataset.tip === '元に戻す: 名前を変える（Ctrl+Z）' && /Ctrl\\+Shift\\+Z/.test(r.dataset.tip); })()`)));
    await click('.rig-name');
    await send('Input.insertText', { text: 'x' });
    await pressUndo();
    await sleep(150);
    check('名前の入力中の Ctrl+Z は履歴を戻さない（入力欄が受ける）', (await chr('c.name')) === 'テストの子');
    await pressEsc();
    await sleep(150);
    await pressUndo();
    await sleep(150);
    check('Ctrl+Z で名前が戻る・やり直すが選べる', (await chr('c.name')) === name0 && (await ev(`!document.querySelector('.rig-redo').disabled && document.querySelector('.rig-undo').disabled`)));
    await pressRedo();
    await sleep(150);
    check('Ctrl+Shift+Z でやり直す', (await chr('c.name')) === 'テストの子');
    await pressUndo(); await sleep(100);
    await pressRedoY();
    await sleep(150);
    check('Ctrl+Y でもやり直す（二重に効かない）', (await chr('c.name')) === 'テストの子' && (await ev(`!${D}.store.canRedo`)));
    await click('.rig-undo');
    await sleep(100);
    check('元に戻すボタンで戻る', (await chr('c.name')) === name0);
    await click('.rig-redo');
    await sleep(100);
    // 他のワークスペースでは効かない
    await gotoWs('import');
    await pressUndo();
    await sleep(150);
    check('10 を離れている間は Ctrl+Z が効かない', (await chr('c.name')) === 'テストの子');
    await gotoWs('rig');
    // 確かめ（編集していれば）
    await ev(`${D}.actions.loadSample(); true`);
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '入れ替えの確かめ');
    check('編集していると入れ替える前に確かめる（保存していない変更が消える旨）', /保存していない変更は消えます/.test(await text('dialog.rig-confirm p')));
    await pressEsc();
    await sleep(250);
    check('やめる（Esc）と何も変わらない', (await chr('c.name')) === 'テストの子' && !(await exists('dialog.rig-confirm')));
    await ev(`${D}.actions.loadSample(); true`);
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '入れ替えの確かめ');
    await click('dialog.rig-confirm [data-v="yes"]');
    await waitFor(`${D}.store.character.name !== 'テストの子'`, 3000, '入れ替わる');
    check('入れ替えるを押すと新しいキャラクターになり、履歴は空', (await chr('c.name')) === name0 && (await ev(`!${D}.store.canUndo`)));
    await ev(`${D}.actions.loadSample(); true`);
    await sleep(500);
    check('編集していなければ確かめない', !(await exists('dialog.rig-confirm')));
    // メニュー: 閉じる
    await click('.rig-name'); await send('Input.insertText', { text: 'さよなら' }); await pressEnter(); await sleep(150);
    await click('.rig-more');
    check('… のメニュー: キャラクターが居れば全部選べる', (await ev(`[...document.querySelectorAll('.rig-menu button')].every((b) => !b.disabled)`)));
    await click('.rig-mi:last-child');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '閉じる確かめ');
    check('「閉じる」: 編集していれば「今のキャラクターを閉じますか。保存していない変更は消えます」', (await text('dialog.rig-confirm p')) === '今のキャラクターを閉じますか。保存していない変更は消えます');
    await click('dialog.rig-confirm [data-v="yes"]');
    await waitFor(`!${D}.store.character`, 3000, '閉じる');
    await sleep(200);
    check('閉じると キャラクターなし・① が開く・印が消える', (await text('.rig-name')) === 'キャラクターなし' && (await view()).step === 1 && (await ev(`document.querySelector('#tab-rig .ws-dot').hidden`)));
    // 進みの帯と中止（psd の依頼を worker へ渡さない）
    await ev(`window.__hold = true; window.__f = new File([new Uint8Array(16)], 'slow.psd'); ${D}.actions.openFile(window.__f); true`);
    await waitFor(`!document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-busy').hidden`, 3000, '進みの帯');
    check('処理中: その段の下に進みの帯と「中止」・isBusy() = true', (await ev(`(() => { const b = document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-busy'); return /PSD を読んでいます/.test(b.textContent) && !b.querySelector('button').hidden && b.querySelector('button').textContent === '中止' && window.__am.rig.isBusy(); })()`)));
    check('処理中: 下の帯（#jobs）に仕事の札が出る', (await ev(`document.getElementById('jobs').textContent`)).includes('PSD を読んでいます'));
    await ev(`${D}.actions.loadSample(); true`);
    await sleep(200);
    check('処理中にもう 1 つ頼むと「処理中です」（入れ替わらない）', !(await chr('1')) && /処理中です/.test(await toastText()));
    await shot('c-busy');
    await click('#rig-panel .rig-sec[data-step="1"] .rig-busy button');
    await sleep(300);
    // ④ の大きさの見積もりも、キャラが替わると自分の依頼を取り消す。ここで見るのは、開いている PSD の依頼への cancel だけ
    const held = (await posted('psd')).at(-1)?.id;
    const cancels = (await posted('cancel')).filter((m) => m.target === held);
    check('「中止」を押すと worker へ cancel が届く（target = 依頼の番号）', typeof held === 'number' && cancels.length === 1, `${held} ← ${JSON.stringify(cancels)}`);
    await waitFor(`!window.__am.rig.isBusy()`, 9000, '中止が済む（worker が応えなければ 5 秒で捨てる）');
    check('中止: toast「中止しました」・帯が消える・失敗の行は出ない', /中止しました/.test(await toastText()) && (await ev(`document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-busy').hidden && document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err').hidden`)) && (await ev(`document.getElementById('jobs').textContent`)).indexOf('PSD を読んでいます') < 0);
    await ev(`window.__hold = false; true`);
    // worker が仮でなければ、落ちた後でも次の依頼が通る（作り直し）
    if (!(await workerIsStub())) {
      const ok = await ev(`${D}.request({ type: 'unpack', bytes: new Uint8Array(4) }).promise.then(() => 'ok', (e) => e.code)`);
      check('中止のあと worker が作り直されて次の依頼が通る（壊れたファイルは bad_file）', ok === 'bad_file', ok);
    } else { skipped++; console.log('    SKIP  worker の作り直し（worker が仮）'); }
  });

  // ---- d 取り込みの失敗・PNG を足す ----
  await step('d', '取り込み: 知らないファイル・壊れた PSD／.amchar の 1 行・PNG を足す', async () => {
    await openRig();
    await ev(`${D}.actions.openFile(new File(['x'], 'a.txt')); true`);
    await sleep(250);
    check('知らない拡張子 → toast「PSD・.amchar・PNG を入れられます」', (await toastText()) === 'PSD・.amchar・PNG を入れられます');
    await ev(`${D}.actions.openFile(new File([new Uint8Array(64)], 'broken.psd')).then(() => true)`);
    await waitFor(`!document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err').hidden`, 8000, '失敗の行');
    const e1 = await text('#rig-panel .rig-sec[data-step="1"] .rig-err');
    workerCheck('壊れた PSD → 段の中に 1 行。次にする事も言う', e1 === 'この PSD は開けませんでした。描いたソフトで、PSD に書き出し直してください', e1);
    check('壊れた PSD → 失敗の行が出る（--warn の色）', !!e1 && (await ev(`getComputedStyle(document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err')).color`)) !== (await ev(`getComputedStyle(document.querySelector('.rig-name')).color`)));
    check('失敗しても何も入らない・busy は残らない', !(await chr('1')) && (await ev(`!window.__am.rig.isBusy()`)));
    await ev(`${D}.actions.openFile(new File([new Uint8Array(64)], 'broken.amchar')).then(() => true)`);
    await sleep(600);
    const e2 = await text('#rig-panel .rig-sec[data-step="1"] .rig-err');
    workerCheck('壊れた .amchar → 「この .amchar は開けませんでした」', e2 === 'この .amchar は開けませんでした', e2);
    await shot('d-error');
    await loadSample('front-standard');
    check('キャラクターが入ると失敗の行は消える', await ev(`document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err').hidden`));
    // PNG を足す
    const slot = await chr(`Object.keys(c.slots)[0]`);
    const before = await chr(`({ n: c.slots[${JSON.stringify(slot)}].variants.length, act: c.slots[${JSON.stringify(slot)}].active, w: c.width, h: c.height, cur: (() => { const s = c.slots[${JSON.stringify(slot)}]; const a = s.variants[s.active]; return { cx: a.x + a.image.width / 2, cy: a.y + a.image.height / 2 }; })() })`);
    await mkPng(40, 30, [[5, 5, 10, 10]], 'えがお.png');
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, window.__f).then(() => true)`);
    await sleep(300);
    const a1 = await chr(`(() => { const s = c.slots[${JSON.stringify(slot)}]; const v = s.variants[s.variants.length - 1]; return { n: s.variants.length, act: s.active, name: v.name, w: v.image.width, h: v.image.height, x: v.x, y: v.y }; })()`);
    check('違う大きさの PNG: 余白を切って（10×10）バリエーションが 1 つ増え・足した絵が選ばれ・名前はファイル名', a1.n === before.n + 1 && a1.act === a1.n - 1 && a1.w === 10 && a1.h === 10 && a1.name === 'えがお', JSON.stringify(a1));
    check('違う大きさの PNG: 今の絵の中心に合わせる（±1 px）', Math.abs(a1.x + 5 - before.cur.cx) <= 1 && Math.abs(a1.y + 5 - before.cur.cy) <= 1, `${a1.x + 5},${a1.y + 5} vs ${before.cur.cx},${before.cur.cy}`);
    check('1 手として積まれる（「絵を足す」）', (await ev(`${D}.store.undoLabel`)) === '絵を足す');
    await ev(`${D}.store.undo(); true`);
    check('元に戻すと元の数・元の選び', (await chr(`c.slots[${JSON.stringify(slot)}].variants.length`)) === before.n && (await chr(`c.slots[${JSON.stringify(slot)}].active`)) === before.act);
    // 続けて 2 枚落とす: 1 枚目を読んでいる間の 2 枚目が、1 枚目を消さない
    await ev(`Promise.all([1, 2].map((i) => ${D}.actions.addImageVariant(${JSON.stringify(slot)}, new File([window.__f], '続けて' + i + '.png')))).then(() => true)`);
    await sleep(300);
    const two = await chr(`c.slots[${JSON.stringify(slot)}].variants.map((v) => v.name)`);
    check('PNG を続けて 2 枚足すと、両方残る', two.length === before.n + 2 && two.includes('続けて1') && two.includes('続けて2'), JSON.stringify(two));
    await ev(`${D}.store.undo(); ${D}.store.undo(); true`);
    await mkPng(before.w, before.h, [[100, 120, 20, 16]], 'same.png');
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, window.__f).then(() => true)`);
    await sleep(300);
    const a2 = await chr(`(() => { const s = c.slots[${JSON.stringify(slot)}]; const v = s.variants[s.variants.length - 1]; return { x: v.x, y: v.y, w: v.image.width, h: v.image.height }; })()`);
    check('キャンバスと同じ大きさの PNG: その位置のまま（100,120・20×16）', a2.x === 100 && a2.y === 120 && a2.w === 20 && a2.h === 16, JSON.stringify(a2));
    await mkPng(20, 20, [], 'empty.png');
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, window.__f).then(() => true)`);
    await sleep(300);
    check('全部透明の PNG: 足さず、段に「絵のある部分がありません」', (await text('#rig-panel .rig-sec[data-step="1"] .rig-err')) === '絵のある部分がありません' || (await ev(`!document.querySelector('#rig-panel .rig-sec[open] .rig-err').hidden`)));
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, new File([new Uint8Array(30)], 'bad.png')).then(() => true)`);
    await sleep(300);
    check('PNG でない中身: 足さず失敗の行', (await chr(`c.slots[${JSON.stringify(slot)}].variants.length`)) === before.n + 1);
    // 大きさの上限: 長辺 4096 超は足さない・64 MB 超のファイルは読む前に断る・4096 角の復号にかかる時間を測る
    await mkPng(5000, 10, [[0, 0, 5000, 10]], 'wide.png');
    const nBefore = await chr(`c.slots[${JSON.stringify(slot)}].variants.length`);
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, window.__f).then(() => true)`);
    await sleep(500);
    check('長辺 5000 の PNG: 足さず「大きすぎます（長辺 4096px まで）」', (await chr(`c.slots[${JSON.stringify(slot)}].variants.length`)) === nBefore && (await ev(`[...document.querySelectorAll('#rig-panel .rig-err')].filter((e) => !e.hidden).map((e) => e.textContent).join()`)) === '大きすぎます（長辺 4096px まで）');
    await ev(`${D}.actions.addImageVariant(${JSON.stringify(slot)}, new File([new Uint8Array(64 * 1024 * 1024 + 1)], 'huge.png')).then(() => true)`);
    await sleep(300);
    check('64 MB を超える PNG: 読まずに断る（足さない・失敗の行が出る）', (await chr(`c.slots[${JSON.stringify(slot)}].variants.length`)) === nBefore && (await ev(`[...document.querySelectorAll('#rig-panel .rig-err')].some((e) => !e.hidden && /大きすぎます/.test(e.textContent))`)));
    const t4096 = await ev(`(async () => { const c = new OffscreenCanvas(4096, 4096); const g = c.getContext('2d'); g.fillStyle = '#3070d0'; g.fillRect(0, 0, 4096, 4096); g.fillStyle = '#d03030'; for (let i = 0; i < 64; i++) g.fillRect(i * 64, (i * 37) % 4000, 40, 90); const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()); const t0 = performance.now(); let err = null, w = 0; try { const r = await ${D}.png.decode(b); w = r.width; } catch (e) { err = e.code ?? String(e); } return { ms: Math.round(performance.now() - t0), bytes: b.length, w, err }; })()`);
    console.log('      4096×4096 の PNG の復号（画面側・main thread）: ' + JSON.stringify(t4096));
    check('4096×4096 の PNG が復号できる（または too_large で断る）', t4096.w === 4096 || t4096.err === 'too_large', JSON.stringify(t4096));
    await ev(`${D}.store.load(null); true`);
    await ev(`${D}.actions.addImageVariant('eyeL', window.__f).then(() => true)`);
    await sleep(200);
    check('キャラクターが居ないとき PNG を足そうとすると「先に絵を入れます」', /先に絵を入れます/.test(await toastText()));
  });

  // ---- 8 ----
  await step('8', '分けたパーツから「アニメで動かす」→ キャラクターができる', async () => {
    await open({});
    await altKey('Digit0');
    await waitFor(`!!window.__am.rig`, 10000, '10 の読み込み');
    await ev(`${D}.actions.importFromParts().then(() => true)`);
    check('08 にパーツが無いとき: toast「「パーツ」で分けた物がありません」・キャラクターは入らない', /「パーツ」で分けた物がありません/.test(await toastText()) && !(await chr('1')));
    await gotoWs('import');
    await setFile('#file-input', opt.bear);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '読み込み');
    await sleep(400);
    await gotoWs('parts');
    const P = '#parts-panel';
    await waitFor(`!!document.querySelector('${P} .pt-body') && !document.querySelector('${P} .pt-body').hidden`, 8000, 'パーツの欄');
    await sleep(1500); // 色の面の下ごしらえを待つ
    await click(`${P} [data-tool="region"]`);
    const img2c = (x, y) => ev(`(() => { const p = window.__am.viewer.imageToClient(${x}, ${y}); return { x: p.x, y: p.y }; })()`);
    const clickImg = async (x, y) => {
      const c = await img2c(x, y);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'left', clickCount: 1, buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y, button: 'left', clickCount: 1, buttons: 0 });
    };
    const chip = (n) => ev(`(() => { const b = [...document.querySelectorAll('${P} .pt-kind')].find((x) => x.textContent === ${JSON.stringify(n)}); if (!b) throw new Error('札が無い: ${n}'); b.click(); return true; })()`);
    const shareNow = () => ev(`(() => { const r = document.querySelector('${P} .pt-row[aria-selected="true"] .pt-share'); return r ? r.textContent : ''; })()`);
    const dragImg = async (pts) => {
      const c0 = await img2c(...pts[0]);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c0.x, y: c0.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c0.x, y: c0.y, button: 'left', clickCount: 1, buttons: 1 });
      for (const [x, y] of pts.slice(1)) { const c = await img2c(x, y); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y, buttons: 1 }); await sleep(8); }
      const cl = await img2c(...pts[pts.length - 1]);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cl.x, y: cl.y, button: 'left', clickCount: 1, buttons: 0 });
    };
    for (const [kind, shape] of [['頭', [450, 450]], ['目', [[300, 300], [400, 300], [400, 380], [300, 380], [300, 305]]], ['口', [[300, 500], [500, 500], [500, 650], [300, 650], [300, 505]]]]) {
      await chip(kind); await sleep(250);
      if (kind === '頭') await clickImg(...shape); else { await click(`${P} [data-tool="lasso"]`); await sleep(150); await dragImg(shape); }
      await waitFor(`(() => { const r = document.querySelector('${P} .pt-row[aria-selected="true"] .pt-share'); return r && r.textContent !== '—'; })()`, 10000, `${kind} が入る`);
      await sleep(300);
    }
    const nRows = await ev(`document.querySelectorAll('${P} .pt-row').length`);
    const rowInfo = await ev(`[...document.querySelectorAll('${P} .pt-row')].map((r) => (r.querySelector('.pt-name')?.textContent ?? '?') + ' ' + r.querySelector('.pt-share').textContent).join(' / ')`);
    check('08 にパーツが 3 つ（頭・目・口）', nRows === 3, rowInfo);
    await ev(`window.__posted.length = 0; true`);
    await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, '10 へ移る');
    await waitFor(`!!${D}.store.character`, 30000, 'キャラクターができる').catch(() => {});
    const built = await posted('build');
    check('worker への build: 取り込みの設定は既定（ひじ・ひざ ON・隠れた所を埋める ON・関節 auto）・素体は今の素体', built.length === 1 && built[0].options?.splitLimbs === true && built[0].options?.fillHidden === true && built[0].options?.joints === 'auto' && built[0].template === 'front-standard', JSON.stringify(built));
    const r = await chr(`({ name: c.name, variants: Object.values(c.slots).reduce((n, s) => n + s.variants.length, 0), loose: c.loose.length })`);
    workerCheck('キャラクターができる: 割り当て + 未割り当て = 3・名前 = bear', !!r && r.variants + r.loose === 3 && r.name === 'bear', JSON.stringify(r));
    const vw = await view();
    workerCheck('取り込んだ直後: animId = 待機・未割り当てがあれば ②、無ければ ③', !!r && vw.animId === 'idle' && vw.step === (r.loose > 0 ? 2 : 3), JSON.stringify({ a: vw.animId, s: vw.step, loose: r?.loose }));
    check('取り込みが終わったら帯は残らない', (await ev(`!window.__am.rig.isBusy()`)));
    await shot('8-from-parts');
    // 08 のパーツは 10 から戻っても残る
    await gotoWs('parts');
    check('10 から 08 へ戻ってもパーツは 3 つ', (await ev(`document.querySelectorAll('${P} .pt-row').length`)) === 3);
  });

  // ---- 9 ----
  await step('9', '保存（.amchar）→ 閉じる → 開く → スロット・関節・スキンが同じ', async () => {
    await openRig();
    await loadSample('front-standard');
    await click('.rig-name'); await send('Input.insertText', { text: 'ほげ' }); await pressEnter(); await sleep(200);
    const before = await chr(`JSON.stringify({ name: c.name, tpl: c.templateId, slots: Object.fromEntries(Object.entries(c.slots).map(([k, s]) => [k, [s.variants.length, s.active]])), joints: c.joints, skins: c.skins.length, loose: c.loose.length })`);
    const sk = JSON.parse(before);
    check('下ごしらえ: スロット > 0・スキン ≥ 1', Object.keys(sk.slots).length > 0 && sk.skins >= 1, `slots ${Object.keys(sk.slots).length} / skins ${sk.skins}`);
    await ev(`window.__dl = null; true`);
    await click('.rig-more');
    await click('.rig-mi:first-child');
    let name = null, bytes = null;
    try {
      await waitFor(`window.__dl !== null`, 30000, '.amchar のダウンロード');
      const d = await ev(`window.__dl`);
      name = d.name; bytes = Buffer.from(d.b64, 'base64');
    } catch (e) { check('保存: .amchar がダウンロードされる', false, e.message); }
    if (name) {
      check('保存: ファイル名「ほげ.amchar」・ZIP（PK）で始まる・空でない', name === 'ほげ.amchar' && bytes.length > 100 && bytes[0] === 0x50 && bytes[1] === 0x4b, `${name} ${bytes.length} B`);
      check('保存した直後は「編集していない」: 下の帯に仕事が残らない・toast「ほげ.amchar を保存しました」', !(await ev(`window.__am.rig.isBusy()`)) && /ほげ\.amchar を保存しました/.test(await toastText()));
      const p = join(opt.out, 'saved.amchar');
      writeFileSync(p, bytes);
      await click('.rig-more');
      await click('.rig-mi:last-child');
      await sleep(500);
      check('保存した後に閉じるときは確かめない', !(await exists('dialog.rig-confirm')) && !(await chr('1')));
      chooserFile = p;
      await send('Page.setInterceptFileChooserDialog', { enabled: true });
      await click('.rig-more');
      await click('.rig-mi:nth-child(2)');
      await waitFor(`!!${D}.store.character`, 30000, '開く');
      await sleep(400);
      const after = await chr(`JSON.stringify({ name: c.name, tpl: c.templateId, slots: Object.fromEntries(Object.entries(c.slots).map(([k, s]) => [k, [s.variants.length, s.active]])), joints: c.joints, skins: c.skins.length, loose: c.loose.length })`);
      check('開き直した: 名前・素体・スロットごとのバリエーション数と選び・関節・スキン数・未割り当てが同じ', after === before, after === before ? '' : `前 ${before.slice(0, 120)} / 後 ${String(after).slice(0, 120)}`);
      const vw = await view();
      check('開いた直後: animId = 待機・③ が開く', vw.animId === 'idle' && vw.step === 3);
      await shot('9-reopened');
    }
  });

  // ---- 11 ----
  await step('11', '5 つの幅 × ライト／ダーク: 欄の横スクロール・ページの横スクロール・上の行・見出し・下の帯', async () => {
    // 下の帯（#jobs）は画像を開いているときだけ出る（09 と同じ）ので、画像を開いてから 10 へ
    await open({});
    await setFile('#file-input', opt.bear);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '読み込み');
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am.rig`, 10000, '10 が開く');
    await sleep(300);
    await loadSample('front-standard');
    // 進みの帯・失敗の行も見切れないか（psd の依頼を止めて帯を出しっぱなしにする）
    await ev(`window.__hold = true; ${D}.actions.openFile(new File([new Uint8Array(16)], 'slow.psd')); true`);
    await waitFor(`window.__am.rig.isBusy()`, 3000, '処理中');
    // 見出しの右の状態の文（ふだんは段が入れる。長い文でも切れないか）
    await ev(`document.querySelector('#rig-panel .rig-sec[data-step="3"] .rig-sec-status').textContent = '歩き・スキン 2・とても長い状態の文を入れても省略される'; true`);
    for (const dark of [false, true]) {
      for (const w of [1440, 1280, 1000, 760, 375]) {
        await setSize(w, 800, dark);
        await sleep(350);
        const m = await ev(`(() => {
          const q = (s) => document.querySelector(s), r = (e) => e.getBoundingClientRect();
          const insp = q('.inspector-scroll'), top = q('.rig-top'), nm = q('.rig-name'), act = q('.rig-top-actions');
          const sums = [...document.querySelectorAll('#rig-panel .rig-sum')];
          const sb = q('.statusbar');
          const busy = q('#rig-panel .rig-busy:not([hidden])');
          const pr = r(q('#rig-panel'));
          const inside = [...document.querySelectorAll('#rig-panel .rig-top *:not(.rig-name), #rig-panel .rig-sum *, #rig-panel .rig-busy *')].filter((e) => e.getClientRects().length).filter((e) => r(e).right > pr.right + 1 || r(e).left < pr.left - 1).map((e) => e.className || e.tagName);
          return { inspSw: insp.scrollWidth - insp.clientWidth, pageSw: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            topOk: r(nm).right <= r(act).left + 1 && r(act).right <= r(top).right + 1 && r(top).height < 60,
            sumH: sums.map((s) => Math.round(r(s).height)), numOk: sums.every((s) => r(s.querySelector('.rig-num')).width === 22),
            nameCut: sums.filter((s) => { const n = s.querySelector('.rig-sec-name'); return n.scrollWidth > n.clientWidth + 1 || r(n).height > 24; }).length,
            statusH: Math.round(r(sb).height), busyH: busy ? Math.round(r(busy).height) : 0, busyOk: busy ? r(busy).right <= pr.right + 1 && busy.querySelector('button') && r(busy.querySelector('button')).right <= pr.right + 1 : false, inside };
        })()`);
        const label = `${w}px ${dark ? 'ダーク' : 'ライト'}`;
        const hs = await hshift();
        check(`${label}: 欄の横スクロールなし・ページの横スクロールなし・横ずれなし`, m.inspSw <= 0 && m.pageSw <= 0 && hs.length === 0, `欄 ${m.inspSw}・ページ ${m.pageSw}・${JSON.stringify(hs)}`);
        check(`${label}: 上の行は名前・ボタンが重ならず 1 行（高さ < 60）`, m.topOk);
        check(`${label}: 4 段の見出しは 1 行（高さ ≤ 56）・番号の丸は 22 px・名前が切れない`, m.sumH.every((h) => h <= 56) && m.numOk && m.nameCut === 0, JSON.stringify(m.sumH));
        check(`${label}: 進みの帯が欄の中に収まる（高さ ${m.busyH}）`, m.busyOk && m.inside.length === 0, JSON.stringify(m.inside.slice(0, 3)));
        check(`${label}: 下の帯が 1 行（高さ ${m.statusH} ≤ 44）`, m.statusH <= 44);
        if ((w === 1440 || w === 1000 || w === 375) && !(dark && w === 1000)) await shot(`11-${w}-${dark ? 'dark' : 'light'}`);
      }
    }
    await setSize(1280, 800, false);
    await ev(`window.__hold = false; document.querySelector('#rig-panel .rig-busy:not([hidden]) button').click(); true`).catch(() => {});
    await waitFor(`!window.__am.rig.isBusy()`, 9000, '中止が済む');
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/beforeunload/.test(e) && !/127\.0\.0\.1:51(8|9)\d\d/.test(e) && !/Failed to load resource.*ERR_CONNECTION_REFUSED/.test(e));
  console.log(`[12] コンソールのエラー: ${errs.length} 件（わざと止めた AI サーバへの通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  checks++;
  if (errs.length) failed++;
  console.log(`検査 ${checks} 件${skipped ? `（SKIP ${skipped} 件）` : ''}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-rig 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
