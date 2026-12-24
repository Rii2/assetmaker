// 復元機能の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。実物の AI サーバにつなぐ。
//
//   node scripts/e2e-restore.mjs --url http://127.0.0.1:5192/ --out-dir C:\tmp\e2e [--steps a,b,c] [--ai-off]
//
// 通常は a・b0（既定の Real-ESRGAN のまま 1 回・GPU が使えない時は案内を検査）・b〜i・k・l〜v を流す（t = 枠: タブ 10 個・Alt+1〜9・Alt+0・上の帯が幅 1440〜1000px で欠けない・幅 375px、u = 切り抜きの段、v = 中央の道具の口、w = 08・09 の枠の口（作業画像・重ね絵・SVG・設定の写し・一括の中央の差し替え）。u・v・w は URL に ?e2e=1 を付けて window.__am を出す）（AI サーバが動いていること）。--ai-off は j だけ（ASSETMAKER_AI=off の preview を別に起こして使う）。
// 各手順を PASS/FAIL で出し、失敗が 1 つでもあれば exit 1。スクリーンショットは --out-dir に残す。
// 素材: --image（既定 D:\AI\outputs\oracle\matte\20260823-114104-TMA-004-Lea-white.png）/ --psd（既定 D:\AI\outputs\vectorize\Lea-layers.psd）
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { aiUrl: '', url: 'http://127.0.0.1:5192/', out: join(tmpdir(), 'e2e-restore'), steps: null, aiOff: false,
  image: 'D:\\AI\\outputs\\oracle\\matte\\20260823-114104-TMA-004-Lea-white.png', imageAlpha: 'D:\\AI\\outputs\\oracle\\matte\\20260823-114104-TMA-004-Lea.png', psd: 'D:\\AI\\outputs\\vectorize\\Lea-layers.psd' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') opt.aiOff = true;
  else if (a === '--ai-url') opt.aiUrl = next();
  else if (a === '--image') opt.image = next();
  else if (a === '--psd') opt.psd = next();
  else if (a === '--image-alpha') opt.imageAlpha = next();
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
mkdirSync(opt.out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
let consoleErrors = [];
let posts = 0;
const results = [];
let failed = 0;

async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}

/** /api/health の応答を書き換える差し替え（null なら素通し）。GPU が無い・デバイスが限られる場合の確認に使う。 */
let healthPatch = null;
async function fetchPaused(p) {
  try {
    if (!healthPatch) { await send('Fetch.continueRequest', { requestId: p.requestId }); return; }
    const r = await fetch(p.request.url);
    const j = await r.json();
    healthPatch(j);
    await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(JSON.stringify(j)).toString('base64') });
  } catch { try { await send('Fetch.continueRequest', { requestId: p.requestId }); } catch { /* ignore */ } }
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
    else if (m.method === 'Fetch.requestPaused') void fetchPaused(m.params);
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.method === 'POST' && /\/api\/restore/.test(m.params.request.url)) posts++;
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  // 新しい Worker の URL を数える（ベクター化が走ったかを見る）
  if (opt.aiUrl) await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!localStorage.getItem('assetmaker.aiUrl')) localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(opt.aiUrl)}); } catch {}` });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__workers = []; const W = window.Worker; window.Worker = function (u, o) { window.__workers.push(String(u)); return new W(u, o); }; window.Worker.prototype = W.prototype;` });
}

async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
/** opt.url に query（{ e2e: '1' } など）を足した URL。 */
function pageUrl(query) {
  if (!query) return opt.url;
  const u = new URL(opt.url);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return u.href;
}
async function open(initLs = {}, query = null) {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: pageUrl(query) });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); ${Object.entries(opt.aiUrl ? { 'assetmaker.aiUrl': opt.aiUrl, ...initLs } : initLs).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
    await sleep(150);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
  return p;
}
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ${sel.replace(/'/g, '')}'); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const key = (code, alt = true) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: ${alt}, bubbles: true })); true`);
const wsNow = () => ev(`document.getElementById('app').dataset.ws`);
/** ワークスペースへ移る（番号に頼らず、タブの data-ws で選ぶ）。 */
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
const workers = () => ev(`window.__workers.filter((u) => /\\/worker-[\\w-]+\\.js/.test(u)).length`);


/** 日本語の説明文が語の途中で折り返していないか。折り返し位置の前後が 句読点・中黒・空白・括弧・英数字（英語の語と日本語の境）のどれでもなければ「途中」とみなす。最後の行が 1 文字だけの孤立も拾う。 */
const WRAP_SELECTORS = '.hint, .hint-line, .lead, .help-pop, .toast, .dialog-summary, .dialog-body p, .dialog-warn li, .lnote, .rs-empty, .rs-server-text, .rs-reason, .rs-pop, .features span, #dl-hint';
const wrapProbe = (sel = WRAP_SELECTORS) => ev(`(() => {
  const OKA = /[\\s。、，．,.!?！？)）」』】〕・:：;；]/, OKB = /[\\s(（「『【〔・]/;
  const bad = [];
  let n = 0;
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) {
    if (!el.getClientRects().length) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const chars = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const rg = document.createRange();
      for (let i = 0; i < t.data.length; i++) {
        rg.setStart(t, i); rg.setEnd(t, i + 1);
        const r = rg.getClientRects()[0];
        if (r && r.width > 0) chars.push({ c: t.data[i], top: r.top, h: r.height });
      }
    }
    if (chars.length < 2) continue;
    n++;
    const lines = [[chars[0]]];
    for (let i = 1; i < chars.length; i++) {
      const a = chars[i - 1], b = chars[i];
      if (b.top > a.top + a.h / 2) {
        lines.push([b]);
        if (!OKA.test(a.c) && !OKB.test(b.c) && !/[\\x21-\\x7e]/.test(a.c) && !/[\\x21-\\x7e]/.test(b.c)) bad.push({ el: (el.id ? '#' + el.id : '.' + el.className.split(' ')[0]), at: chars.slice(Math.max(0, i - 6), i).map((x) => x.c).join('') + '|' + chars.slice(i, i + 6).map((x) => x.c).join('') });
      } else lines[lines.length - 1].push(b);
    }
    const last = lines[lines.length - 1];
    if (lines.length > 1 && last.length <= 1) bad.push({ el: (el.id ? '#' + el.id : '.' + el.className.split(' ')[0]), at: '最終行が 1 文字: ' + last.map((x) => x.c).join('') });
  }
  return { n, bad };
})()`);

// ---- 手順の枠 -------------------------------------------------------------------------------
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
const restoreDone = (ms = 240000) => waitFor(`!document.querySelector('[data-r="card"]').hidden && document.querySelector('[data-r="go"]').textContent !== '中止'`, ms, '復元の完了');
/** 状態欄「W×H でトレース (S×)」から、トレースに渡った元の幅（W/S）を割り出す。 */
function traceSource(st) {
  const m = /(\d+)×\d+ でトレース \(([\d.]+)×\)/.exec(st);
  return m ? Math.round(Number(m[1]) / Number(m[2]) / 10) * 10 : 0;
}
/** 走り切ったあと（go が「中止」でなく・復元後の画像が before と別）。 */
const restoreDone2 = (beforeSrc, ms = 240000) => waitFor(`document.querySelector('[data-r="go"]').textContent !== '中止' && document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(beforeSrc)}`, ms, '再実行の完了');
const metaOf = () => text('[data-r="meta"]');

// ---- シナリオ -------------------------------------------------------------------------------
async function main() {
  await connect();
  const normal = !opt.aiOff;

  if (normal) {
    await step('a', '画像を開く → 復元へ', async () => {
      await open({ 'assetmaker.ws': 'restore' }); // 復元ワークスペースのまま開く（ベクター化が走らないことを見る）
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await gotoWs('restore');
      await sleep(1500);
      check('復元ワークスペースにいる', (await wsNow()) === 'restore');
      check('復元パネルが出ている', await ev(`!document.querySelector('[data-r="body"]').hidden`));
      const chip = (await text('#ai-status'))?.trim();
      check('AI チップが AI: GPU か AI: CPU', chip === 'AI: GPU' || chip === 'AI: CPU', `「${chip}」`);
      check('ベクター化の worker を起こしていない', (await workers()) === 0, `worker 起動数 ${await workers()}`);
      check('状態欄は 元画像 650×650 だけ', /元画像\s*650×650/.test(await text('#stats')) && !/ベクター化中/.test(await text('#stats')), await text('#stats'));
      await shot('a-restore-panel');
      // 出たら走る
      await gotoWs('vector');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
      check('ベクターへ移ると保留していたベクター化が走る', (await workers()) >= 1);
      await gotoWs('restore');
    });

    // 既定（Real-ESRGAN・anime）のまま 1 回流す。GPU が使えない（Oracle 使用中・空き不足）なら案内が出ることを、使えるなら結果の札が出ることを見る。どちらになったかはログに出す。
    await step('b0', '「復元する」（既定のまま = アニメ・Real-ESRGAN・2×）', async () => {
      check('既定の AI はアニメ（Real-ESRGAN）', await ev(`document.querySelector('[data-mode="anime"]').getAttribute('aria-checked') === 'true'`));
      await click('[data-r="go"]');
      await waitFor(`document.querySelector('[data-r="go"]').textContent !== '中止' && (!document.querySelector('[data-r="card"]').hidden || !document.querySelector('[data-r="gpu"]').hidden)`, 240000, '既定の復元の完了か GPU の案内');
      const guided = await ev(`!document.querySelector('[data-r="gpu"]').hidden`);
      const gpuNote = await text('[data-r="gpu-text"]');
      if (guided) {
        console.log(`      結果: GPU が使えない → 案内が出た「${gpuNote}」`);
        check('GPU の案内に理由（Oracle が使用中・空き不足）が出る', /Real-ESRGAN/.test(gpuNote) && /Oracle が使用中・空き不足/.test(gpuNote), gpuNote);
        check('「Real-CUGAN（CPU）で復元する」のボタンがある', /Real-CUGAN（CPU）で復元する/.test(await text('[data-r="cugan"]')));
        check('設定の既定は変わらない（まだアニメ）', await ev(`document.querySelector('[data-mode="anime"]').getAttribute('aria-checked') === 'true'`));
        check('黙って Real-CUGAN には落ちていない（結果の札なし）', await ev(`document.querySelector('[data-r="card"]').hidden`));
      } else {
        const meta = await metaOf();
        console.log(`      結果: GPU で復元できた / ${meta}`);
        check('結果の札（忠実度）が出る', await ev(`!document.querySelector('[data-r="card"]').hidden`));
        check('実行先が GPU（Real-ESRGAN は GPU だけ）', /GPU/.test(meta) && /1300×1300/.test(meta), meta);
        check('案内は出ていない', await ev(`document.querySelector('[data-r="gpu"]').hidden`));
      }
      await shot('b0-default-esrgan');
      // 次の手順のために、画像を開き直して結果と案内を空にする
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await gotoWs('restore');
      await sleep(800);
    });

    await step('b', '「復元する」（イラスト・2×）', async () => {
      check('既定の AI はアニメ（Real-ESRGAN）', await ev(`document.querySelector('[data-mode="anime"]').getAttribute('aria-checked') === 'true'`));
      await click('[data-mode="illustration"]');   // ここから先の確かめは イラスト（Real-CUGAN）・2×・控えめ で行う
      const t = Date.now();
      await click('[data-r="go"]');
      await restoreDone();
      const secs = (Date.now() - t) / 1000;
      const meta = await metaOf();
      console.log(`      復元にかかった時間 ${secs.toFixed(1)} 秒 / ${meta}`);
      check('結果の札（忠実度）が出る', await ev(`!document.querySelector('[data-r="card"]').hidden`));
      check('1300×1300', /1300×1300/.test(meta), meta);
      check('実行先が GPU か CPU', /GPU|CPU/.test(meta), meta);
      check('紫のボタンは「この結果を使う」だけ（「復元する」は secondary）', await ev(`(() => { const p = [...document.querySelectorAll('.rs-dock .btn-primary')].filter((b) => !b.hidden); return p.length === 1 && p[0].dataset.act === 'use' && document.querySelector('[data-r="go"]').classList.contains('btn-secondary'); })()`));
      console.log(`      忠実度: ${await text('[data-r="verdict"]')} / 色 ${await text('[data-r="row-color"]')} / 輪郭 ${await text('[data-r="row-edge"]')} / 透明 ${await text('[data-r="row-alpha"]')}`);
      check('(l) イラスト・2×・控えめ・70%・色を固定 の忠実度が「良好」', (await text('[data-r="verdict"]')) === '良好' && (await ev(`document.querySelectorAll('[data-r="reasons"]:not([hidden])').length`)) === 0);
      check('左の札が「元画像」・右の札が「復元後」', (await text('#tag-left')) === '元画像' && (await text('#tag-right')) === '復元後');
      check('比較の分割線と札が出ている', await ev(`!document.getElementById('viewport').classList.contains('no-vector') && getComputedStyle(document.getElementById('divider')).display !== 'none'`));
      check('状態欄に 復元後 1300×1300', /復元後\s*1300×1300/.test(await text('#stats')), await text('#stats'));
      await shot('b-restored-compare');
    });

    await step('c', '表示の切替（差分・元画像・復元後）と拡大', async () => {
      const labels = await ev(`[...document.querySelectorAll('#view-mode button span')].map((s) => s.textContent).join('/')`);
      check('切替の文言が 比較/並べる/元画像/復元後/差分（Phase 8 で並べるが 比較 の次に入った）', labels === '比較/並べる/元画像/復元後/差分', labels);
      await click('#view-mode [data-value="outlines"]');
      await sleep(400);
      const diff = await ev(`({ orig: getComputedStyle(document.getElementById('img-orig')).visibility, vecSrc: !!document.getElementById('img-vec').getAttribute('src'), ov: document.getElementById('viewport').classList.contains('overlay') })`);
      check('差分: 元画像を隠さず熱の図を重ねる', diff.orig === 'visible' && diff.vecSrc && diff.ov, JSON.stringify(diff));
      await shot('c-diff');
      await click('#view-mode [data-value="original"]');
      check('元画像: 「後」側が消える', await ev(`getComputedStyle(document.getElementById('clip')).display === 'none'`));
      await click('#view-mode [data-value="vector"]');
      check('復元後: 元画像が隠れ、復元後だけ見える', await ev(`getComputedStyle(document.getElementById('img-orig')).visibility === 'hidden' && document.getElementById('img-vec').naturalWidth === 1300`));
      await shot('c-restored-only');
      await click('#view-mode [data-value="compare"]');
      for (let i = 0; i < 10; i++) await click('#zoom-in');
      await sleep(400);
      const z = await text('#zoom-label');
      const px = await ev(`({ orig: document.getElementById('img-orig').classList.contains('pixelated'), vec: document.getElementById('img-vec').classList.contains('pixelated'), nw: document.getElementById('img-orig').naturalWidth, vw: document.getElementById('img-vec').naturalWidth })`);
      console.log(`      拡大 ${z} / ${JSON.stringify(px)}`);
      check('拡大時: 元画像はピクセル表示・復元後は元の 2 倍細かい（1300 対 650）', px.orig && px.nw === 650 && px.vw === 1300);
      check('倍率が 400% 以上で復元後もピクセル表示', parseFloat(z) < 400 || px.vec, `ズーム ${z}`);
      await shot('c-zoomed-compare');
      await click('#zoom-fit');
    });

    await step('d', '強さを動かす → AI を走らせ直さずに結果が変わる', async () => {
      const before = { posts, src: await ev(`document.getElementById('img-vec').getAttribute('src')`), row: await text('[data-r="row-color"]') };
      await ev(`(() => { const r = document.getElementById('rs-strength'); r.value = '20'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(before.src)}`, 15000, '復元後の画像が差し替わる');
      await sleep(600);
      const row = await text('[data-r="row-color"]');
      check('/api/restore への POST が増えない', posts === before.posts, `${before.posts} → ${posts}`);
      check('色のずれの数値が変わる', row !== before.row, `${before.row} → ${row}`);
      check('強さの表示が 20%', (await text('[data-r="strength-out"]')) === '20%');
      await ev(`(() => { const r = document.getElementById('rs-strength'); r.value = '70'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(900);
    });

    await step('k', '幅 1000・760・375px で横スクロールが出ない・ダーク', async () => {
      for (const [w, h] of [[1000, 800], [760, 800], [375, 800]]) {
        await setSize(w, h);
        await sleep(500);
        const m = await ev(`({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: innerWidth })`);
        check(`${w}px: scrollWidth <= innerWidth`, m.sw <= m.iw && m.bw <= m.iw, JSON.stringify(m));
        await shot(`k-restore-${w}`);
      }
      await setSize(1280, 800, true);
      await sleep(600);
      await shot('k-restore-dark');
      check('ダークでも画面が出る', await ev(`getComputedStyle(document.body).backgroundColor !== ''`));
      await setSize(1280, 800, false);
      await sleep(400);
    });

    await step('e', '「この結果を使う」→ タブの印・履歴 2 行・ベクターが 1300×1300', async () => {
      await click('[data-act="use"]');
      await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 15000, 'タブの印');
      check('復元タブに印が付く', true);
      await click('[data-lp="history"]');
      await sleep(300);
      const rows = await ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      check('履歴が 2 行・2 行目が使用中', rows.length === 2 && /復元 2×・イラスト/.test(rows[1]) && /true$/.test(rows[1]) && !/true$/.test(rows[0]), rows.join(' / '));
      check('復元パネルに「適用中」と「元画像に戻す」（この結果を使うは出ない）', (await ev(`!document.querySelector('[data-r="applied-badge"]').hidden && !document.querySelector('[data-r="revert"]').hidden && document.querySelector('[data-r="use"]').hidden`)) && (await text('[data-r="revert"]')) === '元画像に戻す');
      check('紫のボタンが 1 つもない（適用中・結果は新しい）', (await ev(`document.querySelectorAll('.rs-dock .btn-primary:not([hidden])').length`)) === 0);
      await shot('e-applied-restore-ws');
      await gotoWs('vector');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 90000, 'ベクター化の完了');
      const st = await text('#stats');
      const size = await ev(`({ nw: document.getElementById('img-orig').naturalWidth, meta: document.getElementById('file-meta').textContent })`);
      check('ベクター化が 1300×1300 の画像で走った', size.nw === 1300 && /1300×1300/.test(size.meta) && traceSource(st) === 1300, `${JSON.stringify(size)} / ${st}`);
      check('状態欄の先頭に 復元 2× 適用中', /復元 2×\s*適用中/.test(st), st);
      check('左の札が「復元後」・右が「ベクター」', (await text('#tag-left')) === '復元後' && (await text('#tag-right')) === 'ベクター');
      await shot('e-applied-vector-ws');
    });

    await step('f', '履歴の「元画像」→ 元に戻る → 「復元 2×…」で再適用', async () => {
      await click('#history li:nth-child(1) .h-main');
      await waitFor(`document.getElementById('img-orig').naturalWidth === 650`, 15000, '元画像へ戻る');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent) && !/適用中/.test(document.getElementById('stats').textContent)`, 60000, '650×650 でのベクター化');
      const info = await ev(`({ meta: document.getElementById('file-meta').textContent, st: document.getElementById('stats').textContent, dot: !document.querySelector('#tab-restore .ws-dot').hidden, tag: document.getElementById('tag-left').textContent })`);
      check('650×650 に戻りベクター化し直した', /650×650/.test(info.meta) && traceSource(info.st) === 650 && !info.dot && info.tag === '元画像', JSON.stringify(info));
      const rows = await ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      check('履歴は 2 行のまま・1 行目が使用中', rows.length === 2 && /true$/.test(rows[0]), rows.join(' / '));
      await click('#history li:nth-child(2) .h-main');
      await waitFor(`document.getElementById('img-orig').naturalWidth === 1300`, 15000, '再適用');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent) && /適用中/.test(document.getElementById('stats').textContent)`, 60000, '1300×1300 のベクター化');
      check('再適用で 1300×1300 に戻る', true);
    });

    await step('g', '色ワークスペースで選んだ色が、復元でキャンバスをクリックしても変わらない', async () => {
      await gotoWs('color');
      const rect = await ev(`(() => { const r = document.getElementById('viewport').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const A = [rect.x + rect.w / 2 - 60, rect.y + rect.h / 2 - 80];
      const B = [rect.x + rect.w / 2 + rect.h * 0.28, rect.y + rect.h / 2 - rect.h * 0.28];
      const sel = () => ev(`[...document.querySelectorAll('.pc-c.sel, .pal-dot.sel')].map((e) => e.dataset.top ?? e.dataset.key).join(',')`);
      await mouseClick(...A); await sleep(300);
      const sA = await sel();
      await mouseClick(...B); await sleep(300);
      const sB = await sel();
      check('（対照）色ワークスペースではクリックで選択が動く', sA !== '' && sB !== '' && sA !== sB, `A=${sA} B=${sB}`);
      await mouseClick(...A); await sleep(300);
      const keep = await sel();
      await gotoWs('restore');
      await mouseClick(...B); await sleep(300);
      const after = await sel();
      check('復元でクリックしても選択が変わらない', after === keep && keep !== '', `${keep} → ${after}`);
      check('色の選択の輪郭は復元で隠れる', await ev(`getComputedStyle(document.querySelector('#viewport .layer.sel')).display === 'none'`));
      await gotoWs('vector');
    });

    await step('r', '既存機能の回帰（プリセット・色の消去と Ctrl+Z・書き出し形式・SVG の保存）', async () => {
      await open();
      await click('#btn-sample');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'サンプルのベクター化');
      check('サンプルを開くとベクターワークスペースでベクター化される', (await wsNow()) === 'vector');
      // サンプルは図形が少ないので、数ではなく状態欄（時間を除く）の変化で見る
      const sig = async () => (await text('#stats')).replace(/[\d.]+\s*s$/, '').trim();
      const ready = () => waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
      const s0 = await sig();
      await click('#presets [data-value="photo"]');
      await waitFor(`document.querySelector('#presets [aria-checked="true"]').dataset.value === 'photo'`, 3000, 'プリセットの選択');
      await sleep(1800);
      await ready();
      const s1 = await sig();
      check('プリセットを変えるとベクター化し直す', s1 !== s0, `${s0}  →  ${s1}`);
      await click('#presets [data-value="auto"]');
      await sleep(1800);
      await ready();
      await gotoWs('color');
      await sleep(500);
      const c = await ev(`(() => { const e = document.querySelector('.pc-c'); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await mouseClick(c.x, c.y);
      await sleep(300);
      const selected = await ev(`document.querySelectorAll('.pc-c.sel, .pal-dot.sel').length`);
      check('色を 1 つ選べる', selected >= 1, `${selected}`);
      const base = await sig();
      await click('[data-act="remove"]');
      await sleep(1800);
      await ready();
      const sRemoved = await sig();
      check('色を消去すると結果が変わる', sRemoved !== base, `${base}  →  ${sRemoved}`);
      await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true })); true`);
      await sleep(1800);
      await ready();
      const sUndo = await sig();
      check('Ctrl+Z で消去が戻る', sUndo === base, `${sRemoved}  →  ${sUndo}`);
      await gotoWs('export');
      await click('#dl-format [data-value="pdf"]');
      check('書き出し形式を PDF にすると文言が変わる', /PDF/.test(await text('#btn-download-label')), await text('#btn-download-label'));
      await click('#dl-format [data-value="svg"]');
      check('形式 SVG', /SVG/.test(await text('#btn-download-label')));
      await shot('r-export');
      await ev(`window.__dl = null; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.text()).then((t) => { window.__dl = { name: n, text: t }; }); } return o.call(this); }; true`);
      await click('#btn-download');
      await waitFor(`window.__dl !== null`, 10000, 'ダウンロード');
      const dl = await ev(`({ name: window.__dl.name, svg: window.__dl.text.includes('<svg'), len: window.__dl.text.length })`);
      check('SVG が保存される', /-vector\.svg$/.test(dl.name) && dl.svg && dl.len > 500, JSON.stringify(dl));
    });

    await step('h', 'PSD を開く → 復元 → 適用 → レイヤーを 1 枚非表示 → 適用が外れる', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.psd);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden`, 60000, 'PSD の読み込み');
      await sleep(800);
      const leftOpen = await ev(`!document.getElementById('leftpane').hidden`);
      check('PSD を開くと左欄が開く', leftOpen);
      await shot('h-psd-left');
      await click('[data-r="go"]');
      await restoreDone();
      await click('[data-act="use"]');
      await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '適用');
      const hist0 = await ev(`document.querySelectorAll('#history li').length`);
      await click('.ly-eye');
      await waitFor(`document.querySelector('#tab-restore .ws-dot').hidden`, 30000, '適用が外れる');
      await sleep(800);
      const o = await ev(`({ card: document.querySelector('[data-r="card"]').hidden, rows: document.querySelectorAll('#history li').length, ws: document.getElementById('app').dataset.ws })`);
      check('適用が外れ、復元パネルの結果も消える', o.card && hist0 === 2 && o.rows === 1, JSON.stringify({ hist0, ...o }));
      await shot('h-psd-after-layer-op');
    });

    await step('i', 'ドット絵 4×（サンプル画像）', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await click('#btn-sample');
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプル');
      await sleep(500);
      await click('[data-mode="pixel"]');
      await click('[data-scale="4"]');
      const dim = await ev(`document.querySelector('[data-r="size"]').textContent`);
      await click('[data-r="go"]');
      await restoreDone(60000);
      const meta = await metaOf();
      const nat = await ev(`({ o: document.getElementById('img-orig').naturalWidth, v: document.getElementById('img-vec').naturalWidth })`);
      check('ドット絵 4× の結果（AI なし）', nat.v === nat.o * 4 && /AI なし/.test(meta), `${dim} / ${meta} / ${JSON.stringify(nat)}`);
      await click('[data-act="use"]');
      await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '適用');
      await click('[data-lp="history"]');
      const rows = await ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent)`);
      check('履歴の 2 行目が ドット絵 4×', rows.length === 2 && /ドット絵 4×/.test(rows[1]), rows.join(' / '));
      await shot('i-pixel');
    });

    // (m) 透明背景の絵でも「良好」・縁に白や黒のにじみが無い
    await step('m', '透明背景の絵（Lea.png）でも忠実度が良好・縁ににじみが無い', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.imageAlpha);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await sleep(500);
      await click('[data-r="go"]');
      await restoreDone();
      const verdict = await text('[data-r="verdict"]');
      console.log(`      忠実度: ${verdict} / 色 ${await text('[data-r="row-color"]')} / 輪郭 ${await text('[data-r="row-edge"]')} / 透明 ${await text('[data-r="row-alpha"]')}`);
      check('(m) 透明背景の結果の忠実度が「良好」', verdict === '良好');
      // 縁（アルファが中間の画素）の色が、内側の色から離れていないこと = 白・黒のにじみが無い
      const fr = await ev(`(async () => {
        const img = document.getElementById('img-vec');
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data, w = c.width, h = c.height;
        let n = 0, sum = 0, worst = 0, whitish = 0, blackish = 0;
        for (let y = 3; y < h - 3; y++) for (let xx = 3; xx < w - 3; xx++) {
          const i = (y * w + xx) * 4, a = d[i + 3];
          if (a < 20 || a > 235) continue;
          // 内側（アルファが高い）の近傍 5×5 の平均色
          let r = 0, g = 0, b = 0, k = 0;
          for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const j = ((y + dy) * w + xx + dx) * 4; if (d[j + 3] > 245) { r += d[j]; g += d[j + 1]; b += d[j + 2]; k++; } }
          if (!k) continue;
          const e = (Math.abs(d[i] - r / k) + Math.abs(d[i + 1] - g / k) + Math.abs(d[i + 2] - b / k)) / 3;
          n++; sum += e; worst = Math.max(worst, e);
          const lum = (d[i] + d[i + 1] + d[i + 2]) / 3, lumIn = (r + g + b) / 3 / k;
          if (lum > lumIn + 60 && lum > 200) whitish++;
          if (lum < lumIn - 60 && lum < 40) blackish++;
        }
        // 目で見るために、赤紫の地に載せて拡大した画像を画面に出す
        const z = document.createElement('canvas'); z.width = 640; z.height = 640; const zc = z.getContext('2d');
        zc.fillStyle = '#d6199e'; zc.fillRect(0, 0, 640, 640); zc.imageSmoothingEnabled = false;
        zc.drawImage(c, Math.round(w * 0.28), Math.round(h * 0.08), 160, 160, 0, 0, 640, 640);
        z.id = '__fringe'; z.style.cssText = 'position:fixed;left:200px;top:80px;z-index:99999;border:2px solid #000';
        document.body.append(z);
        return { n, mean: n ? sum / n : 0, worst, whitish, blackish, w, h };
      })()`);
      console.log(`      縁 ${JSON.stringify(fr)}`);
      check('(m) 縁の画素の色が内側の色から離れていない（平均差 < 20・白っぽい縁 / 黒っぽい縁が 1% 未満）', fr.n > 1000 && fr.mean < 20 && fr.whitish < fr.n * 0.01 && fr.blackish < fr.n * 0.01, JSON.stringify(fr));
      await shot('m-alpha-edge-zoom');
      await ev(`document.getElementById('__fringe').remove(); true`);
      await shot('m-alpha-result');
    });

    // (n) 結果あり → 設定を変えて再実行 → 中止 → 強さを動かす
    await step('n', '結果あり → 設定を変えて再実行 → 中止 → 強さを動かす（前の結果が正しく扱われる）', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await sleep(500);
      // 既定（アニメ・Real-ESRGAN）はノイズ除去が初めから「なし」で、下の「なし」が設定の変更にならない。この手順は古い結果の扱いを見るので、ノイズ除去のあるイラスト（Real-CUGAN）で流す
      await click('[data-mode="illustration"]');
      await waitFor(`document.querySelector('[data-denoise="conservative"]')?.getAttribute('aria-checked') === 'true'`, 5000, 'イラストのノイズ除去（控えめ）');
      await click('[data-r="go"]');
      await restoreDone();
      const before = { meta: await metaOf(), src: await ev(`document.getElementById('img-vec').getAttribute('src')`), row: await text('[data-r="row-color"]') };
      await click('[data-denoise="none"]'); // AI を走らせ直す設定を変える
      check('設定が変わると「もう一度復元する」', (await text('[data-r="go"]')) === 'もう一度復元する');
      check('古い結果なので「もう一度復元する」が紫・「この結果を使う」は secondary', await ev(`(() => { const p = [...document.querySelectorAll('.rs-dock .btn-primary')].filter((b) => !b.hidden); return p.length === 1 && p[0].dataset.r === 'go'; })()`));
      await shot('n-stale');
      await click('[data-r="go"]');
      await waitFor(`document.querySelector('[data-r="go"]').textContent === '中止'`, 5000, '実行中');
      await click('[data-r="go"]'); // 中止
      await waitFor(`document.querySelector('[data-r="go"]').textContent !== '中止'`, 10000, '中止の反映');
      await sleep(800);
      const after = { meta: await metaOf(), src: await ev(`document.getElementById('img-vec').getAttribute('src')`), card: await ev(`!document.querySelector('[data-r="card"]').hidden`) };
      check('中止しても前の結果が画面に残る', after.card && after.src === before.src && after.meta.startsWith(before.meta.split('・設定')[0].slice(0, 12)), JSON.stringify({ before: before.meta, after: after.meta }));
      await ev(`(() => { const r = document.getElementById('rs-strength'); r.value = '30'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(before.src)}`, 15000, '強さを動かすと復元後が差し替わる');
      await sleep(400);
      check('強さを動かしてもエラーが出ない（「AI の出力がありません」が出ない）', await ev(`(() => { const t = document.getElementById('toast'); return t.hidden || !t.classList.contains('error'); })()`), await text('#toast'));
      await ev(`(() => { const r = document.getElementById('rs-strength'); r.value = '70'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(1200);
      const back = await text('[data-r="row-color"]');
      check('70% に戻すと前の結果と同じ数値（前の AI の出力で仕上げ直している）', back === before.row, `${before.row} → ${back}`);
      // もう一度（今度は走り切る）: 新しい設定の結果に替わる
      await click('[data-r="go"]');
      await restoreDone2(before.src);
      check('走り切ると新しい結果に替わる', (await ev(`document.getElementById('img-vec').getAttribute('src')`)) !== before.src);
    });

    // (o) 適用 → 強さを動かす → 「元画像に戻す」が出ていて押すと戻る
    await step('o', '適用 → 強さを動かす →「元画像に戻す」が出ている → 押すと戻る', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await sleep(500);
      await click('[data-r="go"]');
      await restoreDone();
      await click('[data-act="use"]');
      await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '適用');
      const src0 = await ev(`document.getElementById('img-vec').getAttribute('src')`);
      await ev(`(() => { const r = document.getElementById('rs-strength'); r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await waitFor(`document.getElementById('img-vec').getAttribute('src') !== ${JSON.stringify(src0)}`, 15000, '掛け直し');
      await sleep(500);
      const st = await ev(`({ badge: !document.querySelector('[data-r="applied-badge"]').hidden, revert: !document.querySelector('[data-r="revert"]').hidden, use: !document.querySelector('[data-r="use"]').hidden, usePrimary: document.querySelector('[data-r="use"]').classList.contains('btn-primary'), purple: [...document.querySelectorAll('.rs-dock .btn-primary')].filter((b) => !b.hidden).length })`);
      check('適用中でも見えている結果が違うと、「適用中」の札は無く、「元画像に戻す」と「この結果を使う」が出る', !st.badge && st.revert && st.use, JSON.stringify(st));
      check('紫は「この結果を使う」だけ', st.usePrimary && st.purple === 1, JSON.stringify(st));
      await shot('o-applied-changed');
      // 再実行（設定変更）しても「元画像に戻す」は消えない
      await click('[data-scale="4"]');
      await sleep(300);
      check('設定を変えても「元画像に戻す」は出ている', await ev(`!document.querySelector('[data-r="revert"]').hidden`));
      await click('[data-scale="2"]');
      await click('[data-r="revert"]');
      await waitFor(`document.getElementById('img-orig').naturalWidth === 650 && document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '元画像へ戻る');
      await sleep(400);
      const st2 = await ev(`({ revert: !document.querySelector('[data-r="revert"]').hidden, badge: !document.querySelector('[data-r="applied-badge"]').hidden })`);
      check('押すと元画像に戻り、「元画像に戻す」と「適用中」が消える', !st2.revert && !st2.badge, JSON.stringify(st2));
    });

    // (p) 1280×800 で結果の札と実行ボタンがスクロールなしで見える
    await step('p', '1280×800 で復元後の札と実行ボタンがスクロールなしで見える', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await sleep(500);
      await click('[data-r="go"]');
      await restoreDone();
      await sleep(400);
      const m = await ev(`(() => {
        const sc = document.querySelector('.inspector-scroll'), card = document.querySelector('[data-r="card"]').getBoundingClientRect(), go = document.querySelector('[data-r="go"]').getBoundingClientRect();
        const dock = document.querySelector('[data-r="dock"]').getBoundingClientRect(), scr = sc.getBoundingClientRect();
        return { scrollTop: sc.scrollTop, scrollable: sc.scrollHeight > sc.clientHeight, cardTop: card.top, cardBottom: card.bottom, cardH: card.height, goTop: go.top, goBottom: go.bottom, innerH: innerHeight, dockH: dock.height, scrBottom: scr.bottom };
      })()`);
      console.log(`      ${JSON.stringify(m)}`);
      check('(p) スクロールなし（scrollTop 0）で結果の札と実行ボタンが画面内にある', m.scrollTop === 0 && m.cardTop >= 0 && m.goBottom <= m.innerH, JSON.stringify(m));
      check('結果の札の高さが 150px 以下', m.cardH <= 150, `${m.cardH}px`);
      // 設定欄をいちばん上へ・下へスクロールしても、札と実行ボタンは同じ位置に残る
      await ev(`document.querySelector('.inspector-scroll').scrollTop = 9999; true`);
      await sleep(200);
      const m2 = await ev(`(() => { const go = document.querySelector('[data-r="go"]').getBoundingClientRect(); return { goBottom: go.bottom, innerH: innerHeight }; })()`);
      check('設定欄をスクロールしても実行ボタンは画面の下端に残る', m2.goBottom <= m2.innerH && Math.abs(m2.goBottom - m.goBottom) < 14, `${m.goBottom} → ${m2.goBottom}`);
      await shot('p-restore-scrolled');
      await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; true`);
    });

    // (q) ベクターの「?」
    await step('q', 'ベクターの設定欄の「?」（開いた状態・端で切れない）', async () => {
      await open({ 'assetmaker.ws': 'vector' });
      await click('#btn-sample');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
      const labels = await ev(`[...document.querySelectorAll('[data-ws-panel="vector"] .help')].filter((b) => !b.closest('#vecopt-panel')).map((b) => b.getAttribute('aria-label'))`); // 最適化の欄（#vecopt-panel）の「?」は e2e-vecopt.mjs が数と名前を見る
      check('「?」が 4 つ（ノイズ除去・角の鋭さ・方式・レイヤー構成。最適化の欄の外）', labels.length === 4, labels.join(' / '));
      check('旧い .hint（ノイズ除去・角の鋭さ・方式・構成）が残っていない', await ev(`document.querySelectorAll('[data-ws-panel="vector"] .hint').length === 0 && !!document.getElementById('dl-hint')`));
      check('main.ts が書き換える #method-hint / #layering-hint に文がある', (await ev(`document.getElementById('method-hint').textContent.length > 10 && document.getElementById('layering-hint').textContent.length > 10`)));
      // 開く（hover）
      const r = await ev(`(() => { const b = [...document.querySelectorAll('.help')].find((x) => x.getAttribute('aria-label') === 'ノイズ除去の説明'); b.scrollIntoView({ block: 'center' }); const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, w: q.width, h: q.height }; })()`);
      await sleep(200);
      const r2 = await ev(`(() => { const b = [...document.querySelectorAll('.help')].find((x) => x.getAttribute('aria-label') === 'ノイズ除去の説明'); const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r2.x, y: r2.y });
      await sleep(400);
      const pop = await ev(`(() => { const p = document.getElementById('hp-speckle'); const q = p.getBoundingClientRect(); const cs = getComputedStyle(p); return { w: q.width, h: q.height, l: q.left, r: q.right, t: q.top, b: q.bottom, vis: cs.visibility, op: cs.opacity, iw: innerWidth, ih: innerHeight }; })()`);
      console.log(`      ${JSON.stringify(pop)} / 「?」 ${r.w}×${r.h}`);
      check('ホバーで開く・幅 240px・複数行・画面の内側に収まる', pop.vis === 'visible' && Math.abs(pop.w - 240) < 1 && pop.h > 24 && pop.l >= 0 && pop.r <= pop.iw && pop.b <= pop.ih, JSON.stringify(pop));
      check('「?」は 16px の丸', r.w === 16 && r.h === 16);
      await shot('q-vector-help-open');
      // クリック（ピン留め）→ 別の所をクリックで閉じる / Esc
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await sleep(300);
      check('離れると閉じる', (await ev(`getComputedStyle(document.getElementById('hp-speckle')).visibility`)) === 'hidden');
      await mouseClick(r2.x, r2.y);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await sleep(300);
      check('クリックで開いたままになる', (await ev(`getComputedStyle(document.getElementById('hp-speckle')).visibility`)) === 'visible');
      await key('Escape', false);
      await sleep(250);
      check('Esc で閉じる', (await ev(`getComputedStyle(document.getElementById('hp-speckle')).visibility`)) === 'hidden');
      // 右端の方式の「?」（設定欄の端で切れないこと）
      await ev(`document.querySelector('details[data-sec="upscale"]').open = true; true`);
      await sleep(200);
      await ev(`(() => { const b = [...document.querySelectorAll('.help')].find((x) => x.getAttribute('aria-label') === '方式の説明'); b.scrollIntoView({ block: 'center' }); b.focus(); return true; })()`);
      await sleep(400);
      const pm = await ev(`(() => { const p = document.getElementById('method-hint'); const q = p.getBoundingClientRect(); return { vis: getComputedStyle(p).visibility, l: q.left, r: q.right, iw: innerWidth }; })()`);
      check('フォーカスで開く・端で切れない', pm.vis === 'visible' && pm.l >= 0 && pm.r <= pm.iw, JSON.stringify(pm));
      await shot('q-vector-help-method');
    });
  }

    if (normal) // (s) 説明文の折り返しと、選べないボタンの理由
    await step('s', '説明文が語の途中で折り返さない・選べない項目に理由が出る', async () => {
      // 導入画面
      await open();
      let w = await wrapProbe();
      check('導入画面: 語の途中の折り返しなし', w.n > 0 && w.bad.length === 0, JSON.stringify(w));
      // サンプル（ベクター化まで終わる）と PSD（左欄のレイヤー欄が出る）で、全ワークスペースを 1280（設定欄 348px）と 1000（304px）で
      let probed = 0;
      for (const src of ['sample', 'psd']) {
        await open({ 'assetmaker.ws': 'restore' });
        if (src === 'sample') {
          await click('#btn-sample');
          await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプルの読み込み');
          await gotoWs('vector');
          await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
        } else {
          await setFile('#file-input', opt.psd);
          await waitFor(`document.getElementById('app').dataset.state === 'loaded' && !document.getElementById('layers').hidden`, 60000, 'PSD の読み込み');
          await sleep(800);
        }
        for (const [width, name] of [[1280, '348'], [1000, '304']]) {
          await setSize(width, 800);
          await sleep(300);
          await ev(`document.querySelectorAll('details[data-sec]').forEach((d) => { d.open = true; }); true`);
          for (const ws of ['restore', 'cutout', 'vector', 'color', 'layers', 'export']) {
            if (src === 'psd' && (ws === 'vector' || ws === 'export')) continue;
            await gotoWs(ws);
            const fmts = ws === 'export' ? ['svg', 'pdf', 'eps', 'dxf', 'psd', 'png', 'upscaled'] : [null];
            for (const f of fmts) {
              if (f) { await click(`#dl-format [data-value="${f}"]`); await sleep(150); }
              w = await wrapProbe();
              check(`${src}/${ws}${f ? '/' + f : ''} @${width}px(設定欄${name}): 語の途中の折り返しなし`, w.bad.length === 0, JSON.stringify(w.bad));
              probed += w.n;
              if (width === 1280 && (!f || f === 'svg')) await shot(`s-${src}-${ws}-${name}`);
            }
          }
          await ev(`(() => { const t = document.getElementById('toast'); t.textContent = '大きな画像のため 4096×3072 から 2048×1536 に縮小しました。'; t.className = 'toast'; t.hidden = false; return true; })()`);
          w = await wrapProbe('.toast');
          check(`toast @${width}px: 語の途中の折り返しなし`, w.bad.length === 0, JSON.stringify(w.bad));
          await ev(`document.getElementById('toast').hidden = true; true`);
        }
      }
      check('測った説明文が 30 個以上ある（測れていないだけで通っていない）', probed >= 30, `${probed} 個`);
      await setSize(1280, 800);

      // 選べない項目に理由（data-tip）が出る: 実際にマウスを載せて ::after が見えること・設定欄の端で切れないこと
      await open({ 'assetmaker.ws': 'restore' });
      await click('#btn-sample');
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプルの読み込み');
      await sleep(1200);
      await click('[data-mode="anime"]');
      await sleep(300);
      const hoverTip = async (sel) => {
        await ev(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' }); true`);
        await sleep(150);
        const r = await ev(`(() => { const q = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, l: q.left, r: q.right }; })()`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
        await sleep(800);
        return ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); const cs = getComputedStyle(b, '::after'); const ins = document.querySelector('.inspector-scroll').getBoundingClientRect(); const q = b.getBoundingClientRect();
          const w = parseFloat(cs.width), left = cs.left === 'auto' ? q.right - w : cs.left.endsWith('px') && cs.right === 'auto' ? q.left + parseFloat(cs.left) : q.left + q.width / 2 - w / 2;
          return { disabled: b.disabled, tip: b.dataset.tip, op: cs.opacity, w, left, right: left + w, insL: ins.left, insR: ins.right, hovered: b.matches(':hover') }; })()`);
      };
      const checkTip = async (label, sel, want) => {
        const t = await hoverTip(sel);
        console.log(`      ${label}: ${JSON.stringify(t)}`);
        check(`${label}: 選べない・理由は「${want}」`, t.disabled && t.tip === want, JSON.stringify(t));
        check(`${label}: マウスを載せると吹き出しが見える（opacity 1）`, t.hovered && t.op === '1', JSON.stringify(t));
        check(`${label}: 設定欄の端で切れない`, t.left >= t.insL && t.right <= t.insR, JSON.stringify(t));
        return t;
      };
      await ev(`document.querySelector('[data-r="details"]')?.setAttribute('open', ''); true`);
      await checkTip('アニメで CPU', '[data-r="device"] [data-device="cpu"]', 'この AI は GPU でしか動きません');
      await shot('s-tip-cpu');
      await setSize(1280, 800, true);
      await sleep(500);
      await shot('s-tip-cpu-dark');
      await setSize(1280, 800, false);
      await sleep(300);
      // 選べない物（GPU が無い・倍率でノイズ除去が使えない）は、health を差し替えて理由を確かめる（実機は GPU 有り）
      const gpuTip = await ev(`(() => { const b = document.querySelector('[data-r="device"] [data-device="gpu"]'); return { disabled: b.disabled, tip: b.dataset.tip ?? null }; })()`);
      check('GPU があるときは GPU が選べて、理由は出ない', !gpuTip.disabled && gpuTip.tip === null, JSON.stringify(gpuTip));
      const dn = await ev(`[...document.querySelectorAll('[data-r="denoise"] button')].filter((b) => !b.hidden).map((b) => b.textContent + ':' + (b.disabled ? 'off:' + b.dataset.tip : 'on')).join(' ')`);
      console.log(`      ノイズ除去: ${dn}`);
      const noTipOnEnabled = await ev(`[...document.querySelectorAll('.rs-root [data-tip]')].every((b) => b.disabled || b.dataset.tip === undefined || b.dataset.act === 'go')`);
      check('選べるボタンには理由が付かない', noTipOnEnabled);

      // 倍率でノイズ除去が使えない（イラスト 3×）
      await click('[data-mode="illustration"]');
      await click('[data-scale="3"]');
      await sleep(300);
      await checkTip('イラスト 3× のノイズ除去「弱」', '[data-r="denoise"] [data-denoise="denoise1"]', 'この倍率では使えません');
      await shot('s-tip-denoise');
      // GPU が見つからない（health を差し替える）
      await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/health*' }] });
      healthPatch = (j) => { j.gpu.present = false; for (const m of Object.values(j.modes)) m.devices = m.devices.filter((d) => d !== 'gpu'); j.modes.anime.available = true; };
      await open({ 'assetmaker.ws': 'restore' });
      await click('#btn-sample');
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, 'サンプルの読み込み');
      await sleep(1500);
      await ev(`document.querySelector('[data-r="details"]')?.setAttribute('open', ''); true`);
      await checkTip('GPU なしで GPU', '[data-r="device"] [data-device="gpu"]', 'GPU が見つかりません');
      await shot('s-tip-gpu');
      healthPatch = null;
      await send('Fetch.disable');
      // PSD を高解像度化のダイアログ
      await gotoWs('layers');
      await click('#btn-psd-upscale');
      await sleep(500);
      w = await wrapProbe();
      check('PSD 高解像度化ダイアログ: 語の途中の折り返しなし', w.bad.length === 0, JSON.stringify(w.bad));
      await shot('s-psd-dialog');
      await ev(`document.getElementById('psd-dialog').close(); true`);
    });

    if (normal) {
      // ---- 枠（契約 p345 §6・p67 §6）: タブ 9 つ・Alt+1〜9・タブの列だけ横スクロール・切り抜きの欄が画像の有無で崩れない ----------------------
      const WS7 = ['import', 'restore', 'cutout', 'vector', 'color', 'layers', 'export', 'parts', 'batch', 'rig'];
      const tabBox = () => ev(`(() => { const tl = document.getElementById('ws-tabs'); const r = tl.getBoundingClientRect(); const cs = getComputedStyle(tl);
        const sel = tl.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
        const next = document.querySelector('.topbar-actions').getBoundingClientRect();
        const de = document.documentElement; const bs = [...tl.querySelectorAll('button:not([hidden])')]; const last = bs[bs.length - 1];
        return { over: last.offsetLeft + last.offsetWidth > tl.clientWidth + 1, sw: tl.scrollWidth, cw: tl.clientWidth, ox: cs.overflowX, scrolls: tl.classList.contains('scrolls'), selIn: sel ? sel.left >= r.left - 1 && sel.right <= r.right + 1 : null,
          pageSw: de.scrollWidth, iw: innerWidth, sameRow: next.top < r.bottom && next.bottom > r.top, overlapNext: next.left < r.right - 1 && next.top < r.bottom && next.bottom > r.top,
          cut: [...tl.querySelectorAll('button:not([hidden]) .ws-name')].filter((n) => n.scrollWidth > n.clientWidth + 1).length, tall: [...tl.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().height > 40).length }; })()`);
      await step('t', '枠: タブ 10 個・Alt+1〜9・Alt+0・幅 1440〜1000px で上の帯が欠けない・幅 375px でタブの列だけ横スクロール・切り抜きの欄が空でも崩れない', async () => {
        await open();
        const tabs = await ev(`[...document.querySelectorAll('#ws-tabs [role=tab]')].map((t) => t.dataset.ws + ':' + t.querySelector('.ws-name').textContent).join(' ')`);
        check('タブが 9 個・番号なし・組の並び', tabs === 'restore:復元 cutout:切り抜き color:色 vector:ベクター layers:レイヤー parts:パーツ rig:アニメ scene:動画 batch:一括', tabs);
        check('?e2e=1 が無ければ試験用の口は出ない', (await ev(`typeof window.__am`)) === 'undefined');
        // 画像が無いとき: 切り抜きの欄は空（:empty）で、枠の「画像を開くと使えます」だけが残る
        const noImg = await ev(`(() => { const p = document.getElementById('cutout-panel'); const e = document.querySelector('[data-ws-panel="cutout"] .ws-empty'); return { empty: p.childNodes.length === 0, text: e ? e.textContent : null, panelEmptyMatches: p.matches(':empty') }; })()`);
        check('画像なし: #cutout-panel は :empty・枠の「画像を開くと使えます」がある', noImg.empty && noImg.panelEmptyMatches && noImg.text === '画像を開くと使えます', JSON.stringify(noImg));
        await key('Digit9');
        await waitFor(`document.getElementById('app').dataset.ws === 'batch'`, 5000, '空で Alt+9');
        const eb = await ev(`(() => { const vis = (e) => getComputedStyle(e).display !== 'none'; const st = document.getElementById('batch-stage'), ws = document.getElementById('workspace'), ins = document.querySelector('.inspector'); const r = st.getBoundingClientRect(), w = ws.getBoundingClientRect(), i = ins.getBoundingClientRect(); return { stage: !st.hidden && vis(st) && r.width > 300 && r.height > 300, full: Math.abs(r.width - w.width) < 1, hero: vis(document.getElementById('hero')), rail: vis(document.getElementById('rail')), left: vis(document.getElementById('leftpane')), status: vis(document.querySelector('.statusbar')), exportGo: !document.getElementById('btn-export-go').hidden, panel: vis(document.getElementById('batch-panel')), title: document.getElementById('ws-title').textContent, side: i.left >= w.right - 1, pageSw: document.documentElement.scrollWidth <= innerWidth }; })()`);
        check('空のまま一括: #batch-stage と右の欄が出る・導入画面・帯・左欄・状態欄は出ない・横にはみ出さない', eb.stage && eb.full && !eb.hero && !eb.rail && !eb.left && !eb.status && eb.panel && eb.title === '一括' && eb.side && eb.pageSw, JSON.stringify(eb));
        await shot('t-empty-batch');
        await gotoWs('import');
        await waitFor(`document.getElementById('app').dataset.ws === 'import'`, 5000, '01 へ戻る');
        check('空の一括から 01 読み込みへ戻ると導入画面に戻る', await ev(`getComputedStyle(document.getElementById('hero')).display !== 'none' && document.getElementById('batch-stage').hidden && getComputedStyle(document.getElementById('workspace')).display === 'none'`));
        // 上の帯の幅を測るので、名前が 30 文字のファイルを開く（契約 p67 §6-2）
        const longName = 'x'.repeat(26) + '.png';
        mkdirSync(opt.out, { recursive: true });
        writeFileSync(join(opt.out, longName), readFileSync(opt.image));
        await setFile('#file-input', join(opt.out, longName));
        await waitFor(`document.getElementById('file-name').textContent === ${JSON.stringify(longName)}`, 20000, '30 文字の名前の画像');
        await sleep(800);
        for (let i = 0; i < 10; i++) {
          await key(`Digit${(i + 1) % 10}`); // 10 番目は Alt+0
          await waitFor(`document.getElementById('app').dataset.ws === '${WS7[i]}'`, 5000, `Alt+${i + 1} → ${WS7[i]}`);
        }
        check('Alt+1〜9・Alt+0 で 10 個のワークスペースへ移れる（Alt+8 = パーツ・Alt+9 = 一括・Alt+0 = アニメ）', (await wsNow()) === 'rig');
        for (const [w, dark] of [[1440, false], [1440, true], [1280, false], [1280, true], [1145, false], [1145, true], [1000, false], [1000, true], [760, false], [375, false], [375, true]]) {
          await setSize(w, 800, dark);
          await sleep(500);
          const tag = `@${w}px${dark ? ' dark' : ''}`;
          for (const id of WS7.filter((x) => x !== 'import' && x !== 'export')) {
            await gotoWs(id);
            const b = await tabBox();
            check(`${tag} ${id}: 選んだタブが見える位置・ページは横スクロールしない`, b.selIn === true && b.pageSw <= b.iw, JSON.stringify(b));
            if (id === 'cutout') await shot(`t-tabs-${w}${dark ? '-dark' : ''}-${id}`);
          }
          const b = await tabBox();
          check(`${tag} タブの名前が切れず・折り返さず・次の欄と重ならない`, b.cut === 0 && b.tall === 0 && !b.overlapNext, JSON.stringify(b));
          if (b.over) check(`${tag} 幅が足りないのでタブの列だけが横スクロールになる`, b.scrolls && b.ox === 'auto', JSON.stringify(b));
          else check(`${tag} 幅が足りているので横スクロールにしない`, !b.scrolls, JSON.stringify(b));
          console.log(`      ${tag}: ${JSON.stringify(b)}`);
          if (w >= 1000) {
            // 契約 p67 §6-2: ファイルを開いた状態（名前 30 文字）でも、タブが 1 つも欠けない（scrollWidth <= clientWidth）・ページは横スクロールしない
            check(`${tag} 下の段: タブが欠けない`, !b.over && b.pageSw <= b.iw, JSON.stringify(b));
            const o = await ev(`(() => { const q = (s) => document.querySelector(s); const vis = (e) => e && getComputedStyle(e).display !== 'none'; const tb = q('.topbar'), act = q('.topbar-actions').getBoundingClientRect(), chip = q('#file-chip').getBoundingClientRect();
              return { meta: vis(q('#file-meta')), name: vis(q('#file-name')), chipIn: chip.right <= act.right + 1 && chip.left >= q('#ws-groups').getBoundingClientRect().right - 1, actIn: act.right <= tb.getBoundingClientRect().right, top: tb.scrollWidth <= tb.clientWidth, h: Math.round(tb.getBoundingClientRect().height), tip: q('#file-chip').dataset.tip }; })()`);
            check(`${tag} 縮める順: 札の大きさの行は 1100 以上だけ・札の名前は 900 以上だけ`, o.meta === (w >= 1100) && o.name === (w >= 900), JSON.stringify(o));
            check(`${tag} 札は帯の中・帯は 1 行（高さ 48px）・名前は data-tip で全部読める`, o.chipIn && o.actIn && o.top && o.h === 48 && o.tip === longName, JSON.stringify(o));
          }
          // 画像があるとき: 切り抜きの欄に中身があり、枠の空文言（.ws-empty）は見えない・設定欄が横にずれない
          await gotoWs('cutout');
          const c = await ev(`(() => { const ph = (id) => { const e = document.getElementById(id); const cs = getComputedStyle(e); return { h: e.getBoundingClientRect().height, m: cs.marginTop + cs.marginBottom, p: cs.paddingTop + cs.paddingBottom, bw: cs.borderTopWidth + cs.borderBottomWidth }; };
            const em = document.querySelector('[data-ws-panel="cutout"] .ws-empty'); const ins = document.querySelector('.inspector-scroll');
            return { empty: em && em.getClientRects().length > 0 ? em.textContent : null, panel: ph('cutout-panel'), kids: document.getElementById('cutout-panel').childNodes.length, inner: ins.scrollWidth <= ins.clientWidth + 1, title: document.getElementById('ws-title').textContent }; })()`);
          check(`${tag} 切り抜きの欄: 中身がある・枠の「画像を開くと使えます」は見えない・見出し「切り抜き」・横にずれない`, c.empty === null && c.panel.h > 0 && c.kids > 0 && c.title === '切り抜き' && c.inner, JSON.stringify(c));
          await shot(`t-cutout-panel-${w}${dark ? '-dark' : ''}`);
        }
        await setSize(1280, 800, false);
        await sleep(300);
        // 色・ベクターの置き場所が空のあいだ、余白や線が出ない
        for (const [ws, id] of [['color', 'color-panel'], ['vector', 'vecopt-panel']]) {
          await gotoWs(ws);
          // どちらの区画も起動時から中身がある: 中身があり、区画の上下に線・余白が二重に出ていない（直前の下線と自分の上線が重なって 2px に見えない）
          const o = await ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); const cs = getComputedStyle(e); const prev = e.previousElementSibling; const pcs = prev ? getComputedStyle(prev) : null; const first = e.firstElementChild; const fcs = first ? getComputedStyle(first) : null;
            const px = (v) => parseFloat(v) || 0;
            return { h: e.getBoundingClientRect().height, kids: e.childNodes.length, own: px(cs.borderTopWidth) + px(cs.borderBottomWidth), prevBottom: pcs ? px(pcs.borderBottomWidth) : 0, firstTop: fcs ? px(fcs.borderTopWidth) : 0, ownTop: px(cs.borderTopWidth) }; })()`);
          check(`${ws}: ${id} は中身があり、上下の線が二重にならない`, o.h > 0 && o.kids > 0 && o.own <= 1 && !(o.prevBottom > 0 && (o.ownTop > 0 || o.firstTop > 0)), JSON.stringify(o));
        }
        await gotoWs('vector');
        await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
      });

      // ---- 切り抜きの段・比較・道具の口（?e2e=1 の window.__am。パネル本体は第 2 波）-----------------------------------------
      const am = (expr) => ev(`(async () => { const am = window.__am; ${expr} })()`);
      const mkCut = `(() => { const i = window.__am.getStageInput().image; const d = new Uint8ClampedArray(i.data); for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width / 2; x++) d[(y * i.width + x) * 4 + 3] = 0; return { image: { data: d, width: i.width, height: i.height }, label: '背景なし' }; })()`;
      /** 結果の SVG（img-vec）を画像と同じ大きさで描いて、(x, y) のアルファを返す。 */
      const vecAlpha = (x, y) => ev(`(async () => { const img = document.getElementById('img-vec'); await img.decode().catch(() => {}); const w = document.getElementById('img-orig').naturalWidth; const c = document.createElement('canvas'); c.width = c.height = w; const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, w); return g.getImageData(${x}, ${y}, 1, 1).data[3]; })()`);
      const histRows = () => ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      const dot = (ws) => ev(`!document.querySelector('#tab-${ws} .ws-dot').hidden`);
      await step('u', '切り抜きの段: 適用 → 履歴・タブの印・ベクターが新しい絵で走る → 戻す／復元を掛け直す／別の画像で外れる／比較・道具の口', async () => {
        await open({ 'assetmaker.ws': 'cutout' }, { e2e: '1' });
        await setFile('#file-input', opt.image);
        await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
        await sleep(1200);
        check('試験用の口（?e2e=1）が出ている', await ev(`typeof window.__am === 'object' && ['applyCutout', 'showCompare', 'getStageInput', 'viewer'].every((k) => k in window.__am)`));
        check('切り抜きワークスペースでベクター化が走らない', (await workers()) === 0 && /作業前\s*650×650/.test(await text('#stats')), `${await workers()} / ${await text('#stats')}`);
        check('切り抜きの入力は読み込んだ画像（650×650・不透明）', await am(`const i = am.getStageInput(); return i.image.width === 650 && i.image.data[3] === 255 && /Lea/.test(i.name);`));
        check('比較が無いあいだ切替は隠れている', await ev(`document.getElementById('view-mode').parentElement.hidden`));
        await click('[data-lp="history"]');
        await shot('u-1-before');
        // 適用
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(600);
        check('タブ 03 に印が付く', await dot('cutout'));
        let rows = await histRows();
        check('履歴が 2 行（元画像・背景なし）・2 行目が使用中', rows.length === 2 && /^元画像/.test(rows[0]) && /^背景なし/.test(rows[1]) && /true$/.test(rows[1]) && !/true$/.test(rows[0]), rows.join(' / '));
        check('状態欄に「背景なし 適用中」', /背景なし\s*適用中/.test(await text('#stats')), await text('#stats'));
        check('切り抜きワークスペースのままならベクター化は走らない', (await workers()) === 0);
        check('入力は適用の前の画像のまま（不透明）', await am(`return am.getStageInput().image.data[3] === 255;`));
        // 比較（showCompare）
        await am(`const i = am.getStageInput().image; const cut = ${mkCut}; await am.showCompare('cutout', { before: i, after: cut.image, tagLeft: '元画像', tagRight: '背景なし', labels: ['比較', '元', '結果'] }); return 1;`);
        await sleep(500);
        const v1 = await ev(`({ hidden: document.getElementById('view-mode').parentElement.hidden, labels: [...document.querySelectorAll('#view-mode button')].filter((b) => !b.hidden).map((b) => b.textContent.trim()), l: document.getElementById('tag-left').textContent, r: document.getElementById('tag-right').textContent, noVec: document.getElementById('viewport').classList.contains('no-vector') })`);
        check('比較が出る: 切替は 比較/並べる/元/結果・札は 元画像 | 背景なし', !v1.hidden && v1.labels.join() === '比較,並べる,元,結果' && v1.l === '元画像' && v1.r === '背景なし' && !v1.noVec, JSON.stringify(v1));
        await key('Digit2', false);
        check('キー 2 で「元」だけの表示になる', (await ev(`document.getElementById('viewport').dataset.mode`)) === 'original');
        await key('Digit1', false);
        await shot('u-2-compare');
        await gotoWs('vector');
        const v2 = await ev(`({ labels: [...document.querySelectorAll('#view-mode button')].map((b) => b.textContent.trim()), hidden: document.getElementById('view-mode').parentElement.hidden })`);
        check('ベクターへ移ると比較は出ない（切替は 比較/並べる/元画像/ベクター/輪郭）', !v2.hidden && v2.labels.join() === '比較,並べる,元画像,ベクター,輪郭', JSON.stringify(v2));
        await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 90000, 'ベクター化の完了');
        check('ベクター化は切り抜き後の絵で走った（左の札「背景なし」・状態欄に適用中）', (await text('#tag-left')) === '背景なし' && /背景なし\s*適用中/.test(await text('#stats')), `${await text('#tag-left')} / ${await text('#stats')}`);
        const aL = await vecAlpha(20, 325), aR = await vecAlpha(600, 325);
        check('ベクターの左半分は透明・右半分は不透明（新しい絵でトレースされた）', aL < 10 && aR > 200, `左 ${aL} / 右 ${aR}`);
        await gotoWs('cutout');
        await sleep(300);
        check('切り抜きへ戻ると比較が残っている', await ev(`!document.getElementById('view-mode').parentElement.hidden && document.getElementById('tag-right').textContent === '背景なし'`));
        await am(`await am.showCompare('cutout', null); return 1;`);
        await sleep(300);
        check('showCompare(null) で比較が消える（切替は隠れる・ベクターは空）', await ev(`document.getElementById('view-mode').parentElement.hidden && document.getElementById('viewport').classList.contains('no-vector')`));
        // 戻す（null）
        await ev(`window.__am.applyCutout(null)`);
        await sleep(500);
        check('applyCutout(null): 印が消え・履歴 1 行', !(await dot('cutout')) && (await histRows()).length === 1, (await histRows()).join(' / '));
        await gotoWs('vector');
        await waitFor(`/図形/.test(document.getElementById('stats').textContent) && !/適用中/.test(document.getElementById('stats').textContent)`, 90000, '元の絵でのベクター化');
        check('元に戻すとベクターが元の絵に戻る（左半分も不透明）', (await vecAlpha(20, 325)) > 200 && (await text('#tag-left')) === '元画像');
        // 履歴の「元画像」で外す
        await gotoWs('cutout');
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(500);
        await click('#history li:nth-child(1) .h-main');
        await sleep(500);
        check('履歴の「元画像」を押すと切り抜きが外れる', !(await dot('cutout')) && (await histRows()).length === 1);
        // 復元を適用 → 切り抜き → 復元を掛け直す → 外れて toast
        await gotoWs('restore');
        await click('[data-r="go"]');
        await restoreDone();
        await click('[data-act="use"]');
        await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 30000, '復元の適用');
        await gotoWs('cutout');
        check('復元を適用していれば切り抜きの入力は復元後（1300×1300）', await am(`return am.getStageInput().image.width === 1300;`));
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(600);
        rows = await histRows();
        check('履歴が 3 行（元画像・復元・背景なし）・3 行目が使用中', rows.length === 3 && /^元画像/.test(rows[0]) && /^復元/.test(rows[1]) && /^背景なし/.test(rows[2]) && /true$/.test(rows[2]), rows.join(' / '));
        check('復元・切り抜きの両方の印', (await dot('restore')) && (await dot('cutout')));
        await gotoWs('restore');
        check('復元ワークスペースでも復元の元画像は 650×650 のまま', /元画像\s*650×650/.test(await text('#stats')), await text('#stats'));
        await click('[data-r="go"]');
        await restoreDone();
        await click('[data-act="use"]');
        await waitFor(`!document.getElementById('toast').hidden && /切り抜きを外しました/.test(document.getElementById('toast').textContent)`, 30000, '切り抜きを外す toast');
        check('復元を適用し直すと切り抜きが外れて toast「画像が変わったので切り抜きを外しました」', !(await dot('cutout')) && (await dot('restore')) && (await text('#toast')) === '画像が変わったので切り抜きを外しました', await text('#toast'));
        // 復元後の上に切り抜き → 履歴の「復元」で切り抜きだけ外す → 「元画像」で全部外す
        await gotoWs('cutout');
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(500);
        await click('#history li:nth-child(2) .h-main');
        await sleep(800);
        check('履歴の「復元」を押すと切り抜きだけ外れて復元は残る', !(await dot('cutout')) && (await dot('restore')) && (await histRows()).length === 2);
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(500);
        await click('#history li:nth-child(1) .h-main');
        await waitFor(`document.querySelector('#tab-restore .ws-dot').hidden && document.querySelector('#tab-cutout .ws-dot').hidden`, 30000, '全部外れる');
        check('履歴の「元画像」で復元と切り抜きが両方外れる', (await histRows()).length >= 1 && /true$/.test((await histRows())[0]), (await histRows()).join(' / '));
        // 別の画像を開く → 残らない
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(500);
        check('（別の画像の前）切り抜きが付いている', await dot('cutout'));
        await setFile('#file-input', opt.imageAlpha);
        await waitFor(`document.getElementById('file-name').textContent.includes('Lea.png')`, 30000, '別の画像');
        await sleep(800);
        check('別の画像を開くと切り抜きは残らない（印なし・履歴 1 行・状態欄に出ない）', !(await dot('cutout')) && (await histRows()).length === 1 && !/適用中/.test(await text('#stats')), `${(await histRows()).join(' / ')} / ${await text('#stats')}`);
        await shot('u-3-after-new-image');
      });

      await step('v', '中央の道具の口: setTool・imageToClient・scale（ドラッグは道具へ・Space/中ボタンは移動・仕切りは動く・外すと今までどおり）', async () => {
        await open({ 'assetmaker.ws': 'cutout' }, { e2e: '1' });
        await setFile('#file-input', opt.image);
        await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
        await sleep(1200);
        await am(`const i = am.getStageInput().image; const cut = ${mkCut}; await am.showCompare('cutout', { before: i, after: cut.image, tagLeft: '元画像', tagRight: '背景なし' }); return 1;`);
        await sleep(500);
        const geo = await ev(`(() => { const v = window.__am.viewer; const a = v.imageToClient(0, 0), b = v.imageToClient(650, 650); return { a, b, scale: v.scale, w: b.x - a.x }; })()`);
        check('imageToClient と scale が整合（650 画素 = 650 × scale px）', geo.scale > 0 && Math.abs(geo.w - 650 * geo.scale) < 0.5 && Math.abs(geo.b.y - geo.a.y - 650 * geo.scale) < 0.5, JSON.stringify(geo));
        await ev(`window.__log = []; window.__am.viewer.setTool({ cursor: 'crosshair', down: (p, e) => window.__log.push(['down', p.x, p.y, e.button]), move: (p) => window.__log.push(['move', p.x, p.y]), up: (p) => window.__log.push(['up', p.x, p.y]), hover: (p) => window.__log.push(['hover', p ? p.x : null, p ? p.y : null]) }); true`);
        const cur = await ev(`getComputedStyle(document.getElementById('viewport')).cursor`);
        check('道具のカーソルが出る（crosshair）', cur === 'crosshair', cur);
        const toC = (x, y) => ev(`window.__am.viewer.imageToClient(${x}, ${y})`);
        const org0 = await toC(0, 0);
        const p0 = await toC(100, 200), p1 = await toC(160, 230);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x, y: p0.y });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p1.x, y: p1.y, button: 'left', buttons: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p1.x, y: p1.y, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(200);
        let log = await ev(`window.__log`);
        const near = (e, k, x, y) => e && e[0] === k && Math.abs(e[1] - x) < 0.8 && Math.abs(e[2] - y) < 0.8;
        const dn = log.find((e) => e[0] === 'down'), mv = log.filter((e) => e[0] === 'move'), up = log.find((e) => e[0] === 'up');
        check('左ドラッグ: down(100,200)・move・up(160,230) が元画像の画素で届く', near(dn, 'down', 100, 200) && dn[3] === 0 && mv.length >= 1 && near(up, 'up', 160, 230), JSON.stringify(log));
        check('hover が届く（down の前の mouseMoved）', log.some((e) => e[0] === 'hover'), JSON.stringify(log.slice(0, 3)));
        const org1 = await toC(0, 0);
        check('道具があるあいだ左ドラッグでは絵が動かない', Math.abs(org1.x - org0.x) < 0.5 && Math.abs(org1.y - org0.y) < 0.5, JSON.stringify([org0, org1]));
        check('道具のドラッグのあと click（色の選択）は出ない・比較のモードは変わらない', (await ev(`document.getElementById('viewport').dataset.mode`)) === 'compare');
        // 絵の外でも値を返す
        await ev(`window.__log.length = 0; true`);
        const out = await toC(-30, -20);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: out.x, y: out.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: out.x, y: out.y, button: 'left', buttons: 0, clickCount: 1 });
        log = await ev(`window.__log`);
        check('絵の外でも負の座標が届く', near(log.find((e) => e[0] === 'down'), 'down', -30, -20), JSON.stringify(log));
        // 中ボタンは移動
        await ev(`window.__log.length = 0; true`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'middle', buttons: 4, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x + 40, y: p0.y + 25, button: 'middle', buttons: 4 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p0.x + 40, y: p0.y + 25, button: 'middle', buttons: 0, clickCount: 1 });
        await sleep(150);
        const org2 = await toC(0, 0);
        log = await ev(`window.__log.filter((e) => e[0] !== 'hover')`);
        check('中ボタンのドラッグは移動（+40, +25）で、道具には届かない', Math.abs(org2.x - org1.x - 40) < 1 && Math.abs(org2.y - org1.y - 25) < 1 && log.length === 0, JSON.stringify({ org1, org2, log }));
        // Space+左ドラッグも移動
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x - 30, y: p0.y - 10, button: 'left', buttons: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p0.x - 30, y: p0.y - 10, button: 'left', buttons: 0, clickCount: 1 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        await sleep(150);
        const org3 = await toC(0, 0);
        log = await ev(`window.__log.filter((e) => e[0] !== 'hover')`);
        check('Space+左ドラッグは移動（−30, −10）で、道具には届かない', Math.abs(org3.x - org2.x + 30) < 1 && Math.abs(org3.y - org2.y + 10) < 1 && log.length === 0, JSON.stringify({ org2, org3, log }));
        // ホイールは拡大のまま
        const z0 = await ev(`window.__am.viewer.scale`);
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p0.x, y: p0.y, deltaX: 0, deltaY: -120 });
        await sleep(150);
        check('ホイールで拡大できる', (await ev(`window.__am.viewer.scale`)) > z0 * 1.05);
        // 比較の仕切りは道具があっても動く
        await ev(`window.__am.viewer.fit(); true`);
        await sleep(200);
        const dv = await ev(`(() => { const r = document.getElementById('divider').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left }; })()`);
        await ev(`window.__log.length = 0; true`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dv.x, y: dv.y });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dv.x, y: dv.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dv.x + 120, y: dv.y, button: 'left', buttons: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dv.x + 120, y: dv.y, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(200);
        const dv2 = await ev(`document.getElementById('divider').getBoundingClientRect().left`);
        log = await ev(`window.__log.filter((e) => e[0] !== 'hover')`);
        check('道具があっても仕切りの線はドラッグで動く（+120px）・道具には届かない', Math.abs(dv2 - dv.left - 120) < 3 && log.length === 0, JSON.stringify({ before: dv.left, after: dv2, log }));
        // 外す
        await ev(`window.__am.viewer.setTool(null); window.__log.length = 0; true`);
        const cur2 = await ev(`getComputedStyle(document.getElementById('viewport')).cursor`);
        const q0 = await toC(0, 0);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x + 33, y: p0.y + 12, button: 'left', buttons: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p0.x + 33, y: p0.y + 12, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(150);
        const q1 = await toC(0, 0);
        log = await ev(`window.__log`);
        check('setTool(null) で左ドラッグは今までどおり移動・カーソルは grab に戻る', Math.abs(q1.x - q0.x - 33) < 1 && Math.abs(q1.y - q0.y - 12) < 1 && log.length === 0 && cur2 === 'grab', JSON.stringify({ q0, q1, log, cur2 }));
        await shot('v-tool');
      });

      // ---- 08・09 の枠の口（契約 p67 §6）: 作業画像・重ね絵・SVG・設定の写し・一括の中央の差し替え -------------------------------
      const PSDB64 = readFileSync(join(import.meta.dirname, '..', 'tests', 'fixtures', 'layers', 'painted.psd')).toString('base64');
      await step('w', '08・09 の枠: 作業画像の token・重ね絵が拡大に追従・SVG は編集中の結果を変えない・設定の写し・一括で中央が差し替わり戻ると拡大率が保たれる・Ctrl+Z は 08・09 で色の履歴を動かさない', async () => {
        await open({ 'assetmaker.ws': 'vector' }, { e2e: '1' });
        await setFile('#file-input', opt.image);
        await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
        await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 120000, 'ベクター化の完了');
        const api = ['getWorkingImage', 'onWorkingImageChange', 'setOverlay', 'vectorizeToSvg', 'openPsdInLayers', 'getCurrentSettings', 'showCompare', 'getStageInput', 'applyCutout'];
        check('stageApi に 6 つの新しい口と 3 つの既存の口が揃っている', await ev(`(() => { const a = window.__am.stageApi; return ${JSON.stringify(api)}.every((k) => typeof a[k] === 'function'); })()`));
        // Ctrl+Z: ベクターでは色の履歴が受ける（既定のまま）。08・09 では受けない
        const zKey = (ws) => ev(`(() => { const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; })()`);
        // 色の履歴そのものを見る（defaultPrevented は 08 のパーツ側も立てるので代わりにならない）
        const palSt = () => ev(`({ u: !document.querySelector('#pal [data-act="undo"]').disabled, r: !document.querySelector('#pal [data-act="redo"]').disabled })`);
        // ベクター化が落ち着くまで待つ（進み具合が隠れ、結果の札が出ている）。AI ありだと再実行が重い
        const settleVec = async () => { await sleep(300); await waitFor(`document.getElementById('progress').hidden && /図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化が落ち着く'); await sleep(200); };
        const palEdit = async () => {
          await settleVec();
          if ((await palSt()).u) return;
          await ev(`(() => { const i = document.querySelector('#pal .pal-sim-in'); i.value = '0.2'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pal [data-act="similar"]').click(); return true; })()`);
          await waitFor(`!document.querySelector('#pal [data-act="undo"]').disabled`, 30000, '色の編集が履歴に積まれる');
          await settleVec();
        };
        const partsOpened = () => waitFor(`!!document.querySelector('#parts-panel [data-tool][aria-checked="true"]') && !document.querySelector('#parts-panel .pt-body').hidden`, 15000, '08 の画面が絵を開き終える');
        check('04 ベクター: Ctrl+Z は色の履歴が受ける（今までどおり）', (await zKey()) === true);
        // SVG: 編集中の結果・中央の表示・進み具合の表示を変えない
        const snap = () => ev(`({ stats: document.getElementById('stats').textContent, vec: document.getElementById('img-vec').getAttribute('src'), orig: document.getElementById('img-orig').getAttribute('src'), tag: document.getElementById('tag-right').textContent })`);
        const before = await snap();
        const svg = await ev(`(async () => { const a = window.__am.stageApi; const w = a.getWorkingImage(); const c = document.createElement('canvas'); c.width = c.height = 160; const g = c.getContext('2d'); g.fillStyle = '#d33'; g.fillRect(20, 20, 80, 80); g.fillStyle = '#36c'; g.fillRect(90, 60, 60, 80); const d = g.getImageData(0, 0, 160, 160); window.__progSeen = false; const t = setInterval(() => { if (!document.getElementById('progress').hidden) window.__progSeen = true; }, 20); const r = await a.vectorizeToSvg({ data: d.data, width: 160, height: 160 }); clearInterval(t); return { head: r.slice(0, 60), paths: (r.match(/<path/g) || []).length, vb: /viewBox="0 0 160 160"/.test(r), prog: window.__progSeen, w: w.image.width }; })()`);
        check('vectorizeToSvg: 160×160 の絵が SVG（<svg・viewBox・path が 2 つ以上）になる', svg.head.startsWith('<svg') && svg.vb && svg.paths >= 2, JSON.stringify(svg));
        check('vectorizeToSvg: 進み具合の表示を出さない', svg.prog === false);
        const after = await snap();
        check('vectorizeToSvg: 編集中の結果・中央の絵・札・状態欄が変わらない', JSON.stringify(before) === JSON.stringify(after), JSON.stringify({ before, after }));
        const ab = await ev(`(async () => { const c = new AbortController(); const p = window.__am.stageApi.vectorizeToSvg(window.__am.stageApi.getWorkingImage().image, c.signal).then(() => 'done', (e) => e.name); setTimeout(() => c.abort(), 30); return await p; })()`);
        check('vectorizeToSvg: 中止できる（AbortError）', ab === 'AbortError', ab);
        const svg2 = await ev(`(async () => { const a = window.__am.stageApi; const w = a.getWorkingImage().image; const r = await a.vectorizeToSvg({ data: w.data.slice(0, 64 * 64 * 4), width: 64, height: 64 }); return r.startsWith('<svg'); })()`);
        check('中止のあとも次の頼みが通る', svg2 === true);
        check('SVG のあとも編集中のベクター化は走り直していない（結果は同じ）', JSON.stringify(await snap()) === JSON.stringify(before));
        // 設定の写し
        const cs = await ev(`(() => { const c = window.__am.stageApi.getCurrentSettings(); return { keys: Object.keys(c).sort().join(), ra: c.restore?.applied, ca: c.cutout?.applied, la: c.lineart?.applied, rcol: c.reduce.colors, opt: c.optimize.enabled, mode: c.restore?.step.mode, meth: c.cutout?.step.method, vc: typeof c.vectorize.colors, pe: 'paletteEdits' in c.vectorize }; })()`);
        check('getCurrentSettings: 6 つの項目・まだ何も使っていない・既定の値', cs.keys === 'cutout,lineart,optimize,reduce,restore,vectorize' && cs.ra === false && cs.ca === false && cs.la === false && cs.rcol >= 2 && cs.opt === false && cs.mode === 'anime' && (cs.meth === 'ai' || cs.meth === 'border') && cs.vc === 'number' && !cs.pe, JSON.stringify(cs));
        // 08 パーツ（先に 04 で色の編集を 1 つ積んでおく）
        await palEdit();
        const pal0 = await palSt();
        check('色の編集を 1 つ積んだ（元に戻すが押せる・やり直すは押せない）', pal0.u && !pal0.r, JSON.stringify(pal0));
        await key('Digit8');
        await waitFor(`document.getElementById('app').dataset.ws === 'parts'`, 5000, 'Alt+8');
        await waitFor(`!!document.querySelector('#parts-panel .pt-body')`, 15000, '08 の画面が入る（初めて開くときに読み込む）');
        await sleep(300);
        const pv = await ev(`({ hidden: document.getElementById('view-mode').parentElement.hidden, title: document.getElementById('ws-title').textContent, noVec: document.getElementById('viewport').classList.contains('no-vector'), panel: !!document.querySelector('#parts-panel .pt-body'), empty: getComputedStyle(document.querySelector('[data-ws-panel="parts"] .ws-empty')).display, stats: document.getElementById('stats').textContent })`);
        check('08 パーツ: 見出し・比較の切替は隠れる・作業画像だけ（ベクターを重ねない）・08 を開くとパーツの画面が入り、空の案内は隠れる', pv.title === 'パーツ' && pv.hidden && pv.noVec && pv.panel && pv.empty === 'none' && /作業画像\s*650×650/.test(pv.stats), JSON.stringify(pv));
        await partsOpened();
        await zKey();
        const pal1 = await palSt();
        check('08 パーツ: Ctrl+Z は色の履歴を動かさない（元に戻すは押せたまま・やり直すは押せないまま）', pal1.u && !pal1.r, JSON.stringify(pal1));
        await key('Digit4');
        await waitFor(`document.getElementById('app').dataset.ws === 'vector'`, 5000, 'Alt+4');
        await sleep(300);
        check('04 に戻って Ctrl+Z を投げると色の編集が戻る', (await zKey()) === true && await (async () => { const q = await palSt(); return !q.u && q.r; })());
        await settleVec(); // 戻した後のやり直しが終わってから 08 へ移る（08 で新しく走らせていないことを見るため）
        await key('Digit8');
        await waitFor(`document.getElementById('app').dataset.ws === 'parts'`, 5000, 'Alt+8');
        await partsOpened();
        check('08 パーツを見ている間はベクター化を走らせない', (await workers()) >= 0 && !(await ev(`!document.getElementById('progress').hidden`)));
        // 作業画像の token と変更の通知
        const wi = (expr) => ev(`(async () => { const a = window.__am.stageApi; ${expr} })()`);
        await wi(`window.__chg = 0; window.__off = a.onWorkingImageChange(() => { window.__chg++; }); return 1;`);
        const t0 = await wi(`const w = a.getWorkingImage(); return { t: w.token, w: w.image.width, name: w.name };`);
        check('getWorkingImage: 650×650・名前つき', t0.w === 650 && /Lea/.test(t0.name), JSON.stringify(t0));
        await ev(`window.__am.applyCutout(${mkCut})`);
        await sleep(700);
        const t1 = await wi(`return { t: a.getWorkingImage().token, chg: window.__chg, cut: a.getCurrentSettings().cutout.applied, line: a.getCurrentSettings().lineart.applied };`);
        check('切り抜きを適用すると token が増え、通知が 1 回来る・設定の写しの cutout.applied が真', t1.t > t0.t && t1.chg === 1 && t1.cut === true && t1.line === false, JSON.stringify(t1));
        await ev(`window.__am.applyCutout(null)`);
        await sleep(700);
        const t2 = await wi(`return { t: a.getWorkingImage().token, chg: window.__chg, cut: a.getCurrentSettings().cutout.applied };`);
        check('切り抜きを外すと token がまた増え、通知がまた来る', t2.t > t1.t && t2.chg === 2 && t2.cut === false, JSON.stringify(t2));
        // 重ね絵: 拡大に追従・縮めた大きさでもよい・道具と両立・足した順・null で外れる
        const mkOv = (key, n, rgb) => wi(`const d = new Uint8ClampedArray(${n} * ${n} * 4); for (let y = 0; y < ${n}; y++) for (let x = 0; x < ${n}; x++) if (x < ${n} / 2 && y < ${n} / 2) { const i = (y * ${n} + x) * 4; d[i] = ${rgb[0]}; d[i + 1] = ${rgb[1]}; d[i + 2] = ${rgb[2]}; d[i + 3] = 255; } a.setOverlay(${JSON.stringify(key)}, { data: d, width: ${n}, height: ${n} }); return 1;`);
        await mkOv('t1', 65, [255, 0, 0]);
        await mkOv('t2', 130, [0, 0, 255]);
        const geo = () => ev(`(() => { const o = document.getElementById('img-orig').getBoundingClientRect(); const cs = [...document.querySelectorAll('#viewport canvas.ovl')]; return { o: [o.left, o.top, o.width, o.height], cs: cs.map((c) => { const r = c.getBoundingClientRect(); return { key: c.dataset.overlay, r: [r.left, r.top, r.width, r.height], px: c.classList.contains('pixelated'), pe: getComputedStyle(c).pointerEvents, bg: getComputedStyle(c).backgroundImage, sh: getComputedStyle(c).boxShadow }; }) }; })()`);
        const same = (g) => g.cs.every((c) => c.r.every((v, i) => Math.abs(v - g.o[i]) < 0.6));
        let g = await geo();
        check('重ね絵 2 枚（足した順 t1 → t2）が作業画像と同じ位置・大きさ・下地と影は付かない・クリックを奪わない', g.cs.map((c) => c.key).join() === 't1,t2' && same(g) && g.cs.every((c) => c.pe === 'none' && c.bg === 'none' && c.sh === 'none'), JSON.stringify(g));
        await ev(`window.__am.viewer.zoomBy(1.7); window.__am.viewer.zoomBy(0.9, 300, 300); true`);
        await sleep(200);
        g = await geo();
        check('拡大・縮小のあとも重ね絵が作業画像に重なっている', same(g), JSON.stringify(g));
        await ev(`window.__am.viewer.setZoom(3); true`);
        await sleep(200);
        g = await geo();
        check('拡大 3 倍: 重ね絵の画素をにじませない（pixelated）', same(g) && g.cs.every((c) => c.px), JSON.stringify(g));
        const px = await ev(`(() => { const c = document.querySelector('canvas.ovl[data-overlay="t1"]'); const x = c.getContext('2d'); return { a: Array.from(x.getImageData(2, 2, 1, 1).data), b: Array.from(x.getImageData(60, 60, 1, 1).data), w: c.width }; })()`);
        check('重ね絵の画素が入っている（左上は赤・右下は透明・縮めた大きさのまま）', px.a[0] === 255 && px.a[3] === 255 && px.b[3] === 0 && px.w === 65, JSON.stringify(px));
        // 道具と両立: 重ね絵があってもクリックは道具へ届く（全体表示に戻して、画面の中の点を押す）
        await ev(`window.__am.viewer.fit(); true`);
        await sleep(200);
        await ev(`window.__log = []; window.__am.viewer.setTool({ cursor: 'crosshair', down: (p) => window.__log.push(['down', Math.round(p.x), Math.round(p.y)]), up: () => {} }); true`);
        const cpt = await ev(`window.__am.viewer.imageToClient(120, 90)`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cpt.x, y: cpt.y });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cpt.x, y: cpt.y, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cpt.x, y: cpt.y, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(100);
        const dlog = await ev(`window.__log`);
        check('重ね絵があっても道具（setTool）が画像の座標でクリックを受ける', dlog.length === 1 && dlog[0][0] === 'down' && Math.abs(dlog[0][1] - 120) <= 1 && Math.abs(dlog[0][2] - 90) <= 1, JSON.stringify(dlog));
        await ev(`window.__am.viewer.setTool(null); true`);
        await shot('w-overlay');
        // 09 一括: 中央がビューアの代わりに #batch-stage へ。戻ると拡大率・位置が元のまま。重ね絵は残る
        await key('Digit4');
        await waitFor(`document.getElementById('app').dataset.ws === 'vector'`, 5000, 'Alt+4');
        await sleep(500);
        await palEdit();
        const palB0 = await palSt();
        const nameBefore = await text('#file-name');
        const view0 = await ev(`({ z: document.getElementById('zoom-label').textContent, a: window.__am.viewer.imageToClient(0, 0), s: window.__am.viewer.scale })`);
        await key('Digit9');
        await waitFor(`document.getElementById('app').dataset.ws === 'batch'`, 5000, 'Alt+9');
        await sleep(400);
        const bs = await ev(`(() => { const st = document.getElementById('batch-stage'), ws = document.getElementById('workspace'); const r = st.getBoundingClientRect(), w = ws.getBoundingClientRect(); const vis = (e) => getComputedStyle(e).display !== 'none'; return { shown: !st.hidden && vis(st), full: Math.abs(r.width - w.width) < 1 && Math.abs(r.height - w.height) < 1, viewport: vis(document.getElementById('viewport')), floats: [...document.querySelectorAll('.workspace .float')].some(vis), title: document.getElementById('ws-title').textContent, stats: document.getElementById('stats').textContent, panel: vis(document.getElementById('batch-panel')) }; })()`);
        check('09 一括: #batch-stage が中央を占め、ビューアと浮かぶ操作は隠れる・見出し「一括」・中身が空でも崩れない', bs.shown && bs.full && !bs.viewport && !bs.floats && bs.title === '一括' && /作業画像\s*650×650/.test(bs.stats), JSON.stringify(bs));
        await zKey();
        const palB1 = await palSt();
        check('09 一括: Ctrl+Z は色の履歴を動かさない（元に戻す・やり直すの押せる状態が同じ）', palB0.u && palB1.u === palB0.u && palB1.r === palB0.r, JSON.stringify({ palB0, palB1 }));
        await shot('w-batch');
        // 一括の中で画像をドロップ・貼り付けしても、開いている絵は替わらない（一覧が自分で受ける）
        const dropped = await ev(`(async () => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([1, 2, 3])], 'dropped-in-batch.png', { type: 'image/png' })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); const pe = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); window.dispatchEvent(pe); await new Promise((r) => setTimeout(r, 600)); return { name: document.getElementById('file-name').textContent, overlay: document.getElementById('drop-overlay').classList.contains('show') }; })()`);
        check('09 一括: ウィンドウへのドロップ・貼り付けで開いている絵は替わらない', dropped.name === nameBefore && !dropped.overlay, JSON.stringify({ nameBefore, dropped }));
        await key('Digit8');
        await waitFor(`document.getElementById('app').dataset.ws === 'parts'`, 5000, 'Alt+8');
        await sleep(400);
        const view1 = await ev(`({ z: document.getElementById('zoom-label').textContent, a: window.__am.viewer.imageToClient(0, 0), s: window.__am.viewer.scale })`);
        check('一括から戻ると、ビューアの拡大率・位置が元のまま', view1.z === view0.z && Math.abs(view1.s - view0.s) < 1e-9 && Math.abs(view1.a.x - view0.a.x) < 0.6 && Math.abs(view1.a.y - view0.a.y) < 0.6, JSON.stringify({ view0, view1 }));
        g = await geo();
        check('一括から戻ると重ね絵も作業画像に重なっている', g.cs.length === 2 && same(g), JSON.stringify(g));
        // 外す
        await mkOv('t1', 65, [255, 0, 0]);
        await wi(`a.setOverlay('t1', null); return 1;`);
        g = await geo();
        check('setOverlay(key, null) で 1 枚だけ外れる', g.cs.length === 1 && g.cs[0].key === 't2', JSON.stringify(g.cs.map((c) => c.key)));
        await key('Digit4');
        await waitFor(`document.getElementById('app').dataset.ws === 'vector'`, 5000, 'Alt+4');
        await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 120000, '切り抜きを外したあとのベクター化');
        check('04 ベクターへ戻ると Ctrl+Z をまた色の履歴が受ける・ビューアは作業画像のまま比較できる', (await zKey()) === true && !(await ev(`document.getElementById('view-mode').parentElement.hidden`)));
        // 別の画像を開くと重ね絵は全部外れ、通知が来る・token が進む
        const tk = await wi(`return a.getWorkingImage().token;`);
        await setFile('#file-input', opt.imageAlpha);
        await waitFor(`/Lea\.png/.test(document.getElementById('file-name').textContent)`, 30000, '別の画像');
        await sleep(500);
        const nw = await wi(`return { t: a.getWorkingImage().token, chg: window.__chg, ovl: document.querySelectorAll('canvas.ovl').length };`);
        check('別の画像を開くと、token が進み・通知が来て・重ね絵が全部外れる', nw.t > tk && nw.chg === 3 && nw.ovl === 0, JSON.stringify({ tk, nw }));
        await wi(`window.__off(); return 1;`);
        // PSD をレイヤーとして開く
        const psd = await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(PSDB64)}), (c) => c.charCodeAt(0)); try { await window.__am.stageApi.openPsdInLayers(b, 'parts-test.psd'); return { ok: true, ws: document.getElementById('app').dataset.ws, name: document.getElementById('file-name').textContent, layers: !document.getElementById('layers').hidden }; } catch (e) { return { ok: false, err: String(e) }; } })()`);
        check('openPsdInLayers: PSD を開いて 06 レイヤーへ移る（ファイルを開いたのと同じ扱い）', psd.ok && psd.ws === 'layers' && psd.name === 'parts-test.psd' && psd.layers, JSON.stringify(psd));
        await shot('w-psd-layers');
      });
    }

  if (opt.aiOff) {
    await step('j', 'AI サーバなし（ASSETMAKER_AI=off）', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await waitFor(`!document.querySelector('[data-r="server"]').hidden`, 20000, 'サーバの帯');
      check('帯「AI サーバに接続できません」', /AI サーバに接続できません/.test(await text('[data-r="server"]')));
      const chip = (await text('#ai-status'))?.trim();
      check('AI チップが 未接続', /未接続/.test(chip ?? ''), `「${chip}」`);
      const dev = await ev(`[...document.querySelectorAll('[data-r="device"] button')].map((b) => b.textContent + ':' + (b.disabled ? 'off' : 'on') + ':' + b.getAttribute('aria-checked')).join(' ')`);
      check('AI の実行先は選べない（ブラウザ内だけ）', /GPU:off/.test(dev) && /CPU:off/.test(dev) && /自動:off/.test(dev) && /ブラウザ内:on/.test(dev), dev);
      const tips = await ev(`[...document.querySelectorAll('[data-r="device"] button:disabled')].map((b) => b.dataset.tip).join('|')`);
      check('サーバなし: 選べない実行先の理由は「AI サーバが必要です」', tips === 'AI サーバが必要です|AI サーバが必要です|AI サーバが必要です', tips);
      await shot('j-ai-off');
      await click('[data-mode="pixel"]');
      await click('[data-scale="4"]');
      await click('[data-r="go"]');
      await restoreDone(60000);
      const nat = await ev(`({ o: document.getElementById('img-orig').naturalWidth, v: document.getElementById('img-vec').naturalWidth })`);
      check('ドット絵は AI なしで動く', nat.v === nat.o * 4, JSON.stringify(nat));
    });
    await step('x', 'AI サーバの確認が一瞬失敗して戻る: 選んでいた設定に戻る（偽の health）', async () => {
      await open({ 'assetmaker.ws': 'restore' });
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await ev(`(() => {
        const lv = ['conservative', 'none', 'denoise3'];
        const ill = { available: true, engine: 'realcugan', model: 'x', scales: [2, 3, 4], denoise: { 2: ['conservative', 'none', 'denoise1', 'denoise2', 'denoise3'], 3: lv, 4: lv }, devices: ['auto', 'gpu', 'cpu'], models: [], native_scale: { 2: 2, 3: 3, 4: 4 } };
        const es = { ...ill, engine: 'realesrgan', denoise: { 2: ['none'], 3: ['none'], 4: ['none'] }, devices: ['auto', 'gpu'], native_scale: { 2: 4, 3: 4, 4: 4 } };
        const h = { ok: true, name: 'assetmaker-ai', version: '0', api: 1, engines: { realcugan: { available: true, cpu: true, gpu: true, reason: null } }, modes: { illustration: ill, anime: es, general: es },
          gpu: { present: true, name: 'fake', total_mb: 12000, free_mb: 9000, lane: { reachable: true, busy: false, holder: null } }, limits: { max_input_px: 16e6, max_output_px: 36e6, max_upload_mb: 64, max_engine_px: 64e6 }, queue: { running: 0, queued: 0 } };
        window.__up = true;
        const f = window.fetch;
        window.fetch = (u, o) => String(u?.url ?? u).endsWith('/api/health') ? (window.__up ? Promise.resolve(new Response(JSON.stringify(h), { headers: { 'content-type': 'application/json' } })) : Promise.reject(new TypeError('Failed to fetch'))) : f(u, o);
        return true;
      })()`);
      const recheck = async (up) => {
        await ev(`window.__up = ${up}; true`);
        await click('#ai-status'); // 状態の札を開くと確かめ直す
        await waitFor(`${up ? '!' : ''}/未接続/.test(document.getElementById('ai-status').textContent)`, 15000, up ? '接続' : '未接続');
        await click('#ai-status');
        await sleep(150);
      };
      const now = () => ev(`(() => { const on = (r, k) => document.querySelector('[data-r="' + r + '"] button[aria-checked="true"]')?.dataset[k] ?? null; return [on('scale', 'scale'), on('denoise', 'denoise'), on('device', 'device')].join(); })()`);
      await recheck(true);
      await click('[data-mode="illustration"]');
      await click('[data-scale="3"]');
      await click('[data-device="gpu"]');
      const before = await now();
      await recheck(false);
      const down = await now();
      check('切れている間は「ブラウザ内」', before === '3,conservative,gpu' && down === '2,none,browser', `${before} → ${down}`);
      await recheck(true);
      check('戻ると、倍率・ノイズ除去・実行先が元どおり', (await now()) === before, await now());
      await recheck(false);
      await click('[data-denoise="denoise3"]');
      await recheck(true);
      check('切れている間に選び直した所は残る', (await now()) === '3,denoise3,gpu', await now());
      await recheck(false);
      await click('[data-device="browser"]');
      await recheck(true);
      check('自分で「ブラウザ内」を選んだら、戻っても変えない', (await now()).endsWith(',browser'), await now());
    });
  }

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !(opt.aiOff && /Failed to load resource|ERR_CONNECTION_REFUSED|127\.0\.0\.1:5181/.test(e)));
  console.log(`コンソールのエラー: ${errs.length} 件${opt.aiOff ? `（AI サーバ未接続による通信失敗 ${consoleErrors.length - errs.length} 件は除く）` : ''}`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-restore 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
