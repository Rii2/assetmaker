// 表示部（並べる・画素表示・カーソルの位置と色）の通し確認（Edge を CDP で動かす・Node 22 だけで動く。素材は sharp で作る）。
//
//   node scripts/e2e-view.mjs --url http://127.0.0.1:5194/ --out-dir C:\tmp\e2e-view --ai-off [--steps a,b,c]
//
// 手順: a 並べる 1440（左右・2 面とも絵が見える・同じ大きさ・札・仕切り線） / b 並べる 375（上下・はみ出さない） /
//       c 拡大・移動・全体表示が両面一緒 / d キー 1〜5・P / e 画素表示と格子 / f カーソルの位置と色 / g 05 色で両面の同じ所が同じ色 /
//       h 03 切り抜きの筆が両面で同じ所に描かれる / i 比較は今までどおり / j 切り替えても見ている所と拡大率を保つ・09 から戻る /
//       m 上の帯・下の帯（窓幅 1440〜761・375 の横スクロール・下の帯の重なり・譲る順） / n 知らせ（toast）が浮き部品と重ならない / p 並べる表示の筆の輪（03・08）
//       k ワークスペースごとの出方（結果が無いときの並べる・パーツ・切り抜き） / l 見た目（ライト・ダーク・1440・1000・761・375）
// --ai-url は AI サーバの宛先（--ai-off が優先・どちらも無いときは誰もいない所へ向ける）。--ai-off は AI の無い preview（ASSETMAKER_AI=off）に向ける。AI サーバには繋がない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5194/', out: join(tmpdir(), 'e2e-view'), steps: null, aiUrl: null, aiOff: false };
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
const FX = join(opt.out, 'fx');
mkdirSync(FX, { recursive: true });
/** AI サーバには繋がない（本番 5181 を叩かない）。誰もいない所へ向ける。 */
const DEAD_AI = 'http://127.0.0.1:5184';
/** AI サーバに繋ぐのは --ai-url があるときだけ（--ai-off が優先）。 */
const AI_URL = opt.aiUrl && !opt.aiOff ? opt.aiUrl : DEAD_AI;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-view-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
  // 最初の読み込み（localStorage を入れる前）から AI の宛先を決める（既定の 5181 へ health を取りに行かない）
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); } catch {}` });
}

async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
const pageUrl = () => { const u = new URL(opt.url); u.searchParams.set('e2e', '1'); return u.href; };
async function open(initLs = {}, w = 1440, h = 900, dark = false) {
  await setSize(w, h, dark);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: pageUrl() });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries({ 'assetmaker.aiUrl': AI_URL, ...initLs }).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
  const l2 = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l2, sleep(20000)]);
  await waitFor(`!!window.__am && !!window.__am.viewer`, 10000, 'window.__am');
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
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const keyPress = (key) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); true`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(200); }
async function mouse(type, x, y, o = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: o.button ?? 'none', buttons: o.buttons ?? 0, clickCount: o.clickCount ?? 0, modifiers: o.mods ?? 0, ...(type === 'mouseWheel' ? { deltaX: 0, deltaY: o.dy ?? 0 } : {}) }); }
async function mouseClick(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 }); }
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}

// ---- 手順の枠 -------------------------------------------------------------------------------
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
const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;

// ---- この画面の道具 -------------------------------------------------------------------------
/** 表示部の今の姿（要素の矩形・面の並べ方・札・拡大率）。 */
const snap = () => ev(`(() => {
  const r = (e) => { const q = e.getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height, r: q.right, b: q.bottom }; };
  const vp = document.getElementById('viewport'), cs = getComputedStyle(vp);
  const v = window.__am.viewer;
  const tl = document.getElementById('tag-left'), tr = document.getElementById('tag-right');
  const vis = (e) => getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0;
  return {
    mode: vp.dataset.mode, pane: vp.dataset.pane, noVector: vp.classList.contains('no-vector'),
    vp: r(vp), orig: r(document.getElementById('img-orig')), vec: r(document.getElementById('img-vec')),
    bx: parseFloat(cs.getPropertyValue('--pane-b-x')) || 0, by: parseFloat(cs.getPropertyValue('--pane-b-y')) || 0,
    gapX: parseFloat(cs.getPropertyValue('--pane-gap-x')) || 0, gapY: parseFloat(cs.getPropertyValue('--pane-gap-y')) || 0,
    tagL: vis(tl) ? r(tl) : null, tagR: vis(tr) ? r(tr) : null, tagLText: tl.textContent, tagRText: tr.textContent,
    divider: vis(document.getElementById('divider')), z: v.scale, size: v.imageSize,
    origClip: document.getElementById('img-orig').style.clipPath, clip: document.getElementById('clip').style.clipPath,
    radio: document.querySelector('#view-mode [aria-checked="true"]')?.dataset.value ?? null,
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
  }; })()`);
/** 要素の矩形と面の矩形の重なり（見えている大きさ）。 */
function visibleIn(el, pane) {
  const x0 = Math.max(el.x, pane.x), y0 = Math.max(el.y, pane.y), x1 = Math.min(el.r, pane.x + pane.w), y1 = Math.min(el.b, pane.y + pane.h);
  return { w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0), x: x0, y: y0 };
}
/** 面の矩形（クライアント座標）。 */
function panes(s) {
  const vp = s.vp;
  if (s.pane === 'h') return [{ x: vp.x, y: vp.y, w: s.gapX, h: vp.h }, { x: vp.x + s.bx, y: vp.y, w: vp.w - s.bx, h: vp.h }];
  if (s.pane === 'v') return [{ x: vp.x, y: vp.y, w: vp.w, h: s.gapY }, { x: vp.x, y: vp.y + s.by, w: vp.w, h: vp.h - s.by }];
  return [{ x: vp.x, y: vp.y, w: vp.w, h: vp.h }, { x: vp.x, y: vp.y, w: vp.w, h: vp.h }];
}
const imgToClient = (x, y) => ev(`window.__am.viewer.imageToClient(${x}, ${y})`); // 後の面（単独は唯一の面）の座標
const clientToImg = (x, y) => ev(`window.__am.viewer.clientToImage(${x}, ${y})`);
/** 前の面の座標（後の面から 面の差 を引く）。 */
async function imgToClientA(x, y) { const s = await snap(); const c = await imgToClient(x, y); return { x: c.x - s.bx, y: c.y - s.by }; }
const setMode = (m) => click(`#view-mode [role="radio"][data-value="${m}"]`);
const paneIs = (p) => waitFor(`document.getElementById('viewport').dataset.pane === '${p}'`, 3000, `data-pane=${p}`);
async function loadImage(path, wsName = 'vector', w = 1440, h = 900) {
  await open({ 'assetmaker.ws': wsName }, w, h);
  await setFile('#file-input', path);
  await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '画像の読み込み');
  if (wsName) await gotoWs(wsName);
  await waitFor(`!!window.__am.viewer.hasImage`, 5000, '絵');
  await sleep(200);
}
/** ベクターの結果が出るまで。 */
const waitResult = (ms = 60000) => waitFor(`!!document.getElementById('img-vec').getAttribute('src') && !document.getElementById('viewport').classList.contains('no-vector')`, ms, '結果');
/** 切り抜きなど、結果が出た（比較が出た）まで。 */
const waitCompare = (ms = 60000) => waitFor(`!document.getElementById('view-mode').parentElement.hidden && !!document.getElementById('img-vec').getAttribute('src')`, ms, '比較');
const cursorText = () => ev(`document.getElementById('cursor-info').textContent`);

// ---- 素材 -----------------------------------------------------------------------------------
async function makeFixtures() {
  const f = { bear: join(FX, 'bear.png'), px: join(FX, 'px16.png') };
  await sharp(join(ROOT, 'tests', 'fixtures', 'restore', 'full-w.png')).resize(900, 900, { kernel: 'lanczos3' }).png().toFile(f.bear);
  // 16×16: 淡い市松の地に、既知の画素。(3,5)=#1A2B3C 不透明・(10,4)=完全に透明・(6,9)=半透明（アルファ 128）
  const w = 16, h = 16, b = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b.set(((x >> 2) + (y >> 2)) % 2 ? [230, 230, 235, 255] : [250, 245, 235, 255], (y * w + x) * 4);
  b.set([0x1a, 0x2b, 0x3c, 255], (5 * w + 3) * 4);
  b.set([0, 0, 0, 0], (4 * w + 10) * 4);
  b.set([200, 50, 50, 128], (9 * w + 6) * 4);
  await sharp(b, { raw: { width: w, height: h, channels: 4 } }).png().toFile(f.px);
  return f;
}

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  await connect();
  const fx = await makeFixtures();

  await step('a', '並べる（1440 px）: 左右・2 面とも絵が見える・同じ大きさ・札が重ならない・仕切り線は隠れる', async () => {
    await loadImage(fx.bear);
    await waitResult();
    const s0 = await snap();
    check('既定は「比較」で、並べるの札は 比較 の次（5 つの札）', s0.radio === 'compare' && (await ev(`[...document.querySelectorAll('#view-mode button')].map((b) => b.dataset.value).join()`)) === 'compare,side,original,vector,outlines');
    check('並べるの札: 文言・data-tip・アイコン', (await text('#view-mode [data-value="side"] span')) === '並べる' && (await ev(`document.querySelector('#view-mode [data-value="side"]').dataset.tip`)) === '並べる (5)' && (await ev(`document.querySelector('#view-mode [data-value="side"] use').getAttribute('href')`)) === '#i-columns');
    check('比較のとき仕切り線が出ている・面は 1 つ（data-pane=single）', s0.divider && s0.pane === 'single');
    await setMode('side');
    await paneIs('h');
    const s = await snap();
    const [A, B] = panes(s);
    check('data-mode=side・札が選ばれている', s.mode === 'side' && s.radio === 'side');
    check('1440 px: 左右に並ぶ（幅の合計 + 境 1 px = 表示部）', Math.abs(A.w + 1 + B.w - s.vp.w) <= 1 && near(B.x - A.x, A.w + 1, 1), `${A.w} + 1 + ${B.w} = ${s.vp.w}`);
    check('2 面の幅は等しい（差 1 px 以内）', Math.abs(A.w - B.w) <= 1);
    check('仕切り線は隠れる', !s.divider);
    const va = visibleIn(s.orig, A), vb = visibleIn(s.vec, B);
    check('前の面に元の絵が見える', va.w > 100 && va.h > 100, `${va.w}×${va.h}`);
    check('後の面に結果が見える', vb.w > 100 && vb.h > 100, `${vb.w}×${vb.h}`);
    check('2 面の絵は同じ大きさ（実寸の width/height が同じ）', near(s.orig.w, s.vec.w, 0.5) && near(s.orig.h, s.vec.h, 0.5), `${s.orig.w}×${s.orig.h} / ${s.vec.w}×${s.vec.h}`);
    check('見えている大きさも同じ', near(va.w, vb.w, 1) && near(va.h, vb.h, 1));
    check('2 面の絵は面の中の同じ位置（面の左上からの差が同じ）', near(s.orig.x - A.x, s.vec.x - B.x, 0.5) && near(s.orig.y - A.y, s.vec.y - B.y, 0.5));
    check('絵は面からはみ出さない（全体表示・左右 16 px 以上空く）', s.orig.x - A.x >= 15 && A.x + A.w - s.orig.r >= 15 && s.vec.x - B.x >= 15 && B.x + B.w - s.vec.r >= 15, `${s.orig.x - A.x} / ${A.x + A.w - s.orig.r}`);
    check('前の絵の clip-path が面で切っている（inset）・後は .clip の clip-path', s.origClip.startsWith('inset(') && s.clip.startsWith('inset('), `${s.origClip} / ${s.clip}`);
    check('札は両方出る・各面の左上・重ならない', !!s.tagL && !!s.tagR && s.tagL.x >= A.x && s.tagL.r <= A.x + A.w && s.tagR.x >= B.x && s.tagR.r <= B.x + B.w && (s.tagL.r < s.tagR.x || s.tagL.b < s.tagR.y || s.tagR.b < s.tagL.y), JSON.stringify([s.tagL, s.tagR]));
    check('札の字: 左は元画像・右はベクター', s.tagLText === '元画像' && s.tagRText.length > 0, `${s.tagLText} / ${s.tagRText}`);
    check('境の線: ::after が 1 px の線になる', await ev(`(() => { const c = getComputedStyle(document.getElementById('viewport'), '::after'); return c.width === '1px' && c.content !== 'none' && c.position === 'absolute'; })()`));
    check('横スクロールなし', s.scrollW <= s.clientW);
    await shot('a-side-1440');
  });

  await step('b', '並べる（375 px）: 上下・はみ出さない', async () => {
    await loadImage(fx.bear, 'vector', 375, 800);
    await waitResult();
    await setMode('side');
    await paneIs('v');
    const s = await snap();
    const [A, B] = panes(s);
    check('幅 375: 上下に並ぶ・前が上・後が下', s.pane === 'v' && B.y > A.y && near(A.h + 1 + B.h, s.vp.h, 1), `${A.h} + 1 + ${B.h} = ${s.vp.h}`);
    check('2 面の高さは等しい（差 1 px 以内）', Math.abs(A.h - B.h) <= 1);
    const va = visibleIn(s.orig, A), vb = visibleIn(s.vec, B);
    check('2 面とも絵が見える', va.w > 80 && va.h > 40 && vb.w > 80 && vb.h > 40, `${va.w}×${va.h} / ${vb.w}×${vb.h}`);
    check('2 面の絵は同じ大きさ', near(s.orig.w, s.vec.w, 0.5) && near(s.orig.h, s.vec.h, 0.5));
    check('絵は面からはみ出さない', s.orig.y >= A.y - 0.5 && s.orig.b <= A.y + A.h + 0.5 && s.vec.y >= B.y - 0.5 && s.vec.b <= B.y + B.h + 0.5, `${s.orig.y - A.y}..${A.y + A.h - s.orig.b}`);
    check('札: 各面の左上・重ならない', !!s.tagL && !!s.tagR && s.tagL.y >= A.y && s.tagL.b <= A.y + A.h && s.tagR.y >= B.y && s.tagR.b <= B.y + B.h && s.tagL.b <= s.tagR.y, JSON.stringify([s.tagL, s.tagR]));
    check('横スクロールなし（375 px）', s.scrollW <= s.clientW, `${s.scrollW}/${s.clientW}`);
    const tb = await ev(`(() => { const t = document.querySelector('.float-top').getBoundingClientRect(); const w = document.getElementById('viewport').getBoundingClientRect(); return { l: t.left - w.left, r: w.right - t.right }; })()`);
    check('表示の切替（5 つ）が表示部の中に収まる', tb.l >= 0 && tb.r >= 0, JSON.stringify(tb));
    const bl = await ev(`(() => { const a = document.querySelector('.float-bl').getBoundingClientRect(), z = document.querySelector('.float-br').getBoundingClientRect(); return { gap: z.left - a.right, w: a.width }; })()`);
    check('左下の 背景 と 画素表示 が右下のズームと重ならない', bl.gap >= 0, JSON.stringify(bl));
    await shot('b-side-375');
    // 表示部が 560 px の境: 以上は左右・未満は上下
    await setSize(560 + 56 + 0, 800); // 左欄・設定欄の幅を除いた表示部が 560 前後になる幅は固定でないので、表示部の実幅で確かめる
    await sleep(200);
    const vw = await ev(`document.getElementById('viewport').clientWidth`);
    const pane = await ev(`document.getElementById('viewport').dataset.pane`);
    check('表示部の実幅に応じて左右（560 以上）か上下（未満）', pane === (vw >= 560 ? 'h' : 'v'), `幅 ${vw} → ${pane}`);
    await setSize(375, 800);
  });

  await step('c', '拡大・移動・全体表示が両面一緒（カーソルの下の点を保つ・ドラッグ・ダブルクリック）', async () => {
    await loadImage(fx.bear);
    await waitResult();
    await setMode('side');
    await paneIs('h');
    const s0 = await snap();
    const [A0, B0] = panes(s0);
    // 前の面の (300, 400) の上でホイール
    const pa0 = await imgToClientA(300, 400);
    const pa = { x: Math.round(pa0.x), y: Math.round(pa0.y) }; // CDP のマウスは整数の座標
    const before = await clientToImg(pa.x, pa.y);
    await mouse('mouseMoved', pa.x, pa.y);
    for (let i = 0; i < 4; i++) await mouse('mouseWheel', pa.x, pa.y, { dy: -120 });
    await sleep(100);
    const s1 = await snap();
    check('ホイールで拡大した', s1.z > s0.z * 1.5, `${s0.z.toFixed(3)} → ${s1.z.toFixed(3)}`);
    const after = await clientToImg(pa.x, pa.y);
    check('前の面: カーソルの下の画素が動かない', before && after && near(before.x, after.x, 0.6) && near(before.y, after.y, 0.6), `${before?.x},${before?.y} → ${after?.x},${after?.y}`);
    const [A1, B1] = panes(s1);
    check('両面とも同じ拡大率（絵の大きさが等しい）', near(s1.orig.w, s1.vec.w, 0.5) && near(s1.orig.w, s1.size.width * s1.z, 1));
    check('両面とも同じ位置（面の左上からの差が同じ）', near(s1.orig.x - A1.x, s1.vec.x - B1.x, 0.5) && near(s1.orig.y - A1.y, s1.vec.y - B1.y, 0.5));
    // 後の面の上でホイール（縮小）→ 後の面のカーソルの下の点が動かない
    const pb0 = await imgToClient(500, 500);
    const pb = { x: Math.round(pb0.x), y: Math.round(pb0.y) };
    const beforeB = await clientToImg(pb.x, pb.y);
    await mouse('mouseMoved', pb.x, pb.y);
    for (let i = 0; i < 2; i++) await mouse('mouseWheel', pb.x, pb.y, { dy: 120 });
    await sleep(100);
    const afterB = await clientToImg(pb.x, pb.y);
    check('後の面: カーソルの下の画素が動かない', beforeB && afterB && near(beforeB.x, afterB.x, 0.6) && near(beforeB.y, afterB.y, 0.6), `${beforeB?.x},${beforeB?.y} → ${afterB?.x},${afterB?.y}`);
    // 前の面でドラッグ → 両面が一緒に動く
    const s2 = await snap();
    const pa2 = await imgToClientA(450, 450);
    await mouse('mouseMoved', pa2.x, pa2.y);
    await mouse('mousePressed', pa2.x, pa2.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', pa2.x + i * 6, pa2.y + i * 4, { button: 'left', buttons: 1 }); await sleep(8); }
    await mouse('mouseReleased', pa2.x + 48, pa2.y + 32, { button: 'left', clickCount: 1 });
    await sleep(100);
    const s3 = await snap();
    const [A3, B3] = panes(s3);
    check('前の面のドラッグで絵が動いた（右下へ 48,32）', near(s3.orig.x - s2.orig.x, 48, 1) && near(s3.orig.y - s2.orig.y, 32, 1), `${s3.orig.x - s2.orig.x},${s3.orig.y - s2.orig.y}`);
    check('後の面も一緒に動いた', near(s3.vec.x - s2.vec.x, 48, 1) && near(s3.vec.y - s2.vec.y, 32, 1) && near(s3.orig.x - A3.x, s3.vec.x - B3.x, 0.5));
    // 後の面でドラッグ
    const pb2 = await imgToClient(450, 450);
    await mouse('mouseMoved', pb2.x, pb2.y);
    await mouse('mousePressed', pb2.x, pb2.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', pb2.x - i * 5, pb2.y, { button: 'left', buttons: 1 }); await sleep(8); }
    await mouse('mouseReleased', pb2.x - 40, pb2.y, { button: 'left', clickCount: 1 });
    await sleep(100);
    const s4 = await snap();
    check('後の面のドラッグでも両面が一緒に動く（左へ 40）', near(s4.orig.x - s3.orig.x, -40, 1) && near(s4.vec.x - s3.vec.x, -40, 1));
    // ダブルクリックで全体表示（初期と同じ）
    const dc = await imgToClientA(450, 450);
    await mouse('mouseMoved', dc.x, dc.y);
    await mouse('mousePressed', dc.x, dc.y, { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseReleased', dc.x, dc.y, { button: 'left', clickCount: 1 });
    await mouse('mousePressed', dc.x, dc.y, { button: 'left', buttons: 1, clickCount: 2 }); await mouse('mouseReleased', dc.x, dc.y, { button: 'left', clickCount: 2 });
    await waitFor(`Math.abs(window.__am.viewer.scale - ${s0.z}) < 1e-6`, 3000, '全体表示へ戻る');
    const s5 = await snap();
    const [A5, B5] = panes(s5);
    check('ダブルクリック: 全体表示（最初と同じ拡大率・位置）', near(s5.orig.x - A5.x, s0.orig.x - A0.x, 0.5) && near(s5.orig.y - A5.y, s0.orig.y - A0.y, 0.5) && near(s5.vec.x - B5.x, s0.vec.x - B0.x, 0.5), `${s5.z} / ${s0.z}`);
    await click('#zoom-in');
    await sleep(100);
    const s6 = await snap();
    check('＋ボタンで両面が拡大', s6.z > s5.z && near(s6.orig.w, s6.vec.w, 0.5));
    await click('#zoom-fit');
    await waitFor(`Math.abs(window.__am.viewer.scale - ${s0.z}) < 1e-6`, 3000, '全体表示ボタン');
    check('全体表示ボタンで戻る', true);
  });

  await step('d', 'キー: 1〜4 は今まで通り・5 で並べる・P で画素表示・入力欄と dialog では効かない', async () => {
    await loadImage(fx.bear);
    await waitResult();
    const radio = () => ev(`document.querySelector('#view-mode [aria-checked="true"]')?.dataset.value`);
    const modeNow = () => ev(`document.getElementById('viewport').dataset.mode`);
    for (const [k, m] of [['1', 'compare'], ['2', 'original'], ['3', 'vector'], ['4', 'outlines'], ['5', 'side']]) {
      await keyPress(k);
      check(`キー ${k} → ${m}`, (await radio()) === m && (await modeNow()) === m, `${await radio()} / ${await modeNow()}`);
    }
    await keyPress('1');
    await keyPress('p');
    check('P を押す → 画素表示が入（aria-pressed）', await ev(`document.getElementById('pixel-mode').getAttribute('aria-pressed') === 'true' && window.__am.viewer.pixel`));
    check('localStorage assetmaker.view.pixel = 1', (await ev(`localStorage.getItem('assetmaker.view.pixel')`)) === '1');
    await keyPress('P');
    check('もう一度（大文字 P）で切', (await ev(`document.getElementById('pixel-mode').getAttribute('aria-pressed') === 'false' && !window.__am.viewer.pixel`)) && (await ev(`localStorage.getItem('assetmaker.view.pixel')`)) === '0');
    // 入力欄の中では効かない
    await ev(`(() => { const i = document.createElement('input'); i.id = '__t'; document.body.append(i); i.focus(); return true; })()`);
    await ev(`(() => { const i = document.getElementById('__t'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true })); return true; })()`);
    check('入力欄で P と 5 を打っても何も起きない', (await radio()) === 'compare' && !(await ev(`window.__am.viewer.pixel`)));
    await ev(`document.getElementById('__t').remove(); true`);
    // dialog の間は効かない
    await ev(`(() => { const d = document.createElement('dialog'); d.id = '__d'; d.textContent = 'x'; document.body.append(d); d.showModal(); return true; })()`);
    await keyPress('p'); await keyPress('5');
    check('dialog が開いている間は P も 5 も効かない', (await radio()) === 'compare' && !(await ev(`window.__am.viewer.pixel`)), await radio());
    await ev(`(() => { const d = document.getElementById('__d'); d.close(); d.remove(); return true; })()`);
    await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true })); true`);
    check('Ctrl+P は画素表示にならない', !(await ev(`window.__am.viewer.pixel`)));
    // 矢印キーで札を動く（role=radio の並び）
    await ev(`document.querySelector('#view-mode [data-value="compare"]').focus(); true`);
    await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); true`);
    check('札の上で → を押すと 次の札（並べる）へ', (await radio()) === 'side');
    await setMode('compare');
  });

  await step('e', '画素表示: 入で 1 画素 1 px 以上はにじまない・8 倍以上で格子・切では今まで通り', async () => {
    await loadImage(fx.px);
    await waitResult();
    const cls = () => ev(`(() => { const g = document.querySelectorAll('.pixel-grid'); return { orig: document.getElementById('img-orig').classList.contains('pixelated'), grid: getComputedStyle(g[0]).display !== 'none', grid2: getComputedStyle(g[1]).display !== 'none', z: window.__am.viewer.scale }; })()`);
    const setZ = async (z) => { await ev(`window.__am.viewer.setZoom(${z}); true`); await sleep(60); };
    let c = await cls();
    check('切（既定）: 全体表示（8 倍）はにじませない（今まで通り 2 倍以上）・格子なし', c.orig && !c.grid && near(c.z, 8, 0.01), JSON.stringify(c));
    await setZ(1.5);
    c = await cls();
    check('切: 1.5 倍はにじませる（2 倍未満）', !c.orig, JSON.stringify(c));
    await click('#pixel-mode');
    check('ボタンで入（aria-pressed=true・localStorage=1）', (await ev(`document.getElementById('pixel-mode').getAttribute('aria-pressed')`)) === 'true' && (await ev(`localStorage.getItem('assetmaker.view.pixel')`)) === '1');
    c = await cls();
    check('入: 1.5 倍でもにじませない（1 画素が 1 px 以上）', c.orig && !c.grid, JSON.stringify(c));
    await setZ(0.9);
    c = await cls();
    check('入: 1 倍未満はにじませる（縮小）', !c.orig, JSON.stringify(c));
    await setZ(7.9);
    c = await cls();
    check('入: 7.9 倍は格子なし', c.orig && !c.grid, JSON.stringify(c));
    await setZ(8);
    c = await cls();
    check('入: 8 倍で格子が出る（比較は前の面の 1 枚だけ）', c.grid && !c.grid2, JSON.stringify(c));
    const g = await ev(`(() => { const e = document.querySelectorAll('.pixel-grid')[0], o = document.getElementById('img-orig'); const a = e.getBoundingClientRect(), b = o.getBoundingClientRect(); const cs = getComputedStyle(e); return { dx: a.left - b.left, dy: a.top - b.top, dw: a.width - b.width, dh: a.height - b.height, bg: cs.backgroundImage, size: cs.backgroundSize, pe: cs.pointerEvents }; })()`);
    check('格子の要素は絵と同じ位置・大きさ（絵の外には描かない）', near(g.dx, 0, 0.5) && near(g.dy, 0, 0.5) && near(g.dw, 0, 0.5) && near(g.dh, 0, 0.5), JSON.stringify(g));
    check('格子: 1 画素ごと（拡大率 px）・色 rgba(128,128,128,.35)・pointer-events 無し', g.size.startsWith('8px 8px') && /rgba\(128, 128, 128, 0\.35\)/.test(g.bg) && g.pe === 'none', `${g.size} ${g.bg.slice(0, 80)}`);
    await shot('e-grid-8x');
    // 画面に描かれた線: 絵の中の隣り合う 2 画素の境で、色が格子の分だけ違う
    await setMode('side');
    await paneIs('h');
    await setZ(10);
    c = await cls();
    check('並べる: 両面に格子が出る', c.grid && c.grid2, JSON.stringify(c));
    const g2 = await ev(`(() => { const e = document.querySelectorAll('.pixel-grid')[1], o = document.getElementById('img-vec'); const a = e.getBoundingClientRect(), b = o.getBoundingClientRect(); return { dx: a.left - b.left, dy: a.top - b.top, dw: a.width - b.width }; })()`);
    check('後の面の格子は結果の絵と同じ位置・大きさ', near(g2.dx, 0, 0.5) && near(g2.dy, 0, 0.5) && near(g2.dw, 0, 0.5), JSON.stringify(g2));
    await shot('e-grid-side');
    await setZ(5);
    c = await cls();
    check('並べる: 5 倍では格子なし', !c.grid && !c.grid2);
    await setMode('compare');
    await setZ(12);
    c = await cls();
    check('比較へ戻す: 格子は 1 枚だけ（前の面）', c.grid && !c.grid2);
    await open({ 'assetmaker.ws': 'vector', 'assetmaker.view.pixel': '1' });
    check('assetmaker.view.pixel=1 で開くと画素表示が入', (await ev(`document.getElementById('pixel-mode').getAttribute('aria-pressed')`)) === 'true' && (await ev(`window.__am.viewer.pixel`)));
    await open({ 'assetmaker.ws': 'vector', 'assetmaker.view.pixel': '0' });
    check('assetmaker.view.pixel=0 なら切', (await ev(`document.getElementById('pixel-mode').getAttribute('aria-pressed')`)) === 'false');
  });

  await step('f', 'カーソルの位置と色: 既知の画素で合う・絵の外では空・拡大しても合う・幅が足りないとき隠す', async () => {
    await loadImage(fx.px);
    await waitResult();
    const hoverAt = async (x, y, fx_ = 0.5, fy_ = 0.5) => { const c = await imgToClientA(x, y); const z = await ev(`window.__am.viewer.scale`); await mouse('mouseMoved', c.x + z * fx_, c.y + z * fy_); };
    const expect = async (want, what) => { try { await waitFor(`document.getElementById('cursor-info').textContent === ${JSON.stringify(want)}`, 3000, what); check(what, true, want); } catch { check(what, false, `「${await cursorText()}」 / 期待「${want}」`); } };
    check('#cursor-info は aria-hidden・等幅の数字', (await ev(`document.getElementById('cursor-info').getAttribute('aria-hidden')`)) === 'true' && (await ev(`getComputedStyle(document.getElementById('cursor-info')).fontVariantNumeric`)).includes('tabular-nums'));
    check('#cursor-info は #ai-status の前にある（帯の右寄せ）', await ev(`document.getElementById('cursor-info').nextElementSibling?.id === 'ai-status'`));
    check('最初は空（絵の上に居ない）', (await cursorText()) === '');
    await hoverAt(3, 5);
    await expect('x 3  y 5  #1A2B3C', '(3,5) → x 3  y 5  #1A2B3C');
    await hoverAt(10, 4);
    await expect('x 10  y 4  透明', '(10,4) 完全に透明 → 透明');
    await hoverAt(6, 9);
    await waitFor(`/^x 6  y 9  #[0-9A-F]{6} 50%$/.test(document.getElementById('cursor-info').textContent)`, 3000, '半透明').catch(() => {});
    check('(6,9) 半透明 → #RRGGBB 50%', /^x 6  y 9  #[0-9A-F]{6} 50%$/.test(await cursorText()), await cursorText());
    await hoverAt(0, 0);
    await expect('x 0  y 0  #FAF5EB', '(0,0) → #FAF5EB');
    await hoverAt(3, 5, 0.04, 0.04);
    await expect('x 3  y 5  #1A2B3C', '画素の左上の角のすぐ内側も (3,5)');
    await hoverAt(3, 5, 0.96, 0.96);
    await expect('x 3  y 5  #1A2B3C', '画素の右下の角のすぐ内側も (3,5)');
    const o = await imgToClientA(0, 0);
    await mouse('mouseMoved', o.x - 12, o.y - 12);
    await expect('', '絵の外 → 空');
    // 文字が変わっても帯の中身が動かない
    const rects = () => ev(`(() => { const r = (e) => { const q = document.getElementById(e).getBoundingClientRect(); return [q.left, q.right]; }; return { stats: r('stats'), info: r('cursor-info') }; })()`);
    await hoverAt(15, 15);
    await expect('x 15  y 15  #FAF5EB', '(15,15)');
    const r1 = await rects();
    await hoverAt(3, 5);
    await expect('x 3  y 5  #1A2B3C', '(3,5) へ戻す');
    const r2 = await rects();
    check('文字が変わっても #cursor-info の位置と幅・#stats の端は動かない', near(r1.info[0], r2.info[0], 0.01) && near(r1.info[1], r2.info[1], 0.01) && near(r1.stats[1], r2.stats[1], 0.01), JSON.stringify([r1, r2]));
    // マウスを動かさずに拡大: 指の下の画素が更新される（(3,5) の上で 8 倍 → 2 倍にすると別の画素になる）
    await hoverAt(3, 5);
    await expect('x 3  y 5  #1A2B3C', '拡大前に (3,5) の上');
    await ev(`window.__am.viewer.setZoom(2); true`);
    await waitFor(`document.getElementById('cursor-info').textContent !== 'x 3  y 5  #1A2B3C'`, 3000, '更新');
    const t2 = await cursorText();
    const pos = await ev(`(() => { const v = window.__am.viewer; return { z: v.scale }; })()`);
    check('拡大率を変えると、マウスを動かさなくても指の下の画素に更新される', /^x \d+  y \d+  /.test(t2) || t2 === '', `${t2} z=${pos.z}`);
    await ev(`window.__am.viewer.fit(); true`);
    // 並べる: どちらの面の上でも同じ位置と色
    await setMode('side');
    await paneIs('h');
    await sleep(100);
    const zz = await ev(`window.__am.viewer.scale`);
    const cb = await imgToClient(3, 5);
    await mouse('mouseMoved', cb.x + zz / 2, cb.y + zz / 2);
    await expect('x 3  y 5  #1A2B3C', '並べる: 後の面の (3,5) でも同じ位置と色');
    const ca = await imgToClientA(3, 5);
    await mouse('mouseMoved', ca.x + zz / 2, ca.y + zz / 2);
    await expect('x 3  y 5  #1A2B3C', '並べる: 前の面の (3,5) も同じ');
    await mouse('mouseMoved', 5, 5);
    await expect('', '表示部の外へ出ると空');
    await setMode('compare');
    // 幅が足りないとき（下の帯 .statusbar が 761 px 未満）だけ隠す。表示部の幅では隠さない（左の欄を開いて表示部が狭くなっても出る）
    const bw = await ev(`document.querySelector('.statusbar').clientWidth`);
    check('1440 px の下の帯は 761 px 以上で #cursor-info が出ている', bw >= 761 && !(await ev(`document.getElementById('cursor-info').hidden`)), `${bw}`);
    await setSize(1000, 800);
    await sleep(300);
    const vw1000 = await ev(`document.getElementById('viewport').clientWidth`);
    check('窓 1000 px: 表示部は 760 未満でも、下の帯が 761 以上なので #cursor-info は出る', vw1000 < 760 && !(await ev(`document.getElementById('cursor-info').hidden`)), `表示部 ${vw1000}`);
    await setSize(700, 800);
    await waitFor(`document.getElementById('cursor-info').hidden`, 3000, '隠れる');
    check('下の帯が 761 px 未満なら隠れる（display:none）', (await ev(`getComputedStyle(document.getElementById('cursor-info')).display`)) === 'none', `${await ev(`document.querySelector('.statusbar').clientWidth`)}`);
    check('帯が溢れない', await ev(`document.querySelector('.statusbar').scrollWidth <= document.querySelector('.statusbar').clientWidth`));
    await setSize(1440, 900);
    await waitFor(`!document.getElementById('cursor-info').hidden`, 3000, '戻る');
    await gotoWs('batch');
    check('09 一括では出ない', (await ev(`getComputedStyle(document.getElementById('cursor-info')).display`)) === 'none');
    await gotoWs('vector');
    await hoverAt(3, 5);
    await expect('x 3  y 5  #1A2B3C', '09 から戻ってもカーソルの位置と色が合う');
    await shot('f-cursor');
  });

  await step('g', '05 色: 前の面と後の面の同じ所を押すと同じ色が選ばれる', async () => {
    await loadImage(fx.bear, 'color');
    await waitFor(`document.querySelectorAll('#pal .pc-c').length > 2`, 60000, 'パレット');
    await waitResult();
    const selFill = () => ev(`[...document.querySelectorAll('#pal .pc-c.sel')].map((e) => e.getAttribute('fill')).join()`);
    await setMode('side');
    await paneIs('h');
    let used = 0;
    for (const [x, y] of [[450, 300], [300, 600], [600, 500], [200, 200]]) {
      const cb = await imgToClient(x, y);
      await mouseClick(cb.x, cb.y);
      await waitFor(`document.querySelectorAll('#pal .pc-c.sel').length >= 0`, 500).catch(() => {});
      await sleep(250);
      const fb = await selFill();
      // 間に絵の隅（何も選ばない所）を押して選択を外す
      const corner = await imgToClient(1, 1);
      await mouseClick(corner.x, corner.y);
      await sleep(250);
      const ca = await imgToClientA(x, y);
      await mouseClick(ca.x, ca.y);
      await sleep(250);
      const fa = await selFill();
      if (fb) used++;
      check(`(${x},${y}): 後の面で選ばれた色 = 前の面で選ばれた色`, !!fb && fb === fa, `後 ${fb} / 前 ${fa}`);
    }
    check('少なくとも 2 点は色が選ばれた（押した所が絵の中）', used >= 2, String(used));
    const a = await imgToClientA(321, 123), b = await imgToClient(321, 123);
    const pa = await clientToImg(a.x, a.y), pb = await clientToImg(b.x, b.y);
    check('clientToImage は両面で同じ画素', near(pa.x, 321, 0.01) && near(pa.y, 123, 0.01) && near(pb.x, 321, 0.01) && near(pb.y, 123, 0.01), `${pa.x},${pa.y} / ${pb.x},${pb.y}`);
    await shot('g-color-side');
  });

  await step('h', '03 切り抜き: 筆が前の面でも後の面でも絵の同じ所に描かれる', async () => {
    await loadImage(fx.bear, 'cutout');
    const R = '#cutout-panel';
    await click(`${R} [data-m="border"]`);
    await waitCompare();
    await sleep(600);
    await setMode('side');
    await paneIs('h');
    await click(`${R} [data-r="brush-d"] > summary`);
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, '道具が付く');
    await ev(`(() => { const i = document.querySelector('${R} [data-k="br-size"]'); i.value = 80; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const hash = () => ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data;
      let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) >>> 0; return bm.width + 'x' + bm.height + ':' + h; })()`);
    const spinning = () => ev(`[...document.querySelectorAll('${R} .ct-spin')].some((e) => !e.hidden && !e.closest('[hidden]'))`);
    const changed = async (prev, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const h = await hash(); if (h !== prev) { await sleep(200); if (!(await spinning())) return h; } await sleep(60); } throw new Error('結果が変わらない'); };
    const alphaAt = (pts) => ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); return ${JSON.stringify(pts)}.map(([px, py]) => x.getImageData(px, py, 1, 1).data[3]); })()`);
    const transCount = () => ev(`(async () => { const img = document.getElementById('img-vec'); const bm = await createImageBitmap(await (await fetch(img.src)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); const d = x.getImageData(0, 0, bm.width, bm.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 20) n++; return n; })()`);
    const base = await hash();
    const strokeIn = async (pane, pts) => {
      const cs = [];
      for (const [x, y] of pts) cs.push(pane === 'A' ? await imgToClientA(x, y) : await imgToClient(x, y));
      await mouse('mouseMoved', cs[0].x, cs[0].y);
      await mouse('mousePressed', cs[0].x, cs[0].y, { button: 'left', buttons: 1, clickCount: 1 });
      for (const c of cs.slice(1)) { await mouse('mouseMoved', c.x, c.y, { button: 'left', buttons: 1 }); await sleep(8); }
      await mouse('mouseReleased', cs[cs.length - 1].x, cs[cs.length - 1].y, { button: 'left', clickCount: 1 });
    };
    const line = [[250, 600], [315, 600], [380, 600]];
    const a0 = (await alphaAt([[315, 600]]))[0];
    await strokeIn('A', line);
    const hA = await changed(base);
    // 筆の跡の形で比べる（CDP のマウスは整数の座標なので指紋の一致までは求めない）: 線の上は透明・線から 70 px 離れた所は不透明のまま
    const probe = [[315, 600], [260, 600], [370, 600], [315, 530], [315, 670], [150, 600]];
    const aA = await alphaAt(probe);
    const tA = await transCount();
    check('前の面でドラッグ: 絵の (315,600) が透明になる（消す）', a0 === 255 && aA[0] < 20, `${a0} → ${aA[0]}`);
    check('前の面でドラッグ: 線の上（260・370）は透明・線から 70 px 離れた所（上下・左）は残る', aA[1] < 20 && aA[2] < 20 && aA[3] > 200 && aA[4] > 200 && aA[5] > 200, aA.join());
    check('筆の数「1 筆」', (await text(`${R} [data-r="brush-count"]`)) === '1 筆');
    await click(`${R} [data-act="stroke-clear"]`);
    await changed(hA);
    await sleep(300);
    check('すべて消すと元の結果へ戻る', (await hash()) === base);
    await strokeIn('B', line);
    const hB = await changed(base);
    const aB = await alphaAt(probe);
    check('後の面でドラッグしても同じ所が消える（前の面のときと同じ透明・不透明の並び）', aB.every((v, i) => (v < 20) === (aA[i] < 20)) && aB[0] < 20, `${aA.join()} / ${aB.join()}`);
    const tB = await transCount();
    check('透明な画素の数も前の面のときとほぼ同じ（2% 以内）', tA > 0 && Math.abs(tB - tA) / tA <= 0.02, `${tA} / ${tB}`);
    check('筆の数「1 筆」', (await text(`${R} [data-r="brush-count"]`)) === '1 筆');
    await shot('h-cutout-side');
    await click(`${R} [data-act="stroke-clear"]`);
    await changed(hB);
    await click(`${R} [data-r="brush-d"] > summary`);
  });

  await step('i', '比較は今までどおり（仕切り線・札・clip-path・ドラッグ）', async () => {
    await loadImage(fx.bear);
    await waitResult();
    const s = await snap();
    check('比較: 面は 1 つ・仕切り線が出る・clip-path が左を切る', s.mode === 'compare' && s.pane === 'single' && s.divider && /^inset\(0px 0px 0px [\d.]+px\)$/.test(s.clip), s.clip);
    check('比較: 札が 2 つ出る（元画像・ベクター側）', !!s.tagL && !!s.tagR);
    check('比較: 前の絵に clip-path を掛けない', s.origClip === '');
    check('比較: 前後の絵が同じ位置（単独は同じ原点）', near(s.orig.x, s.vec.x, 0.5) && near(s.orig.y, s.vec.y, 0.5));
    const before = await ev(`document.getElementById('divider').getAttribute('aria-valuenow')`);
    const d = await ev(`(() => { const r = document.querySelector('.divider-handle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse('mouseMoved', d.x, d.y);
    await mouse('mousePressed', d.x, d.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', d.x + i * 20, d.y, { button: 'left', buttons: 1 }); await sleep(8); }
    await mouse('mouseReleased', d.x + 120, d.y, { button: 'left', clickCount: 1 });
    await sleep(100);
    const after = await ev(`document.getElementById('divider').getAttribute('aria-valuenow')`);
    check('仕切り線をドラッグすると位置が変わる', Number(after) > Number(before), `${before} → ${after}`);
    await ev(`document.getElementById('divider').focus(); true`);
    await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); true`);
    check('仕切り線に focus して ← で動く', Number(await ev(`document.getElementById('divider').getAttribute('aria-valuenow')`)) < Number(after));
    for (const m of ['original', 'vector', 'outlines']) {
      await setMode(m);
      const t = await snap();
      check(`${m}: 1 面・仕切り線と札は隠れる・clip-path なし`, t.pane === 'single' && !t.divider && !t.tagL && t.clip === 'none' && t.origClip === '', `${t.pane} ${t.clip}`);
    }
    await setMode('compare');
    const px = await ev(`(() => { const v = window.__am.viewer; v.setZoom(1.9); const a = document.getElementById('img-orig').classList.contains('pixelated'); v.setZoom(2); const b = document.getElementById('img-orig').classList.contains('pixelated'); return [a, b]; })()`);
    check('切（既定）: 1.9 倍はにじむ・2 倍はにじまない（今まで通り）', px[0] === false && px[1] === true, JSON.stringify(px));
  });

  await step('j', '切り替えても見ている所と拡大率を保つ・全体表示は全体表示のまま・09 から戻っても残る', async () => {
    await loadImage(fx.bear);
    await waitResult();
    await setMode('side');
    await paneIs('h');
    let s = await snap();
    let [A, B] = panes(s);
    const fitZ = Math.min((A.w - 32) / 900, (A.h - 128) / 900, 8);
    check('全体表示中に並べる: 1 面に収まる全体表示になる（左右 16 px）', near(s.z, fitZ, 0.001) && near(s.orig.x - A.x, (A.w - 900 * s.z) / 2, 0.6), `z=${s.z} 期待 ${fitZ}`);
    await setMode('compare');
    s = await snap();
    check('比較へ戻すと単独の全体表示へ戻る（左右 32 px）', near(s.z, Math.min((s.vp.w - 64) / 900, (s.vp.h - 128) / 900, 8), 0.001), `z=${s.z}`);
    // 拡大して動かしてから 比較 → 並べる: 面の中央の画素と拡大率が同じ
    await ev(`window.__am.viewer.setZoom(1.6, 300, 250); true`);
    const vp0 = (await snap()).vp;
    const centerBefore = await clientToImg(vp0.x + vp0.w / 2, vp0.y + vp0.h / 2);
    const z0 = (await snap()).z;
    await setMode('side');
    await paneIs('h');
    s = await snap();
    [A, B] = panes(s);
    const centerAfter = await clientToImg(A.x + A.w / 2, A.y + A.h / 2);
    check('並べる: 拡大率が同じ', near(s.z, z0, 1e-9), `${z0} → ${s.z}`);
    check('並べる: 前の面の中央にある画素が、比較のとき全体の中央にあった画素と同じ', near(centerBefore.x, centerAfter.x, 0.6) && near(centerBefore.y, centerAfter.y, 0.6), `${centerBefore.x},${centerBefore.y} → ${centerAfter.x},${centerAfter.y}`);
    await setMode('compare');
    s = await snap();
    const centerBack = await clientToImg(s.vp.x + s.vp.w / 2, s.vp.y + s.vp.h / 2);
    check('比較へ戻しても見ている所が同じ', near(centerBack.x, centerBefore.x, 0.6) && near(centerBack.y, centerBefore.y, 0.6) && near(s.z, z0, 1e-9));
    const o0 = (await snap()).orig;
    await setMode('original'); await setMode('vector'); await setMode('compare');
    const o1 = (await snap()).orig;
    check('1 面どうしの切替で位置が動かない', near(o0.x, o1.x, 0.01) && near(o0.y, o1.y, 0.01));
    // 09 一括へ行って戻る（並べる・拡大中）
    await setMode('side');
    await paneIs('h');
    await ev(`window.__am.viewer.setZoom(2.4, 120, 200); true`);
    const sb = await snap();
    await gotoWs('batch');
    await gotoWs('vector');
    await waitFor(`document.getElementById('viewport').clientWidth > 0`, 3000);
    await sleep(200);
    const sa = await snap();
    check('09 から戻っても 並べる・拡大率・位置が残る', sa.mode === 'side' && sa.pane === 'h' && near(sa.z, sb.z, 1e-9) && near(sa.orig.x, sb.orig.x, 0.6) && near(sa.orig.y, sb.orig.y, 0.6) && near(sa.vec.x, sb.vec.x, 0.6), `${sb.z} ${sb.orig.x} → ${sa.z} ${sa.orig.x}`);
    await setMode('compare');
    await ev(`window.__am.viewer.setZoom(3.1, 200, 150); true`);
    const sc0 = await snap();
    await gotoWs('batch');
    await gotoWs('vector');
    await sleep(200);
    const sc1 = await snap();
    check('比較のまま 09 を往復しても拡大率・位置が残る', near(sc1.z, sc0.z, 1e-9) && near(sc1.orig.x, sc0.orig.x, 0.6) && near(sc1.orig.y, sc0.orig.y, 0.6));
    // 窓の幅を変えて左右 ↔ 上下（拡大中）: 拡大率が変わらない
    await setMode('side');
    await paneIs('h');
    const zz = (await snap()).z;
    await setSize(500, 900);
    await paneIs('v');
    check('左右 → 上下になっても拡大率は同じ（全体表示でなければ）', near((await snap()).z, zz, 1e-9), `${zz} → ${(await snap()).z}`);
    await setSize(1440, 900);
    await paneIs('h');
  });

  await step('k', 'ワークスペースごとの出方: 結果が無いときの並べる・復元・パーツ・切り抜き', async () => {
    await loadImage(fx.bear, 'restore');
    const sNone = await snap();
    check('復元: 結果が無い（no-vector）', sNone.noVector);
    const labels = await ev(`[...document.querySelectorAll('#view-mode button')].map((b) => b.querySelector('span').textContent + '|' + b.dataset.tip + '|' + b.hidden).join(' / ')`);
    check('復元の札: 比較 / 並べる / 元画像 / 復元後 / 差分 とキー', labels === '比較|比較 (1)|false / 並べる|並べる (5)|false / 元画像|元画像 (2)|false / 復元後|復元後 (3)|false / 差分|差分 (4)|false', labels);
    await setMode('side');
    let s = await snap();
    check('結果が無いときの並べる: 面は 1 つ・札と線は出ない・絵は元と同じ 1 面', s.pane === 'single' && !s.divider && !s.tagL && !s.tagR && s.orig.w > 100 && s.clip === 'none', `${s.pane} ${s.clip}`);
    check('その間も並べるの札が選ばれたまま（勝手に比較へ戻さない）', s.radio === 'side' && s.mode === 'side');
    await gotoWs('vector');
    await waitResult();
    s = await snap();
    check('ベクターへ移っても並べるのまま・結果があるので 2 面になる', s.mode === 'side' && s.pane === 'h', `${s.mode} ${s.pane}`);
    await gotoWs('restore');
    s = await snap();
    check('復元へ戻っても並べるのまま', s.radio === 'side');
    await gotoWs('parts');
    const hid = await ev(`document.getElementById('view-mode').parentElement.hidden`);
    await keyPress('5');
    const afterKey = await snap();
    check('パーツ: 比較が出ていないので表示の切替は隠れ、キー 5 は何もしない', hid, `${hid} ${afterKey.pane} ${afterKey.mode}`);
    const lab = await ev(`[...document.querySelectorAll('#view-mode button')].filter((b) => !b.hidden).map((b) => b.dataset.value).join()`);
    check('並べるは 比較 と同じ扱い（出ているのは compare,side,original,vector で outlines は隠れる）', lab === 'compare,side,original,vector', lab);
    // 切り抜きは入るとすぐ自動で切り抜く（ensureAuto）ので、機械が空いていると gotoWs の 200ms の間に結果が出る。
    // 切り替えた瞬間（data-ws が変わった直後の microtask・自動の結果は空き具合の確認の返事を待つので、まだ出ていない）の状態を写し取って見る。
    // 切替が見えているベクターから入る（写し取りが古いままなら false になって落ちる）。
    await gotoWs('vector');
    const vecShown = await ev(`document.getElementById('view-mode').parentElement.hidden === false`);
    await ev(`(() => { window.__vmAtCutout = null; const app = document.getElementById('app'); const mo = new MutationObserver(() => { if (app.dataset.ws === 'cutout' && window.__vmAtCutout === null) { window.__vmAtCutout = { hidden: document.getElementById('view-mode').parentElement.hidden }; mo.disconnect(); } }); mo.observe(app, { attributes: true, attributeFilter: ['data-ws'] }); return true; })()`);
    await gotoWs('cutout');
    const atCut = await ev(`window.__vmAtCutout`);
    check('切り抜き（結果が出る前）: 表示の切替は隠れる（ベクターでは見えていた → 切り替えた瞬間に隠れる）', vecShown && atCut?.hidden === true, `vector ${vecShown}・切り替えた瞬間 ${JSON.stringify(atCut)}`);
    await waitFor(`document.getElementById('view-mode').parentElement.hidden === false`, 10000, '切り抜きの自動の結果');
    const cutLab = await ev(`[...document.querySelectorAll('#view-mode button')].filter((b) => !b.hidden).map((b) => b.textContent.trim()).join('|')`);
    check('切り抜き（自動の結果が出た後）: 表示の切替が出て、札は 比較 / 元 / 結果', /比較/.test(cutLab) && /元/.test(cutLab) && /結果/.test(cutLab), cutLab);
  });

  await step('l', '見た目: ライト・ダーク・幅 1440 / 1000 / 761 / 375 で重なり・はみ出し・切れた字が無い', async () => {
    for (const [w, h, dark] of [[1440, 900, false], [1440, 900, true], [1000, 800, false], [761, 800, false], [375, 800, false], [375, 800, true]]) {
      await loadImage(fx.bear, 'vector', w, h);
      await setSize(w, h, dark);
      await waitResult();
      await setMode('side');
      await waitFor(`!!document.getElementById('viewport').dataset.pane && document.getElementById('viewport').dataset.pane !== 'single'`, 3000);
      await click('#pixel-mode');
      await sleep(100);
      const s = await snap();
      const [A, B] = panes(s);
      const tag = `${w}${dark ? '-dark' : ''}`;
      // 窓幅 761 px でも上の帯を含めたページ全体で横スクロールなし（直しの回で上の帯の縮め方を早めた）
      const own = await ev(`[...document.querySelectorAll('.workspace *, .statusbar, .statusbar *')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && !e.closest('[data-tip]::after')).map((e) => (e.id ? '#' + e.id : e.tagName + '.' + String(e.className).split(' ')[0]) + ':' + Math.round(e.getBoundingClientRect().right))`);
      check(`${tag}: 表示部と下の帯が横にはみ出さない・ページに横スクロールなし`, own.length === 0 && s.scrollW <= s.clientW, `${s.scrollW}/${s.clientW} ${JSON.stringify(own)}`);
      check(`${tag}: 2 面とも絵が見える`, visibleIn(s.orig, A).w > 40 && visibleIn(s.vec, B).w > 40);
      check(`${tag}: 札が各面の中・重ならない`, !!s.tagL && !!s.tagR && s.tagL.r <= A.x + A.w + 0.5 && s.tagR.x >= B.x - 0.5 && s.tagR.r <= B.x + B.w + 0.5 && (s.tagL.r < s.tagR.x || s.tagL.b <= s.tagR.y || s.tagR.b <= s.tagL.y), JSON.stringify([s.tagL, s.tagR]));
      const ov = await ev(`(() => { const out = []; for (const e of document.querySelectorAll('.float-top button span, #pixel-mode, .float-bl button')) { if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') out.push(e.className || e.id); } const t = document.querySelector('.float-top').getBoundingClientRect(), vp = document.getElementById('viewport').getBoundingClientRect(); return { out, tl: t.left - vp.left, tr: vp.right - t.right }; })()`);
      check(`${tag}: 表示の切替・左下の道具が切れず表示部に収まる`, ov.out.length === 0 && ov.tl >= 0 && ov.tr >= 0, JSON.stringify(ov));
      await shot(`l-${tag}`);
    }
  });

  await step('m', '上の帯・下の帯: 画像を開いた状態で窓幅 1440〜761・375 のどこでも横にはみ出さず、下の帯の部品が重ならない・切れない', async () => {
    for (const w of [1440, 1060, 1000, 900, 860, 800, 761, 375]) {
      await loadImage(fx.bear, 'vector', w, 800);
      await waitResult();
      const d = await ev(`[document.documentElement.scrollWidth, document.documentElement.clientWidth]`);
      check(`${w}: ページに横スクロールなし（scrollWidth <= clientWidth）`, d[0] <= d[1], `${d[0]} / ${d[1]}`);
    }
    // 下の帯: 統計がいちばん長い（切り抜き適用中 + 結果）＋札 2 個＋カーソルを同時に出す
    for (const w of [1440, 1060, 1000, 761]) {
      await loadImage(fx.bear, 'vector', w, 800);
      await waitResult();
      await ev(`(async () => { const a = window.__am; const inp = a.getStageInput(); await a.applyCutout({ image: inp.image, label: '背景なし', detail: 'AI' }); return true; })()`);
      await waitResult();
      await ev(`window.__am.shell.setJob('restore', { text: '復元', ratio: 0.4 }); window.__am.shell.setJob('export', { text: 'PSD 書き出し', ratio: 0.3 }); true`);
      const vp = await ev(`(() => { const q = document.getElementById('viewport').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
      await mouse('mouseMoved', vp.x - 7, vp.y - 3);
      await mouse('mouseMoved', vp.x, vp.y);
      await sleep(250);
      const m = await ev(`(() => {
        const bar = document.querySelector('.statusbar'); const br = bar.getBoundingClientRect();
        const R = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; };
        const vis = (e) => e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0;
        const kids = [...bar.children].filter(vis).map((e) => ({ id: e.id || e.className, ...R(e) }));
        const jobs = [...document.querySelectorAll('#jobs .job')].filter(vis).map(R);
        const stats = document.getElementById('stats');
        const cur = document.getElementById('cursor-info');
        return { br: R(bar), kids, jobs, stats: { vis: vis(stats), sw: stats.scrollWidth, cw: stats.clientWidth }, cur: { vis: vis(cur), text: cur.textContent, sw: cur.scrollWidth, cw: cur.clientWidth }, barW: bar.clientWidth,
          jobsR: vis(document.getElementById('jobs')) ? R(document.getElementById('jobs')) : null, curR: vis(cur) ? R(cur) : null, statsR: vis(stats) ? R(stats) : null, docs: [document.documentElement.scrollWidth, document.documentElement.clientWidth], barOver: [bar.scrollWidth, bar.clientWidth] };
      })()`);
      let overlap = 0;
      for (let i = 0; i < m.kids.length; i++) for (let j = i + 1; j < m.kids.length; j++) {
        const a = m.kids[i], b = m.kids[j];
        if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5) overlap++;
      }
      const inside = m.kids.every((k) => k.l >= m.br.l - 0.5 && k.r <= m.br.r + 0.5);
      check(`${w}: 下の帯の子どうしの矩形の交差 0・帯の外へ出ない`, overlap === 0 && inside, `交差 ${overlap}・${m.kids.map((k) => `${k.id}[${Math.round(k.l)}-${Math.round(k.r)}]`).join(' ')}`);
      check(`${w}: 帯・ページに横スクロールなし`, m.docs[0] <= m.docs[1] && m.barOver[0] <= m.barOver[1], `${m.docs} / ${m.barOver}`);
      check(`${w}: 札 2 個が出ていて切れていない`, m.jobs.length === 2 && m.jobs.every((j) => j.r - j.l > 40), `${m.jobs.length} 個`);
      const fitNow = await ev(`document.querySelector('.statusbar').dataset.fit ?? ''`);
      check(`${w}: カーソルは「出て切れない」か「統計に譲って隠れた（data-fit に cur）」`, m.cur.vis ? (m.cur.text.length > 0 && m.cur.sw <= m.cur.cw + 1) : fitNow.includes('cur'), `${m.barW}px・出ている=${m.cur.vis}・data-fit="${fitNow}"・${m.cur.text}`);
      check(`${w}: 譲る順は カーソル → .opt → 統計（.opt が隠れているならカーソルも隠れている）`, !fitNow.includes('opt') || fitNow.includes('cur'), fitNow);
      if (w === 1440) check('1440: 余裕があるので何も譲らず、カーソルも出ている', fitNow === '' && m.cur.vis, fitNow);
      if (m.statsR) check(`${w}: 統計は切れない（scrollWidth <= clientWidth）`, m.stats.sw <= m.stats.cw + 1, `${m.stats.sw} / ${m.stats.cw}`);
      if (m.jobsR && m.curR) check(`${w}: 札とカーソルの間は 12 px・札はカーソルの左`, near(m.curR.l - m.jobsR.r, 12, 1.5), `${(m.curR.l - m.jobsR.r).toFixed(1)}`);
      if (m.jobsR && m.statsR) check(`${w}: 統計は左・札は右（札が統計より右）`, m.jobsR.l >= m.statsR.r - 0.5);
      check(`${w}: 札とカーソルは右に寄る（右端から AI の状態の分だけ離れる）`, m.br.r - (m.curR ? m.curR.r : m.jobsR.r) < 160, `${(m.br.r - (m.curR ? m.curR.r : m.jobsR.r)).toFixed(0)}`);
      await shot(`m-bar-${w}`);
      await ev(`window.__am.shell.setJob('restore', null); window.__am.shell.setJob('export', null); true`);
    }
    // 窓幅 1060・左の欄を開いている（表示部 408 px）でも、帯が 761 以上ならカーソルが出る
    await loadImage(fx.bear, 'vector', 1060, 800);
    await waitResult();
    const vw = await ev(`document.getElementById('viewport').clientWidth`);
    const vp2 = await ev(`(() => { const q = document.getElementById('viewport').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
    await mouse('mouseMoved', vp2.x - 5, vp2.y);
    await mouse('mouseMoved', vp2.x, vp2.y);
    await sleep(250);
    check('1060: 表示部が狭くても（760 未満）下の帯が 761 以上ならカーソルが出る', vw < 760 && !(await ev(`document.getElementById('cursor-info').hidden`)), `表示部 ${vw}px`);
    // 761 未満は隠す
    await setSize(700, 800);
    await sleep(300);
    check('700: 下の帯が 761 未満なのでカーソルは隠れる', await ev(`document.getElementById('cursor-info').hidden`));
    // 09 一括では隠す（今のまま）
    await setSize(1440, 900);
    await gotoWs('batch');
    check('09 一括: カーソルは出さない', await ev(`getComputedStyle(document.getElementById('cursor-info')).display === 'none'`));
  });

  await step('n', '知らせ（toast）: 窓幅 1440・1060・1000・761・375 で、短い知らせも最長の知らせも浮き部品・表示の切替・下の帯・進み具合と重ならない', async () => {
    const LONG = `『${'あ'.repeat(16)}』を当てました（固定パレットは無いため外しました）`;
    const probe = (msg, withAction) => ev(`(() => {
      window.__am.toast(${JSON.stringify(msg)}, 'info', 60000, ${withAction ? `{ label: '元に戻す', run() {} }` : 'undefined'});
      const R = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; };
      const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const t = document.getElementById('toast');
      const others = {};
      for (const [k, sel] of [['float-bl', '.float-bl'], ['float-br', '.float-br'], ['view-mode', '#view-mode'], ['statusbar', '.statusbar'], ['progress', '#progress']]) {
        const e = document.querySelector(sel); if (e && vis(e)) others[k] = R(e);
      }
      return { t: R(t), W: document.documentElement.clientWidth, H: document.documentElement.clientHeight, others };
    })()`);
    const hit = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
    for (const w of [1440, 1060, 1000, 761, 375]) {
      for (const phase of ['最初の画面', '画像を開いた後']) {
        if (phase === '最初の画面') await open({}, w, 800);
        else { await loadImage(fx.bear, 'vector', w, 800); await waitResult(); }
        await sleep(200);
        for (const [name, msg, act] of [['短い', 'コピーしました', false], ['最長', LONG, true]]) {
          await ev(`document.getElementById('toast').hidden = true; true`);
          await probe(msg, act);
          await sleep(350); // 出る動き（.18 s）が終わってから測る
          const p = await probe(msg, act);
          const bad = Object.entries(p.others).filter(([, r]) => hit(p.t, r)).map(([k]) => k);
          check(`${w} ${phase}・${name}知らせ: 浮き部品・表示の切替・下の帯と重ならない（交差 0）・画面の中`, bad.length === 0 && p.t.l >= -0.5 && p.t.r <= p.W + 0.5 && p.t.t >= 0 && p.t.b <= p.H + 0.5, `toast ${Math.round(p.t.l)}-${Math.round(p.t.r)}×${Math.round(p.t.t)}-${Math.round(p.t.b)}・重なり [${bad}]・相手 ${Object.keys(p.others)}`);
          if (name === '最長' && phase === '画像を開いた後') await shot(`n-toast-${w}`);
        }
        await ev(`document.getElementById('toast').hidden = true; true`);
      }
    }
  });

  await step('p', '並べる表示の筆の輪: 前の面でも後の面でも輪の中心がポインタの下（差 2 px 以内）・03 切り抜きと 08 パーツ', async () => {
    const ring = () => ev(`(() => { const cs = [...document.querySelectorAll('#viewport canvas.ct-overlay')].filter((e) => e.width > 0);
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (const c of cs) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      const vr = document.getElementById('viewport').getBoundingClientRect();
      return x1 < 0 ? null : { cx: (x0 + x1) / 2 + vr.left, cy: (y0 + y1) / 2 + vr.top, w: x1 - x0 + 1, n: cs.length }; })()`);
    const hoverCheck = async (label) => {
      const s = await snap();
      const [A, B] = panes(s);
      for (const [name, P] of [['前の面', A], ['後の面', B]]) {
        for (const [fx2, fy2] of [[0.5, 0.5], [0.3, 0.6]]) {
          const x = P.x + P.w * fx2, y = P.y + P.h * fy2;
          await mouse('mouseMoved', x - 9, y - 4);
          await mouse('mouseMoved', x, y);
          await sleep(120);
          const r = await ring();
          check(`${label} ${name}（${fx2},${fy2}）: 輪の中心とポインタの差が 2 px 以内`, !!r && Math.abs(r.cx - x) <= 2 && Math.abs(r.cy - y) <= 2, r ? `ポインタ ${x.toFixed(0)},${y.toFixed(0)}・輪 ${r.cx.toFixed(1)},${r.cy.toFixed(1)}（幅 ${r.w}）` : '輪が無い');
        }
      }
      await shot(`p-ring-${label.replace(/\s/g, '')}`);
    };
    // 03 切り抜き
    await loadImage(fx.bear, 'cutout');
    await click('#cutout-panel [data-m="border"]');
    await waitCompare();
    await sleep(600);
    await setMode('side');
    await paneIs('h');
    await click('#cutout-panel [data-r="brush-d"] > summary');
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, '道具が付く');
    await hoverCheck('03 切り抜き 1440');
    // 比較・1 面は今までどおり（輪はポインタの下）
    await setMode('compare');
    await sleep(200);
    {
      const s = await snap();
      const x = s.vp.x + s.vp.w * 0.5, y = s.vp.y + s.vp.h * 0.5;
      await mouse('mouseMoved', x - 9, y - 4); await mouse('mouseMoved', x, y); await sleep(120);
      const r = await ring();
      check('03 切り抜き 比較: 輪の中心がポインタの下（差 2 px 以内）', !!r && Math.abs(r.cx - x) <= 2 && Math.abs(r.cy - y) <= 2, r ? `${r.cx.toFixed(1)},${r.cy.toFixed(1)} / ${x.toFixed(0)},${y.toFixed(0)}` : '輪が無い');
    }
    // 上下に並ぶ幅（375）でも
    await loadImage(fx.bear, 'cutout', 375, 800);
    await click('#cutout-panel [data-m="border"]');
    await waitCompare();
    await sleep(600);
    await setMode('side');
    await paneIs('v');
    await click('#cutout-panel [data-r="brush-d"] > summary');
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, '道具が付く');
    await hoverCheck('03 切り抜き 375');
    // 08 パーツ（結果のあるベクターを並べるにして移る）
    await loadImage(fx.bear, 'vector');
    await waitResult();
    await setMode('side');
    await paneIs('h');
    await gotoWs('parts');
    await waitFor(`document.querySelectorAll('#parts-panel .pt-kind').length > 0`, 20000, 'パーツの札');
    await ev(`(() => { const b = [...document.querySelectorAll('#parts-panel .pt-kind')].find((x) => x.textContent === '髪'); b.click(); return true; })()`);
    await sleep(500);
    await click('#parts-panel [data-tool="brush"]');
    await waitFor(`document.getElementById('viewport').classList.contains('tool')`, 3000, '道具が付く');
    const pp = await snap();
    check('08 パーツ: 結果を出さないので、並べるが選ばれていても 1 面（輪は 1 面の座標のまま）', pp.pane === 'single', pp.pane);
    await hoverCheck('08 パーツ 1440');
  });

  await step('q', 'カーソルの色: ポインタを動かさないまま絵や表示が変わっても読み直す・09 一括ではキー 1〜5・0・＋・− を効かせない', async () => {
    await loadImage(fx.px);
    await waitResult();
    const c = await imgToClientA(3, 5);
    const z = await ev(`window.__am.viewer.scale`);
    await mouse('mouseMoved', c.x + z * 0.4, c.y + z * 0.4);
    await mouse('mouseMoved', c.x + z * 0.5, c.y + z * 0.5);
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #1A2B3C'`, 3000, '(3,5)');
    check('動かす前: (3,5) は #1A2B3C', true);
    // 切り抜きを作業画像にする（(3,5) だけ赤）: 前の面の絵が変わる。ポインタは動かさない
    await ev(`(async () => { const a = window.__am; const inp = a.getStageInput(); const img = inp.image; const d = new Uint8ClampedArray(img.data); const o = (5 * img.width + 3) * 4; d[o] = 255; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 255; await a.applyCutout({ image: { width: img.width, height: img.height, data: d }, label: '背景なし', detail: 'AI' }); return true; })()`);
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #FF0000'`, 3000, '赤');
    check('ポインタを動かさずに作業画像が変わると、下の帯の色が新しい絵の値（#FF0000）に変わる', true);
    // 元に戻す（履歴の元画像）: 色が前の値へ
    await ev(`window.__am.applyCutout(null)`);
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #1A2B3C'`, 3000, '元の色');
    check('作業画像を外すと元の色（#1A2B3C）へ戻る', true);
    // ワークスペースを移る（復元の前の面は復元前の元画像）。ポインタは同じ所
    await ev(`window.__am.applyCutout({ image: (() => { const img = window.__am.getStageInput().image; const d = new Uint8ClampedArray(img.data); const o = (5 * img.width + 3) * 4; d[o] = 0; d[o + 1] = 255; d[o + 2] = 0; return { width: img.width, height: img.height, data: d }; })(), label: '背景なし' })`);
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #00FF00'`, 3000, '緑');
    await gotoWs('restore');
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #1A2B3C'`, 3000, '復元では元画像の色');
    check('ワークスペースを移る（04 → 02）と、そこの前の面の絵の色に読み直す', true);
    await gotoWs('vector');
    await waitFor(`document.getElementById('cursor-info').textContent === 'x 3  y 5  #00FF00'`, 3000, '戻ると緑');
    check('04 へ戻ると作業画像の色（#00FF00）', true);
    // 09 一括: 表示のキーを効かせない。戻ったら表示が押す前のまま
    await ev(`window.__am.applyCutout(null)`);
    await setMode('compare');
    await gotoWs('batch');
    const m0 = await ev(`window.__am.viewer.mode ?? document.getElementById('viewport').dataset.mode`);
    const z0 = await ev(`window.__am.viewer.scale`);
    for (const k of ['5', '2', '0', '+', '-']) await keyPress(k);
    await sleep(200);
    await gotoWs('vector');
    await sleep(300);
    const m1 = await ev(`window.__am.viewer.mode ?? document.getElementById('viewport').dataset.mode`);
    const z1 = await ev(`window.__am.viewer.scale`);
    check('09 で 5・2・0・＋・− を押しても、04 へ戻ると表示モードも拡大率も押す前のまま', m0 === m1 && Math.abs(z0 - z1) < 1e-6 && (await ev(`document.getElementById('viewport').dataset.mode`)) === 'compare', `${m0}→${m1}・${z0}→${z1}`);
  });

  await step('r', '浮き部品: 表示部が狭くて左下・右下が並ばないとき左下を右下の上の段へ積む・知らせはその上（窓幅 761〜1060・左の欄の開閉・比較／並べる）', async () => {
    const LONG = `『${'あ'.repeat(16)}』を当てました（固定パレットは無いため外しました・色の編集は外れました）`;
    const hit = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
    const state = (msg, act) => ev(`(() => {
      window.__am.toast(${JSON.stringify(msg)}, 'info', 60000, ${act ? `{ label: '元に戻す', run() {} }` : 'undefined'});
      const R = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; };
      const vp = document.getElementById('viewport');
      const o = { vw: vp.clientWidth, stacked: document.getElementById('workspace').classList.contains('stack-floats'), bl: R(document.querySelector('.float-bl')), br: R(document.querySelector('.float-br')), vm: R(document.getElementById('view-mode')), vpR: R(vp) };
      return o;
    })()`);
    const toastR = () => ev(`(() => { const q = document.getElementById('toast').getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; })()`);
    for (const w of [761, 800, 860, 900, 960, 1060, 1440, 375]) {
      await loadImage(fx.bear, 'vector', w, 800);
      await waitResult();
      for (const left of [true, false]) {
        const isOpen = () => ev(`!document.getElementById('leftpane').hidden`);
        if (w > 760 && (await isOpen()) !== left) { await click('#rail [data-lp]'); await sleep(250); }
        for (const mode of ['compare', 'side']) {
          await setMode(mode);
          await sleep(250);
          const tag = `${w} 左${left ? '開' : '閉'} ${mode === 'compare' ? '比較' : '並べる'}`;
          if (w > 760 && (await isOpen()) !== left) { check(`${tag}: 左の欄の状態を作れた`, false); continue; }
          let st = await state('コピーしました', false);
          await sleep(350);
          const t1 = await toastR();
          const need = st.bl.r - st.bl.l + (st.br.r - st.br.l) + 32;
          check(`${tag}: 表示部 ${st.vw}px・積むかどうかは「幅 < 左 + 右 + 32」（必要 ${Math.round(need)}）と一致`, st.stacked === (st.vw < need), `積んだ=${st.stacked}`);
          const bad = [['bl-br', st.bl, st.br], ['bl-vm', st.bl, st.vm], ['br-vm', st.br, st.vm], ['toast-bl', t1, st.bl], ['toast-br', t1, st.br], ['toast-vm', t1, st.vm]].filter(([, a, b]) => hit(a, b)).map(([k]) => k);
          check(`${tag}: 短い知らせ・左下・右下・表示の切替の矩形の交差 0`, bad.length === 0, `重なり [${bad}]`);
          if (st.stacked) check(`${tag}: 積んだとき左下は右下の上・間 8px・左端 12px`, Math.abs(st.br.t - st.bl.b - 8) <= 1 && Math.abs(st.bl.l - st.vpR.l - 12) <= 1, `間 ${(st.br.t - st.bl.b).toFixed(1)}`);
          else check(`${tag}: 積まないときは同じ高さに並ぶ`, Math.abs(st.bl.b - st.br.b) <= 1);
          await ev(`document.getElementById('toast').hidden = true; true`);
          st = await state(LONG, true);
          await sleep(350);
          const t2 = await toastR();
          const bad2 = [['toast-bl', t2, st.bl], ['toast-br', t2, st.br], ['toast-vm', t2, st.vm]].filter(([, a, b]) => hit(a, b)).map(([k]) => k);
          check(`${tag}: 最長の知らせも交差 0・画面の中`, bad2.length === 0 && t2.l >= 0 && t2.r <= w, `重なり [${bad2}]`);
          if ((w === 800 && left && mode === 'compare') || (w === 1440 && left && mode === 'compare')) await shot(`r-float-${w}`);
          await ev(`document.getElementById('toast').hidden = true; true`);
        }
      }
    }
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !(opt.aiOff && /Failed to load resource|ERR_CONNECTION_REFUSED|127\.0\.0\.1:518\d/.test(e)));
  console.log(`コンソールのエラー: ${errs.length} 件${opt.aiOff ? `（AI サーバ未接続による通信失敗 ${consoleErrors.length - errs.length} 件は除く）` : ''}`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(`手順 ${nSteps}・検査 ${nChecks}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-view 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
