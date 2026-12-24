// 開発用: Edge（headless）で画面を開き、JavaScript を順に実行してスクリーンショットを撮る。Node 22 だけで動く。
//
//   node scripts/shot.mjs --url http://127.0.0.1:5190/ --size 1280x800 [--dark] \
//     --eval "document.getElementById('btn-sample').click()" --wait 4000 \
//     --file "#file-input=D:\\x\\a.psd" --eval "..." --out C:\\tmp\\shot.png
//
// --eval / --wait / --file / --out は書いた順に実行する（何個でも）。--out は、その時点の画面を PNG で保存する。
// --eval の戻り値は標準出力に出す。コンソールのエラー・例外は "[console.error]" で出し、最後に件数を出す。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

// ---- 引数 -----------------------------------------------------------------------------------
const argv = process.argv.slice(2);
let url = 'http://127.0.0.1:5190/';
let size = [1280, 800];
let dark = false;
const steps = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => {
    if (i + 1 >= argv.length) throw new Error(`${a} に値がありません`);
    return argv[++i];
  };
  if (a === '--url') url = next();
  else if (a === '--size') size = next().split('x').map(Number);
  else if (a === '--dark') dark = true;
  else if (a === '--eval') steps.push({ k: 'eval', v: next() });
  else if (a === '--wait') steps.push({ k: 'wait', v: Number(next()) });
  else if (a === '--out') steps.push({ k: 'out', v: next() });
  else if (a === '--file') {
    const v = next();
    const at = v.indexOf('=');
    steps.push({ k: 'file', sel: v.slice(0, at), path: v.slice(at + 1) });
  } else throw new Error(`知らない引数: ${a}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on('error', rej);
  });

// ---- Edge を起こす ---------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'shot-edge-'));
const edge = spawn(
  EDGE,
  [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-component-update', '--disable-background-networking',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-gpu',
    `--window-size=${size[0]},${size[1]}`,
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
);
let errors = 0;
let ws = null;

async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}

try {
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
    } catch { /* まだ */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('Edge の DevTools に繋がりません');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket エラー')); });
  let id = 0;
  const pending = new Map();
  const waiters = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(`${m.error.message}`)) : res(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) {
      errors++;
      console.log('[console.error]', m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors++;
      const d = m.params.exceptionDetails;
      console.log('[exception]', d.exception?.description ?? d.text);
    } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      errors++;
      console.log('[log.error]', m.params.entry.text, m.params.entry.url ?? '');
    }
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const n = ++id;
      pending.set(n, { res, rej });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const once = (method) => new Promise((res) => waiters.push({ method, res }));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('DOM.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url });
  await Promise.race([loaded, sleep(20000)]);
  await sleep(500);

  for (const s of steps) {
    if (s.k === 'wait') await sleep(s.v);
    else if (s.k === 'eval') {
      const r = await send('Runtime.evaluate', { expression: s.v, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) { errors++; console.log('[eval exception]', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); }
      else console.log('[eval]', JSON.stringify(r.result.value));
    } else if (s.k === 'file') {
      const doc = await send('DOM.getDocument', { depth: 0 });
      const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: s.sel });
      if (!q.nodeId) throw new Error(`要素が無い: ${s.sel}`);
      await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [s.path] });
      console.log('[file]', s.sel, s.path);
    } else if (s.k === 'out') {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      mkdirSync(dirname(s.v), { recursive: true });
      writeFileSync(s.v, Buffer.from(r.data, 'base64'));
      console.log('[shot]', s.v);
    }
  }
  console.log(`console errors: ${errors}`);
} catch (e) {
  console.error('shot.mjs 失敗:', e.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
