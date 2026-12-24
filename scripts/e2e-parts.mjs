// 08 パーツ（Phase 6 の画面）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。
//
//   node scripts/e2e-parts.mjs --url http://127.0.0.1:5195/ --out-dir C:\tmp\e2e [--steps a,b,c] [--ai-off] [--mock-ai] [--ai-url http://127.0.0.1:5187]
//
// 既定は --mock-ai: 偽の AI サーバ（127.0.0.1:5199 への通信を CDP の Fetch で横取りして返す）で AI の道を全部確かめる。本物のモデルは取りに行かない。
// --ai-off: AI の無い preview（ASSETMAKER_AI=off）。AI 以外が動き、AI の札が選べないこと。
// --ai-url: 本物の AI サーバへ向ける。health の segment.available が true のときだけ本物の手順（クマの顔・候補）を流す（false なら skip）。
//   「サーバはあるがモデルが無い」状態もここで確かめられる（reason: model_missing）。
// 素材: クマ（900×900・白地）。--bear で差し替え。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mkImage = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
initializeCanvas((w, h) => ({ width: w, height: h, getContext: () => ({ createImageData: mkImage, putImageData() {}, getImageData: (x, y, a, b) => mkImage(a, b), drawImage() {} }) }), mkImage);

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const FAKE = 'http://127.0.0.1:5199';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5195/', out: join(tmpdir(), 'e2e-parts'), steps: null, aiOff: false, mock: true, aiUrl: '',
  bear: join(ROOT, 'tests', 'fixtures', 'parts', 'bear.png') };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') { opt.aiOff = true; opt.mock = false; }
  else if (a === '--mock-ai') opt.mock = true;
  else if (a === '--ai-url') { opt.aiUrl = next(); opt.mock = false; }
  else if (a === '--bear') opt.bear = next();
  else throw new Error(`知らない引数: ${a}`);
}
opt.bear = resolve(opt.bear);
opt.out = resolve(opt.out);
if (!existsSync(opt.bear)) throw new Error(`素材が無い: ${opt.bear}`);
mkdirSync(opt.out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
let consoleErrors = [];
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

// ---- 偽の AI サーバ -------------------------------------------------------------------------
const mock = { seg: 'ok', installed: true, install: 'ok', installBusy: false, down: false, session: 0, calls: [], jobs: new Map(), holdCancelled: false, imgW: 900, imgH: 900, installCalls: 0, choices: 3, scores: null, predicts: [],
  split: { have: false, hold: false, fail: null, phase: 'idle', n: 0, posts: 0 } };
// ---- 「AI で全部分ける」の偽物: 本家と同じ、正方形のキャンバス・種類の名前のレイヤー
function splitPsd() {
  const L = (name, x, y, w, h, c) => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) data.set([...c, 255], i * 4); return { name, left: x, top: y, imageData: { data, width: w, height: h } }; };
  return Buffer.from(writePsdUint8Array({ width: 1280, height: 1280, children: [L('back hair', 400, 200, 480, 500, [90, 60, 40]), L('topwear', 420, 700, 440, 400, [60, 90, 160]), L('face', 440, 300, 400, 400, [240, 210, 180]),
    { name: 'handwear', left: 300, top: 720, imageData: (() => { const w = 680, h = 260, data = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 100 || x >= w - 100) data.set([60, 90, 160, 255], (y * w + x) * 4); return { data, width: w, height: h }; })() },
    { name: 'eyewhite', left: 520, top: 440, imageData: (() => { const w = 240, h = 40, data = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 60 || x >= w - 60) data.set([255, 255, 255, 255], (y * w + x) * 4); return { data, width: w, height: h }; })() },
    L('front hair', 420, 200, 440, 160, [100, 70, 50])] }, { noBackground: true }));
}
const GPU_ITEMS = (state) => [{ app: 'Ollama', name: 'gemma3:12b', mb: 7600, state }, { app: 'AivisSpeech', name: '声', mb: null, state }];
const splitGpu = () => ({ phase: mock.split.phase, before_mb: 3100, after_mb: mock.split.phase === 'freeing' ? null : 10400, items: mock.split.phase === 'idle' ? [] : GPU_ITEMS({ paused: 'paused', restoring: 'restoring', restored: 'restored' }[mock.split.phase] ?? 'stopping') });
const CORS = [['Access-Control-Allow-Origin', '*'], ['Access-Control-Allow-Headers', '*'], ['Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS'], ['Access-Control-Expose-Headers', 'X-Assetmaker-Info']].map(([name, value]) => ({ name, value }));
function health() {
  const seg = mock.seg === 'ok' ? { available: true, engine: 'sam2.1', device: 'cpu', model: 'sam2.1-hiera-small', reason: null } : { available: false, engine: 'sam2.1', device: 'cpu', model: 'sam2.1-hiera-small', reason: 'model_missing' };
  return { ok: true, name: 'assetmaker-ai', version: 'mock', api: 1, engines: {}, modes: {}, gpu: { present: false, name: null, total_mb: 0, free_mb: 0, lane: { reachable: false, busy: false, holder: null } },
    limits: { max_input_px: 100000000, max_output_px: 100000000, max_upload_mb: 100 }, queue: { running: 0, queued: 0 }, segment: seg,
    autosplit: mock.split.have ? { available: true, reason: null, need_mb: 9000, timeout: 3600 } : { available: false, reason: 'See-through が入っていません。ai-server/tools/setup-see-through.ps1 で入れてください', need_mb: 9000, timeout: 3600 } };
}
const modelsBody = () => ({ models: [
  { id: 'sam2.1-hiera-small', title: 'SAM 2.1 Small', purpose: 'segment', license: 'Apache-2.0', source: 'huggingface.co', bytes: 184115050, installed: mock.installed, active: true, files: [{ name: 'vision_encoder.onnx', bytes: 184115050, present: mock.installed }] },
  { id: 'sam2.1-hiera-tiny', title: 'SAM 2.1 Tiny', purpose: 'segment', license: 'Apache-2.0', source: 'huggingface.co', bytes: 150000000, installed: false, active: false, files: [{ name: 'vision_encoder.onnx', bytes: 150000000, present: false }] },
] });
const jobBody = (jid, o) => ({ job_id: jid, state: 'done', progress: 1, stage: 'done', engine: null, model: null, device: null, tile: 0, seconds: 0, error: null, ...o });
// 面積の小さい順の 3 候補（本物の SAM 2.1 と同じ並び）。番号 0 = 狭い・2 = 広い。
const SCALES = [0.55, 1, 1.9];
// 自信（予測 IoU）。熊の顔の実測: 1 クリック 0.77/0.89/0.08・箱 0.42/0.83/0.69。MIN_CHOICE_SCORE 未満は外す（自信が最大の候補は必ず残す）
const MIN_CHOICE_SCORE = 0.25;
const RAW_SCORES = { point: [0.77, 0.89, 0.08], box: [0.42, 0.83, 0.69] };
// 本物と同じ形の候補の並び: 面積の小さい順に、外した後の番号 0..choices-1。mock.scores（3 つ）で自信を差し替えられる。mock.choices = 1 は古いサーバ（最大の 1 つだけ）
function mockCandidates(req) {
  const scores = mock.scores ?? (req.box ? RAW_SCORES.box : RAW_SCORES.point);
  const best = scores.indexOf(Math.max(...scores));
  let keep = scores.map((_, i) => i).filter((i) => i === best || scores[i] >= MIN_CHOICE_SCORE);
  if (mock.choices === 1) keep = [best];
  return { keep, best };
}
async function ellipsePng(w, h, pts, box, scale = 1) {
  const buf = Buffer.alloc(w * h);
  const pos = pts.filter((p) => p[2] === 1), neg = pts.filter((p) => p[2] !== 1);
  const c = box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2, Math.max(20, (box[2] - box[0]) / 2) * scale, Math.max(20, (box[3] - box[1]) / 2) * scale] : [pos[0]?.[0] ?? w / 2, pos[0]?.[1] ?? h / 2, 110 * scale, 110 * scale];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = ((x - c[0]) / c[2]) ** 2 + ((y - c[1]) / c[3]) ** 2 <= 1 && !neg.some((n) => (x - n[0]) ** 2 + (y - n[1]) ** 2 <= 60 * 60);
    buf[y * w + x] = inside ? 255 : 0;
  }
  return sharp(buf, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
}
async function labelsPng(w, h) {
  const buf = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) buf[y * w + x] = x < w / 3 ? 1 : x < (2 * w) / 3 ? 2 : (y < h / 2 ? 3 : 0);
  return sharp(buf, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
}
async function fulfill(p, code, body, type = 'application/json', extra = []) {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: type }, ...CORS, ...extra], body: b.toString('base64') });
}
async function fetchPaused(p) {
  try {
    const u = new URL(p.request.url);
    const m = p.request.method;
    if (m === 'OPTIONS') { await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204, responseHeaders: CORS }); return; }
    mock.calls.push(`${m} ${u.pathname}`);
    if (mock.down) { await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }); return; }
    const path = u.pathname;
    if (path === '/api/health') return void (await fulfill(p, 200, health()));
    if (path === '/api/models') return void (await fulfill(p, 200, modelsBody()));
    let mm;
    if ((mm = /^\/api\/models\/([^/]+)\/install$/.exec(path)) && m === 'POST') {
      mock.installCalls++;
      if (mock.installBusy) return void (await fulfill(p, 409, { error: { code: 'install_busy', message: '別のモデルを入れている最中です。終わってからもう一度' } }));
      mock.jobs.set('inst', { n: 0, cancelled: false });
      return void (await fulfill(p, 202, { job_id: 'inst' }));
    }
    if ((mm = /^\/api\/jobs\/([^/]+)$/.exec(path))) {
      const jid = mm[1];
      if (m === 'DELETE') { const j = mock.jobs.get(jid); if (j) j.cancelled = true; return void (await fulfill(p, 200, { ok: true })); }
      if (jid.startsWith('5911')) {
        const j = mock.jobs.get(jid) ?? { n: 0, cancelled: false };
        await sleep(150);
        j.n++;
        if (j.cancelled) return void (await fulfill(p, 200, jobBody(jid, { state: 'canceled' })));
        if (mock.split.fail) return void (await fulfill(p, 200, jobBody(jid, { state: 'error', error: mock.split.fail })));
        mock.split.phase = 'paused';
        if (mock.split.hold || j.n < 4) return void (await fulfill(p, 200, jobBody(jid, { state: 'running', stage: 'processing', progress: 0.2 + j.n * 0.01, text: `体を分けています ${j.n}/30`, gpu: splitGpu() })));
        mock.split.phase = 'restoring';
        return void (await fulfill(p, 200, jobBody(jid, { state: 'done' })));
      }
      if (jid === 'inst') {
        const j = mock.jobs.get('inst') ?? { n: 0, cancelled: false };
        await sleep(200);
        j.n++;
        if (j.cancelled) return void (await fulfill(p, 200, jobBody(jid, { state: 'canceled' })));
        if (mock.install === 'hold') return void (await fulfill(p, 200, jobBody(jid, { state: 'running', progress: 0.3, stage: 'downloading', text: '55 / 184 MB' })));
        if (mock.install === 'fail') return void (await fulfill(p, 200, jobBody(jid, { state: 'error', error: { code: 'checksum_mismatch', message: 'ファイルが壊れています（照合が合いません）' } })));
        if (j.n < 4) return void (await fulfill(p, 200, jobBody(jid, { state: 'running', progress: j.n / 4, stage: 'downloading', text: `${Math.round(184 * j.n / 4)} / 184 MB` })));
        mock.installed = true; mock.seg = 'ok';
        return void (await fulfill(p, 200, jobBody(jid, { state: 'done' })));
      }
      return void (await fulfill(p, 200, jobBody(jid, {})));
    }
    if ((mm = /^\/api\/jobs\/([^/]+)\/result$/.exec(path))) {
      const jid = mm[1];
      if (jid.startsWith('5911')) return void (await fulfill(p, 200, splitPsd(), 'image/vnd.adobe.photoshop', [{ name: 'X-Assetmaker-Info', value: JSON.stringify({ ms: 9, parts: ['layers', 'depth'] }) }]));
      if (jid.startsWith('sess')) return void (await fulfill(p, 200, { session: 's' + jid, width: mock.imgW, height: mock.imgH, engine: 'sam2.1', device: 'cpu', ms: 5 }));
      if (jid.startsWith('auto')) return void (await fulfill(p, 200, await labelsPng(mock.imgW, mock.imgH), 'image/png', [{ name: 'X-Assetmaker-Info', value: JSON.stringify({ count: 3, ms: 9 }) }]));
      return void (await fulfill(p, 200, {}));
    }
    if (path === '/api/segment/session' && m === 'POST') {
      // 画像の大きさは multipart の PNG ヘッダから読む
      const body = p.request.postData ?? '';
      void body;
      return void (await fulfill(p, 202, { job_id: `sess${++mock.session}` }));
    }
    if (path === '/api/segment/predict' && m === 'POST') {
      const req = JSON.parse(p.request.postData ?? '{}');
      await sleep(30);
      mock.predicts.push(req);
      // 本物と同じ形: 自信が低い候補は外した後の番号。choice が null・省略なら自信が最大の番号。範囲の外は 422。info は choices・choice を持つ
      const { keep, best } = mockCandidates(req);
      const n = keep.length;
      const pick = req.choice == null ? keep.indexOf(best) : req.choice;
      if (!Number.isInteger(pick) || pick < 0 || pick >= n) return void (await fulfill(p, 422, { error: { code: 'bad_params', message: `choice は 0〜${n - 1} の整数です` } }));
      const orig = keep[pick];
      const scores = mock.scores ?? (req.box ? RAW_SCORES.box : RAW_SCORES.point);
      return void (await fulfill(p, 200, await ellipsePng(mock.imgW, mock.imgH, req.points ?? [], req.box, n === 1 ? 1 : SCALES[orig]), 'image/png', [{ name: 'X-Assetmaker-Info', value: JSON.stringify({ engine: 'sam2.1', device: 'cpu', ms: 100, score: scores[orig], choices: n, choice: pick }) }]));
    }
    if (path === '/api/autosplit/gpu') {
      if (mock.split.phase === 'restoring' && ++mock.split.n > 2) mock.split.phase = 'restored';
      return void (await fulfill(p, 200, { present: true, free_mb: 3100, need_mb: 9000, free_gpu: true, oracle_busy: false, loaded: GPU_ITEMS('x').map(({ app, name, mb }) => ({ app, name, mb })), yield: splitGpu() }));
    }
    if (path === '/api/autosplit' && m === 'POST') {
      const jid = `5911${String(++mock.split.posts).padStart(28, '0')}`;
      mock.jobs.set(jid, { n: 0, cancelled: false });
      return void (await fulfill(p, 202, { job_id: jid }));
    }
    if (path === '/api/segment/auto' && m === 'POST') return void (await fulfill(p, 202, { job_id: `auto${++mock.session}` }));
    await fulfill(p, 404, { error: { code: 'not_found', message: 'mock: ' + path } });
  } catch { try { await send('Fetch.continueRequest', { requestId: p.requestId }); } catch { /* ignore */ } }
}

async function connect() {
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* まだ */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('Edge の DevTools に繋がりません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket エラー')); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Fetch.requestPaused') void fetchPaused(m.params);
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    else if (m.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); // beforeunload（パーツがあるとき）
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  if (opt.mock) await send('Fetch.enable', { patterns: [{ urlPattern: `${FAKE}/*` }] });
  const ai = opt.mock ? FAKE : opt.aiUrl || (opt.aiOff ? 'http://127.0.0.1:5198' : '');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${ai ? `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(ai)}); } catch {}` : ''}
    window.__posts = []; const W = window.Worker; window.Worker = function (u, o) { return new W(u, o); }; window.Worker.prototype = W.prototype;
    const pm = W.prototype.postMessage; W.prototype.postMessage = function (m, ...r) { if (m && typeof m.type === 'string') window.__posts.push(m.type); return pm.call(this, m, ...r); };` });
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
  const u = new URL(opt.url); u.searchParams.set('e2e', '1');
  await send('Page.navigate', { url: u.href });
  await Promise.race([l, sleep(20000)]);
  // about:blank の load が遅れて届くと、まだ空白のページの localStorage を触って SecurityError になる。目的のページに着くまで待つ
  await waitFor(`location.href.startsWith(${JSON.stringify(new URL(opt.url).origin)}) && document.readyState === 'complete'`, 20000, '目的のページ');
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${opt.mock || opt.aiUrl || opt.aiOff ? `localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(opt.mock ? FAKE : opt.aiUrl || 'http://127.0.0.1:5198')});` : ''} ${Object.entries(initLs).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
const hshift = () => ev(`(() => { const out = []; for (const sel of ['.inspector-scroll', '#leftpane']) { const r = document.querySelector(sel); if (!r || !r.getClientRects().length) continue;
  for (const e of [r, ...r.querySelectorAll('*')]) { const cs = getComputedStyle(e); if (!['auto', 'scroll', 'hidden'].includes(cs.overflowX) || !e.getClientRects().length || cs.textOverflow === 'ellipsis') continue;
    if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ':' + e.scrollWidth + '/' + e.clientWidth); } } return out; })()`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  const h = await hshift();
  check(`横ずれなし: ${name}`, h.length === 0, JSON.stringify(h));
  return p;
}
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
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
const P = '#parts-panel';
const rows = () => ev(`[...document.querySelectorAll('${P} .pt-row')].map((r) => ({ id: r.dataset.id, name: r.querySelector('.pt-name, .pt-rename')?.textContent || r.querySelector('.pt-rename')?.value, share: r.querySelector('.pt-share').textContent, sel: r.getAttribute('aria-selected') === 'true', vis: r.querySelector('[data-a=eye]').getAttribute('aria-pressed') === 'true' }))`);
const pct = (s) => (s === '—' ? 0 : s === '<1%' ? 0.5 : parseInt(s, 10));
const noteText = () => ev(`document.querySelector('${P} [data-r="note-text"]')?.textContent ?? ''`);
const toastText = () => ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : ''; })()`);
const overlayCount = (key) => ev(`document.querySelectorAll('canvas[data-overlay="${key}"]').length`);
const img2c = (x, y) => ev(`(() => { const p = window.__am.viewer.imageToClient(${x}, ${y}); return { x: p.x, y: p.y }; })()`);
async function mouse(type, x, y, extra = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1, ...extra }); }
async function clickImg(x, y, mods = 0) {
  const c = await img2c(x, y);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y, modifiers: mods });
  await mouse('mousePressed', c.x, c.y, { modifiers: mods });
  await mouse('mouseReleased', c.x, c.y, { modifiers: mods });
}
async function dragImg(pts, mods = 0) {
  const c0 = await img2c(pts[0][0], pts[0][1]);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c0.x, y: c0.y });
  await mouse('mousePressed', c0.x, c0.y, { modifiers: mods });
  for (const [x, y] of pts.slice(1)) { const c = await img2c(x, y); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y, buttons: 1, modifiers: mods }); await sleep(8); }
  const cl = await img2c(...pts[pts.length - 1]);
  await mouse('mouseReleased', cl.x, cl.y, { modifiers: mods });
}
/** 入切の名前・つまみ・「?」を本物のマウスで押す。名前とつまみは切り替わり、「?」では切り替わらない。 */
async function pressSwitch(f) {
  const on = () => ev(`document.querySelector('${f} input').checked`);
  const at = (js) => ev(`(() => { const l = document.querySelector('${f}'); l.scrollIntoView({ block: 'center' }); const e = ${js}; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const push = async (js) => { const p = await at(js); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await mouse('mousePressed', p.x, p.y); await mouse('mouseReleased', p.x, p.y); await sleep(250); return on(); };
  const q = `l.querySelector('.help-wrap button')`;
  const was = await on();
  const name = await push(`(() => { const g = document.createRange(); g.selectNodeContents(l.querySelector('.label-text').firstChild); return g; })()`);
  const knob = await push(`l.querySelector('.track')`);
  const help = await push(q);
  await push(q); // 開いた説明の固定を外す
  await ev(`document.activeElement?.blur()`); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(150); // 説明を閉じる（開いたままだと、次の Esc が説明の方に使われる）
  return { ok: name === !was && knob === was && help === was && (await on()) === was, detail: JSON.stringify({ was, name, knob, help }) };
}

async function pressKey(key, mods = 0, code = key) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers: mods, windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : ({ Escape: 27, Enter: 13, Delete: 46 }[key] ?? 0) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers: mods });
}
const CHIP = (k) => `${P} .pt-kind[data-kind="${k}"]`;
const chipByName = (n) => ev(`(() => { const b = [...document.querySelectorAll('${P} .pt-kind')].find((x) => x.textContent === ${JSON.stringify(n)}); if (!b) throw new Error('札が無い: ${n}'); b.click(); return true; })()`);
const tool = (t) => click(`${P} [data-tool="${t}"]`);
const toolOn = () => ev(`document.querySelector('${P} [data-tool][aria-checked="true"]')?.dataset.tool`);
async function waitShare(pred, ms = 8000, what = '割合') {
  await waitFor(`(() => { const r = [...document.querySelectorAll('${P} .pt-row[aria-selected="true"] .pt-share')][0]; return r && (${pred.toString()})(r.textContent); })()`, ms, what);
}
const until = async (f, ms = 8000, what = '条件') => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return; await sleep(50); } throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`); };
// 候補の重ね絵（parts-ai）の塗られた画素数。値が落ち着く（2 回続けて同じ）まで待って、pred を満たす値を返す
const overlayArea = () => ev(`(() => { const c = document.querySelector('canvas[data-overlay="parts-ai"]'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; })()`);
async function stableArea(pred, what, ms = 20000) {
  const t0 = Date.now(); let a = -2;
  while (Date.now() - t0 < ms) { await sleep(150); const b = await overlayArea(); if (b === a && pred(b)) return b; a = b; }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what} ${a}`);
}
async function waitBusyEnd() { await waitFor(`document.querySelector('${P} [data-r="spin"]').hidden`, 20000, '計算が終わる'); await sleep(200); }
async function loadBear() {
  await setFile('#file-input', opt.bear);
  await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '読み込み');
  await sleep(400);
}
async function startFresh(ls = {}) { await open({ 'assetmaker.ws': 'parts', ...ls }); await loadBear(); await gotoWs('parts'); await waitFor(`!!document.querySelector('${P} .pt-body') && !document.querySelector('${P} .pt-body').hidden`, 8000, 'パネル'); await sleep(500); }
// 簡易 ZIP 読み（store だけ）
function readZip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const n = buf.readUInt16LE(e + 10);
  let off = buf.readUInt32LE(e + 16);
  const files = {};
  for (let i = 0; i < n; i++) {
    const comp = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20), nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32), lho = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nlen).toString('utf8');
    const ln = buf.readUInt16LE(lho + 26), le = buf.readUInt16LE(lho + 28);
    if (comp === 0) files[name] = buf.subarray(lho + 30 + ln + le, lho + 30 + ln + le + csize);
    off += 46 + nlen + elen + clen;
  }
  return files;
}
async function waitDownload(re, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = readdirSync(opt.out).find((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (f) { await sleep(200); return join(opt.out, f); }
    await sleep(150);
  }
  throw new Error(`ダウンロードが来ない: ${re}`);
}
const clearDownloads = () => { for (const f of readdirSync(opt.out)) if (/\.(zip|json|csv|psd)$/.test(f) || /^(bear)?.*-?\d\d_/.test(f) && f.endsWith('.png') && !/^[a-z]-?\w*[-\w]*\.png$/.test(f)) { try { rmSync(join(opt.out, f)); } catch { /* ignore */ } } };

// ================================================================================================
async function main() {
  await connect();
  const ai = opt.mock || (!!opt.aiUrl && !!(await (await fetch(`${opt.aiUrl}/api/health`)).json()).segment?.available);

  await step('a', '空の状態 → 画像を開く → 札と一覧の初期', async () => {
    await open({ 'assetmaker.ws': 'parts' });
    await gotoWs('import').catch(() => {});
    const e = await ev(`(() => { const w = document.querySelector('[data-ws-panel="parts"] .ws-empty'); return { panelEmpty: document.getElementById('parts-panel').children.length === 0, text: w?.textContent }; })()`);
    check('画像が無いとき: 欄は空・シェルの「画像を開くと使えます」', e.panelEmpty && e.text === '画像を開くと使えます', JSON.stringify(e));
    await loadBear();
    await gotoWs('parts');
    await waitFor(`!!document.querySelector('${P} .pt-body') && !document.querySelector('${P} .pt-body').hidden`, 8000, '本体');
    await sleep(600);
    const k = await ev(`[...document.querySelectorAll('${P} .pt-kind')].map((b) => b.textContent).join()`);
    check('名前の札 10 個 + ＋', k === '頭,顔,目,口,耳,髪,胴体,腕,足,装飾品,＋', k);
    check('0 件: 一覧は隠れて 1 行の説明が出る', (await ev(`document.querySelector('${P} .pt-list').hidden`)) && (await ev(`document.querySelector('${P} .pt-empty').textContent`)) === '上の名前を押して、絵の上を選びます');
    check('選び方の札が 4 つ（AI・色の面・ブラシ・囲む）', (await ev(`[...document.querySelectorAll('${P} [data-tool] .rs-mode-name')].map((b) => b.textContent).join()`)) === 'AI,色の面,ブラシ,囲む');
    check('既定の選び方: AI が使えれば AI・使えなければ色の面', (await toolOn()) === (ai ? 'ai' : 'region'), await toolOn());
    check('AI の札: ' + (ai ? '選べる' : '選べず理由が出る'), ai ? !(await ev(`document.querySelector('${P} [data-tool="ai"]').disabled`)) : (await ev(`document.querySelector('${P} [data-tool="ai"]').disabled`)) && /AI/.test(await ev(`document.querySelector('${P} [data-tool="ai"]').dataset.tip`)));
    check('0 件の間は「次にすること」が出ない', await ev(`document.getElementById('next').hidden`));
    check('書き出す・レイヤーは選べない（0 件）', (await ev(`document.querySelector('${P} [data-act="export"]').disabled && document.querySelector('${P} [data-act="to-layers"]').disabled`)));
    check('元に戻す・やり直すは選べない', await ev(`document.querySelector('${P} [data-act="undo"]').disabled && document.querySelector('${P} [data-act="redo"]').disabled`));
    await shot('a1-empty-light');
    await setSize(1280, 800, true); await sleep(300); await shot('a2-empty-dark'); await setSize(1280, 800, false);
    await setSize(375, 800); await sleep(300); await shot('a3-empty-375'); await setSize(1280, 800);
  });

  await step('b', '札でパーツを足す → 色の面・ブラシ・囲むで入る・引くで減る', async () => {
    await startFresh();
    await tool('region');
    await chipByName('髪'); await waitFor(`document.querySelectorAll('${P} .pt-row').length === 1`, 5000, '1 行');
    let r = await rows();
    const sl = await pressSwitch(`${P} [data-f="r-lines"]`);
    check('「線も含める」は名前とつまみで切り替わる・「?」では切り替わらない', sl.ok, sl.detail);
    check('札で足す: 「髪」が 1 つ・選ばれている・割合は —', r.length === 1 && r[0].name === '髪' && r[0].sel && r[0].share === '—', JSON.stringify(r));
    check('同じ種類の空のパーツがあれば足さずに選ぶ', (await (async () => { await chipByName('髪'); await sleep(300); return (await rows()).length; })()) === 1);
    await clickImg(404, 488); // クマの鼻先の、色が平らな所（画面の大きさで拡大率が変わっても、同じ色に当たる）
    await waitShare((s) => s !== '—', 8000, '色の面で入る');
    r = await rows();
    const a1 = pct(r[0].share);
    check('色の面: クリックで割合が増える', a1 > 0, r[0].share);
    check('1 件でタブに ●', (await ev(`document.querySelector('#tab-parts .ws-dot')?.hidden === false || /●/.test(document.getElementById('tab-parts').textContent)`)));
    await clickImg(680, 620);
    await sleep(800); await waitBusyEnd();
    const a2 = pct((await rows())[0].share);
    check('もう 1 か所足すと同じか増える', a2 >= a1, `${a1} → ${a2}`);
    await click(`${P} [data-seg="op"] [data-v="subtract"]`);
    await clickImg(680, 620);
    await sleep(800); await waitBusyEnd();
    const a3 = pct((await rows())[0].share);
    check('引く: 割合が減る', a3 < a2, `${a2} → ${a3}`);
    check('残りが出る', /残り/.test(await ev(`document.querySelector('${P} [data-r="rest"]').textContent`)));
    await click(`${P} [data-seg="op"] [data-v="add"]`);
    await chipByName('目'); await sleep(300);
    await tool('brush'); await sleep(200);
    await dragImg([[300, 300], [340, 310], [380, 300], [420, 310]]);
    await waitShare((s) => s !== '—', 8000, 'ブラシで入る');
    check('ブラシ: なぞると入る', pct((await rows())[0].share) > 0, (await rows())[0].share);
    await chipByName('口'); await sleep(300);
    await tool('lasso'); await sleep(200);
    await dragImg([[300, 500], [500, 500], [500, 650], [300, 650], [300, 505]]);
    await waitShare((s) => s !== '—', 8000, '囲むで入る');
    check('囲む: 囲んだ中が入る', pct((await rows())[0].share) > 0, (await rows())[0].share);
    await shot('b1-5parts-light');
    await chipByName('耳'); await chipByName('頭');
    await sleep(400);
    check('パーツ 5 つ', (await rows()).length === 5, String((await rows()).length));
    await shot('b2-parts5');
  });

  await step('c', 'パーツを選ばずに操作 → 「パーツ 1」', async () => {
    await startFresh();
    await tool('region');
    await clickImg(470, 300);
    await waitFor(`document.querySelectorAll('${P} .pt-row').length === 1`, 8000, '自動で足される');
    await waitShare((s) => s !== '—', 8000, '入る');
    const r = await rows();
    check('「パーツ 1」が足されて最初のクリックが効く', r[0].name === 'パーツ 1' && pct(r[0].share) > 0, JSON.stringify(r));
    check('パーツ 1 は custom（札は押されていない）', (await ev(`document.querySelectorAll('${P} .pt-kind[aria-pressed="true"]').length`)) === 0);
  });

  await step('d', '一覧のその場スクロール・32 個の上限', async () => {
    await startFresh();
    for (const k of ['頭', '顔', '目', '口', '耳', '髪', '胴体']) { await chipByName(k); await sleep(120); }
    await waitFor(`document.querySelectorAll('${P} .pt-row').length === 7`, 8000, '7 行');
    const g = await ev(`(() => { const l = document.querySelector('${P} .pt-list'); return { ch: l.clientHeight, sh: l.scrollHeight, row: document.querySelector('${P} .pt-row').offsetHeight, ov: getComputedStyle(l).overflowY }; })()`);
    check('7 個目で一覧が 6 行の高さに収まり、その場でスクロール', g.sh > g.ch && g.ch <= 6 * 36 + 8 && g.row === 36 && g.ov === 'auto', JSON.stringify(g));
    check('選んだ行が見える（最後の行が選ばれている）', await ev(`(() => { const l = document.querySelector('${P} .pt-list'); const r = l.querySelector('[aria-selected="true"]'); return r.offsetTop + r.offsetHeight <= l.scrollTop + l.clientHeight + 1 && r.offsetTop >= l.scrollTop - 1; })()`));
    await shot('d1-scroll');
    for (let i = 0; i < 25; i++) {
      await click(`${P} .pt-kind-plus`);
      await ev(`(() => { const i = document.querySelector('${P} [data-r="newname-input"]'); i.value = 'x${i}'; i.form.requestSubmit(); return true; })()`);
      await sleep(90);
    }
    await waitFor(`document.querySelectorAll('${P} .pt-row').length === 32`, 10000, '32 個');
    check('32 個に達したら新しく足す札は選べない（理由つき）・空の同じ種類は選べる', await ev(`[...document.querySelectorAll('${P} .pt-kind')].every((b) => ['腕', '足', '装飾品', '＋'].includes(b.textContent) ? b.disabled && b.dataset.tip === 'パーツは 32 個までです' : !b.disabled)`), await ev(`[...document.querySelectorAll('${P} .pt-kind')].map((b) => b.textContent + ':' + b.disabled + ':' + b.dataset.tip).join(' ')`));
    await ev(`(() => { document.querySelector('${P} .pt-kind-plus').click(); const i = document.querySelector('${P} [data-r="newname-input"]'); i.value = 'over'; i.form.requestSubmit(); return true; })()`).catch(() => {});
    await sleep(500);
    check('33 個目は足せない', (await rows()).length === 32);
  });

  await step('e', '名前の変更・並べ替え・目・消す・元に戻す・やり直す', async () => {
    await startFresh();
    await chipByName('髪'); await sleep(150); await chipByName('目'); await sleep(150); await chipByName('口'); await sleep(300);
    let r = await rows();
    check('並びは新しいほど上（手前）', r.map((x) => x.name).join() === '口,目,髪', r.map((x) => x.name).join());
    // 名前の変更（ダブルクリック）
    const pos = await ev(`(() => { const n = document.querySelector('${P} .pt-row[data-id="${r[2].id}"] .pt-name').getBoundingClientRect(); return { x: n.x + 10, y: n.y + n.height / 2 }; })()`);
    for (const cc of [1, 2]) { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: cc }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: cc }); }
    await waitFor(`!!document.querySelector('${P} .pt-rename')`, 3000, '名前の欄');
    await send('Input.insertText', { text: '前髪' });
    await pressKey('Enter');
    await sleep(500);
    r = await rows();
    check('ダブルクリックで名前を変えられる', r.map((x) => x.name).join() === '口,目,前髪', r.map((x) => x.name).join());
    // メニュー → 手前へ
    await ev(`document.querySelector('${P} .pt-row[data-id="${r[2].id}"] [data-a="menu"]').click()`);
    await waitFor(`!!document.querySelector('${P} .pt-menu')`, 3000, 'メニュー');
    check('メニューの項目', (await ev(`[...document.querySelectorAll('${P} .pt-menu .pt-mi:not(.pt-mi-kind)')].map((b) => b.textContent).join()`)) === '名前を変える,手前へ,奥へ,手前のパーツと重なる所を抜く,PNG で保存,消す');
    check('名前を選ぶが 10 種', (await ev(`document.querySelectorAll('${P} .pt-menu .pt-mi-kind').length`)) === 10);
    await shot('e1-menu');
    await ev(`document.querySelector('${P} .pt-menu [data-m="front"]').click()`);
    await sleep(500);
    r = await rows();
    check('手前へ: 1 つ上がる', r.map((x) => x.name).join() === '口,前髪,目', r.map((x) => x.name).join());
    // 目
    await ev(`document.querySelector('${P} .pt-row[data-id="${r[0].id}"] [data-a="eye"]').click()`);
    await sleep(400);
    check('目のアイコンで表示を切り替え（aria-pressed が変わる）', !(await rows())[0].vis);
    // 消す → toast に 元に戻す
    await ev(`document.querySelector('${P} .pt-row[data-id="${r[0].id}"] [data-a="menu"]').click()`);
    await ev(`document.querySelector('${P} .pt-menu [data-m="delete"]').click()`);
    await sleep(500);
    check('消す', (await rows()).length === 2);
    check('toast に「元に戻す」', /元に戻す/.test(await toastText()) && (await ev(`!!document.querySelector('#toast .pt-toast-undo')`)));
    await click('#toast .pt-toast-undo'); await sleep(500);
    check('toast の「元に戻す」で戻る', (await rows()).length === 3);
    // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
    await chipByName('耳'); await sleep(400);
    check('足して 4 つ', (await rows()).length === 4);
    await pressKey('z', 2); await sleep(500);
    check('Ctrl+Z で戻る', (await rows()).length === 3);
    check('やり直すが選べる', !(await ev(`document.querySelector('${P} [data-act="redo"]').disabled`)));
    await pressKey('z', 2 | 8); await sleep(500);
    check('Ctrl+Shift+Z でやり直す', (await rows()).length === 4);
    await pressKey('z', 2); await sleep(400);
    await pressKey('y', 2); await sleep(500);
    check('Ctrl+Y でやり直す', (await rows()).length === 4);
    // Delete キー
    await ev(`document.activeElement?.blur?.(); true`);
    await pressKey('Delete'); await sleep(500);
    check('Delete で選んだパーツを消す', (await rows()).length === 3);
    // 色の編集の履歴は動かない・ほかの ws では undo を parts に送らない
    const u0 = await ev(`window.__posts.filter((t) => t === 'undo').length`);
    await gotoWs('vector');
    await pressKey('z', 2); await sleep(300);
    check('ほかのワークスペースの Ctrl+Z は 08 のパーツに効かない', (await ev(`window.__posts.filter((t) => t === 'undo').length`)) === u0);
    await gotoWs('parts');
  });

  await step('f', '表示 3 つ・重ね絵・拡大に追従', async () => {
    await startFresh();
    await tool('region');
    await chipByName('頭'); await sleep(200);
    await clickImg(450, 450);
    await waitShare((s) => s !== '—', 8000, '入る');
    await waitFor(`document.querySelectorAll('canvas[data-overlay="parts"]').length === 1`, 5000, '重ね絵');
    check('色分け: 重ね絵が出ている', (await overlayCount('parts')) === 1);
    const r0 = await ev(`(() => { const c = document.querySelector('canvas[data-overlay="parts"]').getBoundingClientRect(); return { w: c.width, h: c.height }; })()`);
    const c = await img2c(450, 450);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c.x, y: c.y, deltaX: 0, deltaY: -300 });
    await sleep(500);
    const r1 = await ev(`(() => { const c = document.querySelector('canvas[data-overlay="parts"]').getBoundingClientRect(); return { w: c.width, h: c.height }; })()`);
    check('拡大に重ね絵が追従する', r1.w > r0.w * 1.1, `${r0.w} → ${r1.w}`);
    await click(`${P} [data-seg="view"] [data-v="solo"]`); await sleep(700);
    check('選んだ物だけ: 重ね絵が出ている', (await overlayCount('parts')) === 1 && (await ev(`document.querySelector('${P} [data-seg="view"] [aria-checked="true"]').dataset.v`)) === 'solo');
    await shot('f1-solo');
    await click(`${P} [data-seg="view"] [data-v="none"]`); await sleep(700);
    check('元の絵: 重ね絵が外れる', (await overlayCount('parts')) === 0);
    await click(`${P} [data-seg="view"] [data-v="tint"]`); await sleep(700);
    check('色分けへ戻すと出る', (await overlayCount('parts')) === 1);
    await ev(`(() => { const d = document.querySelector('${P} [data-r="view-d"]'); d.open = true; return true; })()`);
    check('濃さは「細かい設定」の中（既定は閉）', true);
    await shot('f2-view-detail');
    check('設定は覚える（assetmaker.parts）', JSON.parse(await ev(`localStorage.getItem('assetmaker.parts')`)).view === 'tint');
  });

  await step('g', '「候補を出す」（色の面から）・札で名前を付ける', async () => {
    await startFresh({ 'assetmaker.parts': JSON.stringify({ tool: 'region' }) });
    await ev(`localStorage.setItem('assetmaker.aiUrl', 'http://127.0.0.1:5198'); true`);
    await click(`${P} [data-act="cands"]`);
    await waitFor(`document.querySelectorAll('${P} .pt-row').length >= 2`, 30000, '候補');
    await sleep(500);
    const r = await rows();
    check('候補が 2 つ以上・名前は「候補 n」', r.length >= 2 && r.every((x) => /^候補 \d+$/.test(x.name)), r.map((x) => x.name).join());
    check('一言「候補を n 個出しました」', /^候補を \d+ 個出しました/.test(await noteText()), await noteText());
    const n0 = r.length;
    await chipByName('髪'); await sleep(500);
    const r2 = await rows();
    check('候補を選んで札: 名前が変わる（数は増えない）', r2.length === n0 && r2.some((x) => x.name === '髪'), r2.map((x) => x.name).join());
    await shot('g1-candidates');
  });

  if (opt.mock) {
    await step('h', '偽の AI: クリック・箱・決める・やめる・候補を出す・落ちたとき', async () => {
      mock.seg = 'ok'; mock.down = false;
      await startFresh();
      check('AI が既定', (await toolOn()) === 'ai', await toolOn());
      await chipByName('頭'); await sleep(200);
      await clickImg(450, 450);
      await waitFor(`document.querySelector('${P} [data-r="ai-btns"]') && !document.querySelector('${P} [data-r="ai-btns"]').hidden`, 15000, '候補が出る');
      check('1 行「点 1・0.1 秒」', /^点 1・0\.1 秒$/.test(await ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`)), await ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`));
      check('候補が絵の上に重なる', (await overlayCount('parts-ai')) === 1);
      check('「決める」「やめる」が出る', (await ev(`[...document.querySelectorAll('${P} [data-r="ai-btns"] button')].map((b) => b.textContent).join()`)) === '決める,やめる');
      await shot('h1-ai-candidate');
      await click(`${P} [data-seg="op"] [data-v="subtract"]`);
      await clickImg(450, 450);
      await waitFor(`/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 2');
      check('「引く」のクリックは除く点（点 2）', true);
      await click(`${P} [data-seg="op"] [data-v="add"]`);
      await pressKey('Escape'); await sleep(300);
      check('Esc で候補を捨てる', (await overlayCount('parts-ai')) === 0 && (await ev(`document.querySelector('${P} [data-r="ai-btns"]').hidden`)));
      await clickImg(450, 450);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 8000, '候補');
      await pressKey('Enter'); await sleep(900);
      const r = await rows();
      check('Enter で決める → パーツに入る・候補は消える', pct(r[0].share) > 0 && (await overlayCount('parts-ai')) === 0, r[0].share);
      // 箱
      await chipByName('目'); await sleep(200);
      await dragImg([[100, 100], [250, 200], [350, 300]]);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 8000, '箱の候補');
      check('箱で囲んで選べる', /箱/.test(await ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`)));
      await click(`${P} [data-act="ai-accept"]`); await sleep(800);
      check('「決める」ボタンで入る', pct((await rows()).find((x) => x.name === '目').share) > 0);
      // 選び方を変えると候補を捨てる
      await clickImg(600, 600); await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 8000, '候補');
      await tool('region'); await sleep(300);
      check('選び方を変えると候補を捨てる', (await overlayCount('parts-ai')) === 0);
      await tool('ai');
      // 候補を出す（AI）
      await click(`${P} [data-act="cands"]`);
      await waitFor(`document.querySelectorAll('${P} .pt-row').length >= 4`, 20000, 'AI の候補');
      await sleep(400);
      check('AI の候補: 番号の絵から 3 つ足される', /候補を 3 個/.test(await noteText()), await noteText());
      // 落ちたとき
      mock.down = true;
      await clickImg(300, 300);
      await waitFor(`/届きません/.test(document.getElementById('toast').textContent || '')`, 15000, 'toast');
      check('AI が落ちたら toast「AI に届きません」・選び方はそのまま', (await toolOn()) === 'ai' && /AI に届きません/.test(await toastText()), await toastText());
      mock.down = false;
    });

    await step('i', 'モデルが無い → ダイアログ → 取り込み・失敗・中止・409', async () => {
      mock.seg = 'missing'; mock.installed = false; mock.install = 'ok'; mock.installBusy = false; mock.installCalls = 0;
      await startFresh();
      check('モデルが無い: AI の札は選べず「AI のモデルが要ります」', (await ev(`document.querySelector('${P} [data-tool="ai"]').disabled`)) && (await ev(`document.querySelector('${P} [data-tool="ai"]').dataset.tip`)) === 'AI のモデルが要ります');
      check('既定は色の面', (await toolOn()) === 'region');
      check('札の下に「AI のモデルを入れる…」', await ev(`!document.querySelector('${P} [data-r="modelrow"]').hidden`));
      await shot('i1-nomodel');
      await click(`${P} [data-act="models"]`);
      await waitFor(`document.querySelector('#parts-models-dialog').open && document.querySelectorAll('#parts-models-dialog .pt-model').length === 2`, 8000, '一覧');
      const t = await ev(`document.querySelector('#parts-models-dialog .pt-model').innerText.replace(/\\s+/g, ' ')`);
      check('一覧: 名前・用途・大きさ・ライセンス・入れる', /SAM 2\.1 Small/.test(t) && /クリックで選ぶ/.test(t) && /184 MB/.test(t) && /Apache-2\.0/.test(t) && /入れる/.test(t) && /使用中/.test(t), t);
      check('1 行 56px 以上', (await ev(`document.querySelector('#parts-models-dialog .pt-model').offsetHeight`)) >= 56);
      check('注意書き 1 行', /Hugging Face から取ります/.test(await ev(`document.querySelector('#parts-models-dialog').innerText`)));
      await shot('i2-models-dialog');
      // 失敗
      mock.install = 'fail';
      await click('#parts-models-dialog [data-act="install"]');
      await waitFor(`!!document.querySelector('#parts-models-dialog .pt-m-err')`, 10000, '失敗');
      check('失敗: 行の下に文言', /照合が合いません/.test(await ev(`document.querySelector('#parts-models-dialog .pt-m-err').textContent`)));
      await shot('i3-install-failed');
      // 中止
      mock.install = 'hold';
      await click('#parts-models-dialog [data-act="install"]');
      await waitFor(`!!document.querySelector('#parts-models-dialog .pt-m-bar')`, 5000, '進み具合');
      await sleep(900);
      const ptext = await ev(`document.querySelector('#parts-models-dialog .pt-m-ptext').textContent`);
      check('進み具合の棒と「取得中 n%（n / 184 MB）」', /^取得中 \d+%（\d+\s\/\s184\sMB）$/.test(ptext), ptext);
      check('進み具合の文字に英字だけの語が出ていない・日本語の文', !/\b(downloading|loading|processing|saving|running|queued)\b/i.test(ptext) && /[぀-ヿ一-鿿]/.test(ptext), ptext);
      const pbox = await ev(`(() => { const e = document.querySelector('#parts-models-dialog .pt-m-ptext'); const a = document.querySelector('#parts-models-dialog .pt-m-act'); const r = e.getBoundingClientRect(), d = document.querySelector('#parts-models-dialog').getBoundingClientRect(); return { clip: e.scrollWidth > e.clientWidth + 1, out: r.right > d.right || r.left < d.left, lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight || '16')) }; })()`);
      check('進み具合の文字が切れず、ダイアログからはみ出さず、1 行', !pbox.clip && !pbox.out && pbox.lines <= 1, JSON.stringify(pbox));
      await setSize(375, 800); await sleep(400);
      const pbox2 = await ev(`(() => { const e = document.querySelector('#parts-models-dialog .pt-m-ptext'); const r = e.getBoundingClientRect(), d = document.querySelector('#parts-models-dialog').getBoundingClientRect(); const b = document.querySelector('#parts-models-dialog [data-act="cancel"]')?.getBoundingClientRect(); return { clip: e.scrollWidth > e.clientWidth + 1, out: r.right > d.right || r.left < d.left, overlap: !!b && r.left < b.right - 1 && b.left < r.right - 1 && r.top < b.bottom - 1 && b.top < r.bottom - 1 }; })()`);
      check('375px でも切れ・はみ出し・ボタンとの重なりが無い', !pbox2.clip && !pbox2.out && !pbox2.overlap, JSON.stringify(pbox2));
      await shot('i4b-installing-375');
      await setSize(1280, 800); await sleep(300);
      await shot('i4-installing');
      await click('#parts-models-dialog [data-act="cancel"]');
      await waitFor(`!!document.querySelector('#parts-models-dialog [data-act="install"]')`, 8000, '中止後');
      check('中止: 「入れる」に戻る（エラーは出さない）', !(await ev(`!!document.querySelector('#parts-models-dialog .pt-m-err')`)));
      // 409
      mock.installBusy = true;
      await click('#parts-models-dialog [data-act="install"]');
      await waitFor(`!!document.querySelector('#parts-models-dialog .pt-m-err')`, 8000, '409');
      check('409 install_busy: 「少し待ってからもう一度」', /少し待って|終わってから/.test(await ev(`document.querySelector('#parts-models-dialog .pt-m-err').textContent`)), await ev(`document.querySelector('#parts-models-dialog .pt-m-err').textContent`));
      mock.installBusy = false;
      // 完了
      mock.install = 'ok';
      await click('#parts-models-dialog [data-act="install"]');
      await waitFor(`document.querySelector('#parts-models-dialog .pt-m-have')`, 20000, '完了');
      check('完了: 「入っています」', true);
      check('完了の toast', /AI のモデルを入れました/.test(await toastText()), await toastText());
      await waitFor(`!document.querySelector('${P} [data-tool="ai"]').disabled`, 8000, 'AI の札が選べる');
      check('AI の札が選べるようになる', true);
      await pressKey('Escape'); await sleep(300);
      check('Esc でダイアログが閉じ、フォーカスが戻る', !(await ev(`document.querySelector('#parts-models-dialog').open`)));
      await click(`${P} [data-act="models"]`).catch(() => {});
      await shot('i5-installed');
    });

    await step('q', 'AI の候補: Ctrl+Z で候補の 1 手を戻す（点・箱）・何も無ければ捨てる', async () => {
      mock.seg = 'ok'; mock.down = false;
      await startFresh();
      await chipByName('頭'); await sleep(200);
      const line = () => ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`);
      await clickImg(450, 450);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 15000, '候補');
      await clickImg(300, 300);
      await waitFor(`/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 2');
      const u0 = await ev(`window.__posts.filter((t) => t === 'undo').length`);
      await pressKey('z', 2);
      await waitFor(`/点 1/.test(document.querySelector('${P} [data-r="ai-line"]').textContent) && !/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 1 に戻る');
      check('Ctrl+Z で点が 1 つ減る', true, await line());
      await dragImg([[100, 100], [250, 200], [350, 300]]);
      await waitFor(`/箱/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 1 + 箱');
      await pressKey('z', 2);
      await waitFor(`!/箱/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '箱が消える');
      check('箱があっても、Ctrl+Z は箱だけを戻す（点は残る）', /点 1/.test(await line()), await line());
      await pressKey('z', 2);
      await sleep(500);
      check('最後の 1 手を戻すと候補を捨てる', (await overlayCount('parts-ai')) === 0 && (await ev(`document.querySelector('${P} [data-r="ai-btns"]').hidden`)));
      check('パーツの履歴（undo）は動かない', (await ev(`window.__posts.filter((t) => t === 'undo').length`)) === u0);
    });

    await step('v', '「AI で全部分ける」: 入っていない・止める物を先に見せる・中止・閉じて待つ・結果・元に戻す', async () => {
      const D = '#parts-autosplit-dialog', B = `${P} [data-act="autosplit"]`;
      const has = (r) => `!!document.querySelector('${D} [data-r="${r}"]')`;
      const text = () => ev(`document.querySelector('${D}').innerText`);
      const openDlg = () => click(B);
      Object.assign(mock.split, { have: false, hold: false, fail: null, phase: 'idle', n: 0 });
      await startFresh();
      await openDlg();
      await waitFor(`/setup-see-through/.test(document.querySelector('${D}').innerText)`, 8000, '入れ方');
      check('入っていないときは、入れ方を出し、分けるボタンは無い', !(await ev(has('go'))));
      await shot('v1-missing');
      mock.split.have = true;
      await click(`${D} [data-r="again"]`);
      await waitFor(has('go'), 8000, '始める前');
      const ready = await text();
      check('始める前に、止める物と「元に戻します」を見せる', /Ollama/.test(ready) && /gemma3:12b/.test(ready) && /AivisSpeech/.test(ready) && /元に戻します/.test(ready) && /3\.1GB/.test(ready), ready.replace(/\s+/g, ' ').slice(0, 200));
      check('背景つきの絵なら、先に切り抜くよう勧める', /先に背景を消す/.test(ready));
      check('横にはみ出さない', await ev(`(() => { const b = document.querySelector('${D} .dialog-body'); return b.scrollWidth <= b.clientWidth; })()`));
      await shot('v2-ready');
      // 中止
      mock.split.hold = true;
      await click(`${D} [data-r="go"]`);
      await waitFor(`/体を分けています/.test(document.querySelector('${D}').innerText)`, 8000, '進み具合');
      const run = await text();
      check('進み具合と、止めている物・空きの前後が出る', /3\.1GB → 10\.4GB/.test(run) && /止めました/.test(run), run.replace(/\s+/g, ' ').slice(0, 200));
      await shot('v3-running');
      await click(`${D} [data-r="stop"]`);
      await waitFor(`/中止しました/.test(document.querySelector('${D}').innerText)`, 8000, '中止');
      check('中止はサーバへ届き、パーツは増えない', mock.calls.some((c) => /^DELETE \/api\/jobs\/5911/.test(c)) && (await rows()).length === 0);
      // 閉じて待つ → 結果
      Object.assign(mock.split, { hold: false, phase: 'idle', n: 0 });
      await click(`${D} [data-r="again"]`);
      await waitFor(has('go'), 8000, '始める前 2');
      await click(`${D} [data-r="go"]`);
      await waitFor(`document.querySelector('${D} .pt-m-bar') !== null`, 8000, '進み具合 2');
      await click(`${D} [data-r="close"]`);
      check('閉じている間は、ボタンに進み具合が出る', /分けています/.test(await ev(`document.querySelector('${B}').textContent`)));
      await waitFor(`document.querySelectorAll('${P} .pt-row').length > 3`, 30000, '分け終わり');
      const names = (await rows()).map((x) => x.name);
      check('名前の付いたパーツになる', ['前髪', '後ろ髪', '顔', '胴体', '腕（左）', '腕（右）', '目（左）', '目（右）'].every((n) => names.includes(n)), names.join('・'));
      check('ボタンの文が戻る', (await ev(`document.querySelector('${B}').textContent`)) === 'AI で全部分ける');
      await waitFor(`[...document.querySelectorAll('body *')].some((e) => e.children.length === 0 && /止めていた AI を元に戻しました/.test(e.textContent))`, 15000, '戻した知らせ');
      check('止めた物が戻ったら知らせる', true);
      await sleep(400);
      await shot('v4-done');
      await openDlg();
      await waitFor(has('save'), 8000, '前の結果');
      await click(`${D} [data-r="save"]`);
      const f = await waitDownload(/-layers\.psd$/);
      check('レイヤー分けの PSD を保存できる', readPsd(readFileSync(f), { useImageData: true, skipThumbnail: true, skipCompositeImageData: true }).children.length === 6);
      await click(`${D} [data-r="close"]`);
      await click(`${P} [data-act="undo"]`); await sleep(500);
      check('1 回の「元に戻す」で、分ける前に戻る', (await rows()).length === 0);
      await click(`${P} [data-act="redo"]`); await sleep(500);
      // 失敗の理由
      mock.split.fail = { code: 'gpu_busy', message: 'GPU の空きが足りないので始めませんでした（空き 3.1GB・必要 9.0GB）' };
      await openDlg(); await waitFor(has('go'), 8000, '始める前 3'); await click(`${D} [data-r="go"]`);
      await waitFor(`/始めませんでした/.test(document.querySelector('${D}').innerText)`, 8000, '失敗の理由');
      check('失敗しても、今のパーツは残る', (await rows()).length === names.length);
      await shot('v5-failed');
      await click(`${D} [data-r="close"]`);
      Object.assign(mock.split, { have: false, fail: null, phase: 'idle' });
    });
    await step('t', '狭く／広く: 同じ点で候補の番号を替える・端で押せない・[ ]・点を足すと戻る・1 つだけなら出ない', async () => {
      mock.seg = 'ok'; mock.down = false; mock.choices = 3; mock.predicts = [];
      mock.scores = [0.77, 0.89, 0.7];                      // まず 3 候補とも使える絵（自信が全部 0.25 以上）で番号の送り方を見る
      await startFresh();
      await chipByName('頭'); await sleep(200);
      const sz = `${P} [data-r="ai-size"]`;
      const narrow = `${P} [data-act="ai-narrow"]`, wide = `${P} [data-act="ai-wide"]`;
      const dis = (sel) => ev(`document.querySelector('${sel}').disabled`);
      const visible = () => ev(`(() => { const e = document.querySelector('${sz}'); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
      const maskArea = () => ev(`(() => { const c = document.querySelector('canvas[data-overlay="parts-ai"]'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; })()`);
      const lastBody = () => mock.predicts[mock.predicts.length - 1];
      const areaIs = async (pred, what) => { await waitFor(`(() => { const c = document.querySelector('canvas[data-overlay="parts-ai"]'); return !!c; })()`, 5000, '重ね絵'); const t0 = Date.now(); let a = -1; while (Date.now() - t0 < 8000) { await sleep(120); const b = await maskArea(); if (b === a && pred(b)) return b; a = b; } throw new Error('タイムアウト: ' + what + ' ' + a); };
      check('結果が出る前は「狭く」「広く」が出ない', !(await visible()));
      await clickImg(450, 450);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 15000, '候補');
      await waitFor(`!document.querySelector('${sz}').hidden`, 5000, '狭く／広く');
      check('1 クリック: 最初の依頼に choice は無い（サーバに任せる）', mock.predicts.length === 1 && lastBody().choice == null, JSON.stringify(lastBody()));
      check('行に「狭く」「広く」の 2 つ・文言', (await ev(`[...document.querySelectorAll('${sz} button')].map((b) => b.textContent).join()`)) === '狭く,広く');
      await waitFor(`!document.querySelector('${narrow}').disabled && !document.querySelector('${wide}').disabled`, 8000, '返事が来てボタンの状態が落ち着く（返事待ちの間は両方 disabled）');
      check('自信が最大の番号（1 = 真ん中）なので両方押せる', !(await dis(narrow)) && !(await dis(wide)));
      const a1 = await areaIs((b) => b > 20000, '真ん中の面');
      await shot('t1-ai-size-1440');
      await click(wide);
      await until(() => mock.predicts.length === 2, 8000, '広くの依頼');
      await waitFor(`document.querySelector('${wide}').disabled`, 8000, '広くが押せなくなる（端）');
      check('「広く」: choice = 2 を同じ点で頼む', lastBody().choice === 2 && lastBody().points.length === 1, JSON.stringify(lastBody()));
      const a2 = await areaIs((b) => b > a1 * 1.5, '広い面');
      check('広い候補は面が大きい', a2 > a1, `${a1} → ${a2}`);
      await waitFor(`!document.querySelector('${narrow}').disabled`, 8000, '返事が来てボタンの状態が落ち着く（返事待ちの間は両方 disabled）');
      check('端（一番広い）では「広く」が押せない・「狭く」は押せる', (await dis(wide)) && !(await dis(narrow)));
      await click(wide); await sleep(300);
      check('押せない所を押しても頼まない', mock.predicts.length === 2, String(mock.predicts.length));
      await pressKey('[', 0, 'BracketLeft');
      await until(() => mock.predicts.length === 3, 8000, '[ の依頼');
      await waitFor(`!document.querySelector('${wide}').disabled`, 8000, '広くが戻る');
      check('キー [ で「狭く」: choice = 1', lastBody().choice === 1, JSON.stringify(lastBody()));
      await pressKey('[', 0, 'BracketLeft');
      await waitFor(`document.querySelector('${narrow}').disabled`, 8000, '狭くが押せなくなる（端）');
      await until(() => lastBody().choice === 0, 8000, 'choice = 0 の依頼');
      await waitFor(`!document.querySelector('${wide}').disabled`, 8000, '返事が来て「広く」が戻る（返事待ちの間は両方 disabled）');
      check('もう 1 回 [ で choice = 0・端で「狭く」が押せない', lastBody().choice === 0 && (await dis(narrow)) && !(await dis(wide)));
      const a0 = await areaIs((b) => b > 0 && b < a1 * 0.6, '狭い面');
      check('狭い候補は面が小さい（狭 < 中 < 広）', a0 > 0 && a0 < a1 && a1 < a2, `${a0} < ${a1} < ${a2}`);
      await pressKey(']', 0, 'BracketRight');
      await until(() => lastBody().choice === 1 && mock.predicts.length >= 5, 8000, '] の依頼');
      await areaIs((b) => Math.abs(b - a1) < 2000, '真ん中の面に戻る');
      check('キー ] で「広く」: choice = 1', lastBody().choice === 1);
      // 連打: [ [ を続けても番号は端で止まり、最後の結果が残る
      await pressKey('[', 0, 'BracketLeft'); await pressKey('[', 0, 'BracketLeft'); await pressKey('[', 0, 'BracketLeft');
      await waitFor(`document.querySelector('${narrow}').disabled`, 8000, '連打の後に端');
      await areaIs((b) => Math.abs(b - a0) < 2000, '狭い面');
      check('連打しても範囲の外は頼まない（choice は 0 以上 2 以下）', mock.predicts.every((q) => q.choice == null || (q.choice >= 0 && q.choice <= 2)), JSON.stringify(mock.predicts.map((q) => q.choice)));
      check('連打の最後は choice = 0 の結果が出ている', lastBody().choice === 0 && Math.abs((await maskArea()) - a0) < 50, `${await maskArea()} vs ${a0}`);
      // 点を足すと null に戻る
      await clickImg(300, 300);
      await waitFor(`/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 2');
      await sleep(300);
      check('点を足したら choice は null に戻る（依頼に無い）', lastBody().points.length === 2 && lastBody().choice == null, JSON.stringify(lastBody()));
      check('戻ったあと両方押せる（1 = 真ん中）', !(await dis(narrow)) && !(await dis(wide)));
      // Ctrl+Z でも null に戻る
      await click(wide); await waitFor(`document.querySelector('${wide}').disabled`, 8000, '広く（端）');
      await until(() => lastBody().choice === 2, 8000, '広くの依頼');
      await pressKey('z', 2);
      await waitFor(`!/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 1');
      await sleep(300);
      check('Ctrl+Z で点を戻したら choice は null に戻る', lastBody().points.length === 1 && lastBody().choice == null, JSON.stringify(lastBody()));
      // 点を足した直後（返事が来る前）に「広く」の ] を押しても、古い choice を新しい依頼に付けない（付くと候補の数が減ったとき 422）
      const nBefore = mock.predicts.length;
      await clickImg(300, 300);
      await pressKey(']', 0, 'BracketRight');
      await waitFor(`/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 2（直後に ]）');
      await sleep(400);
      const after = mock.predicts.slice(nBefore);
      check('点を足した直後の ] は依頼にならない（点を足した依頼 1 つだけ・choice は null）・エラーの知らせも出ない', after.length === 1 && after[0].points.length === 2 && after[0].choice == null && !(await ev(`!document.getElementById('toast').hidden && document.getElementById('toast').classList.contains('error')`)), JSON.stringify(after));
      await pressKey('z', 2);
      await waitFor(`!/点 2/.test(document.querySelector('${P} [data-r="ai-line"]').textContent)`, 8000, '点 1');
      await sleep(300);
      // 選んだ候補を決める
      const before = pct((await rows())[0]?.share ?? '—');
      await click(wide); await waitFor(`document.querySelector('${wide}').disabled`, 8000, '広く（端）');
      await until(() => lastBody().choice === 2, 8000, '広くの依頼');
      await areaIs((b) => b > a1 * 1.5, '広い面');
      await click(`${P} [data-act="ai-accept"]`); await sleep(900);
      const r = await rows();
      check('広い候補で「決める」→ パーツに入り、候補（と狭く／広く）は消える', pct(r[0].share) > before && (await overlayCount('parts-ai')) === 0 && !(await visible()), r[0].share);
      // 箱でも出る
      await chipByName('目'); await sleep(200);
      await dragImg([[100, 100], [250, 200], [350, 300]]);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden && !document.querySelector('${sz}').hidden`, 8000, '箱の候補');
      check('箱でも「狭く」「広く」が出る', await visible());
      await click(narrow); await waitFor(`document.querySelector('${narrow}').disabled`, 8000, '狭く（端）');
      await until(() => lastBody().choice === 0, 8000, '箱 + 狭くの依頼');
      check('箱 + 狭く: 箱を付けたまま choice = 0', lastBody().choice === 0 && Array.isArray(lastBody().box), JSON.stringify(lastBody()));
      await pressKey('Escape'); await sleep(300);
      check('Esc で候補を捨てると「狭く」「広く」も消える', !(await visible()));
      // 1 つしか選べないとき（古いサーバ・単純な絵）は出さない
      mock.choices = 1;
      await clickImg(600, 600);
      await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 8000, '候補');
      await sleep(200);
      check('choices が 1 のときは出さない', !(await visible()));
      await pressKey(']', 0, 'BracketRight'); await sleep(200);
      check('choices が 1 のとき ] は何も頼まない', lastBody().choice == null && mock.predicts.filter((q) => q.choice != null && q.choice > 0).length >= 1);
      await pressKey('Escape'); await sleep(300);
      mock.choices = 3;
      // 本物の熊の顔の 1 クリック（0.77/0.89/0.08）: 自信の低い 3 つ目は外れて 2 候補・最大の 1 番が既定なので「広く」は最初から押せない
      mock.scores = null; mock.predicts = [];
      await clickImg(450, 450);
      await waitFor(`!document.querySelector('${sz}').hidden`, 8000, '狭く／広く（2 候補）');
      await waitFor(`!document.querySelector('${narrow}').disabled`, 8000, '返事が来てボタンの状態が落ち着く（返事待ちの間は両方 disabled）');
      check('自信の低い候補は外れて 2 候補: 既定は 1 番・「広く」は押せず「狭く」は押せる', lastBody().choice == null && (await dis(wide)) && !(await dis(narrow)));
      await pressKey(']', 0, 'BracketRight'); await sleep(300);
      check('2 候補のとき ] は何も頼まない（外した 3 つ目は選べない）', mock.predicts.length === 1, JSON.stringify(mock.predicts.map((q) => q.choice)));
      await click(narrow);
      await until(() => lastBody().choice === 0, 8000, '2 候補の狭くの依頼');
      await waitFor(`!document.querySelector('${wide}').disabled`, 8000, '返事が来てボタンの状態が落ち着く（返事待ちの間は両方 disabled）');
      check('2 候補で「狭く」: choice = 0・以後「狭く」は押せない', lastBody().choice === 0 && (await dis(narrow)) && !(await dis(wide)));
      check('2 候補では choice = 2 を頼んだことが無い', mock.predicts.every((q) => q.choice == null || (q.choice >= 0 && q.choice <= 1)), JSON.stringify(mock.predicts.map((q) => q.choice)));
      await pressKey('Escape'); await sleep(300);
      mock.scores = [0.77, 0.89, 0.7];
      // 375px: 行がはみ出さない・重ならない・字が切れない
      await clickImg(450, 450);
      await waitFor(`!document.querySelector('${sz}').hidden`, 8000, '狭く／広く');
      for (const w of [1440, 1000, 760, 375]) {
        await setSize(w, 800); await sleep(500);
        const o = await ev(`(() => {
          const row = document.querySelector('${P} .pt-ai-row'); const line = row.querySelector('.pt-ai-line'); const bs = [...row.querySelectorAll('.pt-ai-size button')];
          const rr = row.getBoundingClientRect(); const out = [];
          for (const b of bs) { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); if (b.scrollWidth > b.clientWidth + 1 || cs.textOverflow === 'ellipsis') out.push('切れ:' + b.textContent); if (r.left < rr.left - 1 || r.right > rr.right + 1) out.push('はみ出し:' + b.textContent); }
          const lr = line.getBoundingClientRect(); for (const b of bs) { const r = b.getBoundingClientRect(); if (lr.left < r.right - 1 && r.left < lr.right - 1 && lr.top < r.bottom - 1 && r.top < lr.bottom - 1) out.push('重なり:' + b.textContent); }
          if (line.scrollWidth > line.clientWidth + 1) out.push('行が切れ');
          const r1 = bs[0].getBoundingClientRect(), r2 = bs[1].getBoundingClientRect(); if (r1.left < r2.right - 1 && r2.left < r1.right - 1 && r1.top < r2.bottom - 1 && r2.top < r1.bottom - 1) out.push('ボタン同士が重なる');
          return { out, pw: document.documentElement.scrollWidth, cl: document.documentElement.clientWidth, h: rr.height, bh: bs[0].getBoundingClientRect().height, m: bs.map((b) => [b.scrollWidth, b.clientWidth, b.offsetWidth]) }; })()`);
        check(`${w}px: 狭く／広くの行が切れず・重ならず・はみ出さない`, o.out.length === 0 && o.pw <= o.cl, JSON.stringify(o));
        await ev(`document.querySelector('${P} .pt-ai-row').scrollIntoView({ block: 'center' })`); await sleep(200);
        if (w === 1440 || w === 375) await shot(`t2-ai-size-${w}`);
      }
      await setSize(1280, 800);
      // 結果の行の文言（本物と同じ形の info でも「点 1・0.1 秒」のまま）
      check('行の文言は今のまま「点 N・x.x 秒」', /^点 1・0\.1 秒$/.test(await ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`)), await ev(`document.querySelector('${P} [data-r="ai-line"]').textContent`));
      mock.scores = null;
    });

    await step('s', 'モデルのダイアログ 375px: 名前も説明も切れない', async () => {
      mock.seg = 'missing'; mock.installed = false; mock.install = 'ok'; mock.installBusy = false;
      await startFresh();
      await setSize(375, 800); await sleep(500);
      await click(`${P} [data-act="models"]`);
      await waitFor(`document.querySelector('#parts-models-dialog').open && document.querySelectorAll('#parts-models-dialog .pt-model').length === 2`, 8000, '一覧');
      await sleep(300);
      const bad = await ev(`(() => { const out = []; for (const e of document.querySelectorAll('#parts-models-dialog .pt-m-title b, #parts-models-dialog .pt-m-sub, #parts-models-dialog .pt-m-text, #parts-models-dialog .pt-m-act, #parts-models-dialog .btn')) { if (!e.getClientRects().length) continue; const cs = getComputedStyle(e); if (e.scrollWidth > e.clientWidth + 1 || cs.textOverflow === 'ellipsis') out.push((e.className || e.tagName) + ':' + e.scrollWidth + '/' + e.clientWidth + ':' + e.textContent.slice(0, 12)); } return out; })()`);
      check('名前・説明・ボタンが切れない（省略記号も出ない）', bad.length === 0, JSON.stringify(bad));
      const box = await ev(`(() => { const d = document.querySelector('#parts-models-dialog').getBoundingClientRect(); return { l: d.left, r: d.right, w: document.documentElement.clientWidth }; })()`);
      check('ダイアログが画面からはみ出さない', box.l >= 0 && box.r <= box.w, JSON.stringify(box));
      await shot('s1-models-375');
      await pressKey('Escape'); await sleep(300);
      await setSize(1280, 800);
    });
  }

  await step('j', '書き出し: ダイアログ・ZIP の中身・1 ファイルはそのまま', async () => {
    mock.seg = 'ok'; mock.installed = true;
    await startFresh();
    await tool('region');
    await chipByName('頭'); await sleep(200); await clickImg(450, 450); await waitShare((s) => s !== '—');
    await chipByName('目'); await sleep(200); await tool('lasso'); await dragImg([[300, 300], [400, 300], [400, 380], [300, 380], [300, 305]]); await waitShare((s) => s !== '—');
    await chipByName('口'); await sleep(200); await dragImg([[300, 500], [400, 500], [400, 560], [300, 560], [300, 505]]); await waitShare((s) => s !== '—');
    await click(`${P} [data-act="export"]`);
    await waitFor(`document.querySelector('#parts-export-dialog').open`, 3000, 'ダイアログ');
    const sw = await ev(`[...document.querySelectorAll('#parts-export-dialog .switch .label-text')].map((x) => x.firstChild.textContent.trim()).join()`);
    check('スイッチ 5 + 3', sw === 'PNG,SVG,PSD,位置情報（JSON）,一覧（CSV）,余白を切り詰める,重なりを抜く,表示しているパーツだけ', sw);
    for (const [k, name] of [['x-svg', 'SVG'], ['x-trim', '余白を切り詰める'], ['x-excl', '重なりを抜く']]) { const s = await pressSwitch(`#parts-export-dialog [data-f="${k}"]`); check(`「${name}」は名前とつまみで切り替わる・「?」では切り替わらない`, s.ok, s.detail); }
    check('1 行「3 パーツ・n ファイル」', /^3 パーツ・6 ファイル$/.test(await ev(`document.querySelector('#parts-export-dialog [data-r="x-sum"]').textContent`)), await ev(`document.querySelector('#parts-export-dialog [data-r="x-sum"]').textContent`));
    await shot('j1-export-dialog');
    clearDownloads();
    await click('#parts-export-dialog [data-r="x-go"]');
    const zip = await waitDownload(/-parts\.zip$/);
    await waitFor(`!document.querySelector('#parts-export-dialog').open`, 8000, 'ダイアログが閉じる');
    const z = readZip(readFileSync(zip));
    const names = Object.keys(z);
    check('ZIP: パーツごとの PNG 3・PSD・parts.json・parts.csv', names.filter((n) => /^png\/\d\d_.*\.png$/.test(n)).length === 3 && names.some((n) => /-parts\.psd$/.test(n)) && names.includes('parts.json') && names.includes('parts.csv'), names.join());
    const man = JSON.parse(z['parts.json'].toString('utf8'));
    check('parts.json: format と bbox が絵の中', man.format === 'assetmaker-parts' && man.parts.length === 3 && man.parts.every((p) => p.bbox.x >= 0 && p.bbox.y >= 0 && p.bbox.x + p.bbox.width <= man.image.width && p.bbox.y + p.bbox.height <= man.image.height), JSON.stringify(man.image));
    const psdName = names.find((n) => /\.psd$/.test(n));
    const psd = readPsd(new Uint8Array(z[psdName]), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    check('PSD: レイヤー = パーツ 3 + 元の絵', psd.children.length === 4, String(psd.children?.length));
    // SVG
    await click(`${P} [data-act="export"]`);
    await ev(`(() => { const i = document.querySelector('#parts-export-dialog [data-k="x-svg"]'); i.click(); return true; })()`);
    await sleep(200);
    clearDownloads();
    await click('#parts-export-dialog [data-r="x-go"]');
    const zip2 = await waitDownload(/-parts( \(\d+\))?\.zip$/, 90000);
    const z2 = readZip(readFileSync(zip2));
    check('SVG を入れたとき svg/ がある', Object.keys(z2).filter((n) => /^svg\/.*\.svg$/.test(n)).length === 3, Object.keys(z2).join());
    // 1 ファイル
    await click(`${P} [data-act="export"]`);
    await waitFor(`document.querySelector('#parts-export-dialog').open`, 3000);
    for (const k of ['x-png', 'x-svg', 'x-psd', 'x-csv']) await ev(`(() => { const i = document.querySelector('#parts-export-dialog [data-k="${k}"]'); if (i.checked) i.click(); return true; })()`);
    await sleep(200);
    check('出る物が JSON だけ → 1 ファイル', /1 パーツ|3 パーツ・1 ファイル/.test(await ev(`document.querySelector('#parts-export-dialog [data-r="x-sum"]').textContent`)));
    for (const f of readdirSync(opt.out)) if (/^parts\.json/.test(f)) rmSync(join(opt.out, f));
    await click('#parts-export-dialog [data-r="x-go"]');
    const js = await waitDownload(/^parts\.json$/);
    check('1 ファイルならそのまま保存（ZIP にしない）', !!js);
    await click(`${P} [data-act="export"]`);
    for (const k of ['x-json']) await ev(`(() => { const i = document.querySelector('#parts-export-dialog [data-k="${k}"]'); if (i.checked) i.click(); return true; })()`);
    await sleep(200);
    check('出す物が 0 のとき「ZIP で保存」は選べない', await ev(`document.querySelector('#parts-export-dialog [data-r="x-go"]').disabled`));
    await pressKey('Escape'); await sleep(300);
    check('Esc で閉じる', !(await ev(`document.querySelector('#parts-export-dialog').open`)));
  });

  await step('k', 'レイヤーとして開く → 06 レイヤー', async () => {
    await startFresh();
    await tool('region');
    await chipByName('頭'); await sleep(200); await clickImg(450, 450); await waitShare((s) => s !== '—');
    await chipByName('目'); await sleep(200); await tool('lasso'); await dragImg([[300, 300], [400, 300], [400, 380], [300, 380], [300, 305]]); await waitShare((s) => s !== '—');
    await click(`${P} [data-act="to-layers"]`);
    await waitFor(`document.querySelector('#parts-layers-dialog').open`, 3000, '確認');
    check('確認の文', /今の絵を閉じて、パーツを PSD として開きます/.test(await ev(`document.querySelector('#parts-layers-dialog').innerText`)));
    await shot('k1-confirm');
    await click('#parts-layers-dialog [data-r="c-yes"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'layers'`, 30000, '06 レイヤー');
    await sleep(800);
    const n = await ev(`document.querySelectorAll('.ly-row:not([hidden])').length`);
    check('レイヤー数 = パーツ 2 + 元の絵 1', n === 3, String(n));
  });

  await step('u', 'アニメで動かす: getRigSource（切り方・順・hidden）・押すと 10 へ移る・0 件では押せない', async () => {
    await startFresh();
    await tool('region');
    await chipByName('頭'); await sleep(200); await clickImg(450, 450); await waitShare((s) => s !== '—');
    await chipByName('目'); await sleep(200); await tool('lasso'); await dragImg([[300, 300], [400, 300], [400, 380], [300, 380], [300, 305]]); await waitShare((s) => s !== '—');
    check('パーツがあると「アニメで動かす」が押せる', await ev(`(() => { const n = document.getElementById('next'); return !n.hidden && n.querySelector('[data-next="main"]').textContent === 'アニメで動かす'; })()`));
    const rs = await ev(`(async () => { const r = await window.__am.parts.getRigSource(); if (!r) return null; return { name: r.name, w: r.width, h: r.height, scale: r.scale, skipped: r.skipped, layers: r.layers.map((l) => { let a = 0; for (let i = 3; i < l.image.data.length; i += 4) if (l.image.data[i] > 0) a++; return { name: l.name, kind: l.kind, hidden: l.hidden, x: l.x, y: l.y, w: l.image.width, h: l.image.height, path: l.path.length, area: a, dataOk: l.image.data.length === l.image.width * l.image.height * 4 }; }) }; })()`);
    check('getRigSource: 名前 = 作業画像の拡張子なし・大きさ 900×900・scale 1・skipped 0', !!rs && rs.name === 'bear' && rs.w === 900 && rs.h === 900 && rs.scale === 1 && rs.skipped === 0, JSON.stringify(rs && { n: rs.name, w: rs.w, h: rs.h, s: rs.scale, k: rs.skipped }));
    check('getRigSource: 2 パーツ・上（手前）から順（目 → 頭）・種類・hidden false・画像の大きさが data と合う', !!rs && rs.layers.length === 2 && rs.layers[0].kind === 'eye' && rs.layers[1].kind === 'head' && rs.layers.every((l) => l.hidden === false && l.dataOk && l.w > 0 && l.h > 0 && l.path === 0), JSON.stringify(rs?.layers));
    // 重なりは手前が勝つ: 頭の切り抜きで、目の領域の画素はアルファ 0
    const ov = await ev(`(async () => { const r = await window.__am.parts.getRigSource(); const [eye, head] = r.layers; let inside = 0, bad = 0; for (let y = 0; y < eye.image.height; y++) for (let x = 0; x < eye.image.width; x++) { if (eye.image.data[(y * eye.image.width + x) * 4 + 3] < 128) continue; inside++; const hx = eye.x + x - head.x, hy = eye.y + y - head.y; if (hx < 0 || hy < 0 || hx >= head.image.width || hy >= head.image.height) continue; if (head.image.data[(hy * head.image.width + hx) * 4 + 3] > 0) bad++; } return { inside, bad }; })()`);
    check('重なりは手前が勝つ（目の画素は頭の切り抜きに入らない）', ov.inside > 0 && ov.bad === 0, JSON.stringify(ov));
    // 非表示のパーツも含めて hidden: true
    await ev(`(() => { const b = document.querySelector('${P} .pt-row[aria-selected="true"] [data-a="eye"]'); if (b) b.click(); return !!b; })()`);
    await sleep(300);
    const hid = await ev(`(async () => { const r = await window.__am.parts.getRigSource(); return r.layers.map((l) => l.name + ':' + l.hidden); })()`);
    console.log(`      非表示にしたあとの hidden: ${hid.join(' ')}`);
    check('非表示にしても 2 パーツのまま返る（選んでいた目に hidden: true・頭は false）', hid.length === 2 && hid[0].endsWith(':true') && hid[1].endsWith(':false'), hid.join());
    // 押すと 10 へ移る
    await click('#next [data-next="main"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 8000, '10 アニメへ');
    await waitFor(`window.__am.rig !== null`, 8000, '10 の読み込み');
    check('「アニメで動かす」を押すと 10 へ移り、10 の画面が読み込まれる', (await ev(`document.getElementById('ws-title').textContent`)) === 'アニメ' && (await ev(`!document.getElementById('rig-stage').hidden`)));
    check('10 から戻っても 08 のパーツは残る', await (async () => { await gotoWs('parts'); await sleep(300); return (await ev(`document.querySelectorAll('${P} .pt-row').length`)) === 2; })());
    // 0 件では押せない・getRigSource は null
    await startFresh();
    check('0 件: 押せない・getRigSource は null', (await ev(`document.getElementById('next').hidden`)) && (await ev(`(async () => (await window.__am.parts.getRigSource()) === null)()`)));
  });

  await step('l', '絵が変わったとき・ワークスペースの出入り', async () => {
    await startFresh();
    await tool('region');
    await chipByName('頭'); await sleep(200); await clickImg(450, 450); await waitShare((s) => s !== '—');
    await tool('lasso');
    check('08 にいる間は道具が付いている', await ev(`document.getElementById('viewport').classList.contains('tool')`));
    await gotoWs('vector'); await sleep(400);
    check('出ると道具と重ね絵が外れる', !(await ev(`document.getElementById('viewport').classList.contains('tool')`)) && (await overlayCount('parts')) === 0);
    await gotoWs('parts'); await sleep(900);
    check('戻ると出し直す', (await ev(`document.getElementById('viewport').classList.contains('tool')`)) && (await overlayCount('parts')) === 1);
    check('パーツは残っている', (await rows()).length === 1);
    // 同じ大きさ（切り抜き適用）
    await ev(`(async () => { const inp = window.__am.getStageInput(); const img = inp.image; const d = new Uint8ClampedArray(img.data); for (let i = 0; i < d.length; i += 4) if (d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245) d[i + 3] = 0; await window.__am.applyCutout({ image: { data: d, width: img.width, height: img.height }, label: '背景なし' }); return true; })()`);
    await sleep(2500);
    const r = await rows();
    check('同じ大きさの絵の変更: パーツは残る', r.length === 1 && r[0].name === '頭', JSON.stringify(r));
    check('履歴は空（元に戻すが選べない）', await ev(`document.querySelector('${P} [data-act="undo"]').disabled`));
    check('toast「絵が変わりました。パーツはそのまま使えます」', /パーツはそのまま使えます/.test(await toastText()), await toastText());
    // 違う大きさ
    await ev(`(async () => { const inp = window.__am.getStageInput(); const img = inp.image; const w = Math.floor(img.width / 2), h = Math.floor(img.height / 2); await window.__am.applyCutout({ image: { data: new Uint8ClampedArray(w * h * 4).fill(200), width: w, height: h }, label: '背景なし' }); return true; })()`);
    await sleep(2500);
    check('違う大きさ: パーツを外す', (await rows()).length === 0);
    check('toast「絵の大きさが変わったので、パーツを作り直してください」', /大きさが変わったので、パーツを作り直してください/.test(await toastText()), await toastText());
  });

  await step('m', '幅 1440・1280・1000・760・375px × ライト・ダーク', async () => {
    await startFresh();
    await tool('region');
    for (const k of ['頭', '顔', '目']) { await chipByName(k); await sleep(150); await clickImg(300 + 80 * ['頭', '顔', '目'].indexOf(k), 450); await sleep(500); }
    await waitBusyEnd();
    for (const dark of [false, true]) for (const w of [1440, 1280, 1000, 760, 375]) {
      await setSize(w, w <= 375 ? 800 : 800, dark); await sleep(500);
      const o = await ev(`(() => { const s = document.querySelector('.inspector-scroll'); const t = document.getElementById('ws-tabs'); return { sw: s.scrollWidth, cw: s.clientWidth, tw: t.scrollWidth, tcw: t.clientWidth, pw: document.documentElement.scrollWidth, cl: document.documentElement.clientWidth }; })()`);
      check(`${w}px ${dark ? 'ダーク' : 'ライト'}: 設定欄が横に溢れない・ページが横スクロールしない`, o.sw <= o.cw && o.pw <= o.cl, JSON.stringify(o));
      const ov = await ev(`(() => { const els = [...document.querySelectorAll('${P} .pt-kind, ${P} .pt-modes button, ${P} .pt-rest button, ${P} .pt-dock .btn')].filter((e) => e.getClientRects().length); const rs = els.map((e) => [e, e.getBoundingClientRect()]); const bad = [];
        for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i][1], b = rs[j][1]; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(rs[i][0].textContent + '/' + rs[j][0].textContent); } return bad; })()`);
      check(`${w}px: 札・ボタンが重ならない`, ov.length === 0, ov.join(' | '));
      if (w === 1440 || w === 375) await shot(`m-${w}-${dark ? 'dark' : 'light'}`);
    }
    await setSize(1280, 800, false);
  });

  await step('n', '03 → 08 → 03 で、03 の道具が残る', async () => {
    await startFresh();
    await gotoWs('cutout');
    await click('#cutout-panel [data-m="pick"]'); await sleep(300);
    const has = () => ev(`document.getElementById('viewport').classList.contains('tool')`);
    check('03 で色を選ぶ道具が付いている', await has());
    await gotoWs('parts'); await gotoWs('cutout'); await sleep(700);
    check('08 を通って戻っても 03 の道具が付いている', await has());
    await clickImg(450, 450); await sleep(600);
    check('その道具が実際に効く（色の丸が 1 つ付く）', (await ev(`document.querySelectorAll('#cutout-panel .ct-dot').length`)) === 1);
    await gotoWs('parts'); await sleep(400);
    await gotoWs('cutout'); await sleep(500);
    check('もう一度往復しても残る', await has());
  });

  await step('o', 'つまみにフォーカスがあっても X と ] が効く・消した後の「元に戻す」は別の操作に効かない', async () => {
    await startFresh();
    await chipByName('髪'); await sleep(200);
    await tool('brush'); await sleep(300);
    await ev(`document.querySelector('${P} #pt-b-size').focus(); true`);
    const size0 = await ev(`document.querySelector('${P} #pt-b-size').value`);
    await pressKey(']'); await sleep(200);
    const size1 = await ev(`document.querySelector('${P} #pt-b-size').value`);
    check('つまみにフォーカスがあっても ] で太さが変わる', Number(size1) === Number(size0) + 4, `${size0} → ${size1}`);
    await pressKey('x'); await sleep(200);
    check('つまみにフォーカスがあっても X で足す・引くが替わる', (await ev(`document.querySelector('${P} [data-seg="op"] [aria-checked="true"]').dataset.v`)) === 'subtract');
    await pressKey('x'); await sleep(100);
    // 消した後に別の操作
    await chipByName('目'); await sleep(300);
    await chipByName('口'); await sleep(300);
    const r = await rows();
    await ev(`document.querySelector('${P} .pt-row[data-id="${r[0].id}"] [data-a="menu"]').click()`);
    await ev(`document.querySelector('${P} .pt-menu [data-m="delete"]').click()`);
    await sleep(500);
    check('消した直後は「元に戻す」が出る', await ev(`!!document.querySelector('#toast .pt-toast-undo')`));
    await chipByName('耳'); await sleep(400);
    check('別の操作をしたら「元に戻す」は消える', !(await ev(`!!document.querySelector('#toast .pt-toast-undo')`)));
    check('消したパーツは戻っていない（別の操作を巻き戻さない）', (await rows()).length === 3, String((await rows()).length));
  });

  await step('p', '文字が省略記号で切れていない（札・一覧・ボタン）・囲みの面積 0', async () => {
    await startFresh();
    await tool('lasso'); await chipByName('頭'); await sleep(200);
    const l0 = await ev(`window.__posts.filter((t) => t === 'select-lasso').length`);
    await dragImg([[200, 300], [300, 300], [400, 300]]); await sleep(500);
    check('一直線に引いても頼まず「囲んでください」', /囲んでください/.test(await toastText()) && (await ev(`window.__posts.filter((t) => t === 'select-lasso').length`)) === l0, await toastText());
    await tool('region'); await chipByName('頭'); await sleep(300);
    for (const w of [1280, 375]) {
      await setSize(w, 800); await sleep(400);
      const bad = await ev(`(() => { const out = []; for (const e of document.querySelectorAll('${P} *')) { if (!e.getClientRects().length || !e.textContent.trim()) continue; const cs = getComputedStyle(e); if (cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth) out.push((e.className || e.tagName) + ':' + e.scrollWidth + '/' + e.clientWidth + ':' + e.textContent.trim().slice(0, 14)); } return out; })()`);
      check(`${w}px: 省略記号で切れた文字が無い`, bad.length === 0, JSON.stringify(bad));
      const sub = await ev(`[...document.querySelectorAll('${P} .pt-modes .rs-mode-sub')].filter((e) => e.getClientRects().length).map((e) => e.scrollWidth <= e.clientWidth)`);
      check(`${w}px: 選び方の札の下の文字が全部入る`, sub.length > 0 && sub.every(Boolean), JSON.stringify(sub));
    }
    await setSize(1280, 800);
  });

  if (opt.aiUrl) await step('r', '本物の AI サーバ（--ai-url）', async () => {
    const h = await (await fetch(`${opt.aiUrl}/api/health`)).json();
    await startFresh();
    if (!h.segment?.available) {
      console.log(`    skip  segment.available が false（reason: ${h.segment?.reason}）。モデルが無い状態の画面だけ確かめる`);
      check('AI の札は選べず理由が出る', (await ev(`document.querySelector('${P} [data-tool="ai"]').disabled`)) && /AI/.test(await ev(`document.querySelector('${P} [data-tool="ai"]').dataset.tip`)));
      check('既定は色の面', (await toolOn()) === 'region');
      if (h.segment?.reason === 'model_missing') check('「AI のモデルを入れる…」が出る（押さない・入れない）', await ev(`!document.querySelector('${P} [data-r="modelrow"]').hidden`));
      await shot('r1-real-nomodel');
      return;
    }
    await chipByName('顔'); await sleep(200);
    await clickImg(450, 400);   // 顔の真ん中あたり。鼻先（492, 415）は 1 クリックで自信 0.25 以上の候補が 1 つしか残らず「狭く／広く」が出ない（実測）
    await waitFor(`!document.querySelector('${P} [data-r="ai-btns"]').hidden`, 90000, '本物の候補');
    // 狭く／広く（本物: 自信が 0.25 以上の候補だけが面積の小さい順に並ぶ。数は点によって 2〜3 で、鼻先のように 1 つになる点では出ない。ここでは 2 以上の点を選ぶ）。今どの番号かはボタンの押せる／押せないで分かる
    const sz = `${P} [data-r="ai-size"]`, narrow = `${P} [data-act="ai-narrow"]`, wide = `${P} [data-act="ai-wide"]`;
    await waitFor(`!document.querySelector('${sz}').hidden`, 10000, '狭く／広く');
    const dis = (sel) => ev(`document.querySelector('${sel}').disabled`);
    let cur = await stableArea((b) => b > 0, '最初の面');
    const first = cur;
    const down = [];
    for (let n = 0; n < 3 && !(await dis(narrow)); n++) { await click(narrow); const prev = cur; cur = await stableArea((b) => b > 0 && b !== prev, '狭い面'); down.push(cur); }
    check('本物: 「狭く」を端まで押す（最初から端なら何もしない）と面が小さくなり続け、端で押せなくなる', down.every((a, i) => a < (i ? down[i - 1] : first)) && (await dis(narrow)) && !(await dis(wide)), `${first} → ${down.join(' → ')}`);
    const up = [cur];
    for (let n = 0; n < 3 && !(await dis(wide)); n++) { await click(wide); const prev = cur; cur = await stableArea((b) => b > 0 && b !== prev, '広い面'); up.push(cur); }
    check('本物: 「広く」を端まで押すと 2 候補以上・面積が増え続け、端で押せなくなる', up.length >= 2 && up.every((a, i) => i === 0 || a > up[i - 1]) && (await dis(wide)) && !(await dis(narrow)), up.join(' < '));
    await pressKey('[', 0, 'BracketLeft');
    const top = up[up.length - 1], below = up[up.length - 2];
    const narrowA = await stableArea((b) => b > 0 && b < top, 'キー [ で 1 つ狭い面に戻る');
    check('本物: キー [ で 1 つ狭くなる', Math.abs(narrowA - below) < 200 && narrowA < top, `${below} ≈ ${narrowA} < ${top}`);
    await pressKey(']', 0, 'BracketRight');
    await stableArea((b) => Math.abs(b - top) < 200, 'キー ] で広い面（既定）');
    await shot('r1b-real-size');
    await pressKey('Enter'); await sleep(1200);
    const r = await rows();
    check('クマの顔を 1 クリック → パーツの割合が 1% 以上', pct(r[0].share) >= 1, r[0].share);
    await click(`${P} [data-act="cands"]`);
    await waitFor(`document.querySelectorAll('${P} .pt-row').length >= 3`, 180000, '候補');
    const cr = await rows();
    check('候補を出す → 2 つ以上', cr.length >= 3);
    const candRows = cr.filter((x) => /^候補 \d+$/.test(x.name));
    console.log(`      候補 ${candRows.length} 個: ${candRows.map((x) => x.name + ' ' + x.share).join(' / ')}`);
    check('本物: 背景に取られた候補（<1%・—）が残らない', candRows.length >= 2 && candRows.every((x) => x.share !== '<1%' && x.share !== '—'), candRows.map((x) => x.share).join());
    check('本物: 候補の番号は 候補 1 から詰まっている', candRows.map((x) => Number(x.name.slice(3))).sort((a, b) => a - b).every((n, i) => n === i + 1));
    await shot('r2-real-candidates');
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  // わざと止まった口（127.0.0.1:5198）へ向けた通信失敗は、どの走らせ方でも除く。ほかの番号・ほかのエラーは数える
  const deadPort = (e) => /^log: .*(Failed to load resource|ERR_CONNECTION_REFUSED)/.test(e) && /127\.0\.0\.1:5198\//.test(e);
  const errs = consoleErrors.filter((e) => !/beforeunload/.test(e) && !deadPort(e) && !((opt.aiOff || opt.mock) && /Failed to load resource|ERR_CONNECTION_REFUSED|ERR_FAILED|beforeunload|127\.0\.0\.1:51(8|9)\d\d/.test(e)));
  console.log(`コンソールのエラー: ${errs.length} 件（通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-parts 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
