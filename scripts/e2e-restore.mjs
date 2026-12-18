// 復元機能の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。実物の AI サーバにつなぐ。
//
//   node scripts/e2e-restore.mjs --url http://127.0.0.1:5192/ --out-dir C:\tmp\e2e [--steps a,b,c] [--ai-off]
//
// 通常は a〜i・k・l〜q を流す（AI サーバが動いていること）。--ai-off は j だけ（ASSETMAKER_AI=off の preview を別に起こして使う）。
// 各手順を PASS/FAIL で出し、失敗が 1 つでもあれば exit 1。スクリーンショットは --out-dir に残す。
// 素材: --image（既定 D:\AI\outputs\oracle\matte\20260823-114104-TMA-004-Lea-white.png）/ --psd（既定 D:\AI\outputs\vectorize\Lea-layers.psd）
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5192/', out: join(tmpdir(), 'e2e-restore'), steps: null, aiOff: false,
  image: 'D:\\AI\\outputs\\oracle\\matte\\20260823-114104-TMA-004-Lea-white.png', imageAlpha: 'D:\\AI\\outputs\\oracle\\matte\\20260823-114104-TMA-004-Lea.png', psd: 'D:\\AI\\outputs\\vectorize\\Lea-layers.psd' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') opt.aiOff = true;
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
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.method === 'POST' && /\/api\/restore/.test(m.params.request.url)) posts++;
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: opt.out }).catch(() => {});
  // 新しい Worker の URL を数える（ベクター化が走ったかを見る）
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__workers = []; const W = window.Worker; window.Worker = function (u, o) { window.__workers.push(String(u)); return new W(u, o); }; window.Worker.prototype = W.prototype;` });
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
  await ev(`localStorage.clear(); ${Object.entries(initLs).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} 0`);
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
async function gotoWs(n, name) { await key(`Digit${n}`); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
const workers = () => ev(`window.__workers.filter((u) => /\\/worker-[\\w-]+\\.js/.test(u)).length`);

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
    await step('a', '画像を開く → 復元へ（Alt+2）', async () => {
      await open({ 'assetmaker.ws': 'restore' }); // 復元ワークスペースのまま開く（ベクター化が走らないことを見る）
      await setFile('#file-input', opt.image);
      await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 20000, '画像の読み込み');
      await key('Digit2');
      await sleep(1500);
      check('復元ワークスペースにいる', (await wsNow()) === 'restore');
      check('復元パネルが出ている', await ev(`!document.querySelector('[data-r="body"]').hidden`));
      const chip = (await text('#ai-status'))?.trim();
      check('AI チップが AI: GPU か AI: CPU', chip === 'AI: GPU' || chip === 'AI: CPU', `「${chip}」`);
      check('ベクター化の worker を起こしていない', (await workers()) === 0, `worker 起動数 ${await workers()}`);
      check('状態欄は 元画像 650×650 だけ', /元画像\s*650×650/.test(await text('#stats')) && !/ベクター化中/.test(await text('#stats')), await text('#stats'));
      await shot('a-restore-panel');
      // 出たら走る
      await gotoWs(3, 'vector');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了');
      check('ベクターへ移ると保留していたベクター化が走る', (await workers()) >= 1);
      await gotoWs(2, 'restore');
    });

    await step('b', '「復元する」（イラスト・2×）', async () => {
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
      check('(l) 既定（イラスト・2×・控えめ・70%・色を固定）の忠実度が「良好」', (await text('[data-r="verdict"]')) === '良好' && (await ev(`document.querySelectorAll('[data-r="reasons"]:not([hidden])').length`)) === 0);
      check('左の札が「元画像」・右の札が「復元後」', (await text('#tag-left')) === '元画像' && (await text('#tag-right')) === '復元後');
      check('比較の分割線と札が出ている', await ev(`!document.getElementById('viewport').classList.contains('no-vector') && getComputedStyle(document.getElementById('divider')).display !== 'none'`));
      check('状態欄に 復元後 1300×1300', /復元後\s*1300×1300/.test(await text('#stats')), await text('#stats'));
      await shot('b-restored-compare');
    });

    await step('c', '表示の切替（差分・元画像・復元後）と拡大', async () => {
      const labels = await ev(`[...document.querySelectorAll('#view-mode button span')].map((s) => s.textContent).join('/')`);
      check('切替の文言が 比較/元画像/復元後/差分', labels === '比較/元画像/復元後/差分', labels);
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
      const rows = await ev(`[...document.querySelectorAll('#history li button')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      check('履歴が 2 行・2 行目が使用中', rows.length === 2 && /復元 2×・イラスト/.test(rows[1]) && /true$/.test(rows[1]) && !/true$/.test(rows[0]), rows.join(' / '));
      check('復元パネルに「適用中」と「元画像に戻す」（この結果を使うは出ない）', (await ev(`!document.querySelector('[data-r="applied-badge"]').hidden && !document.querySelector('[data-r="revert"]').hidden && document.querySelector('[data-r="use"]').hidden`)) && (await text('[data-r="revert"]')) === '元画像に戻す');
      check('紫のボタンが 1 つもない（適用中・結果は新しい）', (await ev(`document.querySelectorAll('.rs-dock .btn-primary:not([hidden])').length`)) === 0);
      await shot('e-applied-restore-ws');
      await gotoWs(3, 'vector');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 90000, 'ベクター化の完了');
      const st = await text('#stats');
      const size = await ev(`({ nw: document.getElementById('img-orig').naturalWidth, meta: document.getElementById('file-meta').textContent })`);
      check('ベクター化が 1300×1300 の画像で走った', size.nw === 1300 && /1300×1300/.test(size.meta) && traceSource(st) === 1300, `${JSON.stringify(size)} / ${st}`);
      check('状態欄の先頭に 復元 2× 適用中', /復元 2×\s*適用中/.test(st), st);
      check('左の札が「復元後」・右が「ベクター」', (await text('#tag-left')) === '復元後' && (await text('#tag-right')) === 'ベクター');
      await shot('e-applied-vector-ws');
    });

    await step('f', '履歴の「元画像」→ 元に戻る → 「復元 2×…」で再適用', async () => {
      await click('#history li:nth-child(1) button');
      await waitFor(`document.getElementById('img-orig').naturalWidth === 650`, 15000, '元画像へ戻る');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent) && !/適用中/.test(document.getElementById('stats').textContent)`, 60000, '650×650 でのベクター化');
      const info = await ev(`({ meta: document.getElementById('file-meta').textContent, st: document.getElementById('stats').textContent, dot: !document.querySelector('#tab-restore .ws-dot').hidden, tag: document.getElementById('tag-left').textContent })`);
      check('650×650 に戻りベクター化し直した', /650×650/.test(info.meta) && traceSource(info.st) === 650 && !info.dot && info.tag === '元画像', JSON.stringify(info));
      const rows = await ev(`[...document.querySelectorAll('#history li button')].map((b) => b.textContent + '|' + b.getAttribute('aria-current'))`);
      check('履歴は 2 行のまま・1 行目が使用中', rows.length === 2 && /true$/.test(rows[0]), rows.join(' / '));
      await click('#history li:nth-child(2) button');
      await waitFor(`document.getElementById('img-orig').naturalWidth === 1300`, 15000, '再適用');
      await waitFor(`/図形/.test(document.getElementById('stats').textContent) && /適用中/.test(document.getElementById('stats').textContent)`, 60000, '1300×1300 のベクター化');
      check('再適用で 1300×1300 に戻る', true);
    });

    await step('g', '色ワークスペースで選んだ色が、復元でキャンバスをクリックしても変わらない', async () => {
      await gotoWs(4, 'color');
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
      await gotoWs(2, 'restore');
      await mouseClick(...B); await sleep(300);
      const after = await sel();
      check('復元でクリックしても選択が変わらない', after === keep && keep !== '', `${keep} → ${after}`);
      check('色の選択の輪郭は復元で隠れる', await ev(`getComputedStyle(document.querySelector('#viewport .layer.sel')).display === 'none'`));
      await gotoWs(3, 'vector');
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
      await gotoWs(4, 'color');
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
      await gotoWs(6, 'export');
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
      const rows = await ev(`[...document.querySelectorAll('#history li button')].map((b) => b.textContent)`);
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
      const labels = await ev(`[...document.querySelectorAll('[data-ws-panel="vector"] .help')].map((b) => b.getAttribute('aria-label'))`);
      check('「?」が 4 つ（ノイズ除去・角の鋭さ・方式・レイヤー構成）', labels.length === 4, labels.join(' / '));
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
      await shot('j-ai-off');
      await click('[data-mode="pixel"]');
      await click('[data-scale="4"]');
      await click('[data-r="go"]');
      await restoreDone(60000);
      const nat = await ev(`({ o: document.getElementById('img-orig').naturalWidth, v: document.getElementById('img-vec').naturalWidth })`);
      check('ドット絵は AI なしで動く', nat.v === nat.o * 4, JSON.stringify(nat));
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
