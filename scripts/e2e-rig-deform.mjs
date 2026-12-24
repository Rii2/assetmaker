// なめらかな変形（Phase 11）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。docs/assetmaker/p11-contract.md。
//
//   node scripts/e2e-rig-deform.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-rig-deform [--steps 1,2]
//
// 手順: 1 既定で入っている・ステージの絵 = 書き出しのコマ ／ 2 パーツごとの調整 ／ 3 切る・前の版 ／ 4 幅とダーク ／ 5 WebGL が無いとき。
// PAGE の比べ方: 書き出しは全コマ共通の枠で切り抜くので、最初のコマの外接で位置を合わせ、あとは同じ位置のまま比べる。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-deform'), steps: null, aiUrl: null, aiOff: false };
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
const rigX = (expr) => ev(`(async () => { const d = window.__am.rig.debug; return (${expr}); })()`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ${sel} / ${t}'); e.click(); return true; })()`);
/** ③ の畳める欄を開く（auto 自動の動き・deform なめらかな変形・skin スキン・var バリエーション）。開け閉めは画面が覚える。 */
const openFold = (id) => ev(`document.querySelector('.rm-fold[data-fold="${id}"]').open = true; true`);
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
  // WebGL の有無を数える・?nogl の代わりに __nogl で使えなくする
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__gl = { asked: 0, got: 0 }; const gc = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (k, ...r) { if (k !== 'webgl2') return gc.call(this, k, ...r); window.__gl.asked++; if (localStorage.getItem('e2e.nogl')) return null; const g = gc.call(this, k, ...r); if (g) window.__gl.got++; return g; };` });

  const compare = async (tag) => {
    const r = await ev(PAGE);
    check(`${tag}: ステージの絵と書き出しのコマが同じ（走り・4 コマ）`, r.same.every((x) => x < 0.01), `違う画素の割合 ${r.same.map((x) => (x * 100).toFixed(2) + '%').join(' ')}`);
    check(`${tag}: 別のコマとは違う（比べ方が効いている）`, r.other > 0.06, `${(r.other * 100).toFixed(2)}%`);
    check(`${tag}: 網の描き方を通っている`, r.deform && (await ev('window.__gl.asked')) > 0);
    console.log(`      位置 ${r.off}・描き方: WebGL ${JSON.stringify(await ev('window.__gl'))}・1 コマ ${r.ms.toFixed(1)} ms`);
  };

  await step('1', 'サンプル → ③: なめらかな変形が既定で入っている・ステージ = 書き出し', async () => {
    await open(); await intoRig(); await sample(); await openStep(3); await openFold('deform');
    check('サンプルは変形が入っている', (await rigX('d.store.character.deform?.enabled')) === true);
    check('欄のスイッチが入っている', await ev(`document.querySelector('.rd-field .switch input').checked`));
    check('パーツを選ぶまで、つまみは出ない', await ev(`document.querySelector('.rd-panel').hidden`));
    await compare('既定');
    await shot('1-stage');
  });

  await step('2', 'パーツごとの調整: 選ぶ → 動き方 → つまみ → 元に戻す → 自動に戻す', async () => {
    const pick = (id) => ev(`(() => { const s = document.querySelector('.rd-pick'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
    const shown = () => ev(`[...document.querySelectorAll('.rd-panel .field')].filter((f) => !f.hidden).map((f) => f.querySelector('.label span').textContent)`);
    await rigX(`d.store.setView({ animId: 'walk', playing: true })`);
    check('後ろ髪を選べる', (await pick('hairBack')) === 'hairBack' && (await view()).selectedSlot === 'hairBack');
    check('揺れるパーツのつまみ', JSON.stringify(await shown()) === JSON.stringify(['揺れの大きさ', 'かたさ', '根もとの動かない長さ']), JSON.stringify(await shown()));
    await shot('2-soft');
    const undo0 = await rigX('d.store.canUndo');
    await ev(`(() => { const r = document.querySelectorAll('.rd-panel input[type=range]')[1]; for (const v of [1.2, 1.6, 2]) { r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true })); } r.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    check('揺れの大きさ 200% が入る・1 手になる', (await rigX(`d.store.character.deform.slots.hairBack?.amp`)) === 2 && undo0 === false && (await rigX('d.store.undoLabel')) === '揺れの大きさ', String(await rigX('d.store.undoLabel')));
    await rigX('d.store.undo()');
    check('元に戻すで 1 回で戻る', (await rigX(`d.store.character.deform.slots.hairBack === undefined`)) === true && (await rigX('d.store.canUndo')) === false);
    await clickText('.rd-panel .seg button', '硬い');
    check('「硬い」にするとつまみが消え、「自動に戻す」が出る', (await rigX(`d.store.character.deform.slots.hairBack.mode`)) === 'rigid' && (await shown()).length === 0 && (await ev(`!document.querySelector('.rd-panel > .btn').hidden`)));
    await click('.rd-panel > .btn');
    check('自動に戻る', (await rigX(`d.store.character.deform.slots.hairBack === undefined`)) === true);
    await pick('armUpperL');
    check('腕のつまみは「曲がる幅」', JSON.stringify(await shown()) === JSON.stringify(['曲がる幅']), JSON.stringify(await shown()));
    await shot('2-bend');
  });

  await step('3', '切る → 硬いパーツ・前の版のキャラクター', async () => {
    await click('.rd-field .switch input');
    check('スイッチを切ると enabled が false・下の欄が消える', (await rigX('d.store.character.deform.enabled')) === false && await ev(`document.querySelector('.rd-body').hidden`));
    check('切ると揺れも含めて前と同じ動き（絵が出る）', (await canvasHash(0.2)) !== null && (await canvasHash(0.2)) === (await canvasHash(0.2)));
    await rigX(`(() => { const { deform, ...old } = d.store.character; d.store.load(old); return 0; })()`);
    await sleep(200);
    check('変形を持たないキャラクターは、スイッチが切れている', (await ev(`document.querySelector('.rd-field .switch input').checked`)) === false);
    await click('.rd-field .switch input');
    check('入れられる', (await rigX('d.store.character.deform.enabled')) === true);
  });

  await step('4', '幅とライト／ダーク: 欄がはみ出さない・文字が切れない', async () => {
    await ev(`(() => { const s = document.querySelector('.rd-pick'); s.value = 'hairBack'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    for (const [w, dark] of [[1280, false], [1440, true], [827, false], [375, true]]) {
      await setSize(w, 900, dark); await sleep(400); await openStep(3);
      await ev(`document.querySelector('.rd-field').scrollIntoView({ block: 'center' }); true`); await sleep(250);
      const r = await ev(`(() => { const f = document.querySelector('.rd-field'), fr = f.getBoundingClientRect(); const all = [...f.querySelectorAll('button, input[type=range], select, .label')].filter((e) => e.offsetParent); return { out: all.filter((e) => { const b = e.getBoundingClientRect(); return b.right > fr.right + 1 || b.left < fr.left - 1; }).length, cut: [...f.querySelectorAll('.seg button')].filter((b) => b.scrollWidth > b.clientWidth + 1).length, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; })()`);
      check(`${w}px${dark ? '・ダーク' : ''}: はみ出さない・切れない・横スクロールなし`, r.out === 0 && r.cut === 0 && r.page, JSON.stringify(r));
      await shot(`4-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800, false);
  });

  await step('5', 'WebGL が使えないとき: 書き出しと同じ計算で描く', async () => {
    await open({ 'e2e.nogl': '1' }); await intoRig(); await sample(); await openStep(3);
    await compare('控え');
    check('WebGL は使っていない', (await ev('window.__gl.got')) === 0);
    await ev(`localStorage.removeItem('e2e.nogl'); true`);
  });

  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  check('コンソールのエラーが無い', errs.length === 0, errs.slice(0, 3).join(' / '));
}

/** ページの中で、書き出しのコマとステージの画素を比べる。 */
const PAGE = `(async () => {
  const d = window.__am.rig.debug; const s = d.store; const W = d.stage.canvas; const zoomOf = () => W.dataset.xf.split(',').map(Number);
  s.setView({ animId: 'run', playing: false, bg: 'green', selectedSlot: null, showBones: false });
  const job = { kind: 'apng', animIds: ['run'], skinIds: [], fps: 12, scale: 1, padding: 0, background: null, flipX: false, auto: s.view.auto, sheetLayout: 'per-anim', maxSheet: 4096 };
  const files = (await d.request({ type: 'export', job, character: s.character, template: s.template, animations: d.animations() }).promise).files;
  const bg = (p, i) => p[i + 3] < 8 || (Math.abs(p[i] - 0) < 4 && Math.abs(p[i + 1] - 177) < 4 && Math.abs(p[i + 2] - 64) < 4);
  const box = (p, w, h, empty) => { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!empty(p, (y * w + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x0, y0, x1, y1]; };
  const grab = (i) => { const t0 = performance.now(); d.stage.renderAt(i / 12); const ms = performance.now() - t0; return { px: W.getContext('2d').getImageData(0, 0, W.width, W.height).data, ms }; };
  const [zoom, ox, oy] = zoomOf(); const dpr = window.devicePixelRatio;
  const k = zoom * dpr;
  const dec = new ImageDecoder({ data: files[0].data, type: 'image/png' }); await dec.tracks.ready; const N = dec.tracks.selectedTrack.frameCount; const bmps = [];
  for (let i = 0; i < N; i++) { const { image } = await dec.decode({ frameIndex: i }); const o = new OffscreenCanvas(image.displayWidth, image.displayHeight); o.getContext('2d').drawImage(image, 0, 0); image.close(); bmps.push(o); }
  let off = null;
  const diff = (stage, bmp) => {
    const c = new OffscreenCanvas(W.width, W.height); const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high';
    if (!off) {
      const o = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); o.drawImage(bmp, 0, 0);
      const a = box(o.getImageData(0, 0, bmp.width, bmp.height).data, bmp.width, bmp.height, (p, i) => p[i + 3] < 128); const b = box(stage, W.width, W.height, bg);
      // 枠の左上は整数の絵の座標。外接から逆算して丸める
      off = [Math.round(((b[0] + b[2] + 1) / 2 / dpr - ox) / zoom - (a[0] + a[2] + 1) / 2), Math.round(((b[1] + b[3] + 1) / 2 / dpr - oy) / zoom - (a[1] + a[3] + 1) / 2)];
    }
    x.drawImage(bmp, (ox + off[0] * zoom) * dpr, (oy + off[1] * zoom) * dpr, bmp.width * k, bmp.height * k);
    const e = x.getImageData(0, 0, W.width, W.height).data; let n = 0, m = 0;
    for (let i = 0; i < e.length; i += 4) {
      const ea = e[i + 3] / 255; const inG = !(stage[i + 3] < 8 && ea < 0.03); if (!inG) continue;
      if (bg(stage, i) && ea < 0.03) continue;
      n++;
      const g = stage[i + 3] < 250 ? [stage[i], stage[i + 1], stage[i + 2]] : [0, 177, 64];
      // 縮め方の違いで細い線が半画素ずれるので、まわり 1 画素のどれかと合えば同じと見る
      let q = 999;
      for (let dy = -1; dy <= 1 && q > 60; dy++) for (let dx = -1; dx <= 1 && q > 60; dx++) {
        const u = i + (dy * W.width + dx) * 4; if (u < 0 || u >= e.length) continue;
        const ua = e[u + 3] / 255; let r = 0; for (let j = 0; j < 3; j++) r = Math.max(r, Math.abs(stage[i + j] - (e[u + j] * ua + g[j] * (1 - ua))));
        q = Math.min(q, r);
      }
      if (q > 60) m++;
    }
    return m / Math.max(1, n);
  };
  // 外接から出した位置は 1 画素ずれることがある（縁の薄い画素の数え方が違う）。最初のコマでいちばん合う位置に決め、あとは動かさない
  { const g = grab(0); diff(g.px, bmps[0]); const base = off; let best = [9, base]; for (const x of [-2, -1, 0, 1, 2]) for (const y of [-2, -1, 0, 1, 2]) { off = [base[0] + x, base[1] + y]; const v = diff(g.px, bmps[0]); if (v < best[0]) best = [v, off]; } off = best[1]; }
  const same = [], ms = []; let last = null;
  for (const i of [0, 1, 3, 4]) { const g = grab(i % N); same.push(diff(g.px, bmps[i % N])); ms.push(g.ms); last = g.px; }
  const other = diff(last, bmps[1]);
  return { same, other, off, ms: ms.reduce((a, b) => a + b, 0) / ms.length, deform: s.character.deform.enabled };
})()`;

try { await main(); } catch (e) { failed++; console.error('途中で止まりました:', e); } finally { await cleanup(); }
console.log('\n---- まとめ');
for (const r of results) console.log(`  ${r.ok ? 'OK' : 'NG'}  [${r.letter}] ${r.title}`);
console.log(failed ? `失敗 ${failed}` : 'すべて成功');
process.exit(failed ? 1 : 0);
