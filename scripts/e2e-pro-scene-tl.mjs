// 11 動画のタイムライン（目印・拍・再生範囲・表情・衣装・口・複数選び）の通し確認。仕様 docs/assetmaker/pro-ui-spec.md §10。
//
//   node scripts/e2e-pro-scene-tl.mjs --url http://127.0.0.1:5199/ --out-dir tests/out/e2e/pro-scene-tl [--steps 1,2]
//
// 狙いの操作は、全部 本物のマウスとキー（CDP の Input.*）。__am は、結果を読むのと、用意（表情・衣装・口の形・音を作品に入れる・時刻を決める）にだけ使う。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-scene-tl'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
mkdirSync(opt.out, { recursive: true });
/** AI サーバには繋がない（誰もいない所へ向ける。本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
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
  for (let i = 0; i < 400 && !target; i++) { // 混んでいる時は、Edge の立ち上がりに 15 秒より掛かる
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
  // ダウンロード（a.click）を拾う
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open() {
  await setSize(1440, 900);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); 0`);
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
    await sleep(60);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}

// ---- 本物の入力 -----------------------------------------------------------------------------
const MOD = { alt: 1, ctrl: 2, shift: 8 };
const mods = (m = '') => m.split('+').filter(Boolean).reduce((n, k) => n | MOD[k], 0);
const KEYS = {
  ',': ['Comma', 188], '.': ['Period', 190], '<': ['Comma', 188, 'shift'], '>': ['Period', 190, 'shift'], ' ': ['Space', 32],
  Enter: ['Enter', 13], Escape: ['Escape', 27], Delete: ['Delete', 46], Tab: ['Tab', 9], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], ArrowUp: ['ArrowUp', 38], Home: ['Home', 36], End: ['End', 35],
};
/** キーを 1 回押す。key('m')・key('z', 'ctrl')・key('Tab', 'shift')。 */
async function key(k, mod = '') {
  const [code, vk, need] = KEYS[k] ?? [`Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0)];
  const modifiers = mods(mod) | mods(need);
  const t = k === 'Enter' ? '\r' : k.length === 1 && !(modifiers & 3) ? k : undefined;
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(70);
}
const type = (s) => send('Input.insertText', { text: s });
const mouse = (kind, x, y, mod = '') => send('Input.dispatchMouseEvent', { type: kind, x, y, modifiers: mods(mod), ...(kind === 'mouseMoved' && !held ? {} : { button: 'left', buttons: kind === 'mouseReleased' ? 0 : 1, clickCount: 1 }) });
let held = false;
async function down(x, y, mod = '') { await mouse('mouseMoved', x, y, mod); held = true; await mouse('mousePressed', x, y, mod); }
async function move(x, y, mod = '', n = 5) { for (let i = 1; i <= n; i++) { await mouse('mouseMoved', at.x + ((x - at.x) * i) / n, at.y + ((y - at.y) * i) / n, mod); await sleep(16); } at = { x, y }; await sleep(60); }
async function up(mod = '') { await mouse('mouseReleased', at.x, at.y, mod); held = false; await sleep(120); }
let at = { x: 0, y: 0 };
async function click(x, y, mod = '') { await down(x, y, mod); at = { x, y }; await up(mod); }
/** 引く。mid = 離す前に見る物。 */
async function drag(x0, y0, x1, y1, { mod = '', mid = null, n = 6 } = {}) { await down(x0, y0, mod); at = { x: x0, y: y0 }; await move(x1, y1, mod, n); const got = mid ? await mid() : undefined; await up(mod); return got; }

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
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); held = false; try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}
const S = 'window.__am.scene.debug';
const sx = (expr) => ev(`(async () => { const d = ${S}; const st = d.store; const p = st.project; const v = st.view; return (${expr}); })()`);
const box = (sel, i = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
/** 場所を測る。描き直しが済むのを待ってから（混んでいると、押した・戻した後の描き直しより先に測って、もう無い所を押してしまう）。 */
const must = async (sel, i = 0) => { await settle(); const b = await box(sel, i); if (!b) throw new Error(`要素が無い: ${sel} の ${i} 番目`); return b; };
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const shown = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`);
const downloaded = async (ms = 60000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };
const idle = () => waitFor(`!window.__am.scene.isBusy()`, 180000, '仕事が終わる');
/** 2 コマ待つ（描き直しが済む）。 */
const settle = () => ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
/** 中央の絵の指紋。 */
const pic = async () => { await settle(); return ev(`(() => { const c = document.querySelector('.sg-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] * 3 + d[i + 1] * 5 + d[i + 2]) | 0; return h; })()`); };
/** タイムラインの縮尺と、時刻 0 の画面の x・行の縦の真ん中。 */
const scale = async () => { await settle(); return ev(`(() => { const c = [...document.querySelectorAll('.st-k-cut')].at(-1); const p = ${S}.store.project; const sec = p.cuts.reduce((n, c) => n + Math.round(c.duration * p.fps), 0) / p.fps; return { z: (parseFloat(c.style.left) + parseFloat(c.style.width) + 1) / sec, x0: document.querySelector('.st-rtrack').getBoundingClientRect().left, sec }; })()`); };
const X = async (t) => { const s = await scale(); return s.x0 + t * s.z; };
const rowY = async (kind, i = 0) => (await must(`.st-row.st-${kind}`, i)).cy;
/** 目盛りの、時刻 t の所を押す（作品のその時刻へ移る）。 */
const goTo = async (t) => { const r = await must('.st-rtrack'); await click(await X(t) + 0.5, r.cy); };
const seek = async (f) => { await ev(`${S}.ctx.seek(${f}); true`); await settle(); };
const focusTl = () => ev(`document.querySelector('.st-scroll').focus({ preventScroll: true }); true`);
const undos = async (n) => { for (let i = 0; i < n; i++) await key('z', 'ctrl'); await settle(); };
const label = () => sx(`st.undoLabel`);
/** 小窓・メニューの中のボタンを、本物のマウスで押す。 */
async function press(scope, name) {
  const r = await ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => x.textContent.trim() === ${JSON.stringify(name)}); if (!b) return { err: '無い: ' + [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].map((x) => x.textContent.trim()).join(' / ') }; if (b.disabled) return { err: '押せない' }; b.scrollIntoView({ block: 'nearest' }); const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
  if (r.err) throw new Error(`「${name}」が${r.err}`);
  await click(r.x, r.y);
}
/** 小窓の中の数を、選んで打ち替えて Enter。 */
async function setNum(name, v) {
  const b = await ev(`(() => { const l = [...document.querySelectorAll('.st-pop label')].find((x) => x.textContent.includes(${JSON.stringify(name)})); const i = l?.querySelector('input') ?? document.querySelector('.st-pop input[aria-label="${name}"]'); if (!i) return null; const r = i.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!b) throw new Error(`数の欄が無い: ${name}`);
  await click(b.x, b.y); await key('a', 'ctrl'); await type(String(v)); await key('Enter');
}
/** 中央の絵を覚えておき、後の絵と比べる（はっきり違う画素の数）。 */
const keepPic = async (k) => { await settle(); await ev(`(() => { const c = document.querySelector('.sg-canvas'); (window.__pics ??= {})[${JSON.stringify(k)}] = c.getContext('2d').getImageData(0, 0, c.width, c.height); return true; })()`); };
const picDiff = async (k) => { await settle(); return ev(`(() => { const a = window.__pics[${JSON.stringify(k)}]; const c = document.querySelector('.sg-canvas'); const b = c.getContext('2d').getImageData(0, 0, c.width, c.height); if (a.width !== b.width || a.height !== b.height) return -1; let n = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) > 12) n++; return n; })()`); };
/** a が b に重なっているか。 */
const hides = async (a, b) => { const p = await must(a); const q = await must(b); return p.x < q.r - 1 && q.x < p.r - 1 && p.y < q.b - 1 && q.y < p.b - 1; };
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
const T = {}; // 作品の物の id と時刻（用意の時に決める）

// ---- 本体 ----------------------------------------------------------------------------------
try {
  await connect();
  await open();

  await step('1', '用意: サンプルを開く・新しい物が無い間は、行も目盛りも今までと同じ', async () => {
    await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Minus', key: '-', altKey: true, bubbles: true })); true`);
    await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 10000, '11 が開く');
    await sleep(300);
    const b = await ev(`(() => { const b = [...document.querySelectorAll('.sg-empty button')].find((x) => x.textContent.trim() === 'サンプルで試す'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(b.x, b.y);
    await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル');
    await sleep(700);
    const rows = await ev(`[...document.querySelectorAll('.st-rows .st-row')].map((r) => r.className.replace('st-row st-', '')).join()`);
    check('行は、カット・カメラ・置いた物・セリフ・効果音・BGM のまま', rows === 'cuts,camera,item,item,lines,sounds,music', rows);
    check('目印・拍・範囲・線は、何も出ていない', (await count('.st-flag, .st-skin, .st-k-face, .st-k-mouth, .st-beat, .st-range, .st-rband')) === 0 && !(await shown('.st-beatchip')) && !(await shown('.st-snap')));
    Object.assign(T, await sx(`(() => { const s = [0]; for (const c of p.cuts) s.push(s.at(-1) + Math.round(c.duration * p.fps)); return { c: p.cuts.map((c) => c.id), s: s.map((f) => f / p.fps), aki: p.cuts[1].items[0].id, haru: p.cuts[1].items[1].id, l1: p.cuts[1].lines[0].id, l2: p.cuts[1].lines[1].id, start1: p.cuts[1].lines[0].start, fps: p.fps }; })()`));
    await shot('1-sample');
  });

  await step('2', '目印: M で打つ・もう一度 M で名前・引くと吸着・Esc・Alt・< と >・Delete', async () => {
    await goTo(1);
    check('目盛りを押すと 1 秒へ移る', near(await sx(`v.frame / p.fps`), 1, 0.04), String(await sx(`v.frame`)));
    await key('m');
    check('M で旗が 1 本立ち、選ばれる・1 手', (await count('.st-flag.on')) === 1 && (await label()) === '目印を打つ' && (await text('.st-flag')) === '目印 1');
    await shot('2-mark');
    await key('m');
    check('もう一度 M で、名前の欄に字が打てる', await ev(`document.activeElement?.getAttribute('aria-label') === '目印の名前' && !!document.querySelector('.st-pop')`));
    await key('m'); // 小窓の中では、近道キーは字になる
    await key('a', 'ctrl'); await type('サビの頭'); await shot('2-name'); await key('Enter');
    check('打って Enter で名前が決まり、小窓が閉じる', (await count('.st-pop')) === 0 && (await text('.st-flag')) === 'サビの頭' && (await label()) === '目印の名前' && (await sx(`p.markers.length`)) === 1, String(await text('.st-flag')));
    // カットの端へ引く → 吸着
    const y = await rowY('marks'); let f = await must('.st-flag'); const cut = await X(T.s[1]);
    const mid = await drag(f.x + 4, y, cut + 4 + 5, y, { mid: async () => { await settle(); await shot('2-snap'); return ev(`(() => { const s = document.querySelector('.st-snap'); return { on: s.getClientRects().length > 0 && !s.hidden, x: s.getBoundingClientRect().left, t: ${S}.store.project.markers[0].t, pre: ${S}.store.previewing }; })()`); } });
    check('カットの端の近くまで引くと、ぴったり付いて、縦の線が出る', mid.on && Math.abs(mid.x - cut) < 1.5 && near(mid.t, T.s[1]) && mid.pre, JSON.stringify(mid));
    check('離すと 1 手・線は消える', near(await sx(`p.markers[0].t`), T.s[1]) && !(await shown('.st-snap')) && (await label()) === '目印を動かす');
    f = await must('.st-flag'); await drag(f.x + 4, y, f.x + 4 + 5, y, { mod: 'alt' });
    check('Alt を押している間は付かない', !near(await sx(`p.markers[0].t`), T.s[1], 1e-6) && Math.abs((await sx(`p.markers[0].t`)) - T.s[1]) < 0.2, String(await sx(`p.markers[0].t`)));
    await undos(1);
    f = await must('.st-flag'); await down(f.x + 4, y); at = { x: f.x + 4, y }; await move(f.x + 200, y); const far = await sx(`p.markers[0].t`); await key('Escape'); await up();
    check('引いている途中の Esc で、元の所へ戻る', far > T.s[1] + 0.5 && near(await sx(`p.markers[0].t`), T.s[1]) && !(await sx(`st.previewing`)) && (await label()) === '目印を動かす');
    // 頭出し
    await goTo(4); await key('m'); await goTo(5); await focusTl();
    const stops = []; for (const k of ['<', '<', '<', '<']) { await key(k); stops.push(Math.round((await sx(`v.frame / p.fps`)) * 10) / 10); }
    check('< で、前の目印かカットの頭へ', stops.join() === [4, T.s[1], 0, 0].join(), stops.join());
    const go = []; for (const k of ['>', '>', '>']) { await key(k); go.push(Math.round((await sx(`v.frame / p.fps`)) * 10) / 10); }
    check('> で、次の目印かカットの頭へ', go.join() === [T.s[1], 4, T.s[2]].map((x) => Math.round(x * 10) / 10).join(), go.join());
    await key(','); const back = await sx(`v.frame`); await key('.'); await key('.'); check(', と . で 1 コマずつ', (await sx(`v.frame`)) === back + 2);
    // 押した旗へ移る・もう一度押すと名前・Delete
    f = await must('.st-flag', 1); await click(f.x + 6, f.cy); check('旗を押すと選んで、その時刻へ移る', (await sx(`v.pick.kind + v.frame / p.fps`)) === 'marker4');
    f = await must('.st-flag', 1); await click(f.x + 6, f.cy); check('もう一度押すと、名前の小窓', (await count('.st-pop')) === 1); await key('Escape');
    check('Esc で小窓だけ閉じる（選びは残る）', (await count('.st-pop')) === 0 && (await count('.st-flag.on')) === 1);
    await key('Delete'); check('Delete で消える・Ctrl+Z の 1 回で戻る', (await count('.st-flag')) === 1 && (await label()) === '目印を消す' && (await undos(1), (await count('.st-flag')) === 2));
    // ほかの旗の上を通る（同じ時刻には置けない）
    const who = JSON.stringify(await sx(`p.markers[0].id`)); const tOf = async () => Math.round((await sx(`p.markers.find((m) => m.id === ${who}).t`)) * 100) / 100; const via = []; f = await must('.st-flag', 0); await down(f.x + 4, y); at = { x: f.x + 4, y };
    for (const t of [3.8, 3.97, 4, 4.03, 4.4, 4.02]) { await move((await X(t)) + 4, y); via.push(await tOf()); } await up();
    check('ほかの旗の上へ引いても、元の所へ飛んで戻らない（その間は置けた所で待ち、通り過ぎれば付いてくる）', near(via[0], 3.8, 0.04) && via.slice(1, 4).every((t) => t >= via[0] && t < 3.97) && near(via[4], 4.4, 0.04) && via[5] > 4.03 && via[5] < 4.4, via.join());
    check('置けない所で離すと、待っていた所に置かれる・1 手', (await tOf()) === via[5] && (await label()) === '目印を動かす'); await undos(1);
    f = await must('.st-flag', 0); await down(f.x + 4, y); at = { x: f.x + 4, y }; await move(f.x + 64, y); await key('m'); const during = await sx(`p.markers.length`); await move(f.x + 94, y); await up();
    check('旗を引いている途中の M では打たない（離した時に消えてしまう目印を作らない）・引いた方は 1 手', during === 2 && (await sx(`p.markers.length`)) === 2 && (await label()) === '目印を動かす', `${during} ${await label()}`); await undos(1);
    // 流しながら打つ（曲を聴きながら、サビや間に印を付ける）
    await goTo(9); await focusTl(); await key(' '); const hit = []; for (let i = 0; i < 3; i++) { await sleep(420); await key('m'); hit.push(await sx(`v.frame`)); }
    const on = await sx(`({ playing: v.playing, n: p.markers.length, t: p.markers.slice(2).map((m) => Math.round(m.t * p.fps)) })`); await key(' ');
    check('再生しながら M で、その時々に打てる（止まらない・小窓も開かない）', on.playing && on.n === 5 && on.t.every((f, i) => Math.abs(f - hit[i]) <= 5) && new Set(on.t).size === 3 && (await count('.st-pop')) === 0, JSON.stringify({ ...on, hit }));
    await undos(3); check('3 回戻すと、目印は 2 本', (await count('.st-flag')) === 2);
  });

  await step('3', '吸着: セリフを引くと、目印に付く（拍に付くのは 4 で見る）', async () => {
    const y = await rowY('lines'); let l = await must('.st-k-line', 1); const was = await sx(`p.cuts[1].lines[0].start`);
    const m = await X(4);
    const mid = await drag(l.x + 20, y, m + 20 - 4, y, { mid: async () => ({ t: await sx(`p.cuts[1].lines[0].start`), on: await shown('.st-snap') }) });
    check('セリフの頭が、目印の時刻にぴったり付く・線が出る', near(mid.t, 4 - T.s[1]) && mid.on, JSON.stringify(mid));
    await undos(1); check('1 回で戻る', near(await sx(`p.cuts[1].lines[0].start`), was));
    await drag(l.x + 20, y, m + 20 - 4, y, { mod: 'alt' }); check('Alt を押している間は、目印の近くでも付かない', Math.abs((await sx(`p.cuts[1].lines[0].start`)) - (4 - T.s[1])) > 1e-3 && Math.abs((await sx(`p.cuts[1].lines[0].start`)) - (4 - T.s[1])) < 0.12, String(await sx(`p.cuts[1].lines[0].start`)));
    await undos(1);
    // 四角は、行の下の空いた所からも始められる（行の中の空きを探さなくてよい）
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await settle();
    const low = await must('.st-row.st-music'); const pane = await must('.st-scroll'); const room = Math.round(pane.b - low.b);
    await drag(await X(T.s[1] + 0.1), low.b + 7, await X(T.s[2] - 0.2), await rowY('lines'), { mod: 'shift' });
    check('行の下の空いた所を Shift＋引いても、四角で選べる', room > 24 && (await count('.st-k-line.on')) === 2 && (await count('.st-k-line')) === 4, JSON.stringify({ room, n: await count('.st-k-line.on') }));
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await settle();
  });

  await step('4', '拍: 「…」から出す・札・速さを打つ・叩いて決める・ここを 1 拍目に・目印が拍に付く・消す', async () => {
    let b = await must('.st-more'); await click(b.cx, b.cy); await settle(); await shot('4-menu');
    check('「…」に、目印・範囲・拍がある', await ev(`(() => { const t = document.querySelector('.ra-menu')?.textContent ?? ''; return ['目印を打つ', '再生範囲の始め', '再生範囲の終わり', '再生範囲を消す', '拍の線を出す', '全体を幅に合わせる'].every((x) => t.includes(x)); })()`));
    await press('.ra-menu', '拍の線を出す…');
    check('線と「拍 120」の札が出て、小窓が開く・1 手', (await text('.st-beatchip')) === '拍 120' && (await shown('.st-beatchip')) && (await count('.st-beat.bar')) > 1 && (await count('.st-beat')) > (await count('.st-beat.bar')) && (await count('.st-pop')) === 1 && (await label()) === '拍の線を出す');
    await shot('4-beat');
    check('小窓は、再生ボタンの帯を隠さない（曲を流しながら叩ける）・帯を押しても閉じない', !(await hides('.st-pop', '.sg-bar')) && await (async () => { const g = await must('.sg-bar .sg-time'); await click(g.cx, g.cy); return (await count('.st-pop')) === 1; })());
    const n120 = await count('.st-beat'); await setNum('速さ', 60);
    check('速さを打って Enter: 札と線の数が変わる・小窓は開いたまま', (await text('.st-beatchip')) === '拍 60' && (await count('.st-beat')) < n120 && (await count('.st-pop')) === 1);
    // 曲に合わせて叩く（400 ms おき = 150）
    const tap = await must('.st-tap'); await mouse('mouseMoved', tap.cx, tap.cy); at = { x: tap.cx, y: tap.cy }; const t0 = Date.now(); const steps0 = await sx(`st.undoLabel`);
    for (let i = 0; i < 9; i++) { await sleep(Math.max(0, t0 + i * 400 - Date.now())); held = true; await mouse('mousePressed', at.x, at.y); await mouse('mouseReleased', at.x, at.y); held = false; if (i === 1) check('4 回に足りない間は、あと何回かを出す', /あと 2 回/.test(await text('.st-pop'))); }
    await sleep(150); const bpm = await sx(`p.beat.bpm`);
    check('叩いた間の平均で速さが決まる（400 ms おき → 150 の前後）', bpm > 135 && bpm < 165, `${bpm}（前の手は ${steps0}）`);
    await shot('4-tapped');
    await undos(1); check('叩き続けた分は、1 回で戻る', (await sx(`p.beat.bpm`)) === 60);
    await seek(Math.round(1.7 * T.fps)); await press('.st-pop', 'ここを 1 拍目に');
    check('今の時刻が、小節の頭になる', near(await sx(`p.beat.offset`), 1.7, 0.02) && (await label()) === '1 拍目を決める');
    await setNum('1 小節の拍', 3); check('1 小節の拍', (await sx(`p.beat.beats`)) === 3);
    await key('Escape'); check('Esc で小窓が閉じる', (await count('.st-pop')) === 0);
    b = await must('.st-beatchip'); await click(b.cx, b.cy); check('札を押すと開く（開いている間は、札の吹き出しを出さない）', (await count('.st-pop')) === 1 && (await ev(`(() => { const e = document.querySelector('.st-beatchip'); return e.getAttribute('aria-expanded') === 'true' && getComputedStyle(e, '::after').display === 'none'; })()`))); b = await must('.st-beatchip'); await click(b.cx, b.cy); check('もう一度押すと閉じる', (await count('.st-pop')) === 0 && (await ev(`document.querySelector('.st-beatchip').getAttribute('aria-expanded')`)) === 'false');
    // 目印（4 秒）を 3.7 秒の拍へ
    const y = await rowY('marks'); const f = await must('.st-flag', 1); await drag(f.x + 4, y, (await X(3.7)) + 4 - 4, y);
    check('目印が拍に付く（コマに合わせた時刻）', near(await sx(`p.markers[1].t`), Math.round(3.7 * T.fps) / T.fps), String(await sx(`p.markers[1].t`)));
    await undos(1);
    const ly = await rowY('lines'); const l = await must('.st-k-line', 2); await drag(l.x + 20, ly, (await X(5.7)) + 20 + 4, ly);
    check('セリフも拍に付く', near((await sx(`p.cuts[1].lines[1].start`)) + T.s[1], 5.7, 1e-3), String((await sx(`p.cuts[1].lines[1].start`)) + T.s[1]));
    await undos(1);
    b = await must('.st-beatchip'); await click(b.cx, b.cy); await press('.st-pop', '拍を消す');
    check('消すと、線も札も無くなる・1 手で戻る', (await count('.st-beat')) === 0 && !(await shown('.st-beatchip')) && (await count('.st-pop')) === 0 && (await undos(1), await shown('.st-beatchip')));
  });

  await step('5', '再生範囲: 目盛りを Shift＋引く・その間を繰り返す・I と O・「カットを繰り返す」とは後から選んだ方・× で消す', async () => {
    const r = await must('.st-rtrack'); const undo0 = await label();
    await drag(await X(3), r.cy, await X(3.8), r.cy, { mod: 'shift' });
    const got = await sx(`({ range: v.range, loop: d.player.loop })`);
    check('引いた間が範囲になり、繰り返す先になる', got.range && Math.abs(got.range[0] - 90) <= 3 && Math.abs(got.range[1] - 114) <= 3 && got.loop?.from === got.range[0] && got.loop?.to === got.range[1], JSON.stringify(got));
    check('目盛りに帯・行の後ろにも薄く出る・元に戻す手には積まない', (await count('.st-range')) === 1 && (await count('.st-rband')) === 1 && (await label()) === undo0);
    await shot('5-range');
    await focusTl(); await key(' ');
    const seen = []; for (let i = 0; i < 26; i++) { await sleep(80); seen.push(await sx(`v.frame`)); }
    await key(' ');
    const wraps = seen.filter((f, i) => i > 0 && f < seen[i - 1]).length; const inside = seen.slice(3).every((f) => f >= got.range[0] && f < got.range[1]);
    check('Space で再生すると、範囲の間だけを何度も流れる', wraps >= 1 && inside, `${wraps} 回戻った・${Math.min(...seen.slice(3))}〜${Math.max(...seen.slice(3))}`);
    // 流したまま、範囲の中で止める（人の速さの押し方。押している間にコマが進む）
    await focusTl(); await key(' '); await sleep(500); const pb = await must('.sg-play'); await down(pb.cx, pb.cy); at = { x: pb.cx, y: pb.cy }; await sleep(140); await up(); await sleep(80);
    check('再生ボタンをゆっくり押しても止まる・範囲は残る', !(await sx(`v.playing`)) && (await count('.st-range')) === 1, JSON.stringify(await sx(`({ playing: v.playing, f: v.frame })`))); if (await sx(`v.playing`)) { await focusTl(); await key(' '); }
    // カットを繰り返す
    const lp = await must('.sg-bar .sg-opt'); await click(lp.cx, lp.cy); const a = await sx(`d.player.loop`);
    check('「カットを繰り返す」を押すと、そちらが効く（範囲は薄く残る）', a?.from === Math.round(T.s[1] * T.fps) && (await count('.st-range.idle')) === 1, JSON.stringify(a));
    const state = () => sx(`({ range: v.range, loop: d.player.loop })`); await down(await X(6), r.cy, 'shift'); at = { x: await X(6), y: r.cy }; await move(await X(6.6), r.cy, 'shift'); await key('Escape'); await up('shift'); await settle(); const esc = await state();
    check('目盛りを引いている途中の Esc では、範囲も、繰り返す先（このカット）も前のまま', esc.range?.join() === got.range.join() && esc.loop?.from === a.from && esc.loop?.to === a.to && (await count('.st-range.idle')) === 1, JSON.stringify(esc));
    await focusTl(); await seek(75); await key('i'); await seek(100); await key('o'); const b = await sx(`({ range: v.range, loop: d.player.loop })`);
    check('後から I と O で選ぶと、範囲が効く', b.range?.join() === '75,101' && b.loop?.from === 75 && b.loop?.to === 101 && (await count('.st-range.idle')) === 0 && (await ev(`document.querySelector('.sg-bar .sg-opt').getAttribute('aria-pressed')`)) === 'false', JSON.stringify(b));
    await click(lp.cx, lp.cy); await drag(await X(6), r.cy, await X(6.6), r.cy, { mod: 'shift' }); await settle(); const late = await state();
    check('カットを繰り返している時に目盛りを引いて離すと、範囲が効く', late.range && late.loop?.from === late.range[0] && late.loop?.to === late.range[1] && Math.abs(late.range[0] - 180) <= 3 && (await count('.st-range.idle')) === 0, JSON.stringify(late));
    const x = await must('.st-range-x'); await click(x.cx, x.cy); check('× で消え、繰り返しも無くなる', (await sx(`v.range`)) === null && (await sx(`d.player.loop`)) === null && (await count('.st-range')) === 0);
    await click((await X(1)) + 1, r.cy, 'shift'); check('目盛りを Shift＋押しただけなら、そこへ移るだけ', (await sx(`v.range`)) === null && near(await sx(`v.frame / p.fps`), 1, 0.05));
  });

  await step('6', '表情と衣装: 塊を引く・右の端で長さ・◆ を引く・もう一度でメニュー・中央の絵が付いてくる', async () => {
    // 用意: アキに表情 2 つ（1 秒から「びっくり」・3 秒から 1 秒「ねむい」）と、2 秒からの着替え
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, items: c.items.map((it) => (it.id !== ${JSON.stringify(T.aki)} ? it : { ...it, faces: [{ id: 'f1', name: 'びっくり', start: 1, duration: null, face: { browL: 1, browR: 1, lidL: -1, lidR: -1 }, fade: 0 }, { id: 'f2', name: 'ねむい', start: 3, duration: 1, face: { lidL: 0.8, lidR: 0.8 }, fade: 0.2 }], skinKeys: [{ t: 2, skinId: 'skin2' }] })) })) }, '用意'), 1)`);
    await settle(); await seek(Math.round((T.s[1] + 2.5) * T.fps));
    check('選んでいなくても、アキのすぐ下に表情と衣装の行', (await ev(`[...document.querySelectorAll('.st-rows .st-row')].map((r) => r.className.replace('st-row st-', '')).join()`)) === 'marks,cuts,camera,item,faces,skins,item,lines,sounds,music');
    await shot('6-rows');
    const fy = await rowY('faces'); let f = await must('.st-k-face', 1); const at3 = await X(T.s[1] + 3);
    check('塊の場所が時刻どおり', Math.abs(f.x - at3) < 1.5, `${f.x} / ${at3}`);
    await click(f.cx, fy); check('押すと選ばれ、右の欄は「キャラと絵」・アキの見出しも選ばれる', (await sx(`v.pick.kind + v.step`)) === 'face3' && (await ev(`document.querySelector('.st-labbtn[data-item="${T.aki}"]').getAttribute('aria-pressed')`)) === 'true' && (await count('.st-k-face.on')) === 1);
    const s = await scale(); const p0 = await pic();
    f = await must('.st-k-face', 1); const mid = await drag(f.cx, fy, f.cx + s.z * 1, fy, { mid: async () => ({ pic: await pic(), t: await sx(`p.cuts[1].items[0].faces[1].start`) }) });
    check('引いている間に、中央の絵も変わる', mid.pic !== p0 && mid.t > 3.8, JSON.stringify(mid));
    check('離すと 1 手・時刻が動き、長さはそのまま', Math.abs((await sx(`p.cuts[1].items[0].faces[1].start`)) - 4) < 0.08 && near(await sx(`p.cuts[1].items[0].faces[1].duration`), 1) && (await label()) === '表情の時刻', String(await sx(`p.cuts[1].items[0].faces[1].start`)));
    await undos(1); f = await must('.st-k-face', 1); await drag(f.r - 3, fy, f.r - 3 + s.z * 0.8, fy);
    check('右の端を引くと、長さが変わる', Math.abs((await sx(`p.cuts[1].items[0].faces[1].duration`)) - 1.8) < 0.08 && near(await sx(`p.cuts[1].items[0].faces[1].start`), 3) && (await label()) === '表情の長さ', String(await sx(`p.cuts[1].items[0].faces[1].duration`)));
    await undos(1);
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await settle(); await ev(`document.querySelectorAll('.st-k-face')[1].focus({ preventScroll: true }); true`); await key('Enter');
    check('キーだけでも、表情を選べる（その表情の頭へ移る）', (await sx(`v.pick.kind + (v.pick.id ?? '')`)) === 'facef2' && near(await sx(`v.frame / p.fps`), T.s[1] + 3, 0.02), await sx(`JSON.stringify(v.pick)`));
    // 衣装
    const dy = await rowY('skins'); let k = await must('.st-skin'); check('◆ の中心が、着替えの時刻にある', Math.abs(k.x + 8 - (await X(T.s[1] + 2))) < 1.5, `${k.x + 8} / ${await X(T.s[1] + 2)}`);
    await click(k.x + 8, dy); check('◆ を押すと選ばれる・段は 3', (await sx(`v.pick.kind + v.pick.t + v.step`)) === 'skin23');
    await seek(Math.round((T.s[1] + 2.5) * T.fps)); const worn = await pic();
    k = await must('.st-skin'); const mv = await drag(k.x + 8, dy, k.x + 8 + s.z * 1, dy, { mid: async () => { await shot('6-skin-drag'); return sx(`p.cuts[1].items[0].skinKeys[0].t`); } });
    check('引くと着替えの時刻が動く・選んだまま・1 手', Math.abs(mv - 3) < 0.08 && (await sx(`v.pick.kind === 'skin' && v.pick.t === p.cuts[1].items[0].skinKeys[0].t`)) && (await label()) === '着替えの時刻', String(mv));
    await seek(Math.round((T.s[1] + 2.5) * T.fps)); check('着替える前の時刻では、絵が前の衣装になる', (await pic()) !== worn);
    k = await must('.st-skin'); await click(k.x + 8, dy); await seek(Math.round((T.s[1] + 2.5) * T.fps)); await focusTl(); await key('Enter'); await settle();
    check('選んで Enter で、着替えのメニュー', (await text('.ra-menu')) === '今の時刻へ動かす消す', String(await text('.ra-menu'))); await shot('6-skin-menu');
    await press('.ra-menu', '今の時刻へ動かす'); check('今の時刻へ動く', near(await sx(`p.cuts[1].items[0].skinKeys[0].t`), 2.5, 0.02));
    await focusTl(); await key('Delete'); check('Delete で着替えが消える・表情は残る', (await sx(`p.cuts[1].items[0].skinKeys === undefined && p.cuts[1].items[0].faces.length === 2`)) && (await label()) === '着替えを消す');
    await undos(3); check('3 回戻すと、着替えは 2 秒', (await sx(`p.cuts[1].items[0].skinKeys[0].t`)) === 2);
    // ◆ を引いて元に戻した後の Delete は、◆ に効く（キャラは消えない）
    k = await must('.st-skin'); await drag(k.x + 8, await rowY('skins'), k.x + 8 + s.z * 1, await rowY('skins')); await undos(1);
    check('◆ を引いて元に戻しても、その ◆ を選んだまま', (await sx(`v.pick.kind + (v.pick.t ?? '')`)) === 'skin2' && (await count('.st-skin.on')) === 1, await sx(`JSON.stringify(v.pick)`));
    await key('Delete'); check('続けて Delete を押すと、着替えだけが消える（キャラは残る）', (await sx(`p.cuts[1].items.length === 2 && p.cuts[1].items[0].skinKeys === undefined`)) && (await label()) === '着替えを消す', String(await label())); await undos(1);
    // ほかの表情と同じ始まりへは置けない: 元の所へ飛んで戻らない
    f = await must('.st-k-face', 1); const fy2 = await rowY('faces'); const past = []; await down(f.cx, fy2); at = { x: f.cx, y: fy2 };
    for (const t of [1.4, 1, 0.6]) { await move(f.cx + (t - 3) * s.z, fy2); past.push(Math.round((await sx(`p.cuts[1].items[0].faces.find((x) => x.id === 'f2').start`)) * 100) / 100); } await key('Escape'); await up(); await settle();
    check('ほかの表情の頭の上を通っても、元の所へ飛んで戻らない', near(past[0], 1.4, 0.05) && past[1] > 1.03 && past[1] <= past[0] && near(past[2], 0.6, 0.05) && near(await sx(`p.cuts[1].items[0].faces[1].start`), 3), past.join());
    // ◆ の所でカットを分けると、前のカットの終わりちょうどに ◆ が残る
    await seek(Math.round((T.s[1] + 2) * T.fps)); await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await focusTl(); await key('s'); k = await must('.st-skin', 0); await click(k.x + 8, await rowY('skins'));
    check('カットの終わりちょうどの ◆ を押すと、そのカットの最後のコマへ移る（頭へ飛ばない）', (await sx(`p.cuts.length`)) === 4 && (await sx(`v.pick.kind`)) === 'skin' && (await sx(`v.frame`)) === Math.round((T.s[1] + 2) * T.fps) - 1, JSON.stringify(await sx(`({ f: v.frame, pick: v.pick, n: p.cuts.length })`))); await undos(1);
    await waitFor(`document.getElementById('toast').hidden`, 8000, '分けた時の知らせが消える'); // 次の手順の絵に被らないように
    // セリフを触った後に、ハルの見出しを押す（表情と衣装の行が、すぐ下に増える）
    const ln = await must('.st-k-line', 1); await click(ln.cx, ln.cy); const hb = `.st-labbtn[data-item="${T.haru}"]`; const h0 = await must(hb); await click(h0.cx, h0.cy); await settle(); const h1 = await must(hb);
    check('見出しを押すと、すぐ下に表情と衣装の行が出る・押した見出しは同じ高さのまま', (await count('.st-row.st-faces')) === 2 && (await count('.st-row.st-skins')) === 2 && Math.abs(h1.y - h0.y) < 1, JSON.stringify({ was: h0.y, now: h1.y, top: await ev(`document.querySelector('.st-scroll').scrollTop`) }));
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await ev(`document.querySelector('.st-scroll').scrollTop = 0; true`); await settle();
  });

  await step('7', '口: 「口を直す」で広がる・境目・形・分ける・消す・1 手ずつ', async () => {
    // 用意: アキの声の口を、形のある物にする（声から作った口と同じ形）
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, lines: c.lines.map((l) => (l.id !== ${JSON.stringify(T.l1)} ? l : { ...l, mouth: [[0, 'n'], [0.3, 'a'], [0.6, 'i'], [0.9, 'u'], [1.2, 'n'], [1.6, 'o'], [2.2, 'n']].map(([t, shape]) => ({ t, tag: shape === 'n' ? 'closed' : 'open', shape })) })) })) }, '用意'), 1)`);
    await settle(); const y0 = await rowY('lines'); let l = await must('.st-k-line', 1); await click(l.cx, y0); await settle();
    check('セリフを押すと、すぐ下に口の行', (await ev(`document.querySelector('.st-mouth')?.previousElementSibling?.className.includes('st-lines')`)) === true && (await count('.st-k-mouth')) === 7);
    await shot('7-thin');
    await ev(`${S}.ctx.editMouth(${JSON.stringify(T.l1)}); true`); await settle(); // 右の欄の「口を直す」が呼ぶ口（ボタンは別の担当）
    const sc = await must('.st-scroll'); l = await must('.st-k-line', 1);
    check('「口を直す」で、そのセリフが幅いっぱいになる', l.x > sc.x + 80 && l.x < sc.x + 84 + 12 && l.r > sc.r - 24 && l.r <= sc.r + 1, `${Math.round(l.x)}〜${Math.round(l.r)}（枠 ${Math.round(sc.x + 84)}〜${Math.round(sc.r)}）`);
    check('口の塊に、形の名前が出る', (await ev(`[...document.querySelectorAll('.st-k-mouth')].map((x) => x.textContent).join()`)) === '閉じ,あ,い,う,閉じ,お,閉じ', await ev(`[...document.querySelectorAll('.st-k-mouth')].map((x) => x.textContent).join()`));
    check('続けてキーで直せる（今の時刻の口に、フォーカスがある）', await sx(`(() => { const l = p.cuts[1].lines[0]; const t = v.frame / p.fps - ${T.s[1] + T.start1}; let i = -1; l.mouth.forEach((k, n) => { if (k.t <= t + 1e-6) i = n; }); return document.activeElement.dataset.key === l.id + ':' + i && v.step === 4; })()`), await ev(`document.activeElement.className + ' ' + document.activeElement.textContent`));
    await shot('7-wide');
    const s = await scale(); const line0 = T.s[1] + T.start1; const y = await rowY('mouth'); const mouth = () => sx(`p.cuts[1].lines[0].mouth.map((k) => Math.round(k.t * 1000) / 1000 + k.shape).join(' ')`);
    // 境目: 「閉じ | あ」を 0.3 → 0.6 の手前へ。絵が付いてくる
    const e = await X(line0 + 0.3); const pics = []; await down(e, y); at = { x: e, y };
    for (const t of [0.4, 0.5]) { await move(await X(line0 + t), y); pics.push(await pic()); }
    const fr = await sx(`v.frame / p.fps`); await shot('7-edge'); await up();
    check('境目を引くと 1 コマに合う・中央の絵も境目へ付いてくる', (await mouth()).startsWith('0n 0.5a 0.6i') && near(fr, line0 + 0.5, 0.02) && pics[0] !== pics[1], `${await mouth()} / ${fr}`);
    check('1 手・手で直した印', (await label()) === '口の境目' && (await sx(`p.cuts[1].lines[0].mouthByHand`)) === true);
    // 形: 押して選ぶ → もう一度で形
    await click(await X(line0 + 0.75), y); check('押すと口が選ばれる・段は 4・その時刻へ移る', (await sx(`v.pick.kind + v.pick.i + v.step`)) === 'mouth24' && Math.abs((await sx(`v.frame / p.fps`)) - line0 - 0.75) < 0.05);
    await click(await X(line0 + 0.75), y); await settle(); await shot('7-menu');
    check('もう一度押すと、形のメニュー（今の形は選べない）', await ev(`(() => { const b = [...document.querySelectorAll('.ra-menu button')]; return b.map((x) => x.textContent).slice(0, 6).join() === 'あ,い（今の形）,う,え,お,閉じ' && b[1].disabled; })()`), await ev(`[...document.querySelectorAll('.ra-menu button')].map((x) => x.textContent).join()`));
    await press('.ra-menu', '閉じ'); check('選んだ形になる・1 手・選んだまま', (await mouth()) === '0n 0.5a 0.6n 0.9u 1.2n 1.6o 2.2n' && (await label()) === '口の形' && (await count('.st-k-mouth.on')) === 1, await mouth());
    // S で分ける（カットは分けない）
    await click(await X(line0 + 1.9), y); await key('s'); check('S で口が分かれる（カットは 3 つのまま）', /1\.6o 1\.\d+o 2\.2n/.test(await mouth()) && (await sx(`p.cuts.length`)) === 3 && (await label()) === '口を分ける', await mouth());
    await key('Enter'); await settle(); await press('.ra-menu', 'え'); check('分けた後ろに、別の形', /1\.6o 1\.\d+e 2\.2n/.test(await mouth()), await mouth());
    await focusTl(); await key('Delete'); check('Delete で前の形に吸わせる', (await mouth()) === '0n 0.5a 0.6n 0.9u 1.2n 1.6o 2.2n' && (await label()) === '口を消す', await mouth());
    await undos(5); check('5 手を 1 手ずつ戻すと、元の口（手で直した印も消える）', (await mouth()) === '0n 0.3a 0.6i 0.9u 1.2n 1.6o 2.2n' && !(await sx(`p.cuts[1].lines[0].mouthByHand`)), await mouth());
    // 最後の口を分けて元に戻した後の S と Delete は、口に効く（カットは分かれない・セリフは消えない）
    const n = () => sx(`[p.cuts.length, p.cuts[1].lines.length, p.cuts[1].lines[0]?.mouth.length].join()`); await click(await X(line0 + 2.5), y); await key('s'); const cutUp = await n(); await undos(1);
    check('口を分けて元に戻しても、その口を選んだまま', cutUp === '3,2,8' && (await sx(`v.pick.kind + (v.pick.i ?? '')`)) === 'mouth6' && (await count('.st-k-mouth.on')) === 1, `${cutUp} / ${await sx(`JSON.stringify(v.pick)`)}`);
    await key('s'); check('続けて S を押すと、また口が分かれる（カットは 3 つのまま）', (await n()) === '3,2,8' && (await label()) === '口を分ける', `${await n()} ${await label()}`); await undos(1);
    await key('Delete'); check('続けて Delete を押すと、その口だけが消える（セリフは残る）', (await n()) === '3,2,6' && (await label()) === '口を消す', `${await n()} ${await label()}`); await undos(1);
    // キーだけで: 口の塊へ Tab → Enter → 形
    await ev(`document.querySelectorAll('.st-k-mouth')[2].focus({ preventScroll: true }); true`); await key('Enter'); await key('Enter'); await settle();
    check('キーだけでも、選んで形のメニューまで行ける', (await count('.ra-menu')) === 1); await key('Escape');
    let b = await must('.st-more'); await click(b.cx, b.cy); await press('.ra-menu', '全体を幅に合わせる'); check('「全体を幅に合わせる」で戻る', (await scale()).z < s.z / 2);
  });

  await step('8', '複数選び: Shift＋押す・一緒に動く・四角・まとめて消す', async () => {
    // 用意: 出会いのカットに効果音を 3 つ
    await sx(`(st.commit({ ...p, sounds: [...p.sounds, { id: 'q1', name: '鐘', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 0.4 }], cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, sounds: [1, 2, 3.4].map((start, k) => ({ id: 'e' + k, soundId: 'q1', start, offset: 0, duration: null, volume: 1, fadeIn: 0, fadeOut: 0, loop: false })) })) }, '用意'), 1)`);
    // 口の行は、口やセリフの選びが外れると消えて、下の行が上がる。場所は、押すたびに測る
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await settle(); const y = await rowY('sounds'); const starts = () => sx(`p.cuts[1].sounds.map((x) => Math.round(x.start * 100) / 100).join()`); const s = await scale();
    let a = await must('.st-k-sound', 0); let b = await must('.st-k-sound', 1);
    await click(a.cx, y); await click(b.cx, y, 'shift'); check('Shift＋押すで 2 つ選ばれる', (await count('.st-k-sound.on')) === 2);
    a = await must('.st-k-sound', 0); await drag(a.cx, y, a.cx + s.z * 0.5, y); check('1 つを引くと、一緒に同じだけ動く・1 手', /^1\.[45]\d*,2\.[45]\d*,3\.4$/.test(await starts()) && near((await sx(`p.cuts[1].sounds[1].start - p.cuts[1].sounds[0].start`)), 1) && (await label()) === '2 個をまとめて動かす', await starts());
    await undos(1); b = await must('.st-k-sound', 1); await click(b.cx, y, 'shift'); check('もう一度 Shift＋押すと外れる', (await count('.st-k-sound.on')) === 1);
    await click(b.cx, y, 'shift'); a = await must('.st-k-sound', 0); await click(a.cx, y); check('集まりの 1 つを、引かずに押すと、それだけになる', (await count('.st-k-sound.on')) === 1 && (await ev(`document.querySelector('.st-k-sound').classList.contains('on')`)));
    // 四角: 空いた所から、効果音とセリフを囲む
    const ly = await must('.st-lines .st-track'); const sy = await must('.st-sounds .st-track'); const x0 = await X(T.s[1] + 0.2); const x1 = await X(T.s[1] + 2.6);
    const mid = await drag(x0, ly.y + 3, x1, sy.b - 3, { mod: 'shift', mid: async () => { await shot('8-rect'); return { box: await shown('.st-rect'), n: await count('.st-k-sound.on, .st-k-line.on') }; } });
    check('空いた所を Shift＋引くと四角が出て、掛かった物が選ばれる（引いている間も分かる）', mid.box && mid.n === 3 && (await count('.st-k-sound.on')) === 2 && (await count('.st-k-line.on')) === 1 && (await count('.st-rect')) === 0, JSON.stringify(mid));
    await key('Delete'); check('Delete でまとめて消える・1 手', (await starts()) === '3.4' && (await sx(`p.cuts[1].lines.length`)) === 1 && (await label()) === '3 個を消す', await starts());
    await undos(1); check('Ctrl+Z の 1 回で、全部戻る', (await starts()) === '1,2,3.4' && (await sx(`p.cuts[1].lines.length`)) === 2);
    // 上に付いている目盛りと目印の後ろへ隠れた行は、四角が掛かっても選ばない（画面を低くして、表情の行を目印の後ろへ送る）
    await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await setSize(1440, 560); await sleep(200); await settle();
    const pin = await must('.st-marks'); const fr = await must('.st-faces');
    const sweep = async (top) => {
      await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await ev(`document.querySelector('.st-scroll').scrollTop = ${top}; true`); await settle();
      const f = await must('.st-faces'); const l = await must('.st-row.st-lines'); await drag(await X(T.s[1] + 0.2), l.cy, await X(T.s[2] - 0.2), pin.cy, { mod: 'shift' });
      return { behind: f.b <= pin.b + 0.5 && f.b > pin.cy, faces: await count('.st-k-face.on'), lines: await count('.st-k-line.on') };
    };
    const see = await sweep(fr.y - pin.b - 2); const hid = await sweep(fr.y - pin.y);
    check('目印の後ろに隠れた表情の行は、四角が掛かっても選ばない（見えている時は選ぶ）', !see.behind && see.faces > 0 && see.lines === 2 && hid.behind && hid.faces === 0 && hid.lines === 2, JSON.stringify({ see, hid }));
    await setSize(1440, 900); await sleep(200); await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await ev(`document.querySelector('.st-scroll').scrollTop = 0; true`); await settle();
    // 目印も一緒に
    const m = await rowY('marks'); let f0 = await must('.st-flag', 0); let f1 = await must('.st-flag', 1); const d0 = await sx(`p.markers[1].t - p.markers[0].t`); await click(f0.x + 6, m); await click(f1.x + 6, m, 'shift');
    check('目印も 2 つ選べる', (await count('.st-flag.on')) === 2); f0 = await must('.st-flag', 0); await drag(f0.x + 6, m, f0.x + 6 - s.z * 0.7, m, { mod: 'alt' });
    check('目印が、間を保って動く', near(await sx(`p.markers[1].t - p.markers[0].t`), d0, 0.001) && (await sx(`p.markers[0].t`)) < T.s[1] - 0.5, String(await sx(`p.markers.map((x) => x.t).join()`)));
    await undos(1);
  });

  await step('9', '表情の途中でカットを分ける（S）・それぞれのカットの中だけに出る・後ろだけ直せる', async () => {
    // 用意: 呼吸とまばたきを止める（始まりを置いた物の id から決めているので、分けると位相が変わる。前からの作り）
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, items: c.items.map((it) => (it.kind === 'actor' ? { ...it, auto: { breath: 0, blink: 0, sway: 0 } } : it)) })) }, '用意'), 1)`);
    await seek(Math.round((T.s[1] + 3.2) * T.fps)); await keepPic('3.2'); await seek(Math.round((T.s[1] + 3.5) * T.fps)); await keepPic('3.5'); await sx(`(st.setView({ pick: { kind: 'none' } }), 1)`); await focusTl(); await key('s');
    const same = await picDiff('3.5'); check('カットが分かれる・同じ所の絵は、分けても同じ顔', (await sx(`p.cuts.length`)) === 4 && (await label()) === 'カットを分ける' && same === 0, `はっきり違う画素 ${same}`);
    await seek(Math.round((T.s[1] + 3.2) * T.fps)); const front = await picDiff('3.2'); check('前のカットの顔も同じ', front === 0, `はっきり違う画素 ${front}`);
    const joint = await X(T.s[1] + 3.5); const all = await ev(`[...document.querySelectorAll('.st-k-face')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, e.textContent]; })`); const nemui = all.filter((x) => x[2] === 'ねむい');
    check('「ねむい」が、つなぎ目で 2 つに分かれて並ぶ', nemui.length === 2 && Math.abs(nemui[0][1] - joint) < 2.5 && Math.abs(nemui[1][0] - joint) < 1.5, JSON.stringify({ joint, nemui }));
    await shot('9-split');
    const y = await rowY('faces'); const s = await scale(); const e = nemui[1][1]; await drag(e - 3, y, e - 3 + s.z * 0.6, y);
    const len = await sx(`(() => { const f = (c) => c.items[0].faces.find((x) => x.name === 'ねむい'); return { a: f(p.cuts[1]).duration, b: f(p.cuts[2]).start + f(p.cuts[2]).duration }; })()`);
    check('後ろのカットの分だけ長くなる', near(len.a, 1) && Math.abs(len.b - 1.1) < 0.08, JSON.stringify(len));
    await undos(2); await seek(Math.round((T.s[1] + 3.5) * T.fps)); const back = await picDiff('3.5'); check('2 回戻すと、カットは 3 つ・絵も元どおり', (await sx(`p.cuts.length`)) === 3 && back === 0, `はっきり違う画素 ${back}`);
    // 前のカットから続いている表情を、次の表情の頭へ引いて離しても、消えない
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, items: c.items.map((it) => (it.id !== ${JSON.stringify(T.aki)} ? it : { ...it, faces: [...it.faces, { id: 'f3', name: '次', start: 5, duration: 1, face: { browL: 1 }, fade: 0 }] })) })) }, '用意 2'), 1)`);
    await seek(Math.round((T.s[1] + 3.5) * T.fps)); await focusTl(); await key('s'); const from = await must('.st-k-face', 2); const to = await must('.st-k-face', 3); await drag(from.x + 12, await rowY('faces'), to.x + 12, await rowY('faces')); await settle();
    const rest = await sx(`p.cuts[2].items[0].faces.map((f) => Math.round(Math.max(0, f.start) * 100) / 100 + '〜' + Math.round((f.start + f.duration) * 100) / 100).join(' ')`); check('続きの表情を、次の表情の頭へ引いて離しても、消えない（長さもそのまま）', (await count('.st-k-face')) === 4 && await sx(`p.cuts[2].items[0].faces.every((f) => f.start + f.duration - Math.max(0, f.start) > 0.45)`), rest);
    while ((await label()) !== '用意 2') await undos(1); await undos(1);
    await undos(1);
  });

  await step('10', '保存して開き直す: 目印・拍・表情・衣装・手で直した口が、そのまま', async () => {
    // 名前を書きかけたまま Ctrl+S（「保存しました」と出るのに、保存した物は前の名前、にならない）
    const fl = await must('.st-flag', 0); await click(fl.x + 4, fl.cy); await click(fl.x + 4, fl.cy); await key('a', 'ctrl'); await type('書きかけ'); await ev(`window.__dl = null; true`); await key('s', 'ctrl'); await downloaded(120000); await idle();
    check('目印の名前を書きかけたまま Ctrl+S を押すと、その名前に決まってから保存される', (await sx(`p.markers[0].name`)) === '書きかけ' && !(await sx(`st.dirty`)) && (await count('.st-pop')) === 0, `${await sx(`p.markers[0].name`)} / 未保存 ${await sx(`st.dirty`)}`); await focusTl(); await undos(1);
    // 手で直した口も 1 つ入れておく
    await ev(`${S}.ctx.editMouth(${JSON.stringify(T.l1)}); true`); await settle(); const y = await rowY('mouth'); const e = await X(T.s[1] + T.start1 + 0.3); await drag(e, y, await X(T.s[1] + T.start1 + 0.4), y);
    const whole = () => sx(`JSON.stringify({ c: p.cuts, m: p.markers, b: p.beat }, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))`);
    const before = await whole(); check('手で直した印が付いている', /"mouthByHand":true/.test(before));
    await ev(`window.__dl = null; true`); await focusTl(); await key('s', 'ctrl'); const d = await downloaded(120000); await idle();
    check('Ctrl+S で .amscene が保存される', /\.amscene$/.test(d.name) && !(await sx(`st.dirty`)), `${d.name} ${d.buf.length} バイト`);
    await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(d.buf.toString('base64'))}), (c) => c.charCodeAt(0)); await ${S}.ctx.addFiles([new File([b], 'saved.amscene')]); return true; })()`);
    await idle(); await sleep(500); const after = await whole();
    check('開き直しても、中身が同じ', before === after, before === after ? '' : (() => { let i = 0; while (before[i] === after[i]) i++; return `${before.slice(Math.max(0, i - 80), i + 60)} → ${after.slice(Math.max(0, i - 80), i + 60)}`; })());
    check('開き直した画面にも、旗・札・表情・衣装が出る・範囲と選びは空', (await count('.st-flag')) === 2 && (await shown('.st-beatchip')) && (await count('.st-k-face')) === 2 && (await count('.st-skin')) === 1 && (await sx(`v.range`)) === null);
    let n = 0; while (await sx(`st.canUndo`)) { await sx(`(st.undo(), 1)`); n++; } check('開いた後の履歴は空', n === 0);
  });

  await step('11', '5 つの幅 × 明暗: 重ならない・はみ出さない・切れない・小窓が画面の中', async () => {
    const LOOK = `(() => {
      const vis = (e) => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length > 0; };
      const root = document.querySelector('.st-tl'); const box = root.getBoundingClientRect(); const pane = document.querySelector('.st-scroll').getBoundingClientRect(); const bad = [];
      const name = (e) => (e.className.baseVal ?? e.className) + '「' + (e.textContent || e.getAttribute('aria-label') || '').slice(0, 14) + '」';
      // 字は、字の矩形で測る（見えない吹き出しと、押せる所を広げる物は数えない）
      const ink = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
      const cross = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right - 0.6 && b.left < a.right - 0.6 && a.top < b.bottom - 0.6 && b.top < a.bottom - 0.6;
      // 見出し: 欄からはみ出さない（目盛りの左の札と「…」も）
      for (const e of document.querySelectorAll('.st-lab > *')) { if (!vis(e)) continue; const r = e.getBoundingClientRect(); const l = e.parentElement.getBoundingClientRect(); if (r.right > l.right + 0.6 || r.left < l.left - 9 || r.top < l.top - 0.6 || r.bottom > l.bottom + 0.6) bad.push('見出しの外 ' + name(e)); }
      for (const e of document.querySelectorAll('.st-beatchip, .st-lab, .st-labbtn, .st-hint')) { if (!vis(e) || !e.textContent.trim()) continue; const t = ink(e); const r = e.getBoundingClientRect(); if (t.right > r.right + 0.6 || t.left < r.left - 0.6) bad.push('切れた字 ' + name(e)); }
      for (const e of document.querySelectorAll('.st-hint')) if (vis(e) && e.getBoundingClientRect().right > pane.right + 0.6) bad.push('画面の外 ' + name(e));
      // 目盛りの左の 2 つ・目盛りの字と ×・旗どうしが重ならない
      const chip = document.querySelector('.st-beatchip'); const more = document.querySelector('.st-more'); const x = document.querySelector('.st-range-x'); const flags = [...document.querySelectorAll('.st-flag')];
      if (vis(chip) && cross(chip.getBoundingClientRect(), more.getBoundingClientRect())) bad.push('札と「…」が重なる');
      if (x) for (const t of document.querySelectorAll('.st-tick')) if (t.textContent && cross(ink(t), x.getBoundingClientRect())) bad.push('× と目盛りの字が重なる ' + t.textContent);
      flags.forEach((f, i) => { if (flags[i + 1] && cross(f.getBoundingClientRect(), flags[i + 1].getBoundingClientRect())) bad.push('旗が重なる ' + name(f)); });
      // 押せる所: 真ん中から、本当に押せる幅と高さを測る（24 × 24 以上）。目盛りの下に隠れた旗は数えない
      const reach = (e) => { const r = e.getBoundingClientRect(); const cx = r.left + Math.min(r.width / 2, 12); const cy = r.top + r.height / 2; const is = (a, b) => { const q = document.elementFromPoint(a, b); return !!q && (q === e || e.contains(q)); }; if (!is(cx, cy)) return null; let [l, R, t, b] = [cx, cx, cy, cy]; while (is(l - 1, cy)) l--; while (is(R + 1, cy)) R++; while (is(cx, t - 1)) t--; while (is(cx, b + 1)) b++; return { w: Math.round(R - l + 1), h: Math.round(b - t + 1) }; };
      const hits = {};
      for (const e of [chip, more, x, ...flags].filter((q) => q && vis(q))) { const r = e.getBoundingClientRect(); if (r.left < pane.left + 83 && !e.closest('.st-lab')) continue; if (r.right > pane.right) continue; const h = reach(e); hits[name(e)] = h && h.w + '×' + h.h; if (!h || h.w < 24 || h.h < 24) bad.push('押せる所が小さい ' + name(e) + ' ' + JSON.stringify(h)); }
      return { page: document.documentElement.scrollWidth <= innerWidth, bad, w: Math.round(box.width), hits };
    })()`;
    const inside = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return '無い'; const r = e.getBoundingClientRect(); const over = [...e.querySelectorAll('*')].filter((x) => { const q = x.getBoundingClientRect(); return q.width > 0 && (q.right > r.right + 0.6 || q.left < r.left - 0.6); }).map((x) => x.className + x.textContent.slice(0, 10)); const cut = [...e.querySelectorAll('button')].filter((x) => { if (!x.textContent.trim()) return false; const g = document.createRange(); g.selectNodeContents(x); const t = g.getBoundingClientRect(); const q = x.getBoundingClientRect(); return t.right > q.right + 0.6 || t.left < q.left - 0.6 || t.height > q.height + 0.6; }).map((x) => x.textContent); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && !over.length && !cut.length ? '' : JSON.stringify({ l: r.left, t: r.top, r: r.right, b: r.bottom, over, cut }); })()`);
    // 用意: 範囲も入れて、全部の物が出ている形にする
    for (const [w, h] of [[375, 800], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) for (const dark of [false, true]) {
      const tag = `${w}${dark ? '-dark' : ''}`; await setSize(w, h, dark); await sleep(350);
      await ev(`(() => { const st = ${S}.store; st.setView({ frame: ${Math.round((T.s[1] + 2.5) * T.fps)}, range: [70, 130], pick: { kind: 'face', itemId: ${JSON.stringify(T.aki)}, id: 'f2' }, step: 3 }); document.querySelector('.sg-root')?.scrollIntoView({ block: 'nearest' }); return true; })()`);
      await sleep(250); const o = await ev(LOOK); check(`@${tag} タイムライン`, o.page && o.bad.length === 0, JSON.stringify(o)); await shot(`11-${tag}-rows`);
      await ev(`${S}.ctx.editMouth(${JSON.stringify(T.l1)}); document.querySelector('.st-tl').scrollIntoView({ block: 'nearest' }); true`); await sleep(250);
      const m = await ev(`(() => { const s = document.querySelector('.st-scroll').getBoundingClientRect(); const r = document.querySelector('.st-mouth').getBoundingClientRect(); const l = [...document.querySelectorAll('.st-k-line')][1].getBoundingClientRect(); const top = Math.max(...[...document.querySelectorAll('.st-ruler, .st-marks')].map((e) => e.getBoundingClientRect().bottom)); return { row: r.top >= top - 0.6 && r.bottom <= s.bottom + 0.6, wide: l.width > (s.width - 84) * 0.93, texts: [...document.querySelectorAll('.st-k-mouth')].filter((e) => e.scrollWidth > e.clientWidth + 1).length }; })()`);
      const o2 = await ev(LOOK); check(`@${tag} 「口を直す」: 口の行が見えて、セリフが幅いっぱい`, m.row && m.wide && m.texts === 0 && o2.page && o2.bad.length === 0, JSON.stringify({ ...m, ...o2 })); await shot(`11-${tag}-mouth`);
      const c = await must('.st-beatchip'); await click(c.cx, c.cy); await sleep(120); check(`@${tag} 拍の小窓`, (await inside('.st-pop')) === '' && !(await hides('.st-pop', '.sg-bar')), `${await inside('.st-pop')}${(await hides('.st-pop', '.sg-bar')) ? ' 再生の帯に重なる' : ''}`); await shot(`11-${tag}-beat`); await key('Escape');
      await sx(`(st.setView({ pick: { kind: 'marker', id: p.markers[0].id } }), 1)`); await settle(); await focusTl(); await key('Enter'); await sleep(120); check(`@${tag} 目印の小窓`, (await inside('.st-pop')) === '', await inside('.st-pop')); await shot(`11-${tag}-name`); await key('Escape');
      const b = await must('.st-more'); await click(b.cx, b.cy); await sleep(120); check(`@${tag} 「…」のメニュー`, (await inside('.ra-menu')) === '', await inside('.ra-menu')); await press('.ra-menu', '全体を幅に合わせる');
    }
    await setSize(1440, 900, false); await sleep(200);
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
