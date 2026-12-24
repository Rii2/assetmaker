// 10 アニメ ① 素体・② パーツと骨 の通し確認（SECT-A。Edge を CDP で動かす・Node 22 だけで動く。PSD はすべて画面（worker）から書き出す）。
//
//   node scripts/e2e-rig-parts.mjs --url http://127.0.0.1:5196/ --out-dir tests/out/e2e-rig-parts [--steps a,b,c]
//
// 手順: a ① の部品（札 3・設定 3 が prefs に入る・ボタン・キャラクターが居る間は素体を選べない）/ b 素体の PSD を書き出して開く（絵が空 = empty）/
//       c 人形の PSD を開く（割り当て数・未割り当て 0・関節が素体どおり）/ d 知らないレイヤー 1 枚（見えていれば自由なパーツ・隠してあれば未割り当て 1 → 入れ先 → 0・元に戻す・自由なパーツ）/
//       e 一覧（8 行で止まってスクロール・行を押す・手前へ／奥へ・別のスロットへ・未割り当てへ戻す・消す・元に戻す）/ f 関節を合わせ直す・分ける・埋める（1 手・Ctrl+Z）/
//       g 姿勢を素体に寄せる・関節の数値 / h 自分の素体（保存 → ① → 開き直しても残る → 書き出し・読み込み・消す）/ i 5 つの幅 × ライト／ダーク / j コンソールのエラー 0
// URL には ?e2e=1 を自動で足す。ステージの絵（canvas）の検査は含まない（selectedSlot が変わる所まで）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5196/', out: join(tmpdir(), 'e2e-rig-parts'), steps: null };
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
/** AI サーバには繋がない（誰もいない所へ向ける）。 */
const AI_URL = 'http://127.0.0.1:5184';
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
let checks = 0;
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
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); } catch {}` });
  // ダウンロード（a.click）とファイル選び（input.click）を横取りする。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };
    window.__pick = null; const ic = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file' && window.__pick) { const p = window.__pick; window.__pick = null; const bin = Uint8Array.from(atob(p.b64), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bin], p.name)); this.files = dt.files; setTimeout(() => this.dispatchEvent(new Event('change')), 0); return; } return ic.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open() {
  await setSize(1280, 800);
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); 0`);
  await reload();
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
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('要素が無い: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent?.replace(/\\u00a0/g, ' ') ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
async function gotoWs(name) { await ev(navTo(name)); await waitFor(`document.getElementById('app').dataset.ws === '${name}'`, 5000, `ws=${name}`); await sleep(250); }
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
  checks++;
  if (!ok) failed++;
  return ok;
}
async function step_(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- この通しの道具 ------------------------------------------------------------------------
const pressKey = async (key, code, vk, { shift = false, ctrl = false, text: t } = {}) => {
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
};
const ctrlZ = () => pressKey('z', 'KeyZ', 90, { ctrl: true });
const DBG = 'window.__am.rig.debug';
const S1 = '.rig-sec[data-step="1"]';
const S2 = '.rig-sec[data-step="2"]';
async function openRig() {
  await gotoWs('rig');
  await waitFor(`!!window.__am?.rig?.debug && !!document.querySelector('${S1} .ra-root')`, 15000, '10 アニメの画面');
}
const pick = (name, buf) => ev(`window.__pick = { name: ${JSON.stringify(name)}, b64: ${JSON.stringify(Buffer.from(buf).toString('base64'))} }; true`);
const ch = () => ev(`(() => { const c = ${DBG}.store.character; return c ? { name: c.name, slots: Object.keys(c.slots).length, loose: c.loose.length, custom: c.customSlots.length, joints: c.joints, pose: c.poseMatch } : null; })()`);
const clearChar = () => ev(`${DBG}.store.load(null); true`);
const step = async (n) => { await ev(`${DBG}.store.setView({ step: ${n} }); true`); await sleep(120); };
async function sample(templateId = 'front-standard') {
  await clearChar();
  await ev(`${DBG}.store.setTemplate(${JSON.stringify(templateId)}); true`);
  await step(1);
  await click(`${S1} [data-a="sample"]`);
  await waitFor(`!!${DBG}.store.character`, 15000, 'サンプル');
  await sleep(300);
}
const undoDepth = () => ev(`${DBG}.store.canUndo`);
const rowSlots = () => ev(`[...document.querySelectorAll('${S2} .ra-prow')].map((r) => r.dataset.slot)`);
async function menuPick(anchorSel, label) {
  await click(anchorSel);
  await waitFor(`!!document.querySelector('.ra-menu')`, 3000, 'メニュー');
  await ev(`(() => { const b = [...document.querySelectorAll('.ra-menu .ra-mi')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) throw new Error('項目が無い: ' + ${JSON.stringify(label)}); b.click(); return true; })()`);
  await sleep(150);
}
const setSel = (sel, val) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(val)}; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
const setInput = (sel, val, evs = ['input', 'change']) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(String(val))}; for (const n of ${JSON.stringify(evs)}) e.dispatchEvent(new Event(n, { bubbles: true })); return e.value; })()`);
const rect = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; })()`);
const exportPsd = () => ev(`(async () => { const d = ${DBG}; const c = d.store.character; const job = { kind: 'psd', animIds: [], skinIds: [], fps: 12, scale: 1, padding: 2, background: null, flipX: false, auto: { breath: 1, blink: 1, sway: 1 }, sheetLayout: 'per-anim', maxSheet: 4096 }; const r = await d.request({ type: 'export', job, character: c, template: d.store.template, animations: [] }).promise; const u = r.files[0].data; let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`);

// ================================================================================================
await connect();
let exitCode = 0;
try {
  await open();
  await openRig();

  await step_('a', '① の部品（札・設定・ボタン・素体のロック）', async () => {
    const nCards = await ev(`${DBG}.store.templates.filter((t) => t.builtin).length`);
    check('① の札 = 組み込みの素体の数・見出しは 人・獣人・四足', nCards >= 11 && (await count(`${S1} .ra-cards button`)) === nCards && (await ev(`[...document.querySelectorAll('${S1} .ra-card-h')].map((e) => e.textContent).join()`)) === '人,獣人,四足', String(nCards));
    const names = await ev(`[...document.querySelectorAll('${S1} .ra-card-name')].map((e) => e.textContent)`);
    const tn = await ev(`${DBG}.store.templates.filter((t) => t.builtin).map((t) => t.name)`);
    check('札の名前は template.name', names.join('|') === tn.join('|'), names.join('|'));
    await waitFor(`document.querySelectorAll('${S1} .ra-card-slot img').length === ${nCards}`, 15000, '札の人形の絵');
    const r0 = await rect(`${S1} .ra-cards button`);
    const im = await rect(`${S1} .ra-card-slot img`);
    check('札の高さ 76・人形の高さ 44', Math.abs(r0.h - 76) < 1 && Math.abs(im.h - 44) < 1.5, `${r0.h} ${im.h}`);
    const cols = await ev(`getComputedStyle(document.querySelector('${S1} .ra-cards')).gridTemplateColumns.split(' ').length`);
    check('札は 3 列', cols === 3, String(cols));
    await click(`${S1} .ra-cards button[data-t="side-standard"]`);
    check('横向きを選ぶと store.template が替わる', (await ev(`${DBG}.store.template.id`)) === 'side-standard');
    await click(`${S1} .ra-cards button[data-t="front-sd"]`);
    check('正面の SD', (await ev(`${DBG}.store.template.id`)) === 'front-sd' && (await text(`${S1} .rig-sec-status`)) === tn[1], await text(`${S1} .rig-sec-status`));
    await click(`${S1} .ra-cards button[data-t="front-standard"]`);
    check('見出しの右 = 素体の名前', (await text(`${S1} .rig-sec-status`)) === tn[0]);
    const labels = await ev(`[...document.querySelectorAll('${S1} .ra-imports .btn')].map((b) => b.textContent.trim())`);
    check('絵を入れるボタン 4 つ', labels.join('|') === 'PSD を開く…|分けたパーツから|サンプルで試す|保存した物を開く…', labels.join('|'));
    const hs = await ev(`[...document.querySelectorAll('${S1} .ra-imports .btn')].map((b) => Math.round(b.getBoundingClientRect().height))`);
    check('ボタンの高さ 36', hs.every((h) => h === 36), hs.join());
    check('08 にパーツが無ければ「分けたパーツから」は選べない', await ev(`document.querySelector('${S1} [data-a="parts"]').disabled === true && !!document.querySelector('${S1} [data-a="parts"]').dataset.tip`));
    check('設定は既定で閉じている', !(await ev(`document.querySelector('${S1} .ra-details').open`)));
    await ev(`document.querySelector('${S1} .ra-details').open = true; true`);
    await click(`${S1} input[data-p="splitLimbs"]`);
    await click(`${S1} input[data-p="fillHidden"]`);
    await click(`${S1} button[data-j="fit"]`);
    const p1 = await ev(`JSON.parse(localStorage.getItem('assetmaker.rig.prefs'))`);
    check('設定 3 つが prefs に入る', p1.splitLimbs === false && p1.fillHidden === false && p1.joints === 'fit', JSON.stringify(p1));
    check('設定の見た目が合う', await ev(`[...document.querySelectorAll('${S1} input[data-p]')].every((i) => !i.checked) && document.querySelector('${S1} button[data-j="fit"]').getAttribute('aria-checked') === 'true'`));
    await click(`${S1} input[data-p="splitLimbs"]`);
    await click(`${S1} input[data-p="fillHidden"]`);
    await click(`${S1} button[data-j="auto"]`);
    const p2 = await ev(`JSON.parse(localStorage.getItem('assetmaker.rig.prefs'))`);
    check('既定に戻せる', p2.splitLimbs === true && p2.fillHidden === true && p2.joints === 'auto');
    await ev(`document.querySelector('${S1} .ra-details').open = false; true`);
    await click(`${S1} [data-a="sample"]`);
    await waitFor(`!!${DBG}.store.character`, 15000, 'サンプル');
    await sleep(250);
    check('キャラクターが居る間は札が選べない', await ev(`[...document.querySelectorAll('${S1} .ra-cards button')].every((b) => b.disabled)`));
    check('ロックの 1 行が出る', (await text(`${S1} [data-r="lock"]`)) === '素体を変えるには、キャラクターを閉じます' && !(await ev(`document.querySelector('${S1} [data-r="lock"]').hidden`)));
    await ev(`${DBG}.store.setTemplate('side-standard'); true`);
    check('居る間は setTemplate してもキャラクターの素体が勝つ', (await ev(`${DBG}.store.template.id`)) === 'front-standard');
    await clearChar();
    await ev(`${DBG}.store.setTemplate('front-standard'); true`);
    await shot('a-setup');
  });

  await step_('b', '素体の PSD を書き出して開く → 絵が空（empty）', async () => {
    await clearChar();
    await step(1);
    await ev(`window.__dl = null; true`);
    await click(`${S1} [data-a="template-psd"]`);
    const d = await downloaded();
    check('素体の PSD が保存される', /\.psd$/i.test(d.name) && d.buf.length > 100 && d.buf.subarray(0, 4).toString() === '8BPS', `${d.name} ${d.buf.length}`);
    writeFileSync(join(opt.out, 'template.psd'), d.buf);
    await pick(d.name, d.buf);
    await click(`${S1} [data-a="psd"]`);
    await waitFor(`!document.querySelector('${S1} .rig-err').hidden || !!${DBG}.store.character`, 20000, '結果');
    const e = await text(`${S1} .rig-err`);
    const got = await ch();
    check('「絵のあるレイヤーがありません」と、次にする事', /絵のあるレイヤーがありません。名前の付いたレイヤー.*に描いてから、開いてください。「ガイド」に描いた絵は入りません/.test(e), `err=「${e}」 char=${got ? JSON.stringify({ slots: got.slots, loose: got.loose }) : 'なし'}`);
    check('キャラクターは入らない', got === null);
    await shot('b-empty');
  });

  let mannequinPsd = null;
  await step_('c', '人形の PSD を開く → 割り当て・関節が素体どおり', async () => {
    await sample();
    const before = await ch();
    const t = await ev(`${DBG}.store.template.joints`);
    mannequinPsd = Buffer.from(await exportPsd(), 'base64');
    writeFileSync(join(opt.out, 'mannequin.psd'), mannequinPsd);
    await clearChar();
    await pick('人形.psd', mannequinPsd);
    await click(`${S1} [data-a="psd"]`);
    await waitFor(`!!${DBG}.store.character`, 30000, 'PSD の取り込み');
    await sleep(300);
    const after = await ch();
    check('割り当ての数が人形と同じ', after.slots === before.slots, `${after.slots} / ${before.slots}`);
    check('未割り当て 0', after.loose === 0, String(after.loose));
    const worst = Math.max(...Object.keys(t).map((k) => Math.hypot(after.joints[k].x - t[k].x, after.joints[k].y - t[k].y)));
    check('関節が素体どおり（最大のずれ 1 px 以下）', worst <= 1, worst.toFixed(2));
    const st = await text(`${S2} .rig-sec-status`);
    check('② の見出しの右 =「パーツ N」（一覧の見出しと同じ数）', st === `パーツ ${await text(`${S2} [data-r="parts-count"]`)}`, st);
    await shot('c-loaded');
  });

  await step_('d', '知らないレイヤー 1 枚 → 未割り当て → 入れ先 → 自由なパーツ', async () => {
    // 人形に「謎の飾り」という名前の自由なパーツを足して PSD に書き出す → 読むと名前が分からない。見えている絵は、近い骨の自由なパーツになる（見た目から消さない）。隠してある絵は、未割り当てになる。
    const unknown = async (active) => {
      await sample();
      await ev(`(() => { const s = ${DBG}.store; const c = s.character; const px = new Uint8ClampedArray(20 * 20 * 4); for (let i = 0; i < px.length; i += 4) { px[i] = 255; px[i + 1] = 40; px[i + 2] = 40; px[i + 3] = 255; } const att = { id: 'zz1', name: '謎の飾り', image: { data: px, width: 20, height: 20 }, x: 10, y: 10 }; s.commit({ ...c, customSlots: [{ id: 'custom1', name: '謎の飾り', bone: 'head', group: 'other', z: 999, custom: true }], slots: { ...c.slots, custom1: { variants: [att], active: ${active} } } }, 'x'); return true; })()`);
      const buf = Buffer.from(await exportPsd(), 'base64');
      writeFileSync(join(opt.out, 'unknown-layer.psd'), buf);
      await clearChar();
      await pick('謎.psd', buf);
      await step(1);
      await click(`${S1} [data-a="psd"]`);
      await waitFor(`!!${DBG}.store.character`, 30000, 'PSD の取り込み');
      await sleep(300);
      return ch();
    };
    const seen = await unknown(0);
    check('見えている絵は、名前が読めなくても消えない（自由なパーツ 1・未割り当て 0）', seen.custom === 1 && seen.loose === 0, `${seen.custom} ${seen.loose}`);
    check('その名前のまま、頭の骨に付く', await ev(`(() => { const k = ${DBG}.store.character.customSlots[0]; return k?.name === '謎の飾り' && k.bone === 'head'; })()`), await ev(`JSON.stringify(${DBG}.store.character.customSlots)`));
    await shot('d-seen');
    const c = await unknown(-1);
    check('未割り当て 1', c.loose === 1, String(c.loose));
    check('① に「割り当てを直す」が出る', await ev(`!document.querySelector('${S1} [data-a="fix-loose"]').hidden`));
    await click(`${S1} [data-a="fix-loose"]`);
    await sleep(200);
    check('押すと ② が開く', (await ev(`${DBG}.store.view.step`)) === 2 && (await ev(`document.querySelector('${S2}').open`)));
    check('② の見出しに「パーツ N・未割り当て 1」', /^パーツ \d+・未割り当て 1$/.test(await text(`${S2} .rig-sec-status`)), await text(`${S2} .rig-sec-status`));
    check('未割り当ての行が 1 つ', (await count(`${S2} .ra-lrow`)) === 1);
    const rr = await rect(`${S2} .ra-lrow`);
    check('行の高さ 36（欄が狭くて入れ先を 2 行目へ折った時は 76 以下）', Math.abs(rr.h - 36) < 1 || (rr.h > 36 && rr.h <= 76), String(rr.h));
    check('入れ先に「自由なパーツ…」がある', await ev(`[...document.querySelector('${S2} .ra-lrow select').options].some((o) => o.textContent === '自由なパーツ…')`));
    check('入れ先は組ごと（optgroup 7）', (await count(`${S2} .ra-lrow select optgroup`)) === 7);
    await shot('d-loose');
    await setSel(`${S2} .ra-lrow select`, 'headAcc');
    await sleep(200);
    const c2 = await ch();
    check('入れ先を選ぶと未割り当て 0・スロットが 1 つ増える', c2.loose === 0 && c2.slots === c.slots + 1, `${c2.loose} ${c2.slots}`);
    check('入れたスロットを選ぶ', (await ev(`${DBG}.store.view.selectedSlot`)) === 'headAcc');
    check('一覧の行が選ばれる', await ev(`document.querySelector('${S2} .ra-prow[data-slot="headAcc"]')?.getAttribute('aria-selected') === 'true'`));
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で未割り当てに戻る', (await ch()).loose === 1);
    await setSel(`${S2} .ra-lrow select`, '__custom');
    await sleep(150);
    check('「自由なパーツ…」で名前・骨・足すが出る', (await count(`${S2} .ra-custom [data-c="name"]`)) === 1 && (await count(`${S2} .ra-custom [data-c="bone"]`)) === 1 && (await count(`${S2} .ra-custom [data-a="custom-add"]`)) === 1);
    await shot('d-custom');
    await setInput(`${S2} .ra-custom [data-c="name"]`, '剣');
    await setSel(`${S2} .ra-custom [data-c="bone"]`, 'handR');
    await click(`${S2} .ra-custom [data-a="custom-add"]`);
    await sleep(200);
    const c3 = await ch();
    check('自由なパーツが 1 つ・未割り当て 0', c3.custom === 1 && c3.loose === 0, `${c3.custom} ${c3.loose}`);
    check('一覧に「剣」が出る', await ev(`[...document.querySelectorAll('${S2} .ra-prow .ra-name')].some((e) => e.textContent === '剣')`));
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で戻る', (await ch()).custom === 0 && (await ch()).loose === 1);
    await click(`${S2} [data-a="loose-del"]`);
    await sleep(150);
    check('× で消せる', (await ch()).loose === 0);
  });

  await step_('e', '一覧（8 行・スクロール・行の操作）', async () => {
    await sample();
    await step(2);
    const n = await count(`${S2} .ra-prow`);
    check('絵のある行が並ぶ（8 行より多い）', n > 8, String(n));
    const l = await rect(`${S2} [data-r="parts"]`);
    const sc = await ev(`(() => { const e = document.querySelector('${S2} [data-r="parts"]'); return { sh: e.scrollHeight, ch: e.clientHeight, oy: getComputedStyle(e).overflowY }; })()`);
    check('一覧は 8 行（288 px 前後）で止まる', l.h >= 8 * 36 - 2 && l.h <= 8 * 36 + 4 && sc.sh > sc.ch && sc.oy === 'auto', `${l.h} ${JSON.stringify(sc)}`);
    const rh = await rect(`${S2} .ra-prow`);
    check('行の高さ 36', Math.abs(rh.h - 36) < 1.5, String(rh.h));
    const small = await rect(`${S2} .ra-prow img`);
    check('小さな絵 28 px 以内', small && small.w <= 28.5 && small.h <= 28.5, JSON.stringify(small));
    check('名前の左に組の 1 字', await ev(`[...document.querySelectorAll('${S2} .ra-g')].map((e) => e.textContent).every((s) => [...s].length === 1 && '頭顔髪胴腕脚他'.includes(s))`));
    await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = 99999; true`);
    check('その場でスクロールできる', (await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop`)) > 0);
    await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = 0; true`);
    const slots0 = await rowSlots();
    await click(`${S2} .ra-prow:nth-child(3)`);
    check('行を押すと selectedSlot が変わる', (await ev(`${DBG}.store.view.selectedSlot`)) === slots0[2] && (await ev(`document.querySelector('${S2} .ra-prow:nth-child(3)').getAttribute('aria-selected')`)) === 'true');
    const last = slots0[slots0.length - 1];
    await ev(`${DBG}.store.setView({ selectedSlot: ${JSON.stringify(last)} }); true`);
    await sleep(200);
    const lr = await rect(`${S2} .ra-prow[data-slot="${last}"]`);
    const lb = await rect(`${S2} [data-r="parts"]`);
    check('外から選ぶと、その行が見える位置へ', lr.y >= lb.y - 1 && lr.b <= lb.b + 1, `${lr.y}-${lr.b} / ${lb.y}-${lb.b}`);
    await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = 0; true`);
    await menuPick(`${S2} .ra-prow:nth-child(2) [data-a="row-menu"]`, '手前へ');
    const s1 = await rowSlots();
    check('手前へ: 1 つ上と入れ替わる', s1[0] === slots0[1] && s1[1] === slots0[0], `${s1.slice(0, 2)} / ${slots0.slice(0, 2)}`);
    check('履歴に「手前へ」', (await ev(`${DBG}.store.undoLabel`)) === '手前へ');
    await menuPick(`${S2} .ra-prow:nth-child(1) [data-a="row-menu"]`, '奥へ');
    check('奥へ: 戻る', (await rowSlots()).slice(0, 2).join() === slots0.slice(0, 2).join());
    await ctrlZ(); await ctrlZ(); await sleep(200);
    check('元に戻す 2 回', !(await undoDepth()));
    await click(`${S2} .ra-prow:nth-child(1) [data-a="row-menu"]`);
    check('先頭の「手前へ」は選べない', await ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].find((b) => b.textContent === '手前へ').disabled`));
    await pressKey('Escape', 'Escape', 27);
    await sleep(150);
    check('Esc でメニューが閉じる', (await count('.ra-menu')) === 0);
    const rowsBefore = (await rowSlots()).length;
    const mover = slots0.find((s) => s !== 'headAcc');
    await menuPick(`${S2} .ra-prow[data-slot="${mover}"] [data-a="row-menu"]`, '別のスロットへ…');
    await waitFor(`!!document.querySelector('.ra-menu')`, 3000, '移し先のメニュー');
    await sleep(200);
    check('移し先のメニューに、今のスロットは選べない', await ev(`[...document.querySelectorAll('.ra-menu .ra-mi')].filter((b) => b.disabled).length >= 1`));
    await ev(`(() => { const b = [...document.querySelectorAll('.ra-menu .ra-mi')].find((x) => x.textContent.endsWith('頭の飾り')); b.click(); return true; })()`);
    await sleep(250);
    check('別のスロットへ移る', (await ev(`!!${DBG}.store.character.slots.headAcc`)) && !(await ev(`!!${DBG}.store.character.slots[${JSON.stringify(mover)}]`)) && (await ev(`${DBG}.store.view.selectedSlot`)) === 'headAcc');
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で戻る', (await rowSlots()).length === rowsBefore && (await ev(`!!${DBG}.store.character.slots[${JSON.stringify(mover)}]`)));
    await menuPick(`${S2} .ra-prow[data-slot="${mover}"] [data-a="row-menu"]`, '未割り当てへ戻す');
    const cc = await ch();
    check('未割り当てへ戻す: 未割り当てが増え、行が減る', cc.loose >= 1 && (await rowSlots()).length === rowsBefore - 1, `${cc.loose}`);
    check('未割り当ての表が出る', (await count(`${S2} .ra-lrow`)) === cc.loose);
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で戻る（未割り当て 0）', (await ch()).loose === 0 && (await rowSlots()).length === rowsBefore);
    await menuPick(`${S2} .ra-prow[data-slot="${mover}"] [data-a="row-menu"]`, '消す');
    check('消す: 行が減る・未割り当ても増えない', (await rowSlots()).length === rowsBefore - 1 && (await ch()).loose === 0);
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で戻る', (await rowSlots()).length === rowsBefore);
    check('バリエーションが 2 つ以上の行に数の札', await ev(`(() => { const c = ${DBG}.store.character; const multi = Object.keys(c.slots).filter((k) => c.slots[k].variants.length >= 2); return multi.every((k) => document.querySelector('${S2} .ra-prow[data-slot="' + k + '"] .ra-badge')); })()`));
    const gaps = await ev(`(() => { const root = document.querySelector('${S2} .ra-root'); const body = root.querySelector('[data-r="body"]'); const out = []; for (const e of body.querySelectorAll('.ra-block, .ra-pose, .ra-joint, .ra-details, .ra-note:not([data-r="msg"])')) { if (e.offsetParent === null) continue; let p = e.previousElementSibling; while (p && p.hidden) p = p.previousElementSibling; if (!p) continue; out.push(e.className.split(' ')[0] + ':' + Math.round(e.getBoundingClientRect().top - p.getBoundingClientRect().bottom)); } return out; })()`);
    check('見出しなどの上の間が 8 px 以上（ボタンが折り返しても）', gaps.length >= 4 && gaps.every((g) => Number(g.split(':')[1]) >= 8), gaps.join(' '));
    await shot('e-list');
  });

  await step_('f', '関節を合わせ直す・分ける・埋める（1 手・Ctrl+Z）', async () => {
    await sample();
    await step(2);
    const hist = () => ev(`${DBG}.store.undoLabel`);
    const ready = () => waitFor(`!document.querySelector('${S2}').hasAttribute('aria-busy') && !document.querySelector('${S2} [data-op="fit"]').disabled`, 30000, 'ボタンが戻る');
    check('4 つのボタン', (await ev(`[...document.querySelectorAll('${S2} .ra-tools .btn')].map((b) => b.textContent).join('|')`)) === '関節を合わせ直す|ひじ・ひざで分ける|隠れた所を埋める|AI で描き足す');
    check('分けられる物が無ければ「分ける」は選べない', await ev(`document.querySelector('${S2} [data-op="split"]').disabled`));
    const j0 = JSON.stringify((await ch()).joints);
    check('処理中はボタンが選べない', await ev(`(() => { const b = document.querySelector('${S2} [data-op="fit"]'); b.click(); return b.disabled; })()`));
    await waitFor(`${DBG}.store.canUndo`, 30000, '関節の合わせ直し');
    await ready();
    check('合わせ直しが 1 手として積まれる', (await hist()) === '関節を合わせ直す');
    check('返ってきた知らせが 1 行で出る', !(await ev(`document.querySelector('${S2} [data-r="msg"]').hidden`)), await text(`${S2} [data-r="msg"]`));
    await ctrlZ(); await sleep(250);
    check('Ctrl+Z で戻る', JSON.stringify((await ch()).joints) === j0 && !(await undoDepth()));
    await ev(`(() => { const s = ${DBG}.store; const c = s.character; const slots = { ...c.slots }; for (const k of ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR']) delete slots[k]; s.commit({ ...c, slots }, '下を消す'); return true; })()`);
    await sleep(200);
    const n0 = (await ch()).slots;
    check('上だけになると「分ける」を選べる', !(await ev(`document.querySelector('${S2} [data-op="split"]').disabled`)));
    await click(`${S2} [data-op="split"]`);
    await waitFor(`${DBG}.store.undoLabel === 'ひじ・ひざで分ける'`, 30000, '分ける');
    await ready();
    const n1 = (await ch()).slots;
    check('分けると下のスロットが増える', n1 > n0, `${n0} -> ${n1}`);
    check('分けた後は「分ける」が選べない', await ev(`document.querySelector('${S2} [data-op="split"]').disabled`));
    await ctrlZ(); await sleep(250);
    check('Ctrl+Z で戻る', (await ch()).slots === n0 && (await hist()) === '下を消す');
    await ctrlZ(); await sleep(200);
    await click(`${S2} [data-op="fill"]`);
    await sleep(300);
    await ready();
    const lab = await hist();
    check('埋める: 終わって知らせが出る', !(await ev(`document.querySelector('${S2} [data-r="msg"]').hidden`)), `履歴=${lab} / ${await text(`${S2} [data-r="msg"]`)}`);
    if (lab === '隠れた所を埋める') { await ctrlZ(); await sleep(200); check('埋めるを Ctrl+Z で戻す', !(await undoDepth())); }
    else console.log('      [info] 人形は隠れた所が無く、埋めても変わらないので履歴は積まれない');
    await shot('f-ops');
  });

  await step_('g', '姿勢を素体に寄せる・関節の数値', async () => {
    await sample();
    await step(2);
    check('既定 100%', (await ev(`document.querySelector('${S2} [data-r="pose"]').value`)) === '100' && (await text(`${S2} [data-r="pose-out"]`)) === '100%');
    await setInput(`${S2} [data-r="pose"]`, 50);
    await sleep(150);
    check('50% → poseMatch 0.5・1 手', (await ch()).pose === 0.5 && (await ev(`${DBG}.store.undoLabel`)) === '姿勢を素体に寄せる' && (await text(`${S2} [data-r="pose-out"]`)) === '50%');
    await ctrlZ(); await sleep(200);
    check('Ctrl+Z で 100% に戻る', (await ch()).pose === 1 && (await ev(`document.querySelector('${S2} [data-r="pose"]').value`)) === '100');
    check('関節を選ぶまで数値の欄は無い', await ev(`document.querySelector('${S2} [data-r="joint"]').hidden`));
    await ev(`${DBG}.store.setView({ selectedBone: 'handL' }); true`);
    await sleep(150);
    check('関節を選ぶと名前・x・y が出る', !(await ev(`document.querySelector('${S2} [data-r="joint"]').hidden`)) && (await text(`${S2} [data-r="jname"]`)) === '手（左）');
    const hx = (await ch()).joints.handL;
    check('数値が関節と同じ（四捨五入）', (await ev(`document.querySelector('${S2} [data-j="x"]').value`)) === String(Math.round(hx.x)));
    await setInput(`${S2} [data-j="x"]`, 321.4, ['change']);
    await setInput(`${S2} [data-j="y"]`, 400, ['change']);
    const hx2 = (await ch()).joints.handL;
    check('x・y を入れると関節が動く（1 px 刻み）', hx2.x === 321 && hx2.y === 400, JSON.stringify(hx2));
    await setInput(`${S2} [data-j="x"]`, 99999, ['change']);
    check('キャンバスの外へは出せない', (await ch()).joints.handL.x <= 600);
    const keep = (await ch()).joints.handL.x;
    await setInput(`${S2} [data-j="x"]`, 'abc', ['change']);
    check('数でなければ変わらない', (await ch()).joints.handL.x === keep);
    for (let i = 0; i < 4; i++) { await ctrlZ(); await sleep(80); }
    check('Ctrl+Z で元の位置', Math.abs((await ch()).joints.handL.x - hx.x) < 0.01);
    await ev(`${DBG}.store.setView({ selectedBone: null }); true`);
  });

  await step_('h', '自分の素体（保存 → ① → 残る → 書き出し・読み込み・消す）', async () => {
    await sample();
    await step(2);
    check('「素体として保存」は既定で閉じている', !(await ev(`document.querySelector('${S2} [data-r="save-t"]').open`)));
    await ev(`document.querySelector('${S2} [data-r="save-t"]').open = true; true`);
    check('名前の既定は「<キャラクター名>の素体」', (await ev(`document.querySelector('${S2} [data-r="tname"]').value`)).endsWith('の素体'));
    await setInput(`${S2} [data-r="tname"]`, 'テスト素体', ['input']);
    await click(`${S2} [data-a="save-t"]`);
    check('保存すると 1 行「素体に足しました」', !(await ev(`document.querySelector('${S2} [data-r="saved"]').hidden`)) && (await text(`${S2} [data-r="saved"]`)) === '素体に足しました');
    check('store に自分の素体が 1 つ', (await ev(`${DBG}.store.templates.filter((t) => !t.builtin).length`)) === 1);
    await clearChar();
    await step(1);
    check('① に行が出る', (await count(`${S1} .ra-urow`)) === 1 && (await text(`${S1} .ra-urow .ra-uname`)) === 'テスト素体');
    const ur = await rect(`${S1} .ra-urow`);
    check('行の高さ 32', Math.abs(ur.h - 32) < 1.5, String(ur.h));
    await click(`${S1} .ra-urow .ra-uname`);
    check('行を押すと素体が替わる', (await ev(`${DBG}.store.template.id`)).startsWith('user-') && (await text(`${S1} .rig-sec-status`)) === 'テスト素体');
    await shot('h-user');
    await reload();
    await openRig();
    check('ページを開き直しても残る', (await count(`${S1} .ra-urow`)) === 1);
    await ev(`window.__dl = null; true`);
    await menuPick(`${S1} .ra-urow [data-a="user-menu"]`, 'JSON で書き出す');
    const d = await downloaded();
    const tj = JSON.parse(d.buf.toString('utf8'));
    check('JSON で書き出す', d.name === 'テスト素体.json' && tj.name === 'テスト素体' && String(tj.id).startsWith('user-') && !!tj.joints?.head, d.name);
    await menuPick(`${S1} .ra-urow [data-a="user-menu"]`, '消す');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '確かめ');
    await click(`dialog.rig-confirm [data-v="yes"]`);
    await sleep(250);
    check('消すと行が無くなる', (await count(`${S1} .ra-urow`)) === 0 && (await ev(`${DBG}.store.templates.filter((t) => !t.builtin).length`)) === 0, `行 ${await count(`${S1} .ra-urow`)} / store ${await ev(`${DBG}.store.templates.filter((t) => !t.builtin).length`)}`);
    await pick('テスト素体.json', d.buf);
    await click(`${S1} [data-a="load-template"]`);
    await waitFor(`document.querySelectorAll('${S1} .ra-urow').length === 1`, 5000, '読み込み');
    check('「素体を読み込む…」で戻る', (await text(`${S1} .ra-urow .ra-uname`)) === 'テスト素体');
    await pick('bad.json', Buffer.from('{ なにか'));
    await click(`${S1} [data-a="load-template"]`);
    await waitFor(`!document.querySelector('${S1} .rig-err').hidden`, 5000, '失敗の 1 行');
    check('壊れた JSON は 1 行で知らせる', (await text(`${S1} .rig-err`)).length > 0, await text(`${S1} .rig-err`));
    await ev(`${DBG}.store.setTemplate('front-standard'); true`);
    await sample();
    await step(1);
    check('キャラクターが居る間は自分の素体も選べない', await ev(`document.querySelector('${S1} .ra-urow').getAttribute('aria-disabled') === 'true'`));
    await clearChar();
    await menuPick(`${S1} .ra-urow [data-a="user-menu"]`, '消す');
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 3000, '確かめ');
    await click(`dialog.rig-confirm [data-v="yes"]`);
    await sleep(200);
  });

  await step_('i', '5 つの幅 × ライト／ダーク（はみ出し・横スクロールなし）', async () => {
    await sample();
    await ev(`(() => { const s = ${DBG}.store; let c = s.character; const take = (k) => { const v = c.slots[k].variants[0]; const rest = c.slots[k].variants.slice(1); const slots = { ...c.slots }; if (rest.length) slots[k] = { ...c.slots[k], variants: rest, active: 0 }; else delete slots[k]; c = { ...c, slots, loose: [...c.loose, { ...v, name: '長い名前のレイヤー　とても長い名前のレイヤー' }] }; }; take('handL'); take('eyeR'); s.commit(c, 'loose'); s.setView({ selectedBone: 'handR', selectedSlot: 'body' }); return true; })()`);
    await step(2);
    await ev(`document.querySelector('${S2} [data-r="save-t"]').open = true; true`);
    await setSel(`${S2} .ra-lrow select`, '__custom');
    await sleep(150);
    for (const dark of [false, true]) {
      for (const w of [1440, 1280, 1000, 760, 375]) {
        await setSize(w, 900, dark);
        await sleep(250);
        for (const st of [1, 2]) {
          await step(st);
          if (st === 1) await ev(`document.querySelector('${S1} .ra-details').open = true; true`);
          await sleep(150);
          const m = await ev(`(() => {
            const sc = document.querySelector('.inspector-scroll');
            const root = document.querySelector('.rig-sec[data-step="${st}"] .ra-root');
            const sr = sc.getBoundingClientRect();
            const over = [...root.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden' && (r.right > sr.right + 1 || r.left < sr.left - 1) && !e.closest('.ra-list') && !e.closest('.ra-users'); }).map((e) => e.className || e.tagName).slice(0, 5);
            const overList = [...root.querySelectorAll('.ra-list, .ra-users')].filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => l.dataset.r || l.className);
            const bad = (e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible';
            const wide = [...sc.querySelectorAll('*:not(.help-pop)')].filter((e) => bad(e) && ![...e.children].some(bad)).map((e) => (typeof e.className === 'string' ? e.className : e.tagName) + '[' + e.textContent.trim().slice(0, 12) + ']:' + e.scrollWidth + '/' + e.clientWidth + ' ' + getComputedStyle(e).flex + ' w=' + getComputedStyle(e).width + ' ' + getComputedStyle(e).paddingLeft + ' pd=' + getComputedStyle(e.parentElement).display + ' pw=' + e.parentElement.clientWidth).slice(0, 6);
            return { wide, sw: sc.scrollWidth, cw: sc.clientWidth, doc: document.documentElement.scrollWidth <= document.documentElement.clientWidth, over, overList };
          })()`);
          check(`${w}px ${dark ? 'ダーク' : 'ライト'} 段 ${st}: 横にはみ出さない`, m.sw <= m.cw && m.doc && m.over.length === 0 && m.overList.length === 0, JSON.stringify(m));
          if (st === 1) await ev(`document.querySelector('${S1} .ra-details').open = false; true`);
          await shot(`i-${w}-${dark ? 'dark' : 'light'}-s${st}`);
        }
      }
    }
    await setSize(1280, 800, false);
  });

  await step_('k', 'レビュー指摘 1〜4（選んだ行が窓の中・名前の幅・押せる範囲・段の末尾の余白）', async () => {
    await sample();
    await step(2);
    const inWin = (slot) => ev(`(() => { const l = document.querySelector('${S2} [data-r="parts"]').getBoundingClientRect(); const r = document.querySelector('${S2} .ra-prow[data-slot="${slot}"]')?.getBoundingClientRect(); return r ? { ok: r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5, r: [Math.round(r.top), Math.round(r.bottom)], l: [Math.round(l.top), Math.round(l.bottom)] } : null; })()`);
    const slots = await rowSlots();
    for (const sl of ['body', 'hairFront', slots[slots.length - 1], slots[Math.floor(slots.length / 2)]]) {
      await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = ${sl === 'hairFront' ? 99999 : 0}; ${DBG}.store.setView({ selectedSlot: null }); true`);
      await ev(`${DBG}.store.setView({ selectedSlot: ${JSON.stringify(sl)} }); true`);
      await sleep(150);
      const w = await inWin(sl);
      check(`1: ステージから「${sl}」を選ぶと、その行が窓の中に完全に入る`, !!w && w.ok, JSON.stringify(w));
    }
    await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = 40; ${DBG}.store.setView({ selectedSlot: null }); true`);
    const visible = await ev(`(() => { const l = document.querySelector('${S2} [data-r="parts"]').getBoundingClientRect(); const r = [...document.querySelectorAll('${S2} .ra-prow')].find((x) => { const b = x.getBoundingClientRect(); return b.top >= l.top && b.bottom <= l.bottom; }); return r.dataset.slot; })()`);
    await ev(`${DBG}.store.setView({ selectedSlot: ${JSON.stringify(visible)} }); true`);
    await sleep(150);
    check('1: 窓の中にある行を選んでも動かさない', (await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop`)) === 40);
    // 3: 押せる範囲
    await ev(`document.querySelector('${S2} [data-r="parts"]').scrollTop = 0; true`);
    const hit = await ev(`(() => { const b = document.querySelector('${S2} .ra-prow .ra-ibtn'); const r = b.getBoundingClientRect(); const cx = r.x + r.width / 2, cy = r.y + r.height / 2; const on = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === b || b.contains(e)); }; return { w: r.width, h: r.height, in15: on(cx - 15, cy) && on(cx + 15, cy) && on(cx, cy - 15) && on(cx, cy + 15), out17: !on(cx - 17.5, cy) && !on(cx, cy - 17.5) }; })()`);
    check('3: `…` は見た目 26×26・押せる範囲は 32×32（外 17 px は別の物）', hit.w === 26 && hit.h === 26 && hit.in15 && hit.out17, JSON.stringify(hit));
    // 2: 名前の幅
    await ev(`(() => { const s = ${DBG}.store; let c = s.character; const take = (k) => { const v = c.slots[k].variants[0]; const rest = c.slots[k].variants.slice(1); const slots = { ...c.slots }; if (rest.length) slots[k] = { ...c.slots[k], variants: rest, active: 0 }; else delete slots[k]; c = { ...c, slots, loose: [...c.loose, { ...v, name: 'とても長い名前のレイヤー' }] }; }; for (const k of ['handL', 'eyeR', 'handR', 'footL', 'footR']) take(k); s.commit(c, 'loose'); return true; })()`);
    for (const w of [1000, 1280, 1440]) {
      await setSize(w, 900, false);
      await sleep(300);
      const m = await ev(`(() => { const n = document.querySelector('${S2} .ra-lrow .ra-name').getBoundingClientRect().width; const l = document.querySelector('${S2} [data-r="loose"]'); return { n: Math.round(n), lh: l.clientHeight, sh: l.scrollHeight, rows: l.querySelectorAll('.ra-lrow').length, sel: Math.round(document.querySelector('${S2} .ra-lrow .ra-sel').getBoundingClientRect().width) }; })()`);
      check(`2: ${w}px 未割り当ての名前の幅が 96 px 以上`, m.n >= 96, JSON.stringify(m));
      check(`2: ${w}px 未割り当ての一覧は 4 行ぶん（146 px）で止まってスクロール`, m.lh <= 4 * 36 + 2 && m.sh > m.lh && m.rows === 5, JSON.stringify(m));
      if (w === 1000) await shot('k-loose-1000');
    }
    await setSize(1280, 800, false);
    // 4: 末尾の余白
    await sleep(200);
    const gapOf = (n) => ev(`(() => { const sec = document.querySelector('.rig-sec[data-step="${n}"]'); const next = sec.nextElementSibling; const kids = [...sec.querySelector('.ra-root').children].filter((e) => e.offsetParent !== null); const last = kids[kids.length - 1]; return Math.round((next.getBoundingClientRect().top - last.getBoundingClientRect().bottom) * 10) / 10; })()`);
    await step(1);
    const g1 = await gapOf(1);
    await step(2);
    const g2 = await gapOf(2);
    check('4: ① ② の末尾から次の段までの余白が同じ・20 px 以下', Math.abs(g1 - g2) <= 1 && g1 <= 20 && g2 <= 20, `① ${g1} / ② ${g2}`);
  });

  await step_('j', 'コンソールのエラー 0', async () => {
    // 繋がらない AI サーバ（わざと向けた 5184）への死活確認の失敗は、この画面とは関係ないので数えない。
    const real = consoleErrors.filter((m) => !m.includes('127.0.0.1:5184'));
    check('エラー 0', real.length === 0, real.slice(0, 5).join(' / '));
  });

  console.log('\n==== まとめ ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(`検査 ${checks} 件・失敗 ${failed} 件`);
  exitCode = failed ? 1 : 0;
} catch (e) { console.error(e); exitCode = 1; }
await cleanup();
process.exit(exitCode);
