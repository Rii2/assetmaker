// ワークスペースの間の受け渡し（保存して開き直さずに送る）の通し確認。Edge を CDP で動かす・Node 22 だけで動く。PNG は sharp・PSD は画面（10 の worker）から作る。
//
//   node scripts/e2e-handoff.mjs --url http://127.0.0.1:5196/ --out-dir tests/out/e2e-handoff [--steps a,b,c,e]
//
// 手順: a 06 → 10「アニメで動かす」（編集した内容が渡る・ファイルの名前がキャラクターの名前・10 を編集していれば確かめる）/
//       b 開いている画像 → 10 のバリエーション「開いている画像を足す」（開いていなければ選べない・同じ比は大きさを合わせて同じ位置・違う比は今の絵の中心）/
//       c 10 → 06「レイヤーで開く」（画像が無ければそのまま・あれば確かめる・キャラクターは 10 に残る・開いた物をまた 10 へ送れる）/
//       e 09 の結果 →「開く」（作業画像）「レイヤーで開く」（ZIP・フォルダ・ファイルが消されていたとき）/ z コンソールのエラー 0
// URL には ?e2e=1 を自動で足す。AI サーバは使わない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5196/', out: join(tmpdir(), 'e2e-handoff'), steps: null };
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
async function setFile(sel, path) {
  const doc = await send('DOM.getDocument', { depth: 0 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [path] });
}
const DBG = 'window.__am.rig.debug';
const L = '#layers-panel', B = '#batch-stage', P = '#batch-panel';
const wsNow = () => ev(`document.getElementById('app').dataset.ws`);
const waitWs = (name, ms = 30000) => waitFor(`document.getElementById('app').dataset.ws === '${name}'`, ms, `${name} へ移る`);
const fileName = () => text('#file-name');
const toastText = () => ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent.replace(/\\u00a0/g, ' ')`);
const layerRows = () => count('.ly-row:not([hidden])');
async function openRig() {
  await gotoWs('rig');
  await waitFor(`!!window.__am?.rig?.debug && !!document.querySelector('.rig-sec[data-step="1"] .ra-root')`, 15000, '10 アニメの画面');
}
/** 10 の人形を入れる（前の人形は確かめずに消す）。 */
async function sample() {
  await ev(`(${DBG}.store.load(null), ${DBG}.store.setTemplate('front-standard'), true)`);
  await ev(`${DBG}.actions.loadSample().then(() => true)`);
  await waitFor(`!!${DBG}.store.character`, 15000, 'サンプル');
  await sleep(200);
}
const ch = () => ev(`(() => { const c = ${DBG}.store.character; return c ? { name: c.name, slots: Object.keys(c.slots).sort(), loose: c.loose.length, w: c.width, h: c.height } : null; })()`);
/** 名前を変えて「編集している」にする。 */
async function renameChar(name) {
  await click('.rig-name');
  await ev(`(() => { const i = document.querySelector('.rig-name-in'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
  await waitFor(`${DBG}.store.character?.name === ${JSON.stringify(name)}`, 3000, '名前が変わる');
}
/** 今のキャラクターを PSD にして、試験用のファイルにする。 */
async function writeCharPsd(name) {
  const b64 = await ev(`(async () => { const d = ${DBG}; const job = { kind: 'psd', animIds: [], skinIds: [], fps: 12, scale: 1, padding: 2, background: null, flipX: false, auto: { breath: 1, blink: 1, sway: 1 }, sheetLayout: 'per-anim', maxSheet: 4096 }; const r = await d.request({ type: 'export', job, character: d.store.character, template: d.store.template, animations: [] }).promise; const u = r.files[0].data; let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`);
  const p = join(opt.out, name);
  writeFileSync(p, Buffer.from(b64, 'base64'));
  return p;
}
/** 透明な紙に、赤い四角を 1 つ置いた PNG。 */
async function writeBoxPng(name, w, h, box) {
  const px = Buffer.alloc(w * h * 4);
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) px.set([220, 40, 40, 255], (y * w + x) * 4);
  const p = join(opt.out, name);
  await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toFile(p);
  return p;
}
const dlgOpen = (cls) => `!!document.querySelector('dialog.${cls}[open]')`;
const answer = async (cls, v) => { await click(`dialog.${cls}[open] [data-v="${v}"]`); await sleep(200); };
/** 「…」のメニューの項目を押す。 */
async function rigMenu(label) {
  await click('.rig-more');
  await waitFor(`!document.querySelector('.rig-menu').hidden`, 3000, '10 のメニュー');
  await ev(`(() => { const b = [...document.querySelectorAll('.rig-menu .rig-mi')].find((x) => x.textContent === ${JSON.stringify(label)}); if (!b) throw new Error('項目が無い: ' + ${JSON.stringify(label)}); if (b.disabled) throw new Error('選べない: ' + ${JSON.stringify(label)}); b.click(); return true; })()`);
}
const TO_RIG = `${L} [data-act="to-rig"]`;
async function pressToRig() {
  await ev(`document.querySelector('${L} [data-r="savebox"]').open = true; true`);
  await waitFor(`!document.querySelector('${TO_RIG}').disabled`, 10000, '「動きへ送る」が押せる');
  await click(TO_RIG);
}
const stageOverflow = () => ev(`[...document.querySelectorAll('#batch-stage .bt-scroll, .inspector-scroll')].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth).map((e) => e.className + ' ' + e.scrollWidth + '/' + e.clientWidth)`);

// ================================================================================================
await connect();
let exitCode = 0;
try {
  await step_('a', '06 → 10「アニメで動かす」', async () => {
    await open();
    await openRig();
    await sample();
    const before = await ch();
    const psd = await writeCharPsd('hero.psd');
    await setFile('#file-input', psd);
    await waitFor(`document.getElementById('app').dataset.state === 'loaded' && document.querySelectorAll('.ly-row').length > 10`, 60000, 'PSD の読み込み');
    await gotoWs('layers');
    const b = await ev(`(() => { const s = document.querySelector('${L} [data-act="save-psd"]'); const b = s.nextElementSibling; return { act: b.dataset.act, text: b.textContent, cls: b.className, same: b.className === s.className, off: b.disabled }; })()`);
    check('「編集した PSD を保存」のすぐ下に、同じ見た目の「アニメで動かす」・押せる', b.act === 'to-rig' && b.text === 'アニメで動かす' && b.same && !b.off, JSON.stringify(b));
    await ev(`document.querySelector('${L} [data-r="savebox"]').open = true; true`);
    await sleep(300);
    check('設定欄に横スクロールが出ない', (await stageOverflow()).length === 0, (await stageOverflow()).join());
    await shot('a1-button');
    // 編集した内容（グループ「前髪」を消す）が渡る
    await ev(`(() => { const r = [...document.querySelectorAll('.ly-row')].find((x) => x.getAttribute('aria-level') === '1' && x.querySelector('.ly-name').textContent === '前髪'); if (!r) throw new Error('グループ「前髪」が無い'); r.querySelector('.ly-del').click(); return true; })()`);
    await pressToRig(); // 消した直後でも、溜めた変更を送ってから PSD を作る
    await waitWs('rig');
    await waitFor(`${DBG}.store.character?.name === 'hero'`, 30000, 'PSD の取り込み');
    const after = await ch();
    check('編集していない 10 へは確かめずに入る・名前は「hero」（-edited が付かない）', after.name === 'hero' && !(await ev(dlgOpen('rig-confirm'))), after.name);
    const lost = before.slots.filter((s) => !after.slots.includes(s));
    check('06 で消したグループ（前髪）だけが無い・ほかのスロットは同じ', lost.length === 1 && after.slots.length === before.slots.length - 1 && after.loose === 0, `無い物 ${lost.join()}・未割り当て ${after.loose}`);
    check('キャンバスの大きさが同じ', after.w === before.w && after.h === before.h, `${after.w}×${after.h}`);
    await shot('a2-in-rig');
    // 10 を編集していれば確かめる
    await renameChar('直した子');
    await gotoWs('layers');
    check('06 の PSD は開いたまま', (await layerRows()) > 10 && (await fileName()) === 'hero.psd', await fileName());
    await pressToRig();
    await waitFor(dlgOpen('rig-confirm'), 30000, '入れ替えの確かめ');
    check('確かめの文（10 で PSD を開いたときと同じ）', /今のキャラクターを入れ替えますか/.test(await text('dialog.rig-confirm p')), await text('dialog.rig-confirm p'));
    const ways = await ev(`[...document.querySelectorAll('dialog.rig-confirm button')].map((b) => b.dataset.v + ':' + b.textContent + (b === document.activeElement ? '*' : '')).join()`);
    check('選び方は 3 つ（初めのフォーカスは「絵だけ差し替える」）', ways === 'no:やめる,yes:新しく取り込む,art:絵だけ差し替える*', ways);
    await answer('rig-confirm', 'no');
    check('「やめる」なら 10 のキャラクターは変わらない', (await ch()).name === '直した子');
    await gotoWs('layers');
    await pressToRig();
    await waitFor(dlgOpen('rig-confirm'), 30000, '入れ替えの確かめ');
    await answer('rig-confirm', 'yes');
    await waitFor(`${DBG}.store.character?.name === 'hero'`, 30000, '入れ替わる');
    check('「新しく取り込む」で入れ替わる', true);
    await gotoWs('layers');
    check('送り終わったらボタンは元の文字に戻る', (await text(TO_RIG)) === 'アニメで動かす' && !(await ev(`document.querySelector('${TO_RIG}').disabled`)));
  });

  await step_('b', '開いている画像 → 10 のバリエーション', async () => {
    await open();
    await openRig();
    await sample();
    await ev(`${DBG}.store.setView({ step: 3 }); true`);
    await ev(`document.querySelector('.rm-fold[data-fold="var"]').open = true; true`); // 「バリエーション」は、初めは畳んである
    const SLOT = 'mouth';
    await ev(`(() => { const r = [...document.querySelectorAll('.rm-vrow')].find((x) => x.querySelector('.rm-vname').textContent === '口'); if (!r) throw new Error('行「口」が無い'); r.click(); return true; })()`);
    const BTN = '.rm-vpanel [data-act="add-open"]';
    await waitFor(`!!document.querySelector('${BTN}')`, 3000, '行が開く');
    const variants = () => ev(`(() => { const s = ${DBG}.store.character.slots.${SLOT}; return { active: s.active, list: s.variants.map((v) => ({ name: v.name, x: v.x, y: v.y, w: v.image.width, h: v.image.height })) }; })()`);
    const b0 = await ev(`(() => { const b = document.querySelector('${BTN}'); return { text: b.textContent, off: b.disabled, tip: b.dataset.tip, prev: b.previousElementSibling.textContent }; })()`);
    check('「＋ 絵を足す」の隣に「開いている画像を足す」・画像を開いていなければ選べず、理由が出る', b0.text === '開いている画像を足す' && b0.prev === '＋ 絵を足す' && b0.off && b0.tip === '画像を開くと使えます', JSON.stringify(b0));
    // キャンバス（600×900）の 2 倍・同じ比。四角は 2 倍の座標で (400, 500) から 160×80
    await setFile('#file-input', await writeBoxPng('pose.png', 1200, 1800, { x: 400, y: 500, w: 160, h: 80 }));
    await waitFor(`!document.querySelector('${BTN}').disabled`, 30000, '画像を開くと選べるようになる');
    check('10 にいるまま画像を開いても、開き直さずに選べるようになる', (await wsNow()) === 'rig' && (await count('.rm-vpanel')) === 1, await wsNow());
    await shot('b1-button');
    check('設定欄に横スクロールが出ない', (await stageOverflow()).length === 0, (await stageOverflow()).join());
    const v0 = await variants();
    await click(BTN);
    await waitFor(`${DBG}.store.character.slots.${SLOT}.variants.length === ${v0.list.length + 1}`, 15000, 'バリエーションが増える');
    const v1 = await variants();
    const got = v1.list[v1.list.length - 1];
    const near = (a, b, d) => Math.abs(a - b) <= d;
    check('足した絵を選ぶ・名前は画像の名前（拡張子なし）', v1.active === v1.list.length - 1 && got.name === 'pose', JSON.stringify(got));
    check('同じ比の画像は、キャンバスの大きさに合わせて同じ位置に入る（半分の座標 200, 250・80×40）', near(got.x, 200, 2) && near(got.y, 250, 2) && near(got.w, 80, 4) && near(got.h, 40, 4), JSON.stringify(got));
    check('1 手で戻せる（「絵を足す」）', (await ev(`${DBG}.store.undoLabel`)) === '絵を足す');
    check('開いている画像は変わらない（1200×1800 のまま）', await ev(`(() => { const w = window.__am.stageApi.getWorkingImage(); return w.image.width === 1200 && w.image.height === 1800 && w.image.data.length === 1200 * 1800 * 4; })()`));
    check('進みの帯は残らない', !(await ev(`window.__am.rig.isBusy()`)));
    await ev(`${DBG}.store.undo(); true`);
    // 違う比: 手で足した PNG と同じ（今の絵の中心に、元の大きさのまま）
    await setFile('#file-input', await writeBoxPng('mark.png', 300, 300, { x: 10, y: 20, w: 40, h: 30 }));
    await waitFor(`window.__am.stageApi.getWorkingImage()?.name === 'mark.png'`, 30000, '別の画像');
    const v2 = await variants();
    const cur = v2.list[Math.max(0, v2.active)];
    await click(BTN);
    await waitFor(`${DBG}.store.character.slots.${SLOT}.variants.length === ${v2.list.length + 1}`, 15000, 'バリエーションが増える');
    const got2 = (await variants()).list.at(-1);
    check('違う比の画像は、大きさを変えずに今の絵の中心へ', got2.w === 40 && got2.h === 30 && near(got2.x + 20, cur.x + cur.w / 2, 1) && near(got2.y + 15, cur.y + cur.h / 2, 1), `${JSON.stringify(got2)} / 今の絵 ${JSON.stringify(cur)}`);
    await shot('b2-added');
  });

  await step_('c', '10 → 06「レイヤーで開く」', async () => {
    await open();
    await openRig();
    await sample();
    await renameChar('ミナ');
    const before = await ch();
    await rigMenu('レイヤーで開く');
    await waitWs('layers', 60000);
    check('画像を開いていなければ、確かめずに レイヤーで開く', !(await ev(dlgOpen('rig-confirm'))) && (await fileName()) === 'ミナ.psd', await fileName());
    const groups = await ev(`[...document.querySelectorAll('.ly-row')].filter((r) => r.getAttribute('aria-level') === '1').map((r) => r.querySelector('.ly-name').textContent)`);
    check('スロットごとのグループが並ぶ', groups.length === before.slots.length && groups.includes('口') && groups.includes('胴体'), `${groups.length} / ${before.slots.length}`);
    await shot('c1-layers');
    await gotoWs('rig');
    check('キャラクターは 10 に残る（編集した印も）', (await ch()).name === 'ミナ' && (await ev(`${DBG}.store.canUndo`)));
    // 画像を開いているときは確かめる
    await rigMenu('レイヤーで開く');
    await waitFor(dlgOpen('rig-confirm'), 5000, '確かめ');
    check('画像を開いていれば確かめる', (await text('dialog.rig-confirm p')) === '今の絵を閉じて、キャラクターを PSD として開きます', await text('dialog.rig-confirm p'));
    await answer('rig-confirm', 'no');
    check('「やめる」なら 10 のまま', (await wsNow()) === 'rig');
    await rigMenu('レイヤーで開く');
    await waitFor(dlgOpen('rig-confirm'), 5000, '確かめ');
    await answer('rig-confirm', 'yes');
    await waitWs('layers', 60000);
    await waitFor(`document.querySelectorAll('.ly-row').length > 10`, 30000, 'レイヤー');
    // そのまま 10 へ送り返せる（名前を変えて編集しているので確かめが出る）
    await pressToRig();
    await waitFor(dlgOpen('rig-confirm'), 30000, '入れ替えの確かめ');
    await answer('rig-confirm', 'yes');
    await waitFor(`!${DBG}.store.canUndo && !!${DBG}.store.character`, 30000, '取り込み直し');
    const back = await ch();
    check('06 から送り返すと、同じスロットのキャラクターになる', back.name === 'ミナ' && back.loose === 0 && back.slots.join() === before.slots.join(), `${back.name} ${back.slots.length} / ${before.slots.length}・未割り当て ${back.loose}`);
  });

  await step_('e', '09 の結果を開く（ZIP・フォルダ・消されたファイル）', async () => {
    const png = join(opt.out, 'pic.png');
    await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#f4efe6"/><circle cx="120" cy="90" r="60" fill="#d33a2f"/><rect x="20" y="120" width="60" height="40" fill="#1b2a52"/></svg>')).png().toFile(png);
    const stepSwitch = (k) => `${P} .bt-step[data-kind="${k}"] .bt-sw input`;
    const setSwitch = async (sel, on) => { if ((await ev(`document.querySelector(${JSON.stringify(sel)}).checked`)) !== on) await click(sel); };
    const outSwitch = (i) => `${P} .bt-out-sw:nth-child(${i + 1}) input`; // PNG・SVG・PSD
    const finished = `!document.querySelector('${B} [data-bt="foot-done"]').hidden && document.querySelector('${B} [data-bt="foot-run"]').hidden && [...document.querySelectorAll('${B} tbody tr')].every((r) => r.dataset.status === 'done')`;
    const setup = async (outs) => {
      await open();
      await gotoWs('batch');
      await waitFor(`!!document.querySelector('${P} [data-bta="go"]')`, 15000, '09 の画面');
      await setFile(`${B} [data-bt="in-files"]`, png);
      await waitFor(`document.querySelectorAll('${B} tbody tr').length === 1`, 5000, '1 枚足す');
      for (const k of ['restore', 'cutout', 'lineart', 'reduce', 'optimize']) await setSwitch(stepSwitch(k), false);
      await setSwitch(stepSwitch('vectorize'), outs[1] || outs[2]);
      for (let i = 0; i < 3; i++) await setSwitch(outSwitch(i), outs[i]);
    };
    const run = async () => { await click(`${P} [data-bta="go"]`); await sleep(300); await waitFor(finished, 90000, '一括の終わり'); };
    const buttons = () => ev(`[...document.querySelectorAll('${B} tbody .bt-open:not([hidden]) button')].map((b) => b.dataset.open + ':' + b.textContent)`);
    const OPEN = (kind) => `${B} tbody .bt-open [data-open="${kind}"]`;

    await setup([true, true, true]);
    check('走らせる前はボタンが無い', (await buttons()).length === 0);
    await run();
    check('完了した行に「開く」（PNG）と「レイヤーで開く」（PSD）', (await buttons()).join() === 'image:開く,layers:レイヤーで開く', (await buttons()).join());
    for (const [w, h] of [[1280, 800], [1000, 800], [800, 800], [375, 700]]) {
      await setSize(w, h);
      await sleep(250);
      const fit = await ev(`[...document.querySelectorAll('${B} tbody .bt-open button')].every((b) => { const r = b.getBoundingClientRect(), t = b.closest('td').getBoundingClientRect(); return r.width > 0 && r.left >= t.left - 0.5 && r.right <= t.right + 0.5 && r.bottom <= t.bottom + 0.5; })`);
      check(`${w}px: ボタンが欄からはみ出さない・横スクロールなし`, fit && (await stageOverflow()).length === 0, `${fit} ${(await stageOverflow()).join()}`);
    }
    await setSize(1280, 800);
    await shot('e1-buttons');
    // PNG: 画像を開いていないので確かめない
    await click(OPEN('image'));
    await waitWs('vector');
    check('「開く」: 確かめずに作業画像になり、04 へ移る', !(await ev(dlgOpen('bt-confirm'))) && (await fileName()) === 'pic-out.png' && (await ev(`(() => { const w = window.__am.stageApi.getWorkingImage(); return w.image.width === 240 && w.image.height === 180; })()`)), await fileName());
    await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化');
    check('開いた画像はそのままベクター化される', true);
    // PSD: 画像を開いているので確かめる
    await gotoWs('batch');
    check('09 へ戻っても結果とボタンが残る', (await buttons()).length === 2 && !(await ev(`document.querySelector('${B} [data-bta="zip"]').hidden`)));
    await click(OPEN('layers'));
    await waitFor(dlgOpen('bt-confirm'), 5000, '確かめ');
    check('画像を開いていれば確かめる', (await text('dialog.bt-confirm p')) === '今の絵を閉じて、pic-out.psd を開きます', await text('dialog.bt-confirm p'));
    await answer('bt-confirm', 'no');
    check('「やめる」なら 09 のまま・画像も変わらない', (await wsNow()) === 'batch' && (await fileName()) === 'pic-out.png');
    await click(OPEN('layers'));
    await waitFor(dlgOpen('bt-confirm'), 5000, '確かめ');
    await answer('bt-confirm', 'yes');
    await waitWs('layers', 60000);
    check('「レイヤーで開く」: レイヤーとして開く', (await fileName()) === 'pic-out.psd' && (await layerRows()) >= 1, `${await fileName()} ${await layerRows()} 行`);
    await shot('e2-layers');

    // フォルダへ書いたとき（選ぶ画面は出せないので、ブラウザの中の仮のフォルダを渡す）
    await setup([true, false, false]);
    await ev(`(async () => { const root = await navigator.storage.getDirectory(); try { await root.removeEntry('handoff-out', { recursive: true }); } catch { /* まだ無い */ } window.__dir = await root.getDirectoryHandle('handoff-out', { create: true }); window.showDirectoryPicker = async () => window.__dir; return true; })()`);
    await click(`${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="folder"]`);
    await click(`${P} [data-bta="pick-folder"]`);
    await waitFor(`document.querySelector('${P} [data-bts="folder-name"]').textContent === 'handoff-out'`, 5000, '保存先のフォルダ');
    await run();
    check('PNG だけなら「開く」だけ', (await buttons()).join() === 'image:開く', (await buttons()).join());
    await click(OPEN('image'));
    await waitWs('vector');
    check('フォルダに書いたファイルを読んで開く', (await fileName()) === 'pic-out.png' && (await ev(`window.__am.stageApi.getWorkingImage().image.width`)) === 240, await fileName());
    await gotoWs('batch');
    await ev(`window.__dir.removeEntry('pic-out.png').then(() => true)`);
    await click(OPEN('image'));
    await waitFor(`!document.getElementById('toast').hidden && /開けませんでした/.test(document.getElementById('toast').textContent)`, 5000, '失敗の知らせ');
    check('ファイルが消されていたら知らせるだけ（確かめも出さない・09 のまま・画像も変わらない）', /ファイルが見つかりません/.test(await toastText()) && !(await ev(dlgOpen('bt-confirm'))) && (await wsNow()) === 'batch' && (await fileName()) === 'pic-out.png', await toastText());
    await shot('e3-missing');
  });

  await step_('z', 'コンソールのエラー 0', async () => {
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
