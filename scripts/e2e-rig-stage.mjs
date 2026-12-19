// 10 アニメの中央（ステージ）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。p9-ui-spec.md §9 の手順 3・4 と、拡大・下の帯・下地・空のとき・ドロップ・renderAt・rAF の停止・5 つの幅 × ライト／ダーク・コンソールのエラー。
//
//   node scripts/e2e-rig-stage.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e-rig-stage [--steps a,b,c]
//
// 手順: a 空のとき・サンプル・絵が出る・ドロップ / b 再生（時刻・停止・Space・renderAt が同じ画素） / c ② 骨と関節（ドラッグ・Ctrl+Z・Shift・矢印・外へ出さない・スロット選び）
//       d 拡大と移動（ホイール・ダブルクリック・10% 800%・にじませない・Space+ドラッグ・中ボタン） / e 下の帯と下地 / f 10 を離れると rAF が止まる / g 5 つの幅 × ライト／ダーク
// URL には ?e2e=1 を自動で足す（window.__am.rig.debug を使う）。AI サーバには繋がない。
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5195/', out: join(tmpdir(), 'e2e-rig-stage'), steps: null, aiUrl: null, aiOff: false };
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
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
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
  await ev(`${keepLs ? '' : 'localStorage.clear();'} ${Object.entries({ 'assetmaker.aiUrl': AI_URL, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
async function gotoWs(name) { await click(`#ws-tabs [role="tab"][data-ws="${name}"]`); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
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
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
const SHIFT = 8;
const CTRL = 2;
const keyTap = async (key, code, vk, mods = 0, t) => {
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
};
const keyDown = (key, code, vk, mods = 0) => send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
const keyUp = (key, code, vk, mods = 0) => send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
const tapSpace = () => keyTap(' ', 'Space', 32, 0, ' ');
const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...o });
async function drag(x0, y0, x1, y1, { mods = 0, button = 'left' } = {}) {
  const bs = button === 'left' ? 1 : 4;
  await mouse('mouseMoved', x0, y0, { modifiers: mods });
  await mouse('mousePressed', x0, y0, { button, clickCount: 1, buttons: bs, modifiers: mods });
  const n = 6;
  for (let i = 1; i <= n; i++) await mouse('mouseMoved', x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, { button, buttons: bs, modifiers: mods });
  await mouse('mouseReleased', x1, y1, { button, clickCount: 1, modifiers: mods });
}
const D = 'window.__am.rig.debug';
const CV = `document.querySelector('#rig-stage canvas')`;
const rect = () => ev(`(() => { const r = ${CV}.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()`);
const xfNow = () => ev(`(() => { const [zoom, ox, oy] = ${CV}.dataset.xf.split(',').map(Number); return { zoom, ox, oy }; })()`);
/** 絵の座標 → ビューポートの座標 */
async function toClient(wx, wy) { const r = await rect(); const x = await xfNow(); return { x: r.l + wx * x.zoom + x.ox, y: r.t + wy * x.zoom + x.oy }; }
const joint = (id) => ev(`(() => { const j = ${D}.store.character.joints[${JSON.stringify(id)}]; return { x: j.x, y: j.y }; })()`);
/** canvas 全体の画素の FNV ハッシュと α > 0 の数 */
const canvasInfo = () => ev(`(() => { const c = ${CV}; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261, n = 0; for (let i = 0; i < d.length; i += 4) { h = Math.imul(h ^ d[i], 16777619) ^ d[i + 1]; h = Math.imul(h ^ d[i + 2], 16777619) ^ d[i + 3]; if (d[i + 3] > 0) n++; } return { h: h >>> 0, n }; })()`);
const canvasHash = async () => (await canvasInfo()).h;
const pixelAt = (cx, cy) => ev(`(() => { const d = ${CV}.getContext('2d').getImageData(${cx}, ${cy}, 1, 1).data; return [d[0], d[1], d[2], d[3]]; })()`);
const view = () => ev(`({ ...${D}.store.view })`);
const setView = (p) => ev(`${D}.store.setView(${JSON.stringify(p)}); true`);
const NOAUTO = { breath: 0, blink: 0, sway: 0 };
const AUTO1 = { breath: 1, blink: 1, sway: 1 };
const rafCount = () => ev(`Number(${CV}.dataset.raf)`);

async function openRig(w = 1280, h = 800, dark = false) {
  await open();
  await setSize(w, h, dark);
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, 'Alt+0');
  await waitFor(`!!window.__am.rig && !!window.__am.rig.debug`, 10000, '10 の読み込み');
  await sleep(300);
}
async function loadSample() {
  await ev(`${D}.actions.loadSample().then(() => true)`);
  await waitFor(`!!${D}.store.character`, 15000, 'サンプルが入る');
  await sleep(500);
}

async function main() {
  await connect();

  await step('a', '空のとき・サンプル・絵が出る・ドロップ', async () => {
    await openRig();
    const e = await ev(`(() => { const r = document.querySelector('#rig-stage .rg-empty'); const vis = (x) => x && getComputedStyle(x).display !== 'none' && x.getClientRects().length > 0; const b = [...r.querySelectorAll('button')].map((x) => x.textContent.trim()); const rr = r.getBoundingClientRect(), st = document.getElementById('rig-stage').getBoundingClientRect(); return { vis: vis(r), title: r.querySelector('h2').textContent, text: r.querySelector('p').textContent, b, w: rr.width, cx: Math.abs((rr.left + rr.right) / 2 - (st.left + st.right) / 2), band: vis(document.querySelector('#rig-stage .rg-band')) }; })()`);
    check('空: 見出し「絵に骨を入れて動かす」・1 行・ボタン 2 つ（サンプルで試す／PSD を開く…）・幅 320 以下・中央・下の帯は出ない', e.vis && e.title === '絵に骨を入れて動かす' && e.text === '素体を選んで、絵を入れます' && e.b.join('|') === 'サンプルで試す|PSD を開く…' && e.w <= 320.5 && e.cx < 2 && !e.band, JSON.stringify(e));
    await shot('a-empty');
    const drop = (name, type) => ev(`(() => { let leaked = 0; const f = () => leaked++; document.addEventListener('drop', f); const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([1, 2, 3])], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} })); const t = document.querySelector('#rig-stage .rg-root'); const e = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }); t.dispatchEvent(e); document.removeEventListener('drop', f); return { prevented: e.defaultPrevented, leaked, toast: document.getElementById('toast').textContent, shown: !document.getElementById('toast').hidden }; })()`);
    const d1 = await drop('a.png', 'image/png');
    check('ドロップ: .png をスロットなしで → toast「スロットを選んでから入れます」・preventDefault・外へ届かない', d1.prevented && d1.leaked === 0 && d1.shown && d1.toast.includes('スロットを選んでから入れます'), JSON.stringify(d1));
    const d2 = await drop('a.txt', 'text/plain');
    check('ドロップ: ほかの種類も外へ届かない（枠が断りの文を出す）', d2.prevented && d2.leaked === 0, JSON.stringify(d2));
    await click('#rig-stage .rg-empty .btn-secondary');
    await waitFor(`!!${D}.store.character`, 15000, 'サンプルのボタン');
    await sleep(600);
    check('「サンプルで試す」でキャラクターが入り、案内と入れ替わる（帯が出る）', await ev(`document.querySelector('#rig-stage .rg-empty').hidden && !document.querySelector('#rig-stage .rg-band').hidden`));
    const info = await ev(`document.querySelector('#rig-stage .rg-info').textContent`);
    check('左上の 1 行「<素体>・パーツ N・スキン M」', /^.+・パーツ \d+・スキン \d+$/.test(info), info);
    const ci = await canvasInfo();
    check('canvas に絵がある（α > 0 の画素が 1,000 以上）', ci.n >= 1000, String(ci.n));
    check('入れた直後の animId は「待機」（idle）', (await view()).animId === 'idle', String((await view()).animId));
    const fit = await ev(`(() => { const x = ${CV}.dataset.xf.split(',').map(Number); const c = ${D}.store.character; const r = ${CV}.getBoundingClientRect(); return { l: x[1], t: x[2], r: r.width - (x[1] + c.width * x[0]), b: r.height - (x[2] + c.height * x[0]), z: x[0] }; })()`);
    check('最初は全体が上下左右 32 px 以上の余白で収まる（どれかの辺がちょうど 32）', Math.min(fit.l, fit.t, fit.r, fit.b) >= 31.5 && (Math.abs(fit.l - 32) < 1.5 || Math.abs(fit.t - 32) < 1.5), JSON.stringify(fit));
    await shot('a-sample');
  });

  await step('b', '再生（§9-3）', async () => {
    await setView({ animId: 'walk', playing: true, step: 3 });
    await sleep(300);
    await ev(`${D}.stage.renderAt(0); true`);
    const h0 = await canvasHash();
    await ev(`${D}.stage.renderAt(0.3); true`);
    const h3 = await canvasHash();
    check('時刻 0 と 0.3 秒に置いた canvas が違う', h0 !== h3);
    await ev(`${D}.stage.renderAt(0.3); true`);
    check('renderAt: 同じ時刻なら同じ画素（0.3 秒・自動の動き込み）', (await canvasHash()) === h3);
    await ev(`${D}.stage.renderAt(0.7); true`);
    const h7a = await canvasHash();
    await ev(`${D}.stage.renderAt(0); ${D}.stage.renderAt(0.7); true`);
    const h7b = await canvasHash();
    check('renderAt: 間に別の時刻を挟んでも同じ画素（0.7 秒）', h7b === h7a, `${h7a} ${h7b}`);
    check('renderAt の後は playing = false・time() が t', (await view()).playing === false && Math.abs((await ev(`${D}.stage.time()`)) - 0.7) < 1e-6);
    const hold = await canvasHash();
    await sleep(400);
    check('停止すると canvas は変わらない', (await canvasHash()) === hold);
    await ev(`document.activeElement?.blur?.(); true`);
    await tapSpace();
    await sleep(120);
    check('Space で再生に切り替わる', (await view()).playing === true);
    const p1 = await canvasHash();
    await sleep(350);
    check('再生中は canvas が動く', (await canvasHash()) !== p1);
    await tapSpace();
    await sleep(120);
    check('Space でもう一度押すと停止', (await view()).playing === false);
    const t1 = await ev(`${D}.stage.time()`);
    await sleep(300);
    check('停止中は時刻が進まない', (await ev(`${D}.stage.time()`)) === t1);
    await setView({ playing: true });
    await sleep(200);
    const tt = await ev(`document.querySelector('#rig-stage .rg-time').textContent`);
    check('時刻の文「0.42 / 1.00 秒」の形', /^\d+\.\d\d \/ \d+\.\d\d 秒$/.test(tt), tt);
    await setView({ playing: false });
    const fillOf = () => ev(`parseFloat(document.querySelector('#rig-stage .rg-scrub').style.getPropertyValue('--fill'))`);
    await ev(`${D}.stage.renderAt(0); true`);
    const f0 = await fillOf();
    await ev(`${D}.stage.renderAt(${D}.animations().find((a) => a.id === 'walk').duration / 2); true`);
    const fh = await fillOf();
    await ev(`${D}.stage.renderAt(${D}.animations().find((a) => a.id === 'walk').duration - 0.0001); true`);
    const fe = await fillOf();
    check('時刻のつまみの塗り --fill: 0 秒で 0%・半分で 50% 前後・最後で 100% 近く', f0 === 0 && Math.abs(fh - 50) < 2 && fe > 98, JSON.stringify({ f0, fh, fe }));
    await setView({ playing: true });
    await sleep(300);
    const fp1 = await fillOf();
    await sleep(200);
    const fp2 = await fillOf();
    check('再生中は --fill が動く（時刻に追従）', fp1 !== fp2, JSON.stringify({ fp1, fp2 }));
    await setView({ playing: false });
    await ev(`(() => { const r = document.querySelector('#rig-stage .rg-scrub'); r.value = String(Number(r.max) / 2); r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(100);
    const tx = await ev(`({ t: ${D}.stage.time(), dur: ${D}.animations().find((a) => a.id === 'walk').duration })`);
    check('つまみを動かすと時刻が変わる（半分）', Math.abs(tx.t - tx.dur / 2) < 0.02, JSON.stringify(tx));
    const once = await ev(`${D}.animations().filter((a) => !a.loop).map((a) => a.id + ':' + a.duration).join(',')`);
    check('繰り返さないプリセットがある（試験の前提）', once.length > 0, once);
    const oid = once.split(',')[0].split(':')[0];
    const odur = Number(once.split(',')[0].split(':')[1]);
    await setView({ animId: oid, playing: true, speed: 1 });
    const seen = await ev(`new Promise((res) => { const t0 = performance.now(); let maxT = 0, back = false, held = 0; const dur = ${odur}; const iv = setInterval(() => { const t = ${D}.stage.time(); if (t > maxT) maxT = t; if (t >= dur - 1e-6) held++; if (maxT >= dur - 1e-6 && t < 0.3) back = true; if (performance.now() - t0 > ${Math.round(odur * 1000 + 1800)}) { clearInterval(iv); res({ maxT, back, held }); } }, 16); })`);
    check(`繰り返さない（${oid}）: 最後まで行って 0.6 秒止まり、最初へ戻る`, seen.maxT >= odur - 1e-3 && seen.back && seen.held >= 25 && seen.held <= 60, JSON.stringify(seen));
    await setView({ animId: 'idle', speed: 1, playing: true });
    await shot('b-play');
  });

  await step('c', '② 骨と関節（§9-4）', async () => {
    await setView({ animId: 'walk', playing: true, step: 3 });
    await sleep(200);
    await setView({ step: 2, selectedSlot: null, selectedBone: null });
    await sleep(300);
    const h1 = await canvasHash();
    await sleep(400);
    check('② を開くと止まる（再生中のまま・基準の姿勢）', (await canvasHash()) === h1 && (await view()).playing === true);
    check('② では時刻のつまみの塗り --fill が 0%', (await ev(`parseFloat(document.querySelector('#rig-stage .rg-scrub').style.getPropertyValue('--fill'))`)) === 0);
    await setView({ animId: null, auto: NOAUTO, step: 1 });
    await sleep(250);
    const noBones = await canvasHash();
    await setView({ step: 2 });
    await sleep(250);
    check('② では骨と関節が出る（① と画素が違う）', (await canvasHash()) !== noBones);
    await shot('c-bones');
    const ctrls = await ev(`(() => { const b = document.querySelector('#rig-stage .rg-band button'); return { play: b.disabled, range: document.querySelector('#rig-stage .rg-scrub').disabled, speed: document.querySelector('#rig-stage .rg-speed').disabled, tip: b.dataset.tip }; })()`);
    check('② では再生・つまみ・速さを選べない（data-tip「骨を直している間は止まります」）', ctrls.play && ctrls.range && ctrls.speed && ctrls.tip === '骨を直している間は止まります', JSON.stringify(ctrls));
    const z = (await xfNow()).zoom;
    const j0 = await joint('armLowerL');
    const p0 = await toClient(j0.x, j0.y);
    await drag(p0.x, p0.y, p0.x + 20, p0.y + 14);
    await sleep(100);
    const j1 = await joint('armLowerL');
    check('ひじを（20, 14）px ドラッグ → joints が（20, 14）/ 倍率 だけ動く', Math.abs(j1.x - j0.x - 20 / z) < 1.2 && Math.abs(j1.y - j0.y - 14 / z) < 1.2, JSON.stringify({ j0, j1, z }));
    check('選んだ関節は armLowerL・1 手積まれる（元に戻す「関節を動かす」）', (await view()).selectedBone === 'armLowerL' && (await ev(`${D}.store.undoLabel`)) === '関節を動かす', String(await ev(`${D}.store.undoLabel`)));
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(120);
    const j2 = await joint('armLowerL');
    check('Ctrl+Z で戻る', Math.abs(j2.x - j0.x) < 1e-6 && Math.abs(j2.y - j0.y) < 1e-6);
    await keyTap('z', 'KeyZ', 90, CTRL | SHIFT);
    await sleep(120);
    const j3 = await joint('armLowerL');
    check('Ctrl+Shift+Z で進む', Math.abs(j3.x - j1.x) < 1e-6 && Math.abs(j3.y - j1.y) < 1e-6);
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(100);
    await ev(`${CV}.focus(); true`);
    await setView({ selectedBone: 'armLowerL' });
    const a0 = await joint('armLowerL');
    await keyTap('ArrowRight', 'ArrowRight', 39);
    await keyTap('ArrowRight', 'ArrowRight', 39);
    await keyTap('ArrowDown', 'ArrowDown', 40, SHIFT);
    await sleep(120);
    const a1 = await joint('armLowerL');
    check('矢印: → 2 回 = +2 px・Shift+↓ = +10 px', Math.abs(a1.x - a0.x - 2) < 1e-6 && Math.abs(a1.y - a0.y - 10) < 1e-6, JSON.stringify({ a0, a1 }));
    await sleep(900);
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(120);
    const a2 = await joint('armLowerL');
    check('0.6 秒止まると 1 手として積まれ、Ctrl+Z 1 回で全部戻る', Math.abs(a2.x - a0.x) < 1e-6 && Math.abs(a2.y - a0.y) < 1e-6, JSON.stringify({ a0, a2 }));
    await keyTap('ArrowRight', 'ArrowRight', 39);
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(150);
    const a3 = await joint('armLowerL');
    check('矢印のすぐ後の Ctrl+Z は、その矢印だけを戻す', Math.abs(a3.x - a0.x) < 1e-6, JSON.stringify({ a0, a3 }));
    const h0j = await joint('handL');
    const e0 = await joint('armLowerL');
    const q0 = await toClient(e0.x, e0.y);
    await drag(q0.x, q0.y, q0.x + 15, q0.y + 9, { mods: SHIFT });
    await sleep(100);
    const h1j = await joint('handL');
    check('Shift ドラッグで先の関節（手）も一緒に動く', Math.abs(h1j.x - h0j.x - 15 / z) < 1.2 && Math.abs(h1j.y - h0j.y - 9 / z) < 1.2, JSON.stringify({ h0j, h1j }));
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(100);
    const r = await rect();
    await drag(q0.x, q0.y, r.l - 300, r.t - 300);
    await sleep(100);
    const out = await joint('armLowerL');
    check('キャンバスの外へドラッグしても関節は 0 で止まる', out.x === 0 && out.y === 0, JSON.stringify(out));
    await keyTap('z', 'KeyZ', 90, CTRL);
    await sleep(100);
    await mouse('mouseMoved', q0.x, q0.y);
    await sleep(150);
    await shot('c-hover-joint');
    const body = await ev(`(() => { const a = ${D}.store.character.slots.body.variants[0]; return { x: a.x + a.image.width / 2, y: a.y + a.image.height / 2 }; })()`);
    const bp = await toClient(body.x, body.y);
    // キーで関節を選ぶ（] [）・読み上げ・role
    await setView({ selectedBone: null });
    await ev(`${CV}.focus(); true`);
    const role2 = await ev(`({ role: ${CV}.getAttribute('role'), label: ${CV}.getAttribute('aria-label') })`);
    check('② では canvas の role が application・aria-label に操作の案内', role2.role === 'application' && role2.label === '関節を選ぶ: [ と ]・動かす: 矢印（Shift で 10 px）', JSON.stringify(role2));
    const usedN = await ev(`(() => { const c = ${D}.store.character; const ids = new Set(); return Object.keys(c.slots).length; })()`);
    await keyTap(']', 'BracketRight', 221, 0, ']');
    const k1 = (await view()).selectedBone;
    await keyTap(']', 'BracketRight', 221, 0, ']');
    const k2 = (await view()).selectedBone;
    await keyTap('[', 'BracketLeft', 219, 0, '[');
    const k3 = (await view()).selectedBone;
    const lv = await ev(`document.querySelector('#rig-stage .rg-sr').textContent`);
    check('] で最初の関節・もう一度で次・[ で前へ戻る', k1 === 'root' && k2 && k2 !== k1 && k3 === k1, JSON.stringify({ k1, k2, k3, usedN }));
    check('選んだ関節の名前が aria-live の領域に出る（「足もとを選びました」）', lv === '足もとを選びました', lv);
    await keyTap('[', 'BracketLeft', 219, 0, '[');
    const kl = (await view()).selectedBone;
    check('最初の前は最後へ回る', kl && kl !== 'root');
    await keyTap(']', 'BracketRight', 221, 0, ']');
    check('最後の次は最初（足もと）へ回る', (await view()).selectedBone === 'root');
    const seenIds = new Set(['root']);
    for (let i = 0; i < 60; i++) { await keyTap(']', 'BracketRight', 221, 0, ']'); const cur = (await view()).selectedBone; if (cur === 'root') break; seenIds.add(cur); }
    check('] を続けると全部を 1 回ずつ通って一周する（最後 = [ で出た関節）', seenIds.has(kl) && seenIds.size >= 10 && (await view()).selectedBone === 'root', `${seenIds.size}`);
    await setView({ selectedBone: null });
    await setView({ step: 3 });
    check('段 ③ では canvas の role は img のまま', (await ev(`${CV}.getAttribute('role')`)) === 'img' && (await ev(`${CV}.getAttribute('aria-label')`)) === 'キャラクターのプレビュー');
    await keyTap(']', 'BracketRight', 221, 0, ']');
    check('段 ③ では ] で関節を選ばない', (await view()).selectedBone === null);
    await setView({ step: 2 });
    await sleep(150);
    await setView({ selectedSlot: null, selectedBone: null });
    await mouse('mouseMoved', bp.x, bp.y);
    await mouse('mousePressed', bp.x, bp.y, { button: 'left', clickCount: 1, buttons: 1 });
    await mouse('mouseReleased', bp.x, bp.y, { button: 'left', clickCount: 1 });
    await sleep(150);
    const sel = (await view()).selectedSlot;
    check('絵をクリックするとスロットが選ばれる', typeof sel === 'string' && sel.length > 0, String(sel));
    await shot('c-slot-selected');
    const cc = await rect();
    await mouse('mouseMoved', cc.l + 4, cc.t + 4);
    await mouse('mousePressed', cc.l + 4, cc.t + 4, { button: 'left', clickCount: 1, buttons: 1 });
    await mouse('mouseReleased', cc.l + 4, cc.t + 4, { button: 'left', clickCount: 1 });
    await sleep(100);
    check('絵のない所をクリックすると選びが外れる', (await view()).selectedSlot === null);
    await setView({ step: 3, showBones: true });
    await sleep(200);
    const e3 = await joint('armLowerL');
    const q3 = await toClient(e3.x, e3.y);
    await drag(q3.x, q3.y, q3.x + 30, q3.y);
    await sleep(100);
    check('② 以外では骨を出していても関節はドラッグできない', Math.abs((await joint('armLowerL')).x - e3.x) < 1e-6);
    await setView({ showBones: false, step: 1, animId: 'idle', auto: AUTO1 });
  });

  await step('d', '拡大と移動', async () => {
    await setView({ step: 3, animId: 'idle', playing: false });
    await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);
    await sleep(150);
    const base = await xfNow();
    const r = await rect();
    const cx = r.l + r.w / 2 + 40;
    const cy = r.t + r.h / 2 + 30;
    const wBefore = { x: (cx - r.l - base.ox) / base.zoom, y: (cy - r.t - base.oy) / base.zoom };
    await mouse('mouseWheel', cx, cy, { deltaX: 0, deltaY: -240 });
    await sleep(120);
    const z1 = await xfNow();
    check('ホイール（上）で拡大する', z1.zoom > base.zoom * 1.3, `${base.zoom} → ${z1.zoom}`);
    const wAfter = { x: (cx - r.l - z1.ox) / z1.zoom, y: (cy - r.t - z1.oy) / z1.zoom };
    check('ポインタの下の点が動かない（ポインタ中心に拡大）', Math.abs(wAfter.x - wBefore.x) < 0.5 && Math.abs(wAfter.y - wBefore.y) < 0.5, JSON.stringify({ wBefore, wAfter }));
    await mouse('mouseWheel', cx, cy, { deltaX: 0, deltaY: 240 });
    await sleep(100);
    check('ホイール（下）で縮小する', (await xfNow()).zoom < z1.zoom);
    await mouse('mouseMoved', cx, cy);
    await mouse('mousePressed', cx, cy, { button: 'left', clickCount: 1, buttons: 1 });
    await mouse('mouseReleased', cx, cy, { button: 'left', clickCount: 1 });
    await mouse('mousePressed', cx, cy, { button: 'left', clickCount: 2, buttons: 1 });
    await mouse('mouseReleased', cx, cy, { button: 'left', clickCount: 2 });
    await sleep(120);
    const z2 = await xfNow();
    check('ダブルクリックで全体へ戻る', Math.abs(z2.zoom - base.zoom) < 1e-3 && Math.abs(z2.ox - base.ox) < 1 && Math.abs(z2.oy - base.oy) < 1);
    for (let i = 0; i < 30; i++) await mouse('mouseWheel', cx, cy, { deltaX: 0, deltaY: -300 });
    await sleep(150);
    const top = await xfNow();
    const pct = await text('#rig-stage .rg-pct');
    check('ホイールを回し続けても 800% で止まる（表示「800%」）', top.zoom === 8 && pct === '800%', `${top.zoom} ${pct}`);
    check('2 倍以上は画素をにじませない（imageSmoothingEnabled = false）', (await ev(`${CV}.getContext('2d').imageSmoothingEnabled`)) === false);
    await shot('d-zoom-800');
    for (let i = 0; i < 80; i++) await mouse('mouseWheel', cx, cy, { deltaX: 0, deltaY: 300 });
    await sleep(150);
    const low = await xfNow();
    const pct2 = await text('#rig-stage .rg-pct');
    check('回し戻し続けても 10% で止まる（表示「10%」）', Math.abs(low.zoom - 0.1) < 1e-6 && pct2 === '10%', `${low.zoom} ${pct2}`);
    check('2 倍未満はなめらかに描く（imageSmoothingEnabled = true）', (await ev(`${CV}.getContext('2d').imageSmoothingEnabled`)) === true);
    await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);
    await sleep(100);
    check('帯の「全体」で全体へ', Math.abs((await xfNow()).zoom - base.zoom) < 1e-3);
    await ev(`document.querySelector('#rig-stage .rg-pct').click(); true`);
    await sleep(80);
    check('帯の「100%」で等倍', (await xfNow()).zoom === 1 && (await text('#rig-stage .rg-pct')) === '100%');
    const m0 = await xfNow();
    const playing0 = (await view()).playing;
    await ev(`document.activeElement?.blur?.(); true`);
    await keyDown(' ', 'Space', 32);
    await drag(cx, cy, cx + 50, cy + 30);
    await keyUp(' ', 'Space', 32);
    await sleep(100);
    const m1 = await xfNow();
    check('Space + ドラッグで移動する', Math.abs(m1.ox - m0.ox - 50) < 1.5 && Math.abs(m1.oy - m0.oy - 30) < 1.5 && m1.zoom === m0.zoom, JSON.stringify({ m0, m1 }));
    check('Space を移動に使ったときは再生を切り替えない', (await view()).playing === playing0);
    await drag(cx, cy, cx - 40, cy - 20, { button: 'middle' });
    await sleep(100);
    const m2 = await xfNow();
    check('中ボタンのドラッグで移動する', Math.abs(m2.ox - m1.ox + 40) < 1.5 && Math.abs(m2.oy - m1.oy + 20) < 1.5, JSON.stringify({ m1, m2 }));
    await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);
  });

  await step('e', '下の帯・下地', async () => {
    await setView({ step: 3, animId: 'idle', playing: true, speed: 1, showBones: false });
    const names = await ev(`[...document.querySelectorAll('#rig-stage .rg-band > *')].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.className.split(' ')[0]).join(',')`);
    check('帯の並び: 再生・つまみ・時刻・速さ・骨・区切り・拡大', names === 'rg-ibtn,rg-scrub,rg-time,rg-speed,rg-ibtn,rg-sep,rg-zoom', names);
    const sizes = await ev(`({ h: document.querySelector('#rig-stage .rg-band').getBoundingClientRect().height, t: document.querySelector('#rig-stage .rg-time').getBoundingClientRect().width, s: document.querySelector('#rig-stage .rg-scrub').getBoundingClientRect().width })`);
    check('帯の高さは 44 px・時刻の幅は 96 px・つまみは 120 px 以上', sizes.h === 44 && sizes.t === 96 && sizes.s >= 120, JSON.stringify(sizes));
    await ev(`document.querySelector('#rig-stage .rg-band button').click(); true`);
    check('再生／停止ボタンで切り替わる', (await view()).playing === false);
    await ev(`document.querySelector('#rig-stage .rg-band button').click(); true`);
    check('もう一度押すと再生', (await view()).playing === true);
    const optsTxt = await ev(`[...document.querySelectorAll('#rig-stage .rg-speed option')].map((o) => o.textContent).join(' ')`);
    await ev(`(() => { const s = document.querySelector('#rig-stage .rg-speed'); s.value = '0.5'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    check('速さ: 0.25×・0.5×・1×・2× から選ぶと view.speed が変わる', optsTxt === '0.25× 0.5× 1× 2×' && (await view()).speed === 0.5, optsTxt);
    await setView({ animId: 'walk', speed: 2 });
    const measure = () => ev(`new Promise((res) => { const dur = ${D}.animations().find((x) => x.id === 'walk').duration; let a = ${D}.stage.time(); let acc = 0; const t0 = performance.now(); const iv = setInterval(() => { const t = ${D}.stage.time(); let d = t - a; if (d < 0) d += dur; acc += d; a = t; if (performance.now() - t0 > 600) { clearInterval(iv); res(acc / ((performance.now() - t0) / 1000)); } }, 16); })`);
    const fast = await measure();
    await setView({ speed: 0.5 });
    const slow = await measure();
    check('速さを掛ける（2× は 0.5× の約 4 倍の速さで時刻が進む）', fast / slow > 3 && fast / slow < 5, `${fast.toFixed(2)} / ${slow.toFixed(2)}`);
    await setView({ speed: 1 });
    const boneBtn = `[...document.querySelectorAll('#rig-stage .rg-band > .rg-ibtn')].pop()`;
    await setView({ showBones: false });
    await ev(`${boneBtn}.click(); true`);
    check('骨のボタンで view.showBones が入る', (await view()).showBones === true && (await ev(`${boneBtn}.getAttribute('aria-pressed')`)) === 'true');
    await ev(`${CV}.focus(); true`);
    await keyTap('b', 'KeyB', 66, 0, 'b');
    await sleep(80);
    check('B キーで骨の表示が切り替わる', (await view()).showBones === false);
    await keyTap('b', 'KeyB', 66, 0, 'b');
    await sleep(80);
    check('B をもう一度で入る', (await view()).showBones === true);
    await shot('e-bones-on-playing');
    await setView({ showBones: false });
    await ev(`(() => { const i = document.createElement('input'); i.id = 'tmp-in'; document.body.append(i); i.focus(); return true; })()`);
    await keyTap('b', 'KeyB', 66, 0, 'b');
    await tapSpace();
    await sleep(80);
    check('入力欄に居るときは B・Space を受けない', (await view()).showBones === false && (await view()).playing === true);
    await ev(`document.getElementById('tmp-in').remove(); true`);
    const bgDots = await ev(`[...document.querySelectorAll('#rig-stage .rg-bg')].map((b) => b.dataset.bg + ':' + b.dataset.tip + ':' + Math.round(b.getBoundingClientRect().width)).join(' ')`);
    check('下地の見本は 4 つ（格子・暗・明・緑）・直径 20 px・data-tip に名前', bgDots === 'checker:格子:20 dark:暗:20 light:明:20 green:緑:20', bgDots);
    await setView({ playing: false, animId: null, auto: NOAUTO });
    const want = { dark: [17, 18, 20], light: [255, 255, 255], green: [0, 177, 64] };
    for (const k of ['dark', 'light', 'green']) {
      await ev(`document.querySelector('#rig-stage .rg-bg[data-bg=${k}]').click(); true`);
      await sleep(150);
      const x = await xfNow();
      const px = await pixelAt(Math.round(x.ox + 3 * x.zoom), Math.round(x.oy + 3 * x.zoom));
      check(`下地「${k}」: キャンバスの隅の色が ${want[k].join(',')}`, want[k].every((v, i) => Math.abs(px[i] - v) <= 1) && px[3] === 255, JSON.stringify({ px, x, cv: await rect() }));
      await shot(`e-bg-${k}`);
    }
    await ev(`document.querySelector('#rig-stage .rg-bg[data-bg=checker]').click(); true`);
    await sleep(100);
    check('下地「格子」に戻せる・選んでいる見本は aria-checked', (await view()).bg === 'checker' && (await ev(`document.querySelector('#rig-stage .rg-bg[data-bg=checker]').getAttribute('aria-checked')`)) === 'true');
    await setView({ animId: 'idle', auto: AUTO1, playing: true });
    await ev(`${D}.store.load(null); true`);
    await sleep(150);
    check('キャラクターを閉じると案内が出て、帯は消える', await ev(`!document.querySelector('#rig-stage .rg-empty').hidden && document.querySelector('#rig-stage .rg-band').hidden`));
    await loadSample();
    check('もう一度サンプルを入れると「待機」で再生が始まる', (await view()).animId === 'idle');
  });

  await step('f', '10 を離れると requestAnimationFrame が止まる', async () => {
    await setView({ playing: true, step: 3 });
    const n0 = await rafCount();
    await sleep(400);
    const n1 = await rafCount();
    check('10 を見ている間は rAF が回る', n1 - n0 > 5, `${n1 - n0}`);
    await altKey('Digit1');
    await waitFor(`document.getElementById('app').dataset.ws === 'import'`, 5000, 'Alt+1');
    await sleep(200);
    const m0 = await rafCount();
    const t0 = await ev(`${D}.stage.time()`);
    await sleep(600);
    const m1 = await rafCount();
    check('ほかの画面では rAF を回さない・時刻も進まない', m1 === m0 && (await ev(`${D}.stage.time()`)) === t0, `${m0} → ${m1}`);
    await ev(`document.activeElement?.blur?.(); true`);
    await keyTap('b', 'KeyB', 66, 0, 'b');
    await sleep(80);
    check('ほかの画面では B を受けない', (await view()).showBones === false);
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0');
    await sleep(500);
    const k1 = await rafCount();
    check('戻ると再び回る', k1 - m1 > 5, `${k1 - m1}`);
  });

  await step('g', '5 つの幅 + 761〜1000 の 3 点（900・827・780）× ライト／ダーク', async () => {
    for (const dark of [false, true]) {
      for (const w of [1440, 1280, 1000, 900, 827, 780, 760, 375]) {
        await setSize(w, 900, dark);
        await sleep(450);
        for (const st of [2, 3]) {
          await setView({ step: st, animId: 'walk', playing: false, showBones: false });
          await sleep(120);
          const m = await ev(`(() => {
            const band = document.querySelector('#rig-stage .rg-band'); const b = band.getBoundingClientRect();
            const kids = [...band.children].filter((e) => getComputedStyle(e).display !== 'none');
            const cys = kids.map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }); const rows = new Set([Math.max(...cys) - Math.min(...cys) < 4 ? 1 : 2]);
            const out = kids.filter((e) => { const r = e.getBoundingClientRect(); return r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5; }).map((e) => e.className);
            const tx = kids.flatMap((e) => [e, ...e.querySelectorAll('*')]).filter((e) => /rg-(time|pct|fit)/.test(e.className) && e.scrollWidth > e.clientWidth + 1).map((e) => e.className);
            const ov = []; const rs = kids.map((e) => e.getBoundingClientRect()); for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (rs[i].left < rs[j].right - 0.5 && rs[j].left < rs[i].right - 0.5) ov.push(i + '-' + j);
            const info = document.querySelector('#rig-stage .rg-info').getBoundingClientRect(), bgs = document.querySelector('#rig-stage .rg-bgs').getBoundingClientRect();
            const st = document.getElementById('rig-stage').getBoundingClientRect(); const ip = [...document.querySelectorAll('.inspector-scroll')].filter((e) => e.getClientRects().length);
            return { h: b.height, rows: rows.size, out, tx, ov, n: kids.length, bandSw: document.getElementById('rig-stage').scrollWidth <= document.getElementById('rig-stage').clientWidth && document.getElementById('rig-stage').scrollHeight <= document.getElementById('rig-stage').clientHeight, infoBgs: info.right <= bgs.left + 0.5 || info.bottom <= bgs.top, stageW: Math.round(st.width), stageH: Math.round(st.height), page: document.documentElement.scrollWidth <= document.documentElement.clientWidth, ins: ip.every((e) => e.scrollWidth <= e.clientWidth), canvas: ${CV}.getBoundingClientRect().width <= st.width + 0.5 };
          })()`);
          check(`${w}px ${dark ? 'ダーク' : 'ライト'} ${st === 2 ? '②' : '③'}: 帯 1 行 44 px・見切れ・重なり・字の溢れなし・左上と下地が重ならない・横スクロールなし`, m.h === 44 && m.rows === 1 && m.out.length === 0 && m.tx.length === 0 && m.ov.length === 0 && m.bandSw && m.infoBgs && m.page && m.ins && m.canvas, JSON.stringify(m));
        }
        await shot(`g-${w}-${dark ? 'dark' : 'light'}`);
      }
    }
    await setSize(1280, 800, false);
  });

  await step('h', 'レビューの指摘: 吹き出し・▼・押せる範囲・コントラスト', async () => {
    await setView({ step: 3, animId: 'idle', playing: false });
    for (const w of [375, 827, 1440]) {
      await setSize(w, 900, false);
      await sleep(400);
      const t = await ev(`(() => {
        const band = document.querySelector('#rig-stage .rg-band').getBoundingClientRect();
        const out = [];
        for (const e of document.querySelectorAll('#rig-stage .rg-band [data-tip]')) {
          if (getComputedStyle(e).display === 'none' || !e.getClientRects().length) continue;
          const r = e.getBoundingClientRect(); const cs = getComputedStyle(e, '::after');
          const wd = parseFloat(cs.width); const left = cs.left === 'auto' ? r.right - wd - parseFloat(cs.right) : r.left + parseFloat(cs.left);
          const right = left + wd;
          const tr = new DOMMatrix(cs.transform === 'none' ? undefined : cs.transform);
          if (left + tr.m41 < band.left - 0.5 || right + tr.m41 > band.right + 0.5) out.push(e.className.split(' ')[0] + ':' + Math.round(left + tr.m41) + '-' + Math.round(right + tr.m41));
        }
        const b = document.querySelector('#rig-stage .rg-bonesbtn'); const bc = getComputedStyle(b, '::after');
        return { out, boneLeft: Math.round(b.getBoundingClientRect().right - parseFloat(bc.width)), bandLeft: band.left, bandRight: band.right };
      })()`);
      check(`${w}px: 帯の吹き出し（骨を表示（B）を含む）が帯の中に収まる`, t.out.length === 0, JSON.stringify(t));
    }
    await setSize(1280, 800, false);
    await sleep(300);
    const sel = await ev(`(() => { const s = document.querySelector('#rig-stage .rg-speed'); const cs = getComputedStyle(s); const r = s.getBoundingClientRect(); return { img: cs.backgroundImage.startsWith('url('), pr: parseFloat(cs.paddingRight), w: r.width, h: r.height }; })()`);
    check('速さの select に ▼（背景画像）があり、右の padding を確保（22 px）', sel.img && sel.pr >= 20, JSON.stringify(sel));
    const hit = await ev(`(() => { const dots = [...document.querySelectorAll('#rig-stage .rg-bg')]; const res = []; for (let i = 0; i < dots.length; i++) { const r = dots[i].getBoundingClientRect(); const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2; const bf = getComputedStyle(dots[i], '::before'); const pts = [[-15, 0], [15, 0], [0, -15], [0, 15], [-15, -15], [15, 15]].map(([dx, dy]) => document.elementFromPoint(cx + dx, cy + dy) === dots[i]); const nb = i + 1 < dots.length ? document.elementFromPoint(cx + 17, cy) === dots[i + 1] : true; res.push({ w: r.width, before: bf.width + 'x' + bf.height, ok: pts.every(Boolean), nb }); } return res; })()`);
    check('下地の見本: 見た目 20 × 20・押せる範囲 32 × 32・隣と重ならない', hit.every((h) => h.w === 20 && h.before === '32pxx32px' && h.ok && h.nb), JSON.stringify(hit));
    const contrast = (dark) => ev(`(() => {
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number);
      const bg = rgb(getComputedStyle(document.getElementById('rig-stage')).backgroundColor);
      const f = (e) => { const L1 = lum(rgb(getComputedStyle(e).color)), L2 = lum(bg); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
      return { info: f(document.querySelector('#rig-stage .rg-info')), empty: f(document.querySelector('#rig-stage .rg-empty-text')), bg };
    })()`);
    for (const dark of [false, true]) {
      await setSize(1280, 800, dark);
      await sleep(300);
      await ev(`${D}.store.load(null); true`);
      await sleep(200);
      const emptyC = await contrast(dark);
      await loadSample();
      const infoC = await contrast(dark);
      check(`${dark ? 'ダーク' : 'ライト'}: 空の案内の文字が 4.5:1 以上・左上の 1 行が 4.5:1 以上`, emptyC.empty >= 4.5 && infoC.info >= 4.5, JSON.stringify({ empty: emptyC.empty.toFixed(2), info: infoC.info.toFixed(2), bg: infoC.bg }));
    }
    await setSize(1280, 800, false);
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバが無いことによる通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-rig-stage 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
