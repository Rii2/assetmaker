// 画面の枠（履歴の 2 行目と PNG 保存・下の帯の仕事の札・ショートカットの一覧・最初の画面・読み込みの守り）の通し確認（Edge を CDP で動かす・Node 22 だけで動く。素材は sharp で作る）。
//
//   node scripts/e2e-shell.mjs --url http://127.0.0.1:5196/ --out-dir C:\tmp\e2e-shell [--steps a,b,c] [--ai-off]
//
// 手順: a 最初の画面（文言・一括への入口・折り返しを行ごとの文字列で検査・1440/1000/375）/ b 履歴の 2 行目と「この段を PNG で保存」（保存した PNG の大きさが段と合う）/
//       c 12,000×12,000 の PNG を開く（落ちない・30 秒以内に縮めて開く／断る）/ d 下の帯の仕事の札（出入り・2 つまで・ほか N・押すと移る・375）/
//       e 実物の一括の札 / f ショートカットの一覧（? と ⓘ・Esc・focus の戻り・入力中は開かない・375）/ h 10 アニメの枠（タブ 10 個・Alt+0・4 つの幅・中央の差し替え・画像なし）/
//       j 窓が開いている間の落とす・貼る（後ろの絵は替わらない・閉じた後は開く）
// URL には ?e2e=1 を自動で足す（window.__am.shell を使う）。--ai-off は AI サーバに繋がないことを明示するだけ（この通しは AI を使わない）。
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LANDING, navTo } from './nav.mjs';
import { createProfile, removeProfile } from './browser-profile.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5196/', out: join(tmpdir(), 'e2e-shell'), steps: null, aiUrl: null, aiOff: false };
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
const { dir: profile, env: browserEnv } = createProfile('e2e-edge-');
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true, env: browserEnv });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  await removeProfile(edge, profile);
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
const pressKey = (key, code, vk, { shift = false, ctrl = false, text: t } = {}) => (async () => {
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(t ? { text: t } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
})();
const pressQuestion = () => pressKey('?', 'Slash', 191, { shift: true, text: '?' });
const pressEsc = () => pressKey('Escape', 'Escape', 27);
const loaded = `document.getElementById('app').dataset.state === 'loaded'`;
const noHScroll = () => ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);

/** 行ごとの文字列（Range の矩形の top で行に分ける）。 */
const linesOf = (sel) => ev(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const rows = [];
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    const rg = document.createRange();
    for (let i = 0; i < t.data.length; i++) {
      rg.setStart(t, i); rg.setEnd(t, i + 1);
      const r = rg.getClientRects()[0];
      if (!r || r.width === 0) continue;
      const last = rows[rows.length - 1];
      if (last && Math.abs(last.top - r.top) < 4) last.s += t.data[i]; else rows.push({ top: r.top, s: t.data[i] });
    }
  }
  return rows.map((r) => r.s.replace(/\\u00a0/g, ' ').trim());
})()`);
/** 行の列が、決めた切れ目（塊）だけで折れているか。各行は塊をそのまま連ねた物でなければならない（塊の途中で切れていたら false）。 */
function brokenOnlyAtChunks(lines, chunks) {
  const norm = (s) => s.replace(/\s+/g, '');
  const cs = chunks.map(norm);
  let k = 0;
  for (const line of lines) {
    let rest = norm(line);
    if (!rest) continue;
    const start = k;
    while (rest.length) {
      if (k >= cs.length || !rest.startsWith(cs[k])) return { ok: false, why: `行「${line}」が塊「${cs[k] ?? '(終わり)'}」で始まらない/途中で切れた` };
      rest = rest.slice(cs[k].length);
      k++;
    }
    if (k === start) return { ok: false, why: `空の行` };
  }
  return k === cs.length ? { ok: true, why: '' } : { ok: false, why: `塊が足りない（${k}/${cs.length}）` };
}
const HINT = ['ファイルはどこにでも落とせます。', '貼り付けは Ctrl V'];
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

async function main() {
  await connect();
  await send('Inspector.enable').catch(() => {});
  let crashed = false;
  once('Inspector.targetCrashed').then(() => { crashed = true; });
  // 仕事の札の出入りを記録する（出て消えるまでの全部の文言）
  const JOBLOG = `window.__jobLog = []; new MutationObserver(() => { const j = document.getElementById('jobs'); if (j && !j.hidden && j.textContent.trim()) { const t = [...j.children].map((c) => c.dataset.ws + ':' + c.textContent.replace(/\\u00a0/g, ' ')).join(' | '); const l = window.__jobLog; if (l[l.length - 1] !== t) l.push(t); } }).observe(document.getElementById('jobs'), { childList: true, subtree: true, characterData: true, attributes: true }); true`;

  // ---- a: 最初の画面 ----
  await step('a', '最初の画面: 目的の札・折り返し・一括への入口（1440・1000・375）', async () => {
    await open({});
    await ev(`window.__am ? 1 : 0`);
    for (const w of [1440, 1000, 375]) {
      await setSize(w, 900);
      await sleep(300);
      const hint = await linesOf('.hint-line');
      const hb = brokenOnlyAtChunks(hint, HINT);
      check(`${w}px 「貼り付けは Ctrl V」は 1 かたまり・落ちるなら「。」の後ろ（${hint.length} 行）`, hb.ok, `${hb.why} ${JSON.stringify(hint)}`);
      const kbd = await ev(`(() => { const k = [...document.querySelectorAll('.hint-line kbd')].map((e) => e.getBoundingClientRect().top); return k.length === 2 && Math.abs(k[0] - k[1]) < 3; })()`);
      check(`${w}px Ctrl と V が同じ行`, kbd);
      const cards = await ev(`(() => { const g = document.getElementById('home-cards').getBoundingClientRect(); return [...document.querySelectorAll('.home-card')].map((c) => { const r = c.getBoundingClientRect(); const cut = [...c.querySelectorAll('b, small')].some((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > r.right); return { ok: r.left >= g.left - 1 && r.right <= g.right + 1 && r.height >= 44 && !cut, y: Math.round(r.top) }; }); })()`);
      check(`${w}px 目的の札 6 枚が枠の中・文が切れない・押せる高さ`, cards.length === 6 && cards.every((c) => c.ok), JSON.stringify(cards));
      check(`${w}px 札の列の数（${w === 375 ? 1 : 2} 列）`, new Set(cards.map((c) => c.y)).size === (w === 375 ? 6 : 3), JSON.stringify(cards));
      check(`${w}px 横にはみ出さない`, await noHScroll());
      await shot(`a-hero-${w}`);
    }
    await setSize(1440, 900);
    check('札の文言', (await ev(`[...document.querySelectorAll('.home-card b')].map((b) => b.textContent).join()`)) === '絵をきれいにする,背景を消す,キャラを動かす,動画を作る,まとめて処理する,ただ絵を開く');
    check('外に送らないことの一文がある・組とタブと書き出しは出ない', (await text('#hero')).includes('画像は外に送りません') && await ev(`[...document.querySelectorAll('#ws-groups, #subbar, #btn-export-go')].every((e) => e.getClientRects().length === 0)`));
    check('hint-line の文言', (await text('.hint-line')) === 'ファイルはどこにでも落とせます。貼り付けは Ctrl V', await text('.hint-line'));
    await click('#btn-hero-batch');
    await waitFor(`document.getElementById('app').dataset.ws === 'batch'`, 5000, '一括へ');
    check('「まとめて処理する」を押すと一括が開く（画像なし）', (await ev(`document.getElementById('app').dataset.state`)) === 'empty' && (await ev(`!document.getElementById('batch-stage').hidden`)));
  });

  // ---- b: 履歴の 2 行目と PNG 保存 ----
  await step('b', '履歴: 2 行目（何をしたか）・この段を PNG で保存', async () => {
    rmSync(FIX, { recursive: true, force: true }); mkdirSync(FIX, { recursive: true });
    await open({ 'assetmaker.ws': 'restore' });
    await ev(JOBLOG);
    await click('#btn-sample');
    await waitFor(loaded, 20000, 'サンプル');
    await sleep(500);
    await click('[data-lp="history"]');
    await sleep(300);
    let rows = await ev(`[...document.querySelectorAll('#history li')].map((li) => ({ name: li.querySelector('.h-name').textContent, size: li.querySelector('.h-size').textContent, detail: li.querySelector('.h-detail')?.textContent.replace(/\\u00a0/g, ' ') ?? null, cur: li.querySelector('.h-main').getAttribute('aria-current'), save: !!li.querySelector('.h-save') }))`);
    check('元画像だけのとき 1 行・2 行目に形式（PNG）・保存ボタンがある', rows.length === 1 && rows[0].detail === 'PNG' && rows[0].save, JSON.stringify(rows));
    // 復元（ドット絵 4×。AI 無しで動く）→ 使う
    await click('[data-mode="pixel"]');
    await click('[data-scale="4"]');
    await click('[data-r="go"]');
    await waitFor(`!document.querySelector('[data-r="card"]').hidden && document.querySelector('[data-r="go"]').textContent !== '中止'`, 60000, '復元の完了');
    await click('[data-act="use"]');
    await waitFor(`!document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '適用');
    await sleep(300);
    rows = await ev(`[...document.querySelectorAll('#history li')].map((li) => ({ name: li.querySelector('.h-name').textContent, size: li.querySelector('.h-size').textContent, detail: li.querySelector('.h-detail')?.textContent.replace(/\\u00a0/g, ' ') ?? null, cur: li.querySelector('.h-main').getAttribute('aria-current') }))`);
    check('2 行: 元画像（PNG）と復元（ドット絵 · 4×・かかった時間）', rows.length === 2 && rows[0].detail === 'PNG' && /^ドット絵 · 4×( · [\d.]+ 秒)?$/.test(rows[1].detail ?? ''), JSON.stringify(rows));
    check('ドット絵に「強さ」は出さない（AI を使わない・無い値を作らない）', !/強さ/.test(rows[1].detail ?? ''));
    const log = await ev(`window.__jobLog`);
    check('復元の実行中に、下の帯へ「復元」の札が出た', log.some((t) => /^restore:復元/.test(t)), JSON.stringify(log.slice(0, 6)));
    check('復元が終わったら札が消えて #jobs は hidden', await ev(`document.getElementById('jobs').hidden && document.getElementById('jobs').children.length === 0`));
    const lpw = await ev(`(() => { const p = document.getElementById('leftpane'); const r = p.getBoundingClientRect(); const bad = [...p.querySelectorAll('*')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > r.right + 0.5 && !e.closest('.fc-row')).slice(0, 4).map((e) => e.tagName + '.' + e.className + ':' + Math.round(e.getBoundingClientRect().right - r.right)); return { sw: p.scrollWidth, cw: p.clientWidth, bad }; })()`);
    check('左欄が横にはみ出さない（履歴の行が欄の幅に収まる）', lpw.sw <= lpw.cw, JSON.stringify(lpw));
    // 保存ボタンの見え方（hover / focus）
    const op0 = await ev(`getComputedStyle(document.querySelector('#history li:nth-child(2) .h-save')).opacity`);
    await ev(`document.querySelector('#history li:nth-child(2) .h-save').focus(); true`);
    await sleep(250);
    const op1 = await ev(`getComputedStyle(document.querySelector('#history li:nth-child(2) .h-save')).opacity`);
    check('保存ボタンは普段は見えず、focus で出る', op0 === '0' && op1 === '1', `${op0} → ${op1}`);
    // 各段を PNG で保存（段は切り替えない）
    for (const i of [1, 2]) {
      await ev(`window.__dl = null; true`);
      await ev(`document.querySelector('#history li:nth-child(${i}) .h-save').click(); true`);
      const d = await downloaded();
      const sz = pngSize(d.buf);
      const want = rows[i - 1].size.split('×').map(Number);
      check(`行 ${i}: PNG の大きさ ${sz.w}×${sz.h} が段の大きさ ${rows[i - 1].size} と合う`, d.buf.subarray(1, 4).toString() === 'PNG' && sz.w === want[0] && sz.h === want[1]);
      const base = i === 1 ? '元画像' : 'ドット絵 4×';
      check(`行 ${i}: ファイル名は <元の名前>-<段の名前>.png`, d.name === `sample-${base}.png`, d.name);
    }
    const cur = await ev(`[...document.querySelectorAll('#history li .h-main')].map((b) => b.getAttribute('aria-current'))`);
    check('保存しても段は切り替わらない（2 行目が使用中のまま）', cur[1] === 'true' && cur[0] !== 'true', JSON.stringify(cur));
    await shot('b-history-1440');
    // 行を押すとその段へ戻る（今のまま）
    await click('#history li:nth-child(1) .h-main');
    await waitFor(`document.querySelector('#tab-restore .ws-dot').hidden`, 15000, '元画像へ');
    check('行を押すとその段へ戻る', await ev(`document.querySelector('#history li:nth-child(1) .h-main').getAttribute('aria-current') === 'true'`));
    // 375 でも切れない
    await setSize(375, 800);
    await sleep(300);
    const cut = await ev(`[...document.querySelectorAll('#history .h-name, #history .h-detail, #history .h-size')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`);
    check('375px 履歴の字が切れない・はみ出さない', cut.length === 0 && (await noHScroll()), cut.join(' | '));
    await shot('b-history-375');
    await setSize(1440, 900);
  });

  // ---- c: 12,000×12,000 ----
  await step('c', '読み込みの守り: 12,000×12,000 の PNG（1.44 億画素）', async () => {
    const big = join(FIX, 'big-12000.png');
    await sharp({ create: { width: 12000, height: 12000, channels: 3, background: { r: 200, g: 60, b: 60 } } }).png({ compressionLevel: 9 }).toFile(big);
    await open({});
    await ev(JOBLOG);
    const t0 = Date.now();
    await setFile('#file-input', big);
    // 「縮めて開く」か「断る」のどちらかになるまで
    let outcome = '';
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (crashed) { outcome = 'crash'; break; }
      try {
        const st = await ev(`({ loaded: document.getElementById('app').dataset.state === 'loaded', toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent })`);
        if (st.loaded) { outcome = 'opened'; break; }
        if (/大きすぎ|読み込めません|開けません|Could not/.test(st.toast)) { outcome = 'refused:' + st.toast; break; }
      } catch { /* 続ける */ }
      await sleep(150);
    }
    const sec = (Date.now() - t0) / 1000;
    console.log(`      12,000×12,000 → ${outcome}  ${sec.toFixed(1)} 秒`);
    check('タブが落ちない', !crashed && outcome !== 'crash');
    check('30 秒以内に「縮めて開く」か「断る」のどちらかになる', (outcome === 'opened' || outcome.startsWith('refused')) && sec <= 30, `${outcome} ${sec.toFixed(1)}s`);
    if (outcome === 'opened') {
      await sleep(800);
      const dim = await ev(`document.getElementById('file-meta').textContent`);
      const m = /(\d+)×(\d+)/.exec(dim);
      check('縮めて開いた: 2,400 万画素以下', !!m && Number(m[1]) * Number(m[2]) <= 24_000_000, dim);
      const toast = await ev(`document.getElementById('toast').textContent`);
      check('縮めたことを知らせる', /12000×12000.*縮小/.test(toast), toast);
      await click('[data-lp="history"]');
      await sleep(300);
      const det = await text('#history li:nth-child(1) .h-detail');
      check('履歴の 2 行目に元の大きさと縮めたこと', /元 12000×12000 から縮小/.test(det ?? ''), det ?? '');
      check('開いたあとも画面が生きている（操作に応える）', (await ev(`1 + 1`)) === 2 && !crashed);
    }
  });

  // ---- d: 仕事の札 ----
  await step('d', '下の帯: 仕事の札（出入り・2 つまで・ほか N・押すと移る）', async () => {
    await open({ 'assetmaker.ws': 'vector' });
    await ev(JOBLOG);
    await setSize(1440, 900);
    // 空のときは帯ごと無い。画像を開く
    await click('#btn-sample');
    await waitFor(loaded, 20000, 'サンプル');
    await sleep(2500); // 初回のベクター化が終わるのを待つ
    check('仕事が無いとき札は無い・場所も取らない', await ev(`(() => { const j = document.getElementById('jobs'); return j.hidden && getComputedStyle(j).display === 'none' && j.getBoundingClientRect().width === 0; })()`));
    const vlog = await ev(`window.__jobLog`);
    check('サンプルのベクター化のあいだ、札「ベクター化」が出た', vlog.some((t) => /^vector:ベクター化/.test(t)), JSON.stringify(vlog.slice(0, 5)));
    await ev(`window.__jobLog.length = 0; true`);
    // 合成: 3 つ
    await ev(`(() => { const s = window.__am.shell; s.setJob('restore', { text: '復元', ratio: 0.42 }); s.setJob('layers', { text: '加工 3/12' }); s.setJob('batch', { text: '一括 12/40' }); return true; })()`);
    await sleep(200);
    const chips = await ev(`[...document.querySelectorAll('#jobs > *')].map((e) => ({ tag: e.tagName, ws: e.dataset.ws ?? null, t: e.textContent.replace(/\\u00a0/g, ' ') }))`);
    check('札は 2 つまで・3 つ目以降は「ほか 1」', chips.length === 3 && chips[0].t.includes('復元 42%') && chips[1].t.includes('加工 3/12') && chips[2].tag === 'SPAN' && chips[2].t === 'ほか 1', JSON.stringify(chips));
    check('札はボタン・role=status は付かない', await ev(`[...document.querySelectorAll('#jobs .job')].every((b) => b.tagName === 'BUTTON') && !document.querySelector('#jobs [role="status"]') && !document.getElementById('jobs').closest('[role="status"], [aria-live]')`));
    check('数字と単位の間は改行されない（NBSP）', await ev(`document.querySelector('#jobs .job').textContent.includes('復元\\u00a042%')`));
    await shot('d-jobs-1440');
    const ov = await ev(`(() => { const r = (e) => e.getBoundingClientRect(); const a = [...document.querySelectorAll('#stats > *, #jobs > *, #ai-status')].filter((e) => e.getClientRects().length).map(r); for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i].left < a[j].right - 0.5 && a[j].left < a[i].right - 0.5 && a[i].top < a[j].bottom && a[j].top < a[i].bottom) return [i, j]; return null; })()`);
    check('1440px 下の帯: 札・数字・AI の表示が重ならない', ov === null, JSON.stringify(ov));
    // 押すとそこへ移る
    await click('#jobs .job[data-ws="layers"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'layers'`, 5000, '札で移る');
    check('札を押すとそのワークスペース（06 レイヤー）へ移る', (await ev(`document.getElementById('app').dataset.ws`)) === 'layers');
    await ev(`window.__am.shell.setJob('restore', null); true`);
    await sleep(100);
    check('1 つ消すと「ほか」が札に繰り上がる', await ev(`[...document.querySelectorAll('#jobs .job')].map((b) => b.dataset.ws).join() === 'layers,batch' && !document.querySelector('#jobs .job-more')`));
    // 幅ごとの下の帯（仕事なし → 3 つ）
    const overlapNow = () => ev(`(() => { const r = (e) => e.getBoundingClientRect(); const a = [...document.querySelectorAll('#stats > *, #jobs > *, #ai-status')].filter((e) => e.getClientRects().length).map(r); for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i].left < a[j].right - 0.5 && a[j].left < a[i].right - 0.5 && a[i].top < a[j].bottom && a[j].top < a[i].bottom) return [i, j]; return null; })()`);
    const insideNow = () => ev(`(() => { const sb = document.querySelector('.statusbar').getBoundingClientRect(); return [...document.querySelectorAll('#jobs > *')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= sb.left - 0.5 && r.right <= sb.right + 0.5; }); })()`);
    const statsFit = () => ev(`(() => { const s = document.getElementById('stats'); return s.getClientRects().length === 0 || s.scrollWidth <= s.clientWidth + 1; })()`);
    const clearJobs = () => ev(`(() => { const s = window.__am.shell; for (const w of ['restore', 'layers', 'batch', 'vector', 'export', 'cutout']) s.setJob(w, null); return true; })()`);
    const setThree = () => ev(`(() => { const s = window.__am.shell; s.setJob('restore', { text: '復元', ratio: 0.42 }); s.setJob('layers', { text: '加工 3/12' }); s.setJob('batch', { text: '一括 12/40' }); return true; })()`);
    await clearJobs();
    for (const w of [1000, 761, 375]) {
      await setSize(w, 800);
      await sleep(300);
      check(`${w}px 仕事が無いとき: 数字の欄が切れない`, await statsFit() && (await overlapNow()) === null);
      const baseScroll = await noHScroll(); // 仕事の札を足す前の横スクロールの有無（上の帯の都合で 761px は札と関係なく出る）
      await setThree();
      await sleep(250);
      const ov2 = await overlapNow(), inside = await insideNow(), sf = await statsFit();
      check(`${w}px 仕事が 3 つ動いているとき: 札が帯の中・重ならない・字が切れない・横にはみ出さない`, ov2 === null && inside && sf && ((await noHScroll()) || (w === 761 && !baseScroll)), `base=${baseScroll} ov=${JSON.stringify(ov2)} inside=${inside} statsFit=${sf} sw=${await ev('document.documentElement.scrollWidth + "/" + document.documentElement.clientWidth')} wide=${await ev(`[...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && e.getClientRects().length).slice(0, 4).map((e) => e.tagName + '#' + e.id + '.' + e.className).join(' ')`)}`);
      if (w !== 375) await clearJobs();
    }
    await shot('d-jobs-375');
    await ev(`(() => { const s = window.__am.shell; for (const w of ['restore', 'layers', 'batch']) s.setJob(w, null); return true; })()`);
    await sleep(100);
    check('全部消すと #jobs は hidden に戻る', await ev(`document.getElementById('jobs').hidden`));
    await setSize(1440, 900);
  });

  // ---- e: 実物の一括 ----
  const BN = 100, BS = 2000, BD = 8; // 100 枚（元絵は 8 種・残りは同じ絵のコピー）。 // 機械が空いても 15 秒以上走り続ける量（札を確実に見に行くため）
  await step('e', '一括の実行中: 札「一括 N/M」が出て、終わると消える（札を押すと 09 へ）', async () => {
    const files = [];
    for (let i = 1; i <= BN; i++) {
      const f = join(FIX, `batch-${i}.png`);
      if (i > BD) { copyFileSync(files[(i - 1) % BD], f); files.push(f); continue; }
      const bw = BS, bh = BS, b = Buffer.alloc(bw * bh * 3);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const o = (y * bw + x) * 3; b[o] = (x * 255 / bw + i * 20) & 255; b[o + 1] = (y * 255 / bh) & 255; b[o + 2] = ((x + y) * 0.4 + i * 9) & 255; if (((x >> 3) + (y >> 3) * 7 + i) % 3 === 0) { const r = ((x * 73856093) ^ (y * 19349663) ^ (i * 83492791)) & 255; b[o] = r; b[o + 1] = (r * 5) & 255; } }
      await sharp(b, { raw: { width: bw, height: bh, channels: 3 } }).png().toFile(f);
      files.push(f);
    }
    await open({});
    await ev(JOBLOG);
    await click('#btn-sample');
    await waitFor(loaded, 20000, 'サンプル');
    await sleep(2500);
    await ev(`window.__jobLog.length = 0; true`);
    await gotoWs('batch');
    await setFile('#batch-stage [data-bt="in-files"]', ...files);
    await sleep(400);
    const kinds = await ev(`[...document.querySelectorAll('#batch-panel .bt-step')].map((e) => e.dataset.kind)`);
    for (const k of kinds) { const on = await ev(`document.querySelector('#batch-panel .bt-step[data-kind="${k}"] .bt-sw input').checked`); const want = k === 'vectorize'; if (on !== want) await click(`#batch-panel .bt-step[data-kind="${k}"] .bt-sw input`); }
    await click('#batch-panel [data-bta="go"]');
    const tGo = Date.now();
    await gotoWs('vector');
    await waitFor(`window.__jobLog.some((t) => /^batch:一括 \\d+\\/${BN}/.test(t))`, 20000, '一括の札');
    check('別のワークスペースにいても、実行中の札が下の帯に出ている', await ev(`!!document.querySelector('#jobs .job[data-ws="batch"]')`), await ev(`JSON.stringify({ w: innerWidth, jobs: document.getElementById('jobs').outerHTML.slice(0, 200), log: window.__jobLog.slice(-3), ws: document.getElementById('app').dataset.ws })`));
    await click('#jobs .job[data-ws="batch"]');
    await waitFor(`document.getElementById('app').dataset.ws === 'batch'`, 5000, '札で一括へ');
    check('札を押すと 09 一括へ移る', (await ev(`document.getElementById('app').dataset.ws`)) === 'batch');
    await waitFor(`!document.querySelector('#batch-stage [data-bt="foot-done"]').hidden && document.querySelector('#batch-stage [data-bt="foot-run"]').hidden`, 240000, '一括の終わり');
    console.log(`  [e] 一括 ${BN} 枚（${BS}×${BS}）の所要 ${((Date.now() - tGo) / 1000).toFixed(1)} 秒`);
    await sleep(300);
    const log = await ev(`window.__jobLog`);
    check(`一括の札の文言が「一括 N/${BN}」`, log.some((t) => new RegExp(`batch:一括 \\d+/${BN}`).test(t)), JSON.stringify(log.slice(0, 8)));
    check('一括が終わったら札が消える', await ev(`document.getElementById('jobs').hidden && !document.querySelector('#jobs .job[data-ws="batch"]')`));
  });

  // ---- f: ショートカットの一覧 ----
  await step('f', 'ショートカットの一覧: ? と ⓘ・Esc で閉じて focus が戻る・入力中は開かない', async () => {
    await open({});
    await setSize(1440, 900);
    const isOpen = () => ev(`document.getElementById('shortcuts-dialog').open`);
    await ev(`document.getElementById('btn-upload').focus(); true`);
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, '? で開く');
    check('? で開く', true);
    // 「演じる」はスタジオと同じ字のキー（I・O・Esc）を別の意味で受けるので、組を分けた（pro-ui-spec.md §5.4）
    check('9 つの組が見出しに並ぶ', (await ev(`[...document.querySelectorAll('#shortcuts-dialog .sc-group h3')].map((h) => h.textContent).join()`)) === '共通,表示,色・レイヤー,切り抜き,パーツ,一括,アニメ,アニメ（演じる）,動画');
    const rows = await ev(`document.querySelectorAll('#shortcuts-dialog .sc-row').length`);
    check('行がある（表と同じ数）', rows >= 40, String(rows));
    check('「5 ＝ 並べる」と「P ＝ 画素表示」が載っている', await ev(`(() => { const r = [...document.querySelectorAll('#shortcuts-dialog .sc-row')]; return r.some((x) => x.querySelector('kbd').textContent === '5' && /並べる/.test(x.textContent)) && r.some((x) => x.querySelector('kbd').textContent === 'P' && /画素表示/.test(x.textContent)); })()`));
    check('1440px は 2 列', (await ev(`getComputedStyle(document.querySelector('#shortcuts-dialog .sc-body')).columnCount`)) === '2');
    const fit = await ev(`(() => { const d = document.getElementById('shortcuts-dialog').getBoundingClientRect(); return d.height <= innerHeight * 0.8 + 1 && d.left >= 0 && d.right <= innerWidth; })()`);
    check('高さは画面の 80% まで・画面の中', fit);
    check('dialog の中でスクロールできる（中身が高さを超える）', await ev(`(() => { const b = document.querySelector('#shortcuts-dialog .sc-body'); return b.scrollHeight > b.clientHeight; })()`));
    await shot('f-shortcuts-1440');
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, 'Esc で閉じる');
    await sleep(150);
    check('Esc で閉じ、focus が開く前の場所（画像を開く）へ戻る', await ev(`document.activeElement === document.getElementById('btn-upload')`), await ev(`document.activeElement?.id ?? document.activeElement?.tagName`));
    // ⓘ から
    await click('#btn-about');
    await waitFor(`!document.getElementById('about-pop').hidden`, 2000, 'ⓘ');
    check('ⓘ の吹き出しに「ショートカット」がある', (await text('#btn-shortcuts')).includes('ショートカット'));
    await click('#btn-shortcuts');
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, 'ⓘ から開く');
    check('ⓘ の「ショートカット」で開く（吹き出しは閉じる）', await ev(`document.getElementById('about-pop').hidden`));
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, 'Esc');
    await sleep(150);
    check('閉じたら focus が ⓘ へ戻る', await ev(`document.activeElement === document.getElementById('btn-about')`), await ev(`document.activeElement?.id ?? document.activeElement?.tagName`));
    // 閉じる直後に開き直しても、遅れた close が新しい回を止めない
    await ev(`document.getElementById('btn-upload').focus(); true`);
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, '1 回目');
    await ev(`(() => { const d = document.getElementById('shortcuts-dialog'); d.querySelector('[data-sc-close]').click(); return true; })()`);
    await pressQuestion();
    await sleep(400);
    check('閉じた直後に ? で開き直すと開いたまま（遅れた close に止められない）', await isOpen());
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '閉じる');
    // key が / で shiftKey（配列によっては ? がこう届く）でも開く。Ctrl 付きは開かない
    await ev(`document.getElementById('btn-upload').focus(); true`);
    await pressKey('/', 'Slash', 191, { shift: true, text: '/' });
    await sleep(300);
    check('key が / ・ code が Slash ・ Shift 付きでも開く', await isOpen());
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '閉じる');
    await ev(`document.getElementById('btn-upload').focus(); true`);
    await pressKey('/', 'Slash', 191, { ctrl: true, shift: true, text: '/' });
    await sleep(300);
    check('Ctrl 付き（/）は開かない', !(await isOpen()));
    await pressKey('/', 'Slash', 191, { text: '/' });
    await sleep(300);
    check('Shift 無しの / は開かない', !(await isOpen()));
    // 折り返し: 「表示を切り替える（比較・元・結果・輪郭）」は括弧の中・語の途中で折れない（1440・1060・375）。キーの札は札の中で折れない。パーツの [ ] は 狭く・広く も載る
    const scWrap = (w, h) => (async () => {
      await setSize(w, h);
      await sleep(200);
      await ev(`document.getElementById('btn-upload').focus(); true`);
      await pressQuestion();
      await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, `${w} で開く`);
      const r = await ev(`(() => {
        const rows = [...document.querySelectorAll('#shortcuts-dialog .sc-row')];
        const lines = (el) => { const w2 = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const out = []; for (let t = w2.nextNode(); t; t = w2.nextNode()) { const rg = document.createRange(); for (let i = 0; i < t.data.length; i++) { rg.setStart(t, i); rg.setEnd(t, i + 1); const q = rg.getClientRects()[0]; if (!q || q.width === 0) continue; const last = out[out.length - 1]; if (last && Math.abs(last.top - q.top) < 4) last.s += t.data[i]; else out.push({ top: q.top, s: t.data[i] }); } } return out.map((x) => x.s); };
        const row = rows.find((x) => /表示を切り替える/.test(x.querySelector('dd').textContent));
        const dl = lines(row.querySelector('dd'));
        const kb = [...document.querySelectorAll('#shortcuts-dialog kbd')].filter((k) => lines(k).length > 1).map((k) => k.textContent);
        const parts = rows.find((x) => /狭く・広く/.test(x.querySelector('dd').textContent));
        const bad = rows.flatMap((x) => lines(x.querySelector('dd'))).filter((l, i, a) => /^[）・、。]/.test(l)).length;
        const tails = rows.map((x) => lines(x.querySelector('dd'))).filter((l) => l.length > 1 && l[l.length - 1].replace(/[\s\u00a0]/g, '').length <= 2).map((l) => l.join('|'));
        const WORDS = ['切り替える', '貼り付ける', '取り消す', '取り出す', '書き出す', 'やり直す'];
        const split = rows.flatMap((x) => { const ls = lines(x.querySelector('dd')).map((l) => l.replace(/[\s\u00a0]/g, '')); const hits = []; for (let i = 0; i + 1 < ls.length; i++) for (const wd of WORDS) for (let k = 1; k < wd.length; k++) if (ls[i].endsWith(wd.slice(0, k)) && ls[i + 1].startsWith(wd.slice(k))) hits.push(ls[i] + '|' + ls[i + 1]); return hits; });
        // 緊急の折り返し: overflow-wrap を normal にしてもはみ出さない（= anywhere に頼って語の途中で切っている行が無い）
        const emerg = rows.flatMap((x) => { const dd = x.querySelector('dd'); const o = dd.style.overflowWrap; dd.style.overflowWrap = 'normal'; const bad = dd.scrollWidth > dd.clientWidth + 0.5; const d = dd.textContent + ' (' + dd.scrollWidth + '>' + dd.clientWidth + ')'; dd.style.overflowWrap = o; return bad ? [d] : []; });
        const multi = rows.map((x) => lines(x.querySelector('dd'))).filter((l) => l.length > 1).map((l) => l.join('|'));
        return { multi, emerg, split, tails, dl, kb, parts: !!parts && [...parts.querySelectorAll('kbd')].map((k) => k.textContent).join(''), bad };
      })()`);
      // 375px では括弧（12 字）が 1 行の幅（約 119px）に収まらない（以前は括弧を折らない塊にして幅からはみ出していた）。収まる幅では 1 行・収まらない幅では「・」の直後でだけ折る
      const joined = r.dl.join(''), pa = joined.indexOf('（比較'), pb = joined.indexOf('）', pa);
      const cuts = []; let acc = 0; for (const l of r.dl.slice(0, -1)) { acc += l.length; cuts.push(acc); }
      const inParen = cuts.filter((c) => c > pa + 1 && c < pb + 1);
      check(`${w}px「表示を切り替える（比較・元・結果・輪郭）」の括弧は 1 行に収まる／収まらない幅では「・」の直後でだけ折れる`, pa >= 0 && (r.dl.some((l) => l.includes('（比較・元・結果・輪郭）')) || (w <= 400 && inParen.every((c) => joined[c - 1] === '・'))), JSON.stringify(r.dl));
      check(`${w}px キーの札は 1 つの札の中で折り返さない`, r.kb.length === 0, JSON.stringify(r.kb));
      check(`${w}px パーツの [ ] に「狭く・広く」が載っている`, r.parts === '[]', String(r.parts));
      check(`${w}px 全 ${await ev(`document.querySelectorAll('#shortcuts-dialog .sc-row').length`)} 行: 折り返した最後の行が 2 文字以下の物が無い`, r.tails.length === 0, JSON.stringify(r.tails));
      check(`${w}px 行が「）」「・」で始まらない`, r.bad === 0, String(r.bad));
      check(`${w}px 緊急の折り返し（anywhere に頼って語の途中で切る行）が 0 件`, r.emerg.length === 0, JSON.stringify(r.emerg));
      check(`${w}px 行の切れ目が「切り替える」「貼り付ける」「取り消す」「取り出す」「書き出す」「やり直す」の途中に来ない`, r.split.length === 0, JSON.stringify(r.split));
      console.log(`  [f] ${w}px 2 行以上の行 ${r.multi.length} 件: ${r.multi.join(' // ')}`);
      await shot(`f-shortcuts-wrap-${w}`);
      await pressEsc();
      await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '閉じる');
    })();
    await scWrap(1440, 900);
    await scWrap(1060, 800);
    await scWrap(375, 800);
    await setSize(1440, 900);
    // 入力中は開かない
    await sleep(400); // 一覧を閉じた後の focus の戻りが終わってから入力欄へ移る（戻りが入力欄の focus を奪う競合を避ける）
    await ev(`(() => { const i = document.createElement('input'); i.id = 'tmp-in'; document.body.append(i); i.focus(); return true; })()`);
    await waitFor(`document.activeElement && document.activeElement.id === 'tmp-in'`, 3000, '入力欄に focus');
    await pressQuestion();
    await sleep(300);
    check('入力欄にいる間は ? で開かない（? はそのまま入る）', !(await isOpen()) && (await ev(`document.getElementById('tmp-in').value`)) === '?', `open=${await isOpen()} value=${await ev(`document.getElementById('tmp-in').value`)}`);
    await ev(`document.getElementById('tmp-in').remove(); true`);
    // 別の dialog が開いている間は開かない
    await ev(`document.getElementById('psd-dialog').showModal(); true`);
    await pressQuestion();
    await sleep(300);
    check('別の dialog が開いている間は ? で開かない', !(await isOpen()));
    await ev(`document.getElementById('psd-dialog').close(); true`);
    // 375
    await setSize(375, 800);
    await sleep(200);
    await ev(`document.getElementById('btn-upload').focus(); true`);
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, '375 で開く');
    check('375px は 1 列・画面の中・横にはみ出さない・スクロールできる', (await ev(`getComputedStyle(document.querySelector('#shortcuts-dialog .sc-body')).columnCount`)) === 'auto' && (await ev(`(() => { const d = document.getElementById('shortcuts-dialog').getBoundingClientRect(); const b = document.querySelector('#shortcuts-dialog .sc-body'); return d.left >= 0 && d.right <= innerWidth && d.height <= innerHeight * 0.8 + 1 && b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight > b.clientHeight; })()`)) && (await noHScroll()));
    const kcut = await ev(`[...document.querySelectorAll('#shortcuts-dialog .sc-keys kbd')].filter((k) => k.getBoundingClientRect().right > document.getElementById('shortcuts-dialog').getBoundingClientRect().right).length`);
    check('375px キーの札がはみ出さない', kcut === 0, String(kcut));
    await shot('f-shortcuts-375');
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '375 で閉じる');
    await setSize(1440, 900);
  });

  await step('g', 'ダイアログ・吹き出しと ? / Ctrl+S・Ctrl+E: 一覧を開いている間は保存も書き出しもしない・吹き出しは先に閉じて Esc 1 回・focus は開いたボタンへ', async () => {
    await open({});
    await click('#btn-sample');
    await waitFor(loaded, 20000, 'サンプル');
    await sleep(2500);
    await gotoWs('vector');
    await ev(`window.__dl = null; true`);
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, '一覧');
    const defaultPrevented = await ev(`(() => { const e = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }); document.getElementById('shortcuts-dialog').dispatchEvent(e); return e.defaultPrevented; })()`);
    await pressKey('s', 'KeyS', 83, { ctrl: true });
    await pressKey('e', 'KeyE', 69, { ctrl: true });
    await pressKey('o', 'KeyO', 79, { ctrl: true });
    await sleep(1500);
    check('一覧を開いたまま Ctrl+S・Ctrl+E・Ctrl+O: 保存も書き出しも走らず（ダウンロード記録なし）、ブラウザの既定も止める', (await ev(`window.__dl`)) === null && defaultPrevented);
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '閉じる');
    // ⓘ の吹き出しを開いたまま ?
    await click('#btn-about');
    await waitFor(`!document.getElementById('about-pop').hidden`, 2000, 'ⓘ');
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, 'ⓘ の吹き出しから ?');
    check('ⓘ を開いたまま ?: 吹き出しは閉じて一覧が開く', await ev(`document.getElementById('about-pop').hidden`));
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, 'Esc 1 回');
    await sleep(200);
    check('Esc 1 回で一覧が閉じ、focus は ⓘ のボタンへ', await ev(`document.activeElement === document.getElementById('btn-about')`), await ev(`document.activeElement?.id || document.activeElement?.tagName`));
    // プリセットの吹き出しを開いたまま ?
    await click('#btn-presets');
    await waitFor(`!!document.getElementById('preset-pop')`, 3000, 'プリセット');
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, 'プリセットの吹き出しから ?');
    check('プリセットを開いたまま ?: 吹き出しは閉じて一覧が開く', await ev(`!document.getElementById('preset-pop')`));
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, 'Esc 1 回');
    await sleep(200);
    check('Esc 1 回で一覧が閉じ、focus は「プリセット」のボタンへ', await ev(`document.activeElement === document.getElementById('btn-presets')`), await ev(`document.activeElement?.id || document.activeElement?.tagName`));
    check('もう 1 回 Esc を押しても何も起きない（一覧は開いたまま残らない）', !(await ev(`document.getElementById('shortcuts-dialog').open`)));
  });

  await step('i', '遅い読み込みの途中で別の画像を開く: 後から選んだ画像が残る', async () => {
    await open({});
    for (const [n, c] of [['slow', '#cc3344'], ['quick', '#3344cc']]) await sharp({ create: { width: 64, height: 48, channels: 3, background: c } }).png().toFile(join(FIX, `${n}.png`));
    // slow.png だけ中身の読み取りを 3 秒遅らせる（HEIC や大きな PSD の代わり）
    await ev(`(() => { const ab = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { if (this.name === 'slow.png') await new Promise((r) => setTimeout(r, 3000)); return ab.call(this); }; return true; })()`);
    await setFile('#file-input', join(FIX, 'slow.png'));
    await sleep(300);
    await setFile('#file-input', join(FIX, 'quick.png'));
    await waitFor(loaded, 20000, '後の画像');
    await sleep(4500);
    check('遅れて終わった前の画像に入れ替わらない', (await text('.file-name')) === 'quick.png', await text('.file-name'));
  });

  // ---- j: 窓が開いている間の落とす・貼る ----
  await step('j', '窓が開いている間に絵を落とす・貼る: 後ろの絵は替わらない・閉じた後はふつうに開く', async () => {
    await open({});
    for (const [n, c] of [['dropped', '#22aa55'], ['pasted', '#aa22aa']]) await sharp({ create: { width: 64, height: 48, channels: 3, background: c } }).png().toFile(join(FIX, `${n}.png`));
    await click('#btn-sample');
    await waitFor(loaded, 20000, 'サンプル');
    await gotoWs('vector');
    const veil = () => ev(`document.getElementById('drop-overlay').classList.contains('show')`);
    let veiled = false; // 落とす手前で、「ここに落とすと…」の重ねが出ていたか
    const drop = async (x, y, name = 'dropped.png') => { const data = { items: [], files: [join(FIX, name)], dragOperationsMask: 1 }; for (const type of ['dragEnter', 'dragOver', 'drop']) { if (type === 'drop') veiled = await veil(); await send('Input.dispatchDragEvent', { type, x, y, data }); } await sleep(900); };
    const paste = async () => { await ev(`(() => { const png = Uint8Array.from(atob(${JSON.stringify(readFileSync(join(FIX, 'pasted.png')).toString('base64'))}), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([png], 'pasted.png', { type: 'image/png' })); (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`); await sleep(900); };
    const nameNow = () => text('.file-name');
    await pressQuestion();
    await waitFor(`document.getElementById('shortcuts-dialog').open`, 3000, '一覧');
    const href = await ev(`location.href`);
    const mid = await ev(`(() => { const r = document.getElementById('shortcuts-dialog').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), l: r.left, t: r.top }; })()`);
    check('（用意）窓の外側の点がある', mid.l > 8 && mid.t > 8, JSON.stringify(mid));
    await drop(mid.x, mid.y);
    check('窓の上へ落とす: 絵は替わらない', (await nameNow()) === 'sample.png', await nameNow());
    await drop(4, 4);
    check('窓の外側へ落とす: 絵は替わらない・ページも移らない・重ねは残らない', (await nameNow()) === 'sample.png' && (await ev(`location.href`)) === href && !(await ev(`document.getElementById('drop-overlay').classList.contains('show')`)), await nameNow());
    check('窓が開いている間は、「ここに落とすと…」の重ねも出ない', !veiled);
    writeFileSync(join(FIX, 'work.amproj'), 'x');
    await drop(4, 4, 'work.amproj');
    check('窓が開いている間に作品ファイル（.amproj）を落とす: 読みに行かない（絵も知らせも変わらない）', (await nameNow()) === 'sample.png' && !(await ev(`!document.getElementById('toast').hidden && /作品/.test(document.getElementById('toast').textContent)`)), await text('#toast'));
    await paste();
    check('窓が開いている間に貼る: 絵は替わらない', (await nameNow()) === 'sample.png', await nameNow());
    await pressEsc();
    await waitFor(`!document.getElementById('shortcuts-dialog').open`, 3000, '閉じる');
    await drop(mid.x, mid.y);
    await waitFor(`document.querySelector('.file-name')?.textContent === 'dropped.png'`, 10000, '落とした絵').catch(() => {}); // 遅い PC では 0.9 秒で開き切らない
    check('閉じた後は、落とすと開く（重ねも出る）', (await nameNow()) === 'dropped.png' && veiled, await nameNow());
    await paste();
    check('閉じた後は、貼ると開く', (await nameNow()) === 'pasted.png', await nameNow());
  });

  // ---- h: 10 アニメの枠（契約 p9 §5.1） ----
  await step('h', '10 アニメの枠: タブ 10 個・Alt+0・幅 1440/1280/1145/1000 で欠けない・375 で横スクロールしない・中央の差し替えと拡大率・画像なしで開く', async () => {
    const WS10 = ['import', 'restore', 'cutout', 'vector', 'color', 'layers', 'export', 'parts', 'batch', 'rig', 'scene'];
    const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code.replace('Digit', ''))}, altKey: true, bubbles: true })); true`);
    const wsNow = () => ev(`document.getElementById('app').dataset.ws`);
    await open({});
    // 画像なし
    const tabs = await ev(`[...document.querySelectorAll('#ws-tabs [role=tab]')].map((t) => t.dataset.ws + ':' + t.querySelector('.ws-name').textContent).join(' ')`);
    check('タブが 9 個・番号なし・組の並び', tabs === 'restore:復元 cutout:切り抜き color:色 vector:ベクター layers:レイヤー parts:パーツ rig:アニメ scene:動画 batch:一括', tabs);
    check('アニメのタブの data-tip は「アニメ (Alt+0)」', (await ev(`document.getElementById('tab-rig').dataset.tip`)) === 'アニメ (Alt+0)');
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, '空で Alt+0');
    await waitFor(`!!window.__am.rig`, 8000, '10 の読み込み');
    const eb = await ev(`(() => { const vis = (e) => getComputedStyle(e).display !== 'none'; const st = document.getElementById('rig-stage'), ws = document.getElementById('workspace'), ins = document.querySelector('.inspector'); const r = st.getBoundingClientRect(), w = ws.getBoundingClientRect(), i = ins.getBoundingClientRect(); return { stage: !st.hidden && vis(st) && r.width > 300 && r.height > 300, full: Math.abs(r.width - w.width) < 1, hero: vis(document.getElementById('hero')), batch: !document.getElementById('batch-stage').hidden, panel: vis(document.getElementById('rig-panel')), title: document.getElementById('ws-title').textContent, side: i.left >= w.right - 1, pageSw: document.documentElement.scrollWidth <= innerWidth, soon: !!document.querySelector('#rig-panel .rig-top') && document.querySelectorAll('#rig-panel .rig-sec').length === 4 }; })()`);
    check('画像なしで 10 が開く: #rig-stage が中央を占め・右の欄に #rig-panel・導入画面と一括の中央は出ない・見出し「アニメ」・横にはみ出さない', eb.stage && eb.full && !eb.hero && !eb.batch && eb.panel && eb.title === 'アニメ' && eb.side && eb.pageSw && eb.soon, JSON.stringify(eb));
    const api = await ev(`(() => { const r = window.__am.rig; return { busy: r.isBusy(), dbg: !!r.debug, fns: ['setActive', 'importFromParts'].every((k) => typeof r[k] === 'function') }; })()`);
    check('window.__am.rig: isBusy() = false・debug がある（?e2e=1）・setActive・importFromParts がある', api.busy === false && api.dbg === true && api.fns, JSON.stringify(api));
    await shot('h-rig-empty');
    // 10 を見ている間はベクター化を走らせない（画像なしで入っても何も走らない）・ドロップは 01 の絵として開かれない（10 の中の画面が受ける）
    const dropRig = await ev(`(async () => { const st = document.getElementById('rig-stage'); const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([1, 2, 3])], 'dropped-in-rig.png', { type: 'image/png' })); st.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 400)); return { state: document.getElementById('app').dataset.state, toast: document.getElementById('toast')?.textContent ?? '' }; })()`);
    check('#rig-stage の上へのドロップは既存の処理が横取りしない（絵は開かれない）', dropRig.state === 'empty' && !/dropped-in-rig/.test(dropRig.toast), JSON.stringify(dropRig));
    await gotoWs('import');
    check('左上の印で最初の画面に戻る・rig-stage は隠れる', await ev(`getComputedStyle(document.getElementById('hero')).display !== 'none' && document.getElementById('rig-stage').hidden`));
    // 画像あり（名前 30 文字）
    const longName = 'x'.repeat(26) + '.png';
    await sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 90, g: 140, b: 200 } } }).png().toFile(join(FIX, longName));
    await setFile('#file-input', join(FIX, longName));
    await waitFor(`document.getElementById('file-name').textContent === ${JSON.stringify(longName)}`, 20000, '30 文字の名前の画像');
    await waitFor(`/図形/.test(document.getElementById('stats').textContent)`, 60000, 'ベクター化の完了').catch(() => {});
    await sleep(600);
    for (let i = 0; i < 10; i++) {
      await altKey(`Digit${(i + 1) % 10}`);
      await waitFor(`document.getElementById('app').dataset.ws === '${WS10[i]}'`, 5000, `Alt+${(i + 1) % 10} → ${WS10[i]}`);
    }
    check('Alt+1〜9・Alt+0 で 10 個のワークスペースへ順に移れる（Alt+0 = アニメ）', (await wsNow()) === 'rig');
    // 4 つの幅でタブが欠けない（実測の数を出す）
    const tabBox = () => ev(`(() => { const tl = document.getElementById('ws-tabs'); const r = tl.getBoundingClientRect(); const sel = tl.querySelector('[aria-selected="true"]')?.getBoundingClientRect(); const next = document.querySelector('.topbar-actions').getBoundingClientRect(); const bs = [...tl.querySelectorAll('button:not([hidden])')]; const last = bs[bs.length - 1];
      return { sw: tl.scrollWidth, cw: tl.clientWidth, over: last.offsetLeft + last.offsetWidth > tl.clientWidth + 1, scrolls: tl.classList.contains('scrolls'), selIn: sel ? sel.left >= r.left - 1 && sel.right <= r.right + 1 : null, pageSw: document.documentElement.scrollWidth, iw: innerWidth, overlapNext: next.left < r.right - 1 && next.top < r.bottom && next.bottom > r.top, cut: bs.map((b) => b.querySelector('.ws-name')).filter((n) => n.scrollWidth > n.clientWidth + 1).length, tall: bs.filter((b) => b.getBoundingClientRect().height > 40).length, shown: bs.map((b) => b.dataset.ws).join(), group: document.querySelector('#ws-groups [aria-current]')?.dataset.group, pad: parseFloat(getComputedStyle(bs[0]).paddingLeft) }; })()`);
    for (const w of [1440, 1280, 1145, 1000]) {
      await setSize(w, 800);
      await sleep(500);
      for (const id of WS10.filter((x) => x !== 'import' && x !== 'export')) {
        await gotoWs(id);
        const b = await tabBox();
        const [g, own] = { restore: ['polish', 4], cutout: ['polish', 4], color: ['polish', 4], vector: ['polish', 4], layers: ['split', 2], parts: ['split', 2], rig: ['move', 2], scene: ['move', 2], batch: ['bulk', 1] }[id];
        check(`@${w}px ${id}: 自分の組の画面だけが並ぶ・欠けない・ページは横スクロールしない`, b.group === g && b.shown.split(',').length === own && !b.over && b.selIn === true && b.pageSw <= b.iw, JSON.stringify(b));
      }
      const b = await tabBox();
      check(`@${w}px タブの名前が切れず・折り返さず・次の欄と重ならない`, b.cut === 0 && b.tall === 0 && !b.overlapNext, JSON.stringify(b));
      // タブの列は縮まない（flex: none）ので scrollWidth = clientWidth になる。本当に収まっているかは、帯（.topbar）が溢れず・札が帯の中・帯が 1 行（高さ 48px）で見る
      const o = await ev(`(() => { const q = (s) => document.querySelector(s); const vis = (e) => e && getComputedStyle(e).display !== 'none'; const tb = q('.topbar'), act = q('.topbar-actions').getBoundingClientRect(), chip = q('#file-chip').getBoundingClientRect(), tl = q('#ws-groups').getBoundingClientRect();
        return { tbSw: tb.scrollWidth, tbCw: tb.clientWidth, h: Math.round(tb.getBoundingClientRect().height), chipIn: chip.right <= act.right + 1 && chip.left >= tl.right - 1, actIn: act.right <= tb.getBoundingClientRect().right + 1, meta: vis(q('#file-meta')), name: vis(q('#file-name')), chipW: Math.round(chip.width), tabsR: Math.round(tl.right), actL: Math.round(act.left) }; })()`);
      check(`@${w}px 上の帯: .topbar の scrollWidth(${o.tbSw}) <= clientWidth(${o.tbCw})・札は帯の中で組の右・帯は 1 行（高さ 48px）`, o.tbSw <= o.tbCw && o.chipIn && o.actIn && o.h === 48, JSON.stringify(o));
      console.log(`      @${w}px: scrollWidth=${b.sw} clientWidth=${b.cw} 余白=${b.pad}px 札の大きさの行=${o.meta ? '出' : '隠'} 札の名前=${o.name ? '出' : '隠'} 札の幅=${o.chipW}px`);
      await shot(`h-tabs-${w}`);
    }
    // しきい値の境目（1439/1440・1279/1280・1100/1099・960・900・860・761）でも帯が溢れない・重ならない（タブは 11 個・ファイルは名前 30 文字を開いたまま）
    {
      const edge = [];
      await gotoWs('vector');
      for (const w of [1441, 1439, 1281, 1279, 1146, 1101, 1099, 961, 959, 901, 899, 861, 859, 800, 770, 762, 761]) {
        await setSize(w, 800);
        await sleep(350);
        const q = await ev(`(() => { const tb = document.querySelector('.topbar'), tl = document.getElementById('ws-groups'), act = document.querySelector('.topbar-actions').getBoundingClientRect(), bs = [...tl.querySelectorAll('button')], last = bs[bs.length - 1]; const chip = document.getElementById('file-chip'); const cr = chip.getBoundingClientRect(); return { fit: tb.scrollWidth <= tb.clientWidth && document.documentElement.scrollWidth <= innerWidth, tabsOk: last.offsetLeft + last.offsetWidth <= tl.clientWidth + 1, noOverlap: act.left >= tl.getBoundingClientRect().right - 1, chipIn: getComputedStyle(chip).display === 'none' || (cr.right <= act.right + 1 && cr.left >= tl.getBoundingClientRect().right - 1), h: Math.round(tb.getBoundingClientRect().height) }; })()`);
        if (!(q.fit && q.tabsOk && q.noOverlap && q.chipIn && q.h === 48)) edge.push(`${w}: ${JSON.stringify(q)}`);
      }
      check('しきい値の境目 17 幅（1441〜761px）で、帯が溢れず・組が欠けず・札と重ならず・1 行（48px）', edge.length === 0, edge.join(' / '));
    }
    // 375 / 760: ページは横スクロールしない・タブの列だけ横スクロール・選んだタブが見える
    for (const w of [760, 375]) {
      await setSize(w, 800);
      await sleep(500);
      for (const id of ['rig', 'batch', 'cutout']) {
        await gotoWs(id);
        const b = await tabBox();
        check(`@${w}px ${id}: ページは横スクロールしない・選んだタブが見える位置`, b.pageSw <= b.iw && b.selIn === true, JSON.stringify(b));
      }
      const b = await tabBox();
      check(`@${w}px タブの列だけが横スクロールになる`, b.over ? b.scrolls : true, JSON.stringify(b));
      if (w === 375) await shot('h-rig-375');
    }
    // 10 で中央が差し替わり、戻るとビューアの拡大率・位置が保たれる
    await setSize(1280, 800);
    await sleep(400);
    await gotoWs('vector');
    await sleep(500);
    await ev(`document.getElementById('zoom-in')?.click(); document.getElementById('zoom-in')?.click(); true`);
    await sleep(300);
    const v0 = await ev(`({ z: document.getElementById('zoom-label').textContent, a: window.__am.viewer.imageToClient(0, 0), s: window.__am.viewer.scale })`);
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0');
    await sleep(300);
    const mid = await ev(`(() => { const st = document.getElementById('rig-stage'), ws = document.getElementById('workspace'); const r = st.getBoundingClientRect(), w = ws.getBoundingClientRect(); const vis = (e) => getComputedStyle(e).display !== 'none'; return { shown: !st.hidden && vis(st), full: Math.abs(r.width - w.width) < 1 && Math.abs(r.height - w.height) < 1, viewport: vis(document.getElementById('viewport')), stats: document.getElementById('stats').textContent.replace(/\s+/g, ' ') }; })()`);
    check('10: #rig-stage が中央を占め、ビューアは隠れる・状態欄は作業画像の大きさ', mid.shown && mid.full && !mid.viewport && /作業画像\s*640×640/.test(mid.stats), JSON.stringify(mid));
    await shot('h-rig-with-image');
    // 10 を見ている間はベクター化を走らせない: ここで別のファイルを開いても依頼は増えず、ベクターへ移ると走る（ファイルを開く操作は今までどおり 01 の絵として開く）
    const v1 = await (async () => {
      await altKey('Digit4');
      await waitFor(`document.getElementById('app').dataset.ws === 'vector'`, 5000, 'Alt+4');
      await sleep(500);
      return ev(`({ z: document.getElementById('zoom-label').textContent, a: window.__am.viewer.imageToClient(0, 0), s: window.__am.viewer.scale })`);
    })();
    check('10 から戻ると、ビューアの拡大率・位置が元のまま', v1.z === v0.z && Math.abs(v1.s - v0.s) < 1e-9 && Math.abs(v1.a.x - v0.a.x) < 0.6 && Math.abs(v1.a.y - v0.a.y) < 0.6, JSON.stringify({ v0, v1 }));
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0');
    const second = 'second-in-rig.png';
    await sharp({ create: { width: 320, height: 320, channels: 3, background: { r: 200, g: 120, b: 60 } } }).png().toFile(join(FIX, second));
    const vz0 = await ev(`window.__vz`);
    await setFile('#file-input', join(FIX, second));
    await waitFor(`document.getElementById('file-name').textContent === ${JSON.stringify(second)}`, 20000, '10 の中でファイルを開く');
    await sleep(1500);
    check('10 を見ている間はベクター化の依頼が増えない・開いたファイルは 01 の絵になる（状態欄は 320×320）・10 のまま', (await ev(`window.__vz`)) === vz0 && (await wsNow()) === 'rig' && /320×320/.test(await ev(`document.getElementById('stats').textContent`)), String(await ev(`window.__vz`)) + '/' + vz0);
    await altKey('Digit4');
    await waitFor(`window.__vz > ${vz0}`, 30000, 'ベクターへ移ると走る');
    check('ベクターへ移るとベクター化が走る', true);
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
  console.log(`コンソールのエラー: ${errs.length} 件（AI サーバが無いことによる通信失敗 ${consoleErrors.length - errs.length} 件は除く）`);
  for (const e of errs.slice(0, 10)) console.log('  ' + e);
  if (errs.length) failed++;
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-shell 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
