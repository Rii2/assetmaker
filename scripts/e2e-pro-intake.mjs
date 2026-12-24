// ① 素体・② パーツの、PSD の取り込みの通し確認（Edge を CDP で動かす・Node だけで動く）。仕様 docs/assetmaker/pro-ui-spec.md §9。
//
//   node scripts/e2e-pro-intake.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e/pro-intake [--steps A,B]
//
// 絵は、この通しの中で ag-psd で書く（tests/psd-import-figure.ts と、書き出した素体の PSD。利用者の絵は使わない）。
// 狙いの操作は、本物のマウス・キー・ファイル選び・落とす操作（CDP の Input.* と Page.fileChooserOpened）。__am は、結果を読むのと、用意（自分の動き・スキン・時刻）にだけ使う。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-intake'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-url') next(); // AI は使わない
  else if (a !== '--ai-off') throw new Error(`知らない引数: ${a}`);
}
opt.out = resolve(opt.out); // ファイル選びへ渡す道は、絶対の道でないと開けない
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
/** AI サーバは使わない。誰もいない所へ向ける（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 試験用の PSD（TypeScript の部品を使うので、別のプロセスで書く）------------------------------
const PSD_TOOL = `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { box, figure, lay, psd } from './tests/psd-import-figure.ts';
import { slotDef, slotLabel } from './src/rig/family.ts';
import { buildMannequin } from './src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from './src/rig/templates.ts';
const [what, dir, id] = process.argv.slice(1), put = (name, bytes) => writeFileSync(join(dir, name), bytes);
if (what === 'make') {
  const f = figure(), each = (l, fn) => (l.children ? { ...l, children: l.children.map((k) => each(k, fn)) } : fn(l));
  put('斜めの子.psd', psd(f.width, f.height, f.layers));
  // 描き直した絵: 色を変えて、少し動かし、口の形を 1 つ足す
  const red = (l) => { const d = new Uint8ClampedArray(l.imageData.data); for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] >>= 1; } return { ...l, left: l.left + 3, top: l.top + 2, imageData: { ...l.imageData, data: d } }; };
  const again = f.layers.map((l) => each(l, red)).map((l) => (l.name === '口' ? { ...l, children: [...l.children, { ...lay('笑顔', box(520, 440, 30, 12, [200, 40, 60])), hidden: true }] } : l));
  put('描き直し.psd', psd(f.width, f.height, again));
  // 紙を広げて（左右に 200・下に 200）描き直した絵と、そのうちの 1 枚だけの絵（合わせられない）
  const wider = again.filter((l) => l.name !== '背景').map((l) => each(l, (q) => ({ ...q, left: q.left + 200 })));
  put('紙を広げた描き直し.psd', psd(f.width + 400, f.height + 200, wider));
  put('紙を広げた前髪.psd', psd(f.width + 400, f.height + 200, wider.filter((l) => l.name === '前髪')));
  put('下書き入り.psd', psd(f.width, f.height, [{ ...lay('下書き', box(300, 200, 400, 500, [90, 90, 90])), hidden: true }, ...f.layers]));
  // 両目を 1 枚に描いて、片方の名前を付けた PSD（取り込みでは分かれない）
  const eyes = f.expect.find((e) => e.slots.join() === 'eyeL,eyeR').art;
  put('両目が一枚.psd', psd(f.width, f.height, f.layers.map((l) => (l.name === '目' ? lay('左目', eyes) : l))));
  // 4,096 を超える PSD: 同じ絵を引き伸ばした物
  const k = 4.3, zoom = (l) => { const { data, width: w, height: h } = l.imageData, W = Math.round(w * k), H = Math.round(h * k), from = new Uint32Array(data.buffer, data.byteOffset, w * h), out = new Uint32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = from[Math.min(h - 1, Math.floor(y / k)) * w + Math.min(w - 1, Math.floor(x / k))];
    return { ...l, left: Math.round(l.left * k), top: Math.round(l.top * k), imageData: { data: new Uint8ClampedArray(out.buffer), width: W, height: H } }; };
  put('大きい子.psd', psd(Math.round(f.width * k), Math.round(f.height * k), f.layers.filter((l) => l.name !== '背景').map((l) => each(l, zoom))));
  // レイヤーの画面で開ける大きさ（合わせて 2 GB）を超え、1 枚の絵としても縮めて開く（2,400 万画素を超える）PSD: 紙いっぱいの、ほとんど空のレイヤーを 32 枚足した物
  const W = 5000, H = 5000, sheet = (v) => ({ data: new Uint8ClampedArray(W * H * 4).fill(v), width: W, height: H }), blank = sheet(0);
  blank.data.set([1, 2, 3, 255]);
  put('大きすぎる子.psd', writePsdUint8Array({ width: W, height: H, imageData: sheet(200), children: [...f.layers.filter((l) => l.name !== '背景').map((l) => each(l, zoom)), ...Array.from({ length: 32 }, (_, i) => ({ name: '# 白紙 ' + (i + 1), hidden: true, left: 0, top: 0, imageData: blank }))].reverse() }, { noBackground: true }));
  put('壊れた絵.psd', new Uint8Array(64));
  put('別の絵.psd', psd(64, 64, [lay('ぜんぜん違う名前', box(2, 2, 3, 3, [1, 2, 3]))]));
} else {
  // 書き出した素体の PSD の、名前の付いた空のレイヤーに、人形の絵を描く（大きさは PSD に合わせる）
  const p = readPsd(readFileSync(join(dir, '素体.psd')), { useImageData: true, skipCompositeImageData: true, skipThumbnail: true }), t = BUILTIN_TEMPLATES.find((x) => x.id === id), k = p.width / t.width;
  const doll = buildMannequin({ ...t, width: p.width, height: p.height, joints: Object.fromEntries(Object.entries(t.joints).map(([b, j]) => [b, { x: j.x * k, y: j.y * k }])) }, { variants: false });
  let n = 0;
  for (const [slot, { variants: [v] }] of Object.entries(doll.slots)) { const g = p.children.find((c) => c.name === slotLabel(t, slotDef(null, slot))); if (!g || !v) continue; Object.assign(g.children[0], { left: v.x, top: v.y, imageData: v.image }); n++; }
  put('描いた素体.psd', writePsdUint8Array({ width: p.width, height: p.height, children: p.children }, { noBackground: true }));
  console.log(JSON.stringify({ width: p.width, height: p.height, names: p.children.map((c) => c.name), drawn: n, k }));
}`;
function psdTool(...args) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', PSD_TOOL, ...args], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`PSD を書けません: ${r.stderr.slice(-600)}`);
  return r.stdout.trim();
}
const psdFile = (name) => join(FIX, `${name}.psd`);

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null, failed = 0, id = 0, chooserFile = null;
const consoleErrors = [], results = [], pending = new Map(), waiters = [];
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
const once = (method) => new Promise((res) => waiters.push({ method, res }));
/** 保存（a[download] のクリック）を横取りする。利用者のダウンロードの置き場には、何も出さない。 */
const GRAB = `window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (!this.download) return oc.call(this); const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); };`;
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
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    if (m.method === 'Page.fileChooserOpened') { const files = chooserFile ? [chooserFile] : []; chooserFile = null; send('DOM.setFileInputFiles', { files, backendNodeId: m.params.backendNodeId }).catch((x) => console.log('ファイルを渡せません', x.message)); return; }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  await send('Browser.setDownloadBehavior', { behavior: 'deny' });
  await send('Network.setBlockedURLs', { urls: ['http://127.0.0.1:5181/*', 'http://localhost:5181/*'] });
  for (const source of [`try { localStorage.setItem('assetmaker.aiUrl', '${DEAD_AI}'); } catch {}`, GRAB]) await send('Page.addScriptToEvaluateOnNewDocument', { source });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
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
    await sleep(60);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function reload() { const l = once('Page.loadEventFired'); await send('Page.reload'); await Promise.race([l, sleep(20000)]); await sleep(500); }
/** 何も覚えていない、開いたばかりの画面。rig = 10 アニメまで進む。 */
async function fresh(rig = true) {
  await setSize(1280, 900);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', '${DEAD_AI}'); ['work', 'rig', 'scene', 'rig.guide'].forEach((n) => indexedDB.deleteDatabase('assetmaker.' + n)); 0`);
  await reload();
  if (rig) await toRig();
}
async function toRig() { await ev(navTo('rig')); await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 アニメ'); await sleep(200); }

// ---- 検査の道具 -----------------------------------------------------------------------------
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
}
function check(name, ok, detail = '') {
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed, t0 = Date.now();
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before, sec: Math.round((Date.now() - t0) / 1000) });
}

// ---- この通しの道具 --------------------------------------------------------------------------
const D = 'window.__am.rig.debug', S = `${D}.store`;
/** 「=文」は、その文の見えているボタン。ほかは CSS。 */
const Q = (s) => (s[0] === '=' ? `[...document.querySelectorAll('dialog[open] button, button')].find((b) => b.textContent.trim() === ${JSON.stringify(s.slice(1))} && b.checkVisibility())` : `document.querySelector(${JSON.stringify(s)})`);
const frames = (n = 3) => ev(`new Promise((r) => { let k = ${n}; const f = () => (k-- > 0 ? requestAnimationFrame(f) : r(true)); f(); })`);
/** 見えている文（無ければ空。閉じた details の中は、見えていない）。 */
const text = (s) => ev(`(() => { const e = ${Q(s)}; return e?.checkVisibility() ? e.textContent.replace(/\\u00a0/g, ' ').trim() : ''; })()`);
const has = (s) => ev(`!!${Q(s)}?.checkVisibility()`);
const store = (expr) => ev(`(() => { const s = ${S}, c = s.character; return ${expr}; })()`);
const tpl = () => store('s.template.id');
const joints = () => store('JSON.stringify(c.joints)');
const toast = () => ev(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent.replace(/\\u00a0/g, ' ').trim() : ''; })()`);
const saysToast = (re, ms = 8000) => waitFor(`(() => { const t = document.getElementById('toast'); return !!t && !t.hidden && ${re}.test(t.textContent); })()`, ms, `知らせ ${re}`);
const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, ...o });
/** 押す所を見える所へ送ってから、真ん中を押す。ほかの物が上に載っていて押せない時は失敗。 */
async function press(s) {
  const c = await ev(`(() => { const e = ${Q(s)}; if (!e) return null; let c; for (const block of ['nearest', 'center']) { e.scrollIntoView({ block }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y); c = { x, y, ok: !!hit && (e.contains(hit) || (hit.contains(e) && !!hit.closest('label'))), on: hit?.className ?? '', off: e.disabled === true }; if (c.ok) break; } return c; })()`);
  if (!c) throw new Error(`押す物がありません: ${s}`);
  if (c.off) throw new Error(`押せない状態です: ${s}`);
  if (!c.ok) throw new Error(`上に「${c.on}」が載っていて押せません: ${s}`);
  await mouse('mouseMoved', c.x, c.y); await mouse('mousePressed', c.x, c.y); await mouse('mouseReleased', c.x, c.y); await frames(3);
}
const KEYS = { ' ': ['Space', 32, ' '], Escape: ['Escape', 27], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], Tab: ['Tab', 9], Enter: ['Enter', 13, '\r'], z: ['KeyZ', 90] };
async function key(k, { ctrl = false, shift = false } = {}) {
  const [code, vk, t] = KEYS[k], modifiers = (ctrl ? 2 : 0) + (shift ? 8 : 0), o = { key: k, code, windowsVirtualKeyCode: vk, modifiers };
  await send('Input.dispatchKeyEvent', { type: t && !ctrl ? 'keyDown' : 'rawKeyDown', ...o, ...(t && !ctrl ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...o });
  await frames(3);
}
const undo = () => key('z', { ctrl: true });
/** ファイル選びの窓が出たら path を渡す、を用意してから、s を押す。 */
async function choose(path, s) { chooserFile = path; await press(s); for (let i = 0; i < 80 && chooserFile; i++) await sleep(50); if (chooserFile) { chooserFile = null; throw new Error(`ファイル選びの窓が出ません: ${s}`); } }
const idle = (ms = 90000) => waitFor(`!window.__am.rig.isBusy()`, ms, '処理が終わる');
/** キャラクターが入れ替わる（か、直る）のを待つ。before = 押す前に mark() で控えた物。 */
const mark = () => ev(`window.__was = ${S}.character; true`);
const changed = (ms = 90000) => waitFor(`${S}.character !== window.__was && !window.__am.rig.isBusy()`, ms, 'キャラクターが変わる');
/** 段を開く（見出しを押す）。 */
async function openStep(n) { if (!(await ev(`document.querySelector('#rig-panel .rig-sec[data-step="${n}"]').open`))) await press(`#rig-panel .rig-sec[data-step="${n}"] > summary`); await waitFor(`document.querySelector('#rig-panel .rig-sec[data-step="${n}"]').open`, 3000, `段 ${n}`); await frames(3); }
/** ① の「PSD を開く…」から開いて、キャラクターになるまで待つ。 */
async function openPsd(name) { await openStep(1); await mark(); await choose(psdFile(name), '.ra-imports [data-a="psd"]'); await changed(); }
/** 進みの帯と「中止」が、今の画面に見えていて、押せるか（送らずに見る）。 */
const busySeen = () => ev(`(() => { const b = [...document.querySelectorAll('#rig-panel .rig-busy')].find((x) => !x.hidden && x.checkVisibility()); if (!b) return { ok: false }; const r = b.getBoundingClientRect(), stop = b.querySelector('button').getBoundingClientRect(), hit = document.elementFromPoint(stop.left + stop.width / 2, stop.top + stop.height / 2); return { ok: r.top >= 0 && r.bottom <= innerHeight && !!hit && b.contains(hit), step: b.closest('.rig-sec').dataset.step, top: Math.round(r.top), bottom: Math.round(r.bottom), h: innerHeight, on: hit?.className ?? '' }; })()`);
/** ステージ（か、at の所）へファイルを落とす（本物の落とす操作）。 */
async function drop(path, at = null) {
  const r = at ?? await ev(`(() => { const b = document.getElementById('rig-stage').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  for (const type of ['dragEnter', 'dragOver', 'drop']) { await send('Input.dispatchDragEvent', { type, x: r.x, y: r.y, data: { items: [], files: [path], dragOperationsMask: 1 } }); await sleep(80); }
}
/** 開いている窓の上と外側に、もう 1 つ PSD を落とし、外側も押す。窓も、後ろの画面（整える側の絵・キャラクター）も、そのままか。 */
async function holds(sel) {
  const state = () => ev(`JSON.stringify({ windows: document.querySelectorAll('dialog[open]').length, asked: !!document.querySelector('${sel}[open]'), art: document.getElementById('app').dataset.state, overlay: document.getElementById('drop-overlay').classList.contains('show'), busy: window.__am.rig.isBusy(), same: ${S}.character === window.__was })`);
  await mark();
  const was = await state(), b = await ev(`(() => { const r = document.querySelector('${sel}[open]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, side: r.left / 2 }; })()`);
  for (const at of [{ x: b.x, y: b.y }, { x: b.side, y: b.y }]) await drop(psdFile('両目が一枚'), at);
  for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, b.side, b.y);
  await sleep(2000); // 後ろで読み始めていれば、絵が替わる
  const now = await state();
  return { ok: now === was, was, now };
}
const downloaded = async (ms = 60000) => { await waitFor(`window.__dl !== null`, ms, '保存'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
/** 押せないボタンに乗せて、理由の吹き出しが読めるか（ボタンと一緒に薄くならず、隣の下に隠れない）。 */
async function reasonShown(sel) {
  const c = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouse('mouseMoved', c.x, c.y); await sleep(700);
  return ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}), s = getComputedStyle(e), t = getComputedStyle(e, '::after'); return { off: e.disabled, tip: e.dataset.tip, shown: s.opacity === '1' && s.zIndex === 'auto' && t.opacity === '1' && Number(t.zIndex) > 0 }; })()`);
}
/** ② の道具 4 つに順に乗せて、吹き出しで欄が横に広がった幅（0 = 収まっている・-1 = 出ていない）。760px 以下では、どの画面も吹き出しを出さない（style.css）。 */
async function toolTips() {
  const over = [];
  for (let i = 1; i <= 4; i++) {
    const c = await ev(`(() => { const e = document.querySelector('.ra-tools .btn:nth-child(${i})'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse('mouseMoved', c.x, c.y); await frames(2);
    over.push(await ev(`(() => { const e = document.querySelector('.ra-tools .btn:nth-child(${i})'), p = e.closest('.inspector-scroll'); return getComputedStyle(e, '::after').display === 'none' ? -1 : p.scrollWidth - p.clientWidth; })()`));
  }
  return over;
}
/** 行の … のメニュー（② のパーツ）。 */
async function rowMenu(slot) { await openStep(2); await press(`.ra-prow[data-slot="${slot}"] [data-a="row-menu"]`); await waitFor(`!!document.querySelector('.ra-menu')`, 3000, 'メニュー'); }
const menuItem = (label) => ev(`(() => { const b = [...document.querySelectorAll('.ra-menu .ra-mi')].find((x) => x.textContent === ${JSON.stringify(label)}); return b ? { off: b.disabled, title: b.title } : null; })()`);
/** 中身を持つスロットの数・名前。 */
const slots = () => store(`Object.fromEntries(Object.entries(c.slots).filter(([, v]) => v.variants.length).map(([k, v]) => [k, v.variants.map((a) => a.name)]))`);
const LIMBS = ['armUpper', 'armLower', 'hand', 'legUpper', 'legLower', 'foot'].flatMap((n) => [n + 'L', n + 'R']);
/** ステージの絵を控える・2 つの違い（はっきり違う画素の数）。 */
const CV = `document.querySelector('#rig-stage .rg-canvas')`;
/** 絵の中の、ある色に近い画素の数。 */
const colorCount = ([r, g, b]) => ev(`(() => { const c = ${CV}, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && Math.abs(d[i] - ${r}) < 10 && Math.abs(d[i + 1] - ${g}) < 10 && Math.abs(d[i + 2] - ${b}) < 10) n++; return n; })()`);
/** 札の小さな絵に、絵が入っているか。 */
const drawn = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const c = e.querySelector('canvas, img'); if (!c) return 0; const k = document.createElement('canvas'); k.width = k.height = 40; const g = k.getContext('2d'); g.drawImage(c, 0, 0, 40, 40); return [...g.getImageData(0, 0, 40, 40).data].filter((v, i) => i % 4 === 3 && v > 40).length; })`);

/** 色の移り変わり（0.15 秒）が終わるまで待つ。明暗を替えた直後の、途中の色を測らない（くり返す飾りの動きは待たない）。 */
const settled = async () => { await frames(2); await waitFor(`!document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running')`, 4000, '色の移り変わりが終わる'); };
/** 見た目の決まり（重なり・はみ出し・切れた文・折れたボタン・小さい押し所・薄い字）に合わない所。root の中だけを見る。 */
const look = async (root) => { await settled(); return ev(`(() => {
  const el = document.querySelector(${JSON.stringify(root)}), R = el.getBoundingClientRect(), bad = new Set();
  const show = (e) => (typeof e.className === 'string' && e.className ? e.className.split(' ')[0] : e.tagName.toLowerCase()) + '「' + (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 14) + '」';
  const seen = [...el.querySelectorAll('*')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('.help-pop, .rg-sr, svg'));
  const own = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
  // その場でスクロールする一覧の中の物は、一覧の窓に見えている分だけで比べる
  const visible = (e) => { const b = e.getBoundingClientRect(), r = { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; for (let p = e.parentElement; p && p !== el; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if (o !== 'auto' && o !== 'scroll') continue; const a = p.getBoundingClientRect(); r.top = Math.max(r.top, a.top); r.bottom = Math.min(r.bottom, a.bottom); } return r; };
  for (const e of seen) {
    const r = e.getBoundingClientRect();
    if (r.width && (r.left < R.left - 1.5 || r.right > R.right + 1.5 || r.left < -1 || r.right > innerWidth + 1)) bad.add('はみ出し ' + show(e));
    if (own(e) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') bad.add('字が切れる ' + show(e));
    if (e.matches('button, .label-text') && own(e)) { const t = document.createRange(); t.selectNodeContents(e); const rows = new Set([...t.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round((x.top + x.bottom) / 2 / 8))); if (e.matches('button') && rows.size > 1) bad.add('ボタンの文が折れる ' + show(e)); }
    if (e.parentElement.matches('.ra-prow')) { const p = e.parentElement.getBoundingClientRect(); if (r.height && (r.top < p.top - .5 || r.bottom > p.bottom + .5)) bad.add('行からはみ出す ' + show(e)); }
    if (e.matches('button:not(.help), summary, [tabindex="0"], label.switch') && (r.width < 24 || r.height < 24)) bad.add('小さい ' + show(e) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
  }
  const parts = seen.filter((e) => (own(e) || e.matches('button, input:not([role="switch"]), canvas, img')) && !e.parentElement.closest('button'));
  const rs = parts.map(visible);
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    if (parts[i].contains(parts[j]) || parts[j].contains(parts[i])) continue; const a = rs[i], b = rs[j];
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) bad.add('重なり ' + show(parts[i]) + ' と ' + show(parts[j]));
  }
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth) bad.add('ページが横に送れる');
  const k = document.createElement('canvas'); k.width = k.height = 1; const g = k.getContext('2d', { willReadFrequently: true });
  const lum = (c) => { const [r, h, b] = [...c].slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * h + .0722 * b; };
  let low = 99, lowAt = '';
  for (const e of seen) {
    if (!own(e) || e.closest(':disabled, [aria-disabled="true"], .btn-primary, .seg')) continue; // 主ボタンと切り替えの色は style.css の物（どの画面も同じ）
    if (e.matches('.rig-num, .ra-g, .ra-mi.is-danger')) continue; // 段の番号・行の組の字・「消す」の色は前からの物（ダークで 3.7:1 など。報告に書く）
    const chain = []; for (let x = e; x; x = x.parentElement) chain.unshift(getComputedStyle(x).backgroundColor);
    g.clearRect(0, 0, 1, 1); for (const c of chain) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); } const back = lum(g.getImageData(0, 0, 1, 1).data);
    g.fillStyle = getComputedStyle(e).color; g.fillRect(0, 0, 1, 1); const ink = lum(g.getImageData(0, 0, 1, 1).data);
    const c = (Math.max(back, ink) + .05) / (Math.min(back, ink) + .05); if (c < low) { low = c; lowAt = show(e); }
  }
  if (low < 4.5) bad.add('字が薄い ' + lowAt + ' ' + low.toFixed(2));
  return { bad: [...bad], w: Math.round(R.width), h: Math.round(R.height), low: +low.toFixed(2), n: seen.length };
})()`); };

const ABOUT = '[data-r="about"]', RETAKE = `${ABOUT} [data-a="retake"]`, PICK = 'dialog.ra-pick', ASK = 'dialog.ra-ask';
const pickCards = () => ev(`[...document.querySelectorAll('${PICK} .ra-cards button')].filter((b) => b.checkVisibility()).map((b) => ({ id: b.dataset.v, name: b.querySelector('.ra-card-name').textContent.replace(/\\u00a0/g, ' '), marks: [...b.querySelectorAll('.ra-mark')].map((m) => m.textContent).join(), off: b.disabled, on: document.activeElement === b }))`);
const focused = () => ev(`document.activeElement?.textContent?.trim() ?? ''`);
/** 取り込みの記録の行（畳んであれば、その中も）。 */
const noteLines = () => ev(`[...document.querySelectorAll('[data-r="notes"] li, [data-r="notes"] > .ra-note')].map((e) => e.textContent.replace(/\\u00a0/g, ' '))`);

async function main() {
  await connect();
  let t0 = Date.now();
  psdTool('make', FIX);
  console.log(`試験用の PSD を書きました（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);

  await step('A', '最初の画面の「キャラを動かす」から、素体を選ばずに PSD → 合う素体に替わる → ほかの素体で取り込み直す → 元に戻す', async () => {
    await fresh(false);
    await choose(psdFile('斜めの子'), '.home-card[data-goal="rig"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!${S}.character && !window.__am.rig.isBusy()`, 90000, 'PSD からキャラクター');
    check('10 アニメが開き、素体が「斜めの SD」になる（選んだのは絵だけ）', (await tpl()) === 'quarter-sd' && (await text('.rig-name')) === '斜めの子', `${await tpl()}・${await text('.rig-name')}`);
    await saysToast('/素体は、絵の形から「斜めの SD」にしました/');
    await sleep(300); await shot('A-1-loaded');
    await openStep(1);
    check('① の知らせの先頭: 「素体は、絵の形から「斜めの SD」にしました」と、その右に「ほかの素体で取り込み直す…」', (await text(`${ABOUT} .ra-note`)) === '素体は、絵の形から「斜めの SD」にしました' && (await text(RETAKE)) === 'ほかの素体で取り込み直す…', await text(ABOUT));
    const title = await text('[data-r="notes"] summary');
    check('3 件からの知らせは「取り込みの記録（N 件）」に畳む', /^取り込みの記録（\d+ 件）$/.test(title) && !(await ev(`document.querySelector('[data-r="notes"] details').open`)) && Number(/\d+/.exec(title)[0]) === (await noteLines()).length, title);
    await shot('A-2-step1');
    await press('[data-r="notes"] summary');
    const box = await ev(`(() => { const e = document.querySelector('.ra-notelist'), r = e.getBoundingClientRect(); return { h: Math.round(r.height), full: e.scrollHeight, auto: getComputedStyle(e).overflowY }; })()`);
    check('開くと、高さ 160 まで・その場でスクロール', box.h <= 160 && box.auto === 'auto' && box.full >= box.h, JSON.stringify(box));
    await shot('A-3-notes');

    const first = await joints();
    await press(RETAKE);
    await waitFor(`!!document.querySelector('${PICK}[open]')`, 5000, '素体を選ぶ窓');
    await waitFor(`[...document.querySelectorAll('${PICK} .ra-card-slot')].slice(0, 3).every((e) => e.childElementCount > 0)`, 10000, '人形の小さな絵');
    const cards = await pickCards();
    check('窓: 点の高い順に 3 つ（名前・人形の絵・「いちばん合う」の印）・今の素体は押せない・初めのフォーカスは押せる札', cards.length === 3 && cards[0].id === 'quarter-sd' && cards[0].marks === 'いちばん合う,今の素体' && cards[0].off && !cards[1].off && cards[1].on && cards.slice(1).every((c) => c.marks === '') && (await drawn(`${PICK} .ra-card-slot`)).slice(0, 3).every((n) => n > 40), JSON.stringify(cards));
    await shot('A-4-pick');
    await press(`${PICK} details summary`);
    const all = await pickCards();
    check('窓: 「ほかの素体」に残り全部（合わせて 11）', all.length === 11 && new Set(all.map((c) => c.id)).size === 11 && all.filter((c) => /いちばん/.test(c.marks)).length === 1, all.map((c) => c.name).join());
    await waitFor(`[...document.querySelectorAll('${PICK} .ra-card-slot')].every((e) => e.childElementCount > 0)`, 15000, '残りの人形の絵');
    await shot('A-5-pick-all');
    await key('Escape');
    check('Esc で閉じて、何も変わらない・フォーカスはボタンへ戻る', !(await has(PICK)) && (await tpl()) === 'quarter-sd' && (await store('!s.canUndo')) && (await focused()) === 'ほかの素体で取り込み直す…', await focused());

    await press(RETAKE);
    await mark();
    await press(`${PICK} button[data-v="front-sd"]`);
    await changed();
    check('選んだ素体で、同じ絵を組み立て直す（確かめは出ない・1 手）', (await tpl()) === 'front-sd' && (await store('s.undoLabel')) === 'ほかの素体で取り込み直す' && (await joints()) !== first && /素体を「正面の SD」にして、取り込み直しました/.test(await toast()), await toast());
    check('選び直した後は、素体の知らせは出さず、もう一度選び直す道だけ残る', !(await has(ABOUT)) && (await has('[data-r="lock-way"] [data-a="retake"]')) && (await store('s.view.step')) === 1);
    await frames(6); await shot('A-6-retaken');
    await undo();
    check('Ctrl+Z で、元の素体のキャラクターに戻る・① の知らせも戻る', (await tpl()) === 'quarter-sd' && (await joints()) === first && (await text(`${ABOUT} .ra-note`)) === '素体は、絵の形から「斜めの SD」にしました');
  });

  await step('B', '名前の無い PSD を「斜めの SD」で開く → 手足 12・口 6 形・まばたき・（形から）', async () => {
    await fresh();
    check('初めは「絵に合わせて選ぶ」・選ばれている札の下に案内', (await ev(`document.querySelector('[aria-label="素体の選び方"] [data-v="auto"]').getAttribute('aria-checked')`)) === 'true' && (await text('.ra-card-note')) === '絵を開くと、合う素体に替わります');
    const under = await ev(`(() => { const n = document.querySelector('.ra-card-note').getBoundingClientRect(), b = document.querySelector('.ra-cards button[aria-checked="true"]').getBoundingClientRect(); return { gap: Math.round(n.top - b.bottom), left: n.left <= b.left + 1 }; })()`);
    check('案内は、選ばれている札の段のすぐ下', under.gap >= 0 && under.gap <= 12, JSON.stringify(under));
    await shot('B-1-auto');
    const why = await reasonShown('.ra-imports [data-a="parts"]');
    check('① の押せないボタン: 理由の吹き出しが読める', why.off && why.shown && why.tip === '「パーツ」で分けると使えます', JSON.stringify(why));
    await shot('B-1-reason');
    await press('.ra-cards button[data-t="quarter-sd"]');
    check('札を押すと「自分で選ぶ」に替わり、案内は消える', (await tpl()) === 'quarter-sd' && (await ev(`document.querySelector('[aria-label="素体の選び方"] [data-v="own"]').getAttribute('aria-checked')`)) === 'true' && !(await has('.ra-card-note')));
    await shot('B-2-own');
    await openPsd('斜めの子');
    const s = await slots(), missing = [...LIMBS, 'body', 'head', 'hairBack', 'hairFront', 'hairSideL', 'hairSideR', 'eyeL', 'eyeR', 'browL', 'browR', 'mouth'].filter((id2) => !s[id2]);
    check('手足 12・胴・頭・髪・目・まゆ・口が、全部スロットに入る', missing.length === 0, missing.join() || `${Object.keys(s).length} スロット`);
    check('口は 6 形（基本・a・I・U・E・O）', ['基本', 'a', 'I', 'U', 'E', 'O'].every((n) => s.mouth.includes(n)), s.mouth.join());
    check('いちばん合う素体を選んでいたので、素体の知らせは出ない', (await openStep(1), !(await has(ABOUT))));
    await openStep(2);
    const rows = await ev(`[...document.querySelectorAll('.ra-prow')].map((r) => ({ name: r.querySelector('.ra-name').textContent, by: r.querySelector('.ra-by')?.textContent ?? '' }))`);
    check('② で、形から骨に付けた自分のパーツに「（形から）」', rows.filter((r) => r.by === '（形から）').map((r) => r.name).join() === '挿入されたイメージ' && rows.length > 20, `${rows.length} 行・${rows.filter((r) => r.by).map((r) => r.name + r.by).join()}`);
    await ev(`document.querySelector('.ra-prow.is-guessed').scrollIntoView({ block: 'center' }); true`); await frames(3);
    await shot('B-3-parts');
    // まばたき: ③ で時刻を送って、虹彩の色が消える時刻が在る（ほかの自動の動きは切る。② は、関節を直すために止まった絵）
    await openStep(3);
    await ev(`${S}.setView({ playing: false, animId: 'idle', auto: { breath: 0, blink: 1, sway: 0 }, showBones: false, selectedSlot: null, selectedBone: null }); true`);
    const iris = [];
    for (let t = 0; t <= 8; t += 0.1) { await ev(`${D}.stage.renderAt(${t}); true`); iris.push([t, await colorCount([196, 60, 72])]); }
    const max = Math.max(...iris.map((x) => x[1])), closed = iris.filter((x) => x[1] <= max * 0.02);
    check('まばたき: 目を閉じる時刻が在る（虹彩の色が消える）・ふだんは開いている', max > 60 && closed.length > 0 && closed.length < iris.length / 3, `開いた時 ${max} 画素・閉じた ${closed.length} / ${iris.length} コマ（${closed.slice(0, 3).map((x) => x[0].toFixed(1)).join('・')} 秒）`);
    if (closed[0]) { await ev(`${D}.stage.renderAt(${closed[0][0]}); true`); await frames(3); await shot('B-4-blink'); }
  });

  await step('C', '絵だけ差し替える: 関節・スキン・いつもの顔・自分の動きが残る → 元に戻す', async () => {
    await fresh();
    await press('.ra-cards button[data-t="quarter-sd"]');
    await openPsd('斜めの子');
    // 用意: 関節を直す・スキンを足す・自分の動きを足す・口の絵を選び直す
    await ev(`(async () => { const s = ${S}; let c = s.character; c = { ...c, joints: { ...c.joints, handL: { x: c.joints.handL.x - 14, y: c.joints.handL.y + 9 } } }; s.commit(c, '関節を動かす');
      const v = c.slots.mouth.variants[1].id; s.commit({ ...s.character, face: { turnX: 0.3, lidL: 0.4 }, skins: [...s.character.skins, { id: 'skin-e2e', name: '試し', pick: { mouth: v } }], slots: { ...s.character.slots, mouth: { ...s.character.slots.mouth, active: 1 } } }, 'スキン');
      s.addMotion({ version: 1, id: 'user-e2e00001', name: '自分の動き', family: 'humanoid', views: ['quarter'], duration: 1, loop: true, tracks: [], builtin: false }, ''); return true; })()`);
    await frames(6); await shot('C-1-before');
    const was = { joints: await joints(), usual: await store('JSON.stringify(c.face)'), face: await store('c.slots.mouth.active'), skins: await store('JSON.stringify(c.skins)'), motions: await store('s.motions.map((m) => m.name).join()'), coat: await colorCount([60, 96, 168]), ids: await store('Object.values(c.slots).flatMap((v) => v.variants.map((a) => a.id)).join()') };
    await mark();
    await press('.rig-more');
    const menu = await ev(`[...document.querySelectorAll('.rig-menu button')].map((b) => b.textContent).join()`);
    check('… のメニュー: 「レイヤーで開く」の下に「絵だけ差し替える…」', /レイヤーで開く,絵だけ差し替える…,/.test(menu), menu);
    await shot('C-2-menu');
    await choose(psdFile('描き直し'), '=絵だけ差し替える…');
    await changed();
    const now = { joints: await joints(), usual: await store('JSON.stringify(c.face)'), face: await store('c.slots.mouth.active'), skins: await store('JSON.stringify(c.skins)'), motions: await store('s.motions.map((m) => m.name).join()'), coat: await colorCount([60, 96, 168]), ids: await store('Object.values(c.slots).flatMap((v) => v.variants.map((a) => a.id)).join()') };
    check('関節の値が、差し替えの前後で同じ（直した左手も）', now.joints === was.joints);
    check('スキン・いつもの顔・選んである口の絵・自分の動きも残る', now.skins === was.skins && now.usual === was.usual && now.usual === '{"turnX":0.3,"lidL":0.4}' && now.face === was.face && now.motions === was.motions && now.motions === '自分の動き', `${now.skins}・${now.usual}・${now.face}`);
    check('絵は替わっている（服の青が消える）', was.coat > 5000 && now.coat < was.coat * 0.05, `${was.coat} → ${now.coat} 画素`);
    check('1 手（絵を差し替える）・何枚を差し替え・足したかを知らせる', (await store('s.undoLabel')) === '絵を差し替える' && /^\d+ 枚を差し替え、1 枚を足しました/.test(await toast()) && (await store(`c.slots.mouth.variants.some((v) => v.name === '笑顔')`)), await toast());
    await frames(6); await shot('C-3-after');
    await openStep(1);
    const lines = await noteLines();
    check('ほかの知らせは、取り込みの記録に入る', lines.length >= 1 && /枚を差し替え/.test(lines[0]), lines.join(' / '));
    await undo();
    check('元に戻すと、前の絵・前の記録に戻る', (await store('s.undoLabel')) !== '絵を差し替える' && (await joints()) === was.joints && !/枚を差し替え/.test((await noteLines()).join()) && (await store('Object.values(c.slots).flatMap((v) => v.variants.map((a) => a.id)).join()')) === was.ids);
    // 1 枚も合わない PSD
    const label = await store('s.undoLabel');
    await press('.rig-more');
    await choose(psdFile('別の絵'), '=絵だけ差し替える…');
    await saysToast('/差し替えられる絵がありませんでした/', 30000);
    check('名前の合わない PSD: 何も変えずに、次にすることを言う', (await store('s.undoLabel')) === label && /同じレイヤーの名前の PSD を選んでください/.test(await toast()), await toast());
    await shot('C-4-none');
  });

  await step('D', '② のパーツの「左右に分ける」・押せない理由', async () => {
    await fresh();
    await openPsd('両目が一枚');
    const s = await slots();
    check('両目を描いた 1 枚が、左目だけに入っている（右目は空）', !!s.eyeL && !s.eyeR, JSON.stringify([s.eyeL, s.eyeR]));
    const half = await store('({ w: c.slots.eyeL.variants[0].image.width, x: c.slots.eyeL.variants[0].x })');
    await openStep(2);
    const why = await reasonShown('.ra-tools [data-op="split"]');
    check('② の押せないボタン: 理由の吹き出しが読める', why.off && why.shown && why.tip.length > 5, JSON.stringify(why));
    await shot('D-0-reason');
    await rowMenu('mouth');
    const no = await menuItem('左右に分ける');
    check('左右の対が無いパーツ（口）では押せず、理由が title に出る', no?.off === true && no.title === 'このパーツには、左右の対がありません', JSON.stringify(no));
    await shot('D-1-menu-off');
    await key('Escape');
    await rowMenu('eyeL');
    const yes = await menuItem('左右に分ける');
    check('両目 1 枚では押せる', yes?.off === false && yes.title === '', JSON.stringify(yes));
    await shot('D-2-menu-on');
    await mark();
    await press('.ra-menu .ra-mi:nth-child(4)');
    await changed();
    const p = await store('({ l: c.slots.eyeL.variants[0], r: c.slots.eyeR.variants[0] })').then((o) => ({ l: [o.l.x, o.l.image.width], r: [o.r.x, o.r.image.width] }));
    check('左目と右目に 1 枚ずつ・1 手（左右に分ける）', p.l[0] + p.l[1] <= p.r[0] && p.l[0] === half.x && p.r[0] + p.r[1] === half.x + half.w && (await store('s.undoLabel')) === '左右に分ける', JSON.stringify(p));
    const said = await text('#rig-panel .rig-sec[data-step="2"] [data-r="msg"]');
    check('何枚を分けたかが、② に出る', said === '1 枚を左右に分けました', said);
    await frames(6); await shot('D-3-split');
    await rowMenu('eyeL');
    const again = await menuItem('左右に分ける');
    check('分けた後は押せない（もう片方に絵がある）・理由が出る', again?.off === true && /もう絵が入っています/.test(again.title), again?.title);
    await key('Escape');
    await undo();
    check('元に戻すと 1 枚に戻る', !(await slots()).eyeR);
  });

  await step('E', 'キャラクターが居る時の PSD: 3 択の窓（落とす・開く）', async () => {
    await fresh();
    await openPsd('斜めの子');
    const base = await joints();
    await drop(psdFile('描き直し'));
    await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓');
    const btns = await ev(`[...document.querySelectorAll('${ASK} button')].map((b) => b.textContent).join()`);
    check('落とすと 3 択: やめる・新しく取り込む・絵だけ差し替える。初めのフォーカスは「絵だけ差し替える」', btns === 'やめる,新しく取り込む,絵だけ差し替える' && (await focused()) === '絵だけ差し替える', `${btns}・${await focused()}`);
    check('まだ何も直していないので、消える物の注意は出ない・何が残るかは言う', (await text(`${ASK} p`)) === '今のキャラクターを入れ替えますか' && /関節・スキン・動きは今のまま残ります/.test(await text(`${ASK} .ra-ask-note`)), await text(`${ASK} .dialog-body`));
    await shot('E-1-ask');
    const held = await holds(ASK);
    check('窓が開いている間は、もう 1 つ落としても・外側を押しても、窓のまま（後ろの「整える」に絵を開かない）', held.ok, held.ok ? '' : `${held.was} → ${held.now}`);
    await key('Escape');
    check('Esc でやめる・何も変わらない', !(await has(ASK)) && (await joints()) === base && (await store('!s.canUndo')));
    // 絵だけ差し替える（Enter = 初めのフォーカス）
    await drop(psdFile('描き直し'));
    await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓');
    await mark(); await key('Enter'); await changed();
    check('「絵だけ差し替える」: 関節は同じで、1 手', (await joints()) === base && (await store('s.undoLabel')) === '絵を差し替える');
    // 新しく取り込む（保存していない変更がある）
    await openStep(1); await mark();
    await choose(psdFile('斜めの子'), '.ra-imports [data-a="psd"]');
    await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓');
    check('直した後は、保存していない変更が消えることを言う', (await text(`${ASK} p`)) === '今のキャラクターを入れ替えますか。保存していない変更は消えます', await text(`${ASK} p`));
    await shot('E-2-ask-dirty');
    await press(`${ASK} [data-v="no"]`);
    check('「やめる」: 何も変わらない', (await store('s.undoLabel')) === '絵を差し替える');
    await choose(psdFile('斜めの子'), '.ra-imports [data-a="psd"]');
    await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓');
    await press('=新しく取り込む'); await changed();
    check('「新しく取り込む」: 組み立て直して、履歴は空', (await store('!s.canUndo && !s.canRedo')) && (await joints()) === base);
    // 触っていないサンプルは、今までどおり、確かめずに入れ替える
    await ev(`${S}.load(null); true`); await frames(3); await openStep(1);
    await press('=サンプルで試す'); await waitFor(`!!${S}.character`, 20000, 'サンプル');
    await mark(); await drop(psdFile('斜めの子')); await changed();
    check('触っていないサンプルに PSD を落とした時は、確かめずに取り込む', (await store('c.name')) === '斜めの子' && !(await has(ASK)));
  });

  await step('F', '自分で選んだ素体より合う物がある時・直した後の取り込み直し', async () => {
    await fresh();
    await press('.ra-cards button[data-t="front-sd"]');
    await openPsd('斜めの子');
    check('選んだ素体のまま取り込む', (await tpl()) === 'front-sd');
    await saysToast('/「斜めの SD」の方が合いそうです/');
    await openStep(1);
    check('選べない札には、理由が title に出る', await ev(`[...document.querySelectorAll('.ra-root [role="radiogroup"][aria-label="素体"] button')].every((b) => b.disabled && b.title === '素体を変えるには、キャラクターを閉じます')`));
    check('① に「「斜めの SD」の方が合いそうです」と、取り込み直すボタン', (await text(`${ABOUT} .ra-note`)) === '「斜めの SD」の方が合いそうです' && (await has(RETAKE)), await text(ABOUT));
    check('「閉じます」の案内の下に、取り込み直す道', (await text('#rig-panel [data-r="lock"]')) === '素体を変えるには、キャラクターを閉じます' && (await text('[data-r="lock-way"] .ra-note')) === '閉じずに替えるなら', `${await text('#rig-panel [data-r="lock"]')}・${await text('[data-r="lock-way"]')}`);
    await shot('F-1-hint');
    // 手で直してから
    await ev(`(() => { const s = ${S}, c = s.character; s.commit({ ...c, joints: { ...c.joints, handL: { x: 40, y: 50 } } }, '関節を動かす'); return true; })()`);
    await press(RETAKE);
    await waitFor(`!!document.querySelector('${PICK}[open]')`, 5000, '素体を選ぶ窓');
    const cards = await pickCards();
    check('窓: いちばん合う「斜めの SD」が先頭で、フォーカスもそこ', cards[0].id === 'quarter-sd' && cards[0].marks === 'いちばん合う' && cards[0].on, JSON.stringify(cards));
    const held = [await holds(PICK)];
    await key('Tab'); // 外側を押すとフォーカスが外れるので、キーで戻る
    await key('Enter');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 5000, '確かめ');
    check('直した所がある時は「直した所は消えます」と確かめる', /直した所は消えます/.test(await text('dialog.rig-confirm p')), await text('dialog.rig-confirm p'));
    await shot('F-2-confirm');
    held.push(await holds('dialog.rig-confirm'));
    check('素体を選ぶ窓・確かめの窓が開いている間に PSD を落としても、窓のまま（後ろで開かない）', held.every((h) => h.ok), held.filter((h) => !h.ok).map((h) => `${h.was} → ${h.now}`).join(' / '));
    await press('dialog.rig-confirm [data-v="no"]');
    check('やめると、そのまま', (await tpl()) === 'front-sd' && (await store('c.joints.handL.x')) === 40);
    await press(RETAKE); await key('Enter');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 5000, '確かめ');
    await mark(); await press('dialog.rig-confirm [data-v="yes"]'); await changed();
    check('進めると、「斜めの SD」で組み立て直す', (await tpl()) === 'quarter-sd' && (await store('c.joints.handL.x')) !== 40);
    await undo();
    check('元に戻すと、直した所も戻る', (await tpl()) === 'front-sd' && (await store('c.joints.handL.x')) === 40);
  });

  await step('G', '素体の PSD を 4,096 で書き出し、描いて、その大きさで読み直す', async () => {
    await fresh();
    await press('.ra-cards button[data-t="front-sd"]');
    check('大きさは「素体のまま・2,048・4,096」・初めは 2,048', (await ev(`[...document.querySelectorAll('[data-r="psd-size"] .seg button')].map((b) => b.textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join()`)) === '素体のまま,2,048*,4,096');
    await press('[data-r="psd-size"] button[data-v="4096"]');
    t0 = Date.now();
    await press('[data-a="template-psd"]');
    const d = await downloaded(120000);
    writeFileSync(join(FIX, '素体.psd'), d.buf);
    const p = JSON.parse(psdTool('draw', FIX, 'front-sd'));
    check('長い辺が 4,096 の PSD が保存される（名前つきの空のレイヤーとガイド）', /正面の SD.*\.psd$/.test(d.name) && Math.max(p.width, p.height) === 4096 && p.names.includes('ガイド') && p.names.includes('頭') && p.drawn >= 20, `${d.name}・${p.width}×${p.height}・${p.names.length} 層・${(d.buf.length / 1e6).toFixed(1)} MB・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    t0 = Date.now();
    await openPsd('描いた素体');
    const c = await store('({ w: c.width, h: c.height, t: c.templateId, loose: c.loose.length, n: Object.values(c.slots).filter((v) => v.variants.length).length })');
    const off = await store(`(() => { const t = s.template, k = c.width / t.width; return Math.max(...Object.keys(t.joints).map((b) => Math.hypot(c.joints[b].x - t.joints[b].x * k, c.joints[b].y - t.joints[b].y * k))) / k; })()`);
    check('描いた PSD が、その大きさのキャラクターになる・関節は素体どおりの所', c.w === p.width && c.h === p.height && c.t === 'front-sd' && c.loose === 0 && c.n === p.drawn && off < 1, `${JSON.stringify(c)}・関節のずれ ${off.toFixed(2)}（素体の画素）・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    await frames(6); await shot('G-drawn');
  });

  await step('H', '4,096 を超える PSD: 進みを枚数で出す・途中で中止できる', async () => {
    await fresh();
    const watch = () => ev(`(() => { window.__said = []; const b = document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-busy'); window.__mo?.disconnect(); const f = () => { const t = b.hidden ? '' : b.textContent.trim(); if (t && window.__said.at(-1) !== t) window.__said.push(t); }; window.__mo = new MutationObserver(f); window.__mo.observe(b, { attributes: true, childList: true, subtree: true, characterData: true }); return true; })()`);
    await watch();
    await choose(psdFile('大きい子'), '.ra-imports [data-a="psd"]');
    await waitFor(`window.__said.some((t) => /絵を読んでいます [2-9]\\d* \\/ \\d+/.test(t))`, 60000, '枚数の進み');
    const seen = await busySeen();
    check('進みと「中止」が、送らなくても見えている（札が 11 ある長い段でも）', seen.ok, JSON.stringify(seen));
    await shot('H-1-reading');
    await press('#rig-panel .rig-sec[data-step="1"] .rig-busy button');
    await saysToast('/中止しました/', 15000);
    check('読んでいる途中で「中止」が効く・何も入らない', !(await ev(`!!${S}.character`)) && !(await ev(`window.__am.rig.isBusy()`)));
    await watch(); t0 = Date.now();
    await mark(); await choose(psdFile('大きい子'), '.ra-imports [data-a="psd"]');
    await waitFor(`window.__said.length > 0`, 60000, '読み始める');
    await drop(psdFile('斜めの子')); await saysToast('/処理中です/');
    await changed(180000);
    check('読んでいる間にもう 1 つ落とすと「処理中です」と断り、先の物を最後まで読む', (await store('c.name')) === '大きい子' && !(await has(ASK)), await store('c.name'));
    const said = await ev(`window.__said`), read = said.filter((t) => /絵を読んでいます/.test(t));
    check('進みの文: 「絵を読んでいます N / 全部」→「合う素体を探しています」→「パーツを組んでいます」', read.length >= 3 && read.every((t) => /絵を読んでいます \d+ \/ \d+/.test(t)) && said.some((t) => /合う素体を探しています/.test(t)) && said.some((t) => /パーツを組んでいます/.test(t)), `${read.length} 回・${said.slice(0, 2).join(' | ')} … ${said.slice(-2).join(' | ')}・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    check('4,096 に縮めて入る・素体も合う', (await store('Math.max(c.width, c.height)')) === 4096 && (await tpl()) === 'quarter-sd', await store('`${c.width}×${c.height}`'));
    await openStep(1); await frames(4); await shot('H-2-loaded');
    // ③ を見ている時に落としても、進みが見える（③ は ① より長い）
    await openStep(3); await ev(`document.querySelector('.inspector-scroll').scrollTop = 0; true`);
    await drop(psdFile('大きい子')); await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓'); await press('=新しく取り込む');
    await waitFor(`[...document.querySelectorAll('#rig-panel .rig-busy-text')].some((e) => /絵を読んでいます [2-9]/.test(e.textContent) && e.checkVisibility())`, 60000, '枚数の進み');
    const seen3 = await busySeen();
    check('③ を見ている時に落としても、進みと「中止」が見えている', seen3.ok && seen3.step === '3', JSON.stringify(seen3));
    await shot('H-3-in-step3');
    await press('#rig-panel .rig-sec[data-step="3"] .rig-busy button'); await saysToast('/中止しました/', 15000); await idle();
    // 開けない PSD: 段のいちばん下の 1 行は見えない所なので、知らせでも言う
    const keep = await store('c.name'), wasRef = await mark();
    await drop(psdFile('壊れた絵')); await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓'); await press('=新しく取り込む');
    await saysToast('/この PSD は開けませんでした/', 15000);
    check('開けない PSD: 見える所で知らせる・今のキャラクターはそのまま', wasRef && (await store('c.name')) === keep && (await ev(`${S}.character === window.__was`)), await toast());
    await shot('H-4-broken');
  });

  await step('I', '取り込みの設定: 覚える・形から当てるを切る・重なりの順', async () => {
    await fresh();
    await press('[data-r="prefs"] summary');
    check('初めは「形から当てる」が入・重なりの順は「自動」', (await ev(`document.querySelector('input[data-g="guess"]').checked && document.querySelector('[data-r="order"] [data-v="auto"]').getAttribute('aria-checked') === 'true'`)));
    await shot('I-1-prefs');
    await press('[data-r="order"] button[data-v="psd"]');
    const sw = (sel) => ev(`document.querySelector('${sel}').checked`), track = (sel) => press(`label.switch:has(${sel}) .track`);
    const flips = [];
    for (const sel of ['input[data-p="splitLimbs"]', 'input[data-p="fillHidden"]']) { const was = await sw(sel); await track(sel); const now = await sw(sel); await track(sel); flips.push(was && !now && (await sw(sel))); }
    await track('input[data-g="guess"]');
    check('切り替えは、3 つともマウスで押して替わる（「?」が付いていても）', flips.every(Boolean) && !(await sw('input[data-g="guess"]')) && !(await ev(`document.activeElement.matches('.help')`)), flips.join());
    await press('[aria-label="素体の選び方"] [data-v="own"]');
    check('重なりの順も切り替わる', await ev(`document.querySelector('[data-r="order"] [data-v="psd"]').getAttribute('aria-checked') === 'true'`));
    await reload(); await toRig();
    const kept = await ev(`JSON.parse(localStorage.getItem('assetmaker.rig.prefs'))`);
    check('開き直しても残る', kept.guess === false && kept.order === 'psd' && kept.autoTemplate === false && (await ev(`!document.querySelector('input[data-g="guess"]').checked && document.querySelector('[data-r="order"] [data-v="psd"]').getAttribute('aria-checked') === 'true' && document.querySelector('[aria-label="素体の選び方"] [data-v="own"]').getAttribute('aria-checked') === 'true'`)), JSON.stringify(kept));
    await press('.ra-cards button[data-t="quarter-sd"]');
    await openPsd('斜めの子');
    const off = await slots();
    check('切ると、名前の無いレイヤーは未割り当てへ（今までどおり）', !off.legUpperL && !off.body && (await store('c.loose.length')) >= 6, `未割り当て ${await store('c.loose.length')}`);
    // 前の版の記録（新しい項目が無い）
    await ev(`localStorage.setItem('assetmaker.rig.prefs', '{"splitLimbs":false,"fillHidden":true,"joints":"fit"}'); true`);
    await reload(); await toRig();
    check('前の版の記録では、新しい項目だけ初めの値', (await ev(`document.querySelector('input[data-g="guess"]').checked && !document.querySelector('input[data-p="splitLimbs"]').checked && document.querySelector('[data-j="fit"]').getAttribute('aria-checked') === 'true' && document.querySelector('[data-r="order"] [data-v="auto"]').getAttribute('aria-checked') === 'true' && document.querySelector('[aria-label="素体の選び方"] [data-v="auto"]').getAttribute('aria-checked') === 'true'`)));
  });

  await step('J', '元の無いキャラクター（サンプル・.amchar）では、取り込み直すボタンを出さない', async () => {
    await fresh();
    await press('=サンプルで試す'); await waitFor(`!!${S}.character`, 20000, 'サンプル'); await openStep(1);
    check('サンプル: 「閉じます」の案内だけ', (await has('#rig-panel [data-r="lock"]')) && !(await has('[data-a="retake"]')) && !(await has(ABOUT)));
    await ev(`${S}.load(null); true`); await frames(3);
    await openPsd('斜めの子');
    await openStep(1);
    check('PSD から: ボタンが出る', await has('[data-a="retake"]'));
    await press('.rig-more'); await press('.rig-mi:first-child');
    const d = await downloaded();
    writeFileSync(join(FIX, '斜めの子.amchar'), d.buf);
    await mark(); await choose(join(FIX, '斜めの子.amchar'), '.ra-imports [data-a="amchar"]'); await changed();
    await openStep(1);
    check('保存した物（.amchar）を開くと、元が無いので出さない', (await tpl()) === 'quarter-sd' && !(await has('[data-a="retake"]')) && !(await has(ABOUT)), d.name);
    await shot('J-amchar');
    // .amchar を開いた後でも、絵だけの差し替えはできる
    const base = await joints();
    await mark(); await press('.rig-more'); await choose(psdFile('描き直し'), '=絵だけ差し替える…'); await changed();
    check('保存した物にも、描き直した絵を入れられる（関節は同じ）', (await joints()) === base && (await store('s.undoLabel')) === '絵を差し替える');
  });

  await step('K', '5 つの幅 × ライト／ダーク', async () => {
    const SIZES = [false, true].flatMap((dark) => [375, 768, 1024, 1440, 1920].map((w) => [w, dark]));
    const say = (l) => l.map((x) => x.bad).flat();
    const line = {};
    const add = (w, dark, part, r) => { const k = `${w}${dark ? ' ダーク' : ''}`; (line[k] ??= []).push({ part, ...r, bad: r.bad.map((b) => `${part}: ${b}`) }); };
    await fresh();
    for (const [w, dark] of SIZES) {
      await setSize(w, 900, dark); await frames(4);
      await ev(`document.querySelector('[data-r="prefs"]').open = true; true`); await frames(3);
      add(w, dark, '① 開く前', await look('#rig-panel .rig-sec[data-step="1"]'));
      await ev(`document.querySelector('[aria-label="素体の選び方"]').scrollIntoView({ block: 'start' }); true`); await frames(3);
      await shot(`K-${w}-${dark ? 'dark' : 'light'}-1-empty`);
      if (w === 375 || w === 1024) { await ev(`document.querySelector('[data-r="prefs"]').scrollIntoView({ block: 'start' }); true`); await frames(3); await shot(`K-${w}-${dark ? 'dark' : 'light'}-1-prefs`); }
      await ev(`document.querySelector('[data-r="prefs"]').open = false; true`);
    }
    await setSize(1280, 900); await openPsd('斜めの子'); await openStep(1);
    for (const [w, dark] of SIZES) {
      const tag = `K-${w}-${dark ? 'dark' : 'light'}`;
      await setSize(w, 900, dark); await openStep(1);
      await ev(`document.querySelector('[data-r="notes"] details').open = true; true`); await frames(4);
      add(w, dark, '① 開いた後', await look('#rig-panel .rig-sec[data-step="1"]'));
      await ev(`document.querySelector('${ABOUT}').scrollIntoView({ block: 'center' }); true`); await frames(3); await shot(`${tag}-2-loaded`);
      await press(RETAKE); await waitFor(`!!document.querySelector('${PICK}[open]')`, 5000, '素体を選ぶ窓');
      await ev(`document.querySelector('${PICK} details').open = true; true`);
      await waitFor(`[...document.querySelectorAll('${PICK} .ra-card-slot')].every((e) => e.childElementCount > 0)`, 15000, '人形の絵'); await frames(3);
      add(w, dark, '選ぶ窓', await look(PICK)); await shot(`${tag}-3-pick`);
      await key('Escape');
      await choose(psdFile('描き直し'), '.ra-imports [data-a="psd"]'); await waitFor(`!!document.querySelector('${ASK}[open]')`, 5000, '3 択の窓'); await frames(3);
      add(w, dark, '3 択の窓', await look(ASK)); await shot(`${tag}-4-ask`);
      await key('Escape');
      await openStep(2);
      await ev(`document.querySelector('.ra-prow.is-guessed').scrollIntoView({ block: 'center' }); true`); await frames(3);
      add(w, dark, '②', await look('#rig-panel .rig-sec[data-step="2"]'));
      if (!dark && w > 760) for (const [i, over] of (await toolTips()).entries()) if (over) line[`${w}`].at(-1).bad.push(`②: 道具 ${i + 1} の吹き出しで欄が横に送れる ${over}px`);
      if (!dark) await ev(`document.querySelector('.ra-prow.is-guessed').scrollIntoView({ block: 'center' }); true`);
      await press('.ra-prow.is-guessed [data-a="row-menu"]'); await frames(3);
      add(w, dark, '行のメニュー', await look('.ra-menu')); await shot(`${tag}-5-parts`);
      await key('Escape');
    }
    for (const [k, l] of Object.entries(line)) check(`${k}: 重なり・はみ出し・切れた字・折れたボタン・小さい押し所なし・字 4.5:1 以上`, say(l).length === 0, `欄 ${l[0].w}px・いちばん薄い字 ${Math.min(...l.map((x) => x.low))}${say(l).length ? ' ' + [...new Set(say(l))].join(' / ') : ''}`);
    await setSize(1280, 900);
  });

  await step('L', 'キーボードだけで: 素体の選び方・取り込み直し', async () => {
    await fresh();
    await openPsd('斜めの子'); await openStep(1);
    await ev(`document.querySelector('#rig-panel .rig-sec[data-step="1"] > summary').focus(); true`);
    const reach = async (label, max = 40) => { for (let i = 0; i < max; i++) { await key('Tab'); if ((await focused()) === label) return true; } return false; };
    check('Tab で「ほかの素体で取り込み直す…」に届く', await reach('ほかの素体で取り込み直す…'));
    await key('Enter');
    await waitFor(`!!document.querySelector('${PICK}[open]')`, 5000, '素体を選ぶ窓');
    await key('Tab');
    const second = await pickCards();
    check('窓の中を Tab で移れる（2 つ目の札）', second[2].on, JSON.stringify(second.map((c) => c.on)));
    const want = second[2].id;
    await mark(); await key('Enter'); await changed();
    check('Enter で、その素体で取り込み直す', (await tpl()) === want, want);
    await undo();
    check('Ctrl+Z で戻る', (await tpl()) === 'quarter-sd');
    await ev(`${S}.load(null); true`); await frames(3);
    await ev(`document.querySelector('#rig-panel .rig-sec[data-step="1"] > summary').focus(); true`);
    check('Tab で「自分で選ぶ」に届き、Space で替わる・札の下の案内も消える', (await reach('自分で選ぶ')) && (await has('.ra-card-note')) && (await key(' '), (await ev(`JSON.parse(localStorage.getItem('assetmaker.rig.prefs')).autoTemplate`)) === false && !(await has('.ra-card-note'))), await focused());
  });

  await step('N', '隠したレイヤーが残る PSD: ③ で動いて開く・隠した絵は ② に在る', async () => {
    await fresh(false);
    await choose(psdFile('下書き入り'), '.home-card[data-goal="rig"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!${S}.character && !window.__am.rig.isBusy()`, 90000, 'PSD からキャラクター');
    await frames(6);
    const at = await store(`({ step: s.view.step, playing: s.view.playing, anim: s.view.animId, loose: c.loose.map((a) => a.name).join() })`);
    check('③ で開き、動いている・隠した絵は未割り当てに残る', at.step === 3 && at.playing && at.anim === 'idle' && at.loose === '下書き,選択部分から', JSON.stringify(at));
    check('下の案内「動画に入れる」が出ている', await ev(`[...document.querySelectorAll('button')].some((b) => b.checkVisibility() && b.textContent.includes('動画に入れる'))`));
    await shot('N-1-open');
    await openStep(1);
    check('① の取り込みの記録に、どこに在るかが出る', (await noteLines()).includes('隠してあった絵 2 枚は、② の未割り当てに在ります'), (await noteLines()).join(' / '));
    await openStep(2);
    check('② の未割り当てに 2 行', (await ev(`document.querySelectorAll('.ra-lrow').length`)) === 2);
  });

  await step('O', 'レイヤーの画面で開けない大きな PSD を、最初の画面に落とす: 理由と〔アニメで開く〕', async () => {
    const DOOR = '#toast .toast-action', SAID = 'この PSD はレイヤーが大きすぎて、レイヤーの画面では開けません。通常の画像として読み込みます。アニメで開く', mid = { x: 640, y: 450 };
    const at = () => ev(`(() => { const a = document.getElementById('app').dataset; return { ws: a.ws, state: a.state, name: document.getElementById('file-name').textContent }; })()`);
    const dropBig = async () => { await fresh(false); await drop(psdFile('大きすぎる子'), mid); await waitFor(`!!document.querySelector('${DOOR}')?.checkVisibility()`, 60000, '〔アニメで開く〕の付いた知らせ'); };
    // 押す: 1 枚の絵としての読み込みをやめて、レイヤーのままアニメへ
    await dropBig();
    check('知らせ: 英語の理由を出さず、次にすることのボタンが付く', (await toast()) === SAID, await toast());
    for (const w of [375, 1440]) {
      await setSize(w, 900); await frames(4);
      const r = await ev(`(() => { const t = document.getElementById('toast').getBoundingClientRect(), b = document.querySelector('${DOOR}'), r = b.getBoundingClientRect(); return { left: t.left, right: innerWidth - t.right, bottom: innerHeight - t.bottom, one: r.height < 30, cut: b.scrollWidth > b.clientWidth + 1 }; })()`);
      check(`${w}px: 知らせが画面に収まり、ボタンは 1 行`, r.left >= 0 && r.right >= 0 && r.bottom >= 0 && r.one && !r.cut, JSON.stringify(r));
      await shot(`O-1-door-${w}`);
    }
    await setSize(1280, 900); await frames(3);
    await sleep(1500); // 1 枚の絵を読んでいる途中でも、画面は止まらない
    t0 = Date.now(); await press(DOOR);
    await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!${S}?.character && !window.__am.rig.isBusy()`, 120000, 'アニメに入る');
    check('押すと、同じファイルがレイヤーのままアニメに入る', (await store('c.name')) === '大きすぎる子' && (await tpl()) === 'quarter-sd', `${await store('c.name')}・${await tpl()}・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    await sleep(25000); // 読み込みが続いていれば、この間に 1 枚の絵が開く
    const after = await at();
    check('1 枚の絵は、後から開かない', after.ws === 'rig' && after.state === 'empty', JSON.stringify(after));
    await shot('O-2-rig');
    // 途中で別の絵を開く: 前の PSD のボタンは残らず、後から上書きもしない
    await dropBig(); await drop(psdFile('斜めの子'), mid); await sleep(100);
    check('別の PSD を開き始めたら、前の知らせのボタンは消える', !(await has(DOOR)));
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '別の PSD が開く'); await sleep(25000);
    const other = await at();
    check('後から開いた物のまま（遅い読み込みが上書きしない）', other.ws === 'layers' && other.name === '斜めの子.psd', JSON.stringify(other));
    // 押さない: 今までどおり 1 枚の絵
    await dropBig(); await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 120000, '1 枚の絵として開く');
    const flat = await at();
    check('押さなければ、今までどおり 1 枚の絵で「復元」に開く', flat.ws === 'restore' && flat.name === '大きすぎる子.psd', JSON.stringify(flat));
    check('開いた後の「縮小しました」の知らせにも、ボタンが残る', /縮小しました。アニメで開く$/.test(await toast()), await toast());
    await waitFor(`document.getElementById('toast').hidden`, 10000, '知らせが消える');
    // ほかの理由（壊れた PSD）: 1 枚の絵としても開けない時も、道は残る
    await fresh(false); writeFileSync(join(FIX, '途中で切れた.psd'), readFileSync(psdFile('斜めの子')).subarray(0, 3000));
    await drop(psdFile('途中で切れた'), mid); await waitFor(`!!document.querySelector('${DOOR}')?.checkVisibility() && document.getElementById('dz-loading').hidden`, 60000, '開けない知らせ');
    check('1 枚の絵としても開けない PSD: 日本語の理由と、アニメで開くボタン', !/[a-z]{4,}/.test((await toast()).replace('途中で切れた.psd', '')), await toast());
    await shot('O-3-broken');
  });

  await step('P', '紙を広げて描き直した PSD で、絵だけ差し替える: 前の絵に合わせて置く・知らせの 1 件目で言う', async () => {
    const spots = () => store(`JSON.stringify(Object.values(c.slots).flatMap((v) => v.variants.filter((a) => a.name !== '笑顔').map((a) => [a.id, a.x, a.y, a.image.width])))`), swap = async (name) => { await mark(); await press('.rig-more'); await choose(psdFile(name), '=絵だけ差し替える…'); await changed(); };
    const seen = async (name) => {
      for (const w of [375, 1440]) {
        await setSize(w, 900); await frames(4);
        const r = await ev(`(() => { const e = document.getElementById('toast'), t = e.getBoundingClientRect(); return { left: t.left, right: innerWidth - t.right, bottom: innerHeight - t.bottom, cut: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 }; })()`);
        check(`${w}px: 知らせが画面に収まり、切れない（${name}）`, !!(await toast()) && r.left >= 0 && r.right >= 0 && r.bottom >= 0 && !r.cut, JSON.stringify(r));
        await shot(`P-${name}-${w}`);
      }
      await setSize(1280, 900); await frames(4);
    };
    await fresh(); await press('.ra-cards button[data-t="quarter-sd"]'); await openPsd('斜めの子');
    const was = { spots: await spots(), joints: await joints(), coat: await colorCount([60, 96, 168]) };
    await swap('紙を広げた描き直し');
    check('絵は替わり、どの絵も前の所・前の大きさ（腕が外れない）・関節も同じ', (await spots()) === was.spots && (await joints()) === was.joints && (await colorCount([60, 96, 168])) < was.coat * 0.05);
    check('知らせの 1 件目で、合わせて置いた事を言う', /^紙の大きさが違うので、前の絵に合わせて置きました。\d+ 枚を差し替え/.test(await toast()), await toast());
    await seen('fit');
    await undo();
    check('元に戻すは 1 回', (await spots()) === was.spots && (await store('s.undoLabel')) !== '絵を差し替える' && (await colorCount([60, 96, 168])) > was.coat * 0.8);
    await swap('紙を広げた前髪');
    check('合わせられない時は、注意を 1 件目で言う', /^PSD の縦横の比が、今のキャラクターと違います。絵の位置がずれていたら/.test(await toast()), await toast());
    await seen('off');
  });

  await step('Q', '色ごとに分かれた PSD: 空のまま黙らず、訳と次にする事を言う', async () => {
    const SAY = '色ごとに分かれた PSD なので、骨には当てていません。頭・胴・腕などの部位ごとにレイヤーを分けてから、もう一度開いてください';
    const said = async () => { await openStep(1); return ev(`(() => { const e = document.querySelector('#rig-panel .rig-sec[data-step="1"]'); const p = [...e.querySelectorAll('.ra-note, .ra-notelist li')].find((x) => x.textContent.replace(/\\u00a0/g, ' ') === ${JSON.stringify(SAY)}); const d = p?.closest('details'); if (d) d.open = true; p?.scrollIntoView({ block: 'center' }); return p ? { seen: p.checkVisibility(), wide: p.scrollWidth > p.clientWidth } : null; })()`); };
    const lea = async (path) => { await openStep(1); await mark(); await choose(path, '.ra-imports [data-a="psd"]'); await changed(); };
    await fresh(); await lea(new URL('../tests/fixtures/layers/lea-layers.psd', import.meta.url).pathname.slice(1).replace(/\//g, '\\'));
    const told = await toast(); await shot('Q-toast'); const a = await said(); await sleep(200); await shot('Q-colors');
    check('開いた時に、下の知らせで言う', told === SAY, told);
    check('取り込みの知らせにも残る・骨には当てていない', !!a && a.seen && !a.wide && (await store('Object.keys(c.slots).length')) === 0 && (await store('c.loose.length')) === 25, JSON.stringify(a));
    // 「パーツ」で色ごとに分けた物（PSD ではない）を取り込んだ時は、「PSD なので」と言わない
    const layers = await ev(`(() => { window.__cut = ${S}.character; return window.__cut.loose.length; })()`);
    await ev(`(async () => { window.__am.shell.set('import'); const k = document.createElement('canvas'); k.width = k.height = 64; k.getContext('2d').fillRect(8, 8, 40, 40); const d = new DataTransfer(), i = document.getElementById('file-input'); d.items.add(new File([await new Promise((r) => k.toBlob(r))], 'え.png', { type: 'image/png' })); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded'`, 60000, '絵が開く'); await ev(`window.__am.shell.set('parts'), true`); await waitFor('!!window.__am.parts', 20000, 'パーツの画面');
    await ev(`window.__am.shell.set('rig'), true`); await openStep(1); await mark(); await ev(`(() => { document.getElementById('toast').hidden = true; const c = window.__cut, p = window.__am.parts; p.hasParts = () => true; p.getRigSource = async () => ({ name: '色で分けた物', width: c.width, height: c.height, scale: 1, skipped: 0, layers: c.loose.slice(1, 7).map((a, i) => ({ name: 'パーツ ' + (i + 1), path: [], x: a.x, y: a.y, hidden: false, kind: 'custom', image: a.image })) }); void window.__am.rig.debug.actions.importFromParts(); return true; })()`);
    await changed(); check('「パーツ」から取り込んだ物には、PSD の知らせを出さない', layers === 25 && (await store('c.loose.length')) === 6 && (await toast()) !== SAY && (await said()) === null, await toast());
    await fresh(); await openPsd('斜めの子'); check('部位に分かれた PSD では言わない', (await said()) === null && (await store('Object.keys(c.slots).length')) > 0);
  });

  await step('M', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => /:5181\b/.test(e) || !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 4).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}（${r.sec} 秒）`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-pro-intake 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
