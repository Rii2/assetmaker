// ゲーム向けの書き出し（④ の Web ゲーム・DragonBones・パーツ別シート）と、09 一括の「キャラクター」の通し確認（Edge を CDP で動かす）。
// 契約 docs/assetmaker/game-contract.md。
//
//   node scripts/e2e-rig-game.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-rig-game [--steps a,b]
//
// 書き出した ZIP を本物のページとして開き（demo.html・ESM の load・<script src>）、絵が出て動くことまで確かめる。フォルダへの保存は OPFS を選んだことにして試す。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-game'), steps: null, aiUrl: null, aiOff: false };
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
const measureNums = async () => {
  const t = await text('.re-measure');
  const num = (s) => Number(s.replace(/,/g, ''));
  const frames = /([\d,]+) コマ/.exec(t), cell = /1 コマ ([\d,]+) × ([\d,]+) px/.exec(t), sheet = /シート ([\d,]+) × ([\d,]+) px/.exec(t), files = /([\d,]+) ファイル/.exec(t);
  return { t, frames: frames && num(frames[1]), cellW: cell && num(cell[1]), cellH: cell && num(cell[2]), sheetW: sheet && num(sheet[1]), sheetH: sheet && num(sheet[2]), files: files && num(files[1]) };
};
const goReady = `(() => { const b = document.querySelector('.re-dock .rs-go'); return !!b && !b.disabled; })()`;
async function pickKind(k) {
  await click(`.re-kinds button[data-kind="${k}"]`);
  await sleep(100);
  if (['sheet', 'frames', 'gif', 'apng'].includes(k)) await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, `見積もり(${k})`);
}
const seg = (label, v) => click(`.re-set .seg[aria-label="${label}"] button[data-v="${v}"]`);
const setAnims = (ids) => ev(`(() => { const want = ${JSON.stringify(ids)}; for (const i of document.querySelectorAll('.re-list-anim input')) { const on = want === 'all' || want.includes(i.dataset.id); if (i.checked !== on) i.click(); } return true; })()`);
async function exportNow() {
  await waitFor(goReady, 10000, '書き出すが押せる');
  await ev(`window.__dl = null; true`);
  await click('.re-dock .rs-go');
  return downloaded(90000);
}

// ---- 書き出した物を開く小さなサーバ ------------------------------------------------------------
const SITE = join(opt.out, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const site = createHttp((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try { const b = readFileSync(join(SITE, p)); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }); res.end(b); } catch { res.writeHead(p === '/favicon.ico' ? 204 : 404); res.end(); }
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const siteUrl = `http://127.0.0.1:${site.address().port}/`;
function put(dir, files) {
  for (const f of files) { const p = join(SITE, dir, f.name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.data); }
}
const go = async (url) => { const l = once('Page.loadEventFired'); await send('Page.navigate', { url }); await Promise.race([l, sleep(20000)]); await sleep(500); };
/** #cv の、塗られた画素の数と指紋。 */
const canvasInfo = (sel = '#cv') => ev(`(() => { const c = document.querySelector('${sel}'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0, h = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) { n++; h = (h * 31 + d[i - 3] * 7 + d[i - 2] * 3 + d[i - 1] + (i >> 2)) >>> 0; } return { n, h, w: c.width, hgt: c.height }; })()`);
const overflowX = () => ev(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);

const B = '#batch-stage .rb-root', P = '#batch-panel .rb-side';
const units = () => ev(`[...document.querySelectorAll('${B} .rb-unit')].map((e) => e.dataset.kind + ':' + e.dataset.status)`);
const kindOn = async (k, on) => { if ((await ev(`document.querySelector('${P} [data-kind="${k}"] input').checked`)) !== on) await click(`${P} [data-kind="${k}"] input`); };
const setKinds = async (ks) => { for (const k of ['web', 'dragonbones', 'parts', 'sheet', 'godot', 'gif', 'package']) await kindOn(k, ks.includes(k)); };
const doneCond = `!document.querySelector('${B} [data-rb="foot-done"]').hidden`;
const sumText = () => ev(`document.querySelector('${B} [data-rb="sum"]').textContent.replace(/\\u00a0/g, ' ')`);
const runBatch = async () => { await click(`${P} [data-rba="go"]`); if (await exists('dialog.bt-confirm[open]')) await click('dialog.bt-confirm [data-v="yes"]'); await sleep(150); await waitFor(doneCond, 120000, '一括の終わり'); await sleep(200); };
const menuItem = async (label) => { await click('.rig-more'); await sleep(150); await clickText('.rig-menu .rig-mi', label); };
async function intoCharacters() {
  await click('#batch-panel .bt-mode button[data-bv="character"]');
  await waitFor(`!!document.querySelector('${P}') && getComputedStyle(document.querySelector('${P}').parentElement).display !== 'none'`, 10000, 'キャラクターの一括');
  await sleep(200);
}

async function main() {
  await connect();
  let webZip = null;

  await step('a', '④ Web ゲーム → ZIP → demo.html が動く', async () => {
    await open({});
    await intoRig();
    await sample('front-sd');
    await openStep(4);
    await pickKind('web');
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    await setAnims(['idle', 'walk', 'run', 'attack', 'wave']);
    await sleep(500);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    const shown = await ev(`[...document.querySelectorAll('.re-set .field, .re-set .switch')].filter((e) => e.getClientRects().length).map((e) => e.textContent.replace(/\\s+/g, ' ').trim().slice(0, 24))`);
    check('Web ゲーム: コマ数・余白・背景・左右反転の欄は出ない・「替えの絵を全部入れる」が出る', !shown.some((t) => /コマ数|余白|背景|左右/.test(t)) && shown.some((t) => /替えの絵/.test(t)), shown.join(' / '));
    await shot('a1-kinds');
    const m = await measureNums();
    const f = await exportNow();
    webZip = unzip(f.buf);
    const names = webZip.map((e) => e.name);
    check('ZIP の中身: JSON・PNG・再生プログラム 2 つ・demo.html・README', names.length === 6 && names.length === m.files && names.some((n) => /\.amrig\.json$/.test(n)) && ['amrig-player.js', 'amrig-player.global.js', 'demo.html', 'README.txt'].every((n) => names.includes(n)), names.join());
    put('web', webZip);
    await setSize(1280, 800);
    await go(`${siteUrl}web/demo.html`);
    const a = await canvasInfo();
    check('demo.html: キャラクターが描かれる', a.n > 5000, JSON.stringify(a));
    await sleep(400);
    const b = await canvasInfo();
    check('demo.html: 動いている（待機の呼吸）', a.h !== b.h);
    await shot('a2-demo');
    await clickText('#motions button', '歩き');
    await sleep(450);
    check('demo.html: 「歩き」が選ばれる', (await ev(`[...document.querySelectorAll('#motions button')].filter((x) => x.getAttribute('aria-pressed') === 'true').map((x) => x.textContent).join()`)) === '歩き');
    await shot('a3-demo-walk');
    const skins = await count('#skins button');
    check('demo.html: スキンの札が 2 つ・着せ替えの欄がある', skins === 2 && (await count('#slots select')) > 0, String(skins));
    const before = await ev(`[...document.querySelectorAll('#slots select')].map((s) => s.value).join()`);
    await click('#skins button:nth-child(2)');
    await sleep(200);
    check('demo.html: スキンを替えると着せ替えの欄も替わる', (await ev(`[...document.querySelectorAll('#slots select')].map((s) => s.value).join()`)) !== before);
    await shot('a4-demo-skin');
    await ev(`(() => { const s = document.getElementById('over'); s.value = 'wave'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(300);
    await shot('a5-demo-layer');
    await setSize(375, 720, true);
    await sleep(400);
    check('demo.html: 375px でも横にはみ出さない・絵が出ている', !(await overflowX()) && (await canvasInfo()).n > 1500);
    await shot('a6-demo-375');
    await setSize(1280, 800);
  });

  await step('b', '自分のページから読む: ESM の load・<script src>', async () => {
    const json = webZip.find((e) => /\.amrig\.json$/.test(e.name)).name;
    const draw = `const hero = AmRigApi.create({ play: 'walk' }); window.hero = hero; const c = document.getElementById('cv').getContext('2d'); hero.update(0.2); hero.draw(c, 200, 380, { scale: 0.4 });`;
    put('web', [
      { name: 'esm.html', data: `<!doctype html><meta charset="utf-8"><canvas id="cv" width="400" height="400"></canvas><script type="module">import { load } from './amrig-player.js'; const AmRigApi = await load(${JSON.stringify(json)}); ${draw}</script>` },
      { name: 'global.html', data: `<!doctype html><meta charset="utf-8"><canvas id="cv" width="400" height="400"></canvas><script src="amrig-player.global.js"></script><script>AmRig.load(${JSON.stringify(json)}).then((AmRigApi) => { ${draw} });</script>` },
    ]);
    const got = [];
    for (const p of ['esm', 'global']) {
      await go(`${siteUrl}web/${p}.html`);
      await waitFor(`!!window.hero`, 8000, p);
      got.push(await canvasInfo());
    }
    check('どちらの読み方でも、同じ絵が出る', got[0].n > 2000 && got[0].h === got[1].h, JSON.stringify(got));
  });

  await step('c', '④ DragonBones・パーツ別シート', async () => {
    await open({});
    await intoRig();
    await sample('front-sd');
    await openStep(4);
    await pickKind('dragonbones');
    await setAnims(['idle', 'walk']);
    let z = unzip((await exportNow()).buf);
    let names = z.map((e) => e.name);
    const ske = JSON.parse(z.find((e) => /_ske\.json$/.test(e.name)).data.toString('utf8')), tex = JSON.parse(z.find((e) => /_tex\.json$/.test(e.name)).data.toString('utf8'));
    check('DragonBones: _ske.json・_tex.json・_tex.png', names.some((n) => /_tex\.png$/.test(n)) && ske.version === '5.5' && ske.armature[0].animation.length === 2 && names.includes(tex.imagePath), names.join());
    await pickKind('parts');
    await setAnims(['idle', 'walk']);
    await seg('コマ数', '8');
    z = unzip((await exportNow()).buf);
    names = z.map((e) => e.name);
    const pj = names.find((n) => /\.parts\.json$/.test(n));
    put('parts', z);
    put('parts', [{ name: 'try.html', data: `<!doctype html><meta charset="utf-8"><canvas id="cv" width="400" height="400"></canvas><script type="module">import { load } from './amparts-player.js'; const a = await load(${JSON.stringify(pj)}); const h = a.create({ play: a.doc.motions[1].id }); h.update(0.3); h.draw(document.getElementById('cv').getContext('2d'), 200, 380, { scale: 0.4 }); window.hero = h;</script>` }]);
    await go(`${siteUrl}parts/try.html`);
    await waitFor(`!!window.hero`, 8000, 'パーツの再生');
    const i = await canvasInfo();
    check('パーツ別シート: 重ねた絵が出る', i.n > 2000, `${names.length} ファイル・${JSON.stringify(i)}`);
    await shot('c1-parts');
  });

  await step('d', '10 → 一括へ送る → 2 体 × 3 種類 → ZIP', async () => {
    await open({});
    await intoRig();
    await sample('front-sd');
    await menuItem('一括へ送る');
    await waitFor(`document.getElementById('app').dataset.ws === 'batch' && document.querySelectorAll('${B} tbody tr').length === 1`, 20000, '09 に 1 体入る');
    check('10 から送ると 09 の「キャラクター」に入る', (await ev(`document.querySelector('#batch-panel .bt-mode [aria-checked="true"]').textContent`)) === 'キャラクター');
    await shot('d1-sent');
    await intoRig();
    await sample('side-standard');
    await menuItem('一括へ送る');
    await waitFor(`document.getElementById('app').dataset.ws === 'batch' && document.querySelectorAll('${B} tbody tr').length === 2`, 20000, '09 に 2 体目');
    const rowNames = () => ev(`[...document.querySelectorAll('${B} tbody tr .c-name')].map((e) => e.title).join()`);
    check('名前が同じ別のキャラクターは「(2)」で並ぶ', (await rowNames()) === '人形.amchar,人形 (2).amchar', await rowNames());
    await intoRig();
    await rigX(`(d.store.commit({ ...d.store.character, name: 'よこ' }, '名前'), 0)`);
    await menuItem('一括へ送る');
    await waitFor(`document.getElementById('app').dataset.ws === 'batch' && [...document.querySelectorAll('${B} tbody tr .c-name')].some((e) => e.title === 'よこ.amchar')`, 20000, '送り直し');
    check('直して送り直した物は、入れ替わる', (await rowNames()) === '人形.amchar,よこ.amchar', await rowNames());
    await click(`${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="zip"]`);
    await setKinds(['web', 'dragonbones', 'sheet']);
    await click(`${P} [data-rba="m-none"]`);
    for (const n of ['待機', '歩き', '詠唱']) await clickText(`${P} .rb-chip`, n);
    await click(`${P} [role="radiogroup"][aria-label="大きさ"] button[data-bv="0.25"]`);
    check('ボタンに件数', (await text(`${P} [data-rba="go"]`)) === '6 件を書き出す', await text(`${P} [data-rba="go"]`));
    await runBatch();
    check('6 件とも完了', (await units()).every((u) => /:done$/.test(u)) && (await units()).length === 6, (await units()).join());
    check('まとめの文', /2 体 × 3 種類のうち 6 が完了/.test(await sumText()), await sumText());
    check('向きに無い動きは一言で', /「詠唱」/.test(await text(`${B} tbody tr:nth-child(2) .rb-note`)));
    await shot('d2-done');
    await ev(`window.__dl = null; true`);
    await click(`${B} [data-rba="zip"]`);
    const d = await downloaded();
    const names = unzip(d.buf).map((e) => e.name);
    check('ZIP: キャラクター／種類のフォルダ・まとめの表', /^characters-/.test(d.name) && names.includes('まとめ.csv') && names.some((n) => /^よこ\/web\/demo\.html$/.test(n)) && names.some((n) => /\/dragonbones\/.*_ske\.json$/.test(n)) && names.some((n) => /\/sheet\/.*\.png$/.test(n)), `${d.name}: ${names.length}`);
    for (const [w, dark] of [[1440, false], [1000, true], [760, false], [375, true]]) {
      await setSize(w, 860, dark);
      await sleep(300);
      const bad = await ev(`(() => { const out = []; if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push('page'); for (const e of document.querySelectorAll('#batch-stage, ${B} .bt-scroll, .inspector-scroll')) if (e.getClientRects().length && e.scrollWidth > e.clientWidth + 1) out.push(e.className + ' ' + e.scrollWidth + '/' + e.clientWidth); for (const e of document.querySelectorAll('${P} button, ${P} .switch-text, ${B} .rb-unit')) if (e.getClientRects().length && e.scrollWidth > e.clientWidth + 1) out.push('切れる: ' + e.textContent.trim().slice(0, 16)); return out; })()`);
      check(`${w}px${dark ? '・ダーク' : ''}: はみ出し・切れなし`, bad.length === 0, bad.join(' / '));
      await shot(`d3-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1280, 800);
    // 動いている間に 10 から送った物は、終わってから足す
    await click(`${P} [data-rba="m-all"]`);
    await click(`${P} [data-rba="go"]`);
    if (await exists('dialog.bt-confirm[open]')) await click('dialog.bt-confirm [data-v="yes"]');
    await waitFor(`!document.querySelector('${B} [data-rb="foot-run"]').hidden`, 5000, '走り始める');
    await click('#batch-panel .bt-mode button[data-bv="image"]');
    check('動いている間は「画像」へ切り替わらない', await ev(`document.querySelector('${B}').getClientRects().length > 0`));
    await intoRig();
    await sample('front-standard');
    await rigX(`(d.store.commit({ ...d.store.character, name: 'あとから' }, '名前'), 0)`);
    await menuItem('一括へ送る');
    // 全部の動き（正面 57 種・横向き 44 種の 2 体）× 3 種類で、この PC では 130 秒・混んでいる時は 190 秒ほどかかる。固まった時の見切りなので長めに取る（速さの検査ではない）
    await waitFor(doneCond, 300000, '一括の終わり');
    await waitFor(`document.querySelectorAll('${B} tbody tr').length === 3`, 10000, '待っていた 1 体が入る');
    check('動いている間に送った物は、終わったら入る・ほかの結果は消えない', (await units()).filter((u) => /:done$/.test(u)).length === 6 && (await units()).length === 9, (await units()).join());
    await click('#batch-panel .bt-mode button[data-bv="image"]');
    await sleep(200);
    check('「画像」に戻すと、いつもの一括', await ev(`document.querySelector('#batch-stage .bt-drop p').getClientRects().length > 0 && !document.querySelector('${B}').getClientRects().length`));
  });

  await step('e', 'フォルダへ保存 → ページを開き直して同じフォルダ → 済んだ分を飛ばす', async () => {
    const pickOut = async () => {
      await ev(`(async () => { const r = await navigator.storage.getDirectory(); window.__dir = await r.getDirectoryHandle('chars-out', { create: true }); window.showDirectoryPicker = async () => window.__dir; return true; })()`);
      await click(`${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="folder"]`);
      await click(`${P} [data-rba="pick-folder"]`);
      await waitFor(`document.querySelector('${P} .bt-folder-name').textContent === 'chars-out'`, 5000, '保存先');
    };
    const list = () => ev(`(async () => { const out = []; const walk = async (d, p) => { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, p + n + '/'); else out.push(p + n); } }; await walk(window.__dir, ''); return out.sort(); })()`);
    const send1 = async () => { await intoRig(); await sample('front-sd'); await menuItem('一括へ送る'); await waitFor(`document.getElementById('app').dataset.ws === 'batch' && document.querySelectorAll('${B} tbody tr').length === 1`, 20000, '09 に入る'); };
    await open({});
    await ev(`(async () => { const r = await navigator.storage.getDirectory(); try { await r.removeEntry('chars-out', { recursive: true }); } catch { /* まだ無い */ } return true; })()`);
    await send1();
    await setKinds(['web', 'parts']);
    await click(`${P} [data-rba="m-none"]`); // パーツ別シートは 1 枚に全部のコマを入れるので、動きを全部にすると入らない
    for (const n of ['待機', '歩き', '走り', 'ジャンプ']) await clickText(`${P} .rb-chip`, n);
    await click(`${P} [role="radiogroup"][aria-label="大きさ"] button[data-bv="0.25"]`);
    await pickOut();
    await runBatch();
    const f1 = await list();
    check('フォルダに書けた・印がある', (await units()).join() === 'web:done,parts:done' && f1.filter((n) => /assetmaker-done\.json$/.test(n)).length === 2, `${await sumText()} / ${f1.length} ファイル`);
    await open({}, { keepLs: true });
    await send1();
    check('設定は覚えている', (await text(`${P} [data-rba="go"]`)) === '2 件を書き出す');
    await pickOut();
    await runBatch();
    const f2 = await list();
    check('開き直しても、済んだ分は飛ばす・ファイルは増えない', (await units()).join() === 'web:kept,parts:kept' && JSON.stringify(f1) === JSON.stringify(f2), await sumText());
    await shot('e1-kept');
  });

  await step('z', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });
  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-rig-game 失敗:', e.message); failed++; }
site.close();
await cleanup();
process.exit(failed ? 1 : 0);
