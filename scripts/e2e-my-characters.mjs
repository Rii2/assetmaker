// 「この PC のキャラクター」（10 アニメ ① 素体・vite-my-characters.ts）の通し確認（Edge を CDP で動かす）。
//
//   npm run build && node scripts/e2e-my-characters.mjs [--out-dir tests/out/e2e-my-characters] [--port 5196]
//
// 置き場（ASSETMAKER_CHARACTERS）を一時のフォルダにした vite preview を、この通しが自分で起こす（e2e-all の共通の preview は使わない。
// --url は受け付けるだけ）。中の .amchar は、組み込みのサンプルを画面で保存して作る。
// 手順: a フォルダが空なら欄が出ない ／ b 置くと、① を開き直した時に出る（並び・絵・名前）／ c 375・768・1440 × 明暗の見た目 ／
//       d 押すと開く・連打は 1 回・作業中は確かめる ／ e 壊れた物・消した物 ／ f キーボード ／ g 空にして戻ると欄が消える ／ h コンソールのエラー 0
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { LANDING } from './nav.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { out: join(ROOT, 'tests', 'out', 'e2e-my-characters'), port: 5196 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out-dir') opt.out = argv[++i];
  else if (a === '--port') opt.port = Number(argv[++i]);
  else if (a === '--url') i++; // 受け付けるだけ（上の説明）
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
opt.out = resolve(opt.out);
mkdirSync(opt.out, { recursive: true });
if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist がありません。先に npm run build');
const URL_ = `http://127.0.0.1:${opt.port}/?e2e=1`;
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- サーバと置き場 ---------------------------------------------------------------------------
if (await fetch(URL_).then(() => true, () => false)) throw new Error(`ポート ${opt.port} は使用中です（--port で変える）`);
const chars = mkdtempSync(join(tmpdir(), 'e2e-my-characters-'));
const server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(opt.port), '--strictPort'],
  { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ASSETMAKER_AI: 'off', ASSETMAKER_CHARACTERS: chars } });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const requests = [];
let failed = 0, checks = 0;
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  server.kill();
  await sleep(300);
  for (const d of [profile, chars]) try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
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
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    if (m.method === 'Network.requestWillBeSent') requests.push(decodeURIComponent(m.params.request.url));
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${decodeURIComponent(m.params.entry.url ?? '')}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}` });
  // ダウンロードを拾う・worker への依頼を数える・ファイルを選ぶ窓が開かないことを数える
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); } return oc.call(this); };
    window.__posted = []; const pm = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && typeof m.type === 'string') window.__posted.push(m.type); return pm.call(this, m, ...r); };
    window.__pickers = 0; const ic = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { window.__pickers++; return; } return ic.call(this); };` });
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
    try { if (await ev(expr)) return; } catch { /* 続ける */ }
    await sleep(100);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
async function press(key, code, vk, text) {
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
}
function check(name, ok, detail = '') {
  checks++;
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}

// ---- この通しの道具 ---------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
const SEC = '#rig-panel .ra-mine';
const CARDS = `${SEC} .ra-mine-list button`;
const shown = () => ev(`(() => { const e = document.querySelector('${SEC}'); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
const names = () => ev(`[...document.querySelectorAll('${CARDS} .ra-card-name')].map((e) => e.textContent)`);
const clickCard = (name) => ev(`(() => { const b = [...document.querySelectorAll('${CARDS}')].find((x) => x.title === ${JSON.stringify(name)}); if (!b) throw new Error('札が無い: ' + ${JSON.stringify(name)}); b.click(); return true; })()`);
const unpacks = () => ev(`window.__posted.filter((t) => t === 'unpack').length`);
const chr = () => ev(`${D}.store.character?.name ?? null`);
const idle = () => waitFor(`!window.__am.rig.debug.store || (!window.__am.rig.isBusy() && !document.querySelector('${CARDS}[aria-busy]'))`, 30000, '手が空く');
const errLine = () => ev(`(() => { const e = document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err'); return e.hidden ? null : e.textContent; })()`);
/** ほかの画面（最初の画面）へ移って、戻る。 */
async function awayAndBack() {
  await ev(`document.querySelector('.topbar .brand').click(); true`);
  await sleep(400);
  await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit0', key: '0', altKey: true, bubbles: true })); true`);
  await sleep(500);
}
/** ① を開き直す（キャラクターが居る時: ③ へ移ってから、① へ）。 */
async function reopenStep1() {
  await ev(`${D}.store.setView({ step: 3 }); true`);
  await sleep(300);
  await ev(`document.querySelector('#rig-panel .rig-sec[data-step="1"] > summary').click(); true`);
  await sleep(500);
}
async function closeCharacter() {
  await ev(`${D}.store.load(null); ${D}.store.setView({ step: 1 }); true`);
  await sleep(300);
}
const step = async (title, fn) => {
  console.log(`[${title}]`);
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`error-${checks}`); } catch { /* ignore */ } }
};

const LONG = 'とても長い名前のキャラクター・冬の衣装と春の衣装の差分つき';
let bytes = null;

try {
  for (let i = 0; i < 100 && !(await fetch(URL_).then((r) => r.ok, () => false)); i++) await sleep(200);
  await connect();
  await setSize(1440, 900);
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url: URL_ });
  await loaded;
  await ev(`localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); 0`);
  await ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit0', key: '0', altKey: true, bubbles: true })); true`);
  await waitFor(`!!window.__am?.rig?.debug && !!document.querySelector('#rig-panel [data-a="sample"]')`, 20000, '10 の読み込み');

  await step('a フォルダが空', async () => {
    await sleep(600);
    check('一覧は取りに行っている', requests.some((u) => u.endsWith('/my-characters/index.json')));
    check('空なら欄ごと出さない', !(await shown()));
  });

  await step('b 置くと、① を開き直した時に出る', async () => {
    await ev(`${D}.actions.loadSample().then(() => true)`);
    await waitFor(`!!${D}.store.character`, 20000, 'サンプル');
    await ev(`document.querySelector('.rig-more').click(); document.querySelector('.rig-mi:first-child').click(); true`);
    await waitFor(`window.__dl !== null`, 30000, '.amchar の保存');
    bytes = Buffer.from(await ev(`window.__dl.b64`), 'base64');
    check('組み込みのサンプルから .amchar ができる', bytes[0] === 0x50 && bytes[1] === 0x4b, `${bytes.length} B`);
    await closeCharacter();
    check('閉じた後もまだ空なので、欄は出ない', !(await shown()));
    const svg = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="128"><circle cx="48" cy="34" r="28" fill="${color}"/><rect x="24" y="62" width="48" height="62" rx="18" fill="${color}"/></svg>`;
    for (const n of ['忍者', 'あかね', 'かえで', 'さくら', 'つばき', 'ひなた', LONG]) writeFileSync(join(chars, `${n}.amchar`), bytes);
    writeFileSync(join(chars, 'こわれた.amchar'), Buffer.alloc(64, 1));
    await sharp(Buffer.from(svg('#4a6fd4'))).png().toFile(join(chars, '忍者.png'));
    await sharp(Buffer.from(svg('#d4647a'))).webp().toFile(join(chars, 'あかね.webp'));
    await awayAndBack();
    await waitFor(`document.querySelectorAll('${CARDS}').length === 8`, 8000, '札が 8');
    check('欄が出る', await shown());
    const want = readdirSync(chars).filter((f) => f.endsWith('.amchar')).map((f) => f.slice(0, -7)).sort(new Intl.Collator('ja', { numeric: true }).compare);
    check('日本語の名前順', (await names()).join() === want.join(), (await names()).join());
    await ev(`document.querySelector('${SEC}').scrollIntoView({ block: 'center' }); true`);
    await waitFor(`[...document.querySelectorAll('${CARDS} img')].length === 8 && [...document.querySelectorAll('${CARDS} img')].every((i) => i.complete && i.naturalWidth > 0)`, 8000, '札の絵');
    const srcs = await ev(`[...document.querySelectorAll('${CARDS}')].map((b) => [b.title, decodeURIComponent(b.querySelector('img').src)])`);
    check('サムネイルが在る物は、その絵', /忍者\.png/.test(srcs.find((s) => s[0] === '忍者')[1]) && /あかね\.webp/.test(srcs.find((s) => s[0] === 'あかね')[1]));
    check('無い物は素体の札と同じ人型', srcs.filter((s) => s[1].startsWith('data:image/png')).length === 6, String(srcs.length));
    check('読み上げの名前と title（切れた名前も全部）', await ev(`[...document.querySelectorAll('${CARDS}')].every((b) => b.getAttribute('aria-label') === b.title + 'を開く' && b.title === b.querySelector('.ra-card-name').textContent)`));
  });

  await step('c 見た目（375・768・1440 × 明暗）', async () => {
    for (const w of [1440, 768, 375]) for (const dark of [false, true]) {
      await setSize(w, w === 375 ? 812 : 900, dark);
      await sleep(400);
      await ev(`document.querySelector('${SEC}').scrollIntoView({ block: 'center' }); true`);
      await sleep(400);
      const tag = `${w} ${dark ? 'ダーク' : 'ライト'}`;
      const g = await ev(`(() => {
        const r = (e) => e.getBoundingClientRect();
        const sec = document.querySelector('${SEC}'), list = sec.querySelector('.ra-mine-list'), s = r(sec), l = r(list);
        const b = [...list.children].map(r);
        const hit = (a, c) => a.left < c.right - .5 && c.left < a.right - .5 && a.top < c.bottom - .5 && c.top < a.bottom - .5;
        const imports = r(document.querySelector('#rig-panel .ra-imports')), cards = r(document.querySelector('#rig-panel [data-r="cards"]')), userbar = r(document.querySelector('#rig-panel .ra-userbar'));
        const tpl = r(document.querySelector('#rig-panel [data-r="cards"] button'));
        return { page: document.documentElement.scrollWidth <= document.documentElement.clientWidth, x: list.scrollWidth <= list.clientWidth, inside: b.every((e) => e.left >= s.left - 3 && e.right <= s.right + 3),
          overlap: b.some((a, i) => b.some((c, j) => i < j && hit(a, c))) || hit(s, imports) || hit(s, cards) || hit(s, userbar),
          rows: new Set(b.filter((e) => e.top < l.bottom - 8).map((e) => Math.round(e.top))).size, scroll: list.scrollHeight > list.clientHeight, h: Math.round(b[0].height), th: Math.round(tpl.height),
          text: [...sec.querySelectorAll('.ra-card-img img')].every((i) => r(i).height <= 45 && r(i).width <= r(i.closest('button')).width) };
      })()`);
      check(`${tag}: はみ出し・重なり無し`, g.page && g.x && g.inside && !g.overlap && g.text, JSON.stringify(g));
      check(`${tag}: 2 段（6 件）まで見せて、その場でスクロール・高さは素体の札と同じ`, g.rows === 2 && g.scroll && g.h === g.th, JSON.stringify(g));
      await shot(`my-characters-${w}-${dark ? 'dark' : 'light'}`);
    }
    await setSize(1440, 900);
  });

  await step('d 押すと開く', async () => {
    const before = await unpacks(), pick = await ev(`window.__pickers`);
    await ev(`(() => { const b = [...document.querySelectorAll('${CARDS}')].find((x) => x.title === '忍者'); b.click(); b.click(); b.click(); return true; })()`);
    await waitFor(`!!${D}.store.character`, 30000, '開く');
    await idle();
    await sleep(300);
    check('1 回押すと開く（ファイルを選ぶ窓は出ない）', !!(await chr()) && (await ev(`window.__pickers`)) === pick);
    check('読み込み中の連打は 1 回', (await unpacks()) - before === 1, String((await unpacks()) - before));
    // 作業中の物が在る時は、「保存した物を開く…」と同じに確かめる
    await ev(`${D}.store.commit({ ...${D}.store.character, name: '直した物' }, '名前'); true`);
    writeFileSync(join(chars, 'わかば.amchar'), bytes);
    await reopenStep1();
    await waitFor(`document.querySelectorAll('${CARDS}').length === 9`, 8000, '① を開き直すと 9');
    check('① を開き直すと、一覧を取り直す', true);
    await clickCard('かえで');
    await waitFor(`!!document.querySelector('dialog.rig-confirm')`, 8000, '確かめ');
    await ev(`document.querySelector('dialog.rig-confirm [data-v="no"]').click(); true`);
    await idle();
    check('編集中は確かめる・「やめる」で今の物が残る', (await chr()) === '直した物');
    await clickCard('かえで');
    await waitFor(`!!document.querySelector('dialog.rig-confirm')`, 8000, '確かめ');
    await ev(`document.querySelector('dialog.rig-confirm [data-v="yes"]').click(); true`);
    await idle();
    await sleep(300);
    check('「入れ替える」で開く', (await chr()) !== '直した物' && !!(await chr()));
  });

  await step('e 壊れた物・消した物', async () => {
    await closeCharacter();
    writeFileSync(join(chars, 'みどり.amchar'), bytes);
    await ev(`window.dispatchEvent(new Event('focus')); true`);
    await waitFor(`document.querySelectorAll('${CARDS}').length === 10`, 8000, '窓に戻ると 10');
    check('窓に戻ると、一覧を取り直す', true);
    await clickCard('こわれた');
    await waitFor(`!!document.querySelector('#rig-panel .rig-sec[data-step="1"] .rig-err:not([hidden])')`, 15000, '失敗の行');
    check('壊れた .amchar → 「保存した物を開く…」と同じ言葉', (await errLine()) === 'この .amchar は開けませんでした', await errLine());
    await idle();
    unlinkSync(join(chars, 'さくら.amchar'));
    await clickCard('さくら');
    await waitFor(`![...document.querySelectorAll('${CARDS}')].some((b) => b.title === 'さくら')`, 15000, '一覧から外れる');
    check('消した物 → 同じ言葉の 1 行・一覧から外れる', (await errLine()) === 'この .amchar は開けませんでした' && !(await chr()), await errLine());
    // この 1 件の 404 は、消した物を押したので出る（ほかのエラーは h で数える）
    for (let i = consoleErrors.length - 1; i >= 0; i--) if (/404/.test(consoleErrors[i]) && consoleErrors[i].includes('/my-characters/さくら.amchar')) consoleErrors.splice(i, 1);
  });

  await step('f キーボード', async () => {
    await ev(`document.querySelector('#rig-panel [data-a="load-template"]').focus(); true`);
    await press('Tab', 'Tab', 9);
    check('Tab で札に移れる', await ev(`document.activeElement === document.querySelector('${CARDS}')`), await ev(`document.activeElement.outerHTML.slice(0, 80)`));
    check('フォーカスが見える', (await ev(`getComputedStyle(document.activeElement).boxShadow`)) !== 'none');
    await ev(`document.activeElement.scrollIntoView({ block: 'center' }); true`);
    await shot('my-characters-focus');
    await ev(`[...document.querySelectorAll('${CARDS}')].find((x) => x.title === '忍者').focus(); true`);
    await press('Enter', 'Enter', 13, '\r');
    await waitFor(`!!${D}.store.character`, 30000, 'Enter で開く');
    await idle();
    check('Enter で開く・前の失敗の行は消える', !!(await chr()) && (await errLine()) === null);
  });

  await step('g 空にして、この画面に戻ると欄が消える', async () => {
    await closeCharacter();
    for (const f of readdirSync(chars)) unlinkSync(join(chars, f));
    await awayAndBack();
    await waitFor(`document.querySelector('${SEC}').hidden`, 8000, '欄が消える');
    check('0 件になれば欄ごと消える・エラーの行も出ない', !(await shown()) && (await errLine()) === null);
  });

  await step('h コンソール', async () => {
    // AI サーバは起こしていないので、そこへ繋がらないのは数えない
    const errs = consoleErrors.filter((e) => !e.includes(DEAD_AI));
    check('コンソールのエラー 0', errs.length === 0, errs.join('\n'));
  });
} catch (e) {
  check('通しが最後まで進む', false, e.stack);
} finally {
  await cleanup();
}
console.log(`\n${checks} 件中 ${checks - failed} 件 OK${failed ? `・NG ${failed}` : ''}`);
process.exit(failed ? 1 : 0);
