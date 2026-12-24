// アニメで見ている動きと声を、そのまま動画へ（docs/assetmaker/pro-contract.md §11）の通し。Edge を CDP で動かす・Node だけで動く。
//
//   node scripts/e2e-pro-carry.mjs --url http://127.0.0.1:5199/ --out-dir C:\tmp\e2e-pro-carry [--steps A,B]
//
// A〜D は続き物（前の手順の作品を使うので、B〜D だけを流す時は A から）。E〜U は 1 つずつ別。
// 狙いの操作は本物のマウスとキー（Input.*）で行い、__am は用意と、結果を読むのにだけ使う。
// 声は tests/voice-synth.ts で作る。AI サーバは中の偽物（読みだけを返す）。本物の声・マイク・AI サーバ・この PC の貼り付けの中身は使わない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-carry'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
const FIX = join(opt.out, 'fixtures');
mkdirSync(FIX, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 声（作り物）と、偽の AI サーバ -----------------------------------------------------------
const { say, SPEAKERS } = await import(new URL('../tests/voice-synth.ts', import.meta.url).href);
const { encodeWav } = await import(new URL('../src/scene/mix.ts', import.meta.url).href);
/** 「あ い う え お」（間に k）。1.95 秒ほど。 */
const VOWELS = [['a', 0.3], ['k', 0.07], ['i', 0.3], ['k', 0.07], ['u', 0.3], ['k', 0.07], ['e', 0.3], ['k', 0.07], ['o', 0.3]];
const spoken = say(VOWELS, SPEAKERS[1], { rate: 48000 });
const VOICE = join(FIX, 'こえ.wav');
writeFileSync(VOICE, Buffer.from(encodeWav([[spoken.pcm, spoken.pcm]])));
/** 貼り付ける絵。 */
const PNG = (await sharp({ create: { width: 64, height: 64, channels: 4, background: '#e0483c' } }).png().toBuffer()).toString('base64');
/** 偽のエンジンが、あと何本の声を作れるか（使い切ったら、エンジンが止まった事にする）。 */
let voices = 0;
const ai = createHttp((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  req.resume(); req.on('end', () => {
    const path = req.url.split('?')[0]; const made = path === '/api/voice' && voices-- > 0; res.writeHead(path === '/api/voice' && !made ? 503 : 200, { 'Content-Type': 'application/json', ...cors });
    res.end(J(path === '/api/voice/speakers' ? { speakers: [{ name: 'ためしの声', styles: [{ id: 7, name: 'ノーマル' }] }] } : path === '/api/voice' ? (made ? { duration: spoken.pcm.length / 48000, mouth: [], wav: Buffer.from(encodeWav([[spoken.pcm, spoken.pcm]])).toString('base64'), phones: [], timed: false } : { error: { code: 'engine_missing', message: '声のエンジンが見つかりません' } }) : path === '/api/voice/reading' ? { phones: VOWELS.map(([p]) => ({ p, t: 0, d: 0 })), timed: false } : {}));
  });
});
await new Promise((r) => ai.listen(0, '127.0.0.1', r));
const AI_URL = `http://127.0.0.1:${ai.address().port}`;
const HOME = new URL(opt.url).origin;

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900', '--mute-audio', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const outside = [];
const results = [];
let failed = 0, passed = 0;
async function cleanup() {
  ai.closeAllConnections?.(); ai.close();
  try { ws?.close(); } catch { /* 閉じている */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 後で消える */ }
}
let id = 0;
const pending = new Map();
const waiters = [];
/** 次に開く「ファイルを選ぶ」窓へ渡す物・開いた窓の数。 */
let chooserFile = null;
let choosers = 0;
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(J({ id: n, method, params })); });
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
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    if (m.method === 'Page.fileChooserOpened') { choosers++; const f = chooserFile; chooserFile = null; if (f) send('DOM.setFileInputFiles', { files: [f], backendNodeId: m.params.backendNodeId }).catch(() => {}); return; }
    if (m.method === 'Network.requestWillBeSent') { const u = m.params.request.url; if (/^https?:/.test(u) && ![HOME, AI_URL].includes(new URL(u).origin)) outside.push(u); }
    else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  // 宛先は偽の AI サーバ。保存（a[download]）を拾う
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${J(AI_URL)}); } catch {}
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); return; } return oc.call(this); };` });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await sleep(200);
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
    await sleep(80);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
/** まっさらな所から開く（前の手順の物を残さない）。 */
async function open() {
  const go = async (method, params) => { const l = once('Page.loadEventFired'); await send(method, params); await Promise.race([l, sleep(20000)]); };
  await go('Page.navigate', { url: opt.url });
  await waitFor(`location.protocol.startsWith('http') && document.readyState === 'complete'`, 20000, '画面が開く');
  await ev(`localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', ${J(AI_URL)}); ['work', 'rig', 'scene', 'rig.guide'].forEach((n) => indexedDB.deleteDatabase('assetmaker.' + n)); 0`);
  await go('Page.reload'); await sleep(600);
}

// ---- 検査の道具・本物の入力 -------------------------------------------------------------------
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = join(opt.out, `${name}.png`);
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log(`      [shot] ${p}`);
}
function check(name, ok, detail = '') {
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passed++; else failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await setSize(1440, 900); await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* 撮れない */ } }
  results.push({ letter, title, ok: failed === before });
}
/** 選び方と文（空白をならして完全に同じ）で、見えている物を 1 つ。 */
const pick = (sel, t) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.checkVisibility() ${t === undefined ? '' : `&& e.textContent.replace(/\\s+/g, ' ').trim() === ${J(t)}`})`;
const exists = (sel, t) => ev(`!!${pick(sel, t)}`);
/** 見える所へ寄せて、本物のマウスで押す。上に別の物が載っていたら（押しても届かない）投げる。 */
async function tap(sel, t) {
  const p = await ev(`(() => { const e = ${pick(sel, t)}; if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2, on = document.elementFromPoint(x, y); return { x, y, hit: !!on && (on === e || e.contains(on)), on: on ? on.tagName + '.' + on.className : 'なし' }; })()`);
  if (!p) throw new Error(`要素が無い: ${sel}${t ? ` / ${t}` : ''}`);
  if (!p.hit) throw new Error(`別の物が載っている: ${sel}${t ? ` / ${t}` : ''} ← ${p.on}`);
  const mouse = (type, extra = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...extra });
  await mouse('mouseMoved'); await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseReleased', { button: 'left', clickCount: 1 });
  await sleep(140);
}
async function press(key, code, vk, { ctrl = false, alt = false, text } = {}) {
  const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0);
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(120);
}
const esc = () => press('Escape', 'Escape', 27);
const undo = () => press('z', 'KeyZ', 90, { ctrl: true });
const redo = () => press('y', 'KeyY', 89, { ctrl: true });
async function type(sel, t) { await tap(sel); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: t }); await sleep(100); }
/** ファイルを選ぶボタンを押して、出た窓にファイルを渡す。 */
async function giveFile(press1, path) {
  const n = choosers; chooserFile = path; await press1();
  for (let i = 0; i < 50 && choosers === n; i++) await sleep(60);
  if (choosers === n) throw new Error('ファイルを選ぶ窓が出ない');
  await sleep(200);
}

// ---- 10 アニメ ------------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
async function rig() {
  await press('0', 'Digit0', 48, { alt: true });
  await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 が開く'); await sleep(250);
}
async function rigStep(n) { if (!(await ev(`document.querySelector('.rig-sec[data-step="${n}"]').open`))) await tap(`.rig-sec[data-step="${n}"] > summary`); await sleep(200); }
/** サンプルのキャラを開いて、③ を開く。 */
async function sample() {
  await rig(); await tap('.rg-empty button', 'サンプルで試す');
  await waitFor(`!!${D}.store.character`, 20000, 'サンプルのキャラ'); await sleep(300); await rigStep(3);
}
/** ③「＋ セリフから口パクを作る…」で、新しい動きを作って（aim で、今の動きに口を付けて）、「終わる」を押す。その動きの id。 */
async function speak(way, text, aim = '新しい動きにする') {
  await rigStep(3);
  if (!(await exists('.rm-voice-box'))) await tap('.rm-voice-open');
  await tap('.rm-voice-box .seg button', way); await tap('.rm-voice-box .seg button', aim);
  if (way === '声のファイル') { await giveFile(() => tap('.rm-voice-pick'), VOICE); await waitFor(`!!${pick('.rm-voice-got')}`, 10000, '音が読める'); }
  await type('.rm-voice-text', text);
  await ev(`document.getElementById('toast').textContent = ''; true`); await tap('.rm-voice-make');
  await waitFor(`/(を作りました|に口を付けました)（/.test(document.getElementById('toast').textContent)`, 40000, '口パクができる'); await sleep(200);
  if (aim === '新しい動きにする') await tap('.tl-done');
  return ev(`${D}.store.view.animId`);
}
const motionOf = (mid) => ev(`(() => { const m = ${D}.animations().find((a) => a.id === ${J(mid)}); return m ? { id: m.id, name: m.name, duration: m.duration, loop: m.loop, mouth: m.slotTracks?.find((t) => t.slot === 'mouth')?.tags ?? null } : null; })()`);
const guideOf = (mid) => ev(`(() => { const g = ${D}.guide.get(${J(mid)}); return g ? { name: g.name, length: g.pcm.length, offset: g.offset, volume: g.volume, text: g.text ?? null } : null; })()`);
/** 組み込みの動きを写して、自分の動きにする（用意）。 */
const own = (preset, name) => ev(`(() => { const d = ${D}, src = d.animations().find((a) => a.name === ${J(preset)}), m = { ...structuredClone(src), id: 'user-e2e' + Math.random().toString(36).slice(2, 9), name: ${J(name)}, builtin: false, baseId: src.id }; if (!d.store.addMotion(m, '用意')) throw new Error('足せない'); d.store.setView({ animId: m.id, studio: false }); return m.id; })()`);
/** 下の帯の「動画に入れる」を押す。 */
async function toVideo() {
  await waitFor(`!document.getElementById('next').hidden && document.querySelector('#next [data-next="main"]').textContent === '動画に入れる'`, 10000, '下の帯の「動画に入れる」');
  await ev(`document.getElementById('toast').hidden = true; true`);
  await tap('#next [data-next="main"]');
  await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 20000, '11 が開く'); await sleep(500);
}

// ---- 11 動画 --------------------------------------------------------------------------------
const S = 'window.__am.scene.debug';
const sx = (expr) => ev(`(async () => { const d = ${S}, st = d.store, p = st.project; return (${expr}); })()`);
async function scene() { await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300); }
const sceneStep = async (n) => { await sx(`(st.setView({ step: ${n} }), 1)`); await sleep(200); };
const note = () => ev(`(() => { const t = document.getElementById('toast'); return t.hidden ? '' : t.textContent; })()`);
/** 作品の中身の印（元に戻ったかを見る。同じ中身なら同じ字。id の続き番号も入る）。 */
const mark = () => sx(`JSON.stringify(p, (k, v) => (v instanceof Uint8Array ? 'b' + v.length : k === 'character' ? undefined : v))`);
/** 今のカットと、選んでいる物・時刻・出演者。 */
const now = () => sx(`(() => { const v = st.view, i = p.cuts.findIndex((c) => c.id === v.cutId), c = p.cuts[i], fps = p.fps, start = p.cuts.slice(0, i).reduce((n, x) => n + Math.round(x.duration * fps), 0);
  return { cuts: p.cuts.length, at: i, fps, duration: c.duration, bg: c.bg, head: v.frame === start, frame: v.frame, pick: v.pick, cast: p.cast.map((m) => ({ id: m.id, name: m.name, motions: m.motions.map((x) => x.name) })), sounds: p.sounds.map((s) => ({ id: s.id, name: s.name, duration: s.duration, size: s.bytes.length, wav: String.fromCharCode(...s.bytes.slice(0, 4)) === 'RIFF', heard: !!d.media.pcm(s) })),
    items: c.items.map((x) => ({ id: x.id, name: x.name, castId: x.castId, keys: x.keys, motions: x.motions?.map((m) => ({ id: m.motionId, start: m.start, speed: m.speed })) })), lines: c.lines, clips: c.sounds }; })()`);
const dialog = () => ev(`(() => { const d = document.querySelector('dialog.rig-confirm[open]'); return d ? { text: d.querySelector('.dialog-body').textContent, buttons: [...d.querySelectorAll('.dialog-foot button')].map((b) => b.textContent), focus: document.activeElement?.textContent } : null; })()`);
const answer = async (t) => { await tap('dialog.rig-confirm button', t); await sleep(300); };
/** 今のカットで、最後に置いた人の口: コマごとの [絵の名前, 口の骨の縦の伸び]（画面に描く物と同じ計算）。 */
const mouths = () => sx(`(() => { const c = p.cuts.find((x) => x.id === st.view.cutId), it = c.items.filter((x) => x.kind === 'actor').at(-1), t = d.stage.painter.trackOf(p, c, it, p.cast.find((m) => m.id === it.castId)); return Array.from({ length: Math.round(c.duration * p.fps) }, (_, f) => [t.solve(f).items.find((x) => x.slot === 'mouth')?.attachment.name ?? null, t.pose(f).bones.mouth?.sy ?? 1]); })()`);
/** その秒数を、コマに切り上げた長さ。 */
const whole = (sec, fps) => Math.ceil(sec * fps - 1e-6) / fps;
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
/** 絵や音を貼り付けた出来事だけを起こす（この PC の貼り付けの中身は使わない）。 */
const paste = (name, mime, b64) => ev(`(() => { const u = Uint8Array.from(atob(${J(b64)}), (c) => c.charCodeAt(0)), t = new DataTransfer(); t.items.add(new File([u], ${J(name)}, { type: ${J(mime)} })); (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: t })); return true; })()`);
/** MP4 の中の道の種類（vide・soun）と長さ（秒）。 */
function tracksOf(buf) {
  const boxes = (from, to) => { const out = []; for (let p = from; p + 8 <= to;) { let n = buf.readUInt32BE(p), head = 8; if (n === 1) { n = Number(buf.readBigUInt64BE(p + 8)); head = 16; } else if (n === 0) n = to - p; if (n < head) break; out.push({ type: buf.toString('latin1', p + 4, p + 8), from: p + head, to: p + n }); p += n; } return out; };
  const inside = (b, t) => boxes(b.from, b.to).find((x) => x.type === t); const moov = boxes(0, buf.length).find((b) => b.type === 'moov');
  return moov ? boxes(moov.from, moov.to).filter((b) => b.type === 'trak').map((trak) => { const mdia = inside(trak, 'mdia'), hdlr = inside(mdia, 'hdlr'), mdhd = inside(mdia, 'mdhd'), long = buf[mdhd.from] === 1; return { kind: buf.toString('latin1', hdlr.from + 8, hdlr.from + 12), seconds: (long ? Number(buf.readBigUInt64BE(mdhd.from + 24)) : buf.readUInt32BE(mdhd.from + 16)) / buf.readUInt32BE(mdhd.from + (long ? 20 : 12)) }; }) : [];
}

async function main() {
  await connect();
  let first = ''; // A で入れた後の作品

  await step('A', '声のファイル＋文の口パク → 「動画に入れる」: 動き・セリフ・声・口・カットの長さが、そのまま渡る', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお'); const m = await motionOf(mid), g = await guideOf(mid); await shot('A-rig');
    check('（用意）アニメに、文つきの声を敷いた口パクの動きができている', !!m && m.mouth?.length > 5 && g?.text === 'あいうえお', J({ name: m?.name, duration: m?.duration, mouth: m?.mouth?.length, guide: g }));
    await toVideo(); const s = await now(), told = await note(), item = s.items[0], l = s.lines[0], snd = s.sounds[0]; await shot('A-scene'); first = await mark();
    check('見ていた動きで置く（頭から・元の速さ）', s.cast.length === 1 && s.items.length === 1 && J(item.motions) === J([{ id: mid, start: 0, speed: 1 }]), `${J(item?.motions)}・見ていた動き ${mid}`);
    check('置く所・大きさ・背景は、今までどおり', J(item?.keys) === J([{ t: 0, x: 0.5, y: 0.8, size: 0.55, rot: 0, alpha: 1, flip: false }]) && s.bg.kind === 'gradient' && s.bg.color === '#bfe3ff', J(item?.keys));
    check('カットの長さ = 動きの終わりと声の終わりの遅い方（コマに切り上げ）', near(s.duration, whole(Math.max(m.duration, g.offset + g.length / 48000), s.fps)), `${s.duration} 秒（動き ${m.duration}・声 ${g.length / 48000}）`);
    check('セリフになる: 文・話す人・始まり・字幕', s.lines.length === 1 && l.text === 'あいうえお' && l.actorId === item.id && l.speaker === item.name && l.start === 0 && l.subtitle === true && l.volume === g.volume && s.clips.length === 0, J({ ...l, mouth: l?.mouth.length }));
    check('声が付く: 同じ長さの WAV・そのまま聞ける', s.sounds.length === 1 && l.soundId === snd.id && snd.wav && snd.size === 44 + g.length * 4 && near(snd.duration, g.length / 48000) && snd.heard, J(s.sounds));
    const row = (k) => J(k.map((x) => [x.t, x.tag, x.shape ?? null, x.level ?? null]));
    check('口は、動きの口の行と同じ（手で直した口にはしない）', !!l && row(l.mouth) === row(m.mouth) && !l.mouthByHand, `セリフの口 ${l?.mouth.length} 個・動きの口 ${m.mouth.length} 個`);
    check('知らせ: 何で置いたか・声をどこに入れたか', told === `「${m.name}」で置きました。声は「セリフ」に入れました`, told);
    check('置いた人を選んで、頭へ送る', J(s.pick) === J({ kind: 'item', id: item.id }) && s.frame === 0, J([s.pick, s.frame]));
    await undo(); const z = await now(); check('元に戻す 1 回で、まっさらに戻る', z.cast.length === 0 && z.items.length === 0 && z.lines.length === 0 && z.sounds.length === 0 && z.duration === 3, J({ cast: z.cast.length, lines: z.lines.length, sounds: z.sounds.length, duration: z.duration }));
    await redo(); check('やり直す 1 回で、入れた後に戻る', (await mark()) === first);
  });

  await step('B', '書き出した MP4 に、音の道が在る', async () => {
    const { duration } = await now(); await ev(`window.__dl = null; true`);
    await sx(`(d.ctx.export({ kind: 'mp4', scale: 0.25, quality: 'normal', subtitles: true, sound: true, transparent: false, cutId: null, frame: 0 }), 1)`);
    await waitFor(`window.__dl !== null`, 120000, '書き出し'); const f = await ev(`window.__dl`); const buf = Buffer.from(f.b64, 'base64'); const tr = tracksOf(buf), a = tr.find((t) => t.kind === 'soun'), v = tr.find((t) => t.kind === 'vide');
    check('映像の道と音の道が 1 つずつ・長さはカットと同じ', tr.length === 2 && !!a && !!v && near(v.seconds, duration, 0.05) && near(a.seconds, duration, 0.15), J(tr));
    const rms = await ev(`(async () => { const u = Uint8Array.from(atob(${J(f.b64)}), (c) => c.charCodeAt(0)); const b = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(u.buffer); const d = b.getChannelData(0); let s = 0; for (const x of d) s += x * x; return Math.sqrt(s / d.length); })()`).catch((e) => `読めない（${e.message.split('\n')[0]}）`);
    check('読み戻すと、本当に鳴っている', rms > 0.005, String(rms)); await waitFor(`!window.__am.scene.isBusy()`, 20000, '書き出しが終わる');
  });

  await step('C', 'アニメへ戻って別の動きを作り、もう一度入れる → 聞かれて、新しいカット → 元に戻す 1 回', async () => {
    await rig(); const mid = await speak('文字だけ', 'きょうは いい てんきですね'); const m = await motionOf(mid); check('（用意）「文字だけ」の動きには、音が無い', !!m && (await guideOf(mid)) === null, m?.name);
    await toVideo(); const q = await dialog(); await shot('C-ask');
    check('新しいカットにするかを聞く', q?.text === `「${m.name}」を、新しいカットにしますか` && J(q.buttons) === J(['姿だけ新しくする', '新しいカットにする']), J(q));
    check('答えるまでは、作品は変わらない', (await mark()) === first);
    await answer('新しいカットにする'); const s = await now(), told = await note(); await shot('C-scene');
    check('同じキャラのまま（増やさない）・次のカットに、見ていた動きで置く', s.cast.length === 1 && s.cuts === 2 && s.at === 1 && s.items.length === 1 && s.items[0].castId === s.cast[0].id && J(s.items[0].motions) === J([{ id: mid, start: 0, speed: 1 }]), J({ cuts: s.cuts, at: s.at, motions: s.items[0]?.motions }));
    check('長さは動きの終わりまで・音もセリフも増えない・背景は前のカットと同じ', near(s.duration, whole(m.duration, s.fps)) && s.lines.length === 0 && s.clips.length === 0 && s.sounds.length === 1 && s.bg.color === '#bfe3ff', `${s.duration} 秒（動き ${m.duration}）`);
    check('姿も新しくなる（作った動きが一覧に入る）', s.cast[0].motions.length === 2 && s.cast[0].motions.includes(m.name), J(s.cast[0].motions));
    check('知らせに、姿と、置いた動きの両方', told === `動画の「${s.cast[0].name}」を、今の姿に入れ替えました。「${m.name}」を、新しいカットに置きました`, told);
    check('置いた人を選んで、そのカットの頭へ送る', J(s.pick) === J({ kind: 'item', id: s.items[0].id }) && s.head, J([s.pick, s.frame]));
    await undo(); check('元に戻す 1 回で、姿も・カットも・音も前のまま', (await mark()) === first, `カット ${(await now()).cuts}`);
  });

  await step('D', '聞かれた時の「姿だけ新しくする」「やめる」・Esc・① の「＋ アニメから」も同じ道', async () => {
    const name = await sx(`p.cast[0].name`); await rig(); const mid = await ev(`${D}.store.view.animId`); const m = await motionOf(mid);
    await toVideo(); await esc(); await sleep(200); check('Esc で閉じると、何も変えない', !(await dialog()) && (await mark()) === first, J(await dialog()));
    await rig(); await toVideo(); await answer('姿だけ新しくする'); let s = await now(); const looked = await mark();
    check('「姿だけ新しくする」: カットは増えず、姿だけ替わる', s.cuts === 1 && s.cast.length === 1 && s.cast[0].motions.length === 2 && s.lines.length === 1 && (await note()) === `動画の「${name}」を、今の姿に入れ替えました`, `${J(s.cast[0].motions)} ${await note()}`);
    await rig(); await toVideo(); let q = await dialog(); check('姿が変わっていなければ、断る方は「やめる」', q?.text === `「${m.name}」を、新しいカットにしますか` && J(q.buttons) === J(['やめる', '新しいカットにする']) && q.focus === 'やめる', J(q));
    await answer('やめる'); check('「やめる」: 何も変えない', (await mark()) === looked);
    await sceneStep(1); await tap('#scene-panel button', '＋ アニメから'); await sleep(300); q = await dialog(); check('① の「＋ アニメから」も、同じように聞く', q?.text === `「${m.name}」を、新しいカットにしますか`, J(q));
    if (q) await answer('新しいカットにする'); s = await now(); check('① からでも、キャラは増えず、次のカットに置く', s.cast.length === 1 && s.cuts === 2 && s.at === 1 && s.items[0]?.motions[0].id === mid && (await note()) === `「${m.name}」を、新しいカットに置きました`, `${s.cast.map((c) => c.name).join('・')} ${await note()}`);
    const placed = await mark(); await rig(); await toVideo(); check('もう使っている動きなら、聞かない（今までどおり、姿だけ）', !(await dialog()) && (await mark()) === placed && /もうアニメの今の姿です。変わっていません$/.test(await note()), await note());
  });

  await step('E', '文の無い音は効果音へ・途中から始まる音は頭を切る', async () => {
    await open(); await sample(); const mid = await own('歩き', '歩き（音つき）'); await sleep(200);
    await giveFile(async () => { await tap(`.rm-own-more[aria-label="歩き（音つき） の操作"]`); await tap('.ra-menu [role="menuitem"]', '音を敷く…'); }, VOICE);
    await waitFor(`!!document.querySelector('dialog.rig-confirm[open]')`, 10000, '長さを合わせるかを尋ねる'); await tap('dialog.rig-confirm button', '合わせる'); await sleep(400);
    await ev(`(() => { const s = ${D}.guide, g = s.get(${J(mid)}); s.set(${J(mid)}, { ...g, offset: -0.5, volume: 0.6 }); return true; })()`); const m = await motionOf(mid), g = await guideOf(mid);
    await toVideo(); const s = await now(), told = await note(), c = s.clips[0], snd = s.sounds[0]; await shot('E-scene');
    check('（用意）文の無い音・0.5 秒の所から始まる', g?.text === null && g.offset === -0.5 && g.volume === 0.6, J(g));
    check('効果音になる: 0 秒から・音量はそのまま・セリフは増えない', s.clips.length === 1 && c.start === 0 && c.offset === 0 && near(c.volume, 0.6) && c.soundId === snd.id && s.lines.length === 0, J(s.clips));
    check('音は、頭の 0.5 秒を切った物', near(snd?.duration, g.length / 48000 - 0.5) && snd.size === 44 + (g.length - 24000) * 4 && snd.heard && snd.name === g.name, J(s.sounds));
    check('長さは、動きと音の遅い方', near(s.duration, whole(Math.max(m.duration, snd?.duration ?? 0), s.fps)), `${s.duration} 秒（動き ${m.duration}・音 ${snd?.duration}）`);
    check('知らせ: 効果音に入れた', told === `「${m.name}」で置きました。音は「効果音」に入れました`, told);
  });

  await step('F', '見ている動きが無い・組み込みの動き: 置く所・大きさ・背景・長さは今までどおり', async () => {
    const fresh = async (name) => { await open(); await sample(); if (name === null) await ev(`${D}.store.setView({ animId: null }); true`); else if (name) await tap('.rm-anims button', name); await sleep(200); await toVideo(); const s = await now(); return { ...s, told: await note(), motion: await sx(`d.stage && p.cuts[0].items[0].motions[0].motionId`) }; };
    const plain = (s) => J(s.items[0]?.keys) === J([{ t: 0, x: 0.5, y: 0.8, size: 0.55, rot: 0, alpha: 1, flip: false }]) && s.bg.color === '#bfe3ff' && s.cuts === 1 && s.cast.length === 1 && !s.lines.length && !s.clips.length && !s.sounds.length;
    const idle = await fresh(); const none = await fresh(null); const walk = await fresh('歩き');
    check('開いたままの「待機」: 3 秒・待機', plain(idle) && idle.duration === 3 && /idle/.test(idle.motion), `${idle.duration} 秒・${idle.motion}・${idle.told}`);
    check('動き「なし」: 3 秒・待機・知らせは出ない', plain(none) && none.duration === 3 && none.motion === idle.motion && none.told === '', `${none.duration} 秒・${none.motion}・「${none.told}」`);
    check('繰り返す組み込みの動き: その動きで置く・3 秒のまま', plain(walk) && walk.duration === 3 && /walk/.test(walk.motion) && walk.told === '「歩き」で置きました', `${walk.duration} 秒・${walk.motion}・${walk.told}`);
  });

  await step('G', '口の絵を消してから入れ替えると、知らせに出る', async () => {
    const drop = (names) => ev(`(() => { const s = ${D}.store, c = s.character, m = c.slots.mouth; s.commit({ ...c, slots: { ...c.slots, mouth: { ...m, active: 0, variants: m.variants.filter((v) => !${J(names)}.includes(v.name)) } } }, '用意'); return true; })()`);
    const grow = (names) => ev(`(() => { const s = ${D}.store, c = s.character, m = c.slots.mouth, o = m.variants.find((v) => v.name === '開き'); s.commit({ ...c, slots: { ...c.slots, mouth: { ...m, variants: [...m.variants, ...${J(names)}.map((name, i) => ({ ...o, id: 'e2e' + s.view.step + i + name, name }))] } } }, '用意'); return true; })()`);
    /** 表情の段を、口の絵ごとに 1 つずつ置く（用意）。 */
    const faces = (names) => sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, items: c.items.map((x) => ({ ...x, faces: ${J(names)}.map((mouth, i) => ({ id: 'x9' + i, name: '表情' + i, start: i * 0.5, duration: 0.5, fade: 0.1, face: {}, mouth })) })) })) }, '用意'), 1)`);
    await open(); await sample(); await grow(['笑い口']); await toVideo(); const name = await sx(`p.cast[0].name`); await faces(['笑い口']);
    await rig(); await drop(['笑い口']); await toVideo(); const one = await note(); await shot('G-one');
    check('無くなった口の絵の名前を言う', one === `動画の「${name}」を、今の姿に入れ替えました。無くなった口の絵（笑い口）の所は、ふつうの口にしました`, one);
    // 4 つ・動きも一緒に
    const many = ['笑い口', '怒り口', '泣き口', '驚き口']; await open(); await sample(); await grow(many); const mid = await own('歩き', '投げる'); await toVideo(); await faces(many);
    await rig(); await drop(many); await ev(`${D}.store.removeMotion(${J(mid)}, '用意'); true`); await sleep(200); await toVideo(); const both = await note(); await shot('G-both');
    check('動きも口の絵も無くなった時は、1 つの知らせにまとめる・3 つまで名前を出す', both === `動画の「${name}」を、今の姿に入れ替えました。無くなった動き（投げる）の所は「待機」にしました。無くなった口の絵（笑い口・怒り口・泣き口 ほか 1 個）の所は、ふつうの口にしました`, both);
  });

  await step('H', '画面を覆う窓が開いている間の貼り付けは、後ろの作品に入らない', async () => {
    const wav = Buffer.from(encodeWav([[spoken.pcm, spoken.pcm]])).toString('base64'); const settle = async () => { await sleep(700); await waitFor(`!window.__am.scene.isBusy()`, 20000, '読み終わる'); await sleep(150); };
    await open(); await scene(); await tap('.sg-empty button', 'サンプルで試す'); await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル'); await sleep(300);
    await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'none' }, frame: 80 }), 1)`); await sx(`(st.commit({ ...p, name: 'ためし' }, '用意'), 1)`); await sleep(200);
    const size = () => sx(`[p.images.length, p.sounds.length, p.cuts[1].items.length, p.cuts[1].sounds.length].join()`); const m0 = await mark();
    const windows = [
      ['確かめの窓', async () => { await tap('#scene-panel .rig-more'); await tap('.ra-menu button', '新しい作品'); }, 'dialog.rig-confirm[open]'],
      ['立体感の窓', async () => { await sceneStep(1); await tap('#scene-panel .se-asset .ra-ibtn'); await tap('.ra-menu button', '立体感とノーマルマップ…'); }, 'dialog.lt-dialog[open]'],
      ['まとめて付ける窓', async () => { await sceneStep(4); await tap('#scene-panel button', '録音した声をまとめて…'); }, 'dialog.sv-bulk[open]'],
    ];
    for (const [what, openIt, sel] of windows) {
      await openIt(); await waitFor(`!!document.querySelector(${J(sel)})`, 10000, what); await sleep(300);
      await paste('はった絵.png', 'image/png', PNG); await settle(); await paste('はった音.wav', 'audio/wav', wav); await settle(); await shot(`H-${what}`);
      check(`${what}: 絵も音も、後ろの作品に入らない・窓は開いたまま`, (await mark()) === m0 && (await exists(sel)), `絵・音・置いた物・効果音 ${await size()}`);
      if (what === 'まとめて付ける窓') check('まとめて付ける窓は、貼った音を今までどおり自分で受ける', await ev(`[...document.querySelectorAll('.sv-bulk .sv-row select')].some((s) => s.selectedOptions[0]?.textContent === 'はった音')`));
      await esc(); await sleep(300); if (await exists('dialog.rig-confirm[open]')) await answer('閉じる');
      if (await exists(sel)) throw new Error(`${what}が閉じない`);
      if ((await mark()) !== m0) for (let i = 0; i < 4 && (await mark()) !== m0; i++) await undo();
    }
    await ev(`document.activeElement?.blur(); true`); await paste('はった絵.png', 'image/png', PNG); await settle(); check('窓が無ければ、貼った絵は今までどおり今のカットに置く', (await size()) === '1,0,3,0', await size());
    await ev(`document.activeElement?.blur(); true`); await paste('はった音.wav', 'audio/wav', wav); await settle(); check('窓が無ければ、貼った音は今までどおり効果音に置く', (await size()) === '1,1,3,1', await size());
  });

  await step('I', '確かめの窓の見え方: 幅 375・長い名前・ダーク', async () => {
    await open(); await sample(); await toVideo(); await rig(); await own('歩き', 'とても長い名前の動きを、確かめの窓に出してみるためのもの、その 2'); await toVideo();
    for (const [w, h, dark] of [[1440, 900, false], [375, 812, false], [375, 812, true]]) {
      await setSize(w, h, dark); const r = await ev(`(() => { const d = document.querySelector('dialog.rig-confirm[open]'); if (!d) return null; const b = d.getBoundingClientRect(); const bs = [...d.querySelectorAll('button')].map((x) => x.getBoundingClientRect()); return { inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight, side: d.scrollWidth > d.clientWidth + 1, buttons: bs.every((x) => x.left >= b.left && x.right <= b.right && x.bottom <= b.bottom && x.height >= 24), cut: [...d.querySelectorAll('button, p')].some((x) => x.scrollWidth > x.clientWidth + 1), over: bs[0].right > bs[1].left && bs[0].bottom > bs[1].top && bs[1].bottom > bs[0].top }; })()`);
      check(`${w}px${dark ? '・ダーク' : ''}: はみ出し・切れた字・重なりなし`, !!r && r.inside && !r.side && r.buttons && !r.cut && !r.over, J(r)); await shot(`I-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1440, 900); if (await dialog()) await esc();
  });

  await step('J', 'いっぱいのカットには、何も入れずに訳を言う', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお'); await scene(); await tap('.sg-empty button', 'サンプルで試す'); await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル'); await sleep(300);
    await sx(`(() => { const c = p.cuts[1], items = Array.from({ length: 24 }, (_, i) => ({ ...c.items[i % 2], id: 'n9' + i })); st.commit({ ...p, cuts: p.cuts.map((x) => (x === c ? { ...x, items } : x)) }, '用意'); st.setView({ cutId: c.id }); return 1; })()`);
    const full = await mark(); await rig(); await toVideo(); check('人と絵が 24 個のカット: 作品は変えない・訳と、次にする事を言う', (await mark()) === full && (await note()) === 'このカットには、これ以上置けません。ほかのカットを選んで、もう一度入れてください', await note());
    await sx(`(st.setView({ cutId: p.cuts[2].id }), 1)`); await rig(); await toVideo(); const s = await now(), who = s.items.at(-1), l = s.lines.find((x) => x.actorId === who.id); check('ほかのカットを選んで入れ直すと、動きも声も入る・前からあるセリフはそのまま', s.at === 2 && s.cast.length === 3 && who.motions[0].id === mid && l?.text === 'あいうえお' && s.sounds.some((x) => x.id === l.soundId && x.heard) && s.lines.length === 2 && s.lines[1].start === 0.5, `${s.at + 1} つ目のカット・${J(s.lines.map((x) => [x.start, x.text]))}・${await note()}`);
  });

  await step('K', 'アニメで「重ねる」「始まりをずらす」を見ている間に入れても、まだ決めていない見本は渡らない', async () => {
    const menu = async (item) => { await tap('.rm-own-more[aria-label="わたしの歩き の操作"]'); await tap('.ra-menu [role="menuitem"]', item); };
    /** 見本（積んである動きとは違う物）が、ステージに出るまで待つ。 */
    const trying = (sel) => waitFor(`!!${pick(sel)} && ${D}.store.previewing`, 5000, '見本が出る');
    /** 11 に渡った自分の動きが、10 で積んである物と同じか。 */
    const settled = () => ev(`JSON.stringify(${S}.store.project.cast[0].motions) === JSON.stringify(${D}.store.settled.motions)`);
    // 11 を先に一度開いておく（初めて開く時は読み込みに時間がかかり、その間に見本が外れてしまう）
    await open(); await scene(); await sample(); const mid = await own('歩き', 'わたしの歩き'); await sleep(200);
    await menu('別の動きを重ねる…'); await trying('.rm-compose'); await toVideo(); let s = await now();
    check('自分の動きに「重ねる」: 渡るのは、積んである動き', s.items[0]?.motions[0].id === mid && (await settled()) && (await note()) === '「わたしの歩き」で置きました', `${await note()}・積んである物と同じ ${await settled()}`);
    const placed = await mark(); await rig(); await menu('始まりをずらす…'); await tap('.rm-shift input'); await trying('.rm-shift'); await toVideo();
    check('「始まりをずらす」: 決めていないので、何も変わらない', (await mark()) === placed && /もうアニメの今の姿です。変わっていません$/.test(await note()), await note());
    await open(); await scene(); await sample(); await tap('.rm-anims button', '走り'); await tap('.rm-stack'); await trying('.rm-compose'); await toVideo(); s = await now();
    check('プリセットに「重ねる」: 渡るのは、そのプリセット（見本のための写しは、出演者に残らない）', s.items[0]?.motions[0].id === 'run' && s.cast[0].motions.length === 0 && (await note()) === '「走り」で置きました', `${J(s.items[0]?.motions)}・${J(s.cast[0]?.motions)}・${await note()}`);
  });

  await step('L', '一度入れた動きに後から声を付けて入れ直すと、聞かれて、声ごと新しいカットに置く・同じ声がもう在れば聞かない', async () => {
    await open(); await sample(); const mid = await own('うなずく', '後から話す'); await sleep(200); await toVideo(); let s = await now(); const before = await mark(), name = s.cast[0].name;
    check('（用意）声の無い動きを入れた', s.cuts === 1 && s.items[0]?.motions[0].id === mid && !s.sounds.length && !s.lines.length, J([s.items[0]?.motions, s.sounds.length, s.lines.length]));
    await rig(); await speak('声のファイル', 'あいうえお', '今の動きの口にする'); const m = await motionOf(mid), g = await guideOf(mid); check('（用意）その動きに、後から声を付けた（「今の動きの口にする」）', m?.mouth?.length > 5 && g?.text === 'あいうえお', J({ mouth: m?.mouth?.length, guide: g }));
    await toVideo(); let q = await dialog(); await shot('L-ask');
    check('もう使っている動きでも、敷いた声が作品のどこにも無ければ聞く・答えるまで作品は変わらない', q?.text === '「後から話す」を、新しいカットにしますか' && J(q.buttons) === J(['姿だけ新しくする', '新しいカットにする']) && (await mark()) === before, `${J(q)}・${await note()}`);
    if (!q) throw new Error('聞かれないので、続きを見られない');
    await answer('姿だけ新しくする'); s = await now(); check('「姿だけ新しくする」: カットも声も増えず、姿（口の付いた動き）だけ替わる', s.cuts === 1 && !s.lines.length && !s.sounds.length && (await mark()) !== before && (await note()) === `動画の「${name}」を、今の姿に入れ替えました`, await note());
    await undo(); check('元に戻す 1 回で、前のまま（姿だけ）', (await mark()) === before);
    await rig(); await toVideo(); await answer('新しいカットにする'); s = await now(); const told = await note(), put = await mark(); await shot('L-scene');
    check('「新しいカットにする」: 次のカットに、動きも声も口も入る', s.cuts === 2 && s.at === 1 && s.cast.length === 1 && s.items[0]?.motions[0].id === mid && s.lines.length === 1 && s.lines[0].text === 'あいうえお' && s.lines[0].mouth.some((k) => k.tag === 'open') && s.sounds.length === 1 && s.lines[0].soundId === s.sounds[0].id && s.sounds[0].size === 44 + g.length * 4 && s.sounds[0].heard, J({ cuts: s.cuts, lines: s.lines.length, sounds: s.sounds }));
    check('知らせに、姿と、置いた動きと、声', told === `動画の「${name}」を、今の姿に入れ替えました。「後から話す」を、新しいカットに置きました。声は「セリフ」に入れました`, told);
    await undo(); const back = (await mark()) === before; await redo(); check('元に戻す 1 回で、姿も・カットも・声も前のまま・やり直す 1 回で、入れた後', back && (await mark()) === put, `戻った ${back}`);
    await rig(); await toVideo(); check('同じ声がもう作品に在れば、聞かない（今までどおり）', !(await dialog()) && (await mark()) === put && /もうアニメの今の姿です。変わっていません$/.test(await note()), `${J(await dialog())} ${await note()}`);
    // 録り直した声（長さは同じで、中身だけが違う）
    await rig(); await ev(`(() => { const s = ${D}.guide, g = s.get(${J(mid)}); s.set(${J(mid)}, { ...g, pcm: { ...g.pcm, channels: g.pcm.channels.map((c) => c.map((v) => -v)) } }); return true; })()`); await toVideo(); q = await dialog();
    check('録り直した声（長さは同じで中身が違う）なら、また聞く・姿は変わっていないので、断る方は「やめる」', q?.text === '「後から話す」を、新しいカットにしますか' && J(q.buttons) === J(['やめる', '新しいカットにする', '今のセリフの声を入れ替える']), J(q));
    if (q) await answer('やめる'); check('「やめる」: 何も変えない', (await mark()) === put);
  });

  await step('M', '口の行で、いつも出している口の絵を名前で選んだ所は、動画のセリフの間も閉じた口', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお');
    // 口の行を、名前で選んだ絵だけにする（用意）
    await ev(`(() => { const s = ${D}.store, m = s.settled.motions.find((x) => x.id === ${J(mid)}); s.commitMotion({ ...m, slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: null, pick: '開き' }, { t: 0.7, tag: null, pick: '基本' }, { t: 1.3, tag: null, pick: '開き' }] }] }, '用意'); return true; })()`);
    const usual = await ev(`(() => { const m = ${D}.store.character.slots.mouth; return m.variants[m.active].name; })()`); await toVideo(); const s = await now(), v = await mouths(), at = (t) => v[Math.round(t * s.fps)][0]; await shot('M-scene');
    check('（用意）いつも出している口の絵は「基本」・セリフに声が付いている', usual === '基本' && s.lines.length === 1 && !!s.lines[0].soundId, `${usual} ${s.lines.length}`);
    check('「基本」を選んだ所は「基本」のまま・「開き」を選んだ所は「開き」', at(0.3) === '開き' && at(0.9) === '基本' && at(1.2) === '基本' && at(1.6) === '開き', J([0.3, 0.9, 1.2, 1.6].map(at)));
    check('セリフの口の印も、閉じ', J(s.lines[0].mouth.map((k) => k.tag)) === J(['open', 'closed', 'open']), J(s.lines[0].mouth));
  });

  await step('N', '口の絵が 1 枚だけのキャラ: 動きの口とセリフの口を掛け合わせない（置いた時も、口を作り直した時も）', async () => {
    await open(); await sample(); await ev(`(() => { const s = ${D}.store, c = s.character, m = c.slots.mouth; s.commit({ ...c, slots: { ...c.slots, mouth: { active: 0, variants: [m.variants[0]] } } }, '用意'); return true; })()`);
    const mid = await speak('声のファイル', 'あいうえお'); const seen = await ev(`Math.max(...${D}.animations().find((a) => a.id === ${J(mid)}).tracks.filter((t) => t.bone === 'mouth' && t.prop === 'sy').flatMap((t) => t.keys.map((k) => k.v)))`);
    await toVideo(); const s = await now(); const top = async () => Math.max(...(await mouths()).map((x) => x[1])); const placed = await top(); await shot('N-scene');
    check('（用意）アニメでは、口の骨を縦に伸ばして話している', seen > 1.4 && seen <= 1.9, `${seen} 倍`);
    check('置いた時: セリフにも口が入る・縦の伸びは、アニメで見た大きさまで', s.lines[0]?.mouth.some((k) => k.tag === 'open') && placed > 1.4 && placed <= seen + 1e-6, `いちばん大きい所 ${placed} 倍（アニメ ${seen} 倍）・セリフの口 ${s.lines[0]?.mouth.length} 個`);
    await sceneStep(4); await tap('#scene-panel .se-when'); await tap('#scene-panel button', '口を作り直す'); await waitFor(`document.getElementById('toast').textContent === '口を作り直しました'`, 40000, '口を作り直す'); const again = await top(); await shot('N-remade');
    check('「口を作り直す」の後も、1.9 倍まで（掛け合わせた 3.61 倍にならない）', again > 1.4 && again <= 1.9 + 1e-6, `いちばん大きい所 ${again} 倍`);
  });

  await step('O', '着ていた衣装をアニメで消してから入れ替えると、知らせに出る', async () => {
    const wear = async (sec, name) => { await sx(`(st.setView({ frame: ${sec} * p.fps }), 1)`); await sleep(150); await tap('#scene-panel [aria-label="ここから着替える"] button', name); };
    const drop = async (name) => { await rigStep(3); if (!(await ev(`document.querySelector('.rm-fold[data-fold="skin"]').open`))) await tap('.rm-fold[data-fold="skin"] > summary'); await tap(`.rm-chip-more[aria-label="${name} の操作"]`); await tap('.ra-menu [role="menuitem"]', '消す'); await sleep(200); };
    const worn = () => sx(`p.cuts[0].items.map((x) => [x.skinId, ...(x.skinKeys ?? []).map((k) => k.skinId)])[0]`);
    await open(); await sample(); await toVideo(); const name = await sx(`p.cast[0].name`), ids = await sx(`Object.fromEntries(p.cast[0].character.skins.map((s) => [s.name, s.id]))`); await sceneStep(3); await wear(1, '色違い'); await wear(2, '基本'); const dressed = await mark();
    check('（用意）1 秒で「色違い」・2 秒で「基本」に着替える', J(await worn()) === J([null, ids['色違い'], ids['基本']]), J(await worn()));
    await rig(); await drop('色違い'); await toVideo(); const one = await note(); await shot('O-one');
    check('着替えのキーが使っていて無くなった衣装の名前を言う・その所は今の見た目に・残っている衣装はそのまま', one === `動画の「${name}」を、今の姿に入れ替えました。無くなった衣装（色違い）の所は、今の見た目にしました` && J(await worn()) === J([null, null, ids['基本']]), `${one} ${J(await worn())}`);
    await undo(); check('元に戻す 1 回で、衣装も前のまま', (await mark()) === dressed && J(await worn()) === J([null, ids['色違い'], ids['基本']]), J(await worn()));
    // カットの頭で着替えると、キーではなく、初めの見た目になる
    await open(); await sample(); await toVideo(); await sceneStep(3); await wear(0, '色違い'); const first = await worn(); await rig(); await drop('色違い'); await toVideo();
    check('カットの頭で着替えた衣装（初めの見た目）が無くなった時も言う', J(first) === J([ids['色違い']]) && (await note()) === `動画の「${name}」を、今の姿に入れ替えました。無くなった衣装（色違い）の所は、今の見た目にしました` && J(await worn()) === J([null]), `${J(first)} → ${J(await worn())} ${await note()}`);
  });

  // ---- 12-24 の洗い出しの直し（docs/assetmaker/pro-contract.md §12.1〜12.4）
  /** 置いた人それぞれの口（カットの順）。 */
  const lipsOf = () => sx(`p.cuts.flatMap((c) => c.items.filter((x) => x.kind === 'actor').map((it) => { const t = d.stage.painter.trackOf(p, c, it, p.cast.find((m) => m.id === it.castId)); return Array.from({ length: Math.round(c.duration * p.fps) }, (_, f) => t.solve(f).items.find((x) => x.slot === 'mouth')?.attachment.name ?? null); }))`);
  const opens = (list) => list.filter((x) => x === '開き').length;
  const goTo = async (frame) => { await sx(`(st.setView({ frame: ${frame} }), 1)`); await sleep(250); };
  /** ⑤ の「始まり」に打つ（1 つ目のセリフ）。 */
  const startAt = async (sec) => { await sceneStep(4); await tap('.se-line .se-when'); const at = await ev(`(() => { const e = [...document.querySelectorAll('#scene-panel .rig-sec[data-step="4"] label')].find((x) => x.checkVisibility() && x.textContent.trim().startsWith('始まり')).querySelector('input'); e.dataset.e2e = 'start'; return true; })()`); if (at) await type('[data-e2e="start"]', String(sec)); await press('Enter', 'Enter', 13, { text: '\r' }); await sleep(250); };
  /** アニメで、口の行を直す（用意）。f = 印 1 つを替える式（k = 印）。 */
  const reshape = (mid, f) => ev(`(() => { const s = ${D}.store, m = s.settled.motions.find((x) => x.id === ${J(mid)}); s.commitMotion({ ...m, slotTracks: m.slotTracks.map((t) => (t.slot === 'mouth' ? { ...t, tags: t.tags.map((k) => (${f})) } : t)) }, '用意'); return true; })()`);
  const retune = (mid, patch) => ev(`(() => { const s = ${D}.guide, g = s.get(${J(mid)}); s.set(${J(mid)}, { ...g, ...${J(patch)} }); return true; })()`);
  const castMenu = async (item) => { await sceneStep(1); await ev(`document.getElementById('toast').hidden = true; true`); await tap('#scene-panel .se-asset .ra-ibtn'); await tap('.ra-menu button', item); await sleep(300); };
  const castGo = async () => { await scene(); await castMenu('アニメの今のキャラに入れ替える'); };
  const rename = async (to) => { await castMenu('名前を変える'); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: to }); await press('Enter', 'Enter', 13, { text: '\r' }); await sleep(250); };

  await step('P', '声の途中でカットを分けても、後ろのカットで口が続く・字幕は前のカットの終わりまで', async () => {
    await open(); await sample(); await speak('声のファイル', 'あいうえお'); await toVideo(); const [was] = await lipsOf(), before = await mark(); const cut = 24;
    await goTo(cut); await ev(`document.querySelector('.st-scroll').focus({ preventScroll: true }); true`); await press('s', 'KeyS', 83, { text: 's' }); await sleep(300); const s = await now(), after = await lipsOf(); await goTo(cut + was.slice(cut).indexOf('開き') + 1); await shot('P-second');
    check('分けた後も、どのコマの口も分ける前と同じ', s.cuts === 2 && J(after.flat()) === J(was) && opens(was.slice(cut)) > 5, `分けた後ろで開くコマ: 前 ${opens(was.slice(cut))} → 後 ${opens(after[1] ?? [])}`);
    check('後ろのカットにセリフは増えない（字幕は前のカットの終わりで消える）・知らせの文も今までどおり', s.lines.length === 0 && (await note()) === 'セリフの途中で分けました。字幕は前のカットの終わりで消えます', `${s.lines.length} ${await note()}`);
    await undo(); check('元に戻す 1 回で、分ける前に戻る', (await mark()) === before);
    // 動画の側で声を付けたセリフ（動きに口の行は無い）
    await open(); await scene(); await tap('.sg-empty button', 'サンプルで試す'); await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル'); await sleep(300); await sx(`(st.setView({ cutId: p.cuts[1].id, frame: 70 }), 1)`); await sceneStep(4);
    await ev(`[...document.querySelectorAll('#scene-panel .se-line button[aria-haspopup]')].find((b) => b.checkVisibility()).dataset.e2e = 'line'; true`); await giveFile(async () => { await tap('[data-e2e="line"]'); await tap('.ra-menu button', '録音した声を付ける…'); }, VOICE); await waitFor(`${S}.store.project.cuts[1].lines[0].soundId && !window.__am.scene.isBusy()`, 20000, '声が付く'); await sleep(300);
    const said = await sx(`(() => { const c = p.cuts[1], l = c.lines[0]; return { i: c.items.findIndex((x) => x.id === l.actorId), from: Math.round(l.start * p.fps), n: Math.round(c.duration * p.fps), at: Math.round(p.cuts[0].duration * p.fps) }; })()`); const half = said.from + 22, all = (await lipsOf())[said.i];
    await goTo(said.at + half); await ev(`document.querySelector('.st-scroll').focus({ preventScroll: true }); true`); await press('s', 'KeyS', 83, { text: 's' }); await sleep(300); const cutUp = await lipsOf(), rest = cutUp[said.i + 2]; await goTo(said.at + half + all.slice(half).indexOf('開き') + 1); await shot('P-spill');
    check('動画で声を付けたセリフでも、分けた後ろで口が続く', cutUp.length === 5 && rest.length === said.n - half && opens(all.slice(half)) > 5 && J(rest) === J(all.slice(half)), `前 ${opens(all.slice(half))} → 後 ${opens(rest)}`);
  });

  await step('Q', '声つきで入れた人のセリフをずらす・消すと、元の場所の口は動かない', async () => {
    await open(); await sample(); await speak('声のファイル', 'あいうえお'); await toVideo(); const [was] = await lipsOf(), open0 = opens(was);
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, duration: 5 })) }, '用意'), 1)`); await startAt(1.5); const s = await now(), [v] = await lipsOf(); await goTo(was.indexOf('開き') + 1); await shot('Q-before'); await goTo(45 + was.indexOf('開き') + 1); await shot('Q-talking');
    check('ずらした後: 前の場所では開かない・ずらした先で、前と同じだけ開く', s.lines[0]?.start === 1.5 && opens(v.slice(0, 45)) === 0 && J(v.slice(45, 45 + was.length)) === J(was) && open0 > 10, `始まり ${s.lines[0]?.start}・セリフの前に開くコマ ${opens(v.slice(0, 45))}・全部で ${opens(v)}（入れた時 ${open0}）`);
    await tap('.st-k-line'); await ev(`document.querySelector('.st-scroll').focus({ preventScroll: true }); true`); await press('Delete', 'Delete', 46); await sleep(200); check('セリフを消した後: 口は開かない', (await now()).lines.length === 0 && opens((await lipsOf())[0]) === 0, `${opens((await lipsOf())[0])} コマ`);
  });

  await step('R', 'アニメで口・声の始まり・音量を直して、もう一度入れる', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお'); await toVideo(); const [was] = await lipsOf(), before = await mark(), name = await sx('p.cast[0].name');
    await rig(); await reshape(mid, `k.t < 0.9 ? { t: k.t, tag: 'closed', shape: 'n' } : k`); await toVideo(); let [v] = await lipsOf(); await goTo(was.indexOf('開き') + 1); await shot('R-shut');
    check('口を直すと、動画のセリフの口も替わる・聞かない', !(await dialog()) && opens(v.slice(0, 26)) === 0 && opens(was.slice(0, 26)) > 5 && J(v.slice(45)) === J(was.slice(45)) && opens(v.slice(45)) > 5, `0.9 秒までに開くコマ: 前 ${opens(was.slice(0, 26))} → 後 ${opens(v.slice(0, 26))}`);
    check('知らせに、姿と口の両方', (await note()) === `動画の「${name}」を、今の姿に入れ替えました。口を、今の動きに合わせました`, await note());
    await undo(); check('元に戻す 1 回で、姿も口も前のまま', (await mark()) === before); await redo();
    await rig(); await retune(mid, { volume: 0.4 }); await toVideo(); let s = await now(); check('音量だけ直した時', !(await dialog()) && s.lines[0].volume === 0.4 && s.cuts === 1 && (await note()) === `動画の「${name}」の声の音量を、今の動きに合わせました`, `${s.lines[0].volume} ${await note()}`);
    const put = await mark(); await rig(); await toVideo(); check('本当に同じなら「変わっていません」', (await mark()) === put && /もうアニメの今の姿です。変わっていません$/.test(await note()), await note());
    await rig(); await retune(mid, { offset: 0.5 }); await castGo(); s = await now(); check('① の「アニメの今のキャラに入れ替える」でも、声の始まりが付いてくる・声が切れないように、カットも伸びる', s.lines[0].start === 0.5 && s.duration >= 0.5 + s.sounds[0].duration && (await note()) === `動画の「${name}」の口・声の始まりを、今の動きに合わせました`, `${s.lines[0].start} ${s.duration} ${await note()}`);
    await startAt(0.8); await rig(); await retune(mid, { offset: 0.2 }); await toVideo(); s = await now(); check('動画でずらしたセリフの始まりは、残す', s.lines[0].start === 0.8, String(s.lines[0].start));
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, mouth: [{ t: 0, tag: 'open' }], mouthByHand: true })) })) }, '用意'), 1)`); await rig(); await reshape(mid, `k.t < 1.2 ? { t: k.t, tag: 'closed', shape: 'n' } : k`); await toVideo(); s = await now();
    check('手で直した口は残して、そう言う', s.lines[0].mouth.length === 1 && s.lines[0].mouthByHand === true && (await note()) === `動画の「${name}」を、今の姿に入れ替えました。手で直した口 1 個は、そのままです`, await note());
  });

  await step('S', '声を録り直した時: 今のセリフの声を入れ替える・新しいカットにする・やめる', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお'); await toVideo(); const before = await mark(), size = (await now()).sounds[0].size;
    await rig(); await ev(`(() => { const s = ${D}.guide, g = s.get(${J(mid)}); const n = g.pcm.length + 24000; s.set(${J(mid)}, { ...g, text: 'えーと、あいうえお', pcm: { length: n, channels: g.pcm.channels.map((c) => { const o = new Float32Array(n); o.set(c, 24000); return o; }) } }); return true; })()`); await toVideo(); const q = await dialog();
    check('3 つから選べる', J(q?.buttons) === J(['やめる', '新しいカットにする', '今のセリフの声を入れ替える']) && q.focus === 'やめる' && (await mark()) === before, J(q));
    for (const [w, h, dark] of [[1440, 900, false], [375, 812, true]]) { await setSize(w, h, dark); await shot(`S-ask-${w}`); const r = await ev(`(() => { const d = document.querySelector('dialog.rig-confirm[open]'), b = d.getBoundingClientRect(), bs = [...d.querySelectorAll('button')].map((x) => x.getBoundingClientRect()); return bs.every((x) => x.left >= b.left && x.right <= b.right && x.bottom <= b.bottom) && !bs.some((x, i) => bs.some((y, j) => j > i && x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom)) && d.scrollWidth <= d.clientWidth + 1; })()`); check(`${w}px: 3 つのボタンが、はみ出さない・重ならない`, r); }
    await setSize(1440, 900); if (!q) throw new Error('聞かれないので、続きを見られない'); await answer('今のセリフの声を入れ替える'); const s = await now(), l = s.lines[0];
    check('カットもセリフも増えず、声・文・長さが新しくなる・前の声は残さない・声が切れない', s.cuts === 1 && s.lines.length === 1 && s.sounds.length === 1 && l.soundId === s.sounds[0].id && s.sounds[0].size === size + 24000 * 4 && s.sounds[0].heard && l.text === 'えーと、あいうえお' && l.duration > s.sounds[0].duration && s.duration >= s.sounds[0].duration, J([s.sounds, l.text, l.duration, s.duration])); check('知らせ', /セリフの声を、今の声に入れ替えました$/.test(await note()), await note());
    await undo(); check('元に戻す 1 回で、前のまま', (await mark()) === before);
  });

  await step('T', '動画で名前を変えた人を、もう一度入れても増えない・名前では分からない時は聞く', async () => {
    await open(); await sample(); const mid = await speak('声のファイル', 'あいうえお'); await toVideo(); await rename('ユイ'); await rig(); await reshape(mid, `k.t < 0.9 ? { t: k.t, tag: 'closed', shape: 'n' } : k`); await toVideo(); let s = await now();
    check('名前を変えた後: 人もセリフも声も増えない・動画で付けた名前は残る', s.cast.length === 1 && s.cast[0].name === 'ユイ' && s.items.length === 1 && s.lines.length === 1 && s.sounds.length === 1 && (await note()) === '動画の「ユイ」を、今の姿に入れ替えました。口を、今の動きに合わせました', `${s.cast.map((c) => c.name).join('・')} ${s.lines.length} ${await note()}`);
    const before = await mark(); const other = (n) => ev(`(() => { const s = ${D}.store; s.commit({ ...s.character, name: ${J(n)} }, '用意'); return true; })()`); await rig(); await other('べつの名前'); await toVideo(); const q = await dialog(); await shot('T-ask');
    check('アニメの側で名前を変えた時は聞く', q?.text === '前に入れた「ユイ」を、今の姿に入れ替えますか' && J(q.buttons) === J(['新しい人として足す', '入れ替える']) && (await mark()) === before, J(q)); if (!q) throw new Error('聞かれないので、続きを見られない');
    await answer('入れ替える'); s = await now(); check('「入れ替える」: 増えない', s.cast.length === 1 && s.cast[0].name === 'ユイ' && s.items.length === 1, s.cast.map((c) => c.name).join('・')); await undo();
    await rig(); await toVideo(); await answer('新しい人として足す'); s = await now(); check('「新しい人として足す」: 足す', s.cast.length === 2 && s.cast[1].name === 'べつの名前' && s.items.length === 2, s.cast.map((c) => c.name).join('・')); await undo();
    await rig(); await toVideo(); await esc(); await sleep(200); check('Esc で閉じると、何も変えない', !(await dialog()) && (await mark()) === before);
    // 台本で作った人形「アキ」（中の名前は「人形」）1 人の動画へ、アニメのサンプルの人形
    await open(); await sample(); await toVideo(); await ev(`(() => { const s = ${S}.store, p = s.project; s.commit({ ...p, cast: p.cast.map((c) => ({ ...c, name: 'アキ', motions: [] })), cuts: p.cuts.map((c) => ({ ...c, items: c.items.map((i) => (i.kind === 'actor' ? { ...i, name: 'アキ', motions: [] } : i)) })) }, '用意'); return true; })()`);
    const doll = await mark(); await rig(); await toVideo(); const d = await dialog(); await shot('T-doll');
    check('入れた時の名前だけが同じ人形は、黙って入れ替えずに聞く', d?.text === '前に入れた「アキ」を、今の姿に入れ替えますか' && (await mark()) === doll, J(d));
    await answer('新しい人として足す'); s = await now(); check('「新しい人として足す」で、アキは残る', s.cast.map((c) => c.name).join('・') === 'アキ・人形', s.cast.map((c) => c.name).join('・'));
  });

  await step('U', '読めない声を選んだ時、段の中の文が見えていなければ、知らせでも言う', async () => {
    const BAD = join(FIX, 'こわれた.wav'); writeFileSync(BAD, Buffer.from('こわれた音')); const errs = () => ev(`(() => { const e = [...document.querySelectorAll('#scene-panel .rig-err')].find((x) => !x.hidden && x.textContent); if (!e) return null; const r = e.getBoundingClientRect(), b = document.querySelector('.inspector-scroll').getBoundingClientRect(); return { text: e.textContent, seen: r.top >= b.top && r.bottom <= Math.min(innerHeight, b.bottom) }; })()`);
    await open(); await scene(); await tap('.sg-empty button', 'サンプルで試す'); await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル'); await sleep(300); await sceneStep(4);
    const attach = async () => { await ev(`document.getElementById('toast').hidden = true; true`); await giveFile(async () => { await ev(`[...document.querySelectorAll('#scene-panel .se-line button[aria-haspopup]')].find((b) => b.checkVisibility()).dataset.e2e = 'line'; true`); await tap('[data-e2e="line"]'); await tap('.ra-menu button', '録音した声を付ける…'); }, BAD); await waitFor(`!window.__am.scene.isBusy() && [...document.querySelectorAll('#scene-panel .rig-err')].some((x) => !x.hidden && x.textContent)`, 20000, '失敗の文'); await sleep(200); };
    await attach(); const e = await errs(); await shot('U-hidden'); check('見えていない時: 同じ文を知らせでも言う・段の中の文も残る', !!e && !e.seen && (await note()) === e.text, J([e, await note()]));
    await sceneStep(5); await sceneStep(4); await setSize(1440, 2400); await attach(); const f = await errs(); check('見えている時: 知らせは重ねない', !!f && f.seen && (await note()) === '', J([f, await note()]));
  });

  await step('V', '全部のカットの声を作る途中で失敗した時: 作れた数と、失敗の訳の両方を言う', async () => {
    const make = async (n) => {
      await open(); await scene(); await tap('.sg-empty button', 'サンプルで試す'); await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル'); await sleep(300); await sceneStep(4);
      voices = n; await ev(`document.getElementById('toast').hidden = true; true`); await tap('#scene-panel button', '全部のカットの声を作る'); await sleep(200); await waitFor(`!window.__am.scene.isBusy()`, 60000, '終わる'); await sleep(200);
      return { all: await sx(`p.cuts.flatMap((c) => c.lines).filter((l) => l.text.trim()).length`), made: await sx(`p.cuts.flatMap((c) => c.lines).filter((l) => l.soundId).length`), told: await note(), red: await ev(`document.getElementById('toast').classList.contains('error')`), err: await ev(`[...document.querySelectorAll('#scene-panel .rig-err')].find((x) => !x.hidden)?.textContent ?? ''`) };
    };
    const why = '声のエンジンが見つかりません', a = await make(2); await shot('V-partly');
    check('2 個作れて止まった: 両方を 1 つの知らせで・注意の色', a.made === 2 && a.all > 2 && a.told.startsWith(`声を 2 個作りました。残りは作れませんでした: ${why}`) && a.red && a.err === why, J(a));
    const b = await make(0); check('初めから失敗した時は、今までどおり（作った数は言わない）', b.made === 0 && !b.told.includes('作りました') && b.err === why && (b.told === '' || b.told === why), J(b));
    const c = await make(99); check('全部できた時は、今までどおり', c.made === c.all && c.told.startsWith(`声を ${c.all} 個作りました`) && !c.told.includes('作れませんでした') && !c.red, J(c));
    for (const e of consoleErrors.filter((x) => x.includes('503') && x.includes(`${AI_URL}/api/voice`))) consoleErrors.splice(consoleErrors.indexOf(e), 1); // わざと止めたエンジンの返事（この手順の物だけ）
  });

  await step('Z', 'コンソールのエラー 0・外への通信 0', async () => {
    check('コンソールのエラーが無い', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' / '));
    check('この通しの画面と偽の AI サーバのほかには、どこにも繋がない', outside.length === 0, outside.slice(0, 3).join(' '));
  });
}

try { await main(); } catch (e) { failed++; console.error('e2e-pro-carry 失敗:', e); } finally { await cleanup(); }
console.log('\n==== 結果 ====');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
console.log(`${failed ? `FAIL（${failed} 件）` : 'ALL PASS'}・${passed} 件 PASS`);
process.exit(failed ? 1 : 0);
