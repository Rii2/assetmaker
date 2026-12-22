// 照明と立体感の通し確認（Edge を CDP で動かす・Node だけで動く）。契約 docs/assetmaker/light-contract.md。
//
//   node scripts/e2e-light.mjs --url http://127.0.0.1:5199/ --out-dir C:\\tmp\\e2e-light [--steps 1,2,3]
//
// WebGL の絵と、同じ式の CPU の絵・書き出した静止画を画素で比べる。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-light'), steps: null, aiUrl: null, aiOff: false };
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
  { const j = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }); writeFileSync(p.replace(/png$/, 'jpg'), Buffer.from(j.data, 'base64')); }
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
const S = 'window.__am.scene.debug';
const sx = (expr) => ev(`(async () => { const d = ${S}; const st = d.store; const p = st.project; return (${expr}); })()`);
const altKey = (code, key) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(key)}, altKey: true, bubbles: true })); true`);
const box = (sel, i = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function dragMouse(x0, y0, x1, y1, n = 6) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= n; i++) { await mouse('mouseMoved', x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n); await sleep(20); }
  await mouse('mouseReleased', x1, y1);
  await sleep(150);
}
const idle = () => waitFor(`!window.__am.scene.isBusy()`, 180000, '仕事が終わる');
const openStep = async (n) => { await ev(`${S}.store.setView({ step: ${n} }); true`); await sleep(150); };
const clickText = (scope, t) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => x.textContent.trim() === ${JSON.stringify(t)}); if (!b) throw new Error('ボタンが無い: ' + ${JSON.stringify(t)}); if (b.disabled) throw new Error('押せない: ' + ${JSON.stringify(t)}); b.click(); return true; })()`);
/** 書き出した動画を同じブラウザで開いて測る: 長さ・大きさ・音（始まりの時刻）・指定の時刻の絵の平均の色。 */
async function probe(d, times) {
  await ev(`window.__probe = null; true`);
  const url = d.buf.toString('base64');
  // 大きい文字列を分けて渡す
  await ev(`window.__b64 = []; true`);
  for (let i = 0; i < url.length; i += 4_000_000) await ev(`window.__b64.push(${JSON.stringify(url.slice(i, i + 4_000_000))}); true`);
  return ev(`(async () => {
    const bin = atob(window.__b64.join('')); window.__b64 = null; const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const mime = ${JSON.stringify(/\.webm$/.test(d.name) ? 'video/webm' : 'video/mp4')};
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = URL.createObjectURL(new Blob([u8], { type: mime }));
    const ok = await new Promise((r) => { v.onloadeddata = () => r(true); v.onerror = () => r(false); setTimeout(() => r(false), 15000); });
    const out = { ok, err: v.error?.message ?? '', duration: v.duration, w: v.videoWidth, h: v.videoHeight, colors: [], audio: null };
    if (!ok) return out;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const g = c.getContext('2d', { willReadFrequently: true });
    for (const t of ${JSON.stringify(times)}) {
      await new Promise((r) => { v.onseeked = r; v.currentTime = t; setTimeout(r, 5000); });
      g.clearRect(0, 0, c.width, c.height); g.drawImage(v, 0, 0, c.width, c.height); const px = g.getImageData(0, 0, c.width, c.height).data; const m = [0, 0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 4; k++) m[k] += px[i + k]; out.colors.push(m.map((x) => Math.round(x / (px.length / 4))));
    }
    try {
      const a = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(u8.slice().buffer); const x = a.getChannelData(0); const on = []; let quiet = 1e9;
      for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]) > 0.1) { if (quiet > 9600) on.push(i / 48000); quiet = 0; } else quiet++; }
      out.audio = { sec: a.duration, on };
    } catch (e) { out.audio = { error: String(e) }; }
    return out;
  })()`);
}
/** プレビューと同じ描き方で描いた、その時刻の平均の色（全部の画素の平均。小さく縮めて測ると、網点や細い線の拾い方で変わる）。 */
const previewColor = (frame) => ev(`(() => { const d = ${S}; const p = d.store.project; const c = document.createElement('canvas'); c.width = p.width / 2; c.height = p.height / 2; d.stage.painter.paintFrame(c.getContext('2d'), c.width, c.height, p, ${frame}, {}); const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const m = [0, 0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 4; k++) m[k] += px[i + k]; return m.map((x) => Math.round(x / (px.length / 4))); })()`);
const closeColor = (a, b, tol = 12) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);


/** 画面と同じ描き方で描いた画素（__px[名前] に置く）。soft = WebGL を使わない式で。 */
const grab = (name, frame, { soft = false, scale = 0.25, opt: o = {} } = {}) => ev(`(() => { const d = ${S}; const p = d.store.project; d.setSoftLit(${soft}); try { const c = document.createElement('canvas'); c.width = Math.round(p.width * ${scale}); c.height = Math.round(p.height * ${scale}); d.stage.painter.paintFrame(c.getContext('2d', { willReadFrequently: false }), c.width, c.height, p, ${frame}, ${JSON.stringify(o)}); (window.__px ??= {})[${JSON.stringify(name)}] = c.getContext('2d').getImageData(0, 0, c.width, c.height); } finally { d.setSoftLit(false); } return true; })()`);
/** 2 枚の違い: 平均・大きく違う画素（どれかの色が tol を越える）の割合・いちばん大きな差。 */
const compare = (a, b, tol = 16) => ev(`(() => { const x = window.__px[${JSON.stringify(a)}].data; const y = window.__px[${JSON.stringify(b)}].data; let s = 0; let n = 0; let m = 0; for (let i = 0; i < x.length; i += 4) { let e = 0; for (let k = 0; k < 4; k++) e = Math.max(e, Math.abs(x[i + k] - y[i + k])); s += e; if (e > ${tol}) n++; if (e > m) m = e; } return { same: x.length === y.length, mean: s / (x.length / 4), far: n / (x.length / 4), max: m }; })()`);
const say = (r) => `平均 ${r.mean.toFixed(2)}・大きな差 ${(r.far * 100).toFixed(2)}%・最大 ${r.max}`;
/** 作った絵（透ける所のある赤い丸に線）を足す。 */
const addPicture = (name, draw) => ev(`(async () => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; const g = c.getContext('2d'); ${draw}; const b = await new Promise((r) => c.toBlob(r, 'image/png')); await ${S}.ctx.addFiles([new File([b], ${JSON.stringify(name)}, { type: 'image/png' })], { slot: 'place' }); return ${S}.store.project.images.length; })()`);

// ---- 本体 ----------------------------------------------------------------------------------
try {
  await connect();
  await open({});

  await step('1', 'サンプルに照明を当てる・外すと元の絵に戻る', async () => {
    await altKey('Minus', '-');
    await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 10000, '11 が開く');
    await clickText('.sg-empty', 'サンプルで試す');
    await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル');
    await sx(`(st.setView({ cutId: p.cuts[1].id, frame: 130 }), 1)`);
    await sleep(500);
    await grab('plain', 130);
    await openStep(6);
    await clickText('[data-step="6"]', '舞台');
    await sleep(500);
    const g = await sx(`({ n: p.cuts[1].lighting.lights.length, on: p.cuts[1].lighting.on, rows: document.querySelectorAll('.st-k-light').length })`);
    check('光が 1 つ・タイムラインに照明の行', g.n === 1 && g.on && g.rows === 1, JSON.stringify(g));
    await grab('stage', 130); const d = await compare('plain', 'stage');
    check('見え方が変わる', d.mean > 20, say(d));
    await shot('1-stage');
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => (c.lighting ? { ...c, lighting: { ...c.lighting, on: false } } : c)) }, '切る'), 1)`);
    await grab('off', 130); const e = await compare('plain', 'off');
    check('切ると、照明を使う前と 1 画素も違わない', e.max === 0, say(e));
    await clickText('[data-step="6"]', '照明を外す'); await sleep(200);
    check('外すと、データからも消える', (await sx(`'lighting' in p.cuts[1]`)) === false);
  });

  await step('2', 'WebGL の絵 = 同じ式の CPU の絵（8 つの型・動いているコマ）', async () => {
    const gl = await ev(`!!new OffscreenCanvas(4, 4).getContext('webgl2')`);
    console.log(`      WebGL2: ${gl}`);
    for (const id of ['day', 'dusk', 'night', 'back', 'stage', 'neon', 'fire', 'toon']) {
      await openStep(6);
      await ev(`(() => { const b = document.querySelectorAll('[data-step="6"] .se-chips')[0].querySelectorAll('button')[${['day', 'dusk', 'night', 'back', 'stage', 'neon', 'fire', 'toon'].indexOf(id)}]; b.click(); return true; })()`);
      await sleep(250);
      const t0 = Date.now(); await grab('gl', 150, { scale: 0.5 }); const ms = Date.now() - t0;
      await grab('soft', 150, { scale: 0.5, soft: true });
      const d = await compare('gl', 'soft');
      check(`${id}: WebGL と CPU が同じ`, d.mean < 1.2 && d.far < 0.004, `${say(d)}・${ms} ms`);
      await shot(`2-${id}`);
    }
    // 網で曲がるキャラ（なめらかな変形）
    const bent = await ev(`(() => { const d = ${S}; const p = d.store.project; const cast = p.cast.map((m) => ({ ...m, character: d.setDeform(m.character, { enabled: true }) })); d.store.commit({ ...p, cast }, '試験'); return true; })()`);
    await sleep(500); await grab('gl', 150, { scale: 0.5 }); await grab('soft', 150, { scale: 0.5, soft: true }); const m = await compare('gl', 'soft');
    check('なめらかに曲がるキャラでも WebGL と CPU が同じ', bent && m.mean < 1.2 && m.far < 0.004, say(m));
    await shot('2-bent');
    const speed = await ev(`(async () => { const d = ${S}; const p = d.store.project; const dark = { ...p, cuts: p.cuts.map((c) => { const { lighting: _l, ...r } = c; return r; }) }; const c = document.createElement('canvas'); c.width = 540; c.height = 960; const g = c.getContext('2d'); const run = (q) => { const t = performance.now(); for (let i = 0; i < 30; i++) d.stage.painter.paintFrame(g, c.width, c.height, q, 100 + i, {}); g.getImageData(0, 0, 1, 1); return (performance.now() - t) / 30; }; run(p); const a = run(p); run(dark); return { lit: a, plain: run(dark) }; })()`);
    console.log(`      1 コマ（540×960）: 照明あり ${speed.lit.toFixed(1)} ms・なし ${speed.plain.toFixed(1)} ms`);
  });

  for (const id of ['', 'day', 'dusk', 'night', 'neon', 'stage', 'fire', 'toon']) { await openStep(6); await ev(`(() => { const b = [...document.querySelectorAll('[data-step="6"] button')].find((x) => x.textContent === ${JSON.stringify({ '': '照明を外す', day: '昼', dusk: '夕方', night: '月夜', neon: 'ネオン', stage: '舞台', fire: 'たき火', toon: 'アニメ塗り' }[id])}); b.click(); return true; })()`); await sleep(200); const d = await ev(`(() => { const d = ${S}; const p = d.store.project; const c = document.createElement('canvas'); c.width = 432; c.height = 768; d.stage.painter.paintFrame(c.getContext('2d'), 432, 768, p, 150, { subtitles: false }); return c.toDataURL('image/jpeg', 0.9).split(',')[1]; })()`); writeFileSync(join(opt.out, `sample-${id || 'plain'}.jpg`), Buffer.from(d, 'base64')); }
  await step('3', '絵（透ける・流れる・背景・反転と傾き）でも WebGL = CPU', async () => {
    await addPicture('丸.png', `g.fillStyle = '#d8483c'; g.beginPath(); g.arc(200, 150, 120, 0, 7); g.fill(); g.strokeStyle = '#201010'; g.lineWidth = 8; g.stroke(); g.beginPath(); g.moveTo(90, 150); g.lineTo(310, 150); g.stroke()`);
    await idle();
    await addPicture('壁.png', `for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) % 2 ? '#6f8f7a' : '#8fae92'; g.fillRect(x * 50, y * 50, 50, 50); g.strokeStyle = '#26332a'; g.lineWidth = 4; g.strokeRect(x * 50, y * 50, 50, 50); }`);
    await idle();
    const n = await sx(`(() => { const c = p.cuts[1]; const [a, b] = p.images; const items = c.items.map((i) => (i.imageId === a.id ? { ...i, keys: [{ ...i.keys[0], x: 0.5, y: 0.25, size: 0.22, rot: 25, flip: true }] } : i.imageId === b.id ? { ...i, depth: 0.3, scroll: { x: 0.21, y: 0 }, keys: [{ ...i.keys[0], x: 0.5, y: 0.6, size: 0.18 }] } : i)); st.commit({ ...p, images: p.images.map((x) => (x.id === b.id ? { ...x, relief: { strength: 1, width: 0.4, lines: 0.6, detail: 0.2, smooth: 0.2 } } : x)), cuts: p.cuts.map((x) => (x.id === c.id ? { ...x, items, bg: { ...x.bg, kind: 'image', imageId: b.id } } : x)) }, '試験'); return items.length; })()`);
    check('人 2 つと絵 2 つ', n === 4, String(n));
    await sleep(600);
    await grab('gl', 150, { scale: 0.5 }); await grab('soft', 150, { scale: 0.5, soft: true });
    const d = await compare('gl', 'soft');
    check('WebGL と CPU が同じ', d.mean < 1.8 && d.far < 0.012, say(d));
    await shot('3-pictures');
  });

  await step('4', '印を引いて動かす・キーを打つと光が動く・元に戻す', async () => {
    await clickText('[data-step="6"]', '＋ 電球'); await sleep(300);
    const id = await sx(`st.view.pick.id`);
    const key = () => sx(`p.cuts[1].lighting.lights.find((l) => l.id === ${JSON.stringify(id)}).keys`);
    const k0 = (await key())[0]; const c = await box('.sg-canvas');
    const at = await ev(`(() => { const d = ${S}; const p = d.store.project; const n = d.ctx.now(); return d.lightPoint(n.cut.lighting.lights.find((l) => l.id === ${JSON.stringify(id)}), n.t, d.cutView(n.cut, n.t, p), p); })()`);
    const W = await sx(`p.width`); const x = c.x + (at.x / W) * c.w; const y = c.y + (at.y / W) * c.w;
    await dragMouse(x, y, x + c.w * 0.3, y + c.h * 0.1);
    const k1 = (await key())[0];
    check('引いた分だけ動く', k1.x - k0.x > 0.2 && k1.x - k0.x < 0.4 && k1.y > k0.y + 0.05, JSON.stringify({ k0, k1 }));
    await clickText('[data-step="6"]', '◆ 今の時刻にキー'); await sleep(150);
    const f = await sx(`st.view.frame`); await sx(`(st.setView({ frame: ${f} + 30 }), 1)`);
    await ev(`(() => { const r = [...document.querySelectorAll('[data-step="6"] .field')].find((e) => e.textContent.startsWith('横')).querySelector('input'); r.value = '0.1'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(300);
    const ks = await key();
    check('2 つ以上のキー・タイムラインに ◆', ks.length >= 2 && (await count('.st-lights .st-key')) === ks.length, JSON.stringify(ks));
    await grab('a', f); await grab('b', f + 30); const d = await compare('a', 'b');
    check('光が動いて、絵が変わる', d.mean > 0.5, say(d));
    await shot('4-keys');
    await ev(`document.activeElement?.blur?.(); true`);
    const before = await sx(`p.cuts[1].lighting.lights.length`); await sx(`(st.setView({ pick: { kind: 'light', id: ${JSON.stringify(id)} } }), 1)`); await press('Delete', 'Delete', 46); await sleep(200);
    check('Delete で光が消える・Ctrl+Z で戻る', (await sx(`p.cuts[1].lighting.lights.length`)) === before - 1);
    await pressUndo(); await sleep(200);
    check('戻った', (await sx(`p.cuts[1].lighting.lights.length`)) === before);
  });

  await step('5', '書き出し: 静止画は画面と同じ絵・MP4 の色も同じ・保存して開き直しても同じ', async () => {
    const cid = await sx(`p.cuts[1].id`); const start = await sx(`Math.round(p.cuts[0].duration * p.fps)`); const fr = start + 60;
    // 字の縁の濃さは画面と worker で少し違うので（照明の無いときから）、字幕を外して比べる
    await grab('screen', fr, { scale: 0.5, opt: { subtitles: false } });
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'still', scale: 0.5, quality: 'high', subtitles: false, sound: false, transparent: false, cutId: null, frame: ${fr} }); true`);
    const st = await downloaded(120000); await idle();
    writeFileSync(join(opt.out, 'still.png'), st.buf);
    await ev(`(async () => { const b = await createImageBitmap(await (await fetch('data:image/png;base64,${st.buf.toString('base64')}')).blob()); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); window.__px.still = g.getImageData(0, 0, c.width, c.height); return true; })()`);
    const d = await compare('screen', 'still', 8);
    const where = await ev(`(() => { const x = window.__px.screen; const y = window.__px.still; let a = 1e9; let b = 1e9; let c = -1; let e = -1; for (let i = 0; i < x.data.length; i += 4) { if (Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])) <= 8) continue; const px = (i / 4) % x.width; const py = Math.floor(i / 4 / x.width); a = Math.min(a, px); b = Math.min(b, py); c = Math.max(c, px); e = Math.max(e, py); } return [a, b, c, e, x.width, x.height].join(); })()`);
    check('静止画 = 画面', d.same && d.mean < 0.6 && d.far < 0.002, `${say(d)}・違う所 ${where}`);
    await ev(`window.__dl = null; ${S}.ctx.export({ kind: 'mp4', scale: 0.5, quality: 'high', subtitles: true, sound: false, transparent: false, cutId: ${JSON.stringify(cid)}, frame: 0 }); true`);
    const t0 = Date.now(); const m = await downloaded(240000); await idle(); console.log(`      MP4 ${m.buf.length} バイト・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    const r = await probe(m, [2]); const pc = await previewColor(fr);
    check('MP4 の色 = 画面', r.ok && closeColor(r.colors[0], pc), `${JSON.stringify(r.colors[0])} / ${pc}`);
    const same = await ev(`(async () => { const d = ${S}; const p = d.store.project; const a = await d.client.request({ type: 'pack', project: p }); const b = await d.client.request({ type: 'unpack', bytes: a.data }); const x = b.project; const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v); const strip = (q) => JSON.stringify(sorted([q.cuts.map((c) => c.lighting ?? null), q.images.map((i) => i.relief ?? null), q.cuts.map((c) => c.items.map((i) => i.unlit ?? null))])); return { same: strip(x) === strip(p), notes: b.notes }; })()`);
    check('.amscene に照明と立体感が残る', same.same && same.notes.length === 0, JSON.stringify(same));
  });

  await step('6', '立体感の窓: つまみ・見せ方・書き出し・使う', async () => {
    await openStep(6);
    await ev(`(() => { const b = [...document.querySelectorAll('[data-step="6"] .se-asset button')].find((x) => x.textContent === '直す…'); b.click(); return true; })()`);
    await waitFor(`!!document.querySelector('.lt-dialog[open]')`, 8000, '窓'); await sleep(900);
    await shot('6-lit');
    const px = () => ev(`(() => { const c = document.querySelector('.lt-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { s += d[i] + d[i + 1] + d[i + 2]; n++; } return { mean: s / Math.max(1, n), n }; })()`);
    const a = await px(); check('絵が出る', a.n > 2000, JSON.stringify(a));
    await clickText('.lt-dialog', 'ノーマルマップ'); await sleep(500); await shot('6-normal');
    const b = await ev(`(() => { const c = document.querySelector('.lt-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const m = [0, 0, 0]; let v = 0; for (let i = 0; i < d.length; i += 4) { for (let k = 0; k < 3; k++) m[k] += d[i + k]; if (Math.abs(d[i] - 128) > 30) v++; } return { m: m.map((x) => Math.round(x / (d.length / 4))), v }; })()`);
    check('ノーマルマップの色（青み・横の向きがある）', b.m[2] > 200 && b.m[0] > 100 && b.m[0] < 156 && b.v > 300, JSON.stringify(b));
    await clickText('.lt-dialog', 'ふっくら'); await sleep(300);
    await ev(`window.__dl = null; true`); await clickText('.lt-dialog', 'ノーマルマップ（全身とパーツの ZIP）');
    const z = await downloaded(120000); check('ZIP が落ちる', z.buf.toString('latin1', 0, 2) === 'PK' && /_normal\.zip$/.test(z.name), `${z.name} ${z.buf.length}`);
    await sleep(300); await ev(`window.__dl = null; true`); await clickText('.lt-dialog', '光を当てた絵（PNG）'); const l = await downloaded(60000); check('光を当てた絵が落ちる', l.buf[1] === 0x50 && /_lit\.png$/.test(l.name), l.name);
    for (const [w, dark] of [[1000, true], [375, false]]) { await setSize(w, w < 800 ? 900 : 800, dark); await sleep(400); const o = await ev(`(() => { const e = document.querySelector('.lt-dialog'); const r = e.getBoundingClientRect(); return { in: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1, x: [...e.querySelectorAll('*')].filter((q) => { const b = q.getBoundingClientRect(); return b.width > 0 && !q.closest('.help-pop, [role=tooltip]') && (b.right > r.right + 1 || b.left < r.left - 1); }).length }; })()`); check(`@${w} 窓がはみ出さない`, o.in && o.x === 0, JSON.stringify(o)); await shot(`6-${w}`); }
    await setSize(1280, 800, false);
    await clickText('.lt-dialog', 'この立体感を使う'); await sleep(300);
    check('キャラの立体感が変わる', (await sx(`p.cast.some((m) => m.relief?.width === 0.85)`)) && !(await exists('.lt-dialog')));
  });

  await step('7', '07 書き出しから、開いた絵のノーマルマップを作る', async () => {
    await gotoWs('import');
    const png = await ev(`(() => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d'); g.fillStyle = '#3c6fd8'; g.beginPath(); g.arc(320, 240, 200, 0, 7); g.fill(); return c.toDataURL('image/png').split(',')[1]; })()`);
    const f = join(FIX, 'ball.png'); writeFileSync(f, Buffer.from(png, 'base64'));
    await setFile('input[type="file"]', f);
    await waitFor(`!!window.__am.getStageInput()`, 20000, '絵を開く'); await sleep(500);
    await gotoWs('export');
    check('ボタンが押せる', (await ev(`!document.getElementById('btn-normal').disabled`)));
    await click('#btn-normal'); await waitFor(`!!document.querySelector('.lt-dialog[open]')`, 8000, '窓'); await sleep(700); await shot('7-window');
    check('使うボタンは無い', !(await ev(`[...document.querySelectorAll('.lt-dialog button')].some((b) => b.textContent === 'この立体感を使う')`)));
    await ev(`window.__dl = null; true`); await clickText('.lt-dialog', 'ノーマルマップ（PNG）'); const d = await downloaded(60000);
    const r = await ev(`(async () => { const b = await createImageBitmap(await (await fetch('data:image/png;base64,${d.buf.toString('base64')}')).blob(), { colorSpaceConversion: 'none' }); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); const at = (x, y) => [...g.getImageData(x, y, 1, 1).data]; return { w: b.width, h: b.height, left: at(140, 240), right: at(500, 240), top: at(320, 60), out: at(5, 5) }; })()`);
    check('大きさは絵と同じ・左の面は左向き・右の面は右向き・上の面は上向き（緑が明るい）・外は平ら', r.w === 640 && r.h === 480 && r.left[0] < 100 && r.right[0] > 156 && r.top[1] > 156 && Math.abs(r.out[0] - 128) < 2 && r.out[2] > 250, JSON.stringify(r));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
} finally {
  await cleanup();
}
console.log(failed ? `\n${failed} 件の失敗` : '\nすべて合格');
process.exit(failed ? 1 : 0);
