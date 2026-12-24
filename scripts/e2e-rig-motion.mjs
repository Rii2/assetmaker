// ③ 動きと着せ替え・④ 書き出しの通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/p9-ui-spec.md §9「e2e-rig-motion.mjs」の 11 手順。
//
//   node scripts/e2e-rig-motion.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-rig-motion [--steps 1,2,3]
//
// キャラクターは window.__am.rig.debug.actions.loadSample() で入れる（横向きは debug.store.setTemplate('side-standard') の後）。
// 保存されるファイルは a[download] のクリックを横取りして中身を確かめる（GIF・APNG は ImageDecoder・ZIP は自前で開く）。
// ステージが絵を描かない間（renderAt が何もしない）は、canvas の画素を見る検査を「ステージ待ち」として数えずに出す。
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-rig-motion'), steps: null, aiUrl: null, aiOff: false };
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
const rigX = (expr) => ev(`(async () => { const d = window.__am.rig.debug; return (${expr}); })()`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
const skipped = [];
const waitingStage = (what) => { skipped.push(what); console.log(`    SKIP  ${what}  — ステージ待ち（canvas の画素。ステージが入ったら再実行）`); };
const clickText = (sel, t) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (!e) throw new Error('要素が無い: ${sel} / ${t}'); e.click(); return true; })()`);
const hasText = (sel, t) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].some((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)})`);
/** ③ の畳める欄を開く（auto 自動の動き・deform なめらかな変形・skin スキン・var バリエーション）。開け閉めは画面が覚える。 */
const openFold = (id) => ev(`document.querySelector('.rm-fold[data-fold="${id}"]').open = true; true`);
/** スタジオの間は、「顔の動き」のほかが「ほかの設定」に畳まれる。中を触る・測る前に開く。 */
const openOthers = () => ev(`(() => { const d = document.querySelector('.rm-others'); if (d) d.open = true; return true; })()`);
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
const active = (slot) => rigX(`d.store.character.slots[${JSON.stringify(slot)}]?.active`);
/** canvas の画素の指紋（t 秒に置いてから）。ステージが絵を描かないなら null。 */
const canvasHash = (t) => ev(`(() => { const s = window.__am.rig.debug.stage; s.renderAt(${t}); const c = s.canvas; if (!c || !c.width) return null; const x = c.getContext('2d'); if (!x) return null; const d = x.getImageData(0, 0, c.width, c.height).data; let h = 2166136261, n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) n++; h = Math.imul(h ^ d[i] ^ (d[i + 1] << 8) ^ (d[i + 2] << 16) ^ (d[i + 3] << 24), 16777619); } return n > 1000 ? h : null; })()`);
const stageReady = async () => (await canvasHash(0)) !== null;
/** 次に開くファイル選び（input[type=file].click()）へ、このファイルを渡す。 */
const nextFile = (name, buf, type = 'application/octet-stream') => ev(`window.__nextFile = { name: ${JSON.stringify(name)}, type: ${JSON.stringify(type)}, b64: ${JSON.stringify(Buffer.from(buf).toString('base64'))} }; true`);
const pageBytes = async (expr) => Buffer.from(await ev(`(async () => { const d = window.__am.rig.debug; const u = await (${expr}); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`), 'base64');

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
const decodeInPage = (buf, type) => ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(buf.toString('base64'))}), (c) => c.charCodeAt(0)); const dec = new ImageDecoder({ data: b, type: ${JSON.stringify(type)} }); await dec.tracks.ready; const t = dec.tracks.selectedTrack; const f = await dec.decode({ frameIndex: 0 }); const r = { frames: t.frameCount, w: f.image.displayWidth, h: f.image.displayHeight }; f.image.close(); dec.close(); return r; })()`);
/**
 * 書き出した動画を、同じ Edge の video で最後まで再生する。長さや ended だけでは絵の止まりに気づけないので、復号したコマの数（decoded）を見る。
 * hard = この PC は、この大きさの VP9 を画像の回路で復号できるか（できない PC では、色の決まりが無くても止まらない）。
 */
const playBack = (buf, type) => ev(`(async () => {
  const b = Uint8Array.from(atob(${JSON.stringify(buf.toString('base64'))}), (c) => c.charCodeAt(0));
  const v = document.createElement('video'); v.muted = true; v.style.cssText = 'position:fixed;left:0;top:0;width:160px;z-index:99999'; v.src = URL.createObjectURL(new Blob([b], { type: '${type}' })); document.body.append(v);
  const within = (name, ms) => new Promise((r) => { v.addEventListener(name, () => r(true), { once: true }); setTimeout(() => r(false), ms); });
  try {
    if (v.readyState < 2 && !(await within('loadeddata', 15000))) return { err: v.error?.message ?? '開けない' };
    const hard = typeof VideoDecoder !== 'undefined' && !!(await VideoDecoder.isConfigSupported({ codec: 'vp09.00.10.08', codedWidth: v.videoWidth, codedHeight: v.videoHeight, hardwareAcceleration: 'prefer-hardware' }).catch(() => null))?.supported;
    const end = within('ended', v.duration * 1000 + 15000); await v.play(); const ended = await end;
    const decoded = v.getVideoPlaybackQuality().totalVideoFrames;
    const back = within('seeked', 8000); v.currentTime = v.duration / 2; const sought = await back;
    return { ended, decoded, sought, hard, sec: v.duration, w: v.videoWidth, h: v.videoHeight };
  } finally { URL.revokeObjectURL(v.src); v.remove(); }
})()`);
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

async function main() {
  await connect();
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__nextFile = null; const ic = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file' && window.__nextFile) { const f = window.__nextFile; window.__nextFile = null; const bin = atob(f.b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([u], f.name, { type: f.type })); this.files = dt.files; setTimeout(() => this.dispatchEvent(new Event('change')), 0); return; } return ic.call(this); };` });
  await open();
  await intoRig();
  await sample('front-standard');
  await openStep(3);

  await step('1', 'サンプル（正面）→ ③: 札は、なし + その素体で使える動き。選ぶと animId が変わり canvas が動く', async () => {
    await sample('front-standard');
    await openStep(3);
    check('③ が開く・段の状態が出る', (await text('.rig-sec[data-step="3"] .rig-sec-status')) !== '', await text('.rig-sec[data-step="3"] .rig-sec-status'));
    const names = await ev(`[...document.querySelectorAll('.rm-anims button')].map((b) => b.textContent)`);
    check('動きの札は なし + 14 以上・待機が先・分け方の見出しがある', names.length >= 15 && names[0] === 'なし' && names[1] === '待機' && (await count('.rm-anims .rm-anim-h')) >= 4, `${names.length}: ${names.join(',')}`);
    await clickText('.rm-anims button', '歩き');
    const v = await view();
    check('「歩き」を押す → animId が walk・再生を始める', v.animId === 'walk' && v.playing === true, JSON.stringify(v.animId));
    check('押した札が選択（aria-checked）', await ev(`document.querySelector('.rm-anims button[aria-checked="true"]').textContent === '歩き'`));
    check('状態の文に「歩き」', /歩き/.test(await text('.rig-sec[data-step="3"] .rig-sec-status')), await text('.rig-sec[data-step="3"] .rig-sec-status'));
    if (await stageReady()) {
      const a = await canvasHash(0), b = await canvasHash(0.3);
      check('canvas: 0 秒と 0.3 秒で絵が違う', a !== b);
    } else waitingStage('canvas: 歩きの 0 秒と 0.3 秒で絵が違う');
    await clickText('.rm-anims button', 'なし');
    check('「なし」→ animId null', (await view()).animId === null);
    await shot('1-front-step3');
    await sample('side-standard');
    await openStep(3);
    const n2 = await count('.rm-anims button');
    check('横向きは札が 9 以上（なし + 8 以上）', n2 >= 9, String(n2));
    await sample('quad-standard');
    await openStep(3);
    const qn = await ev(`[...document.querySelectorAll('.rm-anims button')].map((b) => b.textContent)`);
    check('四足: 四足の動きだけが並ぶ・「お座り」を選べる', qn.includes('お座り') && qn.includes('ほえる') && !qn.includes('ガード'), qn.join(','));
    await clickText('.rm-anims button', 'お座り');
    check('「お座り」→ animId が quad-sit', (await view()).animId === 'quad-sit');
    await shot('1-quad-step3');
    await sample('beast-front');
    await openStep(3);
    await shot('1-beast-step3');
    await sample('front-standard');
    await openStep(3);
  });

  await step('2', '自動の動き: 「なし」+ 3 つとも切 → 2 つの時刻で canvas が同じ。入 → 違う', async () => {
    await openFold('auto');
    await clickText('.rm-anims button', 'なし');
    const inputs = await count('.rm-auto .switch input');
    check('スイッチは 3 つ・既定は全部 ON（強さ 1）', inputs === 3 && JSON.stringify((await view()).auto) === '{"breath":1,"blink":1,"sway":1}', JSON.stringify((await view()).auto));
    for (const l of ['呼吸', 'まばたき', '揺れ']) await clickText('.rm-auto .switch', l);
    check('3 つ切 → view.auto が全部 0', JSON.stringify((await view()).auto) === '{"breath":0,"blink":0,"sway":0}', JSON.stringify((await view()).auto));
    const ready = await stageReady();
    if (ready) check('切: 時刻 0 と 1.3 秒で canvas が同じ', (await canvasHash(0)) === (await canvasHash(1.3)));
    else waitingStage('切: 2 つの時刻で canvas が同じ');
    for (const l of ['呼吸', 'まばたき', '揺れ']) await clickText('.rm-auto .switch', l);
    check('3 つ入 → 全部 1 に戻る', JSON.stringify((await view()).auto) === '{"breath":1,"blink":1,"sway":1}');
    if (ready) check('入: 時刻 0 と 1.3 秒で canvas が違う', (await canvasHash(0)) !== (await canvasHash(1.3)));
    else waitingStage('入: 2 つの時刻で canvas が違う');
    await ev(`document.querySelector('.rm-details').open = true; true`);
    await ev(`(() => { const r = document.querySelectorAll('.rm-details input[type=range]')[0]; r.value = '50'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    check('「強さ」を 50% にすると呼吸が 0.5', (await view()).auto.breath === 0.5, String((await view()).auto.breath));
    await shot('2-auto-strength');
    await ev(`document.querySelector('.rm-details').open = false; window.__am.rig.debug.store.setView({ auto: { breath: 1, blink: 1, sway: 1 } }); true`);
  });

  await step('3', 'バリエーション: 目を「閉じ目」→ 変わる → 元に戻す →「なし」→ 名前を変える', async () => {
    await openFold('var');
    const rows = await ev(`[...document.querySelectorAll('.rm-vrow .rm-vname')].map((e) => e.textContent)`);
    check('行は多い順（2 つ以上ある物が先）・先頭は体か目か口か髪', rows.length >= 10 && ['胴体', '目（左）', '目（右）', '口', '前髪'].includes(rows[0]), rows.slice(0, 6).join(','));
    check('一覧は 6 行まで見せてスクロール（高さ <= 216）', await ev(`document.querySelector('.rm-vlist').getBoundingClientRect().height <= 217 && document.querySelector('.rm-vlist').scrollHeight > document.querySelector('.rm-vlist').clientHeight`));
    await clickText('.rm-vrow .rm-vname', '目（左）');
    await sleep(100);
    check('行を押すと下に開く（一度に 1 つ）', (await count('.rm-vpanel')) === 1);
    await clickText('.rm-vrow .rm-vname', '口');
    check('別の行を押すと前の行は閉じる', (await count('.rm-vpanel')) === 1 && (await ev(`document.querySelector('.rm-vrow[aria-expanded="true"] .rm-vname').textContent`)) === '口');
    await clickText('.rm-vrow .rm-vname', '目（左）');
    const h0 = await stageReady();
    const before = await canvasHash(0);
    await clickText('.rm-thumb .rm-thumb-name', '閉じ目');
    check('「閉じ目」を押す → eyeL.active が 1', (await active('eyeL')) === 1);
    await sleep(400); if (h0) check('目の辺りの画素が変わる', (await canvasHash(0)) !== before); else waitingStage('目の辺りの画素が変わる');
    await rigX(`d.store.undo()`);
    check('元に戻す → eyeL.active が 0', (await active('eyeL')) === 0);
    let same = false; for (let i = 0; i < 20 && !same; i++) { await sleep(250); same = (await canvasHash(0)) === before; } if (h0) check('画素も元に戻る', same); else waitingStage('画素が元に戻る');
    await clickText('.rm-thumb .rm-thumb-name', 'なし');
    check('「なし」→ eyeL.active が -1', (await active('eyeL')) === -1);
    await rigX(`d.store.undo()`);
    await ev(`document.querySelector('.rm-thumbwrap:nth-of-type(2) .rm-thumb-more').click(); true`);
    await sleep(100);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(150);
    await ev(`(() => { const i = document.querySelector('.rm-bar .rg-input'); i.value = 'にっこり'; return true; })()`);
    await press('Enter', 'Enter', 13, { text: '\r' });
    await sleep(200);
    const nm = await rigX(`d.store.character.slots.eyeL.variants.map((v) => v.name)`);
    check('名前を変える → 「にっこり」', nm.includes('にっこり') && !nm.includes('閉じ目'), nm.join(','));
    await shot('3-variants');
    await rigX(`d.store.undo()`);
  });

  await step('4', 'スキン: 「色違い」→ 胴の色が変わる・今の見た目を保存 → 3 つ・名前を変える・消す', async () => {
    check('スキンの札は 2 つ（基本・色違い）', (await count('.rm-chip')) === 2);
    const b0 = await active('body');
    const h = await stageReady();
    const px0 = await canvasHash(0);
    await clickText('.rm-chip-main', '色違い');
    check('「色違い」→ 胴の絵が変わる（body.active）', (await active('body')) !== b0, `${b0} → ${await active('body')}`);
    check('押した札が「今の見た目」', await ev(`document.querySelector('.rm-chip-main[aria-pressed="true"]').textContent === '色違い'`));
    if (h) check('胴の色が変わる（画素）', (await canvasHash(0)) !== px0); else waitingStage('胴の色が変わる（画素）');
    await rigX(`d.store.undo()`);
    check('元に戻す → 胴が戻る', (await active('body')) === b0);
    await click('.rm-add');
    await sleep(150);
    check('「＋ 今の見た目を保存」→ 3 つ・名前は「スキン 3」', (await count('.rm-chip')) === 3 && await hasText('.rm-chip-main', 'スキン 3'));
    check('見出しの数が 3・状態の文に「スキン 3」', (await text('.rm-count:not(.rm-own-count)')) === '3' && /スキン 3/.test(await text('.rig-sec[data-step="3"] .rig-sec-status')));
    await ev(`document.querySelectorAll('.rm-chip-more')[2].click(); true`);
    await sleep(100);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(150);
    await ev(`document.querySelector('.rm-bar .rg-input').value = '冬服'; true`);
    await press('Enter', 'Enter', 13, { text: '\r' });
    await sleep(200);
    check('名前を変える → 「冬服」', await hasText('.rm-chip-main', '冬服'));
    await ev(`document.querySelectorAll('.rm-chip-more')[2].click(); true`);
    await sleep(100);
    await clickText('.ra-menu .ra-mi', '消す');
    await sleep(200);
    check('消す → 2 つに戻る', (await count('.rm-chip')) === 2);
    // 今の見た目で上書き
    const moreOf = (i) => ev(`document.querySelectorAll('.rm-chip-more')[${i}].click(); true`);
    const origPick = await rigX(`d.store.character.skins[0].pick.eyeL`);
    await rigX(`(() => { const c = d.store.character; d.store.commit({ ...c, slots: { ...c.slots, eyeL: { ...c.slots.eyeL, active: 1 } } }, '目を替える'); return 0; })()`);
    await sleep(150);
    await moreOf(0); await sleep(100);
    check('見た目が変わると「今の見た目で上書き」が選べる', await ev(`![...document.querySelectorAll('.ra-menu .ra-mi')].find((b) => b.textContent === '今の見た目で上書き').disabled`));
    await clickText('.ra-menu .ra-mi', '今の見た目で上書き');
    await sleep(150);
    const newPick = await rigX(`d.store.character.skins[0].pick.eyeL`);
    check('上書き → 「基本」の pick が今の見た目（閉じ目）になる・名前と数は変わらない', newPick !== origPick && newPick === (await rigX(`d.store.character.slots.eyeL.variants[1].id`)) && (await count('.rm-chip')) === 2 && await hasText('.rm-chip-main', '基本'), `${origPick} → ${newPick}`);
    await moreOf(0); await sleep(150);
    check('上書きした直後は今の見た目と同じ → 「今の見た目で上書き」は選べない', await ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].find((b) => b.textContent === '今の見た目で上書き').disabled`));
    await press('Escape', 'Escape', 27); await sleep(150);
    await clickText('.rm-chip-main', '色違い');
    check('別のスキン（色違い）へ → 目が基本に戻る', (await active('eyeL')) === 0);
    await clickText('.rm-chip-main', '基本');
    check('「基本」に戻すと上書きした見た目（閉じ目）になる', (await active('eyeL')) === 1);
    await rigX(`d.store.undo()`);
    await rigX(`d.store.undo()`);
    await rigX(`d.store.undo()`);
    check('元に戻す → 上書きが取り消されて元の pick に戻る', (await rigX(`d.store.character.skins[0].pick.eyeL`)) === origPick, String(await rigX(`d.store.undoLabel`)));
    await rigX(`d.store.undo()`);
    await shot('4-skins');
  });

  await step('5', '絵を足す（PNG）・バリエーションを足す（PSD）→ 数が増える・1 行が出る', async () => {
    const png = await sharp({ create: { width: 80, height: 60, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    await clickText('.rm-vrow .rm-vname', '目（右）');
    const n0 = await rigX(`d.store.character.slots.eyeR.variants.length`);
    await nextFile('red.png', png, 'image/png');
    await clickText('.rm-vpanel .rm-add', '＋ 絵を足す');
    await waitFor(`window.__am.rig.debug.store.character.slots.eyeR.variants.length === ${n0 + 1}`, 10000, 'PNG のバリエーションが増える');
    check('「＋ 絵を足す」→ 目（右）のバリエーションが 1 増える', true, `${n0} → ${n0 + 1}`);
    const t0 = await rigX(`d.store.character.slots`);
    const total0 = Object.values(t0).reduce((n, s) => n + s.variants.length, 0);
    const psd = await pageBytes(`(async () => { const r = await d.request({ type: 'export', job: { kind: 'psd', animIds: [], skinIds: [], fps: 12, scale: 1, padding: 2, background: null, flipX: false, auto: { breath: 1, blink: 1, sway: 1 }, sheetLayout: 'per-anim', maxSheet: 4096 }, character: d.store.character, template: d.store.template, animations: [] }).promise; return r.files[0].data; })()`);
    check('PSD を書き出せる（試験用の入力）', psd.length > 1000 && psd.subarray(0, 4).toString() === '8BPS', `${psd.length} バイト`);
    await nextFile('髪型.psd', psd);
    await clickText('.rm-psd button.btn', 'バリエーションを足す（PSD）…');
    await waitFor(`document.querySelector('.rm-psd + .rm-note').textContent.length > 0`, 20000, 'PSD の 1 行');
    const total1 = await rigX(`Object.values(d.store.character.slots).reduce((n, s) => n + s.variants.length, 0)`);
    check('PSD から足す → 数が増える', total1 > total0, `${total0} → ${total1}`);
    check('終わったら 1 行が出る', (await text('.rm-psd + .rm-note')).length > 0, await text('.rm-psd + .rm-note'));
    check('1 手として元に戻せる', await rigX(`(d.store.undo(), Object.values(d.store.character.slots).reduce((n, s) => n + s.variants.length, 0))`) === total0);
    await shot('5-added');
  });

  await step('6', '④: 種類ごとに見積もりが出る → 書き出す → 中身を確かめる', async () => {
    await sample('front-standard');
    await clickText('.rm-anims button', '歩き');
    await openStep(4);
    const kinds = await ev(`[...document.querySelectorAll('.re-kinds button')].map((b) => b.textContent)`);
    check('種類は 12（Godot はシートの次・2 段目がゲーム用）', kinds.length === 12 && kinds[0] === 'スプライトシート' && kinds[1] === 'Godot' && kinds.slice(3, 6).join() === 'Web ゲーム,DragonBones,パーツ別シート' && kinds[8] === 'MP4' && kinds[11] === 'PSD', kinds.join(','));
    check('既定は今 再生している「歩き」だけ・12 コマ・100%', await ev(`[...document.querySelectorAll('.re-list-anim input')].filter((i) => i.checked).map((i) => i.dataset.id).join() === 'walk' && document.querySelector('.seg[aria-label="コマ数"] [aria-checked="true"]').textContent === '12' && document.querySelector('.seg[aria-label="大きさ"] [aria-checked="true"]').textContent === '100%'`));
    // GIF
    await pickKind('gif');
    let m = await measureNums();
    check('GIF: 見積もりが出る（コマ・1 コマの大きさ・1 ファイル）', m.frames > 0 && m.cellW > 0 && m.files === 1 && m.sheetW === null, m.t);
    let f = await exportNow();
    check('GIF: 保存される（.gif）', /\.gif$/.test(f.name) && f.buf.subarray(0, 3).toString() === 'GIF', f.name);
    let dec = await decodeInPage(f.buf, 'image/gif');
    check('GIF: コマ数が見積もりと同じ・コマの大きさは見積もり以下（見積もりは詰める前の枠）', dec.frames === m.frames && dec.w <= m.cellW && dec.h <= m.cellH && dec.w > m.cellW - 40, JSON.stringify(dec) + ' / ' + m.t);
    check('保存の知らせ（toast）', await ev(`document.body.innerText.includes('を保存しました')`));
    // APNG
    await pickKind('apng');
    m = await measureNums();
    f = await exportNow();
    dec = await decodeInPage(f.buf, 'image/png');
    check('APNG: コマ数が見積もりと同じ・コマの大きさは見積もり以下', /\.png$/.test(f.name) && dec.frames === m.frames && dec.w <= m.cellW && dec.h <= m.cellH && dec.w > m.cellW - 40, f.name + ' ' + JSON.stringify(dec) + ' / ' + m.t);
    // シート
    await pickKind('sheet');
    m = await measureNums();
    check('シート: 見積もりにシートの大きさ・2 ファイル', m.sheetW > 0 && m.files === 2, m.t);
    f = await exportNow();
    let z = unzip(f.buf);
    const png = z.find((e) => /\.png$/.test(e.name)), json = z.find((e) => /\.json$/.test(e.name));
    check('シート: ZIP に PNG と JSON が 1 つずつ', z.length === 2 && png && json, `${f.name}: ${z.map((e) => e.name).join(',')}`);
    const meta = await sharp(png.data).metadata();
    const j = JSON.parse(json.data.toString('utf8'));
    check('シート: PNG の大きさ = JSON の size（見積もり以下）', meta.width === j.meta.size.w && meta.height === j.meta.size.h && meta.width <= m.sheetW && meta.height <= m.sheetH, `${meta.width}×${meta.height} / ${JSON.stringify(j.meta.size)}`);
    check('シート: frames の数 = コマ数・frameTags がある', j.frames.length === m.frames && j.meta.frameTags.length >= 1, `${j.frames.length} / ${JSON.stringify(j.meta.frameTags)}`);
    // 連番
    await pickKind('frames');
    m = await measureNums();
    f = await exportNow();
    z = unzip(f.buf);
    check('連番: ZIP の中の PNG の数 = コマ数', z.filter((e) => /\.png$/.test(e.name)).length === m.frames, `${z.length} / ${m.frames}`);
    // キャラクター
    await pickKind('package');
    check('キャラクター: 説明が出る・設定欄は隠れる', (await text('.re-desc')).includes('続きから開ける') && await ev(`document.querySelector('.re-set').hidden`));
    f = await exportNow();
    check('キャラクター: .amchar で保存', /\.amchar$/.test(f.name), f.name);
    const re = await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(f.buf.toString('base64'))}), (c) => c.charCodeAt(0)); const r = await window.__am.rig.debug.request({ type: 'unpack', bytes: b }).promise; const c = r.character, o = window.__am.rig.debug.store.character; return { a: Object.keys(c.slots).length, b: Object.keys(o.slots).length, s: c.skins.length, t: o.skins.length }; })()`);
    check('キャラクター: 開き直せる（スロット・スキンの数が同じ）', re.a === re.b && re.s === re.t, JSON.stringify(re));
    // PSD
    await pickKind('psd');
    f = await exportNow();
    check('PSD: .psd で保存', /\.psd$/.test(f.name) && f.buf.subarray(0, 4).toString() === '8BPS', f.name);
    const lay = await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(f.buf.toString('base64'))}), (c) => c.charCodeAt(0)); const r = await window.__am.rig.debug.request({ type: 'psd', bytes: b, name: 'x.psd' }).promise; const o = window.__am.rig.debug.store.character; return { layers: r.source.layers.length, slots: Object.values(o.slots).reduce((n, s) => n + s.variants.length, 0) }; })()`);
    check('PSD: 読めて、レイヤーの数 = バリエーションの総数', lay.layers === lay.slots, JSON.stringify(lay));
    await shot('6-export-psd');
  });

  await step('7', 'スキン 2 × アニメーション 2 のシート → ZIP に 8 ファイル', async () => {
    await pickKind('sheet');
    await setAnims(['idle', 'walk']);
    await seg('スキン', 'all').catch(async () => { await click('.re-skinbox .seg button[data-v="all"]'); });
    await sleep(200);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    const m = await measureNums();
    check('見積もり: 8 ファイル', m.files === 8, m.t);
    const f = await exportNow();
    const z = unzip(f.buf);
    check('ZIP に 8 ファイル（PNG 4・JSON 4）', z.length === 8 && z.filter((e) => /\.png$/.test(e.name)).length === 4, `${f.name}: ${z.map((e) => e.name).join(' | ')}`);
    await shot('7-sheet-8');
  });

  await step('8', '中止: 大きく書き出す → 中止 →「中止しました」・ボタンが戻る・もう一度書き出せる', async () => {
    await pickKind('apng');
    await setAnims('all');
    await click('.re-skinbox .seg button[data-v="all"]');
    let used = '200%';
    for (const [s, label] of [['2', '200%'], ['1', '100%'], ['0.5', '50%'], ['0.25', '25%']]) {
      await seg('大きさ', s); await seg('コマ数', '30');
      await sleep(450);
      await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 20000, '見積もり');
      used = label;
      if (await ev(goReady)) break;
    }
    check(`書き出せる設定（${used}・30 コマ・全部・スキン全部）`, await ev(goReady), (await text('.re-measure')));
    await ev(`window.__dl = null; true`);
    await click('.re-dock .rs-go');
    await waitFor(`!!document.querySelector('.rig-sec[data-step="4"] .rig-busy:not([hidden]) button')`, 8000, '中止ボタンが出る');
    check('処理中: 書き出すが押せない', await ev(`document.querySelector('.re-dock .rs-go').disabled`));
    await ev(`document.querySelector('.rig-sec[data-step="4"] .rig-busy button').click(); true`);
    await waitFor(`document.body.innerText.includes('中止しました')`, 15000, '中止しましたの知らせ');
    check('toast「中止しました」', true);
    await waitFor(`!document.querySelector('.re-dock .rs-go').disabled && document.querySelector('.re-dock .rs-go').textContent === '書き出す'`, 15000, 'ボタンが戻る');
    check('ボタンが「書き出す」に戻る・ファイルは保存されない', (await ev(`window.__dl`)) === null);
    await seg('大きさ', '0.5'); await seg('コマ数', '8'); await setAnims(['idle']); await click('.re-skinbox .seg button[data-v="current"]');
    await sleep(900);
    const f = await exportNow();
    check('中止のあと、もう一度書き出せる', f.buf.length > 100, f.name);
  });

  await step('9', '大きすぎる設定で --warn の文・押せない。アニメーション 0 個で押せない', async () => {
    await pickKind('sheet');
    await setAnims('all');
    await seg('大きさ', '2'); await seg('コマ数', '30');
    await ev(`document.querySelector('.re-details, .rm-details:last-of-type') && 0; true`);
    await ev(`(() => { const d = [...document.querySelectorAll('.re-set details')][0]; d.open = true; return true; })()`);
    await click('.re-set .seg[aria-label="並べ方"] button[data-v="all-in-one"]');
    await waitFor(`/大きすぎます/.test(document.querySelector('.re-measure').textContent)`, 15000, '大きすぎますの文');
    check('「大きすぎます。大きさかコマ数を下げてください」を --warn で', (await text('.re-measure')) === '大きすぎます。大きさかコマ数を下げてください' && await ev(`document.querySelector('.re-measure').classList.contains('re-warn')`));
    check('書き出すが押せない', await ev(`document.querySelector('.re-dock .rs-go').disabled`));
    await shot('9-too-big');
    await seg('大きさ', '0.5'); await seg('コマ数', '8');
    await setAnims([]);
    await sleep(500);
    check('アニメーション 0 個: 押せない・理由の文', await ev(`document.querySelector('.re-dock .rs-go').disabled`) && (await text('.re-measure')) === 'アニメーションを 1 つ選びます', await text('.re-measure'));
    await setAnims(['idle']);
    await sleep(900);
    check('1 つ選ぶと押せる', await ev(goReady));
  });

  await step('10', '5 つの幅 × ライト／ダークで見切れなし（③・④ とも）。スクリーンショットを残す', async () => {
    await sample('front-standard');
    for (const dark of [false, true]) {
      for (const w of [1440, 1280, 1000, 760, 375]) {
        await setSize(w, 900, dark);
        await sleep(400);
        for (const st of [3, 4]) {
          await openStep(st);
          await sleep(500);
          const r = await ev(`(() => { const p = document.getElementById('rig-panel'); const s = p.closest('.inspector-scroll') || p; const doc = document.documentElement; const over = []; for (const e of p.querySelectorAll('.rm-root *')) { if (e.closest('.help-pop')) continue; const b = e.getBoundingClientRect(); if (b.width && b.right > s.getBoundingClientRect().right + 1) over.push(e.className || e.tagName); } return { sw: s.scrollWidth, cw: s.clientWidth, page: doc.scrollWidth <= doc.clientWidth, over: over.slice(0, 4) }; })()`);
          check(`${w}px ${dark ? 'ダーク' : 'ライト'} ③④${st}: 横スクロールなし・はみ出しなし`, r.sw <= r.cw && r.page && r.over.length === 0, JSON.stringify(r));
          if (st === 3 || w === 375 || w === 1440) await shot(`10-${dark ? 'dark' : 'light'}-${w}-step${st}`);
        }
      }
    }
    await setSize(1280, 800, false);
  });


  await step('12', '下端の「書き出す」の帯: 下端 = 欄の見えている下端（差 1px 以内）・帯の中に帯以外が見えない（1280×800 ダーク・1440×900 ライト）', async () => {
    await sample('front-standard');
    for (const [w, hgt, dark] of [[1280, 800, true], [1440, 900, false]]) {
      await setSize(w, hgt, dark);
      await sleep(400);
      await openStep(4);
      await sleep(500);
      for (const scrollTo of ['top', 'bottom']) {
        await ev(`(() => { const s = document.querySelector('.re-dock').closest('.inspector-scroll'); s.scrollTop = ${scrollTo === 'top' ? 0 : 'm9999'}; return true; })()`.replace('m9999', '99999'));
        await sleep(200);
        const r = await ev(`(() => {
          const dock = document.querySelector('.re-dock'), s = dock.closest('.inspector-scroll');
          const d = dock.getBoundingClientRect(), sr = s.getBoundingClientRect();
          const vis = Math.min(sr.bottom, innerHeight);
          const foreign = [];
          for (let k = 0; k < 40; k++) {
            const x = d.left + 2 + (d.width - 4) * (k % 8) / 7, y = d.top + 1 + (d.height - 2) * Math.floor(k / 8) / 4;
            const el = document.elementFromPoint(x, y);
            if (el && !dock.contains(el)) foreign.push((el.className || el.tagName) + '@' + Math.round(y));
          }
          const under = document.elementFromPoint(d.left + d.width / 2, Math.min(vis - 1, d.bottom + 2));
          return { dockBottom: d.bottom, visBottom: vis, diff: Math.abs(vis - d.bottom), h: d.height, bg: getComputedStyle(dock).backgroundColor, foreign: foreign.slice(0, 4), under: under && !dock.contains(under) ? (under.className || under.tagName) : null };
        })()`);
        check(`${w}×${hgt} ${dark ? 'ダーク' : 'ライト'} (${scrollTo}): 帯の下端 = 欄の下端（差 ${r.diff.toFixed(1)}px）`, r.diff <= 1, JSON.stringify(r));
        check(`${w}×${hgt} (${scrollTo}): 帯の中に帯以外が見えない・下地は不透明`, r.foreign.length === 0 && !/rgba\(.*, 0\)|transparent/.test(r.bg), JSON.stringify(r));
      }
      await shot(`12-dock-${w}`);
    }
    await setSize(1280, 800, false);
  });

  await step('13', 'Godot: idle・walk × 今のスキンで書き出す → ZIP に .png・.tres・.tscn・375 と 1440 で種類の一覧に重なり・はみ出しなし', async () => {
    await setSize(1280, 800, false);
    await sample('front-standard');
    await openStep(4);
    await pickKind('godot');
    check('説明が出る・状態の行は Godot', (await text('.re-desc')).includes('Godot 4') && (await text('.rig-sec[data-step="4"] .rig-sec-status')) === 'Godot');
    check('動きを選ぶ設定が出る（コマ数・大きさ・細かい設定）・並べ方は出ない', await ev(`!document.querySelector('.re-set').hidden && document.querySelector('.re-set .seg[aria-label="並べ方"]').closest('.field').hidden`));
    await setAnims(['idle', 'walk']);
    await sleep(450);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    const m = await measureNums();
    check('見積もり: コマ・シートの大きさ・ファイル数（png + tres + tscn）', m.frames > 0 && m.sheetW > 0 && m.files >= 3, m.t);
    const f = await exportNow();
    check('保存名は …-godot.zip', /godot\.zip$/.test(f.name), f.name);
    const z = unzip(f.buf);
    const png = z.find((e) => /\.png$/.test(e.name)), tres = z.find((e) => /\.tres$/.test(e.name)), tscn = z.find((e) => /\.tscn$/.test(e.name));
    check('ZIP に .png・.tres・.tscn がある', !!png && !!tres && !!tscn, z.map((e) => e.name).join(' | '));
    const tx = tres ? tres.data.toString('utf8') : '', sx = tscn ? tscn.data.toString('utf8') : '';
    check('.tres の animations に idle と walk', /"name": &?"idle"/.test(tx) && /"name": &?"walk"/.test(tx), tx.slice(0, 200).replace(/\n/g, ' '));
    check('.tscn に offset = Vector2(', sx.includes('offset = Vector2('), sx.slice(0, 160).replace(/\n/g, ' '));
    check('保存の知らせ', await ev(`document.body.innerText.includes('を保存しました')`));
    for (const w of [375, 827, 1440]) {
      await setSize(w, 900, false);
      await sleep(500);
      await openStep(4);
      await ev(`document.querySelector('.re-kinds').scrollIntoView({ block: 'center' }); true`);
      await sleep(300);
      const r = await ev(`(() => { const k = document.querySelector('.re-kinds'), kr = k.getBoundingClientRect(); const s = k.closest('.inspector-scroll') || document.documentElement; const bs = [...k.querySelectorAll('button')].map((b) => b.getBoundingClientRect()); let overlap = 0; for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) { const a = bs[i], b = bs[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap++; } const clipped = [...k.querySelectorAll('button')].filter((b) => b.scrollWidth > b.clientWidth + 1).length; return { n: bs.length, overlap, clipped, out: bs.filter((b) => b.right > kr.right + 1 || b.left < kr.left - 1).length, sw: s.scrollWidth <= s.clientWidth, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; })()`);
      const rowsInfo = await ev(`(() => { const bs = [...document.querySelectorAll('.re-kinds button')].map((b) => { const r = b.getBoundingClientRect(); return { t: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) }; }); const rows = []; for (const b of bs) { const last = rows[rows.length - 1]; if (last && Math.abs(last[0].t - b.t) <= 1) last.push(b); else rows.push([b]); } return rows; })()`);
      const widthsEven = rowsInfo.every((row) => Math.max(...row.map((b) => b.w)) - Math.min(...row.map((b) => b.w)) <= 1);
      check(w + 'px: 種類の札は 3・3・2・2・2 の段・同じ段の上端と高さがそろい・幅が等分', JSON.stringify(rowsInfo.map((r) => r.length)) === '[3,3,2,2,2]' && rowsInfo.every((row) => row.every((b) => Math.abs(b.t - row[0].t) <= 1 && b.h === row[0].h)) && widthsEven && new Set(rowsInfo.flat().map((b) => b.h)).size === 1, JSON.stringify(rowsInfo));
      check(w + 'px: 種類の 12 が重ならない・はみ出さない・文字が切れない・横スクロールなし', r.n === 12 && r.overlap === 0 && r.out === 0 && r.clipped === 0 && r.sw && r.page, JSON.stringify(r));
      await shot('13-godot-' + w);
    }
    await setSize(1280, 800, false);
  });


  await step('14', '③ の `…` のメニュー: Esc・外クリック・別の `…`・同じ `…`・段を閉じる で閉じる・Esc でフォーカスが戻る・危険の色・押せる範囲 32 px 以上', async () => {
    await setSize(1280, 800, false);
    await sample('front-standard');
    await openStep(3);
    await clickText('.rm-vrow .rm-vname', '目（左）');
    await sleep(150);
    const centerOf = (sel, i = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const clickMore = async (i) => { const c = await centerOf('.rm-chip-more', i); await mouseClick(c.x, c.y); await sleep(200); };
    const state = () => ev(`({ menus: document.querySelectorAll('.ra-menu').length, exp: [...document.querySelectorAll('.rm-chip-more')].map((b) => b.getAttribute('aria-expanded')).join(), active: document.activeElement?.className ?? '' })`);
    await clickMore(0);
    let st = await state();
    check('`…` を押す → 浮いたメニューが開く・aria-expanded が true・role=menu / menuitem', st.menus === 1 && st.exp === 'true,false' && await ev(`document.querySelector('.ra-menu').getAttribute('role') === 'menu' && [...document.querySelectorAll('.ra-menu .ra-mi')].every((b) => b.getAttribute('role') === 'menuitem')`), JSON.stringify(st));
    check('項目は 名前を変える・今の見た目で上書き・消す', JSON.stringify(await ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].map((b) => b.textContent)`)) === JSON.stringify(['名前を変える', '今の見た目で上書き', '消す']));
    const danger = await ev(`(() => { const t = document.createElement('span'); t.style.color = 'var(--danger)'; document.body.append(t); const want = getComputedStyle(t).color; t.remove(); const d = [...document.querySelectorAll('.ra-menu .ra-mi')].find((b) => b.textContent === '消す'); const o = [...document.querySelectorAll('.ra-menu .ra-mi')].find((b) => b.textContent === '名前を変える'); return { want, got: getComputedStyle(d).color, other: getComputedStyle(o).color, cls: d.className }; })()`);
    check('「消す」は危険の色（② の消すと同じ is-danger）', danger.got === danger.want && danger.other !== danger.want && /is-danger/.test(danger.cls), JSON.stringify(danger));
    await shot('14-menu-open');
    await press('Escape', 'Escape', 27);
    await sleep(200);
    st = await state();
    check('Esc で閉じる・aria-expanded が false に戻る・フォーカスが `…` に戻る', st.menus === 0 && st.exp === 'false,false' && /rm-chip-more/.test(st.active), JSON.stringify(st));
    await clickMore(0);
    await mouseClick(640, 500);
    await sleep(250);
    st = await state();
    check('外のクリックで閉じる（aria-expanded も戻る）', st.menus === 0 && st.exp === 'false,false', JSON.stringify(st));
    await clickMore(0);
    await clickMore(1);
    st = await state();
    check('別の札の `…` を押す → 前のは閉じ、開いているのは 1 つだけ', st.menus === 1 && st.exp === 'false,true', JSON.stringify(st));
    await clickMore(1);
    st = await state();
    check('開いている `…` をもう一度押すと閉じる（開き直さない）', st.menus === 0 && st.exp === 'false,false', JSON.stringify(st));
    await clickMore(0);
    await openStep(4);
    await sleep(300);
    st = await state();
    check('段を閉じる（別の段を開く）と閉じる', st.menus === 0 && st.exp === 'false,false' && !(await ev(`document.querySelector('.rig-sec[data-step="3"]').open`)), JSON.stringify(st));
    await openStep(3);
    await sleep(200);
    // 押せる範囲（見た目はそのまま）
    const sizes = await ev(`(() => { const chip = document.querySelector('.rm-chip').getBoundingClientRect(); const tm = document.querySelector('.rm-thumb-more').getBoundingClientRect(); return { chipH: chip.height, tmW: tm.width, tmH: tm.height }; })()`);
    check('見た目は元のまま（札の高さ 28・サムネの `…` は 18 × 16）', sizes.chipH === 28 && sizes.tmW === 18 && sizes.tmH === 16, JSON.stringify(sizes));
    const probe = (sel, idx, half) => ev(`(() => { const all = [...document.querySelectorAll(${JSON.stringify(sel)})]; const e = all[${idx}]; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const pts = ${JSON.stringify(half)}.map(([dx, dy]) => [cx + dx, cy + dy]); return pts.map(([x, y]) => { const t = document.elementFromPoint(x, y); return !!t && (t === e || e.contains(t)); }); })()`);
    const four = [[-15, -15], [15, -15], [-15, 15], [15, 15]];
    check('スキンの `…` の押せる範囲は 32 × 32 以上（四隅が `…` に当たる）', (await probe('.rm-chip-more', 0, four)).every(Boolean));
    check('スキンの札（名前の所）は高さ 32 以上（上下 15 px が札に当たる）', (await probe('.rm-chip-main', 0, [[0, -15], [0, 15], [-6, -15], [-6, 15]])).every(Boolean));
    check('サムネの `…` の押せる範囲は 32 × 32 以上（四隅が `…` に当たる）', (await probe('.rm-thumb-more', 0, four)).every(Boolean));
    const overlap = await ev(`(() => { const boxes = [...document.querySelectorAll('.rm-chip-main, .rm-chip-more')].map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top - 3, b: r.bottom + 3 }; }).concat([...document.querySelectorAll('.rm-thumb-more')].map((e) => { const r = e.getBoundingClientRect(); return { l: r.left - 7, r: r.right + 7, t: r.top - 8, b: r.bottom + 8 }; })); let n = 0; for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i], b = boxes[j]; if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) n++; } return { n, count: boxes.length }; })()`);
    check('押せる範囲どうしが重ならない', overlap.n === 0 && overlap.count >= 6, JSON.stringify(overlap));
    // 名前を変える（メニュー → 入力欄）
    await clickMore(0);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(250);
    check('メニューから「名前を変える」→ 入力欄が出る', await ev(`!!document.querySelector('.rm-bar .rg-input') && document.querySelectorAll('.ra-menu').length === 0`));
    await press('Escape', 'Escape', 27);
    await sleep(200);
    check('Esc で入力をやめる', !(await ev(`!!document.querySelector('.rm-bar .rg-input')`)));
  });

  await step('15', '自分の動き: 0 個の説明 → 新しい動き → プリセットを複製して直す → `…`（名前・複製・書き出す・消す）→ 読み込む → 7 つ以上でスクロール → 3 つの幅 × ライト／ダーク', async () => {
    await setSize(1280, 800, false);
    await sample('front-standard');
    await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, 'x')), d.store.setView({ animId: null, studio: false }), 0)`);
    await openStep(3);
    await sleep(200);
    const ownNames = () => ev(`[...document.querySelectorAll('.rm-own-main')].map((b) => b.textContent)`);
    const motions = () => rigX(`JSON.parse(JSON.stringify(d.store.motions))`);
    const statusText = () => text('.rig-sec[data-step="3"] .rig-sec-status');
    const moreOf = async (i) => { await ev(`document.querySelectorAll('.rm-own-more')[${i}].click(); true`); await sleep(120); };
    const menuItems = () => ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].map((b) => b.textContent)`);
    /** 語の途中で折り返している語（Intl.Segmenter の語が 2 行にまたがる）。 */
    const midWord = (sel) => ev(`(() => { const out = []; const seg = new Intl.Segmenter('ja', { granularity: 'word' }); for (const el of document.querySelectorAll(${JSON.stringify(sel)})) { if (!el.getClientRects().length) continue; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { for (const w of seg.segment(n.data)) { if (!w.isWordLike) continue; const r = document.createRange(); const tops = new Set(); for (let i = w.index; i < w.index + w.segment.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const rr = r.getClientRects()[0]; if (rr) tops.add(Math.round(rr.top / 3)); } if (tops.size > 1) out.push(w.segment); } } } return out; })()`);

    // 1. 0 個
    check('自分の動き 0 個: 見出しの数 0・説明が 1 つ・札の一覧は出ない', (await text('.rm-own-field .rm-count')) === '0' && (await text('.rm-own-empty')) === 'まだありません。新しく作るか、プリセットを複製して直せます' && await ev(`document.querySelector('.rm-own').hidden && !document.querySelector('.rm-own-empty').hidden`));
    check('「この動きを複製して直す」は、動きが「なし」の間は出ない', await ev(`document.querySelector('.rm-dup').hidden`));
    const mk = await ev(`[...document.querySelectorAll('.rm-own-btns button')].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, l: Math.round(r.left), r: Math.round(r.right), y: Math.round(r.top), b: Math.round(r.bottom) }; })`);
    check('「作る」のボタン: 「新しい動き…」「演じて作る…」「＋ セリフから口パクを作る…」「動きを読み込む…」の 4 つ・この並び', JSON.stringify(mk.map((b) => b.t)) === JSON.stringify(['新しい動き…', '演じて作る…', '＋ セリフから口パクを作る…', '動きを読み込む…']), JSON.stringify(mk.map((b) => b.t)));
    check('「作る」のボタンは 2 段 2 列（段と左右の端がそろい、重ならない）', mk.length === 4 && mk[0].y === mk[1].y && mk[2].y === mk[3].y && mk[2].y >= mk[0].b && mk[0].l === mk[2].l && mk[1].l === mk[3].l && mk[1].r === mk[3].r && mk[1].l >= mk[0].r, JSON.stringify(mk));
    check('0 個の説明が語の途中で折り返さない', (await midWord('.rm-own-empty')).length === 0);

    // 2. 新しい動き（Esc でやめる → もう一度開く → 作る）
    await clickText('.rm-own-btns button', '新しい動き…');
    await sleep(250);
    const formState = () => ev(`({ shown: !document.querySelector('.rm-newform').hidden, name: document.querySelector('.rm-newform input.rg-input').value, dur: document.querySelector('.rm-newform .seg [aria-checked="true"]')?.textContent, loop: document.querySelector('.rm-newform .switch input').checked, focus: document.activeElement?.className ?? '' })`);
    let fs = await formState();
    check('入力の組が出る: 名前「新しい動き」・長さ 1 秒・繰り返し 入・名前にフォーカス', fs.shown && fs.name === '新しい動き' && fs.dur === '1 秒' && fs.loop === true && /rg-input/.test(fs.focus), JSON.stringify(fs));
    check('長さの選択肢は 0.5・1・1.5・2・3 秒', JSON.stringify(await ev(`[...document.querySelectorAll('.rm-newform .seg button')].map((b) => b.textContent)`)) === JSON.stringify(['0.5 秒', '1 秒', '1.5 秒', '2 秒', '3 秒']));
    await press('Escape', 'Escape', 27);
    await sleep(150);
    check('Esc でやめる（組が消える・何も作らない・フォーカスは「新しい動き…」）', !(await formState()).shown && (await motions()).length === 0 && /新しい動き/.test(await ev(`document.activeElement?.textContent ?? ''`)));
    await clickText('.rm-own-btns button', '新しい動き…');
    await sleep(200);
    await ev(`(() => { const i = document.querySelector('.rm-newform input.rg-input'); i.value = '   '; return true; })()`);
    await clickText('.rm-newform button', '作る');
    await sleep(150);
    check('名前が空だと作れない・理由の 1 行が出る', (await motions()).length === 0 && (await text('.rm-newform .rm-own-note')) === '名前を入れます' && (await formState()).shown);
    await ev(`(() => { const i = document.querySelector('.rm-newform input.rg-input'); i.value = 'みどり'; return true; })()`);
    await clickText('.rm-newform .seg button', '1.5 秒');
    await ev(`document.querySelector('.rm-newform .switch input').click(); true`);
    fs = await formState();
    check('長さ 1.5 秒・繰り返し 切 に直せる', fs.dur === '1.5 秒' && fs.loop === false, JSON.stringify(fs));
    await shot('15-new-form');
    await clickText('.rm-newform button', '作る');
    await sleep(300);
    let ms = await motions();
    const v1 = await view();
    check('作る → 自分の動きが 1 つ（名前・1.5 秒・繰り返し 切・正面・builtin でない）', ms.length === 1 && ms[0].name === 'みどり' && ms[0].duration === 1.5 && ms[0].loop === false && JSON.stringify(ms[0].views) === '["front"]' && ms[0].builtin === false, JSON.stringify(ms[0] && { n: ms[0].name, d: ms[0].duration, l: ms[0].loop, v: ms[0].views }));
    check('スタジオに入る（view.studio・animId がその id）・入力の組は閉じる', v1.studio === true && v1.animId === ms[0].id && !(await formState()).shown, JSON.stringify({ s: v1.studio, a: v1.animId }));
    check('札が 1 つ出る・選ばれている・見出しの数 1・説明は消える', JSON.stringify(await ownNames()) === JSON.stringify(['みどり']) && await ev(`document.querySelector('.rm-own-main').getAttribute('aria-checked') === 'true' && document.querySelector('.rm-own-empty').hidden`) && (await text('.rm-own-field .rm-count')) === '1');
    check('状態の文が「スタジオ・みどり」', (await statusText()) === 'スタジオ・みどり', await statusText());
    check('プリセットの札は選ばれていない・複製のボタンは出ない', await ev(`![...document.querySelectorAll('.rm-anims button')].some((b) => b.getAttribute('aria-checked') === 'true') && document.querySelector('.rm-dup').hidden`));

    // 3. プリセットを複製して直す
    await clickText('.rm-anims button', '歩き');
    await sleep(150);
    const v2 = await view();
    check('プリセットの「歩き」を押す → studio が false に戻り animId が walk', v2.studio === false && v2.animId === 'walk', JSON.stringify({ s: v2.studio, a: v2.animId }));
    check('「この動きを複製して直す」が出る（ボタン 1 つ・文字のボタン）・状態の文は「歩き」', await ev(`(() => { const b = document.querySelector('.rm-dup'); return !b.hidden && b.textContent === 'この動きを複製して直す' && b.classList.contains('btn') && document.querySelectorAll('.rm-anims .rm-dup, .rm-anims [class*=more]').length === 0; })()`) && /歩き/.test(await statusText()) && !/スタジオ/.test(await statusText()), await statusText());
    await shot('15-duplicate-button');
    await click('.rm-dup');
    await sleep(300);
    ms = await motions();
    const v3 = await view();
    check('複製 → 「歩き（コピー）」が足される（baseId = walk）・studio・animId がその id', ms.length === 2 && ms[1].name === '歩き（コピー）' && ms[1].baseId === 'walk' && v3.studio === true && v3.animId === ms[1].id, JSON.stringify(ms.map((m) => m.name)));
    check('札は 2 つ（みどり・歩き（コピー））・状態の文「スタジオ・歩き（コピー）」・複製のボタンは消える', JSON.stringify(await ownNames()) === JSON.stringify(['みどり', '歩き（コピー）']) && (await statusText()) === 'スタジオ・歩き（コピー）' && await ev(`document.querySelector('.rm-dup').hidden`), await statusText());
    check('スタジオの間もプリセットの格子は押せる（押すと studio が外れる）', await ev(`!document.querySelector('.rm-anims button:not(:disabled)')?.disabled`) && (await clickText('.rm-anims button', '待機'), (await view()).studio === false && (await view()).animId === 'idle'));

    // 4. `…`
    await moreOf(0);
    check('`…` の項目は 直す・名前を変える・複製・書き出す・左右を入れ替え・重ねる・足の固定・音を敷く・消す（消すは最後・危険の色）', JSON.stringify(await menuItems()) === JSON.stringify(['直す', '名前を変える', '複製', '書き出す', '左右を入れ替えた動きを作る', '別の動きを重ねる…', '足がすべらないようにする', '音を敷く…', '消す']) && await ev(`document.querySelector('.ra-menu .ra-mi:last-child').classList.contains('is-danger')`));
    await shot('15-menu');
    await clickText('.ra-menu .ra-mi', '直す');
    await sleep(150);
    const v4 = await view();
    check('「直す」→ studio・animId が「みどり」', v4.studio === true && v4.animId === ms[0].id);
    await openOthers();
    // 書き出す（名前を変える前に・同じファイルを後で読み込む）
    await moreOf(0);
    await ev(`window.__dl = null; true`);
    await clickText('.ra-menu .ra-mi', '書き出す');
    const f = await downloaded(8000);
    let parsed = null; try { parsed = JSON.parse(f.buf.toString('utf8')); } catch { /* 下で落ちる */ }
    check('書き出す → みどり.ammotion（JSON・format と animation がある）', f.name === 'みどり.ammotion' && parsed && parsed.format === 'assetmaker-motion' && parsed.animation && parsed.animation.name === 'みどり', f.name + ' ' + f.buf.subarray(0, 80).toString('utf8').replace(/\n/g, ' '));
    let readable = null;
    try {
      const mod = await import(new URL('../src/rig/motion-edit.ts', import.meta.url).href);
      const m = mod.motionFromUnknown(parsed);
      readable = !!m && m.name === 'みどり' && m.duration === 1.5 && m.loop === false && m.builtin === false;
    } catch (e) { readable = 'skip:' + e.message; }
    if (typeof readable === 'string') console.log(`    SKIP  motionFromUnknown で読めるか（Node で .ts を読めない: ${readable}）`);
    else check('motionFromUnknown で読める（名前・長さ・繰り返し・builtin でない）', readable === true);
    // 名前を変える
    await moreOf(0);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(200);
    check('入力が札の下に出る・今の名前が入っている', await ev(`document.querySelector('.rm-own-bar .rg-input')?.value === 'みどり'`));
    await ev(`document.querySelector('.rm-own-bar .rg-input').value = 'あおぞら'; true`);
    await pressEnter();
    await sleep(250);
    check('名前を変える → 「あおぞら」（store・札・手の名前）', JSON.stringify(await ownNames()) === JSON.stringify(['あおぞら', '歩き（コピー）']) && (await motions())[0].name === 'あおぞら' && await rigX(`d.store.undoLabel`) === '名前を変える', String(await rigX(`d.store.undoLabel`)));
    await moreOf(0);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(200);
    await ev(`document.querySelector('.rm-own-bar .rg-input').value = ''; true`);
    await pressEnter();
    await sleep(200);
    check('名前を空にして決めても変わらない（空は不可）', (await motions())[0].name === 'あおぞら' && await ev(`!document.querySelector('.rm-own-bar .rg-input')`));
    await moreOf(0);
    await clickText('.ra-menu .ra-mi', '名前を変える');
    await sleep(200);
    await press('Escape', 'Escape', 27);
    await sleep(150);
    check('Esc で名前を変えるのをやめる', (await motions())[0].name === 'あおぞら' && await ev(`!document.querySelector('.rm-own-bar .rg-input')`));
    // 複製
    await moreOf(0);
    await clickText('.ra-menu .ra-mi', '複製');
    await sleep(250);
    ms = await motions();
    check('複製 → 「あおぞら（コピー）」が足される（3 つ・別の id）', ms.length === 3 && ms[2].name === 'あおぞら（コピー）' && ms[2].id !== ms[0].id && (await ownNames()).length === 3, JSON.stringify(ms.map((m) => m.name)));
    // 読み込む: 同じファイル（名前を変えたので中身が違う → 新しい id で 1 つ増える）
    await nextFile('みどり.ammotion', f.buf);
    await clickText('.rm-own-btns button', '動きを読み込む…');
    await waitFor(`window.__am.rig.debug.store.motions.length === 4`, 6000, '読み込みで 1 つ増える');
    ms = await motions();
    check('読み込む → 1 つ増える（「みどり」）・toast「「みどり」を足しました」', ms.length === 4 && ms[3].name === 'みどり' && await ev(`document.body.innerText.includes('「みどり」を足しました')`), JSON.stringify(ms.map((m) => m.name)));
    // 同じ id・同じ中身（書き出したまま変えていない「歩き（コピー）」）は足さない
    await moreOf(1);
    await ev(`window.__dl = null; true`);
    await clickText('.ra-menu .ra-mi', '書き出す');
    const f2 = await downloaded(8000);
    check('書き出す名前は「歩き（コピー）.ammotion」', f2.name === '歩き（コピー）.ammotion', f2.name);
    await nextFile(f2.name, f2.buf);
    await clickText('.rm-own-btns button', '動きを読み込む…');
    await sleep(500);
    check('同じ id・同じ中身をもう一度入れても増えない（「すでにあります」）', (await motions()).length === 4 && await ev(`document.body.innerText.includes('同じ動きがもうあります（「歩き（コピー）」）')`));
    await nextFile('bad.ammotion', Buffer.from('{ なにか違う'));
    await clickText('.rm-own-btns button', '動きを読み込む…');
    await sleep(500);
    const why = async (file, reason) => { const t = await text('.rm-make-field > .rm-own-note'); return [t === `「${file}」を読めませんでした。${reason}` && await ev(`document.body.innerText.includes(${JSON.stringify(t)}) && !document.querySelector('.rm-make-field > .rm-own-note').hidden`), t]; };
    check('壊れたファイル → 増えない・どのファイルが・なぜ・次にする事の 1 行', (await motions()).length === 4 && (await why('bad.ammotion', '動きのファイルではないか、壊れています。アセットメーカーで書き出した .ammotion を選んでください'))[0], (await why('bad.ammotion', ''))[1]);
    check('エラーの 1 行が語の途中で折り返さない', (await midWord('.rm-own-note')).length === 0);
    await nextFile('wrong.ammotion', Buffer.from(JSON.stringify({ format: 'x', version: 1 })));
    await clickText('.rm-own-btns button', '動きを読み込む…');
    await sleep(500);
    check('形の違う JSON も増えない・理由の文が替わる', (await motions()).length === 4 && (await why('wrong.ammotion', '.ammotion の形式ではありません。アセットメーカーで書き出した .ammotion を選んでください'))[0], (await why('wrong.ammotion', ''))[1]);
    // 消す（確かめ → 消える・元に戻すで戻る）
    await moreOf(2);
    await clickText('.ra-menu .ra-mi', '消す');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '確かめが出る');
    check('消す → 確かめが出る（消す前は 4 つのまま）', (await motions()).length === 4 && (await ev(`document.querySelector('dialog.rig-confirm p').textContent`)).includes('あおぞら（コピー）'));
    await ev(`document.querySelector('dialog.rig-confirm [data-v="no"]').click(); true`);
    await sleep(200);
    check('やめる → 消えない', (await motions()).length === 4);
    await moreOf(2);
    await clickText('.ra-menu .ra-mi', '消す');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '確かめが出る');
    await ev(`document.querySelector('dialog.rig-confirm [data-v="yes"]').click(); true`);
    await sleep(300);
    ms = await motions();
    check('確かめて「消す」→ 3 つに減る・札も減る', ms.length === 3 && !ms.some((m) => m.name === 'あおぞら（コピー）') && (await ownNames()).length === 3, JSON.stringify(ms.map((m) => m.name)));
    await rigX(`d.store.undo()`);
    await sleep(250);
    check('元に戻す → 消した動きが戻る', (await motions()).length === 4 && (await ownNames()).length === 4 && (await rigX(`d.store.undoLabel`)) !== '動きを消す');

    // 5. 7 つ以上でその場スクロール
    const sizeOf = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
    const pre = await sizeOf('.rm-anims button:nth-of-type(2)');
    const own1 = await sizeOf('.rm-own-main');
    check('札の大きさはプリセットの札と同じ（幅・高さ 44）', Math.abs(pre.w - own1.w) <= 1 && pre.h === 44 && own1.h === 44, JSON.stringify({ pre, own1 }));
    check('札は 1 行に 3 つ（4 つ目は次の行）', await ev(`(() => { const t = [...document.querySelectorAll('.rm-own-card')].map((c) => Math.round(c.getBoundingClientRect().top)); return t[0] === t[1] && t[1] === t[2] && t[3] > t[2]; })()`));
    check('6 つまではスクロールしない', await ev(`document.querySelector('.rm-own').scrollHeight <= document.querySelector('.rm-own').clientHeight + 1`));
    await rigX(`(() => { const base = d.store.motions[0]; for (let i = 0; i < 4; i++) d.store.addMotion({ ...base, id: 'user-e2e0000' + i, name: '動き ' + (i + 5) }, 'x'); return 0; })()`);
    await sleep(300);
    const sc = await ev(`(() => { const e = document.querySelector('.rm-own'); const first = e.querySelector('.rm-own-card').getBoundingClientRect(); const before = e.scrollTop; e.scrollTop = 9999; return { n: e.querySelectorAll('.rm-own-card').length, ch: e.clientHeight, sh: e.scrollHeight, top: e.scrollTop, ov: getComputedStyle(e).overflowY, pageY: window.scrollY }; })()`);
    check('8 つ: 一覧は 2 行ぶんの高さ（98 以下）でその場スクロールできる', sc.n === 8 && sc.ch <= 98 && sc.sh > sc.ch && sc.top > 0 && sc.ov === 'auto', JSON.stringify(sc));
    await shot('15-scroll-8');
    await ev(`document.querySelector('.rm-own').scrollTop = 0; true`);
    // 元に戻すで戻る（足した 4 つを 1 つずつ）
    await rigX(`d.store.undo()`);
    await sleep(200);
    check('元に戻す → 札が 7 つ（一覧の中はスクロール位置を保ったまま描き直す）', (await count('.rm-own-card')) === 7);
    for (let i = 0; i < 3; i++) await rigX(`d.store.undo()`);
    await sleep(250);
    check('元に戻す → 4 つに戻る', (await count('.rm-own-card')) === 4 && (await motions()).length === 4);

    // 6. 3 つの幅 × ライト／ダーク（札が多い・入力の組を開く・複製のボタンを出す）
    await rigX(`(() => { const base = d.store.motions[0]; for (let i = 0; i < 4; i++) d.store.addMotion({ ...base, id: 'user-e2e1000' + i, name: i === 0 ? 'とても長い名前の動きのテスト' : '動き ' + (i + 5) }, 'x'); d.store.setView({ animId: 'walk', studio: false }); return 0; })()`);
    for (const dark of [false, true]) {
      for (const w of [375, 827, 1440]) {
        await setSize(w, 900, dark);
        await sleep(400);
        await openStep(3);
        await sleep(300);
        if (await ev(`document.querySelector('.rm-newform').hidden`)) await clickText('.rm-own-btns button', '新しい動き…');
        await sleep(300);
        await ev(`document.querySelector('.rm-own-field').scrollIntoView({ block: 'start' }); true`);
        await sleep(200);
        const r = await ev(`(() => {
          const p = document.getElementById('rig-panel'); const s = p.closest('.inspector-scroll') || p; const sr = s.getBoundingClientRect(); const doc = document.documentElement;
          const cards = [...document.querySelectorAll('.rm-own-card')].map((c) => c.getBoundingClientRect());
          let overlap = 0; for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) { const a = cards[i], b = cards[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap++; }
          const mores = [...document.querySelectorAll('.rm-own-more')].map((e) => { const r = e.getBoundingClientRect(), c = e.closest('.rm-own-card').getBoundingClientRect(); return { w: r.width, h: r.height, inside: r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 }; });
          const over = []; for (const e of document.querySelectorAll('.rm-own-field *, .rm-dup')) { if (e.closest('.help-pop')) continue; const b = e.getBoundingClientRect(); if (b.width && b.right > sr.right + 1) over.push(e.className || e.tagName); }
          const form = document.querySelector('.rm-newform').getBoundingClientRect();
          const segBtns = [...document.querySelectorAll('.rm-newform .seg button')].map((b) => b.getBoundingClientRect());
          const segOver = segBtns.some((b) => b.right > form.right + 0.5);
          const clipped = [...document.querySelectorAll('.rm-own-btns button, .rm-newform button, .rm-dup')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent);
          const tall = [...document.querySelectorAll('.rm-own-btns button, .rm-newform .btn, .rm-dup')].filter((b) => b.getBoundingClientRect().height > 40).map((b) => b.textContent);
          return { n: cards.length, overlap, moreMin: Math.min(...mores.map((m) => Math.min(m.w, m.h))), moreInside: mores.every((m) => m.inside), over: over.slice(0, 4), segOver, clipped, tall, sw: s.scrollWidth <= s.clientWidth, page: doc.scrollWidth <= doc.clientWidth, dup: !document.querySelector('.rm-dup').hidden, own: document.querySelector('.rm-own').scrollWidth <= document.querySelector('.rm-own').clientWidth };
        })()`);
        const tag = `${w}px ${dark ? 'ダーク' : 'ライト'}`;
        check(`${tag}: 札が重ならない・横はみ出し 0・横スクロール 0`, r.n === 8 && r.overlap === 0 && r.over.length === 0 && r.segOver === false && r.sw && r.page && r.own, JSON.stringify(r));
        check(`${tag}: \`…\` は 32 × 32 以上で札の中・ボタンの文字は切れず 1 行`, r.moreMin >= 32 && r.moreInside && r.clipped.length === 0 && r.tall.length === 0 && r.dup, JSON.stringify(r));
        const bad = [...await midWord('.rm-own-field .rm-note'), ...await midWord('.rm-newform .label-text'), ...await midWord('.rm-newform .switch-text'), ...await midWord('.rm-newform .seg button'), ...await midWord('.rm-own-field .label-text'), ...await midWord('.rm-own-btns button'), ...await midWord('.rm-dup')];
        check(`${tag}: 語の途中の折り返し 0`, bad.length === 0, bad.join(','));
        await shot(`15-own-${dark ? 'dark' : 'light'}-${w}`);
        // ② の注記
        await openStep(2);
        await sleep(300);
        const note = await ev(`(() => { const n = [...document.querySelectorAll('.ra-note')].find((e) => e.textContent.includes('関節')); if (!n) return null; const s = n.closest('.inspector-scroll') || document.documentElement; return { t: n.textContent, over: n.getBoundingClientRect().right > s.getBoundingClientRect().right + 1, sw: s.scrollWidth <= s.clientWidth }; })()`);
        const nb = await midWord('.ra-note');
        check(`${tag}: ② の注記が見えて、はみ出さず、語の途中で折り返さない`, !!note && note.t === '関節（回る中心）の位置を直します。絵は動きません。Shift で先も一緒に。ポーズは ③ のスタジオで' && !note.over && note.sw && nb.length === 0, JSON.stringify(note) + ' ' + nb.join(','));
        if (w === 375 || w === 1440) await shot(`15-bones-note-${dark ? 'dark' : 'light'}-${w}`);
      }
    }
    await setSize(1280, 800, false);
    await openStep(3);
    await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, 'x')), d.store.setView({ animId: null, studio: false }), 0)`);
  });

  await step('16', '修正: 自分の動きの … のメニューは関節を引いても閉じない（作り直さない）・④ の見積もりは長さの変更に追従する', async () => {
    const OID = 'user-e2e00016';
    await setSize(1280, 800, false);
    await sample('front-standard');
    await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, 'x')), d.store.setView({ animId: null, studio: false }), 0)`);
    await rigX(`d.store.addMotion({ version: 1, id: ${JSON.stringify(OID)}, name: '引く', family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: [], builtin: false }, '')`);
    await rigX(`d.store.setView({ animId: ${JSON.stringify(OID)}, studio: true })`);
    await openStep(3);
    await openOthers();
    await sleep(200);
    await ev(`window.__moreBtn = document.querySelector('.rm-own-more'); window.__moreBtn.click(); true`);
    await sleep(200);
    check('… のメニューが開く', (await count('.ra-menu')) === 1);
    // 関節を引く = 'motions' の事件が続く（preview → 積む）。中のキーだけ変わる
    for (let i = 1; i <= 4; i++) {
      await rigX(`(() => { const m = d.store.motions.find((x) => x.id === ${JSON.stringify(OID)}); d.store.previewMotion({ ...m, tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: ${i * 5} }] }] }); return 0; })()`);
      await sleep(60);
    }
    await rigX(`(() => { const m = d.store.motions.find((x) => x.id === ${JSON.stringify(OID)}); d.store.commitMotion({ ...m, tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 25 }] }] }, '関節を引く'); return 0; })()`);
    await sleep(200);
    check('引いている間もメニューは開いたまま', (await count('.ra-menu')) === 1 && await ev(`window.__moreBtn.getAttribute('aria-expanded') === 'true'`));
    check('自分の動きの一覧の部品は作り直されない（同じ要素のまま）', await ev(`document.querySelector('.rm-own-more') === window.__moreBtn && window.__moreBtn.isConnected`));
    await press('Escape', 'Escape', 27);
    await sleep(120);
    await rigX(`(() => { const m = d.store.motions.find((x) => x.id === ${JSON.stringify(OID)}); d.store.commitMotion({ ...m, name: '引く 2' }, '名前を変える'); return 0; })()`);
    await sleep(150);
    check('名前が変わったら作り直す（新しい名前の札・古い要素は外れる）', (await ev(`document.querySelector('.rm-own-main')?.textContent`)) === '引く 2' && await ev(`!window.__moreBtn.isConnected`));

    // ④: 長さを 1 → 2 秒にすると、コマ数の見積もりが変わる
    await openStep(4);
    await pickKind('sheet');
    await setAnims([OID]);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり（自分の動きだけ）');
    const m1 = await measureNums();
    await rigX(`(() => { const m = d.store.motions.find((x) => x.id === ${JSON.stringify(OID)}); d.store.commitMotion({ ...m, duration: 2 }, '長さを変える'); return 0; })()`);
    await waitFor(`(() => { const e = document.querySelector('.re-measure'); return e?.dataset.state === 'ok' && !e.textContent.includes('${m1.frames} コマ'); })()`, 15000, '見積もりが取り直される');
    const m2 = await measureNums();
    check(`④ の見積もり: 長さ 1 → 2 秒でコマ数が変わる（${m1.frames} → ${m2.frames}）`, m1.frames > 0 && m2.frames > m1.frames, `${m1.t} / ${m2.t}`);
    await rigX(`(d.store.motions.slice().forEach((m) => d.store.removeMotion(m.id, 'x')), d.store.setView({ animId: null, studio: false }), 0)`);
  });

  await step('17', '「?」の付いた入切: 名前・つまみを本物のマウスで押すと切り替わる・「?」は説明が出るだけで切り替わらない', async () => {
    await setSize(1280, 800, false);
    await sample('front-standard');
    await openStep(4);
    await click('.re-kinds button[data-kind="sheet"]'); // 見積もりは待たない（前の手順の後は、動きが 1 つも選ばれていない）
    await ev(`document.querySelector('.re-set .rm-details').open = true; true`);
    await sleep(300);
    const L = `[...document.querySelectorAll('.re-set label.switch')].find((l) => l.querySelector('.switch-text').firstChild.textContent === '自動の動きを入れる')`;
    const look = () => ev(`(() => { const l = ${L}; return { on: l.querySelector('input').checked, help: l.querySelector('.help-wrap').classList.contains('open') }; })()`);
    /** part（空 = 名前の字）の真ん中を、画面の座標で押す。at = 押した所に在った物。 */
    const hit = async (part) => {
      const p = await ev(`(() => { const l = ${L}; l.scrollIntoView({ block: 'center' }); const g = document.createRange(); g.selectNode(l.querySelector('.switch-text').firstChild); const q = (${JSON.stringify(part)} ? l.querySelector(${JSON.stringify(part)}) : g).getBoundingClientRect(); const x = q.left + q.width / 2, y = q.top + q.height / 2; return { x, y, at: document.elementFromPoint(x, y)?.className }; })()`);
      await mouseClick(p.x, p.y);
      await sleep(200);
      return { at: p.at, ...(await look()) };
    };
    const { on } = await look();
    let r = await hit('');
    check('名前を押すと切り替わる・説明は出ない', r.at === 'switch-text' && r.on === !on && !r.help, JSON.stringify({ 前: on, ...r }));
    r = await hit('.track');
    check('つまみを押すと元に戻る・説明は出ない', r.at === 'track' && r.on === on && !r.help, JSON.stringify(r));
    r = await hit('.help');
    check('「?」を押すと、説明が出るだけ（切り替わらない）', r.at === 'help' && r.on === on && r.help, JSON.stringify(r));
    await shot('17-switch-help');
    r = await hit('');
    check('説明が出ている時も、名前を押すと切り替わる・説明は閉じる', r.on === !on && !r.help, JSON.stringify(r));
    await hit('.track');
    const wrong = await ev(`[...document.querySelectorAll('.re-set label.switch')].filter((l) => l.control !== l.querySelector('input')).map((l) => l.querySelector('.switch-text').firstChild.textContent)`);
    check('④ の入切は、どれも名前の相手が自分の入切', wrong.length === 0, wrong.join(' / '));
  });

  await step('18', '動画: 書き出した WebM・MP4 を video で最後まで再生 → 全部のコマが復号される・頭出しが返る', async () => {
    await sample('front-standard');
    await openStep(3);
    await clickText('.rm-anims button', '歩き');
    await openStep(4);
    await setAnims(['walk']);
    await pickKind('gif');
    await seg('大きさ', '1'); await seg('コマ数', '12');
    await sleep(100);
    await waitFor(`document.querySelector('.re-measure')?.dataset.state === 'ok'`, 15000, '見積もり');
    const { frames } = await measureNums(); // 動画は見積もりにコマ数が出ないので、同じ設定の GIF で数える
    await pickKind('webm');
    const webm = await exportNow();
    check('WebM: 入れ物に色の決まり（Colour）が在る', /\.webm$/.test(webm.name) && webm.buf.subarray(0, webm.buf.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]))).includes(Buffer.from([0x55, 0xb0])), `${webm.name} ${webm.buf.length} バイト`);
    const p = await playBack(webm.buf, 'video/webm');
    if (p.err || p.hard) check('WebM: 最後まで再生して、全部のコマが復号される・頭出しが返る', p.ended && p.decoded === frames && p.sought, `${JSON.stringify(p)} / ${frames} コマ`);
    else console.log(`      この PC は画像の回路で VP9 を復号できないので、再生の止まりは見ていない（色の決まりが在る事だけを見た）: ${JSON.stringify(p)}`);
    await pickKind('mp4');
    const mp4 = await exportNow();
    const q = await playBack(mp4.buf, 'video/mp4');
    check('MP4: 最後まで再生して、全部のコマが復号される・頭出しが返る', q.ended && q.decoded === frames && q.sought, `${mp4.name} ${JSON.stringify(q)} / ${frames} コマ`);
  });

  await step('11', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });
  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  if (skipped.length) console.log(`ステージ待ちで見ていない検査: ${skipped.length} 件`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-rig-motion 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
